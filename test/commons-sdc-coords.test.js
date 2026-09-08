/**
 * Tests for commons-sdc-coords.js.
 *
 * The dangerous function here is parseLocation. Everything else reports; this
 * one produces a number that a later click writes to the wiki, and the way it
 * can be wrong is not by failing but by succeeding on the wrong reading. A
 * template written in degrees and minutes, read as decimal, gives a coordinate
 * that looks entirely reasonable and is in another country.
 */
'use strict';
var assert = require( 'assert' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'commons-sdc-coords.js' ) );

var pass = 0;
function t( name, fn ) {
	fn();
	pass++;
	console.log( '  ok  ' + name );
}

var CAMERA = [ 'location', 'location dec' ];
var OBJECT = [ 'object location', 'object location dec' ];

/* --------------------------------------------------------- parseLocation */

t( 'reads the positional decimal form, which is 97 per cent of them', function () {
	// Real wikitext from Category:Pages with local camera coordinates and
	// mismatching SDC coordinates.
	var got = lib.parseLocation( '{{Location|42.91243197491601|72.7194743189074|0.0}}', CAMERA );
	assert.equal( got.lat, 42.91243197491601 );
	assert.equal( got.lon, 72.7194743189074 );
} );

t( 'reads it with a trailing region or source parameter', function () {
	var got = lib.parseLocation( '{{Location|55.27089|14.75584|source:Panoramio}}', CAMERA );
	assert.equal( got.lat, 55.27089 );
	assert.equal( got.lon, 14.75584 );
} );

t( 'reads the dec variant of the name', function () {
	var got = lib.parseLocation( '{{Location dec|53.81159|-2.63340|region:GB_heading:315}}', CAMERA );
	assert.equal( got.lon, -2.6334 );
} );

t( 'reads named lat and lon parameters', function () {
	var got = lib.parseLocation(
		'{{Object location|lat=37.77489152722613|lon=140.9749747745043}}', OBJECT );
	assert.equal( got.lat, 37.77489152722613 );
	assert.equal( got.lon, 140.9749747745043 );
} );

t( 'REFUSES degrees, minutes and seconds instead of misreading it', function () {
	// This is the one that matters. Read as decimal it gives 42, 54, which is
	// a plausible looking coordinate several hundred kilometres away, and a
	// tool that writes that silently is worse than no tool at all.
	var got = lib.parseLocation( '{{Location|42|54|44.7|N|72|43|10.1|E}}', CAMERA );
	assert.equal( got.dms, true );
	assert.equal( got.lat, undefined );
} );

t( 'a camera template is not an object template', function () {
	var wt = '{{Object location|35.269781|136.2487487}}';
	assert.equal( lib.parseLocation( wt, CAMERA ), null );
	assert.equal( lib.parseLocation( wt, OBJECT ).lat, 35.269781 );
} );

t( 'nothing at all is null, which is not the same as unreadable', function () {
	assert.equal( lib.parseLocation( 'A file with no coordinates.', CAMERA ), null );
	assert.equal( lib.parseLocation( '', CAMERA ), null );
} );

t( 'a value outside the earth is not a rounded coordinate', function () {
	// 999 is a field holding something that is not a latitude.
	assert.equal( lib.parseLocation( '{{Location|999|12.5}}', CAMERA ), null );
	assert.equal( lib.parseLocation( '{{Location|45.1|200.4}}', CAMERA ), null );
} );

/* -------------------------------------------------------------- haversine */

t( 'the distance is right at a scale a reader can check', function () {
	// One degree of latitude is about 111 km anywhere on earth.
	var d = lib.haversine( 0, 0, 1, 0 );
	assert.ok( Math.abs( d - 111195 ) < 200, String( d ) );
} );

t( 'the same point twice is zero', function () {
	assert.equal( Math.round( lib.haversine( 42.9, 72.7, 42.9, 72.7 ) ), 0 );
} );

