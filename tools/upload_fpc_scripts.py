"""Upload fpc-voter.js / fpc-archiver.js to Commons.

CRITICAL: MediaWiki applies pre-save transform to JavaScript pages, which
substitutes any literal "~~~~" in the source with the uploader's signature
at upload time. That bricks the signing logic for every other user who
runs the script: they'd post Wilfredor's stale sig instead of their own.

To prevent this we replace every literal "~~~~" in the JS source with the
24-character Unicode escape "\\u007e\\u007e\\u007e\\u007e" before sending.
The JS engine evaluates the escape to the actual four tildes at runtime,
which MediaWiki's PST then resolves to the *voting* user's signature
server-side, the correct behaviour.

A script that sits whole inside one nowiki it closes on its last line needs
none of the escapes and is published as it is written, see sealed().
"""
import datetime
import os
import re
import os
import sys

from commons import API, Commons

HERE = os.path.dirname(os.path.abspath(__file__))
SRC_DIR = os.path.join(os.path.dirname(HERE), 'src')
# The credentials are NOT in this repository and must never be. They stay in
# the working directory they have always been in.
CREDS = os.path.join(os.path.expanduser('~'), 'commons-helper', '.creds')



def escape_tildes(source: str) -> str:
    """Replace literal ~~~~ (and ~~~/~~~~~ siblings) with Unicode escapes.

    JS sees backslash-u escapes and decodes them to the real tilde character
    at runtime, but MediaWiki's pre-save transform, applied when *this*
    file is uploaded, doesn't see literal tildes in the source and leaves
    them alone. Order matters: handle 5-tilde first so the 4-tilde replace
    doesn't eat part of it.
    """
    TILDE_5 = "\\u007e" * 5
    TILDE_4 = "\\u007e" * 4
    TILDE_3 = "\\u007e" * 3
    source = source.replace("~~~~~", TILDE_5)
    source = source.replace("~~~~", TILDE_4)
    source = source.replace("~~~", TILDE_3)
    return source


def escape_template_braces(source: str) -> str:
    """Replace literal ``{{`` with Unicode-escape form ``\\u007b{``.

    MediaWiki's link/transclusion extractor scans even JavaScript pages for
    ``{{Foo}}`` template invocations and records them in the links table,
    meaning regex patterns / string literals that mention real templates
    (e.g. ``{{Delete}}``, ``{{Information}}``) make the script appear as a
    transcluder of those templates and get the page injected into tracking
    categories (e.g. "Incomplete deletion requests"). Escaping the FIRST
    brace prevents the parser from recognising the pair as a template
    invocation while keeping the JS string semantically unchanged
    (``\\u007b`` evaluates to ``{`` at runtime). Only the opening pair
    needs to be broken; ``}}`` alone is harmless.
    """
    return source.replace("{{", "\\u007b{")


def escape_category_links(source: str) -> str:
    """Replace literal ``[[Category:`` with ``[\\u005bCategory:``.

    Same reasoning as escape_template_braces, for the other construct the link
    extractor recognises: a script that BUILDS category wikitext (the batch
    uploader writes ``[[Category:X]]`` into file descriptions) would otherwise
    file its own source page into those categories. ``\\u005b`` evaluates to
    ``[`` at runtime, so the emitted wikitext is unchanged.

    The tag line that categorises the script page itself is exempt: it is a
    ``// [[Category:...]] <nowiki>`` comment that MUST stay real wikitext.
    """
    out = []
    for line in source.split("\n"):
        if not line.lstrip().startswith("// [[Category:"):
            line = line.replace("[[Category:", "[\\u005bCategory:")
        out.append(line)
    return "\n".join(out)


def escape_file_links(source: str) -> str:
    """Replace literal ``[[File:`` / ``[[Image:`` with the ``[\\u005b`` form.

    Same family of leak as the template and category ones: a script that builds
    ``[[File:X.jpg|thumb]]`` wikitext put its own source page into
    "Category:User pages with broken file links", because the extractor treats
    those strings as real file links whose target (``X.jpg``, ``…`` in a
    comment) does not exist.

    NOTE: an unclosed ``<nowiki>`` does NOT prevent any of this. It was tried on
    2026-08-12 and, after a forced link update, the phantom transclusions and
    the maintenance category were still there. The reason, found on
    2026-11-28, is that MediaWiki keeps an opening tag that never closes as
    plain text. A nowiki that IS closed protects everything inside it, so a
    file wrapped in one is published unescaped, see sealed().

    Every spelling the parser accepts has to be covered, not just ``[[File:``:
    ``[[:File:X.jpg]]`` (colon-prefixed, a link rather than an embed) still
    counts as a red file link and still triggers the maintenance category. The
    namespace name is case-insensitive and ``Image:``/``Media:`` are aliases.
    """
    # A lambda replacement is used on purpose: re.sub processes backslash
    # escapes in a string replacement, and getting that wrong silently emits a
    # DOUBLE backslash, which JavaScript then reads as a literal backslash
    # rather than the escaped character. That exact mistake shipped a broken
    # <gallery> escape on 2026-08-12 and stopped the FPC archiver from finding
    # gallery blocks at all.
    return re.sub(
        r"\[\[(?=\s*:?\s*(?:file|image|media)\s*:)",
        lambda m: "[\\u005b",
        source,
        flags=re.IGNORECASE,
    )


