/*
 * Unit tests for fpc-voter.js pure modules (Wikitext, Metrics, Util).
 * Run: node fpc-voter.test.js
 * Fixtures:
 *   fpc-voter-fixtures.json, 5 real nomination wikitexts
 *   fpc-voter-imageinfo-sample.json, live imageinfo for 3 real files
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'fpc-voter.js' ) );
var W = lib.Wikitext, M = lib.Metrics, U = lib.Util;

var FIX = JSON.parse( fs.readFileSync( path.join( __dirname, 'fpc-voter-fixtures.json' ), 'utf8' ) );
var IMG = JSON.parse( fs.readFileSync( path.join( __dirname, 'fpc-voter-imageinfo-sample.json' ), 'utf8' ) );

var HOCHIMINH = FIX[ 'Commons:Featured picture candidates/File: Ho Chi Minh - 1946 Portrait.jpg' ];
var SET = FIX[ 'Commons:Featured picture candidates/Set/Callionima calliomenae mounted specimen' ];
var REMOVAL = FIX[ 'Commons:Featured picture candidates/removal/File: Earth, Moon and Lunar Module, AS11-44-6643.jpg' ];
var NOMPAGE_HCM = 'Commons:Featured picture candidates/File: Ho Chi Minh - 1946 Portrait.jpg';
var NOMPAGE_SET = 'Commons:Featured picture candidates/Set/Callionima calliomenae mounted specimen';
var NOMPAGE_REM = 'Commons:Featured picture candidates/removal/File: Earth, Moon and Lunar Module, AS11-44-6643.jpg';

function imageinfoOf( title ) {
    var r = IMG.query.pages.filter( function ( p ) { return p.title === title; } )[ 0 ];
    return r && r.imageinfo && r.imageinfo[ 0 ];
}

var pass = 0, fail = 0;
function test( name, fn ) {
    try { fn(); pass++; console.log( '  ✓ ' + name ); }
    catch ( e ) { fail++; console.log( '  ✗ ' + name + '\n      ' + ( e && e.message ) ); }
}
function group( n ) { console.log( '\n' + n ); }

/* ---------------- Util ---------------- */
group( 'Util' );
test( 'userEquals: first-letter case-insensitive, rest case-sensitive', function () {
    assert.strictEqual( U.userEquals( 'wilfredor', 'Wilfredor' ), true );
    assert.strictEqual( U.userEquals( 'Joe_Bloggs', 'Joe Bloggs' ), true );
    assert.strictEqual( U.userEquals( 'JoeBloggs', 'Joebloggs' ), false ); // distinct accounts
} );
test( 'rational parses EXIF a/b and numbers', function () {
    assert.strictEqual( U.rational( '25/1' ), 25 );
    assert.strictEqual( U.rational( '1050/10' ), 105 );
    assert.strictEqual( U.rational( 100 ), 100 );
    assert.strictEqual( U.rational( '1/0' ), null );
} );
test( 'htmlToText strips tags + decodes entities', function () {
    assert.strictEqual( U.htmlToText( '<div class="fn">Payne, David &amp; Co</div>' ), 'Payne, David & Co' );
} );

/* ---------------- date anchor ---------------- */
group( 'Date anchor (FPVotingPeriodFlag)' );
test( 'votingEndDate reads the flag epoch (Ho Chi Minh = 1735992270)', function () {
    var d = W.votingEndDate( HOCHIMINH );
    assert.strictEqual( d.getTime(), 1735992270 * 1000 );
} );
test( 'startDate = flag end - 9 days', function () {
    var end = W.votingEndDate( HOCHIMINH ).getTime();
    assert.strictEqual( W.startDate( HOCHIMINH ).getTime(), end - 9 * 86400000 );
} );
test( 'flag anchor ignores earlier pre-nomination chatter', function () {
    var wt = '{{FPVotingPeriodFlag|1735992270}}\n*{{Info}} pre-nom note 10:00, 1 December 2024 (UTC)\n*{{Support}} 12:04, 26 December 2024 (UTC)';
    // oldest-signature would give Dec 1; flag-based start is the real nomination day
    assert.strictEqual( W.startDate( wt ).getTime(), 1735992270 * 1000 - 9 * 86400000 );
    assert.ok( W.startDate( wt ).getTime() > W.nominationStartDate( wt ).getTime() );
} );
test( 'nominationStartDate fallback tolerates a stray duplicated year', function () {
    var wt = '*{{Support}} --[[User:X|X]] 04:47, 11 January 2025 2025 (UTC)';
    assert.ok( W.nominationStartDate( wt ) instanceof Date );
} );

/* ---------------- nominator ---------------- */
group( 'detectNominator' );
test( 'Ho Chi Minh nominator = Wcamp9', function () {
    assert.strictEqual( U.norm( W.detectNominator( HOCHIMINH ) ), 'wcamp9' );
} );
test( 'created-by then nominated-by picks the nominator', function () {
    var wt = '*{{Info}} created by [[User:Creator]] - nominated by --[[User:RealNom|RealNom]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.detectNominator( wt ), 'RealNom' );
} );

/* ---------------- images / alts ---------------- */
group( 'detectImages / isAltNomination' );
test( 'Set gallery: 4 files extracted from <gallery>', function () {
    var imgs = W.detectImages( SET );
    assert.strictEqual( imgs.length, 4, 'got ' + imgs.length );
    assert.ok( imgs.every( function ( f ) { return /^File:/.test( f ); } ) );
} );
test( 'Set is NOT an alt nomination', function () {
    assert.strictEqual( W.isAltNomination( SET, NOMPAGE_SET ), false );
} );
test( 'removal: 2 lead images but NOT an alt nomination', function () {
    assert.strictEqual( W.detectImages( REMOVAL ).length, 2 );
    assert.strictEqual( W.isAltNomination( REMOVAL, NOMPAGE_REM ), false );
} );
test( 'single-image nom: comparison link in a comment is NOT counted as an alt', function () {
    var wt = '{{FPVotingPeriodFlag|1751403739}}\n[[File:Main.jpg|400px|main]]\n*{{Support}} per nom --[[User:A|A]] 12:00, 1 May 2025 (UTC)\n*{{Comment}} [[File:Better crop.jpg|200px|much better]] --[[User:B|B]] 13:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.detectImages( wt ).length, 1 );
    assert.strictEqual( W.isAltNomination( wt, 'Commons:Featured picture candidates/File:Main.jpg' ), false );
} );
test( 'declared Alternative + 2 lead images => alt nomination', function () {
    var wt = '[[File:A.jpg|400px]]\n====Alternative====\n[[File:B.jpg|400px]]\n*{{Support}} --[[User:A|A]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.isAltNomination( wt, 'Commons:Featured picture candidates/File:A.jpg' ), true );
} );

/* ---------------- vote attribution (the critical fixes) ---------------- */
group( 'findUserVotes, attribution' );
test( 'CRITICAL: :*-reply does not steal the vote above it', function () {
    // line 20 {{Oppose}} by Wolverine X-eye, line 21 :* reply by Yann
    var wolv = W.findUserVotes( HOCHIMINH, 'Wolverine X-eye' );
    assert.strictEqual( wolv.length, 1, 'Wolverine should keep his Oppose' );
    assert.strictEqual( wolv[ 0 ].label, 'Oppose' );
    var yann = W.findUserVotes( HOCHIMINH, 'Yann' );
    assert.ok( !yann.some( function ( v ) { return v.label === 'Oppose'; } ), 'Yann must NOT be credited the Oppose' );
} );
test( 'Yann is correctly credited his own {{s}} Support (line 16)', function () {
    var yann = W.findUserVotes( HOCHIMINH, 'Yann' );
    assert.ok( yann.some( function ( v ) { return v.label === 'Support'; } ) );
} );
test( "'per [[User:Bob]]' mention is NOT attributed to Bob when sig is a template", function () {
    var wt = '*{{Support}} per [[User:Yann]] --{{u|Alice}} 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.findUserVotes( wt, 'Yann' ).length, 0 );
    assert.strictEqual( W.findUserVotes( wt, 'Alice' ).length, 1 );
} );
test( 'nested template does not corrupt the alt parameter', function () {
    var wt = '*{{Support|per {{u|X}}}} --[[User:Alice|Alice]] 12:00, 1 May 2025 (UTC)';
    var v = W.findUserVotes( wt, 'Alice' );
    assert.strictEqual( v.length, 1 );
    assert.strictEqual( v[ 0 ].alt, '', 'no positional alt; nested name= excluded. got ' + JSON.stringify( v[ 0 ].alt ) );
} );
test( 'explicit alt param parsed: {{Support|alt 2}}', function () {
    var wt = '*{{Support|alt 2}} --[[User:Alice|Alice]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.findUserVotes( wt, 'Alice' )[ 0 ].alt, 'alt 2' );
} );
test( 'struck vote flagged as struck', function () {
    var wt = '*<s>{{Support}}</s> changed my mind --[[User:Alice|Alice]] 12:00, 1 May 2025 (UTC)';
    var v = W.findUserVotes( wt, 'Alice' );
    assert.strictEqual( v.length, 1 );
    assert.strictEqual( v[ 0 ].struck, true );
} );
test( 'CRITICAL: live {{Support}} after a struck {{Oppose}} on ONE line is seen', function () {
    var wt = '* <s>{{Oppose}}</s> {{Support}} per nom. --[[User:Alice|Alice]] 12:00, 1 May 2025 (UTC)';
    var live = W.findUserVotes( wt, 'Alice' ).filter( function ( x ) { return !x.struck; } );
    assert.strictEqual( live.length, 1, 'changed-mind live vote must be visible (else user can double-vote)' );
    assert.strictEqual( live[ 0 ].label, 'Support' );
} );
test( 'styled <s style=...> strike is recognised', function () {
    var wt = '* <s style="color:#888">{{Support}}</s> oops --[[User:Alice|Alice]] 12:00, 1 May 2025 (UTC)';
    var v = W.findUserVotes( wt, 'Alice' );
    assert.strictEqual( v.length, 1 );
    assert.strictEqual( v[ 0 ].struck, true );
} );
test( 'vote after a leading {{Comment}} on the same line is seen', function () {
    var wt = '* {{Comment}} looks good. {{Support}} --[[User:Alice|Alice]] 12:00, 1 May 2025 (UTC)';
    assert.ok( W.findUserVotes( wt, 'Alice' ).some( function ( x ) { return x.label === 'Support' && !x.struck; } ) );
} );
test( 'CRITICAL: a later same-line signer cannot steal the vote', function () {
    var wt = '*{{Support}} Beautiful. --[[User:J|J]] 10:00, 1 June 2026 (UTC) Indeed. --[[User:K|K]] 12:00, 2 June 2026 (UTC)';
    assert.strictEqual( W.findUserVotes( wt, 'J' ).length, 1, 'J keeps the vote' );
    assert.strictEqual( W.findUserVotes( wt, 'K' ).length, 0, 'K must NOT steal it' );
} );

/* ---------------- tally + voting-period anchor (post-review fixes) ---------------- */
group( 'tallyVotes / nominationStartDate' );
test( 'same-line "<s>{{Oppose}}</s> {{Support}}" tallies as 1 support', function () {
    var c = W.tallyVotes( '* <s>{{Oppose}}</s> {{Support}} --[[User:A|A]] 12:00, 1 May 2025 (UTC)' );
    assert.strictEqual( c.support, 1 );
    assert.strictEqual( c.oppose, 0 );
} );
test( 'ten same-line changed-mind supports tally correctly (not a false "hopeless")', function () {
    var wt = '';
    for ( var i = 0; i < 10; i++ ) {
        wt += '* <s>{{Oppose}}</s> {{Support}} --[[User:U' + i + '|U' + i + ']] 12:00, 1 May 2025 (UTC)\n';
    }
    assert.strictEqual( W.tallyVotes( wt ).support, 10, 'each same-line live Support must count' );
    // 10 supports, 0 opposes, day >= 5, single image => clear-winner (NOT hopeless).
    assert.strictEqual( W.checkFifthDayRule( wt, 6, { images: [ 'File:Pic.jpg' ] } ), 'clear-winner' );
} );
test( 'nominationStartDate anchors on the {{Info}} sig, ignoring a later older timestamp', function () {
    // Real structure: {{Info}} nomination line first, then a comment quoting an older date.
    var wt = '*{{Info}} nominated by --[[User:Nom|Nom]] 09:00, 1 May 2025 (UTC)\n' +
        '*{{Comment}} I flagged this on the talk page back on 08:00, 2 January 2020 (UTC) --[[User:X|X]] 10:00, 2 May 2025 (UTC)';
    var d = W.nominationStartDate( wt );
    assert.strictEqual( d.getUTCFullYear(), 2025, 'must use the 2025 nomination sig, not the 2020 quote' );
    assert.strictEqual( d.getUTCMonth(), 4 ); // May
} );
test( 'voteTimeline skips struck votes and extracts signed vote times', function () {
    var wt = '*{{Support}} --[[User:A|A]] 10:00, 1 May 2025 (UTC)\n' +
        '*<s>{{Oppose}}</s> withdrawn --[[User:B|B]] 12:00, 1 May 2025 (UTC)\n' +
        '*{{Neutral}} unsure --[[User:C|C]] 13:30, 1 May 2025 (UTC)';
    var tl = W.voteTimeline( wt );
    assert.strictEqual( tl.length, 2 );
    assert.deepStrictEqual( tl.map( function ( v ) { return v.kind; } ), [ 'Support', 'Neutral' ] );
    assert.strictEqual( tl[ 0 ].t, Date.UTC( 2025, 4, 1, 10, 0 ) );
    assert.strictEqual( tl[ 1 ].t, Date.UTC( 2025, 4, 1, 13, 30 ) );
} );
test( 'votePattern labels rapid unanimous, contested, and low engagement', function () {
    var start = new Date( Date.UTC( 2025, 4, 1, 0, 0 ) );
    var rapid = [
        '*{{Support}} --[[User:A|A]] 01:00, 1 May 2025 (UTC)',
        '*{{Support}} --[[User:B|B]] 03:00, 1 May 2025 (UTC)',
        '*{{Support}} --[[User:C|C]] 05:00, 1 May 2025 (UTC)',
        '*{{Support}} --[[User:D|D]] 07:00, 1 May 2025 (UTC)',
        '*{{Support}} --[[User:E|E]] 09:00, 1 May 2025 (UTC)'
    ].join( '\n' );
    var contested = rapid + '\n*{{Oppose}} concern --[[User:F|F]] 10:00, 2 May 2025 (UTC)';
    var low = '*{{Support}} --[[User:A|A]] 01:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.votePattern( rapid, start ).label, 'rapid unanimous' );
    assert.strictEqual( W.votePattern( rapid, start ).tone, 'snowball' );
    assert.strictEqual( W.votePattern( contested, start ).label, 'contested' );
    assert.strictEqual( W.votePattern( contested, start ).supBeforeOpp, 5 );
    assert.strictEqual( W.votePattern( low, start ).label, 'low engagement' );
} );