t( 'the real sample from the category comes out at the measured distance', function () {
	// File:"Almaty"ensiklopediasy,1983 jylgy basylym.jpg, read live on
	// 7 September 2026: wikitext 42.91243197491601, 72.7194743189074 against
	// P1259 42.912517, 72.720123.
	var d = lib.haversine( 42.91243197491601, 72.7194743189074, 42.912517, 72.720123 );
	assert.ok( d > 40 && d < 80, 'about 55 metres, got ' + d );
} );

/* ---------------------------------------------------------- formatDistance */

t( 'metres below a kilometre, kilometres above it', function () {
	assert.equal( lib.formatDistance( 55.4 ), '55 m' );
	assert.equal( lib.formatDistance( 999 ), '999 m' );
	assert.equal( lib.formatDistance( 2515 ), '2.5 km' );
	assert.equal( lib.formatDistance( 14752 ), '15 km' );
} );

/* ---------------------------------------------------------------- sdcCoord */

t( 'reads the statement with its guid and rank', function () {
	var entity = { statements: { P1259: [ {
		id: 'M130591895$24D19A37-3E0B-4CDD-B6A4-59BFE4E07D1F',
		rank: 'normal',
		mainsnak: { snaktype: 'value', datavalue: {
			type: 'globecoordinate',
			value: { latitude: 42.912517, longitude: 72.720123, precision: 1e-6 } } }
	} ] } };
	var got = lib.sdcCoord( entity, 'P1259' );
	assert.equal( got.lat, 42.912517 );
	assert.ok( /^M130591895\$/.test( got.guid ), 'the guid is what wbremoveclaims needs' );
	assert.equal( got.extra, 0 );
} );

t( 'a novalue or somevalue statement is not a coordinate', function () {
	var entity = { statements: { P1259: [
		{ id: 'X', mainsnak: { snaktype: 'novalue' } }
	] } };
	assert.equal( lib.sdcCoord( entity, 'P1259' ), null );
} );

t( 'a second statement on the property is counted, not hidden', function () {
	var one = { mainsnak: { snaktype: 'value', datavalue: { value: { latitude: 1, longitude: 2 } } }, id: 'A' };
	var two = { mainsnak: { snaktype: 'value', datavalue: { value: { latitude: 3, longitude: 4 } } }, id: 'B' };
	assert.equal( lib.sdcCoord( { statements: { P1259: [ one, two ] } }, 'P1259' ).extra, 1 );
} );

t( 'an entity with no claims at all is null, not an exception', function () {
	assert.equal( lib.sdcCoord( {}, 'P1259' ), null );
	assert.equal( lib.sdcCoord( null, 'P1259' ), null );
} );


/* -------------------------------------------------------------- exifCoord */

t( 'reads the camera GPS with its hemisphere', function () {
	var meta = [
		{ name: 'Make', value: 'NIKON CORPORATION' },
		{ name: 'ExposureTime', value: '1/250' },
		{ name: 'GPSLatitude', value: 41.3851 },
		{ name: 'GPSLatitudeRef', value: 'N' },
		{ name: 'GPSLongitude', value: 2.1734 },
		{ name: 'GPSLongitudeRef', value: 'E' }
	];
	assert.deepEqual( lib.exifCoord( meta ), { lat: 41.3851, lon: 2.1734 } );
} );

t( 'the reference field carries the sign, and losing it moves the hemisphere', function () {
	// Latitude 41 with a southern reference is minus 41. Read without the
	// reference it lands in Catalonia instead of Argentina.
	var meta = [
		{ name: 'Model', value: 'Redmi Note 7' },
		{ name: 'FNumber', value: 1.8 },
		{ name: 'GPSLatitude', value: 41.3851 },
		{ name: 'GPSLatitudeRef', value: 'S' },
		{ name: 'GPSLongitude', value: 2.1734 },
		{ name: 'GPSLongitudeRef', value: 'W' }
	];
	assert.deepEqual( lib.exifCoord( meta ), { lat: -41.3851, lon: -2.1734 } );
} );

t( 'a camera that never got a fix writes null island, which is not a location', function () {
	assert.equal( lib.exifCoord( [
		{ name: 'Make', value: 'NIKON' }, { name: 'FNumber', value: 4 },
		{ name: 'GPSLatitude', value: 0 }, { name: 'GPSLongitude', value: 0 } ] ), null );
} );

