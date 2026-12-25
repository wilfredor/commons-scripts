/*
 * Tests for commons-sweep.js: the pure helpers and, against a wiki kept in
 * memory, what one press writes, where and in which order.
 * Run: node test/commons-sweep.test.js
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var SRC = path.join( __dirname, '..', 'src', 'commons-sweep.js' );
var S = require( SRC );
var FILER = require( path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ) );

var pass = 0;
function t( name, fn ) {
	fn();
	pass++;
	console.log( '  ok  ' + name );
}
// The ones that wait on the wiki run after the others, one at a time.
var queued = [];
function tLater( name, fn ) {
	queued.push( { name: name, fn: fn } );
}

var USER = 'Wilfredor';
var TALK_TITLE = 'User talk:Wilfredor';
var ARCHIVE_QI = 'User talk:Wilfredor/Archivo QI';
var ARCHIVE_FP = 'User talk:Wilfredor/Archivo FP';
var QUEUE = 'Category:Next QI Nominations by Wilfredor';
var VI_QUEUE = 'Category:Next VI Nominations by Wilfredor';
var NOM = 'Commons:Featured picture candidates/';
var VIA = ' (via [[User:Wilfredor/commons-sweep.js|commons-sweep]])';
var SIG_QICBOT = '--[[User:QICbot|QICbot]] ([[User talk:QICbot|<span class="signature-talk">' +
	'{{int:Talkpagelinktext}}</span>]])';
var SIG_FPCBOT = '/[[User:FPCBot|FPCBot]] ([[User talk:FPCBot|<span class="signature-talk">' +
	'{{int:Talkpagelinktext}}</span>]])';

// The top of User talk:Wilfredor, December 2026: the archiving bot's
// settings, which never move.
var TOP = '{{busy|message=Away for a while.}}\n{{archive box|auto=no}}\n' +
	'{{User:MiszaBot/config\n|archive = User talk:Wilfredor/Archive %(counter)d\n' +
	'|algo = old(7d)\n|counter = 17\n|maxarchivesize = 50K\n|minthreadsleft = 0\n' +
	'|minthreadstoarchive = 1\n|archiveheader = {{Talkarchive}}\n}}\n\n';

// QICbot as it writes in December 2026: the date in the heading and no
// spaces around it, the review after <br /> with {{s}} in it, one line per
// file, its signature after a blank line.
var QI_NEW = '==Quality Image Promotion (08 December 2026)==\n' +
	'{{QICpromoted|File:Palácio_Quitandinha,_Petropolis.jpg|Palácio Quitandinha, Petropolis. ' +
	'--[[User:Wilfredor|Wilfredor]] 11:32, 24 November 2026 (UTC) |<br />{{s}} Good quality. ' +
	'--[[User:Reviewer|Reviewer]] 12:32, 30 November 2026 (UTC)}}\n' +
	'{{QICpromoted|File:Person_in_winter_clothing_in_Quebec_City.jpg|A person. ' +
	'--[[User:Wilfredor|Wilfredor]] 11:32, 24 November 2026 (UTC) |}}\n\n' +
	SIG_QICBOT + ' 05:37, 8 December 2026 (UTC)\n';

// QICbot in 2018, as User talk:Wilfredor/Archive 54 has it.
var QI_OLD = '== Quality Image Promotion ==\n\n' +
	'{{QICpromoted|File:Metro_(supermarket)_08.jpg|Metro (supermarket) --[[User:Wilfredor|Wilfredor]] ' +
	'22:13, 16 June 2018 (UTC)|Good quality. -- [[User:Reviewer|Reviewer]] 07:42, 23 June 2018 (UTC)}}\n\n' +
	SIG_QICBOT + ' 05:18, 26 June 2018 (UTC)\n';

// A notice somebody answered, with a subsection: the section goes whole.
var QI_ANSWERED = '==Quality Image Promotion (01 December 2026)==\n' +
	'{{QICpromoted|File:Answered.jpg|Answered. --[[User:Wilfredor|Wilfredor]] 10:00, 25 November 2026 (UTC) |}}\n\n' +
	SIG_QICBOT + ' 05:30, 1 December 2026 (UTC)\n' +
	':Thank you! --[[User:Wilfredor|Wilfredor]] 10:00, 2 December 2026 (UTC)\n' +
	'=== More ===\nA word. --[[User:Friend|Friend]] 10:01, 2 December 2026 (UTC)\n';

// FPCBot in December 2026, with the tally and the gallery.
var FP_BOT = '== FP Promotion ==\n' +
	'{{FPpromotion|File:IBM Model M Spanish Keyboard.jpg|subpage=File:IBM Model M Spanish Keyboard.jpg|' +
	'support=10|oppose=0|neutral=0|gallerypage=Objects|gallerysection=Electronics}} ' +
	SIG_FPCBOT + ' 13:01, 25 November 2026 (UTC)\n';

// FPCBot in 2017, as User talk:Wilfredor/Archive 52 has it.
var FP_OLD = '== FP Promotion ==\n\n' +
	'{{FPpromotion|File:Caboclo by Jean-Baptiste Debret 1834.jpg}} ' + SIG_FPCBOT + ' 13:01, 3 June 2017 (UTC)\n';

// A set, as fpc-archiver.js writes it: the gallery first, then the notice.
var FP_SET = '== Set Promoted to FP: Cypraeidae shells ==\n' +
	'<gallery mode="packed-hover" heights="120px">\n' +
	'  File:Cypraea tigris 01.jpg|Cypraea tigris 01.jpg\n' +
	'  File:Cypraea tigris 02.jpg|Cypraea tigris 02.jpg\n' +
	'</gallery>\n' +
	'{{FPpromotionSet2|Cypraeidae shells|subpage=Set/Cypraeidae shells|support=8|oppose=0|neutral=0|' +
	'gallerypage=Animals/Shells|gallerysection=Cypraeidae}} /[[User:Closer|Closer]] 21:04, 1 December 2026 (UTC)\n';

// The notice to the creator, which FPCBot opens a section with as well.
var FP_CREATOR = '== FP Promotion ==\n' +
	'{{FPpromotedCreator|File:Mapo doufu.jpg|subpage=File:Mapo doufu.jpg}} ' +
	SIG_FPCBOT + ' 13:02, 3 December 2026 (UTC)\n';

// What stays: a conversation opened by a template that is not a notice, one
// with a notice pasted into it, and a section opened by a template no bot
// writes ({{VIpromoted}} does not exist; VICBot2 writes {{VICpromoted}}).
var CHAT = '== [[:File:Egg plant.jpg]] ==\n' +
	'{{#invoke:Autotranslate|autotranslate|1=File:Egg plant.jpg|2=Category:Food|3=|base=Idw}}\n' +
	'A question. --[[User:Someone|Someone]] 10:00, 1 December 2026 (UTC)\n';
var CHAT_PASTED = '== Congratulations ==\n' +
	'Well done! Look:\n{{FPpromotion|File:Pasted.jpg}}\n' +
	'--[[User:Friend|Friend]] 10:00, 2 December 2026 (UTC)\n';
var VI = '== Valued Image Promotion ==\n' +
	'{{VIpromoted|File:Shell.jpg|subpage=Shell.jpg}}\n--[[User:VICBot2|VICBot2]] 00:20, 8 December 2026 (UTC)\n';

// The page, each section followed by the blank line a bot or a reply leaves.
var TALK = TOP + [ QI_NEW, CHAT, FP_BOT, QI_OLD, CHAT_PASTED, FP_SET, VI, QI_ANSWERED, FP_CREATOR, FP_OLD ].join( '\n' );
var KEPT = TOP + CHAT + '\n' + CHAT_PASTED + '\n' + VI + '\n';

function trimEnd( s ) {
	return s.replace( /\s+$/, '' );
}
var MOVED_QI = [ QI_NEW, QI_OLD, QI_ANSWERED ].map( trimEnd );
var MOVED_FP = [ FP_BOT, FP_SET, FP_CREATOR, FP_OLD ].map( trimEnd );

var FILE_PAGE = '=={{int:filedesc}}==\n{{Information\n|description={{en|1=A goat.}}\n|source={{own}}\n' +
	'|author=[[User:Wilfredor|Wilfredor]]\n}}\n\n=={{int:license-header}}==\n{{self|cc-by-sa-4.0}}\n\n' +
	'[[Category:Goats]]\n[[Category:Next QI Nominations by Wilfredor]]\n[[Category:Animal faces]]\n';

/* ---------------------------------------------------------------- notices */

t( 'the promotion sections leave the talk page whole, each kind to its archive, and nothing else moves', function () {
	var cut = S.noticeSections( TALK );
	assert.strictEqual( cut.text, KEPT );
	assert.deepStrictEqual( cut.moved.qi, MOVED_QI );
	assert.deepStrictEqual( cut.moved.fp, MOVED_FP );
} );

t( 'every notice is counted with the file or set it names, underscores read as spaces', function () {
	var cut = S.noticeSections( TALK );
	assert.deepStrictEqual( cut.notices.qi.map( function ( n ) {
		return n.name;
	} ), [
		'File:Palácio Quitandinha, Petropolis.jpg',
		'File:Person in winter clothing in Quebec City.jpg',
		'File:Metro (supermarket) 08.jpg',
		'File:Answered.jpg'
	] );
	assert.deepStrictEqual( cut.notices.fp.map( function ( n ) {
		return n.template + ' ' + n.name;
	} ), [
		'FPpromotion File:IBM Model M Spanish Keyboard.jpg',
		'FPpromotionSet2 Cypraeidae shells',
		'FPpromotedCreator File:Mapo doufu.jpg',
		'FPpromotion File:Caboclo by Jean-Baptiste Debret 1834.jpg'
	] );
} );

t( 'a notice pasted into a conversation stays, and is reported', function () {
	var cut = S.noticeSections( TALK );
	assert.deepStrictEqual( cut.left, [ { kind: 'fp', template: 'FPpromotion', name: 'File:Pasted.jpg' } ] );
	assert.ok( cut.text.indexOf( CHAT_PASTED ) !== -1 );
} );

t( 'a page with nothing to archive comes back as it was', function () {
	var page = TOP + CHAT + '\n' + VI;
	var cut = S.noticeSections( page );
	assert.strictEqual( cut.text, page );
	assert.strictEqual( cut.moved.qi.length + cut.moved.fp.length, 0 );
	assert.strictEqual( S.noticeSections( '' ).text, '' );
} );

t( 'a page that opens with a notice has no top to keep', function () {
	var cut = S.noticeSections( FP_BOT + '\n' + CHAT );
	assert.strictEqual( cut.text, CHAT );
	assert.deepStrictEqual( cut.moved.fp, [ trimEnd( FP_BOT ) ] );
} );