/* ---------------- strikeUserVotes ---------------- */
group( 'strikeUserVotes' );
test( "CRITICAL: Yann's strike never touches Wolverine's Oppose line", function () {
    var out = W.strikeUserVotes( HOCHIMINH, 'Yann', 'x' );
    var lines = out.split( '\n' );
    var orig = HOCHIMINH.split( '\n' );
    assert.strictEqual( lines[ 20 ], orig[ 20 ], 'line 20 (Wolverine Oppose) must be untouched' );
} );
test( 'striking is idempotent (no double <s>)', function () {
    var wt = '*{{Support}} --[[User:Alice|Alice]] 12:00, 1 May 2025 (UTC)';
    var once = W.strikeUserVotes( wt, 'Alice', '' );
    var twice = W.strikeUserVotes( once, 'Alice', '' );
    assert.strictEqual( once, twice );
    assert.ok( /<s>\{\{Support\}\}<\/s>/.test( once ) );
} );

/* ---------------- 5th-day rule ---------------- */
group( 'checkFifthDayRule' );
test( 'before day 5 => null', function () {
    assert.strictEqual( W.checkFifthDayRule( '*{{Support}} x', 3 ), null );
} );
test( 'single image, <=1 support, day>=5 => hopeless', function () {
    var wt = '[[File:A.jpg|400px]]\n*{{Support}} --[[User:A|A]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.checkFifthDayRule( wt, 6, {} ), 'hopeless' );
} );
test( '>=10 support, 0 oppose => clear-winner', function () {
    var lines = [ '[[File:A.jpg|400px]]' ];
    for ( var i = 0; i < 11; i++ ) lines.push( '*{{Support}} --[[User:U' + i + '|U' + i + ']] 12:00, 1 May 2025 (UTC)' );
    assert.strictEqual( W.checkFifthDayRule( lines.join( '\n' ), 6, {} ), 'clear-winner' );
} );
test( 'Alternative-image nomination is exempt from speedy close', function () {
    var wt = '[[File:A.jpg|400px]]\n*{{Support}} --[[User:A|A]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.checkFifthDayRule( wt, 6, { isAltNom: true } ), null );
} );
test( 'Set nomination (gallery) is exempt', function () {
    assert.strictEqual( W.checkFifthDayRule( SET, 6, { nomPage: NOMPAGE_SET } ), null );
} );
test( 'removal nomination is exempt', function () {
    assert.strictEqual( W.checkFifthDayRule( REMOVAL, 6, { nomPage: NOMPAGE_REM } ), null );
} );
test( 'struck supports are not counted toward clear-winner', function () {
    var lines = [ '[[File:A.jpg|400px]]' ];
    for ( var i = 0; i < 11; i++ ) lines.push( '*<s>{{Support}}</s> --[[User:U' + i + '|U' + i + ']] 12:00, 1 May 2025 (UTC)' );
    assert.strictEqual( W.checkFifthDayRule( lines.join( '\n' ), 6, {} ), 'hopeless' ); // all struck => 0 support
} );

/* ---------------- closure / cancellation ---------------- */
group( 'isClosed / detectCancellation' );
test( 'promotion results template => closed (Ho Chi Minh)', function () {
    assert.strictEqual( W.isClosed( HOCHIMINH ), true );
} );
test( 'delist results template => closed (removal fixture)', function () {
    assert.strictEqual( W.isClosed( REMOVAL ), true );
} );
test( 'delisted heading => closed', function () {
    assert.strictEqual( W.isClosed( '===[[:File:X.jpg]], not delisted===\nbody' ), true );
} );
test( 'nominator {{Withdraw}} at line start => withdrawn', function () {
    var wt = '*{{Withdraw}} I give up --[[User:Nom|Nom]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.detectCancellation( wt, 'Nom' ), 'withdrawn' );
} );
test( 'non-nominator suggesting {{Withdraw}} does NOT cancel', function () {
    var wt = '*{{Oppose}} you should just {{Withdraw}} this --[[User:Critic|Critic]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.detectCancellation( wt, 'Nom' ), null );
} );
test( 'struck withdrawal does NOT cancel', function () {
    var wt = '*<s>{{Withdraw}}</s> changed my mind --[[User:Nom|Nom]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.detectCancellation( wt, 'Nom' ), null );
} );
test( 'FPX by any reviewer cancels', function () {
    var wt = '*{{FPX}} out of scope --[[User:Anyone|Anyone]] 12:00, 1 May 2025 (UTC)';
    assert.strictEqual( W.detectCancellation( wt, 'Nom' ), 'FPXed' );
} );

/* ---------------- Metrics ---------------- */
group( 'Metrics.extract (live imageinfo)' );
var DORSAL = 'File:Callionima calliomenae MHNT CUT 2010 0 156 El Guapo Venezuela male dorsal.jpg';
test( 'dimensions, MP, license, assessments', function () {
    var m = M.extract( imageinfoOf( DORSAL ), DORSAL );
    assert.strictEqual( m.width, 5901 );
    assert.strictEqual( m.height, 4043 );
    assert.ok( Math.abs( m.megapixels - 23.86 ) < 0.1, 'MP ' + m.megapixels );
    assert.strictEqual( m.license, 'CC BY-SA 4.0' );
    assert.deepStrictEqual( m.assessments.sort(), [ 'featured', 'quality', 'valued' ] );
} );
test( 'EXIF rationals parsed (f/25, 105mm, ISO 100, 1/8s)', function () {
    var m = M.extract( imageinfoOf( DORSAL ), DORSAL );
    assert.strictEqual( m.exif.fnumber, 25 );
    assert.strictEqual( m.exif.focal, 105 );
    assert.strictEqual( Number( m.exif.iso ), 100 );
    assert.strictEqual( m.exif.exposure, '1/8' );
    assert.ok( /NIKON/.test( m.exif.make ) );
    assert.ok( m.hasExif );
} );
test( 'GPS extracted with map coordinates', function () {
    var m = M.extract( imageinfoOf( DORSAL ), DORSAL );
    assert.ok( m.gps && Math.abs( m.gps.lat - 43.5939 ) < 0.001 );
} );
test( 'no-EXIF file (restoration) degrades gracefully + soft note', function () {
    var rest = 'File:-Portrait of unknown man- (48753728902)-restored.jpg';
    var m = M.extract( imageinfoOf( rest ), rest );
    assert.strictEqual( m.hasExif, false );
    assert.ok( m.softNotes.some( function ( n ) { return /No camera EXIF/.test( n ); } ) );
} );
test( 'hard flag: sub-2MP raster flagged "bad"', function () {
    var m = M.extract( { width: 1000, height: 1000, mime: 'image/jpeg', mediatype: 'BITMAP', size: 500000, extmetadata: { LicenseShortName: { value: 'CC0' } } }, 'File:Tiny.jpg' );
    assert.ok( m.flags.some( function ( f ) { return f.level === 'bad' && /Below 2 MP/.test( f.text ); } ) );
} );
test( 'SVG below 2MP is NOT flagged bad (vector exemption)', function () {
    var m = M.extract( { width: 100, height: 100, mime: 'image/svg+xml', mediatype: 'DRAWING', size: 5000, extmetadata: { LicenseShortName: { value: 'CC0' } } }, 'File:Logo.svg' );
    assert.ok( !m.flags.some( function ( f ) { return f.level === 'bad'; } ) );
} );
test( 'large legit high-MP file is NOT soft-flagged for compression', function () {
    var m = M.extract( imageinfoOf( DORSAL ), DORSAL ); // 8.5MB / 23.9MP = 347 KB/MP
    assert.ok( !m.softNotes.some( function ( n ) { return /Low byte budget/.test( n ); } ), 'should not warn on legit large export' );
} );
test( 'summaryText is a compact one-liner', function () {
    var s = M.summaryText( M.extract( imageinfoOf( DORSAL ), DORSAL ) );
    assert.ok( /23\.9 MP/.test( s ) && /f\/25/.test( s ) && /ISO 100/.test( s ), s );
} );

/* ---------------- engine (moved from fpc-archiver.js) ---------------- */
group( 'engine (ported analysis)' );
test( 'runChecks + buildExifSummary run on real imageinfo without throwing', function () {
    // Minimal DOM stub in case the engine touches document during these calls.
    if ( typeof global.document === 'undefined' ) {
        global.window = global;
        global.document = { createElement: function () { return { style: {}, classList: { add: function () {}, remove: function () {}, contains: function () { return false; } }, appendChild: function () {}, setAttribute: function () {}, querySelector: function () { return null; }, querySelectorAll: function () { return []; }, addEventListener: function () {} }; }, head: { appendChild: function () {} }, body: { appendChild: function () {}, contains: function () { return false; } }, getElementById: function () { return null; }, addEventListener: function () {} };
    }
    assert.ok( lib.engine && lib.engine.runChecks, 'engine export present' );
    var pages = IMG.query.pages, ran = 0;
    pages.forEach( function ( p ) {
        var ii = p.imageinfo && p.imageinfo[ 0 ];
        if ( !ii ) return;
        ran++;
        var checks = lib.engine.runChecks( p.title || 'File:X.jpg', ii, '{{Information|description={{en|t}}}}', [ 'Test' ] );
        assert.ok( Array.isArray( checks ), 'runChecks returns an array' );
        var html = lib.engine.buildExifSummary( ii, '{{Information}}' );
        assert.ok( typeof html === 'string' && html.length > 100, 'buildExifSummary returns HTML for ' + p.title );
    } );
    assert.ok( ran >= 1, 'exercised at least one real sample' );
} );
test( 'geolocation is genre-aware: required for place photos, advisory for sensitive subjects', function () {
    var ii = { width: 4000, height: 3000, mime: 'image/jpeg', commonmetadata: [
        { name: 'Make', value: 'Canon' }, { name: 'Model', value: 'Canon EOS R5' }
    ] };
    var wt = '{{Information|description=x|source={{own}}|author=[[User:A|A]]|date=2026-01-01}}';
    var checks = lib.engine.runChecks( 'File:X.jpg', ii, wt, [ 'Birds' ] );
    var geo = checks.filter( function ( c ) { return c.name === 'No geolocation'; } )[ 0 ];
    assert.ok( geo && geo.pass, 'missing coordinates should be an informational recommendation for wildlife' );
    var place = lib.engine.runChecks( 'File:X.jpg', ii, wt, [ 'Landscapes of Bangladesh' ] );
    var missing = place.filter( function ( c ) { return c.name === 'Missing geolocation'; } )[ 0 ];
    assert.ok( missing && !missing.pass, 'place-based subjects should require geolocation' );
    [
        '{{Object_location_dec|23.8103|90.4125}}',
        '{{Coord|23.8103|90.4125|type:landmark}}',
        '{{Coordinates|lat=23.8103|lon=90.4125}}'
    ].forEach( function ( tpl ) {
        var withCoord = lib.engine.runChecks( 'File:X.jpg', ii, wt + '\n' + tpl, [ 'Landscapes of Bangladesh' ] );
        assert.ok( !withCoord.some( function ( c ) { return /geolocation/i.test( c.name ); } ), tpl + ' should satisfy geolocation' );
    } );
    var withheld = lib.engine.runChecks( 'File:X.jpg', ii, wt + '\n{{Location withheld}}', [ 'Birds' ] );
    assert.ok( !withheld.some( function ( c ) { return /geolocation/i.test( c.name ); } ), 'withheld/sensitive location should not nag' );
} );
test( 'Provenance separates colour space from editor software', function () {
    var ii = { width: 4000, height: 3000, mime: 'image/jpeg', commonmetadata: [
        { name: 'ColorSpace', value: '1' },
        { name: 'Software', value: 'Adobe Photoshop 26.11 (Windows)' }
    ] };
    var html = lib.engine.buildExifSummary( ii, '' );
    assert.ok( /<b>Color:<\/b> sRGB/.test( html ), html );
    assert.ok( /<b>Software:<\/b> Adobe Photoshop 26\.11 \(Windows\)/.test( html ), html );
    assert.ok( /<b>Color:<\/b> sRGB · <b>Software:<\/b> Adobe Photoshop 26\.11 \(Windows\)/.test( html ), html );
} );

/* ---------------- camera high-res (pixel-shift) ceiling ---------------- */
group( 'camera high-res ceiling' );
test( 'pixel-shift bodies expose highResMp; non-gain modes do not', function () {
    var E = lib.engine;
    function hr( make, model ) { var c = E.expectedMpForCamera( make, model ); return c ? c.highResMp : 'no-camera'; }
    // Olympus/OM High Res Shot (the reported E-M1 III false positive).
    assert.strictEqual( hr( 'OLYMPUS CORPORATION', 'E-M1MarkIII' ), 80 );
    assert.strictEqual( hr( 'OLYMPUS CORPORATION', 'E-M5MarkII' ), 64 );
    assert.strictEqual( hr( 'OM Digital Solutions', 'OM-1' ), 80 );
    // Sony / Fuji pixel-shift that DO increase pixels.
    assert.strictEqual( hr( 'SONY', 'ILCE-7RM4' ), 240.8 );
    assert.strictEqual( hr( 'FUJIFILM', 'GFX 100S' ), 400 );
    // Modes that do NOT increase pixel count → no highResMp (must still flag real upscales).
    assert.strictEqual( hr( 'SONY', 'ILCE-7RM3' ), undefined, 'A7R III 4-shot: no MP gain' );
    assert.strictEqual( hr( 'RICOH IMAGING COMPANY, LTD.', 'PENTAX K-1' ), undefined, 'Pentax PSR: no MP gain' );
    assert.strictEqual( hr( 'OLYMPUS IMAGING CORP.', 'E-M1' ), undefined, 'original E-M1: no HRS' );
    assert.strictEqual( hr( 'Canon', 'Canon EOS R5' ), undefined );
    assert.strictEqual( hr( 'FUJIFILM', 'GFX 50R' ), undefined, 'GFX 50-series: no pixel shift' );
} );
test( 'newly-added cameras resolve (3-month FPC scan additions)', function () {
    var E = lib.engine;
    function mp( make, model ) { var c = E.expectedMpForCamera( make, model ); return c ? c.mp : null; }
    assert.strictEqual( mp( 'Canon', 'Canon EOS REBEL T5i' ), 18 );        // US alias of 700D
    assert.strictEqual( mp( 'Canon', 'Canon EOS REBEL T3' ), 12.2 );        // 1100D (lower MP)
    assert.strictEqual( mp( 'Canon', 'Canon EOS Rebel T7i' ), 24.2 );       // 800D
    assert.strictEqual( mp( 'Canon', 'Canon EOS-1D Mark III' ), 10.1 );
    assert.strictEqual( mp( 'SONY', 'ZV-E10M2' ), 26 );                     // ZV-E10 II (2024)
    assert.strictEqual( mp( 'NIKON CORPORATION', 'NIKON ZR' ), 24.5 );      // 2025 Z-Cinema
    assert.strictEqual( mp( 'Panasonic', 'DC-FZ10002' ), 20.1 );           // FZ1000 II
    // Boundary-aware matcher: 'EOS REBEL T5' must NOT swallow the 'T5i' model.
    assert.strictEqual( mp( 'Canon', 'Canon EOS REBEL T5' ), 18 );
    var t5 = E.expectedMpForCamera( 'Canon', 'Canon EOS REBEL T5' );
    var t5i = E.expectedMpForCamera( 'Canon', 'Canon EOS REBEL T5i' );
    assert.strictEqual( t5.name, 'EOS REBEL T5' );
    assert.strictEqual( t5i.name, 'EOS REBEL T5i' );
} );
test( 'E-M1 III at ~52 MP is within the 80 MP high-res ceiling (not flagged)', function () {
    var c = lib.engine.expectedMpForCamera( 'OLYMPUS CORPORATION', 'E-M1MarkIII' );
    var actualMp = 8160 * 6384 / 1e6; // ~52 MP High Res Shot output
    assert.ok( actualMp > c.mp * 1.15, 'is above the single-frame sensor MP' );
    assert.ok( actualMp <= c.highResMp * 1.12, 'is within the high-res ceiling → passes, not "stitched panorama?"' );
    // A genuine 2x upscale of a non-HRS body must still exceed any ceiling.
    var r5 = lib.engine.expectedMpForCamera( 'Canon', 'Canon EOS R5' );
    assert.strictEqual( r5.highResMp, undefined );
} );

