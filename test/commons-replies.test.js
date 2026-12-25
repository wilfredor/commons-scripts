/**
 * Tests for commons-replies.js.
 *
 * The promise is that an answer is never lost and that nothing is written to
 * the wiki. Most of what follows is about the first, since every rule that
 * hides something is a way of losing it.
 */
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var SOURCE = path.join( __dirname, '..', 'src', 'commons-replies.js' );
var lib = require( SOURCE );

var passed = 0;
function t( name, fn ) {
	fn();
	passed++;
	console.log( '  ok  ' + name );
}

var ME = 'Some Name',
	SINCE = '2026-12-01T00:00:00Z',
	TALK = 'Commons talk:License review',
	FPC = 'Commons:Featured picture candidates/File:A.jpg';

function at( day, time ) {
	return '2026-12-' + ( '0' + day ).slice( -2 ) + 'T' + ( time || '12:00' ) + ':00Z';
}
var counter = 0;
function c( author, ts, html, replies ) {
	counter++;
	return { type: 'comment', id: 'c-' + author + '-' + counter, author: author,
		timestamp: ts, html: html || 'text', replies: replies || [] };
}
function h( level, title, replies ) {
	return { type: 'heading', headingLevel: level, name: 'h-' + title, id: 'h-' + title,
		html: title, replies: replies };
}
function open( page, heading ) {
	return lib.openIn( lib.threadsOf( [ heading ] )[ 0 ], { me: ME, page: page, since: SINCE } );
}
function who( row ) {
	return row ? row.pend.map( function ( p ) {
		return p.a + ( p.me ? '!' : '' );
	} ).join( ' ' ) : null;
}
function ping( name ) {
	return '<a rel="mw:WikiLink" href="./User:' + name.replace( / /g, '_' ) + '" title="x">' + name + '</a> ';
}

/* ------------------------------------------------------- it never writes */

t( 'it cannot edit anything', function () {
	var src = fs.readFileSync( SOURCE, 'utf8' );
	assert.ok( !/postWithEditToken|postWithToken|csrf|saveOption/.test( src ) );
	var actions = src.match( /action:\s*'[^']+'/g ).map( function ( a ) {
		return a.replace( /.*'([^']+)'/, '$1' );
	} );
	assert.deepStrictEqual( Array.from( new Set( actions ) ).sort(),
		[ 'discussiontoolspageinfo', 'query' ] );
} );

t( 'the published page protects itself, with one nowiki closed at the end', function () {
	var lines = fs.readFileSync( SOURCE, 'utf8' ).trimEnd().split( '\n' );
	assert.ok( /<nowiki>$/.test( lines[ 0 ] ) );
	assert.strictEqual( lines[ lines.length - 1 ], '// </nowiki>' );
	assert.ok( !/<\/nowiki/i.test( lines.slice( 1, -1 ).join( '\n' ) ) );
} );

/* ---------------------------------------------------------- reading text */

t( 'text comes out without the template source kept in attributes', function () {
	assert.strictEqual( lib.plainText( '<span data-mw=\'{"wt":"a > b"}\' id="x">Hello</span>, &amp;lt; you' ),
		'Hello, &lt; you', 'and an entity is decoded once' );
	assert.strictEqual( lib.plainText( '<p>One</p><p>two</p>three<br/>four' ), 'One two three four' );
	assert.strictEqual( lib.plainText( '<a href="x">Ann</a>, <b>Bob</b>!' ), 'Ann, Bob!' );
} );

t( 'a ping is a link to the user page, however it is written', function () {
	[ './User:Some_Name', '/wiki/User:Some_Name', './User_talk:Some_Name',
		'//commons.wikimedia.org/wiki/User:Some%20Name', './User:Some_Name#top' ].forEach( function ( href ) {
		assert.ok( lib.linksTo( '<a href="' + href + '">x</a>', ME ), href );
	} );
	assert.ok( !lib.linksTo( '<a href="./User:Some_Name/script.js">x</a>', ME ), 'a subpage is not' );
	assert.ok( !lib.linksTo( '<a href="./User:Some_Name_2">x</a>', ME ), 'nor a longer name' );
	assert.ok( !lib.linksTo( 'Some Name', ME ) );
	assert.ok( lib.linksTo( '<a href="./User:100%">x</a><a href="./User:Some_Name">x</a>', ME ),
		'a stray percent sign does not stop the reading' );
} );

t( 'a bot is told from a person whose name ends like one', function () {
	[ 'QICbot', 'FPCBot', 'Deletion Notification Bot 2', 'SchlurcherBot11', 'Some bot',
		'MediaWiki message delivery' ].forEach( function ( name ) {
		assert.ok( lib.isBot( name ), name );
	} );
	[ 'Talbot', 'Abbot', 'Botaurus', 'Turbot' ].forEach( function ( name ) {
		assert.ok( !lib.isBot( name ), name );
	} );
} );

/* --------------------------------------------------------- which pages */

t( 'a page is followed by the tag, and candidates by where they are', function () {
	var tag = [ 'discussiontools-added-comment' ];
	assert.ok( lib.followsFrom( { title: TALK, tags: tag, comment: '' }, ME ) );
	assert.ok( !lib.followsFrom( { title: TALK, tags: [], comment: 'fix typo' }, ME ) );
	// Votes and deletion requests never carry the tag.
	assert.ok( lib.followsFrom( { title: FPC, tags: [], comment: 'Voting Support via X' }, ME ) );
	assert.ok( lib.followsFrom( { title: 'Commons:Deletion requests/File:A.jpg', tags: [], comment: 'k' }, ME ) );
	assert.ok( !lib.followsFrom( { title: FPC, tags: [], comment: 'Close Commons:Featured' }, ME ) );
	assert.ok( !lib.followsFrom( { title: 'Commons:Featured picture candidates/candidate list', tags: tag, comment: '' }, ME ) );
	assert.ok( !lib.followsFrom( { title: 'Commons:Featured picture candidates/Log/December 2026-1', tags: tag, comment: '' }, ME ) );
	assert.ok( !lib.followsFrom( { title: 'User talk:Some Name/Archive 3', tags: tag, comment: '' }, ME ) );
	assert.ok( !lib.followsFrom( { title: 'Commons:Deletion requests/2026/12/24', tags: [], comment: 'x' }, ME ) );
} );

