# Commons user scripts

User scripts for uploading and curating files on [Wikimedia Commons](https://commons.wikimedia.org).
They run in the editor's own browser, under the editor's own account, and talk
to nothing except the Wikimedia action API.

Commons loads the scripts from
[User:Wilfredor](https://commons.wikimedia.org/wiki/Special:PrefixIndex?prefix=Wilfredor/&namespace=2).
The source and tests live on [Wikimedia GitLab](https://gitlab.wikimedia.org/wilfredor2/commons-scripts)
with a [GitHub mirror](https://github.com/wilfredor/commons-scripts).
The batch uploader's [raw and video converter](https://gitlab.wikimedia.org/wilfredor/raw2commons)
has its own [GitHub mirror](https://github.com/wilfredor/raw2commons).

| Script | What it does | Documentation |
| --- | --- | --- |
| `commons-batch-uploader` | Describe a batch of files first and upload it in the background. A queue in IndexedDB survives a reload, sends the bytes ahead of time and publishes the described files one at a time, in the order they are listed. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-batch-uploader) |
| `commons-listfiles-editor` | Rename, describe and categorise files from `Special:ListFiles` instead of opening every file page. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-listfiles-editor) |
| `commons-licence-conflicts` | On a file page, a short note under the licence when something on the page disagrees with it: a copyright line in the file itself, a picture agency in the credit, or a licence in the structured data that the page does not give, with what to check and QuickDelete's action when the answer is no. On a category page, on request, the same check for every file of the category and, one or two levels down, of its subcategories, listed with their actions. Writes nothing itself. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-licence-conflicts) |
| `commons-licence-review` | For licence reviewers: the files of a review queue on cards, each with its source links, a Wayback link for the day of the upload, the licence the page gives and what should stop the review, and the review signed in one click once the source has been opened. Signs `{{LicenseReview}}`, the reviews of Finna, the European Parliament, the European Commission's Audiovisual Centre and Indafotó, `{{YouTubeReview}}`, the iNaturalist reviews its bot could not decide and the pages only `{{ArrangedLicenseReview}}` or a typed queue category asks a review for, keeps the archived copy that `{{ArrangedLicenseReview}}` alone gives in the source field, and stops at the Flickr users and YouTube channels the lists of Commons warn about. Optional lookups, off until turned on, ask iNaturalist, the Wayback Machine, YouTube and Flickr about each source. Failing a review stays with the LicenseReview gadget in the editor. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-licence-review) |
| `commons-subcat-overlap` | On a category page, which files sitting directly in it are also in a category below it, grouped by the relationship that produced them. Reads only. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-subcat-overlap) |
| `fpc-archiver` | Close and archive featured picture candidacies, which is eleven edits across seven pages done by hand otherwise. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/fpc-archiver) |
| `commons-nominator` | Nominate a file for featured picture, quality image or valued image from its own file page. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-nominator) |
| `fpc-voter` | Read a candidacy properly before voting on it, with the camera and quality facts on screen. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/fpc-voter) |
| `commons-social` | The community side of Commons drawn the way people read a feed: discussions as posts with comments under them, thanks as likes, subscription as Follow, Echo as an inbox, the watchlist and the people you follow as one panel, and a profile with a cover and a photo grid. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-social) |
| `exif-surgery` | Rewrite the EXIF of a JPEG in the browser before it is uploaded. | used by the batch uploader |

## Installing

