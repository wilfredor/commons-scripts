/*
 * Unit tests for fpc-archiver.js pure logic.
 * Run: node fpc-archiver.test.js
 *
 * Scope: the input→output parts, vote parsing, the voting-period anchor, the
 * verdict, naming/sort keys, the archive-category mapping, gallery splicing and
 * the under-reviewed queue. No DOM, no API.
 *
 * Most of these lock in fixes made on 2026-07-19 after a bug hunt; each such
 * case names the defect it guards against, so a regression says what broke.
 */
'use strict';
var assert = require( 'assert' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'fpc-archiver.js' ) );
var V = lib.votes, D = lib.dates, N = lib.naming, A = lib.archive, Q = lib.queue, M = lib.margin;

var pass = 0, fail = 0;
function test( name, fn ) {
    try { fn(); pass++; console.log( '  ✓ ' + name ); }
    catch ( e ) { fail++; console.log( '  ✗ ' + name + '\n      ' + ( e && e.message ) ); }
}
function group( n ) { console.log( '\n' + n ); }

var SIG = ' --[[User:Bob|Bob]] 09:00, 2 January 2026 (UTC)';
var START = new Date( '2026-01-01T00:00:00Z' );
function kindOf( line ) {
    var ext = V.extractVoteRecords( line, START );
    var recs = ext.records || ext;
    return ( recs && recs.length ) ? recs[ 0 ].kind : null;
}

/* ---------------- strike handling ---------------- */
group( 'Vote parsing, strikes' );

test( 'isStruckAt: offset inside <s>…</s> is struck, outside is not', function () {
    var s = 'a <s>b</s> c';
    assert.strictEqual( V.isStruckAt( s, s.indexOf( 'b' ) ), true );
    assert.strictEqual( V.isStruckAt( s, s.indexOf( 'c' ) ), false );
    assert.strictEqual( V.isStruckAt( s, s.indexOf( 'a' ) ), false );
} );

test( 'isStruckAt: nested <s><s> stays struck until both close', function () {
    var s = '<s>x<s>y</s>z</s>w';
    assert.strictEqual( V.isStruckAt( s, s.indexOf( 'y' ) ), true );
    assert.strictEqual( V.isStruckAt( s, s.indexOf( 'z' ) ), true );
    assert.strictEqual( V.isStruckAt( s, s.indexOf( 'w' ) ), false );
} );

test( 'plain support counts', function () {
    assert.strictEqual( kindOf( '* {{Support}} nice' + SIG ), 'support' );
} );

test( 'REGRESSION: changed vote keeps the live half (<s>oppose</s> then support)', function () {
    // The old line-level guard dropped the whole line, losing a live support.
    assert.strictEqual( kindOf( '* <s>{{Oppose}} CA in corners</s> {{Support}} fixed' + SIG ), 'support' );
} );

test( 'REGRESSION: struck phrase before a later template does not kill the vote', function () {
    // "{{Support}} <s>…</s> resolved by {{u|Alice}}" used to be discarded.
    assert.strictEqual( kindOf( '* {{Support}} <s>licence unclear</s> resolved by {{u|Alice}}' + SIG ), 'support' );
} );

test( 'fully struck vote is not counted', function () {
    assert.strictEqual( kindOf( '* <s>{{Support}} old view</s>' + SIG ), null );
} );

test( '<del> is treated like <s>', function () {
    assert.strictEqual( kindOf( '* <del>{{Oppose}} bad</del> {{Support}} good' + SIG ), 'support' );
} );

test( 'a Support quoted inside a Comment line stays a comment', function () {
    // The "first LIVE template wins" rule must not reach past {{Comment}}.
    assert.strictEqual( kindOf( '* {{Comment}} I think {{Support}} is warranted' + SIG ), 'comment' );
} );

test( 'strength word outside the template still counts', function () {
    assert.strictEqual( kindOf( '*weak {{support}} acceptable' + SIG ), 'support' );
} );

test( 'nested template inside the vote counts', function () {
    assert.strictEqual( kindOf( '* {{Support|per {{u|Alice}}}}' + SIG ), 'support' );
} );

test( 'colon-indented reply counts', function () {
    assert.strictEqual( kindOf( ':{{Support}} agreed' + SIG ), 'support' );
} );

test( 'oppose and neutral classify', function () {
    assert.strictEqual( kindOf( '* {{Oppose}} noisy' + SIG ), 'oppose' );
    assert.strictEqual( kindOf( '* {{Neutral}} unsure' + SIG ), 'neutral' );
} );

/* ---------------- votes cast mid-sentence ---------------- */
group( 'Vote parsing, template not at the start of the line' );

// Reported by Zquid on 2026-09-01 for the Talin cathedral nomination: the close
// wrote 8 supports where the page had 9. The missing one was cast in a
// sub-thread, mid-sentence, when the voter changed a comment into a support.
test( 'sub-thread vote written mid-sentence is counted, and flagged informal', function () {
    var line = "*::Thanks, {{s}} now. [[User:UnpetitproleX|UnpetitproleX]] 17:12, 24 August 2026 (UTC)";
    var recs = V.extractVoteRecords( line, START ).records;
    assert.strictEqual( recs.length, 1 );
    assert.strictEqual( recs[ 0 ].kind, 'support' );
    assert.strictEqual( recs[ 0 ].informal, true );
    assert.strictEqual( recs[ 0 ].signer, 'UnpetitproleX' );
} );

test( 'a non-vote template before the vote no longer swallows it', function () {
    assert.strictEqual( kindOf( '*Thanks {{u|Alice}}, {{s}} now.' + SIG ), 'support' );
} );

test( 'a vote quoted inside a comment line still does not count', function () {
    assert.strictEqual( kindOf( '*{{cmt}} please use {{Support}} to vote' + SIG ), 'comment' );
} );

test( 'a template shown as markup is not a vote', function () {
    assert.strictEqual( kindOf( '*To vote write <nowiki>{{Support}}</nowiki>' + SIG ), null );
    assert.strictEqual( kindOf( '*To vote write <code>{{Support}}</code>' + SIG ), null );
    assert.strictEqual( kindOf( '*See {{tl|Support}} for the syntax' + SIG ), null );
} );

// The close of "ОУ „Реџо Рушит“ - Горно Строгомиште 4.jpg" on 31 October 2026
// wrote one support where the page had two. The second ended a reply, after
// more than 80 characters of text, and a limit on that lead threw it away. On
// the 1,009 nominations of July to October 2026 the limit dropped 11 votes of
// this kind and no prose.
test( 'a vote that ends a long reply is counted, and flagged informal', function () {
    var line = '::*Looks definitely better than the last version and even a bit better than the first version. ' +
        '{{Weak support}} [[User:Poco a poco|Poco a poco]] 10:08, 26 October 2026 (UTC)';
    var recs = V.extractVoteRecords( line, START ).records;
    assert.strictEqual( recs.length, 1 );
    assert.strictEqual( recs[ 0 ].kind, 'support' );
    assert.strictEqual( recs[ 0 ].name, 'Weak support' );
    assert.strictEqual( recs[ 0 ].informal, true );
    assert.strictEqual( recs[ 0 ].signer, 'Poco a poco' );
} );

test( 'a vote after a long comment counts even when the sentence goes on', function () {
    var prose = 'I have been looking at this for a while and I keep going back and forth about it, but ';
    assert.strictEqual( kindOf( '*::' + prose + '{{s}} in the end.' + SIG ), 'support' );
    assert.strictEqual( kindOf( '*Sadly, after a long look at the composition and the angle it was taken from, ' +
        'I need to give this a {{weak oppose}}; a lower angle would have been better.' + SIG ), 'oppose' );
} );

test( 'isVerbatimAt: inside nowiki is verbatim, after the close tag is not', function () {
    var s = 'a <nowiki>b</nowiki> c';
    assert.strictEqual( V.isVerbatimAt( s, s.indexOf( 'b' ) ), true );
    assert.strictEqual( V.isVerbatimAt( s, s.indexOf( 'c' ) ), false );
} );

test( 'the Talin nomination, real wikitext: nine supports, three opposes', function () {
    // The page as it stands, kept in test/fpc-archiver-talin-sample.txt. The
    // ninth support is the one written mid-sentence in a sub-thread; the close
    // wrote eight until Zquid reported it. Reading the file rather than a
    // hand-made copy means the signatures, the nested indents and the raw
    // template spellings are the ones the parser will really meet.
    var fs = require( 'fs' );
    var raw = fs.readFileSync( path.join( __dirname, 'fpc-archiver-talin-sample.txt' ), 'utf8' );
    var wt = raw.split( /\n/ ).filter( function ( l ) { return l.charAt( 0 ) !== '#'; } ).join( '\n' );
    var t = V.tallyVotes( wt, new Date( '2026-08-22T23:54:13Z' ) );
    assert.strictEqual( t.support, 9 );
    assert.strictEqual( t.oppose, 3 );
    assert.strictEqual( t.neutral, 0 );
    // and the one that was being lost is named as a sub-thread vote
    var loose = V.extractVoteRecords( wt, new Date( '2026-08-22T23:54:13Z' ) ).records
        .filter( function ( r ) { return r.informal && r.kind === 'support'; } );
    assert.strictEqual( loose.length, 1 );
    assert.strictEqual( loose[ 0 ].signer, 'UnpetitproleX' );
} );

test( 'the Горно Строгомиште 4 nomination, real wikitext: two supports, one oppose', function () {
    // The page the close of 31 October 2026 was made from, kept in
    // test/fpc-archiver-strogomiste-sample.txt. The close wrote one support,
    // because Poco a poco's {{Weak support}} ended a long reply. The struck
    // support of a sockpuppet must stay out.
    var fs = require( 'fs' );
    var raw = fs.readFileSync( path.join( __dirname, 'fpc-archiver-strogomiste-sample.txt' ), 'utf8' );
    var wt = raw.split( /\n/ ).filter( function ( l ) { return l.charAt( 0 ) !== '#'; } ).join( '\n' );
    var start = new Date( '2026-10-25T15:33:39Z' );
    var t = V.tallyVotes( wt, start );
    assert.strictEqual( t.support, 2 );
    assert.strictEqual( t.oppose, 1 );
    assert.strictEqual( t.neutral, 0 );
    var loose = V.extractVoteRecords( wt, start ).records
        .filter( function ( r ) { return r.informal && r.kind !== 'comment' && !r.late; } );
    assert.deepStrictEqual( loose.map( function ( r ) { return r.signer; } ), [ 'Poco a poco' ] );
} );

/* ---------------- who signed a line ---------------- */
group( 'Who signed a line' );

// The signer used to be whoever the last user link named. In the Valmy Battle
// painting delisting (2013) an unsigned {{Keep}} mentioning Tomer T was read
// as Tomer T's, and one vote per person then dropped Tomer T's own {{Delist}}.
var VALMY_KEEP = "*{{Keep}} Informations are not missing! See file's talk page " +
    '([[File_talk:Valmy_battle.jpg|also that one]]), metadata and ' +
    '[[:de:Portal_Diskussion:Bildende_Kunst#Bataille_de_Valmy|disc on de:WP]]. Just ' +
    'improper upload by [[User:Tomer T|Tomer T]], only file description needs to be corrected.';

test( 'a user named inside an unsigned comment is not its signer', function () {
    assert.strictEqual( V.extractSignerFromLine( VALMY_KEEP ), null );
    var page = '*{{Delist}} -- [[User:Tomer T|Tomer T]] ([[User talk:Tomer T|talk]]) ' +
        '12:09, 7 February 2013 (UTC)\n' + VALMY_KEEP + '\n' +
        '*{{Keep}} per [[User:Chriusha|Chriusha]]. [[User:Jkadavoor|J]] 15:57, 10 February 2013 (UTC)';
    var t = V.tallyVotes( page, new Date( '2013-02-07T12:09:00Z' ), true );
    assert.deepStrictEqual( [ t.support, t.oppose ], [ 1, 2 ],
        'THE BUG: 0 delist, the keep taken for Tomer T had replaced his delist' );
} );

test( 'the signature is found however it is dressed', function () {
    var date = ' 10:00, 1 January 2026 (UTC)';
    assert.strictEqual( V.extractSignerFromLine( '*{{Support}} per [[User:Alice|Alice]], nice. ' +
        '--[[User:Bob|Bob]] ([[User talk:Bob|talk]])' + date ), 'Bob', 'a mention, then the signature' );
    // ArionStar's, a nested parser function after the link.
    assert.strictEqual( V.extractSignerFromLine( '*{{s}} Nice. [[:User:{{PAGENAME:ArionStar}}|★]]' +
        '{{#ifeq:{{lc:{{padleft:|5|ArionStar}}}}|user:|[[Category:Commons User template ' +
        'with namespace]]}}' + date ), 'ArionStar' );
    // Crisco 1492's, with a note of the edit and its own date after it.
    assert.strictEqual( V.extractSignerFromLine( '*{{Support}} Gorgeous.&nbsp;\u2014&nbsp;' +
        '[[User:Crisco 1492|Chris Woodrich]] ([[User talk:Crisco 1492|talk]])' + date +
        ' <small>edited 10:55, 1 January 2026 (UTC)</small>' ), 'Crisco 1492' );
    // A link that is not a user's after the last one that is.
    assert.strictEqual( V.extractSignerFromLine( '*{{o}} Noisy. [[User:Huntster|Huntster]] ' +
        '<small>([[Special:Contributions/Huntster|c]] [[Special:Emailuser/Huntster|@]])</small>' +
        date ), 'Huntster' );
    assert.strictEqual( V.extractSignerFromLine( '*{{Support}} --[[User:A|A]] ([[User talk:A|talk]])' ),
        'A', 'a signature with no date' );
    assert.strictEqual( V.extractSignerFromLine( '*{{Support}} --[[User:A|A]]' + date +
        " see also [[User:B|B]]'s comment" ), 'A', 'a mention after the signature' );
    assert.strictEqual( V.extractSignerFromLine( '*{{Support}} I agree with [[User:B|B]] about ' +
        'the colours.' + date ), null, 'a date with no signature before it is still unsigned' );
} );

test( 'two signatures run into one line belong to the last vote on it', function () {
    // As Charlesjsharp's edit left the Gelbe Pappel nomination on 15 August
    // 2026, with Paramanu Sarkar's vote joined to the end of IamMM's comment.
    var line = '*::::Metadata is consistent.--[[User:IamMM|IamMM]] ([[User talk:IamMM|talk]]) ' +
        '17:43, 11 August 2026 (UTC)*{{s}} - [[User:Paramanu Sarkar|Paramanu Sarkar]] ' +
        '([[User talk:Paramanu Sarkar|talk]]) 08:15, 8 August 2026 (UTC)';
    assert.strictEqual( V.extractSignerFromLine( line ), 'Paramanu Sarkar' );
} );

/* ---------------- delisting nominations ---------------- */
group( 'Delisting nominations' );

// Reported on 1 November 2026: a delisting was read as a nomination. Its
// {{Delist}} and {{Keep}} votes counted as nothing, the badge said "not
// featured" from the fifth day, and Close was offered, only to be refused.
function delistSample() {
    var fs = require( 'fs' );
    var raw = fs.readFileSync( path.join( __dirname, 'fpc-archiver-delist-sample.txt' ), 'utf8' );
    return raw.split( /\n/ ).filter( function ( l ) { return l.charAt( 0 ) !== '#'; } ).join( '\n' );
}

test( 'on a delisting, Delist and Keep are the votes and Support is not', function () {
    assert.strictEqual( V.classifyTemplate( 'delist', true ), 'support' );
    [ 'keep', 'k', 'vk', 'vote keep', 'vote_keep', 'weak keep', 'strong keep', 'wk', 'behalten', 'conserver', 'mantener' ]
        .forEach( function ( k ) { assert.strictEqual( V.classifyTemplate( k, true ), 'oppose', k ); } );
    assert.strictEqual( V.classifyTemplate( 'support', true ), '' );
    assert.strictEqual( V.classifyTemplate( 'oppose', true ), '' );
    assert.strictEqual( V.classifyTemplate( 'neutral', true ), 'neutral' );
    assert.strictEqual( V.classifyTemplate( 'cmt', true ), 'comment' );
    // and on a nomination nothing changes
    assert.strictEqual( V.classifyTemplate( 'keep' ), '' );
    assert.strictEqual( V.classifyTemplate( 'delist' ), '' );
    assert.strictEqual( V.classifyTemplate( 'support' ), 'support' );
} );

test( 'the Golden-Mantled delisting, real wikitext: 3 delist and 6 keep, as FPCBot counted', function () {
    var wt = delistSample(), start = new Date( '2026-10-21T06:37:14Z' );
    var t = V.tallyVotes( wt, start, true );
    assert.strictEqual( t.support, 3 );
    assert.strictEqual( t.oppose, 6 );     // one of them a {{Vk}}
    assert.strictEqual( t.neutral, 0 );
    // read as a nomination it has no votes at all, which is what the badge showed
    var asNomination = V.tallyVotes( wt, start );
    assert.strictEqual( asNomination.support + asNomination.oppose, 0 );
    var v = V.computeVerdict( { isDelist: true, tally: t, ageDays: 9.3, imageCount: 1 } );
    assert.strictEqual( v.result, 'not delisted' );
} );

test( 'a delisting is judged by the rules FPCBot applies to it', function () {
    function verdict( d, k, age, extra ) {
        var e = { isDelist: true, tally: { support: d, oppose: k, neutral: 0 }, ageDays: age, imageCount: 1 };
        for ( var x in ( extra || {} ) ) e[ x ] = extra[ x ];
        return V.computeVerdict( e ).result;
    }
    assert.strictEqual( verdict( 8, 1, 9.5 ), 'delisted' );
    assert.strictEqual( verdict( 7, 4, 9.5 ), 'not delisted' );      // twice as many delist as keep
    assert.strictEqual( verdict( 6, 0, 9.5 ), 'not delisted' );      // at least seven
    assert.strictEqual( verdict( 4, 0, 5.5 ), 'leave open' );
    assert.strictEqual( verdict( 1, 3, 5.5 ), 'not delisted' );      // fifth day, hopeless
    assert.strictEqual( verdict( 10, 0, 5.5 ), 'delisted' );         // fifth day, clear
    assert.strictEqual( verdict( 3, 0, 9.5, { unreviewed: { params: { delisted: 'yes' } } } ), 'delisted' );
    assert.strictEqual( verdict( 9, 0, 9.5, { delistAndReplace: true } ), 'leave open' );
    // a nomination keeps its own words
    assert.strictEqual( V.computeVerdict( { tally: { support: 8, oppose: 1, neutral: 0 },
        ageDays: 9.5, imageCount: 1 } ).result, 'featured' );
} );

test( 'a delisting closed with its own templates is seen as closed', function () {
    var wt = delistSample();
    var waiting = { isDelist: true,
        wikitext: wt + '\n{{FPC-delist-results-unreviewed|delist=3|keep=6|neutral=0|delisted=no|sig=x}}' };
    V.analyse( waiting );
    assert.strictEqual( waiting.tally.support, 3 );
    assert.strictEqual( waiting.tally.oppose, 6 );
    assert.ok( waiting.unreviewed );
    assert.strictEqual( waiting.alreadyClosed, false );
    assert.strictEqual( waiting.verdict.result, 'not delisted' );
    var closed = { isDelist: true,
        wikitext: wt + '\n{{FPC-delist-results-reviewed|delist=3|keep=6|neutral=0|delisted=no|sig=x}}' };
    V.analyse( closed );
    assert.strictEqual( closed.alreadyClosed, true );
    assert.strictEqual( closed.delistAndReplace, false );
} );

test( 'a delisting never goes into the bulk close, nor into the under-reviewed list', function () {
    var d = { status: 'loaded', alreadyClosed: false, isSet: false, isDelist: true,
        verdict: { result: 'not delisted' }, lastEditDate: new Date( Date.now() - 3 * 86400000 ),
        wikitext: '[[File:A.jpg|300px]]\n' };
    assert.strictEqual( A.readyForAutoClose( d ), false );
    d.isDelist = false;
    d.verdict = { result: 'not featured' };
    assert.strictEqual( A.readyForAutoClose( d ), true );
    Q._setNoms( [ nom( 'delisting', 4, 0, 6, { isDelist: true } ), nom( 'nomination', 4, 0, 6 ) ] );
    assert.deepStrictEqual( Q.underReviewedNoms().map( function ( n ) { return n.fileTitle; } ), [ 'nomination' ] );
} );

test( 'REGRESSION: a delisting offers Close and Confirm, never Archive', function () {
    // The closer could neither close a delisting nor confirm FPCBot's close
    // of one: all three buttons were hidden on every delisting.
    function entry( extra ) {
        var e = { verdict: { result: 'not featured' }, alreadyClosed: false, archived: false,
            wikitext: '[[File:A.jpg|300px]]' };
        for ( var k in extra ) e[ k ] = extra[ k ];
        return e;
    }
    var ready = entry( {} );
    assert.strictEqual( V.headingActions( ready ).close, true );
    assert.strictEqual( V.headingActions( entry( { isDelist: true, verdict: { result: 'not delisted' } } ) ).close, true );
    assert.strictEqual( V.headingActions( entry( { isDelist: true, verdict: { result: 'leave open' } } ) ).close, false );
    var waiting = { unreviewed: { params: {} }, verdict: { result: 'not featured' } };
    assert.strictEqual( V.headingActions( entry( waiting ) ).confirm, true );
    waiting.isDelist = true;
    waiting.verdict = { result: 'not delisted' };
    assert.deepStrictEqual( V.headingActions( entry( waiting ) ), { close: false, archive: false, confirm: true } );
    // Archive runs the parking of a promotion. FPCBot parks a delisting.
    var reviewed = { wikitext: '[[File:A.jpg|300px]]\n{{FPC-results-reviewed|support=1}}', alreadyClosed: true };
    assert.strictEqual( V.headingActions( entry( reviewed ) ).archive, true );
    reviewed.isDelist = true;
    reviewed.wikitext = '[[File:A.jpg|300px]]\n{{FPC-delist-results-reviewed|delist=1|keep=0|neutral=0|delisted=no|sig=x}}';
    assert.deepStrictEqual( V.headingActions( entry( reviewed ) ), { close: false, archive: false, confirm: false } );
    // and nothing is offered while a flow is running
    assert.deepStrictEqual( V.headingActions( entry( { actionInProgress: true } ) ),
        { close: false, archive: false, confirm: false } );
} );

test( 'REGRESSION: without an [edit] link, a delisting is still found under removal/', function () {
    // Logged out, or with section editing turned off, the heading has only
    // the file link, and the Red Panda delisting was read as a nomination of
    // "File:Red_Panda.JPG", a page that does not exist.
    function heading( text, file, edit ) {
        return {
            textContent: text,
            querySelector: function ( sel ) {
                if ( /mw-editsection/.test( sel ) ) return edit ? { href: edit } : null;
                return { getAttribute: function () { return '/wiki/' + file; } };
            }
        };
    }
    assert.strictEqual( A.headingNomPage( heading( 'File:Red Panda.JPG (delist)', 'File:Red_Panda.JPG' ) ),
        'Commons:Featured picture candidates/removal/File:Red Panda.JPG' );
    assert.strictEqual( A.headingNomPage( heading( 'Gulf fritillary, Brazil', 'File:Gulf_fritillary_(Agraulis_vanillae).jpg' ) ),
        'Commons:Featured picture candidates/File:Gulf fritillary (Agraulis vanillae).jpg' );
    // The [edit] link, when there is one, names the page, even where the
    // heading does not say "(delist)", as older delistings do not.
    var hadLocation = 'location' in global;
    if ( !hadLocation ) global.location = { href: 'https://commons.wikimedia.org/wiki/Commons:Featured_picture_candidates' };
    try {
        assert.strictEqual( A.headingNomPage( heading( 'File:A.jpg, not delisted[edit]', 'File:A.jpg',
            '/w/index.php?title=Commons:Featured_picture_candidates/removal/File:A.jpg&action=edit&section=T-1' ) ),
            'Commons:Featured picture candidates/removal/File:A.jpg' );
    } finally {
        if ( !hadLocation ) delete global.location;
    }
} );

test( 'delist and replace, and a withdrawn delisting, are left to a person as FPCBot leaves them', function () {
    function entry( extra ) {
        var e = { isDelist: true, alreadyClosed: false, archived: false, wikitext: '[[File:A.jpg|300px]]' };
        for ( var k in extra ) e[ k ] = extra[ k ];
        return e;
    }
    var none = { close: false, archive: false, confirm: false };
    assert.deepStrictEqual( V.headingActions( entry( { delistAndReplace: true, verdict: { result: 'leave open' },
        unreviewed: { params: { delist: 'X', keep: 'X', neutral: 'X', delisted: 'X' } } } ) ), none );
    assert.deepStrictEqual( V.headingActions( entry( { cancelled: 'withdrawn', verdict: { result: 'withdrawn' } } ) ), none );
} );