t( 'a page with one real comment is not taken for a page of notices', function () {
	var tag = [ 'discussiontools-added-comment' ],
		tool = { title: 'User talk:Ann', tags: tag, comment: 'FP promotion of [[:File:A]] (via [[x]])', timestamp: at( 9 ), revid: 9 },
		real = { title: 'User talk:Ann', tags: tag, comment: '/* A */ Reply', timestamp: at( 5 ), revid: 5 };
	assert.strictEqual( lib.pagesFrom( [ tool ], ME )[ 'User talk:Ann' ].tool, true );
	assert.deepStrictEqual( lib.pagesFrom( [ tool, real ], ME )[ 'User talk:Ann' ],
		{ mine: at( 9 ), myRev: 9, tool: false } );
	assert.strictEqual( lib.pagesFrom( [ real, tool ], ME )[ 'User talk:Ann' ].myRev, 9 );
} );

/* ------------------------------------------------------------- threads */

t( 'a subsection listed twice is read once', function () {
	var sub = h( 3, 'Sub', [ c( 'Ann', at( 3 ) ) ] ),
		threads = lib.threadsOf( [ h( 2, 'Top', [ c( ME, at( 2 ) ), sub ] ), sub ] );
	assert.strictEqual( threads.length, 1 );
	assert.strictEqual( threads[ 0 ].comments.length, 2, 'and its comments belong to the thread' );
} );

t( 'a level 1 heading is a part of the page and not a thread', function () {
	var a = h( 3, 'A', [ c( 'Ann', at( 3 ) ) ] ), b = h( 3, 'B', [ c( 'Bob', at( 3 ) ) ] ),
		threads = lib.threadsOf( [ h( 1, 'Part', [ a, b ] ), a, b ] );
	assert.deepStrictEqual( threads.map( function ( x ) {
		return x.name;
	} ), [ 'h-A', 'h-B' ] );
} );

/* --------------------------------------------------------- what is open */

t( 'an answer with no ping is found, which is the point of all this', function () {
	var row = open( TALK, h( 2, 'Script', [ c( ME, at( 7 ), 'I wrote one', [
		c( 'Ann', at( 23, '18:17' ), ping( ME ) + 'what is this?', [
			c( ME, at( 23, '18:35' ), 'It is that', [
				c( 'Ann', at( 23, '19:03' ), 'Thank you for the prompt reply' ) ] ) ] ) ] ) ] ) );
	assert.strictEqual( who( row ), 'Ann!', 'the second one only, the first was answered' );
	assert.strictEqual( row.pend[ 0 ].x, 'Thank you for the prompt reply' );
} );

t( 'an answer below a greeting card is quoted without the card', function () {
	function quote( html ) {
		return open( TALK, h( 2, 'S', [ c( ME, at( 5 ), 'x', [ c( 'Ann', at( 6 ), html ) ] ) ] ) ).pend[ 0 ].x;
	}
	assert.strictEqual( quote( '<div><div>Feliz Navidad</div>\n</div>\n<dl><dd>Muchas gracias \u2014<span></span></dd></dl>' ), 'Muchas gracias' );
	assert.strictEqual( quote( '<div><div>Feliz Navidad, Ann</div></div>\n<p>\u2014</p>' ), 'Feliz Navidad, Ann', 'a card alone is the text' );
	assert.strictEqual( quote( '<div>Card</div><dl><dd>谢谢你</dd></dl>' ), '谢谢你' );
	assert.strictEqual( quote( '<p>See</p><div>this box</div> and this' ), 'See this box and this' );
} );

t( 'an answer in the same minute is not lost', function () {
	assert.strictEqual( who( open( TALK, h( 2, 'S', [ c( ME, at( 7 ), 'a', [ c( 'Ann', at( 7 ) ) ] ) ] ) ) ), 'Ann!' );
} );

t( 'answering one person does not hide another', function () {
	var row = open( TALK, h( 2, 'S', [
		c( ME, at( 5 ), 'one', [ c( 'Ann', at( 6 ), 'first' ) ] ),
		c( ME, at( 5 ), 'two', [ c( 'Bob', at( 6 ), 'second' ), c( ME, at( 7 ), 'to Bob' ) ] ) ] ) );
	assert.strictEqual( who( row ), 'Ann!' );
} );

t( 'an answer that names the person counts wherever it is', function () {
	var row = open( TALK, h( 2, 'S', [
		c( ME, at( 5 ), 'one', [ c( 'Ann B', at( 6 ), 'first' ) ] ),
		c( ME, at( 7 ), ping( 'Ann B' ) + 'done' ) ] ) );
	assert.strictEqual( row, null );
} );

t( 'what others say after you is news, and what they said before is not', function () {
	var row = open( TALK, h( 2, 'S', [ c( 'Ann', at( 2 ) ), c( ME, at( 5 ) ), c( 'Bob', at( 6 ) ) ] ) );
	assert.strictEqual( who( row ), 'Bob' );
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( 'Ann', at( 2 ) ), c( 'Bob', at( 6 ) ) ] ) ), null,
		'a thread you never wrote in is not yours' );
	assert.strictEqual( who( open( TALK, h( 2, 'S', [ c( 'Ann', at( 2 ), ping( ME ) ) ] ) ) ), 'Ann!',
		'unless it names you' );
} );

t( 'old comments and bots are left alone', function () {
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, '2026-10-01T00:00:00Z', 'a', [
		c( 'Ann', '2026-11-01T00:00:00Z' ), c( 'QICbot', at( 6 ) ) ] ) ] ) ), null );
} );

