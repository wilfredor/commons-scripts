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

/* ---------------- summary ---------------- */
console.log( '\n' + ( fail === 0 ? '✅ ALL PASS' : '❌ FAIL' ) + ', ' + pass + ' passed, ' + fail + ' failed' );
process.exit( fail === 0 ? 0 : 1 );