t( 'what a section opens with decides', function () {
	assert.strictEqual( S.openingNotice( '== A ==\n<!-- moved here -->\n{{QICpromoted|File:A.jpg|n|r}}' ), 'qi' );
	assert.strictEqual( S.openingNotice( '== A ==\n{{Template:QICpromoted|File:A.jpg|n|r}}' ), 'qi' );
	assert.strictEqual( S.openingNotice( '== A ==\n{{qICpromoted|File:A.jpg|n|r}}' ), 'qi' );
	assert.strictEqual( S.openingNotice( '== A ==\n{{ FPpromotedUploader | File:A.jpg }}' ), 'fp' );
	assert.strictEqual( S.openingNotice( '== A ==\nHello {{QICpromoted|File:A.jpg|n|r}}' ), null );
	assert.strictEqual( S.openingNotice( '== A ==\n<gallery>\nFile:A.jpg\n</gallery>\n{{FPpromotion|File:A.jpg}}' ),
		null, 'only a set notice comes after a gallery' );
	assert.strictEqual( S.openingNotice( '== A ==\n{{VIpromoted|File:A.jpg}}' ), null );
	assert.strictEqual( S.openingNotice( '== FP Promotion ==' ), null );
} );

t( 'a talk page that changed meanwhile loses only the sections archived, as they were', function () {
	var cut = S.noticeSections( TALK ),
		moved = cut.moved.qi.concat( cut.moved.fp ),
		reply = ':Congratulations! --[[User:Friend|Friend]] 14:00, 9 December 2026 (UTC)\n',
		arrived = '\n==Quality Image Promotion (09 December 2026)==\n{{QICpromoted|File:New.jpg|n|r}}\n',
		again = S.withoutSections( TALK.replace( FP_BOT, FP_BOT + reply ) + arrived, moved );
	assert.strictEqual( again.missing, 1 );
	assert.strictEqual( again.text, TOP + CHAT + '\n' + FP_BOT + reply + '\n' + CHAT_PASTED + '\n' + VI + '\n' +
		arrived.slice( 1 ) );
	assert.deepStrictEqual( S.withoutSections( TALK, moved ), { text: KEPT, missing: 0 },
		'on a page that did not change, the same as the first cut' );
} );

t( 'the summary of the talk page says how many notices went where', function () {
	assert.strictEqual( S.talkSummary( S.noticeSections( TALK ), { qi: ARCHIVE_QI, fp: ARCHIVE_FP + ' 2' } ),
		'Archiving 4 QI promotion notices to [[User talk:Wilfredor/Archivo QI]] and 4 FP promotion notices to ' +
		'[[User talk:Wilfredor/Archivo FP 2]]' + VIA );
	assert.strictEqual( S.talkSummary( S.noticeSections( TOP + FP_OLD ), { fp: ARCHIVE_FP } ),
		'Archiving 1 FP promotion notice to [[User talk:Wilfredor/Archivo FP]]' + VIA );
} );

/* --------------------------------------------------------------- archives */

t( 'the archive pages and the queue are the account\'s own', function () {
	assert.deepStrictEqual( S.archivePages( USER ), { qi: ARCHIVE_QI, fp: ARCHIVE_FP,
		vi: 'User talk:Wilfredor/Archivo VI' } );
	assert.strictEqual( S.queueCategory( USER ), QUEUE );
} );

t( 'a full archive is followed by the next of its series', function () {
	var none = [ { title: ARCHIVE_QI, missing: true }, { title: ARCHIVE_QI + ' 2', missing: true } ];
	assert.deepStrictEqual( S.pickArchive( none, ARCHIVE_QI, 500 ), { title: ARCHIVE_QI, exists: false } );
	assert.deepStrictEqual( S.pickArchive( [ { title: ARCHIVE_QI, length: 1000 } ], ARCHIVE_QI, 500 ),
		{ title: ARCHIVE_QI, exists: true } );
	assert.deepStrictEqual( S.pickArchive( [ { title: ARCHIVE_QI, length: 149800 } ], ARCHIVE_QI, 500 ),
		{ title: ARCHIVE_QI + ' 2', exists: false } );
	assert.deepStrictEqual( S.pickArchive( [ { title: ARCHIVE_QI, length: 149800 },
		{ title: ARCHIVE_QI + ' 2', length: 3000 } ], ARCHIVE_QI, 500 ), { title: ARCHIVE_QI + ' 2', exists: true } );
	assert.deepStrictEqual( S.pickArchive( [], ARCHIVE_QI, 900000 ), { title: ARCHIVE_QI, exists: false },
		'a new page takes it all' );
} );

t( 'lengths are bytes, as MediaWiki counts them', function () {
	assert.strictEqual( S.byteLength( 'abc' ), 3 );
	assert.strictEqual( S.byteLength( 'Palácio' ), 8 );
	assert.strictEqual( S.byteLength( '🧹' ), 4 );
} );

t( 'the error code, from an Error or as mw.Api rejects', function () {
	var e = new Error( 'Edit conflict.' );
	e.code = 'editconflict';
	assert.strictEqual( S.errorCode( 'assertuserfailed' ), 'assertuserfailed' );
	assert.strictEqual( S.errorCode( e ), 'editconflict' );
	assert.strictEqual( S.errorCode( { error: { code: 'ratelimited' } } ), 'ratelimited' );
	assert.strictEqual( S.errorCode( undefined ), '' );
} );

/* ------------------------------------------------------------------ queue */

t( 'the queue category leaves the file page with its line, and nothing else changes', function () {
	assert.strictEqual( S.withoutCategory( FILE_PAGE, QUEUE ),
		FILE_PAGE.replace( '[[Category:Next QI Nominations by Wilfredor]]\n', '' ) );
} );

t( 'the category is found however MediaWiki would read it', function () {
	[
		'[[category:Next_QI_Nominations_by_Wilfredor]]',
		'[[Category: next QI  Nominations by Wilfredor |Goat]]',
		'[[ CATEGORY : Next QI Nominations by Wilfredor]]'
	].forEach( function ( link ) {
		var page = '[[Category:Goats]]\n' + link + '\n[[Category:Animal faces]]';
		assert.strictEqual( S.withoutCategory( page, 'Next QI Nominations by Wilfredor' ),
			'[[Category:Goats]]\n[[Category:Animal faces]]', link );
	} );
} );

t( 'a link among others on its line goes with the space before it', function () {
	assert.strictEqual( S.withoutCategory( '[[Category:Goats]] [[Category:Next QI Nominations by Wilfredor]] ' +
		'[[Category:Faces]]', QUEUE ), '[[Category:Goats]] [[Category:Faces]]' );
	assert.strictEqual( S.withoutCategory( '[[Category:Goats]]\n[[Category:Next QI Nominations by Wilfredor]]', QUEUE ),
		'[[Category:Goats]]\n', 'the last line, with no newline after it' );
} );

t( 'nothing to take out: another account\'s queue, a link to the category, a template', function () {
	assert.strictEqual( S.withoutCategory( '[[Category:Next QI Nominations by Wilfredor2]]', QUEUE ), null );
	assert.strictEqual( S.withoutCategory( 'See [[:Category:Next QI Nominations by Wilfredor]].', QUEUE ), null );
	assert.strictEqual( S.withoutCategory( '{{Next QI|Wilfredor}}', QUEUE ), null );
	assert.strictEqual( S.withoutCategory( FILE_PAGE, '' ), null );
} );

/* ----------------------------------------------------------------- source */

t( 'the page goes up as written: one nowiki from the first line to the last', function () {
	var lines = fs.readFileSync( SRC, 'utf8' ).replace( /\n$/, '' ).split( '\n' );
	assert.ok( /^\/\/ \[\[Category:User scripts by Wilfredor\|commons-sweep\]\] <nowiki>$/.test( lines[ 0 ] ) );
	assert.strictEqual( lines[ lines.length - 1 ], '// </nowiki>' );
	assert.ok( !/<\/nowiki\s*>/i.test( lines.slice( 1, -1 ).join( '\n' ) ) );
} );

