/*
 * Unit tests for the pure helpers of commons-batch-uploader.js.
 * Run: node commons-batch-uploader.test.js
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var lib = require( path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ) );

var pass = 0;
function t( name, fn ) {
	fn();
	pass++;
	console.log( '  ok  ' + name );
}

/*
 * A group that has to wait for something.
 *
 * The storage layer is the one part of this file that cannot be read as text
 * and believed: it is IndexedDB requests, a promise chain and a queue that
 * runs a file at a time. Those groups are collected here and run after the
 * synchronous ones, in order, so the output still reads as one list.
 */
var later = [];
function ta( name, fn ) {
	later.push( { name: name, fn: fn } );
}

/* ------------------------------------------------------------ the anchors */

t( 'every anchor this file slices on still exists', function () {
	// Most tests here read the script as text and cut a region out of it by
	// name. When a rename or a deletion kills an anchor, indexOf returns -1,
	// and neither slice( -1, end ) nor slice( start, -1 ) throws: the first
	// reads the last character, the second reads to the end of the file. The
	// assertions then run against a tab, or against all 500 KB, and pass. Two
	// tests had been dead this way for weeks, one of them proved dead by
	// mutation: the menu could be left enabled over an empty list and the
	// suite stayed green.
	//
	// So the anchors are checked mechanically, here, once, for all of them.
	var self = fs.readFileSync( __filename, 'utf8' ),
		source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		missing = [],
		backwards = [],
		at = 0;
	function literalsIn( text ) {
		var found = [],
			re = /indexOf\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/g,
			m;
		while ( ( m = re.exec( text ) ) ) {
			// The needle as JavaScript will see it, not as it is typed, so
			// that a \\n in an anchor is a newline here too. Through JSON
			// rather than by hand, because doing it by hand is how the last
			// version of this check reported a false alarm.
			var json = m[ 1 ] === "'" ?
				m[ 2 ].replace( /\\'/g, "'" ).replace( /"/g, '\\"' ) : m[ 2 ];
			try {
				found.push( JSON.parse( '"' + json + '"' ) );
			} catch ( e ) {
				// An anchor this check cannot read is not an anchor it may
				// declare broken.
				continue;
			}
		}
		return found;
	}
	while ( ( at = self.indexOf( '.slice(', at ) ) !== -1 ) {
		// Up to the end of the statement, which is enough to hold both
		// arguments and not enough to reach the next call.
		var call = self.slice( at, at + 400 ),
			stop = call.indexOf( ');' ),
			args = literalsIn( stop === -1 ? call : call.slice( 0, stop ) ),
			line = self.slice( 0, at ).split( '\n' ).length,
			where = [];
		args.forEach( function ( needle ) {
			var found = source.indexOf( needle );
			if ( found === -1 ) {
				missing.push( 'line ' + line + ': ' + JSON.stringify( needle ) );
			}
			where.push( found );
		} );
		if ( where.length === 2 && where[ 0 ] !== -1 && where[ 1 ] !== -1 &&
			where[ 1 ] < where[ 0 ] ) {
			// The end anchor matched something before the start, which is how
			// a longer name beginning with a shorter one goes wrong:
			// indexOf( 'prototype.describe' ) finds describeTargets first.
			backwards.push( 'line ' + line + ': ' + JSON.stringify( args[ 0 ] ) +
				' .. ' + JSON.stringify( args[ 1 ] ) );
		}
		at += 7;
	}
	assert.deepStrictEqual( missing, [],
		'these anchors no longer exist in the script, so their slices are dead' );
	assert.deepStrictEqual( backwards, [],
		'these slices end before they begin, so they read nothing' );
} );

/* ------------------------------------------------------------ sanitizeTitle */

t( 'strips characters MediaWiki rejects in titles', function () {
	assert.strictEqual(
		lib.sanitizeTitle( 'Caracas [2026] #1 | test:shot.JPG' ),
		'Caracas 2026 1 test shot.jpg'
	);
} );

t( 'keeps the extension and lowercases it', function () {
	assert.strictEqual( lib.sanitizeTitle( 'Foo.JPEG' ), 'Foo.jpeg' );
} );

t( 'turns underscores into spaces, the way MediaWiki would', function () {
	assert.strictEqual( lib.sanitizeTitle( 'my_river_bank.jpg' ), 'my river bank.jpg' );
} );

t( 'caps the base name so the title stays under the 255-byte limit', function () {
	var long = new Array( 400 ).join( 'a' ) + '.jpg';
	assert.ok( lib.sanitizeTitle( long ).length <= 204 );
} );

t( 'leaves an extensionless name alone', function () {
	assert.strictEqual( lib.sanitizeTitle( 'README' ), 'README' );
} );

t( 'a question mark is a legal title character, so it stays in the name', function () {
	// Found 2026-10-16. The box went on showing the question mark while the
	// name stored and published lost it, so "Who'll Bell the Cat?.jpg"
	// reached Commons as "Who'll Bell the Cat.jpg" and nothing said so.
	assert.strictEqual( lib.sanitizeTitle( "Who'll Bell the Cat?.jpg" ),
		"Who'll Bell the Cat?.jpg", 'THE BUG' );
	assert.strictEqual( lib.titleProblem( "Who'll Bell the Cat?.jpg", [ 'jpg' ] ), null,
		'and nothing else here refuses it' );
	// What a title cannot hold still goes, and so do the colon and the slash.
	assert.strictEqual( lib.sanitizeTitle( 'Caracas [2026] #1 | test:shot?.JPG' ),
		'Caracas 2026 1 test shot?.jpg' );
	assert.strictEqual( lib.sanitizeTitle( 'AC/DC live?.jpg' ), 'AC DC live?.jpg' );
} );

/* ---------------------------------------------------------- parseCategories */

t( 'accepts bare names, piped lists and full wikitext links', function () {
	assert.deepStrictEqual(
		lib.parseCategories( 'Birds of Venezuela|[[Category:Caracas]]\nCategory:Rivers ' ),
		[ 'Birds of Venezuela', 'Caracas', 'Rivers' ]
	);
} );

t( 'drops empty fragments', function () {
	assert.deepStrictEqual( lib.parseCategories( '||  |\n' ), [] );
} );

/* ------------------------------------------------------------ buildWikitext */

t( 'emits an Information block, a license and the categories', function () {
	var text = lib.buildWikitext( { meta: {
		filename: 'Test.jpg',
		description: 'A river at dawn',
		lang: 'es',
		date: '2026-08-12',
		source: '{{own}}',
		author: '[[User:Wilfredor|Wilfredor]]',
		license: 'self|cc-by-sa-4.0',
		categories: [ 'Rivers', 'Venezuela' ]
	} } );
	assert.ok( text.indexOf( '{{Information' ) !== -1 );
	assert.ok( text.indexOf( '|description={{es|1=A river at dawn}}' ) !== -1 );
	assert.ok( text.indexOf( '{{self|cc-by-sa-4.0}}' ) !== -1 );
	assert.ok( text.indexOf( '[[Category:Rivers]]' ) !== -1 );
	assert.ok( text.indexOf( '[[Category:Venezuela]]' ) !== -1 );
	assert.ok( text.indexOf( '=={{int:license-header}}==' ) !== -1 );
} );

t( 'an empty Source box is own work only beside a licence that says so', function () {
	// Found 2026-10-16. Scans of a painting a century old, given the public
	// domain tag and the painter as their author, with the Source box left
	// empty, went out with source set to own work, so the page said the
	// uploader had made them, and the batch check called the batch ready.
	var own = '{' + '{own}}';
	function sourceOf( meta ) {
		return /\|source=([^\n]*)/.exec( lib.buildWikitext( { meta: meta } ) )[ 1 ];
	}
	function painting( license ) {
		return { template: 'Information', author: 'Arturo Michelena', source: '',
			descriptions: [ { lang: 'es', text: 'Pentesilea' } ], license: license,
			categories: [ 'Arturo Michelena' ] };
	}
	assert.deepStrictEqual( [ 'PD-old-100-expired', 'Cc-by-sa-4.0', 'PD-USGov' ]
		.map( function ( license ) {
			return sourceOf( painting( license ) );
		} ), [ '', '', '' ], 'THE BUG: each of these said own work' );
	// A self licence is own work by what it says, so the tag still stands in
	// for the empty box there, which is what new files and existing queues
	// have always published.
	assert.strictEqual( sourceOf( painting( 'self|cc-by-sa-4.0' ) ), own,
		'beside a self licence the empty box is still own work' );
	assert.strictEqual( sourceOf( { template: 'Information', source: ' ',
		license: lib.CUSTOM_LICENSE, licenseCustom: 'self|GFDL|cc-by-sa-4.0',
		descriptions: [ { lang: 'en', text: 'x' } ], categories: [] } ), own,
	'a self licence typed by hand counts, and a box of spaces is an empty box' );
	assert.strictEqual( sourceOf( { template: 'Information', source: 'Museo de Bellas Artes',
		license: 'PD-old-100-expired', descriptions: [ { lang: 'en', text: 'x' } ],
		categories: [] } ), 'Museo de Bellas Artes', 'what the box says is what goes' );
	// A template the form does not know still gets no made up source at all.
	assert.strictEqual( lib.buildWikitext( { meta: { template: 'Art photo', source: '',
		license: 'self|cc-by-sa-4.0', descriptions: [ { lang: 'en', text: 'x' } ],
		categories: [] } } ).indexOf( '|source=' ), -1 );

	// The page reading back as it was written stays exactly that.
	var page = lib.buildWikitext( { meta: painting( 'PD-old-100-expired' ) } );
	assert.strictEqual( lib.buildWikitext( { meta: lib.fieldsFromWikitext( page, {} ).meta } ),
		page, 'a page with an empty source comes back with an empty source' );

	// Said, rather than published silently. Not a refusal, because a source
	// can be given after the file is up, but the check no longer calls the
	// batch ready.
	var job = { id: 'a', state: 'stashed', filekey: 'k', stashedSize: 1,
		meta: painting( 'PD-old-100-expired' ) };
	job.meta.filename = 'Pentesilea.jpg';
	var report = lib.validateBatch( [ job ], { a: 1 } );
	assert.deepStrictEqual( { listed: report.noSource, said: lib.describeReport( report ) },
		{ listed: [ job ], said: '1 file says nothing about where it comes from' },
		'THE BUG: this said Everything is ready to upload.' );
	job.meta.license = 'self|cc-by-sa-4.0';
	assert.deepStrictEqual( lib.validateBatch( [ job ], { a: 1 } ).noSource, [],
		'beside a self licence the empty box is own work' );
	job.meta.raw = page;
	job.meta.license = 'PD-old-100-expired';
	assert.deepStrictEqual( lib.validateBatch( [ job ], { a: 1 } ).noSource, [],
		'and a page written by hand says whatever it says' );

	// The row's two notes read what the page will say, not the box. The own
	// work note stayed silent for an empty box, which is own work beside a
	// self licence. This lives in the row, which no harness here reaches.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var notes = source.slice( source.indexOf( 'Row.prototype.refreshStatus = function' ),
		source.indexOf( 'Row.prototype.refreshTitle' ) );
	assert.ok( /test\(\s*publishedSource\( job\.meta, templateSpec\( templateFor\( job \) \) \) \)[\s\S]{0,200}Own work with no author/
		.test( notes ), 'the own work note reads the published source' );
	assert.ok( /sourceMissing\( job \)[\s\S]{0,120}Needs a source/.test( notes ),
		'and an empty one is said on the row' );
} );

t( 'adds {{Location}} only when coordinates were given', function () {
	var meta = { description: 'x', categories: [] };
	assert.ok( lib.buildWikitext( { meta: meta } ).indexOf( '{{Location' ) === -1 );
	meta.location = '10.5 -66.9';
	// This assertion used to demand "{{Location|10.5 -66.9}}", the single
	// parameter form, which is only valid in DMS symbols and rendered a
	// template error for decimal degrees. The test was encoding the bug.
	assert.ok( lib.buildWikitext( { meta: meta } ).indexOf( '{{Location|10.5|-66.9}}' ) !== -1 );
} );

/* ------------------------------------------------------------- warningText */

t( 'renders the API warnings a batch actually hits', function () {
	assert.strictEqual(
		lib.warningText( { duplicate: [ 'File:Old.jpg' ] } ),
		'duplicate of File:Old.jpg'
	);
	assert.strictEqual(
		lib.warningText( { exists: 'File:Taken.jpg' } ),
		'a file named File:Taken.jpg already exists'
	);
	assert.ok( lib.warningText( { 'was-deleted': 'x' } ).indexOf( 'deleted' ) !== -1 );
} );

/* --------------------------------------------------------------- retryable */

t( 'retries transient failures only', function () {
	[ 'ratelimited', 'http', 'internal_api_error', 'maxlag', 'readonly', 503, 0 ]
		.forEach( function ( code ) {
			assert.ok( lib.retryable( code ), code + ' should be retried' );
		} );
	[ 'stashfailed', 'stashnosuchfilekey', 'badtoken', 'uploadstash-file-not-found',
		'stashedfilenotfound' ].forEach( function ( code ) {
		assert.ok( lib.retryable( code ),
			code + ' is recoverable: the bytes are still on this disk' );
	} );
	[ 'fileexists-no-change', 'verification-error', 'permissiondenied', 'illegal-filename' ]
		.forEach( function ( code ) {
			assert.ok( !lib.retryable( code ), code + ' should NOT be retried' );
		} );
} );

t( 'a stash Commons has cleared away is sent again, not published again', function () {
	// Found 2026-10-17. Commons clears its stash some hours after a file was
	// sent to it, and a publish or a resume afterwards is answered with
	// uploadstash-file-not-found. No list here knew that code, so the dead
	// filekey was kept and every Retry published it again, with the same
	// answer, for ever. A half sent file kept across a reload meets it too.
	var state = transferState(),
		h = transferHarness( state ),
		old = { id: 'old', name: 'old.jpg', state: 'error', attempts: 3,
			filekey: 'dead', offset: 0, stashedSize: 1000,
			errorCode: 'uploadstash-file-not-found',
			error: 'uploadstash-file-not-found: Key "dead" not found in stash.',
			meta: { filename: 'Old.jpg', description: 'x' } };
	state.jobs.push( old );
	assert.ok( lib.serverStopped( old ), 'Publish picks the stopped row up' );
	h.sendAgain( old );
	assert.deepStrictEqual( [ old.filekey, old.offset, old.stashedSize, old.state ],
		[ null, 0, 0, 'new' ], 'and the dead key goes, so the file is sent from this disk' );
	var kept = { id: 'k', state: 'error', filekey: 'live', stashedSize: 10,
		errorCode: 'http', meta: {} };
	h.sendAgain( kept );
	assert.strictEqual( kept.filekey, 'live', 'a key nobody said was gone is kept' );
	// A publish answered so asks first whether it landed, since a publish
	// that did land clears the stash too, and only then drops the key.
	function notFound() {
		return fakeDeferred().reject( 'uploadstash-file-not-found', { error: {
			code: 'uploadstash-file-not-found', info: 'Key "dead" not found in stash.' } } )
			.promise();
	}
	var asked = 0,
		gone = { id: 'g', state: lib.STATES.STASHED, filekey: 'dead', offset: 0,
			stashedSize: 10, attempts: 0, meta: { filename: 'G.jpg' } };
	processHarness( { publish: notFound, alreadyPublished: function () {
		asked++;
		return fakeDeferred().resolve( false ).promise();
	} } ).processJob( gone );
	assert.deepStrictEqual( [ gone.filekey, gone.stashedSize, gone.state, asked ],
		[ null, 0, lib.STATES.NEW, 1 ], 'a publish answered so drops the key' );
	// The check before publishing says so itself, and lets anything else by.
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		at = source.indexOf( '\tfunction verifyStash( job ) {' ),
		answer = notFound,
		verifyStash = new Function( 'lib', 'fakeDeferred', 'ask', [
			'var $ = { Deferred: fakeDeferred }, stashNotFound = lib.stashNotFound,',
			'    api = { get: function () { return ask(); } };',
			'function logEvent() {}',
			source.slice( at, source.indexOf( '\n\t}\n', at ) + 3 ),
			'return verifyStash;'
		].join( '\n' ) )( lib, fakeDeferred, function () {
			return answer();
		} ),
		outcome = null;
	function verified( job ) {
		outcome = null;
		verifyStash( job ).then( function () {
			outcome = 'publish';
		}, function ( code ) {
			outcome = code;
		} );
		return outcome;
	}
	var stashed = { filekey: 'dead', stashedSize: 10, meta: { filename: 'S.jpg' } };
	assert.strictEqual( verified( stashed ), 'uploadstash-file-not-found',
		'and the check before publishing says so instead of publishing' );
	answer = function () {
		return fakeDeferred().reject( 'http', {} ).promise();
	};
	assert.strictEqual( verified( stashed ), 'publish',
		'while a check that only got no answer leaves publishing to the user' );
} );

ta( 'a request to publish does not outlive a refusal of the bytes sent ahead', function () {
	// Found in review on 2026-10-17. Publish counts a file whose bytes are
	// still going up, and asks for it. When those bytes were then refused,
	// the request stayed, and fired the moment the file was picked up again,
	// with the queue waiting and whatever description it had by then.
	var state = transferState(),
		h = transferHarness( state );
	function sentAhead( id, code ) {
		var job = { id: id, name: id + '.png', state: 'new', attempts: 0, publishNow: true,
			meta: { filename: id + '.png', description: 'x' } };
		state.jobs.push( job );
		state.blobs[ id ] = new NodeFile( [ new Uint8Array( 10 ) ], id + '.png',
			{ type: 'image/png', lastModified: 1 } );
		state.transfer = function () {
			return jqDeferred().reject( code, { error: { code: code } } )
				.promise( { abort: function () {} } );
		};
		h.prestashJob( job );
		return job;
	}
	var refused = sentAhead( 'r', 'verification-error' );
	return eventually( h.idle, 'the refusal' ).then( function () {
		assert.strictEqual( refused.publishNow, false, 'THE BUG: the request stood' );
		var later = sentAhead( 'l', 'http' );
		return eventually( h.idle, 'the retry' ).then( function () {
			assert.strictEqual( later.publishNow, true, 'a failure to be retried keeps it' );
		} );
	} );
} );

ta( 'a resume into a stash Commons has cleared away starts the file again', function () {
	// The half sent file kept across a reload is the case that meets it most.
	var state = transferState(),
		h = transferHarness( state ),
		job = { id: 'half', name: 'half.png', state: 'new', attempts: 0,
			filekey: 'dead', offset: 5, stashedSize: 0, stashTotal: 10,
			meta: { filename: 'Half.png', description: 'x' } };
	state.jobs.push( job );
	state.blobs.half = new NodeFile( [ new Uint8Array( 10 ) ], 'half.png',
		{ type: 'image/png', lastModified: 1 } );
	state.transfer = function () {
		return jqDeferred().reject( 'uploadstash-file-not-found', { error: {
			code: 'uploadstash-file-not-found' } } ).promise( { abort: function () {} } );
	};
	h.prestashJob( job );
	return eventually( h.idle, 'the resume' ).then( function () {
		assert.deepStrictEqual( [ job.filekey, job.offset, job.state ], [ null, 0, 'new' ],
			'the dead key and its offset go, and the file waits to be sent again' );
		assert.ok( !job.prestashFailed, 'and it is still sent ahead of time' );
		assert.ok( job.retryAt > 0, 'after the usual wait' );
	} );
} );

t( 'a database row is not proof that the file arrived', function () {
	// Met in the wild, and worse than the error that caused it. When Commons'
	// storage backend failed part way through a publish, MediaWiki still wrote
	// the description page and the entire image record, width, height, sha1 and
	// 48 EXIF fields, all read out of the stash. The bytes never reached Swift.
	// alreadyPublished() asked only whether a record existed and whether we were
	// the uploader, both true, so the retry concluded the file had landed and
	// the row went green for a file that answers File not found to every reader.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function alreadyPublished( job )' ),
		source.indexOf( 'function publish( job, overWarnings )' ) );
	assert.ok( /iiprop: 'user\|timestamp\|url'/.test( fn ),
		'it has to ask for the url it is going to check' );
	assert.ok( /fetch\( info\.url, \{ method: 'HEAD'/.test( fn ),
		'and actually ask whether the bytes are there' );
	assert.ok( /response\.ok/.test( fn ) && /return false;/.test( fn ),
		'a 404 means not published, whatever the database says' );
	assert.ok( /job\.ignorewarnings = true/.test( fn ),
		'the repair is sending it again over our own half landed record, so the ' +
		'retry must not stop on the file exists warning about itself' );
	assert.ok( /function \(\) \{\s*return true;\s*\/\/ a failed HEAD is not evidence/.test( fn ),
		'a HEAD that fails for its own reasons must not cause a second upload' );
} );

t( 'the only file has no copy button, and the arrow is only where a file is below', function () {
	// Reported 28 September 2026: "mismo con una sola imagen en la lista, el
	// boton de copiar hacia abajo esta habilitado". The arrow came off then
	// and the button stayed, for the panel's other source, a file already on
	// Commons. Asked again on 2026-10-23: the button was still there beside
	// the only file, and the panel's "Copy from" has gone with that source,
	// so the button goes too. Run, with a stand-in for the OOUI button.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( '\tRow.prototype.refreshCopyDown =' ),
		source.indexOf( '\tRow.prototype.refreshStatus =' ) );
	var list = { jobs: [ { id: 'a' } ] },
		Row = new Function( 'list', 'plural', [
			'var jobs = list.jobs;',
			'function Row() {',
			'    this.copyDown = { shown: true, label: "x", $element: { attr: function () {} },',
			'        toggle: function ( on ) { this.shown = on; },',
			'        setLabel: function ( label ) { this.label = label; },',
			'        setTitle: function ( title ) { this.title = title; } };',
			'}',
			fn,
			'return Row;'
		].join( '\n' ) )( list, lib.plural ),
		row = new Row();
	row.refreshCopyDown();
	assert.strictEqual( row.copyDown.shown, false,
		'THE BUG: the only file in the list had a copy button' );
	list.jobs.push( { id: 'b' } );
	row.refreshCopyDown();
	assert.deepStrictEqual( [ row.copyDown.shown, row.copyDown.label ], [ true, '\u2193' ],
		'with a second file the button is back, arrow and all' );
	// The hover on the last row counts nothing below it. The button stays
	// for the files above that can be ticked, and only the arrow goes.
	row.refreshCopyDown( 0 );
	assert.deepStrictEqual( [ row.copyDown.shown, row.copyDown.label ], [ true, null ],
		'the last row keeps the button without the arrow' );
	// Counting the files below every row on every refresh is quadratic in the
	// length of the queue, so the refresh asks the free question and the hover
	// pays for the exact count, which is where it was already being paid.
	assert.ok( !/copyDownTargets/.test( fn ),
		'the refresh does not count the queue' );
	// Exact means the files the panel would write to, so the rows the filter
	// hides are left out of it as they are left out of the copy.
	assert.ok( /refreshCopyDown\( copyDownTargets\( jobs, row\.job \)\s*\.filter\( shownByFilter \)\.length \)/
		.test( source ), 'the hover passes the exact count' );
	// It is drawn again with the row, not only once.
	var status = source.slice( source.indexOf( 'Row.prototype.refreshStatus =' ),
		source.indexOf( 'Row.prototype.refreshStatus =' ) + 900 );
	assert.ok( /this\.refreshCopyDown\(\);/.test( status ),
		'the row keeps it right whenever it is redrawn' );

	// And it follows the list as files arrive and leave. Asked again on
	// 2026-10-23. Removing the other files left the arrow on the one that
	// stayed, since nothing drew the rows that were left again, and a first
	// file kept the plain button once a second came. updateSummary() runs
	// after every change to the list, so it is cut out with what it starts
	// with and run.
	var from = source.indexOf( '\tvar copyAlone = true;' ),
		to = source.indexOf( '\t\tvar count = {};', from ),
		drawn = [],
		state = { jobs: [ { id: 'a' } ], rows: {} };
	[ 'a', 'b' ].forEach( function ( id ) {
		state.rows[ id ] = { refreshCopyDown: function () {
			drawn.push( id );
		} };
	} );
	assert.ok( from !== -1 && to > from, 'could not cut the start of updateSummary' );
	var summary = new Function( 'state', [
		'var jobs = state.jobs, rows = state.rows, dialog = { summary: {} };',
		source.slice( from, to ),
		'}',
		'return updateSummary;'
	].join( '\n' ) )( state );
	summary();
	assert.deepStrictEqual( drawn, [], 'one file was drawn without its arrow already' );
	state.jobs.push( { id: 'b' } );
	summary();
	assert.deepStrictEqual( drawn, [ 'a', 'b' ], 'a second file gives the first its arrow' );
	summary();
	assert.strictEqual( drawn.length, 2, 'and nothing is drawn again while the count stays' );
	state.jobs.pop();
	delete state.rows.b;
	summary();
	assert.deepStrictEqual( drawn, [ 'a', 'b', 'a' ],
		'THE BUG: the file left alone kept the arrow that copies down' );
} );

t( 'a storage backend having a bad moment is sent again', function () {
	// Met in the wild during a batch: "backend-fail-internal: An unknown error
	// occurred in storage backend local-swift-codfw". Commons keeps its files
	// in Swift, that code was in none of the lists, so it fell through to the
	// dead end and stranded the file on a manual Retry. Unwatched, which is the
	// whole point of a queue, that is a batch that stops.
	[ 'backend-fail-internal', 'backend-fail-connect', 'backend-fail-store',
		'backend-fail-create', 'backend-fail-stream', 'backend-fail-synced',
		'backend-fail-opentemp' ].forEach( function ( code ) {
		assert.ok( lib.retryable( code ),
			code + ' is the storage, not the file, and is worth sending again' );
	} );
	// The ones that describe the file or the request instead. Sending those
	// again transfers the bytes a second time to be refused for the same
	// reason, which on a batch of large photographs is expensive.
	[ 'backend-fail-alreadyexists', 'backend-fail-notsame', 'backend-fail-maxsize',
		'backend-fail-contenttype', 'backend-fail-invalidpath', 'backend-fail-usable',
		'backend-fail-notexists', 'backend-fail-batchsize' ].forEach( function ( code ) {
		assert.ok( !lib.retryable( code ),
			code + ' will fail the same way next time' );
	} );
} );

t( 'the same failure wrapped in a stash exception is sent again too', function () {
	// Reported from a real batch, 28 September 2026, on a 67 MiB photograph
	// going up in three chunks:
	//
	//   stash failed code=uploadstash-exception info=Could not store upload in
	//   the stash (UploadStashFileException): "An unknown error occurred in
	//   storage backend local-swift-codfw".  attempts=1 retryable=no
	//
	// The cause is the Swift hiccup the test above is about, but the API wraps
	// it in a code that says nothing about storage, so the ladder never ran and
	// the file stopped at the first attempt in the middle of the queue.
	var swift = 'Could not store upload in the stash ' +
		'(MediaWiki\\Upload\\Exception\\UploadStashFileException): "An unknown ' +
		'error occurred in storage backend "local-swift-codfw".".';
	assert.ok( lib.retryable( 'uploadstash-exception', swift ),
		'the storage is what failed, so it is worth sending again' );
	assert.ok( lib.retryable( 'uploadstash-exception' ),
		'with no message at all, the storage is still the likeliest cause' );
	// The ones that are about who is asking rather than about the storage.
	[ 'The user is not logged in', 'This file belongs to another user',
		'Wrong owner for this stash file' ].forEach( function ( info ) {
		assert.ok( !lib.retryable( 'uploadstash-exception', info ),
			'sending it again does not change who is asking: ' + info );
	} );
	assert.ok( lib.stashExceptionRetryable( swift ) );
	// And Publish sends it again itself. The row wears "needs attention" like
	// a file with no licence does, but this one is waiting for nothing a
	// person can do: with two of them in the queue, Publish found nothing
	// eligible, explained why nothing goes and took him to a row whose problem
	// was not his. Reported 28 September 2026: "me envia a corregir algo que
	// no puedo".
	assert.ok( lib.serverStopped( { state: lib.STATES.ERROR,
		errorCode: 'uploadstash-exception', errorInfo: swift } ) );
	assert.ok( !lib.serverStopped( { state: lib.STATES.ERROR,
		errorCode: 'titleblacklist-forbidden', errorInfo: '' } ),
	'a name Commons refuses IS the user\'s to fix' );
	assert.ok( !lib.serverStopped( { state: lib.STATES.ERROR, nameProblem: 'x',
		errorCode: 'uploadstash-exception' } ) );
	assert.ok( !lib.serverStopped( { state: lib.STATES.STASHED,
		errorCode: 'uploadstash-exception' } ), 'only a file that stopped' );
	// The files already sitting in a queue when this was written kept no code,
	// only the sentence. They have to move too.
	assert.ok( lib.serverStopped( { state: lib.STATES.ERROR, error:
		'uploadstash-exception: Could not store upload in the stash ' +
		'(UploadStashFileException): "An unknown error occurred in storage ' +
		'backend "local-swift-codfw".".' } ) );
	assert.ok( !lib.serverStopped( { state: lib.STATES.ERROR,
		error: 'This file has no licence.' } ) );
	// One path back into the queue, so the button on the row and the whole
	// batch cannot drift apart.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /this\.retry\.on\( 'click', function \(\) \{\s*sendAgain\( job \);/
		.test( source ), 'the Retry button goes through sendAgain' );
	assert.ok( /jobs\.filter\( serverStopped \)/.test( source ),
		'and so does Publish' );
	// And the retry resumes rather than starting the file again: the chunk it
	// threw on is the chunk that was not stored, so the pieces already up are
	// still there. A stash that is really gone comes back as one of the codes
	// that DO clear the filekey, uploadstash-file-not-found among them since
	// 2026-10-17, which no list knew before.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var clearing = source.slice( source.indexOf( "code === 'stashfailed'" ),
		source.indexOf( "code === 'stashfailed'" ) + 260 );
	assert.ok( clearing.indexOf( 'uploadstash-exception' ) === -1,
		'a stash exception does not throw away the chunks already sent' );
} );

t( 'an error the wiki throws is sent again, whatever class it names', function () {
	// Found in review on 2026-10-17. MediaWiki answers an exception it did not
	// expect with internal_api_error followed by the class of it, and the code
	// was compared with the bare name, which never arrives. The Swift hiccup
	// the two tests above send again comes this way in the middle of a file,
	// as UploadChunkFileException, and a database lock as DBQueryError. Both
	// stopped the file at the first try, with the class name as its message,
	// and Publish took the user to a row nobody could fix.
	var chunkFailed = 'internal_api_error_MediaWiki\\Upload\\Exception\\UploadChunkFileException',
		info = '[c58acc8d] Caught exception of type ' +
			'MediaWiki\\Upload\\Exception\\UploadChunkFileException';
	[ chunkFailed, 'internal_api_error_UploadChunkFileException',
		'internal_api_error_DBQueryError', 'internal_api_error' ].forEach( function ( code ) {
		assert.ok( lib.retryable( code, info ), 'THE BUG: ' + code + ' was not sent again' );
		assert.ok( lib.serverStopped( { state: lib.STATES.ERROR, errorCode: code,
			errorInfo: info } ), 'so Publish sends it again itself: ' + code );
	} );
	// Said as what it is. Only the classes about storing the file are about
	// storage, and what the wiki said is kept either way.
	var stored = lib.uploadErrorText( chunkFailed, { error: { info: info } } );
	assert.ok( /could not store the file/.test( stored ) &&
		/sent again by itself/.test( stored ) && /Caught exception/.test( stored ), stored );
	var locked = lib.uploadErrorText( 'internal_api_error_DBQueryError',
		{ error: { info: '[x] A database query error has occurred.' } } );
	assert.ok( /an error of its own/.test( locked ) && !/storage/.test( locked ) &&
		/sent again by itself/.test( locked ) && /database query/.test( locked ), locked );
	// And it is sent again from where it stopped. The chunk that threw is the
	// one that was not stored, so the checkpoint stands, as for the stash
	// exception above.
	var job = { id: 'i', state: lib.STATES.NEW, attempts: 0, filekey: 'K', offset: 10,
		stashedSize: 0, meta: { filename: 'I.jpg' } };
	processHarness( { stash: function () {
		return fakeDeferred().reject( chunkFailed, { error: { code: chunkFailed,
			info: info } } ).promise();
	} } ).processJob( job );
	assert.deepStrictEqual( [ job.state, job.filekey, job.offset, job.attempts ],
		[ lib.STATES.NEW, 'K', 10, 1 ], 'waiting to go again, not stopped' );
	assert.ok( job.retryAt > Date.now(), 'after the usual wait' );
} );

/*
 * jQuery's Deferred, as much of it as the queue leans on, settled at once.
 *
 * processJob() and the template check are chains of then(), fail() and
 * always() over requests, and Node has no jQuery. Everything here runs in
 * the order jQuery runs it, only without waiting a tick between the steps.
 * then() hands its callback's result on, adopting a promise it returns
 * with all of that promise's arguments, and a missing callback passes the
 * outcome through untouched. The code and the API answer a failure carries
 * travel together, which is what the queue reads.
 */
function fakeDeferred() {
	var state = 'pending',
		args = [],
		waiting = [],
		deferred = {};
	function settle( to, values ) {
		if ( state !== 'pending' ) {
			return;
		}
		state = to;
		args = values;
		var list = waiting;
		waiting = [];
		list.forEach( function ( fn ) {
			fn();
		} );
	}
	function on( fn ) {
		if ( state === 'pending' ) {
			waiting.push( fn );
		} else {
			fn();
		}
	}
	var promise = {
		state: function () {
			return state;
		},
		done: function ( fn ) {
			on( function () {
				if ( state === 'resolved' ) {
					fn.apply( null, args );
				}
			} );
			return this;
		},
		fail: function ( fn ) {
			on( function () {
				if ( state === 'rejected' ) {
					fn.apply( null, args );
				}
			} );
			return this;
		},
		always: function ( fn ) {
			on( function () {
				fn.apply( null, args );
			} );
			return this;
		},
		then: function ( ok, bad ) {
			var next = fakeDeferred();
			on( function () {
				var handler = state === 'resolved' ? ok : bad;
				if ( typeof handler !== 'function' ) {
					( state === 'resolved' ? next.resolve : next.reject ).apply( null, args );
					return;
				}
				var out = handler.apply( null, args );
				if ( out && typeof out.then === 'function' ) {
					out.then( next.resolve, next.reject );
				} else {
					next.resolve( out );
				}
			} );
			return next.promise();
		}
	};
	deferred.resolve = function () {
		settle( 'resolved', [].slice.call( arguments ) );
		return deferred;
	};
	deferred.reject = function () {
		settle( 'rejected', [].slice.call( arguments ) );
		return deferred;
	};
	deferred.promise = function ( into ) {
		if ( !into ) {
			return promise;
		}
		Object.keys( promise ).forEach( function ( key ) {
			into[ key ] = promise[ key ];
		} );
		return into;
	};
	return deferred;
}

/**
 * Run the real processJob() and fileForUpload() against stubbed requests.
 *
 * The transfer, the publish call and the question whether a file landed are
 * the test's to answer, through state.stash, state.publish and
 * state.alreadyPublished, each returning a fakeDeferred promise. Everything
 * the two functions only report to, the row, the log and the pump, records
 * what it was told.
 */
function processHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.states = [];
	state.pumps = 0;
	return new Function( 'state', 'lib', 'fakeDeferred', [
		'var running = 0, aborters = {}, STATES = lib.STATES,',
		// The EXIF reads still in flight, which fileForUpload waits for.
		'    exifReading = {},',
		// Which files have their publish request out, for beyondRecall().
		'    publishSent = {},',
		// Which files were asked for by name when their attempt began. A test
		// hands its own over when a hand on the box has to reach it.
		'    askedNow = state.askedNow || {},',
		'    BACKOFF = [ 5000, 15000, 60000, 180000 ],',
		'    EXIF_HEAD = 256 * 1024, EXIF_HEAD_WIDE = 8 * 1024 * 1024,',
		'    blobs = state.blobs || {}, $ = { Deferred: fakeDeferred },',
		'    retryable = lib.retryable, warningText = lib.warningText,',
		'    stashNotFound = lib.stashNotFound, stillWarned = lib.stillWarned,',
		'    uploadErrorText = lib.uploadErrorText, fullyStashed = lib.fullyStashed;',
		// Whether the file can go now that its bytes are there. Yes, unless a
		// test hands over the real one, which runPump() cuts from the source.
		'function eligible( job ) { return state.eligible ? state.eligible( job ) : true; }',
		'function setState( job, to ) { job.state = to; state.states.push( to ); }',
		'function saveJob() {}',
		'function logEvent() {}',
		'function humanBytes( n ) { return String( n ); }',
		'function buildWikitext() { return ""; }',
		'function sessionCode() { return false; }',
		'function sessionDied() { state.died = true; }',
		'function pump() { state.pumps++; }',
		// Answered at once, unless a test holds the check open.
		'function verifyStash( job ) { return state.verifyStash ?',
		'    state.verifyStash( job ) : fakeDeferred().resolve().promise(); }',
		'function stash( job ) { return state.stash( job ); }',
		'function publish( job, over ) { return state.publish( job, over ); }',
		'function alreadyPublished( job ) { return state.alreadyPublished( job ); }',
		// Who holds the name, asked only for a file published over warnings.
		'function titleHolder( name ) { return state.titleHolder ?',
		'    state.titleHolder( name ) : fakeDeferred().resolve( "free" ).promise(); }',
		'function exifCoordEdits() { return state.edits || null; }',
		'function loadExifTool() { return state.loadExifTool(); }',
		cut( '\tfunction processJob( job ) {', '\t/**\n\t * What went wrong, in words.' ),
		cut( '\tfunction clearStaleCode( job ) {',
			'\t/**\n\t * Put a stopped file back in the queue, asked for by name.' ),
		cut( '\tfunction fileForUpload( job ) {',
			'\t// EXIF lives in the first segments of a JPEG' ),
		// The abort handles are the map itself, so a test can press the bin
		// the way removeJobs does and Undo the way restoreRemoved does.
		'return { processJob: processJob, fileForUpload: fileForUpload,',
		'    beyondRecall: beyondRecall, aborters: aborters,',
		'    running: function () { return running; } };'
	].join( '\n' ) )( state, lib, fakeDeferred );
}

t( 'a file stopped for a decision is not taken for a storage failure', function () {
	// Found 2026-10-17. A file lost its connection once, which kept the code
	// http on it, was sent again and then stopped on a duplicate. The code
	// was never cleared, so serverStopped() read "Needs a decision" as a
	// storage failure, and the next Publish sent it again and said Commons
	// could not store it, for Commons to ask the same question again.
	function refused( code, upload ) {
		return function () {
			return fakeDeferred().reject( code, upload ).promise();
		};
	}
	var duplicate = { duplicate: [ 'Old.jpg' ] };

	// The warning arrived with the bytes, sent ahead of time and kept.
	var early = { id: 'a', state: lib.STATES.STASHED, filekey: 'k', offset: 0,
			stashedSize: 10, errorCode: 'http', errorInfo: '', warnings: duplicate,
			meta: { filename: 'A.jpg' } },
		h = processHarness( {} );
	h.processJob( early );
	assert.ok( early.state === lib.STATES.ERROR &&
		/^Needs a decision, duplicate of Old\.jpg/.test( early.error ), early.error );
	assert.strictEqual( lib.serverStopped( early ), false,
		'THE BUG: a decision about a duplicate was sent again as a storage failure' );

	// The warning arrived with the publish call.
	var late = { id: 'b', state: lib.STATES.STASHED, filekey: 'k2', offset: 0,
		stashedSize: 10, errorCode: '503', errorInfo: '', meta: { filename: 'B.jpg' } };
	h = processHarness( { publish: refused( 'duplicate',
		{ upload: { warnings: duplicate } } ) } );
	h.processJob( late );
	assert.ok( late.state === lib.STATES.ERROR && /^Needs a decision/.test( late.error ) );
	assert.strictEqual( lib.serverStopped( late ), false,
		'and the same when Commons asked at publishing time' );

	// A photograph whose EXIF could not be rewritten is stopped in words too.
	var exif = { id: 'c', state: lib.STATES.NEW, errorCode: 'http', errorInfo: '',
		meta: { filename: 'C.jpg' } };
	h = processHarness( { blobs: { c: { type: 'image/jpeg' } },
		edits: { latitude: 1, longitude: 2 },
		loadExifTool: refused( 'no-exif' ) } );
	h.fileForUpload( exif );
	assert.ok( exif.state === lib.STATES.ERROR && /no EXIF block/.test( exif.error ),
		exif.error );
	assert.strictEqual( lib.serverStopped( exif ), false,
		'nor is an EXIF the browser could not write' );

	// The code is still kept for the failure it belongs to, which is what lets
	// Publish send a storage failure again on its own.
	var swift = { id: 'd', state: lib.STATES.NEW, attempts: 4, meta: { filename: 'D.jpg' } };
	h = processHarness( { stash: refused( 'backend-fail-internal', { error: {
		info: 'An unknown error occurred in storage backend "local-swift-codfw".' } } ) } );
	h.processJob( swift );
	assert.deepStrictEqual( [ swift.state, swift.errorCode, lib.serverStopped( swift ) ],
		[ lib.STATES.ERROR, 'backend-fail-internal', true ] );
} );

t( 'a storage failure is not blamed on the photograph', function () {
	// "An unknown error occurred in storage backend local-swift-codfw" reads
	// like something the uploader did.
	var text = lib.uploadErrorText( 'backend-fail-internal', { error: {
		info: 'An unknown error occurred in storage backend "local-swift-codfw".'
	} } );
	assert.ok( /not a problem with your file/.test( text ),
		'it has to say whose problem it is' );
	assert.ok( /sent again by itself/.test( text ),
		'and that nothing needs doing about it' );
	assert.ok( /local-swift-codfw/.test( text ),
		'while keeping what the wiki actually said' );

	var hard = lib.uploadErrorText( 'backend-fail-maxsize', { error: { info: 'too big' } } );
	assert.ok( !/sent again by itself/.test( hard ),
		'a file that is simply too large is not going to be retried' );
} );

/* --------------------------------------------------- a file changed on disk */

t( 'a file that changed under the transfer is not sent again and again', function () {
	// Wilfredor, 2026-09-16: nine identical lines of
	// net::ERR_UPLOAD_FILE_CHANGED against /w/api.php?action=upload. The
	// browser sends a reference to a file rather than its bytes, and checks the
	// size and the modification date on every read, so a photograph exported
	// over itself while its metadata was being typed fails before the request
	// leaves the machine. mediawiki.api sees a request that got no answer and
	// calls it 'http', which is retryable, so the file went round the whole
	// backoff ladder failing in exactly the same way, and the row ended up
	// saying "http".
	assert.ok( !lib.retryable( 'filechanged' ),
		'nothing about the disk changes by waiting, so there is nothing to retry' );
	assert.ok( lib.retryable( 'filerefreshed' ),
		'the new version HAS been read back, and those bytes are worth sending' );
} );

t( 'a file that was never sent says so in words, not as a code', function () {
	var text = lib.uploadErrorText( 'filechanged' );
	assert.ok( /changed on disk/.test( text ), 'it has to say what happened' );
	assert.ok( /nothing reached Commons/.test( text ),
		'and that the file was not half published' );
	assert.ok( /magnifier/.test( text ),
		'and name the button in the row that undoes it' );
	assert.strictEqual( text.indexOf( 'filechanged' ), -1,
		'the code itself is not an explanation' );

	var again = lib.uploadErrorText( 'filerefreshed' );
	assert.ok( /from the first byte/.test( again ),
		'a restart is not a failure, but it is worth saying it is a restart' );
} );

t( 'fresh bytes never resume into a stash made from the old ones', function () {
	// The half-file failure of 2026-08-24, from the other end. A filekey and an
	// offset name bytes that are already on the server; carrying on into them
	// with a file that has been rewritten assembles the front of one photograph
	// and the back of another, and Commons accepts it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function adoptBytes( job, file' ),
		source.indexOf( 'function noteBytesChanged( job )' ) );
	assert.ok( /job\.filekey = null/.test( fn ) && /job\.offset = 0/.test( fn ) &&
		/job\.stashedSize = 0/.test( fn ),
		'the checkpoint has to go with the bytes it described' );
	assert.ok( /job\.stored = false/.test( fn ) && /deleteBytes\( job\.id \)/.test( fn ),
		'and so does the copy kept for the next reload, or a reload restores ' +
		'the very bytes that could not be read' );
	assert.ok( fn.indexOf( 'job.identity = identity( file )' ) !== -1,
		'the file is known by name, size and date, and two of those just changed' );

	// Found reviewing the fix rather than in use, which is the point of
	// reviewing it. Three ways the repair quietly kept something of the old file.
	assert.ok( /if \( !fromStorage \) \{[\s\S]{0,400}deleteBytes\( job\.id \)/.test( fn ),
		'bytes that CAME from the kept copy must not have that copy dropped ' +
		'and rewritten: a full quota between the two loses the only copy left' );
	assert.ok( /delete exifAsked\[ job\.id \]/.test( fn ) &&
		/delete job\.exifNow/.test( fn ),
		'the EXIF is read once per job id, so a photograph exported again over ' +
		'itself kept the date and the coordinates of the version it replaced' );
	var mend = source.slice( source.indexOf( 'function usableBytes( job )' ),
		source.indexOf( 'function classifyStashFailure' ) );
	assert.ok( /rememberFileHandles\(/.test( mend ),
		'the handle is remembered under the identity the file USED to have, so ' +
		'without re-registering it the repair works once and never again' );
} );

/*
 * A transfer, run rather than read.
 *
 * What a file sends, and what its row says when it cannot, are decided by a
 * chain of promises that runs through the disk, the copy kept in the browser,
 * the EXIF read and the queue. Which of them answers first, and which writes
 * last, is most of what can go wrong, and none of it shows in the source read
 * as text. So the functions are cut out of the source and run on Node's own
 * Blob and File, with the EXIF read by the real jpegmeta (the copy kept beside
 * this file as jpegmeta-oracle.js) and the bytes rewritten by the real
 * exif-surgery.js. The wiki, IndexedDB and the rows are stand-ins, and so are
 * jQuery's Deferred and FileReader, which answer as late as the real ones do.
 */

/** As much of jQuery 3's Deferred as a transfer uses, the late then() included. */
function jqDeferred() {
	var state = 'pending', args = [], deferred,
		lists = { resolved: [], rejected: [], progress: [] },
		promise = {};
	function add( which, fns ) {
		Array.prototype.forEach.call( fns, function ( fn ) {
			if ( typeof fn !== 'function' ) {
				return;
			}
			if ( state === which ) {
				fn.apply( null, args );
			} else if ( state === 'pending' ) {
				lists[ which ].push( fn );
			}
		} );
	}
	function settle( which, given ) {
		if ( state === 'pending' ) {
			state = which;
			args = Array.prototype.slice.call( given );
			lists[ which ].forEach( function ( fn ) {
				fn.apply( null, args );
			} );
		}
		return deferred;
	}
	promise.state = function () {
		return state;
	};
	promise.done = function () {
		add( 'resolved', arguments );
		return this;
	};
	promise.fail = function () {
		add( 'rejected', arguments );
		return this;
	};
	promise.always = function () {
		add( 'resolved', arguments );
		add( 'rejected', arguments );
		return this;
	};
	promise.progress = function () {
		add( 'progress', arguments );
		return this;
	};
	promise.then = function ( onDone, onFail, onProgress ) {
		var next = jqDeferred();
		// jQuery 3 never runs these in the turn that settled the promise, and
		// that lateness is half of what the tests below are about.
		function later( handler, pass ) {
			return function () {
				var given = arguments;
				setTimeout( function () {
					var out;
					if ( typeof handler !== 'function' ) {
						pass.apply( null, given );
						return;
					}
					try {
						out = handler.apply( null, given );
					} catch ( e ) {
						next.reject( e );
						return;
					}
					if ( out && typeof out.then === 'function' ) {
						// Wrapped, so that what resolve() returns, which is a
						// Deferred and so a thenable too, is not adopted in its
						// turn, round and round for ever. A handler that IS a
						// resolve(), as in .then( deferred.resolve ), is common
						// in the source.
						out.then( function () {
							next.resolve.apply( null, arguments );
						}, function () {
							next.reject.apply( null, arguments );
						} );
					} else {
						next.resolve( out );
					}
				}, 0 );
			};
		}
		promise.done( later( onDone, next.resolve ) );
		promise.fail( later( onFail, next.reject ) );
		promise.progress( function () {
			if ( typeof onProgress === 'function' ) {
				next.notify( onProgress.apply( null, arguments ) );
			} else {
				next.notify.apply( null, arguments );
			}
		} );
		return next.promise();
	};
	promise.promise = function ( target ) {
		if ( !target ) {
			return promise;
		}
		Object.keys( promise ).forEach( function ( key ) {
			target[ key ] = promise[ key ];
		} );
		return target;
	};
	deferred = promise.promise( {} );
	deferred.resolve = function () {
		return settle( 'resolved', arguments );
	};
	deferred.reject = function () {
		return settle( 'rejected', arguments );
	};
	deferred.notify = function () {
		var given = arguments;
		if ( state === 'pending' ) {
			lists.progress.forEach( function ( fn ) {
				fn.apply( null, given );
			} );
		}
		return deferred;
	};
	return deferred;
}

var jqStandIn = {
	Deferred: jqDeferred,
	extend: function ( target ) {
		Array.prototype.slice.call( arguments, 1 ).forEach( function ( more ) {
			Object.keys( more || {} ).forEach( function ( key ) {
				target[ key ] = more[ key ];
			} );
		} );
		return target;
	}
};

// Node has had File since 20. Before that a Blob with a name does the same job.
var NodeFile = typeof File === 'function' ? File : function ( parts, name, options ) {
	var blob = new Blob( parts, options );
	blob.name = name;
	blob.lastModified = ( options && options.lastModified ) || Date.now();
	return blob;
};

/** A FileReader that answers the way a browser does, later and as a task of its own. */
function readerFor( state ) {
	function Reader() {}
	Reader.prototype.readAsArrayBuffer = function ( blob ) {
		var reader = this;
		// What a handler throws is reported and goes no further, in a page.
		function fire( handler ) {
			setTimeout( function () {
				try {
					reader[ handler ]();
				} catch ( e ) {
					state.uncaught.push( e );
				}
			}, 0 );
		}
		blob.arrayBuffer().then( function ( buffer ) {
			reader.result = buffer;
			fire( 'onload' );
		}, function () {
			fire( 'onerror' );
		} );
	};
	return Reader;
}

function transferState() {
	var state = { jobs: [], blobs: {}, rows: {}, kept: {}, handles: null,
		saved: [], log: [], notices: [], sent: [], pumps: 0, sessionDied: [],
		uncaught: [], filekeys: 0 };
	// Every byte reaches the stash, unless a test says otherwise.
	state.transfer = function () {
		state.filekeys++;
		return jqDeferred().resolve( { filekey: 'K' + state.filekeys, warnings: null } )
			.promise( { abort: function () {} } );
	};
	return state;
}

function transferHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var oracle = { exports: {} };
	new Function( 'module', 'exports', fs.readFileSync(
		path.join( __dirname, 'jpegmeta-oracle.js' ), 'utf8' ) )( oracle, oracle.exports );
	var env = {
		lib: lib, state: state, $: jqStandIn, File: NodeFile,
		FileReader: readerFor( state ), jpegmeta: oracle.exports,
		surgery: require( path.join( __dirname, '..', 'src', 'exif-surgery.js' ) ),
		// Read from the source, so that a file meant to be bigger than the
		// window the rewrite reads stays bigger if the window grows.
		EXIF_HEAD: Number( /EXIF_HEAD = (\d+) \* 1024/.exec( source )[ 1 ] ) * 1024
	};
	var body = [
		cut( '\tfunction fileForUpload( job ) {', '\t// EXIF lives in the first segments of a JPEG' ),
		cut( '\tfunction stillReadable( file ) {',
			'\t/**\n\t * Put back the bytes of everything still waiting' ),
		cut( '\tfunction identity( file ) {', '\t/**\n\t * Commons rejects a number of characters' ),
		cut( '\tfunction stash( job ) {', '\tfunction stashFile( job, file ) {' ),
		cut( '\tfunction processJob( job ) {', '\t/**\n\t * What went wrong, in words.' ),
		cut( '\tfunction prestashJob( job ) {', '\t/** Everything except the paused flag.' ),
		cut( '\tfunction sendAgain( job ) {', '\tfunction eligible( job ) {' ),
		cut( '\tfunction sessionCode( code ) {', '\t/**\n\t * A file that can be asked for now' ),
		cut( '\tfunction clearError( job ) {',
			'\t/**\n\t * Which metadata blocks a JPEG head actually carries.' ),
		cut( '\tfunction segmentsInHead( bytes ) {',
			'\t/*\n\t * Reading the EXIF was wired to ADDING files' ),
		cut( '\tvar exifQueue = Promise.resolve(),',
			'\t/* ------------------------------------------------------ nearby subjects */' ),
		cut( '\tfunction jobCoords( job ) {', '\tvar nearbyCache = {},' ),
		cut( '\tfunction bindFiles( files, announce ) {',
			'\t/* ------------------------------------------------------------ sessions */' )
	].join( '\n' );
	return new Function( 'env', [
		'var lib = env.lib, state = env.state, $ = env.$, File = env.File,',
		'    FileReader = env.FileReader, jpegmeta = env.jpegmeta,',
		'    STATES = lib.STATES, BACKOFF = [ 5000, 15000, 60000, 180000 ],',
		'    EXIF_HEAD = env.EXIF_HEAD, EXIF_HEAD_WIDE = 8 * 1024 * 1024,',
		'    EXIF_SLICE = 512 * 1024,',
		'    jobs = state.jobs, blobs = state.blobs, rows = state.rows,',
		'    aborters = {}, prestashing = {}, running = 0, paused = true,',
		'    publishedSinceStart = false, publishSent = {}, askedNow = {},',
		'    retryable = lib.retryable, uploadErrorText = lib.uploadErrorText,',
		'    stashNotFound = lib.stashNotFound,',
		'    fullyStashed = lib.fullyStashed, metaFromJpeg = lib.metaFromJpeg,',
		'    hasDescription = lib.hasDescription, warningText = lib.warningText,',
		'    plural = lib.plural,',
		'    mw = { notify: function ( text ) { state.notices.push( String( text ) ); } };',
		'function loadExifTool() { return $.Deferred().resolve( env.surgery ).promise(); }',
		// What a reload would read back, as it stood when it was written.
		'function saveJob( job ) { state.saved.push( { id: job.id, state: job.state,',
		'    error: job.error || null, errorCode: job.errorCode || null } ); }',
		'function keepBytes() {}',
		'function deleteBytes( id ) { delete state.kept[ id ]; }',
		'function getBytes( id ) { return Promise.resolve( state.kept[ id ] || null ); }',
		'function filePickingSupported() { return !!state.handles; }',
		'function getFileHandles() { return Promise.resolve( state.handles || [] ); }',
		'function rememberFileHandles() {}',
		'function logHeader() {}',
		'function logEvent( text, data ) {',
		'    state.log.push( text + ( data ? " " + JSON.stringify( data ) : "" ) ); }',
		'function humanBytes( n ) { return n + " B"; }',
		'function updateSummary() {}',
		'function updateTitle() {}',
		'function tidySoon() {}',
		'function pump() { state.pumps++; }',
		// sendAgain asks whether the file can go now, and processJob asks
		// again once the bytes are there. Every test here drives the
		// transport itself, so the answer is not what is being tested.
		'function eligibleSoon() { return true; }',
		'function eligible() { return true; }',
		'function sessionDied( job ) { state.sessionDied.push( job.id ); }',
		// What reaches the stash is recorded, and answered as the test says.
		'function stashFile( job, file ) {',
		'    state.sent.push( file ); return state.transfer( job, file ); }',
		'function verifyStash() { return $.Deferred().resolve().promise(); }',
		'function buildWikitext() { return ""; }',
		'function publish( job ) { return $.Deferred().resolve(',
		'    { upload: { result: "Success", filename: job.meta.filename } } ).promise(); }',
		'function alreadyPublished() { return $.Deferred().resolve( false ).promise(); }',
		body,
		'return { stash: stash, processJob: processJob, prestashJob: prestashJob,',
		'    adoptBytes: adoptBytes, usableBytes: usableBytes, bindFiles: bindFiles,',
		'    noteBytesChanged: noteBytesChanged, sendAgain: sendAgain,',
		'    ensureExif: ensureExif, exifCoordEdits: exifCoordEdits,',
		'    stillReadable: stillReadable, identity: identity,',
		'    idle: function () { return running === 0; } };'
	].join( '\n' ) )( env );
}

/** Resolves once `done()` says so, and fails rather than hang when it never does. */
function eventually( done, what ) {
	return new Promise( function ( resolve, reject ) {
		var tries = 0;
		( function look() {
			if ( done() ) {
				resolve();
			} else if ( ++tries > 400 ) {
				reject( new Error( 'this never happened: ' + what ) );
			} else {
				setTimeout( look, 5 );
			}
		}() );
	} );
}

/** SOI, the segment given, a frame, a scan of `size` bytes and EOI. */
function jpegAround( segment, size, fill ) {
	var frame = [ 0xFF, 0xC0, 0x00, 0x11, 8, 0, 16, 0, 16, 3,
			1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0,
			0xFF, 0xDA, 0x00, 0x08, 1, 2, 3, 4, 5, 6 ],
		scan = size || 64,
		out = new Uint8Array( 2 + segment.length + frame.length + scan + 2 ),
		i;
	out[ 0 ] = 0xFF;
	out[ 1 ] = 0xD8;
	out.set( segment, 2 );
	out.set( frame, 2 + segment.length );
	for ( i = 0; i < scan; i++ ) {
		out[ 2 + segment.length + frame.length + i ] = fill === undefined ? 0x55 : fill;
	}
	out[ out.length - 2 ] = 0xFF;
	out[ out.length - 1 ] = 0xD9;
	return out;
}

/**
 * A photograph that says where it was taken, and carries the one thing a
 * rebuild of its EXIF always throws away, a MakerNote, whose offsets point
 * into the old block.
 */
function geotaggedJpeg( options ) {
	var surgery = require( path.join( __dirname, '..', 'src', 'exif-surgery.js' ) ),
		maker = new Uint8Array( 32 ),
		i;
	options = options || {};
	function ascii( text ) {
		var out = new Uint8Array( text.length + 1 ), k;
		for ( k = 0; k < text.length; k++ ) {
			out[ k ] = text.charCodeAt( k );
		}
		return out;
	}
	for ( i = 0; i < maker.length; i++ ) {
		maker[ i ] = options.maker || 7;
	}
	var make = options.make || 'Canon',
		exif = { little: true,
			ifd0: [ { tag: 0x010F, type: 2, count: make.length + 1, value: ascii( make ) } ],
			exif: [
				{ tag: 0x9003, type: 2, count: 20, value: ascii( '2026:09:01 10:00:00' ) },
				{ tag: 0xA431, type: 2, count: 9, value: ascii( 'SN123456' ) }
			],
			gps: [] };
	// Where the camera put it, unless a test says somewhere else, or null for
	// a photograph that carries no GPS at all.
	surgery.applyChanges( exif, options.at === undefined ?
		{ latitude: 45.508888, longitude: -73.561668 } : options.at || {} );
	// applyChanges drops the MakerNote, which is what a rebuild does, so it
	// goes back in after the GPS is written.
	exif.exif.push( { tag: 0x927C, type: 7, count: maker.length, value: maker } );
	return jpegAround( surgery.serializeExif( exif ), options.size, options.fill );
}

/** A File the browser will no longer read, which is how a changed one fails. */
function changedOnDisk( file ) {
	return { name: file.name, size: file.size, lastModified: file.lastModified,
		type: file.type, slice: function () {
			return { arrayBuffer: function () {
				return Promise.reject( new Error( 'NotReadableError' ) );
			} };
		} };
}

function bytesOf( blob ) {
	return blob.arrayBuffer().then( function ( buffer ) {
		return new Uint8Array( buffer );
	} );
}

function sameBytes( a, b ) {
	return Buffer.compare( Buffer.from( a ), Buffer.from( b ) ) === 0;
}

ta( 'a file taken back after it changed on disk goes up as it is, not rebuilt',
	function () {
		// Found 2026-10-16. A geotagged JPEG whose Location came from its own
		// GPS has nothing to write and goes up byte for byte. Once it changed
		// on disk before its turn, it was taken back from the copy kept in the
		// browser or through its remembered handle, adoptBytes() dropped what
		// had been read from it so that the new bytes would be read instead,
		// and the transfer asked for the edits before that read had landed.
		// With nothing to compare it with, the Location looked typed, and the
		// photograph went to Commons rebuilt, without its MakerNote or its
		// thumbnail and with a hash that was not its own, though no edit had
		// been asked for.
		var surgery = require( path.join( __dirname, '..', 'src', 'exif-surgery.js' ) ),
			photo = geotaggedJpeg(),
			// Exported again, with the same GPS and with another camera named,
			// which is how the test can tell a read of these bytes from the
			// read of the old ones being kept.
			again = geotaggedJpeg( { maker: 9, fill: 0x66, make: 'Nikon' } ),
			state = transferState(),
			h = transferHarness( state );
		function photograph( id ) {
			var job = { id: id, name: id + '.jpg', state: 'new', attempts: 0,
				meta: { filename: id + '.jpg', description: 'x', location: '' } };
			state.jobs.push( job );
			state.rows[ id ] = { refreshStatus: function () {}, syncForm: function () {},
				updateNearbyVisibility: function () {} };
			state.blobs[ id ] = new NodeFile( [ photo ], id + '.jpg',
				{ type: 'image/jpeg', lastModified: 1 } );
			job.identity = h.identity( state.blobs[ id ] );
			return job;
		}
		function makerNote( bytes ) {
			return surgery.parseExif( bytes ).exif.some( function ( entry ) {
				return entry.tag === 0x927C;
			} );
		}
		var kept = photograph( 'kept' ),
			handed = photograph( 'handed' ),
			found = photograph( 'found' ),
			fussy = photograph( 'fussy' );
		return h.ensureExif( state.jobs ).then( function () {
			assert.strictEqual( kept.meta.location, '45.508888 -73.561668',
				'the Location is the one the file carries' );
			assert.strictEqual( h.exifCoordEdits( kept ), null,
				'so nothing is to be written into it' );
			// The copy kept in the browser is the way back for a file picked
			// through the file box, which hands out no handle.
			state.kept.kept = new NodeFile( [ photo ], 'kept.jpg',
				{ type: 'image/jpeg', lastModified: 1 } );
			state.blobs.kept = changedOnDisk( state.blobs.kept );
			h.prestashJob( kept );
			return eventually( h.idle, 'the transfer from the kept copy' );
		} ).then( function () {
			return bytesOf( state.sent[ 0 ] );
		} ).then( function ( sent ) {
			assert.ok( makerNote( sent ), 'THE BUG: the MakerNote was dropped by a rebuild' );
			assert.ok( sameBytes( sent, photo ),
				'the file went up exactly as it is in the browser' );
			assert.strictEqual( kept.state, 'stashed', 'and it is on the server' );
			// The case adoptBytes() was written for, a photograph exported again
			// over itself and handed back through the remembered handle.
			state.handles = [ { identity: handed.identity, handle: {
				queryPermission: function () {
					return Promise.resolve( 'granted' );
				},
				getFile: function () {
					return Promise.resolve( new NodeFile( [ again ], 'handed.jpg',
						{ type: 'image/jpeg', lastModified: 2 } ) );
				}
			} } ];
			state.blobs.handed = changedOnDisk( state.blobs.handed );
			h.prestashJob( handed );
			return eventually( h.idle, 'the transfer through the handle' );
		} ).then( function () {
			return bytesOf( state.sent[ 1 ] );
		} ).then( function ( sent ) {
			assert.ok( sameBytes( sent, again ),
				'the new export goes up as it was exported, not rebuilt' );
			assert.strictEqual( handed.exifNow.camera, 'Nikon',
				'and what it carries was read from it, not kept from the old one' );
			// The magnifier and Reconnect bind through bindFiles(), which pumps
			// at once, while the read of the new bytes is still on its way.
			h.noteBytesChanged( found );
			assert.strictEqual( h.bindFiles( [ new NodeFile( [ again ], 'found.jpg',
				{ type: 'image/jpeg', lastModified: 2 } ) ], false ), 1, 'found by its name' );
			h.prestashJob( found );
			return eventually( h.idle, 'the transfer after the magnifier' );
		} ).then( function () {
			return bytesOf( state.sent[ 2 ] );
		} ).then( function ( sent ) {
			assert.ok( sameBytes( sent, again ),
				'and so does a file found again with the magnifier' );
			// The read is what the transfer waits for, so it must end even when
			// something in the page throws while it is being taken in.
			state.rows.fussy.syncForm = function () {
				throw new Error( 'a row that is not built yet' );
			};
			state.kept.fussy = new NodeFile( [ photo ], 'fussy.jpg',
				{ type: 'image/jpeg', lastModified: 1 } );
			state.blobs.fussy = changedOnDisk( state.blobs.fussy );
			h.prestashJob( fussy );
			return eventually( h.idle, 'a transfer whose read threw on the way' );
		} ).then( function () {
			assert.strictEqual( state.uncaught.length, 1, 'the row did throw' );
			assert.strictEqual( state.sent.length, 4, 'and the file went up all the same' );
			assert.strictEqual( fussy.state, 'stashed', 'to the end' );
		} );
	} );

ta( 'a file taken back after it changed on disk still gets the coordinates typed for it',
	function () {
		// The other half of the wait in the group above. Once the read of the
		// new bytes has landed the edits are worked out again, and in every
		// case there they come out as nothing to write. Found 2026-10-17 by
		// mutation. A version that waited and then sent the bytes unchanged
		// passed every one of them, and a photograph mended that way would
		// have gone to Commons saying it was taken where its camera put it,
		// not where the user typed.
		var oracle = { exports: {} },
			photo = geotaggedJpeg(),
			again = geotaggedJpeg( { maker: 9, fill: 0x66, make: 'Nikon' } ),
			state = transferState(),
			h = transferHarness( state );
		new Function( 'module', 'exports', fs.readFileSync(
			path.join( __dirname, 'jpegmeta-oracle.js' ), 'utf8' ) )( oracle, oracle.exports );
		// Where the bytes say the photograph was taken, read as the script
		// reads a file that is added to the list.
		function placeIn( bytes ) {
			var binary = '', i;
			for ( i = 0; i < bytes.length; i++ ) {
				binary += String.fromCharCode( bytes[ i ] );
			}
			return lib.metaFromJpeg( oracle.exports( binary, 'sent.jpg' ) ).location;
		}
		function photograph( id ) {
			var job = { id: id, name: id + '.jpg', state: 'new', attempts: 0,
				meta: { filename: id + '.jpg', description: 'x', location: '' } };
			state.jobs.push( job );
			state.blobs[ id ] = new NodeFile( [ photo ], id + '.jpg',
				{ type: 'image/jpeg', lastModified: 1 } );
			job.identity = h.identity( state.blobs[ id ] );
			return job;
		}
		var kept = photograph( 'kept' ),
			handed = photograph( 'handed' );
		return h.ensureExif( state.jobs ).then( function () {
			state.jobs.forEach( function ( job ) {
				// Typed over the place the camera wrote before the file
				// changed, and noted on the job as syncExifCoords() notes it.
				job.meta.location = '10.5 -66.9';
				job.exifEdits = h.exifCoordEdits( job );
				assert.ok( job.exifEdits, 'so there is something to write into ' + job.id );
			} );
			state.kept.kept = new NodeFile( [ photo ], 'kept.jpg',
				{ type: 'image/jpeg', lastModified: 1 } );
			state.blobs.kept = changedOnDisk( state.blobs.kept );
			h.prestashJob( kept );
			return eventually( h.idle, 'the transfer from the kept copy' );
		} ).then( function () {
			return bytesOf( state.sent[ 0 ] );
		} ).then( function ( sent ) {
			assert.strictEqual( ( kept.exifNow || {} ).coords, '45.508888 -73.561668',
				'read again, the file still says it was taken somewhere else' );
			assert.strictEqual( placeIn( sent ), '10.500000 -66.900000',
				'THE BUG: the copy kept went up without the coordinates typed for it' );
			assert.strictEqual( kept.state, 'stashed', 'and it is on the server' );
			state.handles = [ { identity: handed.identity, handle: {
				queryPermission: function () {
					return Promise.resolve( 'granted' );
				},
				getFile: function () {
					return Promise.resolve( new NodeFile( [ again ], 'handed.jpg',
						{ type: 'image/jpeg', lastModified: 2 } ) );
				}
			} } ];
			state.blobs.handed = changedOnDisk( state.blobs.handed );
			h.prestashJob( handed );
			return eventually( h.idle, 'the transfer through the handle' );
		} ).then( function () {
			return bytesOf( state.sent[ 1 ] );
		} ).then( function ( sent ) {
			assert.strictEqual( ( handed.exifNow || {} ).camera, 'Nikon',
				'what the new export carries was read from it' );
			assert.strictEqual( placeIn( sent ), '10.500000 -66.900000',
				'and it went up with the coordinates typed for it as well' );
			assert.strictEqual( handed.state, 'stashed', 'and it is on the server too' );
		} );
	} );

ta( 'a photograph exported again goes up with the place its new bytes carry',
	function () {
		// Found 2026-10-23. A Location filled from the camera's GPS is never
		// empty again, and the read of a photograph exported again over itself
		// only filled an empty one. So a photograph whose author corrected its
		// GPS, or took its location out, went to Commons at the old point, and
		// that point was written back into the new bytes. A place typed for a
		// file still stands, and still goes into whatever bytes it has.
		var oracle = { exports: {} },
			camera = geotaggedJpeg(),
			corrected = geotaggedJpeg( { fill: 0x66,
				at: { latitude: 46.799871, longitude: -71.250312 } } ),
			removed = geotaggedJpeg( { fill: 0x67, at: null } ),
			same = geotaggedJpeg( { fill: 0x68, maker: 9 } ),
			state = transferState(),
			h = transferHarness( state );
		new Function( 'module', 'exports', fs.readFileSync(
			path.join( __dirname, 'jpegmeta-oracle.js' ), 'utf8' ) )( oracle, oracle.exports );
		// Where the bytes say the photograph was taken, read by MediaWiki's own
		// reader, as the script reads a file that is added to the list.
		function placeIn( bytes ) {
			var binary = '', i;
			for ( i = 0; i < bytes.length; i++ ) {
				binary += String.fromCharCode( bytes[ i ] );
			}
			return lib.metaFromJpeg( oracle.exports( binary, 'sent.jpg' ) ).location;
		}
		function photograph( id ) {
			var job = { id: id, name: id + '.jpg', state: 'new', attempts: 0,
				meta: { filename: id + '.jpg', description: 'x', location: '' } };
			state.jobs.push( job );
			state.blobs[ id ] = new NodeFile( [ camera ], id + '.jpg',
				{ type: 'image/jpeg', lastModified: 1 } );
			job.identity = h.identity( state.blobs[ id ] );
			return job;
		}
		// Exported again over itself, and taken back through its handle when
		// the queue comes to send it. What went up is what is answered.
		function exportedAgain( job, bytes ) {
			var before = state.sent.length;
			state.handles = [ { identity: job.identity, handle: {
				queryPermission: function () {
					return Promise.resolve( 'granted' );
				},
				getFile: function () {
					return Promise.resolve( new NodeFile( [ bytes ], job.name,
						{ type: 'image/jpeg', lastModified: 2 } ) );
				}
			} } ];
			state.blobs[ job.id ] = changedOnDisk( state.blobs[ job.id ] );
			h.prestashJob( job );
			return eventually( h.idle, 'the transfer of ' + job.id ).then( function () {
				assert.strictEqual( state.sent.length, before + 1, job.id + ' went up once' );
				return bytesOf( state.sent[ before ] );
			} );
		}
		var moved = photograph( 'moved' ),
			hidden = photograph( 'hidden' ),
			kept = photograph( 'kept' ),
			typed = photograph( 'typed' ),
			found = photograph( 'found' ),
			unread = photograph( 'unread' ),
			// A JPEG by its first two bytes, and nothing a reader can follow.
			garbled = new Uint8Array( 64 );
		garbled.fill( 0x20 );
		garbled[ 0 ] = 0xFF;
		garbled[ 1 ] = 0xD8;
		return h.ensureExif( state.jobs ).then( function () {
			state.jobs.forEach( function ( job ) {
				assert.strictEqual( job.meta.location, '45.508888 -73.561668',
					job.id + ' took its Location from the camera' );
			} );
			// Typed over it, and noted on the job as syncExifCoords() notes it.
			typed.meta.location = '10.5 -66.9';
			typed.exifEdits = h.exifCoordEdits( typed );
			return exportedAgain( moved, corrected );
		} ).then( function ( sent ) {
			assert.strictEqual( moved.meta.location, '46.799871 -71.250312',
				'THE BUG: the old place was kept over the corrected one' );
			assert.ok( sameBytes( sent, corrected ),
				'and the photograph went up exactly as it was exported again' );
			return exportedAgain( hidden, removed );
		} ).then( function ( sent ) {
			assert.deepStrictEqual( [ hidden.meta.location, placeIn( sent ) ], [ '', undefined ],
				'THE BUG: a location taken out of the photograph was put back into it' );
			assert.ok( sameBytes( sent, removed ), 'it went up as it was exported' );
			return exportedAgain( kept, same );
		} ).then( function ( sent ) {
			assert.strictEqual( kept.meta.location, '45.508888 -73.561668',
				'a place exported again unchanged stays' );
			assert.ok( sameBytes( sent, same ), 'and that photograph is not rebuilt either' );
			return exportedAgain( typed, corrected );
		} ).then( function ( sent ) {
			assert.strictEqual( typed.meta.location, '10.5 -66.9',
				'a place typed for a file is not replaced by the new export' );
			assert.strictEqual( placeIn( sent ), '10.500000 -66.900000',
				'and it is written into the new bytes' );
			// The magnifier binds through bindFiles(), and there the read
			// lands before anything is sent.
			h.noteBytesChanged( found );
			h.noteBytesChanged( unread );
			assert.strictEqual( h.bindFiles( [
				new NodeFile( [ removed ], 'found.jpg', { type: 'image/jpeg', lastModified: 2 } ),
				new NodeFile( [ garbled ], 'unread.jpg', { type: 'image/jpeg', lastModified: 2 } )
			], false ), 2, 'both found by their names' );
			return h.ensureExif( [] );
		} ).then( function () {
			assert.strictEqual( found.meta.location, '',
				'THE BUG: and so did a file found again with the magnifier' );
			assert.strictEqual( unread.meta.location, '45.508888 -73.561668',
				'bytes that cannot be read say nothing about the place, so it stays' );
			assert.deepStrictEqual( state.uncaught, [], 'nothing threw on the way' );
		} );
	} );

t( 'the disk is asked before a dead connection is blamed', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var stash = source.slice( source.indexOf( 'function stash( job ) {' ),
		source.indexOf( 'function stashFile( job, file )' ) );
	assert.ok( stash.indexOf( 'usableBytes( job )' ) <
		stash.indexOf( 'fileForUpload( job )' ),
		'a file that cannot be read has to be found out before anything is sent' );
	assert.ok( /classifyStashFailure\( job, file, code, result, deferred \)/.test( stash ),
		'and a failed transfer has to be told apart from a lost connection' );
	var fn = source.slice( source.indexOf( 'function classifyStashFailure' ),
		source.indexOf( 'function stash( job ) {' ) );
	assert.ok( /String\( code \) !== 'http'/.test( fn ),
		'only an answerless request is worth a disk read' );
	assert.ok( /stillReadable\( sent \)/.test( fn ),
		'and the file actually handed to the transfer is the one to ask about' );
} );

ta( 'a change on disk is caught under coordinates rewritten in memory', function () {
	// Found 2026-10-16. A JPEG that is getting coordinates goes up as a File
	// made of its rewritten head, held in memory, with a slice of the original
	// behind it. When it changed on disk under its transfer, the probe read the
	// first byte, which is in memory and always reads, so the failure was taken
	// for a dropped connection, with a backoff, "api refused" in the log and,
	// once the backoff had run out, "http" on the row.
	assert.strictEqual( typeof fs.openAsBlob, 'function',
		'Node 20 or later, which can hold a file by reference as a browser does' );
	var os = require( 'os' ),
		dir = fs.mkdtempSync( path.join( os.tmpdir(), 'cbu-test-' ) ),
		state = transferState(),
		h = transferHarness( state ),
		moved, plain;
	function onDisk( id ) {
		var where = path.join( dir, id + '.jpg' );
		// Bigger than the head the rewrite reads, so the tail is on the disk.
		fs.writeFileSync( where, geotaggedJpeg( { size: 300 * 1024 } ) );
		return fs.openAsBlob( where, { type: 'image/jpeg' } ).then( function ( blob ) {
			var job = { id: id, name: id + '.jpg', state: 'new', attempts: 0,
				meta: { filename: id + '.jpg', description: 'x', location: '' } };
			state.jobs.push( job );
			state.blobs[ id ] = blob;
			return { job: job, where: where, blob: blob };
		} );
	}
	function sentWhileItChanged( file ) {
		state.transfer = function () {
			// Exported again over itself while the bytes were going up.
			fs.writeFileSync( file.where, geotaggedJpeg( { size: 310 * 1024, fill: 0x66 } ) );
			return jqDeferred().reject( 'http', {} ).promise( { abort: function () {} } );
		};
		return new Promise( function ( resolve ) {
			h.stash( file.job ).fail( resolve );
		} );
	}
	function tidy() {
		fs.rmSync( dir, { recursive: true, force: true } );
	}
	return Promise.all( [ onDisk( 'moved' ), onDisk( 'plain' ) ] ).then( function ( files ) {
		moved = files[ 0 ];
		plain = files[ 1 ];
		return h.ensureExif( state.jobs );
	} ).then( function () {
		moved.job.meta.location = '10.5 -66.9';
		assert.ok( h.exifCoordEdits( moved.job ), 'coordinates are to be written into this one' );
		assert.strictEqual( h.exifCoordEdits( plain.job ), null, 'and nothing into that one' );
		return sentWhileItChanged( moved );
	} ).then( function ( code ) {
		assert.ok( state.sent[ 0 ] && state.sent[ 0 ] !== moved.blob,
			'what went up was the rewritten file, not the one on disk' );
		assert.strictEqual( code, 'filechanged',
			'THE BUG: the change was taken for a dropped connection' );
		assert.ok( moved.job.bytesChanged, 'and the row asks for the file again' );
		return sentWhileItChanged( plain );
	} ).then( function ( code ) {
		assert.strictEqual( state.sent[ 1 ], plain.blob,
			'a file with nothing to write goes up as it is' );
		assert.strictEqual( code, 'filechanged', 'and a change to it is caught as before' );
		return Promise.all( [ h.stillReadable( null ), h.stillReadable( new Blob( [] ) ) ] );
	} ).then( function ( answers ) {
		assert.deepStrictEqual( answers, [ false, true ],
			'no file is not readable, and an empty one is asked without throwing' );
	} ).then( tidy, function ( error ) {
		// Gone whichever way it ended, an assertion that failed included.
		tidy();
		throw error;
	} );
} );

t( 'a file whose size changed can still be picked up again', function () {
	// The trap underneath the first one: identity is name|size|lastModified, so
	// the change that lost the bytes also stops the queue recognising the file
	// when it is offered back. Choosing the folder again listed the photograph
	// a second time and left the stuck row exactly as stuck.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	[ [ 'function bindFiles( files, announce )', 'sessions */' ],
		[ 'function addFiles( fileList )', 'function appendRow(' ]
	].forEach( function ( pair ) {
		var fn = source.slice( source.indexOf( pair[ 0 ] ),
			source.indexOf( pair[ 1 ], source.indexOf( pair[ 0 ] ) ) );
		assert.ok( /changed\[ (job|j)\.name \] = /.test( fn ),
			pair[ 0 ] + ' has to remember the changed files by name' );
		assert.ok( /\.bytesChanged &&/.test( fn ),
			pair[ 0 ] + ' must match by name ONLY for a file caught changing, ' +
			'or a second DSC_0042.jpg binds to the first one' );
		assert.ok( /adoptBytes\( /.test( fn ),
			pair[ 0 ] + ' has to take the new bytes properly, checkpoint and all' );
	} );
} );

ta( 'a changed file picked up again is no longer held by the refusal it earned',
	function () {
		// Found 2026-10-16. A file picked through the file box, with no copy
		// kept, changed on disk before it was sent, and its row said to press
		// the magnifier. Doing that, or adding the folder again, bound the
		// version that is there now and left the rest as the refusal had left
		// it. The row stayed stopped, which Publish passes over, it went on
		// asking for a magnifier that was no longer shown, and a file refused
		// while it was being sent ahead of time was never sent early again.
		var state = transferState(),
			h = transferHarness( state ),
			busy, other;
		function picked( id ) {
			var file = new NodeFile( [ geotaggedJpeg() ], id + '.jpg',
					{ type: 'image/jpeg', lastModified: 1 } ),
				job = { id: id, name: id + '.jpg', identity: h.identity( file ),
					state: 'new', attempts: 0,
					meta: { filename: id + '.jpg', description: 'x', location: '' } };
			state.jobs.push( job );
			state.rows[ id ] = {
				refreshStatus: function () {
					job.drawn = ( job.error || '' ) + '|' + job.state;
				},
				syncForm: function () {},
				updateNearbyVisibility: function () {}
			};
			// No handle and no copy kept, and the disk has moved on.
			state.blobs[ id ] = changedOnDisk( file );
			return { job: job, file: file };
		}
		function exportedAgain( id ) {
			return new NodeFile( [ geotaggedJpeg( { fill: 0x66, size: 90 } ) ], id + '.jpg',
				{ type: 'image/jpeg', lastModified: 2 } );
		}
		function lastSaved( id ) {
			return state.saved.filter( function ( record ) {
				return record.id === id;
			} ).pop();
		}
		var published = picked( 'published' ),
			early = picked( 'early' ),
			restored = picked( 'restored' );
		published.job.publishNow = true;
		h.processJob( published.job );
		h.prestashJob( early.job );
		h.processJob( restored.job );
		return eventually( h.idle, 'the three refusals' ).then( function () {
			assert.strictEqual( published.job.state, 'error', 'stopped by the refusal' );
			assert.strictEqual( published.job.errorCode, 'filechanged', 'for this reason' );
			assert.ok( /magnifier/.test( published.job.error ), 'which names the magnifier' );
			assert.strictEqual( early.job.state, 'new', 'the early one is only waiting' );
			assert.ok( early.job.prestashFailed, 'refused while it went ahead of time' );
			// Two found again by name, as exported again, and the third put
			// back exactly as it was picked, which a backup restore does.
			assert.strictEqual( h.bindFiles( [ exportedAgain( 'published' ),
				exportedAgain( 'early' ), restored.file ], false ), 3 );
			[ published.job, early.job, restored.job ].forEach( function ( job ) {
				assert.strictEqual( job.state, 'new',
					'THE BUG: ' + job.id + ' stayed ' + job.state + ' once picked up again' );
				assert.strictEqual( job.error, null, job.id + ' still said: ' + job.error );
				assert.strictEqual( job.errorCode, null, job.id + ' kept its code' );
				assert.strictEqual( job.attempts, 0, 'fresh bytes start a fresh ladder' );
				assert.ok( !job.publishNow, 'picking a file up is not pressing Publish' );
				assert.strictEqual( job.drawn, '|new', 'and the row was told' );
				assert.deepStrictEqual( lastSaved( job.id ),
					{ id: job.id, state: 'new', error: null, errorCode: null },
					'and so is a reload' );
			} );
			[ published.job, restored.job ].forEach( function ( job ) {
				assert.strictEqual( lib.notReadyReason( job ), null,
					job.id + ' is not held as stopped any more' );
			} );
			assert.ok( !early.job.prestashFailed, 'and the early one may go early again' );
			// A transfer mends itself through adoptBytes() as well, halfway,
			// and there the attempts already spent are what bounds the retries.
			busy = picked( 'busy' );
			busy.job.attempts = 3;
			busy.job.error = 'http';
			busy.job.errorCode = 'http';
			state.kept.busy = busy.file;
			return h.usableBytes( busy.job );
		} ).then( function ( how ) {
			assert.strictEqual( how, 'repaired', 'mended from the copy kept' );
			assert.strictEqual( busy.job.attempts, 3, 'the backoff is not handed back' );
			assert.strictEqual( busy.job.errorCode, 'http', 'nor the code it is climbing' );
			// Stopped for a change on disk by a version before this one, which
			// left the code behind when the file was picked up again. An edit
			// cleared the sentence, the file went up and Commons found a
			// duplicate. After a reload, Reconnect binds the same file again,
			// and the reason on the row now is the duplicate, which must stay.
			other = picked( 'other' );
			delete state.blobs.other;
			other.job.state = 'error';
			other.job.filekey = 'K9';
			other.job.offset = 0;
			other.job.errorCode = 'filechanged';
			other.job.warnings = { duplicate: [ 'Other.jpg' ] };
			other.job.error = 'Needs a decision, duplicate of Other.jpg';
			assert.strictEqual( h.bindFiles( [ other.file ], false ), 1, 'reconnected' );
			assert.strictEqual( other.job.state, 'error', 'still waiting for a decision' );
			assert.strictEqual( other.job.error, 'Needs a decision, duplicate of Other.jpg',
				'which is not the refusal of a changed file to take off' );
		} );
	} );

ta( 'a changed file is taken by its name only when no other file has that name',
	function () {
		// Found 2026-10-23. The batch came from '2026-10 Museum', and an older
		// one had left '2026-08 Trip' remembered before it. Both hold a
		// DSC_0042.JPG, two different photographs, and the Museum one was
		// exported again while it waited, with no copy kept. Reconnect reads
		// every remembered folder and hands bindFiles() the lot, Trip first,
		// and the Trip photograph was taken by its name for the Museum row.
		// Publish would have put it on Commons under that row's title. A file
		// another row holds was taken the same way, so one photograph would
		// have gone up under two names.
		var state = transferState(),
			h = transferHarness( state ),
			resolveObjectURL = require( 'buffer' ).resolveObjectURL;
		function picture( fill, size, when ) {
			return new NodeFile( [ geotaggedJpeg( { fill: fill, size: size } ) ],
				'DSC_0042.JPG', { type: 'image/jpeg', lastModified: when } );
		}
		var museum = picture( 0x11, 64, 1 ),
			exported = picture( 0x22, 90, 5 ),
			trip = picture( 0x33, 120, 3 ),
			groom = picture( 0x44, 150, 4 ),
			x = { id: 'x', name: 'DSC_0042.JPG', identity: h.identity( museum ),
				state: 'new', attempts: 0, bytesChanged: true,
				meta: { filename: 'Musee 01.jpg', description: 'x', location: '' } },
			y = { id: 'y', name: 'DSC_0042.JPG', identity: h.identity( groom ),
				state: 'new', attempts: 0,
				meta: { filename: 'Groom.jpg', description: 'y', location: '' } },
			before = URL.createObjectURL( museum );
		state.jobs.push( x, y );
		state.blobs.y = groom;
		// The row as bindThumb() leaves it, run as written.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		state.rows.x = {
			job: x,
			objectUrl: before,
			$thumb: { attr: function () {
				return this;
			}, show: function () {} },
			bindThumb: new Function( 'blobs', [
				'var Row = { prototype: {} };',
				source.slice( source.indexOf( '\tRow.prototype.bindThumb = function () {' ),
					source.indexOf( '\t// A removal takes with it the description' ) ),
				'return Row.prototype.bindThumb;'
			].join( '\n' ) )( state.blobs ),
			refreshStatus: function () {
				this.bindThumb();
			},
			syncForm: function () {},
			updateNearbyVisibility: function () {}
		};

		assert.deepStrictEqual(
			[ h.bindFiles( [ trip, exported ], true ), state.blobs.x, x.identity, state.notices ],
			[ 0, undefined, h.identity( museum ), [] ],
			'THE BUG: the Trip photograph was taken for the Museum row' );
		assert.strictEqual( x.nameAmbiguous, true, 'and the row is told why it still waits' );
		assert.deepStrictEqual( [ h.bindFiles( [ groom ], true ), state.blobs.x ],
			[ 0, undefined ], 'THE BUG: the photograph of another row was taken for it' );

		// The magnifier pointed at the Museum folder, which holds it alone.
		assert.deepStrictEqual( [ h.bindFiles( [ exported ], false ), state.blobs.x === exported,
			x.identity, x.bytesChanged, x.nameAmbiguous ],
		[ 1, true, h.identity( exported ), false, false ],
		'the version exported again is still taken, and the reason goes with it' );
		assert.deepStrictEqual( [ resolveObjectURL( state.rows.x.objectUrl ).size,
			resolveObjectURL( before ) ], [ exported.size, undefined ],
		'THE BUG: the row went on showing the photograph it replaced' );

		// Its own file back, after a file of the same name. Order does not
		// decide, and a file put back exactly as it was owes nothing to names.
		h.noteBytesChanged( x );
		assert.deepStrictEqual( [ h.bindFiles( [ trip, exported ], false ),
			state.blobs.x === exported, x.nameAmbiguous ], [ 1, true, false ],
		'the file it was given is taken back whatever comes before it' );

		// What the row says, which no harness here reaches. Reconnect would
		// read the same folders again, so it is not offered.
		var status = source.slice( source.indexOf( 'Row.prototype.refreshStatus = function' ),
				source.indexOf( 'Row.prototype.refreshTitle' ) ),
			branch = status.slice( status.indexOf( 'if ( job.bytesChanged && job.nameAmbiguous ) {' ),
				status.indexOf( '} else if ( job.bytesChanged ) {' ) ),
			said = branch.slice( branch.indexOf( 'notes.push(' ) );
		assert.ok( branch.indexOf( 'if ( job.bytesChanged && job.nameAmbiguous ) {' ) === 0 &&
			/^notes\.push\( 'This file changed on disk after it was picked, and ' \+\s*'its name was not enough to find it, since more than one file ' \+[\s\S]*'holds this file and no other of that name' \);\s*$/
				.test( said ) && said.indexOf( 'Reconnect' ) === -1,
		'the row says why it was left waiting, and points at the magnifier alone' );
		return h.ensureExif( [] );
	} );

t( 'a picture the browser cannot draw is taken off the row and out of its form',
	function () {
		// Found 2026-10-23. Commons takes TIFF scans and maps, and Chrome and
		// Firefox give a .tif the type image/tiff and cannot draw it, so its
		// row showed the broken-image sign and the open form kept a column
		// for it. Safari draws them, so what decides is the browser failing,
		// which is the img's error event here. The row's own lines are cut
		// out of the script and run on stand-in elements, and the bytes are
		// taken again through the real adoptBytes().
		var source = fs.readFileSync(
				path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
			resolveObjectURL = require( 'buffer' ).resolveObjectURL,
			state = transferState(),
			h = transferHarness( state ),
			made = 0;
		function cut( from, to ) {
			var a = source.indexOf( from ),
				b = source.indexOf( to, a );
			assert.ok( a !== -1 && b > a, 'could not cut ' + from );
			return source.slice( a, b );
		}
		// An img or a div, as much of one as these lines use.
		function element() {
			var el = { shown: true, src: null, classes: {}, handlers: [] };
			el.addClass = function ( name ) {
				el.classes[ name ] = true;
				return el;
			};
			el.removeClass = function ( name ) {
				delete el.classes[ name ];
				return el;
			};
			el.hide = function () {
				el.shown = false;
				return el;
			};
			el.show = function () {
				el.shown = true;
				return el;
			};
			el.attr = function ( name, value ) {
				el[ name ] = value;
				return el;
			};
			el.on = function ( name, fn ) {
				el.handlers.push( { name: name, fn: fn } );
				return el;
			};
			// What the browser does once it has tried to draw it and failed.
			el.fail = function () {
				el.handlers.forEach( function ( handler ) {
					if ( handler.name === 'error' ) {
						handler.fn.call( el );
					}
				} );
			};
			return el;
		}
		var Row = new Function( '$', 'URL', 'blobs', [
			'function Row( job ) {',
			'    var row = this;',
			'    this.job = job;',
			cut( "\t\tthis.$thumb = $( '<img>' ).addClass( 'cbu-thumb' )",
				'\t\t// The controls sit in a column of their own' ),
			'    this.bindThumb();',
			'}',
			cut( '\tRow.prototype.bindThumb = function () {',
				'\t// A removal takes with it the description' ),
			// The picture's part of buildForm, and nothing else of it.
			'Row.prototype.build = function () {',
			cut( "\t\tthis.$big = $( '<img>' ).addClass( 'cbu-big-thumb' )",
				'\t\tthis.body.$element.append(' ),
			'};',
			// All a redraw does to the picture.
			'Row.prototype.refreshStatus = function () { this.bindThumb(); };',
			'return Row;'
		].join( '\n' ) )( element, {
			createObjectURL: function ( file ) {
				made++;
				return URL.createObjectURL( file );
			}
		}, state.blobs );
		function tiff( name, when ) {
			return new NodeFile( [ 'II*' + name ], name,
				{ type: 'image/tiff', lastModified: when } );
		}
		// The row's picture, the form's picture, and whether its column is put away.
		function looks( row ) {
			return [ row.$thumb.shown, row.$big.shown,
				!!row.$imageCol.classes[ 'cbu-no-image' ] ];
		}
		// How many bytes an address still points at, or null for none.
		function bytesAt( url ) {
			var blob = url ? resolveObjectURL( url ) : null;
			return blob ? blob.size : null;
		}

		// Open already when the browser gives up.
		state.blobs.open = tiff( 'Map 1891.tif', 1 );
		var open = new Row( { id: 'open' } );
		open.build();
		assert.deepStrictEqual( looks( open ), [ true, true, false ],
			'offered to the browser like any picture, since Safari draws it' );
		open.$thumb.fail();
		assert.deepStrictEqual( looks( open ), [ false, false, true ],
			'THE BUG: the open form went on showing the broken picture' );

		// Shut when it gives up, and opened afterwards.
		state.blobs.scan = tiff( 'Map 1890.tif', 2 );
		var job = { id: 'scan', name: 'Map 1890.tif', state: 'new', attempts: 0,
				identity: h.identity( state.blobs.scan ), meta: { filename: 'Map 1890.tif' } },
			scan = state.rows.scan = new Row( job ),
			first = scan.objectUrl;
		state.jobs.push( job );
		scan.$thumb.fail();
		scan.refreshStatus();
		assert.deepStrictEqual( [ made, scan.objectUrl ], [ 2, first ],
			'no redraw makes another address only for it to fail again' );
		scan.build();
		assert.deepStrictEqual( looks( scan ), [ false, false, true ],
			'THE BUG: the broken-image sign stayed, and the form opened later kept a column for it' );

		// Taken again in the version on disk now, which draws, as a TIFF does
		// in Safari. adoptBytes() drops the old address and the redraw makes
		// the next one, and the form built after it shows that one.
		var again = tiff( 'Map 1890.tif', 9 );
		h.adoptBytes( job, again );
		scan.build();
		assert.deepStrictEqual( [ looks( scan ), bytesAt( scan.$big.src ), bytesAt( first ) ],
			[ [ true, true, false ], again.size, null ],
			'THE BUG: new bytes were held to the failure of the old ones' );
	} );

ta( 'a file mended in the middle of its retries keeps the attempts it has spent',
	function () {
		// The repair halfway through a transfer in the group above is held
		// back by its sentence alone, which says "http". Sending ahead of time
		// writes no sentence while it backs off, so there only the code tells
		// a file refused for changing on disk from one halfway up its ladder.
		// Found 2026-10-17 by mutation. Had the sentence been the only guard,
		// every repair inside a transfer would have started the ladder again,
		// and a file that a sync client keeps rewriting would have been sent
		// ahead of time for ever.
		var state = transferState(),
			h = transferHarness( state ),
			file = new NodeFile( [ geotaggedJpeg() ], 'synced.jpg',
				{ type: 'image/jpeg', lastModified: 1 } ),
			job = { id: 'synced', name: 'synced.jpg', identity: h.identity( file ),
				state: 'new', attempts: 0,
				meta: { filename: 'synced.jpg', description: 'x', location: '' } },
			seen = [];
		state.jobs.push( job );
		state.blobs.synced = file;
		// Kept in the browser, the way back once the disk has moved on.
		state.kept.synced = file;
		// Every connection drops, and each transfer notes what the job held
		// when its bytes set off.
		state.transfer = function () {
			seen.push( { attempts: job.attempts, state: job.state,
				error: job.error || null, errorCode: job.errorCode || null } );
			return jqDeferred().reject( 'http', {} ).promise( { abort: function () {} } );
		};
		function sendAhead( rewritten ) {
			if ( rewritten ) {
				state.blobs.synced = changedOnDisk( state.blobs.synced );
			}
			h.prestashJob( job );
			return eventually( h.idle, 'attempt ' + ( seen.length + 1 ) );
		}
		return sendAhead( false ).then( function () {
			return sendAhead( false );
		} ).then( function () {
			return sendAhead( false );
		} ).then( function () {
			assert.deepStrictEqual( [ job.attempts, job.error || null, job.errorCode || null ],
				[ 3, null, null ],
				'three dropped connections leave a count and neither a sentence nor a code' );
			// Rewritten on disk before the fourth, and mended inside it.
			return sendAhead( true );
		} ).then( function () {
			assert.strictEqual( seen.length, 4, 'the mended file was sent' );
			assert.deepStrictEqual( seen[ 3 ],
				{ attempts: 3, state: 'uploading', error: null, errorCode: null },
				'THE BUG: mending the bytes handed the backoff back' );
			assert.strictEqual( job.attempts, 4, 'so the ladder goes on from where it was' );
			return sendAhead( true );
		} ).then( function () {
			assert.strictEqual( job.attempts, 5, 'and on to its last rung' );
			assert.ok( job.prestashFailed,
				'and it comes to an end rather than sending the file for ever' );
			assert.strictEqual( job.errorCode, 'http', 'with the reason it ended on' );
		} );
	} );

/* --------------------------------------------------------------- copyFields */

t( 'copies only the requested fields', function () {
	var source = { description: 'Río Orinoco', date: '2026-01-02', author: 'A',
		license: 'self|cc-by-4.0', categories: [ 'Rivers' ] };
	var target = { description: '', date: '2026-08-01', author: 'B',
		license: 'self|cc-by-sa-4.0', categories: [] };
	lib.copyFields( target, source, [ 'description', 'categories' ] );
	assert.strictEqual( target.description, 'Río Orinoco' );
	assert.deepStrictEqual( target.categories, [ 'Rivers' ] );
	assert.strictEqual( target.date, '2026-08-01', 'date must be untouched' );
	assert.strictEqual( target.author, 'B', 'author must be untouched' );
} );

t( 'clones arrays so the files do not share one category list', function () {
	var source = { categories: [ 'Rivers' ] };
	var a = { categories: [] }, b = { categories: [] };
	lib.copyFields( a, source, [ 'categories' ] );
	lib.copyFields( b, source, [ 'categories' ] );
	a.categories.push( 'Venezuela' );
	assert.deepStrictEqual( b.categories, [ 'Rivers' ],
		'editing one file must not edit the others' );
	assert.deepStrictEqual( source.categories, [ 'Rivers' ],
		'the source must not be edited either' );
} );

t( 'an empty field list changes nothing', function () {
	var target = { description: 'keep me' };
	lib.copyFields( target, { description: 'nope' }, [] );
	assert.strictEqual( target.description, 'keep me' );
} );

/* ------------------------------------------------------------- copy down */

t( 'copying down reaches every file below, and none above', function () {
	var a = { id: 1, state: 'new' }, b = { id: 2, state: 'new' },
		c = { id: 3, state: 'stashed' },
		list = [ a, b, c ];
	assert.deepStrictEqual( lib.copyDownTargets( list, b ), [ c ] );
	assert.deepStrictEqual( lib.copyDownTargets( list, a ), [ b, c ] );
	assert.deepStrictEqual( lib.copyDownTargets( list, c ), [],
		'the last file has nothing below it' );
} );

t( 'copying down never writes onto a file already sent', function () {
	var a = { id: 1, state: 'new' },
		done = { id: 2, state: lib.STATES.DONE },
		flying = { id: 3, state: lib.STATES.PUBLISHING },
		d = { id: 4, state: lib.STATES.ERROR };
	var targets = lib.copyDownTargets( [ a, done, flying, d ], a );
	assert.deepStrictEqual( targets, [ d ],
		'a published page cannot be re-described from the queue' );
} );

t( 'a file the queue does not hold copies to nothing', function () {
	assert.deepStrictEqual( lib.copyDownTargets( [ { id: 1 } ], { id: 9 } ), [] );
} );

/*
 * The copy panel, run rather than read.
 *
 * Which files a copy writes to, which fields it carries and what Undo puts
 * back are decided by CopyPanel methods that need widgets, a dialog and a
 * notification, and none of those exist under Node. So the methods are cut
 * out of the source with everything they close over handed in as plain
 * objects that remember what they were told, the way runPump() does for
 * the queue. The filter's applyProblemFilter comes with them, because which
 * rows it hides decides where copying down may write.
 *
 * numberNames is the real one, so a test can read the names it gives, and
 * the check of the titles it asks for records which files were numbered.
 * toggle, suspend and resume come too, but toggle is a stand-in that does
 * nothing unless the test sets state.realToggle, because the copy ends by
 * closing the panel and most tests go on looking at it afterwards.
 */
function copyPanelHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.notices = [];
	state.rows = {};
	state.jobs.forEach( function ( job ) {
		state.rows[ job.id ] = {
			panel: { $element: { shown: true, toggle: function ( on ) {
				this.shown = on;
			} } },
			check: { setSelected: function () {} },
			syncForm: function () {},
			refreshStatus: function () {}
		};
	} );
	var env = {
		lib: lib,
		state: state,
		mw: { notify: function ( message, options ) {
			// run() hands over a span holding the sentence and the Undo link.
			state.notices.push( {
				text: typeof message === 'string' ? message :
					message.parts.filter( function ( part ) {
						return typeof part === 'string';
					} ).join( '' ),
				type: options && options.type,
				autoHide: options && options.autoHide
			} );
		} },
		$: function () {
			var el = {
				parts: [],
				attr: function () {
					return el;
				},
				text: function () {
					return el;
				},
				on: function ( type, handler ) {
					state.undo = function () {
						handler( { preventDefault: function () {} } );
					};
					return el;
				},
				append: function () {
					el.parts = [].slice.call( arguments );
					return el;
				}
			};
			return el;
		}
	};
	var made = new Function( 'env', [
		'var lib = env.lib, state = env.state, mw = env.mw, $ = env.$,',
		'    jobs = state.jobs, rows = state.rows, STATES = lib.STATES,',
		'    causeShown = "", api = state.api, dialog = null,',
		'    copyFields = lib.copyFields, copyDownTargets = lib.copyDownTargets,',
		'    syncDescriptionFields = lib.syncDescriptionFields,',
		'    descriptionList = lib.descriptionList, blankDescriptions = lib.blankDescriptions,',
		'    hasCopyableMeta = lib.hasCopyableMeta,',
		'    fieldsFromWikitext = lib.fieldsFromWikitext, plural = lib.plural,',
		'    seriesBase = lib.seriesBase, seriesWidth = lib.seriesWidth,',
		'    seriesNumber = lib.seriesNumber, nameFromPattern = lib.nameFromPattern,',
		'    extensionOf = lib.extensionOf;',
		'var dlg = { onlyProblems: { getValue: function () {',
		'    return !!state.filterOn; } } };',
		'function causeOf( job ) { return job.cause ? { key: job.cause } : null; }',
		'function selectedJobs() { return state.ticked || []; }',
		'function syncExifCoords() {}',
		'function saveJob() {}',
		'function refreshCategoriesUsed() {}',
		'function forgetNameVerdicts() {}',
		'function clearError() {}',
		'function checkTitles( run ) {',
		'    state.numbered = run.map( function ( job ) { return job.id; } ); }',
		// Which files a copy asked Commons about, templates, licences and
		// languages: every call, and the ids of the last one.
		'function checkTemplates( list ) {',
		'    state.templatesAsked = ( state.templatesAsked || [] ).concat( [ list ] );',
		'    state.templatesAskedIds = ( list || [] ).map( function ( job ) {',
		'        return job.id; } ); }',
		'function pump() {}',
		'function CopyPanel() {}',
		cut( '\tfunction shownByFilter( job ) {',
			'\t/**\n\t * Whether a file has anything worth copying onto other files.' ),
		cut( '\tfunction applyCopiedMeta( job, meta, fields ) {',
			'\t/**\n\t * Copy one file\'s metadata onto the files below it in the queue.' ),
		cut( '\tfunction numberNames(',
			'\tCopyPanel.prototype.loadExternal = function () {' ),
		cut( '\tCopyPanel.prototype.loadExternal = function () {',
			'\tfunction selectedJobs() {' ),
		cut( '\tfunction metaWritable( job ) {',
			'\t/** The ticked files that can still be written to. */' ),
		// The filter unticks what it hides through this.
		cut( '\tvar tickedByTool = false;', '\t/**\n\t * One file in the batch.' ),
		cut( '\t\tdlg.applyProblemFilter = function ( keepFocused ) {',
			'\t\tdlg.onlyProblems.on( \'change\'' ),
		'return { CopyPanel: CopyPanel, dlg: dlg,',
		'    showCause: function ( key ) { causeShown = key; } };'
	].join( '\n' ) )( env );
	function widget() {
		return {
			setLabel: function ( label ) {
				this.label = label;
			},
			setDisabled: function ( off ) {
				this.disabled = off;
			},
			setNotices: function ( notices ) {
				this.notices = notices;
			},
			setSelected: function ( on ) {
				this.value = on;
			},
			isSelected: function () {
				return !!this.value;
			},
			setValue: function ( value ) {
				this.value = value;
			},
			getValue: function () {
				return this.value;
			},
			// Whether it is on screen, which the panel decides for a file
			// that is alone in the list.
			toggle: function ( on ) {
				this.shown = on;
			},
			selectItemByData: function () {},
			focus: function () {
				this.focused = true;
			}
		};
	}
	var panel = new made.CopyPanel();
	panel.checks = lib.COPYABLE.map( function ( field ) {
		return { field: field, box: { isSelected: function () {
			return ( state.ticks || [] ).indexOf( field.key ) !== -1;
		} } };
	} );
	[ 'nameSeries', 'nameSeriesField', 'ontoBelow', 'ontoTicked', 'ontoWhat',
		'ontoField', 'apply', 'fromCommons', 'fromCommonsLoad', 'fromCommonsClear',
		'fromCommonsField' ].forEach( function ( name ) {
		panel[ name ] = widget();
	} );
	panel.panel = { $element: {
		0: {},
		is: function () {
			return !!state.panelOpen;
		},
		toggle: function ( on ) {
			state.panelOpen = !!on;
		},
		hide: function () {
			state.panelOpen = false;
		},
		show: function () {
			state.panelOpen = true;
		},
		trigger: function () {}
	} };
	if ( !state.realToggle ) {
		panel.toggle = function () {};
	}
	// What the constructor starts with.
	panel.onto = 'below';
	panel.from = 'here';
	panel.down = null;
	panel.external = null;
	panel.readTicket = 0;
	made.dlg.copyPanel = panel;
	return { panel: panel, dlg: made.dlg, showCause: made.showCause };
}

t( 'copying down writes only onto the rows the filter is showing', function () {
	// Found 2026-10-16. With "Show only the files that will not go" on, or a
	// cause chosen in the bar, the rows that are fine are hidden but still in
	// the queue, and copying down took its files from the queue. The arrow
	// on a visible row wrote over every hidden file below it, the labels
	// counted them, and a refused name anywhere below armed the numbering,
	// which then renamed the hidden files into the series as well.
	function file( n, extra ) {
		var job = { id: 'f' + n, state: lib.STATES.STASHED, meta: {
			filename: 'Plaza ' + n + '.jpg', description: 'Own words ' + n,
			lang: 'en', descriptions: [ { lang: 'en', text: 'Own words ' + n } ],
			categories: [ 'Own ' + n ] } };
		Object.keys( extra || {} ).forEach( function ( key ) {
			job[ key ] = extra[ key ];
		} );
		return job;
	}
	function ids( list ) {
		return list.map( function ( job ) {
			return job.id;
		} );
	}
	// Rows 0, 3, 6 and 9 are held back for a missing description and row 4
	// for a name Commons refuses, so the filter shows those five. The other
	// five are fine and hidden.
	var jobs = [ 0, 1, 2, 3, 4, 5, 6, 7, 8, 9 ].map( function ( n ) {
		return file( n, n === 4 ? { flagged: true, cause: 'name', nameProblem: true } :
			( n % 3 === 0 ? { flagged: true, cause: 'nodesc' } : null ) );
	} );
	jobs[ 3 ].meta.description = 'Shared caption';
	jobs[ 3 ].meta.descriptions = [ { lang: 'en', text: 'Shared caption' } ];
	var state = { jobs: jobs, ticks: [ 'description', 'categories' ], filterOn: true },
		h = copyPanelHarness( state );
	h.dlg.applyProblemFilter();
	h.panel.down = jobs[ 3 ];
	h.panel.labelTargets();
	h.panel.refreshLabels();
	assert.deepStrictEqual( {
		targets: ids( h.panel.belowHere() ),
		radio: h.panel.ontoBelow.label,
		button: h.panel.apply.label
	}, {
		targets: [ 'f4', 'f6', 'f9' ],
		radio: '3 files below it',
		button: 'Copy onto 3 files below it'
	}, 'the targets and both labels are the rows on screen' );

	h.panel.run();
	assert.deepStrictEqual( jobs.map( function ( job ) {
		return job.meta.description;
	} ), [ 'Own words 0', 'Own words 1', 'Own words 2', 'Shared caption',
		'Shared caption', 'Own words 5', 'Shared caption', 'Own words 7',
		'Own words 8', 'Shared caption' ],
	'THE BUG: the hidden files below it were written over too' );
	assert.ok( /Copied 2 fields to 3 files/.test( state.notices[ 0 ].text ),
		'and the notice counts what was written: ' + state.notices[ 0 ].text );
	state.undo();

	// One cause chosen in the bar hides the files held for any other. The
	// refused name on row 4 is out of sight now, so it must neither arm the
	// numbering nor be renamed by it.
	h.showCause( 'nodesc' );
	h.dlg.applyProblemFilter();
	h.panel.labelTargets();
	h.panel.nameSeries.setSelected( true );
	h.panel.run();
	assert.deepStrictEqual( { refused: h.panel.refusedNames, numbered: state.numbered },
		{ refused: 0, numbered: [ 'f3', 'f6', 'f9' ] },
	'a hidden row is neither counted as a refused name nor numbered' );
	h.panel.nameSeries.setSelected( false );

	// A source on Commons still puts the row itself first.
	h.panel.external = { title: 'File:Elsewhere.jpg', meta: { categories: [ 'X' ] } };
	assert.deepStrictEqual( ids( h.panel.belowHere() ), [ 'f3', 'f6', 'f9' ],
		'the row the panel was opened on, then the shown rows below it' );
	h.panel.external = null;

	// Switched off with the panel open, every file below is a target again,
	// and the label says so straight away rather than at the next redraw.
	state.filterOn = false;
	h.showCause( '' );
	state.panelOpen = true;
	h.dlg.applyProblemFilter();
	assert.deepStrictEqual( {
		targets: ids( h.panel.belowHere() ),
		radio: h.panel.ontoBelow.label
	}, {
		targets: [ 'f4', 'f5', 'f6', 'f7', 'f8', 'f9' ],
		radio: '6 files below it'
	}, 'without the filter nothing changes, and the panel follows the filter' );
} );

t( 'the numbering checkbox is actually wired to the renaming', function () {
	// It shipped once as a checkbox that did nothing: the run() rewrite that
	// read it failed to apply and nothing caught it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var run = source.slice( source.indexOf( 'CopyPanel.prototype.run = function' ),
		source.indexOf( 'function selectedJobs' ) );
	assert.ok( /numbering = this\.nameSeries\.isSelected\(\)/.test( run ) &&
		/numberNames\(/.test( run ),
		'the box has to reach numberNames, or it is decoration' );
	assert.ok( /snapshot\.job\.meta\.filename = snapshot\.filename/.test( run ),
		'undo has to put the old names back too' );
	assert.ok( /numbering && !source\.external/.test( run ),
		'a file already on Commons is not in the queue and cannot be renamed' );
} );

t( 'numbering never renames a file already sent, and the rest carry on from it', function () {
	// Found 2026-10-23. The copy arrow is on every row, published ones too,
	// and copying fields from one of them is a real use. But "Name, numbered"
	// put the source at the head of the run whatever its state, so a file
	// published as "Museo Alejandro Otero 05.jpg" had its record renamed to
	// "... 01.jpg" and the files below became 02 and 03, names the series
	// already holds on Commons. One still publishing went up under its old
	// name while its record took the 1, which also changed the name a failed
	// publish asks Commons about before it sends the file again.
	function file( id, state, name, refused ) {
		return { id: id, state: state, nameProblem: refused ? 'refused' : null,
			meta: { filename: name, description: 'Museo Alejandro Otero', lang: 'en',
				descriptions: [ { lang: 'en', text: 'Museo Alejandro Otero' } ],
				categories: [ 'Museo Alejandro Otero' ] } };
	}
	function names() {
		return jobs.map( function ( job ) {
			return job.meta.filename;
		} );
	}
	var keeps = 'Name, numbered: this file keeps its name and the rest carry on from it',
		source = file( 's', lib.STATES.DONE, 'Museo Alejandro Otero 05.jpg' ),
		jobs = [ source, file( 'a', lib.STATES.NEW, 'DSC 0042.jpg', true ),
			file( 'b', lib.STATES.NEW, 'DSC 0043.jpg', true ) ],
		state = { jobs: jobs, ticks: [ 'categories' ] },
		h = copyPanelHarness( state );
	h.panel.down = source;
	h.panel.nameSeries.setSelected( true );
	h.panel.labelTargets();
	h.panel.refreshLabels();
	assert.strictEqual( h.panel.nameSeriesField.label, keeps,
		'the box does not promise to make a published file the 1' );
	h.panel.run();
	assert.deepStrictEqual( {
		names: names(), numbered: state.numbered, written: source.editedAt
	}, {
		names: [ 'Museo Alejandro Otero 05.jpg', 'Museo Alejandro Otero 06.jpg',
			'Museo Alejandro Otero 07.jpg' ],
		numbered: [ 'a', 'b' ], written: undefined
	}, 'THE BUG: the published record became 01 and the rest took 02 and 03' );
	assert.ok( /Numbered 2 files after "Museo Alejandro Otero"/.test( state.notices[ 0 ].text ),
		'the notice counts the files renamed: ' + state.notices[ 0 ].text );
	state.undo();
	assert.deepStrictEqual( [ names(), source.editedAt ], [ [ 'Museo Alejandro Otero 05.jpg',
		'DSC 0042.jpg', 'DSC 0043.jpg' ], undefined ],
	'Undo gives back exactly the names it took, and never writes the published record' );

	// Still publishing, with no counter of its own. The rest start at 1, as
	// they do after a file read from Commons.
	source.state = lib.STATES.PUBLISHING;
	source.meta.filename = 'Museo Alejandro Otero.jpg';
	h.panel.run();
	assert.deepStrictEqual( names(), [ 'Museo Alejandro Otero.jpg',
		'Museo Alejandro Otero 1.jpg', 'Museo Alejandro Otero 2.jpg' ],
	'a file on its way to Commons keeps the name it is going with' );
	state.undo();

	// Taken out of the list while the panel stayed open on it, copying onto
	// the ticked files. Asked at the press, not at the opening.
	source.state = lib.STATES.NEW;
	source.meta.filename = 'Museo Alejandro Otero 05.jpg';
	jobs.splice( 0, 1 );
	state.ticked = jobs.slice();
	h.panel.onto = 'ticked';
	h.panel.refreshLabels();
	assert.strictEqual( h.panel.nameSeriesField.label, keeps,
		'the box says so for a file taken out of the list too' );
	h.panel.run();
	assert.deepStrictEqual( [ source.meta.filename ].concat( names() ), [
		'Museo Alejandro Otero 05.jpg', 'Museo Alejandro Otero 06.jpg',
		'Museo Alejandro Otero 07.jpg' ], 'a file no longer listed is not renamed' );
	state.undo();

	// A file still waiting is the 1 of the series, as it always was.
	jobs.unshift( source );
	state.ticked = [];
	h.panel.onto = 'below';
	h.panel.refreshLabels();
	assert.strictEqual( h.panel.nameSeriesField.label,
		'Name, numbered: this file becomes 1 and the rest follow' );
	h.panel.run();
	assert.deepStrictEqual( names(), [ 'Museo Alejandro Otero 01.jpg',
		'Museo Alejandro Otero 02.jpg', 'Museo Alejandro Otero 03.jpg' ],
	'a source that can still be renamed is numbered with the rest' );
} );

t( 'undoing a copy of the description alone gives every language back', function () {
	// Found 2026-10-16. Copying only "Description" runs the sync for that key,
	// which rebuilds the target's list of languages from the one text, as a
	// preset's description does. The undo held only `description`, so it put
	// the first language back and the second one stayed lost. applyPresetTo
	// had already been made to keep all three keys for the same reason.
	var from = { id: 's', state: lib.STATES.STASHED, meta: {
			filename: 'Shared.jpg', description: 'Shared caption', lang: 'es',
			descriptions: [ { lang: 'es', text: 'Shared caption' } ] } },
		onto = { id: 't', state: lib.STATES.STASHED, meta: {
			filename: 'Plaza.jpg', description: 'Plaza Bolívar', lang: 'es',
			descriptions: [ { lang: 'es', text: 'Plaza Bolívar' },
				{ lang: 'en', text: 'Bolívar Square' } ] } },
		was = JSON.parse( JSON.stringify( onto.meta ) ),
		state = { jobs: [ from, onto ], ticks: [ 'description' ] },
		h = copyPanelHarness( state );
	h.panel.down = from;
	h.panel.run();
	var copied = onto.meta.description;
	// And the copy itself keeps the other languages. Found the same day in
	// review: only the undo had been mended, and the English was still lost
	// for anyone who did not catch the notice in its five seconds.
	assert.deepStrictEqual( onto.meta.descriptions, [ { lang: 'es', text: 'Shared caption' },
		{ lang: 'en', text: 'Bolívar Square' } ], 'the English stays' );
	state.undo();
	assert.deepStrictEqual( {
		copied: copied,
		back: { description: onto.meta.description, lang: onto.meta.lang,
			descriptions: onto.meta.descriptions }
	}, {
		copied: 'Shared caption',
		back: { description: was.description, lang: was.lang,
			descriptions: was.descriptions }
	}, 'THE BUG: Undo put the Spanish back and lost the English' );
} );

t( 'a hash typed into the name box is explained, not silently eaten', function () {
	// Reported 2026-09-28: "I could add eg. ## to the filename and the upload
	// tool would fill them with ascending numbers". A # cannot be part of a
	// MediaWiki title, so sanitizeTitle turns it into a space, and the box was
	// deleting the hashes one keystroke at a time and saying nothing at all.
	// The numbering exists; the box just never pointed at it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.strictEqual( lib.sanitizeTitle( 'Wien ##.jpg' ), 'Wien.jpg',
		'the stripping stays: a title cannot carry one' );
	var handler = source.slice( source.indexOf( "this.fName = new OO.ui.TextInputWidget" ),
		source.indexOf( 'this.$descList' ) );
	assert.ok( /row\.hashTyped = row\.fName\.getValue\(\)\.indexOf\( '#' \) !== -1/
		.test( handler ), 'it is noticed before it is stripped' );
	// On the ROW, not on the job: it describes what was typed a moment ago and
	// saveJob would carry it into the next session, where the box no longer
	// holds a hash and the note would be about nothing.
	assert.ok( !/job\.hashTyped/.test( source ),
		'a note about the keystrokes must not survive a reload' );
	var status = source.slice( source.indexOf( 'Row.prototype.refreshStatus' ),
		source.indexOf( 'Row.prototype.refreshTitle' ) );
	assert.ok( /this\.hashTyped && job\.state !== STATES\.DONE/.test( status ) &&
		/Name the ticked/.test( status ),
		'and the note says where the numbering actually lives' );
	// The other end: a name arriving from the numbering itself clears it, or
	// the row would go on asking for the very thing that just happened.
	var fields = source.slice( source.indexOf( 'Row.prototype.syncFields = function' ),
		source.indexOf( 'this.fDate.setValue' ) );
	assert.ok( /this\.hashTyped = false/.test( fields ) );
} );

t( 'copying has two doors, a row and a file on Commons, and neither asks where it reads', function () {
	// It was three doors, and which files got written to depended on which one
	// you came through: the row button meant downwards, one menu entry meant
	// "the first ticked file onto the rest", and a third meant "a file on
	// Commons onto the ticked ones". Then one door, the row, with "Copy from"
	// asked inside. Asked on 2026-10-23: from a row the answer is that row, so
	// the question went, and the file on Commons came back as an action of its
	// own in the toolbar. Two doors, each with its source given.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( !/data: 'copyCommons'/.test( source ) && !/data: 'copy'/.test( source ),
		'neither copy lives in the selection menu' );
	assert.ok( source.indexOf( 'copyCommonsButton' ) === -1 &&
		source.indexOf( 'dlg.copyButton' ) === -1,
		'and the buttons of the old doors are gone, not just hidden' );
	var opens = source.match( /copyPanel\.toggle\( true/g ) || [];
	assert.strictEqual( opens.length, 1, 'one thing opens the panel on a row' );
	assert.ok( /function copyDownFrom[\s\S]{0,1200}copyPanel\.toggle\( true, source \)/
		.test( source ), 'and it is the button on the row' );
	var toolbar = source.slice( source.indexOf( "dlg.copyFromCommonsButton.on( 'click'" ),
		source.indexOf( 'dlg.setupButton = new' ) );
	assert.ok( /copy\.openFromCommons\(\);/.test( toolbar ),
		'the toolbar opens it on a file on Commons' );
	assert.ok( /dlg\.renameButton,\s*dlg\.copyFromCommonsButton,/.test( source ),
		'beside the other action on the ticked files' );
	var ctor = source.slice( source.indexOf( 'function CopyPanel()' ),
		source.indexOf( 'function seriesBase' ) );
	assert.ok( /data: 'below'/.test( ctor ) && /data: 'ticked'/.test( ctor ),
		'the destination is a question in the panel, not a choice of door' );
	assert.ok( !/data: 'here'/.test( ctor ) && !/label: 'Copy from'/.test( ctor ),
		'THE BUG: where it reads was asked, with one answer that mattered' );
	assert.ok( !/Or copy from a file already on Commons/.test( source ),
		'nothing dangles an alternative off a source already given' );
} );

t( 'the copy panel refuses nothing at the door', function () {
	// Both old refusals stopped the panel from opening at all. An empty row is
	// still the way in to copying from a file already on Commons, and the last
	// row in the list can still copy onto the ticked files, so neither is a
	// reason to refuse. What is missing is said inside, where it can be fixed.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var door = source.slice( source.indexOf( 'function copyDownFrom(' ),
		source.indexOf( 'function copyDownFrom(' ) + 1400 );
	assert.ok( !/hasCopyableMeta/.test( door ) && !/copyDownTargets/.test( door ),
		'the door does not judge the file or the list' );
	var plan = source.slice( source.indexOf( 'CopyPanel.prototype.plan =' ),
		source.indexOf( 'CopyPanel.prototype.refreshLabels' ) );
	assert.ok( /this\.down && hasCopyableMeta\( this\.down\.meta \)/.test( plan ),
		'an empty row is still not a source, it just fails later and says so' );
	var run = source.slice( source.indexOf( 'CopyPanel.prototype.run = function' ),
		source.indexOf( 'function selectedJobs' ) );
	assert.ok( /if \( !source \)[\s\S]{0,300}nothing on this file to copy/.test( run ),
		'and pressing Copy on an empty row says which of the two is missing' );
	// Since 2026-10-23 the refusal has a second answer, for a file on Commons
	// asked for and not read yet. The row is not the source then, whatever it
	// holds, so its sentence would send the user to describe the wrong file.
	// Both are run, not read, in "asking for a file on Commons copies nothing
	// until it has been read".
	assert.ok( /if \( !source \) \{\s*mw\.notify\( this\.from === 'commons' \?\s*'Nothing has been read from Commons yet\./
		.test( run ), 'and asked for a file on Commons, it says to read that file' );
} );

t( 'the row stops being excluded the moment it stops being the source', function () {
	// Copying onto the ticked files is new, and the file the panel was opened
	// on may well be ticked itself. While it is the source, writing its own
	// metadata back over it is a no-op that makes the count above the panel a
	// lie, so it is left out. Name a file on Commons and that reason is gone:
	// the row is then an ordinary file the user ticked, and leaving it out
	// loses one of the files they asked for. With a one file batch it lost
	// every route at once, both destinations greyed out and Copy answering
	// "Tick the files to copy onto." over a ticked file.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// Anchored on the next method by name, not on a later one that begins
	// with the same word: labelTargets used to carry a byte-identical copy of
	// this filter, so a slice that ran over it passed whatever targetsNow did.
	var writable = source.slice( source.indexOf( 'CopyPanel.prototype.writable' ),
		source.indexOf( 'CopyPanel.prototype.belowHere' ) );
	assert.ok( /\( !!this\.external \|\| job !== this\.down \)/.test( writable ),
		'the row is excluded only while it is the source' );
	// The rule about a file that has already been sent is one function now,
	// because three other doors had their own version of it: the preset bar
	// applied to published files without a word while dragging the same
	// preset onto one refused, and the rename panel spent numbers on files
	// that keep the title they went up with.
	assert.ok( /metaWritable\( job \)/.test( writable ),
		'and a file already sent cannot be written to, through the shared rule' );
	var rule = source.slice( source.indexOf( '\tfunction metaWritable( job ) {' ),
		source.indexOf( '\tfunction writableSelection() {' ) );
	assert.ok( /STATES\.DONE/.test( rule ) && /STATES\.PUBLISHING/.test( rule ),
		'which is what that rule says' );

	// One test of the rule, not one per caller: both destinations and both
	// labels have to go through it, or the count and the copy disagree.
	var targets = source.slice( source.indexOf( 'CopyPanel.prototype.targetsNow' ),
		source.indexOf( 'CopyPanel.prototype.writable' ) );
	assert.ok( /self\.writable\( job \)/.test( targets ) &&
		!/job !== self\.down/.test( targets ),
		'targetsNow asks the rule rather than repeating it' );
	var labels = source.slice( source.indexOf( 'CopyPanel.prototype.labelTargets' ),
		source.indexOf( 'CopyPanel.prototype.plan =' ) );
	assert.ok( /self\.writable\( job \)/.test( labels ) &&
		!/job !== self\.down/.test( labels ),
		'and so does the label that counts them' );

	// Downwards has the same hole: with a source on Commons the row below
	// which everything sits is itself a file to write to.
	var below = source.slice( source.indexOf( 'CopyPanel.prototype.belowHere' ),
		source.indexOf( 'CopyPanel.prototype.destinationText' ) );
	assert.ok( /this\.external && this\.writable\( this\.down \)/.test( below ) &&
		/\[ this\.down \]\.concat\( rest \)/.test( below ),
		'so it joins the files below it, and the button says "this file and"' );
} );

t( 'the numbering sentence and the numbering box say the same thing', function () {
	// The heading says '... so "Name, numbered" is ticked below', and the box
	// was only ever ticked when the panel opened. Choosing the other
	// destination re-counted the refused names and rewrote that sentence
	// without touching the box, so a batch could go up under the very names
	// Commons had refused, with a sentence on screen saying it would not.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var choose = source.slice( source.indexOf( "this.ontoWhat.on( 'choose'" ),
		source.indexOf( 'this.ontoField = new' ) );
	assert.ok( /self\.labelTargets\(\)/.test( choose ) &&
		/if \( self\.refusedNames \) \{\s*self\.nameSeries\.setSelected\( true \)/
			.test( choose ),
		'changing the destination re-counts, then arms the box the sentence ' +
			'promises' );
	var counts = source.slice( source.indexOf( 'CopyPanel.prototype.labelTargets' ),
		source.indexOf( 'CopyPanel.prototype.plan =' ) );
	assert.ok( /this\.refusedNames =/.test( counts ),
		'and the count lives in the one method that runs on every move' );
	assert.strictEqual(
		( source.match( /refusedNames = this\.targetsNow\(\)|refusedNames = self\.targetsNow\(\)/g ) || [] ).length,
		1, 'counted once, not in three places that each go stale differently' );
	assert.ok( !/setSelected\( false \)/.test( choose ),
		'and never takes away a tick the user put there' );
	var labels = source.slice( source.indexOf( 'CopyPanel.prototype.refreshLabels' ),
		source.indexOf( 'CopyPanel.prototype.savePreset' ) );
	assert.ok( /this\.nameSeries\.isSelected\(\)/.test( labels ),
		'the note reads the box instead of assuming it' );
	assert.ok( /worth ticking/.test( labels ),
		'and has something true to say when the box is empty' );
	assert.ok( /nameSeriesField\.setNotices\(/.test( labels ),
		'and it hangs off that box rather than trailing a sentence about ' +
			'something else' );
} );

t( 'a file already on Commons can be the thing copied from', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var load = source.slice( source.indexOf( 'CopyPanel.prototype.loadExternal' ),
		source.indexOf( 'CopyPanel.prototype.plan =' ) );
	assert.ok( /fieldsFromWikitext\(/.test( load ),
		'the page is read with the same parser the code tab uses' );
	assert.ok( /delete parsed\.meta\.filename/.test( load ),
		'the name belongs to the file it was read from and must not travel' );
	var plan = source.slice( source.indexOf( 'CopyPanel.prototype.plan =' ),
		source.indexOf( 'CopyPanel.prototype.refreshLabels' ) );
	assert.ok( !/picked\.slice\( 1 \)/.test( plan ) && !/picked\[ 0 \]/.test( plan ),
		'no row is given up to be the source: the rule that the first ticked ' +
			'file was the source is what the one door got rid of' );
	// There are four branches since 2026-10-23. They are a page read from
	// Commons, a file on Commons asked for and not read yet, which has no
	// source at all, this file, and nothing to copy from.
	assert.ok( ( plan.match( /targets: targets/g ) || [] ).length === 4,
		'every branch writes to the same list, whatever the source is' );
} );

t( 'asking for a file on Commons copies nothing until it has been read', function () {
	// Found 2026-10-23. With "A file already on Commons" chosen and no page
	// read yet, plan() fell back to the row the panel was opened on. Copy
	// pressed before "Read it", after a read that failed or after "Choose
	// another file" sent no request, wrote the row over every file below it
	// and, with "Name, numbered" ticked for their refused names, renamed the
	// row and the files after the row's own name. The button read "Copy onto
	// 2 files below it" and nothing on the panel said a page was missing.
	function file( n, words ) {
		return { id: 'r' + n, state: lib.STATES.STASHED,
			nameProblem: n > 1 ? 'refused' : null,
			meta: { filename: 'R ' + n + '.jpg', description: words, lang: 'en',
				descriptions: [ { lang: 'en', text: words } ], categories: [ words ] } };
	}
	function names() {
		return jobs.map( function ( job ) {
			return [ job.meta.filename, job.meta.description, job.meta.categories ];
		} );
	}
	var jobs = [ file( 1, 'Entrance hall' ), file( 2, 'Museum facade' ),
			file( 3, 'Museum garden' ) ],
		was = names(),
		readFirst = 'Nothing has been read from Commons yet. Name the file and ' +
			'press "Read it".',
		state = { jobs: jobs, ticks: [ 'description', 'categories' ] },
		h = copyPanelHarness( state );
	h.panel.down = jobs[ 0 ];
	h.panel.from = 'commons';
	h.panel.fromCommons.setValue( 'Museo Alejandro Otero 01.jpg' );
	h.panel.nameSeries.setSelected( true );
	h.panel.labelTargets();
	h.panel.refreshLabels();
	assert.deepStrictEqual( {
		source: h.panel.plan().source,
		button: h.panel.apply.label,
		notice: h.panel.fromCommonsField.notices
	}, {
		source: null,
		button: 'Copy',
		notice: [ readFirst ]
	}, 'THE BUG: the row stood in for the page, and the button promised the copy' );

	h.panel.run();
	assert.deepStrictEqual( {
		files: names(), numbered: state.numbered, said: state.notices
	}, {
		files: was, numbered: undefined,
		said: [ { text: readFirst, type: 'warn', autoHide: undefined } ]
	}, 'Copy writes nothing, renames nothing, and says which answer is missing' );
	state.notices = [];
	h.panel.savePreset();
	assert.deepStrictEqual( state.notices.map( function ( notice ) {
		return notice.text;
	} ), [ readFirst ], 'and a preset is not made out of the row either' );

	// The other answer is as it was. This file, described, is the source.
	h.panel.from = 'here';
	h.panel.nameSeries.setSelected( false );
	h.panel.refreshLabels();
	assert.deepStrictEqual( [ h.panel.plan().source, h.panel.apply.label,
		h.panel.ontoField.notices ], [ jobs[ 0 ], 'Copy onto 2 files below it', [] ],
	'"This file" still copies this file' );
} );

t( 'the copy panel copies from the row it was opened on, and asks nothing about it', function () {
	// Asked on 2026-10-23: the panel is opened from a row, so what it copies
	// is always that row's file, and "Copy from" was a question in the way.
	// Its other answer, a file already on Commons, is the toolbar's action
	// now, and the name box is shown only there. And a panel left open on a
	// row while the list goes down to one file is closed, as that file has
	// no copy button and nothing to copy onto.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var ctor = source.slice( source.indexOf( 'function CopyPanel()' ),
		source.indexOf( 'function seriesBase' ) );
	var toggle = source.slice( source.indexOf( 'CopyPanel.prototype.toggle' ),
		source.indexOf( 'CopyPanel.prototype.openFromCommons' ) );
	assert.ok( ctor.indexOf( 'this.fromField' ) === -1 &&
		/this\.fromCommonsField\.toggle\( false \);\s*this\.ontoField\.toggle\( true \);/
			.test( toggle ), 'THE BUG: the panel asked where it copies from' );
	// Asked the same day: "Save these fields as a preset" could be just
	// "Save as preset", on the panel and on the row's form alike.
	assert.deepStrictEqual( [ ( source.match( /label: 'Save as preset'/g ) || [] ).length,
		/Save these fields as a preset/.test( source ) ], [ 2, false ] );
	var summary = source.slice( source.indexOf( '\tfunction updateSummary() {' ),
		source.indexOf( '\tfunction onWorkspacePage() {' ) );
	var shown = summary.slice( summary.indexOf( 'dialog.copyPanel.panel.$element.is' ) );
	assert.ok( /if \( jobs\.length < 2 && dialog\.copyPanel\.down \) \{\s*dialog\.copyPanel\.toggle\( false \);/
		.test( shown ), 'a panel open on a row closes when one file is left' );
	var resume = source.slice( source.indexOf( 'CopyPanel.prototype.resume' ),
		source.indexOf( 'CopyPanel.prototype.loadExternal' ) );
	assert.ok( /this\.down && \( jobs\.indexOf\( this\.down \) === -1 \|\| jobs\.length < 2 \) \) \{\s*this\.toggle\( false \);/
		.test( resume ), 'and is not opened again after a detour that left one file' );

	// Why Copy cannot work yet is said at the top, where the question was.
	var empty = { id: 'e', state: lib.STATES.NEW, meta: { filename: 'Empty.jpg' } },
		other = { id: 'o', state: lib.STATES.NEW, meta: { filename: 'Other.jpg',
			description: 'Plaza', lang: 'es', descriptions: [ { lang: 'es', text: 'Plaza' } ] } },
		state = { jobs: [ empty, other ], ticks: [ 'description' ] },
		h = copyPanelHarness( state ),
		nothing = 'There is nothing on this file to copy yet. Describe it first.';
	h.panel.down = empty;
	h.panel.labelTargets();
	h.panel.refreshLabels();
	assert.deepStrictEqual( h.panel.ontoField.notices, [ nothing ],
		'no word of a file on Commons, which is not offered' );
	h.panel.run();
	assert.deepStrictEqual( [ state.notices.map( function ( notice ) {
		return notice.text;
	} ), other.meta.description ], [ [ nothing ], 'Plaza' ],
	'and Copy says the same, writing nothing' );
} );

t( 'copying from a file on Commons is an action of its own, onto the ticked files', function () {
	// Asked for back on 2026-10-23 as an action of its own, once the row's
	// panel had stopped asking where it reads. The toolbar opens the panel on
	// a file already on Commons: its name is asked at the top, the ticked
	// files are what it writes onto, and its fields can be kept as a preset
	// with nothing ticked.
	function file( id ) {
		return { id: id, state: lib.STATES.NEW,
			meta: { filename: id + '.jpg', description: '', categories: [] } };
	}
	var a = file( 'A' ),
		b = file( 'B' ),
		state = { jobs: [ a, b ], ticks: [ 'categories' ], ticked: [], realToggle: true },
		h = copyPanelHarness( state ),
		panel = h.panel;
	panel.openFromCommons();
	assert.deepStrictEqual( {
		from: panel.from, onto: panel.onto, down: panel.down,
		name: panel.fromCommonsField.shown, where: panel.ontoField.shown,
		caret: !!panel.fromCommons.focused, said: panel.fromCommonsField.notices,
		button: panel.apply.label, series: panel.nameSeriesField.label
	}, {
		from: 'commons', onto: 'ticked', down: null, name: true, where: false,
		caret: true, said: [ 'Nothing has been read from Commons yet. Name the file ' +
			'and press "Read it".' ], button: 'Copy',
		series: 'Name them after the file on Commons, numbered 1, 2, 3\u2026'
	}, 'the name is asked, where it copies to is not' );

	// A page read and nothing ticked yet. Copy waits, a preset does not.
	panel.external = { title: 'File:Museo Alejandro Otero 01.jpg',
		meta: { categories: [ 'Museo Alejandro Otero' ] } };
	panel.labelTargets();
	panel.refreshLabels();
	assert.deepStrictEqual( [ panel.fromCommonsField.notices, panel.apply.label,
		panel.nameSeriesField.label ],
	[ [ 'Tick the files to copy it onto, or keep its fields as a preset.' ], 'Copy',
		'Name them after the file on Commons, numbered 1, 2, 3\u2026' ] );
	// Coming back from the preset editor with nothing ticked, it still writes
	// onto the ticked files, and not onto the files below a row it has not got.
	panel.suspend();
	panel.resume();
	assert.strictEqual( panel.onto, 'ticked', 'the detour keeps the destination' );
	state.ticked = [ a, b ];
	panel.labelTargets();
	panel.refreshLabels();
	assert.deepStrictEqual( [ panel.fromCommonsField.notices, panel.apply.label ],
		[ [], 'Copy onto 2 ticked files' ] );
	panel.run();
	assert.deepStrictEqual( [ a.meta.categories, b.meta.categories ],
		[ [ 'Museo Alejandro Otero' ], [ 'Museo Alejandro Otero' ] ],
	'both ticked files are given what the page says' );

	// The row's button still means that row, asking where to and no name.
	panel.toggle( true, a );
	assert.deepStrictEqual( { from: panel.from, name: panel.fromCommonsField.shown,
		where: panel.ontoField.shown, read: panel.external },
	{ from: 'here', name: false, where: true, read: null } );
} );

t( 'copying from a page on Commons leaves alone what the page does not say', function () {
	// Found 2026-10-16 on a University of Washington scan whose licence is the
	// permission parameter of its Photograph template, with no licence
	// section at all, the shape of five in fifty random file pages. The
	// reader leaves the licence out of what it read, and Copy, with Licence
	// ticked as it is by default, wrote that gap over every file, which then
	// published the default own work CC BY-SA licence beside a public domain
	// tag. Nothing said the licence had not been read.
	var b = '{' + '{',
		e = '}' + '}',
		page = '==' + b + 'int:filedesc' + e + '==\n' + b + 'Photograph\n' +
			'|photographer=' + b + 'unknown|author' + e + '\n' +
			'|description=' + b + 'en|1=Northern Pacific Railway grading crew' + e + '\n' +
			'|date=1879\n' +
			'|source=' + b + 'UWASH-TRANSPORTATION-source' + e + '\n' +
			'|permission=' + b + 'PD-US-expired' + e + '\n' + e + '\n\n' +
			'[' + '[Category:Northern Pacific Railway]]\n',
		usual = lib.COPYABLE.filter( function ( f ) {
			return !f.off;
		} ).map( function ( f ) {
			return f.key;
		} ),
		cc0 = { id: 'a', state: lib.STATES.STASHED, meta: { filename: 'Scan 1.jpg',
			license: 'self|cc-zero', licenseCustom: '' } },
		pd = { id: 'b', state: lib.STATES.STASHED, meta: { filename: 'Scan 2.jpg',
			license: lib.CUSTOM_LICENSE, licenseCustom: b + 'PD-US-expired' + e } },
		state = { jobs: [ cc0, pd ], ticks: usual, api: { get: function () {
			return { then: function ( ok ) {
				ok( { query: { pages: [ {
					title: 'File:Northern Pacific Railway grading crew.jpg',
					revisions: [ { slots: { main: { content: page } } } ]
				} ] } } );
				return { always: function ( fn ) {
					fn();
				} };
			} };
		} } },
		h = copyPanelHarness( state );
	h.panel.down = cc0;
	h.panel.fromCommons.setValue( 'File:Northern Pacific Railway grading crew.jpg' );
	h.panel.loadExternal();
	var read = state.notices[ 0 ];
	assert.ok( read.type === 'warn' &&
		/there is no licence template on the page/.test( read.text ) &&
		/Photograph\W+block/.test( read.text ) &&
		/Tick the fields to copy, then press Copy\.$/.test( read.text ),
	'what the page could not give is said beside what it gave: ' + read.text );

	state.notices = [];
	h.panel.run();
	assert.deepStrictEqual( {
		licences: [ lib.licenseWikitext( cc0.meta ), lib.licenseWikitext( pd.meta ) ],
		descriptions: [ cc0.meta.description, pd.meta.description ],
		categories: pd.meta.categories
	}, {
		licences: [ b + 'self|cc-zero' + e, b + 'PD-US-expired' + e ],
		descriptions: [ 'Northern Pacific Railway grading crew',
			'Northern Pacific Railway grading crew' ],
		categories: [ 'Northern Pacific Railway' ]
	}, 'THE BUG: both files published the default licence instead of their own' );
	assert.ok( /^Copied 9 fields to 2 files/.test( state.notices[ 0 ].text ),
		'the count is of the fields the page had: ' + state.notices[ 0 ].text );

	// Ticked fields the page has none of copy nothing, and say why.
	var parsed = lib.fieldsFromWikitext( page, {} ),
		lone = { id: 'c', state: lib.STATES.STASHED, meta: { filename: 'Scan 3.jpg',
			license: 'self|cc-zero', licenseCustom: '' } },
		quiet = { jobs: [ lone ], ticks: [ 'license', 'licenseCustom' ] },
		h2 = copyPanelHarness( quiet );
	h2.panel.down = lone;
	h2.panel.external = { title: 'File:Northern Pacific Railway grading crew.jpg',
		meta: parsed.meta };
	h2.panel.run();
	assert.deepStrictEqual( [ lone.meta.license, quiet.notices[ 0 ].type,
		/says nothing about the fields ticked/.test( quiet.notices[ 0 ].text ) ],
	[ 'self|cc-zero', 'warn', true ], 'nothing is written and the reason is given' );

	// A row in the queue is copied as it stands. An empty field on it is one
	// the user can see, so copying it is meant.
	var row = { id: 'r', state: lib.STATES.STASHED, meta: { filename: 'Mine.jpg',
			description: 'Mine', license: 'self|cc-zero' } },
		below = { id: 'q', state: lib.STATES.STASHED, meta: { filename: 'Below.jpg',
			extra: 'Written by hand', license: 'self|cc-by-4.0' } },
		h3 = copyPanelHarness( { jobs: [ row, below ], ticks: [ 'extra', 'license' ] } );
	h3.panel.down = row;
	h3.panel.run();
	assert.deepStrictEqual( [ below.meta.extra, below.meta.license ],
		[ undefined, 'self|cc-zero' ],
	'only a page read from Commons has its missing fields left out' );
} );

t( 'a page read from Commons does not outlive the copy it was read for', function () {
	// Found 2026-10-23. Closing the panel dropped the page, opening it did
	// not, and the copy arrow on another row opens it without closing it. So
	// "This file" was shown chosen while the page stood behind it, and Copy
	// wrote the beach over the very row the user meant to copy, and over the
	// rows below. An answer that came back after Cancel, after "This file"
	// or behind a later read was applied all the same, ticking the numbering
	// as it went.
	var b = '{' + '{',
		e = '}' + '}';
	function page( words, category ) {
		return '==' + b + 'int:filedesc' + e + '==\n' + b + 'Information\n' +
			'|description=' + b + 'en|1=' + words + e + '\n' +
			'|author=Someone\n' + e + '\n\n[' + '[Category:' + category + ']]\n';
	}
	function file( n, words ) {
		return { id: 'r' + n, state: lib.STATES.STASHED, meta: {
			filename: 'R ' + n + '.jpg', description: words, lang: 'en',
			descriptions: [ { lang: 'en', text: words } ],
			categories: words ? [ 'Museo Alejandro Otero' ] : [] } };
	}
	// Each read waits until the test answers it, in whatever order.
	var reads = [],
		jobs = [ file( 1, '' ), file( 2, 'Museum facade' ), file( 3, 'Museum hall' ),
			file( 4, 'Museum garden' ) ],
		state = { jobs: jobs, ticks: [ 'description', 'categories', 'author' ],
			realToggle: true, api: { get: function ( params ) {
				var read = { title: params.titles };
				reads.push( read );
				return { then: function ( ok ) {
					read.ok = ok;
					return { always: function ( fn ) {
						read.always = fn;
					} };
				} };
			} } },
		h = copyPanelHarness( state );
	function answer( read, words, category ) {
		read.ok( { query: { pages: [ { title: read.title,
			revisions: [ { slots: { main: { content: page( words, category ) } } } ] } ] } } );
		read.always();
	}
	function ask( name ) {
		h.panel.from = 'commons';
		h.panel.fromCommons.setValue( name );
		h.panel.loadExternal();
		return reads[ reads.length - 1 ];
	}
	function descriptions() {
		return jobs.map( function ( job ) {
			return job.meta.description;
		} );
	}

	// The beach is read on the empty row, then the arrow on the next row is
	// pressed to copy that row down instead.
	h.panel.toggle( true, jobs[ 0 ] );
	answer( ask( 'Beach.jpg' ), 'A beach in Galicia', 'Beaches of Galicia' );
	assert.ok( h.panel.external, 'the page was read' );
	h.panel.toggle( true, jobs[ 1 ] );
	assert.deepStrictEqual( [ h.panel.external, h.panel.from, h.panel.plan().source ],
		[ null, 'here', jobs[ 1 ] ], 'opening on another row starts from that row' );
	h.panel.run();
	assert.deepStrictEqual( descriptions(), [ '', 'Museum facade', 'Museum facade',
		'Museum facade' ], 'THE BUG: the beach went over the row being copied, ' +
		'and over the rows below it' );
	state.undo();

	// Cancel pressed before the answer lands.
	state.notices = [];
	h.panel.toggle( true, jobs[ 0 ] );
	var late = ask( 'Beach.jpg' );
	assert.ok( h.panel.fromCommonsLoad.disabled, 'the read is on its way' );
	h.panel.toggle( false );
	answer( late, 'A beach in Galicia', 'Beaches of Galicia' );
	assert.deepStrictEqual( {
		external: h.panel.external, numbering: h.panel.nameSeries.isSelected(),
		button: h.panel.fromCommonsLoad.disabled, said: state.notices.length
	}, { external: null, numbering: false, button: false, said: 0 },
	'a late answer changes nothing, says nothing, and gives the button back' );
	// The row opened next copies itself, not the beach.
	h.panel.toggle( true, jobs[ 1 ] );
	late = ask( 'Beach.jpg' );
	h.panel.toggle( true, jobs[ 1 ] );
	answer( late, 'A beach in Galicia', 'Beaches of Galicia' );
	assert.deepStrictEqual( [ h.panel.external, h.panel.plan().source ],
		[ null, jobs[ 1 ] ], 'nor does one that lands after the panel is opened again' );

	// Two reads, the second answered first. The one asked for last counts.
	h.panel.toggle( true, jobs[ 0 ] );
	var first = ask( 'Beach.jpg' ),
		second = ask( 'Museo Alejandro Otero 01.jpg' );
	answer( second, 'Museo Alejandro Otero, the building', 'Museo Alejandro Otero' );
	answer( first, 'A beach in Galicia', 'Beaches of Galicia' );
	assert.strictEqual( h.panel.external && h.panel.external.title,
		'File:Museo Alejandro Otero 01.jpg', 'the earlier read cannot overwrite the later' );

	// "Choose another file" changes the question too. It lives in the
	// constructor, which needs OOUI, so it is read.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var clear = source.slice( source.indexOf( "this.fromCommonsClear.on( 'click'" ),
		source.indexOf( 'this.ontoBelow = new' ) );
	assert.ok( /\n\t+self\.external = null;\n\t+self\.readTicket\+\+;\n/.test( clear ),
		'"Choose another file" drops a read on its way as well as one read' );
} );

t( 'copying down asks which fields, in the same panel as copying to selected', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function copyDownFrom(' ),
		source.indexOf( 'function copyDownFrom(' ) + 1400 );
	assert.ok( /copyPanel\.toggle\( true, source \)/.test( fn ),
		'the row button opens the field picker instead of copying everything' );
	assert.ok( !/applyCopiedMeta/.test( fn ),
		'nothing is written before the fields have been chosen' );
	assert.ok( /CopyPanel\.prototype\.belowHere =[\s\S]{0,400}copyDownTargets\( jobs, this\.down \)/
		.test( source ), 'the panel decides its targets from the row it was opened on' );
} );

t( 'an empty file refuses to copy itself over the batch', function () {
	assert.ok( !lib.hasCopyableMeta( {} ) );
	assert.ok( !lib.hasCopyableMeta( { filename: 'Only a name.jpg', categories: [] } ),
		'the name is not copyable, so it is not something to copy' );
	assert.ok( !lib.hasCopyableMeta( { description: '   ', descriptions: {} } ),
		'whitespace is not a description' );
	assert.ok( lib.hasCopyableMeta( { categories: [ 'Rivers' ] } ) );
	assert.ok( lib.hasCopyableMeta( { descriptions: { es: 'Río Orinoco' } } ),
		'a description in one language is enough' );
} );

t( 'a file that holds only what every new file is given is not a source', function () {
	// Found 2026-10-23. The test above only ever saw bare metadata, and no file
	// in the queue is bare, since addFiles() puts each one through applyDefaults(),
	// which gives it a template, a licence, a language and a source. So every
	// row passed, and the copy arrow pressed one row off, on a file nobody had
	// described, copied its empty description, categories and other
	// information over the described files below it.
	function added( name ) {
		// The way addFiles() makes a new job's metadata.
		return lib.applyDefaults( { filename: name, description: '',
			date: '2026-10-23', categories: [], location: '', comment: 'Batch upload' } );
	}
	var fresh = added( 'DSC_0042.JPG' );
	assert.ok( !lib.hasCopyableMeta( fresh ),
		'THE BUG: what every new file is given made every file a source' );
	fresh.location = '10.5000, -66.9167';
	assert.ok( !lib.hasCopyableMeta( fresh ),
		'nor do the date and the place each photograph brings with it' );
	// A row changed on purpose still copies down, whatever field it was.
	[ [ 'license', 'self|cc-by-4.0' ], [ 'author', 'Wilfredor' ],
		[ 'source', 'Scanned from the original' ], [ 'template', 'Artwork' ],
		[ 'lang', 'es' ], [ 'extra', 'Personality rights' ],
		[ 'categories', [ 'Rivers' ] ], [ 'description', 'Río Orinoco' ] ].forEach(
		function ( change ) {
			var meta = added( 'DSC_0043.JPG' );
			meta[ change[ 0 ] ] = change[ 1 ];
			assert.ok( lib.hasCopyableMeta( meta ),
				change[ 0 ] + ' set by hand is something to copy' );
		} );
	// The default preset gives every new file its fields too, so a file that
	// holds only those has nothing the files below it were not given.
	lib.setPresets( [ { name: 'Mine', isDefault: true, meta: {
		author: 'Wilfredor', categories: [ 'Photographs by Wilfredor' ] } } ] );
	try {
		var given = added( 'DSC_0044.JPG' );
		assert.deepStrictEqual( [ given.author, given.categories ],
			[ 'Wilfredor', [ 'Photographs by Wilfredor' ] ], 'the preset reached it' );
		assert.ok( !lib.hasCopyableMeta( given ),
			'what the default preset gives every file is not something to copy' );
		given.categories = [ 'Photographs by Wilfredor', 'Rivers' ];
		assert.ok( lib.hasCopyableMeta( given ), 'a category added to it is' );
	} finally {
		lib.setPresets( [] );
	}

	// And in the panel, where it did the damage.
	function row( id, words ) {
		var meta = added( id + '.jpg' );
		if ( words ) {
			meta.description = words;
			meta.descriptions = [ { lang: 'en', text: words } ];
			meta.categories = [ 'Museo Alejandro Otero' ];
			meta.extra = b + 'Personality rights' + e;
		}
		return { id: id, state: lib.STATES.NEW, meta: meta };
	}
	var b = '{' + '{',
		e = '}' + '}',
		usual = lib.COPYABLE.filter( function ( f ) {
			return !f.off;
		} ).map( function ( f ) {
			return f.key;
		} ),
		jobs = [ row( 'r1', 'Entrance' ), row( 'r2', '' ), row( 'r3', 'Hall' ),
			row( 'r4', 'Garden' ) ],
		was = JSON.stringify( jobs ),
		state = { jobs: jobs, ticks: usual },
		h = copyPanelHarness( state );
	h.panel.down = jobs[ 1 ];
	h.panel.labelTargets();
	h.panel.refreshLabels();
	assert.deepStrictEqual( [ h.panel.plan().source, h.panel.apply.label,
		h.panel.ontoField.notices ], [ null, 'Copy', [ 'There is nothing on this ' +
		'file to copy yet. Describe it first.' ] ], 'the panel says so before anything is pressed' );
	h.panel.run();
	assert.deepStrictEqual( [ JSON.stringify( jobs ), state.notices[ 0 ].type ],
		[ was, 'warn' ], 'and Copy writes nothing over the described files' );
} );

t( 'the fields that describe the individual photograph start unticked', function () {
	var off = lib.COPYABLE.filter( function ( f ) {
		return f.off;
	} ).map( function ( f ) {
		return f.key;
	} );
	assert.deepStrictEqual( off.sort(), [ 'date', 'location', 'raw' ],
		'a shoot shares its author and categories, not its clock and its GPS' );
	off.forEach( function ( key ) {
		var field = lib.COPYABLE.filter( function ( f ) {
			return f.key === key;
		} )[ 0 ];
		assert.ok( field.help, key + ' has to say why it is off' );
	} );
	// The flag is about the checkbox only: nothing about copying changes.
	var target = {};
	lib.copyFields( target, { date: '2019-07-04' }, [ 'date' ] );
	assert.strictEqual( target.date, '2019-07-04' );
} );

t( 'the destination name is never copyable', function () {
	var keys = lib.COPYABLE.map( function ( f ) {
		return f.key;
	} );
	assert.ok( keys.indexOf( 'filename' ) === -1,
		'two files cannot share a destination name' );
	assert.ok( keys.indexOf( 'categories' ) !== -1 );
	assert.ok( keys.indexOf( 'license' ) !== -1 );
} );

/* ---------------------------------------------------- adding the same twice */

/*
 * Adding files, run.
 *
 * Which row each file of a selection belongs to is decided inside addFiles(),
 * and that is a behaviour, not a string. The expressions that used to read it
 * held while a folder's second copy of a photograph was listed again on every
 * choice. So it is cut out of the source with what it closes over, as the
 * folder and transfer harnesses do. restoreRemoved() is the real one, and
 * adoptBytes() is a stand-in that hands the job its file, which is all that
 * addFiles() asks of it.
 */
function addFilesHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.jobs = state.jobs || [];
	state.blobs = state.blobs || {};
	state.pending = state.pending || {};
	state.notices = [];
	return new Function( 'env', [
		'var state = env.state, lib = env.lib, STATES = lib.STATES,',
		'    jobs = state.jobs, blobs = state.blobs, rows = {}, aborters = {},',
		'    pendingUndo = state.pending, dialog = null, flagsFromCheck = true,',
		'    sanitizeTitle = lib.sanitizeTitle, plural = lib.plural,',
		'    fullyStashed = lib.fullyStashed, heldFiles = null,',
		// Set by the upgrade of the database in another tab.
		'    upgradedElsewhere = !!state.upgradedElsewhere,',
		'    mw = { notify: function ( text ) { state.notices.push( String( text ) ); } };',
		'function defaultPreset() { return { name: \'Default\', isDefault: true, meta: {} }; }',
		'function applyDefaults( meta ) { return meta; }',
		'function saveJob() {}',
		'function keepBytes() {}',
		'function keepStorage() {}',
		'function ensureExif() {}',
		'function updateSummary() {}',
		'function pump() {}',
		'function checkTitles() {}',
		// Undo asks it, and the clash pass is not what is run here.
		'function markNameClashes() {}',
		'function checkTemplates() {}',
		'function appendRow() {}',
		'function adoptBytes( job, file ) {',
		'    job.identity = identity( file );',
		'    job.bytesChanged = false;',
		'    blobs[ job.id ] = file;',
		'}',
		cut( '\tfunction identity( file ) {', '\t/**\n\t * Commons rejects a number of characters' ),
		cut( '\tfunction restoreRemoved( id ) {', '\t/**\n\t * Take files out of the list' ),
		cut( '\tfunction addFiles( fileList ) {', '\tfunction appendRow( job, index ) {' ),
		'return { addFiles: addFiles };'
	].join( '\n' ) )( { state: state, lib: lib } );
}

/** A file as addFiles() reads one, which is its name, size and date. */
function photo( name, size, when ) {
	return { name: name, size: size, lastModified: when || 1, type: 'image/jpeg' };
}

t( 'the same folder chosen twice does not list everything twice', function () {
	// Reported: adding the same directory again duplicated every file. The
	// guard that caused it was written for a real case, two copies of one
	// photograph inside one selection, since identity is name, size and date
	// with no path in it. But it fired on ANY match that already had its bytes,
	// which is precisely what re-adding a folder produces, so a queue of two
	// hundred became four hundred, each photograph publishing twice and then
	// colliding with itself on the name.
	//
	// Run since 2026-10-23 rather than read. The expressions that stood here
	// held the shape of a check that still let a duplicate in on every choice.
	var state = {},
		h = addFilesHarness( state ),
		folder = [ photo( 'A.jpg', 10 ), photo( 'B.jpg', 20 ) ];
	h.addFiles( folder );
	assert.strictEqual( state.jobs.length, 2, 'two files, two rows' );
	h.addFiles( folder );
	assert.strictEqual( state.jobs.length, 2,
		'a file already listed with its bytes is left alone, not added again' );
	h.addFiles( [ photo( 'C.jpg', 30 ), photo( 'C.jpg', 30 ) ] );
	assert.strictEqual( state.jobs.length, 4,
		'and a second copy inside one selection still becomes its own file' );
} );

t( 'adding a folder that is entirely known says so instead of nothing', function () {
	// Skipping silently is the other way to look broken: you choose the folder,
	// the list does not move, and nothing says why.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var add = source.slice( source.indexOf( 'function addFiles( fileList )' ),
		source.indexOf( 'function appendRow' ) );
	assert.ok( /if \( already \) \{[\s\S]{0,120}mw\.notify\(/.test( add ),
		'it has to say how many were already there' );
	assert.ok( /Nothing new was added/.test( add ),
		'and say plainly when the answer is none' );
	assert.strictEqual( lib.plural( 1, 'file was', 'files were' ), '1 file was' );
	assert.strictEqual( lib.plural( 12, 'file was', 'files were' ), '12 files were' );
} );

/** Each row's title, and the file it holds now. */
function rowsHolding( state ) {
	return state.jobs.map( function ( job ) {
		var file = state.blobs[ job.id ];
		return job.meta.filename + ' <- ' + ( file ? file.name + '|' + file.size : 'nothing' );
	} );
}

t( 'a folder holding a photograph twice is not listed again each time it is chosen',
	function () {
		// Found 2026-10-23. Bridge.jpg and a copy of it in a subfolder, with the
		// same size and date because a copy keeps the date, are two files and
		// became two rows. Only the last row of an identity was matched, so
		// choosing the folder again took the first copy as listed and the
		// second as new, and every further choice added one more row. After a
		// reload with no copy kept, only the last row got its bytes back.
		var state = {},
			h = addFilesHarness( state ),
			folder = [ photo( 'Bridge.jpg', 50 ), photo( 'River.jpg', 60 ),
				photo( 'Bridge.jpg', 50 ) ];
		h.addFiles( folder );
		h.addFiles( folder );
		h.addFiles( folder );
		assert.deepStrictEqual( [ state.jobs.length, state.notices.pop() ],
			[ 3, '3 files were already in the list. Nothing new was added.' ],
			'THE BUG: every choice of the folder added a row' );
		// A reload with nothing kept in the browser. The rows came back and
		// the bytes did not.
		Object.keys( state.blobs ).forEach( function ( id ) {
			delete state.blobs[ id ];
		} );
		h.addFiles( folder );
		assert.deepStrictEqual( rowsHolding( state ),
			[ 'Bridge.jpg <- Bridge.jpg|50', 'River.jpg <- River.jpg|60',
				'Bridge.jpg <- Bridge.jpg|50' ],
			'THE BUG: only the last row of the two copies was given its bytes back' );
		// A copy more than there are rows is a file of its own.
		h.addFiles( folder.concat( [ photo( 'Bridge.jpg', 50 ) ] ) );
		assert.strictEqual( state.jobs.length, 4, 'one row more for the one copy more' );
	} );

t( 'adding another card does not give its photograph to a row whose file changed',
	function () {
		// Found 2026-10-23. The cathedral was DSC_0042.jpg on card A, and its
		// file changed on disk, or the card came out, before a copy was kept,
		// so its row waited for the version that is there now. Card B, or a
		// second camera body, holds a DSC_0042.jpg of its own, a different
		// photograph. Adding card B gave it to the cathedral's row by its name
		// alone, under the cathedral's title, description and coordinates, and
		// card B's own photograph never got a row.
		function batch() {
			var state = { jobs: [
				{ id: 'x', name: 'DSC_0042.jpg', identity: 'DSC_0042.jpg|5000|1', size: 5000,
					state: 'new', bytesChanged: true,
					meta: { filename: 'Cathedral of Caracas west front.jpg' } },
				{ id: 's', name: 'DSC_0041.jpg', identity: 'DSC_0041.jpg|4000|1', size: 4000,
					state: 'new', meta: { filename: 'Nave.jpg' } }
			], blobs: { s: photo( 'DSC_0041.jpg', 4000 ) } };
			return { state: state, h: addFilesHarness( state ) };
		}
		var cathedral = 'Cathedral of Caracas west front.jpg <- ',
			nave = 'Nave.jpg <- DSC_0041.jpg|4000',
			b = batch();
		b.h.addFiles( [ photo( 'DSC_0042.jpg', 6500, 2 ), photo( 'DSC_0043.jpg', 6600, 2 ) ] );
		assert.deepStrictEqual( rowsHolding( b.state ), [ cathedral + 'nothing', nave,
			'DSC 0042.jpg <- DSC_0042.jpg|6500', 'DSC 0043.jpg <- DSC_0043.jpg|6600' ],
		'THE BUG: card B\'s photograph went to the cathedral, and had no row of its own' );

		// The rescue the name is there for. The cathedral's own folder chosen
		// again, with the photograph exported over itself beside files the
		// list already holds.
		b = batch();
		b.h.addFiles( [ photo( 'DSC_0041.jpg', 4000 ), photo( 'DSC_0042.jpg', 5200, 3 ) ] );
		assert.deepStrictEqual( rowsHolding( b.state ),
			[ cathedral + 'DSC_0042.jpg|5200', nave ],
			'the folder chosen again still mends the row, and lists nothing twice' );

		// The same folder with another DSC_0042.jpg in a subfolder. Neither is
		// known to be the cathedral's, so both are added as files.
		b = batch();
		b.h.addFiles( [ photo( 'DSC_0041.jpg', 4000 ), photo( 'DSC_0042.jpg', 5200, 3 ),
			photo( 'DSC_0042.jpg', 900, 4 ) ] );
		assert.deepStrictEqual( rowsHolding( b.state ), [ cathedral + 'nothing', nave,
			'DSC 0042.jpg <- DSC_0042.jpg|5200', 'DSC 0042.jpg <- DSC_0042.jpg|900' ],
		'two files of that name, so neither is taken for it' );

		// A second copy of a photograph another row holds is not the
		// cathedral's either.
		b = batch();
		b.state.jobs.push( { id: 'y', name: 'DSC_0042.jpg', identity: 'DSC_0042.jpg|7000|5',
			size: 7000, state: 'new', meta: { filename: 'Groom.jpg' } } );
		b.state.blobs.y = photo( 'DSC_0042.jpg', 7000, 5 );
		b.h.addFiles( [ photo( 'DSC_0041.jpg', 4000 ), photo( 'DSC_0042.jpg', 7000, 5 ),
			photo( 'DSC_0042.jpg', 7000, 5 ) ] );
		assert.deepStrictEqual( rowsHolding( b.state ), [ cathedral + 'nothing', nave,
			'Groom.jpg <- DSC_0042.jpg|7000', 'DSC 0042.jpg <- DSC_0042.jpg|7000' ],
		'a copy of the groom is a file of its own, not the cathedral' );

		// Nor is a file removed a moment ago and dragged straight back in.
		b = batch();
		b.state.pending.r = { index: 2, job: { id: 'r', name: 'DSC_0042.jpg',
			identity: 'DSC_0042.jpg|8000|6', size: 8000, state: 'new', cancelled: true,
			meta: { filename: 'Bride.jpg' } } };
		b.h.addFiles( [ photo( 'DSC_0041.jpg', 4000 ), photo( 'DSC_0042.jpg', 8000, 6 ) ] );
		assert.deepStrictEqual( rowsHolding( b.state ), [ cathedral + 'nothing', nave,
			'Bride.jpg <- DSC_0042.jpg|8000' ],
		'the bride comes back with her own photograph' );
	} );

/*
 * addFiles() run rather than read, with the Default preset it starts each
 * file from. The preset helpers and applyDefaults() are the real ones. The
 * rows, the storage and the checks that follow an add are stand-ins that
 * remember what they were asked.
 */
function heldFilesHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.notices = [];
	state.drawn = [];
	return new Function( 'lib', 'state', [
		'var jobs = state.jobs, presets = state.presets, blobs = {}, rows = {},',
		'    pendingUndo = {}, flagsFromCheck = false, STATES = lib.STATES,',
		'    COPYABLE = lib.COPYABLE, CUSTOM_LICENSE = lib.CUSTOM_LICENSE,',
		'    syncDescriptionFields = lib.syncDescriptionFields,',
		'    blankDescriptions = lib.blankDescriptions,',
		'    sanitizeTitle = lib.sanitizeTitle, plural = lib.plural,',
		'    upgradedElsewhere = false;',
		'var mw = { notify: function ( text, options ) {',
		'    state.notices.push( { text: String( text ), type: options && options.type,',
		'        autoHide: options && options.autoHide } ); } };',
		'function identity( file ) { return file.name + "|" + file.size; }',
		'function restoreRemoved() { return false; }',
		'function adoptBytes() {}',
		'function keepBytes() {}',
		'function keepStorage() {}',
		'function saveJob() {}',
		'function appendRow( job ) { state.drawn.push( job.name ); }',
		'function updateSummary() {}',
		'function pump() {}',
		'function checkTitles() {}',
		'function checkTemplates() {}',
		'function ensureExif() {}',
		cut( '\tfunction cloneValue( value ) {', '\t/**\n\t * The files below `source`' ),
		cut( '\tfunction defaultPreset() {',
			'\t/**\n\t * The presets there is any point in applying' ),
		cut( '\tfunction applyPreset( meta, preset ) {',
			'\t/**\n\t * Apply a preset to some files, with a way back.' ),
		cut( '\tvar defaults = {',
			'\t/* --------------------------------------------------------------- rows */' ),
		cut( '\tvar heldFiles = null;', '\tfunction appendRow( job, index ) {' ),
		'return { add: addFiles, letIn: addHeldFiles, blobs: blobs,',
		'    wait: function () { heldFiles = []; } };'
	].join( '\n' ) )( lib, state );
}

t( 'a file added before the Default preset is read waits for it, and none is given a guessed licence',
	function () {
		// Found 2026-10-23. The workspace is on screen before the presets
		// page answers, and a file added in that moment was given the
		// licence, source and author the tool ships with, which say own work
		// by the uploader under CC BY-SA 4.0, in fields every row keeps
		// folded. After a failed read it was every file for the rest of the
		// session.
		function file( name ) {
			return { name: name, size: 10, lastModified: 0 };
		}
		function names( list ) {
			return list.map( function ( job ) {
				return job.name;
			} );
		}
		var nasa = { name: 'Default', isDefault: true, meta: { license: 'PD-USGov',
				source: 'https://images.nasa.gov/', author: 'NASA' } },
			state = { jobs: [], presets: [] },
			h = heldFilesHarness( state );
		h.wait();                            // what mountWorkspace() does first
		h.add( [ file( 'a.jpg' ), file( 'b.jpg' ) ] );
		h.add( [ file( 'b.jpg' ), file( 'c.jpg' ) ] );
		assert.deepStrictEqual( state.jobs, [],
			'THE BUG: they were listed at once, as the uploader\'s own work' );
		state.presets.push( nasa );          // the presets page answers
		h.letIn();
		assert.deepStrictEqual( [ names( state.jobs ), state.drawn ],
			[ [ 'a.jpg', 'b.jpg', 'c.jpg' ], [ 'a.jpg', 'b.jpg', 'c.jpg' ] ],
			'every one of them, once, in the order they came' );
		assert.deepStrictEqual( state.jobs.map( function ( job ) {
			return [ job.meta.license, job.meta.source, job.meta.author ];
		} ), [ 0, 1, 2 ].map( function () {
			return [ 'PD-USGov', 'https://images.nasa.gov/', 'NASA' ];
		} ), 'and each starts from the Default preset' );
		assert.ok( /1 file was already in the list\. 1 new file was added\./
			.test( state.notices[ 0 ].text ), 'the second drop is told about the first' );

		// The read failed. No file is listed with a licence nobody chose.
		var failed = { jobs: [], presets: [] },
			f = heldFilesHarness( failed );
		f.wait();
		f.add( [ file( 'd.jpg' ) ] );
		f.letIn();
		assert.deepStrictEqual( failed.jobs, [],
			'THE BUG: it was listed as own work under CC BY-SA 4.0' );
		assert.deepStrictEqual( failed.notices.map( function ( notice ) {
			return [ notice.type, notice.autoHide,
				/^1 file was not added[\s\S]*Reload the page and add it again\.$/
					.test( notice.text ) ];
		} ), [ [ 'error', false, true ] ], 'and it says so, until it is closed' );
		// A file already on the list is still taken back, and keeps its fields.
		failed.jobs.push( { id: 'e', identity: 'e.jpg|10', name: 'e.jpg', state: 'new',
			meta: { license: 'Cc-by-4.0' } } );
		f.add( [ file( 'e.jpg' ) ] );
		assert.ok( f.blobs.e, 'its bytes are bound as before' );
		assert.strictEqual( failed.jobs[ 0 ].meta.license, 'Cc-by-4.0' );
		assert.strictEqual( failed.notices.length, 1, 'with nothing more to say' );
	} );

t( 'a new file is dated by the day on this computer, not by the day in UTC', function () {
	// Found 2026-10-23. A file started with the day of its modification time
	// in UTC. A scan saved at 21:30 in Toronto was dated the next day, and a
	// screenshot taken at 07:30 in Tokyo the day before. A PNG, a PDF, a video
	// or a JPEG whose EXIF gives no date keeps that day and is published with
	// it. The day is also the guess the EXIF may replace, so the two are read
	// together, and a month and a day of one digit keep the shape the date
	// box and the calendar read.
	var zone = process.env.TZ;
	function addedIn( where, when ) {
		process.env.TZ = where;
		var state = {};
		addFilesHarness( state ).addFiles( [
			{ name: 'Scan.png', size: 10, lastModified: when, type: 'image/png' } ] );
		return { date: state.jobs[ 0 ].meta.date, guess: state.jobs[ 0 ].dateGuess };
	}
	try {
		assert.deepStrictEqual( addedIn( 'America/Toronto', Date.UTC( 2026, 9, 16, 1, 30 ) ),
			{ date: '2026-10-15', guess: '2026-10-15' },
			'THE BUG: saved at 21:30 on the 15th in Toronto, it was dated the 16th' );
		assert.deepStrictEqual( addedIn( 'Asia/Tokyo', Date.UTC( 2026, 2, 4, 22, 30 ) ),
			{ date: '2026-03-05', guess: '2026-03-05' },
			'THE BUG: saved at 07:30 on 5 March in Tokyo, it was dated the 4th' );
	} finally {
		if ( zone === undefined ) {
			delete process.env.TZ;
		} else {
			process.env.TZ = zone;
		}
	}
} );

/* ------------------------------------------------- names, before sending */

t( 'a name that is taken or contested stops the file leaving the browser', function () {
	// Reported on the talk page: "it seems like the tool does not check if the
	// name is already taken before it publishes all". It did check, and then
	// published anyway. Both flags were worked out and shown in the row, and
	// neither eligible() nor stashEligible() read them, so the server refused
	// the upload after the bytes had crossed. Worst unattended: prepare a
	// hundred files, forget to increment the counter, come back to one upload.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var eligible = source.slice( source.indexOf( 'function eligible( job )' ),
		source.indexOf( 'function ready( job )' ) );
	assert.ok( /if \( job\.nameClash \)\s*\{\s*[^}]*return false/.test( eligible ),
		'a clash inside the batch has to stop the publish' );
	assert.ok( /job\.nameTaken && !job\.ignorewarnings/.test( eligible ),
		'a name already on Commons has to stop it too, unless overridden' );

	var stash = source.slice( source.indexOf( 'function stashEligible( job )' ),
		source.indexOf( 'function prestashJob' ) );
	assert.ok( /job\.nameClash \|\| \( job\.nameTaken && !job\.ignorewarnings \)/
		.test( stash ),
		'and has to stop the transfer, or the bytes are spent twice' );
} );

t( 'a clash is only overridable when it is not with our own batch', function () {
	// "Publish anyway" over a taken name is a new version of a file on Commons,
	// which is a real thing to want. Over a clash it would mean one file in the
	// batch overwriting another in the same batch, which nobody means, so no
	// button offers it and the flag is not consulted.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var eligible = source.slice( source.indexOf( 'function eligible( job )' ),
		source.indexOf( 'function ready( job )' ) );
	assert.ok( !/nameClash && !job\.ignorewarnings/.test( eligible ),
		'ignorewarnings must not let a batch overwrite itself' );

	var force = source.slice( source.indexOf( 'this.force.toggle(' ),
		source.indexOf( 'this.remove.toggle(' ) );
	assert.ok( /job\.nameTaken && !job\.nameClash && !job\.ignorewarnings/.test( force ),
		'a file held before it was ever sent still needs the way out on screen' );
} );

t( 'a clash is worked out whenever a name changes, not when a button is pressed', function () {
	// It lived inside validateBatch(), which runs only from "Check batch", so a
	// batch numbered from a pattern with the counter left alone had no clash
	// flags at all: every file published over the last one.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /function markNameClashes\( list \)/.test( source ),
		'the pass has to exist on its own' );
	var check = source.slice( source.indexOf( 'function checkTitles( list )' ),
		source.indexOf( 'function settingsPage' ) );
	assert.ok( /markNameClashes\( jobs \)/.test( check ),
		'over every job: renaming one file clears the flag on another' );
	assert.ok( /\bpump\(\);/.test( check ),
		'a name that came back free has to set the file going' );
	var validate = source.slice( source.indexOf( 'function validateBatch( list, bound )' ),
		source.indexOf( 'function describeReport' ) );
	assert.ok( /markNameClashes\( list \)/.test( validate ),
		'and Check batch has to use the same pass, not a second copy of it' );
} );

t( 'a held file is counted, so a queue that stops says why', function () {
	// 98 published and 2 held used to read as "100 files · 98 published": no
	// error, no progress, no reason. That is what a working queue looks like
	// when it is broken.
	assert.strictEqual(
		lib.summaryText( { total: 100, done: 98, heldNames: 2 } ),
		'100 files · 98 published · 2 held until their names change' );
	assert.strictEqual(
		lib.summaryText( { total: 2, heldNames: 1 } ),
		'2 files · 1 held until its name changes' );
	assert.strictEqual( lib.summaryText( { total: 3 } ), '3 files · ready to upload',
		'and says nothing when nothing is held' );
} );

/*
 * The line updateSummary() writes, from the counting it really does. Cut out
 * of the source up to where the line is set, because everything after that
 * is buttons. The three helpers it calls are the simplest true versions.
 * needsDescription() is the real one, which the rows ask too, and
 * `prestashing` names the files being sent ahead of time.
 */
function summaryLine( jobs, blobs, prestashing ) {
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		from = source.indexOf( '\tfunction updateSummary() {' ),
		to = source.indexOf( '\t\tdialog.summary.setLabel( summaryText( totals ) );' ),
		needs = source.indexOf( '\tfunction needsDescription( job ) {' ),
		needsEnd = source.indexOf( '\t/**\n\t * Whether a list of descriptions says nothing', needs );
	assert.ok( from !== -1 && to > from, 'could not cut updateSummary' );
	assert.ok( needs !== -1 && needsEnd > needs, 'could not cut needsDescription' );
	return new Function( 'jobs', 'blobs', 'lib', 'prestashing', [
		'var dialog = { summary: {} }, STATES = lib.STATES, summaryText = lib.summaryText,',
		'    copyAlone = true, rows = {};',
		source.slice( needs, needsEnd ),
		'function fullyStashed( job ) { return !!job.filekey && !job.offset; }',
		'function hasDescription( meta ) { return !!meta.description; }',
		'function licenseWikitext( meta ) { return meta.licence || \'\'; }',
		// The holds for a template or a licence Commons does not have, read off
		// the flags the real checks leave on the job.
		'function templateHeld( job ) { return !!job.templateMissing; }',
		'function missingLicences( job ) {',
		'    return ( job.licenseMissing && job.licenseMissing.names ) || []; }',
		source.slice( from, to ),
		'return summaryText( totals ); }',
		'return updateSummary();'
	].join( '\n' ) )( jobs, blobs, lib, prestashing || {} );
}

t( 'a batch that nothing can start is not called ready to upload', function () {
	// Found 2026-10-16. A camera folder described by copying down, with every
	// name refused by the blacklist, read "120 files · ready to upload" while
	// the bar above it said why none would go and Publish found nothing to
	// start. Nothing counted a refused name, or an empty licence.
	function batch( n, extra ) {
		var list = [], bound = {};
		for ( var i = 0; i < n; i++ ) {
			var job = { id: 'f' + i, state: 'new',
				meta: { description: 'Plaza Bolivar', licence: 'cc-zero' } };
			Object.keys( extra || {} ).forEach( function ( key ) {
				job[ key ] = extra[ key ];
			} );
			list.push( job );
			bound[ job.id ] = true;
		}
		return { jobs: list, blobs: bound };
	}
	var refused = batch( 120, { nameProblem: 'Commons refuses this name' } );
	assert.strictEqual( summaryLine( refused.jobs, refused.blobs ),
		'120 files · 120 would be refused by Commons', 'THE BUG' );
	var bare = batch( 2 );
	bare.jobs[ 1 ].meta.licence = '';
	assert.strictEqual( summaryLine( bare.jobs, bare.blobs ),
		'2 files · 1 still needs a licence' );
	bare.jobs[ 1 ].meta.raw = '== a page written by hand ==';
	assert.strictEqual( summaryLine( bare.jobs, bare.blobs ), '2 files · ready to upload',
		'a page written by hand carries its own licence' );
	// A file waiting only for the clock is not a file with a problem.
	var fine = batch( 3 );
	fine.jobs[ 0 ].editedAt = Date.now();
	fine.jobs[ 1 ].retryAt = Date.now() + 60000;
	assert.strictEqual( summaryLine( fine.jobs, fine.blobs ), '3 files · ready to upload',
		'a batch that can go still says so, paused or not' );
	// Counted once. Another clause already speaks for each of these.
	var mixed = batch( 6, { nameProblem: 'Commons refuses this name' } );
	mixed.jobs[ 0 ].state = 'error';
	mixed.jobs[ 1 ].meta.description = '';
	mixed.jobs[ 2 ].nameClash = true;
	mixed.jobs[ 3 ].state = 'stashed';
	mixed.jobs[ 3 ].filekey = 'k';
	delete mixed.blobs.f4;
	mixed.jobs[ 5 ].meta.licence = '';
	assert.strictEqual( summaryLine( mixed.jobs, mixed.blobs ),
		'6 files · 1 waiting to be published · 1 needs attention · ' +
		'1 still needs a description · 1 needs to be picked again · ' +
		'1 held until its name changes · 1 would be refused by Commons' );
	assert.strictEqual( lib.summaryText( { total: 2, refused: 2, unlicensed: 1 } ),
		'2 files · 2 would be refused by Commons · 1 still needs a licence' );
} );

t( 'a file sent ahead of time without a description still says it needs one', function () {
	// Found 2026-10-23. Sending ahead of time is on by default and takes a
	// file to the server described or not, and only a file not sent yet was
	// counted, or told on its row, as needing a description. Ten files
	// nobody had described read "10 files · 10 waiting to be published" once
	// their bytes were up, every row said nothing, no bar said anything, and
	// Publish said nothing was ready instead of asking for descriptions.
	function file( id, state, extra ) {
		var job = { id: id, state: state, filekey: state === 'new' ? null : 'k-' + id,
			meta: { licence: 'cc-zero' } };
		Object.keys( extra || {} ).forEach( function ( key ) {
			job[ key ] = extra[ key ];
		} );
		return job;
	}
	var ten = [], bound = {};
	for ( var i = 0; i < 10; i++ ) {
		ten.push( file( 'f' + i, 'stashed' ) );
		bound[ 'f' + i ] = true;
	}
	assert.strictEqual( summaryLine( ten, bound ), '10 files · 10 still need a description',
		'THE BUG: it said "10 waiting to be published"' );

	// Each file said once, under the one thing it waits for, so the clauses
	// never add up to more files than the list holds.
	var described = { description: 'Plaza Bolivar', licence: 'cc-zero' },
		byHand = { raw: '== a page written by hand ==' },
		list = [
			file( 'sending', 'uploading' ),
			file( 'going', 'uploading', { meta: described } ),
			file( 'publish', 'uploading' ),
			file( 'ready', 'stashed', { meta: described } ),
			file( 'bare', 'stashed' ),
			file( 'stopped', 'error', { error: 'Commons could not store the file' } ),
			file( 'fresh', 'new' ),
			file( 'written', 'new', { meta: byHand } ),
			file( 'refused', 'new', { meta: byHand, nameProblem: 'Commons refuses this name' } )
		],
		all = {};
	list.forEach( function ( job ) {
		all[ job.id ] = true;
	} );
	assert.strictEqual( summaryLine( list, all, { sending: true, going: true } ),
		'9 files · 2 uploading · 1 waiting to be published · 1 needs attention · ' +
		'3 still need a description · 1 would be refused by Commons',
		'one being sent ahead of time is counted as needing a description, one ' +
		'whose publish is going up is not, and a page written by hand is described' );

	// The rows say it, and so do the bar and Publish, which read the same
	// test. See causesHarness() further down.
	var h = causesHarness( { jobs: ten.map( function ( job ) {
		job.meta.filename = 'Plaza Bolivar ' + job.id + '.jpg';
		return job;
	} ), blobs: bound } );
	h.drawAll();
	h.summary();
	assert.deepStrictEqual( ten.map( function ( job ) {
		return h.line( job.id );
	} ), ten.map( function () {
		return 'Needs a description';
	} ), 'THE BUG: every row said nothing' );
	assert.deepStrictEqual( [ h.dialog.summary.label, h.dialog.startButton.title,
		h.dialog.notice.shown, h.dialog.notice.label ],
	[ '10 files · 10 still need a description',
		'A file needs a description before it can be sent', true,
		'10 files: Needs a description  The rows name it rather than repeating it.' ],
	'THE BUG: Publish said nothing was ready, and no bar said why' );

	// A row with no copy of its file on this computer says its bytes are up,
	// without saying it waits only to be published.
	var away = file( 'away', 'stashed', { meta: { filename: 'Away.jpg' } } ),
		gone = file( 'gone', 'stashed', { meta: { filename: 'Gone.jpg',
			description: 'Plaza Bolivar' } } ),
		up = file( 'up', 'uploading', { meta: { filename: 'Up.jpg' } } ),
		page = file( 'page', 'stashed', { meta: { filename: 'Page.jpg',
			raw: '== a page written by hand ==' } } ),
		g = causesHarness( { jobs: [ away, gone, up, page ], blobs: { up: true },
			prestashing: { up: true } } );
	g.drawAll();
	assert.deepStrictEqual( [ g.line( 'away' ), g.line( 'gone' ), g.line( 'up' ),
		g.line( 'page' ) ], [
		'Already uploaded, not published yet · Needs a description',
		'Already uploaded, waiting to be published',
		'Needs a description · Sending the file ahead of time, nothing is published ' +
			'until you press Publish',
		'Already uploaded, waiting to be published · Page written by hand' ],
	'each row says what it waits for, and a page written by hand waits for nothing' );
} );

/* ------------------------------------------------------- default language */

t( 'the description language can be set, not only guessed', function () {
	// Reported on the talk page: "I found some language setting in a JSON file,
	// but it does not seem to change the description language". Nothing read
	// the key. The interface language is a better guess than English and is
	// still a guess: people read Commons in one language and describe their
	// photographs in another.
	assert.strictEqual( lib.parseSettings( '{"lang":"de"}' ).lang, 'de' );
	assert.strictEqual( lib.parseSettings( '{"lang":"PT-BR"}' ).lang, 'pt-br',
		'a code is a code whatever case it was typed in' );
	assert.strictEqual( lib.parseSettings( '{}' ).lang, '',
		'empty means follow the interface, which is not a stored choice' );
	assert.strictEqual( lib.parseSettings( '{"lang":"Deutsch"}' ).lang, '',
		'a language NAME is not a code and must not reach a template' );
	assert.strictEqual( lib.parseSettings( '{"lang":"  "}' ).lang, '' );
	assert.strictEqual( lib.parseSettings( '{"lang":7}' ).lang, '' );

	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var mount = source.slice( source.indexOf( 'function mountWorkspace' ),
		source.indexOf( 'function workspaceUrl' ) );
	assert.ok( /loaded\.lang[\s\S]{0,80}defaults\.lang = loaded\.lang/.test( mount ),
		'reading it is not enough, it has to reach the rows' );
	assert.ok( mount.indexOf( 'loaded.batch' ) < mount.indexOf( 'loaded.lang' ),
		'an explicit choice has to win over the migrated batch defaults' );
} );

/* ---------------------------------------------------------------- dates */

t( 'the calendar reads the day out of a date written in words', function () {
	assert.strictEqual( lib.isoDate( '2026-07-10' ), '2026-07-10' );
	assert.strictEqual( lib.isoDate( '2026-07-10 (released)' ), '2026-07-10',
		'the calendar can still show the day of a date that says more' );
	assert.strictEqual( lib.isoDate( '1890s' ), '' );
	assert.strictEqual( lib.isoDate( '{{other date|circa|1935}}' ), '' );
	assert.strictEqual( lib.isoDate( '' ), '' );
	assert.strictEqual( lib.isoDate( null ), '' );
} );

t( 'attaching the bytes is what reads the EXIF, wherever they come from', function () {
	// Wilfredor, 2026-09-04: the EXIF editor was always empty. The read was
	// wired to ADDING files, and files arrive four other ways: restored from
	// storage when the workspace opens, re-bound when the same folder is chosen
	// again, handed back by an undo, and matched by name when the bytes turn up
	// later. None of those read anything, so a queue that had been reloaded
	// even once showed an empty editor and kept the file system date for every
	// row. Anyone testing the tool reloads constantly, so it was always empty.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( !/fresh\.reduce\([\s\S]{0,120}applyExif/.test( source ),
		'the read is no longer tied to the list of newly added files' );
	// every place a Blob is put into `blobs` has to ask for the read
	var sites = source.split( /\n/ ).reduce( function ( acc, line, i ) {
		if ( /blobs\[ *(job|back)\.id *\] = /.test( line ) ) { acc.push( i ); }
		return acc;
	}, [] );
	assert.ok( sites.length >= 4, 'found ' + sites.length + ' places that attach bytes' );
	var lines = source.split( /\n/ );
	sites.forEach( function ( i ) {
		var near = lines.slice( i, i + 6 ).join( '\n' );
		assert.ok( /ensureExif|keepBytes/.test( near ),
			'line ' + ( i + 1 ) + ' attaches bytes and nothing reads them' );
	} );
	assert.ok( /exifAsked\[ job\.id \] = true/.test( source ),
		'a file queued twice must not open two readers' );
	assert.ok( /exifQueue = exifQueue\.then/.test( source ),
		'and a restored batch must not open one reader per file at once' );
} );

/**
 * The EXIF read as the script runs it, a file at a time, with MediaWiki's own
 * jpegmeta as the reader once the test has it load. The size of every slice
 * read goes into `state.reads`, in order. `wide` stands in for the widest
 * window, so a file wider than it need not be megabytes long.
 */
function exifReadHarness( state, wide ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var oracle = { exports: {} },
		Reader = readerFor( state );
	new Function( 'module', 'exports', fs.readFileSync(
		path.join( __dirname, 'jpegmeta-oracle.js' ), 'utf8' ) )( oracle, oracle.exports );
	function Counted() {}
	Counted.prototype.readAsArrayBuffer = function ( blob ) {
		state.reads.push( blob.size );
		Reader.prototype.readAsArrayBuffer.call( this, blob );
	};
	state.jobs = state.jobs || [];
	state.blobs = state.blobs || {};
	state.reads = [];
	state.uncaught = [];
	return new Function( 'env', [
		'var lib = env.lib, state = env.state, $ = env.$, FileReader = env.FileReader,',
		'    STATES = lib.STATES, metaFromJpeg = lib.metaFromJpeg,',
		'    EXIF_SLICE = env.slice, EXIF_HEAD_WIDE = env.wide,',
		'    jobs = state.jobs, blobs = state.blobs, rows = {}, jpegmeta = null;',
		'function saveJob() {}',
		cut( '\tfunction segmentsInHead( bytes ) {',
			'\t/*\n\t * Reading the EXIF was wired to ADDING files' ),
		cut( '\tvar exifQueue = Promise.resolve(),',
			'\t/* ------------------------------------------------------ nearby subjects */' ),
		cut( '\tfunction jobCoords( job ) {', '\tvar nearbyCache = {},' ),
		'return { ensureExif: ensureExif, asked: exifAsked, slice: EXIF_SLICE,',
		'    load: function () { jpegmeta = env.oracle; } };'
	].join( '\n' ) )( { lib: lib, state: state, $: jqStandIn, FileReader: Counted,
		oracle: oracle.exports,
		// Read from the source, so a window that grows grows here too.
		slice: Number( /EXIF_SLICE = (\d+) \* 1024;/.exec( source )[ 1 ] ) * 1024,
		wide: wide || Number( /EXIF_HEAD_WIDE = (\d+) \* 1024 \* 1024;/.exec( source )[ 1 ] ) *
			1024 * 1024 } );
}

ta( 'a file whose EXIF could not be read yet is read once it can be', function () {
	// Found 2026-10-23. ensureExif() marks a file before its read, so that two
	// hundred restored files do not open two hundred readers, and applyExif()
	// went back without reading when the bytes were not there or the reader
	// had not loaded. The mark stayed. A file binned while the reads worked
	// down the list and put back by Undo, and every file taken out of storage
	// before the reader loaded, which in a tab opened in the background is
	// all of them, kept the day of the file system and no place for the rest
	// of the session.
	var state = {},
		h = exifReadHarness( state ),
		shot = geotaggedJpeg(),
		binned;
	function photograph( id, type ) {
		var job = { id: id, name: id + ( type ? '.tif' : '.jpg' ), state: 'new',
			meta: { filename: id, date: '2026-10-01', location: '' } };
		state.jobs.push( job );
		state.blobs[ id ] = new NodeFile( [ shot ], job.name,
			{ type: type || 'image/jpeg', lastModified: 1 } );
		return job;
	}
	var restored = photograph( 'restored' ),
		scan = photograph( 'scan', 'image/tiff' );
	// Out of storage before the reader has loaded, and asked for twice over.
	h.ensureExif( [ restored, scan ] );
	h.ensureExif( [ restored, scan ] );
	return h.ensureExif( [] ).then( function () {
		assert.deepStrictEqual( [ state.reads, restored.exifNow ], [ [], undefined ],
			'nothing could be read yet' );
		assert.deepStrictEqual( [ h.asked.restored, h.asked.scan ], [ undefined, true ],
			'so the photograph is left to be read, and the scan, which never needs ' +
			'reading, is not asked for again' );
		h.load();
		// What startWorkspace() does once the reader is there, run below.
		return h.ensureExif();
	} ).then( function () {
		assert.deepStrictEqual( [ restored.meta.date, restored.meta.location ],
			[ '2026-09-01 10:00:00', '45.508888 -73.561668' ],
			'THE BUG: a file restored before the reader loaded was never read' );
		assert.deepStrictEqual( state.reads, [ shot.length ], 'read once, the scan never' );
		// Binned while the reads worked down the list, which takes its bytes
		// away, and put back by Undo once its turn had gone by.
		binned = photograph( 'binned' );
		h.ensureExif( [ photograph( 'first' ), binned ] );
		delete state.blobs.binned;
		return h.ensureExif( [] );
	} ).then( function () {
		assert.strictEqual( binned.exifNow, undefined, 'its turn came while it was gone' );
		state.blobs.binned = new NodeFile( [ shot ], 'binned.jpg',
			{ type: 'image/jpeg', lastModified: 1 } );
		// What restoreRemoved() does with the bytes it puts back.
		return h.ensureExif( [ binned ] );
	} ).then( function () {
		assert.strictEqual( binned.meta.date, '2026-09-01 10:00:00',
			'THE BUG: a file put back by Undo was never read' );
		assert.deepStrictEqual( [ state.reads.length, state.uncaught ], [ 3, [] ],
			'every photograph read once, and nothing thrown' );

		// startWorkspace() as written, with the modules answering at once.
		var source = fs.readFileSync(
				path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
			start = source.slice( source.indexOf( '\t\t\tfunction startWorkspace() {' ),
				source.indexOf( '\t\t\tstartWorkspace();' ) );
		function opened( loads ) {
			var env = { calls: [], loads: loads };
			new Function( 'env', [
				'var jpegmeta = null, settled = false, UI_MODULES = [], $ = null,',
				'    mw = { loader: { using: function () { return { then: function ( ok ) {',
				'        ok( function ( name ) {',
				'            if ( !env.loads ) { throw new Error( name + " did not load" ); }',
				'            return function () {};',
				'        } );',
				'    } }; } } };',
				'function ensureExif() {',
				'    env.calls.push( jpegmeta ? "ensureExif with the reader" : "ensureExif" ); }',
				'function mountWorkspace() { env.calls.push( "mountWorkspace" ); }',
				start,
				'startWorkspace();'
			].join( '\n' ) )( env );
			return env.calls;
		}
		assert.deepStrictEqual( opened( true ), [ 'ensureExif with the reader', 'mountWorkspace' ],
			'THE BUG: nothing asked again for the files restored before the reader loaded' );
		assert.deepStrictEqual( opened( false ), [ 'mountWorkspace' ],
			'and a reader that did not load is not asked for' );
	} );
} );

ta( 'a photograph with more metadata than the first read still gives its date and place',
	function () {
		// Found 2026-10-23. The EXIF is read from the head of a file, and
		// jpegmeta refuses a head with no frame header in it. A photograph
		// carrying the history Photoshop keeps, or a depth map, has more than
		// that head of metadata before its frame, so it kept the day of the
		// file system and no place, and the place it carried, typed in again,
		// counted as an edit that rebuilt its EXIF.
		var oracle = { exports: {} },
			state = {},
			h = exifReadHarness( state ),
			shot = geotaggedJpeg(),
			// SOI, then the EXIF segment, whose length is in its header.
			exifEnd = 4 + ( ( shot[ 4 ] << 8 ) | shot[ 5 ] ),
			name = 'http://ns.adobe.com/xap/1.0/',
			parts = [],
			size = 0,
			narrow = {},
			fatter = { id: 'fatter', name: 'fatter.jpg', state: 'new',
				meta: { filename: 'fatter', date: '2026-10-01', location: '' } },
			k;
		new Function( 'module', 'exports', fs.readFileSync(
			path.join( __dirname, 'jpegmeta-oracle.js' ), 'utf8' ) )( oracle, oracle.exports );
		function binary( bytes ) {
			var out = '', i;
			for ( i = 0; i < bytes.length; i++ ) {
				out += String.fromCharCode( bytes[ i ] );
			}
			return out;
		}
		// XMP after the EXIF, a segment at a time, until the head is full.
		while ( size <= h.slice ) {
			var part = new Uint8Array( 60000 );
			part[ 0 ] = 0xFF;
			part[ 1 ] = 0xE1;
			part[ 2 ] = ( ( part.length - 2 ) >> 8 ) & 0xFF;
			part[ 3 ] = ( part.length - 2 ) & 0xFF;
			for ( k = 0; k < name.length; k++ ) {
				part[ 4 + k ] = name.charCodeAt( k );
			}
			for ( k = 5 + name.length; k < part.length; k++ ) {
				part[ k ] = 0x20;
			}
			parts.push( part );
			size += part.length;
		}
		var fat = new Uint8Array( shot.length + size ),
			at = exifEnd,
			junk = new Uint8Array( h.slice + 1000 );
		fat.set( shot.subarray( 0, exifEnd ), 0 );
		parts.forEach( function ( piece ) {
			fat.set( piece, at );
			at += piece.length;
		} );
		fat.set( shot.subarray( exifEnd ), at );
		// A JPEG by its type and its first two bytes, and nothing after them.
		junk.fill( 0x20 );
		junk[ 0 ] = 0xFF;
		junk[ 1 ] = 0xD8;
		assert.strictEqual( lib.metaFromJpeg( oracle.exports( binary( fat ), 'fat.jpg' ) ).location,
			'45.508888 -73.561668', 'read whole by MediaWiki, the file says where it was taken' );
		assert.throws( function () {
			oracle.exports( binary( fat.subarray( 0, h.slice ) ), 'fat.jpg' );
		}, /Invalid JPEG file/, 'and its head alone holds no frame' );

		function photograph( id, bytes ) {
			var job = { id: id, name: id + '.jpg', state: 'new',
				meta: { filename: id, date: '2026-10-01', location: '' } };
			state.jobs.push( job );
			state.blobs[ id ] = new NodeFile( [ bytes ], job.name,
				{ type: 'image/jpeg', lastModified: 1 } );
			return job;
		}
		var plain = photograph( 'plain', shot ),
			full = photograph( 'full', fat ),
			broken = photograph( 'broken', junk ),
			clipped = photograph( 'clipped', shot.subarray( 0, 100 ) );
		h.load();
		return h.ensureExif().then( function () {
			assert.deepStrictEqual( [ full.meta.date, full.meta.location ],
				[ '2026-09-01 10:00:00', '45.508888 -73.561668' ],
				'THE BUG: its date and its place were thrown away' );
			assert.deepStrictEqual( [ full.exifNow.coords, full.exifNow.xmp ],
				[ '45.508888 -73.561668', true ],
				'and what it carries is known, its XMP included' );
			assert.strictEqual( plain.meta.date, '2026-09-01 10:00:00', 'the others as before' );
			assert.deepStrictEqual( [ broken.meta.date, broken.exifNow.coords,
				clipped.meta.date ], [ '2026-10-01', undefined, '2026-10-01' ],
			'and a broken or a cut file is left as it was' );
			assert.deepStrictEqual( state.reads,
				[ shot.length, h.slice, fat.length, h.slice, 100 ],
				'only the fat one is read again, wider, and only once' );
			// Fatter still than the widest window, which here is a little wider
			// than the first. Read twice, and then given up as before.
			var again = exifReadHarness( narrow, h.slice + 10000 );
			narrow.jobs.push( fatter );
			narrow.blobs.fatter = new NodeFile( [ fat ], 'fatter.jpg',
				{ type: 'image/jpeg', lastModified: 1 } );
			again.load();
			return again.ensureExif();
		} ).then( function () {
			assert.deepStrictEqual( [ narrow.reads, fatter.meta.date, fatter.exifNow.xmp ],
				[ [ h.slice, h.slice + 10000 ], '2026-10-01', true ],
				'a file fatter than the widest window is read twice and left as it was' );
		} );
	} );

t( 'the file gets the coordinates the description was given', function () {
	// Wilfredor, 2026-09-04: the EXIF editor is gone. Editing the date inside
	// somebody's photograph is a claim about when the shutter fired, and the
	// only person who can make it is the one who was there, so the tool no
	// longer offers to. Coordinates are the opposite case: the description
	// already asks where the photo was taken, and a file whose bytes say
	// somewhere else, or say nothing, is wrong in the copy that travels off
	// Commons. So the one field that already exists writes through to the file.
	// Named as photographs, since only a JPEG has coordinates written into it
	// and a file whose bytes are not in hand is known by its name.
	var carries = { name: 'photo.jpg', exifNow: { coords: '46.811700 -71.204700' } };
	assert.strictEqual( lib.exifCoordEdits(
		Object.assign( { meta: { location: '46.8117 -71.2047' } }, carries ) ), null,
	'a description that only repeats the file is not an edit' );
	assert.deepStrictEqual( lib.exifCoordEdits(
		Object.assign( { meta: { location: '46.8117 71.2047' } }, carries ) ),
	{ latitude: 46.8117, longitude: 71.2047 },
	'a corrected hemisphere reaches the file' );
	assert.deepStrictEqual( lib.exifCoordEdits( { name: 'photo.jpg',
		meta: { location: '10.5 -66.9' } } ),
	{ latitude: 10.5, longitude: -66.9 },
	'a camera that recorded nothing gets what the user typed' );
	assert.strictEqual( lib.exifCoordEdits( { name: 'photo.jpg', meta: {} } ), null,
		'nothing typed' );
	assert.strictEqual( lib.exifCoordEdits( { name: 'photo.jpg',
		meta: { location: 'Quebec City' } } ), null,
	'a place name is not a coordinate, and half of one is worse than none' );
	assert.strictEqual( lib.exifCoordEdits( { name: 'photo.jpg',
		meta: { location: '91 0' } } ), null,
	'and a latitude past the pole never reaches the file' );
} );

t( 'a location on a file that is not a JPEG leaves its bytes and its stash alone', function () {
	// Found 2026-10-23. Only a JPEG is rewritten on the way out, and the edit
	// was worked out without asking what the file was. A Location typed,
	// copied or set by a preset on a TIFF scan, a PNG or a video counted as
	// coordinates to write into it, so its stash was dropped and the very
	// same bytes went up again, three hundred megabytes a scan, while the row,
	// the field and the log said the coordinates were written into the file.
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		blobs = {},
		sent = null;
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var h = new Function( 'env', [
		'var blobs = env.blobs, $ = env.$, STATES = env.lib.STATES, exifReading = {};',
		'function saveJob() {}',
		cut( '\tfunction fileForUpload( job ) {', '\t// EXIF lives in the first segments of a JPEG' ),
		cut( '\tfunction jobCoords( job ) {', '\tvar nearbyCache = {},' ),
		'return { fileForUpload: fileForUpload, exifCoordEdits: exifCoordEdits,',
		'    syncExifCoords: syncExifCoords };'
	].join( '\n' ) )( { blobs: blobs, $: jqStandIn, lib: lib } );
	function stashed( id, name, type ) {
		blobs[ id ] = new NodeFile( [ new Uint8Array( 64 ) ], name, { type: type } );
		return { id: id, name: name, state: 'stashed', filekey: 'K-' + id, offset: 0,
			meta: { location: '' } };
	}
	var scan = stashed( 'scan', 'Scan 0001.tif', 'image/tiff' ),
		photo = stashed( 'photo', 'DSC_0001.JPG', 'image/jpeg' );
	[ scan, photo ].forEach( function ( job ) {
		// Typed, copied down or set by a preset, which all end here.
		job.meta.location = '46.8117 -71.2047';
		h.syncExifCoords( job );
	} );
	assert.deepStrictEqual( [ scan.state, scan.filekey, scan.bytesGeneration, scan.exifEdits ],
		[ 'stashed', 'K-scan', undefined, null ],
		'THE BUG: the scan gave up its stash to be sent again unchanged' );
	h.fileForUpload( scan ).done( function ( file ) {
		sent = file;
	} );
	assert.strictEqual( sent, blobs.scan, 'it goes up as it is, which it always did' );
	assert.deepStrictEqual( [ photo.state, photo.filekey, photo.bytesGeneration ],
		[ 'new', null, 1 ], 'a photograph still goes again, with the coordinates in it' );
	// After a reload, until the bytes are back, the name says what a file is.
	assert.ok( h.exifCoordEdits( { id: 'later', name: 'DSC_0002.jpeg', state: 'new',
		meta: { location: '46.8117 -71.2047' } } ), 'a restored photograph keeps its edit' );
	assert.strictEqual( h.exifCoordEdits( { id: 'later', name: 'Scan 0002.tif', state: 'new',
		meta: { location: '46.8117 -71.2047' } } ), null, 'and a restored scan has none' );
	// With the bytes in hand their type decides, as it does in fileForUpload().
	blobs.odd = new NodeFile( [ new Uint8Array( 64 ) ], 'odd.jpg', { type: '' } );
	assert.strictEqual( h.exifCoordEdits( { id: 'odd', name: 'odd.jpg', state: 'new',
		meta: { location: '46.8117 -71.2047' } } ), null,
	'and a file that would not be rewritten is not promised a rewrite' );
} );

t( 'nothing is written into a photo without saying so first', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// The section that used to ask for permission is gone, so the field that
	// replaced it carries the warning. An automatic edit to someone else's file
	// has to be visible BEFORE it happens, not discovered afterwards.
	assert.ok( /exifCoordEdits\( job \)[\s\S]{0,400}Also written into the photo itself/
		.test( source ), 'the Location field says when it will touch the file' );
	assert.ok( source.indexOf( 'exifPanel' ) === -1 &&
		source.indexOf( 'this.exifDate' ) === -1 &&
		source.indexOf( 'exifCoordsMode' ) === -1,
	'and the EXIF editor is really gone, not merely hidden' );
	// The bytes on the way out are derived, never read from a remembered flag:
	// a preset, an undo or a restored session can move the location without
	// going anywhere near the field.
	var at = source.indexOf( 'function fileForUpload' );
	assert.ok( /edits = exifCoordEdits\( job \)/.test( source.slice( at, at + 600 ) ),
		'the upload path works out the edit for itself' );
	// Stashed bytes are the OLD bytes. Changing the coordinates after the file
	// has been sent has to send it again, or the edit is thrown away silently.
	var sync = source.slice( source.indexOf( 'function syncExifCoords' ) );
	sync = sync.slice( 0, sync.indexOf( '\n\t}' ) );
	assert.ok( /job\.filekey = null/.test( sync ) && /STATES\.STASHED/.test( sync ),
		'and a file already in the stash goes again' );
} );

t( 'a programmatic sync is not read as the user typing a date', function () {
	// Wilfredor, 2026-09-04: the date field still showed the day alone after
	// the reader was fixed. The reason was here. syncForm writes the widgets
	// FROM the metadata and OOUI emits 'change' for a setValue exactly as it
	// does for a keystroke, so the handler set job.userTouchedDate. applyExif
	// refuses to fill a date the user chose, so every read that landed after a
	// rename or a metadata copy threw its answer away and the row kept the
	// file system date, which carries no time. The calendar was guarded against
	// this from the start; the text fields were not.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var syncAt = source.indexOf( 'Row.prototype.syncForm = function' );
	assert.ok( syncAt > -1 );
	var sync = source.slice( syncAt, syncAt + 400 );
	assert.ok( /this\.syncing = true/.test( sync ) && /finally/.test( sync ),
		'the flag has to be cleared even when a widget throws' );
	var handlerAt = source.indexOf( 'function onChange( key, getter )' );
	var handler = source.slice( handlerAt, source.indexOf( 'saveJob( job );', handlerAt ) );
	assert.ok( /if \( row\.syncing \) \{\s*\n\s*return;/.test( handler ),
		'the guard has to come before anything is written back' );
	assert.ok( handler.indexOf( 'row.syncing' ) < handler.indexOf( 'userTouchedDate' ),
		'and before the date is marked as chosen by hand' );
} );

ta( 'a date the Default preset, a preset or a copy wrote stands when the EXIF lands',
	function () {
		// Found 2026-10-23. Only typing in the date box counted as choosing a
		// date, and the EXIF read replaced any other. A Default preset dating a
		// batch of scans 1930 had every scan published with the moment it was
		// scanned, which is the DateTime a scanner writes, and a date copied
		// down the batch or set by a preset went the same way whenever the
		// read of that file landed after it, and again after a new export. The
		// day the file system gives, and a date an earlier read gave, are still
		// replaced, which is what the read is for.
		var surgery = require( path.join( __dirname, '..', 'src', 'exif-surgery.js' ) ),
			shot = geotaggedJpeg(),
			// The same photograph exported again with its clock corrected.
			corrected = surgery.rewriteExif( shot, { date: '2026:09:02 11:00:00' } ),
			added = {},
			adder = addFilesHarness( added ),
			state = transferState(),
			h = transferHarness( state ),
			// Noon on this computer's calendar, which is the day the disk
			// gives wherever the suite is run.
			day = new Date( 2026, 9, 1, 12 ).getTime(),
			jobs = {};
		// Added as the script adds files, which dates them by the file system.
		adder.addFiles( [ 'preset', 'copied', 'undone', 'typed', 'guessed', 'stored',
			'again', 'kept' ].map( function ( name ) {
			return photo( name + '.jpg', shot.length, day );
		} ) );
		added.jobs.forEach( function ( job ) {
			assert.strictEqual( job.meta.date, '2026-10-01', job.name + ' has the day of the disk' );
			jobs[ job.name.replace( '.jpg', '' ) ] = job;
			state.jobs.push( job );
			state.blobs[ job.id ] = new NodeFile( [ shot ], job.name,
				{ type: 'image/jpeg', lastModified: day } );
		} );
		// What applyDefaults() does with a Default preset that dates the batch.
		lib.applyPreset( jobs.preset.meta, { name: 'Scanned book', meta: { date: '1930' } } );
		// What the copy panel does with its Date box ticked.
		lib.copyFields( jobs.copied.meta, { date: '1931-05' }, [ 'date' ] );
		// A preset applied and undone, the undo putting back what it took.
		lib.applyPreset( jobs.undone.meta, { name: 'Scanned book', meta: { date: '1930' } } );
		jobs.undone.meta.date = '2026-10-01';
		// Typed in the box, which is the one way that always counted, even when
		// what is typed is the very day the disk gave.
		jobs.typed.meta.date = '2026-10-01';
		jobs.typed.userTouchedDate = true;
		// Stored by a version that did not remember the guess.
		delete jobs.stored.dateGuess;
		return h.ensureExif( state.jobs ).then( function () {
			assert.strictEqual( jobs.preset.meta.date, '1930',
				'THE BUG: the date of the Default preset became the scan time' );
			assert.strictEqual( jobs.copied.meta.date, '1931-05',
				'THE BUG: and so did a date copied down the batch' );
			assert.deepStrictEqual( [ jobs.undone.meta.date, jobs.guessed.meta.date,
				jobs.stored.meta.date, jobs.typed.meta.date ],
			[ '2026-09-01 10:00:00', '2026-09-01 10:00:00', '2026-09-01 10:00:00', '2026-10-01' ],
			'the day of the disk still gives way to the shutter time, whatever put it ' +
				'back, and a typed date still stands' );
			// A preset applied once the read had landed, and then both files
			// exported again over themselves.
			lib.applyPreset( jobs.kept.meta, { name: 'Archive', meta: { date: '1932' } } );
			[ jobs.again, jobs.kept ].forEach( function ( job ) {
				h.adoptBytes( job, new NodeFile( [ corrected ], job.name,
					{ type: 'image/jpeg', lastModified: day + 1000 } ) );
			} );
			return h.ensureExif( [] );
		} ).then( function () {
			assert.strictEqual( jobs.again.meta.date, '2026-09-02 11:00:00',
				'a date the old bytes gave is replaced by the one the new bytes give' );
			assert.strictEqual( jobs.kept.meta.date, '1932',
				'THE BUG: a date a preset wrote was replaced by a new export' );
		} );
	} );

t( 'the calendar is driven by the API CalendarWidget actually has', function () {
	// Copying metadata down the queue died on
	// "this.fCalendar.setValue is not a function", which stopped the forEach
	// over the target rows: the first row got half a copy and the rest got
	// nothing. mw.widgets.CalendarWidget is the odd one out among the widgets
	// here, a `date` config with setDate/getDate, no setValue/getValue, and
	// null, not '', is what clears it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( !/fCalendar\.(set|get)Value\b/.test( source ),
		'CalendarWidget has no setValue/getValue' );
	assert.ok( /new mw\.widgets\.CalendarWidget\( \{ date: isoDate\( m\.date \) \|\| null \}/
		.test( source ),
		'it is configured with `date`, and an empty string is not a date' );
	assert.ok( /fCalendar\.setDate\( isoDate\( m\.date \) \|\| null \)/.test( source ),
		'a copy that lands a non-ISO date has to clear the picker, not keep the old day' );
	var handlerAt = source.indexOf( "this.fCalendar.on( 'change'" );
	var handler = source.slice( handlerAt,
		source.indexOf( 'var spec = templateSpec(', handlerAt ) );
	assert.ok( /row\.syncingCalendar/.test( handler ),
		'setDate() emits change too, so the sync must not be read as a pick' );
} );

/*
 * An open row, run rather than read.
 *
 * What a copy, its Undo, an EXIF read or a rename does to a row whose form is
 * already drawn is decided by syncForm, syncFields and rebuildForm, and by
 * what buildForm wires into the description boxes, the licence dropdown and
 * the two tabs. None of that loads under Node, so those parts are cut out of
 * the source and run on stand-ins for the widgets. A box says change only
 * when its value moves, as the OOUI ones do. The licence dropdown, handed a
 * value its list does not offer, takes the first entry and says so, and its
 * setOptions hands it back the value it held, which is what OOUI 0.54.2 does.
 * The language boxes are the real ones, out of languageBoxHarness(). The
 * fields no part is cut for are boxes that hold a value, which is all
 * syncFields asks of them. A widget OOUI gives a menu or a popup puts it in
 * state.overlay as it is made, which is what OOUI 0.54.2 does with the
 * overlay the page shares, and it leaves when it is taken out of the page.
 */
function formHarness() {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var state = { saved: 0, notices: [], overlay: [] },
		langs = languageBoxHarness( { en: 'English', es: 'español', fr: 'français' } ),
		made = 0;
	function element() {
		var el = { kids: [], shown: true, toggled: {} };
		el.addClass = el.attr = el.prepend = function () {
			return el;
		};
		// As the DOM does, appending what is already there moves it to the end.
		el.append = function () {
			var added = Array.prototype.slice.call( arguments );
			el.kids = el.kids.filter( function ( kid ) {
				return added.indexOf( kid ) === -1;
			} ).concat( added );
			return el;
		};
		el.hide = function () {
			el.shown = false;
			return el;
		};
		el.show = function () {
			el.shown = true;
			return el;
		};
		el.toggle = function ( on ) {
			el.shown = !!on;
			return el;
		};
		el.is = function () {
			return el.shown;
		};
		el.text = function ( words ) {
			el.words = words;
			return el;
		};
		el.remove = function () {
			el.removed = true;
			return el;
		};
		el.empty = function () {
			el.kids = [];
			return el;
		};
		// Which of the two tabs applyMode() shows.
		el.find = function ( selector ) {
			return { toggle: function ( on ) {
				el.toggled[ selector ] = !!on;
			} };
		};
		return el;
	}
	function $() {
		return element();
	}
	// A menu or a popup, in the overlay from the moment its widget is made.
	function overlaid() {
		var part = { $element: element() };
		part.$element.detach = part.$element.remove = function () {
			var at = state.overlay.indexOf( part );
			if ( at !== -1 ) {
				state.overlay.splice( at, 1 );
			}
			return part.$element;
		};
		state.overlay.push( part );
		return part;
	}
	function menuOf( widget ) {
		var menu = overlaid();
		widget.getMenu = function () {
			return menu;
		};
		return widget;
	}
	// As jQuery's does, a key whose value is undefined is skipped.
	$.extend = function ( target, patch ) {
		Object.keys( patch ).forEach( function ( key ) {
			if ( patch[ key ] !== undefined ) {
				target[ key ] = patch[ key ];
			}
		} );
		return target;
	};
	function clean( value ) {
		if ( value === undefined || value === null ) {
			return '';
		}
		return typeof value === 'object' ? value : String( value );
	}
	function Box( config ) {
		this.value = clean( ( config || {} ).value );
		this.label = ( config || {} ).label;
		this.handlers = {};
		this.$element = element();
		this.$element.widget = this;
	}
	Box.prototype.on = function ( name, fn ) {
		( this.handlers[ name ] = this.handlers[ name ] || [] ).push( fn );
	};
	Box.prototype.emit = function ( name ) {
		var given = Array.prototype.slice.call( arguments, 1 );
		( this.handlers[ name ] || [] ).forEach( function ( fn ) {
			fn.apply( null, given );
		} );
	};
	Box.prototype.getValue = function () {
		return this.value;
	};
	Box.prototype.setValue = function ( value ) {
		value = clean( value );
		if ( value !== this.value ) {
			this.value = value;
			this.emit( 'change', value );
		}
	};
	Box.prototype.toggle = function ( on ) {
		this.shown = !!on;
	};
	Box.prototype.press = function () {
		this.emit( 'click' );
	};
	function Dropdown( config ) {
		Box.call( this, {} );
		this.options = config.options;
		this.value = this.offered( clean( config.value ) );
		this.dropdownWidget = menuOf( {} );
	}
	Dropdown.prototype = Object.create( Box.prototype );
	Dropdown.prototype.offered = function ( value ) {
		var data = this.options.map( function ( option ) {
			return option.data;
		} );
		return data.indexOf( value ) !== -1 ? value : data[ 0 ];
	};
	Dropdown.prototype.setValue = function ( value ) {
		Box.prototype.setValue.call( this, this.offered( clean( value ) ) );
	};
	Dropdown.prototype.setOptions = function ( options ) {
		this.options = options;
		this.setValue( this.value );
	};
	Dropdown.prototype.chosenLabel = function () {
		var value = this.value;
		return this.options.filter( function ( option ) {
			return option.data === value;
		} )[ 0 ].label;
	};
	function Plain() {
		this.$element = element();
	}
	function Tabs( config ) {
		Box.call( this, {} );
		this.items = config.items;
		this.selected = null;
	}
	Tabs.prototype = Object.create( Box.prototype );
	Tabs.prototype.selectItemByData = function ( data ) {
		this.selected = data;
	};
	// A click on one of them, which OOUI reports as choose.
	Tabs.prototype.choose = function ( data ) {
		var item = this.items.filter( function ( one ) {
			return one.getData() === data;
		} )[ 0 ];
		this.selected = data;
		this.emit( 'choose', item );
	};
	function Tab( config ) {
		this.data = config.data;
	}
	Tab.prototype.getData = function () {
		return this.data;
	};
	function language( initial ) {
		var box = menuOf( langs.box( initial ) );
		box.$element = element();
		box.focus = function () {
			box.fire( 'focus' );
		};
		return box;
	}
	function fields( row, m ) {
		var popup = overlaid();
		row.fName = new Box( { value: m.filename } );
		row.fDate = new Box( { value: m.date } );
		row.fCalendar = { setDate: function ( day ) {
			this.day = day;
		} };
		row.fDatePick = { getPopup: function () {
			return popup;
		} };
		row.fNewParam = menuOf( new Box( {} ) );
		row.fSource = new Box( { value: m.source } );
		row.fAuthor = new Box( { value: m.author } );
		row.fLicenseCustom = new Box( { value: m.licenseCustom } );
		row.licenseCustomField = new Box( {} );
		row.checkCustomLicense = function () {};
		row.fCats = menuOf( new Box( { value: m.categories || [] } ) );
		row.fLocation = new Box( { value: m.location } );
		row.refreshMapLinks = function () {};
		row.fExtra = new Box( { value: m.extra } );
		row.fTemplate = menuOf( new Box( { value: lib.templateFor( row.job ) } ) );
		row.paramWidgets = {};
		Object.keys( m.params || {} ).forEach( function ( param ) {
			row.paramWidgets[ param ] = new Box( { value: m.params[ param ] } );
		} );
	}
	var env = new Function( 'lib', 'state', 'stand', [
		'var OO = { ui: { TextInputWidget: stand.Box, MultilineTextInputWidget: stand.Box,',
		'        DropdownInputWidget: stand.Dropdown, ButtonWidget: stand.Box,',
		'        Widget: stand.Plain, MessageWidget: stand.Plain, FieldLayout: stand.Plain,',
		'        FieldsetLayout: stand.Plain, ButtonSelectWidget: stand.Tabs,',
		'        ButtonOptionWidget: stand.Tab } },',
		'    $ = stand.$, overlay = null, rows = {}, knownLanguages = null,',
		'    CUSTOM_LICENSE = lib.CUSTOM_LICENSE, makeLanguageInput = stand.language,',
		'    mw = { notify: function ( text ) { state.notices.push( String( text ) ); } },',
		'    languageProblem = lib.languageProblem, descriptionList = lib.descriptionList,',
		'    blankDescriptions = lib.blankDescriptions, copyFields = lib.copyFields,',
		'    syncDescriptionFields = lib.syncDescriptionFields,',
		'    licenseOptionsFor = lib.licenseOptionsFor, isoDate = lib.isoDate,',
		'    templateFor = lib.templateFor, buildWikitext = lib.buildWikitext,',
		'    buildWikitextFromFields = lib.buildWikitextFromFields,',
		'    fieldsFromWikitext = lib.fieldsFromWikitext;',
		'function saveJob() { state.saved++; }',
		'function syncExifCoords() {}',
		'function clearError() {}',
		'function pump() {}',
		'function updateSummary() {}',
		'function refreshCategoriesUsed() {}',
		'function loadLanguages() { return { then: function ( fn ) { fn(); } }; }',
		'function Row( job ) { this.job = job; this.body = { $element: $() };',
		'    this.$preview = $().hide(); }',
		'Row.prototype.refreshStatus = function () {};',
		// The parts of buildForm a sync can reach, in their order there.
		'Row.prototype.buildForm = function () {',
		'    var row = this, job = this.job, m = job.meta;',
		'    stand.fields( this, m );',
		cut( '\t\t// One description per language, added and removed here',
			'\t\t// A calendar cannot express' ),
		cut( '\t\tthis.fLicense = new OO.ui.DropdownInputWidget( {',
			'\t\tthis.fLicenseCustom = new OO.ui.TextInputWidget( {' ),
		cut( '\t\tthis.fRaw = new OO.ui.MultilineTextInputWidget( {',
			'\t\t// Three columns, and not one of them is a stretched form.' ),
		'    this.built = true;',
		'    this.applyMode();',
		'};',
		cut( '\tRow.prototype.rebuildForm = function () {',
			'\t/**\n\t * Offer the mirrored coordinates' ),
		cut( '\tRow.prototype.refreshPreview = function () {',
			'\tRow.prototype.refreshPageState = function () {' ),
		cut( '\tRow.prototype.syncForm = function () {',
			'\tRow.prototype.isSelected = function () {' ),
		cut( '\tfunction applyCopiedMeta( job, meta, fields ) {',
			'\t/**\n\t * Copy one file\'s metadata onto the files below it in the queue.' ),
		'return { Row: Row, rows: rows, applyCopiedMeta: applyCopiedMeta };'
	].join( '\n' ) )( lib, state, { $: $, Box: Box, Dropdown: Dropdown, Plain: Plain,
		Tabs: Tabs, Tab: Tab, language: language, fields: fields } );
	return {
		state: state,
		applyCopiedMeta: env.applyCopiedMeta,
		// A row as it is once it has been opened, or one nobody has opened yet.
		row: function ( meta, shut ) {
			made++;
			var job = { id: 'row' + made, state: lib.STATES.NEW, meta: meta },
				row = new env.Row( job );
			env.rows[ job.id ] = row;
			if ( !shut ) {
				row.buildForm();
			}
			return row;
		},
		// What the description list on screen holds, in order. Each box as its
		// language, its text and whether it has a bin, then the button that adds
		// a language.
		drawn: function ( row ) {
			return row.$descList.kids.filter( function ( el ) {
				return !el.removed;
			} ).map( function ( el ) {
				if ( el.widget ) {
					return el.widget.label;
				}
				var entry = row.descRows.filter( function ( one ) {
					return one.$element === el;
				} )[ 0 ];
				return [ entry.lang.settledValue(), entry.text.getValue(),
					!!el.kids[ 0 ].kids[ 2 ].widget.shown ];
			} );
		},
		addLanguage: function ( row ) {
			row.$descList.kids[ row.$descList.kids.length - 1 ].widget.press();
		}
	};
}

t( 'a copy or its undo reaches the description boxes of an open row', function () {
	// Found 2026-10-23. Every field of an open row followed a copy except the
	// descriptions, which are drawn only when the form is built. The boxes
	// went on showing the row's own text while the page carried the copied
	// one, and fixing a typo in the box on screen wrote the old text back over
	// the copy. The Undo did the same to a row opened after the copy.
	var h = formHarness(),
		ticked = [ 'description', 'descriptions', 'lang' ],
		from = { lang: 'en', description: 'Orinoco river at dusk',
			descriptions: [ { lang: 'en', text: 'Orinoco river at dusk' } ] };
	function own( name, list ) {
		return { filename: name + '.jpg', template: 'Information', lang: list[ 0 ].lang,
			description: list[ 0 ].text, descriptions: list, license: 'self|cc-by-sa-4.0' };
	}
	function type( box, more ) {
		box.setValue( box.getValue() + more );
	}
	var open = h.row( own( 'B', [ { lang: 'en', text: 'old text' },
			{ lang: 'es', text: 'texto viejo' } ] ) ),
		shut = h.row( own( 'C', [ { lang: 'en', text: 'C, its own description' } ] ), true ),
		before = [ open, shut ].map( function ( row ) {
			return lib.copyFields( {}, row.job.meta, ticked );
		} );
	h.applyCopiedMeta( open.job, from, ticked );
	h.applyCopiedMeta( shut.job, from, ticked );
	assert.deepStrictEqual( h.drawn( open ), [ [ 'en', 'Orinoco river at dusk', false ],
		'Add another language' ], 'THE BUG: the boxes kept the old text in both languages' );
	type( open.descRows[ 0 ].text, ', from the bridge' );
	assert.deepStrictEqual( lib.descriptionList( open.job.meta ),
		[ { lang: 'en', text: 'Orinoco river at dusk, from the bridge' } ],
		'so the edit made on screen keeps the copy' );

	// Nothing about the descriptions moves when an EXIF read lands or a name
	// is numbered, so the boxes stay as they are, with a language box just
	// clicked into, which empties itself, and one just added.
	var boxes = open.descRows;
	open.descRows[ 0 ].lang.focus();
	h.addLanguage( open );
	open.syncForm();
	assert.strictEqual( open.descRows, boxes, 'a sync that moved nothing builds nothing' );
	// The button that adds a language stays under the languages. Found
	// 2026-10-23: the new box went in below it.
	assert.deepStrictEqual( h.drawn( open ), [
		[ 'en', 'Orinoco river at dusk, from the bridge', false ], [ '', '', true ],
		'Add another language' ], 'and nothing that was on screen is lost' );

	h.applyCopiedMeta( open.job, before[ 0 ], ticked );
	assert.deepStrictEqual( h.drawn( open ), [ [ 'en', 'old text', false ],
		[ 'es', 'texto viejo', true ], 'Add another language' ],
	'the Undo puts both languages back on screen too' );
	type( open.descRows[ 1 ].text, ', corregido' );
	assert.deepStrictEqual( lib.descriptionList( open.job.meta ), [ { lang: 'en', text: 'old text' },
		{ lang: 'es', text: 'texto viejo, corregido' } ], 'and the next edit keeps them' );

	// The row opened after the copy is drawn from it, and the Undo reaches it.
	shut.buildForm();
	h.applyCopiedMeta( shut.job, before[ 1 ], ticked );
	assert.deepStrictEqual( h.drawn( shut ), [ [ 'en', 'C, its own description', false ],
		'Add another language' ], 'THE BUG: the Undo left the copied text in its box' );
	type( shut.descRows[ 0 ].text, '.' );
	assert.strictEqual( shut.job.meta.description, 'C, its own description.',
		'and an edit there keeps its own' );
} );

t( 'a copied or undone whole page puts an open row on the tab that publishes it',
	function () {
		// Found 2026-10-23. Which tab a row shows was decided only when its form
		// was built. A whole page copied onto a row open on Fields was what got
		// published, while the row stayed on Fields with its own page in the
		// code box, so pressing Edit code put that page back over the copy. And
		// the Undo left a row opened after the copy on the code tab with the
		// copied page, so pressing Fields read another file's page into its
		// fields.
		var h = formHarness(),
			ticked = [ 'raw' ],
			painting = lib.buildWikitext( { meta: { template: 'Artwork',
				descriptions: [ { lang: 'en', text: 'The SOURCE painting' } ],
				author: 'Someone else', license: 'PD-old-100-expired', categories: [] } } );
		function own( name ) {
			return { filename: name + '.jpg', template: 'Information', lang: 'en',
				description: name + ', its own', author: 'Wilfredor',
				descriptions: [ { lang: 'en', text: name + ', its own' } ],
				license: 'self|cc-by-sa-4.0', categories: [] };
		}
		var open = h.row( own( 'D' ) ),
			shut = h.row( own( 'E' ), true ),
			before = [ open, shut ].map( function ( row ) {
				return lib.copyFields( {}, row.job.meta, ticked );
			} );
		h.applyCopiedMeta( open.job, { raw: painting }, ticked );
		h.applyCopiedMeta( shut.job, { raw: painting }, ticked );
		assert.deepStrictEqual( {
			mode: open.codeMode, tab: open.tabs.selected, box: open.fRaw.getValue(),
			shown: open.body.$element.toggled
		}, {
			mode: true, tab: 'code', box: painting,
			shown: { '.cbu-tab-fields': false, '.cbu-tab-code': true }
		}, 'THE BUG: the row stayed on Fields, with its own page in the code box' );
		open.tabs.choose( 'code' );
		assert.strictEqual( lib.buildWikitext( open.job ), painting,
			'so pressing Edit code keeps the copied page' );

		// A sync that moved nothing, an EXIF read landing, builds nothing, or the
		// caret would leave the code mid-word. The page ends in a line break,
		// which the box holds as the page does.
		var box = open.fRaw;
		open.syncForm();
		assert.strictEqual( open.fRaw, box, 'the copied page is what the box holds' );
		box.setValue( '' );
		open.syncForm();
		assert.deepStrictEqual( { same: open.fRaw === box, mode: open.codeMode },
			{ same: true, mode: true }, 'and a page emptied by hand stays on the code tab' );

		shut.buildForm();
		h.applyCopiedMeta( shut.job, before[ 1 ], ticked );
		assert.deepStrictEqual( {
			mode: shut.codeMode, tab: shut.tabs.selected, box: shut.fRaw.getValue()
		}, {
			mode: false, tab: 'fields', box: lib.buildWikitextFromFields( shut.job )
		}, 'THE BUG: the Undo left it on the code tab, holding the copied page' );
		shut.tabs.choose( 'fields' );
		assert.deepStrictEqual( {
			template: shut.job.meta.template, author: shut.job.meta.author,
			license: shut.job.meta.license
		}, { template: 'Information', author: 'Wilfredor', license: 'self|cc-by-sa-4.0' },
		'so pressing Fields reads nothing of the other file' );

		// A copy that leaves the page alone leaves the tab and the box alone.
		var fieldsBox = shut.fRaw;
		h.applyCopiedMeta( shut.job, { categories: [ 'Rivers' ] }, [ 'categories' ] );
		assert.strictEqual( shut.fRaw, fieldsBox, 'copying other fields builds nothing' );
	} );

t( 'a copied licence an open row does not offer is kept, not the first of the list',
	function () {
		// Found 2026-10-23. A licence taken off the list stays on the files that
		// carry it, and copying one of them onto rows already opened handed
		// their dropdowns a licence they did not offer. OOUI took the first
		// entry instead, the change handler wrote that back, and every open row
		// was published under the first licence of the list, which was neither
		// its own nor the copied one.
		lib.setSettings( { licenses: [ { data: 'self|cc-by-sa-4.0', label: 'CC BY-SA 4.0' },
			{ data: 'self|cc-by-4.0', label: 'CC BY 4.0' } ], licensesSeeded: true } );
		function own( name ) {
			return { filename: name + '.jpg', template: 'Information', lang: 'en',
				descriptions: [ { lang: 'en', text: name } ], license: 'self|cc-zero' };
		}
		var h = formHarness(),
			open = h.row( own( 'B' ) ),
			shut = h.row( own( 'C' ), true ),
			ticked = [ 'license' ],
			before = [ open, shut ].map( function ( row ) {
				return lib.copyFields( {}, row.job.meta, ticked );
			} );
		h.applyCopiedMeta( open.job, { license: 'Cc-by-sa-3.0' }, ticked );
		h.applyCopiedMeta( shut.job, { license: 'Cc-by-sa-3.0' }, ticked );
		assert.deepStrictEqual( {
			stored: open.job.meta.license, shown: open.fLicense.getValue()
		}, { stored: 'Cc-by-sa-3.0', shown: 'Cc-by-sa-3.0' },
		'THE BUG: both became self|cc-by-sa-4.0, the first of the list' );
		// Opened after the copy, the row offers the copied licence and not its
		// own, so the Undo hands it one its list does not have either.
		shut.buildForm();
		h.applyCopiedMeta( shut.job, before[ 1 ], ticked );
		assert.deepStrictEqual( {
			stored: shut.job.meta.license, shown: shut.fLicense.getValue(),
			label: shut.fLicense.chosenLabel()
		}, {
			stored: 'self|cc-zero', shown: 'self|cc-zero',
			label: 'self|cc-zero (kept from this file)'
		}, 'and the Undo puts back the one the file kept' );
		// A licence chosen by hand is still written down at once.
		var saves = h.state.saved;
		open.fLicense.setValue( 'self|cc-by-4.0' );
		assert.deepStrictEqual( { stored: open.job.meta.license, saved: h.state.saved - saves },
			{ stored: 'self|cc-by-4.0', saved: 1 }, 'a pick is not a sync' );
		lib.setSettings( null );
	} );

t( 'a form built again or taken off the list leaves none of its menus in the page',
	function () {
		// Found 2026-10-23. OOUI puts the menus of the combo boxes, of the
		// licence dropdown and of the category box, and the popup of the
		// calendar button, in the overlay the whole page shares, not in the
		// row. Building a form again emptied the row and left all of them
		// there, and so did a language taken out of the description and a row
		// taken off the list, by its bin or by the sweep of published files.
		// Each kept its widget, the row and the file in memory until the tab
		// was closed, and a batch described one file after another left a set
		// behind for every build.
		var h = formHarness(),
			overlay = h.state.overlay;
		function own( name ) {
			return { filename: name + '.jpg', template: 'Information', lang: 'en',
				license: 'self|cc-by-sa-4.0', descriptions: [ { lang: 'en', text: name },
					{ lang: 'es', text: name + ' en la tarde' } ] };
		}
		// What OOUI put in the page for a row as its form was built.
		function built( meta ) {
			var had = overlay.slice(),
				row = h.row( meta );
			row.parts = overlay.filter( function ( part ) {
				return had.indexOf( part ) === -1;
			} );
			return row;
		}
		function rebuilt( row ) {
			var had = overlay.slice();
			row.rebuildForm();
			row.parts = overlay.filter( function ( part ) {
				return had.indexOf( part ) === -1;
			} );
		}
		function inPage( parts ) {
			return parts.filter( function ( part ) {
				return overlay.indexOf( part ) !== -1;
			} ).length;
		}
		function listed( row, list ) {
			list.rows[ row.job.id ] = row;
			list.jobs.push( row.job );
			row.panel = { $element: { remove: function () {} } };
		}
		var tower = built( own( 'Tower' ) ),
			bridge = built( own( 'Bridge' ) ),
			first = bridge.parts;
		rebuilt( bridge );
		rebuilt( bridge );
		assert.deepStrictEqual( [ first.length, inPage( first ), overlay.length ], [ 7, 0, 14 ],
			'THE BUG: every build left behind the menus of both languages, the template, ' +
			'the new parameter, the licence and the categories, and the calendar' );

		// A language taken out of the description, by its bin, which is the
		// third thing on its line.
		var spanish = bridge.descRows[ 1 ];
		spanish.$element.kids[ 0 ].kids[ 2 ].widget.press();
		assert.deepStrictEqual( [ inPage( [ spanish.lang.getMenu() ] ), inPage( bridge.parts ) ],
			[ 0, 6 ], 'THE BUG: its menu of languages stayed, and the rest of the form keeps its own' );

		// The bridge binned while the tower stays on the list.
		var shown = { jobs: [], rows: {} };
		listed( tower, shown );
		listed( bridge, shown );
		undoHarness( shown ).removeJobs( [ bridge.job ], 'Bridge.jpg' );
		assert.deepStrictEqual( [ inPage( bridge.parts ), inPage( tower.parts ) ], [ 0, 7 ],
			'THE BUG: the bin left the menus of the row it took, and the row still listed ' +
			'keeps its own' );

		// A published file tidied away a few seconds after it lands.
		var env = nearbyHarness(),
			dome = built( own( 'Dome' ) );
		dome.job.state = lib.STATES.DONE;
		listed( tower, { jobs: env.jobs(), rows: env.state.rows } );
		listed( dome, { jobs: env.jobs(), rows: env.state.rows } );
		env.tidySoon();
		env.wait();
		assert.deepStrictEqual( [ env.state.deleted, inPage( dome.parts ), inPage( tower.parts ) ],
			[ [ dome.job.id ], 0, 7 ], 'THE BUG: and so did the sweep' );
	} );

/* ---------------------------------------------------------------- EXIF */

t( 'reads the EXIF timestamp format and keeps the time', function () {
	// RoyZuo, 2026-09-03: the tool wrote the day only where UploadWizard writes
	// "yyyy-mm-dd hh:mm:ss", and he would not upload with it for that reason.
	// DateTimeOriginal is read precisely because it says when the shutter
	// fired, so throwing the time away defeated the point of reading it.
	assert.strictEqual( lib.exifDateToIso( '2026:03:15 10:22:31' ), '2026-03-15 10:22:31' );
	assert.strictEqual( lib.exifDateToIso( '  1998:12:01 08:30:00 ' ), '1998-12-01 08:30:00' );
	// A tag with no time at all still gives the day.
	assert.strictEqual( lib.exifDateToIso( '2026:03:15' ), '2026-03-15' );
	// Seconds are not invented when the tag does not carry them.
	assert.strictEqual( lib.exifDateToIso( '2026:03:15 10:22' ), '2026-03-15 10:22' );
	// No timezone is added: EXIF local time does not have one.
	assert.ok( !/[Z+]/.test( lib.exifDateToIso( '2026:03:15 10:22:31' ) ) );
} );

t( 'a clock nobody set gives the day alone, as UploadWizard does', function () {
	// UploadWizard's prefillDate keeps the time and leaves it out when it reads
	// 00:00:00. Cameras do not write a whole zeroed clock; scanners and
	// conversion tools do, so the zeros are a field never filled rather than a
	// photograph taken at midnight.
	assert.strictEqual( lib.exifDateToIso( '1998:12:01 00:00:00' ), '1998-12-01' );
	assert.strictEqual( lib.exifDateToIso( '1998:12:01 00:00' ), '1998-12-01' );
	assert.strictEqual( lib.exifDateToIso( '1998:12:01 00:00:01' ), '1998-12-01 00:00:01' );
} );

t( 'falls back through the tags UploadWizard reads, in its order', function () {
	assert.strictEqual( lib.metaFromJpeg( { exif: {
		DateTimeOriginal: { value: '2019:07:04 08:00:00' },
		DateTimeDigitized: { value: '2024:01:01 09:00:00' }
	}, tiff: { DateTime: { value: '2025:01:01 10:00:00' } } } ).date,
	'2019-07-04 08:00:00', 'the shutter time wins' );
	assert.strictEqual( lib.metaFromJpeg( { exif: {
		DateTimeDigitized: { value: '2024:01:01 09:00:00' }
	}, tiff: { DateTime: { value: '2025:01:01 10:00:00' } } } ).date,
	'2024-01-01 09:00:00', 'then the digitised time' );
	// DateTime is what an editing program rewrites when it saves, so it is the
	// last resort rather than an equal.
	assert.strictEqual( lib.metaFromJpeg( {
		tiff: { DateTime: { value: '2025:01:01 10:00:00' } } } ).date,
	'2025-01-01 10:00:00', 'and only then the generic one' );
} );

t( 'a broken clock loses the time, not the day', function () {
	assert.strictEqual( lib.exifDateToIso( '2026:03:15 25:00:00' ), '2026-03-15' );
	assert.strictEqual( lib.exifDateToIso( '2026:03:15 10:99:00' ), '2026-03-15' );
} );

t( 'the date the EXIF read produces is one the date box accepts', function () {
	// The two have to agree: a value the reader writes and the validator
	// refuses would put every camera file into a red field.
	var written = lib.exifDateToIso( '2026:03:15 10:22:31' );
	assert.strictEqual( lib.dateProblem( written ), null );
	assert.strictEqual( lib.dateProblem( lib.exifDateToIso( '2026:03:15 10:22' ) ), null );
	assert.strictEqual( lib.dateProblem( lib.exifDateToIso( '2026:03:15' ) ), null );
} );

t( 'refuses timestamps that are not real dates', function () {
	[ '', null, undefined, '0000:00:00 00:00:00', '2026:13:01 00:00:00',
		'2026:02:32 00:00:00', 'yesterday' ].forEach( function ( bad ) {
		assert.strictEqual( lib.exifDateToIso( bad ), null, JSON.stringify( bad ) );
	} );
} );

t( 'prefers the moment the shutter fired over the digitised time', function () {
	var meta = { exif: {
		DateTimeOriginal: { value: '2019:07:04 08:00:00' },
		DateTimeDigitized: { value: '2024:01:01 08:00:00' }
	} };
	assert.strictEqual( lib.metaFromJpeg( meta ).date, '2019-07-04 08:00:00' );
} );

t( 'falls back to the digitised time when there is no original', function () {
	var meta = { exif: { DateTimeDigitized: { value: '2024:01:01 08:00:00' } } };
	assert.strictEqual( lib.metaFromJpeg( meta ).date, '2024-01-01 08:00:00' );
} );

t( 'turns the GPS pair into a Location argument', function () {
	var meta = { gps: { latitude: { value: 46.8123456 }, longitude: { value: -71.2075 } } };
	assert.strictEqual( lib.metaFromJpeg( meta ).location, '46.812346 -71.207500' );
} );

t( 'ignores half a coordinate and survives a file with no metadata', function () {
	var half = lib.metaFromJpeg( { gps: { latitude: { value: 10 } } } );
	assert.strictEqual( half.location, undefined, 'half a pair is not a location' );
	assert.strictEqual( half.date, undefined );
	assert.deepStrictEqual( lib.metaFromJpeg( null ), {}, 'nothing at all' );
	assert.strictEqual( lib.metaFromJpeg( {} ).date, undefined );
} );

t( 'reports what the file carries today, to be compared with what was typed', function () {
	var now = lib.metaFromJpeg( {
		exif: { DateTimeOriginal: { value: '2024:04:21 18:27:54' },
			BodySerialNumber: { value: '3005421' } },
		tiff: { Software: { value: 'Adobe Photoshop 25.6 (Macintosh)' },
			Make: { value: 'NIKON CORPORATION' }, Model: { value: 'NIKON Z 7_2' } },
		gps: { latitude: { value: 46.8117 }, longitude: { value: -71.2047 } }
	} ).current;
	assert.strictEqual( now.timestamp, '2024:04:21 18:27:54',
		'the raw EXIF spelling, which is what goes back into the file' );
	assert.strictEqual( now.software, 'Adobe Photoshop 25.6 (Macintosh)' );
	assert.strictEqual( now.serial, '3005421' );
	assert.strictEqual( now.camera, 'NIKON CORPORATION NIKON Z 7_2' );
	assert.strictEqual( now.coords, '46.811700 -71.204700' );
} );

t( 'a file with nothing to remove reports empty values, not undefined', function () {
	var now = lib.metaFromJpeg( {} ).current;
	assert.strictEqual( now.software, '' );
	assert.strictEqual( now.coords, undefined, 'no coordinates means no entry' );
} );

/* ---------------------------------------------------------- batch report */

function job( over ) {
	var j = Object.assign( { id: 'x', state: 'new' }, over );
	// meta must be merged AFTER the spread, or a partial meta in the override
	// silently replaces the defaults instead of extending them.
	j.meta = Object.assign( { description: 'd', categories: [ 'C' ] }, over.meta || {} );
	return j;
}

t( 'lists every kind of problem in the batch', function () {
	var list = [
		job( { id: 'a', meta: { description: '' } } ),
		job( { id: 'b', nameTaken: true } ),
		job( { id: 'c', meta: { categories: [] } } ),
		job( { id: 'e' } )
	];
	var report = lib.validateBatch( list, { a: 1, b: 1, c: 1 } );
	assert.deepStrictEqual( report.noDescription.map( function ( j ) {
		return j.id;
	} ), [ 'a' ] );
	assert.deepStrictEqual( report.nameTaken.map( function ( j ) {
		return j.id;
	} ), [ 'b' ] );
	assert.deepStrictEqual( report.noCategories.map( function ( j ) {
		return j.id;
	} ), [ 'c' ] );
	assert.deepStrictEqual( report.notLoaded.map( function ( j ) {
		return j.id;
	} ), [ 'e' ], 'the file with no bytes bound' );
} );

t( 'catches two files heading for the same title', function () {
	// The API only reports this once the first file has landed, and the second
	// then uploads a new version OVER it.
	var a = job( { id: 'a', meta: { filename: 'Rio Orinoco.jpg' } } );
	var b = job( { id: 'b', meta: { filename: 'rio orinoco.jpg' } } );
	var c = job( { id: 'c', meta: { filename: 'Something else.jpg' } } );
	var report = lib.validateBatch( [ a, b, c ], { a: 1, b: 1, c: 1 } );
	assert.deepStrictEqual( report.clashing.map( function ( j ) {
		return j.id;
	} ).sort(), [ 'a', 'b' ], 'titles differ only in case, which MediaWiki folds' );
	assert.ok( /clash/.test( lib.describeReport( report ) ) );
} );

t( 'a name already published is not a clash', function () {
	var done = job( { id: 'a', state: 'done', meta: { filename: 'X.jpg' } } );
	var next = job( { id: 'b', meta: { filename: 'X.jpg' } } );
	var report = lib.validateBatch( [ done, next ], { a: 1, b: 1 } );
	assert.strictEqual( report.clashing.length, 0 );
} );

t( 'published files are past being a problem', function () {
	var report = lib.validateBatch(
		[ job( { id: 'a', state: 'done', meta: { description: '', categories: [] } } ) ], {} );
	assert.strictEqual( report.noDescription.length, 0 );
	assert.strictEqual( report.notLoaded.length, 0 );
} );

t( 'says so plainly when nothing is wrong', function () {
	var report = lib.validateBatch( [ job( { id: 'a' } ) ], { a: 1 } );
	assert.strictEqual( lib.describeReport( report ), 'Everything is ready to upload.' );
} );

t( 'counts in singular and plural', function () {
	var one = lib.validateBatch( [ job( { id: 'a', meta: { description: '' } } ) ], { a: 1 } );
	assert.ok( /1 file has no description/.test( lib.describeReport( one ) ) );
	var two = lib.validateBatch( [
		job( { id: 'a', meta: { description: '' } } ),
		job( { id: 'b', meta: { description: '' } } )
	], { a: 1, b: 1 } );
	assert.ok( /2 files have no description/.test( lib.describeReport( two ) ) );
} );

/* ------------------------------------------------------------------ wording */

t( 'counts one thing in the singular', function () {
	assert.strictEqual( lib.plural( 1, 'file' ), '1 file' );
	assert.strictEqual( lib.plural( 0, 'file' ), '0 files' );
	assert.strictEqual( lib.plural( 2, 'file' ), '2 files' );
	assert.strictEqual( lib.plural( 1, 'entry', 'entries' ), '1 entry' );
	assert.strictEqual( lib.plural( 3, 'entry', 'entries' ), '3 entries' );
} );

t( 'the summary mentions only what is actually the case', function () {
	var quiet = lib.summaryText( { total: 1, done: 0, inFlight: 0, stashed: 0,
		error: 0, undescribed: 0, unbound: 0 } );
	assert.strictEqual( quiet, '1 file · ready to upload',
		'zeroes must not be printed, they bury the number that matters' );
} );

t( 'the summary reports the problems it has', function () {
	var busy = lib.summaryText( { total: 12, done: 3, inFlight: 2, stashed: 1,
		error: 1, undescribed: 4, unbound: 0 } );
	// Singular and plural now agree per clause, not only on the total.
	assert.strictEqual( busy, '12 files · 3 published · 2 uploading · ' +
		'1 waiting to be published · 1 needs attention · 4 still need a description' );
	assert.ok( busy.indexOf( 'waiting to be selected' ) === -1 );
} );

t( 'an empty queue says what to do instead of counting nothing', function () {
	assert.strictEqual( lib.summaryText( { total: 0, done: 0, inFlight: 0,
		stashed: 0, error: 0, undescribed: 0, unbound: 0 } ),
	'No files yet, use Select files or Add a folder to start' );
} );

t( 'every clause agrees in number', function () {
	var one = lib.summaryText( { total: 1, done: 0, inFlight: 0, stashed: 0,
		error: 1, undescribed: 1, unbound: 1 } );
	assert.ok( one.indexOf( '1 needs attention' ) !== -1, one );
	assert.ok( one.indexOf( '1 still needs a description' ) !== -1, one );
	assert.ok( one.indexOf( '1 needs to be picked again' ) !== -1, one );
	var two = lib.summaryText( { total: 2, done: 0, inFlight: 0, stashed: 0,
		error: 2, undescribed: 2, unbound: 2 } );
	assert.ok( two.indexOf( '2 need attention' ) !== -1, two );
	assert.ok( two.indexOf( '2 still need a description' ) !== -1, two );
} );

/* ------------------------------------------------- resume without truncating */

t( 'a file too big to assemble in one request goes through the job queue', function () {
	// What [[User:Rillke/bigChunkedUpload.js]] does for a long video: async=1
	// on every chunk, then checkstatus while the server assembles and
	// publishes. Used only where it is needed, a synchronous answer is
	// simpler, and a job queue brings T61917 with it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var stash = source.slice( source.indexOf( 'function resumableChunkedStash' ),
		source.indexOf( 'function stashFile' ) );
	assert.ok( /file\.size > ASYNC_BYTES/.test( stash ),
		'the small ones must stay synchronous' );
	assert.ok( /up\.result === 'Poll'[\s\S]{0,200}pollUpload\(/.test( stash ),
		'a queued chunk is not a finished chunk' );
	assert.ok( /up\.offset === 'number' && up\.offset > start/.test( stash ),
		'the server says where the next byte goes; counting it ourselves is ' +
		'how a lost answer becomes an offset mismatch' );
	var poll = source.slice( source.indexOf( 'function pollUpload' ),
		source.indexOf( 'function chunkBytes' ) );
	assert.ok( /Date\.now\(\) > until[\s\S]{0,160}'stashfailed'/.test( poll ),
		'polling has to end: a status that never updates is a known bug, and ' +
		'the answer to it is to send the file again' );
	var pubAt = source.indexOf( 'function publish( job, overWarnings )' );
	var pub = source.slice( pubAt, source.indexOf( 'function overridable' ) );
	assert.ok( pub.length > 800, 'the slice must still hold publish()' );
	assert.ok( /params\.async = 1/.test( pub ),
		'publishing a huge file is queued on the server too' );
	// And both sizes must stay abortable. api.uploadFromStash() ends in a
	// .then(), which makes a fresh promise with no abort, so the handle the
	// queue registers was undefined and binning a row mid publish aborted
	// nothing: the file landed on Commons after the user was told it was gone.
	// Comments stripped: the reason that call is not used is written in this
	// very function and would satisfy a plain grep for it.
	var pubCode = pub.split( '\n' ).map( function ( line ) {
		return line.replace( /\/\/.*$/, '' );
	} ).join( '\n' );
	assert.ok( !/api\.uploadFromStash/.test( pubCode ),
		'that call cannot be used here, it throws the abort away' );
	assert.ok( /guarded\.abort = request\.abort/.test( pub ) &&
		/chain\.abort = request\.abort/.test( pub ),
		'the abort is carried across every promise this builds' );
	// The four lines uploadFromStash adds have to be here instead of lost.
	assert.ok( /params\.filekey = job\.filekey/.test( pub ) &&
		/params\.action = 'upload'/.test( pub ) &&
		/result\.upload\.warnings[\s\S]{0,160}reject/.test( pub ),
	'including turning a warning into a rejection, which the queue reads' );
} );

ta( 'one lost answer while the server finishes a file does not end the wait',
	function () {
		// Found in review on 2026-10-17. A file over 100 MiB is published by a
		// job on the server, and the wait for it ended at the first poll that
		// got no answer. The queue then published the same stash again, Commons
		// refused that because the first was still running, the row stopped in
		// error, and the first publish put the file on Commons anyway.
		var state = { chunk: 5, file: { size: 10 } },
			h = chunkHarness( state ),
			job = { id: 'b', state: 'publishing', filekey: 'KB',
				stashedSize: 200 * 1024 * 1024, meta: { filename: 'Big.tif' } },
			first, second;
		/** What a promise ended with, once it has. */
		function heard( promise ) {
			var into = { said: null };
			promise.then( function ( result ) {
				into.said = [ 'published', result.upload.filename ];
			}, function ( code ) {
				into.said = [ 'refused', code ];
			} );
			return into;
		}
		function polls() {
			return state.posts.filter( function ( post ) {
				return post.params.checkstatus;
			} ).length;
		}
		first = heard( h.publish( job, false ) );
		state.posts[ 0 ].answer.resolve( { upload: { result: 'Poll', stage: 'queued' } } );
		return eventually( function () {
			return polls() === 1;
		}, 'the first poll' ).then( function () {
			state.posts[ 1 ].answer.reject( 'http', { textStatus: 'error' } );
			return eventually( function () {
				return state.timers.length === 1 || first.said;
			}, 'what the dropped poll leads to' );
		} ).then( function () {
			assert.strictEqual( first.said, null, 'THE BUG: one dropped poll ended the wait' );
			state.timers.shift().fn();
			assert.deepStrictEqual( [ polls(), state.posts[ 2 ].params.filekey ], [ 2, 'KB' ],
				'it asks again about the same stash' );
			state.posts[ 2 ].answer.resolve( { upload: { result: 'Success',
				filename: 'Big.tif' } } );
			return eventually( function () {
				return first.said;
			}, 'the answer' );
		} ).then( function () {
			assert.deepStrictEqual( first.said, [ 'published', 'Big.tif' ] );
			assert.strictEqual( state.posts.length, 3, 'and nothing was published twice' );
			// A publish sent again while the first is still running is refused
			// with publishfailed. That is the first one still at work, so its
			// stash is waited on, and nothing is sent a third time.
			second = heard( h.publish( job, false ) );
			state.posts[ 3 ].answer.reject( 'publishfailed', { error: { code: 'publishfailed',
				info: 'Upload from stash already in progress.' } } );
			return eventually( function () {
				return polls() === 3 || second.said;
			}, 'what the refusal leads to' );
		} ).then( function () {
			assert.strictEqual( second.said, null,
				'THE BUG: the publish still running was taken for a failure' );
			assert.strictEqual( state.posts[ 4 ].params.filekey, 'KB' );
			state.posts[ 4 ].answer.resolve( { upload: { result: 'Success',
				filename: 'Big.tif' } } );
			return eventually( function () {
				return second.said;
			}, 'the answer about the first' );
		} ).then( function () {
			assert.deepStrictEqual( second.said, [ 'published', 'Big.tif' ] );
			assert.strictEqual( state.posts.length, 5 );
			// What still ends the wait at once. A login that is gone, which has
			// to pause the queue, a job the server says failed, and a question
			// that has gone unanswered for as long as the wait lasts.
			var cases = [ [ 'assertuserfailed', 0 ], [ 'stashfailed', 0 ],
				[ 'http', 20 * 60 * 1000 + 1 ] ];
			return cases.reduce( function ( wait, item ) {
				return wait.then( function () {
					var before = state.posts.length,
						asked;
					state.now = 0;
					asked = heard( h.pollUpload( 'KC', null, job ) );
					state.now = item[ 1 ];
					state.posts[ before ].answer.reject( item[ 0 ], {} );
					return eventually( function () {
						return asked.said;
					}, item[ 0 ] ).then( function () {
						assert.deepStrictEqual( asked.said, [ 'refused', item[ 0 ] ] );
						assert.strictEqual( state.timers.length, 0,
							item[ 0 ] + ' is not asked again' );
					} );
				} );
			}, Promise.resolve() );
		} );
	} );

t( 'one request carries as much as Commons will take', function () {
	// Measured against Commons on 2026-08-24 with a 24.3 MiB photograph:
	// 5 MiB pieces 30.8s, 20 MiB pieces 28.1s, one request 24.5s. Commons
	// itself allows 100 MiB per request (maxPhpUploadSize); UploadWizard's
	// 5 MiB is a conservative default, not a limit.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( lib.CHUNK_CHOICES.big > lib.CHUNK_CHOICES.balanced &&
		lib.CHUNK_CHOICES.balanced > lib.CHUNK_CHOICES.small );
	assert.strictEqual( lib.CHUNK_CHOICES.small, 5 * 1024 * 1024,
		'the smallest stays what every other tool sends' );
	assert.ok( lib.CHUNK_CHOICES.big <= 100 * 1024 * 1024,
		'and the largest stays under what Commons accepts in one request' );
	var fn = source.slice( source.indexOf( 'function chunkBytes' ),
		source.indexOf( 'function partialStash' ) );
	assert.ok( /MAX_REQUEST_BYTES/.test( fn ),
		'a hand-edited settings page must not ask for a request Commons refuses' );
	assert.ok( !/[^_]CHUNK_SIZE/.test( source ),
		'nothing may go on using a fixed size behind the setting' );
} );

t( 'a checkpoint with no key to resume into is not a checkpoint', function () {
	// `filekeyneeded: Must supply a "filekey" when "offset" is non-zero` is
	// answered every time, so a job saved in that state retried for ever.
	// mediawiki.api treats a warning on a MIDDLE chunk as success, and that
	// answer need not carry a filekey, which is how it was written.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function resumableChunkedStash' ),
		source.indexOf( 'function stashFile' ) );
	assert.ok( /start > 0 && !filekey/.test( fn ),
		'a stored offset with no filekey must start the file again' );
	assert.ok( /!filekey && end < file\.size/.test( fn ) &&
		/deferred\.reject\( 'stashfailed', result \)/.test( fn ),
		'and must never be written in the first place' );
	assert.ok( /code === 'filekeyneeded'/.test( source ),
		'the code itself has to drop the checkpoint and be retryable' );
} );

t( 'a checkpoint written for bytes of another size is not resumed into', function () {
	// Found in review on 2026-10-17. A checkpoint lasts across a reload now,
	// and the bytes sent are the file as rewritten for its EXIF, which another
	// version of the EXIF module may write differently. Resuming put the tail
	// of the new bytes after the head of the old, and the sizes still agreed.
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		at = source.indexOf( '\tfunction resumableChunkedStash( job, file, data ) {' ),
		calls = [],
		run = new Function( 'jqStandIn', 'calls', [
			'var $ = jqStandIn, ASYNC_BYTES = 1e9, CHUNK_RETRIES = 0,',
			'    api = { uploadChunk: function ( file, data, start, end, filekey ) {',
			'        calls.push( { start: start, filekey: filekey } );',
			'        var waiting = { progress: function () { return waiting; },',
			'            done: function ( fn ) { calls.landed = fn; return waiting; },',
			'            fail: function () { return waiting; }, abort: function () {} };',
			'        return waiting; } };',
			'function chunkBytes() { return 4; }',
			'function saveJob() {}',
			'function logEvent() {}',
			'function humanBytes( n ) { return String( n ); }',
			'function pollUpload() {}',
			source.slice( at, source.indexOf( '\n\t}\n', at ) + 3 ),
			'return resumableChunkedStash;'
		].join( '\n' ) )( jqStandIn, calls ),
		file = { size: 10 };
	run( { filekey: 'K', offset: 4, stashTotal: 12, meta: { filename: 'a' } }, file, {} );
	assert.deepStrictEqual( calls[ 0 ], { start: 0, filekey: '' },
		'bytes of another size start again' );
	run( { filekey: 'K', offset: 4, stashTotal: 10, meta: { filename: 'b' } }, file, {} );
	assert.deepStrictEqual( calls[ 1 ], { start: 4, filekey: 'K' }, 'the same size resumes' );
	run( { filekey: 'K', offset: 4, meta: { filename: 'c' } }, file, {} );
	assert.deepStrictEqual( calls[ 2 ], { start: 4, filekey: 'K' },
		'and so does a checkpoint written before the size was kept' );
	var fn = source.slice( at, source.indexOf( '\n\t}\n', at ) );
	// Three since the server's own offset is taken from a refused chunk too.
	assert.strictEqual( ( fn.match( /job\.stashTotal = file\.size;/g ) || [] ).length, 3,
		'every checkpoint written says which size it was for' );

	// Nor into bytes rewritten since, which are the same size. Found in review
	// the same day: coordinates corrected while a chunk was on its way, then a
	// reload, and the photograph went out with the coordinates corrected away.
	run( { filekey: 'K', offset: 4, stashTotal: 10, stashGeneration: 1,
		bytesGeneration: 2, meta: { filename: 'd' } }, file, {} );
	assert.deepStrictEqual( calls[ 3 ], { start: 0, filekey: '' },
		'a checkpoint for other bytes starts again' );
	run( { filekey: 'K', offset: 4, stashTotal: 10, bytesGeneration: 1,
		meta: { filename: 'e' } }, file, {} );
	assert.deepStrictEqual( calls[ 4 ], { start: 0, filekey: '' },
		'and so does one written before the mark, once the bytes were rewritten' );
	var editing = { filekey: '', offset: 0, bytesGeneration: 0, meta: { filename: 'f' } };
	run( editing, file, {} );
	// The coordinates change while the first chunk is on its way, as
	// syncExifCoords() does it, and then the chunk lands.
	editing.bytesGeneration = 1;
	editing.filekey = null;
	calls.landed( { upload: { result: 'Continue', filekey: 'K5', offset: 4 } } );
	assert.deepStrictEqual( [ editing.filekey, editing.offset || 0 ], [ null, 0 ],
		'and a chunk landing after the edit does not write the old key back' );
} );

t( 'a filekey from a chunk half way through is not a finished stash', function () {
	// File:Museu Paranaense, Curitiba, Parana.jpg was published as exactly
	// 5242880 bytes, its first chunk, because a failed chunk answer carrying a
	// filekey was taken as a completed upload.
	var size = 15 * 1024 * 1024;
	assert.strictEqual(
		lib.partialStash( { result: 'Continue', filekey: 'k', offset: 5242880 }, size ),
		true );
	assert.strictEqual( lib.partialStash( { filekey: 'k', offset: 5242880 }, size ), true,
		'the byte count alone is enough to know' );
	assert.strictEqual( lib.partialStash( { filekey: 'k', offset: size }, size ), false,
		'every byte accounted for is a finished stash' );
	assert.strictEqual( lib.partialStash( { result: 'Warning', filekey: 'k',
		warnings: { duplicate: [ 'X.jpg' ] } }, size ), false,
		'a warning at the end still means the whole file arrived' );
	assert.strictEqual( lib.partialStash( null, size ), false );
} );

/**
 * The transfer itself, run rather than read.
 *
 * pollUpload, resumableChunkedStash, stash, stashFile and publish are cut out
 * of the source with prestashJob to drive them, and the wiki is the test's to
 * answer one request at a time. Every chunk sent is kept in state.chunks with
 * the Deferred that answers it, every other request in state.posts, and every
 * timer the code sets in state.timers, to be run when the test says. The
 * clock is state.now. A file is only its size here, since nothing reads it.
 */
function chunkHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.chunks = [];
	state.posts = [];
	state.timers = [];
	state.log = [];
	state.rates = [];
	state.now = state.now || 0;
	state.rows = state.rows || {};
	state.api = state.api || {
		uploadChunk: function ( file, data, start, end, filekey ) {
			var answer = jqDeferred(),
				call = { start: start, end: end, filekey: filekey, answer: answer,
					aborted: false };
			state.chunks.push( call );
			// What mediawiki.api hands back. Its abort reaches the first try
			// only, so once that try has failed and the chunk is being sent
			// again, aborting it changes nothing.
			return answer.promise( { abort: function () {
				call.aborted = true;
			} } );
		},
		postWithEditToken: function ( params ) {
			var answer = jqDeferred();
			state.posts.push( { params: params, answer: answer } );
			return answer.promise( { abort: function () {} } );
		}
	};
	var body = [
		cut( '\tvar ASYNC_BYTES = 100 * 1024 * 1024,',
			'\t/**\n\t * Has this file already landed on Commons?' ),
		cut( '\tfunction publish( job, overWarnings ) {',
			'\t/**\n\t * Warnings the user may legitimately wave through.' ),
		cut( '\tfunction prestashJob( job ) {', '\t/** Everything except the paused flag.' )
	].join( '\n' );
	var clock = { now: function () {
		return state.now;
	} };
	return new Function( 'state', 'lib', '$', 'Date', [
		'var STATES = lib.STATES, BACKOFF = [ 5000, 15000, 60000, 180000 ],',
		'    CHUNK_RETRIES = 2, MAX_REQUEST_BYTES = 100 * 1024 * 1024,',
		'    CHUNK_CHOICES = { big: state.chunk }, DEFAULT_CHUNK = "big", settings = {},',
		'    api = state.api, aborters = {}, prestashing = {}, running = 0,',
		'    paused = true, rows = state.rows, blobs = {},',
		'    retryable = lib.retryable, stashNotFound = lib.stashNotFound,',
		'    uploadErrorText = lib.uploadErrorText;',
		'var setTimeout = function ( fn, ms ) {',
		'    state.timers.push( { fn: fn, ms: ms } ); return state.timers.length; };',
		'function saveJob() {}',
		'function logEvent( text, data ) {',
		'    state.log.push( text + ( data ? " " + JSON.stringify( data ) : "" ) ); }',
		'function logHeader() {}',
		'function logProgress( job, fraction, done, total, rate ) { state.rates.push( rate ); }',
		'function logProgressEnd() {}',
		'function humanBytes( n ) { return n + " B"; }',
		'function exifCoordEdits() { return null; }',
		'function usableBytes() { return $.Deferred().resolve( "ok" ).promise(); }',
		'function fileForUpload() { return $.Deferred().resolve( state.file ).promise(); }',
		'function classifyStashFailure( job, sent, code, result, deferred ) {',
		'    deferred.reject( code, result ); }',
		'function noteBytesChanged() {}',
		'function buildWikitext() { return ""; }',
		'function hasDescription() { return true; }',
		// The real one leaves a removed file alone.
		'function setState( job, to ) { if ( !job.cancelled ) { job.state = to; } }',
		'function sessionCode( code ) { return code === "assertuserfailed"; }',
		'function sessionDied() {}',
		'function pump() {}',
		body,
		'return { prestashJob: prestashJob, pollUpload: pollUpload, publish: publish,',
		'    abort: function ( id ) { aborters[ id ](); },',
		'    idle: function () { return running === 0; } };'
	].join( '\n' ) )( state, lib, jqStandIn, clock );
}

/** A file of `size` going up in pieces of `chunk`, through prestashJob. */
function chunkedTransfer( size, chunk, extra ) {
	var state = { chunk: chunk, file: { size: size, name: 'p.png', type: 'image/png' } };
	Object.keys( extra || {} ).forEach( function ( key ) {
		state[ key ] = extra[ key ];
	} );
	var h = chunkHarness( state ),
		job = { id: 'p', name: 'p.png', state: 'new', attempts: 0,
			meta: { filename: 'P.png', description: 'x' } };
	h.prestashJob( job );
	return eventually( function () {
		return state.chunks.length === 1;
	}, 'the first chunk' ).then( function () {
		return { state: state, h: h, job: job,
			last: function () {
				return state.chunks[ state.chunks.length - 1 ];
			},
			land: function ( offset ) {
				state.chunks[ state.chunks.length - 1 ].answer.resolve( { upload: {
					result: offset >= size ? 'Success' : 'Continue',
					filekey: 'K', offset: offset } } );
			},
			refuse: function ( offset ) {
				state.chunks[ state.chunks.length - 1 ].answer.reject( 'stashfailed',
					{ error: { code: 'stashfailed', info: 'Invalid chunk offset',
						offset: offset } } );
			},
			starts: function () {
				return state.chunks.map( function ( call ) {
					return call.start;
				} );
			} };
	} );
}

ta( 'a chunk whose answer was lost carries on from where the server says it is',
	function () {
		// Found in review on 2026-10-17. Commons stored a chunk and its answer
		// never arrived, so the same chunk went again and was refused with
		// stashfailed, "Invalid chunk offset" and the offset the server had
		// really reached. Nothing read that offset. The file was sent again
		// from its first byte while a good session sat on the server, 75 MiB
		// for a 40 MiB file, and a few of those used up every retry.
		return chunkedTransfer( 40, 5 ).then( function ( run ) {
			run.land( 5 );
			run.land( 10 );
			run.refuse( 15 );
			assert.deepStrictEqual( [ run.last().start, run.last().filekey ], [ 15, 'K' ],
				'THE BUG: the file started again from its first byte' );
			assert.deepStrictEqual( [ run.job.filekey, run.job.offset, run.job.stashedSize ],
				[ 'K', 15, 0 ], 'and the checkpoint says so before the next chunk leaves' );
			// Twice at most for one chunk, and a chunk that lands starts the
			// count again, so a long file can meet this more than twice.
			run.land( 20 );
			run.refuse( 25 );
			assert.strictEqual( run.last().start, 25 );
			run.land( 30 );
			run.refuse( 35 );
			assert.strictEqual( run.last().start, 35, 'a third time, chunks apart' );
			run.land( 40 );
			return eventually( run.h.idle, 'the last chunk' ).then( function () {
				assert.deepStrictEqual( run.starts(), [ 0, 5, 10, 15, 20, 25, 30, 35 ],
					'every byte sent once' );
				assert.deepStrictEqual( [ run.job.state, run.job.filekey, run.job.offset,
					run.job.stashedSize ], [ 'stashed', 'K', 0, 40 ] );
			} );
		} ).then( function () {
			// What is not taken. A refusal that names no offset, an offset past
			// what was sent, the last byte, which only a finished answer may
			// claim, and a third refusal in a row, each start the file again.
			var cases = [
				[ 'no offset', function ( run ) {
					run.refuse( undefined );
				} ],
				[ 'past what was sent', function ( run ) {
					run.refuse( 25 );
				} ],
				[ 'the last byte', function ( run ) {
					run.land( 15 );
					run.land( 20 );
					run.land( 25 );
					run.land( 30 );
					run.land( 35 );
					run.refuse( 40 );
				} ],
				[ 'a server that keeps disagreeing', function ( run ) {
					run.refuse( 15 );
					run.refuse( 20 );
					run.refuse( 25 );
				} ]
			];
			return cases.reduce( function ( wait, item ) {
				return wait.then( function () {
					return chunkedTransfer( 40, 5 ).then( function ( run ) {
						run.land( 5 );
						run.land( 10 );
						item[ 1 ]( run );
						return eventually( run.h.idle, item[ 0 ] ).then( function () {
							assert.deepStrictEqual( [ run.job.filekey, run.job.offset,
								run.job.state ], [ null, 0, 'new' ],
							item[ 0 ] + ' starts the file again, as before' );
							assert.ok( run.job.retryAt > 0, item[ 0 ] );
						} );
					} );
				} );
			}, Promise.resolve() );
		} );
	} );

ta( 'a file removed while a chunk is being sent again stops at the next chunk',
	function () {
		// Found in review on 2026-10-17. A chunk lost its connection, and
		// mediawiki.api sends it again a second later through a request the
		// caller cannot reach. Removing the row in that second called the abort
		// stashFile had put in place of the queue's own, which reached only the
		// first try, already failed. The retry landed, every chunk left was
		// sent for a row that no longer existed, and the transport stayed
		// taken until the last of them.
		return chunkedTransfer( 40, 5 ).then( function ( run ) {
			run.land( 5 );
			run.land( 10 );
			// The chunk at 10 got no answer, and mediawiki.api is sending it
			// again. The row is removed, as removeJobs does it.
			var retried = run.last();
			run.job.cancelled = true;
			run.h.abort( 'p' );
			assert.ok( retried.aborted, 'the request within reach is asked to stop' );
			return eventually( run.h.idle, 'THE BUG, the transport given back at once' )
				.then( function () {
					retried.answer.resolve( { upload: { result: 'Continue', filekey: 'K',
						offset: 15 } } );
					assert.deepStrictEqual( run.starts(), [ 0, 5, 10 ],
						'and the retry landing sends nothing after it' );
					assert.deepStrictEqual( [ run.job.filekey, run.job.offset ], [ 'K', 10 ],
						'nor writes over the checkpoint, which is still good for Undo' );
					assert.ok( run.state.log.some( function ( line ) {
						return /^stash failed .*"code":"aborted"/.test( line );
					} ), 'and the transfer itself ends, rather than waiting for ever' );
				} );
		} ).then( function () {
			// The chunk sent again was stored the first time, so it comes back
			// refused with the offset the server has reached. Followed after the
			// removal, that offset sent the rest of the file all the same.
			return chunkedTransfer( 40, 5 ).then( function ( run ) {
				run.land( 5 );
				run.land( 10 );
				run.job.cancelled = true;
				run.h.abort( 'p' );
				run.refuse( 15 );
				assert.deepStrictEqual( run.starts(), [ 0, 5, 10 ],
					'a refusal after the removal is not followed either' );
				assert.strictEqual( run.job.offset, 10 );
				return eventually( run.h.idle, 'the transport given back' );
			} );
		} ).then( function () {
			// Through the fallback, api.chunkedUpload, which is used should
			// uploadChunk ever go. Its own abort reaches only the chunk in
			// flight, so it is the queue's handle that has to free the slot.
			var sent = [],
				state = { chunk: 5, file: { size: 40, name: 'f.png', type: 'image/png' },
					api: { chunkedUpload: function () {
						var answer = jqDeferred();
						sent.push( answer );
						return answer.promise( { abort: function () {} } );
					} } },
				h = chunkHarness( state ),
				job = { id: 'f', name: 'f.png', state: 'new', attempts: 0,
					meta: { filename: 'F.png', description: 'x' } };
			h.prestashJob( job );
			return eventually( function () {
				return sent.length === 1;
			}, 'the fallback transfer' ).then( function () {
				job.cancelled = true;
				h.abort( 'f' );
				return eventually( h.idle,
					'THE BUG, the transport given back by the fallback as well' );
			} );
		} ).then( function () {
			// Stopped while the server was putting a big file together, and the
			// answer saying it has finished comes after. The job may belong to
			// another transfer by then, so nothing is written into it.
			var big = 150 * 1024 * 1024;
			return chunkedTransfer( big, 100 * 1024 * 1024 ).then( function ( run ) {
				run.land( 100 * 1024 * 1024 );
				run.last().answer.resolve( { upload: { result: 'Poll', filekey: 'K2' } } );
				run.job.cancelled = true;
				run.h.abort( 'p' );
				run.job.cancelled = false;
				run.state.posts[ 0 ].answer.resolve( { upload: { result: 'Success',
					filekey: 'K3', offset: big } } );
				return eventually( run.h.idle, 'the transport given back' ).then( function () {
					return new Promise( function ( resolve ) {
						setTimeout( resolve, 20 );
					} );
				} ).then( function () {
					assert.deepStrictEqual( [ run.job.filekey, run.job.offset,
						run.job.stashedSize ], [ 'K', 100 * 1024 * 1024, 0 ],
					'the late answer is not written over the checkpoint' );
				} );
			} );
		} ).then( function () {
			// A file big enough to be put together by the server's job queue,
			// removed while it waits for that, and taken back with Undo before
			// the next question. The wait read only the row, which is back.
			var big = 150 * 1024 * 1024;
			return chunkedTransfer( big, 100 * 1024 * 1024 ).then( function ( run ) {
				run.land( 100 * 1024 * 1024 );
				run.last().answer.resolve( { upload: { result: 'Poll', filekey: 'K2' } } );
				assert.strictEqual( run.state.posts.length, 1, 'the server is asked' );
				run.job.cancelled = true;
				run.h.abort( 'p' );
				run.job.cancelled = false;
				run.state.posts[ 0 ].answer.resolve( { upload: { result: 'Poll',
					stage: 'assembling' } } );
				return eventually( function () {
					return run.state.timers.length === 1;
				}, 'the next question' ).then( function () {
					run.state.timers.shift().fn();
					assert.strictEqual( run.state.posts.length, 1,
						'and a transfer that was stopped asks nothing more' );
				} );
			} );
		} );
	} );

ta( 'a chunked transfer shows how much of the file has gone, not where the chunk ends',
	function () {
		// Found in review on 2026-10-17. Every tick of a chunk reported the
		// end of that chunk, so the bar jumped there as it began and sat at
		// 80% for half a minute on a 40 MiB file, and the rate in the log was
		// one spike and then nothing, with no time left to show.
		var bar = [];
		return chunkedTransfer( 40, 20, { rows: { p: { setProgress: function ( percent ) {
			bar.push( percent );
		} } } } ).then( function ( run ) {
			var call = run.last();
			// What mediawiki.api reports, already taken onto the whole file.
			run.state.now = 1000;
			call.answer.notify( 5 / 40 );
			run.state.now = 2000;
			call.answer.notify( 10 / 40 );
			assert.deepStrictEqual( bar, [ 12.5, 25 ],
				'THE BUG: the bar sat at the end of the chunk from the first tick' );
			assert.deepStrictEqual( run.state.rates, [ 5, 5 ], 'a steady rate in the log' );
			// A chunk sent again reports from its own first byte.
			run.state.now = 3000;
			call.answer.notify( 0 );
			assert.strictEqual( run.state.rates[ 2 ], 0,
				'and a step back is no rate at all, not a negative one' );
		} );
	} );

ta( 'a warning about the name a file was sent under does not outlive a rename', function () {
	// Found 2026-10-23. A file's row said its name had been deleted twice on
	// Commons, and while its bytes went up ahead of time it was renamed, as
	// the row suggests. The rename clears the warnings about the old name, and
	// the transfer wrote them back as it landed. On Publish the file stopped
	// on a decision about a name it no longer had, and "Publish anyway" then
	// waived whatever Commons had to say about the new one.
	function lastPieceWarns( rename ) {
		return chunkedTransfer( 10, 5 ).then( function ( run ) {
			run.land( 5 );
			if ( rename ) {
				// Renamed while the last piece goes up, as onChange does it.
				run.job.meta.filename = rename;
				run.job.warnings = null;
			}
			run.last().answer.reject( 'was-deleted', { upload: { result: 'Warning',
				filekey: 'K', warnings: { 'was-deleted': 'P.png', duplicate: [ 'Old.png' ] } } } );
			return eventually( run.h.idle, 'the last piece' ).then( function () {
				return run.job;
			} );
		} );
	}
	return lastPieceWarns( 'Puente de Angostura 2026.png' ).then( function ( job ) {
		assert.deepStrictEqual( [ job.state, job.filekey, job.warnings ],
			[ 'stashed', 'K', { duplicate: [ 'Old.png' ] } ],
		'THE BUG: the old name\'s warning came back. A duplicate is about the bytes, and stays' );
		return lastPieceWarns( null );
	} ).then( function ( job ) {
		assert.deepStrictEqual( job.warnings, { 'was-deleted': 'P.png',
			duplicate: [ 'Old.png' ] }, 'a name nobody changed keeps all of them' );

		// processJob's own transfer, renamed under it the same way.
		function sentAs( warnings, rename ) {
			var landing = fakeDeferred(), published = [],
				sending = { id: 'r', state: lib.STATES.NEW, attempts: 0,
					meta: { filename: 'Old name.jpg' } };
			processHarness( {
				stash: function () {
					return landing.promise( { abort: function () {} } );
				},
				publish: function ( one, over ) {
					published.push( one.meta.filename + ( over ? ', over its warnings' : '' ) );
					return fakeDeferred().resolve( { upload: { result: 'Success' } } ).promise();
				}
			} ).processJob( sending );
			if ( rename ) {
				sending.meta.filename = rename;
				sending.warnings = null;
				sending.ignorewarnings = false;
			}
			// What stashFile resolves with, the name the bytes went under included.
			landing.resolve( { filekey: 'K', warnings: warnings, name: 'Old name.jpg' } );
			return { job: sending, published: published };
		}
		var renamed = sentAs( { 'was-deleted': 'Old_name.jpg' }, 'Puente de Angostura.jpg' );
		assert.deepStrictEqual( [ renamed.published, renamed.job.state, renamed.job.warnings ],
			[ [ 'Puente de Angostura.jpg' ], 'done', null ],
		'THE BUG: it stopped at once, on a decision about the old name' );
		var copied = sentAs( { duplicate: [ 'Old.jpg' ] }, 'Puente de Angostura.jpg' ).job;
		assert.ok( copied.state === lib.STATES.ERROR &&
			/^Needs a decision, duplicate of Old\.jpg/.test( copied.error ),
		'a duplicate still stops it after a rename' );
		var kept = sentAs( { 'was-deleted': 'Old_name.jpg' }, null );
		assert.deepStrictEqual( [ kept.published, kept.job.state ], [ [], lib.STATES.ERROR ],
			'and a name nobody changed is still asked about' );
		// Kept by a queue before the name went with them, so believed.
		assert.deepStrictEqual( lib.stillWarned( { 'was-deleted': 'A.jpg' }, undefined, 'B.jpg' ),
			{ 'was-deleted': 'A.jpg' }, 'nothing tells a stale one apart' );
	} );
} );

t( 'no string or array method newer than ES5 is called unguarded', function () {
	// The syntax is checked elsewhere; a method is not syntax, and a browser
	// without it throws only when the line runs. padStart sat in the log's
	// progress bar until 2026-10-16. jQuery's own .find is not on this list.
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		code = source.split( '\n' ).filter( function ( line ) {
			return !/^\s*(\/\/|\*)/.test( line );
		} ).join( '\n' ),
		late = /\.(padStart|padEnd|startsWith|endsWith|includes|repeat|findIndex|fill|flat|flatMap|trimStart|trimEnd)\(|\b(Array\.from|Object\.assign|Object\.values|Object\.entries|Number\.isInteger|Number\.isNaN)\(/g,
		found = code.match( late ) || [];
	assert.deepStrictEqual( found, [], 'newer than ES5: ' + found.join( ', ' ) );
	assert.ok( /\( '  ' \+ Math\.round\( fraction \* 100 \) \)\.slice\( -3 \)/.test( source ),
		'and the percentage is still three characters wide' );
} );

t( 'the log shows a transfer while it is happening, and in colour', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var bar = source.slice( source.indexOf( 'function progressBar' ),
		source.indexOf( 'function renderLog' ) );
	assert.ok( /Math\.round\( fraction \* 100 \)/.test( bar ) && /eta/.test( bar ),
		'a percentage and how long is left' );
	assert.ok( /humanBytes\( done \) \+ '\/' \+ humanBytes\( total \)/.test( bar ) );
	// The live line is kept OUT of the record: it is rewritten many times a
	// second and only the summary is worth keeping.
	assert.ok( /logLive\[ job\.id \] =/.test( source ) &&
		/delete logLive\[ job\.id \]/.test( source ) );
	assert.ok( !/logLines\.push\( \{ plain: '   ↑/.test( source ) );
	// Colour by meaning, and text that is HTML has to be escaped.
	var kind = source.slice( source.indexOf( 'function logKind' ),
		source.indexOf( 'function progressBar' ) );
	[ 'bad', 'ok', 'warn', 'info' ].forEach( function ( k ) {
		assert.ok( new RegExp( "return '" + k + "'" ).test( kind ),
			'the log needs a ' + k + ' colour' );
	} );
	assert.ok( /escapeHtml\( text \)/.test( source ) &&
		/escapeHtml\( key \)/.test( source ),
		'a file name can contain a bracket, and this is written as HTML now' );
	// And what gets copied is the plain half.
	var copy = source.slice( source.indexOf( "dlg.logCopy.on( 'click'" ),
		source.indexOf( "dlg.logCopy.on( 'click'" ) + 700 );
	assert.ok( /entry\.plain/.test( copy ),
		'a bug report wants text, not spans' );
} );

t( 'the log answers what a slow or failed run actually raises', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function logEvent' ),
		source.indexOf( 'function logHeader' ) );
	assert.ok( /toISOString\(\)\.slice\( 11, 23 \)/.test( fn ),
		'milliseconds: two runs are compared by their gaps' );
	assert.ok( /key \+ '=' \+ value/.test( fn ),
		'key=value, because the reason to open this is to grep it' );
	// The facts that decide a run, written before the first one.
	var head = source.slice( source.indexOf( 'function logHeader' ),
		source.indexOf( 'function clearError' ) );
	[ 'script', 'chunk', 'concurrency', 'prestash', 'quota' ].forEach( function ( k ) {
		assert.ok( new RegExp( k + ':' ).test( head ), 'the header must say ' + k );
	} );
	// And the events themselves.
	[ 'stash start', 'stash done', 'stash failed', 'chunk', 'publish start',
		'published', 'api refused', 'name refused', 'title has a past'
	].forEach( function ( event ) {
		assert.ok( source.indexOf( "'" + event + "'" ) !== -1,
			'the log has to record: ' + event );
	} );
	assert.ok( /rate: /.test( source ) && /MiB\/s/.test( source ),
		'and how fast it went, which is the question a slow batch raises' );
} );

/*
 * Just enough of a browser for the log panel. It parses what it is handed,
 * spans and text and nothing else, so what the panel holds afterwards can be
 * read back line by line, and it counts the HTML it was given, which is the
 * work a real browser has to do with it.
 */
function logPanelDom() {
	var dom = { handed: 0 };
	dom.decode = function ( text ) {
		return text.replace( /&lt;/g, '<' ).replace( /&gt;/g, '>' )
			.replace( /&quot;/g, '"' ).replace( /&amp;/g, '&' );
	};
	function parse( html ) {
		var root = { childNodes: [] },
			open = [ root ],
			token = /<span(?: class="[\w-]+")?>|<\/span>|[^<]+/g,
			at = 0,
			m;
		dom.handed += html.length;
		while ( ( m = token.exec( html ) ) ) {
			assert.strictEqual( m.index, at, 'only spans and text reach the panel' );
			at = token.lastIndex;
			if ( m[ 0 ] === '</span>' ) {
				open.pop();
			} else if ( m[ 0 ].charAt( 0 ) === '<' ) {
				var span = element();
				open[ open.length - 1 ].childNodes.push( span );
				open.push( span );
			} else {
				open[ open.length - 1 ].childNodes.push( { text: dom.decode( m[ 0 ] ) } );
			}
		}
		assert.ok( at === html.length && open.length === 1, 'and every span is closed' );
		return root.childNodes;
	}
	function element() {
		var el = { childNodes: [], scrollTop: 0, scrollHeight: 0 };
		Object.defineProperty( el, 'firstChild', { get: function () {
			return el.childNodes[ 0 ];
		} } );
		Object.defineProperty( el, 'lastChild', { get: function () {
			return el.childNodes[ el.childNodes.length - 1 ];
		} } );
		Object.defineProperty( el, 'innerHTML', { set: function ( html ) {
			el.childNodes = parse( html );
		} } );
		el.insertAdjacentHTML = function ( where, html ) {
			assert.strictEqual( where, 'beforeend' );
			Array.prototype.push.apply( el.childNodes, parse( html ) );
		};
		el.removeChild = function ( child ) {
			var index = el.childNodes.indexOf( child );
			assert.ok( index !== -1, 'only a node that is there can be taken out' );
			el.childNodes.splice( index, 1 );
			return child;
		};
		return el;
	}
	function text( node ) {
		return node.text !== undefined ? node.text : node.childNodes.map( text ).join( '' );
	}
	dom.pre = element();
	// The lines a reader sees. A newline at the very end makes no line.
	dom.lines = function () {
		var all = text( dom.pre ).split( '\n' );
		if ( all[ all.length - 1 ] === '' ) {
			all.pop();
		}
		return all;
	};
	return dom;
}

/**
 * The log as it runs on the page. The real record, panel, settings and screen
 * switch, cut out of the source, over the stand-in browser above, with the
 * panel inside the queue screen and built hidden, as buildWorkspace does.
 */
function logHarness( settings ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	// Shown only if it and everything around it is shown.
	function visible( box ) {
		return !box || ( box.shown && visible( box.parent ) );
	}
	function box( shown, parent ) {
		var b = { shown: shown, parent: parent || null };
		b.toggle = function ( on ) {
			b.shown = !!on;
			return b;
		};
		b.show = function () {
			return b.toggle( true );
		};
		b.hide = function () {
			return b.toggle( false );
		};
		b.is = function ( what ) {
			assert.strictEqual( what, ':visible' );
			return visible( b );
		};
		return b;
	}
	var dom = logPanelDom(),
		queue = box( true ),
		dialog = {
			$queue: queue,
			$setup: box( false ),
			$log: box( false, queue ),
			$logText: { 0: dom.pre, html: function ( html ) {
				dom.pre.innerHTML = html;
			} },
			setupButton: { setLabel: function () {}, setIcon: function () {},
				$element: { find: function () {
					return { attr: function () {} };
				} } }
		};
	var env = new Function( 'dialog', 'settings', [
		'var dlg = dialog, jobs = [], rows = {}, keepBytesWanted = null,',
		'    storageFull = false, document = { documentElement: {} };',
		'function $() { return { toggleClass: function () { return this; } }; }',
		'function updateSummary() {}',
		'function refreshCategoriesUsed() {}',
		'function tidySoon() {}',
		'function deleteBytes() {}',
		'function saveJob() {}',
		'function keepBytes() {}',
		cut( '\tvar logLines = [],', '\t/**\n\t * What the run was, before what it did.' ),
		cut( '\tfunction applySettings() {',
			'\t/* -------------------------------------------------------------- presets */' ),
		cut( '\t\tdlg.showScreen = function ( which ) {', "\t\tdlg.setupButton.on( 'click'" ),
		'return { logEvent: logEvent, logProgress: logProgress,',
		'    logProgressEnd: logProgressEnd, clearLog: clearLog,',
		'    applySettings: applySettings, showScreen: dlg.showScreen,',
		'    record: function () { return logLines; },',
		'    live: function () { return logLive; } };'
	].join( '\n' ) )( dialog, settings );
	env.dialog = dialog;
	env.dom = dom;
	env.visible = visible;
	// What the panel ought to show, read from the record and the transfers.
	env.wanted = function () {
		var live = env.live();
		return env.record().map( function ( entry ) {
			return dom.decode( entry.html.replace( /<[^>]*>/g, '' ) );
		} ).concat( Object.keys( live ).map( function ( id ) {
			return live[ id ];
		} ) );
	};
	return env;
}

t( 'the log is on screen as soon as it is switched on, not after a reload', function () {
	// Found 2026-10-23. Only applying the settings showed the panel or hid it,
	// and the box is on the Settings screen, so ticking it always found
	// Settings up and hid the panel. Going back to the files did not ask
	// again, and nor did anything written afterwards. And somebody who had it
	// ticked already never saw it if nothing had been written by the time the
	// settings arrived, which is every page opened on an empty queue.
	var settings = lib.parseSettings( '{}' ),
		env = logHarness( settings );
	env.logEvent( 'state uploading', {}, 'A.jpg' );   // written while it was off
	env.showScreen( 'settings' );
	settings.showLog = true;                          // the box, ticked
	env.applySettings();
	env.showScreen( 'queue' );
	assert.ok( env.visible( env.dialog.$log ),
		'THE BUG: back on the files, the log just switched on was hidden' );

	var ticked = lib.parseSettings( '{"showLog":true}' ),
		boot = logHarness( ticked );
	boot.applySettings();
	assert.ok( !boot.visible( boot.dialog.$log ),
		'an empty record is not a panel, so it waits for a line' );
	boot.logEvent( 'session' );
	assert.ok( boot.visible( boot.dialog.$log ),
		'THE BUG: ticked from the start, the first line written did not show it' );

	// Unticking still takes it away, and what is written after that does not
	// bring it back.
	ticked.showLog = false;
	boot.applySettings();
	boot.logEvent( 'state stashed', {}, 'A.jpg' );
	assert.ok( !boot.visible( boot.dialog.$log ), 'unticked, it stays hidden' );
} );

t( 'a new line in the log costs one line, not the whole record again', function () {
	// Found 2026-10-23. Every line written, and every progress tick of every
	// transfer, handed the whole record to the browser to parse again. Full,
	// the record is four thousand lines and over a megabyte, so a long batch
	// with the log on spent its time re-reading text nobody was reading, and
	// typing a description during the upload lagged.
	var settings = lib.parseSettings( '{"showLog":true}' ),
		env = logHarness( settings ),
		job = { id: 'a', meta: { filename: 'A.jpg' } },
		i, before, record;
	function size() {
		return env.record().reduce( function ( sum, entry ) {
			return sum + entry.html.length;
		}, 0 );
	}
	env.applySettings();
	for ( i = 0; i < 50; i++ ) {
		env.logEvent( 'chunk', { from: i }, 'A.jpg' );
	}
	before = env.dom.handed;
	env.logEvent( 'chunk', { from: 50 }, 'A.jpg' );
	record = size();
	assert.ok( ( env.dom.handed - before ) * 10 < record,
		'THE BUG: one line handed the browser ' + ( env.dom.handed - before ) +
		' characters, the whole record of ' + record );
	before = env.dom.handed;
	env.logProgress( job, 0.5, 5, 10, 1 );
	assert.ok( ( env.dom.handed - before ) * 10 < record,
		'THE BUG: a progress tick handed the browser ' + ( env.dom.handed - before ) +
		' characters, the record again with the transfer under it' );
	assert.deepStrictEqual( env.dom.lines(), env.wanted(),
		'the transfer shows under the record, and the record is untouched' );
	env.logProgressEnd( job );
	assert.deepStrictEqual( env.dom.lines(), env.wanted(),
		'and the transfer line goes when the transfer ends' );

	// Past the cap, the oldest lines leave the panel as they leave the record.
	for ( i = 51; i < 4010; i++ ) {
		env.logEvent( 'chunk', { from: i }, 'A.jpg' );
	}
	assert.deepStrictEqual( env.dom.lines(), env.wanted(),
		'the cap takes the oldest lines off the panel too' );
	// Clear empties the panel, not only the record.
	env.clearLog();
	assert.deepStrictEqual( env.dom.lines(), env.wanted(),
		'cleared, the panel holds the one line saying so' );
	// Switched off, the record goes on and the panel does not. Switched on
	// again, the panel is drawn from the record, so nothing written meanwhile
	// is missing from it.
	settings.showLog = false;
	env.applySettings();
	env.logEvent( 'state stashed', {}, 'A.jpg' );
	env.logEvent( 'state publishing', {}, 'A.jpg' );
	settings.showLog = true;
	env.applySettings();
	assert.deepStrictEqual( env.dom.lines(), env.wanted(),
		'switched back on, it holds what was written while it was off' );
} );

t( 'a truncated stash is thrown away and sent again, not published', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /code === 'stashtruncated'/.test( source ) &&
		/stashGone[\s\S]{0,700}stashtruncated/.test( source ),
		'our own refusal has to drop the filekey and count as retryable' );
	var verify = source.slice( source.indexOf( 'function verifyStash' ),
		source.indexOf( 'function processJob' ) );
	assert.ok( /siiprop: 'size'/.test( verify ),
		'the server is asked how many bytes it actually holds' );
	assert.ok( /info\.size !== expected/.test( verify ) );
} );

t( 'a filekey alone does not mean the whole file arrived', function () {
	// resumableChunkedStash writes the filekey after the FIRST chunk and only
	// clears the offset when the last one lands. Treating a half-sent file as
	// stashed published a TRUNCATED file to Commons.
	assert.strictEqual( lib.fullyStashed( { filekey: 'abc', offset: 5242880 } ), false,
		'a transfer stopped half way must not be published' );
	assert.strictEqual( lib.fullyStashed( { filekey: 'abc', offset: 0 } ), true );
	assert.strictEqual( lib.fullyStashed( { filekey: 'abc' } ), true,
		'a small file never sets an offset' );
	assert.strictEqual( lib.fullyStashed( { filekey: null, offset: 0 } ), false );
} );

/* -------------------------------------------------------- Location template */

t( 'writes the coordinates as two parameters', function () {
	var text = lib.buildWikitext( { meta: { description: 'x', categories: [],
		location: '8.1 -63.5' } } );
	assert.ok( text.indexOf( '{{Location|8.1|-63.5}}' ) !== -1,
		'decimal degrees need two parameters; one is only valid in DMS symbols' );
} );

t( 'drops a location it cannot parse instead of publishing a broken template', function () {
	[ 'somewhere', '8.1', '', '8.1 -63.5 12' ].forEach( function ( bad ) {
		var text = lib.buildWikitext( { meta: { description: 'x', categories: [],
			location: bad } } );
		assert.strictEqual( text.indexOf( 'Location' ), -1, JSON.stringify( bad ) );
	} );
} );

t( 'accepts a comma between the coordinates', function () {
	var text = lib.buildWikitext( { meta: { description: 'x', categories: [],
		location: '46.8117, -71.2047' } } );
	assert.ok( text.indexOf( '{{Location|46.8117|-71.2047}}' ) !== -1 );
} );

/* ------------------------------------------------- the licence sentinel */

t( 'the custom marker is never a usable default', function () {
	// Found in the browser: every newly added file had inherited
	// license:"__custom__" with an empty box, which makes licenseWikitext()
	// return '' and eligible() refuse the file. Silently unuploadable.
	assert.deepStrictEqual(
		lib.usableLicense( { license: lib.CUSTOM_LICENSE, licenseCustom: '' } ),
		{ license: 'self|cc-by-sa-4.0', licenseCustom: '' } );
	assert.deepStrictEqual(
		lib.usableLicense( { license: lib.CUSTOM_LICENSE, licenseCustom: '  ' } ),
		{ license: 'self|cc-by-sa-4.0', licenseCustom: '' } );
} );

t( 'a real custom licence is left alone', function () {
	assert.deepStrictEqual(
		lib.usableLicense( { license: lib.CUSTOM_LICENSE, licenseCustom: 'GJSTU-2.0' } ),
		{ license: lib.CUSTOM_LICENSE, licenseCustom: 'GJSTU-2.0' } );
	assert.deepStrictEqual( lib.usableLicense( { license: 'PD-USGov' } ),
		{ license: 'PD-USGov', licenseCustom: '' } );
	assert.deepStrictEqual( lib.usableLicense( {} ),
		{ license: 'self|cc-by-sa-4.0', licenseCustom: '' } );
} );

t( 'a settings page carrying the empty sentinel is repaired on the way in', function () {
	var out = lib.parseSettings( JSON.stringify( {
		batch: { license: lib.CUSTOM_LICENSE, licenseCustom: '' } } ) );
	assert.strictEqual( out.batch.license, 'self|cc-by-sa-4.0' );
	var kept = lib.parseSettings( JSON.stringify( {
		batch: { license: lib.CUSTOM_LICENSE, licenseCustom: 'GJSTU-2.0' } } ) );
	assert.strictEqual( kept.batch.license, lib.CUSTOM_LICENSE );
} );

/* --------------------------------------------------------------- settings */

t( 'a hand-broken settings page falls back to the defaults', function () {
	[ 'not json', '[]', 'null', '"text"' ].forEach( function ( bad ) {
		var out = lib.parseSettings( bad );
		assert.strictEqual( out.theme, 'auto', bad );
		assert.strictEqual( out.showLog, false );
		assert.deepStrictEqual( out.licenses, [] );
	} );
} );

t( 'publishing in the order they are listed is on unless it is turned off', function () {
	assert.strictEqual( lib.parseSettings( '{}' ).publishInOrder, true,
		'the order a file lands in cannot be put back, so it is the default' );
	assert.strictEqual(
		lib.parseSettings( '{"publishInOrder":false}' ).publishInOrder, false,
		'and three at once is a choice that can be made' );
	assert.strictEqual(
		lib.parseSettings( '{"publishInOrder":"no"}' ).publishInOrder, true,
		'a string is not a boolean' );
	// It is read through a function of its own, the same shape as the other
	// two transport settings, so a settings page that never loaded still
	// behaves as the default rather than as false.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var order = source.slice( source.indexOf( 'function orderWanted()' ),
		source.indexOf( 'function goingUp(' ) );
	assert.ok( /return !settings \|\| settings\.publishInOrder !== false;/
		.test( order ), 'no settings page yet means the default, not off' );
} );

t( 'the order setting is on the settings panel and is saved', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// A setting nothing writes is a setting that silently does not exist, which
	// is how `lang` shipped once already.
	assert.ok( /settings\.publishInOrder = inOrderBox\.isSelected\(\);/.test( source ),
		'the box writes the setting' );
	assert.ok( /inOrderBox\.setSelected\( settings\.publishInOrder !== false \);/
		.test( source ), 'and the panel shows what is stored' );
	var wired = source.slice( source.indexOf( '[ themeInput, showLog,' ) );
	assert.ok( /inOrderBox/.test( wired.slice( 0, 300 ) ),
		'and changing it schedules the save, like every other box' );
	assert.ok( /publishInOrder: orderWanted\(\)/.test( source ),
		'and a bug report says which way it was set' );
} );

t( 'only values of the right shape are taken from the page', function () {
	var out = lib.parseSettings( JSON.stringify( {
		theme: 'purple', showLog: 'yes', showNearby: false,
		licenses: [ { data: 'GJSTU-2.0', label: 'Japan QZSS' }, { label: 'no data' }, 5 ],
		templates: { Broken: { label: 'x' }, Good: { label: 'Good', map: { description: 'd' } } }
	} ) );
	assert.strictEqual( out.theme, 'auto', 'an unknown theme is ignored' );
	assert.strictEqual( out.showLog, false, 'a string is not a boolean' );
	assert.strictEqual( out.showNearby, false, 'a real boolean is kept' );
	assert.deepStrictEqual( out.licenses, [ { data: 'GJSTU-2.0', label: 'Japan QZSS' } ] );
	assert.deepStrictEqual( Object.keys( out.templates ), [ 'Good' ],
		'a template with no description mapping would break buildWikitext' );
} );

t( 'the display switches this feedback added are read and defaulted',
	function () {
		// Both added on 2026-09-19 from RoyZuo's report. A key with a default
		// but no entry in the parse list is dropped from a stored page, so
		// both halves are asserted, and a hand-broken value must not win.
		var fresh = lib.parseSettings( '{}' );
		assert.strictEqual( fresh.showAllFields, false,
			'a row still folds the batch-wide fields away by default' );
		assert.strictEqual( fresh.reuseCategories, true,
			'and the categories of the batch are offered back by default' );
		assert.strictEqual( fresh.sortLanguages, false,
			'and the languages are published in the order they were typed' );
		var stored = lib.parseSettings( JSON.stringify( {
			showAllFields: true, reuseCategories: false, sortLanguages: true } ) );
		assert.strictEqual( stored.showAllFields, true );
		assert.strictEqual( stored.reuseCategories, false );
		assert.strictEqual( stored.sortLanguages, true );
		var rubbish = lib.parseSettings( JSON.stringify( {
			showAllFields: 'yes', reuseCategories: 0, sortLanguages: 'please' } ) );
		assert.strictEqual( rubbish.showAllFields, false );
		assert.strictEqual( rubbish.reuseCategories, true );
		assert.strictEqual( rubbish.sortLanguages, false );
	} );

t( 'both new display switches reach the Settings panel and come back',
	function () {
		// A checkbox that is built, laid out and never read is a setting that
		// silently does nothing, which is how settings.lang was broken for
		// weeks. Fill, read and bind, for each of the two.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var fill = source.slice( source.indexOf( 'function fillSettingsForm' ),
			source.indexOf( 'function readSettingsForm' ) );
		var read = source.slice( source.indexOf( 'function readSettingsForm' ),
			source.indexOf( 'function scheduleSave' ) );
		var bind = source.slice( source.indexOf( '[ themeInput, showLog' ),
			source.indexOf( '[ themeInput, showLog' ) + 400 );
		[ [ 'showAllFields', 'settings.showAllFields' ],
			[ 'reuseCats', 'settings.reuseCategories' ],
			[ 'sortLangs', 'settings.sortLanguages' ]
		].forEach( function ( pair ) {
			assert.ok( new RegExp( pair[ 0 ] + '\\.setSelected\\(' ).test( fill ),
				pair[ 0 ] + ' is filled from the stored settings' );
			assert.ok( new RegExp( pair[ 1 ].replace( '.', '\\.' ) +
				' = ' + pair[ 0 ] + '\\.isSelected\\(\\)' ).test( read ),
			pair[ 0 ] + ' is read back out of the form' );
			assert.ok( bind.indexOf( pair[ 0 ] ) !== -1,
				pair[ 0 ] + ' is bound to change, or nothing would save it' );
			assert.ok( source.indexOf( 'new OO.ui.FieldLayout( ' + pair[ 0 ] ) !== -1,
				pair[ 0 ] + ' is actually on the screen' );
		} );
		// The fill happens inside the guard that exists because setting a
		// widget fires change and every handler writes the whole form back.
		assert.ok( fill.indexOf( 'filling = true' ) < fill.indexOf( 'showAllFields.setSelected' ),
			'filled inside the guard, not before it' );
	} );

t( 'the extra fields are a preference, shared by every row and remembered',
	function () {
		// RoyZuo kept reaching the middle of a batch before remembering that
		// "Other information", where {{Personality rights}} goes, was behind a
		// toggle he had to press again on every row.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var vis = source.slice( source.indexOf( 'Row.prototype.applyVisibility' ),
			source.indexOf( 'Row.prototype.refreshPresetTag' ) );
		assert.ok( /this\.\$moreBox\.toggle\( !!settings\.showAllFields \)/.test( vis ),
			'every open row reads the one answer' );
		// Anchored on the widget, not on its label. The label named a screen
		// that had been merged into the presets, which is the reported failure
		// this test grew out of, so it was never a safe thing to anchor on.
		var toggleAt = source.indexOf( 'var moreToggle = new OO.ui.ButtonWidget' ),
			toggle = source.slice( toggleAt,
				source.indexOf( 'this.moreToggle = moreToggle', toggleAt ) );
		assert.ok( toggle.length > 400, 'the slice must still hold the handler' );
		assert.ok( /settings\.showAllFields = !settings\.showAllFields/.test( toggle ),
			'the row toggle sets the preference rather than one div' );
		assert.ok( /scheduleSettingsSave\(\)/.test( toggle ) &&
			/saveSettingsSoon\(\)/.test( toggle ),
			'and it is written down a moment later, through the panel\'s own ' +
			'timer when there is one, so a toggle and a settings edit in the ' +
			'same two seconds are one write and not two racing' );
		assert.ok( /syncFieldsBox\(\)/.test( toggle ),
			'the checkbox in Settings is filled once, so it has to be told' );
		// Comments stripped: the reason the whole panel is NOT refilled is
		// written in this handler and would satisfy a plain grep for it.
		var toggleCode = toggle.split( '\n' ).map( function ( line ) {
			return line.replace( /\/\/.*$/, '' );
		} ).join( '\n' );
		assert.ok( !/fillSettingsForm\(\)/.test( toggleCode ),
			'but ONE box, not the whole panel, which redraws the licence ' +
			'list and throws away a licence being edited' );
		// And that narrow refresh has to be under the same guard as the rest
		// of the filling, or setting the box writes the whole form back.
		var sync = source.slice( source.indexOf( 'dlg.syncFieldsBox = function' ),
			source.indexOf( 'dlg.syncFieldsBox = function' ) + 320 );
		assert.ok( /filling = true;[\s\S]{0,160}showAllFields\.setSelected/.test( sync ) &&
			/finally \{[\s\S]{0,60}filling = false/.test( sync ),
			'guarded, and released even if setting the box throws' );
		// rebuildForm must not restore a remembered state over the preference.
		var rebuild = source.slice( source.indexOf( 'Row.prototype.rebuildForm' ),
			source.indexOf( 'Row.prototype.rebuildForm' ) + 900 );
		assert.ok( !/openSections\.more/.test( rebuild ),
			'one authority for the extra fields, not two' );
	} );

t( 'a licence with no label is labelled by its own name', function () {
	var out = lib.parseSettings( '{"licenses":[{"data":"PD-Japan"}]}' );
	assert.deepStrictEqual( out.licenses, [ { data: 'PD-Japan', label: 'PD-Japan' } ] );
} );

/* ------------------------------------------------------------ raw wikitext */

t( 'a hand-written page replaces everything the fields would build', function () {
	var job = { meta: { description: 'ignored', categories: [ 'Ignored' ],
		raw: '{{Artwork|artist=Armando Reverón|title=Autorretrato}}' } };
	assert.strictEqual( lib.buildWikitext( job ), job.meta.raw );
	assert.ok( lib.buildWikitextFromFields( job ).indexOf( '{{Information' ) !== -1,
		'the fields still build their own version underneath' );
} );

t( 'an empty raw box does not blank the page', function () {
	var job = { meta: { description: 'kept', categories: [], raw: '   ' } };
	assert.ok( lib.buildWikitext( job ).indexOf( '{{Information' ) !== -1 );
} );

/* ----------------------------------------------------------- preset colour */

t( 'a preset keeps its colour across sessions', function () {
	assert.strictEqual( lib.presetColour( 'QZSS' ), lib.presetColour( 'QZSS' ) );
	assert.ok( /^#[0-9a-f]{6}$/.test( lib.presetColour( 'anything' ) ) );
	assert.strictEqual( lib.presetColour( '' ), lib.presetColour( '' ) );
} );

/* --------------------------------------------------------------- licences */

t( 'any Commons licence template can be used, not only the listed ones', function () {
	// Reported by a user uploading from Japan's QZSS site, which needs
	// {{GJSTU-2.0}}, no fixed list would have guessed it.
	var meta = { license: lib.CUSTOM_LICENSE, licenseCustom: 'GJSTU-2.0' };
	assert.strictEqual( lib.licenseWikitext( meta ), '{{GJSTU-2.0}}' );
	meta.licenseCustom = '{{GJSTU-2.0}}';
	assert.strictEqual( lib.licenseWikitext( meta ), '{{GJSTU-2.0}}',
		'braces are not doubled when they are already there' );
	meta.licenseCustom = '{{GJSTU-2.0}}{{Attribution|QZSS}}';
	assert.strictEqual( lib.licenseWikitext( meta ), '{{GJSTU-2.0}}{{Attribution|QZSS}}',
		'several templates in a row are left alone' );
} );

t( 'the custom sentinel never reaches the page', function () {
	assert.strictEqual(
		lib.licenseWikitext( { license: lib.CUSTOM_LICENSE, licenseCustom: '  ' } ), '',
		'an empty box is not a licence' );
	assert.strictEqual( lib.licenseWikitext( {} ), '{{self|cc-by-sa-4.0}}' );
	assert.strictEqual( lib.licenseWikitext( { license: 'PD-USGov' } ), '{{PD-USGov}}' );
} );

t( 'a licence whose braces do not match is not published as text', function () {
	// Found 2026-10-17. A closing brace short went out verbatim, the existence
	// check found no template in it to ask about, and the file was published
	// with its licence as plain text, which is no licence. Single braces
	// became a template parameter, which shows as text too.
	var b = '{' + '{',
		e = '}' + '}';
	function licence( typed ) {
		return lib.licenseWikitext( { license: lib.CUSTOM_LICENSE, licenseCustom: typed } );
	}
	// One name is given its braces, however many it was typed with, the way
	// the licence editor in Settings already reads one.
	[ b + 'GJSTU-2.0}', '{GJSTU-2.0}', b + '{GJSTU-2.0}' + e, 'GJSTU-2.0}',
		b + 'GJSTU-2.0' + e + '}' ].forEach( function ( typed ) {
		assert.strictEqual( licence( typed ), b + 'GJSTU-2.0' + e,
			'THE BUG: ' + JSON.stringify( typed ) + ' is one licence' );
	} );
	// More than one name keeps what was typed, and is refused when a brace in
	// it belongs to no template, rather than guessed at.
	[ b + 'GJSTU-2.0' + e + b + 'Attribution|x}', '{GJSTU-2.0|x}',
		b + 'A' + e + b + 'B' + e + '}' ].forEach( function ( typed ) {
		assert.strictEqual( licence( typed ), '',
			JSON.stringify( typed ) + ' is not a licence the page can use' );
		var report = lib.validateBatch( [ job( { id: 'a', meta: {
			license: lib.CUSTOM_LICENSE, licenseCustom: typed } } ) ], { a: 1 } );
		assert.strictEqual( report.noLicense.length, 1, 'so the file is held' );
		assert.ok( /braces in this licence do not match/.test(
			lib.customLicence( typed ).problem ), 'and the box says why' );
	} );
	// These must not change. Several templates, parameters, nesting, and the
	// comments and line breaks of a licence read back from a page on Commons.
	[ b + 'GJSTU-2.0' + e + b + 'Attribution|QZSS' + e,
		b + 'self|cc-by-sa-4.0|GFDL' + e, b + 'Attribution|' + b + 'w|X' + e + e,
		b + 'PD-old' + e + '\n<!' + '-- checked, see the {note} -->\n' + b + 'PD-US' + e,
		b + 'PD-old' + e + '<nowiki>}<' + '/nowiki>'
	].forEach( function ( typed ) {
		assert.strictEqual( licence( typed ), typed, JSON.stringify( typed ) );
		assert.strictEqual( lib.customLicence( typed ).problem, null );
	} );
	assert.strictEqual( licence( 'GJSTU-2.0' ), b + 'GJSTU-2.0' + e,
		'a bare name is still given its braces' );
	assert.strictEqual( licence( '  ' ), '', 'an empty box is still not a licence' );
	// The names the existence check asks about are the templates the page
	// will call, and a bare name with a parameter is one of them, not a title
	// with a pipe in it.
	assert.deepStrictEqual( lib.customLicence( b + 'GJSTU-2.0' + e +
		b + 'Attribution|QZSS' + e ).names, [ 'GJSTU-2.0', 'Attribution' ] );
	assert.deepStrictEqual( lib.customLicence( 'self|cc-by-sa-4.0' ).names, [ 'self' ] );
	assert.deepStrictEqual( lib.customLicence( b + 'GJSTU-2.0}' ).names, [ 'GJSTU-2.0' ] );
	// A row nobody has opened has only its note to say it with.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var status = source.slice( source.indexOf( 'Row.prototype.refreshStatus' ),
		source.indexOf( 'Row.prototype.refreshTitle' ) );
	assert.ok( /customLicence\( job\.meta\.licenseCustom \)\.problem \) \|\|\s*'Needs a licence template'/
		.test( status ), 'the note on the row is the reason, not "needs a licence"' );
	var box = source.slice( source.indexOf( 'function checkCustomLicense()' ),
		source.indexOf( 'this.checkCustomLicense = checkCustomLicense;' ) );
	assert.ok( /var parsed = customLicence\( typed \);\s*if \( parsed\.problem \) \{[\s\S]{0,120}setNotices\( \[ parsed\.problem \] \)/
		.test( box ), 'and so does the box, when the row is open' );
	// A preset would carry it to a whole batch, so its editor refuses to save it.
	var editor = source.slice( source.indexOf( 'function openPresetEditor(' ),
		source.indexOf( 'presets.push( made );' ) );
	assert.ok( /licenceProblem = typed\.license === CUSTOM_LICENSE &&\s*customLicence\( typed\.licenseCustom \)\.problem/
		.test( editor ) && /if \( licenceProblem \) \{\s*mw\.notify\( licenceProblem, \{ type: 'warn' \} \);\s*return;\s*\}\s*if \( at === -1 \) \{\s*$/
		.test( editor ), 'and a preset is not saved with it' );
} );

t( 'a file with no licence is refused rather than published', function () {
	var report = lib.validateBatch( [ job( { id: 'a', meta: {
		license: lib.CUSTOM_LICENSE, licenseCustom: '' } } ) ], { a: 1 } );
	assert.strictEqual( report.noLicense.length, 1 );
	assert.ok( /has no licence/.test( lib.describeReport( report ) ) );
} );

/* ----------------------------------------------------------- descriptions */

t( 'a description can be written in several languages', function () {
	// One per line since 2026-09-19, asked for by RoyZuo: a page is read by
	// people as well as by this parser. The rendered file page is the same.
	assert.strictEqual( lib.descriptionWikitext( { descriptions: [
		{ lang: 'en', text: 'QZSS satellite' },
		{ lang: 'ja', text: 'みちびき' }
	] } ), '{{en|1=QZSS satellite}}\n{{ja|1=みちびき}}' );
} );

t( 'a language left empty is not published', function () {
	assert.strictEqual( lib.descriptionWikitext( { descriptions: [
		{ lang: 'en', text: 'Only this' },
		{ lang: 'ja', text: '   ' }
	] } ), '{{en|1=Only this}}' );
} );

t( 'files described before the list existed still work', function () {
	assert.deepStrictEqual( lib.descriptionList( { description: 'Un río', lang: 'es' } ),
		[ { lang: 'es', text: 'Un río' } ] );
	assert.strictEqual( lib.descriptionWikitext( { description: 'Un río', lang: 'es' } ),
		'{{es|1=Un río}}' );
	assert.deepStrictEqual( lib.descriptionList( {} ), [ { lang: 'en', text: '' } ] );
} );

t( 'a single entry that is already wikitext is not wrapped again', function () {
	assert.strictEqual( lib.descriptionWikitext( { descriptions: [
		{ lang: 'en', text: '{{en|1=x}}{{fr|1=y}}' } ] } ), '{{en|1=x}}{{fr|1=y}}' );
} );

t( 'each language is escaped on its own', function () {
	assert.strictEqual( lib.descriptionWikitext( { descriptions: [
		{ lang: 'en', text: 'a | b' }, { lang: 'es', text: 'c | d' } ] } ),
	'{{en|1=a &#124; b}}\n{{es|1=c &#124; d}}' );
} );

t( 'a file counts as described when any language has text', function () {
	assert.strictEqual( lib.hasDescription( { descriptions: [
		{ lang: 'en', text: '' }, { lang: 'ja', text: 'みちびき' } ] } ), true );
	assert.strictEqual( lib.hasDescription( { descriptions: [
		{ lang: 'en', text: '  ' } ] } ), false );
	assert.strictEqual( lib.hasDescription( { description: 'old style' } ), true );
} );


t( 'a description in several languages is used as it stands', function () {
	// Wrapping it again would nest the templates.
	var multi = '{{en|1=QZSS satellite}}{{ja|1=みちびき}}';
	assert.strictEqual(
		lib.descriptionWikitext( { description: multi, lang: 'en' } ), multi );
} );

t( 'plain text is wrapped in the language asked for', function () {
	assert.strictEqual(
		lib.descriptionWikitext( { description: 'Un río', lang: 'es' } ),
		'{{es|1=Un río}}' );
	assert.strictEqual(
		lib.descriptionWikitext( { description: 'a | b' } ),
		'{{en|1=a &#124; b}}', 'still escaped, and English by default' );
} );

t( 'a description that only starts and ends with a template is still wrapped and escaped', function () {
	// Found 2026-10-16. Anything that began and ended with braces was taken
	// for a template and passed through, so a link, a few words, a year and
	// another link, separated by pipes and typed in the Spanish box, went
	// out with no language and the pipes unescaped. The description template
	// kept only the first link and the words before the first pipe. Built
	// rather than written, because snippets are copied out of this file and
	// the script's own page on Commons is parsed as wikitext.
	var open = '{' + '{',
		typed = open + 'w|Caracas}} de noche | 1998 | ' + open + 'w|Venezuela}}';
	function one( lang, text ) {
		return lib.descriptionWikitext( { descriptions: [ { lang: lang, text: text } ] } );
	}
	assert.strictEqual( one( 'es', typed ), open + 'es|1=' + open +
		'w|Caracas}} de noche &#124; 1998 &#124; ' + open + 'w|Venezuela}}}}',
		'wrapped in the language of the box, with the pipes escaped' );

	// On the page, read the way MediaWiki splits parameters, nothing is left
	// over as an unnamed parameter of the description template.
	var page = lib.buildWikitext( { meta: { template: 'Information',
			descriptions: [ { lang: 'es', text: typed } ], categories: [] } } ),
		block = lib.topLevelTemplates( page ).filter( function ( t ) {
			return t.name === 'Information';
		} )[ 0 ];
	assert.deepStrictEqual( lib.templateParams( block.parts ).filter( function ( p ) {
		return p.positional;
	} ), [], 'no stray parameter' );
	assert.deepStrictEqual( lib.fieldsFromWikitext( page, {} ).meta.descriptions,
		[ { lang: 'es', text: typed } ], 'and it reads back as the Spanish text typed' );

	// One template on its own is still passed through, which is the documented
	// rule, and so is a list of language templates.
	var link = open + 'w|Iglesia de San Francisco (Caracas)|Iglesia de San Francisco}}',
		list = open + 'en|1=x}}\n' + open + 'fr|1=y}}',
		mixed = open + 'en|1=A bridge}} ' + open + 'w|Orinoco}}';
	assert.strictEqual( one( 'es', link ), link, 'one template is left alone' );
	assert.strictEqual( one( 'en', list ), list, 'a list of languages is left alone' );
	// Templates with a language among them already say it, and wrapping them
	// would put one language template inside another.
	assert.strictEqual( one( 'es', mixed ), mixed, 'a language template is never nested' );
	// Text before, between or after the templates makes it text with links in
	// it, which takes the language of the box and has its pipes escaped.
	assert.strictEqual( one( 'es', 'Caracas | ' + open + 'w|Venezuela}}' ),
		open + 'es|1=Caracas &#124; ' + open + 'w|Venezuela}}}}' );
	assert.strictEqual( one( 'es', open + 'w|Caracas}} de noche | 1998' ),
		open + 'es|1=' + open + 'w|Caracas}} de noche &#124; 1998}}' );
	// A language template among them is never wrapped, whatever sits between
	// the templates, but a pipe outside every template is still escaped.
	assert.strictEqual( one( 'es', open + 'en|1=A bridge}} | ' + open + 'w|Orinoco}}' ),
		open + 'en|1=A bridge}} &#124; ' + open + 'w|Orinoco}}' );
	[ open + 'en|1=A bridge}}<' + 'br>' + open + 'fr|1=Un pont}}',
		open + 'en|1=x}}' + '<!' + '-- c --' + '>' + open + 'fr|1=y}}',
		open + 'en|1=x}} / ' + open + 'fr|1=y}}' ].forEach( function ( run ) {
		assert.strictEqual( one( 'es', run ), run, 'not nested: ' + run );
	} );
	// Words around a template make it text, which takes the box's language,
	// even when the template's name looks like a language code. Found in
	// review on 2026-10-17 with a Wikidata link template in a Spanish box.
	assert.strictEqual( one( 'es', 'Iglesia de San Francisco, ' + open + 'wd|Q2868}}, Venezuela' ),
		open + 'es|1=Iglesia de San Francisco, ' + open + 'wd|Q2868}}, Venezuela}}' );
	assert.strictEqual( one( 'en', 'Sign reads ' + open + 'sic|Recieve}} | second part' ),
		open + 'en|1=Sign reads ' + open + 'sic|Recieve}} &#124; second part}}' );
	// Which is also what a preset that sets only the language leads to, on a
	// description read from a page as it was written.
	var relabelled = { descriptions: [ { lang: '',
		text: open + 'en|1=A bridge}}<' + 'br>' + open + 'fr|1=Un pont}}' } ] };
	lib.applyPreset( relabelled, { meta: { lang: 'es' } } );
	assert.strictEqual( lib.descriptionWikitext( relabelled ),
		open + 'en|1=A bridge}}<' + 'br>' + open + 'fr|1=Un pont}}' );
	// Two links and nothing else carry no language at all, so the one typed
	// in the box is kept.
	assert.strictEqual( one( 'es', open + 'w|Caracas}} ' + open + 'w|Venezuela}}' ),
		open + 'es|1=' + open + 'w|Caracas}} ' + open + 'w|Venezuela}}}}' );
} );

/* ------------------------------------------------------------ coordinates */

t( 'a coordinate outside the possible range never reaches Commons', function () {
	[ '91 0', '-91 0', '0 181', '0 -181', '200 200' ].forEach( function ( bad ) {
		var text = lib.buildWikitext( { meta: { description: 'x', categories: [],
			location: bad } } );
		assert.strictEqual( text.indexOf( 'Location' ), -1, bad );
		assert.strictEqual( lib.jobCoords( { meta: { location: bad } } ), null, bad );
	} );
} );

t( 'the extremes themselves are legal', function () {
	assert.deepStrictEqual( lib.jobCoords( { meta: { location: '90 180' } } ),
		{ lat: 90, lon: 180 } );
	assert.deepStrictEqual( lib.jobCoords( { meta: { location: '-90 -180' } } ),
		{ lat: -90, lon: -180 } );
} );

/* ------------------------------------------------------- description language */

t( 'a language code that is not a language is caught', function () {
	var known = { en: true, es: true, fr: true, 'pt-br': true };
	assert.strictEqual( lib.languageProblem( 'en', known ), null );
	assert.strictEqual( lib.languageProblem( 'PT-BR', known ), null, 'case insensitive' );
	assert.ok( /no language/.test( lib.languageProblem( 'xy', known ) ),
		'{{xy|1=…}} would be a red template on every file of the batch' );
	assert.ok( /not shaped like/.test( lib.languageProblem( 'English', known ) ) );
	assert.ok( /needs a language code/.test( lib.languageProblem( '', known ) ) );
} );

t( 'the one language code that is a whole word is still a language', function () {
	// Counted against siteinfo: of the 636 languages Commons knows, "simple"
	// is the only one that is neither two or three letters nor hyphenated, and
	// the shape check refused it before the list was ever consulted.
	assert.strictEqual( lib.languageProblem( 'simple', { simple: true } ), null );
	assert.ok( /no language/.test( lib.languageProblem( 'simple', { en: true } ) ),
		'and it is still the wiki that decides whether it exists' );
	assert.ok( /not shaped like/.test( lib.languageProblem( 'espanol', null ) ),
		'a language NAME is still not a code' );
} );

t( 'the language box has room for the longest code Commons has', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var box = source.slice( source.indexOf( 'function makeLanguageInput' ),
		source.indexOf( 'function languageProblem' ) );
	var cap = /maxlength: (\d+)/.exec( box );
	assert.ok( cap && Number( cap[ 1 ] ) >= 'nan-latn-pehoeji'.length,
		'nan-latn-pehoeji is 16 characters and could not be typed into 12' );
} );

t( 'an unverifiable code is accepted rather than invented', function () {
	assert.strictEqual( lib.languageProblem( 'xy', null ), null,
		'if siteinfo could not be read we must not block a real language' );
	assert.ok( lib.languageProblem( 'not a code', null ), 'the shape is still checked' );
} );

t( 'half a language code is not yet a wrong one', function () {
	// Wilfredor, 2026-09-16: "deja meter caracteres de idiomas que no existen".
	// Clicking the box put the caret inside "es", so the next keystroke made
	// "ens" or "esn", and the red box that was meant to catch exactly that had
	// been flashing on every first letter of every code, so it had stopped
	// meaning anything.
	var known = { en: 'English', es: 'Spanish', eo: 'Esperanto',
		'pt-br': 'Brazilian Portuguese' };
	assert.ok( lib.languageOnItsWay( 'e', known ),
		'e is on its way to en, es and eo' );
	assert.ok( lib.languageOnItsWay( 'pt-', known ), 'so is half a variant' );
	assert.ok( lib.languageOnItsWay( 'es', known ), 'and a finished code' );
	assert.ok( !lib.languageOnItsWay( 'esn', known ),
		'no code begins with esn, so the box can say so at the n' );
	assert.ok( !lib.languageOnItsWay( 'x', known ) );
	assert.ok( lib.languageOnItsWay( 'esn', null ),
		'with no list from the wiki there is nothing to say it against' );
	assert.ok( lib.languageOnItsWay( '', known ), 'an empty box is not wrong yet' );
	assert.ok( lib.languageOnItsWay( 'PT-BR', known ), 'case is not the point' );
} );

t( 'the language box empties on the way in and fills back in on the way out',
	function () {
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var box = source.slice( source.indexOf( 'function makeLanguageInput' ),
			source.indexOf( 'function languageOnItsWay' ) );
		var focus = box.slice( box.indexOf( '$input.on( \'focus\'' ),
				box.indexOf( '$input.on( \'blur\'' ) ),
			blur = box.slice( box.indexOf( '$input.on( \'blur\'' ) );
		assert.ok( /move\( '' \)/.test( focus ),
			'clicking the box has to clear it, or the caret lands inside the code' );
		assert.ok( /input\.restoreTo = input\.getValue\(\)/.test( focus ),
			'and what it held has to be remembered before it goes' );
		assert.ok( /placeholder', input\.restoreTo/.test( focus ),
			'the code waits in the placeholder, or an empty box looks like a loss' );
		assert.ok( /!value && !input\.touched[\s\S]{0,500}move\( input\.restoreTo \)/
			.test( blur ),
			'leaving without typing has to put it straight back' );
		assert.ok( /problem && knownLanguages && value/.test( blur ),
			'and a box that was NOT typed in must not be told off for being empty' );
		assert.ok( /e\.which === 8 \|\| e\.which === 46[\s\S]{0,80}touched = true/
			.test( box ),
			'backspace on the emptied box changes no value, so nothing else ' +
			'hears it, and Settings could then never be put back to "follow ' +
			'the interface language"' );
	} );

t( 'clearing the box to type in it is not the language changing', function () {
	// The trap underneath the fix. Every listener on that widget acts: one
	// writes the metadata of the file and restarts its publish timer, another
	// schedules an edit to a settings page on Commons, where an empty box means
	// "follow the interface language". Clicking the box and changing your mind
	// would have saved that.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var box = source.slice( source.indexOf( 'function makeLanguageInput' ),
		source.indexOf( 'function languageOnItsWay' ) );
	assert.ok( /function move\( value \) \{\s*input\.moving = true;/.test( box ),
		'the clearing and the putting back go through one place that flags them' );
	assert.ok( /input\.onRealChange = function/.test( box ) &&
		/if \( !input\.moving \) \{\s*fn\(\);/.test( box ),
		'and listeners that ACT have to be able to skip them' );

	assert.ok( /entry\.lang\.onRealChange\( readDescriptions \)/.test( source ),
		'the description rows write into the file, so they use it' );
	assert.ok( /langInput\.onRealChange\( readSettingsForm \)/.test( source ),
		'and so does Settings, which posts an edit to Commons' );
	assert.ok( !/langInput\s*\n?\s*\]\s*\n?\s*\.forEach/.test( source ),
		'langInput must not also be in the list that binds change blindly' );

	// The value the rest of the tool reads has to be the settled one.
	assert.ok( /lang: entry\.lang\.settledValue\(\)/.test( source ),
		'a file must not be given "en" because its language box was clicked' );
	assert.ok( /String\( langInput\.settledValue\(\) \|\| '' \)/.test( source ),
		'and a chosen default must not be saved away as "follow the interface"' );
	assert.ok( /lang: fLang\.settledValue\(\)\.trim\(\)/.test( source ),
		'nor a preset lose the language it was given' );
} );

/*
 * The language box, run rather than read.
 *
 * makeLanguageInput() is OOUI from one end to the other, and OOUI does not
 * load under Node. So the box is cut out of the source and given a stand-in
 * for the combo box that does with a value what the real one does. setValue
 * fires change at once, and only when the value moves, and the input answers
 * to focus, keydown and blur. The same steps were taken with the OOUI that
 * Commons serves, in jsdom, on 2026-10-17, and came out the same. Commons
 * answers about templates whatever the test hands to answer(), and the
 * timers run when the test calls tick().
 */
function languageBoxHarness( known ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var state = { known: known, cache: {}, asked: [], waiting: [], timers: [],
		notices: [], loaded: [] };
	function Combo( config ) {
		var widget = this;
		this.value = config.value;
		this.options = [];
		this.handlers = {};
		this.dom = {};
		this.attrs = {};
		this.$input = {
			attr: function ( key, value ) {
				if ( typeof key === 'object' ) {
					Object.keys( key ).forEach( function ( name ) {
						widget.attrs[ name ] = key[ name ];
					} );
				} else if ( value === undefined ) {
					return widget.attrs[ key ];
				} else {
					widget.attrs[ key ] = value;
				}
				return widget.$input;
			},
			on: function ( names, fn ) {
				names.split( ' ' ).forEach( function ( name ) {
					( widget.dom[ name ] = widget.dom[ name ] || [] ).push( fn );
				} );
				return widget.$input;
			}
		};
	}
	Combo.prototype.on = function ( name, fn ) {
		( this.handlers[ name ] = this.handlers[ name ] || [] ).push( fn );
	};
	Combo.prototype.emit = function ( name, value ) {
		( this.handlers[ name ] || [] ).forEach( function ( fn ) {
			fn( value );
		} );
	};
	Combo.prototype.getValue = function () {
		return this.value;
	};
	Combo.prototype.setValue = function ( value ) {
		value = String( value );
		if ( value !== this.value ) {
			this.value = value;
			this.emit( 'change', value );
		}
	};
	Combo.prototype.setOptions = function ( options ) {
		this.options = options.map( function ( option ) {
			return option.data;
		} );
	};
	Combo.prototype.setValidityFlag = function () {};
	// What the browser does to it. A key typed is one change, which is how
	// OOUI reports it.
	Combo.prototype.fire = function ( name, event ) {
		( this.dom[ name ] || [] ).forEach( function ( fn ) {
			fn( event || {} );
		} );
	};
	Combo.prototype.type = function ( text ) {
		var widget = this;
		text.split( '' ).forEach( function ( key ) {
			widget.setValue( widget.value + key );
		} );
	};
	var make = new Function( 'lib', 'state', 'Combo', [
		'var OO = { ui: { ComboBoxInputWidget: Combo } }, overlay = null,',
		'    knownLanguages = state.known, templateExistsCache = state.cache,',
		'    languageProblem = lib.languageProblem,',
		'    languageOnItsWay = lib.languageOnItsWay,',
		'    mw = { notify: function ( text ) { state.notices.push( text ); } };',
		'function setTimeout( fn ) { state.timers.push( fn ); return state.timers.length; }',
		'function clearTimeout( id ) { if ( id ) { state.timers[ id - 1 ] = null; } }',
		'function loadLanguages() {',
		'    return { then: function ( fn ) { state.loaded.push( fn ); } }; }',
		'function checkTemplatesExist( names ) {',
		'    state.asked.push( names.slice() );',
		'    return { then: function ( fn ) {',
		'        state.waiting.push( function () { fn( templateExistsCache ); } ); } }; }',
		cut( '\tfunction templateKey( name ) {',
			'\t/**\n\t * Ask Commons which of these templates exist' ),
		cut( '\tfunction languageTemplateProblem( code ) {',
			'\t/**\n\t * Template names starting with what has been typed' ),
		cut( '\tfunction makeLanguageInput( initial, onSettle ) {',
			'\t// Every code Commons knows is two or three letters' ),
		'return makeLanguageInput;'
	].join( '\n' ) )( lib, state, Combo );
	function drain( list ) {
		var run = list.splice( 0, list.length );
		run.forEach( function ( fn ) {
			if ( fn ) {
				fn();
			}
		} );
		return run.length;
	}
	return {
		notices: state.notices,
		// What Commons has answered, for a form cut out around the box.
		cache: state.cache,
		// A new box, with the list of languages arriving after it is drawn,
		// as it does from the wiki.
		box: function ( initial ) {
			var box = make( initial );
			drain( state.loaded );
			return box;
		},
		// What Commons says, about what it was asked and nothing else, and
		// then the answers reach whoever asked.
		answer: function ( found ) {
			var asked = [].concat.apply( [], state.asked ).map( lib.templateKey );
			Object.keys( found ).forEach( function ( key ) {
				if ( asked.indexOf( key ) !== -1 ) {
					state.cache[ key ] = found[ key ];
				}
			} );
			drain( state.waiting );
		},
		tick: function () {
			return drain( state.timers );
		},
		pending: function () {
			return state.timers.filter( Boolean ).length;
		},
		asked: function () {
			return [].concat.apply( [], state.asked );
		},
		requests: function () {
			return state.asked.length;
		}
	};
}

t( 'a language Commons has no template for is not offered, and is taken back', function () {
	// Found 2026-10-16. Typing es in the language box of a description
	// offered es-419 second, the box took it, and the file went out wrapped
	// in a template Commons does not have. Its page showed Template:Es-419 as
	// a red link and not a word of the description. Being on the wiki's list
	// of languages was all the check asked, and 201 of the 636 codes there
	// have no template.
	var h = languageBoxHarness( { en: 'English', es: 'español',
		'es-419': 'español de América Latina', 'es-formal': 'español (formal)' } );
	var box = h.box( 'en' );
	box.fire( 'focus' );
	box.type( 'es' );
	assert.deepStrictEqual( box.options.slice( 0, 3 ), [ 'es', 'es-419', 'es-formal' ],
		'until Commons has answered there is nothing to say against them' );
	h.tick();                                  // the typing pauses
	h.answer( { En: true, Es: true, 'Es-419': false, 'Es-formal': false } );
	assert.deepStrictEqual( box.options, [ 'es' ],
		'THE BUG: es-419 and es-formal were offered to anyone typing es' );
	// Typed by hand all the same, and the box is left. It goes back to the
	// code it held, saying why and which one to use.
	box.type( '-419' );
	box.fire( 'blur' );
	assert.deepStrictEqual( {
		value: box.getValue(), said: h.notices[ h.notices.length - 1 ]
	}, {
		value: 'es',
		said: 'Commons has no template for the language "es-419", so the ' +
			'description would show as a red link instead of its text. Use es instead.'
	}, 'THE BUG: es-419 passed the check because the wiki lists it' );
	// One question per code the wiki knows, and none for the half codes
	// typed on the way to it, so this costs a request per pause and not one
	// per keystroke and row.
	var asked = h.asked();
	assert.deepStrictEqual( [ 'e', 'es-', 'es-4', 'es-41' ].filter( function ( half ) {
		return asked.indexOf( half ) !== -1;
	} ), [], 'no half code is asked about' );
	assert.ok( asked.indexOf( 'es-419' ) !== -1, 'the whole code is' );

	// A question that went unanswered teaches nothing. Nothing is taken back,
	// and the box does not ask again by itself, which would go round and
	// round for as long as the network is down.
	var quiet = languageBoxHarness( { pt: 'português', 'pt-br': 'português do Brasil' } ),
		stays = quiet.box( 'pt' );
	stays.fire( 'focus' );
	stays.type( 'pt-br' );
	// Drawn holding pt, then pt and pt-br as they were typed, with nothing
	// answered yet. Not one more for each key after the hyphen.
	assert.strictEqual( quiet.requests(), 3, 'one question per whole code' );
	// And none for a box drawn holding something that is not a language at
	// all, which the list of languages has already answered for.
	var stranger = languageBoxHarness( { es: 'español' } );
	stranger.box( 'xx' );
	assert.strictEqual( stranger.requests(), 0, 'what is not a language is not asked about' );
	quiet.tick();
	quiet.answer( {} );
	assert.strictEqual( quiet.pending(), 0, 'a failed answer schedules nothing' );
	stays.fire( 'blur' );
	assert.deepStrictEqual( { value: stays.getValue(), problem: stays.problemNow() },
		{ value: 'pt-br', problem: null }, 'unknown is not missing' );

	// A code picked before the typing ever paused is asked about all the
	// same, and so is one a box is drawn holding, a restored row or a page
	// read back from the code tab. The answer can come after the box was
	// left, so it is marked then, for whoever shows the message under it.
	var spanish = { es: 'español', 'es-formal': 'español (formal)' },
		typing = languageBoxHarness( spanish ),
		drawing = languageBoxHarness( spanish ),
		quick = typing.box( '' ),
		drawn = drawing.box( 'es-formal' ),
		heard = 0;
	drawn.on( 'verdict', function () {
		heard++;
	} );
	quick.fire( 'focus' );
	quick.type( 'es-formal' );
	quick.fire( 'blur' );
	typing.answer( { Es: true, 'Es-formal': false } );
	drawing.answer( { Es: true, 'Es-formal': false } );
	assert.deepStrictEqual( {
		quick: quick.getValue(),
		marked: !!quick.problemNow() && !!drawn.problemNow(),
		heard: heard
	}, { quick: 'es-formal', marked: true, heard: 1 },
	'asked as typed, asked when drawn, and marked when the answer lands' );

	// Wired where only the browser reaches. The description boxes refuse an
	// empty code and hear the answer, and so does the preset editor.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /entry\.lang\.needsCode = true;/.test( source ) &&
		/entry\.lang\.on\( 'verdict', function \(\) \{\s*row\.refreshStatus\(\);/
			.test( source ) &&
		/input\.on\( 'verdict', check \);/.test( source ) &&
		/fLang\.on\( 'verdict', checkPresetLanguage \);/.test( source ) &&
		/fLang\.\$input\.on\( 'blur', checkPresetLanguage \);/.test( source ),
	'the boxes beside the descriptions and in the preset editor are wired' );
	assert.ok( /lang: entry\.lang\.settledValue\(\)\.trim\(\)\.toLowerCase\(\) \|\|\s*entry\.lang\.lastGood \|\| 'en'/
		.test( source ), 'and a box emptied by hand writes the last real code' );

	// The description itself, which is what holds the file. Only codes the
	// text is wrapped in count, and only what Commons has answered.
	var cache = lib.templateExistsCache,
		open = '{' + '{',
		// En as missing too, only so that the description kept as written,
		// which descriptionList() reads as English, would be caught if it
		// were judged by the box.
		answered = { 'Es-419': false, Es: true, 'Pt-br': true, En: false };
	Object.keys( answered ).forEach( function ( key ) {
		cache[ key ] = answered[ key ];
	} );
	try {
		var described = [ { lang: 'es-419', text: 'Plaza Bolívar de Caracas' } ];
		assert.deepStrictEqual( lib.missingLanguages( { descriptions: described } ),
			[ 'es-419' ], 'THE BUG: nothing at publish time looked at the language' );
		assert.deepStrictEqual( [
			// One Commons said it has, and one nobody has asked about yet.
			lib.missingLanguages( { descriptions: [ { lang: 'pt-br', text: 'Praça' } ] } ),
			lib.missingLanguages( { descriptions: [ { lang: 'de-formal', text: 'Platz' } ] } ),
			// The reader's mark for a description kept exactly as written.
			lib.missingLanguages( { descriptions: [ { lang: '', text: 'As written' } ] } ),
			// A page written by hand, which the fields do not make.
			lib.missingLanguages( { raw: open + 'Information}}', descriptions: described } ),
			// One template, published as it is, which the box does not wrap.
			lib.missingLanguages( { descriptions: [ { lang: 'es-419',
				text: open + 'w|Caracas}}' } ] } ),
			// Nothing to publish at all.
			lib.missingLanguages( { descriptions: [ { lang: 'es-419', text: ' ' } ] } )
		], [ [], [], [], [], [], [] ], 'none of these is held against anything' );

		var job = { id: 'a', state: 'stashed', filekey: 'k', stashedSize: 1,
			meta: { filename: 'Plaza.jpg', descriptions: described,
				license: 'self|cc-by-sa-4.0', categories: [ 'Caracas' ] } };
		var report = lib.validateBatch( [ job ], { a: 1 } );
		assert.deepStrictEqual( report.missingLanguage, [ job ],
			'the batch check lists it' );
		assert.strictEqual( lib.describeReport( report ),
			'1 file is described in a language Commons has no template for',
			'THE BUG: this said Everything is ready to upload.' );
	} finally {
		Object.keys( answered ).forEach( function ( key ) {
			delete cache[ key ];
		} );
	}

	// An emptied box beside a description is the other half. The file kept
	// its old code while the box showed none, and the next edit of the text
	// wrote English in its place. The code goes back into the box without
	// being written again, because the file never stopped carrying it, and a
	// description kept exactly as written keeps that mark.
	var row = languageBoxHarness( { es: 'español', en: 'English', fr: 'français' } ),
		said = [],
		lang = row.box( 'es' );
	lang.needsCode = true;
	lang.onRealChange( function () {
		said.push( lang.getValue() );
	} );
	lang.fire( 'focus' );
	lang.fire( 'keydown', { which: 8 } );
	lang.fire( 'blur' );
	assert.deepStrictEqual( { value: lang.getValue(), written: said,
		notice: row.notices[ row.notices.length - 1 ] }, {
		value: 'es', written: [],
		notice: 'A description needs a language code, so es was put back.'
	}, 'THE BUG: the box stayed empty and the file went out as English' );
	// Typed into and emptied again, the box goes back to the code its
	// placeholder showed all along, and the file, given fr on the way, is
	// given that code again. Found in review on 2026-10-23, when fr came
	// back while the box had been saying es.
	lang.fire( 'focus' );
	var promised = lang.$input.attr( 'placeholder' );
	lang.type( 'fr' );
	lang.setValue( '' );
	lang.fire( 'blur' );
	assert.deepStrictEqual( { promised: promised, value: lang.getValue(),
		file: said[ said.length - 1 ], notice: row.notices[ row.notices.length - 1 ] },
	{ promised: 'es', value: 'es', file: 'es',
		notice: 'A description needs a language code, so es was put back.' },
	'THE BUG: the box said es while it was empty, and fr came back' );
	// Unless Commons has turned that code down. Then the last good one the
	// edit took stays, as before.
	var refused = languageBoxHarness( { es: 'español', fr: 'français',
			'es-419': 'español de América Latina' } ),
		gone = refused.box( 'es-419' );
	gone.needsCode = true;
	refused.answer( { Es: true, Fr: true, 'Es-419': false } );
	gone.fire( 'focus' );
	gone.type( 'fr' );
	gone.setValue( '' );
	gone.fire( 'blur' );
	assert.strictEqual( gone.getValue(), 'fr', 'no going back to a red link' );
	// In Settings and in a preset an empty box is an answer, and stays.
	var settingsBox = row.box( 'es' );
	settingsBox.fire( 'focus' );
	settingsBox.fire( 'keydown', { which: 8 } );
	settingsBox.fire( 'blur' );
	assert.strictEqual( settingsBox.getValue(), '',
		'empty in Settings still means the interface language' );
} );

t( 'a code Commons turns down after the box took it is still taken back when the box is left', function () {
	// Found 2026-10-17. Typed without a pause, es-419 was taken by the box
	// before Commons had answered about it, so once the answer was in and
	// the box was left, it went "back" to es-419 itself. The warning said
	// to use es and nothing changed. The test above only ever had the
	// answer arrive before the whole code was typed.
	var spanish = { en: 'English', es: 'español', fr: 'français',
			'es-419': 'español de América Latina' },
		answered = { En: true, Es: true, Fr: true, 'Es-419': false },
		h = languageBoxHarness( spanish ),
		written = [],
		lang = h.box( 'en' );
	lang.needsCode = true;
	lang.onRealChange( function () {
		written.push( lang.getValue() );
	} );
	lang.fire( 'focus' );
	lang.type( 'es-419' );
	h.answer( answered );
	lang.fire( 'blur' );
	assert.deepStrictEqual( {
		value: lang.getValue(),
		file: written[ written.length - 1 ],
		problem: lang.problemNow(),
		said: h.notices[ h.notices.length - 1 ]
	}, {
		value: 'es', file: 'es', problem: null,
		said: 'Commons has no template for the language "es-419", so the ' +
			'description would show as a red link instead of its text. Use es instead.'
	}, 'THE BUG: the box stayed on es-419 under a warning that suggested es' );

	// Emptied by hand instead, the file was given es-419 while the box was
	// empty. What is put back is the code the box started from, which its
	// placeholder showed, and it is written.
	var e = languageBoxHarness( spanish ),
		given = [],
		emptied = e.box( 'en' );
	emptied.needsCode = true;
	emptied.onRealChange( function () {
		given.push( emptied.settledValue() || emptied.lastGood );
	} );
	emptied.fire( 'focus' );
	emptied.type( 'es-419' );
	emptied.setValue( '' );
	e.answer( answered );
	emptied.fire( 'blur' );
	assert.deepStrictEqual( {
		value: emptied.getValue(), file: given.slice( -2 ),
		said: e.notices[ e.notices.length - 1 ]
	}, {
		value: 'en', file: [ 'es-419', 'en' ],
		said: 'A description needs a language code, so en was put back.'
	}, 'nor is a code Commons turned down put back into an emptied box' );

	// Where empty is an answer, a code picked out of an empty box goes back
	// to empty, and not to a code the box held at some other time.
	var s = languageBoxHarness( spanish ),
		settingsBox = s.box( 'fr' );
	settingsBox.setValue( '' );            // the preset stopped naming one
	settingsBox.fire( 'focus' );
	settingsBox.type( 'e' );
	settingsBox.setValue( 'es-419' );      // picked from the menu
	s.answer( answered );
	settingsBox.fire( 'blur' );
	assert.strictEqual( settingsBox.getValue(), '',
		'THE BUG: Settings kept es-419, and would have stored it' );

	// Beside a description that never had a real code, a late answer is no
	// reason to say anything. The code stays and its file is held, exactly
	// as when the answer comes before the box is left.
	var d = languageBoxHarness( spanish ),
		fresh = d.box( '' );
	fresh.needsCode = true;
	fresh.fire( 'focus' );
	fresh.type( 'e' );
	fresh.setValue( 'es-419' );
	d.answer( answered );
	fresh.fire( 'blur' );
	assert.deepStrictEqual( { value: fresh.getValue(), said: d.notices },
		{ value: 'es-419', said: [] }, 'nothing to go back to, so nothing is promised' );

	// A box clicked and left without a key keeps the codes of the edit
	// before, whatever is written into it afterwards. Found in review on
	// 2026-10-23: the click alone started the list again.
	var r = languageBoxHarness( spanish ),
		clicked = r.box( 'en' );
	clicked.fire( 'focus' );
	clicked.type( 'es-419' );
	clicked.fire( 'blur' );
	clicked.fire( 'focus' );
	clicked.fire( 'blur' );
	clicked.setValue( 'xx' );              // written into it, not typed
	r.answer( answered );
	assert.strictEqual( clicked.takeBackTo(), 'es',
		'THE BUG: there was nothing left to go back to' );
} );

/* ------------------------------------------------------------------ log */

t( 'the log can be started again without losing what is happening', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function clearLog()' ),
		source.indexOf( 'function humanBytes' ) );
	assert.ok( /logLines = \[\]/.test( fn ), 'the record goes' );
	assert.ok( /logStarted = Date\.now\(\)/.test( fn ),
		'and its clock with it, or the first line of a fresh log says +2h' );
	assert.ok( /logHeaderWritten = false/.test( fn ),
		'so the next event writes the session header again: a log with no ' +
		'header is the half of a bug report that cannot be answered' );
	assert.ok( !/logLive/.test( fn ),
		'a transfer on the wire is not a record and stays on screen' );
	assert.ok( /logEvent\( 'log cleared' \)/.test( fn ),
		'one line rather than none: the panel hides itself when the record is ' +
		'empty, and took the button that had just cleared it off screen too' );
	assert.ok( /dlg\.logClear\.on\( 'click', clearLog \)/.test( source ),
		'and a button has to reach it' );
	assert.ok( source.indexOf( 'dlg.logCopy.$element, dlg.logClear.$element' ) !== -1,
		'copy before clear, because the record cannot be got back' );
} );

t( 'coordinates copied onto a batch still reach the files themselves', function () {
	// The stash holds the bytes as they were when they were sent, and sending
	// ahead of time is on by default, so by the time a location is typed the
	// file is usually already on the server. Publishing then works from the
	// filekey and never opens the file again, which is why syncExifCoords()
	// drops the stash whenever the coordinates change. The preset panel called
	// it and the Location field called it. The copy panel, which is how a batch
	// actually gets one shared location, did not: every row promised
	// "Coordinates will be written into the file" and every file was published
	// without them.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( lib.COPYABLE.some( function ( f ) {
		return f.key === 'location';
	} ), 'location is a field that travels, which is what makes this reachable' );

	var fn = source.slice( source.indexOf( 'function applyCopiedMeta' ),
		source.indexOf( 'function copyDownFrom' ) );
	assert.ok( /syncExifCoords\( job \)/.test( fn ),
		'THE BUG: the copy panel changed the coordinates and left the stash' );
	assert.ok( fn.indexOf( 'syncExifCoords( job )' ) < fn.indexOf( 'saveJob( job )' ),
		'and it has to happen before the record is written, as everywhere else' );

	// All three ways a location can change, held together. A fourth would be
	// the same bug again.
	var sync = source.slice( source.indexOf( 'function syncExifCoords' ) );
	assert.ok( /job\.filekey = null/.test( sync ) && /job\.offset = 0/.test( sync ),
		'and what it does is put the bytes back in the queue' );
	// Seven since 2026-10-16. Going back from the code tab moves a location
	// when the page was edited, and since that date it also empties one the
	// page no longer carries.
	assert.strictEqual(
		( source.match( /syncExifCoords\( (job|snapshot\.job) \);/g ) || [] ).length, 7,
		'the Location field, the preset apply and its undo, the copy and its ' +
		'undo, the drop of a coordinate, and the way back from the code tab: ' +
		'change this number only with a reason, because a path that forgets it ' +
		'fails silently' );
} );

/* -------------------------------------------- what Commons will refuse */

var ACCEPTS = [ 'djvu', 'gif', 'jpeg', 'jpg', 'pdf', 'png', 'svg', 'tif',
	'tiff', 'webm', 'webp', 'xcf' ];

t( 'an extension Commons does not take is caught before any transfer', function () {
	// Commons accepts 24 extensions; mp4, mov, heic and cr2 are not among them,
	// and a video from a phone is exactly what lands in a batch by accident.
	[ 'mp4', 'mov', 'heic', 'cr2', 'bmp' ].forEach( function ( ext ) {
		var problem = lib.titleProblem( 'Some file.' + ext, ACCEPTS );
		assert.ok( problem && /does not accept/.test( problem ), ext );
	} );
	assert.strictEqual( lib.titleProblem( 'Good photograph.jpg', ACCEPTS ), null );
} );

t( 'titles MediaWiki rejects outright are caught here, not by the server', function () {
	var cases = {
		'Vista%20de%20Caracas.jpg': /percent escapes/,
		'Caf&eacute;.jpg': /HTML entities/,
		'Signed ~~~.jpg': /three tildes/,
		'no-extension': /needs a file extension/,
		'.jpg': /only an extension/,
		'   ': /needs a name/
	};
	Object.keys( cases ).forEach( function ( name ) {
		var problem = lib.titleProblem( name, ACCEPTS );
		assert.ok( problem && cases[ name ].test( problem ),
			name + ' -> ' + problem );
	} );
} );

t( 'a character MediaWiki refuses is caught before the file is sent', function () {
	// Asked of the API on 2026-08-27, title by title: every one of these comes
	// back invalid. sanitizeTitle() takes them out of a name as it is typed,
	// so this is the check for a name that arrived by any other route.
	var cases = {
		'A [bridge].jpg': /# < > \[ \] \| \{ or \}/,
		'A {template}.jpg': /# < > \[ \] \| \{ or \}/,
		'A|pipe.jpg': /# < > \[ \] \| \{ or \}/,
		'A#hash.jpg': /# < > \[ \] \| \{ or \}/,
		'A<b>.jpg': /# < > \[ \] \| \{ or \}/,
		'../Photo.jpg': /step in it/,
		'./Photo.jpg': /step in it/,
		'a/./b.jpg': /step in it/,
		'::Photo.jpg': /begin with a colon/,
		'A&#124;b.jpg': /HTML entities/
	};
	Object.keys( cases ).forEach( function ( name ) {
		var problem = lib.titleProblem( name, ACCEPTS );
		assert.ok( problem && cases[ name ].test( problem ), name + ' -> ' + problem );
	} );
	assert.strictEqual( lib.titleProblem( 'Rio Orinoco at dawn.jpg', ACCEPTS ), null );
	assert.strictEqual( lib.titleProblem( 'Rue de l&apos.jpg', ACCEPTS ), null,
		'an ampersand is a legal character; only a reference is not' );
	assert.strictEqual( lib.titleProblem( 'a/b.jpg', ACCEPTS ), null,
		'a slash is legal, and only . and .. as steps are not' );
} );

t( 'the length limit is in bytes, as MediaWiki counts it', function () {
	assert.strictEqual( lib.utf8Length( 'abc' ), 3 );
	assert.strictEqual( lib.utf8Length( 'é' ), 2 );
	assert.strictEqual( lib.utf8Length( '中' ), 3 );
	assert.strictEqual( lib.utf8Length( '😀' ), 4 );
	// 100 accented letters is 200 bytes and fits; 130 is 260 and does not.
	assert.strictEqual( lib.titleProblem( new Array( 101 ).join( 'é' ) + '.jpg', ACCEPTS ), null );
	assert.ok( /240 bytes/.test(
		lib.titleProblem( new Array( 131 ).join( 'é' ) + '.jpg', ACCEPTS ) ) );
} );

t( 'an unknown extension list blocks nothing', function () {
	// When siteinfo could not be read we must not invent a rule.
	assert.strictEqual( lib.titleProblem( 'Whatever.mp4', [] ), null );
	assert.strictEqual( lib.titleProblem( 'Whatever.mp4' ), null );
} );

t( 'a file type MediaWiki bans is refused anywhere in the name, not only at the end',
	function () {
		// Found 2026-10-16. "Logo of Booking.com.svg" passed here, was sent
		// ahead of time and refused, then sent again at Publish and refused
		// again, with the name never marked. UploadBase cuts the name at every
		// dot and refuses it when any part after the first is a banned type.
		[ [ 'Logo of Booking.com.svg', 'com', 'Logo of Booking com.svg' ],
			[ 'Boeing 757 of Jet2.com.jpg', 'com', 'Boeing 757 of Jet2 com.jpg' ],
			[ 'Screenshot of common.js.png', 'js', 'Screenshot of common js.png' ],
			[ 'Example page.html.png', 'html', 'Example page html.png' ],
			[ 'Profile of dot.py.png', 'py', 'Profile of dot py.png' ],
			[ 'Map.xml.png', 'xml', 'Map xml.png' ],
			[ 'Readme.txt.png', 'txt', 'Readme txt.png' ],
			[ 'Example.COM.jpg', 'com', 'Example COM.jpg' ]
		].forEach( function ( c ) {
			var problem = lib.titleProblem( c[ 0 ], ACCEPTS );
			assert.ok( problem && problem.indexOf( 'refuses .' + c[ 1 ] + ' anywhere' ) !== -1,
				'THE BUG: ' + c[ 0 ] + ' -> ' + problem );
			assert.ok( problem.indexOf( 'as in "' + c[ 2 ] + '"' ) !== -1,
				'and it says what to write instead: ' + problem );
		} );
		assert.ok( /those dots as spaces or hyphens, as in "a com\.b com\.jpg"/.test(
			lib.titleProblem( 'a.com.b.com.jpg', ACCEPTS ) ),
		'every such dot is named, and only those' );
		assert.ok( lib.titleProblem( 'Logo of Booking.com.svg' ),
			'the banned types do not come from siteinfo, so an unknown list of ' +
			'accepted ones does not switch them off' );
		assert.ok( /does not accept \.mp4/.test( lib.titleProblem( 'Logo.com.mp4', ACCEPTS ) ),
			'and the checks that were here first still speak first' );
		// Whole parts, in lower case and untrimmed, as MediaWiki compares them.
		// The space before the extension is how the files already on Commons
		// with such names were uploaded, and the server takes it.
		[ 'Booking.com .jpg', 'Booking.com logo.svg', 'Booking.community.jpg',
			'Data.json.png', 'U.S.A.jpg', 'Paris. 2019.jpg', 'St. John.jpg',
			'v1.2 scan.jpg', 'com.jpg', 'Rio Orinoco at dawn.jpg'
		].forEach( function ( name ) {
			assert.strictEqual( lib.titleProblem( name, ACCEPTS ), null,
				name + ' is a name Commons accepts' );
		} );
	} );

/*
 * The two lists a name is checked against, the check itself and the folder
 * filter, cut out of the source and run against a wiki that answers what the
 * test says.
 *
 * Each request for a list takes the next answer queued for it. An Error is a
 * request that failed, and a promise is an answer still on its way. The
 * question about who holds each title always fails here, because its own
 * pump() would hide whether the check of the lists woke the queue. Timers
 * are recorded and not run, so the test says when the clock moves.
 */
function nameListsHarness( answers, jobs ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var body = [
		cut( '\tvar siteLimits = null,',
			'\t/*\n\t * The name Commons refuses before it refuses it.' ),
		cut( '\t// The request while it is out, shared for the reason siteLimitsAsked is.',
			'\t/*\n\t * Titles that Commons has thrown away before.' ),
		cut( '\tfunction uploadable( files ) {', '\tfunction pickFolderByInput() {' ),
		cut( '\tvar namesAgain = null,',
			'\t/* ------------------------------------------------------------- settings */' )
	].join( '\n' );
	// The real wait, read from the script, so the test follows it.
	var backoff = JSON.parse( /\bBACKOFF = (\[[\d, ]+\])/.exec( source )[ 1 ] );
	var state = { asked: { siteinfo: 0, blacklist: 0, titles: 0 }, timers: [],
		pumps: 0, log: [] };
	// A native promise dressed as the jQuery one the code expects.
	function jq( p ) {
		return {
			then: function ( ok, fail ) {
				return jq( p.then( ok, fail ) );
			},
			always: function ( fn ) {
				p.then( fn, fn );
				return this;
			}
		};
	}
	var $ = {
		Deferred: function () {
			var value;
			return {
				resolve: function ( v ) {
					value = v;
					return this;
				},
				promise: function () {
					return jq( Promise.resolve( value ) );
				}
			};
		},
		when: function () {
			return jq( Promise.all( Array.prototype.map.call( arguments, function ( a ) {
				return new Promise( function ( resolve, reject ) {
					a.then( resolve, reject );
				} );
			} ) ) );
		}
	};
	var api = { get: function ( params ) {
		var kind = params.meta === 'siteinfo' ? 'siteinfo' :
				params.titles === 'MediaWiki:Titleblacklist' ? 'blacklist' : 'titles',
			next = ( answers[ kind ] || [] ).shift();
		state.asked[ kind ]++;
		if ( next && typeof next.then === 'function' ) {
			return jq( next );
		}
		return jq( next && !( next instanceof Error ) ?
			Promise.resolve( next ) : Promise.reject( 'http' ) );
	} };
	return new Function( 'state', 'jobs', 'lib', '$', 'api', 'backoff', [
		'var blobs = {}, rows = {}, STATES = lib.STATES, BACKOFF = backoff,',
		'    titleBlacklist = null;',
		// Whose file a taken name holds is judged against the user asking.
		'var mw = { config: { get: function () { return state.user || null; } } };',
		'var setTimeout = function ( fn, ms ) {',
		'    var timer = { fn: fn, ms: ms }; state.timers.push( timer ); return timer; };',
		'var clearTimeout = function ( timer ) {',
		'    var at = state.timers.indexOf( timer );',
		'    if ( at !== -1 ) { state.timers.splice( at, 1 ); } };',
		'function markNameClashes() {}',
		'function extensionOf( name ) { return lib.extensionOf( name ); }',
		'function parseTitleBlacklist( text ) { return lib.parseTitleBlacklist( text ); }',
		'function titleProblem( name, allowed ) { return lib.titleProblem( name, allowed ); }',
		// The loaded list, as the real one reads it when it is given no rules.
		'function blacklistedName( name ) {',
		'    return titleBlacklist ? lib.blacklistedName( name, titleBlacklist ) : null; }',
		'function deletedVersions() { return $.Deferred().resolve( 0 ).promise(); }',
		'function saveJob() {}',
		'function logEvent( text ) { state.log.push( text ); }',
		'function updateSummary() {}',
		'function pump() { state.pumps++; }',
		body,
		'state.checkTitles = checkTitles;',
		'state.loadSiteLimits = loadSiteLimits;',
		'state.loadTitleBlacklist = loadTitleBlacklist;',
		'state.uploadable = uploadable;',
		'state.kept = function () { return { siteLimits: siteLimits,',
		'    titleBlacklist: titleBlacklist }; };',
		'return state;'
	].join( '\n' ) )( state, jobs || [], lib, $, api, backoff );
}

/** Wait until every promise the stubs above started has run its course. */
function settle() {
	return new Promise( function ( resolve ) {
		setImmediate( resolve );
	} );
}

/** An answer still on its way, which arrives when the test opens it. */
function gate() {
	var open,
		answer = new Promise( function ( resolve ) {
			open = resolve;
		} );
	answer.open = open;
	return answer;
}

var SITEINFO = { query: { fileextensions: [ { ext: 'JPG' }, { ext: 'png' } ],
	general: { maxuploadsize: 4294967296 } } };

ta( 'a siteinfo request that failed is asked again, not kept as the answer',
	function () {
		// Found 2026-10-16. A failed request was stored as the answer, no
		// accepted types and no size limit, and every later check took it
		// without asking. For the rest of the session the .xmp, .aae and .cr2
		// of a camera folder were kept and sent ahead of time to be refused.
		var wiki = nameListsHarness( { siteinfo: [ new Error( 'lost' ), SITEINFO ] } ),
			first = wiki.loadSiteLimits(),
			second = wiki.loadSiteLimits(),
			folder = [ { name: 'a.jpg' }, { name: 'a.xmp' }, { name: 'b.CR2' } ];
		assert.strictEqual( wiki.asked.siteinfo, 1,
			'two checks in the same moment share one request' );
		return Promise.all( [ first, second ] ).then( function ( got ) {
			assert.deepStrictEqual( got[ 0 ], { extensions: [], maxSize: 0 },
				'a failure still answers, and its answer blocks nothing' );
			assert.deepStrictEqual( got[ 1 ], got[ 0 ] );
			assert.strictEqual( wiki.kept().siteLimits, null, 'and it is not kept' );
			assert.strictEqual( wiki.uploadable( folder ).length, 3,
				'so a folder picked now keeps every file, as before anything is known' );
			return wiki.loadSiteLimits();
		} ).then( function ( limits ) {
			assert.strictEqual( wiki.asked.siteinfo, 2,
				'THE BUG: the failure was kept, and this check asked nothing' );
			assert.deepStrictEqual( limits.extensions, [ 'jpg', 'png' ] );
			assert.ok( lib.titleProblem( 'Holiday 0001.cr2', limits.extensions ),
				'so the raw file is caught again' );
			assert.deepStrictEqual( wiki.uploadable( folder ).map( function ( file ) {
				return file.name;
			} ), [ 'a.jpg' ], 'and the folder filter is back' );
			return wiki.loadSiteLimits();
		} ).then( function ( limits ) {
			assert.strictEqual( wiki.asked.siteinfo, 2,
				'an answer that arrived is kept and not asked for again' );
			assert.strictEqual( limits.maxSize, 4294967296 );
		} );
	} );

ta( 'the first files of a session are filtered, though nothing had asked for the list',
	function () {
		// Found 2026-10-16. Only the name check asked Commons which types it
		// takes, and that check runs once files are in the list, so the first
		// card folder of a session kept its raw files, its sidecars and its
		// videos, each a row that could only be refused and each one copied
		// into the browser. The widget, the picker of Firefox and Safari,
		// never filtered at all.
		var card = [ fakeFile( 'DSC_0001.JPG', 1 ), fakeFile( 'DSC_0001.NEF', 2 ),
			fakeFile( 'DSC_0001.xmp', 3 ), fakeFile( 'clip.MOV', 4 ) ];
		function session( extra ) {
			var state = { siteinfo: [ COMMONS_TYPES ] };
			Object.keys( extra || {} ).forEach( function ( key ) {
				state[ key ] = extra[ key ];
			} );
			return { state: state, h: folderHarness( state ) };
		}
		function added( s ) {
			return eventually( function () {
				return s.state.added.length || s.state.notices.length;
			}, 'the files added' ).then( function () {
				return s.state.added.length ? s.state.added[ 0 ].names : [];
			} );
		}
		function bare() {
			return { kind: 'file', webkitGetAsEntry: function () {
				return { isFile: true, isDirectory: false };
			} };
		}
		// Bare files dropped beside the box, as Firefox and Safari hand them.
		var plain = session();
		plain.h.onFolderDrop( dropEvent( card.map( bare ), card ) );
		// A folder, and the files themselves, dropped in Chrome.
		var folder = session();
		folder.h.onFolderDrop( dropEvent( [ dropItem( fakeFolder( 'Card', card ) ) ] ) );
		var loose = session();
		loose.h.onFolderDrop( dropEvent( card.map( function ( file ) {
			return dropItem( fakeFileHandle( file ) );
		} ) ) );
		// The picker that hands back handles, and the widget.
		var picked = session( { window: { showOpenFilePicker: function () {
			return Promise.resolve( card.map( function ( file ) {
				return fakeFileHandle( file );
			} ) );
		} } } );
		picked.h.pickFilesWithHandles();
		var widget = session();
		widget.h.pickerChange( card );
		// A row already standing for a raw file still gets its file back.
		var rebind = session( { jobs: [ { id: 'r', identity: 'DSC_0001.NEF|2|1',
			name: 'DSC_0001.NEF', state: 'new', meta: {} } ] } );
		rebind.h.pickerChange( card );
		var refused = session();
		refused.h.pickerChange( [ card[ 1 ] ] );
		// And a list that cannot be had blocks nothing, as before.
		var down = session( { siteinfo: [ new Error( 'lost' ) ] } );
		down.h.onFolderDrop( dropEvent( card.map( bare ), card ) );
		return Promise.all( [ plain, folder, loose, picked, widget ].map( added ) )
			.then( function ( got ) {
				got.forEach( function ( names, i ) {
					assert.deepStrictEqual( names, [ 'DSC_0001.JPG' ],
						'THE BUG: way in ' + i + ' kept what Commons refuses' );
				} );
				assert.strictEqual( plain.state.asked, 1, 'the add asked for the list itself' );
				assert.deepStrictEqual( widget.state.cleared, [], 'the widget is still emptied' );
				return Promise.all( [ rebind, refused, down ].map( added ) );
			} ).then( function ( got ) {
				assert.deepStrictEqual( got[ 0 ], [ 'DSC_0001.JPG', 'DSC_0001.NEF' ],
					'a file the list already holds is bound whatever it is' );
				assert.deepStrictEqual( got[ 1 ], [] );
				assert.deepStrictEqual( refused.state.notices, [ { type: 'warn',
					text: 'Commons does not take that kind of file.' } ],
				'and a choice of nothing Commons takes says so' );
				assert.strictEqual( got[ 2 ].length, 4, 'unknown blocks nothing' );
				var source = fs.readFileSync(
					path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
				var ws = source.slice( source.indexOf( 'function buildWorkspace()' ),
					source.indexOf( 'function mountWorkspace()' ) );
				assert.ok( /\n\t\tloadSiteLimits\(\);\n/.test( ws ),
					'and the workspace asks as it opens, so the first add need not wait' );
			} );
	} );

ta( 'a file with no extension of its own is not taken for a photograph', function () {
	// Found 2026-10-16. The filter read the type through extensionOf(), which
	// answers 'jpg' for a name without an extension, so every folder Finder
	// had opened brought its .DS_Store in as a photograph, with Android's
	// .nomedia and any README. Each became a row that could only be refused,
	// its bytes copied into the browser.
	var wiki = nameListsHarness( { siteinfo: [ SITEINFO ] } ),
		folder = [ 'DSC_0042.JPG', '.DS_Store', '.nomedia', 'Icon\r', 'README',
			'._DSC_0042.JPG', 'photo.', '.hidden.png', 'x.png' ].map( function ( name ) {
			return { name: name };
		} );
	function names( files ) {
		return files.map( function ( file ) {
			return file.name;
		} );
	}
	assert.strictEqual( wiki.uploadable( folder ).length, folder.length,
		'before the list has come nothing is dropped, as before' );
	return wiki.loadSiteLimits().then( function () {
		assert.deepStrictEqual( names( wiki.uploadable( folder ) ),
			[ 'DSC_0042.JPG', '.hidden.png', 'x.png' ],
			'THE BUG: the names with no extension went through as jpg, and so did ' +
			'what a Mac writes beside a photograph on a card' );
		assert.strictEqual( lib.extensionOf( 'README' ), 'jpg',
			'the default a destination name gets is another question, and stays' );
	} );
} );

/* --------------------------------------------------- overwriting other files */

t( 'a taken name is never waved through', function () {
	// ignorewarnings on an `exists` warning uploads a new version OVER someone
	// else's file. Only a rename is acceptable there.
	assert.strictEqual( lib.overridable( { exists: 'File:Taken.jpg' } ), false );
	// 'exists-normalized' is NOT the same thing: it means another file shares
	// the base name with a different extension, which UploadWizard's own
	// comment calls fine ("to upload a SVG version of a PNG file"). Blocking it
	// stranded a legal upload whose bytes had already been sent.
	assert.strictEqual( lib.overridable( { 'exists-normalized': 'File:Taken.png' } ), true );
	assert.strictEqual( lib.overridable( { duplicate: [ 'File:Same.jpg' ] } ), true,
		'a duplicate is the user own call' );
	assert.strictEqual( lib.overridable( { 'was-deleted': 'x' } ), true );
	assert.strictEqual( lib.overridable( {} ), true );
} );

t( 'a mix of warnings is blocked if any of them is blocking', function () {
	assert.strictEqual( lib.overridable( {
		duplicate: [ 'File:Same.jpg' ], exists: 'File:Taken.jpg' } ), false );
} );

ta( '"Publish anyway" never puts a new version over somebody else\'s file', function () {
	// Found in review on 2026-10-17. A photograph was named "Church of Saint
	// Mary.jpg", a title another user's photograph already held. The row
	// offered "Publish anyway" to upload a new version over the file that is
	// there, and the press did exactly that, since nothing between it and
	// Commons asked whose file it was and an account allowed to reupload is
	// let through. A yes given to a duplicate did the same to a file that took
	// the name afterwards. A new version of a file of the user's own is still
	// what the button is for, so that has to go on working.

	// Whose it is. The first upload and the one on show both have to be his.
	assert.strictEqual( lib.ownVersions( [ { user: 'Tester' } ], 'Tester' ), true );
	assert.strictEqual( lib.ownVersions( [ { user: 'Tester' }, { user: 'Other' } ],
		'Tester' ), false, 'a file somebody else started, uploaded over by him last' );
	assert.strictEqual( lib.ownVersions( [ { user: 'Other' }, { user: 'Tester' } ],
		'Tester' ), false, 'his own with somebody else\'s version on show' );
	assert.strictEqual( lib.ownVersions( [ {} ], 'Tester' ), false, 'a hidden name' );
	assert.strictEqual( lib.ownVersions( [], 'Tester' ), false );

	// The publish, which asks who holds the name just before it goes.
	function stashed( extra ) {
		var job = { id: 'c', state: lib.STATES.STASHED, filekey: 'k', offset: 0,
			stashedSize: 10, attempts: 0, ignorewarnings: true,
			meta: { filename: 'Church of Saint Mary.jpg' } };
		Object.keys( extra || {} ).forEach( function ( key ) {
			job[ key ] = extra[ key ];
		} );
		return job;
	}
	function publishOver( holder, job ) {
		var run = { sent: [], asked: [] };
		processHarness( {
			titleHolder: function ( name ) {
				run.asked.push( name );
				return holder === null ? fakeDeferred().reject( 'http', {} ).promise() :
					fakeDeferred().resolve( holder ).promise();
			},
			publish: function ( published, over ) {
				run.sent.push( over );
				return fakeDeferred().resolve( { upload: { result: 'Success',
					filename: published.meta.filename } } ).promise();
			}
		} ).processJob( job );
		return run;
	}
	var theirs = stashed( { warnings: { exists: 'Church_of_Saint_Mary.jpg' } } ),
		run = publishOver( 'other', theirs );
	assert.deepStrictEqual( run.sent, [], 'THE BUG: published over a stranger\'s photograph' );
	assert.deepStrictEqual( run.asked, [ 'Church of Saint Mary.jpg' ] );
	assert.deepStrictEqual( [ theirs.state, theirs.nameTaken, theirs.takenOwn ],
		[ lib.STATES.ERROR, true, false ], 'stopped, and the row knows why' );
	assert.ok( /already exists, and somebody else uploaded it/.test( theirs.error ),
		theirs.error );
	assert.strictEqual( lib.serverStopped( theirs ), false, 'a decision for the user' );
	assert.strictEqual( lib.overridable( theirs.warnings ), false,
		'and not one the button answers' );
	assert.deepStrictEqual( publishOver( 'other',
		stashed( { warnings: { duplicate: [ 'Old.jpg' ] } } ) ).sent, [],
	'nor a yes to a duplicate over a name somebody took since' );
	// What still goes. His own file, which the half landed repair writes over
	// too, and a free name.
	assert.deepStrictEqual( publishOver( 'own',
		stashed( { warnings: { exists: 'Church_of_Saint_Mary.jpg' } } ) ).sent, [ true ],
	'a new version of his own file' );
	assert.deepStrictEqual( publishOver( 'free',
		stashed( { warnings: { duplicate: [ 'Old.jpg' ] } } ) ).sent, [ true ],
	'a duplicate he said yes to' );
	assert.deepStrictEqual( publishOver( null, stashed() ).sent, [ false ],
		'with no answer, Commons is left to ask its own questions' );
	var plain = publishOver( 'other', stashed( { ignorewarnings: false } ) );
	assert.deepStrictEqual( [ plain.asked, plain.sent ], [ [], [ false ] ],
		'and nothing is asked when nothing is to be ignored' );
	// The request itself says only what it was told.
	var wire = { chunk: 5, file: { size: 10 } },
		h = chunkHarness( wire ),
		told = stashed();
	h.publish( told, false );
	h.publish( told, true );
	assert.deepStrictEqual( wire.posts.map( function ( post ) {
		return post.params.ignorewarnings;
	} ), [ false, true ], 'whatever the row once said yes to' );

	// The queue holds such a file, and does not send it ahead of time either,
	// while a file of his own goes on the yes.
	var held = pumpFile( 'h', { state: PUMP_STATES.STASHED, filekey: 'k',
			nameTaken: true, ignorewarnings: true } ),
		live = runPump( pumpState( [ held ] ) );
	assert.deepStrictEqual( live.published, [], 'whose file it is not known, so not his' );
	var mine = pumpFile( 'm', { state: PUMP_STATES.STASHED, filekey: 'k2',
		nameTaken: true, ignorewarnings: true, takenOwn: true } );
	assert.deepStrictEqual( runPump( pumpState( [ mine ] ) ).published, [ 'm' ] );
	[ [ false, 0 ], [ true, 1 ] ].forEach( function ( item ) {
		var ahead = pumpFile( 'a', { nameTaken: true, ignorewarnings: true,
				takenOwn: item[ 0 ], nameChecked: true } ),
			queue = pumpState( [ ahead ], true );
		queue.prestash = true;
		assert.strictEqual( runPump( queue ).running, item[ 1 ],
			'sent ahead of time only over his own: ' + item[ 0 ] );
	} );

	// The row offers the button only over his own file, and says why not.
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		status = source.slice( source.indexOf( 'Row.prototype.refreshStatus = function' ),
			source.indexOf( 'Row.prototype.refreshTitle = function' ) );
	assert.ok( /var notOurs = !!job\.nameTaken && job\.takenOwn !== true;/.test( status ) &&
		/this\.force\.toggle\( !notOurs && \(/.test( status ),
	'no "Publish anyway" over a name held by a file that is not his' );
	assert.ok( /overridable\( job\.warnings \) && !notOurs/.test( status ),
		'nor a note telling him to press it' );
	assert.ok( status.indexOf( 'over the file that is there' ) === -1 &&
		status.indexOf( "'Name already taken on Commons by a file somebody else '" ) !== -1,
	'the note asks for a new name instead' );
	var cause = source.slice( source.indexOf( '\tfunction causeOf( job ) {' ),
		source.indexOf( '\tfunction causeOf( job ) {' ) + 900 );
	assert.ok( /job\.nameTaken && \( !job\.ignorewarnings \|\| job\.takenOwn !== true \)/
		.test( cause ), 'and the shared bar names the cause it shares' );
	// The count says it is held, as the queue holds it.
	assert.strictEqual( summaryLine( [ { id: 'h', state: 'new', nameTaken: true,
		ignorewarnings: true, meta: { description: 'x', licence: 'cc' } } ], { h: true } ),
	'1 file · 1 held until its name changes' );
	// A new name is asked about afresh, its owner with it.
	var forget = new Function( [
		source.slice( source.indexOf( '\tfunction forgetNameVerdicts( job ) {' ),
			source.indexOf( '\t/*\n\t * A look at the names that is booked' ) ),
		'return forgetNameVerdicts;'
	].join( '\n' ) )(),
		renamed = { nameTaken: true, takenOwn: true };
	forget( renamed );
	assert.deepStrictEqual( [ renamed.nameTaken, renamed.takenOwn ], [ false, null ] );

	// And checking the names finds out whose file holds each taken one.
	var own = { id: 'o', state: 'new', meta: { filename: 'Sunset.jpg' } },
		other = { id: 't', state: 'new', meta: { filename: 'Church.jpg' } },
		gone = { id: 'g', state: 'new', meta: { filename: 'Gone.jpg' } },
		free = { id: 'f', state: 'new', takenOwn: true, meta: { filename: 'Free.jpg' } },
		wiki = nameListsHarness( { siteinfo: [ SITEINFO ], blacklist: [ BLACKLIST ],
			titles: [
				{ query: { pages: [
					{ title: 'File:Sunset.jpg', imageinfo: [ { timestamp: 'T1' } ] },
					{ title: 'File:Church.jpg', imageinfo: [ { timestamp: 'T2' } ] },
					{ title: 'File:Gone.jpg', imageinfo: [ { timestamp: 'T3' } ] },
					{ title: 'File:Free.jpg', missing: true } ] } },
				{ query: { pages: [ { title: 'File:Sunset.jpg',
					imageinfo: [ { user: 'Tester' } ] } ] } },
				{ query: { pages: [ { title: 'File:Church.jpg',
					imageinfo: [ { user: 'Tester' }, { user: 'Someone' } ] } ] } },
				{ query: { pages: [ { title: 'File:Gone.jpg', missing: true } ] } }
			] }, [ own, other, gone, free ] );
	wiki.user = 'Tester';
	wiki.checkTitles( [ own, other, gone, free ] );
	return settle().then( function () {
		assert.deepStrictEqual( [ own.nameTaken, own.takenOwn ], [ true, true ],
			'his own file' );
		assert.deepStrictEqual( [ other.nameTaken, other.takenOwn ], [ true, false ],
			'one he only uploaded over' );
		assert.deepStrictEqual( [ gone.nameTaken, gone.takenOwn ], [ true, null ],
			'one deleted between the two questions is not known either way' );
		assert.deepStrictEqual( [ free.nameTaken, free.takenOwn ], [ false, null ],
			'and a name that is free says nothing about whose it was' );
		assert.strictEqual( wiki.asked.titles, 4, 'one question for each taken name' );
	} );
} );

/* --------------------------------------------------------------- presets */

t( 'a preset carries only the fields that were filled in', function () {
	var preset = lib.presetFromMeta( 'Museo Alejandro Otero', {
		filename: 'DSC_0001.jpg', description: 'Sala principal',
		source: '{{own}}', author: 'W', license: 'self|cc-by-sa-4.0',
		categories: [ 'Museo Alejandro Otero' ], location: '', extra: '',
		date: '2026-01-01'
	} );
	assert.strictEqual( preset.name, 'Museo Alejandro Otero' );
	assert.strictEqual( preset.meta.filename, undefined,
		'a preset must never carry a destination name' );
	assert.strictEqual( preset.meta.location, undefined, 'empty fields are left out' );
	assert.deepStrictEqual( preset.meta.categories, [ 'Museo Alejandro Otero' ] );
} );

t( 'applying a preset touches only what it carries', function () {
	var meta = { description: 'mine', author: 'someone else',
		categories: [ 'Keep me' ], license: 'self|cc-zero' };
	var written = lib.applyPreset( meta, { name: 'p', meta: {
		author: 'Wilfredor', license: 'self|cc-by-sa-4.0' } } );
	assert.strictEqual( meta.author, 'Wilfredor' );
	assert.strictEqual( meta.license, 'self|cc-by-sa-4.0' );
	assert.strictEqual( meta.description, 'mine', 'untouched' );
	assert.deepStrictEqual( meta.categories, [ 'Keep me' ], 'untouched' );
	assert.deepStrictEqual( written.sort(), [ 'author', 'license' ] );
} );

t( 'a hand-edited preset cannot set the destination name', function () {
	var meta = { filename: 'Real name.jpg' };
	lib.applyPreset( meta, { name: 'evil', meta: { filename: 'Other.jpg', id: 'x' } } );
	assert.strictEqual( meta.filename, 'Real name.jpg',
		'the page is user-editable, so only known fields may be written' );
	assert.strictEqual( meta.id, undefined );
} );

t( 'the categories of a preset are cloned, not shared', function () {
	var preset = { name: 'p', meta: { categories: [ 'A' ] } };
	var one = {}, two = {};
	lib.applyPreset( one, preset );
	lib.applyPreset( two, preset );
	one.categories.push( 'B' );
	assert.deepStrictEqual( two.categories, [ 'A' ] );
	assert.deepStrictEqual( preset.meta.categories, [ 'A' ] );
} );

t( 'the presets page survives being edited by hand', function () {
	assert.deepStrictEqual( lib.parsePresets( 'not json at all' ), [] );
	assert.deepStrictEqual( lib.parsePresets( '"a string"' ), [] );
	assert.deepStrictEqual( lib.parsePresets( '[]' ), [] );
	assert.deepStrictEqual( lib.parsePresets(
		'[{"name":"ok","meta":{"author":"W"}},{"junk":true},{"name":"no meta"}]' ),
	[ { name: 'ok', meta: { author: 'W' }, isDefault: false } ],
	'malformed entries are dropped' );
	// Exactly one default, whatever the page says: two of them would make what
	// a new file starts with depend on the order they happen to be listed in.
	var many = lib.parsePresets( '[{"name":"a","meta":{},"isDefault":true},' +
		'{"name":"b","meta":{},"isDefault":true}]' );
	assert.deepStrictEqual( many.map( function ( p ) {
		return p.isDefault;
	} ), [ true, false ], 'the second claim to be default is ignored' );
	assert.strictEqual( lib.parsePresets( '[{"name":"a","meta":{},"isDefault":"yes"}]' )[ 0 ]
		.isDefault, false, 'only a real boolean counts' );
} );

t( 'an object keyed by name is accepted too', function () {
	// The page is meant to be hand-editable, and that shape is the obvious one.
	assert.deepStrictEqual(
		lib.parsePresets( '{"Quebec":{"author":"W","license":"self|cc-zero"}}' ),
		[ { name: 'Quebec', meta: { author: 'W', license: 'self|cc-zero' },
			isDefault: false } ] );
} );

t( 'categories written by hand as one name still come out as categories', function () {
	// Found 2026-10-16. "categories": "Rivers" in the Default preset was
	// copied onto every new file as it stood, and the page builder called
	// forEach on it. The row threw as it opened, every time it was clicked,
	// and Publish stopped the file with a TypeError instead of uploading it.
	var cat = '[' + '[Category:',
		presets = lib.parsePresets( JSON.stringify( [
			{ name: 'Default', isDefault: true, meta: { license: 'self|cc-by-sa-4.0',
				categories: 'Rivers' } },
			{ name: 'Several', meta: { categories: 'Rivers|' + cat + 'Caracas]]\nOrinoco' } },
			{ name: 'Odd', meta: { categories: { a: 1 }, author: 'W' } },
			{ name: 'Mixed', meta: { categories: [ 'Rivers', 7, '', null ] } }
		] ) );
	assert.deepStrictEqual( presets.map( function ( preset ) {
		return preset.meta.categories;
	} ), [ [ 'Rivers' ], [ 'Rivers', 'Caracas', 'Orinoco' ], undefined, [ 'Rivers' ] ],
	'read the way a list of names is read, and what is not a name is left out' );
	assert.deepStrictEqual( presets[ 2 ].meta, { author: 'W' },
		'and the rest of a preset is kept, not thrown away with it' );
	assert.strictEqual( presets[ 0 ].isDefault, true );

	var meta = { filename: 'Orinoco.jpg', descriptions: [ { lang: 'es', text: 'El río' } ] };
	lib.applyPreset( meta, presets[ 0 ] );
	var page = lib.buildWikitextFromFields( { meta: meta } );
	assert.ok( page.indexOf( cat + 'Rivers]]' ) !== -1, 'THE BUG: this threw' );

	// A file stored while such a preset was applied holds the text itself,
	// and the page is still built from it.
	assert.ok( lib.buildWikitextFromFields( { meta: { categories: 'Rivers|Orinoco',
		descriptions: [ { lang: 'es', text: 'El río' } ] } } )
		.indexOf( cat + 'Rivers]]\n' + cat + 'Orinoco]]' ) !== -1,
	'THE BUG: a stored job with the text threw on every publish' );
	assert.doesNotThrow( function () {
		lib.buildWikitextFromFields( { meta: { categories: { a: 1 } } } );
	} );
	// The list the category widget makes is written as it always was.
	assert.ok( lib.buildWikitextFromFields( { meta: { categories: [ 'A', 'B' ] } } )
		.indexOf( cat + 'A]]\n' + cat + 'B]]' ) !== -1 );
} );

t( 'a location or any other field typed by hand in the wrong shape cannot stop the queue',
	function () {
		// Found 2026-10-23. Only the categories of a preset were read with
		// care. A Location written as [ 46.81, -71.21 ], the way a map hands
		// it out, reached every file the preset was applied to, and the
		// coordinate reader called trim() on it. That row could not be
		// published, and while its file waited to be sent ahead of time the
		// queue threw on every pass, before sending any file of the batch.
		var presets = lib.parsePresets( JSON.stringify( [
			{ name: 'Old Port', meta: { location: [ 46.81, -71.21 ], author: 'W' } },
			{ name: 'Numbers', meta: { date: 2026, template: 7, location: 46 } },
			{ name: 'Quoted', meta: { location: [ '46.81', '-71.21' ] } },
			{ name: 'Junk', meta: { raw: true, extra: { a: 1 }, source: null,
				location: { lat: 46.81 }, descriptions: 'Sala', params: [ 'OTRS' ] } },
			{ name: 'Lists', meta: {
				descriptions: [ null, 'Sala', { lang: 'es', text: 'Sala' } ],
				params: { permission: 'OTRS', number: 3, nested: { a: 1 } } } }
		] ) );
		assert.deepStrictEqual( presets.map( function ( preset ) {
			return preset.meta;
		} ), [
			{ location: '46.81 -71.21', author: 'W' },
			{ date: '2026', template: '7', location: '46' },
			{ location: '46.81 -71.21' },
			{},
			{ descriptions: [ { lang: 'es', text: 'Sala' } ],
				params: { permission: 'OTRS', number: '3' } }
		], 'THE BUG: what can be read is made text, and what cannot is left out' );
		var meta = { filename: 'Port.jpg' };
		lib.applyPreset( meta, presets[ 0 ] );
		assert.deepStrictEqual( lib.jobCoords( { meta: meta } ), { lat: 46.81, lon: -71.21 },
			'and the pair is the place it was meant to be' );

		// A file stored with the pair before this, which comes back from the
		// browser and is never read through a preset again. The real
		// stashEligible(), which asks for the coordinates on every pass.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		function cut( from, to ) {
			var a = source.indexOf( from ),
				b = source.indexOf( to, a );
			assert.ok( a !== -1 && b > a, 'could not cut ' + from );
			return source.slice( a, b );
		}
		var sendable = new Function( 'lib', [
			'var sessionLost = false, upgradedElsewhere = false, STATES = lib.STATES,',
			'    blobs = { a: {} }, prestashing = {}, fullyStashed = lib.fullyStashed;',
			'function prestashWanted() { return true; }',
			'function editedRecently() { return false; }',
			cut( '\tfunction jobCoords( job ) {',
				'\t/**\n\t * The coordinates the file ought to carry' ),
			cut( '\tfunction exifCoordEdits( job ) {',
				'\t/**\n\t * Keep the file in step with the Location field.' ),
			cut( '\tfunction stashEligible( job ) {', '\t/**\n\t * Send one file to the stash' ),
			'return stashEligible;'
		].join( '\n' ) )( lib );
		var stored = { id: 'a', state: 'new', nameChecked: true,
			meta: { filename: 'Port.jpg', location: [ 46.81, -71.21 ] } };
		assert.strictEqual( sendable( stored ), true,
			'THE BUG: this threw, so nothing in the batch was sent ahead' );
		assert.ok( lib.buildWikitext( stored ).indexOf( '{' + '{Location|46.81|-71.21}}' ) !== -1,
			'and it is published with its place' );
		// Nothing that is not a clean pair is taken for one.
		assert.deepStrictEqual( [ 5, [ 100, 200 ], [ 1, 2, 3 ], { lat: 1 }, true ]
			.map( function ( location ) {
				return lib.jobCoords( { meta: { location: location } } );
			} ), [ null, null, null, null, null ] );
	} );

t( 'an edited preset that empties a field stops carrying it', function () {
	// The editor builds through presetFromMeta, so clearing a box means
	// "this preset no longer sets that", not "set it to empty".
	var before = lib.presetFromMeta( 'p', { author: 'W', license: 'self|cc-zero' } );
	assert.deepStrictEqual( Object.keys( before.meta ).sort(), [ 'author', 'license' ] );
	var after = lib.presetFromMeta( 'p', { author: '', license: 'self|cc-zero' } );
	assert.deepStrictEqual( Object.keys( after.meta ), [ 'license' ] );
	var target = { author: 'untouched' };
	lib.applyPreset( target, after );
	assert.strictEqual( target.author, 'untouched' );
} );

t( 'an empty category list is not carried either', function () {
	var preset = lib.presetFromMeta( 'p', { categories: [], author: 'W' } );
	assert.strictEqual( preset.meta.categories, undefined );
} );

t( 'a preset that sets only the language leaves every description alone', function () {
	// Found 2026-10-16. A preset made with the language set to es and the
	// Description box left empty was saved holding one empty Spanish
	// description, because the editor turns its Description box into a list
	// whenever the language changes, and only an empty array counted as
	// empty. Applied to three hundred described files it emptied every one.
	// Clearing the box of an existing preset, or saving the fields of a row
	// with nothing typed into it yet, did the same.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var from = source.indexOf( 'base = $.extend( {}, meta, typed );' ),
		to = source.indexOf( 'var made = presetFromMeta( name, base ),' );
	assert.ok( from !== -1 && to > from, 'could not cut the editor save' );
	// The editor's own Save, from the form to the preset it is about to keep.
	var save = new Function( 'meta', 'typed', 'syncDescriptionFields', '$',
		'var base;\n' + source.slice( from, to ) + '\nreturn base;' );
	var jq = { extend: function ( target ) {
		[].slice.call( arguments, 1 ).forEach( function ( more ) {
			Object.keys( more ).forEach( function ( key ) {
				if ( more[ key ] !== undefined ) {
					target[ key ] = more[ key ];
				}
			} );
		} );
		return target;
	} };
	function saved( meta, typed ) {
		var form = jq.extend( { template: '', description: '', date: '', source: '',
			author: '', license: '', licenseCustom: '', lang: '', categories: [],
			location: '', extra: '' }, typed );
		return lib.presetFromMeta( 'Museo Alejandro Otero',
			save( meta, form, lib.syncDescriptionFields, jq ) ).meta;
	}
	assert.deepStrictEqual( [
		saved( {}, { lang: 'es', categories: [ 'Museo Alejandro Otero' ] } ),
		saved( { description: 'Old', lang: 'es',
			descriptions: [ { lang: 'es', text: 'Old' } ] }, { lang: 'es' } ),
		lib.presetFromMeta( '', { description: '', lang: 'en',
			descriptions: [ { lang: 'en', text: ' ' } ], author: 'W' } ).meta
	], [
		{ lang: 'es', categories: [ 'Museo Alejandro Otero' ] },
		{ lang: 'es' },
		{ lang: 'en', author: 'W' }
	], 'THE BUG: an empty description was kept as a list of one' );

	// Presets already saved in that shape are on users' own pages, so the
	// list is left out when one is applied, and the language it carries
	// relabels the first description without touching any text.
	var meta = { description: 'Plaza Bolívar', lang: 'en',
		descriptions: [ { lang: 'en', text: 'Plaza Bolívar' },
			{ lang: 'fr', text: 'Place Bolívar' } ] };
	var written = lib.applyPreset( meta, { name: 'Old shape', meta: {
		descriptions: [ { lang: 'es', text: '' } ], lang: 'es',
		categories: [ 'Museo Alejandro Otero' ] } } );
	assert.deepStrictEqual( {
		written: written, description: meta.description,
		descriptions: meta.descriptions
	}, {
		written: [ 'lang', 'categories' ], description: 'Plaza Bolívar',
		descriptions: [ { lang: 'es', text: 'Plaza Bolívar' },
			{ lang: 'fr', text: 'Place Bolívar' } ]
	}, 'THE BUG: every file it touched lost its descriptions' );

	// The guard on copying from a row asks the same question.
	assert.deepStrictEqual( [
		lib.hasCopyableMeta( { descriptions: [ { lang: 'en', text: '  ' } ] } ),
		lib.hasCopyableMeta( { descriptions: [ { lang: 'en', text: 'Río' } ] } )
	], [ false, true ], 'a list with nothing written in it is nothing to copy' );
} );

/* ------------------------------------------------------------ validation */

t( 'a title Commons has thrown away before is asked about beforehand', function () {
	// Measured 2026-08-24: Untitled.jpg and Untitled-2.jpg carry seven deleted
	// versions each, Untitled-1.jpg twelve deletions, IMG_0001.jpg three. The
	// API only warns about this once the bytes have been sent; list=filearchive
	// answers it first, and is readable by anyone.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function deletedVersions' ),
		source.indexOf( 'function genericName' ) );
	assert.ok( /list: 'filearchive'/.test( fn ) && /fafrom: name, fato: name/.test( fn ),
		'the exact title, not a prefix: a near match is a different file' );
	assert.ok( /deletedCache\[ name \] = found/.test( fn ), 'asked once per title' );
	assert.ok( /return 0;/.test( fn ),
		'a question that could not be asked must not become an accusation' );
	// It is advice, never a block.
	var job = { state: 'new', deletedBefore: 7, meta: { filename: 'Untitled-2.jpg',
		descriptions: [ { lang: 'en', text: 'A' } ], license: 'self|cc-by-sa-4.0',
		categories: [ 'X' ] } };
	var report = lib.validateBatch( [ job ], { a: true } );
	assert.deepStrictEqual( report.deletedName, [ job ] );
	assert.ok( /deleted before/.test( lib.describeReport( report ) ) );
} );

t( 'a name Commons accepts but nobody would find is advice, not a refusal', function () {
	// Untitled-2.jpg is NOT blacklisted (checked against the live list), so it
	// uploads; the tool says what it costs rather than blocking it.
	[ 'Untitled-2.jpg', 'Untitled.jpg', 'Photo 3.png', 'Scan.pdf',
		'Image (1).jpg', '20260824.jpg' ].forEach( function ( n ) {
		assert.ok( lib.genericName( n ), n + ' says nothing about the picture' );
	} );
	// And it must never nag about a real name that happens to start with one
	// of those words.
	[ 'Foto de la plaza.jpg', 'New York skyline.jpg', 'Fototeca municipal.jpg',
		'Documento sobre Bolivar.pdf', 'Museo Alejandro Otero 01.jpg'
	].forEach( function ( n ) {
		assert.strictEqual( lib.genericName( n ), null, n + ' is a real name' );
	} );
} );

t( 'a name Commons blacklists is caught before a byte is sent', function () {
	var rules = lib.parseTitleBlacklist( [
		' File:DSC.[\\d\\s]+\\.JPG  <reupload|errmsg=titleblacklist-custom-filename>  # [[w:DCF]] (Nikon, Fuji)',
		' File:PXL[\\d\\s]+\\.JPG  <reupload|errmsg=titleblacklist-custom-filename>  # Google Pixel phones',
		'# a comment line, not a rule',
		' Talk:Foo  <noedit>  # kept, and unable to match a File title anyway',
		' File:[unclosed(  <reupload>  # a regex this engine cannot read'
	].join( '\n' ) );
	assert.strictEqual( rules.length, 3,
		'a comment and an unreadable pattern are skipped, a rule for another ' +
		'namespace is not: MediaWiki keeps it and it cannot match File:' );
	assert.strictEqual( lib.blacklistedName( 'Foo.jpg', rules ), null,
		'the Talk rule matches Talk:Foo and nothing this tool uploads' );
	// Underscores, spaces and case are all the same title to MediaWiki.
	[ 'DSC_0042.JPG', 'DSC 0042.jpg', 'PXL_20260824_101500.jpg' ].forEach( function ( n ) {
		assert.ok( lib.blacklistedName( n, rules ), n + ' would be refused' );
	} );
	assert.ok( /Nikon, Fuji/.test( lib.blacklistedName( 'DSC_0042.JPG', rules ) ),
		'the rule says which camera, so say it' );
	assert.strictEqual( lib.blacklistedName( 'Ecokathedraal, Mildam 01.jpg', rules ), null );
	assert.strictEqual( lib.blacklistedName( 'Anything.jpg', [] ), null,
		'a list that could not be fetched blocks nothing' );
} );

t( 'a blacklist pattern that contains a space is read whole', function () {
	// The live list carries ".*? on wheels". Taking the first word of the
	// line made the rule ".*?", which matches every title Commons has.
	var rules = lib.parseTitleBlacklist( ' .*? on wheels\n' );
	assert.strictEqual( rules.length, 1 );
	assert.strictEqual( lib.blacklistedName( 'Gregor Mendel.png', rules ), null,
		'an ordinary name is not "something on wheels"' );
	assert.ok( lib.blacklistedName( 'Commons on wheels', rules ) );
} );

t( 'the rules written in PCRE run here too', function () {
	// Both of these are real lines of MediaWiki:Titleblacklist. Compiled
	// without the u flag, \x{00AD} reads as a literal x and \P{L} as a
	// literal P, so each rule matched nothing at all and said so silently.
	var rules = lib.parseTitleBlacklist( [
		' .*\\x{00AD}.* <casesensitive|errmsg=titleblacklist-custom-hidden-char> # Soft-hyphen',
		' .*[\\x{2000}-\\x{200B}].* <casesensitive|errmsg=titleblacklist-custom-hidden-char> # unusual spaces',
		' File:(Untitled|Picture|Image[mn]?|Img|Photo|Foto)_?\\P{L}*\\.\\w+ <reupload> # generic'
	].join( '\n' ) );
	assert.strictEqual( rules.length, 3 );
	assert.ok( lib.blacklistedName( 'A soft\u00ADhyphen name.jpg', rules ),
		'Commons refuses this one, asked title by title on 2026-08-27' );
	assert.ok( lib.blacklistedName( 'A zero\u200Bwidth name.jpg', rules ) );
	[ 'Untitled-2.jpg', 'Photo.jpg', 'Image.jpg', 'IMG.jpg' ].forEach( function ( n ) {
		assert.ok( lib.blacklistedName( n, rules ), n + ' is a name Commons refuses' );
	} );
	assert.strictEqual( lib.blacklistedName( 'Rio Orinoco al amanecer.jpg', rules ), null );
} );

t( 'a title is matched the way MediaWiki will have normalised it', function () {
	// A non-breaking space becomes an ordinary one before Commons looks at
	// the title, so a name holding one is NOT refused. A soft hyphen and a
	// zero-width space survive, which is why they are.
	assert.strictEqual( lib.normalisedTitle( 'A\u00A0nbsp  name.jpg' ), 'A nbsp name.jpg' );
	assert.strictEqual( lib.normalisedTitle( 'A_bidi\u202Ename.jpg' ), 'A bidiname.jpg' );
	assert.strictEqual( lib.normalisedTitle( 'A soft\u00ADhyphen.jpg' ), 'A soft\u00ADhyphen.jpg',
		'this one is left where it is, and the blacklist has a rule for it' );
	var rules = lib.parseTitleBlacklist(
		' .*[\\x{00A0}\\x{2000}-\\x{200A}].* <casesensitive> # space-like characters\n' );
	assert.strictEqual( lib.blacklistedName( 'A\u00A0nbsp name.jpg', rules ), null,
		'Commons answered ok for this title' );
} );

t( 'a rule that is not about uploading a file is left out', function () {
	var rules = lib.parseTitleBlacklist( [
		' File:Foo.* <moveonly> # only when moving',
		' File:Bar.* <newaccountonly> # only when registering',
		' File:Baz.* <autoconfirmed> # only for a brand new account',
		' File:Qux.* <reupload> # this one counts'
	].join( '\n' ) );
	assert.strictEqual( rules.length, 1 );
	assert.ok( lib.blacklistedName( 'Qux 1.jpg', rules ) );
	assert.strictEqual( lib.blacklistedName( 'Foo 1.jpg', rules ), null );
} );

t( 'a refused name is told what its own rule is about, not that it is too generic',
	function () {
		// Found 2026-10-16. Every hit said the name was too generic and to
		// describe the picture instead, so a name that described the picture
		// already stayed refused however it was described again. These are
		// real lines of MediaWiki:Titleblacklist, the long ones cut down.
		var rules = lib.parseTitleBlacklist( [
			' .*\\x{00AD}.* <casesensitive|errmsg=titleblacklist-custom-hidden-char> # Soft-hyphen',
			' .*[\\x{2000}-\\x{200B}].* <casesensitive|errmsg=titleblacklist-custom-hidden-char> # NBSP and other unusual spaces',
			' .*[\\x{E000}-\\x{F8FF}\\x{40000}-\\x{10FFFF}].* <casesensitive|errmsg=titleblacklist-custom-hidden-char> # Private Use Area',
			' File:DSC.[\\d\\s]+\\.JPG  <reupload|errmsg=titleblacklist-custom-filename>  # (Nikon, Fuji, Polaroid)',
			' File:\\d+px-.* <reupload|casesensitive|errmsg=titleblacklist-custom-thumbnail>',
			' File:.*(\\,|\\.)(a?png|jp[egs]g?)(\\ |\\,)?\\.(a?png|jp[egs]g?) <reupload | errmsg=titleblacklist-custom-double-extension>',
			' File:.*\'{2,}.* <reupload|errmsg=titleblacklist-custom-double-apostrophe>',
			' File:.*\\s(\\,|\\.)(a?png|jp[egs]g?) <reupload | errmsg=titleblacklist-custom-space>',
			' .*출장.*'
		].join( '\n' ) );
		assert.deepStrictEqual( rules.map( function ( rule ) {
			return rule.errmsg;
		} ), [ 'titleblacklist-custom-hidden-char', 'titleblacklist-custom-hidden-char',
			'titleblacklist-custom-hidden-char', 'titleblacklist-custom-filename',
			'titleblacklist-custom-thumbnail', 'titleblacklist-custom-double-extension',
			'titleblacklist-custom-double-apostrophe', 'titleblacklist-custom-space', '' ],
		'the message each rule names is kept, with spaces around the bar or not' );
		function said( name ) {
			var text = lib.blacklistedName( name, rules );
			assert.ok( text, name + ' is refused' );
			assert.ok( !/too generic|Describe what the picture/.test( text ),
				'THE BUG: ' + name + ' -> ' + text );
			return text;
		}
		// A hidden character is named, and where it is, because the box
		// cannot show it.
		var soft = said( 'Plaza Bol\u00ADivar de Caracas.jpg' );
		assert.ok( /\(Soft-hyphen\), because it holds a character that Commons does not allow in names, U\+00AD, right after "Plaza Bol"/
			.test( soft ), soft );
		assert.ok( /U\+200B, right after "A zero"/.test( said( 'A zero\u200Bwidth name.jpg' ) ) );
		assert.ok( /U\+200B, at its very start/.test( said( '\u200BLeading space.jpg' ) ) );
		assert.ok( /U\+F0000, right after "Emoji "/.test( said( 'Emoji \uDB80\uDC00 plane.jpg' ) ),
			'a character outside the first plane is named by its own code point' );
		// Only the twenty characters in front of it, counted whole, here an
		// emoji and nineteen letters.
		var smiley = '\uD83D\uDE00abcdefghijklmnopqrs';
		assert.ok( said( 'Long ' + smiley + '\u00AD name.jpg' )
			.indexOf( 'right after "' + smiley + '"' ) !== -1, 'and no emoji is cut in half' );
		assert.ok( /800px-/.test( said( '800px-Plaza Bolivar de Caracas.jpg' ) ) );
		assert.ok( /two file extensions/.test( said( 'Plaza Bolivar de Caracas.jpg.png' ) ) );
		assert.ok( /two apostrophes in a row/.test(
			said( 'Plaza O\'\'Higgins en Santiago.jpg' ) ) );
		assert.ok( /space just before the extension/.test( said( 'Plaza Bolivar .jpg' ) ) );
		// No message of its own, here the Korean for a business trip, kept out
		// against spam. The entry is what shows which word it caught.
		assert.ok( said( 'Busan 출장 Haeundae.jpg' )
			.indexOf( 'the entry ".*출장.*"' ) !== -1 );
		assert.ok( /an entry of the wiki's title blacklist/.test( lib.blacklistedName(
			'Anything.jpg', [ { re: /^File:Anything\.jpg$/, comment: '' } ] ) ),
		'and a rule with no pattern kept says so without one' );
		assert.strictEqual( lib.blacklistedName( 'DSC_0042.JPG', rules ),
			'Commons refuses this name: it is a name the wiki blacklists as too ' +
			'generic (Nikon, Fuji, Polaroid). Describe what the picture shows instead.',
			'a camera default keeps the sentence written for it' );
		// The key of the SVG renditions is written with capitals on the wiki.
		// Its rule needs a regular expression feature this engine lacks, so it
		// is built here.
		assert.ok( /original SVG/.test( lib.blacklistedName( '800px-Flag.svg.png', [ {
			re: /^File:\d+px-.*\.svg\.png$/, comment: '',
			errmsg: 'titleblacklist-custom-SVG-thumbnail' } ] ) ) );
		// The same keys come back from the server inside the brackets.
		var thumb = lib.uploadErrorText( 'titleblacklist-forbidden',
			{ error: { info: '⧼titleblacklist-custom-thumbnail⧽' } } );
		assert.ok( /800px-/.test( thumb ) && /Then press Retry\.$/.test( thumb ) &&
			!/too generic/.test( thumb ), thumb );
		assert.ok( /original SVG/.test( lib.uploadErrorText( 'titleblacklist-forbidden',
			{ error: { info: '⧼titleblacklist-custom-SVG-thumbnail⧽' } } ) ),
		'whatever the case of the key' );
		assert.ok( /too generic/.test( lib.uploadErrorText( 'titleblacklist-forbidden',
			{ error: { info: '⧼titleblacklist-custom-filename⧽' } } ) ) );
		assert.ok( /too generic/.test( lib.uploadErrorText( 'titleblacklist-forbidden' ) ),
			'and the bare code still reads as a sentence' );
	} );

t( 'a file being published cannot be edited, one being uploaded can', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'Row.prototype.applyVisibility' ),
		source.indexOf( 'Row.prototype.refreshStatus' ) );
	assert.ok( /state === STATES\.PUBLISHING/.test( fn ) &&
		!/STATES\.UPLOADING/.test( fn ),
		'the page text is what has been sent, not the bytes: uploading stays open' );
	assert.ok( /inert/.test( fn ), 'and the keyboard has to be shut out too' );
} );

t( 'a form open when its file is published can be folded, and not typed into',
	function () {
		// Found 2026-10-23. A row left open while its file was published took
		// typing again the moment it was, since only PUBLISHING sealed it,
		// and what was typed was saved on the file and copied from it. The
		// button that folds a form was taken off every published row, so the
		// form stayed open for as long as the row was listed. Run, with the
		// row's own lines cut out of the script and stand-ins for the rest.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		function cut( from, to ) {
			var a = source.indexOf( from ),
				b = source.indexOf( to, a );
			assert.ok( a !== -1 && b > a, 'could not cut ' + from );
			return source.slice( a, b );
		}
		// A part of the form, as much of one as these lines use.
		function part() {
			var el = { 0: { inert: false }, sealed: false, shown: true };
			el.toggleClass = function ( name, on ) {
				if ( name === 'cbu-sealed' ) {
					el.sealed = !!on;
				}
				return el;
			};
			el.toggle = function ( on ) {
				el.shown = !!on;
				return el;
			};
			return el;
		}
		function Button() {
			var button = { shown: true, handlers: [] };
			button.on = function ( name, fn ) {
				button.handlers.push( fn );
			};
			button.toggle = function ( on ) {
				button.shown = !!on;
			};
			button.press = function () {
				button.handlers.forEach( function ( fn ) {
					fn();
				} );
			};
			return button;
		}
		var swept = 0,
			Row = new Function( 'STATES', 'OO', 'HTMLElement', 'tidySoon', 'part', [
				// Before the settings have come, which is the harder case.
				'var settings = null;',
				'function Row( job ) {',
				'    var row = this;',
				'    this.job = job;',
				'    this.built = true;',
				'    this.body = { $element: part() };',
				'    this.tabs = { $element: part() };',
				'    this.fieldset = { $element: part() };',
				'    this.$moreBox = part();',
				'    this.codePanel = { $element: part() };',
				cut( '\t\tthis.toggle = new OO.ui.ButtonWidget( {',
					'\t\t// Sitting between "edit" and "remove"' ),
				'}',
				cut( '\tRow.prototype.applyVisibility = function () {',
					'\tRow.prototype.refreshPresetTag = function () {' ),
				cut( '\tRow.prototype.setExpanded = function ( expanded ) {',
					'\tRow.prototype.buildForm = function () {' ),
				// Of a redraw, the button and the seal.
				'Row.prototype.refreshStatus = function () {',
				'    var job = this.job;',
				cut( '\t\tthis.toggle.toggle(', '\t\tthis.locate.toggle(' ),
				'    this.applyVisibility();',
				'};',
				'return Row;'
			].join( '\n' ) )( lib.STATES, { ui: { ButtonWidget: Button } },
				{ prototype: { inert: false } }, function () {
					swept++;
				}, part );
		// Whether each part that writes to the file is shut, as a pointer and
		// as a keyboard see it.
		function shut( row ) {
			return [ row.tabs.$element, row.fieldset.$element, row.$moreBox,
				row.codePanel.$element ].map( function ( $part ) {
				return $part.sealed && $part[ 0 ].inert;
			} );
		}

		var never = new Row( { state: lib.STATES.DONE } );
		never.refreshStatus();
		assert.strictEqual( never.toggle.shown, false,
			'a published file that was not open is not opened' );

		var job = { state: lib.STATES.NEW },
			row = new Row( job );
		row.toggle.press();
		job.state = lib.STATES.PUBLISHING;
		row.refreshStatus();
		job.state = lib.STATES.DONE;
		row.refreshStatus();
		assert.deepStrictEqual( shut( row ), [ true, true, true, true ],
			'THE BUG: every field took typing again once the file was published' );
		assert.deepStrictEqual( [ row.body.$element.sealed, row.body.$element[ 0 ].inert ],
			[ false, false ],
			'but not the whole body, which holds the nearby list whose buttons work now' );
		assert.strictEqual( row.toggle.shown, true,
			'THE BUG: the one button that folds the form was taken away' );
		row.toggle.press();
		assert.deepStrictEqual( [ row.expanded, row.body.$element.shown, row.toggle.shown,
			swept ], [ false, false, false, 1 ],
		'folded, it is not opened again, and the sweep is told it may take the row' );

		// Sending ahead of time needs the form open while the bytes go.
		[ 'new', 'uploading', 'stashed', 'error' ].forEach( function ( state ) {
			var open = new Row( { state: state } );
			open.refreshStatus();
			var offered = open.toggle.shown;
			open.toggle.press();
			open.refreshStatus();
			assert.deepStrictEqual( [ offered, shut( open ) ],
				[ true, [ false, false, false, false ] ],
				state + ' can still be opened and typed into' );
			open.toggle.press();
		} );
		assert.strictEqual( swept, 1, 'and folding a file not published tells the sweep nothing' );
	} );

t( 'being sent ahead of time is not something a database remembers', function () {
	// It was stored on the job, so a reload brought back a file that claimed
	// for ever to be uploading, next to the error that had really stopped it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( !/job\.prestashing = /.test( source ),
		'the flag must not live on the record that gets saved' );
	assert.ok( /prestashing\[ job\.id \] = true/.test( source ) );
	assert.ok( /delete job\.prestashing/.test( source ),
		'and the ones already written are cleaned up on load' );
} );

t( 'a stopped file always says what stopped it', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /else if \( job\.state === STATES\.ERROR \)[\s\S]{0,220}no longer recorded/
		.test( source ),
		'"needs attention" with an empty note tells the user nothing' );
	// And the reason it went empty: a rename cleared the error but left the
	// state at ERROR.
	var fn = source.slice( source.indexOf( 'function numberNames' ),
		source.indexOf( 'CopyPanel.prototype.toggle' ) );
	assert.ok( /clearError\( job \)/.test( fn ),
		'a file stopped because of its name is not stopped once it is renamed' );
	// And every other path that forgets the reason goes through the same door.
	var clear = source.slice( source.indexOf( 'function clearError' ),
		source.indexOf( 'function setState' ) );
	assert.ok( /job\.state === STATES\.ERROR[\s\S]{0,120}fullyStashed\( job \)/.test( clear ) );
	assert.ok( ( source.match( /clearError\( job \)/g ) || [] ).length >= 4,
		'the editing paths must not clear the message and leave the state' );
	assert.ok( /kinds\.join\( '; ' \)/.test( source ),
		'the bar has to break the count down into the kinds of attention' );
} );

t( 'an edit that lets a stopped file go redraws its row, and the log says it once',
	function () {
		// Found 2026-10-23. A file an abuse filter had refused over its Source
		// waited in ERROR in a paused queue. Correcting the Source let it go
		// to STASHED, but only a new name redrew the row, so it went on
		// showing "needs attention", the old reason and Retry while the
		// summary counted it as waiting to be published, and the log never
		// said it had moved. The row's handler and clearError() are cut out
		// of the script and run.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		function cut( from, to ) {
			var a = source.indexOf( from ),
				b = source.indexOf( to, a );
			assert.ok( a !== -1 && b > a, 'could not cut ' + from );
			return source.slice( a, b );
		}
		var log = [],
			handlerFor = new Function( 'lib', 'log', [
				'var STATES = lib.STATES, fullyStashed = lib.fullyStashed;',
				'function logEvent( text, facts, subject ) { log.push( subject + " " + text ); }',
				'function saveJob() {}',
				'function forgetNameVerdicts() {}',
				'function checkTitles() {}',
				'function refreshCategoriesUsed() {}',
				'function pump() {}',
				cut( '\tfunction clearError( job ) {', '\tfunction setState( job, state ) {' ),
				'return function ( row, job ) {',
				'    var m = job.meta;',
				cut( '\t\tfunction onChange( key, getter ) {',
					'\t\t// The box is being created from m.filename' ),
				'    return onChange;',
				'};'
			].join( '\n' ) )( lib, log );
		// A file stopped after its bytes were all sent, and its row, which
		// notes what each redraw found.
		function stopped( name, warnings ) {
			var job = { id: name, state: lib.STATES.ERROR, filekey: 'K1', offset: 0,
					error: 'The abuse filter refused it', warnings: warnings || null,
					meta: { filename: name, source: 'from the camera' } },
				row = { syncing: false, drawn: [], refreshPreview: function () {} };
			row.refreshStatus = function () {
				row.drawn.push( job.state + ( job.warnings ? ' warned' : '' ) +
					( job.error ? ' stopped' : '' ) );
			};
			return { job: job, row: row, on: handlerFor( row, job ) };
		}

		var file = stopped( 'Bridge.jpg' ),
			typed = '',
			typing = file.on( 'source', function () {
				return typed;
			} );
		typed = 'Own work';
		typing();
		assert.deepStrictEqual( [ file.job.state, file.row.drawn ], [ 'stashed', [ 'stashed' ] ],
			'THE BUG: the row went on saying the file was stopped' );
		assert.deepStrictEqual( log, [ 'Bridge.jpg state stashed' ],
			'THE BUG: and the log never said it had moved' );
		typed = 'Own work, from the camera';
		typing();
		assert.deepStrictEqual( [ file.row.drawn.length, log.length ], [ 1, 1 ],
			'and only once, since the next key finds nothing stopped and neither ' +
			'redraws nor writes' );

		// A new name redraws the row by itself. The redraw for the move comes
		// after the warnings about the old name have gone, never before.
		var renamed = stopped( 'Old.jpg', { exists: 'Old.jpg' } );
		renamed.on( 'filename', function () {
			return 'New.jpg';
		} )();
		assert.ok( renamed.row.drawn.length > 0 && renamed.row.drawn.every( function ( seen ) {
			return seen === 'stashed';
		} ), 'a redraw with the old warnings would offer "Publish anyway", and ' +
			'these saw ' + renamed.row.drawn.join( ', ' ) );
	} );

t( 'the cure for a refused name is offered where the problem is', function () {
	// It used to be a second button on the bar, beside the one that names the
	// ticked files, which ticked the refused ones and opened that same panel.
	// Reported live on 2026-09-29: with files ticked, two buttons side by side,
	// both blue, both an edit icon, both starting with "Name", and one of them
	// naming nothing. It is gone; the cure lives in the shared banner, next to
	// the count of files the cause is holding up.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( !/badNames/.test( source ),
		'nothing is left of the second naming button' );
	assert.ok( /button: 'renameButton'/.test( source ),
		'a refused name, a clash and a taken name all lead to the one panel' );
	assert.ok( !/fix\.fits/.test( source ),
		'and none of them needs a special case any more' );
	// The banner still offers it, and still ticks the files of the cause that
	// was pressed rather than a set of its own.
	var fn = source.slice( source.indexOf( 'var fix = remedyFor( g.key );' ),
		source.indexOf( 'dialog.content.$element.toggleClass' ) );
	assert.ok( /label: fix\.label/.test( fn ) && /Name them from one pattern/.test( source ),
		'the way out is drawn with the words of the remedy' );
	assert.ok( /\.setSelected\( mine\.indexOf\( j \) !== -1 \)/.test( fn ),
		'it ticks exactly the files of that cause' );
	assert.ok( /mw\.notify/.test( fn ),
		'and says so: changing a selection silently is not fair' );
	// And only where the control reads the selection. "Find them in a folder"
	// used to tick the files and open the NAMING panel, saying "type one title
	// for them", so the button promised a folder and asked for a title.
	assert.ok( /if \( fix\.ticks \) \{/.test( fn ),
		'ticking is a property of the remedy, not of every remedy' );
	var rem2 = source.slice( source.indexOf( 'function remedyFor' ),
		source.indexOf( 'How many files each cause is holding up' ) );
	assert.ok( /ticks: true/.test( rem2 ) &&
		!/'unbound'[\s\S]{0,120}ticks/.test( rem2 ),
	'the naming remedies tick, finding a folder does not' );
} );

t( 'the numbering is ticked from the selection, not from a plan made too early', function () {
	// It counted plan().targets at opening, when no Commons file had been read
	// yet, so plan() was still answering for the other mode and the box stayed
	// unticked: the copy went through and the names never changed.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var counting = source.slice( source.indexOf( 'CopyPanel.prototype.labelTargets' ),
		source.indexOf( 'CopyPanel.prototype.plan =' ) );
	assert.ok( /this\.targetsNow\(\)\.filter/.test( counting ) );
	assert.ok( !/this\.plan\(\)\.targets\.filter/.test( counting ) );
	var toggle = source.slice( source.indexOf( 'CopyPanel.prototype.toggle' ),
		source.indexOf( 'CopyPanel.prototype.loadExternal' ) );
	assert.ok( /setSelected\( this\.refusedNames > 0 \)/.test( toggle ),
		'names Commons refuses are the reason to number them' );
	// And the count has to be made before it is read, or opening the panel
	// reads whatever the previous copy left behind.
	assert.ok( toggle.indexOf( 'this.labelTargets()' ) !== -1 &&
		toggle.indexOf( 'this.labelTargets()' ) <
			toggle.indexOf( 'setSelected( this.refusedNames > 0 )' ),
		'counted before it is read' );
	var load = source.slice( source.indexOf( 'CopyPanel.prototype.loadExternal' ),
		source.indexOf( 'CopyPanel.prototype.targetsNow' ) );
	assert.ok( /nameSeries\.setSelected\( true \)/.test( load ),
		'copying from an uploaded file is about its title too, and there is no ' +
			'door left to tick it at' );
} );

t( 'the numbering is ticked from the destination the panel settles on', function () {
	// Found 2026-10-23. Opening counted the refused names over the files below
	// the row, and only then moved to the ticked files when there were none
	// below. So the copy arrow on the last row, with three ticked files whose
	// names Commons refuses, counted nothing, left "Name, numbered" unticked
	// and said nothing about it, and Copy left the three names refused.
	function file( id, refused ) {
		return { id: id, state: lib.STATES.NEW, nameProblem: refused ? 'refused' : null,
			meta: { filename: id + '.jpg', description: 'Museum', lang: 'en',
				descriptions: [ { lang: 'en', text: 'Museum' } ] } };
	}
	var jobs = [ file( 'a', true ), file( 'b', true ), file( 'c', true ), file( 'd' ) ],
		state = { jobs: jobs, ticked: jobs.slice( 0, 3 ), ticks: [ 'description' ],
			realToggle: true },
		h = copyPanelHarness( state );
	function opened( on ) {
		h.panel.toggle( true, on );
		return { onto: h.panel.onto, refused: h.panel.refusedNames,
			ticked: h.panel.nameSeries.isSelected(),
			note: h.panel.nameSeriesField.notices,
			disabled: [ h.panel.ontoBelow.disabled, h.panel.ontoTicked.disabled ] };
	}
	assert.deepStrictEqual( opened( jobs[ 3 ] ), {
		onto: 'ticked', refused: 3, ticked: true,
		note: [ '3 of them have names Commons refuses, which this fixes.' ],
		disabled: [ true, false ]
	}, 'THE BUG: counted over the empty list below, the box stayed unticked' );
	// Opening where the files below hold the refused names is as it was.
	assert.deepStrictEqual( opened( jobs[ 0 ] ), {
		onto: 'below', refused: 2, ticked: true,
		note: [ '2 of them have names Commons refuses, which this fixes.' ],
		disabled: [ false, false ]
	}, 'the files below are still counted when they are the destination' );
	// And with nothing in either destination there is nothing to count.
	state.ticked = [];
	assert.deepStrictEqual( opened( jobs[ 3 ] ), {
		onto: 'ticked', refused: 0, ticked: false, note: [], disabled: [ true, true ]
	}, 'neither destination holds a file, so nothing is ticked' );
} );

t( 'no camera folder is transferred before its names have been checked', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function stashEligible' ),
		source.indexOf( 'function prestashJob' ) );
	assert.ok( /!job\.nameChecked/.test( fn ),
		'the blacklist answer comes from the wiki, so wait for it' );
	assert.ok( /job\.nameChecked = true/.test( source ) &&
		source.indexOf( 'job.nameChecked = true' ) >
			source.indexOf( 'function checkTitles' ),
		'and checkTitles is what says it has arrived' );
	// Both failure paths, not just the publish one: the pre-stash wrote its own
	// message and that is where the raw ⧼titleblacklist-custom-filename⧽ came out.
	var prestash = source.slice( source.indexOf( 'function prestashJob' ),
		source.indexOf( 'function pump()' ) );
	assert.ok( /uploadErrorText\( code, result \)/.test( prestash ) );
	assert.ok( /job\.nameProblem = job\.error/.test( prestash ),
		'a refused name is a problem with the name, not one more upload error' );
} );

var BLACKLIST = { query: { pages: [ { revisions: [ { slots: { main: {
	content: ' File:DSC.[\\d\\s]+\\.JPG <reupload|errmsg=' +
		'titleblacklist-custom-filename> # (Nikon, Fuji)' } } } ] } ] } };

ta( 'a blacklist that did not arrive leaves the names unchecked and is asked for again',
	function () {
		// Found 2026-10-16. One failed request for MediaWiki:Titleblacklist was
		// kept as the answer, an empty list, until the page was reloaded, and
		// every name judged against it was called checked. The pre-stash, which
		// ignores Pause, then sent each DSC_0042.JPG in full and Commons refused
		// it afterwards, the very thing nameChecked was added to prevent.
		var fresh = { id: 'a', state: 'new', meta: { filename: 'DSC_0042.JPG' } },
			restored = { id: 'b', state: 'new', nameChecked: true,
				nameProblem: 'refused when it was last asked',
				meta: { filename: 'DSC_0043.JPG' } },
			list = [ fresh, restored ],
			wiki = nameListsHarness( { siteinfo: [ SITEINFO ],
				blacklist: [ new Error( 'lost' ), new Error( 'lost' ), BLACKLIST ] }, list );
		function waits() {
			return wiki.timers.map( function ( timer ) {
				return timer.ms;
			} );
		}
		// A restored batch and a rename in the same moment.
		wiki.checkTitles( list );
		wiki.checkTitles( [ fresh ] );
		assert.strictEqual( wiki.asked.blacklist, 1, 'one request between them' );
		return settle().then( function () {
			assert.strictEqual( wiki.kept().titleBlacklist, null,
				'THE BUG: the failure was kept as the list' );
			assert.strictEqual( fresh.nameChecked, false,
				'and a name judged against no list was called checked, ' +
				'which is what lets the pre-stash send it' );
			assert.strictEqual( fresh.nameProblem, null,
				'and a list that never came refuses nothing' );
			assert.strictEqual( restored.nameChecked, false );
			assert.strictEqual( restored.nameProblem, 'refused when it was last asked',
				'what was already known about the name is not thrown away' );
			assert.deepStrictEqual( waits(), [ 5000 ],
				'looked at again once, after the wait an upload backs off by' );
			assert.strictEqual( wiki.pumps, 0, 'nothing became ready to send' );
			// Typed while the second look is booked.
			wiki.checkTitles( [ fresh ] );
			return settle();
		} ).then( function () {
			assert.strictEqual( wiki.asked.blacklist, 1,
				'nothing is asked in between, a keystroke at a time' );
			assert.deepStrictEqual( waits(), [ 5000 ] );
			wiki.timers.shift().fn();
			return settle();
		} ).then( function () {
			assert.strictEqual( wiki.asked.blacklist, 2,
				'the failure was not kept, so the booked look asks again' );
			assert.deepStrictEqual( waits(), [ 15000 ],
				'and waits longer while the wiki does not answer' );
			wiki.timers.shift().fn();
			return settle();
		} ).then( function () {
			assert.strictEqual( wiki.asked.blacklist, 3 );
			list.forEach( function ( job ) {
				assert.strictEqual( job.nameChecked, true, job.meta.filename );
				assert.ok( /too generic \(Nikon, Fuji\)/.test( job.nameProblem || '' ),
					job.meta.filename + ' -> ' + job.nameProblem );
			} );
			assert.deepStrictEqual( waits(), [], 'nothing is booked any more' );
			assert.ok( wiki.pumps > 0, 'and the queue is told the names are in, ' +
				'since the answer about the titles may have come first' );
			wiki.checkTitles( [ fresh ] );
			return settle();
		} ).then( function () {
			assert.strictEqual( wiki.asked.blacklist, 3,
				'a list that arrived is kept and not asked for again' );
			// The lists arriving by another way while a look is booked. A check
			// made in between asked for the blacklist again, and that answer
			// lands after the first check has booked its second look.
			var siteinfo = gate(),
				late = gate(),
				one = { id: 'c', state: 'new', meta: { filename: 'DSC_0044.JPG' } },
				two = { id: 'd', state: 'new', meta: { filename: 'DSC_0045.JPG' } },
				both = [ one ],
				race = nameListsHarness( { siteinfo: [ siteinfo ],
					blacklist: [ new Error( 'lost' ), late ] }, both );
			race.checkTitles( [ one ] );
			return settle().then( function () {
				both.push( two );
				race.checkTitles( [ two ] );
				siteinfo.open( SITEINFO );
				return settle();
			} ).then( function () {
				assert.strictEqual( race.asked.siteinfo, 1 );
				assert.strictEqual( race.asked.blacklist, 2 );
				assert.strictEqual( one.nameChecked, false );
				assert.strictEqual( race.timers.length, 1, 'a second look is booked' );
				late.open( BLACKLIST );
				return settle();
			} ).then( function () {
				assert.strictEqual( race.timers.length, 0, 'and taken at once' );
				[ one, two ].forEach( function ( job ) {
					assert.strictEqual( job.nameChecked, true, job.meta.filename );
					assert.ok( /too generic/.test( job.nameProblem || '' ),
						job.meta.filename + ' -> ' + job.nameProblem );
				} );
			} );
		} );
	} );

ta( 'a name is not called checked while the file types Commons takes have not arrived',
	function () {
		// The other list a name waits for. In the group above siteinfo always
		// answers, so a check that waited for the blacklist alone passed it.
		// Found 2026-10-17 by mutation. Without this half, a raw file picked
		// while siteinfo was failing would be judged against no list of types,
		// called checked, never looked at again, and sent ahead of time for
		// Commons to refuse.
		var raw = { id: 'r', state: 'new', meta: { filename: 'Holiday 0001.cr2' } },
			list = [ raw ],
			wiki = nameListsHarness( { siteinfo: [ new Error( 'lost' ), SITEINFO ],
				blacklist: [ BLACKLIST ] }, list );
		wiki.checkTitles( list );
		return settle().then( function () {
			assert.ok( wiki.kept().titleBlacklist && !wiki.kept().siteLimits,
				'the blacklist arrived and the file types did not' );
			assert.strictEqual( raw.nameChecked, false,
				'THE BUG: a name judged against no list of types was called checked' );
			assert.deepStrictEqual( wiki.timers.map( function ( timer ) {
				return timer.ms;
			} ), [ 5000 ], 'so it is looked at again' );
			assert.strictEqual( wiki.pumps, 0, 'and nothing became ready to send' );
			wiki.timers.shift().fn();
			return settle();
		} ).then( function () {
			assert.strictEqual( wiki.asked.siteinfo, 2, 'the types are asked for again' );
			assert.strictEqual( wiki.asked.blacklist, 1, 'and the list that came is not' );
			assert.strictEqual( raw.nameChecked, true, 'both lists are in, so it is checked' );
			assert.ok( /does not accept \.cr2/.test( raw.nameProblem || '' ),
				'and the raw file is refused before a byte of it moves (' + raw.nameProblem + ')' );
			assert.strictEqual( wiki.timers.length, 0, 'nothing is booked any more' );
		} );
	} );

t( 'the blacklist answer is turned into words', function () {
	var text = lib.uploadErrorText( 'titleblacklist-forbidden',
		{ error: { info: '⧼titleblacklist-custom-filename⧽' } } );
	assert.ok( /file name/.test( text ) && !/⧼/.test( text ),
		'a raw message key tells the user nothing' );
	assert.strictEqual( lib.uploadErrorText( 'ratelimited', { error: { info: 'slow down' } } ),
		'ratelimited: slow down', 'every other code is passed through as it comes' );
} );

t( 'a numbered series is built from the name, not on top of it', function () {
	assert.strictEqual( lib.seriesBase( 'Museo Alejandro Otero.jpg' ),
		'Museo Alejandro Otero' );
	assert.strictEqual( lib.seriesBase( 'Museo Alejandro Otero 03.jpg' ),
		'Museo Alejandro Otero', 'applying it twice must not give "Otero 03 04"' );
	assert.strictEqual( lib.seriesBase( '01.jpg' ), '01',
		'a name that is only a number keeps it: there is nothing else left' );
	assert.strictEqual(
		lib.nameFromPattern( lib.seriesBase( 'Museo 3.jpg' ), 0, 12, 'jpg' ),
		'Museo 01.jpg', 'the counter is padded to the width of the batch' );
} );

t( 'a date or a year at the end of a name is not taken for a counter', function () {
	// Found 2026-10-23. "Name, numbered" took the digits at the end of a name
	// for its counter, so "1220 Wien, OeBB CityShuttle 2023-12-14.jpg", the
	// naming of the user who asked for the numbering, came out as "... 2023-12
	// 01.jpg" for the file and the whole series, every one a day short, and
	// "Caracas 2019" as "Caracas 0001". The base, the width kept and the
	// number carried on from must all agree on what the counter is.
	[
		[ '1220 Wien, OeBB CityShuttle 2023-12-14.jpg',
			'1220 Wien, OeBB CityShuttle 2023-12-14', 0, 0 ],
		[ 'Wien Hauptbahnhof 2023-12.jpg', 'Wien Hauptbahnhof 2023-12', 0, 0 ],
		[ 'Museo de Arte Contemporaneo de Caracas 2019.jpg',
			'Museo de Arte Contemporaneo de Caracas 2019', 0, 0 ],
		[ 'Fiesta 14-12-2023.jpg', 'Fiesta 14-12-2023', 0, 0 ],
		// What the rename panel makes of its own example, "Wien ## 2023-12-14".
		[ 'Wien 01 2023-12-14.jpg', 'Wien 01 2023-12-14', 0, 0 ],
		// A counter after a date or a year still comes off, and only it.
		[ 'Wien 2023-12-14 03.jpg', 'Wien 2023-12-14', 2, 3 ],
		[ 'Wien 2023-12-14_07.jpg', 'Wien 2023-12-14', 2, 7 ],
		[ 'Caracas 2019 03.jpg', 'Caracas 2019', 2, 3 ],
		// The year is read narrowly, from 1800 to 2099 and after a separator.
		[ 'Bahnhof 1220.jpg', 'Bahnhof', 4, 1220 ],
		[ 'Wien2019.jpg', 'Wien', 4, 2019 ],
		[ 'Caracas 2019-13.jpg', 'Caracas 2019', 2, 13 ],
		// And what already held still holds.
		[ 'Museo Alejandro Otero 03.jpg', 'Museo Alejandro Otero', 2, 3 ],
		[ 'Museo Alejandro Otero.jpg', 'Museo Alejandro Otero', 0, 0 ],
		[ '01.jpg', '01', 0, 0 ],
		[ '2019.jpg', '2019', 0, 0 ]
	].forEach( function ( c ) {
		assert.deepStrictEqual(
			[ lib.seriesBase( c[ 0 ] ), lib.seriesWidth( c[ 0 ] ), lib.seriesNumber( c[ 0 ] ) ],
			[ c[ 1 ], c[ 2 ], c[ 3 ] ], c[ 0 ] );
	} );

	// Through the copy panel, from a page read on Commons. The notice used to
	// name the series with "File:" in front of it.
	var a = { id: 'a', state: lib.STATES.NEW, meta: { filename: 'DSC 0042.jpg' } },
		z = { id: 'z', state: lib.STATES.NEW, meta: { filename: 'DSC 0043.jpg' } },
		state = { jobs: [ a, z ], ticks: [ 'categories' ] },
		h = copyPanelHarness( state );
	h.panel.down = a;
	h.panel.external = { title: 'File:Wien Hauptbahnhof 2023-12-14.jpg',
		meta: { categories: [ 'Wien Hauptbahnhof' ] } };
	h.panel.nameSeries.setSelected( true );
	h.panel.run();
	assert.deepStrictEqual( [ a.meta.filename, z.meta.filename, state.notices[ 0 ].text ],
		[ 'Wien Hauptbahnhof 2023-12-14 1.jpg', 'Wien Hauptbahnhof 2023-12-14 2.jpg',
			'Copied 1 field to 2 files. Numbered 2 files after ' +
				'"Wien Hauptbahnhof 2023-12-14". ' ],
	'THE BUG: the files came out a day short, as "... 2023-12 01.jpg", and ' +
		'the notice said "File:"' );
} );


t( 'bytes read back out of storage reach the row that was waiting', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function restoreBytes(' ),
		source.indexOf( 'function byteRoom(' ) );
	assert.ok( /rows\[ job\.id \]\.refreshStatus\(\)/.test( fn ),
		'init() draws the rows BEFORE this resolves, so the row has to be told' );
	assert.ok( /pump\(\)/.test( fn ), 'a restored file may be ready to upload' );
} );

t( 'the bytes go up before the file has been described', function () {
	// The practice every resumable uploader agrees on: send early, so a reload
	// cannot cost the transfer. Publishing still needs everything it needed.
	var job = { id: 'a', state: 'new', meta: { filename: 'A.jpg', categories: [] } };
	assert.strictEqual( lib.stashEligible( job ), false, 'no bytes bound yet' );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function stashEligible' ),
		source.indexOf( 'function prestashJob' ) );
	assert.ok( !/hasDescription|licenseWikitext/.test( fn ),
		'neither a description nor a licence has anything to do with the bytes' );
	assert.ok( /job\.state !== STATES\.NEW \|\| fullyStashed\( job \)/.test( fn ),
		'never twice, and never over something in flight' );
	var worker = source.slice( source.indexOf( 'function prestashJob' ),
		source.indexOf( 'function pump' ) );
	assert.ok( !/publish\(/.test( worker ),
		'sending ahead of time must never put anything on Commons' );
	assert.ok( /setState\( job, STATES\.STASHED \)/.test( worker ),
		'it stops at the stash' );
	var pump = source.slice( source.indexOf( 'function pump()' ),
		source.indexOf( 'function updateTitle' ) );
	assert.ok( pump.indexOf( 'jobs.filter( ready )' ) < pump.indexOf( 'nextPrestash()' ),
		'a file that can be finished must not wait behind one sent ahead' );
} );

t( 'nothing is sent ahead of time before the settings say whether to', function () {
	// Found 2026-10-16. The kept bytes come back out of storage before the
	// settings page answers, and with no settings yet prestashWanted() said
	// yes, so every reload sent up to three files for somebody who had
	// switched sending ahead off. runPump() stands in its own prestashWanted,
	// so no test of the queue could see it. These run the real ones.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var wanted = cut( '\tfunction prestashWanted() {',
		'\t/**\n\t * Whether this file\'s bytes could usefully be sent right now.' );
	// The gate the queue asks before it sends anything ahead of time.
	var gate = new Function( 'lib', [
		'var settings = null, sessionLost = false, upgradedElsewhere = false,',
		'	STATES = lib.STATES, SETTLE_MS = 6000, blobs = { a: {} }, prestashing = {},',
		'	fullyStashed = lib.fullyStashed;',
		'function exifCoordEdits() { return false; }',
		wanted,
		cut( '\tfunction stashEligible( job ) {', '\t/**\n\t * Send one file to the stash' ),
		'return { use: function ( value ) { settings = value; },',
		'	eligible: stashEligible };'
	].join( '\n' ) )( lib );
	// Kept in the browser since yesterday, bound, its name checked, not sent.
	var job = { id: 'a', state: 'new', nameChecked: true, meta: { filename: 'A.jpg' } };
	assert.strictEqual( gate.eligible( job ), false, 'not while the settings are on their way' );
	gate.use( { prestash: false } );
	assert.strictEqual( gate.eligible( job ), false, 'nor once they say no' );
	// A settings page that does not exist yet reads as the defaults.
	gate.use( lib.parseSettings( '{}' ) );
	assert.strictEqual( gate.eligible( job ), true,
		'and the moment they say yes, which is what they say by default' );

	// So the queue has to be looked at again once they are in, or the files
	// restored at start-up wait for something else to wake it.
	var calls = [];
	function now( value ) {
		return { then: function ( done ) {
			var next = done( value );
			return next && next.then ? next : now( next );
		} };
	}
	new Function( 'calls', 'now', [
		'var dialog = null, settings = null, jobs = [], rows = {}, defaults = {},',
		'	document = {}, heldFiles = null;',
		// Files added before the Default preset is in wait for it. Since
		// 2026-10-23, see the test on adding files before it is read.
		"function addHeldFiles() { calls.push( heldFiles ? 'files let in' : 'nothing held' ); }",
		'function $() {',
		'	var self = { text: function () { return self; },',
		'		empty: function () { return self; }, append: function () { return self; } };',
		'	return self;',
		'}',
		'$.extend = function ( into ) { return into; };',
		'function buildWorkspace() { return { content: { $element: {} } }; }',
		'function updateFolderBar() {}',
		'function loadSettings() { settings = { prestash: true }; return now( settings ); }',
		'function settleDefaultLanguage() {}',
		'function refreshLicenseOptions() {}',
		"function applySettings() { calls.push( 'applied' ); }",
		"function pump() { calls.push( settings ? 'pumped' : 'pumped too early' ); }",
		'function loadPresets() { return now(); }',
		'function appendRow() {}',
		'function updateSummary() {}',
		cut( '\tfunction mountWorkspace() {',
			'\t/** Everywhere else, the entry points are ordinary links to that page. */' ),
		'mountWorkspace();'
	].join( '\n' ) )( calls, now );
	assert.deepStrictEqual( calls, [ 'applied', 'pumped', 'files let in' ],
		'once the settings are applied, the queue is pumped, and the files ' +
		'added meanwhile go in once the presets have been read' );

	// And the one header a session gets is not written from the defaults,
	// where it would now say that sending ahead of time is off.
	var lines = [];
	var header = new Function( 'lines', [
		"var settings = null, logHeaderWritten = false, SCRIPT_VERSION = 'dev',",
		"	CONCURRENCY = 3, keepBytesWanted = true, navigator = { userAgent: '' };",
		"var mw = { config: { get: function () { return 'Someone'; } } };",
		"function humanBytes( n ) { return n + 'B'; }",
		'function chunkBytes() { return 1; }',
		'function orderWanted() { return true; }',
		'function logEvent( text, facts ) {',
		"	lines.push( text + ' prestash=' + facts.prestash );",
		'}',
		wanted,
		cut( '\tfunction logHeader() {',
			'\t/**\n\t * Forget why a file stopped, and stop treating it as stopped.' ),
		'return { use: function ( value ) { settings = value; }, write: logHeader };'
	].join( '\n' ) )( lines );
	header.write();
	assert.deepStrictEqual( lines, [], 'nothing while the settings are on their way' );
	header.use( lib.parseSettings( '{}' ) );
	header.write();
	header.write();
	assert.deepStrictEqual( lines, [ 'session prestash=on' ],
		'and then once, saying what the run really is' );
} );

t( 'a file already in the stash is never asked for again', function () {
	var stashed = { id: 'a', state: 'stashed', size: 100, offset: 0,
		filekey: 'k', meta: { filename: 'A.jpg', categories: [ 'X' ],
			descriptions: [ { lang: 'en', text: 'A' } ], license: 'self|cc-by-sa-4.0' } };
	assert.ok( lib.fullyStashed( stashed ), 'every byte of it is on the server' );
	var report = lib.validateBatch( [ stashed ], {} );
	assert.deepStrictEqual( report.notLoaded, [],
		'publishing needs the filekey, not the file' );
	// A checkpoint mid-transfer: the filekey exists but the offset says how
	// much of the file still has to be read from disk.
	var half = Object.assign( {}, stashed, { offset: 40 } );
	assert.deepStrictEqual( lib.validateBatch( [ half ], {} ).notLoaded, [ half ],
		'half a transfer still needs the bytes' );
} );


t( 'a template name is looked up in the form MediaWiki uses', function () {
	assert.strictEqual( lib.templateKey( 'art photo' ), 'Art photo',
		'the first letter of a title is case-insensitive' );
	assert.strictEqual( lib.templateKey( 'Art_photo' ), 'Art photo',
		'an underscore is a space' );
	assert.strictEqual( lib.templateKey( '  ' ), '' );
} );

t( 'a file whose template does not exist is held back by the check', function () {
	var job = { state: 'new', templateMissing: true, meta: { filename: 'A.jpg',
		descriptions: [ { lang: 'en', text: 'A' } ], license: 'self|cc-by-sa-4.0',
		categories: [ 'X' ] } };
	var report = lib.validateBatch( [ job ], { } );
	assert.deepStrictEqual( report.missingTemplate, [ job ] );
	assert.ok( /template that does not exist/.test( lib.describeReport( report ) ) );
} );

t( 'a hand-written page is never judged on a template it does not use', function () {
	var job = { state: 'new', templateMissing: true,
		meta: { raw: '{{Whatever}}', filename: 'A.jpg', categories: [ 'X' ] } };
	var report = lib.validateBatch( [ job ], {} );
	assert.deepStrictEqual( report.noDescription, [], 'raw wikitext IS the page' );
	assert.deepStrictEqual( report.missingTemplate, [],
		'nor on a template field it is not using' );
} );


t( 'a template parameter is a field only when it carries a value', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// The end anchor names the LINE that builds the box, not the identifier:
	// "this.$moreBox" also appears in applyVisibility, which sits earlier in
	// the file, so the slice silently became empty when that was added.
	var form = source.slice( source.indexOf( 'this.addParamField = function' ),
		source.indexOf( "this.$moreBox = $( '<div>' )" ) );
	assert.ok( form.length > 200, 'the slice must still hold the form' );
	assert.ok( /Object\.keys\( m\.params \|\| \{\} \)\.forEach/.test( form ),
		'the fields shown are the parameters the file has' );
	assert.ok( !/spec\.tail \|\| \[\] \)\.forEach\( function \( param \) \{\s*row\.addParamField/
		.test( form ), 'a template\'s other parameters are not empty boxes' );
	assert.ok( /row\.paramDocs = docs\.map/.test( form ),
		'TemplateData suggests names in the add box instead of filling the form' );
	assert.ok( /!row\.paramWidgets\[ doc\.name \] && !core\[ doc\.name\.toLowerCase\(\) \]/
		.test( form ),
		'a parameter that is already a field is not offered as one to add' );
	assert.ok( /function paramTaken/.test( form ) && /focus\(\)/.test( form ),
		'typing one anyway says where it already is instead of adding it twice' );
	// The wikitext still carries the empty ones: that is how a Commons file
	// page is written, and dropping them would rewrite every page this tool
	// has produced.
	var page = lib.buildWikitext( { meta: { template: 'Information',
		descriptions: [ { lang: 'en', text: 'A' } ], license: 'self|cc-by-sa-4.0',
		categories: [] } } );
	assert.ok( page.indexOf( '|permission=' ) !== -1 );
} );


t( 'a date Commons can read passes, and an ambiguous one is answered', function () {
	[ '', '2019-07', '2019-07-04', '2019-07-04 10:22:31',
		'{{other date|circa|1930}}' ].forEach( function ( value ) {
		assert.strictEqual( lib.dateProblem( value ), null, value + ' is a date' );
	} );
	// A bare year passes too. It carries a notice about what it will mean, and
	// a notice is not a refusal.
	assert.strictEqual( lib.dateProblem( '2019' ).hard, false );
	assert.ok( /two different days/.test( lib.dateProblem( '04/07/2019' ).message ),
		'the reason has to be the ambiguity, not "invalid input"' );
	assert.ok( /other date/.test( lib.dateProblem( 'circa 1930' ).message ),
		'a vague date is told which template says vague' );
} );

t( 'a note may follow the date, and an ambiguous date still may not', function () {
	// Huntster asked for "2026-07-10 (released)" in August and it was answered
	// as done, but two separate things refused it: this check wanted the whole
	// value to be a date, and restrictDateInput deleted the letters as they
	// were typed. The rule is about ambiguity, not about the shape of the whole
	// string, so an unambiguous date at the front now settles it.
	assert.strictEqual( lib.dateProblem( '2026-07-10 (released)' ), null );
	assert.strictEqual( lib.dateProblem( '2019-07-04 (from a negative)' ), null );
	assert.strictEqual( lib.dateProblem( '2019-07-04 08:30:00 (camera clock)' ), null );
	// and the thing worth refusing is still refused, for the same reason
	assert.strictEqual( lib.dateProblem( '04/07/2019' ).hard, true );
	assert.strictEqual( lib.dateProblem( '20190704' ).hard, true,
		'eight digits are a date to a machine and a puzzle to a reader' );
	assert.strictEqual( lib.dateProblem( 'circa 1930' ).hard, true,
		'with no date at the front there is nothing to attach a note to' );
} );

t( 'the box stops deleting a note as it is typed', function () {
	// The calendar handler goes out of its way to keep whatever follows the
	// day, and the input filter was deleting it a moment earlier.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var at = source.indexOf( 'function restrictDateInput' );
	var fn = source.slice( at, source.indexOf( '\n\t}', at ) );
	assert.ok( /!DATE_HEAD_RE\.test\( text \)/.test( fn ),
		'a value that starts with a date nobody can misread is left alone' );
	assert.ok( /DATE_HEAD_RE/.test( source.slice( 0, source.indexOf( 'function dateProblem' ) ) ),
		'one expression, shared, so the filter and the check cannot drift apart' );
} );

/*
 * restrictDateInput(), run rather than read.
 *
 * Both of the ways it went wrong were about events. A value written by code
 * was filtered as if it had been typed, and a box that was only entered and
 * left was treated as edited. A grep sees neither, so the real function is
 * cut out of the source and driven through a stand-in that keeps the order
 * OOUI 0.54.2 keeps, the version Commons served on 2026-10-16. setValue emits
 * change at once and only when the value differs, and the widget's own
 * handler for an edit, bound in its constructor before anything else, reads
 * the box back AT ONCE and then again a tick later (InputWidget#onEdit, since
 * OOUI 0.48.2). A first version of this stand-in only read it a tick later,
 * and a fix that leaned on that order passed here while it let typed dates
 * nobody may type straight through on Commons.
 */
function dateBox( given ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// Each piece ends where it ends, so moving a neighbour does not break it.
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b + to.length );
	}
	var state = { notices: [], saved: [], syncing: false },
		dom = String( given || '' ),
		ticks = [],
		domListeners = {},
		changeListeners = [];
	function fire( name ) {
		( domListeners[ name ] || [] ).slice().forEach( function ( fn ) {
			fn( { type: name } );
		} );
	}
	function settle() {
		while ( ticks.length ) {
			ticks.shift()();
		}
	}
	var box = {
		value: dom,
		$input: {
			attr: function () {
				return box.$input;
			},
			val: function ( value ) {
				if ( value === undefined ) {
					return dom;
				}
				dom = String( value );
				return box.$input;
			},
			on: function ( names, fn ) {
				names.split( ' ' ).forEach( function ( name ) {
					( domListeners[ name ] = domListeners[ name ] || [] ).push( fn );
				} );
				return box.$input;
			}
		},
		on: function ( name, fn ) {
			if ( name === 'change' ) {
				changeListeners.push( fn );
			}
			return box;
		},
		getValue: function () {
			return box.value;
		},
		setValue: function ( value ) {
			value = value === undefined || value === null ? '' : String( value );
			dom = value;
			if ( box.value !== value ) {
				box.value = value;
				changeListeners.slice().forEach( function ( fn ) {
					fn( value );
				} );
			}
			return box;
		}
	};
	// What OOUI's InputWidget binds first of all, in its constructor. Any of
	// these reads the box back into the widget at once, and once more in a
	// setTimeout.
	box.$input.on( 'keydown mouseup cut paste change input select', function () {
		box.setValue( dom );
		ticks.push( function () {
			box.setValue( dom );
		} );
	} );
	// The row's onChange, registered before the filter as buildForm does. It
	// is what writes the date into the file, and a sync does not reach it.
	box.on( 'change', function () {
		if ( !state.syncing ) {
			state.saved.push( box.getValue() );
		}
	} );
	new Function( 'state', [
		'var mw = { notify: function ( text ) { state.notices.push( String( text ) ); } };',
		cut( '\tvar DATE_HEAD_RE =', ';\n' ),
		cut( '\tfunction dateProblem( value ) {', '\n\t}\n' ),
		cut( '\tfunction restrictDateInput( input, onSettle, quiet ) {', '\n\t}\n' ),
		'return restrictDateInput;'
	].join( '\n' ) )( state )( box, null, function () {
		// What buildForm hands it: the row says when it is the one writing.
		return state.syncing;
	} );
	state.value = function () {
		return box.getValue();
	};
	state.shown = function () {
		return dom;
	};
	state.focus = function () {
		fire( 'focus' );
	};
	state.blur = function () {
		fire( 'blur' );
	};
	// One key at a time, each at the end of what is already there.
	state.type = function ( text ) {
		text.split( '' ).forEach( function ( key ) {
			fire( 'keydown' );
			dom += key;
			fire( 'input' );
			settle();
		} );
	};
	// Over the whole value, as after selecting all of it.
	state.paste = function ( text ) {
		fire( 'paste' );
		dom = text;
		fire( 'input' );
		settle();
	};
	// syncFields, writing the widget from the metadata under row.syncing.
	state.sync = function ( value ) {
		state.syncing = true;
		try {
			box.setValue( value );
		} finally {
			state.syncing = false;
		}
	};
	return state;
}

t( 'a date the box was given stays as it was until something is typed over it',
	function () {
		// Found 2026-10-16. A date copied from a file on Commons, or brought
		// back from the code tab, in a form nobody may type, 1890s or circa
		// 1930, was emptied and saved as nothing by tabbing through the box.
		// Copied into a row that was already open, it was filtered on its way
		// in, so the box said " 1930" while the file kept and published
		// "circa 1930". The preset editor's date box is the same function.
		[ 'circa 1930', '1890s' ].forEach( function ( given ) {
			var built = dateBox( given );
			built.focus();
			built.blur();
			assert.strictEqual( built.value(), given, 'entered and left, ' + given );
			assert.deepStrictEqual( built.saved, [], 'and nothing is written to the file' );
			assert.deepStrictEqual( built.notices, [], 'and nothing is said' );

			var open = dateBox( '' );
			open.sync( given );
			assert.strictEqual( open.shown(), given,
				'the box shows what the file will publish, ' + given );
			open.focus();
			open.blur();
			assert.strictEqual( open.value(), given, 'and keeps it on the way out' );
		} );
		// What is typed is refused as before, and the refusal goes back to the
		// date the box was given rather than to nothing.
		var edited = dateBox( 'circa 1930' );
		edited.focus();
		edited.paste( '04/07/2019' );
		assert.strictEqual( edited.value(), '04072019', 'the slashes never get in' );
		var said = edited.notices.length;
		edited.blur();
		assert.strictEqual( edited.value(), 'circa 1930' );
		assert.strictEqual( edited.saved[ edited.saved.length - 1 ], 'circa 1930',
			'and the file says what the box says' );
		assert.strictEqual( edited.notices.length, said + 1, 'saying why' );
		var fresh = dateBox( '' );
		fresh.focus();
		fresh.type( '2019-02-30' );
		fresh.blur();
		assert.notStrictEqual( fresh.value(), '2019-02-30',
			'a typed day that never existed is still taken back' );
		var noted = dateBox( '' );
		noted.focus();
		noted.type( '2019-07-04 (released)' );
		noted.blur();
		assert.strictEqual( noted.value(), '2019-07-04 (released)', 'a note is typed whole' );
		assert.deepStrictEqual( noted.notices, [],
			'and an ordinary date typed key by key is not commented on' );
		// A date written into a row that is already open is what a refusal
		// goes back to, not whatever the box held before it.
		var synced = dateBox( '2019-07-04' );
		synced.sync( 'circa 1930' );
		synced.focus();
		synced.paste( '04/07/2019' );
		synced.blur();
		assert.strictEqual( synced.value(), 'circa 1930' );
		assert.strictEqual( synced.saved[ synced.saved.length - 1 ], 'circa 1930',
			'and the file keeps it too' );
	} );

t( 'a decade typed into the date box is answered with the template for one', function () {
	// Found 2026-10-16. The box offered 1890s as an example, the filter took
	// the s away as it was typed without a word, and the file went out dated
	// 1890, one year, when a decade was meant.
	var problem = lib.dateProblem( '1890s' );
	assert.strictEqual( problem.hard, true, 'published as typed, so refused' );
	assert.ok( problem.message.indexOf( 'other date|decade|1890}}' ) !== -1,
		problem.message );
	assert.ok( lib.dateProblem( '1890s (scan)' ).message.indexOf( 'decade' ) !== -1,
		'a decade with a note after it is still one' );
	[ '1890x', '18905', '1891s', '1890sx', '1890s5' ].forEach( function ( value ) {
		assert.strictEqual( lib.dateProblem( value ).message.indexOf( 'decade' ), -1,
			value + ' is not a decade' );
	} );
	var box = dateBox( '' );
	box.focus();
	box.type( '1890s' );
	assert.strictEqual( box.value(), '1890', 'the s still does not get in' );
	assert.ok( box.notices.some( function ( text ) {
		return text.indexOf( 'other date|decade|1890}}' ) !== -1;
	} ), 'but whoever typed it is told why, and what to write instead' );
	// The placeholder is OOUI configuration, which no harness here builds.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( source.indexOf( 'placeholder: \'2026-07-10 or 2026-07-10 (released)\'' ) !== -1,
		'the row offers only what the box keeps' );
	assert.ok( !/placeholder: '[^']*1890s/.test( source ),
		'and no example the filter would turn into another date' );
} );

t( 'a notice does not paint the field red', function () {
	// setValidityFlag was driven by any problem at all, so a soft notice made
	// the box look like an error. The future-date notice says it is soft on
	// purpose, and a year is a real answer for a scan.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /setValidityFlag\( !\( problem && problem\.hard \) \)/.test( source ),
		'only a refusal marks the value wrong' );
} );

t( 'a bare year is published as a year, and says so', function () {
	var notice = lib.dateProblem( '2019' );
	assert.strictEqual( notice.hard, false, 'a year is a real answer for a scan' );
	assert.ok( /other date\|circa\|2019/.test( notice.message ),
		'and the template for an approximate year is named with the year in it' );
	assert.strictEqual( lib.dateProblem( '2019 (undated print)' ), null,
		'a note already explains the year, so the notice stays quiet' );
	assert.strictEqual( lib.dateProblem( '2019-07' ), null,
		'a month is deliberate about as often as it is vague' );
} );

t( 'a day that never existed is caught, and the box refuses it', function () {
	assert.strictEqual( lib.dateProblem( '2019-02-30' ).hard, true );
	assert.strictEqual( lib.dateProblem( '2019-13-01' ).hard, true );
	assert.strictEqual( lib.dateProblem( '04/07/2019' ).hard, true );
	assert.strictEqual( lib.dateProblem( '2100-01-01' ).hard, false,
		'a date in the future is said out loud but not taken away' );
	assert.strictEqual( lib.dateProblem( '2020-02-29' ), null, '2020 had a 29th' );
} );

t( 'a date in the years 0000 to 0099 is a day like any other', function () {
	// Found 2026-10-16. Date.UTC reads a year below 100 as 1900 plus it, so
	// the round trip came back with another year and every one of these was
	// refused as a day that never existed. Commons shows 0079-08-24 as
	// 24 August 0079, and 0000-06-15 as 15 June 0000.
	assert.strictEqual( lib.dateProblem( '0079-08-24' ), null, 'Pompeii' );
	assert.strictEqual( lib.dateProblem( '0001-01-01' ), null );
	assert.strictEqual( lib.dateProblem( '0099-12-31' ), null );
	assert.strictEqual( lib.dateProblem( '0000-06-15' ), null );
	assert.strictEqual( lib.dateProblem( '0079 (eruption of Vesuvius)' ), null,
		'a note explains the year, so nothing is said, let alone cut mid-word' );
	assert.strictEqual( lib.dateProblem( '0079' ).hard, false,
		'a bare year is a notice there as anywhere' );
	// and in those years the round trip still does its job
	assert.strictEqual( lib.dateProblem( '0079-02-29' ).hard, true, '79 had no 29th' );
	assert.strictEqual( lib.dateProblem( '0080-02-29' ), null, '80 had one' );
} );

t( 'the description a preset carries is the one that gets published', function () {
	var preset = lib.presetFromMeta( 'Museo', { description: 'Obra', lang: 'es' } );
	var meta = { descriptions: [ { lang: 'en', text: '' } ], description: '' };
	lib.applyPreset( meta, preset );
	assert.deepStrictEqual( meta.descriptions, [ { lang: 'es', text: 'Obra' } ],
		'an empty list must not shadow the description the preset wrote' );
	assert.ok( lib.hasDescription( meta ) );
} );

t( 'copying the list back the other way keeps the old pair in step', function () {
	var meta = { descriptions: [ { lang: 'ja', text: '川' } ], description: 'old', lang: 'en' };
	lib.syncDescriptionFields( meta, [ 'descriptions' ] );
	assert.strictEqual( meta.description, '川' );
	assert.strictEqual( meta.lang, 'ja' );
} );

t( 'changing only the language leaves the texts where they are', function () {
	var meta = { descriptions: [ { lang: 'en', text: 'River' },
		{ lang: 'es', text: 'Río' } ], lang: 'fr' };
	lib.syncDescriptionFields( meta, [ 'lang' ] );
	assert.deepStrictEqual( meta.descriptions,
		[ { lang: 'fr', text: 'River' }, { lang: 'es', text: 'Río' } ] );
} );

t( 'the description language is asked once, beside the description', function () {
	// Wilfredor, 2026-09-04: the form asked for it twice, once next to the
	// description text and again under "more". The second one was not merely
	// redundant, it did nothing: descriptionList prefers meta.descriptions, so
	// writing meta.lang on its own changed neither the preview nor the page.
	var meta = { descriptions: [ { lang: 'es', text: 'Un pelicano' } ],
		description: 'Un pelicano', lang: 'es' };
	meta.lang = 'en';                        // what the removed field did
	assert.strictEqual( lib.descriptionWikitext( meta ), '{{es|1=Un pelicano}}',
		'a language written to the old pair alone never reached the page' );
	// It takes the sync to make it real, and that is what the copy-down and
	// the presets do, which is why those keep their own language field.
	lib.syncDescriptionFields( meta, [ 'lang' ] );
	assert.strictEqual( lib.descriptionWikitext( meta ), '{{en|1=Un pelicano}}' );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( source.indexOf( 'this.fLangField' ) === -1,
		'and the row no longer carries a second language field' );
} );

/* ------------------------------------------------- reading a page back in */

t( 'a pipe belongs to the template or link it is inside', function () {
	assert.deepStrictEqual( lib.splitTemplateParts( 'en|1=a{{x|y}}b|2=[[A|B]]' ),
		[ 'en', '1=a{{x|y}}b', '2=[[A|B]]' ] );
} );

t( 'only the templates of the page itself are top level', function () {
	var list = lib.topLevelTemplates( '{{Information|description={{en|1=A}}}}\n{{self}}' );
	assert.deepStrictEqual( list.map( function ( x ) {
		return x.name;
	} ), [ 'Information', 'self' ], '{{en}} is part of a parameter, not of the page' );
} );

t( 'braces inside a tag do not close the template the tag is in', function () {
	// Found 2026-10-16 on File:Perceptron-unit.svg, a quality image whose
	// description ends a formula in a math tag with two closing braces. The
	// brace counter skipped tags only between templates, so inside the
	// description block those two braces closed it early. The date, source
	// and author were never read, the second language and the rest of the
	// block were published after the licence, and nothing was reported lost.
	// Built from pieces like every page in this group, since this file must
	// not carry wikitext that a wiki would act on.
	var O = '{' + '{';
	function math( inner ) {
		return '<' + 'math>' + inner + '<' + '/math>';
	}
	var formula = math( '\\varphi(x) = \\frac{1}{1+e^{-x}}' ),
		page = [ '==' + O + 'int:filedesc}}==', O + 'Information',
			'|description=' + O + 'en|1=The sigmoid ' + formula + '}}',
			O + 'de|1=Die Sigmoidfunktion ' + formula + '}}',
			'|date=2014-07-21', '|source=' + O + 'own}}', '|author=MartinThoma',
			'|permission=', '|other versions=', '}}', '',
			'==' + O + 'int:license-header}}==', O + 'self|cc-zero}}' ].join( '\n' );
	assert.deepStrictEqual( lib.topLevelTemplates( page ).map( function ( x ) {
		return x.name;
	} ), [ 'int:filedesc', 'Information', 'int:license-header', 'self' ],
	'the description block ends where its own braces do' );
	var back = lib.fieldsFromWikitext( page, {} );
	assert.strictEqual( back.meta.date, '2014-07-21' );
	assert.strictEqual( back.meta.source, O + 'own}}' );
	assert.strictEqual( back.meta.author, 'MartinThoma' );
	assert.deepStrictEqual( back.meta.descriptions, [
		{ lang: 'en', text: 'The sigmoid ' + formula },
		{ lang: 'de', text: 'Die Sigmoidfunktion ' + formula } ], 'both languages' );
	assert.strictEqual( back.meta.extra, '', 'and nothing of the block is left over' );
	assert.strictEqual( lib.buildWikitext( { meta: back.meta } ).replace( /\s+$/, '' ), page,
		'so the page comes back as it went in' );
	// The same rule inside a description read on its own, which is the
	// other place this counter runs.
	assert.deepStrictEqual(
		lib.descriptionsFromWikitext( O + 'en|1=' + math( 'e^{x}}' ) + '}}' ),
		[ { lang: 'en', text: math( 'e^{x}}' ) } ], 'one template, not one and a half' );
} );

t( 'a parameter with no name gets the number MediaWiki would give it', function () {
	var params = lib.templateParams( lib.splitTemplateParts( 'self|cc-by-sa-4.0' ).slice( 1 ) );
	assert.deepStrictEqual( params, [ { name: '1', value: 'cc-by-sa-4.0', positional: true } ] );
} );

t( 'the entry point sits beside the upload link, wherever that is', function () {
	// It anchored on #t-upload, the toolbox entry MediaWiki ships by default,
	// and Commons does not use it: its sidebar puts upload-url|uploadbtn in
	// the "participate" block, so the link is #n-uploadbtn inside
	// #p-participate and #t-upload does not exist at all. Checked against the
	// live HTML of Commons on 2026-09-20. The link was therefore appended to
	// the end of the Tools box, nowhere near the thing it was meant to sit
	// beside, which is what he noticed.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var boot = source.slice( source.indexOf( 'function portletOf' ),
		source.indexOf( "'Describe a batch of files first" ) );
	assert.ok( boot.length > 300, 'the slice must still hold it' );
	assert.ok( /getElementById\( 'n-uploadbtn' \)/.test( boot ),
		'the link Commons actually has' );
	assert.ok( /getElementById\( 't-upload' \)/.test( boot ),
		'and the one MediaWiki ships, for a wiki that does use it' );
	// The BOX is found from the link rather than named, so this keeps working
	// if Commons moves the entry again or a skin arranges things differently.
	assert.ok( /at\.id\.indexOf\( 'p-' \) === 0/.test( boot ),
		'the box is whichever one the link is in' );
	assert.ok( /\|\| 'p-tb'/.test( boot ),
		'and the toolbox is the fallback when there is no link to follow' );
	assert.ok( /nextElementSibling/.test( source ) &&
		!/uploadLink \? uploadLink\.nextSibling/.test( source ),
	'inserted after the element, not after whatever whitespace follows it' );

	// Exercised, not just read: the finder walks up to the first box with an
	// id that names a portlet, and gives up rather than guessing.
	var portletOf = new Function( 'node', 'doc', source.slice(
		source.indexOf( 'function portletOf' ),
		source.indexOf( 'var uploadLink =' ) ) + '\nreturn portletOf( node );' );
	var body = {},
		box = { id: 'p-participate', parentNode: body },
		list = { id: '', parentNode: box },
		li = { id: 'n-uploadbtn', parentNode: list };
	global.document = { body: body };
	assert.strictEqual( portletOf( li ), 'p-participate', 'the Commons shape' );
	assert.strictEqual( portletOf( { id: 'x', parentNode: body } ), null,
		'and nothing is invented when there is no portlet above it' );
	delete global.document;
} );

t( 'one problem holding up many files says itself once', function () {
	// Reported 2026-09-20: "sometimes the same error message is shown on a ton
	// of files, which creates visual noise". Nineteen of the twenty one places
	// that write a note on a row produce text identical on every affected row,
	// so a dead session put one sentence on a hundred and forty of them.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );

	// Grouped by CAUSE, read from the job's own state, never from what its row
	// happens to say. Grouping a report on the message is how two different
	// failures end up counted as one.
	var cause = source.slice( source.indexOf( 'function causeOf' ),
		source.indexOf( 'function tallyCauses' ) );
	assert.ok( cause.length > 400, 'the slice must still hold it' );
	[ 'session', 'name', 'clash', 'taken', 'unbound', 'nodesc', 'nolicence' ]
		.forEach( function ( key ) {
			assert.ok( cause.indexOf( "key: '" + key + "'" ) !== -1,
				'grouped on ' + key );
		} );
	assert.ok( !/\$notes|noteLines/.test( cause ),
		'and read from the job, not from the row' );

	// The COLLAPSE is decided on the rendered line, which is exact: a row with
	// something of its own to add is not the same line and keeps its sentence.
	var rowAt = source.indexOf( 'var shared = line && lineCounts' ),
		row = source.slice( rowAt,
			source.indexOf( 'if ( job.deletedBefore ||', rowAt ) );
	assert.ok( row.length > 600 && row.length < 3000,
		'the slice must still hold the rendering and nothing else' );
	assert.ok( /lineCounts\[ line \] >= SHARED_CAUSE_MIN/.test( row ) );
	assert.ok( /SHARED_CAUSE_MIN = 4/.test( source ),
		'four, because two or three is a list rather than noise' );

	// The row NEVER goes silent. NN/g guideline 8 and the GOV.UK error summary
	// both forbid the summary being the only indication, because people arrive
	// at a row by scrolling or by filtering.
	assert.ok( /\.text\( shared \? shared\.label : line \)/.test( row ),
		'it names the cause instead of explaining it' );
	assert.ok( /\.attr\( 'title', shared \? line : null \)/.test( row ),
		'and the sentence stays reachable on the row' );
	// A word, not a colour: WCAG 1.4.1.
	assert.ok( /cbu-note-short\{font-style/.test( source ) &&
		!/cbu-note-short\{[^}]*display:none/.test( source ),
	'the short form is styling, never hiding' );

	// And the bar says each one once, with the count.
	var bar = source.slice( source.indexOf( 'var shared = [];' ),
		source.indexOf( '} else if ( count.error ) {' ) );
	assert.ok( /sharedCauses\[ key \] < SHARED_CAUSE_MIN/.test( bar ),
		'only the ones the rows have stopped explaining' );
	assert.ok( /plural\( g\.n, 'file' \)/.test( bar ), 'with how many files' );
	// The dead session is one root cause and outranks the rest, rather than
	// being listed beside the symptoms it produced.
	assert.ok( bar.indexOf( 'if ( sessionLost )' ) < bar.indexOf( 'shared.length' ),
		'a root cause replaces its symptoms' );

	// A file that leaves the queue stops counting towards the group.
	var remove = source.slice( source.indexOf( 'function removeJobs' ),
		source.indexOf( 'Row.prototype.removeJob' ) );
	assert.ok( /delete noteLines\[ job\.id \]/.test( remove ) );

	// Taking the sentence off a row is only safe for somebody using a screen
	// reader if the row still says what is wrong with it. WCAG 3.3.1 asks that
	// the item in error be identified and the error described in text: the
	// label identifies, aria-describedby keeps the description attached.
	assert.ok( /aria-invalid[\s\S]{0,80}aria-describedby/.test( row ) ||
		/aria-describedby[\s\S]{0,80}aria-invalid/.test( row ),
	'the row is marked and points at the sentence' );
	assert.ok( /'cbu-shared-problem'/.test( source ) &&
		( source.match( /cbu-shared-problem/g ) || [] ).length === 2,
	'one node carries it, and one name reaches it' );
	// One announcement, not a hundred and forty. A live region per row would
	// be worse than the noise it replaced.
	assert.ok( /'aria-live': 'polite'/.test( source ) &&
		!/aria-live[^\n]*assertive/.test( source ),
	'polite, and on the bar alone' );
	assert.strictEqual( ( source.match( /'aria-live'/g ) || [] ).length, 1,
		'exactly one live region in the whole tool' );

	// A count nobody can act on is decoration, so each group can be walked.
	assert.ok( /causeShown = g\.key/.test( source ) &&
		/label: 'Show these ' \+ g\.n/.test( source ),
	'each group narrows the list to exactly its members' );
	var filter = source.slice( source.indexOf( 'dlg.applyProblemFilter = function' ),
		source.indexOf( "dlg.onlyProblems.on( 'change'" ) );
	assert.ok( /causeOf\( job \) \|\| \{\} \)\.key === causeShown/.test( filter ),
		'by cause, the same key the bar grouped on' );
	assert.ok( /causeShown = ''/.test( source ),
		'and switching the filter off gives the whole list back' );

	// A count and a sentence without the remedy leaves the user to go and
	// find it, which is the hunting a summary exists to remove. So a group
	// carries the way out as well as the way to look, WHERE there is one.
	var rem = source.slice( source.indexOf( 'function remedyFor' ),
		source.indexOf( 'function tallyCauses' ) );
	assert.ok( rem.length > 200, 'the slice must still hold it' );
	[ 'name', 'clash', 'taken' ].forEach( function ( key ) {
		assert.ok( new RegExp( "'" + key + "'" ).test( rem ),
			key + ' is answered by naming the files from one pattern' );
	} );
	assert.ok( /'unbound'/.test( rem ) && /findButton/.test( rem ),
		'and a batch that is not on this computer is answered by finding it' );
	// Deliberately WITHOUT one. A button that merely opens the rows looks
	// like an answer and is a shrug, and a dead session is dealt with in
	// another tab.
	[ 'session', 'nodesc', 'nolicence' ].forEach( function ( key ) {
		assert.ok( !new RegExp( "'" + key + "'" ).test( rem ),
			key + ' is left without a button on purpose' );
	} );
	// One behaviour behind two doors, not two behaviours that drift.
	assert.ok( /dialog\[ fix\.button \]\.emit\( 'click' \)/.test( source ),
		'the group presses the control that already exists' );
	// The naming panel acts on the ticked files, so those remedies tick the
	// files of the cause first; finding a folder does not read the selection.
	// This was `fits: key === 'name'`, which delegated to a second naming
	// button on the bar that ticked the refused files itself. That button is
	// gone (2026-09-29, reported as two blue "Name" buttons side by side), and
	// with it the only remedy that did not tick its own files.
	assert.ok( /ticks: true/.test( rem ) && /if \( fix\.ticks \)/.test( source ),
		'a remedy whose control reads the selection ticks its own files' );
	assert.ok( !/fits/.test( rem ), 'and nothing delegates to a second button' );
	assert.ok( /Ticked ' \+ plural\( mine\.length, 'file' \)/.test( source ),
		'and says so, since changing a selection under somebody has to be told' );
} );

/**
 * The rows' notes, the causes they are counted under and the bar above the
 * list, run rather than read.
 *
 * Row.prototype.refreshStatus(), causeOf(), tallyCauses(), the whole of
 * updateSummary(), needsDescription() and removeJobs() are cut out of the
 * source. A row is made of stand-ins that keep what they were last given,
 * the notes line, its title, whether it is the short form and the row's
 * aria attributes, and the bar and the buttons keep their labels and
 * titles. What the notes would ask of the wiki is answered "nothing to
 * say", except the coordinates, which a job asks for with `coordsEdited`.
 * `drawn` counts the rows drawn, and setState() draws as the real one
 * does, the row first and the summary after it.
 */
function causesHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	// A node that keeps what it is given and gives itself back, which is all
	// the rows and the bar ask of jQuery here.
	function el() {
		var node = { textValue: '', attrs: {}, classes: {}, shown: true, appended: [] };
		node.text = function ( value ) {
			node.textValue = value;
			return node;
		};
		node.attr = function ( name, value ) {
			if ( typeof name === 'object' ) {
				Object.keys( name ).forEach( function ( key ) {
					node.attrs[ key ] = name[ key ];
				} );
			} else {
				node.attrs[ name ] = value;
			}
			return node;
		};
		node.toggleClass = function ( name, on ) {
			node.classes[ name ] = !!on;
			return node;
		};
		node.addClass = function ( name ) {
			node.classes[ name ] = true;
			return node;
		};
		node.removeClass = function () {
			return node;
		};
		node.toggle = function ( on ) {
			node.shown = !!on;
			return node;
		};
		node.hide = function () {
			node.shown = false;
			return node;
		};
		node.remove = function () {
			node.removed = true;
			return node;
		};
		node.append = function () {
			node.appended = node.appended.concat( [].slice.call( arguments ) );
			return node;
		};
		node.find = function ( selector ) {
			return { remove: function () {
				node.appended = node.appended.filter( function ( child ) {
					return !child || '.' + child.cls !== selector;
				} );
			} };
		};
		return node;
	}
	// And the same for a widget, whose setFlags and setType give nothing
	// back, as OOUI's do not.
	function widget() {
		var w = { shown: true, title: '', label: '', $element: el() };
		w.toggle = function ( on ) {
			w.shown = on === undefined ? !w.shown : !!on;
			return w;
		};
		w.setTitle = function ( title ) {
			w.title = title;
			return w;
		};
		w.setLabel = function ( label ) {
			w.label = label;
			return w;
		};
		w.setDisabled = function ( off ) {
			w.disabled = !!off;
			return w;
		};
		w.setFlags = function () {};
		w.setType = function ( type ) {
			w.type = type;
		};
		w.on = function () {
			return w;
		};
		return w;
	}
	state.drawn = [];
	var env = { lib: lib, state: state, el: el, widget: widget };
	var h = new Function( 'env', [
		'var lib = env.lib, state = env.state, STATES = lib.STATES,',
		'    jobs = state.jobs, blobs = state.blobs || {},',
		'    prestashing = state.prestashing || {},',
		'    rows = {}, aborters = {}, askedNow = {}, lastTicked = null, paused = true,',
		'    sessionLost = false, storageFull = false, keepBytesWanted = null,',
		'    folderResumeAvailable = false, heldForOrder = null, noticeDismissed = null,',
		'    STATE_LABEL = {}, CUSTOM_LICENSE = lib.CUSTOM_LICENSE,',
		'    fullyStashed = lib.fullyStashed, hasDescription = lib.hasDescription,',
		'    licenseWikitext = lib.licenseWikitext, customLicence = lib.customLicence,',
		'    missingLanguages = lib.missingLanguages,',
		'    languageTemplateProblem = lib.languageTemplateProblem,',
		'    genericName = lib.genericName, overridable = lib.overridable,',
		'    plural = lib.plural, summaryText = lib.summaryText,',
		'    mw = { notify: function () {}, util: { getUrl: function () { return ""; } } },',
		'    document = { createTextNode: function ( text ) { return text; } },',
		'    setTimeout = function () { return 0; },',
		'    OO = { ui: { ButtonWidget: function ( config ) {',
		'        var button = env.widget();',
		'        button.label = config.label;',
		'        button.$element.cls = ( config.classes || [] )[ 0 ];',
		'        button.$element.label = config.label;',
		'        return button; } } };',
		'function $() { return env.el(); }',
		'function exifCoordEdits( job ) { return job.coordsEdited ? {} : null; }',
		'function templateHeld( job ) { return !!job.templateMissing; }',
		'function missingLicences() { return []; }',
		'function templateFor() { return "Information"; }',
		'function templateSpec() { return {}; }',
		'function publishedSource() { return ""; }',
		'function sourceMissing() { return false; }',
		'function beyondRecall() { return false; }',
		'function markHeldBack() {}',
		'function eligibleSoon( job ) { return !!job.ok; }',
		'function selectedJobs() { return []; }',
		'function goesWhenTicked() { return false; }',
		'function saveJob() {}',
		'function deleteJob() {}',
		'function keepBytes() {}',
		'function ensureExif() {}',
		'function appendRow() {}',
		'function refreshCategoriesUsed() {}',
		'function pump() {}',
		'function Row() {}',
		'Row.prototype.hideProgressWhenIdle = function () {};',
		'Row.prototype.bindThumb = function () {};',
		'Row.prototype.refreshPresetTag = function () {};',
		'Row.prototype.refreshTitle = function () {};',
		'Row.prototype.applyVisibility = function () {};',
		// What a removal does with the menus a row's form put in the page,
		// once the form has been built, which none is here.
		'Row.prototype.dropMenus = function () {};',
		cut( '\tfunction needsDescription( job ) {',
			'\t/**\n\t * Whether a list of descriptions says nothing' ),
		cut( '\tvar tickedByTool = false;', '\t/**\n\t * One file in the batch.' ),
		cut( '\tfunction markNameClashes( list ) {', '\t/**\n\t * Look over the whole batch at once' ),
		cut( '\tvar UNDO_MS = 12000;', '\tRow.prototype.removeJob = function' ),
		cut( '\tvar SHARED_CAUSE_MIN = 4,', '\tRow.prototype.refreshTitle = function () {' ),
		cut( '\tvar copyAlone = true;', '\t/*\n\t * The workspace is built into a REAL PAGE' ),
		'var dialog = { summary: env.widget(), startButton: env.widget(),',
		'    content: env.widget(), notice: env.widget() };',
		'var draw = Row.prototype.refreshStatus;',
		'Row.prototype.refreshStatus = function () {',
		'    state.drawn.push( this.job.id );',
		'    return draw.apply( this, arguments ); };',
		'jobs.forEach( function ( job ) {',
		'    var row = new Row();',
		'    row.job = job;',
		'    [ "status", "panel", "progress", "retry", "force", "remove", "toggle",',
		'        "locate", "copyDown" ].forEach( function ( name ) {',
		'        row[ name ] = env.widget(); } );',
		'    row.$notes = env.el();',
		'    rows[ job.id ] = row; } );',
		'function setState( job, to ) {',
		'    job.state = to;',
		'    rows[ job.id ].refreshStatus();',
		'    updateSummary(); }',
		'return { rows: rows, dialog: dialog, summary: updateSummary, setState: setState,',
		'    removeJobs: removeJobs,',
		'    drawAll: function () {',
		'        Object.keys( rows ).forEach( function ( id ) { rows[ id ].refreshStatus(); } ); },',
		'    listed: function () { return jobs; } };'
	].join( '\n' ) )( env );
	// The whole line a row would say, which its chip keeps as a title.
	h.line = function ( id ) {
		return h.rows[ id ].status.$element.attrs.title;
	};
	// What the row shows, and what it points at.
	h.shows = function ( id ) {
		var row = h.rows[ id ];
		return { text: row.$notes.textValue, short: !!row.$notes.classes[ 'cbu-note-short' ],
			describedBy: row.panel.$element.attrs[ 'aria-describedby' ] || null };
	};
	// The bar as somebody sees it, or null when it is not shown.
	h.bar = function () {
		return h.dialog.notice.shown ? h.dialog.notice.label : null;
	};
	return h;
}

/** Files named Plaza 0.jpg and on, none of them described yet, with `extra` on each. */
function causeFiles( n, extra ) {
	var list = [], bound = {};
	for ( var i = 0; i < n; i++ ) {
		var job = { id: 'p' + i, state: 'new', meta: { filename: 'Plaza ' + i + '.jpg' } };
		Object.keys( extra || {} ).forEach( function ( key ) {
			job[ key ] = extra[ key ];
		} );
		list.push( job );
		bound[ job.id ] = true;
	}
	return { jobs: list, blobs: bound };
}

t( 'a group whose rows each say it in their own words keeps its way out in the bar', function () {
	// Found reviewing the fix below on 2026-10-23. Names a camera gives are
	// refused, and each row says so naming its own file, so no two rows said
	// the same, none collapsed, and the group was left to its rows, taking
	// with it "Name them from one pattern", the one button that names them
	// all. It stays, under the name of its cause, which is true of them all.
	var refused = causeFiles( 6 );
	refused.jobs.forEach( function ( job, i ) {
		job.meta.description = 'Plaza Bolivar';
		job.nameProblem = 'Commons refuses "DSC_' + ( 1000 + i ) + '.jpg" as a title';
	} );
	var r = causesHarness( refused );
	r.drawAll();
	r.summary();
	assert.deepStrictEqual( [ r.bar(), r.shows( 'p0' ).short ],
		[ '6 files: Name refused', false ],
		'THE BUG: the group left the bar, and its button with it' );
	// A group with no way out is still left to its rows, see the test below.
} );

t( 'the bar says what the files of a group share, not what the first of them says', function () {
	// Found 2026-10-23. A group in the bar is counted by cause, and its
	// sentence was the whole notes line of the first file with that cause,
	// which carries whatever else is true of that one file. Ten files nobody
	// had described were all said to be sent ahead of time while the first
	// was, and all said to have a name deleted twice before because the
	// first had, under "The rows name it rather than repeating it".
	var ahead = causeFiles( 10 );
	ahead.jobs[ 0 ].state = 'uploading';
	ahead.prestashing = { p0: true };
	var h = causesHarness( ahead );
	h.drawAll();
	h.summary();
	assert.strictEqual( h.bar(),
		'10 files: Needs a description  The rows name it rather than repeating it.',
		'THE BUG: the bar said all ten were being sent ahead of time' );
	assert.deepStrictEqual( [ h.shows( 'p0' ).short, h.shows( 'p1' ).short ], [ false, true ],
		'the file with something of its own to say keeps its sentence' );

	var deleted = causeFiles( 10 );
	deleted.jobs[ 0 ].deletedBefore = 2;
	var d = causesHarness( deleted );
	d.drawAll();
	d.summary();
	assert.strictEqual( d.bar(),
		'10 files: Needs a description  The rows name it rather than repeating it.',
		'THE BUG: all ten were said to have been deleted twice before' );

	// Five files not on this computer, the first with a deletion history of
	// its own. Four rows name the cause, and the bar carries their sentence.
	var away = causeFiles( 5, { meta: null } );
	away.jobs.forEach( function ( job, i ) {
		job.meta = { filename: 'Plaza ' + i + '.jpg', description: 'Plaza Bolivar' };
	} );
	away.jobs[ 0 ].deletedBefore = 3;
	away.blobs = {};
	var a = causesHarness( away );
	a.drawAll();
	a.summary();
	assert.strictEqual( a.bar(), '5 files: Not on this computer any more: press the ' +
		'magnifier in this row to find it in a folder  The rows name it rather than ' +
		'repeating it.', 'THE BUG: all five were said to have been deleted before' );

	// Names that say nothing give every row a sentence of its own, so no row
	// stops explaining and the bar has nothing to say for them. It said the
	// first file's sentence of all ten, and that the rows did not repeat it.
	var generic = causeFiles( 10 );
	generic.jobs.forEach( function ( job, i ) {
		job.meta.filename = ( 1000 + i ) + '.jpg';
	} );
	var g = causesHarness( generic );
	g.drawAll();
	g.summary();
	assert.deepStrictEqual( [ g.bar(), g.shows( 'p0' ).short ], [ null, false ],
		'THE BUG: "10 files: Needs a description · "1000" says nothing about the picture"' );

	// Two causes side by side are each said once, with their own sentence,
	// and a cause whose rows say it two ways carries both, so every row
	// that names it is described in the bar.
	var mixed = causeFiles( 12 );
	mixed.jobs.slice( 6, 10 ).forEach( function ( job ) {
		job.coordsEdited = true;
	} );
	mixed.jobs.slice( 10 ).forEach( function ( job ) {
		job.meta.description = 'Plaza Bolivar';
		job.meta.license = lib.CUSTOM_LICENSE;
	} );
	mixed.jobs.push( { id: 'q0', state: 'new', meta: { filename: 'Plaza q0.jpg',
		description: 'Plaza Bolivar', license: lib.CUSTOM_LICENSE } } );
	mixed.jobs.push( { id: 'q1', state: 'new', meta: { filename: 'Plaza q1.jpg',
		description: 'Plaza Bolivar', license: lib.CUSTOM_LICENSE } } );
	mixed.blobs.q0 = mixed.blobs.q1 = true;
	var m = causesHarness( mixed );
	m.drawAll();
	m.summary();
	assert.strictEqual( m.bar(), '10 files: Needs a description / Needs a description · ' +
		'Coordinates will be written into the file  ·  4 files: Needs a licence template' +
		'  The rows name it rather than repeating it.',
	'every line a row stopped saying is in the bar, under its own cause' );
	assert.deepStrictEqual( [ m.shows( 'p0' ), m.shows( 'p6' ), m.shows( 'q0' ) ], [
		{ text: 'Needs a description', short: true, describedBy: 'cbu-shared-problem' },
		{ text: 'Needs a description', short: true, describedBy: 'cbu-shared-problem' },
		{ text: 'Needs a licence', short: true, describedBy: 'cbu-shared-problem' } ],
	'and each of those rows points at it' );
} );

t( 'a row names a shared problem exactly while four rows say it, and says it again when fewer do',
	function () {
		// Found 2026-10-23. A row decided whether to name its problem when it
		// was drawn, from the count of the redraw before, and nothing drew the
		// others when the count moved. Four files stopped one after another by
		// one error each saw three or fewer and kept the whole sentence, under
		// a bar saying the rows no longer repeat it. Once rows had collapsed,
		// taking one away dropped the bar's sentence while the three left went
		// on saying only "Stopped".
		var stopped = causeFiles( 6, { meta: null } );
		stopped.jobs.forEach( function ( job, i ) {
			job.meta = { filename: 'Plaza ' + i + '.jpg', description: 'Plaza Bolivar' };
		} );
		var why = 'Commons could not store the file. It will be sent again by itself.',
			h = causesHarness( stopped ),
			files = h.listed();
		h.drawAll();
		h.summary();
		[ 0, 1, 2, 3 ].forEach( function ( i ) {
			files[ i ].error = why;
			h.setState( files[ i ], 'error' );
		} );
		assert.deepStrictEqual( [ 0, 1, 2, 3 ].map( function ( i ) {
			return h.shows( 'p' + i );
		} ).concat( [ h.bar() ] ), [ 0, 1, 2, 3 ].map( function () {
			return { text: 'Stopped', short: true, describedBy: 'cbu-shared-problem' };
		} ).concat( [ '4 files: ' + why + '  The rows name it rather than repeating it.' ] ),
		'THE BUG: the four rows went on repeating what the bar said' );

		// A fifth draws its own row and nothing else.
		stopped.drawn.length = 0;
		files[ 4 ].error = why;
		h.setState( files[ 4 ], 'error' );
		assert.deepStrictEqual( [ stopped.drawn, h.shows( 'p4' ).short ], [ [ 'p4' ], true ],
			'a row is drawn again only when its count crosses the line' );

		// Two taken away, and the three left say it in full again, as the bar
		// stops carrying it.
		h.removeJobs( [ files[ 0 ] ], 'Plaza 0.jpg' );
		h.removeJobs( [ files[ 1 ] ], 'Plaza 1.jpg' );
		assert.deepStrictEqual( [ 'p2', 'p3', 'p4' ].map( h.shows ).concat( [ h.bar() ] ),
			[ 'p2', 'p3', 'p4' ].map( function () {
				return { text: why, short: false, describedBy: null };
			} ).concat( [ '3 files stopped: 3 stopped for another reason, written on the row.' ] ),
			'THE BUG: they kept "Stopped", pointing at a bar that no longer said why' );

		// Retry is the other way out of the group, and its rows say it again too.
		var retried = causeFiles( 5, { meta: null } );
		retried.jobs.forEach( function ( job, i ) {
			job.meta = { filename: 'Plaza ' + i + '.jpg', description: 'Plaza Bolivar' };
			job.state = 'error';
			job.error = why;
		} );
		var r = causesHarness( retried );
		r.drawAll();
		r.summary();
		assert.strictEqual( r.shows( 'p4' ).short, true, 'five stopped rows name it' );
		[ 0, 1 ].forEach( function ( i ) {
			retried.jobs[ i ].error = null;
			r.setState( retried.jobs[ i ], 'new' );
		} );
		assert.deepStrictEqual( [ r.shows( 'p2' ), r.shows( 'p0' ).text ],
			[ { text: why, short: false, describedBy: null }, '' ],
			'and three left after two Retries say it in full' );
	} );

t( 'a category read out of a field is taken out of it', function () {
	// A file page often carries a category glued to the end of its description
	// block, inside the {{Information}}. Reading it into the category list and
	// leaving it in the description wrote it twice, and every further round
	// trip added another. Measured over four hundred real file pages on
	// 2026-09-20: 25 of them grew a category on every pass, 11 becoming 12
	// becoming 13. The rendered page does not change either way, since the
	// categorisation is the same.
	var page = '{{Information|description={{en|1=A whale}}' +
		'[[Category:Whales with raised tail]]|date=2019}}\n' +
		'[[Category:Photos by X]]';
	var back = lib.fieldsFromWikitext( page, {} );
	assert.deepStrictEqual( back.meta.categories,
		[ 'Whales with raised tail', 'Photos by X' ],
		'both are read, wherever they were written' );
	assert.deepStrictEqual( back.meta.descriptions, [ { lang: 'en', text: 'A whale' } ],
		'and the one inside the description is taken out of it' );
	var out = lib.buildWikitext( { meta: back.meta } );
	assert.strictEqual( ( out.match( /Whales with raised tail/g ) || [] ).length, 1,
		'so the page carries it once' );
	// Stable however many times it goes round.
	var again = lib.buildWikitext( { meta: lib.fieldsFromWikitext( out, {} ).meta } );
	assert.strictEqual( again, out );

	// A LINK to a category is prose and categorises nothing, so it stays.
	assert.strictEqual( lib.withoutCategoryLinks( 'see [[:Category:Whales]] there' ),
		'see [[:Category:Whales]] there' );
	assert.strictEqual( lib.withoutCategoryLinks( 'text [[Category:One]] more' ),
		'text  more' );
} );

t( 'a category commented out is not read as one, and its comment stays whole', function () {
	// A category inside a comment categorises nothing, since MediaWiki drops
	// the comment before it reads a single link. Found 2026-10-16 on
	// File:Geigerzähler2.jpg and File:Aigrette garzette MHNT.jpg, which both
	// carry one switched off on purpose. Copying from either put the disabled
	// category on every file of the batch, ticked by default, and left an
	// empty comment in the other information. Built from pieces, because the
	// markers and the links written out here would be wikitext.
	var O = '{' + '{',
		C0 = '<!' + '--',
		C1 = '--' + '>',
		CAT = '[' + '[Category:';
	var description = O + 'en|1=A survey meter}}' + C0 + CAT + 'Meters]]' + C1,
		comments = C0 + ' ' + CAT + 'Dosimeters]] ' + C1 + '\n' + C0 + '\n' +
			CAT + 'Old name]]\n' + C1,
		page = [ '==' + O + 'int:filedesc}}==', O + 'Information',
			'|description=' + description, '|date=2004-11-19', '|source=' + O + 'own}}',
			'|author=Horst Frank', '|permission=', '|other versions=', '}}', '',
			'==' + O + 'int:license-header}}==', O + 'GFDL}}', '', comments, '',
			CAT + 'Geiger counters]]', CAT + 'Handles]]' ].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} );
	assert.deepStrictEqual( back.meta.categories, [ 'Geiger counters', 'Handles' ],
		'only the live ones, on one line or across several' );
	assert.ok( back.read.indexOf( '2 categories' ) !== -1, 'and the notice counts only those' );
	assert.deepStrictEqual( lib.copyFields( {}, back.meta, [ 'categories' ] ).categories,
		[ 'Geiger counters', 'Handles' ], 'which is all a copy carries' );
	assert.strictEqual( back.meta.extra, comments,
		'the comments travel whole into the other information' );
	assert.deepStrictEqual( back.meta.descriptions, [ { lang: '', text: description } ],
		'and one inside a field stays in its comment there' );
	assert.strictEqual( lib.buildWikitext( { meta: back.meta } ), page,
		'so the page comes back as it went in' );
	assert.strictEqual(
		lib.withoutCategoryLinks( 'a ' + C0 + ' ' + CAT + 'X]] ' + C1 + ' ' + CAT + 'Y]]' ),
		'a ' + C0 + ' ' + CAT + 'X]] ' + C1 );

	// One left unclosed runs to the end of the page, as it does in MediaWiki,
	// so a category written after it is hidden too.
	var unclosed = lib.fieldsFromWikitext( page + '\n' + C0 + ' ' + CAT + 'Never closed]]\n' +
		CAT + 'After it]]', {} );
	assert.deepStrictEqual( unclosed.meta.categories, [ 'Geiger counters', 'Handles' ] );
	assert.strictEqual( unclosed.meta.extra, comments + '\n\n' + C0 + ' ' + CAT +
		'Never closed]]\n' + CAT + 'After it]]', 'and the comment is kept to its end' );
} );

t( 'a comment marker written inside nowiki hides no category', function () {
	// Found 2026-10-16 on File:DEU Senheim COA.svg, one of over a thousand
	// coats of arms whose blazon carries the marker inside a nowiki tag as a
	// placeholder. A pattern took it for a comment left open, and the page
	// came back from the code tab, or went out to every file of a copy, with
	// no categories at all.
	var O = '{' + '{',
		C0 = '<!' + '--',
		C1 = '--' + '>',
		NW0 = '<' + 'nowiki>',
		NW1 = '<' + '/nowiki>',
		CAT = '[' + '[Category:';
	var page = [ '==' + O + 'int:filedesc}}==', O + 'Information',
		'|description=' + O + 'de|1=Wappen}}', '|date=2008', '|source=' + O + 'own}}',
		'|author=Someone', '|permission=', '|other versions=', '}}',
		O + 'Coat of arms|blazon = ' + O + 'Button|' + NW0 + C0 + NW1 + '}}}}', '',
		'==' + O + 'int:license-header}}==', O + 'PD-Coa-Germany}}', '',
		CAT + 'Coats of arms of Senheim]]', CAT + 'SVG coats of arms]]' ].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} );
	assert.deepStrictEqual( back.meta.categories,
		[ 'Coats of arms of Senheim', 'SVG coats of arms' ] );
	assert.ok( lib.buildWikitext( { meta: back.meta } ).indexOf( CAT + 'SVG coats of arms]]' ) !== -1,
		'and the rebuilt page still carries them' );
	assert.strictEqual( lib.withoutCategoryLinks( NW0 + C0 + NW1 + ' ' + CAT + 'X]]' ),
		NW0 + C0 + NW1, 'a field drops the live one after the marker' );
	// A real comment still hides what is inside it.
	assert.strictEqual( lib.withoutCategoryLinks( C0 + ' ' + CAT + 'X]] ' + C1 ),
		C0 + ' ' + CAT + 'X]] ' + C1 );
} );

t( 'a category written inside nowiki or pre is text, and categorises nothing', function () {
	// Asked of Commons on 2026-10-23 with action=parse. A category link inside
	// nowiki, pre, syntaxhighlight, math and the other tags that keep their
	// content as text does not categorise the page. One inside ref or poem,
	// or after a nowiki left unclosed, does. The reader counted all of them,
	// so copying from a page that shows how to write a category gave that
	// category to every file of the batch, and took the example out of the
	// text that showed it. Built from pieces, like the tests above.
	var O = '{' + '{',
		CAT = '[' + '[Category:',
		NW0 = '<' + 'nowiki>',
		NW1 = '<' + '/nowiki>',
		PRE0 = '<' + 'pre>',
		PRE1 = '<' + '/pre>',
		REF0 = '<' + 'ref>',
		REF1 = '<' + '/ref>';
	var example = 'Write ' + NW0 + CAT + 'Bridges]]' + NW1 + ' to file a bridge.',
		code = PRE0 + CAT + 'Tunnels]]' + PRE1,
		page = [ '==' + O + 'int:filedesc}}==', O + 'Information',
			'|description=' + O + 'en|1=' + example + '}}', '|date=2020-05-01',
			'|source=' + O + 'own}}', '|author=Someone', '|permission=', '|other versions=',
			'}}', '', '==' + O + 'int:license-header}}==', O + 'GFDL}}', '', code, '',
			CAT + 'Rivers]]' ].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} );
	assert.deepStrictEqual( back.meta.categories, [ 'Rivers' ],
		'THE BUG: Bridges and Tunnels were read as categories of the file' );
	assert.strictEqual( back.meta.extra, code, 'the example in pre stays whole' );
	assert.deepStrictEqual( back.meta.descriptions, [ { lang: 'en', text: example } ],
		'and so does the one in the description' );
	assert.strictEqual( lib.buildWikitext( { meta: back.meta } ), page,
		'so the page comes back as it went in' );
	assert.strictEqual(
		lib.withoutCategoryLinks( NW0 + CAT + 'X]]' + NW1 + ' ' + CAT + 'Y]]' ),
		NW0 + CAT + 'X]]' + NW1, 'a field keeps the one in nowiki and drops the live one' );

	// What Commons does count is still read.
	var more = lib.fieldsFromWikitext( page + '\n' + REF0 + CAT + 'In a reference]]' + REF1 +
		'\n' + NW0 + CAT + 'After an open nowiki]]', {} );
	assert.deepStrictEqual( more.meta.categories,
		[ 'Rivers', 'In a reference', 'After an open nowiki' ] );
} );

t( 'a maintenance banner is not mistaken for the description block', function () {
	// "The first top-level template with a named parameter" was too generous.
	// Commons puts its banners at the top of a file page and most carry a
	// named parameter, so a page opening with {{Rename|reason=...}} handed the
	// reason and the new name to the fields as the description block, and the
	// real description was never read. Reached through "copy metadata from a
	// file already on Commons", where the file being read is exactly the sort
	// that carries a banner.
	var renamed = lib.fieldsFromWikitext(
		'{{Rename|reason=typo|1=New name.jpg}}\n' +
		'{{Information|description={{en|1=Real}}|date=2019}}', {} );
	assert.strictEqual( renamed.meta.template, 'Information' );
	assert.deepStrictEqual( renamed.meta.descriptions,
		[ { lang: 'en', text: 'Real' } ] );
	// Whatever the template is called: naming a description parameter is what
	// makes it the description block, so a local template still works.
	var art = lib.fieldsFromWikitext(
		'{{Delete|reason=copyvio}}\n{{Artwork|description={{en|1=A painting}}|artist=X}}',
		{} );
	assert.strictEqual( art.meta.template, 'Artwork' );
	assert.deepStrictEqual( art.meta.descriptions,
		[ { lang: 'en', text: 'A painting' } ] );
	// And a page with no description block at all still reads as it did, or
	// this would have taken away the only thing it could find.
	var bare = lib.fieldsFromWikitext( '{{Some template|foo=bar}}', {} );
	assert.strictEqual( bare.meta.template, 'Some template' );
	assert.deepStrictEqual( bare.meta.params, { foo: 'bar' } );
} );

t( 'a gallery inside a description survives being read and written', function () {
	// Extension tags are opaque to MediaWiki's preprocessor, which turns them
	// into single nodes BEFORE it splits a template's parameters. Counting
	// their pipes as separators shredded a gallery into positional parameters
	// called 1 and 2, double wrapped the description around what was left,
	// escaped the captions to &#124;, and reported nothing lost.
	var page = [ '=={{int:filedesc}}==', '{{Information',
		'|description={{en|1=Two views}}', '<gallery>',
		'File:A.jpg|First view', 'File:B.jpg|Second view', '</gallery>',
		'|date=2019', '|source={{own}}', '|author=W', '|permission=',
		'|other versions=', '}}', '', '=={{int:license-header}}==',
		'{{self|cc-by-sa-4.0}}' ].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} );
	assert.deepStrictEqual( back.meta.params, {},
		'the captions are not parameters of {{Information}}' );
	var out = lib.buildWikitext( { meta: back.meta } );
	assert.strictEqual( out.replace( /\s+$/, '' ), page.replace( /\s+$/, '' ),
		'and the page comes back as it went in' );
	assert.ok( out.indexOf( '&#124;' ) === -1, 'with real pipes in the captions' );
	// The same rule on the way out. A pipe inside a tag is not a separator, so
	// neutralising it does not protect the template, it breaks the tag: a
	// gallery in |other versions= came out with its captions reading &#124;.
	assert.strictEqual(
		lib.escapeTemplateValue( '<gallery>File:A.jpg|caption</gallery> and | this' ),
		'<gallery>File:A.jpg|caption</gallery> and &#124; this' );
	assert.strictEqual( lib.escapeTemplateValue( 'a | b' ), 'a &#124; b',
		'and an ordinary pipe is still neutralised' );
	// Stable on a second pass, which is what the code tab does.
	var again = lib.buildWikitext( { meta: lib.fieldsFromWikitext( out, {} ).meta } );
	assert.strictEqual( again.replace( /\s+$/, '' ), out.replace( /\s+$/, '' ) );

	// The same rule for braces: a template named inside <nowiki> is not one.
	assert.deepStrictEqual( lib.fieldsFromWikitext(
		'{{Information|description=<nowiki>{{not a template|x}}</nowiki>|date=2019}}',
		{} ).meta.params, {} );
	// A self closing tag has nothing inside it and must not eat the rest.
	// Built rather than written, because this file is read by people who copy
	// snippets out of it, and the .js page on Commons is parsed as wikitext.
	var selfClosing = 'Information|a=<' + 'ref name="x"/>|b=2';
	assert.deepStrictEqual( lib.splitTemplateParts( selfClosing ).length, 3 );
	// An unclosed tag is plain text, so only the opening tag is passed over
	// and a pipe after it still separates. This once said the tag ran to the
	// end. Commons was asked on 2026-10-16 (action=expandtemplates) and an
	// unclosed reference or gallery inside a template call leaves the call
	// whole, the closing braces after it included.
	assert.strictEqual( lib.skipExtensionTag( '<gallery>A|B', 0 ), 9 );
	assert.strictEqual( lib.skipExtensionTag( 'not a tag', 0 ), -1 );
} );

t( 'a reference somebody forgot to close does not swallow the rest of the page', function () {
	// Found 2026-10-16. With tags opaque at every depth, an unclosed one ran
	// to the end of the text and the description block holding it was never
	// found, so the whole page fell into the free text. Before that, its
	// date, source and author were read as part of the description.
	var O = '{' + '{',
		page = O + 'Information\n|description=' + O + 'en|1=A bridge<' + 'ref>Seen in 1990}}\n' +
			'|date=2019-05-01\n|source=' + O + 'own}}\n|author=Me\n}}\n\n' +
			'=' + '= ' + O + 'int:license-header}} =' + '=\n' + O + 'self|cc-by-sa-4.0}}\n',
		meta = lib.fieldsFromWikitext( page, {} ).meta;
	assert.strictEqual( meta.template, 'Information' );
	assert.strictEqual( meta.date, '2019-05-01' );
	assert.strictEqual( meta.author, 'Me' );
	assert.strictEqual( meta.license, 'self|cc-by-sa-4.0' );
	// And the writer escapes a pipe after it, because MediaWiki will split
	// on that pipe.
	assert.strictEqual( lib.escapeTemplateValue( 'a <' + 'ref>b | c' ),
		'a <' + 'ref>b &#124; c' );
} );

t( 'a commented out parameter stays a comment and never replaces a real one', function () {
	// MediaWiki drops a comment before it splits a template's parameters, and
	// this file read one as live wikitext. Found 2026-10-16 on
	// File:Sulzdorf adL Fachwerkhaus 8287461.jpg, whose description block
	// carries a second description, commented out. Its pipe was taken for a
	// separator, so the disabled text replaced the real description and went
	// out with the end of the comment glued to it. The comment markers are
	// built from pieces, because written out here they would be comments.
	var O = '{' + '{',
		C0 = '<!' + '--',
		C1 = '--' + '>';
	// What MediaWiki shows of a page, an unclosed comment running to the end.
	function visible( text ) {
		return text.replace( new RegExp( C0 + '[\\s\\S]*?(?:' + C1 + '|$)', 'g' ), '' );
	}
	var disabled = C0 + ' |description=' + O + 'en|1=Community hall and church}}\n' +
			O + 'de|1=Gemeindehaus und Kirche}} ' + C1,
		real = O + 'en|1=Hauptstraße 12, outhouse}}\n' + O + 'de|1=Hauptstraße 12, Nebengebäude}}',
		page = [ '==' + O + 'int:filedesc}}==', O + 'Information',
			'|description=' + real, disabled, '|date=2016-08-28 10:10:08',
			'|source=' + O + 'own}}', '|author=Ermell', '|permission=', '|other versions=',
			'}}', '', '==' + O + 'int:license-header}}==', O + 'self|cc-by-sa-4.0}}' ].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} );
	// The comment is kept, so the description is one entry kept as written
	// rather than a list of languages, which is the reader's mark for that.
	assert.deepStrictEqual( back.meta.descriptions, [ { lang: '', text: real + '\n' + disabled } ],
		'the real description, with the disabled one still inside its comment' );
	var out = lib.buildWikitext( { meta: back.meta } );
	assert.strictEqual( out.replace( /\s+$/, '' ), page, 'and the page comes back as it went in' );
	assert.ok( visible( out ).indexOf( 'outhouse' ) !== -1 &&
		visible( out ).indexOf( 'Community hall' ) === -1,
	'with the real description shown and the disabled one still hidden' );

	// A comment between two parameters, holding one. The builder writes the
	// date, source and author after the description, so a description that
	// kept the opening marker of the comment put all three inside it.
	var between = lib.fieldsFromWikitext( [ O + 'Information',
		'|description=' + O + 'en|1=A river}}', C0 + '|permission=ask me' + C1,
		'|date=2020-01-01', '|source=' + O + 'own}}', '|author=Me', '}}' ].join( '\n' ), {} ).meta;
	assert.deepStrictEqual( between.params, {}, 'a parameter inside a comment is not one' );
	var shown = visible( lib.buildWikitext( { meta: between } ) );
	[ '|date=2020-01-01', '|source=' + O + 'own}}', '|author=Me' ].forEach( function ( line ) {
		assert.ok( shown.indexOf( line ) !== -1, line + ' is outside every comment' );
	} );

	// Closing braces and a pipe inside a comment inside a template count for
	// nothing, at any depth, or the template ends inside the comment.
	var inside = O + 'Information|description=A ' + C0 + ' }} | not a parameter ' + C1 +
		'|date=2019|author=W}}\n' + O + 'self|cc-by-sa-4.0}}';
	assert.deepStrictEqual( lib.topLevelTemplates( inside ).map( function ( x ) {
		return x.name + ' ' + x.parts.length;
	} ), [ 'Information 3', 'self 1' ] );
	assert.strictEqual( lib.fieldsFromWikitext( inside, {} ).meta.author, 'W' );

	// A comment written just after the name of a template is not part of the
	// name either. Found on File:AR reagieren.png, which went out naming a
	// template that does not exist, its own name and the comment run together.
	var named = lib.fieldsFromWikitext( O + 'Information\n' + C0 + ' |description=' + O +
		'de|1=Reagieren}} ' + C1 + '\n|description=A\n|date=2012}}', {} ).meta;
	assert.strictEqual( named.template, 'Information' );
	assert.ok( lib.buildWikitext( { meta: named } ).indexOf( '\n' + O + 'Information\n' ) !== -1,
		'and the page opens the template it read' );

	// One left unclosed runs to the end of the text, as it does in MediaWiki.
	var unclosed = 'x|a=1 ' + C0 + ' |b=2';
	assert.strictEqual( lib.skipExtensionTag( unclosed, 6 ), unclosed.length );
	assert.deepStrictEqual( lib.splitTemplateParts( unclosed ), [ 'x', 'a=1 ' + C0 + ' |b=2' ] );
	assert.strictEqual( lib.skipExtensionTag( C0 + 'a' + C1 + 'b', 0 ), 8,
		'and a closed one ends at its own marker' );

	// The writer follows the same rule, so it never escapes what MediaWiki
	// will not split on.
	assert.strictEqual( lib.escapeTemplateValue( 'a | b ' + C0 + ' c | d ' + C1 + ' e | f' ),
		'a &#124; b ' + C0 + ' c | d ' + C1 + ' e &#124; f' );
	// An equals sign inside a comment or a tag names nothing. Found on
	// File:Ase o fuku onna2.jpg, whose English description cites a link with
	// one in it, so its four languages were read as one block of text.
	assert.deepStrictEqual( lib.templateParams( [ C0 + ' permission=ask ' + C1 ] ),
		[ { name: '1', value: C0 + ' permission=ask ' + C1, positional: true } ] );
	var cited = 'Woman wiping sweat<' + 'ref>[http://example.org/index.php?title=A]<' + '/ref>';
	assert.deepStrictEqual(
		lib.descriptionsFromWikitext( O + 'en|' + cited + '}}\n' + O + 'fr|Femme}}' ),
		[ { lang: 'en', text: cited }, { lang: 'fr', text: 'Femme' } ] );
} );

t( 'a dotted capital I before a tag does not move where the tag ends', function () {
	// The closing tag was looked for in a lower cased copy of the text. The
	// Turkish capital I with a dot lowers to two characters, so each one
	// before a tag moved the end found one place too far. Found 2026-10-16
	// with a Turkish description holding a reference. The first brace that
	// closed it was swallowed, the date, source and author merged into the
	// description, and the page went out with them twice, the empty copies
	// last, which are the ones MediaWiki keeps.
	var O = '{' + '{';
	function ref( inner ) {
		return '<' + 'ref>' + inner + '<' + '/ref>';
	}
	assert.strictEqual( lib.skipExtensionTag( 'İİ' + ref( 'a' ) + '|x', 2 ), 14,
		'the same place as for two plain capitals' );
	var page = [ '==' + O + 'int:filedesc}}==', O + 'Information',
		'|description=' + O + 'tr|1=İstanbul\'da Süleymaniye Camii' + ref( 'Vakıflar arşivi' ) + '}}',
		'|date=2019-05-01 10:00', '|source=Taranmış kartpostal', '|author=Ahmet Yılmaz',
		'|permission=', '|other versions=', '}}', '', '==' + O + 'int:license-header}}==',
		O + 'PD-old-70}}' ].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} );
	assert.deepStrictEqual( back.meta.descriptions,
		[ { lang: 'tr', text: 'İstanbul\'da Süleymaniye Camii' + ref( 'Vakıflar arşivi' ) } ] );
	assert.strictEqual( back.meta.date, '2019-05-01 10:00' );
	assert.strictEqual( back.meta.source, 'Taranmış kartpostal' );
	assert.strictEqual( back.meta.author, 'Ahmet Yılmaz' );
	assert.strictEqual( lib.buildWikitext( { meta: back.meta } ).replace( /\s+$/, '' ), page,
		'and the page comes back as it went in' );
	// Anywhere on the page, not only inside the template being read.
	assert.deepStrictEqual( lib.topLevelTemplates( 'İİ ' + ref( 'b' ) + O + 'self}}' )
		.map( function ( x ) {
			return x.name;
		} ), [ 'self' ] );
	// And on the way out. A pipe after the tag is still at the top level and
	// is escaped, and a link template after it keeps its own pipe.
	assert.strictEqual( lib.escapeTemplateValue( 'İİ' + ref( 'a' ) + '|b' ),
		'İİ' + ref( 'a' ) + '&#124;b' );
	var tower = 'İzmir saat kulesi' + ref( 'Kaynak' ) + O + 'w|İzmir Saat Kulesi}}';
	assert.strictEqual( lib.escapeTemplateValue( tower + ' | 2020' ), tower + ' &#124; 2020' );
	// Still matched whatever the case of the closing tag, and with space
	// before its bracket, as MediaWiki matches it.
	assert.strictEqual( lib.skipExtensionTag( '<' + 'ref>a<' + '/REF>|', 0 ), 12 );
	assert.strictEqual( lib.skipExtensionTag( '<' + 'ref>a<' + '/ref >|', 0 ), 13 );
} );

t( 'a location in degrees and minutes is read as the place it names', function () {
	// {{Location}} takes two shapes that cannot be told apart by counting.
	// Reading the first two numbers of the degrees form gave latitude 48,
	// longitude 51 for Notre Dame, which is Kazakhstan, nineteen hundred
	// kilometres away, and nothing was reported as lost. It matters twice
	// over: copying a file already on Commons brings its location onto a
	// whole batch, and a location is also written into the JPEG itself.
	function params( values ) {
		return values.map( function ( value ) {
			return { value: value, positional: true };
		} );
	}
	assert.strictEqual(
		lib.locationFromParams( params( [ '48', '51', '29.6', 'N', '2', '17', '40.2', 'E' ] ) ),
		'48.858222 2.2945', 'Notre Dame, not Kazakhstan' );
	assert.strictEqual(
		lib.locationFromParams( params( [ '22', '54', '30', 'S', '43', '12', '36', 'W' ] ) ),
		'-22.908333 -43.21', 'south and west are negative' );
	assert.strictEqual(
		lib.locationFromParams( params( [ '48', '51', 'N', '2', '17', 'E' ] ) ),
		'48.85 2.283333', 'and the form without seconds' );
	// Decimal still reads as decimal, with or without the options parameter.
	assert.strictEqual(
		lib.locationFromParams( params( [ '48.8582', '2.2945' ] ) ), '48.8582 2.2945' );
	assert.strictEqual(
		lib.locationFromParams( params( [ '48.8582', '2.2945', 'region:FR' ] ) ),
		'48.8582 2.2945' );
	assert.strictEqual( lib.locationFromParams( params( [ 'x', 'y' ] ) ), null,
		'and something that is neither shape is not guessed at' );
	assert.strictEqual( lib.locationFromParams( [] ), null );
	assert.strictEqual( lib.locationFromParams( null ), null );
	// Through the real page reader, which is how it reaches a file.
	var page = [ '=={{int:filedesc}}==', '{{Information',
		'|description={{en|1=Notre Dame}}', '|date=2019-07-04',
		'|source={{own}}', '|author=W', '}}',
		'{{Location|48|51|29.6|N|2|17|40.2|E}}', '',
		'=={{int:license-header}}==', '{{self|cc-by-sa-4.0}}', '' ].join( '\n' );
	assert.strictEqual( lib.fieldsFromWikitext( page, {} ).meta.location,
		'48.858222 2.2945' );
} );

t( 'the coordinates follow the page read back, heading and all', function () {
	// Found 2026-10-16, both halves. Deleting the Location line in the code
	// tab, to keep a home off a file page, left the field holding the old
	// coordinates, and going back to the fields published them again with
	// nothing said. And a Location with a heading or a region came back as
	// the two coordinates alone, on six of twenty-four real pages. Built
	// rather than written, because snippets are copied out of this file and
	// the script's own page on Commons is parsed as wikitext.
	var open = '{' + '{',
		source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// What the tab does with the result. jQuery's extend skips a key whose
	// value is undefined, which is why a reader that never set the key could
	// never clear the field.
	function extend( target, patch ) {
		Object.keys( patch ).forEach( function ( key ) {
			if ( patch[ key ] !== undefined ) {
				target[ key ] = patch[ key ];
			}
		} );
		return target;
	}
	function locations( text ) {
		return text.split( '\n' ).filter( function ( line ) {
			return line.indexOf( open + 'Location' ) !== -1;
		} );
	}
	var meta = { template: 'Information', descriptions: [ { lang: 'en', text: 'A house' } ],
			license: 'self|cc-by-sa-4.0', categories: [ 'Houses' ],
			location: '46.812346 -71.2075' },
		seeded = lib.buildWikitext( { meta: meta } );
	assert.deepStrictEqual( locations( seeded ), [ open + 'Location|46.812346|-71.2075}}' ],
		'the code tab starts from a page that carries them' );
	var edited = seeded.split( '\n' ).filter( function ( line ) {
			return line.indexOf( open + 'Location' ) === -1;
		} ).join( '\n' ),
		parsed = lib.fieldsFromWikitext( edited, meta );
	assert.strictEqual( parsed.meta.location, '', 'THE BUG: the field kept them' );
	assert.ok( parsed.read.some( function ( said ) {
		return said.indexOf( '46.812346 -71.2075' ) !== -1;
	} ), 'and the notice names what was removed' );
	assert.deepStrictEqual( parsed.lost, [] );
	extend( meta, parsed.meta );
	assert.deepStrictEqual( locations( lib.buildWikitext( { meta: meta } ) ), [],
		'so the page goes out without them' );

	// The switch has to put the bytes sent ahead back in the queue, as every
	// other change of location does, or the stash keeps what the old
	// coordinates wrote into the photograph.
	var tab = source.slice( source.indexOf( 'fieldsFromWikitext( row.fRaw.getValue(), m )' ),
		source.indexOf( '// the whole form may be different now' ) );
	assert.ok( tab.indexOf( 'syncExifCoords( job );' ) !== -1 &&
		tab.indexOf( 'syncExifCoords( job );' ) < tab.indexOf( 'saveJob( job );' ),
		'the stash follows a location the code tab moved or removed' );

	// Nothing is said, or changed, about coordinates that were never there.
	var none = lib.fieldsFromWikitext( edited, {} );
	assert.strictEqual( none.meta.location, undefined, 'a page with none reads as none' );
	assert.ok( !none.read.some( function ( said ) {
		return /coordinates/.test( said );
	} ), 'and does not mention them' );
	// Nor about a typed value that could never be published, because the
	// page it was edited from never carried it.
	assert.strictEqual( lib.fieldsFromWikitext( edited, { location: '95 10' } ).meta.location,
		undefined, 'an impossible pair is left for its field to complain about' );
	// A Location that names no point it can read still empties the field, and
	// stays on the page as other information rather than vanishing, so the
	// page carries that one and no other.
	var odd = edited.replace( '\n\n=', '\n' + open + 'Location|somewhere}}\n\n=' ),
		oddMeta = JSON.parse( JSON.stringify( meta ) );
	oddMeta.location = '46.812346 -71.2075';
	var oddBack = lib.fieldsFromWikitext( odd, oddMeta );
	assert.strictEqual( oddBack.meta.location, '' );
	assert.deepStrictEqual( locations( lib.buildWikitext( { meta: extend( oddMeta,
		oddBack.meta ) } ) ), [ open + 'Location|somewhere}}' ] );

	// Everything after the coordinates is kept, once, for as long as the field
	// still names the same point. Once means not also as other information.
	var westminster = [ '==' + open + 'int:filedesc}}==', open + 'Information',
			'|description=' + open + 'en|1=Palace of Westminster}}', '|date=2019-07-04',
			'|source=' + open + 'own}}', '|author=W', '}}',
			open + 'Location|51.4995|-0.1248|heading:265|region:GB}}', '',
			'==' + open + 'int:license-header}}==', open + 'self|cc-by-sa-4.0}}', '' ].join( '\n' ),
		back = lib.fieldsFromWikitext( westminster, {} ),
		out = lib.buildWikitext( { meta: back.meta } );
	assert.deepStrictEqual( locations( out ),
		[ open + 'Location|51.4995|-0.1248|heading:265|region:GB}}' ],
		'THE BUG: the heading and the region were dropped' );
	function moved( location ) {
		var m = JSON.parse( JSON.stringify( back.meta ) );
		m.location = location;
		return locations( lib.buildWikitext( { meta: m } ) );
	}
	assert.deepStrictEqual( moved( '51.4995, -0.1248' ),
		[ open + 'Location|51.4995|-0.1248|heading:265|region:GB}}' ],
		'the same point typed another way is the same point' );
	assert.deepStrictEqual( moved( '48.8582 2.2945' ), [ open + 'Location|48.8582|2.2945}}' ],
		'a heading taken at one place is never published at another' );
	assert.deepStrictEqual( moved( '' ), [], 'and an emptied field publishes none' );
	// Taken out in the code tab, the heading goes with it, so typing the same
	// point again later does not bring back a template that was deleted.
	var deleted = extend( JSON.parse( JSON.stringify( back.meta ) ), lib.fieldsFromWikitext(
		westminster.replace( /\n.*heading:265.*\n/, '\n' ), back.meta ).meta );
	deleted.location = '51.4995 -0.1248';
	assert.deepStrictEqual( locations( lib.buildWikitext( { meta: deleted } ) ),
		[ open + 'Location|51.4995|-0.1248}}' ] );
	// A copy carries the coordinates and leaves the heading with its own file,
	// or one photograph's heading would land on the whole batch. Every field
	// the copy panel offers is ticked here, and none of them is the template
	// as written.
	var target = lib.copyFields( {}, back.meta, lib.COPYABLE.map( function ( f ) {
		return f.key;
	} ) );
	assert.deepStrictEqual( locations( lib.buildWikitext( { meta: target } ) ),
		[ open + 'Location|51.4995|-0.1248}}' ] );
	// The degrees form is the same point, so it too is kept as written.
	var notreDame = westminster.replace( 'Location|51.4995|-0.1248|heading:265|region:GB',
		'Location|48|51|29.6|N|2|17|40.2|E' );
	assert.deepStrictEqual(
		locations( lib.buildWikitext( { meta: lib.fieldsFromWikitext( notreDame, {} ).meta } ) ),
		[ open + 'Location|48|51|29.6|N|2|17|40.2|E}}' ] );
} );

t( 'a line taken out in the code tab empties its field', function () {
	// Found 2026-10-23. Deleting the date line in the code tab, or the author,
	// the source or the description, put the old value back on the way to the
	// fields, since a line that is not there was never read, and the notice
	// named only what was read. The coordinates had the same fault and are
	// tested above. Built rather than written, for the reason given there.
	var open = '{' + '{',
		meta = { template: 'Information', lang: 'es',
			descriptions: [ { lang: 'es', text: 'Una casa' } ], date: '2026-07-10',
			source: 'Own words', author: 'W', license: 'self|cc-by-sa-4.0',
			categories: [ 'Houses' ] },
		page = lib.buildWikitext( { meta: meta } );
	function without( text, starts ) {
		return text.split( '\n' ).filter( function ( line ) {
			return !starts.some( function ( start ) {
				return line.indexOf( start ) === 0;
			} );
		} ).join( '\n' );
	}
	// What the tab does with the result, see the test above.
	function extended( patch ) {
		var target = JSON.parse( JSON.stringify( meta ) );
		Object.keys( patch ).forEach( function ( key ) {
			if ( patch[ key ] !== undefined ) {
				target[ key ] = patch[ key ];
			}
		} );
		return target;
	}
	var back = lib.fieldsFromWikitext( without( page, [ '|date=', '|author=' ] ), meta );
	assert.deepStrictEqual( {
		date: back.meta.date, author: back.meta.author, source: back.meta.source
	}, { date: '', author: '', source: 'Own words' },
	'THE BUG: the date and the author that were taken out came back' );
	assert.ok( back.read.indexOf( 'no date or author, so those fields were emptied' ) !== -1,
		'and the notice says so: ' + back.read.join( ', ' ) );
	assert.deepStrictEqual( back.lost, [], 'as something read, not as something lost' );
	var out = lib.buildWikitext( { meta: extended( back.meta ) } ).split( '\n' );
	assert.ok( out.indexOf( '|date=' ) !== -1 && out.indexOf( '|author=' ) !== -1,
		'so the page goes out with both empty: ' + out.join( ' / ' ) );
	// The description goes the way one emptied by hand goes, its language
	// kept, so the file is held for having none.
	var bare = lib.fieldsFromWikitext( without( page, [ '|description=' ] ), meta ).meta;
	assert.deepStrictEqual( {
		descriptions: bare.descriptions, description: bare.description, lang: bare.lang
	}, { descriptions: [], description: '', lang: 'es' }, 'the description line taken out' );
	assert.strictEqual( lib.hasDescription( extended( bare ) ), false,
		'leaves no description' );
	// Which line carries which field is the template's own. Artwork calls the
	// author the artist.
	var art = page.replace( open + 'Information', open + 'Artwork' )
		.replace( '|author=W', '|artist=W' );
	assert.strictEqual( lib.fieldsFromWikitext( art, meta ).meta.author, 'W',
		'an artist line is where the author is' );
	// A copy from a file on Commons is read with no fields at all, and there a
	// missing line is still nothing to copy.
	assert.strictEqual(
		lib.fieldsFromWikitext( without( page, [ '|date=' ] ), {} ).meta.date, undefined,
		'a copy from Commons reads a missing line as nothing' );

	// And through the tab itself, which is where it happens.
	var h = formHarness(),
		row = h.row( JSON.parse( JSON.stringify( meta ) ) );
	row.tabs.choose( 'code' );
	row.fRaw.setValue( without( row.fRaw.getValue(), [ '|date=' ] ) );
	row.tabs.choose( 'fields' );
	assert.deepStrictEqual( {
		stored: row.job.meta.date, shown: row.fDate.getValue(), tab: row.tabs.selected
	}, { stored: '', shown: '', tab: 'fields' }, 'the box comes back empty' );
	assert.ok( /no date, so that field was emptied/.test( h.state.notices.join( '\n' ) ),
		h.state.notices.join( '\n' ) );
} );

t( 'a description in several languages comes back as several languages', function () {
	assert.deepStrictEqual(
		lib.descriptionsFromWikitext( '{{es|1=Río}}{{en|1=River}}' ),
		[ { lang: 'es', text: 'Río' }, { lang: 'en', text: 'River' } ] );
} );

t( 'a description that is anything else is kept exactly as written', function () {
	assert.deepStrictEqual( lib.descriptionsFromWikitext( '{{Multilingual|es=Río}}' ),
		[ { lang: '', text: '{{Multilingual|es=Río}}' } ] );
	assert.deepStrictEqual( lib.descriptionsFromWikitext( 'plain text' ),
		[ { lang: '', text: 'plain text' } ] );
	assert.deepStrictEqual( lib.descriptionsFromWikitext( '{{en|1=A}} and more' ),
		[ { lang: '', text: '{{en|1=A}} and more' } ], 'text between templates is not a list' );
} );

t( 'a page this tool wrote reads back into exactly the same page', function () {
	var meta = { filename: 'A.jpg', template: 'Information',
		descriptions: [ { lang: 'es', text: 'Río Orinoco' }, { lang: 'en', text: 'Orinoco' } ],
		date: '2019-07-04', source: '{{own}}', author: 'Wilfredor',
		license: 'self|cc-by-sa-4.0', categories: [ 'Rivers of Venezuela' ],
		location: '8.1 -63.5', extra: '{{Panorama}}' };
	var page = lib.buildWikitext( { meta: meta } ),
		back = lib.fieldsFromWikitext( page, meta );
	assert.strictEqual( back.meta.license, 'self|cc-by-sa-4.0' );
	assert.strictEqual( back.meta.location, '8.1 -63.5' );
	assert.strictEqual( back.meta.extra, '{{Panorama}}',
		'a template below the licence is not a licence' );
	assert.deepStrictEqual( back.meta.categories, [ 'Rivers of Venezuela' ] );
	assert.deepStrictEqual( back.meta.descriptions, meta.descriptions );
	assert.strictEqual( lib.buildWikitext( { meta: Object.assign( {}, meta, back.meta ) } ),
		page, 'the round trip must not rewrite the page' );
	assert.deepStrictEqual( back.lost, [] );
} );

t( 'the languages can be published in alphabetical order, if asked', function () {
	// RoyZuo, 2026-09-19: "i prefer lang templates sorted alphabetically ...
	// instead of whatever order i happen to write descriptions in", and in the
	// same breath "not sure how other users think about this". So it is a
	// setting, and it is off: the first language is often chosen on purpose.
	var meta = { descriptions: [
		{ lang: 'ga', text: 'C' }, { lang: 'en', text: 'A' }, { lang: 'fr', text: 'B' }
	] };
	lib.setSettings( {} );
	assert.strictEqual( lib.descriptionWikitext( meta ),
		'{{ga|1=C}}\n{{en|1=A}}\n{{fr|1=B}}', 'as written, by default' );
	lib.setSettings( { sortLanguages: true } );
	assert.strictEqual( lib.descriptionWikitext( meta ),
		'{{en|1=A}}\n{{fr|1=B}}\n{{ga|1=C}}', 'and ordered when it is asked for' );
	// The order in the file itself is untouched, so turning the setting off
	// gives the typed order back rather than a list that has been re-sorted.
	assert.deepStrictEqual( meta.descriptions.map( function ( d ) {
		return d.lang;
	} ), [ 'ga', 'en', 'fr' ], 'sorted for the page, not in the file' );
	// Codes are compared lower case, and a missing one counts as English.
	lib.setSettings( { sortLanguages: true } );
	assert.strictEqual( lib.descriptionWikitext( { descriptions: [
		{ lang: 'PT', text: 'p' }, { lang: 'de', text: 'd' }
	] } ), '{{de|1=d}}\n{{pt|1=p}}' );
	lib.setSettings( null );
} );

t( 'each language sits on its own line in the page', function () {
	// RoyZuo, 2026-09-19: "i find it easier to read wikitext if each lang
	// template is on its own new line". The page is read by people too.
	var page = lib.buildWikitext( { meta: { filename: 'A.jpg',
		descriptions: [ { lang: 'en', text: 'A river' },
			{ lang: 'fr', text: 'Une riviere' } ],
		license: 'self|cc-by-sa-4.0' } } );
	assert.ok( page.indexOf( '|description={{en|1=A river}}\n{{fr|1=Une riviere}}\n' ) !== -1,
		page );
	assert.ok( page.indexOf( '}}{{fr' ) === -1, 'nothing runs the two together' );
	// And the parameter after it is still a parameter, not part of the
	// description: a newline inside a value is where a round trip goes wrong.
	var back = lib.fieldsFromWikitext( page, {} );
	assert.deepStrictEqual( back.meta.descriptions,
		[ { lang: 'en', text: 'A river' }, { lang: 'fr', text: 'Une riviere' } ] );
	assert.strictEqual( lib.buildWikitext( { meta: back.meta } ), page,
		'and writing it out again changes nothing' );
} );

t( 'a template the form never heard of survives the round trip whole', function () {
	var page = [
		'=={{int:filedesc}}==',
		'{{Art photo',
		'|photographer=Wilfredor',
		'|title={{en|1=A bridge}}',
		'|description={{en|1=Steel bridge}}',
		'|dimensions=3000 x 2000',
		'}}',
		'',
		'=={{int:license-header}}==',
		'{{cc-by-sa-4.0}}',
		'',
		'[[Category:Bridges|Orinoco]]'
	].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} );
	assert.strictEqual( back.meta.template, 'Art photo' );
	assert.deepStrictEqual( back.meta.params,
		{ photographer: 'Wilfredor', title: '{{en|1=A bridge}}', dimensions: '3000 x 2000' },
		'every parameter the form has no field for is carried as itself' );
	assert.deepStrictEqual( back.meta.categories, [ 'Bridges' ],
		'the sort key is not part of the category name' );
	var out = lib.buildWikitext( { meta: back.meta } );
	assert.ok( out.indexOf( '|dimensions=3000 x 2000' ) !== -1 );
	assert.ok( out.indexOf( '|source=' ) === -1,
		'no parameter is invented for a template that never had one' );
	assert.strictEqual( lib.buildWikitext( { meta: lib.fieldsFromWikitext( out, {} ).meta } ),
		out, 'reading it again changes nothing' );
} );

t( 'a heading is not a licence', function () {
	var back = lib.fieldsFromWikitext(
		'=={{int:filedesc}}==\n{{Information|description=A}}\n' +
		'=={{int:license-header}}==\n{{PD-old}}', {} );
	assert.strictEqual( back.meta.license, lib.CUSTOM_LICENSE );
	assert.strictEqual( back.meta.licenseCustom, '{{PD-old}}',
		'{{int:license-header}} is a magic word, not a template' );
} );

t( 'a page with no licence says so instead of inventing one', function () {
	var back = lib.fieldsFromWikitext( '{{Information|description=A}}', {} );
	assert.strictEqual( back.meta.license, undefined );
	assert.strictEqual( back.lost.length, 1 );
} );

t( 'a pipe typed into a field survives being written and read', function () {
	var meta = { template: 'Information', descriptions: [ { lang: 'en', text: 'a|b' } ],
		license: 'self|cc-by-sa-4.0', categories: [] };
	var page = lib.buildWikitext( { meta: meta } );
	assert.ok( page.indexOf( '&#124;' ) !== -1, 'the pipe is escaped on the way out' );
	assert.strictEqual(
		lib.fieldsFromWikitext( page, meta ).meta.descriptions[ 0 ].text, 'a|b' );
} );

t( 'an escaped pipe is turned back only where the escape would put it back', function () {
	// Found 2026-10-16 on a video2commons import, the shape of
	// File:2020-01-08 Con El Mazo Dando - Programa 282.webm at revision
	// 1217936614. Every escaped pipe was turned back into a pipe on the way
	// in, but the escape only writes one at the top level of a value it
	// wraps. So the description, which is published exactly as written, and
	// the From YouTube template in the source, where the escape never
	// reaches, both went out with a real pipe. The description lost what
	// came after it, and the second unnamed parameter of the source replaced
	// the video ID. Built rather than written, because snippets are copied
	// out of this file and the script's own page on Commons is parsed as
	// wikitext.
	var open = '{' + '{',
		bar = '&#124;',
		title = 'Con El Mazo Dando ' + bar + ' 08/01/2020',
		youtube = open + 'From YouTube|1=IZjgCr5xdq0|2=' + title + '}}',
		page = [ '==' + open + 'int:filedesc}}==', open + 'Information',
			'|description=' + title, '|date=2020-01-08', '|source=' + youtube,
			'|author=Venezolana de Televisión', '|permission=', '|other_versions=',
			'|other_fields=', '}}', '', '==' + open + 'int:license-header}}==',
			open + 'PD-VenezuelaGov}}', open + 'LicenseReview}}', '',
			'[' + '[Category:Con El Mazo Dando]]',
			'[' + '[Category:Uploaded with video2commons]]' ].join( '\n' );
	function params( text, name ) {
		return lib.templateParams( lib.topLevelTemplates( text ).filter( function ( t ) {
			return t.name === name;
		} )[ 0 ].parts );
	}
	function values( list, name ) {
		return list.filter( function ( p ) {
			return p.name === name;
		} ).map( function ( p ) {
			return p.value;
		} );
	}
	var back = lib.fieldsFromWikitext( page, {} ),
		out = lib.buildWikitext( { meta: back.meta } ),
		info = params( out, 'Information' );
	assert.deepStrictEqual( info.filter( function ( p ) {
		return p.positional;
	} ), [], 'THE BUG: the description was cut at its pipe' );
	assert.deepStrictEqual( values( info, 'description' ), [ title ] );
	assert.deepStrictEqual( params( values( info, 'source' )[ 0 ], 'From YouTube' ), [
		{ name: '1', value: 'IZjgCr5xdq0', positional: false },
		{ name: '2', value: title, positional: false } ],
	'THE BUG: a second 1 replaced the video ID' );
	// Every parameter with something in it says what the page said.
	params( page, 'Information' ).forEach( function ( p ) {
		if ( p.value ) {
			assert.deepStrictEqual( values( info, p.name ), [ p.value ], p.name );
		}
	} );
	assert.strictEqual( lib.buildWikitext( { meta: lib.fieldsFromWikitext( out, {} ).meta } ),
		out, 'and reading it again changes nothing' );

	// The other two shapes a description is kept as written in.
	[ open + 'Multilingual description|en=a ' + bar + ' b}}',
		open + 'en|1=a ' + bar + ' b}} (note)' ].forEach( function ( description ) {
		var meta = lib.fieldsFromWikitext(
			open + 'Information|description=' + description + '}}', {} ).meta;
		assert.strictEqual( lib.descriptionWikitext( meta ), description, description );
	} );
	// In a list of languages the top-level one is a pipe to the editor, and
	// one inside a link template stays what it is.
	var entry = 'see ' + open + 'w|A' + bar + 'B}} and a ' + bar + ' here',
		listed = lib.descriptionsFromWikitext( open + 'en|1=' + entry + '}}' );
	assert.deepStrictEqual( listed,
		[ { lang: 'en', text: 'see ' + open + 'w|A' + bar + 'B}} and a | here' } ] );
	assert.strictEqual( lib.descriptionWikitext( { descriptions: listed } ),
		open + 'en|1=' + entry + '}}' );

	// The two walks undo each other, whichever side starts, brackets that do
	// not balance and extension tags included.
	var tag = '<' + 'nowiki>', untag = '</' + 'nowiki>';
	[ 'a | b', 'a | b [[X|Y]] c | d', ']]a|b', '[[a|b', 'x ' + open + 'w|A|B}} | y',
		tag + 'a | b' + untag + ' | c', '' ].forEach( function ( typed ) {
		assert.strictEqual( lib.unescapeTemplateValue( lib.escapeTemplateValue( typed ) ),
			typed, typed );
	} );
	[ 'a ' + bar + ' b', open + 'w|A' + bar + 'B}}', '[[X|Y ' + bar + ' Z]]',
		']]a' + bar + 'b', tag + 'a ' + bar + ' b' + untag ].forEach( function ( written ) {
		assert.strictEqual( lib.escapeTemplateValue( lib.unescapeTemplateValue( written ) ),
			written, written );
	} );
} );

/* ------------------------------------------------------------- templates */

t( 'the default template is Information', function () {
	assert.strictEqual( lib.templateFor( { meta: {} } ), 'Information' );
	assert.strictEqual( lib.templateFor( { meta: { template: 'Art photo' } } ),
		'Art photo', 'a template the list never heard of is still a template' );
	assert.strictEqual( lib.templateFor( { meta: { template: '}}[[Category:X]]' } } ),
		'Category:X', 'a name can never end the template it opens' );
} );

t( 'a template outside the list is described like the ones in it', function () {
	var spec = lib.templateSpec( 'Art photo' );
	assert.strictEqual( spec.custom, true );
	assert.strictEqual( spec.map.description, 'description' );
	assert.deepStrictEqual( spec.tail, [], 'nothing is invented for it' );
	assert.strictEqual( lib.templateSpec( 'information' ), lib.templateSpec( 'Information' ),
		'MediaWiki ignores the case of the first letter and so does this' );
} );

t( 'each template gets its own parameter names', function () {
	var meta = { description: 'A river', date: '2019-07-04', source: '{{own}}',
		author: 'Wilfredor', categories: [] };
	function textFor( name ) {
		return lib.buildWikitext( { meta: Object.assign( {}, meta, { template: name } ) } );
	}
	assert.ok( textFor( 'Information' ).indexOf( '|author=Wilfredor' ) !== -1 );
	assert.ok( textFor( 'Photograph' ).indexOf( '|photographer=Wilfredor' ) !== -1,
		'{{Photograph}} calls it photographer' );
	assert.ok( textFor( 'Artwork' ).indexOf( '|artist=Wilfredor' ) !== -1 );
	// {{Book}} capitalises its parameters, and a lowercase one is ignored.
	assert.ok( textFor( 'Book' ).indexOf( '|Author=Wilfredor' ) !== -1 );
	assert.ok( textFor( 'Book' ).indexOf( '|Description={{en|1=A river}}' ) !== -1 );
} );

t( 'the template name itself opens the block', function () {
	[ 'Information', 'Photograph', 'Artwork', 'Book' ].forEach( function ( name ) {
		var text = lib.buildWikitext( { meta: { template: name, description: 'x',
			categories: [] } } );
		assert.ok( text.indexOf( '{{' + name + '\n' ) !== -1, name );
	} );
} );

t( 'every offered template is real and carries a mapping', function () {
	Object.keys( lib.TEMPLATES ).forEach( function ( name ) {
		var spec = lib.TEMPLATES[ name ];
		[ 'description', 'date', 'source', 'author' ].forEach( function ( key ) {
			assert.ok( spec.map[ key ], name + ' has no mapping for ' + key );
		} );
		assert.ok( spec.label, name + ' has no label' );
	} );
} );

/* ---------------------------------------------------------- template values */

t( 'a pipe typed in a description does not become a template parameter', function () {
	var text = lib.buildWikitext( { meta: {
		description: 'Caracas, 1998 | scanned from a print', categories: [] } } );
	assert.ok( text.indexOf( 'Caracas, 1998 &#124; scanned' ) !== -1 );
	assert.strictEqual( text.indexOf( '1998 | scanned' ), -1 );
} );

t( 'a pipe inside a wikilink or a template is left alone', function () {
	assert.strictEqual(
		lib.escapeTemplateValue( 'see [[Commons:Village pump|the thread]]' ),
		'see [[Commons:Village pump|the thread]]' );
	assert.strictEqual(
		lib.escapeTemplateValue( '{{en|1=hello}}' ), '{{en|1=hello}}' );
	assert.strictEqual(
		lib.escapeTemplateValue( 'a | b [[X|Y]] c | d' ),
		'a &#124; b [[X|Y]] c &#124; d', 'only the top-level ones' );
} );

t( 'survives unbalanced brackets without hanging or throwing', function () {
	assert.strictEqual( lib.escapeTemplateValue( '[[a|b' ), '[[a|b' );
	assert.strictEqual( lib.escapeTemplateValue( ']]a|b' ), ']]a&#124;b' );
	assert.strictEqual( lib.escapeTemplateValue( '' ), '' );
	assert.strictEqual( lib.escapeTemplateValue( null ), '' );
} );

/* ------------------------------------------------------------ nearby items */

t( 'reads coordinates from whatever separator was typed', function () {
	assert.deepStrictEqual( lib.jobCoords( { meta: { location: '46.8117 -71.2047' } } ),
		{ lat: 46.8117, lon: -71.2047 } );
	assert.deepStrictEqual( lib.jobCoords( { meta: { location: ' 10.5, -66.9 ' } } ),
		{ lat: 10.5, lon: -66.9 } );
} );

t( 'refuses anything that is not a coordinate pair', function () {
	[ '', 'somewhere', '10.5', '10.5 -66.9 3', 'a b' ].forEach( function ( bad ) {
		assert.strictEqual( lib.jobCoords( { meta: { location: bad } } ), null,
			JSON.stringify( bad ) );
	} );
} );

t( 'a location with an empty half is not a pair, so it is neither published ' +
	'nor written into the photo', function () {
	// Found 2026-10-16. A latitude copied out of one spreadsheet cell keeps
	// its comma, the split leaves an empty string beside it, and isFinite
	// counts an empty string as 0. The file went out at longitude 0 and its
	// own GPS was rewritten to match.
	[ '10.5,', ',10.5', ',', '10.4806, ', ', -66.9' ].forEach( function ( bad ) {
		var job = { meta: { description: 'x', categories: [], location: bad },
			exifNow: { coords: '10.480600 -66.903600' } };
		assert.strictEqual( lib.jobCoords( job ), null, JSON.stringify( bad ) );
		assert.strictEqual( lib.buildWikitext( job ).indexOf( 'Location' ), -1,
			JSON.stringify( bad ) + ' publishes no location at all' );
		assert.strictEqual( lib.exifCoordEdits( job ), null,
			JSON.stringify( bad ) + ' leaves the GPS in the photo alone' );
	} );
	// A comma with a number on each side of it is still a separator.
	assert.deepStrictEqual( lib.jobCoords( { meta: { location: '10.4806,-66.9036' } } ),
		{ lat: 10.4806, lon: -66.9036 } );
} );

t( 'builds a query in longitude latitude order, as WKT requires', function () {
	var q = lib.nearbyQuery( 46.8117, -71.2047, 0.4 );
	assert.ok( q.indexOf( 'Point(-71.2047 46.8117)' ) !== -1,
		'a swapped pair would search the wrong hemisphere' );
	assert.ok( /FILTER NOT EXISTS \{ \?item wdt:P18/.test( q ), 'only items with no image' );
	assert.ok( q.indexOf( 'wikibase:radius "0.4"' ) !== -1 );
	assert.ok( /ORDER BY \?dist/.test( q ), 'nearest first' );
} );

t( 'excludes Wikimedia categories from the suggestions', function () {
	// Q4167836 is "Wikimedia category"; those carry coordinates too.
	assert.ok( lib.nearbyQuery( 1, 2, 0.4 ).indexOf( 'wd:Q4167836' ) !== -1 );
} );

t( 'turns a SPARQL answer into items with a distance in metres', function () {
	var items = lib.parseSparqlItems( { results: { bindings: [
		{ item: { value: 'http://www.wikidata.org/entity/Q16665636' },
			itemLabel: { value: 'Musée des Ursulines' }, dist: { value: '0.0812' } },
		{ item: { value: 'http://www.wikidata.org/entity/Q8077976' },
			dist: { value: '0.25' } }
	] } } );
	assert.deepStrictEqual( items[ 0 ],
		{ qid: 'Q16665636', label: 'Musée des Ursulines', metres: 81 } );
	assert.strictEqual( items[ 1 ].label, 'Q8077976', 'falls back to the id' );
} );

t( 'survives an empty or malformed answer', function () {
	assert.deepStrictEqual( lib.parseSparqlItems( null ), [] );
	assert.deepStrictEqual( lib.parseSparqlItems( {} ), [] );
	assert.deepStrictEqual( lib.parseSparqlItems( { results: { bindings: [
		{ item: { value: 'http://example.org/not-an-item' } }
	] } } ), [], 'anything that is not a Q-id is dropped' );
} );

/**
 * Run the real suspectHemisphere() against a query service made of a list of
 * places. Like WDQS it reads the centre, the radius and any filter on P18 out
 * of the query it is sent, and it answers a COUNT with a number and anything
 * else with the items it found, so it tells the truth whichever query it is
 * asked. `odd` may answer a request itself, the way a failing service would.
 */
function hemisphereCheck( places, odd ) {
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		// From the constants, so that the address asked is the script's own.
		from = source.indexOf( '\tvar WDQS = ' ),
		to = source.indexOf( '\t/** Coordinates of a job, from its EXIF or from what was typed. */' ),
		urls = [];
	assert.ok( from !== -1 && to > from, 'could not cut the hemisphere check' );
	// Great-circle distance in kilometres, which is what wikibase:around measures.
	function km( a, b ) {
		var rad = Math.PI / 180,
			h = Math.pow( Math.sin( ( b.lat - a.lat ) * rad / 2 ), 2 ) +
				Math.cos( a.lat * rad ) * Math.cos( b.lat * rad ) *
				Math.pow( Math.sin( ( b.lon - a.lon ) * rad / 2 ), 2 );
		return 12742 * Math.asin( Math.sqrt( h ) );
	}
	var $ = {
		ajax: function ( options ) {
			var query = options.data.query,
				point = /Point\(([-\d.]+) ([-\d.]+)\)/.exec( query ),
				centre = { lon: Number( point[ 1 ] ), lat: Number( point[ 2 ] ) },
				radius = Number( /wikibase:radius "([\d.]+)"/.exec( query )[ 1 ] ),
				imageless = /FILTER NOT EXISTS \{ \?item wdt:P18 /.test( query ),
				found = places.filter( function ( place ) {
					return km( centre, place ) <= radius && !( imageless && place.image );
				} ),
				instead = odd && odd( centre );
			urls.push( options.url );
			if ( instead ) {
				return instead;
			}
			return fakeDeferred().resolve( /COUNT\(/.test( query ) ?
				{ results: { bindings: [ { n: { type: 'literal',
					value: String( found.length ) } } ] } } :
				{ results: { bindings: found.map( function ( place ) {
					return { item: { value: 'http://www.wikidata.org/entity/' + place.qid } };
				} ) } } ).promise();
		},
		// As much of $.when as two counts need, each answered with one value.
		when: function () {
			var all = Array.prototype.slice.call( arguments ),
				together = fakeDeferred(),
				values = [],
				left = all.length;
			all.forEach( function ( promise, i ) {
				promise.then( function ( value ) {
					values[ i ] = value;
					left--;
					if ( !left ) {
						together.resolve.apply( null, values );
					}
				}, together.reject );
			} );
			return together.promise();
		}
	};
	var suspect = new Function( '$', [
		source.slice( from, to ),
		'return suspectHemisphere;'
	].join( '\n' ) )( $ );
	return function ( at ) {
		var answer = 'no answer';
		suspect( at ).then( function ( better ) {
			answer = better;
		} );
		assert.ok( urls.length === 2 && urls.every( function ( url ) {
			return url === 'https://query.wikidata.org/sparql';
		} ), 'two questions, both to the query service and nowhere else' );
		return answer;
	};
}

t( 'the hemisphere check counts what stands there, not only what still lacks a picture',
	function () {
		// Found 2026-10-17. The count borrowed the query of the suggestion
		// list, which leaves out every item with an image, so a village whose
		// items were all illustrated counted as empty. One item with no image
		// at the mirrored longitude was then enough for the row to say that
		// nothing at all stood there, and to offer to write the wrong
		// hemisphere into the description and into the photograph.
		var village = [
			{ qid: 'Q1', lat: 43.6004, lon: -3.8770, image: true },
			{ qid: 'Q2', lat: 43.5998, lon: -3.8779, image: true },
			{ qid: 'Q3', lat: 43.6010, lon: -3.8760, image: true },
			{ qid: 'Q4', lat: 43.6003, lon: 3.8775 }
		];
		assert.strictEqual( hemisphereCheck( village )( { lat: 43.6002, lon: -3.8772 } ),
			null, 'THE BUG: a village whose items all have a picture is not an empty place' );

		// What the check is for. A park in Quebec written with E where W was
		// meant puts the photograph where nothing stands at all, and its
		// mirror is counted whole, a picture or none, as the warning says.
		var park = [
				{ qid: 'Q5', lat: 46.7925, lon: -71.2511, image: true },
				{ qid: 'Q6', lat: 46.7931, lon: -71.2502 }
			],
			wrong = { lat: 46.7928, lon: 71.2507 };
		assert.deepStrictEqual( hemisphereCheck( park )( wrong ),
			{ lat: 46.7928, lon: -71.2507, found: 2 },
			'a point with nothing around it is still offered its mirror' );

		// Not knowing is not zero, however the not knowing arrives.
		assert.strictEqual( hemisphereCheck( park, function ( centre ) {
			return centre.lon > 0 ? fakeDeferred().reject( 'http' ).promise() : null;
		} )( wrong ), null, 'a request that failed counts as unknown' );
		assert.strictEqual( hemisphereCheck( park, function ( centre ) {
			return centre.lon > 0 ?
				fakeDeferred().resolve( { results: { bindings: [] } } ).promise() : null;
		} )( wrong ), null, 'and so does an answer that names no number' );
	} );

/*
 * One row's nearby strip, its P18 buttons, the hemisphere warning and the
 * sweep that takes published rows off the list, cut out of the source and run
 * against stand-ins for OOUI, jQuery and the two services. Nothing answers
 * until a test says so, which is how an answer can be made to land after the
 * location has moved.
 */
function nearbyHarness( settings ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	// What an element says and holds, and whether it is shown. That is all
	// the strip needs of how it looks.
	function element() {
		var el = { shown: true, words: '', kids: [] };
		el.addClass = el.attr = function () {
			return el;
		};
		el.hide = function () {
			el.shown = false;
			return el;
		};
		el.show = function () {
			el.shown = true;
			return el;
		};
		el.is = function ( what ) {
			return what === ':visible' && el.shown;
		};
		el.css = function ( name ) {
			return name === 'display' && !el.shown ? 'none' : 'block';
		};
		el.text = function ( words ) {
			el.words = words;
			el.kids = [];
			return el;
		};
		el.empty = function () {
			return el.text( '' );
		};
		el.append = function () {
			el.kids = el.kids.concat( Array.prototype.slice.call( arguments ) );
			return el;
		};
		return el;
	}
	function Button( config ) {
		this.label = config.label;
		this.disabled = !!config.disabled;
		this.title = config.title || '';
		this.handlers = [];
		this.$element = { button: this };
	}
	Button.prototype.on = function ( event, fn ) {
		this.handlers.push( fn );
		return this;
	};
	Button.prototype.emit = function () {
		var given = Array.prototype.slice.call( arguments, 1 );
		this.handlers.forEach( function ( fn ) {
			fn.apply( null, given );
		} );
	};
	// What a pointer can do. OOUI emits nothing for a disabled button.
	Button.prototype.press = function () {
		if ( !this.disabled ) {
			this.emit( 'click' );
		}
	};
	Button.prototype.setDisabled = function ( disabled ) {
		this.disabled = !!disabled;
		return this;
	};
	Button.prototype.isDisabled = function () {
		return this.disabled;
	};
	Button.prototype.setLabel = function ( label ) {
		this.label = label;
		return this;
	};
	Button.prototype.getLabel = function () {
		return this.label;
	};
	Button.prototype.setTitle = function ( title ) {
		this.title = title;
		return this;
	};
	Button.prototype.toggle = function () {
		return this;
	};
	function Message( config ) {
		this.$element = { message: config.label };
	}
	var state = { rows: {}, timers: [], asked: [], hemisphere: [], writes: [],
		notices: [], synced: [], deleted: [], log: [] };
	var env = new Function( 'state', 'lib', 'fakeDeferred', 'settings', 'stand', [
		'var STATES = lib.STATES, rows = state.rows, jobs = [], blobs = {},',
		'    TIDY_MS = 4000, NEARBY_RADIUS_KM = 0.4, tidyTimer = null,',
		'    lastTicked = null, imagedItems = {}, p18Writing = {},',
		'    jobCoords = lib.jobCoords, plural = lib.plural, $ = stand.$,',
		'    OO = { ui: { ButtonWidget: stand.Button, MessageWidget: stand.Message } },',
		'    URL = { revokeObjectURL: function () {} },',
		'    mw = { notify: function ( text ) { state.notices.push( String( text ) ); } },',
		'    dialog = { clearButton: new stand.Button( {} ) }, dlg = dialog;',
		// The sweep waits for the test, not for the clock.
		'var setTimeout = function ( fn ) {',
		'    state.timers.push( fn ); return state.timers.length; };',
		'function logEvent( text ) { state.log.push( text ); }',
		'function updateSummary() {}',
		'function saveJob() {}',
		'function deleteJob( id ) { state.deleted.push( id ); }',
		'function syncExifCoords( job ) { state.synced.push( job.id ); }',
		// Wikidata and the query service answer when the test says so.
		'function findNearby( job ) { var answer = fakeDeferred();',
		'    state.asked.push( { where: job.meta.location, answer: answer } );',
		'    return answer.promise(); }',
		'function suspectHemisphere( at ) { var answer = fakeDeferred();',
		'    state.hemisphere.push( { at: at, answer: answer } );',
		'    return answer.promise(); }',
		'function setP18( qid, filename ) { var answer = fakeDeferred();',
		'    state.writes.push( { qid: qid, filename: filename, answer: answer } );',
		'    return answer.promise(); }',
		'function Row( job ) { this.job = job; }',
		'Row.prototype.refreshStatus = function () {};',
		'Row.prototype.rebuildForm = function () { build( this ); };',
		// What the bins ask of a row, the real one. These rows draw no menus.
		cut( '\tRow.prototype.dropMenus = function () {',
			'\t/**\n\t * Offer the mirrored coordinates' ),
		// What buildForm does to the strip, the reset at its top included.
		'function build( row ) { var job = row.job; ( function () {',
		cut( '\t\t// A rebuild makes a fresh, empty $nearby;', '\t\tvar row = this,' ),
		cut( "\t\tthis.$nearby = $( '<div>' ).addClass( 'cbu-nearby' ).hide();",
			'\t\tvar dateGroup = new OO.ui.Widget' ),
		'}.call( row ) ); }',
		cut( '\tfunction markItemImaged(', '\tfunction findNearby( job ) {' ),
		cut( '\tfunction tidySoon() {',
			'\t/** Everything the settings decide about what is on screen. */' ),
		cut( '\tfunction metaWritable( job ) {',
			'\t/** The ticked files that can still be written to. */' ),
		cut( '\tRow.prototype.updateNearbyVisibility = function () {',
			'\t/**\n\t * Lay the EXIF section out again' ),
		cut( '\tRow.prototype.checkHemisphere = function () {',
			'\t/**\n\t * Keep the page panel honest.' ),
		cut( "\t\tdlg.clearButton.on( 'click', function",
			'\t\tdlg.summary = new OO.ui.LabelWidget' ),
		'return { Row: Row, build: build, tidySoon: tidySoon, imagedItems: imagedItems,',
		'    clearButton: dialog.clearButton, jobs: function () { return jobs; } };'
	].join( '\n' ) )( state, lib, fakeDeferred, settings || lib.parseSettings( '{}' ),
		{ $: element, Button: Button, Message: Message } );
	env.state = state;
	// A row as the user leaves it before publishing, drawn and unfolded,
	// with its strip built but shut.
	env.row = function ( id, location, status ) {
		var job = { id: id, state: status || lib.STATES.NEW,
				meta: { filename: id + '.jpg', location: location } },
			row = new env.Row( job );
		row.expanded = true;
		row.panel = { $element: { remove: function () {} } };
		env.build( row );
		state.rows[ id ] = row;
		env.jobs().push( job );
		return row;
	};
	// The strip opened, and Wikidata's answer about the point arrived.
	env.open = function ( row, items ) {
		var before = state.asked.length;
		row.nearbyToggle.press();
		assert.strictEqual( state.asked.length, before + 1, 'opening the strip asks Wikidata' );
		state.asked[ before ].answer.resolve( items );
		return row;
	};
	// The sweeps that are due, run as the clock would run them.
	env.wait = function () {
		var due = state.timers;
		state.timers = [];
		due.forEach( function ( fn ) {
			fn();
		} );
	};
	return env;
}

/** Everything a stand-in element says, the labels of its buttons included. */
function said( el ) {
	if ( el.button ) {
		return el.button.label;
	}
	if ( el.message !== undefined ) {
		return el.message;
	}
	return [ el.words ].concat( el.kids.map( said ) ).join( ' ' );
}

/** The buttons a stand-in element holds. */
function buttonsIn( el ) {
	if ( el.button ) {
		return [ el.button ];
	}
	return ( el.kids || [] ).reduce( function ( all, kid ) {
		return all.concat( buttonsIn( kid ) );
	}, [] );
}

t( 'the nearby strip forgets a list asked about a point the file has left', function () {
	// Found 2026-10-17. Typing another location, or copying one in from
	// another row, left the old point's list on screen, and closing and
	// reopening the strip showed it again without asking, so its buttons
	// offered this photograph to items near a place it was not taken.
	var env = nearbyHarness(),
		asked = env.state.asked,
		row = env.open( env.row( 'a', '10.5 -66.9' ), [
			{ qid: 'Q1', label: 'Old place A', metres: 50 },
			{ qid: 'Q2', label: 'Old place B', metres: 100 }
		] );
	assert.ok( /Old place A/.test( said( row.$nearby ) ), 'the strip lists the first point' );
	assert.strictEqual( row.nearbyButtons.length, 2, 'one button for each item' );

	row.job.meta.location = '46.8122 -71.2050';
	row.updateNearbyVisibility();            // what the Location box runs on a change
	assert.ok( !/Old place/.test( said( row.$nearby ) ) && !row.$nearby.shown,
		'THE BUG: the old list goes once the point moves' );
	assert.deepStrictEqual( row.nearbyButtons, [],
		'and so do its buttons, which markItemImaged and refreshStatus would go on touching' );
	assert.strictEqual( asked.length, 1, 'nothing is asked while the location is typed' );
	env.open( row, [ { qid: 'Q3', label: 'New place', metres: 20 } ] );
	assert.strictEqual( asked[ 1 ].where, '46.8122 -71.2050', 'reopening asks about the new point' );
	assert.ok( /New place/.test( said( row.$nearby ) ), 'and draws the answer' );

	// A move the cache cannot tell apart keeps the list, since asking again
	// would only draw the same one.
	row.job.meta.location = '46.81221 -71.20502';
	row.updateNearbyVisibility();
	assert.ok( /New place/.test( said( row.$nearby ) ) && row.$nearby.shown,
		'an edit too small to move the answer is not a new point' );

	// An answer that lands after the point moved is about the old one.
	row.job.meta.location = '10.5 -66.9';
	row.updateNearbyVisibility();
	row.nearbyToggle.press();
	var late = asked[ asked.length - 1 ];
	row.job.meta.location = '46.8122 -71.2050';
	row.updateNearbyVisibility();
	late.answer.resolve( [ { qid: 'Q1', label: 'Old place A', metres: 50 } ] );
	assert.ok( !/Old place/.test( said( row.$nearby ) ),
		'a late list for the old point is not drawn' );
	assert.deepStrictEqual( row.nearbyButtons, [], 'nor are its buttons kept' );

	// Nor does the old question failing late undo the answer to the new one.
	row.job.meta.location = '10.5 -66.9';
	row.updateNearbyVisibility();
	row.nearbyToggle.press();
	var failing = asked[ asked.length - 1 ];
	row.job.meta.location = '46.8122 -71.2050';
	row.updateNearbyVisibility();
	env.open( row, [ { qid: 'Q3', label: 'New place', metres: 20 } ] );
	failing.answer.reject( 'http' );
	assert.ok( /New place/.test( said( row.$nearby ) ) && row.nearbyLoaded,
		'a late failure about the old point leaves the new list alone' );
	// Drawing keeps the buttons in step with what is drawn, an empty answer
	// included, whatever was drawn before it.
	row.renderNearby( [] );
	assert.deepStrictEqual( row.nearbyButtons, [],
		'an empty answer drawn over a list leaves none of its buttons behind' );

	// Nor is a late warning about the hemisphere of the old point drawn.
	var other = env.open( env.row( 'b', '46.8 71.2' ), [] );
	other.job.meta.location = '46.8 -71.2';
	other.updateNearbyVisibility();
	env.state.hemisphere[ 0 ].answer.resolve( { lat: 46.8, lon: -71.2, found: 3 } );
	assert.ok( !/hemisphere/.test( said( other.$nearby ) ),
		'a late warning about coordinates already replaced is dropped' );

	// And a strip built again has no buttons left from the old one.
	var rebuilt = env.open( env.row( 'c', '46.8122 -71.2050' ),
		[ { qid: 'Q3', label: 'New place', metres: 20 } ] );
	rebuilt.rebuildForm();
	assert.deepStrictEqual( rebuilt.nearbyButtons, [],
		'a rebuilt row keeps no buttons from the strip it threw away' );
} );

t( 'a published file is never told its coordinates were corrected here', function () {
	// Found 2026-10-17. The hemisphere warning offered its button on a
	// published row whose form was still open, and pressing it, there or on
	// a warning drawn before the file went, rewrote only the copy kept in
	// this browser and said "Corrected in the description and in the file
	// itself". The page and the photograph on Commons were unchanged.
	var env = nearbyHarness();
	function warned( id, status ) {
		var row = env.open( env.row( id, '46.8 71.2', status ), [] ),
			hemisphere = env.state.hemisphere;
		hemisphere[ hemisphere.length - 1 ].answer.resolve( { lat: 46.8, lon: -71.2, found: 2 } );
		return row;
	}
	function fixIn( row ) {
		return buttonsIn( row.$nearby ).filter( function ( button ) {
			return /^Use /.test( button.label );
		} )[ 0 ];
	}

	var published = warned( 'published', lib.STATES.DONE );
	assert.ok( /wrong hemisphere/.test( said( published.$nearby ) ),
		'the warning itself still stands' );
	assert.ok( /photograph on Commons are unchanged and have to be corrected there/
		.test( said( published.$nearby ) ), 'and says where the correction has to be made' );
	assert.strictEqual( fixIn( published ), undefined,
		'with no button that could only change the copy in this browser' );

	// Drawn while the file was waiting, pressed once it had gone.
	[ lib.STATES.DONE, lib.STATES.PUBLISHING ].forEach( function ( status ) {
		var row = warned( 'early ' + status ),
			fix = fixIn( row ),
			synced = env.state.synced.length;
		assert.ok( fix, 'a file not sent yet is offered the fix' );
		row.job.state = status;
		env.state.notices = [];
		fix.press();
		assert.strictEqual( row.job.meta.location, '46.8 71.2',
			'THE BUG: a ' + status + ' file keeps what went to Commons' );
		assert.strictEqual( env.state.synced.length, synced, 'and nothing is sent again' );
		assert.ok( !/Corrected/.test( env.state.notices.join( ' ' ) ),
			'it is not told it was corrected' );
		assert.ok( /already been published, so nothing was changed/
			.test( env.state.notices.join( ' ' ) ), 'it is told why nothing happened' );
	} );

	// Before publishing, the fix still reaches the description and the file.
	var waiting = warned( 'waiting' ),
		before = env.state.synced.length;
	env.state.notices = [];
	fixIn( waiting ).press();
	assert.strictEqual( waiting.job.meta.location, '46.8 -71.2',
		'before publishing the fix still reaches the description' );
	assert.strictEqual( env.state.synced.length, before + 1,
		'syncExifCoords sends the corrected EXIF up again' );
	assert.deepStrictEqual( env.state.notices,
		[ 'Corrected in the description and in the file itself.' ], 'and says so' );
} );

t( 'an item another row has set is never written again, whatever its button says',
	function () {
		// Found 2026-10-17. markItemImaged put out only the buttons that
		// still said "Use this file as its image", so a write that had failed
		// and said "Failed, try again" stayed live, and pressing it after
		// another row had set the item added a second P18 claim.
		var env = nearbyHarness(),
			writes = env.state.writes;
		function offer( id, qid, label ) {
			return env.open( env.row( id, '46.8122 -71.2050', lib.STATES.DONE ),
				[ { qid: qid, label: label, metres: 40 } ] ).nearbyButtons[ 0 ];
		}
		var a = offer( 'a', 'Q1', 'Church' ),
			b = offer( 'b', 'Q1', 'Church' );
		a.press();
		writes[ 0 ].answer.reject( 'maxlag' );
		assert.strictEqual( a.getLabel(), 'Failed, try again',
			'a write that failed offers to try again' );
		b.press();
		assert.strictEqual( writes.length, 2,
			'a write that failed holds nothing back from another row' );
		writes[ 1 ].answer.resolve();
		assert.strictEqual( b.getLabel(), 'Done, P18 set', 'the row that wrote it says so' );
		assert.ok( !/Another file/.test( b.title ), 'and is not told another file did' );
		assert.ok( a.isDisabled() && a.getLabel() === 'Already has an image',
			'THE BUG: the button that had failed is put out of use too' );
		a.press();
		assert.strictEqual( writes.length, 2, 'so it can write nothing more' );

		// A second row pressed while the first one's write is on its way.
		var c = offer( 'c', 'Q2', 'Tower' ),
			d = offer( 'd', 'Q2', 'Tower' );
		c.press();
		d.press();
		assert.strictEqual( writes.length, 3, 'the second row sends no second claim' );
		assert.ok( /being set as the image of Tower/.test( env.state.notices.join( ' ' ) ),
			'and says why' );
		writes[ 2 ].answer.resolve();
		assert.ok( d.isDisabled() && d.getLabel() === 'Already has an image',
			'once the first has landed, the second is out of use' );

		// And a button nothing else reached still asks before it writes.
		var g = offer( 'g', 'Q4', 'Well' );
		env.imagedItems.Q4 = true;
		g.press();
		assert.strictEqual( writes.length, 3, 'the press itself asks whether the item was set' );
		assert.strictEqual( g.getLabel(), 'Already has an image',
			'and says the item already has one' );
	} );

/* ----------------------------------------------------------- sessions */

function shot( id, stamp, coords ) {
	return { id: id, state: 'new',
		exifNow: stamp ? { timestamp: stamp } : {},
		meta: { description: 'd', categories: [], location: coords || '' } };
}

t( 'numbers a group so the files sort correctly', function () {
	assert.strictEqual( lib.nameFromPattern( 'Musée des Ursulines', 0, 5, 'jpg' ),
		'Musée des Ursulines 1.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Musée des Ursulines', 4, 5, 'jpg' ),
		'Musée des Ursulines 5.jpg' );
} );

t( 'pads the counter to the width the group needs', function () {
	assert.strictEqual( lib.nameFromPattern( 'Quebec', 0, 12, 'jpg' ), 'Quebec 01.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Quebec', 11, 12, 'jpg' ), 'Quebec 12.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Quebec', 0, 250, 'jpg' ), 'Quebec 001.jpg',
		'a 250-file group needs three digits or it sorts wrongly' );
} );

t( 'puts the number where the pattern asks for it', function () {
	assert.strictEqual( lib.nameFromPattern( 'Quebec # at dawn', 2, 9, 'jpg' ),
		'Quebec 3 at dawn.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Quebec ### at dawn', 2, 9, 'jpg' ),
		'Quebec 003 at dawn.jpg', 'the run of hashes is one placeholder, and ' +
			'how many there are is how wide the number is' );
} );

t( 'how many hashes were typed is how many digits the number gets', function () {
	// Asked for on 2026-09-28: "I could add eg. ## to the filename and the
	// upload tool would fill them with ascending numbers (so ## would turn
	// into 01, 02 and so on)". It used to give 1, 2, because the width came
	// only from the size of the group.
	assert.strictEqual( lib.nameFromPattern( 'Wien ##', 0, 5, 'jpg' ),
		'Wien 01.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Wien ##', 4, 5, 'jpg' ),
		'Wien 05.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Wien ####', 0, 5, 'jpg' ),
		'Wien 0001.jpg', 'four hashes is four digits' );
	// The group is still the floor. Two hashes over two hundred files cannot
	// mean two digits, or the names would not sort.
	assert.strictEqual( lib.nameFromPattern( 'Wien ##', 0, 250, 'jpg' ),
		'Wien 001.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Wien ##', 0, 1, 'jpg' ),
		'Wien 01.jpg', 'and one file numbered 01 is a set that will grow' );
} );

t( 'the pattern box shows an example the tool actually produces', function () {
	// It shipped advertising 'Wien ## 2023-12-14' while Apply passed the typed
	// pattern through seriesBase(), whose [\s_-]*\d+$ eats the day off an ISO
	// date: the preview promised Wien 01 2023-12-14.jpg and the batch came out
	// Wien 01 2023-12.jpg. Found by two independent readings on 2026-09-28.
	// Nothing had ever asserted the placeholder, so reverting it left the suite
	// green.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var m = /placeholder: '([^']*)' \+\s*\n\s*'([^']*)'/.exec(
		source.slice( source.indexOf( 'dlg.renameButton.on' ) ) );
	assert.ok( m, 'the pattern box has a placeholder' );
	var shown = m[ 1 ] + m[ 2 ],
		example = /or (.+?) to place the number/.exec( shown );
	assert.ok( example, 'and it shows an example: ' + shown );
	// The example, through the SAME call the panel's preview makes and the SAME
	// call Apply now makes. They cannot disagree any more, so one assertion
	// covers both doors.
	assert.strictEqual(
		lib.nameFromPattern( example[ 1 ], 0, 12, 'jpg' ),
		'Wien 01 2023-12-14.jpg',
		'the name the box promises is the name it writes' );
	assert.strictEqual(
		lib.nameFromPattern( example[ 1 ], 11, 12, 'jpg' ),
		'Wien 12 2023-12-14.jpg' );
	// A typed pattern is taken as given. seriesBase is for a FILENAME, and
	// running it over a pattern is what dropped the date.
	var number = source.slice( source.indexOf( 'function numberNames(' ),
		source.indexOf( 'Open the panel on one file' ) );
	assert.ok( !/seriesBase\(/.test( number ),
		'numberNames takes the base as it was given' );
	var apply = source.slice( source.indexOf( "dlg.renameButton.on( 'click'" ),
		source.indexOf( 'dlg.$rename.append(' ) );
	assert.ok( /numberNames\( picked, pattern \)/.test( apply ),
		'and the panel hands it the pattern, not a guess at one' );
} );

t( 'a counter cannot be wider than the title it has to fit in', function () {
	// Making the hashes set the width made this reachable: sanitizeTitle cuts a
	// title at 200 characters from the LEFT, so a counter 201 digits wide was
	// itself cut and every file in the batch came out with two hundred zeros
	// and one identical name. That is the exact failure nameFromPattern's own
	// docblock promises cannot happen.
	function run( n ) {
		var p = new Array( n + 1 ).join( '#' );
		return [ lib.nameFromPattern( p, 0, 5, 'jpg' ),
			lib.nameFromPattern( p, 1, 5, 'jpg' ) ];
	}
	[ 200, 201, 250, 1000 ].forEach( function ( n ) {
		var pair = run( n );
		assert.notStrictEqual( pair[ 0 ], pair[ 1 ],
			n + ' hashes must still number the files apart' );
	} );
	assert.strictEqual( lib.nameFromPattern( 'Wien ####', 0, 5, 'jpg' ),
		'Wien 0001.jpg', 'and a sane width is still honoured exactly' );
} );

t( 'renumbering a padded set keeps the padding it had', function () {
	// The two doors disagreed. The rename panel numbered three files to
	// Wien 01..03 from 'Wien ##'; the copy panel then renumbered the same three
	// back to Wien 1..3, because a filename cannot carry a hash and that door
	// took its width from the size of the group alone. Each flip is a real
	// rename: it throws away what Commons said about the old name.
	assert.strictEqual( lib.seriesWidth( 'Wien 01.jpg' ), 2 );
	assert.strictEqual( lib.seriesWidth( 'Wien 007.jpg' ), 3 );
	assert.strictEqual( lib.seriesWidth( 'Wien.jpg' ), 0, 'no counter, no padding' );
	assert.strictEqual( lib.seriesWidth( '01.jpg' ), 0,
		'a name that is only a number keeps it, so it is not a counter' );
	var name = 'Wien 01.jpg';
	assert.strictEqual(
		lib.nameFromPattern( lib.seriesBase( name ), 0, 3, 'jpg',
			lib.seriesWidth( name ) ),
		'Wien 01.jpg', 'three files renumbered from a padded name stay padded' );
	// And the copy panel is what passes it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var run = source.slice( source.indexOf( 'CopyPanel.prototype.run = function' ),
		source.indexOf( 'function selectedJobs' ) );
	// The fourth argument since 2026-10-23 is where the run carries on from
	// when the file copied from keeps its name and its number.
	assert.ok( /numberNames\( run, seriesBase\( from \), seriesWidth\( from \),\s*renamed \|\| source\.external \? 0 : seriesNumber\( from \) \)/
		.test( run ), 'the filename door takes the counter off and keeps its width' );
} );

t( 'the hash note goes when the form is rebuilt under it', function () {
	// It was cleared in syncFields only, and buildForm makes a NEW name box
	// from a filename that has already been sanitised. So applying a preset
	// (rebuildForm, then refreshStatus) left the row telling somebody a # had
	// been taken out of a name with no # on screen anywhere.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var made = source.indexOf( 'this.fName = new OO.ui.TextInputWidget' );
	assert.ok( made > -1 );
	assert.ok( /this\.hashTyped = false;/.test( source.slice( made - 700, made ) ),
		'the box is cleared where it is created, not only where it is synced' );
	// And the note is painted on the keystroke rather than two wiki requests
	// later, which is all that used to redraw the row.
	var handler = source.slice( source.indexOf( 'function onChange( key, getter )' ),
		source.indexOf( 'this.fName = new OO.ui' ) );
	assert.ok( handler.indexOf( 'row.refreshStatus();' ) <
		handler.indexOf( 'checkTitles( [ job ] );' ),
	'the row is redrawn before the wiki is asked anything' );
	assert.ok( /If the ' \+\s*\n\s*'# was not a number, write it out/.test( source ),
		'and a # that was never a counter gets told what to do instead' );
} );

t( 'the result still goes through the title rules', function () {
	assert.strictEqual( lib.nameFromPattern( 'A [test] | name', 0, 1, 'JPG' ),
		'A test name 1.jpg', 'characters MediaWiki rejects are stripped' );
} );

t( 'keeps each file own extension', function () {
	assert.strictEqual( lib.extensionOf( 'photo.TIF' ), 'tif' );
	assert.strictEqual( lib.extensionOf( 'no-extension' ), 'jpg', 'a sane default' );
	assert.strictEqual( lib.nameFromPattern( 'Set', 0, 2, lib.extensionOf( 'a.png' ) ),
		'Set 1.png' );
} );

/* ------------------------------------------------------- source integrity */

/*
 * A ReferenceError inside buildForm() only shows up when a row is expanded, so
 * neither `node --check` nor the unit tests above can see it. This bit twice for
 * real on 2026-08-13: a span replacement in the source deleted a declaration
 * while leaving the references behind, and the Details button threw. Cheap
 * guard: every widget the fieldset lays out must be constructed in the same
 * function. A bare `this.x = x;` must NOT vouch for it, that was the line left
 * behind both times.
 */
var fs = require( 'fs' );

t( 'every widget buildForm lays out is constructed in it', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var body = source.slice( source.indexOf( 'Row.prototype.buildForm' ),
		source.indexOf( 'Row.prototype.syncForm' ) );
	assert.ok( body.length > 500, 'found the function body' );
	var laidOut = ( body.match( /new OO\.ui\.FieldLayout\(\s*(?:this\.)?(\w+)/g ) || [] )
		.map( function ( m ) {
			return m.replace( /.*FieldLayout\(\s*/, '' ).replace( /^this\./, '' );
		} ).filter( function ( name ) {
			return name !== 'new';           // a field can hold an inline widget
		} );
	// A floor, only to prove the body was found and parsed; the real assertion
	// is the loop below.
	assert.ok( laidOut.length >= 5, 'saw the fields, got ' + laidOut.length );

	// Anything placed in a fieldset BY NAME has to be built here too. Missing
	// this is how a text replacement removed the whole form assembly on
	// 2026-08-14 while the tests stayed green: the widgets survived, the
	// FieldsetLayouts holding them did not, and nothing checked for that.
	( body.match( /^\t{4}\t*this\.(\w+)(?:,|\n)/gm ) || [] )
		.map( function ( m ) {
			return m.trim().replace( /^this\./, '' ).replace( /,$/, '' );
		} )
		.filter( function ( name ) {
			return /Field$|Panel$|fieldset|moreFields/.test( name );
		} )
		.forEach( function ( name ) {
			assert.ok( new RegExp( 'this\\.' + name + '\\s*=' ).test( body ),
				name + ' is placed in a layout but never built in buildForm' );
		} );
	laidOut.forEach( function ( name ) {
		var asLocal = new RegExp( 'var\\s+' + name + '\\s*=' ).test( body ),
			onRow = body.indexOf( 'this.' + name + ' =' ),
			statement = onRow === -1 ? '' :
				body.slice( onRow, body.indexOf( ';', onRow ) ),
			// A factory counts as building it: makeLanguageInput() returns a
			// widget that no caller should be assembling by hand.
			built = statement.indexOf( 'new ' ) !== -1 || /=\s*make[A-Z]/.test( statement );
		assert.ok( asLocal || built,
			name + ' is laid out but never constructed in buildForm' );
	} );
} );

t( 'the way in does not depend on the database', function () {
	// A single forgotten tab holding an older database made openDb() reject,
	// and because init() ran only after it, the Batch upload button vanished
	// from every page with nothing said.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fail = source.slice( source.indexOf( '} ).catch( function ( error ) {' ) );
	assert.ok( /init\(\)/.test( fail ),
		'the entry point must still be built when storage fails' );
	assert.ok( /var started = false/.test( source ) &&
		/if \( started \)[\s\S]{0,60}return/.test( source ),
		'init() may now be reached twice and must not build the button twice' );
	assert.ok( /db\.onversionchange/.test( source ),
		'an old tab has to let go so a new one can upgrade' );
	assert.ok( /if \( !dbLive \|\| job\.cancelled \)/.test( source ),
		'writes after the connection closes must be quiet, not thrown' );
} );

t( 'the licence list is the user\'s own, seeded once', function () {
	// The seven built-ins used to be a fixed prefix that only a free-text box
	// could be appended to, so none of them could be renamed or dropped.
	lib.setSettings( { licenses: [], licensesSeeded: false } );
	assert.ok( lib.seedLicenses(), 'the first run copies them in' );
	var options = lib.licenseOptions();
	assert.ok( options.length > 5 );
	assert.strictEqual( options[ options.length - 1 ].label, 'Another template…',
		'the way out always stays last' );

	// Seeding is guarded by the flag, not by the list being empty: a user who
	// deletes all but one must not find the others back on the next load.
	var settings = { licenses: [ { data: 'GJSTU-2.0', label: 'Japan QZSS' } ],
		licensesSeeded: true };
	lib.setSettings( settings );
	assert.strictEqual( lib.seedLicenses(), false );
	assert.deepStrictEqual( lib.licenseOptions().map( function ( o ) {
		return o.data;
	} ), [ 'GJSTU-2.0', '__custom__' ], 'only what the user kept, plus the way out' );

	// An existing user's additions survive the seeding, and nothing doubles up.
	lib.setSettings( { licenses: [ { data: 'GJSTU-2.0', label: 'Japan QZSS' },
		{ data: 'self|cc-zero', label: 'mine' } ], licensesSeeded: false } );
	lib.seedLicenses();
	var codes = lib.licenseOptions().map( function ( o ) {
		return o.data;
	} );
	assert.strictEqual( codes.filter( function ( c ) {
		return c === 'self|cc-zero';
	} ).length, 1, 'a licence the user already had is not added twice' );
	assert.ok( codes.indexOf( 'GJSTU-2.0' ) !== -1, 'and theirs is kept' );

	// An empty list still offers something: a file with no licence cannot be
	// uploaded at all.
	lib.setSettings( { licenses: [], licensesSeeded: true } );
	assert.ok( lib.licenseOptions().length > 1, 'the built-ins stand in' );
	lib.setSettings( null );
} );

t( 'the settings page remembers that the licences were seeded', function () {
	assert.strictEqual(
		lib.parseSettings( '{"licensesSeeded":true}' ).licensesSeeded, true );
	assert.strictEqual( lib.parseSettings( '{}' ).licensesSeeded, false );
	assert.strictEqual(
		lib.parseSettings( '{"licensesSeeded":"yes"}' ).licensesSeeded, false );
} );

t( 'a file never loses the licence it already carries', function () {
	// Removing or renaming a licence used to relicense every queued file that
	// used it: OOUI falls back to the first option when setValue is handed a
	// value the list no longer offers, and the change handler saved that.
	lib.setSettings( { licenses: [ { data: 'Cc-by-4.0', label: 'CC BY 4.0' } ],
		licensesSeeded: true } );
	var kept = lib.licenseOptionsFor( 'PD-old-100-expired' );
	assert.ok( kept.some( function ( o ) {
		return o.data === 'PD-old-100-expired';
	} ), 'the licence the file holds has to still be offered to it' );
	assert.strictEqual( kept[ kept.length - 1 ].data, 'PD-old-100-expired' );
	// A licence that IS on the list is not added twice.
	assert.strictEqual( lib.licenseOptionsFor( 'Cc-by-4.0' ).filter( function ( o ) {
		return o.data === 'Cc-by-4.0';
	} ).length, 1 );
	assert.deepStrictEqual( lib.licenseOptionsFor( '' ), lib.licenseOptions() );
	lib.setSettings( null );
} );

/*
 * The licence list in Settings, run rather than read. renderLicenses() and
 * openLicenseEditor() are cut out of buildWorkspace() with saveSettingsOr(),
 * savePresetsOr() and defaultPreset(), all real. The widgets are stand-ins
 * that remember their buttons, so a test can press them. The two pages
 * answer what state.settingsOk and state.presetsOk say when the test calls
 * answered(), which is later than the click, as a request's answer is.
 */
function licenceListHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.buttons = [];
	state.inputs = [];
	state.notices = [];
	state.written = [];
	state.drawn = [];
	state.waiting = [];
	function el() {
		var self = { parts: [] };
		[ 'addClass', 'text', 'attr' ].forEach( function ( name ) {
			self[ name ] = function () {
				return self;
			};
		} );
		self.append = function () {
			self.parts = self.parts.concat( [].slice.call( arguments ) );
			return self;
		};
		return self;
	}
	function Button( config ) {
		this.config = config;
		this.clicks = [];
		this.$element = el();
		state.buttons.push( this );
	}
	Button.prototype.on = function ( name, fn ) {
		this.clicks.push( fn );
	};
	Button.prototype.setDisabled = function ( value ) {
		this.config.disabled = value;
	};
	Button.prototype.press = function () {
		assert.ok( !this.config.disabled, 'a disabled button cannot be pressed' );
		this.clicks.forEach( function ( fn ) {
			fn();
		} );
	};
	function Input( config ) {
		this.value = config.value;
		this.$element = el();
		state.inputs.push( this );
	}
	Input.prototype.getValue = function () {
		return this.value;
	};
	function Layout() {
		this.$element = el();
	}
	function answer( which, code ) {
		var deferred = fakeDeferred();
		state.waiting.push( function () {
			if ( state[ which ] ) {
				deferred.resolve();
			} else {
				deferred.reject( code );
			}
		} );
		return deferred.promise();
	}
	var env = {
		state: state,
		lib: lib,
		$: el,
		OO: { ui: { ButtonWidget: Button, LabelWidget: Layout, TextInputWidget: Input,
			FieldsetLayout: Layout, FieldLayout: Layout } },
		answer: answer
	};
	return new Function( 'env', [
		'var state = env.state, $ = env.$, OO = env.OO, settings = state.settings,',
		'    presets = state.presets, CUSTOM_LICENSE = env.lib.CUSTOM_LICENSE,',
		'    document = { createTextNode: function ( text ) { return text; } },',
		'    editing = false,',
		'    dlg = { $licenses: { data: function ( key, value ) {',
		'        if ( value === undefined ) { return editing; }',
		'        editing = value; return dlg.$licenses; },',
		'        empty: function () { return dlg.$licenses; },',
		'        append: function () { return dlg.$licenses; } } },',
		'    dialog = { refreshPresetPanels: function () {} };',
		'var mw = { notify: function ( message, options ) {',
		'    state.notices.push( { type: options && options.type,',
		'        text: typeof message === "string" ? message : message.parts.filter(',
		'            function ( part ) { return typeof part === "string"; } ).join( "" ) } ); } };',
		'function seedLicenses() {}',
		'function refreshPresetPanels() {}',
		'function refreshLicenseOptions() { state.drawn.push( settings.licenses.slice() ); }',
		'function saveSettings() { state.written.push( "settings" );',
		'    return env.answer( "settingsOk", "protectedpage" ); }',
		'function savePresets() { state.written.push( "presets" );',
		'    return env.answer( "presetsOk", "protectedpage" ); }',
		cut( '\tfunction defaultPreset() {',
			'\t/**\n\t * The presets there is any point in applying' ),
		cut( '\tfunction saveSettingsOr( undo, done ) {',
			'\t/**\n\t * Write the settings page a moment after the last change.' ),
		cut( '\tfunction savePresetsOr( undo, done ) {', '\tfunction savePresets() {' ),
		cut( '\t\tfunction renderLicenses() {',
			'\t\t// Managing presets is not an action on a selection' ),
		'return renderLicenses;'
	].join( '\n' ) )( env );
}

t( 'a licence list the page refuses is put back as it was, and says so', function () {
	// Found 2026-10-23. Adding, renaming and removing a licence, and the Undo
	// of a removal, saved the settings page without asking how it went.
	// After a settings page that could not be read, every one of them
	// changed the list on screen and saved nothing, in silence, and the next
	// visit brought the old list back.
	function licence( data ) {
		return { data: data, label: data };
	}
	function setUp( settingsOk ) {
		var state = { settingsOk: settingsOk, presetsOk: true,
			settings: { licenses: [ licence( 'PD-USGov' ), licence( 'Cc-by-4.0' ),
				licence( 'self|cc-zero' ) ] },
			presets: [ { name: 'Default', isDefault: true, meta: { license: 'PD-USGov' } } ] };
		state.original = state.settings.licenses.slice();
		licenceListHarness( state )();
		return state;
	}
	// The nth button that says so, or the last one when n is not given.
	function press( state, key, value, nth ) {
		var found = state.buttons.filter( function ( b ) {
			return b.config[ key ] === value;
		} );
		found[ nth === undefined ? found.length - 1 : nth ].press();
	}
	function answered( state ) {
		while ( state.waiting.length ) {
			state.waiting.shift()();
		}
	}
	function said( state ) {
		return state.notices.map( function ( notice ) {
			return ( notice.type || 'notice' ) + ': ' + notice.text;
		} );
	}
	function codes( list ) {
		return list.map( function ( item ) {
			return item.data;
		} );
	}

	// Removing one, refused.
	var removed = setUp( false );
	press( removed, 'title', 'Remove from the list', 0 );
	assert.deepStrictEqual( codes( removed.settings.licenses ), [ 'PD-USGov', 'self|cc-zero' ],
		'gone from the screen while the page is asked' );
	answered( removed );
	assert.deepStrictEqual( removed.settings.licenses, removed.original,
		'THE BUG: it stayed off a list that was never saved' );
	assert.strictEqual( removed.settings.licenses[ 1 ], removed.original[ 1 ],
		'the very same entry, back in its place' );
	assert.deepStrictEqual( removed.drawn[ removed.drawn.length - 1 ], removed.original,
		'and drawn again, in Settings and in the licence box of every row' );
	assert.deepStrictEqual( said( removed ), [ 'error: Your licence list could not be ' +
		'saved (protectedpage), so it is as it was.' ],
	'THE BUG: nothing was said, and an Undo was offered for what never went' );

	// Removing one that goes through, then an Undo the page refuses.
	var undone = setUp( true );
	press( undone, 'title', 'Remove from the list', 0 );
	answered( undone );
	assert.deepStrictEqual( said( undone ), [ 'notice: Removed Cc-by-4.0. ' ] );
	undone.settingsOk = false;
	press( undone, 'label', 'Undo' );
	answered( undone );
	assert.deepStrictEqual( codes( undone.settings.licenses ), [ 'PD-USGov', 'self|cc-zero' ],
		'THE BUG: the Undo showed it back, and it was not' );
	assert.strictEqual( said( undone ).length, 2, 'and that is said too' );

	// Adding one, refused.
	var added = setUp( false );
	press( added, 'label', 'Add a licence…' );
	added.inputs[ 0 ].value = 'GJSTU-2.0';
	press( added, 'label', 'Add it' );
	answered( added );
	assert.deepStrictEqual( added.settings.licenses, added.original,
		'THE BUG: the new licence stayed on a list that was never saved' );

	// Renaming the default one, refused. The Default preset is not moved,
	// in memory or on its page.
	var renamed = setUp( false );
	press( renamed, 'title', 'Rename this licence', 0 );
	renamed.inputs[ 0 ].value = 'PD-USGov-NASA';
	press( renamed, 'label', 'Save changes' );
	answered( renamed );
	assert.deepStrictEqual( [ renamed.settings.licenses[ 0 ] === renamed.original[ 0 ],
		renamed.presets[ 0 ].meta.license, renamed.written ],
	[ true, 'PD-USGov', [ 'settings' ] ],
	'THE BUG: the Default was saved naming a licence the list did not keep' );

	// Accepted, the list is written first and the Default follows it.
	var moved = setUp( true );
	press( moved, 'title', 'Rename this licence', 0 );
	moved.inputs[ 0 ].value = 'PD-USGov-NASA';
	press( moved, 'label', 'Save changes' );
	answered( moved );
	assert.deepStrictEqual( [ moved.settings.licenses[ 0 ].data,
		moved.presets[ 0 ].meta.license, moved.written ],
	[ 'PD-USGov-NASA', 'PD-USGov-NASA', [ 'settings', 'presets' ] ] );
} );

t( 'files dropped anywhere in the workspace are taken, not opened', function () {
	// The dragover handler tells the browser a drop is allowed across the whole
	// panel. Anything not claimed on drop is then handled by the browser, which
	// navigates to the file, closing the workspace and aborting the uploads.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function onFolderDrop' ),
		source.indexOf( '// The way back that needs nothing to have been remembered' ) );
	assert.ok( /insidePicker[\s\S]{0,400}event\.preventDefault\(\)/.test( fn ),
		'a plain-file drop outside the picker must be claimed' );
	assert.ok( /addFiles\( dropped \)/.test( fn ) );
	assert.ok( /dropEffect = 'copy'/.test( source ),
		'and the drag must say so while it is happening' );
} );

t( 'a new version of your own file is not mistaken for this upload landing',
	function () {
		// alreadyPublished() exists so that a publish which may have gone
		// through before the connection died is not sent twice. It took "the
		// newest version is by me" as proof. For a file you are deliberately
		// uploading a NEW version of, pressed through with "Publish anyway",
		// that was true before the upload started: the row went green and the
		// new file was never sent.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var fn = source.slice( source.indexOf( 'function alreadyPublished' ),
			source.indexOf( 'function publish( job, overWarnings )' ) );
		assert.ok( /job\.takenVersion && info\.timestamp === job\.takenVersion[\s\S]{0,300}return false/
			.test( fn ),
		'the version that was already there is not evidence of anything' );
		// And it has to be recorded, in the request the name check already makes.
		var check = source.slice( source.indexOf( 'function checkTitles' ),
			source.indexOf( 'function settingsPage' ) );
		assert.ok( /prop: 'info\|imageinfo'/.test( check ) &&
			/iiprop: 'timestamp'/.test( check ),
		'asked for alongside whether the name is taken, at no extra cost' );
		assert.ok( /job\.takenVersion = job\.nameTaken \?/.test( check ),
			'and cleared again when the name is free, or a rename keeps it' );
	} );

t( 'undoing a preset gives the description back where it is read', function () {
	// applyPreset runs syncDescriptionFields, so a preset carrying
	// `description` also rewrites `descriptions`, and descriptionList()
	// prefers that list. Snapshotting only the keys the preset named put the
	// old text back somewhere nothing reads, and the file published the
	// preset's text after the undo said it had been put back.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var apply = source.slice( source.indexOf( 'function applyPresetTo' ),
		source.indexOf( 'function presetNamed' ) );
	assert.ok( /\[ 'description', 'descriptions', 'lang' \]\.forEach/.test( apply ),
		'the snapshot covers what applying WRITES, not what the preset holds' );
	assert.ok( /before\[ key \] = cloneValue\( job\.meta\[ key \] \)/.test( apply ),
		'and the arrays are cloned, or the snapshot is the live list' );
	assert.ok( /snapshot\.job\.meta\[ key \] = cloneValue\( snapshot\.meta\[ key \] \)/
		.test( apply ), 'on the way back too, so a second undo is not a no-op' );
	// The behaviour the whole thing exists for, through the real helpers.
	var meta = { description: 'Mine', lang: 'en',
		descriptions: [ { lang: 'en', text: 'Mine' } ] };
	var preset = lib.presetFromMeta( 'P', { description: 'Theirs', lang: 'en' } );
	lib.applyPreset( meta, preset );
	assert.strictEqual( lib.descriptionWikitext( meta ), '{{en|1=Theirs}}' );
	meta.description = 'Mine';
	meta.descriptions = [ { lang: 'en', text: 'Mine' } ];
	assert.strictEqual( lib.descriptionWikitext( meta ), '{{en|1=Mine}}',
		'and putting both back is what makes the file say it again' );
} );

t( 'a preset made from a file can actually be saved', function () {
	// The button on a row hands the editor a preset object it has just built
	// from that file. The editor took presets.indexOf( it ) === -1 as proof
	// the preset had been deleted while the form was open, so that door
	// refused every single time, with a message about something that had not
	// happened. It was "save the first ticked one's fields" from a menu then,
	// which is how the door stayed broken: nobody goes through a door that
	// asks them to tick the right file first.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /function openPresetEditor\( preset, \$into, seeded \)/.test( source ),
		'the editor is told when it was handed a draft' );
	assert.ok( /openPresetEditor\( presetFromMeta\( '', meta \), dlg\.\$presets, true \)/
		.test( source ),
	'and it is handed one, seeded' );
	assert.ok( !/data: 'newpreset'/.test( source ),
		'making a preset is not a thing done to a selection' );
	assert.ok( /presetFromThis\.on\( 'click'[\s\S]{0,200}presetFromFields\( row\.job\.meta, row\.panel\.\$element \)/
		.test( source ), 'the button is on the file whose fields it saves, and ' +
			'the editor opens under that file' );
	// The copy panel offers the same thing over the fields ticked there, so
	// both routes have to end in the same editor rather than two.
	assert.strictEqual( ( source.match( /openPresetEditor\( presetFromMeta/g ) || [] ).length,
		1, 'one editor, reached from the row and from the copy panel' );
	var save = source.slice( source.indexOf( 'var at = preset && !seeded' ),
		source.indexOf( 'var at = preset && !seeded' ) + 600 );
	assert.ok( /if \( preset && !seeded && at === -1 \)/.test( save ),
		'a draft is not mistaken for a preset that has gone' );
	assert.ok( /That preset was deleted while this was open/.test( save ),
		'and a preset that really has gone is still reported' );
} );

t( 'two presets cannot be given one name', function () {
	// Nothing tells them apart afterwards. The bar shows the same word twice,
	// presetNamed() answers with the first of them, so a file dragged onto the
	// second is given the first, and deleting one leaves the other looking
	// exactly like it.
	//
	// The guard asked `!preset`, that is, only when the editor had been opened
	// blank from Settings. Both of the doors that hand it a preset went round
	// it: the draft built out of a described file, which is the usual way one
	// is made, and renaming an existing preset onto another's name.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var save = source.slice( source.indexOf( 'var at = preset && !seeded' ),
		source.indexOf( 'var made = presetFromMeta( name, base )' ) );
	assert.ok( save.length > 200, 'the slice must still hold the save handler' );
	assert.ok( !/if \( !preset && presetNamed\( name \) \)/.test( save ),
		'the guard must not be reachable only from the blank form' );
	assert.ok( /var clash = presetNamed\( name \);[\s\S]{0,120}clash !== presets\[ at \]/
		.test( save ),
	'it asks whether the name is taken by a DIFFERENT preset' );
	assert.ok( /You already have a preset called/.test( save ),
		'and says so rather than making a second one' );

	// And the guard must not make a failed save unretryable. The editor
	// writes the list before it saves, so a failed attempt used to leave the
	// preset in the array with the form still open, and the second press
	// would then clash with the ghost the first one left.
	var write = source.slice( source.indexOf( 'var made = presetFromMeta( name, base )' ),
		source.indexOf( "$into.data( 'cbu-editing', true ).empty()" ) );
	assert.ok( /savePresetsOr\(/.test( write ),
		'the editor puts the list back when the page refuses the edit' );
	assert.ok( /presets\.splice\( now, 1 \)/.test( write ) &&
		/presets\[ now \] = before/.test( write ),
	'a new one is taken out again, an edited one is put back as it was' );

	// The rule it protects, through the real helper: the name is the only
	// handle anything has on a preset.
	var presets = [ lib.presetFromMeta( 'Otero', { author: 'Me' } ),
		lib.presetFromMeta( 'Otero', { author: 'Someone else' } ) ];
	assert.strictEqual( presets[ 0 ].name, presets[ 1 ].name );
	var meta = {};
	lib.applyPreset( meta, presets[ 0 ] );
	assert.strictEqual( meta.author, 'Me',
		'a name that means two presets is a name that means nothing' );
} );

t( 'a presets page that could not be read is never written over', function () {
	// The settings page has had this guard since the same thing nearly
	// happened to it. The presets page never did, and it holds more: one
	// failed request at start-up left the list empty, and the first save
	// after that replaced a page of hand-built presets with that emptiness.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var load = source.slice( source.indexOf( 'function loadPresets' ),
		source.indexOf( 'function ensureDefault' ) );
	assert.ok( /presetsUnread = true/.test( load ),
		'the failure path has to mark itself' );
	// Named in full: savePresetsOr() carries the same prefix, and anchoring on
	// the shorter name read that one instead.
	var save = source.slice( source.indexOf( 'function savePresets() {' ),
		source.indexOf( 'function savePresets() {' ) + 400 );
	assert.ok( /if \( presetsUnread \)[\s\S]{0,200}reject/.test( save ),
		'and saving must refuse, or one dropped request destroys the page' );

	// And a save that fails leaves the screen agreeing with the page. Every
	// button here writes the array first, because the panel is drawn from it;
	// when the edit then failed, nothing said so and nothing undid it, so a
	// deleted preset was back at the next reload and a default moved in one
	// tab was the old one again the next morning.
	var or = source.slice( source.indexOf( 'function savePresetsOr' ),
		source.indexOf( 'function savePresets() {' ) );
	assert.ok( /savePresets\(\)\.then\( done \|\| function \(\) \{\}, function \( code \)/
		.test( or ), 'the failure branch is the one that puts the list back' );
	assert.ok( /undo\(\)/.test( or ) && /refreshPresetPanels\(\)/.test( or ) &&
		/could not be saved/.test( or ),
	'it undoes, redraws and says so' );
	// Two since 2026-10-23, when ensureDefault stopped writing the page as the
	// workspace opened. See the test after the one on the Settings language.
	assert.strictEqual( ( source.match( /savePresets\(\)/g ) || [] ).length, 2,
		'the definition and the guard inside savePresetsOr; every button goes ' +
		'through savePresetsOr, and nothing writes on its own' );

	// And the panels have to tell an empty list from one that could not be
	// read. loadPresets() answers with an empty array either way, on purpose,
	// so the screen invited the user to write a preset that savePresets would
	// then refuse to write over a page it had never read.
	assert.strictEqual( ( source.match( /Your presets could not be read this time/g )
		|| [] ).length, 2, 'said in the bar and in the Settings list' );
	assert.strictEqual( ( source.match( /presetsUnread \?/g ) || [] ).length, 2,
		'from the flag the failed read sets, not from the empty array' );
} );

t( 'a settings page that could not be read is never written over', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /settingsUnread = true/.test( source ),
		'the failure path has to mark itself' );
	// Named in full: saveSettingsSoon() carries the same prefix.
	var save = source.slice( source.indexOf( 'function saveSettings() {' ),
		source.indexOf( 'function saveSettings() {' ) + 500 );
	assert.ok( /if \( settingsUnread \)[\s\S]{0,200}reject/.test( save ),
		'and saving must refuse, or one dropped request loses the real page' );
	// Seeding must not write either: it runs while drawing the panel.
	var render = source.slice( source.indexOf( 'function renderLicenses' ),
		source.indexOf( 'function renderLicenses' ) + 800 );
	assert.ok( !/seedLicenses\(\)[\s\S]{0,60}saveSettings/.test( render ),
		'seeding happens in memory; the next real change persists it' );
} );

/*
 * The settings page and the presets page, read and written by the real
 * loaders and savers, against a wiki that answers an edit the way Commons
 * does. An edit given baserevid is refused when the page has a newer
 * revision, even one by the same account, unless wiki.merges says the two
 * edits could be put together, and createonly is refused when the page
 * exists. Each answer comes a turn later, as a request's would.
 */
function ownPagesHarness( wiki ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	wiki.edits = [];
	function answer( settle ) {
		var deferred = jqDeferred();
		setTimeout( function () {
			settle( deferred );
		}, 0 );
		return deferred.promise();
	}
	var api = {
		get: function ( params ) {
			return answer( function ( deferred ) {
				var page = wiki.pages[ params.titles ];
				deferred.resolve( { query: { pages: [ page ? { title: params.titles,
					revisions: [ { revid: page.rev, slots: { main: { content: page.text } } } ]
				} : { title: params.titles, missing: true } ] } } );
			} );
		},
		postWithEditToken: function ( params ) {
			wiki.edits.push( params );
			return answer( function ( deferred ) {
				var page = wiki.pages[ params.title ];
				if ( params.createonly && page ) {
					deferred.reject( 'articleexists' );
				} else if ( params.baserevid && ( !page || page.rev !== params.baserevid ) &&
					!wiki.merges ) {
					deferred.reject( 'editconflict' );
				} else {
					wiki.pages[ params.title ] = { rev: ++wiki.lastRev, text: params.text };
					deferred.resolve( { edit: { result: 'Success',
						oldrevid: page ? page.rev : 0, newrevid: wiki.lastRev } } );
				}
			} );
		}
	};
	return new Function( 'lib', 'api', '$', [
		'var settings = null, settingsUnread = false, SETTINGS_DEFAULTS = {},',
		'    parseSettings = lib.parseSettings, parsePresets = lib.parsePresets;',
		'var mw = { config: { get: function () { return "Someone"; } } };',
		'function ensureDefault() { return presets; }',
		cut( '\tfunction settingsPage() {',
			'\t/**\n\t * Merge a stored settings object over the defaults' ),
		cut( '\t/*\n\t * The revision of the settings page this tab read',
			'\t/**\n\t * Write the settings page a moment after the last change.' ),
		cut( '\tvar presets = [],', '\t/*\n\t * A preset gets a colour' ),
		cut( '\tfunction presetPage() {', '\t/**\n\t * Read the presets page, surviving' ),
		cut( '\tfunction loadPresets() {', '\t/**\n\t * Guarantee the one preset that must exist.' ),
		cut( '\tfunction savePresets() {',
			'\t/* ---------------------------------------------------------- batch setup */' ),
		'return { loadSettings: loadSettings, saveSettings: saveSettings,',
		'    loadPresets: loadPresets, savePresets: savePresets,',
		'    settings: function () { return settings; },',
		'    presets: function () { return presets; } };'
	].join( '\n' ) )( lib, api, jqStandIn );
}

ta( 'a settings or presets page edited by hand after it was read is not written over',
	function () {
		// Found 2026-10-23. Both pages were read once and written whole from
		// memory. A description template added to the settings page by hand,
		// the only way to add one, or a preset added through "Edit the
		// presets as JSON" in another tab, was erased by the next box ticked
		// or preset saved in the tab that had been open all along.
		var settingsTitle = 'User:Someone/commons-batch-uploader-settings.json',
			presetsTitle = 'User:Someone/commons-batch-uploader-presets.json',
			wiki = { lastRev: 20, pages: {} };
		wiki.pages[ settingsTitle ] = { rev: 10, text: '{"showLog":false}' };
		wiki.pages[ presetsTitle ] = { rev: 20, text: JSON.stringify( [ { name: 'Default',
			isDefault: true, meta: { license: 'self|cc-zero' } } ] ) };
		var h = ownPagesHarness( wiki ),
			posted;
		function outcome( promise ) {
			return new Promise( function ( done ) {
				promise.then( function () {
					done( 'saved' );
				}, function ( code ) {
					done( 'refused: ' + code );
				} );
			} );
		}
		function names( title ) {
			return JSON.parse( wiki.pages[ title ].text ).map( function ( preset ) {
				return preset.name;
			} );
		}
		return outcome( h.loadSettings() ).then( function () {
			return outcome( h.loadPresets() );
		} ).then( function () {
			// Another tab, through the two "as JSON" links.
			wiki.pages[ settingsTitle ] = { rev: ++wiki.lastRev, text: JSON.stringify( {
				showLog: false, templates: { Artwork: { map: { description: 'description' } } }
			} ) };
			wiki.pages[ presetsTitle ] = { rev: ++wiki.lastRev, text: JSON.stringify(
				JSON.parse( wiki.pages[ presetsTitle ].text ).concat( [
					{ name: 'Quebec streets 2026', meta: { author: 'W' } } ] ) ) };
			h.settings().showAllFields = true;
			return outcome( h.saveSettings() );
		} ).then( function ( result ) {
			assert.ok( /^refused: your settings page was changed somewhere else after this tab read it/
				.test( result ), result );
			assert.ok( /Artwork/.test( wiki.pages[ settingsTitle ].text ),
				'THE BUG: the template written by hand was gone' );
			h.presets().push( { name: 'Old Port', meta: { author: 'W' }, isDefault: false } );
			return outcome( h.savePresets() );
		} ).then( function ( result ) {
			assert.ok( /^refused: your presets page was changed somewhere else/.test( result ),
				result );
			assert.deepStrictEqual( names( presetsTitle ), [ 'Default', 'Quebec streets 2026' ],
				'THE BUG: the preset made in the other tab was gone' );
			// Out of date it stays, rather than trying again over the page.
			posted = wiki.edits.length;
			return outcome( h.saveSettings() );
		} ).then( function ( result ) {
			assert.ok( /^refused: /.test( result ) && wiki.edits.length === posted,
				'nothing more is sent once the tab knows it is behind' );

			// The tab's own changes do not refuse each other. Two in a row,
			// the second sent before the first is answered, both land, and
			// the page ends with the later one.
			var fresh = { lastRev: 5, pages: {} };
			fresh.pages[ settingsTitle ] = { rev: 5, text: '{}' };
			var mine = ownPagesHarness( fresh );
			return outcome( mine.loadSettings() ).then( function () {
				return outcome( mine.loadPresets() );
			} ).then( function () {
				mine.settings().showLog = true;
				var one = outcome( mine.saveSettings() );
				mine.settings().showNearby = false;
				return Promise.all( [ one, outcome( mine.saveSettings() ) ] );
			} ).then( function ( results ) {
				var page = JSON.parse( fresh.pages[ settingsTitle ].text );
				assert.deepStrictEqual( [ results, page.showLog, page.showNearby ],
					[ [ 'saved', 'saved' ], true, false ],
					'one after the other, each over the revision the one before made' );
				assert.deepStrictEqual( fresh.edits.map( function ( edit ) {
					return edit.baserevid;
				} ), [ 5, 6 ] );
				// The presets page did not exist. It is created, and then
				// written over the revision that made it.
				mine.presets().push( { name: 'Default', isDefault: true, meta: {} } );
				return outcome( mine.savePresets() );
			} ).then( function ( result ) {
				var created = fresh.edits[ fresh.edits.length - 1 ];
				assert.deepStrictEqual( [ result, created.createonly, created.baserevid ],
					[ 'saved', 1, undefined ] );
				return outcome( mine.savePresets() );
			} ).then( function ( result ) {
				assert.deepStrictEqual( [ result, fresh.edits[ fresh.edits.length - 1 ].baserevid ],
					[ 'saved', fresh.pages[ presetsTitle ].rev - 1 ] );

				// And one that another tab created after this one found none
				// is not written over either.
				var late = { lastRev: 1, pages: {} };
				late.pages[ settingsTitle ] = { rev: 1, text: '{}' };
				var behind = ownPagesHarness( late );
				return outcome( behind.loadPresets() ).then( function () {
					late.pages[ presetsTitle ] = { rev: ++late.lastRev, text: JSON.stringify(
						[ { name: 'Made elsewhere', meta: {} } ] ) };
					behind.presets().push( { name: 'Default', isDefault: true, meta: {} } );
					return outcome( behind.savePresets() );
				} ).then( function ( result ) {
					assert.ok( /^refused: your presets page was changed/.test( result ), result );
					assert.deepStrictEqual( JSON.parse( late.pages[ presetsTitle ].text )[ 0 ].name,
						'Made elsewhere' );
					// While a page nobody else touched takes the edit, over
					// the revision that was read.
					var kept = { lastRev: 3, pages: {} };
					kept.pages[ presetsTitle ] = { rev: 3, text: '[]' };
					var reader = ownPagesHarness( kept );
					return outcome( reader.loadPresets() ).then( function () {
						reader.presets().push( { name: 'Default', isDefault: true, meta: {} } );
						return outcome( reader.savePresets() );
					} ).then( function ( saved ) {
						assert.deepStrictEqual( [ saved, kept.edits[ 0 ].baserevid,
							kept.edits[ 0 ].createonly ], [ 'saved', 3, undefined ] );
						// Commons can put an edit made in between together
						// with this one instead of refusing it. The page then
						// holds more than the tab, which writes no more.
						kept.merges = true;
						kept.pages[ presetsTitle ].rev = ++kept.lastRev;
						return outcome( reader.savePresets() );
					} ).then( function ( merged ) {
						var sent = kept.edits.length;
						assert.strictEqual( merged, 'saved' );
						return outcome( reader.savePresets() ).then( function ( after ) {
							assert.ok( /^refused: your presets page was changed/.test( after ) &&
								kept.edits.length === sent, after );
						} );
					} );
				} );
			} );
		} );
	} );

t( 'with no preset to apply the toolbar does not offer an empty list of them', function () {
	// Asked on 2026-10-23: with no presets, why is an empty list of them
	// shown? The toolbar's Presets button opens the bar that applies one, and
	// the default preset is never in it, so for someone who has only that the
	// bar was a heading over nothing. The button is there once there is one
	// to apply. Presets are made in Settings, or from a described file.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	function panel() {
		return { editing: false, shown: true,
			data: function () {
				return this.editing;
			},
			hide: function () {
				this.shown = false;
			} };
	}
	var state = { presets: [ { name: 'Default', isDefault: true, meta: {} } ] },
		dlg = { presetButton: { shown: true, toggle: function ( on ) {
			this.shown = on;
		} }, $presets: panel(), $presetsSetup: panel(), $licenses: panel() };
	var refresh = new Function( 'state', 'dlg', [
		'var presets = state.presets, rows = {};',
		'function renderPresets() {}',
		'function renderLicenses() {}',
		cut( '\tfunction applicablePresets() {', '\t/**\n\t * Move the default flag' ),
		cut( '\t\tfunction refreshPresetPanels() {',
			'\t\t/**\n\t\t * Leave the editor and go back to the list.' ),
		'return refreshPresetPanels;'
	].join( '\n' ) )( state, dlg );
	refresh();
	assert.deepStrictEqual( { button: dlg.presetButton.shown, bar: dlg.$presets.shown },
		{ button: false, bar: false }, 'THE BUG: the button opened a bar with nothing in it' );
	state.presets.push( { name: 'NASA', isDefault: false, meta: { license: 'PD-USGov' } } );
	refresh();
	assert.strictEqual( dlg.presetButton.shown, true, 'the first one to apply brings it back' );
	// A bar holding the editor of a preset being written is not put away
	// from under it.
	state.presets.pop();
	dlg.$presets.shown = true;
	dlg.$presets.editing = true;
	refresh();
	assert.deepStrictEqual( { button: dlg.presetButton.shown, bar: dlg.$presets.shown },
		{ button: false, bar: true } );
} );

/**
 * The stylesheet the tool adds, built as it is built: darkRules() and the
 * CSS list cut out of the source and run.
 */
function stylesheet() {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var a = source.indexOf( '\tfunction darkRules( pairs ) {' ),
		b = source.indexOf( '\t].join( \'\\n\' );', a );
	assert.ok( a !== -1 && b > a, 'could not cut the stylesheet' );
	return new Function( source.slice( a, b ) + '\t].join( \'\\n\' );\nreturn CSS;' )();
}

t( 'the help of the presets bar and of Settings is not cut to one line', function () {
	// Found 2026-10-23. The one-line rule written for the cells of a row,
	// the code of a licence and the fields of a preset, held every sentence
	// of that class in the panel, so the help of the presets bar and of the
	// Settings cards stopped after one line, "Reload the page to try again"
	// included.
	var css = stylesheet();
	assert.ok( css.indexOf( '.cbu-manager .cbu-nearby-item>.cbu-nearby-dist{overflow:hidden;' +
		'text-overflow:ellipsis;white-space:nowrap}' ) !== -1, 'the cells keep one line' );
	assert.ok( !/\.cbu-manager \.cbu-nearby-dist\{[^}]*nowrap/.test( css ),
		'THE BUG: every sentence of the panel was held to one line' );
} );

t( 'in the dark theme a button that is disabled, pressed in or chosen still looks it', function () {
	// Found 2026-10-23. The dark rules give every framed button one colour
	// at important weight, which outweighs the colours OOUI draws its states
	// with. The problem filter gave no sign of being on, a Publish that could
	// do nothing looked ready, and a row did not show which tab was open.
	var css = stylesheet();
	[ 'html.cbu-dark .oo-ui-buttonElement-framed.oo-ui-buttonElement-active>' +
		'.oo-ui-buttonElement-button{background:#2a4b8d !important',
	'html.cbu-dark .oo-ui-buttonElement-framed.oo-ui-buttonElement-pressed>' +
		'.oo-ui-buttonElement-button{background:#202326 !important',
	'html.cbu-dark .oo-ui-buttonElement-framed.oo-ui-widget-disabled>' +
		'.oo-ui-buttonElement-button,html.cbu-dark .oo-ui-flaggedElement-primary.' +
		'oo-ui-flaggedElement-progressive.oo-ui-widget-disabled>.oo-ui-buttonElement-button' +
		'{background:#1b1f23 !important',
	'html.cbu-dark .oo-ui-buttonElement-frameless.oo-ui-widget-disabled>' +
		'.oo-ui-buttonElement-button{color:#72777d !important' ].forEach( function ( rule ) {
		assert.ok( css.indexOf( rule ) !== -1, 'THE BUG: no rule for ' + rule.slice( 0, 80 ) );
	} );
	// After the rules they must outweigh, so that order does not undo them
	// where the selectors tie.
	assert.ok( css.indexOf( 'oo-ui-widget-disabled>' ) >
		css.indexOf( 'html.cbu-dark .oo-ui-flaggedElement-primary.oo-ui-flaggedElement-progressive>' ) );
} );

t( 'an open editor survives a redraw of the panel around it', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var refresh = source.slice( source.indexOf( 'function refreshPresetPanels' ),
		source.indexOf( 'function closePresetEditor' ) );
	assert.ok( !/is\( ':visible' \)/.test( refresh ),
		'the queue panel is hidden whenever Settings is up, which is exactly ' +
		'when presets are edited: guarding on visibility left it stale' );
	assert.strictEqual( ( refresh.match( /cbu-editing/g ) || [] ).length, 3,
		'each of the three lists is skipped while it holds an editor' );
	assert.ok( /renderLicenses\(\)/.test( refresh ),
		'the licence list has to be redrawn too, or it never learns which ' +
		'licence the default preset uses' );

	// ...and that same guard must not stop the editor closing itself: the flag
	// has to be cleared before the redraw that takes the user back to the list.
	var close = source.slice( source.indexOf( 'function closePresetEditor' ),
		source.indexOf( 'function openPresetEditor' ) );
	// By position rather than by a bounded pattern: what sits between the two
	// grew, and a window of so many characters is a test that breaks for a
	// reason that has nothing to do with what it is about.
	assert.ok( close.indexOf( "cbu-editing', false )" ) !== -1 &&
		close.indexOf( "cbu-editing', false )" ) <
			close.indexOf( 'refreshPresetPanels()' ),
	'clear the flag, then redraw' );
	// The way back out, when the editor was a detour from something still
	// open behind it. Read and cleared BEFORE the redraw, or a second visit
	// inherits the first one's way back and returns to a panel nobody opened.
	assert.ok( /removeData\( 'cbu-after-editor' \);[\s\S]{0,200}refreshPresetPanels\(\)/
		.test( close ), 'the continuation is taken before the redraw' );
	assert.ok( /if \( back \) \{\s*\$into\.hide\(\);\s*back\(\);/.test( close ),
		'and it replaces the bar rather than being drawn on top of it' );
	// A way back belongs to one visit to the editor. The toolbar button draws
	// over the panel without closing the editor in it, so the clearing sits
	// where every non-editor draw passes.
	var render = source.slice( source.indexOf( 'function renderPresets(' ),
		source.indexOf( 'function presetTargetOf' ) );
	assert.ok( /removeData\( 'cbu-after-editor' \)/.test( render ),
		'drawing anything else in that panel ends the visit' );
	var editor = source.slice( source.indexOf( 'function openPresetEditor' ),
		source.indexOf( 'dlg.presetButton = new' ) );
	assert.strictEqual( ( editor.match( /closePresetEditor\( \$into \)/g ) || [] ).length,
		3, 'saved, cancelled, and abandoned because it was deleted underneath' );
	assert.ok( !/cancel\.on\( 'click', refreshPresetPanels \)/.test( editor ),
		'cancelling through the guarded refresh left the form on screen' );
} );

t( 'presets are applied beside the files and managed in Settings', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var bar = source.slice( source.indexOf( 'function renderPresetBar' ),
		source.indexOf( 'function renderPresetList' ) );
	var list = source.slice( source.indexOf( 'function renderPresetList' ),
		source.indexOf( 'dlg.renameButton = new' ) );

	// The bar beside the files offers no way to change a preset, a panel of
	// greyed-out managing controls reads as a broken screen.
	[ 'Delete this preset', 'Edit this preset', 'Make default' ].forEach(
		function ( managing ) {
			assert.strictEqual( bar.indexOf( managing ), -1,
				'the bar must not offer: ' + managing );
			assert.ok( list.indexOf( managing ) !== -1,
				'and the list must: ' + managing );
		} );

	// Nothing in the bar is disabled by the selection: a preset can always be
	// dragged, and pressing one with nothing ticked says what it needs.
	assert.ok( !/cbu-preset-chip[\s\S]{0,400}disabled/.test( bar ),
		'a chip is never greyed out' );
	assert.ok( /if \( !now\.length \)[\s\S]{0,200}mw\.notify/.test( bar ),
		'pressing one with nothing ticked has to explain itself' );
	assert.ok( /picked = aimed \? \[ aimed \] : selectedJobs\(\)/.test( bar ),
		'the target is read when pressed, not when the bar was drawn' );
	// And a published file is left alone here too. Dragging a preset onto one
	// refuses and says why; pressing the same preset in this bar used to write
	// over it without a word.
	assert.ok( /now = picked\.filter\( metaWritable \)/.test( bar ),
		'a file already sent is not written to from the bar either' );
	assert.ok( /picked\.length \?[\s\S]{0,120}already been published/.test( bar ),
		'and pressing one over nothing but published files says so' );
	assert.ok( /aimed = presetTargetOf\( \$into \)/.test( bar ),
		'and the bar opened from a row aims at that row, not at the ticks' );

	// The bar is two gestures and nothing else: drag, or press. Every button
	// that merely stood there was one more thing to read past.
	// Counted as constructions, not as words: the comment explaining why the
	// buttons went away names them, and a text search trips over that.
	// Two now. The second is the + that writes a new preset, which is not one
	// more thing to read past: making a preset was reachable from a described
	// file and from Settings, and from neither of them when what you had in
	// front of you was this panel telling you that you have none.
	assert.strictEqual( ( bar.match( /new OO\.ui\.ButtonWidget/g ) || [] ).length, 2,
		'the bar holds the one that closes it and the one that adds a preset' );
	assert.ok( /icon: 'add'[\s\S]{0,200}openPresetEditor\( null, \$into \)/.test( bar ),
		'and the + opens the blank editor in this panel, as Settings does' );
	assert.ok( /press \+ above/.test( bar ),
		'which the empty panel points at, since that is where it is read' );
	assert.ok( /New preset…/.test( list ), 'making one from scratch is in Settings' );
	// ...and making one out of a file is asked for on that file. It was an
	// entry in the selection menu, which meant ticking the right file and
	// knowing that only the first tick counted, for fields that are on the
	// screen in front of you when the row is open.
	assert.ok( !/newpreset/.test( source ), 'not a thing done to a selection' );
	var tools = source.slice( source.indexOf( 'var presetFromThis = new' ),
		source.indexOf( "classes: [ 'cbu-row-tools' ]" ) );
	assert.ok( /presetFromFields\( row\.job\.meta, row\.panel\.\$element \)/.test( tools ),
		'the button saves the fields of the file it sits on, into an editor ' +
			'that opens under it' );

	// Deleting reads the position now, not when the row was drawn.
	assert.ok( /var at = presets\.indexOf\( preset \)/.test( list ),
		'a stale position deletes the wrong preset' );
} );

t( 'a preset can be dragged onto a file', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// Its own MIME type, so the folder drop handler that sits above every row
	// in the capture phase never mistakes a preset for files.
	assert.ok( /PRESET_MIME = 'application\/x-cbu-preset'/.test( source ) );
	var folderDrop = source.slice( source.indexOf( 'function onFolderDrop' ),
		source.indexOf( 'function onFolderDrop' ) + 1200 );
	assert.ok( /item\.kind === 'file'/.test( folderDrop ),
		'the folder handler must only claim drags that carry files' );
	var accept = source.slice( source.indexOf( 'Row.prototype.acceptPresetDrops' ),
		source.indexOf( 'Row.prototype.acceptPresetDrops' ) + 2200 );
	assert.ok( /!metaWritable\( row\.job \)/.test( accept ) &&
		/picked\.filter\( metaWritable \)/.test( accept ),
	'a file already sent must not be rewritten by a drop, alone or in a selection' );
	assert.ok( /row\.isSelected\(\) && picked\.length > 1/.test( accept ),
		'dropping on a selected file acts on the selection' );
	assert.ok( /applyPresetTo\( preset, targets \)/.test( accept ) );
	// One apply path, so the button and the drop cannot drift apart.
	assert.strictEqual( ( source.match( /applyPresetTo\(/g ) || [] ).length, 3,
		'the definition and exactly two callers' );
	assert.ok( /function applyPresetTo[\s\S]{0,2000}undoApply/.test( source ),
		'dragging onto three hundred files must be as undoable as the button was' );
} );

t( 'there is one mechanism for what a file starts with', function () {
	// The batch settings and the presets were the same idea twice: the same
	// fields, applied to the same files, edited on two screens.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	[ 'setupTemplate', 'setupSource', 'setupAuthor', 'setupLang', 'applyToAll',
		'readSetup' ].forEach( function ( gone ) {
		assert.strictEqual( source.indexOf( gone ), -1,
			gone + ' belonged to the duplicated batch fields' );
	} );
	assert.ok( /function applyDefaults[\s\S]{0,300}defaultPreset\(\)/.test( source ),
		'a new file must start from the default preset' );
	// Whatever the preset says, a new file has to be uploadable.
	var ad = source.slice( source.indexOf( 'function applyDefaults' ),
		source.indexOf( 'function applyDefaults' ) + 1100 );
	assert.ok( /usableLicense/.test( ad ), 'a licence is guaranteed' );
	assert.ok( /!meta\.template/.test( ad ), 'a template is guaranteed' );
	// Editing the default must not silently demote it.
	assert.ok( /made\.isDefault = presets\[ at \]\.isDefault/.test( source ),
		'the flag has to survive an edit' );
	// And it cannot be deleted, because something must always answer the
	// question "what is this file before anyone touches it?".
	assert.ok( /disabled: preset\.isDefault/.test( source ),
		'the default preset cannot be deleted' );
	// lang was the only field a preset could not carry, which is the only
	// reason these were two different things.
	assert.ok( /key: 'lang'/.test( source ), 'a preset can carry the language' );
} );

/*
 * What a new file starts with, run rather than read.
 *
 * The Default preset, the language chosen in Settings and the correction
 * settleDefaultLanguage() makes all meet in applyDefaults(), and none of it
 * is in the exports, because it works on the presets the page loaded. So it
 * is cut out of the source and handed the presets, the settings, and what
 * Commons answers about a language template.
 */
function defaultsHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	return new Function( 'lib', 'state', [
		'var presets = state.presets, presetsUnread = !!state.presetsUnread,',
		'    settings = state.settings, COPYABLE = lib.COPYABLE,',
		'    CUSTOM_LICENSE = lib.CUSTOM_LICENSE, templateKey = lib.templateKey,',
		'    syncDescriptionFields = lib.syncDescriptionFields,',
		'    blankDescriptions = lib.blankDescriptions;',
		'function savePresets() { state.saves = ( state.saves || 0 ) + 1;',
		'    return { then: function ( ok ) { ok(); } }; }',
		'function checkTemplatesExist() {',
		'    return { then: function ( ok ) { ok( state.templates || {} ); } }; }',
		cut( '\tfunction cloneValue( value ) {', '\t/**\n\t * The files below `source`' ),
		cut( '\tfunction defaultPreset() {',
			'\t/**\n\t * The presets there is any point in applying' ),
		cut( '\tfunction presetFromMeta( name, meta ) {',
			'\t/**\n\t * Apply a preset to some files, with a way back.' ),
		cut( '\tfunction ensureDefault() {',
			'\t/**\n\t * Save the list, and put it back as it was if the page refuses' ),
		cut( '\tvar defaults = {',
			'\t/* --------------------------------------------------------------- rows */' ),
		cut( '\tfunction settleDefaultLanguage() {',
			'\t/**\n\t * A box that only a real language code gets out of.' ),
		'return { defaults: defaults, ensureDefault: ensureDefault,',
		'    setDefaultLanguage: setDefaultLanguage, applyDefaults: applyDefaults,',
		'    presetLanguage: presetLanguage,',
		'    settle: settleDefaultLanguage };'
	].join( '\n' ) )( lib, state );
}

t( 'the language chosen in Settings is the one a new file starts in', function () {
	// Found 2026-10-16. On the first visit the Default preset was made from
	// the batch defaults, which carry the interface language, and a new file
	// takes its language from that preset before defaults.lang is looked at.
	// So the Settings box, which wrote only defaults.lang, did nothing for
	// anyone who had opened the tool once. Interface in English, box set to
	// es, and every file still started in English and was published so.
	function newFile( h ) {
		return h.applyDefaults( { filename: 'Plaza.jpg', description: '',
			categories: [] } ).lang;
	}
	var old = { settings: { lang: '' }, presets: [ { name: 'Default', isDefault: true,
			meta: { template: 'Information', license: 'self|cc-by-sa-4.0', lang: 'en' } } ] },
		h = defaultsHarness( old );
	h.defaults.lang = 'es';                    // what the box wrote, and all it wrote
	old.settings.lang = 'es';
	var undo = h.setDefaultLanguage( 'es' );
	assert.strictEqual( newFile( h ), 'es', 'THE BUG: the new file started in en' );
	undo();
	assert.deepStrictEqual( old.presets[ 0 ].meta.lang, 'en',
		'and a page that refuses the edit gets the preset back as it was' );

	// Empty is "follow the interface". The preset stops naming a language,
	// so the interface language decides, as the help text always said.
	h.setDefaultLanguage( 'es' );
	h.defaults.lang = 'fr';
	h.setDefaultLanguage( '' );
	assert.deepStrictEqual( { named: 'lang' in old.presets[ 0 ].meta, starts: newFile( h ) },
		{ named: false, starts: 'fr' }, 'an empty box hands the language back' );
	assert.strictEqual( h.setDefaultLanguage( '' ), null,
		'nothing to change is nothing to save' );

	// A Default preset carrying a description names its language there too,
	// and applying the preset reads that one first, so it follows.
	var described = { settings: { lang: '' }, presets: [ { name: 'Default',
			isDefault: true, meta: { license: 'self|cc-by-sa-4.0', lang: 'en',
				description: 'Museo Alejandro Otero',
				descriptions: [ { lang: 'en', text: 'Museo Alejandro Otero' } ] } } ] },
		d = defaultsHarness( described );
	d.setDefaultLanguage( 'es' );
	assert.strictEqual( newFile( d ), 'es', 'the description is relabelled with it' );
	// And emptied, it follows the interface language too, or new files went
	// on starting in es while the box said the interface. Found in review on
	// 2026-10-17.
	d.defaults.lang = 'fr';
	d.setDefaultLanguage( '' );
	assert.deepStrictEqual( [ newFile( d ), d.presetLanguage( described.presets[ 0 ] ) ],
		[ 'fr', 'fr' ], 'emptied, the description follows, and the box can say so' );

	// No preset that may be written, nothing written. A page that could not
	// be read is never written over, and before the presets arrive there is
	// no Default preset at all.
	var unread = { presetsUnread: true, settings: { lang: '' }, presets: [ { name: 'Default',
			isDefault: true, meta: { lang: 'en' } } ] };
	assert.strictEqual( defaultsHarness( unread ).setDefaultLanguage( 'es' ), null,
		'a presets page that could not be read is not written' );
	assert.strictEqual( unread.presets[ 0 ].meta.lang, 'en', 'nor changed in memory' );
	assert.strictEqual( defaultsHarness( { settings: {}, presets: [] } )
		.setDefaultLanguage( 'es' ), null, 'and before the presets arrive there is none' );

	// For somebody new, the guess from the interface is not frozen into the
	// preset, so the box, and the correction of a variant that has no
	// template, reach the files.
	var fresh = { settings: { lang: '' }, presets: [] },
		n = defaultsHarness( fresh );
	n.defaults.lang = 'de-formal';             // init() takes it from the interface
	n.ensureDefault();
	assert.ok( !( 'lang' in fresh.presets[ 0 ].meta ),
		'THE BUG: the guess outlived every later answer' );
	fresh.templates = { 'De-formal': false };
	n.settle();
	assert.strictEqual( newFile( n ), 'de',
		'THE BUG: a preset made with de-formal kept every file on de-formal' );
	// A language somebody chose is carried, as before.
	var chosen = { settings: { lang: 'es' }, presets: [] },
		c = defaultsHarness( chosen );
	c.defaults.lang = 'es';
	c.ensureDefault();
	assert.strictEqual( chosen.presets[ 0 ].meta.lang, 'es',
		'a language chosen in Settings goes into a new Default preset' );

	// The Settings form itself, cut out with its widgets standing in. The box
	// shows the Default preset's language, so only a code it is changed to
	// may reach that preset, and only once the typing has stopped.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var form = { box: 'en', timers: [], carried: [], missing: { 'es-419': true },
		settings: { lang: 'es' }, defaults: { lang: 'es' },
		preset: { meta: { lang: 'en' } } };
	var readForm = new Function( 'lib', 'form', [
		'var settings = form.settings, defaults = form.defaults, filling = false,',
		'    knownLanguages = { en: 1, es: 1, fr: 1, "es-419": 1 }, languageTimer = null,',
		'    languagePending = null, languageChosen = null,',
		'    languageProblem = lib.languageProblem, mw = { notify: function () {} },',
		'    presetLanguage = lib.presetLanguage,',
		'    unticked = { isSelected: function () { return false; } },',
		'    themeInput = { getValue: function () { return "auto"; } },',
		'    chunkInput = { getValue: function () { return "big"; } },',
		'    showLog = unticked, showAllFields = unticked, reuseCats = unticked,',
		'    sortLangs = unticked, showNearby = unticked, keepBytesBox = unticked,',
		'    prestashBox = unticked, inOrderBox = unticked, tidyBox = unticked,',
		'    langInput = { settledValue: function () { return form.box; } };',
		'function setTimeout( fn ) { form.timers.push( fn ); return form.timers.length; }',
		'function clearTimeout( id ) { if ( id ) { form.timers[ id - 1 ] = null; } }',
		'function languageTemplateProblem( code ) {',
		'    return form.missing[ code ] ? "no template" : null; }',
		'function defaultPreset() { return form.preset; }',
		'function setDefaultLanguage( code ) { form.carried.push( code ); return null; }',
		'function uiLanguage() { return "en"; }',
		'function settleDefaultLanguage() {}',
		'function savePresetsOr() {}',
		'function refreshPresetPanels() {}',
		'function refreshLicenseOptions() {}',
		'function applySettings() {}',
		'function scheduleSave() {}',
		cut( '\t\tfunction defaultLanguageNow() {', '\t\t/**\n\t\t * Put that language in the box.' ),
		cut( '\t\tfunction scheduleDefaultLanguage( code ) {', '\t\tfunction fillSettingsForm() {' ),
		cut( '\t\tfunction readSettingsForm() {',
			'\t\t/**\n\t\t * Write the settings page once the changes stop.' ),
		'return readSettingsForm;'
	].join( '\n' ) )( lib, form );
	function settled( box ) {
		form.box = box;
		readForm();
		var run = form.timers.splice( 0, form.timers.length ).filter( Boolean );
		run.forEach( function ( fn ) {
			fn();
		} );
		var carried = form.carried.splice( 0, form.carried.length );
		return carried;
	}
	// A settings page from before, still saying es, beside a preset that
	// says en. Switching the theme must not carry the stale es anywhere.
	assert.deepStrictEqual( settled( 'en' ), [], 'the box only showed what was there' );
	// Nor may a code the list does not know, which the stale setting used
	// to stand in for, nor one Commons has said has no template.
	assert.deepStrictEqual( [ settled( 'xyz' ), settled( 'es-4' ), settled( 'es-419' ) ],
		[ [], [], [] ], 'nothing that would hold every new file is carried' );
	assert.strictEqual( form.settings.lang, 'en', 'and none of them is stored either' );
	form.box = 'fr';
	readForm();
	assert.deepStrictEqual( settled( 'en' ), [],
		'going back to what it showed cancels what was on its way' );
	assert.deepStrictEqual( [ settled( 'fr' ), settled( '' ) ], [ [ 'fr' ], [ '' ] ],
		'a real change is carried, empty included' );
	// Commons can answer between the typing and the carrying.
	form.box = 'es';
	readForm();
	form.missing.es = true;
	form.timers.splice( 0, form.timers.length ).filter( Boolean ).forEach( function ( fn ) {
		fn();
	} );
	assert.deepStrictEqual( form.carried, [], 'a code found to have no template by then stays' );
	// The save the carrying goes through.
	var carry = cut( '\t\tfunction scheduleDefaultLanguage( code ) {', '\t\tfunction fillSettingsForm() {' );
	assert.ok( /savePresetsOr\( undo, function \(\) \{\s*refreshPresetPanels\(\);/.test( carry ),
		'through the save every preset button uses, with the lists drawn again' );
	assert.ok( /showDefaultLanguage\(\);\s*langInput\.\$input\.attr\( 'placeholder'/
		.test( source ) && /dlg\.showDefaultLanguage\(\);/.test( source ),
	'and the box shows the preset\'s language, filled and redrawn' );
} );

t( 'opening the workspace writes nothing, even when the Default preset has to be made',
	function () {
		// Found 2026-10-23. ensureDefault() saved the Default it had just
		// made, so opening the workspace wrote the presets page with nobody
		// pressing anything. It did on the first visit, and on the next one
		// after any hand edit that left no preset marked as the default,
		// which a page keyed by name cannot say at all. That page came back
		// as a list, without the entry it could not read.
		var first = { settings: { lang: '' }, presets: [] },
			h = defaultsHarness( first );
		assert.strictEqual( h.ensureDefault(), first.presets,
			'what loadPresets() hands on is the list itself' );
		assert.strictEqual( first.saves, undefined,
			'THE BUG: the page was written as the workspace opened' );
		assert.deepStrictEqual( first.presets.map( function ( preset ) {
			return [ preset.name, preset.isDefault, preset.meta.license ];
		} ), [ [ 'Default', true, 'self|cc-by-sa-4.0' ] ],
		'and the Default is still there for the files added a second later' );

		var keyed = { settings: { lang: '' }, presets: lib.parsePresets(
				'{"Museo":{"author":"W"},"Broken":"oops"}' ) },
			k = defaultsHarness( keyed );
		k.ensureDefault();
		assert.strictEqual( keyed.saves, undefined,
			'THE BUG: a page keyed by name was rewritten as a list as it was read' );
		assert.deepStrictEqual( keyed.presets.map( function ( preset ) {
			return preset.name + ( preset.isDefault ? ' (default)' : '' );
		} ), [ 'Default (default)', 'Museo' ] );

		// The old batch settings reach it on every visit until something is
		// saved, because nothing ever writes them again.
		var old = { settings: { lang: '', batch: { license: 'PD-USGov',
				source: 'https://images.nasa.gov/', author: 'NASA' } }, presets: [] },
			o = defaultsHarness( old );
		o.ensureDefault();
		var meta = o.applyDefaults( { filename: 'Moon.jpg', description: '', categories: [] } );
		assert.deepStrictEqual( [ meta.license, meta.source, meta.author, old.saves ],
			[ 'PD-USGov', 'https://images.nasa.gov/', 'NASA', undefined ],
			'carried over without a write' );
		// And it is ensured once, not once per call.
		o.ensureDefault();
		assert.strictEqual( old.presets.length, 1 );
	} );

/*
 * The language box of Settings with the form around it, run rather than read.
 *
 * The box is the real one, from languageBoxHarness(). The form is what
 * buildWorkspace() declares from its first flag to the line that hands the
 * form to the dialog, so the listeners are the ones the page binds, and the
 * redraw that any setting causes runs through the real refreshLicenseOptions()
 * and refreshPresetPanels() into showDefaultLanguage(). The Default preset is
 * changed by the real setDefaultLanguage(). The other widgets, the saves and
 * the two second timers are stand-ins the test drives.
 */
function settingsLanguageHarness( presetLang, storedLang ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var known = { en: 'English', es: 'español', fr: 'français',
			'es-419': 'español de América Latina' },
		h = languageBoxHarness( known ),
		state = { known: known, cache: h.cache, notices: h.notices, timers: [], saves: [],
			delays: [], written: 0,
			settings: { theme: 'auto', lang: storedLang || '', chunkSize: 'big' },
			defaults: { lang: storedLang || 'en' },
			presets: [ { name: 'Default', isDefault: true,
				meta: presetLang ? { lang: presetLang } : {} } ] };
	// A checkbox, or the theme and the chunk size, which say change when
	// their value moves, as OOUI's do.
	function Widget( value ) {
		this.value = value;
		this.handlers = [];
	}
	Widget.prototype.on = function ( name, fn ) {
		this.handlers.push( fn );
	};
	Widget.prototype.getValue = Widget.prototype.isSelected = function () {
		return this.value;
	};
	Widget.prototype.setValue = Widget.prototype.setSelected = function ( value ) {
		if ( value !== this.value ) {
			this.value = value;
			this.handlers.forEach( function ( fn ) {
				fn( value );
			} );
		}
	};
	var box = h.box( '' ),
		form = new Function( 'lib', 'state', 'langInput', 'Widget', [
			'var settings = state.settings, defaults = state.defaults,',
			'    presets = state.presets, presetsUnread = false, rows = {},',
			'    knownLanguages = state.known, templateExistsCache = state.cache,',
			'    templateKey = lib.templateKey, languageProblem = lib.languageProblem,',
			'    syncDescriptionFields = lib.syncDescriptionFields,',
			'    presetLanguage = lib.presetLanguage, blankDescriptions = lib.blankDescriptions,',
			'    CHUNK_CHOICES = { big: 1 }, DEFAULT_CHUNK = "big",',
			'    mw = { notify: function ( text ) { state.notices.push( text ); } },',
			'    themeInput = new Widget( "auto" ), chunkInput = new Widget( "big" ),',
			'    showLog = new Widget( false ), showAllFields = new Widget( false ),',
			'    reuseCats = new Widget( false ), sortLangs = new Widget( false ),',
			'    showNearby = new Widget( false ), keepBytesBox = new Widget( false ),',
			'    prestashBox = new Widget( false ), inOrderBox = new Widget( false ),',
			'    tidyBox = new Widget( false ), settingsSaved = { setLabel: function () {} },',
			'    idle = { data: function () { return false; } },',
			'    dlg = { $presets: idle, $presetsSetup: idle, $licenses: idle }, dialog = dlg;',
			'function setTimeout( fn, ms ) { state.timers.push( fn ); state.delays.push( ms );',
			'    return state.timers.length; }',
			'function clearTimeout( id ) { if ( id ) { state.timers[ id - 1 ] = null; } }',
			'function uiLanguage() { return "en"; }',
			'function settleDefaultLanguage() {}',
			'function renderPresets() {}',
			'function renderLicenses() {}',
			'function applySettings() {}',
			'function settingsPage() { return "User:Example/batch-uploader.json"; }',
			'function saveSettings() { state.written++; return { then: function () {} }; }',
			'function savePresetsOr( undo, done ) {',
			'    state.saves.push( presets[ 0 ].meta.lang || "" ); done(); }',
			cut( '\tfunction cloneValue( value ) {', '\t/**\n\t * The files below `source`' ),
			cut( '\tfunction defaultPreset() {',
				'\t/**\n\t * The presets there is any point in applying' ),
			cut( '\tfunction setDefaultLanguage( code ) {',
				'\t/**\n\t * Save the list, and put it back as it was if the page refuses' ),
			cut( '\tfunction languageTemplateProblem( code ) {',
				'\t/**\n\t * Template names starting with what has been typed' ),
			cut( '\tfunction refreshLicenseOptions() {',
				'\t/**\n\t * Which files will NOT go if Publish is pressed right now.' ),
			cut( '\t\tfunction refreshPresetPanels() {',
				'\t\t/**\n\t\t * Leave the editor and go back to the list.' ),
			'dlg.refreshPresetPanels = refreshPresetPanels;',
			cut( '\t\tvar filling = false,', '\t\tvar settingsDone = new OO.ui.ButtonWidget( {' ),
			'fillSettingsForm();',
			'return { toggles: [ showLog, showAllFields, reuseCats, sortLangs, showNearby ],',
			'    redraw: refreshPresetPanels, fromRow: dlg.scheduleSettingsSave };'
		].join( '\n' ) )( lib, state, box, Widget );
	return {
		box: box,
		answer: h.answer,
		notices: h.notices,
		settings: state.settings,
		defaults: state.defaults,
		preset: state.presets[ 0 ],
		saves: state.saves,
		// What a click on the nth checkbox of the form does.
		click: function ( n ) {
			form.toggles[ n ].setSelected( !form.toggles[ n ].isSelected() );
		},
		// What saving a preset in its editor, or a save refused, ends with.
		redraw: function () {
			form.redraw();
		},
		// The row's own toggle, which writes through the same timer.
		fromRow: function () {
			form.fromRow();
		},
		// How long each timer still waiting was set for, and how many times
		// the settings page has been written.
		waiting: function () {
			return state.delays.filter( function ( ms, i ) {
				return !!state.timers[ i ];
			} );
		},
		written: function () {
			return state.written;
		},
		// Two seconds go by, so whatever was waiting on a timer happens. Run
		// in place, because a timer's number is where it sits in the list,
		// and the ones it sets go round on the next wait.
		wait: function () {
			state.timers.forEach( function ( fn, i ) {
				if ( fn ) {
					state.timers[ i ] = null;
					fn();
				}
			} );
		}
	};
}

t( 'what the Settings language box is left saying reaches the Default preset, unless Commons turns it down', function () {
	// Emptied the usual way, a click and Backspace. The click empties the
	// box by itself, so Backspace changes no value and leaving it fires no
	// change, and the box went unread.
	var cleared = settingsLanguageHarness( 'es', 'es' );
	cleared.box.fire( 'focus' );
	cleared.box.fire( 'keydown', { which: 8 } );
	cleared.box.fire( 'blur' );
	cleared.wait();
	assert.deepStrictEqual( {
		box: cleared.box.getValue(), stored: cleared.settings.lang,
		named: 'lang' in cleared.preset.meta, saves: cleared.saves,
		said: cleared.notices[ cleared.notices.length - 1 ]
	}, {
		box: '', stored: '', named: false, saves: [ '' ],
		said: 'New files will start in your interface language, and your ' +
			'Default preset no longer sets one.'
	}, 'THE BUG: the preset kept es, and the settings page still said es' );

	// Any other setting redraws the box. While a code is on its way to the
	// preset, the redraw shows that code and not the one it replaces.
	var typed = settingsLanguageHarness( 'en' );
	typed.box.fire( 'focus' );
	typed.box.type( 'fr' );
	typed.box.fire( 'blur' );
	typed.click( 0 );
	var shown = typed.box.getValue();
	typed.click( 1 );
	var stored = typed.settings.lang;
	typed.wait();
	assert.deepStrictEqual( {
		shown: shown, stored: stored, preset: typed.preset.meta.lang,
		saves: typed.saves, box: typed.box.getValue()
	}, { shown: 'fr', stored: 'fr', preset: 'fr', saves: [ 'fr' ], box: 'fr' },
	'THE BUG: one tick put en back in the box, a second stored it, and fr was lost' );
	// Not while the caret is still in the box. A pause in the middle of a
	// code wrote its first letters to the presets page and said new files
	// would start in them. Found in review on 2026-10-17.
	var slow = settingsLanguageHarness( 'en' );
	slow.box.fire( 'focus' );
	slow.box.type( 'es' );
	slow.wait();
	assert.deepStrictEqual( slow.saves, [], 'nothing is carried while the box has the caret' );
	slow.box.fire( 'blur' );
	slow.wait();
	slow.wait();
	assert.deepStrictEqual( slow.saves, [ 'es' ], 'and the code goes once the box is left' );
	// Once it has landed the box follows the preset again, edited elsewhere.
	typed.preset.meta.lang = 'es';
	typed.redraw();
	assert.strictEqual( typed.box.getValue(), 'es', 'nothing is on its way any more' );
	// The same for an emptied box, which is on its way as '' and not as null.
	var emptied = settingsLanguageHarness( 'es', 'es' );
	emptied.box.fire( 'focus' );
	emptied.box.fire( 'keydown', { which: 8 } );
	emptied.box.fire( 'blur' );
	emptied.click( 0 );
	emptied.click( 1 );
	emptied.wait();
	assert.deepStrictEqual( { stored: emptied.settings.lang,
		named: 'lang' in emptied.preset.meta },
	{ stored: '', named: false }, 'empty is a code on its way like any other' );
	// And going back to what the box showed calls the carrying off, so the
	// redraw shows that again and not the code that is no longer coming.
	var undone = settingsLanguageHarness( 'en' );
	undone.box.fire( 'focus' );
	undone.box.type( 'fr' );
	undone.box.setValue( '' );
	undone.box.type( 'en' );
	undone.box.fire( 'blur' );
	undone.click( 0 );
	undone.click( 1 );
	undone.wait();
	assert.deepStrictEqual( { box: undone.box.getValue(), stored: undone.settings.lang,
		preset: undone.preset.meta.lang, saves: undone.saves },
	{ box: 'en', stored: 'en', preset: 'en', saves: [] },
	'a change of mind writes nothing' );
	// Nor does a click in the box and nothing more, even when the preset
	// moved while the caret was in it, which the box is not redrawn for.
	var looked = settingsLanguageHarness( 'en' );
	looked.box.fire( 'focus' );
	looked.preset.meta.lang = 'fr';
	looked.redraw();
	looked.box.fire( 'blur' );
	looked.click( 0 );
	looked.wait();
	assert.deepStrictEqual( { box: looked.box.getValue(), preset: looked.preset.meta.lang,
		saves: looked.saves },
	{ box: 'fr', preset: 'fr', saves: [] }, 'nothing is carried by being looked at' );

	// Commons answers while the caret is still in the box. Leaving it then
	// takes the code back, to the last one Commons has not turned down.
	var answered = { En: true, Es: true, Fr: true, 'Es-419': false },
		slow = settingsLanguageHarness( 'en' );
	slow.box.fire( 'focus' );
	slow.box.type( 'es-419' );
	slow.answer( answered );
	// Not under the caret, though. What is being typed is left alone.
	var typing = slow.box.getValue();
	slow.box.fire( 'blur' );
	slow.wait();
	assert.deepStrictEqual( { typing: typing, box: slow.box.getValue(),
		stored: slow.settings.lang, preset: slow.preset.meta.lang, saves: slow.saves },
	{ typing: 'es-419', box: 'es', stored: 'es', preset: 'es', saves: [ 'es' ] },
	'THE BUG: es-419 was stored as the language every new file starts in' );

	// Or after the box was left, which is the usual case when the code was
	// picked from the menu or typed without a pause. Taken back all the
	// same, and said.
	var late = settingsLanguageHarness( 'en' );
	late.box.fire( 'focus' );
	late.box.type( 'es-419' );
	late.box.fire( 'blur' );
	var before = { stored: late.settings.lang, kept: late.defaults.lang };
	late.answer( answered );
	late.wait();
	assert.deepStrictEqual( {
		before: before, box: late.box.getValue(), stored: late.settings.lang,
		kept: late.defaults.lang, preset: late.preset.meta.lang,
		said: late.notices.indexOf( 'Commons has no template for the language ' +
			'"es-419", so the description would show as a red link instead of ' +
			'its text. Use es instead.' ) !== -1
	}, {
		before: { stored: 'es-419', kept: 'es-419' },
		box: 'es', stored: 'es', kept: 'es', preset: 'es', said: true
	}, 'THE BUG: nothing looked again once the answer came, and es-419 stayed stored' );

	// Even once it had reached the preset, when Commons took longer than the
	// two seconds the carrying waits.
	var later = settingsLanguageHarness( 'en' );
	later.box.fire( 'focus' );
	later.box.type( 'es-419' );
	later.box.fire( 'blur' );
	later.wait();
	var carried = later.preset.meta.lang;
	later.answer( answered );
	later.wait();
	assert.deepStrictEqual( { carried: carried, preset: later.preset.meta.lang,
		stored: later.settings.lang },
	{ carried: 'es-419', preset: 'es', stored: 'es' },
	'a late answer takes back a code the preset already has' );
	// And an answer that lands while the caret is back in the box is acted
	// on when the box is left, typed in or not, going back to the same es
	// as in every case above. Found in review on 2026-10-23. The click had
	// started the list of codes again with es-419 alone, so the box went to
	// empty and the Default preset lost its language.
	var refocused = settingsLanguageHarness( 'en' );
	refocused.box.fire( 'focus' );
	refocused.box.type( 'es-419' );
	refocused.box.fire( 'blur' );
	refocused.wait();
	refocused.box.fire( 'focus' );
	refocused.answer( answered );
	refocused.box.fire( 'blur' );
	refocused.wait();
	assert.deepStrictEqual( { box: refocused.box.getValue(),
		preset: refocused.preset.meta.lang, stored: refocused.settings.lang },
	{ box: 'es', preset: 'es', stored: 'es' },
	'THE BUG: the box went to empty and the preset lost its language' );

	// Only a code chosen here. A preset given es-419 somewhere else is shown
	// and marked, and not rewritten by the answer.
	var elsewhere = settingsLanguageHarness( 'es-419' );
	elsewhere.answer( answered );
	elsewhere.wait();
	assert.deepStrictEqual( { box: elsewhere.box.getValue(),
		preset: elsewhere.preset.meta.lang, saves: elsewhere.saves,
		said: elsewhere.notices },
	{ box: 'es-419', preset: 'es-419', saves: [], said: [] },
	'nothing in the presets page changes unless the box was changed' );
} );

t( 'a box ticked in Settings is written at once, and only typing waits for the pause',
	function () {
		// Found 2026-10-23. Every change waited two seconds before the
		// settings page was written, and nothing wrote it when the tab was
		// closed in them. Switching off the copy kept in the browser freed
		// the disk at once, and the next visit copied every file into it
		// again, because the page still said to.
		var h = settingsLanguageHarness( 'en' );
		h.wait();
		h.click( 0 );
		assert.deepStrictEqual( h.waiting(), [ 0 ],
			'THE BUG: a ticked box waited two seconds to be written' );
		h.wait();
		assert.strictEqual( h.written(), 1, 'and it is written, once' );
		h.fromRow();
		assert.deepStrictEqual( h.waiting(), [ 0 ],
			'THE BUG: so did the row\'s own toggle, which shares the timer' );
		h.wait();
		assert.strictEqual( h.written(), 2 );
		// A code being typed still waits for the pause, or every key would be
		// an edit on Commons, which is why the pause is there at all.
		h.box.fire( 'focus' );
		h.box.type( 'fr' );
		h.box.fire( 'blur' );
		assert.ok( h.waiting().length && h.waiting().indexOf( 0 ) === -1,
			'typing waits: ' + h.waiting() );
		// And a box ticked while it waits takes the code along in one write.
		h.click( 1 );
		h.wait();
		assert.deepStrictEqual( [ h.written(), h.settings.lang ], [ 3, 'fr' ],
			'one write for both' );
	} );


t( 'presets are managed where the files are', function () {
	// Applying a preset needs a selection, and the selection lives on the queue
	// screen. Sending the user to Settings to apply one was backwards.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var menu = source.slice( source.indexOf( 'dlg.renameButton.on( ' ),
		source.indexOf( 'dlg.onlyProblems = new' ) );
	// There is no 'preset' branch any anymore, which the test above pins. What
	// has to stay true is that NOTHING the selection menu does sends the user
	// to another screen. Anchored on the handler itself rather than on one of
	// its branches: every branch anchor used here so far has been deleted by a
	// later change, and slicing from an anchor that no longer exists left
	// indexOf at -1, so this assertion was reading one tab character.
	assert.ok( menu.length > 200, 'the slice must still hold the handler' );
	assert.ok( menu.indexOf( "showScreen( 'settings' )" ) === -1,
		'acting on the ticked files must not change screen' );
	var ws = source.slice( source.indexOf( 'function buildWorkspace()' ),
		source.indexOf( 'function mountWorkspace()' ) );
	var queue = ws.slice( ws.indexOf( "addClass( 'cbu-screen-queue' )" ) );
	assert.ok( queue.indexOf( 'dlg.$presets' ) !== -1,
		'the preset panel belongs to the queue screen' );
} );

t( 'a removal that is taken back comes back whole', function () {
	// Everything the audit found wrong with undo, in one place: both bins go
	// through removeJobs, and restoring is the only way back.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var restore = source.slice( source.indexOf( 'function restoreRemoved' ),
		source.indexOf( 'function removeJobs' ) );
	assert.ok( /jobs\.splice\( at, 0, job \)/.test( restore ),
		'a file must go back where it was, not to the end: renaming numbers by position' );
	assert.ok( /STATES\.UPLOADING[\s\S]{0,200}fullyStashed/.test( restore ),
		'a file taken out mid-flight must not come back stuck on "uploading"' );
	assert.ok( /\bpump\(\)/.test( restore ),
		'a running queue has to pick the restored file up' );
	assert.ok( /if \( !entry \)[\s\S]{0,60}return false/.test( restore ),
		'a second press of a stale Undo must do nothing' );
	assert.ok( /keepBytes\( job \)/.test( restore ),
		'the bytes went with the record, so they have to come back with it' );
	// Clearing `cancelled` is the only thing standing between a transport that
	// is still running and the row it belonged to, and an abort is not
	// instant. Anything still registered is asked to stop first.
	assert.ok( /aborters\[ job\.id \][\s\S]{0,160}delete aborters\[ job\.id \][\s\S]{0,60}job\.cancelled = false/
		.test( restore ),
	'and nothing in flight is handed a job that has stopped calling itself cancelled' );
	var remove = source.slice( source.indexOf( 'function removeJobs' ),
		source.indexOf( 'Row.prototype.removeJob' ) );
	assert.ok( /doomed\.forEach\( function \( job \) \{[\s\S]{0,400}deleteJob\( job\.id \)/
		.test( remove ),
		'a removal reaches the database at once: reloading during the Undo ' +
		'offer used to bring every removed file back' );
	assert.ok( /job\.publishNow = false;[\s\S]{0,120}deleteJob\( job\.id \)/.test( remove ),
		'and a binned file stops being one the user is asking to publish, or ' +
		'Undo would put it back and send it out of a waiting queue' );
	var timer = remove.slice( remove.indexOf( 'setTimeout' ) );
	assert.ok( !/deleteJob/.test( timer ),
		'by the time the offer runs out there is nothing left to delete' );
	assert.ok( /delete pendingUndo\[ id \]/.test( timer ),
		'the offer running out is what frees the memory it held' );
	// Every bin, one path: the row's own, the one for the ticked files, and
	// the one that empties the list.
	assert.strictEqual( ( source.match( /removeJobs\(/g ) || [] ).length, 4,
		'the definition and exactly three callers' );
} );

/**
 * Taking files off the list and putting them back, run rather than read.
 *
 * removeJobs() and restoreRemoved() are cut out of the source with the
 * register they share. Each Undo button is a stand-in kept in state.offers,
 * pressed through its click handler, every timer goes to state.timers to be
 * run when the test says, and saveJob() keeps the record as it was at the
 * call, which is what IndexedDB writes. The rows on screen are state.rows,
 * when a test has any.
 */
function undoHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.offers = [];
	state.timers = [];
	state.notices = [];
	state.saved = [];
	state.copies = [];
	return new Function( 'state', 'lib', [
		'var STATES = lib.STATES, fullyStashed = lib.fullyStashed,',
		'    jobs = state.jobs, blobs = state.blobs || {}, rows = state.rows || {},',
		'    aborters = {}, askedNow = state.askedNow || {},',
		'    noteLines = {}, dialog = null, lastTicked = null,',
		'    mw = { notify: function ( text ) { state.notices.push( text ); } },',
		'    document = { createTextNode: function ( text ) { return text; } },',
		'    OO = { ui: { ButtonWidget: function () {',
		'        var button = this;',
		'        button.on = function ( name, fn ) { button.press = fn; };',
		'        button.setDisabled = function () {};',
		'        state.offers.push( button ); } } };',
		'var setTimeout = function ( fn ) {',
		'    state.timers.push( fn ); return state.timers.length; };',
		'function $() { return { append: function () { return this; } }; }',
		'function saveJob( job ) { if ( !job.cancelled ) {',
		'    state.saved.push( JSON.parse( JSON.stringify( job ) ) ); } }',
		'function deleteJob() {}',
		// A job that still claims a copy is never copied again, so what the
		// copy was asked for with is the thing to keep.
		'function keepBytes( job ) {',
		'    state.copies.push( job.stored ? "claims a copy" : job.id ); }',
		'function ensureExif() {}',
		'function appendRow() {}',
		// The files the summary counts as held for a clash, as they stand
		// when it is drawn.
		'function updateSummary() { state.counted = jobs.filter( function ( job ) {',
		'    return job.nameClash; } ).map( function ( job ) { return job.id; } ); }',
		'function refreshCategoriesUsed() {}',
		'function pump() {}',
		cut( '\tfunction markNameClashes( list ) {', '\t/**\n\t * Look over the whole batch at once' ),
		cut( '\tvar UNDO_MS = 12000;', '\tRow.prototype.removeJob = function' ),
		'return { removeJobs: removeJobs, restoreRemoved: restoreRemoved,',
		'    listed: function () {',
		'        return jobs.map( function ( job ) { return job.id; } ); },',
		// The pass over the whole list that a rename runs, in checkTitles().
		'    clashPass: function () { markNameClashes( jobs ); },',
		'    pending: function () { return Object.keys( pendingUndo ); } };'
	].join( '\n' ) )( state, lib );
}

/** What the Undo of an offer that has nothing left to put back says. */
function tooLate( notice ) {
	return notice === 'Too late, those files are gone from the list.';
}

t( 'an Undo offer running out does not take a later one for the same file', function () {
	// Found 2026-10-23. A file binned by mistake, put back with Undo and
	// binned again had its second offer deleted when the first one ran out.
	// The Undo still on screen answered "Too late", and the description, the
	// categories and the name went with the record the removal had deleted.
	var job = { id: 'a', name: 'a.jpg', state: lib.STATES.NEW,
			meta: { filename: 'A.jpg' } },
		state = { jobs: [ job ] },
		h = undoHarness( state );
	h.removeJobs( [ job ], 'a.jpg' );
	state.offers[ 0 ].press();
	assert.deepStrictEqual( h.listed(), [ 'a' ], 'the first Undo puts it back' );
	h.removeJobs( [ job ], 'a.jpg' );
	state.timers[ 0 ]();                     // the first offer runs out
	state.offers[ 1 ].press();
	assert.deepStrictEqual( [ h.listed(), state.notices.filter( tooLate ) ], [ [ 'a' ], [] ],
		'THE BUG: the second Undo was too late inside its own time' );
	// An offer left alone still lets go of what it held.
	h.removeJobs( [ job ], 'a.jpg' );
	state.timers[ 2 ]();
	assert.deepStrictEqual( h.pending(), [], 'the end of an offer frees its memory' );

	// Nor does an old offer still on screen undo a newer removal. Dropping
	// the file back in puts it back without that offer's button.
	var b = { id: 'b', name: 'b.jpg', state: lib.STATES.NEW, meta: { filename: 'B.jpg' } },
		again = { jobs: [ b ] },
		g = undoHarness( again );
	g.removeJobs( [ b ], 'b.jpg' );
	g.restoreRemoved( 'b' );
	g.removeJobs( [ b ], 'b.jpg' );
	again.offers[ 0 ].press();
	assert.deepStrictEqual( [ g.listed(), again.notices.filter( tooLate ).length ], [ [], 1 ],
		'the old offer has nothing of its own left to put back' );
	again.offers[ 1 ].press();
	assert.deepStrictEqual( g.listed(), [ 'b' ], 'which the newer offer still has' );
} );

t( 'a file put back with Undo does not claim the copy its removal deleted', function () {
	// Found 2026-10-23. Removing a file deletes its record and the copy of its
	// bytes kept in the browser, and Undo wrote the record back before it
	// cleared the flag that says there is a copy. The database keeps the job
	// as it is at the call, so a reload before the copy was made again, or
	// with no room for it, said "The browser dropped its copy of this file".
	var job = { id: 'k', name: 'k.jpg', state: lib.STATES.STASHED, filekey: 'K',
			offset: 0, stored: true, meta: { filename: 'K.jpg' } },
		state = { jobs: [ job ], blobs: { k: { name: 'k.jpg', size: 10 } } },
		h = undoHarness( state );
	h.removeJobs( [ job ], 'k.jpg' );
	state.offers[ 0 ].press();
	assert.deepStrictEqual( state.saved.map( function ( record ) {
		return record.stored;
	} ), [ false ], 'THE BUG: the record written back still claimed the deleted copy' );
	assert.deepStrictEqual( state.copies, [ 'k' ],
		'and the copy is asked for again, by a job that no longer claims one' );
} );

t( 'binning one of two files that want the same name lets the other go, and Undo asks again',
	function () {
		// Found 2026-10-23. Two rows both wanting "Quebec 01.jpg" were held
		// back as a clash, and the duplicate was binned. The one left went on
		// saying another file in the batch wanted its name, the queue refused
		// it and Publish stepped over it without a word, until a rename or a
		// reload happened to look at the names again.
		function described( id ) {
			return { id: id, name: id + '.jpg', state: lib.STATES.NEW,
				meta: { filename: id + '.jpg', description: 'a photograph', licence: 'cc' } };
		}
		// Asked of the real eligible(), with the bytes of every file in hand.
		function eligibleAmong( job, list ) {
			var bound = {};
			list.forEach( function ( each ) {
				bound[ each.id ] = true;
			} );
			return runPump( { jobs: list, paused: true, running: 0, STATES: lib.STATES,
				blobs: bound } ).eligible( job );
		}
		var a = described( 'a' ),
			dupe = described( 'dupe' ),
			other = described( 'other' );
		a.meta.filename = dupe.meta.filename = 'Quebec 01.jpg';
		var state = { jobs: [ a, dupe, other ] },
			h = undoHarness( state );
		h.clashPass();
		assert.deepStrictEqual( [ a.nameClash, dupe.nameClash, other.nameClash ],
			[ true, true, false ], 'both are held while both are listed' );
		h.removeJobs( [ dupe ], 'dupe.jpg' );
		assert.strictEqual( a.nameClash, false, 'THE BUG: the one left still clashed' );
		assert.deepStrictEqual( state.counted, [],
			'and the summary the removal draws no longer counts it as held' );
		assert.strictEqual( eligibleAmong( a, [ a, other ] ), true, 'so the queue takes it' );
		// Undo puts the pair back, and with it the reason neither may go.
		state.offers[ 0 ].press();
		assert.deepStrictEqual( [ a.nameClash, dupe.nameClash, state.counted ],
			[ true, true, [ 'a', 'dupe' ] ], 'the pair is back, and held before it is drawn' );
		assert.strictEqual( eligibleAmong( a, [ a, dupe, other ] ), false,
			'or the first would go and Commons stop the second' );

		// A file renamed to the name of one that is gone, and Undo. The pass
		// the rename ran could not see the binned file.
		var b = described( 'b' ),
			c = described( 'c' ),
			undo = { jobs: [ b, c ] },
			g = undoHarness( undo );
		g.removeJobs( [ b ], 'b.jpg' );
		c.meta.filename = b.meta.filename;
		g.clashPass();
		undo.offers[ 0 ].press();
		assert.deepStrictEqual( [ b.nameClash, c.nameClash, undo.counted ],
			[ true, true, [ 'b', 'c' ] ], 'THE BUG: the two shared a name with neither held' );

		// And a file that comes back after the other half of its pair was
		// renamed away does not bring the old clash with it.
		var x = described( 'x' ),
			y = described( 'y' ),
			apart = { jobs: [ x, y ] },
			k = undoHarness( apart );
		x.meta.filename = y.meta.filename = 'Same.jpg';
		k.clashPass();
		k.removeJobs( [ x ], 'x.jpg' );
		y.meta.filename = 'Elsewhere.jpg';
		k.clashPass();
		apart.offers[ 0 ].press();
		assert.deepStrictEqual( [ x.nameClash, y.nameClash, apart.counted ], [ false, false, [] ],
			'THE BUG: it came back held for a clash nobody had any more' );
		assert.strictEqual( eligibleAmong( x, [ x, y ] ), true );
	} );

t( 'a template written on the settings page is actually used', function () {
	// parseSettings has always validated these, with a whole block checking
	// the shape of each one, and nothing ever read them. A template written
	// there did precisely nothing.
	lib.setSettings( { templates: { 'Photo book': { label: 'Photo book',
		map: { description: 'Description', date: 'Date', source: 'Source',
			author: 'Author' },
		labels: { author: 'Compiler', date: 'Year' }, tail: [] } } } );
	var spec = lib.templateSpec( 'Photo book' );
	assert.strictEqual( spec.label, 'Photo book' );
	assert.strictEqual( spec.labels.author, 'Compiler',
		'and it decides what the fields are called' );
	// The built-in four are still there, and a user may override one.
	assert.ok( /own photographs/.test( lib.templateSpec( 'Information' ).label ) );
	lib.setSettings( { templates: { Information: { label: 'Mine',
		map: { description: 'description' }, labels: {}, tail: [] } } } );
	assert.strictEqual( lib.templateSpec( 'Information' ).label, 'Mine',
		'the user\'s own wins, which is the only reading that makes it useful' );
	lib.setSettings( null );
	assert.ok( /own photographs/.test( lib.templateSpec( 'Information' ).label ),
		'and with no settings at all nothing throws' );
} );

t( 'a template that names only some of the fields writes only those', function () {
	// Found 2026-10-16. A settings page saying that the template Museum photo
	// takes a description and nothing else was accepted, since a description
	// is all the check asks for, and every file using it went out with three
	// parameters called undefined, holding the date, the source and the
	// author. None of them showed, and the source said own work, which
	// nobody had typed.
	var open = '{' + '{';
	lib.setSettings( lib.parseSettings( JSON.stringify( { templates: {
		'Museum photo': { map: { description: 'description' } },
		Mine: { map: { description: 'Beschreibung', author: 'Fotograf', date: true,
			source: 2 }, labels: { author: 'Fotograf' }, tail: [ 'Genehmigung', 5, '' ] }
	} } ) ) );
	try {
		var page = lib.buildWikitext( { meta: { template: 'Museum photo',
			descriptions: [ { lang: 'en', text: 'A painting' } ], date: '2026-01-01',
			source: '', author: 'Me', license: 'self|cc-by-sa-4.0', categories: [] } } );
		var block = lib.topLevelTemplates( page ).filter( function ( t ) {
			return t.name === 'Museum photo';
		} )[ 0 ];
		assert.deepStrictEqual( lib.templateParams( block.parts ).map( function ( p ) {
			return p.name;
		} ), [ 'description' ], 'THE BUG: |undefined= three times' );
		assert.strictEqual( page.indexOf( 'undefined' ), -1 );
		assert.strictEqual( page.indexOf( open + 'own}}' ), -1,
			'and no own work tag invented for a parameter the template has not got' );

		// What it does name is used, under its own name, and a label left out
		// falls back on its own rather than leaving the field without one.
		var spec = lib.templateSpec( 'Mine' );
		assert.deepStrictEqual( { map: spec.map, labels: spec.labels, tail: spec.tail }, {
			map: { description: 'Beschreibung', source: '2', author: 'Fotograf' },
			labels: { author: 'Fotograf', date: 'Date' },
			tail: [ 'Genehmigung', '5' ]
		}, 'a number is a name, as 1 is in a template call, and true or nothing is not' );
		assert.deepStrictEqual( lib.templateSpec( 'Museum photo' ).labels,
			{ author: 'Author', date: 'Date' } );

		// Read back, a parameter the page carries is not taken for a field the
		// template has no name for. A map built in code can leave one empty,
		// and its name read as the text "undefined" put that parameter into
		// the author.
		lib.setSettings( { templates: { Bare: { label: 'Bare', custom: false,
			map: { description: 'description', author: undefined },
			labels: { author: 'Author', date: 'Date' }, tail: [] } } } );
		var read = lib.fieldsFromWikitext( open + 'Bare|description=' + open +
			'en|1=x}}|undefined=Kept}}', {} );
		assert.deepStrictEqual( { author: read.meta.author, params: read.meta.params },
			{ author: undefined, params: { undefined: 'Kept' } },
			'THE BUG: a parameter called undefined was read into the author' );
		assert.strictEqual( lib.buildWikitext( { meta: { template: 'Bare',
			descriptions: [ { lang: 'en', text: 'x' } ], author: 'Me', categories: [] } } )
			.indexOf( '|undefined=Me' ), -1, 'nor written under that name' );
	} finally {
		lib.setSettings( null );
	}
	// The four this tool lists still write what they always wrote.
	assert.ok( lib.buildWikitext( { meta: { template: 'Information',
		descriptions: [ { lang: 'en', text: 'x' } ], categories: [] } } )
		.indexOf( '|date=\n|source=' + open + 'own}}\n|author=\n|permission=' ) !== -1 );
} );

t( 'the Publish button explains itself when it cannot publish', function () {
	// `blocked` was exactly !jobs.length, so the first branch of the ternary
	// was always taken and the other three could never appear. The ordinary
	// state of a fresh batch showed a blue Publish with no explanation, and
	// pressing it ran the batch check, which is the handler's fallback. The
	// button announced one thing and did another.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var block = source.slice( source.indexOf( 'var blocked = !jobs.length;' ),
		source.indexOf( 'if ( dialog.reconnectButton )' ) );
	assert.ok( /setTitle\( !paused \|\| readyToStart \? '' :/.test( block ),
		'the sentence is chosen by what is actually true, not by `blocked`' );
	assert.ok( /A file needs a description before it can be sent/.test( block ) &&
		/Select the files again first/.test( block ) &&
		/Nothing is ready yet/.test( block ),
	'all three reachable branches are still there' );
} );


t( 'the progress bar does not outlive the transfer it was about', function () {
	// Nothing ever hid it. Sending files ahead of time fills it for every file
	// in the batch, so a queue open for a while was a list of rows each
	// carrying a full bar about a transfer that ended minutes ago, under a
	// chip that already says where the file is.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var hide = source.slice( source.indexOf( 'Row.prototype.hideProgressWhenIdle' ),
		source.indexOf( 'Row.prototype.hideProgressWhenIdle' ) + 500 );
	assert.ok( /STATES\.UPLOADING[\s\S]{0,80}STATES\.PUBLISHING/.test( hide ) &&
		/progress\.\$element\.hide\(\)/.test( hide ),
	'shown only while something is actually moving' );
	var refresh = source.slice( source.indexOf( 'Row.prototype.refreshStatus' ),
		source.indexOf( 'Row.prototype.refreshTitle' ) );
	assert.ok( /hideProgressWhenIdle\(\)/.test( refresh ),
		'and asked on every redraw, which is where every state change lands' );
} );

t( 'the files that will not go are marked without being asked for', function () {
	// His question, 2026-09-20: does the Check button not lose most of its
	// point, since the checking happens all the time anyway? It does. Ten of
	// the eleven things the batch check reports are already on the row the
	// moment they become true, and Publish runs the check itself when nothing
	// can go. What the check was still needed for was MARKING the rows, so the
	// filter had nothing to filter on until somebody pressed a button with
	// nothing on screen to suggest it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var mark = source.slice( source.indexOf( 'function markHeldBack' ),
		source.indexOf( 'function markOffenders' ) );
	assert.ok( mark.length > 200, 'the slice must still hold it' );
	// One definition of "this will not go", shared with the ticked-files
	// action, rather than a second rule that can drift from it.
	assert.ok( /publishPlan\( jobs, eligibleSoon, STATES \)\.held/.test( mark ),
		'the same rule the ticked-files action uses' );
	assert.ok( /eligibleSoon/.test( mark ) && !/, eligible,/.test( mark ),
		'a file being typed into is not called a problem while it settles' );
	// Shown only when it would actually hide something: on a fresh batch every
	// file is held, because nothing has been described yet, so it used to
	// appear in the first second and filter to the whole list. Or while it is
	// on, since 2026-10-23, because a filter hidden while on cannot be
	// switched off. The groups after this one run it.
	assert.ok( /onlyProblems\.toggle\( dialog\.onlyProblems\.getValue\(\) \|\|\s*\( held\.length > 0 && held\.length < jobs\.length \) \)/
		.test( mark ) && /'file that will not go'/.test( mark ),
	'the filter appears by itself, saying how many, and only when it filters' );
	// Run from updateSummary, which already runs on everything worth noticing.
	var sum = source.slice( source.indexOf( 'function updateSummary' ),
		source.indexOf( 'function onWorkspacePage' ) );
	assert.ok( /markHeldBack\(\);/.test( sum ) );
	// The report Publish runs when nothing can go may take the flags over,
	// and its filter with them, which it offers even when every file is held.
	// It never marked the files with no categories, which is what this said
	// until 2026-10-23. It gives the flags back when the filter is switched
	// off, when files are added, and at the first redraw that would mark
	// other files, which the group after this one runs. The duplicate check
	// was the other one, and it went with the Find menu on 2026-09-25.
	assert.strictEqual( ( source.match( /flagsFromCheck = true;/g ) || [] ).length, 1,
		'the report Publish runs, and nothing else' );
	assert.ok( /if \( !on \)[\s\S]{0,200}flagsFromCheck = false/.test( source ),
		'switching the filter off gives them back' );
	assert.ok( /flagsFromCheck = false;\s*\/\/ a check's answer is about the old list/
		.test( source ), 'and so does adding files' );
} );

/*
 * The problem filter and the ticks under it, run rather than read.
 *
 * Which rows the filter shows, which ticks it takes away, when it switches
 * itself off and what a shift-click ticks are decided by markHeldBack(),
 * markOffenders(), applyProblemFilter() and the toggle's change handler, by
 * the report Publish gives when nothing can go, by the group and naming
 * buttons in the bar, by the box above the list and by the box on each row.
 * All of them are cut out of the source. The widgets are stand-ins that do
 * what OOUI does where it matters here. A box and the toggle emit 'change'
 * only when their value changes, a box reads its input again before saying
 * whether it is ticked, and toggle() is whether a widget is seen, not
 * whether it is pressed.
 *
 * eligibleSoon reads `ok` off the job, so a test says which files are held,
 * and the bar's cause is read off `cause`. updateSummary() runs
 * markHeldBack(), which is the part of it these depend on. Where the focus
 * is, and when a row's timer fires, are the test's to decide.
 */
function filterHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	function emitter( target ) {
		var handlers = {};
		target.on = function ( type, fn ) {
			( handlers[ type ] = handlers[ type ] || [] ).push( fn );
			return target;
		};
		target.emit = function ( type ) {
			var args = [].slice.call( arguments, 1 );
			( handlers[ type ] || [] ).slice().forEach( function ( fn ) {
				fn.apply( target, args );
			} );
			return target;
		};
		return target;
	}
	function checkbox() {
		var box = emitter( { selected: false, input: false, clicks: [] } );
		box.$input = { on: function ( type, fn ) {
			box.clicks.push( fn );
		} };
		box.$element = {};
		box.setSelected = function ( on ) {
			box.input = !!on;
			if ( box.selected !== !!on ) {
				box.selected = !!on;
				box.emit( 'change', box.selected );
			}
			return box;
		};
		box.isSelected = function () {
			if ( box.selected !== box.input ) {
				box.setSelected( box.input );
			}
			return box.selected;
		};
		// A hand on the box. The input flips, the click handlers run, and
		// OOUI reads the input again from a timeout.
		box.press = function ( shift ) {
			box.input = !box.input;
			box.clicks.forEach( function ( fn ) {
				fn( { shiftKey: !!shift } );
			} );
			box.setSelected( box.input );
		};
		return box;
	}
	function toggleButton() {
		var button = emitter( { value: false, visible: false, label: '' } );
		button.getValue = function () {
			return button.value;
		};
		button.setValue = function ( value ) {
			if ( button.value !== !!value ) {
				button.value = !!value;
				button.emit( 'change', button.value );
			}
			return button;
		};
		button.toggle = function ( show ) {
			button.visible = show === undefined ? !button.visible : !!show;
			return button;
		};
		button.setLabel = function ( label ) {
			button.label = label;
			return button;
		};
		return button;
	}
	// A row's panel. The node knows which panel it belongs to, which is all
	// contains() is asked here, and `left` is what it does on focusout.
	function panel() {
		var el = { shown: true, left: null };
		el[ 0 ] = { contains: function ( node ) {
			return !!node && node.inside === el;
		} };
		el.toggle = function ( on ) {
			el.shown = !!on;
			return el;
		};
		el.is = function ( what ) {
			return what === ':visible' && el.shown;
		};
		el.toggleClass = function () {
			return el;
		};
		el.on = function ( type, fn ) {
			el.left = fn;
			return el;
		};
		el.off = function () {
			el.left = null;
			return el;
		};
		return el;
	}
	state.saved = [];
	state.notices = [];
	state.timers = [];
	state.expanded = [];
	state.document = { activeElement: null };
	var env = {
		lib: lib, state: state, panel: panel, checkbox: checkbox,
		toggleButton: toggleButton, emitter: emitter,
		OO: { ui: { CheckboxInputWidget: function () {
			return checkbox();
		} } },
		window: { getSelection: function () {
			return { removeAllRanges: function () {} };
		} },
		mw: { notify: function ( text ) {
			state.notices.push( String( text ) );
		} },
		setTimeout: function ( fn ) {
			state.timers.push( fn );
		}
	};
	var h = new Function( 'env', [
		'var lib = env.lib, state = env.state, OO = env.OO, window = env.window,',
		'    document = state.document, setTimeout = env.setTimeout, mw = env.mw,',
		'    jobs = state.jobs, rows = {}, blobs = {}, STATES = lib.STATES,',
		// What a hand unticking a box takes back from an attempt under way. A
		// test hands over the map processHarness() reads, to run the two.
		'    askedNow = state.askedNow || {},',
		'    plural = lib.plural, publishPlan = lib.publishPlan,',
		'    describeReport = lib.describeReport, causeShown = "",',
		'    lastTicked = null, dialog = null;',
		'function eligibleSoon( job ) { return !!job.ok; }',
		'function causeOf( job ) { return job.cause ? { key: job.cause } : null; }',
		'function saveJob( job ) { state.saved.push( job.id ); }',
		// Counted, since how often it is drawn is a cost of its own.
		'function updateSummary() { state.summaries = ( state.summaries || 0 ) + 1;',
		'    markHeldBack(); }',
		'function focusJob( job ) { state.focusedJob = job.id; }',
		'function checkTemplates() {}',
		'function validateBatch() { return state.report; }',
		cut( '\tvar tickedByTool = false;', '\t/**\n\t * One file in the batch.' ),
		cut( '\tfunction shownByFilter( job ) {',
			'\t/**\n\t * Whether a file has anything worth copying onto other files.' ),
		'function Row( job ) {',
		'    var row = this;',
		'    this.job = job;',
		cut( '\t\tthis.check = new OO.ui.CheckboxInputWidget( { selected: false } );',
			'\t\tthis.title = new OO.ui.LabelWidget( { label: job.name } );' ),
		'    this.panel = { $element: env.panel() };',
		'    this.setExpanded = function () { state.expanded.push( job.id ); };',
		'}',
		cut( '\tfunction markHeldBack() {',
			'\t/** Scroll a row into view and let it catch the eye for a moment. */' ),
		'var dlg = dialog = { onlyProblems: env.toggleButton(),',
		'    headSelectAll: env.checkbox(),',
		'    renameButton: { emit: function () { state.naming = true; } } };',
		cut( '\t\tdlg.applyProblemFilter = function ( keepFocused ) {',
			'\t\tdlg.clearButton = new OO.ui.ButtonWidget( {' ),
		cut( '\t\tdlg.headSelectAll.on( \'change\', function () {',
			'\t\t// The bin stands beside the select-all box' ),
		// The bar's "Show these N", and its "Name them from one pattern".
		'function group( key ) {',
		'    var button = env.emitter( {} ), g = { key: key };',
		cut( '\t\t\t\tbutton.on( \'click\', function () {',
			'\t\t\t\tdialog.notice.$element.append( button.$element );' ),
		'    button.emit( "click" );',
		'}',
		'function remedy( key ) {',
		'    var doIt = env.emitter( {} ), g = { key: key },',
		'        fix = { ticks: true, button: "renameButton" };',
		cut( '\t\t\t\t\tdoIt.on( \'click\', function () {',
			'\t\t\t\t\tdialog.notice.$element.append( doIt.$element );' ),
		'    doIt.emit( "click" );',
		'}',
		'jobs.forEach( function ( job ) { rows[ job.id ] = new Row( job ); } );',
		'return { dlg: dlg, rows: rows, redraw: markHeldBack, report: reportWhyNothingGoes,',
		'    group: group, remedy: remedy, ticksAtOnce: ticksAtOnce,',
		'    fromCheck: function () { return flagsFromCheck; } };'
	].join( '\n' ) )( env );
	function ids( test ) {
		return state.jobs.filter( test ).map( function ( job ) {
			return job.id;
		} );
	}
	h.job = function ( id ) {
		return state.jobs.filter( function ( job ) {
			return job.id === id;
		} )[ 0 ];
	};
	h.shown = function () {
		return ids( function ( job ) {
			return h.rows[ job.id ].panel.$element.shown;
		} );
	};
	h.flagged = function () {
		return ids( function ( job ) {
			return !!job.flagged;
		} );
	};
	h.ticked = function () {
		return ids( function ( job ) {
			return h.rows[ job.id ].check.isSelected();
		} );
	};
	h.asked = function () {
		return ids( function ( job ) {
			return !!job.publishNow;
		} );
	};
	// A file put right, which is a keystroke, a pump and then a redraw.
	h.describe = function ( id ) {
		h.job( id ).ok = true;
		h.job( id ).cause = null;
		h.redraw();
	};
	// The focus goes into a row, or out of all of them with null. The row it
	// leaves hears it as a browser tells it, and the timers then run.
	h.focus = function ( id ) {
		var was = state.document.activeElement,
			$left = was && was.inside;
		state.document.activeElement = { inside: id ? h.rows[ id ].panel.$element : null };
		if ( $left && $left.left ) {
			$left.left();
		}
		state.timers.splice( 0 ).forEach( function ( fn ) {
			fn();
		} );
	};
	return h;
}

/** Files j0 to jN, every one ready but those `held` names, with their cause. */
function filterJobs( n, held ) {
	var list = [];
	for ( var i = 0; i < n; i++ ) {
		list.push( { id: 'j' + i, state: 'new', meta: {}, ok: !held[ i ],
			cause: held[ i ] || null } );
	}
	return list;
}

/** A report from validateBatch() with only the lists given filled in. */
function reportOf( lists ) {
	var report = { noDescription: [], nameTaken: [], noCategories: [],
		notLoaded: [], clashing: [], unacceptable: [], noLicense: [],
		missingTemplate: [], missingLanguage: [], missingLicence: [],
		noSource: [], deletedName: [], notReady: [] };
	Object.keys( lists ).forEach( function ( key ) {
		report[ key ] = lists[ key ];
	} );
	return report;
}

t( 'describing the last file the filter shows brings the list back, and the filter is never hidden while on',
	function () {
		// Found 2026-10-23. Ten files, eight described, so the filter offered
		// the two that would not go and the user pressed it. Describing the
		// second unmarked the last one, so the filter, still on, hid every
		// row, and markHeldBack then hid the filter while it was pressed.
		// The list stayed empty with no control to bring it back, though
		// Publish still offered ten files.
		var state = { jobs: filterJobs( 10, { 8: 'nodesc', 9: 'nodesc' } ) },
			h = filterHarness( state );
		h.redraw();
		assert.deepStrictEqual( [ h.dlg.onlyProblems.visible, h.dlg.onlyProblems.label ],
			[ true, 'Show only the 2 files that will not go' ] );
		h.dlg.onlyProblems.setValue( true );
		assert.deepStrictEqual( h.shown(), [ 'j8', 'j9' ] );
		h.describe( 'j8' );
		assert.deepStrictEqual( h.shown(), [ 'j9' ], 'a file put right leaves the filter' );
		h.describe( 'j9' );
		assert.deepStrictEqual( [ h.shown().length, h.dlg.onlyProblems.getValue(),
			h.dlg.onlyProblems.visible ], [ 10, false, false ],
		'THE BUG: no row was shown, and the filter was hidden while still on' );

		// The bar's groups switch it on even when every file is held, which is
		// when the filter is not offered, and it then stayed hidden while on.
		var all = { jobs: filterJobs( 6, { 0: 'nodesc', 1: 'nodesc', 2: 'nodesc',
				3: 'nodesc', 4: 'nolicence', 5: 'nolicence' } ) },
			g = filterHarness( all );
		g.redraw();
		assert.strictEqual( g.dlg.onlyProblems.visible, false,
			'a fresh batch, every file held, is not accused of anything while it is off' );
		g.group( 'nodesc' );
		g.redraw();
		assert.deepStrictEqual( [ g.shown(), g.dlg.onlyProblems.getValue(),
			g.dlg.onlyProblems.visible ], [ [ 'j0', 'j1', 'j2', 'j3' ], true, true ],
		'THE BUG: on and hidden, with no way back to the whole list' );
		[ 'j0', 'j1', 'j2', 'j3', 'j4', 'j5' ].forEach( g.describe );
		assert.deepStrictEqual( [ g.shown().length, g.dlg.onlyProblems.getValue(),
			g.dlg.onlyProblems.visible ], [ 6, false, false ],
		'and once nothing is held the whole list is back' );
	} );

t( 'the flags a check took go back to the continuous rule once the batch changes',
	function () {
		// Found 2026-10-23. Publish found nothing to send in ten files with no
		// description, said why and marked all ten. Seven were then described,
		// and all ten stayed marked under a filter still offering ten, with
		// Publish saying it would send seven, because only adding files or
		// switching the filter off gave the flags back.
		var none = {};
		for ( var i = 0; i < 10; i++ ) {
			none[ i ] = 'nodesc';
		}
		var state = { jobs: filterJobs( 10, none ) },
			h = filterHarness( state );
		state.report = reportOf( { noDescription: state.jobs.slice() } );
		h.report();
		h.redraw();
		assert.deepStrictEqual( [ h.flagged().length, h.dlg.onlyProblems.visible,
			h.dlg.onlyProblems.label ], [ 10, true, 'Show only the 10 files needing attention' ],
		'its answer stands while nothing has changed' );
		[ 'j0', 'j1', 'j2', 'j3', 'j4', 'j5', 'j6' ].forEach( h.describe );
		assert.deepStrictEqual( [ h.flagged(), h.dlg.onlyProblems.label, h.fromCheck() ],
			[ [ 'j7', 'j8', 'j9' ], 'Show only the 3 files that will not go', false ],
			'THE BUG: all ten stayed marked, and the filter offered ten' );

		// Publish pressed while a copied description was still settling. The
		// report found nothing, hid the filter and took the flags all the same,
		// so nothing was marked again for the rest of the session, and a group
		// pressed in the bar later showed an empty list.
		var quiet = { jobs: filterJobs( 10, {} ) },
			q = filterHarness( quiet );
		quiet.report = reportOf( {} );
		q.report();
		q.redraw();
		[ 'j1', 'j2', 'j3', 'j4' ].forEach( function ( id ) {
			q.job( id ).ok = false;
			q.job( id ).cause = 'nodesc';
		} );
		q.redraw();
		assert.deepStrictEqual( [ q.flagged(), q.dlg.onlyProblems.visible ],
			[ [ 'j1', 'j2', 'j3', 'j4' ], true ],
			'THE BUG: none of them was marked and no filter was offered' );
		q.group( 'nodesc' );
		assert.deepStrictEqual( q.shown(), [ 'j1', 'j2', 'j3', 'j4' ],
			'THE BUG: the group showed an empty list' );
	} );

t( 'the toolbar says the four things it can do, and nothing twice', function () {
	// Reported 2026-09-25, all of it the same complaint: a control that says
	// what another control beside it already says. "With 3 selected" opened a
	// menu whose first entry was the word on the button next to it and whose
	// second was a button in its own right; Find offered a check the server
	// makes by itself when the bytes arrive.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	[ 'selectionMenu', 'findMenu', 'dupButton', 'sessionButton', 'folderButton',
		'checkDuplicates', 'sha1Hex', 'groupBySession' ].forEach( function ( gone ) {
		assert.strictEqual( source.indexOf( gone ), -1,
			gone + ' was removed, and so was everything only it reached' );
	} );
	var bar = source.slice( source.indexOf( "classes: [ 'cbu-toolbar' ]" ),
		source.indexOf( "classes: [ 'cbu-toolbar' ]" ) + 700 );
	[ 'dlg.startButton', 'dlg.renameButton', 'dlg.presetButton',
		'dlg.onlyProblems', 'dlg.setupButton' ].forEach( function ( kept ) {
		assert.ok( bar.indexOf( kept ) !== -1, 'the toolbar holds ' + kept );
	} );

	// Publish reads the ticks, which is what the menu entry did.
	var click = source.slice( source.indexOf( "dlg.startButton.on( 'click'" ),
		source.indexOf( "dlg.startButton.on( 'click'" ) + 1800 );
	assert.ok( /paused && selectedJobs\(\)\.length[\s\S]{0,120}publishSelectedButton\.emit/
		.test( click ), 'with files ticked, Publish publishes those' );
	assert.ok( /'Publish ' \+ plural\( tickedGo, 'ticked file' \)/.test( source ) &&
		/'Publish the ticked files'/.test( source ),
	'and says so before it is pressed, with the number that will actually go' );
	// Only while the queue is waiting: running, that button is Pause.
	assert.ok( /!paused \? 'Pause'/.test( source ) );
} );

t( 'a report costs one field, and carries everything else folded',
	function () {
		// His idea and then his correction, both 2026-09-25: "solamente
		// necesitaria ser preenchido What happened?", with the log, the build,
		// the browser and the console errors sent automatically and collapsed
		// under "ver detalles tecnicos". Two checkboxes were two questions
		// asked of somebody who came to say that something broke, and the
		// answer that helps is always yes.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var panel = source.slice( source.indexOf( 'function openReport()' ),
			source.indexOf( "dlg.$listHead = $( '<div>' )" ) );
		assert.ok( panel.length > 800, 'the slice must still hold the panel' );
		assert.ok( /items: \[ bodyField \]/.test( panel ),
			'one field, and it is the one only a person can fill' );
		[ 'fTitle', 'fFacts', 'fLog' ].forEach( function ( gone ) {
			assert.strictEqual( panel.indexOf( gone ), -1,
				gone + ' was a question the reporter should not be asked' );
		} );
		assert.ok( /sectiontitle: reportHeading\( fBody\.getValue\(\) \)/.test( panel ),
			'the heading is written from the report' );
		assert.ok( /reportFacts\(\)/.test( panel ) && /consoleErrors\.length/.test( panel ) &&
			/logLines\.slice\( -REPORT_LOG_LINES \)/.test( panel ),
		'the build, the errors and the log all travel' );
		assert.ok( /section: 'new'/.test( panel ) && /title: REPORT_PAGE/.test( panel ),
			'a new section, not an append to the end of the page' );
		// The paragraph above the field and the preview of the whole wikitext
		// below it both went, as noise around one question. What could not go
		// with them is the line somebody who is not the author of this tool
		// needs before pressing Send: where it goes, and that the log carries
		// their file names.
		assert.strictEqual( panel.indexOf( '$preview' ), -1, 'no preview block' );
		assert.ok( /helpInline: true/.test( panel ),
			'what is left is one line, where OOUI puts guidance' );
		assert.ok( /those lines carry your ' \+\s*'file names/.test( panel ) &&
			/Goes to ' \+ REPORT_PAGE/.test( panel ),
		'and it says where it goes and what travels with it' );
		// A refused edit keeps the panel open: it holds the only copy.
		assert.ok( /Nothing was ' \+\s*'posted, and what you wrote is still here/
			.test( panel ) );
		assert.ok( /cbu-about'[\s\S]{0,600}Report a problem or an idea/.test( source ),
			'the way in is a link at the foot, not another button on the toolbar' );

		// The browser's own errors are the thing a report cannot reconstruct
		// afterwards, so they are collected from the moment the tool starts.
		var watch = source.slice( source.indexOf( 'function watchErrors' ),
			source.indexOf( 'function reportFacts' ) );
		assert.ok( /addEventListener\( 'error'/.test( watch ) &&
			/addEventListener\( 'unhandledrejection'/.test( watch ),
		'an uncaught exception and a promise nobody handled' );
		assert.ok( /watchErrors\(\);\s*\n\s*init\(\);/.test( source ),
			'installed before the interface, so a broken boot is reportable' );

		// The builder itself, through the real helpers.
		var made = lib.buildReportWikitext( 'It stops after a rename.',
			[ 'script=2026-09-25T18:14Z files=30', 'a~~~b.jpg start', '' ] );
		assert.ok( /^It stops after a rename\./.test( made ) );
		assert.ok( /\{\{Hidden begin\|title=Technical details\}\}/.test( made ) &&
			/\{\{Hidden end\}\}/.test( made ),
		'folded, so forty lines of log do not bury the sentence' );
		assert.ok( made.indexOf( '\n\n\n' ) === -1, 'an empty block is left out' );
		assert.ok( /\n\n~~~~$/.test( made ),
			'signed with the writer\'s own signature, at the end' );
		// A file name holding three tildes would otherwise be expanded into
		// somebody else's signature INSIDE the block, which pre does not stop.
		assert.ok( made.indexOf( 'a&#126;&#126;&#126;b.jpg' ) !== -1,
			'the attached text is inert' );
		assert.strictEqual( lib.escapeForPre( '<b>&x~' ), '&lt;b>&amp;x&#126;' );
		assert.strictEqual( lib.buildReportWikitext( 'Nothing attached.', [] ),
			'Nothing attached.\n\n~~~~' );

		// The heading: one sentence, markup taken out, never empty.
		assert.strictEqual( lib.reportHeading(
			'The queue stops after a rename. It only starts again if I reload.' ),
		'The queue stops after a rename' );
		assert.strictEqual( lib.reportHeading( 'a [[link]] and {{a template}} here' ),
			'a link and a template here' );
		assert.strictEqual( lib.reportHeading( '   ' ),
			'Report from the batch upload tool' );
		assert.ok( lib.reportHeading( new Array( 40 ).join( 'word ' ) ).length <= 81,
			'a paragraph is cut, at a space' );

		// The two refusals that stop a page being swallowed.
		assert.ok( /swallows the/.test( lib.reportBodyProblem( 'a {{ that never closes' ) ) );
		assert.ok( lib.reportBodyProblem( 'the [[ and ]] balance here fine' ) === null );
		assert.ok( /never closes with/.test( lib.reportBodyProblem( '{|\nrow\nmore text here' ) ) );
	} );

t( 'a signature typed on the first line stays out of the heading', function () {
	// Found 2026-10-16. Commons regulars end a line with four tildes out of
	// habit, and with section=new the heading is part of the saved text, so
	// the pre-save transform would sign it there too. The thread heading and
	// its entry in the contents would carry a name and a timestamp. Checked
	// against Commons with action=parse and onlypst. The runs are built here
	// rather than typed, as the script never types them either.
	var three = new Array( 4 ).join( '~' ),
		four = new Array( 5 ).join( '~' ),
		five = new Array( 6 ).join( '~' );
	assert.strictEqual( lib.reportHeading( 'Publish button does nothing on Firefox ' + four ),
		'Publish button does nothing on Firefox' );
	// The dashes typed in front of it go with it, and so does the full stop
	// the signature had kept from being the last character.
	assert.strictEqual( lib.reportHeading( 'Stash fails for big TIFFs --' + four +
		'\nMore detail here.' ), 'Stash fails for big TIFFs' );
	assert.strictEqual( lib.reportHeading( 'Publish fails \u2014' + four ), 'Publish fails' );
	assert.strictEqual( lib.reportHeading( 'Stash fails. ' + four ), 'Stash fails' );
	// Three put the name in, five the timestamp alone.
	assert.strictEqual( lib.reportHeading( 'The map stays empty ' + three ),
		'The map stays empty' );
	assert.strictEqual( lib.reportHeading( 'Bug ' + five + ' in the middle of it' ),
		'Bug in the middle of it' );
	// A line that is only a signature leaves nothing, and the heading falls
	// back rather than being empty or a pair of dashes.
	assert.strictEqual( lib.reportHeading( '--' + four + '\nThe real report is here.' ),
		'Report from the batch upload tool' );
	// Fewer than three are not a signature, and stay.
	assert.strictEqual( lib.reportHeading( 'About ~50 files fail, ~~ marks each' ),
		'About ~50 files fail, ~~ marks each' );
	// Spaces and dashes are one class in the pattern. Written as spaces,
	// dashes and spaces again, it took fourteen seconds in Node over a first
	// line of three thousand spaces, and the tab would sit frozen as long.
	var started = Date.now();
	lib.reportHeading( 'a' + new Array( 3001 ).join( ' ' ) + 'b' );
	assert.ok( Date.now() - started < 1000, 'a long run of spaces costs nothing' );
} );

t( 'a report that leaves a comment or a tag open is refused, one that closes it is not',
	function () {
		// Found 2026-10-16. A report saying the licence section came out as an
		// opening comment marker and nothing after it passed this check, and
		// MediaWiki runs an unclosed comment to the end of the page, so the
		// details, the signature and every later thread on the talk page
		// would be hidden. Every case here was checked against Commons with
		// action=parse. The markers are built from pieces, as the script
		// builds them.
		var open = '<' + '!--',
			close = '--' + '>',
			endNowiki = '<' + '/nowiki>',
			hidden = /hides everything after it on the page/,
			swallowed = /swallows the technical details/,
			said = lib.reportBodyProblem( 'The licence section came out as ' + open +
				' and nothing after it on the file page.' );
		assert.ok( hidden.test( said ) && said.indexOf( open ) !== -1 &&
			said.indexOf( close ) !== -1,
		'an unclosed comment is refused, and the message says what closes it' );
		assert.ok( hidden.test( lib.reportBodyProblem(
			'It printed ' + close + ' first and then ' + open + ' at the end.' ) ),
		'a closer before the opener closes nothing' );
		assert.ok( hidden.test( lib.reportBodyProblem(
			'The odd marker ' + open + '> was left in the page.' ) ),
		'nor does a bracket straight after the opener, which MediaWiki does not take ' +
			'for a closer' );
		assert.strictEqual( lib.reportBodyProblem( 'A note ' + open + ' about it ' + close +
			' and then more text.' ), null, 'a comment that closes is fine' );
		// A marker that is only text is not refused.
		assert.strictEqual( lib.reportBodyProblem( 'I typed <nowiki>' + open + endNowiki +
			' into the box.' ), null, 'inside nowiki' );
		assert.strictEqual( lib.reportBodyProblem( 'It showed <pre>' + open +
			'</pre> on the file page.' ), null, 'inside a pre that closes' );
		assert.strictEqual( lib.reportBodyProblem( 'A note ' + open + ' with a <pre> in it ' +
			close + ' and more.' ), null, 'and a tag inside a comment that closes is no tag' );
		// Nothing this tool adds closes a nowiki, so one left open is only
		// text. It is not refused, and what comes after it is still read.
		assert.strictEqual( lib.reportBodyProblem( 'The <nowiki> tag was dropped from it.' ),
			null, 'a nowiki left open is not refused' );
		assert.ok( hidden.test( lib.reportBodyProblem( 'The <nowiki> tag went, and then ' +
			open + ' ran on.' ) ), 'and it does not hide a comment after it' );

		// An includeonly left open hides the rest of a page that is read
		// rather than transcluded, as a comment does.
		var only = lib.reportBodyProblem( 'The file page had an <includeonly> and went blank.' );
		assert.ok( hidden.test( only ) && only.indexOf( '<' + '/includeonly>' ) !== -1,
			'an includeonly left open is refused, and the message says what closes it' );
		assert.ok( hidden.test( lib.reportBodyProblem( 'It had <includeonly class="x"> in it.' ) ),
			'with attributes too' );
		// Found in review on 2026-10-17. A name that is the last thing in the
		// report is closed by the bracket of the pre tag the tool adds after it.
		assert.ok( hidden.test( lib.reportBodyProblem(
			'The file page ended with a stray <includeonly' ) ), 'an includeonly at the end' );
		assert.ok( swallowed.test( lib.reportBodyProblem( 'It ended with <pre' ) ),
			'and a pre at the end' );
		assert.strictEqual( lib.reportBodyProblem( 'The class was <prefix> here.' ), null,
			'a word that only starts like the tag is not the tag' );
		assert.ok( hidden.test( lib.reportBodyProblem( 'It had <includeonly and then nothing.' ) ),
			'and with no bracket, which the tag this tool adds after it would supply' );
		assert.strictEqual( lib.reportBodyProblem(
			'It had <includeonly>x</includeonly> and was fine.' ), null );
		assert.strictEqual( lib.reportBodyProblem( 'It had <includeonly/> and was fine.' ), null );

		// A pre left open is closed by the one round the details, so the
		// template that should fold them shows as text.
		var pre = lib.reportBodyProblem( 'It came out inside a <pre> block and stayed.' );
		assert.ok( swallowed.test( pre ) && pre.indexOf( '<' + '/pre>' ) !== -1,
			'a pre left open is refused, and the message says what closes it' );
		assert.ok( swallowed.test( lib.reportBodyProblem(
			'It came out inside a <PRE class="x"> block.' ) ), 'in any case, with attributes' );
		assert.ok( swallowed.test( lib.reportBodyProblem( 'It said <pre and stopped there.' ) ),
			'and with no bracket' );
		assert.strictEqual( lib.reportBodyProblem(
			'It showed <PRE class="x">y</Pre > on the page.' ), null,
		'a pre that closes is fine, in any case' );
		assert.strictEqual( lib.reportBodyProblem( 'It showed an empty <pre/> on the page.' ),
			null );

		// The length check still comes first.
		assert.ok( /Say a little more/.test( lib.reportBodyProblem( open ) ) );
	} );

t( 'an empty workspace says what it is for', function () {
	// Asked for on 2026-09-25: a header saying what this does that
	// UploadWizard does not. It is on screen while the list is empty and goes
	// away by itself once there are files, which is what cbu-has-files
	// already tracks.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /\.cbu-has-files \.cbu-intro\{display:none\}/.test( source ),
		'it leaves as soon as there is work on the screen' );
	// And it is not built at all after the first time. It used to appear on
	// every empty list, which is every time a batch finishes and every time
	// the page is opened to start one, so by the second batch it stood between
	// the user and the file picker.
	assert.ok( /if \( !introSeen\(\) \) \{/.test( source ),
		'built only when it has not been seen' );
	assert.ok( /rememberIntroSeen\(\);/.test( source ),
		'and marked as seen when it is put on the screen, so a reload is not ' +
		'a second first time' );
	var seen = source.slice( source.indexOf( 'function introSeen()' ),
		source.indexOf( '/* ---------------------------------------------------------- reporting */' ) );
	assert.ok( /window\.localStorage/.test( seen ) && /catch/.test( seen ),
		'remembered in this browser, and a browser with no storage still works' );
	assert.ok( /return false;/.test( seen ),
		'no storage means showing it again, which beats throwing' );
	// It says where to read it again, and that page really does carry it: the
	// four points are a section of the documentation, written from the same
	// list, in tools/deploy_script_docs.py.
	assert.ok( /Shown once\. It is on /.test( source ) &&
		/the documentation page/.test( source ) );
	var points = source.slice( source.indexOf( 'INTRO_POINTS = [' ),
		source.indexOf( 'STATE_LABEL = {' ) );
	assert.ok( ( points.match( /\n\t\t\t\[ '/g ) || [] ).length === 4,
		'four differences, not a page of them' );
	// Each one is a fact that can be checked against UploadWizard, and the
	// comment above says where.
	assert.ok( /maxUploads, 50 without/.test( source ) &&
		/wgUploadStashMaxAge/.test( source ) &&
		/showNext/.test( source ),
	'and the comment cites what each of them is read from' );
	assert.ok( /Describe first, publish when you choose\./.test( points ) &&
		/survives the tab closing/.test( points ) &&
		/No limit of fifty files\./.test( points ) );
} );

t( 'one bin, and what it removes follows the ticks', function () {
	// It was a bin for the ticked files in the actions column AND a
	// "Remove all 18" beside the count. Reported 2026-09-25 as the same offer
	// made twice: "el link de Remove all 18 tambien es redundante con el otro
	// boton a la derecha de borrado de la lista". So there is one, and it
	// reads the ticks the way Publish beside it does.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.strictEqual( source.indexOf( 'headRemoveList' ), -1,
		'the second control is gone, not merely hidden' );
	var head = source.slice( source.indexOf( "dlg.headRemoveAll.on( 'click'" ),
		source.indexOf( "dlg.$listHead = $( '<div>' )" ) );
	assert.ok( head.length > 400, 'the slice must still hold the handler' );
	assert.ok( /var ticked = selectedJobs\(\);\s*\n\s*if \( !ticked\.length \)/.test( head ),
		'ticked files if there are any' );
	// Two presses for the whole list. A hundred and fifty rows is not
	// something to lose to one stray click, and a toast you have to catch is
	// not being asked.
	assert.ok( /if \( !dlg\.headRemoveAll\.confirming \)[\s\S]{0,200}return;/.test( head ),
		'and the whole list asks first' );
	assert.ok( /setTimeout\( unaskRemoveList/.test( head ),
		'the question expires rather than waiting for ever' );
	assert.ok( ( head.match( /job\.state !== STATES\.DONE/g ) || [] ).length === 2,
		'the published rows are receipts, in both branches' );
	// The tooltip says which of the two it is about to do, and the count is
	// in it, because an icon carries no words of its own.
	var sum = source.slice( source.indexOf( 'dialog.headRemoveAll.setDisabled' ),
		source.indexOf( 'dialog.headRemoveAll.setFlags' ) );
	assert.ok( /Press again to take all ' \+ inList/.test( sum ) &&
		/'Remove ' \+ plural\( removable, 'ticked file' \)/.test( sum ) &&
		/Take all ' \+ inList/.test( sum ),
	'three states, three sentences' );
} );

t( 'a row is named by what the file will be called on Commons', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'Row.prototype.refreshTitle' ),
		source.indexOf( 'Row.prototype.setExpanded' ) );
	assert.ok( /job\.pageTitle \) \|\| job\.meta\.filename \|\| job\.name/.test( fn ),
		'the published title first, then the destination name, then the disk name' );
	assert.ok( /cbu-local-name/.test( fn ),
		'the name on disk stays visible: it is what matches the row to the file' );
	assert.ok( source.indexOf( 'this.refreshTitle();' ) !== -1 &&
		source.indexOf( 'this.refreshTitle();' ) <
			source.indexOf( 'Row.prototype.refreshTitle' ),
		'refreshStatus has to call it, or a rename never shows' );
} );

t( 'a published row can be taken off the list', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /this\.remove\.toggle\( true \)/.test( source ),
		'hiding the button left rows nobody could get rid of' );
	assert.ok( /The file stays on Commons/.test( source ),
		'removing a row must say what it does NOT do' );
	assert.ok( /dialog\.tidyButton\.toggle\( count\.done > 0 \)/.test( source ),
		'and clearing them all is offered where it can be seen' );
} );

t( 'a published file leaves the list a few seconds after it lands', function () {
	// It used to wait until the WHOLE queue had nothing left to do, so a batch
	// of a hundred and fifty kept every finished row on screen for the entire
	// run and only emptied at the very end. Reported 2026-09-20: "once it is
	// published it should disappear from the list on its own". The setting
	// said it would.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var tidy = source.slice( source.indexOf( 'function tidySoon' ),
		source.indexOf( 'function applySettings' ) );
	assert.ok( tidy.length > 200, 'the slice must still hold it' );
	assert.ok( /settings\.tidyPublished === false[\s\S]{0,60}return/.test( tidy ),
		'the setting still decides whether it happens at all' );
	assert.ok( /if \( tidyTimer \|\|/.test( tidy ),
		'one sweep per burst, not one per file' );
	assert.ok( /TIDY_MS/.test( tidy ) && /TIDY_MS = 4000/.test( source ),
		'after a few seconds, so a row that succeeded is seen to succeed' );
	assert.ok( !/running === 0/.test( tidy ) && !/jobs\.some\( eligible \)/.test( tidy ),
		'and NOT only once the whole batch has drained' );

	// Armed the moment a file is published, and asked again by the queue for
	// rows that were already published when it came back.
	var setState = source.slice( source.indexOf( 'function setState' ),
		source.indexOf( 'function segmentsInHead' ) );
	assert.ok( /state === STATES\.DONE[\s\S]{0,120}tidySoon\(\)/.test( setState ),
		'a file that lands can go' );
	var pump = source.slice( source.indexOf( 'function pump()' ),
		source.indexOf( 'function updateTitle' ) );
	assert.ok( /tidySoon\(\);/.test( pump ) &&
		!/tidyPublished/.test( pump ),
	'one mechanism, not two' );
	// And once the settings have arrived. Opening the queue a SECOND time and
	// finding last time's finished work still in it is the case the report was
	// about, and at boot the settings come over the network, so the sweep the
	// first pump arms gives up before it knows whether it is wanted.
	var apply = source.slice( source.indexOf( 'function applySettings' ),
		source.indexOf( 'function presetColour' ) );
	assert.ok( /tidySoon\(\);/.test( apply ),
		'the files published last time can go once the answer is known' );
} );

t( 'published files are never quietly written back', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var clear = source.slice( source.indexOf( "dlg.clearButton.on( 'click'" ),
		source.indexOf( "dlg.clearButton.on( 'click'" ) + 900 );
	assert.ok( /j\.cancelled = true;[\s\S]{0,40}deleteJob\( j\.id \)/.test( clear ),
		'clearing has to mark the job, or a later save resurrects it' );
} );

t( 'a published row whose P18 button is still to be pressed stays until it is done with',
	function () {
		// Found 2026-10-17. The button that sets P18 comes alive only once the
		// file is published, and with the default settings the sweep took the
		// row away four seconds later at most, sooner for a file that landed
		// while an earlier landing's sweep was armed. Nothing else in the tool
		// can set P18 for a file.
		var settings = lib.parseSettings( '{}' ),
			env = nearbyHarness( settings ),
			rows = env.state.rows;
		function opened( id, qid ) {
			return env.open( env.row( id, '46.8122 -71.2050', lib.STATES.DONE ),
				[ { qid: qid, label: 'Item ' + qid, metres: 40 } ] );
		}
		var using = opened( 'using', 'Q1' ),
			folded = opened( 'folded', 'Q2' );
		env.row( 'plain', '46.8122 -71.2050', lib.STATES.DONE );
		folded.expanded = false;             // shut over an open strip, out of reach
		env.tidySoon();
		env.wait();
		assert.ok( rows.using && env.jobs().indexOf( using.job ) !== -1 &&
			!using.job.cancelled,
		'THE BUG: the row with a P18 button to press stays, and keeps its job' );
		assert.deepStrictEqual( env.state.deleted, [ 'folded', 'plain' ],
			'the rows nobody is using still go a few seconds after they land' );
		var logged = env.state.log.length;
		env.tidySoon();
		env.wait();
		assert.strictEqual( env.state.log.length, logged,
			'a sweep with nothing to take says nothing in the log' );

		// Pressed, it stays while the write is out, and goes once it is spent.
		using.nearbyButtons[ 0 ].press();
		env.tidySoon();
		env.wait();
		assert.ok( rows.using, 'a write still on its way is a row in use' );
		env.state.writes[ 0 ].answer.resolve();
		env.wait();
		assert.ok( !rows.using && env.jobs().indexOf( using.job ) === -1,
			'and once it has landed the row goes by itself' );

		// Closing the strip lets it go as well.
		var closing = opened( 'closing', 'Q3' );
		env.tidySoon();
		env.wait();
		assert.ok( rows.closing, 'kept while its strip is open' );
		closing.nearbyToggle.press();
		env.wait();
		assert.ok( !rows.closing, 'and gone once it is closed' );

		// Switching the lookup off in Settings hides the toggle and leaves the
		// strip, so nothing could close it, and the row must not wait on it.
		opened( 'orphan', 'Q5' );
		settings.showNearby = false;
		env.tidySoon();
		env.wait();
		assert.ok( !rows.orphan, 'a strip the settings switched off does not hold its row' );
		settings.showNearby = true;

		// The button pressed by hand still takes every published file.
		var kept = opened( 'kept', 'Q4' );
		env.clearButton.emit( 'click' );
		assert.ok( !rows.kept && env.jobs().indexOf( kept.job ) === -1,
			'removing the published files by hand means all of them' );
	} );

t( 'the filter never hides a ticked file from the user who ticks it', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// The showing lives in applyProblemFilter now, which the change handler
	// calls and so does markOffenders, because the flags change on every
	// redraw since the marking became continuous. Pressing Check a second
	// time used to re-flag a different set and move nothing, which hid
	// exactly the rows it had just flagged.
	var filter = source.slice( source.indexOf( 'dlg.applyProblemFilter = function' ),
		source.indexOf( "dlg.onlyProblems.on( 'change'" ) );
	assert.ok( filter.length > 200, 'the slice must still hold it' );
	assert.ok( /!shown[\s\S]{0,120}check\.setSelected\( false \)/.test( filter ),
		'hiding a row must untick it: an invisible tick cannot be taken back' );
	assert.ok( /dlg\.applyProblemFilter\(\);/.test( source ),
		'the change handler goes through it too' );
	var mark = source.slice( source.indexOf( 'function markOffenders' ),
		source.indexOf( 'function focusJob' ) );
	assert.ok( /moved && dialog && dialog\.applyProblemFilter/.test( mark ),
		'and changing which rows are flagged changes which rows are shown' );
	assert.ok( /var was = !!job\.flagged/.test( mark ),
		'only when something actually moved, since this runs on every redraw' );
	var all = source.slice( source.indexOf( "dlg.headSelectAll.on( 'change'" ),
		source.indexOf( "dlg.headSelectAll.on( 'change'" ) + 700 );
	assert.ok( /is\( ':visible' \)/.test( all ),
		'select-all means the rows on screen, not the ones behind the filter' );
} );

t( 'the row being typed into stays on screen until the focus leaves it', function () {
	// Found 2026-10-23. With the filter on, one keystroke into the
	// description of a file held only for lacking one was enough for it to
	// stop being held, and the marking hid its row under the caret. A field
	// that is hidden loses the focus, so the rest of the sentence went
	// nowhere and the file kept a description one letter long.
	var state = { jobs: filterJobs( 10, { 3: 'nodesc', 8: 'nodesc', 9: 'nodesc' } ) },
		h = filterHarness( state );
	h.redraw();
	h.dlg.onlyProblems.setValue( true );
	h.rows.j8.check.press();
	h.focus( 'j8' );
	h.describe( 'j8' );                      // the first keystroke
	assert.deepStrictEqual( [ h.shown(), h.rows.j8.filteredOut, h.rows.j8.check.isSelected() ],
		[ [ 'j3', 'j8', 'j9' ], false, true ],
		'THE BUG: the row went from under the caret, and its tick with it' );
	h.redraw();                              // the keystrokes after it move nothing
	h.focus( 'j8' );                         // from one of its fields to the next
	assert.deepStrictEqual( h.shown(), [ 'j3', 'j8', 'j9' ],
		'it stays while it is being worked in' );
	// A file that comes to need attention still shows at once, which is
	// what making the filter follow the flags was for.
	h.job( 'j5' ).ok = false;
	h.redraw();
	assert.deepStrictEqual( h.shown(), [ 'j3', 'j5', 'j8', 'j9' ],
		'a row that starts to need attention is shown at once' );
	// Leaving it is when it goes, by the rule it was kept from.
	h.focus( 'j9' );
	assert.deepStrictEqual( [ h.shown(), h.rows.j8.filteredOut, h.rows.j8.check.isSelected() ],
		[ [ 'j3', 'j5', 'j9' ], true, false ], 'and it goes when the focus leaves it' );
	// Pressing the filter, or a group in the bar, is the whole rule wherever
	// the focus happens to be.
	h.describe( 'j9' );
	assert.deepStrictEqual( h.shown(), [ 'j3', 'j5', 'j9' ], 'kept while it has the focus' );
	h.dlg.applyProblemFilter();
	assert.deepStrictEqual( h.shown(), [ 'j3', 'j5' ],
		'a press of the filter applies all of it' );
} );

t( 'a file removed while publishing is really stopped', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /setState\( job, STATES\.PUBLISHING \);[\s\S]{0,900}aborters\[ job\.id \] = request\.abort/
		.test( source ),
		'publishing is a separate request with an abort handle of its own, though ' +
		'once it is sent the bin leaves the file alone, see beyondRecall()' );
} );

/**
 * The bin above the list, run rather than read.
 *
 * Its click handler is cut out of the workspace with the two functions
 * beside it that it calls, and with the real beyondRecall(), whose map of
 * the requests that are out is state.sent. removeJobs() is a stand-in that
 * takes the files off the list and keeps the label it was given, and the
 * ticks are the test's to set in state.ticked.
 */
function headBinHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.removed = [];
	state.notices = [];
	state.ticked = state.ticked || [];
	return new Function( 'state', 'lib', [
		'var STATES = lib.STATES, plural = lib.plural, jobs = state.jobs,',
		'    publishSent = state.sent, handler = null,',
		'    dlg = { headRemoveAll: { on: function ( name, fn ) { handler = fn; } } },',
		'    mw = { notify: function ( text ) { state.notices.push( String( text ) ); } };',
		'var setTimeout = function () { return 1; }, clearTimeout = function () {};',
		'function selectedJobs() { return state.ticked; }',
		'function updateSummary() {}',
		'function removeJobs( doomed, label ) {',
		'    state.removed.push( label );',
		'    jobs = jobs.filter( function ( job ) { return doomed.indexOf( job ) === -1; } );',
		'    state.jobs = jobs; }',
		cut( '\tfunction beyondRecall( job ) {', '\t/**\n\t * What went wrong, in words.' ),
		cut( '\t\tdlg.headRemoveAll.confirming = false;',
			'\t\t/*\n\t\t * Report a problem, from inside the thing that has it.' ),
		'return { press: function () { handler(); } };'
	].join( '\n' ) )( state, lib );
}

t( 'a file Commons is already publishing stays on the list', function () {
	// Found 2026-10-23. The bin was offered on a row whose publish request had
	// already gone, and pressing it said "Removed", deleted the record and
	// aborted a request the wiki finishes anyway. The file landed on Commons
	// with no row, no link and nothing to say it had. A sent publish cannot be
	// called back, so from the moment it leaves the row stays, and says why.
	var verifying = [], sending = [], asking = [];
	function held( list ) {
		return function () {
			var answer = fakeDeferred();
			list.push( answer );
			return answer.promise();
		};
	}
	var h = processHarness( { verifyStash: held( verifying ), publish: held( sending ),
			alreadyPublished: held( asking ) } ),
		job = { id: 'p', state: lib.STATES.STASHED, filekey: 'K', offset: 0,
			stashedSize: 10, meta: { filename: 'P.jpg' } };
	h.processJob( job );
	assert.deepStrictEqual( [ job.state, h.beyondRecall( job ) ], [ 'publishing', false ],
		'while the stash is checked nothing has been sent, and the bin still stops it' );
	verifying[ 0 ].resolve();
	assert.deepStrictEqual( [ sending.length, h.beyondRecall( job ) ], [ 1, true ],
		'THE BUG: the request had left and the bin still took the row' );
	// The answer is lost, so Commons is asked whether the file landed.
	sending[ 0 ].reject( 'http' );
	assert.deepStrictEqual( [ asking.length, job.state, h.beyondRecall( job ) ],
		[ 1, 'publishing', true ], 'nobody knows yet whether it landed, so it stays' );
	asking[ 0 ].resolve( false );
	assert.deepStrictEqual( [ job.state, h.beyondRecall( job ) ], [ 'stashed', false ],
		'once the row has its answer the bin is back' );
	h.processJob( job );
	assert.deepStrictEqual( [ job.state, h.beyondRecall( job ) ], [ 'publishing', false ],
		'the next attempt has sent nothing while its stash is checked' );
	verifying[ 1 ].resolve();
	sending[ 1 ].resolve( { upload: { result: 'Success', filename: 'P.jpg' } } );
	assert.deepStrictEqual( [ job.state, h.beyondRecall( job ) ], [ 'done', false ],
		'and a published row can be taken off the list, as before' );

	// The bin above the list takes the rest, says which stayed and why, and
	// does not count the one that is being published among the published.
	var out = { id: 'o', state: 'publishing' },
		checking = { id: 'c', state: 'publishing' },
		waiting = { id: 'w', state: 'stashed' },
		done = { id: 'd', state: 'done' },
		state = { jobs: [ out, checking, waiting, done ], sent: { o: true, d: true } },
		bin = headBinHarness( state );
	state.ticked = [ out, waiting, done ];
	bin.press();
	assert.deepStrictEqual( state.removed, [ '1 file from the list' ],
		'the ticked files that can still be stopped, and only those' );
	assert.deepStrictEqual( state.notices, [ '1 file being published stayed. A publish ' +
		'that has been sent cannot be called back, so its row stays until Commons ' +
		'has answered.', '1 published file stayed. They go on their own a few seconds ' +
		'after they land, or with the button in the bar above that counts them.' ],
	'the one that stayed is said, with why, and is not called published' );
	// Nothing ticked is the whole list, asked for twice.
	state.ticked = [];
	state.notices = [];
	bin.press();
	bin.press();
	assert.deepStrictEqual( [ state.removed[ 1 ], state.notices ], [ 'the whole list, 1 file',
		[ '1 file being published stayed. A publish that has been sent cannot be ' +
			'called back, so its row stays until Commons has answered.' ] ],
	'the whole list takes what can still be stopped, and says which stayed' );

	// Two things only the page can show. The row's own bin is out of reach
	// for the same files, and the counts on the bin above leave them out.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var status = source.slice( source.indexOf( 'Row.prototype.refreshStatus = function' ),
		source.indexOf( 'Row.prototype.refreshTitle = function' ) );
	assert.ok( /\t\tthis\.remove\.setDisabled\( beyondRecall\( job \) \);\n/.test( status ),
		'the bin on the row is out of reach for the same files' );
	var counts = source.slice( source.indexOf( 'var removable = selectedJobs()' ),
		source.indexOf( 'dialog.headRemoveAll.setDisabled' ) );
	assert.strictEqual( ( counts.match(
		/\t\t\t\t\treturn j\.state !== STATES\.DONE && !beyondRecall\( j \);\n/g ) ||
		[] ).length, 2, 'and "take all N" counts only what it takes' );
} );

t( 'a row put back with Undo is not published by the attempt it was taken from',
	function () {
		// Found 2026-10-23. Binning a row while its stash was being checked
		// stopped nothing but a flag, and Undo pressed before Commons answered
		// put that flag back. The attempt the row had been taken from then
		// published it, the queue started a second attempt for the same file,
		// and the first one took the second one's abort handle with it.
		var verifying = [], published = [],
			h = processHarness( {
				verifyStash: function () {
					var answer = fakeDeferred();
					verifying.push( answer );
					return answer.promise();
				},
				publish: function ( job ) {
					published.push( job.id );
					return fakeDeferred().resolve( { upload: { result: 'Success',
						filename: job.meta.filename } } ).promise();
				}
			} ),
			job = { id: 'p', state: lib.STATES.STASHED, filekey: 'K', offset: 0,
				stashedSize: 10, meta: { filename: 'P.jpg' } };
		h.processJob( job );
		// The bin, the way removeJobs presses it.
		job.cancelled = true;
		if ( h.aborters.p ) {
			h.aborters.p();
		}
		// Undo, the way restoreRemoved does it, and the queue picking it up.
		if ( h.aborters.p ) {
			h.aborters.p();
		}
		delete h.aborters.p;
		job.cancelled = false;
		job.state = lib.STATES.STASHED;
		h.processJob( job );
		var second = h.aborters.p;
		verifying[ 0 ].resolve();
		assert.deepStrictEqual( published, [],
			'THE BUG: the attempt the row was taken from published it' );
		assert.ok( second && h.aborters.p === second,
			'and the new attempt keeps the handle the bin needs' );
		verifying[ 1 ].resolve();
		assert.deepStrictEqual( [ published, job.state, h.aborters.p, h.running() ],
			[ [ 'p' ], 'done', undefined, 0 ],
		'the new attempt publishes it once, and both give their transport back' );

		// Nor does the old attempt act on a failure it hears of after the Undo.
		// Told its stash had gone, it dropped the filekey and asked whether the
		// file had landed, under the new attempt that was still checking it.
		var checks = [], asked = 0,
			g = processHarness( {
				verifyStash: function () {
					var answer = fakeDeferred();
					checks.push( answer );
					return answer.promise();
				},
				alreadyPublished: function () {
					asked++;
					return fakeDeferred().promise();
				}
			} ),
			other = { id: 'q', state: lib.STATES.STASHED, filekey: 'K', offset: 0,
				stashedSize: 10, meta: { filename: 'Q.jpg' } };
		g.processJob( other );
		other.cancelled = true;
		if ( g.aborters.q ) {
			g.aborters.q();
		}
		if ( g.aborters.q ) {
			g.aborters.q();
		}
		delete g.aborters.q;
		other.cancelled = false;
		other.state = lib.STATES.STASHED;
		g.processJob( other );
		checks[ 0 ].reject( 'uploadstash-file-not-found' );
		assert.deepStrictEqual( [ other.filekey, other.state, asked ], [ 'K', 'publishing', 0 ],
			'the row belongs to the new attempt, and is left to it' );

		// A file whose bytes are still going up is stopped by its transfer, as
		// before.
		var aborted = 0,
			up = processHarness( { stash: function () {
				return fakeDeferred().promise( { abort: function () {
					aborted++;
				} } );
			} } ),
			sending = { id: 's', state: lib.STATES.NEW, meta: { filename: 'S.jpg' } };
		up.processJob( sending );
		sending.cancelled = true;
		up.aborters.s();
		assert.strictEqual( aborted, 1, 'binning it still reaches the transfer' );
	} );

t( 'a row edited while processJob sends its bytes is not published half typed', function () {
	// Found 2026-10-23. Publish was pressed, and a file whose bytes were not in
	// the stash yet was sent by processJob itself, which takes minutes for a
	// large one. Its row stays open meanwhile, as for a file sent ahead of
	// time, and the moment the bytes landed the row was published as it
	// stood. A description cut mid-word, a licence switched to another
	// template with its box still empty, a name half retyped. pump() asks
	// whether a file can go before it starts, and nothing asked it again.
	var landing = [], sent = [],
		runs = {
			// The real eligible(), cut from the source with the queue.
			eligible: runPump( { jobs: [], paused: true, running: 0, STATES: lib.STATES,
				blobs: {} } ).eligible,
			stash: function () {
				var answer = fakeDeferred();
				landing.push( answer );
				return answer.promise( { abort: function () {} } );
			},
			publish: function ( job ) {
				sent.push( job.meta.filename + ' | ' + job.meta.description + ' | ' +
					job.meta.licence );
				return fakeDeferred().resolve( { upload: { result: 'Success',
					filename: job.meta.filename } } ).promise();
			}
		},
		h = processHarness( runs );
	function described( id, extra ) {
		var job = { id: id, state: lib.STATES.NEW, attempts: 0,
			editedAt: Date.now() - 60000, meta: { filename: id + '.jpg',
				description: 'Catedral de Mérida', licence: 'cc' } };
		Object.keys( extra || {} ).forEach( function ( key ) {
			job[ key ] = extra[ key ];
		} );
		return job;
	}

	// Asked for by name, and its description retyped while the bytes go up.
	var typed = described( 'typed', { publishNow: true } );
	h.processJob( typed );
	typed.meta.description = 'Catedral de Mé';
	typed.editedAt = Date.now();
	landing[ 0 ].resolve( { filekey: 'K', warnings: null } );
	assert.deepStrictEqual( sent, [], 'THE BUG: published with the description cut mid-word' );
	assert.deepStrictEqual( [ typed.state, typed.filekey, typed.attempts, typed.publishNow,
		h.beyondRecall( typed ), h.running() ], [ 'stashed', 'K', 0, true, false, 0 ],
	'it waits on the server with its bytes, still asked for, and nothing failed' );
	// The typing stops, and the queue picks it up again.
	typed.meta.description = 'Catedral de Mérida, la fachada';
	typed.editedAt = Date.now() - 5000;
	runs.states = [];
	h.processJob( typed );
	assert.deepStrictEqual( [ sent, landing.length, runs.states ],
		[ [ 'typed.jpg | Catedral de Mérida, la fachada | cc' ], 1,
			[ 'publishing', 'publishing', 'done' ] ],
	'then it goes as it now reads, from the stash it has, its row sealed from the start' );

	// Not asked for, the queue running, and the licence switched to another
	// template whose box is still empty, the typing over.
	var licence = described( 'licence' );
	h.processJob( licence );
	licence.meta.licence = '';
	licence.editedAt = Date.now() - 5000;
	landing[ 1 ].resolve( { filekey: 'L', warnings: null } );
	assert.deepStrictEqual( [ sent.length, licence.state, licence.filekey, !!licence.publishNow ],
		[ 1, 'stashed', 'L', false ],
	'THE BUG: published with no licence, which is deleted, and nothing asks for it now' );

	// A name being retyped, the extension left where it was.
	var named = described( 'named' );
	h.processJob( named );
	named.meta.filename = 'Catedral de Mé.jpg';
	named.editedAt = Date.now();
	landing[ 2 ].resolve( { filekey: 'N', warnings: null } );
	assert.deepStrictEqual( [ sent.length, named.state ], [ 1, 'stashed' ],
		'THE BUG: published under a name only a filemover can put right' );

	// What must not change. A row nobody touched goes the moment its bytes land.
	var still = described( 'still' );
	h.processJob( still );
	landing[ 3 ].resolve( { filekey: 'S', warnings: null } );
	assert.deepStrictEqual( [ sent[ 1 ], still.state ],
		[ 'still.jpg | Catedral de Mérida | cc', 'done' ],
	'a row nobody touched still goes the moment its bytes land' );
} );

t( 'a publish Commons refuses the same way every time stops after the usual tries',
	function () {
		// Found 2026-10-23. A publish refused with an error of the wiki's own,
		// raised every time for that one file, went round the backoff for
		// ever, since only the transfer counted its tries. With the batch
		// published in order every file below it waited behind it, and the
		// queue never reached the end of the batch to go back to waiting.
		function refusedEveryTime( code ) {
			var checked = 0,
				h = processHarness( {
					publish: function () {
						return fakeDeferred().reject( code, { error: { code: code,
							info: '[x] Caught exception of type ' + code } } ).promise();
					},
					alreadyPublished: function () {
						checked++;
						return fakeDeferred().resolve( false ).promise();
					},
					// A code that drops the stash has the file sent again first.
					stash: function () {
						return fakeDeferred().resolve( { filekey: 'K', warnings: null } )
							.promise( { abort: function () {} } );
					}
				} ),
				job = { id: 'x', state: lib.STATES.STASHED, filekey: 'K', offset: 0,
					stashedSize: 10, attempts: 0, publishNow: true,
					meta: { filename: 'X.tif' } },
				went = [];
			for ( var i = 0; i < 8 && job.state !== lib.STATES.ERROR; i++ ) {
				job.retryAt = 0;              // the wait is over, as pump() finds it
				h.processJob( job );
				went.push( job.state + '/' + job.attempts );
			}
			return { job: job, went: went, checked: checked };
		}
		var locked = refusedEveryTime( 'internal_api_error_DBQueryError' );
		assert.deepStrictEqual( locked.went, [ 'stashed/1', 'stashed/2', 'stashed/3',
			'stashed/4', 'error/5' ], 'THE BUG: sent again every three minutes for ever' );
		assert.deepStrictEqual( [ locked.checked, locked.job.filekey, locked.job.errorCode,
			locked.job.publishNow, lib.serverStopped( locked.job ) ],
		[ 5, 'K', 'internal_api_error_DBQueryError', false, true ],
		'asked each time whether it landed, its stash kept, no request left on it, ' +
			'and Publish sends it again on purpose' );
		// A publish over 100 MiB that never answers comes back as stashfailed,
		// which drops the stash, so each round sent the whole file first.
		assert.deepStrictEqual( refusedEveryTime( 'stashfailed' ).went,
			[ 'new/1', 'new/2', 'new/3', 'new/4', 'error/5' ],
		'THE BUG: the whole file was sent again every round, for ever' );

		// What is still waited out in order. A dropped connection or a rate
		// limit says nothing about the file, and stopping each file in turn
		// would publish the rest of the batch past them.
		[ 'http', 'ratelimited' ].forEach( function ( code ) {
			var out = refusedEveryTime( code );
			assert.deepStrictEqual( [ out.went.length, out.job.state, out.job.publishNow ],
				[ 8, 'stashed', true ], code + ' is waited out, still asked for' );
		} );
		// And a publish that did land is published, however many tries it took.
		var late = { id: 'y', state: lib.STATES.STASHED, filekey: 'K', offset: 0,
			stashedSize: 10, attempts: 9, meta: { filename: 'Y.tif' } };
		processHarness( {
			publish: function () {
				return fakeDeferred().reject( 'internal_api_error_DBQueryError', {} ).promise();
			},
			alreadyPublished: function () {
				return fakeDeferred().resolve( true ).promise();
			}
		} ).processJob( late );
		assert.strictEqual( late.state, lib.STATES.DONE,
			'a publish that did land is published, however many tries it took' );
	} );

t( 'nothing in the workspace is used before it is created', function () {
	// This has now cost the preset manager twice: a panel handed to a layout
	// above the line that creates it captures undefined, and the div the code
	// later fills is never in the page. var assignments do not hoist.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var whole = source.slice( source.indexOf( 'function buildWorkspace()' ),
		source.indexOf( 'function mountWorkspace()' ) );
	// Only STRAIGHT-LINE code is ordered. A mention inside a nested function
	// runs whenever that function is called, which is always after the build,
	// so those bodies are blanked out first, keeping the offsets, so the
	// positions still line up with the original text.
	var ws = ( function ( text ) {
		var out = text.split( '' ), i = text.indexOf( 'function', 30 );
		while ( i !== -1 ) {
			var open = text.indexOf( '{', i );
			if ( open === -1 ) {
				break;
			}
			var depth = 0, j = open;
			for ( ; j < text.length; j++ ) {
				if ( text[ j ] === '{' ) {
					depth++;
				} else if ( text[ j ] === '}' ) {
					depth--;
					if ( !depth ) {
						break;
					}
				}
			}
			for ( var k = i; k <= j && k < out.length; k++ ) {
				if ( out[ k ] !== '\n' ) {
					out[ k ] = ' ';
				}
			}
			i = text.indexOf( 'function', j );
		}
		return out.join( '' );
	}( whole ) );
	var names = {};
	( ws.match( /dlg\.\$\w+/g ) || [] ).forEach( function ( name ) {
		names[ name ] = true;
	} );
	Object.keys( names ).forEach( function ( name ) {
		// Anchored on a word boundary: dlg.$log is a prefix of dlg.$logText,
		// and a plain indexOf made the shorter name look mis-ordered.
		var bare = name.replace( /[$.]/g, '\\$&' ) + '(?![\\w])',
			uses = new RegExp( bare, 'g' ),
			sets = new RegExp( bare + '\\s*=[^=]', 'g' );
		var first = uses.exec( ws ),
			assigned = sets.exec( ws );
		assert.ok( assigned, name + ' is used but never created' );
		assert.strictEqual( first.index, assigned.index,
			name + ' is read before the line that creates it' );
		assert.strictEqual( sets.exec( ws ), null,
			name + ' is created twice; the second one discards the first' );
	} );
} );

t( 'no widget is appended into two different places', function () {
	// A widget's $element can only be in one place in the DOM, so appending it
	// twice silently removes it from the first. That is how the preset manager
	// vanished from the settings panel: the hidden toolbar container claimed
	// the same button.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var ws = source.slice( source.indexOf( 'function buildWorkspace()' ),
		source.indexOf( 'function mountWorkspace()' ) );
	// Both ways a widget gets placed: appending its $element, and handing it to
	// a FieldLayout. Counting only the first missed the very bug this exists
	// for, because the settings panel used the second.
	var appended = {};
	function count( name ) {
		appended[ name ] = ( appended[ name ] || 0 ) + 1;
	}
	// Only a BARE dlg.foo.$element is a placement. Followed by "." or "[" it is
	// the receiver of a call, dlg.content.$element.append(...) places other
	// widgets, it does not place itself, and counting those made this fail on
	// code that was correct, which is how a guard gets weakened until it is
	// useless.
	( ws.match( /dlg\.(\w+)\.\$element(?![.[\w])/g ) || [] ).forEach( function ( m ) {
		count( m.replace( /^dlg\./, '' ).replace( /\.\$element$/, '' ) );
	} );
	( ws.match( /new OO\.ui\.FieldLayout\(\s*dlg\.(\w+)/g ) || [] ).forEach( function ( m ) {
		count( m.replace( /.*dlg\./, '' ) );
	} );
	Object.keys( appended ).forEach( function ( name ) {
		assert.ok( appended[ name ] <= 1,
			'dlg.' + name + '.$element is placed ' + appended[ name ] +
			' times; only the last one would render' );
	} );
} );

t( 'the bytes are kept, and let go of, at the right moments', function () {
	// The reason this exists: "136 files from an earlier run need to be picked
	// again" was the tool asking the user to do storage's job.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /DB_VERSION = 3/.test( source ),
		'a new store means a new database version, or it is never created' );
	assert.ok( source.indexOf( "createObjectStore( BYTES )" ) !== -1 );
	// Space has to be given back as the batch runs, otherwise a long queue ends
	// on a full disk having kept every file it already published.
	var setState = source.slice( source.indexOf( 'function setState' ),
		source.indexOf( 'function setState' ) + 900 );
	assert.ok( /STATES\.DONE[\s\S]{0,120}deleteBytes/.test( setState ),
		'a published file must not keep its copy' );
	assert.ok( /function deleteJob[\s\S]{0,200}deleteBytes/.test( source ),
		'removing a job must take its bytes with it' );
	// And it must never fill the disk: the room left is measured per file.
	var keep = source.slice( source.indexOf( 'function keepBytes' ),
		source.indexOf( 'function keepBytes' ) + 1200 );
	assert.ok( /byteRoom\(\)[\s\S]{0,200}room < current\.size/.test( keep ),
		'each file must be measured against the room actually left' );
	// And against the bytes it is bound to NOW. Copies are written one at a
	// time, so a file can wait a long while, and re-exporting a photograph
	// and reconnecting the folder replaces what it is bound to. Keeping the
	// File captured before the wait wrote the old version into the browser,
	// and after a reload that old version is what went to Commons.
	assert.ok( /var current = blobs\[ job\.id \];/.test( keep ),
		'the bytes are read again when the turn comes, not before the wait' );
	assert.ok( /putBytes\( job\.id, current \)/.test( keep ),
		'and those are the ones written' );
	assert.ok( source.indexOf( 'navigator.storage.persist' ) !== -1,
		'a half-finished batch must not be evictable' );
} );

t( 'a folder can hand back a batch nothing remembered', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function findFilesInFolder' ),
		source.indexOf( 'function refreshAllRows' ) );
	assert.ok( /bindFiles\( files, false \)/.test( fn ),
		'it attaches what the list is waiting for' );
	assert.ok( !/addFiles\(/.test( fn ),
		'and never adds: a folder usually holds more than was queued' );
	assert.ok( /pickFolderByInput\(\)/.test( fn ),
		'the fallback control exists in every browser, so this must work in all' );
	assert.ok( /dialog\.findButton\.toggle\( unbound > 0 \)/.test( source ),
		'offered exactly when there is something to reconnect' );
	var sticky = source.slice( source.indexOf( "$sticky = $( '<div>' )" ),
		source.indexOf( "dlg.$queue = " ) );
	assert.ok( /reconnectButton\.\$element/.test( sticky ) &&
		/findButton\.\$element/.test( sticky ),
		'the way back has to stay on screen: the panel at the top scrolls away ' +
		'long before row two hundred, where the message is actually read' );
} );

/*
 * The folder region, run.
 *
 * Cut out of the source with what it closes over. The handles store is a
 * stand-in that answers every request in a turn of its own, in the order the
 * requests were made, which is what IndexedDB does for transactions over one
 * store and what lets two writers read the same list before either of them
 * has written it. The types Commons takes are asked of a wiki that answers
 * what the test queued. The drop handler, the widget's change handler, the
 * Reconnect button and the end of start-up are cut out of the places they
 * are written in, so what runs here is what runs in the workspace.
 */
function folderHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.rows = state.rows || {};
	state.jobs = state.jobs || [];
	state.blobs = state.blobs || {};
	state.window = state.window || {};
	state.added = [];
	state.notices = [];
	state.inputs = [];
	state.asked = 0;
	state.summaries = 0;
	function request( run ) {
		var req = { result: undefined, onsuccess: null, onerror: null };
		setTimeout( function () {
			try {
				req.result = run();
			} catch ( e ) {
				if ( req.onerror ) {
					req.onerror();
				}
				return;
			}
			if ( req.onsuccess ) {
				req.onsuccess();
			}
		}, 1 );
		return req;
	}
	var db = { transaction: function () {
		return { objectStore: function () {
			return {
				put: function ( value, key ) {
					return request( function () {
						if ( state.failPuts ) {
							throw new Error( 'QuotaExceededError' );
						}
						state.rows[ key ] = value;
					} );
				},
				get: function ( key ) {
					return request( function () {
						return state.rows[ key ];
					} );
				}
			};
		} };
	} };
	// A native promise dressed as the jQuery one loadSiteLimits expects.
	function jq( p ) {
		return {
			then: function ( ok, fail ) {
				return jq( p.then( ok, fail ) );
			},
			always: function ( fn ) {
				p.then( fn, fn );
				return this;
			}
		};
	}
	var $ = { Deferred: function () {
		var value;
		return {
			resolve: function ( v ) {
				value = v;
				return this;
			},
			promise: function () {
				return jq( Promise.resolve( value ) );
			}
		};
	} };
	var api = { get: function () {
		var next = ( state.siteinfo || [] ).shift();
		state.asked++;
		return jq( next && !( next instanceof Error ) ?
			Promise.resolve( next ) : Promise.reject( 'http' ) );
	} };
	// The control the folder dialog opens through, and what the person at
	// the dialog does a moment later, which is to choose a folder or to
	// close the dialog without one.
	var document = {
		createElement: function () {
			var input = { style: {}, listeners: {}, removed: false,
				addEventListener: function ( name, fn ) {
					input.listeners[ name ] = fn;
				},
				remove: function () {
					input.removed = true;
				},
				click: function () {
					setTimeout( function () {
						if ( state.choose ) {
							input.files = state.choose;
							input.listeners.change();
						} else {
							input.listeners.cancel();
						}
					}, 0 );
				}
			};
			state.inputs.push( input );
			return input;
		},
		body: { appendChild: function () {} }
	};
	function Button() {
		this.handlers = {};
	}
	Button.prototype.on = function ( name, fn ) {
		this.handlers[ name ] = fn;
	};
	Button.prototype.toggle = function () {};
	var dlg = { picker: {
		handlers: {},
		$element: [ { contains: function () {
			return !!state.insidePicker;
		} } ],
		on: function ( name, fn ) {
			this.handlers[ name ] = fn;
		},
		setValue: function ( value ) {
			state.cleared = value;
		},
		onDragLeave: function () {}
	} };
	var body = [
		cut( '\tvar siteLimits = null,', '\t/*\n\t * The name Commons refuses before it refuses it.' ),
		cut( '\tfunction putHandle( key, handle ) {',
			'\t/* -------------------------------------------------------------- utils */' ),
		cut( '\tfunction identity( file ) {', '\t/**\n\t * Commons rejects a number of characters' ),
		cut( '\tfunction folderPickingSupported() {',
			'\t/* ------------------------------------------------------------ sessions */' ),
		cut( '\tfunction extensionOf( filename ) {',
			'\t/* --------------------------------------------------------- validation */' ),
		cut( '\t\tfunction onFolderDrop( event ) {',
			'\t\t// The way back that needs nothing to have been remembered' ),
		cut( "\t\tdlg.picker.on( 'change', function ( files ) {", '\t\t// Dropping folders.' ),
		cut( '\t\tdlg.reconnectButton = new OO.ui.ButtonWidget( {',
			'\t\tdlg.startButton = new OO.ui.ButtonWidget( {' ),
		'function bootResume() {',
		cut( '\t\treturn restoreBytes().then( function () {',
			"\t} ).catch( function ( error ) {\n\t\tmw.log.error( '[commons-batch-uploader] could not start'" ),
		'}'
	].join( '\n' );
	return new Function( 'env', [
		'var state = env.state, lib = env.lib, $ = env.$, api = env.api, db = env.db,',
		'    document = env.document, dlg = env.dlg, OO = env.OO, window = state.window,',
		"    HANDLES = 'handles', STATES = lib.STATES, CATS_USED_MAX = 12,",
		'    dbLive = state.dbLive !== false, jobs = state.jobs, blobs = state.blobs,',
		'    rows = {}, folderResumeAvailable = !!state.available,',
		'    mw = { notify: function ( text, options ) {',
		'        state.notices.push( { text: String( text ), type: ( options || {} ).type } ); } };',
		'function keepBytes() {}',
		'function ensureExif() {}',
		'function saveJob() {}',
		'function pump() {}',
		'function batchCategories() { return []; }',
		'function forgetFileChanged() { return false; }',
		'function fullyStashed( job ) { return lib.fullyStashed( job ); }',
		'function plural( n, one, many ) { return lib.plural( n, one, many ); }',
		'function adoptBytes( job, file ) { blobs[ job.id ] = file; }',
		'function updateSummary() { state.summaries++; }',
		'function updateFolderBar() {}',
		'function restoreBytes() { return Promise.resolve(); }',
		// What the store held when the files were added, which is what a
		// reload straight after would find.
		'function addFiles( files ) { state.added.push( {',
		'    names: files.map( function ( file ) { return file.name; } ),',
		'    handles: ( state.rows.fileHandles || [] ).map( function ( entry ) {',
		'        return entry.identity; } ) } ); }',
		body,
		'return {',
		'    rememberFolder: rememberFolder, forgetFolder: forgetFolder, getFolders: getFolders,',
		'    rememberFileHandles: rememberFileHandles, getFileHandles: getFileHandles,',
		'    findFilesInFolder: findFilesInFolder, pickFilesWithHandles: pickFilesWithHandles,',
		'    resumeFromFolders: resumeFromFolders, resumeFromFileHandles: resumeFromFileHandles,',
		'    resumeFromRemembered: resumeFromRemembered, onFolderDrop: onFolderDrop,',
		'    pickerChange: function ( files ) { dlg.picker.handlers.change( files ); },',
		'    reconnect: function () { dlg.reconnectButton.handlers.click(); },',
		'    boot: bootResume,',
		'    available: function () { return folderResumeAvailable; }',
		'};'
	].join( '\n' ) )( { state: state, lib: lib, $: $, api: api, db: db,
		document: document, dlg: dlg, OO: { ui: { ButtonWidget: Button } } } );
}

/** A folder as the File System Access API hands one over. */
function fakeFolder( name, files, permission ) {
	return {
		kind: 'directory',
		name: name,
		// A folder dropped again is a new handle on the same entry.
		isSameEntry: function ( other ) {
			return Promise.resolve( !!other && other.name === name );
		},
		queryPermission: function () {
			return Promise.resolve( permission || 'granted' );
		},
		requestPermission: function () {
			return Promise.resolve( 'granted' );
		},
		values: function () {
			var at = 0;
			return { next: function () {
				return Promise.resolve( at < files.length ?
					{ done: false, value: fakeFileHandle( files[ at++ ] ) } : { done: true } );
			} };
		}
	};
}

/** A file as the same API hands one over. */
function fakeFileHandle( file, permission ) {
	return {
		kind: 'file',
		name: file.name,
		getFile: function () {
			return Promise.resolve( file );
		},
		queryPermission: function () {
			return Promise.resolve( permission || 'granted' );
		},
		requestPermission: function () {
			return Promise.resolve( 'granted' );
		}
	};
}

/** One dragged item as Chrome carries it, with the handle behind it. */
function dropItem( handle ) {
	return {
		kind: 'file',
		webkitGetAsEntry: function () {
			return { isDirectory: handle.kind === 'directory', isFile: handle.kind === 'file' };
		},
		getAsFileSystemHandle: function () {
			return Promise.resolve( handle );
		}
	};
}

/** A drop of these items, and of these bare files where the browser has them. */
function dropEvent( items, files ) {
	return {
		dataTransfer: { items: items, files: files || [] },
		target: {},
		preventDefault: function () {},
		stopPropagation: function () {}
	};
}

/** What Commons answered on 2026-10-17 when asked which types it takes. */
var COMMONS_TYPES = { query: {
	fileextensions: [ 'tiff', 'tif', 'png', 'gif', 'jpg', 'jpeg', 'webp', 'xcf', 'pdf',
		'mid', 'ogg', 'ogv', 'svg', 'djvu', 'stl', 'oga', 'flac', 'opus', 'wav', 'webm',
		'mp3', 'midi', 'mpg', 'mpeg' ].map( function ( ext ) {
		return { ext: ext };
	} ),
	general: { maxuploadsize: 5368709120 }
} };

ta( 'closing the folder dialog without choosing a folder says nothing', function () {
	// Found 2026-10-16. Where no folder picker can hand a folder back, the
	// magnifier opens the directory control, and closing its dialog was
	// answered as an empty folder, with a warning that nothing in that folder
	// matched, about a folder nobody had chosen. Chrome's own picker refuses
	// on a close and says nothing.
	var state = { jobs: [ { id: 'a', identity: 'a.jpg|10|1', name: 'a.jpg',
			state: 'new', meta: {} } ] },
		h = folderHarness( state );
	return h.findFilesInFolder().then( function ( bound ) {
		assert.strictEqual( bound, 0 );
		assert.deepStrictEqual( state.notices, [],
			'THE BUG: a warning about a folder nobody chose' );
		assert.ok( state.inputs[ 0 ].removed, 'and the control is taken out of the page' );
		state.choose = [ fakeFile( 'other.jpg', 3 ) ];
		return h.findFilesInFolder();
	} ).then( function () {
		assert.strictEqual( state.notices.length, 1,
			'a folder that was chosen and holds nothing that matches still says so' );
		assert.strictEqual( state.notices[ 0 ].type, 'warn' );
		assert.ok( /^Nothing in that folder matches/.test( state.notices[ 0 ].text ) );
		state.choose = [];
		return h.findFilesInFolder();
	} ).then( function () {
		assert.strictEqual( state.notices.length, 2, 'and so does an empty one' );
	} );
} );

t( 'the row that complains carries the button that fixes it', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /this\.locate\.on\( 'click', findFilesInFolder \)/.test( source ),
		'one click from the row, not a hunt for a control at the top' );
	assert.ok( /this\.locate\.toggle\( !bound && job\.state !== STATES\.DONE &&\s*!fullyStashed\( job \) \)/
		.test( source ), 'and only on the rows that are actually waiting' );
} );

t( 'the way back is a button that can actually be seen', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /dialog\.reconnectButton\.toggle\( unbound > 0/.test( source ),
		'created hidden, it has to be shown when there is something to reconnect' );
	var creation = source.slice( source.indexOf( 'dlg.reconnectButton = ' ) );
	assert.ok( creation.indexOf( 'toggle( false )' ) !== -1,
		'and hidden when there is not' );
} );

t( 'a file picked or dropped is remembered, not just its bytes', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var pick = source.slice( source.indexOf( 'function pickFilesWithHandles' ),
		source.indexOf( 'function resumeFromFileHandles' ) );
	assert.ok( /rememberFileHandles\(/.test( pick ),
		'a handle is the only thing that survives the reload' );
	var drop = source.slice( source.indexOf( 'function onFolderDrop' ),
		source.indexOf( '// The way back that needs nothing to have been remembered' ) );
	assert.ok( /getAsFileSystemHandle\(\)/.test( drop ) &&
		drop.indexOf( 'getAsFileSystemHandle()' ) < drop.indexOf( 'Promise.all' ),
		'the items are emptied when the drop handler returns, so the handles ' +
		'have to be asked for before anything is awaited' );
	assert.ok( /rememberFileHandles\(/.test( drop ) );
	var resume = source.slice( source.indexOf( 'function resumeFromFileHandles' ),
		source.indexOf( 'function resumeFromRemembered' ) );
	assert.ok( /refused = true/.test( resume ),
		'the prompt covers every handle, so one refusal answers for all of them' );
	assert.ok( /if \( !ask \)/.test( resume ),
		'start-up may look, but only a click may ask' );
} );

ta( 'a file dropped together with a folder is remembered as one dropped alone is',
	function () {
		// Found 2026-10-16. Dropped beside a folder, a loose photograph was
		// read through its handle and the handle thrown away, so after a
		// reload Reconnect could not find it, and a change on disk could not
		// be read again through it, where the same file dropped alone could.
		var inside = fakeFile( 'a.jpg', 1 ),
			loose = fakeFile( 'loose.jpg', 4 ),
			state = {},
			h = folderHarness( state );
		h.onFolderDrop( dropEvent( [ dropItem( fakeFolder( 'Day 1', [ inside ] ) ),
			dropItem( fakeFileHandle( loose ) ) ] ) );
		return eventually( function () {
			return state.added.length;
		}, 'the files added' ).then( function () {
			assert.deepStrictEqual( state.added[ 0 ].names, [ 'a.jpg', 'loose.jpg' ] );
			assert.deepStrictEqual( state.added[ 0 ].handles, [ 'loose.jpg|4|1' ],
				'THE BUG: nothing was remembered for it. It is remembered before ' +
				'it is added, and the folder\'s own files are not, since the folder ' +
				'finds them' );
			return h.getFolders();
		} ).then( function ( folders ) {
			assert.deepStrictEqual( folders.map( function ( folder ) {
				return folder.name;
			} ), [ 'Day 1' ], 'the folder is remembered as before' );
		} );
	} );

t( 'the queue runs where the workspace is, and nowhere else', function () {
	// It was restoring bytes, sending files ahead of time and registering
	// beforeunload on EVERY page of Commons, so reading an article asked
	// "Leave site? Changes you made may not be saved".
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var boot = source.slice( source.indexOf( 'init();' ) );
	var stop = boot.indexOf( 'if ( !onWorkspacePage() ) {' );
	assert.ok( stop !== -1 && stop < boot.indexOf( 'restoreBytes()' ),
		'nothing that uploads may start before that check' );
	assert.ok( /onWorkspacePage\(\) \) \{\s*\n\s*window\.addEventListener\( 'beforeunload'/
		.test( source ),
		'the leave-site warning belongs to the page that has something to lose' );
} );

/*
 * The start of a page, cut out of the source and run.
 *
 * From the database being opened to the kept bytes being asked for, with the
 * real lock, the real start-up pass, the real question whether a publish left
 * behind has landed and the real check of the login, over the small IndexedDB
 * further down. What it reaches beyond that is stood in for and recorded.
 * env.done is the start-up itself, settled once it has run its course.
 */
function bootHarness( env ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	env.calls = [];
	env.notices = [];
	env.log = [];
	env.titles = [];
	env.dropped = [];
	return new Function( 'env', 'lib', [
		"var DB_NAME = 'commons-batch-uploader', DB_VERSION = 3, STORE = 'jobs',",
		"    HANDLES = 'handles', BYTES = 'bytes', BOOT_MODULES = [],",
		'    STATES = lib.STATES, fullyStashed = lib.fullyStashed,',
		'    indexedDB = env.idb, navigator = env.navigator || {}, fetch = env.fetch,',
		'    db = null, dbLive = false, jobs = [], blobs = {}, rows = {},',
		'    paused = !env.running, aborters = env.aborters || {}, publishSent = {},',
		'    upgradedElsewhere = false, folderResumeAvailable = false, api = null,',
		'    storageError = null, queueElsewhere = false,',
		'    mw = { loader: { using: function () { return Promise.resolve(); } },',
		'        config: { get: function ( key ) {',
		"            return key === 'wgUserName' ? 'Wilfredor' : null; } },",
		'        notify: function ( text ) { env.notices.push( String( text ) ); },',
		'        log: { error: function ( text, error ) { env.failed = error; } } };',
		'function onWorkspacePage() { return env.workspace !== false; }',
		'function watchErrors() {}',
		// What init() puts on the page is run on its own, see initHarness().
		'function init() {',
		'    env.calls.push( queueElsewhere ? "init, the queue is elsewhere" : "init" );',
		'    api = env.api; }',
		'function forgetSessionError() { return false; }',
		'function deleteBytes( id ) { env.dropped.push( id ); }',
		// What the real one does to a name it finds taken, which is how the
		// version a publish is told apart by was written over.
		'function checkTitles( list ) {',
		'    env.titles.push( list.map( function ( job ) { return job.id; } ) );',
		'    list.forEach( function ( job ) {',
		'        var found = ( env.onCommons || {} )[ job.meta.filename ];',
		'        if ( found ) { job.nameTaken = true; job.takenVersion = found; }',
		'    } ); }',
		'function checkTemplates() {}',
		'function restoreBytes() { env.calls.push( "restoreBytes" ); return Promise.resolve(); }',
		'function resumeFromRemembered() { return Promise.resolve( "unavailable" ); }',
		'function folderPickingSupported() { return false; }',
		'function filePickingSupported() { return false; }',
		'function refreshAllRows() {}',
		'function updateSummary() {}',
		'function pump() {}',
		'function logEvent( text ) { env.log.push( text ); }',
		'function sessionDied() { env.calls.push( "sessionDied" ); }',
		cut( '\tfunction openDb() {', '\t/*\n\t * Keeping the bytes.' ),
		cut( '\tfunction loadJobs() {', '\t/**\n\t * Resolves once the write has landed' ),
		cut( '\tfunction alreadyPublished( job ) {', '\tfunction publish( job, overWarnings ) {' ),
		cut( '\tfunction beyondRecall( job ) {', '\t/**\n\t * What went wrong, in words.' ),
		cut( '\tfunction sessionCode( code ) {', '\t/**\n\t * A file that can be asked for now' ),
		cut( '\tfunction takeQueue() {', '\t// The pure helpers are exported under Node' ),
		'env.done = ' + cut( '\tmw.loader.using( BOOT_MODULES ).then(', '\n}() );' ),
		'return { jobs: function () { return jobs; }, db: function () { return db; },',
		'    paused: function () { return paused; },',
		'    upgraded: function () { return upgradedElsewhere; },',
		'    beyondRecall: beyondRecall };'
	].join( '\n' ) )( env, lib );
}

/*
 * What IndexedDB holds for these records, as a page finds it when it opens,
 * with every record written to it from then on noted in `writes`. The small
 * IndexedDB hands out the records it holds, not copies, so what a page does
 * to one in memory shows here at once, and only `writes` says what reached
 * the store.
 */
function jobStore( records, writes ) {
	var rows = {};
	records.forEach( function ( job ) {
		rows[ job.id ] = JSON.parse( JSON.stringify( job ) );
	} );
	return { version: 3, stores: {
		jobs: { keyPath: 'id', rows: new Proxy( rows, { set: function ( held, id, job ) {
			( writes || [] ).push( id + ' ' + job.state );
			held[ id ] = job;
			return true;
		} } ) },
		handles: { keyPath: null, rows: {} }, bytes: { keyPath: null, rows: {} } } };
}

/** Web Locks, as every tab of one browser shares them. */
function fakeLocks() {
	var manager = { asked: [], taken: false };
	manager.request = function ( name, options, callback ) {
		manager.asked.push( name + ( options && options.ifAvailable ? ', if free' : '' ) );
		var lock = manager.taken ? null : { name: name };
		manager.taken = true;
		return Promise.resolve().then( function () {
			return callback( lock );
		} );
	};
	return manager;
}

/** Long enough for every request the small IndexedDB was given to land. */
function afterWrites() {
	return new Promise( function ( done ) {
		setTimeout( done, 5 );
	} );
}

/** A question the wiki does not answer while the test looks. */
function unanswered() {
	return new Promise( function () {} );
}

/*
 * init() run on the workspace page, with what it puts on the page recorded:
 * the heading, the words in the content area, how often the interface
 * modules were asked for, which is what starts the workspace, and the
 * toolbox entries.
 */
function initHarness( env ) {
	var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' ),
		a = source.indexOf( '\tvar started = false;' ),
		b = source.indexOf( '\t/**\n\t * Put the entry point directly under UploadWizard' );
	assert.ok( a !== -1 && b > a, 'could not cut init()' );
	env.links = [];
	env.modules = 0;
	env.page = null;
	env.$ = function ( what ) {
		var node = { said: null };
		node.text = function ( text ) {
			node.said = text;
			if ( what === '#firstHeading' ) {
				env.heading = text;
			}
			if ( what === '#mw-content-text' ) {
				env.page = text;
			}
			return node;
		};
		node.empty = function () {
			return node;
		};
		node.append = function ( child ) {
			if ( what === '#mw-content-text' ) {
				env.page = child.said;
			}
			return node;
		};
		node.on = node.off = function () {
			return node;
		};
		return node;
	};
	new Function( 'env', 'lib', [
		'var STATES = lib.STATES, CSS = "", UI_MODULES = [], jobs = [], defaults = {},',
		'    jpegmeta = null, api = null, storageError = null, $ = env.$,',
		'    queueElsewhere = !!env.elsewhere,',
		'    document = { hidden: false, getElementById: function () { return null; } },',
		'    window = { addEventListener: function () {} },',
		'    setTimeout = function () {},',
		'    mw = { Api: function () {},',
		'        config: { get: function ( key ) {',
		"            return key === 'wgUserName' ? 'Wilfredor' : null; } },",
		'        loader: { using: function () { env.modules++;',
		'            return { then: function () {} }; } },',
		'        util: { addCSS: function () {},',
		'            addPortletLink: function ( where, url, text, id ) {',
		'                env.links.push( id ); } } };',
		'function onWorkspacePage() { return true; }',
		'function uiLanguage() { return "en"; }',
		'function settleDefaultLanguage() {}',
		'function workspaceUrl() { return "/wiki/Special:BlankPage/batch-upload"; }',
		'function ensureExif() {}',
		'function mountWorkspace() {}',
		'function attachToUploadWizard() {}',
		source.slice( a, b ),
		'init();'
	].join( '\n' ) )( env, lib );
	return env;
}

ta( 'a workspace opened in a second tab leaves the queue to the first, and says so',
	function () {
		// Found 2026-10-23. Nothing stopped the workspace being opened twice.
		// The second tab's start-up pass took the file the first was sending
		// for what a crash leaves behind and put it back to waiting, and both
		// tabs then sent the same files, each into the other's half sent
		// session, each writing its own copy of every record over the other's.
		var locks = fakeLocks(),
			writes = [],
			sending = { id: 'x', state: 'uploading', filekey: 'KA1', offset: 33554432,
				stashedSize: 0, meta: { filename: 'Bridge.jpg' } },
			data = jobStore( [ { id: 'x', state: 'new', meta: { filename: 'Bridge.jpg' } } ],
				writes ),
			first = { idb: fakeIndexedDB( data ), navigator: { locks: locks },
				api: { get: unanswered } },
			second = { idb: fakeIndexedDB( data ), navigator: { locks: locks },
				api: { get: unanswered } },
			article = { idb: fakeIndexedDB( data ), navigator: { locks: locks },
				workspace: false, api: { get: unanswered } },
			reload = { idb: fakeIndexedDB( data ), navigator: { locks: fakeLocks() },
				api: { get: unanswered } },
			oldWrites = [],
			old = { idb: fakeIndexedDB( jobStore( [ sending ], oldWrites ) ), navigator: {},
				api: { get: unanswered } },
			held;
		bootHarness( first );
		return first.done.then( function () {
			// The first tab sends the file and writes where it has got to.
			data.stores.jobs.rows.x = JSON.parse( JSON.stringify( sending ) );
			writes.length = 0;
			held = bootHarness( second );
			return second.done;
		} ).then( afterWrites ).then( function () {
			assert.deepStrictEqual( [ first.calls, second.calls, second.titles ],
				[ [ 'init', 'restoreBytes' ], [ 'init, the queue is elsewhere' ], [] ],
				'THE BUG: the second tab ran the queue as well, its name checks, its ' +
				'kept bytes and its sending ahead of time' );
			assert.deepStrictEqual( [ held.jobs(), writes, data.stores.jobs.rows.x ],
				[ [], [], sending ], 'THE BUG: it read the records and put the file ' +
				'the first tab is sending back to waiting' );
			bootHarness( article );
			return article.done;
		} ).then( afterWrites ).then( function () {
			assert.deepStrictEqual( [ article.calls, locks.asked, writes ],
				[ [ 'init' ], [ 'commons-batch-uploader-queue, if free',
					'commons-batch-uploader-queue, if free' ], [] ],
				'a page that is not the workspace builds its toolbox entry, asks for ' +
				'no lock, and writes no record' );
			// The first tab crashed, and its lock went with it. Its reload is
			// the one tab, and the file carries on from its checkpoint. A
			// browser without Web Locks goes on as before.
			bootHarness( reload );
			bootHarness( old );
			return Promise.all( [ reload.done, old.done ] );
		} ).then( afterWrites ).then( function () {
			assert.deepStrictEqual( [ reload.calls, old.calls, writes, oldWrites,
				data.stores.jobs.rows.x.filekey, data.stores.jobs.rows.x.offset ],
			[ [ 'init', 'restoreBytes' ], [ 'init', 'restoreBytes' ], [ 'x new' ],
				[ 'x new' ], 'KA1', 33554432 ],
			'the one tab still repairs what a crash left, and carries on from the ' +
				'checkpoint' );
			// And what the second tab puts on its own page.
			var elsewhere = initHarness( { elsewhere: true } ),
				here = initHarness( {} );
			assert.deepStrictEqual( [ /already open in another tab/.test( elsewhere.page ),
				/close it and reload this page/.test( elsewhere.page ),
				elsewhere.heading, elsewhere.modules, elsewhere.links,
				here.page, here.modules, here.links ],
			[ true, true, 'Batch upload', 0, [ 't-cbu' ],
				'Loading the workspace…', 1, [ 't-cbu' ] ],
			'THE BUG: the second tab says the queue is in another tab and what to ' +
				'do, builds no workspace and keeps its toolbox entry, and the one ' +
				'tab builds its workspace as before' );
		} );
	} );

t( 'the resume asks for nothing before it has tried storage', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var boot = source.slice( source.indexOf( 'init();' ) );
	var restore = boot.indexOf( 'restoreBytes()' ),
		remembered = boot.indexOf( 'resumeFromRemembered(' );
	assert.ok( restore !== -1 && remembered !== -1 );
	assert.ok( restore < remembered,
		'the silent path has to run before the one that prompts' );
	assert.ok( /resumeFromRemembered\( false \)/.test( boot ),
		'nothing at start-up may ask for a permission on its own' );
} );

ta( 'Reconnect says why when nothing it reads matches, and is not offered for it again',
	function () {
		// Found 2026-10-16. A photograph picked through the file picker, its
		// bytes not kept, was exported again while the tab was closed. Its
		// handle still opens it, under a size and a date the list does not
		// know, so nothing was bound, and both routes said bound anyway.
		// Reconnect stayed on screen and did nothing, in silence, at every
		// press.
		var again = { name: 'a.jpg', size: 12, lastModified: 2 },
			both = { showDirectoryPicker: function () {}, showOpenFilePicker: function () {} };
		function waiting() {
			return [ { id: 'a', identity: 'a.jpg|10|1', name: 'a.jpg', state: 'new', meta: {} } ];
		}
		function handles( permission ) {
			return [ { identity: 'a.jpg|10|1', handle: fakeFileHandle( again, permission ) } ];
		}
		var start = { jobs: waiting(), window: both, rows: { fileHandles: handles() } },
			click = { jobs: waiting(), window: both, rows: { fileHandles: handles() },
				available: true },
			atStart = folderHarness( start ),
			pressed = folderHarness( click );
		return atStart.resumeFromFileHandles( true ).then( function ( answer ) {
			assert.strictEqual( answer, 'no-match',
				'THE BUG: it was called bound, with nothing bound' );
			return atStart.boot();
		} ).then( function () {
			assert.strictEqual( atStart.available(), false,
				'start-up does not offer a button that would read the same files again' );
			assert.deepStrictEqual( start.notices, [], 'and says nothing, as start-up never does' );
			pressed.reconnect();
			return eventually( function () {
				return click.notices.length;
			}, 'what the press says' );
		} ).then( function () {
			assert.strictEqual( click.notices[ 0 ].type, 'warn' );
			assert.ok( /its name, its size and its date/.test( click.notices[ 0 ].text ),
				'the press says why, as the magnifier does: ' + click.notices[ 0 ].text );
			assert.strictEqual( pressed.available(), false, 'and the button goes' );
			assert.ok( click.summaries > 0, 'redrawn, which is what takes it away' );
			// A route that bound files still answers for both.
			var other = fakeFile( 'x.jpg', 5 ),
				mixed = { window: both,
					jobs: waiting().concat( [ { id: 'x', identity: 'x.jpg|5|1', name: 'x.jpg',
						state: 'new', meta: {} } ] ),
					rows: { folders: [ fakeFolder( 'Day 1', [ other ] ) ],
						fileHandles: handles() } };
			return folderHarness( mixed ).resumeFromRemembered( true );
		} ).then( function ( answer ) {
			assert.strictEqual( answer, 'bound',
				'files bound through the folder are not hidden by handles that matched nothing' );
			// And a handle still waiting for its permission keeps the button,
			// beside a folder that matched nothing.
			var asking = { window: both, jobs: waiting(),
					rows: { folders: [ fakeFolder( 'Day 1', [ fakeFile( 'other.jpg', 7 ) ] ) ],
						fileHandles: handles( 'prompt' ) } },
				h = folderHarness( asking );
			return h.resumeFromRemembered( false ).then( function ( state ) {
				assert.strictEqual( state, 'needs-permission',
					'a folder that matched nothing does not hide a handle still to ask for' );
				return h.boot();
			} ).then( function () {
				assert.strictEqual( h.available(), true,
					'the button stays for the handle that can still be asked for' );
			} );
		} );
	} );

t( 'a dropped folder never reaches the file widget', function () {
	// OOUI's filterFiles() allows any file whose MIME type is empty, and a
	// dropped directory arrives exactly like that: zero bytes, no type. If the
	// widget sees the event it adds a row that can never be read, so the
	// listener has to take the event first (capture) and stop it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function onFolderDrop' ),
		source.indexOf( '// The way back that needs nothing to have been remembered' ) );
	assert.ok( /event\.preventDefault\(\);\s*\n\s*event\.stopPropagation\(\);/.test( fn ),
		'a folder drop must be stopped, not merely defaulted away' );
	assert.ok( fn.indexOf( 'onDragLeave' ) !== -1,
		'stopping the event means clearing the widget highlight ourselves' );
	assert.ok( /addEventListener\( 'drop', onFolderDrop, true \)/.test( source ),
		'the listener must run in the capture phase to beat the widget' );
	assert.ok( /addEventListener\( 'dragover'[\s\S]{0,400}preventDefault/.test( source ),
		'a drop only fires where the dragover was prevented' );
} );

t( 'folders are remembered as a list, not one at a time', function () {
	// Remembering only the last folder meant that adding a second one silently
	// cost the batch the ability to rebind the first.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( source.indexOf( "putHandle( 'folders', next )" ) !== -1 );
	( source.match( /putHandle\( 'lastFolder', ([^)]*)\)/g ) || [] )
		.forEach( function ( call ) {
			assert.ok( /null/.test( call ),
				'the single-folder slot may only be cleared, never written: ' + call );
		} );
	assert.ok( source.indexOf( 'function resumeFromFolders' ) !== -1 &&
		source.indexOf( 'function resumeFromFolder(' ) === -1,
		'nothing may still resume from a single folder' );
} );

ta( 'folders dropped together are all remembered, and nothing else is lost to a race',
	function () {
		// Found 2026-10-16. Each folder of one drop read the list of folders
		// before any of them had written it, and the last write won, so three
		// day folders came back after a reload as one, and the files of the
		// other two were not rebound.
		var state = {},
			h = folderHarness( state );
		function names() {
			return h.getFolders().then( function ( list ) {
				return list.map( function ( folder ) {
					return folder.name;
				} );
			} );
		}
		h.onFolderDrop( dropEvent( [ 'Day 1', 'Day 2', 'Day 3' ].map( function ( name ) {
			return dropItem( fakeFolder( name, [ fakeFile( name + '.jpg', name.length ) ] ) );
		} ) ) );
		return eventually( function () {
			return state.added.length;
		}, 'the drop added' ).then( names ).then( function ( kept ) {
			assert.deepStrictEqual( kept, [ 'Day 1', 'Day 2', 'Day 3' ],
				'THE BUG: only the last folder of the drop was remembered' );
			// A folder forgotten while others are being remembered, one of
			// them a folder already on the list.
			return Promise.all( [ h.rememberFolder( fakeFolder( 'Day 4', [] ) ),
				h.forgetFolder( fakeFolder( 'Day 1', [] ) ),
				h.rememberFolder( fakeFolder( 'Day 2', [] ) ) ] );
		} ).then( names ).then( function ( kept ) {
			assert.deepStrictEqual( kept, [ 'Day 2', 'Day 3', 'Day 4' ],
				'the forget and the new folder both land, and a folder twice is one' );
			assert.strictEqual( state.rows.lastFolder, null, 'the old single slot is retired' );
			// Two transfers that mend their files at once.
			return Promise.all( [
				h.rememberFileHandles( [ { identity: 'a.jpg|1|1', handle: {} } ] ),
				h.rememberFileHandles( [ { identity: 'b.jpg|2|1', handle: {} } ] )
			] );
		} ).then( function () {
			return h.getFileHandles();
		} ).then( function ( list ) {
			assert.deepStrictEqual( list.map( function ( entry ) {
				return entry.identity;
			} ), [ 'a.jpg|1|1', 'b.jpg|2|1' ], 'neither handle is lost' );
			// A turn that fails costs that turn and no other, and the folder
			// it was for is still read.
			var flaky = state.rows.folders[ 0 ],
				failed = false;
			flaky.isSameEntry = function ( other ) {
				if ( !failed ) {
					failed = true;
					return Promise.reject( new Error( 'NotFoundError' ) );
				}
				return Promise.resolve( other.name === flaky.name );
			};
			state.failPuts = true;
			return Promise.all( [ h.rememberFolder( fakeFolder( 'Card', [] ) ),
				h.rememberFolder( fakeFolder( 'Lost', [] ) ) ] );
		} ).then( function ( settled ) {
			assert.strictEqual( settled[ 0 ], null,
				'a turn that failed settles, so the drop still reads its folder' );
			assert.ok( Array.isArray( settled[ 1 ] ),
				'the turn behind it runs, and a write that fails does not reject either' );
			state.failPuts = false;
			return h.rememberFolder( fakeFolder( 'Day 5', [] ) );
		} ).then( names ).then( function ( kept ) {
			assert.deepStrictEqual( kept, [ 'Day 2', 'Day 3', 'Day 4', 'Day 5' ],
				'and nothing written since is lost to either of them' );
		} );
	} );

/**
 * Run the real pump() against a state, by cutting the queue functions out of
 * the source and giving them what they close over. Every other test in this
 * file reads the source; this one executes it, because "the queue publishes a
 * file it should not" is a behaviour and a grep cannot see one.
 */
function runPump( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var body = [
		cut( '\tfunction stashEligible( job ) {', '\t/**\n\t * Send one file to the stash' ),
		// From notReadyReason(), not from eligible(): eligible() asks it first,
		// and it holds the reasons that used to block a queue silently.
		cut( '\tfunction notReadyReason( job ) {', '\tfunction ready( job ) {' ),
		cut( '\tfunction ready( job ) {', '\tfunction pump() {' ),
		cut( '\tfunction pump() {', '\t/**\n\t * Show the batch progress in the tab title.' ),
		// eligible() asks whether the template was found missing under the
		// name the file has now, which takes the real name rules.
		cut( '\tfunction templateFor( job ) {', '\t/**\n\t * What the form knows about a template.' ),
		cut( '\tfunction templateKey( name ) {', '\t/**\n\t * Ask Commons which of these templates exist' )
	].join( '\n' );
	state.published = [];
	state.lib = lib;
	state.notices = [];
	// Kept across calls, so "and not again on the next keystroke" is an
	// assertion about the queue rather than about the harness clearing it.
	state.log = state.log || [];
	state.summaries = 0;
	return new Function( 'state', [
		'var jobs = state.jobs, paused = state.paused, running = state.running,',
		'    CONCURRENCY = 3, SETTLE_MS = 1500, STATES = state.STATES,',
		'    blobs = state.blobs, settings = state.settings || {},',
		'    dialog = null, pumpTimer = null, askedNow = state.askedNow || {},',
		// Carried between calls, because saying it once is the whole point.
		'    heldForOrder = state.heldForOrder || null,',
		// Which files are being sent ahead of time. It is what tells an
		// UPLOADING row that is only pre-stashing apart from one whose publish
		// is out, and the order gate reads it for exactly that.
		'    prestashing = state.prestashing || ( state.prestashing = {} ),',
		// The rows. Stubs that record, so "the row that is holding the queue
		// says so, and the one that was stops" is an assertion and not a grep.
		'    rows = state.rows || ( state.rows = {} ),',
		// Sending ahead of time ignores `paused` on purpose, so this is the
		// only thing that stops it while the login is gone.
		'    sessionLost = !!state.sessionLost,',
		// And this once another tab has upgraded the database.
		'    upgradedElsewhere = !!state.upgradedElsewhere;',
		// The real one, from the module, since sendAgain asks it.
		'var stashNotFound = state.lib.stashNotFound;',
		// The real one refuses a filekey with an offset behind it, because
		// that is a PARTIAL stash and publishing it truncates the file.
		'function fullyStashed( job ) { return !!job.filekey && !job.offset; }',
		// Off unless a test says which files have coordinates to write.
		'function exifCoordEdits( job ) {',
		'    return !!( state.exifEdits && state.exifEdits[ job.id ] ); }',
		'function licenseWikitext( meta ) { return meta.licence || meta.raw; }',
		// What the row buttons call. The state is the one thing the queue reads.
		'function setState( job, to ) { job.state = to; }',
		'function saveJob() {}',
		'function hasDescription( meta ) { return !!meta.description; }',
		// Nothing is missing unless a test hands over the real one.
		'function missingLanguages( meta ) {',
		'    return state.missingLanguages ? state.missingLanguages( meta ) : []; }',
		'function prestashWanted() { return !!state.prestash; }',
		// the real ones take a transport and move the job on, which is what
		// stops pump() finding the same job for ever
		'function processJob( job ) { state.published.push( job.id ); running++;',
		// The real one clears the flag as it picks the job up, so one file
		// asked for by name goes once and not on every pump.
		'    job.publishNow = false; job.state = STATES.PUBLISHING; }',
		'function prestashJob( job ) { running++; prestashing[ job.id ] = true;',
		'    job.state = STATES.UPLOADING; }',
		'function updateSummary() { state.summaries++; }',
		// Taking the published rows off the list is a thing the real queue
		// asks for and the harness has no list to take them off.
		'function tidySoon() { state.tidied = ( state.tidied || 0 ) + 1; }',
		// The end-of-batch pause asks this, not the list, because a published
		// file leaves the list a few seconds after it lands.
		'var publishedSinceStart = state.jobs.some( function ( j ) {',
		'    return j.state === STATES.DONE; } );',
		// What the tab title counts, emptied with that flag.
		'var publishedThisRun = state.publishedThisRun || {};',
		'function logEvent( t ) { state.log.push( t ); }',
		'var mw = { notify: function ( t ) { state.notices.push( t ); } };',
		'var setTimeout = function () { return 1; };',
		body,
		'pump();',
		'state.heldForOrder = heldForOrder;',
		'state.paused = paused;',
		'state.publishedThisRun = publishedThisRun;',
		// Written back, so "it took a transport with it" is an assertion about
		// what the queue did rather than about what the harness was handed.
		'state.running = running;',
		'state.eligibleSoon = eligibleSoon;',
		'state.eligible = eligible;',
		'state.notReadyReason = notReadyReason;',
		'state.goingUp = goingUp;',
		'state.earlierPending = earlierPending;',
		// The two row buttons, so a press is the real one and not a copy of it.
		'state.publishAnyway = publishAnyway;',
		'state.sendAgain = sendAgain;',
		// What a lost login does to every request.
		'state.sessionDied = sessionDied;',
		// Whether the queue asked to be woken again. A batch that has work it
		// cannot start yet MUST arm this, or it stops dead until something on
		// the page happens to pump it.
		'state.woken = !!pumpTimer;',
		'return state;'
	].join( '\n' ) )( state );
}

var PUMP_STATES = { NEW: 'new', UPLOADING: 'uploading', STASHED: 'stashed',
	PUBLISHING: 'publishing', DONE: 'done', ERROR: 'error' };

function pumpFile( id, extra ) {
	var job = { id: id, state: PUMP_STATES.NEW,
		meta: { filename: id + '.jpg', description: 'a photograph', licence: 'cc' } };
	Object.keys( extra || {} ).forEach( function ( k ) {
		job[ k ] = extra[ k ];
	} );
	return job;
}

function pumpState( jobs, paused, running ) {
	var blobs = {};
	jobs.forEach( function ( j ) {
		blobs[ j.id ] = true;
	} );
	return { jobs: jobs, paused: !!paused, running: running || 0,
		STATES: PUMP_STATES, blobs: blobs };
}

t( 'a half sent file is finished before another is started', function () {
	// Asked for on 2026-10-23, so that closing the tab leaves as little half
	// sent as possible.
	function undescribed( id, extra ) {
		var job = pumpFile( id, extra );
		job.meta = { filename: id + '.jpg' };
		job.nameChecked = true;
		return job;
	}
	// One transport free, so which file takes it is the whole question.
	var later = undescribed( 'later', { filekey: 'K', offset: 5 } ),
		s = pumpState( [ undescribed( 'first' ), later ], true, 2 );
	s.prestash = true;
	s = runPump( s );
	assert.deepStrictEqual( Object.keys( s.prestashing ), [ 'later' ],
		'the half sent file goes up first, though it is lower in the list' );

	// And there is no limit on how many wait in the stash. One came in the
	// same day for a stash that was thought to last six hours; Commons keeps
	// it for two days, and the limit kept most of a batch from going up as
	// it was being described.
	var stashed = [];
	for ( var i = 0; i < 20; i++ ) {
		stashed.push( undescribed( 's' + i, { state: PUMP_STATES.STASHED, filekey: 'k' + i } ) );
	}
	var many = pumpState( stashed.concat( [ undescribed( 'next' ) ] ), true );
	many.prestash = true;
	many = runPump( many );
	assert.ok( many.prestashing.next, 'twenty waiting in the stash do not hold the next one back' );
} );

t( 'the reported second batch, run through the real queue', function () {
	// One page, never reloaded. The first batch is described and published,
	// the queue is left alone, and then a second batch is added and described.
	// Before the fix the second file went up on the keystroke that finished
	// its description, and Pause was the only way to stop it.
	var live = pumpState( [ pumpFile( 'one' ) ] );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'one' ],
		'a started queue publishes what is described' );

	live.jobs[ 0 ].state = PUMP_STATES.DONE;
	live.running = 0;
	live = runPump( live );
	assert.strictEqual( live.paused, true, 'the finished batch leaves it waiting' );
	assert.strictEqual( live.notices.length, 1, 'and it says so once' );
	assert.ok( live.summaries >= 2, 'and the button is redrawn' );

	live.jobs.push( pumpFile( 'two' ) );
	live.blobs.two = true;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'THE BUG: describing the next file must not publish it' );
	assert.strictEqual( live.paused, true );

	live.paused = false;                 // the user presses Publish
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'two' ], 'and then it goes' );
	assert.strictEqual( live.paused, false, 'and stays up while there is work' );
} );

t( 'the queue is not pushed back to waiting for the wrong reasons', function () {
	// Nothing published yet, so nothing has finished.
	var s = runPump( pumpState( [ pumpFile( 'one', { meta: { filename: 'one.jpg' } } ) ] ) );
	assert.strictEqual( s.paused, false, 'a queue with nothing describable stays up' );

	// A transport still in flight.
	s = runPump( pumpState( [ pumpFile( 'one', { state: PUMP_STATES.DONE } ),
		pumpFile( 'two', { state: PUMP_STATES.UPLOADING } ) ], false, 1 ) );
	assert.strictEqual( s.paused, false, 'a batch still uploading is not finished' );

	// A backoff waiting to expire is a batch in the middle of itself.
	s = runPump( pumpState( [ pumpFile( 'one', { state: PUMP_STATES.DONE } ),
		pumpFile( 'two', { retryAt: Date.now() + 60000 } ) ] ) );
	assert.strictEqual( s.paused, false, 'a retry to come is not finished either' );

	// So is metadata that has not settled.
	s = runPump( pumpState( [ pumpFile( 'one', { state: PUMP_STATES.DONE } ),
		pumpFile( 'two', { editedAt: Date.now() } ) ] ) );
	assert.strictEqual( s.paused, false, 'nor is a description being typed' );

	// And a queue already waiting says nothing at all.
	s = runPump( pumpState( [ pumpFile( 'one', { state: PUMP_STATES.DONE } ) ], true ) );
	assert.deepStrictEqual( s.notices, [], 'it is announced once, not on every pump' );
} );

t( 'a batch that came back stopped says so, instead of saying it is ready',
	function () {
		// Wilfredor, 2026-09-16: "aparece el boton de publish activo pero
		// cuando clico dice Everything is ready to upload pero nada es subido".
		// Files left in error by a batch that failed come back in error after a
		// reload. validateBatch() looked at no state at all, so Check batch
		// reported a flawless queue, and Publish, which falls back to that very
		// check when nothing is eligible, then did nothing and explained
		// nothing. The two tests had drifted apart; notReadyReason() is now the
		// one place the silent reasons live, and both ask it.
		var stopped = pumpFile( 'one',
			{ state: PUMP_STATES.ERROR, error: 'http' } );
		var live = runPump( pumpState( [ stopped ] ) );
		assert.deepStrictEqual( live.published, [],
			'a file that stopped must not be sent again by itself' );

		var why = lib.notReadyReason( stopped );
		assert.ok( /stopped with an error/.test( why || '' ), why );
		assert.ok( /Retry/.test( why || '' ),
			'and the reason has to name the button that fixes it' );

		var report = lib.validateBatch(
			[ job( { id: 'a', state: 'error', error: 'http' } ) ], { a: 1 } );
		assert.strictEqual( report.notReady.length, 1 );
		assert.strictEqual( lib.describeReport( report ),
			'1 file is stopped with an error, and can be sent again with Retry',
			'THE BUG: this used to be "Everything is ready to upload."' );
	} );

t( 'a queue held up by the clock is not a queue with a problem', function () {
	// These two pass by themselves, so they are reported as what they are
	// rather than as something to go and fix. They still have to be reported:
	// "nothing is happening" with no reason given is the whole complaint.
	var waiting = job( { id: 'a', retryAt: Date.now() + 60000 } ),
		typing = job( { id: 'b', editedAt: Date.now() } );
	assert.ok( /trying again/.test( lib.notReadyReason( waiting ) || '' ) );
	assert.ok( /being edited/.test( lib.notReadyReason( typing ) || '' ) );

	assert.strictEqual( lib.notReadyReason( job( { id: 'c' } ) ), null,
		'a file waiting to be published is not a reason' );
	assert.strictEqual(
		lib.notReadyReason( job( { id: 'd', state: 'done' } ) ), null,
		'nor is one already published' );
	assert.strictEqual(
		lib.notReadyReason( job( { id: 'e', state: 'stashed' } ) ), null,
		'nor one whose bytes are already on the server' );
	assert.ok( /on the way up/
		.test( lib.notReadyReason( job( { id: 'f', state: 'uploading' } ) ) || '' ),
		'a transfer in flight is not stuck, and saying nothing looked stuck' );
} );

t( 'the two readiness tests cannot drift apart again', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function eligible( job ) {' ),
		source.indexOf( 'function ready( job ) {' ) );
	assert.ok( /^\s*function eligible\( job \) \{\s*if \( notReadyReason\( job \) \)/
		.test( fn ),
		'eligible() has to ask it FIRST, or a reason can block with no words' );
	assert.ok( source.indexOf( 'var why = notReadyReason( job );' ) !== -1,
		'and the batch report has to ask the same question' );
	assert.ok( /report\.notReady/.test( source.slice(
		source.indexOf( 'function describeReport' ) ) ),
		'and then actually say the answer out loud' );
} );

t( 'a file whose language has no template waits, and goes once the code is changed',
	function () {
		// The queue's half of the language fix. eligible() works the hold out
		// from the description every time it is asked, so there is no flag to
		// clear when the code is put right, whichever way that happens.
		var cache = lib.templateExistsCache;
		function described( id, code, extra ) {
			var job = pumpFile( id, extra );
			job.meta.descriptions = [ { lang: code, text: 'a photograph' } ];
			return job;
		}
		function queue( jobs, paused ) {
			var state = pumpState( jobs, paused );
			state.missingLanguages = lib.missingLanguages;
			return state;
		}
		cache[ 'Es-419' ] = false;
		try {
			var held = described( 'one', 'es-419',
				{ state: PUMP_STATES.STASHED, filekey: 'k' } );
			assert.deepStrictEqual( runPump( queue( [ held ] ) ).published, [],
				'THE BUG: it was published, and its page showed only a red link' );
			// Sending ahead of time is not asked, so the bytes of a held file
			// still go up while its language is being put right.
			var early = described( 'two', 'es-419', { nameChecked: true } ),
				ahead = queue( [ early ], true );
			ahead.prestash = true;
			runPump( ahead );
			assert.strictEqual( early.state, PUMP_STATES.UPLOADING,
				'the bytes are sent ahead of time all the same' );
			held.meta.descriptions = [ { lang: 'es', text: 'a photograph' } ];
			assert.deepStrictEqual( runPump( queue( [ held ] ) ).published, [ 'one' ],
				'and once the code is changed it goes, with nothing else to clear' );
		} finally {
			delete cache[ 'Es-419' ];
		}

		// Commons is asked about the languages in the request that already
		// asks about the description template, so the answer is there for
		// files no language box ever touched. Run through the real
		// checkTemplatesExist, which follows redirects, so pt-br, which goes
		// to Pt, counts as a template.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var from = source.indexOf( '\tvar templateExistsCache = {};' ),
			to = source.indexOf( '\t/**\n\t * Template names starting with what has been typed' );
		assert.ok( from !== -1 && to > from, 'could not cut the template checks' );
		// A promise that answers at once, so the whole chain runs here.
		function settled( value ) {
			return { then: function ( ok ) {
				var next = ok ? ok( value ) : value;
				return next && typeof next.then === 'function' ? next : settled( next );
			} };
		}
		var titles = [],
			redrawn = [];
		var checks = new Function( 'lib', 'settled', 'titles', 'redrawn', [
			'var STATES = lib.STATES, templateFor = lib.templateFor,',
			'    hasDescription = lib.hasDescription,',
			// The licence is asked about in the same request.
			'    CUSTOM_LICENSE = lib.CUSTOM_LICENSE, customLicence = lib.customLicence,',
			'    licenseWikitext = lib.licenseWikitext,',
			'    descriptionWikitext = lib.descriptionWikitext,',
			'    rows = { a: { refreshStatus: function () { redrawn.push( "a" ); } } },',
			'    $ = { Deferred: function () { return { resolve: function ( v ) {',
			'        return { promise: function () { return settled( v ); } }; } }; } },',
			'    api = { get: function ( query ) {',
			'        titles.push( query.titles );',
			'        return settled( { query: {',
			'            redirects: [ { from: "Template:Pt-br", to: "Template:Pt" } ],',
			'            pages: [ { title: "Template:Information" }, { title: "Template:Es" },',
			'                { title: "Template:Es-419", missing: true },',
			'                { title: "Template:Pt" } ] } } ); } };',
			'function saveJob() {}',
			'function updateSummary() {}',
			'function pump() {}',
			source.slice( from, to ),
			'return { check: checkTemplates, missing: missingLanguages };'
		].join( '\n' ) )( lib, settled, titles, redrawn );
		// Its template was asked about before and is fine, so only the
		// answer about its languages can be what redraws the row.
		var restored = { id: 'a', state: 'new', templateMissing: false,
			meta: { template: 'Information',
				descriptions: [ { lang: 'es-419', text: 'Plaza Bolívar' },
					{ lang: 'pt-br', text: 'Praça Bolívar' } ] } };
		checks.check( [ restored ] );
		assert.deepStrictEqual( titles, [ 'Template:Information|Template:Es-419|' +
			'Template:Es|Template:Pt-br|Template:Pt' ],
		'one request, holding the template, the languages and their base codes' );
		assert.deepStrictEqual( { missing: checks.missing( restored.meta ), redrawn: redrawn },
			{ missing: [ 'es-419' ], redrawn: [ 'a' ] },
			'es-419 holds the file and its row says so, pt-br does not' );

		// Asked wherever a language can arrive without a box. A queue that
		// came back, a preset applied, and a copy, which can come from a page
		// on Commons.
		var boot = source.slice( source.indexOf( 'checkTitles( restored );' ),
			source.indexOf( 'checkTitles( restored );' ) + 600 );
		assert.ok( /checkTemplates\( restored \);/.test( boot ),
			'a queue that came back is asked about' );
		var apply = source.slice( source.indexOf( 'function applyPresetTo' ),
			source.indexOf( 'function presetNamed' ) );
		assert.ok( /checkTemplates\( targets \);/.test( apply ),
			'so is every file a preset is applied to' );
		var copied = { jobs: [
				{ id: 's', state: lib.STATES.STASHED, meta: { filename: 'S.jpg',
					description: 'Plaza', lang: 'es-419',
					descriptions: [ { lang: 'es-419', text: 'Plaza' } ] } },
				{ id: 't', state: lib.STATES.STASHED, meta: { filename: 'T.jpg',
					description: 'Otra', lang: 'es',
					descriptions: [ { lang: 'es', text: 'Otra' } ] } } ],
			ticks: [ 'descriptions' ] },
			panel = copyPanelHarness( copied ).panel;
		panel.down = copied.jobs[ 0 ];
		panel.run();
		assert.deepStrictEqual( copied.templatesAsked, [ [ copied.jobs[ 1 ] ] ],
			'and every file a copy wrote to' );

		// And a held file says why, on its row, in the bar when many share it,
		// and among the rows Publish takes the user to.
		var note = source.slice( source.indexOf( 'Row.prototype.refreshStatus = function' ),
			source.indexOf( 'Row.prototype.refreshTitle' ) );
		assert.ok( /missingLanguages\( job\.meta \)\.forEach\( function \( code \) \{\s*notes\.push\( languageTemplateProblem\( code \) \);/
			.test( note ), 'the row names the code and the one to use' );
		var cause = source.slice( source.indexOf( 'function causeOf' ),
			source.indexOf( 'function tallyCauses' ) );
		assert.ok( /missingLanguages\( job\.meta \)\.length \) \{\s*return \{ key: 'language'/
			.test( cause ), 'the bar groups them' );
		var why = source.slice( source.indexOf( 'function reportWhyNothingGoes' ),
			source.indexOf( 'dlg.clearButton = new' ) );
		assert.ok( /report\.missingLanguage \|\| \[\]/.test( why ),
			'and Publish marks them when nothing else can go' );
	} );

t( 'a file Commons refused ahead of time is not offered again for ever',
	function () {
		// Found by reading, not in use, and the worst of the batch. Sending the
		// bytes ahead of time is on by default. When it failed for a reason
		// sending it again cannot fix, prestashJob() put the job back to NEW
		// with no backoff to hold it, and then called pump() from the very
		// failure. stashEligible() said yes again at once, so the whole file
		// went at Commons again, and again, for a file Commons had just
		// refused. Nothing bounded it but the wiki's own rate limit.
		var held = pumpFile( 'one',
			{ prestashFailed: true, nameChecked: true } );
		// Paused on purpose: sending ahead of time does not wait for Publish,
		// so this is the loop on its own, with the publisher out of the way.
		var s = pumpState( [ held ], true );
		s.prestash = true;
		s = runPump( s );
		assert.strictEqual( s.jobs[ 0 ].state, PUMP_STATES.NEW,
			'THE BUG: the refused file was started again the moment it failed' );
		assert.strictEqual( s.running, 0, 'and it took a transport with it' );

		var fresh = pumpState( [ pumpFile( 'two', { nameChecked: true } ) ], true );
		fresh.prestash = true;
		fresh = runPump( fresh );
		assert.strictEqual( fresh.jobs[ 0 ].state, PUMP_STATES.UPLOADING,
			'a file that has NOT been refused still goes ahead of time, which ' +
			'is the whole point of the setting' );

		// The way back. Retry is a person saying "try this one", and it gives
		// the courtesy back rather than leaving it withdrawn for good.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var retry = source.slice( source.indexOf( "this.retry.on( 'click'" ),
			source.indexOf( 'this.force = new OO.ui.ButtonWidget' ) );
		assert.ok( /sendAgain\( job \)/.test( retry ),
			'Retry goes back into the queue through the one path that does it' );
		var again = source.slice( source.indexOf( '\tfunction sendAgain( job ) {' ),
			source.indexOf( '\tfunction eligible( job ) {' ) );
		assert.ok( /job\.prestashFailed = false/.test( again ),
			'and that path clears it, or the file is never sent early again' );
		assert.ok( /job\.prestashFailed = false/.test(
			source.slice( source.indexOf( 'job.ignorewarnings = false;' ) ) ),
			'and so does a rename, when the name was what Commons refused' );
	} );

t( 'a refusal already explained is not overwritten by its own code', function () {
	// fileForUpload() stops a photograph whose EXIF could not be rewritten and
	// says so in a sentence. The pre-stash failure handler then wrote
	// "exif-failed" over that sentence and put the row back to waiting, where
	// it was picked up and refused again.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'function prestashJob( job )' ),
		source.indexOf( 'function eligible( job ) {' ) );
	var guard = fn.indexOf( 'job.state === STATES.ERROR && job.error' ),
		clobber = fn.indexOf( 'job.error = uploadErrorText( code, result )' );
	assert.ok( guard !== -1 && guard < clobber,
		'the words already on the job win over the bare code' );
	assert.ok( /job\.prestashFailed = true;\s*job\.publishNow = false;\s*return;/.test( fn ),
		'and the file is not offered for sending ahead of time again, nor asked for' );
} );

ta( 'Retry on a file refused for its EXIF keeps the sentence that says why',
	function () {
		// Found 2026-10-16. A scan with no EXIF block was given coordinates, and
		// fileForUpload() refused it in a sentence that says to empty the
		// Location field. Retry sends a file through processJob(), whose
		// failure handler put "exif-failed" in place of that sentence, counted
		// an attempt and logged the API refusing a file it never saw. Every
		// Retry after that said only "exif-failed".
		var state = transferState(),
			h = transferHarness( state ),
			job = { id: 'scan', name: 'scan.jpg', state: 'new', attempts: 0,
				meta: { filename: 'Scan.jpg', description: 'x', location: '10.5 -66.9' } },
			jfif = [ 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00,
				1, 1, 0, 0, 1, 0, 1, 0, 0 ],
			said, pumped;
		state.jobs.push( job );
		state.blobs.scan = new NodeFile( [ jpegAround( new Uint8Array( jfif ) ) ],
			'scan.jpg', { type: 'image/jpeg', lastModified: 1 } );
		return h.ensureExif( [ job ] ).then( function () {
			assert.ok( h.exifCoordEdits( job ), 'the coordinates are to be written into it' );
			h.prestashJob( job );
			return eventually( h.idle, 'the refusal ahead of time' );
		} ).then( function () {
			said = job.error;
			assert.ok( /carries no EXIF block/.test( said ) && /Empty the Location/.test( said ),
				'it says why, and what to do about it' );
			pumped = state.pumps;
			h.sendAgain( job );
			h.processJob( job );
			// Idle again means its always() ran and gave the queue its slot back.
			return eventually( h.idle, 'the Retry' );
		} ).then( function () {
			assert.strictEqual( job.error, said, 'THE BUG: the row said only "exif-failed"' );
			assert.strictEqual( job.state, 'error', 'and it waits for the Location to change' );
			assert.strictEqual( job.attempts, 0, 'nothing was sent, so nothing was tried' );
			assert.ok( !state.log.some( function ( line ) {
				return /api refused/.test( line );
			} ), 'and the API refused nothing' );
			assert.strictEqual( state.sent.length, 0, 'not a byte left the browser' );
			assert.ok( state.pumps > pumped, 'and the queue was asked for the next file' );
			// Publish over a code an earlier failure left behind. A storage
			// failure that ran out of retries, then an edit, which clears the
			// sentence and not the code.
			job.state = 'new';
			job.error = null;
			job.errorCode = 'backend-fail-internal';
			h.processJob( job );
			return eventually( h.idle, 'the Publish' );
		} ).then( function () {
			assert.strictEqual( job.error, said, 'Publish keeps the sentence as well' );
			assert.strictEqual( job.errorCode, 'exif-failed',
				'the code that goes with the sentence is the one kept' );
			assert.ok( !lib.serverStopped( job ),
				'or Publish sends it again as a file Commons could not store' );
		} );
	} );

t( 'a finished batch leaves the queue waiting again', function () {
	// Reported from real use on 2026-09-04. A second batch on the same page,
	// without a reload, published each file the moment its description was
	// typed, and the only way to stop it was to press Pause. The whole promise
	// of the tool is that describing comes first and publishing is asked for.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var pump = source.slice( source.indexOf( 'function pump()' ),
		source.indexOf( 'function updateTitle' ) );
	assert.ok( /!paused && idle && !held && !waking && publishedSinceStart/.test( pump ),
		'it pauses only when the work has actually run out' );
	// `!held` joined it on 2026-09-28. `idle` had been widened to mean "nothing
	// this call could start", so that a queue waiting for an earlier file still
	// arms the wake timer, and that widening reached this line too and declared
	// a batch finished while it was holding a file. The two questions are not
	// the same one: nothing to start now, and nothing left to do.
	assert.ok( pump.indexOf( '!!held ||' ) < pump.indexOf( '!held &&' ),
		'idle counts a held queue in, and the finished test leaves it out' );
	// Asked of a FLAG, not of the list. A published file leaves the list a few
	// seconds after it lands, so a batch that tidied itself away before the
	// last file finished would have left the queue running, and the next
	// description typed on that page would have gone straight up. That is the
	// very defect this block exists to stop.
	var src2 = source.slice( source.indexOf( 'function setState' ),
		source.indexOf( 'function segmentsInHead' ) );
	assert.ok( /publishedSinceStart = true/.test( src2 ),
		'and only after something was published, so a queue that was started ' +
		'with nothing to do is not pushed back to paused' );
	assert.ok( /publishedSinceStart = false/.test( pump ),
		'and the flag is spent, or the next idle pump pauses again' );
	assert.ok( /paused = true;[\s\S]{0,400}updateSummary\(\)/.test( pump ),
		'the button has to go back to saying Publish' );
	// A backoff waiting to expire, or metadata still settling, is a batch in
	// the middle of itself and not a batch that has finished.
	assert.ok( pump.indexOf( 'var idle =' ) < pump.indexOf( '!paused && idle' ),
		'idle and waking are decided before either of them is used' );
	assert.ok( pump.indexOf( 'tidySoon()' ) !== -1 &&
		pump.indexOf( '!paused && idle' ) < pump.indexOf( 'tidySoon()' ),
	'and it pauses before the done rows are taken off, since taking them ' +
	'off first would leave nothing to prove the batch had run' );
} );

/**
 * The tab title through a batch. The real setState, updateTitle, the sweep and
 * the button the sweep presses, cut out of the source, with a clock that moves
 * when the test says so.
 */
function titleHarness( settings ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	function Button() {
		this.handlers = [];
	}
	Button.prototype.on = function ( event, fn ) {
		this.handlers.push( fn );
	};
	Button.prototype.emit = function () {
		var given = Array.prototype.slice.call( arguments, 1 );
		this.handlers.forEach( function ( fn ) {
			fn.apply( null, given );
		} );
	};
	var timers = [];
	var env = new Function( 'lib', 'settings', 'timers', 'Button', [
		'var STATES = lib.STATES, TIDY_MS = 4000, jobs = [], rows = {}, blobs = {},',
		'    tidyTimer = null, lastTicked = null, originalTitle = null,',
		'    publishedSinceStart = false, publishedThisRun = {},',
		'    document = { title: "Batch upload - Wikimedia Commons" },',
		'    URL = { revokeObjectURL: function () {} },',
		'    dialog = { clearButton: new Button() }, dlg = dialog;',
		'var setTimeout = function ( fn ) { timers.push( fn ); return timers.length; };',
		'function settingP18() { return false; }',
		'function deleteBytes() {}',
		'function deleteJob() {}',
		'function logHeader() {}',
		'function logEvent() {}',
		'function saveJob() {}',
		'function updateSummary() {}',
		cut( '\tfunction updateTitle() {', '\t/*\n\t * A written record of what the tool did.' ),
		cut( '\tfunction setState( job, state ) {',
			'\t/**\n\t * Which metadata blocks a JPEG head actually carries.' ),
		cut( '\tfunction tidySoon() {',
			'\t/**\n\t * Whether a published row is still being used to set P18' ),
		cut( "\t\tdlg.clearButton.on( 'click', function",
			'\t\tdlg.summary = new OO.ui.LabelWidget' ),
		'return { setState: setState, updateTitle: updateTitle,',
		'    add: function ( job ) { jobs.push( job ); },',
		'    title: function () { return document.title; } };'
	].join( '\n' ) )( lib, settings, timers, Button );
	// The sweeps that are due, run as the clock would run them.
	env.wait = function () {
		timers.splice( 0 ).forEach( function ( fn ) {
			fn();
		} );
	};
	// A batch of a hundred, described and waiting.
	env.files = [];
	for ( var i = 0; i < 100; i++ ) {
		env.files.push( { id: 'f' + i, state: lib.STATES.NEW,
			meta: { filename: 'F' + i + '.jpg' } } );
		env.add( env.files[ i ] );
	}
	// One file after another lands while the next is going up, each taken
	// off the list before the next one lands when tidying is on.
	env.land = function ( count ) {
		for ( var k = 0; k < count; k++ ) {
			env.setState( env.files[ k + 1 ], lib.STATES.UPLOADING );
			env.setState( env.files[ k ], lib.STATES.PUBLISHING );
			env.setState( env.files[ k ], lib.STATES.DONE );
			env.wait();
		}
	};
	return env;
}

t( 'the tab title counts what this run published, not the rows still listed', function () {
	// Found 2026-10-23. The title counted the published rows still on the
	// list, and a published file leaves the list a few seconds after it lands.
	// With the default settings a batch of a hundred read 1/100, 2/100, 1/98
	// and so on, and 2/72 after thirty files, for the whole of the run. The
	// title is how a batch is watched from another tab.
	var tidy = titleHarness( lib.parseSettings( '{}' ) );
	tidy.land( 30 );
	assert.strictEqual( tidy.title(), '30/100 uploaded - batch upload',
		'THE BUG: the files already taken off the list were forgotten' );

	// Tidying off, so the published rows stay listed. A row already published
	// on an earlier visit is not part of this run, and one published in it is
	// counted once, however often it is told so.
	var kept = titleHarness( lib.parseSettings( '{"tidyPublished":false}' ) );
	kept.add( { id: 'earlier', state: lib.STATES.DONE, meta: { filename: 'Earlier.jpg' } } );
	kept.land( 30 );
	assert.strictEqual( kept.title(), '30/100 uploaded - batch upload',
		'a published row still listed counts once, and an earlier one not at all' );
	kept.setState( kept.files[ 29 ], lib.STATES.DONE );
	assert.strictEqual( kept.title(), '30/100 uploaded - batch upload',
		'a file told twice that it is published is one file' );

	// And the count goes with the flag when the batch finishes, so a second
	// batch on the same page starts from nothing.
	var finished = runPump( {
		jobs: [ { id: 'f0', state: lib.STATES.DONE, meta: { filename: 'F0.jpg' } } ],
		paused: false, running: 0, STATES: lib.STATES, blobs: { f0: true },
		publishedThisRun: { f0: true }
	} );
	assert.deepStrictEqual( [ finished.paused, finished.publishedThisRun ], [ true, {} ],
		'a second batch on the same page would have started from the first one\'s count' );
} );

t( 'a button that says publish, publishes', function () {
	// "Publish anyway" and "Retry" only marked the file: pump() does nothing
	// while the queue is paused, so the user had to press Publish as well,
	// two steps for one decision.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var ready = source.slice( source.indexOf( 'function ready( job )' ),
		source.indexOf( 'function ready( job )' ) + 700 );
	assert.ok( /\( !paused \|\| job\.publishNow \) && eligible\( job \)/.test( ready ),
		'a file asked for by name goes, paused or not' );
	var proc = source.slice( source.indexOf( 'function processJob' ),
		source.indexOf( 'function uploadErrorText' ) );
	assert.ok( proc.length > 2000, 'the slice must still hold processJob' );
	assert.ok( /askedNow\[ job\.id \] = !!job\.publishNow;\s*if \( job\.publishNow \) \{\s*job\.publishNow = false/
		.test( proc ), 'one file, once: the flag must not keep letting it past a paused queue' );
	// But a refusal this code calls recoverable puts the job back to NEW and
	// expects the queue to pick it up again, and a waiting queue picks up
	// nothing that was not asked for. One flaky answer must not drop a file
	// out of a ticked group for good, and nor must the two ways the attempt
	// puts a file back to wait by itself, a restage and an edit not settled.
	assert.strictEqual( ( proc.match( /job\.publishNow = !!askedNow\[ job\.id \];/g ) ||
		[] ).length, 4, 'every path back to waiting gives the request back' );
	// Retry and Publish anyway ask through one function since 2026-10-17, which
	// asks only for a file that can go, and the ticked group asks for what its
	// plan lets go. Nothing else.
	assert.ok( ( source.match( /job\.publishNow = true/g ) || [] ).length === 2,
		'Retry, Publish anyway and the ticked group ask for it, and nothing else' );
	var asks = source.slice( source.indexOf( '\tfunction sendAgain( job ) {' ),
		source.indexOf( '\tfunction eligible( job ) {' ) );
	assert.ok( /function askIfItCanGo\( job \) \{\s*job\.publishNow = false;\s*if \( eligibleSoon\( job \) \) \{\s*job\.publishNow = true;/
		.test( asks ), 'the one place a file is asked for by name' );
} );

t( 'a button pressed for a file that cannot go yet leaves nothing standing', function () {
	// Found 2026-10-17. "Publish anyway" was pressed on a file whose name was
	// taken, before it had a description. Nothing could go, but the request
	// stood, and nothing took it back within the session. The file was then
	// renamed and described, and at the first pause in the typing it was
	// published with half a sentence on it, the queue waiting and Publish
	// never pressed. Retry did the same for a photograph refused for its
	// EXIF before anybody had described it.
	var taken = pumpFile( 'u', { state: PUMP_STATES.STASHED, filekey: 'k',
		nameTaken: true } );
	taken.meta.description = '';
	var live = runPump( pumpState( [ taken ], true ) );
	live.publishAnyway( taken );
	assert.deepStrictEqual( [ taken.publishNow, taken.ignorewarnings, taken.state ],
		[ false, true, PUMP_STATES.STASHED ], 'the answer is kept, nothing is asked for' );
	taken.nameTaken = false;             // renamed to a free name
	taken.meta.description = 'Bahnhof Wien Li';
	taken.editedAt = Date.now() - 5000;   // and a pause in the typing
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'THE BUG: it went up half typed, with the queue waiting' );

	var refused = pumpFile( 'v', { state: PUMP_STATES.ERROR, prestashFailed: true,
		error: 'This file carries no EXIF block', errorCode: 'exif-failed' } );
	refused.meta.description = '';
	live = runPump( pumpState( [ refused ], true ) );
	live.sendAgain( refused );
	assert.deepStrictEqual( [ refused.state, refused.prestashFailed, refused.error,
		refused.publishNow ], [ PUMP_STATES.NEW, false, null, false ],
	'Retry still puts it back in the queue, and only asks for a file that can go' );
	refused.meta.description = 'A station';
	refused.editedAt = Date.now() - 5000;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [], 'and the same file stays waiting' );

	// A request standing from before is taken back by a press that finds the
	// file cannot go, since the press is the newer answer.
	var stood = pumpFile( 's', { state: PUMP_STATES.ERROR, error: 'x', publishNow: true } );
	stood.meta.description = '';
	runPump( pumpState( [ stood ], true ) ).sendAgain( stood );
	assert.strictEqual( stood.publishNow, false );

	// What must not change. A file that can go goes on one press, past a
	// waiting queue, and one waiting only for a clock, here the settle window
	// after a copy, keeps the request until the clock lets it go.
	var copied = pumpFile( 'w', { state: PUMP_STATES.ERROR, error: 'storage',
		filekey: 'k2', editedAt: Date.now() } );
	live = runPump( pumpState( [ copied ], true ) );
	live.sendAgain( copied );
	assert.strictEqual( copied.publishNow, true, 'the settle window is only a wait' );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [] );
	copied.editedAt = Date.now() - 5000;
	live = runPump( live );
	assert.deepStrictEqual( [ live.published, live.paused ], [ [ 'w' ], true ] );

	// The buttons say why when they cannot, and a rename takes the request
	// back with the other answers about the old name.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /this\.retry\.on\( 'click', function \(\) \{\s*sendAgain\( job \);\s*if \( !job\.publishNow \) \{\s*notReadyYet\(\);/
		.test( source ), 'Retry' );
	assert.ok( /this\.force\.on\( 'click', function \(\) \{\s*publishAnyway\( job \);[\s\S]{0,120}if \( !job\.publishNow && !publishInFlight\( job \) \) \{\s*notReadyYet\(\);/
		.test( source ), 'Publish anyway, when it did not ask for the file' );
	// A row stopped on a decision by a version that left an old code beside
	// it is not a storage failure for Publish to send again.
	assert.strictEqual( lib.serverStopped( { state: lib.STATES.ERROR,
		error: 'Needs a decision, duplicate of Old.jpg', errorCode: 'http' } ), false );
	var rename = source.slice( source.indexOf( "if ( key === 'filename' ) {" ),
		source.indexOf( 'checkTitles( [ job ] );' ) );
	assert.ok( /if \( job\.ignorewarnings \) \{\s*job\.publishNow = false;\s*delete askedNow\[ job\.id \];\s*\}\s*job\.ignorewarnings = false;/
		.test( rename ), 'renaming withdraws the request that answered the old name, and only that' );
} );

t( 'the copy panel can be cleared in one press, without arming the renaming',
	function () {
		// RoyZuo, 2026-09-19: carrying ONE field across meant unticking nine
		// boxes one at a time. "Tick none" answers that, but it must walk the
		// field boxes only: nameSeries wears the same kind of box and renames
		// files, and toggle() deliberately ticks it when the selection holds
		// names Commons refuses.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var panel = source.slice( source.indexOf( 'function CopyPanel()' ),
			source.indexOf( 'function seriesBase' ) );
		assert.ok( /function tickEvery\( state \)[\s\S]{0,200}self\.checks\.forEach/
			.test( panel ), 'it walks the field boxes' );
		// Comments stripped, because the reason nameSeries is left alone is
		// written inside this very function and would satisfy a plain grep.
		var tick = panel.slice( panel.indexOf( 'function tickEvery' ) )
			.split( '\n' ).slice( 0, 12 ).map( function ( line ) {
				return line.replace( /\/\/.*$/, '' );
			} ).join( '\n' );
		assert.ok( !/nameSeries/.test( tick ),
			'and never the box that renames three hundred files' );
		// The way back is the shipped set, not every box: three of the
		// fourteen are off on purpose and one of them copies the whole page.
		assert.ok( /state === null \? !c\.field\.off : state/.test( tick ),
			'"the usual fields" restores what COPYABLE ships, nothing more' );
		assert.ok( !/tickAll/.test( panel ), 'and there is no tick everything' );
		assert.ok( /this\.tickUsual\.on\( 'click'/.test( panel ) &&
			/this\.tickNone\.on\( 'click'/.test( panel ),
			'both buttons are wired to it, not merely built' );
		assert.ok( /tickEvery\( null \)/.test( panel ) &&
			/tickEvery\( false \)/.test( panel ),
			'and wired to the two different answers' );
		assert.ok( panel.indexOf( 'this.$tick' ) !== -1 &&
			panel.indexOf( 'this.$tick,' ) !== -1,
			'the control is built and actually placed in the panel' );
		// The set that is left has to stand: his workflow is clear, tick one,
		// copy, and repeat it for the next small batch.
		var toggle = source.slice( source.indexOf( 'CopyPanel.prototype.toggle' ),
			source.indexOf( 'CopyPanel.prototype.loadExternal' ) );
		assert.ok( !/this\.checks/.test( toggle ),
			'reopening the panel must not tick the boxes again' );
	} );

t( 'the categories this batch already uses are offered back', function () {
	// The idea is User:RoyZuo/WizardCat.js, described on 2026-09-19: a category
	// input cannot be pasted into, so naming the same three people across a
	// shoot means typing each name again for every photograph.
	var list = [
		{ editedAt: 10, meta: { categories: [ 'Quebec City', 'Winter' ] } },
		{ editedAt: 30, meta: { categories: [ 'Maria Perez', 'Quebec City' ] } },
		{ editedAt: 20, meta: { categories: [ 'winter', 'Ice_sculptures' ] } },
		{ meta: { categories: [ 'Never edited' ] } },
		{ meta: {} }
	];
	assert.deepStrictEqual( lib.batchCategories( list ),
		[ 'Maria Perez', 'Quebec City', 'winter', 'Ice sculptures', 'Never edited' ],
		'most recently edited file first, each name once, undated last' );
	assert.deepStrictEqual( lib.batchCategories( list, 2 ),
		[ 'Maria Perez', 'Quebec City' ], 'and no more than asked for' );
	assert.deepStrictEqual( lib.batchCategories( [] ), [] );
	assert.deepStrictEqual( lib.batchCategories( null ), [] );
	// A preset page is edited by hand, and this runs inside the row being
	// drawn, so a categories value that is not a list must not throw.
	assert.deepStrictEqual( lib.batchCategories( [
		{ editedAt: 1, meta: { categories: 'Rivers' } },
		{ editedAt: 2, meta: null },
		{ editedAt: 3 },
		{ editedAt: 4, meta: { categories: [ 'Ok' ] } }
	] ), [ 'Ok' ] );
	// Underscores and a lower-case first letter are the same title to
	// MediaWiki, so they must not be two buttons.
	assert.deepStrictEqual( lib.batchCategories( [
		{ editedAt: 2, meta: { categories: [ 'Flowers by X' ] } },
		{ editedAt: 1, meta: { categories: [ 'flowers_by_X', '  ' ] } }
	] ), [ 'Flowers by X' ] );
} );

t( 'the reuse strip is drawn, kept current and switchable off', function () {
	// The pure helper is tested above. Everything that puts it on screen was
	// not, so the whole feature could be turned into a no-op with the suite
	// green: the render, the debounced refresh, and the setting.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var render = source.slice( source.indexOf( 'Row.prototype.renderCategoriesUsed' ),
		source.indexOf( 'Row.prototype.addCategory' ) );
	assert.ok( render.length > 500, 'the slice must still hold the method' );
	assert.ok( /\$\( '<button>' \)[\s\S]{0,200}cbu-cat-chip/.test( render ),
		'a chip per category' );
	assert.ok( /row\.addCategory\( name \)/.test( render ),
		'and pressing one puts it on this file' );
	// Bounded. Appending only would have grown the strip to every category the
	// batch ever used, each stuck with the tooltip it had when it left.
	assert.ok( /if \( !live\[ key \] \)[\s\S]{0,120}\.remove\(\)[\s\S]{0,60}delete drawn\[ key \]/
		.test( render ),
		'a name no file carries any more is taken out, which is what holds ' +
		'the strip to CATS_USED_MAX' );
	assert.ok( /settings\.reuseCategories !== false/.test( render ),
		'and the setting decides whether it is shown at all' );

	// The refresh has to be debounced AND has to be the only thing that works
	// the list out, or one press of "Expand selected" over three hundred rows
	// runs three hundred full passes over the queue for one unchanging answer.
	var refresh = source.slice( source.indexOf( 'function refreshCategoriesUsed' ),
		source.indexOf( 'function refreshCategoriesUsed' ) + 700 );
	assert.ok( /clearTimeout\( catsUsedTimer \)[\s\S]{0,120}setTimeout/.test( refresh ),
		'debounced' );
	assert.ok( /catsUsedList = batchCategories\( jobs, CATS_USED_MAX \)/.test( refresh ),
		'worked out once per burst' );
	assert.strictEqual(
		( source.match( /batchCategories\( jobs, CATS_USED_MAX \)/g ) || [] ).length, 1,
		'and worked out in exactly one place' );

	// Every path that changes a file's categories without going through the
	// row's own change handler has to say so, or the strip goes stale on the
	// operations that spread categories across a batch.
	[ 'function applyCopiedMeta', 'function applyPresetTo', 'function removeJobs' ]
		.forEach( function ( name ) {
			var fn = source.slice( source.indexOf( name ),
				source.indexOf( name ) + 4000 );
			assert.ok( /refreshCategoriesUsed\(\)/.test( fn ),
				name + ' has to refresh the strip: syncForm and rebuildForm ' +
				'write the widget under the syncing guard, so onChange never ' +
				'fires for them' );
		} );
	var change = source.slice( source.indexOf( "if ( key === 'categories' )" ),
		source.indexOf( "if ( key === 'categories' )" ) + 200 );
	assert.ok( /refreshCategoriesUsed\(\)/.test( change ),
		'and so does typing one in' );
} );

t( 'a category put in by clicking is written once, not through the widget',
	function () {
		// setValue on a TagMultiselectWidget CLEARS its items before adding
		// them back, and every step emits 'change'. Letting the ordinary
		// handler do the writing would therefore store an empty category list
		// on the file and save it, with the real one arriving a tick later: a
		// reload inside that window publishes a file with no categories at all.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var add = source.slice( source.indexOf( 'Row.prototype.addCategory = function' ),
			source.indexOf( 'Row.prototype.addCategory = function' ) + 1200 );
		assert.ok( add.length > 200, 'the method must still be there to read' );
		assert.ok( /this\.syncing = true;[\s\S]{0,200}this\.fCats\.setValue/.test( add ),
			'the programmatic write is guarded' );
		assert.ok( /finally \{[\s\S]{0,60}this\.syncing = false/.test( add ),
			'and the guard is released even if the widget throws' );
		assert.ok( /job\.meta\.categories = this\.fCats\.getValue\(\)/.test( add ),
			'the model is written by hand, once' );
		assert.ok( /if \( already \) \{[\s\S]{0,40}return;/.test( add ),
			'and a category already there is not added twice' );
		assert.ok( /templateKey\( have \) === key/.test( add ),
			'compared the way MediaWiki compares a title, not by string' );
	} );

t( 'a photograph edited while it is going up is sent again', function () {
	// Pre-stash starts the moment a file is added, so the ordinary case is
	// typing coordinates into a row whose bytes are already on their way.
	// syncExifCoords dropped the filekey to force a resend, and the transfer's
	// own success handler then wrote the filekey of the OLD bytes straight
	// back over it. The photograph was published carrying EXIF that disagreed
	// with its own file page, and nothing said so.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var sync = source.slice( source.indexOf( 'function syncExifCoords' ),
		source.indexOf( 'var nearbyCache' ) );
	assert.ok( /job\.bytesGeneration = \( job\.bytesGeneration \|\| 0 \) \+ 1/.test( sync ),
		'an edit to the photograph itself counts the bytes on' );
	// Both transports have to read it back before they trust what they sent.
	[ [ 'function processJob', 'function uploadErrorText' ],
		[ 'function prestashJob', 'function notReadyReason' ]
	].forEach( function ( span ) {
		var fn = source.slice( source.indexOf( span[ 0 ] ), source.indexOf( span[ 1 ] ) );
		assert.ok( /var sentGeneration = job\.bytesGeneration \|\| 0/.test( fn ),
			span[ 0 ] + ' records which bytes it is sending' );
		assert.ok( /\( job\.bytesGeneration \|\| 0 \) !== sentGeneration[\s\S]{0,200}job\.filekey = null/
			.test( fn ),
		span[ 0 ] + ' throws the filekey away when they are no longer current' );
	} );
	// And the restage is not reported as a failure of the file.
	var fail = source.slice( source.indexOf( "code === 'warnings' || code === 'cancelled'" ),
		source.indexOf( "code === 'warnings' || code === 'cancelled'" ) + 200 );
	assert.ok( /code === 'restaged'/.test( fail ),
		'sending it again is not an error to show on the row' );
} );

t( 'a file asked for by name and sent again for a new Location is still asked for',
	function () {
		// Found 2026-10-23. With the queue waiting, a file was ticked and
		// "Publish the ticked files" pressed, and processJob began sending its
		// bytes. Its Location was corrected meanwhile, which rewrites the
		// photograph, so when the old bytes landed the file was put back to be
		// sent again, without the request it had been sent with. A waiting
		// queue sends only what is asked for. The file went up ahead of time,
		// sat on the server for good, and the ticked files below it went first.
		var landing = fakeDeferred(), sent = [],
			h = processHarness( {
				stash: function () {
					return landing.promise( { abort: function () {} } );
				},
				publish: function ( job ) {
					sent.push( job.id );
					return fakeDeferred().resolve( { upload: { result: 'Success' } } ).promise();
				}
			} ),
			job = pumpFile( 'f3', { attempts: 0, publishNow: true } );
		h.processJob( job );
		job.bytesGeneration = 1;              // what syncExifCoords does for a Location
		landing.resolve( { filekey: 'old', warnings: null } );
		assert.deepStrictEqual( [ sent, job.state, job.filekey, job.attempts, job.publishNow ],
			[ [], 'new', null, 0, true ],
		'THE BUG: the old bytes are rightly not published, but the request was dropped' );
		// So the waiting queue sends it again, with the new bytes.
		assert.deepStrictEqual( runPump( pumpState( [ job ], true ) ).published, [ 'f3' ],
			'and it goes with the queue still waiting' );
	} );

t( 'the rename panel promises what it will actually do', function () {
	// The selection was captured when the panel opened, while the panel sits
	// above the list and leaves every checkbox usable, and only the apply
	// handler re-read it. Ticking three more files while the pattern was being
	// typed left a heading and a button saying four when seven were renamed.
	// The preview was worse than the count: the number of files is also the
	// width of the zero padding, so it promised Quebec 01.jpg and delivered
	// Quebec 001.jpg.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var panel = source.slice( source.indexOf( "dlg.renameButton.on( 'click'" ),
		source.indexOf( 'dlg.onlyProblems = new' ) );
	assert.ok( panel.length > 800, 'the slice must still hold the panel' );
	assert.ok( !/var picked = writableSelection\(\);\s*\n\s*dlg\.\$rename/.test( panel ),
		'nothing is captured when the panel opens' );
	assert.ok( /function refresh\(\) \{[\s\S]{0,400}var picked = writableSelection\(\)/
		.test( panel ),
	'the heading, the label and the preview all read it as it stands' );
	// A published file keeps the title it went up with, so counting it in
	// spent one of the numbers on a file that never took it.
	assert.ok( /picked = writableSelection\(\)/.test(
		panel.slice( panel.indexOf( "apply.on( 'click'" ) ) ),
	'and the rename itself leaves the published ones out' );
	assert.ok( /Published files keep the /.test( panel ) &&
		/Every ticked file is already published/.test( panel ),
	'saying so when any are left out, and when all of them are' );
	assert.ok( /heading\.text\(/.test( panel ) && /apply\.setLabel\(/.test( panel ) &&
		/sample\.setLabel\(/.test( panel ),
	'and refresh drives all three' );
	assert.ok( /dlg\.refreshRename = refresh/.test( panel ),
		'a tick has to reach it, and updateSummary is where every tick lands' );
	var sum = source.slice( source.indexOf( 'if ( dialog.renameButton )' ),
		source.indexOf( 'if ( dialog.renameButton )' ) + 500 );
	assert.ok( /dialog\.refreshRename && dialog\.\$rename\.is\( ':visible' \)/.test( sum ) );

	// And it renames through numberNames(), which is where a rename forgets
	// what Commons said about the OLD name. This panel had a loop of its own
	// and quietly skipped that, so a file renamed from here kept "Name already
	// taken on Commons" about a title it no longer had.
	assert.ok( /numberNames\( picked, pattern \)/.test( panel ),
		'one renaming path, not two' );
	assert.ok( !/job\.meta\.filename = nameFromPattern/.test( panel ),
		'no second loop that can drift from it' );
} );

t( 'an underscore in a blacklist rule means a space too', function () {
	// Measured against the live blacklist on 2026-09-20 by asking Commons
	// about the same titles with action=titleblacklist. Four rules were
	// refused by the wiki and waved through here, and the API named them:
	// File:WIN_\d{8}, File:WhatsApp[_\-]?Image, File:LRM_EXPORT and
	// File:WhatsApp[_\-]Video. That is a Windows camera roll, a WhatsApp
	// export and a Lightroom mobile export transferred in full before the
	// server refused them, which is the exact thing this check exists to stop.
	//
	// A title holds no real difference between an underscore and a space, so
	// the blacklist is written with whichever the reported file used, and
	// MediaWiki matches both. This code compared against the title normalised
	// to spaces and left the rule's underscore alone.
	assert.strictEqual( lib.underscoreMeansSpace( 'File:WIN_\\d{8}\\b.*\\.JPG' ),
		'File:WIN[ _]\\d{8}\\b.*\\.JPG' );
	// Inside a character class the space JOINS the underscore rather than
	// replacing it, or [_\-] would become [[ _]\-] and stop compiling.
	assert.strictEqual( lib.underscoreMeansSpace( 'File:WhatsApp[_\\-]?Image\\b.+' ),
		'File:WhatsApp[ _\\-]?Image\\b.+' );
	assert.strictEqual( lib.underscoreMeansSpace( '[_\\-]' ), '[ _\\-]' );
	// An escaped character is carried across whole, so \\_ is not rewritten.
	assert.strictEqual( lib.underscoreMeansSpace( 'a\\_b' ), 'a\\_b' );
	assert.strictEqual( lib.underscoreMeansSpace( 'no underscores here' ),
		'no underscores here' );

	// End to end, through the real compiler and matcher.
	var rules = lib.parseTitleBlacklist( [
		' File:WIN_\\d{8}\\b.*\\.JPG <reupload|errmsg=titleblacklist-custom-filename>',
		' File:WhatsApp[_\\-]?Image\\b.+ <reupload|errmsg=titleblacklist-custom-filename>',
		' File:LRM_EXPORT\\b.+ <reupload|errmsg=titleblacklist-custom-filename>'
	].join( '\n' ) );
	[ 'WIN_20150406_172511.JPG', 'WIN 20150406 172511.JPG',
		'WhatsApp_Image_2016-09-28_at_10.00.00.jpeg',
		'WhatsApp Image 2016-09-28 at 10.00.00.jpeg',
		'WhatsApp-Image-2016-09-28.jpeg',
		'LRM_EXPORT_20180501_230145.jpg', 'LRM EXPORT 20180501 230145.jpg'
	].forEach( function ( name ) {
		assert.ok( lib.blacklistedName( name, rules ),
			'Commons refuses this one: ' + name );
	} );
	// And nothing else starts being refused. These are real titles, his own
	// and the community's, checked against the wiki the same day.
	[ 'CT scan of the paranasal sinuses 080.jpg',
		'Musee des Ursulines de Quebec.jpg', 'Foto de la plaza mayor.jpg',
		'New York skyline at dusk.jpg', 'Chateau Frontenac in winter 2026.jpg'
	].forEach( function ( name ) {
		assert.ok( !lib.blacklistedName( name, rules ),
			'Commons accepts this one: ' + name );
	} );
} );

t( 'a rename forgets every verdict about the old name', function () {
	// Reported 2026-09-20 with a batch of CT scans. The files were added as
	// 0041.jpg and friends, renamed from a pattern to "CT scan of the
	// paranasal sinuses 080.jpg", and two rows went on saying "Name already
	// taken on Commons". No such title existed. What existed was File:0041.jpg
	// and File:0459.jpg, the names those two files had BEFORE the rename.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var forget = source.slice( source.indexOf( 'function forgetNameVerdicts' ),
		source.indexOf( 'function checkTitles' ) );
	[ 'nameTaken', 'takenVersion', 'nameClash', 'nameProblem', 'deletedBefore',
		'nameChecked' ].forEach( function ( key ) {
		assert.ok( new RegExp( 'job\\.' + key + ' = ' ).test( forget ),
			key + ' is a statement about a title, so it goes with the title' );
	} );
	// Both ways of changing a name have to call it.
	var number = source.slice( source.indexOf( 'function numberNames' ),
		source.indexOf( 'function numberNames' ) + 900 );
	assert.ok( /forgetNameVerdicts\( job \)/.test( number ),
		'renaming a group from a pattern' );
	// The whole branch, up to the check it ends with, not a count of
	// characters that every comment added to it eats into.
	var typed = source.slice( source.indexOf( "if ( key === 'filename' )" ),
		source.indexOf( 'checkTitles( [ job ] );', source.indexOf( "if ( key === 'filename' )" ) ) );
	assert.ok( /forgetNameVerdicts\( job \)/.test( typed ),
		'and typing one by hand' );

	// A late answer may not be filed against a name the job no longer has,
	// which is the other half of the same report: the check is asynchronous
	// and a batch is usually renamed while one is still in flight.
	var check = source.slice( source.indexOf( 'function checkTitles' ),
		source.indexOf( 'function settingsPage' ) );
	assert.ok( /var asking = chunk\.map/.test( check ),
		'the titles are remembered as they were asked' );
	assert.ok( /if \( 'File:' \+ job\.meta\.filename !== asked \)[\s\S]{0,80}return;/
		.test( check ), 'and an answer about another name is dropped' );
	// The courtesy question about a deleted past is asked once per TITLE, not
	// once per opening of the queue. One request per file, in a queue of its
	// own, is minutes of traffic for a restored batch and a redrawn row every
	// time one lands.
	assert.ok( /job\.deletedFor !== job\.meta\.filename/.test( check ),
		'an answer already held about this very name is not asked for again' );
	assert.ok( /job\.deletedFor = asked/.test( check ),
		'and the answer records which name it is about' );
	assert.ok( /if \( asked !== job\.meta\.filename \)[\s\S]{0,60}return;/.test( check ),
		'a late answer about an old name is dropped here too' );
	assert.ok( /job\.deletedFor = ''/.test( forget ),
		'and a rename makes it ask about the new name' );

	// And one failed chunk must not take the rest of the batch with it.
	assert.ok( /could not ask about these names/.test( check ),
		'a failure is reported and the chain carries on' );

	// The queue that comes back after a reload has to be asked again, or a
	// verdict written before a rename survives the rename AND the reload.
	// Nothing re-checked a restored queue at all, which is why a refresh did
	// not clear the five rows in the report.
	// To the end of the file: everything after this point IS the boot, and
	// attachToUploadWizard is defined above it, not below.
	var boot = source.slice( source.indexOf( 'jobs = stored;' ) );
	assert.ok( boot.length > 1000, 'the slice must still hold the boot' );
	assert.ok( /checkTitles\( restored \)/.test( boot ),
		'every restored file is asked about again' );
	// But NOT by forgetting first. Nothing about these names has changed and
	// checkTitles overwrites the answer anyway, while clearing them made a
	// hundred and fifty rows redraw one at a time as the answers trickled in,
	// which drags everything below down the screen for a minute.
	assert.ok( !/restored\.forEach\( forgetNameVerdicts \)/.test( boot ),
		'a reload is not a rename' );
	assert.ok( /job\.state !== STATES\.DONE && !job\.cancelled && job\.meta\.filename/
		.test( boot ),
	'except the ones there is nothing left to ask about' );
	assert.ok( boot.indexOf( 'checkTitles( restored )' ) <
		boot.indexOf( 'return restoreBytes()' ),
	'and asked before the bytes come back, since it gates the pre-stash' );
	// And whether the login is still good, once, before anything is sent. A
	// session that has quietly expired used to be found out one file at a
	// time by the transport, so the answer arrived as a hundred and forty
	// identical messages instead of one.
	assert.ok( /meta: 'userinfo'/.test( boot ) &&
		/who !== mw\.config\.get\( 'wgUserName' \)[\s\S]{0,120}sessionDied\( null \)/
			.test( boot ),
	'the login is checked once at the door' );
} );

t( 'a pattern keeps its number, and does not keep its extension', function () {
	// Typing the extension into the pattern is the obvious thing to do, and it
	// published "Musee 01.jpg.jpg", or "Musee.JPG 005.jpg" when the number
	// went at the end. Each file keeps its OWN extension, which is why the
	// pattern does not carry one: a batch is often photographs with one video.
	assert.strictEqual( lib.nameFromPattern( 'Musee #.jpg', 0, 10, 'jpg' ),
		'Musee 01.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Musee.JPG', 0, 10, 'png' ),
		'Musee 01.png', 'and the file\'s own extension wins' );
	// Only two to four letters count as one, so a real title survives.
	assert.strictEqual( lib.nameFromPattern( 'Paris. 2019', 0, 10, 'jpg' ),
		'Paris. 2019 01.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'U.S.A', 0, 10, 'jpg' ), 'U.S.A 01.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Foo.2019', 0, 10, 'jpg' ),
		'Foo.2019 01.jpg', 'digits are not an extension' );

	// sanitizeTitle cuts a long name at 200 characters from the left, so a
	// long pattern used to lose the number itself and a hundred ticked files
	// came out with one identical name. The counter is fitted first now and
	// the typed part is shortened around it.
	var long = new Array( 250 ).join( 'a' );
	[ long + ' #', long ].forEach( function ( pattern ) {
		var first = lib.nameFromPattern( pattern, 0, 100, 'jpg' ),
			later = lib.nameFromPattern( pattern, 41, 100, 'jpg' );
		assert.notStrictEqual( first, later, 'two files, two names: ' + pattern );
		assert.ok( /001\.jpg$/.test( first ) && /042\.jpg$/.test( later ),
			'and the number is what survived: ' + first.slice( -10 ) );
	} );
	// The ordinary cases are untouched, including a # in the middle.
	assert.strictEqual( lib.nameFromPattern( 'Museo # de Caracas', 2, 10, 'jpg' ),
		'Museo 03 de Caracas.jpg' );
	assert.strictEqual( lib.nameFromPattern( 'Musee', 4, 120, 'jpg' ), 'Musee 005.jpg' );
} );

t( 'files added to a batch land at the end of it', function () {
	// appendRow takes an index INTO jobs and inserts the new row before the
	// one after it, which is how restoring a removed file puts it back where
	// it was. Passing it straight to fresh.forEach handed it the index within
	// `fresh` instead, so adding ten files to a batch of three hundred
	// inserted them before jobs 1 to 10. Everything else works by position: a
	// shift-click range, copying to the files below, and numbering from a
	// pattern.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( !/fresh\.forEach\( appendRow \)/.test( source ),
		'the index of a new file in `fresh` is not its index in `jobs`' );
	assert.ok( /fresh\.forEach\( function \( job \) \{\s*appendRow\( job \);/.test( source ),
		'a new file is appended, with no index at all' );
	// And the one place that DOES pass an index still does, because putting a
	// restored file back where it was is the reason the parameter exists.
	var restore = source.slice( source.indexOf( 'function restoreRemoved' ),
		source.indexOf( 'function removeJobs' ) );
	assert.ok( /appendRow\( job, at \)/.test( restore ),
		'an undo still puts the file back in its own place' );
} );

t( 'the ticked files go together, and only them', function () {
	// RoyZuo, 2026-09-19: queue A B C D E, small batch C D. He describes C,
	// copies it down over C D E on purpose, and wants C and D published before
	// he corrects E. "it seems i cannot choose which files in the queue to
	// upload. i cannot only upload CD when i've described CDE."
	var live = pumpState( [ pumpFile( 'a' ), pumpFile( 'b' ), pumpFile( 'c' ),
		pumpFile( 'd' ), pumpFile( 'e' ) ], true );
	live.jobs[ 2 ].publishNow = true;
	live.jobs[ 3 ].publishNow = true;
	live = runPump( live );
	// One at a time since 2026-09-28, because the files are published in the
	// order they are listed. C is the ticked file nearest the top, so C goes
	// and D waits for it. A, B and E were never asked for and are stepped over.
	assert.deepStrictEqual( live.published, [ 'c' ], 'the first ticked one' );
	assert.strictEqual( live.paused, true, 'and the queue is still waiting' );

	live.running = 0;
	live.jobs[ 2 ].state = PUMP_STATES.DONE;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'd' ],
		'and D follows once C has landed' );

	// And nothing carries on afterwards. The two that went are put back to
	// NEW by hand, which is where a recoverable refusal leaves a file, so the
	// ONLY thing that can stop them going again is that processJob spent the
	// flag on the way in. Leaving them in the state the transport put them in
	// would have proved nothing: eligible() refuses a publishing file anyway.
	live.running = 0;
	live.jobs[ 2 ].state = PUMP_STATES.NEW;
	live.jobs[ 3 ].state = PUMP_STATES.NEW;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'the flag is spent on the way in, and A, B and E were never asked for' );
	// The control, so this is a test of the flag and not of the state: asking
	// for one of them again sends it again.
	live.jobs[ 3 ].publishNow = true;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'd' ] );
} );

t( 'the batch is published in the order it is listed', function () {
	// Reported 2026-09-28 by somebody photographing a railway: "the file
	// '1220 Wien, OeBB CityShuttle 2023-12-14.jpg' was published after
	// '1230 Wien, Bahnhof Wien Liesing 2023-12-15.jpg', which I usually try to
	// avoid". Three transports published three files at once, so the order
	// they landed in was the order the answers came back, and the order they
	// land in is the order they appear in his upload feed for good.
	var live = pumpState( [ pumpFile( 'one' ), pumpFile( 'two' ),
		pumpFile( 'three' ) ] );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'one' ],
		'THE REPORT: one at a time, from the top, not three at once' );

	// The one below does not move while the one above is still going.
	live.running = 1;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'and nothing overtakes a file whose publish is still out' );

	live.jobs[ 0 ].state = PUMP_STATES.DONE;
	live.running = 0;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'two' ], 'then the second' );

	live.jobs[ 1 ].state = PUMP_STATES.DONE;
	live.running = 0;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'three' ], 'then the third' );
} );

t( 'a file still being described is not overtaken by the one below it', function () {
	// The way the report actually happens. Both files are described, but the
	// first was edited a moment ago and is inside the settle window, so it is
	// not ready YET. Asking `ready` alone, the second file went instead and
	// landed first, which is the out-of-order pair he showed.
	var live = pumpState( [ pumpFile( 'first', { editedAt: Date.now() } ),
		pumpFile( 'second' ) ] );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'the second waits for the first to settle rather than going ahead' );
	assert.strictEqual( live.woken, true,
		'and the queue asks to be woken, or the batch stops dead' );
	assert.strictEqual( live.paused, false,
		'a queue with work it cannot start yet has not finished' );
	// A queue where nothing at all is moving is the one that looks broken, so
	// this case, and only this case, says which file it is waiting for. Once:
	// pump runs on every keystroke and a three-minute backoff would otherwise
	// fill the log somebody pastes into a report.
	var said = live.log.filter( function ( line ) {
		return /published in order/.test( line );
	} );
	assert.strictEqual( said.length, 1, 'it says which file, once' );
	live = runPump( live );
	assert.strictEqual( live.log.filter( function ( line ) {
		return /published in order/.test( line );
	} ).length, 1, 'and not again on the next keystroke' );

	// A second and a half later, in the order it was listed.
	live.jobs[ 0 ].editedAt = Date.now() - 5000;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'first' ] );
} );

t( 'a queue holding a file has not finished, whatever the clocks say', function () {
	// The defect this shipped with, found by a reviewer running the real pump.
	// A publish whose connection dies has its transport released by
	// processJob's always() while the row is still PUBLISHING, and goingUp()
	// holds the queue on it until alreadyPublished() says whether it landed.
	// So `running` is 0, no clock is set, `idle` is true because nothing can
	// start, and the end-of-batch block announced "Batch finished", paused
	// itself, and left the rest of the batch on the server: the check's own
	// pump() then found a paused queue and started nothing. It is the steady
	// state of the second half of every ordered batch, one rate limit away.
	var live = pumpState( [
		pumpFile( 'landed', { state: PUMP_STATES.DONE } ),
		pumpFile( 'asking', { state: PUMP_STATES.PUBLISHING, filekey: 'k' } ),
		pumpFile( 'next', { state: PUMP_STATES.STASHED, filekey: 'k2' } ),
		pumpFile( 'after', { state: PUMP_STATES.STASHED, filekey: 'k3' } )
	] );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'nothing overtakes the file whose fate is unknown' );
	assert.strictEqual( live.paused, false,
		'THE BUG: the batch is not finished, two files have not gone' );
	assert.deepStrictEqual( live.notices, [],
		'and it does not announce that it is' );

	// And it really does carry on once the answer arrives.
	live.jobs[ 1 ].state = PUMP_STATES.DONE;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'next' ] );
} );

t( 'the last file of a batch is not given up on while Commons is asked about it',
	function () {
		// Found 2026-10-17. The case above needs a file waiting behind the one
		// whose publish lost its connection, and the last file of a batch has
		// none. So the pump that processJob's always() runs, while Commons was
		// still being asked whether that file landed, found nothing running,
		// nothing ready and no clock set, said "Batch finished" and paused. The
		// answer was no, the file went back to waiting with a backoff, and
		// since it had not been asked for by name nothing sent it again.
		var asking = pumpFile( 'last', { state: PUMP_STATES.PUBLISHING, filekey: 'k' } ),
			live = pumpState( [ pumpFile( 'first', { state: PUMP_STATES.DONE } ), asking ] );
		live = runPump( live );
		assert.strictEqual( live.paused, false,
			'THE BUG: the batch is not finished while its last file is in doubt' );
		assert.deepStrictEqual( live.notices, [], 'and it does not say that it is' );
		assert.strictEqual( live.woken, false,
			'and no timer is armed for it, the answer pumps when it comes' );

		// Not landed, so back to the server with a backoff, as alreadyPublished
		// answers for a file that was not asked for by name.
		asking.state = PUMP_STATES.STASHED;
		asking.retryAt = Date.now() + 5000;
		asking.publishNow = false;
		live = runPump( live );
		assert.deepStrictEqual( [ live.published, live.paused, live.woken ],
			[ [], false, true ], 'it waits out the backoff, and the queue wakes for it' );
		asking.retryAt = Date.now() - 1;
		live = runPump( live );
		assert.deepStrictEqual( live.published, [ 'last' ], 'and then it is sent again' );

		// Landed, and only then is the batch finished.
		asking.state = PUMP_STATES.DONE;
		live.running = 0;
		live = runPump( live );
		assert.strictEqual( live.paused, true, 'the pause the batch is owed still comes' );
		assert.strictEqual( live.notices.length, 1 );
	} );

t( 'the row that is holding the queue says so, and only that row', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	// The log is off by default, so a queue waiting out a three-minute backoff
	// with every row saying "not sent yet" reads as a tool that has hung.
	var status = source.slice( source.indexOf( 'Row.prototype.refreshStatus' ),
		source.indexOf( 'Row.prototype.refreshTitle' ) );
	assert.ok( /heldForOrder === job\.id/.test( status ),
		'the note goes on the file the queue is waiting for' );
	assert.ok( /job\.retryAt && job\.retryAt > Date\.now\(\)/.test( status ),
		'and that file says it will be tried again, which no row used to' );
	// Both rows are redrawn when it moves, or the file that HAD the queue
	// would go on claiming it.
	var pump = source.slice( source.indexOf( 'function pump()' ),
		source.indexOf( 'function updateTitle' ) );
	assert.ok( /\[ wasHeld, heldForOrder \]\.forEach/.test( pump ),
		'the row that stops holding the queue stops saying it does' );
} );

t( 'one publish at a time, wherever in the list the other one sits', function () {
	// The gate shipped looking only UPWARDS, which does not serialise anything.
	// Found by a reviewer running the reporter's own workflow: his top file had
	// no description yet, so it was rightly stepped over and the one below went;
	// he then finished describing it, it looked up, found nothing pending above
	// it and published alongside. Two publish calls out together is precisely
	// the state where which file lands first is which answer comes back first.
	var live = pumpState( [
		pumpFile( 'top', { meta: { filename: 'top.jpg', licence: 'cc' } } ),
		pumpFile( 'bottom' )
	] );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'bottom' ],
		'an undescribed file is stepped over, as it must be' );

	live.jobs[ 0 ].meta.description = 'described at last';
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'THE BUG: it must wait for the one below to land, not go alongside' );
	assert.strictEqual( live.running, 1, 'one transport, one publish' );

	// And with no timing luck at all: two presses of "Publish anyway", bottom
	// row first.
	var asked = pumpState( [ pumpFile( 'one' ), pumpFile( 'two' ),
		pumpFile( 'three' ) ], true );
	asked.jobs[ 2 ].publishNow = true;
	asked = runPump( asked );
	assert.deepStrictEqual( asked.published, [ 'three' ] );
	asked.jobs[ 0 ].publishNow = true;
	asked = runPump( asked );
	assert.deepStrictEqual( asked.published, [],
		'and the file asked for second waits for the first to land' );
} );

t( 'a publish in flight holds the queue even when its own row could not go', function () {
	// The branch that tells a file being SENT AHEAD OF TIME apart from one being
	// PUBLISHED. A reviewer proved it untested: inverting `!prestashing[id]`
	// left the whole suite green, because in every state the old tests used, the
	// fall-through to ready() happened to give the same answer as the early
	// return. This is the state that separates them: the publish is out,
	// processJob has already spent publishNow, and the queue was paused a moment
	// later, so the row itself is no longer eligible for anything.
	var live = pumpState( [
		pumpFile( 'sending', { state: PUMP_STATES.UPLOADING, publishNow: false } ),
		pumpFile( 'ticked', { publishNow: true } )
	], true, 1 );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'nothing goes while a publish is out, whatever its row now says' );
	assert.strictEqual( live.goingUp( live.jobs[ 0 ] ), true );

	// The control: the SAME row, sent ahead of time instead. Still held, because
	// it is coming, but now for the other reason.
	var pre = pumpState( [
		pumpFile( 'sending', { state: PUMP_STATES.UPLOADING } ),
		pumpFile( 'ticked' )
	], false, 1 );
	pre.prestashing = { sending: true };
	pre = runPump( pre );
	assert.strictEqual( pre.goingUp( pre.jobs[ 0 ] ), true,
		'a file on its way to the stash is coming too' );
	assert.deepStrictEqual( pre.published, [], 'so the file below waits for it' );
	// And once it is neither, it stops holding anything.
	pre.jobs[ 0 ].state = PUMP_STATES.ERROR;
	pre.prestashing = {};
	pre = runPump( pre );
	assert.deepStrictEqual( pre.published, [ 'ticked' ] );
} );

t( 'the queue explains a hold it cannot otherwise show, and only once', function () {
	// Three branches of the same block, each of which a reviewer killed by
	// mutation without the suite noticing.
	function row( id, into ) {
		into[ id ] = { refreshed: 0, refreshStatus: function () {
			this.refreshed++;
		} };
	}
	// A hold on a file whose publish is OUT says nothing: the row already reads
	// "publishing", and one line per file would fill the log people paste into
	// a report with a hundred copies of "the setting is on".
	var flight = pumpState( [
		pumpFile( 'asking', { state: PUMP_STATES.PUBLISHING, filekey: 'k' } ),
		pumpFile( 'below' )
	] );
	flight = runPump( flight );
	assert.deepStrictEqual( flight.log.filter( function ( l ) {
		return /published in order/.test( l );
	} ), [], 'a hold that the row already shows is not narrated' );

	// A hold on a file that is NOT moving is the one that looks like a hang.
	var stuck = pumpState( [
		pumpFile( 'waiting', { retryAt: Date.now() + 180000 } ),
		pumpFile( 'below' )
	] );
	row( 'waiting', stuck.rows = {} );
	row( 'below', stuck.rows );
	stuck = runPump( stuck );
	assert.strictEqual( stuck.log.filter( function ( l ) {
		return /published in order/.test( l );
	} ).length, 1, 'it says which file' );
	assert.strictEqual( stuck.rows.waiting.refreshed, 1,
		'and redraws that row, because the log is off by default' );
	assert.strictEqual( stuck.rows.below.refreshed, 0,
		'not a note on every file that is waiting' );

	// And when the hold moves on, the row that had it stops claiming it.
	stuck.jobs[ 0 ].retryAt = 0;
	stuck = runPump( stuck );
	assert.deepStrictEqual( stuck.published, [ 'waiting' ] );
	assert.strictEqual( stuck.rows.waiting.refreshed, 2,
		'the row that stops holding the queue is redrawn too' );
	assert.strictEqual( stuck.heldForOrder, null, 'and the hold is forgotten' );
} );

t( 'a clock that went backwards does not freeze the batch behind one row', function () {
	// notReadyReason asks whether the file was edited less than SETTLE_MS ago by
	// subtracting, so a timestamp in the FUTURE never leaves that window: the
	// clock going back an hour, or a record written where the clock was ahead,
	// left one row permanently unpublishable. goingUp discounts the clock and
	// says the file is coming, so now every file under it would wait for ever
	// too, with the wake timer re-asking every two seconds and nothing moving.
	var live = pumpState( [
		pumpFile( 'ahead', { editedAt: Date.now() + 3600000 } ),
		pumpFile( 'below' )
	] );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'ahead' ],
		'a file edited in the future is not being edited now' );
} );

t( 'a row edited in the future does not keep a finished batch running', function () {
	// Found 2026-10-17. The guard above went into notReadyReason only. The
	// test for a batch still settling and the test for a photograph still
	// having its coordinates typed both subtracted without it, so with one
	// such row in the list the queue never went back to waiting at the end
	// of a batch, the next file described on that page went up as soon as it
	// settled, and the two-second timer kept re-arming for as long as the
	// clock was behind.
	var hour = 3600000,
		ahead = pumpFile( 'f', { state: PUMP_STATES.STASHED, filekey: 'k',
			editedAt: Date.now() + hour } );
	ahead.meta.description = '';
	var live = runPump( pumpState( [ pumpFile( 'a', { state: PUMP_STATES.DONE } ),
		ahead ] ) );
	assert.deepStrictEqual( [ live.paused, live.notices.length, live.woken ],
		[ true, 1, false ], 'THE BUG: the finished batch stayed running' );
	// The control. A real edit a moment ago is a batch in the middle of itself.
	ahead.editedAt = Date.now();
	live = runPump( pumpState( [ pumpFile( 'a', { state: PUMP_STATES.DONE } ), ahead ] ) );
	assert.deepStrictEqual( [ live.paused, live.woken ], [ false, true ] );

	// Coordinates typed into a photograph in the future are not being typed,
	// so its bytes go ahead of time. Typed a moment ago, they wait.
	var located = pumpFile( 'g', { nameChecked: true, editedAt: Date.now() + hour } ),
		early = pumpState( [ located ], true );
	early.prestash = true;
	early.exifEdits = { g: true };
	early = runPump( early );
	assert.strictEqual( located.state, PUMP_STATES.UPLOADING,
		'THE BUG: a clock behind withheld the early send' );
	var typing = pumpFile( 'h', { nameChecked: true, editedAt: Date.now() } ),
		later = pumpState( [ typing ], true );
	later.prestash = true;
	later.exifEdits = { h: true };
	later = runPump( later );
	assert.strictEqual( typing.state, PUMP_STATES.NEW, 'still being typed, so not yet' );
} );

t( 'a file waiting on a clock is woken for while another file is being sent', function () {
	// Found 2026-10-23. The two-second wake was armed only with nothing
	// running, and a file sent ahead of time holds a transport for as long as
	// it takes to go up. With a large video going up, a photograph waiting out
	// a five second backoff was not looked at again until the video was up,
	// and the batch, published in order, waited with it. So did the files of
	// "Publish the ticked files" pressed straight after a copy, which sit out
	// their settle window first.
	var live = pumpState( [
		pumpFile( 'a', { state: PUMP_STATES.STASHED, filekey: 'k', retryAt: Date.now() + 5000 } ),
		pumpFile( 'b', { state: PUMP_STATES.STASHED, filekey: 'k2' } ),
		pumpFile( 'video', { state: PUMP_STATES.UPLOADING } )
	], false, 1 );
	live.prestashing = { video: true };
	live = runPump( live );
	assert.deepStrictEqual( [ live.published, live.heldForOrder, live.woken ], [ [], 'a', true ],
		'THE BUG: nothing was going to look at it again until the video was up' );

	var ticked = pumpState( [
		pumpFile( 't1', { publishNow: true, editedAt: Date.now() } ),
		pumpFile( 't2', { publishNow: true, editedAt: Date.now() } ),
		pumpFile( 'video', { state: PUMP_STATES.UPLOADING } )
	], true, 1 );
	ticked.prestashing = { video: true };
	ticked = runPump( ticked );
	assert.deepStrictEqual( [ ticked.published, ticked.woken ], [ [], true ],
		'THE BUG: the ticked files waited for the video as well' );

	// Only while something waits on a clock, so the timer stops by itself, and
	// the end of a batch still waits for every transport to be free.
	var plain = pumpState( [ pumpFile( 'done', { state: PUMP_STATES.DONE } ),
		pumpFile( 'video', { state: PUMP_STATES.UPLOADING } ) ], false, 1 );
	plain.prestashing = { video: true };
	plain = runPump( plain );
	assert.deepStrictEqual( [ plain.woken, plain.paused ], [ false, false ],
		'no clock, no timer, and a batch with a transfer running has not finished' );
} );

t( 'a publish nobody has the answer to yet is still waited for', function () {
	// A publish whose connection died is checked against Commons before it is
	// sent again, and that check is a request of its own with no transport held
	// while it runs. Until it answers, nobody knows whether that file landed.
	// So the row still says PUBLISHING and the file below still waits, or it
	// would land in front of one that had already gone up.
	var live = pumpState( [
		pumpFile( 'asking', { state: PUMP_STATES.PUBLISHING } ),
		pumpFile( 'below' )
	] );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'nothing overtakes a file whose fate is still being asked about' );
	assert.strictEqual( live.goingUp( live.jobs[ 0 ] ), true );
} );

t( 'a file waiting for a person is stepped over, not waited for', function () {
	// Order must not mean one stuck file holds a hundred behind it. Everything
	// that needs somebody to come and decide is a file the queue walks past.
	var reasons = [
		{ why: 'stopped with an error', extra: { state: PUMP_STATES.ERROR,
			error: 'Needs a decision' } },
		{ why: 'a name Commons refuses', extra: { nameProblem: 'blacklisted' } },
		{ why: 'two files wanting one name', extra: { nameClash: true } },
		{ why: 'a name already taken', extra: { nameTaken: true } },
		{ why: 'no description yet', extra: { meta: { filename: 'x.jpg',
			licence: 'cc' } } },
		{ why: 'no licence', extra: { meta: { filename: 'x.jpg',
			description: 'a photograph' } } },
		{ why: 'bytes this browser no longer has', extra: { noBytes: true } }
	];
	reasons.forEach( function ( item ) {
		var stuck = pumpFile( 'stuck', item.extra ),
			live = pumpState( [ stuck, pumpFile( 'next' ) ] );
		if ( item.extra.noBytes ) {
			delete live.blobs.stuck;
		}
		live = runPump( live );
		assert.deepStrictEqual( live.published, [ 'next' ],
			item.why + ' must not hold up the file below it' );
	} );
} );

/**
 * Run the real checkTemplates() against a fake API.
 *
 * state.answer( titles ) answers each request, a fakeDeferred promise, so a
 * test can say what Commons said, or that it said nothing. Every request
 * is kept in state.asked, as the titles it named.
 */
function templateCheckHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.asked = [];
	state.saved = [];
	state.pumps = 0;
	return new Function( 'state', 'lib', 'fakeDeferred', [
		'var STATES = lib.STATES, CUSTOM_LICENSE = lib.CUSTOM_LICENSE,',
		'    templateKey = lib.templateKey, templateFor = lib.templateFor,',
		'    licenseWikitext = lib.licenseWikitext,',
		'    topLevelTemplates = lib.topLevelTemplates,',
		'    skipExtensionTag = lib.skipExtensionTag,',
		// The languages are asked about in the same request.
		'    hasDescription = lib.hasDescription,',
		'    descriptionWikitext = lib.descriptionWikitext,',
		'    templateExistsCache = {}, rows = {}, $ = { Deferred: fakeDeferred },',
		'    api = { get: function ( params ) {',
		'        state.asked.push( params.titles );',
		'        return state.answer( params.titles.split( "|" ) ); } };',
		'function saveJob( job ) { state.saved.push( job.id ); }',
		'function updateSummary() {}',
		'function pump() { state.pumps++; }',
		cut( '\tfunction customLicence( typed ) {',
			'\t/**\n\t * The template this file\'s page is built around.' ),
		cut( '\tfunction checkTemplatesExist( names ) {',
			'\t/**\n\t * Flag the files whose description template or licence' ),
		cut( '\tfunction checkTemplates( list ) {',
			'\t/**\n\t * Template names starting with what has been typed' ),
		'return checkTemplates;'
	].join( '\n' ) )( state, lib, fakeDeferred );
}

t( 'what Commons says about a template typed on an open row holds the file', function () {
	// Found in review on 2026-10-17. The row's own check was the only thing
	// that held a file for a licence or a template typed on an open row, and
	// taking its write out left every test green: the file would have gone
	// out with no licence, or with a red link for its description block.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function piece( from ) {
		var a = source.indexOf( from );
		assert.ok( a !== -1, 'could not cut ' + from );
		return source.slice( a, source.indexOf( '\n\t}\n', a ) + 3 );
	}
	var state = { saved: 0, pumps: 0 },
		answers = new Function( 'lib', 'state', [
			'var STATES = lib.STATES, CUSTOM_LICENSE = lib.CUSTOM_LICENSE,',
			'    templateKey = lib.templateKey, templateFor = lib.templateFor,',
			'    customLicence = lib.customLicence, licenseWikitext = lib.licenseWikitext;',
			'function saveJob() { state.saved++; }',
			'function updateSummary() {}',
			'function pump() { state.pumps++; }',
			piece( '\tfunction licenceNames( job ) {' ),
			piece( '\tfunction templateNamespaceName( name ) {' ),
			piece( '\tfunction recordTemplateAnswer( job, known ) {' ),
			piece( '\tfunction recordLicenceAnswer( job, known ) {' ),
			piece( '\tfunction templateHeld( job ) {' ),
			piece( '\tfunction missingLicences( job ) {' ),
			piece( '\tfunction applyTemplateAnswer( job, known ) {' ),
			piece( '\tfunction applyLicenceAnswer( job, known ) {' ),
			'return { template: applyTemplateAnswer, licence: applyLicenceAnswer };'
		].join( '\n' ) )( lib, state );
	var typed = { id: 'l', state: lib.STATES.NEW, meta: { template: 'Information',
		license: lib.CUSTOM_LICENSE, licenseCustom: 'GJSTU-20' } };
	var said = answers.licence( typed, { 'GJSTU-20': false } );
	assert.deepStrictEqual( [ said.changed, said.missing, state.pumps ],
		[ true, [ 'GJSTU-20' ], 1 ], 'the file is held, and the queue looks again' );
	said = answers.licence( typed, {} );
	assert.deepStrictEqual( said.missing, [ 'GJSTU-20' ],
		'an answer that never came leaves the verdict where it was' );
	typed.meta.licenseCustom = 'GJSTU-2.0';
	said = answers.licence( typed, { 'GJSTU-2.0': true } );
	assert.deepStrictEqual( [ said.missing, state.pumps ], [ [], 2 ],
		'and a corrected one lets it go' );
	var named = { id: 't', state: lib.STATES.NEW, meta: { template: 'Informaton' } };
	said = answers.template( named, { Informaton: false } );
	assert.deepStrictEqual( [ said.changed, said.missing ], [ true, true ],
		'a template Commons does not have holds the file too' );
	said = answers.template( named, {} );
	assert.strictEqual( said.missing, true, 'and no answer does not clear it' );
	// Found in review the same day. A licence kept in the photographer's own
	// user space was asked about as a template of that name, which Commons
	// does not have, and the file was held for good. Only what MediaWiki looks
	// up in the Template namespace is asked about or held.
	var own = { id: 'u', state: lib.STATES.NEW, meta: { template: 'Information',
		license: lib.CUSTOM_LICENSE, licenseCustom: '{' + '{User:Yann/License}}' } };
	said = answers.licence( own, { 'User:Yann/License': false } );
	assert.deepStrictEqual( said.missing, [], 'a licence in user space is never held' );
	var prefixed = { id: 'p', state: lib.STATES.NEW, meta: { template: 'Information',
		license: lib.CUSTOM_LICENSE, licenseCustom: '{' + '{Template:Cc-zero}}' } };
	said = answers.licence( prefixed, { 'Cc-zero': false } );
	assert.deepStrictEqual( said.missing, [ 'Cc-zero' ],
		'while one written with its namespace is asked about under its own name' );
	var elsewhere = { id: 'e', state: lib.STATES.NEW, templateMissing: true,
		meta: { template: 'User:X/Info' } };
	said = answers.template( elsewhere, { 'User:X/Info': false } );
	assert.strictEqual( said.missing, false, 'and nor is a description template there' );
	// The row is DOM, which no harness here builds, so this much is read: its
	// two checks write through the functions run above, on lines of their own.
	var form = source.slice( source.indexOf( 'Row.prototype.buildForm = function' ),
		source.indexOf( 'Row.prototype.renderCategoriesUsed' ) );
	assert.ok( /^\t+var missing = applyTemplateAnswer\( job, known \)\.missing;$/m.test( form ),
		'the open row writes its template answer through them' );
	assert.ok( /^\t+var answer = applyLicenceAnswer\( job, known \),$/m.test( form ),
		'and its licence answer' );
} );

t( 'a template or a licence Commons does not have holds the file back', function () {
	// Found 2026-10-17. A mistyped description template was looked up, shown
	// in red on its row, and published anyway, a red link where the
	// description, date, source and author should have been. A mistyped
	// licence was looked up only in a row somebody had opened, kept nowhere
	// but in that box, and published as a file with no licence at all. And a
	// check after a reload that got no answer cleared a flag that was right.
	var b = '{' + '{',
		e = '}' + '}';

	// Through the real queue. Held, stepped over, and nothing waits for it.
	var typo = pumpFile( 'typo', { state: PUMP_STATES.STASHED, filekey: 'k',
			templateMissing: true, templateChecked: 'Informaton' } ),
		next = pumpFile( 'next', { state: PUMP_STATES.STASHED, filekey: 'k2' } );
	typo.meta.template = 'Informaton';
	var live = runPump( pumpState( [ typo, next ] ) );
	assert.deepStrictEqual( live.published, [ 'next' ],
		'THE BUG: the file whose page would be a red link was published' );
	assert.strictEqual( live.goingUp( typo ), false, 'and the file below did not wait' );
	// The verdict is about a name. A template copied on since, onto a row
	// nobody has opened, is not held on what was said of the old one.
	typo.meta.template = 'Information';
	assert.strictEqual( live.eligible( typo ), true );
	// A flag stored before the name was kept with it is still believed, and
	// a page written by hand uses no template field at all.
	var old = pumpFile( 'old', { state: PUMP_STATES.STASHED, filekey: 'k3',
			templateMissing: true } ),
		raw = pumpFile( 'raw', { state: PUMP_STATES.STASHED, filekey: 'k4',
			templateMissing: true, templateChecked: 'Information' } );
	raw.meta.raw = 'the whole page, written by hand';
	assert.deepStrictEqual( [ live.eligible( old ), live.eligible( raw ) ], [ false, true ],
		'an old flag holds, and a stale one on a hand-written page does not' );
	// The licence, held on the licence it was found in and on no other.
	var lic = pumpFile( 'lic', { state: PUMP_STATES.STASHED, filekey: 'k5',
		licenseMissing: { licence: 'cc', names: [ 'GJSTU-20' ] } } );
	assert.strictEqual( live.eligible( lic ), false,
		'THE BUG: a licence that does not exist was published as one' );
	lic.meta.licence = 'another';
	assert.strictEqual( live.eligible( lic ), true,
		'a licence changed by any route is not held on the old verdict' );

	// The report and the summary say what holds them, with the real helpers.
	var held = [
		job( { id: 'g', templateMissing: true, templateChecked: 'Informaton',
			meta: { template: 'Informaton' } } ),
		job( { id: 'h', licenseMissing: { licence: b + 'GJSTU-20' + e,
			names: [ 'GJSTU-20' ] },
		meta: { license: lib.CUSTOM_LICENSE, licenseCustom: 'GJSTU-20' } } )
	];
	var report = lib.validateBatch( held, { g: 1, h: 1 } );
	assert.deepStrictEqual( [ report.missingTemplate, report.missingLicence ],
		[ [ held[ 0 ] ], [ held[ 1 ] ] ] );
	assert.ok( /1 file names a licence template that does not exist/
		.test( lib.describeReport( report ) ), lib.describeReport( report ) );
	assert.strictEqual( lib.summaryText( { total: 3, done: 1, heldTemplates: 2 } ),
		'3 files · 1 published · 2 held for templates that do not exist' );

	// Asked and not answered changes nothing.
	var stale = { id: 's', state: lib.STATES.STASHED, templateMissing: true,
			templateChecked: 'Informaton', meta: { template: 'Informaton' } },
		unlicensed = { id: 'l', state: lib.STATES.STASHED,
			licenseMissing: { licence: b + 'GJSTU-20' + e, names: [ 'GJSTU-20' ] },
			meta: { template: 'Information', license: lib.CUSTOM_LICENSE,
				licenseCustom: 'GJSTU-20' } },
		offline = { answer: function () {
			return fakeDeferred().reject( 'http' ).promise();
		} };
	templateCheckHarness( offline )( [ stale, unlicensed ] );
	assert.strictEqual( stale.templateMissing, true,
		'THE BUG: a check that got no answer cleared a flag that was right' );
	assert.deepStrictEqual( unlicensed.licenseMissing.names, [ 'GJSTU-20' ],
		'and the same for a licence' );
	assert.deepStrictEqual( offline.saved, [], 'and wrote nothing' );

	// Answered, the template and every licence name go in one request, and
	// what came back is kept with what it was about.
	var answered = { answer: function ( titles ) {
			return fakeDeferred().resolve( { query: { pages: titles.map( function ( t ) {
				return { title: t, missing: /Informaton|GJSTU-20/.test( t ) };
			} ) } } ).promise();
		} },
		copied = { id: 'c', state: lib.STATES.NEW, meta: { template: 'Informaton',
			license: lib.CUSTOM_LICENSE,
			licenseCustom: b + 'GJSTU-20' + e + b + 'Attribution|QZSS' + e } };
	templateCheckHarness( answered )( [ copied ] );
	assert.deepStrictEqual( answered.asked,
		[ 'Template:Informaton|Template:GJSTU-20|Template:Attribution' ] );
	assert.deepStrictEqual( [ copied.templateMissing, copied.templateChecked,
		copied.licenseMissing ], [ true, 'Informaton',
		{ licence: lib.licenseWikitext( copied.meta ), names: [ 'GJSTU-20' ] } ] );
	assert.strictEqual( answered.pumps, 1, 'and the queue looks again, a verdict moved' );
	// A licence the page could not use has no name worth asking about.
	var broken = { id: 'x', state: lib.STATES.NEW, meta: { template: 'Information',
		license: lib.CUSTOM_LICENSE, licenseCustom: b + 'A' + e + b + 'B|x}' } };
	answered.asked = [];
	templateCheckHarness( answered )( [ broken ] );
	assert.deepStrictEqual( answered.asked, [ 'Template:Information' ] );

	// Copying is one of the ways a template reaches a row nobody has opened,
	// so the copy asks about what it wrote, and so does its undo.
	var typed = { id: 'p1', state: lib.STATES.STASHED, meta: { filename: 'P 1.jpg',
			description: 'A', license: lib.CUSTOM_LICENSE, licenseCustom: 'GJSTU-20',
			categories: [ 'X' ] } },
		unopened = { id: 'p2', state: lib.STATES.STASHED, meta: { filename: 'P 2.jpg',
			description: 'B', categories: [] } },
		copy = { jobs: [ typed, unopened ], ticks: [ 'license', 'licenseCustom' ] },
		panel = copyPanelHarness( copy );
	panel.panel.down = typed;
	panel.panel.run();
	assert.deepStrictEqual( [ unopened.meta.licenseCustom, copy.templatesAskedIds ],
		[ 'GJSTU-20', [ 'p2' ] ], 'a copy asks about what it copied' );
	copy.templatesAskedIds = null;
	copy.undo();
	assert.deepStrictEqual( copy.templatesAskedIds, [ 'p2' ], 'and so does its undo' );
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var apply = source.slice( source.indexOf( 'function applyPresetTo' ),
		source.indexOf( 'function presetNamed' ) );
	assert.strictEqual( ( apply.match( /checkTemplates\( targets \);/g ) || [] ).length, 2,
		'and so does a preset, and its undo' );
	var boot = source.slice( source.indexOf( 'jobs = stored;' ) );
	assert.ok( /checkTitles\( restored \);[\s\S]{0,400}checkTemplates\( restored \);/
		.test( boot ), 'and a queue that comes back' );
} );

t( 'a file being sent ahead of time is waited for, because it is coming', function () {
	// The one case where "not ready" means "not yet": the bytes of the file
	// above are on their way to the stash. It will be publishable the moment
	// they land, so the file below waits for it instead of landing first.
	var live = pumpState( [
		pumpFile( 'above', { state: PUMP_STATES.UPLOADING } ),
		pumpFile( 'below' )
	], false, 1 );
	live.prestash = true;
	// Said explicitly. Without it the row would read as a publish already in
	// flight, and the test would pass for a reason it is not testing.
	live.prestashing = { above: true };
	live = runPump( live );
	assert.deepStrictEqual( live.published, [],
		'the file below holds while the one above finishes its transfer' );

	live.jobs[ 0 ].state = PUMP_STATES.STASHED;
	live.jobs[ 0 ].filekey = 'k';
	live.prestashing = {};
	live.running = 0;
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'above' ], 'and it goes first' );
} );

t( 'a file being sent ahead of time gets one transfer, whatever its buttons say',
	function () {
		// Found 2026-10-17. A file was renamed while its bytes were going up
		// and told the new name was taken, which shows "Publish anyway". The
		// button put the row back to waiting under the transfer that was still
		// running, and the queue started a second one. Two transfers of one
		// file into one filekey, each writing the other's checkpoint, and the
		// first to finish took the second's abort handle with it.
		//
		// Every name here is taken by a file of the user's own, the only kind
		// "Publish anyway" is offered over since 2026-10-17.
		var taken = pumpFile( 'x', { state: PUMP_STATES.UPLOADING, filekey: 'fk1',
				offset: 5000000, nameTaken: true, takenOwn: true, nameChecked: true } ),
			live = pumpState( [ taken ], true, 1 );
		live.prestash = true;
		live.prestashing = { x: true };
		live = runPump( live );
		live.publishAnyway( taken );
		assert.deepStrictEqual( [ taken.state, taken.offset, taken.ignorewarnings,
			taken.publishNow ], [ PUMP_STATES.UPLOADING, 5000000, true, true ],
		'the answer is kept and the file asked for, and its transfer left alone' );
		live = runPump( live );
		assert.deepStrictEqual( [ live.published, live.running ], [ [], 1 ],
			'THE BUG: a second transfer of the same file started here' );
		// When its bytes land it is published, once, with the answer given.
		taken.state = PUMP_STATES.STASHED;
		taken.offset = 0;
		live.prestashing = {};
		live.running = 0;
		live = runPump( live );
		assert.deepStrictEqual( live.published, [ 'x' ] );

		// Whatever puts the row back to waiting first, nothing is started for
		// a file whose transfer is still out, ready to publish or not.
		[ { description: 'a photograph' }, { description: '' } ].forEach( function ( m ) {
			var reset = pumpFile( 'y', { publishNow: true, ignorewarnings: true,
					nameTaken: true, takenOwn: true, nameChecked: true } ),
				again = pumpState( [ reset ], true, 1 );
			reset.meta.description = m.description;
			again.prestash = true;
			again.prestashing = { y: true };
			again = runPump( again );
			assert.deepStrictEqual( [ again.published, again.running, reset.state ],
				[ [], 1, PUMP_STATES.NEW ],
				'neither a publish nor a second transfer, described: ' + !!m.description );
		} );

		// A publish already out keeps its state, and its request is its own.
		var out = pumpFile( 'z', { state: PUMP_STATES.PUBLISHING, filekey: 'k',
				nameTaken: true, takenOwn: true } ),
			flight = runPump( pumpState( [ out ], true ) );
		flight.publishAnyway( out );
		assert.deepStrictEqual( [ out.state, out.ignorewarnings, !!out.publishNow ],
			[ PUMP_STATES.PUBLISHING, true, false ] );
		// And a file held before anything was sent still goes in one click.
		var held = pumpFile( 'w', { state: PUMP_STATES.STASHED, filekey: 'k',
				nameTaken: true, takenOwn: true } ),
			waiting = runPump( pumpState( [ held ], true ) );
		waiting.publishAnyway( held );
		waiting = runPump( waiting );
		assert.deepStrictEqual( waiting.published, [ 'w' ] );
	} );

t( 'the spare transports go on sending the rest of the batch ahead of time', function () {
	// The whole reason publishing one at a time costs little. The publish call
	// is one request against bytes that are already on the server, and the two
	// transports the publisher is not using keep filling the stash.
	var live = pumpState( [ pumpFile( 'one' ), pumpFile( 'two' ),
		pumpFile( 'three' ), pumpFile( 'four' ) ] );
	live.prestash = true;
	live.jobs.forEach( function ( job ) {
		job.nameChecked = true;
	} );
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'one' ], 'one publish' );
	assert.strictEqual( live.running, 3, 'and the other two transports are busy' );
	assert.deepStrictEqual( live.jobs.slice( 1 ).map( function ( j ) {
		return j.state;
	} ), [ PUMP_STATES.UPLOADING, PUMP_STATES.UPLOADING, PUMP_STATES.NEW ],
	'sending the next two ahead of time' );
} );

t( 'turning the setting off publishes three at once again', function () {
	var live = pumpState( [ pumpFile( 'one' ), pumpFile( 'two' ),
		pumpFile( 'three' ), pumpFile( 'four' ) ] );
	live.settings = { publishInOrder: false };
	live = runPump( live );
	assert.deepStrictEqual( live.published, [ 'one', 'two', 'three' ],
		'three transports, and whichever answers first lands first' );
} );

t( 'what the ticked files action would do, file by file', function () {
	// Every decision this action makes used to live inside a click handler no
	// test could reach, so the handler could have been changed to publish the
	// whole queue with the suite green.
	var S = { DONE: 'done', UPLOADING: 'uploading', PUBLISHING: 'publishing' };
	function soon( job ) {
		return !!job.ok;
	}
	var going = { id: 'a', ok: true },
		// Pre-stash is on by default and runs three transports while the batch
		// is being described, so at any moment a ticked file may be in
		// UPLOADING. Leaving it out of both lists meant it quietly never went
		// and nothing said why.
		sending = { id: 'b', state: S.UPLOADING },
		publishing = { id: 'c', state: S.PUBLISHING },
		done = { id: 'd', state: S.DONE },
		stuck = { id: 'e', state: 'new' };
	var plan = lib.publishPlan( [ going, sending, publishing, done, stuck ], soon, S );
	assert.deepStrictEqual( plan.going, [ going ] );
	assert.deepStrictEqual( plan.already, [ sending, publishing, done ],
		'on their way up or finished, so there is nothing to ask for' );
	assert.deepStrictEqual( plan.held, [ stuck ],
		'and only what is waiting for a decision is held and marked' );
	// A file that CAN go is going, whatever state it is in.
	assert.deepStrictEqual(
		lib.publishPlan( [ { id: 'f', ok: true, state: S.UPLOADING } ], soon, S ).going.length,
		1, 'eligibility wins over the state' );
	assert.deepStrictEqual( lib.publishPlan( [], soon, S ),
		{ going: [], already: [], held: [] } );
	assert.deepStrictEqual( lib.publishPlan( null, soon, S ),
		{ going: [], already: [], held: [] } );
} );

t( 'the ticked files action is wired to that plan and to nothing else',
	function () {
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var handler = source.slice(
			source.indexOf( "dlg.publishSelectedButton.on( 'click'" ),
			source.indexOf( 'dlg.copyPanel = new CopyPanel' ) );
		assert.ok( handler.length > 400 && handler.length < 4000,
			'the slice must hold the handler and stop after it' );
		assert.ok( /publishPlan\( selectedJobs\(\), eligibleSoon, STATES \)/.test( handler ),
			'it acts on the ticked files, worked out by the tested plan' );
		assert.ok( /going = plan\.going/.test( handler ) &&
			/going\.forEach\( function \( job \) \{[\s\S]{0,40}job\.publishNow = true/
				.test( handler ),
			'and marks only what the plan says can go' );
		assert.ok( !/paused = /.test( handler ),
			'the queue is left where it is, which is the whole point' );
		assert.ok( /markOffenders\( held \);[\s\S]{0,200}if \( !going\.length \)/.test( handler ),
			'what cannot go is marked whether or not something else went' );
		assert.ok( /sessionBack\(\)/.test( handler ),
			'asking for work again answers the banner about a dead session, ' +
			'and clears what it left on the rows' );
	} );

/*
 * Pressing Publish, run.
 *
 * Publish and the "Publish the ticked files" it hands the ticked files to
 * are click handlers inside buildWorkspace(), which no harness reached, so
 * what a press sends was only ever read off the source. They are cut out of
 * it here with the queue they drive, the cuts runPump() makes, and a press
 * runs the real handlers on the real queue. A publish lands at once, so a
 * press is followed to the end of what it asked for. The screen is stand-ins
 * that remember the notices, the batch report, and whether the login was
 * lost each time the summary was drawn, since that is where the banner about
 * it is drawn.
 */
function pressHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to, a );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	state.notices = [];
	state.published = [];
	state.drawn = [];
	state.reported = 0;
	return new Function( 'state', 'lib', [
		'var jobs = state.jobs, blobs = state.blobs, paused = state.paused,',
		'    sessionLost = !!state.sessionLost, running = 0, CONCURRENCY = 3,',
		'    upgradedElsewhere = !!state.upgradedElsewhere,',
		'    SETTLE_MS = 1500, STATES = lib.STATES, settings = {}, dialog = null,',
		'    pumpTimer = null, heldForOrder = null, prestashing = {}, rows = {},',
		'    publishedSinceStart = false, publishedThisRun = {}, askedNow = {},',
		'    retryable = lib.retryable, stashNotFound = lib.stashNotFound,',
		'    fullyStashed = lib.fullyStashed, plural = lib.plural,',
		'    setTimeout = function () { return 1; },',
		'    mw = { notify: function ( text ) { state.notices.push( String( text ) ); } };',
		'function prestashWanted() { return !!state.prestash; }',
		'function exifCoordEdits() { return false; }',
		'function licenseWikitext( meta ) { return meta.licence || meta.raw; }',
		'function hasDescription( meta ) { return !!meta.description; }',
		'function missingLanguages() { return []; }',
		'function setState( job, to ) { job.state = to; }',
		'function saveJob() {}',
		'function logEvent() {}',
		'function tidySoon() {}',
		'function updateSummary() {',
		'    state.drawn.push( sessionLost ? "logged out" : "logged in" ); }',
		'function processJob( job ) { state.published.push( job.id );',
		'    job.publishNow = false; job.state = STATES.DONE; }',
		'function prestashJob( job ) { running++; prestashing[ job.id ] = true;',
		'    job.state = STATES.UPLOADING; }',
		'function selectedJobs() { return jobs.filter( function ( job ) {',
		'    return ( state.ticked || [] ).indexOf( job.id ) !== -1; } ); }',
		'function reportWhyNothingGoes() { state.reported++; }',
		'function markOffenders() {}',
		'function focusJob() {}',
		// A button keeps the handler it is given, and emitting runs it.
		'var OO = { ui: { ButtonWidget: function () {',
		'    var button = this;',
		'    button.on = function ( name, fn ) { button.press = fn; };',
		'    button.emit = function () { button.press(); }; } } };',
		'var dlg = { startButton: new OO.ui.ButtonWidget() };',
		cut( '\tfunction stashEligible( job ) {', '\t/**\n\t * Send one file to the stash' ),
		cut( '\tfunction notReadyReason( job ) {', '\tfunction ready( job ) {' ),
		cut( '\tfunction ready( job ) {', '\tfunction pump() {' ),
		cut( '\tfunction pump() {', '\t/**\n\t * Show the batch progress in the tab title.' ),
		cut( '\tfunction templateFor( job ) {', '\t/**\n\t * What the form knows about a template.' ),
		cut( '\tfunction templateKey( name ) {',
			'\t/**\n\t * Ask Commons which of these templates exist' ),
		cut( '\tfunction clearError( job ) {', '\tfunction setState( job, state ) {' ),
		cut( '\t\tdlg.startButton.on( \'click\', function () {',
			'\t\tdlg.copyPanel = new CopyPanel();' ),
		'return { press: function () { dlg.startButton.emit( "click" ); },',
		'    goesWhenTicked: goesWhenTicked,',
		'    paused: function () { return paused; },',
		'    sessionLost: function () { return sessionLost; },',
		'    sentAhead: function () { return Object.keys( prestashing ); } };'
	].join( '\n' ) )( state, lib );
}

/** A file the storage stopped in an earlier run, waiting in ERROR. */
function storageStopped( id, extra ) {
	var job = pumpFile( id, { state: PUMP_STATES.ERROR, errorCode: 'backend-fail-internal',
		error: 'Commons could not store the file' } );
	Object.keys( extra || {} ).forEach( function ( key ) {
		job[ key ] = extra[ key ];
	} );
	return job;
}

t( 'Publish with files ticked sends again only the ticked files the storage stopped',
	function () {
		// Found 2026-10-23. Two files had been stopped by the storage in an
		// earlier run and the queue was waiting. Two others were ticked and the
		// button said "Publish 2 ticked files". The press sent every file the
		// storage had stopped again, ticked or not, and four went to Commons
		// under a notice saying the rest of the queue was untouched.
		var batch = pumpState( [ storageStopped( 's0' ), storageStopped( 's1' ),
				pumpFile( 'f2' ), pumpFile( 't3' ), pumpFile( 't4' ) ], true ),
			h = pressHarness( batch );
		batch.ticked = [ 't3', 't4' ];
		h.press();
		assert.deepStrictEqual( batch.published, [ 't3', 't4' ],
			'THE BUG: the two stopped files nobody ticked went with them' );
		assert.deepStrictEqual( [ batch.jobs[ 0 ].state, batch.jobs[ 1 ].state, h.paused() ],
			[ 'error', 'error', true ],
			'they wait for an unticked Publish or their own Retry, and so does the queue' );
		assert.deepStrictEqual( batch.notices,
			[ 'Publishing 2 ticked files. The rest of the queue is untouched.' ],
			'and nothing says that anything else was sent again' );

		// A ticked file the storage stopped is one of the ticked files. It is
		// sent again and it goes, and the button counted it before the press.
		var mine = storageStopped( 'm' ),
			plain = pumpFile( 'p' ),
			theirs = storageStopped( 'o' ),
			ticked = pumpState( [ theirs, mine, plain ], true ),
			g = pressHarness( ticked );
		ticked.ticked = [ 'm', 'p' ];
		assert.strictEqual( [ mine, plain ].filter( g.goesWhenTicked ).length, 2,
			'THE BUG: the button said "Publish 1 ticked file"' );
		g.press();
		assert.deepStrictEqual( [ ticked.published, theirs.state ], [ [ 'm', 'p' ], 'error' ],
			'the two it counted are the two that went' );
		assert.ok( /^Sending 1 file again that Commons could not store/.test( ticked.notices[ 0 ] ) &&
			/^Publishing 2 ticked files\. The rest of the queue is untouched\.$/
				.test( ticked.notices[ 1 ] ), ticked.notices.join( ' | ' ) );
		// It is counted as it will be once it is back in the queue, so one that
		// will still be held then is not counted. Neither is a file whose stash
		// Commons said is gone when its bytes are not in hand to send again.
		var clash = storageStopped( 'c', { nameClash: true } ),
			gone = storageStopped( 'g', { errorCode: 'uploadstash-file-not-found',
				filekey: 'dead', offset: 0 } ),
			asked = pumpState( [ clash, gone ], true ),
			k = pressHarness( asked );
		delete asked.blobs.g;
		assert.deepStrictEqual( [ k.goesWhenTicked( clash ), k.goesWhenTicked( gone ) ],
			[ false, false ], 'a press would put them back and still hold them' );
		asked.blobs.g = true;
		assert.strictEqual( k.goesWhenTicked( gone ), true, 'with its bytes in hand it goes' );
		assert.deepStrictEqual( [ clash.state, gone.state, gone.filekey ], [ 'error', 'error', 'dead' ],
			'and counting moved nothing' );
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		assert.ok( /var tickedGo = paused && selected \?\s*selectedJobs\(\)\.filter\( goesWhenTicked \)\.length : 0;/
			.test( source ), 'the button counts with that question' );

		// With nothing ticked, Publish still sends every one of them again,
		// as it has since 28 September, and starts the queue.
		var whole = pumpState( [ storageStopped( 'w0' ), storageStopped( 'w1' ),
				pumpFile( 'w2' ) ], true ),
			all = pressHarness( whole );
		all.press();
		assert.deepStrictEqual( [ whole.published, all.paused() ], [ [ 'w0', 'w1', 'w2' ], false ] );
		assert.ok( /^Sending 2 files again that Commons could not store/.test( whole.notices[ 0 ] ),
			whole.notices.join( ' | ' ) );
	} );

t( 'a file just copied onto is waited for, not left behind', function () {
	// The action is pressed straight after copying a description down a group,
	// and that copy stamps editedAt on every file it wrote to. Asking
	// eligible() at that instant answers no about precisely the files just
	// described, so the button would have refused the workflow it exists for.
	var fresh = pumpFile( 'd', { editedAt: Date.now() } ),
		bare = pumpFile( 'e', { meta: { filename: 'e.jpg', licence: 'cc' } } ),
		s = runPump( pumpState( [ fresh, bare ], true ) );
	assert.strictEqual( s.eligibleSoon( fresh ), true,
		'the settle window is a wait, and it passes by itself' );
	assert.strictEqual( s.eligibleSoon( bare ), false,
		'a file with no description is a decision nobody has made' );
	// The clock is the ONLY thing discounted. Everything else eligible()
	// refuses for is a decision nobody has made, and widening the copy would
	// send files Commons is going to refuse. The probes go through pumpState
	// so that each one has its bytes, or they would all be refused for that.
	var probes = [
		[ 'p1', { nameProblem: 'blacklisted' }, false ],
		[ 'p2', { nameClash: true }, false ],
		[ 'p3', { nameTaken: true }, false ],
		[ 'p4', { cancelled: true }, false ],
		[ 'p5', { state: PUMP_STATES.ERROR, error: 'stopped' }, false ],
		// A backoff is a clock, so it is waited for like the settle window.
		[ 'p6', { retryAt: Date.now() + 60000 }, true ],
		[ 'p7', {}, true ]
	].map( function ( spec ) {
		return { job: pumpFile( spec[ 0 ], spec[ 1 ] ), want: spec[ 2 ], over: spec[ 1 ] };
	} );
	var probed = runPump( pumpState( probes.map( function ( x ) {
		return x.job;
	} ), true ) );
	probes.forEach( function ( x ) {
		assert.strictEqual( probed.eligibleSoon( x.job ), x.want,
			JSON.stringify( x.over ) + ' should be ' + x.want );
	} );
	assert.strictEqual( fresh.editedAt > 0, true,
		'and asking the question must not edit the file' );

	// It really does go, once the clock has moved, with the queue still waiting.
	fresh.publishNow = true;
	s = runPump( pumpState( [ fresh ], true ) );
	assert.deepStrictEqual( s.published, [], 'not while it is still being typed' );
	fresh.editedAt = Date.now() - 5000;
	fresh.publishNow = true;
	s = runPump( pumpState( [ fresh ], true ) );
	assert.deepStrictEqual( s.published, [ 'd' ] );
	assert.strictEqual( s.paused, true );
} );

t( 'a file still being sent ahead of time is published by Publish, not called on its way',
	function () {
		// Found 2026-10-17 with one large panorama. Its bytes started going up
		// the moment its name was checked, the description took a minute, and
		// Publish was pressed while they were still on their way. eligible()
		// refuses a file with a transfer, so the button ran the batch report
		// instead, said "1 file is already on the way up" in green, and left
		// the queue waiting. Nothing published it when the bytes landed.
		// Ticked among others it was "already on the way", never asked for,
		// and the files below it went first.
		function sending( id ) {
			return pumpFile( id, { state: PUMP_STATES.UPLOADING } );
		}
		var pano = sending( 'pano' ),
			live = pumpState( [ pano ], true, 1 );
		live.prestashing = { pano: true };
		live = runPump( live );
		assert.strictEqual( live.eligible( pano ), false,
			'it still cannot be started, it has a transfer already' );
		assert.strictEqual( live.eligibleSoon( pano ), true,
			'THE BUG: it can go in a moment, which is what Publish asks' );
		assert.strictEqual( live.notReadyReason( pano ), null,
			'and it is not called on its way to Commons, which it is not' );
		// A publish that is really out is, and is never asked for twice. It has
		// its bytes, so that nothing else is what refuses it.
		var out = sending( 'out' );
		live.blobs.out = true;
		assert.ok( /on the way up/.test( live.notReadyReason( out ) ) );
		assert.strictEqual( live.eligibleSoon( out ), false );

		// The press, as the button decides it. With nothing ticked and nothing
		// stopped by the storage, it reports instead of starting the queue when
		// no file can go soon, which it asks of eligibleSoon(), see below.
		live.paused = !live.jobs.some( live.eligibleSoon );
		live = runPump( live );
		assert.deepStrictEqual( [ live.published, live.running, live.paused, live.notices ],
			[ [], 1, false, [] ], 'nothing more is started, and the queue stays up' );
		pano.state = PUMP_STATES.STASHED;
		pano.filekey = 'k';
		live.prestashing = {};
		live.running = 0;
		live = runPump( live );
		assert.deepStrictEqual( live.published, [ 'pano' ], 'it goes when they land' );

		// Ticked among others, it is asked for and waited for in its place.
		var a = pumpFile( 'a', { state: PUMP_STATES.STASHED, filekey: 'ka' } ),
			four = sending( 'four' ),
			c = pumpFile( 'c', { state: PUMP_STATES.STASHED, filekey: 'kc' } ),
			ticked = pumpState( [ a, four, c ], true, 1 );
		ticked.prestashing = { four: true };
		ticked = runPump( ticked );
		var plan = lib.publishPlan( ticked.jobs, ticked.eligibleSoon, PUMP_STATES );
		assert.deepStrictEqual( [ plan.going, plan.already ], [ [ a, four, c ], [] ],
			'THE BUG: the file being sent ahead of time was "already on the way"' );
		plan.going.forEach( function ( j ) {
			j.publishNow = true;
		} );
		var order = [];
		ticked = runPump( ticked );
		order = order.concat( ticked.published );
		a.state = PUMP_STATES.DONE;
		ticked.running = 1;                  // its bytes are still going up
		ticked = runPump( ticked );
		assert.deepStrictEqual( ticked.published, [],
			'the file below it waits, because the list is published in order' );
		four.state = PUMP_STATES.STASHED;
		four.filekey = 'k4';
		ticked.prestashing = {};
		ticked.running = 0;
		// Each lands before the next is looked at, which is the queue's own pace.
		[ 0, 1, 2 ].forEach( function () {
			ticked = runPump( ticked );
			order = order.concat( ticked.published );
			ticked.published.forEach( function ( id ) {
				( id === 'four' ? four : id === 'c' ? c : a ).state = PUMP_STATES.DONE;
			} );
			ticked.running = 0;
		} );
		assert.deepStrictEqual( order, [ 'a', 'four', 'c' ],
			'all three published, in the order they are listed' );

		// The button asks the same question, and its label counts the same files.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var click = source.slice( source.indexOf( "dlg.startButton.on( 'click'" ),
			source.indexOf( 'dlg.publishSelectedButton = new' ) );
		assert.ok( /if \( paused && jobs\.length && !jobs\.filter\( eligibleSoon \)\.length \) \{\s*reportWhyNothingGoes\(\);/
			.test( click ), 'Publish reports only when nothing can go soon' );
		assert.ok( /var readyToStart = jobs\.filter\( eligibleSoon \)\.length/.test( source ),
			'and says how many will go, the same way' );
	} );

t( 'a standing request to publish does not survive a reload', function () {
	// publishNow is an answer to a question asked a moment ago. setState saves
	// the whole job, so it reaches storage whether or not anyone meant it to,
	// and a tab opened tomorrow would otherwise put files on Commons with
	// nobody watching. The queue's own rule is that publishing is always asked
	// for.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var boot = source.slice( source.indexOf( 'jobs = stored;' ),
		source.indexOf( 'jobs = stored;' ) + 3000 );
	assert.ok( /if \( job\.publishNow \) \{[\s\S]{0,120}delete job\.publishNow/.test( boot ),
		'the flag is dropped when the queue comes back' );
} );

t( 'a file stopped half way carries on from its checkpoint after a reload', function () {
	// Found 2026-10-16. The start-up pass dropped every filekey with no size
	// recorded, a rule meant for records older than the size, and the
	// checkpoint written after a middle chunk has no size by design. So a
	// 700 MB file closed at 60% went again from its first byte. Run here, cut
	// out of the source, over what IndexedDB holds when the page comes back.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var from = source.indexOf( '\t\tjobs.forEach( function ( job ) {\n' +
			'\t\t\t// No licence is chosen here.' ),
		to = source.indexOf( '\t\t// Before the interface, so that anything the mount' );
	assert.ok( from !== -1 && to > from, 'could not cut the start-up pass' );
	// The checkpoint after the third 32 MiB chunk of a 700 MiB video, as the
	// tab was closed.
	var half = { id: 'half', state: 'uploading', filekey: '1abc.def.webm',
			offset: 100663296, stashedSize: 0, meta: { filename: 'Long.webm' } },
		// What the version before the size was recorded could leave behind,
		// a key for part of a file with its offset cleared, called finished.
		old = { id: 'old', state: 'stashed', filekey: '1old.key.jpg', offset: 0,
			stashedSize: 0, meta: { filename: 'Museu.jpg' } },
		whole = { id: 'whole', state: 'stashed', filekey: '1all.key.jpg', offset: 0,
			stashedSize: 1234, meta: { filename: 'Whole.jpg' } },
		saved = [];
	new Function( 'jobs', 'saved', 'lib', [
		'var STATES = lib.STATES, CUSTOM_LICENSE = lib.CUSTOM_LICENSE,',
		'	fullyStashed = lib.fullyStashed;',
		'function saveJob( job ) { saved.push( job.id ); }',
		// None of these carries a message about a login.
		'function forgetSessionError() { return false; }',
		source.slice( from, to )
	].join( '\n' ) )( [ half, old, whole ], saved, lib );
	assert.deepStrictEqual( [ half.filekey, half.offset ], [ '1abc.def.webm', 100663296 ],
		'the checkpoint keeps its key and the byte it carries on from' );
	assert.ok( !lib.fullyStashed( half ), 'and half a file is never a finished stash' );
	assert.strictEqual( half.state, 'new', 'so it waits to be sent, not to be published' );
	assert.deepStrictEqual( [ old.filekey, old.state ], [ null, 'new' ],
		'a key with neither a size nor an offset is still not trusted, and the ' +
		'file is sent again' );
	assert.deepStrictEqual( [ whole.filekey, whole.state ], [ '1all.key.jpg', 'stashed' ],
		'a finished stash stays as it is' );
	assert.ok( saved.indexOf( 'whole' ) === -1 && saved.indexOf( 'half' ) !== -1,
		'and only what changed is written back' );
} );

t( 'a file left on another licence template with its box empty is still held after a reload',
	function () {
		// Found 2026-10-23. The start-up pass gave such a file CC BY-SA 4.0 as
		// the uploader's own work and wrote it so, on any page of Commons, by
		// a repair meant for the defaults of August. Its row had held it for
		// its licence and said why, and the next Publish put NASA photographs
		// on Commons as the uploader's own, under a licence nobody chose.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		var from = source.indexOf( '\t\tjobs.forEach( function ( job ) {\n' +
				'\t\t\t// No licence is chosen here.' ),
			to = source.indexOf( '\t\t// Before the interface, so that anything the mount' );
		assert.ok( from !== -1 && to > from, 'could not cut the start-up pass' );
		var nasa = { id: 'nasa', state: 'stashed', filekey: '1moon.key.jpg', offset: 0,
				stashedSize: 1234, meta: { filename: 'Moon from Apollo 11.jpg',
					description: 'The Moon', author: 'NASA',
					source: 'https://images.nasa.gov', categories: [ 'Moon' ],
					license: lib.CUSTOM_LICENSE, licenseCustom: '' } },
			saved = [];
		new Function( 'jobs', 'saved', 'lib', [
			'var STATES = lib.STATES, CUSTOM_LICENSE = lib.CUSTOM_LICENSE,',
			'	fullyStashed = lib.fullyStashed;',
			'function saveJob( job ) { saved.push( job.id ); }',
			'function forgetSessionError() { return false; }',
			source.slice( from, to )
		].join( '\n' ) )( [ nasa ], saved, lib );
		assert.deepStrictEqual( [ nasa.meta.license, saved,
			lib.validateBatch( [ nasa ], {} ).noLicense ], [ lib.CUSTOM_LICENSE, [], [ nasa ] ],
		'THE BUG: it came back as self|cc-by-sa-4.0, was written so, and was no ' +
			'longer held for the template its box is waiting for' );
	} );

ta( 'a file whose publish was out when the page went away is asked about before its name',
	function () {
		// Found 2026-10-23. The start-up pass put such a file back to waiting
		// without asking, though MediaWiki finishes a publish it has received.
		// The name check then found the photograph that publish had put on
		// Commons, and wrote its version over the one alreadyPublished() tells
		// this file's own publish apart by. So the row called the name taken by
		// a file of the user's own, and "Publish anyway" sent the photograph
		// again as a new version of itself.
		var made = '2026-10-23T10:00:00Z',
			answer = gate(),
			writes = [],
			out = { id: 'p', state: 'publishing', filekey: 'K1', offset: 0,
				stashedSize: 157286400, takenVersion: '', stored: true,
				meta: { filename: 'Bridge.jpg' } },
			waiting = { id: 'q', state: 'stashed', filekey: 'K2', offset: 0,
				stashedSize: 10, meta: { filename: 'Quay.jpg' } },
			page = { idb: fakeIndexedDB( jobStore( [ out, waiting ], writes ) ),
				// What Commons holds now, the version that lost publish made.
				onCommons: { 'Bridge.jpg': made },
				fetch: function () {
					return Promise.resolve( { ok: true } );
				},
				api: { get: function ( params ) {
					return params.meta === 'userinfo' ? unanswered() :
						answer.then( function () {
							return { query: { pages: [ { imageinfo: [ { user: 'Wilfredor',
								timestamp: made, url: 'https://upload.wikimedia.org/b.jpg' } ] } ] } };
						} );
				} } },
			h = bootHarness( page ),
			job;
		return page.done.then( afterWrites ).then( function () {
			job = h.jobs().filter( function ( one ) {
				return one.id === 'p';
			} )[ 0 ];
			assert.deepStrictEqual( [ job.state, writes, page.titles, h.beyondRecall( job ) ],
				[ 'publishing', [], [ [ 'q' ] ], true ],
				'THE BUG: it was put back to waiting at once and its name asked ' +
				'about, and while the answer is out it is still publishing, out of ' +
				'the name check and out of reach of the bin' );
			answer.open();
			return afterWrites();
		} ).then( function () {
			assert.deepStrictEqual( [ job.state, job.pageTitle, writes, page.dropped,
				page.titles ], [ 'done', 'Bridge.jpg', [ 'p done' ], [ 'p' ], [ [ 'q' ] ] ],
			'THE BUG: Commons holds it, so it is published, its kept copy goes, ' +
				'and there is no name left to ask about' );
			// One that had not landed waits on the server, and only then is its
			// name asked about.
			var lost = { id: 'r', state: 'publishing', filekey: 'K3', offset: 0,
					stashedSize: 10, takenVersion: '', meta: { filename: 'Road.jpg' } },
				lostWrites = [],
				again = { idb: fakeIndexedDB( jobStore( [ lost ], lostWrites ) ),
					api: { get: function ( params ) {
						return params.meta === 'userinfo' ? unanswered() :
							Promise.resolve( { query: { pages: [ { missing: true } ] } } );
					} } };
			bootHarness( again );
			return again.done.then( afterWrites ).then( function () {
				return [ again, lostWrites ];
			} );
		} ).then( function ( result ) {
			assert.deepStrictEqual( [ result[ 1 ], result[ 0 ].titles ],
				[ [ 'r stashed' ], [ [ 'r' ] ] ],
				'one Commons does not hold waits on the server, and its name is ' +
				'asked about once the answer is in' );
		} );
	} );

t( 'a dead session stops everything, once, and blames no file', function () {
	// Reported 2026-09-20 with a batch of a hundred and fifty CT scans. Only
	// the PUBLISH path knew what assertuserfailed meant. Sending files ahead
	// of time treated it as one more reason THIS file could not be sent, wrote
	// it on the row and moved to the next, and since that path ignores
	// `paused` by design it burned through the whole batch in seconds. A
	// hundred and forty rows each said "You are no longer logged in".
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var died = source.slice( source.indexOf( 'function sessionDied' ),
		source.indexOf( 'function sessionBack' ) );
	assert.ok( died.length > 400, 'the slice must still hold sessionDied' );
	assert.ok( /sessionLost = true;[\s\S]{0,80}paused = true/.test( died ),
		'the queue stops' );
	assert.ok( /other\.publishNow = false/.test( died ),
		'every standing request is withdrawn with the pause' );
	assert.ok( !/rows\[ other\.id \]\.check/.test( died ),
		'the selection is not touched, so one click asks again' );
	assert.ok( !/prestashFailed/.test( died ),
		'and no file is marked as having failed: the session did, not the file' );

	// BOTH transports have to recognise it, through the one test.
	var codes = source.slice( source.indexOf( 'function sessionCode' ),
		source.indexOf( 'function sessionCode' ) + 320 );
	[ 'assertuserfailed', 'notloggedin', 'assertnameduserfailed' ].forEach( function ( c ) {
		assert.ok( codes.indexOf( c ) !== -1, c + ' means the login, not the file' );
	} );
	assert.strictEqual( ( source.match( /\n\t+sessionDied\( job \);/g ) || [] ).length, 2,
		'the publish path and the sending ahead of time path' );
	var pre = source.slice( source.indexOf( 'function prestashJob' ),
		source.indexOf( 'function notReadyReason' ) );
	assert.ok( pre.indexOf( 'sessionCode( code )' ) < pre.indexOf( 'job.prestashFailed = true' ),
		'and it is asked BEFORE the file is blamed' );

	// Nothing may be sent ahead of time while the login is gone. That path
	// ignores `paused` on purpose, so this is the only thing that stops it.
	var elig = source.slice( source.indexOf( 'function stashEligible' ),
		source.indexOf( 'function stashEligible' ) + 700 );
	assert.ok( /if \( sessionLost \)[\s\S]{0,240}return false/.test( elig ) );

	// And logging back in has to clear what the dead session left behind, or
	// every row it touched keeps a message about a login that is now fine.
	var back = source.slice( source.indexOf( 'function forgetSessionError' ),
		source.indexOf( 'function sessionCode' ) );
	assert.ok( back.length > 400, 'the slice must still hold it' );
	assert.ok( /clearError\( job \)/.test( back ) &&
		/job\.prestashFailed = false/.test( back ),
	'the message goes, the refusal goes, and the file is untouched' );
	// Matched on the TEXT as well as on the flag. The rows that suffered this
	// were written by a version that had no flag, and a hundred and forty of
	// them kept saying it long after the login was fine.
	assert.ok( /assertuserfailed\|assertnameduserfailed\|notloggedin/.test( back ),
		'including the messages an older version wrote' );
	assert.strictEqual( ( source.match( /\n\t+sessionBack\(\);/g ) || [] ).length, 2,
		'Publish and publishing a ticked group both answer it' );
	// And the ones already stored are taken off when the queue comes back,
	// because nothing else will ever clear them.
	var boot2 = source.slice( source.indexOf( 'jobs = stored;' ) );
	assert.ok( /forgetSessionError\( job \)/.test( boot2 ),
		'a message about a login two sessions ago does not survive a reload' );
} );

t( 'and the queue really does stop sending', function () {
	// Executed, not read. Three transports and a hundred and fifty files is
	// how a dead session became a hundred and fifty error messages.
	function batch() {
		var out = [];
		for ( var i = 0; i < 10; i++ ) {
			// nameChecked, because sending ahead of time waits for the name
			// check and would otherwise refuse for that reason instead.
			out.push( pumpFile( 'f' + i, { nameChecked: true } ) );
		}
		return out;
	}
	var live = pumpState( batch(), true );
	live.prestash = true;
	live = runPump( live );
	assert.ok( live.jobs.filter( function ( j ) {
		return j.state === PUMP_STATES.UPLOADING;
	} ).length > 0, 'ordinarily the files go up while the queue waits' );

	var dead = pumpState( batch(), true );
	dead.prestash = true;
	dead.sessionLost = true;
	dead = runPump( dead );
	assert.deepStrictEqual( dead.jobs.filter( function ( j ) {
		return j.state !== PUMP_STATES.NEW;
	} ), [], 'and not one of them moves once the login is gone' );
	assert.deepStrictEqual( dead.published, [] );
} );

t( 'pressing Publish after logging in again answers the banner even when nothing can go',
	function () {
		// Found 2026-10-23. The banner says "Log in again in another tab, come
		// back and press Publish". With no file ready yet, none of them
		// described, the press ran the batch report and returned before the
		// queue started, which was the only place the dead session was
		// answered. The banner stayed, and nothing was sent ahead of time again
		// until a later press happened to start the queue.
		function undescribed( id ) {
			var job = pumpFile( id, { nameChecked: true } );
			job.meta.description = '';
			return job;
		}
		function lastDrawn( state ) {
			return state.drawn[ state.drawn.length - 1 ];
		}
		var told = undescribed( 'a' );
		told.sessionError = true;
		told.error = 'Paused, you are no longer logged in';
		var back = pumpState( [ told, undescribed( 'b' ) ], true );
		back.sessionLost = true;
		back.prestash = true;
		var h = pressHarness( back );
		h.press();
		assert.strictEqual( h.sessionLost(), false, 'THE BUG: the login was still called lost' );
		assert.deepStrictEqual( [ lastDrawn( back ), told.error, h.sentAhead() ],
			[ 'logged in', null, [ 'a', 'b' ] ],
			'the banner goes, the row stops saying it, and the files go up ahead of time again' );
		assert.deepStrictEqual( [ h.paused(), back.reported, back.published ], [ true, 1, [] ],
			'while the queue still waits, the report says why, and nothing is published' );

		// The ticked files answer it the same way when none of them can go.
		var ticked = pumpState( [ undescribed( 'c' ), undescribed( 'd' ) ], true );
		ticked.sessionLost = true;
		ticked.prestash = true;
		ticked.ticked = [ 'c' ];
		var g = pressHarness( ticked );
		g.press();
		assert.deepStrictEqual(
			[ g.sessionLost(), lastDrawn( ticked ), g.sentAhead(), g.paused(), ticked.published ],
			[ false, 'logged in', [ 'c', 'd' ], true, [] ],
			'THE BUG: only a ticked file that could go answered it' );
		assert.ok( /^None of the ticked files can go yet/.test( ticked.notices[ 0 ] ),
			ticked.notices.join( ' | ' ) );

		// A press that starts the queue answers it as it always did.
		var ready = pumpState( [ pumpFile( 'e' ) ], true );
		ready.sessionLost = true;
		var go = pressHarness( ready );
		go.press();
		assert.deepStrictEqual( [ go.sessionLost(), go.paused(), ready.published ],
			[ false, false, [ 'e' ] ] );

		// While the queue runs the press is Pause, and answers nothing. A dead
		// session always leaves the queue waiting, so this is set up by hand.
		var running = pumpState( [ pumpFile( 'f' ) ], false );
		running.sessionLost = true;
		var pause = pressHarness( running );
		pause.press();
		assert.deepStrictEqual( [ pause.paused(), pause.sessionLost() ], [ true, true ] );
	} );

t( 'and it publishes while the queue is waiting, which is the whole point',
	function () {
		// The test above only read the source, and the source said the right
		// thing. pump() then wrapped its publish loop in "if ( !paused )", so
		// ready() was never asked about a paused queue at all and Retry,
		// "Publish anyway" and publishing a ticked group all did nothing until
		// Publish was pressed as well. Run the real queue instead of reading it.
		var live = pumpState( [ pumpFile( 'one' ), pumpFile( 'two' ) ], true );
		live = runPump( live );
		assert.deepStrictEqual( live.published, [],
			'a paused queue still publishes nothing on its own' );

		live.jobs[ 1 ].publishNow = true;
		live = runPump( live );
		assert.deepStrictEqual( live.published, [ 'two' ],
			'THE BUG: the one file asked for goes, and it goes now' );
		assert.strictEqual( live.paused, true, 'and the rest keeps waiting' );
	} );

ta( 'a session that is gone when the workspace opens is said once, before anything is sent',
	function () {
		// Found 2026-10-23. The question went out with the assertion every
		// request of this tool carries, so a dead session was refused with
		// assertuserfailed instead of being answered with another name, and
		// the code that says so never ran. The presets then failed to load and
		// every file added was held for that, with the login never named.
		function opened( code ) {
			var page = { idb: fakeIndexedDB( jobStore( [] ) ),
				api: { get: function ( params ) {
					return params.meta !== 'userinfo' ? unanswered() :
						fakeDeferred().reject( code, { error: { code: code } } ).promise();
				} } };
			bootHarness( page );
			return page.done.then( function () {
				return page;
			} );
		}
		return Promise.all( [ opened( 'assertuserfailed' ), opened( 'assertnameduserfailed' ),
			opened( 'http' ), opened( 'maxlag' ) ] ).then( function ( pages ) {
			assert.deepStrictEqual( pages.map( function ( page ) {
				return [ page.calls.indexOf( 'sessionDied' ) !== -1,
					page.notices.filter( function ( text ) {
						return /not logged in on this page/.test( text );
					} ).length ];
			} ), [ [ true, 1 ], [ true, 1 ], [ false, 0 ], [ false, 0 ] ],
			'THE BUG: a login that is gone was never said, and a dropped connection ' +
				'or a busy wiki says nothing about the login' );
		} );
	} );

t( 'the main action is named after what it does to the files', function () {
	// "Start queue" named the machinery. With the bytes going up on their own,
	// this button is the publish step, and the count is the number people are
	// surprised by afterwards.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /'Publish ' \+ plural\( readyToStart, 'file' \)/.test( source ),
		'it says how many are actually ready' );
	assert.ok( /setLabel\( !paused \? 'Pause'/.test( source ) );
	// And every sentence that tells the user to press it says the same word.
	assert.ok( !/press Start queue/.test( source ) && !/'Start queue'/.test( source ),
		'an interface that renames a button must rename what it calls it' );
} );

t( 'the queue controls belong to the queue screen, not to settings', function () {
	// With settings open there is no queue to drive, so the picker and the
	// toolbar must not be on screen inviting work that does not apply.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var ws = source.slice( source.indexOf( 'function buildWorkspace()' ),
		source.indexOf( 'function mountWorkspace()' ) );
	var queue = ws.slice( ws.indexOf( 'dlg.$queue = $(' ),
		ws.indexOf( 'dlg.content.$element.append(' ) );
	[ 'dlg.picker', '$sticky', 'dlg.$list', 'dlg.$listHead' ].forEach( function ( part ) {
		assert.ok( queue.indexOf( part ) !== -1, part + ' must sit inside the queue screen' );
	} );
	assert.ok( ws.indexOf( 'dlg.showScreen = function' ) !== -1,
		'one place decides which screen is up' );
} );

t( 'the workspace lives on a real page, not in a modal', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.strictEqual( lib.WORKSPACE_PAGE, 'Special:BlankPage/batch-upload' );
	// The only mention left should be the comment explaining why it went.
	assert.strictEqual( ( source.match( /OO\.ui\.ProcessDialog/g ) || [] ).length, 1,
		'no dialog shell should remain, only the note about removing it' );
	assert.strictEqual( source.indexOf( 'new OO.ui.WindowManager' ), -1,
		'and no window manager to hold one' );
} );

t( 'nothing to say is written as nothing, not as an empty English template', function () {
	// Met on a real file page: {{Information}} with no |description= at all.
	// Reading it into the fields and writing it back added
	// |description={{en|1=}}, an empty English description on a page that
	// never had one.
	var page = [
		'=={{int:filedesc}}==',
		'{{Information',
		'|source={{Own work}}',
		'|date=2026-03-28',
		'|author=[[User:Someone|Someone]]',
		'}}',
		'',
		'=={{int:license-header}}==',
		'{{self|cc-by-4.0}}'
	].join( '\n' );
	var back = lib.fieldsFromWikitext( page, {} ),
		out = lib.buildWikitext( { meta: back.meta } );
	assert.ok( out.indexOf( '{{en|1=}}' ) === -1, out );
	assert.ok( out.indexOf( '|description=\n' ) !== -1,
		'the parameter is still offered, with nothing in it' );
	assert.strictEqual( lib.buildWikitext( { meta: lib.fieldsFromWikitext( out, {} ).meta } ),
		out, 'and reading it again changes nothing' );
} );

t( 'an empty description read back keeps the language the file already had', function () {
	// Found 2026-10-16. An empty description is written as nothing, which says
	// nothing about its language, and the reader answered English. So a
	// Spanish file with no description yet went to the code tab and back, its
	// language box came back as English, and the Spanish typed next was
	// published as English.
	var meta = { template: 'Information', lang: 'es',
			descriptions: [ { lang: 'es', text: '' } ],
			license: 'self|cc-by-sa-4.0', categories: [] },
		page = lib.buildWikitext( { meta: meta } ),
		back = lib.fieldsFromWikitext( page, meta );
	assert.deepStrictEqual( { lang: back.meta.lang, descriptions: back.meta.descriptions },
		{ lang: 'es', descriptions: [] },
		'THE BUG: it came back as en, and nothing is invented to hold the language' );
	assert.deepStrictEqual( lib.descriptionList( Object.assign( {}, meta, back.meta ) ),
		[ { lang: 'es', text: '' } ], 'so the box the editor shows still says es' );
	assert.strictEqual( lib.fieldsFromWikitext( page, { lang: ' ES ' } ).meta.lang, 'es',
		'written the way every other language is' );
	// Copying from a file on Commons reads with no metadata at all, and that
	// still means English.
	assert.strictEqual( lib.fieldsFromWikitext( page, {} ).meta.lang, 'en' );
	// A description kept as written keeps its mark, and the language of the
	// file is left where it was rather than turned into English.
	var kept = lib.fieldsFromWikitext( page.replace( '|description=\n',
		'|description=plain text\n' ), meta ).meta;
	assert.deepStrictEqual( { lang: kept.lang, descriptions: kept.descriptions },
		{ lang: 'es', descriptions: [ { lang: '', text: 'plain text' } ] } );
} );

t( 'a shift-click ticks a range and leaves no text selected behind it', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var handler = source.slice( source.indexOf( 'Shift-click ticks everything' ),
		source.indexOf( 'this.title = new OO.ui.LabelWidget' ) );
	assert.ok( /Math\.min\( lastTicked, index \)/.test( handler ) &&
		/Math\.max\( lastTicked, index \)/.test( handler ),
		'a range is a range whichever end was clicked first' );
	assert.ok( /removeAllRanges/.test( handler ),
		'shift-clicking across a list also selects the text in it' );
} );

t( 'a shift-click ticks only the rows the filter is showing', function () {
	// Found 2026-10-23. With the filter showing three rows, ticking the first
	// and shift-clicking the last ticked every hidden file between them too,
	// and the next Publish, rename or bin acted on all of them.
	var state = { jobs: filterJobs( 10, { 0: 'nodesc', 5: 'nodesc', 9: 'nodesc' } ) },
		h = filterHarness( state );
	h.redraw();
	h.dlg.onlyProblems.setValue( true );
	h.rows.j0.check.press();
	h.rows.j9.check.press( true );
	assert.deepStrictEqual( h.ticked(), [ 'j0', 'j5', 'j9' ],
		'THE BUG: the seven hidden between them were ticked as well' );
	// And back the same way, which leaves the hidden rows as they were.
	h.rows.j0.check.press();
	h.rows.j9.check.press( true );
	assert.deepStrictEqual( h.ticked(), [], 'a shift-click unticks the range it shows' );
	// With the filter off every row is on screen, so the range is all of it.
	h.dlg.onlyProblems.setValue( false );
	h.rows.j2.check.press();
	h.rows.j6.check.press( true );
	assert.deepStrictEqual( h.ticked(), [ 'j2', 'j3', 'j4', 'j5', 'j6' ],
		'with the filter off, the whole range' );
} );

t( 'a tick the tool takes away leaves a file Publish was asked for still asked for',
	function () {
		// Found 2026-10-23. Thirty files ticked and Publish pressed with the
		// queue waiting. They go one after another, so the files after the
		// first waited with the request on them, and opening the filter to
		// look at the two that could not go unticked the rest. Each untick
		// went through the handler that takes the request back, so once the
		// first file had landed nothing more went, and nothing said why.
		var state = { jobs: filterJobs( 10, { 8: 'name', 9: 'name' } ) },
			h = filterHarness( state ),
			going = [ 'j0', 'j1', 'j2', 'j3', 'j4', 'j5', 'j6', 'j7' ];
		h.redraw();
		state.jobs.forEach( function ( job ) {
			h.rows[ job.id ].check.press();
		} );
		// What "Publish the ticked files" does with the eight that can go.
		going.forEach( function ( id ) {
			h.job( id ).publishNow = true;
		} );
		h.dlg.onlyProblems.setValue( true );
		assert.deepStrictEqual( [ h.ticked(), h.asked() ], [ [ 'j8', 'j9' ], going ],
			'THE BUG: hiding the eight unticked them, and that withdrew all eight' );

		// The bar's naming remedy ticks the files of its cause and unticks
		// every other one, which is not a refusal either.
		h.dlg.onlyProblems.setValue( false );
		going.forEach( function ( id ) {
			h.rows[ id ].check.press();
		} );
		h.remedy( 'name' );
		assert.deepStrictEqual( [ h.ticked(), h.asked(), !!state.naming ],
			[ [ 'j8', 'j9' ], going, true ], 'THE BUG: naming two files withdrew eight' );

		// Switching the filter resets the box above the list, which unticks
		// every row on screen when it was ticked. A file asked for whose name
		// was then refused is one of those rows.
		h.job( 'j7' ).ok = false;
		h.job( 'j7' ).cause = 'name';
		h.redraw();
		h.dlg.onlyProblems.setValue( true );
		h.dlg.headSelectAll.press();
		assert.deepStrictEqual( h.ticked(), [ 'j7', 'j8', 'j9' ] );
		h.dlg.onlyProblems.setValue( false );
		assert.deepStrictEqual( [ h.ticked(), h.asked() ], [ [], going ],
			'THE BUG: switching the filter off withdrew it' );

		// A hand still says no, on one box, across a shift-click range and on
		// the box above the list.
		h.rows.j0.check.press();
		h.rows.j0.check.press();
		assert.strictEqual( h.job( 'j0' ).publishNow, false, 'one box unticked by hand' );
		[ 'j1', 'j2', 'j3' ].forEach( function ( id ) {
			h.rows[ id ].check.press();
		} );
		h.rows.j1.check.press();
		h.rows.j3.check.press( true );
		assert.deepStrictEqual( h.asked(), [ 'j4', 'j5', 'j6', 'j7' ],
			'a range unticked with a shift-click' );
		h.dlg.headSelectAll.press();
		h.dlg.headSelectAll.press();
		assert.deepStrictEqual( [ h.ticked(), h.asked() ], [ [], [] ],
			'and the box above the list unticked by hand' );
	} );

t( 'a file unticked by hand while it is being sent is not asked for again by its retry',
	function () {
		// Found 2026-10-23. With the queue waiting, files were ticked and
		// "Publish the ticked files" pressed, and one of them was unticked
		// while its bytes went up, which is how a request is taken back. The
		// attempt had taken the request off the file as it began, so the
		// untick found nothing to take, and when the connection dropped the
		// retry gave the request back. The file was published seconds later
		// with its box empty. The real box handler and the real processJob,
		// sharing the one record of what an attempt was asked for.
		var asked = {},
			state = { jobs: filterJobs( 5, { 4: 'name' } ), askedNow: asked },
			f = filterHarness( state ),
			landing = [],
			h = processHarness( { askedNow: asked, stash: function () {
				var answer = fakeDeferred();
				landing.push( answer );
				return answer.promise( { abort: function () {} } );
			} } ),
			going = state.jobs.slice( 0, 4 );
		f.redraw();
		going.forEach( function ( job ) {
			f.rows[ job.id ].check.press();
			job.meta = { filename: job.id + '.jpg' };
			job.publishNow = true;             // what "Publish the ticked files" does
			h.processJob( job );
		} );
		// j0 and j3 unticked by hand while their bytes go up, and the filter
		// hides j1 and j2, which unticks them as the tool. None is ticked now.
		f.rows.j0.check.press();
		f.rows.j3.check.press();
		f.dlg.onlyProblems.setValue( true );
		[ 0, 1, 2 ].forEach( function ( i ) {
			landing[ i ].reject( 'http', {} );     // the connection drops
		} );
		// And j3 was given a new Location, so its bytes are sent again.
		going[ 3 ].bytesGeneration = 1;
		landing[ 3 ].resolve( { filekey: 'K', warnings: null } );
		assert.deepStrictEqual( going.map( function ( job ) {
			return job.id + ' ' + job.state + ( job.publishNow ? ', asked for' : '' );
		} ), [ 'j0 new', 'j1 new, asked for', 'j2 new, asked for', 'j3 new' ],
		'THE BUG: j0 was asked for again by its retry. Only a hand takes it back, ' +
			'and the same way for a file sent again' );

		// A lost login takes back the request an attempt holds, as it takes
		// back every other one, and a binned file leaves none behind.
		var died = { id: 'd', state: lib.STATES.NEW, attempts: 0, publishNow: true,
				meta: { filename: 'D.jpg' } },
			at = landing.length;
		h.processJob( died );
		runPump( { jobs: [ died ], paused: false, running: 0, STATES: lib.STATES,
			blobs: {}, askedNow: asked } ).sessionDied();
		landing[ at ].reject( 'http', {} );
		assert.deepStrictEqual( [ died.state, died.publishNow ], [ 'new', false ],
			'a request the login took back is not given back by the retry' );
		var gone = { id: 'gone', state: lib.STATES.NEW, meta: { filename: 'Gone.jpg' } };
		asked.gone = true;
		undoHarness( { jobs: [ gone ], askedNow: asked } ).removeJobs( [ gone ], 'Gone.jpg' );
		assert.strictEqual( asked.gone, undefined, 'a binned file leaves no request behind' );

		// A new name takes back what "Publish anyway" asked for, since that
		// answered the old name, and so it does from an attempt under way.
		// The real handler of the name box.
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		function cut( from, to ) {
			var a = source.indexOf( from ),
				b = source.indexOf( to, a );
			assert.ok( a !== -1 && b > a, 'could not cut ' + from );
			return source.slice( a, b );
		}
		var rename = new Function( 'lib', 'askedNow', [
				'var STATES = lib.STATES, fullyStashed = lib.fullyStashed;',
				'function logEvent() {}',
				'function saveJob() {}',
				'function forgetNameVerdicts() {}',
				'function checkTitles() {}',
				'function refreshCategoriesUsed() {}',
				'function pump() {}',
				cut( '\tfunction clearError( job ) {', '\tfunction setState( job, state ) {' ),
				'return function ( job, name ) {',
				'    var m = job.meta, row = { syncing: false,',
				'        refreshPreview: function () {}, refreshStatus: function () {} };',
				cut( '\t\tfunction onChange( key, getter ) {',
					'\t\t// The box is being created from m.filename' ),
				'    onChange( "filename", function () { return name; } )();',
				'};'
			].join( '\n' ) )( lib, asked ),
			answered = { id: 'p', state: lib.STATES.NEW, attempts: 0, publishNow: true,
				ignorewarnings: true, meta: { filename: 'Old.jpg' } };
		at = landing.length;
		h.processJob( answered );
		rename( answered, 'New.jpg' );
		landing[ at ].reject( 'http', {} );
		assert.deepStrictEqual( [ answered.state, answered.publishNow, answered.ignorewarnings ],
			[ 'new', false, false ], 'a new name takes back what "Publish anyway" asked for' );
	} );

t( 'ticking many rows at once draws the summary once', function () {
	// Found 2026-10-23. Every tick drew the summary again, and drawing it
	// reads the whole list several times over. The box above the list, a
	// shift-click, the naming remedy in the bar and the filter unticking
	// what it hides all changed the rows one at a time, so ticking a
	// thousand files drew it a thousand times and the page stood still for
	// seconds.
	var state = { jobs: filterJobs( 40, { 30: 'name', 31: 'name', 32: 'nodesc' } ) },
		h = filterHarness( state );
	h.redraw();
	function draws( act ) {
		var before = state.summaries || 0;
		act();
		return ( state.summaries || 0 ) - before;
	}
	assert.deepStrictEqual( [ draws( h.dlg.headSelectAll.press ), h.ticked().length ],
		[ 1, 40 ], 'THE BUG: the box above the list drew it once for every row' );
	assert.strictEqual( draws( h.dlg.headSelectAll.press ), 1, 'and unticking them' );

	// A hand on one box still draws at once. A shift-click draws for the box
	// it pressed, which is read before the range is ticked, and once for
	// the range.
	assert.strictEqual( draws( function () {
		h.rows.j0.check.press();
	} ), 1, 'one box' );
	assert.deepStrictEqual( [ draws( function () {
		h.rows.j20.check.press( true );
	} ), h.ticked().length ], [ 2, 21 ], 'THE BUG: a shift-click drew it once a row' );

	// The remedy draws once, before it opens the naming panel on the files.
	var drawnWhenOpened = null;
	h.dlg.renameButton.emit = function () {
		drawnWhenOpened = state.summaries;
	};
	var before = state.summaries;
	h.remedy( 'name' );
	assert.deepStrictEqual( [ state.summaries - before, drawnWhenOpened, h.ticked() ],
		[ 1, before + 1, [ 'j30', 'j31' ] ],
		'THE BUG: naming two files drew it once for each of the twenty one it unticked' );

	// The filter unticks what it hides in one go, and the box above the list
	// it then resets in another.
	h.dlg.headSelectAll.press();
	assert.deepStrictEqual( [ draws( function () {
		h.dlg.onlyProblems.setValue( true );
	} ), h.shown(), h.ticked() ], [ 2, [ 'j30', 'j31', 'j32' ], [] ],
	'THE BUG: switching the filter on drew it once for every row it hid' );

	// A loop inside another draws nothing of its own, and one that throws
	// half way still has what it changed drawn.
	assert.strictEqual( draws( function () {
		h.ticksAtOnce( function () {
			h.rows.j30.check.setSelected( true );
			h.ticksAtOnce( function () {
				h.rows.j31.check.setSelected( true );
			} );
			h.rows.j32.check.setSelected( true );
		} );
	} ), 1, 'nested, it is drawn once, when the outer loop ends' );
	assert.strictEqual( draws( function () {
		assert.throws( function () {
			h.ticksAtOnce( function () {
				h.rows.j30.check.setSelected( false );
				throw new Error( 'half way' );
			} );
		}, /half way/ );
	} ), 1, 'and a loop that throws is drawn as far as it got' );
} );

t( 'nothing opens the whole batch at once', function () {
	// A mass-expand only ever existed because something else opened every
	// offending row: first "Check batch", then the report that replaced it.
	// One press of Publish on a batch with no licences meant a hundred and
	// fifty open forms and a second control whose only job was shutting them.
	// The report opens the one row it takes you to; the filter shows the rest.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( source.indexOf( 'expandButton' ) === -1,
		'no control exists whose job is closing rows the tool opened' );
	var opens = source.match( /\.setExpanded\(/g ) || [];
	assert.strictEqual( opens.length, 2,
		'one row toggling itself, and the report opening the row it focuses' );
	var report = source.slice( source.indexOf( 'function reportWhyNothingGoes' ),
		source.indexOf( 'dlg.clearButton = new' ) );
	assert.ok( report.indexOf( 'offenders.forEach' ) === -1,
		'the report must not open a row per offender' );
	assert.ok( /rows\[ offenders\[ 0 \]\.id \]\.setExpanded\( true \)/.test( report ),
		'it opens the row it focuses, so the advice and the screen agree' );
	assert.ok( report.indexOf( 'focusJob( offenders[ 0 ] )' ) !== -1,
		'and it still takes the user there' );
} );

t( 'the report Publish gives counts a file with two problems once', function () {
	// Found 2026-10-23. A camera folder of six files whose names Commons
	// refuses, none of them described yet. Each was in two of the report's
	// lists, so the filter offered the 12 files needing attention in a list
	// of six.
	var six = {};
	for ( var i = 0; i < 6; i++ ) {
		six[ i ] = 'name';
	}
	var state = { jobs: filterJobs( 6, six ) },
		h = filterHarness( state );
	state.report = reportOf( { unacceptable: state.jobs.slice( 4 ),
		noDescription: state.jobs.slice() } );
	h.report();
	assert.deepStrictEqual( [ h.dlg.onlyProblems.label, h.flagged().length ],
		[ 'Show only the 6 files needing attention', 6 ],
		'THE BUG: it said 12 over six marked rows' );
	// Each in the place its first problem gives it, since the first is the
	// row the user is taken to and the only one opened.
	assert.deepStrictEqual( [ state.expanded, state.focusedJob ], [ [ 'j4' ], 'j4' ],
		'the first refused name is the row opened, as before' );

	// One file with two problems is one file, and a filter for one file is
	// not offered. It was, saying 2, and left on if it was on.
	var one = { jobs: filterJobs( 1, { 0: 'nolicence' } ) },
		o = filterHarness( one );
	one.report = reportOf( { noLicense: one.jobs.slice(), noDescription: one.jobs.slice() } );
	o.dlg.onlyProblems.setValue( true );
	o.report();
	assert.deepStrictEqual( [ o.dlg.onlyProblems.getValue(), o.dlg.onlyProblems.visible,
		o.dlg.onlyProblems.label ], [ false, false, 'Show only the 1 file needing attention' ],
	'THE BUG: a filter offered for two files, still on' );
} );

t( 'the copy panel opens where it was asked for', function () {
	// It lived at the top of the queue, so pressing the copy button on file
	// three hundred threw the page back to the top, and answering the panel
	// meant scrolling down again to see which file it was talking about.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var door = source.slice( source.indexOf( 'function copyDownFrom(' ),
		source.indexOf( 'function copyDownFrom(' ) + 1400 );
	assert.ok( /row\.panel\.\$element\.after\( dialog\.copyPanel\.panel\.\$element \)/
		.test( door ), 'the panel moves to the row that asked for it' );
	assert.ok( /row && row\.panel\.\$element\.parent\(\)\.length/.test( door ),
		'and a row that is not drawn is not moved next to' );
	var toggle = source.slice( source.indexOf( 'CopyPanel.prototype.toggle' ),
		source.indexOf( 'CopyPanel.prototype.loadExternal' ) );
	assert.ok( /this\.panel\.\$element\.trigger\( 'focus' \)/.test( toggle ),
		'and it takes the focus, so the next Tab is inside it' );
	assert.ok( /tabindex', '-1'/.test( source ),
		'which needs the panel to be focusable without being in the tab order' );
	// The focus goes to the panel, never to a control that acts. A stray
	// Enter on the Copy button would rewrite a hundred files.
	assert.ok( !/this\.apply\.\$element[\s\S]{0,40}focus\(\)/.test( source ) &&
		!/this\.apply\.focus\(\)/.test( source ),
		'nothing focuses the button that writes' );
} );

t( 'the fields ticked to copy are also the fields a preset keeps', function () {
	// Making a preset out of a file took every field the file happened to
	// carry. The copy panel has already asked which fields matter, and "just
	// the licence and the author" is a useful preset where "everything this
	// photograph says" is not. It is also the only route that can make one
	// out of a file already on Commons.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var keep = source.slice( source.indexOf( 'CopyPanel.prototype.savePreset' ),
		source.indexOf( 'CopyPanel.prototype.run =' ) );
	assert.ok( /c\.box\.isSelected\(\)/.test( keep ),
		'it keeps what is ticked, not what the file holds' );
	assert.ok( /this\.plan\(\)\.source/.test( keep ),
		'from whichever source the panel is set to, including one on Commons' );
	assert.ok( /delete meta\.filename/.test( keep ),
		'a preset that renamed every file it touched would be a worse thing' );
	// The editor takes this panel's place rather than jumping to the top of
	// the queue, and it has to be told the place BEFORE the panel steps
	// aside, because the place is this panel's own position in the list.
	assert.ok( /presetFromFields\( meta, this\.panel\.\$element, function \(\) \{[\s\S]{0,140}this\.suspend\(\)/
		.test( keep ),
	'the editor takes this panel\'s place, and is told before it steps aside' );
	// A detour, not an exit. Cancel or Save both land back here with the
	// source, the destination and the ticked fields as they were left.
	assert.ok( /self\.resume\(\)/.test( keep ),
		'leaving the editor by either door comes back here' );
	assert.ok( !/this\.toggle\( false \)/.test( keep ),
		'closing would drop the file it was opened on and the page read from ' +
			'Commons, which are the answers being given when the detour began' );
	assert.ok( /if \( !fields\.length \)[\s\S]{0,160}Tick at least one field to keep/
		.test( keep ), 'an empty preset is refused rather than saved' );
} );

t( 'the two column lists are two columns and never three', function () {
	// Fourteen tick boxes and twelve preset fields ran past the bottom of the
	// screen in one column while half the panel sat empty beside them. The
	// count follows the width there is, with no breakpoint, so a phone gets
	// one column without anything being written down about phones.
	//
	// Measured in Chrome against the real OOUI markup: at a 24em and a 36em
	// panel it is one column, at 44em, 80em and 200em it is two. The 45% half
	// of the floor is what holds it to two. With a plain 18em floor an 80em
	// panel gave four columns, which cuts a list of fourteen into pieces of
	// four and three, and the only thing preventing it was the max-width on
	// the panel, which is not where that rule belongs.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /minmax\( ?max\( ?18em, ?45% ?\), ?1fr ?\)|minmax\(max\(18em,45%\),1fr\)/
		.test( source ), 'the floor is a length or 45%, whichever is larger' );
	assert.ok( !/@media/.test( source ),
		'and no breakpoint, because the panel width is what decides, not the screen' );
	// The rule reaches the group OOUI actually builds. FieldsetLayout puts
	// config.classes on its own element and the items in a child div with
	// this class, so the selector has to cross exactly one level.
	assert.ok( /\.cbu-two-col > \.oo-ui-fieldsetLayout-group\{display:grid/.test( source ),
		'it targets the item container, not the fieldset' );
	assert.ok( /\.cbu-two-col > \.oo-ui-fieldsetLayout-group > \.cbu-span\{grid-column:1\/-1\}/
		.test( source ), 'and the wide ones cross both columns' );

	// The three that need the room, and the one in the copy panel that is a
	// sentence rather than a field name.
	var editor = source.slice( source.indexOf( 'function openPresetEditor' ),
		source.indexOf( 'function renderLicenses' ) );
	[ 'Description', 'Categories', 'Other information' ].forEach( function ( label ) {
		assert.ok( new RegExp( "label: '" + label +
			"', align: 'top',?[\\s\\S]{0,90}cbu-span" ).test( editor ),
		label + ' crosses both columns' );
	} );
	var nameField = source.slice(
		source.indexOf( 'this.nameSeriesField = new OO.ui.FieldLayout' ),
		source.indexOf( 'this.apply = new OO.ui.ButtonWidget' ) );
	assert.ok( /cbu-span/.test( nameField ),
		'and so does the one that renames files, which is a sentence and not ' +
			'one of the fourteen' );
} );

t( 'a preset is applied from the row, not only by dragging onto it', function () {
	// Reported 2026-09-20: applying a preset meant dragging a chip from a bar
	// at the top of the queue onto the row, which past three hundred files is
	// a drag with the list scrolling under the pointer, or ticking the file
	// first and then pressing the chip, which is three steps for one file.
	// Which preset a file carries and which preset to give it are the same
	// question, so the tag that answered the first one now asks the second.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /\$presetTag = \$\( '<button>' \)\.attr\( 'type', 'button' \)/.test( source ),
		'a button, so it is reachable by keyboard and announced as one' );
	assert.ok( /dialog\.pickPresetFor\( row \)/.test( source ),
		'pressing it asks for a preset for that row' );
	var pick = source.slice( source.indexOf( 'dlg.pickPresetFor = function' ),
		source.indexOf( 'function renderPresets(' ) );
	assert.ok( /row\.panel\.\$element\.after\( dlg\.\$presets \)/.test( pick ),
		'and the bar opens under that row, as the copy panel does' );
	assert.ok( /data\( 'cbu-preset-target', row\.job \)/.test( pick ),
		'aimed at that one file' );

	// Opening it from the toolbar means the ticked files again. A bar still
	// aimed at a row, reached from the top, would say one thing and do another.
	var button = source.slice( source.indexOf( "dlg.presetButton.on( 'click'" ),
		source.indexOf( 'dlg.refreshPresetPanels = ' ) );
	assert.ok( /removeData\( 'cbu-preset-target' \)/.test( button ),
		'the toolbar clears the aim' );
	assert.ok( /dlg\.\$stickyPanels\.append\( dlg\.\$presets \)/.test( button ),
		'and puts the panel under the bar that was pressed' );
	assert.ok( !/scrollIntoView/.test( button ),
		'with nothing to scroll to, because that bar is already on screen' );

	// A file taken out of the queue while the bar stood open is not a file to
	// write to.
	var target = source.slice( source.indexOf( 'function presetTargetOf' ),
		source.indexOf( 'function renderPresetBar' ) );
	assert.ok( /jobs\.indexOf\( job \) !== -1/.test( target ),
		'a removed file stops being the target' );
} );

t( 'the empty preset tag appears only when it offers something', function () {
	// The same word on three hundred rows, opening a panel that says "you
	// have none yet", is noise with nothing behind it. And a file already on
	// Commons has nothing left to apply a preset to.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var tag = source.slice( source.indexOf( 'Row.prototype.refreshPresetTag' ),
		source.indexOf( 'Row.prototype.refreshPresetTag' ) + 1600 );
	assert.ok( /applicablePresets\(\)\.length > 0 &&\s*this\.job\.state !== STATES\.DONE/
		.test( tag ),
	'shown only with a preset to offer and a file to offer it to' );
	// And the default one is not something to offer: every new file is already
	// made from it, so a tag whose whole panel is that one chip opens onto
	// nothing that can change the file.
	var which = source.slice( source.indexOf( 'function applicablePresets()' ),
		source.indexOf( 'function makeDefault' ) );
	assert.ok( /return !preset\.isDefault/.test( which ),
		'the default is what a file starts from, not something to apply' );
	assert.ok( /cbu-preset-tag-empty/.test( tag ) &&
		/removeClass\( 'cbu-preset-tag-empty' \)/.test( tag ),
		'and the two states are one control, not two' );
	// Saving the first preset has to light them up, deleting the last has to
	// put them away, and neither goes through the row.
	var refresh = source.slice( source.indexOf( 'function refreshPresetPanels' ),
		source.indexOf( 'function closePresetEditor' ) );
	assert.ok( /rows\[ id \]\.refreshPresetTag\(\)/.test( refresh ),
		'so the rows are told when the preset list changes' );
} );

t( 'the copy panel asks two questions and both look like questions', function () {
	// Reported 2026-09-20: the sentence at the top said 'Copy from "0001.jpg"
	// to 79 files below it' and directly under it sat a field headed "Or copy
	// from a file already on Commons". The panel named its source and offered
	// a different one in the next line. The destination underneath was
	// already a question with two answers; the source was a question with one
	// answer and a loose alternative hanging off it.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var ctor = source.slice( source.indexOf( 'function CopyPanel()' ),
		source.indexOf( 'function seriesBase' ) );
	assert.ok( /label: 'Copy onto', align: 'top'/.test( ctor ) &&
		/label: 'Its name on Commons', align: 'top'/.test( ctor ),
		'the destination, and the name of a file on Commons, asked the same way' );
	// Order on screen: the name on Commons, onto what, then which fields. Only
	// one of the first two is shown at a time. The question of where it
	// copies from was taken off on 2026-10-23, see the test of the two doors.
	var nameAt = ctor.indexOf( 'this.fromCommonsField.$element' ),
		ontoAt = ctor.indexOf( 'this.ontoField.$element' ),
		fieldsAt = ctor.indexOf( 'this.fieldset.$element' );
	assert.ok( nameAt !== -1 && ontoAt > nameAt && fieldsAt > ontoAt,
		'the name, then the destination, then the fields' );
	// Opening it is always about the row it was opened on.
	var toggle = source.slice( source.indexOf( 'CopyPanel.prototype.toggle' ),
		source.indexOf( 'CopyPanel.prototype.loadExternal' ) );
	assert.ok( /this\.from = 'here'/.test( toggle ) &&
		/fromCommonsField\.toggle\( false \)/.test( toggle ),
		'a fresh press of the row button means that row' );
} );

t( 'nothing restates the controls in a sentence above them', function () {
	// The line read 'Copy from "0001.jpg" to 79 files below it. 79 of them
	// have names Commons refuses, so "Name, numbered" is ticked below.'
	// Reported 2026-09-20 as confusing, with the suggestion that it might go
	// entirely. By then it was mostly a restatement: the destination and its
	// count had moved into the radio labels below it, and the file it names
	// is the row the panel now opens beneath. What it alone carried was the
	// note about refused names.
	//
	// So each piece went to the control it is about. A button label should
	// say what the button does, and field guidance belongs beside the field.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var ctor = source.slice( source.indexOf( 'function CopyPanel()' ),
		source.indexOf( 'function seriesBase' ) );
	assert.ok( !/this\.heading/.test( ctor ),
		'the panel has no sentence above its controls any more' );
	var labels = source.slice( source.indexOf( 'CopyPanel.prototype.refreshLabels' ),
		source.indexOf( 'CopyPanel.prototype.savePreset' ) );
	assert.ok( /this\.apply\.setLabel\( plan\.source && plan\.targets\.length \?\s*'Copy onto ' \+ this\.destinationText/
		.test( labels ), 'what Copy will do is written on Copy' );
	assert.ok( /this\.ontoField\.setNotices\(/.test( labels ),
		'and why it cannot work yet is said at the top of the panel' );
} );

t( 'everything that opens the preset panel says where', function () {
	// There is ONE preset panel element and it gets moved about, so whoever
	// shows it decides where it lands and whoever forgets leaves it wherever
	// the last opener put it. Reported 2026-09-20: "Save these fields as a
	// preset", pressed in the copy panel while that panel was open beside
	// file three hundred, threw the editor to the top of the queue.
	//
	// Checked mechanically rather than one opener at a time, because the bug
	// is the omission and a test per opener cannot fail for the one nobody
	// wrote.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var shows = [],
		at = 0,
		needle = '$presets';
	while ( ( at = source.indexOf( needle, at ) ) !== -1 ) {
		var line = source.slice( at, source.indexOf( '\n', at ) );
		if ( /^\$presets(\.empty\(\))?\.show\(\)/.test( line ) ) {
			shows.push( at );
		}
		at += needle.length;
	}
	assert.ok( shows.length >= 3,
		'the openers are still found by this test: ' + shows.length );
	var silent = shows.filter( function ( where ) {
		// The placement has to be in the same handler, just above.
		var before = source.slice( Math.max( 0, where - 900 ), where );
		return !/\.after\( dlg\.\$presets \)/.test( before ) &&
			!/\$stickyPanels\.append\( dlg\.\$presets \)/.test( before );
	} );
	assert.strictEqual( silent.length, 0,
		silent.length + ' of ' + shows.length + ' openers show the preset ' +
			'panel without putting it anywhere first' );
} );

t( 'stepping aside is not the same as closing', function () {
	// toggle( false ) is how the copy panel is CLOSED, and it drops the file
	// it was opened on, the page read from Commons and which source was
	// chosen, because next time those are asked again. Going to the preset
	// editor and coming back is not closing: those are the answers that were
	// being given when the detour started.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var suspend = source.slice( source.indexOf( 'CopyPanel.prototype.suspend' ),
		source.indexOf( 'CopyPanel.prototype.resume' ) );
	assert.ok( /this\.panel\.\$element\.hide\(\)/.test( suspend ),
		'stepping aside only hides' );
	[ 'this.down = null', 'this.external = null', "this.from = 'here'" ].forEach(
		function ( forgotten ) {
			assert.ok( suspend.indexOf( forgotten ) === -1,
				'it must not forget: ' + forgotten );
		} );

	var resume = source.slice( source.indexOf( 'CopyPanel.prototype.resume' ),
		source.indexOf( 'CopyPanel.prototype.loadExternal' ) );
	// The list is live while the editor is open: files can be ticked,
	// published or taken out, so the counts are made again, not trusted.
	assert.ok( /this\.labelTargets\(\)/.test( resume ) &&
		/this\.pickDestination\(\)/.test( resume ) &&
		/this\.refreshLabels\(\)/.test( resume ),
	'coming back re-reads the list rather than trusting what it left' );
	assert.ok( /jobs\.indexOf\( this\.down \) === -1[\s\S]{0,120}this\.toggle\( false \)/
		.test( resume ),
	'and a file removed during the detour leaves nothing to come back to' );
} );


t( 'what the wiki says is shown as a sentence, not as wikitext', function () {
	// The API does not answer with prose. It answers with the wikitext of a
	// MediaWiki message, and every place this tool shows an error shows it as
	// a label, so the user read the apostrophes and the brackets. Reported
	// 2026-09-24 with the real thing: a global block, which is the longest
	// and most marked-up message the upload path can produce.
	var real = "'''Your IP address is in a range that has been " +
		'[[m:Special:MyLanguage/Global blocks|blocked on all Wikimedia ' +
		"Foundation wikis]].''' The block was made by " +
		'[[User:XXBlackburnXx|XXBlackburnXx]]. The reason given is: ' +
		'[[m:Special:MyLanguage/NOP|Open proxy/Webhost]]: See the ' +
		'[[m:Special:MyLanguage/WM:OP/H|help page]] if you are affected ' +
		'* Start of block: 19:15, 28 June 2026 ' +
		'* Expiration of block: 19:15, 28 June 2031';
	var said = lib.plainWikitext( real );
	assert.ok( !/'''|\[\[|\]\]/.test( said ), said );
	assert.ok( said.indexOf( 'blocked on all Wikimedia Foundation wikis' ) !== -1,
		'the label of a link is the part that carries the meaning' );
	assert.ok( said.indexOf( 'Open proxy/Webhost' ) !== -1 );
	assert.ok( said.indexOf( '. Start of block: 19:15, 28 June 2026' ) !== -1,
		'a bulleted list inside a one line label reads as sentences' );

	assert.strictEqual( lib.plainWikitext( "''italic'' and '''bold'''" ),
		'italic and bold' );
	assert.strictEqual( lib.plainWikitext( '[[Commons:Licensing]]' ),
		'Commons:Licensing', 'a link with no label keeps its target' );
	assert.strictEqual( lib.plainWikitext( '[https://example.org/x the page]' ),
		'the page' );
	assert.strictEqual( lib.plainWikitext( '[https://example.org/x]' ),
		'https://example.org/x', 'a bare external link is its address' );
	assert.strictEqual( lib.plainWikitext( '<div class="x">Careful</div>' ),
		'Careful' );
	assert.strictEqual( lib.plainWikitext( '' ), '' );
	assert.strictEqual( lib.plainWikitext( undefined ), '' );
	// Left alone: this one is a missing message key, and the blacklist branch
	// of uploadErrorText recognises it by those very brackets.
	assert.ok( /⧼/.test( lib.plainWikitext( '⧼titleblacklist-custom-filename⧽' ) ) );
} );

t( 'a block is explained by its facts, not by its notice', function () {
	// The wiki explains a block at length: who, why, from when, until when,
	// which range, where to appeal. None of it is about the file, and all of
	// it came through as one label. The same answer carries the structured
	// blockinfo, which is where the sentence is built from.
	var result = { error: { code: 'blocked',
		info: "'''Your IP address is in a range that has been blocked.'''",
		blockinfo: {
			blockreason: '[[m:Special:MyLanguage/NOP|Open proxy/Webhost]]',
			blockexpiryformatted: '19:15, 28 June 2031',
			blockedby: 'XXBlackburnXx'
		} } };
	var said = lib.uploadErrorText( 'blocked', result );
	assert.ok( !/'''|\[\[/.test( said ), said );
	assert.ok( /not because of the file/.test( said ),
		'a blocked connection says nothing about the photograph' );
	assert.ok( said.indexOf( 'Open proxy/Webhost' ) !== -1, 'the reason survives' );
	assert.ok( said.indexOf( '19:15, 28 June 2031' ) !== -1, 'and so does the end' );
	assert.ok( /VPN/.test( said ),
		'and the usual cause of a range block is the usual way out of one' );

	// Recognised by the blockinfo as well as by the code, because a global
	// block answers with codes of its own.
	assert.ok( /not because of the file/.test(
		lib.uploadErrorText( 'globalblocking-blockedtext-range', result ) ) );
	assert.ok( /not because of the file/.test(
		lib.uploadErrorText( 'autoblocked', { error: { blockinfo: {} } } ) ) );
	// And an ordinary error still reads as itself, minus the markup.
	assert.strictEqual(
		lib.uploadErrorText( 'abusefilter-warning', { error: {
			info: "Flagged: see [[Special:AbuseFilter/123|filter 123]]." } } ),
		'abusefilter-warning: Flagged: see filter 123.' );
} );

t( 'the shared message can be put away, and comes back for a new one', function () {
	// It is the only place a problem shared by a hundred and forty files is
	// stated, so it appears by itself and stays while the problem does. That
	// is right for a problem being worked on and wrong for one that has been
	// read, such as a block on the connection, which no amount of looking at
	// the queue will change. Reported 2026-09-24.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /classes: \[ 'cbu-notice-close' \]/.test( source ),
		'there is a way to put it away' );
	assert.ok( /noticeDismissed = noticeText/.test( source ),
		'and what is put away is the MESSAGE, not the bar' );
	assert.ok( /if \( noticeText !== noticeDismissed \)[\s\S]{0,200}noticeDismissed = null/
		.test( source ),
	'so a different problem is still said, and the same words later, after ' +
		'the bar has been empty in between, are said again' );
	// The rows must go on saying it. Closing a summary is only safe because
	// the thing it summarises is still written where it applies.
	assert.ok( /cbu-shared-problem/.test( source ),
		'the rows still point at what is wrong with them' );
	// Out of the reading path and with the room made for it, rather than
	// dropped on top of the sentence.
	assert.ok( /\.oo-ui-messageWidget\.cbu-notice\{position:relative;padding-right/
		.test( source ) &&
		/\.oo-ui-buttonWidget\.cbu-notice-close\{position:absolute/.test( source ),
	'the corner it sits in is made by the bar, and both rules name the OOUI ' +
		'class too, because OOUI\'s stylesheet loads after this one' );
} );

/* ------------------------------------------------- the storage, running */

/*
 * A very small IndexedDB.
 *
 * Enough of it for this file's storage layer, with the real asynchrony (every
 * request answers in a later turn), the real structured clone, so a record
 * holding something the browser cannot store fails here as it would there, and
 * the real "another tab closed this connection" failure.
 */
function fakeIndexedDB( seed ) {
	var data = seed || { version: 0, stores: {} },
		idb = { opens: 0, blocked: false, data: data };

	function request( run ) {
		var req = { result: undefined, error: null, onsuccess: null, onerror: null };
		setTimeout( function () {
			try {
				req.result = run();
				if ( req.onsuccess ) {
					req.onsuccess();
				}
			} catch ( e ) {
				req.error = e;
				if ( req.onerror ) {
					req.onerror();
				}
			}
		}, 0 );
		return req;
	}

	function storeApi( store, mode, isOpen ) {
		function guard( write ) {
			if ( !isOpen() ) {
				throw new Error( 'InvalidStateError' );
			}
			if ( write && mode !== 'readwrite' ) {
				throw new Error( 'ReadOnlyError' );
			}
		}
		return {
			put: function ( value, key ) {
				// Synchronously, as the browser does: a value it cannot clone
				// throws from the call, not from the request.
				var copy = structuredClone( value );
				return request( function () {
					guard( true );
					var at = store.keyPath ? copy[ store.keyPath ] : key;
					store.rows[ at ] = copy;
					return at;
				} );
			},
			get: function ( key ) {
				return request( function () {
					guard( false );
					return store.rows[ key ];
				} );
			},
			getAll: function () {
				return request( function () {
					guard( false );
					return Object.keys( store.rows ).map( function ( k ) {
						return store.rows[ k ];
					} );
				} );
			},
			delete: function ( key ) {
				return request( function () {
					guard( true );
					delete store.rows[ key ];
				} );
			}
		};
	}

	function connection() {
		var closed = false;
		return {
			objectStoreNames: {
				contains: function ( name ) {
					return !!data.stores[ name ];
				}
			},
			createObjectStore: function ( name, opts ) {
				data.stores[ name ] = {
					keyPath: ( opts || {} ).keyPath || null, rows: {}
				};
				return {};
			},
			transaction: function ( name, mode ) {
				if ( closed ) {
					throw new Error( 'InvalidStateError: the database is closed' );
				}
				if ( !data.stores[ name ] ) {
					throw new Error( 'NotFoundError: ' + name );
				}
				var store = data.stores[ name ];
				return {
					objectStore: function () {
						return storeApi( store, mode || 'readonly', function () {
							return !closed;
						} );
					}
				};
			},
			close: function () {
				closed = true;
			},
			onversionchange: null
		};
	}

	idb.open = function ( name, version ) {
		idb.opens++;
		var req = { result: connection(), error: null, onsuccess: null,
			onerror: null, onupgradeneeded: null, onblocked: null };
		setTimeout( function () {
			if ( idb.blocked ) {
				if ( req.onblocked ) {
					req.onblocked();
				}
				return;
			}
			if ( data.version < version ) {
				data.version = version;
				if ( req.onupgradeneeded ) {
					req.onupgradeneeded();
				}
			}
			if ( req.onsuccess ) {
				req.onsuccess();
			}
		}, 0 );
		return req;
	};
	return idb;
}

/** A stand in for a File: what this file ever asks of one. */
function fakeFile( name, size ) {
	return { name: name, size: size, lastModified: 1, type: 'image/jpeg' };
}

/*
 * The storage layer itself, cut out of the source and run.
 *
 * Reading it as text is how the bytes of a published file were left in the
 * browser for ever without anybody noticing: nothing about that is visible in
 * the words, it is a race between a queue that copies one file at a time and a
 * transfer that finishes while a copy is in flight.
 */
function storageHarness( state ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	function cut( from, to ) {
		var a = source.indexOf( from ),
			b = source.indexOf( to );
		assert.ok( a !== -1 && b > a, 'could not cut ' + from );
		return source.slice( a, b );
	}
	var body = [
		cut( '\tfunction openDb() {',
			'\t/*\n\t * Bytes that changed under the transfer.' ),
		cut( '\tfunction restoreBytes() {',
			'\t/**\n\t * How many more bytes this tool may store' ),
		cut( '\tfunction byteRoom() {', '\tfunction putHandle(' )
	].join( '\n' );
	state.log = [];
	state.notices = [];
	state.warnings = [];
	state.exif = [];
	return new Function( 'state', [
		"var DB_NAME = 'commons-batch-uploader', DB_VERSION = 3,",
		"	STORE = 'jobs', HANDLES = 'handles', BYTES = 'bytes',",
		'	BYTE_BUDGET = 0.5,',
		'	indexedDB = state.idb, db = null, dbLive = false,',
		'	jobs = state.jobs, blobs = state.blobs, rows = state.rows,',
		'	STATES = state.STATES, storageFull = false,',
		'	keepBytesWanted = "keepBytesWanted" in state ? state.keepBytesWanted : true,',
		'	navigator = state.navigator;',
		'function ensureExif( list ) { state.exif = state.exif.concat( list ); }',
		'function updateSummary() { state.summaries = ( state.summaries || 0 ) + 1; }',
		'function pump() { state.pumps = ( state.pumps || 0 ) + 1; }',
		'function logEvent( text ) { state.log.push( text ); }',
		'var mw = { notify: function ( text ) { state.notices.push( text ); },',
		'	log: { warn: function ( text ) { state.warnings.push( String( text ) ); } } };',
		body,
		'return {',
		'	open: function () { return openDb().then( function ( database ) {',
		'		db = database; dbLive = true; return database; } ); },',
		'	loadJobs: loadJobs, saveJob: saveJob, deleteJob: deleteJob,',
		'	putBytes: putBytes, getBytes: getBytes, deleteBytes: deleteBytes,',
		'	restoreBytes: restoreBytes, keepBytes: keepBytes, byteRoom: byteRoom,',
		'	settled: function () { return byteChain; },',
		'	full: function () { return storageFull; },',
		// The setting, switched while the copies are being written, which is
		// when the user can untick it.
		'	wantBytes: function ( value ) { keepBytesWanted = value; },',
		'	closedByAnotherTab: function () { db.close(); dbLive = false; }',
		'};'
	].join( '\n' ) )( state );
}

function storageState( jobs, room ) {
	var blobs = {};
	( jobs || [] ).forEach( function ( job ) {
		blobs[ job.id ] = fakeFile( job.name, job.size || 10 );
	} );
	var given = room === undefined ? 1e9 : room;
	return {
		idb: fakeIndexedDB(),
		jobs: jobs || [],
		blobs: blobs,
		rows: {},
		STATES: PUMP_STATES,
		navigator: { storage: {
			estimate: function () {
				return Promise.resolve( { quota: given * 2, usage: 0 } );
			}
		} }
	};
}

ta( 'the database comes up with the three stores it needs', function () {
	var state = storageState( [] ),
		store = storageHarness( state );
	return store.open().then( function () {
		assert.deepStrictEqual( Object.keys( state.idb.data.stores ).sort(),
			[ 'bytes', 'handles', 'jobs' ],
			'the records, the folder handles and the bytes, each apart' );
		assert.strictEqual( state.idb.data.stores.jobs.keyPath, 'id',
			'a record is keyed by the job it belongs to' );
		assert.strictEqual( state.idb.data.stores.bytes.keyPath, null,
			'and the bytes by a key given at the call, not held inside a File' );
	} );
} );

ta( 'a job record is something the browser can actually store', function () {
	// IndexedDB copies by structured clone, which throws on the spot for
	// anything holding a function or a DOM node. `prestashing` used to be
	// written onto the job and was moved off it for another reason; this is
	// the mechanical guard, run against a record with everything the queue
	// puts on one.
	var job = { id: 'a', name: 'a.jpg', state: 'stashed', filekey: 'k',
		offset: 0, stashedSize: 10, warnings: { exists: {} }, error: null,
		editedAt: 1, stored: true, presetName: 'Otero',
		meta: { filename: 'A.jpg', categories: [ 'Cat' ],
			descriptions: [ { lang: 'en', text: 'x' } ], params: { permission: '' } } };
	var state = storageState( [ job ] ),
		store = storageHarness( state );
	return store.open().then( function () {
		store.saveJob( job );
		return store.loadJobs();
	} ).then( function ( back ) {
		assert.strictEqual( back.length, 1 );
		assert.deepStrictEqual( back[ 0 ].meta.categories, [ 'Cat' ] );
		assert.deepStrictEqual( back[ 0 ].meta.descriptions,
			[ { lang: 'en', text: 'x' } ] );
	} );
} );

ta( 'the bytes of a published file do not stay in the browser', function () {
	// The copies are made one file at a time, so a file can wait its turn for
	// minutes, and pre stash means it may well be published before its turn
	// comes round. The queue checks that at the START of the turn; what it did
	// not check was the END. A file that landed while its copy was in flight
	// came back marked `stored`, with the whole file sitting in the browser
	// and nothing that would ever read it again: restoreBytes skips published
	// jobs, and with the published rows left on the list nothing removes them
	// either. A long batch ends on a full disk, which is the one thing the
	// dropping of bytes at publication exists to prevent.
	var job = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW, size: 100 },
		state = storageState( [ job ] );
	// It lands while the copy is in flight, that is, after the turn began.
	// Measuring the room left is the first thing the turn does, so this is
	// that moment: the guards at the top of the turn have all passed.
	state.navigator.storage.estimate = function () {
		job.state = PUMP_STATES.DONE;
		return Promise.resolve( { quota: 1e9, usage: 0 } );
	};
	var store = storageHarness( state );
	return store.open().then( function () {
		store.keepBytes( job );
		return store.settled();
	} ).then( function () {
		return store.getBytes( 'a' );
	} ).then( function ( kept ) {
		assert.strictEqual( kept, null,
			'nothing is left behind for a file that is already on Commons' );
		assert.ok( !job.stored,
			'and the record does not claim there is a copy to come back to' );
	} );
} );

ta( 'nothing is copied into the browser before the settings say whether to', function () {
	// Found in review on 2026-10-17. The setting started as on, so a reload,
	// or a tab left in the background where the workspace never mounts and
	// the settings are never read, copied a whole batch into the browser for
	// somebody who had switched that off.
	var job = { id: 'w', name: 'w.jpg', size: 10, state: PUMP_STATES.NEW, meta: {} },
		state = storageState( [ job ] );
	state.keepBytesWanted = null;
	var store = storageHarness( state );
	return store.open().then( function () {
		store.keepBytes( job );
		return store.settled();
	} ).then( function () {
		return store.getBytes( 'w' );
	} ).then( function ( kept ) {
		assert.ok( !kept && !job.stored, 'not while the setting is unknown' );
		store.wantBytes( true );
		store.keepBytes( job );
		return store.settled();
	} ).then( function () {
		return store.getBytes( 'w' );
	} ).then( function ( kept ) {
		assert.ok( kept && job.stored, 'and kept once the settings say so' );
		var source = fs.readFileSync(
			path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
		assert.ok( /\n\t\tkeepBytesWanted = null,\n/.test( source ),
			'which is how the script starts' );
	} );
} );

ta( 'the bytes of a file still going up are kept', function () {
	var job = { id: 'a', name: 'a.jpg', state: PUMP_STATES.UPLOADING, size: 100 },
		state = storageState( [ job ] ),
		store = storageHarness( state );
	return store.open().then( function () {
		store.keepBytes( job );
		return store.settled();
	} ).then( function () {
		return store.getBytes( 'a' );
	} ).then( function ( kept ) {
		assert.ok( kept && kept.size === 100, 'the copy is there' );
		assert.ok( job.stored, 'and the record says so, which is what a reload reads' );
	} );
} );

ta( 'a file removed while its copy waited its turn is not copied', function () {
	var job = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW, size: 100 },
		state = storageState( [ job ] ),
		store = storageHarness( state );
	return store.open().then( function () {
		job.cancelled = true;
		store.keepBytes( job );
		return store.settled();
	} ).then( function () {
		return store.getBytes( 'a' );
	} ).then( function ( kept ) {
		assert.strictEqual( kept, null );
	} );
} );

ta( 'no room means no copy, and it is said once rather than thrown', function () {
	var job = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW, size: 100 },
		state = storageState( [ job ], 10 ),
		store = storageHarness( state );
	return store.open().then( function () {
		store.keepBytes( job );
		return store.settled();
	} ).then( function () {
		assert.ok( store.full(), 'the tool knows it could not keep them' );
		assert.ok( !job.stored, 'and does not say it did' );
		assert.strictEqual( state.warnings.length, 0,
			'a full disk costs the resume, not an error in the console' );
	} );
} );

ta( 'unticking the copy in the browser stops the copies still on their way', function () {
	// Found 2026-10-16. The copies are written one file at a time, and the
	// setting was asked only as each one was queued. Unticking "Keep a copy
	// of the files in this browser" in the middle of a batch freed the copies
	// already marked stored and then wrote every file still in line, the one
	// being written included, though the help promises to keep the disk
	// untouched.
	var undone = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW, size: 100 },
		next = { id: 'b', name: 'b.jpg', state: PUMP_STATES.NEW, size: 100 },
		last = { id: 'c', name: 'c.jpg', state: PUMP_STATES.NEW, size: 100 },
		state = storageState( [ undone, next, last ] ),
		measured = 0,
		store = storageHarness( state );
	// Measuring the room is the first thing a turn does once its guards have
	// passed, so this is the box being unticked while the first copy is on
	// its way and the other two are still waiting their turn.
	state.navigator.storage.estimate = function () {
		measured++;
		store.wantBytes( false );
		return Promise.resolve( { quota: 1e9, usage: 0 } );
	};
	return store.open().then( function () {
		// The first one has a record still claiming the copy it had before it
		// was removed, as Undo wrote it until 2026-10-23.
		undone.stored = true;
		store.saveJob( undone );
		undone.stored = false;
		[ undone, next, last ].forEach( function ( job ) {
			store.keepBytes( job );
		} );
		return store.settled();
	} ).then( function () {
		assert.ok( !store.full(), 'a copy the user said no to is not a full disk' );
		assert.strictEqual( measured, 1, 'the copies still waiting are never started' );
		return Promise.all( [ 'a', 'b', 'c' ].map( function ( id ) {
			return store.getBytes( id );
		} ) );
	} ).then( function ( kept ) {
		assert.deepStrictEqual( kept, [ null, null, null ],
			'nothing is left on the disk, the copy that was on its way included' );
		return store.loadJobs();
	} ).then( function ( back ) {
		var record = back.filter( function ( job ) {
			return job.id === 'a';
		} )[ 0 ];
		assert.ok( record && !record.stored,
			'the stored record says so too, or a reload goes looking for the copy' );
		// Unticked and ticked again while a copy is on its way. The setting is
		// asked when the copy lands, so that copy stays.
		var again = { id: 'd', name: 'd.jpg', state: PUMP_STATES.NEW, size: 100 },
			twice = storageState( [ again ] ),
			other = storageHarness( twice );
		twice.navigator.storage.estimate = function () {
			other.wantBytes( false );
			other.wantBytes( true );
			return Promise.resolve( { quota: 1e9, usage: 0 } );
		};
		return other.open().then( function () {
			other.keepBytes( again );
			return other.settled();
		} ).then( function () {
			return other.getBytes( 'd' );
		} ).then( function ( kept ) {
			assert.ok( kept && again.stored,
				'a box ticked again before the copy landed keeps the copy' );
		} );
	} );
} );

ta( 'what was kept comes back, and what was evicted says so', function () {
	var here = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW, stored: true },
		gone = { id: 'b', name: 'b.jpg', state: PUMP_STATES.NEW, stored: true },
		state = storageState( [ here, gone ] ),
		refreshed = [];
	// Drawn before the bytes are read back, exactly as the real start-up does.
	state.rows = { a: { refreshStatus: function () { refreshed.push( 'a' ); } },
		b: { refreshStatus: function () { refreshed.push( 'b' ); } } };
	var store = storageHarness( state );
	return store.open().then( function () {
		return store.putBytes( 'a', fakeFile( 'a.jpg', 10 ) );
	} ).then( function () {
		delete state.blobs.a;
		delete state.blobs.b;
		return store.restoreBytes();
	} ).then( function () {
		assert.ok( state.blobs.a, 'the one that was kept is bound again' );
		assert.ok( !here.bytesLost );
		assert.ok( !state.blobs.b );
		assert.ok( gone.bytesLost, 'the one that was evicted is marked, not silent' );
		assert.ok( !gone.stored, 'and stops claiming there is a copy' );
		assert.deepStrictEqual( refreshed.sort(), [ 'a', 'b' ],
			'every row is told, or it goes on asking for a file that is in memory' );
		assert.ok( /restored 1 of 2/.test( state.log.join( ' ' ) ) );
		assert.ok( state.pumps > 0, 'a restored file may be ready to go' );
	} );
} );

ta( 'removing a file takes its bytes with it', function () {
	var job = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW, size: 100 },
		state = storageState( [ job ] ),
		store = storageHarness( state );
	return store.open().then( function () {
		store.saveJob( job );
		return store.putBytes( 'a', fakeFile( 'a.jpg', 10 ) );
	} ).then( function () {
		store.deleteJob( 'a' );
		return new Promise( function ( done ) {
			setTimeout( done, 0 );
		} );
	} ).then( function () {
		return store.getBytes( 'a' );
	} ).then( function ( kept ) {
		assert.strictEqual( kept, null, 'the bytes go with the record' );
		return store.loadJobs();
	} ).then( function ( back ) {
		assert.strictEqual( back.length, 0 );
	} );
} );

ta( 'a request still in flight cannot put a removed file back', function () {
	// A title check, a hash or the tail of an upload answers after the row is
	// gone, and saveJob would write the record straight back: the file
	// reappears in the queue on the next reload, with no bytes behind it.
	var job = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW },
		state = storageState( [ job ] ),
		store = storageHarness( state );
	return store.open().then( function () {
		store.saveJob( job );
		store.deleteJob( 'a' );
		job.cancelled = true;
		store.saveJob( job );
		return new Promise( function ( done ) {
			setTimeout( done, 0 );
		} );
	} ).then( function () {
		return store.loadJobs();
	} ).then( function ( back ) {
		assert.strictEqual( back.length, 0, 'it stays gone' );
	} );
} );

ta( 'after another tab upgrades the database nothing throws', function () {
	// The connection is closed under us. Every call on it would throw from a
	// click handler, which is a broken screen rather than a message.
	var job = { id: 'a', name: 'a.jpg', state: PUMP_STATES.NEW, stored: true },
		state = storageState( [ job ] ),
		store = storageHarness( state );
	return store.open().then( function () {
		return store.putBytes( 'a', fakeFile( 'a.jpg', 10 ) );
	} ).then( function () {
		store.closedByAnotherTab();
		store.saveJob( job );
		store.deleteJob( 'a' );
		store.deleteBytes( 'a' );
		store.keepBytes( job );
		return store.getBytes( 'a' );
	} ).then( function ( kept ) {
		assert.strictEqual( kept, null, 'asking for the bytes answers, plainly' );
		return store.restoreBytes();
	} ).then( function () {
		return store.settled();
	} ).then( function () {
		assert.strictEqual( state.notices.length, 0 );
	} );
} );

ta( 'after another tab upgrades the database nothing starts that cannot be recorded',
	function () {
		// Found 2026-10-23. The page let go of the database so that the other
		// tab could upgrade it, and went on sending files ahead of time and
		// publishing them with nothing written down. After the reload they came
		// back as waiting, and every file added since was said to have found
		// no room in the browser.
		var stopped = [],
			page = { idb: fakeIndexedDB( jobStore( [
				// Its publish is out, and cannot be called back.
				{ id: 's', state: 'publishing', filekey: 'K1', offset: 0, stashedSize: 10,
					takenVersion: '', meta: { filename: 'Sent.jpg' } },
				// Being sent ahead of time.
				{ id: 'u', state: 'new', meta: { filename: 'Up.jpg' } } ] ) ),
			running: true,
			aborters: {
				s: function () {
					stopped.push( 's' );
				},
				u: function () {
					stopped.push( 'u' );
				}
			},
			api: { get: unanswered } },
			h = bootHarness( page );
		return page.done.then( function () {
			h.db().onversionchange();
			assert.deepStrictEqual( [ h.paused(), h.upgraded(), stopped ],
				[ true, true, [ 'u' ] ], 'THE BUG: the queue went on, and so did every ' +
				'transfer that had not sent its publish' );
			// Nothing new starts either, though sending ahead of time ignores
			// the pause and a file asked for by name goes past it.
			function queue( upgraded ) {
				var state = pumpState( [ pumpFile( 'a', { state: PUMP_STATES.STASHED,
					filekey: 'K', offset: 0, publishNow: true } ),
				pumpFile( 'b', { nameChecked: true } ) ], false );
				state.prestash = true;
				state.upgradedElsewhere = upgraded;
				return runPump( state );
			}
			var closed = queue( true ),
				open = queue( false );
			assert.deepStrictEqual( [ closed.published, Object.keys( closed.prestashing ),
				/reloaded/.test( closed.notReadyReason( closed.jobs[ 0 ] ) || '' ),
				open.published, Object.keys( open.prestashing ) ],
			[ [], [], true, [ 'a' ], [ 'b' ] ],
			'THE BUG: a file asked for was published and another sent ahead of ' +
				'time, and Publish has to say why nothing goes' );
			var file = { id: 'k', name: 'k.jpg', state: PUMP_STATES.NEW, stored: false },
				store = storageHarness( storageState( [ file ] ) );
			return store.open().then( function () {
				store.closedByAnotherTab();
				store.keepBytes( file );
				return store.settled();
			} ).then( function () {
				var adding = { upgradedElsewhere: true },
					add = addFilesHarness( adding );
				add.addFiles( [ photo( 'New.jpg', 10 ) ] );
				assert.deepStrictEqual( [ store.full(), adding.jobs.length,
					/not added/.test( adding.notices.join( ' ' ) ) ], [ false, 0, true ],
				'THE BUG: the closed connection was called a full disk, and files ' +
					'were added that nothing could keep' );
			} );
		} );
	} );


/*
 * savePresetsOr(), run rather than read.
 *
 * It is the one thing in this file that decides what the preset list looks
 * like after Commons has said no, and every button in both panels now goes
 * through it, so a mistake in it is a mistake in all of them at once.
 */
function saveOrHarness( answer ) {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var a = source.indexOf( '\tfunction savePresetsOr( undo, done ) {' ),
		b = source.indexOf( '\tfunction savePresets() {' );
	assert.ok( a !== -1 && b > a, 'could not cut savePresetsOr' );
	var state = { undone: 0, done: 0, redrawn: 0, notices: [] };
	state.run = new Function( 'state', 'answer', [
		'function savePresets() { return answer; }',
		'var dialog = { refreshPresetPanels: function () { state.redrawn++; } };',
		'var mw = { notify: function ( text, opts ) {',
		'	state.notices.push( { text: String( text ), type: opts && opts.type } ); } };',
		source.slice( a, b ),
		'return savePresetsOr( function () { state.undone++; },',
		'	function () { state.done++; } );'
	].join( '\n' ) )( state, answer );
	return state;
}

ta( 'a preset save that goes through changes nothing back', function () {
	var state = saveOrHarness( Promise.resolve() );
	return state.run.then( function () {
		assert.strictEqual( state.done, 1, 'the caller finishes its own work' );
		assert.strictEqual( state.undone, 0 );
		assert.strictEqual( state.notices.length, 0,
			'and nothing is said, because nothing went wrong' );
	} );
} );

ta( 'a preset save that Commons refuses puts the list back and says so',
	function () {
		var state = saveOrHarness( Promise.reject( 'protectedpage' ) );
		return state.run.then( function () {
			assert.strictEqual( state.undone, 1, 'the way back is taken' );
			assert.strictEqual( state.done, 0, 'and the success work is not' );
			assert.strictEqual( state.redrawn, 1,
				'the panels are drawn from the array, so they are drawn again' );
			assert.strictEqual( state.notices.length, 1 );
			assert.strictEqual( state.notices[ 0 ].type, 'error' );
			assert.ok( /protectedpage/.test( state.notices[ 0 ].text ),
				'quoting what Commons said, which is the only clue there is' );
			assert.ok( /as it was/.test( state.notices[ 0 ].text ),
				'and saying what the list is now' );
		} );
	} );

ta( 'a refusal with no code still reads as a sentence', function () {
	// A dropped request rejects with nothing at all, and 'undefined' in the
	// middle of a sentence is how a message stops being read.
	var state = saveOrHarness( Promise.reject() );
	return state.run.then( function () {
		assert.ok( !/undefined/.test( state.notices[ 0 ].text ),
			state.notices[ 0 ].text );
	} );
} );

( function runLater() {
	var next = later.shift();
	if ( !next ) {
		console.log( '\n' + pass + ' assertions groups passed' );
		return;
	}
	Promise.resolve().then( next.fn ).then( function () {
		pass++;
		console.log( '  ok  ' + next.name );
		runLater();
	}, function ( error ) {
		console.error( '  FAIL  ' + next.name );
		console.error( error );
		process.exitCode = 1;
	} );
}() );
