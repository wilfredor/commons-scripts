#!/usr/bin/env python3
"""Upload the documentation screenshots of the user scripts to Commons.

Run with --check to see what would be uploaded and whether the names are free.
Run with --post to actually upload.
"""
import os
import sys
import json

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from commons import Commons, load_creds

SHOTS = os.path.expanduser("~/commons-helper/screenshots")
DATE = "2026-08-25"

CREDIT = ("The photograph in the screenshot is the uploader's own file "
          "[[:File:Cesta Indigena, Museo Paranaense, Curitiba.jpg]].")
# For a photograph of the uploader's that is not on Commons (yet).
OWN = "The photograph in it is the uploader's own work."
# The photograph in the shots of version 216, a copy of the uploader's own file.
CHURCH = ("The photograph in it is the uploader's own file "
          "[[:File:\u00c9glise Saint-Charles-Borrom\u00e9e (Charlesbourg).jpg]].")

FILES = [
    ("batch-uploader-fields.jpg",
     "Batch upload user script on Wikimedia Commons, metadata form.jpg",
     "Screenshot of the Batch upload user script on Wikimedia Commons. The "
     "form of one queued file is open, showing the name, the description with "
     "its language, the categories, the date and the description template."),

    ("batch-uploader-copy.jpg",
     "Batch upload user script on Wikimedia Commons, copying metadata down the queue.jpg",
     "Screenshot of the Batch upload user script on Wikimedia Commons, showing "
     "the panel that copies the metadata of one file to every file below it in "
     "the queue, with a checkbox for each field that can travel."),

    ("listfiles-editor.jpg",
     "ListFiles editor user script on Wikimedia Commons.jpg",
     "Screenshot of the ListFiles editor user script on Wikimedia Commons. It "
     "adds an inline form to [[Special:ListFiles]] for editing the name, the "
     "description and the categories of a file without leaving the list. The "
     "thumbnails are the uploader's own files."),

    ("commons-nominator.jpg",
     "Commons nominator user script, Quality Image dialog.jpg",
     "Screenshot of the Commons nominator user script on Wikimedia Commons, "
     "showing the Quality Image nomination dialog with the short description "
     "taken from the file page and the count of nominations made today. " + CREDIT),

    ("fpc-archiver.jpg",
     "FPC archiver user script on Wikimedia Commons, toolbar.jpg",
     "Screenshot of the toolbar added by the FPC archiver user script on a "
     "featured picture candidate page on Wikimedia Commons. It reports how "
     "many nominations are ready to close, warns about under reviewed "
     "nominations and keeps a dry run switch on by default."),

    ("fpc-voter.jpg",
     "FPC voter user script on Wikimedia Commons, vote report.jpg",
     "Screenshot of the FPC voter user script on Wikimedia Commons, showing "
     "the vote report of a featured picture candidate with the age of the "
     "nomination, the tally, the size of the panel and how often comparable "
     "nominations were promoted."),

    ("fpc-voter-exif.jpg",
     "FPC voter user script on Wikimedia Commons, technical panel.jpg",
     "Screenshot of the technical panel added by the FPC voter user script to "
     "a featured picture candidate on Wikimedia Commons, showing camera, "
     "capture settings, shooting context, output size against the native "
     "resolution of the camera, authorship and provenance read from the file "
     "metadata."),

    # The FPC voter as of version 133, November 2026.
    ("fpc-voter-nomination.png",
     "FPC voter user script on Wikimedia Commons, nomination with technical panel.png",
     "Screenshot of the FPC voter user script on a featured picture candidate "
     "page on Wikimedia Commons. Above the image are the age of the nomination, "
     "its tally and what it still needs, the FP-ready pill and the Vote report "
     "button. Beside it is the technical panel read from the file metadata: "
     "camera and sensor, lens, capture settings, shooting context (how far the "
     "lens was stopped down and from which aperture diffraction softens this "
     "sensor), likely genre, output size against the native resolution, when "
     "and where, author, educational value, other assessments and provenance. "
     "Under the votes is the vote toolbar with the pattern of the votes so far."),

    ("fpc-voter-deep-inspection.png",
     "FPC voter user script on Wikimedia Commons, deep inspection.png",
     "Screenshot of the deep inspection of the FPC voter user script on "
     "Wikimedia Commons, Overview tab: a composite technical-quality score "
     "computed from the measurements, the genre, camera, lens and settings it "
     "is weighed against, the concerns that remain for this type of "
     "photograph, and one line per measurement (exposure, sharpness, noise and "
     "compression, resolution, error level analysis)."),

    ("fpc-voter-deep-exposure.png",
     "FPC voter user script on Wikimedia Commons, deep inspection, exposure.png",
     "Screenshot of the Exposure tab of the deep inspection of the FPC voter "
     "user script on Wikimedia Commons: the image with its clipped shadows "
     "marked in blue, and the histogram of the three colour channels."),

    ("fpc-voter-more-menu.png",
     "FPC voter user script on Wikimedia Commons, More menu and quick critiques.png",
     "Screenshot of the vote toolbar of the FPC voter user script on Wikimedia "
     "Commons with its More menu open: Question, Comment and Request, and the "
     "quick critiques that are added to a comment (overexposed, underexposed, "
     "chromatic aberration, out of focus, dust spots, bad crop, overprocessed, "
     "oversaturated, white balance). Behind it is a delisting candidate with "
     "its tally and its Delist and replace and Keep buttons."),

    ("fpc-voter-loupe.png",
     "FPC voter user script on Wikimedia Commons, hover zoom at 100 percent.png",
     "Screenshot of the hover zoom (loupe) of the FPC voter user script on "
     "Wikimedia Commons. It shows the part of the nominated image under the "
     "pointer at 100%, the size at which reviewers judge sharpness and noise."),

    ("fpc-voter-readiness.png",
     "FPC voter user script on Wikimedia Commons, readiness checks.png",
     "Screenshot of the readiness checks of the FPC voter user script on "
     "Wikimedia Commons, opened from the FP-ready pill of a featured picture "
     "candidate: one possible issue (no depicts statement, with a button that "
     "suggests one from the categories) and thirteen checks passed, among them "
     "the description, source, author, date and categories of the file page, "
     "the licence, the native camera resolution, a slow shutter reconciled "
     "with the measured sharpness, and the white balance."),

    ("fpc-voter-options.png",
     "FPC voter user script on Wikimedia Commons, options.png",
     "Screenshot of the options of the FPC voter user script on Wikimedia "
     "Commons, opened from its gear button: theme, accent colour, text size, "
     "width of the technical panel, which parts to show, which vote buttons "
     "to show and which sections of the technical panel, with Reset and Save."),

    # The batch uploader as of version 208, November 2026.
    ("batch-uploader-sidebar.png",
     "Batch upload user script on Wikimedia Commons, sidebar link.png",
     "Screenshot of the Participate menu of the Wikimedia Commons sidebar with "
     "the Batch upload link that the Batch upload user script adds after "
     "Upload file."),

    ("batch-uploader-uploadwizard.png",
     "Batch upload user script on Wikimedia Commons, button in UploadWizard.png",
     "Screenshot of the Upload step of UploadWizard on Wikimedia Commons with "
     "the button the Batch upload user script adds under the file picker: "
     "Batch upload, describe first, upload in the background."),

    ("batch-uploader-empty.png",
     "Batch upload user script on Wikimedia Commons, empty batch.png",
     "Screenshot of the Batch upload user script on Wikimedia Commons before "
     "any file is added: the box to select files or drop files and whole "
     "folders, Presets and Settings."),

    ("batch-uploader-queue.png",
     "Batch upload user script on Wikimedia Commons, queue with one file.png",
     "Screenshot of the Batch upload user script on Wikimedia Commons with one "
     "file in the list: the Publish, Rename, Presets and Settings buttons, the "
     "count of files that still need a description, and the row of the file "
     "with its thumbnail, its name on Commons, its preset, its state and its "
     "buttons. " + OWN),

    ("batch-uploader-form.png",
     "Batch upload user script on Wikimedia Commons, form.png",
     "Screenshot of the form of one file in the Batch upload user script on "
     "Wikimedia Commons, as it opens: the name on Commons, the description "
     "and its language, the categories, what the file depicts and the date, "
     "with the other fields behind one toggle. " + OWN),

    ("batch-uploader-form-full.png",
     "Batch upload user script on Wikimedia Commons, form with every field.png",
     "Screenshot of the form of one file in the Batch upload user script on "
     "Wikimedia Commons with every field shown: name, description, "
     "categories, depicts, date, description template, source, author, "
     "licence, location, other information and further parameters of the "
     "description template. " + OWN),

    ("batch-uploader-new-preset.png",
     "Batch upload user script on Wikimedia Commons, new preset.png",
     "Screenshot of the form that creates a metadata preset in the Batch "
     "upload user script on Wikimedia Commons: its name, description "
     "template, description, categories, source, author, licence, "
     "description language, location, date and other information."),

    ("batch-uploader-settings.png",
     "Batch upload user script on Wikimedia Commons, settings.png",
     "Screenshot of the settings of the Batch upload user script on Wikimedia "
     "Commons: the metadata presets, the licence templates, what you want to "
     "see, and what is sent, in what order, and what is kept."),

    # The settings of version 215, taken on 2026-11-29, with four cards and
    # the rest folded under More settings. It takes the place of the shot
    # above on the documentation page.
    ("batch-uploader-settings-cards.png",
     "Batch upload user script on Wikimedia Commons, settings in four cards.png",
     "Screenshot of the settings of the Batch upload user script on Wikimedia "
     "Commons, version 215. Four cards hold the metadata presets with the "
     "language a description starts in, the licence templates, what you want "
     "to see, and publishing with the order of publishing. The settings few "
     "people change are folded under More settings."),

    # Version 216, taken on 2026-11-29: a menu on each row, More fields in the
    # form, the copy panel, and the settings in one column. They take the place
    # of the shots above on the documentation page.
    ("batch-uploader-216-first.png",
     "Batch upload user script on Wikimedia Commons, first screen.png",
     "Screenshot of the Batch upload user script on Wikimedia Commons, "
     "version 216, before any file is added: the box to select files or drop "
     "files and whole folders, Settings, and the links About this tool and "
     "Report a problem."),

    ("batch-uploader-216-list.png",
     "Batch upload user script on Wikimedia Commons, list with the menu of a file.png",
     "Screenshot of the Batch upload user script on Wikimedia Commons, "
     "version 216, with three files in the list: the Publish, Rename, Not "
     "ready and Settings buttons, the line that counts the files and what they still "
     "need, the box that selects every file, and the rows with their "
     "thumbnail, their name on Commons and what each still needs. The menu "
     "of the first file is open, with Copy to other files, Pause and Remove. "
     + CHURCH),

    ("batch-uploader-216-form.png",
     "Batch upload user script on Wikimedia Commons, form of one file.png",
     "Screenshot of the form of one file in the Batch upload user script on "
     "Wikimedia Commons, version 216, as it opens: the file name, the "
     "description and its language, the caption taken from it, the "
     "categories, what the file depicts, the date and the licence, with More "
     "fields folded under them. " + CHURCH),

    ("batch-uploader-216-form-more.png",
     "Batch upload user script on Wikimedia Commons, form with More fields open.png",
     "Screenshot of the form of one file in the Batch upload user script on "
     "Wikimedia Commons, version 216, with More fields open: the description "
     "template, source, author, camera location, other information and the "
     "further parameters of the description template. " + CHURCH),

    ("batch-uploader-216-copy.png",
     "Batch upload user script on Wikimedia Commons, copy panel.png",
     "Screenshot of the Batch upload user script on Wikimedia Commons, "
     "version 216, with the panel that copies the metadata of one file open "
     "under its row: Copy to, the files after this one or the selected "
     "files; Fields to copy, a box for each field with Reset and Clear all; "
     "and Number the names. " + CHURCH),

    ("batch-uploader-216-settings.png",
     "Batch upload user script on Wikimedia Commons, settings in one column.png",
     "Screenshot of the settings of the Batch upload user script on Wikimedia "
     "Commons, version 216, in one column of sections: Presets, with the "
     "language a description starts in; Licences; Display; and Publishing, "
     "with the order of publishing. The settings few people change are "
     "folded under Advanced."),

    ("batch-uploader-request-size.png",
     "Batch upload user script on Wikimedia Commons, request size setting.png",
     "Screenshot of the setting of the Batch upload user script on Wikimedia "
     "Commons that chooses how much is sent in one request: up to 32 MB, up "
     "to 10 MB or 5 MB at a time."),

    ("promotion-filer.png",
     "Promotion filer user script on Wikimedia Commons, Quality Images run.png",
     "Screenshot of the promotion filer user script on Wikimedia Commons. The "
     "script adds two buttons to a contributor's own talk page, one for "
     "Quality Images and one for Featured Pictures, which read the promotion "
     "notices left by QICbot and FPCBot and compare them with the "
     "contributor's own category. The run shown found 71 promoted files not "
     "yet in the category, 632 already there, and 2 uploaded by somebody else "
     "and therefore left alone. The file names listed are the uploader's own "
     "files."),

    # The interface of 2026-11-14: one badge by the title instead of the two
    # buttons, both lists in one panel, the gear at its top. Taken by the
    # uploader in the legacy Vector skin, cropped to the page, with the badge
    # and the gear outlined.
    ("promotion-filer-badge.png",
     "Promotion filer user script on Wikimedia Commons, badge and both lists.png",
     "Screenshot of the promotion filer user script on Wikimedia Commons, on "
     "the contributor's own talk page. The badge at the top right, the Quality "
     "Image seal with the Featured Picture star on its corner, is greyed out "
     "because the promotion notices are only in the talk page archives, and "
     "pressing it opened the panel with both lists. Quality Images: 681 "
     "already in the contributor's category, and 2 uploaded by somebody else "
     "and left alone, each shown with its author line. Featured Pictures: 147 "
     "already there, 21 uploaded by somebody else and 2 renamed. The gear at "
     "the top of the panel sets the two categories. The badge and the gear are "
     "outlined in red for this documentation."),
    # The licence note of 2026-11-15, in the legacy Vector skin, on a public
    # domain file whose own metadata keeps a copyright. Taken headless, logged
    # out, and cropped to the heading and the note. Second version the same
    # day, with the line that says what to check next; third, with its button,
    # as a reader who is logged in sees it.
    ("licence-conflicts-note.png",
     "Licence conflicts user script on Wikimedia Commons, note under the licence.png",
     "Screenshot of the licence conflicts user script on Wikimedia Commons, "
     "under the Licensing heading of [[:File:Charg\u00e9 d\u2019Affaires at the "
     "U.S. Embassy in Nicaragua, Elias Baumann.jpg]]. Every licence on that "
     "page is public domain, and the note the script adds lists what disagrees "
     "with it: the copyright line in the file says \u00a9 2026 United States "
     "Embassy, Nicaragua, its usage terms say that it may not be used without "
     "the permission of the copyright owner, and the file marks itself as "
     "copyrighted. A last line says what to check next, the source given on "
     "the page, with a button that nominates the file for deletion, shown as "
     "a reader who is logged in sees it."),

    # The ListFiles editor as of version 10, taken by the uploader on
    # 2026-11-26. The first is cropped to the bar and the first two rows, the
    # second to the width of the table.
    ("listfiles-editor-ticks.png",
     "ListFiles editor user script on Wikimedia Commons, tick boxes and category bar.png",
     "Screenshot of [[Special:ListFiles]] on Wikimedia Commons with the "
     "ListFiles editor user script. Each row gets a tick box and a pencil that "
     "opens the form of that file under the row, and the bar above the table "
     "adds one category to every ticked file or removes it from them. The "
     "thumbnails are the uploader's own files."),

    ("listfiles-editor-form.png",
     "ListFiles editor user script on Wikimedia Commons, form under a row.png",
     "Screenshot of the ListFiles editor user script on Wikimedia Commons, "
     "with the form of one file open under its row of [[Special:ListFiles]]. "
     "The form, read from the file page, holds the name with the reason for a "
     "rename and the redirect box (shown only to accounts that may move "
     "files), one description per language with a button that adds another, "
     "and the categories. Nothing is written until Save is pressed. The "
     "thumbnail is the uploader's own file."),

    # The shots of 29 November 2026, for the five documentation pages that
    # had none: three scripts of this repository, and the photobook and the
    # social layer, whose pages were written that day.
    ("subcat-overlap-marks.png",
     "Subcategory overlap user script on Wikimedia Commons, marks on a category page.png",
     "Screenshot of the subcategory overlap user script on "
     "[[:Category:Stained-glass windows in Quebec City]] on Wikimedia Commons. "
     "The line above the files says how many of the files on the page are also "
     "in one of the categories below it, and how many of those nothing "
     "explains. Each marked thumbnail names the subcategory it is also in. A "
     "grey border means something explains the file, here that this category "
     "was added after the file was already filed below, and an amber border "
     "means nothing explains it yet. The other files of the category, and the "
     "buttons of another script, are left out of the screenshot. The "
     "thumbnails are the uploader's own files."),

    ("sdc-coords-panel.png",
     "SDC coordinates user script on Wikimedia Commons, panel on a file page.png",
     "Screenshot of the SDC coordinates user script on Wikimedia Commons, on "
     "[[:File:Mallorca (22127982379).jpg]]. Under Camera location, the panel "
     "shows the coordinates written in the wikitext next to the ones in "
     "structured data, the distance between them, and which of the two the "
     "camera EXIF agrees with, with buttons to copy the wikitext to structured "
     "data or to delete the structured data statement. Nothing is written "
     "without a click. The photograph of that file is not in the screenshot."),

    ("justreplace-dialog.png",
     "JustReplace user script on Wikimedia Commons, Global replace dialog.png",
     "Screenshot of the JustReplace user script on Wikimedia Commons. Global "
     "replace, in the More menu of a file page, opens this dialog, which "
     "belongs to the AjaxQuickDelete gadget. It asks for the file that should "
     "take the place of this one wherever it is used, and for a reason, which "
     "is logged publicly, with boxes to skip the check of the new file, to "
     "leave user, project and talk pages alone, and to replace the usage at "
     "once with your own account. Opened on the uploader's own file "
     "[[:File:Cathedral of the Holy Trinity, Quebec city, Canada 009.jpg]], "
     "and cancelled without replacing anything."),

    ("photobook-overview.png",
     "Photobook user script on Wikimedia Commons, workbench overview.png",
     "Screenshot of the photobook user script on Wikimedia Commons, with a "
     "book of 12 openings and 22 photographs made from "
     "[[:Category:Autumn by Wilfredor]]. The Overview shows every opening at "
     "once. On the left are the openings and the reserve of photographs kept "
     "back, on the right what the book is and what the engine measured, and "
     "at the top the buttons to make another reading of the same photographs, "
     "to print, to save the book as a PDF or a web page, and to keep the "
     "project on Commons or in a file. The photographs are the uploader's "
     "own files."),

    ("social-albums.png",
     "Social layer user script on Wikimedia Commons, category as albums.png",
     "Screenshot of the social layer user script on Wikimedia Commons, on "
     "[[:Category:Files of Wilfredor by Subject]]. The script draws its own "
     "bar at the top, with the search box, Notifications, Feed and the switch "
     "back to the usual look, puts an icon on each link of the menu on the "
     "left, and shows the subcategories of a category as albums, each with "
     "how many photos and albums it holds. The categories are the uploader's "
     "own."),

    # The shots of 5 December 2026 for the licence review script, in the
    # legacy Vector skin. The cards are of sound files, whose thumbnail is
    # MediaWiki's own icon, so no file still under review is shown.
    ("licence-review-panel.png",
     "Licence review user script on Wikimedia Commons, panel on a review queue.png",
     "Screenshot of the licence review user script on "
     "[[:Category:YouTube review needed]] on Wikimedia Commons. Review "
     "licences, by the title, opened the panel at the top of the category, "
     "whose first line counts the files read: those that can be signed there, "
     "those for the editor, those waiting for a bot and those already "
     "reviewed. The card of the first file, a sound, gives its uploader, the "
     "licence on the page, the links to the source and to its archived "
     "copies, and in brown what to check first. Its archived copy has been "
     "opened, so the link has a tick and Sign review is ready. Under the "
     "buttons is the wikitext the signature writes, the archived copy that "
     "only ArrangedLicenseReview gave, which goes to the source field, and "
     "what the edit takes off. Nothing was signed. The thumbnail is "
     "MediaWiki's icon for a sound file, and the buttons of other scripts are "
     "left out of the screenshot."),

    ("licence-review-file-page.png",
     "Licence review user script on Wikimedia Commons, card on a file page.png",
     "Screenshot of the licence review user script on "
     "[[:File:Geiger counter sound KCl.oga]] on Wikimedia Commons. While a "
     "review waits on a file page, the script shows the card of the file at "
     "the top of the page, above the file. This one is a YouTube review: the "
     "card links to the video and to the copy of it that the Wayback Machine "
     "kept nearest the day of the upload, and shows the template the "
     "signature writes, with the id of the video read from the page. Sign "
     "review stays grey until one of the links is opened. The thumbnail is "
     "MediaWiki's icon for a sound file, and the links of another script are "
     "left out of the screenshot."),

    ("licence-review-inaturalist.png",
     "Licence review user script on Wikimedia Commons, iNaturalist sound with lookups.png",
     "Screenshot of the licence review user script on "
     "[[:Category:INaturalist images needing human review]] on Wikimedia "
     "Commons, with Look up the sources turned on and, beside it, the fields "
     "for a YouTube and a Flickr API key, both empty. The card is a sound "
     "from iNaturalist that INaturalistReviewBot could not decide on: it "
     "gives the bot's reason and says that on iNaturalist a sound has a "
     "licence of its own. The lookups asked iNaturalist, which gave the "
     "licence of the sound and the login of the observer, and these fill in "
     "the fields of the review, and they asked the Wayback Machine, which "
     "has no copy of the observation, so the card offers a link to save one. "
     "Nothing was signed. The thumbnail is MediaWiki's icon for a sound "
     "file."),
]