test( 'REGRESSION: a delisting is written with FPCBot\'s delist template, which its park step reads', function () {
    // FPCBot parks a delisting from {{FPC-delist-results-reviewed}} and
    // nothing else (VERIFIED_DELIST_RESULT_REGEX, kept here as fpc.py has
    // it). Written as a nomination's template it would stay in the list
    // for good, recorded as featured=no.
    var VERIFIED = /\{\{\s*FPC-delist-results-reviewed\s*\|\s*delist\s*=\s*(\d+)\s*\|\s*keep\s*=\s*(\d+)\s*\|\s*neutral\s*=\s*(\d+)\s*\|\s*delisted\s*=\s*(\w+).*?\}\}/;
    var e = { isDelist: true, verdict: { result: 'not delisted' }, tally: { support: 9, oppose: 9, neutral: 9 } };
    var kept = A.buildResultTemplate( { entry: e, filteredTally: { support: 3, oppose: 6, neutral: 0 } } );
    assert.strictEqual( kept, '{{FPC-delist-results-reviewed|delist=3|keep=6|neutral=0|delisted=no|sig=~~~~}}' );
    assert.deepStrictEqual( kept.match( VERIFIED ).slice( 1 ), [ '3', '6', '0', 'no' ] );
    var gone = A.buildResultTemplate( { entry: e, manualResult: 'delisted',
        filteredTally: { support: 8, oppose: 1, neutral: 2 } } );
    assert.deepStrictEqual( gone.match( VERIFIED ).slice( 1 ), [ '8', '1', '2', 'yes' ] );
    // The heading ends as fix_heading ends it.
    var head = '===[[:File:A.jpg]] (delist)===\n[[File:A.jpg|300px]]';
    assert.strictEqual( A.updateHeadingLine( head, 'not delisted' ),
        '===[[:File:A.jpg]] (delist), not delisted===\n[[File:A.jpg|300px]]' );
    assert.strictEqual( A.updateHeadingLine( A.updateHeadingLine( head, 'not delisted' ), 'delisted' ),
        '===[[:File:A.jpg]] (delist), delisted===\n[[File:A.jpg|300px]]' );
    // and a nomination keeps its own words
    assert.strictEqual( A.updateHeadingLine( '===[[:File:A.jpg]]===', 'withdrawn' ), '===[[:File:A.jpg]], not featured===' );
    assert.ok( /^\{\{FPC-results-reviewed\|support=3\|oppose=6\|/.test( A.buildResultTemplate( {
        entry: { verdict: { result: 'not featured' } }, filteredTally: { support: 3, oppose: 6, neutral: 0 } } ) ) );
} );

test( 'REGRESSION: FPCBot\'s count of a delisting is read from delist= and keep=', function () {
    // Read as support= and oppose=, it was 0 and 0, and the Confirm panel
    // would have written that over FPCBot's count.
    var e = { isDelist: true, unreviewed: { params: { delist: '3', keep: '6', neutral: '1', delisted: 'no' } } };
    assert.deepStrictEqual( A.botTally( e ), { support: 3, oppose: 6, neutral: 1 } );
    assert.strictEqual( A.tallyText( e, A.botTally( e ) ), '3 delist · 6 keep · 1 neutral' );
    assert.deepStrictEqual( A.botTally( { unreviewed: { params: { support: '7', oppose: '1' } } } ),
        { support: 7, oppose: 1, neutral: 0 } );
    var c = lib.eligibility.confirmCheck( { support: 7, oppose: 1, neutral: 0 }, { support: 6, oppose: 1, neutral: 0 },
        [], [], 'delisted', true );
    assert.strictEqual( c.result, 'not delisted' );
    assert.strictEqual( c.flips, true );
    assert.strictEqual( lib.eligibility.confirmCheck( { support: 3, oppose: 6, neutral: 0 },
        { support: 3, oppose: 6, neutral: 0 }, [], [], 'not delisted', true ).flips, false );
} );

test( 'a panel opens under the row of badges, so a badge redrawn meanwhile replaces the old one', function () {
    // Opened between the heading and the row, the panel hid the row from
    // renderBadge, which then made a second row above it and left the old
    // badge standing under the panel.
    var src = require( 'fs' ).readFileSync( path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' );
    assert.strictEqual( src.indexOf( 'insertBefore( panel, entry.head.nextSibling )' ), -1, 'a panel still opens right under the heading' );
    assert.ok( ( src.match( /openPanelUnder\( entry, panel \);/g ) || [] ).length >= 4 );
    // A heading, its row and the rest of the nomination, as siblings.
    function node( cls ) {
        var n = { classList: { contains: function ( c ) { return c === cls; } }, nextElementSibling: null, nextSibling: null };
        return n;
    }
    var head = node( 'mw-heading' ), row = node( 'fpc-widgets-row' ), body = node( 'p' ), order = [ head, row, body ];
    var parent = { insertBefore: function ( n, ref ) {
        order.splice( ref ? order.indexOf( ref ) : order.length, 0, n );
        order.forEach( function ( x, i ) { x.nextElementSibling = x.nextSibling = order[ i + 1 ] || null; } );
    } };
    order.forEach( function ( x, i ) { x.parentNode = parent; x.nextElementSibling = x.nextSibling = order[ i + 1 ] || null; } );
    var panel = node( 'fpc-archiver-panel' );
    A.openPanelUnder( { head: head }, panel );
    assert.deepStrictEqual( order.map( function ( x ) { return x === head ? 'head' : x === row ? 'row' : x === panel ? 'panel' : 'body'; } ),
        [ 'head', 'row', 'panel', 'body' ] );
} );

test( 'a delisting\'s Close and Confirm save its result and stop before a promotion\'s parking', function () {
    // The parking this script runs is a promotion's, and on a delisting it
    // would tag the picture being removed as featured. FPCBot parks a
    // delisting from the reviewed result.
    var src = require( 'fs' ).readFileSync( path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' );
    function body( name ) {
        var start = src.indexOf( 'function ' + name + '(' );
        return src.slice( start, src.indexOf( '\n    function ', start + 1 ) );
    }
    [ 'doSaveClose', 'renderConfirmer' ].forEach( function ( name ) {
        var b = body( name ),
            delist = b.indexOf( 'if ( entry.isDelist ) {' ),
            handover = b.indexOf( 'showDelistHandover(', delist ),
            back = b.indexOf( 'return;', handover ),
            parking = b.indexOf( 'postCloseActions(' );
        assert.ok( delist > 0 && handover > delist && back > handover, name + ' hands a delisting over' );
        assert.ok( parking > back, name + ' reaches the parking before it stops for a delisting' );
        assert.ok( b.indexOf( 'recordPendingClose(' ) > back, name + ' records a delisting for a resumed parking' );
    } );
    // The panel and archiveReady write the same text, built in one place.
    assert.ok( body( 'renderConfirmer' ).indexOf( 'confirmedText( entry, wt, counts, status, galleryLink )' ) > 0,
        'the Confirm panel does not build its text with confirmedText' );
    var confirm = body( 'confirmedText' );
    [ "'{{FPC-delist-results-reviewed'", "'|delist='", "'|keep='", "'|delisted='" ].forEach( function ( part ) {
        assert.ok( confirm.indexOf( part ) > 0, 'Confirm does not write ' + part );
    } );
} );

test( 'every reading of an entry\'s votes says whether it is a delisting', function () {
    // The eligibility check re-reads the votes after the badge is drawn, and
    // read without the flag a delisting comes back with no votes at all.
    var fs = require( 'fs' );
    var source = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' );
    var calls = source.match( /(?:extractVoteRecords|tallyVotes)\(\s*(?:entry\.)?w(?:ikitext|t)\s*,\s*entry\.startDate[^)]*\)/g ) || [];
    assert.ok( calls.length >= 5, 'found ' + calls.length );
    calls.forEach( function ( c ) { assert.ok( /entry\.isDelist\s*\)$/.test( c ), c ); } );
} );

test( 'delist and replace is told apart, a struck or hidden one is not', function () {
    assert.strictEqual( V.hasDelistAndReplaceVote( '*{{Dar}} --[[User:A|A]]' ), true );
    assert.strictEqual( V.hasDelistAndReplaceVote( '*{{Delistandreplace}} --[[User:A|A]]' ), true );
    assert.strictEqual( V.hasDelistAndReplaceVote( '*{{Delist and replace}}' ), true );
    assert.strictEqual( V.hasDelistAndReplaceVote( '*{{D&R}}' ), true );
    assert.strictEqual( V.hasDelistAndReplaceVote( '*<s>{{Dar}}</s> changed my mind {{Delist}}' ), false );
    assert.strictEqual( V.hasDelistAndReplaceVote( '<!-- {{Dar}} -->\n*{{Delist}}' ), false );
    assert.strictEqual( V.hasDelistAndReplaceVote( '*{{Delist}} --[[User:A|A]]' ), false );
} );

test( 'the votes of a delisting are called delist and keep on screen', function () {
    assert.strictEqual( V.kindWord( { isDelist: true }, 'support' ), 'delist' );
    assert.strictEqual( V.kindWord( { isDelist: true }, 'oppose' ), 'keep' );
    assert.strictEqual( V.kindWord( { isDelist: true }, 'neutral' ), 'neutral' );
    assert.strictEqual( V.kindWord( {}, 'support' ), 'support' );
    assert.strictEqual( M.voteMargin( { support: 4, oppose: 0 }, true ), 'needs 3 more delist votes' );
    assert.strictEqual( M.voteMargin( { support: 7, oppose: 3 }, true ), '1 keep from failing' );
} );

/* ---------------- signatures and dates ---------------- */
group( 'Signatures and the voting period' );

test( 'REGRESSION: lineSignatureTime takes the LAST timestamp, not the first', function () {
    // A quoted date used to hijack both the period anchor and a vote's time.
    var line = '* {{Oppose}} per [[User:Zoe|Zoe]] at 10:00, 2 January 2026 (UTC), still bad.' +
        ' --[[User:Bob|Bob]] 09:00, 20 January 2026 (UTC)';
    assert.strictEqual( new Date( V.lineSignatureTime( line ) ).toISOString(), '2026-01-20T09:00:00.000Z' );
} );

test( 'lineSignatureTime returns null with no timestamp', function () {
    assert.strictEqual( V.lineSignatureTime( '* {{Support}} unsigned' ), null );
} );

test( 'REGRESSION: any {{Info}} line anchors the period, not only "nominated by"', function () {
    // A quarter of live nominations are self-noms without that phrase; they
    // used to fall through to the unsafe earliest-signature fallback.
    var wt = '*{{Info}} My own work. --[[User:W|W]] 08:00, 10 January 2026 (UTC)\n' +
        '*{{Comment}} pasted older note --[[User:B|B]] 12:00, 2 December 2025 (UTC)';
    assert.strictEqual( D.nominationStartDate( wt ).toISOString(), '2026-01-10T08:00:00.000Z' );
} );

test( 'REGRESSION: a date quoted on the {{Info}} line does not anchor the period', function () {
    var wt = '*{{Info}} discussed at [[COM:VP]] 09:00, 1 January 2026 (UTC); my own work.' +
        ' --[[User:N|N]] 12:00, 15 July 2026 (UTC)';
    assert.strictEqual( D.nominationStartDate( wt ).toISOString(), '2026-07-15T12:00:00.000Z' );
} );

test( 'classic "nominated by" form still anchors correctly', function () {
    var wt = '*{{Info}} Created by X – nominated by --[[User:A|A]] 08:00, 10 January 2026 (UTC)';
    assert.strictEqual( D.nominationStartDate( wt ).toISOString(), '2026-01-10T08:00:00.000Z' );
} );

test( 'with no {{Info}} line, falls back to the earliest signature', function () {
    var wt = '* {{Support}} --[[User:C|C]] 09:00, 11 January 2026 (UTC)\n' +
        '* {{Support}} --[[User:D|D]] 07:00, 9 January 2026 (UTC)';
    assert.strictEqual( D.nominationStartDate( wt ).toISOString(), '2026-01-09T07:00:00.000Z' );
} );

/* ---------------- cancellation ---------------- */
group( 'Cancellation templates' );

test( 'all withdraw spellings are recognised', function () {
    [ '{{Withdraw}}', '{{Withdrawn}}', '{{Wd}}', '{{Wdn}}' ].forEach( function ( t ) {
        assert.strictEqual( V.detectCancellation( '* ' + t + ' giving up' + SIG, 3 ), 'withdrawn', t );
    } );
} );

test( 'FPX and FPD are recognised', function () {
    assert.strictEqual( V.detectCancellation( '* {{FPX|out of scope}}' + SIG, 0 ), 'FPXed' );
    assert.strictEqual( V.detectCancellation( '* {{FPD|over the limit}}' + SIG, 0 ), 'FPDed' );
} );

test( 'a clean nomination is not cancelled', function () {
    assert.strictEqual( V.detectCancellation( '* {{Support}} good' + SIG, 5 ), null );
} );

/* ---------------- verdict ---------------- */
group( 'Verdict thresholds' );

function verdict( S, O, age ) {
    return V.computeVerdict( {
        tally: { support: S, oppose: O, neutral: 0 },
        ageDays: age, imageCount: 1, cancelled: null, unreviewed: null
    } ).result;
}

test( 'the FPC rule: >=7 support AND support >= 2x oppose', function () {
    assert.strictEqual( verdict( 7, 3, 9.5 ), 'featured' );      // 7 >= 7, 7 >= 6
    assert.strictEqual( verdict( 7, 4, 9.5 ), 'not featured' );  // 7 < 8
    assert.strictEqual( verdict( 6, 0, 9.5 ), 'not featured' );  // under the floor
    assert.strictEqual( verdict( 20, 10, 9.5 ), 'featured' );    // exactly 2x
} );

test( 'before any early-close rule applies, the nomination stays open', function () {
    assert.strictEqual( verdict( 12, 0, 3 ), 'leave open' );
    assert.strictEqual( verdict( 5, 0, 5 ), 'leave open' );
} );

test( 'no fifth-day rule with alternatives, whose votes are split', function () {
    // A thumbnail alternative is invisible to imageCount, so the clear-winner
    // rule offered a close on day 6 that no rule allows.
    var e = { tally: { support: 10, oppose: 0, neutral: 0 }, ageDays: 6.4, imageCount: 1,
        hasAlternatives: true, cancelled: null, unreviewed: null };
    assert.strictEqual( V.computeVerdict( e ).result, 'leave open' );
    e.ageDays = 9.5;
    assert.strictEqual( V.computeVerdict( e ).result, 'featured' );
} );

test( 'fifth-day rules: speedy promote at S>=10 with no opposes, speedy decline at S<=1', function () {
    assert.strictEqual( verdict( 10, 0, 5 ), 'featured' );
    assert.strictEqual( verdict( 12, 0, 5 ), 'featured' );
    assert.strictEqual( verdict( 1, 0, 5 ), 'not featured' );
    assert.strictEqual( verdict( 10, 1, 5 ), 'leave open' );   // an oppose blocks the speedy path
} );

/* ---------------- naming and sort keys ---------------- */
group( 'Naming and sort keys' );

test( 'REGRESSION: stripNomPrefixes handles Set/, removal/, File: and Image:', function () {
    // addArchiveCategories built its DEFAULTSORT with an inline chain that only
    // stripped ^File:, so sets sorted under "S" and removals under "r".
    assert.strictEqual( N.stripNomPrefixes( 'File:Cathedral.jpg' ), 'Cathedral.jpg' );
    assert.strictEqual( N.stripNomPrefixes( 'Image:Old style.jpg' ), 'Old style.jpg' );
    assert.strictEqual( N.stripNomPrefixes( 'Set/Bird flight' ), 'Bird flight' );
    assert.strictEqual( N.stripNomPrefixes( 'removal/File:Delisted.jpg' ), 'Delisted.jpg' );
} );

test( 'nameToSortKey strips diacritics', function () {
    assert.strictEqual( N.nameToSortKey( 'Ángel' ).charAt( 0 ), 'A' );
} );

test( 'bareFilename keeps dots inside the name', function () {
    assert.strictEqual( N.bareFilename( 'File:A.b.c.jpg' ), 'A.b.c' );
} );

test( 'wikipattern escapes regex metacharacters', function () {
    var re = new RegExp( N.wikipattern( 'File:A (1).jpg' ) );
    assert.ok( re.test( 'File:A (1).jpg' ) );
    assert.ok( !re.test( 'File:AX1Xjpg' ) );
} );

test( 'parseGalleryLink splits page and section', function () {
    var g = N.parseGalleryLink( 'Places/Architecture#Cityscapes' );
    assert.strictEqual( g.section, 'Cityscapes' );
    assert.ok( /Places\/Architecture/.test( g.pageName ) );
} );

/* ---------------- archive categories ---------------- */
group( 'Archive categories' );

test( 'subject mapping for the main gallery branches', function () {
    assert.strictEqual( A.detectSubjectPhrase( 'Animals/Birds' ).phrase, 'of animals' );
    assert.strictEqual( A.detectSubjectPhrase( 'Places/Natural' ).phrase, 'of natural scenes' );
    assert.strictEqual( A.detectSubjectPhrase( 'Places/Architecture/Cityscapes' ).phrase,
        'of cityscapes and settlements' );
    assert.strictEqual( A.detectSubjectPhrase( '' ).phrase, 'without subject' );
} );

test( 'status categories use the canonical wording', function () {
    var c = A.statusCatNames( 2026, 'featured' );
    assert.ok( /2026 successful candidates for featured picture status/.test( c.statusCat ) );
} );

test( 'updateAssessmentsTemplate is idempotent when already correct', function () {
    var wt = '{{Assessments|featured=1|com-nom=File:X.jpg}}';
    assert.strictEqual( A.updateAssessmentsTemplate( wt, 1, 'File:X.jpg' ).upToDate, true );
} );

test( 'updateAssessmentsTemplate adds featured= to an existing template', function () {
    var r = A.updateAssessmentsTemplate( '{{Assessments|quality=1}}', 1, 'File:X.jpg' );
    assert.strictEqual( r.found, true );
    assert.ok( /featured=1/.test( r.newText ) );
    assert.ok( /quality=1/.test( r.newText ) );
} );

test( 'gallery insertion finds taxonomic headings whatever the spacing', function () {
    // The colon matcher regressed once and dumped every colon-bearing anchor
    // into Unsorted, i.e. all the Animals/Plants galleries.
    [ '=== Family : Muridae (Murids)===',
      '=== Family : Muridae (Murids) ===',
      '===Family : Muridae (Murids)===' ].forEach( function ( heading ) {
        var page = 'intro line\n' + heading + '\n<gallery mode="packed-hover">\n' +
            'File:A.jpg|a\n</gallery>\n';
        var place = A.findGalleryInsertionPlace( { section: 'Family : Muridae (Murids)' }, page );
        assert.ok( place && place.start > 0, 'should locate: ' + heading );
    } );
} );

test( 'gallery insertion handles a plain spaced heading', function () {
    var page = 'intro line\n== Birds ==\n<gallery>\nFile:A.jpg|a\n</gallery>\n';
    var place = A.findGalleryInsertionPlace( { section: 'Birds' }, page );
    assert.ok( place && place.start > 0 );
    assert.strictEqual( place.realSection, 'Birds' );
} );

test( 'gallery insertion reports a missing section instead of guessing', function () {
    var page = 'intro line\n== Birds ==\n<gallery>\nFile:A.jpg|a\n</gallery>\n';
    assert.ok( A.findGalleryInsertionPlace( { section: 'Reptiles' }, page ).warning );
} );

test( 'the nominator is told which section their picture landed in', function () {
    // The complaint that prompted this: a link to the gallery PAGE drops the
    // reader at the top of seventy sections and hundreds of images.
    assert.strictEqual(
        A.promotionNote( null, 'Places/Architecture/Exteriors#Netherlands' ),
        ' It is now listed at [[Commons:Featured pictures/Places/Architecture/' +
        'Exteriors#Netherlands|Exteriors › Netherlands]].' );
} );

test( 'no section, no link: a page-top link is what it replaces', function () {
    [ 'Places/Architecture/Exteriors', 'Places/Architecture/Exteriors#', '#Netherlands', '', null ]
        .forEach( function ( target ) {
            assert.strictEqual( A.galleryLink( target ), '', String( target ) );
            assert.strictEqual( A.promotionNote( null, target ), '', String( target ) );
        } );
    // The tally still stands on its own.
    assert.strictEqual(
        A.promotionNote( { support: 8, oppose: 1, neutral: 0 }, 'Places/Architecture/Exteriors' ),
        ' It passed with 8 support votes and 1 against.' );
} );

test( 'the notice says how the vote went and where the picture is now', function () {
    // On User talk:Benjism89 (25 September 2026) the notice gave the gallery
    // as a raw path under the box and never said the picture passed 25 to 0.
    assert.strictEqual(
        A.promotionNote( { support: 25, oppose: 0, neutral: 0 },
            'Places/Architecture/Bridges#United Kingdom' ),
        ' It passed with 25 support votes and none against, and it is now listed at ' +
        '[[Commons:Featured pictures/Places/Architecture/Bridges#United Kingdom|' +
        'Bridges › United Kingdom]].' );
} );

test( 'the tally names opposes and neutrals only when there are some', function () {
    assert.strictEqual( A.voteSummary( { support: 12, oppose: 2, neutral: 1 } ),
        '12 support votes, 2 against and 1 neutral' );
    assert.strictEqual( A.voteSummary( { support: 9, oppose: 1, neutral: 0 } ),
        '9 support votes and 1 against' );
    assert.strictEqual( A.voteSummary( { support: 9, oppose: 0, neutral: 2 } ),
        '9 support votes, none against and 2 neutral' );
} );

test( 'no result box, no tally: nothing ever passed with 0 votes', function () {
    // extractCountsFromResultTemplate() answers 0/0/0 when it finds no box.
    assert.strictEqual( A.voteSummary( { support: 0, oppose: 0, neutral: 0 } ), '' );
    assert.strictEqual( A.voteSummary( null ), '' );
    assert.strictEqual(
        A.promotionNote( { support: 0, oppose: 0, neutral: 0 },
            'Places/Architecture/Exteriors#Netherlands' ),
        ' It is now listed at [[Commons:Featured pictures/Places/Architecture/' +
        'Exteriors#Netherlands|Exteriors › Netherlands]].' );
} );

test( 'the gallery link reads as words, whatever the anchor looks like', function () {
    // Nominations often write the anchor with underscores. The label must not.
    assert.strictEqual( A.galleryLink( 'Places/Architecture/Bridges#United_Kingdom' ),
        '[[Commons:Featured pictures/Places/Architecture/Bridges#United_Kingdom|' +
        'Bridges › United Kingdom]]' );
    assert.strictEqual( A.galleryLink( 'Animals/Birds/Coraciiformes#Family : Coraciidae (Rollers)' ),
        '[[Commons:Featured pictures/Animals/Birds/Coraciiformes#Family : Coraciidae (Rollers)|' +
        'Coraciiformes › Family : Coraciidae (Rollers)]]' );
    assert.strictEqual( A.galleryLink( 'Sports#Individual sports' ),
        '[[Commons:Featured pictures/Sports#Individual sports|Sports › Individual sports]]' );
} );

test( 'a picture already in the gallery is found under its real heading', function () {
    // A run that stopped after the gallery step leaves the file listed. On the
    // retry the notices must link the heading it sits under, not the one the
    // nomination asked for.
    var page = 'Intro, see File:Other.jpg.\n== Bridges ==\n=== Wales ===\n' +
        '<gallery>\nFile:A.jpg|a\n</gallery>\n=== Unsorted ===\n' +
        '<gallery>\nFile:Berwick_bridge.jpg|b\n</gallery>\n';
    assert.strictEqual( A.sectionHolding( page, 'File:Berwick bridge.jpg' ), 'Unsorted' );
    assert.strictEqual( A.sectionHolding( page, 'File:A.jpg' ), 'Wales' );
    assert.strictEqual( A.sectionHolding( page, 'File:Other.jpg' ), '' );
    assert.strictEqual( A.sectionHolding( page, 'File:Missing.jpg' ), '' );
    assert.strictEqual( A.sectionHolding( '', 'File:A.jpg' ), '' );
} );

test( 'the uploader and the creator are told who nominated their picture', function () {
    assert.strictEqual(
        A.promotionNote( { support: 25, oppose: 0, neutral: 0 },
            'Places/Architecture/Bridges#United Kingdom', 'Benjism89' ),
        ' It was nominated by Benjism89 and passed with 25 support votes and none against. ' +
        'It is now listed at [[Commons:Featured pictures/Places/Architecture/Bridges#United Kingdom|' +
        'Bridges › United Kingdom]].' );
    assert.strictEqual( A.promotionNote( null, '', 'Benjism89' ), ' It was nominated by Benjism89.' );
    // Unlinked on purpose. A link to the user page would ping the nominator
    // about a promotion their own notice has already announced.
    assert.ok( !/\[\[/.test( A.promotionNote( { support: 7 }, '', 'Benjism89' ) ) );
} );

test( 'every combination of tally, gallery and nominator reads cleanly', function () {
    // A guard over all the branches at once, because the broken case is
    // always the one nobody wrote a test for.
    var tallies = [ null, { support: 0, oppose: 0, neutral: 0 }, { support: 1 },
            { support: 7, oppose: 3, neutral: 0 }, { support: 25, oppose: 0, neutral: 4 },
            { support: '11', oppose: '2', neutral: '' } ],
        targets = [ '', null, 'Sports', 'Sports#', 'Places/Architecture/Bridges#United_Kingdom' ],
        nominators = [ '', null, 'Poco a poco' ];
    tallies.forEach( function ( c ) {
        targets.forEach( function ( t ) {
            nominators.forEach( function ( n ) {
                var s = A.promotionNote( c, t, n ),
                    what = JSON.stringify( [ c, t, n ] ) + ' gave "' + s + '"';
                if ( s === '' ) {
                    assert.ok( !n, 'a known nominator is always named: ' + what );
                    return;
                }
                assert.ok( /^ It (passed|was|is) /.test( s ), 'starts a sentence: ' + what );
                assert.ok( /[^.]\.$/.test( s ), 'ends with one full stop: ' + what );
                assert.ok( !/ {2}|undefined|null|NaN|\b0 support/.test( s ), 'no junk: ' + what );
                assert.ok( s.indexOf( '\u2014' ) < 0, 'no em-dash: ' + what );
                assert.ok( ( s.match( /\. It /g ) || [] ).length <= 1, 'two sentences at most: ' + what );
            } );
        } );
    } );
} );

test( 'the tally and the gallery go into the template, not after it', function () {
    // {{FPpromotion}} and {{FPpromotionSet2}} took support, oppose, neutral,
    // gallerypage and gallerysection on 16 October 2026.
    assert.strictEqual(
        A.promotionParams( { support: 25, oppose: 2, neutral: 1 },
            'Places/Architecture/Bridges#United Kingdom' ),
        '|support=25|oppose=2|neutral=1' +
        '|gallerypage=Places/Architecture/Bridges|gallerysection=United Kingdom' );
    // Zero is written out. The box says how the vote went, and "0 oppose" is
    // part of that.
    assert.strictEqual( A.promotionParams( { support: '11', oppose: '', neutral: undefined }, '' ),
        '|support=11|oppose=0|neutral=0' );
    assert.strictEqual( A.promotionParams( null, 'Sports#Individual_sports' ),
        '|gallerypage=Sports|gallerysection=Individual sports' );
} );

test( 'the template parameters leave out what the sentence used to leave out', function () {
    // 0/0/0 is a missing result box, and null is a nomination with an
    // alternative whose votes were split. A page without a section is the
    // page-top link this replaces.
    [ null, {}, { support: 0, oppose: 0, neutral: 0 }, { support: 0, oppose: 3 } ]
        .forEach( function ( c ) {
            [ '', null, 'Sports', 'Sports#', '#Sports' ].forEach( function ( t ) {
                assert.strictEqual( A.promotionParams( c, t ), '',
                    JSON.stringify( [ c, t ] ) );
            } );
        } );
} );

test( 'a pipe in a section name cannot start another parameter', function () {
    assert.strictEqual( A.promotionParams( null, 'Animals/Birds#Rollers | Coraciidae' ),
        '|gallerypage=Animals/Birds|gallerysection=Rollers &#124; Coraciidae' );
    // Commons:Featured pictures/Fungi, "Family : ''incertae sedis''". The
    // anchor is built from the heading as it reads.
    assert.strictEqual( A.promotionParams( null, "Fungi#Family : ''incertae sedis''" ),
        '|gallerypage=Fungi|gallerysection=Family : incertae sedis' );
    assert.strictEqual( A.galleryLink( "Fungi#Family : ''incertae sedis''" ),
        '[[Commons:Featured pictures/Fungi#Family : incertae sedis|Fungi › Family : incertae sedis]]' );
    assert.strictEqual( A.promotionParams( null, "Fungi#''''" ), '' );
} );

test( 'a notice with or without the new parameters is already there', function () {
    var head = '{{FPpromotion|File:Berwick bridge.jpg|subpage=File:Berwick bridge.jpg';
    // As FPCBot and every notice before October 2026 wrote it.
    assert.ok( A.noticeAlreadyThere( head,
        'x\n{{FPpromotion|File:Berwick_bridge.jpg|subpage=File:Berwick bridge.jpg}} /sig' ) );
    // As this script writes it now.
    assert.ok( A.noticeAlreadyThere( head,
        '{{FPpromotion|File:Berwick bridge.jpg|subpage=File:Berwick bridge.jpg' +
        '|support=9|oppose=0|neutral=0}}' ) );
    // A renomination is a different notice.
    assert.ok( !A.noticeAlreadyThere( head,
        '{{FPpromotion|File:Berwick bridge.jpg|subpage=File:Berwick bridge.jpg/2}}' ) );
    assert.ok( !A.noticeAlreadyThere( head, '' ) );
    assert.ok( !A.noticeAlreadyThere( '{{FPpromotion|Pine Trees screen|subpage=Set/Pine Trees screen',
        '{{FPpromotionSet2|Pine Trees screen|subpage=Set/Pine Trees screen}}' ) );
    assert.ok( A.noticeAlreadyThere( '{{FPpromotionSet2|Pine Trees screen|subpage=Set/Pine Trees screen',
        '{{FPpromotionSet2|Pine Trees screen|subpage=Set/Pine Trees screen|gallerypage=Plants}}' ) );
} );

test( 'the promoted file is the one alternative= names, as a title', function () {
    // Confirm used to write alternative= into the result and then promote the
    // original, because only Archive and Close switched to the winner.
    function reviewed( alt ) {
        return 'votes\n{{FPC-results-reviewed|support=10|oppose=0|neutral=0|featured=yes' +
            '|gallery=Places/Natural#Lakes|alternative=' + alt + '|sig=x}}\n';
    }
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:Lake_Louise_edit.jpg' ) ),
        'File:Lake Louise edit.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'Image:lake.jpg' ) ), 'File:lake.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'file: Lake.jpg' ) ), 'File:Lake.jpg' );
    // A bare file name is read as one. The existence check still applies.
    assert.strictEqual( A.chosenAlternative( reviewed( 'Lake.jpg' ) ), 'File:Lake.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'yes' ) ), '' );
    assert.strictEqual( A.chosenAlternative( reviewed( '' ) ), '' );
    assert.strictEqual( A.chosenAlternative( 'no result box here' ), '' );
    // Only the reviewed result decides. A bot proposal still awaiting review
    // does not.
    assert.strictEqual( A.chosenAlternative( '{{FPC-results-unreviewed|support=X|alternative=File:A.jpg}}' ), '' );
} );

test( 'alternative= is read the way a wikilink would read it', function () {
    function reviewed( alt ) {
        return '{{FPC-results-reviewed|support=10|oppose=0|neutral=0|featured=yes' +
            '|gallery=Animals/Reptiles|alternative=' + alt + '|sig=x}}';
    }
    // Real values from closed nominations. Commons calls the raw forms invalid
    // titles, so taking them literally put a broken name into the FP list,
    // the gallery and the notice.
    assert.strictEqual(
        A.chosenAlternative( reviewed( 'File:Boyd%27s forest dragon (Lophosaurus boydii) Daintree.jpg' ) ),
        'File:Boyd\'s forest dragon (Lophosaurus boydii) Daintree.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:I-35W Collapse %26 Recovery.jpg' ) ),
        'File:I-35W Collapse & Recovery.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:Devil&#39;s Bridge.jpg' ) ), 'File:Devil\'s Bridge.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:A &amp; B.jpg' ) ), 'File:A & B.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:Lake.jpg <!-- the uncropped one -->' ) ), 'File:Lake.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( ':File:Lake.jpg' ) ), 'File:Lake.jpg' );
    // A percent sign that is not an escape stays as it is.
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:100% pure.jpg' ) ), 'File:100% pure.jpg' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:Bad %E0%A4 bytes.jpg' ) ), 'File:Bad %E0%A4 bytes.jpg' );
    // No case is changed. JavaScript maps a leading ß to SS and a Georgian
    // letter to its capital, and both real files would then be missing.
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:ß.png' ) ), 'File:ß.png' );
    assert.strictEqual( A.chosenAlternative( reviewed( 'File:\u10d0. \u10de\u10e3\u10e8\u10d9\u10d8\u10dc\u10d8\u10e1 1.jpg' ) ),
        'File:\u10d0. \u10de\u10e3\u10e8\u10d9\u10d8\u10dc\u10d8\u10e1 1.jpg' );
} );

