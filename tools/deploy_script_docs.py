"""Create the user-script category, the per-script documentation pages and
their translations, and tag each .js page so both the source and its
documentation are findable.

The documentation pages are the files in docs/, in the layout that the
"Documentation pages" part of CONTRIBUTING.md describes. A translation is
written only after its English page, and names the revision it was made from.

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
import re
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

PAGES = {}

# The documentation pages are files, docs/<name>.wiki in English and
# docs/<lang>/<name>.wiki for each translation, all in the layout that the
# "Documentation pages" part of CONTRIBUTING.md describes. The changelogs stay
# below, because tools/changelog_entry.py writes them here.
DOCS_DIR = os.path.join(os.path.dirname(HERE), 'docs')
LANGS = ('es', 'fr', 'pt')
# A translation names the revision of the English page it was translated from.
# Its file holds this mark, and the revision goes in when the page is written.
REVID = '{{REVID}}'
DOCS = sorted(f[:-len('.wiki')] for f in os.listdir(DOCS_DIR) if f.endswith('.wiki'))
TRANSLATIONS = {}
for _name in DOCS:
    with open(os.path.join(DOCS_DIR, _name + '.wiki')) as _f:
        PAGES['User:Wilfredor/' + _name] = _f.read()
    for _lang in LANGS:
        _path = os.path.join(DOCS_DIR, _lang, _name + '.wiki')
        if os.path.exists(_path):
            with open(_path) as _f:
                TRANSLATIONS['User:Wilfredor/%s/%s' % (_name, _lang)] = ('User:Wilfredor/' + _name, _f.read())

# What changed in the batch uploader, for the people who use it. Kept short on
# purpose: what a user can notice, not how it was done. One entry per release,
# newest first, dated by when it went live.
PAGES['User:Wilfredor/commons-batch-uploader/Changelog'] = """The changes to [[User:Wilfredor/commons-batch-uploader|Batch upload]] that you may notice, newest first, one entry per version. A version is one save of the script on Commons, and its number is that save's place in the page history. Up to version 222 that is the [[Special:History/User:Wilfredor/commons-batch-uploader.js|history of the page you import]]. From version 223 the tool is on [[User:Wilfredor/commons-batch-uploader/core.js]] and the count goes on in [[Special:History/User:Wilfredor/commons-batch-uploader/core.js|its history]]. From version 199 on, the tool gives its number in its log and in every report sent from it. Each entry links to the code of that version and to what changed in it. Before version 175 the changes were noted a day at a time, so each of those entries covers that day's versions. A new version reaches your browser after a hard reload, {{key press|Ctrl|Shift|R}}.

== Version 227 ==
29 December 2026 · [[Special:PermanentLink/1326373878|code]] · [[Special:Diff/1324925343/1326373878|changes]]
* If Commons loses its copy of a file while putting it together (uploadstash-bad-path), the file is sent again by itself. Before, it stopped, and Retry met the same error every time.

== Version 226 ==
26 December 2026 · [[Special:PermanentLink/1324925343|code]] · [[Special:Diff/1323152087/1324925343|changes]]
* When your author is a template, the structured data now carries the name the template shows instead of the text of the template. If that is not plainly one name, no creator is added.

== Version 225 ==
23 December 2026 · [[Special:PermanentLink/1323152087|code]] · [[Special:Diff/1322899613/1323152087|changes]]
* If you replace a photo during a metadata read, the uploader no longer copies GPS coordinates from the old photo into the new export or its description.
* When you reopen a batch, the uploader asks for the file again if the saved copy has a different name, size or modification date.
* If the first read failed, picking the original photo again restores its date and location.
* '''Reconnect the remembered files''' restores a separate row for each copy of a file. If two files with the same name changed on disk, use the magnifying glass in the row you want to reconnect.
* Adding copies back while '''Undo''' is available keeps their separate descriptions.
* Large folders and batches of videos take less time to add to the list.

== Version 224 ==
23 December 2026 · [[Special:PermanentLink/1322899613|code]] · [[Special:Diff/1322118066/1322899613|changes]]
* Dragging files into the box works again in Chromium browsers such as Edge. If the browser cannot remember a file for later, the uploader still takes the copy you dropped.
* Open '''More fields''' to find your template buttons directly above '''Other information'''.
* If you cannot sign in to the converter, the uploader suggests adding a WebM video or a developed photo directly.

== Version 223 ==
22 December 2026 · [[Special:PermanentLink/1322118066|code]] · [[Special:Diff/1321980887/1322118066|changes]]
* The page you import is now a small loader of 4 KB. The tool itself, over a megabyte, is fetched only on the batch upload page and on UploadWizard, so every other page of Commons loads without it. Nothing changes in your common.js.
* If the tool cannot be fetched, the batch upload page says so and asks you to reload, instead of staying blank.

