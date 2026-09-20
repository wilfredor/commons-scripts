/**
 * Tests for commons-social.js.
 *
 * Three things in here are not ordinary unit tests and are the reason the file
 * exists. The first is that this script writes to the wiki exactly once, when a
 * like is pressed, and a second write appearing in it later would be a change
 * of kind rather than of degree. The second is traffic: the talk rendering must
 * make no requests at all, a profile must be one, and the feed must not ask
 * again while its answer is fresh, because a script that runs on every page
 * view of a site the size of Commons spends somebody else's servers. The third
 * is that the rendering must never eat the page: a comment that is only a vote
 * word must still say the vote word after the signature has been trimmed off
 * it.
 */
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var SOURCE = path.join( __dirname, '..', 'src', 'commons-social.js' );
var lib = require( SOURCE );

var passed = 0;
var pending = [];
function t( name, fn ) {
	var out = fn();
	passed++;
	if ( out && typeof out.then === 'function' ) {
		pending.push( out.then( function () {
			console.log( '  ok  ' + name );
		} ) );
		return;
	}
	console.log( '  ok  ' + name );
}

function source() {
	return fs.readFileSync( SOURCE, 'utf8' );
}

// The stylesheet, sliced out of the source. Searching for '].join' from the
// top of the file finds an unrelated Array#join long before the CSS, which is
// how every assertion about the stylesheet quietly started passing on an
// empty string.
function styles( src ) {
	var at = src.indexOf( 'var CSS = [' );
	return src.slice( at, src.indexOf( '].join', at ) );
}

/* ------------------------------------------------ what it writes, and when */

