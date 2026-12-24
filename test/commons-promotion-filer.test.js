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
var SOURCE = fs.readFileSync(
	path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
// The ones that wait on a wiki kept in memory, after the others.
var queued = [];
function later( name, fn ) {
	queued.push( { name: name, fn: fn } );
}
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
			'with no namespace, and this one has no gallery above it to read' );
	} );

t( 'a set with no gallery is counted and said, not silently dropped', function () {
	assert.strictEqual( lib.unreadSets( FP_SECTION ), 1 );
	assert.strictEqual( lib.unreadSets( QI_SECTION ), 0 );
	assert.strictEqual( lib.unreadSets( SET_SECTION ), 0,
		'a set whose gallery is read is not one it failed to read' );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	assert.ok( /' set notices have no gallery/.test( source ),
		'the report says how many it cannot list, and why' );
} );

// The first set this author had promoted, as FPCBot wrote it on User
// talk:Wilfredor on 12 November 2026: the files are in the gallery, and the
// notice under it names only the set. Reading the notice alone found nothing
// to file, which is how this was noticed.
var SET_SECTION = '== Set Promoted to FP ==\n' +
	'<gallery mode="packed-hover" heights="120px">\n' +
	'  File:Sciurus carolinensis (gray morph) on a rock, Jardin universitaire ' +
	'Roger-Van den Hende, Quebec City.jpg|Sciurus carolinensis (gray morph) on a ' +
	'rock, Jardin universitaire Roger-Van den Hende, Quebec City\n' +
	'  File:Sciurus carolinensis (black morph) on a rock, Jardin universitaire ' +
	'Roger-Van den Hende, Quebec City.jpg|Sciurus carolinensis (black morph) on a ' +
	'rock, Jardin universitaire Roger-Van den Hende, Quebec City\n' +
	'</gallery>\n' +
	'{{FPpromotionSet2|Gray and black morphs of Sciurus carolinensis|subpage=Set/Gray ' +
	'and black morphs of Sciurus carolinensis|support=18|oppose=0|neutral=0|' +
	'gallerypage=Animals/Mammals|gallerysection=Genus : Sciurus (Tree squirrels)}} ' +
	'/[[User:FPCBot|FPCBot]] ([[User talk:FPCBot|<span class="signature-talk">' +
	'{{int:Talkpagelinktext}}</span>]]) 13:01, 12 November 2026 (UTC)\n';
var GRAY = 'File:Sciurus carolinensis (gray morph) on a rock, Jardin universitaire ' +
	'Roger-Van den Hende, Quebec City.jpg';
var BLACK = 'File:Sciurus carolinensis (black morph) on a rock, Jardin universitaire ' +
	'Roger-Van den Hende, Quebec City.jpg';

t( 'a set is read from the gallery FPCBot writes above its notice', function () {
	assert.deepStrictEqual( lib.filesInNotices( SET_SECTION, lib.FP_TEMPLATES ),
		[ GRAY, BLACK ], 'both pictures, without their captions' );
	assert.deepStrictEqual( lib.filesInNotices( SET_SECTION, [ lib.QI_TEMPLATE ] ), [],
		'and the Quality Image button does not see them' );
} );

t( 'and so is a set announced the way it was until August 2025', function () {
	// The older shape, as it stands on User talk:Needsmoreritalin (May 2025):
	// FPpromotionSet with the whole nomination page, the first file on the
	// line of the gallery tag, and no captions.
	var old = '== Set Promoted to FP ==\n' +
		'<gallery mode=packed heights=80px>File:Hen.jpg\n' +
		'File:Drake.jpg\n' +
		'</gallery>\n' +
		'{{FPpromotionSet|Commons:Featured picture candidates/Set/Ducks}} ' +
		'/[[User:Closer|Closer]] 08:48, 17 May 2025 (UTC)\n';
	assert.ok( lib.FP_TEMPLATES.indexOf( 'FPpromotionSet' ) !== -1,
		'the pages carrying it are found at all' );
	assert.deepStrictEqual( lib.filesInNotices( old, lib.FP_TEMPLATES ),
		[ 'File:Hen.jpg', 'File:Drake.jpg' ] );
	assert.strictEqual( lib.unreadSets( old ), 0 );
} );

t( 'a gallery further up is not the set\'s', function () {
	var apart = '== Set Promoted to FP ==\n' +
		'<gallery>\nFile:Somebody else.jpg\n</gallery>\n' +
		'Look at these!\n' +
		'{{FPpromotionSet2|Things|subpage=Set/Things}} /~~~~\n';
	assert.deepStrictEqual( lib.filesInNotices( apart, lib.FP_TEMPLATES ), [],
		'only a gallery right above the notice is its list of files' );
	assert.strictEqual( lib.setGallery( apart, apart.indexOf( '{{FPpromotionSet2' ) ),
		null );
	assert.strictEqual( lib.unreadSets( apart ), 1, 'and it is said, not dropped' );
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
		{ 'File:Mine.jpg': true, 'File:Theirs.jpg': false },
		{ 'File:Mine.jpg': true, 'File:Filed.jpg': true, 'File:Theirs.jpg': true,
			'File:Gone.jpg': false } );
	assert.deepStrictEqual( plan.file, [ 'File:Mine.jpg' ] );
	assert.deepStrictEqual( plan.filed, [ 'File:Filed.jpg' ] );
	assert.deepStrictEqual( plan.notYours, [ 'File:Theirs.jpg' ] );
	assert.deepStrictEqual( plan.gone, [ 'File:Gone.jpg' ] );
	assert.strictEqual( plan.file.length + plan.filed.length + plan.notYours.length +
		plan.gone.length, promoted.length, 'nothing is counted twice or lost' );
} );

t( 'being filed already beats every other reason', function () {
	// A file that is in the category is done, whoever took it. Asking about
	// the author first would report somebody else's picture as a problem on a
	// job that is finished.
	var plan = lib.planFiling( [ 'File:X.jpg' ], { 'File:X.jpg': true },
		{ 'File:X.jpg': false }, { 'File:X.jpg': true } );
	assert.deepStrictEqual( plan.filed, [ 'File:X.jpg' ] );
	assert.deepStrictEqual( plan.notYours, [] );
} );

t( 'what cannot be established is never filed', function () {
	// 27 September 2026: 18 pictures by Flickr photographers went into this
	// user's own Featured Pictures category, and he found them. planFiling
	// filed a null verdict, on the reasoning that a page saying nothing about
	// its author is not evidence of somebody else. But null did not mean the
	// page said nothing. It meant the tool could not tell, which is the case
	// where a category of your own pictures must not be written.
	var plan = lib.planFiling( [ 'File:X.jpg' ], {}, { 'File:X.jpg': null },
		{ 'File:X.jpg': true } );
	assert.deepStrictEqual( plan.file, [], 'a maybe is not a yes' );
	assert.deepStrictEqual( plan.notYours, [ 'File:X.jpg' ],
		'and it is listed, where one tick files it' );
	// Only a yes.
	assert.deepStrictEqual( lib.planFiling( [ 'File:Y.jpg' ], {},
		{ 'File:Y.jpg': true }, { 'File:Y.jpg': true } ).file, [ 'File:Y.jpg' ] );
} );

t( 'a picture is whose the page says it is, not whose upload was last',
	function () {
		// Reported 2026-09-27 about File:El Coco, Coche Island.JPG: his
		// photograph, uploaded by him in 2007, with a cleaned up version
		// uploaded by somebody else in 2012. Asking who uploaded the version
		// that is there NOW called it not his.
		var elCoco = '{{Information\n|Source={{own}}\n|Date=2007\n' +
			'|Author=[[User:Wilfredor]]\n|Permission=Own work\n}}';
		assert.strictEqual( lib.ownsFile( elCoco, 'Aleks G', 'Wilfredor' ), true );
		assert.strictEqual(
			lib.ownsFile( '{{Information|Author=[[User:Diliff|David Iliff]]}}',
				'Diliff', 'Wilfredor' ), false );
		// No author to read: then, and only then, the uploader is asked, and
		// only when the page claims own work.
		assert.strictEqual( lib.ownsFile( '{{Information|Source={{own}}}}',
			'Wilfredor', 'Wilfredor' ), true );
		assert.strictEqual( lib.ownsFile( '{{Information|Source={{own}}}}',
			'Somebody', 'Wilfredor' ), false );
		assert.strictEqual( lib.ownsFile( '{{Information|Description=x}}',
			'Somebody', 'Wilfredor' ), null, 'nothing said either way' );
	} );

