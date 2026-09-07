/*
 * Node test harness for the pure QIC/VIC logic in commons-nominator.js.
 *
 * The script is a browser IIFE that bails on a page guard before any DOM work.
 * We stub just enough of mw/document for it to run past the guard and DECLARE
 * its functions (mw.loader.using().done() is a no-op so setupNominateButtons
 * never fires), then inject a test-only module.exports of the pure helpers and
 * exercise them against trimmed REAL candidate-list fixtures fetched from
 * Commons (commons-nominator-qic-sample.txt / -vic-sample.txt).
 *
 *   node commons-nominator.test.js
 */
const fs = require( 'fs' );
const path = require( 'path' );
const DIR = __dirname;
const SRC = path.join( __dirname, '..', 'src' );

global.window = global;
global.MutationObserver = function () { this.observe = function () {}; this.disconnect = function () {}; };
global.document = {
    getElementById: () => null,
    createElement: () => ( { style: {}, classList: { add() {} }, appendChild() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, setAttribute() {} } ),
    head: { appendChild() {} },
    body: { appendChild() {}, contains: () => false },
    addEventListener() {}
};
global.mw = {
    config: { get: ( k ) => k === 'wgNamespaceNumber' ? 6 : k === 'wgPageName' ? 'File:Test.jpg' : k === 'wgUserName' ? 'Tester' : '' },
    loader: { using: () => ( { done: function () { return this; } } ) },
    util: { addPortletLink: () => null },
    Api: function () {}
};

let src = fs.readFileSync( path.join( SRC, 'commons-nominator.js' ), 'utf8' );
const exportLine = '\nif (typeof module !== "undefined" && module.exports) { module.exports = { buildQicLine, buildVicSubpage, qicTodayHeadingText, qicTodayHeadingRe, firstTemplateParam1, fragmentHasUser, countQicNomsToday, qicAlreadyNominated, vicAlreadyNominated, canonUser, sanitizeWikiField, computeOwnWork, parseAuthorField, withoutQi, featuredCategory }; }\n';
src = src.replace( /\n\}\(\) \);\s*$/, exportLine + '\n}() );\n' );
const tmp = path.join( require( 'os' ).tmpdir(), 'cn_export_' + process.pid + '.js' );
fs.writeFileSync( tmp, src );
const M = require( tmp );

const qicList = fs.readFileSync( path.join( DIR, 'commons-nominator-qic-sample.txt' ), 'utf8' );
const vicList = fs.readFileSync( path.join( DIR, 'commons-nominator-vic-sample.txt' ), 'utf8' );

let pass = 0, fail = 0;
function ok( name, cond, extra ) { if ( cond ) { pass++; console.log( '  ✓ ' + name ); } else { fail++; console.log( '  ✗ ' + name + ( extra ? '  >> ' + extra : '' ) ); } }

console.log( 'QIC param-1 (nominator) extraction' );
const reviewerLine = 'File:Moscow_-_Troitskaya_Tower.jpg|{{/Promotion|Troitskaya Tower --[[User:Юрий Д.К.|Юрий Д.К.]] 21:45, 12 June 2026 (UTC)|<br />{{s}} Good quality. --[[User:Lmbuga|Lmbuga]] 23:20, 12 June 2026 (UTC)}}';
const p1 = M.firstTemplateParam1( reviewerLine );
ok( 'param1 stops at the nominator, excludes the reviewer note', /Юрий/.test( p1 ) && !/Good quality/.test( p1 ), JSON.stringify( p1 ) );
ok( 'nominator detected in param1', M.fragmentHasUser( p1, M.canonUser( 'Юрий Д.К.' ) ) === true );
ok( 'reviewer (param2) NOT counted as nominator', M.fragmentHasUser( p1, M.canonUser( 'Lmbuga' ) ) === false );

