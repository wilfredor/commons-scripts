#!/usr/bin/python3
"""Robocito, a supervised bot for Wilfredor's own photos on Wikimedia Commons.

Bot request: Commons:Bots/Requests/Robocito (2)

The edits come from a plan file made beforehand (see plan_test.py) and checked
by a person. For each item the bot reads the live page, saves only if the page
is still the revision the plan was made from, and then reads the page again to
check that the saved text is exactly the planned one.

Safety rules:
- a plan may only add text; "category_edit" items may also remove category
  lines, and "allow_moves" is only for a repair whose diff was reviewed by hand;
- one save every 10 s without the bot flag, every 5 s with it, maxlag=5;
- assertuser=Robocito and nocreate on every edit; bot=1 marks the edit as a bot
  edit once the account has the flag (the wiki ignores it before);
- the run stops after a failed check, and at once when the account is blocked,
  logged out or loses a right, or when the wiki asks for a CAPTCHA.

Credentials: ~/commons-helper/.creds-robocito (or the file named by the
ROBOCITO_CREDS environment variable), two lines, made by the operator on
Special:BotPasswords while logged in as Robocito:
    Robocito@<bot name>
    <bot password>
The script never prints them. Each saved edit is logged in robocito_log.jsonl,
in the folder of the plan file, so logs and plans stay out of the code folder.

    /usr/bin/python3 robocito.py login                 # check the login only
    /usr/bin/python3 robocito.py run PLAN.json --dry   # show the changes; no login, no edit
    /usr/bin/python3 robocito.py run PLAN.json         # save as Robocito and verify each edit
"""
import difflib
import json
import os
import re
import sys
import time

import requests

API = "https://commons.wikimedia.org/w/api.php"
UA = "Robocito/0.1 (https://commons.wikimedia.org/wiki/User:Robocito) python-requests"
CREDS = os.environ.get("ROBOCITO_CREDS", os.path.expanduser("~/commons-helper/.creds-robocito"))
BOT_USER = "Robocito"
INTERVAL_UNFLAGGED = 10.0  # seconds between saves without the bot flag: 6 per minute (COM:BOTS asks unflagged bots to go slower)
INTERVAL_FLAGGED = 5.0     # with the flag: 12 per minute, the COM:BOTS limit for non-urgent tasks
# edit errors after which no later edit can work, so the run stops at once
FATAL_ERRORS = {"blocked", "autoblocked", "assertuserfailed", "assertnameduserfailed",
                "badtoken", "permissiondenied", "writeapidenied", "readonly"}
CATEGORY_LINE = re.compile(r"\[\[\s*Category\s*:[^\]\n]+\]\]$")
MAXLAG = 5
LOG = None  # robocito_log.jsonl in the folder of the plan file, set by run()


class Wiki:
    def __init__(self):
        self.s = requests.Session()
        self.s.headers.update({"User-Agent": UA})
        self.csrf = None

    def _call(self, method, params):
        params = dict(params, format="json", formatversion=2)
        for attempt in range(6):
            if method == "GET":
                r = self.s.get(API, params=params, timeout=60)
            else:
                r = self.s.post(API, data=params, timeout=60)
            r.raise_for_status()
            data = r.json()
            err = data.get("error", {})
            if err.get("code") == "maxlag":
                wait = int(r.headers.get("Retry-After", "5"))
                print("  servers lagged, waiting %d s" % wait)
                time.sleep(max(wait, 5))
                continue
            return data
        raise RuntimeError("maxlag did not clear")

    def get(self, **p):
        return self._call("GET", p)

    def post(self, **p):
        return self._call("POST", p)

    def login(self):
        with open(CREDS) as f:
            lines = [x.strip() for x in f.read().splitlines() if x.strip()]
        if len(lines) < 2:
            raise SystemExit("the credentials file needs two lines")
        name, password = lines[0], lines[1]
        if not name.startswith(BOT_USER + "@"):
            raise SystemExit("the first line must be %s@<bot name>" % BOT_USER)
        tok = self.get(action="query", meta="tokens", type="login")["query"]["tokens"]["logintoken"]
        res = self.post(action="login", lgname=name, lgpassword=password, lgtoken=tok)
        result = res.get("login", {}).get("result")
        if result != "Success":
            raise SystemExit("login failed: %s %s" % (result, res.get("login", {}).get("reason", "")))
        who = self.get(action="query", meta="userinfo", uiprop="groups|rights")["query"]["userinfo"]
        if who.get("name") != BOT_USER:
            raise SystemExit("logged in as %r, not %s" % (who.get("name"), BOT_USER))
        self.csrf = self.get(action="query", meta="tokens")["query"]["tokens"]["csrftoken"]
        return who

    def live(self, pageid):
        data = self.get(action="query", pageids=pageid, prop="revisions",
                        rvprop="ids|timestamp|content", rvslots="main", curtimestamp=1)
        page = data["query"]["pages"][0]
        rev = page["revisions"][0]
        return {"title": page["title"], "revid": rev["revid"],
                "text": rev["slots"]["main"]["content"], "now": data["curtimestamp"]}