/* ---------------- EXIF irregularity checks + device classes ---------------- */
group( 'EXIF irregularity / device checks' );
function flagsOf( meta, cam ) {
    return lib.engine.exifQualityFlags( { width: 6000, height: 4000, mime: 'image/jpeg', size: 9e6 }, meta, cam || null, null );
}
function hasFlag( flags, name ) { return flags.some( function ( f ) { return f.name === name; } ); }
test( 'brandOf maps Make/Model strings to brands', function () {
    var B = lib.engine.brandOf;
    assert.strictEqual( B( 'SONY' ), 'sony' );
    assert.strictEqual( B( 'Canon EOS R5' ), 'canon' );
    assert.strictEqual( B( 'NIKON Z 8' ), 'nikon' );
    assert.strictEqual( B( 'ILCE-1' ), 'sony' );
    assert.strictEqual( B( 'DMC-GH5' ), 'panasonic' );
    assert.strictEqual( B( 'totally unknown thing' ), '' );
} );
test( 'Make/Model brand mismatch flagged; matching brand not', function () {
    assert.ok( hasFlag( flagsOf( { Make: 'SONY', Model: 'Canon EOS R5' } ), 'Make/Model brand mismatch' ) );
    assert.ok( !hasFlag( flagsOf( { Make: 'NIKON CORPORATION', Model: 'NIKON D850' } ), 'Make/Model brand mismatch' ) );
    // Ricoh/Pentax family must NOT mismatch.
    assert.ok( !hasFlag( flagsOf( { Make: 'RICOH IMAGING COMPANY, LTD.', Model: 'PENTAX K-1' } ), 'Make/Model brand mismatch' ) );
} );
test( 'future + impossibly-early EXIF dates flagged', function () {
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', DateTimeOriginal: '2099:01:01 10:00:00' } ), 'EXIF date in the future' ) );
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', DateTimeOriginal: '1965:01:01 10:00:00' } ), 'Implausible EXIF date' ) );
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', DateTimeOriginal: '2024:06:01 10:00:00' } ), 'EXIF date in the future' ) );
} );
test( 'shutter faster than body max flagged; legit shutter not', function () {
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS 5D Mark II', ExposureTime: '1/16000' } ), 'Shutter faster than the camera allows' ) );
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS 5D Mark II', ExposureTime: '1/8000' } ), 'Shutter faster than the camera allows' ) );
    // A1 e-shutter 1/32000 is legit → not flagged.
    assert.ok( !hasFlag( flagsOf( { Make: 'SONY', Model: 'ILCE-1', ExposureTime: '1/32000' } ), 'Shutter faster than the camera allows' ) );
} );
test( 'impossible ISO flagged; legit extended ISO not', function () {
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS 40D', ISOSpeedRatings: '200000' } ), 'Impossible ISO for this body' ) );
    // Extended ISO within range must NOT flag (40D native 1600 ×8 = 12800).
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS 40D', ISOSpeedRatings: '3200' } ), 'Impossible ISO for this body' ) );
} );
test( '35mm-equiv vs sensor crop is crop-mode aware (no false positives on crop modes)', function () {
    var F = lib.engine.focalEquivConsistency, C = lib.engine.classifyCamera;
    function check( mk, md, fl, feq, ii, extra ) {
        var meta = Object.assign( { Make: mk, Model: md, FocalLength: String( fl ), FocalLengthIn35mmFilm: String( feq ) }, extra || {} );
        return F( meta, ii || null, mk, md, C( mk, md, meta ) );
    }
    var lvl = function ( r ) { return r ? r.level : 'ok'; };
    // Nikon D7100 160→320: the 1.3× DX crop case, must be at most INFO, never a strong warn.
    assert.strictEqual( lvl( check( 'NIKON CORPORATION', 'NIKON D7100', 160, 320 ) ), 'info' );
    // APS-C 1.5× base (100→150) → OK.
    assert.strictEqual( lvl( check( 'NIKON CORPORATION', 'NIKON D7100', 100, 150 ) ), 'ok' );
    // APS-C 1.5× with 1.3× internal crop (100→200) → INFO.
    assert.strictEqual( lvl( check( 'NIKON CORPORATION', 'NIKON D7100', 100, 200 ) ), 'info' );
    // Full-frame with APS-C crop (200→300) → INFO.
    assert.strictEqual( lvl( check( 'SONY', 'ILCE-7RM5', 200, 300 ) ), 'info' );
    // Full-frame native (200→200) → OK.
    assert.strictEqual( lvl( check( 'Canon', 'Canon EOS R5', 200, 200 ) ), 'ok' );
    // Full-frame 200→400 with NO crop / zoom / maker-note / resolution clue → WARNING.
    assert.strictEqual( lvl( check( 'Canon', 'Canon EOS R5', 200, 400 ) ), 'warn' );
    // Declared DigitalZoomRatio that explains the equiv (on an ILC body) → OK.
    assert.strictEqual( lvl( check( 'SONY', 'ILCE-7RM5', 100, 200, null, { DigitalZoomRatio: '200/100' } ) ), 'ok' );
    // Compact / bridge bodies (uncertain sensor crop) are skipped entirely → no flag.
    assert.strictEqual( check( 'NIKON', 'E4100', 5.8, 35 ), null );
    // Reduced output resolution corroborating a 2× crop → INFO (not warn).
    assert.strictEqual( lvl( check( 'Canon', 'Canon EOS R5', 200, 400, { width: 4096, height: 2731 } ) ), 'info' );
    // Missing / zero metadata → no flag.
    assert.strictEqual( check( 'Canon', 'Canon EOS R5', 0, 0 ), null );
    // Rounding-level difference → OK.
    assert.strictEqual( lvl( check( 'NIKON CORPORATION', 'NIKON D7100', 100, 151 ) ), 'ok' );
    // Beyond ~2.5× the base crop is compact-like / ambiguous → skipped (null), not a false warn.
    assert.strictEqual( check( 'Canon', 'Canon EOS R5', 50, 300 ), null );
    // The runChecks integration still surfaces a genuine in-range inconsistency (FF 200→400, ×2 with no clue) as a fail.
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', FocalLength: '200', FocalLengthIn35mmFilm: '400' }, lib.engine.classifyCamera( 'Canon', 'Canon EOS R5' ) ), 'EXIF focal-length inconsistency' ) );
} );
test( 'closed-mount lens mismatch (RF lens, non-Canon body) info-flagged', function () {
    var f = flagsOf( { Make: 'SONY', Model: 'ILCE-7RM5', LensModel: 'RF100-500mm F4.5-7.1 L IS USM' } );
    assert.ok( hasFlag( f, 'Lens/body mount mismatch' ) );
    // EF lens on Sony (adapter is normal) must NOT flag.
    assert.ok( !hasFlag( flagsOf( { Make: 'SONY', Model: 'ILCE-7RM5', LensModel: 'EF100mm f/2.8L Macro IS USM' } ), 'Lens/body mount mismatch' ) );
} );
test( 'scanners classified as kind=scanner; MF backs resolve in DB', function () {
    assert.strictEqual( lib.engine.classifyCamera( 'Cruse', 'Cruse Synchron' ).kind, 'scanner' );
    assert.strictEqual( lib.engine.classifyCamera( 'EPSON', 'Expression 10000XL' ).kind, 'scanner' );
    // MF backs are real cameras (not scanners).
    assert.notStrictEqual( ( lib.engine.classifyCamera( 'Phase One', 'P65+' ) || {} ).kind, 'scanner' );
    assert.strictEqual( lib.engine.expectedMpForCamera( 'Phase One', 'P65+' ).mp, 60.5 );
    assert.strictEqual( lib.engine.expectedMpForCamera( 'Hasselblad', 'Hasselblad H5D-50c MS' ).highResMp, 200 );
} );

test( 'technical headline: warns with the top factor, hidden when clean (FP-ready pill covers clean)', function () {
    var base = { width: 8192, height: 5464, commonmetadata: [ { name: 'Make', value: 'Canon' }, { name: 'Model', value: 'Canon EOS R5' } ] };
    // A stamped warn verdict renders at the top of the box.
    var warnIi = Object.assign( {}, base, { __techVerdict: { tone: 'warn', text: 'Main quality factor: <b>Sharpness</b>' } } );
    assert.ok( /fpc-tech-verdict fpc-tech-warn/.test( lib.engine.buildExifSummary( warnIi, '' ) ) );
    // No stamp (clean) → no headline in the box (no duplication of FP-ready).
    assert.ok( !/fpc-tech-verdict/.test( lib.engine.buildExifSummary( base, '' ) ) );
    // Decision logic: clean checks → null; a quality fail → warn naming the top
    // factor; process/metadata fixups never count as quality factors.
    assert.strictEqual( lib.engine.buildTechVerdict( [ { name: 'Sharpness', pass: true }, { name: 'Gallery line missing', pass: false } ] ), null );
    var v = lib.engine.buildTechVerdict( [ { name: 'Highlights blown', pass: false }, { name: 'High ISO', pass: false } ] );
    assert.ok( v && v.tone === 'warn' && /Highlights blown/.test( v.text ) );
} );
test( 'shooting-context line: EV + low-light + long-lens note; no false high-ISO on FF', function () {
    var ii = { width: 8192, height: 5464, commonmetadata: [
        { name: 'Make', value: 'Canon' }, { name: 'Model', value: 'Canon EOS R5' },
        { name: 'FNumber', value: '56/10' }, { name: 'ExposureTime', value: '1/100' },
        { name: 'ISOSpeedRatings', value: '6400' }, { name: 'FocalLength', value: '300/1' },
        { name: 'FocalLengthIn35mmFormat', value: '300' } ] };
    var html = lib.engine.buildExifSummary( ii, '' );
    assert.ok( /Shooting context/.test( html ) && /EV \d/.test( html ) );
    assert.ok( /Low light|Very low light/.test( html ) );
    assert.ok( /long lens \(300mm eq\.\)/.test( html ) );
    // ISO 6400 on a full-frame body is normal → must NOT add a high-ISO note.
    assert.ok( !/is high for/.test( html ) );
} );
test( 'educational tier: cross-wiki breadth lifts the tier without extra fetches', function () {
    var mk = function ( gu ) { return { width: 4000, height: 3000, __globalUsage: gu }; };
    // n=2 articles but on 4 distinct wikis → High (not Low).
    assert.ok( /fpc-edu-tier-high/.test( lib.engine.buildExifSummary( mk( { articleCount: 2, wikis: [ 'en', 'fr', 'de', 'es' ], topWikis: [], usagesByWiki: {} } ), '' ) ) );
    // n=2 on a single wiki → Low.
    assert.ok( /fpc-edu-tier-low/.test( lib.engine.buildExifSummary( mk( { articleCount: 2, wikis: [ 'en' ], topWikis: [], usagesByWiki: {} } ), '' ) ) );
} );

test( 'lens↔settings coherence: impossible focal/aperture flagged; legit, TC and EF-prefix safe', function () {
    var L = 'EF24-70mm f/2.8L II USM';
    // 200mm on a 24-70 → outside range.
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', LensModel: L, FocalLength: '200' } ), 'Focal length outside lens range' ) );
    // 50mm within 24-70 → no flag.
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', LensModel: L, FocalLength: '50' } ), 'Focal length outside lens range' ) );
    // f/1.4 wider than an f/2.8 lens (beyond speed-booster margin) → flag.
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', LensModel: L, FNumber: '14/10' } ), 'Aperture wider than the lens allows' ) );
    // f/2.0 is within ~1 stop (booster margin) → must NOT flag.
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', LensModel: L, FNumber: '2' } ), 'Aperture wider than the lens allows' ) );
    // A bare "EF" mount prefix must NOT be misread as f/24 (no false aperture flag).
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', LensModel: 'EF24-70mm', FNumber: '4' } ), 'Aperture wider than the lens allows' ) );
    // Teleconverter named → focal check skipped even at an otherwise-impossible focal.
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', LensModel: 'EF70-200mm f/2.8 + 2x III', FocalLength: '500' } ), 'Focal length outside lens range' ) );
} );
test( 'likely-genre guidance: wildlife/landscape inferred from EXIF, ambiguous stays silent', function () {
    function box( md, wt ) { return lib.engine.buildExifSummary( { width: 6000, height: 4000, commonmetadata: md }, wt || '' ); }
    var wild = box( [ { name: 'FocalLengthIn35mmFormat', value: '600' }, { name: 'FNumber', value: '63/10' } ] );
    assert.ok( /Looks like/.test( wild ) && /wildlife/.test( wild ) );
    var land = box( [ { name: 'FocalLengthIn35mmFormat', value: '24' }, { name: 'FNumber', value: '11' } ] );
    assert.ok( /Looks like/.test( land ) && /landscape/.test( land ) );
    // 50mm f/4, no category hint → ambiguous → no genre line (no guessing).
    var amb = box( [ { name: 'FocalLengthIn35mmFormat', value: '50' }, { name: 'FNumber', value: '4' } ] );
    assert.ok( !/Looks like/.test( amb ) );
} );
test( 'genre is CATEGORY-first: same focal, insect→macro vs bird→telephoto', function () {
    var G = lib.engine.classifyGenre;
    // The headline example: identical 100mm, disambiguated purely by category.
    assert.strictEqual( G( '[[category:insects of france]]', 100, 5.6, null, null, null, '' ).key, 'macro' );
    assert.strictEqual( G( '[[category:birds of france]]', 100, 5.6, null, null, null, '' ).key, 'wildlife' );
    // A categorised landscape beats a tele-focal wildlife guess (compressed view).
    assert.strictEqual( G( '[[category:landscapes of china]]', 400, 8, null, null, null, '' ).key, 'landscape' );
    // A macro LENS beats a generic "forests" scene category (plant close-up).
    assert.strictEqual( G( '[[category:forests in mannheim]]', 100, 2.8, null, null, null, '100mm f/2.8 macro' ).key, 'macro' );
    // Scientific-name-only category (no keyword) resolves via the lens.
    assert.strictEqual( G( '[[category:nymphalidae]]', 100, 4, 0.2, null, null, 'mp-e 65mm macro' ).key, 'macro' );
    assert.strictEqual( G( '[[category:accipitridae]]', 600, 6.3, null, null, null, '' ).key, 'wildlife' );
    // Place categories like "National Park" are location context, not landscape genre.
    assert.strictEqual( G( '[[category:bhawal national park]] [[category:sturnia malabarica]]', 900, 6.3, null, null, null, 'nikkor z 180-600mm f/5.6-6.3 vr' ).key, 'wildlife' );
    // Ambiguous (no category, plain normal lens) → null, no guessing.
    assert.strictEqual( G( '', 50, 4, null, null, null, '' ), null );
} );