t( 'there are two writes, both of them a button somebody pressed', function () {
	var src = source();
	assert.strictEqual( ( src.match( /postWithToken\(/g ) || [] ).length, 3,
		'a like, following a discussion, and marking notifications read' );
	assert.ok( /action: 'thank'/.test( src ),
		'the first is Extension:Thanks, not an edit of our own' );
	assert.ok( /action: 'discussiontoolssubscribe'/.test( src ),
		'the second is the subscription DiscussionTools owns' );
	assert.ok( /action: 'echomarkread'/.test( src ),
		'the third marks notifications read, which is Echo\'s own write' );
	// None of the three is an edit, and none of them happens without a press.
	assert.ok( !/action: 'edit'[\s\S]{0,80}postWithToken/.test( src ) );
	// Both sit inside a click handler. A write that can happen while a page is
	// merely being read is the thing this file must never grow.
	assert.ok( !/postWithToken[\s\S]{0,200}?function run\(/.test( src ) );
	assert.ok( !/action: 'move'|action: 'delete'|action: 'upload'/.test( src ),
		'nothing here moves, deletes or uploads' );
	// action=edit appears once, as a link to the ordinary new section form,
	// which is a page the reader then has to press save on themselves.
	var lines = src.split( '\n' );
	lines.forEach( function ( line, i ) {
		var near;
		if ( !/action: 'edit'/.test( line ) ) {
			return;
		}
		near = lines.slice( Math.max( 0, i - 2 ), i + 2 ).join( ' ' );
		assert.ok( /pageUrl\(|getUrl\(|location\.href|'User talk:'|section: 'new'/.test( near ),
			'action=edit only ever builds a URL: ' + line.trim() );
	} );
	assert.ok( !/api\.post\(/.test( src ),
		'and no post that goes round the token' );
} );

t( 'a like is one press, with no dialog in front of it', function () {
	var src = source();
	// This used to ask before sending, once per session, and it was asked to
	// stop. A like is one press on every feed anybody uses, and a dialog in
	// front of it is a dialog people learn to dismiss without reading.
	assert.ok( !/OO\.ui\.confirm/.test( src ), 'nothing asks' );
	assert.ok( !/oojs-ui-windows/.test( src ),
		'and the module that drew it is not loaded any more either' );
	var fn = src.slice( src.indexOf( 'function likeRevision' ),
		src.indexOf( 'function revisionOfComment' ) );
	assert.ok( /sendLike\( revid, btn \);/.test( fn ) &&
		!/then\(/.test( fn ), 'the press sends it' );
	// What is left in its place: every one of these buttons says what it does
	// before it is pressed.
	assert.ok( ( src.match( /a like is public thanks/g ) || [] ).length === 3,
		'the tooltip on the edit button, the comment button and the ' +
		'photograph button all say so' );
	assert.ok( /cannot be undone/.test( src ) );
} );

t( 'a comment can be liked, which means finding the edit that added it', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function revisionOfComment' ),
		src.indexOf( 'function likeCommentButton' ) );
	// discussiontoolsfindcomment answers oldid null for a comment that is
	// still on the page, checked against the live API, so it is no help. The
	// page history filtered to that author is: the edit that added the comment
	// is the first one they made at or after the time in their signature.
	assert.ok( /rvuser: entry\.author/.test( fn ) );
	assert.ok( /rvdir: 'newer'/.test( fn ) && /rvlimit: 1/.test( fn ),
		'the first edit at or after it, not the last edit before it' );
	assert.ok( /rvstart: new Date\( entry\.time \)\.toISOString\(\)/.test( fn ) );
	assert.ok( /!entry\.author \|\| !entry\.time/.test( fn ),
		'an unsigned comment has no author and no time, so there is nothing ' +
		'to look for' );
	// And it only happens on a press.
	assert.ok( !/revisionOfComment\(/.test(
		src.slice( src.indexOf( 'function paintEarly' ) ) ) );
} );

t( 'the follow list never leaves the browser', function () {
	var src = source();
	assert.ok( /FOLLOW_KEY = 'commons-social:follows'/.test( src ) );
	assert.ok( !/FOLLOW_KEY[\s\S]{0,400}?api\./.test( src ),
		'a follower list written to a wiki page would be a public follower ' +
		'count, which Commons does not have' );
	// Every request in the file goes to the site API through mw.Api.
	assert.ok( !/fetch\(|XMLHttpRequest|https?:\/\/(?!commons)/.test( src ),
		'no third party endpoint' );
} );

/* --------------------------------------------------------------- traffic */

t( 'drawing the thread costs nothing, and the follow state costs one request', function () {
	var src = source();
	var block = src.slice( src.indexOf( '/* ------------------------------------------------- talk as a thread */' ),
		src.indexOf( '/* ------------------------------------------------------- a timeline */' ) );
	assert.ok( block.length > 2000, 'the slice really is the talk section' );
	// Every comment, every author, every timestamp and every reply comes out
	// of HTML the page already sent. The only request in the whole section is
	// the one that asks which topics this reader follows.
	assert.strictEqual( ( block.match( /api\.get\(/g ) || [] ).length, 1 );
	assert.ok( /action: 'discussiontoolsgetsubscriptions'/.test(
		block.slice( block.indexOf( 'api.get(' ) - 400,
			block.indexOf( 'api.get(' ) + 200 ) ),
		'and that is what it is for' );
	var render = block.slice( block.indexOf( 'function renderSection' ) );
	assert.ok( !/api\.get\(/.test( render ),
		'the rendering itself asks for nothing' );
} );

t( 'a profile is one request, and none at all inside ten minutes', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function loadProfile' ),
		src.indexOf( 'function loadBadges' ) );
	assert.strictEqual( ( fn.match( /api\.get\(/g ) || [] ).length, 1,
		'the generator and list=users and list=logevents answer in one query' );
	assert.ok( /generator: 'allimages'/.test( fn ) && /list: 'users\|logevents'/.test( fn ) );
	// The live API answered "Unrecognized parameter: aiurlwidth" and every
	// thumbnail came back undefined. list=allimages has no width parameter;
	// prop=imageinfo does, which is why the images arrive through a generator.
	assert.ok( !/aiurlwidth:/.test( src ),
		'the parameter that does not exist is only named in the comment ' +
		'explaining why it is not there' );
	assert.ok( /iiurlwidth: THUMB_WIDTH/.test( fn ), 'and the one that does' );
	assert.ok( /cacheFresh\( cached, Date\.now\(\), PROFILE_TTL \)/.test( fn ) );
	assert.strictEqual( lib.PROFILE_TTL, 10 * 60 * 1000 );
} );

t( 'the feed asks per account, because asking for several times out', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function loadOne' ),
		src.indexOf( 'function withThumbnails' ) );
	// Measured against the live API: ucuser=A|B answered DBQueryTimeoutError
	// after thirty seconds on every attempt, ucuser=A in about 310ms.
	assert.ok( /ucuser: name\b/.test( fn ) && !/ucuser: names/.test( fn ),
		'one name per request' );
	assert.ok( !/join\( '\|' \)/.test( fn ), 'never a pipe separated user list' );
	assert.ok( /cacheFresh\( cached, now, FEED_TTL \)/.test( fn ),
		'and an account whose answer is still fresh is not asked again' );
	assert.ok( /inWaves\( stale, FEED_PARALLEL, loadOne \)/.test( fn ),
		'the stale ones go out a few at a time, not thirty at once' );
	assert.strictEqual( lib.MAX_FOLLOWS, 30,
		'the cap is now what a reader should cost, not what ucuser accepts' );
	assert.strictEqual( lib.FEED_PARALLEL, 4 );
} );

t( 'the watchlist is the other feed, in the same panel', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function loadWatchlist' ),
		src.indexOf( 'function feedRow' ) );
	assert.strictEqual( ( fn.match( /api\.get\(/g ) || [] ).length, 1,
		'one request, and the thumbnails come with the same helper the ' +
		'people feed uses' );
	assert.ok( /list: 'watchlist'/.test( fn ) && /wlprop: 'title\|ids\|timestamp\|user\|comment\|flags'/.test( fn ) );
	assert.ok( /cacheFresh\( cached, Date\.now\(\), FEED_TTL \)/.test( fn ),
		'cached like the other one' );
	assert.ok( /v: CACHE_SHAPE/.test( fn ),
		'and stamped, so an upgrade does not read it in the old shape' );
	assert.ok( /feedTab === 'watch'/.test( src ), 'the panel has two tabs' );
} );

t( 'one dead account does not blank the feed', function () {
	var calls = [];
	return lib.inWaves( [ 'a', 'b', 'c', 'd', 'e' ], 2, function ( n ) {
		calls.push( n );
		return n === 'c' ? Promise.reject( 'renamed' ) : Promise.resolve( n + '!' );
	} ).then( function ( out ) {
		assert.deepStrictEqual( out, [ 'a!', 'b!', null, 'd!', 'e!' ],
			'a rejection contributes nothing and the rest still arrive in order' );
		assert.strictEqual( calls.length, 5 );
	} );
} );

t( 'the newest upload is the cover, whatever order the generator answers in', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function newestFirst' ),
		src.indexOf( '// One request. The generator' ) );
	// Measured: the generator answered 3 September, 14 September, 5 September.
	assert.ok( /apiTime\( b\.timestamp \) - apiTime\( a\.timestamp \)/.test( fn ),
		'so the rows are sorted by upload time before the first one is used' );
	assert.ok( /images\[ 0 \]\.thumburl/.test( src ),
		'and the first one is what the cover is drawn from' );
} );

t( 'a cache entry from the future is stale, not eternal', function () {
	var now = 1000000, V = lib.CACHE_SHAPE;
	assert.strictEqual( lib.cacheFresh( { v: V, at: now - 1000 }, now, 5000 ), true );
	assert.strictEqual( lib.cacheFresh( { v: V, at: now - 9000 }, now, 5000 ), false );
	// A clock that was corrected backwards would otherwise pin the feed to one
	// answer for as long as the tab stayed open.
	assert.strictEqual( lib.cacheFresh( { v: V, at: now + 90000000 }, now, 5000 ), false );
	assert.strictEqual( lib.cacheFresh( null, now, 5000 ), false );
	assert.strictEqual( lib.cacheFresh( {}, now, 5000 ), false );
} );

t( 'a payload cached by an older version of this script is not read', function () {
	var now = 1000000;
	// This one was live: the first deployment cached profile images as
	// list=allimages rows, which have no thumbnail on them. The next version
	// read the same entry as generator pages, so for ten minutes after the
	// upgrade every profile drew an empty cover and loaded eight full
	// resolution originals into the strip instead of eight thumbnails.
	assert.strictEqual( lib.cacheFresh( { at: now - 1000 }, now, 5000 ), false,
		'an entry with no shape stamp is from before there was one' );
	assert.strictEqual( lib.cacheFresh( { v: 1, at: now - 1000 }, now, 5000 ), false );
	assert.strictEqual( lib.cacheFresh( { v: lib.CACHE_SHAPE, at: now - 1000 }, now, 5000 ),
		true );
	var src = source();
	assert.strictEqual( ( src.match( /v: CACHE_SHAPE, at: Date\.now\(\)/g ) || [] ).length, 3,
		'the profile, the per account feed and the watchlist all stamp it, or ' +
		'the check has nothing to check' );
} );

/* ---------------------------------------------------------- the follow list */

t( 'a corrupted follow list is an empty one, not an exception', function () {
	assert.deepStrictEqual( lib.readFollows( 'not json' ), [] );
	assert.deepStrictEqual( lib.readFollows( null ), [] );
	assert.deepStrictEqual( lib.readFollows( '{"a":1}' ), [],
		'anything else in localStorage can write this key' );
	assert.deepStrictEqual( lib.readFollows( '["Ansel Adams"]' ), [ 'Ansel Adams' ] );
} );

t( 'names are normalised the way MediaWiki normalises them', function () {
	assert.strictEqual( lib.sanitiseUser( 'User:Foo Bar' ), 'Foo Bar' );
	assert.strictEqual( lib.sanitiseUser( 'User talk:Foo_Bar' ), 'Foo Bar' );
	assert.strictEqual( lib.sanitiseUser( 'Foo_Bar#c-Foo-2026' ), 'Foo Bar',
		'a DiscussionTools anchor is not part of the name' );
	assert.strictEqual( lib.sanitiseUser( '  Foo   Bar  ' ), 'Foo Bar' );
	// Deduplication is by normalised name, so the same person followed from a
	// talk link and from a user link is one entry.
	assert.deepStrictEqual( lib.readFollows( '["User:Foo","Foo","User talk:Foo"]' ),
		[ 'Foo' ] );
} );

t( 'following is capped where the API caps it, and says so by returning null', function () {
	var full = [], i;
	for ( i = 0; i < lib.MAX_FOLLOWS; i++ ) {
		full.push( 'User ' + i );
	}
	assert.strictEqual( lib.toggleFollow( full, 'One more' ), null,
		'a feed that silently dropped the fifty first person would be a bug ' +
		'nobody could see' );
	// Unfollowing still works at the cap, which is the only way back down.
	assert.strictEqual( lib.toggleFollow( full, 'User 3' ).length, lib.MAX_FOLLOWS - 1 );
} );

t( 'toggling returns a new list and leaves the old one alone', function () {
	var before = [ 'A', 'B' ];
	var after = lib.toggleFollow( before, 'C' );
	assert.deepStrictEqual( before, [ 'A', 'B' ],
		'a caller that fails to store the result has changed nothing' );
	assert.deepStrictEqual( after, [ 'A', 'B', 'C' ] );
	assert.deepStrictEqual( lib.toggleFollow( after, 'B' ), [ 'A', 'C' ] );
	assert.strictEqual( lib.isFollowed( after, 'User:B' ), true,
		'asked about with a prefix or without it, it is the same person' );
} );

/* ------------------------------------------------------------ the threading */

t( 'the walk over a thread always goes down, so it ends', function () {
	// collectBlocks reads nodeType, nodeName and childNodes and nothing else,
	// so a thread can be built out of plain objects here. This is the test that
	// would have caught the one real outage: on Commons:Village pump the first
	// version handed a list item back to itself, which is a call with the same
	// argument and therefore forever, and the whole talk rendering was turned
	// off by the guard with RangeError, Maximum call stack size exceeded.
	function node( name, kids ) {
		return { nodeType: 1, nodeName: name, childNodes: kids || [], tag: name };
	}
	var deep = node( 'DL', [ node( 'DD', [
			node( 'DL', [ node( 'DD', [
				node( 'DL', [ node( 'DD', [] ) ] )
			] ) ] )
		] ) ] ),
		out = lib.collectBlocks( [ node( 'P' ), deep ] );
	assert.deepStrictEqual( out.map( function ( b ) {
		return b.el.tag + '@' + b.depth;
	} ), [ 'P@0', 'DD@0', 'DD@1', 'DD@2' ],
		'one colon is one level, and the item comes before what is under it' );

	// The shape that actually crashed: an item handed in on its own.
	var lone = node( 'DD', [ node( 'DL', [ node( 'DD', [] ) ] ) ] );
	assert.deepStrictEqual(
		lib.collectBlocks( [ lone ] ).map( function ( b ) { return b.depth; } ),
		[ 0, 1 ] );

	// A list directly inside a list, which is what ::: with no text produces.
	var bare = node( 'DL', [ node( 'DL', [ node( 'DD', [] ) ] ) ] );
	assert.deepStrictEqual(
		lib.collectBlocks( [ bare ] ).map( function ( b ) { return b.depth; } ),
		[ 1 ] );

	// Wide rather than deep: fifty replies at one level are fifty blocks.
	var many = [], i;
	for ( i = 0; i < 50; i++ ) {
		many.push( node( 'DD', [] ) );
	}
	assert.strictEqual( lib.collectBlocks( [ node( 'DL', many ) ] ).length, 50 );
} );

t( 'indentation deeper than one reply is still a reply to the same comment', function () {
	var flat = [
		{ depth: 0, author: 'A' },
		{ depth: 1, author: 'B' },
		{ depth: 2, author: 'A' },
		{ depth: 3, author: 'B' },
		{ depth: 0, author: 'C' }
	];
	var groups = lib.threadComments( flat );
	assert.strictEqual( groups.length, 2, 'two posts were opened' );
	assert.strictEqual( groups[ 0 ].replies.length, 3,
		'an eighty pixel margin halfway down a dispute is the thing people ' +
		'complain about, so the nesting stops at one' );
	assert.deepStrictEqual(
		groups[ 0 ].replies.map( function ( r ) { return r.author; } ),
		[ 'B', 'A', 'B' ], 'and the order of the argument survives' );
	assert.strictEqual( groups[ 1 ].replies.length, 0 );
} );

t( 'a thread that opens indented still opens', function () {
	// Nomination pages start their first comment at one colon often enough
	// that treating it as an orphan reply would lose it.
	var groups = lib.threadComments( [ { depth: 2, author: 'A' }, { depth: 3, author: 'B' } ] );
	assert.strictEqual( groups.length, 1 );
	assert.strictEqual( groups[ 0 ].comment.author, 'A' );
	assert.strictEqual( groups[ 0 ].replies.length, 1 );
} );

t( 'the opening comment is not counted as a reply to itself', function () {
	assert.strictEqual( lib.commentCount( [ { comment: {}, replies: [] } ] ), 1 );
	assert.strictEqual( lib.commentCount(
		[ { comment: {}, replies: [ {}, {} ] }, { comment: {}, replies: [] } ] ), 4 );
	assert.strictEqual( lib.commentCount( [] ), 0 );
} );

t( 'a signature is recognised wherever in the line it sits', function () {
	var when = lib.parseTimestamp(
		'Support, the lighting is unusual. Foo (talk) 15:04, 3 September 2026 (UTC)' );
	assert.strictEqual( new Date( when ).toISOString(), '2026-09-03T15:04:00.000Z' );
	// Signatures on Commons are customised more often than not, and plenty of
	// them put the timestamp before the name.
	assert.ok( lib.parseTimestamp( '09:00, 1 January 2005 (UTC) Foo' ) );
	assert.strictEqual( lib.parseTimestamp( 'no timestamp here' ), null );
	assert.strictEqual( lib.parseTimestamp( '15:04, 3 Septembre 2026 (UTC)' ), null,
		'a month this does not know is not a date it can guess' );
	assert.strictEqual( lib.parseTimestamp( '' ), null );
} );

t( 'what the signature was hanging off goes with it', function () {
	// Live on Commons:Village pump, after the signature was lifted out: a
	// comment that ended on the word "by".
	assert.strictEqual(
		lib.cutTrailingConnector( 'on Wikimedia Commons. \u2014 Preceding unsigned comment added by ' ),
		'on Wikimedia Commons.' );
	assert.strictEqual( lib.cutTrailingConnector( 'Happy photographing! --' ),
		'Happy photographing!' );
	assert.strictEqual( lib.cutTrailingConnector( 'Support, good quality.' ),
		'Support, good quality.', 'an ordinary ending is left alone' );
	assert.strictEqual( lib.cutTrailingConnector( 'see the A-1 form' ),
		'see the A-1 form', 'a hyphen inside a word is not a trailing dash' );
	assert.strictEqual( lib.cutTrailingConnector( 'nothing to do here' ),
		'nothing to do here' );

	// The words of {{unsigned}} arrive split across several text nodes, so the
	// phrase is never in one of them to be matched: measured live, the last
	// node held only " comment added by ". The element carries the class.
	var src = source();
	var fn = src.slice( src.indexOf( 'function dropUnsignedNote' ),
		src.indexOf( 'function lastTextNode' ) );
	assert.ok( /querySelectorAll\( '\.autosigned' \)/.test( fn ) );
	assert.ok( /\\d\{1,2\}:\\d\{2\}/.test( fn ) &&
		/continue;/.test( fn ),
		'a note that still has a timestamp in it was never ours to trim, so ' +
		'it stays' );
} );

t( 'a signature is only trimmed off a comment that has something else in it', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function trimSignature' ),
		src.indexOf( 'function commentCard' ) );
	assert.ok( /body\.textContent \|\| '' \)\.replace\( \/\\s\+\/g, '' \)/.test( fn ),
		'if the trim would empty the comment, the nodes go back' );
	assert.ok( /SIG_RE\.test\( text \)/.test( fn ),
		'and a run that does not end in a timestamp is not a signature' );
	var sig = src.slice( src.indexOf( 'function isSigPiece' ),
		src.indexOf( 'function trimSignature' ) );
	assert.ok( !/\bB\b|\bI\b/.test( sig.replace( /\/\/.*/g, '' ) ),
		'bold is not a signature piece: Support in bold before a signature is ' +
		'the entire comment, and swallowing it would report the wrong vote' );
	assert.ok( /A-Za-z/.test( sig ),
		'a text node with letters in it is content, not punctuation glue' );
} );

/* ------------------------------------------------------------- the feed row */