== Version 222 ==
21 December 2026 · [[Special:PermanentLink/1321980887|code]] · [[Special:Diff/1321684992/1321980887|changes]]
* Adding files opens the first visible file that needs a description, even if a published file from the previous batch is still open.
* '''Publish that one''' sends only the file that was ready and leaves the queue paused. The copy panel protects any of the selected drafts you describe while choosing the fields.
* Browse the full list of languages with the arrow or search by name or code. Your languages come first.
* Category buttons update when a category moves between recent batches and the current queue. Settings lists any template buttons that exceed the limit of twelve.

== Version 221 ==
21 December 2026 · [[Special:PermanentLink/1321684992|code]] · [[Special:Diff/1321679688/1321684992|changes]]
* With one of the offered licences, the licence of a published file is also saved as structured data, and for an own work so are the source and the creator, as on files uploaded by hand. The file then no longer lands in the categories of files missing a structured licence.

== Version 220 ==
21 December 2026 · [[Special:PermanentLink/1321679688|code]] · [[Special:Diff/1321459586/1321679688|changes]]
* A video Commons does not take, such as the .mov of a phone or the .mp4 of a camera, is no longer left out. It becomes a row named with a .webm ending, raw2commons converts it to WebM and the tool publishes it with its description, as it does a camera raw file. The date and the place are read from the video.
* Two videos with the same name and different endings, such as clip.mov and clip.mp4, are named clip.webm and clip-mp4.webm.

== Version 219 ==
21 December 2026 · [[Special:PermanentLink/1321459586|code]] · [[Special:Diff/1321429296/1321459586|changes]]
* When you add files, the first new one that still needs a description opens by itself, with the cursor in its description.
* If only one of several files is described when you press Publish, the tool asks first, and offers to copy its fields to the others, to publish that one, or to cancel.
* The language box of a description starts with your languages: the ones you set in Settings, your interface language, that of your Default preset and the ones you used lately, then a few common ones, then all of them.
* The categories of files you published in earlier batches are offered after those of the queue, and Settings can switch that off or forget them.
* Template buttons: each template you list in Settings, such as {{tl|Personality rights}}, becomes a button that adds it to Other information.
* A camera raw file dropped on the list, or picked in a browser that gives it no image type, is no longer left out without a word.

== Version 218 ==
21 December 2026 · [[Special:PermanentLink/1321429296|code]] · [[Special:Diff/1313376213/1321429296|changes]]
* Camera raw files (NEF, CR2, CR3, ARW, DNG and the others LibRaw reads) are no longer left out: raw2commons develops them into a 16-bit TIFF, or the 8-bit TIFF, 16-bit PNG or JPEG chosen in Settings, with their EXIF, and the Date, the Camera location and the camera's preview come from it. Connect it once, from Settings or from the file.
* Copying metadata onto a file that stopped for want of a licence or a description lets it go, as typing in its row does.

== Version 217 ==
9 December 2026 · [[Special:PermanentLink/1313376213|code]] · [[Special:Diff/1308394158/1313376213|changes]]
* The line above the list, with the number of files selected, the box that selects them all, Collapse all, Pause and Remove, stays under the toolbar however far down the list you go, so what you do to the selected files is always in reach.
* Pause and Remove there are icons, a pause sign and a bin, and pointing at one says what it does. Remove all 12? still shows in words while it asks.
* A box reached with the keyboard, or a file the page takes you to, is no longer left hidden under the toolbar.

== Version 216 ==
29 November 2026 · [[Special:PermanentLink/1308394158|code]] · [[Special:Diff/1308230185/1308394158|changes]]
* The form of a file shows the licence with the fields that change from one file to the next. The template, source, author, camera location and other information are under More fields, which stays open or closed as you leave it, in this browser, and opens by itself on a file where one of them needs something. Opening it no longer edits your settings page.
* Each file has one menu, ⋯, with Copy to other files…, Apply preset…, Pause and Remove, where buttons showed when you pointed at the row. A paused file keeps Resume on its row, and the notes of a closed row are short, with the whole sentence in its form.
* The box above the list shows whether all, some or none of the files are selected. Remove there acts on the selected files, and asks Remove all 12? only when they are the whole list. Pause there says how many files it paused, with Undo.
* When the queue stops at a file that needs attention, the bar says which file and why, with Rename or Fix and Pause it, and it cannot be closed while the queue waits there. While the queue runs, the line under the buttons says Publishing 12 of 28. The end of a batch is said in the bar, before what is left to fix, with Show them for the files that were not published.
* The filter is called Not ready, with the number of files that will not go. Presets appears once there are files and a preset to give them, Select files is the blue button of an empty list, and a second tab says the tool is open in another one, with Reload.
* Settings is one column of sections, Presets, Licences, Display and Publishing, with the rest folded under Advanced. The on and off settings are switches, Saved shows under the setting you changed, and one that could not be saved says so there, with Save again at the top. Settings opens at its top, and going back finds the list where you left it.
* The tab with the page as it will be published is called Wikitext. The copy panel starts with Copy to, has Reset and Clear all for the fields, and Number the names says its rule under the box. Rename asks for a New name, with its rule under the box too.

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

