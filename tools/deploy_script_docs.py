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
            'Nominate files for FP, QI and VI, from the file page and from category thumbnails',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-09-07',
            SHOT % ('Commons nominator user script, Quality Image dialog.jpg',
                    'The Quality Image dialog, opened from the file page')),
    """== Overview ==

'''commons-nominator''' files nominations for the three assessment processes, and it files them '''one edit per click'''. Nothing is ever written without a press, there is no queue running in the background, and every precondition is re-read from the live page at the moment of the click rather than trusted from when the page was loaded.

It works in two places: on a file page, where it adds a row of links, and on a category page, where it writes on the thumbnails themselves.

== On a file page ==

; ⭐ FP, [[Commons:Featured picture candidates]]
: Opens a dialog, creates the nomination subpage, transcludes it at the top of the candidate list, and offers a picker for the target [[Commons:Featured pictures|gallery]] section. It enforces rule 11, the two open nominations per person cap, and refuses rather than guessing when the candidate list cannot be read.
; 🅀 QIC, [[Commons:Quality images candidates]]
: Adds one gallery line under today's UTC date heading. It enforces the five per day cap, refuses a file that already has an open nomination on the list, and refuses a file that is not your own work, which is what [[Commons:Quality images candidates|QIC]] requires.
; Ⓥ VIC, [[Commons:Valued image candidates]]
: Creates the nomination subpage and appends the file to the {{tl|VICs}} list. There is no daily or open cap; scope uniqueness is a reviewer judgement and is surfaced as a reminder rather than enforced.
; 🗓 POTD
: Schedules a featured picture as [[Commons:Picture of the day|Picture of the day]] on the next free date. Hidden on a file that has already been POTD.
; 🖼 Wikidata
: Sets a featured picture as the image (P18) of the item it depicts, when that item has none.
; 🔎 Articles
: Finds English Wikipedia articles the picture could illustrate, which is what a Commons FP needs before it can become an en.wp featured picture.

Each link greys itself out when it cannot act. The QIC link goes grey on a file that is already a quality image, and on a file that is not your own work, with the reason in the tooltip rather than in an error after the click.

== On a category page ==

The answer is written on the category page's own thumbnails, because deciding whether a picture deserves a nomination means looking at the picture.

; 🅰 QI
: On every file on the page that is not already a quality image. '''Green with a halo when the file is a featured picture''' and still has no quality assessment, which is the case worth acting on: a featured picture has already cleared a higher bar than QI asks for, so the gap is nearly always an oversight. Measured on [[:Category:Featured pictures by User:Wilfredor]] on 7 September 2026, 84 of 212 featured pictures had no quality assessment. Grey on any other picture.
; 🗓 POTD, ⭐ en-FP, 🔎 Articles
: On the featured pictures, the same three actions as on the file page.
; Static badges
: A picture that has already been Picture of the Day, or is already featured on English Wikipedia, gets a quiet badge saying so instead of a link that would do nothing.

=== When the QI button is not offered ===

* '''The file is already a quality image.''' Nothing to do.
* '''The file is not a picture.''' A category holds video, audio, PDF and DjVu, and quality image is a picture assessment. The first thing this did on a real page was offer to nominate a two hour video.
* '''A bitmap below two megapixels.''' [[Commons:Image guidelines]]: "Images should have at least 2 real megapixels of information (with the exception of animations, videos, and SVGs)". Below that the nomination is a near certain oppose, so it is not offered. SVGs are exempt by that same sentence and keep the button.
* '''Today's five are already filed.''' Every button on the page turns grey and says so in its tooltip, and clicking does nothing. Nominating from a thumbnail counts down, so the fifth nomination of the day greys out the rest immediately. This costs one extra read of the candidate list per category page, and only when there is at least one button it could apply to.

Whether the picture is your own work is '''not''' checked before the click. It costs one wikitext read per file and a category can hold hundreds, so the check stays at the moment of the click, where it refuses with a reason. A refusal that is about the file rather than about the network removes the button, so the same wrong click is not offered twice.

== How it avoids exceeding the caps ==

Every cap lives in exactly one place. The five per day figure is one constant, read both by the guard that refuses a nomination and by the greyed out hint that explains it, so the two cannot drift apart. The count itself reads parameter 1 of each nomination on the candidate list, which is the nominator's signature; parameter 2 is the reviewer, so a day spent reviewing other people's candidates does not consume your own quota.

The date heading is matched tolerantly. MediaWiki keeps whatever spacing was typed, so both <code>==June 13, 2026==</code> and <code>== June 13, 2026 ==</code> live on the real page, and an exact match would find neither, report zero nominations, and hand back a full day of quota that was already spent.

A failed read is never treated as a zero. If the candidate list cannot be fetched, the nomination is refused rather than filed on the assumption that nothing was filed today.

== On a nomination page ==

On [[Commons:Featured picture candidates]] subpages it adds rename buttons, and when a nomination is opened for editing it checks the two open nominations cap and warns before the edit rather than after.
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

== What it does that UploadWizard does not ==

These four are what the tool says on its own first screen, and they are the reasons to use it rather than [[Special:UploadWizard]]:

* '''Describe first, publish when you choose.''' UploadWizard only lets you type once every file has finished transporting. Here the form is there from the moment you pick them, and nothing reaches Commons until you press '''Publish'''.
* '''The batch survives the tab closing.''' The list, the descriptions and the half sent files are kept in this browser. UploadWizard keeps them on the server for six hours and loses the session with them.
* '''No limit of fifty files.''' That is UploadWizard's cap for anyone without the [[Special:ListGroupRights|mass-upload]] right. A batch here is as long as you like.
* '''Describe one file and copy it down the batch''', or save it as a preset for the next one. Names, dates and coordinates can be fixed for a whole group at once, before anything is sent.

== What survives a reload ==

The queue lives in the browser's IndexedDB: metadata, per-file state and the \
<code>filekey</code> of anything already stashed. If the tab is closed, the browser \
crashes or the connection drops, reopening the tool restores every description you \
typed. File contents are deliberately ''not'' stored. A batch is easily several \
gigabytes and the storage quota is not. A folder dragged onto the \
panel is remembered, so the files in it are found again by themselves the next time; \
files picked one at a time are matched back to their metadata by name, size and \
modification date, and the bar at the top offers to find them in a folder in one \
dialog rather than asking for three hundred files again.

== Describing a batch of small batches ==

A shoot is rarely one subject. The tool is built for a queue that is several small \
batches at once, several people photographed at one event, and it offers three \
things for that shape:

* '''Copy the fields of one file''' onto the files below it or onto the files you \
have ticked, choosing which fields travel. The copy button on the row opens the \
panel under that row, and both the file it copies from and the files it copies onto \
are chosen inside: the source can also be a file already on Commons, named there. \
"None" clears the field boxes in one press when only one field should move, and the \
set you leave stands the next time the panel opens. The same panel will keep those \
fields as a preset instead of copying them, which is how a file page written \
properly months ago becomes the starting point for a new batch.
* '''The categories this queue already uses''' appear as buttons under the \
'''Categories''' box, most recently used first. A category box cannot be pasted \
into, so naming the same three people across a shoot otherwise means typing each \
name again for every photograph. The idea is \
[[User:RoyZuo/WizardCat.js|WizardCat]], by [[User:RoyZuo|RoyZuo]].
* '''Publish only the files you ticked'''. With files ticked the '''Publish''' \
button means those files and says so, "Publish 3 ticked files": only those go, the \
queue stays waiting, and the files you have not corrected yet are still safe to \
work on.
* '''A preset per file''', from the tag beside its name. The tag says which preset \
that file carries and pressing it offers the others, under that row, so giving one \
file a preset in a queue of three hundred is not a drag across the whole list. A \
preset can still be dragged onto a file, and pressing one in the bar applies it to \
everything ticked.

== Notes and limitations ==

* Every row asks for the four things that change from one file to the next. The \
rest, source, author, licence, location and other information, is behind one \
toggle, and that toggle is remembered for every row and every batch, so a field \
you need once is there from then on.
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

PAGES['User:Wilfredor/commons-sdc-coords'] = doc(
    'commons-sdc-coords',
    infobox('commons-sdc-coords',
            'Compare the coordinates in the wikitext with the ones in structured data, and fix the wrong side',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-09-07'),
    """== Overview ==