t( 'every edit asserts the session and none is a bot edit', function () {
	var source = fs.readFileSync( SRC, 'utf8' );
	assert.ok( /var p = \{ action: 'edit', assert: 'user', formatversion: 2 \};/.test( source ) );
	assert.ok( !/\bbot\s*:/.test( source ) );
	assert.ok( !/setInterval|setTimeout\(\s*start/.test( source ), 'nothing runs by itself' );
} );

/* ------------------------------------------------------- a wiki in memory */

/**
 * A wiki that answers as mw.Api does: later, and refusing with two
 * arguments, the code and then the data. It refuses as MediaWiki would an
 * edit that asks to create a page that is there, to edit one that is not or
 * to replace a revision that is no longer the last one.
 *
 * opts.before( edit, wiki ) runs before each edit, to change the wiki under
 * it or to refuse it with a code.
 */
function wikiWith( pages, opts ) {
	opts = opts || {};
	var revid = 1000,
		w = { pages: {}, edits: [], reads: [], members: opts.members || [], viMembers: opts.viMembers || [] };
	function ok( value ) {
		return { then: function ( done ) {
			setTimeout( function () {
				done( value );
			} );
		} };
	}
	function no( code ) {
		return { then: function ( done, fail ) {
			setTimeout( function () {
				fail( code, { error: { code: code, info: 'The API refused: ' + code } } );
			} );
		} };
	}
	w.set = function ( title, text ) {
		w.pages[ title ] = { text: text, revid: ++revid };
	};
	Object.keys( pages ).forEach( function ( title ) {
		w.set( title, pages[ title ] );
	} );
	w.api = {
		get: function ( q ) {
			if ( q.list === 'categorymembers' && q.cmtitle === VI_QUEUE ) {
				return ok( { query: { categorymembers: w.viMembers.map( function ( title ) {
					return { ns: 6, title: title };
				} ) } } );
			}
			if ( q.list === 'categorymembers' ) {
				assert.strictEqual( q.cmtitle, QUEUE );
				assert.strictEqual( q.cmtype, 'file' );
				assert.strictEqual( q.cmsort, 'timestamp' );
				assert.strictEqual( q.cmdir, 'asc', 'oldest first' );
				var size = opts.queuePage || q.cmlimit,
					from = Number( q.cmcontinue || 0 ),
					res = { query: { categorymembers: w.members.slice( from, from + size ).map( function ( title ) {
						return { ns: 6, title: title };
					} ) } };
				if ( from + size < w.members.length ) {
					res[ 'continue' ] = { cmcontinue: String( from + size ), 'continue': '-||' };
				}
				return ok( res );
			}
			if ( q.prop === 'categoryinfo' ) {
				return ok( { query: { pages: q.titles.split( '|' ).map( function ( title ) {
					// The three of this author's, unless the test says otherwise.
					var n = ( opts.categories || { 'Quality images by Wilfredor': 1700,
						'Featured pictures by User:Wilfredor': 216, 'Valued images by Wilfredor': 110 } )[
						title.replace( /^Category:/, '' ) ];
					return n === undefined ? { title: title, missing: true } :
						{ title: title, categoryinfo: { files: n } };
				} ) } } );
			}
			if ( q.prop === 'categories' ) {
				return ok( { query: { pages: q.titles.split( '|' ).map( function ( title ) {
					var p = w.pages[ title ];
					if ( !p ) {
						return { title: title, missing: true };
					}
					return { title: title, categories: q.clcategories.split( '|' ).filter( function ( name ) {
						return p.text.indexOf( '[[' + name + ']]' ) !== -1;
					} ).map( function ( name ) {
						return { title: name };
					} ) };
				} ) } } );
			}
			if ( q.prop === 'info' ) {
				return ok( { query: { pages: q.titles.split( '|' ).map( function ( title ) {
					var p = w.pages[ title ];
					return p ? { title: title, length: Buffer.byteLength( p.text ) } : { title: title, missing: true };
				} ) } } );
			}
			assert.ok( q.prop === 'revisions' || q.prop === 'revisions|imageinfo', q.prop );
			w.reads.push( q.titles );
			return ok( { query: { pages: q.titles.split( '|' ).map( function ( title ) {
				var page = w.pages[ title ];
				if ( !page ) {
					return { title: title, missing: true };
				}
				var out = { title: title, revisions: [ { revid: page.revid, timestamp: 'T' + page.revid,
					slots: { main: { content: page.text } } } ] };
				if ( q.prop === 'revisions|imageinfo' ) {
					out.imageinfo = [ { user: ( opts.uploader || {} )[ title ] || USER } ];
				}
				return out;
			} ) } } );
		},
		postWithToken: function ( token, q ) {
			assert.strictEqual( token, 'csrf' );
			assert.strictEqual( q.action, 'edit' );
			assert.strictEqual( q.assert, 'user', 'every edit asserts the session' );
			var refusal = opts.before && opts.before( q, w );
			if ( refusal ) {
				return no( refusal );
			}
			var p = w.pages[ q.title ];
			if ( q.createonly && p ) {
				return no( 'articleexists' );
			}
			if ( q.nocreate && !p ) {
				return no( 'missingtitle' );
			}
			if ( q.baserevid && p && q.baserevid !== p.revid ) {
				return no( 'editconflict' );
			}
			w.edits.push( q );
			w.set( q.title, q.appendtext !== undefined ? ( p ? p.text : '' ) + q.appendtext : q.text );
			return ok( { edit: { result: 'Success', title: q.title, newrevid: w.pages[ q.title ].revid } } );
		}
	};
	return w;
}

function titlesEdited( w ) {
	return w.edits.map( function ( e ) {
		return e.title;
	} );
}

/* ------------------------------------------------------- the talk archive */

tLater( 'archives first, each kind to its own page, then the talk page as it is now', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TALK } ),
		read = w.pages[ TALK_TITLE ].revid,
		events = [];
	return S.archiveNotices( w.api, { user: USER, onProgress: function ( ev ) {
		events.push( ev.kind );
	} } ).then( function ( r ) {
		assert.deepStrictEqual( titlesEdited( w ), [ ARCHIVE_QI, ARCHIVE_FP, TALK_TITLE ] );
		assert.strictEqual( w.pages[ ARCHIVE_QI ].text, '{{Talkarchive}}\n\n' + MOVED_QI.join( '\n\n' ) );
		assert.strictEqual( w.pages[ ARCHIVE_FP ].text, '{{Talkarchive}}\n\n' + MOVED_FP.join( '\n\n' ) );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, KEPT );
		assert.ok( w.edits[ 0 ].createonly && w.edits[ 1 ].createonly, 'a new archive is made, never written over' );
		assert.strictEqual( w.edits[ 0 ].summary, 'Archiving 4 promotion notices from [[User talk:Wilfredor]]' + VIA );
		assert.strictEqual( w.edits[ 2 ].baserevid, read );
		assert.ok( w.edits[ 2 ].nocreate );
		assert.deepStrictEqual( w.reads, [ TALK_TITLE, TALK_TITLE ], 'read again before it is saved' );
		assert.deepStrictEqual( r.sections, { qi: 3, fp: 4, vi: 0 } );
		assert.deepStrictEqual( r.written, { qi: ARCHIVE_QI, fp: ARCHIVE_FP } );
		assert.strictEqual( r.missing, 0 );
		assert.deepStrictEqual( events, [ 'read', 'archived', 'archived', 'saved' ] );
	} );
} );

tLater( 'an archive that is there is added to, never written over', function () {
	var old = '{{Talkarchive}}\n\n== Quality Image Promotion ==\n{{QICpromoted|File:Older.jpg|n|r}}',
		w = wikiWith( { 'User talk:Wilfredor': TOP + QI_NEW, 'User talk:Wilfredor/Archivo QI': old } );
	return S.archiveNotices( w.api, { user: USER } ).then( function () {
		assert.strictEqual( w.pages[ ARCHIVE_QI ].text, old + '\n\n' + trimEnd( QI_NEW ) );
		assert.strictEqual( w.edits[ 0 ].appendtext, '\n\n' + trimEnd( QI_NEW ) );
		assert.ok( w.edits[ 0 ].nocreate && w.edits[ 0 ].text === undefined );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, TOP );
		assert.deepStrictEqual( titlesEdited( w ), [ ARCHIVE_QI, TALK_TITLE ], 'no FP archive with no FP notice' );
	} );
} );

tLater( 'a press after one that stopped halfway does not archive the same section twice', function () {
	// The last press wrote the QI archive and stopped before the talk page.
	var before = '{{Talkarchive}}\n\n' + trimEnd( QI_NEW ),
		w = wikiWith( { 'User talk:Wilfredor': TALK, 'User talk:Wilfredor/Archivo QI': before } );
	return S.archiveNotices( w.api, { user: USER } ).then( function ( r ) {
		assert.strictEqual( w.pages[ ARCHIVE_QI ].text, before + '\n\n' + MOVED_QI.slice( 1 ).join( '\n\n' ) );
		assert.strictEqual( w.edits[ 0 ].summary, 'Archiving 2 promotion notices from [[User talk:Wilfredor]]' + VIA,
			'the summary counts what was written' );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, KEPT, 'and the talk page loses all three' );
		assert.strictEqual( r.sections.qi, 3 );
	} );
} );

tLater( 'an archive that has them all is not written to', function () {
	var before = '{{Talkarchive}}\n\n' + trimEnd( QI_NEW ),
		w = wikiWith( { 'User talk:Wilfredor': TOP + QI_NEW, 'User talk:Wilfredor/Archivo QI': before } );
	return S.archiveNotices( w.api, { user: USER } ).then( function () {
		assert.deepStrictEqual( titlesEdited( w ), [ TALK_TITLE ] );
		assert.strictEqual( w.pages[ ARCHIVE_QI ].text, before );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, TOP );
	} );
} );

tLater( 'a full archive is followed by the next of its series, made with the header', function () {
	var full = '{{Talkarchive}}\n\n' + new Array( 150001 ).join( 'x' ),
		w = wikiWith( { 'User talk:Wilfredor': TOP + QI_NEW, 'User talk:Wilfredor/Archivo QI': full } );
	return S.archiveNotices( w.api, { user: USER } ).then( function ( r ) {
		assert.strictEqual( w.pages[ ARCHIVE_QI ].text, full, 'the full one is left alone' );
		assert.strictEqual( w.pages[ ARCHIVE_QI + ' 2' ].text, '{{Talkarchive}}\n\n' + trimEnd( QI_NEW ) );
		assert.strictEqual( r.written.qi, ARCHIVE_QI + ' 2' );
		assert.ok( /to \[\[User talk:Wilfredor\/Archivo QI 2\]\]/.test( w.edits[ 1 ].summary ) );
	} );
} );

tLater( 'an archive another tab made a moment ago is added to', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TOP + QI_NEW }, {
		before: function ( q, wiki ) {
			if ( q.title === ARCHIVE_QI && q.createonly && !wiki.pages[ ARCHIVE_QI ] ) {
				wiki.set( ARCHIVE_QI, '{{Talkarchive}}\n\nFrom the other tab.' );
			}
		}
	} );
	return S.archiveNotices( w.api, { user: USER } ).then( function () {
		assert.strictEqual( w.pages[ ARCHIVE_QI ].text,
			'{{Talkarchive}}\n\nFrom the other tab.\n\n' + trimEnd( QI_NEW ) );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, TOP );
	} );
} );

tLater( 'a notice QICbot posts while the archives are written stays on the talk page', function () {
	var arrived = '\n==Quality Image Promotion (09 December 2026)==\n{{QICpromoted|File:New.jpg|n|r}}\n',
		w = wikiWith( { 'User talk:Wilfredor': TALK }, {
			before: function ( q, wiki ) {
				if ( q.title === ARCHIVE_QI ) {
					wiki.set( TALK_TITLE, wiki.pages[ TALK_TITLE ].text + arrived );
				}
			}
		} );
	return S.archiveNotices( w.api, { user: USER } ).then( function ( r ) {
		assert.strictEqual( w.pages[ TALK_TITLE ].text, KEPT + arrived.slice( 1 ) );
		assert.strictEqual( r.missing, 0 );
	} );
} );

tLater( 'a section answered while it was archived stays, and is reported', function () {
	var reply = ':Thanks! --[[User:Wilfredor|Wilfredor]] 14:00, 9 December 2026 (UTC)\n',
		w = wikiWith( { 'User talk:Wilfredor': TALK }, {
			before: function ( q, wiki ) {
				if ( q.title === ARCHIVE_FP ) {
					wiki.set( TALK_TITLE, wiki.pages[ TALK_TITLE ].text.replace( FP_BOT, FP_BOT + reply ) );
				}
			}
		} );
	return S.archiveNotices( w.api, { user: USER } ).then( function ( r ) {
		assert.strictEqual( r.missing, 1 );
		assert.ok( w.pages[ TALK_TITLE ].text.indexOf( FP_BOT + reply ) !== -1 );
		assert.ok( w.pages[ ARCHIVE_FP ].text.indexOf( trimEnd( FP_BOT ) ) !== -1, 'the archive has it as it was' );
	} );
} );

tLater( 'an edit conflict on the talk page is met by reading it again', function () {
	var tries = 0,
		w = wikiWith( { 'User talk:Wilfredor': TALK }, {
			before: function ( q, wiki ) {
				if ( q.title === TALK_TITLE && !tries++ ) {
					wiki.set( TALK_TITLE, wiki.pages[ TALK_TITLE ].text + '\n== Hello ==\nHi.\n' );
				}
			}
		} );
	return S.archiveNotices( w.api, { user: USER } ).then( function () {
		assert.strictEqual( tries, 2 );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, KEPT + '== Hello ==\nHi.\n' );
	} );
} );

