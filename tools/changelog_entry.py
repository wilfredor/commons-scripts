"""Add the changelog entry of the version just deployed.

    python3 tools/changelog_entry.py [batch|voter|review] "<change>" ["<change>" ...]

Run it after `upload_fpc_scripts.py ... batch` (or `... voter`, `... review`); the target
defaults to batch. It reads the page history of the script, takes its latest
save as the version just deployed, checks that the save carries that number
in SCRIPT_VERSION, and writes the entry at the top of the script's changelog
in deploy_script_docs.py, with links to the code of the version and to what
changed since the one before. Publishing the changelog is still a step of its
own.

Each change is one sentence a user would notice, in the words of the page.
"""
import datetime
import os
import re
import sys

import requests

from commons import API

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = os.path.join(HERE, 'deploy_script_docs.py')
# Each script that keeps a changelog: its page, and its changelog page.
TARGETS = {
    'batch': ('User:Wilfredor/commons-batch-uploader/core.js', 'User:Wilfredor/commons-batch-uploader/Changelog'),
    'voter': ('User:Wilfredor/fpc-voter.js', 'User:Wilfredor/fpc-voter/Changelog'),
    'review': ('User:Wilfredor/commons-licence-review.js', 'User:Wilfredor/commons-licence-review/Changelog'),
}
# Saves made before the script moved to the page above. The batch uploader was
# on User:Wilfredor/commons-batch-uploader.js up to version 222, revision
# 1321980887, and that page now holds the loader.
EARLIER = {'batch': (222, 1321980887)}
HEADERS = {'User-Agent': 'Wilfredor-deploy-check/1.0 (changelog entry)'}


def history(script):
    """Every save of the script, oldest first."""
    revs = []
    params = {'action': 'query', 'prop': 'revisions', 'titles': script, 'rvprop': 'ids|timestamp|user',
              'rvlimit': 'max', 'rvdir': 'newer', 'format': 'json', 'formatversion': 2}
    while True:
        data = requests.get(API, params=params, headers=HEADERS, timeout=60).json()
        revs += data['query']['pages'][0].get('revisions', [])
        if 'continue' not in data:
            return revs
        params.update(data['continue'])


def main():
    args = sys.argv[1:]
    target = args.pop(0) if args and args[0] in TARGETS else 'batch'
    script, changelog = TARGETS[target]
    key = "PAGES['%s'] = \"\"\"" % changelog
    changes = [c.strip() for c in args if c.strip()]
    if not changes or any(c.startswith('-') for c in changes):
        print(__doc__)
        return 1
    revs = history(script)
    base, last_before = EARLIER.get(target, (0, None))
    number, latest = base + len(revs), revs[-1]
    before = revs[-2] if len(revs) > 1 else {'revid': last_before}
    raw = requests.get('https://commons.wikimedia.org/w/index.php',
                       params={'title': script, 'action': 'raw', 'oldid': latest['revid']},
                       headers=HEADERS, timeout=60).text
    stamped = re.search(r"SCRIPT_VERSION = 'v(\d+) ", raw)
    if not stamped or int(stamped.group(1)) != number:
        print('The latest save does not say it is version %d (it says %s). Deploy first, '
              'with the version stamp.' % (number, stamped and stamped.group(1)))
        return 1
    day = datetime.date.fromisoformat(latest['timestamp'][:10])
    entry = ('== Version %d ==\n%d %s %d · [[Special:PermanentLink/%d|code]] · '
             '[[Special:Diff/%d/%d|changes]]\n%s\n\n' % (
                 number, day.day, day.strftime('%B'), day.year, latest['revid'],
                 before['revid'], latest['revid'], '\n'.join('* ' + c for c in changes)))
    src = open(DOCS, encoding='utf-8').read()
    start = src.index(key) + len(key)
    # Only this page: the next heading in the file may belong to another one.
    end = src.index('"""', start)
    if '== Version %d ==' % number in src[start:end]:
        print('Version %d already has an entry.' % number)
        return 1
    if '\n== ' not in src[start:end]:
        print('The changelog of %s has no heading to put the entry above.' % target)
        return 1
    first = src.index('\n== ', start) + 1
    open(DOCS, 'w', encoding='utf-8').write(src[:first] + entry + src[first:])
    print('Added the entry of version %d (revision %d).' % (number, latest['revid']))
    return 0


if __name__ == '__main__':
    sys.exit(main())
