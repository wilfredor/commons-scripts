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
]

CATS = "[[Category:Commons screenshots]]\n[[Category:User scripts by Wilfredor]]"

# Shots taken after the first batch carry their own date, so that the file page
# says when the interface looked like that rather than when the batch started.
DATE_OF = {
    "Promotion filer user script on Wikimedia Commons, Quality Images run.png":
        "2026-09-27",
}


def page_text(description, title=None):
    return (
        "=={{int:filedesc}}==\n"
        "{{Information\n"
        "|description={{en|1=" + description + "}}\n"
        "|date=" + DATE_OF.get(title, DATE) + "\n"
        "|source={{own}}\n"
        "|author=[[User:Wilfredor|Wilfredor]]\n"
        "}}\n\n"
        "=={{int:license-header}}==\n"
        "{{Wikimedia-screenshot}}\n\n"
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