CATS = "[[Category:Commons screenshots]]\n[[Category:User scripts by Wilfredor]]"

# Shots taken after the first batch carry their own date, so that the file page
# says when the interface looked like that rather than when the batch started.
DATE_OF = {
    "Promotion filer user script on Wikimedia Commons, Quality Images run.png":
        "2026-09-27",
    "Promotion filer user script on Wikimedia Commons, badge and both lists.png":
        "2026-11-14",
    "Licence conflicts user script on Wikimedia Commons, note under the licence.png":
        "2026-11-15",
    "ListFiles editor user script on Wikimedia Commons, tick boxes and category bar.png":
        "2026-11-26",
    "ListFiles editor user script on Wikimedia Commons, form under a row.png":
        "2026-11-26",
    "Batch upload user script on Wikimedia Commons, settings in four cards.png":
        "2026-11-29",
    "Subcategory overlap user script on Wikimedia Commons, marks on a category page.png":
        "2026-11-29",
    "SDC coordinates user script on Wikimedia Commons, panel on a file page.png":
        "2026-11-29",
    "JustReplace user script on Wikimedia Commons, Global replace dialog.png":
        "2026-11-29",
    "Photobook user script on Wikimedia Commons, workbench overview.png":
        "2026-11-29",
    "Social layer user script on Wikimedia Commons, category as albums.png":
        "2026-11-29",
    "Licence review user script on Wikimedia Commons, panel on a review queue.png":
        "2026-12-05",
    "Licence review user script on Wikimedia Commons, card on a file page.png":
        "2026-12-05",
    "Licence review user script on Wikimedia Commons, iNaturalist sound with lookups.png":
        "2026-12-05",
}
for _title in ("first screen", "list with the menu of a file", "form of one file",
               "form with More fields open", "copy panel", "settings in one column"):
    DATE_OF["Batch upload user script on Wikimedia Commons, %s.png" % _title] = "2026-11-29"