t( 'no GPS at all is null', function () {
	assert.equal( lib.exifCoord( [ { name: 'Make', value: 'NIKON' } ] ), null );
	assert.equal( lib.exifCoord( [] ), null );
	assert.equal( lib.exifCoord( null ), null );
} );

/* -------------------------------------------------------------- exifBacks */

t( 'the camera settles it, and on the real sample it backs the wikitext', function () {
	// Measured live on 7 September 2026 over 40 files of the mismatching
	// category: 27 carried GPS, and in all 27 it decided. Here is the shape
	// they all had, EXIF within tens of metres of the wikitext and kilometres
	// from the structured data.
	var got = lib.exifBacks(
		{ lat: 41.38510, lon: 2.17340 },
		{ lat: 41.38520, lon: 2.17350 },
		{ lat: 41.40800, lon: 2.19900 } );
	assert.equal( got.backs, 'wikitext' );
	assert.ok( got.toLocal < 50 );
	assert.ok( got.toSdc > 2000 );
} );

t( 'it backs the structured data when that is the near one', function () {
	var got = lib.exifBacks(
		{ lat: 41.40800, lon: 2.19900 },
		{ lat: 41.38520, lon: 2.17350 },
		{ lat: 41.40801, lon: 2.19901 } );
	assert.equal( got.backs, 'sdc' );
} );

t( 'when it is equally far from both it says nothing rather than picking', function () {
	// Halfway between the two, which is the case where the camera has no
	// opinion worth printing.
	var got = lib.exifBacks(
		{ lat: 41.39660, lon: 2.18620 },
		{ lat: 41.38520, lon: 2.17350 },
		{ lat: 41.40800, lon: 2.19900 } );
	assert.equal( got.backs, null );
} );

t( 'with no EXIF, or with only one written side, there is nothing to arbitrate', function () {
	assert.equal( lib.exifBacks( null, { lat: 1, lon: 2 }, { lat: 3, lon: 4 } ), null );
	assert.equal( lib.exifBacks( { lat: 1, lon: 2 }, null, { lat: 3, lon: 4 } ), null );
	assert.equal( lib.exifBacks( { lat: 1, lon: 2 }, { lat: 3, lon: 4 }, null ), null );
} );

t( 'it refuses to arbitrate a template it could not read', function () {
	assert.equal( lib.exifBacks( { lat: 1, lon: 2 }, { dms: true }, { lat: 3, lon: 4 } ), null );
} );

/* ----------------------------------------------------------------- verdict */

t( 'says nothing when there is nothing to say', function () {
	assert.equal( lib.verdict( null, null ).state, 'none' );
} );

t( 'agreement is silence, not a panel', function () {
	var p = { lat: 42.9, lon: 72.7 };
	assert.equal( lib.verdict( p, { lat: 42.9, lon: 72.7 } ).state, 'agree' );
} );

t( 'a real disagreement is reported with its distance', function () {
	var v = lib.verdict( { lat: 42.91243, lon: 72.71947 }, { lat: 42.912517, lon: 72.720123 } );
	assert.equal( v.state, 'differ' );
	assert.ok( v.distance > 40 && v.distance < 80 );
} );

t( 'one side missing is its own answer', function () {
	assert.equal( lib.verdict( { lat: 1, lon: 2 }, null ).state, 'missing-sdc' );
	assert.equal( lib.verdict( null, { lat: 1, lon: 2 } ).state, 'missing-wikitext' );
} );

t( 'degrees and minutes are reported and never compared', function () {
	assert.equal( lib.verdict( { dms: true }, { lat: 1, lon: 2 } ).state, 'dms' );
} );

/* ----------------------------------------------------------------- mediaId */

t( 'the media id is the page id with an M', function () {
	assert.equal( lib.mediaId( 130591895 ), 'M130591895' );
} );


/* --------------------------------------------------------------- classify */