t( 'on your own talk page everybody is writing to you', function () {
	assert.strictEqual( who( open( 'User talk:' + ME, h( 2, 'Hi', [ c( 'Ann', at( 6 ) ) ] ) ) ), 'Ann!' );
	assert.strictEqual( open( 'User talk:' + ME, h( 2, 'Hi', [ c( 'Ann', at( 6 ) ), c( ME, at( 7 ) ) ] ) ), null );
	assert.strictEqual( who( open( 'User talk:' + ME + ' 2', h( 2, 'Hi', [ c( 'Ann', at( 6 ) ) ] ) ) ), null );
} );

t( 'a question of yours waits, a statement does not', function () {
	var row = open( TALK, h( 2, 'S', [ c( 'Ann', at( 2 ) ), c( ME, at( 5 ), 'Shall I?' ) ] ) );
	assert.ok( row.wait );
	assert.strictEqual( row.pend.length, 0 );
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, at( 5 ), 'I shall.' ) ] ) ), null );
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, at( 5 ), '<a href="/x?y=1">I shall</a>' ) ] ) ), null,
		'an address is not a question' );
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, at( 5 ), 'Shall I?' ), c( 'ArchiveBot', at( 6 ) ) ] ) ).wait.x,
		'Shall I?', 'a bot is not an answer' );
} );

/* ------------------------------------------------------------ candidates */

t( 'your nomination, votes are news and objections are for you', function () {
	var row = open( FPC, h( 3, 'File:A.jpg', [ c( ME, at( 5 ), 'Voting period', [
		c( 'Ann', at( 6 ), 'Support Lovely' ), c( 'Bob', at( 7 ), 'Oppose Too dark' ),
		c( 'Cid', at( 8 ), 'Support but why so dark?' ) ] ) ] ) );
	assert.strictEqual( who( row ), 'Cid! Bob! Ann' );
	// Where the nomination is not the first comment, as on a valued image.
	row = open( 'Commons:Valued image candidates/A.jpg', h( 3, 'A', [ c( 'Zoe', at( 4 ) ),
		c( ME, at( 5 ), 'x', [ c( 'Ann', at( 6 ), 'Support Best in scope' ) ] ) ] ) );
	assert.strictEqual( who( row ), 'Ann' );
} );

t( 'somebody else\'s nomination, only what is addressed to you', function () {
	var row = open( FPC, h( 3, 'File:A.jpg', [ c( 'Ann', at( 5 ), 'Voting period', [
		c( ME, at( 6 ), 'Oppose Too dark', [ c( 'Ann', at( 7 ), 'New version' ) ] ),
		c( 'Bob', at( 8 ), 'Oppose Agree' ) ] ) ] ) );
	assert.strictEqual( who( row ), 'Ann!' );
} );

t( 'a closed nomination is over', function () {
	function nomination( title, extra ) {
		return open( FPC, h( 3, title, [ c( ME, at( 5 ), 'x', [ c( 'Bob', at( 7 ), 'Oppose dark' ) ] ) ].concat( extra || [] ) ) );
	}
	assert.strictEqual( nomination( 'File:A.jpg, not featured' ), null );
	assert.strictEqual( nomination( 'File:A.jpg', [ c( 'Cid', at( 9 ), '<p>Confirmed results:</p>' ) ] ), null );
	assert.ok( nomination( 'File:Featured.jpg' ), 'a file may be called that' );
} );

/* -------------------------------------------------------------- archives */

t( 'an answer that was archived unseen stays, and an answered one goes', function () {
	var opts = { me: ME, page: TALK, since: SINCE },
		thread = h( 2, 'S', [ c( ME, at( 5 ), 'a', [ c( 'Ann', at( 6 ) ) ] ) ] ),
		rows = lib.rowsOf( lib.threadsOf( [ thread ] ), [], opts ), later;
	assert.strictEqual( rows.length, 1 );
	later = lib.rowsOf( [], rows, opts );
	assert.strictEqual( later.length, 1 );
	assert.strictEqual( later[ 0 ].gone, 1 );
	thread.replies.push( c( ME, at( 7 ), ping( 'Ann' ) ) );
	assert.deepStrictEqual( lib.rowsOf( lib.threadsOf( [ thread ] ), rows, opts ), [] );
	assert.deepStrictEqual( lib.rowsOf( [], rows, { me: ME, page: TALK, since: at( 10 ) } ), [],
		'and nothing is kept for ever' );
	assert.deepStrictEqual( lib.rowsOf( [], rows, { me: ME, page: FPC, since: SINCE } ), [] );
} );

t( 'a crowd of votes does not push out what is addressed to you', function () {
	var votes = [ c( 'Early', at( 5, '13:00' ), 'Oppose dark' ) ], i, row;
	for ( i = 0; i < 30; i++ ) {
		votes.push( c( 'V' + i, at( 6 ), 'Support' ) );
	}
	row = open( FPC, h( 3, 'File:A.jpg', [ c( ME, at( 5 ), 'x', votes ) ] ) );
	assert.strictEqual( row.pend.length, lib.KEEP );
	assert.ok( row.pend.some( function ( p ) {
		return p.a === 'Early' && p.me;
	} ) );
} );

/* -------------------------------------------------------- quality images */

var SIG = '[[User:Some Name|Some Name]] 12:06, 5 December 2026 (UTC)';
function qic( text ) {
	return lib.qicRows( text, { me: ME, since: SINCE } );
}

t( 'a review in a gallery caption is found', function () {
	var rows = qic( '== December 5, 2026 ==\n<gallery>\n' +
		'File:My_door.jpg|{{/Nomination|A door --' + SIG + ' |<br />Too much noise, also not sharp. --[[User:Ann|Ann]] 05:11, 23 December 2026 (UTC)}}\n' +
		'File:Not_mine.jpg|{{/Nomination|A cat --[[User:Bob|Bob]] 12:06, 5 December 2026 (UTC)|Blurry --[[User:Ann|Ann]] 05:11, 23 December 2026 (UTC)}}\n</gallery>' );
	assert.strictEqual( rows.length, 1 );
	assert.strictEqual( rows[ 0 ].title, 'My door.jpg' );
	assert.strictEqual( rows[ 0 ].anchor, 'December_5,_2026' );
	assert.deepStrictEqual( rows[ 0 ].pend, [ { id: '', a: 'Ann', ts: '2026-12-23T05:11:00Z',
		me: 1, x: 'Too much noise, also not sharp.' } ] );
} );