def only_inserts(old, new):
    """True when new is old with text added and nothing removed or changed."""
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    return all(op in ("equal", "insert") for op, *_ in sm.get_opcodes())


def only_category_changes(old, new):
    """True when every added or removed line is a category line (or blank)."""
    a, b = old.splitlines(), new.splitlines()
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op != "equal" and not all(not l.strip() or CATEGORY_LINE.match(l.strip())
                                     for l in a[i1:i2] + b[j1:j2]):
            return False
    return True


def allowed(item):
    if only_inserts(item["old_text"], item["new_text"]):
        return True
    if item.get("category_edit") and only_category_changes(item["old_text"], item["new_text"]):
        return True
    return bool(item.get("allow_moves"))  # set by hand only for a repair whose diff was reviewed


def show_diff(item):
    old = item["old_text"].splitlines()
    new = item["new_text"].splitlines()
    for line in difflib.unified_diff(old, new, lineterm="", n=1):
        if line.startswith(("---", "+++")):
            continue
        print("    " + line)


def log(entry):
    entry["at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with open(LOG, "a") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def run(plan_path, dry):
    global LOG
    LOG = os.path.join(os.path.dirname(os.path.abspath(plan_path)), "robocito_log.jsonl")
    with open(plan_path) as f:
        plan = json.load(f)
    for item in plan:
        if not allowed(item):
            raise SystemExit("plan item %s would remove text, stopping" % item["title"])
    if dry:
        for i, item in enumerate(plan, 1):
            print("%d. %s (page %d, revision %d)" % (i, item["title"], item["pageid"], item["baserevid"]))
            print("   summary: " + item["summary"])
            if item.get("allow_moves"):
                print("   note: this edit also moves or restores text (repair, reviewed by hand)")
            elif item.get("category_edit"):
                print("   note: this edit may remove category lines")
            show_diff(item)
        print("\n%d planned edits, nothing saved (dry run)" % len(plan))
        return 0

    wiki = Wiki()
    who = wiki.login()
    interval = INTERVAL_FLAGGED if "bot" in who.get("groups", []) else INTERVAL_UNFLAGGED
    print("logged in as %s (groups: %s), one save every %d s" % (
        who["name"], ", ".join(who.get("groups", [])), interval))
    done = skipped = failed = 0
    last_save = 0.0
    for i, item in enumerate(plan, 1):
        head = "%d. %s" % (i, item["title"])
        cur = wiki.live(item["pageid"])
        if cur["revid"] != item["baserevid"] or cur["text"] != item["old_text"]:
            print(head + ": skipped, the page changed after the plan was made")
            log({"pageid": item["pageid"], "title": item["title"], "result": "skipped-changed",
                 "live_revid": cur["revid"]})
            skipped += 1
            continue
        wait = interval - (time.time() - last_save)
        if wait > 0:
            time.sleep(wait)
        params = {"action": "edit", "pageid": item["pageid"], "text": item["new_text"],
                  "summary": item["summary"], "baserevid": item["baserevid"],
                  "starttimestamp": cur["now"], "nocreate": 1, "assert": "user",
                  "assertuser": BOT_USER, "maxlag": MAXLAG, "bot": 1, "token": wiki.csrf}
        if item.get("minor"):
            params["minor"] = 1
        res = wiki.post(**params)
        last_save = time.time()
        edit = res.get("edit", {})
        if edit.get("result") != "Success" or "nochange" in edit:
            print(head + ": NOT saved: %s" % json.dumps(res.get("error", edit))[:300])
            log({"pageid": item["pageid"], "title": item["title"], "result": "error",
                 "response": res.get("error", edit)})
            failed += 1
            code = res.get("error", {}).get("code", "")
            if code in FATAL_ERRORS or "captcha" in edit:
                print("stopping: %s" % (code or "the wiki asked for a CAPTCHA"))
                break
            continue
        after = wiki.live(item["pageid"])
        ok = after["revid"] == edit.get("newrevid") and after["text"].rstrip() == item["new_text"].rstrip()
        print(head + ": saved as revision %s, %s" % (edit.get("newrevid"), "verified" if ok else "CHECK FAILED"))
        log({"pageid": item["pageid"], "title": item["title"], "result": "ok" if ok else "verify-failed",
             "oldrevid": edit.get("oldrevid"), "newrevid": edit.get("newrevid")})
        if ok:
            done += 1
        else:
            failed += 1
            print("stopping after a failed check")
            break
    print("\nsaved and verified %d, skipped %d, failed %d" % (done, skipped, failed))
    return 0 if failed == 0 else 1


def main(argv):
    if len(argv) >= 2 and argv[1] == "login":
        who = Wiki().login()
        rights = set(who.get("rights", []))
        print("logged in as %s (groups: %s)" % (who["name"], ", ".join(who.get("groups", []))))
        print("can edit pages: %s" % ("yes" if "edit" in rights else
              "NO, add the grant Edit existing pages on Special:BotPasswords"))
        return 0 if "edit" in rights else 1
    if len(argv) >= 3 and argv[1] == "run":
        return run(argv[2], "--dry" in argv[3:])
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
