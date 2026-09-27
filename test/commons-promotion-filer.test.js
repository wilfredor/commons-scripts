/*
 * Unit tests for the pure helpers of commons-promotion-filer.js.
 * Run: node commons-promotion-filer.test.js
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ) );

var pass = 0;
function t( name, fn ) {
	fn();
	pass++;
	console.log( '  ok  ' + name );
}

// A real section of User talk:Wilfredor, 27 September 2026, trimmed to three
// notices. The underscores, the signatures and the second parameter holding a
// pipe are all as QICbot writes them.
var QI_SECTION = '== Quality Image Promotion (27 September 2026) ==\n\n' +
	'{{QICpromoted|File:Palácio_Quitandinha,_Petropolis.jpg|Palácio Quitandinha, ' +
	'Petropolis. --[[User:Wilfredor|Wilfredor]] 11:32, 24 September 2026 (UTC) ' +
	'|<br />{{s}} Good quality. --[[User:AFBorchert|AFBorchert]] 12:32, 24 September 2026 (UTC)}}\n' +
	'{{QICpromoted|File:Panorama_360_of_Basilique_Saint-Patrick,_Montreal,_Quebec,_Canada.jpg|' +
	'Panorama 360. --[[User:Wilfredor|Wilfredor]] 11:32, 24 September 2026 (UTC) |}}\n' +
	'{{QICpromoted|File:Person_in_winter_clothing_in_Quebec_City.jpg|A person. ' +
	'--[[User:Wilfredor|Wilfredor]] 11:32, 24 September 2026 (UTC) |}}\n';

var FP_SECTION = '== FP Promotion: Example.jpg ==\n' +
	'{{FPpromotion|File:Example.jpg|subpage=File:Example.jpg}} /~~~~\n\n' +
	'== Set Promoted to FP: Cypraeidae shells ==\n' +
	'{{FPpromotionSet2|Cypraeidae shells|subpage=Set/Cypraeidae shells}} /~~~~\n';

t( 'reads every file out of a real section of notices', function () {
	var files = lib.filesInNotices( QI_SECTION, [ lib.QI_TEMPLATE ] );
	assert.deepStrictEqual( files, [
		'File:Palácio Quitandinha, Petropolis.jpg',
		'File:Panorama 360 of Basilique Saint-Patrick, Montreal, Quebec, Canada.jpg',
		'File:Person in winter clothing in Quebec City.jpg'
	], 'underscores are spaces, and the second parameter is not a file' );
} );

t( 'a file named twice is one file', function () {
	var twice = QI_SECTION + QI_SECTION;
	assert.strictEqual( lib.filesInNotices( twice, [ lib.QI_TEMPLATE ] ).length, 3,
		'the same picture is promoted once however many archives carry it' );
} );

t( 'the set notice names a set, not a file, and is not mistaken for one',
	function () {
		var files = lib.filesInNotices( FP_SECTION, lib.FP_TEMPLATES );
		assert.deepStrictEqual( files, [ 'File:Example.jpg' ],
			'FPpromotionSet2 names the set, whose first parameter is a title ' +
			'with no namespace: it has no file to file' );
	} );

t( 'a set promotion is counted and said, not silently dropped', function () {
	assert.strictEqual( lib.setNotices( FP_SECTION ), 1 );
	assert.strictEqual( lib.setNotices( QI_SECTION ), 0 );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	assert.ok( /note\( sets, 'were promoted as a set/.test( source ),
		'the plan says how many it cannot list, and why' );
} );

t( 'the wrong template is not read', function () {
	assert.deepStrictEqual( lib.filesInNotices( QI_SECTION, lib.FP_TEMPLATES ), [] );
	assert.deepStrictEqual( lib.filesInNotices( FP_SECTION, [ lib.QI_TEMPLATE ] ), [] );
} );

t( 'a title is what Commons means by it', function () {
	assert.strictEqual( lib.normaliseTitle( 'File:A_b__c.jpg' ), 'File:A b c.jpg' );
	assert.strictEqual( lib.normaliseTitle( 'Image:Old style.jpg' ), 'File:Old style.jpg' );
	assert.strictEqual( lib.normaliseTitle( '  File: Spaced .jpg ' ), 'File:Spaced .jpg' );
	assert.strictEqual( lib.normaliseTitle( 'Not a file at all' ), '',
		'a parameter that is not a file is not a file' );
	assert.strictEqual( lib.normaliseTitle( '' ), '' );
	assert.strictEqual( lib.normaliseTitle( undefined ), '' );
} );

t( 'the plan puts every file in exactly one bucket', function () {
	var promoted = [ 'File:Mine.jpg', 'File:Filed.jpg', 'File:Theirs.jpg', 'File:Gone.jpg' ];
	var plan = lib.planFiling( promoted,
		{ 'File:Filed.jpg': true },
		{ 'File:Mine.jpg': 'Wilfredor', 'File:Filed.jpg': 'Wilfredor',
			'File:Theirs.jpg': 'Diliff', 'File:Gone.jpg': null },
		'Wilfredor' );
	assert.deepStrictEqual( plan.file, [ 'File:Mine.jpg' ] );
	assert.deepStrictEqual( plan.filed, [ 'File:Filed.jpg' ] );
	assert.deepStrictEqual( plan.notYours, [ 'File:Theirs.jpg' ] );
	assert.deepStrictEqual( plan.gone, [ 'File:Gone.jpg' ] );
	assert.strictEqual( plan.file.length + plan.filed.length + plan.notYours.length +
		plan.gone.length, promoted.length, 'nothing is counted twice or lost' );
} );

t( 'being filed already beats every other reason', function () {
	// A file that is in the category is done, whoever uploaded it. Asking
	// about the uploader first would report somebody else's picture as a
	// problem on a job that is finished.
	var plan = lib.planFiling( [ 'File:X.jpg' ], { 'File:X.jpg': true },
		{ 'File:X.jpg': 'Somebody' }, 'Wilfredor' );
	assert.deepStrictEqual( plan.filed, [ 'File:X.jpg' ] );
	assert.deepStrictEqual( plan.notYours, [] );
} );

t( 'a file whose uploader is unknown is not written to', function () {
	// The API answers nothing about a page that is not there. Treating that
	// as "not yours" would be a guess; treating it as yours would write to a
	// page that does not exist.
	var plan = lib.planFiling( [ 'File:X.jpg' ], {}, {}, 'Wilfredor' );
	assert.deepStrictEqual( plan.gone, [ 'File:X.jpg' ] );
	assert.deepStrictEqual( plan.file, [] );
} );

t( 'a category already there is recognised however it is spelled', function () {
	var page = 'Some text\n[[Category:Quality_images by Wilfredor]]\n';
	assert.ok( lib.hasCategory( page, 'Quality images by Wilfredor' ),
		'an underscore and a space are the same category' );
	assert.ok( lib.hasCategory( page, 'Category:Quality images by Wilfredor' ),
		'with or without the namespace in the question' );
	assert.ok( lib.hasCategory( '[[Category:Quality images by Wilfredor|Rouen]]',
		'Quality images by Wilfredor' ), 'a sort key does not hide it' );
	assert.ok( !lib.hasCategory( page, 'Quality images by Somebody' ) );
	assert.ok( !lib.hasCategory( '[[Category:Quality images by Wilfredor extra]]',
		'Quality images by Wilfredor' ), 'a longer name is a different category' );
} );

t( 'the category goes at the end, on its own line, once', function () {
	var page = '{{Information}}\n[[Category:Rouen]]\n';
	var next = lib.withCategory( page, 'Quality images by Wilfredor' );
	assert.strictEqual( next,
		'{{Information}}\n[[Category:Rouen]]\n[[Category:Quality images by Wilfredor]]' );
	assert.strictEqual( lib.withCategory( next, 'Quality images by Wilfredor' ), null,
		'a second pass writes nothing, which is what stops a retry duplicating it' );
	assert.strictEqual( lib.withCategory( page, 'Category:Quality images by Wilfredor' ),
		next, 'the namespace in the answer is not repeated in the page' );
	assert.strictEqual( lib.withCategory( page, '' ), null );
} );

t( 'trailing whitespace is not carried into the edit', function () {
	assert.strictEqual( lib.withCategory( 'Text\n\n\n', 'X' ), 'Text\n[[Category:X]]' );
} );

t( 'the first question arrives with the conventional answer in it', function () {
	assert.strictEqual( lib.guessCategory( 'qi', 'Wilfredor' ),
		'Quality images by Wilfredor' );
	assert.strictEqual( lib.guessCategory( 'fp', 'Wilfredor' ),
		'Featured pictures by User:Wilfredor' );
	// Both are real categories of this user, which is why they are the guess:
	// 1703 files in the first and 216 in the second on 2026-09-27.
} );

// A talk page the shape his really is: sections of bot notices, each closed
// by the bot's own signature, with unrelated sections among them.
var TALK = [
	'Some preamble.',
	'',
	'== Quality Image Promotion (21 September 2026) ==',
	'{{QICpromoted|File:A.jpg|nom|rev}}',
	'{{QICpromoted|File:B.jpg|nom|rev}}',
	'--[[User:QICbot|QICbot]] ([[User talk:QICbot|<span class="signature-talk">' +
		'{{int:Talkpagelinktext}}</span>]]) 05:01, 21 September 2026 (UTC)',
	'',
	'== Convite para participar do Wiki Loves Monuments ==',
	'Olá, Wilfredor! Muito obrigado pela sua participação.',
	'--[[User:Someone|Someone]] 10:00, 1 January 2026 (UTC)',
	'',
	'== Quality Image Promotion (22 September 2026) ==',
	'{{QICpromoted|File:C.jpg|nom|rev}}',
	'--[[User:QICbot|QICbot]] 05:01, 22 September 2026 (UTC)',
	'',
	'== Quality Image Promotion (23 September 2026) ==',
	'{{QICpromoted|File:D.jpg|nom|rev}}',
	'Thanks for these! --[[User:Friend|Friend]] 09:00, 23 September 2026 (UTC)',
	'',
	'== FP Promotion: E.jpg ==',
	'{{FPpromotion|File:E.jpg|subpage=File:E.jpg}} /[[User:Closer|Closer]] ' +
		'12:00, 1 May 2026 (UTC)',
	''
].join( '\n' );

t( 'a notice goes only when its own picture is filed', function () {
	var cut = lib.stripNotices( TALK, { 'File:A.jpg': true }, [ 'QICpromoted' ] );
	assert.deepStrictEqual( cut.files, [ 'File:A.jpg' ] );
	assert.ok( cut.text.indexOf( 'File:B.jpg' ) !== -1,
		'the one that is not filed stays, in its own section' );
	assert.ok( cut.text.indexOf( '21 September 2026' ) !== -1,
		'and the section stays with it' );
} );

t( 'a section whose notices are all filed goes, signature and all', function () {
	var cut = lib.stripNotices( TALK,
		{ 'File:A.jpg': true, 'File:B.jpg': true }, [ 'QICpromoted' ] );
	assert.deepStrictEqual( cut.sections, [ 'Quality Image Promotion (21 September 2026)' ] );
	assert.ok( cut.text.indexOf( '21 September 2026' ) === -1 );
	assert.ok( cut.text.indexOf( 'QICbot' ) !== -1,
		'the OTHER sections keep their own signature' );
} );

t( 'anything a person wrote keeps its section', function () {
	// The notice goes, because its picture is filed. The section does not,
	// because somebody said thank you in it, and a tool that files pictures
	// does not get to delete that.
	var cut = lib.stripNotices( TALK, { 'File:D.jpg': true }, [ 'QICpromoted' ] );
	assert.deepStrictEqual( cut.files, [ 'File:D.jpg' ] );
	assert.deepStrictEqual( cut.sections, [] );
	assert.ok( /Thanks for these!/.test( cut.text ) );
	assert.ok( cut.text.indexOf( '(23 September 2026) ==' ) !== -1,
		'heading and all' );
} );

t( 'sections with no notices in them are not read, let alone touched', function () {
	var cut = lib.stripNotices( TALK, { 'File:A.jpg': true, 'File:B.jpg': true },
		[ 'QICpromoted' ] );
	assert.ok( /Muito obrigado pela sua participação/.test( cut.text ),
		'an invitation in Portuguese is not a promotion notice' );
	assert.ok( /^Some preamble\./.test( cut.text ),
		'and whatever is above the first heading is not a section at all' );
} );

t( 'a featured picture notice goes with the closer\'s signature', function () {
	var cut = lib.stripNotices( TALK, { 'File:E.jpg': true },
		[ 'FPpromotion', 'FPpromotionSet2' ] );
	assert.deepStrictEqual( cut.sections, [ 'FP Promotion: E.jpg' ] );
	assert.ok( cut.text.indexOf( 'Closer' ) === -1 );
	assert.ok( cut.text.indexOf( 'QICpromoted' ) !== -1,
		'and the Quality Image notices are left alone by the FP button' );
} );

t( 'nothing filed, nothing removed', function () {
	var cut = lib.stripNotices( TALK, {}, [ 'QICpromoted', 'FPpromotion' ] );
	assert.deepStrictEqual( cut.files, [] );
	assert.deepStrictEqual( cut.sections, [] );
	assert.strictEqual( cut.text.replace( /\s+$/, '' ), TALK.replace( /\s+$/, '' ),
		'the page comes back as it went in' );
} );

t( 'a signature is told from a sentence', function () {
	assert.ok( lib.signatureOnly( '--[[User:QICbot|QICbot]] ([[User talk:QICbot|' +
		'<span class="signature-talk">{{int:Talkpagelinktext}}</span>]]) ' +
		'05:01, 21 September 2026 (UTC)' ) );
	assert.ok( lib.signatureOnly( '/[[User:Closer|Closer]] 12:00, 1 May 2026 (UTC)' ) );
	assert.ok( !lib.signatureOnly( 'Thanks! --[[User:Friend|Friend]] 09:00, 23 September 2026 (UTC)' ),
		'a sentence with a signature after it is a sentence' );
	assert.ok( !lib.signatureOnly( 'Olá, Wilfredor!' ) );
	assert.ok( !lib.signatureOnly( '[[:Category:Something]]' ),
		'nothing here says anybody signed it, so it is content' );
} );

t( 'a template is cut by its braces, not by its line', function () {
	var text = 'a {{QICpromoted|File:A.jpg|{{nested|x}}|rev}} b';
	assert.strictEqual( lib.templateEnd( text, text.indexOf( '{{QICpromoted' ) ),
		text.indexOf( ' b' ), 'the nested call does not end it early' );
	var cut = lib.stripNotices( text, { 'File:A.jpg': true }, [ 'QICpromoted' ] );
	assert.strictEqual( cut.text.trim(), 'a  b' );
} );

t( 'the tidy re-reads the page instead of writing back what it read', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var tidy = source.slice( source.indexOf( 'function tidyTalk' ),
		source.indexOf( 'function markRow' ) );
	assert.ok( /action: 'query'[\s\S]{0,200}rvprop: 'content\|timestamp'/.test( tidy ),
		'a run over a hundred files takes minutes and QICbot posts at night' );
	assert.ok( /basetimestamp: rev && rev\.timestamp/.test( tidy ) );
	assert.ok( /cut\.text === wt/.test( tidy ),
		'and an edit that changes nothing is not made' );
	// The tidy is the last thing, after the files are safe.
	assert.ok( source.indexOf( 'tidyTalk( filed, templates, api, panel )' ) !== -1 );
	assert.ok( /The files were filed\. This page was not tidied/.test( tidy ),
		'a tidy that fails says the filing stands' );
} );

t( 'it runs on your own talk page and nowhere else', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	assert.ok( /wgNamespaceNumber' \) !== 3/.test( source ) &&
		/wgTitle' \) !== user/.test( source ),
	'somebody else\'s talk page is not a place to file your pictures from' );
} );

t( 'it writes the category line and nothing else', function () {
	// The person who asked for this asked for the category. Adding
	// {{QualityImage}} where it is missing is a different job, and 18 of a
	// sample of 60 were missing it: doing both in one button would have
	// written a mark nobody asked for onto a third of them.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var edit = source.slice( source.indexOf( 'function fileAll' ),
		source.indexOf( 'function $list_mark' ) );
	assert.ok( /withCategory\( wt, category \)/.test( edit ), 'one change' );
	assert.ok( !/QualityImage/.test( edit ) && !/Assessments/.test( edit ),
		'no assessment template is touched' );
	assert.ok( /nocreate: 1/.test( edit ) && /assert: 'user'/.test( edit ),
		'it never creates a page and never edits logged out' );
	assert.ok( /basetimestamp/.test( edit ),
		'and it will not write over an edit made while the list was on screen' );
	// The page is read again at the moment of writing, so a file filed by
	// somebody else between the plan and the press is left alone.
	assert.ok( /action: 'query'[\s\S]{0,200}rvprop: 'content\|timestamp'/.test( edit ),
		'the text written is the text just read' );
} );

t( 'nothing is asked about by calling it', function () {
	// `new mw.widgets.CategoryInputWidget ? a : b` parses as
	// `( new mw.widgets.CategoryInputWidget ) ? a : b`, so the check WAS the
	// call: the gear threw a TypeError before the panel was drawn, on the
	// first press of it. A feature test that constructs the feature is not a
	// feature test.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var code = source.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	assert.ok( !/new\s+[\w.]+\s*\?/.test( code ),
		'a ternary whose condition is a construction is the bug, not a check' );
	assert.ok( /typeof mw\.widgets\.TitleInputWidget === 'function'/.test( code ),
		'the existence of a widget is asked with typeof' );
	// And it is the widget that exists: mw.widgets.CategoryInputWidget is not
	// a thing, the category box of UploadWizard is a TitleInputWidget with the
	// category namespace.
	assert.ok( !/new mw\.widgets\.CategoryInputWidget/.test( code ) );
	assert.ok( /namespace: 14/.test( code ) && /relative: true/.test( code ),
		'the box holds a category name without the namespace on it' );
	// An icon with no pack behind it is an empty gap, not an error, which is
	// the kind of thing nobody reports and everybody sees.
	var icons = ( code.match( /icon: '(\w+)'/g ) || [] ).map( function ( m ) {
		return m.slice( 7, -1 );
	} );
	var packs = code.slice( code.indexOf( 'mw.loader.using' ),
		code.indexOf( 'mw.loader.using' ) + 400 );
	var have = { tag: 'icons-content', star: 'icons-moderation',
		settings: 'icons-interactions' };
	icons.forEach( function ( name ) {
		assert.ok( have[ name ], 'unknown icon, say which pack has it: ' + name );
		assert.ok( packs.indexOf( have[ name ] ) !== -1,
			name + ' needs ' + have[ name ] );
	} );
} );

console.log( '\n' + pass + ' assertions groups passed' );
