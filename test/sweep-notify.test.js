/*
 * Tests for tools/sweep-notify.js: what a run tells, when, and to whom,
 * against a server on this computer.
 * Run: node test/sweep-notify.test.js
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var http = require( 'http' );
var os = require( 'os' );
var path = require( 'path' );
var TOOL = path.join( __dirname, '..', 'tools', 'sweep-notify.js' );
var N = require( TOOL );
var execFile = require( 'child_process' ).execFile;

var T = '2026-12-25 10:00:00 ';
var LOG = [ T + 'signed in as Example', T + '✓ File:A.jpg: Nominada a QI', T + '⚠ File:B.jpg: Se queda',
	T + '👁 File:C.jpg: QI rechazada', T + '= QI: 1 nominada.', T + 'finished' ].join( '\n' ) + '\n';

var run = N.digest( LOG, 0 );
assert.deepStrictEqual( run, { status: 'ok', summary: [ 'QI: 1 nominada.' ],
	items: [ 'File:B.jpg: Se queda', 'File:C.jpg: QI rechazada' ], errors: [] } );
assert.strictEqual( N.worth( run, 'attention', [] ), true );
assert.strictEqual( N.worth( run, 'attention', run.items ), false );
assert.strictEqual( N.worth( run, 'always', run.items ), true );
assert.strictEqual( N.worth( run, 'errors', [] ), false );
assert.strictEqual( N.worth( N.digest( T + '✗ stopped: x\n', 1 ), 'errors', [] ), true );

[ 'https://example.org/x', 'http://192.168.8.5:8123/api/webhook/a', 'http://ha.lan/x' ].forEach( function ( a ) {
	assert.ok( N.address( a ) );
} );
[ 'http://example.org/x', 'http://192.168.8.5.example.org/', 'http://10.example.org/', 'file:///etc/passwd', 'nonsense' ]
	.forEach( function ( a ) {
		assert.throws( function () {
			N.address( a );
		} );
	} );

var many = N.digest( Array( 60 ).fill( 0 ).map( function ( x, i ) {
	return T + '👁 File:' + i + '.jpg: ' + 'á'.repeat( 300 );
} ).join( '\n' ), 0 );
N.worth( many, 'always', [] );
assert.ok( Array.from( N.body( many ) ).length <= 1800 );
assert.ok( many.shown.length > 3 && many.shown.length < 13 );
var wide = N.digest( many.items.map( function ( x, i ) {
	return T + '👁 ' + '写'.repeat( 190 ) + i;
} ).join( '\n' ), 0 );
N.worth( wide, 'always', [] );
assert.ok( Buffer.byteLength( N.body( wide ) ) <= 3900 );
// Told is what was shown; what goes away is forgotten, unless something was not read.
assert.deepStrictEqual( N.remember( many, [ 'gone' ], true ), many.shown );
assert.deepStrictEqual( N.remember( N.digest( '', 0 ), [ 'gone' ], false ), [] );
assert.deepStrictEqual( N.remember( N.digest( T + '⚠ Informe, QI: no se pudo leer (x)', 0 ), [ 'old' ], false ), [ 'old' ] );
assert.deepStrictEqual( N.remember( N.digest( '', 2 ), [ 'old' ], false ), [ 'old' ] );

var got = [], status = 200;
var server = http.createServer( function ( req, res ) {
	var body = '';
	req.on( 'data', function ( c ) {
		body += c;
	} ).on( 'end', function () {
		got.push( { url: req.url, auth: req.headers.authorization, body: JSON.parse( body ) } );
		res.statusCode = status;
		res.end( '{}' );
	} );
} );
var dir = fs.mkdtempSync( path.join( os.tmpdir(), 'notify-' ) );
function file( name ) {
	return path.join( dir, name );
}
function tool( args ) {
	return new Promise( function ( resolve ) {
		execFile( process.execPath, [ TOOL, '--connections', file( 'c' ) ].concat( args ), function ( err, out ) {
			resolve( out );
		} );
	} );
}
server.listen( 0, '127.0.0.1', function () {
	var base = 'http://127.0.0.1:' + server.address().port,
		day = [ '--log', file( 'log' ), '--from', '0', '--code', '0', '--told', file( 'told' ) ];
	fs.writeFileSync( file( 'log' ), LOG );
	fs.writeFileSync( file( 'c' ), JSON.stringify( { when: 'attention',
		ntfy: { on: true, server: base, topic: 'abc', token: 'SECRET' },
		webhook: { on: true, url: base + '/hook/SECRET' }, telegram: { on: false, token: 'x' } } ) );
	tool( day ).then( function ( out ) {
		assert.strictEqual( got.length, 2 );
		assert.ok( !/SECRET/.test( out ) );
		var ntfy = got.filter( function ( g ) {
				return g.url === '/';
			} )[ 0 ],
			hook = got.filter( function ( g ) {
				return g.url !== '/';
			} )[ 0 ];
		assert.strictEqual( ntfy.auth, 'Bearer SECRET' );
		assert.strictEqual( ntfy.body.topic, 'abc' );
		assert.deepStrictEqual( hook.body.new_items, run.items );
		// The same things tomorrow are not told again; a new one is, alone.
		return tool( day );
	} ).then( function () {
		assert.strictEqual( got.length, 2 );
		fs.appendFileSync( file( 'log' ), T + '👁 File:D.jpg: nuevo\n' );
		status = 500;
		return tool( day );
	} ).then( function ( out ) {
		// Not delivered anywhere: it stays to be told.
		assert.ok( /no enviado: HTTP 500/.test( out ) && !/SECRET/.test( out ) );
		status = 200;
		got.length = 0;
		return tool( day );
	} ).then( function () {
		assert.strictEqual( got.length, 2 );
		assert.ok( /File:D/.test( JSON.stringify( got ) ) );
		assert.deepStrictEqual( got.filter( function ( g ) {
			return g.body.new_items;
		} )[ 0 ].body.new_items, [ 'File:D.jpg: nuevo' ] );
		return tool( day.concat( [] ).map( function ( a, i ) {
			return day[ i - 1 ] === '--from' ? String( fs.statSync( file( 'log' ) ).size ) : a;
		} ) );
	} ).then( function () {
		// Nothing after the byte given: nothing of an earlier run is told.
		assert.strictEqual( got.length, 2 );
		return tool( [ '--test', 'telegram' ] );
	} ).then( function ( out ) {
		assert.deepStrictEqual( JSON.parse( out ), { ok: false, reason: 'there is no chat yet' } );
		return tool( [ '--test', 'webhook' ] );
	} ).then( function ( out ) {
		assert.deepStrictEqual( JSON.parse( out ), { ok: true } );
		console.log( '✅ ALL PASS' );
	} ).then( null, function ( err ) {
		console.error( err );
		process.exitCode = 1;
	} ).then( function () {
		server.close();
		fs.rmSync( dir, { recursive: true } );
	} );
} );