t( 'GPS with no camera behind it is not evidence', function () {
	// A scan of an 1898 postcard carrying a coordinate is not a camera saying
	// where it stood. File:00484-Niederwartha-1898-Villa Elise had GPS, no
	// Make, no Model and no exposure fields at all, and its GPS was the exact
	// value a bot had already written into the structured data.
	assert.equal( lib.exifCoord( [
		{ name: 'GPSLatitude', value: 51.093333 },
		{ name: 'GPSLongitude', value: 13.603611 } ] ), null );
	assert.deepEqual( lib.exifCoord( [
		{ name: 'Make', value: 'NIKON CORPORATION' },
		{ name: 'FNumber', value: 4 },
		{ name: 'GPSLatitude', value: 19.301388 },
		{ name: 'GPSLongitude', value: 99.187665 },
		{ name: 'GPSLongitudeRef', value: 'W' } ] ),
	{ lat: 19.301388, lon: -99.187665 } );
} );

t( 'the two directions are not symmetric, and only one is actionable', function () {
	// Structured data P1259 is written FROM the EXIF by bots, so "the EXIF
	// agrees with the structured data" is the same number read twice and
	// really means a human moved the wikitext deliberately. Acting on it would
	// undo their correction, so it is not actionable.
	var far = { lat: 41.40800, lon: 2.19900 },
		near = { lat: 41.38520, lon: 2.17350 };
	assert.equal( lib.classify( near, far, { lat: 41.38510, lon: 2.17340 } ), 'wikitext' );
	assert.equal( lib.classify( near, far, { lat: 41.40801, lon: 2.19901 } ), 'undecided',
		'the EXIF agreeing with the structured data is circular, not evidence' );
} );

t( 'the batch follows the evidence and not the policy', function () {
	// Across 200 files of the mismatching category the EXIF backed the
	// wikitext 80 times and the structured data 26. A batch that assumed the
	// wikitext always wins would have written a wrong coordinate on close to a
	// quarter of what it touched.
	var far = { lat: 41.40800, lon: 2.19900 },
		near = { lat: 41.38520, lon: 2.17350 };
	assert.equal( lib.classify( near, far, { lat: 41.38510, lon: 2.17340 } ), 'wikitext' );
} );

t( 'no evidence means no action, which is 44 per cent of the category', function () {
	assert.equal( lib.classify( { lat: 1, lon: 2 }, { lat: 3, lon: 4 }, null ), 'undecided' );
	assert.equal( lib.classify(
		{ lat: 41.38520, lon: 2.17350 },
		{ lat: 41.40800, lon: 2.19900 },
		{ lat: 41.39660, lon: 2.18620 } ), 'undecided' );
} );

/* -------------------------------------------------------- replaceLocation */

t( 'swaps the two numbers and leaves the rest of the page byte for byte', function () {
	var before = '== {{int:filedesc}} ==\n' +
		'{{Location|49.190852|23.399872|region:UA_heading:180}}\n' +
		'{{Information|description=A hill}}\n[[Category:Something]]';
	var after = lib.replaceLocation( before, [ 'location' ], 49.112707, 23.235954 );
	assert.ok( after.indexOf( '{{Location|49.112707|23.235954|region:UA_heading:180}}' ) !== -1,
		'the heading and the region ride along untouched' );
	assert.equal( after.replace( '49.112707', '49.190852' ).replace( '23.235954', '23.399872' ), before,
		'and nothing else on the page moved' );
} );

t( 'rewrites named parameters in place', function () {
	assert.equal(
		lib.replaceLocation( '{{Object location|lat=37.7|lon=140.9}}', [ 'object location' ], 1.5, 2.5 ),
		'{{Object location|lat=1.5|lon=2.5}}' );
} );

t( 'REFUSES to rewrite degrees, minutes and seconds', function () {
	// Writing a decimal pair over a DMS template would silently move the file
	// to another country, so it does nothing at all instead.
	assert.equal( lib.replaceLocation( '{{Location|42|54|44.7|N|72|43|10.1|E}}', [ 'location' ], 1, 2 ), null );
} );

t( 'a page without the template is left alone', function () {
	assert.equal( lib.replaceLocation( 'No coordinates here.', [ 'location' ], 1, 2 ), null );
} );

t( 'the numbers are written plainly, never in exponential form', function () {
	var out = lib.replaceLocation( '{{Location|1|2}}', [ 'location' ], 0.0000005, -0.0000004 );
	assert.ok( out.indexOf( 'e-' ) === -1, out );
} );