console.log( 'QIC daily count vs real section relabelled to today' );
const today = M.qicTodayHeadingText();
ok( 'today heading format "Month D, YYYY"', /^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test( today ), today );
const jun12 = qicList.slice( qicList.indexOf( '== June 12, 2026 ==' ), qicList.indexOf( '== June 11, 2026 ==' ) );
const todayWt = jun12.replace( '== June 12, 2026 ==', '== ' + today + ' ==' );
const lmbugaTotal = ( todayWt.match( /User:Lmbuga/g ) || [] ).length;
const lmbugaCount = M.countQicNomsToday( todayWt, 'Lmbuga' );
// Lmbuga is BOTH nominator (5) and reviewer (the rest) in this section.
ok( 'Lmbuga counts 5 nominations (param 1), not all ' + lmbugaTotal + ' mentions', lmbugaCount === 5, 'got ' + lmbugaCount );
ok( 'Юрий Д.К. (nominator) counts > 0', M.countQicNomsToday( todayWt, 'Юрий Д.К.' ) > 0 );

// A withdrawn-same-day nom keeps the nominator sig in param 1 and must still
// count toward the 5/day budget; a reviewer-only sig in param 2 must not.
const withdrawnSection = '== ' + today + ' ==\n<gallery>\n' +
  'File:A.jpg|{{/Withdrawn|My nom --[[User:Tester|Tester]] 10:00, 1 January 2026 (UTC) |}}\n' +
  'File:B.jpg|{{/Promotion|Other --[[User:Someone|Someone]] 09:00, 1 January 2026 (UTC)|{{s}} ok --[[User:Tester|Tester]] 11:00, 1 January 2026 (UTC)}}\n' +
  '</gallery>\n';
ok( 'counts {{/Withdrawn}} nomination, ignores reviewer-only sig', M.countQicNomsToday( withdrawnSection, 'Tester' ) === 1, 'got ' + M.countQicNomsToday( withdrawnSection, 'Tester' ) );

// A hand-spaced "==Date==" heading must still be found (else the cap reads 0).
const tightSection = '==' + today + '==\n<gallery>\n' +
  'File:A.jpg|{{/Nomination|x --[[User:Tester|Tester]] 10:00, 1 January 2026 (UTC) |}}\n</gallery>\n';
ok( 'whitespace-tolerant heading match (no spaces around date)', M.countQicNomsToday( tightSection, 'Tester' ) === 1, 'got ' + M.countQicNomsToday( tightSection, 'Tester' ) );

console.log( 'QIC already-nominated / line building' );
ok( 'detects an existing nomination', M.qicAlreadyNominated( qicList, 'File:2026. Busto de García Sabell nos Xardíns da Rúa García Sabell-3.jpg' ) === true );
ok( 'false for a not-nominated file', M.qicAlreadyNominated( qicList, 'File:Definitely Not Listed 12345.jpg' ) === false );
// buildQicLine signs CLIENT-SIDE ("--[[User:X|X]] <UTC timestamp>") since
// 2026-07-16, the candidate-list text= edit's PST did not expand ~~~~.
ok( 'builds canonical line with a client-side [[User:X]] signature + UTC timestamp',
    /^File:My great photo\.jpg\|\{\{\/Nomination\|A bell tower in Spain --\[\[User:Wilfredor\|Wilfredor\]\] \d{1,2}:\d{2}, \d{1,2} [A-Z][a-z]+ \d{4} \(UTC\) \|\}\}$/.test(
        M.buildQicLine( 'File:My great photo.jpg', 'A bell tower in Spain', 'Wilfredor' ) ),
    M.buildQicLine( 'File:My great photo.jpg', 'A bell tower in Spain', 'Wilfredor' ) );