t( 'a feed row says what actually happened', function () {
	assert.strictEqual( lib.verbFor( { ns: 6, 'new': true } ), 'uploaded' );
	assert.strictEqual( lib.verbFor( { ns: 6, 'new': false } ),
		'edited the file page for' );
	assert.strictEqual( lib.verbFor( { ns: 3, 'new': false } ), 'commented on' );
	assert.strictEqual( lib.verbFor( { ns: 7, 'new': true } ),
		'started a discussion on' );
	assert.strictEqual( lib.verbFor( { ns: 14, 'new': true } ),
		'created the category' );
	assert.strictEqual( lib.verbFor( { ns: 0, 'new': false } ), 'edited' );
	assert.strictEqual( lib.verbFor( { ns: '6', 'new': true } ), 'uploaded',
		'the API answers the namespace as a number and the cache as whatever ' +
		'JSON made of it' );
} );

t( 'an edit summary is read as text, not as markup', function () {
	assert.strictEqual( lib.plainSummary( '/* Support */ per nom' ),
		'Support: per nom' );
	assert.strictEqual( lib.plainSummary( 'added [[Category:Owls|owls]]' ),
		'added owls' );
	assert.strictEqual( lib.plainSummary( 'see [[Commons:Village pump]]' ),
		'see Commons:Village pump' );
	assert.strictEqual( lib.plainSummary( "'''bold''' claim" ), 'bold claim' );
	assert.strictEqual( lib.plainSummary( undefined ), '' );
} );

t( 'requests go out in waves of a known size', function () {
	var names = [], i;
	for ( i = 0; i < 9; i++ ) {
		names.push( 'U' + i );
	}
	assert.deepStrictEqual(
		lib.packUsers( names, 4 ).map( function ( b ) { return b.length; } ),
		[ 4, 4, 1 ] );
	assert.deepStrictEqual( lib.packUsers( [], 4 ), [] );
} );

t( 'following a topic goes through the API, because the link is gone', function () {
	var src = source();
	// Measured on the live page: .ext-discussiontools-init-section-subscribe-link
	// returned nothing. What the section has now is a bar with a metadata line
	// and an overflow menu, and the subscribe control lives inside that menu.
	assert.ok( !/querySelector\([^)]*subscribe-link/.test( src ),
		'nothing depends on that element existing any more, it is only named ' +
		'in the note explaining why' );
	assert.ok( /data-mw-thread-id/.test( src ),
		'the topic is identified the way DiscussionTools identifies it' );
	assert.ok( /commentname: ids/.test( src ) &&
		/action: 'discussiontoolsgetsubscriptions'/.test( src ),
		'and the state of every topic on the page is read in one request' );
	assert.ok( /!CONF\.wgUserName/.test(
		src.slice( src.indexOf( 'function loadSubscriptions' ),
			src.indexOf( 'function renderSection' ) ) ),
		'an anonymous reader cannot subscribe, so nothing is asked for them' );
	// Fifty is what discussiontoolsgetsubscriptions accepts in one commentname.
	assert.ok( /ids\.length < 50/.test( src ) );
} );

t( 'there is never a second subscribe button next to the first', function () {
	var src = source();
	// Measured on Commons:Village pump: thirteen sections, each with an OOUI
	// widget of class ext-discussiontools-init-section-subscribeButton in it.
	// Measured on User talk:Wilfredor: none at all, because subscribing to
	// your own talk page is subscribing to something you already get.
	assert.ok( /ext-discussiontools-init-section-subscribeButton/.test( src ) );
	// It is not moved and not replaced: it belongs to the heading, the heading
	// belongs to DiscussionTools, and moving it was one of the two things that
	// broke the reply tool. The stylesheet puts it where it should look.
	assert.ok( /\.cs-post \.ext-discussiontools-init-section-subscribeButton\{float:right/.test( styles( src ) ) );
	assert.ok( /!sec\.heading\.querySelector\( '\.ext-discussiontools-init-section-subscribeButton' \)/.test( src ) &&
		/threadId && !ownTalkPage\(\)/.test( src ),
		'ours appears only where DiscussionTools drew none, and never on your ' +
		'own talk page' );
} );

t( 'the comment count is not printed twice', function () {
	var src = source();
	var css = styles( src );
	// DiscussionTools prints "Latest comment, 7 comments, 4 people in
	// discussion" under the heading. A post carries one count, so that line is
	// hidden and the subscribe button beside it is left alone.
	assert.ok( /\.cs-post \.ext-discussiontools-init-section-metadata\{display:none\}/.test( css ) );
	assert.ok( /cs-tally/.test( src ), 'and ours is the one that shows' );
} );

t( 'the wiki says who wrote a comment, and it is believed over the links', function () {
	// DiscussionTools stamps c-<author>-<yyyymmddhhmmss>-<section> into the
	// signature. This is the real id off User talk:Wilfredor, where reading the
	// last user link in the block attributed a message from GPSLeo, delivered
	// by MediaWiki message delivery, to the owner of the talk page, because the
	// timestamp permalink at the end of the line points at that page.
	var said = lib.parseCommentId(
		'c-MediaWiki_message_delivery-20260909185500-Commons_Photographers_User_Group' );
	assert.strictEqual( said.author, 'MediaWiki message delivery' );
	assert.strictEqual( new Date( said.time ).toISOString(), '2026-09-09T18:55:00.000Z' );
	assert.strictEqual( lib.parseCommentId( 'c-Jean-Luc_Picard-20250101120000-Topic' ).author,
		'Jean-Luc Picard', 'a hyphen in the name is not the separator' );
	assert.strictEqual( lib.parseCommentId( 'h-Section-20250101120000' ), null,
		'a heading id is not a signature, and only the c- form is read' );
	assert.strictEqual( lib.parseCommentId( 'nonsense' ), null );
	assert.strictEqual( lib.parseCommentId( '' ), null );

	var src = source();
	var fn = src.slice( src.indexOf( 'function userFromLink' ),
		src.indexOf( 'function signedBy' ) );
	assert.ok( /#c-/.test( fn ) && /timestamplink/.test( fn ),
		'and the permalink is explicitly not a person' );
} );

/* ------------------------------------------------------------- the profile */

t( 'the profile prints facts Commons already prints, and no others', function () {
	var facts = lib.summariseProfile( {
		name: 'Foo',
		editcount: 52000,
		registration: '2006-04-01T10:00:00Z',
		groups: [ '*', 'user', 'autoconfirmed', 'image-reviewer', 'autopatrolled' ]
	}, Date.UTC( 2026, 8, 15 ) );
	assert.deepStrictEqual( facts.groups, [ 'image reviewer', 'autopatrolled' ],
		'a group every account has is not an achievement' );
	assert.strictEqual( facts.edits, 52000 );
	assert.strictEqual( facts.joined, Date.parse( '2006-04-01T10:00:00Z' ) );
} );

t( 'an account from before Commons kept the date says so', function () {
	var facts = lib.summariseProfile( { name: 'Old', editcount: 3 }, Date.now() );
	assert.strictEqual( facts.joined, null );
	assert.ok( /before Commons kept the date/.test( facts.joinedText ),
		'a real state, not an error to hide behind a dash' );
	assert.deepStrictEqual( facts.groups, [] );
} );

t( 'a thanks count at the log limit is reported as a floor', function () {
	assert.strictEqual( lib.countText( 500, true ), '500+' );
	assert.strictEqual( lib.countText( 12, false ), '12' );
	assert.strictEqual( lib.THANKS_CAP, 500,
		'what the log answers an ordinary account' );
} );

t( 'the avatar is a letter and a colour, and always the same ones', function () {
	assert.strictEqual( lib.initialsOf( 'Ansel Adams' ), 'A' );
	assert.strictEqual( lib.initialsOf( '~Foo' ), 'F',
		'a name that opens with punctuation still has a letter in it' );
	assert.strictEqual( lib.initialsOf( '' ), '?' );
	assert.strictEqual( lib.colourFor( 'Foo' ), lib.colourFor( 'Foo' ),
		'a person is the same colour on every page, which is the only thing ' +
		'the colour is for' );
	assert.notStrictEqual( lib.colourFor( 'Foo' ), lib.colourFor( 'Bar' ) );
} );

/* ------------------------------------------------------------- timestamps */

t( 'time is relative for a week and a date after it', function () {
	var now = Date.UTC( 2026, 8, 15, 12, 0, 0 );
	assert.strictEqual( lib.relativeTime( now - 30000, now ), 'just now' );
	assert.strictEqual( lib.relativeTime( now - 600000, now ), '10 min ago' );
	assert.strictEqual( lib.relativeTime( now - 7200000, now ), '2 hours ago' );
	assert.strictEqual( lib.relativeTime( now - 3600000, now ), '1 hour ago' );
	assert.strictEqual( lib.relativeTime( now - 172800000, now ), '2 days ago' );
	// Nobody reads "182 days ago", and the date is what they would quote back.
	assert.strictEqual( lib.relativeTime( Date.UTC( 2026, 2, 17 ), now ),
		'17 March 2026' );
	assert.strictEqual( lib.relativeTime( null, now ), '' );
	assert.strictEqual( lib.relativeTime( now + 60000, now ), 'just now',
		'a clock a minute fast does not produce a negative age' );
} );

/* ------------------------------------------------------- where it runs */

t( 'a profile header goes on a user page and nowhere else', function () {
	assert.strictEqual( lib.plan( { ns: 2, action: 'view', title: 'Foo' } ).profile, true );
	assert.strictEqual( lib.plan( { ns: 3, action: 'view', title: 'Foo' } ).profile, true );
	assert.strictEqual( lib.plan( { ns: 2, action: 'view', title: 'Foo/gallery' } ).profile,
		false, 'a subpage is a gallery, and a header would be in the way' );
	assert.strictEqual( lib.plan( { ns: 2, action: 'edit', title: 'Foo' } ).profile, false );
	assert.strictEqual( lib.plan( { ns: 6, action: 'view', title: 'X.jpg' } ).profile, false );
} );

t( 'comments are drawn where discussions are held', function () {
	assert.strictEqual( lib.plan( { ns: 3, action: 'view', title: 'Foo' } ).talk, true );
	assert.strictEqual( lib.plan( { ns: 7, action: 'view', title: 'X.jpg' } ).talk, true );
	assert.strictEqual( lib.plan( { ns: 4, action: 'view', title: 'Village pump' } ).talk,
		true, 'the project namespace is where Commons actually argues' );
	assert.strictEqual( lib.plan( { ns: 6, action: 'view', title: 'X.jpg' } ).talk, false );
	assert.strictEqual( lib.plan( { ns: 3, action: 'edit', title: 'Foo' } ).talk, false,
		'an edit form is not a page to redraw' );
} );

t( 'likes are offered where a revision is', function () {
	assert.strictEqual( lib.plan( { ns: 6, action: 'history' } ).likes, true );
	assert.strictEqual( lib.plan( { ns: 6, action: 'view', diff: 123 } ).likes, true );
	assert.strictEqual( lib.plan( { ns: 6, action: 'view' } ).likes, false );
} );

/* --------------------------------------------------------- the off switch */

t( 'a piece that is switched off is off everywhere, not merely hidden', function () {
	var quiet = lib.readPrefs( '{"profile":false,"talk":false,"likes":false,' +
		'"feed":false,"notifications":false}' );
	assert.deepStrictEqual(
		lib.plan( { ns: 3, action: 'view', title: 'Foo' }, quiet ),
		{ profile: false, likes: false, talk: false, file: false, category: false,
			diff: false, timeline: false, feed: false, notifications: false },
		'plan is the one place that decides, so off here is off in the render ' +
		'and in the requests both' );
	assert.strictEqual( lib.everythingOff( quiet ), true );
	// And one piece off leaves the others alone.
	var noProfile = lib.readPrefs( '{"profile":false}' );
	assert.strictEqual( lib.plan( { ns: 2, action: 'view', title: 'Foo' }, noProfile ).profile,
		false );
	assert.strictEqual( lib.plan( { ns: 3, action: 'view', title: 'Foo' }, noProfile ).talk,
		true, 'wanting comment threads without a profile header is the ' +
		'ordinary case, not an exotic one' );
	assert.strictEqual( lib.everythingOff( noProfile ), false );
} );

t( 'a corrupted preferences blob reads as the defaults, never as all off', function () {
	assert.deepStrictEqual( lib.readPrefs( 'not json' ), lib.DEFAULT_PREFS );
	assert.deepStrictEqual( lib.readPrefs( null ), lib.DEFAULT_PREFS );
	assert.deepStrictEqual( lib.readPrefs( '"talk"' ), lib.DEFAULT_PREFS );
	// A missing key is a key nobody has answered yet, so it takes the default.
	assert.deepStrictEqual( lib.readPrefs( '{"likes":false}' ),
		{ profile: true, talk: true, likes: false, feed: true,
			notifications: true } );
	assert.deepStrictEqual( lib.readPrefs( '{"talk":"no"}' ), lib.DEFAULT_PREFS,
		'a string is not a boolean and not an answer' );
	assert.deepStrictEqual( lib.readPrefs( '{"talk":false,"nonsense":true}' ),
		{ profile: true, talk: false, likes: true, feed: true,
			notifications: true },
		'a key this version does not know is dropped rather than carried' );
} );

t( 'the inbox is one request, and only when it is opened', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function loadNotifications' ),
		src.indexOf( 'function notificationRow' ) );
	assert.strictEqual( ( fn.match( /api\.get\(/g ) || [] ).length, 1 );
	assert.ok( /notsections: 'alert\|message'/.test( fn ),
		'both of Echo\'s two menus in one list, which is the point' );
	assert.ok( /notlimit: NOTIFY_ROWS/.test( src ) && /NOTIFY_ROWS = 50/.test( src ),
		'fifty is what notlimit accepts from an ordinary account' );
	// The number on the bell is already in the page: Echo rendered it.
	var count = src.slice( src.indexOf( 'function echoCountInPage' ),
		src.indexOf( '/* ---------------------------------------------------------------- CSS */' ) );
	assert.ok( !/api\./.test( count ),
		'the badge costs nothing, it is read out of the DOM' );
	assert.ok( /mw-echo-notifications-badge/.test( count ) );
} );