t( 'a camera template is not rewritten by an object request', function () {
	assert.equal( lib.replaceLocation( '{{Location|1|2}}', [ 'object location' ], 3, 4 ), null );
} );


/* ----------------------------------------------------------------- rowFor */

// A row that cannot be written must never reach the table, because every row
// in the table arrives ticked. When the walk stopped routing the agreeing ones
// away, a run of them came back saying "the batch does not rewrite wikitext".

function page( wikitext, exif ) {
	return {
		title: 'File:X.jpg', pageid: 7,
		revisions: [ { slots: { main: { content: wikitext } } } ],
		imageinfo: [ { metadata: exif || [] } ]
	};
}

function entity( lat, lon ) {
	return { lastrevid: 9, statements: { P1259: [ {
		id: 'g', rank: 'normal',
		mainsnak: { snaktype: 'value', datavalue: { value: { latitude: lat, longitude: lon } } }
	} ] } };
}

function camera( lat, lon ) {
	return [
		{ name: 'Make', value: 'NIKON CORPORATION' },
		{ name: 'Model', value: 'NIKON D750' },
		{ name: 'FNumber', value: '8' },
		{ name: 'GPSLatitude', value: String( lat ) },
		{ name: 'GPSLatitudeRef', value: 'N' },
		{ name: 'GPSLongitude', value: String( lon ) },
		{ name: 'GPSLongitudeRef', value: 'E' }
	];
}

t( 'both sides agreeing is a stale index, not a row to write', function () {
	var r = lib.rowFor( page( '{{Location|41.3851|2.1734}}' ), entity( 41.3851, 2.1734 ) );
	assert.equal( r.stale, true );
	assert.equal( r.backs, undefined, 'nothing about it is writable' );
} );

t( 'the camera backing the wikitext is the one writable row', function () {
	var r = lib.rowFor(
		page( '{{Location|41.3851|2.1734}}', camera( 41.3851, 2.1734 ) ),
		entity( 41.40801, 2.19901 ) );
	assert.equal( r.stale, undefined );
	assert.equal( r.backs, 'wikitext' );
} );

t( 'no camera GPS leaves the row undecided, never writable', function () {
	var r = lib.rowFor( page( '{{Location|41.3851|2.1734}}' ), entity( 41.40801, 2.19901 ) );
	assert.equal( r.backs, 'undecided' );
} );

t( 'no coordinate on either side is not a row at all', function () {
	assert.equal( lib.rowFor( page( 'no template here' ), {} ), null );
} );

/* ------------------------------------------------------------ the cursor */

// The continuation token is not opaque, it is file|hex of the uppercased
// sortkey|pageid, and the API accepts one built by hand: file|hex("MADRID")|0
// lands on Madrid (2 de 2).jpg. That is why a run can be stopped and picked up
// a day later, and why the token can be checked before it is sent. politeGet
// retries maxlag and 429 and rethrows everything else, badcontinue included,
// so a corrupted one would kill every future run over that category.

var REAL = 'file|274144414d20414e442045564527|149808686';

t( 'a real token passes', function () {
	assert.equal( lib.goodToken( REAL ), true );
} );

t( 'rubbish in the saved place does not reach the API', function () {
	assert.equal( lib.goodToken( 'garbage' ), false );
	assert.equal( lib.goodToken( 'file|274144|' ), false );
	assert.equal( lib.goodToken( 'file|zzzz|1' ), false, 'not hex' );
	assert.equal( lib.goodToken( '1788820000|149808686' ), false, 'a timestamp token, wrong sort' );
	assert.equal( lib.goodToken( null ), false );
	assert.equal( lib.goodToken( { cont: REAL } ), false );
} );

t( 'a subcat or page token is still a token', function () {
	assert.equal( lib.goodToken( 'page|4142|7' ), true );
	assert.equal( lib.goodToken( 'subcat|4142|7' ), true );
} );

