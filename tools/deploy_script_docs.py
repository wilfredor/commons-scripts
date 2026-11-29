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

'''commons-nominator''' files nominations for the three assessment processes, and it files them '''one edit per click'''. Nothing is ever written without a press, there is no queue running in the background, and every condition is checked against the live page at the moment you click rather than when the page was loaded.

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
: On every file on the page that is not already a quality image. '''Green with a halo when the file is a featured picture''' and still has no quality assessment, which is the case worth acting on: a featured picture has already cleared a higher bar than QI asks for, so the gap is nearly always an oversight. Grey on any other picture.
; 🗓 POTD, ⭐ en-FP, 🔎 Articles
: On the featured pictures, the same three actions as on the file page.
; Static badges
: A picture that has already been Picture of the Day, or is already featured on English Wikipedia, gets a quiet badge saying so instead of a link that would do nothing.

=== When the QI button is not offered ===

* '''The file is already a quality image.''' Nothing to do.
* '''The file is not a picture.''' A category holds video, audio, PDF and DjVu, and quality image is a picture assessment.
* '''A bitmap below two megapixels.''' [[Commons:Image guidelines]]: "Images should have at least 2 real megapixels of information (with the exception of animations, videos, and SVGs)". Below that the nomination is a near certain oppose, so it is not offered. SVGs are exempt by that same sentence and keep the button.
* '''Today's five are already filed.''' Every button on the page turns grey and says so in its tooltip, and clicking does nothing. Nominating from a thumbnail counts down, so the fifth nomination of the day greys out the rest immediately.

Whether the picture is your own work is checked '''at the moment of the click''', not before, so on a category page that refusal arrives after you press rather than as a greyed out button. It says why, and the button goes, so the same wrong click is not offered twice.

== How it counts your nominations ==

Only the nominations you made count against your daily quota. A day spent reviewing other people's candidates does not consume any of it.

If the candidate list cannot be read at all, the nomination is refused rather than filed on the assumption that nothing was filed today.

== On a nomination page ==

On [[Commons:Featured picture candidates]] subpages it adds rename buttons, and when a nomination is opened for editing it checks the two open nominations cap and warns before the edit rather than after.
""")

PAGES['User:Wilfredor/commons-batch-uploader'] = doc(
    'commons-batch-uploader',
    infobox('commons-batch-uploader',
            'Describe a batch of files first, upload them in a background queue',
            '[[User:Wilfredor|Wilfredor]]', 'Experimental', '2026-11-05',
            SHOT % ('Batch upload user script on Wikimedia Commons, queue with one file.png',
                    'A file in the list, waiting for its description')),
    """== Overview ==

'''commons-batch-uploader''' is an alternative to [[Special:UploadWizard]] for large \
batches. UploadWizard transports every file to the upload stash ''before'' it opens \
the Describe step, so a batch of several hundred files means waiting at a progress \
bar before any metadata can be typed.

This script inverts that order:

# Pick the files. Nothing is transported yet.
# Write the metadata immediately, per file, or by copying the fields of one file \
down to every file below it.
# Press '''Publish'''. A background queue publishes the files one at a time, in \
the order they are listed, and goes on sending the rest of the batch while you are \
still typing.

[[File:Batch upload user script on Wikimedia Commons, copying metadata down the queue.jpg|thumb|center|600px|Copying the metadata of one file down the queue, one checkbox per field]]

== Opening it ==

[[File:Batch upload user script on Wikimedia Commons, sidebar link.png|thumb|right|200px|The link in the sidebar, after Upload file]]

Once installed, the tool is one click away: '''Batch upload''' sits right after Upload file in the sidebar, and [[Special:UploadWizard|UploadWizard]] gains a button under its file picker, '''Batch upload, describe first, upload in the background'''. Both open [[Special:BlankPage/batch-upload]], the page the tool works on. Its first screen asks only for the files: drop them, or whole folders, into the box, or pick them with '''Select files'''.
{{clear}}
<gallery widths="360px" heights="240px">
File:Batch upload user script on Wikimedia Commons, button in UploadWizard.png|The button under UploadWizard's file picker
File:Batch upload user script on Wikimedia Commons, empty batch.png|The first screen: files or whole folders go into the box
</gallery>

== What it does that UploadWizard does not ==

These four are what the tool says on its own first screen, and they are the reasons to use it rather than [[Special:UploadWizard]]:

* '''Describe first, publish when you choose.''' UploadWizard only lets you type once every file has finished transporting. Here the form is there from the moment you pick them, and nothing reaches Commons until you press '''Publish'''.
* '''The batch survives the tab closing.''' The list, the descriptions and the half sent files are kept in this browser. UploadWizard keeps the files on the server for two days and loses the session with them.
* '''No limit of fifty files.''' That is UploadWizard's cap for anyone without the [[Special:ListGroupRights|mass-upload]] right. A batch here is as long as you like.
* '''Describe one file and copy it down the batch''', or save it as a preset for the next one. Names, dates and coordinates can be fixed for a whole group at once, before anything is sent.

== What survives a reload ==

Everything you typed is kept in this browser. If the tab is closed, the browser crashes or the connection drops, reopening the tool brings back the list and every description in it. The files themselves are \
''not'' kept, since a batch is easily several gigabytes. A folder dragged onto the \
panel is remembered, so the files in it are found again by themselves the next time; \
files picked one at a time are matched back to their metadata by name, size and \
modification date, and the bar at the top offers to find them in a folder in one \
dialog rather than asking for three hundred files again.

== Describing a file ==

[[File:Batch upload user script on Wikimedia Commons, queue with one file.png|thumb|right|400px|A file in the list: its name on Commons, its preset, whether it has been sent, and what it still needs]]

Each file is a row of the list, with its thumbnail, its name on Commons, the preset it carries, whether it has been sent yet, and what it still needs before it can be published. The pencil opens its form, which asks first for what changes from one file to the next: the name on Commons, the description in as many languages as you like, the categories, what the file depicts, and the date, read from the photograph. The description template, source, author, licence, location, other information and any further parameter of the template are behind one toggle, '''··· Source, author, licence, location, other information''', which stays as you leave it for every file. '''Edit code''' describes the file with the wikitext of its page instead, and going back to '''Fields''' reads that page into them. '''Save as preset''' keeps the fields for the next batch.
{{clear}}
<gallery widths="360px" heights="250px">
File:Batch upload user script on Wikimedia Commons, form.png|The form as it opens, with what changes from one file to the next
File:Batch upload user script on Wikimedia Commons, form with every field.png|The same form with every field shown
</gallery>

== Describing a batch of small batches ==

A shoot is rarely one subject. The tool is built for a queue that is several small \
batches at once, several people photographed at one event, and it offers several \
things for that shape:

* '''Copy the fields of one file''' onto the files below it or onto the files you \
have ticked, choosing which fields travel. The copy button on the row opens the \
panel under that row, which copies from that file, and the files it copies onto are \
chosen inside. With a single file in the list, or beside a file that has nothing to \
copy yet, there is no button. "None" clears the field boxes in one press when only one field should move, \
and the set you leave stands the next time the panel opens. The same panel will keep \
those fields as a preset instead of copying them, with '''Save as preset'''.
* '''The categories this queue already uses''' appear as buttons under the \
'''Categories''' box, most recently used first. A category box cannot be pasted \
into, so naming the same three people across a shoot otherwise means typing each \
name again for every photograph. The idea is \
[[User:RoyZuo/WizardCat.js|WizardCat]], by [[User:RoyZuo|RoyZuo]].
* '''Publish only the files you ticked'''. With files ticked the '''Publish''' \
button means those files and says so, "Publish 3 ticked files": only those go, the \
queue stays waiting, and the files you have not corrected yet are still safe to \
work on.
* '''Name a whole set from one pattern''', with '''Rename'''. Tick \
the photographs, or press Rename first and it asks for them, type the name once, \
and they are numbered in the order they are \
listed: "Wien" over twelve files gives "Wien 01.jpg" to "Wien 12.jpg". A '''#''' in \
the pattern says where the number goes, and how many you type is the fewest digits \
it will use, so "Wien ## 2023-12-14" gives "Wien 01 2023-12-14.jpg". A set of more \
than ninety-nine files still gets the third digit it needs to sort. Each file keeps \
its own extension, so a batch of photographs with one video in it comes out right. \
Once they are named the files are unticked, so Publish goes back to sending the \
whole list in order. The button beside the bin above the list folds every open \
file, which makes the next set easier to tick.
* '''A preset per file''', from the tag beside its name. The tag says which preset \
that file carries and pressing it offers the others, under that row, so giving one \
file a preset in a queue of three hundred is not a drag across the whole list. A \
preset can still be dragged onto a file, and pressing one in the bar applies it to \
everything ticked.

== Videos ==

Commons takes video only as WebM, Ogg or MPEG, so the .mov of a phone and the .mp4 of most cameras are refused, here as in [[Special:UploadWizard|UploadWizard]]. The tool leaves them out of the list and says which ones it left out, rather than sending files that Commons would refuse at the end.