'''commons-sdc-coords''' shows, on a file page, the coordinates written in the wikitext next to the ones held in structured data, the distance between them, and buttons to fix whichever side is wrong.

A file can carry its position twice, as {{tl|Location}} or {{tl|Object location}} in the wikitext and as P1259 or P9149 in structured data, and nothing keeps the two honest.

== Why the delete button here and not the one on the page ==

The structured data widget on a file page has a delete control that does not delete. That is [[phab:T313638]], confirmed and unfixed for four years, and it is why [[Commons:Structured data/Reconciliation|the community reconciliation page]] ends up suggesting that you switch your interface language to British English to get rid of a wrong statement.

The API underneath works. <code>wbremoveclaims</code> with a statement id does in one request what the widget cannot do at all, and it needs nothing beyond ordinary editing rights: the parameter information for <code>wbremoveclaims</code>, <code>wbsetclaim</code> and <code>wbcreateclaim</code> reports write rights with no special privileges on any of them.

== These are real errors, not rounding ==

Measured on 39 files from [[:Category:Pages with local camera coordinates and mismatching SDC coordinates]] on 7 September 2026:

* smallest disagreement '''32 metres''', median '''2.5 km''', largest '''14.7 km'''
* '''87 per cent were more than a kilometre apart''', and nothing at all was under ten metres