t( 'the hex compares as a string the way the sortkey compares as bytes', function () {
	// M sorts before Z, and the hex of their uppercased sortkeys does too.
	assert.ok( lib.tokenHex( 'file|4d41445249|1' ) < lib.tokenHex( 'file|5a5552494348|1' ) );
	assert.equal( lib.tokenHex( 'file|4D41|9' ), '4d41', 'case folded, the API takes either' );
	assert.equal( lib.tokenHex( 'nonsense' ), '' );
} );

/* --------------------------------------------------- source:exif is not a witness */

// File:Venezia- Piazza San Marco - 50337056581.jpg. The uploader removed the
// EXIF claim by hand in 2020, set the right one and marked the page "bad
// location". Rkieferbot put the EXIF back into the wikitext in 2025, its
// summary reading "Bot: Inserted location tag from EXIF". The old rule then
// read the wikitext and the EXIF agreeing and overwrote the correction with a
// point 474 metres away.

var VENICE = '{{location|45.438032|12.335970|source:exif}}';

t( 'a template that says it came from the EXIF is marked as such', function () {
	var got = lib.parseLocation( VENICE, CAMERA );
	assert.equal( got.lat, 45.438032 );
	assert.equal( got.fromExif, true );
	assert.equal( lib.parseLocation( '{{location|45.438032|12.335970}}', CAMERA ).fromExif, false );
	assert.equal( lib.parseLocation( '{{location|1|2|source:Panoramio}}', CAMERA ).fromExif, false );
} );

t( 'the EXIF cannot back a wikitext that was copied from the EXIF', function () {
	var local = lib.parseLocation( VENICE, CAMERA ),
		sdc = { lat: 45.434294444444, lon: 12.338886111111 },
		exif = { lat: 45.43803213333333, lon: 12.3359701 };
	assert.equal( lib.classify( local, sdc, exif ), 'undecided',
		'two readings of one number are not two witnesses' );
	// Without the marker the same numbers are still actionable, so the guard
	// is the marker and not the distance.
	assert.equal( lib.classify( lib.parseLocation( '{{location|45.438032|12.335970}}', CAMERA ),
		sdc, exif ), 'wikitext' );
} );

t( 'a file whose wikitext came from the EXIF never reaches the table', function () {
	var p = page( VENICE, camera( 45.43803213333333, 12.3359701 ) );
	assert.equal( lib.rowFor( p, entity( 45.434294444444, 12.338886111111 ) ).backs, 'undecided' );
} );

/* ------------------------------------------------ EXIF that is not a reading */

function gps( lat, lon ) {
	return [
		{ name: 'Make', value: 'Canon' }, { name: 'Model', value: 'Canon EOS R5' },
		{ name: 'FNumber', value: '8' },
		{ name: 'GPSLatitude', value: String( lat ) },
		{ name: 'GPSLongitude', value: String( lon ) }
	];
}

t( 'a camera with no fix writes the pole or the null island, not nothing', function () {
	assert.equal( lib.exifCoord( gps( 90, 0 ) ), null,
		'File:16-09-02-Wahlkampfabschluss in Warnemuende-RR2 4842.jpg carries exactly this' );
	assert.equal( lib.exifCoord( gps( -90, 0 ) ), null );
	assert.equal( lib.exifCoord( gps( 0, 0 ) ), null );
	assert.ok( lib.exifCoord( gps( 52.5878, 13.30176 ) ), 'a real reading still passes' );
} );

t( 'latitude and longitude the wrong way round, when the other side says so', function () {
	// File:Borsigwalde Klinnerweg-001.JPG. The EXIF reads 13.30, 52.58 and the
	// file is in Berlin at 52.58, 13.30, which the statement already said.
	var berlin = { lat: 52.58780, lon: 13.30176 };
	assert.equal( lib.exifCoord( gps( 13.301763, 52.587802 ), berlin ), null );
	// The same EXIF with no statement to compare against is still read, since
	// a swap cannot be told from a real pair on its own.
	assert.ok( lib.exifCoord( gps( 13.301763, 52.587802 ) ) );
	// And a genuine reading is not thrown away by the check.
	assert.ok( lib.exifCoord( gps( 52.587802, 13.301763 ), berlin ) );
} );

console.log( '\n' + pass + ' passed' );