[https://video2commons.toolforge.org/ video2commons] converts such a video on its own servers, from its own page, one file at a time. The same conversion can be done on your own computer, a whole folder at once, with [https://gitlab.wikimedia.org/wilfredor2/commons-scripts/-/blob/main/tools/video_to_webm.py video_to_webm.py]. It needs Python 3 and ffmpeg; on a Mac, <code>brew install ffmpeg</code> has everything it uses.

<syntaxhighlight lang="bash">
python3 video_to_webm.py --dry ~/Movies/Trip    # what it would do
python3 video_to_webm.py ~/Movies/Trip
</syntaxhighlight>

* It uses the settings of video2commons: AV1 and Opus in WebM, or VP9 with <code>--vp9</code>. A stream that is already in a free format is copied rather than converted again.
* Each WebM is written next to its original, under the same name, and nothing is uploaded or deleted. It keeps the date of the original file and the tags the phone wrote, so the tool fills in the '''Date''' and the '''Camera location''' from them, as it does from a photograph's EXIF. An iPhone's date is the time it started filming, by the clock of the place.
* Then add the WebM files, or the whole folder again. A video with its WebM beside it is not mentioned.
* The second or two of video that an iPhone keeps beside the photograph of a Live Photo, a .mov with the name of a photograph, is left out, by the tool and by the converter; <code>--live-photos</code> converts it too.
* Emptying the '''Camera location''' of a video keeps the place off its file page, but the WebM still carries it in its tags, as a photograph carries it in its EXIF. To leave it out of the file too, convert with <code>--no-location</code>.
* The list of nearby subjects with no image is not offered for a video, since an item shows a picture, not a video, as its image on Wikidata.
* A video filmed in HDR, as recent iPhones film by default, stays HDR, as video2commons keeps it. The copies Commons makes for playing a video are not converted to ordinary colours, so it can look flat in the player and in its thumbnail.

== Presets ==

[[File:Batch upload user script on Wikimedia Commons, new preset.png|thumb|right|320px|A new preset: its name and the fields it gives a file]]

A preset is a set of metadata with a name, such as "Museo Alejandro Otero" or "Scanned book, PD-old", for the files of one subject. '''Presets…''' lists them and makes new ones. A preset can carry the description template, a description and its language, categories, source, author, licence, location, date and other information. The preset marked Default is what every new file starts with. A preset is given to a file from the tag beside its name or by dragging it onto the file, and to every ticked file from the bar. The presets are kept on <code>User:''you''/commons-batch-uploader-presets.json</code>.
{{clear}}

== Settings ==

[[File:Batch upload user script on Wikimedia Commons, settings.png|thumb|center|800px|The settings: presets, licence templates, what you want to see, and what is sent, in what order, and what is kept]]

'''Settings''' opens four cards and a folded section:

* '''Your metadata presets''': the presets, which of them is the Default, a new one, or all of them as JSON, and the language a description starts in, which is that of the Default preset and follows your interface language when left empty.
* '''Your licence templates''': what the licence box offers. The ones that come with the tool are yours to rename or remove, the one marked Default is the licence a new file gets, and "Another template…" always stays, for a licence that is not on the list.
* '''What you want to see''': the categories this batch already uses, as buttons; descriptions in alphabetical order of language; a caption in each language, taken from the description; the Depicts field; and nearby subjects with no image.
* '''Publishing''': the order of publishing, and taking files off the list once they are published.
* '''More settings''', folded: the theme; whether source, author, licence and the rest are always shown; a running log of everything the tool does; how much to send in one request; sending the files as soon as they are added; keeping a copy of the files in this browser; and these settings as JSON.

[[File:Batch upload user script on Wikimedia Commons, request size setting.png|thumb|right|300px|How much to send in one request]]

Sending up to 32 MB at a time is the fastest. Measured against Commons, a 24 MB photograph took 24.5 seconds in one request and 30.8 seconds in five, so each extra request costs about a second and a half; the price is that a failure part way through sends more again, so on a connection that drops, 10 MB or 5 MB is safer. Sending the files as soon as they are added puts them in your own upload stash on Commons, which is private to you, before they are described: nothing is published by it, and a file already sent never has to be found on this computer again. Keeping a copy in this browser lets a batch carry on after the tab is closed or the computer is turned off; each copy is deleted the moment its file is published, and no more than half the space the browser offers is used.

The settings are kept as JSON on <code>User:''you''/commons-batch-uploader-settings.json</code>, which '''Edit this page as JSON''' opens.
{{clear}}

== What changed ==

The [[User:Wilfredor/commons-batch-uploader/Changelog|changelog]] lists the changes you may notice in each version, newest first, with a link to the code of each.

== Notes and limitations ==

* Every row asks for the four things that change from one file to the next, \
with the caption under the description and what it depicts under the categories. The \
rest, source, author, licence, location and other information, is behind one \
toggle, and that toggle is remembered for every row and every batch, so a field \
you need once is there from then on.
* The tab must stay open while the queue runs. A user script cannot upload in \
the background.
* Warnings are ''not'' suppressed. A duplicate, or a name that is already taken, \
is shown before the file is published, with a "Publish anyway" button.
* Destination names are checked against Commons before anything is sent, so a \
name that is already taken is known before the upload rather than after.
* Nothing is published until '''Publish''' is pressed. The files are uploaded to \
your private upload stash as soon as they are added, unless Settings says not to, \
and the '''Edit code''' tab of a file shows exactly what will be published, \
changing nothing until you type in it.
* Files are published in the order they are listed. That is the order they appear \
in your upload feed and in other people's watchlists, and nothing can put it back \
afterwards. One file goes at a time, from the top of the list down. A file waiting \
for a person, one with no description or with a name Commons refuses, is stepped \
over rather than waited for, and the file the queue ''is'' waiting for says so on \
its own row. '''Order of publishing''' in the settings can make publishing stop at \
such a file instead, which keeps the order of a batch you are watching, or publish \
three at once in any order. When a batch finishes, the notice says how many files \
were not published and shows them.
* A file can be '''paused''' with the pause button on its row, or several with the \
one beside the bin above the list, which acts on the ticked files. A paused file is \
left for later. It is not published, the rest of the queue goes on without it, and \
its bytes are still uploaded to the stash. '''Resume''' lets it go again. The pause \
and bin buttons of a row show when the pointer or the keyboard is on that row, and \
always on a touch screen.
* Once a file is published it is given a caption in each language of its \
description. The caption is the first line of the description, all of it when it \
fits in the 250 characters a caption can hold, and otherwise cut where its first \
sentence ends or at a comma. A line that only quotes a placard or an inscription \
is read together with the line after it. The '''Caption''' field shows each \
caption before you publish, and what you type there is what the file gets. Where \
the caption would hold a template that shows more than plain words, such as the \
name of a Wikidata item, none is made until you type one. A page written by hand, \
and a new version of a file already on \
Commons, get none. The captions are saved from the page the files were published \
from. When that page was closed first, or Commons refused them, the file stays in \
the list with a '''Save the captions''' button. A caption someone added to the \
file in the meantime is left as it is. Like all structured data on Commons, a \
caption is published under CC0, and Settings can switch captions off.
* The '''Depicts''' field, under the categories, says what the file shows, as items of \
Wikidata. Type in it to search Wikidata, or press one of the subjects the file's \
categories suggest, which are never added by themselves. The star marks the main \
subject, which Commons calls prominent. What a file depicts can be copied to the \
files below it, from a box that starts unticked as it is about one photograph, and \
presets do not carry it. It is saved with the captions in the same edit once the \
file is published, also when captions are switched off. A new version of a file \
already on Commons keeps what it depicts, and Settings can switch the field off.
* Coordinates typed in the '''Camera location''' field are written into the JPEG itself as \
well as onto the file page, when the photograph says something different or carries \
none of its own. The field says so before it happens, and nothing else inside the \
file is touched.
""")

# What changed in the batch uploader, for the people who use it. Kept short on
# purpose: what a user can notice, not how it was done. One entry per release,
# newest first, dated by when it went live.
PAGES['User:Wilfredor/commons-batch-uploader/Changelog'] = """The changes to [[User:Wilfredor/commons-batch-uploader|Batch upload]] that you may notice, newest first, one entry per version. A version is one save of the script on Commons, and its number is that save's place in the [[Special:History/User:Wilfredor/commons-batch-uploader.js|page history]]. From version 199 on, the tool gives its number in its log and in every report sent from it. Each entry links to the code of that version and to what changed in it. Before version 175 the changes were noted a day at a time, so each of those entries covers that day's versions. A new version reaches your browser after a hard reload, {{key press|Ctrl|Shift|R}}.

== Version 215 ==
29 November 2026 · [[Special:PermanentLink/1308230185|code]] · [[Special:Diff/1304844551/1308230185|changes]]
* Each file has a pause button, shown when you point at its row, and the pause button at the head of the list pauses the ticked files. A paused file is not published until you press Resume on its row, whatever the order of publishing.
* Settings has a new choice under Order of publishing, "List order, stop at a file that needs attention". The queue then waits at the first file it cannot publish and says which one and why, with buttons to show it or pause it, so the files below it are not published ahead of it. Skipping such a file stays the default.
* The notice at the end of a batch says how many files were not published, and how many of those you paused, and stays until you close it.
* A category pasted with Category: in front, in brackets or with a sort key is taken by its name, and a Wikidata item pasted into Depicts, as Q42 or as its link, is added when you leave the box or press Enter.
* Each parameter added to the description template has an X that removes it, and the Location field is called Camera location.
* A file that Commons refused because its storage was busy (lockmanager-fail) is sent again by itself, and the errors from Commons are said in plain words, with the code in brackets.
* The bar under the buttons stays in sight while you scroll, and starts with Publishing or Publishing stopped while the queue works. A description you are typing is not published while the cursor is still in that file's form, for up to a minute.
* Edit code shows the page exactly as it will be published, and turns the file into hand-written code only once you type in it.
* The copy panel has a box for each field, the folded part of a file's form names its licence, and the bin at the head of the list asks Remove all on the button itself.
* Settings shows four cards, with the settings few people change folded under More settings and the language of new files beside the presets. Error notices stay until you close them, and warnings and notices with Undo stay for thirty seconds.

== Version 214 ==
22 November 2026 · [[Special:PermanentLink/1304844551|code]] · [[Special:Diff/1304686739/1304844551|changes]]
* The nearby subjects with no image, and their "Use this file as its image" button, are now offered only for photographs and other still images. A geotagged video offered them too, and the button made the video the image of the item on Wikidata, which is for pictures.
* When one file cannot be read, the files after it still get their Date and Location from their EXIF or their tags. Until now they kept the date of the file on your disk, and no place, for the rest of the session.
* A WebM gives its Date from its tags only when that is the time it was filmed: a WebM made with mkvmerge gave the time it was made, and a camera whose clock had never been set gave a date decades before the video.
* The notice of videos left out names a video even when the WebM of another video with the same name is on the list, as happens with a camera that numbers its files again on each card, and it no longer names the short video of a Live Photo.

== Version 213 ==
22 November 2026 · [[Special:PermanentLink/1304686739|code]] · [[Special:Diff/1299766536/1304686739|changes]]
* When videos that Commons refuses, such as a phone's .mov or a camera's .mp4, are left out of the list, a notice now names them and links to how to convert them to WebM. A video whose WebM is added with it is not mentioned.
* A WebM fills in its own Date and Location, as a photograph does from its EXIF: an iPhone video converted with video_to_webm.py gives the time it started filming and the place it was filmed.

== Version 212 ==
11 November 2026 · [[Special:PermanentLink/1299766536|code]] · [[Special:Diff/1299728151/1299766536|changes]]
* Each notice at the top right has a close button, so it can be closed before it goes by itself, from the keyboard too.
* Emptying the whole list with the bin also clears the log when it is shown, so the next batch starts on a clean record, and the tooltip of the bin says so. Undo brings back both. The log stays while a file is still being published or its captions are still to be written.

== Version 211 ==
11 November 2026 · [[Special:PermanentLink/1299728151|code]] · [[Special:Diff/1299673235/1299728151|changes]]
* Nothing changes when you use it. This version gets the tool ready to be offered as a gadget, and a page that loads it twice now runs only one copy.

== Version 210 ==
11 November 2026 · [[Special:PermanentLink/1299673235|code]] · [[Special:Diff/1297136256/1299673235|changes]]
* Each upload, and the captions written after it, now has the summary "Batch upload using commons-batch-uploader", with a link to the tool's page, so the history of every file says how it came to Commons.

== Version 209 ==
7 November 2026 · [[Special:PermanentLink/1297136256|code]] · [[Special:Diff/1296166238/1297136256|changes]]
* A caption never carries a wiki link: a link from the description, or one typed into the Caption box, is written as the words it shows, so [[w:Gloriette]] gives "Gloriette" and a link inside an embedded image leaves nothing behind.
* In Settings, the name of a preset or a licence keeps the width of its longest word, so "Default" is no longer drawn over the fields of its preset.

== Version 208 ==
5 November 2026 · [[Special:PermanentLink/1296166238|code]] · [[Special:Diff/1294916795/1296166238|changes]]
* The log is copied and cleared from two small icons in a bar inside it. The copy icon turns into a check for a moment, and the broom that clears the log offers Undo for a few seconds.
* "Name the ticked files" is now Rename. It can be pressed with nothing ticked, and its panel then asks you to tick the files. A second press puts the panel away, and Enter in its box renames them.
* With no files added, the page shows the box to drop them in, which takes whole folders too, and Settings, without greyed-out buttons or a line repeating what the box says.
* The head of the list says only how many files are ticked, since the line under the toolbar counts the list, and a row shows the file's name on your disk only when its name on Commons is something other than that name tidied up.

== Version 207 ==
2 November 2026 · [[Special:PermanentLink/1294916795|code]] · [[Special:Diff/1294912638/1294916795|changes]]
* The Depicts field comes under the categories, whose subjects it suggests, and Settings can switch it off, which hides it on every file and writes nothing for it.
* A category you choose no longer comes back as a grey button right under the Categories box. The strip there now offers only the categories other files in the batch carry.

== Version 206 ==
2 November 2026 · [[Special:PermanentLink/1294912638|code]] · [[Special:Diff/1294905304/1294912638|changes]]
* A Depicts field under the captions says what the file shows. It searches Wikidata as you type and offers in one press the subjects of the file's categories, and the star marks the main one as prominent. What you choose is saved with the captions once the file is published.
* What a file depicts can be copied to the files below it, from a box in the copy panel that starts unticked. Presets do not carry it.

== Version 205 ==
2 November 2026 · [[Special:PermanentLink/1294905304|code]] · [[Special:Diff/1294435231/1294905304|changes]]
* Once a file is published, it is given a caption in each language of its description, made from the first line of the description. The new Caption field under the description shows each caption before you publish, and you can change it there.
* Captions left unsaved when the page was closed, or refused by Commons, wait on the file's row and in the bar for a Save the captions button. Settings can switch captions off.

== Version 204 ==
1 November 2026 · [[Special:PermanentLink/1294435231|code]] · [[Special:Diff/1294433690/1294435231|changes]]
* The Pattern box of Name the ticked files has an info icon. Pointing at it, or pressing it, explains where the number goes, how many digits it gets and what happens to the extension.

== Version 203 ==
1 November 2026 · [[Special:PermanentLink/1294433690|code]] · [[Special:Diff/1294431239/1294433690|changes]]
* The help icon of each field is right after its label, where it can be seen, instead of at the far edge of the form.

== Version 202 ==
1 November 2026 · [[Special:PermanentLink/1294431239|code]] · [[Special:Diff/1294421907/1294431239|changes]]
* The Name on Commons box has an info icon. Pointing at it, or pressing it, explains what a title cannot hold and how to number a set.

== Version 201 ==
1 November 2026 · [[Special:PermanentLink/1294421907|code]] · [[Special:Diff/1293690577/1294421907|changes]]
* Files you name from one pattern are unticked once they are named, so Publish sends the whole list in order instead of only the set named last.
* When a # is taken out of a name, the note saying why, and where the numbering is, sits under the name box.
* A button beside the bin above the list folds every open file. It is there while one is open.

== Version 200 ==
30 October 2026 · [[Special:PermanentLink/1293690577|code]] · [[Special:Diff/1293688390/1293690577|changes]]
* A file you untick while it is being sent, then tick and publish again, is published, instead of being left on the server.
* A publish that lost its answer a few times, or met Commons in read-only mode, keeps all its tries for real failures.
* A large file that Commons refused to publish is checked again like any other file, instead of being skipped by the check for cleared uploads.

== Version 199 ==
30 October 2026 · [[Special:PermanentLink/1293688390|code]] · [[Special:Diff/1293670668/1293688390|changes]]
* A Location you change in Edit code reaches the photograph even if you reload right after, instead of leaving the old coordinates in it.
* A photograph whose coordinates change is sent again on its own, without waiting for another edit.
* A category on a gallery line below a line that starts a comment is read, as Commons reads it.

== Version 198 ==
30 October 2026 · [[Special:PermanentLink/1293670668|code]] · [[Special:Diff/1291346026/1293670668|changes]]
* Two "Make default" presses in a row, on the licence list or the presets list, no longer leave a default that was never saved.
* Files you remove and drag straight back in are put back without freezing the page.
* A presets save whose answer was lost is no longer undone on screen when Commons did save it. When nobody can tell, the tool keeps your change, says it may not have been saved, and checks before the next save.

== Version 197 ==
25 October 2026 · [[Special:PermanentLink/1291346026|code]] · [[Special:Diff/1291344596/1291346026|changes]]
* In Edit code, the photograph gets the coordinates the page names, or none if you take the Location out, instead of those of the hidden Location field.
* A Location written with numbered parameters (1=, 2=) is read, instead of being reported as removed.
* Photographs whose camera data could not be read before 23 October are read again, once.
* A category switched off with a comment inside a reference, a poem or a gallery caption is no longer published.

== Version 196 ==
25 October 2026 · [[Special:PermanentLink/1291344596|code]] · [[Special:Diff/1291343289/1291344596|changes]]
* A preset never writes a language its editor does not show. The editor lists every other language a preset writes under its Description box, where each can be taken out, and emptying the description leaves them all out. A preset saved earlier with an empty first language no longer replaces each file's description with the other one.
* A double click on "Make default" saves once.
* After a settings or presets save whose answer was lost, the next save goes through instead of being refused until a reload.

== Version 195 ==
25 October 2026 · [[Special:PermanentLink/1291343289|code]] · [[Special:Diff/1291341165/1291343289|changes]]
* A large file under a name Commons warns about, such as a new version of your own file or a name deleted before, is sent whole. It could be published cut short after "Publish anyway".
* "Publish anyway" on a file that Commons then publishes no longer ends with the row asking for a decision.
* A Location corrected just as a photograph starts to be sent is the one written into it.
* A lost answer to the last piece of a file no longer sends the whole file again.

== Version 194 ==
25 October 2026 · [[Special:PermanentLink/1291341165|code]] · [[Special:Diff/1291340050/1291341165|changes]]
* A double click on Pause with files ticked no longer publishes them.
* A file you untick while it is being sent is not published when its bytes arrive.
* A file whose publish could not be confirmed, because the connection was down, is asked about again after a reload instead of being shown as a name taken by a file you uploaded.
* A file that failed to send a few times still gets its full tries at publish, and a file that has used up its tries says it waits for you to press Retry.
* Files sent ahead of time that Commons has cleared are found again soon after a check that failed, instead of an hour later.

== Version 193 ==
25 October 2026 · [[Special:PermanentLink/1291340050|code]] · [[Special:Diff/1291237686/1291340050|changes]]
* When you open the list, no copy button appears beside a file with nothing to copy, only to vanish under the pointer.
* Undo after removing many files puts them back without freezing the page.
* The problem filter, narrowed to one problem from the bar, shows the files still held once that problem is fixed, instead of an empty list.
* A file without a description that is being sent ahead of time is counted among the files that need one, and Publish no longer says it is on its way.
* The summary no longer says "ready to upload" while the files are held.
* A shift-click after Undo ticks only the files between your two clicks.

== Version 192 ==
24 October 2026 · [[Special:PermanentLink/1291237686|code]] · [[Special:Diff/1291226118/1291237686|changes]]
* A publish that Commons takes a while to finish is waited for, instead of being given up on and reported as failed.
* When your settings page could not be read, Settings says so, "Keep a copy of the files in this browser" is not switched on behind your back, and a file whose template your settings describe waits for a reload instead of going out with its fields guessed.
* A file that arrived is no longer sent again because the media servers were briefly busy.
* A check that failed, of whether a name was deleted before or of what a template's fields are, is made again instead of being taken as the answer.

== Version 191 ==
24 October 2026 · [[Special:PermanentLink/1291226118|code]] · [[Special:Diff/1291216676/1291226118|changes]]
* Dragging a preset onto a file applies it, as the presets bar says. Text dragged into a field is inserted.
* The preset editor keeps a preset's template when it is not one of the four it lists, instead of saving the preset without it.
* Editing a preset's description keeps its other languages.
* A preset can no longer be saved with "Another template" chosen and nothing typed in its box.
* A double click on Save in the preset editor saves once, and a preset made from a file opens as a new preset.
* When your presets could not be read, the licence list says so, instead of saying it is still reading them.
* The heading of the presets bar follows the files you tick.
* Warnings about files held back or stopped are shown as warnings, in yellow.

== Version 190 ==
24 October 2026 · [[Special:PermanentLink/1291216676|code]] · [[Special:Diff/1291210208/1291216676|changes]]
* A copy panel you closed while the preset editor was open no longer comes back, empty, when you leave the editor.

== Version 189 ==
24 October 2026 · [[Special:PermanentLink/1291210208|code]] · [[Special:Diff/1291043410/1291210208|changes]]
* Files sent ahead of time that Commons has since cleared, after its two days, are noticed and sent again on their own, instead of failing one by one when you publish.
* After a reload the list keeps the order you added the files in, instead of coming back sorted by name.
* A file whose early sending was interrupted by a lost connection no longer stops in error at its first failure when you publish it.
* A large file that Commons finished putting together while the tab was closed is not sent again.

== Version 188 ==
24 October 2026 · [[Special:PermanentLink/1291043410|code]] · [[Special:Diff/1291042772/1291043410|changes]]
* The "Copy from Commons" button is gone from the toolbar.

== Version 187 ==
24 October 2026 · [[Special:PermanentLink/1291042772|code]] · [[Special:Diff/1290939790/1291042772|changes]]
* A file that has nothing to copy yet has no copy button. It appears as soon as the file is described.

== Version 186 ==
24 October 2026 · [[Special:PermanentLink/1290939790|code]] · [[Special:Diff/1290937282/1290939790|changes]]
* With the problem filter on, "Publish N ticked files" publishes those files and leaves the queue waiting, instead of starting it.
* A double-click on Publish, on Pause or on the bin above the list counts as one press, so the bin asks before taking the whole list.
* A report that Commons answers with a CAPTCHA is no longer called posted, and what you wrote stays on screen.

== Version 185 ==
24 October 2026 · [[Special:PermanentLink/1290937282|code]] · [[Special:Diff/1290934533/1290937282|changes]]
* "Copy from Commons" no longer copies the source file's Quality image, Featured picture or Picture of the day seals, its assessments, or requests to rename or delete it, and it reads a camera location written as Camera location.
* A JPEG with no EXIF is given the coordinates typed for it, instead of being refused.
* A photograph whose EXIF would grow too large to rewrite is refused instead of going up damaged, and a whole minute is no longer written as sixty seconds.

== Version 184 ==
24 October 2026 · [[Special:PermanentLink/1290934533|code]] · [[Special:Diff/1290797165/1290934533|changes]]
* A file whose row is edited while its bytes go up waits until it can go, instead of being published as it stood at that moment.
* Unticking a file while it is being sent withdraws it for good, and a publish Commons refuses the same way every time stops after the usual tries.
* Batch upload runs in one tab at a time. A second tab says so, instead of starting a second queue over the same files.
* A file that was being published when the page was closed is checked on Commons first, so it is not uploaded a second time.
* A file left on "Another template…" with its box still empty is no longer turned into your own work under CC BY-SA 4.0 when a page loads.
* The help in the presets bar and in Settings is no longer cut to one line, and in the dark theme a button that is pressed or disabled looks it.

== Version 183 ==
23 October 2026 · [[Special:PermanentLink/1290797165|code]] · [[Special:Diff/1290766134/1290797165|changes]]
* A file with no date in its EXIF is dated by the day on your computer, not by the day in UTC.
* A form left open while its file is published can no longer be typed into, and can still be folded.
* A TIFF the browser cannot draw no longer shows a broken image, and a stopped file you fix by editing it says at once that it can go.
* Files sent ahead of time without a description are counted as needing one, and the bar no longer quotes one file's problem as if every file in the group had it.
* Ticking a whole long list, or a range with shift-click, is quick again.

== Version 182 ==
23 October 2026 · [[Special:PermanentLink/1290766134|code]] · [[Special:Diff/1290711587/1290766134|changes]]
* A "Copy from Commons" button in the toolbar reads a file already on Commons and copies its fields onto the ticked files, or keeps them as a preset.

== Version 181 ==
23 October 2026 · [[Special:PermanentLink/1290711587|code]] · [[Special:Diff/1290709390/1290711587|changes]]
* With files ticked, Publish sends again only the ticked files the storage stopped, and its count includes them.
* After you log in again, pressing Publish takes the banner away and the files go up ahead of time again, even when nothing can be published yet.
* Removing one of two files that wanted the same name lets the other one go.
* A photograph exported again goes up with the place its new GPS gives, and a date set by a preset or a copy is no longer replaced by the camera's.
* A location on a file that is not a JPEG no longer sends it again, and a JPEG with a lot of metadata keeps its date and place.
* With the problem filter on, the file you are fixing stays on screen while you type in it, the filter switches itself off once nothing is left to show, and a shift-click no longer ticks the rows it hides.

== Version 180 ==
23 October 2026 · [[Special:PermanentLink/1290709390|code]] · [[Special:Diff/1290701312/1290709390|changes]]
* With only one file in the list there is no copy button, since there is nothing to copy it onto. The copy panel no longer asks what it copies from, as it always copies the file it was opened on, and "Save these fields as a preset" is now "Save as preset".

== Version 179 ==
23 October 2026 · [[Special:PermanentLink/1290701312|code]] · [[Special:Diff/1290684869/1290701312|changes]]
* The Presets button appears once you have a preset to apply, instead of opening an empty list. Presets are made in Settings, or from a described file.
* The button that adds a language stays under the languages.

== Version 178 ==
23 October 2026 · [[Special:PermanentLink/1290684869|code]] · [[Special:Diff/1290679009/1290684869|changes]]
* A copy, or its Undo, now reaches the descriptions and the code tab of a row that is open, and a line taken out in the code tab empties its field.
* In the copy panel, "A file already on Commons" copies nothing until its page has been read, and a page read for one copy is not used for the next.
* "Name, numbered" no longer renames a file that is published or being published, and the files after it carry on from its number. A name that ends in a date or a year keeps it.
* Once a file's publish has been sent, the bin leaves it on the list and says why, since Commons finishes it anyway. Each Undo puts back what its own removal took, even when the same file was removed twice.
* A category written inside nowiki or pre, as an example in a description, is no longer read as a category of the file.
* A language box beside a description, emptied by hand, puts back the code it showed while it was empty.

== Version 177 ==
23 October 2026 · [[Special:PermanentLink/1290679009|code]] · [[Special:Diff/1290671931/1290679009|changes]]
* Your settings and presets are no longer written over when they were changed in another tab or by hand on the page. The tool asks you to reload instead.
* Opening the tool no longer edits your presets page.
* Files added while your presets are still loading wait for your Default preset, instead of starting as your own work under CC BY-SA 4.0.
* A file that changed on disk is matched again by its name only when no other file could be meant, so the photograph of another camera with the same name is not given its title and description.
* Choosing a folder again no longer adds another row for a photograph the folder holds two copies of.
* The running log appears as soon as it is ticked, and the tab title counts every file published, also those tidied off the list.

== Version 176 ==
23 October 2026 · [[Special:PermanentLink/1290671931|code]] · [[Special:Diff/1290543420/1290671931|changes]]
* A file that was half sent is finished before another one is started.
* Commons keeps the files sent ahead of time for two days, not six hours as the tool used to say. A batch paused in the evening and taken up again the next day carries on where it stopped, without sending anything twice.

== Version 175 ==
23 October 2026 · [[Special:PermanentLink/1290543420|code]] · [[Special:Diff/1288227226/1290543420|changes]]
* "Publish anyway" on a name that is already taken is offered only when the file there is one you uploaded. A file by somebody else is held back until you rename yours.
* A large file is no longer published twice, or reported as failed, when one answer from Commons is lost while it assembles the file.
* Removing a row stops its transfer at once.
* Folders dropped together are all remembered, Reconnect says when nothing matched, and hidden files such as .DS_Store no longer become rows.
* A published row stays on the list while you are choosing a Wikidata item for it.

== Version 174 ==
17 October 2026 · [[Special:PermanentLink/1288227226|code]] · [[Special:Diff/1281469563/1288227226|changes]]
A thorough review of the tool found a long list of defects. The ones closest to a wrong file page or a lost upload are fixed in this release, and the rest will follow.
* A file that was half sent when the page was closed now carries on where it stopped after a reload, instead of starting again.
* A file whose upload Commons cleared away after two days is sent again, instead of failing every time it is retried.
* A description template or a licence template that does not exist on Commons now holds the file back, and its row says why. Before, the file was published with a red link where its description should be, or with no licence at all. A licence kept in your own user space is not affected.
* An empty Source box is no longer published as your own work. Copying from a file on Commons whose licence the tool cannot read no longer gives every file your default licence.
* Copying only the description keeps the other languages of the files you copy to, and a preset that only sets a language no longer empties descriptions.
* The language chosen in Settings now reaches new files.
* The date box keeps a date it was given, such as "circa 1930" read from another file, and accepts years before 100.
* Pages read back from the code tab, or from a file on Commons, keep their comments, references and formulas as they were, and a category switched off in a comment stays off.
* Nothing is sent ahead of time, or kept in the browser, until your settings have loaded, so switching either off is respected from the first moment.

== Versions 172 to 173 ==
29 September 2026 · [[Special:PermanentLink/1281469563|code]] · [[Special:Diff/1281206240/1281469563|changes]]
* Files are published one at a time, in the order of the list.
* A pattern in "Name the ticked files" can use ## to say how many digits the number has. ### gives 001, 002.

== Versions 169 to 171 ==
28 September 2026 · [[Special:PermanentLink/1281206240|code]] · [[Special:Diff/1281010534/1281206240|changes]]
* A file stopped by an error in the wiki's storage is sent again by itself, and Publish sends again the files such an error stopped earlier.

== Versions 161 to 168 ==
25 September 2026 to 27 September 2026 · [[Special:PermanentLink/1281010534|code]] · [[Special:Diff/1280167829/1281010534|changes]]
* A "Report a problem" link at the foot of the tool posts your report on the talk page, with the technical details folded underneath.
* A shorter toolbar. Publish reads the ticked files, and one bin empties the list or the ticked files.

== Versions 159 to 160 ==
24 September 2026 · [[Special:PermanentLink/1280167829|code]] · [[Special:Diff/1279010353/1280167829|changes]]
* A + button in the presets panel starts a new preset where you are.
* An error from the wiki is shown as a plain sentence, and the notice bar can be closed.

== Versions 130 to 158 ==
20 September 2026 to 21 September 2026 · [[Special:PermanentLink/1279010353|code]] · [[Special:Diff/1278023093/1279010353|changes]]
* Publish can send only the ticked files.
* Each language of a description is written on its own line, and Settings can sort them by language code.
* The categories already used in the batch are offered as buttons under the Categories field.
* The copy panel has "the usual fields" and "none" buttons.
* A login that expired is reported once, not once for every file.

== Versions 121 to 129 ==
4 September 2026 to 18 September 2026 · [[Special:PermanentLink/1278023093|code]] · [[Special:Diff/1268527307/1278023093|changes]]
* The queue goes back to waiting when a batch has been published, so describing the next batch does not publish it.
* The date taken keeps its time, the way UploadWizard writes it.
* Coordinates are written into the photograph from the Location field.

== Versions 1 to 120 ==
12 August 2026 to 27 August 2026 · [[Special:PermanentLink/1268527307|code]]
* First releases. Describe the files first and upload them in a background queue, with presets, settings, the date and coordinates read from the photograph, and a check of each name against the title blacklist and against files deleted under it.
"""

# The documentation of fpc-voter. It was kept on the wiki until November 2026,
# so it has its own layout rather than the infobox of doc(); the --update run
# keeps the wiki page equal to this text.
PAGES['User:Wilfredor/fpc-voter'] = """== Overview ==

'''fpc-voter''' is a browser userscript for [[Commons:Featured picture candidates|Featured picture candidates]] (FPC) participants. It adds Support / Oppose / Neutral / Question / Info / Comment / Request / Withdraw buttons under every nomination, so you vote and comment without scrolling, switching to edit mode, or copying the {{tl|Support}} template by hand. Multi-image (alternative) nominations get separate vote buttons per alt, and you can strike or change your own vote with one click.

It also reads each candidacy for you: the tally as the closer will count it, a report comparing the nomination with the ones closed before it, and next to every nominated image a technical panel built from the file's metadata, with what the camera, the lens and the settings mean for the picture.

* Source: [[User:Wilfredor/fpc-voter.js]], kept in the [https://gitlab.wikimedia.org/wilfredor2/commons-scripts commons-scripts repository] with its tests
* Changes: [[User:Wilfredor/fpc-voter/Changelog]]
* Companion script: [[User:Wilfredor/fpc-archiver]], which closes and archives the candidacies

== Install ==

Add this single line to your [[Special:MyPage/common.js|common.js]]:

 mw.loader.load('/w/index.php?title=User:Wilfredor/fpc-voter.js&action=raw&ctype=text/javascript');

Hard-refresh any FPC page after install or after a script update, {{key press|Ctrl|Shift|R}}.

== What it does ==

[[File:FPC voter user script on Wikimedia Commons, nomination with technical panel.png|thumb|center|900px|A nomination with the script running. Above the image: its age, the tally and what it still needs, the FP-ready pill and the Vote report button. Beside it, the technical panel. Under the votes, the vote toolbar and the pattern of the votes so far. The photograph is [[:File:Citerne souterraine d'Henchir Rougga.jpg]] by [[User:Skander zarrad|Skander zarrad]].]]

=== Vote / comment toolbar ===

[[File:FPC voter user script on Wikimedia Commons, More menu and quick critiques.png|thumb|right|360px|The More menu of the toolbar, with the quick critiques that go into a comment.]]

Appears at the bottom of every open nomination (right where votes accumulate): Support, Weak support, Oppose, Weak oppose and Neutral, and a '''··· More''' menu with Question, Comment and Request, plus Info and Withdraw for the nominator. On a delisting the votes are Delist and Keep, written {{tl|Delist}} and {{tl|Keep}}. Delist and replace is offered only where the nomination already puts a replacement forward, with a second image or a vote for one, because FPCBot leaves such a nomination to a person to count. Clicking one opens a small panel with an optional rationale textarea, validates a few things, then appends a properly-formatted vote line ({{code|* &#123;&#123;Support&#125;&#125; rationale --[[User:Wilfredor|Wilfredor]] ([[User talk:Wilfredor|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 17:30, 28 May 2026 (UTC)}}) to the nomination subpage. It writes only to the nomination subpage, only on a click, one edit at a time.

The More menu also offers '''quick critiques''': {{tl|OE}}, {{tl|UE}}, {{tl|CA}}, {{tl|OOF}}, {{tl|Dust}}, {{tl|Bad crop}}, {{tl|Overprocessed}}, {{tl|Oversaturated}} and {{tl|White balance}}. They go into a comment, where you add your own words to them.

Next to the buttons a badge sums up the votes so far: ''building'', ''low engagement'' (fewer than three votes), ''unanimous'' (five supports or more and no oppose), ''rapid unanimous'' (the same within two days of the start) or ''contested'' (at least one oppose), with the count of each side.

=== Voting on alternatives ===

When the nomination offers more than one version, an alternative posted later under its own heading included:

* Each version has its own buttons: '''Support alt 1''' for the original, '''Support alt 2''' for the first alternative, and so on.
* The vote is a plain {{tl|Support}}, written under the version it is for, after the last vote there. That is how the closer and [[User:Wilfredor/fpc-archiver|fpc-archiver]] count it, each vote for the picture it sits under. The edit summary names the file.
* '''You can vote separately on each version.''' Once you have voted on one, its buttons give way and the others stay; they all hide once every version has your vote.
* The 5th-day rule is not applied to a nomination with alternatives, as FPCBot does not apply it there, so the buttons stay until the voting period ends.

=== Edit my vote ===

When you have a previous vote on the nom, an '''✏ Edit my vote''' button appears next to the "Already voted" badge. The panel offers four options:

# Strike only: wraps your existing vote in <code>&lt;s&gt;</code>…<code>&lt;/s&gt;</code> and appends a striking-note signed with your timestamp.
# Strike and re-vote as Support
# Strike and re-vote as Oppose
# Strike and re-vote as Neutral

On a delisting the new vote is Delist or Keep. With alternatives the panel asks '''On which version''': only your vote on that version is struck, and the new one goes under it. Both writes are idempotent: re-running on an already-struck line changes nothing.

=== Pre-submit checks ===

* '''Oppose rationale''': when you click Oppose, the script checks the rationale text for unhelpful canonical phrases ("I don't like it", "you can do better"), comparative-only opposes without naming an image issue, and politically-framed opposes that don't cite a visual or technical problem. If any pattern matches, you get a confirm dialog asking if you really want to submit ''as is''.
* '''Nom-age check''': if the nomination was created less than 60 seconds before your vote, a confirm dialog asks whether you actually evaluated the image (the FPC rules require honest review, not reflex voting).
* '''Already-voted detection''': the script scans the nom for your previous vote ''at any indent level'' (including {{tl|s}}-only confirmations buried in discussion threads) so you don't accidentally double-vote. A vote belongs to the user whose signature closes it, so "per [[User:Bob|Bob]]" in someone else's rationale is never taken as Bob's vote.

=== Voting eligibility / role gating ===

* Anonymous users are blocked (FPC requires a registered account).
* Vote buttons (Support / Oppose / Neutral) hide unless your account is at least 10 days old and has at least 100 edits outside user and talk pages, as [[Commons:Featured picture candidates/rules#General rules|rule 4]] asks. [[User:Wilfredor/fpc-archiver|fpc-archiver]] applies the same rule when it closes a nomination, so the script never offers you a vote that the closer would strike. The nominator of the candidate may always vote. Your edits are counted once; after that the script remembers when your account qualified.
* Role-restricted buttons hide automatically: Withdraw / Info only show if you're the nominator; Oppose / Neutral only show if you're not.
* The "closed", "withdrawn", "FPXed", "FPDed" and 5th-day-rule states (the last for a single picture), and the end of the nine-day voting period, hide all vote buttons.

=== Compact toolbar layout ===

A single inline row under each nom: the vote buttons (one set per alternative), the ··· More menu for everything else, and the pattern badge. The "Already voted" badge and the ✏ Edit my vote button appear once you've voted. Nothing is duplicated even on subpages with <code>====Alternative====</code> sub-headings.

=== The count ===

Next to every nomination the script shows how old it is, the tally so far and what it still needs. The tally is the one [[User:Wilfredor/fpc-archiver|fpc-archiver]] will use to close the nomination, read the same way, and the tests of both scripts check that they agree:

* One vote per person, the last one cast: a vote cast twice counts once, so the 5th-day rule is not reached early.
* Only signed votes count, cast before the result and before the voting period ended. Struck votes do not count; a vote placed in a reply does.
* "per <nowiki>[[User:X]]</nowiki>" in somebody's comment is not a vote by X, and two votes pasted on one line keep their own signers.
* On a delisting, Delist and Keep are counted the way Support and Oppose are on a nomination.

A vote from an account blocked for sock puppetry (abusing multiple accounts, evading a block, long-term abuse) is marked with an amber badge. The vote report then names the vote, who blocked the account and when, and where the nomination stands without it. Whether such a vote counts is for the closer to decide.

=== Vote report ===

[[File:FPC voter user script on Wikimedia Commons, vote report.jpg|thumb|right|420px|The vote report of a candidate: age, tally, how large the reviewing panel is so far, and how often comparable nominations were promoted.]]

The '''Vote report''' button compares the nomination with 2,872 closed nominations, counted the same way: how far it is from passing, how large the reviewing panel is so far, and how often nominations in the same position, at the same age, were promoted. It describes the nomination, not the reviewers.

=== Technical panel ===

Next to every nominated image, read from the file's metadata and its description page:

* '''Camera and sensor''': the body, its release year and a link to its Wikipedia article; the sensor size, crop factor and pixel pitch. Drones are recognised by the camera code their files carry (FC3582, L2D-20c and so on). Phones and cameras the script does not know get an approximate sensor, marked as such.
* '''Lens''': the focal range and the apertures read from the lens name, any teleconverter named in it, and for the most used lenses a few facts such as the year, the macro magnification or the stabilisation.
* '''Capture''': focal length, aperture, shutter and ISO, with the full-frame equivalents on a smaller sensor.
* '''Shooting context''': how much light there was (EV), and what the settings mean for this camera and lens. Whether the photo was taken wide open, where lenses are softest and the corners above all, or how many stops down. From which aperture diffraction softens this sensor, which depends on its pixel size: about f/15 on a 61 MP full frame, only past f/22 on a 24 MP one. A long lens used below the 1/focal hand-holding speed, and an ISO that is high for the size of the sensor.
* '''Output''': the pixel count against the camera's native resolution, which tells a crop or a downsized export from an upscale or an undisclosed stitch. The pixel-binned files of phones and drones (12 MP from a 48 MP sensor), the high-resolution modes of sensor-shift bodies, panoramas, scans and line-scan photographs are recognised for what they are.
* '''When & where''', '''author''' (with how many featured pictures they have), '''educational value''' (use across the wikis), '''other assessments''' and '''provenance''' (colour space and software).

=== Readiness checks ===

[[File:FPC voter user script on Wikimedia Commons, readiness checks.png|thumb|right|420px|The checks behind the FP-ready pill: here one possible issue, a missing depicts statement with a button that suggests one, and thirteen checks passed. The photograph is [[:File:Citerne souterraine d'Henchir Rougga.jpg]] by [[User:Skander zarrad|Skander zarrad]].]]

The FP-ready pill above the image sums up the automatic checks, and a click on it lists them, each with what it found: description, source, author, date, categories, licence, coordinates for a place, a depicts statement (with a button that suggests one from the categories), and a resolution of at least 2 MP. They also flag EXIF that cannot be right: a date before the camera came out, an ISO or a shutter speed the body cannot reach, a focal length outside the lens's range, an aperture wider than the lens, a 35 mm equivalent that does not fit the sensor, or software known for generating images. A warning the image itself answers is turned into a pass: a slow shutter on a picture that measures sharp says that a tripod or stabilisation held it.

The pill reads '''✓ FP-ready''' when nothing is wrong with the image, with the count of fixups the file page still needs (a gallery line, a depicts statement). Otherwise it shows '''⚠''' and the number of image-quality issues, and the top of the technical panel names the main one.

=== Hover zoom ===

[[File:FPC voter user script on Wikimedia Commons, hover zoom at 100 percent.png|thumb|right|360px|The hover zoom shows the image at 100% under the pointer. The photograph is [[:File:Citerne souterraine d'Henchir Rougga.jpg]] by [[User:Skander zarrad|Skander zarrad]].]]

Pointing at a nominated image opens a round loupe with that part of the image at 100%, the size at which sharpness and noise are judged, without opening the file. {{key press|Esc}} switches it off and on, and the options can hide it.

{{clear}}
=== Deep inspection ===

<gallery widths="320px" heights="320px">
File:FPC voter user script on Wikimedia Commons, deep inspection.png|The Overview tab: the score, what it is weighed against, the concerns left and one line per measurement.
File:FPC voter user script on Wikimedia Commons, deep inspection, exposure.png|The Exposure tab: clipped shadows marked in blue, and the histogram of the three channels.
</gallery>

'''Deep inspect''', under the technical panel, measures the image itself, on a copy of up to 4096 pixels from the server, and opens its findings in six tabs:

* '''Overview''': a composite technical-quality score out of 10, computed from the measurements and not an aesthetic rating (composition is left out), the genre, camera, lens and settings the findings are weighed against, and the concerns that remain for that type of photograph.
* '''ELA''': error level analysis, which can point at pasted or retouched areas but can never clear an image.
* '''Sharpness''': how much of the frame is critically sharp, and the corners against the centre.
* '''Exposure''': clipped highlights marked in red and blocked shadows in blue on the image, and the histogram.
* '''Noise''': noise in the shadows and flat areas, JPEG blocking and fringing.
* '''Resolution''': the detail the image really resolves against its pixel count, which tells a soft or upscaled file from a sharp one.

Each finding is weighed against the likely genre: a soft corner is fine on a 600 mm wildlife shot and a real weakness on an architecture nomination, and the same holds for noise at a high ISO or a shallow depth of field. They are hints of where to look at 100%, not verdicts.

=== Options ===

[[File:FPC voter user script on Wikimedia Commons, options.png|thumb|right|200px|The options, opened from the ⚙ button.]]

The '''⚙''' button at the bottom right of the page opens the options: a dark, light or automatic theme, the accent colour, the text size, the width of the technical panel, which parts to show (the technical panel, the FP-ready pill, the hover zoom, the help icons, the animations), which vote buttons to show, and which sections of the technical panel. '''Hide past votes until hover''' blurs the other votes of each nomination until you point at them, so you can judge the image before you see how others voted.

'''Save''' keeps the options on a page of your own, <code>User:''you''/fpc-voter.json</code>, so they follow you to any browser; '''Reset''' brings back the defaults.
{{clear}}

== Reporting bugs ==

Please open issues on my [[User talk:Wilfredor|talk page]] or on [https://gitlab.wikimedia.org/wilfredor2/commons-scripts/-/issues GitLab]. Useful to include: the nomination subpage, the version the script names in the browser console when it starts ({{code|[fpc-voter] v…}}) and any console error visible in DevTools (F12).

== Source ==

The JavaScript lives at [[User:Wilfredor/fpc-voter.js]] and is developed in the [https://gitlab.wikimedia.org/wilfredor2/commons-scripts commons-scripts repository], where its tests run. It is uploaded by a Python helper that escapes wikitext brackets and tildes inside the script source so it doesn't accidentally tag pages or sign as me.

== See also ==

* [[User:Wilfredor/fpc-voter/Changelog]]: the changes you may notice, one entry per version
* [[User:Wilfredor/fpc-archiver]]: the companion closing and archiving script
* [[Commons:Featured picture candidates/rules]]: the rules the script implements

[[Category:User scripts by Wilfredor|fpc-voter]]
"""

PAGES['User:Wilfredor/fpc-voter/Changelog'] = """The changes to [[User:Wilfredor/fpc-voter|FPC voter]] that you may notice, newest first, one entry per version. A version is one save of the script on Commons, and its number is that save's place in the [[Special:History/User:Wilfredor/fpc-voter.js|page history]]. From version 133 on, the script names its version in the browser console when it starts. Each entry links to the code of that version and to what changed in it. A new version reaches your browser after a hard reload, {{key press|Ctrl|Shift|R}}.

== Version 135 ==
7 November 2026 · [[Special:PermanentLink/1297224086|code]] · [[Special:Diff/1296937112/1297224086|changes]]
* On a nomination with an alternative each version has its own buttons, and your vote is written as a plain Support under the version it is for, where the close counts it; an alternative posted later under its own heading counts as a version too. The edit summary names the file.
* The 5th-day rule no longer hides the buttons of a nomination with alternatives, which FPCBot does not close early either.
* Edit my vote asks on which version: only your vote there is struck, and the new one goes under it.
* A delisting is voted Delist or Keep. Delist and replace, which FPCBot leaves to a person to count, is offered only where the nomination already puts a replacement forward.
* A vote that rewrites the nomination, as a vote under the original does, merges with an edit you made in another tab in the meantime, or stops, instead of replacing it.
* The More list opens above the information box of the nomination below it.

== Version 134 ==
6 November 2026 · [[Special:PermanentLink/1296937112|code]] · [[Special:Diff/1296666225/1296937112|changes]]
* Notes that ran two pieces together read as sentences again: the deep inspection title, the corner note under Sharpness, the tooltip of the FP-ready pill, the note on an upscaled file, the label of the wikitext editor, the tooltip of the sensor box and a failed save of the options.
* A warning the image itself answers, such as a slow shutter on a photograph that measures sharp, no longer keeps "(warning)" in its note once it has turned into a pass.

== Version 133 ==
6 November 2026 · [[Special:PermanentLink/1296666225|code]] · [[Special:Diff/1296168966/1296666225|changes]]
* The tally under each nomination is counted as the closer counts it: one vote per person, signed, cast before the result and before the voting period ended, a vote in a reply included, and Delist and Keep on a delisting.
* A vote from an account blocked for sock puppetry is marked with an amber badge, and the vote report says where the nomination stands without it; whether it counts is for the closer.
* The vote report compares the nomination with 2,872 closed nominations, counted the same way.
* The technical panel gives the right sensor for cameras it misread, among them the Fujifilm GFX, the Canon EOS M50 Mark II and EOS-1D X, the Nikon Z50 II, the Panasonic S5 II and FZ1000 II, the Sony RX compacts and the DJI drones, knows the cameras of this year's nominations and links each to its own Wikipedia article.
* Shooting context says whether the photo was taken wide open or how many stops down, with which teleconverter, and from which aperture diffraction softens that particular sensor; the lens tooltip gives the focal range and apertures read from the lens name.
* ISO is weighed by the size of the sensor, the hand-holding rule uses the crop factor when the camera does not record the 35 mm focal length, phone and drone files at their usual pixel-binned size are no longer called cropped, and line-scan photographs get a check of their own.

== Versions 1 to 132 ==
23 May 2026 to 5 November 2026 · [[Special:PermanentLink/1296168966|code]] · [[Special:History/User:Wilfredor/fpc-voter.js|history]]
* First releases. Vote and comment buttons under every nomination, separate votes on each alternative, Edit my vote, the checks before a vote is saved, the technical panel next to each image (it came from fpc-archiver), the readiness pill and the vote report. The edit summaries in the page history say what each save changed.
* Version 132 offers the vote buttons only to an account the closer will count: ten days old, with a hundred edits outside user and talk pages, as rule 4 asks.
"""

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

Every page edit is '''surgical'''. The description parameter and the category lines are replaced where they stand and the rest of the page is left byte for byte as it was: a file page carries assessments, structured data and templates that no script should rewrite because it was asked to fix a typo. A category that stays keeps its sort key, so a deliberate sort goes on sorting where it did. What the page has commented out, or written inside a tag such as <code>nowiki</code>, <code>math</code> or <code>gallery</code>, stays exactly as it is. A category switched off in a comment is not shown as one of the file's, and nothing is ever written inside a comment or a tag.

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

The findings are grouped by the relationship between the two categories rather than listed one file at a time. A subcategory that is a building on the same street produces dozens of findings that are all the same finding, and reading them one by one buries the few that are not. A relationship holding a single file is the one worth looking at.

== What it can and cannot tell you ==

The category tree can say that a file is in a category and below it. It cannot say whether that is right, because that depends on what the photograph shows. What the tool does instead is separate the findings that something explains from the ones that nothing explains yet, and say which is which.

Two of those explanations come with the run. A file that is below in several places at once is almost always a general view, a street with five buildings on it or a group with five people in it. A file whose own name carries the subject of this category is a file about this category.

The third explanation is offered rather than run, over the files that are left, because it costs a request each. It reads their history and asks whether this category was added in the same edit as the one below it, added afterwards, or was here first while the file was filed below later. Only the last of those looks like something forgotten, and it is the one that gets a border of its own. A file somebody decided goes quiet; a file whose history says nothing keeps the border it had.

'''The borders are the whole of it.''' Pale means something explains this file, amber means nothing does yet, red means this category was here first and the file was filed below afterwards. Hovering says which in words.

Categories marked with {{tl|User category}} are exempt from over-categorisation by the rule itself, and the panel says so instead of listing findings.

Nothing here is a verdict. Every mark carries the reason it was read that way, and where nothing explains a file the tool says nothing rather than calling it wrong.

== Where it stops ==

A very wide tree is not read to the end. It stops at 300 categories and 5000 files, and the panel says so when that happens, because a truncated answer that looks complete is worse than no answer.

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

== These are real errors, not rounding ==

When the two sides disagree they disagree by kilometres, not by a rounded decimal place, so there is no threshold to set: the panel shows the distance and you decide.

== Which side wins ==

The wikitext, and the panel leads with it. That was settled on-wiki when SchlurcherBot11 was withdrawn in November 2022, and it matters practically as well as socially: SchlurcherBot writes structured data '''from''' the wikitext, so a fix applied only to the structured data side is quietly undone later.

Copying the wikitext over reuses the existing statement id where there is one, so the statement is replaced in place and keeps its rank and its qualifiers instead of losing them.

== What it does not touch ==

; Degrees, minutes and seconds
: <code>{{tl|Location}}|42|54|44.7|N|72|43|10.1|E</code> read as though it were decimal gives 42, 54, which is a perfectly plausible looking coordinate several hundred kilometres from the right one. A template whose parameters carry N, S, E or W is reported and left alone.
; A file where both sides agree
: Nothing is drawn. Silence is the right answer and it should look like nothing rather than like an empty panel.
; A value that is not a coordinate
: A latitude past the poles or a longitude past the meridian is a field holding something else, and is ignored rather than written anywhere.

Every write is tagged <code>ToolSDC</code>, so the edits are easy to find in your contributions. Nothing is written without a click.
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

The player lives at [[User:Wilfredor/webamp.bundle.js]] and is loaded from Commons like any other script, so opening it sends your address to nobody outside Wikimedia. It is fetched when you open the player, not when you load the page.
""")

PAGES['User:Wilfredor/commons-licence-conflicts'] = doc(
    'commons-licence-conflicts',
    infobox('commons-licence-conflicts',
            'Show what a file page says against its own licence, file by file or for a whole category',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-11-15',
            SHOT % ('Licence conflicts user script on Wikimedia Commons, note under the licence.png',
                    'The note on a public domain file whose own metadata keeps a copyright')),
    """== Overview ==

'''commons-licence-conflicts''' puts a short note under the licence of a file page when something on the page disagrees with that licence: a copyright line or terms of use written into the file itself, a picture agency in the credit, or a licence in the structured data that the page does not give. It only reads. It never tags a file, never edits anything and never says that a file is not free.

Checking a licence on Commons means putting the licence templates side by side with what the file says about itself, its credit line and its structured data, and that is done by hand every time. It came up in about seventeen threads of [[Commons:Village pump/Copyright]] in September and October 2026, which is where [[User:Wilfredor/Script ideas#Licence conflict panel|the idea]] comes from.

== Using it ==

Open any file page. When nothing disagrees with the licence, nothing changes. When something does, a yellow note appears right under the licensing heading, above the licence templates. A sentence says what the page gives, such as ''Every licence on this page is public domain, but:'', and the list under it says what disagrees, quoting what the file or the page says. A last line says what to check next, with the action that fits when the answer is no: '''Nominate for deletion''' when the source does not support the licence, or '''Tag as missing permission''' when an agency or somebody else's name is involved, which gives the uploader seven days to send the permission to [[Commons:Volunteer Response Team|VRT]]. When only the structured data disagrees, it points at the history of the page instead, since the right side depends on which one was changed later. '''About this note''', at its foot, leads here.

The actions are those of [[Help:QuickDelete|QuickDelete]], Commons' own gadget: one click opens its dialog, which asks for the reason or for a confirmation, tags the file and tells the uploader. The script itself writes nothing. Logged out, the actions are plain links to the pages that explain them.

It works the same in every interface language, because it reads the licences from the templates themselves rather than from their translated text; the note itself is in English. It is not shown on an old revision of the page, whose licences are not today's, and it is not printed.

== On a category page ==

On a category page, '''Check licences''', by the title or in the Tools menu, opens a panel at the top of the page. It checks the files of the category, or those of its subcategories too, one or two levels down, as chosen before pressing '''Check''', up to a thousand files; on a category with no files of its own it starts with its subcategories. It takes a few seconds for every two hundred files, shows how far it has got, and changes nothing.

The answer is a message of the wiki and a sortable table of the files it marked, each one with its thumbnail, the subcategory it was found in, what disagrees with its licence and the action that fits: '''Nominate for deletion''', '''Tag as missing permission''', or its '''History''' when only the structured data disagrees. The source of a file is not on the category page, so the tooltip of each action says what to check first. The files shown on the page itself also get a line under their thumbnail.

A category page shows no licence box, so there the licences are read off the names of the licence templates, ''or later'' templates such as {{tl|Cc-by-sa-2.0+}} included. On 525 files, the check of a category and the note of the file page agreed on every file.

== What it compares ==

* The licences the page gives, read from the licence templates.
* What the file says about itself: the copyright, artist, credit and terms of use that a camera or an editing program wrote into its EXIF, IPTC or XMP, and the mark some programs set to say that a file is copyrighted.
* The author and credit lines of the page.
* The licence and the copyright status in the structured data.

== What it points out ==

* On a page whose every licence is public domain: a copyright line, terms of use or the copyrighted mark in the file, or a copyright kept by the page's own author line. [[:File:Chargé d’Affaires at the U.S. Embassy in Nicaragua, Elias Baumann.jpg]], the page in the screenshot, is one.
* On any page: a picture agency or a stock site, such as Getty Images, Reuters, AFP or Shutterstock, named in the file or in the credit.
* On a page that says own work: a copyright or artist line in the file that names somebody else. A user name beside a real name is not counted, since Wilfredor and Wilfredo Rodriguez can be one person, and this check is left out for uploaders with the autopatrol right.
* A licence in the structured data that no licence on the page gives, as on many pages that give CC BY-SA 4.0 while their structured data adds CC BY 4.0, or CC BY 1.0 in the structured data of a page that gives CC BY 4.0 alone, or a copyright status that contradicts every licence on the page, as on [[:File:Trier Quant Marktkreuz.jpg]].

== What it leaves alone ==

* Default text that phones and cameras write by themselves, such as ''Copyright,Spreadtrum,2011'', ''Artist-freed'' or an artist called ''Artist'', and a file whose page carries {{tl|Wrong Exif}}, which already says that the file's own copyright line is wrong.
* A licence written into the file, such as ''Creative Commons CC0 1.0 Universal'', which is a statement and not a claim.
* A photographer's own ''all rights reserved'' beside the free licence they chose.
* The copyright line that a museum or an archive writes into its photograph of a public domain painting or document.
* A photograph of a public domain work whose page also gives a licence for the photograph, so that structured data saying copyrighted is right.
* A photographer named on a public domain page, which is the normal case for government photographs.
* A name alone in the copyright line of a public domain file, where the cameras of government photographers write it, and the courtesy texts of the US government, the White House's and Homeland Security's. The copyrighted mark of the file counts only beside a line that claims something, and the sentences of the US military templates on the copyright status claim nothing. On the thousand files under ''21st-century male diplomats of the United States'', these had made 514 of 532 marks; the 18 left are each a real difference.
* A version that the page's licence template gives. A template that gives several versions at once, such as CC BY-SA 3.0, 2.5, 2.0 and 1.0, shows only the first of them on the page, so the names of the templates are read too.
* Structured data that gives fewer licences than the page, which is incomplete rather than contradictory.

On 400 real files, recent uploads and others taken at random, it showed a note on three, and all three were a licence in the structured data that the page does not give. On 75 pages from Commons' own tracking categories of pages whose structured data gives a different licence, it showed a note on 55; the other 20 had structured data that gives fewer licences than the page, a template that does give the older versions, or an item that is not a licence, such as ''logo''.

== What it does not do ==

It does not decide anything. Each line can have an innocent explanation, and the note says so. It writes nothing itself, and on a file page it asks for little: the structured data comes with the page, the file's own metadata is one request, the uploader's rights are asked only for the own work check, the page's templates only when the structured data gives an older version of a licence the page gives, and Wikidata only when the structured data names a licence the script does not know.
""")

PAGES['User:Wilfredor/commons-promotion-filer'] = doc(
    'commons-promotion-filer',
    infobox('commons-promotion-filer',
            'File your own promoted pictures in your own categories',
            '[[User:Wilfredor|Wilfredor]]', 'Maintained', '2026-11-14',
            SHOT % ('Promotion filer user script on Wikimedia Commons, badge and both lists.png',
                    'The badge by the title and the two lists it opens, with the gear at the top, both outlined in red')),
    """== Overview ==

'''commons-promotion-filer''' puts one badge at the top right of your own talk page, beside the page title: the Quality Image seal with the Featured Picture star on its corner. Pressing it files your Quality Images and your Featured Pictures.

[[User:QICbot|QICbot]] and [[User:FPCBot|FPCBot]] tell you on your talk page every time a picture of yours is promoted, but nothing puts the picture into the category where you keep them, so the category falls behind. This finds the ones that are missing and adds them.

== Using it ==

The seal is in colour while your talk page has a Quality Image notice, and the star while it has a Featured Picture one. Either is greyed out when only the archives of your talk page have one, for instance because the archiving bot took the notice away before you filed its picture, and a kind with no notice anywhere is left out of the badge. Press it: for each kind it reads the promotion notices on your talk page and in its archives, compares them with your category, and shows the pictures that are not in it yet, the Quality Images and the Featured Pictures one under the other. '''Nothing is written until you press the button under a list.''' Press the badge again to close the lists.

The first time, it asks which category your Quality Images and your Featured Pictures go in, with the name your account already uses filled in. It looks for that category under your user name and under the names your own latest uploads credit you as, such as ''Your Name'' in <code><nowiki>[[User:You|Your Name]]</nowiki></code>, and when more than one exists it offers the one that holds the most pictures. The gear at the top of the panel changes it later.

== What it writes ==

One line on the file page, the category, and nothing else. It does not add {{tl|QualityImage}} and does not touch {{tl|Assessments}}.

A picture that is already in the category is skipped, so a run that was interrupted can simply be run again.

== What it leaves alone ==

Pictures taken by somebody else. You can nominate other people's work, and the promotion notice still arrives on your talk page, but a category of your own pictures should not collect them.

They are listed under ''the ones it left alone, and why'', each with the author line that caused it. If it read that line wrongly, for instance because the author field names the sculptor rather than the photographer, tick the box and it files that one too.

== Clearing the notices ==

When the filing is done, it offers to take off your talk page the notices whose pictures are now in the category, and says how many before doing it.

A notice goes only when its own picture is in your category. Nothing that is not a promotion notice is ever removed, and a whole section goes only when nothing but signatures is left in it: one sentence written by anybody and the section stays.

== Sets ==

A Featured Picture set notice names the set, not its pictures: FPCBot lists those in a gallery right above the notice. The run reads that gallery, in the shape FPCBot has used since August 2025 and in the older one, and files the pictures of the set like any other. The notice and its gallery come off the talk page together, and only once every picture of the set is filed. A set notice with no gallery right above it is counted and said, instead of being left out in silence.

== What it does not do ==

It works on your own talk page and nowhere else, writes nothing without a click, and never edits anybody else's page.
""")

TAGS = {



    'commons-listfiles-editor.js': 'commons-listfiles-editor',
    'commons-subcat-overlap.js': 'commons-subcat-overlap',
    'commons-sdc-coords.js': 'commons-sdc-coords',
    'commons-promotion-filer.js': 'commons-promotion-filer',
    'commons-licence-conflicts.js': 'commons-licence-conflicts',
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
