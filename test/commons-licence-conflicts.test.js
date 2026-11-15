/**
 * Tests for commons-licence-conflicts.js.
 *
 * The cases are real files, read on 15 November 2026. What can go wrong here
 * is not a crash but a note on the wrong page: a camera default read as a
 * copyright claim, or a photograph of a public domain statue read as a public
 * domain photograph. Both are tested as cases that must stay quiet.
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ) );

var pass = 0;
function t( name, fn ) {
	fn();
	pass++;
	console.log( '  ok  ' + name );
}

function sdc( qids ) {
	return qids.map( function ( q ) {
		return lib.SDC_LICENCES[ q ];
	} );
}

function summary( findings ) {
	return findings.map( function ( f ) {
		return f.source + ':' + f.field;
	} );
}

/* ------------------------------------------------------------ licences */

t( 'one key per licence, whatever it is written as', function () {
	[
		[ 'CC BY-SA 4.0', 'cc-by-sa-4.0' ],
		[ 'CC BY-SA 4.0 ', 'cc-by-sa-4.0' ],
		[ 'CC-BY-SA-4.0', 'cc-by-sa-4.0' ],
		[ 'Creative Commons Attribution-ShareAlike 4.0 International', 'cc-by-sa-4.0' ],
		[ 'https://creativecommons.org/licenses/by-sa/4.0', 'cc-by-sa-4.0' ],
		[ 'CC BY 4.0', 'cc-by-4.0' ],
		[ 'Creative Commons Attribution 4.0 International', 'cc-by-4.0' ],
		// A port to a country is the same licence here.
		[ 'CC BY-SA 3.0 de', 'cc-by-sa-3.0' ],
		[ 'CC-BY-SA-3.0-DE', 'cc-by-sa-3.0' ],
		[ 'Creative Commons ShareAlike 1.0', 'cc-sa-1.0' ],
		[ 'CC0', 'cc0' ],
		[ 'Creative Commons CC0 License', 'cc0' ],
		[ 'http://creativecommons.org/publicdomain/zero/1.0/deed.en', 'cc0' ],
		// The mark before the plain words, or it would read as public domain.
		[ 'Public Domain Mark 1.0 Universal', 'pdm' ],
		[ 'PDM', 'pdm' ],
		[ 'CC-PDM-1.0', 'pdm' ],
		[ 'Public domain', 'pd' ],
		[ 'GFDL', 'gfdl' ],
		[ 'GNU Free Documentation License, version 1.2 or later', 'gfdl' ],
		[ '', '' ]
	].forEach( function ( c ) {
		assert.strictEqual( lib.licenceKey( c[ 0 ] ), c[ 1 ], c[ 0 ] );
	} );
	assert.strictEqual( lib.licenceKind( 'pd' ), 'pd' );
	assert.strictEqual( lib.licenceKind( 'pdm' ), 'pd' );
	assert.strictEqual( lib.licenceKind( 'cc0' ), 'cc0' );
	assert.strictEqual( lib.licenceKind( 'cc-by-sa-4.0' ), 'copyrighted' );
	// The table of structured data licences agrees with the keys.
	Object.keys( lib.SDC_LICENCES ).forEach( function ( q ) {
		var l = lib.SDC_LICENCES[ q ];
		assert.strictEqual( lib.licenceKey( l.label ), l.key, q + ' ' + l.label );
	} );
} );

/* -------------------------------------------------------------- reading */

t( 'the file metadata is read as text, languages and lists included', function () {
	assert.strictEqual( lib.flatValue( [ { name: 'x-default', value: '© 2026 United States Embassy, Nicaragua' },
		{ name: '_type', value: 'lang' } ] ), '© 2026 United States Embassy, Nicaragua' );
	assert.strictEqual( lib.flatValue( [ 'Jane Doe', 'John Roe' ] ), 'Jane Doe; John Roe' );
	assert.strictEqual( lib.flatValue( 'True' ), 'True' );
	assert.strictEqual( lib.flatValue( null ), '' );
	var e = lib.readEmbedded( [
		{ name: 'Make', value: 'NIKON' },
		{ name: 'Copyright', value: [ { name: 'x-default', value: '© X' }, { name: '_type', value: 'lang' } ] },
		{ name: 'Copyrighted', value: 'True' }
	] );
	assert.deepStrictEqual( e, { Copyright: '© X', Copyrighted: 'True' } );
	assert.strictEqual( lib.plain( '[[User:Plozessor|Stephan van Helden]]' ), 'Stephan van Helden' );
	assert.strictEqual( lib.plain( '<a href="//x">Frank Schulenburg</a>' ), 'Frank Schulenburg' );
} );

t( 'a deprecated statement is not a claim', function () {
	function st( q, rank ) {
		return { rank: rank || 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id: q } } } };
	}
	var facts = lib.sdcFacts( { statements: {
		P275: [ st( 'Q18199165' ), st( 'Q20007257', 'deprecated' ) ],
		P6216: [ st( 'Q50423863' ), { rank: 'normal', mainsnak: { snaktype: 'somevalue' } } ]
	} } );
	assert.deepStrictEqual( facts, { licences: [ 'Q18199165' ], statuses: [ 'Q50423863' ] } );
	assert.deepStrictEqual( lib.sdcFacts( null ), { licences: [], statuses: [] } );
} );

t( 'what a device writes by itself is not a claim', function () {
	// Category:Incorrect EXIF copyright, 15 November 2026.
	assert.ok( lib.isPlaceholder( 'Copyright,Spreadtrum,2011' ) );
	assert.ok( lib.isPlaceholder( 'Artist' ) );
	assert.ok( lib.isPlaceholder( '© 2019' ) );
	assert.ok( lib.isPlaceholder( 'Copyright (c) 2014' ) );
	assert.ok( lib.isPlaceholder( 'Camera Owner' ) );
	assert.ok( lib.isPlaceholder( '' ) );
	assert.ok( !lib.isPlaceholder( '© 2026 United States Embassy, Nicaragua' ) );
	assert.ok( !lib.isPlaceholder( 'Frank Schulenburg' ) );
	// And a licence written into the file is a statement.
	assert.ok( lib.isLicenceStatement( 'Creative Commons CC0 1.0 Universal Public Domain' ) );
	assert.ok( lib.isLicenceStatement( 'CC BY-SA 4.0' ) );
	assert.ok( !lib.isLicenceStatement( '© 2026 United States Embassy, Nicaragua' ) );
} );