t( 'a plain good quality is news', function () {
	[ '<br />{{s}} Good quality. --', ' Good quality. --' ].forEach( function ( review ) {
		var rows = qic( 'File:A.jpg|{{/Promotion|A door --' + SIG + ' |' + review +
			'[[User:Ann|Ann]] 05:11, 23 December 2026 (UTC)}}' );
		assert.strictEqual( rows[ 0 ].pend[ 0 ].me, 0, review );
	} );
} );

t( 'consensual review is read too, and the tally is not a comment', function () {
	var rows = qic( '= Consensual review =\n===File:A_b.jpg===\n[[File:A_b.jpg|200px]]\n{{/Discuss|A door --' + SIG + ' |\n' +
		'* {{o}} Needs PC. --[[User:Ann|Ann]] 02:51, 13 December 2026 (UTC)\n' +
		'{{QICtotal|1|1|--[[User:Bob|Bob]] 18:50, 23 December 2026 (UTC)}}\n}}\n' );
	assert.strictEqual( rows.length, 1 );
	assert.strictEqual( who( rows[ 0 ] ), 'Ann!' );
	assert.strictEqual( rows[ 0 ].pend[ 0 ].x, 'Oppose Needs PC.' );
} );

t( 'having answered clears it, and being named as photographer is not signing', function () {
	assert.deepStrictEqual( qic( 'File:A.jpg|{{/Nomination|A --' + SIG + '|Dark --[[User:Ann|Ann]] 05:11, 6 December 2026 (UTC) ' +
		'{{done}} --[[User:Some Name|Some Name]] ([[User talk:Some Name|talk]]) 05:11, 7 December 2026 (UTC)}}' ), [] );
	assert.deepStrictEqual( qic( 'File:A.jpg|{{/Nomination|A by [[User:Some Name]] --[[User:Bob|Bob]] 12:06, 5 December 2026 (UTC)|' +
		'Dark --[[User:Ann|Ann]] 05:11, 6 December 2026 (UTC)}}' ), [] );
} );

t( 'a signature with a talk link leaves neither in the text', function () {
	var parts = lib.signedParts( 'Dark [[User:Ann|Ann]] ([[User talk:Ann|talk]]) 05:11, 6 December 2026 (UTC)' );
	assert.strictEqual( parts[ 0 ].text, 'Dark' );
	assert.strictEqual( parts[ 0 ].author, 'Ann' );
} );

/* ------------------------------------------------------------- the lists */

function row( key, pend, wait ) {
	return { key: key, title: key, anchor: key, pend: pend, wait: wait || null };
}
function p( a, ts, me ) {
	return { id: a, a: a, ts: ts, me: me, x: 'x' };
}

t( 'dismissing hides what was there and not what comes next', function () {
	var pages = { P: { rows: [ row( 'k', [ p( 'Bob', at( 8 ), 1 ), p( 'Ann', at( 6 ), 1 ) ] ) ] } }, lists;
	assert.strictEqual( lib.listsOf( pages, {} ).replies[ 0 ].count, 2 );
	lists = lib.listsOf( pages, { 'P#k': { t: at( 6 ) } } );
	assert.strictEqual( lists.replies[ 0 ].count, 1 );
	assert.strictEqual( lists.replies[ 0 ].last.a, 'Bob' );
	assert.strictEqual( lib.listsOf( pages, { 'P#k': { t: at( 8 ) } } ).replies.length, 0 );
	assert.strictEqual( lib.listsOf( pages, { 'P#k': { t: at( 1 ), m: 1 } } ).replies.length, 0, 'muted is for good' );
} );

t( 'a thread is on one list, with the newest of all kept for dismissing', function () {
	var lists = lib.listsOf( { P: { rows: [
		row( 'k', [ p( 'Bob', at( 8 ), 0 ), p( 'Ann', at( 6 ), 1 ) ] ),
		row( 'n', [ p( 'Cid', at( 9 ), 0 ) ] ),
		row( 'w', [], { id: 'w', ts: at( 5 ), x: '?' } ) ] } }, {} );
	assert.strictEqual( lists.replies.length, 1 );
	assert.strictEqual( lists.replies[ 0 ].last.a, 'Ann', 'it shows the one addressed to you' );
	assert.strictEqual( lists.replies[ 0 ].others, 1 );
	assert.strictEqual( lists.replies[ 0 ].newest, at( 8 ), 'and dismissing it covers both' );
	assert.strictEqual( lists.news.length, 1 );
	assert.strictEqual( lists.waiting.length, 1 );
	assert.strictEqual( lib.listsOf( { P: { rows: [ row( 'w', [], { ts: at( 5 ) } ) ] } },
		{ 'P#w': { t: at( 5 ) } } ).waiting.length, 0 );
} );

t( 'only what was not there before is announced', function () {
	var before = [ row( 'k', [ p( 'Ann', at( 6 ), 1 ) ] ) ],
		after = [ row( 'k', [ p( 'Bob', at( 8 ), 1 ), p( 'Cid', at( 8 ), 0 ), p( 'Ann', at( 6 ), 1 ) ] ) ];
	assert.deepStrictEqual( lib.arrivals( 'P', before, after ).map( function ( x ) {
		return x.a;
	} ), [ 'Bob' ] );
	assert.strictEqual( lib.arrivals( 'P', undefined, after ).length, 2 );
} );

t( 'times and places read as a person would say them', function () {
	assert.strictEqual( lib.ago( 20000 ), 'just now' );
	assert.strictEqual( lib.ago( 5 * 60000 ), '5 min ago' );
	assert.strictEqual( lib.ago( 60 * 60000 ), '1 hour ago' );
	assert.strictEqual( lib.ago( 50 * 3600000 ), '2 days ago' );
	assert.strictEqual( lib.whereOf( FPC, 'File:A.jpg' ), 'Commons:Featured picture candidates' );
	assert.strictEqual( lib.whereOf( TALK, 'Script' ), TALK );
} );