def escape_gallery_tags(source: str) -> str:
    """Replace ``<gallery`` / ``</gallery`` with the ``\\u003c`` form.

    This was the real reason fpc-archiver.js and commons-nominator.js sat in
    "Category:User pages with broken file links" with 145 and 355 phantom file
    links: INSIDE a <gallery> block every LINE is a filename, so a script that
    builds gallery wikitext turns its own following lines, comments and code,
    into red file links such as ``File:// Recompute value position after…``.
    Escaping ``[[File:`` alone does nothing about it.
    """
    return re.sub(r"<(/?gallery)", lambda m: "\\u003c" + m.group(1),
                  source, flags=re.IGNORECASE)


def make_safe(source: str) -> str:
    """All the escapes, in the order they must be applied."""
    source = escape_tildes(source)
    source = escape_template_braces(source)
    source = escape_category_links(source)
    source = escape_file_links(source)
    return escape_gallery_tags(source)


def sealed(source: str) -> bool:
    """Whether the script sits whole inside one nowiki that it closes.

    A nowiki left open protects nothing. MediaWiki keeps an opening tag with
    no closing tag as plain text, which is what was tried on 2026-08-12 and
    why the escapes above exist. A CLOSED one protects everything inside it.
    Asked of Commons with action=parse on 2026-11-28, with the javascript
    content model, nothing between "<nowiki>" at the end of the first line
    and "// </nowiki>" on the last was recorded as a template, a file link, a
    gallery line, a reference or a category, and the pre-save transform
    signed nothing, expanded no subst and filled in no pipe trick. The five
    sealed scripts of this repository gave the same answer, unescaped.

    That holds only while nothing in between closes the nowiki first.
    MediaWiki closes it at the first closing tag it finds, in any case and
    with or without spaces before the bracket, so one written in a string or
    a comment would let everything after it through. Such a file is escaped
    as before.
    """
    lines = source.rstrip("\n").split("\n")
    if len(lines) < 3:
        return False
    if not lines[0].rstrip().endswith("<nowiki>") or lines[-1].strip() != "// </nowiki>":
        return False
    return not re.search(r"</nowiki\s*>", "\n".join(lines[1:-1]), re.IGNORECASE)


def publishable(source: str) -> str:
    """The text that goes on the wiki, the file as it is when it is sealed.

    Pointed out by Nux on 2026-11-28, reviewing the ListFiles editor for a
    gadget. The escapes made the published code hard to read, and for a
    sealed file they protect nothing that the nowiki does not already.
    """
    return source if sealed(source) else make_safe(source)


def stamp_version(source: str, number: int = None) -> str:
    """Write the version and the deploy time into SCRIPT_VERSION, if the script has one.

    A log line that says which build produced it is the difference between
    "it is broken" and "it is broken on the build from Monday". The working
    copy keeps saying 'dev', which is what it is.

    The number is the place this save will take in the page's history, so
    "v199" in a report is the 199th save of the page, which anyone can find
    there, and the changelog has one entry per number.
    """
    when = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    label = ("v%d %s" % (number, when)) if number else when
    return re.sub(r"SCRIPT_VERSION = '[^']*'", "SCRIPT_VERSION = '%s'" % label, source)


# The batch uploader moved to a page of its own in version 223, and its old
# page became the loader every user imports. Its versions go on counting from
# the 222 saves of the old page, so v223 is the first save of the new one.
VERSION_BASE = {"User:Wilfredor/commons-batch-uploader/core.js": 222}


def next_version(c: Commons, wiki_title: str) -> int:
    """The place the next save of this page will take in its history."""
    count = VERSION_BASE.get(wiki_title, 0)
    params = {"action": "query", "prop": "revisions", "titles": wiki_title, "rvprop": "ids",
              "rvlimit": "max", "format": "json", "formatversion": 2}
    while True:
        data = c.s.get(API, params=params, timeout=60).json()
        count += len(data["query"]["pages"][0].get("revisions", []))
        if "continue" not in data:
            return count + 1
        params.update(data["continue"])


def upload(c: Commons, local_path: str, wiki_title: str, summary: str) -> dict:
    with open(os.path.join(SRC_DIR, local_path)) as f:
        source = f.read()
    number = next_version(c, wiki_title) if "SCRIPT_VERSION" in source else None
    if number:
        print("version", number, "of", wiki_title)
    stamped = stamp_version(source, number)
    print(wiki_title, "published as written" if sealed(stamped) else "published escaped")
    return c.edit(wiki_title, publishable(stamped), summary, bot=False)


USAGE = """Deploy the Commons user scripts.

    python3 tools/upload_fpc_scripts.py "<edit summary>" <target> [<target> ...]

Targets: voter, nominator, archiver, sweep, batch, exif, loader, listfiles,
subcat, coords, social, webamp, filer, licence, review, replies

The first argument becomes the EDIT SUMMARY on Commons, so a flag typed there
ends up in the page history. Passing something that looks like a flag stops the
run instead: `--help` was once deployed as the summary of a real edit."""