t( 'the author field is read to its end, not to the first pipe', function () {
	assert.strictEqual( lib.authorField(
		'{{Information|Author={{Creator:Wilfredo Rafael Rodriguez Hernandez}}|Date=2007}}'
	).raw, '{{Creator:Wilfredo Rafael Rodriguez Hernandez}}' );
	assert.strictEqual( lib.authorField(
		'{{Information|Author=[[User:Wilfredor|Wilfredor]]|Date=2007}}'
	).username, 'Wilfredor' );
	assert.strictEqual( lib.authorField( '|Photographer=[[User:X]]' ).username, 'X',
		'a photograph has a photographer, an artwork an artist' );
	assert.strictEqual( lib.authorField( '|Author=Jane Doe (1901-1980)' ).username,
		'Jane Doe', 'a bare name is a name' );
	assert.strictEqual( lib.authorField( '{{Information|Date=2007}}' ).username, null );
} );

t( 'a credited photographer is somebody else, account or not', function () {
	// The 18 of 27 September 2026, every one of them like this: a photographer
	// credited by name and a link to their Flickr page, no Commons account to
	// resolve the name against, and no claim of own work anywhere on the page.
	// The old rule asked whether the name was a Commons account and read "not
	// an account" as "nobody", which left the picture looking unclaimed.
	var flickr = '{{Information|Author=[https://www.flickr.com/people/22170893@N06 ' +
		'Gregory "Slobirdr" Smith]|Source=Flickr}}';
	assert.strictEqual( lib.ownsFile( flickr, 'Wilfredor', 'Wilfredor', {} ), false,
		'transferring a picture to Commons does not make it yours' );
	assert.strictEqual( lib.ownsFile(
		'{{Information|Author={{Creator:Christopher Michel}}}}',
		'Wilfredor', 'Wilfredor', {} ), false, 'nor does a creator page' );
	// What may still outweigh a loose name: the page's own claim of own work,
	// which is the commonest shape of all among his files. It is checked
	// before the name is judged, and only a LINKED account beats it.
	var own = '|Source={{own}}';
	assert.strictEqual( lib.ownsFile( '{{Information|Author=Q15407629' + own + '}}',
		'Wilfredor', 'Wilfredor', {} ), true, 'a Wikidata item is not an editor' );
	assert.strictEqual( lib.ownsFile(
		'{{Information|Author=Wilfredo Rafael Rodriguez Hernandez' + own + '}}',
		'Wilfredor', 'Wilfredor', {} ), true, 'nor is his own name written out' );
	assert.strictEqual( lib.ownsFile(
		'{{Information|Author=[[User:Alvesgaspar|Alvesgaspar]]' + own + '}}',
		'Alvesgaspar', 'Wilfredor', {} ), false, 'a linked account is another editor' );
	assert.strictEqual( lib.ownsFile( '{{Information|Author={{U|2012rc}}}}',
		'SVG-image-maker', 'Wilfredor', {} ), false,
	'and so is this one, credited the short way' );
} );

t( 'his own creator page is read, not followed', function () {
	// [[:Creator:Wilfredo Rafael Rodriguez Hernandez]] is him. It does not
	// link to [[User:Wilfredor]] at all: what says so is
	// "Alternative names = Wilfredor" with "type = commons user", so the page
	// is read and the name compared.
	var his = '{{Creator\n | Alternative names = Wilfredor\n | Birthloc = ' +
		'Guatire, Venezuela\n | Wikidata = Q115464159\n | type = commons user\n}}';
	assert.ok( lib.creatorIsUser( his, 'Wilfredor' ) );
	assert.ok( !lib.creatorIsUser( '{{Creator|Name=Christopher Michel}}', 'Wilfredor' ) );
	assert.ok( lib.creatorIsUser( '{{Creator|Name=Somebody}}[[User:Wilfredor]]',
		'Wilfredor' ), 'a link to the account counts too' );
	assert.deepStrictEqual(
		lib.creatorPagesIn( '{{Creator:Wilfredo Rafael Rodriguez Hernandez}}' ),
		[ 'Creator:Wilfredo Rafael Rodriguez Hernandez' ] );
	// Told that the creator page is his, the file is his, with no own-work
	// marker needed anywhere.
	assert.strictEqual( lib.ownsFile(
		'{{Information|Author={{Creator:Wilfredo Rafael Rodriguez Hernandez}}}}',
		'Somebody', 'Wilfredor',
		{ 'Creator:Wilfredo Rafael Rodriguez Hernandez': true } ), true );
} );

t( 'a photograph of an artwork is credited in the source field', function () {
	// File:Miranda en la Carraca by Arturo Michelena.jpg: an {{Artwork}} whose
	// artist is the painter, dead in 1898, and whose source reads
	// "Photographed by [[User:Wilfredor]]". Reading the author field alone
	// leaves his own photograph looking unattributed.
	var artwork = '{{Artwork\n| source = {{en|Photographed by ' +
		'[[User:Wilfredor|Wilfredor ]]}}\n| artist =\n}}';
	assert.deepStrictEqual( lib.attributionPages( artwork ), [ 'User:Wilfredor' ] );
	assert.strictEqual( lib.ownsFile( artwork, 'Somebody', 'Wilfredor', {} ), true );
	// And a source naming somebody else does not make it theirs either way:
	// the author field still decides when it names anybody.
	assert.strictEqual( lib.namesSomebody( '{{own}}' ), false,
		'an own-work marker credits nobody' );
	assert.strictEqual( lib.namesSomebody( '' ), false );
	assert.strictEqual( lib.namesSomebody( '{{Creator:Christopher Michel}}' ), true );
} );

t( 'an author field that names two people is read to the end of it', function () {
	// Reported 2026-09-27 about
	// File:Ballet Don Quijote en Teatro Teresa Carreño 3.jpg, left out although
	// it is his. Its Author field names the choreographer AND the
	// photographer:
	//
	//   Theatrical Artwork by [[User:Laura Fiorucci|Laura Fiorucci]].
	//   Picture by {{User:The Photographer/info}}
	//
	// Reading it left to right takes the first name and skips the file. All 9
	// of his Quality Images that mention that choreographer credit him for the
	// picture in the same field.
	var raw = 'Theatrical Artwork by [[User:Laura Fiorucci|Laura Fiorucci]]. ' +
		'Picture by  {{User:The Photographer/info}}';
	assert.deepStrictEqual( lib.userPagesIn( raw ),
		[ 'User:Laura Fiorucci', 'User:The Photographer/info' ],
		'both the link and the transclusion point somewhere' );
	var wt = '{{Information|Author=' + raw + '|Source={{own}}}}';
	// User:The Photographer/info is a redirect to User:Wilfredor/info, so it
	// is his attribution template. Told that, the field names him.
	assert.strictEqual( lib.ownsFile( wt, 'Wilfredor', 'Wilfredor',
		{ 'User:The Photographer/info': true } ), true );
	// Not told, the field still links another editor's account, and a linked
	// account outweighs the own-work marker: it skips, which is where it was.
	assert.strictEqual( lib.ownsFile( wt, 'Wilfredor', 'Wilfredor', {} ), false );
	// A field naming nobody but another editor is still another editor's.
	assert.strictEqual( lib.ownsFile(
		'{{Information|Author=[[User:Alvesgaspar|Alvesgaspar]]|Source={{own}}}}',
		'Alvesgaspar', 'Wilfredor', { 'User:The Photographer/info': true } ), false );
} );

t( 'a page in your own space needs no request to recognise', function () {
	assert.ok( lib.inUserSpace( 'User:Wilfredor/info', 'Wilfredor' ) );
	assert.ok( lib.inUserSpace( 'User:Wilfredor', 'wilfredor' ), 'the first letter is free' );
	assert.ok( !lib.inUserSpace( 'User:Wilfredor2/info', 'Wilfredor' ),
		'a longer name is a different person' );
	assert.ok( !lib.inUserSpace( 'User:Somebody/info', 'Wilfredor' ) );
	assert.ok( !lib.inUserSpace( 'Category:Files of Wilfredor', 'Wilfredor' ),
		'a category is not user space' );
	assert.strictEqual( lib.ownsFile( '{{Information|Author=Picture by ' +
		'[[User:Wilfredor|Wilfredor]]}}', 'Somebody', 'Wilfredor', {} ), true,
	'named anywhere in the field, not only at the front of it' );
} );