/* ------------------------------- cases a green suite used to let through */

t( 'answering Bob does not answer Ann, who wrote under the same comment', function () {
	assert.strictEqual( who( open( TALK, h( 2, 'S', [ c( ME, at( 5 ), 'one', [ c( 'Ann', at( 6 ) ),
		c( 'Bob', at( 6 ), 'b', [ c( ME, at( 7 ), 'to Bob' ) ] ) ] ) ] ) ) ), 'Ann!' );
} );

t( 'the ways of having answered', function () {
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, at( 2 ), 'a' ), c( 'Ann', at( 6 ), ping( ME ) ), c( ME, at( 7 ), 'ok' ) ] ) ), null );
	assert.strictEqual( open( 'User talk:' + ME, h( 2, 'S', [ c( 'Ann', at( 5 ), 'a', [ c( 'Bob', at( 6 ) ) ] ), c( ME, at( 7 ), 'ok' ) ] ) ), null );
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( 'Ann', at( 2 ), 'q', [ c( ME, at( 3 ), 'a' ), c( 'Bob', at( 6 ) ) ] ), c( ME, at( 7 ), 'ok' ) ] ) ), null );
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, at( 2 ), 'a', [ c( 'Ann', at( 6 ), 'q', [ c( 'Bob', at( 6 ), 'z', [ c( ME, at( 6 ), 'ok' ) ] ) ] ) ] ) ] ) ), null );
	assert.strictEqual( who( open( TALK, h( 2, 'S', [ c( 'Bob', at( 2 ), 'q', [ c( ME, at( 6 ), 'a' ), c( 'Ann', at( 6 ), ping( ME ) ) ] ) ] ) ) ), 'Ann!' );
} );

t( 'which questions wait', function () {
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, '2026-11-01T00:00:00Z', 'Shall I?' ) ] ) ), null );
	assert.strictEqual( open( FPC, h( 2, 'S', [ c( ME, at( 5 ), 'Shall I?' ) ] ) ), null );
	assert.ok( open( TALK, h( 2, 'S', [ c( ME, at( 5 ), '这样可以吗？' ) ] ) ).wait );
	assert.strictEqual( open( TALK, h( 2, 'S', [ c( ME, at( 2 ), 'a', [ c( 'Ann', at( 3 ) ) ] ), c( ME, at( 7 ), 'Else?' ) ] ) ).wait, null );
	assert.ok( open( TALK, h( 2, 'S', [ c( 'Ann', at( 5 ), 'a', [ c( ME, at( 5 ), 'Shall I?' ) ] ) ] ) ).wait );
} );

t( 'which support is only a vote', function () {
	function nom( text ) {
		return who( open( FPC, h( 3, 'File:A.jpg', [ c( ME, at( 5 ), 'x', [ c( 'Ann', at( 6 ), text ) ] ) ] ) ) );
	}
	assert.strictEqual( nom( 'Support ' + ping( ME ) + 'fix the dust spot' ), 'Ann!' );
	assert.strictEqual( nom( 'Support but please remove the dust spot.' ), 'Ann!' );
	assert.strictEqual( nom( 'Support, nice light but a busy sky' ), 'Ann' );
	assert.strictEqual( nom( 'Strong support' ), 'Ann' );
	assert.strictEqual( nom( 'I cannot support this' ), 'Ann!' );
	assert.strictEqual( who( open( TALK, h( 2, 'S', [ c( ME, at( 5 ), 'x', [ c( 'Ann', at( 6 ), 'Support' ) ] ) ] ) ) ), 'Ann!' );
} );

t( 'every way of closing, and only where there are votes', function () {
	[ 'delisted', 'kept', 'withdrawn' ].forEach( function ( result ) {
		assert.strictEqual( open( FPC, h( 3, 'File:A.jpg, ' + result, [ c( ME, at( 5 ), 'x', [ c( 'Bob', at( 7 ), 'Oppose' ) ] ) ] ) ), null, result );
	} );
	assert.ok( open( TALK, h( 2, 'Delete or, kept', [ c( ME, at( 5 ), 'x', [ c( 'Bob', at( 7 ) ) ] ) ] ) ) );
	assert.ok( open( FPC, h( 3, 'File:A.jpg', [ c( ME, at( 5 ), 'x', [ c( 'Bob', at( 7 ), 'When are Confirmed results due?' ) ] ) ] ) ) );
} );

t( 'where an archived thread is kept and where it is over', function () {
	function after( page, ts ) {
		return lib.rowsOf( [], [ row( 'k', [ p( 'Ann', ts || at( 6 ), 1 ) ] ) ], { me: ME, page: page, since: SINCE } ).length;
	}
	assert.strictEqual( after( 'User talk:' + ME ), 0 );
	assert.strictEqual( after( 'Commons:Deletion requests/File:A.jpg' ), 0 );
	assert.strictEqual( after( 'Commons:Undeletion requests/Current requests' ), 1, 'a board that a bot archives' );
	assert.strictEqual( after( TALK, SINCE ), 1 );
} );

t( 'a long thread keeps its newest first and has a limit', function () {
	var votes = [ c( 'Early', at( 5, '13:00' ), 'Oppose' ) ], against = [], i;
	for ( i = 0; i < 30; i++ ) {
		votes.push( c( 'V' + i, at( 6 ), 'Support' ) );
		against.push( c( 'O' + i, at( 6 ), 'Oppose' ) );
	}
	assert.strictEqual( open( FPC, h( 3, 'File:A.jpg', [ c( ME, at( 5 ), 'x', votes ) ] ) ).pend[ 0 ].ts, at( 6 ) );
	assert.strictEqual( open( FPC, h( 3, 'File:A.jpg', [ c( ME, at( 5 ), 'x', against ) ] ) ).pend.length, lib.KEEP );
} );