So there is no noise floor to apply and no threshold to tune. The panel shows the distance and lets it speak. The four tracking categories held 59,014 files between them on that date.

== Which side wins ==

The wikitext, and the panel leads with it. That was settled on-wiki when SchlurcherBot11 was withdrawn in November 2022, and it matters practically as well as socially: SchlurcherBot writes structured data '''from''' the wikitext, so a fix applied only to the structured data side is quietly undone later.

Copying the wikitext over reuses the existing statement id where there is one, so the statement is replaced in place and keeps its rank and its qualifiers instead of losing them.

== What it does not touch ==

; Degrees, minutes and seconds
: <code>{{tl|Location}}|42|54|44.7|N|72|43|10.1|E</code> read as though it were decimal gives 42, 54, which is a perfectly plausible looking coordinate several hundred kilometres from the right one. A template whose parameters carry N, S, E or W is reported and left alone. In a survey of a hundred files, 109 of the 112 templates found were decimal and positional, one used named parameters, and the rest were spelling variants of the name.
; A file where both sides agree
: Nothing is drawn. Silence is the right answer and it should look like nothing rather than like an empty panel.
; A value that is not a coordinate
: A latitude past the poles or a longitude past the meridian is a field holding something else, and is ignored rather than written anywhere.

Every write is tagged <code>ToolSDC</code>, which exists on Commons for exactly this purpose and carries 364,430 uses. Nothing is written without a click.
""")

PAGES['User:Wilfredor/webamp'] = doc(
    'webamp',
    infobox('webamp',
            'Play the audio files of a Commons category in a Winamp style player',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-09-07',
            SHOT % ('Webamp user script on Wikimedia Commons, track attribution panel.jpg',
                    'The panel the script draws for the track that is playing')),
    """== Overview ==

'''webamp''' plays the audio files that are already on Commons, without leaving the page you are on. It puts a '''Webamp''' menu next to ''More'' holding three actions:

; 🎵 Open Webamp
: Opens the player with whatever playlist you had last time. The playlist is kept in your browser, so it survives closing the tab.
; 🎵 Play this category
: Replaces the playlist with every audio file in the category you are looking at.
; ➕ Add to playlist
: Appends them to the playlist instead of replacing it.

The last two only appear on a category that actually holds files, so the menu does not offer something that would do nothing.

Inside the player, the playlist ''ADD'' menu and its right click menu take more than files from disk:

* '''ADD URL''' for any audio address
* '''ADD FILE''' for a Commons file name, with or without the <code>File:</code> prefix
* '''ADD CAT''' for a Commons category name, appending every audio file in it
* '''This category''', the one you are on
* any playlist from your own manifest at <code>User:YourName/webamp-playlists.json</code>

== Attribution stays visible ==

Every track carries the thing a reuser needs: a link to its file page, its licence and its author, shown for whatever is playing. A player that detaches free files from their terms is not much use on Commons, so this is drawn in the player itself rather than left behind on the page you came from.

== It loads nothing from outside Commons ==

The player itself is about 900 kB of JavaScript. It used to be fetched from <code>unpkg.com</code>, npm's content network. That worked, and still would: the Commons policy for scripts allows unpkg, jsDelivr and cdnjs explicitly. It was changed anyway, for two reasons. Every reader who opened the player sent their address to a third party, and the version was pinned to a range rather than to a build, so it could change underneath without anything here changing.

