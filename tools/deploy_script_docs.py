"""Create the user-script category, the per-script documentation pages, and tag
each .js page so both the source and its documentation are findable.

Run:
    python3 deploy_script_docs.py --dry              # print what would change
    python3 deploy_script_docs.py                    # create what is missing
    python3 deploy_script_docs.py --update --dry     # diff the live pages
    python3 deploy_script_docs.py --update           # rewrite them from here

Why the tag line looks like `// [[Category:...|Key]] <nowiki>`:
a .js page IS parsed for categories and templates, so wikitext living inside
the code leaks. QICvote.js currently transcludes {{Oppose}}, {{S}}, {{O}} and
{{LangSwitch}}, and the three FPC scripts sit in "User pages with broken file
links", purely because they BUILD that wikitext in string literals. The
unclosed <nowiki> after the category link neutralises everything below it,
which is the convention other Commons scripts use (see User:Aeroid/CatComplete.js).
"""
import difflib
import os
import sys

from commons import Commons

HERE = os.path.dirname(os.path.abspath(__file__))
SRC_DIR = os.path.join(os.path.dirname(HERE), 'src')
# The credentials are NOT in this repository and must never be. They stay in
# the working directory they have always been in.
CREDS = os.path.join(os.path.expanduser('~'), 'commons-helper', '.creds')


CATEGORY = 'Category:User scripts by Wilfredor'

CATEGORY_TEXT = """User scripts written or maintained by [[User:Wilfredor|Wilfredor]] for use on \
Wikimedia Commons.

Each script has a documentation page here; the source lives at the matching \
<code>.js</code> subpage of [[User:Wilfredor]]. Scripts marked as a ''personal copy'' \
are local copies of gadgets written by other contributors, kept so that changes to \
the site gadget cannot break the workflow mid-task; credit for those belongs to \
their original authors.

[[Category:Commons user scripts|Wilfredor]]
[[Category:Wilfredor|User scripts]]
"""

INSTALL = """== Installation ==
Add this line to [[Special:MyPage/common.js]] and reload with {{key press|Ctrl|Shift|R}}:

<syntaxhighlight lang="javascript">
importScript('User:Wilfredor/%s.js');
</syntaxhighlight>
"""

FOOT = "\n[[Category:User scripts by Wilfredor|%s]]\n"


def doc(name, infobox, body, sortkey=None):
    return infobox + '\n' + body + '\n' + (INSTALL % name) + (FOOT % (sortkey or name))


# A screenshot slot for {{Infobox user script}}. The template feeds it to
# Module:InfoboxImage, so a bare "File:x.jpg" is enough.
SHOT = (
    ' | screenshot = File:%s\n'
    ' | screenshotsize = 300px\n'
    ' | screenshot-caption = %s\n'
)


def infobox(name, desc, author, status, updated, extra=''):
    return (
        '{{Infobox user script\n'
        ' | name = %s\n'
        ' | desc = %s\n'
        ' | author = %s\n'
        ' | status = %s\n'
        ' | updated = %s\n'
        ' | source = [[User:Wilfredor/%s.js]]\n'
        '%s}}\n' % (name, desc, author, status, updated, name, extra)
    )


PAGES = {}

# ---------------------------------------------------------------- new scripts

PAGES['User:Wilfredor/commons-nominator'] = doc(
    'commons-nominator',
    infobox('commons-nominator',
            'Nominate a file for FP, QI or VI from its own file page',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-06-13',
            SHOT % ('Commons nominator user script, Quality Image dialog.jpg',
                    'The Quality Image dialog, opened from the file page')),
    """== Overview ==

'''commons-nominator''' adds three nomination buttons to every file page, one per \
review process:

* '''⭐ FP''', [[Commons:Featured picture candidates|Featured picture candidates]]. \
Opens a dialog, builds the nomination subpage and the day-page entry, and offers a \
gallery picker for the target [[Commons:Featured pictures|gallery]] section.
* '''🅀 QIC''', [[Commons:Quality images candidates|Quality images candidates]]. \
Appends the candidate to the current day's list.
* '''Ⓥ VIC''', [[Commons:Valued image candidates|Valued image candidates]]. \
Creates the candidate subpage and adds the {{tl|VICs}} entry, with a scope field \
pre-filled from the file's categories.

The per-process limits are enforced before anything is written: QIC allows five \
nominations per day, FPC allows two open nominations (plus two more under the \
sub-quota), and VIC has no daily cap. A nomination that would break a rule is \
refused with the reason, rather than written and reverted later.

== Notes ==

* Nothing is ever written without an explicit click on the confirmation button.
* Companion scripts: [[User:Wilfredor/fpc-voter|fpc-voter]] (voting and review) \
and [[User:Wilfredor/fpc-archiver|fpc-archiver]] (closing and archiving).
""")

