"""Wikimedia Commons helper: login + read/edit via MediaWiki API."""
import os
import sys
import time
import json
import requests

API = "https://commons.wikimedia.org/w/api.php"
UA = "WilfredorHelper/0.1 (User:Wilfredor; wilfredor@gmail.com) python-requests/2.32"

class Commons:
    def __init__(self, user, password):
        self.s = requests.Session()
        self.s.headers.update({"User-Agent": UA})
        self.user = user
        self.password = password
        self.csrf = None

    def _get(self, **params):
        params.setdefault("format", "json")
        r = self.s.get(API, params=params, timeout=30)
        r.raise_for_status()
        return r.json()

    def _post(self, **data):
        data.setdefault("format", "json")
        r = self.s.post(API, data=data, timeout=30)
        r.raise_for_status()
        return r.json()

    def login(self):
        tok = self._get(action="query", meta="tokens", type="login")
        login_token = tok["query"]["tokens"]["logintoken"]
        res = self._post(
            action="login",
            lgname=self.user,
            lgpassword=self.password,
            lgtoken=login_token,
        )
        if res.get("login", {}).get("result") != "Success":
            raise RuntimeError(f"login failed: {res}")
        # whoami
        who = self._get(action="query", meta="userinfo")
        me = who["query"]["userinfo"]
        # A deploy writes User:<name>/*.js pages, and MediaWiki refuses those
        # to anyone else with "customjsprotected: it contains another user's
        # personal settings". Seen once on 2026-09-20, succeeding on the
        # retry. Whatever caused it, the session identity is worth asserting
        # here rather than letting the edit be attempted and reading the
        # refusal off the wiki, where it looks like a permissions problem
        # with the page instead of a login problem with the run.
        bare = self.user.split("@")[0].replace("_", " ")
        if "anon" in me or me.get("name", "").replace("_", " ") != bare:
            raise RuntimeError(
                "logged in as %r, expected %r: refusing to edit anyone's "
                "personal .js pages as the wrong user" % (me.get("name"), bare)
            )
        self.csrf = self._get(action="query", meta="tokens")["query"]["tokens"]["csrftoken"]
        return me

    def category_members(self, cat, types=("file", "subcat"), limit=500):
        """Yield members of a category. types: file|subcat|page."""
        cont = {}
        cmtype = "|".join(types)
        while True:
            params = dict(
                action="query", list="categorymembers",
                cmtitle=cat, cmlimit=limit, cmtype=cmtype,
            )
            params.update(cont)
            data = self._get(**params)
            for m in data["query"]["categorymembers"]:
                yield m
            if "continue" in data:
                cont = data["continue"]
            else:
                break

    def page_wikitext(self, title):
        data = self._get(action="parse", page=title, prop="wikitext")
        return data["parse"]["wikitext"]["*"]

    def page_info_batch(self, titles):
        data = self._get(action="query", titles="|".join(titles), prop="info")
        pages = data.get("query", {}).get("pages", {})
        out = {}
        for _, page in pages.items():
            if "missing" in page:
                continue
            out[page["title"]] = page
        return out

    def mediainfo_entities(self, mids):
        data = self._get(action="wbgetentities", ids="|".join(mids))
        return data.get("entities", {})

    def edit_mediainfo(self, mid, patch, summary):
        return self._post(
            action="wbeditentity",
            id=mid,
            data=json.dumps(patch, ensure_ascii=False),
            summary=summary,
            token=self.csrf,
            bot=1,
        )

    def create_claim(self, entity_id, property_id, value, summary):
        return self._post(
            action="wbcreateclaim",
            entity=entity_id,
            property=property_id,
            snaktype="value",
            value=json.dumps(value, ensure_ascii=False),
            summary=summary,
            token=self.csrf,
            bot=1,
        )

    def upload(self, path, filename, text, comment, ignore_warnings=False):
        """Upload a local file in one request.

        Warnings are NOT ignored by default, so an existing name or an exact
        duplicate comes back as a warning instead of quietly overwriting
        somebody's file.
        """
        data = dict(
            action="upload",
            filename=filename,
            text=text,
            comment=comment,
            token=self.csrf,
            format="json",
        )
        if ignore_warnings:
            data["ignorewarnings"] = 1
        with open(path, "rb") as fh:
            r = self.s.post(
                API, data=data,
                files={"file": (filename, fh, "application/octet-stream")},
                timeout=300,
            )
        r.raise_for_status()
        return r.json()

    def edit(self, title, text, summary, minor=False, bot=True):
        # The API reads a boolean parameter as true whenever it is PRESENT,
        # whatever its value: minor=0 marked every deploy as a minor edit (the
        # promotion filer deploy of 2026-11-20, rev 1303925473, among them) and
        # bot=0 asked for the very flag it meant to refuse. So each is sent
        # only when it is meant.
        data = dict(action="edit", title=title, text=text, summary=summary,
                    token=self.csrf)
        if bot:
            data["bot"] = 1
        if minor:
            data["minor"] = 1
        return self._post(**data)

    def user_contribs_categories(self, user, limit=50):
        """Sample recent uploads by user, return categories seen."""
        cats = {}
        data = self._get(
            action="query", list="usercontribs",
            ucuser=user, ucnamespace=6, uclimit=limit,
            ucprop="title|timestamp",
        )
        files = [c["title"] for c in data["query"]["usercontribs"]]
        for f in files[:limit]:
            try:
                d = self._get(action="query", titles=f, prop="categories", cllimit=50)
                pages = d["query"]["pages"]
                for _, p in pages.items():
                    for c in p.get("categories", []):
                        cats[c["title"]] = cats.get(c["title"], 0) + 1
            except Exception as e:
                print(f"skip {f}: {e}", file=sys.stderr)
            time.sleep(0.1)
        return cats, files


def load_creds():
    p = os.path.expanduser("~/commons-helper/.creds")
    with open(p) as f:
        u, pw = f.read().strip().split("\n")[:2]
    return u.strip(), pw.strip()


if __name__ == "__main__":
    u, pw = load_creds()
    c = Commons(u, pw)
    info = c.login()
    print("logged in as:", info["name"], "id:", info["id"])