t( 'more pages that are followed and that are not', function () {
	var tag = [ 'discussiontools-added-comment' ];
	function f( title, tags, comment ) {
		return lib.followsFrom( { title: title, tags: tags, comment: comment || '' }, ME );
	}
	assert.ok( !f( 'Commons:Village pump/Archive/2026/12', tag ) );
	assert.ok( !f( 'Commons:Featured pictures/chronological/2026', tag ) );
	assert.ok( f( 'Commons:Undeletion requests/Current requests', [] ) );
	assert.ok( f( 'Commons:Featured media candidates/File:A.webm', [] ) );
	[ 'Added candidate archive', 'Removed x', 'Adding x' ].forEach( function ( summary ) {
		assert.ok( !f( FPC, [], summary ), summary );
	} );
} );

function sig( name, day, time ) {
	return '[[User:' + name + '|x]] ' + ( time || '05:11' ) + ', ' + ( day || 6 ) + ' December 2026 (UTC)';
}
var MINE = 'File:A.jpg|{{/Nomination|A --' + SIG + '|';

t( 'quality images, who is told what', function () {
	assert.strictEqual( who( qic( 'File:A.jpg|{{/Nomination|A --' + sig( 'Bob', 5 ) + '|Dark --' + sig( ME, 6 ) + ' Still dark --' + sig( 'Ann', 7 ) + '}}' )[ 0 ] ), 'Ann!' );
	assert.strictEqual( who( qic( MINE + 'note --' + sig( ME, 6 ) + ' Good quality. --' + sig( 'Ann', 7 ) + '}}' )[ 0 ] ), 'Ann' );
	assert.deepStrictEqual( qic( MINE + 'Good quality. --' + sig( 'QICbot' ) + '}}' ), [] );
	assert.deepStrictEqual( lib.qicRows( MINE + 'Dark --' + sig( 'Ann' ) + '}}', { me: ME, since: at( 10 ) } ), [] );
	assert.strictEqual( qic( 'File:A.jpg|{{/Nomination|A --[[User:Some_Name|S]] 12:06, 5 December 2026 (UTC)|Dark --' + sig( 'Ann' ) + '}}' ).length, 1 );
	assert.strictEqual( qic( MINE + 'Dark --' + sig( 'Ann', 6, '05:11' ) + ' Fixed --' + sig( ME, 6, '05:20' ) + ' Still dark --' + sig( 'Ann', 6, '05:20' ) + '}}' ).length, 1,
		'a second look in the same minute as your answer' );
} );

t( 'quality images, the shapes an entry comes in', function () {
	assert.deepStrictEqual( qic( '===File:A.jpg===\nA --' + SIG + '\n== Other ==\nDark --' + sig( 'Ann' ) ), [] );
	assert.strictEqual( qic( '===:File:A.jpg===\nA --' + SIG + '\nDark --' + sig( 'Ann' ) ).length, 1 );
	var rows = qic( '2026-12-14 Hof RAW-Export.jpg|{{/Nomination|A --' + SIG + '|Dark --' + sig( 'Ann' ) + '}}' );
	assert.strictEqual( rows[ 0 ].key, 'qic:File:2026-12-14 Hof RAW-Export.jpg', 'with no prefix' );
	assert.strictEqual( lib.signedParts( 'x [[User:Ann|A]] 05:11, 6 Foo 2026 (UTC)' ).length, 0 );
	assert.strictEqual( lib.signedParts( 'x [[:user talk: Ann|A]] 05:11, 6 December 2026 (UTC)' )[ 0 ].author, 'Ann' );
} );

t( 'an objection stays when the bot takes the picture off the list', function () {
	var against = qic( MINE + 'Dark --' + sig( 'Ann' ) + '}}' ),
		praise = qic( MINE + 'Good quality. --' + sig( 'Ann' ) + '}}' ),
		opts = { me: ME, since: SINCE };
	assert.strictEqual( lib.qicRows( '', opts, against )[ 0 ].gone, 1 );
	assert.deepStrictEqual( lib.qicRows( '', opts, praise ), [], 'praise does not' );
	assert.deepStrictEqual( lib.qicRows( MINE + 'Dark --' + sig( 'Ann' ) + ' Fixed --' + sig( ME, 7 ) + '}}', opts, against ), [],
		'nor one you answered' );
} );

t( 'two threads with the same name on two pages are dismissed apart', function () {
	var pages = { A: { rows: [ row( 'h-X-1', [ p( 'Ann', at( 6 ), 1 ) ] ) ] }, B: { rows: [ row( 'h-X-1', [ p( 'Bob', at( 6 ), 1 ) ] ) ] } }, done = {};
	done[ lib.markKey( 'A', 'h-X-1' ) ] = { t: at( 6 ), m: 1 };
	assert.deepStrictEqual( lib.listsOf( pages, done ).replies.map( function ( x ) {
		return x.page;
	} ), [ 'B' ] );
} );

/* ------------------------------------------- the part that asks the wiki */

/**
 * The real script in a browser made of cardboard. The wiki is an object with
 * the edits, the revisions and the threads, and every request is counted.
 */
