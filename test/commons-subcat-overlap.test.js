/**
 * Tests for commons-subcat-overlap.js.
 *
 * Two things here are not ordinary unit tests and are the point of the file.
 * One is that the tool must never write to the wiki, which was the promise made
 * on the Village pump and is checked here against the source. The other is that
 * the crawl must terminate: Commons has category cycles, and a tool that walks
 * them for ever takes the browser with it.
 */
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var SOURCE = path.join( __dirname, '..', 'src', 'commons-subcat-overlap.js' );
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

/* ------------------------------------------------------- it never writes */

t( 'it cannot edit anything, which is the whole basis of the proposal', function () {
	var src = source();
	assert.ok( !/postWithEditToken/.test( src ),
		'no edit token is ever asked for' );
	assert.ok( !/action:\s*'edit'|action=edit|action:\s*'move'/.test( src ),
		'no write action' );
	assert.ok( !/csrftoken|meta:\s*'tokens'/.test( src ),
		'nothing that would let it write later without being noticed' );
	// api.get is the only way this file talks to the wiki.
	assert.ok( !/api\.post/.test( src ), 'and no post of any kind' );
	assert.strictEqual( ( src.match( /api\.get\(/g ) || [] ).length, 1,
		'one request site, inside the continuation helper' );
} );

t( 'the per-query limits are continued, not read once', function () {
	var src = source();
	var helper = src.slice( src.indexOf( 'function queryAll' ),
		src.indexOf( 'function members' ) );
	assert.ok( /data\.continue/.test( helper ) && /step\( data\.continue \)/.test( helper ),
		'fifty files with ten categories each is five hundred rows and the ' +
		'API stops part way through' );
	assert.ok( /more !== false/.test( helper ),
		'and a caller that has had enough can stop it asking for more' );
	// The batch size is what the API allows an ordinary account, not a guess.
	assert.ok( /BATCH = 50/.test( src ) );
	assert.ok( /clcategories/.test( src ) && /cllimit: 'max'/.test( src ),
		'each batch of files is asked only about the categories of this crawl' );
} );

/* ------------------------------------------------------------- the crawl */

t( 'a category is walked once, so a cycle ends', function () {
	var d = lib.newDescent( 'Category:A' );
	var fresh = lib.addSubcats( d, 'Category:A', [ 'Category:B', 'Category:C' ] );
	assert.deepStrictEqual( fresh, [ 'Category:B', 'Category:C' ] );
	// B points back at A, and C points at B, which is where a naive walk goes
	// round for ever.
	assert.deepStrictEqual( lib.addSubcats( d, 'Category:B', [ 'Category:A' ] ), [],
		'the root is already seen' );
	assert.deepStrictEqual( lib.addSubcats( d, 'Category:C', [ 'Category:B' ] ), [],
		'and so is B' );
	assert.deepStrictEqual( lib.below( d ), [ 'Category:B', 'Category:C' ] );
} );

t( 'the first path to a category is the one reported', function () {
	var d = lib.newDescent( 'Category:A' );
	lib.addSubcats( d, 'Category:A', [ 'Category:B' ] );
	lib.addSubcats( d, 'Category:B', [ 'Category:C' ] );
	assert.strictEqual( lib.pathOf( d, 'Category:C' ), 'A > B > C' );
	assert.strictEqual( lib.pathOf( d, 'Category:B' ), 'A > B' );
} );

t( 'the crawl stops at the cap and says so', function () {
	var d = lib.newDescent( 'Category:A' );
	var many = [];
	for ( var i = 0; i < lib.MAX_CATEGORIES + 10; i++ ) {
		many.push( 'Category:Sub ' + i );
	}
	var fresh = lib.addSubcats( d, 'Category:A', many );
	assert.strictEqual( fresh.length, lib.MAX_CATEGORIES );
	assert.strictEqual( d.truncated, true,
		'a truncated answer that looks complete is worse than no answer' );
} );

t( 'the root is not one of the categories below the root', function () {
	var d = lib.newDescent( 'Category:A' );
	lib.addSubcats( d, 'Category:A', [ 'Category:B' ] );
	assert.strictEqual( lib.below( d ).indexOf( 'Category:A' ), -1,
		'every file of A is in A, so including it would report the lot' );
} );

t( 'a hidden category is not a place in the tree', function () {
	// Straight out of Category:Churches in France, which carries four of these
	// and 39 real subcategories.
	var sorted = lib.topicOnly( [
		{ title: 'Category:Hermitages in France', categoryinfo: { hidden: false } },
		{ title: 'Category:Quality images of churches in France',
			categoryinfo: { hidden: true } },
		{ title: 'Category:Featured pictures of churches in France',
			categoryinfo: { hidden: true } },
		// A subcategory with no page of its own still holds files, and that is
		// the kind that collects overlap, so it stays.
		{ title: 'Category:Churches in Ain', missing: true }
	] );
	assert.deepStrictEqual( sorted.titles,
		[ 'Category:Hermitages in France', 'Category:Churches in Ain' ] );
	assert.strictEqual( sorted.hidden.length, 2,
		'a quality image is in both by design, so it is not a finding' );
} );

t( 'knowing that costs no extra request', function () {
	var src = source();
	var walk = src.slice( src.indexOf( 'function members' ),
		src.indexOf( 'function crawl' ) );
	assert.ok( /generator: 'categorymembers'/.test( walk ) &&
		/prop: 'categoryinfo'/.test( walk ),
		'the subcategories and their hidden flag come back together' );
	assert.ok( !/list: 'categorymembers'/.test( src ),
		'so there is no second walk of the tree to ask about them' );
} );

t( 'and the line says what it left out', function () {
	var src = source();
	var line = src.slice( src.indexOf( 'function summaryLine' ),
		src.indexOf( 'function run(' ) );
	assert.ok( /counts\.hidden/.test( line ),
		'a tree read differently from the one on screen has to say so' );
} );

/* ------------------------------------------------------- the grouping */

t( 'findings are grouped by the relationship that produced them', function () {
	// The shape of Category:Second Avenue, Seattle, in miniature: two buildings
	// on the street, each holding several of the street photographs.
	var groups = lib.groupHits( {
		'File:1.jpg': [ 'Category:Hotel Seattle' ],
		'File:2.jpg': [ 'Category:Hotel Seattle' ],
		'File:3.jpg': [ 'Category:Hotel Seattle' ],
		'File:4.jpg': [ 'Category:Alaska Building' ],
		'File:5.jpg': [ 'Category:Smith Tower' ]
	} );
	assert.deepStrictEqual( groups.map( function ( g ) {
		return g.category + ' ' + g.files.length;
	} ), [ 'Category:Hotel Seattle 3', 'Category:Alaska Building 1',
		'Category:Smith Tower 1' ], 'biggest first, then by name' );
	assert.deepStrictEqual( groups[ 0 ].files,
		[ 'File:1.jpg', 'File:2.jpg', 'File:3.jpg' ] );
} );

t( 'a file below through two categories is two relationships', function () {
	var groups = lib.groupHits( {
		'File:Corner.jpg': [ 'Category:Hotel Seattle', 'Category:Collins Block' ]
	} );
	assert.strictEqual( groups.length, 2,
		'each relationship is a separate thing to think about' );
	assert.strictEqual( groups[ 0 ].files.length, 1 );
} );

t( 'nothing found is an empty answer, not an error', function () {
	assert.deepStrictEqual( lib.groupHits( {} ), [] );
} );

/* ------------------------------------------------- below in several places */

t( 'a file below in several places is counted as such', function () {
	var hits = {
		'File:Corner.jpg': [ 'Category:Hotel Seattle', 'Category:Collins Block' ],
		'File:Facade.jpg': [ 'Category:Hotel Seattle' ]
	};
	assert.strictEqual( lib.elsewhereCount( Object.keys( hits ), hits ), 1,
		'the corner shot is in two of them, the facade in one' );
	assert.strictEqual( lib.elsewhereCount( [ 'File:Facade.jpg' ], hits ), 0 );
	assert.strictEqual( lib.elsewhereCount( [ 'File:Unknown.jpg' ], hits ), 0,
		'a file with no findings is not a crash' );
	assert.strictEqual( lib.elsewhereCount( undefined, undefined ), 0 );
} );

t( 'only a file that was found gets a mark', function () {
	var src = source();
	var dec = src.slice( src.indexOf( 'function decorate' ),
		src.indexOf( 'function render' ) );
	// Marking every thumbnail on the page would say nothing at all.
	assert.ok( /Object\.keys\( hits \)\.forEach/.test( dec ),
		'the marks come from the findings, not from the page' );
	assert.ok( /if \( !box \)/.test( dec ) && /return;/.test( dec ),
		'a finding whose file is on another page of the category is skipped' );
	assert.ok( /marked\+\+/.test( dec ),
		'and the panel says how many of the findings are in front of the reader' );
} );

/* --------------------------------------------------------- the figures */

t( 'the figures line is the one that can be pasted into the discussion', function () {
	// The real measurement, taken from the live API before the tool was
	// written. If the wording of this drifts, the numbers reported on wiki
	// stop matching what the tool says.
	var line = lib.summarise( {
		root: 'Category:Second Avenue, Seattle', depth: 1,
		files: 617, cats: 81, matched: 252, groups: 55, alone: 7
	} );
	assert.ok( /^Second Avenue, Seattle, depth 1: /.test( line ), line );
	assert.ok( /617 files on this page/.test( line ) );
	assert.ok( /81 categories below it/.test( line ), 'not "81 categorys"' );
	assert.ok( /252 of those files \(40\.8%\) also below/.test( line ) );
	assert.ok( /through 55 relationships, 7 of which hold a single file\./
		.test( line ) );
	assert.ok( !/more than one place/.test( line ),
		'the clause is left out when there is no such file' );
	var withMulti = lib.summarise( {
		root: 'Category:Second Avenue, Seattle', depth: 1,
		files: 617, cats: 81, matched: 252, groups: 55, alone: 7, multi: 118
	} );
	assert.ok( /118 of those files are below in more than one place\./
		.test( withMulti ), withMulti );
} );

t( 'one of everything reads as one of everything', function () {
	var line = lib.summarise( {
		root: 'Category:A', depth: 2, files: 1, cats: 1, matched: 1,
		groups: 1, alone: 1
	} );
	assert.ok( /1 file on this page, 1 category below it/.test( line ), line );
	assert.ok( /through 1 relationship, 1 of which/.test( line ) );
} );

t( 'an empty category does not divide by zero', function () {
	var line = lib.summarise( {
		root: 'Category:A', depth: 1, files: 0, cats: 3, matched: 0,
		groups: 0, alone: 0
	} );
	assert.ok( /0 files on this page/.test( line ) && /\(0%\)/.test( line ), line );
} );

/* ------------------------------------------------------------- batching */

t( 'work is cut into the sizes the API accepts', function () {
	assert.deepStrictEqual(
		lib.packBatches( [ 'a', 'b', 'c', 'd', 'e' ], 2, 9999 ),
		[ [ 'a', 'b' ], [ 'c', 'd' ], [ 'e' ] ], 'the count limit' );
	assert.deepStrictEqual( lib.packBatches( [], 50, 3000 ), [] );
} );

t( 'a batch of long file names does not become a URL that is refused', function () {
	// Real shape: File:2nd Ave looking northwest from Cherry St showing the
	// offices of Warner and Randolph in the Hinckley Block, Seattle, probably
	// 1891 (WARNER 294).jpg is 151 characters, and fifty of those plus fifty
	// category names measured 9170 bytes of URL, which is a 414.
	var long = [];
	for ( var i = 0; i < 50; i++ ) {
		long.push( 'File:2nd Ave looking northwest from Cherry St showing the ' +
			'offices of Warner and Randolph in the Hinckley Block, Seattle, ' +
			'probably 189' + ( i % 10 ) + ' (WARNER 29' + ( i % 10 ) + ').jpg' );
	}
	var packed = lib.packBatches( long, 50, 3000 );
	assert.ok( packed.length > 1, 'fifty of them cannot travel in one URL' );
	packed.forEach( function ( batch ) {
		var bytes = batch.reduce( function ( n, title ) {
			return n + encodeURIComponent( title ).length + 3;
		}, 0 );
		assert.ok( bytes <= 3000 || batch.length === 1,
			'every batch fits the budget, unless one title is bigger than it' );
	} );
	assert.strictEqual( packed.reduce( function ( n, b ) {
		return n + b.length;
	}, 0 ), 50, 'and nothing is dropped on the way' );
} );

t( 'a single title larger than the budget still travels alone', function () {
	var huge = new Array( 400 ).join( 'x' );
	assert.deepStrictEqual( lib.packBatches( [ huge, 'File:B.jpg' ], 50, 100 ),
		[ [ huge ], [ 'File:B.jpg' ] ] );
} );

/* ------------------------------------------------------------ the files */

t( 'the answer is written on the page\'s own thumbnails', function () {
	var src = source();
	var dec = src.slice( src.indexOf( 'function decorate' ),
		src.indexOf( 'function render' ) );
	// The category page has already drawn every file. A gallery of our own
	// would be the same pictures twice and a scroll away from the question.
	assert.ok( /shownFiles\(\)/.test( dec ) && /classList\.add\(/.test( dec ),
		'the marks go on the gallery boxes that are already there' );
	assert.ok( /'cso-look' : 'cso-hit'/.test( dec ),
		'and the ones nothing explains are the ones that stand out' );
	assert.ok( /cats\.length === 1/.test( dec ) && /'also in '/.test( dec ),
		'one subcategory is named outright, since reading it costs nothing' );
	assert.ok( /' subcategories'/.test( dec ) && /<details>/.test( dec ),
		'several are counted and open into the list' );
	assert.ok( !/imageinfo|iiurlwidth|mw-gallery-traditional/.test( src ),
		'and no thumbnail is fetched or drawn a second time' );
} );

t( 'the page is read for its files, not guessed at', function () {
	var src = source();
	var shown = src.slice( src.indexOf( 'function shownFiles' ),
		src.indexOf( 'function undecorate' ) );
	assert.ok( /a\.galleryfilename/.test( shown ) &&
		/getAttribute\( 'title' \)/.test( shown ),
		'the file title of a gallery box is the title attribute of its name' );
	assert.ok( /indexOf\( 'File:' \) === 0/.test( shown ),
		'and only files, not the pages a category can also hold' );
} );

t( 'a second run does not stack marks on the first', function () {
	var src = source();
	var undo = src.slice( src.indexOf( 'function undecorate' ),
		src.indexOf( 'function decorate' ) );
	assert.ok( /\.cso-mark' \)\.remove\(\)/.test( undo ) &&
		/removeClass\( 'cso-hit' \)/.test( undo ) );
	var panel = src.slice( src.indexOf( 'function buildPanel' ) );
	assert.ok( /working\( true \);\s*\n\s*undecorate\(\);/.test( panel ),
		'and the page is cleaned when a run starts' );
} );

t( 'the whole answer is one line, and it is not a paragraph', function () {
	var src = source();
	var line = src.slice( src.indexOf( 'function summaryLine' ),
		src.indexOf( 'function run(' ) );
	// A paragraph of preamble over a page of pictures is furniture. Four
	// numbers say whether the category is worth a minute.
	assert.ok( !/cso-row|cso-groups|cso-figures|cso-split|cso-note/.test( src ),
		'no rows, no groups, no paragraphs' );
	assert.ok( /counts\.matched/.test( line ) && /counts\.files/.test( line ) &&
		/counts\.cats/.test( line ) && /counts\.candidate/.test( line ),
		'how many were read, how many are below, how many are unexplained' );
	assert.ok( /return \{ text: text, title: caution \}/.test( line ),
		'and the caution that none of it is a fault rides in the tooltip' );
	assert.ok( /No subcategories/.test( line ) && /None of the/.test( line ),
		'the empty answers are one line too' );
} );

t( 'it says it is working for as long as it is', function () {
	var src = source();
	var panel = src.slice( src.indexOf( 'function buildPanel' ) );
	assert.ok( /cso-progress/.test( panel ) && /animation:cso-slide/.test( src ),
		'a bar that walks, since the number of requests is not known until ' +
		'the tree has been read, and drawn in CSS so it needs no widget' );
	assert.ok( /function working\( on \)/.test( panel ) &&
		/working\( true \)/.test( panel ) && /working\( false \)/.test( panel ),
		'shown while it runs and taken away when it stops' );
	assert.ok( ( panel.match( /working\( true \)/g ) || [] ).length === 2,
		'for the reading and for the histories, which are both slow' );
} );

t( 'the bar sits with the files it marks', function () {
	var src = source();
	var panel = src.slice( src.indexOf( 'function buildPanel' ) );
	assert.ok( /#mw-category-media/.test( panel ),
		'under the Media in category heading, not over the subcategories' );
	assert.ok( /\$gallery\.before\( \$box \)/.test( panel ),
		'immediately above the gallery it writes on' );
	assert.ok( /mw-category-generated/.test( panel ) &&
		/mw-content-text/.test( panel ),
		'and it still lands somewhere on a page shaped differently' );
} );

/* ------------------------------------------------- reading the finding */

t( 'the subject of a category is what it is about', function () {
	assert.deepStrictEqual( lib.subjectWords( 'Category:Second Avenue, Seattle' ),
		[ 'second', 'avenue' ], 'what is after the comma is where, not what' );
	assert.deepStrictEqual(
		lib.subjectWords( 'Category:Photographs of Maracaibo by Wilfredor' ),
		[ 'maracaibo', 'wilfredor' ], 'the container words are not the subject' );
	assert.deepStrictEqual( lib.subjectWords( 'Category:Smith Tower (Seattle)' ),
		[ 'smith', 'tower' ] );
} );

t( 'a file can say in its own name what it is of', function () {
	var street = lib.subjectWords( 'Category:Second Avenue, Seattle' );
	// Measured on the real category: of its 252 findings, 73 are recognised
	// this way and they are photographs of the street that happen to show a
	// building on it.
	assert.ok( lib.namesSubject( 'File:2nd Ave looking north from Yesler Way.jpg',
		street ), 'the abbreviation is how people write it' );
	assert.ok( lib.namesSubject( 'File:2nd and Cherry, Seattle, c1907.jpg', street ),
		'and the kind of thing a place is does not have to be in the name' );
	assert.ok( !lib.namesSubject( 'File:Avenue Theatre, Seattle.jpg', street ),
		'but that word on its own names nothing' );
	assert.ok( !lib.namesSubject( 'File:Seattle Festivals Military Parade.jpg',
		street ), 'a parade in the street is not named after the street' );
	assert.ok( !lib.namesSubject( 'File:Anything.jpg', [] ),
		'no subject words means no claim either way' );
} );

t( 'the reading fails towards looking, never towards settled', function () {
	var council = lib.subjectWords( 'Category:Members of the Seattle City Council' );
	// Nothing in this category is named after it, which is the right answer:
	// the signal is silent rather than wrong, and all 13 findings stay to be
	// read by a person.
	assert.ok( !lib.namesSubject( 'File:2015 State of the City Address.jpg',
		council ) );
	assert.strictEqual(
		lib.classifyHit( 'File:X.jpg', [ 'Category:A' ], council ).kind,
		'candidate' );
} );

t( 'what kind of finding this is, and why', function () {
	var street = lib.subjectWords( 'Category:Second Avenue, Seattle' );
	var several = lib.classifyHit( 'File:X.jpg',
		[ 'Category:Hotel Seattle', 'Category:Collins Block' ], street );
	assert.strictEqual( several.kind, 'several' );
	assert.ok( /below in 2 places/.test( several.why ) );
	var named = lib.classifyHit( 'File:2nd Ave at night.jpg',
		[ 'Category:Hotel Seattle' ], street );
	assert.strictEqual( named.kind, 'named' );
	assert.ok( named.why.length, 'every reading carries its reason' );
	var left = lib.classifyHit( 'File:Military parade.jpg',
		[ 'Category:Hotel Seattle' ], street );
	assert.strictEqual( left.kind, 'candidate' );
	assert.strictEqual( left.why, '', 'nothing explains it, so nothing is said' );
} );

t( 'the history tells deliberate from forgotten', function () {
	var P = 'Category:Second Avenue, Seattle', C = 'Category:Hotel Seattle';
	function rev( t, c ) {
		return { timestamp: t, comment: c };
	}
	assert.strictEqual( lib.historyVerdict( [
		rev( '2019-01-01T00:00:00Z', 'added Category:Hotel Seattle' ),
		rev( '2020-01-01T00:00:00Z', 'added Category:Second Avenue, Seattle' )
	], P, C ), 'after', 'filed below first, then this category on top of it' );
	assert.strictEqual( lib.historyVerdict( [
		rev( '2019-01-01T00:00:00Z', 'added Category:Second Avenue, Seattle' ),
		rev( '2020-01-01T00:00:00Z', 'added Category:Hotel Seattle' )
	], P, C ), 'before', 'the only shape that looks forgotten' );
	assert.strictEqual( lib.historyVerdict( [
		rev( '2019-01-01T00:00:00Z',
			'added Category:Hotel Seattle, Category:Second Avenue, Seattle' )
	], P, C ), 'same' );
	assert.strictEqual( lib.historyVerdict( [ rev( '2019-01-01T00:00:00Z', 'crop' ) ],
		P, C ), 'unknown' );
	// A summary about taking one out says the opposite of putting one in.
	assert.strictEqual( lib.historyVerdict( [
		rev( '2019-01-01T00:00:00Z', 'removed Category:Second Avenue, Seattle' ),
		rev( '2020-01-01T00:00:00Z', 'added Category:Hotel Seattle' )
	], P, C ), 'unknown' );
} );

t( 'a border colour carries the answer, not a sentence', function () {
	var src = source();
	var ask = src.slice( src.indexOf( 'function askHistory' ),
		src.indexOf( 'function summaryLine' ) );
	assert.ok( /'cso-left'/.test( ask ) && /says === 'before'/.test( ask ),
		'the one that looks forgotten gets a border of its own' );
	assert.ok( /quiet\+\+/.test( ask ),
		'and the ones it explains stop being counted as unexplained, so the ' +
		'number in the line is the number of borders still on the page' );
	assert.ok( /classList\.remove\( 'cso-look' \)/.test( ask ) &&
		/says !== 'unknown'/.test( ask ),
		'and one that somebody decided stops standing out' );
	assert.ok( !/cso-why/.test( ask ),
		'no more words are added to the mark' );
	assert.ok( /HISTORY_SAYS\[ says \]/.test( ask ) && /attr\( 'title'/.test( ask ),
		'the tooltip spells out what the colour means' );
	assert.ok( /cso-left\{outline:2px solid #b32424/.test( src ) &&
		/cso-look\{outline:2px solid #edab00/.test( src ) &&
		/cso-hit\{outline:2px solid #c8ccd1/.test( src ),
		'three borders, pale for explained, amber for unread, red for that one' );
	// A hairline in a wall of two hundred thumbnails is not findable.
	assert.ok( /inset 0 0 0 999px rgba\(255,204,51/.test( src ) &&
		/inset 0 0 0 999px rgba\(221,51,51/.test( src ) &&
		/inset 0 0 0 999px rgba\(127,127,127/.test( src ),
		'and each border has a wash of its own colour behind it' );
	// Measured on his dark mode gadget: a plain background came back as the
	// gadget's own grey, an overlay child was painted over too, and only an
	// !important or an inset shadow survived. The shadow wins no war.
	assert.ok( !/gallerybox\.cso-[a-z]+\{[^\n]*background/.test( src ),
		'which is a shadow and not a background, so no gadget repaints it' );
	assert.ok( !/'[^'\n]*!important/.test( src ),
		'and no rule of ours shouts at anybody else' );
	assert.ok( !/gallerybox\.cso-[a-z]+\{[^\n]*padding/.test( src ),
		'nothing that would widen a box and reflow the gallery' );
} );

t( 'a user category is outside the rule, and it says so', function () {
	var src = source();
	assert.ok( /Template:User category/.test( src ) &&
		/exempts those/.test( src ),
		'COM:OVERCAT exempts user categories in as many words' );
	var line = src.slice( src.indexOf( 'function summaryLine' ),
		src.indexOf( 'function run(' ) );
	assert.ok( /of them was filed below/.test( line ) &&
		/of them were filed below/.test( line ),
		'one of them was, three of them were' );
	assert.ok( /result\.userCategory/.test( line ) &&
		/User category, exempt from the rule/.test( line ),
		'and the line leads with it rather than listing two thousand faults' );
} );

t( 'the history reads itself too, unless there is a pile of it', function () {
	var src = source();
	var ask = src.slice( src.indexOf( 'function askHistory' ),
		src.indexOf( 'function summaryLine' ) );
	assert.ok( /kinds\[ file \]\.kind === 'candidate'/.test( ask ),
		'the history is read for the files nothing else explained' );
	assert.ok( /HISTORY_CAP/.test( ask ) && /reduce\(/.test( ask ),
		'capped, and one at a time' );
	var panel = src.slice( src.indexOf( 'function buildPanel' ) );
	assert.ok( /candidate <= AUTO_HISTORY/.test( panel ) &&
		/return readHistories\(\)/.test( panel ),
		'a handful reads itself, since nobody should press a button to be ' +
		'told what the wiki already knows about ten files' );
	assert.ok( /action\( 'read the history of the '/.test( panel ),
		'and a pile of them offers instead of doing it' );
} );

t( 'the files read are the ones the page is showing', function () {
	var src = source();
	var run = src.slice( src.indexOf( 'function run(' ),
		src.indexOf( 'function buildPanel' ) );
	assert.ok( /Object\.keys\( shownFiles\(\) \)/.test( run ),
		'a read of the page, not a listing of the category' );
	assert.ok( !/members\( root, 'file'/.test( run ),
		'so the file list is not fetched at all' );
	assert.ok( !/MAX_FILES/.test( src ),
		'and a cap on files has nothing left to cap' );
	// A category of nine thousand comes in pages of two hundred, and each page
	// answers for itself.
	assert.ok( /on this page/.test( src ) );
} );

t( 'a small category reads itself, a big one waits to be asked', function () {
	var src = source();
	var panel = src.slice( src.indexOf( 'function buildPanel' ) );
	assert.ok( /sizeOf\( root \)/.test( panel ) && /start\(\);/.test( panel ),
		'one request says how big it is, and small ones just run' );
	assert.ok( /AUTO_SUBCATS/.test( panel ) );
	assert.ok( /more than is read on sight/.test( panel ),
		'and a big one says why it is waiting rather than sitting silent' );
	assert.ok( /read it anyway/.test( panel ),
		'with the reading behind a word in the line, not behind a button' );
	assert.ok( /!size\.subcats/.test( panel ),
		'a category with nothing below it is not read at all' );
	assert.ok( /commonsSubcatOverlapAuto === false/.test( panel ),
		'and it can be turned off from common.js' );
	// The two categories the proposal was argued over, 60 and 81
	// subcategories, both have to fall on the automatic side of the line.
	assert.ok( Number( src.match( /AUTO_SUBCATS = (\d+)/ )[ 1 ] ) >= 81 );
} );

/* ------------------------------------------------------------- wording */

t( 'the panel describes, it does not accuse', function () {
	var src = source();
	var line = src.slice( src.indexOf( 'function summaryLine' ),
		src.indexOf( 'function run(' ) );
	var says = line.match( /over-?categoris|over-?categoriz|OVERCAT/gi ) || [];
	assert.strictEqual( says.length, 1,
		'the line names the rule once, where it says the rule does not apply' );
	assert.ok( /exempts those/.test( line ),
		'and that is the only place it is named' );
	assert.ok( /not a fault/.test( src ),
		'the panel says outright that an overlap is not a fault on its own' );
	assert.ok( !/Files also in a subcategory/.test( src ),
		'there is no button left to call anything' );
	assert.ok( !/OO\.ui|oojs-ui/.test( src ),
		'and with nothing to press there is no widget library either' );
} );

console.log( '\n' + passed + ' assertions groups passed' );