t( 'a notification is one line, in the words of a feed', function () {
	var thanked = { type: 'edit-thank', agent: { name: 'Jmabel' },
		title: { text: 'Commons:Village pump' } };
	assert.strictEqual( lib.notificationLine( thanked ),
		'Jmabel liked your edit on Commons:Village pump' );
	assert.strictEqual( lib.notificationLine( { type: 'mention',
		agent: { name: 'Yann' }, title: { text: 'Commons:Help desk' } } ),
		'Yann tagged you in Commons:Help desk' );
	assert.strictEqual( lib.notificationLine( { type: 'edit-user-talk',
		agent: { name: 'Ellywa' }, title: { text: 'User talk:Wilfredor' } } ),
		'Ellywa wrote on your wall' );
	assert.strictEqual( lib.notificationLine( { type: 'dt-subscribed-new-comment',
		agent: { name: 'GPSLeo' }, title: { text: 'Commons:Village pump' } } ),
		'GPSLeo commented in Commons:Village pump, which you follow' );
	// Echo has dozens of types and gains more with every extension. One that
	// this file has never seen still has to produce a readable line.
	assert.strictEqual( lib.notificationLine( { type: 'something-new',
		agent: { name: 'Somebody' }, title: { text: 'A page' } } ),
		'Somebody \u00b7 A page' );
	assert.strictEqual( lib.notificationLine( {} ), 'Somebody' );
	assert.strictEqual( lib.notificationLine( null ), 'Somebody' );
} );

t( 'the same thing three times is one line', function () {
	var rows = [
		{ type: 'edit-thank', agent: { name: 'A' }, title: { text: 'X' },
			timestamp: { utciso8601: '2026-09-01T10:00:00Z' } },
		{ type: 'edit-thank', agent: { name: 'A' }, title: { text: 'Y' },
			timestamp: { utciso8601: '2026-09-01T12:00:00Z' } },
		{ type: 'edit-thank', agent: { name: 'A' }, title: { text: 'Z' },
			timestamp: { utciso8601: '2026-09-01T13:00:00Z' } },
		// A different day is a different line, even from the same person.
		{ type: 'edit-thank', agent: { name: 'A' }, title: { text: 'W' },
			timestamp: { utciso8601: '2026-09-02T09:00:00Z' }, read: 'yes' },
		{ type: 'mention', agent: { name: 'B' }, title: { text: 'Q' },
			timestamp: { utciso8601: '2026-09-02T10:00:00Z' }, read: 'yes' }
	];
	var items = lib.bundleNotifications( rows );
	assert.strictEqual( items.length, 3 );
	assert.strictEqual( lib.bundleLine( items[ 0 ] ), 'A liked 3 of your edits' );
	assert.strictEqual( items[ 0 ].unread, true );
	assert.strictEqual( lib.bundleLine( items[ 1 ] ), 'A liked your edit on W',
		'a bundle of one keeps the ordinary sentence' );
	assert.strictEqual( items[ 2 ].unread, false );
	// A type with no special wording still bundles, and says so plainly.
	var odd = lib.bundleNotifications( [
		{ type: 'zzz', agent: { name: 'C' }, title: { text: 'P' },
			timestamp: { utciso8601: '2026-09-02T10:00:00Z' } },
		{ type: 'zzz', agent: { name: 'C' }, title: { text: 'P' },
			timestamp: { utciso8601: '2026-09-02T11:00:00Z' } }
	] );
	assert.strictEqual( lib.bundleLine( odd[ 0 ] ), 'C \u00b7 P and 1 more' );
} );

t( 'the inbox opens on what is new, not on August', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function loadNotifications' ),
		src.indexOf( 'function notificationRow' ) );
	assert.ok( /notfilter: withRead \? 'read\|!read' : '!read'/.test( fn ),
		'unread by default, and the read ones only when Earlier is pressed' );
	assert.ok( /'Earlier'/.test( src ) );
	// And Echo's own two badges go, or there are three places to look.
	assert.ok( /pt-notifications-alert/.test( src ) &&
		/pt-notifications-notice/.test( src ) );
	assert.ok( /guard\( 'echo', hideEchoBadges \)/.test( src ) );
	// And they are left out of the account menu too: a display:block of ours
	// inside the menu had brought Alerts (0) and Notices (62) back, sitting
	// under the face beside our own bell.
	assert.ok( /ECHO_ITEMS = \[ 'pt-notifications-alert', 'pt-notifications-notice' \]/.test( src ) );
} );

t( 'the letter in an avatar is centred by the box, not by line height', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function avatarOf' ),
		src.indexOf( 'function button' ) );
	// The profile avatar has a four pixel border and box-sizing: border-box,
	// so a line-height equal to the full size pushed the letter down and the
	// cover photograph cut the top off it.
	assert.ok( !/lineHeight/.test( fn ) );
	var css = styles( src );
	assert.ok( /\.cs-avatar\{display:inline-flex;align-items:center;justify-content:center/.test( css ) );
	assert.ok( /\.cs-avatar\{[^}]*line-height:1/.test( css ) );
} );

t( 'the page never paints as old Commons first', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function paintEarly' ),
		src.indexOf( 'function runChrome' ) );
	// The flash this fixes: everything used to happen after window load, the
	// stylesheet included, so the page arrived as ordinary Commons and then
	// rearranged itself.
	assert.ok( /document\.createElement\( 'style' \)/.test( fn ) &&
		!/mw\.util\.addCSS\(/.test( fn ),
		'the stylesheet goes in by hand, because mw.util.addCSS needs a ' +
		'module and a module needs a round trip' );
	assert.ok( !/mw\.util\.addCSS/.test( src.slice( src.indexOf( 'function startUi' ) ) ),
		'and nothing adds it a second time later' );
	assert.ok( /root\.className \+= ' cs-feedpage cs-hasbar'/.test( fn ),
		'and the classes go on before the document is ready, so the first ' +
		'paint is already the feed' );
	var boot = src.slice( src.indexOf( 'function startUi' ) );
	assert.ok( boot.indexOf( "guard( 'paint', paintEarly )" ) <
		boot.indexOf( 'mw.loader.using' ),
		'phase one does not wait for a module at all' );
	assert.ok( /whenReady\([\s\S]{0,200}runChrome[\s\S]{0,120}runContent/.test( boot ),
		'the bar, the rail and the posts all at DOM ready: nothing waits for ' +
		'the slowest thing on the page any more' );
	var content = src.slice( src.indexOf( 'function runContent' ),
		src.indexOf( 'function whenReady' ) );
	assert.ok( /enhanceTalk/.test( content ) && /enhanceProfile/.test( content ) );
	var chrome = src.slice( src.indexOf( 'function runChrome' ),
		src.indexOf( 'function runContent' ) );
	assert.ok( !/enhanceTalk/.test( chrome ), 'each phase does its own work' );
} );

t( 'the wiki structure is decorated, never taken apart', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function decorateComment' ),
		src.indexOf( 'function relabelReply' ) );
	// This is the fix for the report that Comment and Reply did nothing. The
	// first version built cards of its own, moved the comment's nodes into
	// them and removed the wiki's <dl> and <dd> wrappers. DiscussionTools
	// inserts its editor relative to the nodes of the comment it was asked
	// about, so with those wrappers gone the tool went into reply mode, the
	// document title changed to "Replying on Commons:Help desk", and the
	// editor appeared nowhere at all.
	assert.ok( /host\.insertBefore\( head, host\.firstChild \)/.test( fn ),
		'a header at the top of the wiki\'s own element' );
	// And the row goes before the replies, not after them: a comment's
	// replies are a list nested inside it, so appending the row as the last
	// child put it underneath everything that answered it, and a thread ten
	// deep came out as ten identical rows stacked at the bottom of the post.
	assert.ok( /host\.insertBefore\( actions, listsIn\( host \)\[ 0 \] \|\| null \)/.test( fn ) );
	assert.ok( !/host\.appendChild\( actions \)/.test( fn ) );
	assert.ok( !/createElement\( 'dd' \)/.test( fn ) );
	// The reply button is not looked for here at all: DiscussionTools may not
	// have added it yet, and adoptReplyControls brings it into this row
	// whenever it turns up.
	assert.ok( !/replylink/.test( fn ) );

	var render = src.slice( src.indexOf( 'function renderSection' ),
		src.indexOf( 'function containerOf' ) );
	assert.ok( /post\.appendChild\( sec\.heading \)/.test( render ) &&
		/post\.appendChild\( sec\.nodes\[ i \] \)/.test( render ),
		'the card is wrapped around the section, in order' );
	assert.ok( !/removeChild/.test( render ),
		'and nothing of the wiki is removed from the document, which is the ' +
		'whole reason the reply tool still works' );
	// Folding is a class, not a move, for the same reason.
	var fold = src.slice( src.indexOf( 'function hideGroup' ),
		src.indexOf( 'function overflowMenu' ) );
	assert.ok( /className \+= ' cs-folded'/.test( fold ) &&
		!/removeChild|appendChild/.test( fold ) );
} );

