# Commons user scripts

User scripts for uploading and curating files on [Wikimedia Commons](https://commons.wikimedia.org).
They run in the editor's own browser, under the editor's own account, and talk
to nothing except the Wikimedia action API.

The copies that Commons actually loads live on wiki under
[User:Wilfredor](https://commons.wikimedia.org/wiki/Special:PrefixIndex?prefix=Wilfredor/&namespace=2),
because that is where MediaWiki reads a user script from. This repository is the
source of truth, the place where the tests run, and the place where somebody
else can pick the work up.

| Script | What it does | Documentation |
| --- | --- | --- |
| `commons-batch-uploader` | Describe a batch of files first and upload it in the background. A queue in IndexedDB survives a reload, sends the bytes ahead of time and publishes each file once its own description is ready. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-batch-uploader) |
| `commons-listfiles-editor` | Rename, describe and categorise files from `Special:ListFiles` instead of opening every file page. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-listfiles-editor) |
| `commons-subcat-overlap` | On a category page, which files sitting directly in it are also in a category below it, grouped by the relationship that produced them. Reads only. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-subcat-overlap) |
| `fpc-archiver` | Close and archive featured picture candidacies, which is eleven edits across seven pages done by hand otherwise. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/fpc-archiver) |
| `commons-nominator` | Nominate a file for featured picture, quality image or valued image from its own file page. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-nominator) |
| `fpc-voter` | Read a candidacy properly before voting on it, with the camera and quality facts on screen. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/fpc-voter) |
| `commons-social` | The community side of Commons rendered the way people read a social feed: a profile header on a user page, thanks as a Like button, talk sections as comment threads, DiscussionTools subscription as Follow, and a feed of the people you follow. A Commons / Social pair of tabs above the page title switches between the two renderings. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-social) |
| `exif-surgery` | Rewrite the EXIF of a JPEG in the browser before it is uploaded. | used by the batch uploader |

## Installing

Add the line for the script you want to your
[common.js](https://commons.wikimedia.org/wiki/Special:MyPage/common.js) and
reload with Ctrl Shift R.

```javascript
importScript( 'User:Wilfredor/commons-batch-uploader.js' );
importScript( 'User:Wilfredor/commons-listfiles-editor.js' );
importScript( 'User:Wilfredor/commons-nominator.js' );
importScript( 'User:Wilfredor/commons-social.js' );
importScript( 'User:Wilfredor/commons-subcat-overlap.js' );
importScript( 'User:Wilfredor/fpc-archiver.js' );
importScript( 'User:Wilfredor/fpc-voter.js' );
```

`exif-surgery` is not installed on its own. The batch uploader loads it when a
JPEG needs its EXIF rewritten before publication.

Nothing here needs a gadget definition, an account right or an administrator.
A user script is read from your own `common.js`, so installing one is an edit to
a page only you can edit, and uninstalling one is removing that line.

## How the repository is laid out

```
src/     the scripts, one file each, no build step and no bundler
test/    one suite per script, plus the fixtures and the oracle they read
tools/   the Python that puts the scripts and their documentation on Commons
```

A script is a single file on purpose. MediaWiki loads a user script by fetching
one page, so anything that would need assembling before it can run would also
need a build artefact committed next to its source, and the copy on the wiki
would stop being readable by the person who has to maintain it next.

## Tests

No dependencies and no build step. Node 18 or newer.

```sh
npm test
```

433 assertion groups across seven suites. Every one is plain `node:assert`.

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

A `.js` page on Commons **is parsed for wikitext**. Template braces, category
links, file links, gallery tags and signature tildes therefore have to be
escaped on the way up, or a script that builds category wikitext in a string
literal ends up filing itself into that category. An unclosed `<nowiki>` does
not prevent it. Read `tools/upload_fpc_scripts.py` before changing that path.

## Reporting a bug

[Open an issue](https://gitlab.wikimedia.org/wilfredor2/commons-scripts/-/issues).
What helps most is the browser console: these scripts run against a live wiki,
and a stack trace with the line number usually names the mistake outright.

Talk pages work too. Every script has one next to its documentation on Commons.

## Licence

MIT. See `LICENSE`.
