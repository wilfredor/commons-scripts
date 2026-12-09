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
// What the script hands other scripts through mw.hook, by hook name.
const fired = {};
global.mw = {
    config: { get: ( k ) => k === 'wgNamespaceNumber' ? 6 : k === 'wgPageName' ? 'File:Test.jpg' : k === 'wgUserName' ? 'Tester' : '' },
    loader: { using: () => ( { done: function () { return this; } } ) },
    util: { addPortletLink: () => null },
    hook: ( name ) => ( { fire: ( x ) => { fired[ name ] = x; }, add() {} } ),
    Api: function () {}
};

let src = fs.readFileSync( path.join( SRC, 'commons-nominator.js' ), 'utf8' );
const exportLine = '\nif (typeof module !== "undefined" && module.exports) { module.exports = { buildQicLine, buildVicSubpage, qicTodayHeadingText, qicTodayHeadingRe, firstTemplateParam1, fragmentHasUser, countQicNomsToday, qicAlreadyNominated, vicAlreadyNominated, canonUser, sanitizeWikiField, computeOwnWork, refuseBeforeWriting, parseAuthorField, QIC_DAILY_CAP, QI_MIN_PIXELS, QIC_DESC_MAX, truncateDescription, qicWithLine, qicPickWithinCap, qicTickState, assessmentsInWikitext, findNextFreePotdDate, potdDateStr, qiFactsQuery, qiFactsFromPages, queueRefusal, refusalCode, nominateQueue, QIC_LIST, fetchActiveNomsByUser, nomsCountingAgainstCap, activeNomLimitText, activeNomLimitHtml, lockNominationSave, submitNomination, FPC_VOTING_DAYS, FPC_ACTIVE_CAP }; }\n';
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

