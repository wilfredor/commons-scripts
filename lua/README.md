# Module:FPC checks

A Lua module for [Featured picture candidates](https://commons.wikimedia.org/wiki/Commons:Featured_picture_candidates)
that says, under a nomination, what the
[rules](https://commons.wikimedia.org/wiki/Commons:Featured_picture_candidates/rules)
say does not count. It reads pages and writes nothing, and it changes nothing in
how nominations are made, voted, counted or closed. The page that explains it
to FPC participants is `docs/fpc-checks.wiki`.

| File | Page on Commons |
| --- | --- |
| `fpc-checks.lua` | `Module:FPC checks` |
| `fpc-checks-index.lua` | `Module:FPC checks/index` |
| `fpc-checks-testcases.lua` | `Module:FPC checks/testcases` |
| `../docs/fpc-checks.wiki` | `Module:FPC checks/doc` |
| `../docs/fpc-checks-report.wiki` | `User:Wilfredor/FPC checks` |
| `abusefilter-fpc-vote.txt` | a proposed edit filter, for an edit filter manager |
| `abusefilter-fpc-vote-warning.wiki` | `MediaWiki:Abusefilter-warning-fpc-vote`, its warning |

The module, its index, its tests, its documentation and the report page went
up on 10 December 2026. The module still shows nothing under the nominations:
that needs `Template:FPVotingPeriodFlag` to call it, and the template is in
every nomination since 2009, so the line was proposed on
`Commons talk:Featured picture candidates` the same day and waits for an answer
there. The edit filter is a draft for an edit filter manager, if the FPC
regulars want it.

## What it checks, and what it cannot

It checks the third active nomination of a nominator (general rule 11, and the
two delisting nominations of the delisting rules), more than one vote of the
same person in a nomination or an alternative, votes after the end of the
voting period (rule 1), votes from IP addresses and temporary accounts, unsigned
votes, and an FPX on a nomination with supports from others (rule 9).

It cannot check the 10 days and 100 edits of rule 4. Scribunto gives a module
no access to the registration date or the contributions of an account. An edit
filter sees both for the account that is saving, which is what
`abusefilter-fpc-vote.txt` uses. It sees the total of edits only, not the edits
outside user and talk pages, so it warns the accounts that are certainly under
the rule and says nothing about the others.

## How it reads votes

As FPCBot does, so that the two never part over what is a vote. The vote
templates are copied from the lists in FPCBot's `fpc.py`, and `_filter` leaves
out what `filter_content()` leaves out. Every vote template counts, wherever it
is on the page, as FPCBot counts it: a support inside a comment is a vote. Then
the box names what FPCBot's count holds and the rules do not: a person's
second vote, a late vote, a vote with no signature on its line, a vote from an
IP. So the count of valid votes is FPCBot's count less what the box says, and
nothing is set aside without a line in the box.

## Why a nomination page reads only itself

`Module:FPC checks/index` reads the candidate list and every nomination on it,
once per page view, and `mw.loadData` shares the result between the boxes of a
page. On the FPC page, its translations and the candidate list that costs
nothing new, since those pages transclude every nomination already. On a
nomination's own page it would: every page that reads another one with
`getContent()` is parsed again when that page changes, so a vote anywhere would
have every nomination parsed again. The box on a nomination's own page reads
only that page, and rule 11 shows on the FPC page.

`os.time()` makes Scribunto cache a page for 30 minutes at most. The FPC pages
are cached that long already, because `{{FPVotingPeriodFlag}}` uses
`{{#time:U}}`.

A mistake in the module must not put a script error under every nomination of
the FPC page. `p.flag` runs inside `pcall` and shows nothing when it fails, and
the index module catches its own errors and returns them, because `mw.loadData`
does not keep an error and would build the index again for every box. The
report page shows the mistake instead.

## Testing

There is no Lua on this machine and no need for one. Commons previews a module
before it is saved: the parse API with `templatesandboxtitle=Module:FPC checks`
and `templatesandboxtext=<the file>` runs the module from the text given, on the
live pages, and saves nothing. Run the tests that way, with the test file
appended to the module and `package.loaded['Module:FPC checks']` set, then
`{{#invoke:FPC checks|selftest}}`. Once the pages exist,
`{{#invoke:FPC checks/testcases|run}}` does the same.

Then run the report on the logs, `{{#invoke:FPC checks|report|list=Commons:Featured picture candidates/Log/November 2026-1}}`,
and compare its count of valid votes with the `{{FPC-results-reviewed}}` of each
nomination. On 10 December 2026, over the logs of September to November 2026,
the two agreed on 740 of the 748 closed nominations of one picture. Of the other
8, one was a withdrawn nomination counted by hand and 7 were the ones the
module points out: 5 people with two supports nobody struck, a support three
hours after the end of the voting period, and a support with no signature on
its line. A change that moves those numbers needs a reason.