tLater( 'a dry run writes nothing and says where each kind would go', function () {
	var full = '{{Talkarchive}}\n\n' + new Array( 150001 ).join( 'x' ),
		w = wikiWith( { 'User talk:Wilfredor': TALK, 'User talk:Wilfredor/Archivo FP': full } );
	return S.archiveNotices( w.api, { user: USER, dryRun: true } ).then( function ( r ) {
		assert.strictEqual( w.edits.length, 0 );
		assert.deepStrictEqual( r.written, { qi: ARCHIVE_QI, fp: ARCHIVE_FP + ' 2' } );
		assert.deepStrictEqual( r.sections, { qi: 3, fp: 4, vi: 0 } );
	} );
} );

tLater( 'nothing to archive: one read and no edit', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TOP + CHAT } );
	return S.archiveNotices( w.api, { user: USER } ).then( function ( r ) {
		assert.strictEqual( w.edits.length, 0 );
		assert.deepStrictEqual( w.reads, [ TALK_TITLE ] );
		assert.deepStrictEqual( r.sections, { qi: 0, fp: 0, vi: 0 } );
	} );
} );

tLater( 'a session that has ended stops before the talk page is touched', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TALK }, {
		before: function () {
			return 'assertuserfailed';
		}
	} );
	return S.archiveNotices( w.api, { user: USER } ).then( function () {
		assert.fail( 'it should have stopped' );
	}, function ( err ) {
		assert.strictEqual( S.errorCode( err ), 'assertuserfailed' );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, TALK );
	} );
} );

/* ------------------------------------------------------------- the queue */

tLater( 'a file leaves the queue in one edit, pinned to the revision read', function () {
	var w = wikiWith( { 'File:Goat.jpg': FILE_PAGE } ),
		read = w.pages[ 'File:Goat.jpg' ].revid;
	return S.takeOutOfQueue( w.api, 'File:Goat.jpg', QUEUE, 'Nominated for QI' ).then( function ( r ) {
		assert.deepStrictEqual( r, { done: true } );
		var e = w.edits[ 0 ];
		assert.strictEqual( e.baserevid, read );
		assert.ok( e.nocreate && e.minor );
		assert.strictEqual( e.summary, 'Nominated for QI, out of [[:' + QUEUE + ']]' + VIA );
		assert.strictEqual( w.pages[ 'File:Goat.jpg' ].text,
			FILE_PAGE.replace( '[[Category:Next QI Nominations by Wilfredor]]\n', '' ) );
	} );
} );

tLater( 'a file a template puts in the queue is left, with the reason', function () {
	var w = wikiWith( { 'File:Goat.jpg': '{{Next QI|Wilfredor}}' } );
	return S.takeOutOfQueue( w.api, 'File:Goat.jpg', QUEUE, 'Nominated for QI' ).then( function ( r ) {
		assert.ok( /plantilla/.test( r.skipped ) );
		assert.strictEqual( w.edits.length, 0 );
	} );
} );

tLater( 'the queue is read oldest first, a part at a time', function () {
	var w = wikiWith( {}, { members: [ 'File:A.jpg', 'File:B.jpg', 'File:C.jpg' ], queuePage: 2 } );
	return S.listQueue( w.api, QUEUE ).then( function ( one ) {
		assert.deepStrictEqual( one, { titles: [ 'File:A.jpg', 'File:B.jpg' ], cont: '2' } );
		return S.listQueue( w.api, QUEUE, one.cont );
	} ).then( function ( two ) {
		assert.deepStrictEqual( two, { titles: [ 'File:C.jpg' ], cont: null } );
	} );
} );

/* --------------------------------------------------------- one press, all */

function fakeUi() {
	var ui = { lines: [], parts: [], statuses: [] };
	ui.log = function ( icon, text, title ) {
		ui.lines.push( icon + ' ' + ( title ? title + ': ' : '' ) + text );
	};
	ui.progress = function ( part, frac, status ) {
		assert.ok( frac >= 0 && frac <= 1, part + ' at ' + frac );
		if ( ui.parts[ ui.parts.length - 1 ] !== part ) {
			ui.parts.push( part );
		}
		if ( status ) {
			ui.statuses.push( status );
		}
	};
	return ui;
}

function inQueue( name ) {
	return '{{Information|description=' + name + '}}\n[[Category:Goats]]\n' +
		'[[Category:Next QI Nominations by Wilfredor]]\n';
}

var NOTHING_READY = { done: [], left: [], failed: [], waiting: 0, stopped: false };

// fpc-archiver.js, telling what it did as archiveReady does.
function archiverDoing( report, seen ) {
	return {
		archiveReady: function ( api, opts ) {
			seen.fpc = opts;
			opts.onProgress( { kind: 'list', total: 3 } );
			opts.onProgress( { kind: 'loaded', done: 3, total: 3 } );
			opts.onProgress( { kind: 'plan', count: report.done.length, left: report.left.length,
				waiting: report.waiting, plan: [] } );
			report.done.forEach( function ( x, i ) {
				opts.onProgress( { kind: 'start', index: i + 1, count: report.done.length, nomPage: x.nomPage,
					action: x.action } );
				opts.onProgress( { kind: 'step', nomPage: x.nomPage, line: 'Gallery updated' } );
				opts.onProgress( { kind: 'end', index: i + 1, count: report.done.length, nomPage: x.nomPage,
					action: x.action, outcome: x } );
			} );
			return Promise.resolve( report );
		}
	};
}

// commons-nominator.js, answering one round of the queue at a time.
function nominatorDoing( rounds, seen ) {
	seen.queue = [];
	return {
		dailyCap: 5,
		nominateQueue: function ( titles, api, opts ) {
			var r = rounds.shift();
			seen.queue.push( { titles: titles.join( ',' ), max: opts.max, dryRun: opts.dryRun } );
			opts.onProgress( { kind: 'cap', used: r.used, left: r.left } );
			r.picked.forEach( function ( title, i ) {
				opts.onProgress( { kind: 'picked', title: title, count: i + 1, left: r.left } );
			} );
			return Promise.resolve( { done: opts.dryRun ? [] : r.picked, picked: r.picked,
				refused: r.refused || [], used: r.used, left: r.left, lines: {} } );
		}
	};
}

function sweep( w, archiver, nominator, extra ) {
	var ui = fakeUi(),
		d = {
			api: w.api, user: USER, ui: ui, pauseMs: 0, dryRun: false,
			shouldStop: function () {
				return false;
			},
			archiver: function () {
				return archiver instanceof Error ? Promise.reject( archiver ) : Promise.resolve( archiver );
			},
			nominator: function () {
				return Promise.resolve( nominator );
			},
			filer: function () {
				return Promise.resolve( FILER.offered() );
			}
		};
	Object.keys( extra || {} ).forEach( function ( k ) {
		d[ k ] = extra[ k ];
	} );
	return S.runSweep( d ).then( function ( lines ) {
		return { lines: lines, ui: ui };
	} );
}

tLater( 'one press: the FPC that are ready, then the queue, then the talk page', function () {
	var pages = { 'User talk:Wilfredor': TALK },
		members = [],
		seen = {};
	[ 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6' ].forEach( function ( n ) {
		pages[ 'File:' + n + '.jpg' ] = inQueue( n );
		members.push( 'File:' + n + '.jpg' );
	} );
	var w = wikiWith( pages, { members: members } ),
		report = {
			done: [ { nomPage: NOM + 'File:A.jpg', action: 'close', result: 'featured', note: 'closed and archived',
				partial: false } ],
			left: [ { nomPage: NOM + 'File:B.jpg', why: 'alternatives, which the closer picks from' } ],
			failed: [], waiting: 4, stopped: false
		};
	return sweep( w, archiverDoing( report, seen ), nominatorDoing( [ {
		used: 1, left: 4, picked: [ 'File:Q1.jpg', 'File:Q2.jpg' ],
		refused: [
			{ title: 'File:Q3.jpg', code: 'qi', why: 'Already a Quality Image' },
			{ title: 'File:Q4.jpg', code: 'small', why: 'Under 2 megapixels' },
			{ title: 'File:Q5.jpg', code: 'listed', why: 'Already nominated' }
		]
	} ], seen ) ).then( function ( out ) {
		assert.deepStrictEqual( out.ui.parts, [ 'fpc', 'qi', 'vi', 'file', 'queue', 'talk', 'report' ] );
		assert.strictEqual( seen.fpc.dryRun, false );
		assert.deepStrictEqual( seen.queue, [ { titles: members.join( ',' ), max: undefined, dryRun: false } ] );
		// Only the files done with leave the queue, nominated first.
		assert.deepStrictEqual( titlesEdited( w ), [ 'File:Q1.jpg', 'File:Q2.jpg', 'File:Q3.jpg', 'File:Q5.jpg',
			ARCHIVE_QI, ARCHIVE_FP, TALK_TITLE ] );
		assert.strictEqual( w.edits[ 0 ].summary, 'Nominated for QI, out of [[:' + QUEUE + ']]' + VIA );
		assert.strictEqual( w.edits[ 2 ].summary, 'Already a Quality Image, out of [[:' + QUEUE + ']]' + VIA );
		assert.strictEqual( w.edits[ 3 ].summary, 'Already nominated for QI, out of [[:' + QUEUE + ']]' + VIA );
		assert.strictEqual( w.pages[ 'File:Q4.jpg' ].text, inQueue( 'Q4' ), 'a file refused for another reason stays' );
		assert.strictEqual( w.pages[ 'File:Q6.jpg' ].text, inQueue( 'Q6' ) );
		assert.deepStrictEqual( out.lines, [
			'FPC: 1 cerrada, 0 confirmadas, 0 archivadas, 1 para revisar.',
			'QI: 2 nominadas, 4 archivos salieron de la cola.',
			'Discusión: 4 avisos QI y 4 avisos FP archivados.'
		] );
		[
			'ℹ FPC: 1 lista para cerrar o archivar, 4 siguen en votación o esperando a FPCBot, 1 necesita revisión a mano.',
			'✓ ' + NOM + 'File:A.jpg: Cerrada, destacada',
			'⚠ ' + NOM + 'File:B.jpg: Para revisar a mano: alternatives, which the closer picks from',
			'ℹ QI: hoy llevas 1 de 5 nominaciones; quedan 4.',
			'✓ File:Q1.jpg: Nominada a QI',
			'→ File:Q3.jpg: Ya es QI: sale de la cola',
			'⚠ File:Q4.jpg: Se queda en la cola: Under 2 megapixels',
			'→ File:Q5.jpg: Ya está en la lista de candidatas: sale de la cola',
			'✓ ' + ARCHIVE_QI + ': Archivados 4 avisos QI en 3 secciones',
			'✓ ' + ARCHIVE_FP + ': Archivados 4 avisos FP en 4 secciones',
			'⚠ 1 aviso se queda en tu discusión: están dentro de una conversación, no en una sección propia.'
		].forEach( function ( line ) {
			assert.ok( out.ui.lines.indexOf( line ) !== -1, 'the panel says: ' + line + '\n' + out.ui.lines.join( '\n' ) );
		} );
	} );
} );