t( 'agencies are named only in the forms that cannot be something else', function () {
	assert.strictEqual( lib.agencyIn( 'Photo: Getty Images' ), 'Getty Images' );
	assert.strictEqual( lib.agencyIn( 'AP Photo/Jane Doe' ), 'AP Photo' );
	assert.strictEqual( lib.agencyIn( 'REUTERS/John Roe' ), 'REUTERS' );
	assert.strictEqual( lib.agencyIn( 'Foto: AFP' ), 'AFP' );
	assert.strictEqual( lib.agencyIn( 'Shutterstock' ), 'Shutterstock' );
	// The Getty Museum's open content is free, the EPA is a US agency, and
	// "ap" or "dpa" inside a word is not an agency.
	assert.strictEqual( lib.agencyIn( 'J. Paul Getty Museum' ), '' );
	assert.strictEqual( lib.agencyIn( 'US EPA' ), '' );
	assert.strictEqual( lib.agencyIn( 'Apollo 11, NASA' ), '' );
	assert.strictEqual( lib.agencyIn( 'Adpated by me' ), '' );
} );

t( 'two credits can be one person, a user name beside a real name', function () {
	assert.ok( lib.sameCredit( 'Wilfredor', 'Wilfredo Rodriguez' ) );
	assert.ok( lib.sameCredit( 'Charles J. Sharp', 'Sharp Photography, sharpphotography.co.uk' ) );
	assert.ok( lib.sameCredit( '[[User:Plozessor|Stephan van Helden]]', 'Stephan van Helden' ) );
	assert.ok( lib.sameCredit( '© 2021 Frank Schulenburg, all rights reserved', 'Frank Schulenburg' ) );
	assert.ok( !lib.sameCredit( 'John Smith', 'Fawad002' ) );
	// Nothing to compare cannot contradict.
	assert.ok( lib.sameCredit( 'All rights reserved', 'Fawad002' ) );
} );

/* ---------------------------------------------------------- real cases */

t( 'the US embassy portrait: a public domain page, a copyrighted file', function () {
	var f = lib.findConflicts( {
		licences: [ 'Public domain' ],
		author: 'United States Department of State',
		credit: 'https://ni.usembassy.gov/charge-d-affaires-elias-baumann/',
		embedded: {
			Copyright: '© 2026 United States Embassy, Nicaragua',
			UsageTerms: 'You may not use, reuse, edit without express permission of copyright owner',
			Copyrighted: 'True'
		},
		sdcLicences: [],
		sdcStatuses: [ 'Q19652' ]
	} );
	assert.deepStrictEqual( summary( f ), [ 'file:Copyright', 'file:UsageTerms', 'file:Copyrighted' ] );
	assert.strictEqual( f[ 0 ].text, '© 2026 United States Embassy, Nicaragua' );
	assert.strictEqual( f[ 0 ].note, 'Every licence on this page is public domain, but' );
	// One note for the three, so it is said once.
	assert.ok( f.every( function ( x ) {
		return x.note === f[ 0 ].note;
	} ) );
} );

t( 'Trier Quant Marktkreuz: public domain tags, structured data that says otherwise', function () {
	var f = lib.findConflicts( {
		licences: [ 'Public domain', 'PDM' ],
		author: 'Fritz Quant',
		credit: 'Private collection',
		embedded: {},
		sdcLicences: sdc( [ 'Q18199165' ] ),
		sdcStatuses: [ 'Q50423863', 'Q19652' ]
	} );
	assert.deepStrictEqual( summary( f ), [ 'sdc:Licence', 'sdc:Copyright status' ] );
	assert.strictEqual( f[ 0 ].text, 'CC BY-SA 4.0' );
	// On a page of public domain tags, the note is the public domain one.
	assert.strictEqual( f[ 0 ].note, 'Every licence on this page is public domain, but' );
	assert.strictEqual( f[ 1 ].note, f[ 0 ].note );
} );

t( 'structured data that gives more than the page: CC BY beside CC BY-SA', function () {
	// File:Steelport 6-Inch Chef Knife (2026)-104A7331.jpg, one of 34,913.
	var f = lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0 ' ],
		author: 'Frank Schulenburg',
		credit: 'Own work',
		uploader: 'Frank Schulenburg',
		embedded: { Artist: 'Frank Schulenburg' },
		sdcLicences: sdc( [ 'Q20007257', 'Q18199165' ] ),
		sdcStatuses: [ 'Q50423863' ]
	} );
	assert.deepStrictEqual( summary( f ), [ 'sdc:Licence' ] );
	assert.strictEqual( f[ 0 ].text, 'CC BY 4.0' );
	assert.strictEqual( f[ 0 ].note, 'This page gives CC BY-SA 4.0, but' );
} );

t( 'a photograph of a public domain statue is not a public domain photograph', function () {
	// File:Fontaine Diane Fountain Diana Anet Louvre MR 1581, MR sup 123.jpg
	var f = lib.findConflicts( {
		licences: [ 'CC0', 'Public domain', 'PDM' ],
		author: 'Jebulon',
		credit: 'Own work',
		embedded: {},
		sdcLicences: sdc( [ 'Q6938433' ] ),
		sdcStatuses: [ 'Q50423863', 'Q88088423', 'Q19652' ]
	} );
	assert.deepStrictEqual( f, [] );
} );

t( 'a file that agrees with itself stays quiet', function () {
	// The gray squirrel of the set promoted on 12 November 2026.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC0' ],
		author: 'Wilfredor',
		credit: 'Own work',
		uploader: 'Wilfredor',
		embedded: { Artist: '[[User:Wilfredor|Wilfredor]]', Copyright: 'Creative Commons CC0 1.0 Universal Public Domain' },
		sdcLicences: sdc( [ 'Q6938433' ] ),
		sdcStatuses: [ 'Q88088423' ]
	} ), [] );
	// And a phone's defaults on somebody's own work.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0 ' ],
		author: 'Fawad002',
		credit: 'Own work',
		uploader: 'Fawad002',
		embedded: { Artist: 'Artist', Copyright: 'Copyright,Spreadtrum,2011' },
		sdcLicences: sdc( [ 'Q18199165' ] ),
		sdcStatuses: [ 'Q50423863' ]
	} ), [] );
	// A photographer's own "all rights reserved" beside the licence they chose
	// is their wording, not somebody else's claim.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0' ],
		author: 'Charles J. Sharp',
		credit: 'Self-photographed, from Sharp Photography, sharpphotography.co.uk',
		embedded: { Copyright: '© Charles J. Sharp, all rights reserved' },
		sdcLicences: sdc( [ 'Q18199165' ] ),
		sdcStatuses: [ 'Q50423863' ]
	} ), [] );
} );

