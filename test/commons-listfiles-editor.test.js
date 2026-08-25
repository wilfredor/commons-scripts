/**
 * Tests for commons-listfiles-editor.js.
 *
 * Everything here is about the ONE thing that can quietly ruin a file page:
 * writing more of it than was asked for. A file page carries assessments,
 * structured data and templates nobody should touch to fix a typo, so the
 * patching functions are held to the byte.
 */
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ) );

var passed = 0;
function t( name, fn ) {
	fn();
	passed++;
	console.log( '  ok  ' + name );
}

var PAGE = [
	'=={{int:filedesc}}==',
	'{{Information',
	'|description={{en|1=A stone bridge}}',
	'|date=2019-07-04',
	'|source={{own}}',
	'|author=[[User:Wilfredor|Wilfredor]]',
	'|permission=',
	'|other versions=',
	'}}',
	'{{Location|8.1|-63.5}}',
	'',
	'=={{int:license-header}}==',
	'{{self|cc-by-sa-4.0}}',
	'',
	'[[Category:Bridges in Venezuela]]',
	'[[Category:Photographs by Wilfredor|Bridge]]'
].join( '\n' );

/* ------------------------------------------------------- description */

t( 'reads the description the file page shows', function () {
	assert.deepStrictEqual( lib.readDescriptions( PAGE ),
		[ { lang: 'en', text: 'A stone bridge' } ] );
} );

t( 'reads every language, in the order they are written', function () {
	var page = PAGE.replace( '{{en|1=A stone bridge}}',
		'{{nl|1=Een stenen brug}}{{en|1=A stone bridge}}' );
	assert.deepStrictEqual( lib.readDescriptions( page ),
		[ { lang: 'nl', text: 'Een stenen brug' },
			{ lang: 'en', text: 'A stone bridge' } ] );
} );

t( 'a description that is plain text is kept as it stands', function () {
	var page = PAGE.replace( '{{en|1=A stone bridge}}', 'A stone bridge' );
	assert.deepStrictEqual( lib.readDescriptions( page ),
		[ { lang: '', text: 'A stone bridge' } ] );
} );

t( 'writing a description changes the description and NOTHING else', function () {
	var out = lib.writeDescriptions( PAGE,
		[ { lang: 'en', text: 'A stone bridge over the Orinoco' } ] );
	assert.ok( out.indexOf( '{{en|1=A stone bridge over the Orinoco}}' ) !== -1 );
	// Byte for byte everywhere else.
	assert.strictEqual(
		out.replace( '{{en|1=A stone bridge over the Orinoco}}', '{{en|1=A stone bridge}}' ),
		PAGE, 'the rest of the page must come out as it went in' );
} );

t( 'a page with no description parameter is left alone', function () {
	var page = '{{Artwork|artist=Someone}}\n[[Category:Art]]';
	assert.strictEqual( lib.writeDescriptions( page,
		[ { lang: 'en', text: 'x' } ] ), page );
} );

t( 'an empty description does not leave an empty language template', function () {
	var out = lib.writeDescriptions( PAGE, [ { lang: 'en', text: '   ' } ] );
	assert.ok( out.indexOf( '{{en|1=}}' ) === -1 );
	assert.ok( out.indexOf( '|description=\n|date=' ) !== -1 );
} );

/* -------------------------------------------------------- categories */

t( 'reads the categories, sort key and all', function () {
	assert.deepStrictEqual( lib.readCategories( PAGE ),
		[ 'Bridges in Venezuela', 'Photographs by Wilfredor' ] );
} );

t( 'an underscore in a category is the same category', function () {
	assert.deepStrictEqual( lib.readCategories( '[[Category:Bridges_in_Peru]]' ),
		[ 'Bridges in Peru' ] );
} );

t( 'a category that stays keeps its sort key', function () {
	var out = lib.writeCategories( PAGE,
		[ 'Bridges in Venezuela', 'Photographs by Wilfredor' ] );
	assert.strictEqual( out, PAGE, 'nothing changed, so nothing may be rewritten' );
	assert.ok( out.indexOf( '[[Category:Photographs by Wilfredor|Bridge]]' ) !== -1,
		'rewriting it as a plain link would change where the file sorts' );
} );

t( 'removing a category takes its line and nothing else', function () {
	var out = lib.writeCategories( PAGE, [ 'Bridges in Venezuela' ] );
	assert.ok( out.indexOf( 'Photographs by Wilfredor' ) === -1 );
	assert.ok( out.indexOf( '[[Category:Bridges in Venezuela]]' ) !== -1 );
	assert.ok( out.indexOf( '{{self|cc-by-sa-4.0}}' ) !== -1 );
} );

t( 'a new category is appended, not spliced into the middle', function () {
	var out = lib.writeCategories( PAGE,
		[ 'Bridges in Venezuela', 'Photographs by Wilfredor', 'Stone bridges' ] );
	assert.ok( /\[\[Category:Stone bridges\]\]\s*$/.test( out ) );
	assert.ok( out.indexOf( '[[Category:Photographs by Wilfredor|Bridge]]' ) !== -1 );
} );