PAGES['User:Wilfredor/commons-batch-uploader'] = doc(
    'commons-batch-uploader',
    infobox('commons-batch-uploader',
            'Describe a batch of files first, upload them in a background queue',
            '[[User:Wilfredor|Wilfredor]]', 'Experimental', '2026-08-25',
            SHOT % ('Batch upload user script on Wikimedia Commons, metadata form.jpg',
                    'The form of one queued file')),
    """== Overview ==

'''commons-batch-uploader''' is an alternative to [[Special:UploadWizard]] for large \
batches. UploadWizard transports every file to the upload stash ''before'' it opens \
the Describe step, so a batch of several hundred files means waiting at a progress \
bar before any metadata can be typed.

This script inverts that order:

# Pick the files. Nothing is transported yet.
# Write the metadata immediately, per file, or by copying the fields of one file \
down to every file below it.
# Press '''Publish'''. A background queue uploads each file and publishes it as \
soon as ''its own'' metadata is ready, three files at a time.

[[File:Batch upload user script on Wikimedia Commons, copying metadata down the queue.jpg|thumb|center|600px|Copying the metadata of one file down the queue, one checkbox per field]]

Because publication follows the upload immediately, the six-hour lifetime of the \
[[mw:Manual:$wgUploadStashMaxAge|upload stash]] is never a factor, unlike the \
describe-after-upload order, where a long description session can outlive the \
stashed bytes it describes.

== What survives a reload ==

The queue lives in the browser's IndexedDB: metadata, per-file state and the \
<code>filekey</code> of anything already stashed. If the tab is closed, the browser \
crashes or the connection drops, reopening the tool restores every description you \
typed. File contents are deliberately ''not'' stored. A batch is easily several \
gigabytes and the storage quota is not. Files added with '''Add a folder''' are \
found again by themselves, because the browser remembers the permission for that \
folder; files dropped one at a time have to be picked again, and are matched back \
to their metadata by name, size and modification date.

== Notes and limitations ==

* The tab must stay open while the queue runs. A user script cannot register a \
service worker, so there is no way to keep uploading in the background.
* Warnings are ''not'' suppressed when a file is stashed. A duplicate or a taken \
name is shown before publication, with a "Publish anyway" button.
* Destination names are checked against Commons in batches of fifty before anything \
is transported.
* The queue starts paused: nothing leaves the browser until '''Publish''' is \
pressed, and "Preview wikitext" shows exactly what will be published.
* Coordinates typed in the '''Location''' field are written into the JPEG itself as \
well as onto the file page, when the photograph says something different or carries \
none of its own. The field says so before it happens, and nothing else inside the \
file is touched.
* Chunked transport, offset continuation and assembly polling come from MediaWiki \
core's own <code>mw.Api</code> upload module, not from a reimplementation.
""")

