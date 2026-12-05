# Contributing

These are user scripts for Wikimedia Commons. They run in a volunteer's browser,
under that volunteer's account, against a live wiki with real files on it. That
setting decides most of what follows.

## Before you change anything

Run the tests. `npm test`, Node 18 or newer, no dependencies to install.

Read the test suite for the script you are about to touch. Each assertion is
named after the bug it was written for, so the suite doubles as the list of
mistakes already made once. A good number of them read the source and assert on
its shape rather than calling a function, which is how invariants that only
appear at runtime in a browser are held in place.

## What a change should look like

**One script, one file.** No build step, no bundler, no transpiler. MediaWiki
fetches a user script as a single page, so a build artefact would have to be
committed beside its source and the copy on the wiki would stop matching what a
maintainer can read.

**`var`, and the syntax of the code around it.** The scripts were written as
ES5, and a change should read like the lines next to it. That was for old
browsers, which no longer matter. MediaWiki runs no JavaScript at all in a
browser without async generators, `Object.fromEntries` or the regular
expression `s` flag (its start-up check, `isCompatible()`, as Commons served it
in November 2026), and gadgets on Commons use `async` and `await`. So `await`
is welcome where it makes a run of requests read in the order they happen, as
in `categoriseAll` in the ListFiles editor. There is still no transpiler in the
path, so nothing newer than ResourceLoader accepts in a gadget.

**Comments say why, not what.** The line above a regular expression should
explain the file on Commons that made it necessary. `// increment i` earns
nothing; `// A Nikon body reports 1/8s as 8/1, so the rational is inverted here`
saves the next person an afternoon.

**A test with the fix.** If it was worth fixing it was worth catching, and the
suite is the only thing standing between a change and a live wiki.

## What the scripts must never do

- **Edit without the user asking.** Every write is a click. Nothing publishes,
  nominates, closes or archives on a timer or as a side effect of opening a page.
- **Use a bot flag.** These run as the person, not as a bot, and the edits should
  appear in watchlists where a human's edits appear.
- **Overwrite somebody else's work silently.** An existing filename, a page that
  changed since it was read, a duplicate upload: all of these stop and ask.
- **Send a request anywhere except a Wikimedia API.** No analytics, no third
  party endpoints, no CDN. Coordinates are rendered as a link to Google Maps or
  OpenStreetMap, which the user may click or ignore. Nothing is requested from
  either. The one exception is the lookups of `commons-licence-review`, which
  are off until a licence reviewer turns them on: they ask iNaturalist, the
  Internet Archive, YouTube and Flickr about the source a card shows, from one
  function, `lookup`, that knows those hosts, with no cookie and no referrer,
  and with keys kept in the reviewer's browser. Its test holds that in place.

## Deploying to Commons

Only the maintainer can deploy, because the destination is a page in a user
namespace. If your change is merged it goes up with the next deployment.

If you are the maintainer: a `.js` page on Commons is parsed for wikitext. A
script that builds category wikitext in a string literal files itself into that
category, and signature tildes are expanded when the page is saved. A script
whose first line ends in `<nowiki>` and whose last line is `// </nowiki>`, with
no closing nowiki tag anywhere in between, is protected by that and goes up as
it is written. Every other one has its template braces, category links, file
links, gallery tags and tildes escaped on the way up by
`tools/upload_fpc_scripts.py`, because a nowiki left open protects nothing.
Read that file before changing how it escapes.

## Documentation pages

Every script has a page on Commons, `User:Wilfredor/<name>`, written from
`docs/<name>.wiki`, and a translation of it in Spanish, French and Portuguese,
`User:Wilfredor/<name>/<lang>`, written from `docs/<lang>/<name>.wiki` by
`tools/deploy_script_docs.py`. All of them have the same parts in the same
order, so that somebody who has read one knows where to look in the next.

1. `{{Languages|User:Wilfredor/<name>}}` on the first line.
2. `{{Infobox user script}}` with the name, a description that starts with a
   verb, the author, the status, the date of the first release, the browsers
   and the skins it was tried in, `mainsource`, `source` and, when there is
   one, a screenshot with its caption and its alternative text. There is no
   `updated`, because with `mainsource` the infobox reads the date of the last
   save of the script by itself. A skin goes in only once the script has been
   tried in it.
3. A lead with no heading, saying what the script does and where, and whether
   it writes anything.
4. **Installation**, with the `importScript` line, how to remove it, what the
   script needs (an account, a right, the desktop site and the skins it was
   tried in), and the line it writes in the browser console when it starts,
   when it writes one.
5. **Usage**, opening with **Quick start**, a few numbered steps through the
   main task, then one subsection for each place the script shows up in, or
   for each task.
6. Sections of the script's own, such as **Checks**.
7. **Edits**, for a script that writes, saying what it writes and where.
8. **Settings**, where there are any, and where they are kept.
9. **Privacy**, saying which sites the script asks besides Wikimedia's, if
   any, what it keeps in the browser and under which names, and which of the
   pages it writes anybody can read.
10. **Limitations**, for what it does not do or leaves alone, and where it stops.
11. **Reporting problems**, opening with a few common problems and their
    answers, as a definition list whose terms are what the person sees, then
    saying where to report and what to include, where the code is written and
    how to put a change forward, and that a translation is welcome.
12. **See also**, with the changelog, the companion scripts and the Commons
    pages the script follows.
13. The category, on the English page only, so that each script is listed once.

A part with nothing in it is left out, and the others keep their order.

Write for the person using the script, who wants to know where the buttons are,
what a click does, what is written and what is left alone. Measurements, API
names and the story behind a decision belong in the comments of the code.
Headings name what follows, such as "Settings" or "On a category page", and are
never a question. Labels are in bold and spelled exactly as the script shows
them, and keys go in `{{key press}}`.

A translation starts with the language bar and with a comment naming the
revision of the English page it was made from, which the deploy tool fills in.
It has no category, its links to the other documentation pages go to the same
language, and the labels of the scripts stay in English, with a translation in
brackets the first time. When the English page changes, compare it from that
revision and carry the change over.

`tools/deploy_script_docs.py --update --dry` shows every page that differs
from Commons. Read all the diffs before writing, not only your own.

## Reporting a bug instead

That is a contribution too, and often a better one. Open an issue with the
browser console output. These run against a live wiki, so a stack trace with a
line number usually names the mistake outright.