later( 'the pages an author field points at are followed once per run', function () {
	// User:Info/me redirects into the user's own space, and that is what makes
	// the second picture his. Both are asked about in one request.
	var w = wiki( { 'File:A.jpg': '{{Information|author=Art by [[User:Else]]. Picture by {{User:Old/info}}}}',
			'File:B.jpg': '{{Information|author=[[User:Third]]}}', 'User:Me/info': 'x' }, { 'User:Old/info': 'User:Me/info' } ),
		asked = [],
		get = w.api.get;
	w.api.get = function ( q ) {
		if ( q.prop === 'info' ) {
			asked.push( q.titles );
		}
		return get( q );
	};
	return lib.filePromotions( w.api, { user: 'Me', pauseMs: 0,
		kinds: [ { kind: 'qi', category: 'Q', files: [ 'File:A.jpg', 'File:B.jpg' ] } ] } ).then( function ( r ) {
		assert.deepStrictEqual( asked, [ 'User:Else|User:Old/info|User:Third' ] );
		assert.deepStrictEqual( r.plans.qi.written, [ 'File:A.jpg' ] );
		assert.deepStrictEqual( r.plans.qi.notYours, [ 'File:B.jpg' ] );
	} );
} );

t( 'the short user templates are read as names', function () {
	assert.strictEqual( lib.authorField( '|Author={{U|2012rc}}' ).username, '2012rc' );
	assert.strictEqual( lib.authorField( '|Author={{user|Someone}}' ).username, 'Someone' );
	assert.strictEqual( lib.authorField( '|Author={{Creator:Wilfredo Rafael}}' ).username,
		null, 'a creator template is not a user' );
	assert.strictEqual( lib.authorField( '|Author={{User:The Photographer/info}}' ).username,
		null, 'nor is a transcluded user subpage' );
} );