tLater( 'when the first part of the queue runs out, the next is read for what is left of the day', function () {
	var pages = { 'User talk:Wilfredor': TOP },
		members = [],
		seen = {};
	[ 'A', 'B', 'C', 'D', 'E' ].forEach( function ( n ) {
		pages[ 'File:' + n + '.jpg' ] = inQueue( n );
		members.push( 'File:' + n + '.jpg' );
	} );
	var w = wikiWith( pages, { members: members, queuePage: 2 } );
	return sweep( w, archiverDoing( NOTHING_READY, seen ), nominatorDoing( [
		{ used: 2, left: 3, picked: [ 'File:A.jpg' ],
			refused: [ { title: 'File:B.jpg', code: 'notOwn', why: 'not your own work' } ] },
		{ used: 3, left: 2, picked: [ 'File:C.jpg', 'File:D.jpg' ] }
	], seen ) ).then( function ( out ) {
		assert.deepStrictEqual( seen.queue.map( function ( q ) {
			return [ q.titles, q.max ];
		} ), [ [ 'File:A.jpg,File:B.jpg', undefined ], [ 'File:C.jpg,File:D.jpg', 2 ] ] );
		assert.deepStrictEqual( titlesEdited( w ), [ 'File:A.jpg', 'File:C.jpg', 'File:D.jpg' ] );
		assert.strictEqual( out.lines[ 1 ], 'QI: 3 nominadas, 3 archivos salieron de la cola.' );
	} );
} );

tLater( 'with the day\'s five already nominated, nothing is', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TOP, 'File:A.jpg': inQueue( 'A' ) }, { members: [ 'File:A.jpg' ] } );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [
		{ used: 5, left: 0, picked: [] }
	], {} ) ).then( function ( out ) {
		assert.strictEqual( w.edits.length, 0 );
		assert.ok( out.ui.lines.indexOf( 'ℹ QI: hoy llevas 5 de 5 nominaciones; no queda ninguna.' ) !== -1 );
		assert.strictEqual( out.lines[ 1 ], 'QI: 0 nominadas, 0 archivos salieron de la cola.' );
	} );
} );

tLater( 'a part that fails is reported and the next one still runs', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TOP + QI_NEW } );
	return sweep( w, new Error( 'fpc-archiver.js no respondió.' ), nominatorDoing( [], {} ) ).then( function ( out ) {
		assert.strictEqual( out.ui.lines[ 0 ], '✗ FPC: fpc-archiver.js no respondió.' );
		assert.ok( out.ui.lines.indexOf( 'ℹ QI: la cola ' + QUEUE + ' está vacía.' ) !== -1 );
		assert.deepStrictEqual( titlesEdited( w ), [ ARCHIVE_QI, TALK_TITLE ] );
		assert.strictEqual( out.lines.length, 2 );
	} );
} );

tLater( 'a session that has ended stops all that comes after, however it is reported', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TALK, 'File:A.jpg': inQueue( 'A' ) }, { members: [ 'File:A.jpg' ] }),
		nominator = { dailyCap: 5, nominateQueue: function () {
			// commons-nominator.js passes on the bare code mw.Api rejects with.
			return Promise.reject( 'assertuserfailed' );
		} };
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominator ).then( function () {
		assert.fail( 'it should have stopped' );
	}, function ( err ) {
		assert.strictEqual( err, 'assertuserfailed' );
		assert.strictEqual( w.edits.length, 0, 'the talk page was not touched' );
	} );
} );

function inViQueue( name ) {
	return '{{Information|description=' + name + '}}\n[[Category:Goats]]\n' +
		'[[Category:Next VI Nominations by Wilfredor]]\n';
}

tLater( 'the VI queue: what is nominated or done with leaves it, the rest stays', function () {
	var pages = { 'User talk:Wilfredor': TOP }, vi = [], seen = [];
	[ 'V1', 'V2', 'V3', 'V4', 'V5' ].forEach( function ( n ) {
		pages[ 'File:' + n + '.jpg' ] = inViQueue( n );
		vi.push( 'File:' + n + '.jpg' );
	} );
	var w = wikiWith( pages, { viMembers: vi } ),
		nominator = nominatorDoing( [], {} );
	nominator.nominateVicQueue = function ( titles, api, opts ) {
		seen.push( { titles: titles.join( ',' ), dryRun: opts.dryRun } );
		opts.onProgress( { kind: 'cap', today: 1, week: 4, perDay: 2, perWeek: 10, left: 1 } );
		opts.onProgress( { kind: 'picked', title: 'File:V1.jpg', count: 1, left: 1 } );
		return Promise.resolve( { done: opts.dryRun ? [] : [ 'File:V1.jpg' ], picked: [ 'File:V1.jpg' ],
			scopes: { 'File:V1.jpg': '[[:Category:Goats|Goat]] (domesticated mammal)' },
			refused: [
				{ title: 'File:V2.jpg', code: 'listed', why: 'already on the VIC candidate list' },
				{ title: 'File:V3.jpg', code: 'noPlan', why: 'it has no scope in User:Wilfredor/vic-candidates.json' },
				{ title: 'File:V4.jpg', code: 'scopeTaken', why: 'its scope already has a Valued Image' },
				{ title: 'File:V5.jpg', code: 'failed', why: 'the nomination could not be written (ratelimited)' }
			] } );
	};
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominator ).then( function ( out ) {
		assert.deepStrictEqual( seen, [ { titles: vi.join( ',' ), dryRun: false } ] );
		assert.deepStrictEqual( titlesEdited( w ), [ 'File:V1.jpg', 'File:V2.jpg', 'File:V4.jpg' ] );
		assert.strictEqual( w.edits[ 0 ].summary, 'Nominated for VI, out of [[:' + VI_QUEUE + ']]' + VIA );
		assert.strictEqual( w.edits[ 2 ].summary, 'Its scope already has a Valued Image, out of [[:' + VI_QUEUE + ']]' + VIA );
		assert.strictEqual( w.pages[ 'File:V1.jpg' ].text.indexOf( 'Next VI Nominations' ), -1 );
		assert.strictEqual( w.pages[ 'File:V3.jpg' ].text, inViQueue( 'V3' ), 'no scope: it stays' );
		assert.strictEqual( w.pages[ 'File:V5.jpg' ].text, inViQueue( 'V5' ), 'not written: it stays' );
		assert.ok( out.lines.indexOf( 'VI: 1 nominada, 3 archivos salieron de la cola.' ) !== -1, out.lines.join( '\n' ) );
		assert.ok( out.ui.lines.indexOf( '✓ File:V1.jpg: Nominada a VI, ámbito [[:Category:Goats|Goat]] (domesticated mammal)' ) !== -1,
			out.ui.lines.join( '\n' ) );
		assert.ok( out.ui.lines.indexOf( '⚠ File:V3.jpg: Se queda en la cola de VI: it has no scope in User:Wilfredor/vic-candidates.json' ) !== -1 );
		assert.ok( out.ui.lines.indexOf( 'ℹ VI: hoy llevas 1 de 2 y esta semana 4 de 10; 1 queda hoy.' ) !== -1, out.ui.lines.join( '\n' ) );
	} );
} );

tLater( 'an empty VI queue asks nothing and says nothing, and a dry run takes nothing out', function () {
	var asked = 0, w2,
		nominator = nominatorDoing( [], {} );
	nominator.nominateVicQueue = function () {
		asked++;
		return Promise.resolve( { done: [], picked: [], refused: [], scopes: {} } );
	};
	var w = wikiWith( { 'User talk:Wilfredor': TOP } );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominator ).then( function ( out ) {
		assert.strictEqual( asked, 0 );
		assert.ok( !out.lines.some( function ( l ) { return /^VI/.test( l ); } ), out.lines.join( '\n' ) );
		w2 = wikiWith( { 'User talk:Wilfredor': TOP, 'File:V1.jpg': inViQueue( 'V1' ) }, { viMembers: [ 'File:V1.jpg' ] });
		var n2 = nominatorDoing( [], {} );
		n2.nominateVicQueue = function ( titles, api, opts ) {
			return Promise.resolve( { done: [], picked: [ 'File:V1.jpg' ], scopes: {},
				refused: [ { title: 'File:V2.jpg', code: 'listed', why: 'x' } ], dryRun: opts.dryRun } );
		};
		return sweep( w2, archiverDoing( NOTHING_READY, {} ), n2, { dryRun: true } );
	} ).then( function ( out ) {
		assert.ok( out.lines.indexOf( 'VI: 1 nominada (ensayo).' ) !== -1, out.lines.join( '\n' ) );
		assert.strictEqual( w2.edits.length, 0, 'a dry run takes nothing out of the queue' );
	} );
} );

tLater( 'a commons-nominator.js without the VI queue is said so, and nothing leaves it', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TOP, 'File:V1.jpg': inViQueue( 'V1' ) }, { viMembers: [ 'File:V1.jpg' ] });
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function ( out ) {
		assert.strictEqual( w.edits.length, 0 );
		assert.ok( out.ui.lines.indexOf( 'ℹ VI: esta versión de commons-nominator.js no nomina a VI desde la cola.' ) !== -1 );
	} );
} );

tLater( 'Commons asking for a slower pace leaves the rest of the queue for the next press', function () {
	var pages = { 'User talk:Wilfredor': TOP },
		members = [];
	[ 'A', 'B', 'C' ].forEach( function ( n ) {
		pages[ 'File:' + n + '.jpg' ] = inQueue( n );
		members.push( 'File:' + n + '.jpg' );
	} );
	var w = wikiWith( pages, { members: members, before: function ( q ) {
		return q.title === 'File:B.jpg' ? 'ratelimited' : null;
	} } );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [
		{ used: 0, left: 5, picked: [ 'File:A.jpg', 'File:B.jpg', 'File:C.jpg' ] }
	], {} ) ).then( function ( out ) {
		assert.deepStrictEqual( titlesEdited( w ), [ 'File:A.jpg' ] );
		assert.ok( out.ui.lines.some( function ( l ) {
			return /^⚠ 2 archivos siguen en la cola: Commons pidió más calma/.test( l );
		} ), out.ui.lines.join( '\n' ) );
		assert.strictEqual( out.lines[ 1 ], 'QI: 3 nominadas, 1 archivo salió de la cola.' );
	} );
} );