The bundle now lives at [[User:Wilfredor/webamp.bundle.js]] and is loaded from Commons like any other script. Opening the player was checked with the browser's own resource log: '''no request leaves Wikimedia'''.

=== A trap worth writing down ===

The bundle cannot simply be pasted onto a wiki page. It contains a handful of raw control characters inside string literals, and the ones that matter are the ZIP file signatures the skin loader compares against, <code>PK</code> followed by bytes 3 and 4. A wiki page does not keep those verbatim: stored raw, they come back as replacement characters, and the player then loads perfectly and fails to open a single skin.

They are written as <code>\\uXXXX</code> escapes instead. In minified JavaScript a raw control character can only be inside a string or a regular expression, so the escape means exactly the same thing to the engine and survives the round trip. After uploading, the page served back was compared with what was sent, byte for byte, and the signature was read back out of the running bundle as 80, 75, 3, 4.

The player is loaded on demand, so nothing is fetched until you open it.
""")

PAGES['User:Wilfredor/commons-promotion-filer'] = doc(
    'commons-promotion-filer',
    infobox('commons-promotion-filer',
            'File your own promoted pictures in your own categories, from the notices the bots left',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-09-27',
            SHOT % ('Promotion filer user script on Wikimedia Commons, Quality Images run.png',
                    'One Quality Images run, listed before anything is written')),
    """== Overview ==

'''commons-promotion-filer''' adds two buttons to your own talk page, one for Quality Images and one for Featured Pictures, and files the pictures the bots told you about into the category you keep them in.

[[User:QICbot|QICbot]] and [[User:FPCBot|FPCBot]] leave a notice on your talk page every time a picture of yours is promoted, and those notices are the only complete record of what you have had promoted. Nothing files the picture into your category, so the category drifts behind the notices, quietly, for years.

Measured on this author's talk page on 27 September 2026, before any of this was written: 705 Quality Image notices and 170 Featured Picture ones across the talk page and its archives, against 1703 files in [[:Category:Quality images by Wilfredor]] and 216 in [[:Category:Featured pictures by User:Wilfredor]]. 152 promoted files were missing from the first and 55 from the second.

The buttons appear on your own talk page and nowhere else. On somebody else's they would be an offer to file their pictures in your category.

== What a run does ==

# Reads your talk page and the pages of its archive that carry promotion notices of that kind.
# Collects the files those notices name, resolving the ones that have been renamed since.
# Asks Commons which of them are already in your category, and who each picture is by.
# '''Shows you the list''', with the count already filed and the ones it is leaving alone, and stops there. Nothing is written until you press the button under the list.
# Writes one line per file, one edit at a time, with a pause between them.
# Offers to take the notices it has just satisfied off your talk page.

== What it writes ==

One line, the category, at the end of the file page. Nothing else.

It does not add {{tl|QualityImage}} or touch {{tl|Assessments}}, even where they are missing, because that is a different job. Of 60 pending Quality Images sampled on this author's files, 40 already carried {{tl|QualityImage}}, 2 carried {{tl|Assessments}} with the quality flag set and 18 carried no mark at all; deciding what to do about those is not the same decision as filing the picture.

Each edit re-reads the page first and is sent with <code>basetimestamp</code>, <code>nocreate</code> and <code>assert=user</code>, so an edit made by somebody else in the meantime stops the write instead of overwriting it. A file that already has the category is skipped rather than written twice, which is what makes a second run after an interrupted one safe.

== Whose picture it is ==

You may nominate other people's pictures, and they get promoted, and the notice lands on your talk page all the same. A category that says ''by User:Wilfredor'' must not collect them: 4 of those 152 Quality Images and 7 of those 55 Featured Pictures were somebody else's.

The judgement is made on the '''Author field''' of the file page, not on who uploaded it. [[:File:El Coco, Coche Island.JPG]] is the case that settled it: this author made it and uploaded it in 2007, and somebody else uploaded a cleaned version in 2012, so the last uploader is not the author. The uploader is consulted only when the page carries no readable author and says {{tl|own}}.

Three further things the field needs:

* '''A name in it is only somebody else if it is a person.''' Of the four that appear in this author's files, two are accounts, one is a Wikidata item for the sculptor whose work was photographed, and one is a template of his own. One request per run to <code>list=users</code> tells them apart.
* '''A field can name two parties.''' ''Theatrical Artwork by [[:User:Laura Fiorucci]]. Picture by <code><nowiki>{{User:The Photographer/info}}</nowiki></code>'' names the choreographer first and the photographer second. Reading left to right takes the wrong one, so every user page the field points at is followed through its redirects instead.
* '''A name that could not be checked skips the file.''' Claiming a picture on incomplete information is the one mistake that writes on somebody else's page.

Everything skipped is listed with the author line that caused it, and each has a tick box: if the field names the sculptor rather than the photographer, you can see why in one line and file it anyway.

== Files renamed since the notice ==

A notice names the file as it was called then. 80 of those 705 have been renamed since, and asking about the old name gets you the redirect: not in the category, no author on it, and a category line about to be written on a redirect. Titles are resolved through redirects before anything is decided, and the old name is kept beside the new one so that the tidy can still find the notice. That alone moved this author's real backlog from 152 files to 68: the other 84 were already filed under their current names.

== Tidying the talk page ==

After the writing, the notices whose pictures are now in your category can come off the live talk page. It is offered, said before it happens, and governed by three rules:

# A notice goes only when '''its own picture is in the category''', not because this run touched it.
# '''Nothing that is not a notice is ever removed.'''
# A whole section goes only when what is left in it is '''whitespace and signatures'''. One sentence written by anybody and the section stays, with any still pending notices inside it.

Previewed against this author's real talk page: 13.2 kB and 10 sections down to 4.4 kB and 4. The six Quality Image Promotion sections went; an invitation written in Portuguese and three file notices stayed.

A notice is cut by counting braces rather than by lines, because a template is not a line, and the page is re-read immediately before the edit, since a run of 150 files takes minutes and QICbot posts during the night.

== Sets ==

{{tl|FPpromotionSet2}} names the ''set'', whose title has no namespace, and the files of the set are in a gallery beside the notice rather than in the template. They cannot be read from it the way a single picture can, so the run '''counts them and says so on screen''' instead of losing them silently.

== Which pages it reads ==

Which of your talk subpages are archives cannot be read from their names. This author calls them ''/Archive N'', [[User:Poco a poco]] files by month, [[User:Milseburg]] writes ''Archiv'', and over twelve accounts sampled on 27 September 2026 a pattern written for one of them matched none of the 171 archive pages of another.

So the subpages are listed once, and then Commons is asked which of them transclude the notice template this run is about. That is exact, and it reads less: 39 pages instead of 45 for Quality Images here, 36 for Featured Pictures, with the list of files coming out identical. It also finds the pages that are not archives at all, such as the thematic subpages [[User:Basile Morin]] keeps promotion notices on.

The whole trail is read every time rather than walked backwards until a file turns up that is already filed. Promotions are not archived in the order they happened, and one picture filed by hand out of order would stop that walk early.

== Which category ==

Commons has two spellings in use for each of these and no rule about which: [[:Category:Quality images by Ermell]] and [[:Category:Quality images by User:Tournasol7]] are both current. The first time you press a button, the script asks the wiki which of the two your account actually has and offers that one, and four of those twelve sampled accounts keep neither, in which case it says plainly that filing would create the category rather than presenting the name as if it had been found.

It is a question, not a setting written for you: the box is editable, nothing is written until you have looked at the list, and a gear beside the buttons reopens it. The answer is kept in your browser, under your account name, so that a shared machine does not hand the next person your categories.

== What it costs ==

Reading this author's trail is 2 requests to work out which pages to read and 39 pages of wikitext, about two seconds. Asking about the files is 50 titles a request. The writing is one edit per file with a pause of 0.7 seconds between them, which is the part that takes minutes, and it reports progress as it goes.

== What it does not do ==

It has no bot flag, it writes nothing without a click on the button under the list, and it asks nothing of anything outside Commons. It never edits another contributor's talk page, never marks anything as promoted, and never removes a notice about a picture it did not file.
""")

TAGS = {



    'commons-listfiles-editor.js': 'commons-listfiles-editor',
    'commons-subcat-overlap.js': 'commons-subcat-overlap',
    'commons-sdc-coords.js': 'commons-sdc-coords',
    'commons-promotion-filer.js': 'commons-promotion-filer',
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