def main():
    if len(sys.argv) < 2 or sys.argv[1].startswith("-"):
        print(USAGE)
        return
    summary = sys.argv[1]
    targets = sys.argv[2:]
    if not targets:
        print(USAGE)
        print("\nRefusing to deploy every script by default: name the targets.")
        return
    with open(CREDS) as f:
        user, pwd = [l.strip() for l in f.readlines()[:2]]
    c = Commons(user, pwd)
    print("logged in as:", c.login())
    if "voter" in targets:
        print(upload(c, "fpc-voter.js", "User:Wilfredor/fpc-voter.js", summary))
    # Deploy ORDER matters: the nominator must go live BEFORE the archiver,
    # because the archiver no longer carries the FP nominate button, pushing
    # the archiver first would briefly leave users with no way to nominate.
    if "nominator" in targets:
        print(upload(c, "commons-nominator.js", "User:Wilfredor/commons-nominator.js", summary))
    if "archiver" in targets:
        print(upload(c, "fpc-archiver.js", "User:Wilfredor/fpc-archiver.js", summary))
    # The one button that asks both of them for their work, through mw.hook:
    # after them, so that it never goes live before what it calls.
    if "sweep" in targets:
        print(upload(c, "commons-sweep.js", "User:Wilfredor/commons-sweep.js", summary))
    if "batch" in targets:
        print(upload(c, "commons-batch-uploader.js",
                     "User:Wilfredor/commons-batch-uploader/core.js", summary))
    # The batch uploader loads this one with $.getScript when a JPEG needs its
    # EXIF rewritten, so it lives on a page of its own. It had no target here at
    # all, which is how the page drifted behind the source and kept a line the
    # file had already had rewritten.
    if "exif" in targets:
        print(upload(c, "exif-surgery.js",
                     "User:Wilfredor/commons-batch-uploader-exif.js", summary))
    # What the batch uploader runs on every page once it is a gadget, the link
    # and nothing else, loading the tool on the two pages that use it. From a
    # user page it loads the tool from its user page, so the gadget can be
    # tried before it exists.
    # Since version 223 it is also the page every user imports, so that page
    # costs three kilobytes on every page of Commons and the tool loads only
    # where it is used. Deploy "batch" first, the tool must be on its page
    # before the loader points there. Only the category sort key differs.
    if "loader" in targets:
        print(upload(c, "commons-batch-uploader-loader.js",
                     "User:Wilfredor/commons-batch-uploader-loader.js", summary))
        with open(os.path.join(SRC_DIR, "commons-batch-uploader-loader.js")) as f:
            body = f.read()
        entry = body.replace("|commons-batch-uploader-loader]] <nowiki>",
                             "|commons-batch-uploader]] <nowiki>", 1)
        assert entry != body
        print(c.edit("User:Wilfredor/commons-batch-uploader.js",
                     publishable(entry), summary, bot=False))
    # Files your own promoted pictures into your own categories, from the
    # notices the bots leave on your talk page.
    if "filer" in targets:
        print(upload(c, "commons-promotion-filer.js",
                     "User:Wilfredor/commons-promotion-filer.js", summary))
    # On a file page, what the page says against its own licence. Reads only.
    if "licence" in targets:
        print(upload(c, "commons-licence-conflicts.js",
                     "User:Wilfredor/commons-licence-conflicts.js", summary))
    # A licence reviewer's queue: each file's evidence on one card, and the
    # review signed on a click, which is the only time it writes.
    if "review" in targets:
        print(upload(c, "commons-licence-review.js",
                     "User:Wilfredor/commons-licence-review.js", summary))
    if "listfiles" in targets:
        print(upload(c, "commons-listfiles-editor.js",
                     "User:Wilfredor/commons-listfiles-editor.js", summary))
    if "subcat" in targets:
        print(upload(c, "commons-subcat-overlap.js",
                     "User:Wilfredor/commons-subcat-overlap.js", summary))
    # The answers to what you wrote, found by reading the pages instead of
    # waiting for the bell. Reads only.
    if "replies" in targets:
        print(upload(c, "commons-replies.js",
                     "User:Wilfredor/commons-replies.js", summary))
    # One source, two pages. They only ever differed in the category sort key,
    # and keeping two copies by hand is how they drift.
    if "webamp" in targets:
        with open(os.path.join(SRC_DIR, "webamp.js")) as f:
            body = f.read()
        print(c.edit("User:Wilfredor/webamp.js",
                     make_safe(stamp_version(body)), summary, bot=False))
        print(c.edit("User:Wilfredor/webamp-test.js",
                     make_safe(stamp_version(
                         body.replace("|webamp]] <nowiki>", "|webamp-test]] <nowiki>", 1))),
                     summary, bot=False))
    if "coords" in targets:
        print(upload(c, "commons-sdc-coords.js",
                     "User:Wilfredor/commons-sdc-coords.js", summary))
    if "social" in targets:
        print(upload(c, "commons-social.js",
                     "User:Wilfredor/commons-social.js", summary))


if __name__ == "__main__":
    main()