tLater( 'Detener: nothing more starts once it is pressed', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TALK } ),
		stop = false,
		archiver = { archiveReady: function () {
			stop = true;
			return Promise.resolve( NOTHING_READY );
		} };
	return sweep( w, archiver, nominatorDoing( [], {} ), { shouldStop: function () {
		return stop;
	} } ).then( function ( out ) {
		assert.strictEqual( out.lines.length, 1 );
		assert.strictEqual( w.edits.length, 0 );
	} );
} );

tLater( 'a dry run writes nothing anywhere and still says what it would do', function () {
	var w = wikiWith( { 'User talk:Wilfredor': TALK, 'File:Q1.jpg': inQueue( 'Q1' ), 'File:Q2.jpg': inQueue( 'Q2' ) },
			{ members: [ 'File:Q1.jpg', 'File:Q2.jpg' ] } ),
		seen = {};
	return sweep( w, archiverDoing( NOTHING_READY, seen ), nominatorDoing( [
		{ used: 0, left: 5, picked: [ 'File:Q1.jpg' ], refused: [ { title: 'File:Q2.jpg', code: 'qi', why: 'QI' } ] }
	], seen ), { dryRun: true } ).then( function ( out ) {
		assert.strictEqual( w.edits.length, 0 );
		assert.strictEqual( seen.fpc.dryRun, true );
		assert.strictEqual( seen.queue[ 0 ].dryRun, true );
		assert.deepStrictEqual( out.lines, [
			'FPC: 0 cerradas, 0 confirmadas, 0 archivadas (ensayo).',
			'QI: 1 nominada (ensayo).',
			'Discusión: 4 avisos QI y 4 avisos FP por archivar (ensayo).'
		] );
		assert.ok( out.ui.lines.indexOf( '✓ File:Q1.jpg: Se nominaría a QI (ensayo)' ) !== -1 );
		assert.ok( out.ui.lines.indexOf( '✓ ' + ARCHIVE_QI + ': Se archivarían 4 avisos QI en 3 secciones (ensayo)' ) !== -1 );
		// Nothing leaves the queue in a dry run, and the panel does not say it does.
		assert.ok( out.ui.lines.indexOf( '→ File:Q2.jpg: Ya es QI: saldría de la cola (ensayo)' ) !== -1,
			out.ui.lines.join( '\n' ) );
		assert.ok( !out.ui.statuses.some( function ( s ) {
			return s.indexOf( 'Sacando de la cola' ) === 0;
		} ), out.ui.statuses.join( '\n' ) );
	} );
} );


/* ------------------------------------------------- your own categories */

// VICBot2 on 17 December 2026, as User talk:Ercé has it: the bare file name,
// a review with a <div> and nested templates, the subpage last, signed below.
var VI_REAL = '==Valued Image Promoted==\n' +
	"{{VICpromoted|Elaeis guineensis MHNT.BOT.2018.28.2.jpg|''[[Elaeis guineensis]]'' (oil palm), seeds|" +
	'review=<!-- Itemized list of review comments. -->\n' +
	'* {{Bis}} and used --[[User:JackyM59|JackyM59]] 11:16, 12 December 2026 (UTC)\n' +
	'<div style="margin:1em 0">\n{{mono|1=Result: 1 support, 0 oppose =><br />{{#ifexpr:1>0|promoted|}}. ' +
	'{{#if: x|[[User:Archaeodontosaurus|Archaeodontosaurus]] 17:29, 16 December 2026 (UTC)}}}}</div>|' +
	'subpage=Elaeis guineensis MHNT.BOT.2018.28.2.jpg}}\n' +
	'--[[User:VICBot2|VICBot2]] 00:21, 17 December 2026 (UTC)\n';
var VI_FILE = 'File:Elaeis guineensis MHNT.BOT.2018.28.2.jpg';
var ARCHIVE_VI = 'User talk:Wilfredor/Archivo VI';
var OTHERS = FILE_PAGE.replace( '|author=[[User:Wilfredor|Wilfredor]]', '|author=[[User:Other|Other]]' );

t( 'a VI notice names the file without its namespace, and is read as that file', function () {
	assert.deepStrictEqual( FILER.filesInNotices( VI_REAL, [ FILER.VI_TEMPLATE ] ), [ VI_FILE ] );
	assert.deepStrictEqual( FILER.filesInNotices( '{{VICpromoted|scope words|x}}', [ FILER.VI_TEMPLATE ] ), [],
		'a parameter with no file extension is not a file' );
	assert.deepStrictEqual( FILER.filesInNotices( '{{VICpromoted|[[:es:Some]] page.jpg|x}}', [ FILER.VI_TEMPLATE ] ), [],
		'nor one with link or template markup in it' );
	assert.deepStrictEqual( FILER.filesInNotices( '{{QICpromoted|Bare.jpg|x}}', [ FILER.QI_TEMPLATE ] ), [],
		'only the VI notice is read bare' );
	var cut = FILER.stripNotices( TOP + VI_REAL, ( function () {
		var o = {};
		o[ VI_FILE ] = true;
		return o;
	}() ), [ FILER.VI_TEMPLATE ] );
	assert.strictEqual( cut.notices, 1 );
	assert.strictEqual( cut.sections.length, 1, 'the section held nothing else' );
	assert.strictEqual( S.openingNotice( VI_REAL ), 'vi' );
} );

function promotedWiki( extra, opts ) {
	var pages = { 'User talk:Wilfredor': TOP + QI_NEW + '\n' + VI_REAL + '\n' + CHAT };
	pages[ 'File:Palácio Quitandinha, Petropolis.jpg' ] = FILE_PAGE;
	pages[ 'File:Person in winter clothing in Quebec City.jpg' ] = OTHERS;
	pages[ VI_FILE ] = FILE_PAGE;
	Object.keys( extra || {} ).forEach( function ( k ) {
		pages[ k ] = extra[ k ];
	} );
	return wikiWith( pages, { categories: opts || { 'Quality images by Wilfredor': 1700, 'Valued images by Wilfredor': 110 } } );
}

tLater( 'promoted pictures go in your own categories before their notices are archived', function () {
	var w = promotedWiki();
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function ( out ) {
		assert.deepStrictEqual( titlesEdited( w ), [ 'File:Palácio Quitandinha, Petropolis.jpg', VI_FILE,
			ARCHIVE_QI, ARCHIVE_VI, TALK_TITLE ], 'files first, then the archives, then the talk page' );
		assert.ok( /\n\[\[Category:Quality images by Wilfredor\]\]$/.test(
			w.pages[ 'File:Palácio Quitandinha, Petropolis.jpg' ].text ) );
		assert.ok( /\n\[\[Category:Valued images by Wilfredor\]\]$/.test( w.pages[ VI_FILE ].text ) );
		assert.strictEqual( w.pages[ 'File:Person in winter clothing in Quebec City.jpg' ].text, OTHERS,
			'a picture whose page credits somebody else is not filed' );
		assert.strictEqual( w.edits[ 0 ].summary, 'Adding [[Category:Quality images by Wilfredor]], marked as QI ' +
			'(via [[User:Wilfredor/commons-promotion-filer.js|commons-promotion-filer]])' );
		assert.strictEqual( w.pages[ TALK_TITLE ].text, TOP + CHAT, w.pages[ TALK_TITLE ].text );
		assert.ok( w.pages[ ARCHIVE_VI ].text.indexOf( '{{VICpromoted|Elaeis' ) !== -1 );
		assert.ok( /QI promotion notices to \[\[User talk:Wilfredor\/Archivo QI\]\] and 1 VI promotion notice to/
			.test( w.edits[ 4 ].summary ), w.edits[ 4 ].summary );
		assert.ok( out.lines.indexOf( 'Categorías: QI 1, VI 1.' ) !== -1, out.lines.join( '\n' ) );
		assert.ok( out.lines.indexOf( 'Discusión: 2 avisos QI, 0 avisos FP y 1 aviso VI archivados.' ) !== -1,
			out.lines.join( '\n' ) );
		assert.ok( out.ui.lines.indexOf( '→ File:Person in winter clothing in Quebec City.jpg: QI: no se archiva, ' +
			'la página no dice que sea tuya' ) !== -1, out.ui.lines.join( '\n' ) );
	} );
} );

tLater( 'a picture already in your category is not written again, and a dry run writes nothing', function () {
	var w = promotedWiki();
	w.set( VI_FILE, FILE_PAGE + '[[Category:Valued images by Wilfredor]]\n' );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ), { dryRun: true } )
		.then( function ( out ) {
			assert.deepStrictEqual( w.edits, [] );
			assert.ok( out.lines.indexOf( 'Categorías: QI 1, VI 0 (+1 ya estaban) (ensayo).' ) !== -1,
				out.lines.join( '\n' ) );
			assert.ok( out.ui.lines.indexOf( '✓ File:Palácio Quitandinha, Petropolis.jpg: Iría a Quality images by ' +
				'Wilfredor (ensayo)' ) !== -1, out.ui.lines.join( '\n' ) );
			assert.ok( out.ui.lines.indexOf( '✓ ' + VI_FILE + ': Llevaría la plantilla de VI (ensayo)' ) !== -1,
				out.ui.lines.join( '\n' ) );
		} );
} );

tLater( 'a picture filed as one kind and refused as another keeps the notice of the other', function () {
	var w = promotedWiki( {}, { 'Quality images by Wilfredor': 1700, 'Featured pictures by User:Wilfredor': 216 } ),
		post = w.api.postWithToken,
		fp = '==FP Promotion==\n{{FPpromotion|File:Palácio Quitandinha, Petropolis.jpg|subpage=File:Palácio Quitandinha, Petropolis.jpg}}\n';
	w.set( 'User talk:Wilfredor', TOP + QI_NEW + '\n' + fp + '\n' + CHAT );
	w.api.postWithToken = function ( token, q ) {
		return /Featured pictures by/.test( q.summary ) && /^File:/.test( q.title ) ? { then: function ( done, fail ) {
			setTimeout( function () {
				fail( 'editconflict', {} );
			} );
		} } : post( token, q );
	};
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function ( out ) {
		assert.ok( w.pages[ 'User talk:Wilfredor' ].text.indexOf( 'FPpromotion' ) !== -1, out.lines.join( '\n' ) );
		assert.ok( w.pages[ 'User talk:Wilfredor' ].text.indexOf( 'QICpromoted' ) === -1 );
	} );
} );