test( 'the result in force is the last one on the page', function () {
    // A nomination closed twice keeps the old result above the new one.
    var wt = '<s>{{FPC-results-reviewed|support=3|oppose=0|featured=no|alternative=File:Old.jpg|sig=a}}</s>\n' +
        'reopened\n{{FPC-results-reviewed|support=9|oppose=0|featured=yes|alternative=File:New.jpg|sig=b}}';
    assert.strictEqual( A.chosenAlternative( wt ), 'File:New.jpg' );
    assert.strictEqual( A.currentResultParams( wt ).support, '9' );
    assert.deepStrictEqual( A.currentResultParams( 'nothing' ), {} );
} );

test( 'each version of a nomination with alternatives gets its own votes', function () {
    // The Close panel used to write the whole-page sum, which matched the
    // closer's count in 5% of 110 real closes with alternatives.
    var sig = function ( u, h ) { return ' -- [[User:' + u + '|' + u + ']] ' + h + ':00, 2 September 2026 (UTC)'; };
    var wt = [
        '=== [[:File:Lake Louise.jpg]] ===',
        '[[File:Lake Louise.jpg|frameless]]',
        '*{{Info}} c/u/n' + sig( 'Nom', 10 ),
        '*{{Oppose}} Oversharpened.' + sig( 'O1', 11 ),
        '*{{Support}}' + sig( 'S0', 11 ),
        '',
        '==== Alternative ====',
        '[[File:Lake Louise edit.jpg|thumb|x300px|less sharpening]]',
        '*{{Support}} Much better.' + sig( 'O1', 12 ),
        '*{{Support}}' + sig( 'S1', 12 ),
        '*{{Neutral}}' + sig( 'N1', 12 )
    ].join( '\n' );
    var images = A.alternativeImageLines( wt );
    assert.deepStrictEqual( images, [
        { file: 'File:Lake Louise.jpg', line: 1 },
        { file: 'File:Lake Louise edit.jpg', line: 7 } ] );
    // detectAlternativeFiles reads its list from the same place.
    assert.deepStrictEqual( V.detectAlternativeFiles( wt ), [ 'File:Lake Louise.jpg', 'File:Lake Louise edit.jpg' ] );
    var records = [
        { kind: 'oppose', lineIndex: 3 }, { kind: 'support', lineIndex: 4 },
        { kind: 'support', lineIndex: 8 }, { kind: 'support', lineIndex: 9 },
        { kind: 'neutral', lineIndex: 10 }, { kind: 'comment', lineIndex: 9 } ];
    assert.deepStrictEqual( A.tallyByVersion( records, images ), {
        'File:Lake Louise.jpg': { support: 1, oppose: 1, neutral: 0 },
        'File:Lake Louise edit.jpg': { support: 2, oppose: 0, neutral: 1 } } );
    // A vote above every image goes to the first one.
    assert.deepStrictEqual( A.tallyByVersion( [ { kind: 'support', lineIndex: 0 } ], images )[ 'File:Lake Louise.jpg' ],
        { support: 1, oppose: 0, neutral: 0 } );
    assert.deepStrictEqual( A.tallyByVersion( records, [] ), {} );
    // One vote per person and version, the last one. Voting on both versions
    // counts once in each.
    var twice = [
        { kind: 'oppose', lineIndex: 3, signer: 'Bob' }, { kind: 'support', lineIndex: 4, signer: 'Bob' },
        { kind: 'support', lineIndex: 8, signer: 'Bob' }, { kind: 'support', lineIndex: 9, signer: 'bob' } ];
    assert.deepStrictEqual( A.tallyByVersion( twice, images ), {
        'File:Lake Louise.jpg': { support: 1, oppose: 0, neutral: 0 },
        'File:Lake Louise edit.jpg': { support: 1, oppose: 0, neutral: 0 } } );
} );

test( 'an image name is read the way the wiki reads the link', function () {
    // "&amp;" stayed in the name and came back from the dropdown as "&", so
    // the version's count was never found and the close wrote the page sum.
    var images = A.alternativeImageLines( '[[File:Pico de Fogo &amp; summit.jpg|500px]]\n' +
        '*{{Support}} -- [[User:A|A]] 10:00, 2 September 2026 (UTC)\n' +
        '[[File:Pico_de_Fogo_%26_summit_-_2.jpg|thumb|x300px]]' );
    assert.deepStrictEqual( images.map( function ( im ) { return im.file; } ),
        [ 'File:Pico de Fogo & summit.jpg', 'File:Pico de Fogo & summit - 2.jpg' ] );
} );

test( 'a picture above the first vote is part of the nomination, not a version', function () {
    // A diagram in the nominator's text took every vote from the picture
    // that won, an astronomy nomination closed as 0 support.
    var images = [ { file: 'File:Burst.jpg', line: 1 }, { file: 'File:Diagram.jpg', line: 3 },
        { file: 'File:Burst edit.jpg', line: 9 } ];
    var records = [ { kind: 'support', lineIndex: 5, signer: 'A' }, { kind: 'support', lineIndex: 6, signer: 'B' },
        { kind: 'support', lineIndex: 10, signer: 'C' } ];
    assert.deepStrictEqual( A.tallyByVersion( records, images ), {
        'File:Burst.jpg': { support: 2, oppose: 0, neutral: 0 },
        'File:Diagram.jpg': { support: 0, oppose: 0, neutral: 0 },
        'File:Burst edit.jpg': { support: 1, oppose: 0, neutral: 0 } } );
    assert.strictEqual( A.firstVoteLineOf( records ), 5 );
    assert.strictEqual( A.firstVoteLineOf( [] ), Infinity );
} );

test( 'the discussion starts at the first signature, struck votes included', function () {
    // The original drew only a vote its voter struck and a comment. Counting
    // from the first live vote made the alternative look like part of the
    // nomination and handed its eight supports to the original.
    var wt = [
        '=== [[:File:T.jpg]] ===',
        '[[File:T.jpg|frameless]]',
        '*{{Info}} c/u/n -- [[User:Nom|Nom]] 10:00, 2 September 2026 (UTC)',
        '*<s>{{Support}}</s> I prefer the alternative below. -- [[User:Nom|Nom]] 10:05, 2 September 2026 (UTC)',
        '',
        '==== Alternative ====',
        '[[File:T brighter.jpg|thumb|x300px]]',
        '*{{Support}} -- [[User:A|A]] 11:00, 2 September 2026 (UTC)'
    ].join( '\n' );
    assert.strictEqual( A.firstSignedLineOf( wt ), 2 );
    assert.strictEqual( A.firstSignedLineOf( 'no signature' ), Infinity );
    var images = A.alternativeImageLines( wt );
    var records = V.extractVoteRecords( wt, START ).records.filter( function ( r ) { return r.kind !== 'comment'; } );
    assert.deepStrictEqual( A.tallyByVersion( records, images, A.firstSignedLineOf( wt ) )[ 'File:T brighter.jpg' ],
        { support: 1, oppose: 0, neutral: 0 } );
} );

test( 'the pass rule is seven supports and twice the opposes', function () {
    assert.strictEqual( A.votesPass( { support: 7, oppose: 3 } ), true );
    assert.strictEqual( A.votesPass( { support: 7, oppose: 4 } ), false );
    assert.strictEqual( A.votesPass( { support: 6, oppose: 0 } ), false );
} );

test( 'a nomination with alternatives is never closed in bulk on its votes', function () {
    function nom( alts, result ) {
        return { status: 'loaded', alreadyClosed: false, isSet: false, verdict: { result: result },
            lastEditDate: new Date( Date.now() - 3 * 86400000 ),
            wikitext: '[[File:A.jpg|frameless]]\n' + ( alts ? '[[File:A edit.jpg|thumb|x300px]]\n' : '' ) };
    }
    assert.strictEqual( A.readyForAutoClose( nom( false, 'featured' ) ), true );
    assert.strictEqual( A.readyForAutoClose( nom( true, 'featured' ) ), false );
    assert.strictEqual( A.readyForAutoClose( nom( true, 'not featured' ) ), false );
    // A withdrawal does not depend on the votes, so it can still go in bulk.
    assert.strictEqual( A.readyForAutoClose( nom( true, 'withdrawn' ) ), true );
    // The same file shown twice full size makes parking stop on its image
    // count, so it cannot go in bulk either.
    var twice = nom( false, 'featured' );
    twice.wikitext = '[[File:A.jpg|500x320px]]\n[[File:A.jpg|500x320px]]\n';
    assert.strictEqual( A.readyForAutoClose( twice ), false );
} );

test( 'the creator is read from the {{Info}} paragraph and nowhere else', function () {
    var sig = ' -- [[User:Nom|Nom]] 10:00, 1 September 2026 (UTC)';
    assert.strictEqual( A.detectCreator( '*{{Info}} A lake. Created by [[User:Cre|Cre]] - uploaded by ' +
        '[[User:Upl|Upl]] - nominated by [[User:Nom|Nom]]' + sig ), 'Cre' );
    assert.strictEqual( A.detectCreator( '*{{Info}} created and uploaded by [[User:Cre|Cre]]' + sig ), 'Cre' );
    // A voter's remark is not a credit. This one used to send User:Famous a
    // creator notice.
    assert.strictEqual( A.detectCreator( '*{{Info}} A lake at dawn. c/u/n by [[User:Nom|Nom]]' + sig + '\n' +
        '*{{Support}} Reminds me of the famous one created by [[User:Famous|Famous]].' + sig ), '' );
    // Luc Viatour's astronomy nominations credit the creator on a
    // continuation line of the {{Info}} paragraph, which must still count.
    assert.strictEqual( A.detectCreator( '*{{Info}} WR 134, a Wolf-Rayet star\nIts winds shape the nebula.\n' +
        'created by [[User:Lviatour|Luc Viatour]] - uploaded by [[User:Lviatour|Luc Viatour]]' + sig ), 'Lviatour' );
    // A blank line ends the paragraph.
    assert.strictEqual( A.detectCreator( '*{{Info}} A lake.\n\ncreated by [[User:Cre|Cre]]' ), '' );
} );

test( 'each notice is headed with the name of its picture', function () {
    // User talk:Giles Laurent carried 84 notices under two headings.
    assert.strictEqual(
        A.promotionHeading( N.bareFilename( 'File:Berwick-upon-Tweed - Royal Border Bridge - 2.jpg' ) ),
        '== FP Promotion: Berwick-upon-Tweed - Royal Border Bridge - 2 ==' );
    assert.strictEqual( A.promotionHeading( 'Jaguars of the Pantanal', true ),
        '== Set Promoted to FP: Jaguars of the Pantanal ==' );
} );

test( 'the result box is repointed at the section the image really went to', function () {
    var wt = 'votes\n{{FPC-results-reviewed|support=16|oppose=0|neutral=0|featured=yes' +
        '|gallery=Places/Architecture/Exteriors|sig=--~~~~}}\n';
    var out = A.replaceGalleryParam( wt, 'Places/Architecture/Exteriors#Netherlands' );
    assert.ok( out.indexOf( '|gallery=Places/Architecture/Exteriors#Netherlands|sig=' ) !== -1 );
    assert.ok( out.indexOf( 'support=16' ) !== -1, 'nothing else may be touched' );
    assert.strictEqual(
        A.replaceGalleryParam( out, 'Places/Architecture/Exteriors#Netherlands' ), null,
        'a link that is already right is left alone' );
    assert.strictEqual( A.replaceGalleryParam( 'no template here', 'X#Y' ), null );
} );

test( 'gallery insertion falls back to Unsorted when the section is absent', function () {
    var page = '== Unsorted ==\n<gallery>\nFile:A.jpg|a\n</gallery>\n';
    assert.ok( A.findUnsortedInsertionPlace( page ) );
} );

/* ---------------- under-reviewed queue ---------------- */
group( 'Under-reviewed queue' );

function nom( title, S, O, age, extra ) {
    var e = { status: 'loaded', fileTitle: title, nomPage: 'X/' + title,
        tally: { support: S, oppose: O, neutral: 0 }, ageDays: age };
    for ( var k in ( extra || {} ) ) e[ k ] = extra[ k ];
    return e;
}

test( 'selects only open, unopposed, below-threshold nominations', function () {
    Q._setNoms( [
        nom( 'one-short', 6, 0, 8.2 ),
        nom( 'at-threshold', 7, 0, 4 ),
        nom( 'opposed', 5, 1, 4 ),
        nom( 'expired', 3, 0, 9.5 ),
        nom( 'withdrawn', 2, 0, 4, { cancelled: 'withdrawn' } ),
        nom( 'bot-closed', 3, 0, 4, { unreviewed: { params: {} } } ),
        nom( 'still-loading', 2, 0, 4, { status: 'loading' } ),
        nom( 'no-age', 2, 0, null ),
        nom( 'two-short', 5, 0, 7.0 )
    ] );
    assert.deepStrictEqual(
        Q.underReviewedNoms().map( function ( n ) { return n.fileTitle; } ),
        [ 'one-short', 'two-short' ]
    );
} );

test( 'orders by least time remaining first', function () {
    Q._setNoms( [ nom( 'later', 4, 0, 2 ), nom( 'urgent', 4, 0, 8.5 ), nom( 'middle', 4, 0, 5 ) ] );
    assert.deepStrictEqual(
        Q.underReviewedNoms().map( function ( n ) { return n.fileTitle; } ),
        [ 'urgent', 'middle', 'later' ]
    );
} );

test( 'empty when every nomination is healthy', function () {
    Q._setNoms( [ nom( 'fine', 9, 0, 3 ), nom( 'contested', 4, 2, 3 ) ] );
    assert.deepStrictEqual( Q.underReviewedNoms(), [] );
} );



/* ---------------- one vote per person ---------------- */
group( 'Per-voter deduplication' );

function tally( lines ) { return V.tallyVotes( lines.join( '\n' ), START ); }

test( 'REGRESSION: a reviewer who changes their mind counts once, not twice', function () {
    // Oppose, a new version is uploaded, then support. Both used to count, and
    // the superseded oppose kept dragging the 2x ratio down.
    var t = tally( [
        '* {{Oppose}} noisy. --[[User:Bob|Bob]] 09:00, 2 January 2026 (UTC)',
        ':{{Comment}} new version up. --[[User:Ann|Ann]] 10:00, 2 January 2026 (UTC)',
        '::{{Support}} better now. --[[User:Bob|Bob]] 11:00, 2 January 2026 (UTC)'
    ] );
    assert.strictEqual( t.support, 1 );
    assert.strictEqual( t.oppose, 0 );
    assert.strictEqual( t.skippedRepeat, 1 );
    assert.deepStrictEqual( t.repeatVoters, [ 'Bob' ] );
} );

test( 'REGRESSION: the close counts one vote per person, the last one', function () {
    // Godrevy Lighthouse July 2026 02: one reviewer supported twice without
    // striking the first support, and the close wrote both.
    assert.deepStrictEqual( V.countOnePerPerson( [
        { kind: 'support', signer: 'Famberhorst' }, { kind: 'support', signer: 'Ann' },
        { kind: 'support', signer: 'famberhorst' } ] ), { support: 2, oppose: 0, neutral: 0 } );
    // A change of mind counts as the last vote only.
    assert.deepStrictEqual( V.countOnePerPerson( [
        { kind: 'oppose', signer: 'Bob' }, { kind: 'support', signer: 'Bob' } ] ),
        { support: 1, oppose: 0, neutral: 0 } );
    // Unsigned votes cannot be attributed, so each counts.
    assert.deepStrictEqual( V.countOnePerPerson( [ { kind: 'support' }, { kind: 'support' } ] ),
        { support: 2, oppose: 0, neutral: 0 } );
    assert.deepStrictEqual( V.countOnePerPerson( [ { kind: 'comment', signer: 'Bob' } ] ),
        { support: 0, oppose: 0, neutral: 0 } );
} );

test( 'the close writes the tally the panel shows', function () {
    // The panel's tally and the written result used to part company on
    // exactly these pages.
    var wt = [
        '* {{Oppose}} noisy. --[[User:Bob|Bob]] 09:00, 2 January 2026 (UTC)',
        ':{{Comment}} new version up. --[[User:Ann|Ann]] 10:00, 2 January 2026 (UTC)',
        '::{{Support}} better now. --[[User:Bob|Bob]] 11:00, 2 January 2026 (UTC)',
        '* {{Support}} --[[User:Cy|Cy]] 12:00, 2 January 2026 (UTC)',
        '* {{Support}} again. --[[User:Cy|Cy]] 13:00, 2 January 2026 (UTC)'
    ].join( '\n' );
    var records = V.extractVoteRecords( wt, START ).records.filter( function ( r ) {
        return r.kind !== 'comment' && !r.late && r.signer;
    } );
    var t = V.tallyVotes( wt, START );
    assert.deepStrictEqual( V.countOnePerPerson( records ),
        { support: t.support, oppose: t.oppose, neutral: t.neutral } );
    assert.deepStrictEqual( V.countOnePerPerson( records ), { support: 2, oppose: 0, neutral: 0 } );
} );

test( 'the LAST vote is the one that stands', function () {
    var t = tally( [
        '* {{Support}} fine. --[[User:Bob|Bob]] 09:00, 2 January 2026 (UTC)',
        '* {{Oppose}} spotted dust. --[[User:Bob|Bob]] 12:00, 2 January 2026 (UTC)'
    ] );
    assert.strictEqual( t.support, 0 );
    assert.strictEqual( t.oppose, 1 );
} );

test( 'distinct reviewers all count', function () {
    var t = tally( [
        '* {{Support}} a --[[User:Ann|Ann]] 09:00, 2 January 2026 (UTC)',
        '* {{Support}} b --[[User:Bea|Bea]] 09:00, 2 January 2026 (UTC)',
        '* {{Oppose}} c --[[User:Caz|Caz]] 09:00, 2 January 2026 (UTC)'
    ] );
    assert.strictEqual( t.support, 2 );
    assert.strictEqual( t.oppose, 1 );
    assert.strictEqual( t.skippedRepeat, 0 );
} );

test( 'first-letter case is the same user', function () {
    var t = tally( [
        '* {{Support}} a --[[User:bob|bob]] 09:00, 2 January 2026 (UTC)',
        '* {{Support}} b --[[User:Bob|Bob]] 10:00, 2 January 2026 (UTC)'
    ] );
    assert.strictEqual( t.support, 1 );
} );

/* ---------------- loading ---------------- */
group( 'Loading' );

test( 'a background tab does not swallow the closer', function () {
    // Measured 2026-08-24: in a tab that is not being rendered,
    // mediawiki.notification sat in 'executing' for ever, mw.loader.using()
    // never resolved and the closer simply was not there. Opening FPC pages in
    // background tabs is how a closer works.
    var fs = require( 'fs' );
    var path = require( 'path' );
    var source = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' );
    assert.ok( /visibilitychange/.test( source ),
        'the load has to be tried again when the tab is looked at' );
    assert.ok( /if \( uiStarted \) return;[\s\S]{0,200}uiStarted = true/.test( source ),
        'and twice must still mean once' );
    assert.ok( /\[fpc-archiver\] build/.test( source ),
        '"not there" and "there and did nothing" look the same without a line saying which' );
} );

/* ---------------- vote margin ---------------- */
group( 'Vote margin' );

test( 'reports how many supports are still needed', function () {
    assert.strictEqual( M.voteMargin( { support: 4, oppose: 0 } ), 'needs 3 more supports' );
    assert.strictEqual( M.voteMargin( { support: 6, oppose: 0 } ), 'needs 1 more support' );
    // The 2x rule can bite even above the floor of 7.
    assert.strictEqual( M.voteMargin( { support: 8, oppose: 5 } ), 'needs 2 more supports' );
} );