test( 'genre technique flags: deep-DoF genres flag wide aperture / high ISO; others exempt', function () {
    var T = lib.engine.genreTechniqueFlags;
    var land = { key: 'landscape', label: 'landscape' };
    var has = function ( arr, n ) { return arr.some( function ( f ) { return f.name === n; } ); };
    assert.ok( has( T( land, { FNumber: '28/10' } ), 'Wide aperture for the genre' ) );   // f/2.8
    assert.ok( !has( T( land, { FNumber: '9' } ), 'Wide aperture for the genre' ) );        // f/9 ok
    assert.ok( has( T( land, { ISOSpeedRatings: '6400' } ), 'High ISO for the genre' ) );
    assert.ok( !has( T( land, { ISOSpeedRatings: '100' } ), 'High ISO for the genre' ) );    // base ISO ok
    // Non-deep-DoF genres are exempt (wildlife shoots wide; astro aperture is bimodal).
    assert.strictEqual( T( { key: 'wildlife', label: 'wildlife' }, { FNumber: '28/10' } ).length, 0 );
    assert.strictEqual( T( { key: 'astro', label: 'astrophotography' }, { FNumber: '14' } ).length, 0 );
    // Never a hard fail, info-level only.
    assert.ok( T( land, { FNumber: '28/10', ISOSpeedRatings: '6400' } ).every( function ( f ) { return f.level === 'info'; } ) );
} );

test( 'extractAuthor: pulls author from the description, resolves a Commons user only when present', function () {
    var E = lib.engine.extractAuthor;
    // [[User:X|Label]] → user + display label.
    var a = E( '{{Information|author=[[User:Charlesjsharp|Charles J. Sharp]]}}', null );
    assert.strictEqual( a.user, 'Charlesjsharp' ); assert.strictEqual( a.name, 'Charles J. Sharp' );
    // Bare [[User:X]] → name = user.
    assert.deepStrictEqual( E( '|author=[[User:Foo]]', null ), { user: 'Foo', name: 'Foo', creator: false } );
    // {{u|X}} credit.
    assert.strictEqual( E( '|photographer={{u|Bar}}', null ).user, 'Bar' );
    // {{Creator:Name}} → entity (not a user) but still countable via its template.
    var c = E( '|author={{Creator:Ansel Adams}}', null );
    assert.strictEqual( c.user, null ); assert.strictEqual( c.name, 'Ansel Adams' ); assert.strictEqual( c.creator, true );
    // Plain-text name → no user.
    var p = E( '|author=Jane Doe', null );
    assert.strictEqual( p.user, null ); assert.strictEqual( p.name, 'Jane Doe' );
    // Plain-text known alias → countable Commons user.
    var alias = E( '|author=The Photographer', null );
    assert.strictEqual( alias.user, 'Wilfredor' ); assert.strictEqual( alias.name, 'Wilfredor' );
    // User-subpage attribution template {{User:Name/info}} → that user.
    var s = E( '|author={{User:The Photographer/info}}', null );
    assert.strictEqual( s.user, 'Wilfredor' ); assert.strictEqual( s.name, 'Wilfredor' );
    // Own work with no explicit author → the uploader is the author.
    var o = E( '|author={{own}}', { __firstUploadUser: 'Uppy' } );
    assert.strictEqual( o.user, 'Uppy' );
    // No author field → null.
    assert.strictEqual( E( '|description=a nice photo', null ), null );
} );
test( 'author FP lookup aliases renamed users (The Photographer = Wilfredor)', function () {
    assert.deepStrictEqual( lib.engine.userAliases( 'The Photographer' ), [ 'The Photographer', 'Wilfredor' ] );
    assert.deepStrictEqual( lib.engine.userAliases( 'Wilfredor' ), [ 'Wilfredor', 'The Photographer' ] );
    var qs = lib.engine.fpSearchQueries( { user: 'The Photographer' } );
    // Must search the User: credit-line link, not the bare name (else a username
    // like "Granada" also matches files merely about Granada, Spain, the 58-FP bug).
    assert.deepStrictEqual( qs, [
        'insource:"featured=1" insource:"User:The Photographer"',
        'insource:"featured=1" insource:"User:Wilfredor"'
    ] );
    assert.ok( !/\bOR\b/.test( qs.join( ' ' ) ) );
} );

test( 'fpSearchQueries: plain username is scoped to the User: credit link (Granada bug)', function () {
    assert.deepStrictEqual( lib.engine.fpSearchQueries( { user: 'Granada' } ), [
        'insource:"featured=1" insource:"User:Granada"'
    ] );
    // Creator credit keeps its template prefix.
    assert.deepStrictEqual( lib.engine.fpSearchQueries( { creator: 'Diego Delso' } ), [
        'insource:"featured=1" insource:"Creator:Diego Delso"'
    ] );
} );

test( 'lensInfo: matches named lenses, ignores generic EXIF strings', function () {
    var macro = lib.engine.lensInfo( 'EF100mm f/2.8L Macro IS USM' );
    assert.ok( macro && macro.macro === true && macro.maxAp === 2.8, 'macro lens recognised' );
    var tele = lib.engine.lensInfo( 'FE 200-600mm F5.6-6.3 G OSS' );
    assert.ok( tele && tele.focal[ 1 ] === 600, 'telephoto recognised' );
    // Generic EXIF (no model) must NOT match, no data is safer than wrong data.
    assert.strictEqual( lib.engine.lensInfo( '600.0 mm f/4.0' ), null );
    assert.strictEqual( lib.engine.lensInfo( '18.0-55.0 mm f/3.5-5.6' ), null );
    assert.strictEqual( lib.engine.lensInfo( '' ), null );
} );

/* ---------------- cameras and lenses, read with the EXIF ---------------- */
group( 'Cameras and lenses of the 2026 nominations, read with the EXIF' );

function sensorOf( make, model ) {
    var E = lib.engine, ct = E.classifyCamera( make, model, {} );
    var sp = E.sensorSpecs( ct, model, make );
    return { kind: ct && ct.kind, label: sp ? sp.label : null, crop: sp ? sp.crop : null, approx: sp ? sp.approx : null };
}
function metaList( o ) { return Object.keys( o ).map( function ( k ) { return { name: k, value: o[ k ] }; } ); }
function checkNamed( checks, name ) { return checks.filter( function ( c ) { return c.name === name; } )[ 0 ] || null; }

test( 'REGRESSION: the sensors the model patterns misread', function () {
    // "gfx100s" contains "x100" and "pixel" contains "xe": both read as Fujifilm X APS-C.
    assert.strictEqual( sensorOf( 'FUJIFILM', 'GFX100S II' ).label, 'Medium Format (Fujifilm GFX)' );
    assert.strictEqual( sensorOf( 'FUJIFILM', 'GFX100S' ).kind, 'mediumformat' );
    assert.strictEqual( sensorOf( 'Google', 'Pixel 8 Pro' ).kind, 'phone' );
    assert.ok( sensorOf( 'Google', 'Pixel 8 Pro' ).approx, 'a phone sensor is approximate, not APS-C' );
    // "EOS-1D X" has a hyphen the full-frame pattern did not allow; the 1D Mark IV is APS-H.
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS-1D X Mark III' ).label, 'Full Frame (Canon)' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS-1D Mark IV' ).crop, 1.3 );
    // Run-on model numbers fell to the brand fallback, "assumed full frame".
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS M50m2' ).label, 'APS-C (Canon)' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS R5m2' ).label, 'Full Frame (Canon)' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS R50' ).label, 'APS-C (Canon)', 'R50 is not an R5' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS REBEL T3i' ).label, 'APS-C (Canon)' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS DIGITAL REBEL XTi' ).label, 'APS-C (Canon)', '"xti" is not an X-T' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon EOS 5DS R' ).kind, 'dslr' );
    assert.strictEqual( sensorOf( 'NIKON CORPORATION', 'NIKON Z50_2' ).label, 'APS-C (Nikon Z DX)' );
    assert.strictEqual( sensorOf( 'NIKON CORPORATION', 'NIKON Z 7_2' ).label, 'Full Frame (Nikon Z)' );
    assert.strictEqual( sensorOf( 'NIKON', 'D780' ).label, 'Full Frame (Nikon FX)', 'a model without the brand' );
    assert.strictEqual( sensorOf( 'Panasonic', 'DC-S5M2' ).label, 'Full Frame (Panasonic S)' );
    assert.strictEqual( sensorOf( 'Panasonic', 'DC-FZ10002' ).label, '1" (Panasonic)' );
    assert.strictEqual( sensorOf( 'Panasonic', 'DMC-FZ200' ).label, 'compact sensor (~1/2.3")' );
    assert.strictEqual( sensorOf( 'RICOH IMAGING COMPANY, LTD.', 'RICOH GR IV' ).label, 'APS-C (Ricoh GR)' );
    assert.ok( sensorOf( 'RICOH', 'GR DIGITAL IV' ).approx, 'the GR DIGITAL line is a small-sensor compact' );
    assert.strictEqual( sensorOf( 'FUJIFILM', 'X-M5' ).label, 'APS-C (Fujifilm X)' );
    assert.strictEqual( sensorOf( 'FUJIFILM', 'X30' ).label, '2/3" (Fujifilm)' );
    // Sony: the DSLR-A bodies other than the A850/A900 are APS-C; RX1 is full frame, RX10/RX100 1".
    assert.strictEqual( sensorOf( 'SONY', 'DSLR-A350' ).label, 'APS-C (Sony)' );
    assert.strictEqual( sensorOf( 'SONY', 'DSLR-A900' ).label, 'Full Frame (Sony)' );
    assert.deepStrictEqual( [ sensorOf( 'SONY', 'DSC-RX1RM2' ).kind, sensorOf( 'SONY', 'DSC-RX1RM2' ).label ], [ 'compact', 'Full Frame (Sony)' ] );
    assert.strictEqual( sensorOf( 'SONY', 'DSC-RX10M3' ).label, '1" (Sony RX)' );
    assert.strictEqual( sensorOf( 'SONY', 'DSC-RX100M7A' ).label, '1" (Sony RX)' );
    assert.strictEqual( sensorOf( 'SONY', 'DSC-HX90V' ).label, 'compact sensor (~1/2.3")' );
    // Canon compacts: the G X are 1", the older G are 1/1.7", not all 1".
    assert.strictEqual( sensorOf( 'Canon', 'Canon PowerShot G7 X Mark II' ).label, '1" (Canon G-series)' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon PowerShot G16' ).label, 'compact sensor (~1/1.7")' );
    assert.strictEqual( sensorOf( 'Canon', 'Canon DIGITAL IXUS 860 IS' ).kind, 'compact' );
    assert.strictEqual( sensorOf( 'HASSELBLAD', 'Stellar' ).label, '1" (Hasselblad Stellar)' );
    assert.strictEqual( sensorOf( 'OLYMPUS IMAGING CORP.', 'E-510' ).kind, 'dslr' );
    assert.strictEqual( sensorOf( 'OM Digital Solutions', 'TG-7' ).kind, 'compact' );
    // Devices with no sensor size of their own.
    assert.strictEqual( sensorOf( 'Alkeria', 'Alkeria Necta N4K2-7C' ).kind, 'linescan' );
    assert.strictEqual( sensorOf( 'Canon', 'LiDE 400' ).kind, 'scanner' );
} );

test( 'REGRESSION: DJI camera modules, by their EXIF code', function () {
    var E = lib.engine;
    function mp( model, make ) { var c = E.expectedMpForCamera( make || 'DJI', model ); return c ? c.mp : null; }
    // The Mavic 3 tele (162 mm, 1/2") was listed as a 48 MP Air 3 from 2024, so its 12 MP
    // files read as "25% of native" and a 2022 photo as older than the drone.
    assert.strictEqual( mp( 'FC4170' ), 12 );
    assert.strictEqual( E.cameraReleaseYear( 'DJI', 'FC4170' ), 2021 );
    assert.strictEqual( sensorOf( 'DJI', 'FC4170' ).label, '1/2" (DJI Mavic 3 tele)' );
    assert.ok( !hasFlag( flagsOf( { Make: 'DJI', Model: 'FC4170', DateTimeOriginal: '2022:07:31 10:00:00' } ), 'Date predates camera' ) );
    // The Mavic 2 Zoom was listed as a 48 MP drone from 2024; the Mini 4 Pro as 1/2.3".
    assert.strictEqual( mp( 'FC2204' ), 12 );
    assert.strictEqual( E.cameraReleaseYear( 'DJI', 'FC2204' ), 2018 );
    assert.strictEqual( sensorOf( 'DJI', 'FC8482' ).label, '1/1.3" (DJI Mini 4 Pro)' );
    assert.strictEqual( sensorOf( 'DJI', 'FC2103' ).label, '1/2.3" (DJI Mavic Air)', 'the first Mavic Air is not 1"' );
    assert.strictEqual( sensorOf( 'DJI', 'FC6520' ).label, '4/3 (DJI Zenmuse X5S)' );
    // The Hasselblad camera of the Mavic 3 has make "Hasselblad": a drone, 4/3, 20 MP.
    assert.strictEqual( sensorOf( 'Hasselblad', 'L2D-20c' ).kind, 'drone' );
    assert.strictEqual( sensorOf( 'Hasselblad', 'L2D-20c' ).crop, 2 );
    assert.strictEqual( mp( 'L2D-20c', 'Hasselblad' ), 20 );
    assert.strictEqual( mp( 'FC4382' ), 48 );
    assert.strictEqual( mp( 'FC3682' ), 12 );
} );