function browser( wiki, storage ) {
	var vm = require( 'vm' ), tick, ctx, calls = [], notices = [], chain;
	storage = storage || {};
	chain = new Proxy( function () {}, {
		get: function ( _, name ) {
			return name === '0' ? { contains: function () {} } :
				name === Symbol.toPrimitive ? function () {
					return '';
				} : function () {
					return chain;
				};
		}
	} );
	function request( q ) {
		var fail = wiki.fail && wiki.fail( q ), out;
		calls.push( q );
		if ( fail ) {
			return { then: function ( ok, bad ) {
				bad( fail.code, fail.data );
			} };
		}
		if ( q.list ) {
			out = { query: { usercontribs: wiki.edits.filter( function ( e ) {
				return e.timestamp >= q.ucend.replace( /\.\d+Z/, 'Z' );
			} ) } };
		} else if ( q.prop === 'info' ) {
			out = { query: { pages: q.titles.map( function ( title ) {
				return wiki.pages[ title ] ? { title: title, lastrevid: wiki.pages[ title ].rev } : { title: title, missing: true };
			} ) } };
		} else {
			out = { discussiontoolspageinfo: { threaditemshtml: Object.keys( wiki.pages ).filter( function ( title ) {
				return wiki.pages[ title ].rev === q.oldid;
			} ).map( function ( title ) {
				return wiki.pages[ title ].thread;
			} ) } };
		}
		return Promise.resolve( out );
	}
	ctx = {
		console: { info: function () {}, warn: function () {} },
		Date: Date, Promise: Promise, document: { hidden: false, addEventListener: function () {}, getElementById: function () {
			return null;
		} },
		navigator: { locks: { request: function ( name, how, fn ) {
			ctx.round = fn( {} );
		} } },
		addEventListener: function () {},
		setInterval: function ( fn ) {
			tick = fn;
		},
		$: function ( x ) {
			if ( typeof x === 'function' ) {
				x();
			}
			return chain;
		},
		mw: {
			config: { get: function ( name ) {
				return { wgUserName: ME, wgDBname: 'commonswiki' }[ name ];
			} },
			loader: { using: function () {
				return { then: function ( fn ) {
					fn();
				} };
			} },
			util: { addPortletLink: function () {
				return {};
			}, addCSS: function () {} },
			notify: function ( text ) {
				notices.push( text );
			},
			storage: {
				get: function () {
					return null;
				},
				getObject: function ( key ) {
					return storage[ key ] ? JSON.parse( storage[ key ] ) : null;
				},
				setObject: function ( key, value ) {
					if ( wiki.full ) {
						return false;
					}
					storage[ key ] = JSON.stringify( value );
					return true;
				}
			},
			Api: function () {
				this.get = this.post = request;
			}
		}
	};
	ctx.window = ctx;
	vm.runInNewContext( fs.readFileSync( SOURCE, 'utf8' ), ctx );
	return { calls: calls, notices: notices, storage: storage, done: function () {
		return ctx.round;
	}, tick: function () {
		tick();
		return ctx.round;
	}, state: function () {
		return JSON.parse( storage[ 'commons-replies:' + ME ] );
	}, due: function () {
		var state = this.state();
		state.checked = 0;
		state.pause = 0;
		storage[ 'commons-replies:' + ME ] = JSON.stringify( state );
	} };
}
function ago( days ) {
	return new Date( Date.now() - days * 86400000 ).toISOString().replace( /\.\d+Z/, 'Z' );
}
var TAG = [ 'discussiontools-added-comment' ];
function wikiWith( mineDays, replyDays, title ) {
	var wiki = { edits: [ { title: title || TALK, tags: TAG, comment: 'Reply', timestamp: ago( mineDays ), revid: 1 } ], pages: {} };
	wiki.pages[ title || TALK ] = { rev: 2, thread: h( 2, 'S', [ c( ME, ago( mineDays ), 'a',
		replyDays === null ? [] : [ c( 'Ann', ago( replyDays ) ) ] ) ] ) };
	return wiki;
}
var later = [];
function ta( name, fn ) {
	later.push( function () {
		return fn().then( function () {
			passed++;
			console.log( '  ok  ' + name );
		} );
	} );
}

ta( 'the first round finds the backlog and announces none of it', async function () {
	var b = browser( wikiWith( 5, 4 ) );
	await b.done();
	assert.strictEqual( b.state().pages[ TALK ].rows.length, 1 );
	assert.deepStrictEqual( b.notices, [] );
} );

ta( 'a later answer is announced, once, and unchanged pages are not read again', async function () {
	var wiki = wikiWith( 5, 4 ), b = browser( wiki ), reads;
	await b.done();
	reads = b.calls.length;
	b.due();
	b = browser( wiki, b.storage );
	await b.done();
	assert.ok( !b.calls.some( function ( q ) {
		return q.oldid;
	} ), 'nothing changed' );
	assert.ok( reads > b.calls.length );
	wiki.pages[ TALK ].rev = 3;
	wiki.pages[ TALK ].thread.replies[ 0 ].replies.push( c( 'Bob', ago( 0 ) ) );
	b.due();
	b = browser( wiki, b.storage );
	await b.done();
	assert.deepStrictEqual( b.notices, [ 'Bob wrote to you in S' ] );
	b.due();
	b = browser( wiki, b.storage );
	await b.done();
	assert.deepStrictEqual( b.notices, [] );
} );

ta( 'a recent answer outlives an old comment of yours', async function () {
	var wiki = wikiWith( 29, 1 ), b = browser( wiki ), state;
	await b.done();
	state = b.state();
	state.pages[ TALK ].mine = ago( 31 );
	state.checked = 0;
	b.storage[ 'commons-replies:' + ME ] = JSON.stringify( state );
	wiki.edits = [];
	b = browser( wiki, b.storage );
	await b.done();
	assert.strictEqual( b.state().pages[ TALK ].rows.length, 1 );
	state = b.state();
	state.pages[ TALK ].rows[ 0 ].pend[ 0 ].ts = ago( 31 );
	state.checked = 0;
	b.storage[ 'commons-replies:' + ME ] = JSON.stringify( state );
	b = browser( wiki, b.storage );
	await b.done();
	assert.ok( !b.state().pages[ TALK ], 'and it goes when both are old' );
} );

ta( 'a page that was moved keeps what was waiting on it', async function () {
	var wiki = wikiWith( 5, 4 ), b = browser( wiki );
	await b.done();
	delete wiki.pages[ TALK ];
	b.due();
	b = browser( wiki, b.storage );
	await b.done();
	assert.strictEqual( b.state().pages[ TALK ].rows[ 0 ].gone, 1 );
} );

ta( 'a first round cut short does not turn the backlog into news', async function () {
	var wiki = wikiWith( 5, 4 ), b;
	wiki.fail = function ( q ) {
		return q.oldid && { code: 'ratelimited' };
	};
	b = browser( wiki );
	await b.done();
	assert.ok( b.state().pause > Date.now(), 'it was told to slow down and it does' );
	wiki.fail = null;
	b.due();
	b = browser( wiki, b.storage );
	await b.done();
	assert.strictEqual( b.state().pages[ TALK ].rows.length, 1 );
	assert.deepStrictEqual( b.notices, [] );
} );