ok( 'empty description falls back to filename', /\{\{\/Nomination\|My great photo /.test( M.buildQicLine( 'File:My great photo.jpg', '' ) ) );

console.log( 'QIC own-work eligibility guard' );
ok( 'own: |Author=[[User:Tester]] link',
    M.computeOwnWork( '{{Information|Author=[[User:Tester|Tester]]|Source={{own}}}}', 'Tester', 'Tester' ).isOwn === true );
ok( 'own: {{u|Tester}} credit (uploader differs)',
    M.computeOwnWork( '{{Information|Author={{u|Tester}}}}', 'Someone', 'Tester' ).isOwn === true );
ok( 'own: {{own}} marker + I am the uploader (plain-name author)',
    M.computeOwnWork( '{{Information|Author=Tester Real Name|Source={{own}}}}', 'Tester', 'Tester' ).isOwn === true );
ok( 'own: {{self}} license + I am the uploader',
    M.computeOwnWork( '{{self|cc-by-sa-4.0|author=Tester}}', 'Tester', 'Tester' ).isOwn === true );
ok( 'own: author link case/underscore-normalised',
    M.computeOwnWork( '{{Information|Author=[[User:tester|t]]}}', 'X', 'Tester' ).isOwn === true );
ok( 'own: {{Creator:Wilfredo Rafael Rodriguez Hernandez}} → Wilfredor',
    M.computeOwnWork( '{{Information|Author={{Creator:Wilfredo Rafael Rodriguez Hernandez}}}}', 'SomeUploader', 'Wilfredor' ).isOwn === true );
ok( 'NOT own: another user\'s own work (author + uploader both someone else)',
    M.computeOwnWork( '{{Information|Author=[[User:Poco a poco|Poco]]|Source={{own}}}}', 'Poco a poco', 'Tester' ).isOwn === false );
ok( 'NOT own: {{own}} marker but the uploader is not me',
    M.computeOwnWork( '{{Information|Author=Someone|Source={{own}}}}', 'Poco a poco', 'Tester' ).isOwn === false );
ok( 'NOT own: public-domain / third party (no user author, no own marker)',
    M.computeOwnWork( '{{Information|Author=Vincent van Gogh|Source=Museum}}{{PD-old}}', 'Uploader', 'Tester' ).isOwn === false );
ok( 'NOT own: another Wikimedian named in the Author link',
    M.computeOwnWork( '{{Information|Author=[[User:Charlesjsharp|Charles]]}}', 'Charlesjsharp', 'Tester' ).isOwn === false );
ok( 'NOT own: empty wikitext / unknown', M.computeOwnWork( '', null, 'Tester' ).isOwn === false );
ok( 'own verdict carries author + uploader for the reason message',
    ( function () { var v = M.computeOwnWork( '{{Information|Author=[[User:Poco a poco|Poco]]}}', 'Poco a poco', 'Tester' ); return v.author.username === 'Poco a poco' && v.uploader === 'Poco a poco'; } )() );
ok( 'parseAuthorField resolves a [[User:X]] author', M.parseAuthorField( '|Author=[[User:Foo|Foo]]' ).username === 'Foo' );
ok( 'parseAuthorField returns null username for a plain name', M.parseAuthorField( '|Author=Jane Roe' ).username === null );

console.log( 'free-text sanitisation (wiki-injection guard)' );
ok( 'top-level pipe -> {{!}}', M.sanitizeWikiField( 'a | b' ).value === 'a {{!}} b' );
ok( 'pipe inside [[link]] preserved', M.sanitizeWikiField( '[[:Category:X|caption]]' ).value === '[[:Category:X|caption]]' );
ok( 'balanced {{c|x}} template preserved', M.sanitizeWikiField( '{{c|x}}' ).ok === true && M.sanitizeWikiField( '{{c|x}}' ).value === '{{c|x}}' );
ok( 'unbalanced "}}" rejected (cannot close outer template)', M.sanitizeWikiField( 'sunset over the bay }}' ).ok === false );
ok( 'unbalanced "{{" rejected', M.sanitizeWikiField( 'a {{tl' ).ok === false );
ok( 'unbalanced "]]" rejected', M.sanitizeWikiField( 'a ]] b' ).ok === false );
// A sanitised description must keep the nominator sig in param 1 so the cap still counts it.
const sanitized = M.sanitizeWikiField( 'a | b' ).value;
const builtLine = M.buildQicLine( 'File:X.jpg', sanitized, 'Wilfredor' );
ok( 'sanitised desc keeps the nominator signature in param 1',
    /\[\[User:Wilfredor\|Wilfredor\]\]/.test( M.firstTemplateParam1( builtLine ) ), M.firstTemplateParam1( builtLine ) );

console.log( 'VIC subpage + list' );
const vic = M.buildVicSubpage( '[[:Category:Foo|A short caption]]', 'because it is the best', 'portrait' );
ok( 'noinclude/includeonly switch present', vic.includes( '{{VIC</noinclude><includeonly>{{VIC-thumb</includeonly>' ) );
ok( 'subst SUBPAGENAME heading', vic.startsWith( '<noinclude>=== {{subst:SUBPAGENAME}} ===' ) );
ok( 'subst VI-time date', vic.includes( '|date={{subst:VI-time}}' ) );
ok( '3-tilde nominator', vic.includes( '|nominator=~~~\n' ) );
ok( 'scope filled', vic.includes( '|scope=[[:Category:Foo|A short caption]]' ) );
ok( 'orientation respected', vic.includes( '|orientation=portrait ' ) );
ok( 'invalid orientation -> landscape', M.buildVicSubpage( 's', '', 'sideways' ).includes( '|orientation=landscape ' ) );
ok( 'detects existing VIC list entry', M.vicAlreadyNominated( vicList, "File:Léon Cogniet - Falaise et mer au bourg d'Ault (1874).jpg" ) === true );
ok( 'false for a not-listed VIC file', M.vicAlreadyNominated( vicList, 'File:Totally Absent 98765.jpg' ) === false );

try { fs.unlinkSync( tmp ); } catch ( e ) {}

console.log( 'QIC already-nominated, gallery syntax' );
// Five of the 644 nomination lines on the live list on 2026-08-27 are written
// without the File: prefix, which a gallery allows. Answering "not nominated"
// for those is what lets a second nomination be posted over an open one.
[
    "Passiflora 'Lady Margaret' flower - Dhaka (4).jpg",
    '2026-08-23 Hirsch im Hoellental HOF8053 RAW-Export.jpg'
].forEach( function ( bare ) {
    var withPrefix = '\nFile:' + bare + '|{{/Nomination|x --[[User:A|A]] 1 January 2026 (UTC)|}}';
    var without = '\n' + bare + '|{{/Promotion|x|}}';
    ok( 'listed with the File: prefix: ' + bare.slice( 0, 26 ),
        M.qicAlreadyNominated( withPrefix, 'File:' + bare ) === true );
    ok( 'listed without it (gallery syntax): ' + bare.slice( 0, 26 ),
        M.qicAlreadyNominated( without, 'File:' + bare ) === true );
} );
ok( 'a file that is not on the list is not on the list',
    M.qicAlreadyNominated( '\nFile:Something else.jpg|{{/Nomination|x|}}',
        'File:Not on the list.jpg' ) === false );


console.log( 'FP without QI worklist' );
ok( 'a file with no categories array is not a quality image',
    M.withoutQi( [ { title: 'File:A.jpg' },
        { title: 'File:B.jpg', categories: [ { title: 'Category:Quality images' } ] } ] )
        .map( function ( p ) { return p.title; } ).join() === 'File:A.jpg' );
ok( 'an empty categories array counts as absent too',
    M.withoutQi( [ { title: 'File:A.jpg', categories: [] } ] ).length === 1 );
ok( 'nothing in, nothing out',
    M.withoutQi( [] ).length === 0 && M.withoutQi( null ).length === 0 );
ok( 'the source is the per-user category, not a search',
    M.featuredCategory( 'Wilfredor' ) === 'Category:Featured pictures by User:Wilfredor' );
// The worklist nominates through qicNominateFile, so the cap, the duplicate
// check and the own-work rule are the ones already exercised above. That is
// the point of it living in this file: there is nothing here to test twice.

console.log( '\n' + ( fail === 0 ? '✅ ALL PASS' : '❌ FAIL' ) + ', ' + pass + ' passed, ' + fail + ' failed' );
process.exit( fail ? 1 : 0 );
