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
function t( name, fn ) {
	fn();
	passed++;
	console.log( '  ok  ' + name );
}

function source() {
	return fs.readFileSync( SOURCE, 'utf8' );
}

/* ------------------------------------------------ what it writes, and when */

t( 'a like is the only write in the file', function () {
	var src = source();
	assert.strictEqual( ( src.match( /postWithToken\(/g ) || [] ).length, 1,
		'one write site' );
	assert.ok( /action: 'thank'/.test( src ),
		'and it is Extension:Thanks, not an edit of our own' );
	assert.ok( !/action: 'move'|action: 'delete'|action: 'upload'/.test( src ),
		'nothing here moves, deletes or uploads' );
	// action=edit appears once, as a link to the ordinary new section form,
	// which is a page the reader then has to press save on themselves.
	src.split( '\n' ).forEach( function ( line ) {
		if ( /action: 'edit'/.test( line ) ) {
			assert.ok( /pageUrl\(|'User talk:'/.test( line ),
				'action=edit only ever builds a URL: ' + line.trim() );
		}
	} );
	assert.ok( !/api\.post\(/.test( src ),
		'and no post that goes round the token' );
} );

t( 'a like asks first, because a thank cannot be taken back', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function likeRevision' ),
		src.indexOf( 'function likeButton' ) );
	assert.ok( /OO\.ui\.confirm/.test( fn ), 'it confirms' );
	assert.ok( /cannot be undone/.test( fn ),
		'in those words, since the button looks like one people press without ' +
		'reading' );
	assert.ok( fn.indexOf( 'OO.ui.confirm' ) < fn.indexOf( 'postWithToken' ),
		'and the confirm comes before the request, not after it' );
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

t( 'rendering a talk page costs nothing', function () {
	var src = source();
	var block = src.slice( src.indexOf( '/* ------------------------------------------------- talk as a thread */' ),
		src.indexOf( '/* ----------------------------------------------------------- the feed */' ) );
	assert.ok( block.length > 2000, 'the slice really is the talk section' );
	assert.ok( !/api\.get|api\.post/.test( block ),
		'the thread is read out of HTML the page already sent' );
} );

t( 'a profile is one request, and none at all inside ten minutes', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function loadProfile' ),
		src.indexOf( 'function enhanceProfile' ) );
	assert.strictEqual( ( fn.match( /api\.get\(/g ) || [] ).length, 1,
		'users, allimages and logevents answer in the same query' );
	assert.ok( /list: 'users\|allimages\|logevents'/.test( fn ) );
	assert.ok( /cacheFresh\( cached, Date\.now\(\), PROFILE_TTL \)/.test( fn ) );
	assert.strictEqual( lib.PROFILE_TTL, 10 * 60 * 1000 );
} );

t( 'the feed asks for every followed account at once', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function loadFeed' ),
		src.indexOf( 'function withThumbnails' ) );
	assert.ok( /ucuser: names\.join\( '\|' \)/.test( fn ),
		'forty people cost what one costs' );
	assert.ok( /cacheFresh\( cached, Date\.now\(\), FEED_TTL \)/.test( fn ),
		'and reopening the panel costs nothing while the answer is fresh' );
	assert.strictEqual( lib.MAX_FOLLOWS, 50,
		'fifty is what list=usercontribs takes from an ordinary account' );
} );

t( 'a cache entry from the future is stale, not eternal', function () {
	var now = 1000000;
	assert.strictEqual( lib.cacheFresh( { at: now - 1000 }, now, 5000 ), true );
	assert.strictEqual( lib.cacheFresh( { at: now - 9000 }, now, 5000 ), false );
	// A clock that was corrected backwards would otherwise pin the feed to one
	// answer for as long as the tab stayed open.
	assert.strictEqual( lib.cacheFresh( { at: now + 90000000 }, now, 5000 ), false );
	assert.strictEqual( lib.cacheFresh( null, now, 5000 ), false );
	assert.strictEqual( lib.cacheFresh( {}, now, 5000 ), false );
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

t( 'requests are packed to the limit the API states', function () {
	var names = [], i;
	for ( i = 0; i < 120; i++ ) {
		names.push( 'U' + i );
	}
	assert.deepStrictEqual(
		lib.packUsers( names, 50 ).map( function ( b ) { return b.length; } ),
		[ 50, 50, 20 ] );
	assert.deepStrictEqual( lib.packUsers( [], 50 ), [] );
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
	var quiet = lib.readPrefs( '{"profile":false,"talk":false,"likes":false,"feed":false}' );
	assert.deepStrictEqual(
		lib.plan( { ns: 3, action: 'view', title: 'Foo' }, quiet ),
		{ profile: false, likes: false, talk: false, feed: false },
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
		{ profile: true, talk: true, likes: false, feed: true } );
	assert.deepStrictEqual( lib.readPrefs( '{"talk":"no"}' ), lib.DEFAULT_PREFS,
		'a string is not a boolean and not an answer' );
	assert.deepStrictEqual( lib.readPrefs( '{"talk":false,"nonsense":true}' ),
		{ profile: true, talk: false, likes: true, feed: true },
		'a key this version does not know is dropped rather than carried' );
} );

t( 'every piece has a switch, and every switch has a label', function () {
	var src = source();
	var keys = lib.PREF_LABELS.map( function ( r ) { return r[ 0 ]; } );
	assert.deepStrictEqual( keys.sort(), Object.keys( lib.DEFAULT_PREFS ).sort(),
		'a preference with no row in the panel is a setting nobody can reach' );
	lib.PREF_LABELS.forEach( function ( row ) {
		assert.ok( row[ 1 ].length > 8, 'the label says what it draws' );
	} );
	// The label on the toolbox link names the thing, not its state: "Social
	// layer: on" read like the way to turn it on, which is what pressing it
	// did not do.
	assert.ok( !/'Social layer: on'/.test( src ) );
	assert.ok( /'Social layer \(off\)' : 'Social layer'/.test( src ) );
} );

t( 'the way back on is reachable when everything is off', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function addPortlets' ),
		src.indexOf( '/* ------------------------------' + '---------------------------------- CSS */' ) );
	assert.ok( /if \( WHAT\.feed \) \{/.test( fn ),
		'a menu entry for a feature somebody switched off is the script ' +
		'arguing with them' );
	assert.ok( fn.indexOf( 't-cs-settings' ) > 0 &&
		!/if \( [^)]*everythingOff[^)]*\) \{\s*return/.test( fn ),
		'but the settings link is added unconditionally, or the switch is one ' +
		'you cannot reach' );
} );