test( 'reports how many opposes would flip a passing nomination', function () {
    assert.strictEqual( M.voteMargin( { support: 7, oppose: 3 } ), '1 oppose from failing' );
    assert.strictEqual( M.voteMargin( { support: 14, oppose: 3 } ), '5 opposes from failing' );
} );

test( 'a landslide still reports its (large) margin', function () {
    assert.ok( /opposes from failing$/.test( M.voteMargin( { support: 20, oppose: 0 } ) ) );
} );

test( 'no tally, no claim', function () {
    assert.strictEqual( M.voteMargin( null ), '' );
} );

/* ---------------- the nominator's notice, as saved ---------------- */
group( 'Promotion notice on the nominator\'s talk page' );

// A talk page and a nomination behind a fake mw.Api, so the text that would
// be saved can be read back. The nominator is the first author of the
// nomination page.
function noticeRun( talkText, entry, counts, target ) {
    var saved = [],
        api = {
            get: function ( q ) {
                var pages = q.rvlimit === 1 ?
                    [ { title: q.titles, revisions: [ { user: 'Benjism89' } ] } ] :
                    [ { title: q.titles, revisions: [ { timestamp: '2026-10-16T00:00:00Z',
                        slots: { main: { content: talkText } } } ] } ];
                return Promise.resolve( { query: { pages: pages } } );
            },
            postWithToken: function ( type, p ) {
                saved.push( p.text );
                return Promise.resolve( { edit: { result: 'Success' } } );
            }
        };
    return A.notifyNominator( entry.files, entry, 'Closer', api, target, counts )
        .then( function ( r ) { return { result: r, saved: saved }; } );
}

var asyncTests = [];
function testAsync( name, fn ) { asyncTests.push( { name: name, fn: fn } ); }

testAsync( 'a single picture gets the tally and the gallery inside the template', function () {
    return noticeRun( 'Hello.', {
        nomPage: 'Commons:Featured picture candidates/File:Berwick bridge.jpg/2',
        files: [ 'File:Berwick bridge.jpg' ]
    }, { support: 25, oppose: 2, neutral: 1 }, 'Places/Architecture/Bridges#United Kingdom' )
        .then( function ( r ) {
            assert.strictEqual( r.saved.length, 1 );
            assert.strictEqual( r.saved[ 0 ], 'Hello.\n\n== FP Promotion: Berwick bridge ==\n' +
                '{{FPpromotion|File:Berwick bridge.jpg|subpage=File:Berwick bridge.jpg/2' +
                '|support=25|oppose=2|neutral=1' +
                '|gallerypage=Places/Architecture/Bridges|gallerysection=United Kingdom}} /~~~~' );
        } );
} );

testAsync( 'a set gets them inside its own template', function () {
    return noticeRun( '', {
        nomPage: 'Commons:Featured picture candidates/Set/Cypraeidae shells',
        files: [ 'File:A.jpg', 'File:B.jpg' ], isSet: true
    }, { support: 18, oppose: 0, neutral: 0 }, 'Animals/Molluscs#Sea snails' )
        .then( function ( r ) {
            assert.strictEqual( r.saved.length, 1 );
            assert.ok( /\n\{\{FPpromotionSet2\|Cypraeidae shells\|subpage=Set\/Cypraeidae shells\|support=18\|oppose=0\|neutral=0\|gallerypage=Animals\/Molluscs\|gallerysection=Sea snails\}\} \/~~~~$/
                .test( r.saved[ 0 ] ), r.saved[ 0 ] );
            assert.ok( r.saved[ 0 ].indexOf( 'It passed' ) < 0 );
        } );
} );

testAsync( 'an old notice of the same nomination stops a second one', function () {
    return noticeRun( '== FP Promotion ==\n{{FPpromotion|File:Berwick_bridge.jpg|subpage=File:Berwick bridge.jpg}} /x', {
        nomPage: 'Commons:Featured picture candidates/File:Berwick bridge.jpg',
        files: [ 'File:Berwick bridge.jpg' ]
    }, { support: 9 }, '' ).then( function ( r ) {
        assert.deepStrictEqual( r.result, { skipped: true } );
        assert.strictEqual( r.saved.length, 0 );
    } );
} );

testAsync( 'a notice already there in the new form stops a second one', function () {
    return noticeRun( '{{FPpromotion|File:Berwick bridge.jpg|subpage=File:Berwick bridge.jpg' +
        '|support=9|oppose=0|neutral=0|gallerypage=Sports|gallerysection=Rowing}} /x', {
        nomPage: 'Commons:Featured picture candidates/File:Berwick bridge.jpg',
        files: [ 'File:Berwick bridge.jpg' ]
    }, { support: 9 }, 'Sports#Rowing' ).then( function ( r ) {
        assert.strictEqual( r.saved.length, 0 );
    } );
} );

testAsync( 'a set notice already there in the new form stops a second one', function () {
    return noticeRun( '{{FPpromotionSet2|Cypraeidae shells|subpage=Set/Cypraeidae shells|support=18|oppose=0|neutral=0}} /x', {
        nomPage: 'Commons:Featured picture candidates/Set/Cypraeidae shells',
        files: [ 'File:A.jpg' ], isSet: true
    }, { support: 18 }, '' ).then( function ( r ) {
        assert.strictEqual( r.saved.length, 0 );
    } );
} );

/* ---------------- shared pages, two closes at once ---------------- */
group( 'Two closes writing the same pages' );

// A wiki in memory. A read hands back the page as it is, and the save lands
// a moment later, the way a real round trip leaves room for another close to
// read the same page in between. Like MediaWiki, it never reports a conflict
// between two edits by the same account.
function fakeWiki( pages ) {
    var history = {}, next = 100;
    function tick() { return new Promise( function ( r ) { setTimeout( r, 5 ); } ); }
    function revsOf( title ) {
        if ( !history[ title ] ) history[ title ] = [ { revid: next++, user: 'Someone' } ];
        return history[ title ];
    }
    function latest( title ) {
        var h = revsOf( title );
        return h[ h.length - 1 ];
    }
    var wiki = {
        pages: pages,
        // Who the next save is by. The script runs as 'Me'.
        as: 'Me',
        get: function ( q ) {
            var title = q.titles;
            if ( !q.prop ) {
                // An existence check of several titles at once.
                return tick().then( function () {
                    return { query: { pages: title.split( '|' ).map( function ( t ) {
                        return Object.prototype.hasOwnProperty.call( pages, t ) ?
                            { title: t } : { title: t, missing: true };
                    } ) } };
                } );
            }
            return tick().then( function () {
                if ( !Object.prototype.hasOwnProperty.call( pages, title ) ) {
                    return { query: { pages: [ { title: title, missing: true } ] } };
                }
                if ( q.rvlimit === 1 ) {
                    return { query: { pages: [ { title: title, revisions: [ { user: 'Nominator' } ] } ] } };
                }
                var want = String( q.rvprop || '' ).split( '|' );
                if ( q.rvstartid ) {
                    // Newest first, from rvstartid down to rvendid, as MediaWiki lists them.
                    return { query: { pages: [ { title: title, revisions: revsOf( title )
                        .filter( function ( r ) { return r.revid <= q.rvstartid && r.revid >= q.rvendid; } )
                        .reverse().map( function ( r ) { return { revid: r.revid, user: r.user }; } ) } ] } };
                }
                var rev = { slots: { main: { content: pages[ title ] } } };
                if ( want.indexOf( 'ids' ) >= 0 ) rev.revid = latest( title ).revid;
                if ( want.indexOf( 'timestamp' ) >= 0 ) rev.timestamp = '2026-10-16T00:00:00Z';
                return { query: { pages: [ { title: title, revisions: [ rev ] } ] } };
            } );
        },
        postWithToken: function ( type, p ) {
            var by = wiki.as;
            return tick().then( function () {
                var old = latest( p.title ).revid;
                pages[ p.title ] = p.appendtext !== undefined ?
                    ( pages[ p.title ] || '' ) + p.appendtext : p.text;
                revsOf( p.title ).push( { revid: next++, user: by } );
                return { edit: { result: 'Success', oldrevid: old, newrevid: latest( p.title ).revid } };
            } );
        }
    };
    return wiki;
}

// The script asks mw.config who is running it.
global.mw = global.mw || { config: { get: function ( k ) { return k === 'wgUserName' ? 'Me' : null; } } };

var NOW = new Date(),
    MONTH_YEAR = [ 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
        'September', 'October', 'November', 'December' ][ NOW.getUTCMonth() ] + ' ' + NOW.getUTCFullYear(),
    LOG = 'Commons:Featured picture candidates/Log/' + MONTH_YEAR + '-1',
    NOM_A = 'Commons:Featured picture candidates/File:Le beffroi de Douai.jpg',
    NOM_B = 'Commons:Featured picture candidates/File:Cat in Efremov, Russia1.jpg';

function logWiki() {
    var pages = {};
    pages[ LOG ] = '{{FPC log page header}}\n\n{{Commons:Featured picture candidates/File:Older.jpg}}';
    return fakeWiki( pages );
}

testAsync( 'even without the queue, two closes at once keep both log lines', function () {
    // Log/July 2026-2, rev 1248355672 added Le beffroi de Douai and
    // rev 1248355689, five seconds later, added the cat and took it out.
    // The line now goes in with appendtext, which the server applies to the
    // page as it is then, so not even a close in another browser can do that.
    var wiki = logWiki();
    return Promise.all( [
        A.addToLog( NOM_A, 'featured', wiki ),
        A.addToLog( NOM_B, 'featured', wiki )
    ] ).then( function () {
        var text = wiki.pages[ LOG ];
        assert.ok( text.indexOf( '\n{{' + NOM_A + '}}' ) > 0, text );
        assert.ok( text.indexOf( '\n{{' + NOM_B + '}}' ) > 0, text );
        assert.ok( text.indexOf( 'File:Older.jpg' ) > 0, text );
    } );
} );

testAsync( 'a save that replaced a revision made after the read fails, naming the page', function () {
    // Another browser on the same account saved in between. MediaWiki says
    // nothing, but the revision this save replaced is not the one it read.
    var wiki = fakeWiki( { 'Shared page': 'one' } );
    return A.confirmSaved( 'Shared page', /one/, wiki ).then( function () {
        return wiki.get( { titles: 'Shared page', prop: 'revisions', rvprop: 'content|ids' } );
    } ).then( function ( res ) {
        var read = res.query.pages[ 0 ].revisions[ 0 ].revid;
        return wiki.postWithToken( 'csrf', { title: 'Shared page', text: 'one\ntwo' } ).then( function () {
            return A.saveWikitext( 'Shared page', 'one\nthree', 'x', wiki, { baserevid: read } );
        } );
    } ).then( function () {
        throw new Error( 'an overwrite went unnoticed' );
    }, function ( err ) {
        assert.strictEqual( err.code, 'overwrote', err.message );
        assert.ok( /Shared page/.test( err.message ) );
    } );
} );

testAsync( 'with the queue, both lines stay', function () {
    var wiki = logWiki();
    return Promise.all( [
        A.serialiseClose( function () { return A.addToLog( NOM_A, 'featured', wiki ); } ),
        A.serialiseClose( function () { return A.addToLog( NOM_B, 'featured', wiki ); } )
    ] ).then( function ( results ) {
        var text = wiki.pages[ LOG ];
        assert.ok( text.indexOf( '{{' + NOM_A + '}}' ) > 0, text );
        assert.ok( text.indexOf( '{{' + NOM_B + '}}' ) > 0, text );
        assert.ok( text.indexOf( 'File:Older.jpg' ) > 0, text );
        assert.deepStrictEqual( results, [ { skipped: false }, { skipped: false } ] );
    } );
} );

testAsync( 'the queue runs one close at a time, and a failed one does not block the next', function () {
    var running = 0, most = 0, order = [], waits = [];
    function job( name, fails ) {
        return function () {
            running++;
            most = Math.max( most, running );
            return new Promise( function ( r ) { setTimeout( r, 10 ); } ).then( function () {
                running--;
                order.push( name );
                if ( fails ) throw new Error( name );
                return name;
            } );
        };
    }
    function progress( name ) {
        return function ( line ) { waits.push( name + ': ' + line ); };
    }
    var a = A.serialiseClose( job( 'a', true ), progress( 'a' ) ),
        b = A.serialiseClose( job( 'b' ), progress( 'b' ) ),
        c = A.serialiseClose( job( 'c' ), progress( 'c' ) );
    return Promise.all( [ a.then( null, function ( e ) { return 'failed ' + e.message; } ), b, c ] )
        .then( function ( r ) {
            assert.deepStrictEqual( r, [ 'failed a', 'b', 'c' ] );
            assert.deepStrictEqual( order, [ 'a', 'b', 'c' ] );
            assert.strictEqual( most, 1 );
            // The first runs at once, the two behind it say they wait.
            assert.deepStrictEqual( waits, [
                'b: ⋯ Waiting for the previous close to finish',
                'c: ⋯ Waiting for the previous close to finish' ] );
        } );
} );

testAsync( 'a line that is gone after the save fails the step', function () {
    var wiki = fakeWiki( { 'Some page': 'nothing here' } );
    return A.confirmSaved( 'Some page', /\{\{X\}\}/, wiki ).then( function () {
        throw new Error( 'confirmed a line that is not there' );
    }, function ( err ) {
        assert.ok( /not on Some page/.test( err.message ) );
    } );
} );

testAsync( 'with the queue, both chronological entries stay, numbered in order', function () {
    var month = 'Commons:Featured pictures/chronological/' + MONTH_YEAR,
        pages = {};
    pages[ month ] = '== x ==\n<gallery>\n' +
        'File:Older.jpg|[[Commons:Featured picture candidates/File:Older.jpg|1]] x\n</gallery>';
    var wiki = fakeWiki( pages ),
        counts = { support: 9, oppose: 0, neutral: 0 };
    function close( nom, file ) {
        return A.serialiseClose( function () {
            return A.addToCurrentMonth( [ file ], { nomPage: nom, wikitext: '' }, null, counts, wiki );
        } );
    }
    return Promise.all( [
        close( NOM_A, 'File:Le beffroi de Douai.jpg' ),
        close( NOM_B, 'File:Cat in Efremov, Russia1.jpg' )
    ] ).then( function () {
        var text = wiki.pages[ month ];
        assert.ok( text.indexOf( "|2]] '''Le beffroi de Douai" ) > 0, text );
        assert.ok( text.indexOf( "|3]] '''Cat in Efremov, Russia1" ) > 0, text );
    } );
} );

testAsync( 'a nomination that failed is filed under its subject, from its Gallery line', function () {
    // Commons:Featured picture candidates/File:Great tit (00308).jpg was
    // filed "without subject" on 2026-09-28 although it asked for
    // Animals/Birds/Passeriformes.
    var nom = 'Commons:Featured picture candidates/File:Great tit (00308).jpg',
        pages = {};
    pages[ nom ] = '=== File:Great tit (00308).jpg ===\n[[File:Great tit (00308).jpg|frameless]]\n' +
        "{{Info}} A great tit.\n:'''Gallery:''' [[Commons:Featured pictures/Animals/Birds/Passeriformes" +
        '#Family : Paridae (Tits and chickadees)]]\n' +
        '* {{Oppose}} --x\n{{FPC-results-reviewed|support=2|oppose=5|neutral=0|featured=no|sig=x}}';
    var wiki = fakeWiki( pages );
    return A.addArchiveCategories( { nomPage: nom }, 'not featured', '', wiki ).then( function () {
        var text = wiki.pages[ nom ];
        assert.ok( / featured picture candidates of animals\]\]/.test( text ), text );
        assert.ok( text.indexOf( 'without subject' ) < 0, text );
    } );
} );

testAsync( 'a featured close takes its subject from gallery= as FPCBot cleans it', function () {
    // Morgenstimmung-Drenthe (2026-03-14) has gallery=Natural_phenomena#Crepuscular_rays.
    var nom = 'Commons:Featured picture candidates/File:Morgenstimmung.jpg',
        pages = {};
    pages[ nom ] = 'Gallery: [[Commons:Featured pictures/Plants]]\n{{FPC-results-reviewed|featured=yes}}';
    var wiki = fakeWiki( pages );
    return A.addArchiveCategories( { nomPage: nom }, 'featured', 'Natural_phenomena#Crepuscular_rays', wiki )
        .then( function () {
            assert.ok( / featured picture candidates of natural phenomena\]\]/.test( wiki.pages[ nom ] ),
                wiki.pages[ nom ] );
        } );
} );

testAsync( 'a failed close ignores whatever was typed into gallery=', function () {
    // Tost BZT2 brake (May 2026) had a signature typed into gallery=.
    var nom = 'Commons:Featured picture candidates/File:Tost BZT2 brake.jpg',
        pages = {};
    pages[ nom ] = "'''Gallery:''' [[Commons:Featured pictures/Objects/Vehicles/Air transport#Others]]\n" +
        '{{FPC-results-reviewed|featured=no}}';
    var wiki = fakeWiki( pages );
    return A.addArchiveCategories( { nomPage: nom }, 'not featured', '[[User:Cmao20|Cmao20]] 16:36', wiki )
        .then( function () {
            assert.ok( / featured picture candidates of vehicles\]\]/.test( wiki.pages[ nom ] ),
                wiki.pages[ nom ] );
        } );
} );

testAsync( 'the archive categories a page needs are created first, as FPCBot creates them', function () {
    var nom = 'Commons:Featured picture candidates/File:Great tit.jpg',
        year = NOW.getUTCFullYear(),
        month = 'Category:' + MONTH_YEAR.split( ' ' )[ 0 ] + ' ' + year + ' featured picture candidates',
        pages = {};
    pages[ nom ] = "'''Gallery:''' [[Commons:Featured pictures/Animals/Birds]]\n{{FPC-results-reviewed|featured=no}}";
    // Everything exists but the month and the subject for the year.
    [ 'Category:' + year + ' featured picture candidates by month',
        'Category:' + year + ' featured picture candidates',
        'Category:' + year + ' unsuccessful candidates for featured picture status',
        'Category:' + year + ' candidates for featured picture status',
        'Category:' + year + ' featured picture candidates by type',
        'Category:' + year + ' featured picture candidates by subject',
        'Category:Featured picture candidates of animals' ].forEach( function ( t ) { pages[ t ] = 'kept'; } );
    var wiki = fakeWiki( pages );
    return A.addArchiveCategories( { nomPage: nom }, 'not featured', '', wiki ).then( function () {
        var monthNum = ( NOW.getUTCMonth() + 1 ).toString().padStart( 2, '0' );
        assert.strictEqual( wiki.pages[ month ], '{{FPC archive category header|year=' + year + '}}\n\n' +
            '[[Category:' + year + ' featured picture candidates by month| ' + monthNum + ']]' );
        assert.strictEqual( wiki.pages[ 'Category:' + year + ' featured picture candidates of animals' ],
            '{{FPC archive category header|year=' + year + '}}\n\n' +
            '[[Category:' + year + ' featured picture candidates by subject|Animals]]\n' +
            '[[Category:Featured picture candidates of animals| ' + year + ']]' );
        assert.strictEqual( wiki.pages[ 'Category:' + year + ' featured picture candidates' ], 'kept' );
        assert.ok( wiki.pages[ nom ].indexOf( '[[' + month + ']]' ) > 0 );
    } );
} );

test( 'the Gallery line is read as FPCBot reads it', function () {
    assert.strictEqual( A.galleryFromNomination(
        "'''Gallery:''' [[Commons:Featured pictures/Places/Architecture/Bridges#United_Kingdom]]" ),
        'Places/Architecture/Bridges#United Kingdom' );
    assert.strictEqual( A.galleryFromNomination(
        'Gallery: [[Commons:Featured_pictures/Animals/Birds%20of%20prey]]' ), 'Animals/Birds of prey' );
    // A comment or a struck line is not the nomination's choice.
    assert.strictEqual( A.galleryFromNomination(
        '<!-- Gallery: [[Commons:Featured pictures/Animals]] -->\n' +
        '<s>Gallery: [[Commons:Featured pictures/Plants]]</s>' ), '' );
    assert.strictEqual( A.galleryFromNomination( 'no gallery here' ), '' );
    assert.strictEqual( A.detectSubjectPhrase( A.galleryFromNomination(
        "'''Gallery:''' [[Commons:Featured pictures/Animals/Birds/Passeriformes]]" ) ).phrase,
        'of animals' );
} );

testAsync( 'a real close goes through the queue', function () {
    var running = 0, most = 0, waits = [];
    var previous = A._setCloseRunner( function ( entry ) {
        running++;
        most = Math.max( most, running );
        return new Promise( function ( r ) { setTimeout( r, 10 ); } ).then( function () {
            running--;
            return entry.nomPage;
        } );
    } );
    function progress( line ) { waits.push( line ); }
    return Promise.all( [
        A.postCloseActions( { nomPage: 'A' }, 'featured', '', null, {}, progress ),
        A.postCloseActions( { nomPage: 'B' }, 'featured', '', null, {}, progress )
    ] ).then( function ( r ) {
        A._setCloseRunner( previous );
        assert.deepStrictEqual( r, [ 'A', 'B' ] );
        assert.strictEqual( most, 1 );
        assert.strictEqual( waits.length, 1 );
    }, function ( e ) {
        A._setCloseRunner( previous );
        throw e;
    } );
} );

testAsync( 'without the queue, two closes at once lose a chronological entry', function () {
    var month = 'Commons:Featured pictures/chronological/' + MONTH_YEAR,
        pages = {};
    pages[ month ] = '== x ==\n<gallery>\n' +
        'File:Older.jpg|[[Commons:Featured picture candidates/File:Older.jpg|1]] x\n</gallery>';
    var wiki = fakeWiki( pages ),
        counts = { support: 9, oppose: 0, neutral: 0 };
    return Promise.all( [
        A.addToCurrentMonth( [ 'File:Le beffroi de Douai.jpg' ], { nomPage: NOM_A, wikitext: '' }, null, counts, wiki ),
        A.addToCurrentMonth( [ 'File:Cat in Efremov, Russia1.jpg' ], { nomPage: NOM_B, wikitext: '' }, null, counts, wiki )
    ] ).then( function () {
        throw new Error( 'both saves were confirmed although one entry was lost' );
    }, function ( err ) {
        // Whichever notices first, the read-back of the one that lost its
        // line or the overwrite check of the one that took it out.
        assert.ok( err.code === 'overwrote' || /not on .* after saving/.test( err.message ), err.message );
        var text = wiki.pages[ month ];
        assert.ok( text.indexOf( 'Le beffroi' ) < 0 || text.indexOf( 'Cat in Efremov' ) < 0, text );
    } );
} );

testAsync( 'once the queue is empty, even after a failure, nothing says it is waiting', function () {
    var waits = [];
    function progress( line ) { waits.push( line ); }
    function later( fails ) {
        return function () {
            return new Promise( function ( r ) { setTimeout( r, 5 ); } ).then( function () {
                if ( fails ) throw new Error( 'x' );
            } );
        };
    }
    return A.serialiseClose( later( true ), progress ).then( null, function () {} )
        .then( function () { return A.serialiseClose( later(), progress ); } )
        .then( function () { return A.serialiseClose( later(), progress ); } )
        .then( function () {
            assert.deepStrictEqual( waits, [] );
        } );
} );

testAsync( 'across tabs, the close runs inside the browser lock', function () {
    var had = Object.prototype.hasOwnProperty.call( global, 'navigator' ),
        saved = global.navigator,
        names = [], inside = false, ranInside = null;
    Object.defineProperty( global, 'navigator', { configurable: true, writable: true, value: {
        locks: { request: function ( name, options, cb ) {
            cb = cb || options;
            names.push( name );
            return Promise.resolve().then( function () {
                inside = true;
                return cb( { name: name } );
            } ).then( function ( v ) {
                inside = false;
                return v;
            }, function ( e ) {
                inside = false;
                throw e;
            } );
        } }
    } } );
    function restore() {
        if ( had ) {
            Object.defineProperty( global, 'navigator', { configurable: true, writable: true, value: saved } );
        } else {
            delete global.navigator;
        }
    }
    return A.serialiseClose( function () {
        ranInside = inside;
        return new Promise( function ( r ) { setTimeout( r, 5 ); } ).then( function () { return 'done'; } );
    } ).then( function ( v ) {
        restore();
        assert.strictEqual( v, 'done' );
        assert.deepStrictEqual( names, [ 'fpc-archiver-postclose' ] );
        assert.ok( ranInside );
        assert.strictEqual( ranInside, true );
    }, function ( e ) {
        restore();
        throw e;
    } );
} );

function withNavigator( value, body ) {
    var had = Object.prototype.hasOwnProperty.call( global, 'navigator' ),
        saved = global.navigator;
    Object.defineProperty( global, 'navigator', { configurable: true, writable: true, value: value } );
    function restore() {
        if ( had ) {
            Object.defineProperty( global, 'navigator', { configurable: true, writable: true, value: saved } );
        } else {
            delete global.navigator;
        }
    }
    return Promise.resolve().then( body ).then( function ( v ) {
        restore();
        return v;
    }, function ( e ) {
        restore();
        throw e;
    } );
}

testAsync( 'a browser that refuses the lock still closes', function () {
    var ran = false;
    return withNavigator( { locks: { request: function () {
        return Promise.reject( new Error( 'SecurityError' ) );
    } } }, function () {
        return A.serialiseClose( function () { ran = true; return 'done'; } );
    } ).then( function ( v ) {
        assert.strictEqual( v, 'done' );
        assert.ok( ran );
    } );
} );