for _local, _title, _desc in FILES:
    if _local.endswith(".png") and _local.startswith(("fpc-voter-", "batch-uploader-")):
        # The shots of 6 November, unless a later one is dated above.
        DATE_OF.setdefault(_title, "2026-11-06")

# A screenshot that shows somebody else's photograph is a derivative of it: it
# names the photograph and its author and carries the photograph's licence
# next to the screenshot one. File on Commons, author, licence template, name.
CITERNE = ("Citerne souterraine d'Henchir Rougga.jpg", "Skander zarrad",
           "cc-by-sa-4.0", "CC BY-SA 4.0")
PHOTO_IN = {
    "FPC voter user script on Wikimedia Commons, nomination with technical panel.png": CITERNE,
    "FPC voter user script on Wikimedia Commons, deep inspection.png": CITERNE,
    "FPC voter user script on Wikimedia Commons, deep inspection, exposure.png": CITERNE,
    "FPC voter user script on Wikimedia Commons, hover zoom at 100 percent.png": CITERNE,
    "FPC voter user script on Wikimedia Commons, readiness checks.png": CITERNE,
}

# The same for an icon that is somebody else's work. The Quality Image seal is
# in the public domain; the Featured Picture star is LGPL with named authors,
# read off its file page on 2026-11-14, so a shot that shows it credits them and
# carries the LGPL next to the screenshot licence.
STAR = ("The badge shows [[:File:Quality images logo.svg]] by LadyofHats, in the "
        "public domain, and [[:File:Cscr-featured.svg]] by Wikimedia users "
        "ClockworkSoul, CyberSkull, Optimager, White Cat, Erina, AzaToth and "
        "Pbroks13, licensed under the LGPL.")
