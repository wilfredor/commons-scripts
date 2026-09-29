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
	[ 'stashfailed', 'stashnosuchfilekey', 'badtoken' ].forEach( function ( code ) {
		assert.ok( lib.retryable( code ),
			code + ' is recoverable: the bytes are still on this disk' );
	} );
	[ 'fileexists-no-change', 'verification-error', 'permissiondenied', 'illegal-filename' ]
		.forEach( function ( code ) {
			assert.ok( !lib.retryable( code ), code + ' should NOT be retried' );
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
		source.indexOf( 'function publish( job )' ) );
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

t( 'the copy arrow comes off when there is nothing below it', function () {
	// Reported 28 September 2026: "mismo con una sola imagen en la lista, el
	// boton de copiar hacia abajo esta habilitado". A down arrow beside the
	// only file in the queue says there is a file under it.
	//
	// The button stays, because the panel does more than copy downwards: with
	// a file already on Commons named as the source, the row itself becomes
	// the destination, which is belowHere() adding `this.down` to the targets
	// when `external` is set. Only the arrow is a lie, so only the arrow goes.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var fn = source.slice( source.indexOf( 'Row.prototype.refreshCopyDown =' ),
		source.indexOf( 'Row.prototype.refreshStatus =' ) );
	assert.ok( /jobs\.length < 2 \? 0 : null/.test( fn ),
		'one file in the queue means nothing is below it' );
	assert.ok( /setLabel\( null \)/.test( fn ), 'and the arrow comes off' );
	// Counting the files below every row on every refresh is quadratic in the
	// length of the queue, so the refresh asks the free question and the hover
	// pays for the exact count, which is where it was already being paid.
	assert.ok( !/copyDownTargets/.test( fn ),
		'the refresh does not count the queue' );
	assert.ok( /refreshCopyDown\( copyDownTargets\( jobs, row\.job \)\.length \)/
		.test( source ), 'the hover passes the exact count' );
	// And it is kept up to date as files arrive and leave, not only drawn once.
	var status = source.slice( source.indexOf( 'Row.prototype.refreshStatus =' ),
		source.indexOf( 'Row.prototype.refreshStatus =' ) + 900 );
	assert.ok( /this\.refreshCopyDown\(\);/.test( status ),
		'the row keeps it right when the queue changes' );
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
	// still there. A stash that is really gone comes back as stashfailed or
	// stashnosuchfilekey, which DO clear the filekey.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var clearing = source.slice( source.indexOf( "code === 'stashfailed'" ),
		source.indexOf( "code === 'stashfailed'" ) + 260 );
	assert.ok( clearing.indexOf( 'uploadstash-exception' ) === -1,
		'a stash exception does not throw away the chunks already sent' );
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

t( 'copying is one door, and its two questions are asked inside', function () {
	// It was three doors, and which files got written to depended on which one
	// you came through: the row button meant downwards, one menu entry meant
	// "the first ticked file onto the rest", and a third meant "a file on
	// Commons onto the ticked ones". The middle rule needed a notification to
	// explain itself, which is how you know it was not a rule anybody held in
	// their head. One door now, and both questions are fields in the panel.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( !/data: 'copyCommons'/.test( source ) && !/data: 'copy'/.test( source ),
		'neither copy lives in the selection menu any more' );
	assert.ok( source.indexOf( 'copyCommonsButton' ) === -1 &&
		source.indexOf( 'dlg.copyButton' ) === -1,
		'and the buttons they stood for are gone, not just hidden' );
	var opens = source.match( /copyPanel\.toggle\( true/g ) || [];
	assert.strictEqual( opens.length, 1, 'exactly one thing opens the copy panel' );
	assert.ok( /function copyDownFrom[\s\S]{0,1200}copyPanel\.toggle\( true, source \)/
		.test( source ), 'and it is the button on the row' );
	var ctor = source.slice( source.indexOf( 'function CopyPanel()' ),
		source.indexOf( 'function seriesBase' ) );
	assert.ok( /data: 'below'/.test( ctor ) && /data: 'ticked'/.test( ctor ),
		'the destination is a question in the panel, not a choice of door' );
	assert.ok( /data: 'here'/.test( ctor ) && /data: 'commons'/.test( ctor ),
		'the source is a question with two answers, like the destination' );
	// It used to be a field headed "Or copy from a file already on Commons"
	// standing under a sentence that had just named the source, so the panel
	// named one source and offered another in the next line. The box for the
	// name belongs to the answer that needs it.
	assert.ok( !/Or copy from a file already on Commons/.test( source ),
		'nothing dangles an alternative off a source already chosen' );
	var chooseFrom = source.slice( source.indexOf( "this.fromWhat.on( 'choose'" ),
		source.indexOf( 'this.fromField = new' ) );
	assert.ok( /fromCommonsField\.toggle\( self\.from === 'commons' \)/.test( chooseFrom ),
		'the name box appears only once that is what was asked for' );
	assert.ok( /self\.external = null/.test( chooseFrom ),
		'and going back to this file drops the page read from Commons' );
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
	assert.ok( /if \( !source \)[\s\S]{0,200}nothing on this file to copy/.test( run ),
		'and pressing Copy on an empty row says which of the two is missing' );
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
	assert.ok( ( plan.match( /targets: targets/g ) || [] ).length === 3,
		'every branch writes to the same list, whatever the source is' );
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

t( 'the same folder chosen twice does not list everything twice', function () {
	// Reported: adding the same directory again duplicated every file. The
	// guard that caused it was written for a real case, two copies of one
	// photograph inside one selection, since identity is name, size and date
	// with no path in it. But it fired on ANY match that already had its bytes,
	// which is precisely what re-adding a folder produces, so a queue of two
	// hundred became four hundred, each photograph publishing twice and then
	// colliding with itself on the name.
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	var add = source.slice( source.indexOf( 'function addFiles( fileList )' ),
		source.indexOf( 'function appendRow' ) );

	assert.ok( /firstHere = !seenNow\[ id \]/.test( add ) &&
		/seenNow\[ id \] = true;/.test( add ),
		'it has to know whether the match is with THIS selection or with the list' );
	assert.ok( /if \( firstHere \) \{[\s\S]{0,400}?already\+\+;[\s\S]{0,60}?return;/.test( add ),
		'a file already listed with its bytes is left alone, not added again' );
	assert.ok( add.indexOf( 'job = null' ) > add.indexOf( 'already++' ),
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

t( 'the file gets the coordinates the description was given', function () {
	// Wilfredor, 2026-09-04: the EXIF editor is gone. Editing the date inside
	// somebody's photograph is a claim about when the shutter fired, and the
	// only person who can make it is the one who was there, so the tool no
	// longer offers to. Coordinates are the opposite case: the description
	// already asks where the photo was taken, and a file whose bytes say
	// somewhere else, or say nothing, is wrong in the copy that travels off
	// Commons. So the one field that already exists writes through to the file.
	var carries = { exifNow: { coords: '46.811700 -71.204700' } };
	assert.strictEqual( lib.exifCoordEdits(
		Object.assign( { meta: { location: '46.8117 -71.2047' } }, carries ) ), null,
	'a description that only repeats the file is not an edit' );
	assert.deepStrictEqual( lib.exifCoordEdits(
		Object.assign( { meta: { location: '46.8117 71.2047' } }, carries ) ),
	{ latitude: 46.8117, longitude: 71.2047 },
	'a corrected hemisphere reaches the file' );
	assert.deepStrictEqual( lib.exifCoordEdits( { meta: { location: '10.5 -66.9' } } ),
		{ latitude: 10.5, longitude: -66.9 },
		'a camera that recorded nothing gets what the user typed' );
	assert.strictEqual( lib.exifCoordEdits( { meta: {} } ), null, 'nothing typed' );
	assert.strictEqual( lib.exifCoordEdits( { meta: { location: 'Quebec City' } } ), null,
		'a place name is not a coordinate, and half of one is worse than none' );
	assert.strictEqual( lib.exifCoordEdits( { meta: { location: '91 0' } } ), null,
		'and a latitude past the pole never reaches the file' );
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
	var pubAt = source.indexOf( 'function publish( job )' );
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
	assert.strictEqual(
		( source.match( /syncExifCoords\( (job|snapshot\.job) \);/g ) || [] ).length, 6,
		'the Location field, the preset apply and its undo, the copy and its ' +
		'undo, and the drop of a coordinate: change this number only with a ' +
		'reason, because a path that forgets it fails silently' );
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
	assert.ok( pump.indexOf( 'jobs.filter( ready )' ) <
		pump.indexOf( 'jobs.filter( stashEligible )' ),
		'a file that can be finished must not wait behind one sent ahead' );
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
	// An unclosed tag runs to the end, which is what MediaWiki does with it.
	assert.strictEqual( lib.skipExtensionTag( '<gallery>A|B', 0 ), 12 );
	assert.strictEqual( lib.skipExtensionTag( 'not a tag', 0 ), -1 );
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
	assert.ok( /numberNames\( run, seriesBase\( from \), seriesWidth\( from \) \)/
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
			source.indexOf( 'function publish( job )' ) );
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
	assert.strictEqual( ( source.match( /savePresets\(\)/g ) || [] ).length, 3,
		'the definition, the guard inside savePresetsOr and ensureDefault; ' +
		'every button goes through savePresetsOr' );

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
	// appear in the first second and filter to the whole list.
	assert.ok( /onlyProblems\.toggle\( held\.length > 0 && held\.length < jobs\.length \)/
		.test( mark ) && /'file that will not go'/.test( mark ),
	'the filter appears by itself, saying how many, and only when it filters' );
	// Run from updateSummary, which already runs on everything worth noticing.
	var sum = source.slice( source.indexOf( 'function updateSummary' ),
		source.indexOf( 'function onWorkspacePage' ) );
	assert.ok( /markHeldBack\(\);/.test( sum ) );
	// The report Publish runs when nothing can go may take the flags over,
	// because it marks cautions the continuous rule does not, such as a file
	// with no categories at all. It gives them back when the filter is
	// switched off or the batch changes. The duplicate check was the other
	// one, and it went with the Find menu on 2026-09-25.
	assert.strictEqual( ( source.match( /flagsFromCheck = true;/g ) || [] ).length, 1,
		'the report Publish runs, and nothing else' );
	assert.ok( /if \( !on \)[\s\S]{0,200}flagsFromCheck = false/.test( source ),
		'switching the filter off gives them back' );
	assert.ok( /flagsFromCheck = false;\s*\/\/ a check's answer is about the old list/
		.test( source ), 'and so does adding files' );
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

t( 'a file removed while publishing is really stopped', function () {
	var source = fs.readFileSync(
		path.join( __dirname, '..', 'src', 'commons-batch-uploader.js' ), 'utf8' );
	assert.ok( /setState\( job, STATES\.PUBLISHING \);[\s\S]{0,900}aborters\[ job\.id \] = request\.abort/
		.test( source ),
		'publishing is a separate request and needs its own abort handle, ' +
		'or a binned file still lands on Commons' );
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
		cut( '\tfunction pump() {', '\t/**\n\t * Show the batch progress in the tab title.' )
	].join( '\n' );
	state.published = [];
	state.notices = [];
	// Kept across calls, so "and not again on the next keystroke" is an
	// assertion about the queue rather than about the harness clearing it.
	state.log = state.log || [];
	state.summaries = 0;
	return new Function( 'state', [
		'var jobs = state.jobs, paused = state.paused, running = state.running,',
		'    CONCURRENCY = 3, SETTLE_MS = 1500, STATES = state.STATES,',
		'    blobs = state.blobs, settings = state.settings || {},',
		'    dialog = null, pumpTimer = null,',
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
		'    sessionLost = !!state.sessionLost;',
		// The real one refuses a filekey with an offset behind it, because
		// that is a PARTIAL stash and publishing it truncates the file.
		'function fullyStashed( job ) { return !!job.filekey && !job.offset; }',
		'function exifCoordEdits() { return false; }',
		'function licenseWikitext( meta ) { return meta.licence || meta.raw; }',
		'function hasDescription( meta ) { return !!meta.description; }',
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
		'function logEvent( t ) { state.log.push( t ); }',
		'var mw = { notify: function ( t ) { state.notices.push( t ); } };',
		'var setTimeout = function () { return 1; };',
		body,
		'pump();',
		'state.heldForOrder = heldForOrder;',
		'state.paused = paused;',
		// Written back, so "it took a transport with it" is an assertion about
		// what the queue did rather than about what the harness was handed.
		'state.running = running;',
		'state.eligibleSoon = eligibleSoon;',
		'state.goingUp = goingUp;',
		'state.earlierPending = earlierPending;',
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
	assert.ok( /job\.prestashFailed = true;\s*return;/.test( fn ),
		'and the file is not offered for sending ahead of time again' );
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
	assert.ok( /var asked = !!job\.publishNow;[\s\S]{0,120}job\.publishNow = false/.test( proc ),
		'one file, once: the flag must not keep letting it past a paused queue' );
	// But a refusal this code calls recoverable puts the job back to NEW and
	// expects the queue to pick it up again, and a waiting queue picks up
	// nothing that was not asked for. One flaky answer must not drop a file
	// out of a ticked group for good.
	assert.strictEqual( ( proc.match( /job\.publishNow = asked;/g ) || [] ).length, 2,
		'both recoverable paths give the request back' );
	assert.ok( ( source.match( /job\.publishNow = true/g ) || [] ).length === 3,
		'Retry, Publish anyway and the ticked group ask for it, and nothing else' );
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
	var typed = source.slice( source.indexOf( "if ( key === 'filename' )" ),
		source.indexOf( "if ( key === 'filename' )" ) + 700 );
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
	assert.ok( /label: 'Copy from', align: 'top'/.test( ctor ) &&
		/label: 'Copy onto', align: 'top'/.test( ctor ),
		'two questions, asked the same way' );
	// Order on screen: from where, then onto what, then which fields.
	var fromAt = ctor.indexOf( 'this.fromField.$element' ),
		ontoAt = ctor.indexOf( 'this.ontoField.$element' ),
		fieldsAt = ctor.indexOf( 'this.fieldset.$element' );
	assert.ok( fromAt !== -1 && ontoAt > fromAt && fieldsAt > ontoAt,
		'the source, then the destination, then the fields' );
	assert.ok( ctor.indexOf( 'this.fromCommonsField.$element' ) > fromAt &&
		ctor.indexOf( 'this.fromCommonsField.$element' ) < ontoAt,
		'and the name box sits with the answer it belongs to' );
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
	assert.ok( /this\.fromRow\.setLabel\([\s\S]{0,120}named/.test( labels ),
		'the source names the file it means, on the answer that means it' );
	assert.ok( /this\.fromField\.setNotices\(/.test( labels ),
		'and why it cannot work yet is said where the answer is given' );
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
		'	keepBytesWanted = state.keepBytesWanted !== false,',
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