Add the line for the script you want to your
[common.js](https://commons.wikimedia.org/wiki/Special:MyPage/common.js) and
reload with Ctrl Shift R.

```javascript
importScript( 'User:Wilfredor/commons-batch-uploader.js' );
importScript( 'User:Wilfredor/commons-licence-conflicts.js' );
importScript( 'User:Wilfredor/commons-licence-review.js' );
importScript( 'User:Wilfredor/commons-listfiles-editor.js' );
importScript( 'User:Wilfredor/commons-nominator.js' );
importScript( 'User:Wilfredor/commons-social.js' );
importScript( 'User:Wilfredor/commons-subcat-overlap.js' );
importScript( 'User:Wilfredor/fpc-archiver.js' );
importScript( 'User:Wilfredor/fpc-voter.js' );
```

`exif-surgery` is not installed on its own. The batch uploader loads it when a
JPEG needs its EXIF rewritten before publication.

Nothing here needs a gadget definition or an administrator, and only signing
with `commons-licence-review` needs an account right, that of licence reviewer.
A user script is read from your own `common.js`, so installing one is an edit to
a page only you can edit, and uninstalling one is removing that line.

## Robocito

`bots/robocito/` holds [Robocito](https://commons.wikimedia.org/wiki/User:Robocito),
the bot account that adds the temperature, the elevation and the location to my
own photos. It is not a user script: it runs on my computer, from a plan that I
read before anything is saved. Its README explains a run step by step, and the
request for its bot flag is
[Commons:Bots/Requests/Robocito (2)](https://commons.wikimedia.org/wiki/Commons:Bots/Requests/Robocito_(2)).

## Module:FPC checks

`lua/` holds a Lua module for Featured picture candidates. It reads every
nomination the way FPCBot reads it and says, under a nomination, what the rules
say does not count: a second vote of the same person, a vote after the end of
the voting period, a vote with no signature, a vote from an IP, an FPX with
supports, a third active nomination of the same nominator, the same picture in
two open nominations, and once the vote is over, a result that those votes
change. It writes nothing
and changes nothing in how nominations run. It is on Commons as
[Module:FPC checks](https://commons.wikimedia.org/wiki/Module:FPC_checks), with a
[report](https://commons.wikimedia.org/wiki/User:Wilfredor/FPC_checks) of the
open nominations. The box under each nomination needs one line in
`Template:FPVotingPeriodFlag`, proposed on the FPC talk page.
`lua/README.md` explains how it is built and tested.

## How the repository is laid out

```
src/     the scripts, one file each, no build step and no bundler
test/    one suite per script, plus the fixtures and the oracle they read
tools/   the Python that puts the scripts and their documentation on Commons,
         and video_to_webm.py, which runs on your own computer
bots/    robocito/, the code of the bot account User:Robocito
lua/     Module:FPC checks, its index and its tests, and a draft edit filter
toolinfo.json   the record of every script for Toolhub
```

`toolinfo.json` describes the scripts for [Toolhub](https://toolhub.wikimedia.org),
the catalogue of Wikimedia tools, which reads it from this repository once its
address is registered there. Change it when a script is added, renamed or
retired.

`tools/video_to_webm.py` converts the videos Commons refuses, such as a phone's
.mov, into WebM, with the settings video2commons uses. The batch uploader can
then upload them, and it reads their date and place. A user script cannot hand
a file to video2commons, so the conversion is done locally: video2commons sends
no CORS headers, and its session is a cookie of toolforge.org. It needs Python 3
and ffmpeg, and it writes each WebM next to its original. Start with
`python3 tools/video_to_webm.py --dry <folder>`.

A script is a single file on purpose. MediaWiki loads a user script by fetching
one page, so anything that would need assembling before it can run would also
need a build artefact committed next to its source, and the copy on the wiki
would stop being readable by the person who has to maintain it next.

## Tests

No dependencies and no build step. Node 18 or newer.

```sh
npm test
```

461 assertion groups across eight suites. Every one is plain `node:assert`.

Some of them read the source of the script they cover and assert on its shape.
That is deliberate: an invariant that only shows up at runtime, in a browser,
against a live API, has no other place to be held. When
`mw.widgets.CalendarWidget` turned out to be the one widget in the batch
uploader that answers to `setDate` rather than `setValue`, the test that now
holds it is a regular expression over the source, because nothing else would
have caught it short of clicking through the form.

Each suite carries the story of the bug it was written for, so a test that
starts failing tells you what it was protecting rather than only that something
broke.

One test is skipped rather than failed. The `exif-surgery` round trip compares
this code against a `jpegmeta` oracle, which is committed, using a sample JPEG,
which is not, so the test says so and skips instead of pretending to pass.

`.gitlab-ci.yml` runs the same command on Node 20 for every push and every merge
request. There is nothing else in the pipeline, because there is nothing else to
run.

## Deploying

The scripts are deployed to Commons from `tools/`.

```sh
python3 tools/upload_fpc_scripts.py "<edit summary>" batch listfiles subcat social
python3 tools/deploy_script_docs.py --dry
```

Credentials come from a `.creds` file that is not in this repository. Targets
are `voter`, `nominator`, `archiver`, `batch`, `listfiles` and `subcat`.

The documentation pages and their translations are the files in `docs/`, and
`deploy_script_docs.py` writes them. CONTRIBUTING.md says how they are laid out.

A `.js` page on Commons **is parsed for wikitext**, so a script that builds
category wikitext in a string literal can end up filing itself into that
category. A script that opens a `<nowiki>` on its first line and closes it on its last,
with no closing tag in between, is protected by that and goes up as it is
written. In every other one, template braces, category links, file links,
gallery tags and signature tildes are escaped on the way up, because an
unclosed `<nowiki>` does not prevent any of it. Read
`tools/upload_fpc_scripts.py` before changing that path.

## Reporting a bug

[Open an issue](https://gitlab.wikimedia.org/wilfredor2/commons-scripts/-/issues).
What helps most is the browser console: these scripts run against a live wiki,
and a stack trace with the line number usually names the mistake outright.

[My talk page](https://commons.wikimedia.org/wiki/User_talk:Wilfredor) on
Commons works too, and so does the button inside the batch uploader.

## Licence

MIT. See `LICENSE`.