t( 'the classic view is the whole layer standing down', function () {
	var page = { ns: 3, action: 'view', title: 'Foo' };
	var social = lib.plan( page, null, lib.SOCIAL );
	assert.ok( social.profile && social.talk && social.feed );
	var classic = lib.plan( page, null, lib.CLASSIC );
	assert.deepStrictEqual( classic,
		{ profile: false, talk: false, likes: false, feed: false },
		'no piece is drawn and no menu entry is offered in the classic view' );
	assert.deepStrictEqual( lib.plan( { ns: 6, action: 'history' }, null, lib.CLASSIC ).likes,
		false );
	assert.deepStrictEqual( lib.plan( page, null ), social,
		'and the social view is what a caller that says nothing gets' );
} );

t( 'an unreadable view setting leaves the reader on the default', function () {
	assert.strictEqual( lib.readView( 'classic' ), lib.CLASSIC );
	assert.strictEqual( lib.readView( 'social' ), lib.SOCIAL );
	assert.strictEqual( lib.readView( null ), lib.SOCIAL, 'nothing stored yet' );
	assert.strictEqual( lib.readView( '' ), lib.SOCIAL );
	assert.strictEqual( lib.readView( 'Classic' ), lib.SOCIAL,
		'only the one exact word turns the layer off, so a stray value cannot' );
	assert.strictEqual( lib.readView( '{"view":"classic"}' ), lib.SOCIAL );
} );

t( 'the toggle is offered only where the two views differ', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function mountViewToggle' ),
		src.indexOf( '/* ------------------------------' + '--------------------- the switches */' ) );
	assert.ok( /plan\( PAGE, prefs, SOCIAL \)/.test( fn ),
		'relevance is asked of the same planner, for the social view, so the ' +
		'tabs cannot claim a page the layer would not touch' );
	assert.ok( /here\.profile \|\| here\.talk \|\| here\.likes/.test( fn ) &&
		!/here\.feed/.test( fn ),
		'the feed is a panel on every page and would make the tabs universal' );
	assert.ok( /firstHeading/.test( fn ), 'and it sits above the page title' );
	// Switching reloads. Both renderings are decided during load and two of
	// them replace nodes, so a toggle that only saved a preference would look
	// broken until the reader happened to navigate.
	var sw = src.slice( src.indexOf( 'function switchView' ),
		src.indexOf( 'function viewTab' ) );
	assert.ok( /VIEW !== next/.test( sw ) && /location\.reload/.test( sw ),
		'it reloads, and only when the view actually changed' );
} );

t( 'a feature that throws takes only itself down', function () {
	var src = source();
	var fn = src.slice( src.indexOf( 'function run()' ), src.indexOf( 'function startUi' ) );
	assert.strictEqual( ( fn.match( /guard\( '/g ) || [] ).length, 4,
		'likes, profile, talk and the view toggle are each wrapped' );
	assert.ok( /catch \( e \)/.test(
		src.slice( src.indexOf( 'function guard' ), src.indexOf( 'function run()' ) ) ),
		'a rendering is never worth a broken page' );
} );

t( 'it follows the reader into dark mode', function () {
	var src = source();
	var css = src.slice( src.indexOf( 'var CSS = [' ), src.indexOf( '].join' ) );
	assert.ok( /--background-color-base,#fff/.test( css ),
		'skin variables first, hard coded colour only as the fallback' );
	assert.ok( ( css.match( /var\( ?--/g ) || [] ).length > 15,
		'a white card in the middle of a dark page is the failure this avoids' );
	assert.ok( /@media \(max-width:640px\)/.test( css ),
		'and the feed panel is the full width of a phone' );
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

console.log( '\n' + passed + ' assertion groups passed' );