PAGES['User:Wilfredor/justReplace'] = doc(
    'justReplace',
    infobox('justReplace',
            'Replace a file everywhere it is used, without deleting it',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2024-07-30'),
    """== Overview ==

'''justReplace''' exposes the file-replacement half of \
[[MediaWiki:AjaxQuickDelete.js|AjaxQuickDelete]] on its own: it replaces every use \
of a file, on every wiki, with another file, without going through a deletion \
request first.

It builds on [[MediaWiki:Gadget-libGlobalReplace.js|libGlobalReplace]], which does \
the cross-wiki edits either through CORS under the current account or through the \
delinker, and reports progress per wiki.

== Notes ==

* The replacement runs under '''your''' account on every wiki it touches, so the \
edits appear in your global contributions.
* Requires the AjaxQuickDelete gadget to be active, since it reuses its dialog.
""")

PAGES['User:Wilfredor/QICvote'] = doc(
    'QICvote',
    infobox('QICvote',
            'Review Quality image candidates from the candidate list',
            '[[User:Wilfredor|Wilfredor]]', 'Superseded by the site gadget',
            '2025-02-21'),
    """== Overview ==

'''QICvote''' adds a review bar to \
[[Commons:Quality images candidates/candidate list]]: a promote / decline / discuss \
selector next to each candidate, a filter to show only one class of nomination, a \
toggle to hide the descriptions, and a single '''Confirm reviews''' button that \
writes every decision in one pass, section by section.

== Status ==

The maintained version of this script is the site gadget \
[[MediaWiki:Gadget-QICvote.js]], which can be enabled from \
[[Special:Preferences#mw-prefsection-gadgets|your gadget preferences]], no \
installation needed. This user-space page is an older, divergent copy kept for \
reference; prefer the gadget.
""")

PAGES['User:Wilfredor/Gadget-QInominator'] = doc(
    'Gadget-QInominator',
    infobox('Gadget-QInominator',
            'Personal copy of the QInominator gadget',
            'Originally [[User:Dschwen|Dschwen]]; copy maintained by '
            '[[User:Wilfredor|Wilfredor]]', 'Personal copy', '2025-02-19'),
    """== Overview ==

A local copy of the Commons gadget [[MediaWiki:Gadget-QInominator.js]], which adds a \
'''nominate for QI''' control to file pages and keeps a basket of pending \
nominations in the browser's local storage until they are submitted to \
[[Commons:Quality images candidates|Quality images candidates]] in one go.

== Status ==

'''This is not an original script.''' Credit belongs to [[User:Dschwen|Dschwen]], who \
wrote the gadget in 2011, and to its later maintainers. The copy exists only so that \
a change to the site gadget cannot break a nomination session in progress. If you \
want this functionality, enable '''QInominator''' in \
[[Special:Preferences#mw-prefsection-gadgets|your gadget preferences]] instead of \
installing this page.
""", sortkey='QInominator')

# ------------------------------------------------- category tags for .js pages
# name -> sort key. Verbatim copies of other people's gadgets are left untagged.
PAGES['User:Wilfredor/commons-listfiles-editor'] = doc(
    'commons-listfiles-editor',
    infobox('commons-listfiles-editor',
            'Rename, describe and categorise files from Special:ListFiles',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-09-04',
            SHOT % ('ListFiles editor user script on Wikimedia Commons.jpg',
                    'A row of [[Special:ListFiles]] opened for editing')),
    """== Overview ==

'''commons-listfiles-editor''' turns [[Special:ListFiles]] into a place where files can be edited, instead of a list you leave in order to edit them.

[[Special:ListFiles]] shows a hundred files at once with their thumbnails, which is exactly the view in which you notice that several are still called <code>Untitled-2.jpg</code>, that a description is in the wrong language, or that a whole shoot never got its category. Acting on any of that meant opening each file page, editing, going back and losing your place.

== What it adds ==

* A '''pencil''' in every row. It opens a form under that row with the file's '''name''', its '''descriptions''' and its '''categories''', read from the file page itself. The name is only there if you may rename files.
* '''One line per language''' in that form. A file page can describe the file in as many languages as it likes, so the form shows every one it has, the language box completes the code as it is typed, and ''Add a description'' gives the file another one.
* A '''tick box''' in every row, and a bar above the table that adds or removes one category across every ticked file, one page at a time. The boxes take a '''shift-click''': tick one, shift-click another, and every row between them follows.

== What it does not do ==

The ''Description'' column of that table is the '''upload comment''', the summary typed when the file was sent. MediaWiki keeps it in the image table and nothing can edit it. The description this script writes is the one on the file page, inside <code>{{tl|Information}}</code>, which is the one readers see.

== How it edits ==

Every page edit is '''surgical'''. The description parameter and the category lines are replaced where they stand and the rest of the page is left byte for byte as it was: a file page carries assessments, structured data and templates that no script should rewrite because it was asked to fix a typo. A category that stays keeps its sort key, so a deliberate sort goes on sorting where it did.

Renaming uses <code>action=move</code>, so it needs the [[Commons:File renaming|file mover]] right, and the form shows the name, the reason and the redirect box only to an account that holds it: offering a field whose save Commons is going to refuse is worse than not offering the field. A rename leaves a redirect behind, so everything linking to the old name keeps working, and the box that leaves the redirect out is shown to accounts that hold <code>suppressredirect</code>, because without that right the redirect is created whatever the box says. The extension cannot be changed: Commons refuses a rename that does, because the extension says what the file is.

Each save checks the revision it read, so an edit made by someone else while the form was open is refused instead of overwritten.
""")

PAGES['User:Wilfredor/commons-subcat-overlap'] = doc(
    'commons-subcat-overlap',
    infobox('commons-subcat-overlap',
            'Which files in a category are also in a category below it',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-09-04'),
    """== Overview ==

'''commons-subcat-overlap''' answers one question on a category page: which files sitting directly in this category are also in a category below it, and through what path?

A category page lists the files it holds and, separately, the subcategories under it. It never shows the overlap between the two, and finding it by hand means opening every subcategory and comparing lists.

== What it adds ==

* '''Nothing to press.''' The page reads itself as it opens and the marks are there when you arrive. A category with more than a hundred subcategories waits instead, with the reading behind a word in the line, since the cost rises with the width of the tree. <code>window.commonsSubcatOverlapAuto = false</code> puts every category behind that word.
* '''One line''' immediately above the files, under the ''Media in category'' heading, with a bar that walks while it reads. It looks one level down, which is where nearly all the overlap sits; <code>window.commonsSubcatOverlapDepth = 2</code> goes deeper.
* '''It reads the files the page is showing.''' A category of nine thousand comes in pages of two hundred, and each page reads itself as it is opened, so every finding is in front of you rather than on a page you are not on.
* The line says how many files were read, how many are also below and how many of those nothing explains. Everything else is on the thumbnails.
* The answer written '''on the category page's own thumbnails'''. Whether a photograph belongs in both categories depends on what it shows, so the finding has to reach you where the picture is. A marked thumbnail says what it is also in, one subcategory named outright or a count that opens into the list, and why it was read the way it was. There is no list of results anywhere, because a list beside the thumbnails is the same findings twice with a scroll between them.
* A tag on the groups whose subcategory carries {{tl|Non-diffusing subcategory}}, which says outright that its content is in the parent as well, and a tag on the groups that hold a single file.
* '''How many places each file is below in''', on the file itself. A photograph in five subcategories is almost always a general view, a street with five buildings on it or a group with five people in it, while a photograph in exactly one is where the parent may have nothing left to say.

== What it does not do ==

It '''never edits anything'''. No page is written, no maintenance category is added, no backlog page is built and nothing is queued for anybody else. The result lives in the browser tab and goes when the tab goes.

That is deliberate. A file being in a category and below it is a description of the tree, not a fault: a photograph can belong both in a street and in a building on that street, and a group photograph can belong both in a category for the group and in the category of one person in it. Whether a particular file is redundant depends on what it shows, which is not in the category tree.

== Why it groups ==

Measured on [[:Category:Second Avenue, Seattle]]: 617 files, 81 subcategories, 252 files also below, through 55 relationships. File by file that is 252 things to read. By relationship it is 55 lines, the top of which are whole buildings on that street, which is a street-and-building structure rather than 76 mistakes. Seven relationships held a single file, and those are the ones worth a human's attention.

[[:Category:Members of the Seattle City Council]], the other case raised in the proposal: 71 files, 60 subcategories, 13 files also below, through 10 relationships, 4 of them holding a single file.

== What it can and cannot tell you ==

The category tree can say that a file is in a category and below it. It cannot say whether that is right, because that depends on what the photograph shows. What the tool does instead is separate the findings that something explains from the ones that nothing explains yet, and say which is which.

Two readings are cheap and come with the run. A file that is below in several places at once is almost always a general view, a street with five buildings on it or a group with five people in it. A file whose own name carries the subject of this category is a file about this category, and on [[:Category:Second Avenue, Seattle]] that is how most of them read. Of the 252 findings there, 109 are below in several places, 73 name the avenue in their own file name, and 70 are left to look at. On [[:Category:Members of the Seattle City Council]], 9 of 13 are below in several places and 4 are left.

One reading is expensive, one request per file, so it runs over the files that are left rather than over all of them, and only offers itself instead when there are more than twenty five. It reads their edit summaries and asks whether this category was added in the same edit as the one below it, added afterwards, or was here first while the file was filed below later. Only the last of those looks like something forgotten, and it is the one that gets a border of its own. A file somebody decided goes quiet, a file whose history says nothing keeps the border it had. Measured on 22 of the ones left in that street category, 8 were the same edit, 4 were added afterwards, 1 had the shape of an oversight and 9 said nothing.

The borders are the whole of it. Pale means something explains this file, amber means nothing does yet, red means this category was here first and the file was filed below afterwards. Hovering says which in words.

Categories marked with {{tl|User category}} are exempt from over-categorisation by the rule itself, and the panel says so instead of listing findings.

Nothing here is a verdict. Every mark carries the reason it was read that way, and where nothing explains a file the tool says nothing rather than calling it wrong.

== How it reads ==

The crawl keeps a visited set, so a category is walked once and a cycle in the tree ends instead of running for ever. It stops at 300 categories and 5000 files, and says so in the panel when it does: a truncated answer that looks complete is worse than no answer.

Each batch of files is asked only about the categories the crawl found, which keeps the answers small and exact. Batches are bounded by URL length rather than by count, because fifty long Commons file names plus fifty category names exceed what a GET request is allowed to carry. Measured on Second Avenue, Seattle: 49 requests.

Proposed and discussed at [[Commons:Village pump]], 27 August 2026.
""")

PAGES['User:Wilfredor/commons-fp-qi'] = doc(
    'commons-fp-qi',
    infobox('commons-fp-qi',
            'Your featured pictures that were never nominated as quality images',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-09-07'),
    """== Overview ==

'''commons-fp-qi''' lists your own featured pictures that are not also quality images.

A featured picture has already cleared a higher bar than a quality image asks for, so a featured picture without the second assessment is nearly always an oversight rather than a judgement. Finding them means opening your featured pictures one at a time and looking for the assessment, so nobody does it and the gap grows quietly.

A link in the toolbox opens the list from any page. It reads <code>Category:Featured pictures by User:</code> followed by your own account name, for example [[:Category:Featured pictures by User:Wilfredor]], asks which of those files are also in [[:Category:Quality images]], and shows the ones that are not, as a grid of thumbnails large enough to decide from. It reads fifty files per request and shows the running count while it goes.

The account name comes from the session, so the list is always your own and there is nothing to type. That is also why this page cannot show your own category as a link: a wiki page is parsed once and cached for every reader, so there is no variable that could hold the name of the person looking at it.

== Why it reads the category and not a search ==

The obvious way to ask this is a search for the assessment template with <code>featured</code> set and <code>quality</code> unset. That was tried first and it is wrong. The template is written several ways, so the search misses quality images whose assessment does not match the pattern, and every miss is a picture offered for a nomination it already has.

Measured on [[:Category:Featured pictures by User:Wilfredor]] on 7 September 2026: the search answered 245, the category answers 84. There are 212 featured pictures in it and 128 of them are already quality images. Category membership is maintained by the assessment templates themselves and does not care how they were typed.

One request answers both questions for fifty files, because <code>clcategories</code> filters the returned category list down to the single category being asked about, so a file that comes back with no categories array is a file that is not in it.

== What it does not do ==

'''It never edits any page.''' It does not nominate either. [[User:Wilfredor/commons-nominator|commons-nominator]] already does that, and already knows what makes it safe: the five per day cap, whether the file is on the candidate list already, whether the image is the current user's own work, and how today's date heading is spaced. A second copy of any of that would be two copies of one rule in two files that can drift apart, and the cap is the one that would break first.

What it adds instead is how many of today's five nominations are left, read from the same candidate list the nominator writes to, so you do not open twenty pictures for three slots. Each picture links to its own file page, where the nominator's button is.

== Eligibility ==

Quality images must be the work of a Wikimedian, which holds by construction for your own featured pictures, and this is why the list is limited to the logged in user. Photographic reproductions of two dimensional works of art made by a Wikimedian are eligible as well and the guidelines say so, so the paintings in the list are not mistakes. Whether a given picture is worth a nomination is not something the list tries to judge; it shows the picture at a size you can decide from.
""")

TAGS = {

    'commons-listfiles-editor.js': 'commons-listfiles-editor',
    'commons-subcat-overlap.js': 'commons-subcat-overlap',
    'commons-fp-qi.js': 'commons-fp-qi',
    'fpc-voter.js': 'fpc-voter',
    'fpc-archiver.js': 'fpc-archiver',
    'commons-nominator.js': 'commons-nominator',
    'commons-batch-uploader.js': 'commons-batch-uploader',
    'QICvote.js': 'QICvote',
    'justReplace.js': 'justReplace',
    'webamp.js': 'webamp',
    'webamp-test.js': 'webamp-test',
}

# Existing documentation pages that only need the category appended.
APPEND_CATEGORY = {
    'User:Wilfredor/fpc-voter': 'fpc-voter',
    'User:Wilfredor/fpc-archiver': 'fpc-archiver',
    'User:Wilfredor/webamp': 'webamp',
}

SUMMARY = 'Documentation and categorisation of my user scripts'


def main():
    dry = '--dry' in sys.argv
    # Without this the tool only creates what is missing, so a hand edit on the
    # wiki is never overwritten by accident. With it the pages below become the
    # source of truth again, which is what you want after editing this file.
    update = '--update' in sys.argv
    with open(CREDS) as f:
        user, pwd = [line.strip() for line in f.readlines()[:2]]
    c = Commons(user, pwd)
    print('logged in as:', c.login())

    def content(title):
        data = c._get(action='query', prop='revisions', titles=title,
                      rvprop='content', rvslots='main', formatversion=2)
        page = data['query']['pages'][0]
        if 'missing' in page:
            return None
        return page['revisions'][0]['slots']['main']['content']

    def write(title, text, summary):
        if dry:
            print('--- WOULD WRITE %s (%d bytes)' % (title, len(text)))
            return
        print(c.edit(title, text, summary, bot=False))

    # 1. the category itself
    if content(CATEGORY) is None:
        write(CATEGORY, CATEGORY_TEXT, SUMMARY)
    else:
        print('category already exists, left alone')

    # 2. new documentation pages
    for title, text in PAGES.items():
        cur = content(title)
        if cur is not None:
            if not update:
                print('SKIP (already exists):', title)
                continue
            if cur.strip() == text.strip():
                print('SKIP (unchanged):', title)
                continue
            if dry:
                print('--- DIFF', title)
                sys.stdout.writelines(difflib.unified_diff(
                    cur.splitlines(True), text.splitlines(True),
                    'live', 'generated'))
        write(title, text, SUMMARY)

    # 3. existing documentation pages: append the category only
    for title, sortkey in APPEND_CATEGORY.items():
        cur = content(title)
        if cur is None:
            print('SKIP (missing):', title)
            continue
        if 'User scripts by Wilfredor' in cur:
            print('SKIP (already categorised):', title)
            continue
        write(title, cur.rstrip('\n') + '\n' + (FOOT % sortkey), SUMMARY)

    # 4. tag the source pages
    for name, sortkey in TAGS.items():
        title = 'User:Wilfredor/' + name
        cur = content(title)
        if cur is None:
            print('SKIP (missing):', title)
            continue
        if 'User scripts by Wilfredor' in cur:
            print('SKIP (already tagged):', title)
            continue
        tag = '// [[Category:User scripts by Wilfredor|%s]] <nowiki>\n' % sortkey
        write(title, tag + cur,
              'Categorise this script and stop its source from being parsed as wikitext')


if __name__ == '__main__':
    main()
