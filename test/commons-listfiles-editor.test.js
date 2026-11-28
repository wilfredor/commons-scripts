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

var passed = 0,
	later = [];
function t( name, fn ) {
	fn();
	passed++;
	console.log( '  ok  ' + name );
}
// A test that has to wait for a promise, run after the others, in order.
function ta( name, fn ) {
	later.push( { name: name, fn: fn } );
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
	assert.ok( /descriptionKey\( descriptions \) === this\.original\.descriptions/
		.test( pending ) &&
		/JSON\.stringify\( cats \) === this\.original\.categories/.test( pending ) );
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

t( 'a saved row stops counting as edited', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	var finish = source.slice( source.indexOf( 'RowEditor.prototype.finish' ),
		source.indexOf( 'RowEditor.prototype.saveNow' ) );
	assert.ok( /this\.page = null/.test( finish ) &&
		/this\.original = null/.test( finish ),
		'what it compared itself against is the version before the save' );
	var pending = source.slice( source.indexOf( 'RowEditor.prototype.pending' ),
		source.indexOf( 'RowEditor.prototype.finish' ) );
	assert.ok( /if \( !this\.page \|\|/.test( pending ),
		'and with nothing to compare against, the row has nothing waiting' );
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

/* --------------------------------------------- several descriptions */

t( 'a description in a language code with digits is read, not deleted', function () {
	// {{es-419|1=...}} did not match the old reader, so it was invisible in
	// the form and the next save wrote the description without it.
	var page = PAGE.replace( '{{en|1=A stone bridge}}',
		'{{en|1=A stone bridge}}\n{{es-419|1=Un puente de piedra}}' );
	assert.deepStrictEqual( lib.readDescriptions( page ),
		[ { lang: 'en', text: 'A stone bridge' },
			{ lang: 'es-419', text: 'Un puente de piedra' } ] );
	assert.strictEqual(
		lib.writeDescriptions( page, lib.readDescriptions( page ) ), page,
		'reading and writing back must not change a byte' );
} );

t( 'what the reader does not understand is carried through the save', function () {
	var page = PAGE.replace( '{{en|1=A stone bridge}}',
		'{{en|1=A stone bridge}}\n{{LangSwitch|de=Steinbrücke|fr=Pont}}' );
	var read = lib.readDescriptions( page );
	assert.deepStrictEqual( read[ 1 ],
		{ lang: '', text: '{{LangSwitch|de=Steinbrücke|fr=Pont}}' },
		'a template holding several languages is not a description in one' );
	var out = lib.writeDescriptions( page,
		[ read[ 0 ], read[ 1 ] ] );
	assert.ok( out.indexOf( '{{LangSwitch|de=Steinbrücke|fr=Pont}}' ) !== -1,
		'the writer replaces the whole description, so anything the reader ' +
		'dropped would be deleted by the next save' );
} );

t( 'a template that is not a language is left where it stands', function () {
	// {{location}} is eight letters with no hyphen and no language code is,
	// so reading it as a description in the language "location" and writing
	// it back as {{location|1=8.1|-63.5}} was a real risk.
	var page = PAGE.replace( '{{en|1=A stone bridge}}',
		'{{en|1=A stone bridge}}{{Location|8.1|-63.5}}' );
	var read = lib.readDescriptions( page );
	assert.strictEqual( read.length, 2 );
	assert.strictEqual( read[ 1 ].lang, '' );
	assert.strictEqual( read[ 1 ].text, '{{Location|8.1|-63.5}}' );
} );

t( 'a language code is two or three letters, or it has a hyphen', function () {
	[ 'en', 'es', 'pt-br', 'es-419', 'zh-classical', 'nan-latn-tailo',
		'simple', 'nds' ].forEach( function ( code ) {
		assert.ok( lib.isLanguageCode( code ), code + ' is a language' );
	} );
	[ 'location', 'delete', 'information', 'self', 'espanol',
		'', 'en us', 'Español' ].forEach( function ( name ) {
		assert.ok( !lib.isLanguageCode( name ), name + ' is not a language' );
	} );
	// A three-letter template name cannot be told from a language code by its
	// shape, and {{own}} is one. What keeps it out is the other half of the
	// rule: a description is the template's first POSITIONAL parameter, and
	// {{own}} has none.
	assert.ok( lib.isLanguageCode( 'own' ) );
	assert.deepStrictEqual(
		lib.readDescriptions( PAGE.replace( '{{en|1=A stone bridge}}',
			'{{en|1=A stone bridge}}{{own}}' ) ),
		[ { lang: 'en', text: 'A stone bridge' },
			{ lang: '', text: '{{own}}' } ] );
} );

t( 'a language name typed instead of a code is refused before it is sent', function () {
	assert.ok( lib.descriptionProblem( [ { lang: 'espanol', text: 'x' } ] ),
		'{{espanol|1=x}} is a red link on the file page' );
	assert.strictEqual( lib.descriptionProblem(
		[ { lang: 'es', text: 'x' }, { lang: 'pt-br', text: 'y' } ] ), null );
	assert.strictEqual( lib.descriptionProblem(
		[ { lang: '', text: '{{LangSwitch|de=x}}' } ] ), null,
		'a block with no code is how anything unparsed survives' );
} );

t( 'two descriptions in one language are said, not refused', function () {
	assert.strictEqual( lib.descriptionNotes(
		[ { lang: 'en', text: 'a' }, { lang: 'es', text: 'b' } ] ).length, 0 );
	var notes = lib.descriptionNotes(
		[ { lang: 'en', text: 'a' }, { lang: 'en', text: 'b' } ] );
	assert.strictEqual( notes.length, 1 );
	assert.ok( /\ben\b/.test( notes[ 0 ] ) );
	assert.strictEqual( lib.descriptionNotes(
		[ { lang: 'en', text: 'a' }, { lang: 'en', text: '' } ] ).length, 0,
		'an empty line is not written, so it is not a second description' );
} );

t( 'an untouched set of descriptions does not look edited', function () {
	var before = lib.readDescriptions( PAGE );
	assert.strictEqual( lib.descriptionKey( before ),
		lib.descriptionKey( [ { lang: 'EN', text: ' A stone bridge ' } ] ),
		'the case of the code and the spaces around the text are not edits' );
	assert.notStrictEqual( lib.descriptionKey( before ),
		lib.descriptionKey( before.concat( [ { lang: 'es', text: 'Puente' } ] ) ) );
} );

t( 'writing several descriptions writes one template per language', function () {
	var out = lib.writeDescriptions( PAGE, [
		{ lang: 'en', text: 'A stone bridge' },
		{ lang: 'es', text: 'Un puente de piedra' },
		{ lang: '', text: '{{LangSwitch|de=Brücke}}' }
	] );
	assert.ok( out.indexOf( '|description={{en|1=A stone bridge}}\n' +
		'{{es|1=Un puente de piedra}}\n{{LangSwitch|de=Brücke}}\n|date=' ) !== -1,
		'one per line, the unparsed one as it stands, and the newline the ' +
		'page had before |date= kept' );
} );

/* ------------------------------------------------------- autocomplete */

var LANGS = [
	{ code: 'en', autonym: 'English', name: 'English' },
	{ code: 'es', autonym: 'español', name: 'Spanish' },
	{ code: 'es-419', autonym: 'español de América Latina', name: 'Latin American Spanish' },
	{ code: 'de', autonym: 'Deutsch', name: 'German' },
	{ code: 'nds', autonym: 'Plattdüütsch', name: 'Low German' },
	{ code: 'fr', autonym: 'français', name: 'French' }
];

t( 'the code that was typed comes first', function () {
	var hits = lib.matchLanguages( LANGS, 'es', [] );
	assert.strictEqual( hits[ 0 ].code, 'es', 'exact before es-419' );
	assert.strictEqual( hits[ 1 ].code, 'es-419' );
} );

t( 'a language can be found by its own name or by its English one', function () {
	assert.strictEqual( lib.matchLanguages( LANGS, 'deutsch', [] )[ 0 ].code, 'de' );
	assert.strictEqual( lib.matchLanguages( LANGS, 'german', [] )[ 0 ].code, 'de',
		'somebody who does not read German knows it as German' );
	assert.strictEqual( lib.matchLanguages( LANGS, 'españ', [] )[ 0 ].code, 'es' );
	assert.deepStrictEqual( lib.matchLanguages( LANGS, 'klingon', [] ), [] );
} );

t( 'an empty box offers the languages this file and this user use', function () {
	var hits = lib.matchLanguages( LANGS, '', [ 'fr', 'de' ] );
	assert.strictEqual( hits[ 0 ].code, 'fr' );
	assert.strictEqual( hits[ 1 ].code, 'de' );
	assert.strictEqual( hits.length, LANGS.length, 'and then the rest of them' );
	assert.strictEqual( lib.matchLanguages( LANGS, '', [], 2 ).length, 2 );
} );

t( 'a preferred language does not outrank what was actually typed', function () {
	var hits = lib.matchLanguages( LANGS, 'de', [ 'nds' ] );
	assert.strictEqual( hits[ 0 ].code, 'de',
		'typing de and being offered Low German first is the widget arguing' );
} );

/* ---------------------------------------------------- tick a range */

t( 'shift-click ticks the rows in between', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	var range = source.slice( source.indexOf( 'function tickRange' ),
		source.indexOf( 'var CSS = [' ) );
	assert.ok( /Math\.min\( from, to \)/.test( range ) &&
		/Math\.max\( from, to \)/.test( range ),
		'a range is a range whichever end was clicked first' );
	var decorate = source.slice( source.indexOf( 'function decorate' ),
		source.indexOf( 'function tickRange' ) );
	assert.ok( /e\.shiftKey/.test( decorate ) && /order\.push\( title \)/.test( decorate ),
		'the range is the rows of the table in the order the table shows them' );
	assert.ok( /this\.checked/.test( decorate ),
		'the state the range takes is the state of the box that was clicked' );
} );

/* --------------------------------------------------- rename rights */

t( 'the rename controls belong to an account that may rename', function () {
	assert.deepStrictEqual(
		lib.renamePermissions( [ 'edit', 'movefile', 'suppressredirect' ] ),
		{ rename: true, suppressRedirect: true } );
	assert.deepStrictEqual( lib.renamePermissions( [ 'edit', 'upload' ] ),
		{ rename: false, suppressRedirect: false } );
	assert.strictEqual( lib.renamePermissions( [ 'movefile' ] ).suppressRedirect,
		false, 'leaving the redirect out is a right of its own' );
} );

t( 'a rights check that did not arrive is not a refusal', function () {
	// Losing the rename because one request failed is worse than showing a
	// field Commons refuses: the move is checked there as well.
	assert.deepStrictEqual( lib.renamePermissions( null ),
		{ rename: true, suppressRedirect: true } );
} );

t( 'the form is built from the rights, and saves without a name field', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	var build = source.slice( source.indexOf( 'RowEditor.prototype.build' ),
		source.indexOf( 'RowEditor.prototype.addDescription' ) );
	assert.ok( /if \( this\.rights\.rename \) \{[\s\S]*this\.fName = new OO\.ui/
		.test( build ), 'the name field is only built for a file mover' );
	assert.strictEqual( ( build.match( /this\.fName = /g ) || [] ).length, 1,
		'and nowhere else' );
	assert.ok(
		/if \( this\.rights\.suppressRedirect \) \{[\s\S]*this\.keepRedirect = new OO\.ui/
			.test( build ),
		'the box that drops the redirect needs the right that drops it' );
	assert.ok( /items: fields\.concat\(/.test( build ),
		'the description and the categories are the same for everybody' );
	// The row still has to know it was edited when there is no name field.
	var pending = source.slice( source.indexOf( 'RowEditor.prototype.pending' ),
		source.indexOf( 'RowEditor.prototype.finish' ) );
	assert.ok( !/!this\.fName/.test( pending ),
		'"never opened" cannot be asked of a widget that is not always built' );
	assert.ok( /wanted = this\.fName \? this\.fName\.getValue\(\)\.trim\(\) : bare/
		.test( pending ), 'without the field the file keeps the name it has' );
	var save = source.slice( source.indexOf( 'RowEditor.prototype.saveNow' ) );
	assert.ok( /!self\.keepRedirect \|\| self\.keepRedirect\.isSelected\(\)/.test( save ),
		'no box to untick leaves the redirect, which Commons would do anyway' );
} );

t( 'the pencil does not promise a rename this account cannot do', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	var pencil = source.slice( source.indexOf( 'function pencilTitle' ),
		source.indexOf( 'function decorate' ) );
	assert.ok( /permissions && permissions\.rename/.test( pencil ) );
	assert.ok( /'Describe and categorise it here'/.test( pencil ),
		'the rights arrive after the list, so the title starts at what is ' +
		'true of everybody and is written again when they do' );
} );

t( 'run by ResourceLoader, as a gadget is, it starts, and one copy runs on a page', function () {
	// Found on 2026-11-11. ResourceLoader runs a gadget inside
	// function ( $, jQuery, require, module ) and hands it a module object,
	// as Node hands one to these tests. The script took that for Node,
	// exported its helper and stopped, so as a gadget it did nothing. Run here
	// the way ResourceLoader runs it, and the way a copy imported from a
	// user's common.js runs, with no module.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' );
	function run( win, module, config ) {
		var asked = [],
			mw = {
				config: { get: function ( key ) {
					return key in config ? config[ key ] : null;
				} },
				loader: { using: function ( modules ) {
					asked.push( modules[ 0 ] );
					return { then: function () {} };
				} }
			},
			document = { hidden: false, addEventListener: function () {} };
		new Function( '$', 'jQuery', 'require', 'module', 'mw', 'window', 'document', source )(
			null, null, null, module, mw, win, document );
		return asked;
	}
	var list = { wgUserName: 'Wilfredor', wgCanonicalSpecialPageName: 'Listfiles' },
		gadget = { exports: {} };
	assert.deepStrictEqual( run( {}, gadget, list ), [ 'oojs-ui-core' ],
		'THE BUG: as a gadget it took ResourceLoader for Node and never started' );
	assert.strictEqual( typeof gadget.exports.renamePermissions, 'function',
		'and its helper is still exported, which harms nothing' );
	assert.deepStrictEqual( run( {}, undefined, list ), [ 'oojs-ui-core' ],
		'imported from a user page it starts as before' );
	assert.deepStrictEqual( run( {}, gadget, { wgUserName: 'Wilfredor',
		wgCanonicalSpecialPageName: 'Upload' } ), [], 'and only on the list of files' );
	assert.deepStrictEqual( run( {}, gadget, { wgCanonicalSpecialPageName: 'Listfiles' } ), [],
		'and only logged in' );
	var page = {};
	run( page, gadget, list );
	assert.deepStrictEqual( run( page, undefined, list ), [],
		'a second copy on the same page, the gadget beside the line in common.js, ' +
		'leaves it to the first' );
} );

/* --------------------------------------------- comments and nowiki */

// Pointed out by Nux in the gadget proposal, 28 November 2026. The reader
// took no account of nowiki tags or HTML comments, which MediaWiki sets aside
// before it splits a template at its pipes or finds a category.

t( 'setting the markup aside and putting it back gives the page back to the byte', function () {
	[
		PAGE,
		'a <!-- b | c --> d',
		'<nowiki>{{x|y}}</nowiki> and <NoWiki>]]</NOWIKI > and <nowiki />',
		'<math>x_{a_{b}}</math>',
		'<ref name="n">{{cite|a=b}}</ref> and again <ref name="n" />',
		'an <!-- unclosed comment | that runs {{ to the end',
		'an <nowiki> left open | is only text',
		'<pre>x</pre> but <prefix>|</prefix> is not a pre',
		'a <!-- comment holding <nowiki> --> then a closing </nowiki>',
		'<nowiki><!-- </nowiki> -->',
		'text that looks like <<<c0>>> and <<<#t1>>> markers <!-- x -->',
		'<includeonly>[[Category:Only where it is used]]',
		'<!--->still inside the comment'
	].forEach( function ( text ) {
		var page = lib.hideMarkup( text );
		assert.strictEqual( page.show( page.text ), text, text );
	} );
} );

t( 'what a comment or a tag holds is out of sight, read the way MediaWiki reads it', function () {
	assert.strictEqual( lib.hideMarkup( 'a <!-- b | c --> d <nowiki>{{x|y}}</nowiki> e' ).text,
		'a <<<c0>>> d <<<t1>>> e' );
	assert.strictEqual( lib.hideMarkup( 'an <nowiki> left open | is only text' ).text,
		'an <nowiki> left open | is only text',
		'MediaWiki keeps a tag that never closes as text and reads on after it' );
	var open = lib.hideMarkup( 'x <!-- left open | {{' );
	assert.strictEqual( open.text, 'x <<<c0>>>',
		'a comment that never closes runs to the end of the page' );
	assert.strictEqual( open.openAtEnd, '<<<c0>>>' );
	assert.strictEqual( lib.hideMarkup( 'x <!-- closed -->' ).openAtEnd, '' );
	assert.strictEqual( lib.hideMarkup( '<prefix>|</prefix>' ).text, '<prefix>|</prefix>',
		'a tag whose name only starts like pre is not a pre' );
	assert.strictEqual( lib.hideMarkup( 'a <NOWIKI>|</nowiki > b' ).text, 'a <<<t0>>> b',
		'a tag name matches in any case, and its closing tag may have a space in it' );
	assert.strictEqual( lib.hideMarkup( 'a <ref name="n" /> | b' ).text, 'a <<<t0>>> | b',
		'a tag that ends in a slash holds nothing' );
	assert.strictEqual( lib.hideMarkup( 'a <!-- <nowiki> --> | </nowiki>' ).text,
		'a <<<c0>>> | </nowiki>', 'whichever opens first wins' );
} );

t( 'a pipe or a description inside a comment is not part of the description', function () {
	// THE BUG: the pipe inside the comment split the parameter, so the
	// description stopped in the middle of the comment, and the Spanish one
	// switched off inside it came into the form as a description of the file.
	var page = PAGE.replace( '{{en|1=A stone bridge}}',
		'{{en|1=A stone bridge}}\n<!-- {{es|1=Un puente}} | to check -->' );
	assert.deepStrictEqual( lib.readDescriptions( page ), [
		{ lang: 'en', text: 'A stone bridge' },
		{ lang: '', text: '<!-- {{es|1=Un puente}} | to check -->' }
	] );
	assert.strictEqual( lib.writeDescriptions( page, lib.readDescriptions( page ) ), page,
		'read and written back, nothing changes' );
	assert.strictEqual( lib.writeDescriptions( page, [
		{ lang: 'en', text: 'A stone bridge over the Orinoco' },
		{ lang: '', text: '<!-- {{es|1=Un puente}} | to check -->' }
	] ), page.replace( 'A stone bridge}}', 'A stone bridge over the Orinoco}}' ),
	'the description changes and the comment is still whole' );
} );

t( 'two closing braces inside a math tag do not end the template', function () {
	// The braces of the formula closed {{Information}} early, so the
	// description was read short and the form offered to save that.
	var formula = 'The unit computes <math>\\sigma(\\sum_{i}{w_{i}})</math>',
		page = PAGE.replace( 'A stone bridge', formula );
	assert.deepStrictEqual( lib.readDescriptions( page ), [ { lang: 'en', text: formula } ] );
	assert.strictEqual( lib.writeDescriptions( page, [ { lang: 'en', text: 'A stone bridge' } ] ),
		PAGE );
} );

t( 'a pipe inside nowiki is text, not the end of the parameter', function () {
	// THE BUG: the description ended at the pipe inside the nowiki, and a
	// new one replaced only that much, leaving the rest of the old one behind
	// as a parameter of its own.
	var page = PAGE.replace( '{{en|1=A stone bridge}}',
		'A stone bridge, <nowiki>|</nowiki> marks the span' );
	assert.deepStrictEqual( lib.readDescriptions( page ),
		[ { lang: '', text: 'A stone bridge, <nowiki>|</nowiki> marks the span' } ] );
	assert.strictEqual( lib.writeDescriptions( page, [ { lang: 'en', text: 'A stone bridge' } ] ),
		PAGE, 'the old description goes entirely' );
} );

t( 'a comment where a parameter name goes is carried as it stands', function () {
	// MediaWiki reads {{en|<!-- x -->1=a}} as the parameter 1. Taken whole
	// for the text, it was written back as {{en|1=<!-- x -->1=a}}, which
	// shows "1=a".
	var page = PAGE.replace( '{{en|1=A stone bridge}}', '{{en|<!-- checked -->1=A stone bridge}}' );
	assert.deepStrictEqual( lib.readDescriptions( page ),
		[ { lang: '', text: '{{en|<!-- checked -->1=A stone bridge}}' } ] );
	assert.strictEqual( lib.writeDescriptions( page, lib.readDescriptions( page ) ), page );
	// A comment inside the NAME of the description parameter is dropped from
	// the name, as MediaWiki drops it, so the description is still found.
	var named = PAGE.replace( '|description=', '|description <!-- what it shows -->=' );
	assert.deepStrictEqual( lib.readDescriptions( named ), [ { lang: 'en', text: 'A stone bridge' } ] );
	assert.strictEqual( lib.writeDescriptions( named, [ { lang: 'en', text: 'A bridge' } ] ),
		named.replace( 'A stone bridge', 'A bridge' ), 'and the comment stays where it was' );
} );

t( 'a category commented out, or inside nowiki, is not a category of the file', function () {
	// THE BUG: both were in the form as categories of the file, removing
	// them wrote into the comment and the nowiki, and the toolbar answered
	// "already there" for a file that was not in the category.
	var page = PAGE + '\n<!-- [[Category:Bridges in Peru]] -->\n' +
		'<nowiki>[[Category:Example]]</nowiki>';
	assert.deepStrictEqual( lib.readCategories( page ),
		[ 'Bridges in Venezuela', 'Photographs by Wilfredor' ] );
	assert.strictEqual( lib.categoryChange( page, 'Bridges in Peru', true ).skip, 'not in it' );
	assert.ok( /\n\[\[Category:Bridges in Peru\]\]\n$/.test(
		lib.categoryChange( page, 'Bridges in Peru', false ).text ),
	'adding it adds it, where MediaWiki will see it' );
	assert.strictEqual( lib.writeCategories( page, lib.readCategories( page ) ), page );
	var none = lib.writeCategories( page, [] );
	assert.ok( none.indexOf( '<!-- [[Category:Bridges in Peru]] -->' ) !== -1 &&
		none.indexOf( '<nowiki>[[Category:Example]]</nowiki>' ) !== -1,
	'taking every category off leaves the comment and the nowiki as they were' );
	assert.deepStrictEqual(
		lib.readCategories( '[[Category:Bridges in Venezuela<!-- the river -->|Orinoco]]' ),
		[ 'Bridges in Venezuela' ], 'a comment inside a category link is not part of its name' );
} );

t( 'a new category does not go inside a comment left open at the end of the page', function () {
	// MediaWiki runs a comment that never closes to the end of the page, so
	// a category appended after it would be inside it and do nothing, while
	// the toolbar said "added".
	var page = PAGE + '\n<!-- [[Category:Old name]]',
		out = lib.categoryChange( page, 'Stone bridges', false ).text;
	assert.strictEqual( out, PAGE + '\n[[Category:Stone bridges]]\n<!-- [[Category:Old name]]' );
	assert.deepStrictEqual( lib.readCategories( out ),
		[ 'Bridges in Venezuela', 'Photographs by Wilfredor', 'Stone bridges' ] );
} );

t( 'a category taken off the end of a line does not pull the next line up', function () {
	// THE BUG: the line break after every link that went was taken with
	// it, so the licence heading below joined the template line and was no
	// longer a heading.
	var page = PAGE.replace( '{{Location|8.1|-63.5}}\n\n',
		'{{Location|8.1|-63.5}} [[Category:Bridges in Peru]]\n' );
	assert.strictEqual(
		lib.writeCategories( page, [ 'Bridges in Venezuela', 'Photographs by Wilfredor' ] ),
		page.replace( ' [[Category:Bridges in Peru]]', '' ) );
	var two = '[[Category:A]] [[Category:B]]\n[[Category:C]]';
	assert.strictEqual( lib.writeCategories( two, [ 'B', 'C' ] ), '[[Category:B]]\n[[Category:C]]' );
	assert.strictEqual( lib.writeCategories( two, [ 'A', 'C' ] ), '[[Category:A]]\n[[Category:C]]' );
	assert.strictEqual( lib.writeCategories( two, [ 'C' ] ), '[[Category:C]]',
		'a line left with nothing on it goes' );
	assert.strictEqual( lib.writeCategories( 'Text\n[[Category:A]]', [ 'A', 'B', 'b' ] ),
		'Text\n[[Category:A]]\n[[Category:B]]\n', 'one new category asked for twice is written once' );
} );

t( 'the whole script sits inside one nowiki, so it is published as it is written', function () {
	// Nux, same day: "You seem to be using \u123 encoding quite a lot, which
	// makes the code a bit hard to read and should not be necessary." It was
	// not. The deploy escaped every pair of braces because a nowiki left open
	// protects nothing, but this one closes on the last line, and Commons,
	// asked with action=parse, records no template, file link or category
	// from inside it and signs nothing in it on save. tools/upload_fpc_scripts.py
	// now publishes such a file unescaped, which holds only while nothing in
	// between closes the nowiki early.
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' ),
		lines = source.replace( /\n+$/, '' ).split( '\n' );
	assert.ok( /<nowiki>$/.test( lines[ 0 ] ), 'it opens on the first line' );
	assert.strictEqual( lines[ lines.length - 1 ], '// </nowiki>', 'and closes on the last' );
	assert.ok( !/<\/nowiki\s*>/i.test( lines.slice( 1, -1 ).join( '\n' ) ),
		'with nothing in between that would close it first' );
} );

/* ----------------------------------------------- the category bar */

t( 'adding or removing one category says why when there is nothing to do', function () {
	assert.strictEqual( lib.categoryChange( PAGE, 'bridges in venezuela', false ).skip,
		'already there' );
	assert.strictEqual( lib.categoryChange( PAGE, 'Stone bridges', true ).skip, 'not in it' );
	assert.strictEqual( lib.categoryChange( PAGE, 'Photographs by Wilfredor', true ).text,
		PAGE.replace( '\n[[Category:Photographs by Wilfredor|Bridge]]', '' ) );
} );

ta( 'one file refused does not stop the category reaching the files after it', function () {
	// THE BUG: categoriseAll was a chain of then() with fail() on each file.
	// jQuery's fail() hands back the promise it was given, refused, so the
	// first refusal skipped every file after it and the chain never ended:
	// the buttons stayed disabled. The real function, cut out of the source,
	// with Commons answering the way mw.Api does, a refusal carrying its
	// code and the whole answer.
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-listfiles-editor.js' ), 'utf8' ),
		code = source.slice( source.indexOf( '\tasync function categoriseAll' ),
			source.indexOf( '\tfunction buildToolbar' ) ),
		pages = { 'File:A.jpg': '[[Category:X]]', 'File:B.jpg': 'gone',
			'File:C.jpg': '[[Category:Y]]', 'File:D.jpg': '[[Category:X]]' },
		saved = [],
		progress = [];
	assert.ok( code.length > 0 && code.indexOf( 'function buildToolbar' ) === -1 );
	function refused( errorCode ) {
		return { then: function ( resolve, reject ) {
			reject( errorCode, { error: { code: errorCode } } );
		} };
	}
	var categoriseAll = new Function( 'readPage', 'savePage', 'categoryChange',
		code + '\nreturn categoriseAll;' )(
		function ( title ) {
			return pages[ title ] === 'gone' ? refused( 'missing' ) :
				Promise.resolve( { text: pages[ title ] } );
		},
		function ( title, text, summary ) {
			saved.push( [ title, text, summary ] );
			return title === 'File:D.jpg' ? refused( 'editconflict' ) : Promise.resolve( {} );
		},
		lib.categoryChange );
	return categoriseAll( [ 'File:A.jpg', 'File:B.jpg', 'File:C.jpg', 'File:D.jpg' ], 'Y', false,
		function ( done, total, title, what ) {
			progress.push( done + '/' + total + ' ' + title + ' ' + what );
		} ).then( function ( failed ) {
		assert.deepStrictEqual( progress, [ '1/4 File:A.jpg added', '2/4 File:B.jpg failed',
			'3/4 File:C.jpg already there', '4/4 File:D.jpg failed' ] );
		assert.deepStrictEqual( failed, [ 'File:B.jpg: missing', 'File:D.jpg: editconflict' ] );
		assert.deepStrictEqual( saved.map( function ( s ) {
			return s[ 0 ] + ' ' + s[ 1 ];
		} ), [ 'File:A.jpg [[Category:X]]\n[[Category:Y]]\n',
			'File:D.jpg [[Category:X]]\n[[Category:Y]]\n' ] );
		assert.ok( /^Adding \[\[Category:Y\]\] \(via /.test( saved[ 0 ][ 2 ] ),
			'the summary names the category and the tool' );
	} );
} );

( function runLater() {
	var next = later.shift();
	if ( !next ) {
		console.log( '\n' + passed + ' assertions groups passed' );
		return;
	}
	Promise.resolve().then( next.fn ).then( function () {
		passed++;
		console.log( '  ok  ' + next.name );
		runLater();
	}, function ( error ) {
		console.error( '  FAIL  ' + next.name );
		console.error( error );
		process.exitCode = 1;
	} );
}() );