test( 'cameras of June–November 2026 nominations resolve, aliases included', function () {
    var E = lib.engine;
    function cam( make, model ) { var c = E.expectedMpForCamera( make, model ); return c ? [ c.name, c.mp, E.cameraReleaseYear( make, model ) ] : null; }
    assert.deepStrictEqual( cam( 'Canon', 'Canon EOS R5m2' ), [ 'EOS R5m2', 45, 2024 ] );
    assert.deepStrictEqual( cam( 'RICOH IMAGING COMPANY, LTD.', 'RICOH GR IV' ), [ 'GR IV', 25.7, 2025 ] );
    assert.deepStrictEqual( cam( 'NIKON CORPORATION', 'NIKON D2Xs' ), [ 'NIKON D2Xs', 12.4, 2006 ] );
    assert.deepStrictEqual( cam( 'FUJIFILM', 'X-M5' ), [ 'X-M5', 26.1, 2024 ] );
    assert.deepStrictEqual( cam( 'samsung', 'Galaxy S23 Ultra' ), [ 'Galaxy S23 Ultra', 200, 2023 ] );
    assert.deepStrictEqual( cam( 'Phase One', 'iXH 150MP' ), [ 'iXH 150MP', 151, null ] );
    // The boundary-aware matcher keeps neighbours apart.
    assert.strictEqual( cam( 'SONY', 'NEX-3' )[ 1 ], 14.2 );
    assert.strictEqual( E.expectedMpForCamera( 'SONY', 'NEX-3N' ), null, 'NEX-3 does not swallow NEX-3N' );
    assert.strictEqual( cam( 'Canon', 'Canon EOS R5' )[ 0 ], 'EOS R5' );
    // Limits: the Z 6III reaches 1/16000 electronically although 'NIKON Z 6' also
    // matches its name; the R5 Mark II reaches 1/32000; a 250D tops out at 1/4000.
    assert.ok( !hasFlag( flagsOf( { Make: 'NIKON CORPORATION', Model: 'NIKON Z 6_3', ExposureTime: '1/16000' } ), 'Shutter faster than the camera allows' ) );
    assert.ok( hasFlag( flagsOf( { Make: 'NIKON CORPORATION', Model: 'NIKON Z 6_2', ExposureTime: '1/16000' } ), 'Shutter faster than the camera allows' ) );
    assert.ok( !hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS R5m2', ExposureTime: '1/32000' } ), 'Shutter faster than the camera allows' ) );
    assert.ok( hasFlag( flagsOf( { Make: 'Canon', Model: 'Canon EOS 250D', ExposureTime: '1/8000' } ), 'Shutter faster than the camera allows' ) );
} );

test( 'REGRESSION: the Wikipedia link of a camera is its own article', function () {
    function link( make, model ) {
        var html = lib.engine.buildExifSummary( { width: 4000, height: 3000, commonmetadata: metaList( { Make: make, Model: model } ) }, '' );
        var m = /class="fpc-exif-cam-link" href="https:\/\/en\.wikipedia\.org\/wiki\/([^"]+)"/.exec( html );
        return m ? decodeURIComponent( m[ 1 ] ) : null;
    }
    // SM-S918 is the Galaxy S23 Ultra; the table sent it to the S22 article.
    assert.strictEqual( link( 'samsung', 'SM-S918B' ), 'Samsung_Galaxy_S23' );
    assert.strictEqual( link( 'samsung', 'SM-S908B' ), 'Samsung_Galaxy_S22' );
    assert.strictEqual( link( 'Canon', 'Canon EOS R6m2' ), 'Canon_EOS_R6_Mark_II' );
    assert.strictEqual( link( 'SONY', 'ILCE-7RM5' ), 'Sony_α7R_V' );
    assert.strictEqual( link( 'Hasselblad', 'L2D-20c' ), 'DJI_Mavic' );
} );

test( 'ISO is judged by the light the sensor gathers, not the number alone', function () {
    function isoFlag( make, model, iso ) {
        var f = lib.engine.exifQualityFlags( { width: 6000, height: 4000, mime: 'image/jpeg', size: 9e6 },
            { Make: make, Model: model, ISOSpeedRatings: String( iso ) }, lib.engine.classifyCamera( make, model, {} ), null );
        var hit = f.filter( function ( x ) { return /^(Very high ISO|High ISO|Elevated ISO)$/.test( x.name ); } )[ 0 ];
        return hit ? hit.name : null;
    }
    // ISO 6400 is "high" on full frame but about ISO 16000 on APS-C and 25600 on Micro 4/3.
    assert.strictEqual( isoFlag( 'Canon', 'Canon EOS R5', 6400 ), 'High ISO' );
    assert.strictEqual( isoFlag( 'Canon', 'Canon EOS R10', 6400 ), 'Very high ISO' );
    assert.strictEqual( isoFlag( 'OM Digital Solutions', 'OM-1', 3200 ), 'Very high ISO' );
    // Medium format gathers more light: ISO 6400 on a GFX is only "elevated".
    assert.strictEqual( isoFlag( 'FUJIFILM', 'GFX100S II', 6400 ), 'Elevated ISO' );
    // A small sensor at its base ISO is not flagged, and a phone keeps the plain number.
    assert.strictEqual( isoFlag( 'DJI', 'FC3170', 110 ), null );
    assert.strictEqual( isoFlag( 'Apple', 'iPhone 15 Pro', 1600 ), null );
    var note = lib.engine.exifQualityFlags( { width: 6000, height: 4000 }, { Make: 'Canon', Model: 'Canon EOS R10', ISOSpeedRatings: '6400' },
        lib.engine.classifyCamera( 'Canon', 'Canon EOS R10', {} ), null ).filter( function ( x ) { return x.name === 'Very high ISO'; } )[ 0 ].note;
    assert.ok( /^ISO 6400 on an APS-C \(Canon\) sensor \(about ISO 16400 full-frame equivalent in noise\)\./.test( note ), note );
} );

test( 'REGRESSION: the hand-holding rule uses the crop when the 35 mm focal is missing', function () {
    function blur( make, model, focal, shutter ) {
        return hasFlag( lib.engine.exifQualityFlags( { width: 6000, height: 4000 },
            { Make: make, Model: model, FocalLength: focal, ExposureTime: shutter }, lib.engine.classifyCamera( make, model, {} ), null ), 'Possible motion blur' );
    }
    // Canon never writes FocalLengthIn35mmFilm: 250 mm on an APS-C Canon is 400 mm equivalent.
    assert.ok( blur( 'Canon', 'Canon EOS 250D', '250/1', '1/160' ), '1/160 s at 400 mm equivalent' );
    assert.ok( !blur( 'Canon', 'Canon EOS R5', '250/1', '1/160' ), '1/160 s at 250 mm on full frame is within twice the rule' );
} );

test( 'diffraction is placed by the pixel pitch of the sensor', function () {
    function diff( make, model, f ) {
        return lib.engine.exifQualityFlags( { width: 6000, height: 4000 }, { Make: make, Model: model, FNumber: f },
            lib.engine.classifyCamera( make, model, {} ), null ).filter( function ( x ) { return x.name === 'Diffraction-limited aperture'; } )[ 0 ] || null;
    }
    // A 61 MP full frame (3.76 µm) is visibly softened by f/16; a 24 MP one only past f/22.
    var a7r5 = diff( 'SONY', 'ILCE-7RM5', '16/1' );
    assert.ok( a7r5 && /3\.76 µm/.test( a7r5.note ) && /from about f\/15\b/.test( a7r5.note ), a7r5 && a7r5.note );
    assert.strictEqual( diff( 'SONY', 'ILCE-7M3', '16/1' ), null );
    // REGRESSION: the old "d7" pattern took the full-frame D750 for APS-C (f/16 limit).
    assert.strictEqual( diff( 'NIKON CORPORATION', 'NIKON D750', '20/1' ), null );
    // Phones keep the fixed small-sensor threshold.
    assert.ok( diff( 'Apple', 'iPhone 15 Pro', '8/1' ) );
} );

test( 'a lens name carries its own spec, teleconverter included', function () {
    var L = lib.engine.lensSpecFromName;
    var rf = L( 'RF100-500mm F4.5-7.1 L IS USM' );
    assert.deepStrictEqual( [ rf.focal, rf.aperture, rf.stabilized, rf.teleconverter ], [ [ 100, 500 ], [ 4.5, 7.1 ], true, null ] );
    assert.deepStrictEqual( L( 'XF18-55mmF2.8-4 R LM OIS' ).aperture, [ 2.8, 4 ], 'an F glued to "mm"' );
    assert.deepStrictEqual( L( 'EF24-70mm f/2.8L II USM' ).aperture, [ 2.8, 2.8 ], 'the EF prefix is not f/24' );
    assert.strictEqual( L( 'EF24-70mm' ).aperture, null );
    assert.ok( L( 'EF-S60mm f/2.8 Macro USM' ).macro );
    var mc = L( 'M.40-150mm F2.8 + MC-20' );
    assert.deepStrictEqual( [ mc.focal, mc.aperture, mc.teleconverter ], [ [ 80, 300 ], [ 5.6, 5.6 ], 2 ] );
    assert.deepStrictEqual( L( 'RF100-500mm F4.5-7.1 L IS USM +1.4x' ).focal, [ 140, 700 ] );
    assert.strictEqual( L( 'MC-11' ), null, 'a mount adapter is neither a lens nor a teleconverter' );
    assert.deepStrictEqual( L( '10.0 - 18.0 mm' ).focal, [ 10, 18 ] );
    assert.strictEqual( L( '' ), null );
} );

test( 'wide open, or how many stops down, from MaxApertureValue or the lens name', function () {
    var A = lib.engine.apertureContext;
    // MaxApertureValue is APEX: 5.615 is f/7.1, the RF100-500 at 500 mm.
    var open = A( { FNumber: '71/10', FocalLength: '500/1', MaxApertureValue: '8321/1482' }, 'RF100-500mm F4.5-7.1 L IS USM' );
    assert.ok( open.wideOpen, 'f/7.1 at 500 mm is wide open' );
    var third = A( { FNumber: '8/1', FocalLength: '500/1', MaxApertureValue: '8321/1482' }, 'RF100-500mm F4.5-7.1 L IS USM' );
    assert.ok( !third.wideOpen && third.stops > 0.3 && third.stops < 0.45, String( third.stops ) );
    // Without MaxApertureValue, a constant-aperture zoom or a prime still knows its maximum.
    var two = A( { FNumber: '56/10', FocalLength: '50/1' }, 'EF24-70mm f/2.8L II USM' );
    assert.ok( Math.abs( two.stops - 2 ) < 0.01 );
    // A variable-aperture zoom in mid-range does not: no guess.
    assert.strictEqual( A( { FNumber: '8/1', FocalLength: '300/1' }, 'RF100-500mm F4.5-7.1 L IS USM' ).maxAp, null );
    // Canon writes MaxApertureValue 0/1 when it does not know: ignored.
    assert.strictEqual( A( { FNumber: '71/10', FocalLength: '270/1', MaxApertureValue: '0/1' }, 'RF100-500mm F4.5-7.1 L IS USM' ).maxAp, null );
    // A wider f-number than the lens allows (adapter, speed booster) gives no context.
    assert.strictEqual( A( { FNumber: '14/10', FocalLength: '50/1' }, 'EF24-70mm f/2.8L II USM' ).maxAp, null );
} );