ta( 'an answer read just before the page was left is still announced', async function () {
	var wiki = wikiWith( 5, 4 ), b = browser( wiki ), state;
	await b.done();
	state = b.state();
	state.unsaid = [ { a: 'Ann', title: 'S', key: 'x', ts: at( 6 ) } ];
	state.checked = 0;
	b.storage[ 'commons-replies:' + ME ] = JSON.stringify( state );
	b = browser( wiki, b.storage );
	await b.done();
	assert.deepStrictEqual( b.notices, [ 'Ann wrote to you in S' ] );
} );

ta( 'a browser with no room left does not ask every minute', async function () {
	var wiki = wikiWith( 5, 4 ), b, n;
	wiki.full = true;
	b = browser( wiki );
	await b.done();
	n = b.calls.length;
	assert.ok( n > 0 );
	await b.tick();
	await b.tick();
	assert.strictEqual( b.calls.length, n );
} );

ta( 'a muted thread says nothing, and one dismissed speaks again', async function () {
	var wiki = wikiWith( 5, 4 ), b = browser( wiki ), done = {};
	async function answered( mark ) {
		done[ lib.markKey( TALK, 'h-S' ) ] = mark;
		b.storage[ 'commons-replies-done:' + ME ] = JSON.stringify( done );
		wiki.pages[ TALK ].rev++;
		wiki.pages[ TALK ].thread.replies[ 0 ].replies.push( c( 'Bob', ago( 0 ) ) );
		b.due();
		b = browser( wiki, b.storage );
		await b.done();
		return b.notices.length;
	}
	await b.done();
	assert.strictEqual( await answered( { t: ago( 4 ), m: 1 } ), 0 );
	wiki.pages[ TALK ].thread.replies[ 0 ].replies.pop();
	wiki.pages[ TALK ].rev++;
	b.due();
	b = browser( wiki, b.storage );
	await b.done();
	assert.strictEqual( await answered( { t: ago( 4 ) } ), 1 );
} );

ta( 'what could not be stored is not announced, or it would be every time', async function () {
	var wiki = wikiWith( 5, 4 ), b = browser( wiki );
	await b.done();
	wiki.pages[ TALK ].rev = 3;
	wiki.pages[ TALK ].thread.replies[ 0 ].replies.push( c( 'Bob', ago( 0 ) ) );
	b.due();
	wiki.full = true;
	b = browser( wiki, b.storage );
	await b.done();
	assert.deepStrictEqual( b.notices, [] );
} );

ta( 'a page that cannot be read is tried three times and then left', async function () {
	var wiki = wikiWith( 5, 4 ), b, i, tried = 0;
	wiki.fail = function ( q ) {
		tried += q.oldid ? 1 : 0;
		return q.oldid && { code: 'internal_api_error' };
	};
	b = browser( wiki );
	await b.done();
	for ( i = 0; i < 4; i++ ) {
		b.due();
		b = browser( wiki, b.storage );
		await b.done();
	}
	assert.strictEqual( tried, 3 );
} );

ta( 'a page too slow to read is put off and does not stop the others', async function () {
	var wiki = wikiWith( 5, 4 ), other = wikiWith( 6, 4, 'User talk:Zoe' ), b, slow = 0, state;
	wiki.edits = wiki.edits.concat( other.edits );
	wiki.pages[ 'User talk:Zoe' ] = other.pages[ 'User talk:Zoe' ];
	wiki.pages[ 'User talk:Zoe' ].rev = 7;
	wiki.fail = function ( q ) {
		slow += q.oldid === 2 ? 1 : 0;
		return q.oldid === 2 && { code: 'http', data: { textStatus: 'timeout', xhr: { status: 0 } } };
	};
	b = browser( wiki );
	await b.done();
	state = b.state();
	assert.strictEqual( state.pages[ 'User talk:Zoe' ].rows.length, 1, 'the other was read' );
	assert.strictEqual( state.baseline, 1, 'and the round counts as done' );
	assert.ok( !state.pages[ TALK ].rev, 'the slow one is not taken for read' );
	b.due();
	b = browser( wiki, b.storage );
	await b.done();
	assert.strictEqual( slow, 1, 'nor asked for again at once' );
	state = b.state();
	state.pages[ TALK ].later = 1;
	state.checked = 0;
	b.storage[ 'commons-replies:' + ME ] = JSON.stringify( state );
	wiki.fail = null;
	b = browser( wiki, b.storage );
	await b.done();
	assert.strictEqual( b.state().pages[ TALK ].rows.length, 1, 'and later it is' );
} );

ta( 'the wiki giving up is the same as the browser giving up', async function () {
	var wiki = wikiWith( 5, 4 ), b;
	wiki.fail = function ( q ) {
		return q.oldid && { code: 'http', data: { textStatus: 'error', xhr: { status: 504 } } };
	};
	b = browser( wiki );
	await b.done();
	assert.ok( b.state().pages[ TALK ].later > Date.now() );
	assert.ok( !b.state().pages[ TALK ].tries && !b.state().pages[ TALK ].rev );
} );

ta( 'no connection ends the round, with nothing marked as read', async function () {
	var wiki = wikiWith( 5, 4 ), b;
	wiki.fail = function ( q ) {
		return q.oldid && { code: 'http', data: { textStatus: 'error', xhr: { status: 0 } } };
	};
	b = browser( wiki );
	await b.done();
	assert.ok( !b.state().baseline && !b.state().pages[ TALK ].rev && !b.state().pages[ TALK ].later );
} );

ta( 'hundreds of notices nobody touched are not read', async function () {
	var wiki = wikiWith( 5, null );
	wiki.edits[ 0 ].comment = 'FP promotion (via [[x]])';
	wiki.edits[ 0 ].revid = 2;
	var b = browser( wiki );
	await b.done();
	assert.ok( !b.calls.some( function ( q ) {
		return q.oldid;
	} ) );
} );

later.reduce( function ( before, next ) {
	return before.then( next );
}, Promise.resolve() ).then( function () {
	console.log( passed + ' assertion groups passed' );
}, function ( error ) {
	console.error( error );
	process.exit( 1 );
} );