t( 'somebody else in the file of an own work, and an agency anywhere', function () {
	var f = lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0' ],
		author: 'Fawad002',
		credit: 'Own work',
		uploader: 'Fawad002',
		embedded: { Artist: 'John Smith' }
	} );
	assert.deepStrictEqual( summary( f ), [ 'file:Artist' ] );
	assert.strictEqual( f[ 0 ].note, 'This page says own work by Fawad002, but' );
	// A different name is not news when the page does not claim own work.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC BY 2.0' ],
		author: 'jdoe on Flickr',
		credit: 'https://www.flickr.com/photos/jdoe/123',
		embedded: { Artist: 'John Smith' }
	} ), [] );
	// An agency is shown on any page, from the file or from the page.
	assert.deepStrictEqual( summary( lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0' ], author: 'Somebody', credit: 'Own work',
		embedded: { Credit: 'Getty Images' }
	} ) ), [ 'file:Credit' ] );
	assert.deepStrictEqual( summary( lib.findConflicts( {
		licences: [ 'Public domain' ], author: 'AP Photo/Jane Doe', credit: 'https://www.army.mil/x',
		embedded: {}
	} ) ), [ 'page:Author' ] );
} );

t( 'a copyright claim in the page itself, on a public domain page', function () {
	// The shape of the APOD imports: a NASA tag on a credit that keeps a copyright.
	var f = lib.findConflicts( {
		licences: [ 'Public domain' ],
		author: 'Image Credit & Copyright: Jane Doe',
		credit: 'https://apod.nasa.gov/apod/ap260714.html',
		embedded: {}
	} );
	assert.deepStrictEqual( summary( f ), [ 'page:Author' ] );
	// A photographer named on a public domain page is the normal case.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'Public domain' ], author: 'U.S. Army photo by Sgt. Jane Doe', credit: 'https://www.army.mil/x',
		embedded: { Artist: 'Sgt. Jane Doe' }
	} ), [] );
} );

t( 'structured data that says public domain of a copyrighted licence', function () {
	assert.deepStrictEqual( summary( lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0' ], author: 'X', credit: 'Own work', embedded: {},
		sdcLicences: [], sdcStatuses: [ 'Q19652' ]
	} ) ), [ 'sdc:Copyright status' ] );
	// CC0 and public domain agree, and a page with no licence on it is not
	// compared with anything.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC0' ], author: 'X', credit: 'Own work', embedded: {}, sdcStatuses: [ 'Q19652' ]
	} ), [] );
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [], author: 'X', credit: 'Own work', embedded: {},
		sdcLicences: sdc( [ 'Q20007257' ] ), sdcStatuses: [ 'Q19652' ]
	} ), [] );
} );

/* ---------------------------------- the sample of 200 files, 15 Nov 2026 */

t( 'what the sample of 200 files showed to be noise is quiet', function () {
	// A camera that writes its own name before "User".
	assert.ok( lib.isPlaceholder( '(C) Caplio R2 User' ) );
	// An initial and a surname.
	assert.ok( lib.sameCredit( 'DICK OSSEMAN', 'Dosseman' ) );
	assert.ok( !lib.sameCredit( 'Dominicus Johannes Bergsma', 'Famberhorst' ) );
	// So for Famberhorst, whose files carry that name, it is the autopatrol
	// right that keeps the note away.
	var famberhorst = {
		licences: [ 'CC BY-SA 4.0' ], author: 'Famberhorst', credit: 'Own work', uploader: 'Famberhorst',
		embedded: { Copyright: 'Dominicus Johannes Bergsma', Artist: 'Dominicus Johannes Bergsma' },
		sdcLicences: sdc( [ 'Q18199165' ] ), sdcStatuses: [ 'Q50423863' ]
	};
	assert.deepStrictEqual( summary( lib.findConflicts( famberhorst ) ), [ 'file:Copyright', 'file:Artist' ] );
	famberhorst.uploaderTrusted = true;
	assert.deepStrictEqual( lib.findConflicts( famberhorst ), [] );
	// An Art UK reproduction of a painting, whose file keeps the museum's
	// notice. Without its PD-Art category it would be two lines.
	var bimbi = {
		licences: [ 'Public domain', 'PDM' ], author: 'Bartolomeo Bimbi', credit: 'Art UK', uploader: 'BotMultichillT',
		embedded: {
			Copyright: 'Copyright information and licence terms for this image can be found on the Art UK website at http://www.artuk.org',
			UsageTerms: 'Copyright information and licence terms for this image can be found on the Art UK website at http://www.artuk.org'
		},
		sdcLicences: [], sdcStatuses: [ 'Q19652' ]
	};
	assert.deepStrictEqual( summary( lib.findConflicts( bimbi ) ), [ 'file:Copyright', 'file:UsageTerms' ] );
	bimbi.reproduction = true;
	assert.deepStrictEqual( lib.findConflicts( bimbi ), [] );
	// One licence template that gives four versions, marked as one.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'GFDL', 'CC BY-SA 3.0 ' ], author: 'Dr.K.', credit: 'Own work', uploader: 'Tasoskessaris',
		embedded: {}, sdcLicences: sdc( [ 'Q14946043', 'Q19113751', 'Q19068220', 'Q47001652' ] ),
		sdcStatuses: [ 'Q50423863' ]
	} ), [] );
	// A newer version than the page gives is still a difference.
	assert.deepStrictEqual( summary( lib.findConflicts( {
		licences: [ 'CC BY-SA 2.5' ], author: 'Saimawnkham', credit: 'Own work', embedded: {},
		sdcLicences: sdc( [ 'Q18199165' ] ), sdcStatuses: [ 'Q50423863' ]
	} ) ), [ 'sdc:Licence' ] );
	// Somebody's own work in the public domain, and structured data saying
	// copyrighted.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'Public domain' ], author: 'Ivan elmas', credit: 'Own work', embedded: {},
		sdcLicences: [], sdcStatuses: [ 'Q50423863' ]
	} ), [] );
	// A page without proper fields: what CommonsMetadata says in their place
	// is neither an author nor a claim of own work.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC BY-SA 2.5' ], uploader: 'OPERA26',
		author: 'No machine-readable author provided. OPERA26 assumed (based on copyright claims).',
		credit: 'No machine-readable source provided. Own work assumed (based on copyright claims).',
		embedded: { Copyright: '(C) Caplio R2 User', Artist: 'Somebody Else' }
	} ), [] );
	// What stays: CC0 on the page and CC BY-SA 3.0 in the structured data.
	assert.deepStrictEqual( summary( lib.findConflicts( {
		licences: [ 'CC0' ], author: 'Benoît Prieur', credit: 'Own work', embedded: {},
		sdcLicences: sdc( [ 'Q14946043' ] ), sdcStatuses: [ 'Q88088423' ]
	} ) ), [ 'sdc:Licence' ] );
} );