t( 'a thread fifteen deep does not end in a column one character wide', function () {
	var src = source();
	var css = styles( src );
	// Measured on Commons:Help desk after the rendering started keeping the
	// wiki's own nesting: dd widths went 76, 48, 28, 0 down the levels, and
	// the words were stacked one letter per line.
	assert.ok( /\.cs-post dd\{margin-left:28px\}/.test( css ) );
	assert.ok( /\.cs-post dd dd dd,[^{]*\{margin-left:0/.test( css ),
		'indent twice and then stop, the way a comment thread does' );
	assert.ok( /dd dd dd\.cs-c/.test( css ) &&
		/padding-left:0;padding-right:0;background:none/.test( css ),
		'and from the third level down there is no bubble either, because a ' +
		'bubble inside a bubble loses its padding at every level' );
	assert.ok( /\.cs-c\{box-sizing:border-box;min-width:0\}/.test( css ) );
} );

t( 'the reply editor reads as part of the post, and its fine print as fine print', function () {
	var src = source();
	var css = styles( src );
	// The editor is inserted inside the comment it answers, which here is a
	// bubble with a radius and a padding, and it arrived squeezed into the
	// corner of one with the signature wrapping beside it.
	assert.ok( /\.cs-c \[class\*=replyWidget\]\{margin:10px 0 2px;width:auto/.test( css ) );
	// The licence notice stays, because that is what a contribution to Commons
	// is. It stops being a paragraph and becomes one grey line.
	assert.ok( /\[class\*=replyWidget-footer\]\{font-size:\.72em!important/.test( css ) );
	assert.ok( /replyWidget-footer\] a\[href\*="Special:Preferences"\]/.test( css ) &&
		/mediawiki\.org"\]\{display:none\}/.test( css ),
		'Preferences and Share feedback about this feature are not part of ' +
		'writing a comment' );
	// And the button that opens it takes its share of the bar.
	assert.ok( /\.cs-opener>\.cs-c-actions \.cs-replybtn\{flex:1 1 0/.test( css ) );
} );

t( 'the reply button is adopted when it appears, not waited for', function () {
	var src = source();
	// Two earlier attempts at this both failed. Waiting for window load was
	// not enough: on Commons:Help desk DiscussionTools initialised after it.
	// Waiting for oo-ui-widget-enabled never waited at all, because that
	// class is in the HTML the server sends. Waiting on mw.dt.pageThreads did
	// work, but a timer in a background tab is throttled to a crawl and the
	// reader was left looking at raw wikitext for as long as it took.
	assert.ok( !/whenDiscussionToolsReady/.test( src ), 'nothing waits now' );
	assert.ok( !/mw\.dt\.pageThreads/.test( src ) );
	var fn = src.slice( src.indexOf( 'function adoptReplyControls' ),
		src.indexOf( 'function closestOf' ) );
	assert.ok( /:not\(\.cs-replybtn\)/.test( fn ),
		'each control is taken once' );
	assert.ok( /row\.appendChild\( host \)/.test( fn ),
		'into the row of the comment it already belonged to' );
	var watch = src.slice( src.indexOf( 'function watchForReplyControls' ),
		src.indexOf( 'function whenLoaded' ) );
	assert.ok( /MutationObserver/.test( watch ) && /observer\.disconnect/.test( watch ),
		'an observer rather than a timer, because a timer in a background tab ' +
		'is throttled, and disconnected so it is not left running' );
	assert.ok( /DT_WATCH_MS = 30000/.test( src ) );
	// And the posts are drawn at DOM ready, with the bar and the rail.
	var boot = src.slice( src.indexOf( 'function startUi' ) );
	assert.ok( /whenReady\([\s\S]{0,160}runContent/.test( boot ) );
	assert.ok( !/whenLoaded\([\s\S]{0,160}runContent/.test( boot ) );
} );

t( 'the top bar is drawn here, not squared out of the skin', function () {
	var src = source();
	var css = styles( src );
	// Measured on this wiki before the bar existed: #left-navigation sat at
	// y 40 with a height of 40, #right-navigation was 112 pixels tall because
	// it had wrapped onto three lines, and the search field had landed on the
	// third. The skin lays that out with absolute positions and fixed tab
	// heights; no padding value squares it.
	assert.ok( /\.cs-hasbar #mw-head,\.cs-hasbar #mw-page-base,\.cs-hasbar #mw-head-base\{[^}]*display:none!important/.test( css ),
		'so the skin header is hidden rather than argued with' );
	assert.ok( /\.cs-topbar\{position:fixed;top:0;left:0;right:0;height:52px/.test( css ) );
	assert.ok( /\.cs-hasbar #content\{border:0!important[^}]*margin-top:60px!important/.test( css ),
		'and the content is pulled up under the bar that replaced it' );

	var fn = src.slice( src.indexOf( 'function buildTopBar' ),
		src.indexOf( 'function pageActionsMenu' ) );
	// Everything is MOVED, so a link another gadget added to any of those
	// menus comes along and keeps working.
	assert.ok( /getElementById\( 'p-search' \)/.test( fn ) &&
		/getElementById\( 'p-personal' \)/.test( fn ) );
	assert.ok( /left\.appendChild\( search \)/.test( fn ) &&
		/right\.appendChild\( accountMenu\( personal \) \)/.test( fn ) );
	assert.ok( !/innerHTML/.test( fn ), 'moved, not rebuilt' );
	// Twelve personal links do not fit in a 52 pixel bar: measured with them
	// all in it, the list was 68 pixels tall and sat eight pixels above the
	// bar. Three stay out, the rest go behind the face.
	assert.ok( /BAR_ITEMS = \[ 'pt-cs-bell', 'pt-cs-feed', 'pt-cs-switch' \]/.test( src ) );
	var acct = src.slice( src.indexOf( 'function accountMenu' ),
		src.indexOf( '// Everything the skin calls a tab' ) );
	assert.ok( /harvestItems\( \[ personal \],\s*\n\s*WHAT\.notifications \? BAR_ITEMS\.concat\( ECHO_ITEMS \) : BAR_ITEMS \)/.test( acct ),
		'and every other entry of the personal menu goes in there, so a link ' +
		'another gadget added is one press away rather than gone' );
	// The links are taken, not the boxes they came in: the skin floats its
	// list items, positions some absolutely and sets inline styles on a few,
	// and inside the menu four entries shared one line while two more were
	// drawn on top of each other.
	var harvest = src.slice( src.indexOf( 'function harvestItems' ),
		src.indexOf( 'function topbarControls' ) );
	assert.ok( /querySelectorAll\( 'li' \)/.test( harvest ) &&
		/list\.appendChild\( item \)/.test( harvest ) );
	assert.ok( /item\.querySelector\( 'a' \)/.test( harvest ),
		'a list item with no link in it is a heading, and headings are ' +
		'furniture in a menu of nine entries' );

	var menu = src.slice( src.indexOf( 'function pageActionsMenu' ),
		src.indexOf( '// The left rail' ) );
	assert.ok( /'left-navigation'/.test( menu ) && /'right-navigation'/.test( menu ),
		'the tabs go behind one button, which is where a feed puts what is ' +
		'about the page you are looking at' );
	assert.ok( /return null/.test( menu ),
		'and a skin with no such menus gets no empty button' );
} );

t( 'every rail item has a glyph, so every label starts in the same place', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function dressRail' ),
		src.indexOf( 'var CSS = [' ) );
	// Measured before this: the labels alternated between 22 and 70 pixels
	// from the left edge depending on whether the id was in the table.
	assert.ok( /RAIL_ICONS\[ id \] \|\|/.test( fn ) && /!RAIL_ICONS\[ id \]/.test( fn ),
		'a known id gets its glyph, everything else gets a dot' );
	assert.ok( /cs-rail-plain/.test( fn ) );
	var css = styles( src );
	assert.ok( /\.cs-rail-icon\{[^}]*width:28px;height:28px/.test( css ),
		'and every one of them is the same size, which is what makes a column' );
	assert.ok( /\.cs-hasbar #mw-panel\{position:fixed;top:52px/.test( css ),
		'the rail starts under the bar' );
} );

t( 'the switch is a switch, in the bar where the account controls are', function () {
	var src = source();
	var css = styles( src );
	// It was a dot against the right edge of the window, collapsed until the
	// pointer happened to land on it, and the person it was built for could
	// not find it at all.
	assert.ok( !/\.cs-toggle\{/.test( css ), 'the corner handle is gone' );
	assert.ok( /\.cs-switch\{[^}]*width:34px/.test( css ) &&
		/\.cs-switch-knob\{/.test( css ) &&
		/\.cs-switch\.cs-on\{background:var\(--cs-blue\)\}/.test( css ),
		'a label, a track and a knob, blue when the social view is on' );
	var fn = src.slice( src.indexOf( 'function buildSwitch' ),
		src.indexOf( 'function toggleSettings' ) );
	assert.ok( /addPortletLink\( 'p-personal'/.test( fn ),
		'in the top bar, beside the other account controls' );
	assert.ok( /off \? 'Classic Commons' : 'Social'/.test( fn ),
		'and it says which of the two views you are in before it is touched' );
	assert.ok( /toggleAll\(\);/.test( fn ) );
	// It is added even when everything is off, or there is no way back.
	assert.ok( /guard\( 'switch', buildSwitch \)/.test( src ) );
	var chrome = src.slice( src.indexOf( 'function runChrome' ),
		src.indexOf( 'function runContent' ) );
	assert.ok( chrome.indexOf( "guard( 'switch'" ) < chrome.indexOf( 'WHAT.likes' ),
		'and before anything else is drawn' );
} );

t( 'it follows the reader into dark mode', function () {
	var src = source();
	var css = styles( src );
	// Both switches: the operating system one, and the day/night preference
	// MediaWiki writes onto <html>. A card left white on a dark page is the
	// failure this avoids.
	assert.ok( /@media \(prefers-color-scheme:dark\)\{\.skin-theme-clientpref-os/.test( css ),
		'the system setting counts only where MediaWiki was told to follow it: ' +
		'the legacy skin puts no theme class on <html> at all, and a bare ' +
		'prefers-color-scheme rule painted a dark panel under a white page' );
	assert.ok( /\.skin-theme-clientpref-night\{--cs-page:#18191a/.test( css ) );
	assert.ok( ( css.match( /var\(--cs-/g ) || [] ).length > 40,
		'everything paints from the variables, or half of it stays light' );
	assert.ok( /@media \(max-width:640px\)/.test( css ),
		'and the feed panel is the full width of a phone' );
} );

t( 'every piece has a switch, and every switch has a label', function () {
	var src = source();
	var keys = lib.PREF_LABELS.map( function ( r ) { return r[ 0 ]; } );
	assert.deepStrictEqual( keys.sort(), Object.keys( lib.DEFAULT_PREFS ).sort(),
		'a preference with no row in the panel is a setting nobody can reach' );
	lib.PREF_LABELS.forEach( function ( row ) {
		assert.ok( row[ 1 ].length > 8, 'the label says what it draws' );
	} );
	assert.ok( !/'Social layer: on'/.test( src ) );
} );

t( 'the way back on is reachable when everything is off', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function addPortlets' ),
		src.indexOf( '/* -------------------------------------------------------- the chrome */' ) );
	assert.ok( /if \( WHAT\.feed \) \{/.test( fn ),
		'a menu entry for a feature somebody switched off is the script ' +
		'arguing with them' );
	assert.ok( fn.indexOf( 't-cs-settings' ) > 0 &&
		!/if \( [^)]*everythingOff[^)]*\) \{\s*return/.test( fn ),
		'but the settings link is added unconditionally, or the switch is one ' +
		'you cannot reach' );
} );

t( 'a feature that throws takes only itself down', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function paintEarly' ),
		src.indexOf( 'function whenReady' ) ) +
		src.slice( src.indexOf( 'function startUi' ) );
	assert.strictEqual( ( fn.match( /guard\( '/g ) || [] ).length, 19,
		'the paint, the chrome and the content phases, and inside them the ' +
		'switch, likes, the Echo badges, the rail, the top bar, the profile, ' +
		'the talk rendering, the subscriptions and the file page' );
	assert.ok( /catch \( e \)/.test(
		src.slice( src.indexOf( 'function guard' ), src.indexOf( 'function run()' ) ) ),
		'a rendering is never worth a broken page' );
} );

t( 'it is built out of the palette of a feed, and says so once', function () {
	var src = source();
	var css = styles( src );
	assert.ok( /--cs-blue:#1877F2/.test( css ) );
	assert.ok( /--cs-bubble:#f0f2f5/.test( css ) );
	assert.ok( /\.cs-c\{[^}]*border-radius:18px/.test( css ),
		'the bubble is the one shape copied exactly rather than approximated, ' +
		'and it is painted onto the wiki\'s own element' );
	assert.ok( /\.cs-feedpage #content/.test( css ) );
	assert.ok( /root\.className \+= ' cs-feedpage cs-hasbar'/.test( src ),
		'the skin goes on every page, or the switch says Social while three ' +
		'pages out of four disagree with it' );
	// One card around the whole content, rather than around the shapes this
	// file happened to know the names of: everything else, which is most of
	// Special:, was left on the grey ground looking like old Commons.
	assert.ok( /cs-cardpage/.test( src ) &&
		/\.cs-cardpage #mw-content-text\{background:var\(--cs-card\)/.test( css ),
		'and a page with no posts on it becomes one card instead of many' );
	assert.ok( /WHAT\.timeline \|\| WHAT\.file \? '' : ' cs-cardpage'/.test( src ),
		'except the two page shapes that already carry their own cards' );
	assert.ok( /\.cs-plainpage #mw-content-text\{max-width:1200px\}/.test( css ),
		'a gallery and a category table were not written for 700 pixels' );
} );

t( 'the words are the words of a feed, everywhere', function () {
	var src = source();
	var ui = src.slice( src.indexOf( 'function buildProfileCard' ) );
	assert.ok( !/'Subscribe'|'Unsubscribe'|'Thank'|'Send thanks'|'Uploads'|'Activity'/.test( ui ),
		'no Commons word left in a label' );
	assert.ok( /'Follow'/.test( src ) && /'Following'/.test( src ) );
	assert.ok( /'Photos'/.test( src ) && /'Timeline'/.test( src ) );
	assert.ok( /'likes received'/.test( src ) );
	assert.ok( /'Comment'/.test( src ), 'Reply is Comment on the bar' );
	assert.ok( /'Write a comment\.\.\.'/.test( src ), 'and there is a box to do it in' );
	assert.ok( /labels\[ i \]\.textContent = word/.test( src ) &&
		/isOpener \? 'Comment' : 'Reply'/.test( src ),
		"DiscussionTools' own button is relabelled rather than replaced, and " +
		'with the word for what it does here' );
} );

t( 'a thread opens on its last few comments', function () {
	var src = source();
	assert.ok( /COMMENTS_SHOWN = 3/.test( src ) );
	assert.ok( /View ' \+ hidden \+ ' previous '/.test( src ),
		'and the rest are one click away, named by how many they are' );
	var fn = src.slice( src.indexOf( 'function moreCommentsButton' ),
		src.indexOf( 'function commentJumpButton' ) );
	assert.ok( /cs-folded/.test( fn ) && /removeChild\( b \)/.test( fn ),
		'pressing it opens them all and takes the button away' );
	assert.ok( /setHidden\( closed\[ i \], false \)/.test( fn ),
		'and folding is a class on the wiki\'s own element, not a move' );
} );

t( 'share copies a link and sends nothing anywhere', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function shareButton' ),
		src.indexOf( 'function adoptSubscribeButton' ) );
	assert.ok( /navigator\.clipboard/.test( fn ) && /window\.prompt/.test( fn ),
		'clipboard where there is one, a box to copy from where there is not' );
	assert.ok( !/api\./.test( fn ), 'nothing is posted, to anywhere' );
	assert.ok( /location\.origin/.test( fn ) && /'#' \+ commentId/.test( fn ),
		'and what it copies is the anchor the wiki already has' );
} );

t( 'the anchor of a comment comes off the signature marker', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function commentIdIn' ),
		src.indexOf( 'function renderSection' ) );
	// Measured on Commons:Village pump: 84 data-mw-comment-sig markers, and
	// the handful of data-mw-comment-start spans on the page belonged to
	// headings. Reading the wrong attribute left Share off every post.
	assert.ok( /data-mw-comment-sig/.test( fn ) );
	assert.ok( !/data-mw-comment-start/.test( fn ) );
} );

t( 'a talk page cannot push a comment off the screen', function () {
	var src = source();
	var css = styles( src );
	// All three were seen on User talk:Wilfredor: a barnstar table ran past
	// the right edge of the window, a floated figure left a screen of blank
	// space, and a long URL in a signature widened the card.
	assert.ok( /\.cs-c table\{max-width:100%;display:block;overflow-x:auto\}/.test( css ) );
	assert.ok( /\.cs-c::after\{content:"";display:block;clear:both\}/.test( css ) );
	assert.ok( /\.cs-c\{[^}]*overflow-wrap:anywhere/.test( css ),
		'a comment holds whatever somebody pasted into it' );
	assert.ok( /\.cs-c img\{max-width:100%/.test( css ) );
} );

t( 'a long post is folded, and only when there is something under the fold', function () {
	assert.strictEqual( lib.needsMore( 900, 340 ), true );
	assert.strictEqual( lib.needsMore( 350, 340 ), false,
		'ten pixels more is not a See more, it is a button that does nothing' );
	assert.strictEqual( lib.needsMore( 340, 340 ), false );
	var src = source();
	var fn = src.slice( src.indexOf( 'function foldLongPosts' ),
		src.indexOf( 'function topicBar' ) );
	assert.ok( /scrollHeight, body\.clientHeight/.test( fn ),
		'measured after the card is in the document, because nothing has a ' +
		'height before that' );
	assert.ok( /replace\( ' cs-clamp', '' \)/.test( fn ),
		'and a post that fits loses the clamp rather than keeping a fade over ' +
		'nothing' );
} );

t( 'commenting on a post answers the post, not whoever spoke last', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function openerReplyButton' ),
		src.indexOf( 'function commentJumpButton' ) );
	// The first version pressed the last reply button in the thread, so on a
	// long argument the new comment landed indented under somebody else's
	// reply fifteen levels down. The button to press is the one on the
	// opening comment: on a wiki that is a reply at the first level, which is
	// what a top level comment on a post is.
	assert.ok( /post\.querySelector\( '\.cs-opener' \)/.test( fn ) );
	assert.ok( !/buttons\[ buttons\.length - 1 \]/.test( src ),
		'nothing presses the last one any more' );
	assert.ok( /action: 'edit', section: 'new'/.test( fn ),
		'and with no reply tool on the page, the wiki\'s own new section form' );
	// The composer and the bar both do that one thing.
	assert.ok( ( src.match( /commentOnPost\( post \)/g ) || [] ).length >= 2,
		'the bar button and the box at the foot both do that one thing' );
	// And the words: a post is commented on, a person is replied to.
	var label = src.slice( src.indexOf( 'function relabelReply' ),
		src.indexOf( 'function shareButton' ) );
	assert.ok( /isOpener \? 'Comment' : 'Reply'/.test( label ) );
} );

t( 'a profile shows what the community decided, not only what was counted', function () {
	var src = source();
	var css = styles( src );
	var fn = src.slice( src.indexOf( 'function loadBadges' ),
		src.indexOf( 'function badgeRow' ) );
	// Quality image, valued image, featured picture: three assessments made by
	// vote, each filing the picture into a category whose count is public.
	assert.strictEqual( ( fn.match( /api\.get\(/g ) || [] ).length, 1,
		'one request for all three' );
	assert.ok( /prop: 'categoryinfo'/.test( fn ) );
	assert.ok( /Category:Quality images by/.test( fn ) &&
		/Category:Valued images by/.test( fn ) &&
		/Category:Featured pictures by/.test( fn ) );
	// Commons names these two different ways and the third is the odd one:
	// seen on a real file page, featured pictures are filed under "Featured
	// pictures by User:Name", with the prefix, which is why that badge never
	// appeared. Both spellings are asked for, and the badge is the assessment
	// rather than the category, so it is said once even if both exist.
	assert.ok( /Category:Featured pictures by User:/.test( fn ) );
	assert.ok( /seen\[ what \]/.test( fn ) );
	assert.ok( /page\.missing !== undefined \|\| !n/.test( fn ),
		'a category that does not exist is not a badge of zero' );
	assert.ok( /return \[\];/.test( fn ),
		'and a profile that would not draw because a category was missing is ' +
		'a bug, so the failure answers with nothing' );
	assert.ok( /\.cs-badge\{/.test( css ) );
} );

t( 'the pieces every page still had: categories, tables, licences', function () {
	var src = source();
	var css = styles( src );
	// The bar of categories at the foot of a page is on a talk page, a file
	// page and a category alike, and it was a bordered box of blue links on
	// all three.
	assert.ok( /\.cs-feedpage #catlinks\{background:var\(--cs-card\)!important/.test( css ) );
	assert.ok( /\.cs-feedpage #catlinks li a\{[^}]*border-radius:16px/.test( css ),
		'the same chips the rest of this uses' );
	// A table with a border on every cell of it.
	assert.ok( /table\.wikitable\{border:0!important/.test( css ) &&
		/box-shadow:0 0 0 1px var\(--cs-line\)/.test( css ),
		'one hairline round the whole of it instead' );
	// What a file page says about a photograph: a label and a value.
	assert.ok( /table\.fileinfotpl-type-information td:first-child,/.test( css ) &&
		/text-transform:uppercase/.test( css ) );
	assert.ok( /\.cs-plainpage \.licensetpl/.test( css ) &&
		/table\.layouttemplate\{' \+\s*\n?\s*'?border:0!important|layouttemplate\{/.test( css ),
		'and the licence, which is a box inside a box inside a box' );
	assert.ok( /\.cs-feedpage \.mw-changeslist-legend\{/.test( css ) );
} );

t( 'a name is a person, and hovering one says who', function () {
	var src = source();
	var css = styles( src );
	var fn = src.slice( src.indexOf( 'function watchUserLinks' ),
		src.indexOf( 'function closestLink' ) );
	// It costs nothing until somebody hovers, and nothing at all the second
	// time they hover the same person: it is the profile card's own query,
	// out of the profile card's own ten minute cache.
	assert.ok( !/api\./.test( fn ), 'the watching itself asks for nothing' );
	assert.ok( /HOVER_DELAY/.test( fn ) && /HOVER_DELAY = 450/.test( src ),
		'and not on the first pixel: a pointer crossing a line of text passes ' +
		'over three names on its way somewhere else' );
	assert.ok( /HOVER_GRACE/.test( fn ),
		'with a grace period, because the pointer has to cross the gap ' +
		'between the word and the card to reach the card' );
	var show = src.slice( src.indexOf( 'function showHoverCard' ),
		src.indexOf( 'function drawHoverCard' ) );
	assert.ok( /loadProfile\( name \)/.test( show ), 'the same query as the profile' );
	assert.ok( /hoverFor !== name/.test( show ),
		'and an answer for a name the pointer has already left is dropped' );
	assert.ok( /window\.innerWidth - HOVER_WIDTH/.test( show ),
		'never off the side of the window' );
	assert.ok( /\.cs-hovercard\{position:absolute/.test( css ) );
} );

t( 'a diff reads like a review and a search result like a card', function () {
	var src = source();
	var css = styles( src );
	// A diff is the most read screen on a wiki after an article and it was
	// still a bordered table of monospace with two grey headers.
	assert.ok( /\.cs-diff \.diff-addedline\{background:rgba\(26,127,55/.test( css ) &&
		/\.cs-diff \.diff-deletedline\{background:rgba\(179,38,30/.test( css ) );
	assert.ok( /\.cs-diff ins\.diffchange\{/.test( css ) &&
		/\.cs-diff del\.diffchange\{/.test( css ),
		'and the changed words inside a line are picked out rather than the ' +
		'whole line shouted' );
	var fn = src.slice( src.indexOf( 'function enhanceDiff' ),
		src.indexOf( '/* ------------------------------------------------------- a timeline */' ) );
	assert.ok( /\.diff-otitle, \.diff-ntitle/.test( fn ) && /mw-userlink/.test( fn ),
		'a face on each of the two headers' );
	assert.ok( !/removeChild|innerHTML/.test( fn ) );
	assert.strictEqual( lib.plan( { ns: 4, action: 'view', diff: 123 } ).diff, true );
	assert.strictEqual( lib.plan( { ns: 4, action: 'view' } ).diff, false );

	// A search for a photograph, on a site made of photographs.
	assert.ok( /\.cs-feedpage \.searchResultImage img\{width:96px/.test( css ) );
	// The picture and the text are inside one wrapper, so that is the row and
	// the item around it is just the card: a flex row on the item left the
	// wrapper 949 pixels wide inside a card of 509 and the text ran out.
	assert.ok( /\.cs-feedpage li\.mw-search-result\{display:block/.test( css ) );
	assert.ok( /\.cs-feedpage \.searchResultImage\{display:flex!important/.test( css ) );
	assert.ok( /searchmatch\{background:rgba\(24,119,242/.test( css ),
		'and the words that matched are marked in the blue of this view' );
} );

t( 'it fits a phone', function () {
	var src = source();
	var css = styles( src );
	// The rail is a column a phone has no room for, the feed is the whole
	// width, and two pictures fit across instead of four.
	assert.ok( /@media \(max-width:768px\)\{\.cs-hasbar #mw-panel\{display:none\}/.test( css ) );
	assert.ok( /\.cs-feedpage ul\.gallery\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/.test( css ) );
	assert.ok( /\.cs-switch-label\{display:none\}/.test( css ),
		'and the switch keeps its knob when there is no room for its name' );
} );

t( 'a history, a watchlist and a list of contributions are one timeline', function () {
	var src = source();
	var css = styles( src );
	var fn = src.slice( src.indexOf( 'function enhanceTimeline' ),
		src.indexOf( '/* -------------------------------------------------- a wall of files */' ) );
	// These were the last screens here that still looked like 2010, and they
	// are where the profile's own Timeline and Photos links land.
	assert.ok( /ul\.mw-contributions-list li/.test( fn ) &&
		/\.mw-changeslist li/.test( fn ) );
	assert.ok( /mw-userlink/.test( fn ) && /mw-contributions-title/.test( fn ),
		'on a history the face is whoever made the change, on somebody\'s own ' +
		'contributions it is the page that was changed' );
	assert.ok( !/removeChild|innerHTML/.test( fn ), 'nothing is rebuilt' );
	// A page called "User:Wilfredor/commons-social.js" is not a person called
	// U: every row of a contributions list had the same letter on it.
	assert.strictEqual( lib.withoutNamespace( 'User:Wilfredor/commons-social.js' ),
		'commons-social.js' );
	assert.strictEqual( lib.withoutNamespace( 'Commons:Village pump' ),
		'Village pump' );
	assert.strictEqual( lib.withoutNamespace( 'Cats' ), 'Cats' );
	assert.strictEqual( lib.withoutNamespace( '' ), '?' );
	assert.ok( /\.cs-feedpage \.cs-row-item\{[^}]*background:var\(--cs-card\)/.test( css ) );
	assert.ok( /mw-plusminus-pos\{color:#1a7f37\}/.test( css ),
		'and the bytes gained and lost are pills, not bare numbers' );
	// Special:ListFiles is the Photos tab of a profile and it arrives without
	// a single photograph in it: a date, a name, a size and a description.
	var photos = src.slice( src.indexOf( 'function showPhotosInList' ),
		src.indexOf( '/* -------------------------------------------------- a wall of files */' ) );
	assert.strictEqual( ( photos.match( /api\.get\(/g ) || [] ).length, 1,
		'one request brings the pictures for the whole page' );
	assert.ok( /titles\.length < 50/.test( photos ),
		'fifty at a time, which is what prop=imageinfo takes' );
	assert.ok( /a\[title\^="File:"\]/.test( photos ) );
	// And not at all where the table already has a thumbnail column: it does,
	// it was simply empty until the pictures in it had loaded, and asking for
	// fifty more of the same pictures put two copies in every row.
	assert.ok( /TablePager_col_thumb img' \) \) \{\s*\n\s*return;/.test( photos ) );
	assert.ok( /\.cs-list-shot,[^{]*\{[^}]*object-fit:cover/.test( css ),
		'and the column the table already has gets the same square crop' );
	// The pages this applies to are named in one place.
	assert.ok( /TIMELINE_PAGES = \[ 'Contributions', 'Listfiles', 'Watchlist'/.test( src ) );
	assert.strictEqual( lib.plan( { ns: 6, action: 'history' } ).timeline, true );
	assert.strictEqual(
		lib.plan( { ns: -1, action: 'view', special: 'Contributions' } ).timeline, true );
	assert.strictEqual(
		lib.plan( { ns: -1, action: 'view', special: 'Preferences' } ).timeline, false );
} );

t( 'a category is a wall of pictures and a file page is a photograph', function () {
	var src = source();
	var css = styles( src );
	// MediaWiki draws a category as a list of bordered boxes with a caption
	// under each. Square tiles, no borders, no boxes.
	assert.ok( /\.cs-feedpage ul\.gallery\{display:grid!important/.test( css ),
		'with !important, because this stylesheet goes into the head before ' +
		"the document is ready and MediaWiki's own gallery styles load after " +
		'it and win every tie: measured, the grid came back as display:block' );
	assert.ok( /grid-template-columns:repeat\(auto-fill,minmax\(180px,1fr\)\)/.test( css ) );
	assert.ok( /\.cs-feedpage ul\.gallery \.thumb img\{width:100%;height:100%;' \+\s*\n?\s*'?object-fit:cover/.test( css ) ||
		/object-fit:cover/.test( css ), 'the tile is filled, not letterboxed' );
	assert.ok( /gallerytext \.galleryfilename\{display:block/.test( css ),
		'the file name stays, because on Commons it is information, and it ' +
		'gets a line of its own: the container has its font size set to zero ' +
		'to hide the pixels and the megabytes, so a max-height in em on it ' +
		'was a max-height of nothing' );
	assert.ok( !/gallerytext\{[^}]*max-height/.test( css ) );
	// A sharper thumbnail has to be a width the servers will actually serve.
	// Rewriting the URL to 320 made EVERY PICTURE ON THE PAGE go blank:
	// tested against the live thumbnailer on a 5628 pixel wide file, 120 and
	// 250 loaded and 320 and 400 did not.
	assert.strictEqual(
		lib.widestInSrcset( '//a/120px-x.jpg 1x, //a/180px-x.jpg 1.5x, //a/250px-x.jpg 2x' ),
		'//a/250px-x.jpg' );
	assert.strictEqual( lib.widestInSrcset( '' ), null );
	assert.strictEqual( lib.widestInSrcset( null ), null );
	var sharp = src.slice( src.indexOf( 'function sharpenGallery' ),
		src.indexOf( '/* ------------------------------------------------------ a photograph */' ) );
	assert.ok( !/atWidth/.test( sharp ), 'no width is invented any more' );
	assert.ok( /widestInSrcset/.test( sharp ) );
	assert.ok( /addEventListener\( 'error'/.test( sharp ),
		'and if it fails anyway the original goes back' );
	// Subcategories as chips rather than bullets.
	// A chip for a plain link, and not inside an album card, where the rule
	// was painting a grey pill behind the name.
	assert.ok( /li:not\(\.cs-album\) a[^{]*\{[^}]*border-radius:16px/.test( css ) );

	// The file page: the picture on a ground of its own with a row under it.
	var fn = src.slice( src.indexOf( 'function enhanceFilePage' ),
		src.indexOf( 'function photoLikeButton' ) );
	assert.ok( /\.fullImageLink, \.fullMedia/.test( fn ) &&
		/shell\.className \+= ' cs-photo'/.test( fn ),
		'decorated where it is, like everything else here' );
	assert.ok( /cs-photo-actions/.test( fn ) && /fullSizeLink/.test( fn ) );
	// prefs.likes, not WHAT.likes: the second answers "is this a page with
	// revisions on it", which a file page is not, and the Like button went
	// missing from every photograph because of it.
	assert.ok( /if \( prefs\.likes && CONF\.wgUserName \)/.test( fn ) );
	assert.ok( /\.cs-photo\{background:#18191a!important/.test( css ) );
	// Liking a photograph is thanking whoever uploaded it: the first revision
	// of its page. One request, on the press.
	var like = src.slice( src.indexOf( 'function photoLikeButton' ),
		src.indexOf( 'function photoShareButton' ) );
	assert.ok( /rvdir: 'newer'/.test( like ) && /rvlimit: 1/.test( like ) );
	assert.ok( /sendLike\( rev\.revid, b \)/.test( like ) );
	assert.strictEqual( ( like.match( /api\.get\(/g ) || [] ).length, 1 );
	// And it is a page shape of its own, decided in the one place that decides.
	assert.strictEqual( lib.plan( { ns: 6, action: 'view', title: 'X.jpg' } ).file, true );
	assert.strictEqual( lib.plan( { ns: 6, action: 'history', title: 'X.jpg' } ).file, false );
	assert.strictEqual( lib.plan( { ns: 0, action: 'view', title: 'X' } ).file, false );
} );

t( 'a set of subcategories is a set of albums, and it costs nothing', function () {
	// "Contains 0 subcategories, 0 pages, and 74 files" is already in the page,
	// on the span the software puts after each link. Nothing is asked for.
	assert.strictEqual(
		lib.albumCount( 'Contains 0 subcategories, 0 pages, and 74 files' ),
		'74 photos' );
	assert.strictEqual(
		lib.albumCount( 'Contains 3 subcategories, 0 pages, and 12 files' ),
		'12 photos \u00b7 3 albums' );
	assert.strictEqual(
		lib.albumCount( 'Contains 1 subcategory, 0 pages, and 1 file' ),
		'1 photo \u00b7 1 album', 'one of something is not ones' );

	// The repetition on that page is between the SIBLINGS, not between a child
	// and its parent: all 127 albums of Category:Files of Wilfredor by Subject
	// end in "by Wilfredor" and the parent is called something else.
	var names = [ '80s atmosphere by Wilfredor', 'Aerial photographs by Wilfredor',
		'Alleyway by Wilfredor', 'Autumn by Wilfredor' ];
	assert.strictEqual( lib.commonTail( names ), 2 );
	assert.strictEqual( lib.dropTail( names[ 0 ], 2 ), '80s atmosphere' );
	assert.strictEqual( lib.commonTail( [ 'Cats', 'Dogs of Rome', 'Birds' ] ), 0,
		'nothing shared, nothing dropped' );
	assert.strictEqual( lib.commonTail( [ 'A by X', 'B by X' ] ), 0,
		'two names are not a pattern' );
	assert.strictEqual( lib.dropTail( 'by Wilfredor', 2 ), 'by Wilfredor',
		'and a name is never dropped to nothing' );
	assert.strictEqual(
		lib.albumCount( 'Contains 0 subcategories, 0 pages, and 0 files' ), 'Empty' );
	assert.strictEqual( lib.albumCount( '(74 F)' ), 'Empty',
		'the bracket alone says nothing this can use, and it says so' );
	assert.strictEqual( lib.albumCount( undefined ), 'Empty' );

	// "Museums by Wilfredor" holding "BMW Museum by Wilfredor" and twenty more
	// like it: the last words are the same on every card and they are the
	// words of the page the reader is already on.
	assert.strictEqual(
		lib.shortAlbumName( 'BMW Museum by Wilfredor', 'Museums by Wilfredor' ),
		'BMW Museum' );
	assert.strictEqual(
		lib.shortAlbumName( 'Science Museum', 'Museums by Wilfredor' ),
		'Science Museum', 'nothing shared, nothing stripped' );
	assert.strictEqual( lib.shortAlbumName( 'Roman Museum', 'City Museum' ),
		'Roman Museum', 'one shared word is a coincidence, not a pattern' );
	assert.strictEqual( lib.shortAlbumName( 'by Wilfredor', 'by Wilfredor' ),
		'by Wilfredor', 'and a name is never stripped to nothing' );

	var src = source();
	var fn = src.slice( src.indexOf( 'function albumGrid' ),
		src.indexOf( 'function shortAlbumName' ) );
	assert.ok( !/api\./.test( fn ), 'no request is made for a category page' );
	// The first version built a grid of its own and hid the list. On
	// Category:Files of Wilfredor by Subject that broke two things at once:
	// the triangle that expands a subcategory stopped working, because the
	// tree it belongs to was hidden, and every card came out blank, because
	// the first <a> in one of those items is the expander, an anchor with no
	// text and no href.
	assert.ok( !/cs-albums/.test( src ), 'nothing is rebuilt' );
	assert.ok( !/lists\[ j \]\.className \+= ' cs-hidden'/.test( src ),
		'and the list is not hidden any more' );
	var card = src.slice( src.indexOf( 'function decorateAlbum' ),
		src.indexOf( 'function shortAlbumName' ) );
	assert.ok( /a\[href\*="\/wiki\/Category:"\]/.test( card ),
		'the category link, not the expander' );
	assert.ok( /!String\( link\.textContent \|\| '' \)\.replace/.test( card ),
		'and an item with no text in that link is not an album' );
	assert.ok( !/CategoryTreeToggle|CategoryTreeChildren/.test( card ),
		'the expander and what it opens are not touched at all' );
	var css = styles( src );
	assert.ok( /display:contents!important/.test( css ) &&
		/\.cs-feedpage \.mw-category-group/.test( css ),
		'the list items become the grid items where they stand' );
	// The card shape is on the wiki's own list item, not on a class added at
	// DOM ready: otherwise the first paint is a bulleted list and the cards
	// arrive a moment later, which is old Commons showing through.
	assert.ok( /\.cs-feedpage \.mw-category li\{list-style:none!important/.test( css ) );
		assert.strictEqual( lib.plan( { ns: 14, action: 'view', title: 'X' } ).category, true );
} );

t( 'a file page does not shout everything it knows at once', function () {
	var src = source();
	var css = styles( src );
	var fn = src.slice( src.indexOf( 'function foldFileDetails' ),
		src.indexOf( 'function headingBefore' ) );
	// The three blocks at the foot of every file page, each a table somebody
	// reads once in a hundred visits.
	assert.ok( /mw-imagepage-section-filehistory/.test( fn ) &&
		/mw-imagepage-section-linkstoimage/.test( fn ) &&
		/mw-imagepage-section-metadata/.test( fn ),
		'and the EXIF block is that div, not the table class this first ' +
		'looked for, which left the whole section open' );
	assert.ok( /versions of this file/.test( fn ) && /'Used on '/.test( fn ),
		'and the line that replaces each one says what is behind it' );
	var fold = src.slice( src.indexOf( 'function foldSection' ),
		src.indexOf( 'function rowCount' ) );
	assert.ok( /cs-hidden/.test( fold ) && !/removeChild/.test( fold ),
		'hidden, not emptied: everything a file page knows is still on it' );
	// Two lines of the wiki that say nothing a reader needs.
	assert.ok( /\.cs-feedpage \.mw-imagepage-upload-links\{display:none\}/.test( css ) );
	assert.ok( /\.cs-feedpage \.mw-category-group h3\{display:none\}/.test( css ),
		'and the letters of the alphabet a category is grouped under' );
	// The name of the file is the page title: the photograph does not repeat it.
	var photo = src.slice( src.indexOf( 'function enhanceFilePage' ),
		src.indexOf( 'function photoLikeButton' ) );
	assert.ok( !/cs-photo-name/.test( photo ) );
} );

t( 'the empty half of the window holds what a reader keeps scrolling back for', function () {
	var src = source();
	var css = styles( src );
	var fn = src.slice( src.indexOf( 'function buildSideRail' ),
		src.indexOf( '// The table of contents' ) );
	// A feed has a right hand column and a wiki has no chat list to put in it.
	assert.ok( /topics' \) \+ ' on this page'/.test( fn ) &&
		/aboutCard\( aboutNodes \)/.test( fn ),
		'what is on this page, and what this page is' );
	assert.ok( /scrollIntoView/.test( fn ) );
	// The heading element also holds DiscussionTools' section bar and the edit
	// link, and reading its textContent gave "SubscribeDuplicates/redundant
	// Latest comment: 7 days ago18 comments8 pe" in the column of topics.
	var title = src.slice( src.indexOf( 'function headingText' ),
		src.indexOf( 'function buildSideRail' ) );
	assert.ok( /cloneNode\( true \)/.test( title ) &&
		/ext-discussiontools-init-section-bar/.test( title ) &&
		/mw-editsection/.test( title ) );
	assert.ok( ( src.match( /headingText\( posts\[ i \] \)/g ) || [] ).length === 2,
		'the column and the one line control read it the same way' );
	assert.ok( /SIDE_RAIL_MIN = 1180/.test( src ) &&
		/window\.innerWidth >= SIDE_RAIL_MIN/.test( src ),
		'and only where there is room for it' );
	assert.ok( /@media \(max-width:1179px\)\{\.cs-side\{display:none\}\}/.test( css ) &&
		/@media \(min-width:1180px\)\{\.cs-topics\{display:none\}/.test( css ),
		'one or the other, never both' );
	assert.ok( /\.cs-has-side #content\{padding-right:330px\}/.test( css ),
		'and the feed moves over to make room for it, but only on a page that ' +
		'actually has one: the rule applied to every wide page before, so a ' +
		'category, a file page and a list of changes each had 330 pixels of ' +
		'nothing down the right hand side' );
	assert.ok( /className \+= ' cs-has-side'/.test( src ) );
	// The About card can only live in one place, so it is not built twice.
	assert.ok( /\} else if \( sections\.before && sections\.before\.length \)/.test( src ) );
} );

t( 'the table of contents becomes one line', function () {
	var src = source();
	var css = styles( src );
	assert.ok( /\.cs-feedpage \.toc,/.test( css ) && /#toc/.test( css ),
		'thirty rows of links above the first thing anybody came to read' );
	assert.ok( /\.cs-feedpage #siteSub/.test( css ) );
	assert.ok( /\.cs-feedpage #mw-content-text\{max-width:700px/.test( css ),
		'and the conversation is a column, not the width of the window' );
	var fn = src.slice( src.indexOf( 'function topicBar' ),
		src.indexOf( '// "View 9 previous comments"' ) );
	assert.ok( /scrollIntoView/.test( fn ) && /posts\.length \+ ' ' \+/.test( fn ),
		'it says how many topics there are and jumps to one' );
} );

t( 'the preamble of a discussion page is folded, not discarded', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function aboutCard' ),
		src.indexOf( 'function listsIn' ) );
	// The rules of a page are not noise, they are read once. So they are put
	// behind one line rather than removed, and opening it puts every box back.
	assert.ok( /cs-hidden/.test( fn ) && /'Show'/.test( fn ) && /'Hide'/.test( fn ) );
	// And the rule that closes it: it went missing once in a rewrite of the
	// stylesheet and the whole preamble sat open at the top of the feed.
	assert.ok( /\.cs-hidden\{display:none\}/.test( styles( src ) ) );
	assert.ok( /body\.appendChild\( nodes\[ i \] \)/.test( fn ),
		'the nodes are moved into the card, not dropped' );
	var walk = src.slice( src.indexOf( 'function sectionsOf' ),
		src.indexOf( 'function aboutCard' ) );
	assert.ok( /out\.before = before/.test( walk ),
		'and what sits above the first topic is collected rather than skipped' );
} );

t( 'the inbox asks for the model, because there is no text format', function () {
	var src = source();
	// The live API answered badvalue for notformat=text and the panel came up
	// empty. The valid values are flyout, html, model and special.
	assert.ok( /notformat: 'model'/.test( src ) );
	assert.ok( !/notformat: 'text'/.test( src ) );
	assert.ok( /notificationLine\( n \)/.test( src ),
		'and the sentence is written here rather than taken from Echo, which ' +
		'is the whole point of the vocabulary' );
} );

t( 'the wikitext escapes the deploy tool needs are not defeated here', function () {
	var src = source();
	// A .js page on Commons is parsed for wikitext. The category on line one is
	// deliberate and handled by upload_fpc_scripts.py; a second one would be
	// this script filing itself somewhere it does not belong.
	assert.strictEqual( ( src.match( /\[\[Category:/g ) || [] ).length, 1 );
	assert.ok( /^\/\/ \[\[Category:User scripts by Wilfredor\|commons-social\]\] <nowiki>/.test( src ) );
	assert.ok( /\/\/ <\/nowiki>\s*$/.test( src ) );
	assert.ok( !/~~~~/.test( src ), 'no signature to be substituted on save' );
} );

Promise.all( pending ).then( function () {
	console.log( '\n' + passed + ' assertion groups passed' );
}, function ( e ) {
	console.error( e );
	process.exit( 1 );
} );
