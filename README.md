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
| `fpc-archiver` | Close and archive featured picture candidacies, which is eleven edits across seven pages done by hand otherwise. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/fpc-archiver) |
| `commons-nominator` | Nominate a file for featured picture, quality image or valued image from its own file page. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/commons-nominator) |
| `fpc-voter` | Read a candidacy properly before voting on it, with the camera and quality facts on screen. | [doc](https://commons.wikimedia.org/wiki/User:Wilfredor/fpc-voter) |
| `exif-surgery` | Rewrite the EXIF of a JPEG in the browser before it is uploaded. | used by the batch uploader |

## Installing

Add the line to your [common.js](https://commons.wikimedia.org/wiki/Special:MyPage/common.js)
and reload with Ctrl Shift R.

```javascript
importScript( 'User:Wilfredor/commons-batch-uploader.js' );
```

## Tests

No dependencies and no build step. Node 18 or newer.

```sh
npm test
```

Every suite is plain `node:assert`. Some of them read the source of the script
they cover and assert on its shape, which is how the invariants that only show
up at runtime are held in place. Each one carries the story of the bug it was
written for, so a test that starts failing tells you what it was protecting.

## Deploying

The scripts are deployed to Commons from `tools/`. A `.js` page on Commons **is
parsed for wikitext**, so template braces, category links, file links, gallery
tags and signature tildes are escaped on the way up. An unclosed `<nowiki>` does
not prevent it. Read `tools/upload_fpc_scripts.py` before changing that path.

## Licence

MIT. See `LICENSE`.