tLater( 'a picture with two awards leaves the talk page with both in one template', function () {
	var w = promotedWiki();
	w.set( VI_FILE, FILE_PAGE + '{{QualityImage}}\n' );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function ( out ) {
		var text = w.pages[ VI_FILE ].text;
		assert.ok( /\{\{Assessments\|quality=1\|valued=1\|val-nom=[^|]+\|val-cat=/.test( text ), text );
		assert.ok( !/\{\{QualityImage/.test( text ) );
		assert.ok( out.ui.lines.indexOf( '✓ ' + VI_FILE + ': Lleva QI + VI en una sola {{Assessments}}' ) !== -1,
			out.ui.lines.join( '\n' ) );
	} );
} );

tLater( 'a kind with no category of yours is not filed, and its notices stay on the talk page', function () {
	var pages = { 'User talk:Wilfredor': TOP + VI_REAL };
	pages[ VI_FILE ] = FILE_PAGE;
	var w = wikiWith( pages, { categories: { 'Quality images by Wilfredor': 1700 } } );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function ( out ) {
		assert.deepStrictEqual( titlesEdited( w ), [] );
		assert.ok( out.ui.lines.indexOf( '⚠ VI: no tienes categoría propia de este tipo; 1 aviso se queda en tu discusión.' ) !== -1,
			out.ui.lines.join( '\n' ) );
		assert.ok( out.ui.lines.some( function ( l ) {
			return l.indexOf( '⚠ 1 sección de promoción se queda en tu discusión' ) === 0;
		} ), out.ui.lines.join( '\n' ) );
	} );
} );

tLater( 'a picture whose write failed keeps its section on the talk page; the others move', function () {
	var w = promotedWiki();
	w = wikiWith( Object.keys( w.pages ).reduce( function ( o, k ) {
		o[ k ] = w.pages[ k ].text;
		return o;
	}, {} ), { before: function ( q ) {
		return q.title === VI_FILE ? 'protectedpage' : null;
	} } );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function ( out ) {
		assert.deepStrictEqual( titlesEdited( w ), [ 'File:Palácio Quitandinha, Petropolis.jpg', ARCHIVE_QI, TALK_TITLE ] );
		assert.strictEqual( w.pages[ TALK_TITLE ].text.indexOf( '{{VICpromoted|Elaeis' ) !== -1, true,
			'the VI notice is still there for the next run' );
		assert.strictEqual( w.pages[ TALK_TITLE ].text.indexOf( 'QICpromoted' ), -1 );
		assert.ok( out.ui.lines.some( function ( l ) {
			return /^✗ File:Elaeis.*VI: no se pudo escribir \(protectedpage\)$/.test( l );
		} ), out.ui.lines.join( '\n' ) );
	} );
} );

tLater( 'a page that credits nobody at all is not filed, and its notice is settled', function () {
	var bare = '=={{int:filedesc}}==\n{{Information\n|description=A goat.\n|source=\n|author=\n}}\n[[Category:Goats]]\n';
	var w = promotedWiki();
	w.set( VI_FILE, bare );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function () {
		assert.strictEqual( w.pages[ VI_FILE ].text, bare, 'unknown is never written' );
		assert.ok( titlesEdited( w ).indexOf( ARCHIVE_VI ) !== -1 );
	} );
} );

tLater( 'a session that ends while filing stops the run before the talk page', function () {
	var w = promotedWiki();
	w = wikiWith( Object.keys( w.pages ).reduce( function ( o, k ) {
		o[ k ] = w.pages[ k ].text;
		return o;
	}, {} ), { before: function () {
		return 'assertuserfailed';
	} } );
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) ).then( function () {
		assert.fail( 'the run should have stopped' );
	}, function ( err ) {
		assert.strictEqual( err.code, 'assertuserfailed' );
		assert.deepStrictEqual( titlesEdited( w ), [] );
	} );
} );

tLater( 'only the parts asked for run, and the talk part alone archives nothing', function () {
	var w = promotedWiki(), seen = {};
	return sweep( w, archiverDoing( NOTHING_READY, seen ), nominatorDoing( [], {} ), { parts: [ 'talk' ] } )
		.then( function ( out ) {
			assert.deepStrictEqual( out.ui.parts, [ 'talk' ] );
			assert.strictEqual( seen.fpc, undefined, 'the FPC part did not run' );
			assert.deepStrictEqual( w.edits, [], 'nothing cleared, nothing moved' );
		} );
} );

tLater( 'a part that never ends is given up, and the ones after it still run', function () {
	var w = promotedWiki(),
		asked = null,
		stuck = {
			archiveReady: function ( api, opts ) {
				asked = opts;
				return new Promise( function () {} );
			}
		};
	return sweep( w, stuck, nominatorDoing( [], {} ), {
		guard: function ( name ) {
			return name === 'fpc' ? Promise.reject( new Error( 'given up' ) ) : new Promise( function () {} );
		}
	} ).then( function ( out ) {
		assert.ok( out.ui.lines.indexOf( '✗ FPC: given up' ) !== -1, out.ui.lines.join( '\n' ) );
		assert.deepStrictEqual( out.ui.parts, [ 'fpc', 'qi', 'vi', 'file', 'queue', 'talk', 'report' ] );
		assert.ok( w.edits.length > 0, 'the pictures were filed all the same' );
		assert.strictEqual( asked.shouldStop(), true, 'the part given up is told to stop' );
	} );
} );

tLater( 'a file part given up clears no notice', function () {
	var w = promotedWiki();
	return sweep( w, archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ), {
		filer: function () {
			return new Promise( function () {} );
		},
		guard: function ( name ) {
			return new Promise( function ( resolve, reject ) {
				// The queue part waits for the same script.
				if ( name === 'file' || name === 'queue' ) {
					setTimeout( reject, 20, new Error( 'given up' ) );
				}
			} );
		}
	} ).then( function () {
		assert.deepStrictEqual( w.edits, [], 'the notices stay for the next run' );
	} );
} );

/* ------------------------------------------- the queue of FP, SDC, report */

// An API that answers each request with what `answer` says and keeps the writes.
function api( answer, wrote ) {
	return {
		get: function ( q ) {
			var a = answer( q );
			return a instanceof Error ? Promise.reject( a ) : Promise.resolve( a );
		},
		postWithToken: function ( type, p ) {
			wrote.push( p );
			return Promise.resolve( p.action === 'edit' ? { edit: { result: 'Success' } } : { success: 1 } );
		}
	};
}
function pageWith( title, text, extra ) {
	return Object.assign( { title: title, pageid: 7, lastrevid: 70, imageinfo: [ { user: USER } ],
		categories: [ { title: 'Category:Quality images by Wilfredor' } ],
		revisions: [ { revid: 70, slots: { main: { content: text } } } ] }, extra );
}
var CATS = { existingCategories: function () {
		return Promise.resolve( { qi: 'Category:Quality images by Wilfredor' } );
	} },
	WITH_AWARDS = function () {
		return Promise.resolve( Object.assign( FILER.offered(), CATS ) );
	};

t( 'an award is one the page carries now, and only that', function () {
	var a = FILER.offered().awards;
	assert.deepStrictEqual( a( '{{Assessments|featured=1|quality=1}}' ), { qi: true, fp: true, vi: false } );
	assert.deepStrictEqual( a( '{{Assessments|featured=2|quality=1}}' ), { qi: true, fp: false, vi: false } );
	assert.deepStrictEqual( a( '{{QualityImage}}\n{{VI|x}}{{VI-former|x}}' ), { qi: true, fp: false, vi: false } );
	assert.deepStrictEqual( a( '<!-- {{QualityImage}} --> {{vi|Tiếng Việt}}' ), { qi: false, fp: false, vi: false } );
} );

function queueRun( dryRun, wrote ) {
	var line = '\n[[Category:Next FP Nominations by Wilfredor]]\n',
		texts = {
			'File:Won.jpg': '{{Assessments|featured=1}}' + line,
			'File:Lost its star.jpg': '{{Assessments|featured=2}}' + line,
			'File:Waiting.jpg': '{{QualityImage}}' + line
		};
	return sweep( { api: api( function ( q ) {
		return q.list === 'categorymembers' ? { query: { categorymembers: Object.keys( texts ).map( function ( t ) {
			return { title: t };
		} ) } } : { query: { pages: q.titles.split( '|' ).map( function ( t ) {
			return pageWith( t, texts[ t ] );
		} ) } };
	}, wrote ) }, null, null, { parts: [ 'queue' ], dryRun: dryRun, filer: WITH_AWARDS } );
}
tLater( 'only a picture that is Featured now leaves the FP queue', function () {
	var wrote = [];
	return queueRun( false, wrote ).then( function ( out ) {
		assert.deepStrictEqual( wrote.map( function ( w ) {
			return w.title + ' ' + w.baserevid + ' ' + w.text.trim();
		} ), [ 'File:Won.jpg 70 {{Assessments|featured=1}}' ] );
		assert.deepStrictEqual( out.lines, [ 'Cola FP: 1 archivo salió, ya son FP.' ] );
		wrote.length = 0;
		return queueRun( true, wrote );
	} ).then( function () {
		assert.deepStrictEqual( wrote, [], 'a dry run writes nothing' );
	} );
} );

function sdcRun( pages, entity, wrote, extra ) {
	return sweep( { api: api( function ( q ) {
		if ( q.list === 'search' ) {
			return { query: { search: pages } };
		}
		return q.action === 'wbgetentities' ? entity : { query: { pages: pages } };
	}, wrote ) }, null, null, Object.assign( { parts: [ 'sdc' ], filer: WITH_AWARDS }, extra ) );
}
var EMPTY = { entities: { M7: { id: 'M7', missing: '' } } };
tLater( 'an award goes to the structured data when everything says it is true', function () {
	var wrote = [];
	return sdcRun( [ pageWith( 'File:A.jpg', '{{QualityImage}}' ) ], EMPTY, wrote ).then( function ( out ) {
		assert.strictEqual( wrote.length, 1 );
		assert.strictEqual( wrote[ 0 ].id, 'M7' );
		assert.strictEqual( wrote[ 0 ].baserevid, 70 );
		assert.strictEqual( wrote[ 0 ].assert, 'user' );
		var claims = JSON.parse( wrote[ 0 ].data ).claims;
		assert.strictEqual( claims.length, 1 );
		assert.strictEqual( claims[ 0 ].mainsnak.property, 'P6731' );
		assert.strictEqual( claims[ 0 ].mainsnak.datavalue.value.id, 'Q63348069' );
		assert.deepStrictEqual( out.lines, [ 'Datos estructurados: QI 1, FP 0, VI 0.' ] );
	} );
} );
[
	[ 'the statement is there', pageWith( 'File:A.jpg', '{{QualityImage}}' ),
		{ entities: { M7: { statements: { P6731: [ S.assessmentClaim( 'Q63348069' ) ] } } } } ],
	[ 'the answer has no entity', pageWith( 'File:A.jpg', '{{QualityImage}}' ), {} ],
	[ 'the page has no award', pageWith( 'File:A.jpg', 'nothing' ), EMPTY ],
	[ 'somebody else uploaded it', pageWith( 'File:A.jpg', '{{QualityImage}}', { imageinfo: [ { user: 'Diliff' } ] } ), EMPTY ],
	[ 'it left the category', pageWith( 'File:A.jpg', '{{QualityImage}}', { categories: undefined } ), EMPTY ],
	[ 'it is a redirect', pageWith( 'File:A.jpg', '{{QualityImage}}', { redirect: true } ), EMPTY ]
].forEach( function ( c ) {
	tLater( 'no structured data is written when ' + c[ 0 ], function () {
		var wrote = [];
		return sdcRun( [ c[ 1 ] ], c[ 2 ], wrote ).then( function () {
			assert.deepStrictEqual( wrote, [] );
		} );
	} );
} );
tLater( 'ten a run in structured data, and only when asked for by name', function () {
	var many = [], wrote = [];
	for ( var i = 0; i < 25; i++ ) {
		many.push( pageWith( 'File:' + i + '.jpg', '{{QualityImage}}' ) );
	}
	return sdcRun( many, EMPTY, wrote ).then( function () {
		assert.strictEqual( wrote.length, 10 );
		return sweep( promotedWiki(), archiverDoing( NOTHING_READY, {} ), nominatorDoing( [], {} ) );
	} ).then( function ( out ) {
		assert.strictEqual( out.ui.parts.indexOf( 'sdc' ), -1 );
	} );
} );

