/*
 * Tests for the router's panel page: how it reads the sweep's log, says it in
 * another language, and works out when the next run falls.
 * Run: node test/router-panel.test.js
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var ROUTER = path.join( __dirname, '..', 'router' );
var view = require( path.join( ROUTER, 'gl-sdk4-ui-commonssweep.common.js' ) );
var P = view.parts_;
var source = fs.readFileSync( path.join( ROUTER, 'gl-sdk4-ui-commonssweep.common.js' ), 'utf8' );

function texts( lang ) {
	return JSON.parse( fs.readFileSync( path.join( ROUTER, 'i18n', 'gl-sdk4-ui-commonssweep.' + lang + '.json' ), 'utf8' ) ).commonssweep;
}
var en = texts( 'en' );
function t( key, values ) {
	assert.ok( en[ key ], 'no text for ' + key );
	return en[ key ].replace( /\{(\w+)\}/g, function ( all, name ) {
		assert.ok( values && name in values, key + ' lacks ' + name );
		return values[ name ];
	} );
}
function flat( line ) {
	return P.said( line, t ).map( function ( x ) {
		return x.title ? '<' + x.title + '>' : x;
	} ).join( '' );
}

// Lines as the sweep writes them, and as the page says them.
[
	[ 'FPC: 1 cerrada, 0 confirmadas, 2 archivadas (ensayo).', 'FPC: 1 closed, 0 confirmed, 2 archived' ],
	[ 'FPC: 2 cerradas, 0 confirmadas, 1 archivada, 1 con error, 3 para revisar (detenido).',
		'FPC: 2 closed, 0 confirmed, 1 archived, 1 failed, 3 to check by hand (stopped)' ],
	[ 'QI: 5 nominadas (ensayo).', 'QI: 5 nominated' ],
	[ 'VI: 1 nominada, 1 archivo salió de la cola.', 'VI: 1 nominated, 1 taken out of the queue' ],
	[ 'Categorías: QI 5 (+1 ya estaban), FP 1.', 'Your categories: QI 5 (+1 there already), FP 1' ],
	[ 'Cola FP: 2 saldrían (ensayo).', 'FP queue: 2 already Featured, out of the queue' ],
	[ 'Cola FP: 1 archivo salió, ya son FP.', 'FP queue: 1 already Featured, out of the queue' ],
	[ 'Discusión: 1 aviso QI y 0 avisos FP por archivar (ensayo).', 'Notices archived from your talk page: QI 1, FP 0' ],
	[ 'Discusión: 1 aviso QI, 2 avisos FP y 1 aviso VI archivados.', 'Notices archived from your talk page: QI 1, FP 2, VI 1' ],
	[ 'Datos estructurados: QI 1, FP 0, VI 0.', 'Structured data added: QI 1, FP 0, VI 0' ],
	[ 'Informe: 10 cosas para mirar.', 'Things to look at: 10' ],
	[ 'Informe: nada que mirar.', 'Nothing to look at' ],
	[ 'File:A (b).jpg: QI rechazada: (o) Noise: sorry --X', '<File:A (b).jpg>: QI declined: (o) Noise: sorry --X' ],
	[ 'File:A.jpg: lleva {{Rename}}', '<File:A.jpg>: carries {{Rename}}' ],
	[ 'Category:C: categoría que no existe, en 1 foto (File:S (original raw).tif)',
		'<Category:C>: does not exist, on photos of yours: 1: <File:S (original raw).tif>' ],
	[ 'Category:Next FP Nominations by Example: FP: 2 puestos libres para nominar desde tu cola',
		'<Category:Next FP Nominations by Example>: Free places at Featured pictures for your queue: 2' ],
	[ 'Commons:Featured picture candidates/File:A.jpg: Cerrada (ensayo), no destacada',
		'<Commons:Featured picture candidates/File:A.jpg>: Closed, not featured' ],
	[ 'Commons:Featured picture candidates/File:A.jpg: Archivada, destacada; el archivado tuvo errores, FPCBot lo termina',
		'<Commons:Featured picture candidates/File:A.jpg>: Archived, featured; archiving had errors, FPCBot finishes it' ],
	[ 'File:A.jpg: Se nominaría a VI (ensayo), ámbito [[:Category:X (y)|The X]] (a place)', '<File:A.jpg>: Nominated for VI (The X (a place))' ],
	[ 'File:A.jpg: Ya es FP: saldría de la cola (ensayo)', '<File:A.jpg>: Out of the queue: already FP' ],
	[ 'File:A.jpg: Already nominated for VI: sale de la cola', '<File:A.jpg>: Out of the queue: Already nominated for VI' ],
	[ 'File:A.jpg: Se queda en la cola de VI: no scope', '<File:A.jpg>: Stays in the queue: no scope' ],
	[ 'File:A.jpg: Lleva QI + FP en una sola {{Assessments}}', '<File:A.jpg>: Marked as QI + FP on its page' ],
	[ 'File:A.jpg: Lleva la plantilla de QI', '<File:A.jpg>: Marked as QI on its page' ],
	[ 'FPC: 8 listas para cerrar o archivar, 43 siguen en votación o esperando a FPCBot, 1 necesita revisión a mano.',
		'FPC: 8 ready to close or archive, 43 still being voted on or waiting for FPCBot, 1 to check by hand' ],
	[ 'QI: hoy llevas 5 de 5 nominaciones; no queda ninguna.', 'QI: 5 of 5 nominations used today' ],
	[ 'VI: hoy llevas 0 de 2 y esta semana 3 de 10; 2 quedan hoy.', 'VI: 0 of 2 used today, 3 of 10 this week' ],
	[ 'Informe, subidas recientes: no se pudo leer (http)', 'Could not be read, Tags and missing categories on recent uploads: http' ],
	[ 'Category:Star Trek: Voyager: categoría que no existe, en 1 foto (File:A.jpg)',
		'<Category:Star Trek: Voyager>: does not exist, on photos of yours: 1: <File:A.jpg>' ],
	[ '2 archivos siguen en la cola de VI: detenido antes de sacarlos.', 'Files still in the queue, for the next run: 2' ],
	[ 'QI: no tienes categoría propia de este tipo; 2 avisos se quedan en tu discusión.',
		'QI: you have no category of this kind, so its notices stay on your talk page: 2' ],
	[ 'QI: la categoría elegida no existe (Category:Mine (2026)); 2 avisos se quedan en tu discusión.',
		'QI: the category chosen does not exist, so its notices stay on your talk page: 2. <Category:Mine (2026)>' ],
	// Not known: as it is.
	[ 'File:A.jpg: Algo nuevo: x', '<File:A.jpg>: Algo nuevo: x' ],
	[ 'stopped: sign-in refused', 'stopped: sign-in refused' ]
].forEach( function ( x ) {
	assert.strictEqual( flat( x[ 0 ] ), x[ 1 ] );
} );

// Every language has the same texts, with the same blanks, and every key the page names is there.
[ 'es', 'de', 'it', 'ja', 'zh-cn', 'zh-tw' ].forEach( function ( lang ) {
	var other = texts( lang );
	assert.deepStrictEqual( Object.keys( other ).sort(), Object.keys( en ).sort(), lang );
	Object.keys( en ).forEach( function ( k ) {
		var blanks = /\{\w+\}/g;
		assert.deepStrictEqual( ( other[ k ].match( blanks ) || [] ).sort(), ( en[ k ].match( blanks ) || [] ).sort(), lang + ' ' + k );
	} );
} );
( source.match( /[^$\w]t\('[a-z_0-9]+'[,)]/g ) || [] ).forEach( function ( c ) {
	var key = c.slice( 4, -2 );
	assert.ok( en[ key ], 'no text for ' + key );
} );

// The runs of a day, the last one first.
var D = '2026-12-25 ';
var runs = P.runsOf( [ D + "00:00:00 today's run planned for 11:28", D + "11:30:01 today's run, attempt 1 of 4",
	D + '11:30:03 signed in as Example', D + '11:30:09 ✓ File:A.jpg: Nominada a QI', D + '11:30:10 = QI: 1 nominada.',
	D + '11:30:11 finished', D + '11:30:12 exit 0', D + '19:00:00 signed in as Example, dry run, parts: qi',
	D + '19:00:05 = QI: 0 nominadas (ensayo).', D + '19:00:06 exit 2', D + '20:00:00 signed in as Example' ] );
assert.deepStrictEqual( runs.map( function ( r ) {
	return [ r.time, r.code, r.dry, r.lines.length ];
} ), [ [ '20:00', null, false, 0 ], [ '19:00', 2, true, 1 ], [ '11:30', 0, false, 2 ] ] );
// A dry run that never signed in, a real one cut with the power, and a message not sent, which goes
// with the run it was about.
assert.deepStrictEqual( P.runsOf( [ D + '10:00:00 starting', D + '10:00:01 signed in as Example', D + '10:00:02 ✓ File:A.jpg: Nominada a QI',
	D + '12:00:00 starting a dry run', D + '12:00:01 signed in as Example, dry run', D + '12:00:05 = x', D + '12:00:06 exit 0',
	D + '12:00:07 ⚠ aviso por ntfy no enviado: x', D + "13:00:00 today's run, attempt 1 of 4", D + '13:00:00 starting a dry run',
	D + '13:00:01 ✗ stopped: x', D + '13:00:02 exit 1' ] ).map( function ( r ) {
	return [ r.time, r.code, r.dry, r.lines.length ];
} ), [ [ '13:00', 1, true, 1 ], [ '12:00', 0, true, 2 ], [ '10:00', null, false, 1 ] ] );
// From before "starting" was written.
assert.deepStrictEqual( P.runsOf( [ D + '10:00:00 ✗ stopped: x', D + '10:00:01 exit 1' ] ),
	[ { time: '10:00', code: 1, dry: false, lines: [ { icon: '✗', text: 'stopped: x' } ] } ] );
assert.deepStrictEqual( P.runsOf( [ D + "00:00:00 today's run planned for 11:28" ] ), [] );

// The latest time, as run.sh works it out: 90 minutes before midnight UTC with 4 attempts.
var s = { window_from: '06:00', window_to: '21:00', tries: 4 };
assert.strictEqual( P.hhmm( P.latest( s, -300 ) ), '17:30' );
assert.strictEqual( P.hhmm( P.latest( s, -240 ) ), '18:30' );
assert.strictEqual( P.hhmm( P.latest( s, 60 ) ), '21:00' );
assert.strictEqual( P.hhmm( P.latest( { window_from: '18:00', window_to: '21:00', tries: 4 }, -300 ) ), '18:00' );
assert.strictEqual( P.hhmm( P.latest( { window_from: '20:00', window_to: '23:00', tries: 4 }, -300 ) ), '23:00' );

assert.deepStrictEqual( P.nextDay( '1234567', 7 ), { ahead: 1, day: 1 } );
assert.deepStrictEqual( P.nextDay( '15', 1 ), { ahead: 4, day: 5 } );
assert.deepStrictEqual( P.nextDay( '4', 4 ), { ahead: 7, day: 4 } );

assert.strictEqual( P.pageUrl( 'Commons:Featured picture candidates/File:É & b?.jpg' ),
	'https://commons.wikimedia.org/wiki/Commons:Featured_picture_candidates/File:%C3%89_%26_b%3F.jpg' );

// In Spanish, the sweep's own words, and still the links.
en = texts( 'es' );
assert.strictEqual( flat( 'FPC: 1 cerrada, 0 confirmadas, 2 archivadas (ensayo).' ), 'FPC: 1 cerrada, 0 confirmadas, 2 archivadas.' );
assert.strictEqual( flat( 'Category:C: categoría que no existe, en 1 foto (File:S.tif)' ), '<Category:C>: no existe, en fotos tuyas: 1: <File:S.tif>' );

// Every category field can hold any name Commons allows: the panel refuses accents and brackets in
// a setting that the validator does not list, and with it the whole save.
var fs = require( 'fs' ),
	path = require( 'path' ),
	router = path.join( __dirname, '..', 'router' ),
	fields = /local CATEGORIES = \{([^}]*)\}/.exec( fs.readFileSync( path.join( router, 'commonssweep.lua' ), 'utf8' ) )[ 1 ].match( /\w+/g ),
	validator = fs.readFileSync( path.join( router, 'commonssweep.validator.lua' ), 'utf8' );
assert.strictEqual( fields.length, 6 );
fields.forEach( function ( k ) {
	assert.ok( new RegExp( '\\b' + k + '\\s*=\\s*.\\^\\[\\^%c\\]-\\$' ).test( validator ), k + ' is not in the validator' );
} );

console.log( 'router-panel tests passed' );