ICONS_IN = {
    "Promotion filer user script on Wikimedia Commons, badge and both lists.png":
        (STAR, "{{LGPL}}"),
}


def page_text(description, title=None):
    photo = PHOTO_IN.get(title)
    source, licence = "{{own}}", "{{Wikimedia-screenshot}}\n"
    if photo:
        fname, author, tpl, name = photo
        description += (" The photograph shown is [[:File:%s]] by [[User:%s|%s]], "
                        "licensed under %s." % (fname, author, author, name))
        source = "{{own}}, showing [[:File:%s]]" % fname
        licence += "{{%s|1=Wilfredor (screenshot), %s (photograph)}}\n" % (tpl, author)
    icons = ICONS_IN.get(title)
    if icons:
        description += " " + icons[0]
        licence += icons[1] + "\n"
    return (
        "=={{int:filedesc}}==\n"
        "{{Information\n"
        "|description={{en|1=" + description + "}}\n"
        "|date=" + DATE_OF.get(title, DATE) + "\n"
        "|source=" + source + "\n"
        "|author=[[User:Wilfredor|Wilfredor]]\n"
        "}}\n\n"
        "=={{int:license-header}}==\n"
        + licence + "\n"
        + CATS + "\n"
    )


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "--check"
    if mode not in ("--check", "--post"):
        print(__doc__)
        return 2
    u, pw = load_creds()
    c = Commons(u, pw)
    who = c.login()
    print("logged in as", who["name"])

    titles = ["File:" + t for _, t, _ in FILES]
    data = c._get(action="query", formatversion=2, titles="|".join(titles))
    taken = {p["title"] for p in data["query"]["pages"] if "missing" not in p}
    for local, title, desc in FILES:
        path = os.path.join(SHOTS, local)
        size = os.path.getsize(path)
        state = "TAKEN" if "File:" + title in taken else "free"
        print(f"  {state:5}  {size/1024:6.0f} KB  {title}")
        if not os.path.exists(path):
            raise SystemExit("missing " + path)

    if mode == "--check":
        print("\ncheck only, nothing uploaded")
        return 0

    for local, title, desc in FILES:
        if "File:" + title in taken:
            print("skip, name taken:", title)
            continue
        res = c.upload(
            os.path.join(SHOTS, local), title, page_text(desc, title),
            "Documentation screenshot of a user script",
        )
        up = res.get("upload", {})
        if up.get("result") == "Success":
            print("uploaded:", title)
        else:
            print("PROBLEM:", title, json.dumps(res)[:400])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