test( 'the shooting context says wide open, stops down, teleconverter and diffraction', function () {
    function ctx( meta ) {
        var html = lib.engine.buildExifSummary( { width: 5184, height: 3888, commonmetadata: metaList( meta ) }, '' );
        var i = html.indexOf( 'Shooting context' );
        return i < 0 ? '' : html.slice( i, html.indexOf( 'fpc-help', i ) );
    }
    var gull = ctx( { Make: 'OM Digital Solutions', Model: 'OM-1', Lens: 'M.40-150mm F2.8 + MC-20', FNumber: '71/10', FocalLength: '300/1',
        MaxApertureValue: '5/1', ExposureTime: '1/2000', ISOSpeedRatings: '400' } );
    assert.ok( /⅔ stop down from the lens's widest \(f\/5\.6\)/.test( gull ), gull );
    assert.ok( /with a 2× teleconverter \(80–300 mm, f\/5\.6\)/.test( gull ), gull );
    assert.ok( /diffraction is starting to soften fine detail \(from about f\/6\.6 for this sensor's 3\.32 µm pixels\)/.test( gull ), gull );
    var drone = ctx( { Make: 'DJI', Model: 'FC8282', Lens: '24.0 mm f/1.7', FNumber: '17/10', FocalLength: '672/100',
        MaxApertureValue: '153/100', ExposureTime: '1/2500', ISOSpeedRatings: '100' } );
    assert.ok( /shot wide open \(f\/1\.7 is the lens's widest/.test( drone ), 'DJI\'s f/1.7 stays f/1.7: ' + drone );
} );

test( 'the lens tooltip: curated facts, a rule-of-thumb sweet spot said so, or the spec of the name', function () {
    function tip( lens ) {
        var html = lib.engine.buildExifSummary( { width: 6000, height: 4000, commonmetadata: metaList( { Make: 'Canon', Model: 'Canon EOS R5', Lens: lens } ) }, '' );
        var m = /fpc-exif-lens[\s\S]*?data-fpc-tip="([^"]*)"/.exec( html );
        return m ? m[ 1 ] : '';
    }
    assert.ok( /Typical sweet spot \(the usual rule, not measured for this lens\)/.test( tip( 'RF100-500mm F4.5-7.1 L IS USM' ) ) );
    assert.ok( /Sharpness sweet spot: f\/5\.6–8/.test( tip( 'EF100mm f/2.8L Macro IS USM' ) ), 'measured entries keep their wording' );
    assert.ok( /Macro: 2:1/.test( tip( 'OM 90mm F3.5 Macro IS PRO' ) ) );
    var generic = tip( '18.0-55.0 mm f/3.5-5.6' );
    assert.ok( /18–55 mm, f\/3\.5–5\.6/.test( generic ) && /Read from the lens name/.test( generic ), generic );
} );

test( 'phones and drones: the pixel-binned file is the camera\'s full output', function () {
    function size( make, model, w, h ) {
        var checks = lib.engine.runChecks( 'File:X.jpg', { width: w, height: h, mime: 'image/jpeg', size: w * h / 3, commonmetadata: metaList( { Make: make, Model: model } ) }, '', [] );
        return checkNamed( checks, 'Native camera resolution' );
    }
    var iphone = size( 'Apple', 'iPhone 16 Pro Max', 4032, 3024 );
    assert.ok( iphone.pass && /pixel-binned mode/.test( iphone.note ), iphone.note );
    assert.ok( size( 'Apple', 'iPhone 16 Pro Max', 5712, 4284 ).pass, 'the 24 MP iPhone default' );
    assert.ok( size( 'samsung', 'Galaxy S23 Ultra', 4000, 3000 ).pass, '200 MP binned 16 to 1' );
    assert.ok( size( 'DJI', 'FC8482', 8064, 6048 ).pass, 'the full 48 MP mode' );
    var crop = size( 'DJI', 'FC8482', 2828, 2121 );
    assert.ok( !crop.pass && /50% of its 12 MP pixel-binned output/.test( crop.note ), crop.note );
    // A camera that is not quad-Bayer gets no such allowance.
    assert.ok( /25% of native pixels/.test( size( 'Canon', 'Canon EOS R5', 4096, 2732 ).note ) );
} );

test( 'a line-scan photograph is not judged as a crop or a panorama', function () {
    var checks = lib.engine.runChecks( 'File:Train.jpg', { width: 24740, height: 4096, mime: 'image/jpeg', size: 13e6,
        commonmetadata: metaList( { Make: 'Alkeria', Model: 'Alkeria Necta N4K2-7C' } ) }, '', [] );
    var ls = checkNamed( checks, 'Line-scan camera' );
    assert.ok( ls && ls.pass && /sensor line \(4096 px here\)/.test( ls.note ), ls && ls.note );
    assert.strictEqual( checkNamed( checks, 'Native camera resolution' ), null );
    assert.strictEqual( checkNamed( checks, 'Panorama aspect ratio' ), null );
} );

test( 'REGRESSION: notes built from pieces keep their separators', function () {
    var future = flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', DateTimeOriginal: '2099:01:01 10:00:00' } )
        .filter( function ( f ) { return f.name === 'EXIF date in the future'; } )[ 0 ];
    assert.ok( /year is 2099, in the future\./.test( future.note ), future.note );
    var wide = flagsOf( { Make: 'Canon', Model: 'Canon EOS R5', LensModel: 'EF24-70mm f/2.8L II USM', FNumber: '14/10' } )
        .filter( function ( f ) { return f.name === 'Aperture wider than the lens allows'; } )[ 0 ];
    assert.ok( /f\/1\.4, wider than the lens/.test( wide.note ), wide.note );
} );

test( 'REGRESSION: a slow shutter the image answers is a pass, without its "(warning)"', function () {
    // As seen on Citerne souterraine d'Henchir Rougga.jpg: the note read
    // "…before flagging. (warning) But the image measures exceptional detail…".
    var entry = { readiness: { checks: [ { name: 'Possible motion blur', pass: false,
        note: 'Shutter 1/5s at 17mm equivalent. Confirm with measured sharpness before flagging. (warning)' } ],
        imageinfo: { width: 6000, height: 4000, commonmetadata: metaList( { Make: 'SONY', Model: 'ILCE-7RM5' } ) } } };
    lib.engine.appendCanvasChecks( entry, { sharpness: 4058, meanLuminance: 110, contrast: 60, cast: 'neutral', saturation: 0.3,
        castMagnitude: 0.01, clipLow: 0.001, clipHigh: 0.001, channelClipHigh: { r: 0, g: 0, b: 0 }, highlightCast: null } );
    var c = checkNamed( entry.readiness.checks, 'Slow shutter (image still sharp)' );
    assert.ok( c && c.pass, 'the sharp image settles the warning' );
    assert.ok( /before flagging\. But the image measures/.test( c.note ) && !/\(warning\)/.test( c.note ), c.note );
} );

test( 'REGRESSION: the sentences the screenshots caught have their separators back', function () {
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    [
        [ /Deep inspection: ' \+ escapeAttr\( name \)/, 'the deep inspection title ("Deep inspection,Citerne…")' ],
        [ /\? ', a real weakness for ' \+ gName/, 'the corner note ("(26%)a real weakness")' ],
        [ /'✓ No image-quality issues, ' \+ sFailed\.length/, 'the FP-ready pill title ("issues,1 process")' ],
        [ /\+ ', kept locally'/, 'a failed options save ("(code)kept locally")' ],
        [ /\? ', pick one:' : ':'/, 'the wikitext editor label ("vote/commentpick one")' ],
        [ /escapeAttr\( title \) \+ ', open the Wikipedia article"/, 'the sensor box tooltip' ],
        [ /\+ ', so the image was enlarged beyond the sensor/, 'the upscaling note ("nativelythe image")' ]
    ].forEach( function ( p ) { assert.ok( p[ 0 ].test( src ), p[ 1 ] ); } );
} );

/* ---------------- alternatives and delistings ---------------- */
group( 'Alternatives and delistings, as the close reads them' );

function sigOn( user, hhmm, day ) {
    return ' --[[User:' + user + '|' + user + ']] ([[User talk:' + user + '|talk]]) ' + hhmm + ', ' + day + ' November 2026 (UTC)';
}
// A nomination shaped like "Zeedijk bij Koehool. 27-07-2026. (d.j.b.) 04.jpg"
// on 7 November 2026: ten supports for the picture, then an alternative
// posted under its own heading, with a vote from Me on it alone.
function altNomination() {
    var end = Math.floor( Date.now() / 1000 ) + 4 * 86400; // five days into the voting
    var out = [ '===[[:File:Dike.jpg]]===', '{{FPVotingPeriodFlag|' + end + '}}',
        '[[File:Dike.jpg|500x320px|The dike at low tide]]', '',
        '*\'\'\'Gallery:\'\'\' [[Commons:Featured pictures/Places]]',
        '*{{Info}} The mudflats at low tide.' + sigOn( 'Nom', '05:36', 2 ),
        '*{{Support}}' + sigOn( 'Nom', '05:37', 2 ) ];
    for ( var i = 1; i <= 9; i++ ) out.push( '*{{s}}' + sigOn( 'Voter' + i, '1' + i + ':00', 3 ) );
    out.push( '', '==== Alternative, another version====',
        '[[File:Dike a.jpg| A crop of it.|475px]]',
        '*{{Info}} The same, cropped.',
        '*{{Support}} This crop works.' + sigOn( 'Me', '07:41', 4 ) );
    return out.join( '\n' );
}
function contextOf( wt, nomPage ) {
    var nom;
    lib.toolbar.loadNomContext( { Api: { revision: function () {
        return { then: function ( f ) { nom = f( { wikitext: wt, revid: 1, timestamp: '2026-11-07T00:00:00Z' } ); return this; } };
    } }, userName: 'Me' }, nomPage );
    return nom;
}

test( 'REGRESSION: an alternative posted under its own heading after the votes is a version', function () {
    var nom = contextOf( altNomination(), 'Commons:Featured picture candidates/File:Dike.jpg' );
    assert.deepStrictEqual( nom.images, [ 'File:Dike.jpg', 'File:Dike a.jpg' ] );
    assert.ok( nom.isAltNom, 'THE BUG: only the images above the first vote were looked at, so it had one' );
    // Its ten supports at day five made it "clear-winner" when the alternative
    // went unseen, and the vote buttons were taken away.
    assert.strictEqual( nom.fifthDayClosed, null, 'THE BUG: the fifth-day rule added up both versions' );
} );

test( 'REGRESSION: a vote on the alternative leaves the picture open to a vote', function () {
    var mine = lib.toolbar.votesByVersion( altNomination(), 'Me', true );
    assert.deepStrictEqual( mine.map( function ( v ) { return v.alt; } ), [ 'alt 2' ],
        'THE BUG: a plain vote under the alternative was taken for one on the picture' );
} );

test( 'a vote goes under the version it is for, without "alt N"', function () {
    var wt = altNomination(), vs = lib.Count.versions( wt );
    var line = '* {{Support}} --~~~~';
    var main = lib.Count.placeVote( wt, vs, 0, line ).split( '\n' );
    var at = main.indexOf( line );
    assert.ok( /Voter9/.test( main[ at - 1 ] ) && main[ at + 2 ] === '==== Alternative, another version====',
        'THE BUG: a vote for the picture was appended under the alternative' );
    var alt = lib.Count.placeVote( wt, vs, 1, line ).split( '\n' );
    assert.strictEqual( alt[ alt.length - 1 ], line, 'the last version takes it at the end' );
    // {{Support|alt 2}} shows "alt 2" in place of "Support".
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    assert.ok( src.indexOf( "'|' + altParam + '}}'" ) === -1, 'THE BUG: the version was written into the template' );
} );

test( 'on the alternatives of the corpus, a vote lands where the close counts it', function () {
    var corpus = JSON.parse( fs.readFileSync( path.join( __dirname, 'fpc-tally-corpus.json' ), 'utf8' ) ), seen = 0;
    Object.keys( corpus ).forEach( function ( t ) {
        var wt = corpus[ t ].text || corpus[ t ];
        if ( /\/removal\/|\/Set\//.test( t ) || /<gallery/i.test( wt ) ) return;
        var vs = lib.Count.versions( wt );
        if ( vs.length < 2 ) return;
        seen++;
        vs.forEach( function ( _, k ) {
            var line = '*{{Support}} PROBE' + sigOn( 'Probe', '10:00', 7 );
            var out = lib.Count.placeVote( wt, vs, k, line ), at = out.split( '\n' ).indexOf( line );
            assert.strictEqual( lib.Count.versionOfLine( lib.Count.versions( out ), at ), k, t + ', version ' + ( k + 1 ) );
        } );
    } );
    assert.ok( seen >= 8, 'the corpus holds nominations with alternatives (' + seen + ')' );
} );

test( 'Edit my vote strikes the vote on one version and leaves the other', function () {
    var wt = altNomination().replace( /\*\{\{s\}\}( --\[\[User:Voter1\|)/, '*{{Support}} --[[User:Me|Me]] 09:00, 3 November 2026 (UTC)\n*{{s}}$1' );
    var vs = lib.Count.versions( wt );
    var out = lib.Wikitext.strikeUserVotes( wt, 'Me', 'changed my mind', function ( line ) { return lib.Count.versionOfLine( vs, line ) === 1; } );
    var mine = lib.Wikitext.findUserVotes( out, 'Me' );
    assert.deepStrictEqual( mine.map( function ( v ) { return [ lib.Count.versionOfLine( vs, v.line ), v.struck ]; } ),
        [ [ 0, false ], [ 1, true ] ], 'only the vote on the alternative is struck' );
} );

test( 'REGRESSION: a delisting is voted Delist or Keep; Delist and replace only where it applies', function () {
    var plain = contextOf( '===[[:File:Old.jpg]] (delist)===\n[[File:Old.jpg|300px]]\n*{{Info}} Too small.' + sigOn( 'Nom', '04:42', 1 ) +
        '\n*{{Delist}}' + sigOn( 'A', '05:00', 1 ), 'Commons:Featured picture candidates/removal/File:Old.jpg' );
    var labels = function ( nom ) { return lib.toolbar.voteSetFor( nom ).filter( function ( v ) { return v.isVote; } ).map( function ( v ) { return v.label; } ); };
    assert.deepStrictEqual( labels( plain ), [ 'Delist', 'Keep' ],
        'THE BUG: it offered "Delist and replace", which is no delist vote and turns the nomination over to a person' );
    assert.strictEqual( lib.toolbar.voteSetFor( plain )[ 0 ].tpl, '{{Delist}}' );
    var replace = contextOf( '===[[:File:Old.jpg]] (delist and replace)===\n[[File:Old.jpg|300px]] [[File:New.jpg|300px]]\n*{{Info}} A better scan.' +
        sigOn( 'Nom', '04:42', 1 ), 'Commons:Featured picture candidates/removal/File:Old.jpg' );
    assert.ok( replace.delistAndReplace, 'two images make it delist-and-replace, as FPCBot reads it' );
    assert.deepStrictEqual( labels( replace ), [ 'Delist and replace', 'Delist', 'Keep' ] );
    assert.strictEqual( lib.toolbar.voteSetFor( replace )[ 0 ].tpl, '{{Delistandreplace}}' );
    var voted = contextOf( '===[[:File:Old.jpg]] (delist)===\n[[File:Old.jpg|300px]]\n*{{Info}} x' + sigOn( 'Nom', '04:42', 1 ) +
        '\n*{{Delistandreplace}}' + sigOn( 'B', '05:00', 1 ), 'Commons:Featured picture candidates/removal/File:Old.jpg' );
    assert.ok( voted.delistAndReplace, 'and so does a delist-and-replace vote' );
} );

test( 'a nomination written whole is pinned by its revision alone', function () {
    // A vote placed under its version, Edit my vote and the edit of a vote
    // line all save the whole page. With a basetimestamp MediaWiki passes over
    // a conflict with the same account (ApiEditPage leaves wpEdittime unset
    // only without one), so a comment saved from another tab in between was
    // lost. fpc-archiver.js pins its whole-page saves the same way.
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    var whole = src.split( "postWithToken( 'csrf', {" ).slice( 1 ).map( function ( s ) {
        return s.slice( 0, s.indexOf( '} )' ) );
    } ).filter( function ( s ) { return /title: nomPage, text:/.test( s ); } );
    assert.ok( whole.length >= 2, 'found ' + whole.length + ' whole-page saves of a nomination' );
    whole.forEach( function ( s ) {
        assert.ok( /baserevid:/.test( s ), 'unpinned: ' + s.slice( 0, 80 ) );
        assert.strictEqual( s.indexOf( 'basetimestamp' ), -1, 'pinned by its timestamp: ' + s.slice( 0, 80 ) );
    } );
    assert.ok( src.indexOf( 'if ( !params.text ) params.basetimestamp = rev.timestamp;' ) > 0,
        'a vote placed under its version is sent with a basetimestamp' );
} );

/* ---------------- the count, as the closer counts ---------------- */
group( 'Count, the votes as fpc-archiver.js counts them' );

function sig( user, day ) {
    return ' --[[User:' + user + '|' + user + ']] ([[User talk:' + user + '|talk]]) 10:00, ' + day + ' May 2025 (UTC)';
}
var NOM_INFO = '[[File:Pic.jpg|400px]]\n*{{Info}} all by me' + sig( 'Nom', 1 ) + '\n';

test( 'REGRESSION: a vote cast twice counts once, so the fifth day does not close it early', function () {
    // Ten support lines from nine people. The old tally made it ten, the
    // rules of the fifth day called it a clear winner and the vote buttons
    // disappeared, while the closer counts nine and the voting goes on.
    var lines = [];
    for ( var i = 0; i < 9; i++ ) lines.push( '*{{Support}}' + sig( 'U' + i, 2 ) );
    lines.push( '*{{s}} still a support' + sig( 'U0', 3 ) );
    var wt = NOM_INFO + lines.join( '\n' );
    assert.strictEqual( W.tallyVotes( wt ).support, 9 );
    assert.strictEqual( W.checkFifthDayRule( wt, 6, {} ), null );
    assert.deepStrictEqual( lib.Count.repeatVoters( wt, null, false ), [ 'U0' ] );
} );

test( 'REGRESSION: a vote cast in a reply counts, as FPCBot and the closer count it', function () {
    var wt = NOM_INFO + '*{{Support}}' + sig( 'A', 2 ) + '\n*:I agree with A, {{s}}' + sig( 'B', 3 );
    assert.strictEqual( W.tallyVotes( wt ).support, 2 );
    assert.strictEqual( lib.report.nominationReport( wt, null, false ).support, 2 );
} );

test( 'REGRESSION: two votes on one line are two votes, each with its own signer', function () {
    var wt = NOM_INFO + '*{{s}}' + sig( 'Famberhorst', 2 ) + '*{{s}}' + sig( 'Paramanu Sarkar', 3 ) + '\n' +
        '*{{s}}' + sig( 'Paramanu Sarkar', 3 );
    assert.strictEqual( W.tallyVotes( wt ).support, 2 );
    assert.deepStrictEqual( lib.report.panelShape( 'Commons:Featured picture candidates/File:Pic.jpg', wt ).voters,
        [ 'Famberhorst', 'Paramanu Sarkar' ] );
} );

test( 'REGRESSION: "per [[User:X]]" in a comment is not a vote by X', function () {
    // The report took the first user link on a line for the voter.
    var wt = NOM_INFO + '*{{Support}} per [[User:Xavier|Xavier]], fine' + sig( 'Yvonne', 2 );
    assert.deepStrictEqual( lib.report.panelShape( 'Commons:Featured picture candidates/File:Pic.jpg', wt ).voters, [ 'Yvonne' ] );
} );

test( 'a delisting is counted with its own votes', function () {
    var wt = '*{{Info}} reason' + sig( 'Nom', 1 ) + '\n*{{Delist}}' + sig( 'Nom', 1 ) + '\n*{{Delist}}' + sig( 'A', 2 ) +
        '\n*{{Keep}}' + sig( 'B', 2 );
    var t = W.tallyVotes( wt, true );
    assert.strictEqual( t.delist, 2 );
    assert.strictEqual( t.keep, 1 );
    assert.strictEqual( t.support, 0 );
    assert.strictEqual( lib.report.nominationReport( wt, null, true ).support, 2, 'the report weighs delist votes as its pro side' );
} );

test( 'REGRESSION: six delist votes and no keep are unanimous, not "contested (0S/6O)"', function () {
    // The pattern sided {{Delist}} with the opposes, so the Red Panda
    // delisting of November 2026 read as contested.
    var lines = [ '*{{Info}} reason' + sig( 'Nom', 1 ) ];
    for ( var i = 0; i < 6; i++ ) lines.push( '*{{Delist}}' + sig( 'D' + i, 2 + i ) );
    var p = W.votePattern( lines.join( '\n' ), new Date( Date.UTC( 2025, 4, 1, 10, 0 ) ), true );
    assert.strictEqual( p.s, 6 );
    assert.strictEqual( p.o, 0 );
    assert.strictEqual( p.label, 'unanimous' );
    assert.strictEqual( p.delist, true );
    var kept = W.votePattern( lines.join( '\n' ) + '\n*{{Keep}} still fine' + sig( 'K', 9 ), null, true );
    assert.strictEqual( kept.label, 'contested' );
    assert.strictEqual( kept.o, 1 );
} );

test( 'votes from blocked accounts: whose, why, and where the nomination stands without them', function () {
    var lines = [];
    for ( var i = 0; i < 6; i++ ) lines.push( '*{{Support}}' + sig( 'U' + i, 2 ) );
    lines.push( '*{{Support}}' + sig( 'The NMI User', 2 ) );
    for ( var j = 0; j < 3; j++ ) lines.push( '*{{Oppose}} crop' + sig( 'O' + j, 3 ) );
    var wt = NOM_INFO + lines.join( '\n' );
    var block = lib.Count.sockBlockOf( { name: 'The NMI User', blockid: 1, blockedby: 'Yann',
        blockedtimestamp: '2026-10-30T20:04:36Z', blockreason: 'Abusing multiple accounts', blockpartial: false } );
    var b = lib.Count.blockedVotes( wt, null, false, { 'The NMI User': block, U0: null } );
    assert.deepStrictEqual( b.votes.map( function ( v ) { return v.signer; } ), [ 'The NMI User' ] );
    assert.deepStrictEqual( b.without, { support: 6, oppose: 3, neutral: 0 } );
    assert.strictEqual( lib.report.blockedVotesText( b, false ),
        'The NMI User (support): blocked for abusing multiple accounts by Yann on 2026-10-30.\n' +
        'Without it: 6 supports, 3 opposes, which needs 1 more support.\n' +
        'Whether such votes count is for the closer to decide.' );
    // A block for anything else says nothing about a vote cast before it.
    assert.strictEqual( lib.Count.sockBlockOf( { name: 'X', blockid: 2, blockreason: 'Vandalism' } ), null );
} );

test( 'the vote report quotes the corpus its tables were computed on, and the tables are well formed', function () {
    // Recomputed on 5 November 2026 over 2,872 closed nominations. A later
    // update that changes the tables and not the sentences, or the other way
    // round, would make the report state figures it was not computed on.
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    var said = ( src.match( /(?:Compared with|stands against|over) (\d{1,3}(?:,\d{3})+) closed (?:nominations|ones)/g ) || [] )
        .map( function ( m ) { return m.match( /\d{1,3}(?:,\d{3})+/ )[ 0 ]; } );
    assert.ok( said.length >= 3, said.join( ' ' ) );
    said.forEach( function ( n ) { assert.strictEqual( n, said[ 0 ], 'the corpus is quoted as ' + said.join( ' / ' ) ); } );
    var outcome = src.slice( src.indexOf( 'var OUTCOME = {' ), src.indexOf( '};', src.indexOf( 'var OUTCOME = {' ) ) );
    var cells = outcome.match( /'(\d{3})': (\d+)/g ) || [];
    assert.ok( cells.length >= 25, cells.length + ' cells' );
    cells.forEach( function ( c ) {
        var m = c.match( /'([0-3])([0-3])([01])': (\d+)/ );
        assert.ok( m && +m[ 4 ] <= 100, c );
    } );
    var pctl = JSON.parse( src.match( /var SUPPORT_PCTL = (\[[^;]+\]);/ )[ 1 ] );
    pctl.forEach( function ( p, i ) {
        if ( i ) assert.ok( p[ 0 ] > pctl[ i - 1 ][ 0 ] && p[ 1 ] >= pctl[ i - 1 ][ 1 ], 'SUPPORT_PCTL rises' );
    } );
} );

test( 'the toolbar, the timeline and the report read votes through Count only', function () {
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    assert.strictEqual( src.indexOf( 'REPORT_VOTE_RE' ), -1, 'the report\'s own vote reading is gone' );
    assert.strictEqual( src.indexOf( 'REPORT_USER_RE' ), -1, 'and its first-link signer' );
    [ 'tallyVotes: function', 'voteTimeline: function', 'function reportVotes(' ].forEach( function ( head ) {
        var at = src.indexOf( head );
        assert.ok( at > 0, head );
        assert.ok( /Count\.(tally|counted)\(/.test( src.slice( at, at + 900 ) ), head + ' does not use Count' );
    } );
} );

/* ---------------- who may vote ---------------- */
group( 'Eligibility, the rule as the closer applies it' );

test( 'REGRESSION: edits on user and talk pages no longer make an account eligible', function () {
    // The old check read the whole edit count, so an account with 120 edits,
    // most of them on its own user page, was offered the vote buttons and
    // fpc-archiver.js struck its vote at the close.
    var E = lib.Eligibility, now = Date.parse( '2026-11-04T12:00:00Z' );
    var reg = Date.parse( '2026-06-03T08:00:00Z' );
    assert.strictEqual( E.decide( { registration: reg, editcount: 120, eligibleSince: null, qualifying: 32 }, now ).eligible, false );
    var d = E.decide( { registration: reg, editcount: 120, eligibleSince: Date.parse( '2026-09-08T09:57:53Z' ), qualifying: 100 }, now );
    assert.strictEqual( d.eligible, true );
    assert.strictEqual( d.qualifying, 100 );
    assert.strictEqual( Math.round( d.ageDays ), 154 );
    // Not yet: the hundredth such edit came, the tenth day has not.
    assert.strictEqual( E.decide( { registration: now - 3 * 86400000, editcount: 300,
        eligibleSince: now + 7 * 86400000 }, now ).eligible, false );
    // A thousand edits and a year: taken as eligible without counting.
    assert.strictEqual( E.decide( { registration: Date.parse( '2014-02-13T03:02:07Z' ), editcount: 60125 }, now ).eligible, true );
} );

test( 'the vote buttons are gated on edits outside user and talk pages, read once per account', function () {
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    var start = src.indexOf( 'var userInfoPromise = ' );
    var body = src.slice( start, src.indexOf( 'var ctx = {', start ) );
    assert.ok( start > 0, 'userInfoPromise not found' );
    assert.ok( /list: 'usercontribs'/.test( body ) && /ucdir: 'newer'/.test( body ), 'the edits are read oldest first' );
    assert.ok( /ucnamespace: Eligibility\.qualifyingNamespaces\(/.test( body ), 'only the namespaces the rule counts' );
    assert.ok( /localStorage\.setItem\( eligibleKey/.test( body ), 'the moment it qualified is kept' );
    assert.ok( /Eligibility\.decide\(/.test( body ) && !/editcount >= ELIGIBLE_EDITS/.test( body ),
        'eligibility is decided by Eligibility, not by the whole edit count' );
} );

/* ---------------- the More list and the information box on the page ---------------- */
group( 'More list and information box' );

// Cuts a function declared at the top of the script's closure out of the
// source and builds it with the names it uses handed in, so the real code
// runs here against a small stand-in for the page.
function voterFunction( name, scope ) {
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    var start = src.indexOf( '\n    function ' + name + '( ' );
    assert.ok( start > 0, name + ' not found' );
    var end = src.indexOf( '\n    }\n', start );
    var names = Object.keys( scope );
    var make = Function.apply( null, names.concat( src.slice( start, end + 6 ) + '\nreturn ' + name + ';' ) );
    return make.apply( null, names.map( function ( k ) { return scope[ k ]; } ) );
}

// Just enough of a page for those functions. Elements hold children,
// classes, styles, attributes and listeners, a test gives them their boxes,
// and animation frames run when the test says so. With popovers, elements
// can be shown in the top layer as in a current browser, which closes a
// popover taken out of the page and refuses to hide one that is not in it.
function fakePage( popovers ) {
    var frames = {}, nextFrame = 1, doc;
    function El( tag ) {
        var el = this;
        el.tagName = tag.toUpperCase();
        el.children = [];
        el.parentNode = null;
        el.style = {};
        el.dataset = {};
        el.attrs = {};
        el.on = {};
        el.className = '';
        el.classList = {
            contains: function ( c ) { return el.className.split( ' ' ).indexOf( c ) >= 0; },
            add: function ( c ) { if ( !el.classList.contains( c ) ) el.className = ( el.className + ' ' + c ).trim(); },
            remove: function ( c ) { el.className = el.className.split( ' ' ).filter( function ( x ) { return x !== c; } ).join( ' ' ); },
            toggle: function ( c ) {
                if ( el.classList.contains( c ) ) { el.classList.remove( c ); return false; }
                el.classList.add( c );
                return true;
            }
        };
    }
    El.prototype.appendChild = function ( c ) {
        if ( c.parentNode ) c.parentNode.removeChild( c );
        c.parentNode = this;
        this.children.push( c );
        return c;
    };
    El.prototype.removeChild = function ( c ) {
        this.children.splice( this.children.indexOf( c ), 1 );
        c.parentNode = null;
        ( function shut( n ) { n.popoverOpen = false; n.children.forEach( shut ); }( c ) );
        return c;
    };
    El.prototype.remove = function () { if ( this.parentNode ) this.parentNode.removeChild( this ); };
    El.prototype.contains = function ( n ) { for ( ; n; n = n.parentNode ) { if ( n === this ) return true; } return false; };
    El.prototype.setAttribute = function ( k, v ) { this.attrs[ k ] = String( v ); };
    El.prototype.addEventListener = function ( t, fn ) { ( this.on[ t ] = this.on[ t ] || [] ).push( fn ); };
    El.prototype.removeEventListener = function ( t, fn ) {
        var l = this.on[ t ] || [];
        if ( l.indexOf( fn ) >= 0 ) l.splice( l.indexOf( fn ), 1 );
    };
    El.prototype.fire = function ( t, props ) {
        var ev = { type: t, target: this, preventDefault: function () {}, stopPropagation: function () {} };
        Object.keys( props || {} ).forEach( function ( k ) { ev[ k ] = props[ k ]; } );
        ( this.on[ t ] || [] ).slice().forEach( function ( fn ) { fn( ev ); } );
    };
    El.prototype.closest = function () { return null; };
    El.prototype.getBoundingClientRect = function () { return this.rect; };
    if ( popovers ) {
        El.prototype.showPopover = function () { this.popoverOpen = true; };
        El.prototype.hidePopover = function () {
            if ( !doc.contains( this ) ) throw new Error( 'InvalidStateError, the popover is not in the page' );
            this.popoverOpen = false;
        };
        El.prototype.matches = function ( sel ) { return sel === ':popover-open' && !!this.popoverOpen; };
    }
    doc = new El( '#document' );
    doc.body = doc.appendChild( new El( 'body' ) );
    doc.createElement = function ( t ) { return new El( t ); };
    return {
        El: El,
        document: doc,
        requestAnimationFrame: function ( fn ) { frames[ nextFrame ] = fn; return nextFrame++; },
        cancelAnimationFrame: function ( id ) { delete frames[ id ]; },
        frame: function () {
            var due = frames;
            frames = {};
            Object.keys( due ).forEach( function ( k ) { due[ k ](); } );
        },
        pending: function () { return Object.keys( frames ).length; }
    };
}

function moreList( page, scrolled ) {
    var build = voterFunction( 'buildMoreDropdown', {
        document: page.document,
        window: scrolled || { pageXOffset: 0, pageYOffset: 0 },
        requestAnimationFrame: page.requestAnimationFrame,
        cancelAnimationFrame: page.cancelAnimationFrame,
        CRITIQUE_TAGS: [],
        openPanel: function () {}
    } );
    var widget = page.document.body.appendChild( new page.El( 'div' ) );
    build( {}, widget, { nomPage: 'Commons:Featured picture candidates/File:Nom.jpg' },
        [ { label: 'Comment', role: 'any' } ], [ { label: 'Comment' } ] );
    var wrap = widget.children[ 0 ];
    var m = { widget: widget, wrap: wrap, btn: wrap.children[ 0 ], menu: wrap.children[ 1 ] };
    m.btn.rect = { top: 500, bottom: 524, left: 300, right: 380 };
    return m;
}

function presses( page ) { return ( page.document.on.mousedown || [] ).length; }

test( 'the More list opens in the top layer under its button, in page coordinates, above the information box of the next nomination', function () {
    var page = fakePage( true );
    var m = moreList( page, { pageXOffset: 20, pageYOffset: 1000 } );
    assert.strictEqual( m.menu.attrs.popover, 'manual', 'a popover the script opens and closes itself' );
    m.btn.fire( 'click' );
    assert.ok( m.menu.popoverOpen, 'opening it puts it in the top layer' );
    assert.ok( m.wrap.classList.contains( 'open' ) );
    assert.strictEqual( m.menu.style.top, '1527px', 'just under its button, where the page has it' );
    assert.strictEqual( m.menu.style.left, '320px' );
    // The image above grows with the list open, and the toolbar moves down.
    m.btn.rect = { top: 600, bottom: 624, left: 300, right: 380 };
    page.frame();
    assert.strictEqual( m.menu.style.top, '1627px', 'it follows its button' );
    page.document.fire( 'mousedown', { target: page.document.body } );
    assert.ok( !m.menu.popoverOpen && !m.wrap.classList.contains( 'open' ), 'a press elsewhere closes it' );
    assert.strictEqual( page.pending(), 0, 'it stops following the button' );
    assert.strictEqual( presses( page ), 0, 'and stops listening for presses' );
    m.btn.fire( 'click' );
    m.btn.fire( 'click' );
    assert.ok( !m.menu.popoverOpen && !m.wrap.classList.contains( 'open' ), 'its own button closes it again' );
    assert.strictEqual( page.pending(), 0 );
    assert.strictEqual( presses( page ), 0 );
} );

test( 'an open More list whose toolbar a refresh took away closes, without hiding a popover the browser already closed', function () {
    var page = fakePage( true );
    var m = moreList( page );
    m.btn.fire( 'click' );
    m.widget.remove();
    // The stand-in, like a browser, refuses to hide a popover out of the page.
    page.frame();
    assert.ok( !m.wrap.classList.contains( 'open' ), 'it is closed' );
    assert.strictEqual( page.pending(), 0, 'nothing runs on every frame any more' );
    assert.strictEqual( presses( page ), 0 );
} );

test( 'an open More list whose button was taken away closes instead of going to the top of the page', function () {
    var page = fakePage( true );
    var m = moreList( page );
    m.btn.fire( 'click' );
    // A new set of buttons takes the old button away. Out of the page, it
    // reports a box at the corner.
    m.btn.remove();
    m.btn.rect = { top: 0, bottom: 0, left: 0, right: 0 };
    page.frame();
    assert.ok( !m.menu.popoverOpen && !m.wrap.classList.contains( 'open' ), 'it is closed' );
    assert.strictEqual( m.menu.style.top, '527px', 'and stayed where it was' );
    assert.strictEqual( page.pending(), 0 );
} );

test( 'a More list the browser closed by itself, as when its toolbar is moved, is closed for the script too', function () {
    var page = fakePage( true );
    var m = moreList( page );
    m.btn.fire( 'click' );
    var parent = m.widget.parentNode;
    m.widget.remove();
    parent.appendChild( m.widget );
    page.frame();
    assert.ok( !m.wrap.classList.contains( 'open' ), 'its state follows the browser' );
    assert.strictEqual( page.pending(), 0 );
    m.btn.fire( 'click' );
    assert.ok( m.menu.popoverOpen, 'and one click opens it again' );
} );

test( 'the More list closes when focus moves on to something outside it, and only then', function () {
    var page = fakePage( true );
    var m = moreList( page );
    m.btn.fire( 'click' );
    m.wrap.fire( 'focusout', { relatedTarget: m.menu.children[ 0 ] } );
    assert.ok( m.menu.popoverOpen, 'moving to one of its items keeps it open' );
    m.wrap.fire( 'focusout', { relatedTarget: null } );
    assert.ok( m.menu.popoverOpen, 'a press on something that takes no focus is left to the press handler' );
    var next = page.document.body.appendChild( new page.El( 'button' ) );
    m.wrap.fire( 'focusout', { relatedTarget: next } );
    assert.ok( !m.menu.popoverOpen && !m.wrap.classList.contains( 'open' ), 'tabbing out of it closes it' );
    assert.strictEqual( page.pending(), 0 );
} );

test( 'in a browser without popovers the More list opens in place, as before', function () {
    var page = fakePage( false );
    var m = moreList( page );
    assert.ok( !( 'popover' in m.menu.attrs ), 'no popover attribute' );
    m.btn.fire( 'click' );
    assert.ok( m.wrap.classList.contains( 'open' ), 'the class shows it under the button' );
    assert.strictEqual( m.menu.style.top, undefined, 'nothing places it from the script' );
    assert.strictEqual( page.pending(), 0 );
    page.document.fire( 'mousedown', { target: page.document.body } );
    assert.ok( !m.wrap.classList.contains( 'open' ), 'a press elsewhere closes it' );
} );

test( 'the More list in the top layer keeps to the page, and new buttons take the old list away', function () {
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    assert.ok( src.indexOf( "'.fpc-voter-more-menu:popover-open { display:block; position:absolute; inset:auto; margin:0; }'," ) > 0,
        'in page coordinates, so the page grows to show all of it' );
    assert.ok( src.indexOf( "widget.querySelectorAll( '.fpc-voter-btn, .fpc-voter-more-wrap, .fpc-voter-already," ) > 0,
        'applyContext removes the wrap of the old list with the old buttons' );
} );

// The nomination's image as MediaWiki renders it, 320 by 480, in a figure,
// and the information box beside it, whose height a test sets.
function boxPage( animate ) {
    var page = fakePage( false );
    var clock = 0, boxHeight = { value: 834 }, onPage = [];
    Object.defineProperty( page.El.prototype, 'offsetHeight', { configurable: true, get: function () { return boxHeight.value; } } );
    page.document.querySelectorAll = function ( sel ) {
        if ( /exif-side/.test( sel ) ) {
            return page.document.body.children.filter( function ( c ) { return /exif-side/.test( c.className ); } );
        }
        return onPage.filter( function ( i ) { return page.document.body.contains( i ); } );
    };
    function image( loaded ) {
        var i = new page.El( 'img' );
        i.src = i.currentSrc = 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0e/Nom.jpg/330px-Nom.jpg';
        i.complete = loaded;
        i.naturalWidth = loaded ? 3000 : 0;
        i.style.width = '';
        i.style.height = '';
        Object.defineProperty( i, 'offsetWidth', { get: function () { return parseFloat( i.style.width ) || 320; } } );
        Object.defineProperty( i, 'offsetHeight', { get: function () { return parseFloat( i.style.height ) || 480; } } );
        i.getBoundingClientRect = function () { return { top: 100, left: 40, right: 40 + i.offsetWidth, bottom: 100 + i.offsetHeight }; };
        i.closest = function ( sel ) {
            return /figure/.test( sel ) && i.parentNode && i.parentNode.tagName === 'FIGURE' ? i.parentNode : null;
        };
        onPage.push( i );
        return i;
    }
    var section = page.document.body.appendChild( new page.El( 'div' ) );
    function place( img ) {
        var f = new page.El( 'figure' );
        f.style.minHeight = '';
        f.style.minWidth = '';
        f.appendChild( img );
        section.appendChild( f );
        return img;
    }
    var attach = voterFunction( 'attachAsideToImage', {
        document: page.document,
        window: { scrollX: 0, scrollY: 0, matchMedia: function () { return { matches: false }; }, performance: { now: function () { return clock; } } },
        requestAnimationFrame: page.requestAnimationFrame,
        cancelAnimationFrame: page.cancelAnimationFrame,
        prefs: { showInfoBox: true, animate: !!animate },
        buildExifSummary: function () { return 'EXIF'; },
        triggerGeocodeForElement: function () {},
        triggerAuthorFpCount: function () {},
        resolveCameraLinkInside: function () {},
        mountDeepInspectButton: function () {}
    } );
    return {
        page: page, image: image, place: place, boxHeight: boxHeight,
        attach: function ( img ) { attach( img, { width: 3000, height: 4500 }, 'File:Nom.jpg', '' ); },
        // A refresh brings fresh HTML for the same picture.
        rerender: function ( old, next ) { section.removeChild( old.parentNode ); return place( next ); },
        tick: function ( ms ) { clock += ms || 0; page.frame(); },
        box: function () { return page.document.querySelectorAll( '.fpc-archiver-exif-side' )[ 0 ]; }
    };
}

test( 'an image a refresh puts back is grown to its information box again, so the box covers no vote', function () {
    var p = boxPage( false );
    var first = p.place( p.image( true ) );
    p.attach( first );
    assert.strictEqual( first.style.height, '834px', 'the image is grown to the height of its box' );
    assert.strictEqual( first.parentNode.style.minHeight, '834px', 'and its figure with it' );
    var second = p.rerender( first, p.image( true ) );
    p.tick();
    assert.strictEqual( second.style.height, '834px', 'the new image is grown to the box as well' );
    assert.strictEqual( second.style.width, '556px', 'keeping its shape' );
    assert.strictEqual( second.parentNode.style.minHeight, '834px', 'and so is its figure' );
    p.tick();
    assert.strictEqual( p.box().style.left, ( 40 + 556 + 8 ) + 'px', 'the box stays beside it' );
    p.box()._cleanup();
    assert.strictEqual( second.style.height, '', 'taking the box away gives the image its own size back' );
    assert.strictEqual( second.parentNode.style.minHeight, '', 'and its figure too' );
    assert.strictEqual( p.page.pending(), 0 );
} );

test( 'with animations on, an image a refresh puts back grows to its information box', function () {
    var p = boxPage( true );
    var first = p.place( p.image( true ) );
    p.attach( first );
    p.tick( 400 );
    p.tick();
    assert.strictEqual( first.style.height, '834px' );
    assert.strictEqual( p.box().style.opacity, '1', 'the box shows once the image has grown' );
    var second = p.rerender( first, p.image( true ) );
    p.tick();
    p.tick( 200 );
    var mid = parseFloat( second.style.height );
    assert.ok( mid > 480 && mid < 834, 'it is growing, ' + second.style.height );
    p.tick( 200 );
    assert.strictEqual( second.style.height, '834px', 'and ends as tall as the box' );
} );

test( 'an image a refresh puts back before it has loaded is grown at once, from the size of the first', function () {
    var p = boxPage( false );
    var first = p.place( p.image( true ) );
    p.attach( first );
    var second = p.rerender( first, p.image( false ) );
    p.tick();
    assert.strictEqual( second.style.height, '834px', 'the votes are not covered while it loads' );
    second.complete = true;
    second.naturalWidth = 3000;
    second.fire( 'load' );
    p.tick();
    assert.strictEqual( second.style.height, '834px', 'and it keeps that size once loaded' );
    p.boxHeight.value = 700;
    p.tick();
    assert.strictEqual( second.style.height, '700px', 'its load did not take the grown size for its own' );
} );

test( 'when neither image had loaded, the one a refresh puts back is grown once it loads', function () {
    var p = boxPage( false );
    var first = p.place( p.image( false ) );
    p.attach( first );
    var second = p.rerender( first, p.image( false ) );
    p.tick();
    assert.strictEqual( second.style.height, '', 'its size is not known yet' );
    second.complete = true;
    second.naturalWidth = 3000;
    second.fire( 'load' );
    p.tick();
    assert.strictEqual( second.style.height, '834px', 'it is grown to the box once loaded' );
} );

test( 'an image that comes back already grown is measured at its own size, not stuck at the grown one', function () {
    var p = boxPage( false );
    var first = p.place( p.image( true ) );
    p.attach( first );
    // A copy of the grown node, inline sizes and all.
    var copy = p.image( true );
    copy.style.width = '556px';
    copy.style.height = '834px';
    var second = p.rerender( first, copy );
    second.parentNode.style.minHeight = '834px';
    p.tick();
    p.boxHeight.value = 700;
    p.tick();
    assert.strictEqual( second.style.height, '700px', 'it follows a box that got shorter' );
    p.box()._cleanup();
    assert.strictEqual( second.style.height, '', 'and gets its own size back when the box goes' );
    assert.strictEqual( second.parentNode.style.minHeight, '' );
} );

test( 'an old image that finishes loading after a refresh does not measure the grown new one', function () {
    var p = boxPage( false );
    var first = p.place( p.image( false ) );
    p.attach( first );
    var second = p.rerender( first, p.image( true ) );
    p.tick();
    assert.strictEqual( second.style.height, '834px' );
    first.complete = true;
    first.naturalWidth = 3000;
    first.fire( 'load' );
    p.boxHeight.value = 700;
    p.tick();
    assert.strictEqual( second.style.height, '700px', 'a shorter box still gets an image as tall as itself' );
} );

// A page as wide as a window, and boxes 560 px wide, as the side placement
// measures them.
function narrowBoxPage( windowWidth ) {
    var p = boxPage( false );
    p.page.document.documentElement = { clientWidth: windowWidth };
    p.page.El.prototype.insertBefore = function ( c, ref ) {
        if ( c.parentNode ) c.parentNode.removeChild( c );
        c.parentNode = this;
        var i = ref ? this.children.indexOf( ref ) : -1;
        if ( i < 0 ) this.children.push( c );
        else this.children.splice( i, 0, c );
        return c;
    };
    Object.defineProperty( p.page.El.prototype, 'offsetWidth', { configurable: true, get: function () { return 560; } } );
    return p;
}

test( 'a box with no room beside its image goes under it, and the image keeps its own size', function () {
    // Seen at a window 1054 px wide: the image grown to 556 px from 40 px,
    // then 8 px, then a box 560 px wide, ends at 1164 px.
    var p = narrowBoxPage( 1054 );
    var img = p.place( p.image( true ) );
    var figure = img.parentNode;
    p.attach( img );
    assert.strictEqual( p.box(), undefined, 'no box beside the image' );
    var after = figure.parentNode.children[ figure.parentNode.children.indexOf( figure ) + 1 ];
    assert.ok( after && after.className === 'fpc-archiver-exif-below', 'the box is right under the image' );
    assert.strictEqual( img.style.height, '', 'the image is not grown to the box' );
    assert.strictEqual( figure.style.minHeight, '', 'nor its figure' );
    p.tick();
    p.tick();
    assert.strictEqual( p.page.pending(), 0, 'nothing keeps placing the old box' );
} );

test( 'a box with room beside its image stays there', function () {
    var p = narrowBoxPage( 1400 );
    var img = p.place( p.image( true ) );
    p.attach( img );
    assert.ok( p.box(), 'the box is beside the image' );
    assert.strictEqual( img.style.height, '834px', 'which is grown to it' );
    p.box()._cleanup();
} );

test( 'Edit my vote is offered beside Already voted on a nomination of one picture too', function () {
    // The documentation said so and only nominations with alternatives had it.
    var src = fs.readFileSync( path.join( __dirname, '..', 'src', 'fpc-voter.js' ), 'utf8' );
    var at = src.indexOf( "appendBadge( widget, 'Already voted: '" );
    assert.ok( at > 0, 'the badge of a nomination of one picture' );
    var branch = src.slice( at, src.indexOf( '} else {', at ) );
    assert.ok( branch.indexOf( 'appendEditVoteButton( ctx, widget );' ) > 0, 'has the button next to it' );
} );

/* ---------------- summary ---------------- */
console.log( '\n' + ( fail === 0 ? '✅ ALL PASS' : '❌ FAIL' ) + ', ' + pass + ' passed, ' + fail + ' failed' );
process.exit( fail === 0 ? 0 : 1 );