t( 'a user name compares the way MediaWiki compares it', function () {
	assert.ok( lib.sameUser( 'wilfredor', 'Wilfredor' ), 'the first letter is free' );
	assert.ok( lib.sameUser( 'Aleks_G', 'Aleks G' ) );
	assert.ok( !lib.sameUser( 'Wilfredo', 'Wilfredor' ) );
	assert.ok( !lib.sameUser( '', 'Wilfredor' ) );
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

t( 'the guess is a list, because Commons spells these two ways', function () {
	assert.deepStrictEqual( lib.categoryCandidates( 'qi', 'Ermell' ),
		[ 'Quality images by Ermell', 'Quality images by User:Ermell' ] );
	assert.deepStrictEqual( lib.categoryCandidates( 'fp', 'Ermell' ),
		[ 'Featured pictures by User:Ermell', 'Featured pictures by Ermell' ] );
	// Real pairs measured on 2026-09-27: Ermell keeps
	// Category:Quality images by Ermell, Tournasol7 keeps
	// Category:Quality images by User:Tournasol7. Neither spelling is the
	// convention on its own, so the first name is a guess and not an answer.
	assert.strictEqual( lib.guessCategory( 'qi', 'Ermell' ),
		lib.categoryCandidates( 'qi', 'Ermell' )[ 0 ] );
} );

t( 'the name offered is the one the wiki turns out to have', function () {
	var pair = lib.categoryCandidates( 'qi', 'Tournasol7' );
	assert.deepStrictEqual(
		lib.pickExisting( pair, { 'Quality images by User:Tournasol7': true } ),
		{ name: 'Quality images by User:Tournasol7', known: true } );
	// The likeliest name wins when both are there.
	assert.deepStrictEqual(
		lib.pickExisting( pair, { 'Quality images by Tournasol7': true,
			'Quality images by User:Tournasol7': true } ),
		{ name: 'Quality images by Tournasol7', known: true } );
	// Four of the twelve accounts sampled keep neither. Saying known:false is
	// what makes the panel admit that filing would create the category.
	assert.deepStrictEqual( lib.pickExisting( pair, {} ),
		{ name: 'Quality images by Tournasol7', known: false } );
	assert.deepStrictEqual( lib.pickExisting( [], {} ), { name: '', known: false } );
} );

t( 'a category named after the name the uploads credit is offered too', function () {
	// Asked on 2026-11-14 by Plozessor, who signs the pictures
	// [[User:Plozessor|Stephan van Helden]] and keeps 5,045 Quality Images in
	// Category:Quality images by Stephan van Helden: the first run offered two
	// spellings of Plozessor that account does not use.
	var file = '{{Information\n|description={{en|1=A chapel}}\n|date=2026-05-01\n' +
		'|source={{own}}\n|author=[[User:Plozessor|Stephan van Helden]]\n}}';
	assert.deepStrictEqual( lib.creditedNames( file, 'Plozessor' ), [ 'Stephan van Helden' ] );
	var names = lib.creditedNames( file, 'Plozessor' );
	assert.deepStrictEqual( lib.categoryCandidates( 'qi', 'Plozessor', names ), [
		'Quality images by Plozessor', 'Quality images by User:Plozessor',
		'Quality images by Stephan van Helden' ] );
	assert.deepStrictEqual( lib.categoryCandidates( 'fp', 'Plozessor', names ), [
		'Featured pictures by User:Plozessor', 'Featured pictures by Plozessor',
		'Featured pictures by Stephan van Helden' ] );
	// The counts Commons gave that day: neither spelling of Plozessor exists.
	assert.deepStrictEqual( lib.pickExisting(
		lib.categoryCandidates( 'qi', 'Plozessor', names ),
		{ 'Quality images by Stephan van Helden': 5045 } ),
	{ name: 'Quality images by Stephan van Helden', known: true } );
	assert.deepStrictEqual( lib.pickExisting(
		lib.categoryCandidates( 'fp', 'Plozessor', names ),
		{ 'Featured pictures by Stephan van Helden': 18 } ),
	{ name: 'Featured pictures by Stephan van Helden', known: true } );

	// The other shapes a credit takes. A Creator template is how this
	// script's author is credited, and a name can be plain text.
	assert.deepStrictEqual( lib.creditedNames(
		'{{Information|author={{Creator:Wilfredo Rafael Rodriguez Hernandez}}}}', 'Wilfredor' ),
	[ 'Wilfredo Rafael Rodriguez Hernandez' ] );
	assert.deepStrictEqual( lib.creditedNames( '{{Information|author=Jane Doe}}', 'Jdoe' ),
		[ 'Jane Doe' ] );
	// A subpage of the account's own is still the account, and markup in the
	// label is not part of the name.
	assert.deepStrictEqual( lib.creditedNames(
		"{{Information|author=[[User:Plozessor/info|'''Stephan van Helden''']]}}", 'Plozessor' ),
	[ 'Stephan van Helden' ] );
	// Not a credit of this account: the user name itself, which is a
	// candidate already; somebody else's link; nothing but an own-work claim.
	assert.deepStrictEqual( lib.creditedNames(
		'{{Information|author=[[User:Plozessor|Plozessor]]}}', 'Plozessor' ), [] );
	assert.deepStrictEqual( lib.creditedNames(
		'{{Information|author=[[User:Laura Fiorucci|Laura Fiorucci]]}}', 'Wilfredor' ), [] );
	assert.deepStrictEqual( lib.creditedNames( '{{Information|author={{own}}}}', 'X' ), [] );
	assert.deepStrictEqual( lib.creditedNames( 'no information template', 'X' ), [] );
	// A name already among the candidates is not offered twice.
	assert.deepStrictEqual( lib.categoryCandidates( 'qi', 'Ermell', [ 'User:Ermell' ] ),
		[ 'Quality images by Ermell', 'Quality images by User:Ermell' ] );
} );

t( 'of the categories that exist, the one holding the pictures is offered', function () {
	var pair = [ 'Quality images by Tournasol7', 'Quality images by User:Tournasol7' ];
	// With counts, the most files wins, whatever the order of the names.
	assert.deepStrictEqual( lib.pickExisting( pair, {
		'Quality images by Tournasol7': 3, 'Quality images by User:Tournasol7': 812 } ),
	{ name: 'Quality images by User:Tournasol7', known: true } );
	// The same count: the likeliest name, as without counts.
	assert.deepStrictEqual( lib.pickExisting( pair, {
		'Quality images by Tournasol7': 5, 'Quality images by User:Tournasol7': 5 } ),
	{ name: 'Quality images by Tournasol7', known: true } );
	// An empty category still exists, and is still better than one that does
	// not, which filing would create.
	assert.deepStrictEqual( lib.pickExisting( pair, { 'Quality images by User:Tournasol7': 0 } ),
		{ name: 'Quality images by User:Tournasol7', known: true } );
	assert.deepStrictEqual( lib.pickExisting( pair, { 'Quality images by Tournasol7': false } ),
		{ name: 'Quality images by Tournasol7', known: false } );

	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var suggest = source.slice( source.indexOf( 'function suggestCategories( api )' ),
		source.indexOf( 'function askCategories(' ) );
	// The names come from the account's own latest uploads, and what is asked
	// of each candidate is how many files it holds.
	assert.ok( /generator: 'allimages', gaiuser: user/.test( suggest ) &&
		/gaisort: 'timestamp'/.test( suggest ),
	'the uploads read are this account\'s, newest first' );
	assert.ok( /prop: 'categoryinfo'/.test( suggest ) );
	assert.ok( /categoryCandidates\( kind, user, names \)/.test( suggest ) );
	// Not read, the user name alone: a failure here costs a suggestion, never
	// the run.
	assert.ok( /resolve\( \[\] \)/.test( suggest ) && /resolve\( null \)/.test( suggest ) );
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

t( 'notices are counted as notices', function () {
	var cut = lib.stripNotices( TALK, { 'File:A.jpg': true, 'File:B.jpg': true },
		[ 'QICpromoted' ] );
	assert.strictEqual( cut.notices, 2 );
	assert.strictEqual( lib.stripNotices( TALK, {}, [ 'QICpromoted' ] ).notices, 0 );
} );

t( 'a set notice goes with its gallery once every picture of it is filed', function () {
	var talk = 'Some preamble.\n\n' + SET_SECTION,
		filed = {};
	filed[ GRAY ] = true;
	filed[ BLACK ] = true;
	var cut = lib.stripNotices( talk, filed, lib.FP_TEMPLATES );
	assert.strictEqual( cut.notices, 1, 'a set of two pictures is one notice' );
	assert.deepStrictEqual( cut.files.slice().sort(), [ BLACK, GRAY ] );
	assert.deepStrictEqual( cut.sections, [ 'Set Promoted to FP' ],
		'and with gallery and notice gone, the closer\'s signature does not keep it' );
	assert.ok( cut.text.indexOf( '<gallery' ) === -1 && cut.text.indexOf( 'Sciurus' ) === -1 );
	assert.ok( /^Some preamble\./.test( cut.text ) );
} );

t( 'half a set filed is no set filed', function () {
	var talk = 'Some preamble.\n\n' + SET_SECTION,
		filed = {};
	filed[ GRAY ] = true;
	var cut = lib.stripNotices( talk, filed, lib.FP_TEMPLATES );
	assert.strictEqual( cut.notices, 0 );
	assert.deepStrictEqual( cut.files, [] );
	assert.strictEqual( cut.text.replace( /\s+$/, '' ), talk.replace( /\s+$/, '' ),
		'the black one is not filed, so the notice and its gallery stay' );
} );

t( 'a gallery with a line that is not a file is not taken off', function () {
	var text = '== Set Promoted to FP ==\n<gallery>\nFile:A.jpg\nB.jpg\n</gallery>\n' +
		'{{FPpromotionSet2|S|subpage=Set/S}} /[[User:Closer|Closer]] 12:00, 1 May 2026 (UTC)\n';
	assert.deepStrictEqual( lib.filesInNotices( text, lib.FP_TEMPLATES ), [ 'File:A.jpg' ],
		'the file it can read is filed' );
	var cut = lib.stripNotices( text, { 'File:A.jpg': true }, lib.FP_TEMPLATES );
	assert.strictEqual( cut.notices, 0,
		'but a gallery it could not read in full is not known to be all filed' );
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
	var tidy = SOURCE.slice( SOURCE.indexOf( 'function tidyTalk' ) );
	assert.ok( /action: 'query'[\s\S]{0,200}rvprop: 'content\|timestamp'/.test( tidy ),
		'a run over a hundred files takes minutes and QICbot posts at night' );
	assert.ok( /basetimestamp: rev && rev\.timestamp/.test( tidy ) );
	assert.ok( /!out\.notices \|\| text === wt/.test( tidy ),
		'and an edit that changes nothing is not made' );
	assert.ok( /The files were filed\. This page was not tidied/.test( SOURCE ),
		'a tidy that fails says the filing stands' );
} );


t( 'it runs on your own talk page and nowhere else', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	assert.ok( /wgNamespaceNumber' \) !== 3/.test( source ) &&
		/wgTitle' \) !== user/.test( source ),
	'somebody else\'s talk page is not a place to file your pictures from' );
} );


t( 'a badge is in colour for a notice on the talk page, greyed out for one only in the archives', function () {
	// Asked 28 September 2026: nothing should be on the talk page when there
	// are no Quality Image or Featured Picture entries to file. Asked again on
	// 14 November 2026, because a Quality Image notice in an archive was
	// enough to draw the Quality Images button on a talk page that had none.
	// And the same day: a kind only in the archives went to the Tools menu,
	// and that was out of sight, so its badge is there, greyed out.
	var talk = 'User talk:Wilfredor',
		archive = 'User talk:Wilfredor/Archive 17';
	// The case that was reported first: a set notice on the page, Quality
	// Image notices only in the archives.
	assert.deepStrictEqual( lib.placement( { qi: [ archive ], fp: [ talk, archive ] }, talk ),
		{ badges: [ 'fp' ], quiet: [ 'qi' ] },
		'the star in colour, the seal greyed out' );
	assert.deepStrictEqual( lib.placement( { qi: [ talk ], fp: [] }, talk ),
		{ badges: [ 'qi' ], quiet: [] }, 'one kind of notice means one badge' );
	assert.deepStrictEqual( lib.placement( { qi: [ talk ], fp: [ talk ] }, talk ),
		{ badges: [ 'qi', 'fp' ], quiet: [] } );
	// The page as it was after the tidy of 14 November: no notice left on it,
	// both kinds in the archives. The bot that archives the page can take a
	// notice away before its picture is filed, so both stay in sight.
	assert.deepStrictEqual( lib.placement( { qi: [ archive ], fp: [ archive ] }, talk ),
		{ badges: [], quiet: [ 'qi', 'fp' ] },
		'a kind only in the archives keeps its badge, greyed out' );
	assert.deepStrictEqual( lib.placement( { qi: [], fp: [] }, talk ),
		{ badges: [], quiet: [] }, 'no notice anywhere, no badge' );
	// A failed request must not hide the tool: drawing both is where this
	// stood before, and an empty run says so in words.
	assert.deepStrictEqual( lib.placement( null, talk ),
		{ badges: [ 'qi', 'fp', 'vi' ], quiet: [] }, 'not known means all' );
	assert.deepStrictEqual( lib.placement( { qi: [ archive ], fp: [], vi: [ talk ] }, talk ),
		{ badges: [ 'vi' ], quiet: [ 'qi' ] }, 'four Valued Image notices and nothing to press, 23 December 2026' );

	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var entry = source.slice( source.indexOf( 'mw.loader.using(' ),
		source.indexOf( 'function start( api, found )' ) );
	assert.ok( /noticePages\( api \)\.then\(/.test( entry ),
		'the trail is read before anything is drawn' );
	assert.ok( /found\.qi\.length \|\| found\.fp\.length \|\| found\.vi\.length/.test( entry ),
		'and nothing is drawn when there is neither' );
	assert.ok( /start\( api, null \)/.test( entry ),
		'a request that failed falls back to drawing both' );
	var drawn = source.slice( source.indexOf( 'function start( api, found )' ) );
	assert.ok( /placement\( found, 'User talk:' \+ user \)/.test( drawn ),
		'what is drawn is what placement() says, measured against this talk page' );
	// And the press does not ask again for what was already answered.
	assert.ok( /Promise\.resolve\( found \|\| noticePages\( api \) \)/.test( source ),
		'the run reads the pages it was given' );
} );

t( 'one badge among the page indicators does it all on one press, with the gear beside it', function () {
	var start = SOURCE.slice( SOURCE.indexOf( 'function start( api, found )' ),
		SOURCE.indexOf( 'function settingsKey(' ) );
	assert.ok( /\$\( '\.mw-indicators' \)\.first\(\)/.test( start ) );
	assert.ok( /'mw-indicators' \)\s*\.insertBefore\( '#mw-content-text' \)/.test( start ),
		'a skin without indicators still gets the badge' );
	assert.strictEqual( ( start.match( /\.attr\( 'id', 'mw-indicator-cpf' \)/g ) || [] ).length, 1,
		'one indicator, for every kind' );
	assert.ok( /toggleClass\( 'cpf-mini', n > 0 \)/.test( start ), 'the others sit on the first' );
	assert.ok( /toggleClass\( 'cpf-off', placed\.quiet\.indexOf\( kind \) !== -1 \)/.test( start ) );
	assert.ok( !/addPortletLink/.test( SOURCE ), 'nothing goes in the Tools menu' );
	assert.ok( /role: 'button'/.test( start ) && /title: says, 'aria-label': says/.test( start ),
		'a badge without text still says what it does' );
	// 23 December 2026: no confirmation, of anything. The press runs, and no
	// button stands between the plan and the writing.
	assert.ok( /withCategories\( kinds, api, panel, function \( answer \) \{\s*run\( kinds, api, panel, found, \{\}, answer \);/.test( start ) );
	assert.ok( !/confirm\(|beforeunload|showPlan/.test( SOURCE ), 'nothing asks whether you are sure' );
	// So the gear cannot be inside what the press opens: a category has to be
	// changeable before anything is written to the old one.
	assert.ok( /append\( \$link, gear\.\$element \)/.test( start ) );
	assert.ok( !/run\(/.test( start.slice( start.indexOf( 'gear.on(' ), start.indexOf( 'if ( !$indicators' ) ) ),
		'and saving from the gear files nothing' );
	assert.ok( ( start.match( /if \( running \|\| looking \)/g ) || [] ).length === 2, 'one run at a time, the lookup before it included' );
} );

t( 'a kind with no answer yet is taken from the wiki or asked, never made up', function () {
	var ask = SOURCE.slice( SOURCE.indexOf( 'function withCategories(' ), SOURCE.indexOf( 'function askCategories(' ) );
	assert.ok( /suggested\[ kind \]\.known/.test( ask ), 'only a category that is there goes unasked' );
	assert.ok( /saved\[ kind \] \|\| \( saved\.asked \? '' : guessCategory\( kind, user \) \)/.test( SOURCE ) );
	var run = SOURCE.slice( SOURCE.indexOf( 'function run( kinds' ), SOURCE.indexOf( 'function noticeNames(' ) );
	assert.ok( !/readStored|categories\(\)/.test( run ), 'the run is handed the answer: storage may have refused it' );
} );

t( 'which pages hold notices is asked, never read off their names', function () {
	// /Archive matched 0 of Poco a poco's 171 archive pages, which are named
	// by month, and none of Milseburg's 3, which say Archiv. A pattern over
	// titles is a pattern over one person's habit.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var code = source.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	// Prose may say "archives"; a pattern over titles may not, so the strings
	// come out before looking.
	var logic = code.replace( /'(?:[^'\\]|\\.)*'/g, "''" );
	assert.ok( !/Archiv/i.test( logic ),
		'no archive naming habit belongs in the code' );
	assert.ok( /tltemplates/.test( code ),
		'the wiki is asked which subpages transclude the notice' );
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
	var have = { settings: 'icons-interactions' };
	icons.forEach( function ( name ) {
		assert.ok( have[ name ], 'unknown icon, say which pack has it: ' + name );
		assert.ok( packs.indexOf( have[ name ] ) !== -1,
			name + ' needs ' + have[ name ] );
	} );
	// A pack loaded for an icon nobody draws is weight on every talk page.
	( packs.match( /icons-[\w-]+/g ) || [] ).forEach( function ( pack ) {
		var used = false;
		icons.forEach( function ( name ) {
			used = used || have[ name ] === pack;
		} );
		assert.ok( used, 'nothing draws an icon from ' + pack );
	} );
} );

t( 'the badges are the ones Commons itself draws', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	// Read off the templates on 2026-09-27, not chosen by eye:
	// {{QualityImage}} draws File:Quality images logo.svg and {{FPpromotion}}
	// draws File:Cscr-featured.svg. A generic OOUI star says nothing to a
	// Commons editor, who knows the bronze one.
	assert.ok( /BADGES = \{ qi: 'Quality images logo\.svg', fp: 'Cscr-featured\.svg',\s*vi: 'Valued image seal\.svg' \}/.test( source ) );
	assert.ok( /badgeUrl\( BADGES\[ kind \] \)/.test( source ) );
	// Special:FilePath is what renders an SVG at a width without a request of
	// its own, and the width has to survive a wiki whose article path already
	// carries a query string.
	assert.ok( /Special:FilePath\/' \+ file/.test( source ) );
	assert.ok( /indexOf\( '\?' \) === -1 \? '\?' : '&'/.test( source ),
		'the width is appended with the separator the URL needs' );
	// Neither badge is square: 164x142 and 466x443. A width beside the height
	// squashes one of them.
	assert.ok( /\.cpf-indicator img\{height:20px;width:auto/.test( source ) &&
		!/\.cpf-indicator img\{[^}]*width:\s*\d/.test( source ),
	'the badge is sized by height, with the width left to the picture' );
} );

t( 'every name the script uses is a name the script declares', function () {
	// "ReferenceError: TEXT_BATCH is not defined", reported from a real run.
	// A multi-part patch had aborted half way: the function that reads the
	// constant went in, the line that declares it did not. Under strict mode
	// that is a crash, and node --check cannot see it because the file parses
	// perfectly. Nothing in these tests executes the interface either, so this
	// is the check that stands in for running it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var code = source
		.replace( /\/\*[\s\S]*?\*\//g, ' ' )
		.replace( /\/\/[^\n]*/g, ' ' )
		// Strings and regular expressions hold prose and patterns, not names.
		.replace( /'(?:\\.|[^'\\])*'/g, "''" )
		.replace( /"(?:\\.|[^"\\])*"/g, '""' )
		.replace( /\/(?![*/])(?:\\.|\[(?:\\.|[^\]])*\]|[^/\n\\])+\/[gimsuy]*/g, ' RE ' );
	var known = { JSON: 1, Math: 1, Date: 1, Object: 1, Array: 1, String: 1,
		Number: 1, Promise: 1, RegExp: 1, OO: 1, RE: 1 };
	var used = code.match( /(?:^|[^\w.$'"])([A-Z][A-Z0-9_]{2,})(?![\w'"])/g ) || [];
	var declared = {};
	( code.match( /([A-Z][A-Z0-9_]{2,})\s*=/g ) || [] ).forEach( function ( m ) {
		declared[ m.replace( /\s*=$/, '' ).trim() ] = true;
	} );
	var missing = [];
	used.forEach( function ( raw ) {
		var name = raw.replace( /^[^A-Z]+/, '' );
		if ( !declared[ name ] && !known[ name ] && missing.indexOf( name ) === -1 ) {
			missing.push( name );
		}
	} );
	assert.deepStrictEqual( missing, [],
		'these are read and never declared, which is a ReferenceError the ' +
		'moment that line runs' );

	// The same for functions, which is the other half of a patch that stops
	// half way: a call that went in without the thing it calls.
	var defined = {};
	( code.match( /function\s+([a-zA-Z_$][\w$]*)/g ) || [] ).forEach( function ( m ) {
		defined[ m.replace( /^function\s+/, '' ) ] = true;
	} );
	// A parameter can hold a function too: `then` is one of these, and so is
	// every callback this file hands to itself.
	( code.match( /function\s*[\w$]*\s*\(([^)]*)\)/g ) || [] ).forEach( function ( m ) {
		m.replace( /^[^(]*\(|\)$/g, '' ).split( ',' ).forEach( function ( arg ) {
			var name = arg.trim();
			if ( name ) {
				defined[ name ] = true;
			}
		} );
	} );
	// And a variable that holds one.
	( code.match( /(?:var|,)\s*([a-z][\w$]*)\s*=/g ) || [] ).forEach( function ( m ) {
		defined[ m.replace( /^[^a-z]*/, '' ).replace( /\s*=$/, '' ).trim() ] = true;
	} );
	// Only the names this file owns: anything reached through a dot belongs to
	// somebody else.
	var calls = code.match( /(?:^|[^\w.$])([a-z][\w$]*)\s*\(/g ) || [];
	var external = { if: 1, for: 1, while: 1, switch: 1, catch: 1, return: 1,
		function: 1, typeof: 1, new: 1, else: 1, do: 1, parseInt: 1, isNaN: 1,
		decodeURIComponent: 1, encodeURIComponent: 1, setTimeout: 1,
		clearTimeout: 1, require: 1 };
	var undefinedCalls = [];
	calls.forEach( function ( raw ) {
		var name = raw.replace( /^[^a-z]+/, '' ).replace( /\s*\($/, '' );
		if ( !defined[ name ] && !external[ name ] &&
			undefinedCalls.indexOf( name ) === -1 ) {
			undefinedCalls.push( name );
		}
	} );
	assert.deepStrictEqual( undefinedCalls, [],
		'called and never defined in this file' );
} );

t( 'a category is sorted in its parent under who it is by', function () {
	// Read off both parents on 2026-11-20.
	assert.strictEqual( lib.statsSortKey( 'Quality images by Wilfredor' ), 'Wilfredor' );
	assert.strictEqual( lib.statsSortKey( 'Featured pictures by User:Aconcagua' ),
		'Aconcagua', 'the namespace of the account is not part of the name' );
	assert.strictEqual( lib.statsSortKey( 'Category:Quality_images_by_Mike1979_Russia' ),
		'Mike1979 Russia', 'with the namespace and the underscores in the question' );
	assert.strictEqual( lib.statsSortKey( 'Featured pictures by country by User:Wilfredor' ),
		'Wilfredor', 'the last by, because a subject can come before the person' );
	assert.strictEqual( lib.statsSortKey( 'Quality images by Abby Lee' ), 'Abby Lee',
		'a name with the letters of by inside it is not cut there' );
	assert.strictEqual( lib.statsSortKey( 'Tournasol7\'s quality images' ),
		'Tournasol7\'s quality images', 'a name with no by in it is its own key' );
} );

t( 'the parent goes on the category page once, with the sort key', function () {
	// Category:Featured pictures by User:Wilfredor as it stood on 2026-11-20,
	// out of its parent since 1 November 2024.
	var page = '__HIDDENCAT__ \n[[Category:Photographs voted by Wilfredor]]';
	var next = lib.withCategory( page, lib.STATS_PARENTS.fp,
		lib.statsSortKey( 'Featured pictures by User:Wilfredor' ) );
	assert.strictEqual( next, '__HIDDENCAT__ \n[[Category:Photographs voted by Wilfredor]]\n' +
		'[[Category:Featured pictures by creator|Wilfredor]]' );
	assert.strictEqual( lib.withCategory( next, lib.STATS_PARENTS.fp, 'Somebody' ), null,
		'there already, under whatever sort key' );
	assert.strictEqual( lib.withCategory( 'Text', 'Quality images by Wilfredor', '' ),
		'Text\n[[Category:Quality images by Wilfredor]]', 'no key, no pipe' );
} );

t( 'a category with no page gets one that is hidden and counted', function () {
	assert.strictEqual( lib.newCategoryPage( 'qi', 'Quality images by Mike1979 Russia' ),
		'{{User category}}\n[[Category:Quality images by user|Mike1979 Russia]]' );
	assert.strictEqual( lib.newCategoryPage( 'fp', 'Featured pictures by User:Wilfredor' ),
		'{{User category}}\n[[Category:Featured pictures by creator|Wilfredor]]' );
} );

t( 'where a category stands is read off one answer', function () {
	assert.deepStrictEqual( lib.STATS_PARENTS,
		{ qi: 'Quality images by user', fp: 'Featured pictures by creator', vi: 'Valued images by user' },
		'the three parents Pi bot reads, and nothing near them' );
	assert.ok( /^Commons:/.test( lib.STATS_PAGES.qi ) && /^Commons:/.test( lib.STATS_PAGES.fp ) );
	assert.strictEqual( lib.statsStanding( { title: 'Category:Quality images by Wilfredor',
		categories: [ { ns: 14, title: 'Category:Quality images by user' } ] } ), 'counted' );
	assert.strictEqual( lib.statsStanding( { title: 'Category:Featured pictures by User:Wilfredor' } ),
		'outside', 'the API leaves categories out when it has none to give' );
	assert.strictEqual( lib.statsStanding( { title: 'Category:Quality images by Nobody',
		missing: true } ), 'missing' );
	assert.strictEqual( lib.statsStanding( { title: 'Category:A|B', invalid: true } ), null );
	assert.strictEqual( lib.statsStanding( undefined ), null, 'no answer, nothing said' );
} );

t( 'the statistics are offered, never fixed behind your back', function () {
	// Mike Peel, 20 November 2026: only a direct subcategory of those two
	// parents is a row of the tables Pi bot keeps, and this author's own
	// Featured Pictures category was not one. A run says so when that is the
	// case, and writes only when asked to.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-promotion-filer.js' ), 'utf8' );
	var at = source.indexOf( 'function offerStatistics' ),
		offer = source.slice( at, source.indexOf( 'function tidyTalk' ) );
	assert.ok( at !== -1 && offer.length > 0, 'it is there, before the filing' );
	assert.ok( /offerStatistics\( kind, chosen\[ kind \], api, \$line \);/.test( source ),
		'every run asks' );
	assert.ok( /clcategories: 'Category:' \+ parent/.test( offer ),
		'about that parent alone, so a template that puts it there counts' );
	var click = offer.indexOf( 'add.on( \'click\'' );
	assert.ok( click !== -1 && offer.indexOf( 'postWithEditToken' ) > click,
		'the only edits are under the button' );
	assert.ok( /createonly: 1/.test( offer ), 'a page is created, never written over' );
	assert.ok( /basetimestamp/.test( offer ) && /nocreate: 1/.test( offer ),
		'a page that exists is edited from the text read at the press' );
	assert.strictEqual( ( offer.match( /assert: 'user'/g ) || [] ).length, 2,
		'and neither edit is made logged out' );
	assert.ok( /withCategory\( wt, parent, statsSortKey\( category \) \)/.test( offer ),
		'one line, the parent, under who the pictures are by' );
} );

t( 'the tidy is a box of its own, and the answer is kept', function () {
	// Plozessor, 20 November 2026: the description said the script can clean
	// the talk page, and it simply did, with no way not to.
	assert.ok( /new OO\.ui\.CheckboxInputWidget\( \{\s*selected: readStored\( tidyKey\(\) \) !== false/.test( SOURCE ),
		'ticked unless this account said otherwise' );
	assert.ok( /writeStored\( tidyKey\(\), next\.tidy \)/.test( SOURCE ), 'and what it said is kept' );
	assert.ok( /if \( !chosen\.tidy \|\| stopping \) \{\s*return report\( done, null \);/.test( SOURCE ),
		'unticked, the talk page is not touched' );
	assert.ok( /function tidyKey\(\) \{\s*return 'cpf-tidy:' \+ user;/.test( SOURCE ),
		'kept by account, like the categories' );
} );

/* ------------------------------------------------- the award templates */

// As the bots left File:Antiquarium, Münchner Residenz.jpg on 24 December
// 2026: one template each, in three corners of the page.
var THREE = '=={{int:filedesc}}==\n{{Information\n|author={{Creator:Wilfredo Rafael Rodriguez Hernandez}}\n}}\n' +
	'{{Location dec|48.1|11.5}}\n{{Assessments|featured=1}}\n\n=={{int:license-header}}==\n{{self|cc-zero}}\n\n' +
	'[[Category:Featured photographs in the public domain]]\n{{QualityImage}}\n' +
	'[[Category:Quality images of Munich]]\n' +
	'{{VI|[[:Category:Antiquarium (Münchner Residenz)|Antiquarium]] (part of the Residenz in Munich)|' +
	'00:19, 24 December 2026 (UTC)|\nsubpage=Antiquarium, Münchner Residenz.jpg}}';

t( 'three awards in three templates become one, and nothing they said is lost', function () {
	var got = lib.markAwards( THREE, {} );
	assert.deepStrictEqual( got.kinds, [ 'fp', 'qi', 'vi' ] );
	assert.strictEqual( got.text, '=={{int:filedesc}}==\n{{Information\n|author={{Creator:Wilfredo Rafael Rodriguez Hernandez}}\n}}\n' +
		'{{Location dec|48.1|11.5}}\n{{Assessments|featured=1|quality=1|valued=1|' +
		'val-nom=Antiquarium, Münchner Residenz.jpg|' +
		'val-cat=[[:Category:Antiquarium (Münchner Residenz)|Antiquarium]] (part of the Residenz in Munich)}}\n\n' +
		'=={{int:license-header}}==\n{{self|cc-zero}}\n\n' +
		'[[Category:Featured photographs in the public domain]]\n[[Category:Quality images of Munich]]\n' +
		// {{VI}} files by date and {{Assessments}} does not.
		'[[Category:Valued images promoted 2026-12|1798071540]]\n' +
		'[[Category:Valued images sorted by promotion date|1798071540]]' );
	assert.deepStrictEqual( lib.markAwards( got.text, {} ), { text: got.text, kinds: [] }, 'and once' );
} );

t( 'two awards are combined too, under the licence heading\'s own place', function () {
	var got = lib.markAwards( 'Desc\n\n=={{int:license-header}}==\n{{self|cc-zero}}\n{{QualityImage}}\n{{VI|Goats|}}\n[[Category:Goats]]', {} );
	assert.deepStrictEqual( got.kinds, [ 'qi', 'vi' ] );
	assert.strictEqual( got.text, 'Desc\n\n{{Assessments|quality=1|valued=1|val-cat=Goats}}\n\n' +
		'=={{int:license-header}}==\n{{self|cc-zero}}\n[[Category:Goats]]' );
	got = lib.markAwards( '{{Information}}\n{{QualityImage}}\n[[Category:Goats]]', { fp: { nom: 'Goat.jpg/2' } } );
	assert.strictEqual( got.text, '{{Information}}\n{{Assessments|featured=1|com-nom=Goat.jpg/2|quality=1}}\n[[Category:Goats]]' );
} );

t( 'one award keeps the template its bot writes', function () {
	[ '{{QualityImage}}', '{{VI|Goats|00:19, 24 December 2026 (UTC)}}', '{{Assessments|featured=1}}' ].forEach( function ( one ) {
		assert.deepStrictEqual( lib.markAwards( 'x\n' + one, {} ).kinds, [], one );
	} );
	assert.strictEqual( lib.markAwards( 'x\n', { qi: {} } ).text, 'x\n{{QualityImage}}' );
	assert.strictEqual( lib.markAwards( 'x', { vi: { scope: '{{w|Goat}}', nom: 'A.jpg', date: '00:19, 24 December 2026 (UTC)' } } ).text,
		'x\n{{VI|{{w|Goat}}|00:19, 24 December 2026 (UTC)|subpage=A.jpg}}' );
	assert.strictEqual( lib.markAwards( 'x', { fp: { nom: 'A.jpg' } } ).text, 'x\n{{Assessments|featured=1|com-nom=A.jpg}}' );
} );

t( 'what one template cannot hold whole is left as it is', function () {
	function vi( text ) {
		return lib.markAwards( '{{QualityImage}}\n' + text, {} ).kinds;
	}
	assert.deepStrictEqual( vi( '{{VI|Goats|}}\n{{VI|Horns|}}' ), [], 'two scopes, room for one' );
	assert.deepStrictEqual( vi( '{{VI|Goats|some day}}' ), [], 'a date nobody can read would be lost' );
	assert.deepStrictEqual( vi( '{{VI|Goats||topic=x}}' ), [], 'a parameter with no place to go' );
	assert.deepStrictEqual( vi( '{{VI|Goats|}}\n{{VI-former|a|b|c}}' ), [] );
	// FPCBot ends {{Assessments}} at the first }} it meets.
	assert.deepStrictEqual( vi( '{{VI|{{w|Goat}}|}}' ), [] );
	assert.strictEqual( lib.plainScope( '{{c|Karloo Pool|the pool}}, east' ), '[[:Category:Karloo Pool|the pool]], east' );
	assert.deepStrictEqual( lib.markAwards( '{{QualityImage|by=X}}\n{{Assessments|featured=1}}', {} ).kinds, [] );
	assert.deepStrictEqual( lib.markAwards( '{{Assessments|featured=1}}{{Assessments|enwiki=1}}{{QualityImage}}', {} ).kinds, [] );
	assert.deepStrictEqual( lib.markAwards( '<!-- {{QualityImage}} -->\n{{Assessments|featured=1}}', {} ).kinds, [],
		'a template in a comment is not one' );
} );

t( 'a former Featured Picture is not given its star back', function () {
	var got = lib.markAwards( '{{Assessments|featured=2|com-nom=A.jpg}}\n{{QualityImage}}', {} );
	assert.strictEqual( got.text, '{{Assessments|featured=2|com-nom=A.jpg|quality=1}}\n' );
	assert.ok( !/featured=1/.test( lib.markAwards( '{{DelistedPicture}}', { fp: { nom: 'A.jpg' } } ).text ) );
} );

t( 'an award taken away is not written back from an old notice', function () {
	var facts = { fp: { nom: 'A.jpg' }, vi: { scope: 'S', nom: 'A.jpg', date: '00:00, 1 May 2020 (UTC)' } },
		text = '{{Assessments|featured=2|quality=1}}\n{{VI-former|S}}\n';
	assert.deepStrictEqual( lib.markAwards( text, facts ), { text: text, kinds: [] } );
} );

t( 'a description in Vietnamese is not a Valued Image', function () {
	var text = '{{Information|description={{en|1=A goat}}{{vi|1=Con dê trên núi}}}}\n{{QualityImage}}\n';
	assert.deepStrictEqual( lib.markAwards( text, { qi: {} } ), { text: text, kinds: [] } );
	assert.deepStrictEqual( lib.markAwards( '{{Vi|Con dê}}\n{{Assessments|featured=1}}\n', {} ).kinds, [] );
	assert.deepStrictEqual( lib.markAwards( '{{valued_image|Goats}}\n{{qualityImage}}\n', {} ).kinds, [ 'qi', 'vi' ],
		'the first letter is either' );
} );

t( 'a second scope does not write over the first', function () {
	var one = '{{Assessments|quality=1|valued=1|val-cat=Capra hircus, male|val-nom=Goat.jpg}}\n',
		two = '{{VI|Horns of Capra hircus|00:00, 1 May 2026 (UTC)|subpage=Goat horns.jpg}}\n';
	assert.deepStrictEqual( lib.markAwards( one + two, {} ), { text: one + two, kinds: [] } );
	assert.deepStrictEqual( lib.markAwards( '{{Assessments|valued=1|val-nom=Goats}}\n{{VI|S||subpage=Horns}}\n', {} ).kinds, [] );
	assert.deepStrictEqual( lib.markAwards( '{{Assessments|valued=1|val-nom=Goat.jpg}}\n{{VI|Goats||subpage=Goat.jpg}}\n', {} ).text,
		'{{Assessments|valued=1|val-nom=Goat.jpg|val-cat=Goats}}\n', 'the same one said twice is said once' );
} );

t( 'the one template is not written inside a comment', function () {
	var got = lib.markAwards( 'x\n<!--\n=={{int:license-header}}==\n[[Category:Old]]\n-->\n{{QualityImage}}\n{{VI|S|}}\n', {} );
	assert.strictEqual( got.text, 'x\n<!--\n=={{int:license-header}}==\n[[Category:Old]]\n-->\n{{Assessments|quality=1|valued=1|val-cat=S}}\n' );
} );

t( 'the notice of a picture that was not filed stays, signature and all on its line', function () {
	var a = '{{QICpromoted|File:A.jpg|A. --[[User:W|W]] 11:32, 24 September 2026 (UTC) |}}',
		b = a.replace( /A/g, 'B' ),
		all = [ lib.QI_TEMPLATE ].concat( lib.FP_TEMPLATES );
	assert.strictEqual( lib.stripNotices( '== Q ==\n' + a + '\n' + b + '\n', { 'File:A.jpg': true }, all ).text.trim(),
		'== Q ==\n\n' + b );
	assert.ok( /VICpromoted/.test( lib.stripNotices( '== Q ==\n' + a + '\n{{VICpromoted|C.jpg|S}} --[[User:X]]\n',
		{ 'File:A.jpg': true }, all ).text ), 'one of another kind too' );
} );

t( 'the layout of an {{Assessments}} somebody wrote is kept', function () {
	assert.strictEqual( lib.markAwards( '{{Assessments\n |featured=1\n |enwiki=1\n}}\n{{QualityImage}}\n', {} ).text,
		'{{Assessments\n |featured=1\n |enwiki=1|quality=1\n}}\n' );
	assert.strictEqual( lib.markAwards( '{{Assessments|quality= |featured=1|}}\n{{QualityImage}}\n', {} ).text,
		'{{Assessments|quality=1 |featured=1|}}\n' );
} );

t( 'a notice says the scope, the nomination and when it was signed', function () {
	var facts = lib.noticeFacts( '==Valued Image Promoted==\n' +
		'{{VICpromoted|L&#39;Âme.jpg|[[:Category:A|B]] (c)|review=* {{Bis}} [[User:X|X]] 21:41, 17 December 2026 (UTC)\n' +
		'{{mono|1=Result: {{#if: a|b}}}}|subpage=L&#39;Âme.jpg}}\n' +
		'--[[User:VICBot2|VICBot2]] ([[User talk:VICBot2|talk]]) 00:20, 23 December 2026 (UTC)\n' +
		'== FP Promotion ==\n{{FPpromotion|File:E_1.jpg|subpage=File:E_1.jpg/2}}\n{{QICpromoted|File:Q.jpg|a|b}}\n' );
	assert.deepStrictEqual( facts.vi, { 'File:L\'Âme.jpg': { scope: '[[:Category:A|B]] (c)', nom: 'L\'Âme.jpg',
		date: '00:20, 23 December 2026 (UTC)' } }, 'the signature\'s time and not the reviewer\'s' );
	assert.deepStrictEqual( facts.fp, { 'File:E 1.jpg': { nom: 'E 1.jpg/2' } } );
	assert.deepStrictEqual( facts.qi, { 'File:Q.jpg': {} } );
	assert.strictEqual( lib.noticeFacts( SET_SECTION ).fp[ GRAY ].nom, 'Gray and black morphs of Sciurus carolinensis' );
} );

/* ------------------------------------------------- the filing, run whole */

function wiki( pages, moved ) {
	var w = { pages: pages, edits: [], fail: {} };
	w.api = {
		get: function ( q ) {
			var redirects = [],
				titles = q.titles.split( '|' ).map( function ( title ) {
					if ( q.redirects && moved && moved[ title ] ) {
						redirects.push( { from: title, to: moved[ title ] } );
						return moved[ title ];
					}
					return title;
				} );
			return Promise.resolve( { query: { redirects: redirects, pages: titles.map( function ( title ) {
				var text = w.pages[ title ];
				if ( text === undefined ) {
					return { title: title, missing: true };
				}
				return { title: title, imageinfo: [ { user: 'Me' } ],
					categories: ( q.clcategories || '' ).split( '|' ).filter( function ( c ) {
						return c && text.indexOf( '[[' + c + ']]' ) !== -1;
					} ).map( function ( c ) {
						return { title: c };
					} ),
					revisions: [ { timestamp: 'T', slots: { main: { content: text } } } ] };
			} ) } } );
		},
		postWithToken: function ( type, p ) {
			if ( w.fail[ p.title ] ) {
				return Promise.reject( w.fail[ p.title ] );
			}
			assert.ok( p.nocreate && p.assert === 'user' && p.basetimestamp === 'T', 'never creates, never logged out' );
			w.edits.push( p );
			w.pages[ p.title ] = p.text;
			return Promise.resolve( {} );
		}
	};
	return w;
}
var MINE = '{{Information|author=[[User:Me|Me]]}}\n';
function file( w, extra ) {
	var opts = { user: 'Me', pauseMs: 0, facts: { qi: { 'File:Old.jpg': {} }, fp: {}, vi: { 'File:New.jpg': { scope: 'Goats', nom: 'New.jpg' } } },
		kinds: [ { kind: 'qi', category: 'Quality images by Me', files: [ 'File:Old.jpg', 'File:Theirs.jpg', 'File:Gone.jpg' ] },
			{ kind: 'vi', category: 'valued_images by Me', files: [ 'File:New.jpg' ] } ] };
	Object.keys( extra || {} ).forEach( function ( k ) {
		opts[ k ] = extra[ k ];
	} );
	return lib.filePromotions( w.api, opts );
}
function start() {
	return wiki( { 'File:New.jpg': MINE, 'File:Theirs.jpg': '{{Information|author=[[User:Else]]}}' }, { 'File:Old.jpg': 'File:New.jpg' } );
}

later( 'two promotions of one picture are one edit, under the name it has now', function () {
	var w = start();
	return file( w ).then( function ( r ) {
		assert.strictEqual( w.edits.length, 1 );
		assert.strictEqual( w.pages[ 'File:New.jpg' ], '{{Information|author=[[User:Me|Me]]}}\n' +
			'{{Assessments|quality=1|valued=1|val-nom=New.jpg|val-cat=Goats}}\n' +
			'[[Category:Quality images by Me]]\n[[Category:Valued images by Me]]' );
		assert.strictEqual( w.edits[ 0 ].summary, 'Adding [[Category:Quality images by Me]] and [[Category:Valued images by Me]], ' +
			'QI and VI in one [[Template:Assessments|Assessments]] ' +
			'(via [[User:Wilfredor/commons-promotion-filer.js|commons-promotion-filer]])' );
		assert.deepStrictEqual( r.plans.qi.written, [ 'File:New.jpg' ] );
		assert.deepStrictEqual( r.plans.qi.notYours, [ 'File:Theirs.jpg' ] );
		assert.deepStrictEqual( r.plans.qi.gone, [ 'File:Gone.jpg' ] );
		assert.deepStrictEqual( r.noticeOf[ 'File:New.jpg' ], [ 'File:Old.jpg', 'File:New.jpg' ], 'the notice can be found again' );
		return file( w );
	} ).then( function ( r ) {
		assert.strictEqual( w.edits.length, 1, 'a second press writes nothing' );
		assert.deepStrictEqual( r.plans.vi.filed, [ 'File:New.jpg' ] );
	} );
} );

later( 'without facts no template is touched, and a tick files what was left alone', function () {
	var w = start();
	return file( w, { facts: null, force: { 'File:Theirs.jpg': true } } ).then( function ( r ) {
		assert.ok( !/Assessments|QualityImage/.test( w.pages[ 'File:New.jpg' ] ) );
		assert.deepStrictEqual( r.plans.qi.written, [ 'File:New.jpg', 'File:Theirs.jpg' ] );
	} );
} );

later( 'a photograph of a painting is the photographer\'s, named by a creator page in the source', function () {
	var page = '{{Artwork\n |artist = {{Creator:The Painter}}\n |author = \n |source = Photo by {{Creator:Me Myself}}of a painting\n}}\n',
		w = wiki( { 'File:Old.jpg': page, 'File:New.jpg': page.replace( 'Me Myself', 'Another' ),
			'Creator:Me Myself': '{{Creator|Name=Me Myself|Alternative names=Me|type=commons user}}',
			'Creator:The Painter': '{{Creator|Name=The Painter}}', 'Creator:Another': '{{Creator|Name=Another}}' } );
	return file( w, { facts: null } ).then( function ( r ) {
		assert.deepStrictEqual( r.plans.qi.written, [ 'File:Old.jpg' ] );
		assert.deepStrictEqual( r.plans.vi.notYours, [ 'File:New.jpg' ], 'and somebody else\'s photograph is not' );
	} );
} );

later( 'what was not written keeps its notice', function () {
	var w = start();
	w.pages[ 'File:New.jpg' ] = MINE + '[[Category:Quality images by Me]]\n[[Category:Valued images by Me]]';
	w.fail[ 'File:New.jpg' ] = 'editconflict';
	return file( w ).then( function ( r ) {
		// In the category already, but its templates were not written.
		assert.deepStrictEqual( r.plans.vi.filed, [] );
		assert.deepStrictEqual( r.failed, [ { title: 'File:New.jpg', why: 'editconflict' } ] );
		return file( w, { shouldStop: function () {
			return true;
		} } );
	} ).then( function ( r ) {
		assert.ok( r.stopped );
		assert.deepStrictEqual( r.plans.vi.filed.concat( r.plans.vi.written ), [] );
	} );
} );

later( 'a session that ended stops the run', function () {
	var w = start();
	w.fail[ 'File:New.jpg' ] = 'assertuserfailed';
	return file( w ).then( function () {
		assert.fail( 'it went on' );
	}, function ( err ) {
		assert.strictEqual( err.code, 'assertuserfailed' );
	} );
} );

queued.reduce( function ( chain, one ) {
	return chain.then( one.fn ).then( function () {
		pass++;
		console.log( '  ok  ' + one.name );
	} );
}, Promise.resolve() ).then( function () {
	console.log( '\n' + pass + ' assertions groups passed' );
}, function ( err ) {
	console.error( err );
	process.exit( 1 );
} );
