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
  OpenStreetMap, which the user may click or ignore, and that is the only thing
  in here that points off Wikimedia at all. Nothing is requested from either.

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

## Reporting a bug instead

That is a contribution too, and often a better one. Open an issue with the
browser console output. These run against a live wiki, so a stack trace with a
line number usually names the mistake outright.
