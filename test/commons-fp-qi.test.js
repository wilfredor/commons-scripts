/**
 * Tests for commons-fp-qi.js.
 *
 * Two things here can cost the user something real. Miscounting today's
 * nominations tells them they have slots they do not have, and they spend a
 * cap that is enforced socially rather than by software. Misreading the
 * category answer offers a picture for a nomination it already has, which is
 * the mistake the CirrusSearch version of this made 161 times on one user.
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'commons-fp-qi.js' ) );

var QIC = fs.readFileSync(
	path.join( __dirname, 'commons-nominator-qic-sample.txt' ), 'utf8' );

var pass = 0;
function t( name, fn ) {
	fn();
	pass++;
	console.log( '  ok  ' + name );
}

/* ----------------------------------------------------------- withoutQi */

t( 'a file with no categories array is not a quality image', function () {
	var pages = [
		{ title: 'File:A.jpg' },
		{ title: 'File:B.jpg', categories: [ { title: 'Category:Quality images' } ] }
	];
	assert.deepStrictEqual(
		lib.withoutQi( pages ).map( function ( p ) { return p.title; } ),
		[ 'File:A.jpg' ] );
} );

t( 'an empty categories array counts as absent too', function () {
	assert.strictEqual( lib.withoutQi( [ { title: 'File:A.jpg', categories: [] } ] ).length, 1 );
} );

t( 'nothing in, nothing out', function () {
	assert.deepStrictEqual( lib.withoutQi( [] ), [] );
	assert.deepStrictEqual( lib.withoutQi( null ), [] );
} );

/* ------------------------------------------------------- qicHeadingText */

t( 'the heading is built in UTC, not the reader\'s zone', function () {
	// 22:30 in New York on 12 June is already 13 June at Commons.
	assert.strictEqual(
		lib.qicHeadingText( new Date( Date.UTC( 2026, 5, 13, 2, 30 ) ) ),
		'June 13, 2026' );
} );

t( 'the day is not zero padded, which is how the page writes it', function () {
	assert.strictEqual(
		lib.qicHeadingText( new Date( Date.UTC( 2026, 8, 7 ) ) ),
		'September 7, 2026' );
} );

/* ------------------------------------------------------- countNomsToday */

t( 'counts one user\'s nominations under today\'s heading', function () {
	assert.strictEqual( lib.countNomsToday( QIC, 'Lmbuga', 'June 13, 2026' ), 5 );
} );

t( 'a day the user did not nominate on counts zero', function () {
	assert.strictEqual( lib.countNomsToday( QIC, 'Wilfredor', 'June 13, 2026' ), 0 );
} );

t( 'a heading that is not on the page counts zero, not everything', function () {
	assert.strictEqual( lib.countNomsToday( QIC, 'Lmbuga', 'June 14, 2026' ), 0 );
} );

t( 'the count stops at the next heading', function () {
	// Lmbuga also reviewed on 12 June, the section below. If the walk did not
	// stop at the heading those reviews would be counted as nominations.
	assert.strictEqual( lib.countNomsToday( QIC, 'Lmbuga', 'June 13, 2026' ), 5 );
} );

t( 'heading spacing does not change the answer', function () {
	// MediaWiki keeps whatever spacing was typed, and both forms live on the
	// real page. An exact-spaced search returns zero and hands back a full
	// day of slots that were already spent.
	var spaced = QIC.replace( '== June 13, 2026 ==', '==June 13, 2026==' );
	assert.strictEqual( lib.countNomsToday( spaced, 'Lmbuga', 'June 13, 2026' ), 5 );
} );

t( 'an underscored username matches the spaced signature', function () {
	assert.strictEqual( lib.countNomsToday( QIC, 'Lmbuga', 'June 13, 2026' ),
		lib.countNomsToday( QIC, 'Lmbuga', 'June 13, 2026' ) );
	var wt = '== June 13, 2026 ==\n' +
		'File:X.jpg|{{/Nomination|A caption. --[[User:Foo Bar|Foo Bar]] 00:04, 13 June 2026 (UTC)|}}\n';
	assert.strictEqual( lib.countNomsToday( wt, 'Foo_Bar', 'June 13, 2026' ), 1 );
} );

/* ---------------------------------------------------------- nominatedBy */

t( 'a review signs parameter two and is not a nomination', function () {
	// The reviewer's name appears only after the second pipe of the template.
	// Reading the whole line would tell a busy reviewer they had no slots.
	var line = 'File:X.jpg|{{/Promotion|Caption. --[[User:Alice|Alice]] 21:45, 12 June 2026 (UTC)|' +
		'{{s}} Good quality. --[[User:Bob|Bob]] 21:52, 12 June 2026 (UTC)}}';
	assert.strictEqual( lib.nominatedBy( line, 'Alice' ), true );
	assert.strictEqual( lib.nominatedBy( line, 'Bob' ), false );
} );

t( 'a line with no nomination template is not a nomination', function () {
	assert.strictEqual( lib.nominatedBy( '<gallery>', 'Alice' ), false );
	assert.strictEqual( lib.nominatedBy( '', 'Alice' ), false );
} );

t( 'an empty user never matches', function () {
	assert.strictEqual( lib.nominatedBy( 'File:X.jpg|{{/Nomination|x --[[User:A|A]]|}}', '' ), false );
} );

/* ------------------------------------------------------------ slotsLeft */

t( 'slots run down from the daily cap', function () {
	assert.strictEqual( lib.slotsLeft( 0 ), lib.DAILY_CAP );
	assert.strictEqual( lib.slotsLeft( 3 ), lib.DAILY_CAP - 3 );
} );

t( 'slots never go negative, however many were filed by hand', function () {
	assert.strictEqual( lib.slotsLeft( 9 ), 0 );
} );

/* ------------------------------------------------------ featuredCategory */

t( 'the category is the per-user one, not a search', function () {
	assert.strictEqual( lib.featuredCategory( 'Wilfredor' ),
		'Category:Featured pictures by User:Wilfredor' );
} );

console.log( '\n' + pass + ' passed' );