PAGES['User:Wilfredor/fpc-voter/Changelog'] = """The changes to [[User:Wilfredor/fpc-voter|FPC voter]] that you may notice, newest first, one entry per version. A version is one save of the script on Commons, and its number is that save's place in the [[Special:History/User:Wilfredor/fpc-voter.js|page history]]. From version 133 on, the script names its version in the browser console when it starts. Each entry links to the code of that version and to what changed in it. A new version reaches your browser after a hard reload, {{key press|Ctrl|Shift|R}}.

== Version 137 ==
9 December 2026 · [[Special:PermanentLink/1313369188|code]] · [[Special:Diff/1310990588/1313369188|changes]]
* The tally reads votes as [[User:FPCBot|FPCBot]] reads them: a vote template in another language that FPCBot counts, such as {{tl|Pro}}, counts, and so does a vote signed with {{tl|Unsigned}}, for the user it names.
* Nothing inside a comment, a collapsed box, a struck passage or an image note counts, and a template that is not a vote for FPCBot, such as {{tl|ws}}, no longer counts as one.

== Version 136 ==
5 December 2026 · [[Special:PermanentLink/1310990588|code]] · [[Special:Diff/1297224086/1310990588|changes]]
* Edit my vote is offered on a nomination of a single picture too, next to Already voted, and not only on a nomination with alternatives.
* When the window has no room for the technical panel beside the image, the panel opens under the image instead of running past the edge of the page.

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

PAGES['User:Wilfredor/commons-licence-review/Changelog'] = """The changes to [[User:Wilfredor/commons-licence-review|commons-licence-review]] that you may notice, newest first, one entry per version. A version is one save of the script on Commons, and its number is that save's place in the [[Special:History/User:Wilfredor/commons-licence-review.js|page history]]. The script names its version in the browser console when it starts, as in ''[licence-review] build v1 …, ready''. A new version reaches your browser after a hard reload, {{key press|Ctrl|Shift|R}}.

== Version 1 ==
5 December 2026 · [[Special:PermanentLink/1310873304|code]] · [[Special:History/User:Wilfredor/commons-licence-review.js|history]]
* First version. On a category of the review queue, the files as cards, with the licence the page gives, the links to the source and to its archived copy, and what should stop the review. The review is signed in one click once a source has been opened. The same card sits on the page of a file whose review waits.
* The lookups to iNaturalist, the Wayback Machine, YouTube and Flickr, off until you turn them on, and the notes page.
"""
# ------------------------------------------------- category tags for .js pages

TAGS = {



    'commons-listfiles-editor.js': 'commons-listfiles-editor',
    'commons-subcat-overlap.js': 'commons-subcat-overlap',
    'commons-sdc-coords.js': 'commons-sdc-coords',
    'commons-promotion-filer.js': 'commons-promotion-filer',
    'commons-licence-conflicts.js': 'commons-licence-conflicts',
    'commons-licence-review.js': 'commons-licence-review',
    'fpc-voter.js': 'fpc-voter',
    'fpc-archiver.js': 'fpc-archiver',
    'commons-nominator.js': 'commons-nominator',
    'commons-batch-uploader.js': 'commons-batch-uploader',
    'QICvote.js': 'QICvote',
    'justReplace.js': 'justReplace',
    'webamp.js': 'webamp',
    'webamp-test.js': 'webamp-test',
}

SUMMARY = 'Documentation and categorisation of my user scripts'


def main():
    dry = '--dry' in sys.argv
    # Without this the tool only creates what is missing, so a hand edit on the
    # wiki is never overwritten by accident. With it docs/ and the pages below
    # become the source of truth again, which is what you want after editing
    # them. Run it with --dry first and read every diff, not only your own.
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

    def revid(title):
        data = c._get(action='query', prop='revisions', titles=title,
                      rvprop='ids', formatversion=2)
        return data['query']['pages'][0]['revisions'][0]['revid']

    def unmarked(text):
        return re.sub(r'<!-- Translated from revision \S+ ', '<!-- Translated from revision ', text).strip()

    # 3. the translations. One is written only while its English page is live
    # as it is in docs/, so the revision it names is the one it translates.
    for title, (english, text) in TRANSLATIONS.items():
        cur = content(title)
        if cur is not None and not update:
            print('SKIP (already exists):', title)
            continue
        if cur is not None and unmarked(cur) == unmarked(text):
            print('SKIP (unchanged):', title)
            continue
        if (content(english) or '').strip() != PAGES[english].strip():
            print('SKIP (its English page is not live as in docs/ yet):', title)
            continue
        text = text.replace(REVID, str(revid(english)))
        if dry and cur is not None:
            print('--- DIFF', title)
            sys.stdout.writelines(difflib.unified_diff(
                cur.splitlines(True), text.splitlines(True),
                'live', 'generated'))
        write(title, text, SUMMARY)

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