console.log( 'the writer refuses what is not the user\'s own work' );
( function () {
    // A category page ticks files without reading them, so the one writer
    // has to (found 5 December 2026: nothing asked whose work a ticked file was).
    const items = [ 'File:Mine.jpg', 'File:Theirs.jpg', 'File:Unread.jpg', 'File:Promoted.jpg' ].map( ( t ) => ( { title: t, line: t } ) );
    const owns = [
        M.computeOwnWork( '{{Information|Author=[[User:Tester|Tester]]}}', 'Tester', 'Tester' ),
        M.computeOwnWork( '{{Information|Author=[[User:Poco a poco|Poco]]|Source={{own}}}}', 'Poco a poco', 'Tester' ),
        { isOwn: true, unknown: true, author: { raw: null, username: null }, uploader: null },
        M.computeOwnWork( '{{Information|Author=[[User:Tester|Tester]]}}', 'Tester', 'Tester' )
    ];
    const r = M.refuseBeforeWriting( items, { 'File:Promoted.jpg': true }, owns );
    const why = {};
    r.refused.forEach( ( x ) => { why[ x.title ] = x.why; } );
    ok( 'only the own work that is not yet a QI is left to write', r.left.length === 1 && r.left[ 0 ].title === 'File:Mine.jpg', JSON.stringify( r.left ) );
    ok( 'somebody else\'s picture is refused, naming whose it is', why[ 'File:Theirs.jpg' ] === 'not your own work, it credits Poco a poco', why[ 'File:Theirs.jpg' ] );
    ok( 'a page that could not be read is refused, not guessed', /could not be read/.test( why[ 'File:Unread.jpg' ] || '' ) );
    ok( 'a Quality Image is refused as before', why[ 'File:Promoted.jpg' ] === 'already a Quality Image' );
}() );
( function () {
    const s = fs.readFileSync( path.join( SRC, 'commons-nominator.js' ), 'utf8' );
    const writer = s.slice( s.indexOf( '    function insertQicLines( items, user, api ) {' ), s.indexOf( '    function refuseBeforeWriting(' ) );
    ok( 'insertQicLines reads each file\'s own-work verdict before writing', /checkFileOwnWork\( t, user, api \)/.test( writer ) && /refuseBeforeWriting\(/.test( writer ) );
    const dialog = s.slice( s.indexOf( 'insertQicLine( filePageName, line, user, api ).then(' ) );
    ok( 'the file page dialog says when the writer refused, instead of "Nominated."', /^insertQicLine\( filePageName, line, user, api \)\.then\( function \( r \) \{[\s\S]{0,400}if \( !r\.done\.length \)/.test( dialog ) );
}() );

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




console.log( 'QIC daily cap' );
ok( 'the cap is one constant, used by the guard and by the greyed-out hint',
    M.QIC_DAILY_CAP === 5, String( M.QIC_DAILY_CAP ) );
ok( 'four filed leaves one slot', Math.max( 0, M.QIC_DAILY_CAP - 4 ) === 1 );
ok( 'five filed leaves none', Math.max( 0, M.QIC_DAILY_CAP - 5 ) === 0 );
ok( 'a hand-filed sixth still leaves none, never a negative slot count',
    Math.max( 0, M.QIC_DAILY_CAP - 6 ) === 0 );

console.log( 'QIC prefilled caption' );
// Measured over the 155 real descriptions in the candidate-list fixture:
// median 64, p75 80, p90 103, and only 2% reach 240. A 240 cut never fired.
ok( 'the cut sits above what the board actually writes, and well below 240',
    M.QIC_DESC_MAX > 103 && M.QIC_DESC_MAX < 240, String( M.QIC_DESC_MAX ) );
ok( 'a caption of median length is left exactly alone',
    M.truncateDescription( 'Defunct fountain on Tkachey street, Saint Petersburg, Russia.', M.QIC_DESC_MAX ) ===
    'Defunct fountain on Tkachey street, Saint Petersburg, Russia.' );
ok( 'a long file description is cut at the end of a sentence, not mid word',
    ( function () {
        var out = M.truncateDescription(
            'The Ponte Vecchio seen from the Uffizi at dusk. It was built in 1345 and is the ' +
            'only bridge in Florence to have survived the war, because the retreating army ' +
            'was ordered to spare it.', M.QIC_DESC_MAX );
        return out === 'The Ponte Vecchio seen from the Uffizi at dusk.';
    }() ) );
ok( 'with no sentence end it cuts on a space and says it was cut',
    ( function () {
        var out = M.truncateDescription( new Array( 40 ).join( 'word ' ), M.QIC_DESC_MAX );
        return out.length <= M.QIC_DESC_MAX + 1 && /…$/.test( out ) && !/wor…$/.test( out );
    }() ) );

console.log( 'QI eligibility floor' );
// COM:IG: at least 2 real megapixels, SVGs and video excepted.
ok( 'the floor is two megapixels', M.QI_MIN_PIXELS === 2000000 );
ok( '1600x1250, the example the guideline gives, is just over',
    1600 * 1250 >= M.QI_MIN_PIXELS );
ok( '1.7 megapixels, the example the guideline rejects, is under',
    1600 * 1063 < M.QI_MIN_PIXELS );

console.log( 'QIC batch: one edit for however many files' );
{
    const today = M.qicTodayHeadingText();
    const nom = ( f, who ) => 'File:' + f + '|{{/Nomination|d --[[User:' + who + '|' + who +
        ']] 10:00, 1 January 2026 (UTC) |}}';
    const BASE = '= Nominations =\n<!-- new nominations -->\n';
    const fill = ( names, from ) => names.reduce( ( wt, f ) => M.qicWithLine( wt, nom( f, 'Tester' ) ),
        from === undefined ? BASE : from );

    // qicWithLine IS the batch: applying it N times must give what N separate
    // edits would have given.
    const two = fill( [ 'A.jpg', 'B.jpg' ] );
    ok( 'two lines land under one date heading', ( two.match( /^== .+ ==$/gm ) || [] ).length === 1 );
    ok( 'both files present', /File:A\.jpg/.test( two ) && /File:B\.jpg/.test( two ) );
    ok( 'and they count as two nominations', M.countQicNomsToday( two, 'Tester' ) === 2,
        'got ' + M.countQicNomsToday( two, 'Tester' ) );
    ok( 'the heading is today', two.indexOf( '== ' + today + ' ==' ) !== -1 );

    // insertQicLines writes back to front so the picked order survives.
    const ordered = fill( [ 'C.jpg', 'B.jpg', 'A.jpg' ] );
    ok( 'reverse insertion leaves the picked order',
        ordered.indexOf( 'File:A.jpg' ) < ordered.indexOf( 'File:B.jpg' ) &&
        ordered.indexOf( 'File:B.jpg' ) < ordered.indexOf( 'File:C.jpg' ) );

    // The cap. This is the only thing a batch can break that one-at-a-time
    // could not, so it is tested against a page that already holds four.
    const four = fill( [ 'W.jpg', 'X.jpg', 'Y.jpg', 'Z.jpg' ] );
    ok( 'fixture really holds four', M.countQicNomsToday( four, 'Tester' ) === 4 );

    const offer = [ 'P.jpg', 'Q.jpg', 'R.jpg' ].map( ( f ) => ( { title: 'File:' + f, line: nom( f, 'Tester' ) } ) );
    const pick = M.qicPickWithinCap( four, offer, 'Tester' );
    ok( 'four used, three offered, exactly one is taken', pick.take.length === 1,
        'took ' + pick.take.length );
    ok( 'the one taken is the first picked', pick.take[ 0 ].title === 'File:P.jpg' );
    ok( 'the other two are refused for the cap',
        pick.refused.length === 2 && pick.refused.every( ( r ) => r.why === 'daily cap' ) );

    // And the written result really stops at five, which is the whole point.
    const after = pick.take.reduce( ( wt, it ) => M.qicWithLine( wt, it.line ), four );
    ok( 'the page ends at exactly the cap', M.countQicNomsToday( after, 'Tester' ) === M.QIC_DAILY_CAP,
        'got ' + M.countQicNomsToday( after, 'Tester' ) );

    // An empty page takes all five and refuses the sixth.
    const six = [ 'a', 'b', 'c', 'd', 'e', 'f' ].map( ( f ) => ( { title: 'File:' + f + '.jpg', line: nom( f + '.jpg', 'Tester' ) } ) );
    const p6 = M.qicPickWithinCap( BASE, six, 'Tester' );
    ok( 'from empty it takes five and refuses one', p6.take.length === M.QIC_DAILY_CAP && p6.refused.length === 1 );

    // A file already on the list is refused for that reason, not the cap, and
    // does not consume a slot.
    const withA = fill( [ 'A.jpg' ] );
    const dup = M.qicPickWithinCap( withA, [
        { title: 'File:A.jpg', line: nom( 'A.jpg', 'Tester' ) },
        { title: 'File:N.jpg', line: nom( 'N.jpg', 'Tester' ) }
    ], 'Tester' );
    ok( 'a duplicate is refused as duplicate', dup.refused.length === 1 &&
        dup.refused[ 0 ].why === 'already nominated' );
    ok( 'and it does not eat a slot', dup.take.length === 1 && dup.take[ 0 ].title === 'File:N.jpg' );

    // Somebody else's five do not count against yours.
    const theirs = [ 'K.jpg', 'L.jpg', 'M.jpg', 'N.jpg', 'O.jpg' ].reduce(
        ( wt, f ) => M.qicWithLine( wt, nom( f, 'Someone' ) ), BASE );
    ok( 'another nominator does not consume your cap',
        M.qicPickWithinCap( theirs, offer, 'Tester' ).take.length === 3 );
}

console.log( 'QIC ticks: never offer more than the day allows' );
{
    const S = M.qicTickState;
    const CAP = M.QIC_DAILY_CAP;

    ok( 'nothing used, nothing picked: the whole day is open',
        S( 0, 0 ).left === CAP && S( 0, 0 ).room === CAP && S( 0, 0 ).full === false );
    ok( 'three used leaves two',
        S( 3, 0 ).left === 2 && S( 3, 0 ).room === 2 );
    ok( 'three used and two picked leaves no room',
        S( 3, 2 ).room === 0 && S( 3, 2 ).full === true );
    ok( 'the day spent blocks everything',
        S( CAP, 0 ).left === 0 && S( CAP, 0 ).room === 0 && S( CAP, 0 ).full === true );

    // This is the bug the user reported twice: with slots left you could still
    // tick past them, and be told afterwards.
    ok( 'picking up to the allowance closes the rest', S( 0, CAP ).room === 0 && S( 0, CAP ).full === true );
    ok( 'one short of it still has room', S( 0, CAP - 1 ).room === 1 && S( 0, CAP - 1 ).full === false );

    // The page is drawn before the cap comes back from the wiki, so a fast
    // hand can tick more than the answer will allow.
    ok( 'six ticked against two left drops four', S( 3, 6 ).drop === 4 );
    ok( 'and what is kept exactly fills the allowance',
        S( 3, 6 ).drop === 4 && S( 3, 6 ).room === 0 && S( 3, 6 ).full === true );
    ok( 'nothing is dropped when it already fits', S( 3, 2 ).drop === 0 && S( 0, 1 ).drop === 0 );
    ok( 'the day spent drops every tick', S( CAP, 4 ).drop === 4 );

    // A second window nominates while this one is open. capUsed arrives from
    // the live page, not from counting locally, so the state has to hold.
    ok( 'another window using all five closes this one', S( CAP, 0 ).full === true );
    ok( 'another window using two leaves three here', S( 2, 0 ).room === 3 );

    // Defensive: the count never comes back negative or beyond the cap.
    ok( 'a count above the cap is still zero left', S( 99, 0 ).left === 0 && S( 99, 0 ).room === 0 );
    ok( 'missing arguments read as none used', S( undefined, undefined ).left === CAP );
}

console.log( 'QIC: a file already waiting at QIC is not offered' );
{
    // The assessment check cannot see this: an open nomination is not a Quality
    // Image yet, so the button appeared and the write refused it at the end.
    // Checked against the real candidate list fixture.
    const open = [ ...qicList.matchAll( /\n\s*(?:File|Image)[ _]?:[ _]?([^|\n]+?)\s*\|\s*\{\{\s*\//g ) ]
        .map( ( m ) => 'File:' + m[ 1 ].replace( /_/g, ' ' ) );
    ok( 'the fixture holds open nominations to test against', open.length > 20, 'got ' + open.length );
    const missed = open.filter( ( t ) => !M.qicAlreadyNominated( qicList, t ) );
    ok( 'every open nomination in the list is recognised', missed.length === 0,
        missed.slice( 0, 3 ).join( ', ' ) );
    ok( 'a file that is not there is not claimed',
        M.qicAlreadyNominated( qicList, 'File:Definitely not nominated 12345.jpg' ) === false );
    // Underscores and spaces are the same title on Commons, and the list mixes
    // both spellings.
    const withUnderscores = open[ 0 ].replace( / /g, '_' );
    ok( 'underscores and spaces match the same file',
        M.qicAlreadyNominated( qicList, withUnderscores ) === true );
    // And a longer name that merely starts with a nominated one must not match.
    ok( 'a longer name is not a match',
        M.qicAlreadyNominated( qicList, open[ 0 ].replace( /\.(\w+)$/, ' other.$1' ) ) === false );
}

{
    // A Quality Image offered for nomination, filed, and declined by a
    // reviewer with "Already a QI". Reported 2026-09-25 about
    // [[:File:Place Royale and Notre-Dame-des-Victoires at night.jpg]], whose
    // page says what it is in the ordinary way: one {{Assessments}} call.
    const realPage = '=={{int:filedesc}}==\n{{Information\n|description=x\n}}\n\n' +
        '=={{Assessment}}==\n' +
        '{{Assessments|quality=1|featured=1|com-nom=Place Royale at night.jpg|eswiki=1}}\n\n' +
        '=={{int:license-header}}==\n{{self|cc-zero}}\n';
    const a = M.assessmentsInWikitext( realPage );
    ok( 'a page saying {{Assessments|quality=1}} is a Quality Image', a.isQI === true );
    ok( 'and the same call still says featured', a.isFP === true );
    ok( 'the old template spelling still counts',
        M.assessmentsInWikitext( '{{QualityImage}}' ).isQI === true );
    ok( 'and its spaced spelling',
        M.assessmentsInWikitext( '{{Quality image|date=2020}}' ).isQI === true );
    ok( 'com-quality counts too',
        M.assessmentsInWikitext( '{{Assessments|com-quality=1}}' ).isQI === true );
    ok( 'a file with no assessment claims nothing',
        M.assessmentsInWikitext( '{{Information|description=x}}' ).isQI === false );
    // quality=0 is how the template says the nomination FAILED.
    ok( 'a declined quality nomination is not a Quality Image',
        M.assessmentsInWikitext( '{{Assessments|quality=0}}' ).isQI === false );
    ok( 'nothing at all is not a Quality Image',
        M.assessmentsInWikitext( '' ).isQI === false &&
        M.assessmentsInWikitext( undefined ).isQI === false );
}

{
    // The batch path wrote to the candidate list on the strength of a map
    // built when the page was drawn, from imageinfo's Assessments field, which
    // is computed from the categories at parse time and then cached. It came
    // back EMPTY for a file that had been a Quality Image for years.
    const src = fs.readFileSync( path.join( SRC, 'commons-nominator.js' ), 'utf8' );
    const writer = src.slice( src.indexOf( 'function insertQicLines(' ),
        src.indexOf( 'function insertQicLinesChecked(' ) );
    ok( 'the one writer asks whether each file is already a Quality Image',
        /fetchAlreadyQi\( wanted, api \)/.test( writer ) );
    ok( 'and refuses those by name rather than filing them',
        /why: 'already a Quality Image'/.test( writer ) );
    const asker = src.slice( src.indexOf( 'function fetchAlreadyQi' ),
        src.indexOf( 'function checkFileAlreadyNominated' ) );
    ok( 'asked of the categories, which have no cache in front of them',
        /clcategories: QI_CATEGORY/.test( asker ) && !/extmetadata/.test( asker ) );
    ok( 'and a failed request does not read as "not a Quality Image"',
        /found\[ t \] = found\[ t \] \|\| null/.test( asker ) );
    // The buttons are drawn from the same source as the refusal, or the page
    // offers what the writer will refuse.
    ok( 'the category scan reads the categories as well as the cached field',
        /prop: 'imageinfo\|categories'[\s\S]{0,200}clcategories: QI_CATEGORY/.test( src ) );
    ok( 'the list is still read when everything was refused, so the daily ' +
        'count stays honest',
    /its idea of today's count/.test( src ) );
}

{
    // One control per thumbnail, not two. The pill used to be a link that
    // nominated that one file through a dialog, next to a box that picked it
    // for the batch; asked for on 2026-09-25, the pill is the box's label now.
    const src = fs.readFileSync( path.join( SRC, 'commons-nominator.js' ), 'utf8' );
    const scan = src.slice( src.indexOf( 'titles.forEach( function ( title ) {' ),
        src.indexOf( 'var pickBar = null' ) );
    ok( 'the pill on a thumbnail is a label',
        /createElement\( 'label' \)/.test( scan ) );
    ok( 'the tick lives inside it, so one press does one thing',
        /qi\.appendChild\( cbWrap \)[\s\S]{0,120}qi\.appendChild\( words \)/.test( scan ) );
    ok( 'and nothing on a thumbnail nominates on its own any more',
        !/qicNominateFile/.test( scan ) );
    // The file page keeps its link: there are no boxes there to tick.
    ok( 'the File: page still has one way to nominate',
        /function setupQicNominateLink/.test( src ) &&
        /qicNominateFile\( pageName, user, api/.test( src ) );
    ok( 'the pill says what the box is for',
        /qi\.title = isFp \?[\s\S]{0,160}TICK_PICK/.test( scan ) );
    ok( 'and it lays the box and the words on one line',
        /cn-cat-qi \{ background:#6b7280; display:inline-flex/.test( src ) );
}

{
    // Sending it does not hold the screen, and does not take the user away.
    // Asked for on 2026-09-25: after Send, carry on in the background instead
    // of waiting, and do not redirect to the nomination page when done.
    const src = fs.readFileSync( path.join( SRC, 'commons-nominator.js' ), 'utf8' );
    const dlg = src.slice( src.indexOf( 'function showPotdDialog' ),
        src.indexOf( 'function schedulePotd' ) );
    ok( 'the dialog closes on the press', /m\.close\(\);/.test( dlg ) );
    ok( 'and what happens next is said in a notification',
        /mw\.notify\( 'Scheduling '/.test( dlg ) );
    ok( 'nothing navigates when it lands',
        !/window\.location/.test( dlg ) && !/location\.href/.test( dlg ) );
    ok( 'the template is offered as a link instead',
        /to\.href = mw\.util\.getUrl\( POTD_PREFIX \+ dateStr \)/.test( dlg ) );
    ok( 'a failure names the date and stays on screen',
        /was not set: /.test( dlg ) && /autoHide: false/.test( dlg ) );
    // And the control that started it stops offering a file that is now
    // scheduled.
    ok( 'the link says what it did afterwards',
        /Picture of the Day: ' \+ booked/.test( src ) );
}

// ─── POTD: finding the first free date ──────────────────────────────────────
// Run against a made-up schedule, because the shape that matters is the one
// the real one has: a solid booked run and then a PATCHY tail. A probe of
// spread out samples was written first and looked right until it was measured
// on 2026-09-25: it answered 2029-02-04 where the first free day was
// 2028-12-15, seven weeks earlier, because the taken days after the run are
// what the samples landed on.
function potdApi( freeDates, log ) {
    return { get: function ( params ) {
        const titles = String( params.titles ).split( '|' );
        if ( log ) { log.push( titles.length ); }
        return Promise.resolve( { query: { pages: titles.map( function ( t ) {
            const d = t.replace( 'Template:Potd/', '' );
            return freeDates.indexOf( d ) !== -1 ? { title: t, missing: true } :
                { title: t, revisions: [ { slots: { main: {
                    content: '{{Potd filename|1=Taken ' + d + '.jpg|2=x|3=y|4=z}}' } } } ] };
        } ) } } );
    } };
}
function dayFromToday( n ) {
    return M.potdDateStr( new Date( Date.now() + n * 86400000 ) );
}

( async function () {
    {
        // The real shape: everything taken for 811 days, then free days with
        // taken ones between them.
        const free = [ dayFromToday( 812 ), dayFromToday( 815 ), dayFromToday( 826 ),
            dayFromToday( 900 ), dayFromToday( 901 ) ];
        const log = [];
        const got = await M.findNextFreePotdDate( potdApi( free, log ) );
        ok( 'the first free date is the FIRST one, not the first easy one',
            got === dayFromToday( 812 ), got + ' != ' + dayFromToday( 812 ) );
        ok( 'read fifty days at a time', log.every( ( n ) => n === 50 ), log.join() );
        // 812 days is four rounds of five lanes. Seventeen requests either
        // way; what changed is that they are not seventeen waits.
        ok( 'and in rounds of five, so 812 days is four waits and not seventeen',
            log.length === 20, 'requests: ' + log.length );
    }
    {
        // A free day early on is not skipped by any cleverness.
        const log = [];
        const got = await M.findNextFreePotdDate( potdApi( [ dayFromToday( 3 ) ], log ) );
        ok( 'a free day next week is found next week', got === dayFromToday( 3 ) );
        ok( 'and costs one round', log.length === 5, 'requests: ' + log.length );
    }
    {
        // Nothing free at all within the horizon: answers null rather than
        // guessing, and the caller says so.
        const got = await M.findNextFreePotdDate( potdApi( [] ) );
        ok( 'a schedule with no room answers nothing', got === null );
    }
    {
        // The remembered boundary: one request instead of twenty.
        const store = {};
        global.localStorage = {
            getItem: ( k ) => ( k in store ? store[ k ] : null ),
            setItem: ( k, v ) => { store[ k ] = String( v ); }
        };
        const free = [ dayFromToday( 812 ), dayFromToday( 815 ) ];
        let log = [];
        const cold = await M.findNextFreePotdDate( potdApi( free, log ) );
        const coldReqs = log.length;
        log = [];
        const warm = await M.findNextFreePotdDate( potdApi( free, log ) );
        ok( 'the answer is remembered between uses', cold === warm );
        ok( 'and finding it again is one request, not twenty',
            log.length === 1 && coldReqs > 1, coldReqs + ' then ' + log.length );
        // The day gets booked; the next call must move on rather than offer it
        // again.
        log = [];
        const next = await M.findNextFreePotdDate(
            potdApi( [ dayFromToday( 815 ) ], log ) );
        ok( 'a booked day is not offered twice', next === dayFromToday( 815 ) );
        ok( 'still one request, from where it left off', log.length === 1 );
        delete global.localStorage;
    }
    // ─── Nominating from a queue (asked by commons-sweep) ───────────────────
    console.log( 'QIC from a queue (commons-sweep)' );
    {
        ok( 'the queue is offered to other scripts through mw.hook',
            fired[ 'commonsNominator.api' ] && fired[ 'commonsNominator.api' ].nominateQueue === M.nominateQueue &&
            fired[ 'commonsNominator.api' ].dailyCap === 5 );
        const src = fs.readFileSync( path.join( SRC, 'commons-nominator.js' ), 'utf8' );
        const cat = src.slice( src.indexOf( '    function setupCategoryActions( api ) {' ),
            src.indexOf( '\n    function ', src.indexOf( '    function setupCategoryActions( api ) {' ) + 10 ) );
        ok( 'the category page and the queue ask the same questions with the same code',
            /api\.get\( qiFactsQuery\( batch \) \)/.test( cat ) && /qiFactsFromPages\(/.test( cat ) );
        const facts = M.qiFactsFromPages( [
            { title: 'File:Promoted.jpg', imageinfo: [ { mediatype: 'BITMAP', width: 6000, height: 4000,
                extmetadata: { Assessments: { value: 'quality' } } } ] },
            { title: 'File:Cached.jpg', categories: [ { title: 'Category:Quality images' } ],
                imageinfo: [ { mediatype: 'BITMAP', width: 6000, height: 4000 } ] },
            { title: 'File:Small.jpg', imageinfo: [ { mediatype: 'BITMAP', width: 1000, height: 1000 } ] },
            { title: 'File:Drawing.svg', imageinfo: [ { mediatype: 'DRAWING', width: 10, height: 10 } ] },
            { title: 'File:Unsized.jpg', imageinfo: [ { mediatype: 'BITMAP' } ] },
            { title: 'File:Video.webm', imageinfo: [ { mediatype: 'VIDEO', width: 4000, height: 3000 } ] }
        ] );
        ok( 'a Quality Image is known by its Assessments or by its category',
            facts.isQi[ 'File:Promoted.jpg' ] === true && facts.isQi[ 'File:Cached.jpg' ] === true );
        ok( 'a bitmap under two megapixels is not taken, an SVG and an unmeasured bitmap are',
            !facts.isPicture[ 'File:Small.jpg' ] && facts.isPicture[ 'File:Drawing.svg' ] &&
            facts.isPicture[ 'File:Unsized.jpg' ] && !facts.isPicture[ 'File:Video.webm' ] );
        ok( 'refusals say what the sweep may do with the file',
            M.queueRefusal( 'File:Promoted.jpg', facts, '' ).code === 'qi' &&
            M.queueRefusal( 'File:Small.jpg', facts, '' ).code === 'small' &&
            M.queueRefusal( 'File:Drawing.svg', facts, '\nDrawing.svg|{{/Nomination|x --[[User:A|A]] |}}' ).code === 'listed' &&
            M.queueRefusal( 'File:Drawing.svg', facts, '' ) === null );
        ok( 'the writer\'s own refusals get the same codes',
            M.refusalCode( 'already a Quality Image' ) === 'qi' && M.refusalCode( 'already nominated' ) === 'listed' &&
            M.refusalCode( 'daily cap' ) === 'cap' && M.refusalCode( 'not your own work, it credits X' ) === 'notOwn' &&
            M.refusalCode( 'its page could not be read to see whose work it is' ) === 'unreadable' );
    }
    {
        // A wiki with today's section holding three of Tester's nominations,
        // and a queue whose first four files are each refused for a reason
        // of their own.
        const sig = '--[[User:Tester|Tester]] 01:00, 1 January 2026 (UTC)';
        const list = '=Nominations=\n<!-- Add new nominations at the top of today\'s gallery. new nominations -->\n\n' +
            '== ' + M.qicTodayHeadingText() + ' ==\n<gallery>\n' +
            'File:Listed.jpg|{{/Nomination|Listed ' + sig + '|}}\n' +
            'File:N1.jpg|{{/Nomination|One ' + sig + '|}}\n' +
            'File:N2.jpg|{{/Nomination|Two ' + sig + '|}}\n' +
            'File:Other.jpg|{{/Nomination|Other --[[User:Someone|Someone]] 02:00, 1 January 2026 (UTC)|}}\n' +
            '</gallery>\n\n= Consensual review =\n';
        function queueWiki( listText, ownWorkFor ) {
            const w = { reads: [], owns: [], posts: [] };
            const big = { mediatype: 'BITMAP', width: 6000, height: 4000 };
            w.get = function ( q ) {
                const titles = String( q.titles ).split( '|' );
                if ( q.titles === M.QIC_LIST ) {
                    w.reads.push( 'list' );
                    return Promise.resolve( { query: { pages: [ { title: q.titles, revisions: [ { revid: 77,
                        timestamp: '2026-12-09T10:00:00Z', slots: { main: { content: listText } } } ] } ] } } );
                }
                if ( q.prop === 'imageinfo|categories' ) {
                    w.reads.push( 'facts:' + titles.length );
                    return Promise.resolve( { query: { pages: titles.map( ( t ) => ( {
                        title: t,
                        categories: /Already QI/.test( t ) ? [ { title: 'Category:Quality images' } ] : undefined,
                        imageinfo: [ /Small/.test( t ) ? { mediatype: 'BITMAP', width: 900, height: 900 } : big ]
                    } ) ) } } );
                }
                if ( q.prop === 'revisions|imageinfo' ) {
                    w.owns.push( q.titles );
                    const theirs = /Theirs/.test( q.titles ) || ( ownWorkFor && !ownWorkFor( q.titles ) );
                    return Promise.resolve( { query: { pages: [ { title: q.titles,
                        revisions: [ { slots: { main: { content: theirs ?
                            '{{Information|Author=[[User:Poco a poco|Poco]]|Source={{own}}}}' :
                            '{{Information|Author=[[User:Tester|Tester]]|Source={{own}}}}' } } } ],
                        imageinfo: [ { user: theirs ? 'Poco a poco' : 'Tester' } ] } ] } } );
                }
                if ( q.prop === 'categories' ) {
                    return Promise.resolve( { query: { pages: titles.map( ( t ) => ( { title: t } ) ) } } );
                }
                // The description: none, so the line falls back to the name.
                return Promise.resolve( { query: { pages: [ { title: q.titles, imageinfo: [ { extmetadata: {} } ] } ] } } );
            };
            w.postWithToken = function ( type, p ) {
                w.posts.push( p );
                return Promise.resolve( { edit: { result: 'Success' } } );
            };
            return w;
        }
        const queue = [ 'File:Already QI.jpg', 'File:Listed.jpg', 'File:Small.jpg', 'File:Theirs.jpg',
            'File:Good one.jpg', 'File:Good two.jpg', 'File:Good three.jpg' ];

        const w = queueWiki( list );
        const r = await M.nominateQueue( queue, w );
        ok( 'two are left of today\'s five, and the first two good files take them',
            r.left === 2 && r.done.join( '|' ) === 'File:Good one.jpg|File:Good two.jpg', JSON.stringify( r.done ) );
        ok( 'in one edit of the candidate list', w.posts.length === 1 && w.posts[ 0 ].title === M.QIC_LIST );
        const text = w.posts[ 0 ].text;
        const at1 = text.indexOf( 'Good one.jpg|{{/Nomination|Good one --[[User:Tester|Tester]] ' ),
            at2 = text.indexOf( 'Good two.jpg|{{/Nomination|Good two --[[User:Tester|Tester]] ' );
        ok( 'both lines go into today\'s gallery, in the order of the queue',
            at1 > text.indexOf( '<gallery>' ) && at2 > at1 && at2 < text.indexOf( 'File:Listed.jpg' ), text.slice( 0, 400 ) );
        ok( 'the edit is pinned to the list it read, and asserts the user',
            w.posts[ 0 ].baserevid === 77 && w.posts[ 0 ].basetimestamp === '2026-12-09T10:00:00Z' &&
            w.posts[ 0 ].nocreate === 1 && w.posts[ 0 ].assert === 'user' );
        ok( 'today\'s count comes back as five', r.used === 5, String( r.used ) );
        const codes = {};
        r.refused.forEach( ( x ) => { codes[ x.title ] = x.code; } );
        ok( 'each refused file says why, in a way the sweep can act on',
            codes[ 'File:Already QI.jpg' ] === 'qi' && codes[ 'File:Listed.jpg' ] === 'listed' &&
            codes[ 'File:Small.jpg' ] === 'small' && codes[ 'File:Theirs.jpg' ] === 'notOwn', JSON.stringify( codes ) );
        ok( 'the third good file is not even read: two were enough',
            w.owns.indexOf( 'File:Good three.jpg' ) === -1 && !codes[ 'File:Good three.jpg' ], w.owns.join( ', ' ) );
        ok( 'nothing already refused is asked whose work it is',
            w.owns.indexOf( 'File:Already QI.jpg' ) === -1 && w.owns.indexOf( 'File:Small.jpg' ) === -1 );

        const dry = queueWiki( list );
        const d = await M.nominateQueue( queue, dry, { dryRun: true } );
        ok( 'a dry run writes nothing and shows the lines it would write',
            dry.posts.length === 0 && d.done.length === 0 && d.picked.length === 2 &&
            /^File:Good one\.jpg\|\{\{\/Nomination\|Good one --\[\[User:Tester\|Tester\]\] /.test( d.lines[ 'File:Good one.jpg' ] ),
            d.lines[ 'File:Good one.jpg' ] );

        const full = queueWiki( list.replace( '</gallery>',
            'File:N3.jpg|{{/Nomination|Three ' + sig + '|}}\nFile:N4.jpg|{{/Nomination|Four ' + sig + '|}}\n</gallery>' ) );
        const f = await M.nominateQueue( queue, full );
        ok( 'with five already today, nothing is read but the list', f.left === 0 && f.done.length === 0 &&
            full.reads.join() === 'list' && full.posts.length === 0, full.reads.join() );

        // Fifty files in a row that are not the user's own: the next fifty
        // are read, and only as far as needed.
        const many = [];
        for ( let i = 0; i < 120; i++ ) many.push( 'File:Q' + i + '.jpg' );
        const deep = queueWiki( list, ( t ) => Number( t.replace( /\D/g, '' ) ) >= 50 );
        const g = await M.nominateQueue( many, deep );
        ok( 'a queue is read fifty at a time until enough files pass',
            deep.reads.join() === 'list,facts:50,facts:50,list' && g.done.join( '|' ) === 'File:Q50.jpg|File:Q51.jpg',
            deep.reads.join() + ' / ' + g.done.join( '|' ) );

        // commons-sweep reads its queue five hundred at a time and asks the
        // second part only for what the first could not fill.
        const capped = queueWiki( list );
        const h = await M.nominateQueue( queue, capped, { max: 1 } );
        ok( 'a caller may ask for fewer than the day allows',
            h.left === 1 && h.done.join( '|' ) === 'File:Good one.jpg' &&
            capped.owns.indexOf( 'File:Good two.jpg' ) === -1, JSON.stringify( h ) );
    }
    {
        // FPC rule 11: "Only two active nominations by the same user (that
        // is, nominations under review and not yet closed) are allowed". A
        // nomination used to stop counting two days before its vote ended,
        // which let a third one through; asked on 2026-12-09 to refuse it.
        console.log( 'FPC: two nominations still being voted on' );
        const MONTHS = [ 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
            'September', 'October', 'November', 'December' ];
        const stamp = ( daysAgo ) => {
            const d = new Date( Date.now() - daysAgo * 86400000 );
            const two = ( n ) => String( n ).padStart( 2, '0' );
            return two( d.getUTCHours() ) + ':' + two( d.getUTCMinutes() ) + ', ' + d.getUTCDate() + ' ' +
                MONTHS[ d.getUTCMonth() ] + ' ' + d.getUTCFullYear() + ' (UTC)';
        };
        const nom = ( file, who, daysAgo, extra ) => '===[[:' + file + ']]===\n[[' + file + '|frameless]]\n' +
            '{{Info}} A picture. --[[User:' + who + '|' + who + ']] ' + stamp( daysAgo ) + '\n' + ( extra || '' );
        const FPC = 'Commons:Featured picture candidates/';
        // The candidate list transcludes every nomination given.
        const fpcWiki = ( noms ) => {
            const pages = Object.assign( { [ FPC + 'candidate list' ]: Object.keys( noms ).map( ( t ) => '{{' + t + '}}' ).join( '\n' ) }, noms );
            const w = {
                posts: [],
                get: ( q ) => Promise.resolve( { query: { pages: q.titles.split( '|' ).map( ( t ) => pages[ t ] === undefined ?
                    { title: t, missing: true } : { title: t, revisions: [ { slots: { main: { content: pages[ t ] } } } ] } ) } } ),
                postWithToken: ( type, p ) => {
                    w.posts.push( p );
                    return Promise.resolve( { edit: { result: 'Success' } } );
                }
            };
            return w;
        };
        const wiki = fpcWiki( {
            [ FPC + 'File:Two days.jpg' ]: nom( 'File:Two days.jpg', 'Tester', 2 ),
            [ FPC + 'File:Eight days.jpg' ]: nom( 'File:Eight days.jpg', 'Tester', 8 ),
            [ FPC + 'File:Vote over.jpg' ]: nom( 'File:Vote over.jpg', 'Tester', 9.5 ),
            [ FPC + 'File:Counted.jpg' ]: nom( 'File:Counted.jpg', 'Tester', 6,
                '{{FPC-results-unreviewed|support=12|oppose=0|neutral=0|featured=yes|gallery=Places|sig=x}}' ),
            [ FPC + 'File:Withdrawn.jpg' ]: nom( 'File:Withdrawn.jpg', 'Tester', 1,
                '{{Withdraw}} --[[User:Tester|Tester]] ' + stamp( 0.5 ) ),
            [ FPC + 'File:Theirs.jpg' ]: nom( 'File:Theirs.jpg', 'Other', 1 ),
            [ FPC + 'removal/File:Old.jpg' ]: nom( 'File:Old.jpg', 'Tester', 1 )
        } );
        const noms = await M.fetchActiveNomsByUser( 'Tester', wiki );
        const names = noms.map( ( n ) => n.title.replace( FPC, '' ) ).sort().join( '|' );
        ok( 'the closed, counted, withdrawn and other people\'s nominations are left out',
            names === 'File:Eight days.jpg|File:Two days.jpg|File:Vote over.jpg|removal/File:Old.jpg', names );
        const regular = M.nomsCountingAgainstCap( noms, FPC + 'File:New.jpg' );
        ok( 'a nomination counts to the end of its nine days, and one whose vote is over does not',
            regular.map( ( n ) => n.title.replace( FPC, '' ) ).join( '|' ) === 'File:Eight days.jpg|File:Two days.jpg',
            JSON.stringify( regular ) );
        ok( 'a delisting counts against delistings only, and regular ones not against it',
            M.nomsCountingAgainstCap( noms, FPC + 'removal/File:Another.jpg' ).map( ( n ) => n.title ).join() ===
            FPC + 'removal/File:Old.jpg' );
        const text = M.activeNomLimitText( regular, FPC + 'File:New.jpg' );
        ok( 'the refusal names both nominations, the days of voting they have left and the rule',
            /FPC rule 11 allows 2 at a time/.test( text ) && /Eight days\.jpg \(1\.0 days of voting left\)/.test( text ) &&
            /Two days\.jpg \(7\.0 days of voting left\)/.test( text ), text );
        // The rules page numbers each section's list on its own: the
        // delisting limit is the fifth featuring and delisting rule.
        const delistText = M.activeNomLimitText( [ { title: FPC + 'removal/File:Old.jpg', daysOld: 4 },
            { title: FPC + 'removal/File:Older.jpg', daysOld: 1 } ], FPC + 'removal/File:Another.jpg' );
        ok( 'a refused delisting cites the delisting limit by the number the rules page gives it',
            /^You already have 2 delisting nominations still being voted on: removal\/File:Old\.jpg \(5\.0 days of voting left\), removal\/File:Older\.jpg \(8\.0 days of voting left\)\. FPC featuring and delisting rule 5 allows 2 at a time/.test( delistText ) &&
            !/rule 1[16]/.test( delistText ), delistText );

        // Two open nominations, one of them on day eight: the case that used
        // to let a third one through.
        const pair = fpcWiki( {
            [ FPC + 'File:Two days.jpg' ]: nom( 'File:Two days.jpg', 'Tester', 2 ),
            [ FPC + 'File:Eight days.jpg' ]: nom( 'File:Eight days.jpg', 'Tester', 8 )
        } );
        let refused = null;
        try {
            await M.submitNomination( 'File:New.jpg', 'New.jpg', 'Tester', 'Places', 'A picture.', false, '', pair );
        } catch ( e ) {
            refused = e;
        }
        ok( 'a third nomination is refused at the moment of saving, and nothing is written',
            refused && /rule 11/.test( refused.message ) && pair.posts.length === 0, refused && refused.message );
        const room = fpcWiki( {
            [ FPC + 'File:Two days.jpg' ]: nom( 'File:Two days.jpg', 'Tester', 2 ),
            [ FPC + 'File:Eight days.jpg' ]: nom( 'File:Eight days.jpg', 'Tester', 8,
                '{{FPC-results-reviewed|support=9|oppose=0|neutral=0|featured=yes|gallery=Places|sig=x}}' )
        } );
        const made = await M.submitNomination( 'File:New.jpg', 'New.jpg', 'Tester', 'Places', 'A picture.', false, '', room );
        ok( 'with one of the two closed, the new one is saved, as a new page',
            made === FPC + 'File:New.jpg' && room.posts.length === 1 && room.posts[ 0 ].createonly === 1 &&
            room.posts[ 0 ].title === FPC + 'File:New.jpg', JSON.stringify( room.posts ) );

        // The editor's banner, for a nomination page typed by hand: saving
        // is off and stays off, with nothing on the banner to turn it back on.
        const saved = { doc: global.document, notify: global.mw.notify, scrollTo: global.scrollTo };
        const button = { disabled: false, dataset: {}, title: '' };
        let banner = null, onSubmit = null, notified = null, prevented = false;
        global.document = Object.assign( {}, saved.doc, {
            createElement: () => ( { className: '', innerHTML: '' } ),
            getElementById: ( id ) => id === 'mw-content-text' ? { firstChild: null, insertBefore: ( b ) => { banner = b; } } :
                id === 'editform' ? { addEventListener: ( type, fn ) => { if ( type === 'submit' ) onSubmit = fn; } } : null,
            querySelectorAll: ( sel ) => sel === '#wpSave' ? [ button ] : []
        } );
        global.mw.notify = ( msg ) => { notified = msg; };
        global.scrollTo = () => {};
        try {
            M.lockNominationSave( M.activeNomLimitHtml( regular, FPC + 'File:New.jpg' ), 'Save blocked. ' + text );
            onSubmit( { preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => {} } );
        } finally {
            global.document = saved.doc;
            global.mw.notify = saved.notify;
            global.scrollTo = saved.scrollTo;
        }
        ok( 'the editor disables saving, blocks a submit and offers no way past it',
            button.disabled === true && prevented && notified === 'Save blocked. ' + text &&
            !/<button/i.test( banner.innerHTML ) && /rule 11/.test( banner.innerHTML ) &&
            /Eight days\.jpg<\/a>, <b>1\.0 days<\/b> of voting left/.test( banner.innerHTML ), banner && banner.innerHTML );
    }
    console.log( '\n' + ( fail === 0 ? '✅ ALL PASS' : '❌ FAIL' ) + ', ' + pass + ' passed, ' + fail + ' failed' );
    process.exit( fail ? 1 : 0 );
}() );

