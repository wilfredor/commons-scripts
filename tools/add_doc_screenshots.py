#!/usr/bin/env python3
"""Put the documentation screenshots on the live user script pages.

The pages are edited in place, not regenerated: several of them were written by
hand on the wiki and are far ahead of deploy_script_docs.py. Every edit here is
idempotent, so running it twice changes nothing the second time.

    python3 add_doc_screenshots.py --dry
    python3 add_doc_screenshots.py --post
"""
import difflib
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from commons import Commons, load_creds

SUMMARY = 'Add documentation screenshots'


def shot(fname, size, caption):
    return '[[File:%s|thumb|%s|%s]]\n\n' % (fname, size, caption)


def infobox_shot(fname, caption):
    return (' | screenshot = File:%s\n'
            ' | screenshotsize = 300px\n'
            ' | screenshot-caption = %s\n' % (fname, caption))


def after_source_line(text, name, block):
    """Insert an infobox parameter block after the | source = line."""
    marker = ' | source = [[User:Wilfredor/%s.js]]\n' % name
    if marker not in text:
        raise SystemExit('source line not found on ' + name)
    return text.replace(marker, marker + block, 1)


def insert_before(text, marker, block):
    if marker not in text:
        raise SystemExit('marker not found: ' + marker[:60])
    return text.replace(marker, block + marker, 1)


BATCH_SHOT = 'Batch upload user script on Wikimedia Commons, metadata form.jpg'
BATCH_COPY = ('Batch upload user script on Wikimedia Commons, '
              'copying metadata down the queue.jpg')
LIST_SHOT = 'ListFiles editor user script on Wikimedia Commons.jpg'
# Shots of version 10, taken on 2026-11-26, with one line per language and the
# bar for the ticked files. The form replaces the shot of August in the infobox.
LIST_FORM = 'ListFiles editor user script on Wikimedia Commons, form under a row.png'
LIST_TICKS = ('ListFiles editor user script on Wikimedia Commons, '
              'tick boxes and category bar.png')
NOM_SHOT = 'Commons nominator user script, Quality Image dialog.jpg'
ARCH_SHOT = 'FPC archiver user script on Wikimedia Commons, toolbar.jpg'
VOTER_EXIF = 'FPC voter user script on Wikimedia Commons, technical panel.jpg'
VOTER_REPORT = 'FPC voter user script on Wikimedia Commons, vote report.jpg'

VOTER_SECTION = """=== Readiness, technical panel and vote report ===

""" + shot(VOTER_EXIF, 'right|420px',
           'The technical panel, read from the file metadata: camera and lens, '
           'capture settings, output size against the native resolution of the '
           'camera, authorship, use across the wikis and provenance.') + \
    shot(VOTER_REPORT, 'right|420px',
         'The vote report of a candidate: age, tally, how large the reviewing '
         'panel is so far, and how often comparable nominations were promoted.') + \
    """Next to every nomination the script shows how old it is, the tally so far and \
what it still needs, a readiness pill summarising the automatic image checks, and a \
'''Vote report''' button. The report compares the nomination with the closed \
nominations of the project; it describes the nomination, not the reviewers.

"""


def batch_uploader(text):
    if BATCH_SHOT in text:
        return text
    text = after_source_line(
        text, 'commons-batch-uploader',
        infobox_shot(BATCH_SHOT, 'The form of one queued file'))
    text = text.replace("'''Start queue'''", "'''Publish'''")
    # "Apply to all" has not been the way to reuse metadata for a long time.
    text = text.replace(
        'per file, or with "Apply to all" for the description, the categories '
        'and the licence.',
        'per file, or by copying the fields of one file down to the files '
        'below it.')
    text = text.replace('Start queue', 'Publish')
    text = insert_before(
        text, 'Because publication follows the upload immediately',
        shot(BATCH_COPY, 'center|600px',
             'Copying the metadata of one file down the queue, with a checkbox '
             'for each field that travels'))
    return text


def listfiles(text):
    if LIST_FORM not in text:
        if LIST_SHOT in text:
            text = text.replace('File:' + LIST_SHOT, 'File:' + LIST_FORM, 1)
        else:
            text = after_source_line(
                text, 'commons-listfiles-editor',
                infobox_shot(LIST_FORM, 'A row of [[Special:ListFiles]] opened for editing'))
    if LIST_TICKS not in text:
        text = insert_before(
            text, '== What it does not do ==',
            shot(LIST_TICKS, 'center|760px',
                 'A tick box and a pencil in every row, and the bar that adds one '
                 'category to the ticked files or removes it'))
    return text


def nominator(text):
    if NOM_SHOT in text:
        return text
    return after_source_line(
        text, 'commons-nominator',
        infobox_shot(NOM_SHOT, 'The Quality Image dialog, opened from the file page'))


def archiver(text):
    if ARCH_SHOT in text:
        return text
    return insert_before(
        text, '=== Safety rails ===',
        shot(ARCH_SHOT, 'center|760px',
             'The archiver bar on a candidate page: how many nominations are '
             'ready to close, a warning for under reviewed nominations, and the '
             'dry run switch, which is on by default.'))


def voter(text):
    if VOTER_EXIF in text:
        return text
    return insert_before(text, '== Reporting bugs ==', VOTER_SECTION)


PAGES = [
    ('User:Wilfredor/commons-batch-uploader', batch_uploader),
    ('User:Wilfredor/commons-listfiles-editor', listfiles),
    ('User:Wilfredor/commons-nominator', nominator),
    ('User:Wilfredor/fpc-archiver', archiver),
    ('User:Wilfredor/fpc-voter', voter),
]


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else '--dry'
    if mode not in ('--dry', '--post'):
        print(__doc__)
        return 2
    u, pw = load_creds()
    c = Commons(u, pw)
    c.login()

    for title, fn in PAGES:
        data = c._get(action='query', prop='revisions', titles=title,
                      rvprop='content', rvslots='main', formatversion=2)
        page = data['query']['pages'][0]
        if 'missing' in page:
            print('MISSING:', title)
            continue
        cur = page['revisions'][0]['slots']['main']['content']
        new = fn(cur)
        if new == cur:
            print('unchanged:', title)
            continue
        if mode == '--dry':
            print('=== DIFF', title)
            sys.stdout.writelines(difflib.unified_diff(
                cur.splitlines(True), new.splitlines(True), 'live', 'new', n=1))
            continue
        res = c.edit(title, new, SUMMARY, bot=False)
        print('edited:', title, res.get('edit', {}).get('result'))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