t( 'the QI list: declined, discussed and commented lines of the user, nobody else\'s', function () {
	var me = '--[[User:Wilfredor|Wilfredor]] 17:15, 24 December 2026 (UTC) |',
		news = S.qicNews( [
			'File:Quiet.jpg|{{/Nomination|A --[[User:Wilfredor|Wilfredor]] 17:15, 24 December 2026 (UTC) |}}',
			'File:Good_one.jpg|{{/Promotion|A ' + me + 'Good quality. --[[User:X|X]]}}',
			'File:Noisy_one.jpg|{{/Decline|A ' + me + '<br />{{o}} Too \'\'noisy\'\' --[[User:X|X]]}}',
			'File:Asked.jpg|{{/Nomination|A ' + me + 'Sharpen it --[[User:X|X]]}}',
			'File:Credited.jpg|{{/Decline|By [[User:Y|Y]] ' + me + 'No}}',
			'File:Not mine.jpg|{{/Decline|By [[User:Wilfredor]] --[[User:Y|Y]] 17:15, 24 December 2026 (UTC) |No}}',
			'File:Other.jpg|{{/Decline|A --[[User:X|X]] 17:15, 24 December 2026 (UTC) |No --[[User:Wilfredor|Wilfredor]]}}'
		].join( '\n' ), USER );
	assert.deepStrictEqual( news, [
		{ title: 'File:Noisy one.jpg', state: 'decline', said: '(o) Too noisy --X' },
		{ title: 'File:Asked.jpg', state: 'nomination', said: 'Sharpen it --X' },
		{ title: 'File:Credited.jpg', state: 'decline', said: 'No' }
	] );
} );

tLater( 'the report writes nothing, and what cannot be read does not silence the rest', function () {
	var wrote = [];
	return sweep( { api: api( function ( q ) {
		if ( q.generator === 'allimages' ) {
			return { query: { pages: [ { title: 'File:T.jpg', templates: [ { title: 'Template:Delete' } ],
				categories: [ { title: 'Category:Red' }, { title: 'Category:Blue' } ] } ] } };
		}
		return q.prop === 'info' ? { query: { pages: [ { title: 'Category:Red', missing: true },
			{ title: 'Category:Blue' } ] } } : new Error( 'down' );
	}, wrote ) }, null, { freeFpcSlots: function () {
		return Promise.resolve( 1 );
	} }, { parts: [ 'report' ] } ).then( function ( out ) {
		assert.deepStrictEqual( wrote, [] );
		assert.deepStrictEqual( out.lines, [ 'Informe: 3 cosas para mirar.' ] );
		assert.strictEqual( out.ui.lines.filter( function ( l ) {
			return /no se pudo leer/.test( l );
		} ).length, 2 );
		assert.ok( out.ui.lines.some( function ( l ) {
			return /Category:Red/.test( l );
		} ) );
	} );
} );

tLater( 'a report that could read nothing is not a part that finished', function () {
	return sweep( { api: api( function () {
		return new Error( 'down' );
	}, [] ) }, null, { freeFpcSlots: function () {
		return Promise.reject( new Error( 'down' ) );
	} }, { parts: [ 'report' ] } ).then( function ( out ) {
		assert.deepStrictEqual( out.lines, [] );
	} );
} );

tLater( 'a part given up can write no more', function () {
	var w = promotedWiki(), late;
	return sweep( w, { archiveReady: function ( a ) {
		late = a;
		return new Promise( function () {} );
	} }, null, { parts: [ 'fpc' ], guard: function () {
		return Promise.reject( new Error( 'given up' ) );
	} } ).then( function () {
		assert.throws( function () {
			late.postWithToken( 'csrf', {} );
		}, /given up/ );
	} );
} );

tLater( 'the options: fewer nominations, another queue, never more than Commons allows', function () {
	var asked = [], cats = [], w = { api: api( function ( q ) {
			if ( q.list === 'categorymembers' ) {
				cats.push( q.cmtitle );
				return { query: { categorymembers: [ { title: 'File:A.jpg' } ] } };
			}
			return { query: { pages: [] } };
		}, [] ) },
		nominator = {
			dailyCap: 5,
			nominateQueue: function ( titles, a, o ) {
				asked.push( o.max );
				return Promise.resolve( { done: [], picked: [], refused: [], used: 0, left: 0 } );
			},
			nominateVicQueue: function ( titles, a, o ) {
				asked.push( o.max );
				return Promise.resolve( { done: [], picked: [], refused: [], scopes: {} } );
			}
		};
	return sweep( w, null, nominator, { parts: [ 'qi', 'vi' ], options: { qiMax: 2, viMax: 1,
		queues: { qi: 'Category:Mis_próximas QI (2026)', vi: '' } } } ).then( function () {
		assert.deepStrictEqual( asked, [ 2, 1 ] );
		assert.deepStrictEqual( cats, [ 'Category:Mis próximas QI (2026)', VI_QUEUE ] );
		asked.length = 0;
		return sweep( w, null, nominator, { parts: [ 'qi' ], options: { qiMax: 40 } } );
	} ).then( function () {
		assert.deepStrictEqual( asked, [ undefined ] );
	} );
} );

tLater( 'the FP queue takes out as many as the option says, five without it', function () {
	var titles = [], n;
	for ( n = 1; n <= 9; n++ ) {
		titles.push( 'File:F' + n + '.jpg' );
	}
	function lines( options ) {
		return sweep( { api: api( function ( q ) {
			return q.list ? { query: { categorymembers: titles.map( function ( x ) {
				return { title: x };
			} ) } } : { query: { pages: titles.map( function ( x ) {
				return pageWith( x, '{{Assessments|featured=1}}' );
			} ) } };
		}, [] ) }, null, null, { parts: [ 'queue' ], dryRun: true, options: options } ).then( function ( out ) {
			return out.lines;
		} );
	}
	return Promise.all( [ lines(), lines( { queueMax: 7 } ) ] ).then( function ( got ) {
		assert.deepStrictEqual( got, [ [ 'Cola FP: 5 saldrían (ensayo).' ], [ 'Cola FP: 7 saldrían (ensayo).' ] ] );
	} );
} );

tLater( 'the report leaves out what is turned off', function () {
	return sweep( { api: api( function () {
		return new Error( 'down' );
	}, [] ) }, null, { freeFpcSlots: function () {
		return Promise.resolve( 2 );
	} }, { parts: [ 'report' ], options: { report: { qi: false, vi: false, uploads: false },
		queues: { fp: 'Mine' } } } ).then( function ( out ) {
		assert.deepStrictEqual( out.lines, [ 'Informe: 1 cosa para mirar.' ] );
		assert.ok( out.ui.lines.some( function ( l ) {
			return /Category:Mine/.test( l );
		} ) );
	} );
} );

tLater( 'your promoted pictures go where the options say, and nowhere when it is not there', function () {
	var there = true, asked = [], filed = [],
		talk = '== Quality Image Promotion ==\n{{QICpromoted|File:A.jpg}}\n',
		filer = function () {
			return Promise.resolve( Object.assign( FILER.offered(), {
				existingCategories: function () {
					return Promise.resolve( { qi: 'Quality images by Wilfredor', fp: 'Featured pictures by User:Wilfredor', vi: null } );
				},
				fileOwnPromotions: function ( a, o ) {
					filed.push( o.category );
					return Promise.resolve( { file: o.files, written: [], filed: [], notYours: [], gone: [], failed: [], noticeOf: {} } );
				}
			} ) );
		},
		run = function ( categories ) {
			return sweep( { api: api( function ( q ) {
				if ( q.prop === 'categoryinfo' ) {
					asked.push( q.titles );
					return { query: { normalized: [ { from: 'Category:mine', to: 'Category:Mine' } ],
						pages: [ { title: 'Category:Mine', missing: !there } ] } };
				}
				return { query: { pages: [ { title: 'User talk:' + USER, revisions: [ { revid: 1, timestamp: '2026-12-24T00:00:00Z',
					slots: { main: { content: talk } } } ] } ] }, curtimestamp: '2026-12-24T00:00:00Z' };
			}, [] ) }, null, null, { parts: [ 'file', 'talk' ], dryRun: true, filer: filer, options: { categories: categories } } );
		};
	return run( { qi: 'Category:mine' } ).then( function () {
		assert.deepStrictEqual( [ asked, filed ], [ [ 'Category:mine' ], [ 'Mine' ] ] );
		return run( { qi: '' } );
	} ).then( function () {
		assert.deepStrictEqual( [ asked.length, filed[ 1 ] ], [ 1, 'Quality images by Wilfredor' ] );
		there = false;
		return run( { qi: 'mine' } );
	} ).then( function ( out ) {
		assert.strictEqual( filed.length, 2, 'the usual one does not take its place' );
		assert.deepStrictEqual( out.lines, [ 'Discusión: 0 avisos QI y 0 avisos FP por archivar (ensayo).' ], 'its notice is not archived' );
		assert.ok( out.ui.lines.some( function ( l ) {
			return /QI: la categoría elegida no existe \(Category:Mine\); 1 aviso se queda/.test( l );
		} ), out.ui.lines.join( '\n' ) );
	} );
} );

/* ---------------------------------------------------------------- summary */

queued.reduce( function ( chain, test ) {
	return chain.then( function () {
		return test.fn();
	} ).then( function () {
		pass++;
		console.log( '  ok  ' + test.name );
	} );
}, Promise.resolve() ).then( function () {
	console.log( '\n✅ ALL PASS (' + pass + ')' );
}, function ( err ) {
	console.error( err );
	process.exit( 1 );
} );