t( 'the same category twice is one category', function () {
	var out = lib.writeCategories( '[[Category:Bridges]]',
		[ 'Bridges', 'bridges' ] );
	assert.strictEqual( ( out.match( /\[\[Category:/g ) || [] ).length, 1 );
} );

/* ------------------------------------------------------------ names */

t( 'a rename keeps the extension', function () {
	assert.ok( lib.renameProblem( 'Bridge.png', 'Bridge.jpg' ),
		'the extension says what the file IS' );
	assert.strictEqual( lib.renameProblem( 'A stone bridge.jpg', 'Bridge.jpg' ), null );
} );

t( 'a title MediaWiki refuses is caught before it is sent', function () {
	assert.ok( lib.renameProblem( 'Bridge [1].jpg', 'Bridge.jpg' ) );
	assert.ok( lib.renameProblem( 'Bridge#2.jpg', 'Bridge.jpg' ) );
	assert.ok( lib.renameProblem( '', 'Bridge.jpg' ) );
	assert.ok( lib.renameProblem( 'Bridge', 'Bridge.jpg' ) );
} );

t( 'the same name is not a rename and not a problem', function () {
	assert.strictEqual( lib.renameProblem( 'Bridge.jpg', 'Bridge.jpg' ), null );
} );

/* ----------------------------------------------------------- parser */

t( 'a pipe inside a nested template is not a parameter break', function () {
	var parts = lib.splitParams( 'Information|description={{en|1=a|b}}|date=2019' );
	assert.strictEqual( parts.length, 3 );
	assert.strictEqual( parts[ 1 ].text, 'description={{en|1=a|b}}' );
} );

t( 'a heading template is not the page template', function () {
	var tpl = lib.firstTemplate( '=={{int:filedesc}}==\n{{Information|description=x}}' );
	assert.strictEqual( tpl.name, 'Information' );
} );

/* --------------------------------------------------------- behaviour */

t( 'a description stored without 1= does not make the row look edited', function () {
	// A real page on Commons had {{pt-br|text}}. The writer emits
	// {{pt-br|1=text}}, which is safer, and the round trip therefore differed
	// by three characters, so an untouched row claimed unsaved work and the
	// browser asked to confirm leaving the page.
	var page = PAGE.replace( '{{en|1=A stone bridge}}', '{{en|A stone bridge}}' );
	assert.deepStrictEqual( lib.readDescriptions( page ),
		[ { lang: 'en', text: 'A stone bridge' } ],
		'the positional form is the same description' );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	var pending = source.slice( source.indexOf( 'RowEditor.prototype.pending' ),
		source.indexOf( 'RowEditor.prototype.finish' ) );
	assert.ok( /untouched/.test( pending ) && /this\.original/.test( pending ),
		'edited has to mean the user changed a value, not that the writer ' +
		'produces different bytes' );
	assert.ok( /body === this\.original\.text/.test( pending ) &&
		/cats\.join\( '\\u001f' \) === this\.original\.categories/.test( pending ) );
} );

t( 'a saved row closes itself, a failed one stays open', function () {
	var fs = require( 'fs' );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	var finish = source.slice( source.indexOf( 'RowEditor.prototype.finish' ),
		source.indexOf( 'RowEditor.prototype.saveNow' ) );
	assert.ok( /this\.\$panel\.hide\(\)/.test( finish ),
		'closing forty panels by hand is what this script exists to stop' );
	assert.ok( /mw\.notify/.test( finish ) && /clf-just-saved/.test( finish ),
		'what was saved has to be said somewhere that outlives the panel' );
	var save = source.slice( source.indexOf( 'RowEditor.prototype.saveNow' ) );
	var bad = save.slice( save.indexOf( 'function ( code, result )' ),
		save.indexOf( 'function editedRows' ) );
	assert.ok( /\$panel\.show\(\)/.test( bad ) && !/\$panel\.hide\(\)/.test( bad ),
		'a failed save holds the only copy of what was typed' );
} );

t( 'one Save for a session of edits, and it does not stop at a refusal', function () {
	var fs = require( 'fs' );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	// One definition of "edited", used by the row, by the count and by the
	// batch, so they cannot disagree.
	assert.ok( /RowEditor\.prototype\.pending/.test( source ) );
	assert.ok( ( source.match( /\.pending\(\)/g ) || [] ).length >= 2,
		'the row that saves and the count that lists both ask it' );
	var every = source.slice( source.indexOf( 'function saveEveryRow' ),
		source.indexOf( 'function tickedTitles' ) );
	assert.ok( /reduce\(/.test( every ), 'one page at a time, not forty at once' );
	assert.ok( /failed\+\+/.test( every ) && !/return \$\.Deferred\(\)\.reject/.test( every ),
		'a refusal on one file must not abandon the other thirty-nine' );
	// And work that has not been written must not be lost to a stray click.
	assert.ok( /beforeunload[\s\S]{0,200}editedRows\(\)\.length/.test( source ),
		'batching means leaving the page can throw work away' );
} );

console.log( '\n' + passed + ' assertions groups passed' );