testAsync( 'a close waiting for another tab says so', function () {
    var waits = [], calls = [];
    return withNavigator( { locks: { request: function ( name, options, cb ) {
        if ( typeof options === 'function' ) {
            calls.push( 'wait' );
            return Promise.resolve().then( function () { return options( { name: name } ); } );
        }
        calls.push( 'try' );
        // Another tab holds it, so ifAvailable gives no lock.
        return Promise.resolve().then( function () { return cb( null ); } );
    } } }, function () {
        return A.serialiseClose( function () { return 'done'; }, function ( line ) { waits.push( line ); } );
    } ).then( function ( v ) {
        assert.strictEqual( v, 'done' );
        assert.deepStrictEqual( calls, [ 'try', 'wait' ] );
        assert.deepStrictEqual( waits, [ '⋯ Waiting for a close in another tab to finish' ] );
    } );
} );

testAsync( 'a close that fails inside the lock is not run a second time', function () {
    var runs = 0;
    return withNavigator( { locks: { request: function ( name, options, cb ) {
        return Promise.resolve().then( function () { return ( cb || options )( { name: name } ); } );
    } } }, function () {
        return A.serialiseClose( function () {
            runs++;
            throw new Error( 'step failed' );
        } );
    } ).then( function () {
        throw new Error( 'the failure was swallowed' );
    }, function ( e ) {
        assert.strictEqual( e.message, 'step failed' );
        assert.strictEqual( runs, 1 );
    } );
} );

testAsync( 'an edit by another account in between, which MediaWiki merged, is not an overwrite', function () {
    // FPCBot adds to another section of the same page while we save. The
    // save succeeds and oldrevid names FPCBot's revision, not ours.
    var wiki = fakeWiki( { 'Commons:Featured pictures, list': 'animals\nplaces' } );
    return wiki.get( { titles: 'Commons:Featured pictures, list', prop: 'revisions', rvprop: 'content|ids' } )
        .then( function ( res ) {
            var read = res.query.pages[ 0 ].revisions[ 0 ].revid;
            wiki.as = 'FPCBot';
            return wiki.postWithToken( 'csrf', { title: 'Commons:Featured pictures, list',
                text: 'animals + bot\nplaces' } ).then( function () {
                wiki.as = 'Me';
                return A.saveWikitext( 'Commons:Featured pictures, list', 'animals + bot\nplaces + ours',
                    'x', wiki, { baserevid: read } );
            } );
        } ).then( function ( edit ) {
            assert.strictEqual( edit.result, 'Success' );
        } );
} );

test( 'every save that checks its timestamp also checks the revision it replaced', function () {
    // A mechanical guard. Each call site that forgets baserevid silently
    // gives up the overwrite check, and no single test would notice.
    var src = require( 'fs' ).readFileSync(
            path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' ),
        re = /basetimestamp: (\w+)\.timestamp(\s*[,}])/g,
        m, sites = 0;
    while ( ( m = re.exec( src ) ) ) {
        var after = src.slice( m.index, m.index + 120 ),
            before = src.slice( Math.max( 0, m.index - 900 ), m.index );
        // Edits sent straight to the API, the close of the nomination and
        // the FPD notice, are on the nomination page alone and not shared.
        if ( before.lastIndexOf( 'postWithToken' ) > before.lastIndexOf( 'saveWithRetry' ) ) continue;
        sites++;
        assert.ok( new RegExp( 'baserevid: ' + m[ 1 ] + '\\.revid' ).test( after ),
            'no baserevid next to ' + after.split( '\n' )[ 0 ] );
    }
    assert.ok( sites >= 9, 'found ' + sites + ' sites' );
    // And readWikitext must ask for the ids, or every revid is undefined.
    assert.ok( /rvprop: 'content\|timestamp\|ids'/.test( src ) );
} );

testAsync( 'a log line that is gone right after the save fails the step', function () {
    var wiki = logWiki(),
        post = wiki.postWithToken;
    // The save reports Success, and another device takes the line out again.
    wiki.postWithToken = function ( type, p ) {
        return post( type, p ).then( function ( r ) {
            wiki.pages[ LOG ] = wiki.pages[ LOG ].replace( p.appendtext, '' );
            return r;
        } );
    };
    return A.addToLog( NOM_A, 'featured', wiki ).then( function () {
        throw new Error( 'a lost line was confirmed' );
    }, function ( err ) {
        assert.ok( /not on .* after saving/.test( err.message ), err.message );
    } );
} );

testAsync( 'a chronological entry that is gone right after the save fails the step', function () {
    var month = 'Commons:Featured pictures/chronological/' + MONTH_YEAR,
        pages = {};
    pages[ month ] = '== x ==\n<gallery>\nFile:Older.jpg|[[x|1]] x\n</gallery>';
    var wiki = fakeWiki( pages ),
        before = pages[ month ],
        post = wiki.postWithToken;
    wiki.postWithToken = function ( type, p ) {
        return post( type, p ).then( function ( r ) {
            wiki.pages[ month ] = before;
            return r;
        } );
    };
    return A.addToCurrentMonth( [ 'File:Le beffroi de Douai.jpg' ], { nomPage: NOM_A, wikitext: '' }, null,
        { support: 9, oppose: 0, neutral: 0 }, wiki ).then( function () {
        throw new Error( 'a lost entry was confirmed' );
    }, function ( err ) {
        assert.ok( /not on .* after saving/.test( err.message ), err.message );
    } );
} );

testAsync( 'every archive category is created with the text FPCBot gives it', function () {
    var wiki = fakeWiki( {} );
    return A.ensureArchiveCategories( {
        year: 2027,
        monthCat: 'Category:March 2027 featured picture candidates',
        monthNum: '03',
        statusCat: 'Category:2027 withdrawn candidates for featured picture status',
        statusSuperCat: 'Category:Withdrawn candidates for featured picture status',
        subjectCat: 'Category:2027 featured picture candidates without subject',
        subject: { phrase: 'without subject', key: '!Without' },
        setCat: 'Category:2027 featured picture set nominations'
    }, wiki ).then( function () {
        var h = '{{FPC archive category header|year=2027}}\n\n';
        assert.deepStrictEqual( wiki.pages, {
            'Category:March 2027 featured picture candidates':
                h + '[[Category:2027 featured picture candidates by month| 03]]',
            'Category:2027 featured picture candidates by month':
                h + '[[Category:2027 featured picture candidates| Month]]',
            'Category:2027 featured picture candidates':
                h + '[[Category:Featured picture candidates by year| 2027]]',
            'Category:2027 withdrawn candidates for featured picture status':
                h + '[[Category:2027 candidates for featured picture status| ]]\n' +
                '[[Category:Withdrawn candidates for featured picture status| 2027]]',
            'Category:2027 candidates for featured picture status':
                h + '[[Category:2027 featured picture candidates by type| +]]',
            'Category:2027 featured picture candidates by type':
                h + '[[Category:2027 featured picture candidates| Type]]',
            'Category:2027 featured picture candidates without subject':
                '{{FPC archive category header|year=2027|maintenance=yes}}\n\n' +
                '[[Category:2027 featured picture candidates by subject|!Without]]\n' +
                '[[Category:Featured picture candidates without subject| 2027]]',
            'Category:2027 featured picture candidates by subject':
                h + '[[Category:2027 featured picture candidates| Subject]]',
            'Category:Featured picture candidates without subject':
                '{{FPC archive category header|maintenance=yes}}\n\n' +
                '[[Category:Featured picture candidates by subject|!Without]]',
            'Category:2027 featured picture set nominations':
                h + '[[Category:2027 featured picture candidates by type| >]]\n' +
                '[[Category:Featured picture set nominations| 2027]]'
        } );
    } );
} );

testAsync( 'a category somebody created a moment ago is left alone', function () {
    var wiki = fakeWiki( {} ),
        post = wiki.postWithToken;
    wiki.postWithToken = function ( type, p ) {
        if ( p.createonly ) {
            return Promise.reject( 'articleexists' );
        }
        return post( type, p );
    };
    return A.ensureArchiveCategories( {
        year: 2027, monthCat: 'Category:March 2027 featured picture candidates', monthNum: '03',
        statusCat: 'Category:2027 successful candidates for featured picture status',
        statusSuperCat: 'Category:Successful candidates for featured picture status',
        subjectCat: 'Category:2027 featured picture candidates of animals',
        subject: { phrase: 'of animals', key: 'Animals' }, setCat: ''
    }, wiki ).then( function () {
        assert.deepStrictEqual( wiki.pages, {} );
    } );
} );

test( 'the Gallery line ignores everything FPCBot filters out', function () {
    var real = "\n'''Gallery:''' [[Commons:Featured pictures/Animals/Birds]]";
    [ '<s>Gallery: [[Commons:Featured pictures/Plants]]</s>',
        '<strike>Gallery: [[Commons:Featured pictures/Plants]]</strike>',
        '<del class="x">Gallery: [[Commons:Featured pictures/Plants]]</del>',
        '<nowiki>Gallery: [[Commons:Featured pictures/Plants]]</nowiki>',
        '{{Strikethrough|Gallery: [[Commons:Featured pictures/Plants]] {{x}}}}',
        '{{ImageNote|id=1}}Gallery: [[Commons:Featured pictures/Plants]]{{ImageNoteEnd|id=1}}',
        '{{Collapse top|old}}Gallery: [[Commons:Featured pictures/Plants]]{{Collapse bottom}}',
        '{{cot|old}}Gallery: [[Commons:Featured pictures/Plants]]{{cob}}',
        '<!-- Gallery: [[Commons:Featured pictures/Plants]] -->' ].forEach( function ( hidden ) {
        assert.strictEqual( A.galleryFromNomination( hidden + real ), 'Animals/Birds', hidden );
    } );
    // An unclosed comment hides nothing for FPCBot either.
    assert.strictEqual( A.galleryFromNomination( '<!-- x' + real ), 'Animals/Birds' );
} );

test( 'percent escapes are decoded one by one, as unquote() does', function () {
    assert.strictEqual( A.cleanGalleryLink( 'Natural%20phenomena/Rainbows 100%' ),
        'Natural phenomena/Rainbows 100%' );
    assert.strictEqual( A.cleanGalleryLink( 'Places/Caf%C3%A9s%ZZ' ), 'Places/Cafés%ZZ' );
} );

group( 'Confirming FPCBot\'s close' );