t( 'what the second sample of 200 files showed to be noise is quiet too', function () {
	// Two names of one licence.
	assert.strictEqual( lib.licenceKey( 'No restrictions' ), 'nkcr' );
	assert.strictEqual( lib.licenceKey( 'no known copyright restrictions' ), 'nkcr' );
	assert.strictEqual( lib.licenceKey( 'OGL 3' ), 'ogl-3' );
	assert.strictEqual( lib.licenceKey( 'Open Government Licence v3.0' ), 'ogl-3' );
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'No restrictions' ], author: 'Central Manufacturing District',
		credit: 'https://www.flickr.com/photos/internetarchivebookimages/14757741481', embedded: {},
		sdcLicences: [ { key: lib.licenceKey( 'no known copyright restrictions' ), label: 'no known copyright restrictions' } ]
	} ), [] );
	// A licence this does not know is not compared at all, on either side.
	assert.ok( lib.knownKey( 'cc-by-sa-4.0' ) && lib.knownKey( 'cc0' ) && lib.knownKey( 'ogl-3' ) );
	assert.ok( !lib.knownKey( 'attribution' ) && !lib.knownKey( 'free-art-license' ) );
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'Attribution' ], author: 'X', credit: 'Own work', embedded: {}, sdcLicences: sdc( [ 'Q20007257' ] )
	} ), [] );
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0' ], author: 'X', credit: 'Own work', embedded: {},
		sdcLicences: [ { key: 'free-art-license', label: 'Free Art License' } ]
	} ), [] );
	// A user name made from a real name, and the accents of a name.
	assert.ok( lib.sameCredit( 'KRISHNAMOORTHY M _', 'Kmoorthy1969' ) );
	assert.ok( lib.sameCredit( 'Benoît Prieur', 'Benoit Prieur' ) );
	// What stays: CC BY 4.0 on the page, CC0 in the structured data.
	assert.deepStrictEqual( summary( lib.findConflicts( {
		licences: [ 'CC BY 4.0' ], author: 'Mohammad Al-Bukhari', credit: '', embedded: {},
		sdcLicences: sdc( [ 'Q6938433' ] )
	} ) ), [ 'sdc:Licence' ] );
} );

t( 'the reader trust and the reproduction are asked of the page and of the wiki only when they matter', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ), 'utf8' );
	assert.ok( /mw\.config\.get\( 'wgCategories' \)/.test( source ) && /PD-\(\?:Art\|scan\)/.test( source ),
		'a reproduction is told by its category, which the page carries' );
	assert.ok( /if \( !ownWorkLines \|\| !facts\.uploader \) \{\s*return findings;/.test( source ),
		'the uploader is asked about only when an own work line would be shown' );
	assert.ok( /usprop: 'rights'/.test( source ) && /indexOf\( 'autopatrol' \)/.test( source ) );
} );

/* ------------------------------------------------------------- the code */

t( 'it writes nothing itself: its actions are QuickDelete, after a click', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ), 'utf8' );
	var code = source.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	assert.ok( !/\.post\(|postWithToken|postWithEditToken|action: 'edit'|wbsetclaim|wbcreateclaim|wbremoveclaims/.test( code ),
		'nothing in it writes' );
	// File pages only, and only when they are being read.
	assert.ok( /wgNamespaceNumber' \) !== 6/.test( code ) && /wgAction' \) !== 'view'/.test( code ) );
	// The structured data that comes with the page is used before asking.
	assert.ok( /mw\.config\.get\( 'wbEntity' \)/.test( code ) );
	// Wikidata is asked without the reader's account. Read off the source as
	// it is, since taking the comments out takes the // of the address too.
	assert.ok( /new mw\.ForeignApi\( 'https:\/\/www\.wikidata\.org\/w\/api\.php', \{ anonymous: true \} \)/.test( source ) );
	// What comes from the file or the wiki is put on the page as text.
	assert.ok( !/\.html\(/.test( code ), 'no markup is built from what the page says' );
} );

