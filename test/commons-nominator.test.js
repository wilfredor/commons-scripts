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
const exportLine = '\nif (typeof module !== "undefined" && module.exports) { module.exports = { fetchEnglishDescription, buildQicLine, buildVicSubpage, qicTodayHeadingText, qicTodayHeadingRe, firstTemplateParam1, fragmentHasUser, countQicNomsToday, qicAlreadyNominated, vicAlreadyNominated, canonUser, sanitizeWikiField, computeOwnWork, refuseBeforeWriting, parseAuthorField, QIC_DAILY_CAP, QI_MIN_PIXELS, QIC_DESC_MAX, truncateDescription, qicWithLine, qicPickWithinCap, qicTickState, assessmentsInWikitext, findNextFreePotdDate, potdDateStr, qiFactsQuery, qiFactsFromPages, queueRefusal, refusalCode, nominateQueue, QIC_LIST, nominateVicQueue, vicScopeText, VIC_LIST, VIC_PER_RUN, VIC_WEEKLY_CAP, fetchActiveNomsByUser, nomsCountingAgainstCap, activeNomLimitText, activeNomLimitHtml, lockNominationSave, submitNomination, FPC_VOTING_DAYS, FPC_ACTIVE_CAP, fetchGalleryLevel, fpgSubject, fpgCategoryHit, fpgEvidence, fpgRoute, fpgIndex, pickFpGallery, suggestFpGallery, matchGalleryPaths, setupGalleryAutocomplete }; }\n';
src = src.replace( /\n\}\(\) \);\s*$/, exportLine + '\n}() );\n' );
const tmp = path.join( require( 'os' ).tmpdir(), 'cn_export_' + process.pid + '.js' );
fs.writeFileSync( tmp, src );
const M = require( tmp );
const fresh = [];
function freshModule() {
    const f = path.join( require( 'os' ).tmpdir(), 'cn_export_' + process.pid + '_' + fresh.length + '.js' );
    fs.writeFileSync( f, src );
    fresh.push( f );
    return require( f );
}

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
process.on( 'exit', () => fresh.forEach( ( f ) => { try { fs.unlinkSync( f ); } catch ( e ) {} } ) );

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
    ok( 'a description in Vietnamese is not a Valued Image',
        M.assessmentsInWikitext( '{{Information|description={{vi|1=Con dê}}}}' ).isVI === false &&
        M.assessmentsInWikitext( '{{VI|Goats|}}' ).isVI === true );
    ok( 'a Valued Image inside {{Assessments}} is one, scope and all',
        M.assessmentsInWikitext( '{{Assessments|featured=1|quality=1|valued=1|val-nom=A.jpg|val-cat=[[:Category:A|B]]}}' ).isVI === true &&
        M.assessmentsInWikitext( '{{Assessments|featured=1|quality=1}}' ).isVI === false );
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
        // The VI queue: Category:Next VI Nominations by <user>, read by
        // commons-sweep, each file's scope from User:<user>/vic-candidates.json.
        console.log( 'VIC from the queue' );
        ok( 'a scope is the category, shown with the item\'s label and qualified by its description',
            M.vicScopeText( 'Category:Palácio Quitandinha', 'Quitandinha Palace', 'former hotel-casino in Petrópolis, Brazil' ) ===
                '[[:Category:Palácio Quitandinha|Quitandinha Palace]] (former hotel-casino in Petrópolis, Brazil)' &&
            M.vicScopeText( 'Auberge Du Tresor' ) === '[[:Category:Auberge Du Tresor|Auberge Du Tresor]]' &&
            M.vicScopeText( 'Category:X', 'A [[b]] | c' ) === '[[:Category:X|A b  c]]' );
        const plan = { candidates: [
            { file: 'File:Good one.jpg', scopeCategory: 'Category:Palácio Quitandinha', scopeQid: 'Q1', orientation: 'landscape' },
            { file: 'File:Good two.jpg', scopeCategory: 'Category:Auberge Du Tresor', scopeQid: null, orientation: 'portrait' },
            { file: 'File:Before.jpg', scopeCategory: 'Category:Something', scopeQid: null },
            { file: 'File:Taken.jpg', scopeCategory: 'Category:Taken scope', scopeQid: null },
            { file: 'File:Already VI.jpg', scopeCategory: 'Category:Other', scopeQid: null },
            { file: 'File:Good three.jpg', scopeCategory: 'Category:Third', scopeQid: null },
            { file: 'File:SanAgustin-IglesiaFatimaMDP.jpg', scopeCategory: 'Category:Listed', scopeQid: null },
            { file: 'File:Half.jpg', scopeCategory: 'Category:Half', scopeQid: null },
            { file: 'File:Bad scope.jpg', scopeCategory: 'Category:A|B', scopeQid: null },
            { file: 'File:Linked.jpg', scopeCategory: 'Category:Linked scope (Rome)', scopeQid: null }
        ] };
        function vicWiki( opts ) {
            opts = opts || {};
            const w = { posts: [], searched: [] };
            const pages = {};
            pages[ 'User:Tester/vic-candidates.json' ] = opts.plan === undefined ? JSON.stringify( plan ) : opts.plan;
            pages[ M.VIC_LIST ] = vicList;
            pages[ 'Commons:Valued image candidates/Before.jpg' ] = '{{VIC|nominator=[[User:Someone|Someone]]|status=declined}}';
            // Written by an earlier press that stopped before the list line.
            pages[ 'Commons:Valued image candidates/Half.jpg' ] = '{{VIC\n|nominator=[[User:Tester|Tester]]\n|status=nominated <!-- x -->\n}}';
            w.get = function ( q ) {
                if ( q.list === 'search' ) {
                    w.searched.push( q.srsearch );
                    return Promise.resolve( { query: { searchinfo: { totalhits: /Taken_scope/.test( q.srsearch ) ||
                        /^hastemplate:VI insource:\/.*Linked scope \\\(Rome\\\)\/$/.test( q.srsearch ) ? 1 : 0 }, search: [] } } );
                }
                if ( q.prop === 'globalusage' ) {
                    return Promise.resolve( { query: { pages: [ { title: q.titles, globalusage: [
                        { wiki: 'pt.wikipedia.org', title: 'Palácio_Quitandinha', ns: '0' } ] } ] } } );
                }
                if ( q.prop === 'revisions|categories' ) {
                    return Promise.resolve( { query: { pages: [ { title: q.titles, revisions: [ { slots: { main: {
                        content: /Already VI/.test( q.titles ) ? '{{VI|scope=x}}' : '{{Information}}' } } } ] } ] } } );
                }
                const t = q.titles;
                if ( pages[ t ] === undefined ) return Promise.resolve( { query: { pages: [ { title: t, missing: true } ] } } );
                return Promise.resolve( { query: { pages: [ { title: t, revisions: [ { revid: 5, timestamp: '2026-12-17T00:00:00Z',
                    slots: { main: { content: pages[ t ] } } } ] } ] } } );
            };
            w.postWithToken = function ( type, p ) {
                w.posts.push( p );
                if ( opts.failOn && p.title.indexOf( opts.failOn ) !== -1 ) {
                    return Promise.reject( { error: { code: opts.failCode || 'ratelimited', info: 'x' } } );
                }
                pages[ p.title ] = p.text;
                return Promise.resolve( { edit: { result: 'Success' } } );
            };
            return w;
        }
        const realFetch = global.fetch;
        global.fetch = () => Promise.resolve( { json: () => Promise.resolve( { entities: {
            Q1: { labels: { en: { value: 'Quitandinha Palace' } }, descriptions: { en: { value: 'former hotel-casino in Brazil' } } }
        } } ) } );
        const vq = [ 'File:Not planned.jpg', 'File:SanAgustin-IglesiaFatimaMDP.jpg', 'File:Before.jpg', 'File:Taken.jpg', 'File:Bad scope.jpg',
            'File:Good one.jpg', 'File:Good two.jpg', 'File:Good three.jpg' ];
        const vw = vicWiki();
        const vr = await M.nominateVicQueue( vq, vw, { max: 2, pauseMs: 0 } );
        const vcodes = {};
        vr.refused.forEach( ( x ) => { vcodes[ x.title ] = x.code; } );
        ok( 'each refused file says why', vcodes[ 'File:Not planned.jpg' ] === 'noPlan' &&
            vcodes[ 'File:Before.jpg' ] === 'nominatedBefore' && vcodes[ 'File:Taken.jpg' ] === 'scopeTaken' &&
            vcodes[ 'File:Bad scope.jpg' ] === 'noPlan' && vcodes[ 'File:SanAgustin-IglesiaFatimaMDP.jpg' ] === 'listed',
            JSON.stringify( vcodes ) );
        ok( 'the first two good files are nominated, the third not even read',
            vr.done.join( '|' ) === 'File:Good one.jpg|File:Good two.jpg' &&
            !vw.searched.some( ( q ) => /Third/.test( q ) ), JSON.stringify( vr.done ) );
        const sub1 = vw.posts.filter( ( p ) => p.title === 'Commons:Valued image candidates/Good one.jpg' )[ 0 ];
        ok( 'the subpage carries the scope from Wikidata, the usage and the orientation',
            sub1 && sub1.createonly === 1 &&
            sub1.text.indexOf( '|scope=[[:Category:Palácio Quitandinha|Quitandinha Palace]] (former hotel-casino in Brazil)\n' ) !== -1 &&
            sub1.text.indexOf( '* [[:pt:Palácio Quitandinha]]' ) !== -1 && /\|orientation=landscape /.test( sub1.text ) &&
            /\|reason=best in scope\n/.test( sub1.text ), sub1 && sub1.text );
        const sub2 = vw.posts.filter( ( p ) => p.title === 'Commons:Valued image candidates/Good two.jpg' )[ 0 ];
        ok( 'without an item the scope is the category alone',
            sub2 && sub2.text.indexOf( '|scope=[[:Category:Auberge Du Tresor|Auberge Du Tresor]]\n' ) !== -1 &&
            /\|orientation=portrait /.test( sub2.text ), sub2 && sub2.text );
        ok( 'each nomination is a subpage and a line on the list, four edits for two',
            vw.posts.length === 4 && vw.posts.filter( ( p ) => p.title === M.VIC_LIST ).length === 2 );
        const vd = vicWiki();
        const vdr = await M.nominateVicQueue( vq, vd, { dryRun: true, max: 3 } );
        ok( 'a dry run writes nothing and says the scopes it would write, no more than the day allows',
            vd.posts.length === 0 && vdr.picked.length === 2 &&
            /Quitandinha Palace/.test( vdr.scopes[ 'File:Good one.jpg' ] ), JSON.stringify( vdr ) );
        const vl = vicWiki();
        const vlr = await M.nominateVicQueue( [ 'File:Linked.jpg' ], vl, { pauseMs: 0 } );
        ok( 'a VI in a subcategory that names the scope holds it', vl.posts.length === 0 &&
            vlr.refused[ 0 ] && vlr.refused[ 0 ].code === 'scopeTaken', JSON.stringify( vlr ) + JSON.stringify( vl.searched ) );
        ok( 'a scope is also looked for where a Valued Image shares one {{Assessments}} with its other awards',
            vl.searched.some( ( q ) => /^hastemplate:Assessments insource:\/valued \*= \*1\/ incategory:Linked_scope_\(Rome\)$/.test( q ) ) &&
            vl.searched.some( ( q ) => /^hastemplate:Assessments insource:\/val-cat \*=\[\^\\n\]\*Linked scope \\\(Rome\\\)\/$/.test( q ) ), JSON.stringify( vl.searched ) );
        ok( 'two a day and ten a week, measured on how VIC is used', M.VIC_PER_RUN === 2 && M.VIC_WEEKLY_CAP === 10 );
        function madeWiki( today, earlier ) {
            const w = vicWiki(), get = w.get, now = Date.now();
            const day0 = new Date(); day0.setUTCHours( 0, 0, 0, 0 );
            w.get = ( q ) => {
                if ( q.list !== 'usercontribs' ) return get( q );
                const c = [];
                for ( let i = 0; i < today; i++ ) c.push( { title: 'Commons:Valued image candidates/T' + i + '.jpg',
                    timestamp: new Date( Math.max( day0.getTime() + 1000, now - 1000 ) ).toISOString() } );
                for ( let i = 0; i < earlier; i++ ) c.push( { title: 'Commons:Valued image candidates/E' + i + '.jpg',
                    timestamp: new Date( day0.getTime() - 86400000 ).toISOString() } );
                c.push( { title: 'Commons:Valued image candidates/candidate list', timestamp: new Date( now - 1000 ).toISOString() } );
                c.push( { title: 'Commons:Featured picture candidates/File:X.jpg', timestamp: new Date( now - 1000 ).toISOString() } );
                return Promise.resolve( { query: { usercontribs: c } } );
            };
            return w;
        }
        const one = madeWiki( 1, 0 );
        const oneR = await M.nominateVicQueue( vq, one, { pauseMs: 0 } );
        ok( 'one already today leaves one', oneR.done.join() === 'File:Good one.jpg', JSON.stringify( oneR.done ) );
        const two = madeWiki( 2, 0 );
        const twoR = await M.nominateVicQueue( vq, two, { pauseMs: 0 } );
        ok( 'two today: nothing is nominated, nothing even read', twoR.done.length === 0 && two.posts.length === 0 &&
            two.searched.length === 0 );
        const week = madeWiki( 0, 9 );
        const weekR = await M.nominateVicQueue( vq, week, { pauseMs: 0 } );
        ok( 'nine this week leaves one today', weekR.done.join() === 'File:Good one.jpg', JSON.stringify( weekR.done ) );
        const full = madeWiki( 0, 10 );
        const fullR = await M.nominateVicQueue( vq, full, { pauseMs: 0 } );
        ok( 'ten this week: none', fullR.done.length === 0 && full.posts.length === 0 );
        const broken = vicWiki(), bget = broken.get;
        broken.get = ( q ) => q.list === 'usercontribs' ? Promise.reject( 'http' ) : bget( q );
        let brokenErr = null;
        await M.nominateVicQueue( vq, broken, { pauseMs: 0 } ).then( () => {}, ( e ) => { brokenErr = e; } );
        ok( 'a count that cannot be read nominates nothing', brokenErr === 'http' && broken.posts.length === 0 );
        const vh = vicWiki();
        const vhr = await M.nominateVicQueue( [ 'File:Half.jpg' ], vh, { pauseMs: 0 } );
        ok( 'a nomination left without its list line is finished, not dropped',
            vhr.done.join() === 'File:Half.jpg' && vh.posts.length === 1 && vh.posts[ 0 ].title === M.VIC_LIST &&
            /\|Half\.jpg\n<!--ADD NEW NOMINATIONS ABOVE THIS LINE--->/.test( vh.posts[ 0 ].text ), JSON.stringify( vhr ) );
        const va = vicWiki();
        const vaR = await M.nominateVicQueue( [ 'File:Already VI.jpg' ], va, { pauseMs: 0 } );
        ok( 'a Valued Image already is nominated for another scope', vaR.done.join() === 'File:Already VI.jpg' );
        const vs = vicWiki();
        const realGet = vs.get;
        vs.get = ( q ) => q.list === 'search' ? Promise.resolve( { query: {} } ) : realGet( q );
        const vsr = await M.nominateVicQueue( [ 'File:Good two.jpg' ], vs, { pauseMs: 0 } );
        ok( 'a search that gives no count is no answer: the file waits',
            vs.posts.length === 0 && vsr.refused[ 0 ].code === 'unreadable', JSON.stringify( vsr ) );
        ok( 'nothing from Wikidata reaches the wikitext as markup',
            M.vicScopeText( 'Category:X', 'a ~~~~ <!-- b', '<noinclude>c</noinclude>' ) === '[[:Category:X|a  !-- b]] (noincludec/noinclude)' &&
            M.vicScopeText( 'Category:A|B' ) === '' );
        const vf = vicWiki( { failOn: 'Good one.jpg' } );
        const vfr = await M.nominateVicQueue( vq, vf, { max: 2, pauseMs: 0 } );
        ok( 'a nomination that cannot be written stays in the queue and the next is still written',
            vfr.done.join( '|' ) === 'File:Good two.jpg' &&
            vfr.refused.some( ( x ) => x.title === 'File:Good one.jpg' && x.code === 'failed' ), JSON.stringify( vfr ) );
        let ended = null;
        await M.nominateVicQueue( vq, vicWiki( { failOn: 'Good one.jpg', failCode: 'assertuserfailed' } ), { max: 2, pauseMs: 0 } )
            .then( () => {}, ( e ) => { ended = e; } );
        ok( 'a session that has ended stops the run', ended && ended.error.code === 'assertuserfailed' );
        let bad = null;
        await M.nominateVicQueue( vq, vicWiki( { plan: '{not json' } ) ).then( () => {}, ( e ) => { bad = e; } );
        ok( 'a plan that is not JSON is said so, nothing nominated', bad && /not valid JSON/.test( bad.message ) );
        global.fetch = realFetch;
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
    {
        // The gallery tree of the FP dialog. On 2026-12-09 the user reported
        // rows shown twice: nine of the pages under Commons:Featured
        // pictures/ were redirects, listed as galleries of their own beside
        // the gallery they lead to.
        console.log( 'FP gallery tree: one row per gallery' );
        const FPP = 'Commons:Featured pictures/';
        const titles = [ 'Animals', 'Animals/Birds', 'Objects', 'objects', 'Places', 'Places/Architecture',
            'Places/Architecute', 'Places/Architecture/Exteriors', 'Places/Satellite images', 'Places/satelite images',
            'Objects/Rocks and Minerals', 'Objects/Rocks and minerals', 'Objects/Sculptures', 'de', 'de/Pflanzen' ].map( ( t ) => FPP + t );
        const redirects = [ 'objects', 'Places/Architecute', 'Places/satelite images', 'Objects/Rocks and Minerals',
            'Objects/Rocks and minerals' ].map( ( t ) => FPP + t );
        const asked = [];
        // Answers as Commons does: redirects are left out only when asked.
        const treeApi = {
            get: ( q ) => {
                asked.push( q );
                if ( q.list === 'allpages' ) {
                    const pre = 'Commons:' + q.apprefix;
                    return Promise.resolve( { query: { allpages: titles.filter( ( t ) => t.indexOf( pre ) === 0 &&
                        !( q.apfilterredir === 'nonredirects' && redirects.indexOf( t ) >= 0 ) ).map( ( t ) => ( { title: t } ) ) } } );
                }
                if ( q.action === 'parse' ) {
                    return Promise.resolve( { parse: { sections: [
                        { level: '2', line: 'Gallery of Exteriors' },
                        { level: '2', line: 'France' },
                        { level: '3', line: '<i>Churches</i>' },
                        { level: '2', line: 'Italy' },
                        { level: '3', line: 'Churches' },
                        { level: '3', line: 'Subfamily : Foo' },
                        { level: '4', line: 'Image counts' }
                    ] } } );
                }
                return Promise.reject( new Error( 'unexpected request' ) );
            }
        };
        const root = await M.fetchGalleryLevel( '', treeApi );
        ok( 'the top level lists each gallery once: no redirect, no language index',
            root.children.join( '|' ) === 'Animals|Objects|Places' && root.sections.length === 0, JSON.stringify( root ) );
        const places = await M.fetchGalleryLevel( 'Places', treeApi );
        ok( 'a misspelt redirect is not listed beside the gallery it leads to',
            places.children.join( '|' ) === 'Places/Architecture|Places/Satellite images', places.children.join( '|' ) );
        const objects = await M.fetchGalleryLevel( 'Objects', treeApi );
        ok( 'two redirects that differ only in case are not listed at all',
            objects.children.join( '|' ) === 'Objects/Sculptures', objects.children.join( '|' ) );
        ok( 'the page list is asked without redirects',
            asked.filter( ( q ) => q.list === 'allpages' ).every( ( q ) => q.apfilterredir === 'nonredirects' ) );
        const ext = await M.fetchGalleryLevel( 'Places/Architecture/Exteriors', treeApi );
        ok( 'a heading that comes twice on the page is listed once, the page-name heading and level 4 not at all',
            ext.sections.join( '|' ) === 'France|Churches|Italy|Subfamily : Foo', ext.sections.join( '|' ) );
    }
    {
        // The gallery the FP dialog fills in. On 2026-12-09 the user reported
        // wrong ones; the cases below are pictures promoted in 2026 that the
        // old suggestion got wrong, most of them the user's own.
        console.log( 'FP gallery suggestion' );
        const icons = {};
        [ 'Animals', 'Animals/Birds', 'Animals/Mammals', 'Animals/Mammals/Carnivora', 'Animals/Reptiles', 'Animals/Amphibians',
            'Plants', 'Plants/Asterales', 'Plants/Rosales', 'Places', 'Places/Natural', 'Places/Gardens', 'Places/Cemeteries',
            'Places/Architecture', 'Places/Architecture/Religious buildings', 'Places/Architecture/Exteriors',
            'Places/Architecture/Cityscapes', 'Places/Interiors', 'Places/Interiors/Religious buildings',
            'Places/Interiors/Religious buildings/Ceilings', 'Objects', 'Objects/Architectural elements', 'Objects/Sculptures',
            'Objects/Vehicles/Rail vehicles', 'Objects/Vehicles/Air transport', 'People', 'Sports', 'Historical',
            'Historical/1900s', 'Historical/People', 'Photo techniques/Black and White', 'Non-photographic media/People',
            'Non-photographic media/Religion', 'Non-photographic media/Others' ].forEach( ( p ) => { icons[ p ] = 'Icon.jpg'; } );
        const pages = Object.keys( icons ).concat( [ 'Places/Natural/Norway', 'Animals/Mammals/sandbox',
            'Places/Panoramas/File:Tillenberg.jpg', 'de', 'chronological/2026' ] );
        const index = M.fpgIndex( icons, pages );
        ok( 'the galleries are the gallery pages: no sandbox, file-named page, translation or list',
            Object.keys( index.pages ).length === Object.keys( icons ).length + 1 && index.pages[ 'Places/Natural/Norway' ] &&
            !index.pages[ 'Animals/Mammals/sandbox' ] && !index.pages.de && !index.pages[ 'chronological/2026' ] );
        ok( 'a living gallery is known by its name', index.living.carnivora === 'Animals/Mammals/Carnivora' );

        const sub = M.fpgSubject( 'Aircraft formation flight of the Red Arrows (BAE Hawk) in the sky' );
        ok( 'a category is about its first words, brackets after them set aside',
            sub.text === ' aircraft formation flight ' && sub.paren.trim() === '', JSON.stringify( sub ) );
        const ship = M.fpgSubject( 'Aurora (ship, 1900) in Saint Petersburg' );
        ok( 'brackets right after the subject are kept', ship.text === ' aurora ' && ship.paren === ' ship 1900 ', JSON.stringify( ship ) );
        ok( 'a frame around the subject is taken off', M.fpgSubject( 'Front views of the Nike of Samothrace' ).text === ' nike ' );
        const hit = ( c ) => {
            const h = M.fpgCategoryHit( c, index, false );
            return h ? h.path + ( h.generic ? ' (general)' : '' ) : null;
        };
        ok( '"Van" in a name is not a van', hit( 'Jardin botanique Roger-Van den Hende' ) === 'Places/Gardens', hit( 'Jardin botanique Roger-Van den Hende' ) );
        ok( 'an animal\'s name followed by a number is a product\'s', hit( 'Dassault Falcon 2000 in 2026' ) === null, hit( 'Dassault Falcon 2000 in 2026' ) );
        ok( 'a train\'s class wins over what the train is named after',
            hit( 'GWR 4073 Class 4079 Pendennis Castle at Didcot Railway Centre' ) === 'Objects/Vehicles/Rail vehicles' );
        ok( 'a trade in brackets says who the person is', hit( 'Aidan (singer)' ) === 'People', hit( 'Aidan (singer)' ) );
        ok( 'a ship\'s brackets win over its name', hit( 'Aurora (ship, 1900) in Saint Petersburg' ) === 'Objects/Vehicles/Water transport',
            hit( 'Aurora (ship, 1900) in Saint Petersburg' ) );
        ok( 'a church named after a saint is a church, not a painting',
            hit( 'Interior of Église Saint-Thomas-d\'Aquin (Québec)' ) === 'Places/Architecture/Religious buildings' );
        ok( 'a Roman temple is a building, not a religious one', hit( 'Capitoline temple in Dougga' ) === 'Places/Architecture/Exteriors' );
        ok( 'a view from a mountain is a landscape, from elsewhere a cityscape',
            hit( 'Views from Alpkopf (Lechtal Alps)' ) === 'Places/Natural (general)' &&
            hit( 'Views from Riegrovy sady' ) === 'Places/Architecture/Cityscapes (general)' );
        ok( 'dates, prey, art and quality marks say nothing',
            [ 'September 2026 in Paris', 'Bufo bufo as prey', 'Roosters in art', 'Quality images of churches' ].every( ( c ) => hit( c ) === null ) );
        ok( 'a month that names a phenomenon is read', hit( 'October 2024 solar storms in Poland' ) === 'Natural phenomena' );
        ok( 'a taxon found up the tree is its gallery', hit( 'Carnivora' ) === 'Animals/Mammals/Carnivora' );
        // Found wrong in the pictures promoted from March to May 2026.
        ok( 'Münster the city is not a minster; Freiburger Münster is',
            hit( 'Fernmeldeturm Münster (remote view)' ) === 'Places/Architecture/Towers' && hit( 'Hafen Münster' ) === null &&
            hit( 'Freiburger Münster' ) === 'Places/Architecture/Religious buildings', hit( 'Hafen Münster' ) );
        ok( 'chess sets, monstrances and organs are objects',
            [ 'Chess games', 'Staunton Chess Set', 'Monstrances in North Rhine-Westphalia', 'Stift Herzogenburg pipe organ' ]
                .every( ( c ) => hit( c ) === 'Objects' ), [ 'Chess games', 'Monstrances in North Rhine-Westphalia' ].map( hit ).join( ', ' ) );
        ok( 'a favela is a cityscape, an Italian portal an architectural element',
            hit( 'Slums in Rio de Janeiro' ) === 'Places/Architecture/Cityscapes' && hit( 'Portale di San Giorgio' ) === 'Objects/Architectural elements' );
        ok( 'Hindu gods are religious art', hit( 'Shiva with tiger skin' ) === 'Non-photographic media/Religion' &&
            hit( 'Hindu paintings in the Metropolitan Museum of Art' ) === 'Non-photographic media/Religion' );
        ok( 'the Library of Congress is not a library interior: its cartoons are cartoons',
            hit( 'French Political Cartoon Collection (Library of Congress)' ) === 'Non-photographic media/People' );

        const ev = ( cats ) => M.fpgEvidence( 'Picture', cats, false );
        ok( 'inside and looking up', ev( [ 'Interior of Berlin Cathedral', 'Dome of Berlin Cathedral' ] ).ceiling === true &&
            ev( [ 'Exterior of Berlin Cathedral', 'Berlin Cathedral at night' ] ).inside === false );
        ok( 'a German altar is inside, Gibraltar is not', ev( [ 'Pfarrkirche Eggenburg - Elisabethaltar' ] ).inside === true &&
            ev( [ 'Rock of Gibraltar' ] ).inside === false );
        ok( 'a painting is not a photograph', ev( [ 'Paintings by Edouard Toudouze' ] ).nonPhoto === true );
        ok( 'a work named after Christ and its maker is a painting, unless sculpture is said',
            ev( [ 'Christ at the Column by Antonello da Messina (Louvre RF 1992-10)' ] ).nonPhoto === true &&
            ev( [ 'Saint Longinus by Bernini', 'Marble sculptures in Rome' ] ).nonPhoto === false &&
            ev( [ 'Christ Church by Christopher Wren' ] ).nonPhoto === false );
        ok( 'a political cartoon is not a photograph', ev( [ 'French Political Cartoon Collection (Library of Congress)' ] ).nonPhoto === true );
        const oldOf = ( title, cats ) => M.fpgEvidence( title, cats, false ).old;
        ok( 'Nadar, Gallica, the Library of Congress, retouching and a decade of the 1800s say old',
            oldOf( 'Guzman Blanco, Antonio, Gallica, Nadar', [] ) && oldOf( 'Portrait', [ 'Portrait photographs of men by Nadar' ] ) &&
            oldOf( 'A sure horse LCCN2002695764-restored', [] ) && oldOf( 'Portrait', [ 'Retouched photographs' ] ) &&
            oldOf( 'Scherzo di Follia - Pierson Castiglione - 1860s', [] ) );
        ok( 'a building restored, a 1925 car shown in 2024 and 1860s architecture do not',
            !oldOf( 'Window', [ 'Wooden palace of tsar Alexey (restored)' ] ) && !oldOf( 'Ford Model T 1925 at a 2024 show', [] ) &&
            !oldOf( 'Town hall', [ '1860s architecture in Germany' ] ) );
        ok( 'a photograph dated before 1980 is old; a 1950s building is not',
            ev( [ 'June 1944 in the Battle of Normandy' ] ).old === true && ev( [ 'June 1944 in the Battle of Normandy' ] ).century === '1900s' &&
            ev( [ '1950s buildings in Kyiv' ] ).old === false );
        const route = ( p, e ) => M.fpgRoute( p, Object.assign( { inside: false, ceiling: false, nonPhoto: false, old: false, century: '' }, e ) );
        ok( 'a church seen from inside, and its ceiling',
            route( 'Places/Architecture/Religious buildings', { inside: true } ) === 'Places/Interiors/Religious buildings' &&
            route( 'Places/Architecture/Religious buildings', { inside: true, ceiling: true } ) === 'Places/Interiors/Religious buildings/Ceilings' );
        ok( 'a palace\'s ceiling is an architectural element, its hall an interior',
            route( 'Places/Architecture/Palaces', { inside: true, ceiling: true } ) === 'Objects/Architectural elements' &&
            route( 'Places/Architecture/Palaces', { inside: true } ) === 'Places/Interiors' );
        ok( 'a painting of people or sport goes to people, of a church to religion, of a place to exteriors',
            route( 'People/Portrait', { nonPhoto: true } ) === 'Non-photographic media/People' &&
            route( 'Sports', { nonPhoto: true } ) === 'Non-photographic media/People' &&
            route( 'Places/Architecture/Religious buildings', { nonPhoto: true } ) === 'Non-photographic media/Religion' &&
            route( 'Places/Natural', { nonPhoto: true } ) === 'Non-photographic media/Exteriors' );
        ok( 'an old photograph goes to its century, of people to historical people',
            route( 'Places/Natural', { old: true, century: '1900s' } ) === 'Historical/1900s' &&
            route( 'People', { old: true, century: '1900s' } ) === 'Historical/People' );

        // Commons as the walk sees it: each category's visible parents.
        const parents = {
            "Rosa 'Graham Thomas'": [ 'Rosa cultivars' ],
            "Cosmos bipinnatus 'Double Click'": [ 'Cosmos bipinnatus' ],
            'Cosmos bipinnatus': [ 'Cosmos (plant)' ],
            'Cosmos (plant)': [ 'Asteraceae' ],
            Asteraceae: [ 'Asterales' ],
            'Tremarctos ornatus': [ 'Tremarctos' ],
            Tremarctos: [ 'Ursidae' ],
            Ursidae: [ 'Carnivora' ],
            'Front views of the Nike of Samothrace': [ 'Nike of Samothrace' ],
            // As on Commons: eleven parents above it say sculpture.
            'Nike of Samothrace': [ 'Hellenistic sculptures', 'Marble sculptures in the Louvre', 'Sculptures of Nike',
                'Ancient Greek sculptures in the Louvre', 'Sculptures of women in France', 'Winged sculptures',
                'Sculptures in the Denon Wing', 'Statues of goddesses', 'Sculptures in Paris', 'Ancient Greek sculptures by name',
                'Sculptures with missing heads' ],
            'Landing of Nike of Samothrace - Louvre museum (room 703)': [ 'Stair landings', 'Escalier Daru (Louvre)' ],
            '2026 in Nordland': [ '2026 in Norway', 'Nordland' ],
            Himmeltindan: [ 'Mountains of Nordland', 'Mountains of Norway' ]
        };
        const asked = [];
        const walkApi = { get: ( q ) => {
            asked.push( q );
            if ( q.list === 'allpages' ) {
                return Promise.resolve( { query: { allpages: pages.map( ( p ) => ( { title: 'Commons:Featured pictures/' + p } ) ) } } );
            }
            if ( q.prop === 'categories' ) {
                return Promise.resolve( { query: { pages: String( q.titles ).split( '|' ).map( ( t ) => {
                    const name = t.replace( /^Category:/, '' );
                    return parents[ name ] ? { title: t, categories: parents[ name ].map( ( c ) => ( { title: 'Category:' + c } ) ) } :
                        { title: t, missing: true };
                } ) } } );
            }
            return Promise.reject( new Error( 'unexpected request' ) );
        } };
        const down = { get: () => Promise.reject( new Error( 'offline' ) ) };
        const offline = await M.suggestFpGallery( 'File:Notre-Dame.jpg', [ 'Churches in Paris' ], icons, down );
        ok( 'Commons unreadable: the file\'s own categories still say it, and nothing throws',
            offline === 'Places/Architecture/Religious buildings', offline );
        const cases = [
            [ 'a rose in a botanical garden is a rose', "File:Rosa hybrida 'Graham Thomas' in Jardin universitaire Roger-Van den Hende, Quebec.jpg",
                [ '2022 in Quebec', 'Jardin botanique Roger-Van den Hende', "Rosa 'Graham Thomas'" ], 'Plants/Rosales' ],
            [ 'a flower found up its taxonomy beats the garden it grows in', 'File:Cosmos bipinnatus in Jardin universitaire Roger-Van den Hende, Quebec.jpg',
                [ "Cosmos bipinnatus 'Double Click'", 'Flowers of Quebec', 'Jardin botanique Roger-Van den Hende' ], 'Plants/Asterales' ],
            [ 'a bear in a zoo is a carnivore', 'File:Tremarctos ornatus in Jardim Zoológico de Curitiba.jpg',
                [ 'Jardim Zoológico de Curitiba', 'Tremarctos ornatus' ], 'Animals/Mammals/Carnivora' ],
            [ 'a statue on a stair landing is a sculpture when its parents agree', 'File:Nike of Samothrace, Paris, Louvre.jpg',
                [ 'Front views of the Nike of Samothrace', 'Landing of Nike of Samothrace - Louvre museum (room 703)' ], 'Objects/Sculptures' ],
            [ 'a church interior is one', 'File:Photographs of Église Saint-Thomas-d\'Aquin, Québec, Canada 08.jpg',
                [ 'February 2021 in Quebec City', 'Interior of Église Saint-Thomas-d\'Aquin (Québec)' ], 'Places/Interiors/Religious buildings' ],
            [ 'a cathedral\'s dome from inside is a ceiling', 'File:Catedral, Berlín, Alemania, 2026-05-02, DD 16-18 HDR.jpg',
                [ 'Dome of Berlin Cathedral', 'Interior of Berlin Cathedral' ], 'Places/Interiors/Religious buildings/Ceilings' ],
            [ 'a mountain goes to its country\'s page', 'File:Himmeltindan from Smoerdalskammen (3).jpg',
                [ '2026 in Nordland', 'Himmeltindan' ], 'Places/Natural/Norway' ],
            [ 'a telephone in a garden is an object: the file name says so', 'File:Telephone_in_the_Botanical_Garden_of_Sao_Paulo.jpg',
                [ 'Jardim Botânico de São Paulo', 'Orelhões in São Paulo (city)' ], 'Objects' ],
            [ 'trees named six times do not outvote the cemetery', 'File:Dülmen, Mühlenwegfriedhof -- 2012 -- 8083.jpg',
                [ 'Cemeteries in Germany photographed in 2012', 'Mühlenweg-Friedhof (Dülmen)', 'Trees in Dülmen-Mitte', 'Trees in cemeteries',
                    'Trees in summer in Dülmen', 'Trees with blue sky background', 'Trees in North Rhine-Westphalia in September 2012',
                    'Trees in summer 2012 in North Rhine-Westphalia' ], 'Places/Cemeteries' ],
            [ 'black and white photographs go to their gallery', 'File:Zeedijk bij Koehool. 27-07-2026. (d.j.b.) 04.jpg',
                [ 'Black and white photographs of Friesland', 'Black and white photographs of clouds',
                    'Black and white photographs of landscapes in the Netherlands', 'Wadden Sea' ], 'Photo techniques/Black and White' ],
            [ 'a painting of women is a painting of people', 'File:Fleurs d\'automne - Edouard Toudouze.jpg',
                [ 'Paintings by Edouard Toudouze', 'Portrait paintings of women' ], 'Non-photographic media/People' ],
            [ 'an old photograph is historical', 'File:2nd Infantry Division, Omaha Beach, June 1944.jpg',
                [ 'June 1944 in the Battle of Normandy', 'Beaches of Normandy' ], 'Historical/1900s' ],
            [ 'a locomotive named Pendennis Castle is a rail vehicle', 'File:At Didcot Railway Centre 2024 060 - Pendennis Castle.jpg',
                [ 'GWR 4073 Class 4079 Pendennis Castle at Didcot Railway Centre' ], 'Objects/Vehicles/Rail vehicles' ],
            [ 'a Dassault Falcon is an aircraft', 'File:Dassault Falcon 2000S EASY II.jpg',
                [ 'Dassault Falcon 2000 in 2026', 'OY-SWO (aircraft)' ], 'Objects/Vehicles/Air transport' ],
            [ 'nothing said, nothing filled in', 'File:IMG_0001.jpg', [ 'Kenzhekol2' ], null ],
            // The user's own pictures promoted from March to May 2026.
            [ 'a painting of Christ at the column is religious art, not a column', 'File:Christ at the Column by Antonello da Messina (Louvre RF 1992-10).jpg',
                [ 'Christ at the Column by Antonello da Messina (Louvre RF 1992-10)' ], 'Non-photographic media/Religion' ],
            [ 'chess pieces are objects, not sport', 'File:Chess game Staunton No. 6 perfil view 8.jpg',
                [ 'Chess games', 'Chess pieces', 'Chess sets', 'Chess starting position', 'Chessboards', 'Focus stacked image', 'Staunton Chess Set' ], 'Objects' ],
            [ 'a woman praying in a church is a person', 'File:Praying woman in Evangel Pentecostal Church Quebec City, Canada.jpg', [], 'People' ],
            [ 'a favela is a cityscape', 'File:Rocinha, Rio de Janeiro Project.jpg', [ '2024 in Rio de Janeiro', 'Rocinha', 'Slums in Rio de Janeiro' ],
                'Places/Architecture/Cityscapes' ],
            [ 'a painting of Krishna is religious art', 'File:Anonymous - Krishna and the Gopis Take Shelter from the Rain - 1991.94 - Metropolitan Museum of Art.jpg',
                [ 'Hindu paintings in the Metropolitan Museum of Art', 'Paintings of Krishna and the Gopis', 'Rajput paintings in the Metropolitan Museum of Art' ],
                'Non-photographic media/Religion' ],
            [ 'a portrait by Nadar is historical', 'File:Guzman Blanco, Antonio, Gallica, Nadar.jpg',
                [ 'Antonio Guzmán Blanco', 'Portrait photographs of men by Nadar', 'Retouched photographs' ], 'Historical/People' ]
        ];
        for ( const c of cases ) {
            const got = await M.suggestFpGallery( c[ 1 ], c[ 2 ], icons, walkApi );
            ok( c[ 0 ], got === c[ 3 ], got + ' != ' + c[ 3 ] );
        }
        ok( 'it only reads: the gallery list and categories\' parents',
            asked.every( ( q ) => q.action === 'query' && ( q.list === 'allpages' || q.prop === 'categories' ) ) &&
            asked.filter( ( q ) => q.list === 'allpages' ).every( ( q ) => q.apfilterredir === 'nonredirects' ) );
        ok( 'the gallery list is read once a session', asked.filter( ( q ) => q.list === 'allpages' ).length === 1,
            asked.filter( ( q ) => q.list === 'allpages' ).length );

        const known = Object.keys( index.pages );
        ok( 'the autocomplete offers galleries that start with what was typed, then those with a part that does',
            M.matchGalleryPaths( known, 'places/a' ).join( '|' ) === 'Places/Architecture|Places/Architecture/Cityscapes|' +
            'Places/Architecture/Exteriors|Places/Architecture/Religious buildings' &&
            M.matchGalleryPaths( known, 'Rosales' ).join( '|' ) === 'Plants/Rosales' &&
            M.matchGalleryPaths( known, 'buildings' ).length === 3 &&
            M.matchGalleryPaths( known, 'buildings' ).every( ( p ) => / buildings/.test( p ) ),
            M.matchGalleryPaths( known, 'places/a' ).join( '|' ) );
        ok( 'ten at most, and nothing for nothing typed', M.matchGalleryPaths( known, 'p' ).length === 10 &&
            M.matchGalleryPaths( known, '  ' ).length === 0 );

        // The weights, on categories as fpgWalk gives them.
        const pick = ( title, origins ) => M.pickFpGallery( title, [], { origins: origins, names: {} }, index );
        const gardenAbove = { hits: [ { path: 'Places/Gardens', generic: false } ], depth: 3, key: 'gardens' };
        ok( 'the file name\'s subject counts twice what comes after it',
            pick( 'File:Sculpture in a park.jpg', [ gardenAbove ] ) === 'Objects/Sculptures',
            pick( 'File:Sculpture in a park.jpg', [ gardenAbove ] ) );
        const rose = { hits: [ { path: 'Plants/Rosales', generic: false, living: true, taxon: true } ], depth: 2, key: 'rosa' };
        const garden = { hits: [ { path: 'Places/Gardens', generic: false } ], depth: 0, key: 'jardin botanique' };
        const parkAbove = { hits: [ { path: 'Places/Gardens', generic: true } ], depth: 1, key: 'parks' };
        ok( 'a plant in a garden is the plant, though the garden is named more',
            pick( 'File:IMG 1.jpg', [ rose, garden, parkAbove ] ) === 'Plants/Rosales', pick( 'File:IMG 1.jpg', [ rose, garden, parkAbove ] ) );
        ok( 'and the garden is the garden when no plant is named',
            pick( 'File:IMG 1.jpg', [ garden, parkAbove ] ) === 'Places/Gardens' );
    }
    {
        // The gallery field's suggestions, as the user types. Commons' own
        // prefix search offers the redirects too ("Objects/Rocks and
        // Minerals" beside "Objects/Rocks and minerals"); the field offers
        // the gallery pages.
        console.log( 'FP gallery field: suggestions as the user types' );
        const galleries = [ 'Objects', 'Objects/Rocks and minerals', 'Objects/Sculptures', 'Plants', 'Plants/Rosales', 'Places',
            'Places/Gardens', 'Places/Architecture', 'Places/Architecture/Religious buildings' ];
        const template = galleries.map( ( p ) => '* [[File:Icon.jpg|20px]] [[Commons:Featured pictures/' + p + '|' + p + ']]' ).join( '\n' );
        const redirect = 'Commons:Featured pictures/Objects/Rocks and Minerals';
        function fieldApi( asked, templateReadable ) {
            return { get: ( q ) => {
                asked.push( q );
                if ( q.titles === 'Template:Commons FP galleries' ) {
                    return templateReadable ? Promise.resolve( { query: { pages: [ { revisions: [ { slots: { main: { content: template } } } ] } ] } } ) :
                        Promise.reject( new Error( 'offline' ) );
                }
                if ( q.list === 'allpages' ) {
                    const all = galleries.map( ( p ) => 'Commons:Featured pictures/' + p ).concat( q.apfilterredir === 'nonredirects' ? [] : [ redirect ] );
                    return Promise.resolve( { query: { allpages: all.map( ( t ) => ( { title: t } ) ) } } );
                }
                if ( q.list === 'prefixsearch' ) {
                    // As Commons answers it: a jQuery promise, redirects in.
                    const typed = q.pssearch.toLowerCase();
                    const res = { query: { prefixsearch: galleries.map( ( p ) => 'Commons:Featured pictures/' + p ).concat( [ redirect,
                        'Commons:Featured pictures/Places/Panoramas/File:Tillenberg.jpg' ] ).filter( ( t ) => t.toLowerCase().indexOf( typed ) === 0 )
                        .map( ( t ) => ( { title: t } ) ) } };
                    const jq = { done: ( f ) => { f( res ); return jq; }, fail: () => jq };
                    return jq;
                }
                return Promise.reject( new Error( 'unexpected request' ) );
            } };
        }
        function field() {
            const on = {};
            const input = { value: '', addEventListener: ( t, f ) => { on[ t ] = f; }, focus() {}, dispatchEvent() {} };
            const list = { hidden: true, items: [], appendChild: ( c ) => { list.items.push( c ); } };
            Object.defineProperty( list, 'innerHTML', { get: () => '', set: () => { list.items = []; } } );
            return {
                input, list,
                type: async ( text ) => {
                    input.value = text;
                    on.input();
                    await new Promise( ( r ) => setTimeout( r, 260 ) );
                    return list.hidden ? [] : list.items.map( ( i ) => String( i.innerHTML ).replace( /<[^>]+>/g, '' ) );
                }
            };
        }
        const asked = [];
        const A = freshModule();
        const f = field();
        A.setupGalleryAutocomplete( f.input, f.list, fieldApi( asked, true ) );
        const rocks = await f.type( 'Objects/Rocks' );
        ok( 'a gallery is offered once, never its redirect', rocks.join( '|' ) === 'Objects/Rocks and minerals', rocks.join( '|' ) );
        const rosales = await f.type( 'Rosales' );
        ok( 'a gallery is found by its last part', rosales.join( '|' ) === 'Plants/Rosales', rosales.join( '|' ) );
        const pl = await f.type( 'Places/' );
        ok( 'the galleries below what was typed, in order', pl.join( '|' ) === 'Places/Architecture|Places/Architecture/Religious buildings|Places/Gardens',
            pl.join( '|' ) );
        ok( 'the galleries are read once, and Commons\' prefix search is not asked',
            asked.filter( ( q ) => q.titles === 'Template:Commons FP galleries' ).length === 1 &&
            asked.filter( ( q ) => q.list === 'allpages' ).length === 1 && !asked.some( ( q ) => q.list === 'prefixsearch' ) );
        const asked2 = [];
        const B = freshModule();
        const g = field();
        B.setupGalleryAutocomplete( g.input, g.list, fieldApi( asked2, false ) );
        const fallback = await g.type( 'Places/' );
        ok( 'galleries unreadable: Commons\' prefix search still suggests, file-named pages left out',
            asked2.some( ( q ) => q.list === 'prefixsearch' ) &&
            fallback.join( '|' ) === 'Places/Gardens|Places/Architecture|Places/Architecture/Religious buildings', fallback.join( '|' ) );
    }
    {
        // The daily run of commons-sweep has no document; 17 nominations of
        // December 2026 went out with the file name for a description.
        const M = freshModule(), doc = global.document;
        delete global.document;
        const said = await M.fetchEnglishDescription( 'File:A.jpg', { get: () => Promise.resolve( { query: { pages: [ {
            imageinfo: [ { extmetadata: { ImageDescription: {
                value: '<div class="description en" lang="en">Nave of <a href="/x">St. Anne&#39;s</a> &amp;\n choir &#x2014; &quot;old&quot;<style>.a{b:c}</style></div>' } } } ]
        } ] } } ) } );
        global.document = doc;
        ok( 'the description is read where there is no page', said === 'Nave of St. Anne\'s & choir \u2014 "old"', said );
    }
    console.log( '\n' + ( fail === 0 ? '✅ ALL PASS' : '❌ FAIL' ) + ', ' + pass + ' passed, ' + fail + ' failed' );
    process.exit( fail ? 1 : 0 );
}() );