// The nomination as FPCBot left it on 28 June 2026, rev 1240130756, and the
// line Radomianin wrote over its result at 15:07:22 in rev 1240201641. A
// Confirm drawn from the earlier text saved five seconds later and took that
// review out.
var POKROVSKA = 'Commons:Featured picture candidates/File:Покровська церква 2017 WLM’25 15.jpg',
    BOT_RESULT_RE = /^\{\{FPC-results-unreviewed.*$/m,
    RADOMIANIN_RESULT = '{{FPC-results-reviewed|support=2|oppose=2|neutral=0|featured=no|' +
        'gallery=Places/Architecture/Religious buildings#Ukraine|sig=-- [[User:Radomianin|Radomianin]] ' +
        '<small>([[User talk:Radomianin|talk]])</small> 15:07, 28 June 2026 (UTC)}}';

function pokrovska() {
    return require( 'fs' ).readFileSync(
        path.join( __dirname, 'fpc-archiver-pokrovska-sample.txt' ), 'utf8' );
}

// What the Confirm panel would save from that text.
function confirmedPokrovska( text ) {
    return text.replace( BOT_RESULT_RE, function () {
        return '{{FPC-results-reviewed|support=2|oppose=2|neutral=0|featured=no|' +
            'gallery=Places/Architecture/Religious buildings#Ukraine|sig=--~~~~}}';
    } );
}

// A wiki holding the nomination as `now`, which counts the saves sent to it.
// Unlike fakeWiki, every revision of the nomination has an id and a time of
// its own, and a save is checked the way MediaWiki checks it
// (PageEdit::hasConflict). It conflicts when its basetimestamp or its
// baserevid is not the latest revision's, except that with a basetimestamp a
// conflict with the same account is ignored. Without either nothing is
// checked. This fake does not merge, so a conflict is always refused.
// `afterRead` runs once, just after the nomination is read, for an edit that
// lands between the read and the save.
function confirmWiki( now ) {
    var pages = {};
    if ( now !== null ) pages[ POKROVSKA ] = now;
    var wiki = fakeWiki( pages ),
        get = wiki.get,
        post = wiki.postWithToken,
        clock = Date.parse( '2026-06-28T13:03:12Z' ),
        nextId = 1240130756;
    function newRev( user ) {
        clock += 5000;
        wiki.revs.push( { revid: ++nextId, user: user,
            timestamp: new Date( clock ).toISOString().replace( '.000Z', 'Z' ) } );
    }
    wiki.revs = now === null ? [] :
        [ { revid: nextId, timestamp: '2026-06-28T13:03:12Z', user: 'FPCBot' } ];
    wiki.sent = [];
    wiki.editBy = function ( user, text ) {
        wiki.pages[ POKROVSKA ] = text;
        newRev( user );
    };
    wiki.get = function ( q ) {
        return get( q ).then( function ( res ) {
            var page = res.query.pages[ 0 ],
                last = wiki.revs[ wiki.revs.length - 1 ];
            if ( q.titles === POKROVSKA && page.revisions && last ) {
                page.revisions[ 0 ].timestamp = last.timestamp;
                page.revisions[ 0 ].revid = last.revid;
            }
            if ( q.titles === POKROVSKA && wiki.afterRead ) {
                var then = wiki.afterRead;
                wiki.afterRead = null;
                then();
            }
            return res;
        } );
    };
    wiki.postWithToken = function ( type, p ) {
        wiki.sent.push( p );
        var last = wiki.revs[ wiki.revs.length - 1 ];
        if ( p.title === POKROVSKA && last ) {
            var conflict = ( p.basetimestamp && p.basetimestamp !== last.timestamp ) ||
                ( p.baserevid && p.baserevid !== last.revid );
            if ( conflict && p.basetimestamp && last.user === wiki.as ) {
                conflict = false;
            }
            if ( conflict ) {
                return Promise.reject( 'editconflict' );
            }
        }
        if ( wiki.answer ) {
            return Promise.resolve( wiki.answer );
        }
        return post( type, p ).then( function ( res ) {
            if ( p.title === POKROVSKA ) {
                newRev( wiki.as );
            }
            return res;
        } );
    };
    return wiki;
}

// Long enough for a save that nobody waited for to land in the fake wiki.
function settle() {
    return new Promise( function ( r ) { setTimeout( r, 30 ); } );
}

testAsync( 'Confirm saves over the page it was drawn from, pinned to the revision it read', function () {
    var loaded = pokrovska(),
        wiki = confirmWiki( loaded ),
        next = confirmedPokrovska( loaded );
    return A.saveConfirmedResult( { nomPage: POKROVSKA }, loaded, next, 'Confirming', wiki ).then( function () {
        assert.strictEqual( wiki.pages[ POKROVSKA ], next );
        assert.strictEqual( wiki.sent.length, 1 );
        assert.strictEqual( wiki.sent[ 0 ].baserevid, 1240130756,
            'the save names the revision it was compared with' );
        assert.strictEqual( wiki.sent[ 0 ].basetimestamp, undefined,
            'with a basetimestamp, MediaWiki would ignore an edit by the same account in between' );
        assert.strictEqual( wiki.sent[ 0 ].nocreate, 1 );
        assert.strictEqual( wiki.sent[ 0 ].assert, 'user' );
    } );
} );

testAsync( 'an edit by the same account between the read and the save is not saved over', function () {
    // The closer comments on the nomination from another tab at that moment.
    // MediaWiki raises no conflict between two edits by one account when the
    // save carries a basetimestamp, so only baserevid keeps the comment.
    var loaded = pokrovska(),
        comment = '*{{Comment}} One moment, please --[[User:Me|Me]] 15:07, 28 June 2026 (UTC)\n',
        mine = loaded.replace( BOT_RESULT_RE, function ( line ) { return comment + line; } ),
        wiki = confirmWiki( loaded );
    wiki.afterRead = function () { wiki.editBy( 'Me', mine ); };
    return A.saveConfirmedResult( { nomPage: POKROVSKA }, loaded, confirmedPokrovska( loaded ),
        'Confirming', wiki ).then( function () {
        throw new Error( 'the comment was saved over' );
    }, function ( err ) {
        assert.strictEqual( err.code, 'editconflict', err.message );
        return settle().then( function () {
            assert.strictEqual( wiki.pages[ POKROVSKA ], mine );
        } );
    } );
} );

testAsync( 'REGRESSION: Confirm writes nothing over a review saved after the page loaded', function () {
    var loaded = pokrovska(),
        reviewed = loaded.replace( BOT_RESULT_RE, function () { return RADOMIANIN_RESULT; } ),
        wiki = confirmWiki( loaded );
    wiki.editBy( 'Radomianin', reviewed );
    return A.saveConfirmedResult( { nomPage: POKROVSKA }, loaded, confirmedPokrovska( loaded ),
        'Confirming', wiki ).then( function () {
        throw new Error( 'the review was saved over' );
    }, function ( err ) {
        assert.strictEqual( err.code, 'reviewed', err.message );
        assert.ok( /reviewed result was saved/.test( err.message ) && /nothing was written/i.test( err.message ),
            err.message );
        assert.strictEqual( wiki.sent.length, 0 );
        // The panel builds the Archive panel from this, so it has to be the
        // page as it is now and not the one the panel was drawn from.
        assert.strictEqual( err.fresh.text, reviewed );
        assert.strictEqual( err.fresh.timestamp, wiki.revs[ wiki.revs.length - 1 ].timestamp );
        return settle().then( function () {
            assert.strictEqual( wiki.pages[ POKROVSKA ], reviewed );
        } );
    } );
} );

testAsync( 'a review saved between the read and the save is refused by the wiki, not saved over', function () {
    // The re-read sees the page as the panel did, and Radomianin's review
    // lands a moment later. What stops the save then is the timestamp it
    // carries, and only if it is the one of the revision that was read.
    var loaded = pokrovska(),
        reviewed = loaded.replace( BOT_RESULT_RE, function () { return RADOMIANIN_RESULT; } ),
        wiki = confirmWiki( loaded );
    wiki.afterRead = function () { wiki.editBy( 'Radomianin', reviewed ); };
    return A.saveConfirmedResult( { nomPage: POKROVSKA }, loaded, confirmedPokrovska( loaded ),
        'Confirming', wiki ).then( function () {
        throw new Error( 'the review was saved over' );
    }, function ( err ) {
        assert.strictEqual( err.code, 'editconflict', err.message );
        return settle().then( function () {
            assert.strictEqual( wiki.pages[ POKROVSKA ], reviewed );
        } );
    } );
} );

testAsync( 'a save the wiki did not make is not taken for one it made', function () {
    // A CAPTCHA, or an abuse filter that only warns, answers without an
    // error and without saving. Taken for a save, the panel would go on to
    // archive a close that is not on the page.
    var loaded = pokrovska(),
        wiki = confirmWiki( loaded );
    wiki.answer = { edit: { result: 'Failure', captcha: { type: 'image', id: '1' } } };
    return A.saveConfirmedResult( { nomPage: POKROVSKA }, loaded, confirmedPokrovska( loaded ),
        'Confirming', wiki ).then( function () {
        throw new Error( 'an unsaved edit was reported as saved' );
    }, function ( err ) {
        assert.ok( /^Edit failed/.test( err.message ), err.message );
        assert.strictEqual( wiki.pages[ POKROVSKA ], loaded );
    } );
} );

testAsync( 'Confirm writes nothing over a vote cast after the page loaded', function () {
    var loaded = pokrovska(),
        vote = '*{{Support}} --[[User:Someone|Someone]] 14:00, 28 June 2026 (UTC)\n',
        now = loaded.replace( BOT_RESULT_RE, function ( line ) { return vote + line; } ),
        wiki = confirmWiki( loaded );
    wiki.editBy( 'Someone', now );
    return A.saveConfirmedResult( { nomPage: POKROVSKA }, loaded, confirmedPokrovska( loaded ),
        'Confirming', wiki ).then( function () {
        throw new Error( 'the vote was saved over' );
    }, function ( err ) {
        assert.strictEqual( err.code, 'changed', err.message );
        assert.ok( /changed since this page was loaded/.test( err.message ) && /Reload the page/.test( err.message ),
            err.message );
        assert.strictEqual( wiki.sent.length, 0 );
        return settle().then( function () {
            assert.strictEqual( wiki.pages[ POKROVSKA ], now );
        } );
    } );
} );

testAsync( 'Confirm does not write a nomination that is gone', function () {
    var loaded = pokrovska(),
        wiki = confirmWiki( null );
    return A.saveConfirmedResult( { nomPage: POKROVSKA }, loaded, confirmedPokrovska( loaded ),
        'Confirming', wiki ).then( function () {
        throw new Error( 'a missing nomination was written' );
    }, function ( err ) {
        assert.strictEqual( err.code, 'vanished', err.message );
        assert.ok( /page is gone/.test( err.message ), err.message );
        assert.strictEqual( wiki.sent.length, 0 );
        return settle().then( function () {
            assert.ok( !Object.prototype.hasOwnProperty.call( wiki.pages, POKROVSKA ) );
        } );
    } );
} );

test( 'a nomination that changed since the page loaded is offered nothing until a reload', function () {
    // Its Confirm panel refused and asked for a reload. Offering Confirm
    // again from the heading would build the same panel from the same old
    // text, only to be refused again.
    var waiting = { unreviewed: { params: {} }, verdict: { result: 'not featured' },
        alreadyClosed: false, archived: false, wikitext: '[[File:A.jpg|300px]]' };
    assert.strictEqual( V.headingActions( waiting ).confirm, true );
    waiting.changedSinceLoad = true;
    assert.deepStrictEqual( V.headingActions( waiting ), { close: false, archive: false, confirm: false } );
} );

test( 'the Close save names the revision it compared with, not its timestamp', function () {
    // The same rule as Confirm's save, for the other whole-page save of a
    // nomination. doSaveClose works on the panel and is not exported, so
    // this reads its source. With a basetimestamp, MediaWiki would ignore an
    // edit by the same account between the read and the save.
    var src = require( 'fs' ).readFileSync(
            path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' ),
        start = src.indexOf( 'function doSaveClose(' ),
        end = src.indexOf( '\n    function ', start + 1 ),
        body = src.slice( start, end );
    assert.ok( start > 0 && end > start, 'doSaveClose not found' );
    assert.ok( /readWikitext\( entry\.nomPage, opts\.api \)/.test( body ), 'the page is not read again' );
    assert.ok( /baserevid: fresh\.revid/.test( body ), 'the save does not name the revision it read' );
    assert.strictEqual( body.indexOf( 'basetimestamp:' ), -1, 'the save sends a basetimestamp' );
    // What a refusal says has to reach the closer. JSON.stringify of an Error
    // is "{}", and that was the whole notice.
    assert.ok( /\|\| \( e && e\.message \) \|\|/.test( body ), 'the failure notice drops the message of an Error' );
} );

test( 'the Confirm panel saves only through the pinned path', function () {
    // A mechanical guard. A save sent from the panel itself would skip the
    // read that the tests above rely on, and none of them would notice; nor
    // would they notice the two texts passed the other way round, which
    // refuses every Confirm as a changed page.
    var src = require( 'fs' ).readFileSync(
            path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' ),
        start = src.indexOf( 'function renderConfirmer(' ),
        end = src.indexOf( '\n    function ', start + 1 ),
        body = src.slice( start, end );
    assert.ok( start > 0 && end > start, 'renderConfirmer not found' );
    [ 'postWithToken', 'saveWithRetry(', 'saveWikitext(' ].forEach( function ( call ) {
        assert.strictEqual( body.indexOf( call ), -1, 'the panel saves with ' + call + ' itself' );
    } );
    assert.ok( body.indexOf( 'saveConfirmedResult( entry, wt, newText, summary, api )' ) > 0,
        'the panel does not save through saveConfirmedResult, with the text it was drawn from first' );
} );

// A wiki that answers what a close asks: the voters, every one of them a
// long-standing account with no block and no lock, and the pages. It keeps
// every save, so a test can see that nothing but the nomination was written.
function closeWiki( pages ) {
    var wiki = { pages: pages, saves: [] };
    function later( v ) { return new Promise( function ( r ) { setTimeout( function () { r( v ); }, 2 ); } ); }
    wiki.get = function ( q ) {
        if ( q.list === 'users' ) {
            return later( { query: { users: q.ususers.split( '|' ).map( function ( name ) {
                return { name: name, registration: '2012-01-01T00:00:00Z', editcount: 40000 };
            } ) } } );
        }
        if ( q.meta === 'globaluserinfo' ) return later( { query: { globaluserinfo: { name: q.guiuser } } } );
        if ( !Object.prototype.hasOwnProperty.call( pages, q.titles ) ) {
            return later( { query: { pages: [ { title: q.titles, missing: true } ] } } );
        }
        return later( { query: { pages: [ { title: q.titles, revisions: [ { revid: 1293008323,
            timestamp: '2026-10-30T07:00:00Z', slots: { main: { content: pages[ q.titles ] } } } ] } ] } } );
    };
    wiki.postWithToken = function ( type, p ) {
        wiki.saves.push( p );
        pages[ p.title ] = p.text;
        return later( { edit: { result: 'Success' } } );
    };
    return wiki;
}

testAsync( 'REGRESSION: the Golden-Mantled delisting closes as FPCBot closes it, and nothing else is written', function () {
    // George Chernilevsky confirmed it on 30 October 2026 as 3 delist,
    // 6 keep, not delisted. Closed here, the archiver refused it outright.
    var NOM = 'Commons:Featured picture candidates/removal/File:Golden-Mantled Ground Squirrel, Mount Rainier, July 2006.jpg',
        pages = {};
    pages[ NOM ] = delistSample();
    var wiki = closeWiki( pages ),
        entry = { nomPage: NOM, isDelist: true, wikitext: pages[ NOM ],
            fileTitle: 'removal/File:Golden-Mantled Ground Squirrel, Mount Rainier, July 2006.jpg' };
    V.analyse( entry );
    assert.strictEqual( entry.verdict.result, 'not delisted' );
    lib.eligibility._reset( {} );
    Q._setNoms( [] );
    var notices = [], hadDocument = 'document' in global, notify = global.mw.notify;
    global.mw.notify = function ( msg ) { notices.push( msg ); };
    if ( !hadDocument ) global.document = { querySelector: function () { return null; } };
    function restore() {
        global.mw.notify = notify;
        if ( !hadDocument ) delete global.document;
    }
    return new Promise( function ( resolve, reject ) {
        A.doClose( { api: wiki, entry: entry, onDone: function ( err, msg ) {
            if ( err ) reject( err ); else resolve( msg );
        } } );
    } ).then( function ( msg ) {
        restore();
        assert.strictEqual( wiki.saves.length, 1, 'only the nomination is written: ' +
            wiki.saves.map( function ( s ) { return s.title; } ).join( ', ' ) );
        var save = wiki.saves[ 0 ], text = pages[ NOM ];
        assert.strictEqual( save.title, NOM );
        assert.strictEqual( save.baserevid, 1293008323 );
        assert.ok( /: not delisted \(3 delist\/6 keep\/0 neutral\)/.test( save.summary ), save.summary );
        assert.strictEqual( text.split( '\n' )[ 0 ],
            '===[[:File:Golden-Mantled Ground Squirrel, Mount Rainier, July 2006.jpg]] (delist), not delisted===' );
        assert.ok( /\(UTC\)\n\n\{\{FPC-delist-results-reviewed\|delist=3\|keep=6\|neutral=0\|delisted=no\|sig=~~~~\}\}\n$/
            .test( text ), text.slice( -200 ) );
        assert.strictEqual( text.indexOf( 'FPC-results-' ), -1 );
        assert.strictEqual( entry.alreadyClosed, true );
        assert.ok( /FPCBot parks it/.test( msg ), msg );
    }, function ( e ) {
        restore();
        throw e;
    } );
} );

testAsync( 'a delist-and-replace nomination is refused before anything is written', function () {
    var NOM = 'Commons:Featured picture candidates/removal/File:A.jpg', pages = {};
    pages[ NOM ] = '===[[:File:A.jpg]] (delist)===\n[[File:A.jpg|300px]]\n[[File:B.jpg|300px]]\n' +
        '*{{Delistandreplace}} sharper --[[User:Bob|Bob]] 09:00, 2 January 2026 (UTC)';
    var wiki = closeWiki( pages ),
        entry = { nomPage: NOM, isDelist: true, wikitext: pages[ NOM ] };
    V.analyse( entry );
    var notices = [], notify = global.mw.notify, done = false;
    global.mw.notify = function ( msg ) { notices.push( msg ); };
    A.doClose( { api: wiki, entry: entry, manualResult: 'delisted', onDone: function () { done = true; } } );
    global.mw.notify = notify;
    return settle().then( function () {
        assert.strictEqual( wiki.saves.length, 0 );
        assert.strictEqual( done, false );
        assert.ok( /delist-and-replace/.test( notices.join( ' ' ) ) && /Nothing was written/.test( notices.join( ' ' ) ),
            notices.join( ' | ' ) );
    } );
} );

/* ---------------- voting eligibility ---------------- */
group( 'Who may vote, judged at the time of the vote' );

var E = lib.eligibility;
var DAY = 86400000;
var T = function ( iso ) { return Date.parse( iso ); };
// A hundred edits, one a day from `first`, oldest first, as usercontribs
// lists them with ucdir=newer.
function hundredEdits( first ) {
    var out = [];
    for ( var i = 0; i < 100; i++ ) out.push( T( first ) + i * DAY );
    return out;
}

test( 'the hundred edits are counted outside user and talk pages', function () {
    var formatted = { '-2': 'Media', '-1': 'Special', '0': '', '1': 'Talk', '2': 'User', '3': 'User talk',
        '4': 'Commons', '5': 'Commons talk', '6': 'File', '14': 'Category', '100': 'Creator', '101': 'Creator talk' };
    assert.deepStrictEqual( E.qualifyingNamespaces( formatted ), [ 0, 4, 6, 14, 100 ] );
    // Without wgFormattedNamespaces, Commons' own list, with neither User nor any talk namespace.
    var fallback = E.qualifyingNamespaces( null );
    assert.ok( fallback.indexOf( 0 ) >= 0 && fallback.indexOf( 6 ) >= 0 );
    assert.ok( fallback.every( function ( n ) { return n !== 2 && n % 2 === 0; } ) );
} );

test( 'an account qualifies at its hundredth such edit or on its tenth day, whichever is later', function () {
    var reg = T( '2026-06-03T08:00:00Z' );
    assert.strictEqual( E.eligibleSince( reg, hundredEdits( '2026-06-03T09:00:00Z' ).slice( 0, 99 ) ), null );
    var slow = hundredEdits( '2026-06-03T09:00:00Z' );
    assert.strictEqual( E.eligibleSince( reg, slow ), slow[ 99 ] );
    // A hundred edits on the first day still wait for the tenth.
    var fast = [];
    for ( var i = 0; i < 100; i++ ) fast.push( reg + i * 60000 );
    assert.strictEqual( E.eligibleSince( reg, fast ), reg + 10 * DAY );
    // Accounts older than registration dates have none.
    assert.strictEqual( E.eligibleSince( null, slow ), slow[ 99 ] );
} );

test( 'a busy account a year old is taken as eligible without counting its edits', function () {
    var reg = T( '2025-01-01T00:00:00Z' );
    assert.strictEqual( E.isLongStanding( 1000, reg, reg + 365 * DAY ), true );
    assert.strictEqual( E.isLongStanding( 1000, reg, reg + 364 * DAY ), false );
    assert.strictEqual( E.isLongStanding( 999, reg, reg + 900 * DAY ), false );
    assert.strictEqual( E.isLongStanding( 1000, null, reg ), true );
    assert.strictEqual( E.isLongStanding( 999, null, reg ), false );
} );

test( 'REGRESSION: a vote cast before the account qualified is struck, though it qualifies now', function () {
    // An account cast 13 votes in August 2026 and reached a hundred edits
    // outside user and talk pages on 8 September. The old check read its
    // edit count on the day of the close, 221, and counted all of them.
    var facts = { registration: T( '2022-09-20T05:27:12Z' ), editcount: 221, qualifying: 100,
        eligibleSince: T( '2026-09-08T09:57:53Z' ) };
    var early = E.voteProblem( { signer: 'X', sigTime: T( '2026-08-20T10:00:00Z' ) }, facts );
    assert.ok( early && /not yet eligible when this vote was cast \(eligible from 2026-09-08 09:57 UTC\)/.test( early.reason ),
        early && early.reason );
    assert.strictEqual( early.decision, undefined, 'the rule decides this one, not the closer' );
    assert.strictEqual( E.voteProblem( { signer: 'X', sigTime: T( '2026-09-10T10:00:00Z' ) }, facts ), null );
    var never = E.voteProblem( { signer: 'Y', sigTime: T( '2026-09-10T10:00:00Z' ) },
        { registration: T( '2026-06-03T08:03:50Z' ), editcount: 38, qualifying: 32, eligibleSince: null } );
    assert.strictEqual( never.reason, 'needs 100 edits outside user and talk pages, has 32' );
} );

test( 'own nominations waive the age and edit rule, not a block for sock puppetry', function () {
    var young = { registration: T( '2026-10-01T08:37:38Z' ), editcount: 20, qualifying: 12, eligibleSince: null };
    assert.strictEqual( E.voteProblem( { signer: 'N', sigTime: T( '2026-10-10T02:00:00Z' ) }, young, { isNominator: true } ), null );
    var sock = { registration: young.registration, editcount: 158, eligibleSince: null,
        sock: { by: 'Yann', at: '2026-10-30T20:03:54Z', reason: 'Abusing multiple accounts' } };
    var p = E.voteProblem( { signer: 'N', sigTime: T( '2026-10-27T02:18:00Z' ) }, sock, { isNominator: true } );
    assert.strictEqual( p.decision, true );
    assert.strictEqual( p.reason, 'account blocked for abusing multiple accounts by Yann on 2026-10-30' );
} );

test( 'a sitewide block for sock puppetry is told from any other block', function () {
    var u = function ( reason, partial ) {
        return { blockid: 1, blockedby: 'Admin', blockedtimestamp: '2026-10-30T20:03:54Z', blockreason: reason, blockpartial: !!partial };
    };
    assert.ok( E.sockBlockOf( u( 'Abusing multiple accounts' ) ) );
    assert.ok( E.sockBlockOf( u( '[[COM:SOCK|Sockpuppetry]]: see the CU request' ) ) );
    assert.ok( E.sockBlockOf( u( 'Block evasion' ) ) );
    assert.ok( E.sockBlockOf( u( 'Long-term abuse' ) ) );
    assert.strictEqual( E.sockBlockOf( u( 'Vandalism' ) ), null );
    assert.strictEqual( E.sockBlockOf( u( 'Abusing multiple accounts', true ) ), null, 'a partial block' );
    assert.strictEqual( E.sockBlockOf( { name: 'Fine' } ), null );
    var locked = E.voteProblem( { signer: 'L', sigTime: T( '2026-08-26T00:36:00Z' ) },
        { registration: T( '2023-07-13T14:45:45Z' ), editcount: 76, eligibleSince: null, locked: true } );
    assert.deepStrictEqual( locked, { decision: true, reason: 'account globally locked' } );
} );

var MERGED_NOM = [
    '===[[:File:Mountain.jpg]]===',
    '*{{Info}} all by [[User:Nom|Nom]] --[[User:Nom|Nom]] ([[User talk:Nom|talk]]) 17:23, 31 October 2026 (UTC)',
    '*{{Support}} --[[User:Nom|Nom]] ([[User talk:Nom|talk]]) 17:23, 31 October 2026 (UTC)',
    '*{{s}} --[[User:Famberhorst|Famberhorst]] ([[User talk:Famberhorst|talk]]) 18:41, 2 November 2026 (UTC)' +
        '*{{s}} -- [[User:Paramanu Sarkar|Paramanu Sarkar]] ([[User talk:Paramanu Sarkar|talk]]) 06:22, 3 November 2026 (UTC)',
    '*{{s}} -- [[User:Paramanu Sarkar|Paramanu Sarkar]] ([[User talk:Paramanu Sarkar|talk]]) 06:22, 3 November 2026 (UTC)',
    '*{{s}} --[[User:LexKurochkin|LexKurochkin]] ([[User talk:LexKurochkin|talk]]) 14:01, 3 November 2026 (UTC)'
].join( '\n' );

test( 'REGRESSION: two votes on one line keep their own signers (Himmeltindan, 3 November 2026)', function () {
    // One edit pasted a support twice, once right after the "(UTC)" of the
    // support above it. Read as one line, that support became the second
    // voter's and was dropped as their repeat.
    var start = D.nominationStartDate( MERGED_NOM );
    var signers = V.extractVoteRecords( MERGED_NOM, start, false ).records
        .filter( function ( r ) { return r.kind === 'support'; } )
        .map( function ( r ) { return r.signer; } );
    assert.deepStrictEqual( signers, [ 'Nom', 'Famberhorst', 'Paramanu Sarkar', 'Paramanu Sarkar', 'LexKurochkin' ] );
    var t = V.tallyVotes( MERGED_NOM, start, false );
    assert.strictEqual( t.support, 4, 'Nom, Famberhorst, Paramanu Sarkar once, LexKurochkin' );
    assert.deepStrictEqual( t.repeatVoters, [ 'Paramanu Sarkar' ] );
} );

test( 'striking one vote of a two-vote line leaves the other one standing', function () {
    var line = MERGED_NOM.split( '\n' )[ 3 ];
    var recs = V.extractVoteRecords( line, null, false ).records;
    assert.strictEqual( recs.length, 2 );
    var second = V.strikeVoteAt( line, recs[ 1 ].tplStart, recs[ 1 ].segEnd, 'testing' );
    assert.strictEqual( second.indexOf( '*{{s}} --[[User:Famberhorst' ), 0, 'the first vote is untouched' );
    assert.ok( /\*<s>\{\{s\}\}<\/s> -- \[\[User:Paramanu Sarkar/.test( second ), second );
    var first = V.strikeVoteAt( line, recs[ 0 ].tplStart, recs[ 0 ].segEnd, 'testing' );
    assert.ok( /^\*<s>\{\{s\}\}<\/s> --\[\[User:Famberhorst.*\(UTC\) <small>Ineligible to vote: testing --~~~~<\/small>\*\{\{s\}\} -- \[\[User:Paramanu/.test( first ),
        'the note stays with the vote it is about: ' + first );
} );

test( 'REGRESSION: a vote under ":*" or cast mid-sentence is struck, not only left out', function () {
    // The old strike looked for a template right after the bullet, so these
    // were dropped from the count and left standing on the page.
    [ ':*{{Support}} --[[User:A|A]] 10:00, 1 January 2026 (UTC)',
      '*::Thanks, {{s}} now --[[User:A|A]] 10:00, 1 January 2026 (UTC)' ].forEach( function ( line ) {
        var r = V.extractVoteRecords( line, null, false ).records[ 0 ];
        var out = V.strikeVoteAt( line, r.tplStart, r.segEnd, 'testing' );
        assert.ok( /<s>\{\{(Support|s)\}\}<\/s>/.test( out ), out );
        assert.ok( / <small>Ineligible to vote: testing --~~~~<\/small>$/.test( out ), out );
    } );
    assert.strictEqual( V.strikeVoteAt( 'no template here', 3, null, 'x' ), 'no template here' );
} );

test( 'a vote below the result template does not count', function () {
    var wt = [
        '*{{Info}} --[[User:Nom|Nom]] 10:00, 1 October 2026 (UTC)',
        '<!-- {{FPC-results-reviewed|support=0}} is written by the closer -->',
        '*{{s}} --[[User:A|A]] 10:00, 2 October 2026 (UTC)',
        '{{FPC-results-unreviewed|support=1|oppose=0|neutral=0|featured=no|sig=--[[User:FPCBot|FPCBot]] 13:00, 6 October 2026 (UTC)}}',
        '*{{s}} --[[User:B|B]] 14:00, 6 October 2026 (UTC)'
    ].join( '\n' );
    assert.strictEqual( E.resultLineIndex( wt ), 3, 'the one in a comment is not the result' );
    var recs = V.extractVoteRecords( wt, new Date( '2026-10-01T10:00:00Z' ), false ).records;
    var facts = { A: { editcount: 5000, registration: null }, B: { editcount: 5000, registration: null } };
    var judged = E.judgeRecords( { wikitext: wt, uploader: 'Nom' }, recs, facts );
    assert.deepStrictEqual( judged.valid.map( function ( r ) { return r.signer; } ), [ 'A' ] );
    assert.strictEqual( judged.invalid.length, 1 );
    assert.strictEqual( judged.invalid[ 0 ].reason, 'vote added after the result was posted' );
} );

test( 'Confirm says why FPCBot\'s count differs, and when the result would change', function () {
    var twice = E.confirmCheck( { support: 12, oppose: 0, neutral: 0 }, { support: 11, oppose: 0, neutral: 0 },
        [], [ 'Юрий Д.К.' ], 'featured' );
    assert.strictEqual( twice.same, false );
    assert.strictEqual( twice.flips, false );
    assert.deepStrictEqual( twice.problems, [ { who: 'Юрий Д.К.', kind: '', reason: 'voted more than once; the last vote counts', decision: false } ] );
    var flip = E.confirmCheck( { support: 7, oppose: 1, neutral: 0 }, { support: 6, oppose: 1, neutral: 0 },
        [ { signer: 'S', kind: 'support', reason: 'account blocked for abusing multiple accounts', decision: true } ], [], 'featured' );
    assert.strictEqual( flip.flips, true );
    assert.strictEqual( flip.result, 'not featured' );
    assert.strictEqual( flip.problems[ 0 ].decision, true );
    assert.strictEqual( E.confirmCheck( { support: 9, oppose: 0, neutral: 1 }, { support: 9, oppose: 0, neutral: 1 },
        [], [], 'featured' ).same, true );
} );

test( 'the badge, both panels and the close sort the votes with one function', function () {
    // If one of them judged votes its own way again, the badge could call a
    // vote invalid that the close then counts, or the other way round.
    var src = require( 'fs' ).readFileSync( path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' );
    function body( name ) {
        var start = src.indexOf( 'function ' + name + '(' );
        return src.slice( start, src.indexOf( '\n    function ', start + 1 ) );
    }
    assert.ok( /checkAllVoters\(/.test( body( 'verifyAllVoters' ) ), 'verifyAllVoters' );
    assert.ok( /judgeRecords\(/.test( body( 'checkAllVoters' ) ), 'checkAllVoters' );
    assert.ok( /judgeRecords\(/.test( body( 'checkNominationVoters' ) ), 'checkNominationVoters' );
    assert.ok( /judgeRecords\(/.test( body( 'doClose' ) ), 'doClose' );
    // And all three find out first who cast the unsigned votes, or the badge
    // would strike a vote the close counts.
    [ 'verifyAllVoters', 'checkNominationVoters', 'doClose' ].forEach( function ( name ) {
        assert.ok( /attributeUnsigned\(/.test( body( name ) ), name + ' reads who cast the unsigned votes' );
    } );
    assert.ok( /checkNominationVoters\(/.test( body( 'renderConfirmer' ) ), 'renderConfirmer checks the voters' );
    assert.ok( /checkNominationVoters\(/.test( body( 'renderCloser' ) ), 'renderCloser checks the voters' );
    assert.ok( /usprop: 'editcount\|registration\|blockinfo'/.test( body( 'verifyEligibility' ) ), 'blocks are read with the users' );
    assert.strictEqual( src.indexOf( 'function strikeLine(' ), -1, 'the strike that missed ":*" votes is gone' );
} );

test( 'the voter and the closer read the voting rule the same way', function () {
    // fpc-voter.js decides whether to offer a vote and this file whether to
    // strike it. A vote the first allows and the second strikes is the case
    // both exist to prevent, so the two readings are compared case by case.
    var voter = require( path.join( __dirname, '..', 'src', 'fpc-voter.js' ) );
    var VE = voter.Eligibility, VC = voter.constants, AC = lib.constants;
    [ 'ELIGIBLE_DAYS', 'ELIGIBLE_EDITS', 'LONG_STANDING_EDITS', 'LONG_STANDING_DAYS' ].forEach( function ( k ) {
        assert.strictEqual( VC[ k ], AC[ k ], k );
    } );
    var formatted = { '0': '', '1': 'Talk', '2': 'User', '3': 'User talk', '4': 'Commons', '6': 'File' };
    assert.deepStrictEqual( VE.qualifyingNamespaces( formatted ), E.qualifyingNamespaces( formatted ) );
    assert.deepStrictEqual( VE.qualifyingNamespaces( null ), E.qualifyingNamespaces( null ) );
    var now = T( '2026-11-04T12:00:00Z' );
    var regs = [ null, T( '2026-10-30T00:00:00Z' ), T( '2026-06-01T00:00:00Z' ), T( '2024-01-01T00:00:00Z' ) ];
    var counts = [ 40, 150, 1000, 5000 ];
    var since = [ undefined, null, T( '2026-11-01T00:00:00Z' ), T( '2026-11-10T00:00:00Z' ) ];
    var edits = [ hundredEdits( '2026-07-01T00:00:00Z' ), hundredEdits( '2026-07-01T00:00:00Z' ).slice( 0, 60 ) ];
    regs.forEach( function ( reg ) {
        edits.forEach( function ( list ) {
            assert.strictEqual( VE.eligibleSince( reg, list ), E.eligibleSince( reg, list ) );
        } );
        counts.forEach( function ( n ) {
            assert.strictEqual( VE.isLongStanding( n, reg, now ), E.isLongStanding( n, reg, now ) );
            since.forEach( function ( es ) {
                if ( es === undefined && !E.isLongStanding( n, reg, now ) ) return; // the voter looks it up first
                var facts = { registration: reg, editcount: n, eligibleSince: es, qualifying: 0 };
                var offered = VE.decide( facts, now ).eligible;
                var counted = E.voteProblem( { signer: 'X', sigTime: now }, facts, { now: now } ) === null;
                assert.strictEqual( offered, counted, JSON.stringify( facts ) );
            } );
        } );
    } );
} );

// A wiki that answers the reads verifyEligibility makes, and counts them.
function eligibilityWiki( users, contribs, locked ) {
    var calls = { users: 0, usercontribs: [], globaluserinfo: [] };
    return {
        calls: calls,
        get: function ( q ) {
            return new Promise( function ( resolve ) {
                setTimeout( function () {
                    if ( q.list === 'users' ) {
                        calls.users++;
                        resolve( { query: { users: q.ususers.split( '|' ).map( function ( name ) {
                            return users[ name ] ? Object.assign( { name: name }, users[ name ] ) : { name: name, missing: true };
                        } ) } } );
                    } else if ( q.list === 'usercontribs' ) {
                        calls.usercontribs.push( q );
                        resolve( { query: { usercontribs: ( contribs[ q.ucuser ] || [] ).slice( 0, q.uclimit )
                            .map( function ( t ) { return { timestamp: new Date( t ).toISOString() }; } ) } } );
                    } else if ( q.meta === 'globaluserinfo' ) {
                        calls.globaluserinfo.push( q.guiuser );
                        resolve( { query: { globaluserinfo: ( locked || {} )[ q.guiuser ] ?
                            { name: q.guiuser, locked: true } : { name: q.guiuser } } } );
                    } else {
                        resolve( {} );
                    }
                }, 2 );
            } );
        }
    };
}

testAsync( 'an account\'s edits are read once, and kept as the moment it qualified', function () {
    E._reset( {} );
    var users = { Newer: { registration: '2026-06-03T08:00:00Z', editcount: 221 } };
    var wiki = eligibilityWiki( users, { Newer: hundredEdits( '2026-06-04T00:00:00Z' ) } );
    return E.verifyEligibility( [ 'Newer' ], wiki, { firstVote: { Newer: T( '2026-08-20T00:00:00Z' ) } } ).then( function ( facts ) {
        assert.strictEqual( wiki.calls.usercontribs.length, 1 );
        var q = wiki.calls.usercontribs[ 0 ];
        assert.strictEqual( q.ucdir, 'newer' );
        assert.strictEqual( q.uclimit, 100 );
        assert.ok( q.ucnamespace.split( '|' ).indexOf( '2' ) < 0 && q.ucnamespace.split( '|' ).indexOf( '3' ) < 0,
            'User and User talk are left out: ' + q.ucnamespace );
        assert.strictEqual( facts.Newer.eligibleSince, T( '2026-06-04T00:00:00Z' ) + 99 * DAY );
        var kept = E._whitelist().Newer;
        assert.strictEqual( kept.eligibleSince, new Date( facts.Newer.eligibleSince ).toISOString() );
        // The same page again: nothing is read twice.
        return E.verifyEligibility( [ 'Newer' ], wiki ).then( function () {
            assert.strictEqual( wiki.calls.users, 1 );
            assert.strictEqual( wiki.calls.usercontribs.length, 1 );
            // A later page load starts from the saved whitelist and reads no edits.
            E._reset( { Newer: kept } );
            return E.verifyEligibility( [ 'Newer' ], wiki );
        } ).then( function ( again ) {
            assert.strictEqual( wiki.calls.usercontribs.length, 1 );
            assert.strictEqual( again.Newer.eligibleSince, facts.Newer.eligibleSince );
        } );
    } );
} );

testAsync( 'a long-standing account is not looked up; an entry from before eligibleSince is', function () {
    E._reset( { Legacy: { eligible: true, editcount: 150, ageDays: 30, checkedAt: '2026-09-01' } } );
    var users = {
        Veteran: { registration: '2014-02-13T03:02:07Z', editcount: 60125 },
        Legacy: { registration: '2026-07-01T00:00:00Z', editcount: 160 }
    };
    var wiki = eligibilityWiki( users, { Legacy: hundredEdits( '2026-07-02T00:00:00Z' ) } );
    return E.verifyEligibility( [ 'Veteran', 'Legacy' ], wiki ).then( function ( facts ) {
        assert.deepStrictEqual( wiki.calls.usercontribs.map( function ( q ) { return q.ucuser; } ), [ 'Legacy' ] );
        assert.strictEqual( facts.Veteran.eligible, true );
        assert.strictEqual( facts.Veteran.eligibleSince, undefined );
        assert.strictEqual( typeof facts.Legacy.eligibleSince, 'number' );
    } );
} );

testAsync( 'locks are read only when one nomination is being closed', function () {
    E._reset( {} );
    var users = {
        Locked: { registration: '2023-07-13T14:45:45Z', editcount: 76 },
        Sock: { registration: '2026-10-01T08:37:38Z', editcount: 158, blockid: 523359, blockedby: 'Yann',
            blockedtimestamp: '2026-10-30T20:03:54Z', blockreason: 'Abusing multiple accounts', blockpartial: false }
    };
    var wiki = eligibilityWiki( users, {}, { Locked: true } );
    return E.verifyEligibility( [ 'Locked', 'Sock' ], wiki ).then( function ( facts ) {
        assert.strictEqual( wiki.calls.globaluserinfo.length, 0, 'the page-wide check reads no locks' );
        assert.strictEqual( facts.Sock.sock.by, 'Yann' );
        return E.verifyEligibility( [ 'Locked', 'Sock' ], wiki, { checkLocks: true } );
    } ).then( function ( facts ) {
        assert.deepStrictEqual( wiki.calls.globaluserinfo.sort(), [ 'Locked', 'Sock' ] );
        assert.strictEqual( facts.Locked.locked, true );
        assert.strictEqual( facts.Locked.eligible, false );
        assert.strictEqual( facts.Locked.reason, 'account globally locked' );
        return E.verifyEligibility( [ 'Locked' ], wiki, { checkLocks: true } );
    } ).then( function () {
        assert.strictEqual( wiki.calls.globaluserinfo.length, 2, 'a lock is read once' );
    } );
} );

/* ---------------- the voter counts as the close does ---------------- */
group( 'The voter\'s count is this file\'s count' );

var VOTER = require( path.join( __dirname, '..', 'src', 'fpc-voter.js' ) );

test( 'the voter counts every nomination of the corpus as the close does', function () {
    // 58 real nominations of August to November 2026: each one on which the
    // voter's old tally and the closer's count differed (a vote cast twice, a
    // vote in a reply, a vote after day 9, two votes on one line), and some
    // delistings, sets, alternatives and withdrawn ones. On all 840 of that
    // period the two now agree; on 45 they did not, and on 9 the rules of the
    // fifth day would have shown or hidden the vote buttons wrongly.
    var corpus = JSON.parse( require( 'fs' ).readFileSync( path.join( __dirname, 'fpc-tally-corpus.json' ), 'utf8' ) );
    var titles = Object.keys( corpus );
    assert.ok( titles.length >= 50, titles.length + ' nominations' );
    titles.forEach( function ( t ) {
        var wt = corpus[ t ], delist = /\/removal\//.test( t );
        var start = VOTER.Wikitext.votingStart( wt );
        var line = E.resultLineIndex( wt );
        var closer = V.countOnePerPerson( V.extractVoteRecords( wt, start, delist ).records.filter( function ( r ) {
            return r.kind !== 'comment' && !r.late && r.signer && ( line === null || r.lineIndex <= line );
        } ) );
        assert.deepStrictEqual( VOTER.Count.tally( wt, start, delist ), closer, t );
    } );
} );

test( 'the voter\'s copy of the vote reading is this file\'s, function by function', function () {
    // The corpus can only show the cases it holds. The code itself is
    // compared too, so a fix made in one file and not the other fails here.
    var fs = require( 'fs' );
    var mine = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-archiver.js' ), 'utf8' );
    var theirs = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    function body( src, head ) {
        var at = src.indexOf( head );
        assert.ok( at >= 0, head );
        var lineStart = src.lastIndexOf( '\n', at ) + 1;
        var indent = src.slice( lineStart, at );
        var end = head.indexOf( 'function ' ) === 0 ?
            src.indexOf( '\n' + indent + '}\n', at ) + indent.length + 3 :
            src.indexOf( ';\n', at ) + 1;
        return src.slice( at, end ).split( '\n' ).map( function ( l ) { return l.trim(); } ).join( '\n' );
    }
    [ 'isStruckAt', 'isVerbatimAt', 'classifyTemplate', 'signatureTail', 'extractSignerFromLine', 'canonUser',
      'unsignedTemplates', 'blankIgnored',
      'lineSignatureTime', 'voteSegments', 'readVoteSegment', 'extractVoteRecords', 'countOnePerPerson',
      'resultLineIndex', 'sockBlockOf', 'charFromCode', 'titleFromWikitext', 'alternativeImageLines',
      'firstSignedLineOf', 'estimateImageCount', 'hasDelistAndReplaceVote' ].forEach( function ( name ) {
        var head = 'function ' + name + '(';
        assert.strictEqual( body( theirs, head ), body( mine, head ), name + ' differs between the two files' );
    } );
    [ 'VOTE_NAME_RE', 'SIG_STAMP_SRC', 'SOCK_BLOCK_RE' ].forEach( function ( name ) {
        var head = 'var ' + name + ' = ';
        assert.strictEqual( body( theirs, head ), body( mine, head ), name + ' differs between the two files' );
    } );
} );

testAsync( 'the voter reads blocks once per name, fifty at a time', function () {
    var asked = [];
    var names = [];
    for ( var i = 0; i < 60; i++ ) names.push( 'Voter' + i );
    var api = { get: function ( q ) {
        asked.push( q.ususers.split( '|' ).length );
        assert.strictEqual( q.usprop, 'blockinfo' );
        return new Promise( function ( resolve ) {
            setTimeout( function () {
                resolve( { query: { users: q.ususers.split( '|' ).map( function ( n ) {
                    return n === 'Voter7' ? { name: n, blockid: 9, blockedby: 'Yann', blockedtimestamp: '2026-10-30T20:03:54Z',
                        blockreason: 'Abusing multiple accounts', blockpartial: false } : { name: n };
                } ) } } );
            }, 2 );
        } );
    } };
    // Two nominations hydrate at once and share most of their voters.
    return Promise.all( [
        VOTER.report.readVoterBlocks( api, names.slice( 0, 55 ) ),
        VOTER.report.readVoterBlocks( api, names.slice( 5, 60 ) )
    ] ).then( function () {
        assert.deepStrictEqual( asked, [ 50, 5, 5 ], 'each name is asked for once' );
        var blocks = VOTER.report._voterBlocks();
        assert.strictEqual( blocks.Voter7.by, 'Yann' );
        assert.strictEqual( blocks.Voter8, null );
        return VOTER.report.readVoterBlocks( api, [ 'Voter3', 'Voter59' ] );
    } ).then( function () {
        assert.strictEqual( asked.length, 3, 'nothing is asked for again' );
    } );
} );

/* ---------------- finishing what is ready, from any page ---------------- */
group( 'archiveReady (asked by commons-sweep)' );

var S = lib.sweep,
    LIST = 'Commons:Featured picture candidates/candidate list',
    FPCP = 'Commons:Featured picture candidates/',
    EN_MONTHS = [ 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
        'September', 'October', 'November', 'December' ];

// A signature `days` days ago, as MediaWiki writes it.
function stampAgo( days ) {
    var d = new Date( Date.now() - days * 86400000 );
    function p2( n ) { return ( n < 10 ? '0' : '' ) + n; }
    return p2( d.getUTCHours() ) + ':' + p2( d.getUTCMinutes() ) + ', ' + d.getUTCDate() + ' ' +
        EN_MONTHS[ d.getUTCMonth() ] + ' ' + d.getUTCFullYear() + ' (UTC)';
}

// A nomination opened `days` days ago, with its votes cast the next hour.
function sweepNom( file, o ) {
    o = o || {};
    var days = o.days === undefined ? 10 : o.days, i,
        lines = [ '===[[:' + file + ']]===', '[[' + file + '|500x320px|A bird]]', '' ];
    if ( o.gallery !== false ) {
        lines.push( "*'''Gallery:''' [[Commons:Featured pictures/Animals/Birds#Passeriformes]]" );
    }
    lines.push( '*{{Info}} A bird. Created by [[User:Nominator|Nominator]] -- [[User:Nominator|Nominator]] ' +
        stampAgo( days ) );
    for ( i = 0; i < ( o.support || 0 ); i++ ) {
        lines.push( '*{{Support}} --[[User:Voter' + i + '|Voter' + i + ']] ' + stampAgo( days - 0.05 ) );
    }
    for ( i = 0; i < ( o.oppose || 0 ); i++ ) {
        lines.push( '*{{Oppose}} --[[User:Critic' + i + '|Critic' + i + ']] ' + stampAgo( days - 0.06 ) );
    }
    if ( o.tail ) lines.push( '', o.tail );
    return lines.join( '\n' ) + '\n';
}

function botResult( s, featured, gallery ) {
    return '{{FPC-results-unreviewed|support=' + s + '|oppose=0|neutral=0|featured=' + featured +
        ( gallery === undefined ? '|gallery=Animals/Birds#Passeriformes' : gallery ) +
        '|sig=[[User:FPCBot|FPCBot]] 05:00, 1 January 2026 (UTC)}}';
}

function loaded( nomPage, wt ) {
    var e = S.candidateEntries( '{{' + nomPage + '}}' )[ 0 ];
    e.wikitext = wt;
    e.lastRevTime = new Date( Date.now() - 2 * 86400000 ).toISOString();
    V.analyse( e );
    e.status = 'loaded';
    return e;
}

test( 'the candidate list is read as FPCBot reads it', function () {
    var list = [
        '{{Commons:Featured picture candidates/File:Open.jpg}}',
        '<!-- {{Commons:Featured picture candidates/File:Commented out.jpg}} -->',
        '{{Commons:Featured_picture_candidates/File:Expired_bird.jpg}}',
        '{{ Commons:Featured picture candidates/Set/Three owls }}',
        '{{Commons:Featured picture candidates/removal/File:Old.jpg}}',
        '{{Commons:Featured picture candidates/File:Again.jpg/2}}',
        '{{Commons:Featured picture candidates/File:Section.jpg#Votes}}',
        '{{Commons:Featured picture candidates/What to do after voting is finished}}',
        '{{Commons:Featured picture candidates/File:Open.jpg}}'
    ].join( '\n' );
    var e = S.candidateEntries( list );
    assert.deepStrictEqual( e.map( function ( x ) { return x.nomPage.replace( FPCP, '' ); } ),
        [ 'File:Open.jpg', 'File:Expired bird.jpg', 'Set/Three owls', 'removal/File:Old.jpg', 'File:Again.jpg/2' ] );
    assert.strictEqual( e[ 2 ].isSet, true );
    assert.strictEqual( e[ 3 ].isDelist, true );
    assert.strictEqual( e[ 4 ].isRenomination, true );
    assert.strictEqual( e[ 4 ].fileTitle, 'File:Again.jpg' );
    assert.ok( e.every( function ( x ) { return x.head === null && x.status === 'unloaded'; } ) );
} );

test( 'each nomination gets the button its heading would offer, and only where nobody has to judge', function () {
    function act( wt, nomPage ) {
        return S.sweepAction( loaded( nomPage || FPCP + 'File:X.jpg', wt ) );
    }
    var open = act( sweepNom( 'File:X.jpg', { days: 2, support: 3 } ) );
    assert.strictEqual( open.action, null );
    assert.strictEqual( open.wait, true, 'a nomination still open is waited for' );
    assert.strictEqual( act( sweepNom( 'File:X.jpg', { support: 8 } ) ).action, 'close' );
    assert.strictEqual( act( sweepNom( 'File:X.jpg', { support: 2 } ) ).action, 'close', 'a failed one is closed too' );
    var noGallery = act( sweepNom( 'File:X.jpg', { support: 8, gallery: false } ) );
    assert.strictEqual( noGallery.action, null );
    assert.ok( !noGallery.wait && /gallery/.test( noGallery.why ), JSON.stringify( noGallery ) );
    assert.strictEqual( act( sweepNom( 'File:X.jpg', { support: 8, tail: botResult( 8, 'yes' ) } ) ).action, 'confirm' );
    var botNoGallery = act( sweepNom( 'File:X.jpg', { support: 8, gallery: false, tail: botResult( 8, 'yes', '' ) } ) );
    assert.strictEqual( botNoGallery.action, null );
    assert.ok( /gallery/.test( botNoGallery.why ), botNoGallery.why );
    var reviewed = '{{FPC-results-reviewed|support=8|oppose=0|neutral=0|featured=yes|' +
        'gallery=Animals/Birds#Passeriformes|sig=--[[User:Closer|Closer]] 05:00, 1 January 2026 (UTC)}}';
    assert.strictEqual( act( sweepNom( 'File:X.jpg', { support: 8, tail: reviewed } ) ).action, 'archive' );
    var twoFiles = sweepNom( 'File:X.jpg', { support: 8, tail: botResult( 8, 'yes' ) } )
        .replace( '[[File:X.jpg|500x320px|A bird]]', '[[File:X.jpg|500x320px|A bird]]\n[[File:Y.jpg|500x320px|Another]]' );
    var alt = act( twoFiles );
    assert.strictEqual( alt.action, null );
    assert.ok( /alternatives/.test( alt.why ), alt.why );
    var delisting = act( delistSample(),
        FPCP + 'removal/File:Golden-Mantled Ground Squirrel, Mount Rainier, July 2006.jpg' );
    assert.strictEqual( delisting.action, null );
    assert.ok( !delisting.wait && /delisting/.test( delisting.why ), JSON.stringify( delisting ) );
    var withdrawn = loaded( FPCP + 'File:X.jpg', sweepNom( 'File:X.jpg', { days: 3, support: 1,
        tail: '*{{Withdraw}} --[[User:Nominator|Nominator]] ' + stampAgo( 2.5 ) } ) );
    withdrawn.lastEditDate = new Date();
    assert.strictEqual( S.sweepAction( withdrawn ).wait, true, 'a withdrawal is left a day, as FPCBot leaves it' );
    withdrawn.lastEditDate = new Date( Date.now() - 2 * 86400000 );
    assert.strictEqual( S.sweepAction( withdrawn ).action, 'close' );
} );

test( 'archiveReady confirms with exactly the text the Confirm panel saves', function () {
    var text = pokrovska(),
        entry = loaded( POKROVSKA, text );
    assert.strictEqual( S.confirmedText( entry, text, { support: 2, oppose: 2, neutral: 0 }, 'not featured',
        'Places/Architecture/Religious buildings#Ukraine' ), confirmedPokrovska( text ) );
} );

// A candidate list of five, and what is on each page.
function sweepWiki() {
    var pages = {}, names = [ 'Open', 'Expired', 'Bot closed', 'Reviewed' ];
    pages[ LIST ] = names.map( function ( n ) {
        return '{{Commons:Featured picture candidates/File:' + n + '.jpg}}';
    } ).join( '\n' ) + '\n{{Commons:Featured picture candidates/removal/File:Golden-Mantled Ground Squirrel, Mount Rainier, July 2006.jpg}}\n';
    pages[ FPCP + 'File:Open.jpg' ] = sweepNom( 'File:Open.jpg', { days: 2, support: 3 } );
    pages[ FPCP + 'File:Expired.jpg' ] = sweepNom( 'File:Expired.jpg', { support: 8 } );
    pages[ FPCP + 'File:Bot closed.jpg' ] = sweepNom( 'File:Bot closed.jpg', { support: 8, tail: botResult( 8, 'yes' ) } );
    pages[ FPCP + 'File:Reviewed.jpg' ] = sweepNom( 'File:Reviewed.jpg', { support: 8,
        tail: '{{FPC-results-reviewed|support=8|oppose=0|neutral=0|featured=yes|gallery=Animals/Birds#Passeriformes' +
            '|sig=--[[User:Closer|Closer]] 05:00, 1 January 2026 (UTC)}}' } );
    pages[ FPCP + 'removal/File:Golden-Mantled Ground Squirrel, Mount Rainier, July 2006.jpg' ] = delistSample();
    return closeWiki( pages );
}

// Runs archiveReady with the parking replaced, as the tests of the close do.
function sweepRun( wiki, opts ) {
    var parked = [], events = [],
        previous = A._setCloseRunner( function ( entry, result, gallery, counts ) {
            parked.push( { nomPage: entry.nomPage, result: result, gallery: gallery, counts: counts } );
            return Promise.resolve( 'Post-close actions complete.' );
        } );
    // No document here on purpose: the daily run has none, and a stand-in
    // for it hid the crash of December 2026.
    assert.strictEqual( 'document' in global, false );
    lib.eligibility._reset( {} );
    S._whitelistState( true, false );
    Q._setNoms( [] );
    opts = opts || {};
    opts.onProgress = function ( ev ) { events.push( ev ); };
    function restore() {
        A._setCloseRunner( previous );
    }
    return S.archiveReady( wiki, opts ).then( function ( report ) {
        restore();
        return { report: report, parked: parked, events: events };
    }, function ( e ) {
        restore();
        throw e;
    } );
}

testAsync( 'a dry run says what it would do and writes nothing', function () {
    var wiki = sweepWiki();
    return sweepRun( wiki, { dryRun: true } ).then( function ( r ) {
        assert.strictEqual( wiki.saves.length, 0 );
        assert.strictEqual( r.parked.length, 0 );
        assert.deepStrictEqual( r.report.done.map( function ( d ) {
            return d.nomPage.replace( FPCP, '' ) + ' ' + d.action + ' ' + d.result;
        } ), [ 'File:Expired.jpg close featured', 'File:Bot closed.jpg confirm featured',
            'File:Reviewed.jpg archive featured' ] );
        assert.strictEqual( r.report.waiting, 1 );
        assert.strictEqual( r.report.left.length, 1 );
        assert.ok( /removal\//.test( r.report.left[ 0 ].nomPage ) );
        var plan = r.events.filter( function ( e ) { return e.kind === 'plan'; } )[ 0 ];
        assert.strictEqual( plan.count, 3 );
    } );
} );

testAsync( 'a run closes, confirms and archives, each as its own button would', function () {
    var wiki = sweepWiki();
    return sweepRun( wiki ).then( function ( r ) {
        assert.deepStrictEqual( wiki.saves.map( function ( s ) { return s.title.replace( FPCP, '' ); } ),
            [ 'File:Expired.jpg', 'File:Bot closed.jpg' ], 'only the two results are written here' );
        var closed = wiki.pages[ FPCP + 'File:Expired.jpg' ],
            confirmed = wiki.pages[ FPCP + 'File:Bot closed.jpg' ];
        assert.ok( /^===\[\[:File:Expired\.jpg\]\], featured===/.test( closed ), closed.slice( 0, 80 ) );
        assert.ok( /\{\{FPC-results-reviewed\|support=8\|oppose=0\|neutral=0\|featured=yes\|gallery=Animals\/Birds#Passeriformes\|sig=~~~~\}\}/
            .test( closed ), closed.slice( -200 ) );
        assert.ok( /^===\[\[:File:Bot closed\.jpg\]\], featured===/.test( confirmed ) );
        assert.ok( /\{\{FPC-results-reviewed\|support=8\|oppose=0\|neutral=0\|featured=yes\|gallery=Animals\/Birds#Passeriformes\|sig=--~~~~\}\}/
            .test( confirmed ), confirmed.slice( -200 ) );
        assert.strictEqual( confirmed.indexOf( 'FPC-results-unreviewed' ), -1 );
        assert.ok( /^Confirming FPCBot's auto-close as featured \(8s\/0o\/0n\)/.test( wiki.saves[ 1 ].summary ) );
        assert.strictEqual( wiki.saves[ 1 ].baserevid, 1293008323, 'the confirm is pinned to the revision it read' );
        assert.deepStrictEqual( r.parked.map( function ( p ) { return p.nomPage.replace( FPCP, '' ) + ' ' + p.result; } ),
            [ 'File:Expired.jpg featured', 'File:Bot closed.jpg featured', 'File:Reviewed.jpg featured' ] );
        assert.strictEqual( r.parked[ 1 ].gallery, 'Animals/Birds#Passeriformes' );
        assert.deepStrictEqual( r.parked[ 1 ].counts, { support: 8, oppose: 0, neutral: 0 } );
        assert.ok( r.report.done.every( function ( d ) { return !d.partial; } ), JSON.stringify( r.report.done ) );
        assert.strictEqual( r.report.failed.length, 0, JSON.stringify( r.report.failed ) );
        assert.strictEqual( r.events.filter( function ( e ) { return e.kind === 'end'; } ).length, 3 );
    } );
} );

// The candidate list plus a search that finds withdrawals off it, and
// which of them a Log/ page already holds.
function orphanWiki( pages, hits, logged, searchFails ) {
    var wiki = closeWiki( pages ), get = wiki.get;
    wiki.searches = 0;
    wiki.get = function ( q ) {
        if ( q.list === 'search' ) {
            wiki.searches++;
            if ( searchFails ) return Promise.reject( 'http' );
            return Promise.resolve( { query: { search: hits } } );
        }
        if ( q.prop === 'revisions' && /\|/.test( q.titles || '' ) ) {
            return Promise.resolve( { query: { pages: q.titles.split( '|' ).map( function ( t ) {
                return pages[ t ] === undefined ? { title: t, missing: true } : { title: t, revisions: [ {
                    timestamp: new Date( Date.now() - 2 * 86400000 ).toISOString(),
                    slots: { main: { content: pages[ t ] } } } ] };
            } ) } } );
        }
        if ( q.prop === 'transcludedin' ) {
            return Promise.resolve( { query: { pages: q.titles.split( '|' ).map( function ( t ) {
                return logged[ t ] ? { title: t, transcludedin: [ { ns: 4, title: logged[ t ] } ] } : { title: t };
            } ) } } );
        }
        return get( q );
    };
    return wiki;
}

testAsync( 'REGRESSION: a withdrawal taken off the list by its nominator is still closed', function () {
    // China State Grid (Ermell, 28 November 2026) and four more were
    // withdrawn and taken off the list the same minute, and never closed.
    var pages = {}, recent = new Date( Date.now() - 3 * 86400000 ).toISOString(),
        withdrawn = function ( f ) {
            return sweepNom( f, { days: 4, support: 1,
                tail: '*{{withdrawn}} --[[User:Nominator|Nominator]] ' + stampAgo( 3 ) } );
        };
    pages[ LIST ] = '{{Commons:Featured picture candidates/File:Open.jpg}}\n' +
        '{{Commons:Featured picture candidates/File:Listed.jpg}}';
    pages[ FPCP + 'File:Open.jpg' ] = sweepNom( 'File:Open.jpg', { days: 2, support: 3 } );
    // Withdrawn and still listed: closed once, from the list.
    pages[ FPCP + 'File:Listed.jpg' ] = withdrawn( 'File:Listed.jpg' );
    // FPXed off the list: FPCBot's rules, not a withdrawal.
    pages[ FPCP + 'File:Fpxed.jpg' ] = sweepNom( 'File:Fpxed.jpg', { days: 4,
        tail: '*{{FPX|too small}} --[[User:Critic|Critic]] ' + stampAgo( 3 ) } );
    pages[ FPCP + 'File:Gone.jpg' ] = withdrawn( 'File:Gone.jpg' );
    pages[ FPCP + 'File:Logged.jpg' ] = withdrawn( 'File:Logged.jpg' );
    // Nominated in 2013 and touched by a mass edit last week: 121 like it
    // on 17 December 2026.
    pages[ FPCP + 'File:Old.jpg' ] = sweepNom( 'File:Old.jpg', { days: 400, support: 1,
        tail: '*{{Withdraw}} --[[User:Nominator|Nominator]] ' + stampAgo( 399 ) } );
    // Closed by hand and never logged: not this function's to park.
    pages[ FPCP + 'File:Hand closed.jpg' ] = withdrawn( 'File:Hand closed.jpg' ) +
        '{{FPC-results-reviewed|support=1|oppose=0|neutral=0|featured=no|sig=--[[User:Closer|Closer]] 05:00, 1 January 2026 (UTC)}}\n';
    // Says withdraw only as a word.
    pages[ FPCP + 'File:Talked.jpg' ] = sweepNom( 'File:Talked.jpg', { days: 4, support: 1,
        tail: '*{{Comment}} Please do not withdraw it --[[User:Friend|Friend]] ' + stampAgo( 3 ) } );
    var wiki = orphanWiki( pages, [
        { title: FPCP + 'File:Gone.jpg', timestamp: recent },
        { title: FPCP + 'File:Logged.jpg', timestamp: recent },
        { title: FPCP + 'File:Old.jpg', timestamp: recent },
        { title: FPCP + 'File:Hand closed.jpg', timestamp: recent },
        { title: FPCP + 'File:Talked.jpg', timestamp: recent },
        { title: FPCP + 'File:Fpxed.jpg', timestamp: recent },
        { title: FPCP + 'File:Listed.jpg', timestamp: recent },
        { title: FPCP + 'File:Long ago.jpg', timestamp: '2025-01-01T00:00:00Z' },
        { title: FPCP + 'removal/File:Delisting.jpg', timestamp: recent },
        { title: FPCP + 'File:Open.jpg', timestamp: recent }
    ], ( function () {
        var l = {};
        l[ FPCP + 'File:Logged.jpg' ] = 'Commons:Featured picture candidates/Log/November 2026';
        return l;
    } )() );
    return sweepRun( wiki ).then( function ( r ) {
        assert.strictEqual( wiki.searches, 1 );
        assert.deepStrictEqual( r.report.done.map( function ( d ) {
            return d.nomPage.replace( FPCP, '' ) + ' ' + d.action + ' ' + d.result;
        } ), [ 'File:Listed.jpg close withdrawn', 'File:Gone.jpg close withdrawn' ] );
        assert.deepStrictEqual( wiki.saves.map( function ( s ) { return s.title.replace( FPCP, '' ); } ),
            [ 'File:Listed.jpg', 'File:Gone.jpg' ], 'nothing else is written, the logged one least of all' );
        assert.ok( /^===\[\[:File:Gone\.jpg\]\], not featured===/.test( pages[ FPCP + 'File:Gone.jpg' ] ),
            pages[ FPCP + 'File:Gone.jpg' ].slice( 0, 80 ) );
        assert.deepStrictEqual( r.parked.map( function ( p ) { return p.nomPage.replace( FPCP, '' ) + ' ' + p.result; } ),
            [ 'File:Listed.jpg withdrawn', 'File:Gone.jpg withdrawn' ] );
        var list = r.events.filter( function ( e ) { return e.kind === 'list'; } )[ 0 ];
        assert.strictEqual( list.total, 3 );
        assert.strictEqual( list.orphans, 1 );
        assert.strictEqual( r.report.waiting, 1, 'the open one is waited for' );
    } );
} );

testAsync( 'a search that fails leaves the run to the candidate list', function () {
    var failing = orphanWiki( sweepWiki().pages, [], {}, true );
    return sweepRun( failing, { dryRun: true } ).then( function ( r ) {
        assert.strictEqual( failing.searches, 1 );
        assert.strictEqual( r.report.done.length, 3 );
        assert.strictEqual( r.report.failed.length, 0 );
    } );
} );

testAsync( 'a count that is not FPCBot\'s is left for the Confirm panel, and nothing is written', function () {
    var pages = {};
    pages[ LIST ] = '{{Commons:Featured picture candidates/File:Miscounted.jpg}}';
    // FPCBot says nine; eight votes are there.
    pages[ FPCP + 'File:Miscounted.jpg' ] = sweepNom( 'File:Miscounted.jpg', { support: 8, tail: botResult( 9, 'yes' ) } );
    var wiki = closeWiki( pages );
    return sweepRun( wiki ).then( function ( r ) {
        assert.strictEqual( wiki.saves.length, 0 );
        assert.strictEqual( r.parked.length, 0 );
        assert.strictEqual( r.report.left.length, 1 );
        assert.ok( /FPCBot counted 9S/.test( r.report.left[ 0 ].why ), r.report.left[ 0 ].why );
    } );
} );

testAsync( 'a close that breaks after it is saved is the last one of the run', function () {
    // Closing on would leave every ready nomination closed and none parked.
    var pages = {}, wiki;
    pages[ LIST ] = '{{Commons:Featured picture candidates/File:One.jpg}}\n' +
        '{{Commons:Featured picture candidates/File:Two.jpg}}';
    pages[ FPCP + 'File:One.jpg' ] = sweepWiki().pages[ FPCP + 'File:Expired.jpg' ].replace( /Expired/g, 'One' );
    pages[ FPCP + 'File:Two.jpg' ] = sweepWiki().pages[ FPCP + 'File:Expired.jpg' ].replace( /Expired/g, 'Two' );
    wiki = closeWiki( pages );
    // Broken where the page is drawn, between the save and the parking.
    var run = sweepRun( wiki, {} );
    global.document = { querySelector: function () { throw new ReferenceError( 'a bug' ); } };
    return run.then( function ( r ) {
        delete global.document;
        assert.strictEqual( r.parked.length, 0 );
        assert.strictEqual( wiki.saves.length, 1, 'the second is not closed' );
        assert.strictEqual( r.report.failed.length, 1 );
        assert.ok( /a bug/.test( r.report.failed[ 0 ].why ) );
        assert.strictEqual( r.report.stopped, true );
    } );
} );

testAsync( 'a run asked to stop stops before the next nomination', function () {
    var wiki = sweepWiki(), asked = 0;
    return sweepRun( wiki, { shouldStop: function () { return ++asked > 1; } } ).then( function ( r ) {
        assert.strictEqual( r.report.stopped, true );
        assert.strictEqual( r.report.done.length, 1 );
        assert.deepStrictEqual( wiki.saves.map( function ( s ) { return s.title.replace( FPCP, '' ); } ), [ 'File:Expired.jpg' ] );
    } );
} );

testAsync( 'no voter is checked before the whitelist page is read', function () {
    // saveWhitelist writes the whole page from memory, so checking voters
    // with nothing read would save a handful of them over all of it.
    S._whitelistState( false, true );
    return S.ensureWhitelist( {} ).then( function () {
        throw new Error( 'went on with an unread whitelist' );
    }, function ( e ) {
        assert.ok( /could not be read/.test( e.message ), e.message );
    } );
} );

/* ---------------- read as FPCBot reads ---------------- */
group( 'Votes read as FPCBot reads them' );

test( 'a vote template in another language counts, as FPCBot counts it', function () {
    // PetarM's {{за}} on "Црква „Св. Богородица“ - Добромирово 4.jpg"
    // (December 2026) was not read at all.
    assert.strictEqual( kindOf( '*{{за}}' + SIG ), 'support' );
    assert.strictEqual( kindOf( '*{{Pro}}' + SIG ), 'support' );
    assert.strictEqual( kindOf( '*{{Против}}' + SIG ), 'oppose' );
    assert.strictEqual( kindOf( '*{{中立}}' + SIG ), 'neutral' );
    assert.strictEqual( kindOf( '*{{Weak_support}}' + SIG ), 'support' );
    assert.strictEqual( V.classifyTemplate( 'Delist', true ), 'support' );
    assert.strictEqual( V.classifyTemplate( 'Behalten', true ), 'oppose' );
    assert.strictEqual( V.classifyTemplate( 'Support', true ), '', 'on a delisting a support is no vote' );
} );

test( 'a template FPCBot does not count is not a vote', function () {
    // {{ws}} and {{wo}} are WikispeciesCompact and the Wolof description on
    // Commons; the others do not exist, or differ from FPCBot's names.
    [ 'ws', 'wo', 'Strong s', 'Strong o', 'Weak n', 'Weak neutral', 'Vote oppose', 'SUPPORT', 'OPPOSE' ]
        .forEach( function ( name ) {
            assert.strictEqual( kindOf( '*{{' + name + '}}' + SIG ), null, name );
        } );
} );

test( '{{r}}, {{c}}, {{i}} and {{q}} are not comments, and a vote after them counts', function () {
    assert.strictEqual( kindOf( '*{{r|Alice}} {{s}}' + SIG ), 'support' );
    assert.strictEqual( kindOf( '*{{c|Sunsets}} {{o}}' + SIG ), 'oppose' );
    assert.strictEqual( kindOf( '*{{q|Q42}} {{n}}' + SIG ), 'neutral' );
    // A vote quoted on a comment line still stays a comment.
    assert.strictEqual( kindOf( '*{{Comment}} I would have said {{s}}' + SIG ), 'comment' );
} );

test( 'a template that does not close on its line is not a vote', function () {
    assert.strictEqual( kindOf( '*{{s|' + SIG ), null );
    assert.strictEqual( kindOf( '*{{s}}' + SIG ), 'support' );
} );

test( 'votes in comments, collapse boxes, {{Strikethrough}}, long strikes and image notes do not count', function () {
    var wt = [
        '*{{s}} --[[User:A|A]] 09:00, 2 January 2026 (UTC)',
        '<!--*{{o}} --[[User:B|B]] 09:00, 2 January 2026 (UTC)-->',
        '{{Collapse top|Earlier votes}}',
        '*{{o}} --[[User:C|C]] 09:00, 2 January 2026 (UTC)',
        '{{Collapse bottom}}',
        '*{{Strikethrough|{{o}} --[[User:D|D]] 09:00, 2 January 2026 (UTC)}}',
        '<s>',
        '*{{o}} --[[User:E|E]] 09:00, 2 January 2026 (UTC)',
        '</s>',
        '{{ImageNote|id=1|x=1|y=1|w=1|h=1|dimx=10|dimy=10|style=2}}',
        '*{{o}} in a note --[[User:G|G]] 09:00, 2 January 2026 (UTC)',
        '{{ImageNoteEnd|id=1}}',
        '*<!-- moved here --> {{s}} --[[User:F|F]] 09:00, 2 January 2026 (UTC)'
    ];
    var recs = V.extractVoteRecords( wt.join( '\n' ), START ).records;
    assert.deepStrictEqual( recs.map( function ( r ) { return r.signer + ':' + r.kind; } ), [ 'A:support', 'F:support' ] );
    // The blanked text keeps every offset: the line is the one written, and a
    // strike lands on the template.
    var f = recs[ 1 ];
    assert.strictEqual( f.raw, wt[ 12 ] );
    assert.strictEqual( f.tplStart, wt[ 12 ].indexOf( '{{s}}' ) );
    assert.strictEqual( V.blankIgnored( wt.join( '\n' ) ).length, wt.join( '\n' ).length );
} );

test( 'an {{Unsigned}} note is the signature, with its date', function () {
    // Tuxyso's support on "Large skipper (Ochlodes sylvanus)", November 2026.
    var rec = V.extractVoteRecords( '*{{s}} {{Unsigned|1= Tuxyso|2= 13:23, 8 November 2026}}',
        new Date( '2026-11-01T00:00:00Z' ) ).records[ 0 ];
    assert.strictEqual( rec.signer, 'Tuxyso' );
    assert.strictEqual( rec.sigTime, T( '2026-11-08T13:23:00Z' ) );
    // The date first in Unsigned2, and a user link in the note.
    rec = V.extractVoteRecords( '*{{o}} {{Unsigned2|13:23, 8 November 2026|[[User:Alice|Alice]]}}', START ).records[ 0 ];
    assert.strictEqual( rec.signer, 'Alice' );
    assert.strictEqual( rec.sigTime, T( '2026-11-08T13:23:00Z' ) );
    // An IP's note, and a mention before the note.
    assert.strictEqual( V.extractVoteRecords( '*{{s}} {{UnsignedIP|192.0.2.1}}', START ).records[ 0 ].signer, '192.0.2.1' );
    assert.strictEqual( V.extractVoteRecords( '*{{s}} per [[User:Bob|Bob]] {{unsigned|Carol}}', START ).records[ 0 ].signer, 'Carol' );
    // Unsigned-unk names nobody.
    assert.strictEqual( V.extractVoteRecords( '*{{s}} {{Unsigned-unk|13:23, 8 November 2026}}', START ).records[ 0 ].signer, null );
} );

test( 'a colon left at the end of a signature\'s link is not part of the name', function () {
    // Lmbuga on "Museum Ulugh Beg Observatory, Samarkand (Uzbekistan).jpg",
    // 9 December 2026, read as "Lmbuga:", a user that cannot exist.
    var line = '* {{s}} --[[User:Lmbuga:|Lmbuga]]</span></small></sup></b> 06:30, 9 December 2026 (UTC)';
    assert.strictEqual( V.extractSignerFromLine( line ), 'Lmbuga' );
} );

test( 'a weak vote is told by FPCBot\'s names', function () {
    var t = V.tallyVotes( [
        '*{{Weak support}} --[[User:A|A]] 09:00, 2 January 2026 (UTC)',
        '*{{Weak oppose}} --[[User:B|B]] 09:00, 2 January 2026 (UTC)',
        '*{{Weak o}} --[[User:C|C]] 09:00, 2 January 2026 (UTC)',
        '*{{wo}} --[[User:D|D]] 09:00, 2 January 2026 (UTC)'
    ].join( '\n' ), START );
    assert.strictEqual( t.weakSupport, 1 );
    assert.strictEqual( t.weakOppose, 2 );
    assert.strictEqual( t.oppose, 2 );
} );

test( 'a person who voted under a name renamed since votes once', function () {
    assert.deepStrictEqual( V.countOnePerPerson( [
        { kind: 'support', signer: 'B81161625', account: 'Wi9' },
        { kind: 'oppose', signer: 'Wi9', account: null }
    ] ), { support: 0, oppose: 1, neutral: 0 } );
} );

// eligibilityWiki, with the rename log and page histories.
function renameWiki( users, contribs, renames, histories ) {
    var wiki = eligibilityWiki( users, contribs );
    var get = wiki.get;
    wiki.calls.logevents = [];
    wiki.calls.revisions = [];
    wiki.get = function ( q ) {
        if ( q.list === 'logevents' ) {
            wiki.calls.logevents.push( q.letitle );
            var name = q.letitle.replace( /^User:/, '' );
            return Promise.resolve( { query: { logevents: ( renames[ name ] || [] ).map( function ( e ) {
                return { timestamp: e[ 1 ], params: { olduser: name, newuser: e[ 0 ] } };
            } ) } } );
        }
        if ( q.prop === 'revisions' ) {
            wiki.calls.revisions.push( q.titles );
            var h = ( histories || {} )[ q.titles ];
            if ( !h ) return Promise.reject( new Error( 'no history' ) );
            return Promise.resolve( { query: { pages: [ { revisions: h.map( function ( v ) {
                return { user: v[ 0 ], timestamp: v[ 1 ], slots: { main: { content: v[ 2 ] } } };
            } ) } ] } } );
        }
        return get( q );
    };
    return wiki;
}

// The votes of Kansetsu Hashimoto's "Old Monkey with Cherry in Autumn" as
// FPCBot found them on 9 December 2026: nine supports, one of them signed
// B81161625, a name renamed Wi9 on 1 December 2026 at 17:55 UTC.
var KANSETSU = [
    '*{{Info}} created by Hashimoto Kansetsu – uploaded by DcoetzeeBot – nominated by [[User:向史公哲曰|向史公哲曰]] -- [[User:向史公哲曰|向史公哲曰]] ([[User talk:向史公哲曰|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 10:00, 30 November 2026 (UTC)',
    '*{{Support}} A featured picture on both the Japanese and English Wikipedias: a lively portrait of a macaque that blends Eastern freehand brushwork with Western realism.-- [[User:向史公哲曰|向史公哲曰]] ([[User talk:向史公哲曰|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 10:00, 30 November 2026 (UTC)',
    '*{{s}} - [[User:B81161625|B81161625]] ([[User talk:B81161625|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 21:51, 30 November 2026 (UTC)',
    '* {{s}} --[[User:Petro Stelte|Petro Stelte]] ([[User talk:Petro Stelte|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 15:05, 1 December 2026 (UTC)',
    '*{{s}} per nomination. – [[User:Aristeas|Aristeas]] <small>([[User talk:Aristeas|talk]])</small> 21:28, 2 December 2026 (UTC)',
    '* {{Support}} -- [[User:Tisha Mukherjee|Tisha Mukherjee]] ([[User talk:Tisha Mukherjee|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 06:43, 3 December 2026 (UTC)',
    '*{{Support}} -- [[User:Radomianin|Radomianin]] <small>([[User talk:Radomianin|talk]])</small> 19:30, 4 December 2026 (UTC)',
    '*{{s}} --[[User:MZaplotnik|<span style="color:#9370DB;"><strong>MZa</strong></span><span style="color:#8B008B;">plot</span><span style="color:#191970;"><strong>nik</strong></span>]]<sup><small>([[User talk:MZaplotnik|talk]])</small></sup> 17:45, 5 December 2026 (UTC)',
    '* {{Support}} [[User:Zquid|Zquid]] ([[User talk:Zquid|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 21:16, 7 December 2026 (UTC)',
    '*{{s}} -- [[User:Giles Laurent|Giles Laurent]] ([[User talk:Giles Laurent|<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) 10:18, 8 December 2026 (UTC)'
].join( '\n' );

// Wi9's qualifying edits: 81 before the vote, the hundredth on 2 December
// 2026 at 18:37 UTC.
function wi9Edits() {
    var out = [], i;
    for ( i = 0; i < 81; i++ ) out.push( T( '2026-11-08T00:00:00Z' ) + i * 3600000 );
    for ( i = 81; i < 99; i++ ) out.push( T( '2026-12-01T00:00:00Z' ) + ( i - 81 ) * 3600000 );
    out.push( T( '2026-12-02T18:37:00Z' ) );
    return out;
}

testAsync( 'a name renamed since is judged as the account it is now (B81161625, now Wi9)', function () {
    E._reset( {} );
    var start = new Date( '2026-11-30T10:00:00Z' );
    var records = V.extractVoteRecords( KANSETSU, start ).records.filter( function ( r ) { return r.kind !== 'comment'; } );
    assert.strictEqual( records.length, 9, 'FPCBot\'s nine supports are all read' );
    var wiki = renameWiki( { Wi9: { registration: '2026-11-07T21:47:07Z', editcount: 112 } },
        { Wi9: wi9Edits() }, { B81161625: [ [ 'Wi9', '2026-12-01T17:55:55Z' ] ] } );
    return E.verifyEligibility( [ 'B81161625' ], wiki, { firstVote: E.firstVoteTimes( records ) } ).then( function ( facts ) {
        var f = facts.B81161625;
        assert.strictEqual( f.missing, false );
        assert.strictEqual( f.account, 'Wi9' );
        assert.strictEqual( f.eligibleSince, T( '2026-12-02T18:37:00Z' ) );
        assert.deepStrictEqual( wiki.calls.usercontribs.map( function ( q ) { return q.ucuser; } ), [ 'Wi9' ] );
        assert.ok( E._whitelist().Wi9, 'kept under the account\'s name' );
        var judged = E.judgeRecords( { wikitext: KANSETSU, uploader: '向史公哲曰' }, records, facts );
        var bad = judged.invalid.filter( function ( x ) { return x.signer === 'B81161625'; } )[ 0 ];
        assert.strictEqual( bad.reason, 'not yet eligible when this vote was cast (eligible from ' +
            '2026-12-02 18:37 UTC); the account is now Wi9' );
        assert.strictEqual( bad.decision, false );
        // Asked once a page load.
        return E.verifyEligibility( [ 'B81161625' ], wiki );
    } ).then( function () {
        assert.strictEqual( wiki.calls.logevents.length, 1 );
    } );
} );

testAsync( 'the support of one\'s own nomination counts under a name renamed since', function () {
    // "Lighthouse with Bad Weather", nominated by B81161625 on 29 November
    // 2026: its support was struck as "user not found" when it was closed.
    E._reset( {} );
    var wt = [
        '*{{Info}} created by [[User:Jeroen Lucas|Jeroen Lucas]] – uploaded by [[User:Jeroen Lucas|Jeroen Lucas]] – nominated by [[User:B81161625|B81161625]] -- [[User:B81161625|B81161625]] 19:19, 29 November 2026 (UTC)',
        '*{{Support}} -- [[User:B81161625|B81161625]] 19:19, 29 November 2026 (UTC)'
    ].join( '\n' );
    var records = V.extractVoteRecords( wt, new Date( '2026-11-29T19:19:00Z' ) ).records.filter( function ( r ) {
        return r.kind !== 'comment';
    } );
    var wiki = renameWiki( { Wi9: { registration: '2026-11-07T21:47:07Z', editcount: 112 } },
        { Wi9: wi9Edits() }, { B81161625: [ [ 'Wi9', '2026-12-01T17:55:55Z' ] ] } );
    return E.verifyEligibility( [ 'B81161625' ], wiki, { firstVote: E.firstVoteTimes( records ) } ).then( function ( facts ) {
        var judged = E.judgeRecords( { wikitext: wt, uploader: 'B81161625' }, records, facts );
        assert.strictEqual( judged.invalid.length, 0 );
        assert.strictEqual( judged.valid.length, 1 );
        assert.strictEqual( judged.valid[ 0 ].account, 'Wi9' );
    } );
} );

testAsync( 'renames are followed in order, and a name taken again since is not its new owner\'s', function () {
    E._reset( {} );
    var users = {
        // Taken voted on 10 January 2026, was renamed Middle on 1 February and
        // Final on 15 February, and another account registered Taken in March.
        Taken: { registration: '2026-03-01T00:00:00Z', editcount: 5 },
        Final: { registration: '2015-01-01T00:00:00Z', editcount: 40000 }
    };
    var wiki = renameWiki( users, {}, {
        Taken: [ [ 'Middle', '2026-02-01T00:00:00Z' ] ],
        Middle: [ [ 'Final', '2026-02-15T00:00:00Z' ] ],
        Gone: []
    } );
    return E.verifyEligibility( [ 'Taken', 'Gone' ], wiki, { firstVote: {
        Taken: T( '2026-01-10T00:00:00Z' ), Gone: T( '2026-01-10T00:00:00Z' ) } } ).then( function ( facts ) {
        assert.strictEqual( facts.Taken.account, 'Final' );
        assert.strictEqual( facts.Taken.eligible, true, 'a long-standing account' );
        assert.strictEqual( facts.Gone.missing, true );
        assert.strictEqual( facts.Gone.reason, 'user not found' );
        assert.deepStrictEqual( wiki.calls.logevents.sort(), [ 'User:Gone', 'User:Middle', 'User:Taken' ] );
    } );
} );

testAsync( 'of two renames of one name, the one after the vote says whose it was', function () {
    E._reset( {} );
    var wiki = renameWiki( { Second: { registration: '2020-01-01T00:00:00Z', editcount: 30000 } }, {}, {
        // The name was renamed away in 2024, taken again, and renamed away in
        // 2026 by its second owner, who voted with it in 2025.
        Name: [ [ 'First', '2024-05-01T00:00:00Z' ], [ 'Second', '2026-04-01T00:00:00Z' ] ]
    } );
    return E.verifyEligibility( [ 'Name' ], wiki, { firstVote: { Name: T( '2025-06-01T00:00:00Z' ) } } )
        .then( function ( facts ) {
            assert.strictEqual( facts.Name.account, 'Second' );
        } );
} );

// Tuman Oko complex, Samarkand (November 2026): IssamBarhoumi's {{S}} and
// the reply signed under it came in one edit.
var TUMAN = 'Commons:Featured picture candidates/File:Tuman Oko complex, Samarkand (комплекс Туман Око, Самарканд, 2025).jpg';
var TUMAN_LINES = [
    '*{{Info}} Carvings and ornaments, Tuman Oko complex, Samarkand, 🇺🇿. My shot. -- [[User:PetarM|Mile]] 07:36, 11 November 2026 (UTC)',
    '*{{Support}} -- [[User:PetarM|Mile]] 07:36, 11 November 2026 (UTC)',
    '*{{S}} I like the tiles style and forms not commons as tiles in the west ...',
    '*:Have you a photo of the frame surrounded by arabic calligraphy I want to see the style too If possbile. --[[User:IssamBarhoumi|IssamBarhoumi]] 08:33, 11 November 2026 (UTC)',
    '*{{s}} Original composition, works for me --[[User:Benjism89|Benji]] 10:08, 11 November 2026 (UTC)'
];
function tumanHistory( lines ) {
    var h = {};
    h[ TUMAN ] = [
        [ 'PetarM', '2026-11-11T07:36:12Z', lines.slice( 0, 2 ).join( '\n' ) ],
        [ 'IssamBarhoumi', '2026-11-11T08:33:06Z', lines.slice( 0, 4 ).join( '\n' ) ],
        [ 'Benjism89', '2026-11-11T10:08:40Z', lines.join( '\n' ) ]
    ];
    return h;
}

testAsync( 'an unsigned vote is the vote of whoever added it to the page', function () {
    var wt = TUMAN_LINES.join( '\n' );
    var entry = { nomPage: TUMAN, wikitext: wt, startDate: new Date( '2026-11-11T07:36:00Z' ) };
    var records = V.extractVoteRecords( wt, entry.startDate ).records;
    var vote = records.filter( function ( r ) { return r.lineIndex === 2; } )[ 0 ];
    assert.strictEqual( vote.signer, null );
    var wiki = renameWiki( {}, {}, {}, tumanHistory( TUMAN_LINES ) );
    return E.attributeUnsigned( entry, records, wiki ).then( function () {
        assert.strictEqual( vote.signer, 'IssamBarhoumi' );
        assert.strictEqual( vote.sigTime, T( '2026-11-11T08:33:06Z' ) );
        assert.strictEqual( vote.byHistory, true );
        assert.strictEqual( vote.late, false );
        assert.strictEqual( wiki.calls.revisions.length, 1 );
        // Who it is shows in a reason, when the vote does not count.
        var p = E.voteProblem( vote, { registration: T( '2026-11-05T00:00:00Z' ), editcount: 3, eligibleSince: null,
            qualifying: 3 }, {} );
        assert.strictEqual( p.reason, 'needs 100 edits outside user and talk pages, has 3; unsigned, added by IssamBarhoumi' );
    } );
} );

testAsync( 'an unsigned vote stays unsigned when the history cannot say whose it is', function () {
    var lines = TUMAN_LINES.slice();
    // 1. The same line twice on the page: the history is not even read.
    var twice = lines.concat( [ lines[ 2 ] ] ).join( '\n' );
    var e1 = { nomPage: TUMAN, wikitext: twice, startDate: new Date( '2026-11-11T07:36:00Z' ) };
    var r1 = V.extractVoteRecords( twice, e1.startDate ).records;
    var w1 = renameWiki( {}, {}, {}, tumanHistory( lines ) );
    // 2. Taken out and put back: either edit could be the vote's.
    var h2 = tumanHistory( lines );
    h2[ TUMAN ].push( [ 'Vandal', '2026-11-11T11:00:00Z', lines.slice( 0, 2 ).join( '\n' ) ] );
    h2[ TUMAN ].push( [ 'Reverter', '2026-11-11T11:05:00Z', lines.join( '\n' ) ] );
    var e2 = { nomPage: TUMAN, wikitext: lines.join( '\n' ), startDate: e1.startDate };
    var r2 = V.extractVoteRecords( e2.wikitext, e2.startDate ).records;
    var w2 = renameWiki( {}, {}, {}, h2 );
    // 3. No history to read.
    var r3 = V.extractVoteRecords( e2.wikitext, e2.startDate ).records;
    var w3 = renameWiki( {}, {}, {}, {} );
    function unsigned( recs ) {
        return recs.filter( function ( r ) { return r.kind !== 'comment' && !r.signer; } ).length;
    }
    return Promise.all( [
        E.attributeUnsigned( e1, r1, w1 ),
        E.attributeUnsigned( e2, r2, w2 ),
        E.attributeUnsigned( e2, r3, w3 )
    ] ).then( function () {
        assert.strictEqual( w1.calls.revisions.length, 0 );
        assert.strictEqual( unsigned( r1 ), 2 );
        assert.strictEqual( unsigned( r2 ), 1 );
        assert.strictEqual( unsigned( r3 ), 1 );
    } );
} );

testAsync( 'an unsigned vote added after day 9 is late', function () {
    var lines = TUMAN_LINES.slice();
    var h = tumanHistory( lines );
    h[ TUMAN ][ 1 ][ 1 ] = '2026-11-21T08:33:06Z';
    var entry = { nomPage: TUMAN, wikitext: lines.join( '\n' ), startDate: new Date( '2026-11-11T07:36:00Z' ) };
    var records = V.extractVoteRecords( entry.wikitext, entry.startDate ).records;
    return E.attributeUnsigned( entry, records, renameWiki( {}, {}, {}, h ) ).then( function () {
        var vote = records.filter( function ( r ) { return r.lineIndex === 2; } )[ 0 ];
        assert.strictEqual( vote.signer, 'IssamBarhoumi' );
        assert.strictEqual( vote.late, true );
    } );
} );

/* ---------------- summary ---------------- */
// A test whose promise never settles leaves Node nothing to wait for, and it
// exits with code 0 and no summary, which CI reads as a pass. Name the test
// that never finished and fail instead.
var runningTest = null;
process.on( 'exit', function () {
    if ( runningTest !== null ) {
        console.log( '  ✗ ' + runningTest + '\n      never finished' );
        console.log( '\n❌ the run stopped before every test had finished' );
        process.exitCode = 1;
    }
} );
asyncTests.reduce( function ( chain, t ) {
    return chain.then( function () {
        runningTest = t.name;
        return Promise.resolve().then( t.fn ).then( function () {
            pass++; console.log( '  ✓ ' + t.name );
        }, function ( e ) {
            fail++; console.log( '  ✗ ' + t.name + '\n      ' + ( e && e.message ) );
        } );
    } );
}, Promise.resolve() ).then( function () {
    runningTest = null;
    console.log( '\n' + ( fail === 0
        ? '✅ ALL PASS, ' + pass + ' passed, 0 failed'
        : '❌ ' + fail + ' FAILED (' + pass + ' passed)' ) );
    process.exit( fail === 0 ? 0 : 1 );
} );