t( 'it is drawn the same in every skin, and only for the page as it is now', function () {
	var code = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ), 'utf8' )
		.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	// Commons pulls a list that follows a paragraph up by half a line, with a
	// rule that outweighs .lcc-note ul. Measured in Vector 2022, Vector,
	// MonoBook and Timeless on 15 November 2026: the first line of the list sat
	// on its lead-in. A class on the list outweighs that rule.
	assert.ok( /\$\( '<ul>' \)\.addClass\( 'lcc-lines' \)/.test( code ) );
	assert.ok( /'\.lcc-note \.lcc-lines\{margin:/.test( code ) );
	assert.ok( !/'\.lcc-note ul\{/.test( code ), 'no plain list rule the skin outweighs' );
	// Not printed.
	assert.ok( /addClass\( 'lcc-note noprint' \)/.test( code ) );
	// An old revision gives the licences of then, against the file of today.
	assert.ok( /wgRevisionId' \) !== mw\.config\.get\( 'wgCurRevisionId' \)/.test( code ) );
} );

t( 'each group says what to check next, and where the answer is', function () {
	function steps( facts ) {
		return lib.nextSteps( lib.findConflicts( facts ) );
	}
	// The embassy portrait: claims in the file, so the source is what to read.
	assert.deepStrictEqual( steps( {
		licences: [ 'Public domain' ], author: 'United States Department of State',
		credit: 'https://ni.usembassy.gov/charge-d-affaires-elias-baumann/',
		embedded: { Copyright: '© 2026 United States Embassy, Nicaragua', Copyrighted: 'True' }
	} ), [ 'claim' ] );
	// A claim in the page's own author line is the same step.
	assert.deepStrictEqual( steps( {
		licences: [ 'Public domain' ], author: 'Credit & Copyright: John Doe', credit: 'https://apod.nasa.gov/x',
		embedded: {}
	} ), [ 'claim' ] );
	// Trier and Steelport: only the structured data disagrees, so the history.
	assert.deepStrictEqual( steps( {
		licences: [ 'Public domain', 'PDM' ], author: 'Fritz Quant', credit: 'Private collection',
		embedded: {}, sdcLicences: sdc( [ 'Q18199165' ] ), sdcStatuses: [ 'Q50423863', 'Q19652' ]
	} ), [ 'sdc' ] );
	assert.deepStrictEqual( steps( {
		licences: [ 'CC BY-SA 4.0' ], author: 'Frank Schulenburg', credit: 'Own work',
		uploader: 'Frank Schulenburg', embedded: { Artist: 'Frank Schulenburg' },
		sdcLicences: sdc( [ 'Q20007257', 'Q18199165' ] )
	} ), [ 'sdc' ] );
	// Both in one group: the claim first, as its lines come first.
	assert.deepStrictEqual( steps( {
		licences: [ 'Public domain' ], author: 'Somebody', credit: 'https://example.org',
		embedded: { Copyright: '© 2020 Somebody Else' }, sdcLicences: sdc( [ 'Q18199165' ] )
	} ), [ 'claim', 'sdc' ] );
	// An agency, and somebody else's name on own work: both go to VRT.
	assert.deepStrictEqual( steps( {
		licences: [ 'CC BY-SA 4.0' ], author: 'Somebody', credit: 'Own work',
		embedded: { Credit: 'Getty Images' }
	} ), [ 'agency' ] );
	assert.deepStrictEqual( steps( {
		licences: [ 'CC BY-SA 4.0' ], author: 'Fawad002', credit: 'Own work', uploader: 'Fawad002',
		embedded: { Artist: 'John Smith' }
	} ), [ 'own' ] );
	assert.deepStrictEqual( lib.nextSteps( [] ), [] );
	// Drawn under each group, with links built by the wiki, as text.
	var code = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ), 'utf8' )
		.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	assert.ok( /\$list, stepLine\( nextSteps\( g\.items \) \)/.test( code ) );
	assert.ok( /action\( 'Nominate for deletion', 'Commons:Deletion requests',/.test( code ) );
	assert.ok( ( code.match( /link\( 'Commons:Volunteer Response Team', 'VRT' \)/g ) || [] ).length === 2 );
	// One click starts Commons' own action, through AjaxQuickDelete, which asks
	// for the reason or a confirmation and tells the uploader.
	assert.ok( /mw\.loader\.using\( 'ext\.gadget\.AjaxQuickDelete' \)/.test( code ) );
	assert.ok( /aqd\.nominateForDeletion\( page \)/.test( code ) );
	assert.ok( /aqd\.insertTagOnPage\( '\{\{subst:npd\}\}'[\s\S]*?'', page, true \)/.test( code ),
		'the permission tag asks for confirmation' );
	assert.ok( /noPermissionButton\( page, WHY\.agency \)/.test( code ) && /noPermissionButton\( page, WHY\.own \)/.test( code ),
		'for an agency and for own work' );
	// Under a marked thumbnail of a category page: the same actions, for that
	// file, with what to check first in their tooltips.
	assert.ok( ( code.match( /nextSteps\( done\[ t \] \)\.forEach\( function \( step, k \) \{\s*\$acts\.append\( k \? [\s\S]*?stepButton\( step, t \) \);/g ) || [] ).length === 2,
		'under a marked thumbnail and in the table' );
	assert.ok( /return nominateButton\( page \)\.attr\( 'title', 'Check first the source/.test( code ) );
	assert.ok( /return noPermissionButton\( page, WHY\[ step \] \)\.attr\( 'title'/.test( code ) );
	assert.ok( /return link\( page, 'History', \{ action: 'history' \} \)/.test( code ) );
	assert.ok( /\.on\( 'click', function \( e \) \{\s*e\.preventDefault\(\);\s*mw\.loader\.using/.test( code ),
		'the gadget is called only from a click' );
	// Logged out, a plain link to the same page.
	assert.ok( /if \( !mw\.config\.get\( 'wgUserName' \) \) \{\s*return link\( fallback, text \);/.test( code ) );
	// {{Wrong Exif}} is for a maker's software or hardware, not for a claim.
	assert.ok( !/link\( 'Template:Wrong Exif'/.test( code ) && !/'\{\{Wrong Exif\}\}'/.test( code ) );
	assert.ok( /\{ action: 'history' \}/.test( code ) );
	assert.ok( /f\.note === AGENCY_NOTE/.test( code ) && /agencyNote = AGENCY_NOTE/.test( code ) );
} );

t( 'the versions a page gives are read off its licence templates', function () {
	// Measured on 15 November 2026 in Commons' tracking categories of pages
	// whose structured data gives a different licence.
	assert.deepStrictEqual( lib.versionsFromTemplates( [
		'Template:Cc-by-sa-3.0,2.5,2.0,1.0', 'Template:Cc-by-sa-layout', 'Template:GFDL', 'Template:Self'
	] ), [ 'cc-by-sa-3.0', 'cc-by-sa-2.5', 'cc-by-sa-2.0', 'cc-by-sa-1.0' ] );
	assert.deepStrictEqual( lib.versionsFromTemplates( [ 'Template:Cc-by-sa-all', 'Template:Cc-by-sa-4.0,3.0,2.5,2.0,1.0' ] ),
		[ 'cc-by-sa-4.0', 'cc-by-sa-3.0', 'cc-by-sa-2.5', 'cc-by-sa-2.0', 'cc-by-sa-1.0' ] );
	assert.deepStrictEqual( lib.versionsFromTemplates( [ 'Template:Cc-by-4.0', 'Template:Cc-by-sa-3.0-migrated', 'Template:Cc-by-sa-3.0-de' ] ),
		[ 'cc-by-4.0', 'cc-by-sa-3.0' ] );
	assert.deepStrictEqual( lib.versionsFromTemplates( [] ), [] );
	// "Or later", as on the files of Auto Zürich 2026: {{Cc-by-sa-2.0+}}, which the
	// page marks as CC BY-SA 4.0. Its subpages are not licences.
	assert.deepStrictEqual( lib.versionsFromTemplates( [ 'Template:Cc-by-sa-1.0+/en', 'Template:Cc-by-sa-2.0+' ] ),
		[ 'cc-by-sa-2.0', 'cc-by-sa-2.5', 'cc-by-sa-3.0', 'cc-by-sa-4.0' ] );

	// File:2. Wikipedia Limeskongress 1.jpg: Template:Cc-by-4.0 alone, and CC BY
	// 1.0 in the structured data. Let through before; a difference now.
	var limes = {
		licences: [ 'CC BY 4.0' ], author: 'Somebody', credit: 'Own work', uploader: 'Somebody',
		embedded: {}, sdcLicences: [ { key: 'cc-by-1.0', label: 'Creative Commons Attribution 1.0 Generic' } ]
	};
	assert.strictEqual( lib.needsTemplates( limes ), true );
	assert.deepStrictEqual( lib.findConflicts( limes ), [], 'without the templates, let through as before' );
	limes.pageVersions = lib.versionsFromTemplates( [ 'Template:Cc-by-4.0', 'Template:Cc-by-layout', 'Template:Self' ] );
	var f = lib.findConflicts( limes );
	assert.deepStrictEqual( summary( f ), [ 'sdc:Licence' ] );
	assert.strictEqual( f[ 0 ].text, 'Creative Commons Attribution 1.0 Generic' );
	// File:Ioannis Kapodistrias International Airport.JPG: the template gives
	// all four, so the structured data is right.
	var airport = {
		licences: [ 'GFDL', 'CC BY-SA 3.0' ], author: 'Somebody', credit: 'Own work',
		embedded: {}, sdcLicences: sdc( [ 'Q50829104', 'Q14946043', 'Q19113751', 'Q19068220', 'Q47001652' ] )
	};
	assert.strictEqual( lib.needsTemplates( airport ), true );
	airport.pageVersions = lib.versionsFromTemplates( [ 'Template:Cc-by-sa-3.0,2.5,2.0,1.0', 'Template:GFDL', 'Template:Self' ] );
	assert.deepStrictEqual( lib.findConflicts( airport ), [] );
	// A newer version than the page gives needs no templates: it is a
	// difference either way.
	assert.strictEqual( lib.needsTemplates( {
		licences: [ 'CC BY-SA 2.5' ], sdcLicences: sdc( [ 'Q18199165' ] )
	} ), false );
	assert.strictEqual( lib.needsTemplates( { licences: [ 'CC BY 4.0' ], sdcLicences: sdc( [ 'Q20007257' ] ) } ), false );
} );

t( 'the GNU licences, the Free Art License and KOGL are compared by family', function () {
	[ [ 'GPL', 'gpl' ], [ 'GPLv2+', 'gpl' ], [ 'GNU General Public License, version 2.0 or later', 'gpl' ],
		[ 'GPL-3.0-only', 'gpl' ], [ 'LGPL', 'lgpl' ], [ 'LGPL-2.1-or-later', 'lgpl' ],
		[ 'GNU Lesser General Public License', 'lgpl' ], [ 'AGPL-3.0', 'agpl' ],
		[ 'Free Art License', 'fal' ], [ 'LAL-1.3', 'fal' ], [ 'FAL', 'fal' ],
		[ 'KOGL Type 1', 'kogl-1' ], [ 'Korea Open Government License Type 1', 'kogl-1' ],
		[ 'GNU Free Documentation License', 'gfdl' ] ].forEach( function ( pair ) {
		assert.strictEqual( lib.licenceKey( pair[ 0 ] ), pair[ 1 ], pair[ 0 ] );
		assert.ok( lib.knownKey( pair[ 1 ] ), pair[ 1 ] );
	} );
	// File:Acre - Akko Tower.jpg: a CC0 page, the GPL in its structured data.
	var f = lib.findConflicts( {
		licences: [ 'CC0' ], author: 'Somebody', credit: 'Own work', embedded: {},
		sdcLicences: [ { key: lib.licenceKey( 'GPL-2.0-or-later' ), label: 'GNU General Public License, version 2.0 or later' } ]
	} );
	assert.deepStrictEqual( summary( f ), [ 'sdc:Licence' ] );
	assert.strictEqual( f[ 0 ].note, 'This page gives CC0, but' );
	// Its structured data names the GPL twice, by two items: one line.
	assert.deepStrictEqual( summary( lib.findConflicts( {
		licences: [ 'CC0' ], author: 'Somebody', credit: 'Own work', embedded: {},
		sdcLicences: [ { key: 'gpl', label: 'GNU General Public License, version 2.0 or later' },
			{ key: 'gpl', label: 'GNU General Public License' } ]
	} ) ), [ 'sdc:Licence' ] );
	// Two names of one family are one licence.
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'GPLv2+' ], author: 'Somebody', credit: 'Own work', embedded: {},
		sdcLicences: [ { key: lib.licenceKey( 'GNU General Public License, version 2.0 or later' ), label: 'GPL 2.0+' } ]
	} ), [] );
	// What is not a licence stays out: "logo", "attribution only license".
	assert.ok( !lib.knownKey( lib.licenceKey( 'logo' ) ) );
	assert.ok( !lib.knownKey( lib.licenceKey( 'attribution only license' ) ) );
} );

t( 'what a phone writes by itself, and a file already marked with {{Wrong Exif}}, stay quiet', function () {
	// File:Mountains Embracing the Sea.jpg and three more in the sample of the
	// category {{Wrong Exif}} fills.
	assert.ok( lib.isPlaceholder( 'Artist-freed' ) );
	assert.ok( lib.isPlaceholder( 'Copyright-freed' ) );
	assert.deepStrictEqual( lib.findConflicts( {
		licences: [ 'CC BY-SA 4.0' ], author: 'Mhille26', credit: 'Own work', uploader: 'Mhille26',
		embedded: { Artist: 'Artist-freed', Copyright: 'Copyright,Spreadtrum,2011' }
	} ), [] );
	// The embassy portrait, as if somebody had added {{Wrong Exif}}: the
	// file's own lines are not raised again; the page's still are.
	var marked = {
		licences: [ 'Public domain' ], author: 'United States Department of State', credit: 'https://x.example',
		embedded: { Copyright: '© 2026 United States Embassy, Nicaragua', Copyrighted: 'True' },
		exifDisowned: true
	};
	assert.deepStrictEqual( lib.findConflicts( marked ), [] );
	marked.credit = '© Getty Images';
	assert.deepStrictEqual( summary( lib.findConflicts( marked ) ), [ 'page:Credit' ] );
	// In the page: its category, and the templates asked for only when needed.
	var code = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ), 'utf8' )
		.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	assert.ok( /indexOf\( 'Incorrect EXIF copyright' \) !== -1/.test( code ) );
	assert.ok( /if \( !needsTemplates\( facts \) \) \{\s*return null;/.test( code ) );
	assert.ok( /prop: 'templates',\s*tlnamespace: 10/.test( code ) );
} );

t( 'a category page reads the licences off the names of the templates, and checks only on request', function () {
	assert.deepStrictEqual( lib.licencesFromTemplates( [ 'Template:Cc-by-sa-3.0,2.5,2.0,1.0', 'Template:Cc-by-sa-layout',
		'Template:GFDL', 'Template:License migration', 'Template:License template tag', 'Template:Self' ] ),
	[ 'CC BY-SA 3.0', 'GFDL', 'CC BY-SA 2.5', 'CC BY-SA 2.0', 'CC BY-SA 1.0' ] );
	assert.deepStrictEqual( lib.licencesFromTemplates( [ 'Template:PD-Art', 'Template:PD-old-100', 'Template:PD-Layout' ] ),
		[ 'Public domain' ] );
	assert.deepStrictEqual( lib.licencesFromTemplates( [ 'Template:Cc-zero', 'Template:Information', 'Template:Wrong Exif' ] ),
		[ 'CC0' ] );
	// File:Land Rover, Auto 2026, Zurich (20261104-P1109658).jpg: CC BY-SA 2.0 or later
	// and the GFDL, with CC BY-SA 4.0 in its structured data, which is right.
	var landRover = [ 'Template:CC-Layout', 'Template:Cc-by-sa-1.0+/en', 'Template:Cc-by-sa-1.0+/lang',
		'Template:Cc-by-sa-1.0+/layout', 'Template:Cc-by-sa-2.0+', 'Template:GFDL', 'Template:GNU-Layout',
		'Template:License migration', 'Template:License template tag', 'Template:Own', 'Template:Self' ];
	assert.deepStrictEqual( lib.licencesFromTemplates( landRover ),
		[ 'CC BY-SA 2.0', 'GFDL', 'CC BY-SA 2.5', 'CC BY-SA 3.0', 'CC BY-SA 4.0' ] );
	assert.deepStrictEqual( lib.findConflicts( Object.assign( lib.templateFacts( landRover ), {
		author: 'Matti Blume', credit: 'Own work', uploader: 'MB-one', embedded: { Copyright: 'CC-BY-SA 2.0+ Matti Blume' },
		sdcLicences: sdc( [ 'Q18199165' ] )
	} ) ), [] );
	// A short name reads back as the same key.
	[ 'cc0', 'pd', 'pdm', 'gfdl', 'nkcr', 'gpl', 'lgpl', 'agpl', 'fal', 'ogl-3', 'kogl-1', 'cc-by-sa-4.0', 'cc-by-2.0' ]
		.forEach( function ( k ) {
			assert.strictEqual( lib.licenceKey( lib.labelOf( k ) ), k, k );
		} );
	var tf = lib.templateFacts( [ 'Template:PD-Art', 'Template:PD-old-100', 'Template:Wrong Exif' ] );
	assert.strictEqual( tf.reproduction, true );
	assert.strictEqual( tf.exifDisowned, true );
	assert.strictEqual( lib.templateFacts( [ 'Template:Cc-by-4.0' ] ).reproduction, false );
	assert.strictEqual( lib.templateFacts( [ 'Template:PD-Art-two' ] ).reproduction, true );
	assert.strictEqual( lib.templateFacts( [ 'Template:PD-Artwork-like' ] ).reproduction, false, 'only PD-Art itself' );
	// Only what the page says counts as the page.
	var inf = lib.infoFacts( {
		user: 'U',
		extmetadata: { Artist: { value: 'Page author', source: 'commons-desc-page' },
			Credit: { value: 'From the file', source: 'file-metadata' } },
		commonmetadata: [ { name: 'Copyright', value: '© X' } ]
	} );
	assert.strictEqual( inf.author, 'Page author' );
	assert.strictEqual( inf.credit, '' );
	assert.strictEqual( inf.uploader, 'U' );
	assert.strictEqual( inf.embedded.Copyright, '© X' );
	assert.deepStrictEqual( lib.infoFacts( undefined ).uploader, '' );
	// The Limeskongress file, from what a category page reads: the same line
	// as on its own page, as the text of the mark on its thumbnail.
	var f = lib.findConflicts( Object.assign( lib.templateFacts( [ 'Template:Cc-by-4.0', 'Template:Cc-by-layout', 'Template:Self' ] ), {
		author: 'Somebody', credit: 'Own work', uploader: 'Somebody', embedded: {},
		sdcLicences: [ { key: 'cc-by-1.0', label: 'Creative Commons Attribution 1.0 Generic' } ]
	} ) );
	assert.deepStrictEqual( summary( f ), [ 'sdc:Licence' ] );
	assert.strictEqual( lib.findingsText( f ),
		'This page gives CC BY 4.0, but: the structured data gives “Creative Commons Attribution 1.0 Generic”.' );
	assert.strictEqual( lib.lineText( { source: 'file', field: 'Copyrighted', text: 'True' } ), 'the file marks itself as copyrighted' );
	// In the page: category pages only, on a click, fifty files at a time.
	var code = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ), 'utf8' )
		.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	assert.ok( /wgNamespaceNumber' \) === 14/.test( code ) );
	// On every category page, files of its own or not, from the Tools menu or
	// a plain link by the title, which open a panel at the top of the page.
	assert.ok( !/mw-category-media' \) \) \{\s*mw\.loader\.using/.test( code ), 'not only where there are files' );
	assert.ok( /attr\( 'id', 'mw-indicator-lcc' \)/.test( code ) );
	assert.ok( /addPortletLink\( 'p-tb', '#', 'Check licences', 't-lcc-check', says \) \)\.on\( 'click', open \)/.test( code ) );
	assert.ok( /\$\( '#mw-content-text' \)\.prepend\( \$panel \)/.test( code ) );
	// The depth is chosen before the check, the default by whether the
	// category has files of its own.
	assert.ok( /\$\( '<option>' \)\.val\( '2' \)/.test( code ) && /\.val\( hasFiles \? '0' : '1' \)/.test( code ) );
	assert.ok( /runCheck\( Number\( \$select\.val\(\) \) \)/.test( code ) );
	// The look of the wiki: Codex and a sortable wikitable, loaded when the
	// panel is opened, and no colours of its own.
	assert.ok( /mw\.loader\.using\( \[ 'codex-styles', 'jquery\.tablesorter' \] \)\.then\( build \)/.test( code ) );
	assert.ok( /cdx-button cdx-button--action-progressive cdx-button--weight-primary/.test( code ) );
	assert.ok( /'cdx-message cdx-message--block cdx-message--' \+ type/.test( code ) );
	assert.ok( /addClass\( 'wikitable sortable lcc-table' \)/.test( code ) && /\$table\.tablesorter\(\)/.test( code ) );
	assert.ok( !/lcc-badge|lcc-flagged|fef6e7/.test( code.slice( code.indexOf( 'function startCategory' ) ) ),
		'no yellow badge or outline on a category page' );
	// The progress and the answer in the panel.
	assert.ok( /checkFiles\( todo, function \( read \) \{\s*progress\(/.test( code ) );
	assert.ok( /\$answer\.append\( message\( flagged\.length \? 'warning' : 'success', said \) \)/.test( code ) );
	assert.ok( ( code.match( /i \+= 50/g ) || [] ).length >= 3, 'pages, entities and users fifty at a time' );
	assert.ok( /prop: 'imageinfo\|templates'/.test( code ) );
} );

t( 'a category check goes down its subcategories, each once, up to a cap, and lists what it finds', function () {
	// A promise that answers at once, so that the walk can be followed here.
	function now( value ) {
		return { then: function ( f ) {
			return f( value );
		} };
	}
	var tree = {
			'Category:Root': { files: [ 'File:A.jpg', 'File:B.jpg' ], subcats: [ 'Category:S1', 'Category:S2' ] },
			'Category:S1': { files: [ 'File:C.jpg', 'File:A.jpg' ], subcats: [ 'Category:Root' ] },
			'Category:S2': { files: [ 'File:D.jpg' ], subcats: [ 'Category:S3' ] },
			'Category:S3': { files: [ 'File:E.jpg' ], subcats: [] }
		},
		asked = [];
	function members( cat, room ) {
		asked.push( cat + ' ' + room );
		return now( tree[ cat ] );
	}
	function names( walk ) {
		return walk.files.map( function ( f ) {
			return f.title.replace( /^File:|\.jpg$/g, '' ) + '<' + f.category.replace( /^Category:/, '' );
		} ).join( ' ' );
	}
	var w0 = lib.walkCategories( 'Category:Root', 0, 1000, members );
	assert.strictEqual( names( w0 ), 'A<Root B<Root' );
	assert.strictEqual( w0.categories, 1 );
	assert.strictEqual( w0.deeper, true, 'there is more below' );
	assert.strictEqual( w0.capped, false );
	var w1 = lib.walkCategories( 'Category:Root', 1, 1000, members );
	assert.strictEqual( names( w1 ), 'A<Root B<Root C<S1 D<S2', 'A again in S1 is not counted twice' );
	assert.strictEqual( w1.categories, 3 );
	asked.length = 0;
	var w2 = lib.walkCategories( 'Category:Root', 2, 1000, members );
	assert.strictEqual( names( w2 ), 'A<Root B<Root C<S1 D<S2 E<S3' );
	assert.strictEqual( w2.categories, 4, 'Root, met again under S1, is not read twice' );
	assert.strictEqual( w2.deeper, false );
	assert.deepStrictEqual( asked, [ 'Category:Root 1000', 'Category:S1 998', 'Category:S2 997', 'Category:S3 996' ] );
	var capped = lib.walkCategories( 'Category:Root', 2, 3, members );
	assert.strictEqual( names( capped ), 'A<Root B<Root C<S1' );
	assert.strictEqual( capped.capped, true );
	// In the page: the whole category, not only the files shown, then one or
	// two levels down on request, a thousand files at most; and a list.
	var code = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-licence-conflicts.js' ), 'utf8' )
		.replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /\/\/[^\n]*/g, '' );
	assert.ok( /CHECK_CAP = 1000/.test( code ) );
	assert.ok( /walkCategories\( home, depth, CHECK_CAP, members \)/.test( code ) );
	assert.ok( /list\( 'file', \{\} \)\.then\( function \(\) \{\s*return list\( 'subcat', \{\} \);/.test( code ) );
	assert.ok( /\$table = table\( flagged, depth \)/.test( code ) );
	assert.ok( /iiurlwidth: 120/.test( code ) );
	// No request may keep a check waiting for ever.
	assert.ok( /WAIT = \{ timeout: 60000 \}/.test( code ) );
	assert.ok( ( code.match( /, WAIT \)/g ) || [] ).length >= 5, 'pages, entities, users, members, Wikidata' );
} );

t( 'on a public domain page, a name in the copyright line and a government courtesy text are not claims', function () {
	// The subcategories of Category:21st-century male diplomats of the United
	// States, 15 November 2026: 532 of 1000 files were marked, 371 of them for
	// "FREDDIE EVERETT", a State Department photographer.
	function pd( embedded, credit ) {
		return lib.findConflicts( {
			licences: [ 'Public domain' ], author: 'U.S. Department of State',
			credit: credit || 'https://www.state.gov/biographies/x', embedded: embedded
		} );
	}
	assert.deepStrictEqual( pd( { Copyright: 'FREDDIE EVERETT' } ), [] );
	assert.deepStrictEqual( pd( { Copyright: 'DEPARTMENT OF STATE' } ), [] );
	assert.deepStrictEqual( pd( { Copyright: 'Credit: U.S. Senate Historical Office' } ), [] );
	assert.deepStrictEqual( pd( { UsageTerms: 'Any attached photographs are provided by the U.S. Department of ' +
		'Homeland Security as a courtesy and are for personal use only.' } ), [] );
	assert.deepStrictEqual( pd( { Copyright: 'This photograph is provided by THE WHITE HOUSE as a courtesy and ' +
		'may be printed by the subject(s) in the photograph for personal use only.' } ), [] );
	assert.deepStrictEqual( pd( { UsageTerms: 'This official White House photograph is being made available only ' +
		'for publication by news organizations and/or for personal use printing by the subject(s) of the photograph.' } ), [] );
	assert.deepStrictEqual( pd( {}, 'This image was released by the United States Army with the ID 261011-A-DY454-4249 ' +
		'(next). This tag does not indicate the copyright status of the attached work. A normal copyright tag is ' +
		'still required. See Commons:Licensing.' ), [] );
	// The copyrighted mark beside a bare name is what the software sets.
	assert.deepStrictEqual( pd( { Copyright: 'FREDDIE EVERETT', Copyrighted: 'True' } ), [] );
	assert.deepStrictEqual( summary( pd( { Copyright: '© 2026 Somebody', Copyrighted: 'True' } ) ),
		[ 'file:Copyright', 'file:Copyrighted' ] );
	// What does claim something is still raised.
	assert.deepStrictEqual( summary( pd( { Copyright: 'Copyright 2024 John Smith' } ) ), [ 'file:Copyright' ] );
	assert.deepStrictEqual( summary( pd( { Copyright: '© John Smith' } ) ), [ 'file:Copyright' ] );
	assert.deepStrictEqual( summary( pd( { Copyright: 'John Smith, all rights reserved' } ) ), [ 'file:Copyright' ] );
	assert.deepStrictEqual( summary( pd( {}, 'Credit & Copyright: Jane Doe' ) ), [ 'page:Credit' ] );
	// Terms of use that are not a government's courtesy text are still raised.
	assert.deepStrictEqual( summary( pd( { UsageTerms: 'You may not use, reuse, edit without express permission of copyright owner' } ) ),
		[ 'file:UsageTerms' ] );
} );

console.log( '\n' + pass + ' assertion groups passed' );
