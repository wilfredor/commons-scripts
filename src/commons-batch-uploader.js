// [[Category:User scripts by Wilfredor|commons-batch-uploader]] <nowiki>
/**
 * Commons Batch Uploader, metadata-first upload queue for Wikimedia Commons.
 *
 * Why this exists
 * ---------------
 * Special:UploadWizard transports every file to the upload stash BEFORE it lets
 * you open the Describe step. Uw.controller.Step.showNext() only reveals the
 * Next button when okCount === uploads.length, with finishState 'stashed'. So a
 * 300-file batch means staring at a progress bar before any metadata can be
 * typed. And what UploadWizard has sent lives only in the stash and in the
 * open tab, so closing the tab loses the session and everything typed.
 * Commons keeps a stashed file for 48 hours, not the 6 of other wikis
 * ($wgUploadStashMaxAge, raised for UploadWizard in wmf-config).
 *
 * This gadget inverts the order. Files are picked and described immediately,
 * nothing is transported yet, and a background queue uploads and publishes
 * each file as soon as its metadata is ready. The queue survives reloads: every
 * job (metadata, state, filekey) lives in IndexedDB. Only the bytes are not
 * persisted; those stay on disk and are re-bound by (name, size, lastModified)
 * when you pick the same files again, which keeps a 10 GB batch from blowing
 * through the browser storage quota.
 *
 * Why this is NOT a patch on top of UploadWizard
 * ----------------------------------------------
 * Unlocking the step gate is easy; living with the consequences is not. The
 * Details step is built around uploads that are already stashed, the preview
 * comes from prop=stashimageinfo, which needs a filekey, and publishing goes
 * through upload.details.submit(), which needs one too. Patching would mean
 * reimplementing the queue inside someone else's state machine, across 69
 * script files with no stable API. Everything the wizard's look and feel
 * actually needs is in CORE modules a gadget can load directly, so this tool
 * uses the very same widgets instead: OOUI, mw.widgets.CategoryMultiselectWidget
 * (the category autocomplete UploadWizard itself depends on) and
 * mw.widgets.DateInputWidget. Same visual standard, no dependency on internals.
 *
 * Credits
 * -------
 * No code was copied from any of these. The ideas were, and they are worth
 * naming.
 *   User:Rillke/bigChunkedUpload.js  progress in the tab title, and treating a
 *                                    dead session as something to resume from
 *                                    rather than a failure of each file
 *   Pattypan                         listing the errors and the empty fields of
 *                                    a whole batch before anything is uploaded
 *   Commons Android app              marking files that are already on Commons
 *                                    in the picker, before they are sent
 *   UploadWizard                     reading EXIF in the browser with
 *                                    mediawiki.libs.jpegmeta
 *   User:RoyZuo/WizardCat.js         offering the categories already used
 *                                    nearby as buttons, because a category box
 *                                    cannot be pasted into and the same names
 *                                    recur all through a shoot
 *
 * Install: import from your common.js, e.g.
 *   importScript( 'User:Wilfredor/commons-batch-uploader.js' );
 *
 * UI language is English on purpose. This is meant to be usable by any Commons
 * contributor, not only Spanish speakers.
 */
( function () {
	'use strict';

	var CUSTOM_LICENSE = '__custom__',
		// Its own type, so a preset being dragged is never mistaken for files
		// by the folder drop handler that sits above every row.
		PRESET_MIME = 'application/x-cbu-preset',
		DB_NAME = 'commons-batch-uploader',
		// Only ever raised, and only to add a store. A copy of the tool a
		// release behind, the gadget beside the copy on a user page, opens
		// the database as it finds it. See openDb().
		DB_VERSION = 3,
		STORE = 'jobs',
		HANDLES = 'handles',
		BYTES = 'bytes',
		// Of the space the browser will give this origin, how much this tool is
		// willing to take. The rest is left for everything else Commons keeps.
		BYTE_BUDGET = 0.5,
		// UploadWizard uses 3 parallel transports; the API rate limit is far
		// higher for image-reviewers, but 3 keeps a home connection usable.
		CONCURRENCY = 3,
		// How much goes in one request. UploadWizard sends 5 MiB and Commons
		// allows 100 MiB per request (its own maxPhpUploadSize), so 5 was a
		// conservative default rather than a limit, and measured against
		// Commons on 2026-08-24, a 24 MiB photograph took 30.8 s in five 5 MiB
		// chunks and 24.5 s in one request. About 1.5 s of pure overhead per
		// extra request. Over a batch of three hundred that is twenty minutes
		// spent on nothing. The cost of asking for more at once is that a
		// failure resends more, which is why it can be turned down.
		// Stamped by upload_fpc_scripts.py as it deploys, so a log says which
		// source produced it. The copy on this disk says 'dev', which is the
		// truth about the copy on this disk.
		SCRIPT_VERSION = 'dev',
		CHUNK_CHOICES = {
			big: 32 * 1024 * 1024,
			balanced: 10 * 1024 * 1024,
			small: 5 * 1024 * 1024
		},
		DEFAULT_CHUNK = 'big',
		// Commons refuses a request larger than this, whatever is asked for.
		MAX_REQUEST_BYTES = 100 * 1024 * 1024,
		CHUNK_RETRIES = 2,
		// Backoff for ratelimited / 5xx / network errors, in ms.
		BACKOFF = [ 5000, 15000, 60000, 180000 ],
		// How long the metadata of a file must stay untouched before the queue
		// will send it. Long enough to finish a sentence, short enough not to
		// feel stuck.
		SETTLE_MS = 6000,
		// How long a published file stays on the list before it is taken off,
		// when that is switched on. Long enough to see it go green.
		TIDY_MS = 4000,
		// How close behind one press of a button a second has to come to be
		// the other half of a double-click rather than a decision of its own.
		// Found 2026-10-23. A double-click on Publish started the queue and
		// paused it again, and one on the bin above the list answered the
		// question it asks before taking the whole list.
		DOUBLE_CLICK_MS = 500,
		// How many of the batch's own categories are offered back for reuse.
		// A shoot at one event repeats a small set; a queue with fifty
		// different ones is a queue where the strip is not the answer anyway.
		CATS_USED_MAX = 12,
		LICENSES = [
			{ data: 'self|cc-by-sa-4.0', label: 'CC BY-SA 4.0 (own work)' },
			{ data: 'self|cc-by-4.0', label: 'CC BY 4.0 (own work)' },
			{ data: 'self|cc-zero', label: 'CC0 (own work)' },
			{ data: 'Cc-by-sa-4.0', label: 'CC BY-SA 4.0 (not own work)' },
			{ data: 'Cc-by-4.0', label: 'CC BY 4.0 (not own work)' },
			{ data: 'PD-old-100-expired', label: 'PD-old-100-expired' },
			{ data: 'PD-USGov', label: 'PD-USGov' },
			// Commons has hundreds of licence templates. A fixed list can only
			// ever be a shortcut, so it ends in a way out. A user uploading
			// from Japan's QZSS site needs {{GJSTU-2.0}}, which no list would
			// have guessed.
			{ data: CUSTOM_LICENSE, label: 'Another template…' }
		],
		// Fields the "copy to selected" flow can carry across files. The
		// destination name is deliberately absent. Two files cannot share it.
		// `off` means the box starts unticked. Everything a shoot has in common
		// is on; the three fields that are ABOUT the individual photograph are
		// not, because copying them is how a batch ends up claiming that ninety
		// pictures were taken at the same second in the same spot.
		COPYABLE = [
			{ key: 'template', label: 'Description template' },
			{ key: 'params', label: 'Template parameters' },
			{ key: 'description', label: 'Description' },
			{ key: 'descriptions', label: 'Descriptions in every language' },
			{ key: 'date', label: 'Date', off: true,
				help: 'Each photograph has its own, usually read from its EXIF. ' +
					'Copy it only when the whole batch really was taken at one moment.' },
			{ key: 'source', label: 'Source' },
			{ key: 'author', label: 'Author' },
			{ key: 'license', label: 'Licence' },
			{ key: 'licenseCustom', label: 'Licence (custom template)' },
			{ key: 'lang', label: 'Description language' },
			{ key: 'categories', label: 'Categories' },
			// About one photograph, as the date is, and not kept in a preset,
			// whose editor has no box to show it in or take it out with: a
			// default preset would put it on every file added, unseen. Found
			// in review on 2 November 2026, before this went live.
			{ key: 'depicts', label: 'Depicts', off: true, preset: false,
				help: 'What one photograph shows. Copy it only when the files ' +
					'below show the same.' },
			{ key: 'location', label: 'Location', off: true,
				help: 'The coordinates come from each file\'s own GPS. Copying ' +
					'them puts every picture of the batch at one point on the map.' },
			{ key: 'extra', label: 'Other information' },
			{ key: 'raw', label: 'The whole page (hand written)', off: true,
				help: 'This is the entire file page, description included. ' +
					'Copying it makes every file below say what this one says, ' +
					'and the fields stop being used for them.' }
		],
		// The two entries of the Find menu. Named here because updateSummary
		// writes the reason a thing cannot be done onto the entry itself, and
		// rebuilding a label means knowing what it said before the reason.
		FIND_LABELS = {
			dupes: 'Which are already on Commons',
			session: 'Which were taken in one sitting'
		},
		/*
		 * Why this exists, said where somebody arriving would ask.
		 *
		 * Asked for on 2026-09-25. It is on screen while the list is EMPTY and
		 * goes away by itself the moment there are files, which is what the
		 * cbu-has-files class on the panel already tracks: an explanation is
		 * worth a screen when there is nothing else on it and is in the way
		 * once there is work.
		 *
		 * Every line is a difference that can be checked, not a boast. The
		 * fifty file cap is UploadWizard's own config (maxUploads, 50 without
		 * the mass-upload right); the 48 hours is $wgUploadStashMaxAge on
		 * Commons, checked in wmf-config on 2026-10-23 after this said six,
		 * which is the default of other wikis; the
		 * waiting is uw.controller.Step.showNext, which reveals the Next
		 * button only once every file has finished transporting.
		 */
		INTRO_POINTS = [
			[ 'Describe first, publish when you choose.',
				'UploadWizard only lets you type once every file has finished ' +
				'transporting. Here the form is there from the moment you pick ' +
				'them, and nothing reaches Commons until you press Publish.' ],
			[ 'The batch survives the tab closing.',
				'The list, the descriptions and the half sent files are kept in ' +
				'this browser. UploadWizard keeps the files on the server for ' +
				'two days and loses the session with them.' ],
			[ 'No limit of fifty files.',
				'That is UploadWizard\'s cap for anyone without the mass-upload ' +
				'right. A batch here is as long as you like.' ],
			[ 'Describe one file and copy it down the batch,',
				'or save it as a preset for the next one. Names, dates and ' +
				'coordinates can be fixed for a whole group at once, before ' +
				'anything is sent.' ]
		],
		STATE_LABEL = {
			'new': 'not sent yet',
			uploading: 'uploading',
			stashed: 'on the server',
			publishing: 'publishing',
			done: 'published',
			error: 'needs attention'
		},
		STATES = {
			NEW: 'new',            // described, nothing sent yet
			UPLOADING: 'uploading',
			STASHED: 'stashed',    // bytes on the server, filekey held
			PUBLISHING: 'publishing',
			DONE: 'done',
			ERROR: 'error'
		},
		// Two stages on purpose. Booting needs almost nothing, so the entry
		// point appears even on a page whose other modules are still loading;
		// the heavy widgets are fetched when the workspace is actually opened.
		// oojs-ui-windows is gone with the modal it existed for.
		BOOT_MODULES = [ 'mediawiki.api', 'mediawiki.util' ],
		UI_MODULES = [
			'mediawiki.Title',
			'oojs-ui-core', 'oojs-ui-widgets',
			'oojs-ui.styles.icons-content', 'oojs-ui.styles.icons-editing-core',
			'oojs-ui.styles.icons-interactions', 'oojs-ui.styles.icons-moderation',
			'oojs-ui.styles.icons-movement',
			// copy and calendar live here, mapPin in the location pack. Both
			// were being used without being asked for. The icons resolved only
			// as long as something else on the page happened to have loaded
			// them, and rendered as nothing at all when it had not.
			'oojs-ui.styles.icons-editing-advanced', 'oojs-ui.styles.icons-location',
			'mediawiki.widgets', 'mediawiki.widgets.CategoryMultiselectWidget',
			'mediawiki.widgets.DateInputWidget',
			// The library UploadWizard uses to read EXIF in the browser.
			'mediawiki.libs.jpegmeta',
			// Writing P18 means editing Wikidata from a Commons page.
			'mediawiki.ForeignApi'
		];

	var DOC_PAGE = 'User:Wilfredor/commons-batch-uploader',
		// Where a report goes. The talk page of the tool's own documentation,
		// which is where the three threads there already are, and where
		// DiscussionTools will thread the answer.
		REPORT_PAGE = 'User talk:Wilfredor/commons-batch-uploader',
		// Enough of the log to show what the tool was doing, not so much that
		// a talk page becomes a transcript.
		REPORT_LOG_LINES = 40,
		REPORT_ERROR_LINES = 10,
		EXIF_TOOL_PAGE = 'User:Wilfredor/commons-batch-uploader-exif.js',
		// The same file as a hidden gadget, which is where it comes from when
		// this tool runs as a gadget. The tool's own gadget lists it among its
		// dependencies, so the two arrive together or not at all. See
		// loadExifTool().
		EXIF_GADGET = 'ext.gadget.commons-batch-uploader.exif',
		// Whether ResourceLoader runs this file, as it does a gadget. It gives
		// the file a module object, the way Node does, but only a browser has
		// mw. Imported from a user's own page the file runs as a bare script,
		// with no module at all.
		AS_GADGET = typeof module !== 'undefined' && !!module && !!module.exports &&
			typeof mw !== 'undefined',
		// The EXIF block is at the front of a JPEG and can never exceed 64 KB,
		// so the edits only ever need the head of the file. The rest is passed
		// through as a Blob slice, which is what makes editing a 700 MB file
		// cost nothing.
		EXIF_HEAD = 256 * 1024,
		// Second try, for a file whose metadata block is unusually fat.
		EXIF_HEAD_WIDE = 8 * 1024 * 1024;

	var exifTool = null;

	/**
	 * Load the byte-surgery half on demand, the first time it is needed.
	 *
	 * A gadget loads it as the gadget it is then, by name. Code fetched from a
	 * user's page is code no interface administrator has looked at, and a
	 * gadget must not run any.
	 */
	function loadExifTool() {
		if ( exifTool ) {
			return $.Deferred().resolve( exifTool ).promise();
		}
		var loading = AS_GADGET ?
			mw.loader.using( EXIF_GADGET ).then( function ( req ) {
				return req( EXIF_GADGET );
			} ) :
			$.getScript(
				mw.util.getUrl( EXIF_TOOL_PAGE, { action: 'raw', ctype: 'text/javascript' } )
			).then( function () {
				return window.cbuExifSurgery;
			} );
		return loading.then( function ( tool ) {
			exifTool = tool;
			return exifTool;
		}, function () {
			// A request that got no answer, said the way mediawiki.api says
			// it, so that the queue sends the file again after a while. Found
			// 2026-10-23. The failure came as jQuery's request object, which
			// stopped the file as one whose EXIF could not be rewritten, with
			// [object Object] for the reason.
			//
			// Not as a gadget. ResourceLoader marks a module whose request
			// failed as failed, and every later using() of it fails at once
			// without asking again, so until the page is reloaded each try
			// would fail the same way. Found in review on 2026-11-11. The file
			// is stopped instead, with a sentence that says to reload.
			return $.Deferred().reject( AS_GADGET ? 'exif-unloaded' : 'http' ).promise();
		} );
	}

	/**
	 * Produce the File that should actually be uploaded for a job.
	 *
	 * Only the head of the file is read and rewritten; everything after it is
	 * reused as a slice of the original, so nothing large is copied. The file on
	 * disk is never modified.
	 *
	 * @param {Object} job
	 * @return {jQuery.Promise<File>} with the bytesGeneration the File was made
	 *  for as its second value
	 */
	function fileForUpload( job ) {
		var file = blobs[ job.id ],
			// Derived here too, so the bytes are right even if something moved
			// the location without going through syncExifCoords.
			edits = exifCoordEdits( job ),
			// Which version of the bytes these edits make, read with them and
			// handed on with the File, see resumableChunkedStash().
			generation = job.bytesGeneration || 0;
		if ( !file || !edits || file.type !== 'image/jpeg' ) {
			return $.Deferred().resolve( file, generation ).promise();
		}
		// What the photograph carries is known only once its EXIF has been
		// read, and until then a Location copied out of its own GPS looks like
		// coordinates somebody typed. Found 2026-10-16. A geotagged JPEG that
		// changed on disk was taken again from the copy kept in the browser,
		// adoptBytes() dropped what had been read from it so that the new
		// bytes would be read instead, and the transfer asked for the edits
		// before that read had landed. The file went to Commons rebuilt, with
		// its MakerNote and its thumbnail gone and a hash that was no longer
		// its own, though nobody had asked for an edit.
		if ( exifReading[ job.id ] ) {
			var later = $.Deferred(),
				again = function () {
					fileForUpload( job ).then( later.resolve, later.reject );
				};
			exifReading[ job.id ].then( again, again );
			return later.promise();
		}
		// The metadata sits at the front, but a fat XMP block can push the EXIF
		// segment past a small window. Widen it once rather than splice the
		// file at the wrong place.
		function attempt( window ) {
			return loadExifTool().then( function ( tool ) {
				return file.slice( 0, window ).arrayBuffer().then( function ( head ) {
					var bytes = new Uint8Array( head ),
						segments = tool.findMetadataSegments( bytes );
					if ( !segments ) {
						return $.Deferred().reject( 'not-a-jpeg' ).promise();
					}
					if ( segments.some( function ( seg ) {
						return seg.truncated;
					} ) ) {
						return $.Deferred().reject( 'truncated' ).promise();
					}
					var writes = edits.date || edits.latitude !== undefined;
					// Found 2026-10-23. EXIF behind a multi-part ICC profile or
					// extended XMP that crossed the window was refused as missing,
					// beside a notice quoting the GPS read from it. A walk that
					// stopped before the scan proves nothing, so it is read wider.
					if ( writes && segments.unfinished && !segments.some( function ( seg ) {
						return seg.kind === 'exif';
					} ) ) {
						return $.Deferred().reject( 'unfinished' ).promise();
					}
					var changed;
					try {
						changed = tool.rewriteExif( bytes, edits );
						// Handed back as it came, the file has no EXIF block, or one
						// no parser can read, and it is given a new one. Found
						// 2026-10-23. The first was refused, and the way out it was
						// offered took the coordinates off the file page too. The
						// second went up unchanged, under a row saying they had been
						// written into it.
						if ( changed === bytes && writes ) {
							changed = tool.addExif ? tool.addExif( bytes, edits ) : bytes;
						}
					} catch ( e ) {
						if ( e && e.message === 'exif-too-big' ) {
							return $.Deferred().reject( 'exif-too-big' ).promise();
						}
						throw e;
					}
					if ( changed === bytes && writes ) {
						// The module page is deployed on its own, and one from
						// before addExif() leaves a file with no EXIF block as it
						// was. Such a file is still refused rather than sent.
						return $.Deferred().reject( 'no-exif' ).promise();
					}
					if ( edits.strip && edits.strip.length ) {
						var stripped = tool.stripMetadata( changed, edits.strip );
						if ( stripped.truncated ) {
							return $.Deferred().reject( 'truncated' ).promise();
						}
						changed = stripped.bytes;
					}
					return new File( [ changed, file.slice( window ) ], file.name,
						{ type: file.type, lastModified: file.lastModified } );
				} );
			} );
		}

		return attempt( EXIF_HEAD ).then( null, function ( reason ) {
			if ( reason === 'truncated' || reason === 'unfinished' ) {
				return attempt( EXIF_HEAD_WIDE );
			}
			return $.Deferred().reject( reason ).promise();
		} ).then( function ( changed ) {
			return $.Deferred().resolve( changed, generation ).promise();
		}, function ( reason ) {
			// The writer could not be fetched, which says nothing about the
			// file. Handed on for the queue to try again, see loadExifTool().
			if ( reason === 'http' ) {
				return $.Deferred().reject( reason ).promise();
			}
			// Uploading the original in silence would mean the coordinates the
			// user typed, or the serial number they asked to remove, quietly
			// travel to Commons anyway. Say so and refuse the file instead.
			// A reason that is not a word stays out of the sentence, where an
			// object printed as [object Object].
			job.error = reason === 'no-exif' ?
				'This file carries no EXIF block, so the coordinates cannot be written ' +
					'into it. Empty the Location field to upload it as it is.' :
				reason === 'exif-too-big' ?
					'The EXIF block of this file is too large to take the coordinates ' +
						'as well, so nothing was sent. Empty the Location field to upload ' +
						'it as it is, without them.' :
				reason === 'unfinished' ?
					'The metadata at the start of this file could not be followed to ' +
						'its end, so the coordinates cannot be written into it, and ' +
						'nothing was sent. Empty the Location field to upload it as it ' +
						'is, without them.' :
				reason === 'exif-unloaded' ?
					'The part of this tool that rewrites the EXIF could not be loaded, ' +
						'so nothing was sent. Reload the page and press Retry.' :
				'The EXIF could not be rewritten' + ( typeof reason === 'string' ?
					' (' + reason + ')' : '' ) + ', so nothing was sent.';
			// The code goes with the sentence. A code left over from an earlier
			// failure the wiki would fix by itself had Publish send this file
			// again, as one that Commons could not store.
			job.errorCode = 'exif-failed';
			job.errorInfo = '';
			setState( job, STATES.ERROR );
			return $.Deferred().reject( 'exif-failed' ).promise();
		} );
	}

	// EXIF lives in the first segments of a JPEG, so there is no reason to read
	// a 60 MP file into memory to find a date.
	var EXIF_SLICE = 512 * 1024;

	var api = null,
		db = null,
		jobs = [],          // persisted records
		blobs = {},         // id -> File, in memory only
		rows = {},          // id -> Row
		running = 0,
		paused = true,
		aborters = {},
		// Which files are being sent ahead of time, in MEMORY only. It was
		// living on the job, so saveJob wrote it to the database and a reload
		// brought back a file that claimed for ever to be uploading, next to
		// the error that had actually stopped it.
		prestashing = {},
		// Which files have had their publish request sent, in memory only, for
		// beyondRecall(). Like `prestashing`, it is not a thing to keep on the
		// job, where saveJob would write it to the database.
		publishSent = {},
		// Which files were asked for by name when their attempt took the
		// request off them, in memory only, so a reload starts with none.
		// Here rather than in the attempt, because a hand unticking the box
		// has to be able to take it back, and a press asking for the file
		// again to give it back. See processJob() and attemptBeforePublish().
		askedNow = {},
		// The file the queue is waiting for before it publishes the next one.
		// Held only so the log says it once instead of on every keystroke.
		heldForOrder = null,
		dialog = null,               // the workspace, once it is on the page
		overlay = null,
		folderResumeAvailable = false,
		originalTitle = null,
		lastTicked = null,
		updateFolderBar = function () {},   // replaced when the dialog is built
		dbLive = false,                     // false once the database is closed
		settingsUnread = false,             // the page failed to load: never save
		// A setting, read from the user's page, and null until it has been.
		// It started true, so a reload, or a tab left in the background where
		// the workspace never mounts, copied a whole batch into the browser
		// for somebody who had switched that off. Found in review 2026-10-17.
		keepBytesWanted = null,
		storageFull = false,                // said once, in the notice bar
		pumpTimer = null,
		sessionLost = false,
		// Another tab upgraded the database, so this page let go of it and
		// can record nothing more. See stopForUpgrade().
		upgradedElsewhere = false,
		jpegmeta = null,
		lastRemoved = null;

	/* ------------------------------------------------------------ storage */

	function openDb() {
		return new Promise( function ( resolve, reject ) {
			var req = indexedDB.open( DB_NAME, DB_VERSION );
			req.onupgradeneeded = function () {
				if ( !req.result.objectStoreNames.contains( STORE ) ) {
					req.result.createObjectStore( STORE, { keyPath: 'id' } );
				}
				// A FileSystemDirectoryHandle IS structured-cloneable, so the
				// folder itself can be remembered across sessions even though
				// the file contents deliberately are not.
				if ( !req.result.objectStoreNames.contains( HANDLES ) ) {
					req.result.createObjectStore( HANDLES );
				}
				// The bytes themselves. Kept apart from the job records because
				// they are read once, at start-up, and would otherwise be
				// carried along by every metadata write.
				if ( !req.result.objectStoreNames.contains( BYTES ) ) {
					req.result.createObjectStore( BYTES );
				}
			};
			req.onsuccess = function () {
				resolve( req.result );
			};
			req.onerror = function () {
				// A newer copy of this tool has raised the version already,
				// as the copy on a user page does to someone who then turns
				// to the gadget a release behind it. A version only ever adds
				// a store, so the one found holds every store this copy uses.
				if ( req.error && req.error.name === 'VersionError' ) {
					var asFound = indexedDB.open( DB_NAME );
					asFound.onsuccess = function () {
						resolve( asFound.result );
					};
					asFound.onerror = function () {
						reject( asFound.error );
					};
					return;
				}
				reject( req.error );
			};
			// Another tab holding the old version blocks the upgrade. Say so at
			// once, the fix is to close that tab, but keep waiting, because
			// closing it lets onsuccess fire and everything carries on.
			req.onblocked = function () {
				if ( mw.notify ) {
					mw.notify( 'Batch upload is open in another tab with an ' +
						'older version. Close that tab and this page will ' +
						'carry on by itself.', { type: 'warn' } );
				}
				setTimeout( function () {
					reject( new Error( 'blocked by another tab' ) );
				}, 15000 );
			};
		} );
	}

	function tx( mode ) {
		return db.transaction( STORE, mode ).objectStore( STORE );
	}

	/*
	 * Keeping the bytes.
	 *
	 * This tool used to store only the metadata, on the grounds that a batch is
	 * several gigabytes and the browser would not hold it. That was wrong: the
	 * quota is a share of the free disk, tens of gigabytes on any machine that
	 * can hold the photographs in the first place, and navigator.storage tells
	 * us exactly how much. Storing the bytes is what turns "select the same 136
	 * files again" into nothing at all, on every browser, with no permission
	 * prompt and no folder to reconnect.
	 *
	 * Each file is dropped the moment it is published, so the space in use
	 * shrinks as the batch runs rather than growing.
	 */
	function putBytes( id, file ) {
		if ( !dbLive ) {
			return Promise.reject( new Error( 'storage closed' ) );
		}
		return new Promise( function ( resolve, reject ) {
			var request = db.transaction( BYTES, 'readwrite' )
				.objectStore( BYTES ).put( file, id );
			request.onsuccess = function () {
				resolve( true );
			};
			request.onerror = function () {
				reject( request.error );
			};
		} );
	}

	function getBytes( id ) {
		if ( !dbLive || !db.objectStoreNames.contains( BYTES ) ) {
			// Its neighbours all check this. Without it, asking for the bytes
			// after another tab upgraded the database threw from inside the
			// Promise, and the caller got a DOMException where it expected a
			// plain "there is no copy".
			return Promise.resolve( null );
		}
		return new Promise( function ( resolve ) {
			var request = db.transaction( BYTES, 'readonly' )
				.objectStore( BYTES ).get( id );
			request.onsuccess = function () {
				resolve( request.result || null );
			};
			request.onerror = function () {
				resolve( null );
			};
		} );
	}

	function deleteBytes( id ) {
		if ( !dbLive || !db.objectStoreNames.contains( BYTES ) ) {
			return;
		}
		try {
			db.transaction( BYTES, 'readwrite' ).objectStore( BYTES ).delete( id );
		} catch ( e ) {
			mw.log.warn( '[commons-batch-uploader] could not drop bytes', e );
		}
	}

	/*
	 * Bytes that changed under the transfer.
	 *
	 * The browser does not send a file, it sends a REFERENCE to one: a path,
	 * plus the size and the modification time the file had when it was picked.
	 * Every read checks that pair against the disk, so a file re-exported over
	 * itself, touched by a sync client or rewritten by another tool while the
	 * queue was working makes the request fail before it leaves the machine,
	 * with net::ERR_UPLOAD_FILE_CHANGED. api.php never sees it. mediawiki.api
	 * only knows the request got no answer, and reports 'http', the same code
	 * a dropped connection gets, which is retryable. So the file went round the
	 * whole backoff ladder failing in exactly the same way, nine requests for
	 * nothing, and the row ended up saying "http". Reported 2026-09-16.
	 *
	 * A chunked transfer is the exposed case: file.slice() is checked again for
	 * every chunk, so a 700 MB file has hundreds of moments in which to catch
	 * the change, and the ones it catches are the ones halfway through.
	 */
	function stillReadable( file ) {
		if ( !file ) {
			return Promise.resolve( false );
		}
		// One byte answers the question and costs nothing on a 60 MP file,
		// but it has to be a byte the disk holds. A plain File is checked
		// against its snapshot whichever part of it is read. The File handed
		// to a transfer that writes coordinates is not plain. fileForUpload()
		// puts the rewritten head, held in memory, in front of a slice of the
		// original, and reading the first byte of that never asked the disk
		// anything. Found 2026-10-16. Such a JPEG changed on disk under its
		// transfer, and the failure was taken for a dropped connection, with
		// a backoff and "http" on the row. The last byte is on the disk
		// whenever any of the file is.
		return file.slice( Math.max( 0, file.size - 1 ) ).arrayBuffer().then( function () {
			return true;
		}, function () {
			return false;
		} );
	}

	/**
	 * The handle remembered for this job, if the permission still holds.
	 *
	 * queryPermission only, never requestPermission: this runs in the middle of
	 * a transfer, where there is no user gesture left to spend, and a prompt
	 * raised without one is refused by the browser anyway.
	 *
	 * @param {Object} job
	 * @return {Promise} resolves with a FileSystemFileHandle or null
	 */
	function handleFor( job ) {
		if ( !job.identity || !filePickingSupported() ) {
			return Promise.resolve( null );
		}
		return getFileHandles().then( function ( list ) {
			var entry = list.filter( function ( item ) {
				return item && item.handle && item.identity === job.identity;
			} )[ 0 ];
			if ( !entry ) {
				return null;
			}
			return entry.handle.queryPermission( { mode: 'read' } ).then(
				function ( state ) {
					return state === 'granted' ? entry.handle : null;
				},
				function () {
					return null;
				}
			);
		} ).catch( function () {
			return null;
		} );
	}

	/**
	 * Take fresh bytes for a job and throw away everything that described the
	 * old ones.
	 *
	 * The checkpoint goes even when the size is identical. A filekey and an
	 * offset name bytes that are already on the server, and carrying on into
	 * them with a file that has been rewritten assembles the front of one
	 * photograph and the back of another. That is the same shape as the failure
	 * that published a 15 MB photograph as its first 5 MB chunk on 2026-08-24,
	 * and it is not worth saving a restart over.
	 *
	 * @param {Object} job
	 * @param {File} file
	 * @return {string} 'repaired'
	 */
	function adoptBytes( job, file, fromStorage ) {
		job.identity = identity( file );
		job.size = file.size;
		job.bytesLost = false;
		job.bytesChanged = false;
		job.nameAmbiguous = false;
		job.filekey = null;
		job.offset = 0;
		job.stashedSize = 0;
		if ( !fromStorage ) {
			// keepBytes() keeps nothing for a job that is already stored, so
			// without this the old bytes are the ones a reload would bring
			// back. Not done for bytes that CAME from storage: dropping the
			// copy to write the same copy back risks losing it to a full quota
			// between the two, and it is the only copy left.
			job.stored = false;
			deleteBytes( job.id );
		}
		blobs[ job.id ] = file;
		if ( !fromStorage ) {
			keepBytes( job );
		}
		// These are not the bytes the EXIF was read from, and that read happens
		// once per job id. Without clearing both marks, a photograph exported
		// again over itself kept the date, the camera and the coordinates of
		// the version it replaced. applyExif() only fills fields the user has
		// not touched, so re-reading costs nothing typed.
		delete exifAsked[ job.id ];
		// Where the replaced bytes said the photograph was taken, kept for the
		// read of the new ones. Found 2026-10-23. A Location filled from the
		// camera's GPS is never empty again, so the photograph exported again
		// with its GPS corrected, or with its location taken out, went to
		// Commons at the old point, and had that point written back into its
		// bytes. Left alone when nothing was read, so a file taken twice
		// before its read lands is still compared with the bytes that were.
		if ( job.exifNow ) {
			job.exifCoordsBefore = job.exifNow.coords || '';
		}
		delete job.exifNow;
		ensureExif( [ job ] );
		// The refusal the old bytes earned describes them too.
		forgetFileChanged( job );
		saveJob( job );
		if ( rows[ job.id ] ) {
			// So does the picture on the row, and bindThumb() draws nothing
			// while the row still holds one. Found 2026-10-23. A row that took
			// the version exported since went on showing the one it replaced,
			// so nothing on screen said which photograph it now held.
			if ( rows[ job.id ].objectUrl ) {
				URL.revokeObjectURL( rows[ job.id ].objectUrl );
				rows[ job.id ].objectUrl = null;
			}
			rows[ job.id ].refreshStatus();
		}
		return 'repaired';
	}

	/**
	 * Say that the bytes are gone, and stop the queue pretending otherwise.
	 *
	 * The copy kept in the browser goes with them: it was made from the same
	 * reference and cannot be read either, so leaving it there would have a
	 * reload restore bytes that fail again. Dropping the file from `blobs` is
	 * also what makes the job ineligible, which is how the retry ladder stops,
	 * and what puts the magnifier in the row.
	 *
	 * @param {Object} job
	 */
	function noteBytesChanged( job ) {
		delete blobs[ job.id ];
		job.bytesChanged = true;
		job.bytesLost = false;
		job.stored = false;
		job.filekey = null;
		job.offset = 0;
		job.stashedSize = 0;
		deleteBytes( job.id );
		saveJob( job );
		if ( rows[ job.id ] ) {
			rows[ job.id ].refreshStatus();
		}
	}

	/**
	 * Take the refusal of a file that changed on disk off it, once the file has
	 * been picked up again.
	 *
	 * Found 2026-10-16. Picking such a file up again, with the magnifier or by
	 * adding its folder again, bound the version that is there now and left
	 * the row as the refusal had left it. It stayed stopped, which Publish
	 * passes over, it went on telling the user to press a magnifier it no
	 * longer showed, and a file refused while it was being sent ahead of time
	 * was never sent ahead of time again.
	 *
	 * It acts only on the code that refusal leaves. adoptBytes() is also how a
	 * transfer mends itself halfway, and there the attempts already spent are
	 * what stops a file that a sync client keeps rewriting from being sent for
	 * ever. The words are only taken off when they are that refusal's, so a
	 * reason written since by anything else stays on the row.
	 *
	 * @param {Object} job
	 * @return {boolean} whether anything was cleared
	 */
	function forgetFileChanged( job ) {
		if ( job.errorCode !== 'filechanged' ||
			( job.error && job.error !== uploadErrorText( 'filechanged' ) ) ) {
			return false;
		}
		job.errorCode = null;
		job.errorInfo = null;
		// Withdrawn because those bytes could not be read, and these can.
		job.prestashFailed = false;
		job.attempts = 0;
		clearError( job );
		return true;
	}

	/**
	 * Make sure the bytes of a job can still be read, and mend them if not.
	 *
	 * Three ways back, cheapest first: the file in hand, the same path read
	 * again through its remembered handle, and the copy kept in the browser.
	 * The middle one is the one that matters, because the usual reason a file
	 * changes is that its author exported a better version over it, and that
	 * version is the one they want on Commons.
	 *
	 * @param {Object} job
	 * @return {Promise} resolves 'ok' or 'repaired', rejects 'filechanged'
	 */
	function usableBytes( job ) {
		return stillReadable( blobs[ job.id ] ).then( function ( ok ) {
			if ( ok ) {
				return 'ok';
			}
			return handleFor( job ).then( function ( handle ) {
				if ( !handle ) {
					return null;
				}
				return handle.getFile().then( function ( file ) {
					return stillReadable( file ).then( function ( fresh ) {
						return fresh ? { file: file, handle: handle } : null;
					} );
				}, function () {
					return null;
				} );
			} ).then( function ( found ) {
				if ( found ) {
					return found;
				}
				// The only way back for a file chosen through <input>, which
				// hands out no handle at all.
				return getBytes( job.id ).then( function ( kept ) {
					if ( !kept ) {
						return null;
					}
					return stillReadable( kept ).then( function ( fresh ) {
						return fresh ? { file: kept, fromStorage: true } : null;
					} );
				} );
			} ).then( function ( found ) {
				if ( !found ) {
					return Promise.reject( 'filechanged' );
				}
				if ( found.handle ) {
					// The handle is remembered under the identity the file USED
					// to have, and adoptBytes is about to change that identity.
					// Without this the automatic repair works once and never
					// again for that file, and Reconnect stops finding it too.
					rememberFileHandles( [ {
						identity: identity( found.file ), handle: found.handle
					} ] );
				}
				return adoptBytes( job, found.file, found.fromStorage );
			} );
		} );
	}

	/**
	 * Tell a dropped connection apart from a file that changed under the
	 * transfer.
	 *
	 * From here the two look the same: a request that never got an answer,
	 * which mediawiki.api reports as 'http' either way. The disk is what tells
	 * them apart, so the disk is what gets asked, once, and only when something
	 * has already failed.
	 *
	 * @param {Object} job
	 * @param {File} sent What was actually handed to the transfer
	 * @param {string} code
	 * @param {Object} result
	 * @param {jQuery.Deferred} deferred
	 */
	function classifyStashFailure( job, sent, code, result, deferred ) {
		if ( String( code ) !== 'http' && String( code ) !== '0' ) {
			deferred.reject( code, result );
			return;
		}
		stillReadable( sent ).then( function ( ok ) {
			if ( ok ) {
				deferred.reject( code, result );
				return;
			}
			usableBytes( job ).then( function () {
				logEvent( 'changed on disk while it was being sent, ' +
					'reading it again', null, job.meta.filename );
				deferred.reject( 'filerefreshed', result );
			}, function () {
				logEvent( 'changed on disk, nothing was sent', null,
					job.meta.filename );
				noteBytesChanged( job );
				deferred.reject( 'filechanged', result );
			} );
		} );
	}

	/**
	 * Put back the bytes of everything still waiting, straight from storage.
	 * This is the whole point of keeping them. An interrupted batch carries on
	 * by itself, and the only files that still have to be found by hand are the
	 * ones there was no room for.
	 *
	 * @return {Promise}
	 */
	/**
	 * Ask the browser not to evict a batch that is halfway through.
	 *
	 * Asked for HERE, and only with files actually waiting, because in some
	 * browsers this opens a permission prompt, and a prompt on every Commons
	 * page load, to protect a queue that does not exist, is exactly the kind of
	 * message that trains people to dismiss the ones that matter.
	 */
	function keepStorage() {
		if ( !navigator.storage || !navigator.storage.persist ) {
			return;
		}
		navigator.storage.persisted().then( function ( already ) {
			return already || navigator.storage.persist();
		} ).catch( function () {} );
	}

	function restoreBytes() {
		if ( !dbLive || !db.objectStoreNames.contains( BYTES ) ) {
			return Promise.resolve();
		}
		var waiting = jobs.filter( function ( job ) {
			return job.stored && !blobs[ job.id ] && job.state !== STATES.DONE;
		} );
		if ( !waiting.length ) {
			return Promise.resolve();
		}
		return Promise.all( waiting.map( function ( job ) {
			return getBytes( job.id ).then( function ( file ) {
				if ( file ) {
					blobs[ job.id ] = file;
					job.bytesLost = false;
					ensureExif( [ job ] );
				} else {
					job.bytesLost = true;    // it WAS kept, and is not there now
					// Evicted, or written by a version that could not store
					// them. Say so by the flag, so the notice counts it as
					// missing.
					job.stored = false;
					saveJob( job );
				}
				// The rows are built by init(), which runs BEFORE this finishes:
				// they were drawn while the bytes were still being read out of
				// the database, and nothing told them the file had arrived. So
				// every row went on saying "Select this file again" about a file
				// that was sitting in memory, for as long as the page stayed
				// open. Refreshing the row it belongs to is the whole fix.
				if ( rows[ job.id ] ) {
					rows[ job.id ].refreshStatus();
				}
			} );
		} ) ).then( function () {
			var back = waiting.filter( function ( job ) {
				return blobs[ job.id ];
			} ).length;
			logEvent( 'restored ' + back + ' of ' + waiting.length +
				' kept files from browser storage' );
			updateSummary();
			pump();                          // a restored file may be ready to go
		} );
	}

	/**
	 * How many more bytes this tool may store, from what the browser reports.
	 *
	 * @return {Promise<number>} Bytes available, 0 when storage cannot be measured
	 */
	function byteRoom() {
		if ( !navigator.storage || !navigator.storage.estimate ) {
			// No way to ask means no way to know we are about to fill the disk.
			return Promise.resolve( 0 );
		}
		return navigator.storage.estimate().then( function ( estimate ) {
			var quota = estimate.quota || 0,
				used = estimate.usage || 0;
			return Math.max( 0, quota * BYTE_BUDGET - used );
		} ).catch( function () {
			return 0;
		} );
	}

	/**
	 * Store one file's bytes, if there is room for them. Sequential on purpose:
	 * a batch is copied into the browser's storage a file at a time so the
	 * interface stays answerable, and so the room left is re-measured as it
	 * fills rather than being read once for a hundred and thirty-six files.
	 */
	var byteChain = Promise.resolve();

	function keepBytes( job ) {
		var file = blobs[ job.id ];
		if ( !file || job.stored || job.state === STATES.DONE || !keepBytesWanted ) {
			return;
		}
		byteChain = byteChain.then( function () {
			// Read again, here. Copies are written one at a time, so a file can
			// wait its turn for a long while, and what it is bound to can
			// change in that time: re-exporting a photograph and reconnecting
			// the folder replaces the bytes. Keeping the File captured before
			// the wait wrote the OLD version into the browser, and after a
			// reload that old version is what went to Commons.
			var current = blobs[ job.id ];
			// The queue may have finished or dropped it while it waited its turn.
			// Or the setting went off meanwhile, which is not a full disk.
			if ( job.stored || job.cancelled || job.state === STATES.DONE ||
				!current || !keepBytesWanted ) {
				return null;
			}
			return byteRoom().then( function ( room ) {
				if ( room < current.size ) {
					storageFull = true;
					return null;
				}
				return putBytes( job.id, current ).then( function () {
					// Asked again, because the copy takes time and the file
					// can land inside it. The guards above run at the START of
					// the turn, and copies are made one file at a time, so a
					// file published between them and here was left with its
					// whole copy in the browser, marked `stored`, and nothing
					// would ever read it again: restoreBytes skips published
					// jobs, and only taking the row off the list drops the
					// bytes. A long batch then ends on a full disk, which is
					// the one thing dropping them at publication is for.
					if ( job.cancelled || job.state === STATES.DONE ) {
						deleteBytes( job.id );
						return null;
					}
					// And the setting, here as at the start of the turn. Found
					// 2026-10-16. Unticking "Keep a copy of the files in this
					// browser" in the middle of a batch of three hundred freed
					// only the copies already marked stored, because that is
					// all applySettings() can see, and every file still in
					// line was written anyway, this one included, though the
					// help promises to keep the disk untouched. Read now and
					// not when the copy was queued, so a box unticked and
					// ticked again during the copy keeps it. The record is
					// written again, so that it cannot go on claiming a copy,
					// as Undo left it doing until 2026-10-23.
					if ( !keepBytesWanted ) {
						deleteBytes( job.id );
						saveJob( job );
						return null;
					}
					job.stored = true;
					saveJob( job );
					updateSummary();
				} );
			} );
		} ).catch( function ( error ) {
			// A quota error here costs the resume, not the upload.
			mw.log.warn( '[commons-batch-uploader] could not keep bytes', error );
			// A connection closed for another tab's upgrade is not a full disk.
			// Found 2026-10-23. Every file added after that upgrade was said to
			// have found no room in the browser, on its row and in the notice,
			// when the page only needed reloading.
			if ( dbLive ) {
				storageFull = true;
			}
		} );
	}

	function loadJobs() {
		return new Promise( function ( resolve, reject ) {
			var req = tx( 'readonly' ).getAll();
			req.onsuccess = function () {
				resolve( inListOrder( req.result || [] ) );
			};
			req.onerror = function () {
				reject( req.error );
			};
		} );
	}

	/**
	 * The records in the order the list was built, which the database does not keep.
	 *
	 * Found 2026-10-23. IndexedDB hands records back sorted by their key, as
	 * its specification says an object store's records are, and the key is
	 * the file's name, size and date. A day out added in the order it was
	 * taken, phone and camera mixed, came back after a reload sorted by
	 * the cameras' own names, and publishing in the order listed sent
	 * "Wien trip 02" before "Wien trip 01".
	 *
	 * A record with no position was written before positions existed. It
	 * comes first, in the order it came out of the database, which is the
	 * order it has been listed in since the last reload, because every file
	 * with a position was added after it, at the end of the list.
	 *
	 * @param {Object[]} stored
	 * @return {Object[]}
	 */
	function inListOrder( stored ) {
		return stored.map( function ( job, at ) {
			return { job: job, at: at };
		} ).sort( function ( a, b ) {
			return ( a.job.position || 0 ) - ( b.job.position || 0 ) || a.at - b.at;
		} ).map( function ( entry ) {
			return entry.job;
		} );
	}

	function saveJob( job ) {
		if ( !dbLive || job.cancelled ) {
			// The user removed this row. A request still in flight (a title
			// check, a hash, the tail of an upload) would otherwise write the
			// record straight back after deleteJob removed it, and the file
			// would reappear in the queue on the next reload.
			return;
		}
		// The record only. The bytes live in their own store, written once and
		// dropped on publication, so a metadata edit does not rewrite the file.
		// dbLive is checked above: after another tab upgrades the database this
		// connection is closed, and a write from a click handler would throw.
		tx( 'readwrite' ).put( job );
	}

	function deleteJob( id ) {
		if ( !dbLive ) {
			return;
		}
		tx( 'readwrite' ).delete( id );
		deleteBytes( id );
	}

	/**
	 * Resolves once the write has landed, so the turn that made it ends with
	 * it, and never rejects. A folder that could not be remembered is still
	 * read, and its files are still added.
	 *
	 * @return {Promise<boolean>} whether it was written
	 */
	function putHandle( key, handle ) {
		if ( !dbLive ) {
			return Promise.resolve( false );
		}
		return new Promise( function ( resolve ) {
			try {
				var req = db.transaction( HANDLES, 'readwrite' ).objectStore( HANDLES )
					.put( handle, key );
				req.onsuccess = function () {
					resolve( true );
				};
				req.onerror = function () {
					resolve( false );
				};
			} catch ( e ) {
				resolve( false );
			}
		} );
	}

	function getHandle( key ) {
		if ( !dbLive ) {
			return Promise.resolve( null );
		}
		return new Promise( function ( resolve ) {
			var req = db.transaction( HANDLES, 'readonly' ).objectStore( HANDLES ).get( key );
			req.onsuccess = function () {
				resolve( req.result || null );
			};
			req.onerror = function () {
				resolve( null );
			};
		} );
	}

	/*
	 * Changes to the handles store, made one after another.
	 *
	 * Each of them reads a list, works out the new one and writes it back.
	 * Found 2026-10-16. Three folders dropped in one gesture each read the
	 * list before any of them had written it, so the last write won and one
	 * folder of the three was remembered. After a reload the files of the
	 * other two were not rebound. A turn ends when its write has landed, and
	 * one that failed does not hold up the turns behind it.
	 */
	var handleTurns = Promise.resolve();

	function inHandleTurn( step ) {
		var turn = handleTurns.then( step ).then( null, function () {
			return null;
		} );
		handleTurns = turn;
		return turn;
	}

	/* -------------------------------------------------------------- utils */

	function identity( file ) {
		return file.name + '|' + file.size + '|' + file.lastModified;
	}

	/**
	 * Commons rejects a number of characters in page titles outright; a batch
	 * that only discovers this at publish time has already burned the upload.
	 */
	function sanitizeTitle( name ) {
		var dot = name.lastIndexOf( '.' ),
			base = dot > 0 ? name.slice( 0, dot ) : name,
			ext = dot > 0 ? name.slice( dot + 1 ).toLowerCase() : '';
		// What a title cannot hold, and the colon and slash that MediaWiki
		// rewrites in a file name. Not the question mark, which is a legal
		// title character. Found 2026-10-16. "Who'll Bell the Cat?.jpg" was
		// published without its question mark while the box still showed
		// it, and Commons holds thousands of files whose names carry one.
		base = base
			.replace( /[#<>[\]|{}:/]/g, ' ' )
			.replace( /_/g, ' ' )
			.replace( /\s+/g, ' ' )
			.replace( /^ +| +$/g, '' )
			.slice( 0, 200 );
		return ext ? base + '.' + ext : base;
	}

	/**
	 * Make a value safe to put inside a template parameter.
	 *
	 * A pipe typed in a description ("Caracas, 1998 | scanned") ends the
	 * parameter and turns the rest into a new one, so {{Information}} came out
	 * mangled. Pipes that belong to a wikilink or a nested template are left
	 * alone; only the ones at the top level are neutralised, as &#124;, which
	 * renders as a pipe and creates no parameter.
	 *
	 * @param {string} text
	 * @return {string}
	 */
	function escapeTemplateValue( text ) {
		var out = '',
			depth = 0,
			i = 0,
			value = String( text === undefined || text === null ? '' : text );
		while ( i < value.length ) {
			var two = value.slice( i, i + 2 );
			// A pipe inside <gallery> or <nowiki> is not a parameter
			// separator, so neutralising it does not protect the template, it
			// breaks the tag: a gallery came out with its captions reading
			// &#124; instead of being captions. Same rule as the reader.
			// A pipe inside a comment is passed over too, since MediaWiki
			// drops the comment before it looks for separators.
			if ( value.charAt( i ) === '<' ) {
				var past = skipExtensionTag( value, i );
				if ( past !== -1 ) {
					out += value.slice( i, past );
					i = past;
					continue;
				}
			}
			if ( two === '[[' || two === '{{' ) {
				depth++;
				out += two;
				i += 2;
				continue;
			}
			if ( two === ']]' || two === '}}' ) {
				depth = Math.max( 0, depth - 1 );
				out += two;
				i += 2;
				continue;
			}
			out += ( value.charAt( i ) === '|' && depth === 0 ) ? '&#124;' : value.charAt( i );
			i++;
		}
		return out;
	}

	/*
	 * {{Information}} is the default, not the only choice. A photograph from a
	 * collection, a painting or a scanned book each have their own template on
	 * Commons, and using the right one is what makes the file page render its
	 * fields properly.
	 *
	 * The interface does NOT grow a field per template. The same short set of
	 * questions is asked and mapped onto whatever the chosen template calls
	 * them, which is why the parameter names below matter. They come from each
	 * template's own TemplateData, including the capitalised ones {{Book}} uses.
	 */
	var TEMPLATES = {
		Information: {
			label: 'Information (default, own photographs and most files)',
			map: { description: 'description', date: 'date', source: 'source',
				author: 'author' },
			// What the FORM calls each field, so choosing a template changes the
			// question asked rather than silently changing the wikitext.
			labels: { author: 'Author', date: 'Date' },
			tail: [ 'permission', 'other versions' ]
		},
		Photograph: {
			label: 'Photograph (a photograph held by an institution)',
			map: { description: 'description', date: 'date', source: 'source',
				author: 'photographer' },
			labels: { author: 'Photographer', date: 'Date taken' },
			tail: [ 'medium', 'institution', 'accession number', 'permission' ]
		},
		Artwork: {
			label: 'Artwork (a painting, a drawing, a sculpture)',
			map: { description: 'description', date: 'date', source: 'source',
				author: 'artist' },
			labels: { author: 'Artist', date: 'Date of the work' },
			tail: [ 'medium', 'dimensions', 'institution', 'accession number', 'permission' ]
		},
		Book: {
			label: 'Book (a scanned book or periodical)',
			map: { description: 'Description', date: 'Date', source: 'Source',
				author: 'Author' },
			labels: { author: 'Author', date: 'Year of publication' },
			tail: [ 'Publisher', 'Language', 'Permission' ]
		}
	};

	/*
	 * The description is wrapped in a language template, {{en|1=…}}. A code that
	 * is not a language produces a template that does not exist, on every file
	 * of the batch. UploadWizard picks the code from a list; we take free text,
	 * so it has to be checked against the list the wiki itself knows.
	 */
	var knownLanguages = null;

	function loadLanguages() {
		if ( knownLanguages ) {
			return $.Deferred().resolve( knownLanguages ).promise();
		}
		return api.get( {
			action: 'query', meta: 'siteinfo', siprop: 'languages', formatversion: 2
		} ).then( function ( data ) {
			knownLanguages = {};
			( data.query.languages || [] ).forEach( function ( lang ) {
				// The name, not just a flag. A code is validated against this
				// map and also shown by name, and "pt-br" means nothing to
				// someone who has not met it before.
				knownLanguages[ lang.code.toLowerCase() ] = lang.name || lang.code;
			} );
			return knownLanguages;
		}, function () {
			knownLanguages = null;
			return null;
		} );
	}

	/**
	 * The language a description starts in before anyone chooses one.
	 *
	 * English was hard coded, which is the right guess only for people whose
	 * interface is English. Everyone else had to correct the box on every
	 * batch. The interface language is the better guess, and it is applied
	 * before the stored settings are merged over it, so an explicit choice in
	 * Settings still wins.
	 *
	 * @return {string} A MediaWiki language code
	 */
	function uiLanguage() {
		return String( mw.config.get( 'wgUserLanguage' ) || 'en' )
			.trim().toLowerCase() || 'en';
	}

	/**
	 * Correct the default language once Commons has answered about it.
	 *
	 * wgUserLanguage can be a variant nobody wrote a language template for,
	 * "de-formal" being the one German users meet, and a description wrapped
	 * in a template that does not exist is a red link on every file of the
	 * batch. When the variant has no template the base subtag takes over. A
	 * language chosen in Settings is loaded later and is left alone.
	 */
	function settleDefaultLanguage() {
		var code = defaults.lang;
		if ( !code || code.indexOf( '-' ) === -1 ) {
			return;
		}
		checkTemplatesExist( [ code ] ).then( function ( known ) {
			var key = templateKey( code );
			if ( key && known[ key ] === false && defaults.lang === code ) {
				defaults.lang = code.split( '-' )[ 0 ];
			}
		} );
	}

	/**
	 * A box that only a real language code gets out of.
	 *
	 * Marking a wrong code in red was not enough. It could still be typed, of
	 * any length, and it still reached the page. This one refuses at three
	 * points instead. Nothing but the characters a code is made of can be
	 * typed, the length is capped at what the longest real code needs, and a
	 * value the wiki does not know is taken back when the box is left, saying
	 * why. The menu suggests as you type, so the common case is a click.
	 *
	 * A code the wiki lists as a language can still have no template, and
	 * then the description is a red link with its text nowhere on the page.
	 * Once Commons has said so the menu stops offering it, and a box left
	 * holding it is taken back like any other. The answer can also arrive
	 * after the box was left, and then the code is marked rather than taken,
	 * and its file is held until it is changed.
	 *
	 * @param {string} initial
	 * @param {Function} [onSettle] Called with the accepted code
	 * @return {OO.ui.ComboBoxInputWidget}
	 */
	function makeLanguageInput( initial, onSettle ) {
		var input = new OO.ui.ComboBoxInputWidget( {
			value: String( initial || '' ).toLowerCase(),
			options: [],
			$overlay: overlay || true
		} );
		// 16 is the longest code Commons actually has (nan-latn-pehoeji, with
		// nan-latn-tailo behind it), and no room at all for a sentence. It was
		// 12, which is zh-classical and which those two could not be typed in.
		input.$input.attr( {
			maxlength: 16, spellcheck: 'false', autocapitalize: 'off',
			autocomplete: 'off', placeholder: 'en'
		} );
		input.lastGood = languageProblem( input.getValue(), null ) ? '' : input.getValue();
		// Emptying the box on the way in and filling it back in on the way out
		// are this widget moving its own value about, not the language being
		// changed. Everything below reads these three to tell the two apart.
		input.moving = false;        // our own doing, not the user's
		input.editing = false;       // the box has the caret in it
		input.touched = false;       // something was typed since it got the caret
		input.restoreTo = '';        // what to put back if nothing is
		// Set by the description editor, where an empty box means nothing at
		// all. In Settings and in a preset it means "leave the language to
		// something else", so there it stays allowed.
		input.needsCode = false;
		var askTimer = null,
			// What the box held when the edit began, then every code it took
			// since, oldest first. See takeBackTo().
			held = [ input.getValue() ],
			// The caret came in and nothing has been typed yet. See begin().
			restart = false;

		function move( value ) {
			input.moving = true;
			input.setValue( value );
			input.moving = false;
		}

		/**
		 * Start the list of codes again, at the first key and not at the click.
		 *
		 * Found in review on 2026-10-23. Commons can answer about a code after
		 * the box was left and clicked again. The click had started the list
		 * again with that code alone, so there was nothing to go back to, and
		 * the box in Settings went to empty, which took the language out of
		 * the Default preset. A box clicked and left without a key is where
		 * the last edit left it, and so are the codes that edit went through.
		 */
		function begin() {
			if ( restart ) {
				restart = false;
				held = [ input.restoreTo ];
			}
		}

		/** Whether a code is one the box may go back to, as far as is known now. */
		function good( code ) {
			return !!code && !languageProblem( code, knownLanguages ) &&
				!languageTemplateProblem( code );
		}

		/**
		 * The code a value refused on the way out goes back to, or ''.
		 *
		 * The newest code this edit went through that Commons has not since
		 * turned down. lastGood alone was not enough. Found 2026-10-17. Typed
		 * without a pause, es-419 became lastGood before Commons had answered
		 * about it, so once the answer came the box was taken back to es-419
		 * itself. It kept a code that publishes a red link, under a warning
		 * that named a correction nobody made, and Settings stored it as the
		 * language every new file starts in. lastGood itself stays the newest
		 * code taken, because a description box emptied by hand has already
		 * given that one to its file.
		 *
		 * @return {string}
		 */
		input.takeBackTo = function () {
			var i;
			for ( i = held.length - 1; i >= 0; i-- ) {
				if ( good( held[ i ] ) ) {
					return held[ i ];
				}
			}
			return '';
		};

		/**
		 * Listen for changes the USER made.
		 *
		 * Every listener on this widget acts: one writes the metadata of a file
		 * and restarts its publish timer, another schedules an edit to a
		 * settings page on Commons. None of that should happen because somebody
		 * clicked the box and changed their mind, so the clearing and the
		 * putting back are not reported as changes.
		 *
		 * @param {Function} fn
		 */
		input.onRealChange = function ( fn ) {
			input.on( 'change', function () {
				if ( !input.moving ) {
					fn();
				}
			} );
		};

		/**
		 * What the box MEANS right now.
		 *
		 * An empty box with the caret in it still means the code it held: it
		 * was emptied by the click, not by the user. Reading it literally wrote
		 * "en" into the metadata of every file whose language box was merely
		 * touched, and in Settings an empty box means "follow the interface
		 * language", which would have been saved to a page on Commons.
		 *
		 * @return {string}
		 */
		input.settledValue = function () {
			return ( input.editing && !input.touched ) ?
				( input.restoreTo || input.getValue() ) : input.getValue();
		};

		/**
		 * The complaint to show right now, if any.
		 *
		 * While the box is being typed in, a value that could still grow into a
		 * real code is not wrong yet: "e" on its way to "es" does not deserve a
		 * red box. Anything no code begins with is wrong the moment it is
		 * typed, which is the part actually worth saying.
		 *
		 * @return {string|null}
		 */
		input.problemNow = function () {
			var value = input.getValue();
			if ( input.editing ) {
				if ( !value ) {
					return null;
				}
				if ( languageOnItsWay( value, knownLanguages ) ) {
					return null;
				}
			}
			return languageProblem( value, knownLanguages ) ||
				languageTemplateProblem( value );
		};

		/**
		 * Ask whether Commons has templates for these codes, once each.
		 *
		 * Only for codes the wiki lists as languages, so typing es-419 asks
		 * about es and es-419 and not about the half codes in between, and the
		 * answers are kept for every box, so the next row costs nothing. The
		 * box looks again only when something was learned. A request that
		 * failed taught nothing, and acting on it would send it again in a
		 * loop for as long as the network is down.
		 *
		 * @param {string[]} codes
		 */
		function ask( codes ) {
			var unknown = codes.filter( function ( code ) {
				return knownLanguages && knownLanguages[ code ] &&
					templateExistsCache[ templateKey( code ) ] === undefined;
			} );
			if ( !unknown.length ) {
				return;
			}
			checkTemplatesExist( unknown ).then( function ( known ) {
				if ( !unknown.some( function ( code ) {
					return known[ templateKey( code ) ] !== undefined;
				} ) ) {
					return;
				}
				suggest();
				input.setValidityFlag( !input.problemNow() );
				// For whoever shows a message under the box, which a change
				// event cannot carry, since a change also rewrites the file.
				input.emit( 'verdict' );
			} );
		}

		function suggest() {
			var typed = input.getValue().toLowerCase(),
				codes = Object.keys( knownLanguages || {} ),
				starts = [],
				contains = [];
			codes.forEach( function ( code ) {
				if ( starts.length + contains.length > 200 ) {
					return;
				}
				// Typing es offered es-419 second, and Commons has no template
				// for it. Once the wiki has said so, it is not offered again.
				if ( templateExistsCache[ templateKey( code ) ] === false ) {
					return;
				}
				var name = String( knownLanguages[ code ] ).toLowerCase();
				if ( !typed || code.indexOf( typed ) === 0 ) {
					starts.push( code );
				} else if ( code.indexOf( typed ) !== -1 || name.indexOf( typed ) !== -1 ) {
					contains.push( code );
				}
			} );
			var candidates = starts.concat( contains );
			input.setOptions( candidates.slice( 0, 15 )
				.map( function ( code ) {
					return { data: code, label: code + ' (' + knownLanguages[ code ] + ')' };
				} ) );
			// What the menu shows is asked about once the typing pauses, with
			// enough behind it to fill the places of the ones that go, in one
			// request. Only for the box being typed in, so a form that draws
			// ten boxes at once does not ask ten times.
			if ( input.editing ) {
				clearTimeout( askTimer );
				askTimer = setTimeout( function () {
					ask( candidates.slice( 0, 50 ) );
				}, 300 );
			}
		}

		input.on( 'change', function ( value ) {
			if ( !input.moving ) {
				// Whatever else this is, the box is no longer holding the value
				// it was given, so leaving it is a decision rather than a
				// change of mind and nothing is put back.
				input.touched = true;
				begin();
			}
			// Typed, not chosen: a code has no spaces, no capitals and no
			// punctuation beyond the hyphen, so none of that gets in.
			var clean = String( value || '' ).toLowerCase().replace( /[^a-z0-9-]/g, '' );
			if ( clean !== value ) {
				input.setValue( clean );     // fires again, with nothing left to clean
				return;
			}
			suggest();
			// Nothing is ever put back to a code that would be a red link.
			if ( !languageProblem( clean, knownLanguages ) &&
				!languageTemplateProblem( clean ) ) {
				input.lastGood = clean;
				held.push( clean );
			}
			// Its base subtag only with a whole code, or every key typed after
			// the hyphen of es-419 would ask about es again while the first
			// answer is still on its way.
			if ( knownLanguages && knownLanguages[ clean ] ) {
				ask( [ clean, clean.split( '-' )[ 0 ] ] );
			}
			input.setValidityFlag( !input.problemNow() );
		} );
		// The list arrives from the wiki, so a code typed before it is here is
		// checked again once it is.
		loadLanguages().then( function () {
			suggest();
			input.setValidityFlag( !input.problemNow() );
			ask( [ input.getValue(), input.getValue().split( '-' )[ 0 ] ] );
		} );
		input.$input.on( 'focus', function () {
			// Clicking the box to change "es" put the caret inside it, so the
			// next keystroke made "ens" or "esn": a code that is not a language,
			// typed by accident, in a field where every value looks plausible.
			// Emptying it turns the box back into a choice rather than an edit,
			// and the menu under it lists what there is to choose. Nothing is
			// lost. Leaving without typing puts the code straight back, and it
			// waits in the placeholder meanwhile so an empty box is not alarming.
			input.editing = true;
			input.touched = false;
			input.restoreTo = input.getValue();
			restart = true;
			if ( input.restoreTo ) {
				input.wasPlaceholder = input.$input.attr( 'placeholder' );
				move( '' );
				input.$input.attr( 'placeholder', input.restoreTo );
			}
			suggest();
		} );
		// 8 and 46 are backspace and delete. On a box this has just emptied
		// they change no value, so the change handler never hears them, and
		// without this the box in Settings could not be emptied at all: empty
		// there means "follow the interface language", and every attempt to go
		// back to it was put back on the way out as a change of mind.
		input.$input.on( 'keydown', function ( e ) {
			if ( e.which === 8 || e.which === 46 ) {
				input.touched = true;
			}
		} );
		input.$input.on( 'blur', function () {
			input.editing = false;
			restart = false;
			if ( input.wasPlaceholder !== undefined ) {
				input.$input.attr( 'placeholder', input.wasPlaceholder );
				input.wasPlaceholder = undefined;
			}
			var value = input.getValue();
			if ( !value && !input.touched ) {
				// Entered and left again without typing. Nothing was decided,
				// so nothing changes and there is nothing to explain. This is
				// also the only way a box that means something when empty, the
				// one in Settings, is not emptied by being looked at.
				move( input.restoreTo );
			} else {
				var back = input.takeBackTo(),
					problem = languageProblem( value, knownLanguages ) ||
						( back || !input.needsCode ?
							languageTemplateProblem( value ) : null );
				// Only once the wiki has answered: with no list, the shape is
				// all that can honestly be checked, and taking a value away on
				// a failed request would be the tool losing the user's work
				// over its own network problem. An empty box is left empty:
				// the user emptied it on purpose, and the message under it
				// already says what that means.
				//
				// A code with no template goes the same way, once Commons has
				// said so. Beside a description that never had a real code it
				// stays, because putting back nothing would publish the text
				// as English, and the file is held until the code is changed.
				if ( problem && knownLanguages && value ) {
					mw.notify( problem, { type: 'warn' } );
					// Beside a description with no good code to go back to, the
					// last one it took, as before. Elsewhere empty is an answer.
					input.setValue( back || ( input.needsCode ? input.lastGood : '' ) );
				} else if ( !value && input.needsCode && input.lastGood ) {
					// Except beside a description, where empty means nothing.
					// The file kept its old code while the box said there was
					// none, until the next edit of the text wrote English in
					// its place. Found 2026-10-16. The last code the box held
					// is put back, and as a move, not a change, because the
					// file still carries it. A description kept exactly as
					// written keeps that mark too.
					//
					// Unless Commons has turned that code down since the box
					// took it, and the edit went through a good one. That one
					// goes back instead, and is written, since the file was
					// given the other while the box was empty.
					//
					// And first of all the code the box held when it took the
					// caret, which its placeholder showed for the whole edit.
					// Found in review on 2026-10-23. Clicked on es, typed fr
					// and erased it, the box was left with fr, because the
					// file had been given fr on the way, while the box had
					// been saying es. Erasing what was typed now takes the
					// box back to where it was, and that is written.
					var put = back && !good( input.lastGood ) ? back : input.lastGood;
					if ( good( input.restoreTo ) ) {
						put = input.restoreTo;
					}
					mw.notify( 'A description needs a language code, so ' +
						put + ' was put back.', { type: 'warn' } );
					if ( put === input.lastGood ) {
						move( put );
					} else {
						input.setValue( put );
					}
				}
			}
			input.restoreTo = '';
			if ( onSettle ) {
				onSettle( input.getValue() );
			}
		} );
		suggest();
		return input;
	}

	// Every code Commons knows is two or three letters, or carries a hyphen.
	// Counted against siteinfo on 2026-08-27. Of its 636 languages exactly one
	// is neither, and the shape check below was refusing it as not a code.
	var ONE_WORD_LANGUAGES = { simple: true };

	/**
	 * Whether what has been typed so far could still become a real code.
	 *
	 * "e" on its way to "es" is not a wrong answer, it is half an answer, and
	 * turning the box red at the first keystroke of every language taught the
	 * red to mean nothing. "esx" is wrong the moment the x lands, because no
	 * code Commons has begins with it, and that is worth saying at once.
	 *
	 * @param {string} typed
	 * @param {Object} known Map of code to name, or null while the list is away
	 * @return {boolean} true when there is nothing to say against it yet
	 */
	function languageOnItsWay( typed, known ) {
		var value = String( typed || '' ).toLowerCase();
		if ( !value || !known ) {
			return true;
		}
		return Object.keys( known ).some( function ( code ) {
			return code.indexOf( value ) === 0;
		} );
	}

	/**
	 * @param {string} code
	 * @param {Object} known Map of code to true, or null when unknown
	 * @return {string|null} why it is unusable, or null
	 */
	function languageProblem( code, known ) {
		var value = String( code || '' ).trim().toLowerCase();
		if ( !value ) {
			return 'The description needs a language code, such as en or es.';
		}
		if ( !/^[a-z]{2,3}(-[a-z0-9]+)*$/.test( value ) &&
			ONE_WORD_LANGUAGES[ value ] !== true ) {
			return '"' + code + '" is not shaped like a language code.';
		}
		if ( known && !known[ value ] ) {
			return 'Commons has no language "' + value + '", so the description ' +
				'would be wrapped in a template that does not exist.';
		}
		return null;
	}

	/**
	 * The licence block, from the dropdown or from what the user typed.
	 *
	 * A typed value may or may not carry its own braces, and may be more than
	 * one template ("{{GJSTU-2.0}}{{Attribution}}"), so both shapes are
	 * accepted and only a bare name gets braces added.
	 *
	 * @param {Object} meta
	 * @return {string}
	 */
	/**
	 * The description value, wrapped in one language template or several.
	 *
	 * A description written as several language templates already
	 * ("{{en|1=…}}{{ja|1=…}}") is passed through untouched: whoever typed that
	 * knows what they want, and wrapping it again would nest the templates. The
	 * same goes for a description that is any other template. Anything else is
	 * plain text and gets the batch's language wrapped around it.
	 *
	 * @param {Object} meta
	 * @return {string}
	 */
	/**
	 * Keep what is typed into a date box to the characters a date is made of.
	 *
	 * A template is left alone the moment it starts with a brace: {{other
	 * date|circa|1930}} is a legitimate answer and none of this applies to it.
	 * Anything else is a date, and a date has digits, hyphens, colons and one
	 * space in it and nothing else.
	 *
	 * @param {OO.ui.TextInputWidget} input
	 * @param {Function} [onSettle] Called with the accepted value
	 * @param {Function} [quiet] True while the caller itself writes the box
	 */
	function restrictDateInput( input, onSettle, quiet ) {
		input.$input.attr( { maxlength: 120, spellcheck: 'false', autocomplete: 'off' } );
		// What a refused edit goes back to. The value the box was given counts
		// even when nobody could type it, because nobody did. Found 2026-10-16.
		// A page copied from Commons said 1890s, this started empty instead,
		// and tabbing through the box put the empty value back and saved it,
		// so the date was gone with not a key pressed.
		input.lastGood = input.getValue();
		// What the box said when it took the focus, so that leaving it
		// unchanged takes nothing back, the same rule as the language box.
		input.focusValue = null;
		input.on( 'change', function ( value ) {
			var text = String( value || '' );
			// A value the tool writes is not typing. A copy of "circa 1930"
			// into a row that was already open was filtered on its way in, so
			// the box said " 1930" while the file kept, and would have
			// published, the "circa 1930" the box no longer showed. Found
			// 2026-10-16. The caller says when it is writing, because the
			// change event is the same either way: OOUI reads the box back the
			// moment it is edited, so the order of events says nothing.
			if ( input.restoring || ( quiet && quiet() ) ) {
				input.lastGood = text;
				return;
			}
			// Once the value starts with a date nobody can misread, the rest is
			// a note and is none of this filter's business. Stripping it was
			// deleting the "(released)" that the calendar below goes out of its
			// way to preserve.
			if ( text.charAt( 0 ) !== '{' && !DATE_HEAD_RE.test( text ) ) {
				var clean = text.replace( /[^0-9:\sT-]/g, '' ).slice( 0, 19 );
				if ( clean !== text ) {
					// Said, because a letter that vanishes as it is typed reads
					// as a broken keyboard. Typing 1890s, which this box used to
					// suggest, left the year 1890 and no word of why.
					var why = dateProblem( text );
					if ( why ) {
						mw.notify( why.message, { type: 'warn', tag: 'cbu-date-filter' } );
					}
					input.setValue( clean );
					return;
				}
			}
			if ( !( dateProblem( text ) || {} ).hard ) {
				input.lastGood = text;
			}
		} );
		input.$input.on( 'focus', function () {
			input.focusValue = input.getValue();
		} );
		input.$input.on( 'blur', function () {
			var problem = dateProblem( input.getValue() );
			if ( problem && problem.hard && input.getValue() !== input.focusValue ) {
				mw.notify( problem.message, { type: 'warn' } );
				// Put back as it was, not filtered again. What it goes back to
				// can be a value nobody may type, such as the circa 1930 it was
				// given, and filtering that would leave " 1930".
				input.restoring = true;
				try {
					input.setValue( input.lastGood );
				} finally {
					input.restoring = false;
				}
			}
			input.focusValue = null;
			if ( onSettle ) {
				onSettle( input.getValue() );
			}
		} );
	}


	/**
	 * The descriptions of a file, as a list of one text per language.
	 *
	 * A file on Commons often needs saying in more than one language, and until
	 * now the only way was to type the wikitext by hand in the single box, which
	 * is knowledge no one should need. The list is the model; `description` and
	 * `lang` are still read for anything stored before this existed.
	 *
	 * @param {Object} meta
	 * @return {Object[]} { lang, text }, never empty
	 */
	function descriptionList( meta ) {
		var list = ( meta && meta.descriptions ) || null;
		if ( Array.isArray( list ) && list.length ) {
			return list.map( function ( item ) {
				return {
					lang: String( ( item && item.lang ) || 'en' ).trim().toLowerCase(),
					text: String( ( item && item.text ) || '' )
				};
			} );
		}
		return [ {
			lang: String( ( meta && meta.lang ) || 'en' ).trim().toLowerCase(),
			text: String( ( meta && meta.description ) || '' )
		} ];
	}

	/**
	 * Keep the description list and the old description/lang pair in step.
	 *
	 * The list is what the editor shows and what descriptionList() prefers when
	 * it exists. So a preset or a copy that wrote only `description`, which is
	 * all either of them can carry, was stored, saved, and then neither shown
	 * nor published: an empty list left by the editor shadowed it. Whichever
	 * side was actually written wins, and the other is made to follow.
	 *
	 * @param {Object} meta Modified in place
	 * @param {string[]} written The keys that were just set
	 */
	function syncDescriptionFields( meta, written ) {
		var keys = written || [],
			lang = String( meta.lang || 'en' ).trim().toLowerCase() || 'en';
		if ( keys.indexOf( 'descriptions' ) !== -1 ) {
			var first = descriptionList( meta )[ 0 ] || {};
			meta.description = first.text || '';
			meta.lang = first.lang || lang;
			return;
		}
		if ( keys.indexOf( 'description' ) !== -1 ) {
			meta.descriptions = [ { lang: lang, text: meta.description || '' } ];
			return;
		}
		if ( keys.indexOf( 'lang' ) !== -1 && Array.isArray( meta.descriptions ) &&
			meta.descriptions.length ) {
			// Only the language changed, so the texts stay where they are.
			meta.descriptions[ 0 ] = { lang: lang, text: meta.descriptions[ 0 ].text };
		}
	}

	/** Is there anything worth publishing in any language? */
	function hasDescription( meta ) {
		return descriptionList( meta ).some( function ( item ) {
			return item.text.trim().length > 0;
		} );
	}

	/**
	 * Whether a file waits for a description before it can be published.
	 *
	 * In every state it can wait in, and not only before its bytes are sent.
	 * Found 2026-10-23. Sending ahead of time takes a file to the server
	 * described or not, and the row and the summary asked this only of a file
	 * not sent yet. Ten files nobody had described read as "10 waiting to be
	 * published" once their bytes were up, every row said nothing, and Publish
	 * said nothing was ready rather than that they needed describing. The
	 * test is the one eligible() makes, so a page written by hand counts as
	 * described.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function needsDescription( job ) {
		if ( job.cancelled || hasDescription( job.meta ) || ( job.meta.raw || '' ).trim() ) {
			return false;
		}
		return job.state === STATES.NEW || job.state === STATES.STASHED ||
			job.state === STATES.ERROR ||
			( job.state === STATES.UPLOADING && !!prestashing[ job.id ] );
	}

	/**
	 * Whether a list of descriptions says nothing in any language.
	 *
	 * Such a list is not empty to a test that only counts entries, and it is
	 * what the preset editor makes of a Description box left empty beside a
	 * language. So a preset that set only the language was saved holding one
	 * empty description, and applying it to three hundred described files
	 * gave every one of them that list, which descriptionList() prefers and
	 * which then published nothing. Found 2026-10-16. A preset never sets a
	 * field to empty, so the presets, and the guard on what a row can copy,
	 * treat this the way they treat an empty box.
	 *
	 * @param {*} value
	 * @return {boolean}
	 */
	function blankDescriptions( value ) {
		return Array.isArray( value ) && !hasDescription( { descriptions: value } );
	}

	/* -------------------------------------------------------------- captions */

	/*
	 * A caption is the short line in each language that a file carries in its
	 * structured data. Asked for on 1 November 2026 by somebody who otherwise
	 * went back to every file afterwards to add one, and of 215 files uploaded
	 * with this tool only 28 had any.
	 *
	 * Commons allows 250 characters and no markup, and the usual advice for a
	 * text like this is about 125, the subject first and no "Photo of". So the
	 * caption is the first line of the description, all of it when it fits,
	 * and the person can change it. Only a line too long is cut, where its
	 * first sentence ends or failing that where a phrase does. Tried on the
	 * 237 descriptions of 209 files uploaded with this tool, 185 were used
	 * whole and 38 gave their first line. The 14 others were first sentences
	 * longer than a caption, cut at a comma, and none had to be cut inside a
	 * phrase. A cut at a comma can lose what the photograph shows, as a
	 * description opening "At the first weekend after the inaugural
	 * session..." did, so a shortened caption says so on its row.
	 */
	var CAPTION_MAX = 250,
		CAPTION_EASY = 125;

	// Words a full stop follows without ending a sentence, so that "St.
	// Stephen's Cathedral" does not make a caption reading "St". Among them
	// the saints of Polish, Czech and Russian names, "św.", "sv." and "св.",
	// and the squares and streets of their addresses.
	var NOT_AN_END = [ 'st', 'ste', 'sts', 'ss', 'sta', 'sto', 'dr', 'dra', 'mr', 'mrs', 'ms',
		'sr', 'sra', 'srta', 'jr', 'prof', 'rev', 'gen', 'gov', 'capt', 'col', 'lt', 'sgt',
		'maj', 'adm', 'cdr', 'mgr', 'mme', 'mlle', 'mons', 'ing', 'no', 'nr', 'ca', 'cca',
		'approx', 'vs', 'etc', 'cf', 'vgl', 'bzw', 'bzgl', 'ggf', 'evtl', 'inkl', 'resp', 'fig',
		'figs', 'abb', 'vol', 'ed', 'pp', 'inc', 'ltd', 'co', 'dept', 'univ', 'mt', 'ft', 'av',
		'ave', 'avda', 'blvd', 'rd', 'hwy', 'pza', 'str', 'pl', 'ul', 'al', 'os', 'bd', 'hbf',
		'jan', 'feb', 'apr', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'geb', 'gest',
		'gebr', 'sv', 'sw', 'św', 'pw', 'hl', 'bl', 'bł', 'ks', 'bp', 'abp', 'kard', 'nám',
		'nábř', 'tzv', 'jh', 'jhd', 'jhdt', 'г', 'ул', 'пл', 'пр', 'пер', 'наб', 'обл', 'им',
		'св', 'проф', 'просп', 'акад', 'αγ', 'gral', 'edo', 'boul', 'card', 'dpto', 'depto',
		'pdte', 'lic', 'arq', 'urb', 'parr', 'mun', 'esq', 'pbro', 'gob', 'cnel', 'tte',
		'sgto', 'dto', 'cra', 'nro', 'núm', 'num', 'env', 'cie', 'ev', 'kath', 'luth',
		'ref', 'gem', 'bez', 'kr', 'lkr', 'ehem', 'urspr' ];

	// Words a shortened caption must not end on, in the languages files here
	// are most often described in.
	var DANGLING = [ 'and', 'or', 'of', 'in', 'at', 'the', 'a', 'an', 'with', 'by',
		'for', 'to', 'from', 'on', 'near', 'y', 'o', 'e', 'de', 'del', 'la', 'el', 'los',
		'las', 'en', 'con', 'und', 'oder', 'im', 'am', 'der', 'die', 'das', 'mit', 'von',
		'et', 'le', 'les', 'du', 'des', 'au', 'aux', 'da', 'do', 'dos', 'com', 'em' ];

	// Where a template stood whose words are not known, in a line of text.
	var UNREAD = '\u0001';

	// A line made of quotations and nothing else, the words on a sign or on
	// an inscription. Not '"Mona Lisa" by Leonardo, also known as "La
	// Gioconda"', which says something of its own between them.
	var QUOTE_LINE = /^(?:["„“”«»「『][^"„“”«»「」『』]*["“”»«」』][.!?]?\s*)+$/;

	// What each quotation mark that opens is closed by. The same mark closes
	// in one language what it opens in another: German opens with „ and
	// closes with “, which English opens with, Polish closes „ with ”, and
	// German turns « and » round.
	var QUOTES = { '"': '"', '„': '“”', '“': '”', '”': '”',
		'«': '»', '»': '«' };

	// What an entity in a description stands for, of those a caption would
	// otherwise show as typed.
	var ENTITIES = { amp: '&', nbsp: ' ', quot: '"', apos: '\'', lt: '<', gt: '>',
		ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', times: '\u00d7', deg: '\u00b0',
		plusmn: '\u00b1', middot: '\u00b7', laquo: '\u00ab', raquo: '\u00bb',
		ldquo: '\u201c', rdquo: '\u201d', lsquo: '\u2018', rsquo: '\u2019', bdquo: '\u201e',
		euro: '\u20ac', copy: '\u00a9', shy: '' };

	/**
	 * The words a template in a description shows, when it shows only words.
	 *
	 * {{w|Vienna}} and {{w|Wien|Vienna}} show a link, {{lang|de|Teich}} the
	 * word, {{nowrap}} and {{small}} what they hold. Any other template, or
	 * one of these given its parameters by name, gives null, since what it
	 * shows cannot be known without asking the wiki. Taking every template
	 * out made "View of {{w|Schönbrunn Palace}} from the {{w|Gloriette}}" a
	 * caption reading "View of from the".
	 *
	 * @param {string} inner The template without its braces
	 * @return {string|null}
	 */
	function templateWords( inner ) {
		var parts = inner.split( '|' ),
			name = parts[ 0 ].trim().toLowerCase();
		if ( parts.slice( 1 ).some( function ( part ) {
			return /^\s*[\w-]+\s*=/.test( part );
		} ) ) {
			return null;
		}
		if ( name === 'w' && parts.length >= 2 && parts.length <= 4 ) {
			return ( parts.length > 2 && parts[ 2 ].trim() ? parts[ 2 ] : parts[ 1 ] ).trim();
		}
		if ( name === 'lang' && parts.length === 3 ) {
			return parts[ 2 ].trim();
		}
		if ( ( name === 'nowrap' || name === 'small' ) && parts.length === 2 ) {
			return parts[ 1 ].trim();
		}
		return null;
	}

	/** A text with its entities, &amp; and &#233; alike, written out. */
	function withoutEntities( s ) {
		return s.replace( /&(#x[0-9a-f]+|#[0-9]+|[a-z0-9]+);/gi, function ( whole, name ) {
			var code = /^#x/i.test( name ) ? parseInt( name.slice( 2 ), 16 ) :
				name.charAt( 0 ) === '#' ? parseInt( name.slice( 1 ), 10 ) : 0;
			if ( code ) {
				return code < 0x10000 ? String.fromCharCode( code ) : whole;
			}
			name = name.toLowerCase();
			return Object.prototype.hasOwnProperty.call( ENTITIES, name ) ?
				ENTITIES[ name ] : whole;
		} );
	}

	/*
	 * What takes a link to another wiki or into another namespace. A link
	 * with no label shows it as part of its words, [[w:Gloriette]] reading
	 * "w:Gloriette" on the page, and a caption is no place for it. The wikis
	 * by the names Commons knows them by and the namespaces, in any case, as
	 * MediaWiki reads them, and a language only in small letters, since a
	 * title can start with a short word and a colon of its own.
	 */
	var LINK_PREFIX = new RegExp( '^(?:w|wikipedia|wikt|wiktionary|q|wikiquote|s|' +
			'wikisource|b|wikibooks|n|wikinews|v|wikiversity|voy|wikivoyage|d|wikidata|' +
			'c|commons|m|meta|species|wikispecies|mw|f|wikifunctions|category|file|' +
			'image|media|special|template|help|user|portal|creator|institution)\\s*:\\s*', 'i' ),
		LANGUAGE_PREFIX = /^(?:[a-z]{2,3}(?:-[a-z0-9]{2,8})*|simple)\s*:\s*/;

	/**
	 * The words a link with no label shows, without what only takes it
	 * somewhere: the colon in front, the wiki, the language, the namespace,
	 * and the section after a #. Found 4 November 2026. [[w:Gloriette]] gave
	 * a caption reading "w:Gloriette", [[:en:Caracas]] one reading
	 * "en:Caracas" and [[:Category:Ponds]] one reading "Category:Ponds".
	 *
	 * @param {string} target
	 * @return {string}
	 */
	function pageWords( target ) {
		var t = target.replace( /^\s*:/, '' ).trim(),
			before;
		do {
			before = t;
			t = t.replace( LINK_PREFIX, '' ).replace( LANGUAGE_PREFIX, '' );
		} while ( t !== before );
		var hash = t.indexOf( '#' );
		return ( hash > 0 ? t.slice( 0, hash ) : t.replace( /^#/, '' ) ).trim();
	}

	/**
	 * The words a link shows, for String#replace.
	 *
	 * Its label, or its target as pageWords() reads it. With the pipe trick,
	 * an empty label after the pipe, it is the target without its prefix and
	 * without what is in brackets or after a comma, so a link to w:Vienna
	 * shows "Vienna" and one to Dehnepark (Wien) shows "Dehnepark". Not
	 * written out here: saving this page on Commons applies the trick to the
	 * comment itself.
	 */
	function linkWords( whole, target, pipe, label ) {
		if ( !pipe ) {
			return pageWords( target );
		}
		return label || target.replace( /^.*:/, '' ).replace( /\s*\([^)]*\)\s*$/, '' )
			.replace( /,.*$/, '' ).trim();
	}

	/**
	 * A text with its links as the words they show, for a caption.
	 *
	 * Innermost first, so that a link in the caption of an embedded image is
	 * words by the time the image goes, whole. Found 4 November 2026: after
	 * [[File:Map.png|thumb|Location of [[Caracas]]]] a caption began with
	 * "]]". What is left of a link that never closed, or that closed twice,
	 * goes too, as a caption cannot show a link and two brackets in one are
	 * never what it means to say.
	 *
	 * @param {string} s
	 * @return {string}
	 */
	function linksAsWords( s ) {
		var before;
		do {
			before = s;
			s = s.replace( /\[\[\s*(?:file|image|category)\s*:(?:(?!\[\[)[^\]])*\]\]/gi, '' )
				.replace( /\[\[((?:(?!\[\[)[^\]|])*)(\|?)((?:(?!\[\[)[^\]])*)\]\]/g, linkWords );
		} while ( s !== before );
		return s.replace( /\[https?:\/\/\S+\s+([^\]]*)\]/g, '$1' )
			.replace( /\[https?:\/\/\S+\]/g, '' )
			.replace( /\[\[|\]\]/g, '' );
	}

	/**
	 * A description as a reader sees it, line by line, for a caption, which
	 * cannot hold markup.
	 *
	 * A link becomes the words it shows. An embedded image, a category, a
	 * reference and a comment go, and so do bold, italics and the marks of a
	 * list, a gallery and a heading. A template becomes its words when
	 * templateWords() knows them and UNREAD when it does not, and so does a
	 * brace left over from one. A line break, typed or a <br>, starts a new
	 * line.
	 *
	 * @param {string} text
	 * @return {string[]} The lines with something in them
	 */
	function captionLines( text ) {
		var s = linksAsWords( String( text || '' )
				.replace( /<!--[\s\S]*?-->/g, '' )
				.replace( /<gallery[^>]*>[\s\S]*?<\/gallery>/gi, '' )
				.replace( /<ref[^>]*\/>/gi, '' )
				.replace( /<ref[^>]*>[\s\S]*?<\/ref>/gi, '' ) ),
			before;
		do {
			before = s;
			s = s.replace( /\{\{([^{}]*)\}\}/g, function ( whole, inner ) {
				var words = templateWords( inner );
				return words === null ? UNREAD : words;
			} );
		} while ( s !== before );
		return s.replace( /\{\{|\}\}/g, UNREAD )
			.replace( /<br\s*\/?>/gi, '\n' )
			// A block stands apart from the words around it and an inline
			// tag does not, so H<sub>2</sub>O stays H2O, as the page shows it.
			.replace( /<\/?(?:div|p|li|ul|ol|dl|dd|dt|table|tr|td|th|blockquote|center|hr|h[1-6])\b[^>]*>/gi, ' ' )
			.replace( /<[^>]+>/g, '' )
			.replace( /'{2,}/g, '' )
			.split( '\n' )
			// A heading names a section, it describes nothing.
			.filter( function ( line ) {
				return !/^\s*=+.*=+\s*$/.test( line );
			} )
			.map( function ( line ) {
				return withoutEntities( line ).replace( /^\s*[*#:;]+/, '' )
					.replace( /\s+/g, ' ' ).trim();
			} )
			.filter( Boolean );
	}

	/**
	 * Whether a text ends inside a quotation, read mark by mark, see QUOTES.
	 *
	 * A straight double quote after a figure is an inch, as in a 12" record.
	 *
	 * @param {string} t
	 * @return {boolean}
	 */
	function insideQuotation( t ) {
		var open = [];
		for ( var i = 0; i < t.length; i++ ) {
			var c = t.charAt( i ),
				closes = open.length ? open[ open.length - 1 ] : '';
			if ( c === '"' && /[0-9]/.test( t.charAt( i - 1 ) ) ) {
				continue;
			}
			if ( closes.indexOf( c ) !== -1 ) {
				open.pop();
			} else if ( Object.prototype.hasOwnProperty.call( QUOTES, c ) ) {
				open.push( QUOTES[ c ] );
			}
		}
		return open.length > 0;
	}

	/**
	 * Up to the first stop that ends a sentence, without a full stop.
	 *
	 * Asked only of a line too long to be a caption whole. A stop ends a
	 * sentence when what follows starts like one, with a capital in a script
	 * that has them or a letter in one that does not, and when it is not
	 * inside a quotation. One after a word of NOT_AN_END does not, nor after
	 * a German street ("Hauptstr."), an ellipsis, an initial, a word with a
	 * stop inside it ("U.S.", "J.-P.", "Röm.-kath.") or a number of
	 * up to three figures, the German "am 3. Oktober" and "im 23. Bezirk"
	 * where a year of four still ends one, nor one
	 * followed by a figure, which is "Fig. 3" or "Oct. 3" far more often than
	 * the start of a sentence. Nor one after any other word of three letters
	 * or fewer, unless five words or more come before it: an abbreviation
	 * missing from the list leaves a few words, "Retrato de la Dra", and a
	 * sentence ending on "Tor." is longer. The full stop of Chinese and
	 * Japanese needs no space after it.
	 *
	 * @param {string} s
	 * @return {string}
	 */
	function firstSentence( s ) {
		var re = /([.!?])\s+["“„«»(\[]?(\S)|([。！？])/g,
			// What can stand before a word, which is not part of it. Only
			// that, as any script may follow: stripping all but the letters
			// of a few left an Arabic word with none, as short as "St".
			lead = /^[(\[{"'\u201e\u201c\u201d\u00ab\u00bb\u2018\u2019\u00bf\u00a1]+/,
			m;
		while ( ( m = re.exec( s ) ) !== null ) {
			if ( insideQuotation( s.slice( 0, m.index ) ) ) {
				continue;
			}
			if ( m[ 3 ] ) {
				return s.slice( 0, m.index + ( m[ 3 ] === '。' ? 0 : 1 ) );
			}
			var next = m[ 2 ],
				said = s.slice( 0, m.index ),
				word = ( /(\S+)$/.exec( said ) || [ '', '' ] )[ 1 ]
					.toLowerCase().replace( lead, '' );
			if ( next !== next.toUpperCase() || /[0-9]/.test( next ) ||
				( m[ 1 ] === '.' && ( word.length <= 1 || NOT_AN_END.indexOf( word ) !== -1 ||
					/str$/.test( word ) || /\.$/.test( word ) || /\S\.\S/.test( word ) ||
					/^[0-9]{1,3}$/.test( word ) ||
					( word.length <= 3 && said.split( /\s+/ ).length < 5 ) ) ) ) {
				continue;
			}
			return s.slice( 0, m.index + ( m[ 1 ] === '.' ? 0 : 1 ) );
		}
		return s;
	}

	/** The first n code units of a text, without half of a character. */
	function cutText( s, n ) {
		var cut = s.slice( 0, n );
		return /[\ud800-\udbff]$/.test( cut ) ? cut.slice( 0, -1 ) : cut;
	}

	/** A shortened caption without the comma, or the "and", it was cut on. */
	function withoutDanglingEnd( s ) {
		var words = s.replace( /[\s,;:(\-]+$/, '' ).split( ' ' );
		while ( words.length > 1 &&
			DANGLING.indexOf( words[ words.length - 1 ].toLowerCase() ) !== -1 ) {
			words.pop();
		}
		return words.join( ' ' ).replace( /[\s,;:(\-]+$/, '' );
	}

	/**
	 * A caption made from a description, and how it was made.
	 *
	 * The first line of the description, all of it when it fits. A first
	 * line that only quotes takes the line after it, and one that does not
	 * finish takes the rest of its sentence from the next. A line longer than
	 * a caption can be is cut where its first sentence ends, and failing that
	 * at the last comma, semicolon, colon or bracket that fits, and failing
	 * all of them at the last word that fits. A last full stop goes, as
	 * captions on Commons carry none, and the first word is capitalised
	 * unless it is written like iPhone. A template whose words are not known
	 * gives no caption at all rather than one with a hole in it, unless the
	 * first sentence is free of it.
	 *
	 * @param {string} text A description, markup and all
	 * @param {string} [lang] The language it is in
	 * @return {Object} { text, how }; how is 'whole', 'line', 'sentence',
	 *  'clause', 'words', 'template', or '' when there is nothing to make one from
	 */
	function captionFromDescription( text, lang ) {
		var lines = captionLines( text ),
			quoted = [];
		// A first line that only quotes is what the file shows, not what it
		// is, and alone it reads as the uploader's own words. Of the 237
		// descriptions tried, 36 opened with the slogans on placards, a line
		// each, and said on the next line that it was a demonstration at the
		// Brandenburg Gate. That line comes with them.
		while ( lines.length > 1 && QUOTE_LINE.test( lines[ 0 ] ) ) {
			quoted.push( lines.shift() );
		}
		// "Location:" alone, a line ending on "of" or "de", or a sentence
		// broken across two lines, is not a line of its own.
		while ( lines.length > 1 && ( /[,:;]$/.test( lines[ 0 ] ) ||
			DANGLING.indexOf( lines[ 0 ].split( ' ' ).pop().toLowerCase() ) !== -1 ||
			( !/[.!?。！？]$/.test( lines[ 0 ] ) &&
				lines[ 1 ].charAt( 0 ) !== lines[ 1 ].charAt( 0 ).toUpperCase() ) ) ) {
			lines.splice( 0, 2, lines[ 0 ] + ' ' + lines[ 1 ] );
		}
		var lead = quoted.length ? quoted.join( ' ' ) + ' ' : '',
			body = lines[ 0 ] || '',
			s = ( lead + body ).trim(),
			how = lines.length > 1 ? 'line' : 'whole';
		if ( !s ) {
			return { text: '', how: '' };
		}
		if ( s.length > CAPTION_MAX || s.indexOf( UNREAD ) !== -1 ) {
			// The placards stay whole, and the line after them is cut.
			var first = firstSentence( body );
			if ( first.length < body.length ) {
				s = lead + first;
				how = 'sentence';
			}
		}
		if ( s.length > CAPTION_MAX ) {
			var head = cutText( s, CAPTION_MAX + 1 ),
				cut = Math.max( head.lastIndexOf( ', ' ), head.lastIndexOf( '; ' ),
					head.lastIndexOf( ': ' ), head.lastIndexOf( ' (' ),
					head.lastIndexOf( ' - ' ) );
			if ( cut >= 40 ) {
				s = withoutDanglingEnd( s.slice( 0, cut ) );
				how = 'clause';
			} else {
				s = withoutDanglingEnd( head.slice( 0, Math.max( 0, head.lastIndexOf( ' ' ) ) ) ||
					cutText( head, CAPTION_MAX ) );
				how = 'words';
			}
		}
		if ( s.indexOf( UNREAD ) !== -1 ) {
			return { text: '', how: 'template' };
		}
		s = s.replace( /([^A-Z.])\.$/, '$1' ).replace( /。$/, '' ).trim();
		var word = s.split( ' ' )[ 0 ],
			// Turkish and Azerbaijani give a dotted i a dotted capital.
			capital = ( lang === 'tr' || lang === 'az' ) && s.charAt( 0 ) === 'i' ?
				'\u0130' : s.charAt( 0 ).toUpperCase();
		// Only where one letter stays one. A "ß" becomes "SS", and a caption
		// of 250 that starts with one would be refused for its length.
		if ( capital.length === 1 && capital !== s.charAt( 0 ) &&
			!/[A-Z]/.test( word.slice( 1 ) ) && !/:\/\/|^www\./i.test( word ) ) {
			s = capital + s.slice( 1 );
		}
		return { text: s, how: how };
	}

	/**
	 * The captions a file would be given, one per language of its description.
	 *
	 * A caption typed on the row wins over the one made from the description,
	 * and an emptied one means no caption in that language. A page written by
	 * hand gets none from here, since its fields, the caption among them, are
	 * not on screen to be checked.
	 *
	 * @param {Object} meta
	 * @return {Object[]} { lang, text, made, how, own }; made is the caption
	 *  the description gives, text the one that would be written
	 */
	function fileCaptions( meta ) {
		if ( !meta || ( meta.raw || '' ).trim() ) {
			return [];
		}
		var own = ( meta.captions && typeof meta.captions === 'object' ) ? meta.captions : {},
			// The list as stored rather than descriptionList(), which calls an
			// entry with no language English. That entry is the reader's mark
			// for a description kept as written, in whatever language it is in,
			// and a caption in English made from it could be in Spanish.
			list = Array.isArray( meta.descriptions ) && meta.descriptions.length ?
				meta.descriptions : descriptionList( meta ),
			seen = {},
			out = [];
		list.forEach( function ( item ) {
			var lang = String( ( item && item.lang ) || '' ).trim().toLowerCase();
			if ( !lang || seen[ lang ] ) {
				return;
			}
			seen[ lang ] = true;
			var made = captionFromDescription( String( ( item && item.text ) || '' ), lang ),
				typed = Object.prototype.hasOwnProperty.call( own, lang ) &&
					typeof own[ lang ] === 'string';
			// One that could not be made keeps its line, which says why and
			// takes one typed by hand.
			if ( !typed && !made.text && made.how !== 'template' ) {
				return;
			}
			out.push( {
				lang: lang,
				// A link typed into the box, or pasted with the sentence it was
				// in, goes as the words it shows. Found 4 November 2026: it was
				// written as typed, brackets and all, and a caption shows them,
				// since it cannot hold a link.
				text: typed ? cutText( linksAsWords( own[ lang ] ).replace( /\s+/g, ' ' ).trim(),
					CAPTION_MAX ) : made.text,
				made: made.text,
				how: made.how,
				own: typed
			} );
		} );
		return out;
	}

	/**
	 * The text of each language of a description, by its code.
	 *
	 * @param {Object} meta
	 * @return {Object}
	 */
	function descriptionTexts( meta ) {
		var out = {};
		( Array.isArray( meta.descriptions ) && meta.descriptions.length ?
			meta.descriptions : descriptionList( meta ) ).forEach( function ( item ) {
			var lang = String( ( item && item.lang ) || '' ).trim().toLowerCase();
			if ( lang && !Object.prototype.hasOwnProperty.call( out, lang ) ) {
				out[ lang ] = String( item.text || '' );
			}
		} );
		return out;
	}

	/**
	 * The languages a copy or a preset writes, by the fields it writes.
	 *
	 * Every language for the descriptions, and the first for the description
	 * alone, which is the box that shows it.
	 *
	 * @param {Object} meta Once written
	 * @param {string[]} fields
	 * @return {string[]}
	 */
	function writtenLanguages( meta, fields ) {
		var now = Object.keys( descriptionTexts( meta ) );
		return fields.indexOf( 'descriptions' ) !== -1 ? now :
			fields.indexOf( 'description' ) !== -1 ? now.slice( 0, 1 ) : [];
	}

	/**
	 * The captions of a file whose descriptions were just copied or set.
	 *
	 * Each language the copy wrote takes the caption typed for that same text
	 * on the file it came from, or none, so that a caption corrected on one
	 * file goes down with its description, also onto files that already read
	 * the same. A language the copy took away takes its caption with it, and
	 * the others are left as they were. A preset carries no typed caption, so
	 * it only takes away the one typed for a text it changed, and a file it
	 * leaves reading the same keeps its own. Found in reviews on 1 November
	 * 2026, before this went live.
	 *
	 * @param {Object} target Metadata whose descriptions were just written
	 * @param {Object} source The metadata or the preset they came from
	 * @param {Object} before descriptionTexts() of the target before
	 * @param {string[]} langs writtenLanguages() of the target
	 * @param {boolean} fromFile Whether the source is a file, whose typed
	 *  captions go with its descriptions
	 */
	function carryCaptions( target, source, before, langs, fromFile ) {
		var from = descriptionTexts( source || {} ),
			now = descriptionTexts( target ),
			theirs = fromFile && source && source.captions &&
				typeof source.captions === 'object' ? source.captions : {},
			mine = target.captions && typeof target.captions === 'object' ?
				target.captions : {};
		Object.keys( before ).forEach( function ( lang ) {
			if ( !Object.prototype.hasOwnProperty.call( now, lang ) ) {
				delete mine[ lang ];
			}
		} );
		langs.forEach( function ( lang ) {
			if ( !fromFile && now[ lang ] === before[ lang ] ) {
				return;
			}
			if ( from[ lang ] === now[ lang ] &&
				Object.prototype.hasOwnProperty.call( theirs, lang ) ) {
				mine[ lang ] = theirs[ lang ];
			} else {
				delete mine[ lang ];
			}
		} );
		if ( Object.keys( mine ).length ) {
			target.captions = mine;
		} else {
			delete target.captions;
		}
	}

	/**
	 * What to say under a caption, or nothing.
	 *
	 * @param {Object} c One of fileCaptions()
	 * @return {string}
	 */
	function captionNote( c ) {
		if ( c.own && !c.text ) {
			return 'No caption in this language.';
		}
		if ( !c.own && c.how === 'template' ) {
			return 'None is made from this description, as a template in it shows ' +
				'words that cannot be known here. You can type one.';
		}
		// Not a link any more, which fileCaptions() writes as its words.
		if ( c.own && /\{\{|<[a-z]/i.test( c.text ) ) {
			return 'A caption is plain text, so templates and tags show as typed.';
		}
		// A first sentence too, as a stop the rules took for the end of one
		// can be an abbreviation they do not know, "Plaza Gral. San Martín".
		if ( !c.own && ( c.how === 'sentence' || c.how === 'clause' || c.how === 'words' ) ) {
			return 'Shortened from the description. Check that it still says ' +
				'what the file shows.';
		}
		if ( c.text.length > CAPTION_EASY ) {
			return 'Long for a caption, where about ' + CAPTION_EASY +
				' characters is the usual advice.';
		}
		return '';
	}

	/**
	 * What the row of a published file says about its captions, or nothing.
	 *
	 * They take an edit of their own after the upload, see writeStructured().
	 *
	 * @param {Object} job
	 * @param {string} [go] Why they may be written now, see structuredGo
	 * @param {boolean} [settled] Whether the settings page has been read
	 * @param {string} [stopped] 'login' while the login is gone, 'tab' once
	 *  another tab has taken the list over
	 * @return {string}
	 */
	function captionsStatus( job, go, settled, stopped ) {
		var want = job.structured,
			what = 'The ' + structuredWhat( want );
		if ( job.state !== STATES.DONE || !want || want.done ) {
			return '';
		}
		if ( want.failed ) {
			return what + ' could not be saved (' + want.error + ').';
		}
		if ( stopped === 'login' ) {
			return what + ' wait for you to log in again.';
		}
		if ( stopped === 'tab' ) {
			return what + ' wait for this page to be reloaded, as another tab ' +
				'has taken the list over.';
		}
		if ( !go ) {
			return what + ' were not saved before the page was closed.';
		}
		if ( go === 'published' && !settled ) {
			return what + ' wait, as your settings page could not be read.';
		}
		return want.error ? what + ' are not saved yet (' + want.error +
			'), and they will be tried again.' : 'Saving the ' + structuredWhat( want ) + '\u2026';
	}

	/**
	 * What a published file is still to be given: its captions, what it
	 * depicts, or both, in the words the row uses.
	 *
	 * @param {Object} [want] job.structured
	 * @return {string}
	 */
	function structuredWhat( want ) {
		var captions = Object.keys( ( want && want.labels ) || {} ).length > 0,
			depicts = ( ( want && want.depicts ) || [] ).length > 0;
		return captions && depicts ? 'captions and depicts' : depicts ? 'depicts' : 'captions';
	}

	/* -------------------------------------------------------------- depicts */

	// The class Wikidata gives the item of a category of Commons, "Wikimedia
	// category". What a file in the category depicts is that item's main topic.
	var CATEGORY_ITEM = 'Q4167836';

	/**
	 * What a file depicts, as its metadata holds it, each item once.
	 *
	 * @param {Object} meta
	 * @return {Object[]} { id, label, description, prominent }
	 */
	function depictsList( meta ) {
		var seen = {};
		return ( Array.isArray( meta && meta.depicts ) ? meta.depicts : [] ).filter( function ( item ) {
			var ok = !!item && /^Q[1-9]\d*$/.test( item.id || '' ) && !seen[ item.id ];
			if ( ok ) {
				seen[ item.id ] = true;
			}
			return ok;
		} ).map( function ( item ) {
			return { id: item.id, label: String( item.label || item.id ),
				description: String( item.description || '' ), prominent: !!item.prominent };
		} );
	}

	/**
	 * The subjects a file's categories suggest, from Wikidata's answer.
	 *
	 * A category of Commons with an item links to it, and the item is either
	 * the subject itself, as Category:Dehnepark links to the park, or an item
	 * for the category, as Category:Brandenburg Gate links to one whose
	 * "category's main topic" (P301) is the gate. Tried on 215 files uploaded
	 * with this tool, 119 had a category that gave one.
	 *
	 * @param {string[]} names The categories, without the prefix, in order
	 * @param {Object} linked Category name -> item id, as pageprops gave it
	 * @param {Object} entities Wikidata's entities for those items
	 * @return {string[]} Item ids, each once, in the order of the categories
	 */
	function suggestedSubjects( names, linked, entities ) {
		var out = [];
		function add( id ) {
			if ( /^Q[1-9]\d*$/.test( id || '' ) && out.indexOf( id ) === -1 ) {
				out.push( id );
			}
		}
		function values( entity, property ) {
			return ( ( entity.claims || {} )[ property ] || [] ).map( function ( claim ) {
				var value = claim.mainsnak && claim.mainsnak.datavalue &&
					claim.mainsnak.datavalue.value;
				return value && value.id;
			} );
		}
		names.forEach( function ( name ) {
			var id = linked[ name ],
				entity = id && entities[ id ];
			if ( !entity || entity.missing !== undefined ) {
				return;
			}
			if ( values( entity, 'P31' ).indexOf( CATEGORY_ITEM ) !== -1 ) {
				values( entity, 'P301' ).forEach( add );
			} else {
				add( id );
			}
		} );
		return out;
	}

	/**
	 * The depicts statements to give a file, those it does not have yet.
	 *
	 * @param {Object[]} want { id, prominent }
	 * @param {Object} entity The file's structured data, as wbgetentities
	 *  gives it, statements under "statements"
	 * @return {Object[]} Statements as wbeditentity takes them, under "claims"
	 */
	function depictsClaims( want, entity ) {
		var have = ( ( entity.statements || entity.claims || {} ).P180 || [] ).map( function ( s ) {
			var value = s.mainsnak && s.mainsnak.datavalue && s.mainsnak.datavalue.value;
			return value && value.id;
		} );
		return ( want || [] ).filter( function ( item ) {
			return /^Q[1-9]\d*$/.test( item.id || '' ) && have.indexOf( item.id ) === -1;
		} ).map( function ( item ) {
			return {
				mainsnak: {
					snaktype: 'value',
					property: 'P180',
					datavalue: {
						value: { 'entity-type': 'item', 'numeric-id': Number( item.id.slice( 1 ) ),
							id: item.id },
						type: 'wikibase-entityid'
					}
				},
				type: 'statement',
				// "Mark as prominent" on the file page is this rank.
				rank: item.prominent ? 'preferred' : 'normal'
			};
		} );
	}

	// `used`, when given, is a list that each language code the text is
	// wrapped in gets added to. wrappedLanguages() reads it.
	function descriptionWikitext( meta, used ) {
		// A description the reader could not read as a list of languages comes
		// back as ONE entry with no language at all, which is its way of
		// saying "keep this exactly as written". Wrapping it in {{en|1=…}} and
		// escaping its pipes turned a gallery inside a description into
		// captions reading &#124;, and double wrapped whatever language
		// template it already carried. The editor never writes an empty
		// language, so this can only be the reader's mark.
		var raw = ( meta && meta.descriptions ) || null;
		if ( Array.isArray( raw ) && raw.length === 1 &&
			String( ( raw[ 0 ] || {} ).lang || '' ).trim() === '' &&
			String( ( raw[ 0 ] || {} ).text || '' ).trim() ) {
			return String( raw[ 0 ].text ).trim();
		}
		var written = descriptionList( meta ).filter( function ( item ) {
			return item.text.trim();
		} );
		if ( !written.length ) {
			return '{{' + ( ( meta && meta.lang ) || 'en' ) + '|1=}}';
		}
		// One entry that is already a template is passed through untouched: it
		// is how a description was written by hand before this list existed,
		// and wrapping it again would nest the templates.
		//
		// That means nothing but templates, with no text around or between
		// them, and either one template or a language template among them.
		// Starting and ending with braces is not enough. Found 2026-10-16
		// with a link, a few words, a year and another link, separated by
		// pipes and typed in the Spanish box. It went out with no language
		// and the pipes unescaped, so the year and the second link became
		// unnamed parameters of the description template, which shows neither.
		var only = written.length === 1 ? written[ 0 ].text.trim() : '',
			found = topLevelTemplates( only ),
			outside = only;
		found.slice().reverse().forEach( function ( t ) {
			outside = outside.slice( 0, t.start ) + outside.slice( t.end );
		} );
		// A language template among them, with nothing between the templates
		// but spacing, line breaks, comments and punctuation, says the
		// languages are written already. Wrapping that again put one language
		// inside another, and a br tag or a comment between two languages is
		// ordinary on Commons, nearly a thousand pages put a br tag before
		// their German. Found in review on 2026-10-16. Only the pipes outside
		// every template are escaped, the ones that would cut it short.
		//
		// Words between them make it text, which takes the language of the
		// box. A template whose name merely looks like a code is not a
		// language either, once the wiki's list of languages is known. Found
		// in review on 2026-10-17. A Spanish description holding a Wikidata
		// link template went out with no language at all, on eleven of three
		// and a half thousand real pages, where it had been wrapped before.
		var between = withoutComments( outside ).replace( /<\/?br\s*\/?>/gi, '' )
			.replace( /[\s\/|\u00B7\u2022\u2013\u2014,;:.()\-]+/g, '' );
		if ( found.length && !between && found.some( function ( t ) {
			var code = descriptionsFromWikitext( t.whole )[ 0 ].lang;
			return !!code && ( !knownLanguages || !!knownLanguages[ code ] );
		} ) ) {
			return escapeTemplateValue( only );
		}
		if ( found.length === 1 && !withoutComments( outside ).trim() ) {
			return only;
		}
		// Alphabetical when it is asked for, and only then. RoyZuo asked for it
		// on 2026-09-19 and said in the same breath that he did not know how
		// other people felt about it, which is exactly what a setting is for:
		// plenty of uploaders put the language of the place first on purpose,
		// and reordering that silently would be taking a decision away.
		if ( settings && settings.sortLanguages ) {
			written = written.slice().sort( function ( a, b ) {
				var x = ( a.lang || 'en' ).toLowerCase(),
					y = ( b.lang || 'en' ).toLowerCase();
				return x < y ? -1 : ( x > y ? 1 : 0 );
			} );
		}
		// One language per line. Asked for by RoyZuo on 2026-09-19: a page whose
		// languages run together in a single line is read by counting braces,
		// and the file pages people write by hand put each one on its own line.
		// Checked against the Commons parser: the rendered page is the same
		// either way, the newline only separates the two description divs.
		return written.map( function ( item ) {
			if ( used && used.indexOf( item.lang || 'en' ) === -1 ) {
				used.push( item.lang || 'en' );
			}
			return '{{' + ( item.lang || 'en' ) + '|1=' +
				escapeTemplateValue( item.text.trim() ) + '}}';
		} ).join( '\n' );
	}

	/** The licence list: the built-in shortcuts, the user's own, then the escape. */
	/** The built-in list, without the "Another template…" way out. */
	function builtinLicenses() {
		return LICENSES.slice( 0, LICENSES.length - 1 );
	}

	function licenseOptions() {
		var mine = ( settings && settings.licenses ) || [],
			// Empty means the list was never seeded, or the user emptied it;
			// either way the built-ins stand in, because a file with no licence
			// cannot be uploaded and an empty dropdown is not a choice.
			base = mine.length ? mine : builtinLicenses();
		return base.concat( [ LICENSES[ LICENSES.length - 1 ] ] );
	}

	/**
	 * Move the built-in licences into the user's own list, once.
	 *
	 * Before this they were a fixed prefix and only the user's additions could
	 * be edited. Seeding is guarded by a flag rather than by the list being
	 * empty, so a user who deliberately deletes all but one does not find the
	 * other seven back on the next page load.
	 *
	 * @return {boolean} whether anything changed
	 */
	function seedLicenses() {
		if ( !settings || settings.licensesSeeded ) {
			return false;
		}
		var mine = settings.licenses || [],
			have = {};
		mine.forEach( function ( item ) {
			have[ item.data ] = true;
		} );
		settings.licenses = builtinLicenses().filter( function ( item ) {
			return !have[ item.data ];
		} ).concat( mine );
		settings.licensesSeeded = true;
		return true;
	}

	function licenseWikitext( meta ) {
		var custom = String( ( meta && meta.licenseCustom ) || '' ).trim(),
			chosen = ( meta && meta.license ) || 'self|cc-by-sa-4.0';
		if ( chosen === CUSTOM_LICENSE ) {
			// The sentinel must never reach the page. An empty box is not a
			// licence, and validateBatch refuses to upload the file at all. Nor
			// is a box whose braces do not match, see customLicence().
			return customLicence( custom ).wikitext;
		}
		return '{{' + chosen + '}}';
	}

	/**
	 * What the custom licence box holds, read the way the page will read it.
	 *
	 * One name is given its braces whatever braces it was typed with, which
	 * is how the licence editor in Settings reads one. Anything more is
	 * published as written, and only if every brace in it belongs to a
	 * template. Found 2026-10-17. A licence typed with one closing brace
	 * short went out as that text and nothing else, the existence check
	 * found no template in it to ask about, and the file was published with
	 * no licence, which Commons deletes. One typed with single braces became
	 * a template parameter, which shows as text too.
	 *
	 * @param {string} typed
	 * @return {Object} { wikitext, names, problem } where wikitext is '' and
	 *  problem says why when the box holds no licence the page can use
	 */
	function customLicence( typed ) {
		var text = String( typed || '' ).trim(),
			open = '{' + '{',
			close = '}' + '}';
		if ( !text ) {
			return { wikitext: '', names: [], problem: null };
		}
		var bare = text.replace( /^\{+/, '' ).replace( /\}+$/, '' ).trim(),
			wikitext = bare && !/[{}|]/.test( bare ) ? open + bare + close :
				text.charAt( 0 ) === '{' ? text : open + text + close,
			found = topLevelTemplates( wikitext ),
			outside = wikitext;
		found.slice().reverse().forEach( function ( t ) {
			outside = outside.slice( 0, t.start ) + outside.slice( t.end );
		} );
		// Between the templates a comment, a line break or a nowiki may sit,
		// as on a page read back from Commons. A brace may not, and a box in
		// which no template was found has one outside a template, its first.
		var i = 0,
			stray = false;
		while ( !stray && i < outside.length ) {
			var past = outside.charAt( i ) === '<' ? skipExtensionTag( outside, i ) : -1;
			if ( past !== -1 ) {
				i = past;
				continue;
			}
			stray = outside.charAt( i ) === '{' || outside.charAt( i ) === '}';
			i++;
		}
		if ( stray ) {
			return { wikitext: '', names: [], problem: 'The braces in this licence ' +
				'do not match, so the page would show it as text and the file ' +
				'would have no licence. Give the template\'s name alone, or each ' +
				'template with two braces on either side.' };
		}
		return { wikitext: wikitext, problem: null, names: found.map( function ( t ) {
			return t.name;
		} ) };
	}

	/**
	 * The template this file's page is built around.
	 *
	 * Any name is allowed, not only the four in the list. A page written by
	 * hand in the code tab can use {{Art photo}}, or a template created last
	 * week, and the fields have to be able to say the same thing, otherwise
	 * reading that page back into the form would silently change what it is.
	 * The list is a shortcut, not a limit.
	 *
	 * @param {Object} job
	 * @return {string}
	 */
	/*
	 * What a template's parameters are called is knowledge the wiki already
	 * holds: <templatedata> is what fills the parameter list in VisualEditor
	 * and in the 2017 wikitext editor. Asking for it means the fields can offer
	 * the real parameters of {{Artwork}} or of a template written last week,
	 * instead of a list frozen into this script.
	 */
	var templateDataCache = {};

	/**
	 * The documented parameters of a template, or an empty list when it has no
	 * TemplateData, which is not an error, only a template nobody documented.
	 *
	 * @param {string} name Template name, without the namespace
	 * @return {jQuery.Promise} resolving to { name, label, required, suggested }[]
	 */
	function templateParamDocs( name ) {
		var key = String( name || '' ).trim();
		if ( !key ) {
			return $.Deferred().resolve( [] ).promise();
		}
		if ( templateDataCache[ key ] ) {
			return $.Deferred().resolve( templateDataCache[ key ] ).promise();
		}
		return api.get( {
			action: 'templatedata', titles: 'Template:' + key,
			redirects: 1, includeMissingTitles: 1, formatversion: 2
		} ).then( function ( data ) {
			var pages = data.pages || {},
				out = [];
			Object.keys( pages ).forEach( function ( id ) {
				var page = pages[ id ] || {},
					params = page.params || {},
					order = page.paramOrder || Object.keys( params );
				order.forEach( function ( param ) {
					var info = params[ param ] || {};
					if ( info.deprecated ) {
						return;
					}
					out.push( {
						name: param,
						label: ( info.label && ( info.label.en || info.label ) ) || param,
						required: !!info.required,
						suggested: !!info.suggested
					} );
				} );
			} );
			templateDataCache[ key ] = out;
			return out;
		}, function () {
			// Asked and not answered, so nothing is kept and the next row
			// built asks again. Commons answers a template that is missing or
			// undocumented as a success, with no parameters, and that answer
			// is kept above. Found 2026-10-24. One request that failed was
			// kept as that answer, and every row opened for the rest of the
			// session offered only the parameters the tool lists itself,
			// without the documented ones or which of them are required.
			return [];
		} );
	}

	function templateFor( job ) {
		// The name goes straight into "{{" + name, so anything that could end
		// the template or open a link is cut out rather than published. A
		// settings page, a preset or a queue entry can all be edited by hand.
		var name = String( ( ( job && job.meta ) || {} ).template || '' )
			.replace( /[{}|[\]<>\n\r#]/g, '' ).trim();
		return name || 'Information';
	}

	/**
	 * What the form knows about a template.
	 *
	 * The four listed ones have a hand-written spec, because their parameter
	 * names differ ({{Artwork}} says "artist", {{Book}} capitalises everything)
	 * and the form asks a different question for each. Anything else gets a
	 * spec guessed from the names Commons templates conventionally use, and
	 * every parameter that is not one of those four is carried as a plain
	 * parameter with the name it was written with. Nothing has to be known in
	 * advance for a template to survive the round trip.
	 *
	 * @param {string} name
	 * @return {Object}
	 */
	function templateSpec( name ) {
		var key = String( name || '' ).trim(),
			// The user's own, from their settings page. parseSettings has
			// always validated these and nothing ever read them, so a template
			// written there did exactly nothing. They win over the built-in
			// four, which is the only reading that makes writing one useful.
			mine = ( settings && settings.templates ) || {};
		if ( mine[ key ] ) {
			return mine[ key ];
		}
		if ( TEMPLATES[ key ] ) {
			return TEMPLATES[ key ];
		}
		// MediaWiki template names ignore the case of the first letter, and a
		// page written by hand usually writes "information".
		var known = Object.keys( TEMPLATES ).filter( function ( k ) {
			return k.toLowerCase() === key.toLowerCase();
		} )[ 0 ];
		if ( known ) {
			return TEMPLATES[ known ];
		}
		return {
			label: key,
			custom: true,
			map: { description: 'description', date: 'date', source: 'source',
				author: 'author' },
			labels: { author: 'Author', date: 'Date' },
			tail: []
		};
	}


	/*
	 * Whether a template exists is a question only the wiki can answer.
	 *
	 * The template name became free text the moment any template was allowed,
	 * and a name with a typo in it does not fail. It publishes, and the file
	 * page shows a red link where the description block should be. Commons has
	 * hundreds of thousands of templates, so there is no list to check against,
	 * there is only asking.
	 */
	var templateExistsCache = {};

	/** The form a template name is looked up under: MediaWiki's own. */
	function templateKey( name ) {
		var key = String( name || '' ).replace( /_/g, ' ' ).trim();
		return key ? key.charAt( 0 ).toUpperCase() + key.slice( 1 ) : '';
	}

	/**
	 * Ask Commons which of these templates exist, 50 at a time.
	 *
	 * A failed request stores nothing, so it is asked again rather than
	 * remembered as an answer. Redirects count as existing: {{Info}} redirects
	 * to {{Information}} and renders exactly the same page.
	 *
	 * @param {string[]} names
	 * @return {jQuery.Promise} resolving to the cache, name key to boolean
	 */
	function checkTemplatesExist( names ) {
		var wanted = [];
		( names || [] ).forEach( function ( name ) {
			var key = templateKey( name );
			if ( key && templateExistsCache[ key ] === undefined &&
				wanted.indexOf( key ) === -1 ) {
				wanted.push( key );
			}
		} );
		if ( !wanted.length ) {
			return $.Deferred().resolve( templateExistsCache ).promise();
		}
		var chunks = [], i;
		for ( i = 0; i < wanted.length; i += 50 ) {
			chunks.push( wanted.slice( i, i + 50 ) );
		}
		return chunks.reduce( function ( acc, chunk ) {
			return acc.then( function () {
				return api.get( {
					action: 'query', prop: 'info', redirects: 1, formatversion: 2,
					titles: chunk.map( function ( key ) {
						return 'Template:' + key;
					} ).join( '|' )
				} ).then( function ( data ) {
					var query = data.query || {},
						chain = {},
						state = {};
					( query.normalized || [] ).forEach( function ( n ) {
						chain[ n.from ] = n.to;
					} );
					( query.redirects || [] ).forEach( function ( r ) {
						chain[ r.from ] = r.to;
					} );
					( query.pages || [] ).forEach( function ( page ) {
						// A title Commons calls invalid is not a template that is
						// missing. It is no answer at all, and holds nothing.
						if ( !page.invalid ) {
							state[ page.title ] = !page.missing;
						}
					} );
					chunk.forEach( function ( key ) {
						var title = 'Template:' + key,
							guard = 0;
						while ( chain[ title ] && guard++ < 5 ) {
							title = chain[ title ];
						}
						if ( state[ title ] !== undefined ) {
							templateExistsCache[ key ] = state[ title ];
						}
					} );
				}, function () {
					return null;             // asked and not answered: ask again
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			return templateExistsCache;
		} );
	}

	/**
	 * Flag the files whose description template or licence does not exist.
	 *
	 * Kept on the job like nameProblem and nameTaken, so the batch check and
	 * the row notes read it the same way they read those, and eligible()
	 * holds the file on it. The licence is asked here too, for every file,
	 * because a row is built only when it is opened, and a licence typed once
	 * and copied down a batch is on three hundred rows nobody opened.
	 *
	 * The languages their descriptions are wrapped in are asked about in the
	 * same request, and are not kept on the job. missingLanguages() reads
	 * the answers themselves, so a code that is changed stops holding its
	 * file the moment it changes, whichever way the change came in.
	 *
	 * @param {Object[]} list
	 * @return {jQuery.Promise}
	 */
	function checkTemplates( list ) {
		var wanted = ( list || [] ).filter( function ( job ) {
				return job.state !== STATES.DONE && !( job.meta.raw || '' ).trim();
			} ),
			names = [];
		wanted.forEach( function ( job ) {
			names = names.concat( templateNamespaceName( templateFor( job ) ) || [],
				licenceNames( job ) );
		} );
		wanted.forEach( function ( job ) {
			wrappedLanguages( job.meta ).forEach( function ( code ) {
				// The base subtag as well, so that the row can say which
				// code to use instead.
				names.push( code, code.split( '-' )[ 0 ] );
			} );
		} );
		return checkTemplatesExist( names ).then( function ( known ) {
			var moved = false;
			wanted.forEach( function ( job ) {
				// Both asked, so that a template answered cannot skip the licence.
				var changed = recordTemplateAnswer( job, known );
				changed = recordLicenceAnswer( job, known ) || changed;
				if ( changed ) {
					moved = true;
					saveJob( job );
					if ( rows[ job.id ] ) {
						rows[ job.id ].refreshStatus();
					}
				} else if ( rows[ job.id ] && missingLanguages( job.meta ).length ) {
					rows[ job.id ].refreshStatus();
				}
			} );
			updateSummary();
			// A file that was held may go now, and nothing else would start it.
			if ( moved ) {
				pump();
			}
		} );
	}

	/** The licence templates to ask Commons about for this file, if any. */
	function licenceNames( job ) {
		return job.meta.license === CUSTOM_LICENSE ?
			customLicence( job.meta.licenseCustom ).names.map( templateNamespaceName )
				.filter( Boolean ) : [];
	}

	/**
	 * The name looked up in the Template namespace for what is written between
	 * the braces, or '' when MediaWiki looks somewhere else.
	 *
	 * Only those are asked about, and only those can hold a file. Found in
	 * review on 2026-10-17. A licence many photographers keep in their own
	 * user space, such as a User page of their own, was asked about as a
	 * template of that name, which Commons does not have, and the file was
	 * held for good with a reason that was not true. Anything with a colon in
	 * it, a namespace, a leading colon or a parser function, is left alone.
	 *
	 * @param {string} name
	 * @return {string}
	 */
	function templateNamespaceName( name ) {
		var text = String( name || '' ).trim(),
			prefix = /^template\s*:\s*/i.exec( text );
		if ( prefix ) {
			text = text.slice( prefix[ 0 ].length );
		}
		return text.indexOf( ':' ) === -1 ? text : '';
	}

	/**
	 * Write onto the file what Commons said of its description template.
	 *
	 * Nothing is written for a name that has no answer. An unanswered request
	 * is not a template that is missing, and it is not one that exists. Found
	 * 2026-10-17. The check after a reload got no answer and cleared a flag
	 * that was right, which now that the flag holds the file would have let
	 * it out with a red link. The name goes with the answer, see
	 * templateHeld().
	 *
	 * @param {Object} job
	 * @param {Object} known Name key to boolean, from checkTemplatesExist
	 * @return {boolean} whether anything changed
	 */
	function recordTemplateAnswer( job, known ) {
		var name = templateNamespaceName( templateFor( job ) );
		if ( !name ) {
			// Not looked up as a template, so nothing said about it holds
			// the file. See templateNamespaceName().
			var was = !!job.templateMissing;
			job.templateMissing = false;
			return was;
		}
		var key = templateKey( name );
		if ( known[ key ] === undefined ) {
			return false;
		}
		var missing = known[ key ] === false,
			changed = job.templateMissing !== missing || job.templateChecked !== key;
		job.templateMissing = missing;
		job.templateChecked = key;
		return changed;
	}

	/**
	 * Write onto the file what Commons said of the licence templates it names.
	 *
	 * Kept with the licence it is about, see missingLicences(). A name with no
	 * answer leaves the verdict as it was, unless another name in the same
	 * licence is known to be missing, which holds the file whatever the rest
	 * turn out to be.
	 *
	 * @param {Object} job
	 * @param {Object} known Name key to boolean, from checkTemplatesExist
	 * @return {boolean} whether anything changed
	 */
	function recordLicenceAnswer( job, known ) {
		var names = licenceNames( job );
		if ( !names.length ) {
			return false;
		}
		var missing = names.filter( function ( name ) {
				return known[ templateKey( name ) ] === false;
			} ),
			unknown = names.some( function ( name ) {
				return known[ templateKey( name ) ] === undefined;
			} );
		if ( unknown && !missing.length ) {
			return false;
		}
		var before = JSON.stringify( job.licenseMissing || null );
		job.licenseMissing = { licence: licenseWikitext( job.meta ), names: missing };
		return JSON.stringify( job.licenseMissing ) !== before;
	}

	/**
	 * What an open row does with Commons' answer about its own template.
	 *
	 * The answer goes on the file, so the queue holds it, and a file that a
	 * change lets go is started. Kept here, out of the form, so that it can
	 * be run. Found in review on 2026-10-17: the row's own check was the only
	 * thing that held a file for a template typed on an open row, and taking
	 * that write out left every test green.
	 *
	 * @param {Object} job
	 * @param {Object} known Name key to boolean, from checkTemplatesExist
	 * @return {Object} { changed, missing }
	 */
	function applyTemplateAnswer( job, known ) {
		var changed = recordTemplateAnswer( job, known );
		saveJob( job );
		if ( changed ) {
			updateSummary();
			pump();
		}
		return { changed: changed, missing: templateHeld( job ) };
	}

	/**
	 * The same for the licence typed into an open row's custom licence box.
	 *
	 * @param {Object} job
	 * @param {Object} known Name key to boolean, from checkTemplatesExist
	 * @return {Object} { changed, missing } with missing the names Commons
	 *  does not have
	 */
	function applyLicenceAnswer( job, known ) {
		var changed = recordLicenceAnswer( job, known );
		if ( changed ) {
			saveJob( job );
			updateSummary();
			pump();
		}
		return { changed: changed, missing: missingLicences( job ) };
	}

	/**
	 * The language codes a description is published under.
	 *
	 * Only the ones its text is wrapped in. A page written by hand, the mark
	 * the reader leaves on a description it kept exactly as written, and a
	 * description that is already a template do not use the language box,
	 * so what the box says is never held against them.
	 *
	 * @param {Object} meta
	 * @return {string[]}
	 */
	function wrappedLanguages( meta ) {
		var used = [];
		if ( meta && !( meta.raw || '' ).trim() && hasDescription( meta ) ) {
			descriptionWikitext( meta, used );
		}
		return used;
	}

	/**
	 * The languages of a description that Commons has no template for.
	 *
	 * Being on the wiki's list of languages is not the same thing. Found
	 * 2026-10-16 with es-419, which the language box offered to anyone typing
	 * es. The file page showed Template:Es-419 as a red link and not a word of
	 * the description. Of the 636 codes in siteinfo, 201 had no template when
	 * they were counted that day, bho and de-formal among them.
	 *
	 * Only an answer from the wiki counts. A code nobody has asked about yet,
	 * or one whose question failed, is not missing, because holding a file
	 * back over the tool's own network trouble would be the tool losing the
	 * user's work. A redirect counts as a template, so pt-br, which goes to
	 * Pt, is fine.
	 *
	 * @param {Object} meta
	 * @return {string[]}
	 */
	function missingLanguages( meta ) {
		return wrappedLanguages( meta ).filter( function ( code ) {
			return templateExistsCache[ templateKey( code ) ] === false;
		} );
	}

	/**
	 * Why a language code would publish a red link, or null.
	 *
	 * Apart from languageProblem(), which checks a code against the list of
	 * languages and has to be answerable with no list at all. This only
	 * repeats what the wiki has already said about the template.
	 *
	 * @param {string} code
	 * @return {string|null}
	 */
	function languageTemplateProblem( code ) {
		var value = String( code || '' ).trim().toLowerCase(),
			base = value.split( '-' )[ 0 ];
		if ( !value || templateExistsCache[ templateKey( value ) ] !== false ) {
			return null;
		}
		return 'Commons has no template for the language "' + value + '", so the ' +
			'description would show as a red link instead of its text.' +
			( base !== value && templateExistsCache[ templateKey( base ) ] === true ?
				' Use ' + base + ' instead.' : '' );
	}

	/**
	 * Template names starting with what has been typed, for the combo box.
	 *
	 * prefixsearch is what the search box itself uses, so the suggestions are
	 * the ones the wiki would offer, not a guess made here.
	 *
	 * @param {string} typed
	 * @return {jQuery.Promise} resolving to an array of names, without namespace
	 */
	function searchTemplates( typed ) {
		var value = String( typed || '' ).trim();
		if ( !value ) {
			return $.Deferred().resolve( [] ).promise();
		}
		return api.get( {
			action: 'query', list: 'prefixsearch', pssearch: value,
			psnamespace: 10, pslimit: 15, formatversion: 2
		} ).then( function ( data ) {
			return ( ( data.query || {} ).prefixsearch || [] ).map( function ( hit ) {
				return hit.title.replace( /^Template:/, '' );
			} );
		}, function () {
			return [];
		} );
	}

	/** The name a template is stored under. The listed spelling when it is one. */
	function canonicalTemplate( name ) {
		var key = String( name || '' ).trim();
		return Object.keys( TEMPLATES ).filter( function ( k ) {
			return k.toLowerCase() === key.toLowerCase();
		} )[ 0 ] || key;
	}

	/** The parameters of a template that the four named fields already carry. */
	function coreParams( spec ) {
		var out = {};
		Object.keys( spec.map || {} ).forEach( function ( field ) {
			// A field the template has no parameter for has no name to be read
			// under. Turned into a string it became "undefined", and a page
			// carrying a parameter of that name was read into the author.
			if ( spec.map[ field ] ) {
				out[ String( spec.map[ field ] ).toLowerCase() ] = field;
			}
		} );
		return out;
	}

	/*
	 * What Commons will refuse, checked BEFORE a byte moves.
	 *
	 * UploadWizard gates the extension in uw.controller.Upload.validateFile and
	 * never queues a file the wiki does not accept. We had no such gate, so a
	 * .mp4 or a .heic transferred in full and was rejected at the end, and
	 * Commons accepts only 24 extensions, with mp4, mov, heic, cr2 and bmp all
	 * outside them.
	 */
	var siteLimits = null,
		// The request while it is out. A check that asks in the meantime is
		// handed the same one, so a restored batch and the renames typed
		// straight after it send one request between them.
		siteLimitsAsked = null;

	function loadSiteLimits() {
		if ( siteLimits ) {
			return $.Deferred().resolve( siteLimits ).promise();
		}
		if ( !siteLimitsAsked ) {
			siteLimitsAsked = api.get( {
				action: 'query', meta: 'siteinfo',
				siprop: 'fileextensions|general', formatversion: 2
			} ).then( function ( data ) {
				siteLimits = {
					extensions: ( data.query.fileextensions || [] ).map( function ( e ) {
						return e.ext.toLowerCase();
					} ),
					maxSize: Number( ( data.query.general || {} ).maxuploadsize ) || 0
				};
				return siteLimits;
			}, function () {
				// Unknown, so it blocks nothing, and it is not kept either. It
				// used to be kept, and one lost request then stood as the answer
				// until the page was reloaded, with every type and every size
				// allowed. Found 2026-10-16. A camera folder picked after that
				// kept its .xmp, .aae and .cr2 files, and each was sent ahead of
				// time only for Commons to refuse it. A failed request stores
				// nothing, so the next check asks again.
				return { extensions: [], maxSize: 0 };
			} ).always( function () {
				siteLimitsAsked = null;
			} );
		}
		return siteLimitsAsked;
	}


	/*
	 * The name Commons refuses before it refuses it.
	 *
	 * A folder straight off a camera is a folder of DSC_0042.JPG, IMG_1234.JPG,
	 * PXL_20260824_101500.jpg, and Commons rejects every one of them through
	 * [[MediaWiki:Titleblacklist]], with `titleblacklist-forbidden` and a
	 * message key the API does not even expand, which is what a user saw as
	 * "⧼titleblacklist-custom-filename⧽". Discovering that after the bytes have
	 * been transferred, one file at a time, is the worst possible moment.
	 *
	 * The list is FETCHED, not baked in. It is edited on the wiki and has
	 * eighty-odd rules. Every rule is a regular expression written for PHP, so
	 * each one is compiled on its own and a rule this engine cannot read is
	 * skipped rather than allowed to break the check.
	 */
	var titleBlacklist = null;

	/**
	 * One blacklist pattern as a regular expression this engine can run.
	 *
	 * The list is PCRE and the browser is not. A codepoint is written
	 * \x{00AD} there and \u{00AD} here, and that form, like \p{L}, needs the
	 * u flag; without it neither matches anything at all, silently. Measured
	 * against the live list on 2026-08-27: the whole "characters that should
	 * never appear in valid titles" block and the generic-filename rule that
	 * catches Untitled, Image, Photo and Img were dead letters here. A pattern
	 * the unicode mode refuses is compiled the old way instead, which is what
	 * twelve of them still need.
	 *
	 * @param {string} pattern
	 * @param {string} flags
	 * @return {RegExp|null}
	 */
	/**
	 * An underscore in a rule means "underscore or space", as it does to
	 * MediaWiki.
	 *
	 * A title holds no real difference between the two, so the blacklist is
	 * written with whichever the reported file happened to use, and MediaWiki
	 * matches both. This code compared against the title normalised to spaces
	 * and left the rule's underscore alone, so every rule written with one
	 * silently matched nothing. Measured against the live blacklist on
	 * 2026-09-20 by asking the wiki about the same titles: File:WIN_\d{8},
	 * File:WhatsApp[_\-]?Image, File:LRM_EXPORT and File:WhatsApp[_\-]Video
	 * were all refused by Commons and all waved through here, which is a
	 * Windows camera roll, a WhatsApp export and a Lightroom mobile export
	 * transferred in full before the server refused them.
	 *
	 * Inside a character class the space joins the underscore rather than
	 * replacing it, so [_\-] becomes [ _\-] and not [[ _]\-].
	 *
	 * @param {string} pattern
	 * @return {string}
	 */
	function underscoreMeansSpace( pattern ) {
		var out = '',
			inClass = false,
			i = 0;
		while ( i < pattern.length ) {
			var ch = pattern.charAt( i );
			if ( ch === '\\' ) {
				out += pattern.slice( i, i + 2 );
				i += 2;
				continue;
			}
			if ( ch === '[' ) {
				inClass = true;
			} else if ( ch === ']' ) {
				inClass = false;
			}
			out += ch === '_' ? ( inClass ? ' _' : '[ _]' ) : ch;
			i++;
		}
		return out;
	}

	function blacklistRegex( pattern, flags ) {
		var unicode = underscoreMeansSpace( pattern )
			.replace( /\\x\{([0-9A-Fa-f]{1,6})\}/g, '\\u{$1}' );
		try {
			return new RegExp( '^(?:' + unicode + ')$', flags + 'u' );
		} catch ( e ) {}
		try {
			return new RegExp( '^(?:' + underscoreMeansSpace( pattern ) + ')$', flags );
		} catch ( e2 ) {}
		return null;                         // PCRE this engine cannot read
	}

	function parseTitleBlacklist( text ) {
		var rules = [];
		String( text || '' ).split( '\n' ).forEach( function ( line ) {
			var body = line.replace( /^\s+/, '' );
			if ( !body || body.charAt( 0 ) === '#' ) {
				return;
			}
			// "<pattern> <options> # comment". The comment is the only part
			// that says WHY, so it is what the row will quote. The options are
			// the LAST <...> on the line, which is how MediaWiki itself reads
			// them. Taking the first whitespace-separated word instead cut
			// every pattern holding a space at that space, and turned
			// ".*? on wheels" into ".*?", a rule that matches every title
			// there is.
			var hash = body.indexOf( '#' ),
				comment = hash === -1 ? '' : body.slice( hash + 1 ).trim(),
				rule = ( hash === -1 ? body : body.slice( 0, hash ) ).trim(),
				parts = /^([\s\S]*)\s+<([^<>]*)>$/.exec( rule ),
				pattern = ( parts ? parts[ 1 ] : rule ).trim(),
				options = parts ? parts[ 2 ] : '';
			if ( !pattern ) {
				return;
			}
			// Not every rule is about somebody uploading a file. A rule for
			// another namespace cannot match a File: title anyway, so it costs
			// nothing to keep, but these three would fire on titles that are
			// in fact allowed.
			if ( /\b(?:moveonly|newaccountonly|autoconfirmed)\b/i.test( options ) ) {
				return;
			}
			var re = blacklistRegex( pattern,
				/casesensitive/i.test( options ) ? '' : 'i' );
			if ( !re ) {
				return;
			}
			// The message the wiki shows for the rule, read from the options
			// the way MediaWiki reads it, a bar with or without spaces around
			// it. It is what tells a thumbnail name or an invisible character
			// from a camera default, and most such rules carry no comment.
			var errmsg = '';
			options.split( /\s*\|\s*/ ).forEach( function ( option ) {
				var said = /errmsg\s*=\s*(.+)/i.exec( option );
				if ( said ) {
					errmsg = said[ 1 ].trim();
				}
			} );
			rules.push( {
				re: re,
				// Wikilinks in the comment are examples, not prose, and
				// the surrounding punctuation is left over from removing
				// them and from the rule's own formatting.
				comment: comment.replace( /\[\[[^\]]*\]\]/g, '' )
					.replace( /^[\s;:,.()]+|[\s;:,.()]+$/g, '' ).trim(),
				errmsg: errmsg,
				// As written, to quote when no message says more.
				pattern: pattern
			} );
		} );
		return rules;
	}

	/**
	 * A title as MediaWiki will see it.
	 *
	 * Runs of spaces, underscores and the space-like codepoints collapse to
	 * one space and the direction marks are dropped, so a non-breaking space
	 * in a name is not a name Commons refuses. A soft hyphen and a zero-width
	 * space survive this, which is exactly why the blacklist has a rule for
	 * them: both were checked against the API on 2026-08-27, one title at a
	 * time, and the answers are reproduced by matching this form.
	 *
	 * @param {string} name
	 * @return {string}
	 */
	function normalisedTitle( name ) {
		return String( name || '' )
			.replace( /[\u200E\u200F\u202A-\u202E]/g, '' )
			.replace( /[ _\u00A0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g, ' ' )
			.replace( /^ +| +$/g, '' );
	}

	// The request while it is out, shared for the reason siteLimitsAsked is.
	var titleBlacklistAsked = null;

	function loadTitleBlacklist() {
		if ( titleBlacklist ) {
			return $.Deferred().resolve( titleBlacklist ).promise();
		}
		if ( !titleBlacklistAsked ) {
			titleBlacklistAsked = api.get( {
				action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main',
				titles: 'MediaWiki:Titleblacklist', formatversion: 2
			} ).then( function ( data ) {
				var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
					rev = ( page.revisions || [] )[ 0 ] || {},
					text = ( ( rev.slots || {} ).main || {} ).content || '';
				titleBlacklist = parseTitleBlacklist( text );
				return titleBlacklist;
			}, function () {
				// Asked and not answered, so it blocks nothing, and it is not
				// kept. It used to be, as an empty list, which passes the test
				// at the top of this function, so nothing asked again until the
				// page was reloaded. Found 2026-10-16. Every DSC_0042.JPG added
				// in that time was called checked, sent ahead of time in full
				// and refused by Commons only afterwards. checkTitles() tells
				// this stand-in from the list by titleBlacklist staying null.
				return [];
			} ).always( function () {
				titleBlacklistAsked = null;
			} );
		}
		return titleBlacklistAsked;
	}

	/*
	 * Titles that Commons has thrown away before.
	 *
	 * "A file with this name was deleted before" is a warning the API only
	 * raises once the bytes have been sent, and by then the decision is being
	 * made in a hurry. The deleted-file archive answers the same question
	 * beforehand and is readable by anyone. List=filearchive with fafrom and
	 * fato set to the same title says how many deleted versions that exact
	 * name carries.
	 *
	 * Measured on 2026-08-24: Untitled.jpg and Untitled-2.jpg hold seven
	 * deleted versions each, Untitled-1.jpg has been deleted twelve times
	 * (out of scope, a DVD cover, no licence), IMG_0001.jpg three. A name like
	 * that is not neutral: it is a drawer other people have already filled and
	 * had emptied, and publishing into it inherits that history.
	 */
	var deletedCache = {};

	function deletedVersions( filename ) {
		var name = String( filename || '' ).trim();
		if ( !name ) {
			return $.Deferred().resolve( 0 ).promise();
		}
		if ( deletedCache[ name ] !== undefined ) {
			return $.Deferred().resolve( deletedCache[ name ] ).promise();
		}
		return api.get( {
			action: 'query', list: 'filearchive',
			fafrom: name, fato: name, falimit: 50, formatversion: 2
		} ).then( function ( data ) {
			var found = ( ( data.query || {} ).filearchive || [] ).length;
			deletedCache[ name ] = found;
			return found;
		}, function () {
			// Asked and not answered, so it says nothing, and null rather than
			// 0 so that checkTitles() does not keep it as the answer. Found
			// 2026-10-24. It answered 0, which was recorded as this title
			// never having been deleted, and since the past of a title is
			// asked about once, Untitled-2.jpg, with seven deleted versions,
			// was never asked about again, not even after a reload.
			return null;
		} );
	}

	/**
	 * A name Commons will accept but nobody will ever find, or null.
	 *
	 * "Untitled-2.jpg" is not blacklisted, so this is advice and not a refusal:
	 * the upload goes ahead. But [[COM:FN]] asks for a name that says what the
	 * picture is, and the proof that this one does not is that Commons already
	 * holds "Untitled-2.jpg!PinterestLarge.jpg", a name space used as a
	 * drawer for whatever came off a phone.
	 *
	 * @param {string} filename
	 * @return {string|null}
	 */
	function genericName( filename ) {
		var base = String( filename || '' ).replace( /\.[^.]+$/, '' ).trim();
		if ( !base ) {
			return null;
		}
		// The WHOLE name has to be the empty word, optionally with a number
		// after it. "Foto de la plaza" is a description that happens to start
		// with "foto", and nagging about that would be worse than saying
		// nothing at all.
		var meaningless = /^(untitled|unbenannt|sans[ _-]?titre|sin[ _-]?t[ií]tulo|senza[ _-]?titolo|image|imagen|photo|foto|picture|pic|scan|scanned|new|nuevo|nueva|copy|final|document|doc|file|archivo|screenshot|captura)[\s._()-]*\d*[\s._()-]*$/i,
			onlyNumbers = /^[\d\s._()-]+$/;
		if ( !meaningless.test( base ) && !onlyNumbers.test( base ) ) {
			return null;
		}
		return '"' + base + '" says nothing about the picture. Commons accepts ' +
			'it, but a name that describes what is shown is what makes the file ' +
			'findable, and what stops it being renamed by someone else later.';
	}

	/*
	 * Why Commons refuses a name, by the message its blacklist rule names.
	 *
	 * Every refusal used to be explained as a name too generic, with the
	 * advice to describe the picture instead. Found 2026-10-16. A name that
	 * described the picture already and began with 800px-, or held two
	 * apostrophes in a row, stayed refused however often it was described
	 * again, and an invisible character was never named. The message key is
	 * what the wiki itself tells these rules apart by, so it picks the words.
	 * Each carries on from "Commons refuses this name", and the camera
	 * defaults keep the sentence blacklistedName has always given them.
	 */
	var BLACKLIST_REASONS = {
		'titleblacklist-custom-hidden-char': ', because it holds a character ' +
			'that Commons does not allow in names, usually one that cannot be ' +
			'seen, such as a soft hyphen or a zero-width space. Such characters ' +
			'usually come with text pasted from a web page, so type the name again ' +
			'rather than pasting it.',
		'titleblacklist-custom-thumbnail': ', because it begins with a width ' +
			'such as 800px-, which is how Commons names its own thumbnails. That ' +
			'usually means the small copy was saved instead of the original, so ' +
			'upload the full resolution file, or take the prefix out of the name.',
		'titleblacklist-custom-svg-thumbnail': ', because it begins with a ' +
			'width such as 800px- and ends in .svg.png, which is how Commons ' +
			'names the PNG it draws from an SVG. Upload the original SVG instead.',
		'titleblacklist-custom-double-extension': ', because it ends in two ' +
			'file extensions, as in .jpg.png. Keep only the last one.',
		'titleblacklist-custom-double-apostrophe': ', because it holds two ' +
			'apostrophes in a row, which the wiki reads as bold or italic text. ' +
			'Keep one of them, or write a double quote (") or a typographic ' +
			'apostrophe (’) instead.',
		'titleblacklist-custom-space': ', because it has a space just before ' +
			'the extension. Take the space out.'
	};

	/**
	 * The character a rule about hidden characters caught, or null.
	 *
	 * The rule says only that one of a few hundred codepoints is somewhere in
	 * the name, and the name box shows most of them as nothing at all. So
	 * each character is put to the rule on its own, and the first one it
	 * matches is named, with the text in front of it to say where it stands.
	 *
	 * @param {Object} rule A rule from parseTitleBlacklist
	 * @param {string} plain The name as normalisedTitle() leaves it
	 * @return {Object|null} { code, after }
	 */
	function hiddenCharacter( rule, plain ) {
		var chars = plain.match( /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g ) || [],
			i;
		for ( i = 0; i < chars.length; i++ ) {
			var ch = chars[ i ];
			if ( rule.re.test( 'File:' + ch ) ) {
				// By hand, because codePointAt and padStart are newer than the
				// ES5 these scripts are held to.
				var point = ch.length === 2 ?
						( ch.charCodeAt( 0 ) - 0xD800 ) * 0x400 +
							( ch.charCodeAt( 1 ) - 0xDC00 ) + 0x10000 :
						ch.charCodeAt( 0 ),
					code = point.toString( 16 ).toUpperCase();
				while ( code.length < 4 ) {
					code = '0' + code;
				}
				// The twenty characters in front of it, counted whole, so an
				// emoji there is not cut in half.
				return { code: 'U+' + code,
					after: chars.slice( Math.max( 0, i - 20 ), i ).join( '' ) };
			}
		}
		return null;
	}

	/**
	 * Why Commons would refuse this file name, or null.
	 *
	 * @param {string} filename Destination name, without the namespace
	 * @param {Object[]} [rules] Parsed blacklist; the loaded one by default
	 * @return {string|null}
	 */
	function blacklistedName( filename, rules ) {
		var name = String( filename || '' ).trim(),
			list = rules || titleBlacklist;
		if ( !name || !list || !list.length ) {
			return null;
		}
		// The rules are written with underscores in some places and spaces in
		// others, exactly as MediaWiki normalises titles either way, so both
		// forms are tried.
		// MediaWiki's canonical title has SPACES where the file had
		// underscores, and some rules are written for one form and some for the
		// other, so every form is tried.
		// The normalised title and nothing else: Commons never sees the raw
		// one, and matching that as well refused a name holding a
		// non-breaking space, which Commons turns into an ordinary space and
		// accepts. Both spellings of it are tried because the rules are
		// written for both.
		var plain = normalisedTitle( name ),
			forms = [
				'File:' + plain,
				'File:' + plain.replace( / /g, '_' )
			],
			hit = null;
		list.forEach( function ( rule ) {
			if ( hit ) {
				return;
			}
			if ( forms.some( function ( form ) {
				return rule.re.test( form );
			} ) ) {
				hit = rule;
			}
		} );
		if ( !hit ) {
			return null;
		}
		var key = String( hit.errmsg || '' ).toLowerCase(),
			why = hit.comment ? ' (' + hit.comment + ')' : '';
		if ( key === 'titleblacklist-custom-filename' ) {
			return 'Commons refuses this name: it is a name the wiki blacklists as ' +
				'too generic' + why + '. Describe what the picture shows instead.';
		}
		var odd = key === 'titleblacklist-custom-hidden-char' ?
			hiddenCharacter( hit, plain ) : null;
		if ( odd ) {
			return 'Commons refuses this name' + why + ', because it holds a ' +
				'character that Commons does not allow in names, ' + odd.code +
				( odd.after ? ', right after "' + odd.after + '"' :
					', at its very start' ) +
				'. Most such characters cannot be seen, and they usually come with ' +
				'text pasted from a web page. Delete it there, or type the name again ' +
				'rather than pasting it.';
		}
		if ( BLACKLIST_REASONS[ key ] ) {
			return 'Commons refuses this name' + why + BLACKLIST_REASONS[ key ];
		}
		// No message of its own, as with the words kept out against spam, or
		// one this code has no words for. MediaWiki shows the entry itself
		// then, and the word it catches can be read in it.
		return 'Commons refuses this name, because it matches ' +
			( hit.pattern ? 'the entry "' + hit.pattern + '" of' : 'an entry of' ) +
			' the wiki\'s title blacklist' + why +
			'. Change the part of the name that matches it.';
	}

	/*
	 * The introduction is for somebody who has never been here.
	 *
	 * It used to appear on every empty list, which is every time the queue is
	 * finished and every time the page is opened to start one, so by the
	 * second batch it was four paragraphs of explanation standing between the
	 * user and the file picker. Asked for on 2026-09-27: the first time and
	 * not after.
	 *
	 * Remembered in this browser rather than on the settings page, because it
	 * is not a preference and writing to Commons for having looked at a panel
	 * would be absurd. A new machine shows it once more, which is right: it is
	 * the first time HERE.
	 */
	var INTRO_SEEN_KEY = 'cbu-intro-seen';

	function introSeen() {
		try {
			return window.localStorage.getItem( INTRO_SEEN_KEY ) === '1';
		} catch ( e ) {
			// No storage, no memory. Showing it again beats throwing.
			return false;
		}
	}

	function rememberIntroSeen() {
		try {
			window.localStorage.setItem( INTRO_SEEN_KEY, '1' );
		} catch ( e ) {}
	}

	/* ---------------------------------------------------------- reporting */

	/**
	 * Machine-written text, made inert inside a <pre> block.
	 *
	 * The diagnostics are pasted into a wiki page, so an ampersand has to go
	 * first or the escapes below become text, and a tilde has to go at all: a
	 * run of three or more in a FILE NAME would be expanded into somebody's
	 * signature by the pre-save transform, which <pre> does not stop. Only
	 * <nowiki> stops it, and a nowiki inside a pre reads as what it is.
	 *
	 * @param {string} text
	 * @return {string}
	 */
	function escapeForPre( text ) {
		return String( text === undefined || text === null ? '' : text )
			.replace( /&/g, '&amp;' )
			.replace( /</g, '&lt;' )
			.replace( /~/g, '&#126;' );
	}

	/**
	 * The section heading, written from the report rather than asked for.
	 *
	 * One field is what a bug report should cost: "solamente necesitaria ser
	 * preenchido What happened?" (2026-09-25). The first line of what they
	 * wrote is what the thread is about, which is what a heading is for, and
	 * the characters a wiki reads as markup are taken out of it here rather
	 * than refused at the user.
	 *
	 * @param {string} body
	 * @return {string}
	 */
	function reportHeading( body ) {
		var first = String( body || '' ).trim().split( '\n' )[ 0 ]
			// A signature, and the spaces and dashes typed in front of it.
			// With section=new the heading is part of the saved text, so the
			// pre-save transform expands a run of three tildes or more there
			// as well. Found 2026-10-16 by trying a first line that ends in
			// four, the way any talk page message is signed. The thread
			// heading and its entry in the contents would carry the name and
			// a timestamp. Fewer than three are not a signature and stay.
			// Spaces and dashes are one class here. Written as spaces, then
			// dashes, then spaces again, the pattern backtracked so badly that
			// a first line holding three thousand spaces took fourteen seconds
			// in Node, and the tab would have sat frozen for as long.
			.replace( /[\s\-\u2013\u2014]*~{3,}/g, ' ' )
			.replace( /[[\]{}|=<>]/g, ' ' )
			.replace( /\s+/g, ' ' )
			.trim()
			.replace( /[.,;:]+$/, '' );
		// One sentence, when the first line holds more than one. A heading
		// that runs into a second is a heading nobody reads to the end of.
		var stop = first.indexOf( '. ' );
		if ( stop > 15 && stop < 80 ) {
			first = first.slice( 0, stop );
		}
		if ( first.length > 80 ) {
			var cut = first.slice( 0, 80 ),
				space = cut.lastIndexOf( ' ' );
			first = ( space > 40 ? cut.slice( 0, space ) : cut ) + '\u2026';
		}
		return first || 'Report from the batch upload tool';
	}

	/**
	 * Whether this body can be posted, and why not.
	 *
	 * Not an attempt to sanitise wikitext, which is a losing game and would
	 * also mangle somebody quoting a template on purpose. It refuses the
	 * shapes that swallow the rest of a page rather than merely looking wrong:
	 * an unclosed transclusion, an unclosed link, an unclosed table, and the
	 * comment or tag left open that reportUnclosed() finds.
	 *
	 * @param {string} text
	 * @return {string|null}
	 */
	function reportBodyProblem( text ) {
		var body = String( text || '' ).trim(),
			open;
		function count( needle ) {
			return body.split( needle ).length - 1;
		}
		if ( body.length < 10 ) {
			return 'Say a little more than that, so it can be acted on.';
		}
		if ( count( '{{' ) !== count( '}}' ) ) {
			return 'The {{ and }} do not match. An unclosed one swallows the ' +
				'rest of the page.';
		}
		if ( count( '[[' ) !== count( ']]' ) ) {
			return 'The [[ and ]] do not match.';
		}
		if ( /(^|\n)\{\|/.test( body ) && !/(^|\n)\|\}/.test( body ) ) {
			return 'There is a table that never closes with |}.';
		}
		// The tags in these messages are built from pieces for the reason the
		// comment markers are. This page is parsed as wikitext on Commons, and
		// a tag written out whole would pair with the ones around it.
		open = reportUnclosed( body );
		if ( open === 'comment' ) {
			return 'There is a ' + COMMENT_OPEN + ' that never closes with ' +
				COMMENT_CLOSE + '. Left open, it hides everything after it on ' +
				'the page, your signature included.';
		}
		if ( open === 'includeonly' ) {
			return 'There is an <' + 'includeonly> that never closes with <' +
				'/includeonly>. Left open, it hides everything after it on the ' +
				'page, your signature included.';
		}
		if ( open === 'pre' ) {
			return 'There is a <' + 'pre> that never closes with <' + '/pre>. ' +
				'Left open, it swallows the technical details sent after it.';
		}
		return null;
	}

	/**
	 * The comment or tag that the talk page would read on past the end of a
	 * report, or null.
	 *
	 * Found 2026-10-16 by trying a report that says the licence section came
	 * out as an opening comment marker and nothing after it. Nothing refused
	 * it, and MediaWiki runs an unclosed comment to the end of the page, so
	 * the post would show its first few words, without the details or the
	 * signature, and hide every thread added to the talk page after it. An
	 * includeonly tag left open does the same to a page that is read rather
	 * than transcluded. A pre tag left open is closed by the one this tool
	 * puts round the details, so the template that should fold them is shown
	 * as text and they are not folded.
	 *
	 * Read from the start, one construct after another, the way MediaWiki's
	 * preprocessor reads, so that a marker inside nowiki, inside a pre that
	 * closes or inside a comment that closes is only text and is not refused.
	 * A nowiki left open is only text too, since nothing this tool adds
	 * closes it. The names are matched in any case and may carry attributes,
	 * and a tag with a slash before its bracket holds nothing. Each case was
	 * checked against Commons with action=parse.
	 *
	 * @param {string} body The report, trimmed
	 * @return {string|null} 'comment', 'includeonly' or 'pre'
	 */
	function reportUnclosed( body ) {
		var i = body.indexOf( '<' ),
			tag, end, closing, close, past;
		while ( i !== -1 ) {
			// Fourteen characters hold the longer name and the two that may
			// end it.
			// The name can also be the last thing typed. The tool's own pre tag
			// follows the body, and its bracket would close this one.
			tag = /^<(pre|includeonly)(?:\s|\/?>|$)/i.exec( body.slice( i, i + 14 ) );
			if ( tag ) {
				// The first bracket after the name ends the tag, as it does in
				// MediaWiki. With none in the report, the bracket of the tag
				// this tool writes after it would end it instead.
				end = body.indexOf( '>', i + 1 + tag[ 1 ].length );
				if ( end === -1 ) {
					return tag[ 1 ].toLowerCase();
				}
				past = end + 1;
				if ( body.charAt( end - 1 ) !== '/' ) {
					closing = new RegExp( '<\\/' + tag[ 1 ] + '\\s*>', 'ig' );
					closing.lastIndex = past;
					close = closing.exec( body );
					if ( !close ) {
						return tag[ 1 ].toLowerCase();
					}
					past = close.index + close[ 0 ].length;
				}
			} else if ( body.slice( i, i + COMMENT_OPEN.length ) === COMMENT_OPEN &&
				body.indexOf( COMMENT_CLOSE, i + COMMENT_OPEN.length ) === -1 ) {
				// Only a closer after the opener closes it, and MediaWiki looks
				// for one from the end of the opener, so a bracket straight
				// after the opener closes nothing either.
				return 'comment';
			} else {
				// A comment that closes, nowiki and its siblings, or a bracket
				// that opens nothing.
				past = skipExtensionTag( body, i );
			}
			i = body.indexOf( '<', past === -1 ? i + 1 : past );
		}
		return null;
	}

	/**
	 * The exact wikitext a report will post.
	 *
	 * Pure, and separate from the sending, so that what a test reads and what
	 * Commons receives are one string rather than two renderings of one idea.
	 *
	 * The technical blocks all travel, and they travel FOLDED. Two checkboxes
	 * asking whether to attach them were two questions asked of somebody who
	 * came here to say that something broke, and the answer that helps is
	 * always yes; what they must not do is bury the sentence they wrote under
	 * forty lines of log, which is what {{Hidden begin}} is for.
	 *
	 * @param {string} body What the user wrote
	 * @param {string[]} [details] Blocks of diagnostics, in the order they read
	 * @return {string}
	 */
	function buildReportWikitext( body, details ) {
		var out = String( body || '' ).trim(),
			blocks = ( details || [] ).filter( function ( block ) {
				return block && String( block ).trim();
			} );
		if ( blocks.length ) {
			out += '\n\n{{Hidden begin|title=Technical details}}\n<pre>' +
				blocks.map( escapeForPre ).join( '\n\n' ) +
				'</pre>\n{{Hidden end}}';
		}
		// Their signature, not the tool's. The tilde run is turned into one by
		// the deploy script, because MediaWiki would otherwise sign THIS PAGE
		// with it when the script is saved.
		return out + '\n\n~~~~';
	}

	/** Bytes, not characters: MediaWiki's title limit is 240 BYTES. */
	function utf8Length( text ) {
		var s = String( text || '' ),
			bytes = 0,
			i, code;
		for ( i = 0; i < s.length; i++ ) {
			code = s.charCodeAt( i );
			if ( code < 0x80 ) {
				bytes += 1;
			} else if ( code < 0x800 ) {
				bytes += 2;
			} else if ( code >= 0xD800 && code <= 0xDBFF ) {
				bytes += 4;                  // surrogate pair, counted once
				i++;
			} else {
				bytes += 3;
			}
		}
		return bytes;
	}

	/*
	 * The file types MediaWiki refuses wherever they stand in a name, which is
	 * its default $wgProhibitedFileExtensions with the txt and mht that the
	 * Wikimedia configuration adds. Siteinfo lists only the types a wiki
	 * accepts, so these are written out here. Asked of Commons on 2026-10-17,
	 * the seventeen files there with .xml inside their names were all uploaded
	 * in 2021 or earlier, before xml joined the list, so they are no sign
	 * that it is not enforced.
	 */
	var PROHIBITED_EXTENSIONS = [ 'html', 'htm', 'js', 'jsb', 'mhtml', 'mht',
		'xhtml', 'xht', 'php', 'phtml', 'php3', 'php4', 'php5', 'phps', 'phar',
		'shtml', 'jhtml', 'pl', 'py', 'cgi', 'exe', 'scr', 'dll', 'msi', 'vbs',
		'bat', 'com', 'pif', 'cmd', 'vxd', 'cpl', 'xml', 'txt' ];

	/**
	 * Why Commons would refuse this destination name, or null if it would not.
	 *
	 * These are the rules MediaWiki applies in Title::newFromText and
	 * UploadBase, reproduced here because finding out from the server costs a
	 * whole transfer. Percent escapes and HTML entities are the ones that bite
	 * in practice: a file saved by a browser or a NAS carries them.
	 *
	 * @param {string} name Destination name, with extension
	 * @param {string[]} [allowed] Extensions the wiki accepts
	 * @return {string|null}
	 */
	function titleProblem( name, allowed ) {
		var value = String( name || '' ).trim();
		if ( !value ) {
			return 'This file needs a name.';
		}
		if ( /%[0-9A-Fa-f]{2}/.test( value ) ) {
			return 'MediaWiki rejects percent escapes in a title (%20 and the like). ' +
				'Replace them with the characters they stand for.';
		}
		if ( /&(#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z0-9\u0080-\uFFFF]+);/.test( value ) ) {
			// Not "rejects", which is false for half of them and was measured
			// as false on 2026-09-20. MediaWiki DECODES an entity that leaves
			// a legal character behind, so "Tom &amp; Jerry poster.jpg" is
			// accepted and published as "Tom & Jerry poster.jpg", a different
			// name from the one typed. One that decodes to another entity,
			// "Caf&amp;eacute;", really is refused. Both are worth stopping
			// and neither is worth lying about.
			return 'HTML entities do not belong in a file name. Commons ' +
				'either refuses the title or publishes it under a different ' +
				'one, so type the characters themselves.';
		}
		// The set MediaWiki calls illegal in $wgLegalTitleChars. sanitizeTitle()
		// takes these out of a name as it is typed, which is why they had not
		// been seen here; that leaves this the only check standing between a
		// name that arrived some other way and an illegal-filename error after
		// the whole file has been transferred.
		if ( /[#<>[\]|{}]/.test( value ) ) {
			return 'A title cannot contain # < > [ ] | { or }, so Commons ' +
				'would refuse this name.';
		}
		if ( /(^|\/)\.\.?(\/|$)/.test( value ) ) {
			return 'A title cannot have . or .. as a step in it.';
		}
		if ( value.charAt( 0 ) === ':' ) {
			return 'A title cannot begin with a colon.';
		}
		if ( value.indexOf( '~~~' ) !== -1 ) {
			return 'A title cannot contain three tildes.';
		}
		// eslint-disable-next-line no-control-regex
		if ( /[\u0000-\u001F\u007F]/.test( value ) ) {
			return 'The name contains control characters.';
		}
		if ( utf8Length( value ) > 240 ) {
			return 'The name is longer than MediaWiki allows (240 bytes); ' +
				'accented and non-Latin letters count as two or three each.';
		}
		var dot = value.lastIndexOf( '.' ),
			base = dot > 0 ? value.slice( 0, dot ) : '',
			ext = dot >= 0 ? value.slice( dot + 1 ).toLowerCase() : '';
		if ( dot <= 0 || !ext ) {
			return dot === 0 ? 'The name is only an extension.' :
				'The name needs a file extension.';
		}
		if ( !base.replace( /[\s_]/g, '' ) ) {
			return 'The name is only an extension.';
		}
		if ( allowed && allowed.length && allowed.indexOf( ext ) === -1 ) {
			return 'Commons does not accept .' + ext + ' files. It takes ' +
				allowed.slice().sort().join( ', ' ) + '.';
		}
		// Every part that follows a dot, not only the last. UploadBase cuts
		// the name at each dot and refuses it when any part after the first is
		// a type it bans. Found 2026-10-16. "Logo of Booking.com.svg" passed
		// here, so it was sent ahead of time and refused, then sent again at
		// Publish and refused again, and the name was never marked. A part is
		// compared whole, in lower case and untrimmed, the way MediaWiki
		// compares it, so "Booking.com .jpg", which Commons accepts and is how
		// the files there with such names were uploaded, still passes. The
		// last part is the extension, which the accepted types cover above,
		// and the banned ones are checked whether or not those are known.
		var parts = normalisedTitle( value ).split( '.' ),
			banned = [],
			dots = 0,
			better = parts[ 0 ];
		parts.slice( 1 ).forEach( function ( part, k ) {
			var type = part.toLowerCase(),
				refused = k < parts.length - 2 &&
					PROHIBITED_EXTENSIONS.indexOf( type ) !== -1;
			if ( refused ) {
				dots++;
				if ( banned.indexOf( type ) === -1 ) {
					banned.push( type );
				}
			}
			better += ( refused ? ' ' : '.' ) + part;
		} );
		if ( banned.length ) {
			return 'MediaWiki reads every part of a name that follows a dot as a ' +
				'file type, and it refuses .' + banned.join( ' and .' ) +
				' anywhere in a name, so Commons would refuse this one. Write ' +
				( dots === 1 ? 'that dot as a space or a hyphen' :
					'those dots as spaces or hyphens' ) +
				', as in "' + better + '".';
		}
		return null;
	}

	/*
	 * The escape hatch. Everything above builds a page from fields, which covers
	 * the ordinary case and nothing else; a file that needs {{Artwork}} with
	 * fifteen parameters, or an odd permission block, needs the page itself.
	 * When a job carries raw wikitext it IS the page, and the fields stop
	 * driving it, said plainly in the interface, because a form that silently
	 * does nothing is worse than no form.
	 */
	function buildWikitext( job ) {
		if ( job.meta && typeof job.meta.raw === 'string' && job.meta.raw.trim() ) {
			return job.meta.raw;
		}
		return buildWikitextFromFields( job );
	}

	/**
	 * What a file's page says its source is.
	 *
	 * An empty Source box was published as own work whatever the licence. A
	 * scan of a painting a century old, with its public domain tag and its
	 * painter as the author, went out saying it was the uploader's own work,
	 * and the batch check called it ready. Found 2026-10-16. The own work tag
	 * stands in for an empty box only beside the self template, which says
	 * the same thing. With any other licence the page says what the box says,
	 * and the row and the batch check say so when that is nothing.
	 *
	 * A template the form does not know gets nothing made up for it, see
	 * buildWikitextFromFields().
	 *
	 * @param {Object} meta
	 * @param {Object} spec What templateSpec() says about the file's template
	 * @return {string} not yet escaped
	 */
	function publishedSource( meta, spec ) {
		var typed = String( ( meta && meta.source ) || '' );
		if ( typed.trim() || spec.custom ) {
			return typed;
		}
		return /^\s*\{\{\s*self\s*\|/i.test( licenseWikitext( meta ) ) ?
			'{' + '{own}}' : '';
	}

	/**
	 * Whether a file would be published saying nothing about where it is from.
	 *
	 * Only for a template the form knows and that has a source parameter at
	 * all, and never for a page written by hand, which says whatever it says.
	 * The own work tag fills an empty box beside a self licence, so this is
	 * always a licence that is not for the uploader's own work.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function sourceMissing( job ) {
		var spec = templateSpec( templateFor( job ) );
		return !( job.meta.raw || '' ).trim() && !spec.custom &&
			!!( spec.map || {} ).source && !publishedSource( job.meta, spec ).trim();
	}

	function buildWikitextFromFields( job ) {
		var m = job.meta,
			lines = [];
		var name = templateFor( job ),
			spec = templateSpec( name ),
			field = spec.map,
			params = m.params || {},
			written = {};
		function put( param, value ) {
			written[ String( param ).toLowerCase() ] = true;
			lines.push( '|' + param + '=' + value );
		}
		lines.push( '=={{int:filedesc}}==' );
		lines.push( '{{' + name );
		// A template the form does not know is written back as it was read: an
		// empty one of these is left out entirely, because inventing
		// |source={{own}} for a template that may have no source parameter
		// would put a red parameter on the file page.
		[
			// Nothing to say is written as an empty parameter, which is how a
			// Commons file page says it. Wrapping nothing in {{en|1=}} put an
			// empty English description on a page that never had one, which is
			// what came back when a page with no |description= at all was read
			// into the fields and written out again.
			[ field.description, hasDescription( m ) ? descriptionWikitext( m ) : '' ],
			[ field.date, escapeTemplateValue( m.date || '' ) ],
			[ field.source, escapeTemplateValue( publishedSource( m, spec ) ) ],
			[ field.author, escapeTemplateValue( m.author || '' ) ]
		].forEach( function ( pair ) {
			// A template from the settings page may name no parameter for a
			// field, and then that field is not on its page at all.
			if ( !pair[ 0 ] ) {
				return;
			}
			if ( !spec.custom || pair[ 1 ] !== '' ) {
				put( pair[ 0 ], pair[ 1 ] );
			}
		} );
		// Every other parameter this file carries, in the order it was read or
		// added. This is what lets a template the form has never heard of come
		// back out of the fields exactly as it went in.
		Object.keys( params ).forEach( function ( param ) {
			if ( !written[ param.toLowerCase() ] ) {
				put( param, escapeTemplateValue( params[ param ] ) );
			}
		} );
		// The listed templates keep offering their own extra parameters even
		// when empty: an empty |permission= is how a Commons file page is
		// normally written, and removing it would rewrite every page this tool
		// has ever produced.
		spec.tail.forEach( function ( param ) {
			if ( !written[ param.toLowerCase() ] ) {
				put( param, '' );
			}
		} );
		lines.push( '}}' );
		// {{Location}} in decimal degrees takes two parameters. A single
		// parameter is only valid in the degrees-minutes-seconds symbol form,
		// so "{{Location|8.1 -63.5}}" rendered a template error on the file
		// page. Anything that is not a clean pair is dropped rather than
		// published broken.
		var at = jobCoords( job ),
			asWritten = keptLocation( m, at );
		if ( asWritten ) {
			lines.push( asWritten );
		} else if ( at ) {
			lines.push( '{{Location|' + at.lat + '|' + at.lon + '}}' );
		}
		lines.push( '' );
		lines.push( '=={{int:license-header}}==' );
		lines.push( licenseWikitext( m ) );
		if ( m.extra ) {
			lines.push( '' );
			lines.push( m.extra );
		}
		lines.push( '' );
		// Not assumed to be a list. A job stored while a preset said
		// "categories" with a single name, and not a list of them, holds that
		// name as it was written, and this threw on it, so its row would not
		// open and Publish stopped it with an error.
		categoryList( m.categories ).forEach( function ( cat ) {
			lines.push( '[[Category:' + cat + ']]' );
		} );
		return lines.join( '\n' );
	}


	/*
	 * Reading a page back into the fields.
	 *
	 * The code tab used to be a one-way door. Whatever was typed there was the
	 * page, and coming back to the fields threw it away. That is wrong in both
	 * directions, a page pasted in from another file, or a parameter added by
	 * hand, is exactly the kind of thing the fields should then be able to
	 * carry on editing. So the page is parsed instead of discarded, and nothing
	 * about which template or which parameters is decided in advance. Whatever
	 * the page says the template is, that is the template, and every parameter
	 * it carries becomes a field.
	 */

	/**
	 * Split a template's inner text at the pipes that separate its parameters.
	 *
	 * A pipe inside a nested template or a link belongs to that template or
	 * link, which is the same rule escapeTemplateValue writes by.
	 *
	 * @param {string} inner Text between the braces
	 * @return {string[]} the name, then one entry per parameter
	 */
	/*
	 * Extension tags are opaque to the preprocessor, and have to be here too.
	 *
	 * MediaWiki turns <gallery>, <nowiki> and their siblings into single nodes
	 * BEFORE it splits a template's parameters, so a pipe inside one of them
	 * separates nothing. Counting them as separators shredded a gallery in a
	 * description into positional parameters named 1 and 2, double wrapped the
	 * description around what was left, and reported nothing lost.
	 */
	var EXT_TAGS = 'gallery|nowiki|pre|poem|ref|references|score|syntaxhighlight' +
		'|source|math|chem|ce|timeline|mapframe|maplink|graph|imagemap|inputbox' +
		'|charinsert|templatestyles|hiero|categorytree';

	/*
	 * An HTML comment is opaque too, and MediaWiki drops it before it splits
	 * anything. Found 2026-10-16 on File:Sulzdorf adL Fachwerkhaus 8287461.jpg,
	 * whose description block carries a second description, commented out.
	 * The pipe inside the comment was read as a separator, so the disabled
	 * description replaced the real one and went out with the end of the
	 * comment glued to it, and nothing was reported lost. One left unclosed
	 * runs to the end of the text, as it does in MediaWiki.
	 *
	 * The two markers are built from pieces because this file is parsed as
	 * wikitext on Commons, and an opening marker written out whole would hide
	 * everything after it.
	 */
	var COMMENT_OPEN = '<!' + '--',
		COMMENT_CLOSE = '--' + '>';

	/*
	 * The tags whose content MediaWiki keeps as text, so a category link
	 * written inside one categorises nothing. Asked of Commons on 2026-10-23
	 * with action=parse. A link inside ref, references or poem does
	 * categorise the page, and so does one in a gallery caption or after a
	 * nowiki left unclosed, so those are read like the rest of the page.
	 */
	var LITERAL_TAG = new RegExp( '^<(nowiki|pre|syntaxhighlight|source|math|chem|ce' +
		'|score|timeline|graph|mapframe|maplink|templatestyles|inputbox|charinsert' +
		'|hiero|categorytree)\\b', 'i' );

	/**
	 * If an extension tag or a comment opens at `i`, where the text after it
	 * resumes.
	 *
	 * @param {string} s
	 * @param {number} i Index of a "<"
	 * @return {number} The index just past the tag or comment, or -1 if
	 *  neither opens here
	 */
	function skipExtensionTag( s, i ) {
		if ( s.slice( i, i + COMMENT_OPEN.length ) === COMMENT_OPEN ) {
			var end = s.indexOf( COMMENT_CLOSE, i + COMMENT_OPEN.length );
			return end === -1 ? s.length : end + COMMENT_CLOSE.length;
		}
		var open = new RegExp( '^<(' + EXT_TAGS + ')\\b[^>]*?(/?)>', 'i' ).exec(
			s.slice( i, i + 200 ) );
		if ( !open ) {
			return -1;
		}
		if ( open[ 2 ] === '/' ) {
			// A self closing tag has nothing inside it. Not written out here:
			// MediaWiki parses this page too, comments included, and a literal
			// self closing reference tag put the script into
			// Category:Pages with reference errors.
			return i + open[ 0 ].length;
		}
		// Looked for in the text itself, not in a lower cased copy of it. The
		// Turkish capital I with a dot lowers to two characters, so each one
		// before the tag moved the end one place too far. Found 2026-10-16
		// with a Turkish description holding a reference. The brace closing
		// the description was skipped with the tag, and the date, source and
		// author were read as part of the description. MediaWiki allows
		// space before the closing bracket too.
		var closing = new RegExp( '</' + open[ 1 ] + '\\s*>', 'ig' );
		closing.lastIndex = i + open[ 0 ].length;
		var close = closing.exec( s );
		// An unclosed tag is plain text. MediaWiki keeps the opening tag as
		// it is and goes on reading straight after it, so a pipe or a pair of
		// braces further on still counts. Only a comment runs to the end.
		// Checked against Commons on 2026-10-16, where an unclosed reference
		// or gallery inside a template call leaves the call intact. This used
		// to run the tag to the end of the text, which swallowed the date,
		// source and author of a description block holding a reference
		// somebody forgot to close.
		return close ? close.index + close[ 0 ].length : i + open[ 0 ].length;
	}

	/**
	 * Run a change over the text outside its comments, finding the comments
	 * the way MediaWiki finds them.
	 *
	 * A pattern for a comment cannot tell one from a comment marker written
	 * inside nowiki, which is only text. Found 2026-10-16 on
	 * File:DEU Senheim COA.svg, one of over a thousand coats of arms whose
	 * blazon carries that marker inside a nowiki tag as a placeholder. Taken
	 * for a comment left open, it hid every category after it, and the page
	 * came back from the code tab, or went out to every file of a copy, with
	 * no categories at all.
	 *
	 * @param {string} text
	 * @param {Function} change Takes and returns a piece of the text that is
	 *  outside every comment
	 * @param {boolean} [drop] Leave the comments out instead of keeping them
	 * @param {boolean} [literal] Keep as it is, as well, what a tag holds whose
	 *  content MediaWiki keeps as text, see LITERAL_TAG
	 * @return {string}
	 */
	function outsideComments( text, change, drop, literal ) {
		var s = String( text === undefined || text === null ? '' : text ),
			out = '',
			from = 0,
			i = s.indexOf( '<' );
		while ( i !== -1 ) {
			var past = skipExtensionTag( s, i );
			if ( past === -1 ) {
				i = s.indexOf( '<', i + 1 );
				continue;
			}
			if ( s.slice( i, i + COMMENT_OPEN.length ) === COMMENT_OPEN ) {
				out += change( s.slice( from, i ) ) + ( drop ? '' : s.slice( i, past ) );
				from = past;
			} else if ( literal && LITERAL_TAG.test( s.slice( i, past ) ) ) {
				out += change( s.slice( from, i ) ) + s.slice( i, past );
				from = past;
			} else if ( !LITERAL_TAG.test( s.slice( i, past ) ) &&
				past > s.indexOf( '>', i ) + 1 ) {
				// A ref, a poem, a gallery or another tag whose content is
				// wikitext is read inside the same way, comments and all. Found
				// in review on 2026-10-24. A category commented out inside a ref
				// or a gallery caption was passed over with the tag, so going
				// back to the fields read it as a live one, published it, and
				// cut it out of the comment that switched it off. A comment left
				// open inside runs to the end of the tag and no further, since
				// MediaWiki parses what the tag holds on its own.
				//
				// A gallery is read a line at a time, as MediaWiki reads it,
				// each caption parsed on its own, so a comment opened on a line
				// ends with that line. Found in review on 2026-10-25 and asked of
				// Commons with action=parse. A category on a gallery line below
				// one that opened a comment, or below a line holding nothing but
				// the opening marker, which is how lines of a gallery are usually
				// switched off, is live on Commons, and it was read as commented
				// out, so it was missing from the Categories field and from what
				// is built from it. A comment over several lines of a ref or a
				// poem does hide what it holds, so those are still read whole.
				var inside = s.indexOf( '>', i ) + 1,
					closing = s.lastIndexOf( '</', past - 1 ),
					held = s.slice( inside, closing ),
					lines = s.slice( i + 1, i + 8 ).toLowerCase() === 'gallery' ?
						held.split( '\n' ) : [ held ];
				out += change( s.slice( from, inside ) ) + lines.map( function ( line ) {
					return outsideComments( line, change, drop, literal );
				} ).join( '\n' );
				from = closing;
			}
			i = s.indexOf( '<', past );
		}
		return out + change( s.slice( from ) );
	}

	/** The text with its comments taken out, see outsideComments(). */
	function withoutComments( text ) {
		return outsideComments( text, function ( part ) {
			return part;
		}, true );
	}

	function splitTemplateParts( inner ) {
		var s = String( inner || '' ),
			parts = [],
			current = '',
			depth = 0,
			i = 0;
		while ( i < s.length ) {
			var two = s.slice( i, i + 2 );
			if ( s.charAt( i ) === '<' ) {
				var past = skipExtensionTag( s, i );
				if ( past !== -1 ) {
					current += s.slice( i, past );
					i = past;
					continue;
				}
			}
			if ( two === '{{' || two === '[[' ) {
				depth++;
				current += two;
				i += 2;
				continue;
			}
			if ( two === '}}' || two === ']]' ) {
				depth = Math.max( 0, depth - 1 );
				current += two;
				i += 2;
				continue;
			}
			if ( s.charAt( i ) === '|' && depth === 0 ) {
				parts.push( current );
				current = '';
				i++;
				continue;
			}
			current += s.charAt( i );
			i++;
		}
		parts.push( current );
		return parts;
	}

	/**
	 * Every template at the top level of a page, in the order written.
	 *
	 * Only the top level: {{en|1=…}} inside a description parameter is part of
	 * that parameter, not a template of the page.
	 *
	 * @param {string} text
	 * @return {Object[]} { whole, name, parts, start, end }
	 */
	function topLevelTemplates( text ) {
		var s = String( text || '' ),
			out = [],
			depth = 0,
			link = 0,
			start = -1,
			i = 0;
		while ( i < s.length ) {
			var two = s.slice( i, i + 2 );
			// Braces inside <nowiki> or a gallery caption are not a template.
			// Inside a template as much as between them, which is how the
			// reader and the escaper already skip them. Found 2026-10-16 on
			// File:Perceptron-unit.svg, whose description ends a formula in a
			// math tag with two closing braces. Counted, they closed the
			// description block early, and its date, source and author were
			// never read. A comment is skipped the same way.
			if ( s.charAt( i ) === '<' ) {
				var past = skipExtensionTag( s, i );
				if ( past !== -1 ) {
					i = past;
					continue;
				}
			}
			if ( two === '[[' && depth === 0 ) {
				link++;
				i += 2;
				continue;
			}
			if ( two === ']]' && depth === 0 ) {
				link = Math.max( 0, link - 1 );
				i += 2;
				continue;
			}
			if ( two === '{{' ) {
				if ( depth === 0 ) {
					start = i;
				}
				depth++;
				i += 2;
				continue;
			}
			if ( two === '}}' ) {
				depth = Math.max( 0, depth - 1 );
				i += 2;
				if ( depth === 0 && start >= 0 ) {
					var parts = splitTemplateParts( s.slice( start + 2, i - 2 ) );
					out.push( {
						whole: s.slice( start, i ),
						// Without its comments, as MediaWiki reads the name.
						// Found 2026-10-16 on File:AR reagieren.png, which
						// comments out a parameter just after the name of its
						// description block. The comment became part of the
						// name, and the page went out naming a template that
						// does not exist.
						name: withoutComments( parts[ 0 ] ).trim(),
						parts: parts.slice( 1 ),
						start: start,
						end: i
					} );
					start = -1;
				}
				continue;
			}
			i++;
		}
		return out;
	}

	/**
	 * The parameters of a template, named or positional, in written order.
	 *
	 * A parameter with no "=" is positional and MediaWiki numbers it, so it is
	 * given the number it would have. That way it can be written back as
	 * "|1=value", which renders identically and survives further editing.
	 *
	 * @param {string[]} parts As returned by splitTemplateParts, without the name
	 * @return {Object[]} { name, value, positional }
	 */
	function templateParams( parts ) {
		var out = [],
			positional = 0;
		( parts || [] ).forEach( function ( part ) {
			var depth = 0,
				eq = -1,
				i = 0;
			while ( i < part.length ) {
				var two = part.slice( i, i + 2 );
				// An equals sign inside a comment or a tag names nothing, any
				// more than a pipe there separates anything. Found 2026-10-16
				// on File:Ase o fuku onna2.jpg, whose English description cites
				// a link with an equals sign in it. The text before that sign
				// was taken for the name of a parameter, and four languages
				// were read as one block of text.
				if ( part.charAt( i ) === '<' ) {
					var past = skipExtensionTag( part, i );
					if ( past !== -1 ) {
						i = past;
						continue;
					}
				}
				if ( two === '{{' || two === '[[' ) {
					depth++;
					i += 2;
					continue;
				}
				if ( two === '}}' || two === ']]' ) {
					depth = Math.max( 0, depth - 1 );
					i += 2;
					continue;
				}
				if ( part.charAt( i ) === '=' && depth === 0 ) {
					eq = i;
					break;
				}
				i++;
			}
			if ( eq === -1 ) {
				positional++;
				out.push( { name: String( positional ), value: part.trim(),
					positional: true } );
			} else {
				out.push( { name: part.slice( 0, eq ).trim(),
					value: part.slice( eq + 1 ).trim(), positional: false } );
			}
		} );
		return out;
	}

	/**
	 * Undo what escapeTemplateValue did on the way out, and nothing more.
	 *
	 * The value is walked exactly as escapeTemplateValue walks it, so only an
	 * escaped pipe at the top level, outside every link, template and
	 * extension tag, becomes a pipe again. Turning back every escaped pipe was
	 * not the inverse of the escape, because the escape never touches a pipe
	 * inside a template. Found 2026-10-16 on a video2commons page whose source
	 * was the From YouTube template with an escaped pipe in the video title.
	 * It came back as a real pipe, went out as one, and the second unnamed
	 * parameter it made replaced the video ID, so the source linked to a
	 * video called 08/01/2020.
	 *
	 * @param {string} text
	 * @return {string}
	 */
	function unescapeTemplateValue( text ) {
		var out = '',
			depth = 0,
			i = 0,
			entity = '&#124;',
			value = String( text === undefined || text === null ? '' : text );
		while ( i < value.length ) {
			var two = value.slice( i, i + 2 );
			if ( value.charAt( i ) === '<' ) {
				var past = skipExtensionTag( value, i );
				if ( past !== -1 ) {
					out += value.slice( i, past );
					i = past;
					continue;
				}
			}
			if ( two === '[[' || two === '{' + '{' ) {
				depth++;
				out += two;
				i += 2;
				continue;
			}
			if ( two === ']]' || two === '}}' ) {
				depth = Math.max( 0, depth - 1 );
				out += two;
				i += 2;
				continue;
			}
			if ( depth === 0 && value.slice( i, i + entity.length ) === entity ) {
				out += '|';
				i += entity.length;
				continue;
			}
			out += value.charAt( i );
			i++;
		}
		return out;
	}

	/**
	 * Read a description parameter back into one text per language.
	 *
	 * "{{es|1=Río}}{{en|1=River}}" is the list the editor shows. Anything else,
	 * a single {{Multilingual description}}, plain text, a mix, is one entry
	 * kept exactly as written, which is what descriptionWikitext will publish
	 * back unchanged.
	 *
	 * @param {string} value
	 * @return {Object[]} { lang, text }; lang is '' when the text speaks for itself
	 */
	function descriptionsFromWikitext( value ) {
		var text = String( value || '' ).trim();
		if ( !text ) {
			return [];
		}
		var list = topLevelTemplates( text ),
			out = [],
			covered = 0,
			plain = !list.length;
		list.forEach( function ( t ) {
			// Whitespace between them is nothing. A file page written by hand
			// puts each language on its own line, and that is still a list.
			if ( text.slice( covered, t.start ).trim() !== '' ) {
				plain = true;                // real text between the templates
			}
			covered = t.end;
			var params = templateParams( t.parts );
			if ( !/^[a-z]{2,3}(-[a-z0-9-]+)*$/i.test( t.name ) ||
				params.length !== 1 || params[ 0 ].name !== '1' ) {
				plain = true;
				return;
			}
			out.push( { lang: t.name.toLowerCase(),
				text: unescapeTemplateValue( params[ 0 ].value ) } );
		} );
		if ( plain || text.slice( covered ).trim() !== '' || !out.length ) {
			// As written, escaped pipes and all. descriptionWikitext publishes
			// this entry without escaping anything, so a pipe turned back here
			// went out as a real one and cut the description in two. Found
			// 2026-10-16 on video2commons pages, whose plain descriptions carry
			// the escaped pipe of a YouTube title. The file page showed the
			// title up to the pipe, and the rest became an unnamed parameter
			// that nothing displays.
			return [ { lang: '', text: text } ];
		}
		return out;
	}

	/**
	 * Whether this is a template at all, rather than a magic word.
	 *
	 * "{{int:filedesc}}" is how the section headings of a Commons file page are
	 * written. It looks like a template to a brace-counting parser and is not
	 * one, and mistaking it for the licence was exactly the kind of bug that
	 * makes a round trip untrustworthy.
	 *
	 * @param {Object} t
	 * @return {boolean}
	 */
	function isRealTemplate( t ) {
		return !/^(int|msg|msgnw|raw|subst|safesubst|ns|#[a-z]+)\s*:/i.test( t.name );
	}

	/** The {{Location}} among these templates, if one of them is a usable one. */
	/**
	 * The coordinates a {{Location}} carries, in decimal degrees.
	 *
	 * The template takes TWO shapes and they cannot be told apart by counting.
	 * Decimal is "48.8582|2.2945". Degrees, minutes and seconds is
	 * "48|51|29.6|N|2|17|40.2|E", and the six parameter form leaves the
	 * seconds out. Reading the first two numbers of the second shape gave
	 * latitude 48, longitude 51, which is Notre Dame published in Kazakhstan,
	 * nineteen hundred kilometres away, with nothing reported as lost.
	 *
	 * @param {Object[]} params The positional parameters, in order
	 * @return {string|null} "lat lon", or null when it is neither shape
	 */
	function locationFromParams( params ) {
		var values = ( params || [] ).map( function ( p ) {
			return String( p.value ).trim();
		} );
		function dms( deg, min, sec, hemi ) {
			if ( !isFinite( deg ) || !isFinite( min ) || !isFinite( sec ) ) {
				return null;
			}
			var value = Math.abs( Number( deg ) ) + Number( min ) / 60 +
					Number( sec ) / 3600,
				sign = /^[SW]$/i.test( hemi ) ? -1 : 1;
			// Six decimals is about a tenth of a metre, which is finer than
			// any camera reports and finer than the template's own form.
			return Math.round( value * sign * 1000000 ) / 1000000;
		}
		// The hemisphere letters are what say which shape this is.
		if ( values.length >= 8 && /^[NS]$/i.test( values[ 3 ] ) &&
			/^[EW]$/i.test( values[ 7 ] ) ) {
			var lat8 = dms( values[ 0 ], values[ 1 ], values[ 2 ], values[ 3 ] ),
				lon8 = dms( values[ 4 ], values[ 5 ], values[ 6 ], values[ 7 ] );
			return lat8 === null || lon8 === null ? null : lat8 + ' ' + lon8;
		}
		if ( values.length >= 6 && /^[NS]$/i.test( values[ 2 ] ) &&
			/^[EW]$/i.test( values[ 5 ] ) ) {
			var lat6 = dms( values[ 0 ], values[ 1 ], 0, values[ 2 ] ),
				lon6 = dms( values[ 3 ], values[ 4 ], 0, values[ 5 ] );
			return lat6 === null || lon6 === null ? null : lat6 + ' ' + lon6;
		}
		if ( values.length >= 2 && values[ 0 ] !== '' && values[ 1 ] !== '' &&
			isFinite( values[ 0 ] ) && isFinite( values[ 1 ] ) ) {
			return values[ 0 ] + ' ' + values[ 1 ];
		}
		return null;
	}

	/*
	 * Template:Location under every name Commons gives it, read off its
	 * redirects with the API on 2026-10-23.
	 *
	 * Found that day. Only Location and Location dec were read as the place
	 * a photograph was taken, and some twenty-five thousand file pages write
	 * it as Camera location. Such a page read as one with no coordinates.
	 * Copied from Commons with Location unticked, its point still went to
	 * every file of the batch as other information, next to each file's own,
	 * which put two camera positions on one page and a coordinates error from
	 * Commons. The code tab said the row's own location had been removed and
	 * emptied the field. Object location, the place of the thing shown, is
	 * another template and is deliberately not here.
	 */
	var LOCATION_NAMES = [ 'location', 'location dec', 'location dms', 'camera location',
		'camera location dec', 'koordynaty' ];

	/**
	 * Whether a template is Template:Location, under any of its names.
	 *
	 * Without regard to case, as before, and with an underscore read as the
	 * space MediaWiki reads it as. Asked by every place the reader tells a
	 * Location from the rest, so they cannot disagree about one.
	 *
	 * @param {string} name
	 * @return {boolean}
	 */
	function isLocationTemplate( name ) {
		return LOCATION_NAMES.indexOf( String( name || '' ).replace( /_/g, ' ' )
			.replace( /\s+/g, ' ' ).trim().toLowerCase() ) !== -1;
	}

	function locationTemplate( list ) {
		var found = null;
		( list || [] ).forEach( function ( t ) {
			if ( found || !isLocationTemplate( t.name ) ) {
				return;
			}
			// Numbered as MediaWiki numbers them. Found in review on
			// 2026-10-24. A parameter written as 1= is the first as much as one
			// with no name, and at least twenty-seven thousand file pages
			// write the template that way. Read as no coordinates at all, going
			// back to the fields said the row's location had been removed and
			// emptied the field, while the page went on carrying the template
			// as other information, and typing the point again put two on the
			// page. A name counts only when it is a plain number, so 01 is no
			// parameter of the template, and a number given twice takes the
			// later value, whichever way each was written. The template reads
			// nine at most, so a number of one digit is all there is to read.
			var slots = [],
				k;
			templateParams( t.parts ).forEach( function ( p ) {
				if ( /^[1-9]$/.test( p.name ) ) {
					slots[ Number( p.name ) - 1 ] = p;
				}
			} );
			for ( k = 0; k < slots.length; k++ ) {
				slots[ k ] = slots[ k ] || { value: '' };
			}
			var at = locationFromParams( slots );
			if ( at ) {
				found = { at: at, template: t };
			}
		} );
		return found;
	}

	/**
	 * The Location template a page was read with, while it still fits.
	 *
	 * It fits for as long as the Location field names the point it names.
	 * Decided here, as the page is written, rather than remembered by every
	 * way a location can change, so a heading can never be published against
	 * a point it was not taken at. A typed, copied or corrected location
	 * writes a fresh template instead, and an emptied one writes none. No
	 * copy or preset carries the kept one, because it is not in COPYABLE, so
	 * one file's heading cannot travel to a whole batch.
	 *
	 * @param {Object} meta
	 * @param {Object|null} at The point to publish, from jobCoords
	 * @return {string} the template as the page wrote it, or ''
	 */
	function keptLocation( meta, at ) {
		var kept = locationTemplate( topLevelTemplates( ( meta || {} ).locationAsWritten ) ),
			was = kept && jobCoords( { meta: { location: kept.at } } );
		return at && was && was.lat === at.lat && was.lon === at.lon ?
			kept.template.whole : '';
	}

	/**
	 * Which licence a block of templates is.
	 *
	 * One of the offered licences if it is exactly that, and the custom box
	 * otherwise, which is not a fallback so much as the honest answer. The
	 * custom box publishes what it holds, verbatim, so nothing is lost by not
	 * recognising it.
	 *
	 * @param {string} text The licence templates, as written
	 * @return {Object|null} { license, licenseCustom }
	 */
	function licenseFromWikitext( text ) {
		var value = String( text || '' ).trim();
		if ( !value ) {
			return null;
		}
		var match = null;
		licenseOptions().forEach( function ( option ) {
			if ( match || option.data === CUSTOM_LICENSE ) {
				return;
			}
			if ( ( '{{' + option.data + '}}' ).toLowerCase() === value.toLowerCase() ) {
				match = option.data;
			}
		} );
		return match ? { license: match, licenseCustom: '' } :
			{ license: CUSTOM_LICENSE, licenseCustom: value };
	}

	/**
	 * Read a whole file page into the metadata the fields edit.
	 *
	 * Which top-level template is the description one is not assumed from a
	 * list of names: it is the first one that carries a NAMED parameter, since
	 * that is what tells a description template apart from a licence tag. Its
	 * parameters are then matched against the four the form asks for by name,
	 * and every other parameter is carried as itself. So {{Artwork}} with
	 * fifteen parameters, or a template written yesterday, comes back into the
	 * fields with all fifteen and goes out again unchanged.
	 *
	 * @param {string} text
	 * @param {Object} [meta] The metadata as it stands, for the fields the page
	 *  cannot speak about (the language of a plain description)
	 * @return {Object} { meta: patch, read: string[], lost: string[] }
	 */
	function fieldsFromWikitext( text, meta ) {
		var source = String( text || '' ),
			patch = {},
			read = [],
			lost = [],
			list = topLevelTemplates( source ),
			info = null;

		/*
		 * Which template describes the FILE, out of everything on the page.
		 *
		 * "The first one with a named parameter" was too generous by half.
		 * Commons puts its maintenance banners at the top of a file page, and
		 * most of them carry a named parameter, so a page opening with
		 * {{Rename|reason=typo|1=New name.jpg}} handed the reason and the new
		 * name to the fields as if they were the description block, and the
		 * real description was never read at all. Measured on 2026-09-20.
		 *
		 * Two passes. A template that actually names a description parameter
		 * wins outright, whatever its own name is, which is what makes an
		 * unknown local template still work. Only if nothing does that is the
		 * old rule used, so a page with no description block at all reads as
		 * it did before.
		 */
		function describes( t ) {
			var core = coreParams( templateSpec( canonicalTemplate( t.name ) ) );
			return templateParams( t.parts ).some( function ( p ) {
				return !p.positional &&
					( core[ p.name.toLowerCase() ] === 'description' ||
						p.name.toLowerCase() === 'description' );
			} );
		}
		list.forEach( function ( t ) {
			if ( info || !isRealTemplate( t ) ||
				isLocationTemplate( t.name ) ) {
				return;
			}
			if ( describes( t ) ) {
				info = t;
			}
		} );
		list.forEach( function ( t ) {
			if ( info || !isRealTemplate( t ) ||
				isLocationTemplate( t.name ) ) {
				return;
			}
			var named = templateParams( t.parts ).some( function ( p ) {
				return !p.positional;
			} );
			if ( named || TEMPLATES[ canonicalTemplate( t.name ) ] ) {
				info = t;
			}
		} );

		if ( info ) {
			patch.template = canonicalTemplate( info.name );
			var spec = templateSpec( patch.template ),
				core = coreParams( spec ),
				params = {},
				given = templateParams( info.parts ),
				carried = {},
				emptied = [];
			read.push( 'the {{' + patch.template + '}} block' );
			// A field the block does not carry was taken out of the page, when
			// the fields held something the page would have carried. Found
			// 2026-10-23. Deleting the date line in the code tab, or the author,
			// the source or the description, put the old value back on the way
			// to the fields, because a line that is not there was never read,
			// and the notice said nothing about it. It is read as the line
			// written with nothing in it, which already emptied the field.
			given.forEach( function ( p ) {
				if ( core[ p.name.toLowerCase() ] ) {
					carried[ core[ p.name.toLowerCase() ] ] = true;
				}
			} );
			Object.keys( core ).forEach( function ( param ) {
				var field = core[ param ],
					had = field === 'description' ? hasDescription( meta || {} ) :
						String( ( meta || {} )[ field ] || '' ).trim() !== '';
				if ( had && !carried[ field ] ) {
					given.push( { name: param, value: '', positional: false } );
					emptied.push( param );
				}
			} );
			if ( emptied.length ) {
				read.push( 'no ' + emptied.join( ' or ' ) + ', so ' +
					( emptied.length === 1 ? 'that field was' : 'those fields were' ) +
					' emptied' );
			}
			given.forEach( function ( p ) {
				var field = core[ p.name.toLowerCase() ];
				// A categorisation written inside a field is taken out of it
				// before the field is read, because it is held in the category
				// list instead. A file page often carries one glued to the end
				// of its description block, and leaving it there wrote it
				// twice and made every further round trip add another:
				// measured over four hundred real file pages on 2026-09-20, 25
				// of them grew a category on every pass. It also stopped the
				// description reading as a list of languages at all, since the
				// stray link counted as text after the templates.
				p.value = withoutCategoryLinks( p.value );
				if ( field === 'description' ) {
					var written = descriptionsFromWikitext( p.value ),
						// ONE entry with no language is the reader saying it
						// could not read this as a list of languages, so it
						// has to be published exactly as written. Filling in a
						// language there threw that mark away, and the page
						// came back with its gallery wrapped in {{en|1=…}} and
						// its captions escaped to &#124;.
						verbatim = written.length === 1 && !written[ 0 ].lang;
					patch.descriptions = written.map( function ( item ) {
						return {
							lang: verbatim ? '' : ( item.lang ||
								String( ( meta || {} ).lang || 'en' ).toLowerCase() ),
							text: item.text
						};
					} );
					patch.description = ( patch.descriptions[ 0 ] || {} ).text || '';
					// An empty description says nothing about its language, so
					// the one the file already has stands. Found 2026-10-16. A
					// Spanish file with no description yet went to the code tab
					// and back, its language box came back as English, and the
					// Spanish typed next was published as English.
					patch.lang = ( patch.descriptions[ 0 ] || {} ).lang ||
						String( ( meta || {} ).lang || '' ).trim().toLowerCase() || 'en';
				} else if ( field ) {
					patch[ field ] = unescapeTemplateValue( p.value );
				} else if ( p.value !== '' ) {
					params[ p.name ] = unescapeTemplateValue( p.value );
				}
			} );
			patch.params = params;
			if ( Object.keys( params ).length ) {
				read.push( plural( Object.keys( params ).length, 'other parameter' ) );
			}
		} else {
			lost.push( 'no description template was found, so the description, ' +
				'date, source and author fields were left as they were' );
		}

		var others = list.filter( function ( t ) {
				return t !== info && isRealTemplate( t );
			} ),
			place = locationTemplate( others ),
			// The field's coordinates, when they are a pair the page could
			// have carried. Nothing else is ever written out, so nothing else
			// can have been deleted from it, and most pages have none at all.
			had = jobCoords( { meta: meta || {} } );
		if ( place ) {
			patch.location = place.at;
			// Kept whole, with its heading and region, for as long as the
			// field names the same point. Only the coordinates have a field,
			// and rebuilding the template from them alone dropped the rest
			// without a word. Found 2026-10-16 on six of twenty-four real
			// pages, among them a featured picture of the Palace of
			// Westminster taken with a heading of 265.
			patch.locationAsWritten = place.template.whole;
			read.push( 'the coordinates' );
		} else {
			// A page without them takes them out of the field too. Leaving the
			// field alone meant that deleting the line in the code tab, which
			// is how somebody keeps a home off a file page, put the line
			// straight back on the way out, and the notice said nothing about
			// it. A template kept from an earlier read goes as well, or typing
			// the same point again later would bring back a heading that was
			// deleted with it.
			patch.locationAsWritten = '';
			if ( had ) {
				patch.location = '';
				read.push( 'no usable coordinates, so the location ' +
					String( meta.location ).trim() + ' was removed' );
			}
		}

		// The licence is the run of templates that starts the licence SECTION
		// and ends at the first blank line, because that is how a file page is
		// written and how this tool writes one. A template further down,
		// {{Panorama}}, a source template, an assessment, is not a licence and
		// belongs to the free wikitext field, where it is published unchanged.
		//
		// Finding the heading matters on a page that already lives on Commons:
		// above the licence sit {{Assessments}}, {{Photo challenge winner}} and
		// friends, and reading the first run of templates after the description
		// made THOSE the licence. A template that IS a heading (=={{Assessment}}==)
		// is not a template of the page either.
		var licenceHeading = /^[ \t]*==+[^\n]*(?:int:license-header|licen[sc])[^\n]*==+[ \t]*$/im
				.exec( source ),
			licenceFrom = licenceHeading ?
				licenceHeading.index + licenceHeading[ 0 ].length : 0,
			headingLines = [];
		source.replace( /^[ \t]*==+[^\n]*==+[ \t]*$/gm, function ( all, at ) {
			headingLines.push( [ at, at + all.length ] );
			return all;
		} );
		function insideHeading( t ) {
			return headingLines.some( function ( span ) {
				return t.start >= span[ 0 ] && t.end <= span[ 1 ];
			} );
		}
		var rest = others.filter( function ( t ) {
				return t !== ( place && place.template ) && !insideHeading( t ) &&
					t.start >= licenceFrom;
			} ),
			run = [],
			previous = null;
		rest.forEach( function ( t ) {
			if ( previous !== null && /\n[ \t]*\n/.test( source.slice( previous, t.start ) ) ) {
				previous = -1;               // the run has ended
			}
			if ( previous !== -1 ) {
				run.push( t );
				previous = t.end;
			}
		} );
		var licence = licenseFromWikitext( run.map( function ( t ) {
			return t.whole;
		} ).join( '' ) );
		if ( licence ) {
			patch.license = licence.license;
			patch.licenseCustom = licence.licenseCustom;
			read.push( 'the licence' );
		} else {
			lost.push( 'there is no licence template on the page, so the licence ' +
				'field was left as it was' );
		}

		// A category inside a comment categorises nothing, so the list is read
		// from the page with its comments taken out. Found 2026-10-16 on
		// File:Geigerzähler2.jpg, which carries one switched off on purpose,
		// and copying from it put that category back on every file of the
		// batch. The comment itself stays in the page, link and all.
		//
		// Nor does one inside nowiki, pre and the other tags that keep their
		// content as text, which is how a description shows somebody the way
		// to write a category. Found in review on 2026-10-23. Copying from
		// such a page gave its example to every file of the batch as a real
		// category. The comments still go first, since MediaWiki takes them
		// out before it reads a link.
		var cats = [];
		outsideComments( withoutComments( source ), function ( part ) {
			return part.replace( /\[\[\s*Category\s*:\s*([^\]|]+)(?:\|[^\]]*)?\]\]/gi,
				function ( all, name ) {
					cats.push( name.trim() );
					return all;
				} );
		}, false, true );
		patch.categories = cats;
		if ( cats.length ) {
			read.push( plural( cats.length, 'category', 'categories' ) );
		}

		// Whatever is left once the templates, the categories and the two
		// section headings are taken out is free wikitext, and there is a field
		// for exactly that. Nothing on the page is thrown away.
		var consumed = run.concat( [ info, place && place.template ] ).filter( Boolean ),
			leftover = source;
		list.slice().reverse().forEach( function ( t ) {
			if ( consumed.indexOf( t ) !== -1 ) {
				leftover = leftover.slice( 0, t.start ) + leftover.slice( t.end );
			}
		} );
		leftover = outsideComments( leftover, function ( part ) {
			return part.replace( /\[\[\s*Category\s*:[^\]]*\]\]/gi, '' );
		}, false, true )
			.replace( /^\s*==+[^\n]*==+\s*$/gm, '' )
			.replace( /\n{3,}/g, '\n\n' )
			.trim();
		patch.extra = leftover;
		if ( leftover ) {
			read.push( 'the rest of the page, as other information' );
		}

		return { meta: patch, read: read, lost: lost };
	}

	/**
	 * A field value without the categorisations that were read out of it.
	 *
	 * "[[:Category:X]]" is left alone. The leading colon makes it a LINK to a
	 * category, which is ordinary prose and categorises nothing, so taking it
	 * out would change what the page says.
	 *
	 * So is one inside a comment, for the same reason. The category list does
	 * not read it either, so taking it out here would leave the comment empty
	 * and the link nowhere on the page. The same goes for one inside nowiki,
	 * pre or another tag that keeps its content as text (LITERAL_TAG).
	 *
	 * @param {string} text
	 * @return {string}
	 */
	function withoutCategoryLinks( text ) {
		return outsideComments( text, function ( part ) {
			return part.replace( /\[\[\s*Category\s*:[^\]]*\]\]/gi, function ( all ) {
				return /\[\[\s*:/.test( all ) ? all : '';
			} );
		}, false, true )
			.replace( /[ \t]+$/gm, '' );
	}

	function parseCategories( raw ) {
		return ( raw || '' ).split( /\n|\|/ )
			.map( function ( c ) {
				return c.replace( /^\s*(\[\[)?\s*(Category|Categoría):?/i, '' )
					.replace( /\]\]\s*$/, '' ).trim();
			} )
			.filter( function ( c ) {
				return c.length > 0;
			} );
	}

	/**
	 * A list of category names out of whatever a page edited by hand holds.
	 *
	 * The presets page is JSON somebody can type into, and "Rivers" in place
	 * of a list of one is the natural slip. Found 2026-10-16. Copied onto
	 * every new file as it stood, it made the page builder throw, so the
	 * row never opened and Publish stopped the file with an error. Text is
	 * read as parseCategories() reads it, one name or several separated by
	 * pipes or lines, and anything in a list that is not a name is left out.
	 *
	 * @param {*} value
	 * @return {string[]}
	 */
	function categoryList( value ) {
		if ( Array.isArray( value ) ) {
			return value.filter( function ( name ) {
				return typeof name === 'string' && name.trim() !== '';
			} );
		}
		return typeof value === 'string' ? parseCategories( value ) : [];
	}

	/**
	 * The categories already used somewhere in this batch, most recent first.
	 *
	 * The idea is [[User:RoyZuo/WizardCat.js]], which he wrote for
	 * UploadWizard and described here on 2026-09-19: a category input cannot be
	 * pasted into, so naming the same three people across a shoot means typing
	 * each name again for every photograph. Clicking is faster.
	 *
	 * The list is taken from the queue rather than from a stored tally, because
	 * the thing he asked to reuse is "categories i just entered". It also makes
	 * his own method work backwards: after describing one file and copying it
	 * down, the files below carry those categories, so they are offered back
	 * when he goes up to describe the ones above.
	 *
	 * Recency comes from job.editedAt, which every edit already writes and
	 * which survives a reload with the job.
	 *
	 * @param {Object[]} list The jobs
	 * @param {number} [limit] How many to return
	 * @return {string[]} bare category names, no "Category:" prefix
	 */
	function batchCategories( list, limit ) {
		var recent = ( list || [] ).slice().sort( function ( a, b ) {
				return ( b.editedAt || 0 ) - ( a.editedAt || 0 );
			} ),
			seen = {},
			out = [];
		recent.forEach( function ( job ) {
			var own = ( job.meta || {} ).categories;
			// Not assumed to be an array. A preset page is edited by hand, and
			// one that says "categories": "Rivers" would otherwise throw here,
			// which is inside the row being drawn.
			if ( !Array.isArray( own ) ) {
				return;
			}
			own.forEach( function ( name ) {
				// The same rule MediaWiki uses for a title, so the strip does
				// not offer "Flowers by X" and "Flowers_by_x" as two answers.
				var key = templateKey( name );
				if ( !key || seen[ key ] ) {
					return;
				}
				seen[ key ] = true;
				out.push( String( name ).replace( /_/g, ' ' ).trim() );
			} );
		} );
		return limit ? out.slice( 0, limit ) : out;
	}

	/**
	 * How many files of the batch carry each category, by templateKey().
	 *
	 * @param {Object[]} list The queue
	 * @return {Object}
	 */
	function categoryCounts( list ) {
		var counts = {};
		( list || [] ).forEach( function ( job ) {
			var own = ( job.meta || {} ).categories,
				once = {};
			if ( !Array.isArray( own ) ) {
				return;
			}
			own.forEach( function ( name ) {
				var key = templateKey( name );
				if ( key && !once[ key ] ) {
					once[ key ] = true;
					counts[ key ] = ( counts[ key ] || 0 ) + 1;
				}
			} );
		} );
		return counts;
	}

	/**
	 * Copy the chosen fields from one file's metadata onto another's.
	 * Arrays are cloned, so editing the categories of one file afterwards does
	 * not silently edit them for every file it was copied to.
	 *
	 * @param {Object} target Metadata to write into (modified in place)
	 * @param {Object} source Metadata to read from
	 * @param {string[]} fields Keys to copy
	 * @return {Object} target
	 */
	/**
	 * "2026:03:15 10:22:31" is how EXIF writes a timestamp. Commons wants a
	 * date, and the {{Information}} template is happiest with ISO.
	 *
	 * @param {string} value
	 * @return {string|null}
	 */
	/**
	 * The YYYY-MM-DD a value starts with, or '' when it does not start with one.
	 *
	 * @param {string} value
	 * @return {string}
	 */
	// An unambiguous date at the START of the value: a year, optionally a month
	// and a day, optionally a time, and then either the end or something that
	// begins a note. Shared so the box that filters what is typed and the check
	// that judges it cannot drift apart; they did, and between them they made
	// "2019-07-04 (released)" impossible to type and impossible to keep.
	var DATE_HEAD_RE =
		/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?Z?)?(?=$|[\s(])/;

	function isoDate( value ) {
		var m = /^\s*(\d{4}-\d{2}-\d{2})/.exec( String( value || '' ) );
		return m ? m[ 1 ] : '';
	}

	/**
	 * Why this date would not be understood, or null.
	 *
	 * Commons publishes whatever is typed, which is exactly the problem. A date
	 * written 04/07/2019 is read as April by half the world and as July by the
	 * other half, and nothing on the file page ever says which was meant. The
	 * forms Commons actually reads are the ISO ones and the date templates, so
	 * anything else is answered here rather than by a reader in five years.
	 *
	 * This is a NOTICE, not a refusal: "circa 1930" is a real answer for a
	 * scan, and the tool has no business blocking an upload over it.
	 *
	 * @param {string} value
	 * @return {Object|null} { message, hard }; `hard` means the box refuses it
	 */
	function dateProblem( value ) {
		function hard( message ) {
			return { message: message, hard: true };
		}
		var text = String( value || '' ).trim();
		if ( !text || /^\{\{[\s\S]*\}\}$/.test( text ) ) {
			return null;                     // empty, or {{other date|…}} and friends
		}
		// The rule is about AMBIGUITY, not about the shape of the whole string.
		// Requiring the entire value to be a date refused "2019-07-04 (released)",
		// which says more than the date alone and is read the same way by
		// everyone, while the thing worth refusing, 04/07/2019, is refused
		// because it has no unambiguous date at the front. So the date is
		// anchored at the start and whatever follows it is left alone.
		var parts = DATE_HEAD_RE.exec( text );
		if ( !parts ) {
			// A decade gets its own answer, because the general one points at
			// circa and nobody would guess the decade form from it. Found
			// 2026-10-16. The date box offered 1890s as an example, the filter
			// took the s away as it was typed, and the file went out dated 1890.
			var decade = /^(\d{3}0)s(?=$|[\s(])/.exec( text );
			if ( decade ) {
				return hard( '"' + text + '" would be published exactly as typed, ' +
					'the same in every language. A decade is written ' + '{' +
					'{other date|decade|' + decade[ 1 ] + '}}, which Commons reads ' +
					'as one.' );
			}
			return hard( 'A date is written 2019-07-04, or 2019-07, or 2019, and a ' +
				'note may follow it, as in 2019-07-04 (released). "' + text +
				'" is published exactly as typed, and 04/07/2019 is read as two ' +
				'different days depending on where the reader lives. For a date ' +
				'that is not exact, {{other date|circa|1930}} is the template ' +
				'Commons reads.' );
		}
		var year = Number( parts[ 1 ] ),
			month = parts[ 2 ] === undefined ? 1 : Number( parts[ 2 ] ),
			day = parts[ 3 ] === undefined ? 1 : Number( parts[ 3 ] );
		if ( month < 1 || month > 12 ) {
			return hard( 'There is no month ' + parts[ 2 ] + '.' );
		}
		// Round-tripping through Date catches the 31st of a thirty-day month
		// and the 29th of February in a year that had no 29th.
		// setUTCFullYear and not Date.UTC, which reads a year below 100 as
		// 1900 plus it. Found 2026-10-16. 0079-08-24, a find from Pompeii,
		// came back as 1979 and was refused as a day that never existed,
		// while Commons shows it as 24 August 0079.
		var when = new Date( 0 );
		when.setUTCFullYear( year, month - 1, day );
		if ( when.getUTCFullYear() !== year || when.getUTCMonth() !== month - 1 ||
			when.getUTCDate() !== day ) {
			return hard( text.slice( 0, 10 ) + ' is not a day that existed.' );
		}
		if ( parts[ 4 ] !== undefined && ( Number( parts[ 4 ] ) > 23 ||
			Number( parts[ 5 ] ) > 59 || Number( parts[ 6 ] || 0 ) > 60 ) ) {
			return hard( 'That is not a time of day.' );
		}
		if ( when.getTime() > Date.now() + 24 * 3600 * 1000 ) {
			// Soft on purpose: a camera an hour ahead is wrong about the clock,
			// not about the day, and taking the value away while it is being
			// typed would be worse than saying so.
			return { message: 'That date is in the future, which usually means ' +
				'the camera clock was wrong.', hard: false };
		}
		// A bare year is a real answer for a scan and is published as one, so
		// this says what it will mean rather than asking for anything. It stays
		// quiet once a note explains the year, and for a month, which is
		// deliberate about as often as it is vague.
		if ( parts[ 2 ] === undefined && !text.slice( parts[ 0 ].length ).trim() ) {
			return { message: 'A year on its own is published as the whole year. ' +
				'If the date is only approximately known, {{other date|circa|' +
				parts[ 1 ] + '}} says so.', hard: false };
		}
		return null;
	}

	/**
	 * The EXIF timestamp written the way Commons writes a date.
	 *
	 * EXIF says "2026:03:15 10:22:31". Keeping only the day threw away the
	 * moment the shutter fired, which is the whole reason DateTimeOriginal is
	 * read instead of the file's modification time, and it left this tool
	 * writing less than UploadWizard writes for the same file. RoyZuo said so
	 * on 2026-09-03 and had not uploaded anything with the script because of
	 * it.
	 *
	 * A time of exactly 00:00:00 is dropped and the day published alone. That
	 * is what UploadWizard does, and the reason holds: cameras do not write a
	 * whole zeroed clock, scanners and conversion tools do, so the zeros are a
	 * field that was never filled rather than a picture taken at midnight.
	 * Publishing them would claim a precision the file does not have.
	 *
	 * Seconds are not invented when the tag has none, and no timezone is
	 * added: EXIF local time carries one only in OffsetTimeOriginal, and
	 * UploadWizard writes none either, so a Z or a +02:00 here would be this
	 * tool making something up.
	 *
	 * @param {string} value An EXIF date-time tag
	 * @return {string|null} "YYYY-MM-DD", or with the time when the tag has one
	 */
	function exifDateToIso( value ) {
		var m = /^(\d{4}):(\d{2}):(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/
			.exec( String( value || '' ).trim() );
		if ( !m ) {
			return null;
		}
		var day = m[ 1 ] + '-' + m[ 2 ] + '-' + m[ 3 ];
		if ( !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test( day ) ) {
			return null;
		}
		if ( m[ 4 ] === undefined ) {
			return day;
		}
		// A clock field that reads 25:00 is broken, and losing the day over it
		// would be a worse answer than publishing the day alone.
		if ( Number( m[ 4 ] ) > 23 || Number( m[ 5 ] ) > 59 ||
			Number( m[ 6 ] || 0 ) > 60 ) {
			return day;
		}
		if ( Number( m[ 4 ] ) === 0 && Number( m[ 5 ] ) === 0 &&
			Number( m[ 6 ] || 0 ) === 0 ) {
			return day;                      // a clock nobody set
		}
		return day + ' ' + m[ 4 ] + ':' + m[ 5 ] +
			( m[ 6 ] === undefined ? '' : ':' + m[ 6 ] );
	}

	/**
	 * Pull the date and the coordinates out of what jpegmeta returns.
	 *
	 * The file's lastModified time is when the file landed on this disk, which
	 * for a photo copied off a card is simply wrong. DateTimeOriginal is when
	 * the shutter fired, and it is what should end up on Commons.
	 *
	 * @param {Object} meta As returned by jpegmeta
	 * @return {Object} possibly empty, with `date` and `location` keys
	 */
	function metaFromJpeg( meta ) {
		var out = {};
		if ( !meta || typeof meta !== 'object' ) {
			return out;
		}
		var exif = meta.exif || {},
			tiff = meta.tiff || {},
			gps = meta.gps || {},
			// The order UploadWizard reads them in, and for the same reason:
			// the shutter time first, then when the file was digitised, and
			// only then the generic DateTime, which an editing program
			// rewrites when it saves.
			shot = exif.DateTimeOriginal || exif.DateTimeDigitized ||
				tiff.DateTime || {};
		// What the file says right now, so the editor can show it rather than
		// asking the user to retype a value they cannot see.
		// Which TAG the name came from matters. Offering to remove
		// CameraOwnerName when the name actually sits in Artist removes nothing
		// and the photographer's name travels to Commons anyway.
		var ownerTag = exif.CameraOwnerName ? 'CameraOwnerName' :
			( tiff.Artist ? 'Artist' : '' );
		out.current = {
			timestamp: shot.value || '',
			software: ( tiff.Software || {} ).value || '',
			serial: ( exif.BodySerialNumber || {} ).value || '',
			ownerTag: ownerTag,
			owner: ownerTag ? ( exif.CameraOwnerName || tiff.Artist ).value || '' : '',
			camera: [ ( tiff.Make || {} ).value, ( tiff.Model || {} ).value ]
				.filter( Boolean ).join( ' ' )
		};
		var iso = exifDateToIso( shot.value );
		if ( iso ) {
			out.date = iso;
		}
		if ( gps.latitude && gps.longitude &&
			isFinite( gps.latitude.value ) && isFinite( gps.longitude.value ) ) {
			out.location = Number( gps.latitude.value ).toFixed( 6 ) + ' ' +
				Number( gps.longitude.value ).toFixed( 6 );
			out.current.coords = out.location;
		}
		return out;
	}

	/*
	 * The date and the place of a video, read from its WebM.
	 *
	 * Found 2026-11-22. Commons takes video only as WebM, Ogg or MPEG, so the
	 * .mov of a phone is converted first, and tools/video_to_webm.py does it the
	 * way video2commons does. The WebM then took the date of the file system and
	 * no place at all, since only a JPEG was ever read. ffmpeg copies the tags of
	 * the container across, and they say both: an iPhone's
	 * COM.APPLE.QUICKTIME.CREATIONDATE is when it started filming, by the clock
	 * of the place, and COM.APPLE.QUICKTIME.LOCATION.ISO6709, or the LOCATION
	 * another phone writes, is where. The moment in UTC that every MP4 carries
	 * goes into the DateUTC of the segment.
	 *
	 * A WebM is EBML: each element is an ID, a size and its data, both numbers
	 * written in as many bytes as their first byte says. Only the few elements
	 * that hold those three things are read, and nothing past the first
	 * cluster, where the pictures begin.
	 */
	var EBML_IDS = {
			header: 0x1A45DFA3, segment: 0x18538067, seekHead: 0x114D9B74, seek: 0x4DBB,
			seekId: 0x53AB, seekPosition: 0x53AC, info: 0x1549A966, dateUtc: 0x4461,
			muxingApp: 0x4D80, tags: 0x1254C367, tag: 0x7373, targets: 0x63C0,
			simpleTag: 0x67C8, tagName: 0x45A3, tagString: 0x4487, cluster: 0x1F43B675
		},
		// TagTrackUID, TagEditionUID, TagChapterUID and TagAttachmentUID. A tag
		// aimed at one of them speaks for that part of the file, not for all of it.
		EBML_TAG_TARGETS = [ 0x63C5, 0x63C9, 0x63C4, 0x63C6 ];

	/**
	 * The EBML element that starts at a position.
	 *
	 * @param {Uint8Array} bytes
	 * @param {number} at
	 * @return {Object|null} { id, at, data, size }, size -1 when the file does
	 *  not say, null when the bytes end before its size does
	 */
	function ebmlElement( bytes, at ) {
		var first = bytes[ at ],
			idLength = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 :
				first >= 0x10 ? 4 : 0,
			id = 0,
			i;
		if ( !idLength || at + idLength >= bytes.length ) {
			return null;
		}
		for ( i = 0; i < idLength; i++ ) {
			id = id * 256 + bytes[ at + i ];
		}
		var p = at + idLength,
			lead = bytes[ p ],
			sizeLength = 1;
		while ( sizeLength <= 8 && !( lead & ( 0x80 >> ( sizeLength - 1 ) ) ) ) {
			sizeLength++;
		}
		if ( sizeLength > 8 || p + sizeLength > bytes.length ) {
			return null;
		}
		// All ones is the size of an element written live, before its end was
		// known, as a browser's MediaRecorder writes its segment and clusters.
		var size = lead & ( 0xFF >> sizeLength ),
			unknown = size === ( 0xFF >> sizeLength );
		for ( i = 1; i < sizeLength; i++ ) {
			size = size * 256 + bytes[ p + i ];
			unknown = unknown && bytes[ p + i ] === 0xFF;
		}
		return { id: id, at: at, data: p + sizeLength, size: unknown ? -1 : size };
	}

	/** Every whole child of an element that the bytes hold, in order. */
	function ebmlChildren( bytes, parent, each ) {
		var end = Math.min( bytes.length, parent.data + parent.size ),
			at = parent.data;
		while ( at < end ) {
			var child = ebmlElement( bytes, at );
			if ( !child || child.size < 0 || child.data + child.size > end ) {
				return;
			}
			each( child );
			at = child.data + child.size;
		}
	}

	function ebmlUint( bytes, el ) {
		var n = 0, i;
		for ( i = 0; i < el.size; i++ ) {
			n = n * 256 + bytes[ el.data + i ];
		}
		return n;
	}

	/** A string element as ASCII. What is read here is dates, places and program names. */
	function ebmlText( bytes, el ) {
		var out = '', i;
		for ( i = 0; i < el.size; i++ ) {
			out += String.fromCharCode( bytes[ el.data + i ] );
		}
		return out.replace( /\0+$/, '' );
	}

	/** The global tags of a Tags element, by name in capitals. The first of a name stays. */
	function webmTags( bytes, el, into ) {
		ebmlChildren( bytes, el, function ( tag ) {
			if ( tag.id !== EBML_IDS.tag ) {
				return;
			}
			var global = true,
				simple = [];
			ebmlChildren( bytes, tag, function ( part ) {
				if ( part.id === EBML_IDS.targets ) {
					ebmlChildren( bytes, part, function ( target ) {
						if ( EBML_TAG_TARGETS.indexOf( target.id ) !== -1 &&
							ebmlUint( bytes, target ) !== 0 ) {
							global = false;
						}
					} );
				} else if ( part.id === EBML_IDS.simpleTag ) {
					simple.push( part );
				}
			} );
			if ( !global ) {
				return;
			}
			simple.forEach( function ( st ) {
				var name = '', value = null;
				ebmlChildren( bytes, st, function ( field ) {
					if ( field.id === EBML_IDS.tagName ) {
						name = ebmlText( bytes, field ).toUpperCase();
					} else if ( field.id === EBML_IDS.tagString ) {
						value = ebmlText( bytes, field );
					}
				} );
				if ( name && value !== null &&
					!Object.prototype.hasOwnProperty.call( into, name ) ) {
					into[ name ] = value;
				}
			} );
		} );
	}

	/**
	 * What the head of a WebM says of when and where it was filmed.
	 *
	 * @param {Uint8Array} bytes The first bytes of the file
	 * @return {Object|null} { tags, dateUtc, muxingApp, tagsAt }: the global
	 *  tags, the segment's DateUTC in epoch ms, the program that wrote the file,
	 *  and where in the file its Tags start when they lie past these bytes. Null
	 *  for something that is not EBML.
	 */
	function webmHead( bytes ) {
		var top = ebmlElement( bytes, 0 );
		if ( !top || top.id !== EBML_IDS.header || top.size < 0 ) {
			return null;
		}
		var segment = ebmlElement( bytes, top.data + top.size );
		if ( !segment || segment.id !== EBML_IDS.segment ) {
			return null;
		}
		var out = { tags: {}, dateUtc: null, muxingApp: '', tagsAt: null },
			start = segment.data,
			end = segment.size < 0 ? bytes.length :
				Math.min( bytes.length, start + segment.size ),
			at = start,
			seen = false,
			sought = null;
		while ( at < end ) {
			var el = ebmlElement( bytes, at );
			if ( !el || el.size < 0 || el.id === EBML_IDS.cluster ) {
				break;
			}
			if ( el.data + el.size > bytes.length ) {
				// Tags this read cut in two are read whole, from where they start.
				if ( el.id === EBML_IDS.tags ) {
					sought = el.at;
				}
				break;
			}
			if ( el.id === EBML_IDS.seekHead ) {
				ebmlChildren( bytes, el, function ( seek ) {
					var target = null, position = null;
					ebmlChildren( bytes, seek, function ( field ) {
						if ( field.id === EBML_IDS.seekId ) {
							target = ebmlUint( bytes, field );
						} else if ( field.id === EBML_IDS.seekPosition ) {
							position = ebmlUint( bytes, field );
						}
					} );
					// mkvmerge writes the tags at the end of the file, after the
					// pictures, and the seek head at the start says where.
					if ( seek.id === EBML_IDS.seek && target === EBML_IDS.tags &&
						position !== null && sought === null ) {
						sought = start + position;
					}
				} );
			} else if ( el.id === EBML_IDS.info ) {
				ebmlChildren( bytes, el, function ( field ) {
					if ( field.id === EBML_IDS.dateUtc && field.size === 8 ) {
						// Signed nanoseconds since the first moment of 2001, in
						// UTC. A double holds that to a few hundred nanoseconds,
						// which is all a date to the second needs.
						var d = field.data,
							high = ( bytes[ d ] << 24 ) | ( bytes[ d + 1 ] << 16 ) |
								( bytes[ d + 2 ] << 8 ) | bytes[ d + 3 ],
							low = ( ( bytes[ d + 4 ] << 24 ) >>> 0 ) + ( bytes[ d + 5 ] << 16 ) +
								( bytes[ d + 6 ] << 8 ) + bytes[ d + 7 ];
						out.dateUtc = Math.round( Date.UTC( 2001, 0, 1 ) +
							( high * 4294967296 + low ) / 1e6 );
					} else if ( field.id === EBML_IDS.muxingApp ) {
						out.muxingApp = ebmlText( bytes, field );
					}
				} );
			} else if ( el.id === EBML_IDS.tags ) {
				webmTags( bytes, el, out.tags );
				seen = true;
			}
			at = el.data + el.size;
		}
		out.tagsAt = seen ? null : sought;
		return out;
	}

	/**
	 * The tags of a Tags element read on its own, added to what the head gave.
	 *
	 * @param {Uint8Array} bytes Starting at the Tags element
	 * @param {Object} into
	 */
	function webmTagsAt( bytes, into ) {
		var el = ebmlElement( bytes, 0 );
		if ( el && el.id === EBML_IDS.tags && el.size >= 0 ) {
			webmTags( bytes, el, into );
		}
	}

	/**
	 * A point written as ISO 6709, as phones write it into a video.
	 *
	 * "+46.8123-071.2145+050.000/" is what an iPhone writes. The standard also
	 * allows degrees and minutes, or degrees, minutes and seconds, which only
	 * the number of digits before the point tells apart: two, four or six for
	 * a latitude, one more for a longitude.
	 *
	 * @param {string} text
	 * @return {Object|null} { lat, lon }
	 */
	function iso6709( text ) {
		var m = /^([+-])(\d+(?:\.\d+)?)([+-])(\d+(?:\.\d+)?)/.exec( String( text || '' ).trim() );
		if ( !m ) {
			return null;
		}
		function degrees( sign, digits, width ) {
			var whole = digits.split( '.' )[ 0 ].length,
				n = Number( digits ),
				value = whole === width ? n :
					whole === width + 2 ? Math.floor( n / 100 ) + ( n % 100 ) / 60 :
						whole === width + 4 ? Math.floor( n / 10000 ) +
							Math.floor( ( n % 10000 ) / 100 ) / 60 + ( n % 100 ) / 3600 : NaN;
			return sign === '-' ? -value : value;
		}
		var lat = degrees( m[ 1 ], m[ 2 ], 2 ),
			lon = degrees( m[ 3 ], m[ 4 ], 3 );
		if ( !isFinite( lat ) || !isFinite( lon ) || Math.abs( lat ) > 90 ||
			Math.abs( lon ) > 180 ) {
			return null;
		}
		return { lat: lat, lon: lon };
	}

	/**
	 * The date and the place in what webmHead() read, in the shape
	 * metaFromJpeg() gives them.
	 *
	 * @param {Object|null} head
	 * @return {Object} possibly empty, with `date`, `location` and `current`
	 */
	function metaFromWebm( head ) {
		var out = {};
		if ( !head ) {
			return out;
		}
		var tags = head.tags || {},
			apple = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/
				.exec( tags[ 'COM.APPLE.QUICKTIME.CREATIONDATE' ] || '' ),
			stamp = '';
		function two( n ) {
			return ( n < 10 ? '0' : '' ) + n;
		}
		if ( apple ) {
			// The clock of the place, as a photograph's EXIF gives it, so the
			// offset written after it is left aside.
			stamp = apple[ 1 ] + ':' + apple[ 2 ] + ':' + apple[ 3 ] + ' ' +
				apple[ 4 ] + ':' + apple[ 5 ] + ':' + apple[ 6 ];
		} else if ( head.dateUtc !== null && /^Lavf/.test( head.muxingApp || '' ) &&
			tags.MAJOR_BRAND && head.dateUtc >= Date.UTC( 1995, 0, 1 ) &&
			head.dateUtc <= Date.now() + 864e5 ) {
			// ffmpeg writes DateUTC only from the creation_time of what it
			// converted. mkvmerge writes there the moment it made the file,
			// which says nothing of when it was filmed, so only ffmpeg's is
			// taken, and only from an MP4 or a MOV, which MAJOR_BRAND, copied
			// from the original, shows. Found in review on 2026-11-22. An MKV
			// that mkvmerge had made kept its time of making through ffmpeg,
			// and a camera whose clock was never set says 1970, which became
			// the last day of 1969 here. It is turned into this computer's
			// time, as the date of the file system is.
			var d = new Date( head.dateUtc );
			stamp = d.getFullYear() + ':' + two( d.getMonth() + 1 ) + ':' + two( d.getDate() ) +
				' ' + two( d.getHours() ) + ':' + two( d.getMinutes() ) + ':' + two( d.getSeconds() );
		}
		out.current = { timestamp: stamp };
		var iso = exifDateToIso( stamp );
		if ( iso ) {
			out.date = iso;
		}
		var at = iso6709( tags[ 'COM.APPLE.QUICKTIME.LOCATION.ISO6709' ] || tags.LOCATION || '' );
		if ( at ) {
			out.location = at.lat.toFixed( 6 ) + ' ' + at.lon.toFixed( 6 );
			out.current.coords = out.location;
		}
		return out;
	}

	/**
	 * "1 files" is the kind of detail that makes an interface feel unfinished.
	 *
	 * @param {number} n
	 * @param {string} one
	 * @param {string} [many] Defaults to the singular plus an s
	 * @return {string}
	 */
	function plural( n, one, many ) {
		return n + ' ' + ( n === 1 ? one : ( many || one + 's' ) );
	}

	/**
	 * One line describing the batch, mentioning only what is actually the case.
	 *
	 * Printing "0 published, 0 in flight, 0 stashed, 0 need attention" every
	 * time buries the one number that matters on any given day.
	 *
	 * @param {Object} counts
	 * @return {string}
	 */
	function summaryText( counts ) {
		if ( !counts.total ) {
			// Nothing, and the line is not shown, see .cbu-has-files. The box
			// above it says what to do, with the one button there is to press.
			// This used to say it again, "No files yet, use Select files or Add
			// a folder to start", and went on naming "Add a folder" for six
			// weeks after that button was taken off. Found 4 November 2026.
			return '';
		}
		var parts = [ plural( counts.total, 'file' ) ];
		function add( n, one, many ) {
			if ( n ) {
				parts.push( n + ' ' + ( n === 1 ? one : many ) );
			}
		}
		add( counts.done, 'published', 'published' );
		add( counts.inFlight, 'uploading', 'uploading' );
		add( counts.stashed, 'waiting to be published', 'waiting to be published' );
		add( counts.error, 'needs attention', 'need attention' );
		add( counts.undescribed, 'still needs a description', 'still need a description' );
		add( counts.unbound, 'needs to be picked again', 'need to be picked again' );
		// Held, not failed and not queued. Without this line a batch where 98
		// files publish and 2 are held by their names reads as "100 files · 98
		// published" and the last two are invisible. No error, no progress, no
		// reason given, which is how a queue looks broken while working.
		add( counts.heldNames, 'held until its name changes',
			'held until their names change' );
		// The two other things that hold back a file which is described and
		// on this computer. Found 2026-10-16. A camera folder copied down,
		// with every name refused by the blacklist, read "120 files · ready to
		// upload" while nothing could start and the bar above the list said
		// why. Kept apart from the names that only need changing, because a
		// file too large for Commons is counted here too and no name fixes it.
		add( counts.refused, 'would be refused by Commons',
			'would be refused by Commons' );
		add( counts.unlicensed, 'still needs a licence', 'still need a licence' );
		// The same for a description template or a licence Commons does not
		// have, now that the queue holds a file for either. Found 2026-10-17.
		add( counts.heldTemplates, 'held for a template that does not exist',
			'held for templates that do not exist' );
		// And a file waiting for a settings page that could not be read, which
		// only a reload asks for again. Found 2026-10-24. Such files were
		// called ready to upload while none of them could go.
		add( counts.heldSettings, 'held until this page is reloaded',
			'held until this page is reloaded' );
		if ( parts.length === 1 && counts.total ) {
			parts.push( 'ready to upload' );
		}
		return parts.join( ' · ' );
	}

	function copyFields( target, source, fields ) {
		( fields || [] ).forEach( function ( key ) {
			target[ key ] = cloneValue( source[ key ] );
		} );
		return target;
	}

	/**
	 * A copy deep enough that two files never share one list or one parameter
	 * map. `params` is an object, so slicing arrays alone stopped being enough
	 * the moment a template's parameters became copyable.
	 *
	 * @param {*} value
	 * @return {*}
	 */
	function cloneValue( value ) {
		if ( Array.isArray( value ) ) {
			return value.map( cloneValue );
		}
		if ( value && typeof value === 'object' ) {
			var out = {};
			Object.keys( value ).forEach( function ( k ) {
				out[ k ] = cloneValue( value[ k ] );
			} );
			return out;
		}
		return value;
	}

	/**
	 * The files below `source` that copying onto still means something.
	 *
	 * A published file has already had its page text sent, and one being
	 * published is about to; writing metadata onto either would only make the
	 * queue disagree with Commons. Kept pure and separate from the button so
	 * the rule can be tested without a DOM.
	 *
	 * @param {Object[]} list The queue, in display order
	 * @param {Object} source
	 * @return {Object[]} possibly empty
	 */
	function copyDownTargets( list, source ) {
		var from = list.indexOf( source );
		if ( from < 0 ) {
			return [];
		}
		return list.slice( from + 1 ).filter( function ( j ) {
			return j.state !== STATES.DONE && j.state !== STATES.PUBLISHING;
		} );
	}

	/**
	 * Whether the filter over the list is showing this file's row.
	 *
	 * Copying down took every file below the row from the queue, and the
	 * filter that shows only the files that will not go hides rows without
	 * taking them out of it. So the copy arrow on a row in the filtered list
	 * wrote onto every hidden file below it as well, and with a refused name
	 * among them it renamed those into the series too, with nothing on screen
	 * but a count to say so. Found 2026-10-16. A file nobody can see is not
	 * one to write to, for the reason a hidden row loses its tick.
	 *
	 * applyProblemFilter() records on the row what it decided, so this
	 * answers with exactly what the screen shows rather than working it out
	 * again from flags that may have moved since the rows were last shown.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function shownByFilter( job ) {
		return !( rows[ job.id ] && rows[ job.id ].filteredOut );
	}

	/**
	 * Whether a file has anything worth copying onto other files.
	 *
	 * Copying an empty description over three hundred described files is the
	 * one way this button can do real damage, and it is an easy misclick on a
	 * row that has not been filled in yet. So it is refused rather than undone.
	 *
	 * Only what differs from a new file counts. Found 2026-10-23. Every file
	 * comes in through applyDefaults(), which gives it a template, a licence,
	 * a language and a source, so every row in the queue passed this test.
	 * The copy arrow pressed one row off, on a file nobody had described, then
	 * copied its empty description, categories and other information over the
	 * described files below it, with nothing on screen to say so. A licence,
	 * an author or a template changed by hand on one row is still something to
	 * copy down, because it differs from what the row was given.
	 *
	 * What the default preset gives every new file counts as given too. The
	 * files below were given the same when they were added, so a row holding
	 * only that has nothing to add to them, and copying it could only take
	 * away what was written on them since.
	 *
	 * Measured against what the file itself was given when it was added,
	 * which addFiles() keeps on its record, and not against the presets as
	 * they are in memory at the time of asking. Found 2026-10-24. The rows
	 * are drawn a moment before the presets page answers, and with nothing
	 * read yet a Default preset that differs from what the tool ships with,
	 * NASA photographs under PD-USGov for instance, made every undescribed
	 * row look described. Those rows had their copy button back after each
	 * reload, and when the page could not be read at all the panel took such
	 * a row as its source and copied its empty description and its
	 * categories over the described files below it.
	 *
	 * A record written before that was kept is measured as it always was,
	 * except while the Default preset is still being read or could not be
	 * read, when nothing says what the file was given. Only a description,
	 * or a page written by hand, counts then, so a described file still
	 * copies down and an undescribed one never does.
	 *
	 * @param {Object} meta
	 * @param {Object} [given] What the file was given when it was added
	 * @return {boolean}
	 */
	function hasCopyableMeta( meta, given ) {
		// The workspace is up and its presets page has not answered yet, or
		// answered with a failure.
		if ( !given && !defaultPreset() && ( presetsUnread || ( dialog && !presetsLoaded ) ) ) {
			return hasDescription( meta || {} ) ||
				!!String( ( meta || {} ).raw || '' ).trim();
		}
		var fresh = given || applyDefaults( {} );
		return COPYABLE.some( function ( f ) {
			var value = ( meta || {} )[ f.key ];
			// The date and the location are read from each photograph, its
			// clock and its GPS, so every file has its own and having them says
			// nothing about whether anybody has described it.
			if ( f.key === 'date' || f.key === 'location' ||
				JSON.stringify( value ) === JSON.stringify( fresh[ f.key ] ) ) {
				return false;
			}
			if ( Array.isArray( value ) ) {
				// A list of descriptions with nothing written in it is the
				// empty description this guard is for. See blankDescriptions.
				return f.key === 'descriptions' ? !blankDescriptions( value ) :
					value.length > 0;
			}
			if ( value && typeof value === 'object' ) {
				return Object.keys( value ).some( function ( k ) {
					return String( value[ k ] || '' ).trim() !== '';
				} );
			}
			return String( value === undefined || value === null ? '' : value ).trim() !== '';
		} );
	}

	/**
	 * Write one file's metadata onto another and show it.
	 *
	 * `editedAt` is set because this IS an edit. It holds the settle window
	 * open, so a file that was already stashed does not get published in the
	 * same second the metadata landed on it and before it can be looked at.
	 *
	 * @param {Object} job
	 * @param {Object} meta
	 * @param {string[]} fields
	 */
	function applyCopiedMeta( job, meta, fields ) {
		// Copying the description alone writes its text into the first
		// language and leaves the other languages where they were. The list
		// used to follow the one text, so a file described in three languages
		// kept only the copied one, and the other two were gone for good once
		// the Undo notice faded. Found 2026-10-16. Ticking the descriptions in
		// every language is still how a whole list is copied.
		var textsBefore = descriptionTexts( job.meta ),
			others = fields.indexOf( 'description' ) !== -1 &&
				fields.indexOf( 'descriptions' ) === -1 &&
				Array.isArray( job.meta.descriptions ) &&
				!blankDescriptions( job.meta.descriptions ) ?
				descriptionList( job.meta ).slice( 1 ) : [];
		copyFields( job.meta, meta, fields );
		syncDescriptionFields( job.meta, fields );
		if ( others.length ) {
			var first = job.meta.descriptions[ 0 ];
			job.meta.descriptions = [ first ].concat( others.filter( function ( item ) {
				return item.lang !== first.lang && item.text.trim();
			} ) );
		}
		if ( fields.indexOf( 'description' ) !== -1 || fields.indexOf( 'descriptions' ) !== -1 ) {
			carryCaptions( job.meta, meta, textsBefore, writtenLanguages( job.meta, fields ), true );
		}
		job.editedAt = Date.now();
		// Location is one of the fields that can travel, and the stash holds
		// the bytes as they were when they were sent. Sending ahead of time is
		// on by default, so by the time a location is copied onto a batch the
		// files are usually already up there, and publishing then works from
		// the filekey and never opens the file again. The preset panel and the
		// Location field both called this; the copy panel, which is how a batch
		// actually gets one shared location, did not. Fifty rows said
		// "Coordinates will be written into the file" and fifty files were
		// published without them.
		syncExifCoords( job );
		saveJob( job );
		if ( rows[ job.id ] ) {
			rows[ job.id ].syncForm();
			rows[ job.id ].refreshStatus();
		}
		// syncForm writes the widgets under the syncing guard, so a copy never
		// goes through onChange and the reuse strip would otherwise go stale on
		// the one operation that spreads categories across a batch.
		refreshCategoriesUsed();
	}

	/**
	 * Copy one file's metadata onto the files below it in the queue.
	 *
	 * UploadWizard has the same move, and the batch shape asks for it. Files
	 * picked out of one folder are usually one shoot, so a file described
	 * correctly describes the ones that follow it. It runs from ANY row, not
	 * only the first, because that is how a batch is actually described,
	 * the light changes, the subject changes, and each stretch of the list
	 * gets its own source file.
	 *
	 * Which fields travel is asked rather than assumed: the panel that the
	 * toolbar's "copy to selected" already uses opens with this file as the
	 * source. Everything it does, the field ticks, the undo, is the same,
	 * because it IS the same panel.
	 *
	 * @param {Object} source
	 */
	function copyDownFrom( source ) {
		// Both refusals that used to live here have moved inside. The last row
		// in the list can still copy onto the ticked files, so it is no reason
		// to refuse to open, and a row with nothing to copy has no button to
		// open it with, see refreshCopyDown(). The panel says which of the two
		// is missing, and it says it where it can be fixed.
		if ( !dialog || !dialog.copyPanel ) {
			return;
		}
		// Under the row it was opened from. The panel used to live at the top
		// of the queue, so pressing this on file three hundred threw the page
		// back to the top, and answering it meant scrolling down again to see
		// which file you were talking about. It moves to the press instead.
		var row = rows[ source.id ];
		if ( row && row.panel.$element.parent().length ) {
			row.panel.$element.after( dialog.copyPanel.panel.$element );
		}
		dialog.copyPanel.toggle( true, source );
	}

	/* ------------------------------------------------------------- upload */

	/**
	 * Upload one file to the stash chunk by chunk, checkpointing as it goes.
	 *
	 * After every chunk the job's filekey and offset are persisted, so an
	 * interrupted transfer resumes at the byte it reached. The API takes the
	 * filekey plus the offset of the next chunk, which is exactly the state
	 * being saved.
	 *
	 * @param {Object} job
	 * @param {File} file
	 * @param {Object} data Base upload parameters
	 * @return {jQuery.Promise}
	 */
	/*
	 * Files too big for the server to put together inside one request.
	 *
	 * [[User:Rillke/bigChunkedUpload.js]], what Commons points people at for a
	 * long video, sends every chunk with async=1 and then polls checkstatus
	 * while the server assembles and publishes, and its own interface calls
	 * that "use stash and async (recommended for large videos and photos)".
	 * The reason is not speed: assembling a multi-gigabyte file takes minutes,
	 * and a request held open for minutes is a request that times out at the
	 * gateway, losing every chunk already sent.
	 *
	 * It is used only where it is needed. Below this size the synchronous
	 * answer is simpler and, measured, no slower, and a job queue brings
	 * T61917 with it, where the status of an assembled upload never updates.
	 * So the polling is bounded: when it runs out, the file is sent again,
	 * which the retry path already knows how to do.
	 */
	var ASYNC_BYTES = 100 * 1024 * 1024,
		POLL_MS = 3000,
		POLL_LIMIT_MS = 20 * 60 * 1000,
		// How long the browser waits for the answer to a publish. Found
		// 2026-10-24. mediawiki.api gives up on a request after 30 seconds,
		// so a publish Commons took longer over was abandoned while Commons
		// went on and finished it, was found not to have landed yet, and was
		// sent again five seconds later, which can leave a file that is on
		// Commons stopped in error. Commons ends a POST itself after 200
		// seconds (wmf-config, CommonSettings.php), so five minutes hears
		// every answer it can give. UploadWizard waits for ever, but a
		// connection that hangs would then hold its transport for good, and
		// in an ordered batch every file behind it.
		PUBLISH_WAIT_MS = 5 * 60 * 1000;

	/**
	 * Wait for the server to finish a queued assembly or publication.
	 *
	 * @param {string} filekey
	 * @param {Function} [onStage] Called with 'queued' | 'assembling' | 'publishing'
	 * @param {Object} [job]
	 * @param {Function} [halted] True once whoever asked has stopped listening
	 * @return {jQuery.Promise} the final answer, or a rejection to retry on
	 */
	function pollUpload( filekey, onStage, job, halted ) {
		var deferred = $.Deferred(),
			until = Date.now() + POLL_LIMIT_MS;
		function ask() {
			if ( ( job && job.cancelled ) || ( halted && halted() ) ) {
				// Binning a row aborts the transfer, but the abort handle
				// points at the chunk request, and this poll is not one. It
				// went on asking every three seconds for twenty minutes about a
				// file the user had just removed.
				deferred.reject( 'cancelled' );
				return;
			}
			api.postWithEditToken( {
				action: 'upload', checkstatus: 1, filekey: filekey, formatversion: 2
			} ).then( function ( result ) {
				var up = ( result && result.upload ) || {};
				if ( up.result === 'Success' || up.result === 'Continue' ) {
					deferred.resolve( result );
					return;
				}
				if ( Date.now() > until ) {
					// Never answered. Treat it exactly like a stash that went
					// missing: drop the filekey and send the file again.
					deferred.reject( 'stashfailed', result );
					return;
				}
				if ( onStage && up.stage ) {
					onStage( up.stage );
				}
				setTimeout( ask, POLL_MS );
			}, function ( code, result ) {
				// A question that got no answer is not an answer. Found in
				// review on 2026-10-17. One dropped connection while a file
				// over 100 MiB was being published ended the wait, the queue
				// published the same stash a second time, Commons refused that
				// because the first was still running, and the row stayed in
				// error for a file that then landed. The server goes on with
				// its job whatever happens to one poll, so it is asked again,
				// up to the same limit. A refusal of the question itself, a
				// login that is gone or a job that failed, is still the answer.
				if ( ( code === 'http' || code === 'ratelimited' || code === 'maxlag' ||
					code === 'readonly' || /^(0|5\d\d)$/.test( String( code ) ) ) &&
					Date.now() <= until ) {
					setTimeout( ask, POLL_MS );
					return;
				}
				deferred.reject( code, result );
			} );
		}
		ask();
		return deferred.promise();
	}

	/**
	 * How many bytes to put in one request.
	 *
	 * @return {number}
	 */
	function chunkBytes() {
		var choice = ( settings && settings.chunkSize ) || DEFAULT_CHUNK;
		return Math.min( CHUNK_CHOICES[ choice ] || CHUNK_CHOICES[ DEFAULT_CHUNK ],
			MAX_REQUEST_BYTES );
	}

	/**
	 * Whether an API answer that carries a filekey is only PART of the file.
	 *
	 * The chunked API answers a mid-transfer chunk with result "Continue", a
	 * filekey and the number of bytes it holds. That filekey is half a file,
	 * and treating it as a finished stash is how a 15 MB photograph was
	 * published as its first 5 MB chunk on 2026-08-24.
	 *
	 * @param {Object} upload The `upload` object from the API answer
	 * @param {number} size The size of the file being sent
	 * @return {boolean}
	 */
	function partialStash( upload, size ) {
		if ( !upload ) {
			return false;
		}
		return upload.result === 'Continue' ||
			( typeof upload.offset === 'number' && upload.offset < size );
	}

	function resumableChunkedStash( job, file, data, bytesGeneration ) {
		var deferred = $.Deferred(),
			start = job.offset || 0,
			filekey = job.filekey || '',
			current = null,
			// The bytes this transfer sends. A checkpoint is only good for the
			// bytes it was written for, see the guard below and landed().
			// Which bytes these are is said by fileForUpload(), which made
			// them, and not read here. Found in review on 2026-10-24. A
			// Location corrected while the head was being rewritten bumped the
			// count before this line read it, so the checkpoints of bytes with
			// the old coordinates were labelled as the new ones, and a transfer
			// carried on after a dropped connection put the old head in front
			// of the new tail. A caller that does not say is taken to hand
			// over the file as it stands.
			generation = bytesGeneration === undefined ?
				job.bytesGeneration || 0 : bytesGeneration,
			// Set by abort(), and read at every point where the transfer would
			// carry on by itself. Found in review on 2026-10-17. Removing a row
			// while mediawiki.api was sending a chunk again after a dropped
			// connection aborted only the first try, which had already failed,
			// and the retry it cannot reach landed and sent every chunk left
			// for a row that was gone, holding a transport the whole time.
			aborted = false,
			// How many times in a row the server has refused a chunk and said
			// where it really is. Two, and then the file is sent again as
			// before, so a server that keeps disagreeing cannot keep this going.
			resyncs = 0;

		if ( start >= file.size || ( start > 0 && !filekey ) ||
			// Or one written for bytes of another size. A checkpoint lasts
			// across a reload now, and the bytes sent are the file as rewritten
			// for its EXIF, which another version of the EXIF module may write
			// differently. Resuming would put the tail of these bytes after the
			// head of those, and the sizes would still agree at the end.
			( start > 0 && job.stashTotal && job.stashTotal !== file.size ) ||
			// Or one written for bytes that have been rewritten since, as an
			// edit to the coordinates rewrites them. Two such rewrites are the
			// same size, so the size alone cannot tell them apart. Found in
			// review on 2026-10-17. A reload resumed into the head of the old
			// bytes, and the photograph went out with the coordinates the user
			// had just corrected. A checkpoint older than this mark is good
			// only for bytes that were never rewritten.
			( start > 0 && ( job.stashGeneration || 0 ) !== generation ) ) {
			// Either a checkpoint past the end of the file, or one that says
			// "continue at byte 5242880" while holding no filekey to continue
			// INTO. The API answers the second with `filekeyneeded: Must supply
			// a "filekey" when "offset" is non-zero`, and it answers it every
			// time, so the file would retry for ever. Reported 2026-08-24.
			start = 0;
			filekey = '';
			job.filekey = null;
			job.offset = 0;
			job.stashedSize = 0;
			saveJob( job );
		}

		// Only a file the server cannot assemble inside one request is worth
		// putting through the job queue.
		var wantAsync = file.size > ASYNC_BYTES,
			sendData = wantAsync ? $.extend( { async: 1 }, data ) : data;

		// The end of a transfer over a piece Commons did not keep. Its answer
		// goes no further, since the key it names holds a copy of the first
		// piece, and stashFile() takes an answer with a key and a warning for
		// a whole file. The file is sent again from its start.
		function notStored() {
			job.filekey = null;
			job.offset = 0;
			job.stashedSize = 0;
			saveJob( job );
			deferred.reject( 'stashfailed', { error: { code: 'stashfailed',
				info: 'Commons did not keep a piece of this file' } } );
		}

		function step() {
			var end = Math.min( start + chunkBytes(), file.size ),
				chunkBegan = Date.now();

			function landed( result ) {
				var up = ( result && result.upload ) || {};
				if ( aborted ) {
					// Before anything is written. Undo hands the same job back
					// to the queue, and a transfer started then owns its
					// checkpoint, so this one may not write it or go on.
					return;
				}
				resyncs = 0;
				logEvent( 'chunk', {
					from: start,
					to: end,
					bytes: humanBytes( end - start ),
					seconds: ( ( Date.now() - chunkBegan ) / 1000 ).toFixed( 1 ),
					result: up.result || 'Continue',
					serverOffset: typeof up.offset === 'number' ? up.offset : undefined
				}, job.meta.filename );
				// A piece answered with a warning was not stored, and nor was
				// one answered under another key than the session it was sent
				// into, whatever offset is missing from the answer. Taking them
				// as stored is how a file under a name Commons warns about was
				// recorded whole while the stash held its first piece. Found in
				// review on 2026-10-24, see pieces in stashFile().
				if ( up.result === 'Warning' || ( end < file.size && start > 0 &&
					up.filekey && up.filekey !== filekey ) ) {
					notStored();
					return;
				}
				filekey = up.filekey || filekey;
				if ( !filekey && end < file.size ) {
					// The server took the chunk and did not say under which key
					// to continue. It happens when the answer is a warning:
					// mediawiki.api treats a warning on a middle chunk as
					// success, and the answer need not carry a filekey. Writing
					// the offset anyway is what produced the checkpoint above.
					job.filekey = null;
					job.offset = 0;
					job.stashedSize = 0;
					saveJob( job );
					deferred.reject( 'stashfailed', result );
					return;
				}
				// Where the SERVER wants the next byte. Counting it ourselves
				// is how one lost answer becomes an offset mismatch that fails
				// the whole file; bigChunkedUpload re-syncs on it too.
				start = ( typeof up.offset === 'number' && up.offset > start ) ?
					up.offset : end;
				// The checkpoint: written before the next chunk leaves, and only
				// while the bytes it stands for are still the file's. Written
				// after an edit, it put back the filekey the edit had dropped.
				if ( ( job.bytesGeneration || 0 ) === generation ) {
					// When the stash this key names was made, which for a half
					// sent file is its first chunk, since Commons times the
					// stash from there, and for a whole one is when it was put
					// together under a key of its own. See checkOldStashes().
					if ( job.filekey !== filekey ) {
						job.stashedAt = Date.now();
					}
					job.filekey = filekey;
					job.offset = start < file.size ? start : 0;
					job.stashTotal = file.size;
					job.stashGeneration = generation;
				}
				// How much was actually sent, so that publishing can refuse a
				// stash that does not hold the whole file.
				job.stashedSize = start >= file.size ? file.size : 0;
				saveJob( job );
				if ( start >= file.size ) {
					deferred.resolve( result );
				} else {
					step();
				}
			}

			current = api.uploadChunk(
				file, $.extend( { stash: true }, sendData ), start, end, filekey,
				CHUNK_RETRIES
			);
			// The fraction of the whole file, which mediawiki.api has already
			// worked out from where this chunk starts and ends. Found in review
			// on 2026-10-17. Reporting the end of the chunk instead put the bar
			// at the end of each chunk the moment it began, 80% for half a
			// minute on a 40 MiB file, and left the log with no rate to show.
			current.progress( function ( fraction ) {
				deferred.notify( fraction );
			} );
			current.done( function ( result ) {
				var up = ( result && result.upload ) || {};
				if ( up.result === 'Poll' ) {
					// The server took the chunk and queued the work. Nothing is
					// finished until it says so.
					pollUpload( up.filekey || filekey, function ( stage ) {
						logEvent( job.meta.filename + ': server is ' + stage );
					}, job, function () {
						return aborted;
					} ).then( landed, function ( code, result2 ) {
						deferred.reject( code, result2 );
					} );
					return;
				}
				landed( result );
			} ).fail( function ( code, result ) {
				var up = result && result.upload,
					// Where the server says the file has got to, given when it
					// refuses a chunk sent to the wrong place.
					said = Number( result && result.error && result.error.offset );
				if ( aborted ) {
					return;
				}
				if ( up && up.result === 'Warning' ) {
					// Not stored, as in landed().
					notStored();
					return;
				}
				if ( up && up.result === 'Poll' && end >= file.size ) {
					// The last piece of a file put together in the job queue,
					// refused by mediawiki.api only for the warnings it carries.
					// The key it names is the session's, which holds the pieces
					// and not the file, and was recorded as the whole file. It is
					// waited for as an answer without warnings is, and the status
					// says the file's own key and its warnings.
					pollUpload( up.filekey || filekey, function ( stage ) {
						logEvent( job.meta.filename + ': server is ' + stage );
					}, job, function () {
						return aborted;
					} ).then( landed, function ( code2, result2 ) {
						deferred.reject( code2, result2 );
					} );
					return;
				}
				if ( up && up.filekey && end >= file.size ) {
					// A warning raised by the FINAL chunk still means every byte
					// arrived, since every piece goes with ignorewarnings and the
					// answer is the file put together, under a key of its own.
					// Clear the checkpoint, or "Publish anyway" would send the
					// whole file again.
					job.filekey = up.filekey;
					job.offset = 0;
					job.stashedSize = file.size;
					job.stashedAt = Date.now();
					saveJob( job );
				} else if ( up && up.filekey &&
					( job.bytesGeneration || 0 ) === generation ) {
					// A chunk that failed part way through ALSO comes back with
					// a filekey, and clearing the offset for it declared half a
					// file finished: a 15 MB photograph was published as its
					// first 5 MB chunk on 2026-08-24. Keep the checkpoint so
					// the rest is sent, and never call this stash complete.
					if ( job.filekey !== up.filekey ) {
						job.stashedAt = Date.now();
					}
					job.filekey = up.filekey;
					job.offset = typeof up.offset === 'number' ? up.offset : start;
					job.stashTotal = file.size;
					job.stashGeneration = generation;
					job.stashedSize = 0;
					saveJob( job );
				} else if ( code === 'stashfailed' && filekey && resyncs < 2 &&
					said > start && said <= end && said < file.size ) {
					// The chunk was stored and its answer lost, so sending it
					// again at the same place is refused with "Invalid chunk
					// offset" and the place the server has really reached. That
					// is the lost answer the re-sync in landed() was meant for,
					// and it never saw it, because a refusal is not a success.
					// Found in review on 2026-10-17. The file was sent again
					// from its first byte while a good session sat on the
					// server, 75 MiB sent for a 40 MiB file. Only ever forward,
					// never past what this transfer has sent, and never to the
					// last byte, because a finished file has to say so itself.
					resyncs++;
					logEvent( 'chunk offset re-synced', { from: start, to: said },
						job.meta.filename );
					start = said;
					if ( ( job.bytesGeneration || 0 ) === generation ) {
						job.filekey = filekey;
						job.offset = start;
						job.stashTotal = file.size;
						job.stashGeneration = generation;
					}
					job.stashedSize = 0;
					saveJob( job );
					step();
					return;
				} else if ( end >= file.size && filekey && resyncs < 2 && isNaN( said ) &&
					( code === 'stashfailed' || stashNotFound( code ) ) ) {
					// The last piece was stored and its answer lost, and
					// mediawiki.api sent it again a second later into a session
					// Commons had finished, which refuses it as complete while
					// the file is put together and as not found once it has
					// been. Found in review on 2026-10-24. The file was sent
					// again from its first byte, two gigabytes for a long video,
					// while the file sat put together under the key the
					// session's status hands back. The question asked when a
					// transfer starts is asked here too, and counted with the
					// re-syncs, so a server that keeps saying go on cannot keep
					// this going. Put together, the file is taken as it is.
					// Still taking pieces, it goes on from there. Forgotten or
					// failed, it is sent again.
					resyncs++;
					current = pollUpload( filekey, function ( stage ) {
						logEvent( job.meta.filename + ': server is ' + stage );
					}, job, function () {
						return aborted;
					} );
					current.then( function ( polled ) {
						var done = ( polled && polled.upload ) || {};
						if ( aborted ) {
							return;
						}
						if ( done.result === 'Success' && done.filekey ) {
							logEvent( 'it had been put together already', {},
								job.meta.filename );
							landed( polled );
							return;
						}
						if ( typeof done.offset === 'number' && done.offset >= start &&
							done.offset < file.size ) {
							start = done.offset;
							step();
							return;
						}
						deferred.reject( code, result );
					}, function ( code2, result2 ) {
						if ( !aborted ) {
							deferred.reject( code2 === 'missingresult' ? 'stashfailed' : code2,
								result2 );
						}
					} );
					return;
				}
				deferred.reject( code, result );
			} );
		}

		// A file the server puts together may have been put together already.
		// Found 2026-10-23. A 2 GB video was closed while Commons assembled
		// it, which takes minutes and writes no checkpoint, so the reload
		// sent its last piece again into a session Commons had finished. That
		// was refused, and the whole file went again from its first byte,
		// though the assembled file was in the stash under the key the
		// session's status hands back. So the session is asked first. Still
		// taking pieces, it carries on from where the server has got to, and
		// finished, its file is taken as it is. A session Commons has
		// forgotten, as it does a day after its last word although a stash
		// lasts two, or one that failed, cannot be carried on, and is
		// answered as stashfailed, which sends the file again.
		if ( wantAsync && start > 0 && filekey ) {
			current = pollUpload( filekey, function ( stage ) {
				logEvent( job.meta.filename + ': server is ' + stage );
			}, job, function () {
				return aborted;
			} );
			current.then( function ( result ) {
				var up = ( result && result.upload ) || {};
				if ( aborted ) {
					return;
				}
				if ( up.result === 'Success' && up.filekey ) {
					logEvent( 'it had been put together already', {}, job.meta.filename );
					// Only for the bytes it was made from, as in landed().
					if ( ( job.bytesGeneration || 0 ) === generation ) {
						job.filekey = up.filekey;
						job.offset = 0;
						job.stashedAt = Date.now();
					}
					job.stashedSize = file.size;
					saveJob( job );
					deferred.resolve( result );
					return;
				}
				if ( typeof up.offset === 'number' && up.offset > start &&
					up.offset < file.size ) {
					start = up.offset;
				}
				step();
			}, function ( code, result ) {
				if ( !aborted ) {
					deferred.reject( code === 'missingresult' ? 'stashfailed' : code, result );
				}
			} );
		} else {
			step();
		}

		return deferred.promise( { abort: function () {
			// The flag first, since aborting the request can answer at once.
			// Then the rejection, so the transfer ends even when the request
			// being aborted had already failed and mediawiki.api is sending it
			// again out of reach, where aborting it does nothing. The
			// checkpoint is left as it is, still good for the chunks stored.
			aborted = true;
			if ( current && current.abort ) {
				current.abort();
			}
			deferred.reject( 'aborted' );
		} } );
	}

	function stash( job ) {
		var deferred = $.Deferred(),
			aborted = false,
			inner = null;
		// Asked BEFORE anything is sent. A file that changed while its metadata
		// was being typed would otherwise be found out one chunk at a time,
		// after the bytes it no longer holds had already crossed the wire.
		usableBytes( job ).then( function ( state ) {
			if ( aborted ) {
				deferred.reject( 'aborted' );
				return;
			}
			if ( state === 'repaired' ) {
				logEvent( 'changed on disk, read again before sending', {
					size: blobs[ job.id ] ?
						humanBytes( blobs[ job.id ].size ) : undefined
				}, job.meta.filename );
			}
			fileForUpload( job ).then( function ( file, bytesGeneration ) {
				if ( aborted ) {
					deferred.reject( 'aborted' );
					return;
				}
				// Edited while its head was being rewritten, so these bytes are
				// already not the file's. Nothing is sent, and the attempt ends
				// with no key, which processJob() and prestashJob() take for an
				// edit made while the file went up and send it again, without
				// counting a try. The count only ever goes up, see
				// syncExifCoords(), so they always see it.
				if ( bytesGeneration !== undefined &&
					( job.bytesGeneration || 0 ) !== bytesGeneration ) {
					logEvent( 'changed while it was being prepared, nothing was sent', null,
						job.meta.filename );
					deferred.resolve( { filekey: null, warnings: null } );
					return;
				}
				inner = stashFile( job, file, bytesGeneration );
				inner.then( deferred.resolve, function ( code, result ) {
					classifyStashFailure( job, file, code, result, deferred );
				}, deferred.notify );
			}, function ( reason ) {
				deferred.reject( reason );
			} );
		}, function () {
			logEvent( 'changed on disk, nothing was sent', null,
				job.meta.filename );
			noteBytesChanged( job );
			deferred.reject( 'filechanged' );
		} );
		return deferred.promise( { abort: function () {
			aborted = true;
			// Call the TRANSFER's aborter, not whatever is in the map. ProcessJob
			// stores this very function there, so reading the map again made it
			// call itself until the stack blew and the row could never be removed.
			if ( inner && inner.abort ) {
				inner.abort();
			}
			deferred.reject( 'aborted' );    // or the queue slot is never freed
		} } );
	}

	/**
	 * The warnings a transfer brought back that still apply to the file.
	 *
	 * Commons warns about the name the bytes were sent under, and a file can
	 * be renamed while they go up. Found 2026-10-23. A file whose name had
	 * been deleted twice before was renamed while it went up, as its own row
	 * suggests, and the warnings about the old name were written back over
	 * the clean slate the rename had left. It stopped on a decision about a
	 * name it no longer had, and "Publish anyway" then waived whatever
	 * Commons had to say about the new one. Under another name only a
	 * duplicate still applies, since it is about the bytes, and Commons asks
	 * about the new name itself when the file is published. Warnings kept
	 * with no name, as every queue kept them before this, are believed,
	 * because nothing tells a stale one apart.
	 *
	 * @param {Object|null} warnings
	 * @param {string} [sentAs] The name the bytes were sent under
	 * @param {string} name The name the file has now
	 * @return {Object|null}
	 */
	function stillWarned( warnings, sentAs, name ) {
		if ( !warnings || sentAs === undefined || sentAs === name ) {
			return warnings;
		}
		var kept = null;
		[ 'duplicate', 'duplicate-archive' ].forEach( function ( key ) {
			if ( warnings[ key ] !== undefined ) {
				kept = kept || {};
				kept[ key ] = warnings[ key ];
			}
		} );
		return kept;
	}

	function stashFile( job, file, bytesGeneration ) {
		var began = Date.now(),
			data = {
				filename: job.meta.filename,
				// Warnings are wanted here, not suppressed: a duplicate or a
				// taken name should be visible BEFORE the file is published.
				// Sent in one request, the file is stashed whole under the
				// warning, see pieces below for a file sent in several.
				ignorewarnings: false
			},
			promise;

		var chunk = chunkBytes(),
			// Every piece goes with ignorewarnings, as UploadWizard sends them.
			// Commons looks at the name before it adds a piece, and with a
			// warning to give and no ignorewarnings it answers the warning
			// instead, under a new key holding a copy of the first piece, and
			// stores nothing. Found 2026-10-24. Under a name Commons warns
			// about, a name deleted before, a new version of one's own file,
			// the same name with another extension, every piece was answered
			// that way, the last key held the first 32 MiB and was recorded as
			// the whole file, and "Publish anyway" published it cut short.
			// Nothing is published by a stash request, and the warnings still
			// come back with each answer, the last one carrying them all.
			pieces = $.extend( {}, data, { ignorewarnings: true } );
		if ( file.size > chunk && typeof api.uploadChunk !== 'function' ) {
			// Should not happen, but uploadChunk is marked private in
			// mediawiki.api; if it ever goes away, fall back to the supported
			// call and lose only the mid-file checkpointing.
			promise = api.chunkedUpload( file, $.extend( { stash: true }, pieces ),
				chunk, CHUNK_RETRIES );
		} else if ( file.size > chunk ) {
			// Chunk by hand rather than with api.chunkedUpload(), for one
			// reason: the filekey and the byte offset have to be written to
			// IndexedDB after EVERY chunk. That is what lets a 700 MB file
			// interrupted by shutting the machine down carry on from the chunk
			// it reached instead of starting the file again.
			promise = resumableChunkedStash( job, file, pieces, bytesGeneration );
		} else {
			promise = api.upload( file, $.extend( { stash: true }, data ) );
		}
		// Not put in aborters. processJob and prestashJob keep stash()'s abort
		// there, which reaches this one through inner.abort and also frees
		// the transport. Found in review on 2026-10-17. This line replaced it
		// once the bytes were ready, so removing a row reached only the
		// transfer, and a chunk mediawiki.api was sending again went on with
		// the rest of the file while the queue slot stayed taken.
		logHeader();
		logEvent( 'stash start', {
			size: humanBytes( file.size ),
			chunk: file.size > chunk ? humanBytes( chunk ) : 'one request',
			pieces: file.size > chunk ? Math.ceil( file.size / chunk ) : 1,
			async: file.size > ASYNC_BYTES ? 'yes' : undefined,
			resumeAt: job.offset || undefined,
			exif: exifCoordEdits( job ) ? 'coordinates written' : undefined
		}, job.meta.filename );
		var lastTick = began,
			lastDone = 0,
			rate = 0;
		promise.progress( function ( fraction ) {
			if ( typeof fraction !== 'number' ) {
				return;
			}
			if ( rows[ job.id ] ) {
				rows[ job.id ].setProgress( fraction * 100 );
			}
			// The rate is measured over the gap between two ticks rather than
			// over the whole transfer, so it shows the line slowing down
			// instead of averaging it away.
			var now = Date.now(),
				done = Math.round( fraction * file.size );
			if ( now - lastTick > 400 ) {
				// Not below zero. A chunk sent again may report from its own
				// first byte again, and a bar that steps back is honest, but a
				// negative rate in the log is not.
				rate = Math.max( 0, ( done - lastDone ) / ( ( now - lastTick ) / 1000 ) );
				lastTick = now;
				lastDone = done;
				logProgress( job, fraction, done, file.size, rate );
			}
		} );

		return promise.then( function ( result ) {
			job.stashedSize = file.size;
			job.stashedAt = Date.now();
			// Whole now, so a checkpoint kept from an earlier session no longer
			// applies. Left behind, it held the file in STASHED without counting
			// as stashed, and Publish sent all of it again.
			job.offset = 0;
			saveJob( job );
			logProgressEnd( job );
			var took = ( Date.now() - began ) / 1000;
			logEvent( 'stash done', {
				seconds: took.toFixed( 1 ),
				rate: ( ( file.size / 1048576 ) / Math.max( took, 0.001 ) ).toFixed( 2 ) +
					'MiB/s',
				filekey: String( result.upload.filekey ).slice( 0, 12 ) + '…'
			}, job.meta.filename );
			// Warnings can come with an answer that succeeds too, the status of
			// a file over 100 MiB that Commons put together in its job queue,
			// which names the duplicate and the taken name as well. Found in
			// review on 2026-10-24. They were thrown away here, so such a file
			// was asked about only when it was published.
			return { filekey: result.upload.filekey, warnings: result.upload.warnings || null,
				// The name they are about, see stillWarned().
				name: data.filename };
		}, function ( code, result ) {
			var up = result && result.upload,
				partial = partialStash( up, file.size );
			// A warning still produces a filekey, and there every byte is
			// already there: keep it and let the user decide.
			if ( up && up.filekey && !partial ) {
				job.stashedSize = file.size;
				job.stashedAt = Date.now();
				job.offset = 0;
				saveJob( job );
				logProgressEnd( job );
				logEvent( 'stash done with warnings', {
					seconds: ( ( Date.now() - began ) / 1000 ).toFixed( 1 ),
					warnings: Object.keys( up.warnings || {} ).join( ',' ) || code
				}, job.meta.filename );
				return $.Deferred().resolve( {
					filekey: up.filekey,
					warnings: up.warnings || null,
					// The name they are about, see stillWarned().
					name: data.filename
				} ).promise();
			}
			logProgressEnd( job );
			logEvent( 'stash failed', {
				code: code,
				info: ( result && result.error && result.error.info ) || undefined,
				partial: partial ? 'yes' : undefined,
				serverOffset: up && up.offset,
				seconds: ( ( Date.now() - began ) / 1000 ).toFixed( 1 )
			}, job.meta.filename );
			return $.Deferred().reject( code, result ).promise();
		} ).promise( { abort: promise.abort } );
	}

	/**
	 * Has this file already landed on Commons?
	 *
	 * A publish that fails at the transport level may well have succeeded on the
	 * server, and retrying it blindly is how a file gets uploaded twice. Ask
	 * before repeating an action that is not idempotent.
	 *
	 * A question that gets no answer is answered null, which is neither yes
	 * nor no. Found 2026-10-24. It was answered no, so a publish that had
	 * landed while the page was closed, asked about by a start-up whose
	 * connection was not back yet, was put back to wait and its name was
	 * checked at once. That check found the photograph the publish had put on
	 * Commons and wrote its version over the one this question tells the
	 * publish apart by, so the row called the name taken by a file of the
	 * user's own, and this question could never say yes about it again.
	 * Before a publish is sent again, null still means what no means, see
	 * processJob().
	 *
	 * @param {Object} job
	 * @return {jQuery.Promise<boolean|null>}
	 */
	function alreadyPublished( job ) {
		return api.get( {
			action: 'query', titles: 'File:' + job.meta.filename,
			prop: 'imageinfo', iiprop: 'user|timestamp|url', formatversion: 2
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
				info = ( page.imageinfo || [] )[ 0 ];
			if ( !info || info.user !== mw.config.get( 'wgUserName' ) ) {
				return false;
			}
			// A file of your own that you are deliberately uploading a NEW
			// version of cannot be recognised by its existence, because it
			// existed before this publish started. Without this, a publish
			// that failed on the way out was answered with the version that
			// was already there, the row went green, and the new file was
			// never sent. The name check recorded which version that was, in
			// the request it was already making.
			if ( job.takenVersion && info.timestamp === job.takenVersion ) {
				logEvent( 'the version on Commons is the one that was already there',
					{ timestamp: info.timestamp }, job.meta.filename );
				return false;
			}
			if ( !info.url ) {
				return true;                 // nothing to check it against
			}
			// The row in the database is not the file. When Commons' storage
			// backend fails part way through a publish, MediaWiki can still
			// write the description page and the whole image record, width,
			// height, sha1 and every EXIF field, because it read all of that
			// out of the stash. The bytes never reach Swift. Asking only
			// whether the record exists therefore answered "published" for a
			// file that gives File not found to every reader, and the queue
			// marked the row green and moved on.
			//
			// upload.wikimedia.org answers with Access-Control-Allow-Origin *,
			// so the one question worth asking can be asked directly.
			return fetch( info.url, { method: 'HEAD', mode: 'cors' } ).then(
				function ( response ) {
					if ( response.ok ) {
						return true;
					}
					// Only an answer that the object is not there says so.
					// Found 2026-10-24. upload.wikimedia.org sends a 503 or a
					// 429 with the same CORS header as a 404, so a media server
					// having a bad minute was read as bytes that never arrived.
					// The file that had landed was sent again in full and
					// published over itself, which Commons refuses for identical
					// bytes, and its row stopped in error. Such an answer is no
					// more evidence than a HEAD that failed.
					if ( response.status !== 404 && response.status !== 410 ) {
						logEvent( 'the media servers would not say whether the bytes arrived',
							{ status: response.status }, job.meta.filename );
						return true;
					}
					// Our own upload, half landed. Sending it again is the
					// repair, and it has to be allowed to write over the
					// record that is already there or the retry stops on the
					// "file exists" warning about itself.
					job.ignorewarnings = true;
					logEvent( 'published without its bytes',
						{ status: response.status }, job.meta.filename );
					return false;
				},
				function () {
					return true;             // a failed HEAD is not evidence
				}
			);
		}, function () {
			return null;
		} );
	}

	/**
	 * @param {Object} job
	 * @param {boolean} [overWarnings] Whether Commons is to be told to ignore
	 *  its warnings, which processJob decides just before, see there
	 * @return {jQuery.Promise}
	 */
	function publish( job, overWarnings ) {
		var big = ( job.stashedSize || 0 ) > ASYNC_BYTES,
			params = {
				filename: job.meta.filename,
				text: buildWikitext( job ),
				comment: uploadSummary( job ),
				ignorewarnings: !!overWarnings
			};
		if ( big ) {
			// Publishing a multi-gigabyte file out of the stash is the other
			// half of the same problem. It is slow enough to lose the request
			// it was asked in.
			params.async = 1;
		}
		// NOT api.uploadFromStash(). It is four lines over postWithEditToken,
		// and the last of them is a .then(), which makes a fresh jQuery
		// promise with no abort on it. So the handle processJob registers for
		// this request was always undefined, the guard that reads it never
		// fired, and binning a row while it published aborted nothing: the
		// file appeared on Commons seconds after the user was told it was
		// gone. Those four lines are reproduced here instead of lost.
		params.filekey = job.filekey;
		params.action = 'upload';
		params.format = 'json';
		// A new object for every request, because mw.Api writes the request's
		// abort signal into the one it is handed. See PUBLISH_WAIT_MS.
		var request = api.postWithEditToken( params, { timeout: PUBLISH_WAIT_MS } ),
			guarded = request.then( function ( result ) {
				// Only an answer that stopped on its warnings needs a decision.
				// Told to ignore them, Commons publishes, or queues the publish
				// of a file over 100 MiB, and still lists what it ignored beside
				// Success or Poll. Found 2026-10-24. "Publish anyway" put the
				// file on Commons and its row stopped in error, asking for a
				// decision about a file that was already there.
				if ( result.upload && result.upload.warnings &&
					result.upload.result !== 'Success' && result.upload.result !== 'Poll' ) {
					return $.Deferred().reject(
						Object.keys( result.upload.warnings )[ 0 ], result ).promise();
				}
				return result;
			} );
		guarded.abort = request.abort;
		if ( !big ) {
			return guarded;
		}
		var chain = guarded.then( null, function ( code, result ) {
			// Commons answers publishfailed when a publish of this same stash
			// is still running, which is what a publish sent again after its
			// answer was lost meets. Found in review on 2026-10-17. It was
			// taken as a refusal, the row stopped in error, and the first
			// publish then put the file on Commons. Waiting on the same
			// filekey is the answer, and checkstatus says if there is no such
			// publish, which ends the wait the usual way.
			if ( code === 'publishfailed' ) {
				logEvent( 'a publish of this file is already running, waiting for it',
					{}, job.meta.filename );
				return { upload: { result: 'Poll' } };
			}
			// Refused in the answer to the request itself, which Commons gives
			// before it queues anything, so this file is not on Commons. Said
			// on the answer for processJob(), which keeps its mark on a file
			// over ASYNC_BYTES refused any other way, since a refusal the check
			// below brings back may be about the check and not the publish,
			// which Commons' job queue may still put up. See publishBegan
			// there. Found in review on 2026-10-25. A publish over 100 MiB
			// refused for a protected name kept its mark until it was sent
			// again, so the stash check never dropped its dead key, every
			// reload asked whether it had landed, and its name was never
			// checked again.
			if ( result && result.error ) {
				result.notQueued = true;
			}
			return $.Deferred().reject( code, result ).promise();
		} ).then( function ( result ) {
			var up = ( result && result.upload ) || {};
			if ( up.result !== 'Poll' ) {
				return result;
			}
			return pollUpload( job.filekey, function ( stage ) {
				logEvent( job.meta.filename + ': server is ' + stage );
			}, job ).then( function ( polled ) {
				var done = ( polled && polled.upload ) || {};
				// Warnings arrive with the poll instead of with the request,
				// and they mean the same thing. A decision is needed.
				if ( done.warnings ) {
					return $.Deferred().reject(
						Object.keys( done.warnings )[ 0 ], polled ).promise();
				}
				return polled;
			} );
		} );
		// .then() makes a new promise and the queue aborts jobs through this.
		chain.abort = request.abort;
		return chain;
	}

	/**
	 * The summary of an upload, and of the captions written after it.
	 *
	 * It names the tool and links its page, so the history of every file
	 * uploaded with it says what put it there and where to read about it, and
	 * those files can be counted from their summaries. A file added by an
	 * earlier version was given 'Batch upload' to carry, and a queue saved then
	 * still holds it, so that one counts as no summary of its own.
	 *
	 * @param {Object} job
	 * @return {string}
	 */
	function uploadSummary( job ) {
		// DOC_PAGE, spelt out. This page is read as wikitext, and a link put
		// together from the name would point at a page named after the code.
		var link = '[[User:Wilfredor/commons-batch-uploader|commons-batch-uploader]]',
			own = String( ( job.meta && job.meta.comment ) || '' ).trim();
		if ( !own || own === 'Batch upload' ) {
			return 'Batch upload using ' + link;
		}
		return own + ' (using ' + link + ')';
	}

	/**
	 * Warnings the user may legitimately wave through.
	 *
	 * `exists` is not one of them. It means a DIFFERENT file already holds that
	 * name, and publishing over it uploads a new version of someone else's
	 * file. That is not a decision to offer behind a button labelled "Publish
	 * anyway"; the name has to change instead.
	 *
	 * @param {Object} warnings
	 * @return {boolean}
	 */
	function overridable( warnings ) {
		// 'exists-normalized' only means another file shares the base name with a
		// different extension, which UploadWizard calls fine in as many words
		// ("to upload a SVG version of a PNG file"). It overwrites nothing, so
		// blocking it stranded a legal upload whose bytes were already sent.
		var blocking = [ 'exists', 'page-exists' ];
		return !Object.keys( warnings || {} ).some( function ( key ) {
			return blocking.indexOf( key ) !== -1;
		} );
	}

	function warningText( warnings ) {
		var out = [];
		Object.keys( warnings || {} ).forEach( function ( key ) {
			var val = warnings[ key ];
			if ( key === 'duplicate' ) {
				out.push( 'duplicate of ' + [].concat( val ).join( ', ' ) );
			} else if ( key === 'exists' ) {
				out.push( 'a file named ' + val + ' already exists' );
			} else if ( key === 'exists-normalized' ) {
				out.push( 'another file is named ' + val +
					', which is the same name with a different extension' );
			} else if ( key === 'was-deleted' ) {
				out.push( 'a file with this name was deleted before' );
			} else {
				out.push( key + ( typeof val === 'string' ? ': ' + val : '' ) );
			}
		} );
		return out.join( '; ' );
	}

	/**
	 * Whether a storage backend failure is worth sending again.
	 *
	 * Commons keeps its files in Swift, and the upload API hands those failures
	 * back as backend-fail-*. Nearly all of them are the storage having a bad
	 * moment: a node out, a rebalance, a datacentre being switched over.
	 * "backend-fail-internal: An unknown error occurred in storage backend
	 * local-swift-codfw" is the one met in the wild, and it is transient
	 * by definition, because nobody can say what it was. It used to fall
	 * through to the dead-end branch and strand the file on a manual Retry,
	 * which is the wrong answer for a batch nobody is watching.
	 *
	 * The exceptions are the codes that describe the FILE or the REQUEST rather
	 * than the storage. Sending those again transfers the bytes a second time
	 * to be refused for the same reason, and on a batch of large photographs
	 * that is an expensive way to reach the same answer.
	 *
	 * @param {string} code
	 * @return {boolean}
	 */
	function backendRetryable( code ) {
		var aboutTheFile = [
			'backend-fail-alreadyexists',    // a real conflict, not a hiccup
			'backend-fail-notsame',
			'backend-fail-notexists',
			'backend-fail-maxsize',          // it will be too big next time too
			'backend-fail-invalidpath',
			'backend-fail-contenttype',
			'backend-fail-batchsize',
			'backend-fail-usable'            // permissions, or containers missing
		];
		return /^backend-fail-/.test( String( code ) ) &&
			aboutTheFile.indexOf( String( code ) ) === -1;
	}

	/**
	 * A stash exception is usually the storage having a bad moment, wrapped.
	 *
	 * The API answers `uploadstash-exception` for anything thrown while the
	 * bytes are being put in the stash, and what threw is in the message, not
	 * in the code. What arrived in the wild, on a 67 MiB photograph on
	 * 28 September 2026: "Could not store upload in the stash
	 * (UploadStashFileException): An unknown error occurred in storage backend
	 * local-swift-codfw". That is the same Swift hiccup backendRetryable
	 * already knows by heart, only wrapped where the code cannot see it, so it
	 * was refused at the first attempt and the file was stranded on a manual
	 * retry in the middle of a batch.
	 *
	 * The ones not worth sending again are about who is asking rather than
	 * about the storage, and they say so in the message.
	 *
	 * @param {string} info The error info from the API
	 * @return {boolean}
	 */
	function stashExceptionRetryable( info ) {
		return !/not logged in|wrong owner|belongs to another|different user/i
			.test( String( info || '' ) );
	}

	/**
	 * Whether Commons says the stash this file was sent to is not there.
	 *
	 * Its cleanup clears the stash two days after a file was sent to it,
	 * and that is the answer a publish or a resume gets afterwards. Found
	 * 2026-10-17. No list here knew the code, so the dead filekey was kept,
	 * and every Retry published it again and got the same answer. Older
	 * MediaWiki gives the second name.
	 *
	 * @param {string} code
	 * @return {boolean}
	 */
	function stashNotFound( code ) {
		return code === 'uploadstash-file-not-found' || code === 'stashedfilenotfound';
	}

	function retryable( code, info ) {
		// A stash that expired is recoverable by definition. The bytes are
		// still on this disk. Dropping the filekey and sending them again is
		// exactly what should happen, so these belong here rather than in the
		// dead-end branch that only offers a manual retry button.
		var stashGone = code === 'stashfailed' || code === 'stashnosuchfilekey' ||
			code === 'stasherror' || code === 'badtoken' || stashNotFound( code ) ||
			// A resume that had an offset but no key to resume into. The
			// checkpoint is dropped with it, so the retry starts the file.
			code === 'filekeyneeded' ||
			// Not an error from the wiki. Our own check, refusing to publish a
			// stash that does not hold the whole file. The bytes are on this
			// disk, so sending them again is exactly what should happen.
			code === 'stashtruncated' ||
			// The file changed on disk and the new version has been read back
			// from the same path. There ARE bytes to send; they are simply not
			// the ones the half-finished stash holds, which adoptBytes() has
			// already dropped. 'filechanged', its opposite, is deliberately not
			// here: nothing about the disk changes by waiting five seconds, and
			// the whole ladder spent failing identically is what this error
			// looked like the first time.
			code === 'filerefreshed';
		return stashGone || backendRetryable( code ) ||
			( code === 'uploadstash-exception' && stashExceptionRetryable( info ) ) ||
			code === 'ratelimited' || code === 'http' ||
			// By its start. MediaWiki puts the class of what was thrown after
			// it, so the bare code never arrives. Found in review on
			// 2026-10-17. A chunk that hit the same Swift hiccup as
			// backend-fail-internal came back as
			// internal_api_error_MediaWiki\Upload\Exception\UploadChunkFileException,
			// and a database lock as internal_api_error_DBQueryError, and both
			// stopped the file at the first try. Sent again within the usual
			// number of tries, like any other failure of the wiki's own.
			/^internal_api_error/.test( String( code ) ) ||
			code === 'maxlag' || code === 'readonly' ||
			/^(0|5\d\d)$/.test( String( code ) );
	}

	/**
	 * Ask the server how big the stashed file is, and refuse to publish half of one.
	 *
	 * The belt to the braces above. Whatever else goes wrong between the last
	 * chunk and the publish call, a stash that does not hold every byte must
	 * never become a file page. The check costs one small request per file and
	 * is skipped only when there is nothing to compare against.
	 *
	 * @param {Object} job
	 * @param {string|null} [filekey] The key to ask about, when it is not yet
	 *  the job's, as for a stash made in the same attempt
	 * @return {jQuery.Promise} rejected with 'stashtruncated' when it is short
	 */
	function verifyStash( job, filekey ) {
		var expected = job.stashedSize,
			key = filekey === undefined ? job.filekey : filekey;
		if ( !key || !expected ) {
			return $.Deferred().resolve().promise();
		}
		return api.get( {
			action: 'query', prop: 'stashimageinfo', siifilekey: key,
			siiprop: 'size', formatversion: 2
		} ).then( function ( data ) {
			var info = ( ( data.query || {} ).stashimageinfo || [] )[ 0 ];
			if ( info && typeof info.size === 'number' && info.size !== expected ) {
				logEvent( job.meta.filename + ': stash holds ' + info.size +
					' of ' + expected + ' bytes, sending it again' );
				return $.Deferred().reject( 'stashtruncated' ).promise();
			}
			return null;
		}, function ( code ) {
			// A stash that is not there any more cannot be published from, and
			// saying so here costs one small request instead of a publish that
			// fails the same way. The bytes are on this disk.
			if ( stashNotFound( code ) ) {
				return $.Deferred().reject( code ).promise();
			}
			// The server would not say. Publishing is still the user's
			// instruction, and the checks above already refuse a partial stash.
			return null;
		} );
	}

	/*
	 * Stashes that may have been cleared since they were sent.
	 *
	 * Found 2026-10-23. Nothing recorded when a file reached the stash, so a
	 * batch sent ahead of time on a Friday still said "Already uploaded,
	 * waiting to be published" on the Monday, after Commons had cleared it.
	 * A file whose bytes were not kept was offered no way to find it again,
	 * and one whose bytes were kept was not sent again ahead of time. Each
	 * was found out only at its own turn to publish, one at a time, with
	 * every file below it waiting.
	 *
	 * Commons keeps a stash for two days and clears it in a periodic sweep,
	 * so an older one may still be there, and sending it again by its age
	 * alone would send bytes the server already holds. Older ones, and the
	 * ones kept before the time was recorded, are asked about instead, all
	 * at once and at most once an hour, and only those Commons no longer has
	 * are dropped. The listing of the user's own stash answers that for a
	 * whole batch in one request. prop=stashimageinfo cannot, because one
	 * key it cannot find fails the whole request, and two days on most of
	 * a batch's keys are gone.
	 *
	 * stashedAt is read only beside the key it was written with, and every
	 * new key writes its own, so a key dropped anywhere leaves nothing that
	 * can be read. Publishing still checks each stash, see verifyStash().
	 */
	var STASH_KEPT_MS = 48 * 60 * 60 * 1000,
		STASH_ASK_MS = 60 * 60 * 1000,
		stashAskedAt = 0,
		stashAsking = false,
		// How long after stashAskedAt the next listing may go. An hour after a
		// listing that answered, and the waits an upload backs off by after one
		// that did not, counted in stashTries. Found 2026-10-24. A listing
		// refused at start-up, under a login that had gone before the check of
		// it answered, or dropped while the connection came back, held the next
		// one off for an hour, and every cleared stash was found out at its own
		// turn to publish again, one at a time.
		stashWait = STASH_ASK_MS,
		stashTries = 0;

	/**
	 * Whether this file holds a key Commons may have cleared, and nothing is using it.
	 *
	 * Not a file whose publish was sent and never heard back from. Publishing
	 * empties the stash too, so a key missing from the listing does not say
	 * that file has to be sent again, and the check before its next publish
	 * asks whether it landed, which is the question that does.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function stashUnsure( job ) {
		var age = Date.now() - job.stashedAt;
		return !!job.filekey && !job.cancelled && !prestashing[ job.id ] &&
			!job.publishBegan &&
			( job.state === STATES.NEW || job.state === STATES.STASHED ||
				job.state === STATES.ERROR ) &&
			!( job.stashedAt && age >= 0 && age < STASH_KEPT_MS );
	}

	/**
	 * Every key in the user's stash on Commons, as a set.
	 *
	 * @param {Object} from Where the listing carries on from
	 * @param {Object} there The keys found so far
	 * @return {jQuery.Promise<Object>}
	 */
	function stashedKeys( from, there ) {
		return api.get( $.extend( { action: 'query', list: 'mystashedfiles',
			msflimit: 'max', formatversion: 2 }, from ) ).then( function ( data ) {
			( ( data.query || {} ).mystashedfiles || [] ).forEach( function ( item ) {
				there[ item.filekey ] = true;
			} );
			return data[ 'continue' ] ? stashedKeys( data[ 'continue' ], there ) : there;
		} );
	}

	/** Ask Commons about the stashes that may be gone, and drop the ones that are. */
	function checkOldStashes() {
		if ( stashAsking || sessionLost || Date.now() - stashAskedAt < stashWait ||
			!jobs.some( stashUnsure ) ) {
			return;
		}
		stashAsking = true;
		stashAskedAt = Date.now();
		stashedKeys( {}, {} ).then( function ( there ) {
			stashWait = STASH_ASK_MS;
			stashTries = 0;
			// Each file is asked again, since one may have been picked up or
			// sent again while the question was out.
			var gone = jobs.filter( function ( job ) {
				return stashUnsure( job ) && !there[ job.filekey ];
			} );
			gone.forEach( function ( job ) {
				job.filekey = null;
				job.offset = 0;
				job.stashedSize = 0;
				job.stashedAt = 0;
				logEvent( 'Commons has cleared the copy that was sent to it', {},
					job.meta.filename );
				setState( job, job.state === STATES.STASHED ? STATES.NEW : job.state );
			} );
			if ( gone.length ) {
				pump();
			}
		}, function () {
			// Not an answer, so not kept as one. Nothing is dropped from a
			// listing that did not arrive whole, and pump() runs on every
			// keystroke, so the next one waits as an upload would.
			stashWait = BACKOFF[ Math.min( stashTries, BACKOFF.length - 1 ) ];
			stashTries++;
		} ).always( function () {
			stashAsking = false;
		} );
	}

	function processJob( job ) {
		running++;
		// One file, once: the flag got this job past a paused queue and must
		// not keep doing it after this attempt.
		//
		// Remembered, though. A refusal this code calls recoverable, a rate
		// limit or a 5xx, puts the job back to NEW with a backoff and expects
		// the queue to pick it up again, and a waiting queue picks up nothing
		// that is not asked for. Without this, one flaky answer quietly drops
		// a file out of a ticked group and it never goes at all.
		//
		// Remembered where a hand can still take it back, see askedNow. Found
		// 2026-10-23. It was kept inside this attempt, out of reach, so a file
		// unticked while its bytes went up, which is how a request is taken
		// back, was asked for again by the retry its failure was given, and
		// published seconds later with the queue waiting and its box empty.
		askedNow[ job.id ] = !!job.publishNow;
		if ( job.publishNow ) {
			job.publishNow = false;
			saveJob( job );
		}
		// Whether this attempt began as a request by name, which the check
		// when the bytes land compares with what a hand has left of it.
		var askedByName = askedNow[ job.id ];
		// This attempt has sent nothing yet, so while its stash is checked the
		// row can still be binned. See beyondRecall().
		delete publishSent[ job.id ];
		setState( job, fullyStashed( job ) ? STATES.PUBLISHING : STATES.UPLOADING );

		// Which version of this file's bytes we are about to put on Commons.
		// syncExifCoords bumps it when the photograph itself has to change.
		var sentGeneration = job.bytesGeneration || 0;
		var chain,
			// This attempt's own word that its row was binned, which Undo cannot
			// take back. `cancelled` alone was not enough, because Undo clears
			// it. Found 2026-10-23. A row binned while its stash was being
			// checked and put back with Undo before the answer came was then
			// published by the attempt it had been taken from, while the queue
			// started a second attempt for the same file. Once it is set,
			// nothing this attempt hears afterwards is acted on.
			stopped = false;
		if ( fullyStashed( job ) ) {
			chain = verifyStash( job ).then( function () {
				return { filekey: job.filekey, warnings: job.warnings };
			} );
		} else {
			// A stash made in this attempt is asked about as well. Found in
			// review on 2026-10-24. Only a stash the attempt began with was,
			// so a file sent in pieces under a name Commons warns about went
			// out after "Publish anyway" as its first piece. It costs one
			// small request, and it is the only look at what Commons holds.
			var sending = stash( job );
			chain = sending.then( function ( res ) {
				return verifyStash( job, res.filekey ).then( function () {
					return res;
				} );
			} );
			chain.abort = sending.abort;
		}
		// stash() wraps the whole preparation, not just the transfer, so this
		// is the handle that can stop a job during the EXIF rewrite too. It is
		// put in place even with nothing to abort, as while the stash is being
		// checked, because it is also what tells this attempt it was stopped.
		var stop = function () {
			stopped = true;
			if ( chain.abort ) {
				chain.abort();
			}
		};
		aborters[ job.id ] = stop;

		// Telling Commons to ignore its warnings tells it to publish over
		// whatever holds the name, and the warnings saved from the transfer
		// say nothing about a name taken since. So who holds it is asked
		// here, just before, and only a free name or a file that is the
		// user's own lets the answer through. A question that gets no
		// answer lets Commons ask its own instead. Not asked for bytes that
		// are no longer the file's, which the next step sends again at once.
		chain.then( function ( res ) {
			if ( !job.ignorewarnings || job.cancelled ||
				( job.bytesGeneration || 0 ) !== sentGeneration ) {
				return res;
			}
			var name = job.meta.filename;
			return titleHolder( name ).then( function ( holder ) {
				res.holder = holder;
				res.holderOf = name;
				return res;
			}, function () {
				return res;
			} );
		} ).then( function ( res ) {
			if ( job.cancelled || stopped ) {
				return $.Deferred().reject( 'cancelled' ).promise();
			}
			if ( ( job.bytesGeneration || 0 ) !== sentGeneration ) {
				// The file was edited while these bytes were going up, so what
				// is in the stash is not what this row now says.
				job.filekey = null;
				job.offset = 0;
				job.stashedSize = 0;
				job.error = null;
				logEvent( 'the file changed while it was being sent, sending it again',
					{}, job.meta.filename );
				// Asked for by name, it is still asked for, since a waiting
				// queue sends nothing else. Found 2026-10-23. A Location
				// corrected while this attempt sent the file put it back here
				// without its request, so after "Publish the ticked files" it
				// sat on the server for good while the files below it went.
				job.publishNow = !!askedNow[ job.id ];
				setState( job, STATES.NEW );
				return $.Deferred().reject( 'restaged' ).promise();
			}
			job.filekey = res.filekey;
			// Only what still applies to the name the file has now.
			job.warnings = stillWarned( res.warnings, res.name, job.meta.filename );
			if ( job.warnings && !job.ignorewarnings ) {
				// Stop here on purpose: publishing a duplicate wastes a review.
				job.error = 'Needs a decision, ' + warningText( job.warnings );
				clearStaleCode( job );
				setState( job, STATES.ERROR );
				return $.Deferred().reject( 'warnings' ).promise();
			}
			// The answer counts for the name the file still has, and while the
			// user still says yes. Without one, Commons is not told to ignore
			// anything and asks its own questions.
			var over = !!job.ignorewarnings && res.holderOf === job.meta.filename;
			if ( over && res.holder === 'other' ) {
				// Found in review on 2026-10-17. "Publish anyway" on a taken
				// name uploaded a new version over a stranger's photograph,
				// and a yes given to a duplicate went over a file that took
				// the name afterwards. Only a new name gets this file past it.
				job.nameTaken = true;
				job.takenOwn = false;
				job.warnings = { exists: job.meta.filename };
				job.error = 'Needs a decision, ' + warningText( job.warnings ) +
					', and somebody else uploaded it';
				clearStaleCode( job );
				setState( job, STATES.ERROR );
				return $.Deferred().reject( 'warnings' ).promise();
			}
			// Asked again now that the bytes are there, as pump() asked before
			// they went. Found 2026-10-23. This attempt's own transfer leaves
			// the row open, as sending ahead of time does, for as long as the
			// file takes to go up, and an edit made in that time was published
			// as it stood the moment the bytes landed. A description cut
			// mid-word, a name half retyped, a licence switched to another
			// template with its box still empty. So the file waits on the
			// server until it can go, and then goes through the stash check
			// with its row sealed from the start. Pause is not asked. It stops
			// what has not started, and never stopped an attempt under way.
			var asNow = {};
			Object.keys( job ).forEach( function ( key ) {
				asNow[ key ] = job[ key ];
			} );
			asNow.state = STATES.STASHED;
			// A request a hand took back while the bytes went up is asked
			// about, though, when the queue is waiting and nothing else would
			// send the file. Found 2026-10-24. A file asked for by name and
			// unticked during this attempt's own transfer was published the
			// moment its bytes landed, while the same untick stops a file that
			// is being sent ahead of time. An attempt the running queue started
			// still goes.
			var withdrawn = askedByName && !askedNow[ job.id ] && paused;
			if ( withdrawn || !eligible( asNow ) ) {
				job.publishNow = !!askedNow[ job.id ];
				setState( job, STATES.STASHED );
				logEvent( withdrawn ?
					'no longer asked for when its bytes landed, so it waits on the server' :
					'changed while it was being sent, so it waits on the server',
				{}, job.meta.filename );
				return $.Deferred().reject( 'notready' ).promise();
			}
			// Before the row is drawn as publishing, so that its bin is already
			// out of reach when the request leaves. See beyondRecall().
			publishSent[ job.id ] = true;
			// Before the row is saved as publishing, so that a tab closed while
			// the request is out leaves a record saying this file may be on
			// Commons already, which empties its stash. See checkOldStashes().
			//
			// What the mark means, settled 2026-10-24. A publish was sent and
			// nobody knows yet whether Commons put the file up. While it is on
			// the record the stash check leaves the key alone, the start-up
			// asks Commons about the file before anything else, and no name
			// check writes over the version alreadyPublished() tells this
			// publish apart by. It comes off once the outcome is known. That is
			// the publish succeeding, Commons answering it with a question or a
			// refusal of its own, or Commons saying the file is not there. A
			// request that got no answer leaves it on. So does any answer short
			// of a question about a publish over ASYNC_BYTES, which Commons'
			// job queue may still be putting up. Found 2026-10-24. It came off
			// only with success, so a file Commons had refused was left out of
			// the stash check for good, while a file whose answer was lost and
			// whose check got no answer either came back from a reload as
			// waiting, to have its name checked against its own photograph.
			job.publishBegan = Date.now();
			setState( job, STATES.PUBLISHING );
			logEvent( 'publish start', {
				title: job.meta.filename,
				bytes: humanBytes( job.stashedSize || 0 ),
				ignorewarnings: over ? 'yes' : undefined,
				page: buildWikitext( job ).length + 'B'
			}, job.meta.filename );
			var request = publish( job, over );
			// Publishing is a SEPARATE request from the transfer. Without this
			// the handle still pointed at the stash chain that had just
			// finished, so binning a row while it published aborted nothing and
			// the file appeared on Commons seconds after the user was told it
			// was gone.
			if ( request.abort ) {
				aborters[ job.id ] = request.abort;
			}
			return request;
		} ).then( function ( result ) {
			if ( job.cancelled ) {
				return;
			}
			job.error = null;
			// The server may normalise the name. Everything downstream, the link
			// and the P18 value, must use what Commons actually created.
			job.pageTitle = ( result.upload && result.upload.filename ) || job.meta.filename;
			logEvent( 'published', {
				seconds: job.publishBegan ?
					( ( Date.now() - job.publishBegan ) / 1000 ).toFixed( 1 ) : undefined,
				title: job.pageTitle
			}, job.meta.filename );
			delete job.publishBegan;
			setState( job, STATES.DONE );
		} ).fail( function ( code, result ) {
			if ( code === 'warnings' || code === 'cancelled' ||
				code === 'restaged' || code === 'notready' || job.cancelled || stopped ) {
				return;                       // already reported, put back, or gone
			}
			if ( code === 'exif-failed' ) {
				// Refused by fileForUpload() before a byte was sent, and already
				// stopped there with a sentence saying what to do about it.
				// Found 2026-10-16. Retry on such a row came through here, and
				// the sentence that says to empty the Location field was
				// replaced by the bare code, counted as an attempt and logged as
				// the API refusing a file it never saw.
				return;
			}
			// Read before a code about the stash drops its size below. Which
			// answers say this file is not on Commons, see publishBegan.
			var big = ( job.stashedSize || 0 ) > ASYNC_BYTES,
				sent = !!publishSent[ job.id ];
			if ( code === 'stashfailed' || code === 'stashnosuchfilekey' ||
				code === 'stasherror' || code === 'badtoken' ||
				code === 'stashtruncated' || stashNotFound( code ) ) {
				// The stash expired ($wgUploadStashMaxAge, 48 h on Commons) or the session
				// rotated: drop the filekey AND the byte offset it refers to,
				// then send the file again from the start.
				job.filekey = null;
				job.offset = 0;
				job.stashedSize = 0;
			}
			if ( result && result.upload && result.upload.warnings ) {
				// Keep the warnings on the job. The row decides from them
				// whether to offer "Publish anyway", and without this a warning
				// raised at publish time left the file stuck for good.
				job.warnings = result.upload.warnings;
				job.error = 'Needs a decision, ' + warningText( job.warnings );
				clearStaleCode( job );
				// Asked instead of published. Not a Success that carries
				// warnings, which is how Commons answers a publish it put up
				// over them.
				if ( sent && result.upload.result === 'Warning' ) {
					delete job.publishBegan;
				}
				setState( job, STATES.ERROR );
				return;
			}
			if ( sessionCode( code ) ) {
				// Same idea as the loginRequired callback in
				// [[User:Rillke/bigChunkedUpload.js]]: a dead session is not a
				// per-file failure. Stop the whole queue, keep the file where it
				// is, and let the user log back in and carry on.
				//
				// Refused before the upload began, so the file is not there,
				// unless the publish went to Commons' job queue, where what was
				// refused may only be a question about it.
				if ( sent && !big ) {
					delete job.publishBegan;
				}
				sessionDied( job );
				return;
			}
			// The tries spent sending this file ahead of time were the
			// courtesy's, and its publish starts a count of its own. Found
			// 2026-10-23. Five minutes without a connection used up the five
			// tries of a batch being sent ahead, which is where that ladder is
			// meant to end, and every file then came to Publish with them
			// spent. One dropped connection while its bytes went up stopped it
			// in error, and a publish request that failed waited three minutes
			// where a first failure waits five seconds.
			job.attempts = ( job.triedAhead ? 0 : ( job.attempts || 0 ) ) + 1;
			job.triedAhead = false;
			job.error = uploadErrorText( code, result );
			var info = ( result && result.error && result.error.info ) || '';
			// Kept on the job: once it is sitting in the error state, the row
			// and the Publish button have only the sentence to go on, and a
			// sentence cannot be asked whether sending it again would help.
			job.errorCode = code;
			job.errorInfo = info;
			logEvent( 'api refused', {
				code: code,
				info: info || undefined,
				warnings: result && result.upload && result.upload.warnings ?
					Object.keys( result.upload.warnings ).join( ',' ) : undefined,
				attempts: job.attempts,
				retryable: retryable( code, info ) ? 'yes' : 'no'
			}, job.meta.filename );
			if ( code === 'titleblacklist-forbidden' ) {
				job.nameProblem = job.error;
			}
			if ( job.state === STATES.PUBLISHING && retryable( code, info ) ) {
				// Within the usual number of tries, as below, unless all the
				// answer says is that the wiki or the line is out of reach for
				// every file. Found 2026-10-23. A publish Commons refused the
				// same way every time, with an error of its own about one file,
				// was sent again every three minutes for ever, and with the
				// files published in order the rest of the batch waited behind
				// it and the queue never finished. A dropped connection or a
				// rate limit is still waited out in order, as it always was,
				// since stopping each file in turn would publish the rest past
				// them.
				var aboutTheFile = !( code === 'http' || code === 'ratelimited' ||
					code === 'maxlag' || code === 'readonly' ||
					/^(0|5\d\d)$/.test( String( code ) ) );
				// Counted apart from the tries of the transfer, which a send
				// again does not take back. Found 2026-10-24. The count was the
				// one the transfer spends, so a file whose own transfer had
				// failed four times was stopped by one storage hiccup at its
				// publish, and waited three minutes where a first failure waits
				// five seconds. Starting it again at each landing would bring
				// back the file sent again for ever, since a publish answered
				// stashfailed drops the stash and sends the file every round.
				//
				// And only the failures about the file, which are what the bound
				// below is for. Found in review on 2026-10-25. Every failure was
				// counted, so a publish that had lost its answer four times, or
				// been told four times that the wiki was read only while a
				// datacentre was switched over, was stopped by the first storage
				// hiccup it met afterwards, and the batch was published past it.
				// After three such answers that hiccup waited three minutes. The
				// others have a count of their own, so a line that goes on
				// failing is still waited out longer each time.
				if ( aboutTheFile ) {
					job.publishFailures = ( job.publishFailures || 0 ) + 1;
				} else {
					job.publishLineFailures = ( job.publishLineFailures || 0 ) + 1;
				}
				// The publish call may have gone through before the connection
				// died. Check before sending it again.
				alreadyPublished( job ).then( function ( landed ) {
					// A yes settles it, and so does a no about a publish Commons
					// finishes before it answers. A question that got no answer
					// settles nothing, and is otherwise taken as a no.
					if ( landed || ( landed === false && !big ) ) {
						delete job.publishBegan;
					}
					if ( landed ) {
						job.error = null;
						job.pageTitle = job.meta.filename;
						setState( job, STATES.DONE );
					} else if ( aboutTheFile && job.publishFailures > BACKOFF.length ) {
						// Stopped with its code, so Publish can send it again, and
						// saying so.
						job.error = uploadErrorText( code, result, true );
						setState( job, STATES.ERROR );
					} else {
						job.retryAt = Date.now() + BACKOFF[ Math.min( aboutTheFile ?
							job.publishFailures : job.publishLineFailures, BACKOFF.length ) - 1 ];
						job.publishNow = !!askedNow[ job.id ];
						setState( job, fullyStashed( job ) ? STATES.STASHED : STATES.NEW );
					}
					pump();
				} );
				return;
			}
			if ( retryable( code, info ) && job.attempts <= BACKOFF.length ) {
				job.retryAt = Date.now() + BACKOFF[ job.attempts - 1 ];
				job.publishNow = !!askedNow[ job.id ];
				setState( job, STATES.NEW );
			} else {
				// A publish the wiki refused in an answer of its own, which is
				// not on Commons, unless it went to Commons' job queue. One
				// refused in the answer to its request did not, see publish().
				if ( sent && result && result.error && ( !big || result.notQueued ) ) {
					delete job.publishBegan;
				}
				// Not "sent again by itself" once the tries have run out.
				job.error = uploadErrorText( code, result, true );
				setState( job, STATES.ERROR );
			}
		} ).always( function () {
			running--;
			// Only this attempt's own handle. A stopped attempt can outlive the
			// Undo that put its row back, and the attempt the queue started
			// then has a handle of its own, which the bin needs.
			if ( !stopped || aborters[ job.id ] === stop ) {
				delete aborters[ job.id ];
			}
			pump();
		} );
	}

	/**
	 * Whether this file's publish has gone where the bin cannot reach it.
	 *
	 * Found 2026-10-23. Binning a row whose publish request had already been
	 * sent said "Removed", deleted its record and aborted the request, and
	 * the file landed on Commons all the same, with no row, no link and no
	 * published state. Aborting stops only the browser listening for the
	 * answer. MediaWiki finishes a publish it has received, and one over
	 * 100 MiB is handed to its job queue before the answer comes back. So
	 * from the moment the request leaves until the row has its answer, the
	 * bin leaves it alone and says why. While the stash is still being
	 * checked nothing has been sent, and binning still stops the file.
	 *
	 * The mark lasts while a publish that lost its answer is checked against
	 * Commons, since nobody knows yet whether that file landed, and every
	 * answer moves the row out of PUBLISHING. A new attempt clears it.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function beyondRecall( job ) {
		return job.state === STATES.PUBLISHING && !!publishSent[ job.id ];
	}

	/**
	 * What went wrong, in words.
	 *
	 * The API answers a blacklisted file name with the code
	 * `titleblacklist-forbidden` and an `info` that is the raw message KEY,
	 * unexpanded: a user saw "titleblacklist-forbidden:
	 * ⧼titleblacklist-custom-filename⧽" and could not know it was talking about
	 * the file name at all. Every other code is passed through as it comes.
	 *
	 * @param {string} code
	 * @param {Object} [result] The API answer
	 * @param {boolean} [stopped] Whether the file has used up its tries, so
	 *  that nothing sends it again until somebody asks
	 * @return {string}
	 */
	/**
	 * What the wiki said, as a sentence rather than as wikitext.
	 *
	 * The API does not answer with prose. It answers with the WIKITEXT of a
	 * MediaWiki message, and every place this tool shows an error shows it as
	 * a label: the row note, the shared banner, the log. A global block comes
	 * back as bold markers, interwiki links to meta and a bulleted list of
	 * dates, all of it read by the user exactly as it is typed on the wiki.
	 *
	 * Nothing here renders a page. It takes the words out of the markup and
	 * leaves everything else alone, which is all a one line label can carry.
	 *
	 * @param {string} text
	 * @return {string}
	 */
	function plainWikitext( text ) {
		return String( text || '' )
			// The links first: their label is what the sentence is made of.
			.replace( /\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1' )
			.replace( /\[\[([^\]]*)\]\]/g, '$1' )
			.replace( /\[(?:https?:)?\/\/[^\s\]]+[ \t]+([^\]]*)\]/g, '$1' )
			.replace( /\[((?:https?:)?\/\/[^\s\]]+)\]/g, '$1' )
			// Bold and italics, the longest marker first or its remains are
			// read as a shorter one.
			.replace( /'''''/g, '' )
			.replace( /'''/g, '' )
			.replace( /''/g, '' )
			// The HTML a message carries, such as the div around a block
			// notice. Bounded, so an apostrophe and a less-than sign in real
			// prose cannot eat the rest of the sentence. A line break is worth
			// a space; every other tag is worth nothing, or "Careful</div>."
			// comes out as "Careful ." with the full stop adrift.
			.replace( /<br\s*\/?>/gi, ' ' )
			.replace( /<\/?[a-zA-Z][^<>]{0,200}>/g, '' )
			// A list inside a one line label reads as a sentence when its
			// bullets become full stops.
			.replace( /\s+\*\s+/g, '. ' )
			.replace( /\s+/g, ' ' )
			.replace( /^[\s.]+|\s+$/g, '' );
	}

	function uploadErrorText( code, result, stopped ) {
		var info = plainWikitext( ( result && result.error && result.error.info ) || '' ),
			block = result && result.error && result.error.blockinfo,
			// What happens next to a failure worth sending again. Found
			// 2026-10-24. A file stopped once its tries had run out was told it
			// would be sent again by itself, and nothing sends it until Retry
			// or Publish is pressed.
			again = stopped ? ', and it failed again each time it was sent, so ' +
				'it waits for you to press Retry.' : ', and it will be sent again by itself.';
		// Neither of these comes from Commons. They are what the browser does
		// when the file on disk stops matching the one it was handed, and the
		// old wording for them was the single word "http".
		if ( code === 'filechanged' ) {
			return 'This file changed on disk after it was picked, so the ' +
				'browser refused to send it and nothing reached Commons. It ' +
				'happens when a file is exported over itself, edited, or ' +
				'rewritten by a sync client while the queue is working. ' +
				'Press the magnifier in this row to pick it up again.';
		}
		if ( code === 'filerefreshed' ) {
			return 'This file changed on disk while it was being sent. The new ' +
				'version has been read from the same place, and it will be sent ' +
				'again from the first byte.';
		}
		// The check before publishing gives the code alone, and a row read
		// "uploadstash-file-not-found". Found 2026-10-23.
		if ( stashNotFound( code ) ) {
			return 'Commons no longer has the copy of this file that was sent ' +
				'to it, since it keeps one for two days, so the file has to be ' +
				'sent again.';
		}
		// A block is never about the file, and the whole message is the wiki
		// explaining itself at length: who blocked, why, when it started, when
		// it ends, which range, where to appeal. The facts are in the
		// structured blockinfo beside it, so the sentence is built from those
		// and the page of wikitext is not shown at all.
		if ( block || code === 'blocked' || code === 'autoblocked' ||
			/^globalblocking-/.test( String( code ) ) ) {
			var why = plainWikitext( ( block && block.blockreason ) || '' ),
				until = ( block && ( block.blockexpiryformatted ||
					block.blockexpiry ) ) || '';
			return 'Commons refused this, and not because of the file: the ' +
				'connection or the account is blocked' +
				( why ? ' (' + why + ')' : '' ) +
				( !until ? '' :
					/^(infinit|indefinite|never)/i.test( until ) ?
						', with no end date' : ', until ' + until ) +
				'. A block that covers a ' +
				'whole range of addresses usually means a VPN or a hosting ' +
				'network, so leaving it and pressing Retry is often all it takes.';
		}
		if ( code === 'titleblacklist-forbidden' || /⧼|titleblacklist/.test( info ) ) {
			// The key comes inside the brackets, and it says which kind of
			// refusal this is, the same key the check before the transfer
			// reads. The camera default and a bare code keep the old words.
			var named = /⧼(titleblacklist-custom-[^⧽]+)⧽/.exec( info ),
				reason = named && BLACKLIST_REASONS[ named[ 1 ].toLowerCase() ];
			if ( reason ) {
				return 'Commons refuses this file name' + reason + ' Then press Retry.';
			}
			return 'Commons refuses this file name: it is one the wiki blacklists ' +
				'as too generic, such as a camera default (DSC_0042.jpg, ' +
				'IMG_1234.jpg) or a screenshot name. Rename the file to describe ' +
				'what it shows, then press Retry.';
		}
		// The raw text reads like something the uploader did wrong. It is not:
		// it is Commons failing to file the bytes away in its own storage, and
		// the photograph has nothing to do with it.
		if ( /^backend-fail-/.test( String( code ) ) ||
			code === 'uploadstash-exception' ||
			/^internal_api_error_.*(UploadChunkFileException|UploadStash)/.test( String( code ) ) ) {
			return 'Commons could not store the file in its own file storage. ' +
				'This is the wiki having trouble, not a problem with your file' +
				( retryable( code, info ) ? again : '.' ) +
				( info ? ' The wiki said: ' + info : '' );
		}
		// Anything else the wiki throws is a database lock or a fault of its
		// own. Not the storage, and still not the file.
		if ( /^internal_api_error/.test( String( code ) ) ) {
			return 'Commons ran into an error of its own while taking this file. ' +
				'This is the wiki having trouble, not a problem with your file' +
				( retryable( code, info ) ? again : '.' ) +
				( info ? ' The wiki said: ' + info : '' );
		}
		return code + ( info ? ': ' + info : '' );
	}

	/**
	 * A filekey alone does not mean the bytes are all on the server.
	 * resumableChunkedStash() writes the filekey after the FIRST chunk and
	 * clears job.offset only when the last one lands, so a job holding both a
	 * filekey and an offset is a transfer stopped half way. Publishing that
	 * would put a truncated file on Commons.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function fullyStashed( job ) {
		return !!job.filekey && !job.offset;
	}

	/*
	 * Sending the bytes before they are needed.
	 *
	 * The one practice every resumable-upload tool agrees on, tus, Uppy,
	 * Google's own resumable API, is to start the transfer the moment the file
	 * is chosen, because a browser cannot hand a local file back after a
	 * reload and no amount of remembering fully replaces the bytes being
	 * somewhere else. Once a file is in the stash the local copy stops
	 * mattering: publishing needs the filekey and nothing more.
	 *
	 * So the bytes go up as soon as a file joins the list, described or not,
	 * queue running or not. NOTHING is published by this. The page text is
	 * never sent, Publish is still the only thing that puts a file on
	 * Commons, and the stash is private to the uploader.
	 *
	 * But not before the settings have been read, because this is one of
	 * them. Found 2026-10-16. The bytes kept in the browser come back from
	 * storage well before the settings page answers, and with no settings yet
	 * this said yes, so every reload sent up to three files for somebody who
	 * had switched sending ahead off, and nothing stopped them once the answer
	 * arrived. mountWorkspace() looks at the queue again the moment the
	 * settings are in, and a settings page that is missing or cannot be read
	 * still gives the defaults, where this is on.
	 */
	function prestashWanted() {
		return !!settings && settings.prestash !== false;
	}

	/**
	 * Whether this file's bytes could usefully be sent right now.
	 *
	 * Deliberately NOT the publishing test. No description, no licence and no
	 * settled metadata are required, because none of them affect the bytes.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function stashEligible( job ) {
		if ( !prestashWanted() || job.cancelled || job.nameProblem ) {
			return false;
		}
		if ( sessionLost ) {
			// Sending ahead of time ignores `paused` on purpose, so this is
			// the only thing that stops it while the login is gone. Without
			// it, one dead session turned into a hundred and fifty rows each
			// reporting it.
			return false;
		}
		if ( upgradedElsewhere ) {
			// Nor once nothing it sends can be recorded. See stopForUpgrade().
			return false;
		}
		// Sending ahead of time is a courtesy to the user, not a commitment:
		// bytes spent on a name that cannot be published are bytes spent twice,
		// once now and again after the rename. A name held by a file that is
		// not known to be the user's own is one of those, see eligible().
		if ( job.nameClash || ( job.nameTaken && !job.ignorewarnings ) ||
			( job.nameTaken && job.takenOwn !== true ) ) {
			return false;
		}
		if ( job.state !== STATES.NEW || fullyStashed( job ) ) {
			return false;                    // done, in flight, or already there
		}
		// One transfer per file, whatever the row now says. See pump().
		if ( prestashing[ job.id ] ) {
			return false;
		}
		if ( job.prestashFailed ) {
			// Sending ahead of time failed for a reason that sending it again
			// will not fix, and prestashJob() puts the job back to NEW when
			// that happens, with no backoff to hold it. So pump(), called from
			// the very failure, found it eligible again and started the same
			// transfer at once: an unbounded loop that pushed the whole file at
			// Commons on every turn, for a file Commons had just refused. The
			// file is not stuck, it goes up the ordinary way when Publish is
			// pressed; only the courtesy of sending it early is withdrawn.
			return false;
		}
		if ( !blobs[ job.id ] ) {
			return false;                    // nothing to send yet
		}
		if ( !job.nameChecked ) {
			// The name is checked against MediaWiki's rules and against the
			// title blacklist, and both answers arrive from the wiki. Sending
			// the bytes before they are in is how a whole camera folder was
			// transferred and then refused, one file at a time, with a message
			// nobody could read.
			return false;
		}
		if ( job.retryAt && job.retryAt > Date.now() ) {
			return false;
		}
		// An EXIF rewrite is applied on the way out, so a file whose edits are
		// still being typed would be sent with the wrong bytes and have to go
		// again. The same settle window the publisher uses, for the same reason.
		//
		// A file that had a point to receive when it was last brought into
		// step waits as well. A page written by hand is brought into step only
		// once its typing pauses, see the code box in buildForm(), and a
		// Location line cut and pasted back names no point in between. Found
		// 2026-10-24 while making the code tab write the page's point. Sent in
		// that moment, the photograph went up without the point its page still
		// named, since the point was the same again by the time the page was
		// read.
		if ( ( exifCoordEdits( job ) || job.exifEdits ) && editedRecently( job ) ) {
			return false;
		}
		return true;
	}

	/**
	 * Send one file to the stash and stop there.
	 *
	 * A warning raised here (a duplicate, a name already taken) is kept on the
	 * job rather than treated as a failure. It is a decision about publishing,
	 * and it is asked at publishing time, where the answer means something.
	 *
	 * @param {Object} job
	 */
	function prestashJob( job ) {
		running++;
		logHeader();
		logEvent( 'sending ahead of time', {
			queuePaused: paused ? 'yes' : 'no',
			described: hasDescription( job.meta ) ? 'yes' : 'not yet'
		}, job.meta.filename );
		prestashing[ job.id ] = true;
		setState( job, STATES.UPLOADING );
		var sentGeneration = job.bytesGeneration || 0,
			chain = stash( job );
		if ( chain.abort ) {
			aborters[ job.id ] = chain.abort;
		}
		chain.then( function ( res ) {
			if ( job.cancelled ) {
				return;
			}
			if ( ( job.bytesGeneration || 0 ) !== sentGeneration ) {
				// Edited while it was going up. Keeping this filekey would
				// publish the bytes as they were before the edit.
				job.filekey = null;
				job.offset = 0;
				job.stashedSize = 0;
				logEvent( 'the file changed while it was being sent ahead of time',
					{}, job.meta.filename );
				setState( job, STATES.NEW );
				return;
			}
			job.filekey = res.filekey;
			job.warnings = stillWarned( res.warnings, res.name, job.meta.filename );
			job.error = null;
			job.attempts = 0;
			setState( job, STATES.STASHED );
		}, function ( code, result ) {
			if ( job.cancelled || code === 'aborted' || code === 'cancelled' ) {
				return;
			}
			if ( sessionCode( code ) ) {
				sessionDied( job );
				return;
			}
			if ( job.state === STATES.ERROR && job.error ) {
				// Something closer to the file has already stopped it and said
				// why in words: fileForUpload() refusing a photograph whose
				// EXIF could not be rewritten is the one that happens. Carrying
				// on here replaced that explanation with the bare code and
				// dragged the row back to waiting, where it was picked up and
				// refused again.
				job.prestashFailed = true;
				job.publishNow = false;
				return;
			}
			job.attempts = ( job.attempts || 0 ) + 1;
			// Counted against sending it early, not against publishing it.
			// See processJob().
			job.triedAhead = true;
			var info = ( result && result.error && result.error.info ) || '';
			if ( code === 'stashfailed' || code === 'stashnosuchfilekey' ||
				code === 'stasherror' || code === 'stashtruncated' ||
				code === 'filekeyneeded' || stashNotFound( code ) ) {
				// Whatever was on the server is not something we can carry on
				// from. Start the file again rather than resuming into nothing.
				// uploadstash-exception is deliberately NOT here: the chunk it
				// threw on is the chunk that was not stored, so the pieces
				// already up are still there to resume into. If they are not,
				// the resume comes back as one of the codes above and this
				// clears it then, which costs one small request instead of
				// sending 67 MiB again.
				job.filekey = null;
				job.offset = 0;
				job.stashedSize = 0;
			}
			if ( retryable( code, info ) && job.attempts <= BACKOFF.length ) {
				job.retryAt = Date.now() + BACKOFF[ job.attempts - 1 ];
				setState( job, STATES.NEW );
				return;
			}
			// It failed for a reason sending it again will not fix, but the file
			// has not been published and may never need to be. It is left as it
			// was, with the reason on the row, rather than marked as a failed
			// upload the user never asked for.
			job.error = uploadErrorText( code, result );
			job.errorCode = code;
			job.errorInfo = info;
			// A name Commons refuses is a problem with the NAME, and the field
			// has to say so rather than leaving it as one more upload error.
			if ( code === 'titleblacklist-forbidden' ) {
				job.nameProblem = job.error;
			}
			job.prestashFailed = true;
			// A request to publish it, made while its bytes were going up, does
			// not outlive a refusal. It was kept, and fired the moment the file
			// was picked up again, with the queue waiting. Found in review on
			// 2026-10-17. A failure that will be retried keeps it.
			job.publishNow = false;
			setState( job, STATES.NEW );
		} ).always( function () {
			running--;
			delete prestashing[ job.id ];
			delete aborters[ job.id ];
			pump();
		} );
	}

	/** Everything except the paused flag. What makes a job eligible at all. */
	/**
	 * Why this file cannot start, in the words the batch report cannot give.
	 *
	 * eligible() and validateBatch() were written separately and drifted. A
	 * file stopped by an error stays stopped across a reload, is ineligible,
	 * and appears in none of the report's lists, so "Check batch" answered
	 * "Everything is ready to upload" about a queue in which nothing could
	 * start, and Publish, which falls back to that very check when nothing is
	 * eligible, then did nothing at all and explained nothing. Reported
	 * 2026-09-16, on files left over from a batch that had failed the day
	 * before. Every silent reason lives HERE, and eligible() asks it first, so
	 * the two cannot drift again.
	 *
	 * @param {Object} job
	 * @return {string|null} said as "N files <reason>"
	 */
	function notReadyReason( job ) {
		if ( job.cancelled || job.state === STATES.DONE ) {
			return null;                     // not waiting to be uploaded at all
		}
		// Nothing published from here could be recorded. See stopForUpgrade().
		if ( upgradedElsewhere ) {
			return 'waiting for this page to be reloaded, because Batch upload ' +
				'was updated in another tab';
		}
		if ( job.state === STATES.ERROR ) {
			// The one that survives a reload, and the reason this was written.
			return 'stopped with an error, and can be sent again with Retry';
		}
		// Only a file whose publish is out is on its way to Commons. A file
		// whose bytes are being sent ahead of time is not. Found 2026-10-17
		// with one large panorama. Publish was pressed while its bytes were
		// still going up, answered "1 file is already on the way up" and left
		// the queue waiting, so once they landed the file sat on the server
		// and nothing published it. eligible() still refuses it until then,
		// because it has a transfer already.
		if ( job.state !== STATES.NEW && job.state !== STATES.STASHED &&
			publishInFlight( job ) ) {
			return 'already on the way up';
		}
		// A name that was emptied is NOT here: checkTitles() turns it into a
		// nameProblem, which the report already gives in its own words.
		if ( job.retryAt && job.retryAt > Date.now() ) {
			return 'waiting a moment before trying again';
		}
		if ( editedRecently( job ) ) {
			return 'still being edited';
		}
		if ( waitsForSettings( job ) ) {
			return 'waiting for this page to be reloaded, because your settings ' +
				'page, where templates are described, could not be read';
		}
		return null;
	}

	/**
	 * Whether this file was edited less than SETTLE_MS ago.
	 *
	 * `since >= 0` because a timestamp in the future never leaves this window.
	 * The clock going back an hour, or a record written on a machine whose
	 * clock was ahead, made one row permanently unpublishable. Now that the
	 * files go up in order, one such row would hold every file under it as
	 * well, for ever, with the wake timer re-asking every two seconds and
	 * nothing ever moving.
	 *
	 * One question asked in one place. notReadyReason() had the guard and the
	 * two other places that ask it did not. Found 2026-10-17. With such a row
	 * in the list the end of a batch never paused the queue, so the next file
	 * described on that page went up as soon as it settled, which is the
	 * defect of 2026-09-04 back again.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function editedRecently( job ) {
		var since = Date.now() - job.editedAt;
		return !!job.editedAt && since >= 0 && since < SETTLE_MS;
	}

	/**
	 * A file stopped by something that is not the user's to correct.
	 *
	 * The row wears "needs attention" either way, but the two kinds are not
	 * the same: a missing licence waits for a person, while
	 * "An unknown error occurred in storage backend local-swift-codfw" waits
	 * for nothing and has no fix a person could apply. Reported 28 September
	 * 2026: with two such files in the queue, Publish had nothing eligible to
	 * start, so it explained why nothing goes and took him to a row whose
	 * problem he could not do anything about.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function serverStopped( job ) {
		if ( job.state !== STATES.ERROR || job.cancelled || job.nameProblem ) {
			return false;
		}
		// Waiting for the user, whatever code an earlier failure left beside
		// it. Rows stopped like that before clearStaleCode() existed are in
		// queues already, and Publish sent them again as a storage failure.
		// Found in review on 2026-10-17.
		if ( /^Needs a decision/.test( String( job.error || '' ) ) ) {
			return false;
		}
		if ( job.errorCode ) {
			return retryable( job.errorCode, job.errorInfo );
		}
		// A file that stopped before this was written kept no code, only the
		// sentence it was given, and that sentence is in a queue sitting in
		// somebody's browser right now. Reading it is what lets those files
		// move: fixing the failure for every future batch but not for the one
		// that reported it is not a fix.
		return /uploadstash-exception|backend-fail-|storage backend|could not store/i
			.test( String( job.error || '' ) );
	}

	/**
	 * Forget the code a file last failed with, where its error now says
	 * something else.
	 *
	 * The code is kept so that serverStopped() can ask whether sending the
	 * file again would help, and it answers for the error it came with and no
	 * other. Found 2026-10-17. A file that once lost its connection and was
	 * then stopped for a decision, a duplicate, still carried that first
	 * code under "Needs a decision". Publish took it for a storage failure,
	 * sent it again and said Commons could not store it, and Commons asked
	 * the same question again.
	 *
	 * @param {Object} job
	 */
	function clearStaleCode( job ) {
		job.errorCode = null;
		job.errorInfo = null;
	}

	/**
	 * Put a stopped file back in the queue, asked for by name.
	 *
	 * What the Retry button on the row does, in one place, so that Publish
	 * doing it for a whole batch cannot drift away from it.
	 *
	 * @param {Object} job
	 */
	function sendAgain( job ) {
		// Rows stopped on a stash Commons had cleared away, by a version that
		// did not know the code, still hold the dead filekey. Publishing from
		// it or resuming into it gets the same answer every time.
		if ( stashNotFound( job.errorCode ) ) {
			job.filekey = null;
			job.offset = 0;
			job.stashedSize = 0;
		}
		job.attempts = 0;
		// Asked for again, so its publish has its usual tries again too.
		job.publishFailures = 0;
		job.publishLineFailures = 0;
		job.retryAt = 0;
		job.error = null;
		job.errorCode = null;
		job.errorInfo = null;
		// Asked for by hand, so the file gets its courtesy back too. The flag
		// is what stops a hard prestash failure being tried for ever, and
		// leaving it on would have silently withdrawn it for good.
		job.prestashFailed = false;
		setState( job, fullyStashed( job ) ? STATES.STASHED : STATES.NEW );
		askIfItCanGo( job );
	}

	/**
	 * Ask for one file by name, if it can go.
	 *
	 * Only a file that can go is asked for. A request made for one that was
	 * not ready stayed standing, and the moment the file was ready it went,
	 * with the queue waiting. Found 2026-10-17. A photograph refused for its
	 * EXIF before anybody had described it was sent again with Retry, then
	 * described, and it was published at the first pause in the typing with
	 * half a sentence on it. A file waiting only for a clock, a backoff or
	 * the settle window after a copy, can go, and keeps the request.
	 *
	 * Called after the file is put back in the queue, since a stopped file
	 * cannot go by definition.
	 *
	 * @param {Object} job
	 */
	function askIfItCanGo( job ) {
		job.publishNow = false;
		if ( eligibleSoon( job ) ) {
			job.publishNow = true;
		}
	}

	/**
	 * Say yes to what Commons asked about a file, which is what "Publish
	 * anyway" means, and send it if it can go.
	 *
	 * Out of the click handler and beside sendAgain(), so the tests of the
	 * queue can run it.
	 *
	 * @param {Object} job
	 */
	function publishAnyway( job ) {
		var live = job.state === STATES.UPLOADING || job.state === STATES.PUBLISHING;
		job.ignorewarnings = true;
		if ( !live ) {
			job.error = null;
			job.attempts = 0;
			job.publishFailures = 0;
			job.publishLineFailures = 0;
			setState( job, fullyStashed( job ) ? STATES.STASHED : STATES.NEW );
			// It says "publish", so it publishes. Asking the user to press it
			// and then press Publish as well is asking twice for one answer.
			askIfItCanGo( job );
			return;
		}
		// The state belongs to the transfer or the publish that is out. Putting
		// the row back to NEW under one started a second transfer of the same
		// file into the same filekey. Found 2026-10-17. A file renamed while
		// its bytes were going up was told the new name was taken, and the
		// button on its row sent it twice, each transfer writing the other's
		// checkpoint, and the first to finish took the second's abort handle
		// with it, so the bin could no longer stop it.
		//
		// So only the answer is kept. A file being sent ahead of time is asked
		// for as well, and goes when its bytes land. One whose publish is
		// already out carries the answer with it.
		if ( prestashing[ job.id ] ) {
			askIfItCanGo( job );
		}
		saveJob( job );
		if ( rows[ job.id ] ) {
			rows[ job.id ].refreshStatus();
		}
		updateSummary();
	}

	function eligible( job ) {
		if ( notReadyReason( job ) ) {
			return false;
		}
		if ( job.cancelled || job.nameProblem ) {
			return false;                    // Commons would refuse it anyway
		}
		// Both of these were worked out already and then not acted on. The row
		// said the name was taken, and the queue published it regardless and
		// let the server refuse it after the bytes had crossed. That is the
		// exact failure this tool exists to avoid, and it is worst when nobody
		// is watching: prepare a hundred files, forget to increment the
		// counter, walk away, come back to one upload and ninety-nine refusals.
		if ( job.nameClash ) {
			// Not overridable, unlike a taken name. Both files are in THIS
			// batch, so sending them means one silently overwrites the other,
			// and there is no version of that the user meant. Renaming is the
			// only fix, which is why no button offers to go ahead.
			return false;
		}
		if ( job.nameTaken && !job.ignorewarnings ) {
			// Overridable: a new version of a file already on Commons is a
			// real thing to want, and "Publish anyway" is how it is said.
			return false;
		}
		if ( job.nameTaken && job.takenOwn !== true ) {
			// But only of a file of the user's own. Found in review on
			// 2026-10-17. Every taken name was offered "Publish anyway", and
			// one press uploaded a new version over somebody else's
			// photograph. A file whose owner is not known yet, one restored
			// from before this was asked included, counts as not the user's.
			return false;
		}
		if ( !licenseWikitext( job.meta ) && !( job.meta.raw || '' ).trim() ) {
			return false;                    // a file with no licence is deleted
		}
		// A template Commons does not have, as the description block or as the
		// licence. Both were looked up, said in red on the row and then
		// published anyway, the mistake that was put right for taken names.
		// Found 2026-10-17. A typo in the template box went out as a red link
		// where the description, date, source and author should have been, and
		// a typo in a licence went out as a file with no licence, which is
		// deleted. Sending the bytes ahead of time does not wait for either,
		// any more than for a description, since the bytes are the same.
		if ( templateHeld( job ) || missingLicences( job ).length ) {
			return false;
		}
		// A job whose bytes already reached the server only needs the publish
		// call, so it must not wait for the file to be selected again.
		if ( !blobs[ job.id ] && !fullyStashed( job ) ) {
			return false;
		}
		// The backstop for a name that arrived empty by some route checkTitles()
		// has not reached yet. Nothing can be published without one.
		if ( !job.meta.filename ) {
			return false;
		}
		// The settle window (typing fires a change per keystroke, and the queue
		// used to take the first one as "described", so a file could be
		// published with a one-letter description while its author was still
		// typing the second letter) and the backoff are both in
		// notReadyReason() above, which is asked first.
		//
		// A page written by hand carries its own description, so demanding the
		// field as well made those files permanently ineligible.
		if ( !hasDescription( job.meta ) && !( job.meta.raw || '' ).trim() ) {
			return false;                     // not described yet
		}
		// A description wrapped in a language template Commons does not have
		// is a red link, and its text is not on the page at all. The file is
		// held rather than refused, and goes the moment its language is
		// changed, because this is worked out from the description every
		// time it is asked. Sending ahead of time does not ask it.
		if ( missingLanguages( job.meta ).length ) {
			return false;
		}
		// Anything else has a transport. A file whose bytes are still being
		// sent ahead of time is refused here and given no reason in words,
		// because nothing is wrong with it. It can go the moment they land,
		// and eligibleSoon() and Publish count it in. Starting it now would
		// send it twice.
		return job.state === STATES.NEW || job.state === STATES.STASHED;
	}

	/**
	 * Whether Commons said this file's description template does not exist.
	 *
	 * A page written by hand does not use the field, so a flag left on it
	 * says nothing about what will be published. The answer is kept with the
	 * name it was about, so a template changed since, by a copy or a preset
	 * onto a row nobody has opened, is not held on what was said of the one
	 * before. A flag stored before the name was kept with it is believed.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function templateHeld( job ) {
		return !!job.templateMissing && !( job.meta.raw || '' ).trim() &&
			( !job.templateChecked ||
				job.templateChecked === templateKey( templateFor( job ) ) );
	}

	/**
	 * Whether this file waits for a settings page that could not be read.
	 *
	 * Found 2026-10-24. The settings page is where a description template is
	 * given the names of its parameters, and when the one request for it got
	 * no answer at start-up, a file using such a template was published with
	 * names guessed for it, |author= where the template takes |collector=,
	 * and its page showed no collector. So a template the tool does not
	 * describe itself waits for the page, which only a reload asks for again.
	 * The four it does describe go, as nearly every file uses one of them,
	 * and so does a page written by hand, which uses no field.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function waitsForSettings( job ) {
		return settingsUnread && !( job.meta.raw || '' ).trim() &&
			!!templateSpec( templateFor( job ) ).custom;
	}

	/**
	 * The licence templates a file names that Commons said do not exist.
	 *
	 * Kept with the licence they were found in, so a licence changed by any
	 * route, the box, the list, a copy or a preset, is not held on a verdict
	 * about the one it replaced.
	 *
	 * @param {Object} job
	 * @return {string[]}
	 */
	function missingLicences( job ) {
		var verdict = job.licenseMissing;
		if ( !verdict || !( verdict.names || [] ).length ||
			( job.meta.raw || '' ).trim() ) {
			return [];
		}
		return verdict.licence === licenseWikitext( job.meta ) ? verdict.names : [];
	}

	/**
	 * The session is gone. Stop everything and keep every file where it is.
	 *
	 * Reported 2026-09-20 with a batch of a hundred and fifty CT scans. Only
	 * the PUBLISH path knew what assertuserfailed meant. Sending files ahead
	 * of time treated it as one more reason this particular file could not be
	 * sent, wrote it on the row and moved straight on to the next one, and
	 * since sending ahead of time ignores `paused` by design it burned through
	 * the whole batch in seconds. A hundred and forty rows each said "You are
	 * no longer logged in", which reads as the tool logging you out.
	 *
	 * Nothing here is the file's fault, so nothing is marked as having failed.
	 *
	 * @param {Object} [job] The file that found out
	 */
	function sessionDied( job ) {
		sessionLost = true;
		paused = true;
		// A file carrying publishNow goes past the pause by design, so with a
		// ticked group the rest would each spend a refusal on a session that
		// is gone. The request is withdrawn, not the selection, and with it
		// the one an attempt still under way would give back, see askedNow.
		jobs.forEach( function ( other ) {
			delete askedNow[ other.id ];
			if ( other.publishNow ) {
				other.publishNow = false;
				saveJob( other );
			}
		} );
		if ( job ) {
			job.error = 'Paused, you are no longer logged in';
			// The file is not marked as having failed to send. It is fine. The
			// login is what is gone, and it will go up untouched afterwards.
			job.sessionError = true;
			job.attempts = 0;
			setState( job, fullyStashed( job ) ? STATES.STASHED : STATES.NEW );
		}
		logEvent( 'the session is gone, everything is waiting' );
		updateSummary();
	}

	/**
	 * The user says they have logged back in. Clear what the dead session left.
	 *
	 * Starting the queue again used to clear the flag and nothing else, so
	 * every row the dead session had touched kept its message, and the ones it
	 * had stopped from being sent ahead of time kept the refusal too. The
	 * files were fine all along.
	 */
	function sessionBack() {
		sessionLost = false;
		var cleared = jobs.filter( forgetSessionError ).length;
		if ( cleared ) {
			logEvent( 'logged in again, carrying on', { files: cleared } );
		}
	}

	/**
	 * Take a dead session's message off a file, if that is what stopped it.
	 *
	 * Matched on the TEXT as well as on the flag, because the rows that
	 * suffered this were written by an older version and their message is
	 * whatever it was then. A hundred and forty of them kept saying "You are
	 * no longer logged in" long after the login was fine again, since nothing
	 * ever cleared a stored error that was never the file's fault.
	 *
	 * @param {Object} job
	 * @return {boolean} whether anything was cleared
	 */
	function forgetSessionError( job ) {
		var said = String( job.error || '' );
		if ( !job.sessionError && !/assertuserfailed|assertnameduserfailed|notloggedin|no longer logged in/i.test( said ) ) {
			return false;
		}
		job.sessionError = false;
		// It could not be sent ahead of time BECAUSE of the session, which is
		// not a reason to stop trying once the session is back.
		job.prestashFailed = false;
		job.attempts = 0;
		clearError( job );
		saveJob( job );
		if ( rows[ job.id ] ) {
			rows[ job.id ].refreshStatus();
		}
		return true;
	}

	/** Whether this API code means the login is gone rather than the file. */
	function sessionCode( code ) {
		return code === 'assertuserfailed' || code === 'notloggedin' ||
			code === 'assertnameduserfailed';
	}

	/**
	 * A file that can be asked for now, even if it has to wait a moment first.
	 *
	 * eligible() refuses a file for two quite different kinds of reason. Some
	 * are decisions nobody has made yet: no description, a name Commons
	 * refuses, a name already taken. Others are only the clock, the settle
	 * window after an edit and the backoff after a failure, and those pass by
	 * themselves.
	 *
	 * "Publish the ticked files" is pressed straight after copying a
	 * description down a group, and that copy stamps editedAt on every file it
	 * wrote to. Asking eligible() at that instant answers no about precisely
	 * the files just described, so the action would have refused RoyZuo's own
	 * workflow and said nothing could go. Those files are marked and go a
	 * second or two later; pump() already wakes itself for them.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function eligibleSoon( job ) {
		if ( eligible( job ) ) {
			return true;
		}
		// Asked on a copy, with the two clocks discounted, so that asking the
		// question cannot answer it by editing the file.
		var asked = {};
		Object.keys( job ).forEach( function ( key ) {
			asked[ key ] = job[ key ];
		} );
		asked.retryAt = 0;
		asked.editedAt = 0;
		// Bytes on their way to the stash are a wait of the same kind, and the
		// commonest one. Found 2026-10-17. Twelve large photographs were ticked
		// while three of them were still being sent ahead of time, and those
		// three were called "already on the way", never asked for, and never
		// published, while the files below them went first. Only a file whose
		// publish has not left. One whose publish is out is on its way already,
		// and asking for it again would publish it twice if that publish
		// failed back to waiting.
		//
		// That is a file being sent ahead of time, or one an attempt of the
		// queue's own is sending or checking the stash of. Found in review on
		// 2026-10-25. A file asked for by name was unticked while its attempt
		// sent the bytes, then ticked and asked for again, and that press
		// called it on its way. The attempt, told by the untick that nobody
		// wanted the file, left it waiting on the server when the bytes
		// landed, and only a third press sent it.
		if ( ( job.state === STATES.UPLOADING && prestashing[ job.id ] ) ||
			attemptBeforePublish( job ) ) {
			asked.state = fullyStashed( job ) ? STATES.STASHED : STATES.NEW;
		}
		return eligible( asked );
	}

	/**
	 * Whether this file is in an attempt of the queue's own that has not sent
	 * its publish yet, with its bytes going up or its stash being checked.
	 *
	 * Such an attempt reads whether the file is still asked for from askedNow
	 * when the bytes land, not from the row, so a press asks for it there.
	 * See processJob(). A file being sent ahead of time has no such attempt,
	 * and one whose publish has left is on its way already. The state is
	 * asked as well as the handle, because an attempt puts its file back
	 * before it gives its transport back, and a file put back is asked for on
	 * its row like any other.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function attemptBeforePublish( job ) {
		return ( job.state === STATES.UPLOADING || job.state === STATES.PUBLISHING ) &&
			!!aborters[ job.id ] && !prestashing[ job.id ] && !publishSent[ job.id ];
	}

	/**
	 * What "Publish the ticked files" would actually do, split three ways.
	 *
	 * Pure, and exported, because every decision this action makes used to
	 * live inside a click handler that no test can reach.
	 *
	 * `going`    marked now, and sent as soon as their own clock allows.
	 * `already`  on their way up or finished, so there is nothing to ask for.
	 *            A file being sent ahead of time sits in UPLOADING for minutes
	 *            at a time, and simply leaving it out of both lists meant a
	 *            ticked file quietly never went and nothing said why.
	 * `held`     waiting for a decision nobody has made, so they stay and are
	 *            marked.
	 *
	 * Given `inFlight`, a file is on its way only when that says its publish
	 * is out. Found 2026-10-24. A file with no description being sent ahead
	 * of time was called on its way, so the problem filter left it out of
	 * the files it marks while the bar counted it among those needing a
	 * description, its row went and lost its tick whenever its bytes started
	 * up, and Publish said it was on its way up, which it never would be
	 * before it was described. Without it, every file in UPLOADING counts.
	 *
	 * @param {Object[]} picked The ticked files
	 * @param {Function} soon eligibleSoon, passed in so this stays pure
	 * @param {Object} states STATES
	 * @param {Function} [inFlight] publishInFlight, passed in for the same reason
	 * @return {Object} { going, already, held }
	 */
	function publishPlan( picked, soon, states, inFlight ) {
		var plan = { going: [], already: [], held: [] };
		( picked || [] ).forEach( function ( job ) {
			if ( soon( job ) ) {
				plan.going.push( job );
			} else if ( job.state === states.DONE || ( inFlight ? inFlight( job ) :
				job.state === states.UPLOADING || job.state === states.PUBLISHING ) ) {
				plan.already.push( job );
			} else {
				plan.held.push( job );
			}
		} );
		return plan;
	}

	/**
	 * Whether pressing Publish with this file ticked sends it.
	 *
	 * What the button counts, so it has to be what the press does. A ticked
	 * file the storage stopped is put back in the queue by the press before
	 * anything else is decided, so it is asked about as sendAgain() leaves
	 * it, waiting again and without a stash Commons said is gone. Found
	 * 2026-10-23. Such a file was sent by the press and left out of the
	 * count, so the button said "Publish 2 ticked files" and published
	 * three. Asked of a copy, as goingUp() asks, because drawing a label
	 * must not move a file. With nothing ticked the press sends every such
	 * file again, so the plain count on the button asks this too.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function goesWhenTicked( job ) {
		if ( !serverStopped( job ) ) {
			return eligibleSoon( job );
		}
		var back = {};
		Object.keys( job ).forEach( function ( key ) {
			back[ key ] = job[ key ];
		} );
		// Everything sendAgain() changes, so the two cannot drift apart.
		if ( stashNotFound( job.errorCode ) ) {
			back.filekey = null;
			back.offset = 0;
			back.stashedSize = 0;
		}
		back.attempts = 0;
		back.retryAt = 0;
		back.error = back.errorCode = back.errorInfo = null;
		back.prestashFailed = false;
		back.state = fullyStashed( back ) ? STATES.STASHED : STATES.NEW;
		return eligibleSoon( back );
	}

	function ready( job ) {
		// `publishNow` is one file the user has just asked for by name, with
		// Retry, with "Publish anyway" or among the files ticked for "Publish
		// the ticked files". Those buttons said what they would do, and then
		// did nothing until the whole queue was started as well: two steps for
		// one decision. A file asked for goes, paused or not, and nothing that
		// was not asked for moves with it.
		return ( !paused || job.publishNow ) && eligible( job );
	}

	/* ------------------------------------------------ publishing in order */

	/*
	 * A batch goes up in the order it is listed.
	 *
	 * Reported 2026-09-28 by somebody uploading a train journey: "the file
	 * '1220 Wien, ÖBB CityShuttle 2023-12-14.jpg' was published after '1230
	 * Wien, Bahnhof Wien Liesing 2023-12-15.jpg', which I usually try to
	 * avoid". He publishes in the order the photographs were taken, and the
	 * order a file lands in is the order it appears in his upload feed and in
	 * everybody else's watchlist, for good. Nothing can put it back afterwards.
	 *
	 * Three transports published three files at once, so which of the three
	 * landed first was whichever answer came back first, and a file whose
	 * description was typed a second later overtook the one above it. He said
	 * what the fix is worth: "I would not mind waiting a few moments longer."
	 *
	 * So one file is published at a time, and it is always the topmost file
	 * that is going up. The other two transports are not idle: they go on
	 * sending the rest of the batch to the stash ahead of time, which is where
	 * nearly all of the waiting was. The publish call itself is one request
	 * against bytes that are already on the server.
	 */
	function orderWanted() {
		return !settings || settings.publishInOrder !== false;
	}

	/**
	 * Whether this file is on its way up in this run, wherever it has got to.
	 *
	 * The question a waiting file has to ask about the ones above it, and it is
	 * NOT `ready`: a file already on its way is not ready, a file whose
	 * description settled a moment ago is not ready yet, and both of them are
	 * going. So the two clocks are discounted and the transport state is set
	 * aside, exactly as eligibleSoon() does it, and what is left is the
	 * decision rather than the mechanism.
	 *
	 * Everything that needs a person is false here, and that is what stops one
	 * stuck file holding up the rest for ever: a file with an error, a name
	 * Commons refuses, a clash, no description, no licence, or bytes this
	 * browser no longer has, is a file the queue steps around. So is a file
	 * nobody asked for while the queue is waiting, which is what lets "Publish
	 * the ticked files" step over the unticked ones above them.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function goingUp( job ) {
		if ( job.cancelled || job.state === STATES.DONE ) {
			return false;
		}
		if ( publishInFlight( job ) ) {
			return true;                     // its publish call is already out
		}
		if ( job.state === STATES.ERROR ) {
			return false;                    // waiting for a person, not a turn
		}
		var asked = {};
		Object.keys( job ).forEach( function ( key ) {
			asked[ key ] = job[ key ];
		} );
		asked.retryAt = 0;
		asked.editedAt = 0;
		// Being sent ahead of time is not a reason to think a file is not
		// coming: it is the reason to think it is.
		asked.state = fullyStashed( job ) ? STATES.STASHED : STATES.NEW;
		return !!ready( asked );
	}

	/**
	 * Whether this file's own publish call is out right now.
	 *
	 * Read off the state rather than a flag of its own, because the state is
	 * what the row shows and the two must not be able to disagree. `prestashing`
	 * is what tells a file being sent ahead of time apart from one being
	 * published, and refreshStatus asks it the same way.
	 *
	 * It stays true while a publish that lost its connection is checked against
	 * Commons: processJob's always() has already given the transport back, but
	 * until alreadyPublished() answers nobody knows whether that file landed,
	 * and a file let past in the meantime could land in front of one that had.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function publishInFlight( job ) {
		return job.state === STATES.PUBLISHING ||
			( job.state === STATES.UPLOADING && !prestashing[ job.id ] );
	}

	/**
	 * The file that has to be published before this one, if there is one.
	 *
	 * @param {Object} job
	 * @return {Object|null}
	 */
	function earlierPending( job ) {
		if ( !orderWanted() ) {
			return null;
		}
		var i;
		// ONE publish at a time, wherever in the list it sits. This is not the
		// same question as the scan below, and the first version of this shipped
		// with only the scan, which does not work: a file becomes publishable
		// AFTER a file below it has already started, looks up, finds nothing
		// pending above it and goes at once. Two publish calls are then out
		// together and which lands first is which answer comes back first,
		// which is the entire defect this exists to stop.
		//
		// Found by running the reporter's own workflow against it: his top file
		// had no description yet, so it was rightly stepped over and the one
		// below went; he then finished describing it and it published alongside.
		// Pressing "Publish anyway" on a low row and then on a high one did it
		// with no timing luck at all.
		for ( i = 0; i < jobs.length; i++ ) {
			if ( jobs[ i ] !== job && publishInFlight( jobs[ i ] ) ) {
				return jobs[ i ];
			}
		}
		// And among the files that could go now, the topmost goes first. Asked
		// only of the topmost file that could go, because if that one has to
		// wait then so does everything under it: whatever is holding it back
		// sits above it, and therefore above them too.
		var at = jobs.indexOf( job );
		for ( i = 0; i < at; i++ ) {
			if ( goingUp( jobs[ i ] ) ) {
				return jobs[ i ];
			}
		}
		return null;
	}

	/** Whether a file was part sent, with a key to carry on into. */
	function halfSent( job ) {
		return !!job.filekey && ( job.offset || 0 ) > 0;
	}

	/**
	 * The file to send ahead of time next, or null.
	 *
	 * A file already part sent is finished before another is started, so
	 * that closing the tab leaves as little half sent as possible. Asked for
	 * on 2026-10-23. A limit on how many files may wait in the stash came in
	 * the same day and went out again within hours: it was meant for a stash
	 * that Commons clears after six hours, and Commons keeps it for two days
	 * ($wgUploadStashMaxAge, raised for UploadWizard), while the limit kept
	 * most of a batch from going up as it was being described.
	 *
	 * @return {Object|null}
	 */
	function nextPrestash() {
		var waiting = jobs.filter( stashEligible );
		return waiting.filter( halfSent )[ 0 ] || waiting[ 0 ] || null;
	}

	function pump() {
		// NOT wrapped in a check on `paused`. ready() already holds that check,
		// and it holds the exception to it: a file asked for by name with
		// Retry, with "Publish anyway" or from "Publish the ticked files" goes
		// while the rest of the queue waits. Wrapping the loop as well meant
		// those buttons said what they would do and then did nothing until the
		// whole queue was started too, which is the second press this file has
		// twice been fixed to remove.
		var held = null;
		// Whether what was sent days ago is still on Commons. The answer
		// comes later, and pumps.
		checkOldStashes();
		while ( running < CONCURRENCY ) {
			// Never a second transport for a file that has one. Its row can be
			// put back to waiting while its bytes are still being sent ahead of
			// time, by a button pressed in the moment before that transfer has
			// finished stopping, and ready() reads only the row. Two transfers
			// of one file write one checkpoint, and the first to finish takes
			// the other's abort handle with it. The file goes when they land.
			var next = jobs.filter( ready ).filter( function ( j ) {
				return !prestashing[ j.id ];
			} )[ 0 ];
			if ( !next ) {
				break;
			}
			// One publish at a time when the order matters, and always the
			// topmost. Nothing else has to be arranged for that: the file just
			// started is above every file still waiting, so the next turn
			// round this loop finds itself behind it and stops.
			held = earlierPending( next );
			if ( held ) {
				break;
			}
			processJob( next );
		}
		// Publishing first, always: a file that can be finished should not wait
		// behind one that is only being sent ahead of time. What is left of the
		// three transports carries the rest of the batch up in the background.
		while ( running < CONCURRENCY ) {
			var early = nextPrestash();
			if ( !early ) {
				break;
			}
			prestashJob( early );
		}
		// And the captions of what was published, files from before a reload
		// included, one at a time.
		pumpStructured();
		updateSummary();
		// Something may become eligible purely with the passage of time. A
		// backoff expiring, or metadata that has settled. Waking says there is
		// such a thing pending, which is the difference between a queue that
		// has finished and one that is between two beats of the same batch.
		// A queue held for its own order counts as idle as well, since idle
		// here means "nothing this call could start". The two-second wake
		// below asks only whether something waits on a clock, see there,
		// because without it a batch waiting out an earlier file's backoff
		// stopped dead until something on the page happened to pump it again.
		//
		// `held` is then kept OUT of the end-of-batch pause, below. This first
		// shipped with a comment arguing the pause could not misfire, on the
		// grounds that a file being waited for while nothing runs must be
		// sitting on one of the two clocks, which `waking` would catch. That
		// was wrong, and goingUp() says why forty lines up: a publish whose
		// connection died has its transport released by processJob's always()
		// while the row is still PUBLISHING, and it is held on deliberately
		// until alreadyPublished() says whether it landed. So `running` is 0,
		// no clock is set, and the queue announced "Batch finished", paused
		// itself, and left the rest of the batch sitting on the server with
		// nothing able to start it: the check's own pump() then found a paused
		// queue. It is the steady state of the second half of every ordered
		// batch, one rate limit away. A queue with a file it is waiting for has
		// not finished, whatever the clocks say.
		var idle = running === 0 && ( !!held || !jobs.some( ready ) ) &&
				!nextPrestash(),
			waking = jobs.some( function ( j ) {
				return ( j.retryAt && j.retryAt > Date.now() ) || editedRecently( j );
			} ),
			// A publish whose answer is not in yet is not finished either, with
			// or without a file behind it, and `held` caught it only with one.
			// Found 2026-10-17. The last file of a batch lost its connection while
			// publishing, and the queue said "Batch finished" and paused before
			// Commons had said whether it landed. It had not, and its retry
			// then waited for a Publish nobody knew to press. The answer always
			// comes, and pumps, so the pause still happens once the file has
			// landed or been sent again. Kept out of `idle`, which only decides
			// whether to wake on a clock, and this is not one.
			unsettled = jobs.some( publishInFlight );

		// A finished batch used to leave the queue running, and on the same
		// page a second batch then published each file the moment its
		// description was typed, which is the one thing this tool exists not to
		// do. Reported from real use on 2026-09-04 by somebody who had to reach
		// for Pause to stop it. So the queue goes back to waiting when the work
		// runs out: describing is always safe, and publishing is always asked
		// for. It only happens after something was actually published, so it
		// cannot pause a queue that was started and had nothing to do.
		// `publishedSinceStart`, NOT a DONE row still sitting in the list. The
		// two used to be the same thing. Now that a published file leaves the
		// list a few seconds after it lands, asking the list would mean a
		// batch that tidied itself away before the last file finished left the
		// queue RUNNING, and the next description typed on that page would go
		// straight up. That is exactly the defect this block exists to stop,
		// reported on 2026-09-04, and it would have come back through the door
		// the tidying opened.
		if ( !paused && idle && !held && !waking && publishedSinceStart && !unsettled ) {
			paused = true;
			publishedSinceStart = false;
			publishedThisRun = {};
			logEvent( 'batch finished, the queue is waiting again' );
			mw.notify( 'Batch finished. The queue is waiting again, so you can ' +
				'describe the next files without them going up as you type.' );
			updateSummary();                  // the button says Publish again
		}

		// A batch should not go on filling the screen with the work it has
		// finished. setState arms this as each file lands; asking again here
		// catches the rows that were already published when the queue came
		// back, and the case where the setting was switched on later.
		tidySoon();
		// Only when the file being waited for is not moving. A queue held
		// behind a publish that is in flight explains itself: that file's own
		// "publish start" is the line above, and saying so again would put one
		// line per file into the log somebody pastes into a bug report, which
		// is a hundred lines saying the setting is on. A file held behind a
		// backoff or a settle window is the one that looks like a queue that
		// has stopped, and that is the one worth a line.
		//
		// Once per hold, not once per pump: this runs on every keystroke, and a
		// three-minute backoff would otherwise write it a hundred times. Once
		// per HOLD and not once per file: a file held, then sent ahead of time,
		// then held again by the same backoff is two holds and says so twice.
		var stalled = held && ( held.state === STATES.NEW ||
				held.state === STATES.STASHED ) ? held : null;
		if ( heldForOrder !== ( stalled ? stalled.id : null ) ) {
			var wasHeld = heldForOrder;
			heldForOrder = stalled ? stalled.id : null;
			if ( stalled ) {
				logEvent( 'the files are published in order, so the queue is ' +
					'waiting for this one', {}, stalled.meta.filename );
			}
			// The log is off by default, so the row has to carry it too. One
			// row, not a note on each of the forty that are waiting: the queue
			// is waiting for THIS file, and that is the row to look at. Both
			// are redrawn, so the one that has stopped holding the queue stops
			// saying that it does.
			[ wasHeld, heldForOrder ].forEach( function ( id ) {
				if ( id && rows[ id ] ) {
					rows[ id ].refreshStatus();
				}
			} );
		}
		// Whatever is running. Found 2026-10-23. This waited for nothing to be
		// running, and a file sent ahead of time holds a transport for as long
		// as it takes to go up, half an hour for a large video, while nothing
		// that transfer does pumps. A file waiting out a backoff or a settle
		// window was not looked at again until it ended, and in an ordered
		// batch every file below it waited too. Still one timer at a time and
		// only while something waits on a clock, so it ends by itself, and a
		// wake that finds every transport busy starts nothing.
		if ( waking && !pumpTimer ) {
			pumpTimer = setTimeout( function () {
				pumpTimer = null;
				pump();
			}, 2000 );
		}
	}

	/**
	 * Show the batch progress in the tab title.
	 *
	 * Taken from [[User:Rillke/bigChunkedUpload.js]], which puts the percentage
	 * there so a long upload can be watched from a background tab. For a batch
	 * the useful number is how many files are done, not the bytes of one file.
	 */
	function updateTitle() {
		// Found 2026-10-23. This counted the published files still on the
		// list, and a published file leaves the list a few seconds after it
		// lands, so with the default settings a batch of a hundred read 2/72
		// after thirty. What this run published is counted apart from the
		// list. A file it published counts once, whether its row is still
		// there or not, and a file published before the run began is not part
		// of the run at all.
		var done = Object.keys( publishedThisRun ).length,
			left = jobs.filter( function ( j ) {
				return j.state !== STATES.DONE && !publishedThisRun[ j.id ];
			} ).length,
			busy = jobs.some( function ( j ) {
				return j.state === STATES.UPLOADING || j.state === STATES.PUBLISHING;
			} );
		if ( !busy ) {
			if ( originalTitle ) {
				document.title = originalTitle;
				originalTitle = null;
			}
			return;
		}
		if ( !originalTitle ) {
			originalTitle = document.title;
		}
		document.title = done + '/' + ( done + left ) + ' uploaded - batch upload';
	}

	/*
	 * A written record of what the tool did. Off by default, because most of the
	 * time the rows say enough; on when something has gone wrong and "it failed"
	 * is not a useful answer.
	 */
	var logLines = [],
		// One line per transfer in flight, kept apart from the record because
		// it is rewritten many times a second and then thrown away. The record
		// keeps the summary; this keeps the suspense.
		logLive = {},
		logStarted = Date.now(),
		logHeaderWritten = false,
		// Whether the panel holds the record as it stands, so that the next
		// line can go in on its own.
		logDrawn = false;

	function escapeHtml( text ) {
		return String( text === undefined || text === null ? '' : text )
			.replace( /&/g, '&amp;' ).replace( /</g, '&lt;' )
			.replace( />/g, '&gt;' ).replace( /"/g, '&quot;' );
	}

	/**
	 * Which colour an event wears.
	 *
	 * By what it MEANS, not by where it was written: a reader scanning four
	 * thousand lines is looking for the red ones.
	 *
	 * @param {string} text
	 * @return {string}
	 */
	function logKind( text ) {
		if ( /fail|refus|error|truncat|lost|could not/i.test( text ) ) {
			return 'bad';
		}
		if ( /done|published|restored|copied|ready/i.test( text ) ) {
			return 'ok';
		}
		if ( /warn|past|ahead|again|waiting|paused/i.test( text ) ) {
			return 'warn';
		}
		if ( /session|storage/i.test( text ) ) {
			return 'info';
		}
		return 'plain';
	}

	/** A bar, a percentage and what it is doing, for a transfer in flight. */
	function progressBar( fraction, done, total, rate ) {
		var width = 24,
			filled = Math.max( 0, Math.min( width, Math.round( fraction * width ) ) ),
			eta = rate > 0 ? Math.round( ( total - done ) / rate ) : null;
		return '[' + new Array( filled + 1 ).join( '█' ) +
			new Array( width - filled + 1 ).join( '·' ) + '] ' +
			// Padded by hand, because padStart is newer than the ES5 these
			// scripts are held to. It was the only such call in the file.
			( '  ' + Math.round( fraction * 100 ) ).slice( -3 ) + '%  ' +
			humanBytes( done ) + '/' + humanBytes( total ) +
			( rate ? '  ' + ( rate / 1048576 ).toFixed( 2 ) + 'MiB/s' : '' ) +
			( eta !== null && eta > 0 ? '  eta ' + eta + 's' : '' );
	}

	/** One line of the record as the panel holds it, a single node per line. */
	function logLineHtml( entry ) {
		return '<span>' + entry.html + '\n</span>';
	}

	/**
	 * Bring the panel up to date with the record and the transfers in flight.
	 *
	 * Found 2026-10-23. Every line, and every progress tick of every transfer,
	 * used to hand the whole record to the browser as one string to parse
	 * again. Once the record is full that is four thousand lines, over a
	 * megabyte, several times a second, and a long batch with the log on
	 * lagged while descriptions were being typed. The record now goes in
	 * whole only when the panel does not hold it yet. After that a new line
	 * is added on its own, and a tick rewrites only the transfer lines.
	 *
	 * @param {Object} [added] The entry just written to the record
	 */
	function renderLog( added ) {
		if ( !dialog || !dialog.$logText || !settings || !settings.showLog ) {
			// What is written meanwhile does not reach the panel, so the next
			// time it is drawn, it is drawn from the record.
			logDrawn = false;
			return;
		}
		var pre = dialog.$logText[ 0 ],
			over;
		if ( added ) {
			// A record with a line in it is a panel to show. Found 2026-10-23.
			// Only the settings showed it, so ticking the box in Settings, or
			// starting with it ticked and nothing written yet, left it hidden
			// until the page was reloaded.
			dialog.$log.show();
		}
		if ( !logDrawn ) {
			// The record first, then the transfer lines in an element of
			// their own after it, so a tick never touches the record.
			pre.innerHTML = '<span>' + logLines.map( logLineHtml ).join( '' ) +
				'</span><span></span>';
			logDrawn = true;
		} else if ( added ) {
			pre.firstChild.insertAdjacentHTML( 'beforeend', logLineHtml( added ) );
			// The cap and Clear both take lines off the front of the record.
			// Following its length takes the same lines off the panel. Counted
			// once, because a browser may count the nodes again every time it
			// is asked after one has gone, and Clear takes four thousand.
			over = pre.firstChild.childNodes.length - logLines.length;
			for ( ; over > 0; over-- ) {
				pre.firstChild.removeChild( pre.firstChild.firstChild );
			}
		}
		pre.lastChild.innerHTML = Object.keys( logLive ).map( function ( id ) {
			return '<span class="cbu-log-live">' + escapeHtml( logLive[ id ] ) + '</span>';
		} ).join( '\n' );
		pre.scrollTop = pre.scrollHeight;
	}

	/**
	 * Show a transfer as it happens, in place.
	 *
	 * @param {Object} job
	 * @param {number} fraction 0 to 1
	 * @param {number} done Bytes sent
	 * @param {number} total Bytes in the file
	 * @param {number} rate Bytes per second, or 0 while it is unknown
	 */
	function logProgress( job, fraction, done, total, rate ) {
		logLive[ job.id ] = '   ↑ ' + job.meta.filename + '  ' +
			progressBar( fraction, done, total, rate );
		renderLog();
	}

	function logProgressEnd( job ) {
		delete logLive[ job.id ];
		renderLog();
	}

	/**
	 * Start the record again from here.
	 *
	 * Nothing but the record goes: the queue, the files and the checkpoints are
	 * untouched, which is why this asks nothing before doing it. What it is for
	 * is the long session, where the run being watched is two hundred lines
	 * below the three runs before it.
	 *
	 * Undo instead of a question, for a few seconds after. Since 4 November
	 * 2026 the broom that calls this is a small icon right beside the one that
	 * copies the record, so the slip of a pointer is the likely way to press
	 * it, and the record is the half of a bug report nothing else can give
	 * back. A question every time is a question people learn to click through.
	 *
	 * The live transfer lines are left alone. They are not a record, they are
	 * what is happening right now, and taking them away would be the log lying
	 * about an upload still on the wire.
	 */
	function clearLog() {
		var putBack = emptyLog(),
			undo = new OO.ui.ButtonWidget( { label: 'Undo', framed: false } );
		undo.on( 'click', function () {
			undo.setDisabled( true );        // one offer, one use
			putBack();
		} );
		mw.notify( $( '<span>' ).append(
			document.createTextNode( 'Log cleared. ' ), undo.$element
		) );
	}

	/**
	 * Empty the record, and hand back what puts it as it was.
	 *
	 * Apart from clearLog() so that emptying the whole list can take the log
	 * with it and offer one Undo for both, as the bin that empties it does.
	 *
	 * @return {Function} puts the record back, with whatever came after it
	 */
	function emptyLog() {
		var kept = logLines,
			keptStarted = logStarted,
			keptHeader = logHeaderWritten;
		logLines = [];
		// The +12.4s on every line is measured from the start of the record, so
		// a record starting here has to start its clock here, or the first line
		// of a fresh log says +2h.
		logStarted = Date.now();
		// And the next thing that happens writes the session header again:
		// script version, user, chunk size, connection. A log with no header is
		// the half of a bug report that cannot be answered.
		logHeaderWritten = false;
		// One line rather than none. The panel hides itself when the record is
		// empty, so clearing it took the log and the button that cleared it off
		// the screen together, which reads as a fault and not as an empty log.
		logEvent( 'log cleared' );
		var cleared = logLines[ logLines.length - 1 ];
		return function () {
			// The record as it was, then whatever has been written since, all
			// but the line saying it was cleared, under the same cap.
			logLines = kept.concat( logLines.filter( function ( entry ) {
				return entry !== cleared;
			} ) ).slice( -4000 );
			logStarted = keptStarted;
			logHeaderWritten = keptHeader || logHeaderWritten;
			// Drawn again whole, since lines are coming back at the front.
			logDrawn = false;
			renderLog();
		};
	}

	/** Bytes as a person reads them, and as small as stays exact. */
	function humanBytes( n ) {
		var bytes = Number( n ) || 0;
		if ( bytes >= 1048576 ) {
			return ( bytes / 1048576 ).toFixed( bytes >= 10485760 ? 0 : 1 ) + 'MiB';
		}
		if ( bytes >= 1024 ) {
			return Math.round( bytes / 1024 ) + 'KiB';
		}
		return bytes + 'B';
	}

	/**
	 * One line of the record.
	 *
	 * Written as "time  since  subject  event  key=value …" on purpose. The
	 * only reason to read this file is that something went wrong, and then
	 * what is wanted is a grep and a comparison between two runs, not prose.
	 * The seconds since the log started sit next to the clock because "this
	 * took 40 s" is the question a slow upload actually raises.
	 *
	 * @param {string} text What happened
	 * @param {Object} [facts] Key-value details, appended in order
	 * @param {string} [subject] The file it is about
	 */
	function logEvent( text, facts, subject ) {
		var now = new Date(),
			stamp = now.toISOString().slice( 11, 23 ),
			since = ( ( now.getTime() - logStarted ) / 1000 ).toFixed( 1 ),
			kind = logKind( text ),
			plain = stamp + '  +' + since + 's  ' +
				( subject ? subject + '  ' : '' ) + text,
			html = '<span class="cbu-log-t">' + stamp + '</span> ' +
				'<span class="cbu-log-since">+' + since + 's</span>  ' +
				( subject ? '<span class="cbu-log-file">' + escapeHtml( subject ) +
					'</span>  ' : '' ) +
				'<span class="cbu-log-' + kind + '">' + escapeHtml( text ) + '</span>';
		Object.keys( facts || {} ).forEach( function ( key ) {
			var value = facts[ key ];
			if ( value === undefined || value === null || value === '' ) {
				return;
			}
			plain += ' ' + key + '=' + value;
			html += ' <span class="cbu-log-k">' + escapeHtml( key ) + '=</span>' +
				'<span class="cbu-log-v">' + escapeHtml( value ) + '</span>';
		} );
		var entry = { plain: plain, html: html };
		logLines.push( entry );
		if ( logLines.length > 4000 ) {
			logLines.splice( 0, logLines.length - 4000 );
		}
		renderLog( entry );
	}

	/**
	 * What the run was, before what it did.
	 *
	 * A log that starts at the first upload cannot answer "why is this slow
	 * for you and not for me". The settings that decide it are not in it. This
	 * is written once, the first time anything is recorded.
	 */
	/**
	 * What this build is, in one line, with no file names in it.
	 *
	 * Built here rather than read out of the log, because the log can be
	 * switched off and the first thing missing from every report is which
	 * build it came from.
	 *
	 * @return {string}
	 */
	/*
	 * The last few errors the browser threw, kept for a report.
	 *
	 * An uncaught exception and a rejected promise nobody handled are what
	 * actually explain "it stopped working", and they are gone the moment the
	 * console is closed. Ten of them, because a report is not a transcript,
	 * and from the whole page rather than from this script alone: another
	 * gadget throwing is a real cause of this one stopping.
	 */
	var consoleErrors = [],
		errorsWatched = false;

	function noteError( text ) {
		consoleErrors.push( new Date().toISOString().slice( 11, 23 ) + '  ' +
			String( text ).slice( 0, 300 ) );
		if ( consoleErrors.length > REPORT_ERROR_LINES ) {
			consoleErrors.shift();
		}
	}

	function watchErrors() {
		if ( errorsWatched ) {
			return;
		}
		errorsWatched = true;
		window.addEventListener( 'error', function ( event ) {
			// A load.php URL is longer than the message it belongs to, so it
			// is cut to the part that says which module.
			var where = event.filename ?
				' at ' + String( event.filename ).replace( /^https?:\/\/[^/]+/, '' )
					.slice( 0, 120 ) + ':' + event.lineno : '';
			noteError( ( event.message || 'error' ) + where );
		} );
		window.addEventListener( 'unhandledrejection', function ( event ) {
			var why = event.reason;
			noteError( 'unhandled rejection: ' + ( why && why.message ?
				why.message : String( why ) ) );
		} );
	}

	function reportFacts() {
		var conn = navigator.connection || {},
			states = {},
			parts = [];
		jobs.forEach( function ( job ) {
			states[ job.state ] = ( states[ job.state ] || 0 ) + 1;
		} );
		function add( key, value ) {
			if ( value !== undefined && value !== null && value !== '' ) {
				parts.push( key + '=' + value );
			}
		}
		add( 'script', SCRIPT_VERSION );
		add( 'browser', ( navigator.userAgent.match(
			/(Chrome|Firefox|Safari|Edg)\/[\d.]+/ ) || [ 'unknown' ] )[ 0 ] );
		add( 'files', jobs.length );
		Object.keys( states ).forEach( function ( state ) {
			add( state, states[ state ] );
		} );
		add( 'chunk', humanBytes( chunkBytes() ) );
		add( 'concurrency', CONCURRENCY );
		// Unknown, not off, while the settings are on their way.
		add( 'prestash', !settings ? 'unknown' : prestashWanted() ? 'on' : 'off' );
		add( 'publishInOrder', orderWanted() ? 'on' : 'off' );
		add( 'captions', !settings || settings.writeCaptions !== false ? 'on' : 'off' );
		add( 'keepBytes', keepBytesWanted === null ? 'unknown' :
			keepBytesWanted ? 'on' : 'off' );
		add( 'downlink', conn.downlink ? conn.downlink + 'Mbit' : undefined );
		add( 'effectiveType', conn.effectiveType );
		return parts.join( ' ' );
	}

	function logHeader() {
		// Not before the settings are in. A session gets one header, and one
		// written while they were on their way described the defaults and not
		// this run. Sending ahead of time waits for them as well, so that
		// header would also have said it was off for everybody who has it on.
		if ( logHeaderWritten || !settings ) {
			return;
		}
		logHeaderWritten = true;
		var conn = navigator.connection || {};
		logEvent( 'session', {
			script: SCRIPT_VERSION,
			user: mw.config.get( 'wgUserName' ),
			chunk: humanBytes( chunkBytes() ),
			concurrency: CONCURRENCY,
			prestash: prestashWanted() ? 'on' : 'off',
			publishInOrder: orderWanted() ? 'on' : 'off',
			captions: !settings || settings.writeCaptions !== false ? 'on' : 'off',
			keepBytes: keepBytesWanted === null ? 'unknown' : keepBytesWanted ? 'on' : 'off',
			downlink: conn.downlink ? conn.downlink + 'Mbit' : undefined,
			effectiveType: conn.effectiveType,
			ua: ( navigator.userAgent.match( /(Chrome|Firefox|Safari|Edg)\/[\d.]+/ ) ||
				[ 'unknown' ] )[ 0 ]
		} );
		if ( navigator.storage && navigator.storage.estimate ) {
			navigator.storage.estimate().then( function ( est ) {
				logEvent( 'storage', {
					quota: humanBytes( est.quota || 0 ),
					used: humanBytes( est.usage || 0 )
				} );
			} );
		}
	}

	/**
	 * Forget why a file stopped, and stop treating it as stopped.
	 *
	 * Editing any field cleared `job.error` and left `job.state` at ERROR, so
	 * the row went on wearing the "needs attention" chip with nothing left to
	 * explain it. The two belong together: a reason that no longer applies
	 * cannot go on blocking the file.
	 *
	 * The move is written to the log, as setState() writes every other one,
	 * but only when there is a move, since this runs on every keystroke.
	 * Found 2026-10-23. The record went from a file stopped to that file
	 * being published, with nothing in between to say how it was let go.
	 *
	 * @param {Object} job
	 * @return {boolean} whether the file was stopped, so its row is out of date
	 */
	function clearError( job ) {
		job.error = null;
		if ( job.state === STATES.ERROR ) {
			job.state = fullyStashed( job ) ? STATES.STASHED : STATES.NEW;
			logEvent( 'state ' + job.state, null, job.meta.filename );
			return true;
		}
		return false;
	}

	/* ------------------------------------ structured data, after publishing */

	// When a caption that could not be saved is tried again. After the last
	// try the row says so, and the file stays in the list.
	var STRUCTURED_BACKOFF = [ 30000, 120000, 600000 ],
		// How many times a moment's trouble is waited out, about an hour,
		// before the row says the captions could not be saved and offers
		// its button. An internal error of Commons that comes back every
		// time would otherwise be waited on for as long as the page is open.
		STRUCTURED_WAITS = 7,
		structuredBusy = false,
		structuredWake = null,
		structuredWakeAt = 0,
		// Which published files may have their captions written now, and why,
		// in memory only: 'published' from this page, 'asked' by their button.
		// A reload starts with none, so opening the tool writes nothing by
		// itself, as CONTRIBUTING.md asks of every write. Found in review on
		// 1 November 2026, before this went live: captions left over from an
		// earlier visit were written the moment the workspace opened.
		structuredGo = {};

	/**
	 * Whether a refusal is the moment's and not the captions': no answer,
	 * too many edits, or Commons read-only for maintenance. These spend no
	 * try, as they spend none of a publish. The review before this went live
	 * found twelve minutes of them enough to leave a whole batch failed.
	 *
	 * @param {string} code
	 * @return {boolean}
	 */
	function structuredTransient( code ) {
		return code === 'http' || code === 'ratelimited' || code === 'readonly' ||
			code === 'maxlag' || /^internal_api_error/.test( String( code ) );
	}

	/**
	 * Whether a file went up over one already on Commons, as a new version
	 * of it. The page stays as it was, and so do the captions on it.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function overExistingFile( job ) {
		var warned = job.warnings || {};
		return !!job.nameTaken || !!warned.exists || !!warned[ 'page-exists' ];
	}

	/**
	 * Note what a file just published is still to be given in structured data.
	 *
	 * The captions are taken now, from the form it was published with, since a
	 * published row cannot be edited and nothing later should change them.
	 * Only for a page this publish created. A settings page not read yet does
	 * not stop them being noted, and pumpStructured() asks it again before
	 * anything is written.
	 *
	 * @param {Object} job
	 */
	function queueStructured( job ) {
		if ( job.structured || overExistingFile( job ) ) {
			return;
		}
		var labels = {},
			// Chosen one by one on the row, so the setting for captions has no
			// say over them, and the one for the field has.
			depicts = settings && !settingsUnread && settings.showDepicts === false ? [] :
				depictsList( job.meta ).map( function ( item ) {
					return { id: item.id, label: item.label, prominent: item.prominent };
				} );
		if ( !( settings && !settingsUnread && settings.writeCaptions === false ) ) {
			fileCaptions( job.meta ).forEach( function ( c ) {
				if ( c.text ) {
					labels[ c.lang ] = c.text;
				}
			} );
		}
		if ( Object.keys( labels ).length || depicts.length ) {
			job.structured = { labels: labels, tries: 0 };
			if ( depicts.length ) {
				job.structured.depicts = depicts;
			}
		}
	}

	/** Whether a published file is still to be given its captions. */
	function structuredPending( job ) {
		return job.state === STATES.DONE && !job.cancelled && !!job.structured &&
			!job.structured.done && !job.structured.failed;
	}

	/**
	 * Whether the tool is giving a published file its captions, by itself.
	 *
	 * Those published from this page, once the settings page has been read,
	 * and those whose button was pressed, while the login lasts and this tab
	 * holds the list. Any other file still to be given them waits on its
	 * row, and its button says so.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function structuredWriting( job ) {
		var go = structuredGo[ job.id ];
		return structuredPending( job ) && !!go && !sessionLost && !upgradedElsewhere &&
			( go === 'asked' || ( !!settings && !settingsUnread ) );
	}

	/**
	 * What the button of a published file would write, since its form,
	 * where the captions were shown, cannot be opened again.
	 *
	 * @param {Object} job
	 * @return {string}
	 */
	function captionsTitle( job ) {
		var want = job.structured || {},
			labels = want.labels || {},
			parts = Object.keys( labels ).map( function ( lang ) {
				return 'the caption "' + labels[ lang ] + '" in ' + lang;
			} );
		if ( ( want.depicts || [] ).length ) {
			parts.push( 'what it depicts, ' + want.depicts.map( function ( item ) {
				return ( item.label || item.id ) + ( item.prominent ? ' as the main subject' : '' );
			} ).join( ', ' ) );
		}
		return 'Gives the file ' + parts.join( ', ' ) + '.';
	}

	/** Whether a published file's captions wait for their button. */
	function structuredWaiting( job ) {
		return structuredHeld( job ) && !structuredWriting( job ) &&
			!sessionLost && !upgradedElsewhere;
	}

	/**
	 * Whether a published file stays in the list for its captions.
	 *
	 * While they are being saved, while they wait for their button, and
	 * after they could not be saved, so that the row can say so. The sweep
	 * that takes published files off the list leaves it.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function structuredHeld( job ) {
		return job.state === STATES.DONE && !!job.structured && !job.structured.done;
	}

	/**
	 * The button of a published file whose captions are not being written,
	 * after a reload, an unread settings page or a failure. Pressing it is
	 * the click that writes them, and it starts their tries afresh.
	 *
	 * @param {Object} job
	 */
	function askForCaptions( job ) {
		if ( !structuredHeld( job ) ) {
			return;
		}
		structuredGo[ job.id ] = 'asked';
		job.structured.tries = 0;
		delete job.structured.waits;
		delete job.structured.failed;
		delete job.structured.retryAt;
		delete job.structured.error;
		saveJob( job );
		if ( rows[ job.id ] ) {
			rows[ job.id ].refreshStatus();
		}
		pumpStructured();
		// The bar counts the files that wait for this button.
		updateSummary();
	}

	/**
	 * Give the published files their captions, one at a time.
	 *
	 * Asked from pump() and from the button. Nothing is written while the
	 * login is gone or another tab holds the queue. A file that failed waits
	 * out its backoff, and a timer comes back for the soonest one.
	 */
	function pumpStructured() {
		if ( structuredBusy || !api || sessionLost || upgradedElsewhere ) {
			return;
		}
		// Switched off in Settings once they were noted: captions or depicts
		// go unwritten, and the other is written all the same.
		var noCaptions = !!settings && !settingsUnread && settings.writeCaptions === false,
			noDepicts = !!settings && !settingsUnread && settings.showDepicts === false;
		if ( noCaptions || noDepicts ) {
			jobs.forEach( function ( j ) {
				var dropCaptions = noCaptions && structuredHeld( j ) &&
						Object.keys( j.structured.labels || {} ).length > 0,
					dropDepicts = noDepicts && structuredHeld( j ) &&
						( j.structured.depicts || [] ).length > 0;
				if ( dropCaptions || dropDepicts ) {
					if ( dropCaptions ) {
						j.structured.labels = {};
					}
					if ( dropDepicts ) {
						delete j.structured.depicts;
					}
					if ( !Object.keys( j.structured.labels || {} ).length &&
						!( j.structured.depicts || [] ).length ) {
						delete j.structured;
					}
					saveJob( j );
					if ( rows[ j.id ] ) {
						rows[ j.id ].refreshStatus();
					}
					tidySoon();
				}
			} );
		}
		var now = Date.now(),
			waiting = jobs.filter( structuredWriting ),
			job = waiting.filter( function ( j ) {
				return !( j.structured.retryAt > now );
			} )[ 0 ];
		if ( !job ) {
			var next = waiting.reduce( function ( soonest, j ) {
				return Math.min( soonest, j.structured.retryAt || Infinity );
			}, Infinity );
			// A timer already set for a later file would leave this one
			// waiting out the other's backoff.
			if ( next < Infinity && ( !structuredWake || next < structuredWakeAt ) ) {
				clearTimeout( structuredWake );
				structuredWakeAt = next;
				structuredWake = setTimeout( function () {
					structuredWake = null;
					pumpStructured();
				}, Math.max( 0, next - now ) + 50 );
			}
			return;
		}
		structuredBusy = true;
		writeStructured( job ).always( function () {
			structuredBusy = false;
			saveJob( job );
			if ( rows[ job.id ] ) {
				rows[ job.id ].refreshStatus();
			}
			tidySoon();
			pumpStructured();
			updateSummary();
		} );
	}

	/**
	 * Give one published file its captions.
	 *
	 * What the file already has is read first, and only a language it has no
	 * caption in yet is written, so nothing a person or a bot put there in the
	 * meantime is replaced. The same read gives the id of the file's
	 * structured data, which the upload does not answer with.
	 *
	 * @param {Object} job
	 * @return {jQuery.Promise} Settled either way
	 */
	function writeStructured( job ) {
		var want = job.structured,
			written = [],
			depicted = [];
		return api.get( {
			action: 'wbgetentities',
			sites: 'commonswiki',
			titles: 'File:' + ( job.pageTitle || job.meta.filename ),
			props: 'labels|claims'
		} ).then( function ( data ) {
			var entities = ( data && data.entities ) || {},
				ids = Object.keys( entities ),
				entity = ids.length === 1 ? entities[ ids[ 0 ] ] : null;
			// No id means the page cannot be read yet, which a file a few
			// seconds old sometimes cannot be. It is asked again later.
			if ( !entity || !/^M\d+$/.test( entity.id || '' ) ) {
				return $.Deferred().reject( 'notyet' ).promise();
			}
			var have = entity.labels || {},
				labels = {},
				// Only what it does not depict yet, see depictsClaims().
				claims = depictsClaims( want.depicts || [], entity ),
				change = {};
			Object.keys( want.labels || {} ).forEach( function ( lang ) {
				if ( !have[ lang ] ) {
					labels[ lang ] = { language: lang, value: want.labels[ lang ] };
					written.push( lang );
				}
			} );
			depicted = claims.map( function ( claim ) {
				return claim.mainsnak.datavalue.value.id;
			} );
			if ( !written.length && !claims.length ) {
				return 'nothing to add';
			}
			if ( written.length ) {
				change.labels = labels;
			}
			if ( claims.length ) {
				change.claims = claims;
			}
			return api.postWithEditToken( {
				action: 'wbeditentity',
				id: entity.id,
				data: JSON.stringify( change ),
				summary: uploadSummary( job )
			} );
		} ).then( function () {
			var saved = { languages: written.join( ' ' ) || 'none needed' };
			if ( depicted.length ) {
				saved.depicts = depicted.join( ' ' );
			}
			want.done = true;
			delete want.error;
			delete want.retryAt;
			logEvent( 'captions saved', saved, job.meta.filename );
		}, function ( code, result ) {
			// The login is gone, not the captions. No try is spent, and they
			// go once it is back, with everything else.
			if ( sessionCode( code ) ) {
				want.error = 'you are no longer logged in';
				sessionDied( null );
				return;
			}
			want.error = code === 'notyet' ? 'the file page could not be read yet' :
				code === 'http' ? 'Commons did not answer' :
					plainWikitext( ( result && result.error && result.error.info ) || '' ) ||
						String( code );
			if ( structuredTransient( code ) ) {
				want.waits = ( want.waits || 0 ) + 1;
				if ( want.waits > STRUCTURED_WAITS ) {
					want.failed = true;
					delete want.retryAt;
				} else {
					want.retryAt = Date.now() + STRUCTURED_BACKOFF[
						Math.min( want.waits, STRUCTURED_BACKOFF.length ) - 1 ];
				}
				logEvent( 'captions not saved yet', { error: want.error, waits: want.waits },
					job.meta.filename );
				return;
			}
			want.tries = ( want.tries || 0 ) + 1;
			if ( want.tries > STRUCTURED_BACKOFF.length ) {
				want.failed = true;
				delete want.retryAt;
			} else {
				want.retryAt = Date.now() + STRUCTURED_BACKOFF[ want.tries - 1 ];
			}
			logEvent( 'captions not saved', { error: want.error, tries: want.tries },
				job.meta.filename );
		} );
	}

	function setState( job, state ) {
		if ( job.cancelled ) {
			return;                          // the row is gone, do not resurrect it
		}
		job.state = state;
		// Published means the copy in the browser has done its job. Dropping it
		// here is what keeps a long batch from ending on a full disk. The space
		// in use falls as the queue advances.
		if ( state === STATES.DONE && job.stored ) {
			deleteBytes( job.id );
			job.stored = false;
		}
		if ( state === STATES.DONE ) {
			publishedSinceStart = true;      // the batch really did run
			tidySoon();                      // it is finished, so it can go
			// By id, so a file told twice that it is published counts once.
			publishedThisRun[ job.id ] = true;
			// And its captions, which the sweep armed above, being a timer,
			// waits for. See structuredHeld(). Published from this page, they
			// are written without being asked again.
			queueStructured( job );
			structuredGo[ job.id ] = 'published';
		}
		logHeader();
		logEvent( 'state ' + state, {
			error: job.error || undefined,
			filekey: job.filekey ? String( job.filekey ).slice( 0, 12 ) + '…' : undefined,
			offset: job.offset || undefined,
			attempts: job.attempts || undefined
		}, job.meta.filename );
		saveJob( job );
		if ( rows[ job.id ] ) {
			rows[ job.id ].refreshStatus();
		}
		updateSummary();
		updateTitle();
	}

	/**
	 * Which metadata blocks a JPEG head actually carries.
	 *
	 * Deliberately independent of the byte-surgery module, which is only loaded
	 * when something is going to be edited: the editor has to be able to say
	 * "there is no XMP here" before anyone commits to anything.
	 *
	 * @param {Uint8Array} bytes Head of the file
	 * @return {Object} { xmp, iptc }
	 */
	function segmentsInHead( bytes ) {
		var found = { xmp: false, iptc: false },
			i = 2;
		while ( i + 3 < bytes.length && bytes[ i ] === 0xFF ) {
			var marker = bytes[ i + 1 ];
			if ( marker === 0xDA ) {
				break;
			}
			var length = ( bytes[ i + 2 ] << 8 ) | bytes[ i + 3 ];
			if ( length < 2 ) {
				break;
			}
			var head = '', j;
			for ( j = 0; j < Math.min( 30, length ); j++ ) {
				head += String.fromCharCode( bytes[ i + 4 + j ] );
			}
			if ( marker === 0xE1 && head.indexOf( 'http://ns.adobe.com/xap/1.0/' ) === 0 ) {
				found.xmp = true;
			}
			if ( marker === 0xED && head.indexOf( 'Photoshop 3.0' ) === 0 ) {
				found.iptc = true;
			}
			i += 2 + length;
		}
		return found;
	}

	/*
	 * Reading the EXIF was wired to ADDING files, and files arrive four other
	 * ways: restored from storage when the workspace opens, re-bound when the
	 * same folder is chosen again, handed back by an undo, and matched by name
	 * when the bytes are supplied later. None of those read anything, so a
	 * queue that had been reloaded even once showed an empty EXIF editor and
	 * kept the file system date for every row, which is the date without a
	 * time in it. Anyone testing the tool reloads constantly, so in practice
	 * this was most of the time.
	 *
	 * Attaching bytes is now what triggers the read, wherever they come from.
	 * The reads stay one at a time; two hundred restored files must not open
	 * two hundred readers at once.
	 */
	var exifQueue = Promise.resolve(),
		exifAsked = {},
		// The read each file is still waiting for, by job id, gone once it
		// lands. fileForUpload() waits on it, see there.
		exifReading = {};

	function ensureExif( list ) {
		( list || jobs ).forEach( function ( job ) {
			var file = blobs[ job.id ];
			// A read that failed before 2026-10-23 is tried once more. Found in
			// review on 2026-10-24. The reader of that time gave up on a
			// photograph with more than half a megabyte of metadata ahead of
			// its frame, and stored a record with no time in it, which every
			// read that worked has. A file already read is never read again,
			// so such a photograph kept the day of the file system and no
			// place after the wider read came in, and its own point typed back
			// counted as an edit that rebuilt its EXIF. Those records were
			// written before the guess at the date was remembered, so the day
			// of the file system goes back first, in UTC as the version of that
			// time dated a new file, and a date a preset or a copy wrote
			// stands. It is also the mark that the record was seen to, so a
			// file that still cannot be read is not read again on every load.
			if ( job.exifNow && job.exifNow.timestamp === undefined &&
				job.dateGuess === undefined && job.state !== STATES.DONE &&
				file && file.type === 'image/jpeg' && !exifAsked[ job.id ] ) {
				job.dateGuess = new Date( file.lastModified ).toISOString().slice( 0, 10 );
				delete job.exifNow;
			}
			if ( job.exifNow || exifAsked[ job.id ] || !blobs[ job.id ] ) {
				return;
			}
			exifAsked[ job.id ] = true;
			// On after a read that failed too. Found in review on 2026-11-22. A
			// throw in one read rejected the queue, and every file after it, a
			// photograph as much as a video, kept the date of the file system
			// and no place for the rest of the session.
			var run = function () {
				return applyExif( job );
			};
			exifQueue = exifQueue.then( run, run );
			var read = exifQueue,
				landed = function () {
					if ( exifReading[ job.id ] === read ) {
						delete exifReading[ job.id ];
					}
				};
			exifReading[ job.id ] = read;
			read.then( landed, landed );
		} );
		return exifQueue;
	}

	/**
	 * Read a file's EXIF, or a WebM's tags, and improve the metadata guessed
	 * from the file name. Only fills fields the user has not already touched.
	 *
	 * @param {Object} job
	 * @return {Promise}
	 */
	function applyExif( job ) {
		var file = blobs[ job.id ];
		if ( file && isWebm( file ) ) {
			return readWebm( file ).then( function ( found ) {
				// The mark that it has been read, as a photograph's EXIF is.
				// Without it every load read the tags again, and a Location the
				// user had emptied was filled again. Emptying it keeps the
				// place off the file page; the tags in the file itself still
				// carry it, which video_to_webm.py --no-location leaves out.
				job.exifNow = found.current || {};
				takeWhatTheFileSays( job, found );
			} ).catch( function () {
				// Unreadable now, so read again next session. Whatever went
				// wrong, the read ends here, so that the files after it in
				// the queue are read all the same.
			} );
		}
		if ( file && file.type !== 'image/jpeg' ) {
			return Promise.resolve();
		}
		// A file that was not read is not marked as read. Found 2026-10-23.
		// The mark ensureExif() sets stayed on a file whose bytes were gone by
		// its turn, binned and then put back by Undo, and on one taken out of
		// storage before the reader had loaded, which is always the case in a
		// tab opened in the background, and neither was read again in that
		// session. Taken off only here, so a file is still queued only once.
		if ( !file || !jpegmeta ) {
			delete exifAsked[ job.id ];
			return Promise.resolve();
		}
		return new Promise( function ( resolve ) {
			var reader = new FileReader(),
				size = EXIF_SLICE;
			reader.onerror = function () {
				resolve();
			};
			reader.onload = function () {
				var found = {}, bytes = new Uint8Array( reader.result );
				try {
					var binary = '', i;
					for ( i = 0; i < bytes.byteLength; i++ ) {
						binary += String.fromCharCode( bytes[ i ] );
					}
					var meta = jpegmeta( binary, file.name );
					// eslint-disable-next-line camelcase, no-underscore-dangle
					meta._binary_data = null;
					found = metaFromJpeg( meta );
				} catch ( e ) {
					// jpegmeta refuses a head with no frame header in it, and a
					// fat XMP block, the history Photoshop keeps or a depth map,
					// pushes that header past the window. Found 2026-10-23. Such
					// a photograph kept the day of the file system and an empty
					// Location, and the point it carried, typed in again, counted
					// as an edit that rebuilt its EXIF. So it is read once more,
					// wider, as fileForUpload() does, and only when the window
					// ends inside whole segments, so that a broken file is not
					// read twice. The File API lets a load handler start the
					// next read on its own reader.
					if ( size < EXIF_HEAD_WIDE && file.size > size &&
						headEndsInMetadata( bytes ) ) {
						size = EXIF_HEAD_WIDE;
						reader.readAsArrayBuffer( file.slice( 0, size ) );
						return;
					}
					found = {};              // truncated or exotic JPEG
				}
				// Settled before the work rather than after it, and nothing that
				// waits on it runs any sooner for that, because a promise hands
				// over only once this handler has returned. What it changes is
				// that a throw further down cannot leave the read pending for
				// ever, and with it the transfer fileForUpload() holds for it.
				// It waits for the parse, which cannot throw, so that a wider
				// read is waited for too.
				resolve();
				job.exifNow = $.extend( found.current || {}, segmentsInHead( bytes ) );
				takeWhatTheFileSays( job, found );
			};
			reader.readAsArrayBuffer( file.slice( 0, size ) );
		} );
	}

	/**
	 * Fill a job from what its own file says, without overwriting what it has
	 * been given since.
	 *
	 * The same rules for a photograph's EXIF and a video's tags, so that what
	 * was learned about one holds for the other.
	 *
	 * @param {Object} job
	 * @param {Object} found As metaFromJpeg() or metaFromWebm() gives it
	 */
	function takeWhatTheFileSays( job, found ) {
		// The read is asynchronous, so by the time it lands the user may
		// already have typed a date or pasted coordinates. Never overwrite
		// that; the file only fills what is empty or still holds the guess
		// taken from the file system.
		//
		// A date written by a preset, the Default preset or a copy is not that
		// guess either. Found 2026-10-23. Scans the Default preset dated 1930
		// were each published with the moment they were scanned, the DateTime
		// the scanner wrote, because only typing in the box counted. So the
		// guess is remembered, and replaced only while the date still holds
		// it. A job stored before it was remembered keeps the old rule.
		if ( found.date && ( !job.meta.date || ( !job.userTouchedDate &&
			( job.dateGuess === undefined || job.meta.date === job.dateGuess ) ) ) ) {
			job.meta.date = found.date;
			job.exifDate = true;
			job.dateGuess = found.date;
		}
		// A Location that only repeats what the replaced bytes said is theirs,
		// and goes to the point the new ones carry, or to none. One typed,
		// copied, read from a page or set by a preset names another point and
		// stays. Bytes that could not be read say nothing, and leave it as it
		// is. See adoptBytes().
		var before = job.exifCoordsBefore,
			at = jobCoords( job );
		delete job.exifCoordsBefore;
		if ( found.location && !job.meta.location ) {
			job.meta.location = found.location;
		} else if ( found.current && at &&
			before === at.lat.toFixed( 6 ) + ' ' + at.lon.toFixed( 6 ) ) {
			job.meta.location = found.location || '';
		}
		// Until this read landed there was nothing to compare the typed
		// coordinates against, so anything typed in the meantime looked like a
		// correction. Settle it now that the file has spoken.
		syncExifCoords( job );
		saveJob( job );
		if ( rows[ job.id ] ) {
			rows[ job.id ].syncForm();
			rows[ job.id ].updateNearbyVisibility();
			// The Location notice quotes what the file says, and it had nothing
			// to quote until now.
			if ( rows[ job.id ].refreshMapLinks ) {
				rows[ job.id ].refreshMapLinks();
			}
		}
	}

	// How much of a WebM is read for its tags. ffmpeg writes them ahead of the
	// first picture, a few kilobytes in. mkvmerge writes them after the last,
	// and the head says where, so they are read from there.
	var WEBM_HEAD = 256 * 1024,
		WEBM_TAGS = 1024 * 1024;

	/** A WebM, by its type or, for a type the system does not know, its name. */
	function isWebm( file ) {
		return file.type === 'video/webm' || /\.webm$/i.test( file.name || '' );
	}

	/**
	 * What a WebM says of when and where it was filmed.
	 *
	 * @param {File} file
	 * @return {Promise<Object>} as metaFromWebm() gives it
	 */
	function readWebm( file ) {
		return file.slice( 0, WEBM_HEAD ).arrayBuffer().then( function ( buffer ) {
			var head = webmHead( new Uint8Array( buffer ) );
			if ( !head || head.tagsAt === null || head.tagsAt >= file.size ) {
				return metaFromWebm( head );
			}
			return file.slice( head.tagsAt, head.tagsAt + WEBM_TAGS ).arrayBuffer()
				.then( function ( more ) {
					webmTagsAt( new Uint8Array( more ), head.tags );
					return metaFromWebm( head );
				}, function () {
					return metaFromWebm( head );
				} );
		} );
	}

	/**
	 * Whether a JPEG head stops before its frame header, inside the segments
	 * that come ahead of it.
	 *
	 * A head too short for a fat XMP block looks like that, and so does a
	 * file that is broken or no JPEG at all, and only the first is worth a
	 * wider read. So the answer is yes only when every segment was where the
	 * one before it said and the bytes ran out before a frame or a scan began.
	 *
	 * @param {Uint8Array} bytes Head of the file
	 * @return {boolean}
	 */
	function headEndsInMetadata( bytes ) {
		var i = 2;
		if ( bytes[ 0 ] !== 0xFF || bytes[ 1 ] !== 0xD8 ) {
			return false;
		}
		while ( i + 3 < bytes.length ) {
			var marker = bytes[ i + 1 ];
			// C0 to CF are the frame headers, less C4, C8 and CC, which are a
			// table, a reserved code and a table. DA starts the scan.
			if ( bytes[ i ] !== 0xFF || marker === 0xDA || ( marker >= 0xC0 &&
				marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC ) ) {
				return false;
			}
			var length = ( bytes[ i + 2 ] << 8 ) | bytes[ i + 3 ];
			if ( length < 2 ) {
				return false;
			}
			i += 2 + length;
		}
		return true;
	}

	/* ------------------------------------------------------ nearby subjects */

	/*
	 * A photograph with coordinates knows something the uploader does not. What
	 * stands around it that Wikimedia still has no picture of. Nothing in the
	 * upload flow asks that question. The Commons app suggests nearby places to
	 * go and photograph; this is the other direction, for pictures already taken.
	 */

	var WDQS = 'https://query.wikidata.org/sparql',
		NEARBY_RADIUS_KM = 0.4,
		NEARBY_LIMIT = 12;

	/**
	 * Items within a radius that have no image, nearest first.
	 *
	 * @param {number} lat
	 * @param {number} lon
	 * @param {number} radiusKm
	 * @return {string} SPARQL
	 */
	function nearbyQuery( lat, lon, radiusKm ) {
		return 'SELECT ?item ?itemLabel ?dist WHERE {' +
			' SERVICE wikibase:around { ?item wdt:P625 ?loc .' +
			' bd:serviceParam wikibase:center "Point(' + lon + ' ' + lat + ')"^^geo:wktLiteral .' +
			' bd:serviceParam wikibase:radius "' + radiusKm + '" .' +
			' bd:serviceParam wikibase:distance ?dist . }' +
			' FILTER NOT EXISTS { ?item wdt:P18 ?image }' +
			' FILTER NOT EXISTS { ?item wdt:P31/wdt:P279* wd:Q4167836 }' +
			' SERVICE wikibase:label { bd:serviceParam wikibase:language ' +
			'"[AUTO_LANGUAGE],en,es,fr,pt" } }' +
			' ORDER BY ?dist LIMIT ' + NEARBY_LIMIT;
	}

	/**
	 * How many items stand within a radius, with a picture or without one.
	 *
	 * @param {number} lat
	 * @param {number} lon
	 * @param {number} radiusKm
	 * @return {string} SPARQL
	 */
	function aroundCountQuery( lat, lon, radiusKm ) {
		return 'SELECT (COUNT(DISTINCT ?item) AS ?n) WHERE {' +
			' SERVICE wikibase:around { ?item wdt:P625 ?loc .' +
			' bd:serviceParam wikibase:center "Point(' + lon + ' ' + lat + ')"^^geo:wktLiteral .' +
			' bd:serviceParam wikibase:radius "' + radiusKm + '" . } }';
	}

	/**
	 * Flatten a SPARQL result into something the interface can list.
	 *
	 * @param {Object} data
	 * @return {Object[]} { qid, label, metres }
	 */
	function parseSparqlItems( data ) {
		var rows = ( ( data || {} ).results || {} ).bindings || [];
		return rows.map( function ( row ) {
			var uri = ( row.item || {} ).value || '',
				qid = uri.slice( uri.lastIndexOf( '/' ) + 1 );
			return {
				qid: qid,
				label: ( row.itemLabel || {} ).value || qid,
				metres: Math.round( Number( ( row.dist || {} ).value || 0 ) * 1000 )
			};
		} ).filter( function ( item ) {
			return /^Q\d+$/.test( item.qid );
		} );
	}

	/**
	 * Coordinates that are almost certainly missing a hemisphere sign.
	 *
	 * Cameras and tagging software do get GPSLongitudeRef wrong. One of
	 * Wilfredor's own photographs of the Parc du Bois-de-Coulonge in Quebec
	 * carries "E" where the place is at 71 degrees WEST, which put it in China,
	 * and a photograph of Maracaibo has the same defect. Nothing in the upload
	 * path would have questioned it.
	 *
	 * The test is cheap and honest. Ask Wikidata what stands within a kilometre
	 * of the point, and of its mirror. Finding nothing here and something there
	 * is not proof, but it is worth telling the user before it reaches Commons.
	 *
	 * Everything is counted, not only what still lacks a picture. Found
	 * 2026-10-17. The count borrowed the query of the suggestion list, which
	 * leaves out every item that has an image, so a village whose church and
	 * castle were both illustrated counted as empty. One item with no image at
	 * the mirrored longitude was then enough for the row to say that nothing at
	 * all stood here, and to offer to write the wrong hemisphere into the
	 * description and into the photograph. The mirror is counted the same way,
	 * since the warning says how many items stand there.
	 *
	 * @param {Object} at { lat, lon }
	 * @return {jQuery.Promise<Object|null>} the better guess, or null
	 */
	function suspectHemisphere( at ) {
		function count( lat, lon ) {
			return $.ajax( {
				url: WDQS,
				data: { query: aroundCountQuery( lat, lon, 1 ), format: 'json' },
				dataType: 'json',
				headers: { Accept: 'application/sparql-results+json' }
			} ).then( function ( data ) {
				var n = ( ( ( ( data || {} ).results || {} ).bindings || [] )[ 0 ] || {} ).n;
				// An answer that names no number is no more a zero than a
				// request that failed.
				return n && /^\d+$/.test( n.value ) ? Number( n.value ) : -1;
			}, function () {
				return -1;                   // unknown, not zero
			} );
		}
		return $.when( count( at.lat, at.lon ), count( at.lat, -at.lon ) )
			.then( function ( here, mirrored ) {
				if ( here === 0 && mirrored > 0 ) {
					return { lat: at.lat, lon: -at.lon, found: mirrored };
				}
				return null;
			} );
	}

	/** Coordinates of a job, from its EXIF or from what was typed. */
	function jobCoords( job ) {
		// Read as text whatever it is. Found 2026-10-23. A preset written by
		// hand gave files a Location of two numbers in brackets, and a file
		// stored with one threw here on every pass of the queue, before any
		// file of the batch could be sent ahead of time. parsePresets() now
		// turns such a pair into text, and this is for the files already
		// stored with one.
		var raw = String( job.meta.location || '' ).trim().split( /[\s,]+/ );
		// An empty half is not a zero, though isFinite says it is. Found
		// 2026-10-16. A latitude copied out of a spreadsheet with its comma,
		// "10.4806,", was published at longitude 0 and written into the
		// photograph's own GPS, and the field never said it was not a pair.
		if ( raw.length !== 2 || raw[ 0 ] === '' || raw[ 1 ] === '' ||
			!isFinite( raw[ 0 ] ) || !isFinite( raw[ 1 ] ) ) {
			return null;
		}
		var at = { lat: Number( raw[ 0 ] ), lon: Number( raw[ 1 ] ) };
		// A latitude past the poles or a longitude past the date line is not a
		// place. {{Location}} renders an error for it and the coordinate is
		// indexed as rubbish, so it must never reach Commons.
		if ( Math.abs( at.lat ) > 90 || Math.abs( at.lon ) > 180 ) {
			return null;
		}
		return at;
	}

	/**
	 * The coordinates the file ought to carry, when they differ from the ones
	 * it carries today.
	 *
	 * Derived, never remembered, so it cannot go stale: whatever put a location
	 * into the description, this is what the JPEG needs to say.
	 *
	 * @param {Object} job
	 * @return {Object|null} { latitude, longitude }, or null to leave the file alone
	 */
	function exifCoordEdits( job ) {
		// A published file's bytes are out of reach. Promising an edit to one
		// would be a note nobody could act on.
		if ( job.state === STATES.DONE ) {
			return null;
		}
		// Only a JPEG is rewritten on the way out, by the test fileForUpload()
		// makes, so nothing else has coordinates to receive. Found 2026-10-23.
		// A Location typed or copied onto a TIFF scan dropped its stash, the
		// same three hundred megabytes went up again untouched, and the row,
		// the field and the log all said the coordinates were written into it.
		// Until its bytes are in hand again a file is known by its name, so a
		// restored JPEG keeps the edit it is waiting for.
		var file = blobs[ job.id ];
		if ( file ? file.type !== 'image/jpeg' : !/\.jpe?g$/i.test( job.name || '' ) ) {
			return null;
		}
		var at = jobCoords( job );
		// A page written by hand is what gets published, and the Location
		// field sits hidden behind it, so the point comes from the page. Found
		// in review on 2026-10-24. In the code tab, a Location line deleted to
		// keep a home off Commons, or corrected to another place, still sent
		// the photograph up with the point of the hidden field in its GPS.
		// Read as going back to the fields reads it, and a page that names no
		// usable point writes none, whatever the field holds.
		if ( typeof job.meta.raw === 'string' && job.meta.raw.trim() ) {
			var written = locationTemplate( topLevelTemplates( job.meta.raw ) );
			at = written && jobCoords( { meta: { location: written.at } } );
		}
		if ( !at ) {
			return null;
		}
		// metaFromJpeg writes what it read to six decimals, so comparing in
		// that form compares like with like. Equal means the description is
		// only repeating the file back to it, which is not an edit.
		if ( at.lat.toFixed( 6 ) + ' ' + at.lon.toFixed( 6 ) ===
			( job.exifNow || {} ).coords ) {
			return null;
		}
		return { latitude: at.lat, longitude: at.lon };
	}

	/**
	 * Keep the file in step with the Location field.
	 *
	 * Nothing is asked because there is nothing to decide. A photograph whose
	 * description says where it was taken and whose bytes say somewhere else,
	 * or say nothing at all, is wrong in the copy that travels: the file
	 * outlives the file page, and every reuse off Commons carries whatever the
	 * JPEG says. One typed pair of numbers is the answer to both.
	 *
	 * @param {Object} job
	 */
	function syncExifCoords( job ) {
		var before = JSON.stringify( job.exifEdits || null );
		job.exifEdits = exifCoordEdits( job );
		if ( JSON.stringify( job.exifEdits || null ) === before ) {
			return;
		}
		// The bytes already in the stash are the old ones. Editing the file
		// after it has been sent has to send it again, or the edit is quietly
		// thrown away at publish time.
		//
		// The counter is what makes that true for a transfer that is STILL
		// RUNNING. Pre-stash starts the moment a file is added, so the common
		// case is typing coordinates into a row whose bytes are on their way
		// up, and the transfer's own success handler then wrote the filekey of
		// the old bytes straight back over this reset. The photograph was
		// published with EXIF that disagreed with its file page and nothing
		// said so.
		job.bytesGeneration = ( job.bytesGeneration || 0 ) + 1;
		if ( job.filekey ) {
			job.filekey = null;
			job.offset = 0;
			if ( job.state === STATES.STASHED ) {
				job.state = STATES.NEW;
			}
		}
		saveJob( job );
	}

	var nearbyCache = {},
		// Items a file in this batch has already been given to.
		imagedItems = {},
		// Items a P18 write is on its way to. Until Wikidata answers, nobody
		// knows whether the item has an image, so no other row may send one.
		p18Writing = {};

	/**
	 * One item, one image, across the whole batch.
	 *
	 * The nearby query asks Wikidata for items with NO image, and the answer is
	 * cached by position so that twenty photographs of one building share one
	 * query. Nothing ever invalidated that answer. So after giving item X the
	 * first photograph, the nineteen other rows went on offering X, and a
	 * second click added a second P18 claim to an item that now had an image,
	 * which is a constraint violation somebody else has to clean up. A batch of
	 * one place is the ordinary case for this tool, which is what made it easy
	 * to hit.
	 *
	 * A button whose write failed goes too, not only the untouched ones. Found
	 * 2026-10-17. It said "Failed, try again" and stayed live, the test on the
	 * label passed it over, and pressing it once another row had set the item
	 * added the second claim after all. A button still writing is left to its
	 * own answer, and the button whose write called this is one of those.
	 *
	 * @param {string} qid
	 */
	function markItemImaged( qid ) {
		imagedItems[ qid ] = true;
		Object.keys( rows ).forEach( function ( id ) {
			( rows[ id ].nearbyButtons || [] ).forEach( function ( button ) {
				// The label is how refreshStatus() tells an untouched button
				// from a spent one, so it is read the same way here.
				var label = button.getLabel();
				if ( button.cbuQid === qid && ( label === 'Use this file as its image' ||
					label === 'Failed, try again' ) ) {
					alreadyImaged( button );
				}
			} );
		} );
	}

	/**
	 * Put a button out of use for an item that has been given its image.
	 *
	 * Its new label is not the one refreshStatus() wakes up when a file is
	 * published, so it stays spent.
	 *
	 * @param {OO.ui.ButtonWidget} button
	 */
	function alreadyImaged( button ) {
		button.setDisabled( true )
			.setLabel( 'Already has an image' )
			.setTitle( 'Another file in this batch was just set as ' +
				'its image on Wikidata' );
	}

	/**
	 * Which point a nearby answer is about, rounded the way the cache rounds.
	 *
	 * @param {Object|null} at { lat, lon }
	 * @return {string} Empty when there is no point
	 */
	function nearbyKey( at ) {
		return at ? at.lat.toFixed( 3 ) + '|' + at.lon.toFixed( 3 ) : '';
	}

	/*
	 * Only a still image can be what an item shows in P18.
	 *
	 * Found in review on 2026-11-22. A WebM fills its Location from its tags
	 * since version 213, so a geotagged video offered "Use this file as its
	 * image" for the items around it, and would have written the video into
	 * their P18 on Wikidata, which is for images. A video belongs in P10, which
	 * this tool does not write, so the strip is not offered for one, nor for a
	 * sound or a PDF. The name on Commons decides, as it is the one P18 names.
	 */
	var P18_FILE = /\.(jpe?g|jpe|png|gif|svg|tiff?|webp|xcf)$/i;

	function canBeP18( job ) {
		return P18_FILE.test( ( job.meta && job.meta.filename ) || job.name || '' );
	}

	function findNearby( job ) {
		var at = jobCoords( job );
		if ( !at ) {
			return $.Deferred().resolve( [] ).promise();
		}
		// Photographs of the same spot share one query.
		var key = nearbyKey( at );
		if ( nearbyCache[ key ] ) {
			return nearbyCache[ key ];
		}
		nearbyCache[ key ] = $.ajax( {
			url: WDQS,
			data: { query: nearbyQuery( at.lat, at.lon, NEARBY_RADIUS_KM ), format: 'json' },
			dataType: 'json',
			headers: { Accept: 'application/sparql-results+json' }
		} ).then( parseSparqlItems, function () {
			// Do not remember a failure as "nothing is nearby". That is a
			// different statement, and the next look should ask again.
			delete nearbyCache[ key ];
			return $.Deferred().reject( 'query-failed' ).promise();
		} );
		return nearbyCache[ key ];
	}

	/**
	 * Point a Wikidata item at the file that was just published.
	 *
	 * mw.ForeignApi carries the login across wikis, so this is an ordinary edit
	 * under the user's own account, not an anonymous one.
	 *
	 * @param {string} qid
	 * @param {string} filename Without the File: prefix
	 * @return {jQuery.Promise}
	 */
	function setP18( qid, filename ) {
		var wikidata = new mw.ForeignApi( 'https://www.wikidata.org/w/api.php' );
		return wikidata.postWithToken( 'csrf', {
			action: 'wbcreateclaim',
			entity: qid,
			property: 'P18',
			snaktype: 'value',
			value: JSON.stringify( filename ),
			summary: 'Adding image uploaded with [[c:User:Wilfredor/commons-batch-uploader]]',
			formatversion: 2
		} );
	}

	var wikidataReader = null,
		// Category name -> the promise of the subjects it suggests, kept for
		// the page, and the names asked for in the last moment, asked together.
		categorySubjectsOf = {},
		categorySubjectsWanted = [],
		categorySubjectsTimer = null;

	/**
	 * Wikidata, read without logging in, for what a file depicts.
	 *
	 * @return {mw.ForeignApi}
	 */
	function wikidata() {
		wikidataReader = wikidataReader ||
			new mw.ForeignApi( 'https://www.wikidata.org/w/api.php', { anonymous: true } );
		return wikidataReader;
	}

	/**
	 * Items of Wikidata whose name starts like the words typed.
	 *
	 * Commons cannot be asked, as its own search knows no items of Wikidata.
	 * The promise keeps the request's abort(), which the lookup calls when a
	 * new keystroke makes its question old.
	 *
	 * @param {string} term
	 * @return {jQuery.Promise} Of { id, label, description }
	 */
	function searchItems( term ) {
		var request = wikidata().get( {
			action: 'wbsearchentities', search: term, type: 'item', limit: 7,
			language: uiLanguage(), uselang: uiLanguage()
		} );
		return request.then( function ( data ) {
			return ( ( data && data.search ) || [] ).map( function ( hit ) {
				return { id: hit.id, label: hit.label || hit.id, description: hit.description || '' };
			} );
		} ).promise( { abort: request.abort } );
	}

	/**
	 * The subjects a file's categories suggest, with their names.
	 *
	 * Each category is asked about once a page, and the categories of rows
	 * opened together in one moment are asked in one go, 50 at a time.
	 *
	 * @param {string[]} names Categories without the prefix
	 * @return {jQuery.Promise} Of { id, label, description }, each item once
	 */
	function categorySubjects( names ) {
		var asked = names.map( function ( name ) {
			if ( !categorySubjectsOf[ name ] ) {
				categorySubjectsOf[ name ] = $.Deferred();
				categorySubjectsWanted.push( name );
			}
			return categorySubjectsOf[ name ].promise();
		} );
		if ( categorySubjectsWanted.length && !categorySubjectsTimer ) {
			categorySubjectsTimer = setTimeout( askCategorySubjects, 100 );
		}
		return $.when.apply( $, asked ).then( function () {
			var seen = {};
			return [].concat.apply( [], [].slice.call( arguments ) ).filter( function ( item ) {
				var fresh = !seen[ item.id ];
				seen[ item.id ] = true;
				return fresh;
			} );
		} );
	}

	/** The question categorySubjects() gathered, put to Commons and Wikidata. */
	function askCategorySubjects() {
		categorySubjectsTimer = null;
		var names = categorySubjectsWanted.splice( 0, 50 ),
			lang = uiLanguage();
		function settle( answer ) {
			names.forEach( function ( name ) {
				var waiting = categorySubjectsOf[ name ];
				if ( answer ) {
					waiting.resolve( answer[ name ] || [] );
				} else {
					// Asked again by the next row rather than remembered as
					// suggesting nothing.
					delete categorySubjectsOf[ name ];
					waiting.resolve( [] );
				}
			} );
			if ( categorySubjectsWanted.length && !categorySubjectsTimer ) {
				categorySubjectsTimer = setTimeout( askCategorySubjects, 100 );
			}
		}
		function named( entity, id ) {
			var labels = ( entity && entity.labels ) || {},
				about = ( entity && entity.descriptions ) || {},
				label = labels[ lang ] || labels.en,
				description = about[ lang ] || about.en,
				// A merged item answers under its old id with the id it was
				// merged into, which is the one to depict.
				to = entity && /^Q[1-9]\d*$/.test( entity.id || '' ) ? entity.id : id;
			return { id: to, label: label ? label.value : to,
				description: description ? description.value : '' };
		}
		var linked = {};
		api.get( {
			action: 'query', prop: 'pageprops', ppprop: 'wikibase_item', formatversion: 2,
			titles: names.map( function ( name ) {
				return 'Category:' + name;
			} ).join( '|' )
		} ).then( function ( data ) {
			var query = ( data && data.query ) || {},
				as = {},
				items = {};
			( query.normalized || [] ).forEach( function ( n ) {
				as[ n.from ] = n.to;
			} );
			( query.pages || [] ).forEach( function ( page ) {
				items[ page.title ] = page.pageprops && page.pageprops.wikibase_item;
			} );
			// Each name by the title Commons gave it, so two spellings of one
			// category, asked together, are both answered.
			names.forEach( function ( name ) {
				var title = 'Category:' + name,
					item = items[ as[ title ] || title ];
				if ( item ) {
					linked[ name ] = item;
				}
			} );
			// Each item once, as two categories can link to the same one.
			var ids = [];
			Object.keys( linked ).forEach( function ( name ) {
				if ( ids.indexOf( linked[ name ] ) === -1 ) {
					ids.push( linked[ name ] );
				}
			} );
			return ids.length ? wikidata().get( {
				action: 'wbgetentities', ids: ids.join( '|' ),
				props: 'claims|labels|descriptions', languages: lang + '|en',
				languagefallback: 1
			} ) : { entities: {} };
		} ).then( function ( data ) {
			var entities = ( data && data.entities ) || {},
				subjects = {},
				unnamed = [];
			names.forEach( function ( name ) {
				subjects[ name ] = suggestedSubjects( [ name ], linked, entities );
				subjects[ name ].forEach( function ( id ) {
					if ( !entities[ id ] && unnamed.indexOf( id ) === -1 ) {
						unnamed.push( id );
					}
				} );
			} );
			// The main topics of the category items, named in one more question.
			return ( unnamed.length ? wikidata().get( {
				action: 'wbgetentities', ids: unnamed.slice( 0, 50 ).join( '|' ),
				props: 'labels|descriptions', languages: lang + '|en', languagefallback: 1
			} ) : $.Deferred().resolve( { entities: {} } ).promise() ).then( function ( more ) {
				var all = $.extend( {}, entities, ( more && more.entities ) || {} ),
					answer = {};
				names.forEach( function ( name ) {
					answer[ name ] = subjects[ name ].map( function ( id ) {
						return named( all[ id ], id );
					} );
				} );
				settle( answer );
			} );
		} ).then( null, function () {
			settle( null );
		} );
	}

	/** The search box of the Depicts field, a lookup on searchItems(). */
	var DepictsLookup = null;

	function depictsLookup( config ) {
		// Made on first use, once OOUI is loaded, which it is not when this
		// file is read.
		if ( !DepictsLookup ) {
			DepictsLookup = function ( cfg ) {
				DepictsLookup.super.call( this, cfg );
				OO.ui.mixin.LookupElement.call( this, cfg );
			};
			OO.inheritClass( DepictsLookup, OO.ui.TextInputWidget );
			OO.mixinClass( DepictsLookup, OO.ui.mixin.LookupElement );
			DepictsLookup.prototype.getLookupRequest = function () {
				return searchItems( this.getValue() );
			};
			DepictsLookup.prototype.getLookupCacheDataFromResponse = function ( items ) {
				return items || [];
			};
			DepictsLookup.prototype.getLookupMenuOptionsFromData = function ( items ) {
				return items.map( function ( item ) {
					return new OO.ui.MenuOptionWidget( {
						data: item,
						label: item.description ? item.label + ' (' + item.description + ')' :
							item.label
					} );
				} );
			};
			// The pick is said, and the box is emptied for the next one,
			// rather than left holding the name.
			DepictsLookup.prototype.onLookupMenuChoose = function ( option ) {
				this.emit( 'pick', option.getData() );
				this.setValue( '' );
			};
		}
		return new DepictsLookup( config );
	}

	/* ------------------------------------------------------- folder resume */

	/**
	 * Remember the folder a batch came from, so that a batch interrupted by
	 * shutting the computer down picks itself back up.
	 *
	 * The bytes are still not stored (a batch is several GB and the origin
	 * quota is not), but a FileSystemDirectoryHandle survives in IndexedDB, and
	 * re-reading the folder through it rebinds every waiting file at once. This
	 * needs the File System Access API, so it is Chromium-only; elsewhere the
	 * files are simply selected again by hand, which is the same outcome with
	 * one more click.
	 */
	function folderPickingSupported() {
		return typeof window.showDirectoryPicker === 'function';
	}

	/**
	 * Folders are kept as a LIST. A batch is regularly spread over several of
	 * them, one per card, per day, per outing, and remembering only the last
	 * one meant that adding a second folder silently cost you the ability to
	 * rebind the first.
	 */
	function getFolders() {
		return getHandle( 'folders' ).then( function ( list ) {
			if ( list && list.length ) {
				return list;
			}
			// Batches begun before folders were a list.
			return getHandle( 'lastFolder' ).then( function ( one ) {
				return one ? [ one ] : [];
			} );
		} );
	}

	function rememberFolder( handle ) {
		return inHandleTurn( function () {
			return getFolders().then( function ( list ) {
				return Promise.all( list.map( function ( known ) {
					return known.isSameEntry ? known.isSameEntry( handle ) : false;
				} ) ).then( function ( same ) {
					if ( same.indexOf( true ) !== -1 ) {
						return list;                 // the same folder twice is one folder
					}
					var next = list.concat( [ handle ] );
					return putHandle( 'folders', next ).then( function () {
						return next;
					} );
				} );
			} );
		} );
	}

	function forgetFolder( handle ) {
		return inHandleTurn( function () {
			return getFolders().then( function ( list ) {
				return Promise.all( list.map( function ( known ) {
					return known === handle || ( known.isSameEntry ?
						known.isSameEntry( handle ) : false );
				} ) ).then( function ( same ) {
					var next = list.filter( function ( known, i ) {
						return !same[ i ];
					} );
					return Promise.all( [
						putHandle( 'folders', next ),
						putHandle( 'lastFolder', null )  // the old single slot is retired
					] ).then( function () {
						return next;
					} );
				} );
			} );
		} );
	}

	function pickFolder() {
		return window.showDirectoryPicker( { mode: 'read' } ).then( function ( handle ) {
			return rememberFolder( handle ).then( function () {
				return readFolder( handle ).then( uploadable );
			} );
		} );
	}

	/**
	 * Firefox and Safari have no File System Access API, but both support the
	 * directory upload control, so they can still ADD a folder, they only
	 * cannot be handed it again after a restart. Choosing a folder at all is
	 * worth more than the resume, so the button is offered everywhere.
	 */
	/**
	 * Keep only what this wiki would actually accept.
	 *
	 * A photo folder also holds .xmp sidecars, .aae files, raw originals and
	 * the odd note, and every one of them became a row that could only ever end
	 * as an error. The list comes from the wiki itself; before it has been
	 * fetched nothing is dropped, because guessing would be worse.
	 *
	 * @param {File[]} files
	 * @return {File[]}
	 */
	function uploadable( files ) {
		var allowed = siteLimits && siteLimits.extensions;
		if ( !allowed || !allowed.length ) {
			return files;
		}
		return files.filter( function ( file ) {
			// The extension the file really has, and no default. Found
			// 2026-10-16. extensionOf() answers 'jpg' for a name without one,
			// which is right for a title being typed and wrong here, so the
			// .DS_Store that Finder leaves in every folder, an Android
			// .nomedia and a README each became a row that could only be
			// refused. The '._' files are what a Mac writes beside every file
			// on a card it touched, a few kilobytes of its own under the
			// photograph's name and extension.
			var name = String( file.name || '' ),
				dot = name.lastIndexOf( '.' );
			if ( dot <= 0 || name.indexOf( '._' ) === 0 ) {
				return false;
			}
			return allowed.indexOf( name.slice( dot + 1 ).toLowerCase() ) !== -1;
		} );
	}

	/**
	 * uploadable(), once the list it goes by has had its chance to arrive.
	 *
	 * Found 2026-10-16. Nothing asked for that list before the first files of
	 * a session were added, so a card folder dropped on an empty queue kept
	 * every raw file, sidecar and video in it, each one a row that could only
	 * be refused and each one copied into the browser. A list that cannot be
	 * had still blocks nothing, as before.
	 *
	 * @param {File[]} files
	 * @return {Promise<File[]>}
	 */
	function uploadableWhenKnown( files ) {
		var list = Array.prototype.slice.call( files || [] );
		function filter() {
			return uploadable( list );
		}
		return Promise.resolve().then( loadSiteLimits ).then( filter, filter );
	}

	/*
	 * The videos uploadable() leaves out, said out loud.
	 *
	 * Found 2026-11-22. Commons takes video only as WebM, Ogg or MPEG, and the
	 * filter drops the rest without a word unless nothing at all is left, so
	 * the .mov files of a phone dropped in with its photographs never showed
	 * up, and nothing said why or what to do about it. tools/video_to_webm.py
	 * converts them the way video2commons does and writes each WebM beside its
	 * original, under the same name, so a video whose WebM came with it, or is
	 * on the list already, has been seen to and is not mentioned.
	 */
	var CONVERTIBLE_VIDEO = /\.(3g2|3gp|avi|dv|flv|m2ts|m4v|mkv|mov|mp4|mts|mxf|qt|tod|vob|wmv)$/i,
		// What video_to_webm.py writes, and what Commons takes as it is.
		CONVERTED_VIDEO = /\.(webm|ogv)$/i,
		// The photograph of a Live Photo, beside its .mov.
		LIVE_PHOTO_STILL = /\.(jpe?g|heic|heif)$/i;

	/** A file name without its extension, in lower case. */
	function stemOf( name ) {
		var text = String( name || '' ),
			dot = text.lastIndexOf( '.' );
		return dot > 0 ? text.slice( 0, dot ).toLowerCase() : '';
	}

	/**
	 * The names of the videos left out that have no WebM or Ogg beside them.
	 *
	 * The list is the one video_to_webm.py converts from, so that the notice
	 * names nothing that the converter would turn away.
	 *
	 * @param {Object[]} chosen Every file handed over, as { name, lastModified }
	 * @param {Object[]} kept The ones uploadable() let through
	 * @param {Object[]} listed The files already on the list, as { name, lastModified }
	 * @return {string[]}
	 */
	function videosLeftOut( chosen, kept, listed ) {
		var withThem = {},
			onTheList = {},
			stills = {};
		kept.forEach( function ( file ) {
			if ( CONVERTED_VIDEO.test( file.name || '' ) ) {
				withThem[ stemOf( file.name ) ] = true;
			}
		} );
		// A WebM already on the list is its conversion only if it has its
		// date too, which video_to_webm.py copies. Found in review on
		// 2026-11-22. A camera numbers its files again from 0001 on every
		// card, so the IMG_0001.webm of one card kept quiet about the
		// IMG_0001.MOV of the next.
		( listed || [] ).forEach( function ( file ) {
			if ( CONVERTED_VIDEO.test( file.name || '' ) ) {
				onTheList[ stemOf( file.name ) + '|' + file.lastModified ] = true;
			}
		} );
		chosen.forEach( function ( file ) {
			if ( LIVE_PHOTO_STILL.test( file.name || '' ) ) {
				stills[ stemOf( file.name ) ] = true;
			}
		} );
		return chosen.filter( function ( file ) {
			var name = String( file.name || '' ),
				dot = name.lastIndexOf( '.' );
			// The '._' files are what a Mac writes beside every file on a card,
			// under the video's own name.
			if ( kept.indexOf( file ) !== -1 || dot <= 0 || name.indexOf( '._' ) === 0 ||
				!CONVERTIBLE_VIDEO.test( name ) ) {
				return false;
			}
			var stem = stemOf( name ),
				ext = name.slice( dot + 1 ).toLowerCase();
			// The second or two of video an iPhone keeps beside the photograph
			// of a Live Photo. The photograph is the file, and video_to_webm.py
			// leaves such a video out too.
			if ( ext === 'mov' && stills[ stem ] ) {
				return false;
			}
			// video_to_webm.py names the second of clip.mov and clip.mp4
			// clip-mp4.webm.
			return ![ stem, stem + '-' + ext ].some( function ( twin ) {
				return withThem[ twin ] || onTheList[ twin + '|' + file.lastModified ];
			} );
		} ).map( function ( file ) {
			return file.name;
		} );
	}

	/**
	 * What the notice about the videos left out says, before its link.
	 *
	 * @param {string[]} names
	 * @return {string}
	 */
	function videosLeftOutText( names ) {
		var kinds = [],
			shown = names.slice( 0, 5 );
		names.forEach( function ( name ) {
			var kind = '.' + name.slice( name.lastIndexOf( '.' ) + 1 ).toLowerCase();
			if ( kinds.indexOf( kind ) === -1 ) {
				kinds.push( kind );
			}
		} );
		return plural( names.length, 'video was', 'videos were' ) + ' left out, ' +
			'since Commons takes video only as WebM, Ogg or MPEG and not as ' +
			( kinds.length > 1 ?
				kinds.slice( 0, -1 ).join( ', ' ) + ' or ' + kinds[ kinds.length - 1 ] :
				kinds[ 0 ] ) +
			': ' + shown.join( ', ' ) +
			( names.length > shown.length ? ' and ' + ( names.length - shown.length ) +
				' more' : '' ) + '. ' +
			'Convert ' + ( names.length === 1 ? 'it' : 'them' ) + ' to WebM first, the way ' +
			'video2commons does, and add the WebM ' + ( names.length === 1 ? 'file' : 'files' ) +
			' instead. ';
	}

	/**
	 * Say so when videos were left out, with the way to bring them.
	 *
	 * @param {File[]} chosen
	 * @param {File[]} kept
	 * @return {boolean} whether there was anything to say
	 */
	function tellVideosLeftOut( chosen, kept ) {
		var names = videosLeftOut( chosen, kept, jobs.map( function ( job ) {
			// The date is the last part of the identity, see identity().
			return { name: job.name,
				lastModified: Number( String( job.identity || '' ).split( '|' ).pop() ) };
		} ) );
		if ( !names.length ) {
			return false;
		}
		// Kept on screen until it is closed, as the notice about files not
		// added is, since no row stands for these. One tag, so that a second
		// drop replaces it rather than piling a second one on top.
		mw.notify( $( '<span>' ).append(
			document.createTextNode( videosLeftOutText( names ) ),
			$( '<a>' ).attr( {
				href: mw.util.getUrl( DOC_PAGE + '#Videos' ), target: '_blank'
			} ).text( names.length === 1 ? 'How to convert it' : 'How to convert them' )
		), { type: 'warn', autoHide: false, tag: 'cbu-videos-left-out' } );
		return true;
	}

	function pickFolderByInput() {
		return new Promise( function ( resolve, reject ) {
			var input = document.createElement( 'input' );
			input.type = 'file';
			input.multiple = true;
			input.webkitdirectory = true;
			input.accept = 'image/*,video/*,audio/*,application/pdf';
			input.style.display = 'none';
			function done( files ) {
				input.remove();
				if ( files ) {
					resolve( uploadable( files ) );
				} else {
					reject( 'cancelled' );
				}
			}
			input.addEventListener( 'change', function () {
				done( Array.prototype.slice.call( input.files || [] ) );
			} );
			// Without this a cancelled picker leaves the input in the document
			// and the promise pending for as long as the page lives. It is a
			// refusal, the answer Chrome's folder picker gives, and not an
			// empty list. Found 2026-10-16. Closing this dialog in Firefox or
			// Safari warned that nothing in that folder matched, about a
			// folder nobody had chosen.
			input.addEventListener( 'cancel', function () {
				done( null );
			} );
			document.body.appendChild( input );
			input.click();
		} );
	}

	/**
	 * Walk a dropped folder through the old drag-and-drop entry API, which is
	 * the one Firefox and Safari have. readEntries hands back at most a hundred
	 * at a time and signals the end with an empty batch, so it has to be called
	 * until it dries up, reading it once quietly truncates a big folder.
	 */
	function readDroppedEntry( entry, depth ) {
		if ( !entry ) {
			return Promise.resolve( [] );
		}
		if ( entry.isFile ) {
			return new Promise( function ( resolve ) {
				entry.file( function ( file ) {
					resolve( [ file ] );
				}, function () {
					resolve( [] );
				} );
			} );
		}
		if ( !entry.isDirectory || depth <= 0 ) {
			return Promise.resolve( [] );
		}
		var reader = entry.createReader(),
			all = [];
		function batch() {
			return new Promise( function ( resolve ) {
				reader.readEntries( resolve, function () {
					resolve( [] );
				} );
			} ).then( function ( list ) {
				if ( !list.length ) {
					return all;
				}
				return Promise.all( list.map( function ( child ) {
					return readDroppedEntry( child, depth - 1 );
				} ) ).then( function ( groups ) {
					groups.forEach( function ( group ) {
						all = all.concat( group );
					} );
					return batch();
				} );
			} );
		}
		return batch();
	}

	/** Collect the files of a folder, one level of subfolders included. */
	function readFolder( handle, depth ) {
		var files = [];
		depth = depth === undefined ? 1 : depth;
		function walk( dir, level ) {
			var iterator = dir.values(),
				step = function () {
					return iterator.next().then( function ( entry ) {
						if ( entry.done ) {
							return files;
						}
						var item = entry.value;
						if ( item.kind === 'file' ) {
							return item.getFile().then( function ( file ) {
								files.push( file );
								return step();
							} );
						}
						if ( item.kind === 'directory' && level > 0 ) {
							return walk( item, level - 1 ).then( step );
						}
						return step();
					} );
				};
			return step();
		}
		return Promise.resolve( walk( handle, depth ) ).then( function () {
			return files;
		} );
	}

	/**
	 * On start-up, rebind whatever the remembered folder still holds. Silent
	 * when the permission is still granted; otherwise the caller offers a
	 * button, because requestPermission() needs a user gesture.
	 *
	 * @param {boolean} [ask] Prompt for permission (only from a click)
	 * @return {Promise<string>} 'bound' | 'partly-bound' | 'needs-permission' |
	 *  'no-match' | 'unavailable'
	 */
	function resumeFromFolders( ask ) {
		if ( !folderPickingSupported() ) {
			return Promise.resolve( 'unavailable' );
		}
		return getFolders().then( function ( list ) {
			if ( !list.length ) {
				return 'unavailable';
			}
			var files = [],
				missed = false;
			// Each handle carries its own permission and can have been moved or
			// deleted on its own, so one bad folder must not cost the batch the
			// others. They are read one after another because requestPermission
			// opens a prompt, and several at once would be a pile of them.
			return list.reduce( function ( chain, handle ) {
				return chain.then( function () {
					return handle.queryPermission( { mode: 'read' } )
						.then( function ( state ) {
							if ( state === 'granted' ) {
								return true;
							}
							if ( !ask ) {
								return false;
							}
							return handle.requestPermission( { mode: 'read' } )
								.then( function ( granted ) {
									return granted === 'granted';
								} );
						} )
						.then( function ( allowed ) {
							if ( !allowed ) {
								missed = true;
								return null;
							}
							return readFolder( handle ).then( function ( found ) {
								files = files.concat( uploadable( found ) );
							} );
						} )
						.catch( function () {
							missed = true;
						} );
				} );
			}, Promise.resolve() ).then( function () {
				if ( files.length ) {
					// Only a reconnect the user asked for says so out loud.
					if ( bindFiles( files, !!ask ) ) {
						return missed ? 'partly-bound' : 'bound';
					}
					// Found 2026-10-16. Files read back that match nothing the
					// list waits for, because they were exported again while
					// the tab was closed, were called bound. Reconnect then
					// stayed on screen and did nothing, in silence, at every
					// press. A folder still waiting for its permission may
					// hold them, so it keeps the button.
					return missed ? 'needs-permission' : 'no-match';
				}
				return missed ? 'needs-permission' : 'unavailable';
			} );
		} ).catch( function () {
			return 'needs-permission';
		} );
	}

	/**
	 * Say once, at the moment it can still be acted on, which route survives a
	 * reload.
	 *
	 * Files chosen through the file picker are Files and nothing else. The
	 * browser hands over the bytes and no way to ask for them again. A FOLDER
	 * chosen through the File System Access API leaves a handle that outlives
	 * the page, and one permission click rebinds every file in it. That is the
	 * difference between "select these ninety files again" and one button, and
	 * it can only be chosen before the batch is added, not after.
	 *
	 * @param {number} count How many files were just added
	 */


	/*
	 * The files themselves, remembered.
	 *
	 * A folder handle rebinds a whole folder, but a batch is often picked file
	 * by file, and until now those could only be selected again by hand. They
	 * can be remembered too: a FileSystemFileHandle is structured-cloneable
	 * exactly like a directory one.
	 *
	 * What makes this worth doing is Chrome 122's persistent permissions. The
	 * prompt lists every handle the site already had access to, so restoring
	 * ninety files is ONE prompt, or none at all, when "Allow on every visit"
	 * was chosen. Before that it would have been one prompt per file, which is
	 * why this was not worth writing.
	 *
	 * The identity recorded here is the same name|size|lastModified the queue
	 * matches files by, so nothing has to be read from disk to know which job a
	 * handle belongs to.
	 */
	var MAX_FILE_HANDLES = 5000;

	function filePickingSupported() {
		return typeof window.showOpenFilePicker === 'function';
	}

	function getFileHandles() {
		return getHandle( 'fileHandles' ).then( function ( list ) {
			return Array.isArray( list ) ? list : [];
		} );
	}

	/**
	 * @param {Object[]} entries { identity, handle }
	 * @return {Promise}
	 */
	function rememberFileHandles( entries ) {
		var fresh = ( entries || [] ).filter( function ( entry ) {
			return entry && entry.identity && entry.handle;
		} );
		if ( !fresh.length ) {
			return Promise.resolve();
		}
		// In turn with the folders, for the same reason. Two transfers that
		// mend their files at once each write back the list they read, and
		// the handle one of them had just learned would be lost.
		return inHandleTurn( function () {
			return getFileHandles().then( function ( list ) {
				var byIdentity = {};
				list.concat( fresh ).forEach( function ( entry ) {
					if ( entry && entry.identity ) {
						byIdentity[ entry.identity ] = entry;
					}
				} );
				var merged = Object.keys( byIdentity ).map( function ( key ) {
					return byIdentity[ key ];
				} );
				// Oldest first, so the cap drops the batches you have stopped
				// working on rather than the one you are working on now.
				return putHandle( 'fileHandles', merged.slice( -MAX_FILE_HANDLES ) );
			} ).catch( function () {} );
		} );
	}

	/** Pick files through the API that can hand them back later. */
	function pickFilesWithHandles() {
		return window.showOpenFilePicker( { multiple: true } ).then( function ( handles ) {
			return Promise.all( handles.map( function ( handle ) {
				return handle.getFile().then( function ( file ) {
					return { file: file, handle: handle };
				}, function () {
					return null;
				} );
			} ) );
		} ).then( function ( picked ) {
			var got = picked.filter( Boolean );
			return rememberFileHandles( got.map( function ( entry ) {
				return { identity: identity( entry.file ), handle: entry.handle };
			} ) ).then( function () {
				return got.map( function ( entry ) {
					return entry.file;
				} );
			} );
		} ).then( function ( files ) {
			return uploadableWhenKnown( files ).then( function ( ok ) {
				var told = tellVideosLeftOut( files, ok );
				if ( ok.length ) {
					addFiles( ok );
				} else if ( files.length && !told ) {
					mw.notify( 'Commons does not take that kind of file.', { type: 'warn' } );
				}
			} );
		} ).catch( function () {} );   // the picker was closed without choosing
	}

	/**
	 * Rebind whatever the remembered file handles still open.
	 *
	 * One refusal ends the round: the permission prompt covers every handle the
	 * site had, so a "no" is an answer about all of them and asking again file
	 * by file would be pestering.
	 *
	 * @param {boolean} [ask] Prompt for permission (only from a click)
	 * @return {Promise<string>} 'bound' | 'partly-bound' | 'needs-permission' |
	 *  'no-match' | 'unavailable'
	 */
	function resumeFromFileHandles( ask ) {
		if ( !filePickingSupported() ) {
			return Promise.resolve( 'unavailable' );
		}
		var waiting = {};
		jobs.forEach( function ( job ) {
			if ( !blobs[ job.id ] && job.state !== STATES.DONE && !fullyStashed( job ) ) {
				waiting[ job.identity ] = job;
			}
		} );
		if ( !Object.keys( waiting ).length ) {
			return Promise.resolve( 'unavailable' );
		}
		return getFileHandles().then( function ( list ) {
			var wanted = list.filter( function ( entry ) {
				return entry && waiting[ entry.identity ];
			} );
			if ( !wanted.length ) {
				return 'unavailable';
			}
			var files = [],
				missed = false,
				refused = false;
			return wanted.reduce( function ( chain, entry ) {
				return chain.then( function () {
					if ( refused ) {
						missed = true;
						return null;
					}
					return entry.handle.queryPermission( { mode: 'read' } )
						.then( function ( state ) {
							if ( state === 'granted' ) {
								return true;
							}
							if ( !ask ) {
								return false;
							}
							return entry.handle.requestPermission( { mode: 'read' } )
								.then( function ( granted ) {
									if ( granted !== 'granted' ) {
										refused = true;
									}
									return granted === 'granted';
								} );
						} )
						.then( function ( allowed ) {
							if ( !allowed ) {
								missed = true;
								return null;
							}
							// The file may have been moved, renamed or deleted
							// since it was picked, which is not an error worth
							// stopping the others for.
							return entry.handle.getFile().then( function ( file ) {
								files.push( file );
							}, function () {
								missed = true;
							} );
						} )
						.catch( function () {
							missed = true;
						} );
				} );
			}, Promise.resolve() ).then( function () {
				if ( files.length ) {
					// What bindFiles took, not what was read, as with folders.
					// A file exported again since it was picked is read back
					// through its handle under a size and date the list does
					// not know.
					if ( bindFiles( files, !!ask ) ) {
						return missed ? 'partly-bound' : 'bound';
					}
					return missed ? 'needs-permission' : 'no-match';
				}
				return missed ? 'needs-permission' : 'unavailable';
			} );
		} ).catch( function () {
			return 'needs-permission';
		} );
	}

	/**
	 * Both remembered routes, folders first. One folder answers for all the
	 * files in it, so it is the cheaper question to ask.
	 *
	 * @param {boolean} [ask]
	 * @return {Promise<string>}
	 */
	function resumeFromRemembered( ask ) {
		return resumeFromFolders( ask ).then( function ( byFolder ) {
			return resumeFromFileHandles( ask ).then( function ( byFile ) {
				var states = [ byFolder, byFile ];
				if ( states.indexOf( 'bound' ) !== -1 ||
					states.indexOf( 'partly-bound' ) !== -1 ) {
					return states.indexOf( 'partly-bound' ) !== -1 ||
						states.indexOf( 'needs-permission' ) !== -1 ?
						'partly-bound' : 'bound';
				}
				// A route still waiting for its permission comes before one
				// that read everything it had and matched none of it.
				return states.indexOf( 'needs-permission' ) !== -1 ?
					'needs-permission' :
					( states.indexOf( 'no-match' ) !== -1 ? 'no-match' : 'unavailable' );
			} );
		} );
	}

	/**
	 * Point at a folder and take back every file the list is waiting for.
	 *
	 * Called straight from a click, never after an await. ShowDirectoryPicker
	 * needs the user gesture to still be warm, and a permission prompt awaited
	 * first would have used it up.
	 *
	 * @return {Promise<number>} how many files were reconnected
	 */
	function findFilesInFolder() {
		var picked = folderPickingSupported() ? pickFolder() : pickFolderByInput();
		return picked.then( function ( files ) {
			var bound = bindFiles( files, false );
			mw.notify( bound ?
				'Reconnected ' + plural( bound, 'file' ) + ' from that folder.' :
				'Nothing in that folder matches the files still waiting. A file ' +
					'is matched by its name, its size and its date, so a ' +
					're-exported copy counts as a different file.',
				{ type: bound ? 'success' : 'warn' } );
			updateFolderBar();
			refreshAllRows();
			return bound;
		} ).catch( function () {
			return 0;                        // the user cancelled the picker
		} );
	}

	/**
	 * Re-read every row from its job.
	 *
	 * Anything that changes what a row would SAY without going through the row
	 * has to end here, or the row keeps saying the old thing until the user
	 * happens to touch it. Rebinding bytes and learning whether a folder can be
	 * reconnected are both exactly that.
	 */
	function refreshAllRows() {
		Object.keys( rows ).forEach( function ( id ) {
			rows[ id ].refreshStatus();
		} );
	}

	/**
	 * Redraw the "used in this batch" category strip on every open row.
	 *
	 * Debounced, because it is called from inside loops that touch every file
	 * in a selection: copying metadata down a hundred rows must redraw the
	 * strip once, not a hundred times. It also keeps the buttons still while
	 * somebody is clicking them, which is the failure this feature would
	 * otherwise invent.
	 */
	var catsUsedTimer = null,
		// Worked out once per burst and handed to every row, including a row
		// being built. buildForm asking for itself meant one press of "Expand
		// selected" over three hundred files made three hundred full passes
		// over the whole queue for one answer that does not change.
		catsUsedList = [],
		// How many files carry each of them, see renderCategoriesUsed().
		catsUsedCount = {};

	function refreshCategoriesUsed() {
		clearTimeout( catsUsedTimer );
		catsUsedTimer = setTimeout( function () {
			catsUsedList = batchCategories( jobs, CATS_USED_MAX );
			catsUsedCount = categoryCounts( jobs );
			Object.keys( rows ).forEach( function ( id ) {
				if ( rows[ id ].built ) {
					rows[ id ].renderCategoriesUsed( catsUsedList );
				}
			} );
		}, 200 );
	}

	/** Attach bytes to jobs that are waiting for them, without adding new ones. */
	function bindFiles( files, announce ) {
		var waiting = {},
			// Only the files that were caught changing on disk. The size and
			// the date are IN the identity, so the very change that lost the
			// bytes is also what stops the file being recognised when it is
			// offered again, and the name is all that is left to match on.
			// Matching on a name anywhere else would bind the DSC_0042.jpg from
			// one memory card to the job holding the DSC_0042.jpg from another.
			changed = {},
			// Every file the list holds, bound, waiting or published, and the
			// different files each name stands for among those offered here.
			listed = {},
			named = {};
		jobs.forEach( function ( job ) {
			listed[ job.identity ] = true;
			if ( !blobs[ job.id ] && job.state !== STATES.DONE ) {
				waiting[ job.identity ] = job;
				if ( job.bytesChanged && !changed[ job.name ] ) {
					changed[ job.name ] = job;
				}
			}
		} );
		files.forEach( function ( file ) {
			named[ file.name ] = named[ file.name ] || {};
			named[ file.name ][ identity( file ) ] = true;
		} );
		var bound = 0;
		files.forEach( function ( file ) {
			var here = identity( file ),
				job = waiting[ here ],
				mend = changed[ file.name ];
			// The name is taken only when it can mean nothing else. Found
			// 2026-10-23. Reconnect reads every remembered folder and binds
			// their files in one go, so an older folder holding another
			// photograph called DSC_0042.JPG, from another card or a counter
			// that was reset, came first and was taken for the job whose own
			// file had been exported again. That photograph would have gone to
			// Commons under the job's title and description, with the date and
			// coordinates read again from it. A file that another row holds,
			// bound or published, was taken the same way, so one photograph
			// went up under two names. Such a job is left waiting, and its row
			// says why, since Reconnect would only read the same folders again.
			if ( !job && mend && !blobs[ mend.id ] ) {
				if ( !listed[ here ] && Object.keys( named[ file.name ] ).length === 1 ) {
					job = mend;
				} else if ( !mend.nameAmbiguous ) {
					mend.nameAmbiguous = true;
					saveJob( mend );
				}
			}
			if ( job && !blobs[ job.id ] ) {
				if ( job.identity === here ) {
					blobs[ job.id ] = file;
					keepBytes( job );    // a no-op unless the copy was dropped
					ensureExif( [ job ] );
					job.bytesLost = false;
					// The same as adoptBytes() does with the refusal.
					var forgot = forgetFileChanged( job );
					if ( job.bytesChanged || forgot ) {
						// Put back exactly as it was picked, which does happen:
						// a file restored from a backup, or a copy overwritten
						// and then written back.
						job.bytesChanged = false;
						job.nameAmbiguous = false;
						saveJob( job );
					}
				} else {
					// Bound to a file that is not byte for byte the one that was
					// picked. Everything recorded about the old bytes goes with
					// them, the half-finished stash included.
					adoptBytes( job, file );
				}
				bound++;
				if ( rows[ job.id ] ) {
					rows[ job.id ].refreshStatus();
				}
			}
		} );
		if ( bound ) {
			if ( announce ) {
				mw.notify( 'Reconnected ' + plural( bound, 'file' ) +
					' from the remembered folders.' );
			}
			updateSummary();
			pump();
		}
		return bound;
	}

	/* ------------------------------------------------------------ sessions */

	/*
	 * The real cost of copying metadata to a group is not the copying, it is
	 * ticking forty boxes out of three hundred. UploadWizard sidesteps that by
	 * having only one group, everything below the first file, which is why it
	 * has to rename the lot with a counter.
	 *
	 * A batch is not one group though. It is the museum, then the walk along the
	 * river, then dinner. Photographs already carry what separates those. A
	 * timestamp and, often, a position. Cutting the batch where the gaps are
	 * reconstructs the groups the photographer had in mind, and then a single
	 * click selects one.
	 */

	var SESSION_GAP_MINUTES = 30,
		SESSION_METRES = 300;

	/** EXIF timestamp to epoch ms; null when there is none to trust. */
	function exifStamp( job ) {
		var raw = ( job.exifNow || {} ).timestamp || '',
			m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec( raw );
		if ( !m ) {
			return null;
		}
		return Date.UTC( +m[ 1 ], +m[ 2 ] - 1, +m[ 3 ], +m[ 4 ], +m[ 5 ], +m[ 6 ] );
	}

	/* -------------------------------------------------------------- naming */

	/**
	 * Name a group of files from one pattern and a counter.
	 *
	 * UploadWizard renames a whole batch this way because it has to. It copies
	 * the description to every file below the first, so the titles would all
	 * collide. Here it is the other way round, an option applied to the group
	 * you chose, which is what a set of photographs of one subject actually
	 * wants. "Musée des Ursulines" over twelve files gives "Musée des Ursulines
	 * 01.jpg" to "Musée des Ursulines 12.jpg", padded to the width the count
	 * needs so they sort correctly.
	 *
	 * How many digits the counter gets is the wider of two answers: enough for
	 * the group, and as many # as were typed. "Quebec ##" over five files gives
	 * Quebec 01 to Quebec 05, because somebody who writes two hashes has said
	 * what they want the names to look like and a set that grows to twelve
	 * later should not re-sort itself. Asked for on 2026-09-28 by a user who
	 * expected exactly that and got Quebec 1.
	 *
	 * @param {string} pattern Base name, with or without a # placeholder
	 * @param {number} index Zero-based position in the group
	 * @param {number} total Size of the group
	 * @param {string} extension Kept from the original file
	 * @param {number} [minWidth] A width the caller already knows it needs
	 * @return {string}
	 */
	function nameFromPattern( pattern, index, total, extension, minWidth ) {
		var base = String( pattern || '' ).trim();
		// Typing the extension into the pattern is the obvious thing to do and
		// it used to publish "Musee 01.jpg.jpg", or "Musee.JPG 005.jpg" when
		// the number went at the end. Each file keeps its OWN extension, which
		// is the whole reason the pattern does not carry one: a batch is often
		// photographs with one video in it. Only two to four letters count,
		// so "Paris. 2019" and "U.S.A" are left alone.
		var stripped = base.replace( /\.[a-z]{2,4}$/i, '' ).trim();
		if ( stripped ) {
			base = stripped;
		}
		// A # marks where the number goes; without one it goes at the end.
		//
		// The counter is fitted FIRST and the typed part is shortened around
		// it. sanitizeTitle cuts a long name at 200 characters from the left,
		// so a long pattern used to lose the number itself, and a hundred
		// ticked files came out with one identical name. The clash check
		// stops them now, but a rename that silently refuses to number is not
		// a rename.
		var at = base.indexOf( '#' ),
			marked = at !== -1,
			// The run of hashes is ONE placeholder, and its length is how wide
			// the number is asked to be. The group's own width is the floor:
			// a single # over two hundred files still has to reach 200, or the
			// names would not sort.
			asked = marked ? /^#+/.exec( base.slice( at ) )[ 0 ].length : 0,
			// Capped, because `asked` is whatever somebody held the key down
			// for. sanitizeTitle cuts a title at 200 characters from the LEFT,
			// so a counter 201 digits wide was itself cut: two hundred zeros
			// for every file in the batch, one identical name each, which is
			// the exact failure the paragraph above promises cannot happen.
			// Twenty digits is more than any batch on Commons can need.
			width = Math.min( 20,
				Math.max( String( total ).length, asked, minWidth || 0 ) ),
			counter = String( index + 1 );
		while ( counter.length < width ) {
			counter = '0' + counter;
		}
		var tail = marked ? base.slice( at ).replace( /#+/, counter ) : ' ' + counter,
			head = marked ? base.slice( 0, at ) : base,
			room = 200 - tail.length;
		if ( head.length > room ) {
			head = head.slice( 0, Math.max( 0, room ) ).replace( / +$/, '' );
		}
		return sanitizeTitle( head + tail + '.' + extension );
	}

	/** The extension of a destination name, lowercased, without the dot. */
	function extensionOf( filename ) {
		var dot = String( filename || '' ).lastIndexOf( '.' );
		return dot > 0 ? filename.slice( dot + 1 ).toLowerCase() : 'jpg';
	}

	/* --------------------------------------------------------- validation */

	/**
	 * Mark every file whose destination name another file in the batch wants too.
	 *
	 * Two files heading for the same title is a collision the API only reports
	 * once the first one has landed, and the second then overwrites it. This used
	 * to be worked out inside validateBatch(), which runs only when "Check batch"
	 * is pressed, and that is a button nobody has to press. A batch numbered from
	 * a pattern whose counter was not incremented went up in full, each file over
	 * the last, and the queue said nothing.
	 *
	 * It is answered over the whole list rather than over the file that changed,
	 * because a clash is a property of a pair. Renaming one file clears the flag
	 * on the other, and only a full pass can see that.
	 *
	 * @param {Object[]} list
	 */
	function markNameClashes( list ) {
		var seen = {};
		( list || [] ).forEach( function ( job ) {
			if ( job.state === STATES.DONE ) {
				return;                          // its name is spent, not contested
			}
			var key = ( job.meta.filename || '' ).toLowerCase(),
				was = job.nameClash;
			job.nameClash = !!( key && seen[ key ] );
			if ( job.nameClash && !seen[ key ].nameClash ) {
				seen[ key ].nameClash = true;
				if ( rows[ seen[ key ].id ] ) {
					rows[ seen[ key ].id ].refreshStatus();
				}
			}
			if ( was !== job.nameClash && rows[ job.id ] ) {
				rows[ job.id ].refreshStatus();
			}
			seen[ key ] = seen[ key ] || job;
		} );
	}


	/**
	 * Look over the whole batch at once and report what is not ready.
	 *
	 * Pattypan shows the generated description of every file plus a list of
	 * errors and empty fields BEFORE anything is uploaded, which is far kinder
	 * than discovering the same problems one row at a time. This is the same
	 * idea for the fields that actually block or spoil an upload.
	 *
	 * @param {Object[]} list Jobs to inspect
	 * @param {Object} bound Map of job id to File, for the ones that are loaded
	 * @return {Object} lists of jobs, keyed by problem
	 */
	function validateBatch( list, bound ) {
		var report = {
			noDescription: [], nameTaken: [], noCategories: [],
			notLoaded: [], clashing: [], unacceptable: [],
			noLicense: [], missingTemplate: [], missingLanguage: [],
			missingLicence: [], noSource: [], deletedName: [], notReady: []
		};
		markNameClashes( list );
		( list || [] ).forEach( function ( job ) {
			if ( job.state === STATES.DONE ) {
				return;
			}
			// The reasons no field of this file is wrong about. Without them
			// the report described a perfectly formed queue in which nothing
			// could actually start.
			var why = notReadyReason( job );
			if ( why ) {
				report.notReady.push( { job: job, why: why } );
			}
			if ( !hasDescription( job.meta ) && !( job.meta.raw || '' ).trim() ) {
				report.noDescription.push( job );
			}
			if ( job.nameProblem ) {
				report.unacceptable.push( job );
			}
			if ( !licenseWikitext( job.meta ) && !( job.meta.raw || '' ).trim() ) {
				report.noLicense.push( job );
			}
			if ( job.nameTaken ) {
				report.nameTaken.push( job );
			}
			if ( !( job.meta.categories || [] ).length ) {
				report.noCategories.push( job );
			}
			if ( !bound[ job.id ] && !fullyStashed( job ) ) {
				report.notLoaded.push( job );
			}
			if ( job.nameClash ) {
				report.clashing.push( job );
			}
			// The same questions eligible() asks, so the report names what holds
			// the file. A page written by hand uses neither field.
			if ( templateHeld( job ) ) {
				report.missingTemplate.push( job );
			}
			// What eligible() holds the file for, said here as well, so that
			// Publish finding nothing to send can tell the user why.
			if ( missingLanguages( job.meta ).length ) {
				report.missingLanguage.push( job );
			}
			if ( missingLicences( job ).length ) {
				report.missingLicence.push( job );
			}
			// Not blocking either. It used to be published as own work, and
			// the check called a batch of public domain scans ready.
			if ( sourceMissing( job ) ) {
				report.noSource.push( job );
			}
			// Not blocking: a deleted name is a caution, and sometimes the
			// right file to put back under it is exactly this one.
			if ( job.deletedBefore ) {
				report.deletedName.push( job );
			}
		} );
		return report;
	}

	/**
	 * Turn a report into one line of plain English.
	 *
	 * @param {Object} report
	 * @return {string}
	 */
	function describeReport( report ) {
		var parts = [];
		function add( n, singular, plural ) {
			if ( n ) {
				parts.push( n + ' ' + ( n === 1 ? singular : plural ) );
			}
		}
		add( ( report.unacceptable || [] ).length, 'file cannot be uploaded as named',
			'files cannot be uploaded as named' );
		add( ( report.noLicense || [] ).length, 'file has no licence',
			'files have no licence' );
		add( report.noDescription.length, 'file has no description',
			'files have no description' );
		add( report.nameTaken.length, 'name is already taken',
			'names are already taken' );
		add( ( report.clashing || [] ).length, 'file clashes with another in this batch',
			'files clash with others in this batch' );
		add( ( report.missingTemplate || [] ).length,
			'file uses a template that does not exist',
			'files use templates that do not exist' );
		add( ( report.missingLanguage || [] ).length,
			'file is described in a language Commons has no template for',
			'files are described in languages Commons has no template for' );
		add( ( report.noSource || [] ).length,
			'file says nothing about where it comes from',
			'files say nothing about where they come from' );
		add( ( report.missingLicence || [] ).length,
			'file names a licence template that does not exist',
			'files name licence templates that do not exist' );
		add( ( report.deletedName || [] ).length,
			'file has a name that was deleted before',
			'files have names that were deleted before' );
		add( report.noCategories.length, 'file has no categories',
			'files have no categories' );
		add( report.notLoaded.length, 'file is waiting for its contents',
			'files are waiting for their contents' );
		// Counted by reason rather than listed, because "3 files stopped with
		// an error" is the whole answer and the rows carry the rest. These come
		// last: a file that has no licence has something to fix, and a file
		// that is merely stopped has something to press.
		var tally = {};
		( report.notReady || [] ).forEach( function ( entry ) {
			tally[ entry.why ] = ( tally[ entry.why ] || 0 ) + 1;
		} );
		Object.keys( tally ).forEach( function ( why ) {
			parts.push( tally[ why ] + ' ' +
				( tally[ why ] === 1 ? 'file is ' : 'files are ' ) + why );
		} );
		return parts.length ? parts.join( ', ' ) : 'Everything is ready to upload.';
	}

	/* --------------------------------------------------------- title check */

	/**
	 * Ask Commons which destination names are already taken, 50 at a time. Far
	 * cheaper than discovering it after transporting 200 MB.
	 *
	 * @param {Object[]} list Jobs to check
	 * @return {jQuery.Promise}
	 */
	/**
	 * Forget everything that was decided about this file's OLD name.
	 *
	 * Reported 2026-09-20 with a batch of CT scans. The files were added as
	 * 0041.jpg and friends, renamed from a pattern to
	 * "CT scan of the paranasal sinuses 080.jpg", and two rows went on saying
	 * "Name already taken on Commons". No such title existed. What existed was
	 * File:0041.jpg and File:0459.jpg, the names those two files had BEFORE
	 * the rename, and the verdict about them outlived the name it was about.
	 *
	 * checkTitles is asynchronous and it has no failure path, so a verdict
	 * that is not cleared here survives for ever whenever the re-check does
	 * not land. Every one of these is a statement about a title, so every one
	 * of them goes when the title does.
	 *
	 * @param {Object} job Modified in place, NOT saved
	 */
	function forgetNameVerdicts( job ) {
		job.nameTaken = false;
		job.takenVersion = '';
		job.takenOwn = null;                 // whose file holds it, see checkTitles
		job.nameClash = false;
		job.nameProblem = null;
		job.deletedBefore = 0;
		job.deletedFor = '';                 // so the past of the NEW name is asked
		job.nameChecked = false;             // nothing may be sent on an unchecked name
	}

	/*
	 * A look at the names that is booked to be taken again.
	 *
	 * A name is called checked only once both lists it is checked against
	 * have arrived, the file types and size Commons takes and its title
	 * blacklist. Only the sending ahead of time waits for that. Publish does
	 * not, and Commons checks the name itself. So when a list does not
	 * arrive, the names are looked at again after the waits an upload backs
	 * off by, and at once when a later check has both lists. Found
	 * 2026-10-16. A failed request used to stand in for the list, so the
	 * files judged against it were called checked against nothing.
	 */
	var namesAgain = null,
		namesTries = 0;

	/** Look again at every name that was looked at without both lists. */
	function checkNamesAgain() {
		namesAgain = null;
		var unchecked = jobs.filter( function ( job ) {
			// Not a file whose publish nobody has the answer to, which would
			// find its own photograph and write its version over the one that
			// photograph is told apart by. See publishBegan in processJob().
			return !job.nameChecked && !job.cancelled && job.state !== STATES.DONE &&
				!job.publishBegan;
		} );
		if ( unchecked.length ) {
			checkTitles( unchecked );
		}
	}

	function checkTitles( list ) {
		// Over every job, not over `list`. This is called with the one file
		// that was renamed, and renaming it changes whether some OTHER file is
		// still contested. Cheap, local, and no request at all.
		markNameClashes( jobs );
		// Not asked for while a second look is booked. A name typed during an
		// outage asked again on every keystroke, for what the booked look is
		// going to ask anyway.
		var lists = namesAgain ? $.when() :
			$.when( loadSiteLimits(), loadTitleBlacklist() );
		lists.then( function () {
			// What has arrived, read from where it is kept and not from what
			// the two calls answered. A request that failed answers with a
			// stand-in that blocks nothing, and that is not a list to call a
			// name checked against.
			var answered = !!( siteLimits && titleBlacklist ),
				limits = siteLimits || { extensions: [], maxSize: 0 };
			list.forEach( function ( job ) {
				if ( answered ) {
					// Said before anything is judged. The pre-stash waits for
					// it, so a name the wiki refuses never costs a transfer.
					job.nameChecked = true;
				} else {
					// A restored file comes back saying it was checked, which
					// was true of the page before the reload. On this one it
					// waits for the lists like any other.
					job.nameChecked = false;
				}
				var wasProblem = job.nameProblem;
				job.nameProblem = titleProblem( job.meta.filename, limits.extensions ) ||
					// Asked here rather than by the server. A camera folder is a
					// folder of DSC_0042.JPG, and finding that out one completed
					// transfer at a time is finding out far too late.
					blacklistedName( job.meta.filename ) ||
					// A refusal already known stands while a list is missing,
					// since a list that never came says nothing about it. A
					// rename has cleared it by now, and a restored DSC_0042.JPG
					// keeps the refusal it came back with.
					( answered ? null : wasProblem || null );
				if ( job.nameProblem && job.nameProblem !== wasProblem ) {
					logEvent( 'name refused', { why: job.nameProblem },
						job.meta.filename );
				}
				if ( limits.maxSize && blobs[ job.id ] &&
					blobs[ job.id ].size > limits.maxSize ) {
					job.nameProblem = 'This file is larger than the ' +
						Math.round( limits.maxSize / 1073741824 ) +
						' GB Commons accepts.';
				}
				saveJob( job );
				if ( rows[ job.id ] ) {
					rows[ job.id ].refreshStatus();
				}
			} );
			if ( !answered ) {
				if ( !namesAgain ) {
					var wait = BACKOFF[ Math.min( namesTries, BACKOFF.length - 1 ) ];
					namesTries++;
					namesAgain = setTimeout( checkNamesAgain, wait );
					logEvent( 'the name rules did not arrive, asking again later',
						{ files: list.length, seconds: wait / 1000 } );
				}
				updateSummary();
				return;
			}
			if ( namesAgain ) {
				// The lists came by another way while a look was booked, so the
				// files waiting for it need not wait any longer.
				clearTimeout( namesAgain );
				checkNamesAgain();
			}
			// The files may be sent ahead of time now. The answer about who
			// holds each title pumps the queue as well, but it can land before
			// the lists do, and then it found these files still unchecked.
			pump();
		} );
		// One request per title, so they go in a queue of their own rather than
		// all at once: this is a courtesy question, not the upload.
		( list || [] ).filter( function ( job ) {
			// Only when the answer we hold is not about the name the file has
			// now. It is one request per file, in a queue of its own, so
			// asking it again for a restored batch of a hundred and fifty is
			// minutes of traffic for an answer that has not changed, and it
			// redraws a row every time one lands.
			return job.state !== STATES.DONE && job.meta.filename &&
				job.deletedFor !== job.meta.filename;
		} ).reduce( function ( chain, job ) {
			return chain.then( function () {
				var asked = job.meta.filename;
				return deletedVersions( asked ).then( function ( found ) {
					if ( found === null ) {
						return;              // not answered, so the next check asks
					}
					if ( asked !== job.meta.filename ) {
						return;              // renamed while we were asking
					}
					job.deletedFor = asked;
					if ( job.deletedBefore !== found ) {
						if ( found ) {
							logEvent( 'title has a past', { deletedVersions: found },
								asked );
						}
						job.deletedBefore = found;
					}
					saveJob( job );
					if ( rows[ job.id ] ) {
						rows[ job.id ].refreshStatus();
					}
				} );
			} );
		}, $.Deferred().resolve().promise() );

		var chunks = [], i;
		for ( i = 0; i < list.length; i += 50 ) {
			chunks.push( list.slice( i, i + 50 ) );
		}
		return chunks.reduce( function ( acc, chunk ) {
			return acc.then( function () {
				// The titles as they were when the question was asked. A batch
				// is often renamed from a pattern while a check is still in
				// flight, and an answer about the old names must not be filed
				// against the new ones.
				var asking = chunk.map( function ( j ) {
					return 'File:' + j.meta.filename;
				} );
				return api.get( {
					action: 'query',
					titles: asking.join( '|' ),
					// The timestamp of the version that is there ALREADY, in
					// the same request that asks whether anything is. It is
					// what alreadyPublished() compares against, so that a file
					// of your own that you are uploading a new version of is
					// not mistaken for this upload having landed.
					prop: 'info|imageinfo',
					iiprop: 'timestamp',
					formatversion: 2
				} ).then( function ( data ) {
					var taken = {},
						version = {},
						canonical = {};
					// MediaWiki answers under the NORMALISED title (underscores
					// become spaces, the first letter is capitalised), so
					// looking the answer up by what we sent missed real hits.
					( data.query.normalized || [] ).forEach( function ( n ) {
						canonical[ n.from ] = n.to;
					} );
					var invalid = {},
						held = [];
					( data.query.pages || [] ).forEach( function ( p ) {
						if ( p.invalid ) {
							// We asked the server and then used to throw away
							// the one answer that would have stopped the upload.
							invalid[ p.title ] = p.invalidreason ||
								'MediaWiki will not accept this title.';
						} else if ( !p.missing ) {
							taken[ p.title ] = true;
							version[ p.title ] =
								( ( p.imageinfo || [] )[ 0 ] || {} ).timestamp || '';
						}
					} );
					chunk.forEach( function ( job, k ) {
						var asked = asking[ k ];
						if ( 'File:' + job.meta.filename !== asked ) {
							return;          // renamed since; its own check is coming
						}
						var title = canonical[ asked ] || asked;
						job.nameTaken = !!taken[ title ];
						job.takenVersion = job.nameTaken ? version[ title ] : '';
						if ( job.nameTaken ) {
							held.push( job );
						} else {
							job.takenOwn = null;
						}
						if ( invalid[ asked ] ) {
							job.nameProblem = String( invalid[ asked ] ).replace( /^.*?:\s*/, '' );
						}
						saveJob( job );
						if ( rows[ job.id ] ) {
							rows[ job.id ].refreshStatus();
						}
					} );
					// The answer decides whether the queue may touch these
					// files at all, so a name that came back free has to set
					// them going rather than wait for the next thing to happen.
					pump();
					// Whose file holds each taken name, one name at a time like
					// the question about its past. "Publish anyway" is offered
					// only over a file of the user's own, and a taken name is
					// rare enough in a batch for this to cost almost nothing.
					if ( !held.length ) {
						return;
					}
					return held.reduce( function ( wait, job ) {
						return wait.then( function () {
							var name = job.meta.filename;
							return titleHolder( name ).then( function ( holder ) {
								if ( name !== job.meta.filename || !job.nameTaken ) {
									return;  // renamed while we were asking
								}
								// Free by now is not known either way.
								job.takenOwn = holder === 'free' ? null : holder === 'own';
								saveJob( job );
								if ( rows[ job.id ] ) {
									rows[ job.id ].refreshStatus();
								}
							}, function () {} );
						} );
					}, $.Deferred().resolve().promise() ).then( function () {
						pump();
					} );
				}, function ( code ) {
					// One chunk failing must not take the rest of the batch
					// with it. Without this the rejection travelled down the
					// chain and every later chunk was skipped, so a hundred
					// files kept whatever verdict they happened to hold.
					logEvent( 'could not ask about these names', {
						code: code, files: chunk.length
					} );
				} );
			} );
		}, $.Deferred().resolve().promise() );
	}

	/**
	 * Whether a new version over this file would go over the user's work only.
	 *
	 * Both its first upload and the version on show now have to be the user's.
	 * The first alone would let a version somebody else put over yours be
	 * overwritten, and the latest alone would let a file somebody else
	 * started be taken over by whoever uploaded over it last. Commons' own
	 * filter on overwriting goes by who created the page, which is the first.
	 *
	 * @param {Object[]} versions imageinfo as the API lists it, newest first
	 * @param {string} user
	 * @return {boolean}
	 */
	function ownVersions( versions, user ) {
		var list = versions || [];
		return !!user && list.length > 0 && list[ 0 ].user === user &&
			list[ list.length - 1 ].user === user;
	}

	/**
	 * Who holds this title on Commons right now.
	 *
	 * Asked fresh by processJob just before it publishes, because a name that
	 * was free when it was checked may have been taken since, by anybody.
	 *
	 * @param {string} filename
	 * @return {jQuery.Promise<string>} 'free', 'own' or 'other'
	 */
	function titleHolder( filename ) {
		return api.get( {
			action: 'query', titles: 'File:' + filename, prop: 'imageinfo',
			iiprop: 'user', iilimit: 'max', formatversion: 2
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {};
			if ( page.missing ) {
				return 'free';
			}
			return ownVersions( page.imageinfo, mw.config.get( 'wgUserName' ) ) ?
				'own' : 'other';
		} );
	}

	/* ------------------------------------------------------------- settings */

	/*
	 * Everything the user configures lives on one JSON page in their own space,
	 * so it survives a new browser, a new machine and a cleared cache, and can
	 * be edited by hand. The queue cannot live there, it holds file bytes, but
	 * nothing else here is tied to one browser.
	 */
	var settings = null,
		SETTINGS_DEFAULTS = {
			theme: 'auto',                   // auto | light | dark
			lang: '',                        // description language; '' follows the interface
			showLog: false,
			showNearby: true,
			// Whether a row opens with source, author, licence, location and
			// "Other information" already on screen. Remembered, because the
			// people who need one of those fields need it on every file.
			showAllFields: false,
			// Whether the language templates of a description are published in
			// alphabetical order rather than in the order they were written.
			sortLanguages: false,
			// Whether a published file is given a caption in each language of
			// its description. See captionFromDescription().
			writeCaptions: true,
			// The strip of categories this batch already uses, offered back as
			// buttons under the Categories field.
			reuseCategories: true,
			// The Depicts field of each file, and what it depicts written
			// once it is published.
			showDepicts: true,
			keepBytes: true,                 // copy the files into the browser
			prestash: true,                  // send the bytes before they are needed
			publishInOrder: true,            // one at a time, top of the list first
			tidyPublished: true,             // finished work leaves the list
			chunkSize: DEFAULT_CHUNK,        // how much goes in one request
			licenses: [],                    // the licence list, seeded from LICENSES
			licensesSeeded: false,           // whether the built-ins were copied in
			templates: {},                   // extra description templates
			// Kept only so an existing settings page can be migrated into the
			// default preset, once. Nothing writes it any more.
			batch: null
		};

	function settingsPage() {
		return 'User:' + mw.config.get( 'wgUserName' ) +
			'/commons-batch-uploader-settings.json';
	}

	/**
	 * Merge a stored settings object over the defaults, ignoring rubbish.
	 *
	 * The page is user-editable, so every value is checked rather than trusted:
	 * a hand-broken file must degrade to the defaults, not to a broken tool.
	 *
	 * @param {string} text
	 * @return {Object}
	 */
	function parseSettings( text ) {
		var stored;
		try {
			stored = JSON.parse( text );
		} catch ( e ) {
			stored = null;
		}
		// Copied by hand rather than with $.extend: this function is pure and is
		// exercised under Node, where jQuery does not exist. Nested values are
		// rebuilt below, so a shallow copy of the defaults is enough here.
		var out = {}, key;
		for ( key in SETTINGS_DEFAULTS ) {
			out[ key ] = SETTINGS_DEFAULTS[ key ];
		}
		out.licenses = [];
		out.templates = {};
		if ( !stored || typeof stored !== 'object' || Array.isArray( stored ) ) {
			return out;
		}
		[ 'showLog', 'showNearby', 'showAllFields',
			'reuseCategories', 'sortLanguages', 'writeCaptions', 'showDepicts', 'keepBytes',
			'licensesSeeded',
			'prestash', 'publishInOrder', 'tidyPublished' ].forEach( function ( key ) {
				if ( typeof stored[ key ] === 'boolean' ) {
					out[ key ] = stored[ key ];
				}
			} );
		if ( [ 'auto', 'light', 'dark' ].indexOf( stored.theme ) !== -1 ) {
			out.theme = stored.theme;
		}
		// The interface language is the better guess than English, but it is
		// still a guess: plenty of people read Commons in English and describe
		// their files in the language of the place they photographed. This was
		// reported as a setting that could be written and had no effect,
		// because nothing here read the key. Shape only: whether Commons has a
		// template for the code is answered later, from the wiki.
		if ( typeof stored.lang === 'string' && stored.lang.trim() &&
			!languageProblem( stored.lang, null ) ) {
			out.lang = stored.lang.trim().toLowerCase();
		}
		if ( CHUNK_CHOICES[ stored.chunkSize ] ) {
			out.chunkSize = stored.chunkSize;
		}
		if ( Array.isArray( stored.licenses ) ) {
			out.licenses = stored.licenses.filter( function ( item ) {
				return item && typeof item.data === 'string' && item.data.trim();
			} ).map( function ( item ) {
				return { data: item.data.trim(),
					label: String( item.label || item.data ).trim() };
			} );
		}
		// A parameter name as the page wrote it, or '' when it is not one. A
		// number is a name, the way 1 is in a template call.
		function paramName( value ) {
			return typeof value === 'number' && isFinite( value ) ? String( value ) :
				( typeof value === 'string' ? value.trim() : '' );
		}
		if ( stored.templates && typeof stored.templates === 'object' ) {
			Object.keys( stored.templates ).forEach( function ( name ) {
				var spec = stored.templates[ name ],
					map = {},
					labels = ( spec && spec.labels ) || {};
				// Only the four fields the form has, and only those the page
				// names a parameter for. A template that takes a description
				// and nothing else is written exactly that way, and the fields
				// it has no parameter for are left off its page rather than
				// published under a name it never gave. Found 2026-10-16. A map
				// holding only the description wrote the date, the source and
				// the author as three parameters called undefined, which showed
				// none of them, and gave the source an own work tag nobody
				// typed.
				[ 'description', 'date', 'source', 'author' ].forEach( function ( field ) {
					var param = paramName( spec && spec.map && spec.map[ field ] );
					if ( param ) {
						map[ field ] = param;
					}
				} );
				if ( map.description ) {
					out.templates[ name ] = {
						label: String( spec.label || name ),
						map: map,
						// One by one, because a page giving only the author's
						// label left the date field with none.
						labels: {
							author: typeof labels.author === 'string' && labels.author ?
								labels.author : 'Author',
							date: typeof labels.date === 'string' && labels.date ?
								labels.date : 'Date'
						},
						// A number in the tail threw, because each name is
						// lowered to be compared, and an empty name would be
						// written as a parameter with no name.
						tail: ( Array.isArray( spec.tail ) ? spec.tail : [] )
							.map( paramName ).filter( Boolean )
					};
				}
			} );
		}
		if ( stored.batch && typeof stored.batch === 'object' ) {
			out.batch = stored.batch;
			// A page saved by an older version, or edited by hand, can carry the
			// sentinel with nothing behind it. Repair it on the way in.
			if ( out.batch.license === CUSTOM_LICENSE &&
				!String( out.batch.licenseCustom || '' ).trim() ) {
				out.batch.license = 'self|cc-by-sa-4.0';
			}
		}
		return out;
	}

	/*
	 * The revision of the settings page this tab read or last wrote there,
	 * 0 when the page did not exist, the write on its way, and the text of
	 * an edit whose answer never came. See writeOwnPage().
	 */
	var settingsAt = { name: 'settings', page: settingsPage, rev: null,
		writing: null, stale: false, lost: null };

	function loadSettings() {
		if ( settings ) {
			return $.Deferred().resolve( settings ).promise();
		}
		return api.get( {
			action: 'query', prop: 'revisions', titles: settingsPage(),
			rvprop: 'content|ids', rvslots: 'main', formatversion: 2
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {};
			settings = parseSettings( page.missing ? '{}' :
				page.revisions[ 0 ].slots.main.content );
			settingsAt.rev = page.missing ? 0 : page.revisions[ 0 ].revid;
			return settings;
		}, function () {
			settings = $.extend( {}, SETTINGS_DEFAULTS );
			settingsUnread = true;
			return settings;
		} );
	}

	/*
	 * What a write of either page is refused with when its edit got no answer
	 * and neither did the read made at once to find out whether it landed, see
	 * writeOwnPage(). Nobody can say then whether the page holds the change, so
	 * it is neither taken back nor announced, and the next write asks first.
	 */
	var UNANSWERED = 'Commons did not answer, not even when asked whether the ' +
		'edit had landed';

	/**
	 * Write one of the two pages this tool keeps in the user's space, but only
	 * over the revision this tab read there or wrote itself.
	 *
	 * Found 2026-10-23. Both pages were read once and then written whole from
	 * memory. A description template added to the settings page by hand,
	 * which is the only way to add one, or a preset made through "Edit the
	 * presets as JSON", in another tab or on another computer, was erased by
	 * the next box ticked or preset saved in a tab opened before it, and
	 * nothing said so. The revision now goes with the edit, and Commons
	 * refuses the edit when the page has moved on since, even when the same
	 * account moved it, which on these pages it always is. Given as a
	 * timestamp it would let that through. A page that did not exist is only
	 * created, never written over. Putting the two copies together would
	 * mean guessing which change was meant, so the tab says it is out of
	 * date instead, and a reload shows what the page says.
	 *
	 * One write at a time for each page, each sending what the tab holds when
	 * its turn comes, so that two quick changes are not refused as a conflict
	 * with each other and an older copy is never the one that lands last.
	 *
	 * @param {Object} at What is known about the page, see settingsAt
	 * @param {Function} text Gives the text to write, once it is its turn
	 * @param {string} summary
	 * @return {jQuery.Promise} resolved once the edit is on the page, its answer
	 *  lost or not, rejected with a sentence when the page was changed
	 *  elsewhere, with UNANSWERED when nothing could be learnt of an edit whose
	 *  answer was lost, otherwise with the code Commons gave
	 */
	function writeOwnPage( at, text, summary ) {
		// One sentence with no full stop inside, since it is shown in brackets
		// in the middle of another one.
		var changed = 'your ' + at.name + ' page was changed somewhere else ' +
			'after this tab read it, so it is left as it is, and reloading the ' +
			'page shows what it says now';
		/*
		 * Find out what became of the edit whose answer never came.
		 *
		 * Found 2026-10-24. An edit Commons saved, whose answer was lost to a
		 * connection that dropped while it was out, left the tab on the
		 * revision before it. The next change was sent over that revision,
		 * refused as a conflict with the tab's own edit, and the page was
		 * said to have been changed somewhere else, so nothing more could be
		 * saved on it until a reload. So the page is read at once, and again
		 * before the next edit when that read got no answer either. Its latest
		 * revision is taken as this tab's own only when it is by this account,
		 * comes straight after the revision the lost edit was sent over and
		 * holds what was sent, read as JSON because Commons stores the page
		 * indented its own way. The revision the tab knew,
		 * still the latest, means the edit never landed. Anything else is a
		 * change made elsewhere. Nothing is sent again by itself.
		 *
		 * @return {jQuery.Promise} resolved with whether the edit is this
		 *  tab's own and on the page
		 */
		function settle() {
			return api.get( {
				action: 'query', prop: 'revisions', titles: at.page(),
				rvprop: 'ids|user|content', rvslots: 'main', formatversion: 2
			} ).then( function ( data ) {
				var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
					latest = ( page.revisions || [] )[ 0 ] || {},
					same, own;
				try {
					same = JSON.stringify( JSON.parse(
						( ( latest.slots || {} ).main || {} ).content ) ) ===
						JSON.stringify( JSON.parse( at.lost ) );
				} catch ( e ) {
					// Not JSON, or not there to be read, so not what was sent.
					same = false;
				}
				own = !page.missing && same && latest.user === mw.config.get( 'wgUserName' ) &&
					( latest.parentid || 0 ) === ( at.rev || 0 );
				if ( own ) {
					at.rev = latest.revid;
				} else if ( page.missing ? !!at.rev : latest.revid !== at.rev ) {
					at.stale = true;
				}
				at.lost = null;
				return own;
			} );
		}
		function write() {
			if ( at.stale ) {
				return $.Deferred().reject( changed ).promise();
			}
			if ( at.lost ) {
				return settle().then( write );
			}
			var edit = {
				action: 'edit', title: at.page(), text: text(),
				contentmodel: 'json', summary: summary, formatversion: 2
			};
			if ( at.rev ) {
				edit.baserevid = at.rev;
			} else {
				edit.createonly = 1;
			}
			return api.postWithEditToken( edit ).then( function ( data ) {
				var answer = ( data && data.edit ) || {};
				// Commons put an edit made in between together with this one,
				// so the page now holds more than the tab does.
				if ( at.rev && answer.oldrevid && answer.oldrevid !== at.rev ) {
					at.stale = true;
				}
				at.rev = answer.newrevid || at.rev;
				return data;
			}, function ( code ) {
				if ( code === 'editconflict' || code === 'articleexists' ) {
					at.stale = true;
					code = changed;
				} else if ( !code || code === 'http' || /^(0|5\d\d)$/.test( String( code ) ) ) {
					// No answer, so the edit may be on the page or not, and the
					// page is read at once, in this write's turn, so that a write
					// waiting behind it still sends what the tab holds once the
					// answer is in. Found 2026-10-25. It was read only before the
					// next write, and the caller took the edit for one refused. A
					// preset deleted that way was put back on screen under a
					// notice saying the list was as it was, while the page had
					// lost it, and the next reload took it away again.
					at.lost = edit.text;
					return settle().then( function ( own ) {
						if ( !own ) {
							return $.Deferred().reject( at.stale ? changed : code ).promise();
						}
					}, function () {
						return $.Deferred().reject( UNANSWERED ).promise();
					} );
				}
				return $.Deferred().reject( code ).promise();
			} );
		}
		at.writing = at.writing ? at.writing.then( write, write ) : write();
		return at.writing;
	}

	function saveSettings() {
		if ( settingsUnread ) {
			return $.Deferred().reject( 'the settings page could not be read, ' +
				'so nothing is written over it' ).promise();
		}
		return writeOwnPage( settingsAt, function () {
			return JSON.stringify( settings, null, 1 );
		}, 'Batch uploader settings' );
	}

	/**
	 * Save the licence list, and put it back as it was if the page refuses.
	 *
	 * Found 2026-10-23. Adding, renaming or removing a licence in Settings,
	 * and taking a removal back, saved without asking how the save went.
	 * After a settings page that could not be read, which is never written
	 * over, every one of them changed the list on screen and saved nothing,
	 * and a refused edit was just as quiet, so the next visit brought the old
	 * list back. The same contract as savePresetsOr(), for the same reason.
	 *
	 * @param {Function} undo Put the list back the way it was
	 * @param {Function} [done] Ran when the edit really did go through
	 * @return {jQuery.Promise}
	 */
	function saveSettingsOr( undo, done ) {
		return saveSettings().then( done || function () {}, function ( code ) {
			// Kept, as savePresetsOr() keeps a preset whose save nobody can
			// confirm. The list is on screen as it is already.
			if ( code === UNANSWERED ) {
				mw.notify( 'Your licence list may not have been saved (' + code +
					'). This tab keeps it as it is, and it goes with the next ' +
					'change you save.', { type: 'warn' } );
				return;
			}
			undo();
			// The list in Settings and every licence box on the rows.
			refreshLicenseOptions();
			mw.notify( 'Your licence list could not be saved (' +
				( code || 'no answer from Commons' ) + '), so it is as it was.',
			{ type: 'error' } );
		} );
	}

	/**
	 * Write the settings page a moment after the last change.
	 *
	 * The settings panel has its own debounce, because one edit per keystroke
	 * was being posted to Commons. A setting changed from OUTSIDE that panel,
	 * which is what the row's own "Fields that come from the batch settings"
	 * toggle does, needs the same courtesy and the same silence when the page
	 * cannot be written: a display preference is not worth a red message.
	 */
	var settingsSaveTimer = null;

	function saveSettingsSoon() {
		clearTimeout( settingsSaveTimer );
		settingsSaveTimer = setTimeout( function () {
			saveSettings().then( null, function () {} );
		}, 2000 );
	}

	/**
	 * Take the published files off the list, a few seconds after they land.
	 *
	 * This used to wait until the WHOLE queue had nothing left to do, so a
	 * batch of a hundred and fifty kept every finished row on screen for the
	 * entire run and the list only emptied at the very end. Reported
	 * 2026-09-20: "once it is published it should disappear from the list on
	 * its own". It should, and the setting said it would.
	 *
	 * The few seconds are the part worth keeping from the old rule. A row that
	 * vanishes the instant it succeeds never shows that it succeeded.
	 */
	var tidyTimer = null,
		// Whether anything has actually been published since the queue was
		// last started. The end-of-batch pause used to ask the LIST, and the
		// list no longer keeps published files.
		publishedSinceStart = false,
		// Which files those were, by id, for the count in the tab title. Kept
		// apart from the list for the same reason, and emptied with the flag,
		// so that a second batch on the same page counts from nothing.
		publishedThisRun = {};

	function tidySoon() {
		if ( tidyTimer || !settings || settings.tidyPublished === false ) {
			return;
		}
		tidyTimer = setTimeout( function () {
			tidyTimer = null;
			var done = jobs.filter( function ( j ) {
				return j.state === STATES.DONE && !settingP18( j ) && !structuredHeld( j );
			} );
			if ( done.length && dialog && dialog.clearButton ) {
				logEvent( 'taking published files off the list', { files: done.length } );
				// Told that it is the sweep, so that it leaves the rows still
				// in use. Pressed by hand it takes every published file.
				dialog.clearButton.emit( 'click', true );
			}
		}, TIDY_MS );
	}

	/**
	 * Whether a published row is still being used to set P18 on Wikidata.
	 *
	 * Its nearby strip is open and one of its buttons can still be pressed, or
	 * is still writing. Those buttons come alive only once the file has been
	 * published, which is exactly when the sweep comes for the row. Found
	 * 2026-10-17. With the default settings the button lived four seconds at
	 * most, less for a file that landed while an earlier landing's sweep was
	 * already armed, and nothing else in the tool can set P18 for a file. An
	 * open strip is somebody using it. A row folded shut is not, and a
	 * published row cannot be unfolded again. Nor is a strip left open when
	 * Settings switched the lookup off, since that hides the toggle that
	 * would close it. Closing the strip, or the answer to a write, asks for
	 * the sweep again, so the row does not stay for ever.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function settingP18( job ) {
		var row = rows[ job.id ];
		return job.state === STATES.DONE && !!settings && settings.showNearby !== false &&
			!!row && !!row.expanded && !!row.$nearby &&
			row.$nearby.css( 'display' ) !== 'none' &&
			( row.nearbyButtons || [] ).some( function ( button ) {
				return !button.isDisabled() || button.getLabel() === 'Writing…';
			} );
	}

	/** Everything the settings decide about what is on screen. */
	function applySettings() {
		// Not from a settings page that could not be read, where the defaults
		// only stand in for the answer. Found 2026-10-24. One request that got
		// no answer at start-up switched the copy on, and a whole batch went
		// into the browser for somebody who had switched it off. It stays
		// unknown instead, so nothing is copied and nothing is freed.
		var wanted = settings && !settingsUnread ? settings.keepBytes !== false :
			keepBytesWanted;
		if ( wanted !== keepBytesWanted ) {
			keepBytesWanted = wanted;
			// Turning it off must actually free the disk, not merely stop
			// adding to it; turning it on must catch up with what is already
			// loaded, or the setting would only take effect for the next batch.
			jobs.forEach( function ( job ) {
				if ( !wanted && job.stored ) {
					deleteBytes( job.id );
					job.stored = false;
					saveJob( job );
				} else if ( wanted ) {
					keepBytes( job );
				}
			} );
			storageFull = false;
			updateSummary();
		}
		if ( !settings || !dialog ) {
			return;
		}
		$( document.documentElement )
			.toggleClass( 'cbu-dark', settings.theme === 'dark' )
			.toggleClass( 'cbu-light', settings.theme === 'light' );
		if ( dialog.$log ) {
			// Whether Settings is up is not asked. Found 2026-10-23. The box is
			// on that screen, so ticking it always found Settings up and hid
			// the panel, and going back to the files did not ask again. The
			// panel sits inside the queue screen, which Settings hides anyway.
			dialog.$log.toggle( !!settings.showLog && logLines.length > 0 );
			if ( settings.showLog && dialog.$logText ) {
				renderLog();
			}
		}
		Object.keys( rows ).forEach( function ( id ) {
			rows[ id ].applyVisibility();
		} );
		// A strip switched back on has to be filled, not merely shown.
		refreshCategoriesUsed();
		// And the files published LAST time can go now that we know whether
		// they should. This is the case the report was about: opening the
		// queue a second time and finding the finished work still in it. At
		// boot the settings arrive over the network, so the sweep armed by the
		// first pump gave up before it knew the answer.
		tidySoon();
	}

	/* -------------------------------------------------------------- presets */

	/*
	 * Named sets of metadata, kept on a page in the user's own space.
	 *
	 * Copying from one file to another only works once a file has been
	 * described, and the answer is thrown away when the batch ends. A preset is
	 * the same information given a name: "Museo Alejandro Otero", "Scanned book,
	 * PD-old", "Quebec streets 2026". Pick a group, pick a preset, apply.
	 *
	 * They live at User:<you>/commons-batch-uploader-presets.json, which is an
	 * ordinary JSON page only you can edit, so they follow you between machines
	 * and can be edited by hand. The queue deliberately cannot do that. It holds
	 * file contents and belongs to one browser, while this is just text.
	 */
	var presets = [],
		presetsLoaded = false,
		// The page failed to load: never write over it. Without this, one
		// failed request at start-up left `presets` empty and the first save
		// after it replaced a page of hand-built presets with that emptiness.
		// The settings page has had this guard since the same thing nearly
		// happened to it; the presets page never did, and it holds more.
		presetsUnread = false,
		// The revision read or last written, as settingsAt is for settings.
		presetsAt = { name: 'presets', page: presetPage, rev: null,
			writing: null, stale: false, lost: null };

	/*
	 * A preset gets a colour so a batch can be read at a glance. Which files
	 * carry which set of metadata, without opening a single row. Derived from
	 * the name so it is stable across sessions and needs nothing stored.
	 */
	var PRESET_COLOURS = [
		'#3366cc', '#137333', '#b45900', '#a2439a', '#0f7c8a',
		'#8a2b2b', '#5b5f0f', '#2a4b8d', '#7a3e00', '#046e63'
	];

	function presetColour( name ) {
		var hash = 0, i;
		for ( i = 0; i < String( name || '' ).length; i++ ) {
			hash = ( hash * 31 + String( name ).charCodeAt( i ) ) % 100000;
		}
		return PRESET_COLOURS[ hash % PRESET_COLOURS.length ];
	}

	function presetPage() {
		return 'User:' + mw.config.get( 'wgUserName' ) +
			'/commons-batch-uploader-presets.json';
	}

	/**
	 * Read the presets page, surviving anything that is not what we expect.
	 *
	 * @param {string} text
	 * @return {Object[]} always an array, possibly empty
	 */
	function parsePresets( text ) {
		var data;
		try {
			data = JSON.parse( text );
		} catch ( e ) {
			return [];
		}
		if ( !Array.isArray( data ) ) {
			// A hand-edited page may hold an object keyed by name.
			if ( data && typeof data === 'object' ) {
				data = Object.keys( data ).map( function ( name ) {
					return { name: name, meta: data[ name ] };
				} );
			} else {
				return [];
			}
		}
		var seenDefault = false;
		return data.filter( function ( preset ) {
			return preset && typeof preset.name === 'string' &&
				preset.meta && typeof preset.meta === 'object';
		} ).map( function ( preset ) {
			// Exactly one default, whatever the page says. A hand-edited file
			// with two of them would make "what every file starts with" depend
			// on the order they happen to be listed in.
			var isDefault = preset.isDefault === true && !seenDefault;
			seenDefault = seenDefault || isDefault;
			// The one field every reader takes for a list, made one here, in
			// memory. See categoryList(). A preset whose categories come to
			// nothing stops carrying them, as presetFromMeta() would have it,
			// rather than emptying every file it is applied to.
			if ( preset.meta.categories !== undefined ) {
				var cats = categoryList( preset.meta.categories );
				if ( cats.length ) {
					preset.meta.categories = cats;
				} else {
					delete preset.meta.categories;
				}
			}
			presetFieldTypes( preset.meta );
			return { name: preset.name, meta: preset.meta, isDefault: isDefault };
		} );
	}

	/**
	 * Give every other field a preset carries the kind of value files hold.
	 *
	 * Found 2026-10-23. Only the categories were read with care. A Location
	 * written by hand as two numbers in brackets, the way a map hands them
	 * out, was copied as it stood onto every file the preset reached, and the
	 * coordinate reader called a text method on it. The row could not be
	 * published, and while that file still waited to be sent ahead of time
	 * the queue threw before sending any file of the batch. A number or a
	 * true in any other text box, or a description list or a set of template
	 * parameters of the wrong shape, failed or was published as rubbish
	 * further on. What can be read is turned into text, so that the next
	 * save, which writes the whole list, puts it back on the page readable
	 * rather than losing it. What cannot is left out, as an empty box is.
	 *
	 * @param {Object} meta Modified in place
	 */
	function presetFieldTypes( meta ) {
		[ 'template', 'description', 'date', 'source', 'author', 'license',
			'licenseCustom', 'lang', 'location', 'extra', 'raw' ].forEach( function ( key ) {
			var value = meta[ key ];
			if ( value === undefined || typeof value === 'string' ) {
				return;
			}
			if ( key === 'location' && Array.isArray( value ) && value.length === 2 &&
				value.every( function ( half ) {
					return typeof half === 'number' || typeof half === 'string';
				} ) ) {
				meta[ key ] = value.join( ' ' );
			} else if ( typeof value === 'number' && isFinite( value ) ) {
				meta[ key ] = String( value );
			} else {
				delete meta[ key ];
			}
		} );
		if ( meta.descriptions !== undefined ) {
			var list = Array.isArray( meta.descriptions ) ?
				meta.descriptions.filter( function ( item ) {
					return !!item && typeof item === 'object' && !Array.isArray( item );
				} ) : [];
			// Left out as well when its first language is empty. Presets saved
			// that way are on users' pages, see blankFirstDescription(), and
			// the editor showed each of them with an empty Description box, so
			// they are read as carrying no description, and the next save of
			// the presets writes them without it.
			if ( list.length && !blankFirstDescription( list ) ) {
				meta.descriptions = list;
			} else {
				delete meta.descriptions;
			}
		}
		if ( meta.params !== undefined ) {
			if ( !meta.params || typeof meta.params !== 'object' ||
				Array.isArray( meta.params ) ) {
				delete meta.params;
				return;
			}
			Object.keys( meta.params ).forEach( function ( name ) {
				var value = meta.params[ name ];
				if ( typeof value === 'number' && isFinite( value ) ) {
					meta.params[ name ] = String( value );
				} else if ( typeof value !== 'string' ) {
					delete meta.params[ name ];
				}
			} );
		}
	}

	/**
	 * The preset every new file starts from.
	 *
	 * There is always one and it cannot be deleted: a file with no licence
	 * cannot be uploaded at all, so something has to say what a new file is
	 * before anyone has touched it. Making that thing an ordinary preset is
	 * what lets the same screen manage both.
	 *
	 * @return {Object|null}
	 */
	function defaultPreset() {
		var found = null;
		presets.forEach( function ( preset ) {
			if ( preset.isDefault && !found ) {
				found = preset;
			}
		} );
		return found;
	}

	/**
	 * The presets there is any point in applying to a file.
	 *
	 * Not the default one. That is what every new file already starts from,
	 * so offering to apply it is offering nothing, and a bar holding one chip
	 * marked "Default" is a panel that cannot do anything. It is managed in
	 * Settings, where it is marked, and it reaches the files by itself.
	 *
	 * @return {Object[]}
	 */
	function applicablePresets() {
		return presets.filter( function ( preset ) {
			return !preset.isDefault;
		} );
	}

	/**
	 * Move the default flag, keeping the invariant that exactly one carries it.
	 *
	 * @param {Object} preset
	 */
	function makeDefault( preset ) {
		presets.forEach( function ( other ) {
			other.isDefault = other === preset;
		} );
	}

	/**
	 * Take the fields worth reusing out of one file's metadata.
	 *
	 * Only what was actually filled in. A preset that carries empty strings
	 * would wipe the fields it does not know about when applied.
	 *
	 * @param {string} name
	 * @param {Object} meta
	 * @return {Object}
	 */
	function presetFromMeta( name, meta ) {
		var out = { name: String( name ).trim(), meta: {} };
		COPYABLE.forEach( function ( field ) {
			if ( field.preset === false ) {
				return;
			}
			var value = meta[ field.key ],
				empty = value === undefined || value === '' ||
					( Array.isArray( value ) && !value.length ) ||
					( field.key === 'descriptions' && blankFirstDescription( value ) ) ||
					( !Array.isArray( value ) && value && typeof value === 'object' &&
						!Object.keys( value ).length );
			if ( !empty ) {
				out.meta[ field.key ] = cloneValue( value );
			}
		} );
		return out;
	}

	/**
	 * Apply a preset, touching only the fields it carries.
	 *
	 * @param {Object} meta Modified in place
	 * @param {Object} preset
	 * @return {string[]} the keys that were written
	 */
	function applyPreset( meta, preset ) {
		var written = [],
			textsBefore = descriptionTexts( meta );
		Object.keys( ( preset && preset.meta ) || {} ).forEach( function ( key ) {
			var allowed = COPYABLE.some( function ( field ) {
				return field.key === key && field.preset !== false;
			} );
			if ( !allowed ) {
				return;                      // never let a hand-edited page set filename
			}
			// Presets saved before blankDescriptions() existed can still hold
			// a list with nothing in it, and they are on the users' own pages.
			// Skipped here, where every way of applying one passes, so such a
			// preset sets the language it carries and leaves the texts alone.
			// So is a list whose first language is empty, which the editor
			// saved for a while in front of languages it did not show, see
			// blankFirstDescription(). Written, it took each file's own text.
			if ( key === 'descriptions' && blankFirstDescription( preset.meta[ key ] ) ) {
				return;
			}
			meta[ key ] = cloneValue( preset.meta[ key ] );
			written.push( key );
		} );
		syncDescriptionFields( meta, written );
		if ( written.indexOf( 'description' ) !== -1 || written.indexOf( 'descriptions' ) !== -1 ) {
			carryCaptions( meta, preset.meta, textsBefore, writtenLanguages( meta, written ), false );
		}
		return written;
	}

	/**
	 * Whether a preset holding this list of descriptions writes none of them.
	 *
	 * The preset editor shows the first language in its Description box, and
	 * an empty box there means the preset carries no description. Found
	 * 2026-10-24. Emptying that box on a preset made from a file described in
	 * English and Spanish saved an empty English line in front of the Spanish
	 * one, and so did saving the fields of a file whose first box was empty.
	 * Applied, the list replaced the description of every file it reached
	 * with the Spanish alone, which the editor had never shown, and each file
	 * then counted as described. A list with nothing in its first language
	 * carries nothing in any, as a list with nothing in it at all never did,
	 * see blankDescriptions(). The rows and the copy panel keep asking that
	 * one, since a file holds the languages it shows.
	 *
	 * @param {*} value
	 * @return {boolean}
	 */
	function blankFirstDescription( value ) {
		return Array.isArray( value ) &&
			!String( ( value[ 0 ] && value[ 0 ].text ) || '' ).trim();
	}

	/**
	 * Apply a preset to some files, with a way back.
	 *
	 * Shared by the Apply button and by dropping a preset onto a row, so the
	 * two cannot drift apart, and so dragging one onto three hundred files is
	 * as undoable as pressing the button was.
	 *
	 * @param {Object} preset
	 * @param {Object[]} targets
	 * @return {number} how many files were written
	 */
	function applyPresetTo( preset, targets ) {
		if ( !preset || !targets.length ) {
			return 0;
		}
		// The snapshot has to cover what applying WRITES, not only what the
		// preset carries. applyPreset runs syncDescriptionFields, so a preset
		// holding `description` also rewrites `descriptions`, and
		// descriptionList() prefers that list. Undoing only the key the preset
		// named put the old text back where nothing reads it and published the
		// preset's text anyway.
		var keys = Object.keys( preset.meta );
		if ( keys.indexOf( 'description' ) !== -1 ||
			keys.indexOf( 'descriptions' ) !== -1 ||
			keys.indexOf( 'lang' ) !== -1 ) {
			// And the captions, which follow them, see carryCaptions().
			[ 'description', 'descriptions', 'lang', 'captions' ].forEach( function ( key ) {
				if ( keys.indexOf( key ) === -1 ) {
					keys.push( key );
				}
			} );
		}
		var written = [],
			previous = targets.map( function ( job ) {
				var before = {};
				keys.forEach( function ( key ) {
					before[ key ] = cloneValue( job.meta[ key ] );
				} );
				return { job: job, meta: before, presetName: job.presetName };
			} );
		targets.forEach( function ( job ) {
			written = applyPreset( job.meta, preset );
			job.presetName = preset.name;
			job.editedAt = Date.now();
			syncExifCoords( job );
			saveJob( job );
			if ( rows[ job.id ] ) {
				rows[ job.id ].rebuildForm();
				// refreshStatus re-reads the metadata and rewrites the notes,
				// so a row stops saying "Needs a description" the moment the
				// preset supplies one. It also refreshes the preset chip, which
				// lives in the row header rather than in the form.
				rows[ job.id ].refreshStatus();
			}
		} );
		var undoApply = new OO.ui.ButtonWidget( { label: 'Undo', framed: false } );
		undoApply.on( 'click', function () {
			previous.forEach( function ( snapshot ) {
				Object.keys( snapshot.meta ).forEach( function ( key ) {
					if ( snapshot.meta[ key ] === undefined ) {
						delete snapshot.job.meta[ key ];
					} else {
						snapshot.job.meta[ key ] = cloneValue( snapshot.meta[ key ] );
					}
				} );
				snapshot.job.presetName = snapshot.presetName;
				syncExifCoords( snapshot.job );
				saveJob( snapshot.job );
				if ( rows[ snapshot.job.id ] ) {
					rows[ snapshot.job.id ].rebuildForm();
					rows[ snapshot.job.id ].refreshStatus();
				}
			} );
			checkTemplates( targets );
			refreshCategoriesUsed();
			updateSummary();
			mw.notify( 'Put back as they were.' );
		} );
		mw.notify( $( '<span>' ).append( document.createTextNode(
			'Applied ' + preset.name + ' (' + plural( written.length, 'field' ) +
			') to ' + plural( targets.length, 'file' ) + '. ' ),
		undoApply.$element ) );
		// The template, the licence and the languages it carries, for the
		// rows nobody has opened, which is most of them. A preset written by
		// hand can carry a language no box ever asked Commons about, and the
		// files it lands on are held only once the wiki has answered. See
		// CopyPanel.prototype.run.
		checkTemplates( targets );
		updateSummary();
		// A preset carries categories, and rebuildForm writes them straight
		// into the widget, so nothing here goes through onChange either.
		refreshCategoriesUsed();
		pump();
		return targets.length;
	}

	/** The preset of that name, or null. */
	function presetNamed( name ) {
		var found = null;
		presets.forEach( function ( preset ) {
			if ( preset.name === name && !found ) {
				found = preset;
			}
		} );
		return found;
	}

	function loadPresets() {
		if ( presetsLoaded ) {
			return $.Deferred().resolve( presets ).promise();
		}
		return api.get( {
			action: 'query', prop: 'revisions', titles: presetPage(),
			rvprop: 'content|ids', rvslots: 'main', formatversion: 2
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
				text = page.missing ? '[]' :
					page.revisions[ 0 ].slots.main.content;
			presets = parsePresets( text );
			presetsAt.rev = page.missing ? 0 : page.revisions[ 0 ].revid;
			presetsLoaded = true;
			return ensureDefault();
		}, function () {
			presetsLoaded = true;            // do not hammer the API on failure
			presetsUnread = true;            // and never write over what we could not read
			return [];
		} );
	}

	/**
	 * Guarantee the one preset that must exist.
	 *
	 * On the first run, and for everyone whose batch defaults lived in the
	 * settings page before these were the same thing, this turns those
	 * defaults into an ordinary preset, flagged, so the two ideas become one
	 * without anyone losing what they had set.
	 *
	 * In memory only. Found 2026-10-23. It was saved as well, so merely
	 * opening the workspace wrote the presets page, on the first visit and
	 * again after any hand edit that left no preset marked as the default,
	 * which a page keyed by name cannot even say. The page came back
	 * rewritten as a list, without whatever could not be read in it, and
	 * nobody had pressed anything. The licence list waits for a real change
	 * before it is written, and so does this. The next preset the user
	 * saves writes it with the rest, and until then it is made again on
	 * every visit, from the old batch settings when there are any.
	 *
	 * @return {Object[]} the presets
	 */
	function ensureDefault() {
		if ( defaultPreset() ) {
			return presets;
		}
		var carried = ( settings && settings.batch ) || defaults,
			preset = presetFromMeta( 'Default', carried );
		// Not the language when it is only the guess made from the interface.
		// Kept in the preset, the guess outlived every later answer, the
		// Settings box and the correction settleDefaultLanguage() makes, both
		// of which write defaults.lang, which a new file reads only when its
		// preset says nothing about the language. Found 2026-10-16. A language
		// somebody chose, in Settings or in the old batch panel, is carried.
		if ( carried === defaults && !( settings && settings.lang ) ) {
			delete preset.meta.lang;
		}
		// presetFromMeta keeps only what is filled in, and a default that
		// carries no licence would leave every new file unuploadable.
		var usable = usableLicense( carried );
		preset.meta.license = usable.license;
		if ( usable.licenseCustom ) {
			preset.meta.licenseCustom = usable.licenseCustom;
		}
		preset.isDefault = true;
		presets.unshift( preset );
		return presets;
	}

	/**
	 * Make the Default preset start descriptions in this language, or in none.
	 *
	 * The Settings box for the language a description starts in wrote only
	 * defaults.lang, which a new file reads when its preset says nothing about
	 * the language, and the Default preset always said something. It was made
	 * on the first visit carrying the interface language, so for anyone who
	 * had opened the tool once the box did nothing, and its help text, that an
	 * empty box follows the interface, was not true either. Found 2026-10-16.
	 * What a new file starts with is still the Default preset alone. The box
	 * is a second way to that preset's language, and shows what it says.
	 *
	 * Empty takes the language out of the preset, so that defaults.lang, the
	 * interface language as settleDefaultLanguage() corrected it, decides.
	 *
	 * @param {string} code
	 * @return {Function|null} what puts the preset back as it was, or null
	 *  when nothing changed or there is no preset that may be written
	 */
	/**
	 * The language a new file takes from a preset.
	 *
	 * A preset carrying a description names its language there, and applying
	 * the preset reads that one first, so it wins over the preset's lang.
	 * Found in review on 2026-10-17. Settings read only the lang, and showed
	 * one language while new files started in another.
	 *
	 * @param {Object|null} preset
	 * @return {string} a code, or '' when the preset leaves it open
	 */
	function presetLanguage( preset ) {
		var meta = ( preset && preset.meta ) || {};
		if ( Array.isArray( meta.descriptions ) && !blankDescriptions( meta.descriptions ) ) {
			return String( meta.descriptions[ 0 ].lang || '' ).trim().toLowerCase() ||
				meta.lang || '';
		}
		return meta.lang || '';
	}

	function setDefaultLanguage( code ) {
		var preset = defaultPreset();
		if ( !preset || presetsUnread ) {
			return null;
		}
		var meta = preset.meta,
			had = meta.lang,
			list = cloneValue( meta.descriptions );
		if ( presetLanguage( preset ) === ( code || '' ) && ( had || '' ) === ( code || '' ) ) {
			return null;
		}
		if ( code ) {
			meta.lang = code;
			// A preset carrying a description names its language there as
			// well, and applying the preset reads that one first.
			syncDescriptionFields( meta, [ 'lang' ] );
		} else {
			delete meta.lang;
			// A description the preset carries keeps naming the old language,
			// and new files take that one first. Emptying the box left them in
			// it while the box and its notice said the interface language.
			// Found in review on 2026-10-17. It follows what empty stands for.
			if ( Array.isArray( meta.descriptions ) && !blankDescriptions( meta.descriptions ) ) {
				meta.descriptions[ 0 ] = { lang: String( defaults.lang || 'en' ).toLowerCase(),
					text: meta.descriptions[ 0 ].text };
			}
		}
		return function () {
			if ( had === undefined ) {
				delete meta.lang;
			} else {
				meta.lang = had;
			}
			if ( list === undefined ) {
				delete meta.descriptions;
			} else {
				meta.descriptions = list;
			}
		};
	}

	/**
	 * Save the list, and put it back as it was if the page refuses the edit.
	 *
	 * Every button that changes the presets writes the array first, because
	 * the panel is drawn from it, and then saves. When the save failed nothing
	 * said so and nothing undid it: the preset was gone from the screen and
	 * still on the page, so it came back at the next reload, and a default
	 * moved in one tab was the old one again the next morning. The edit is the
	 * thing that counts, so what the screen shows follows it.
	 *
	 * @param {Function} undo Put the list back the way it was
	 * @param {Function} [done] Ran when the edit really did go through
	 * @return {jQuery.Promise}
	 */
	function savePresetsOr( undo, done ) {
		return savePresets().then( done || function () {}, function ( code ) {
			// A change nobody could confirm may be on the page, see
			// UNANSWERED. Found 2026-10-25. Taken back and called refused, a
			// change Commons had saved was gone from the screen and still on
			// the page. So such a change is kept and drawn, and said to be
			// unsure rather than refused.
			var unknown = code === UNANSWERED;
			if ( !unknown ) {
				undo();
			}
			if ( dialog && dialog.refreshPresetPanels ) {
				dialog.refreshPresetPanels();
			}
			mw.notify( unknown ? 'Your presets may not have been saved (' + code +
				'). This tab keeps them as they are, and they go with the next ' +
				'change you save.' : 'Your presets could not be saved (' +
				( code || 'no answer from Commons' ) + '), so the list is as ' +
				'it was.', { type: unknown ? 'warn' : 'error' } );
		} );
	}

	function savePresets() {
		if ( presetsUnread ) {
			return $.Deferred().reject( 'the presets page could not be read, ' +
				'so nothing is written over it' ).promise();
		}
		return writeOwnPage( presetsAt, function () {
			return JSON.stringify( presets, null, 1 );
		}, 'Batch uploader presets' );
	}

	/* ---------------------------------------------------------- batch setup */

	/*
	 * Source, author, licence and the template are almost always one answer for
	 * a whole batch, and asking them again in every row is what made the form
	 * long enough to hide the two fields that really do change per file.
	 * They are set once here, inherited by every file added afterwards, and can
	 * be pushed onto the files already listed.
	 */
	var defaults = {
		template: 'Information',
		source: '{{own}}',
		author: '',
		license: 'self|cc-by-sa-4.0',
		licenseCustom: '',
		lang: 'en'
	};

	/**
	 * A licence choice that can actually be published.
	 *
	 * CUSTOM_LICENSE is a marker meaning "the box below says which one", so with
	 * an empty box it is not a licence at all. Inherited as a default it makes
	 * every new file unuploadable, silently, because eligible() refuses a file
	 * with no licence. It must never be stored or copied as a default.
	 *
	 * @param {Object} source Anything holding license/licenseCustom
	 * @return {Object} { license, licenseCustom }
	 */
	function usableLicense( source ) {
		var license = ( source && source.license ) || 'self|cc-by-sa-4.0',
			custom = String( ( source && source.licenseCustom ) || '' ).trim();
		if ( license === CUSTOM_LICENSE && !custom ) {
			return { license: 'self|cc-by-sa-4.0', licenseCustom: '' };
		}
		return { license: license, licenseCustom: custom };
	}

	function applyDefaults( meta ) {
		var preset = defaultPreset();
		if ( preset ) {
			applyPreset( meta, preset );
		}
		// Whatever the preset says or leaves out, a new file has to be
		// uploadable: no licence at all means the queue silently refuses it,
		// and an empty template means no description block is written.
		var usable = usableLicense( {
			license: meta.license, licenseCustom: meta.licenseCustom
		} );
		meta.license = usable.license;
		meta.licenseCustom = usable.licenseCustom;
		if ( !meta.template ) {
			meta.template = defaults.template;
		}
		if ( !meta.lang ) {
			meta.lang = defaults.lang;
		}
		if ( meta.source === undefined || meta.source === '' ) {
			meta.source = defaults.source;
		}
		if ( meta.author === undefined || meta.author === '' ) {
			meta.author = defaults.author;
		}
		return meta;
	}

	/* --------------------------------------------------------------- rows */

	/*
	 * Whether the ticks are being changed by the tool rather than by a hand.
	 *
	 * Unticking a file takes back the request to publish it, which is right
	 * for a hand on the box. Found 2026-10-23. The tool unticks rows as well,
	 * and each of those went through the same handler. The problem filter
	 * unticks every row it hides, switching it resets the box above the list,
	 * and the naming remedy in the bar unticks every file outside its cause.
	 * With the queue waiting and twenty-seven ticked files still to publish
	 * one after another, opening the filter to look at the two that could not
	 * go withdrew the other twenty-seven, and nothing said so.
	 */
	var tickedByTool = false;

	/**
	 * Change ticks as the tool, see tickedByTool.
	 *
	 * The old value is put back rather than false, because unticking a row
	 * redraws, a redraw can filter the list again, and that inner change must
	 * not end the outer one half way through its rows.
	 *
	 * @param {Function} change
	 */
	function asTool( change ) {
		var was = tickedByTool;
		tickedByTool = true;
		try {
			change();
		} finally {
			tickedByTool = was;
		}
	}

	/*
	 * How many loops over the rows are changing ticks right now, and whether
	 * a tick inside one of them asked for the summary to be drawn again.
	 *
	 * Every tick draws the summary, and drawing it reads the whole list
	 * several times over. Found 2026-10-23. The box above the list, a
	 * shift-click, the naming remedy in the bar and the filter unticking the
	 * rows it hides each changed one row at a time, so ticking a thousand
	 * files drew the summary a thousand times and the page stood still for
	 * seconds. A loop draws it once, after its last row.
	 */
	var ticksHeld = 0,
		summaryOwed = false;

	/**
	 * Change the ticks of many rows, and draw the summary once afterwards.
	 *
	 * Drawn before this returns rather than on a timer, since what runs next
	 * may read it. The naming remedy in the bar opens the naming panel
	 * straight after its ticks, and the count above the list and the naming
	 * button have to agree with them by then. A loop inside another draws
	 * nothing of its own, and a change that throws still has what it changed
	 * drawn. A single box ticked by hand draws at once, as it always did.
	 *
	 * @param {Function} change
	 */
	function ticksAtOnce( change ) {
		ticksHeld++;
		try {
			change();
		} finally {
			ticksHeld--;
			if ( !ticksHeld && summaryOwed ) {
				summaryOwed = false;
				updateSummary();
			}
		}
	}

	/**
	 * Untick these files as the tool, with the summary drawn once.
	 *
	 * As the tool, so that a file Publish was asked for is still asked for,
	 * see tickedByTool.
	 *
	 * @param {Object[]} list
	 */
	function releaseTicks( list ) {
		ticksAtOnce( function () {
			asTool( function () {
				list.forEach( function ( job ) {
					if ( rows[ job.id ] ) {
						rows[ job.id ].check.setSelected( false );
					}
				} );
			} );
		} );
	}

	/**
	 * Fold every open row.
	 *
	 * Asked for on 31 October 2026, for beside the bin above the list. Naming
	 * a set from one pattern is easier with the rows closed, and they could
	 * only be folded one at a time.
	 */
	function collapseAll() {
		jobs.forEach( function ( job ) {
			if ( rows[ job.id ] && rows[ job.id ].expanded ) {
				rows[ job.id ].setExpanded( false );
			}
		} );
		refreshCollapseAll();
	}

	/**
	 * Let the help of a field be read by pointing at its icon too.
	 *
	 * OOUI opens it only on a click, and titles the icon "Help". It puts that
	 * title on the button inside .oo-ui-fieldLayout-help, which is where the
	 * text goes instead.
	 *
	 * @param {OO.ui.FieldLayout} field
	 * @param {string} text The field's help
	 * @return {OO.ui.FieldLayout} The field
	 */
	function helpOnHover( field, text ) {
		field.$element.find( '.oo-ui-fieldLayout-help .oo-ui-buttonElement-button' )
			.attr( 'title', text );
		return field;
	}

	/** The button that folds every row, shown only while one is open. */
	function refreshCollapseAll() {
		if ( !dialog || !dialog.headCollapseAll ) {
			return;
		}
		dialog.headCollapseAll.toggle( jobs.some( function ( job ) {
			return !!rows[ job.id ] && !!rows[ job.id ].expanded;
		} ) );
	}

	/*
	 * When a hand last ticked or unticked a file, as against the tool, see
	 * tickedByTool. It is what tells the second click of a double-click on
	 * Pause from a press of its own, see the Publish button.
	 */
	var handTickedAt = 0;

	/**
	 * One file in the batch. The metadata form is built on first expansion:
	 * a 300-file batch would otherwise mean building 2000 widgets up front,
	 * and most of those files get their metadata from "copy to selected"
	 * rather than from individual typing.
	 *
	 * @class
	 * @param {Object} job
	 */
	function Row( job ) {
		var row = this;
		this.job = job;
		this.built = false;

		this.check = new OO.ui.CheckboxInputWidget( { selected: false } );
		this.check.on( 'change', function () {
			if ( !tickedByTool ) {
				handTickedAt = Date.now();
			}
			// Unticking a file takes back the request to publish it. Pressing
			// "Publish the ticked files" straight after copying a description
			// down leaves the whole group waiting out its settle window, and
			// noticing a mistake in that moment and unticking the file is the
			// clearest way there is of saying no. Without this the file went
			// up a few seconds later anyway. Only a hand says it, see
			// tickedByTool. It reaches an attempt under way too, which took
			// the request off the file and gives it back for a retry, see
			// askedNow.
			if ( !row.check.isSelected() && !tickedByTool ) {
				delete askedNow[ row.job.id ];
				if ( row.job.publishNow ) {
					row.job.publishNow = false;
					saveJob( row.job );
				}
			}
			// Once for a whole loop of ticks, see ticksAtOnce().
			if ( ticksHeld ) {
				summaryOwed = true;
			} else {
				updateSummary();             // the toolbar depends on the selection
			}
		} );
		// Shift-click ticks everything between the last click and this one.
		this.check.$input.on( 'click', function ( e ) {
			var index = jobs.indexOf( row.job );
			if ( e.shiftKey && lastTicked !== null && lastTicked !== index ) {
				var from = Math.min( lastTicked, index ),
					to = Math.max( lastTicked, index ),
					// isSelected() is safe to ask here even though OOUI syncs
					// its own flag from a setTimeout that has not run yet. It
					// re-reads the input before answering. Checked against the
					// deployed OOUI on 2026-08-27.
					state = row.check.isSelected();
				ticksAtOnce( function () {
					jobs.slice( from, to + 1 ).forEach( function ( j ) {
						// Only the rows on screen. Found 2026-10-23. With the
						// filter showing three rows, a shift-click from the first
						// to the last ticked the hundred and fifteen hidden between
						// them too, and the next Publish, rename or bin took them
						// all. A hidden row is never ticked, which is why the
						// filter unticks the rows it hides.
						if ( rows[ j.id ] && shownByFilter( j ) ) {
							rows[ j.id ].check.setSelected( state );
						}
					} );
				} );
				// A shift-click across a list also selects the text in it,
				// which looks like something went wrong.
				if ( window.getSelection ) {
					window.getSelection().removeAllRanges();
				}
			}
			lastTicked = index;
		} );
		this.title = new OO.ui.LabelWidget( { label: job.name } );
		this.title.$element.css( 'font-weight', 'bold' );
		this.status = new OO.ui.LabelWidget( { label: '' } );
		this.status.$element.addClass( 'cbu-state' );
		this.$notes = $( '<div>' ).addClass( 'cbu-notes' ).hide();
		this.progress = new OO.ui.ProgressBarWidget( { progress: 0 } );
		this.progress.$element.css( { width: '10em', display: 'none' } );

		this.toggle = new OO.ui.ButtonWidget( {
			icon: 'edit',
			framed: false,
			title: 'Show this file\'s metadata'
		} );
		this.toggle.on( 'click', function () {
			row.setExpanded( !row.expanded );
			// A published row shows this button only while its form is open,
			// see refreshStatus, so the press has folded it for good and the
			// redraw takes the button away. Like closing its nearby list, that
			// tells the sweep the row is no longer in use. See settingP18().
			if ( row.job.state === STATES.DONE ) {
				row.refreshStatus();
				tidySoon();
			}
		} );

		// Sitting between "edit" and "remove" because that is where the eye
		// already is once a row has been described: fill this one in, push it
		// down the rest of the shoot, move on.
		//
		// Two glyphs, because one cannot say it. A bare down arrow reads as
		// "move" or "download"; the sheets say copy and the arrow says where
		// to. The tooltip then says it in words, with the number of files it
		// would actually touch, counted when the pointer arrives rather than
		// when the row was drawn. The arrow itself comes off when there is
		// nothing below to point at: see refreshCopyDown.
		this.copyDown = new OO.ui.ButtonWidget( {
			icon: 'copy',
			label: '↓',
			framed: false,
			classes: [ 'cbu-copy-down' ],
			title: 'Copy metadata from this file down to the files below it'
		} );
		this.copyDown.on( 'click', function () {
			copyDownFrom( row.job );
		} );
		this.copyDown.$element.on( 'mouseenter focusin', function () {
			// The files the panel would write to, which leaves out the rows
			// the filter is hiding, so the tooltip and the panel agree.
			row.refreshCopyDown( copyDownTargets( jobs, row.job )
				.filter( shownByFilter ).length );
		} );
		this.refreshCopyDown();

		// The same rescue, offered in the row that is complaining. Reading
		// "select this file again" and having to hunt for the control that does
		// it is the part that made the message useless.
		this.locate = new OO.ui.ButtonWidget( {
			icon: 'search',
			framed: false,
			flags: [ 'progressive' ],
			title: 'Find this file, and every other one still waiting, in a folder'
		} );
		this.locate.toggle( false );
		this.locate.on( 'click', findFilesInFolder );

		this.remove = new OO.ui.ButtonWidget( {
			icon: 'trash', framed: false, flags: [ 'destructive' ], title: 'Remove from the queue'
		} );
		this.remove.on( 'click', function () {
			row.removeJob();
		} );

		// Both buttons below ask for this file by name, and a file that cannot
		// go yet is not asked for. Saying nothing then would look like a
		// button that does nothing, so this says so, the way "Publish the
		// ticked files" does. The row is marked by markHeldBack already.
		function notReadyYet() {
			mw.notify( 'This file cannot go yet, and the reason is on its row. ' +
				( paused ? 'Once that is put right it goes when you press Publish.' :
					'Once that is put right it goes with the rest of the queue.' ),
			{ type: 'warn' } );
		}

		this.retry = new OO.ui.ButtonWidget( { label: 'Retry', framed: false } );
		this.retry.setTitle( 'Try this one again now, without starting the rest' );
		this.retry.on( 'click', function () {
			sendAgain( job );
			if ( !job.publishNow ) {
				notReadyYet();
			}
			pump();
		} );

		this.saveCaptions = new OO.ui.ButtonWidget( {
			label: 'Save the captions', framed: false
		} );
		this.saveCaptions.on( 'click', function () {
			askForCaptions( job );
		} );

		this.force = new OO.ui.ButtonWidget( {
			label: 'Publish anyway', flags: [ 'progressive' ],
			title: 'Commons asked before publishing this one. Pressing this ' +
				'says yes and sends it now, without starting the rest of the queue.'
		} );
		this.force.on( 'click', function () {
			publishAnyway( job );
			// A publish already out has the answer and needs no asking.
			if ( !job.publishNow && !publishInFlight( job ) ) {
				notReadyYet();
			}
			pump();
		} );

		// A batch is described from the thumbnails, not from the file names.
		// The bytes are already in memory, so this costs one object URL and no
		// request at all, the file does not need to be on the server yet.
		this.$thumb = $( '<img>' ).addClass( 'cbu-thumb' ).hide();
		// Bound once, here, so that every picture the row is given later is
		// watched by the same handler and never by a second one. See
		// dropThumb().
		this.$thumb.on( 'error', function () {
			row.dropThumb();
		} );

		// The controls sit in a column of their own on the right, so their
		// position is the same in every row instead of being a function of how
		// long the file name happens to be. Clicking down a list of three
		// hundred rows, that is the difference between aiming and not aiming.
		this.$actions = $( '<div>' ).addClass( 'cbu-actions-col' ).append(
			this.check.$element, this.toggle.$element, this.copyDown.$element,
			this.locate.$element, this.retry.$element, this.saveCaptions.$element,
			this.force.$element, this.remove.$element
		);
		// The tag says which preset this file carries, and pressing it is how
		// you give it one. Reported 2026-09-20: a preset was applied either by
		// dragging a chip onto the row, which is a long drag past three
		// hundred files with the list scrolling under the pointer, or by
		// ticking the file first and pressing the chip, which is three steps
		// for one file. Reading which preset a file has and changing it are
		// the same question, so they are the same control.
		this.$presetTag = $( '<button>' ).attr( 'type', 'button' )
			.addClass( 'cbu-preset-tag' )
			.on( 'click', function ( event ) {
				event.preventDefault();
				if ( dialog && dialog.pickPresetFor ) {
					dialog.pickPresetFor( row );
				}
			} );
		this.$head = $( '<div>' ).addClass( 'cbu-head-row' ).append(
			this.$thumb,
			$( '<div>' ).addClass( 'cbu-head-main' ).append(
				this.title.$element, this.$presetTag, this.status.$element,
				this.progress.$element
			),
			this.$actions
		);
		this.head = { $element: this.$head };
		this.$head.after( this.$notes );
		this.bindThumb();
		this.body = new OO.ui.PanelLayout( { expanded: false, padded: true } );
		this.body.$element.hide();

		this.panel = new OO.ui.PanelLayout( {
			expanded: false, framed: true, padded: true,
			classes: [ 'cbu-row' ]
		} );
		this.panel.$element.append( this.$head, this.$notes, this.body.$element );
		this.acceptPresetDrops();
		this.refreshStatus();
	}

	/**
	 * Take a preset dragged from the manager.
	 *
	 * Dropping on a file that is part of a selection applies it to the whole
	 * selection, the convention everywhere else that drag and selection meet,
	 * and dropping on a file outside the selection means that file alone, which
	 * is what pointing at one thing has always meant.
	 */
	Row.prototype.acceptPresetDrops = function () {
		var row = this,
			element = this.panel.$element[ 0 ];

		function carriesPreset( event ) {
			return !!event.dataTransfer && Array.prototype.indexOf.call(
				event.dataTransfer.types || [], PRESET_MIME ) !== -1;
		}

		element.addEventListener( 'dragover', function ( event ) {
			if ( !carriesPreset( event ) ) {
				return;
			}
			// Claimed even for a published file, which cannot take it. A text
			// box accepts a drop by itself, so leaving the event alone typed
			// the preset's name into whatever field the pointer was over.
			event.preventDefault();
			event.stopPropagation();
			var refuses = !metaWritable( row.job );
			event.dataTransfer.dropEffect = refuses ? 'none' : 'copy';
			row.panel.$element.toggleClass( 'cbu-drop-onto', !refuses );
		} );
		element.addEventListener( 'dragleave', function ( event ) {
			// dragleave fires for every child the pointer crosses, which made
			// the target outline blink all the way down the row.
			if ( event.relatedTarget && element.contains( event.relatedTarget ) ) {
				return;
			}
			row.panel.$element.removeClass( 'cbu-drop-onto' );
		} );
		element.addEventListener( 'drop', function ( event ) {
			if ( !carriesPreset( event ) ) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			row.panel.$element.removeClass( 'cbu-drop-onto' );
			if ( !metaWritable( row.job ) ) {
				mw.notify( 'That file is already published, so its description ' +
					'is not rewritten here.', { type: 'warn' } );
				return;
			}
			var preset = presetNamed( event.dataTransfer.getData( PRESET_MIME ) );
			if ( !preset ) {
				return;
			}
			var picked = selectedJobs(),
				targets = row.isSelected() && picked.length > 1 ?
					picked.filter( metaWritable ) : [ row.job ];
			applyPresetTo( preset, targets );
		} );
	};

	/** Show the local file as a thumbnail, once its bytes are bound. */
	Row.prototype.bindThumb = function () {
		var file = blobs[ this.job.id ];
		if ( this.objectUrl || !file || !/^image\//.test( file.type ) ) {
			return;
		}
		this.objectUrl = URL.createObjectURL( file );
		// Bytes taken again are a picture of their own, and may draw where
		// the last ones did not. See dropThumb().
		this.thumbFailed = false;
		this.$thumb.attr( 'src', this.objectUrl ).show();
		if ( this.$big ) {
			this.$big.attr( 'src', this.objectUrl ).show();
		}
		if ( this.$imageCol ) {
			this.$imageCol.removeClass( 'cbu-no-image' );
		}
	};

	/**
	 * Take the picture off the row when the browser cannot draw it.
	 *
	 * Found 2026-10-23. Commons takes TIFF scans and maps, and Chrome and
	 * Firefox give a .tif the type image/tiff and then cannot draw it, so
	 * such a row showed the broken-image sign, and its open form kept a
	 * column for a picture that never came. Safari draws them, which is why
	 * the browser failing decides and the type does not. The address is
	 * kept, so bindThumb() does not make another one on every refresh only
	 * for it to fail again, and the flag is what a form built after this
	 * reads to leave the column out.
	 */
	Row.prototype.dropThumb = function () {
		this.thumbFailed = true;
		this.$thumb.hide();
		if ( this.$big ) {
			this.$big.hide();
		}
		if ( this.$imageCol ) {
			this.$imageCol.addClass( 'cbu-no-image' );
		}
	};

	// A removal takes with it the description, the categories, the name and the
	// EXIF decisions for that file, from an icon sitting beside another icon, in
	// a list clicked down hundreds of times. It is deferred so it can be undone,
	// and NOT confirmed with a dialog, which is unusable at three hundred files.
	var UNDO_MS = 12000;

	/*
	 * Removals waiting to be undone, by job id.
	 *
	 * Without this register the notifications were independent and each held
	 * its own captured job: a stale Undo could put a file back that had since
	 * been removed again, list the same photograph twice, or let an expired
	 * timer delete the record of a row that was back on screen.
	 */
	var pendingUndo = {};

	function restoreRemoved( id ) {
		var entry = pendingUndo[ id ];
		if ( !entry ) {
			return false;                    // already back, or already gone
		}
		delete pendingUndo[ id ];
		var job = entry.job;
		// Clearing `cancelled` is what lets this file be worked on again, and
		// it is also the only thing standing between a transport that is STILL
		// RUNNING and the row it belonged to. Binning the row aborts that
		// transport, but an abort is not instant, and an Undo pressed inside
		// that window used to hand a live chain a job that no longer called
		// itself cancelled. If anything is still registered for this id, it is
		// asked to stop again before the flag goes.
		if ( aborters[ job.id ] ) {
			try {
				aborters[ job.id ]();
			} catch ( e ) {}
			delete aborters[ job.id ];
		}
		job.cancelled = false;
		if ( entry.file ) {
			blobs[ job.id ] = entry.file;
			ensureExif( [ job ] );
		}
		// It was taken out mid-flight, and nothing is carrying it any more. Put
		// it back at its last real checkpoint instead of restoring a row that
		// says "Uploading" for ever.
		if ( job.state === STATES.UPLOADING || job.state === STATES.PUBLISHING ) {
			job.state = fullyStashed( job ) ? STATES.STASHED : STATES.NEW;
		}
		var at = Math.min( entry.index, jobs.length );
		// Where its position puts it, since that is where a reload puts it.
		// The index is where it stood when it was removed, and a row taken
		// out above it since then moves that place down the list.
		if ( job.position ) {
			at = jobs.length;
			jobs.some( function ( other, i ) {
				if ( other.position > job.position ) {
					at = i;
					return true;
				}
				return false;
			} );
		}
		jobs.splice( at, 0, job );
		// Every row below it has moved down one, and a shift-click counts
		// from the position of the last click. Found 2026-10-24. A file put
		// back above the last ticked row left that position one row too
		// high, and the next shift-click ticked a file nobody had included.
		lastTicked = null;
		// And putting one back can make a pair, or break one. Found
		// 2026-10-23. A file binned, another renamed to its name while it was
		// gone, and Undo listed the two under one name with neither held back,
		// so both would go and Commons would stop the second over the name
		// the first had just taken. A file that came back still carried the
		// flag of a pair whose other half had been renamed away meanwhile.
		// Before its row is drawn and the queue looks at it.
		if ( !restoringMany ) {
			markNameClashes( jobs );
		}
		// The record went out of the database when it was removed, and so did
		// its bytes. Putting the row back has to put both back, or the file
		// survives this session and asks to be picked again after a reload.
		//
		// The flag goes before the record is written, since the database keeps
		// the job as it is at that call. Found 2026-10-23. Written first, the
		// record went on claiming the copy the removal had deleted, and a
		// reload before the copy was made again, or with no room for it, said
		// the browser had dropped its copy of this file, which it had not.
		job.stored = false;
		saveJob( job );
		keepBytes( job );
		if ( dialog ) {
			appendRow( job, at );
		}
		if ( !restoringMany ) {
			updateSummary();
			pump();                          // a running queue must pick it up
		}
		return true;
	}

	/*
	 * Whether restoreAllRemoved() or addFiles() is putting files back, so that
	 * each of them leaves the name check, the summary and the queue to it.
	 */
	var restoringMany = false;

	/**
	 * Put back every file of one removal, and look at the list once.
	 *
	 * Found 2026-10-24. Undo put the files back one at a time, and each of
	 * them checked every name in the list, drew the summary and woke the
	 * queue, which drew it again. After the bin above the list had taken a
	 * thousand files, one press of Undo drew the summary two thousand times,
	 * over a list growing back from one, and the page stood still for
	 * seconds before the first row came back. Each file is still put back
	 * where it stood and drawn there, one after the other.
	 *
	 * @param {string[]} ids
	 * @return {number} how many came back
	 */
	function restoreAllRemoved( ids ) {
		var back = 0;
		restoringMany = true;
		try {
			ids.forEach( function ( id ) {
				if ( restoreRemoved( id ) ) {
					back++;
				}
			} );
		} finally {
			restoringMany = false;
			// Once they are all back, so that a pair the removal took away
			// together is seen whole, and before the summary counts what is
			// held. What came back is drawn even if a later one threw.
			if ( back ) {
				markNameClashes( jobs );
				updateSummary();
				pump();                      // a running queue must pick them up
			}
		}
		return back;
	}

	/**
	 * Whether emptying the whole list empties the log too.
	 *
	 * Only a log that is on screen, since a hidden one is still what a report
	 * sends. And only when nothing the bin leaves in the list is still at
	 * work, a publish Commons has not answered or captions not yet written,
	 * whose next lines would land in a record without their beginning, the
	 * part a report about them needs. Found in review on 2026-11-11.
	 *
	 * @return {boolean}
	 */
	function logGoesWithList() {
		return !!( settings && settings.showLog ) && !jobs.some( function ( job ) {
			return beyondRecall( job ) || structuredHeld( job );
		} );
	}

	/**
	 * Take files out of the list, and offer one Undo for the lot.
	 *
	 * @param {Object[]} doomed Jobs to remove
	 * @param {string} label What the notification says was removed
	 * @param {boolean} [withLog] Empty the log too, as emptying the whole list
	 *  does, so that the next batch starts on a clean record, when
	 *  logGoesWithList() allows it. The same Undo brings it back.
	 */
	function removeJobs( doomed, label, withLog ) {
		if ( !doomed.length ) {
			return;
		}
		// The entries this removal makes, so that the end of its offer and its
		// Undo touch those and nothing newer. Found 2026-10-23. A file binned,
		// put back with Undo and binned again had its second offer deleted when
		// the first one ran out, and the Undo on screen answered "Too late"
		// while its description, categories and name were lost with it.
		var offered = {};
		doomed.forEach( function ( job ) {
			var index = jobs.indexOf( job );
			pendingUndo[ job.id ] = offered[ job.id ] = {
				job: job, file: blobs[ job.id ],
				index: index === -1 ? jobs.length : index
			};
			// Aborting the transfer is not enough on its own. The publish call
			// is a separate request, and the chain in processJob would happily
			// finish it for a file the user just deleted.
			job.cancelled = true;
			if ( aborters[ job.id ] ) {
				aborters[ job.id ]();
			}
			if ( rows[ job.id ] ) {
				if ( rows[ job.id ].objectUrl ) {
					URL.revokeObjectURL( rows[ job.id ].objectUrl );
				}
				// Its menus are not inside the panel. See dropMenus().
				rows[ job.id ].dropMenus();
				rows[ job.id ].panel.$element.remove();
				delete rows[ job.id ];
			}
			delete blobs[ job.id ];
		} );
		jobs = jobs.filter( function ( job ) {
			return doomed.indexOf( job ) === -1;
		} );
		// A clash is a property of a pair, so taking one of the two away
		// changes the other. Found 2026-10-23. Two rows wanting the same name
		// were both held back, the duplicate was binned, and the one left went
		// on saying another file wanted its name while Publish stepped over
		// it. After the rows are gone, so only the files still listed are
		// redrawn, and before the summary counts what is held.
		markNameClashes( jobs );
		lastTicked = null;                   // shift-click anchors on a position
		updateSummary();

		var ids = doomed.map( function ( job ) {
			return job.id;
		} );
		// Gone from the database NOW, not when the Undo offer runs out.
		// Waiting meant that reloading the page during those seconds brought
		// every removed file back, bytes deleted and all, which is the opposite
		// of what removing a file means. Undo does not need the record: it
		// holds the job and the file in memory, and putting them back is a
		// save. saveJob() refuses to write a cancelled job, so nothing still in
		// flight can resurrect it either.
		doomed.forEach( function ( job ) {
			// A binned file is not one the user is still asking to publish.
			// Undo puts the row back and pumps, and a standing request would
			// have published it on the spot, out of a waiting queue.
			job.publishNow = false;
			delete askedNow[ job.id ];
			deleteJob( job.id );
		} );
		// The offer itself still runs out, so the memory is not held for ever.
		setTimeout( function () {
			ids.forEach( function ( id ) {
				if ( pendingUndo[ id ] === offered[ id ] ) {
					delete pendingUndo[ id ];
				}
			} );
		}, UNDO_MS );

		// Asked for on 2026-11-11. After the files, so the removal's own lines
		// are not the first of the new record.
		var putLogBack = withLog && logLines.length && logGoesWithList() ?
				emptyLog() : null,
			undo = new OO.ui.ButtonWidget( { label: 'Undo', framed: false } );
		undo.on( 'click', function () {
			// The record first. Putting the files back pumps the queue, whose
			// first line would otherwise write a second session header into
			// the middle of the record, timed from the clear. Found in review
			// on 2026-11-11. It has no offer that runs out, so it comes back
			// even when the files are too late to.
			if ( putLogBack ) {
				putLogBack();
			}
			// Only what this removal took. A file put back some other way and
			// binned again belongs to the newer offer, and its own Undo.
			var back = restoreAllRemoved( ids.filter( function ( id ) {
				return pendingUndo[ id ] === offered[ id ];
			} ) );
			undo.setDisabled( true );        // one offer, one use
			if ( !back ) {
				mw.notify( 'Too late, those files are gone from the list.',
					{ type: 'warn' } );
			}
		} );
		mw.notify( $( '<span>' ).append(
			document.createTextNode( 'Removed ' + label +
				( putLogBack ? ', and cleared the log' : '' ) + '. ' ), undo.$element
		) );
		// A file that has left the queue stops lending it its categories, and
		// stops counting towards the problem it shared with the others.
		doomed.forEach( function ( job ) {
			delete noteLines[ job.id ];
		} );
		refreshCategoriesUsed();
	}

	Row.prototype.removeJob = function () {
		removeJobs( [ this.job ], this.job.name );
	};

	Row.prototype.setProgress = function ( percent ) {
		this.progress.$element.show();
		this.progress.setProgress( Math.max( 0, Math.min( 100, percent ) ) );
	};

	/**
	 * Take the bar away once the transfer it was about is over.
	 *
	 * Nothing ever hid it. Sending files ahead of time fills it for every file
	 * in the batch, so a queue that had been open for a while was a list of
	 * rows each carrying a full bar about a transfer that finished minutes
	 * ago, under a chip that already says where the file is.
	 */
	Row.prototype.hideProgressWhenIdle = function () {
		var live = this.job.state === STATES.UPLOADING ||
			this.job.state === STATES.PUBLISHING;
		if ( !live ) {
			this.progress.$element.hide();
		}
	};

	/** The coloured chip naming the preset this file carries. */
	/** Hide the sections the settings say this user does not want. */
	Row.prototype.applyVisibility = function () {
		if ( !this.built ) {
			return;
		}
		// While a file is PUBLISHING its page text has already been sent, so a
		// form that still takes typing is offering to change something that is
		// no longer here. Uploading is different and stays editable. The bytes
		// are on their way but the description is not, which is the whole point
		// of sending files ahead of time. Checked before the settings are in,
		// because a file can be publishing before they arrive.
		var sealed = this.job.state === STATES.PUBLISHING;
		this.body.$element.toggleClass( 'cbu-sealed', sealed );
		if ( 'inert' in HTMLElement.prototype ) {
			this.body.$element[ 0 ].inert = sealed;
		}
		// Published, the same is true of every field, and what is typed there
		// is saved on the file and copied from it. Found 2026-10-23. A row
		// left open while its file was published took typing again the moment
		// it was, since only PUBLISHING sealed it. The fields alone this time
		// and not the body, which also holds the nearby list and the strip
		// that opens it, and those buttons come alive only once the file is
		// published.
		var spent = this.job.state === STATES.DONE;
		[ this.tabs.$element, this.fieldset.$element, this.$moreBox,
			this.codePanel.$element ].forEach( function ( $part ) {
			$part.toggleClass( 'cbu-sealed', spent );
			if ( 'inert' in HTMLElement.prototype ) {
				$part[ 0 ].inert = spent;
			}
		} );
		if ( !settings ) {
			return;
		}
		// Captions switched on or off in Settings show or hide the field.
		this.drawCaptions();
		// And the Depicts field, drawn again only when it comes or goes. This
		// runs at every refresh of the row, and drawing it makes its
		// suggestions anew, buttons that would be replaced under the pointer.
		if ( this.depictsField && this.depictsField.isVisible() !== this.depictsShown() ) {
			this.drawDepicts();
		}
		if ( this.nearbyToggle ) {
			this.nearbyToggle.toggle( settings.showNearby !== false &&
				!!jobCoords( this.job ) && canBeP18( this.job ) );
		}
		// The advanced half of the form is a preference, not a property of this
		// file, so every row agrees about it and the answer is remembered.
		// RoyZuo, 2026-09-19: he puts {{Personality rights}} on files that show
		// someone who is not a public figure, which lives in "Other
		// information", and kept reaching the middle of a batch before
		// remembering that the field was behind a toggle he had to press again
		// on every row.
		if ( this.$moreBox ) {
			this.$moreBox.toggle( !!settings.showAllFields );
		}
		if ( this.$catsUsed ) {
			// Only the visibility here. Working out WHICH categories the batch
			// uses is one pass over every file, and applyVisibility runs on
			// every status refresh of every row; refreshCategoriesUsed is the
			// debounced path that fills it, and applySettings calls it.
			this.$catsUsed.toggle( settings.reuseCategories !== false &&
				this.$catsUsed.children().length > 0 );

		}
	};

	Row.prototype.refreshPresetTag = function () {
		var name = this.job.presetName;
		if ( !name ) {
			// Quiet, but there. A file with no preset still has to offer the
			// way to give it one, and this is also the only place the feature
			// says it exists: before, it was discoverable only by opening the
			// Presets panel and reading the word "drag".
			//
			// Only when there is something to offer, though. On a queue with
			// no presets saved it would be the same word on three hundred
			// rows opening a panel that says "you have none yet", and on a
			// file already on Commons there is nothing left to apply one to.
			// The default preset does not count: this file was made from it.
			this.$presetTag.toggle( applicablePresets().length > 0 &&
				this.job.state !== STATES.DONE );
			this.$presetTag.text( 'preset' )
				.addClass( 'cbu-preset-tag-empty' )
				.css( { background: '', color: '' } )
				.attr( 'title', 'Apply a preset to this file' );
			return;
		}
		this.$presetTag.text( name )
			.removeClass( 'cbu-preset-tag-empty' )
			.css( { background: presetColour( name ), color: '#fff' } )
			.attr( 'title', 'Metadata from the preset "' + name + '".' +
				( metaWritable( this.job ) ? ' Press to apply another.' : '' ) )
			.show();
	};

	/*
	 * When one problem holds up a hundred files, say it once.
	 *
	 * Reported 2026-09-20: "sometimes the same error message is shown on a ton
	 * of files, which creates visual noise". It is structural. Nineteen of the
	 * twenty one places that write a note on a row produce text that is
	 * identical on every affected row, so a dead session put the same sentence
	 * on a hundred and forty of them and the one row that said something
	 * different was invisible among them.
	 *
	 * What the reading says, and it is unanimous on the part that matters: do
	 * NOT let the row go silent. Nielsen Norman Group, guideline 8, "a
	 * validation summary ... shouldn't be used as the only form of error
	 * indication"; the GOV.UK Design System, "you must show both an error
	 * summary and an error message next to each answer that contains an
	 * error". Their reason is that people arrive at a row by scrolling, by
	 * filtering or by searching, and must learn what is wrong with THAT row
	 * without travelling back up. WCAG 3.3.1 agrees but demands less than it
	 * is often read to demand: the item in error must be identified and the
	 * error described in text, and the Understanding document says outright
	 * that it "does not mandate any particular way in which errors should be
	 * displayed".
	 *
	 * So the sentence moves, the identification stays. The row keeps a short
	 * label naming the cause, in the words the bar uses, plus anything that is
	 * genuinely its own. The bar carries the sentence once, with the count.
	 *
	 * Grouped by CAUSE and never by the rendered text, which is the mistake
	 * Sentry's own writing on fingerprinting warns about: group on the message
	 * and two different failures merge into one and the count stops meaning
	 * anything.
	 */
	var SHARED_CAUSE_MIN = 4,
		// Which single cause the list is narrowed to, when the user has
		// pressed one of the groups in the bar. Empty means all of them.
		causeShown = '',
		sharedCauses = {},
		// What each row's notes line currently says, and how many rows say
		// each thing. The COLLAPSE is decided on the rendered line, which is
		// exact: a row that has something of its own to add is not the same
		// line as its neighbours and keeps its sentence. The BAR groups by
		// cause instead, because grouping a report on the message is how two
		// different failures end up counted as one.
		noteLines = {},
		lineCounts = {};

	/**
	 * Why this file is held up, as a stable key and a few words.
	 *
	 * Read from the job's own state rather than from what its row happens to
	 * say, so two files stopped by one cause group together however their
	 * sentences were worded by the version that wrote them.
	 *
	 * @param {Object} job
	 * @return {Object|null} { key, label }
	 */
	function causeOf( job ) {
		if ( !job || job.cancelled || job.state === STATES.DONE ) {
			return null;
		}
		if ( job.sessionError || /assertuserfailed|assertnameduserfailed|notloggedin|no longer logged in/i
			.test( String( job.error || '' ) ) ) {
			return { key: 'session', label: 'Logged out' };
		}
		if ( job.nameProblem ) {
			return { key: 'name', label: 'Name refused' };
		}
		if ( job.nameClash ) {
			return { key: 'clash', label: 'Name clash' };
		}
		if ( job.nameTaken && ( !job.ignorewarnings || job.takenOwn !== true ) ) {
			return { key: 'taken', label: 'Name taken' };
		}
		if ( job.state === STATES.ERROR && job.error ) {
			return { key: 'error:' + String( job.error ).slice( 0, 40 ),
				label: 'Stopped' };
		}
		if ( !blobs[ job.id ] && !fullyStashed( job ) ) {
			return { key: 'unbound', label: 'Not on this computer' };
		}
		if ( !hasDescription( job.meta ) && !( job.meta.raw || '' ).trim() ) {
			return { key: 'nodesc', label: 'Needs a description' };
		}
		// A licence Commons does not have is no licence, and holds the file
		// for the same reason.
		if ( ( !licenseWikitext( job.meta ) || missingLicences( job ).length ) &&
			!( job.meta.raw || '' ).trim() ) {
			return { key: 'nolicence', label: 'Needs a licence' };
		}
		// A default language with no template holds every new file at once,
		// which is exactly the case for one line in the bar instead of three
		// hundred on the rows.
		if ( missingLanguages( job.meta ).length ) {
			return { key: 'language', label: 'Language with no template' };
		}
		return null;
	}

	/**
	 * The bulk way out of each cause, where there is one.
	 *
	 * His question, 2026-09-20: should a rename be offered as well as stating
	 * the problem? It should, and the reading agrees: a group entry is meant
	 * to carry the count, the way to see its members AND the fix. A count and
	 * a sentence without the remedy leaves the user to go and find it, which
	 * is the hunting that summaries exist to remove.
	 *
	 * Only where a real bulk fix exists. Offering a button that merely opens
	 * the rows would be worse than offering nothing: it looks like an answer
	 * and is a shrug. A dead session has no button at all, because the thing
	 * to do about it happens in another tab.
	 *
	 * Every one of these is an existing control, reached through its own
	 * button, so there is one behaviour behind two doors rather than two
	 * behaviours that drift.
	 *
	 * All three name causes lead to the one naming panel. There used to be a
	 * second button on the bar for refused names in particular, which ticked
	 * them and opened that same panel, and `fits` sent this straight to it.
	 * Reported on 2026-09-29, with files ticked: two buttons side by side, both
	 * blue, both an edit icon, both saying "Name", one of them not naming
	 * anything. The generic path below already ticks the files of whichever
	 * cause was pressed, which is the same thing for a refused name and better
	 * for a file that is also logged out, so the special case went with it.
	 */
	function remedyFor( key ) {
		if ( key === 'name' || key === 'clash' || key === 'taken' ) {
			// `ticks` because the naming panel works on the ticked files, so
			// this has to make the selection before pressing it. Finding files
			// in a folder does not care what is ticked, and saying "Ticked 12
			// files, type one title for them" and opening the naming panel is
			// what it used to do: the button promised a folder and asked for a
			// title. Found on 2026-09-29 while taking the second naming button
			// off the bar.
			return { label: 'Rename them from one pattern', button: 'renameButton',
				ticks: true };
		}
		if ( key === 'unbound' ) {
			return { label: 'Find them in a folder', button: 'findButton' };
		}
		return null;
	}

	/**
	 * How many files each cause is holding up, counted once per redraw.
	 *
	 * And the rows whose line has just come to be said by enough rows to
	 * collapse, or has just stopped being, are drawn again. A row decides
	 * when it is drawn, on the count of the redraw before, and nothing else
	 * draws the others. Found 2026-10-23. Four files stopped by one error,
	 * one after another, each saw three or fewer and kept the whole sentence
	 * under a bar saying the rows no longer repeat it, and when one of four
	 * collapsed rows was removed the bar dropped the sentence while the other
	 * three went on saying only "Stopped". Only those rows, since this runs
	 * on every redraw. A row drawn here because something changed it without
	 * drawing it may come out saying something else, and the next redraw
	 * counts that.
	 */
	function tallyCauses() {
		var out = {}, lines = {}, before = lineCounts;
		jobs.forEach( function ( job ) {
			var c = causeOf( job );
			if ( c ) {
				out[ c.key ] = ( out[ c.key ] || 0 ) + 1;
			}
			var line = noteLines[ job.id ];
			if ( line ) {
				lines[ line ] = ( lines[ line ] || 0 ) + 1;
			}
		} );
		sharedCauses = out;
		lineCounts = lines;
		jobs.forEach( function ( job ) {
			var line = noteLines[ job.id ];
			if ( line && rows[ job.id ] && ( before[ line ] >= SHARED_CAUSE_MIN ) !==
				( lines[ line ] >= SHARED_CAUSE_MIN ) ) {
				rows[ job.id ].refreshStatus();
			}
		} );
	}

	/**
	 * Whether this row should name its cause instead of explaining it.
	 *
	 * Four, not two. Two or three rows saying the same thing is a list, not
	 * noise, and the sentence is worth more there than the tidiness is.
	 *
	 * @param {Object} job
	 * @return {Object|null} the cause, when it is shared widely enough
	 */
	function sharedCause( job ) {
		var c = causeOf( job );
		return c && sharedCauses[ c.key ] >= SHARED_CAUSE_MIN ? c : null;
	}

	/**
	 * Keep the arrow from promising a direction that is not there.
	 *
	 * Reported 28 September 2026: with a single image in the list the copy
	 * down button was enabled, and a down arrow beside the only file in the
	 * queue says there is something below it. There is not.
	 *
	 * The arrow went first. The button itself has gone since from beside the
	 * only file in the list and from beside a file with nothing to copy, see
	 * below. On the last row of a longer list it stays without its arrow,
	 * because the files above it can still be ticked and copied onto.
	 *
	 * @param {number} [counted] Files below, when somebody has paid to count
	 *  them. The hover does. A refresh of three hundred rows must not, so
	 *  without it the only question asked is the free one: is this file the
	 *  whole queue.
	 */
	Row.prototype.refreshCopyDown = function ( counted ) {
		// Not there at all beside the only file in the list. Asked again on
		// 2026-10-23, after the arrow alone had come off on 28 September. With
		// one image there is nothing to copy it onto, and the panel no longer
		// reads a file already on Commons, which is what kept the button
		// there. Its fields can still be kept as a preset from its own form.
		//
		// Nor beside a file with nothing to copy yet. Asked on 2026-10-24. The
		// panel opened on an undescribed row asked where to copy to and said
		// in the same breath that there was nothing to copy. The button comes
		// as soon as the file holds something a new file is not given anyway,
		// see hasCopyableMeta(), and every edit of the row asks again.
		var none = jobs.length < 2 || !hasCopyableMeta( this.job.meta, this.job.given );
		this.copyDown.toggle( !none );
		if ( none ) {
			return;
		}
		var below = counted === undefined ? null : counted;
		if ( below === 0 ) {
			// The last row, with files above it that can be ticked. null, not
			// '': OOUI takes null as "no label at all" and leaves the icon
			// standing on its own.
			this.copyDown.setLabel( null );
			this.copyDown.setTitle( 'Copy metadata from this file onto the files ' +
				'you tick, choosing which fields' );
			this.copyDown.$element.attr( 'aria-label',
				'Copy metadata from this file to others' );
			return;
		}
		this.copyDown.setLabel( '\u2193' );
		this.copyDown.setTitle( below === null ?
			'Copy metadata from this file down to the files below it' :
			'Copy metadata from this file down to the ' +
				plural( below, 'file below it', 'files below it' ) +
				', choosing which fields' );
		this.copyDown.$element.attr( 'aria-label',
			'Copy metadata from this file to others' );
	};

	Row.prototype.refreshStatus = function () {
		var job = this.job,
			bound = !!blobs[ job.id ],
			notes = [];

		// Here rather than in applyVisibility, which gives up on a row whose
		// form has never been opened. Those are the rows a long queue is made
		// of, and they are exactly where the stale bar was being seen.
		this.hideProgressWhenIdle();
		this.status.setLabel( job.state );
		this.panel.$element
			.removeClass( 'cbu-new cbu-uploading cbu-stashed cbu-publishing cbu-done cbu-error' )
			.addClass( 'cbu-' + job.state );

		this.bindThumb();
		this.refreshPresetTag();
		this.refreshCopyDown();
		// Only a file whose bytes are still needed. Once every chunk is in the
		// stash the server has them, and asking for the file again is asking
		// for something that will never be read: publishing works from the
		// filekey alone, which is what processJob() does.
		if ( !bound && job.state !== STATES.DONE && !fullyStashed( job ) ) {
			// Which of the reasons it is decides what can be done about it, so
			// it is said rather than left to be guessed at.
			var why = job.bytesLost ?
				'The browser dropped its copy of this file. ' :
				( !job.stored && storageFull ?
					'No copy was kept: the browser storage was full. ' : '' );
			if ( job.bytesChanged && job.nameAmbiguous ) {
				// Found 2026-10-23. The folders read for it held more than one
				// file of its name, or only one that another row already holds,
				// so bindFiles() took none. Reconnect reads the same folders
				// again, so the way out is a folder chosen by hand.
				notes.push( 'This file changed on disk after it was picked, and ' +
					'its name was not enough to find it, since more than one file ' +
					'of that name was found or the one found belongs to another ' +
					'row. Press the magnifier in this row and choose a folder that ' +
					'holds this file and no other of that name' );
			} else if ( job.bytesChanged ) {
				// Neither lost nor missing: the file is still where it was, and
				// it is no longer the one the browser was handed. Saying "not
				// on this computer any more" about it would send the user
				// looking for something that is right there.
				notes.push( 'This file changed on disk after it was picked, so ' +
					'the browser would not send it. Press the magnifier in this ' +
					'row' + ( folderResumeAvailable ? ', or Reconnect above,' : '' ) +
					' to take the version that is there now' );
			} else {
				// The way out is a button in THIS row, so the note names it
				// rather than sending the reader back up the page to look for one.
				notes.push( why + ( folderResumeAvailable ?
					'Press Reconnect above, or the magnifier in this row to find it ' +
						'in a folder' :
					'Not on this computer any more: press the magnifier in this row ' +
						'to find it in a folder' ) );
			}
		}
		if ( !bound && fullyStashed( job ) && job.state !== STATES.DONE ) {
			// Commons keeps a stashed file for two days. Saying so is the
			// difference between "no rush" and losing the transfer. Not
			// "waiting to be published" of a file that waits for its
			// description first, which the next note says.
			notes.push( needsDescription( job ) ? 'Already uploaded, not published yet' :
				'Already uploaded, waiting to be published' );
		}
		// The queue silently refuses to start a file with no description, which
		// looks like a broken Publish button. Say so instead, and also once its
		// bytes have gone ahead of time, see needsDescription().
		if ( needsDescription( job ) ) {
			notes.push( 'Needs a description' );
		}
		// The chip already says "not sent yet"; repeating it in words next to it
		// is noise. Only say what the chip cannot.
		if ( !licenseWikitext( job.meta ) && !( job.meta.raw || '' ).trim() ) {
			// A box holding a licence whose braces do not match is not empty,
			// and "Needs a licence template" over it would read as a box
			// nobody filled. The row is all an unopened form has to say it.
			notes.push( ( job.meta.license === CUSTOM_LICENSE &&
				customLicence( job.meta.licenseCustom ).problem ) ||
				'Needs a licence template' );
		}
		if ( ( job.meta.raw || '' ).trim() ) {
			notes.push( 'Page written by hand' );
		}
		if ( exifCoordEdits( job ) ) {
			notes.push( 'Coordinates will be written into the file' );
		}
		// "uploading" next to a queue that was never started reads as "it is
		// publishing my undescribed file". Say what is actually happening.
		if ( prestashing[ job.id ] ) {
			notes.push( 'Sending the file ahead of time, nothing is published ' +
				'until you press Publish' );
		}
		if ( job.prestashFailed && job.state === STATES.NEW ) {
			// It used to say "it will be sent again by itself in a moment",
			// which was true of the retryable failures and false of these: the
			// flag is set only when sending it again cannot help, and the
			// promise was what kept it being sent again.
			notes.push( 'It could not be sent ahead of time. It will go with ' +
				'the rest when you press Publish' );
		}
		if ( job.nameProblem ) {
			notes.push( job.nameProblem );
		}
		// Why a queue that looks stopped is not. Pre-change the other thirty-
		// nine files carried on regardless; now they wait for this one, and a
		// three-minute backoff with every row saying "not sent yet" and nothing
		// else reads as a tool that has hung.
		if ( job.state !== STATES.DONE && job.retryAt && job.retryAt > Date.now() ) {
			notes.push( 'Waiting a moment before trying again' );
		}
		if ( heldForOrder === job.id && job.state !== STATES.DONE ) {
			notes.push( 'The files are published in the order they are listed, ' +
				'so the rest of the queue is waiting for this one.' );
		}
		// Under the box the # was typed into. Among the notes of the row it was
		// "not really obvious", reported on 31 October 2026 by a reader who
		// looked for it under the name, as anybody would.
		if ( this.nameField ) {
			this.nameField.setNotices( this.hashTyped && job.state !== STATES.DONE ? [
				'A # cannot be part of a title, so it has been taken out. To ' +
				'number a set, tick the files and press Rename on the toolbar, ' +
				'where ## becomes 01, 02, 03. If the # was not a number, write ' +
				'it out, as in "C sharp".' ] : [] );
		}
		if ( job.nameTaken && job.state !== STATES.DONE ) {
			// "Name already taken on Commons" described the wiki and said
			// nothing about what the queue was going to do about it, which
			// until now was: publish it anyway and let the server object.
			//
			// And whose file it is, since only a file of the user's own may be
			// given a new version from here. Found in review on 2026-10-17. The
			// note offered a new version over any file that held the name.
			if ( job.takenOwn === false ) {
				notes.push( 'Name already taken on Commons by a file somebody else ' +
					'uploaded, so this one is held back. Rename it, since a new ' +
					'version would go over their work.' );
			} else if ( job.takenOwn !== true ) {
				// Not known yet, which is not the same as known to be yours.
				notes.push( 'Name already taken on Commons, so this one is held ' +
					'back. Rename it.' );
			} else {
				notes.push( job.ignorewarnings ?
					'Name already taken on Commons by a file you uploaded. It will ' +
						'be published as a new version of it.' :
					'Name already taken on Commons by a file you uploaded, so this ' +
						'one is held back. Rename it, or press "Publish anyway" to ' +
						'upload a new version of yours.' );
			}
		}
		// What the queue does about it, as the note on a taken name says, and
		// not only what the page would look like.
		if ( templateHeld( job ) && job.state !== STATES.DONE ) {
			notes.push( 'Commons has no Template:' + templateFor( job ) + ', so ' +
				'this one is held back. Its description block would be a red ' +
				'link. Change the description template to one that exists' );
		}
		if ( waitsForSettings( job ) && job.state !== STATES.DONE ) {
			notes.push( 'Your settings page could not be read, and it can say what ' +
				'the parameters of Template:' + templateFor( job ) + ' are called, ' +
				'so this one is held back rather than published with guessed ' +
				'ones. Reload the page to try again' );
		}
		var unlicensed = missingLicences( job );
		if ( unlicensed.length && job.state !== STATES.DONE ) {
			notes.push( 'Commons has no ' + unlicensed.map( function ( name ) {
				return 'Template:' + name;
			} ).join( ' or ' ) + ', so this one is held back. A licence that ' +
				'does not exist counts as no licence at all. Change it to one ' +
				'that exists' );
		}
		// Why eligible() is holding it, which nothing else on the row says.
		if ( job.state !== STATES.DONE ) {
			missingLanguages( job.meta ).forEach( function ( code ) {
				notes.push( languageTemplateProblem( code ) );
			} );
		}
		// {{own}} with nobody's name against it is a file page that does not say
		// who took the photograph, which is who the licence comes from.
		// What the page will say, not what the box says. An empty box beside
		// a self licence is published as own work, and this said nothing.
		if ( /^\s*\{\{own\}\}\s*$/i.test(
			publishedSource( job.meta, templateSpec( templateFor( job ) ) ) ) &&
			!String( job.meta.author || '' ).trim() &&
			!( job.meta.raw || '' ).trim() ) {
			notes.push( 'Own work with no author' );
		}
		// Not a refusal. The page goes up saying what the Source box says, but
		// a file that is not the uploader's own work and does not say where it
		// is from is soon tagged for deletion on Commons.
		if ( job.state !== STATES.DONE && sourceMissing( job ) ) {
			notes.push( 'Needs a source. With a licence that is not for your own ' +
				'work, the page has to say where the file comes from' );
		}
		// Not a refusal either: a title other people filled and had emptied.
		if ( job.deletedBefore && job.state !== STATES.DONE ) {
			notes.push( 'This exact name has been deleted ' +
				plural( job.deletedBefore, 'time' ) + ' on Commons before' );
		}
		// Not a refusal: a name Commons takes and nobody finds.
		if ( !job.nameProblem && job.state !== STATES.DONE ) {
			var advice = genericName( job.meta.filename );
			if ( advice ) {
				notes.push( advice );
			}
		}
		// The name is checked against MediaWiki's rules and against Commons;
		// say so on the field itself, not only in this line.
		if ( this.fName ) {
			this.fName.setValidityFlag(
				!job.nameProblem && !job.nameTaken && !job.nameClash );
		}
		if ( job.nameClash ) {
			notes.push( 'Another file in this batch wants the same name, so ' +
				'both are held back. One would be published over the other, ' +
				'and neither name can be the right one for both files.' );
		}
		// A name held by a file not known to be the user's own takes the
		// button away, whatever else Commons asked, see the toggle below.
		var notOurs = !!job.nameTaken && job.takenOwn !== true;
		if ( job.error ) {
			notes.push( job.error );
			if ( job.warnings && overridable( job.warnings ) && !notOurs ) {
				// What happened is only half of it. The other half is the way
				// out, and it is a button in this very row.
				notes.push( 'Press "Publish anyway" to send it as it is, or ' +
					'give it a different name' );
			}
			// Every one of these warnings is ABOUT THE NAME, and a name that
			// has never been used has no deletion log behind it and nothing to
			// clash with. Saying so turns a decision into a two-word fix.
			if ( job.warnings && [ 'was-deleted', 'exists', 'exists-normalized',
				'page-exists' ].some( function ( key ) {
				return job.warnings[ key ];
			} ) ) {
				notes.push( 'A different name clears this on its own: the ' +
					'warning is about the title, not about the picture' );
			}
		} else if ( job.state === STATES.ERROR ) {
			// The chip says "needs attention" and something cleared the reason.
			// Saying that is worth more than a row that only looks unhappy.
			notes.push( 'Stopped, and the reason is no longer recorded. ' +
				'Press Retry to find out whether it still applies.' );
		}
		var captionsNote = captionsStatus( job, structuredGo[ job.id ],
				!!settings && !settingsUnread,
				sessionLost ? 'login' : upgradedElsewhere ? 'tab' : '' ),
			// Saving is news about the file, not something wrong with it.
			captionsNews = !!captionsNote && structuredWriting( job );
		if ( captionsNote ) {
			notes.push( captionsNote );
		}
		this.saveCaptions.toggle( structuredWaiting( job ) )
			.setLabel( 'Save the ' + structuredWhat( job.structured ) )
			.setTitle( captionsTitle( job ) );
		// A name found taken can turn the file into a new version, which
		// keeps the captions it has, and what it depicts.
		this.drawCaptions();
		if ( this.depictsField ) {
			this.depictsField.toggle( this.depictsShown() );
		}
		if ( job.state === STATES.DONE ) {
			this.progress.$element.hide();
		}
		// "new, bytes not loaded, select this file again; waiting for a
		// description" is three messages in one breath. Show the state as a
		// quiet chip and the problems as their own, readable line.
		this.status.setLabel( STATE_LABEL[ job.state ] || job.state );
		var line = notes.join( ' · ' );
		this.status.$element.attr( 'title', line || '' );
		noteLines[ job.id ] = line;
		// One problem holding up four files or more says itself once, in the
		// bar, and the rows name it instead of repeating it. The row never
		// goes silent: it keeps the words the bar uses, so somebody who
		// arrived here by scrolling or by filtering still learns what is
		// wrong with THIS file, which is the thing NN/g and GOV.UK both
		// insist on. The sentence stays reachable on hover.
		var shared = line && lineCounts[ line ] >= SHARED_CAUSE_MIN ?
			causeOf( job ) : null;
		this.$notes
			.text( shared ? shared.label : line )
			.attr( 'title', shared ? line : null )
			.toggleClass( 'cbu-note-short', !!shared )
			.toggle( notes.length > 0 );
		// WCAG 3.3.1 asks that the item in error be identified and the error
		// described in text. The label identifies it; this is what keeps the
		// description attached to it once the row has stopped carrying the
		// words itself. aria-invalid marks the row, aria-describedby names
		// where the sentence is. Neither is a live region: one bar announces
		// once, and a hundred and forty announcements would be worse than the
		// noise they replaced.
		this.panel.$element
			.attr( 'aria-invalid', notes.length > ( captionsNews ? 1 : 0 ) ? 'true' : null )
			.attr( 'aria-describedby', shared ? 'cbu-shared-problem' : null );
		// "A file with this name was deleted before" is worth looking into
		// rather than waving through: it is how a copyright violation comes
		// back under the name it was deleted from.
		if ( job.deletedBefore || ( job.warnings && job.warnings[ 'was-deleted' ] ) ) {
			this.$notes.append( ' ', $( '<a>' ).attr( {
				href: mw.util.getUrl( 'Special:Log', {
					type: 'delete', page: 'File:' + job.meta.filename
				} ),
				target: '_blank'
			} ).text( 'see why it was deleted' ) );
		}
		( this.nearbyButtons || [] ).forEach( function ( button ) {
			if ( button.getLabel() === 'Use this file as its image' ) {
				button.setDisabled( job.state !== STATES.DONE )
					.setTitle( job.state !== STATES.DONE ?
						'Available once the file has been published' : '' );
			}
		} );
		this.retry.toggle( job.state === STATES.ERROR );
		// The second half is new: a file held back BEFORE it was sent never
		// reaches ERROR and never collects a warning, so the button that says
		// yes to it was not on screen and the row was a dead end.
		//
		// Neither half over somebody else's file. Found in review on
		// 2026-10-17. The second half offered it for every taken name, and
		// the yes uploaded a new version over a stranger's photograph.
		this.force.toggle( !notOurs && (
			( job.state === STATES.ERROR && !!job.warnings &&
				overridable( job.warnings ) ) ||
			( !!job.nameTaken && !job.nameClash && !job.ignorewarnings &&
				job.state !== STATES.DONE ) ) );
		// A published file may be taken off the list too. Nothing is deleted on
		// Commons by it: the row is a queue entry, and once the file is up
		// there the entry has done its work. Hiding the button left the list
		// growing for ever with rows nobody could get rid of.
		this.remove.toggle( true );
		// But not while Commons is publishing it. See beyondRecall().
		this.remove.setDisabled( beyondRecall( job ) );
		this.remove.setTitle( job.state === STATES.DONE ?
			'Take this row off the list. The file stays on Commons.' :
			beyondRecall( job ) ?
				'Being published, and a publish that has been sent cannot be ' +
					'called back. The row can be taken off the list once Commons ' +
					'has answered.' :
				'Remove from the queue' );
		// A published file has nothing left to edit, so its form is not
		// opened again. But one that was open when it was published stays
		// open, sealed by applyVisibility, and this button is the only way to
		// fold it. Found 2026-10-23. Taken away with the rest, it left the
		// form open for as long as the row was listed.
		this.toggle.toggle( job.state !== STATES.DONE || !!this.expanded );
		this.locate.toggle( !bound && job.state !== STATES.DONE &&
			!fullyStashed( job ) );
		this.refreshTitle();
		this.applyVisibility();
	};

	/**
	 * The row says what the file is CALLED ON COMMONS, not what it is called on
	 * this disk.
	 *
	 * The destination name is the thing being decided, the thing that gets
	 * renamed and the thing that ends up on the wiki. Showing "DSC_0042.jpg"
	 * for a row whose title was carefully typed, and going on showing it after
	 * the file was published under another name, is showing the one name that
	 * stops mattering the moment the file is picked. The name on disk stays as
	 * a quiet second label, because that is what matches the row to the file in
	 * the folder.
	 */
	Row.prototype.refreshTitle = function () {
		var job = this.job,
			published = job.state === STATES.DONE,
			shown = ( published && job.pageTitle ) || job.meta.filename || job.name,
			$name = published ?
				$( '<a>' ).attr( {
					href: mw.util.getUrl( 'File:' + shown ),
					target: '_blank'
				} ).text( shown ) :
				$( '<span>' ).text( shown );
		this.title.$element.empty().append( $name );
		// Only where it says something the title does not. Found 4 November
		// 2026. A file comes in named after its name on disk, cleaned, so a
		// camera's IMG_0042.JPG is IMG 0042.jpg, and every row of a fresh
		// batch showed the same name twice, once with underscores.
		if ( job.name && sanitizeTitle( job.name ) !== shown ) {
			this.title.$element.append(
				$( '<span>' ).addClass( 'cbu-local-name' ).text( job.name )
			);
		}
	};

	Row.prototype.setExpanded = function ( expanded ) {
		this.expanded = expanded;
		if ( expanded && !this.built ) {
			this.buildForm();
		}
		this.body.$element.toggle( !!expanded );
		refreshCollapseAll();
	};

	/**
	 * Draw the Caption field from the descriptions and what was typed in it.
	 *
	 * A line per language of the description, kept from one drawing to the
	 * next rather than made again, so that typing a description does not take
	 * the caret out of a caption, and moved only when the languages change
	 * order, since moving a box takes the caret out of it too.
	 */
	Row.prototype.drawCaptions = function () {
		if ( !this.built || !this.captionField ) {
			return;
		}
		var row = this,
			captions = fileCaptions( this.job.meta ),
			live = {};
		captions.forEach( function ( c ) {
			live[ c.lang ] = c;
		} );
		Object.keys( this.capRows ).forEach( function ( lang ) {
			if ( !live[ lang ] ) {
				row.capRows[ lang ].$element.remove();
				delete row.capRows[ lang ];
			}
		} );
		var shown = this.$capList.children().get(),
			wanted = captions.map( function ( c ) {
				var entry = row.capRows[ c.lang ] || row.addCaptionLine( c.lang );
				entry.draw( c );
				return entry.$element[ 0 ];
			} );
		if ( wanted.some( function ( el, i ) {
			return shown[ i ] !== el;
		} ) ) {
			wanted.forEach( function ( el ) {
				row.$capList.append( el );
			} );
		}
		this.captionField.toggle( captions.length > 0 && !overExistingFile( this.job ) &&
			( !settings || settings.writeCaptions !== false ) );
	};

	/**
	 * One line of the Caption field, for one language.
	 *
	 * @param {string} lang
	 * @return {Object} The line, with draw( caption ) to show one
	 */
	Row.prototype.addCaptionLine = function ( lang ) {
		var row = this,
			job = this.job,
			entry = {
				code: new OO.ui.LabelWidget( { label: lang, classes: [ 'cbu-cap-lang' ] } ),
				// One line of text, shown wrapped, as a shortened caption is
				// there to be read whole and checked.
				input: new OO.ui.MultilineTextInputWidget( { maxLength: CAPTION_MAX,
					rows: 1, autosize: true, allowLinebreaks: false,
					classes: [ 'cbu-cap-input' ] } ),
				count: new OO.ui.LabelWidget( { label: '', classes: [ 'cbu-cap-count' ] } ),
				back: new OO.ui.ButtonWidget( { icon: 'undo', framed: false,
					title: 'Take the caption from the description again' } ),
				$note: $( '<div>' ).addClass( 'cbu-field-problem' ).hide(),
				drawing: false,
				made: ''
			};
		entry.input.on( 'change', function () {
			if ( entry.drawing ) {
				return;
			}
			var meta = job.meta,
				value = entry.input.getValue();
			meta.captions = meta.captions && typeof meta.captions === 'object' ?
				meta.captions : {};
			// Typed back to what the description gives, it follows the
			// description again.
			if ( value.trim() === entry.made ) {
				delete meta.captions[ lang ];
			} else {
				meta.captions[ lang ] = value;
			}
			job.editedAt = Date.now();
			saveJob( job );
			row.drawCaptions();
		} );
		entry.back.on( 'click', function () {
			if ( job.meta.captions ) {
				delete job.meta.captions[ lang ];
			}
			job.editedAt = Date.now();
			saveJob( job );
			row.drawCaptions();
		} );
		entry.$element = $( '<div>' ).addClass( 'cbu-desc-row' ).append(
			$( '<div>' ).addClass( 'cbu-desc-line' ).append( entry.code.$element,
				entry.input.$element, entry.count.$element, entry.back.$element ),
			entry.$note
		);
		entry.draw = function ( c ) {
			entry.made = c.made;
			// Not under the caret, where what is being typed stays as typed.
			if ( entry.input.getValue() !== c.text && !entry.input.$input.is( ':focus' ) ) {
				entry.drawing = true;
				entry.input.setValue( c.text );
				entry.drawing = false;
			}
			entry.count.setLabel( c.text.length + '/' + CAPTION_MAX );
			entry.back.toggle( c.own );
			var note = captionNote( c );
			entry.$note.text( note ).toggle( !!note );
		};
		this.capRows[ lang ] = entry;
		return entry;
	};

	/** The Depicts field of a row, drawn from its metadata. */
	Row.prototype.drawDepicts = function () {
		if ( !this.built || !this.depictsField ) {
			return;
		}
		var row = this,
			list = depictsList( this.job.meta ),
			kept = {};
		list.forEach( function ( item ) {
			kept[ item.id ] = true;
		} );
		Object.keys( this.depLines ).forEach( function ( id ) {
			if ( !kept[ id ] ) {
				row.depLines[ id ].$element.remove();
				delete row.depLines[ id ];
			}
		} );
		var shown = this.$depList.children().get(),
			wanted = list.map( function ( item ) {
				var line = row.depLines[ item.id ] || row.addDepictsLine( item.id );
				line.draw( item );
				return line.$element[ 0 ];
			} );
		if ( wanted.some( function ( el, i ) {
			return shown[ i ] !== el;
		} ) ) {
			wanted.forEach( function ( el ) {
				row.$depList.append( el );
			} );
		}
		this.depictsField.toggle( this.depictsShown() );
		this.drawDepictsSuggestions();
	};

	/**
	 * Whether the Depicts field is on screen: not for a new version of a file
	 * already on Commons, which keeps what it depicts, nor with the field
	 * switched off in Settings.
	 *
	 * @return {boolean}
	 */
	Row.prototype.depictsShown = function () {
		return !overExistingFile( this.job ) && ( !settings || settings.showDepicts !== false );
	};

	/**
	 * One item of the Depicts field: its star, its name and its button off.
	 *
	 * @param {string} id
	 * @return {Object} The line, with draw( item ) to show one
	 */
	Row.prototype.addDepictsLine = function ( id ) {
		var row = this,
			line = {
				// OOUI names its stars for what pressing them does: "star"
				// is the outline, to mark, and "unStar" the filled one.
				star: new OO.ui.ButtonWidget( { framed: false, icon: 'star' } ),
				$link: $( '<a>' ).attr( { href: 'https://www.wikidata.org/wiki/' + id,
					target: '_blank' } ),
				$about: $( '<span>' ).addClass( 'cbu-dep-about' ),
				drop: new OO.ui.ButtonWidget( { framed: false, icon: 'close',
					title: 'Take this off what the file depicts' } )
			};
		line.star.on( 'click', function () {
			row.changeDepicts( id, function ( item ) {
				item.prominent = !item.prominent;
			} );
		} );
		line.drop.on( 'click', function () {
			row.changeDepicts( id, null );
		} );
		line.$element = $( '<div>' ).addClass( 'cbu-dep-line' ).append( line.star.$element,
			line.$link, line.$about, line.drop.$element );
		line.draw = function ( item ) {
			line.star.setIcon( item.prominent ? 'unStar' : 'star' ).setTitle( item.prominent ?
				'The main subject, prominent on Commons. Press to make it one like the others' :
				'Mark as the main subject, which Commons calls prominent' );
			line.$link.text( item.label ).attr( 'title', id );
			line.$about.text( item.description );
		};
		this.depLines[ id ] = line;
		return line;
	};

	/**
	 * Change what a file depicts, as an edit of the file.
	 *
	 * @param {string} id
	 * @param {Function|null} change Given the item to change, or null to take
	 *  it off
	 */
	Row.prototype.changeDepicts = function ( id, change ) {
		var job = this.job,
			list = depictsList( job.meta ).filter( function ( item ) {
				if ( item.id === id && change ) {
					change( item );
				}
				return item.id !== id || !!change;
			} );
		if ( list.length ) {
			job.meta.depicts = list;
		} else {
			delete job.meta.depicts;
		}
		job.editedAt = Date.now();
		saveJob( job );
		this.refreshCopyDown();
		this.drawDepicts();
	};

	/**
	 * Add an item to what a file depicts, once.
	 *
	 * @param {Object} item { id, label, description }
	 */
	Row.prototype.addDepicts = function ( item ) {
		var list = depictsList( this.job.meta );
		if ( list.some( function ( had ) {
			return had.id === item.id;
		} ) ) {
			return;
		}
		this.job.meta.depicts = list.concat( [ { id: item.id, label: item.label,
			description: item.description || '', prominent: false } ] );
		this.changeDepicts( item.id, function () {} );
	};

	/** The subjects its categories suggest, as buttons under the field. */
	Row.prototype.drawDepictsSuggestions = function () {
		if ( !this.built || !this.$depSuggest ) {
			return;
		}
		var row = this,
			names = ( this.job.meta.categories || [] ).slice(),
			asked = ++this.depictsAsked;
		// Nothing asked of Wikidata for a field nobody sees.
		if ( !names.length || !api || !this.depictsShown() ) {
			this.$depSuggest.empty().hide();
			return;
		}
		categorySubjects( names ).then( function ( items ) {
			// A newer question, from a category added since, answers instead.
			if ( asked !== row.depictsAsked ) {
				return;
			}
			var chosen = {};
			depictsList( row.job.meta ).forEach( function ( item ) {
				chosen[ item.id ] = true;
			} );
			var offer = items.filter( function ( item ) {
				return !chosen[ item.id ];
			} ).slice( 0, 6 );
			row.$depSuggest.empty().append(
				$( '<span>' ).addClass( 'cbu-dep-from' ).text( 'From its categories' ),
				offer.map( function ( item ) {
					var offered = new OO.ui.ButtonWidget( { label: item.label, icon: 'add',
						framed: false, title: item.description || item.id } );
					offered.on( 'click', function () {
						row.addDepicts( item );
					} );
					return offered.$element;
				} )
			).toggle( offer.length > 0 );
		} );
	};

	Row.prototype.buildForm = function () {
		// A rebuild makes a fresh, empty $nearby; without this the toggle would
		// open a blank strip and never ask Wikidata again. The buttons of the
		// old strip are off the screen with it.
		this.nearbyLoaded = false;
		this.nearbyButtons = [];
		var row = this,
			job = this.job,
			m = job.meta;

		function onChange( key, getter ) {
			return function () {
				// syncForm writes the widgets FROM the metadata, and OOUI emits
				// 'change' for a setValue exactly as it does for a keystroke.
				// Reading that back as the user typing marked the date as
				// chosen by hand, and applyExif then threw its answer away, so
				// a batch renamed or copied before the reads finished kept the
				// file system date and never showed the time. The calendar had
				// the same hazard and was already guarded; the fields were not.
				if ( row.syncing ) {
					return;
				}
				m[ key ] = getter();
				var moved = clearError( job );
				job.editedAt = Date.now();
				if ( key === 'date' ) {
					job.userTouchedDate = true;
				}
				saveJob( job );
				row.refreshPreview();
				// The copy button comes and goes with what there is to copy.
				row.refreshCopyDown();
				if ( key === 'filename' ) {
					// The warnings were about the old name; keeping them left
					// the job stuck in ERROR no matter what it was renamed to.
					job.warnings = null;
					// And so was a press of "Publish anyway", which asks for
					// the file too, and published it at the first pause in the
					// typing (2026-10-17). Only that request goes: a ticked
					// file keeps its turn, or the ones below it go first.
					// The one an attempt under way holds goes too, or the
					// attempt gives it back once the new name has settled.
					if ( job.ignorewarnings ) {
						job.publishNow = false;
						delete askedNow[ job.id ];
					}
					job.ignorewarnings = false;
					// And the refusal to send it ahead of time was about the
					// old name as well, when it was the name Commons refused.
					job.prestashFailed = false;
					forgetNameVerdicts( job );
					// Before checkTitles, which only redraws the row from
					// inside a .then() on two wiki requests. The note about a
					// typed # was arriving a tick late because of it, and on
					// the first # of a session it waited for the network.
					row.refreshStatus();
					checkTitles( [ job ] );
				}
				// The edit let a stopped file go, and nothing else redraws its
				// row while the queue is paused. Found 2026-10-23. A file an
				// abuse filter had refused over its Source, corrected there,
				// went on showing "needs attention", the old reason and Retry,
				// while the summary counted it as waiting to be published.
				// After the name's block, which takes the warnings off first.
				if ( moved ) {
					row.refreshStatus();
				}
				if ( key === 'categories' ) {
					// A name typed on one file is offered to the rest.
					refreshCategoriesUsed();
				}
				pump();
			};
		}

		// The box is being created from m.filename, which has been through
		// sanitizeTitle and therefore holds no hash. Clearing it in syncFields
		// alone was not enough: buildForm makes a NEW box, so applying a preset
		// (rebuildForm, then refreshStatus) left the row telling somebody that
		// a # had been taken out of a name with no # on screen anywhere.
		this.hashTyped = false;
		this.fName = new OO.ui.TextInputWidget( { value: m.filename } );
		this.fName.on( 'change', onChange( 'filename', function () {
			// Somebody who types "Wien ##" here has asked for a numbered set,
			// which is what Rename on the toolbar does, and this box was
			// deleting the hashes one keystroke at a time and saying nothing:
			// a # cannot be part of a MediaWiki title, so sanitizeTitle turns
			// it into a space. The stripping stays, the silence does not. Kept
			// on the ROW rather than on the job, because it describes what was
			// typed a moment ago and must not survive a reload.
			// Reported 2026-09-28: "I could add eg. ## to the filename".
			row.hashTyped = row.fName.getValue().indexOf( '#' ) !== -1;
			// A name typed by hand went to the API untouched, so a bracket or a
			// colon produced an "illegal-filename" only after the transfer.
			return sanitizeTitle( row.fName.getValue() );
		} ) );
		// What the box does with a name, said once and in full. Asked for on
		// 1 November 2026, after a reader missed the note about a typed #.
		var nameHelp = 'The title of the file on Commons, the part after File:, ' +
			'ending with its extension, such as .jpg. A title cannot hold ' +
			'# < > [ ] | { } : or /, so they turn into spaces as you type. To ' +
			'number a set, tick its files and press Rename on the toolbar. ' +
			'A ## in the pattern becomes 01, 02, 03 in the order ' +
			'of the list. The name is checked against Commons while you type, ' +
			'and the row says if it is taken, was deleted before, or is wanted ' +
			'by another file of this batch.';
		// Kept, because refreshStatus says under it why a # went missing.
		this.nameField = helpOnHover( new OO.ui.FieldLayout( this.fName, {
			label: 'Name on Commons', align: 'top', help: nameHelp } ), nameHelp );

		// One description per language, added and removed here rather than by
		// knowing how to type {{en|1=…}}{{ja|1=…}} into a single box.
		this.$descList = $( '<div>' ).addClass( 'cbu-desc-list' );
		this.descRows = [];

		function readDescriptions() {
			m.descriptions = row.descRows.filter( function ( entry ) {
				return !entry.removed;
			} ).map( function ( entry ) {
				return {
					// settledValue(), not getValue(): a box that has just been
					// clicked into is empty on purpose and still means the code
					// it held, and this writes straight into the file. A box
					// emptied by hand means no code at all, which is not one to
					// publish, so the last real one stands until it is left and
					// the box puts that one back.
					lang: entry.lang.settledValue().trim().toLowerCase() ||
						entry.lang.lastGood || 'en',
					text: entry.text.getValue()
				};
			} );
			// Kept in step for anything that still reads the old pair.
			m.description = ( m.descriptions[ 0 ] || {} ).text || '';
			m.lang = ( m.descriptions[ 0 ] || {} ).lang || 'en';
			// What the boxes say now, so syncFields can tell this from a copy.
			row.descDrawn = JSON.stringify( descriptionList( m ) );
			clearError( job );
			job.editedAt = Date.now();
			saveJob( job );
			row.refreshStatus();
			row.refreshPreview();
			// The captions are made from what was just typed.
			row.drawCaptions();
			pump();
		}

		/**
		 * Say, under the box, why a language code will not do.
		 *
		 * A wrong code is not a matter of taste: {{fra|1=…}} is a template that
		 * does not exist, so the description would publish as a red link. A
		 * code Commons lists as a language and has no template for holds the
		 * file back, and the batch check names it, but finding that out at
		 * upload time, eighty files in, is finding out too late.
		 *
		 * @param {OO.ui.TextInputWidget} input
		 * @param {Function} show Called with the problem, or null
		 */
		function watchLanguage( input, show ) {
			function check() {
				var problem = input.problemNow ?
					input.problemNow() :
					languageProblem( input.getValue(), knownLanguages );
				input.setValidityFlag( !problem );
				show( problem );
			}
			input.on( 'change', check );
			// And when Commons answers about the template, which can be after
			// the box was left.
			input.on( 'verdict', check );
			// problemNow() means one thing with the caret in the box and
			// another with it outside, so both moments are worth asking again.
			// Bound after makeLanguageInput's own handlers, which is what makes
			// this run once they have decided what the box now holds.
			input.$input.on( 'focus blur', check );
			// The list of languages arrives from the wiki, so the same value is
			// checked again once it is here. Until then only its shape is known.
			loadLanguages().then( check );
			check();
		}
		this.watchLanguage = watchLanguage;

		function addDescription( item, canRemove ) {
			var entry = {
				lang: makeLanguageInput( item.lang ),
				text: new OO.ui.MultilineTextInputWidget( {
					value: item.text, rows: 2, autosize: true
				} ),
				removed: false
			};
			var drop = new OO.ui.ButtonWidget( {
				icon: 'trash', framed: false, title: 'Remove this language'
			} );
			drop.toggle( !!canRemove );
			drop.on( 'click', function () {
				entry.removed = true;
				entry.$element.remove();
				// Its menu of languages is not inside the line. See dropMenus().
				entry.lang.getMenu().$element.detach();
				readDescriptions();
			} );
			entry.lang.onRealChange( readDescriptions );
			entry.text.on( 'change', readDescriptions );
			entry.lang.needsCode = true;
			// An answer about the template can hold the file or say why it is
			// held, so the row and the bar are drawn again when it arrives.
			entry.lang.on( 'verdict', function () {
				row.refreshStatus();
				updateSummary();
			} );
			entry.lang.$element.addClass( 'cbu-desc-lang' );
			entry.$problem = $( '<div>' ).addClass( 'cbu-field-problem' ).hide();
			watchLanguage( entry.lang, function ( problem ) {
				entry.$problem.text( problem || '' ).toggle( !!problem );
			} );
			entry.$element = $( '<div>' ).addClass( 'cbu-desc-row' ).append(
				$( '<div>' ).addClass( 'cbu-desc-line' ).append(
					entry.lang.$element, entry.text.$element, drop.$element
				),
				entry.$problem
			);
			row.descRows.push( entry );
			row.$descList.append( entry.$element );
			// The button that adds a language stays under the languages.
			// Found 2026-10-23. A language added with it went in below it, so
			// the button sat between the languages until the form was built
			// again. Appended again, it moves back to the end of the list.
			if ( addLang ) {
				row.$descList.append( addLang.$element );
			}
			return entry;
		}

		descriptionList( m ).forEach( function ( item, i ) {
			addDescription( item, i > 0 );
		} );
		// What the boxes were drawn from. See syncFields().
		this.descDrawn = JSON.stringify( descriptionList( m ) );

		var addLang = new OO.ui.ButtonWidget( {
			label: 'Add another language', framed: false, icon: 'add'
		} );
		addLang.on( 'click', function () {
			addDescription( { lang: '', text: '' }, true ).lang.focus();
		} );
		this.$descList.append( addLang.$element );

		this.fDesc = new OO.ui.Widget( { classes: [ 'cbu-desc-wrap' ] } );
		this.fDesc.$element.append( this.$descList );

		// A calendar cannot express "2026-07-10 (released)", "1890s", "circa
		// 1935" or an {{Other date}} template, and Commons descriptions are full
		// of all four. The picker stays for the common case and hands over to a
		// plain field when the date is not a day.
		// One date field, always free text, with a calendar beside it that only
		// fills it in. Making the two mutually exclusive was the wrong shape:
		// it put a toggle in the row's toolbar, where a button that reads "Type
		// it freely" looks like it governs the whole form, and it forced a
		// choice on someone who wants the calendar for the day and the words
		// for what follows, "2026-07-10 (released)" is both.
		this.fDate = new OO.ui.TextInputWidget( {
			value: m.date || '',
			// No decade among the examples. It offered 1890s, which the filter
			// in restrictDateInput turns into the year 1890 as it is typed, so
			// following the example published the wrong date. A decade is the
			// decade form of the other date template, and dateProblem names it
			// to whoever types one.
			placeholder: '2026-07-10 or 2026-07-10 (released)'
		} );
		this.fDate.on( 'change', onChange( 'date', function () {
			return row.fDate.getValue();
		} ) );

		// A calendar ICON, not a second text box. mw.widgets.DateInputWidget
		// draws its own input, so putting it beside ours produced exactly what
		// it looked like: two fields for one date.
		// CalendarWidget is the one OOUI widget here that does not answer to
		// setValue/getValue: its API is a `date` config with setDate/getDate,
		// and only null clears the selection, an empty string is an invalid
		// date, which it ignores.
		this.fCalendar = new mw.widgets.CalendarWidget( { date: isoDate( m.date ) || null } );
		this.fDatePick = new OO.ui.PopupButtonWidget( {
			icon: 'calendar',
			framed: false,
			title: 'Pick a day',
			$overlay: overlay || true,
			popup: {
				$content: this.fCalendar.$element,
				padded: false,
				align: 'forwards'
			}
		} );
		this.fCalendar.on( 'change', function () {
			// setDate() emits 'change' as well, so without this a bulk copy
			// would run the picking logic and shut a popup nobody opened.
			if ( row.syncingCalendar ) {
				return;
			}
			var day = row.fCalendar.getDate();
			if ( !day ) {
				return;
			}
			row.fDatePick.getPopup().toggle( false );
			// Keep whatever was written after the date. Picking 10 July for
			// "2026-01-01 (released)" should leave "(released)" alone.
			var rest = String( row.fDate.getValue() || '' )
				.replace( /^\s*\d{4}-\d{2}-\d{2}\s*/, '' ).trim();
			row.fDate.setValue( rest ? day + ' ' + rest : day );
		} );

		var spec = templateSpec( templateFor( job ) );

		// A list of four was a limit as long as it was a dropdown. It is a
		// combo box now: the four are still one click away, and any other
		// template on Commons can be typed, which is what makes the code tab
		// and the fields able to say the same thing.
		var templateAtBuild = templateFor( job );
		this.fTemplate = new OO.ui.ComboBoxInputWidget( {
			options: Object.keys( TEMPLATES ).map( function ( key ) {
				return { data: key, label: TEMPLATES[ key ].label };
			} ),
			value: templateAtBuild,
			$overlay: overlay || true
		} );
		this.fTemplateField = new OO.ui.FieldLayout( this.fTemplate, {
			label: 'Description template', align: 'top',
			help: 'Any template on Commons, not only the four offered. It is ' +
				'looked up as you type and checked before it can be published.'
		} );
		this.fTemplate.$input.attr( { maxlength: 100, autocomplete: 'off' } );
		var templateSearch = null;
		this.fTemplate.on( 'change', function ( value ) {
			// A template name is a page title, so the characters MediaWiki
			// cannot put in one never get typed into it.
			var clean = String( value || '' ).replace( /[{}|[\]<>#]/g, '' );
			if ( clean !== value ) {
				row.fTemplate.setValue( clean );
				return;
			}
			m.template = clean.trim();
			job.editedAt = Date.now();
			saveJob( job );
			row.refreshPreview();
			// Suggestions come from the wiki's own prefix search, debounced:
			// one request per pause in the typing, not one per letter.
			clearTimeout( templateSearch );
			templateSearch = setTimeout( function () {
				searchTemplates( clean ).then( function ( names ) {
					if ( row.built && row.fTemplate.getValue().trim() === clean.trim() ) {
						row.fTemplate.setOptions( names.map( function ( name ) {
							return { data: name, label: name };
						} ) );
					}
				} );
			}, 250 );
		} );
		function checkTemplateExists() {
			var name = templateFor( job );
			checkTemplatesExist( [ name ] ).then( function ( known ) {
				// No answer changes nothing, see recordTemplateAnswer().
				if ( !row.built || templateFor( job ) !== name ||
					known[ templateKey( name ) ] === undefined ) {
					return;
				}
				var missing = applyTemplateAnswer( job, known ).missing;
				row.fTemplate.setValidityFlag( !missing );
				row.fTemplateField.setNotices( missing ? [
					'Commons has no Template:' + name + ', so this file is held ' +
					'back. The file page would show a red link instead of a ' +
					'description block.'
				] : [] );
				row.refreshStatus();
			} );
		}
		this.checkTemplateExists = checkTemplateExists;
		checkTemplateExists();
		// The template decides what the fields are called and which parameters
		// exist, so the form has to be asked again, but not on every
		// keystroke, which would take the focus away mid-word.
		function templateSettled() {
			if ( templateFor( job ) !== templateAtBuild ) {
				row.rebuildForm();
				return;                      // the rebuilt form checks it itself
			}
			checkTemplateExists();
		}
		this.fTemplate.on( 'enter', templateSettled );
		this.fTemplate.getMenu().on( 'choose', templateSettled );
		this.fTemplate.$input.on( 'blur', templateSettled );

		this.fSource = new OO.ui.TextInputWidget( { value: m.source } );
		this.fSource.on( 'change', onChange( 'source', function () {
			return row.fSource.getValue();
		} ) );

		this.fAuthor = new OO.ui.TextInputWidget( { value: m.author } );
		this.fAuthor.on( 'change', onChange( 'author', function () {
			return row.fAuthor.getValue();
		} ) );

		this.fLicense = new OO.ui.DropdownInputWidget( {
			options: licenseOptionsFor( m.license ), value: m.license,
			$overlay: overlay || true
		} );
		this.fLicense.on( 'change', function () {
			// syncFields writes the dropdown from the metadata, and OOUI answers
			// a licence its list does not offer by choosing the first entry and
			// saying so. Found 2026-10-23. A licence kept from a file that is no
			// longer in the list, copied onto open rows, was written back on
			// each of them as the first licence of the list, which was neither
			// theirs nor the copied one. syncFields does the rest of this itself.
			if ( row.syncing ) {
				return;
			}
			m.license = row.fLicense.getValue();
			row.licenseCustomField.toggle( m.license === CUSTOM_LICENSE );
			job.editedAt = Date.now();
			saveJob( job );
			row.refreshStatus();
			row.refreshPreview();
			row.checkCustomLicense();        // it matters only now that it is used
		} );

		this.fLicenseCustom = new OO.ui.TextInputWidget( {
			value: m.licenseCustom || '',
			placeholder: 'e.g. GJSTU-2.0, or {{GJSTU-2.0}}{{Attribution|QZSS}}'
		} );
		this.fLicenseCustom.on( 'change', onChange( 'licenseCustom', function () {
			return row.fLicenseCustom.getValue();
		} ) );
		this.licenseCustomField = new OO.ui.FieldLayout( this.fLicenseCustom, {
			label: 'Licence template', align: 'top',
			help: 'Any Commons licence template, with or without the braces. ' +
				'Several may be given one after another.'
		} );
		this.licenseCustomField.toggle( m.license === CUSTOM_LICENSE );
		// A licence typed by hand is a template name like any other, and a typo
		// in it is the worst one to make. The file publishes with no usable
		// licence and lands in a deletion category.
		var licenceSearch = null;
		function checkCustomLicense() {
			var typed = row.fLicenseCustom.getValue().trim();
			if ( !typed || m.license !== CUSTOM_LICENSE ) {
				row.licenseCustomField.setNotices( [] );
				row.fLicenseCustom.setValidityFlag( true );
				return;
			}
			// Read as the page reads it, so a box with nothing in it the page
			// could use says why, and the names asked about are the ones
			// checkTemplates() asks about for the rows nobody has opened.
			var parsed = customLicence( typed );
			if ( parsed.problem ) {
				row.fLicenseCustom.setValidityFlag( false );
				row.licenseCustomField.setNotices( [ parsed.problem ] );
				return;
			}
			checkTemplatesExist( parsed.names.map( templateNamespaceName ).filter( Boolean ) )
				.then( function ( known ) {
				if ( !row.built || row.fLicenseCustom.getValue().trim() !== typed ) {
					return;
				}
				// On the file, not only on the field, or the queue cannot hold
				// it. No answer changes nothing, see recordLicenceAnswer().
				var answer = applyLicenceAnswer( job, known ),
					missing = answer.missing;
				row.fLicenseCustom.setValidityFlag( !missing.length );
				row.licenseCustomField.setNotices( missing.length ? [
					'Commons has no ' + missing.map( function ( name ) {
						return 'Template:' + name;
					} ).join( ' or ' ) + ', so this file is held back. A file ' +
					'published with a licence that does not exist counts as ' +
					'having no licence at all.'
				] : [] );
				if ( answer.changed ) {
					row.refreshStatus();
				}
			} );
		}
		this.fLicenseCustom.on( 'change', function () {
			clearTimeout( licenceSearch );
			licenceSearch = setTimeout( checkCustomLicense, 400 );
		} );
		this.checkCustomLicense = checkCustomLicense;
		checkCustomLicense();

		// The same widget UploadWizard depends on, so the autocomplete, the
		// red-link warning and the keyboard behaviour are identical.
		//
		// It gets its OWN mw.Api on purpose. The widget calls this.api.abort()
		// on every search and again in clearInput(), and mw.Api#abort() kills
		// every pending request on that instance, sharing the queue's api
		// would mean that typing a category, or picking one, aborts the uploads
		// running at that moment.
		this.fCats = new mw.widgets.CategoryMultiselectWidget( {
			api: new mw.Api(),
			// Menus inside a dialog are clipped by its scroll container unless
			// they are rendered in the dialog's overlay.
			$overlay: overlay || true
		} );
		this.fCats.setValue( m.categories || [] );
		this.fCats.on( 'change', onChange( 'categories', function () {
			return row.fCats.getValue();
		} ) );
		// What the categories suggest it depicts follows them.
		this.fCats.on( 'change', function () {
			row.drawDepictsSuggestions();
		} );
		// The strip of categories this batch already uses, hung off the field
		// itself: a FieldsetLayout only takes FieldLayouts, and this belongs
		// under Categories rather than beside it.
		this.$catsUsed = $( '<div>' ).addClass( 'cbu-cats-used' ).hide();
		// Reset with it. rebuildForm() runs buildForm again on the same Row, so
		// a map kept from the previous build would hold buttons that are no
		// longer in the document, and every one of them would be treated as
		// already drawn and never appear again.
		this.catsDrawn = {};
		this.catsField = new OO.ui.FieldLayout( this.fCats, {
			label: 'Categories', align: 'top'
		} );
		this.catsField.$element.append( this.$catsUsed );

		this.fLocation = new OO.ui.TextInputWidget( {
			value: m.location || '', placeholder: 'lat lon, e.g. 10.5 -66.9'
		} );
		// Coordinates are the one field nobody can proofread by reading it.
		// 10.5 -66.9 looks as right as -10.5 66.9, and the only way to know is
		// to look at the map, so the map is one click away, the same click
		// whether or not there is anything to show yet, because looking a place
		// up and reading its coordinates off the URL is how the empty box gets
		// filled in.
		this.mapButtons = [
			{ label: 'Google Maps', css: 'cbu-map-google',
				empty: 'https://www.google.com/maps',
				at: function ( at ) {
					return 'https://www.google.com/maps/search/?api=1&query=' +
						at.lat + ',' + at.lon;
				} },
			{ label: 'OpenStreetMap', css: 'cbu-map-osm',
				empty: 'https://www.openstreetmap.org/',
				at: function ( at ) {
					return 'https://www.openstreetmap.org/?mlat=' + at.lat +
						'&mlon=' + at.lon + '#map=17/' + at.lat + '/' + at.lon;
				} }
		].map( function ( spec ) {
			// Two names in a row of fields is a wall of text where two marks
			// would do. Each gets its own drawing instead: a red pin for the
			// one and a green folded map for the other, told apart by shape as
			// much as by colour, so the difference survives being 20 pixels
			// wide. The label stays for screen readers and for the tooltip;
			// only its ink is taken away.
			var button = new OO.ui.ButtonWidget( {
				label: spec.label, invisibleLabel: true, framed: false,
				icon: 'mapPin', classes: [ spec.css ],
				target: '_blank', href: spec.empty
			} );
			button.$element.attr( 'aria-label', 'Open in ' + spec.label );
			button.spec = spec;
			return button;
		} );
		function refreshMapLinks() {
			var typed = row.fLocation.getValue().trim(),
				at = jobCoords( { meta: { location: typed } } ),
				problem = typed && !at;
			row.mapButtons.forEach( function ( button ) {
				button.setHref( at ? button.spec.at( at ) : button.spec.empty );
				button.setTitle( at ? 'Open these coordinates in ' + button.spec.label :
					'Open ' + button.spec.label + ' to find the place and read its ' +
					'coordinates from the address bar' );
			} );
			row.fLocation.setValidityFlag( !problem );
			var notices = [];
			if ( problem ) {
				notices.push( 'Coordinates are two numbers: latitude then ' +
					'longitude, as in 10.5 -66.9. "' + typed + '" is not a pair ' +
					'Commons can read, so no {{Location}} would be published at all.' );
			} else if ( exifCoordEdits( job ) ) {
				// An automatic edit to somebody's file has to be visible before
				// it happens, not discovered afterwards.
				notices.push( ( job.exifNow || {} ).coords ?
					'Also written into the photo itself, which currently says ' +
						job.exifNow.coords + '.' :
					'Also written into the photo itself, which carries none.' );
			}
			row.locationField.setNotices( notices );
		}
		this.refreshMapLinks = refreshMapLinks;
		var locationGroup = new OO.ui.Widget( { classes: [ 'cbu-location-group' ] } );
		locationGroup.$element.append( this.fLocation.$element );
		this.mapButtons.forEach( function ( button ) {
			locationGroup.$element.append( button.$element );
		} );
		this.locationField = new OO.ui.FieldLayout( locationGroup, {
			label: 'Location', align: 'top', classes: [ 'cbu-narrow' ],
			help: 'Published as {{Location}}, and written into the photo itself ' +
				'when the photo says something different.'
		} );

		// UploadWizard has this and we did not, although buildWikitext has
		// always emitted it: free wikitext appended after the licence, for the
		// templates a batch happens to need.
		this.fExtra = new OO.ui.MultilineTextInputWidget( {
			value: m.extra || '', rows: 2, autosize: true,
			placeholder: 'any extra wikitext, e.g. {{Panorama}} or a source template'
		} );
		this.fExtra.on( 'change', onChange( 'extra', function () {
			return row.fExtra.getValue();
		} ) );
		this.fLocation.on( 'change', onChange( 'location', function () {
			return row.fLocation.getValue();
		} ) );
		this.fLocation.on( 'change', function () {
			syncExifCoords( job );
			row.updateNearbyVisibility();
			row.refreshStatus();
			refreshMapLinks();
		} );
		refreshMapLinks();

		this.$nearby = $( '<div>' ).addClass( 'cbu-nearby' ).hide();
		var nearbyToggle = new OO.ui.ButtonWidget( {
			label: 'Nearby subjects with no image', framed: false, icon: 'mapPin'
		} );
		this.nearbyToggle = nearbyToggle;
		nearbyToggle.on( 'click', function () {
			if ( row.$nearby.is( ':visible' ) ) {
				row.$nearby.hide();
				// A published row kept on the list for this strip can go now.
				tidySoon();
				return;
			}
			row.$nearby.show();
			if ( row.nearbyLoaded ) {
				return;
			}
			// The point the answer is about. One that arrives after the
			// location has moved belongs to a list nobody asked for any more.
			var asked = nearbyKey( jobCoords( job ) );
			row.nearbyLoaded = true;
			row.nearbyFor = asked;
			row.$nearby.text( 'Asking Wikidata…' );
			findNearby( job ).then( function ( items ) {
				if ( !row.nearbyLoaded || row.nearbyFor !== asked ) {
					return;
				}
				row.renderNearby( items );
				if ( !items.length ) {
					row.checkHemisphere();
				}
			}, function () {
				if ( !row.nearbyLoaded || row.nearbyFor !== asked ) {
					return;
				}
				row.nearbyLoaded = false;    // let the next click try again
				row.$nearby.text( 'The Wikidata query service did not answer. ' +
					'Try again in a moment.' );
			} );
		} );

		var dateGroup = new OO.ui.Widget( { classes: [ 'cbu-date-group' ] } );
		dateGroup.$element.append( this.fDate.$element, this.fDatePick.$element );
		this.dateField = new OO.ui.FieldLayout( dateGroup, {
			label: templateSpec( templateFor( job ) ).labels.date, align: 'top',
			help: 'Written as it should appear. The calendar fills in a day.'
		} );
		function checkDate() {
			var problem = dateProblem( row.fDate.getValue() );
			// Only a refusal marks the field wrong. A notice is said and the
			// value stands, so painting the box red for one contradicted it:
			// a scan dated 1930, or a camera an hour ahead, would have sat in
			// red for the rest of the session over something deliberate.
			row.fDate.setValidityFlag( !( problem && problem.hard ) );
			row.dateField.setNotices( problem ? [ problem.message ] : [] );
		}
		this.fDate.on( 'change', checkDate );
		// Under row.syncing the date is arriving from the metadata, a copy or
		// the code tab, and is not something to filter as typing.
		restrictDateInput( this.fDate, checkDate, function () {
			return row.syncing;
		} );
		this.checkDate = checkDate;
		checkDate();

		var spec2 = templateSpec( templateFor( job ) );

		// One caption per language of the description, see fileCaptions().
		// Its lines are kept from one drawing to the next, see drawCaptions().
		this.$capList = $( '<div>' ).addClass( 'cbu-desc-list' );
		this.capRows = {};
		this.fCaption = new OO.ui.Widget( { classes: [ 'cbu-desc-wrap' ] } );
		this.fCaption.$element.append( this.$capList );
		var captionHelp = 'A short line in each language of the description, ' +
			'given to the file as its caption once it is published. It is the ' +
			'first line of the description, all of it when it fits in 250 ' +
			'characters and otherwise cut where its first sentence ends or at a ' +
			'comma, and it follows the description until you change it here. A ' +
			'caption cannot hold links or templates, and like every caption on ' +
			'Commons it is published under CC0. A page written by hand, or a new ' +
			'version of a file already on Commons, gets no caption from here, ' +
			'and Settings can switch captions off.';
		this.captionField = helpOnHover( new OO.ui.FieldLayout( this.fCaption, {
			label: 'Caption', align: 'top', classes: [ 'cbu-wide' ], help: captionHelp } ),
		captionHelp );

		// What it depicts, items of Wikidata, given to the file with its
		// captions once it is published, see writeStructured().
		this.depLines = {};
		// Not set back to 0 by a rebuild, or the answer to a question asked
		// before it would be taken for the answer to the one asked after.
		this.depictsAsked = this.depictsAsked || 0;
		this.$depList = $( '<div>' ).addClass( 'cbu-dep-list' );
		this.fDepictsSearch = depictsLookup( {
			placeholder: 'Search Wikidata for what it shows', icon: 'search',
			$overlay: overlay || true
		} );
		this.fDepictsSearch.on( 'pick', function ( item ) {
			row.addDepicts( item );
		} );
		this.$depSuggest = $( '<div>' ).addClass( 'cbu-cats-used cbu-dep-suggest' ).hide();
		this.fDepicts = new OO.ui.Widget( { classes: [ 'cbu-desc-wrap' ] } );
		this.fDepicts.$element.append( this.$depList, this.fDepictsSearch.$element,
			this.$depSuggest );
		var depictsHelp = 'What the file shows, as items of Wikidata, given to it once ' +
			'it is published. Type to search Wikidata, or press a subject its ' +
			'categories suggest. The star marks the main subject, which Commons ' +
			'calls prominent. A new version of a file already on Commons keeps ' +
			'what it has, and Settings can switch this field off.';
		this.depictsField = helpOnHover( new OO.ui.FieldLayout( this.fDepicts, {
			label: 'Depicts', align: 'top', classes: [ 'cbu-wide' ], help: depictsHelp } ),
		depictsHelp );

		// What actually changes from one file to the next.
		this.fieldset = new OO.ui.FieldsetLayout( {
			classes: [ 'cbu-fields' ],
			items: [
				this.nameField,
				new OO.ui.FieldLayout( this.fDesc, {
					label: 'Description', align: 'top', classes: [ 'cbu-wide' ],
					help: 'The small box is the language code. Add a line for ' +
						'each language this file is described in.' } ),
				this.captionField,
				this.catsField,
				// Under the categories, whose subjects it suggests.
				this.depictsField,
				this.dateField
			]
		} );

		// What the batch settings already answered, shown only when this file
		// differs from the rest.
		this.moreFields = new OO.ui.FieldsetLayout( {
			classes: [ 'cbu-fields' ],
			items: [
				this.fTemplateField,
				new OO.ui.FieldLayout( this.fSource, { label: 'Source', align: 'top' } ),
				new OO.ui.FieldLayout( this.fAuthor, {
					label: spec2.labels.author, align: 'top' } ),
				new OO.ui.FieldLayout( this.fLicense, { label: 'Licence', align: 'top' } ),
				this.licenseCustomField,
				this.locationField,
				new OO.ui.FieldLayout( this.fExtra, {
					label: 'Other information', align: 'top' } )
			]
		} );
		// Every other parameter of the template, whatever it happens to be
		// called. Nothing here is hard-coded: the list is whatever this file
		// carries, plus whatever the template documents about itself.
		this.paramFields = new OO.ui.FieldsetLayout( {
			classes: [ 'cbu-fields' ],
			label: 'Parameters of {{' + templateAtBuild + '}}'
		} );
		this.paramWidgets = {};
		this.addParamField = function ( param, value ) {
			var key = String( param || '' ).trim();
			if ( !key || coreParams( spec )[ key.toLowerCase() ] ) {
				return null;                 // a field already asks for this one
			}
			if ( row.paramWidgets[ key ] ) {
				if ( value ) {
					row.paramWidgets[ key ].setValue( value );
				}
				return row.paramWidgets[ key ];
			}
			var input = new OO.ui.TextInputWidget( { value: value || '' } );
			input.on( 'change', function () {
				var params = m.params || ( m.params = {} ),
					typed = input.getValue();
				if ( typed.trim() ) {
					params[ key ] = typed;
				} else {
					delete params[ key ];
				}
				clearError( job );
				job.editedAt = Date.now();
				saveJob( job );
				row.refreshPreview();
				row.refreshStatus();
			} );
			row.paramWidgets[ key ] = input;
			row.paramFields.addItems( [ new OO.ui.FieldLayout( input, {
				label: key, align: 'top'
			} ) ] );
			if ( row.refreshParamOptions ) {
				row.refreshParamOptions();   // it is a field now, not an offer
			}
			return input;
		};
		// ONLY the parameters this file actually carries. A template's other
		// parameters are not fields waiting to be filled in: {{Artwork}}
		// documents thirty of them, and showing thirty empty boxes on every
		// row buries the four that change from file to file. One appears when
		// the code gives it a value, or when it is asked for by name below.
		Object.keys( m.params || {} ).forEach( function ( param ) {
			row.addParamField( param, m.params[ param ] );
		} );

		this.fNewParam = new OO.ui.ComboBoxInputWidget( { $overlay: overlay || true } );
		this.fNewParam.$input.attr( {
			placeholder: 'another parameter, e.g. permission', autocomplete: 'off'
		} );
		// Only the ones that are NOT on screen already. Offering "description"
		// in a list headed "add a parameter", when description is the second
		// box of the form, is offering to do something that cannot be done.
		this.paramDocs = ( spec.tail || [] ).map( function ( param ) {
			return { name: param, label: param };
		} );
		function refreshParamOptions() {
			var core = coreParams( spec );
			row.fNewParam.setOptions( row.paramDocs.filter( function ( doc ) {
				return !row.paramWidgets[ doc.name ] && !core[ doc.name.toLowerCase() ];
			} ).map( function ( doc ) {
				return { data: doc.name, label: doc.label || doc.name };
			} ) );
		}
		this.refreshParamOptions = refreshParamOptions;

		/** Why this name cannot be added, or null. */
		function paramTaken( name ) {
			var core = coreParams( spec )[ name.toLowerCase() ];
			if ( core ) {
				return 'The form already asks for ' + name + ': it is the ' +
					core + ' field above.';
			}
			if ( row.paramWidgets[ name ] ) {
				return name + ' is already one of the fields below.';
			}
			return null;
		}

		var addParam = new OO.ui.ButtonWidget( {
			label: 'Add', framed: false, icon: 'add'
		} );
		function addTypedParam() {
			var typed = row.fNewParam.getValue().trim();
			if ( !typed ) {
				return;
			}
			var taken = paramTaken( typed );
			if ( taken ) {
				mw.notify( taken, { type: 'warn' } );
				// Take them to the field that already exists rather than
				// leaving them looking for it.
				if ( row.paramWidgets[ typed ] ) {
					row.paramWidgets[ typed ].focus();
					row.fNewParam.setValue( '' );
				}
				return;
			}
			var input = row.addParamField( typed, ( m.params || {} )[ typed ] || '' );
			row.fNewParam.setValue( '' );
			if ( input ) {
				input.focus();
			}
		}
		addParam.on( 'click', addTypedParam );
		this.fNewParam.on( 'enter', addTypedParam );
		this.fNewParam.getMenu().on( 'choose', addTypedParam );
		refreshParamOptions();
		var newParamGroup = new OO.ui.Widget( { classes: [ 'cbu-new-param' ] } );
		newParamGroup.$element.append( this.fNewParam.$element, addParam.$element );
		this.paramFields.addItems( [ new OO.ui.FieldLayout( newParamGroup, {
			align: 'top', label: 'Add a parameter of this template'
		} ) ] );

		// What the wiki says this template takes, used to SUGGEST names in that
		// box rather than to put boxes on the screen. It arrives late and only
		// ever adds suggestions, so a slow or undocumented template costs
		// nothing.
		templateParamDocs( templateAtBuild ).then( function ( docs ) {
			if ( !row.built || templateFor( job ) !== templateAtBuild || !docs.length ) {
				return;
			}
			row.paramDocs = docs.map( function ( doc ) {
				return { name: doc.name,
					label: doc.name + ( doc.required ? ' (required)' : '' ) };
			} );
			refreshParamOptions();
		} );

		// The advanced half of the form is one thing, shown or hidden together.
		this.$moreBox = $( '<div>' ).addClass( 'cbu-more-box' )
			.append( this.moreFields.$element, this.paramFields.$element )
			.toggle( !!( settings && settings.showAllFields ) );

		var moreToggle = new OO.ui.ButtonWidget( {
			// Named after what it opens. It used to be called "Fields that come
			// from the batch settings", and that screen was merged into the
			// presets months ago, so the label pointed at nothing. It is also
			// the control RoyZuo could not find "other information" behind on
			// 2026-09-19: he was looking for a field and the label offered him
			// a place he had never been.
			label: 'Source, author, licence, location, other information',
			framed: false, icon: 'ellipsis',
			title: 'Source, author, licence, location and other information. ' +
				'This opens them on every row and is remembered, so a field ' +
				'you need on one file is there for the rest of the batch and ' +
				'for the next one.'
		} );
		moreToggle.on( 'click', function () {
			if ( !settings ) {
				row.$moreBox.toggle();       // the page has not answered yet
				return;
			}
			settings.showAllFields = !settings.showAllFields;
			applySettings();                 // every row, not only this one
			// The same choice has a checkbox in Settings, and that panel is
			// filled once at start-up, so it has to be told. ONE box, not
			// fillSettingsForm(), which also redraws the licence list and
			// would throw away a licence the user was in the middle of
			// editing on the other screen.
			if ( dialog && dialog.syncFieldsBox ) {
				dialog.syncFieldsBox();
			}
			// Through the panel's own timer when there is one, so a toggle and
			// a settings edit inside the same two seconds are one write to
			// Commons rather than two racing each other.
			if ( dialog && dialog.scheduleSettingsSave ) {
				dialog.scheduleSettingsSave();
			} else {
				saveSettingsSoon();
			}
		} );
		this.moreToggle = moreToggle;

		// Making a preset out of a file used to be "save the first one's fields
		// as a preset", from a menu, which meant ticking the right file first
		// and knowing that only the first tick counted. The fields it saves
		// are on this screen, under this button, on the file being looked at.
		var presetFromThis = new OO.ui.ButtonWidget( {
			label: 'Save as preset', framed: false, icon: 'bookmark',
			title: 'Open a new preset filled in from this file. Nothing is ' +
				'saved until you name it and press Save, and the file itself ' +
				'is not changed.'
		} );
		presetFromThis.on( 'click', function () {
			if ( dialog && dialog.presetFromFields ) {
				dialog.presetFromFields( row.job.meta, row.panel.$element );
			}
		} );

		var tools = new OO.ui.HorizontalLayout( {
			classes: [ 'cbu-row-tools' ],
			items: [ moreToggle, nearbyToggle, presetFromThis ]
		} );
		this.rowTools = tools;

		// Two ways to describe one file, and only one can be in charge.
		//
		// Editing the source can change anything, including things the fields
		// cannot express, so leaving the fields active beside it would mean two
		// disagreeing accounts of the same page. Choosing "Edit code" therefore
		// takes over: the fields are put away and the code IS the page. Going
		// back rebuilds the page from the fields and says so, because that
		// discards whatever was typed.
		this.fRaw = new OO.ui.MultilineTextInputWidget( {
			value: m.raw || buildWikitextFromFields( job ),
			rows: 18, autosize: true, classes: [ 'cbu-raw' ]
		} );
		var rawSettle = null;
		this.fRaw.on( 'change', function () {
			if ( !row.codeMode ) {
				return;
			}
			m.raw = row.fRaw.getValue();
			job.editedAt = Date.now();
			saveJob( job );
			row.refreshStatus();
			// The photograph follows the point the page names, see
			// exifCoordEdits(), and bytes sent ahead with another point have to
			// go again. Found in review on 2026-10-24. Nothing here asked, so a
			// stash made with the old point was published under a page that
			// had moved it or taken it out. Asked once the typing pauses and
			// not on every key, since a coordinate half typed is already a
			// number and each new point drops the stash. Half the settle
			// window, so it always comes before the queue, which waits out the
			// whole window, can publish the file.
			clearTimeout( rawSettle );
			rawSettle = setTimeout( function () {
				syncExifCoords( job );
				row.refreshStatus();
				// And the queue is woken, as going back to Fields wakes it.
				// Found in review on 2026-10-25. Bytes sent ahead with the old
				// point were dropped here and nothing sent them again, so with
				// the queue waiting the file stayed unsent until some other edit
				// happened to wake it, and the summary went on counting it as
				// sent. What is still being typed is held by the settle window,
				// see notReadyReason() and stashEligible().
				pump();
			}, SETTLE_MS / 2 );
		} );

		this.codeNotice = new OO.ui.MessageWidget( { type: 'notice', label:
			'This file is described by the code below, and the fields are not ' +
			'used for it while this tab is chosen. Going back to Fields reads ' +
			'this page into them: the template, its parameters, the licence, ' +
			'the categories and anything else it carries.' } );

		this.codePanel = new OO.ui.FieldsetLayout( {
			items: [ new OO.ui.FieldLayout( this.fRaw, { align: 'top', label: ' ' } ) ]
		} );
		this.codePanel.$element.prepend( this.codeNotice.$element );

		this.codeMode = !!( m.raw || '' ).trim();

		this.tabs = new OO.ui.ButtonSelectWidget( {
			classes: [ 'cbu-tabs' ],
			items: [
				new OO.ui.ButtonOptionWidget( { data: 'fields', label: 'Fields' } ),
				new OO.ui.ButtonOptionWidget( { data: 'code', label: 'Edit code' } )
			]
		} );
		this.tabs.selectItemByData( this.codeMode ? 'code' : 'fields' );
		this.tabs.on( 'choose', function ( item ) {
			var wantCode = item.getData() === 'code';
			if ( wantCode === row.codeMode ) {
				return;
			}
			if ( wantCode ) {
				// Seed from the fields so it is an edit, not a blank page.
				m.raw = row.fRaw.getValue().trim() || buildWikitextFromFields( job );
				row.fRaw.setValue( m.raw );
			} else {
				// The page is read back into the fields rather than thrown
				// away. Whatever template it uses becomes the template, and
				// every parameter it carries becomes a field, so an edit made
				// in the code can go on being edited in the form.
				var parsed = fieldsFromWikitext( row.fRaw.getValue(), m );
				$.extend( m, parsed.meta );
				m.raw = '';
				row.codeMode = false;
				job.editedAt = Date.now();
				// The page can move the coordinates or take them out, and bytes
				// already sent ahead still carry whatever the old ones wrote
				// into the photograph. Every other way of changing a location
				// already did this.
				syncExifCoords( job );
				saveJob( job );
				row.rebuildForm();           // the whole form may be different now
				row.refreshStatus();
				pump();
				if ( parsed.lost.length ) {
					mw.notify( 'Read back into the fields: ' + parsed.read.join( ', ' ) +
						'. But ' + parsed.lost.join( '; ' ) + '.',
						{ type: 'warn', autoHide: false } );
				} else {
					mw.notify( 'Read back into the fields: ' + parsed.read.join( ', ' ) + '.' );
				}
				return;
			}
			row.codeMode = wantCode;
			job.editedAt = Date.now();
			saveJob( job );
			row.applyMode();
			row.refreshStatus();
		} );

		// Three columns, and not one of them is a stretched form. The evidence
		// against multi-column forms is about FIELDS competing for the reading
		// path; a picture and the generated page are not fields. So the single
		// column of inputs keeps its sane width, and the space that was empty
		// beside it now holds the two things that genuinely want to be big. The
		// photograph being described, and the wikitext about to be published.
		this.$big = $( '<img>' ).addClass( 'cbu-big-thumb' ).hide();
		this.$imageCol = $( '<div>' ).addClass( 'cbu-col-image' );
		if ( this.objectUrl && !this.thumbFailed ) {
			this.$big.attr( 'src', this.objectUrl ).show();
		} else {
			this.$imageCol.addClass( 'cbu-no-image' );
		}
		this.body.$element.append(
			$( '<div>' ).addClass( 'cbu-body-cols' ).append(
				this.$imageCol.append( this.$big ),
				$( '<div>' ).addClass( 'cbu-col-form' ).append(
					this.tabs.$element,
					$( '<div>' ).addClass( 'cbu-tab-fields' ).append(
						this.fieldset.$element,
						this.$moreBox,
						tools.$element,
						this.$nearby
					),
					$( '<div>' ).addClass( 'cbu-tab-code' ).append(
						this.codePanel.$element
					)
				)
			)
		);
		this.built = true;
		this.drawCaptions();
		this.drawDepicts();
		this.applyMode();
		this.updateNearbyVisibility();
		this.renderCategoriesUsed( catsUsedList );
		refreshCategoriesUsed();             // in case this row is the first

		this.applyVisibility();
	};

	/**
	 * Offer the categories this batch already uses, as buttons.
	 *
	 * Updated IN PLACE: a name already drawn only has its state flipped, a new
	 * one is appended at the end, and nothing is reordered or taken away while
	 * the row lives. A button that moves out from under the pointer while
	 * somebody is clicking down a small batch is worse than no button, and
	 * stable positions are the thing this tool was thanked for.
	 *
	 * @param {string[]} list From batchCategories()
	 */
	Row.prototype.renderCategoriesUsed = function ( list ) {
		if ( !this.built || !this.$catsUsed ) {
			return;
		}
		var row = this,
			drawn = this.catsDrawn || ( this.catsDrawn = {} ),
			mine = {};
		this.fCats.getValue().forEach( function ( name ) {
			mine[ templateKey( name ) ] = true;
		} );
		// Not a category only this file carries, which its box shows
		// already. Reported on 2 November 2026: every category chosen came
		// back as a grey button right under it. One that another file
		// carries too stays, quiet, as below.
		var wanted = ( list || [] ).filter( function ( name ) {
			var key = templateKey( name );
			return !mine[ key ] || ( catsUsedCount[ key ] || 0 ) > 1;
		} );
		var live = {};
		wanted.forEach( function ( name ) {
			var key = templateKey( name ),
				$button = drawn[ key ];
			live[ key ] = true;
			if ( !$button ) {
				$button = $( '<button>' ).attr( 'type', 'button' )
					.addClass( 'cbu-cat-chip' ).text( name )
					.on( 'click', function () {
						row.addCategory( name );
					} );
				drawn[ key ] = $button;
				row.$catsUsed.append( $button );
			}
			// A chip already on this file stays on screen and goes quiet,
			// rather than being taken away, so the strip does not reflow under
			// the pointer as it is used.
			$button.prop( 'disabled', !!mine[ key ] ).attr( 'title', mine[ key ] ?
				'Already on this file' : 'Add this category to this file' );
		} );
		// A name no file in the queue carries any more is taken out, which is
		// also what keeps the strip to CATS_USED_MAX. Appending only would
		// have grown it to every category the batch ever used, each with the
		// disabled state and the tooltip it happened to have when it left.
		Object.keys( drawn ).forEach( function ( key ) {
			if ( !live[ key ] ) {
				drawn[ key ].remove();
				delete drawn[ key ];
			}
		} );
		this.$catsUsed.toggle( wanted.length > 0 &&
			( !settings || settings.reuseCategories !== false ) );
	};

	/**
	 * Put one category on this file, from the reuse strip.
	 *
	 * The write is done by hand under the syncing guard instead of being left
	 * to the widget's own 'change' event. setValue() on a TagMultiselectWidget
	 * clears its items before adding them back, and each step emits 'change',
	 * so the handler would first store an EMPTY category list on the job and
	 * save it, with the real list arriving only afterwards. A reload inside
	 * that window would have published the file with no categories at all.
	 *
	 * @param {string} name
	 */
	Row.prototype.addCategory = function ( name ) {
		var job = this.job,
			key = templateKey( name ),
			already = this.fCats.getValue().some( function ( have ) {
				return templateKey( have ) === key;
			} );
		if ( already ) {
			return;
		}
		var next = this.fCats.getValue().concat( [ name ] );
		this.syncing = true;
		try {
			this.fCats.setValue( next );
		} finally {
			this.syncing = false;
		}
		job.meta.categories = this.fCats.getValue();
		clearError( job );
		job.editedAt = Date.now();
		saveJob( job );
		this.refreshPreview();
		this.refreshStatus();
		refreshCategoriesUsed();
		pump();
	};

	/**
	 * Hide the lookup unless there is somewhere to look. Coordinates can arrive
	 * later, from the EXIF section, so this is re-run whenever they change.
	 */
	Row.prototype.updateNearbyVisibility = function () {
		if ( !this.nearbyToggle ) {
			return;
		}
		var at = jobCoords( this.job ),
			has = !!at && canBeP18( this.job );
		this.nearbyToggle.toggle( has );
		// What the strip holds was asked about one point. Found 2026-10-17. A
		// location typed over another, or copied in from another row, left the
		// old point's list on screen, reopening the strip showed it again
		// without asking, and its buttons offered this photograph to items
		// near a place it was not taken. Nothing is asked here, since this
		// runs on every keystroke. The next opening asks. Compared the way the
		// cache is keyed, so that an edit too small to move the answer keeps it.
		if ( this.nearbyLoaded && this.nearbyFor !== nearbyKey( at ) ) {
			this.$nearby.hide().empty();
			this.nearbyLoaded = false;
			this.nearbyButtons = [];
		}
		if ( !has ) {
			this.$nearby.hide();
			this.nearbyLoaded = false;       // look again if coordinates appear
		}
	};

	/**
	 * List what stands near this photograph and still has no picture on
	 * Wikidata, with a button that fills the gap once the file is published.
	 *
	 * @param {Object[]} items
	 */
	Row.prototype.renderNearby = function ( items ) {
		var row = this,
			job = this.job;
		this.$nearby.empty();
		// Emptying the strip took its buttons off the screen, an empty answer
		// included.
		this.nearbyButtons = [];
		// An item a file in this batch has just been given to is no longer an
		// item without an image, whatever the cached answer still says.
		items = ( items || [] ).filter( function ( item ) {
			return !imagedItems[ item.qid ];
		} );
		if ( !items.length ) {
			this.$nearby.text( jobCoords( job ) ?
				'Every Wikidata item within ' + ( NEARBY_RADIUS_KM * 1000 ) +
					' m already has an image.' :
				'This file has no coordinates, so there is nothing to look up.' );
			return;
		}
		this.$nearby.append( $( '<div>' ).addClass( 'cbu-nearby-head' ).text(
			plural( items.length, 'nearby item' ) + ' within ' +
			( NEARBY_RADIUS_KM * 1000 ) + ' m ' +
			( items.length === 1 ? 'has' : 'have' ) + ' no image on Wikidata:' ) );
		items.forEach( function ( item ) {
			var use = new OO.ui.ButtonWidget( {
				label: 'Use this file as its image',
				disabled: job.state !== STATES.DONE,
				title: job.state !== STATES.DONE ?
					'Available once the file has been published' : ''
			} );
			// The list is usually opened BEFORE the file is published, so the
			// button has to come alive when that happens rather than staying
			// frozen at the state it was rendered in.
			// Which item this button writes to, so that every OTHER row offering
			// the same item can be put out of action the moment it is taken.
			use.cbuQid = item.qid;
			row.nearbyButtons.push( use );
			use.on( 'click', function () {
				// Never for a video, a sound or a PDF, see canBeP18(), even if
				// the strip was drawn before the name changed.
				if ( !canBeP18( job ) ) {
					return;
				}
				// Asked again as it is pressed, not only when the list was
				// drawn. Found 2026-10-17. A retry pressed after another row
				// had set the item added a second P18 claim, and so did a
				// second row pressed while the first one's write was on its way.
				if ( imagedItems[ item.qid ] ) {
					alreadyImaged( use );
					return;
				}
				if ( p18Writing[ item.qid ] ) {
					mw.notify( 'Another file in this batch is being set as the image ' +
						'of ' + item.label + ' right now.' );
					return;
				}
				p18Writing[ item.qid ] = true;
				use.setDisabled( true ).setLabel( 'Writing…' );
				setP18( item.qid, job.pageTitle || job.meta.filename ).then( function () {
					delete p18Writing[ item.qid ];
					// First, so that this button's own label is still 'Writing…'
					// and it is left for the line below to finish.
					markItemImaged( item.qid );
					use.setLabel( 'Done, P18 set' );
					mw.notify( item.label + ' now points at this file.' );
					// A published row kept on the list for this may go now.
					tidySoon();
				}, function ( code ) {
					delete p18Writing[ item.qid ];
					use.setDisabled( false ).setLabel( 'Failed, try again' );
					mw.notify( 'Wikidata refused the edit: ' + code, { type: 'error' } );
				} );
			} );
			row.$nearby.append( $( '<div>' ).addClass( 'cbu-nearby-item' ).append(
				$( '<a>' ).attr( {
					href: 'https://www.wikidata.org/wiki/' + item.qid,
					target: '_blank'
				} ).text( item.label ),
				$( '<span>' ).addClass( 'cbu-nearby-dist' ).text( ' ' + item.metres + ' m ' ),
				use.$element
			) );
		} );
	};

	/**
	 * Lay the EXIF section out again once the file has actually been read.
	 *
	 * buildForm may run before applyExif() finishes, and it reads job.exifNow
	 * for every value and every removable tag, so an early row showed an empty
	 * editor for a file full of metadata.
	 */
	/**
	 * Lay the whole form out again.
	 *
	 * Used when something changes what the form should ASK. A different
	 * template renames the author field, and the EXIF read arrives after the
	 * row was first drawn.
	 */
	Row.prototype.rebuildForm = function () {
		if ( !this.built ) {
			return;
		}
		// The extra fields are NOT snapshotted here any more. They are a
		// preference now, buildForm opens them from it and applyVisibility
		// keeps every row agreeing about it, and restoring a remembered state
		// on top of that made two authorities for one div.
		var openSections = {
			preview: this.$preview && this.$preview.is( ':visible' )
		};
		// Their menus are not in the row, so emptying it leaves them in the
		// page. Taken out first, while the widgets are still the old ones.
		this.dropMenus();
		this.built = false;
		this.body.$element.empty();
		this.buildForm();
		if ( openSections.preview ) {
			this.$preview.text( buildWikitext( this.job ) ).show();
		}
	};

	/**
	 * Take the menus of this form, and the popup of its calendar, out of the
	 * page.
	 *
	 * OOUI does not draw them inside the row. The combo boxes, the licence
	 * dropdown and the category box put their menu, and the calendar button
	 * its popup, in the overlay the whole page shares, so that the list does
	 * not cut them off as it scrolls. Found 2026-10-23. Emptying the row to
	 * build its form again, or taking the row off the list, left every one of
	 * them there, hidden, and each kept its widget, the row and the file in
	 * memory for as long as the tab stayed open. Every build added another
	 * set, with a language menu for each line of the description. They are
	 * only taken out of the page, not torn down, because a template chosen
	 * from its menu builds the form again from inside that menu's own event,
	 * and the menu goes on to close itself once the event is over.
	 */
	Row.prototype.dropMenus = function () {
		if ( !this.built ) {
			return;                          // never drawn, so nothing went there
		}
		var parts = ( this.descRows || [] ).map( function ( entry ) {
			return entry.lang.getMenu();
		} );
		parts.push(
			this.fTemplate && this.fTemplate.getMenu(),
			this.fNewParam && this.fNewParam.getMenu(),
			this.fLicense && this.fLicense.dropdownWidget.getMenu(),
			this.fCats && this.fCats.getMenu(),
			this.fDatePick && this.fDatePick.getPopup(),
			this.fDepictsSearch && this.fDepictsSearch.getLookupMenu()
		);
		parts.forEach( function ( part ) {
			if ( part ) {
				part.$element.detach();
			}
		} );
	};

	/**
	 * Offer the mirrored coordinates when the ones in the file look wrong.
	 */
	Row.prototype.checkHemisphere = function () {
		var row = this,
			job = this.job,
			at = jobCoords( job );
		if ( !at ) {
			return;
		}
		var asked = nearbyKey( at );
		suspectHemisphere( at ).then( function ( better ) {
			// Dropped, as a late list is, once the strip is about another
			// point. It warned about coordinates the file no longer had.
			if ( !better || !row.nearbyLoaded || row.nearbyFor !== asked ) {
				return;
			}
			// A file already sent cannot be corrected from here. Found
			// 2026-10-17. On a published row whose form was still open, the
			// button rewrote only the copy kept in this browser and said
			// "Corrected in the description and in the file itself", while the
			// page and the photograph on Commons kept the wrong hemisphere.
			var sent = !metaWritable( job );
			var fix = new OO.ui.ButtonWidget( {
				label: 'Use ' + better.lat.toFixed( 6 ) + ' ' + better.lon.toFixed( 6 ),
				flags: [ 'progressive' ]
			} );
			fix.on( 'click', function () {
				// Asked again as it is pressed, because the warning is usually
				// drawn before the file goes and is still there after.
				if ( !metaWritable( job ) ) {
					fix.setDisabled( true );
					mw.notify( 'This file has already been published, so nothing was ' +
						'changed. Its page and the photograph on Commons have to be ' +
						'corrected there.', { type: 'warn' } );
					return;
				}
				var lat = Number( better.lat.toFixed( 6 ) ),
					lon = Number( better.lon.toFixed( 6 ) );
				job.meta.location = lat + ' ' + lon;
				// Correcting the description corrects the file, which is the
				// whole point here: leaving the wrong hemisphere inside the
				// JPEG means the next person to read it re-introduces the error.
				job.editedAt = Date.now();
				syncExifCoords( job );
				saveJob( job );
				row.rebuildForm();
				row.refreshStatus();
				// Bytes sent ahead with the wrong hemisphere have just been
				// dropped, so the queue is woken to send the file again and the
				// summary stops counting it as sent, as going back to Fields
				// does. Found in review on 2026-10-25.
				pump();
				row.nearbyLoaded = false;
				row.$nearby.empty();
				mw.notify( 'Corrected in the description and in the file itself.' );
			} );
			row.$nearby.append(
				new OO.ui.MessageWidget( { type: 'warning', label:
					'There is nothing at all within a kilometre of these coordinates, ' +
					'but ' + plural( better.found, 'item' ) + ' sit at the mirrored ' +
					'longitude. The file most likely records the wrong hemisphere.' +
					( sent ? ' It has already been published, so its page and the ' +
						'photograph on Commons are unchanged and have to be ' +
						'corrected there.' : '' )
				} ).$element
			);
			if ( !sent ) {
				row.$nearby.append(
					$( '<div>' ).addClass( 'cbu-nearby-item' ).append( fix.$element ) );
			}
		} );
	};

	/**
	 * Keep the page panel honest.
	 *
	 * While the page is built from the fields, every edit to a field has to show
	 * up here: this is the only place that says what will actually be published.
	 * Once it is hand-written it is left alone.
	 */
	Row.prototype.refreshPreview = function () {
		if ( !this.fRaw ) {
			return;
		}
		// While the fields are in charge the code view mirrors them, so opening
		// the tab shows the page as it stands rather than something stale.
		if ( !this.codeMode ) {
			this.fRaw.setValue( buildWikitextFromFields( this.job ) );
		}
	};

	/** Show the tab that is in charge, and put the other away. */
	Row.prototype.applyMode = function () {
		if ( !this.built ) {
			return;
		}
		this.body.$element.find( '.cbu-tab-fields' ).toggle( !this.codeMode );
		this.body.$element.find( '.cbu-tab-code' ).toggle( !!this.codeMode );
	};

	Row.prototype.refreshPageState = function () {
		this.applyMode();
	};

	/** Push the model back into the widgets after a bulk copy. */
	Row.prototype.syncForm = function () {
		var m = this.job.meta;
		if ( !this.built ) {
			return;
		}
		this.syncing = true;
		try {
			this.syncFields( m );
		} finally {
			this.syncing = false;
		}
	};

	Row.prototype.syncFields = function ( m ) {
		// The name is arriving from somewhere else, so whatever hashes were
		// typed into the box are not what it says any more. "Name the ticked
		// files" comes through here, and it is the very thing the note asks
		// the reader to go and press.
		this.hashTyped = false;
		// The description boxes and the code box are drawn from the metadata
		// when the form is built, and nothing below sets them. Found
		// 2026-10-23. A copy, or its Undo, that changed the descriptions or the
		// whole page of an open row left the row showing the old ones, on the
		// old tab. The next keystroke in a description wrote the old text back
		// over the copy, and changing tab read the old page into the fields.
		// So the form is built again, as it is for a new template. The
		// descriptions are compared with what the boxes were drawn from or
		// last wrote, not with what they show, so a box just clicked or just
		// added is not taken from under the caret when an EXIF read lands. The
		// code box is compared as its own change handler stores it, so a page
		// emptied by hand does not send the row back to the fields.
		var raw = m.raw || '';
		if ( ( this.codeMode ? this.fRaw.getValue() !== raw : !!raw.trim() ) ||
			JSON.stringify( descriptionList( m ) ) !== this.descDrawn ) {
			this.rebuildForm();
			return;
		}
		this.fName.setValue( m.filename );
		this.fDate.setValue( m.date || '' );
		if ( this.fCalendar ) {
			this.syncingCalendar = true;
			try {
				this.fCalendar.setDate( isoDate( m.date ) || null );
			} finally {
				this.syncingCalendar = false;
			}
		}
		this.fSource.setValue( m.source || '' );
		this.fAuthor.setValue( m.author || '' );
		// Offered first, as buildForm offers it, or the dropdown shows the
		// first licence of the list in place of the one the file now holds.
		this.fLicense.setOptions( licenseOptionsFor( m.license ) );
		this.fLicense.setValue( m.license || '' );
		if ( this.fLicenseCustom ) {
			this.fLicenseCustom.setValue( m.licenseCustom || '' );
			this.licenseCustomField.toggle( m.license === CUSTOM_LICENSE );
			this.checkCustomLicense();
		}
		this.refreshPreview();               // the page panel must follow a copy
		this.fCats.setValue( m.categories || [] );
		this.fLocation.setValue( m.location || '' );
		this.refreshMapLinks();              // a copied location points somewhere else
		this.fExtra.setValue( m.extra || '' );
		// A copy or a preset can bring what it depicts.
		this.drawDepicts();
		// A copy can bring a different template, and with it a different set of
		// parameters. Setting values into widgets that no longer match would
		// show one thing and publish another, so the form is asked again.
		var params = Object.keys( m.params || {} ),
			missing = params.some( function ( param ) {
				return !this.paramWidgets[ param ];
			}, this );
		if ( this.fTemplate && ( this.fTemplate.getValue() !== templateFor( this.job ) ||
			missing ) ) {
			this.rebuildForm();
			return;
		}
		params.forEach( function ( param ) {
			this.paramWidgets[ param ].setValue( m.params[ param ] );
		}, this );
		Object.keys( this.paramWidgets ).forEach( function ( param ) {
			if ( params.indexOf( param ) === -1 ) {
				this.paramWidgets[ param ].setValue( '' );
			}
		}, this );
	};

	Row.prototype.isSelected = function () {
		return this.check.isSelected();
	};

	/* ------------------------------------------------------- copy dialog */

	/**
	 * "Copy to selected": the batch equivalent of UploadWizard's copy-metadata
	 * step, except it runs whenever you want and only over the files you ticked,
	 * which is what a batch shot in several sessions actually needs.
	 *
	 * It is an INLINE panel, not a second dialog, and deliberately so.
	 * OO.ui.confirm() opens its MessageDialog in the GLOBAL window manager
	 * (OO.ui.getWindowManager(), appended to the teleport target), which is not
	 * the manager holding this full-size dialog. The message window then landed
	 * behind this one, invisible, but modal and holding the focus, so the whole
	 * tool looked frozen and only a page reload recovered it. Reported by a user
	 * on 2026-08-13. Staying inside our own dialog removes the failure mode
	 * rather than fighting z-indexes.
	 *
	 * @class
	 */
	function CopyPanel() {
		var self = this;
		this.checks = COPYABLE.map( function ( f ) {
			var box = new OO.ui.CheckboxInputWidget( { selected: !f.off, value: f.key } );
			return { field: f, box: box,
				layout: new OO.ui.FieldLayout( box, {
					label: f.label, align: 'inline',
					help: f.help || undefined
				} ) };
		} );

		// Eleven of the fifteen boxes start ticked, and the common reason to
		// open this panel part way through a batch is to carry ONE field
		// across. RoyZuo reported on 2026-09-19 that he adds
		// {{Personality rights}} to the first file and then has to untick nine
		// or ten boxes one at a time before he can copy it. The set that is
		// left stands until it is changed, because the panel does not re-tick
		// the boxes when it reopens, so his loop becomes clear once, tick the
		// one field, and after that only the copying.
		//
		// The way back is "the usual fields" rather than "all of them". Four
		// of the fifteen are shipped unticked because copying them is
		// normally wrong, the date, the location and what it depicts because
		// they are about the individual photograph, and the whole hand
		// written page because it makes every file below say what this one
		// says. A button that arms all four at once, next to a Copy that acts
		// on a hundred files, buys nothing that ticking four boxes does not.
		function tickEvery( state ) {
			self.checks.forEach( function ( c ) {
				// Only the field boxes. `nameSeries` wears the same kind of
				// box and RENAMES files, and toggle() ticks it deliberately
				// when the selection holds names Commons refuses.
				c.box.setSelected( state === null ? !c.field.off : state );
			} );
		}
		this.tickUsual = new OO.ui.ButtonWidget( {
			label: 'the usual fields', framed: false,
			title: 'Tick the fields that are ticked when this panel is new. ' +
				'The date, the location and the hand written page stay out, ' +
				'because those belong to one photograph rather than to a batch.'
		} );
		this.tickNone = new OO.ui.ButtonWidget( {
			label: 'none', framed: false,
			title: 'Clear every field box, then tick the one field you came ' +
				'to copy. This does not touch "Name, numbered" below.'
		} );
		this.tickUsual.on( 'click', function () {
			tickEvery( null );
		} );
		this.tickNone.on( 'click', function () {
			tickEvery( false );
		} );
		this.$tick = $( '<div>' ).addClass( 'cbu-tick-row' ).append(
			$( '<span>' ).addClass( 'cbu-tick-label' ).text( 'Fields to copy, tick' ),
			this.tickUsual.$element, this.tickNone.$element
		);

		// The destination name is the one thing that CANNOT be copied as it
		// stands: two files may not share a title. What people actually want,
		// and what UploadWizard's own copy does not offer, is the name plus a
		// counter, one good title typed once, then "Museo Alejandro Otero 01",
		// "… 02", "… 03" down the rest of the shoot. It is off by default,
		// because renaming files is not what "copy metadata" says.
		this.nameSeries = new OO.ui.CheckboxInputWidget( { selected: false } );
		this.nameSeriesField = new OO.ui.FieldLayout( this.nameSeries, {
			label: 'Name, numbered: this file becomes 1 and the rest follow',
			align: 'inline',
			// Across both columns. It is not one of the fifteen fields: it
			// renames files, and its label is a sentence rather than a name.
			classes: [ 'cbu-span' ]
		} );

		this.apply = new OO.ui.ButtonWidget( {
			label: 'Copy', flags: [ 'primary', 'progressive' ]
		} );
		this.apply.on( 'click', function () {
			self.run();
		} );
		// The same fields, kept instead of copied. Whatever is ticked above is
		// what a preset is made of, which is the part a preset made from a
		// whole file cannot do: "just the licence and the author" is a useful
		// preset and "everything this photograph happens to say" is not.
		this.keep = new OO.ui.ButtonWidget( {
			label: 'Save as preset', framed: false, icon: 'bookmark',
			title: 'Open a new preset holding the fields ticked above, taken ' +
				'from the file this panel is copying from. Nothing is saved ' +
				'until you name it and press Save.'
		} );
		this.keep.on( 'click', function () {
			self.savePreset();
		} );
		this.cancel = new OO.ui.ButtonWidget( { label: 'Cancel' } );
		this.cancel.on( 'click', function () {
			self.toggle( false );
		} );

		// Where it writes. Copying used to be three doors, and which files were
		// written to was decided by which door you came through: the row button
		// meant "downwards", one menu entry meant "the first ticked file onto
		// the rest", and a third meant "a file on Commons onto the ticked
		// ones". Three rules to remember, and the middle one needed a warning
		// notice to explain itself. There is one door now, the button on the
		// row, and where it writes is asked here, where it can be changed
		// without closing anything.
		this.onto = 'below';
		this.ontoBelow = new OO.ui.RadioOptionWidget( { data: 'below', label: '' } );
		this.ontoTicked = new OO.ui.RadioOptionWidget( { data: 'ticked', label: '' } );
		this.ontoWhat = new OO.ui.RadioSelectWidget( {
			classes: [ 'cbu-copy-onto' ],
			items: [ this.ontoBelow, this.ontoTicked ]
		} );
		this.ontoWhat.on( 'choose', function ( item ) {
			self.onto = item.getData();
			self.labelTargets();
			// Changing the destination changes which names Commons refuses,
			// and the sentence above says the numbering box is ticked because
			// of them. It was only ever ticked at opening, so choosing the
			// other destination left the sentence describing a box that was
			// not ticked, and the files went up under the names that had been
			// refused. It arms the box and never disarms it: a tick that was
			// put there on purpose is not ours to take away.
			if ( self.refusedNames ) {
				self.nameSeries.setSelected( true );
			}
			self.refreshLabels();
		} );
		this.ontoField = new OO.ui.FieldLayout( this.ontoWhat, {
			label: 'Copy onto', align: 'top'
		} );

		// Where it reads is not asked. The panel copies the file of the row it
		// is opened on. Asked for on 2026-10-23. A "Copy from" question in a
		// panel opened from a row was a question in the way, since from a row
		// the answer is that row. See toggle().

		// Two columns. The argument against multi-column forms is about fields
		// competing for the reading path, one answer leading to the next, and
		// fourteen tick boxes are not that: they are a list to scan, and in one
		// column the list was longer than the screen while half the panel sat
		// empty beside it. The panel is at the top of the queue with the file
		// it is about below it, so its height is what costs.
		this.fieldset = new OO.ui.FieldsetLayout( {
			classes: [ 'cbu-two-col' ],
			items: this.checks.map( function ( c ) {
				return c.layout;
			} ).concat( [ this.nameSeriesField ] )
		} );

		this.panel = new OO.ui.PanelLayout( {
			expanded: false, framed: true, padded: true, classes: [ 'cbu-copy-panel' ]
		} );
		// Focusable without being in the tab order, which is what lets the
		// panel take the focus when it opens so the next Tab is inside it and
		// a screen reader reads it out.
		this.panel.$element.attr( 'tabindex', '-1' );
		this.panel.$element.append(
			this.ontoField.$element,
			this.$tick,
			this.fieldset.$element,
			$( '<div>' ).addClass( 'cbu-copy-actions' )
				.append( this.apply.$element, this.keep.$element,
					this.cancel.$element )
		).hide();
	}

	/**
	 * Give a run of files one name and a counter.
	 *
	 * The base is the source's own name with any counter it already carries
	 * taken off, so applying this twice does not produce "Museo 01 02". Each
	 * file keeps its own extension. A batch is often JPEGs with one video in
	 * it. The width of the counter comes from how many files there are, so a
	 * hundred files sort correctly in every list that shows them.
	 *
	 * @param {string} filename
	 * @return {string}
	 */
	function seriesBase( filename ) {
		var name = String( filename || '' ).trim(),
			dot = name.lastIndexOf( '.' ),
			current = dot > 0 ? name.slice( 0, dot ) : name;
		// A name that ends in a date or a year keeps it, see endsInDate().
		if ( endsInDate( current ) ) {
			return current;
		}
		// A name that is ONLY a number keeps it: "01" with the number taken off
		// is nothing at all, and numbering files "1, 2, 3" is a real choice.
		return current.replace( /[\s_-]*\d+$/, '' ).trim() || current;
	}

	/**
	 * How many digits a name already spends on its counter.
	 *
	 * "Wien 01.jpg" is a set padded to two, and renumbering it from the copy
	 * panel used to hand it back as "Wien 1.jpg", because that door takes its
	 * width from the size of the group alone. Three files then flipped between
	 * 01 and 1 depending on which door was used, and each flip is a real
	 * rename: it clears what Commons said about the old name and asks again.
	 *
	 * @param {string} filename
	 * @return {number} 0 when it carries no counter
	 */
	function seriesWidth( filename ) {
		var name = String( filename || '' ).trim(),
			dot = name.lastIndexOf( '.' ),
			current = dot > 0 ? name.slice( 0, dot ) : name,
			m = /(\d+)$/.exec( current );
		// A name that is ONLY a number keeps it, so it is not a counter and its
		// width is not a padding to preserve. Same rule as seriesBase(), and a
		// date or a year at the end is not a counter either.
		return ( m && !endsInDate( current ) &&
			current.replace( /[\s_-]*\d+$/, '' ).trim() ) ? m[ 1 ].length : 0;
	}

	/**
	 * Whether a name, without its extension, ends in a date or a year rather
	 * than in a counter.
	 *
	 * Found 2026-10-23. The numbering took the digits at the end of a name for
	 * its counter, and the end of "1220 Wien, OeBB CityShuttle 2023-12-14" is
	 * the day. The file and the whole series came out as "... 2023-12 01",
	 * one day short, which is the naming of the user whose request created
	 * the numbering. A year went the same way, and "Caracas 2019" came out as
	 * "Caracas 0001". The rename panel had the same fault with a typed pattern
	 * and was mended by taking the pattern as given, see numberNames().
	 *
	 * A date here is a year, a month and a day joined by hyphens, or a year
	 * and a month. A year alone counts only from 1800 to 2099, and only after
	 * a space, a hyphen or an underscore, because a counter can be four digits
	 * long too, and a postcode such as 1220 can end a name. Where the two
	 * readings are both possible this keeps the name whole. A set already
	 * numbered up to 1999 then gets a second counter after the first, which
	 * can be seen and put right, where cutting off a year or a day could not.
	 *
	 * @param {string} current A name with its extension taken off
	 * @return {boolean}
	 */
	function endsInDate( current ) {
		return /(^|\D)\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/.test( current ) ||
			/[\s_-](1[89]\d\d|20\d\d)$/.test( current );
	}

	/**
	 * The number a name's own counter has reached, by the rule seriesWidth()
	 * uses to say whether it has one, or 0 when it has none.
	 *
	 * @param {string} filename
	 * @return {number}
	 */
	function seriesNumber( filename ) {
		var name = String( filename || '' ).trim(),
			dot = name.lastIndexOf( '.' ),
			current = dot > 0 ? name.slice( 0, dot ) : name;
		return seriesWidth( filename ) ? parseInt( /(\d+)$/.exec( current )[ 1 ], 10 ) : 0;
	}

	/**
	 * `base` is taken AS GIVEN. It used to go through seriesBase() here, which
	 * exists to take a counter off a filename, and the rename panel hands this
	 * a pattern somebody has just typed. So the panel showed "Wien 01
	 * 2023-12-14.jpg" in its own preview and then wrote "Wien 01 2023-12.jpg":
	 * the [\s_-]*\d+$ that strips a counter also eats the day off an ISO date,
	 * and every name in the set came out a day short. Reported by two readings
	 * of the same panel on 2026-09-28, against the example the placeholder
	 * itself offers. The preview and this now run the same string through the
	 * same function, which is the only way the two cannot drift.
	 *
	 * @param {Object[]} run The files to name, in the order they are numbered
	 * @param {string} base The pattern, exactly as it was given
	 * @param {number} [minWidth] Padding the caller wants kept
	 * @param {number} [after] The number the run carries on from, so that the
	 *  first file gets the next one. Left out, the first file is 1.
	 */
	function numberNames( run, base, minWidth, after ) {
		var skip = after || 0;
		run.forEach( function ( job, i ) {
			job.meta.filename = nameFromPattern( base, skip + i, skip + run.length,
				extensionOf( job.meta.filename ), minWidth );
			// The warnings were about the old name, and a name Commons refused
			// must not keep the file out of the queue once it has changed.
			job.warnings = null;
			job.ignorewarnings = false;
			forgetNameVerdicts( job );
			// A file stopped BECAUSE of its name is not stopped any more once
			// the name has changed.
			clearError( job );
			job.editedAt = Date.now();
			saveJob( job );
			if ( rows[ job.id ] ) {
				rows[ job.id ].syncForm();
				rows[ job.id ].refreshStatus();
			}
		} );
		checkTitles( run );
	}

	/**
	 * Open the panel on one file.
	 *
	 * That file is the source, and the files it writes to are the ones below
	 * it unless the ticked files are chosen instead. Which fields travel is
	 * asked either way: a batch shot in one place on two days wants the
	 * categories and not the date, and guessing which is which is not
	 * something a button can do.
	 *
	 * @param {boolean} show
	 * @param {Object} [down] The file the panel is opened on
	 */
	CopyPanel.prototype.toggle = function ( show, down ) {
		if ( show ) {
			this.down = down || null;
			// Downwards unless there is nothing below, in which case the ticked
			// files are the only thing this press could have meant.
			this.onto = 'below';
			this.ontoWhat.selectItemByData( 'below' );
			this.labelTargets();
			this.pickDestination();
			// Files whose name Commons will refuse are a reason to name them
			// after this file. Ticking it for them is the difference between
			// copying the metadata and still not being able to publish.
			this.nameSeries.setSelected( this.refusedNames > 0 );
			this.refreshLabels();
		} else {
			this.down = null;
		}
		this.panel.$element.toggle( !!show );
		if ( show ) {
			// The panel itself, not a control inside it. The first thing in it
			// is the sentence saying what this copy will do, and putting the
			// caret on the Copy button would turn a stray Enter into an edit
			// of a hundred files.
			this.panel.$element.trigger( 'focus' );
			// It is beside the row now, so this is a nudge rather than a jump.
			if ( this.panel.$element[ 0 ].scrollIntoView ) {
				this.panel.$element[ 0 ].scrollIntoView( { block: 'nearest' } );
			}
		}
	};

	/**
	 * Step out of the way without forgetting anything.
	 *
	 * toggle( false ) is how the panel is CLOSED, and it drops the file it
	 * was opened on, because the next time it opens it is on whichever row
	 * asked. Going to the preset editor and coming back is not closing: the
	 * ticked fields, the source and the destination are the answers that
	 * were being given when the detour started, and they are what is wanted
	 * back.
	 */
	CopyPanel.prototype.suspend = function () {
		this.panel.$element.hide();
	};

	/**
	 * Come back to where the detour started.
	 *
	 * The counts are made again rather than trusted: a preset saved in the
	 * meantime changes nothing here, but the list is live and files can be
	 * ticked, published or removed while the editor is open.
	 */
	CopyPanel.prototype.resume = function () {
		// A file taken out of the queue during the detour is not a file to
		// come back to, and the panel has nothing left to be about. Nor is a
		// panel closed during it. Found in review on 2026-10-24. The rows stay
		// live while the editor is open, and the panel opened on another row
		// and cancelled there came back when the editor was left, about no
		// file at all, saying there was nothing to copy from.
		if ( !this.down || jobs.indexOf( this.down ) === -1 || jobs.length < 2 ) {
			this.toggle( false );
			return;
		}
		this.labelTargets();
		this.pickDestination();
		this.refreshLabels();
		this.panel.$element.show();
		this.panel.$element.trigger( 'focus' );
		if ( this.panel.$element[ 0 ].scrollIntoView ) {
			this.panel.$element[ 0 ].scrollIntoView( { block: 'nearest' } );
		}
	};

	/**
	 * The files this copy would write onto, whichever destination is chosen
	 * and whether or not the row has anything to copy yet.
	 *
	 * @return {Object[]}
	 */
	CopyPanel.prototype.targetsNow = function () {
		var self = this;
		if ( this.onto === 'ticked' ) {
			return selectedJobs().filter( function ( job ) {
				return self.writable( job );
			} );
		}
		return this.belowHere();
	};

	/**
	 * Whether this copy may write onto one file.
	 *
	 * The row the panel was opened on is left out because it is the source,
	 * and writing its own metadata back over it would make the count above
	 * the panel a lie.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	CopyPanel.prototype.writable = function ( job ) {
		return job !== this.down && metaWritable( job );
	};

	/**
	 * The downward destination, the files below the row the panel was
	 * opened on.
	 *
	 * Only the files below it that the filter is showing, see shownByFilter.
	 * Every count in the panel, the refused names and the two labels come
	 * from here, so they say what Copy will write to.
	 *
	 * @return {Object[]}
	 */
	CopyPanel.prototype.belowHere = function () {
		if ( !this.down ) {
			return [];
		}
		return copyDownTargets( jobs, this.down ).filter( shownByFilter );
	};

	/** Say how many files each destination holds, counted now. */
	/**
	 * Name a destination and how many files are in it.
	 *
	 * @param {string} which 'below' or 'ticked'
	 * @param {number} n How many files it holds
	 * @return {string}
	 */
	CopyPanel.prototype.destinationText = function ( which, n ) {
		if ( which === 'ticked' ) {
			return plural( n, 'ticked file' );
		}
		return plural( n, 'file below it', 'files below it' );
	};

	/**
	 * Fall back to the destination that actually holds files.
	 *
	 * Downwards is the default because the button is on a row and that is
	 * what pressing it means. On the last row it holds nothing, so the ticked
	 * files are what the press must have meant instead.
	 */
	CopyPanel.prototype.pickDestination = function () {
		if ( this.targetsNow().length ) {
			return;
		}
		var other = this.onto === 'ticked' ? 'below' : 'ticked';
		if ( this.onto !== other ) {
			this.onto = other;
			this.ontoWhat.selectItemByData( other );
			// The names Commons refuses were counted over the destination
			// just left, and the numbering box is ticked from that count.
			// Found 2026-10-23. The copy arrow on the last row, with refused
			// names among the ticked files, counted the empty list below it,
			// moved on to the ticked files and left the box unticked, so the
			// copy went through and the names stayed refused.
			this.labelTargets();
		}
	};

	CopyPanel.prototype.labelTargets = function () {
		var self = this,
			below = this.belowHere().length,
			ticked = selectedJobs().filter( function ( job ) {
				return self.writable( job );
			} ).length;
		// Counted here because this is the one thing that runs on every move:
		// opening, choosing the other destination, and every tick in the list
		// while the panel stays open. It was counted in three places and each
		// of them went stale in a different way.
		this.refusedNames = this.targetsNow().filter( function ( job ) {
			return job.nameProblem;
		} ).length;
		function capital( text ) {
			return text.charAt( 0 ).toUpperCase() + text.slice( 1 );
		}
		this.ontoBelow.setLabel( below ?
			capital( this.destinationText( 'below', below ) ) :
			'The files below this one (there are none)' );
		this.ontoTicked.setLabel( ticked ?
			capital( this.destinationText( 'ticked', ticked ) ) :
			'The ticked files (none are ticked)' );
		this.ontoBelow.setDisabled( !below );
		this.ontoTicked.setDisabled( !ticked );
	};

	/** The files this copy would write to, decided now rather than at opening. */
	CopyPanel.prototype.plan = function () {
		var targets = this.targetsNow();
		// An empty row is not a source. Copying nothing over three hundred
		// described files is the one way this panel can do real damage, and
		// the row it opens from may well be one nobody has filled in yet.
		if ( this.down && hasCopyableMeta( this.down.meta, this.down.given ) ) {
			return { source: this.down, targets: targets };
		}
		return { source: null, targets: targets };
	};

	/**
	 * Put every piece of what this copy will do next to the control it is
	 * about, instead of in one sentence above them all.
	 *
	 * There used to be a line reading 'Copy from "0001.jpg" to 79 files below
	 * it. 79 of them have names Commons refuses, so "Name, numbered" is
	 * ticked below.' Reported 2026-09-20 as confusing, with the suggestion
	 * that it might go entirely, and it can: by then it was mostly a
	 * restatement of the controls under it. The destination and its count had
	 * moved into the radio labels, and the source file's name is on the row
	 * the panel opens beneath. What it alone carried was the note about
	 * refused names.
	 *
	 * So the name goes on the answer it names, the note goes on the box it is
	 * about as a FieldLayout notice, and what pressing Copy will do goes on
	 * Copy, which is where the reading says an outcome belongs: a button
	 * label should say what the button does. W3C WAI puts overall
	 * instructions before the form and field guidance beside the field, which
	 * is the same split.
	 */
	CopyPanel.prototype.refreshLabels = function () {
		var plan = this.plan();
		// The source of a name is not always renamed by it. A row that has
		// been published, or is being published, keeps its own name and only
		// lends it, see run().
		this.nameSeriesField.setLabel( plan.source && !renamable( plan.source ) ?
			'Name, numbered: this file keeps its name and the rest carry on from it' :
			'Name, numbered: this file becomes 1 and the rest follow' );
		// Beside the box it is about, and only while it is true. Read from the
		// box rather than assumed, because it can be unticked by hand.
		this.nameSeriesField.setNotices( this.refusedNames ? [
			plural( this.refusedNames, 'of them has a name Commons refuses',
				'of them have names Commons refuses' ) +
			( this.nameSeries.isSelected() ? ', which this fixes.' :
				', so this is worth ticking.' )
		] : [] );
		// Why Copy cannot work yet, said at the top of the panel, over the
		// files the row copies onto.
		var why = plan.source ? '' :
			this.down && !hasCopyableMeta( this.down.meta, this.down.given ) ?
			'There is nothing on this file to copy yet. Describe it first.' :
			'Nothing to copy from.';
		this.ontoField.setNotices( why ? [ why ] : [] );
		// What pressing it will do, on the thing that will do it.
		this.apply.setLabel( plan.source && plan.targets.length ?
			'Copy onto ' + this.destinationText( this.onto, plan.targets.length ) :
			'Copy' );
	};

	/**
	 * Keep the ticked fields as a preset instead of copying them.
	 *
	 * The name never travels: a preset that renamed every file it touched
	 * would be a different and much worse thing.
	 */
	CopyPanel.prototype.savePreset = function () {
		var source = this.plan().source,
			fields = this.checks.filter( function ( c ) {
				return c.box.isSelected();
			} ).map( function ( c ) {
				return c.field.key;
			} );
		if ( !source ) {
			mw.notify( 'There is nothing on this file to keep yet. Describe it first.',
				{ type: 'warn' } );
			return;
		}
		if ( !fields.length ) {
			mw.notify( 'Tick at least one field to keep.', { type: 'warn' } );
			return;
		}
		if ( !dialog || !dialog.presetFromFields ) {
			return;
		}
		var meta = copyFields( {}, source.meta, fields );
		// "Name, numbered" is about renaming files and has no meaning here.
		delete meta.filename;
		// The editor takes this panel's place, so the answer stays where the
		// question was asked. Told BEFORE the panel is hidden, because the
		// place is this panel's own position in the list.
		//
		// And this is a detour, not an exit: leaving the editor, saved or
		// cancelled, comes back to this panel with the source, the
		// destination and the ticked fields still as they were.
		var self = this;
		dialog.presetFromFields( meta, this.panel.$element, function () {
			self.resume();
		} );
		this.suspend();
	};

	CopyPanel.prototype.run = function () {
		// Read the files NOW, not the ones captured when the panel opened: it
		// stays on screen, and the user may well have ticked more since, or,
		// copying downwards, published one of them.
		var plan = this.plan(),
			source = plan.source,
			targets = plan.targets;
		if ( !source ) {
			mw.notify( 'There is nothing on this file to copy yet. Describe it first.',
				{ type: 'warn' } );
			return;
		}
		if ( !targets.length ) {
			mw.notify( this.onto === 'ticked' ?
				'Tick the files to copy onto.' :
				'No file below this one can be copied to.',
				{ type: 'warn' } );
			return;
		}
		var fields = this.checks.filter( function ( c ) {
				return c.box.isSelected();
			} ).map( function ( c ) {
				return c.field.key;
			} ),
			numbering = this.nameSeries.isSelected();
		if ( !fields.length && !numbering ) {
			mw.notify( 'Tick at least one field to copy.', { type: 'warn' } );
			return;
		}
		// What copying WRITES, not only what was ticked, as applyPresetTo
		// keeps for its own undo. Copying the description alone rebuilds the
		// list of languages from it, so an undo that held only `description`
		// put one language back and the others were gone for good. Found
		// 2026-10-16. Put back through all three keys, the sync takes its
		// branch for the list, which leaves the list as it was.
		var kept = fields.slice();
		if ( kept.some( function ( key ) {
			return key === 'description' || key === 'descriptions' || key === 'lang';
		} ) ) {
			// And the captions, which follow them, see carryCaptions().
			[ 'description', 'descriptions', 'lang', 'captions' ].forEach( function ( key ) {
				if ( kept.indexOf( key ) === -1 ) {
					kept.push( key );
				}
			} );
		}
		// The source is the 1 of "1, 2, 3" and is numbered with the rest.
		//
		// Not a row that has been published or is being published, nor one
		// taken out of the list while the panel was open. Found 2026-10-23.
		// Such a row went up under the name it had, and renaming its record
		// to "... 1" spent the 1 on a name Commons never got. On the last row
		// of a published series it renamed "... 05" to "... 01" and gave the
		// rest 02 and 03, names the series already holds there. Asked now,
		// at the press, because the list changes while the panel is open.
		var renamed = numbering && renamable( source ),
			run = renamed ? [ source ].concat( targets ) : targets,
			// Overwriting the metadata of a hundred files is a big move to make
			// from one button, so what they held is kept and one click puts it
			// back. The names go in the same snapshot. Numbering overwrites
			// them too.
			before = run.map( function ( job ) {
				return { job: job, meta: copyFields( {}, job.meta, kept ),
					filename: job.meta.filename };
			} );
		// The row is copied as it stands, empty fields included, because an
		// empty field on it is one the user can see.
		targets.forEach( function ( job ) {
			applyCopiedMeta( job, source.meta, fields );
		} );
		// A template, a licence or a language copied onto rows nobody has
		// opened is asked about here, since no form exists on them to ask.
		// Found in review on 2026-10-17. A licence mistyped on one row and
		// copied down was held on that row alone, and every row below would
		// have gone out with no licence at all.
		checkTemplates( targets );
		if ( numbering ) {
			// A filename, not a typed pattern, so the counter on the end of it
			// is taken off before it becomes the base, and the width it was
			// padded to is kept.
			var from = source.meta.filename;
			// A row that keeps its name keeps its number too, so the rest carry
			// on after it, "... 06" after "... 05", in the padding it has, and
			// start at 1 when it has no counter.
			numberNames( run, seriesBase( from ), seriesWidth( from ),
				renamed ? 0 : seriesNumber( from ) );
		}
		var $undo = $( '<a>' ).attr( 'href', '#' ).text( 'Undo' )
			.on( 'click', function ( e ) {
				e.preventDefault();
				before.forEach( function ( snapshot ) {
					if ( numbering ) {
						snapshot.job.meta.filename = snapshot.filename;
					}
					applyCopiedMeta( snapshot.job, snapshot.meta, kept );
				} );
				checkTemplates( targets );
				if ( numbering ) {
					checkTitles( before.map( function ( snapshot ) {
						return snapshot.job;
					} ) );
				}
				mw.notify( 'Copy undone.' );
				pump();
			} );
		mw.notify( $( '<span>' ).append(
			( fields.length ?
				'Copied ' + plural( fields.length, 'field' ) + ' to ' +
					plural( targets.length, 'file' ) + '. ' : '' ) +
			( numbering ? 'Numbered ' + plural( run.length, 'file' ) + ' after "' +
				seriesBase( from ) + '". ' : '' ),
			$undo
		) );
		this.toggle( false );
		pump();
	};

	/* ------------------------------------------------------------ dialog */

	function selectedJobs() {
		return jobs.filter( function ( j ) {
			return rows[ j.id ] && rows[ j.id ].isSelected();
		} );
	}

	/**
	 * Whether this file's description can still be rewritten.
	 *
	 * Published means the page text has already been sent, and so does
	 * PUBLISHING: writing the metadata after that only makes the row disagree
	 * with what went to Commons. The copy panel has always known this and
	 * refused those files; the preset bar and the rename panel each had their
	 * own idea of it, so the same preset applied through two doors did two
	 * different things, and dragging one onto a published row said no while
	 * pressing it in the bar said nothing and wrote anyway.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function metaWritable( job ) {
		return job.state !== STATES.DONE && job.state !== STATES.PUBLISHING;
	}

	/**
	 * Whether the numbering in the copy panel may rename the file it copies
	 * from, as well as the files it copies onto.
	 *
	 * Not once it has been sent, for the reason above, and not once it has
	 * left the list. One rule for the renaming and for the sentence beside
	 * the box that offers it, so the two cannot say different things.
	 *
	 * @param {Object} job
	 * @return {boolean}
	 */
	function renamable( job ) {
		return metaWritable( job ) && jobs.indexOf( job ) !== -1;
	}

	/** The ticked files that can still be written to. */
	function writableSelection() {
		return selectedJobs().filter( metaWritable );
	}

	/*
	 * Files added while the Default preset is still being read, one list per
	 * call in the order they came, or null when nothing is being waited for.
	 *
	 * Found 2026-10-23. A new file starts from the Default preset, and the
	 * workspace is on screen a moment before that preset arrives. Files
	 * dropped in that moment were given what the tool ships with instead,
	 * own work by the uploader under CC BY-SA 4.0, in fields every row keeps
	 * folded away, whatever the Default said. With a Default meant for
	 * somebody else's work, NASA photographs under PD-USGov for instance,
	 * they were published as the uploader's own. mountWorkspace() starts the
	 * wait and addHeldFiles() ends it, each list going through addFiles() as
	 * if it had just arrived, so a file dropped twice in the wait is still
	 * listed once.
	 */
	var heldFiles = null;

	function addHeldFiles() {
		var lists = heldFiles || [];
		heldFiles = null;
		lists.forEach( function ( list ) {
			addFiles( list );
		} );
	}

	function addFiles( fileList ) {
		// Their records could not be written, so whatever was typed for them
		// would be gone after the reload the notice asks for. Found 2026-10-23,
		// with the queue going on after another tab had upgraded the database.
		if ( upgradedElsewhere ) {
			mw.notify( 'These files were not added. Batch upload has been updated ' +
				'in another tab, so this page can no longer keep anything. Reload ' +
				'it and add them again.', { type: 'warn' } );
			return;
		}
		if ( heldFiles ) {
			heldFiles.push( Array.prototype.slice.call( fileList ) );
			return;
		}
		var byIdentity = {},
			// Same rule as bindFiles(): a job whose file was caught changing on
			// disk cannot be recognised by identity any more, so it is matched
			// by name, and nothing else is. Without it, choosing the folder
			// again to rescue one changed photograph listed it a second time
			// and left the stuck row exactly as stuck.
			changed = {},
			fresh = [];
		jobs.forEach( function ( j ) {
			// Every job of an identity, in the order of the list.
			if ( !byIdentity[ j.identity ] ) {
				byIdentity[ j.identity ] = [];
			}
			byIdentity[ j.identity ].push( j );
			if ( j.bytesChanged && !blobs[ j.id ] && j.state !== STATES.DONE &&
				!changed[ j.name ] ) {
				changed[ j.name ] = j;
			}
		} );

		// A file removed a moment ago and dragged straight back in is the SAME
		// file. Without this it became a second job, and pressing the Undo that
		// was still on screen then listed the photograph twice, one copy
		// publishing and the other failing on the name.
		var byPending = {};
		Object.keys( pendingUndo ).forEach( function ( id ) {
			byPending[ pendingUndo[ id ].job.identity ] = id;
		} );

		// A name is enough only when nothing else could be meant by it, as in
		// bindFiles(), and only in a selection that is plainly the batch's own
		// folder chosen again. Found 2026-10-23. The memory card of a second
		// camera, or the next card of the same one, holds its own DSC_0042.jpg,
		// and adding it gave that photograph to the row whose file had changed
		// on disk, under that row's title, description and coordinates, while
		// the card's own photograph never got a row. A folder chosen again to
		// rescue a changed file brings back files the list already holds, and
		// a card new to the list brings back none, so that is what is asked.
		// Anything else is added as a file of its own, and the changed row is
		// left to its magnifier, where the user says which folder holds it.
		var named = {},
			known = false;
		Array.prototype.forEach.call( fileList, function ( file ) {
			var id = identity( file );
			known = known || !!byIdentity[ id ];
			named[ file.name ] = named[ file.name ] || {};
			named[ file.name ][ id ] = true;
		} );

		// What this call has dealt with already, counted. Two entries in ONE
		// selection that match each other really are two files, since a folder
		// can hold the same photograph twice and identity is name, size and
		// date with no path in it to tell those apart. Matching a job that was
		// in the list BEFORE this call is a different thing, and is nearly
		// always the same folder being chosen a second time. So the k-th entry
		// of an identity goes to the k-th job of it, and only the entries
		// beyond those are new files. Found 2026-10-23. Only the last job of
		// each identity used to be looked at, so a folder holding Bridge.jpg
		// and a copy of it with the same size and date listed both, as it
		// should, and then one row more every time it was chosen again. After
		// a reload only the last of them was given its bytes back.
		var seenNow = {},
			already = 0,
			mended = 0,
			unread = 0,
			// Files whose removal could still be undone, put back by this call.
			restored = 0,
			// Where a new file goes in the list, kept on its record because
			// the database gives the records back in another order, see
			// inListOrder(). After every file listed and every file whose
			// removal can still be undone, so that Undo cannot bring back a
			// file holding the same place as one added meanwhile.
			position = 0;
		jobs.concat( Object.keys( pendingUndo ).map( function ( id ) {
			return pendingUndo[ id ].job;
		} ) ).forEach( function ( j ) {
			if ( j.position > position ) {
				position = j.position;
			}
		} );

		Array.prototype.forEach.call( fileList, function ( file ) {
			var id = identity( file ),
				listed = byIdentity[ id ] || [],
				nth = seenNow[ id ] || 0,
				job = listed[ nth ];
			seenNow[ id ] = nth + 1;
			if ( !listed.length && changed[ file.name ] && known && !byPending[ id ] &&
				Object.keys( named[ file.name ] ).length === 1 ) {
				// The one case where a name is enough. This job's file was
				// caught changing on disk, and the new size and date are what
				// it is being offered under now. Taken once, so a folder
				// holding two copies of that file still adds the second.
				var mend = changed[ file.name ];
				delete changed[ file.name ];
				adoptBytes( mend, file );
				mended++;
				return;
			}
			// Put back where it stood, leaving the name check, the summary and
			// the queue to the end of the call, as restoreAllRemoved() leaves
			// them to the end of an Undo. Found 2026-10-25. Each file put back
			// checked every name, drew the summary and woke the queue, which
			// drew it again, so a thousand files binned together and dragged
			// straight back in drew the summary two thousand times over a list
			// growing back from one, and the page stood still for seconds. The
			// job is read from its entry, which putting it back takes away.
			var pending = !listed.length && byPending[ id ] ?
					pendingUndo[ byPending[ id ] ] : null,
				back = false;
			if ( pending ) {
				restoringMany = true;
				try {
					back = restoreRemoved( byPending[ id ] );
				} finally {
					restoringMany = false;
				}
			}
			if ( back ) {
				blobs[ pending.job.id ] = file;
				keepBytes( pending.job );
				if ( rows[ pending.job.id ] ) {
					rows[ pending.job.id ].refreshStatus();
				}
				restored++;
				return;
			}
			if ( job && blobs[ job.id ] ) {
				// Already listed, and its bytes are already in hand. Choosing
				// the same folder again used to list every file in it a second
				// time, so a queue of two hundred became a queue of four
				// hundred that would publish each photograph twice and then
				// refuse itself on its own names.
				already++;
				return;
			}
			if ( job ) {
				blobs[ job.id ] = file;       // re-bound after a reload
				keepBytes( job );             // and not asked for a third time
				if ( rows[ job.id ] ) {
					rows[ job.id ].refreshStatus();
				}
				return;
			}
			// No Default preset once the read is over means the presets page
			// could not be read. Found 2026-10-23. Every file added after one
			// failed request went out as the uploader's own work under CC
			// BY-SA 4.0 for the rest of the session. Leaving the licence
			// empty would not have held it, since an empty licence is written
			// as that same one, so the file is left off the list, and the
			// notice below says why.
			if ( !defaultPreset() ) {
				unread++;
				return;
			}
			// The day on this computer's calendar, not the day in UTC. Found
			// 2026-10-23. A scan saved at half past nine in the evening in
			// Toronto started as the next day, and a screenshot taken before nine
			// in the morning in Tokyo as the day before. A PNG, a PDF, a video or
			// a JPEG whose EXIF gives no date keeps this one, and was published a
			// day out unless somebody noticed.
			var saved = new Date( file.lastModified ),
				day = saved.getFullYear() + '-' +
					( '0' + ( saved.getMonth() + 1 ) ).slice( -2 ) + '-' +
					( '0' + saved.getDate() ).slice( -2 );
			job = {
				id: id + '|' + Math.random().toString( 36 ).slice( 2, 8 ),
				identity: id,
				name: file.name,
				size: file.size,
				state: STATES.NEW,
				attempts: 0,
				filekey: null,
				position: ++position,
				// The date the file system gives, which the EXIF may replace
				// for as long as the field still holds it. A Default preset
				// that dates the batch writes over it. See applyExif().
				dateGuess: day,
				// What every new file is given now, kept with the record so
				// that whether this one has anything to copy is asked of what
				// it was given, and not of presets that may not be read yet
				// after a reload. See hasCopyableMeta().
				given: applyDefaults( {} ),
				meta: applyDefaults( {
					filename: sanitizeTitle( file.name ),
					description: '',
					date: day,
					categories: [],
					location: ''
				} )
			};
			blobs[ job.id ] = file;
			jobs.push( job );
			fresh.push( job );
			saveJob( job );
			keepBytes( job );
			keepStorage();
		} );
		// Once every file is back, so that a pair binned together is seen
		// whole, and before the summary counts what is held and the queue
		// looks at the list, both of which follow below.
		if ( restored ) {
			markNameClashes( jobs );
		}

		// The callback is wrapped on purpose, rather than appendRow being handed
		// to forEach. forEach gives its callback the index within the array it
		// is walking, and appendRow reads that as an index into `jobs` to
		// find the row to insert before, so adding ten files to a batch of
		// three hundred inserted them before jobs 1 to 10 instead of at the
		// end. The list then no longer matched the order anything else works
		// in: a shift-click range, "copy to the files below" and numbering
		// from a pattern all go by position.
		flagsFromCheck = false;              // a check's answer is about the old list
		fresh.forEach( function ( job ) {
			appendRow( job );
		} );
		// Saying nothing looked like the button had failed, which is the other
		// half of this: adding a folder twice should be uneventful, not silent.
		if ( already ) {
			mw.notify( plural( already, 'file was', 'files were' ) +
				' already in the list. ' +
				( fresh.length ?
					plural( fresh.length, 'new file was', 'new files were' ) + ' added.' :
					'Nothing new was added.' ) );
		}
		if ( mended ) {
			// It is not a new file and it is not one already in the list, so
			// neither of the counts above would have mentioned it, and a row
			// silently coming back to life is the kind of thing a user checks
			// twice.
			mw.notify( plural( mended, 'file that had changed on disk was',
				'files that had changed on disk were' ) +
				' taken again in the version that is there now.' );
		}
		if ( unread ) {
			// Kept on screen until it is closed. Nothing on the list stands
			// for these files, so nothing else would say they are missing.
			mw.notify( plural( unread, 'file was', 'files were' ) + ' not added, ' +
				'because your presets could not be read and a new file takes its ' +
				'licence, source and author from your Default preset. Reload the ' +
				'page and add ' + ( unread === 1 ? 'it' : 'them' ) + ' again.',
			{ type: 'error', autoHide: false } );
		}
		updateSummary();
		pump();                              // rebound files may be ready to go
		checkTitles( fresh );
		checkTemplates( fresh );
		// Not only `fresh`: choosing the same folder again re-binds the bytes of
		// rows that were waiting for them, and those had never been read.
		ensureExif();
	}

	function appendRow( job, index ) {
		var row = new Row( job );
		rows[ job.id ] = row;
		// Restoring a removed file puts it back WHERE IT WAS. Appending it to
		// the end reordered the batch, and "Name them from one pattern"
		// numbers by position, so an undo silently renumbered the sequence.
		var after = index === undefined ? null : jobs[ index + 1 ];
		if ( after && rows[ after.id ] ) {
			rows[ after.id ].panel.$element.before( row.panel.$element );
		} else {
			dialog.$list.append( row.panel.$element );
		}
	}

	/**
	 * Flag the rows a check complained about, so they can be found and filtered.
	 *
	 * @param {Object[]} offenders
	 */
	/** Rebuild every licence dropdown after the user's list changed. */
	/**
	 * The licence list a particular file may see.
	 *
	 * A file already carrying a licence that is no longer offered keeps it.
	 * Without this, handing the dropdown a list that does not contain the
	 * current value made OOUI fall back to the first entry, and the change
	 * handler wrote that back, so removing one line from the settings quietly
	 * relicensed every queued file that used it.
	 *
	 * @param {string} current The value the file already holds
	 * @return {Object[]}
	 */
	function licenseOptionsFor( current ) {
		var options = licenseOptions();
		if ( !current || options.some( function ( option ) {
			return option.data === current;
		} ) ) {
			return options;
		}
		return options.concat( [ {
			data: current,
			label: current + ' (kept from this file)'
		} ] );
	}

	/**
	 * The templates the preset editor offers, the one the preset gives among them.
	 *
	 * Found 2026-10-24. The editor offered the four built-in templates and
	 * nothing else, and OOUI answers a value its list does not hold with the
	 * first entry, which there is "leave as it is". A preset made from a row
	 * described with Art Photo was saved without its template but with the
	 * parameters read from it, and every file it was applied to published
	 * them inside its own Information template, which shows none of them.
	 * The licences had the same fallback, see licenseOptionsFor(). The
	 * templates of the user's settings page are offered as well, because
	 * templateSpec() honours them.
	 *
	 * @param {string} current The template the preset gives, cleaned the way
	 *  templateFor() cleans it, or '' when it gives none
	 * @return {Object[]}
	 */
	function templateOptionsFor( current ) {
		var options = Object.keys( TEMPLATES ).map( function ( key ) {
				return { data: key, label: TEMPLATES[ key ].label };
			} ),
			mine = ( settings && settings.templates ) || {};
		function offer( name, label ) {
			if ( name && !options.some( function ( option ) {
				return option.data === name;
			} ) ) {
				options.push( { data: name, label: label } );
			}
		}
		Object.keys( mine ).forEach( function ( name ) {
			offer( templateFor( { meta: { template: name } } ), mine[ name ].label || name );
		} );
		offer( current, current + ' (kept from this preset)' );
		return options;
	}

	function refreshLicenseOptions() {
		if ( dialog && dialog.refreshPresetPanels ) {
			dialog.refreshPresetPanels();    // their licence lists are built fresh
		}
		Object.keys( rows ).forEach( function ( id ) {
			if ( rows[ id ].fLicense ) {
				var current = rows[ id ].fLicense.getValue();
				rows[ id ].fLicense.setOptions( licenseOptionsFor( current ) );
				rows[ id ].fLicense.setValue( current );
			}
		} );
	}

	/**
	 * Which files will NOT go if Publish is pressed right now.
	 *
	 * His question, 2026-09-20: does the Check button not lose most of its
	 * point, since the checking happens all the time anyway? It does. Ten of
	 * the eleven things the batch check reports are already written on the row
	 * the moment they become true, and Publish runs the check by itself when
	 * nothing can go. What the check was still needed for was MARKING the
	 * rows, because the filter that shows only the files needing attention had
	 * nothing to filter on until somebody pressed it. That was a hidden step
	 * with nothing on screen to suggest it.
	 *
	 * So the marking is continuous now, and it reuses the one definition that
	 * already existed for it: the `held` group of publishPlan(), which is what
	 * "Publish the ticked files" leaves behind. One rule, not two.
	 *
	 * eligibleSoon rather than eligible, so a file being typed into is not
	 * called a problem for the six seconds its metadata is settling.
	 */
	function markHeldBack() {
		if ( !jobs.length ) {
			return;
		}
		var held = publishPlan( jobs, eligibleSoon, STATES, publishInFlight ).held;
		// A check's answer stays only while it is still the answer. Found
		// 2026-10-23. Publish explained why nothing could go and marked ten
		// files with no description, and once seven had been described all
		// ten were still marked and the filter still offered ten, because
		// only adding files or switching the filter off gave the flags back.
		// A report that found nothing hid the filter and took the flags all
		// the same, so nothing more was marked for the rest of the session.
		// So the first redraw that would mark other files than the marked
		// ones gives the flags back to this rule.
		if ( flagsFromCheck && held.every( function ( job ) {
			return job.flagged;
		} ) && held.length === jobs.filter( function ( job ) {
			return job.flagged;
		} ).length ) {
			return;                          // a check is showing its own answer
		}
		flagsFromCheck = false;
		// Nothing is held back now, so the filter has nothing left to show.
		// Found 2026-10-23. With it on, describing the last file it showed
		// hid every row and then hid the filter while it was still pressed,
		// so the list stayed empty with no control to bring it back. It is
		// switched off before the flags move, so the rows come back rather
		// than being hidden and unticked on the way.
		if ( !held.length && dialog && dialog.onlyProblems &&
			dialog.onlyProblems.getValue() ) {
			dialog.onlyProblems.setValue( false );
		}
		markOffenders( held );
		if ( dialog && dialog.onlyProblems ) {
			// Only when it would actually hide something. On a fresh batch every
			// file is held, because nothing has been described yet, so this
			// appeared in the first second saying "Show only the 150 files
			// that will not go" and filtered to all 150. A filter whose result
			// is the whole list is not a filter, it is an accusation, and the
			// ordinary state of a new batch is not a fault.
			//
			// And never while it is on. ToggleButtonWidget#toggle changes
			// whether it is seen, not whether it is pressed, and a group in
			// the bar switches it on while every file is held, so hiding it
			// then left no way to switch it off.
			dialog.onlyProblems.toggle( dialog.onlyProblems.getValue() ||
				( held.length > 0 && held.length < jobs.length ) );
			dialog.onlyProblems.setLabel( 'Show only the ' +
				plural( held.length, 'file that will not go',
					'files that will not go' ) );
		}
	}

	/*
	 * Whether the flags on the rows belong to a check the user just ran rather
	 * than to the continuous "this will not go" rule. The duplicate check
	 * marks something the ordinary rule cannot know, a file already on Commons
	 * byte for byte, and that file WILL publish, so it is not held back. Its
	 * answer is left on screen until the filter is switched off or the batch
	 * changes, and then the ordinary rule has the flags back.
	 */
	var flagsFromCheck = false;

	/*
	 * The one message the user has read and put away.
	 *
	 * The bar above the list is the only place a problem shared by a hundred
	 * and forty files is stated, so it appears by itself and stays while the
	 * problem does. That is right for a problem being worked on and wrong for
	 * one that has been read: a block on the connection, say, which no amount
	 * of looking at the queue will change. It closes now, by the text it was
	 * showing, so a DIFFERENT problem still speaks, and the same words later,
	 * after the bar has been empty in between, speak again. Nothing is lost by
	 * closing it: every row it counts still says what is wrong with it, which
	 * is why the rows were never allowed to go silent.
	 */
	var noticeDismissed = null;

	function markOffenders( offenders ) {
		var flagged = {};
		offenders.forEach( function ( job ) {
			flagged[ job.id ] = true;
		} );
		var moved = false;
		jobs.forEach( function ( job ) {
			var was = !!job.flagged;
			job.flagged = !!flagged[ job.id ];
			if ( was !== job.flagged ) {
				moved = true;
			}
			if ( rows[ job.id ] ) {
				rows[ job.id ].panel.$element.toggleClass( 'cbu-flagged', job.flagged );
			}
		} );
		// A group pressed in the bar narrows the list to one cause, and that
		// cause can run out of files while others are still held. Found
		// 2026-10-24. Four files needing a description were shown that way and
		// described one after the other, and after the last one the list was
		// empty under a filter still offering the two files that would not go.
		// Only switching it off and on again showed them, and nothing said so.
		// The narrowing ends with its last file, and the filter shows the rest.
		if ( causeShown && !offenders.some( function ( job ) {
			return ( causeOf( job ) || {} ).key === causeShown;
		} ) ) {
			causeShown = '';
			moved = true;
		}
		// The filter shows the flagged rows, so changing which rows are
		// flagged has to change which rows are shown. Only when something
		// actually moved, because this runs on every redraw. The row being
		// typed into stays until the focus leaves it, see applyProblemFilter.
		if ( moved && dialog && dialog.applyProblemFilter &&
			dialog.onlyProblems.getValue() ) {
			dialog.applyProblemFilter( true );
		}
	}

	/** Scroll a row into view and let it catch the eye for a moment. */
	function focusJob( job ) {
		var row = rows[ job.id ];
		if ( !row ) {
			return;
		}
		var node = row.panel.$element[ 0 ];
		if ( node.scrollIntoView ) {
			node.scrollIntoView( { block: 'center' } );
		}
		row.panel.$element.addClass( 'cbu-just-focused' );
		setTimeout( function () {
			row.panel.$element.removeClass( 'cbu-just-focused' );
		}, 2000 );
	}

	/*
	 * Whether the list held fewer than two files when the copy buttons were
	 * last drawn. See updateSummary().
	 */
	var copyAlone = true;

	function updateSummary() {
		if ( !dialog || !dialog.summary ) {
			return;
		}
		// A row's copy button shows the arrow only when there is another file
		// to copy to, and a list going from one file to two, or back to one,
		// changes that for the rows already drawn. Found 2026-10-23. The file
		// left alone after the others were removed kept the arrow that copies
		// down, and a first file kept the plain button once a second came.
		if ( ( jobs.length < 2 ) !== copyAlone ) {
			copyAlone = jobs.length < 2;
			Object.keys( rows ).forEach( function ( id ) {
				rows[ id ].refreshCopyDown();
			} );
		}
		var count = {};
		Object.keys( STATES ).forEach( function ( k ) {
			count[ STATES[ k ] ] = 0;
		} );
		var unbound = 0, undescribed = 0, heldNames = 0, refused = 0, unlicensed = 0,
			heldTemplates = 0, heldSettings = 0,
			// Published files whose captions are not saved yet, which the
			// button that clears published files leaves in the list, and of
			// them those that wait for their button.
			heldCaptions = 0, waitingCaptions = 0, waitingWhat = {},
			// Of the files sent ahead of time, those that wait for a description.
			sentUndescribed = { uploading: 0, stashed: 0 };
		jobs.forEach( function ( j ) {
			count[ j.state ] = ( count[ j.state ] || 0 ) + 1;
			if ( structuredHeld( j ) ) {
				heldCaptions++;
				if ( structuredWaiting( j ) ) {
					waitingCaptions++;
					waitingWhat.labels = waitingWhat.labels ||
						Object.keys( j.structured.labels || {} ).length > 0;
					waitingWhat.depicts = waitingWhat.depicts ||
						( j.structured.depicts || [] ).length > 0;
				}
			}
			if ( !blobs[ j.id ] && j.state !== STATES.DONE && !fullyStashed( j ) ) {
				unbound++;
			}
			// Wherever its bytes are, see needsDescription(), and said once, as
			// the thing it waits for. A file whose bytes are up or going up is
			// left out of "waiting to be published" and "uploading", or the
			// clauses add up to more files than the list holds, and a stopped
			// one is under "need attention" already.
			if ( needsDescription( j ) && j.state !== STATES.ERROR ) {
				undescribed++;
				if ( j.state !== STATES.NEW ) {
					sentUndescribed[ j.state ]++;
				}
			}
			// Held the way eligible() holds it, a yes given over a file that is
			// not the user's own included.
			var heldByName = j.nameClash ||
				( j.nameTaken && ( !j.ignorewarnings || j.takenOwn !== true ) );
			if ( j.state !== STATES.DONE && !j.cancelled && heldByName ) {
				heldNames++;
			}
			// What eligible() still refuses in a file that none of the counts
			// above has taken, so that no file is counted twice. A stopped file
			// is under "need attention" already, and one sent ahead of time
			// under "waiting to be published". A page written by hand is not
			// waiting for a description, so it is counted here when its name
			// is refused, rather than nowhere.
			if ( j.state === STATES.NEW && !j.cancelled && !heldByName &&
				!needsDescription( j ) && ( blobs[ j.id ] || fullyStashed( j ) ) ) {
				if ( j.nameProblem ) {
					refused++;
				} else if ( !licenseWikitext( j.meta ) && !( j.meta.raw || '' ).trim() ) {
					unlicensed++;
				} else if ( templateHeld( j ) || missingLicences( j ).length ||
					missingLanguages( j.meta ).length ) {
					// Held for a description template or a licence Commons does
					// not have, now that the queue holds a file for either, or
					// for the template of a language. Found 2026-10-24 for the
					// last. Three files described in es-419 read "3 files ·
					// ready to upload" while Publish had nothing to send.
					heldTemplates++;
				} else if ( waitsForSettings( j ) ) {
					// Its template is there, and only the names of its
					// parameters are not known, so it has words of its own.
					heldSettings++;
				}
			}
		} );
		var totals = {
			total: jobs.length,
			done: count.done,
			inFlight: count.uploading + count.publishing - sentUndescribed.uploading,
			stashed: count.stashed - sentUndescribed.stashed,
			error: count.error,
			undescribed: undescribed,
			unbound: unbound,
			heldNames: heldNames,
			refused: refused,
			unlicensed: unlicensed,
			heldTemplates: heldTemplates,
			heldSettings: heldSettings
		};
		dialog.summary.setLabel( summaryText( totals ) );
		// Before the labels below, since the filter's count is read from it.
		tallyCauses();
		markHeldBack();
		// A button that can be pressed but cannot work is worse than a disabled
		// one: the first time it does nothing, the tool looks broken. Each of
		// these says why it is unavailable instead.
		// ready() is false for everything while the queue is paused, so asking
		// it whether anything could start made the Start button permanently
		// disabled. This asks eligibleSoon(), the test the button itself asks,
		// so the label and the tooltip say what pressing it will do. Asking
		// eligible() said "Nothing is ready yet" of a file whose bytes were
		// going up ahead of time, over a button that would publish it.
		//
		// While the queue waits it counts the files the press sends again too,
		// as they will be once back, see goesWhenTicked(). Found 2026-10-23.
		// With two files ready and three stopped by the storage, the button
		// said "Publish 2 files" and published five, and with only stopped
		// files left it said nothing was ready, over a press that published
		// them instead of saying why.
		var readyToStart = jobs.filter( paused ? goesWhenTicked : eligibleSoon ).length,
			selected = selectedJobs().length,
			withBytes = jobs.filter( function ( j ) {
				return blobs[ j.id ] && j.state !== STATES.DONE;
			} ).length;
		if ( dialog.startButton ) {
			// `blocked` was exactly !jobs.length, so the first branch of the
			// ternary below was always the one taken and the other three could
			// never appear. The ordinary state of a fresh batch, files added
			// and none described yet, therefore showed a blue Publish with no
			// explanation at all, and pressing it ran the batch check instead,
			// which is the handler's deliberate fallback. The button announced
			// one thing and did another, with the sentence that would have
			// said so switched off.
			var blocked = !jobs.length;
			// Hidden, not greyed out, over an empty list. Asked for on 4
			// November 2026: with nothing added the toolbar was two disabled
			// buttons under the box that holds the only thing there is to do.
			dialog.startButton.setDisabled( blocked ).toggle( !blocked );
			dialog.startButton.setTitle( !paused || readyToStart ? '' :
				( !jobs.length ? 'Choose some files first' :
					undescribed ? 'A file needs a description before it can be sent' :
						unbound ? 'Select the files again first' :
							'Nothing is ready yet. Pressing this says what is ' +
								'holding each file back' ) );
		}
		if ( dialog.reconnectButton ) {
			// It was created hidden and NOTHING ever showed it again, so the one
			// button that hands a batch back in a single click has been
			// invisible since it was written, leaving "select these three
			// hundred files again" as the only way out, which is no way out.
			dialog.reconnectButton.toggle( unbound > 0 && folderResumeAvailable );
			dialog.reconnectButton.setLabel( 'Reconnect ' +
				plural( unbound, 'file' ) + ' from your disk' );
			dialog.reconnectButton.setTitle( 'The files and folders you chose are ' +
				'remembered. This asks the browser for them back, once, for the ' +
				'whole batch.' );
		}
		if ( dialog.captionsButton ) {
			dialog.captionsButton.toggle( waitingCaptions > 0 );
			dialog.captionsButton.setLabel( 'Save the ' + structuredWhat( {
				labels: waitingWhat.labels ? { any: true } : {},
				depicts: waitingWhat.depicts ? [ true ] : []
			} ) + ' of ' + plural( waitingCaptions, 'published file' ) );
		}
		if ( dialog.tidyButton ) {
			dialog.tidyButton.toggle( count.done - heldCaptions > 0 );
			dialog.tidyButton.setLabel( 'Remove ' +
				plural( count.done - heldCaptions, 'published file' ) + ' from this list' );
			dialog.tidyButton.setTitle( 'They stay on Commons. This only clears ' +
				'the queue of work that is finished.' );
		}
		if ( dialog.findButton ) {
			dialog.findButton.toggle( unbound > 0 );
			dialog.findButton.setLabel( 'Find ' + plural( unbound, 'file' ) +
				' in a folder' );
			dialog.findButton.setTitle( 'Choose the folder they came from. Every ' +
				'file in it that this list is waiting for is attached again, and ' +
				'nothing new is added.' );
		}
		if ( dialog.presetButton ) {
			// Presets can be written and edited with an empty list; only
			// applying one needs files, and those buttons say so themselves.
			dialog.presetButton.setDisabled( false );
		}
		if ( dialog.renameButton ) {
			// Away over an empty list, as Publish is. Its panel asks for files.
			dialog.renameButton.toggle( !!jobs.length );
			dialog.renameButton.setTitle(
				'Give the ticked files one name, numbered in list order' );
		}
		// The rename panel is open above the list with every checkbox still
		// live, so a tick changes what it is promising.
		if ( dialog.refreshRename && dialog.$rename.is( ':visible' ) ) {
			if ( jobs.length ) {
				dialog.refreshRename();
			} else {
				// The list emptied under it, and its button has gone.
				dialog.$rename.hide();
				dialog.refreshRename = null;
			}
		}
		// And so is the bar of presets, whose heading says what a press
		// writes to, the aimed file or the ticked ones.
		if ( dialog.refreshPresetBar && dialog.$presets.is( ':visible' ) ) {
			dialog.refreshPresetBar();
		}
		// And so is the copy panel, which now offers the ticked files as a
		// destination and says how many there are. A count written when it
		// opened would be a lie by the time anybody pressed Copy.
		if ( dialog.copyPanel && dialog.copyPanel.panel.$element.is( ':visible' ) ) {
			// Closed once a single file is left, which has nothing to copy
			// onto and no copy button beside it, see refreshCopyDown().
			if ( jobs.length < 2 && dialog.copyPanel.down ) {
				dialog.copyPanel.toggle( false );
			} else {
				dialog.copyPanel.labelTargets();
				dialog.copyPanel.refreshLabels();
			}
		}
		if ( dialog.publishSelectedButton ) {
			dialog.publishSelectedButton.setDisabled( !selected );
			dialog.publishSelectedButton.setTitle( selected ?
				'Only these go. The queue stays where it is, so the files you ' +
					'have not described yet are still safe to work on.' :
				'Tick the files to publish first' );
		}
		if ( dialog.clearButton ) {
			dialog.clearButton.setDisabled( !count.done );
			dialog.clearButton.setTitle( count.done ? '' :
				'Nothing has been published yet' );
		}
		if ( dialog.headCount ) {
			// What the box beside it has done, and only once it has done
			// something. The size of the list is said by the line under the
			// toolbar, which stays on screen, and the two counts of one list,
			// "6 files" there and "3 files selected of 6" here, were one
			// number said twice. Found 4 November 2026.
			dialog.headCount.setLabel( selected ? selected + ' selected' : '' );
			dialog.$listHead.toggle( jobs.length > 0 &&
				!dialog.$setup.is( ':visible' ) );
			// One bin, and what it removes follows the ticks, which is how
			// Publish beside it reads them too. It was a bin for the ticked
			// files AND a "Remove all 18" beside the count, and the two read
			// as the same offer twice: "el link de Remove all 18 tambien es
			// redundante con el otro boton a la derecha" (2026-09-25).
			// Neither counts a file Commons is already publishing, which the
			// bin leaves where it is. See beyondRecall().
			var removable = selectedJobs().filter( function ( j ) {
					return j.state !== STATES.DONE && !beyondRecall( j );
				} ).length,
				inList = jobs.filter( function ( j ) {
					return j.state !== STATES.DONE && !beyondRecall( j );
				} ).length;
			dialog.headRemoveAll.setDisabled( !inList );
			dialog.headRemoveAll.setTitle( !inList ?
				'Nothing here to remove' :
				dialog.headRemoveAll.confirming ?
					'Press again to take all ' + inList + ' out of the list' +
						( logGoesWithList() ? ' and clear the log' : '' ) :
					removable ?
						'Remove ' + plural( removable, 'ticked file' ) :
						'Take all ' + inList + ' out of this list' +
							( logGoesWithList() ? ' and clear the log' : '' ) +
							'. The ones already published stay, and nothing is ' +
							'deleted on Commons.' );
			dialog.headRemoveAll.setFlags( {
				destructive: true, primary: !!dialog.headRemoveAll.confirming
			} );
		}
		// ONE notice, showing the most urgent thing there is to say. Three
		// stacked message boxes, each repeating a clause the summary line
		// already carries, is how a screen teaches people to ignore it.
		var notice = null;
		// The sentence each shared problem no longer repeats on its rows, said
		// here once with the number it applies to. Only the ones the rows have
		// stopped explaining, so nothing is ever in neither place.
		var shared = [];
		Object.keys( sharedCauses ).forEach( function ( key ) {
			if ( sharedCauses[ key ] < SHARED_CAUSE_MIN ) {
				return;
			}
			// What its rows stopped saying, which is a line four rows or more
			// say word for word, see refreshStatus(), and each such line once.
			// Found 2026-10-23. This quoted the whole line of the first file
			// with the cause, and a line carries whatever else is true of that
			// one file. Ten files nobody had described were all said to be sent
			// ahead of time while one was, or to have a name deleted twice
			// before because one had, and once the first had nothing else to
			// say the group left the bar while nine rows still named it. A
			// cause whose rows all still explain it is left to them.
			var lines = [],
				label = '';
			jobs.forEach( function ( job ) {
				var c = causeOf( job ) || {},
					line = noteLines[ job.id ];
				if ( c.key !== key ) {
					return;
				}
				label = c.label;
				if ( line && lineCounts[ line ] >= SHARED_CAUSE_MIN &&
					lines.indexOf( line ) === -1 ) {
					lines.push( line );
				}
			} );
			if ( lines.length ) {
				shared.push( { key: key, n: sharedCauses[ key ], text: lines.join( ' / ' ) } );
			} else if ( remedyFor( key ) ) {
				// Unless the group has a way out. Two files that want one name,
				// or a name taken on Commons, each say which name and whose, so
				// no two rows say the same and none collapsed. Left to them, the
				// group left the bar with the one button that names them all.
				// It stays, under the name of its cause, which is true of them
				// all.
				shared.push( { key: key, n: sharedCauses[ key ], text: label } );
			}
		} );
		shared.sort( function ( a, b ) {
			return b.n - a.n;
		} );
		if ( sessionLost ) {
			// One root cause, not a hundred and forty symptoms. While the
			// login is gone every one of those files has the same thing wrong
			// with it, and saying so once is the whole of what there is to say.
			notice = { type: 'error', text: 'You are no longer logged in, so the ' +
				'queue stopped. Log in again in another tab, come back and press ' +
				'Publish. Nothing was lost.' };
		} else if ( shared.length ) {
			// The types are those of the MessageWidget, notice, error, warning
			// and success, not those of mw.notify. Found 2026-10-24. Asked for
			// 'warn', which it does not know, the bar drew these and the
			// stopped files below as a grey notice with the information icon.
			// Without "The rows name it rather than repeating it." after the
			// groups since 4 November 2026: a sentence about how the page is
			// arranged, read every time, by people who can see the rows.
			notice = { type: 'warning', groups: shared, text: shared.map( function ( g ) {
				return plural( g.n, 'file' ) + ': ' + g.text;
			} ).join( '  ·  ' ) };
		} else if ( count.error ) {
			// "3 need attention" is a count, not a reason. The bar says what
			// KIND of attention, because the three kinds have three different
			// answers and only one of them is a button away.
			var stopped = jobs.filter( function ( j ) {
					return j.state === STATES.ERROR;
				} ),
				byName = stopped.filter( function ( j ) {
					return j.nameProblem;
				} ).length,
				byWarning = stopped.filter( function ( j ) {
					return !j.nameProblem && j.warnings;
				} ).length,
				other = stopped.length - byName - byWarning,
				kinds = [];
			if ( byName ) {
				kinds.push( byName + ' with a name Commons refuses (the button ' +
					'above renames them all at once)' );
			}
			if ( byWarning ) {
				kinds.push( byWarning + ' waiting for a decision about a warning, ' +
					'such as a duplicate' );
			}
			if ( other ) {
				kinds.push( other + ' stopped for another reason, written on the row' );
			}
			notice = { type: 'warning', text: plural( stopped.length, 'file' ) +
				' stopped: ' + kinds.join( '; ' ) + '.' };
		} else if ( unbound ) {
			// Being asked to find files again is a failure of this tool, so it
			// says which failure: no room, switched off, or a batch that
			// predates the browser keeping them at all.
			notice = { type: 'notice', text: plural( unbound, 'file' ) +
				' from an earlier run ' + ( unbound === 1 ? 'needs' : 'need' ) +
				' to be picked again' +
				( storageFull ? ', because this browser had no room to keep ' +
					( unbound === 1 ? 'it' : 'them' ) :
					keepBytesWanted === false ? ', because keeping a copy in the browser ' +
						'is switched off in Settings' : '' ) +
				'. ' + ( folderResumeAvailable ?
					'Press Reconnect above: one permission covers the whole batch. ' :
					'' ) +
				'The button above that offers to find ' +
				( unbound === 1 ? 'it' : 'them' ) +
				' in a folder takes the whole batch back in one dialog.' };
		}
		if ( dialog.notice ) {
			var noticeText = ( notice && notice.text ) || '';
			if ( noticeText !== noticeDismissed ) {
				// Either there is nothing to say, and the next thing said is
				// said afresh, or what there is to say is not what was put
				// away.
				noticeDismissed = null;
			}
			// An empty bar is still a bar. It was showing as a blank grey strip.
			var showNotice = !!noticeText && noticeText !== noticeDismissed;
			dialog.notice.toggle( showNotice );
			if ( notice ) {
				// setType does not return the widget, so this cannot be chained.
				dialog.notice.setType( notice.type );
				dialog.notice.setLabel( notice.text );
			}
			// Polite, and only here. This is the one place a change is
			// announced, which is the whole point of the rows having stopped
			// saying it: an assertive region, or one per row, would interrupt
			// whatever the user was reading a hundred and forty times.
			dialog.notice.$element.attr( {
				role: 'status',
				'aria-live': 'polite'
			} );
			// The way to put it away, built fresh beside the groups below for
			// the same reason: the message it is about changes under it.
			dialog.notice.$element.find( '.cbu-notice-close' ).remove();
			if ( showNotice ) {
				var dismiss = new OO.ui.ButtonWidget( {
					icon: 'close', framed: false, title: 'Hide this message',
					classes: [ 'cbu-notice-close' ]
				} );
				dismiss.on( 'click', function () {
					noticeDismissed = noticeText;
					dialog.notice.toggle( false );
				} );
				dialog.notice.$element.append( dismiss.$element );
			}
			// One button per group, so the number can be walked rather than
			// believed. Built fresh each time, because the groups are.
			dialog.notice.$element.find( '.cbu-group-jump' ).remove();
			( ( notice && notice.groups ) || [] ).forEach( function ( g ) {
				var button = new OO.ui.ButtonWidget( {
					label: 'Show these ' + g.n, framed: false, flags: [ 'progressive' ],
					classes: [ 'cbu-group-jump' ]
				} );
				button.on( 'click', function () {
					causeShown = g.key;
					dialog.onlyProblems.setValue( true );
					dialog.applyProblemFilter();
				} );
				dialog.notice.$element.append( button.$element );
				// And the way out, beside the way to look. Only when the
				// control behind it can actually act on these files: the
				// rename ticks the files whose NAME Commons refuses, so a
				// group held up by a clash or a taken name is pointed at the
				// same panel without pretending the button already tries them.
				var fix = remedyFor( g.key );
				if ( fix && dialog[ fix.button ] ) {
					var doIt = new OO.ui.ButtonWidget( {
						label: fix.label, framed: false, flags: [ 'progressive' ],
						classes: [ 'cbu-group-jump' ]
					} );
					doIt.on( 'click', function () {
						if ( fix.ticks ) {
							// The files of this cause are ticked here, because
							// the control acts on the selection. Said out loud,
							// because changing a selection under somebody is
							// only fair if they are told.
							var mine = jobs.filter( function ( j ) {
								return ( causeOf( j ) || {} ).key === g.key;
							} );
							// As the tool, so a file asked for by Publish
							// stays asked for when its tick goes. Drawn once
							// for them all, before the panel opens on them.
							ticksAtOnce( function () {
								asTool( function () {
									jobs.forEach( function ( j ) {
										if ( rows[ j.id ] ) {
											rows[ j.id ].check
												.setSelected( mine.indexOf( j ) !== -1 );
										}
									} );
								} );
							} );
							mw.notify( 'Ticked ' + plural( mine.length, 'file' ) +
								'. Type one title for them; a number is added ' +
								'to each.' );
						}
						// `true`: open, never shut. A second press of the
						// rename button puts its panel away, and this press
						// is for the panel whether or not it is open already.
						// The folder button takes no argument and ignores it.
						dialog[ fix.button ].emit( 'click', true );
					} );
					dialog.notice.$element.append( doIt.$element );
				}
			} );
		}
		dialog.content.$element.toggleClass( 'cbu-has-files', jobs.length > 0 );
		// An open row that was removed takes the reason for the button with it.
		refreshCollapseAll();
		// "Start queue" named the machinery; what the user is doing is putting
		// files on Commons, and with the bytes now going up on their own this
		// button IS the publish step. The count says how many are ready, which
		// is the number that differs from "all of them" and the one people are
		// surprised by afterwards.
		var tickedGo = paused && selected ?
			selectedJobs().filter( goesWhenTicked ).length : 0;
		dialog.startButton
			.setLabel( !paused ? 'Pause' :
				selected ?
					( tickedGo ? 'Publish ' + plural( tickedGo, 'ticked file' ) :
						'Publish the ticked files' ) :
					( readyToStart ? 'Publish ' + plural( readyToStart, 'file' ) :
						'Publish' ) )
			// The array form of setFlags only adds; passing [] left the button
			// blue and shouting "Pause" as the call to action.
			.setFlags( { primary: paused, progressive: paused } );
	}

	/*
	 * The workspace is built into a REAL PAGE, not a modal dialog.
	 *
	 * It used to be a full-screen OO.ui.ProcessDialog, and that was the wrong
	 * shell for three reasons. Codex says as much in as many words. Avoid a
	 * dialog when the information can be displayed in the main interface, and a
	 * dense form for hundreds of files is a workspace, not an interruption. It
	 * covered Commons instead of belonging to it, taking away the sidebar, the
	 * search box and the personal menu. And it had no URL, which matters more
	 * here than anywhere: this tool's whole promise is that a batch survives a
	 * crash, yet after one you landed on some unrelated page with no way to
	 * reload into the queue and no hint that it was waiting.
	 *
	 * Special:BlankPage renders the full skin with an empty content area, which
	 * is precisely what a gadget needs and what several long-standing Commons
	 * gadgets use. The tool now has an address that can be bookmarked, reloaded
	 * and linked to.
	 */
	var WORKSPACE_PAGE = 'Special:BlankPage/batch-upload';

	function onWorkspacePage() {
		return mw.config.get( 'wgCanonicalSpecialPageName' ) === 'Blankpage' &&
			/batch-upload/i.test( mw.config.get( 'wgPageName' ) || '' );
	}

	function buildWorkspace() {
		var dlg = {};
		// Created FIRST, and once. These three panels are handed to layouts far
		// below; declaring them further down meant the layout captured
		// undefined and the panel the code later wrote into was never in the
		// page, which is exactly how the preset manager became a button that
		// did nothing at all.
		dlg.$sessions = $( '<div>' ).addClass( 'cbu-sessions' ).hide();
		dlg.$rename = $( '<div>' ).addClass( 'cbu-copy-panel' ).hide();
		dlg.$presets = $( '<div>' ).addClass( 'cbu-copy-panel cbu-manager' ).hide();
		// The manager itself stands in Settings, not a button that goes and
		// fetches it. Applying needs files, so that copy leaves the Apply
		// buttons out and manages only.
		dlg.$presetsSetup = $( '<div>' ).addClass( 'cbu-manager' );
		dlg.$licenses = $( '<div>' ).addClass( 'cbu-manager' );


		// Asked for as the workspace opens, so that the first files added are
		// filtered without waiting for it. It used to be asked for beside the
		// folder button and went with it on 2026-09-25, and from then on
		// nothing asked for it before the first files of a session arrived.
		loadSiteLimits();
		dlg.picker = new OO.ui.SelectFileInputWidget( {
			multiple: true,
			droppable: true,
			showDropTarget: true,
			accept: [ 'image/*', 'video/*', 'audio/*', 'application/pdf' ]
		} );
		// Where the browser can hand a file back later, the file picker is the
		// one that returns handles rather than bare Files. The widget stays: it
		// is the drop target, and it is the picker everywhere else.
		if ( filePickingSupported() ) {
			dlg.picker.$element[ 0 ].addEventListener( 'click', function ( event ) {
				event.preventDefault();
				event.stopPropagation();
				pickFilesWithHandles();
			}, true );
		}
		dlg.picker.on( 'change', function ( files ) {
			if ( files && files.length ) {
				// Through the same filter as every other way in. Found
				// 2026-10-16. This is the picker in Firefox and Safari, and
				// everything in a camera folder chosen through it kept the raw
				// files and the videos, which the widget's own list of types
				// lets by. A file a row already stands for is taken whatever
				// it is, so choosing the files again after a reload binds
				// every one.
				var chosen = Array.prototype.slice.call( files );
				dlg.picker.setValue( [] );
				uploadableWhenKnown( chosen ).then( function ( ok ) {
					var listed = {};
					jobs.forEach( function ( job ) {
						listed[ job.identity ] = true;
					} );
					var taken = chosen.filter( function ( file ) {
						return listed[ identity( file ) ] || ok.indexOf( file ) !== -1;
					} );
					var told = tellVideosLeftOut( chosen, taken );
					if ( taken.length ) {
						addFiles( taken );
					} else if ( !told ) {
						mw.notify( 'Commons does not take that kind of file.',
							{ type: 'warn' } );
					}
				} );
			}
		} );

		/**
		 * Whether text dropped on this element is typed into it by the browser.
		 *
		 * @param {Element} node
		 * @return {boolean}
		 */
		function takesText( node ) {
			var name = String( ( node && node.nodeName ) || '' ).toLowerCase();
			return name === 'textarea' || !!( node && node.isContentEditable ) ||
				( name === 'input' &&
					/^(text|search|url|email|tel|number|password)$/i.test( node.type || 'text' ) );
		}

		// Dropping folders. The picker widget accepts any dropped file whose MIME
		// type is empty, and a dropped FOLDER arrives exactly like that, zero
		// bytes and no type, so without this it joined the list as a row that
		// could never be read. Directories are taken before the widget sees the
		// event, and several can be dropped together, which is the only way any
		// browser lets you choose more than one folder in one gesture.
		function onFolderDrop( event ) {
			var transfer = event.dataTransfer;
			if ( !transfer || !transfer.items || !transfer.items.length ) {
				return;
			}
			var items = Array.prototype.slice.call( transfer.items );
			// Only a drag that carries files, judged as the panel's dragover
			// judges it, so that a drop that listener allowed is never left
			// to the browser to open. Anything else belongs to whatever it is
			// dropped on. Found 2026-10-24. Every drop was claimed here,
			// before the rows below could see it, so a preset dragged onto a
			// file was never applied and left the row outlined, and text
			// dragged into a description box was not inserted.
			//
			// Not stopped, but still cancelled outside a text box, because
			// Firefox opens a dropped link in the tab unless the drop is
			// cancelled, and that takes the page away from the queue. The
			// row under it still gets it, since nothing stops it here.
			if ( Array.prototype.indexOf.call( transfer.types || [], 'Files' ) === -1 &&
				!( transfer.files && transfer.files.length ) &&
				!items.some( function ( item ) {
					return item.kind === 'file';
				} ) ) {
				if ( !takesText( event.target ) ) {
					event.preventDefault();
				}
				return;
			}
			// Both of these have to be called while the event is being handled;
			// the items are emptied the moment it returns.
			var entries = items.map( function ( item ) {
				return item.kind === 'file' && item.webkitGetAsEntry ?
					item.webkitGetAsEntry() : null;
			} );
			// Asked for HERE, while the event is still being handled, and used
			// by whichever branch below turns out to be the right one. A handle
			// is what lets a dropped file be handed back after a reload, so a
			// drop is worth as much as a pick.
			var handles = items.map( function ( item ) {
				return item.kind === 'file' && item.getAsFileSystemHandle ?
					item.getAsFileSystemHandle().catch( function () {
						return null;
					} ) : null;
			} );
			var insidePicker = dlg.picker && dlg.picker.$element[ 0 ]
				.contains( event.target );
			if ( !entries.some( function ( entry ) {
				return entry && entry.isDirectory;
			} ) ) {
				if ( handles.some( Boolean ) ) {
					// Ours in both places now: the widget would take the files
					// and throw the handles away with them.
					event.preventDefault();
					event.stopPropagation();
					if ( dlg.picker && dlg.picker.onDragLeave ) {
						dlg.picker.onDragLeave();
					}
					Promise.all( handles.filter( Boolean ) ).then( function ( found ) {
						return Promise.all( found.filter( function ( handle ) {
							return handle && handle.kind === 'file';
						} ).map( function ( handle ) {
							return handle.getFile().then( function ( file ) {
								return { file: file, handle: handle };
							}, function () {
								return null;
							} );
						} ) );
					} ).then( function ( picked ) {
						var got = picked.filter( Boolean );
						return rememberFileHandles( got.map( function ( entry ) {
							return { identity: identity( entry.file ), handle: entry.handle };
						} ) ).then( function () {
							return uploadableWhenKnown( got.map( function ( entry ) {
								return entry.file;
							} ) );
						} ).then( function ( ok ) {
							var told = tellVideosLeftOut( got.map( function ( entry ) {
								return entry.file;
							} ), ok );
							if ( ok.length ) {
								addFiles( ok );
							} else if ( got.length && !told ) {
								mw.notify( 'Commons does not take that kind of file.',
									{ type: 'warn' } );
							}
						} );
					} );
					return;
				}
				if ( insidePicker ) {
					return;                  // the widget knows what to do there
				}
				// Everywhere else in the panel it is ours, because the dragover
				// above told the browser a drop was allowed here. Leaving it to
				// the default action navigated the tab to the dropped photo and
				// took the whole workspace with it.
				event.preventDefault();
				event.stopPropagation();
				// Copied now, since the list is emptied once this returns,
				// and filtered once the wiki has said what it takes.
				var plain = Array.prototype.slice.call( transfer.files || [] );
				uploadableWhenKnown( plain ).then( function ( dropped ) {
					var told = tellVideosLeftOut( plain, dropped );
					if ( dropped.length ) {
						addFiles( dropped );
					} else if ( plain.length && !told ) {
						mw.notify( 'Commons does not take that kind of file.',
							{ type: 'warn' } );
					}
				} );
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			// The widget clears its own drop highlight in the handler we just
			// stopped, so it is cleared here instead.
			if ( dlg.picker && dlg.picker.onDragLeave ) {
				dlg.picker.onDragLeave();
			}
			var loose = [];
			var reads = items.map( function ( item, i ) {
				if ( !entries[ i ] ) {
					return Promise.resolve( [] );
				}
				if ( handles[ i ] ) {
					return handles[ i ].then( function ( handle ) {
						if ( !handle ) {
							return [];
						}
						if ( handle.kind !== 'directory' ) {
							return handle.getFile().then( function ( file ) {
								// Found 2026-10-16. A photograph dropped together
								// with a folder lost its handle here, so after a
								// reload Reconnect could not find it, where the
								// same file dropped alone was found. Only these
								// loose ones, since a folder's own files are
								// found again through the folder.
								loose.push( { identity: identity( file ), handle: handle } );
								return [ file ];
							} );
						}
						// Dropped folders are remembered too, so a batch that
						// arrived by drag can be rebound after a restart.
						return rememberFolder( handle ).then( function () {
							return readFolder( handle );
						} );
					} ).catch( function () {
						return [];
					} );
				}
				return readDroppedEntry( entries[ i ], 2 );
			} );
			// Out here, so that what the folders held can be compared with
			// what is kept of it once the wiki has said what it takes.
			var found = [];
			Promise.all( reads ).then( function ( groups ) {
				groups.forEach( function ( group ) {
					found = found.concat( group );
				} );
				// Before they are added, as the drop of files alone does, so a
				// reload straight after still has them.
				return rememberFileHandles( loose ).then( function () {
					return uploadableWhenKnown( found );
				} );
			} ).then( function ( files ) {
				var told = tellVideosLeftOut( found, files );
				if ( files.length ) {
					addFiles( files );
					updateFolderBar();
				} else if ( !told ) {
					mw.notify( 'Nothing in those folders can be uploaded here.',
						{ type: 'warn' } );
				}
			} );
		}

		// The way back that needs nothing to have been remembered at all.
		//
		// Pointing at the folder a batch came from rebinds every file in it by
		// name, size and date, in ONE dialog, which is the whole point, since
		// picking three hundred files again by hand is not a way out of
		// anything. It only BINDS: a folder holding more photographs than were
		// queued must not quietly add them, which is the one thing "Add a
		// folder" would do. It works in every browser, because the directory
		// upload control exists where the File System Access API does not.
		dlg.findButton = new OO.ui.ButtonWidget( {
			icon: 'search',
			label: 'Find them in a folder'
		} );
		dlg.findButton.toggle( false );
		dlg.findButton.on( 'click', findFilesInFolder );

		// Which folders are remembered, and a way to drop one. Without this the
		// list is invisible state: the tool would go on asking permission for a
		// folder the user stopped caring about, with nowhere to say so.
		dlg.$folders = $( '<div>' ).addClass( 'cbu-folders' ).hide();
		updateFolderBar = function () {
			if ( !dlg.$folders || !folderPickingSupported() ) {
				return;
			}
			getFolders().then( function ( list ) {
				dlg.$folders.empty().toggle( !!list.length );
				if ( !list.length ) {
					return;
				}
				dlg.$folders.append( $( '<span>' ).addClass( 'cbu-folders-label' )
					.text( plural( list.length, 'folder' ) + ' remembered:' ) );
				list.forEach( function ( handle ) {
					var forget = new OO.ui.ButtonWidget( {
						icon: 'close', framed: false,
						title: 'Forget ' + handle.name
					} );
					forget.on( 'click', function () {
						forgetFolder( handle ).then( updateFolderBar );
					} );
					dlg.$folders.append( $( '<span>' ).addClass( 'cbu-folder-chip' )
						.append( document.createTextNode( handle.name ),
							forget.$element ) );
				} );
			} );
		};

		// Published rows used to be removable only through a menu entry two
		// levels down, and not at all one by one, so a list that had done its
		// job stayed on screen for ever.
		// One press for every file whose captions wait for their button, so a
		// batch interrupted by a reload is not a click per row.
		dlg.captionsButton = new OO.ui.ButtonWidget( { flags: [ 'progressive' ] } );
		dlg.captionsButton.toggle( false );
		dlg.captionsButton.on( 'click', function () {
			jobs.filter( structuredWaiting ).forEach( askForCaptions );
		} );

		dlg.tidyButton = new OO.ui.ButtonWidget( { icon: 'checkAll' } );
		dlg.tidyButton.toggle( false );
		dlg.tidyButton.on( 'click', function () {
			dlg.clearButton.emit( 'click' );
		} );

		dlg.reconnectButton = new OO.ui.ButtonWidget( {
			label: 'Reconnect the remembered files', flags: [ 'progressive' ]
		} );
		dlg.reconnectButton.toggle( false );
		dlg.reconnectButton.on( 'click', function () {
			resumeFromRemembered( true ).then( function ( state ) {
				if ( state === 'partly-bound' ) {
					mw.notify( 'Some of them could not be read. They may have been ' +
						'moved or renamed since; add those again by hand.',
						{ type: 'warn' } );
				} else if ( state === 'no-match' ) {
					// Everything remembered was read, and pressing again reads
					// the same files, so the button goes and the rows point at
					// the magnifier instead.
					folderResumeAvailable = false;
					mw.notify( 'Nothing that was remembered matches the files still ' +
						'waiting. A file is matched by its name, its size and its ' +
						'date, so a re-exported copy counts as a different file.',
						{ type: 'warn' } );
					updateSummary();
				} else if ( state !== 'bound' ) {
					mw.notify( 'Nothing could be read back. Select the files by hand.',
						{ type: 'warn' } );
				}
				updateFolderBar();
				refreshAllRows();
			} );
		} );

		dlg.startButton = new OO.ui.ButtonWidget( {
			label: 'Publish', flags: [ 'primary', 'progressive' ]
		} );
		// When this press last started or paused the queue, see below.
		dlg.startButton.flippedAt = 0;
		dlg.startButton.on( 'click', function () {
			// The ticks as they were when the button was pressed, read once.
			// Found 2026-10-23. They were read again after the stopped files
			// below had been sent again, and each file sent again redraws the
			// list. With the problem filter on, a file that stops being held is
			// hidden, and unticked with it, so with only such files ticked the
			// press found nothing ticked, started the whole queue and published
			// every file that could go, descriptions copied down and still to be
			// corrected included.
			var ticked = paused ? selectedJobs() : [];
			// The second click of a double-click is not a second decision.
			// Found 2026-10-23. A double-click on "Publish 300 files" started
			// the queue and paused it again with one file sent, and one on
			// Pause, meant to stop a batch, stopped it and started it again at
			// once. Only a press that would turn the queue straight back is
			// ignored, so files ticked since, and the report of why nothing can
			// go, still answer every press.
			//
			// Files ticked before the press that paused the queue turn it
			// straight back too. Found 2026-10-24. Files ticked while the queue
			// ran make Pause read "Publish 2 ticked files" the moment it is
			// pressed, so the second click of a double-click on Pause published
			// the very files picked out to be corrected, ahead of the files
			// above them. A box ticked by hand after the pause is a press of its
			// own, however soon.
			if ( Date.now() - dlg.startButton.flippedAt < DOUBLE_CLICK_MS && ( ticked.length ?
				handTickedAt < dlg.startButton.flippedAt :
				!paused || jobs.some( goesWhenTicked ) ) ) {
				return;
			}
			// Files the server stopped go up again on this press, before
			// anything else is decided. Publish means "send what you can", and
			// what the storage refused on a bad minute is exactly that: the
			// user has nothing to correct, and being taken to the row to read
			// the failure again is not an answer. Only while the queue is
			// waiting, because while it runs this button means Pause.
			//
			// And only the ticked ones while files are ticked, because then the
			// press publishes those and nothing else. Found 2026-10-23. With two
			// files stopped by the storage and two others ticked, the button
			// said "Publish 2 ticked files" and published four, under a notice
			// saying the rest of the queue was untouched.
			if ( paused ) {
				var again = ticked.length ? ticked.filter( serverStopped ) :
					jobs.filter( serverStopped );
				if ( again.length ) {
					again.forEach( sendAgain );
					// With nothing ticked this press starts the queue, which sends
					// them in their turn, so the request sendAgain() makes for each
					// is taken back. Found 2026-10-23. Left standing, it outlived
					// Pause. The files went on publishing through the waiting
					// queue, ahead of the files listed above them, which went only
					// once it was started again. Only what this press asked for,
					// and a file is asked for only when it can go, which is what
					// starts the queue below.
					if ( !ticked.length ) {
						again.forEach( function ( job ) {
							job.publishNow = false;
						} );
					}
					mw.notify( 'Sending ' + plural( again.length, 'file', 'files' ) +
						' again that Commons could not store. This was the ' +
						'wiki\'s storage, not anything in the file.' );
				}
			}
			// Ticked files are what Publish means while there are any. It used
			// to be an entry in a menu called "With 3 selected" saying the same
			// word as the button beside it, which is two controls for one idea:
			// "ya para eso existe el boton publish" (2026-09-25). The button
			// says which of the two it will do, and the bin beside the list
			// reads the ticks the same way. The files it is handed are the ones
			// read at the press, see above.
			if ( paused && ticked.length ) {
				dlg.publishSelectedButton.emit( 'click', ticked );
				return;
			}
			// The banner about a dead session says to log in again and press
			// Publish, so the press is the answer even when nothing can go yet.
			// Found 2026-10-23. It was answered only once the queue started, so
			// with no file ready the report below returned first, the banner
			// stayed, and nothing was sent ahead of time again. Only while the
			// queue waits, which a dead session always leaves it doing, because
			// a press while it runs is Pause. The ticked files answer it in
			// their own handler, below.
			if ( paused ) {
				sessionBack();
			}
			// A disabled primary action at the end of a long form tells the user
			// nothing. If nothing can start, say why and open the offending
			// rows. This is what the "Check batch" button used to be for, and
			// it is the only moment anybody pressed it.
			//
			// Nothing that can go in a moment, rather than nothing that can go
			// this instant. Found 2026-10-17. With one large file whose bytes
			// were still going up ahead of time, Publish said it was on its way
			// and left the queue waiting, so nothing published it when its bytes
			// landed. The description just typed is in its settle window at the
			// moment of the press, too.
			if ( paused && jobs.length && !jobs.filter( eligibleSoon ).length ) {
				reportWhyNothingGoes();
				// Nothing is published while the queue waits, but what a dead
				// session held back is sent ahead of time again, and the banner
				// about it goes.
				pump();
				return;
			}
			paused = !paused;
			dlg.startButton.flippedAt = Date.now();
			pump();
		} );

		/*
		 * Publish the ticked files, and only those.
		 *
		 * RoyZuo, 2026-09-19: he uploads "a big batch of small batches", a
		 * dozen people photographed at one event. He describes the first file
		 * of a small batch and copies it down, which also writes over the files
		 * below that belong to another small batch, and he means to. What he
		 * could not do was publish only the ones the description actually fits
		 * before correcting the rest: "i cannot only upload CD when i've
		 * described CDE".
		 *
		 * No second queue and no per-file flag of its own. `publishNow` is the
		 * mechanism Retry and "Publish anyway" already use for one file asked
		 * for by name; this asks for several at once. The queue itself stays
		 * where it was, waiting, so describing the rest is still safe.
		 */
		dlg.publishSelectedButton = new OO.ui.ButtonWidget( {
			label: 'Publish the ticked files'
		} );
		dlg.publishSelectedButton.on( 'click', function ( picked ) {
			// The user is asking for work again, so the banner about a dead
			// session is answered by the asking, exactly as Publish answers it,
			// and before the plan, whether or not anything can go. Found
			// 2026-10-23. It was answered only once a ticked file went, so with
			// none of them ready the banner stayed and nothing was sent ahead
			// of time again.
			sessionBack();
			// `picked` is what Publish read as ticked before it sent any of them
			// again, which may have taken the ticks off, see there.
			var plan = publishPlan( picked || selectedJobs(), eligibleSoon, STATES,
					publishInFlight ),
				going = plan.going,
				held = plan.held;
			// Whatever cannot go is marked either way. Flagging only when
			// NOTHING could go meant that "2 other ticked files stayed" named
			// a number and pointed at nothing.
			markOffenders( held );
			if ( !going.length ) {
				if ( held.length ) {
					focusJob( held[ 0 ] );
				}
				mw.notify( held.length ?
					'None of the ticked files can go yet. ' +
						plural( held.length, 'file is', 'files are' ) +
						' marked below, with the reason on the row.' :
					'Those files are on their way up or published already.',
				{ type: 'warn' } );
				// None of them goes, but what a dead session held back is sent
				// ahead of time again, and the banner about it goes.
				pump();
				return;
			}
			// A file whose own attempt has not sent its publish yet is asked
			// for where that attempt looks, see attemptBeforePublish(). Not on
			// its row, where the request would outlive an attempt that stopped
			// in error and send the file the moment the error was put right,
			// with the queue waiting.
			going.forEach( function ( job ) {
				if ( attemptBeforePublish( job ) ) {
					askedNow[ job.id ] = true;
				} else {
					job.publishNow = true;
				}
			} );
			logEvent( 'publishing the ticked files', { files: going.length,
				already: plan.already.length, held: held.length,
				queuePaused: paused } );
			pump();
			mw.notify( 'Publishing ' + plural( going.length, 'ticked file' ) +
				'. ' + ( plan.already.length ? plural( plan.already.length,
					'other ticked file' ) + ' already on the way. ' : '' ) +
				( held.length ? plural( held.length, 'ticked file' ) +
					' cannot go yet and is marked below. ' : '' ) +
				'The rest of the queue is untouched.' );
		} );

		dlg.copyPanel = new CopyPanel();

		// No action copies from a file already on Commons. Asked on 2026-10-24,
		// after it had come back to the toolbar as one of its own: he has no
		// use for it, and a button nobody wants is one more thing to read.
		// The panel copies from the row it is opened on, see copyDownFrom().

		dlg.setupButton = new OO.ui.ButtonWidget( {
			label: 'Settings', icon: 'settings'
		} );
		dlg.showScreen = function ( which ) {
			var settingsUp = which === 'settings';
			dlg.$queue.toggle( !settingsUp );
			dlg.$setup.toggle( settingsUp );
			dlg.setupButton.setLabel( settingsUp ? 'Back to the files' : 'Settings' );
			dlg.setupButton.setIcon( settingsUp ? 'previous' : 'settings' );
			dlg.setupButton.$element.find( 'a' )
				.attr( 'aria-expanded', String( settingsUp ) );
			if ( !settingsUp ) {
				updateSummary();
			}
		};
		dlg.setupButton.on( 'click', function () {
			dlg.showScreen( dlg.$setup.is( ':visible' ) ? 'queue' : 'settings' );
		} );

		// "Session" already means the login session in this dialog, and both
		// meanings can be on screen at once.
		/**
		 * The editor for one preset, used for a new one and for an existing one.
		 *
		 * Every field can be left empty, and empty means "this preset does not
		 * carry that field" rather than "set it to nothing". The dropdowns get
		 * an explicit empty option saying so, because a select with a blank row
		 * otherwise reads as a mistake.
		 *
		 * @param {Object|null} preset Null for a new one
		 */
		/*
		 * Redraw every managed list after any change.
		 *
		 * The guard used to be `:visible`, which is false for the whole queue
		 * screen while Settings is up, that is, precisely when presets are
		 * edited. So the panel beside the files kept its old rows, and their
		 * closures held positions that no longer meant anything.
		 *
		 * A panel with an editor open is left alone instead: rebuilding it
		 * would throw away what the user was halfway through typing, which is
		 * what happened on every keystroke in the settings form next to it.
		 */
		function refreshPresetPanels() {
			// The tag on a row with no preset is shown only when there is a
			// preset to offer, so saving the first one has to light them up
			// and deleting the last one has to put them away.
			Object.keys( rows ).forEach( function ( id ) {
				rows[ id ].refreshPresetTag();
				// And the copy button of a file whose record does not say what
				// it was given, which is measured against the presets instead,
				// see hasCopyableMeta(). Found 2026-10-24. The rows are drawn
				// before the presets arrive, and nothing drew it again after.
				rows[ id ].refreshCopyDown();
			} );
			// And so is the toolbar's Presets button. The bar it opens is for
			// applying one, and the default preset is never in it. Found
			// 2026-10-23, when it was asked why someone with no presets was
			// shown an empty list of them. Presets are made in Settings, with
			// "New preset", and out of a described file, with "Save as preset"
			// in its form.
			var applicable = !dlg.presetButton || applicablePresets().length > 0;
			if ( dlg.presetButton ) {
				dlg.presetButton.toggle( applicable );
			}
			if ( !dlg.$presets.data( 'cbu-editing' ) ) {
				renderPresets( dlg.$presets, true );
				// Put away with its button, unless an editor is open in it.
				if ( !applicable ) {
					dlg.$presets.hide();
				}
			}
			if ( !dlg.$presetsSetup.data( 'cbu-editing' ) ) {
				renderPresets( dlg.$presetsSetup, false );
			}
			if ( !dlg.$licenses.data( 'cbu-editing' ) ) {
				renderLicenses();
			}
			// The language box in Settings shows the Default preset's language,
			// which an edit to that preset, a new default or the presets
			// arriving from the wiki can each move.
			if ( dlg.showDefaultLanguage ) {
				dlg.showDefaultLanguage();
			}
		}

		/**
		 * Leave the editor and go back to the list.
		 *
		 * The flag that stops a redraw from throwing away a half-typed form has
		 * to be cleared FIRST, or the very redraw that closes the editor is the
		 * one it protects against, which is why Save and Cancel left the form
		 * on screen while the licence editor, which calls its own renderer
		 * directly, closed properly.
		 *
		 * @param {jQuery} $into
		 */
		function closePresetEditor( $into ) {
			$into.data( 'cbu-editing', false );
			// Back to the strip it was taken out of, so the bar of presets
			// stays where the toolbar put it.
			if ( $into.data( 'cbu-from-sticky' ) ) {
				$into.removeData( 'cbu-from-sticky' );
				dlg.$stickyPanels.append( $into );
			}
			// Set by whoever sent the user here from somewhere that is still
			// open behind this. Read and cleared before the redraw, so a
			// second visit to the editor does not inherit the first one's way
			// back.
			var back = $into.data( 'cbu-after-editor' );
			$into.removeData( 'cbu-after-editor' );
			// Still redrawn, because saving or deleting a preset changes the
			// bar, the Settings list and the tag on every row.
			refreshPresetPanels();
			if ( back ) {
				$into.hide();
				back();
			}
		}

		/**
		 * @param {Object|null} preset The preset being edited, or a draft
		 * @param {jQuery} $into
		 * @param {boolean} [seeded] The preset is a DRAFT built from a file and
		 *  has never been in the list, so saving it adds it rather than
		 *  writing one back
		 */
		function openPresetEditor( preset, $into, seeded ) {
			// A twelve field form does not belong in the strip under the
			// toolbar. That strip is capped at 42vh and scrolls, so pressing +
			// in the presets bar produced a cramped box with a scrollbar of
			// its own, inside a sticky header, with the form in it. Reported
			// 2026-09-25. The panel moves into the page for as long as the
			// form is open, where it takes the height it needs and the PAGE
			// scrolls, and goes back to the strip when the form closes.
			if ( $into.parent().hasClass( 'cbu-sticky-panels' ) ) {
				$into.data( 'cbu-from-sticky', true );
				dlg.$listHead.before( $into );
				$into[ 0 ].scrollIntoView( { block: 'nearest' } );
			}
			// A copy, so that a language taken out of the list under the
			// Description box is gone from the preset only once it is saved,
			// and Cancel leaves the preset as it was.
			var meta = $.extend( {}, ( preset && preset.meta ) || {} );
			// The box shows the first line of the list the preset carries,
			// which is the text applying it writes there. Found 2026-10-24. A
			// preset written by hand as a list alone opened with the box
			// empty, and so with nothing it writes in sight. An empty first
			// line leaves the box empty, and Save drops such a list, see
			// blankFirstDescription().
			if ( Array.isArray( meta.descriptions ) && meta.descriptions.length ) {
				syncDescriptionFields( meta, [ 'descriptions' ] );
			}
			var leave = { data: '', label: 'leave as it is' },
				// Cleaned as the page will use it, and offered whatever it is,
				// so that a save which did not touch the box writes it back.
				// See templateOptionsFor().
				heldTemplate = meta.template ? templateFor( { meta: meta } ) : '',
				fName = new OO.ui.TextInputWidget( {
					value: preset ? preset.name : '',
					placeholder: 'e.g. Museo Alejandro Otero'
				} ),
				fTemplate = new OO.ui.DropdownInputWidget( {
					options: [ leave ].concat( templateOptionsFor( heldTemplate ) ),
					value: heldTemplate
				} ),
				fLicense = new OO.ui.DropdownInputWidget( {
					options: [ leave ].concat( licenseOptionsFor( meta.license ) ),
					value: meta.license || ''
				} ),
				fDescription = new OO.ui.MultilineTextInputWidget( {
					value: meta.description || '', rows: 2, autosize: true
				} ),
				fSource = new OO.ui.TextInputWidget( { value: meta.source || '' } ),
				fAuthor = new OO.ui.TextInputWidget( { value: meta.author || '' } ),
				fDate = new OO.ui.TextInputWidget( {
					value: meta.date || '', placeholder: 'YYYY-MM-DD, rarely useful in a preset'
				} ),
				fLocation = new OO.ui.TextInputWidget( {
					value: meta.location || '', placeholder: 'lat lon'
				} ),
				fExtra = new OO.ui.MultilineTextInputWidget( {
					value: meta.extra || '', rows: 2, autosize: true
				} ),
				// Both of these came over from the batch settings when the two
				// ideas were merged: a default preset has to be able to say
				// everything a new file needs, including a licence template
				// this wiki does not list and the language of its description.
				fLicenseCustom = new OO.ui.TextInputWidget( {
					value: meta.licenseCustom || '', placeholder: 'e.g. GJSTU-2.0'
				} ),
				fLang = makeLanguageInput( meta.lang || '' ),
				fCats = new mw.widgets.CategoryMultiselectWidget( { api: new mw.Api() } );
			fCats.setValue( meta.categories || [] );

			var fLicenseCustomField = new OO.ui.FieldLayout( fLicenseCustom, {
					label: 'Licence template', align: 'top'
				} ),
				fLangField = new OO.ui.FieldLayout( fLang, {
					label: 'Description language', align: 'top',
					classes: [ 'cbu-narrow' ]
				} );
			fLicenseCustomField.toggle( fLicense.getValue() === CUSTOM_LICENSE );
			fLicense.on( 'change', function ( value ) {
				fLicenseCustomField.toggle( value === CUSTOM_LICENSE );
			} );
			var fDateField = new OO.ui.FieldLayout( fDate, {
				label: 'Date', align: 'top', classes: [ 'cbu-narrow' ]
			} );
			function checkPresetLanguage() {
				// A preset may deliberately leave the language alone, and an
				// empty box is how it says so, that is not a problem to report.
				var problem = fLang.settledValue().trim() ?
					fLang.problemNow() : null;
				fLang.setValidityFlag( !problem );
				fLangField.setNotices( problem ? [ problem ] : [] );
			}
			function checkPresetDate() {
				var problem = dateProblem( fDate.getValue() );
				fDate.setValidityFlag( !problem );
				fDateField.setNotices( problem ? [ problem.message ] : [] );
			}
			fLang.on( 'change', checkPresetLanguage );
			// Once the box is left, and once Commons has answered about the
			// template, since es-419 is a whole code only then.
			fLang.$input.on( 'blur', checkPresetLanguage );
			fLang.on( 'verdict', checkPresetLanguage );
			fDate.on( 'change', checkPresetDate );
			restrictDateInput( fDate, checkPresetDate );
			loadLanguages().then( checkPresetLanguage );
			checkPresetLanguage();
			checkPresetDate();

			// The languages the preset writes besides the one in the box, so
			// that nothing it writes is out of sight. Found 2026-10-24. Only
			// the box was shown, so a preset made from a file described in
			// English and Spanish wrote the Spanish onto every file it was
			// given though no box held it, and once the English was emptied
			// it wrote the Spanish alone over each file's own description.
			// Each one can be taken out here. What is listed is what Save
			// writes. Nothing while the box is empty, and none in the box's
			// own language once the box has been changed, since the box then
			// takes its place.
			var fOthers = new OO.ui.Widget(),
				fOthersField = new OO.ui.FieldLayout( fOthers, {
					label: 'Other languages', align: 'top', classes: [ 'cbu-span' ],
					help: 'Written with the description above, each in its own ' +
						'language. Emptying that box leaves these out too.'
				} );
			function showOthers() {
				var text = fDescription.getValue().trim(),
					lang = fLang.settledValue().trim(),
					rewritten = text !== ( meta.description || '' ) ||
						lang !== ( meta.lang || '' ),
					shown = 0;
				fOthers.$element.empty();
				if ( Array.isArray( meta.descriptions ) ) {
					descriptionList( meta ).forEach( function ( item, i ) {
						if ( !i || !item.text.trim() ||
							( rewritten && item.lang === ( lang.toLowerCase() || 'en' ) ) ) {
							return;
						}
						var held = meta.descriptions[ i ],
							drop = new OO.ui.ButtonWidget( {
								icon: 'trash', framed: false, flags: [ 'destructive' ],
								title: 'Leave this language out of the preset'
							} );
						drop.on( 'click', function () {
							meta.descriptions = meta.descriptions.filter( function ( entry ) {
								return entry !== held;
							} );
							showOthers();
						} );
						fOthers.$element.append( $( '<div>' ).addClass( 'cbu-nearby-item' )
							.append( $( '<span>' ).text( item.text ),
								$( '<span>' ).addClass( 'cbu-nearby-dist' )
									.text( ' ' + item.lang + ' ' ),
								drop.$element ) );
						shown++;
					} );
				}
				fOthersField.toggle( shown > 0 && !!text );
			}
			fDescription.on( 'change', showOthers );
			fLang.on( 'change', showOthers );
			showOthers();

			// A draft made from a file is not in the list yet, so saving it
			// makes a preset rather than changing one. Found 2026-10-24. It
			// opened headed Editing "" with a button saying Save changes.
			var save = new OO.ui.ButtonWidget( {
					label: preset && !seeded ? 'Save changes' : 'Create preset',
					flags: [ 'progressive' ]
				} ),
				cancel = new OO.ui.ButtonWidget( { label: 'Cancel' } );

			save.on( 'click', function () {
				var name = fName.getValue().trim();
				if ( !name ) {
					mw.notify( 'A preset needs a name.', { type: 'warn' } );
					return;
				}
				// Built through presetFromMeta so the "only what is filled in"
				// rule lives in one place and stays tested.
				// A draft built from a file is not in the list and is not
				// supposed to be: "Save the first one's fields as a preset"
				// hands this editor a preset object it has just made, and
				// taking indexOf( it ) === -1 as proof that it had been
				// deleted meant that door refused every single time, with a
				// message about something that had not happened.
				var at = preset && !seeded ? presets.indexOf( preset ) : -1;
				if ( preset && !seeded && at === -1 ) {
					mw.notify( 'That preset was deleted while this was open, ' +
						'so it was not saved back.', { type: 'warn' } );
					closePresetEditor( $into );
					return;
				}
				// Two presets with one name are told apart by nothing. The bar
				// shows the same word twice, presetNamed() answers with the
				// first of them, so dragging the second onto a file applies the
				// first, and deleting one leaves the other behind looking
				// exactly like it. The check used to ask `!preset`, that is,
				// only when the editor had been opened blank, so both of the
				// doors that hand it a preset went round it: the draft built
				// out of a file, which is the usual way one is made, and
				// renaming an existing preset onto another's name.
				var clash = presetNamed( name );
				if ( clash && clash !== presets[ at ] ) {
					mw.notify( 'You already have a preset called ' + name +
						'. Give this one a different name.', { type: 'warn' } );
					return;
				}
				var typed = {
						template: fTemplate.getValue(),
						description: fDescription.getValue().trim(),
						date: fDate.getValue().trim(),
						source: fSource.getValue().trim(),
						author: fAuthor.getValue().trim(),
						license: fLicense.getValue(),
						licenseCustom: fLicenseCustom.getValue().trim(),
						lang: fLang.settledValue().trim(),
						categories: fCats.getValue(),
						location: fLocation.getValue().trim(),
						extra: fExtra.getValue().trim()
					},
					// Refused here, for the reason the row gives, rather than
					// spread over a batch whose every file it would then hold.
					licenceProblem = typed.license === CUSTOM_LICENSE &&
						customLicence( typed.licenseCustom ).problem,
					// Built on top of what the preset already held, not from the
					// form alone: a preset made from a file also carries the
					// multilingual description list and the template's own
					// parameters, and this form has no box for either. Saving
					// from the form alone quietly dropped them, and applying the
					// preset afterwards then appeared to do nothing at all.
					base = $.extend( {}, meta, typed );
				if ( typed.description !== ( meta.description || '' ) ||
					typed.lang !== ( meta.lang || '' ) ) {
					// The box holds the first language only, so only the first
					// is rewritten, as applyCopiedMeta() does for a copy, and the
					// others listed under it are kept. Found 2026-10-24. The list
					// followed the one text, and a preset made from a file
					// described in English and Spanish lost the Spanish for good
					// once its English was edited, and so did every file it was
					// applied to afterwards.
					var others = Array.isArray( meta.descriptions ) &&
						!blankDescriptions( meta.descriptions ) ?
						descriptionList( meta ).slice( 1 ) : [];
					syncDescriptionFields( base, [ 'description' ] );
					var first = base.descriptions[ 0 ];
					base.descriptions = [ first ].concat( others.filter( function ( item ) {
						return item.lang !== first.lang && item.text.trim();
					} ) );
				}
				var made = presetFromMeta( name, base ),
					before = at === -1 ? null : presets[ at ],
					// The parameters were read with the template the preset gave,
					// and inside another one they are unknown names the file page
					// does not show. So they go when the template is changed, and
					// stay whenever it is not. A preset that gave no template has
					// none to measure them against, and keeps them.
					dropped = !!( heldTemplate && made.meta.params &&
						templateKey( typed.template ) !== templateKey( heldTemplate ) );
				if ( dropped ) {
					delete made.meta.params;
				}
				// customLicence() finds nothing wrong with an empty box, which on
				// a row only means the template is still to be typed, and the row
				// holds the file until it is. Found 2026-10-24. Saved in a preset,
				// the choice with nothing behind it reached every file the preset
				// was given to, and in the Default preset usableLicense() turned
				// it into CC BY-SA 4.0 as the uploader's own work on every new
				// file, whatever its source and author said.
				if ( typed.license === CUSTOM_LICENSE && !typed.licenseCustom ) {
					mw.notify( 'Type the licence template, or choose a licence from ' +
						'the list.', { type: 'warn' } );
					return;
				}
				if ( licenceProblem ) {
					mw.notify( licenceProblem, { type: 'warn' } );
					return;
				}
				if ( at === -1 ) {
					presets.push( made );
				} else {
					// presetFromMeta builds a fresh object, so the flag has to
					// be carried across: editing the default preset must not
					// quietly stop it being the default.
					made.isDefault = presets[ at ].isDefault;
					presets[ at ] = made;
				}
				// The form stays open when the save fails, because it holds
				// the only copy of what was typed, and the list goes back to
				// what the page says: pressing Save again after a failed
				// attempt would otherwise add a second copy of the same
				// preset, which the name guard would then refuse as a clash
				// with the ghost the first attempt left behind.
				//
				// And no second press while this one is out. Found 2026-10-24.
				// The second click of a double-click found the preset already
				// replaced in the list, said it had been deleted, closed the
				// form and lost the edit when the first save was refused, and
				// on a new preset it reported a clash with itself.
				save.setDisabled( true );
				savePresetsOr( function () {
					save.setDisabled( false );
					var now = presets.indexOf( made );
					if ( now === -1 ) {
						return;
					}
					if ( before ) {
						presets[ now ] = before;
					} else {
						presets.splice( now, 1 );
					}
				}, function () {
					mw.notify( dropped ? 'Saved, without the parameters it held for ' +
						heldTemplate + '.' : 'Saved.' );
					// Only while this form is still the one in the panel. Cancel
					// may have closed it while the save was out, and another
					// form may have been opened in its place since. The lists
					// are redrawn either way, and a panel holding a form is
					// left alone by that.
					if ( $.contains( $into[ 0 ], save.$element[ 0 ] ) ) {
						closePresetEditor( $into );
					} else {
						refreshPresetPanels();
					}
				} );
			} );
			cancel.on( 'click', function () {
				closePresetEditor( $into );
			} );

			$into.data( 'cbu-editing', true ).empty().append( new OO.ui.FieldsetLayout( {
				label: preset && !seeded ?
					'Editing "' + preset.name + '"' +
						( preset.isDefault ?
							', what every new file starts from' : '' ) :
					'New preset',
				// Two columns, with the three that need the room crossing both.
				// The nine that are left are short and independent of each
				// other, a name, a source, an author, a licence, so pairing
				// them costs no reading and halves a form that otherwise runs
				// past the bottom of the screen.
				classes: [ 'cbu-fields', 'cbu-two-col' ],
				items: [
					new OO.ui.FieldLayout( fName, { label: 'Name', align: 'top' } ),
					new OO.ui.FieldLayout( fTemplate, {
						label: 'Description template', align: 'top' } ),
					new OO.ui.FieldLayout( fDescription, {
						label: 'Description', align: 'top',
						classes: [ 'cbu-wide', 'cbu-span' ] } ),
					fOthersField,
					new OO.ui.FieldLayout( fCats, {
						label: 'Categories', align: 'top', classes: [ 'cbu-span' ] } ),
					new OO.ui.FieldLayout( fSource, { label: 'Source', align: 'top' } ),
					new OO.ui.FieldLayout( fAuthor, { label: 'Author', align: 'top' } ),
					new OO.ui.FieldLayout( fLicense, { label: 'Licence', align: 'top' } ),
					fLicenseCustomField,
					fLangField,
					new OO.ui.FieldLayout( fLocation, {
						label: 'Location', align: 'top', classes: [ 'cbu-narrow' ] } ),
					fDateField,
					new OO.ui.FieldLayout( fExtra, {
						label: 'Other information', align: 'top',
						classes: [ 'cbu-span' ] } )
				]
			} ).$element, $( '<div>' ).addClass( 'cbu-copy-actions' )
				.append( save.$element, cancel.$element ) );
		}

		/**
		 * The licence list, managed the way presets are.
		 *
		 * The seven licences the tool ships with used to be a fixed prefix that
		 * only a free-text box could be appended to. They are the user's list
		 * now: renameable, removable, and with one of them marked as what a new
		 * file is given, which is the default preset's licence, held in one
		 * place rather than copied into a second setting.
		 */
		function renderLicenses() {
			if ( !settings ) {
				return;
			}
			dlg.$licenses.data( 'cbu-editing', false );
			// Seeded in memory only. Writing the page from here would have
			// meant that a settings request which failed, loadSettings hands
			// back the defaults when it does, could overwrite a real settings
			// page with the shipped ones. It is saved with the next change the
			// user actually makes.
			seedLicenses();
			var list = settings.licenses || [],
				preset = defaultPreset(),
				// null when the presets are not in hand yet, and when the
				// default preset carries a template typed in by hand rather
				// than one from this list. Neither is a licence on the list, so
				// nothing is marked, and, importantly, nothing is protected
				// from deletion on the strength of a marker that is not there.
				current = preset && preset.meta.license !== CUSTOM_LICENSE ?
					preset.meta.license : null;
			dlg.$licenses.empty();
			if ( presetsUnread ) {
				// Found 2026-10-24. After the presets page failed to load this
				// said it was still reading them for the rest of the session,
				// beside a list of presets saying they could not be read, and
				// every Make default did nothing and said nothing. The default
				// licence is the default preset's, there is none to give it to,
				// and a page that was not read is never written over.
				dlg.$licenses.append( $( '<div>' ).addClass( 'cbu-nearby-dist' )
					.text( 'Your presets could not be read this time, so which ' +
						'licence is the default is not known and cannot be ' +
						'changed. Reload the page to try again.' ) );
			} else if ( !preset ) {
				dlg.$licenses.append( $( '<div>' ).addClass( 'cbu-nearby-dist' )
					.text( 'Reading your presets, so which one is the default ' +
						'is not known yet…' ) );
			} else if ( !current ) {
				dlg.$licenses.append( $( '<div>' ).addClass( 'cbu-nearby-dist' )
					.text( 'The default preset uses a template typed in by ' +
						'hand, so none of these is the default.' ) );
			}
			list.forEach( function ( item, index ) {
				var isDefault = item.data === current,
					name = new OO.ui.LabelWidget( { label: item.label } ),
					code = $( '<span>' ).addClass( 'cbu-nearby-dist' )
						.text( ' ' + item.data + ' ' ),
					edit = new OO.ui.ButtonWidget( {
						icon: 'edit', framed: false, title: 'Rename this licence'
					} ),
					// The last one cannot go. An empty box is not a choice, and
					// a file with no licence can never be uploaded.
					drop = new OO.ui.ButtonWidget( {
						icon: 'trash', framed: false, flags: [ 'destructive' ],
						disabled: list.length < 2 || isDefault,
						title: list.length < 2 ?
							'The last licence cannot be removed' :
							isDefault ? 'This is the default, give another ' +
								'licence that job first' : 'Remove from the list'
					} ),
					star = isDefault ?
						$( '<span>' ).addClass( 'cbu-preset-default' ).text( 'Default' )
							.attr( 'title', 'What a new file is given' ) :
						// Not offered while the presets are unread, when it
						// could only do nothing, see above.
						!presetsUnread && new OO.ui.ButtonWidget( {
							label: 'Make default', framed: false,
							title: 'New files will be given this licence'
						} );
				edit.on( 'click', function () {
					openLicenseEditor( item, index );
				} );
				if ( !isDefault && star ) {
					star.on( 'click', function () {
						var preset = defaultPreset();
						// A press that finds its change already made does nothing.
						// Found 2026-10-24. The card is drawn again only when the
						// save answers, so the second click of a double click hit
						// the same button, took the licence the first had just set
						// as the one to go back to, and after both saves were
						// refused memory kept it under two notices saying the list
						// was as it was.
						if ( !preset || preset.meta.license === item.data ) {
							return;
						}
						// Nor while another change of the default is out, see
						// movingDefault.
						if ( movingDefault ) {
							return;
						}
						movingDefault = true;
						var wasLicense = preset.meta.license,
							wasCustom = preset.meta.licenseCustom;
						preset.meta.license = item.data;
						delete preset.meta.licenseCustom;
						savePresetsOr( function () {
							preset.meta.license = wasLicense;
							if ( wasCustom !== undefined ) {
								preset.meta.licenseCustom = wasCustom;
							}
							renderLicenses();
						}, function () {
							renderLicenses();
							refreshPresetPanels();
							mw.notify( 'New files will be given ' + item.label + '.' );
						} ).always( function () {
							movingDefault = false;
						} );
					} );
				}
				drop.on( 'click', function () {
					var at = list.indexOf( item ),
						removed = list.splice( at, 1 )[ 0 ],
						undo = new OO.ui.ButtonWidget( {
							label: 'Undo', framed: false
						} );
					undo.on( 'click', function () {
						if ( list.indexOf( removed ) !== -1 ) {
							return;          // already back
						}
						list.splice( Math.min( at, list.length ), 0, removed );
						undo.setDisabled( true );
						saveSettingsOr( function () {
							var back = list.indexOf( removed );
							if ( back !== -1 ) {
								list.splice( back, 1 );
							}
						} );
						renderLicenses();
						refreshLicenseOptions();
					} );
					// Said once the page has it, as a deleted preset is, so a
					// refusal is not preceded by an Undo for what never went.
					saveSettingsOr( function () {
						if ( list.indexOf( removed ) === -1 ) {
							list.splice( Math.min( at, list.length ), 0, removed );
						}
					}, function () {
						mw.notify( $( '<span>' ).append( document.createTextNode(
							'Removed ' + removed.label + '. ' ), undo.$element ) );
					} );
					renderLicenses();
					refreshLicenseOptions();
				} );
				dlg.$licenses.append( $( '<div>' ).addClass( 'cbu-nearby-item' )
					.append( name.$element, code,
						isDefault ? star : star && star.$element,
						edit.$element, drop.$element ) );
			} );
			var add = new OO.ui.ButtonWidget( {
				label: 'Add a licence…', framed: false, icon: 'add'
			} );
			add.on( 'click', function () {
				openLicenseEditor( null, -1 );
			} );
			dlg.$licenses.append( $( '<div>' ).addClass( 'cbu-copy-actions' )
				.append( add.$element ) );
		}

		/*
		 * Whether a Make default is being saved, from the licence card or from
		 * the presets list, which both change what a new file starts from.
		 *
		 * Found 2026-10-25. Neither is drawn again before the save answers, so
		 * a Make default pressed on another row in that time took the default
		 * the first press had set, and not yet saved, as the one to go back
		 * to, and its own text was read once the first had been taken back.
		 * With the first save refused, the tab kept a default the page never
		 * had, or a notice named a licence no saved text carried. So one
		 * change of the default at a time, held here because the card and the
		 * list are drawn anew on every answer, and let go however it ends.
		 */
		var movingDefault = false;

		function openLicenseEditor( item, index ) {
			var fCode = new OO.ui.TextInputWidget( {
					value: item ? item.data : '',
					placeholder: 'template name, e.g. GJSTU-2.0'
				} ),
				fLabel = new OO.ui.TextInputWidget( {
					value: item ? item.label : '',
					placeholder: 'what the box should say'
				} ),
				save = new OO.ui.ButtonWidget( {
					label: item ? 'Save changes' : 'Add it',
					flags: [ 'progressive' ]
				} ),
				cancel = new OO.ui.ButtonWidget( { label: 'Cancel' } );
			save.on( 'click', function () {
				// The braces are added when the page is written, so a name
				// typed WITH them produced {{{{PD-old-100}}}} on every file
				// that used it.
				var data = fCode.getValue().trim()
					.replace( /^\s*\{+\s*/, '' ).replace( /\s*\}+\s*$/, '' )
					.trim();
				if ( !data ) {
					mw.notify( 'A licence needs a template name.', { type: 'warn' } );
					return;
				}
				if ( data === CUSTOM_LICENSE ) {
					mw.notify( 'That name is reserved for "Another template…".',
						{ type: 'warn' } );
					return;
				}
				var clash = ( settings.licenses || [] ).filter( function ( other, i ) {
					return other.data === data && i !== index;
				} ).length;
				if ( clash ) {
					mw.notify( 'That template is already on the list.',
						{ type: 'warn' } );
					return;
				}
				var made = { data: data, label: fLabel.getValue().trim() || data },
					was = index === -1 ? null : settings.licenses[ index ],
					// The default is held by template name, so renaming the
					// template has to carry the default with it.
					preset = defaultPreset(),
					moved = was && preset && preset.meta.license === was.data ? preset : null;
				if ( was ) {
					settings.licenses[ index ] = made;
				} else {
					settings.licenses.push( made );
				}
				if ( moved ) {
					moved.meta.license = made.data;
				}
				// The Default preset is saved only once the list holds the new
				// name. Found 2026-10-23. The two were saved side by side, so a
				// list the page refused left the Default naming a licence the
				// stored list did not have. A refused list now takes the
				// Default back with it. A refused preset is reported by
				// savePresetsOr(), and new files keep the old name.
				saveSettingsOr( function () {
					var at = settings.licenses.indexOf( made );
					if ( at !== -1 && was ) {
						settings.licenses[ at ] = was;
					} else if ( at !== -1 ) {
						settings.licenses.splice( at, 1 );
					}
					if ( moved && moved.meta.license === made.data ) {
						moved.meta.license = was.data;
					}
				}, function () {
					if ( moved ) {
						savePresetsOr( function () {
							moved.meta.license = was.data;
						} );
					}
				} );
				renderLicenses();
				refreshLicenseOptions();
			} );
			cancel.on( 'click', renderLicenses );
			dlg.$licenses.data( 'cbu-editing', true ).empty()
				.append( new OO.ui.FieldsetLayout( {
				label: item ? 'Editing "' + item.label + '"' : 'A licence to offer',
				classes: [ 'cbu-fields' ],
				items: [
					new OO.ui.FieldLayout( fCode, {
						label: 'Template', align: 'top',
						help: 'Without the braces. It is written into the page ' +
							'as {' + '{name}}.'
					} ),
					new OO.ui.FieldLayout( fLabel, {
						label: 'Shown as', align: 'top' } )
				]
			} ).$element, $( '<div>' ).addClass( 'cbu-copy-actions' )
				.append( save.$element, cancel.$element ) );
		}

		// Managing presets is not an action on a selection, and hiding it behind
		// "With selected" meant that with nothing ticked there was no way to
		// reach it at all, you could not create, edit or delete a preset until
		// you had selected files you did not need. Applying one still lives in
		// the selection menu; the manager belongs with the other settings.
		dlg.presetButton = new OO.ui.ButtonWidget( { label: 'Presets…', icon: 'bookmark' } );
		// Until the presets have been read there is none to apply, and
		// refreshPresetPanels() shows it once there is.
		dlg.presetButton.toggle( false );

		dlg.presetButton.on( 'click', function () {
			if ( dlg.$presets.is( ':visible' ) ) {
				dlg.$presets.hide();
				return;
			}
			// From the toolbar it means the ticked files, and it belongs back
			// at the top. The panel keeps the row it was last aimed at, and a
			// bar that still said "apply it to DSC_0412.jpg" after being
			// opened from the toolbar would be lying about what it would do.
			dlg.$presets.removeData( 'cbu-preset-target' );
			// Under the bar that was pressed, wherever that bar currently is,
			// so there is nothing to scroll to.
			dlg.$stickyPanels.append( dlg.$presets );
			dlg.$presets.empty().show().text( 'Reading your presets…' );
			loadPresets().then( function () {
				renderPresets( dlg.$presets, true );
			}, function ( code ) {
				dlg.$presets.empty().text( 'Your presets could not be read: ' +
					( code || 'unknown error' ) + '.' );
			} );
		} );

		dlg.refreshPresetPanels = refreshPresetPanels;
		/**
		 * Say again in the heading of the bar what a press writes to.
		 *
		 * Found 2026-10-24. It was written once, as the bar was drawn. Opened
		 * with two files ticked it went on saying two while a press wrote to
		 * the six ticked since, and opened from a file that was then taken
		 * off the list it went on naming that file while a press wrote to the
		 * ticked ones. Only the heading, since updateSummary() runs this, and
		 * a preset rebuilt under the pointer would lose the press or the drag
		 * it was in. A panel holding an editor is left alone.
		 */
		dlg.refreshPresetBar = function () {
			if ( dlg.$presets.data( 'cbu-editing' ) ) {
				return;
			}
			dlg.$presets.find( '.cbu-panel-title' ).text( presetBarTitle( dlg.$presets ) );
		};
		/**
		 * Open the preset bar under one row, aimed at that one file.
		 *
		 * Under the row for the same reason the copy panel is: the answer has
		 * to be where the question was asked, or choosing a preset for file
		 * three hundred means reading a bar at the top and scrolling back
		 * down to see whether it landed.
		 *
		 * @param {Row} row
		 */
		dlg.pickPresetFor = function ( row ) {
			if ( !row || !row.panel.$element.parent().length ) {
				return;
			}
			row.panel.$element.after( dlg.$presets );
			dlg.$presets.data( 'cbu-preset-target', row.job );
			dlg.$presets.empty().show().text( 'Reading your presets\u2026' );
			loadPresets().then( function () {
				renderPresets( dlg.$presets, true );
				dlg.$presets[ 0 ].scrollIntoView( { block: 'nearest' } );
			}, function ( code ) {
				dlg.$presets.empty().text( 'Your presets could not be read: ' +
					( code || 'unknown error' ) + '.' );
			} );
		};
		/**
		 * Open a new, unsaved preset filled in from a set of fields.
		 *
		 * Takes the fields rather than the file, because the copy panel hands
		 * over only the ones ticked there. The rows and the panel are built
		 * outside this closure, so both reach the editor through here.
		 *
		 * @param {Object} meta The fields the preset starts from
		 * @param {jQuery} [$after] Open it under this element rather than at
		 *  the top of the queue
		 * @param {Function} [back] Run instead of leaving the preset bar
		 *  behind, when the editor is left by either door
		 */
		dlg.presetFromFields = function ( meta, $after, back ) {
			if ( !meta ) {
				return;
			}
			// Where it was asked for. Reported 2026-09-20: pressing "Save
			// these fields as a preset" in the copy panel, which by then was
			// open beside file three hundred, threw the editor to the top of
			// the queue. The panel is one element that gets moved about, so
			// whoever opens it says where, exactly as the copy panel and the
			// preset bar do.
			if ( $after && $after.parent().length ) {
				$after.after( dlg.$presets );
			}
			// A bar left aimed at a row would apply to that row when this
			// editor closes and the bar is drawn again in its place.
			dlg.$presets.removeData( 'cbu-preset-target' );
			if ( back ) {
				dlg.$presets.data( 'cbu-after-editor', back );
			} else {
				dlg.$presets.removeData( 'cbu-after-editor' );
			}
			dlg.$presets.show();
			openPresetEditor( presetFromMeta( '', meta ), dlg.$presets, true );
			dlg.$presets[ 0 ].scrollIntoView( { block: 'nearest' } );
		};

		function renderPresets( $into, canApply ) {
			// The way back out belongs to one visit to the editor. Drawing
			// anything else in this panel ends that visit, whether the editor
			// was closed or simply written over, as the toolbar button does,
			// and a way back that outlived it would fire on some later close
			// and reopen a panel the user had long since left.
			//
			// closePresetEditor has already taken its copy by the time this
			// runs, so clearing here does not rob it.
			$into.data( 'cbu-editing', false )
				.removeData( 'cbu-after-editor' ).empty();
			return canApply ? renderPresetBar( $into ) : renderPresetList( $into );
		}

		/**
		 * The one file the bar is aimed at, if it was opened from a row.
		 *
		 * Read from the panel rather than held in a variable, because the
		 * panel is redrawn by refreshPresetPanels whenever a preset is saved
		 * or deleted and the aim has to survive that.
		 *
		 * @param {jQuery} $into
		 * @return {Object|null}
		 */
		function presetTargetOf( $into ) {
			var job = $into.data( 'cbu-preset-target' );
			// A file removed from the queue while the bar stood open is not a
			// file to write to.
			return ( job && jobs.indexOf( job ) !== -1 ) ? job : null;
		}

		/**
		 * What the heading of the bar says a press will write to.
		 *
		 * A press reads the aim and the ticks when it happens, so the heading
		 * is read again whenever they can have changed, see refreshPresetBar.
		 *
		 * @param {jQuery} $into
		 * @return {string}
		 */
		function presetBarTitle( $into ) {
			var one = presetTargetOf( $into ),
				// What pressing a preset will actually write to, so the count
				// in the heading is the count in the notice afterwards.
				picked = writableSelection();
			return !applicablePresets().length ?
				'Presets' :
				one ?
					'Presets, press one to apply it to "' +
						( one.meta.filename || one.name ) + '"' :
					( picked.length ?
						'Presets, press one to apply it to ' +
							plural( picked.length, 'ticked file' ) :
						'Presets, press one to apply it to the ticked ' +
							'files, or drag it onto a file' );
		}

		/*
		 * Beside the files: a bar of presets to drag or press.
		 *
		 * It used to be the same list as Settings with the managing controls
		 * greyed out, which reads as a broken screen, and with nothing ticked
		 * every preset in it was disabled too, so opening it showed a panel
		 * where nothing could be pressed at all. Nothing here is ever disabled:
		 * a preset can always be dragged onto a file, and pressing one says
		 * what it needs if the list has nothing ticked.
		 */
		function renderPresetBar( $into ) {
			var close = new OO.ui.ButtonWidget( {
				icon: 'close', framed: false, title: 'Close'
			} );
			close.on( 'click', function () {
				$into.hide();
			} );
			// The one control in here that is not a preset. Making one was
			// reachable from a described file and from Settings, and from
			// neither of them if what you had in front of you was this panel
			// saying you have none: it explained where presets come from and
			// offered no way to write one. The editor opens in this panel's
			// place, as it does when a file's fields are saved, and closing it
			// draws the bar again.
			var add = new OO.ui.ButtonWidget( {
				icon: 'add', framed: false, title: 'Write a new preset from scratch'
			} );
			add.on( 'click', function () {
				openPresetEditor( null, $into );
			} );
			var offered = applicablePresets();
			$into.append( $( '<div>' ).addClass( 'cbu-panel-head' ).append(
				$( '<span>' ).addClass( 'cbu-panel-title' ).text( presetBarTitle( $into ) ),
				// Together at the end: the head is space-between, so a third
				// child of its own would sit in the middle of the line.
				$( '<span>' ).css( {
					display: 'inline-flex', 'align-items': 'center', gap: '.2em'
				} ).append( add.$element, close.$element )
			) );

			if ( !offered.length ) {
				// An empty list and a list that could not be read look the
				// same and mean opposite things. loadPresets() answers with an
				// empty array either way, on purpose, so that a failed request
				// does not break the screen; what it must not do is invite the
				// user to write a preset that savePresets will then refuse to
				// save over a page it never read.
				$into.append( $( '<div>' ).addClass( 'cbu-nearby-dist' ).text(
					presetsUnread ?
						'Your presets could not be read this time, so none are ' +
							'shown and nothing will be written over them. ' +
							'Reload the page to try again.' :
						'You have none to apply yet. Describe one file the way ' +
							'you like it, open it, and press "Save as preset" ' +
							'under its fields, or press + above to ' +
							'write one from scratch. The default one is not here ' +
							'because every new file already starts from it.' ) );
			}
			var $bar = $( '<div>' ).addClass( 'cbu-preset-bar' );
			offered.forEach( function ( preset ) {
				var $chip = $( '<button>' )
					.attr( 'type', 'button' )
					.addClass( 'cbu-preset-chip' )
					.attr( 'draggable', 'true' )
					.attr( 'title', 'Carries ' +
						Object.keys( preset.meta ).join( ', ' ) +
						'. Drag it onto a file, or press it to apply it to ' +
						'everything ticked.' )
					.css( 'border-left', '4px solid ' + presetColour( preset.name ) )
					.text( preset.name );
				$chip[ 0 ].addEventListener( 'dragstart', function ( event ) {
					event.dataTransfer.setData( PRESET_MIME, preset.name );
					event.dataTransfer.effectAllowed = 'copy';
				} );
				$chip.on( 'click', function () {
					// Aimed at one file when the bar was opened from its tag,
					// and otherwise at the selection, read NOW: the bar leaves
					// every checkbox usable while it is open.
					var aimed = presetTargetOf( $into ),
						picked = aimed ? [ aimed ] : selectedJobs(),
						// Dropping a preset onto a published row refuses and
						// says why. Pressing the same preset in this bar wrote
						// over it without a word, which is the same action
						// through the other door.
						now = picked.filter( metaWritable );
					if ( !now.length ) {
						mw.notify( picked.length ?
							'Those files have already been published, so ' +
								'their description is not rewritten here.' :
							'Tick the files to apply it to, or press ' +
								'the preset tag beside one of them.',
						{ type: 'warn' } );
						return;
					}
					applyPresetTo( preset, now );
					$into.hide();
				} );
				$bar.append( $chip );
			} );
			$into.append( $bar );

			// Nothing else. Beside the files a preset is dragged or pressed;
			// "New from this file" was an idle button in a bar meant for two
			// gestures, and it is asked for from the selection menu instead,
			// which is where every other action on the ticked files lives.
		}

		/* In Settings: the list itself, with everything that changes it. */
		function renderPresetList( $into ) {
			$into.append( $( '<div>' ).addClass( 'cbu-nearby-head' ).text(
				'Editing these changes what they carry, not the files they ' +
				'have already been applied to.' ) );
			if ( !presets.length ) {
				$into.append( $( '<div>' ).addClass( 'cbu-nearby-dist' ).text(
					presetsUnread ?
						'Your presets could not be read this time, so none are ' +
							'shown and nothing will be written over them. ' +
							'Reload the page to try again.' :
						'You have none yet. They are made beside the file list, ' +
							'out of a file you have already described.' ) );
			}
			presets.forEach( function ( preset ) {
				var fields = Object.keys( preset.meta ).join( ', ' ),
					edit = new OO.ui.ButtonWidget( {
						icon: 'edit', framed: false, title: 'Edit this preset'
					} ),
					drop = new OO.ui.ButtonWidget( {
						icon: 'trash', framed: false, flags: [ 'destructive' ],
						disabled: preset.isDefault,
						title: preset.isDefault ?
							'The default cannot be deleted, make another one ' +
							'the default first' : 'Delete this preset'
					} ),
					star = preset.isDefault ? null : new OO.ui.ButtonWidget( {
						label: 'Make default', framed: false,
						title: 'Files added from now on will start from this one'
					} );
				if ( star ) {
					star.on( 'click', function () {
						var was = defaultPreset();
						// A press that finds it the default already does nothing.
						// Found 2026-10-24. The list is drawn again only when the
						// save answers, so the second click of a double click took
						// this preset, made the default by the first, as the one
						// to go back to, and after both saves were refused it was
						// the default in memory and not on the page.
						if ( was === preset ) {
							return;
						}
						// Nor while another change of the default is out, see
						// movingDefault.
						if ( movingDefault ) {
							return;
						}
						movingDefault = true;
						makeDefault( preset );
						savePresetsOr( function () {
							if ( was ) {
								makeDefault( was );
							}
						}, function () {
							refreshPresetPanels();
							mw.notify( 'New files will start from ' +
								preset.name + '.' );
						} ).always( function () {
							movingDefault = false;
						} );
					} );
				}
				edit.on( 'click', function () {
					openPresetEditor( preset, $into );
				} );
				drop.on( 'click', function () {
					// The position is read NOW, not when the row was drawn. The
					// list can have changed under an open panel.
					var at = presets.indexOf( preset );
					if ( at === -1 ) {
						refreshPresetPanels();
						return;
					}
					var removed = presets.splice( at, 1 )[ 0 ],
						undo = new OO.ui.ButtonWidget( { label: 'Undo', framed: false } );
					undo.on( 'click', function () {
						if ( presets.indexOf( removed ) !== -1 ) {
							return;
						}
						undo.setDisabled( true );
						presets.splice( Math.min( at, presets.length ), 0, removed );
						savePresetsOr( function () {
							var back = presets.indexOf( removed );
							if ( back !== -1 ) {
								presets.splice( back, 1 );
							}
						}, refreshPresetPanels );
					} );
					savePresetsOr( function () {
						presets.splice( Math.min( at, presets.length ), 0, removed );
					}, function () {
						refreshPresetPanels();
						mw.notify( $( '<span>' ).append(
							document.createTextNode( 'Deleted ' + removed.name + '. ' ),
							undo.$element
						) );
					} );
				} );
				$into.append( $( '<div>' ).addClass( 'cbu-nearby-item' ).append(
					new OO.ui.LabelWidget( { label: preset.name } ).$element,
					$( '<span>' ).addClass( 'cbu-nearby-dist' ).text( ' ' + fields + ' ' ),
					preset.isDefault ?
						$( '<span>' ).addClass( 'cbu-preset-default' ).text( 'Default' )
							.attr( 'title', 'Every file added from now on ' +
								'starts from this one' ) :
						star.$element,
					edit.$element,
					drop.$element
				) );
			} );

			var blank = new OO.ui.ButtonWidget( { label: 'New preset…' } );
			blank.on( 'click', function () {
				openPresetEditor( null, $into );
			} );
			var asJson = new OO.ui.ButtonWidget( {
				label: 'Edit the presets as JSON',
				framed: false,
				icon: 'code',
				title: presetPage(),
				href: mw.util.getUrl( presetPage() ),
				target: '_blank'
			} );
			$into.append( $( '<div>' ).addClass( 'cbu-copy-actions' )
				.append( blank.$element, asJson.$element ) );
		}

		// On the toolbar in its own right since 2026-09-25. It was the second
		// of two entries in a menu, and the first of those was the button
		// beside it, so the menu was a lid over one thing.
		//
		// Rename since 4 November 2026, asked for in those words. It said
		// "Name the ticked files", which is long and names the precondition
		// rather than the action. The ellipsis says it asks for something
		// before it acts, as Presets beside it does. And it no longer sits
		// greyed out until files are ticked: a disabled button cannot say why
		// it is disabled, and pressed with nothing ticked this one opens its
		// panel and asks for the files there. No pencil either: every row has
		// one, and it opens that file's form, so the same icon on the toolbar
		// promised the same thing and did another.
		dlg.renameButton = new OO.ui.ButtonWidget( {
			label: 'Rename\u2026'
		} );
		dlg.renameButton.on( 'click', function ( keepOpen ) {
			// A second press puts it away, as Presets does. The bar above the
			// list presses it with `keepOpen` after ticking the files of a
			// problem, and that press is for the panel, so it stays open.
			if ( dlg.$rename.is( ':visible' ) ) {
				if ( keepOpen !== true ) {
					dlg.$rename.hide();
					dlg.refreshRename = null;
				}
				return;
			}
			dlg.$stickyPanels.append( dlg.$rename );
			dlg.$rename.empty().show();
			var input = new OO.ui.TextInputWidget( {
				placeholder: 'e.g. Musée des Ursulines, or Wien ## 2023-12-14 ' +
					'to place the number'
			} );
			var sample = new OO.ui.LabelWidget( { label: '' } );
			var heading = $( '<div>' ).addClass( 'cbu-nearby-head' );
			var apply = new OO.ui.ButtonWidget( {
				label: 'Rename',
				flags: [ 'primary', 'progressive' ]
			} );
			/*
			 * Everything on this panel reads the selection AS IT STANDS.
			 *
			 * It used to be captured when the panel opened, while the panel
			 * itself sits above the list and leaves every checkbox usable. So
			 * ticking three more files while the pattern was being typed left
			 * a heading and a button saying four when seven were renamed, and
			 * the preview was worse than the count: the number of files is
			 * also the width of the zero padding, so it promised Quebec 01.jpg
			 * and delivered Quebec 001.jpg. Only run() re-read it, which is
			 * what made the two disagree.
			 */
			function refresh() {
				// The ticked files that can still be renamed. A published file
				// keeps the title it went up with whatever is typed here, and
				// counting it in was how a run of ten names came out with three
				// of its numbers spent on files that never took them.
				var picked = writableSelection(),
					skipped = selectedJobs().length - picked.length,
					pattern = input.getValue().trim();
				// Only what the button, the box and its help do not say already.
				// Found 4 November 2026: the heading said "Rename 3 ticked files
				// from one pattern, numbered in the order they are listed" over
				// a box whose example and help said it, beside a button saying
				// "Rename 3 files". Nothing ticked is a step still to take, so
				// that, and a file the rename leaves out, are what is left.
				var says = !picked.length && !skipped ?
					'Tick the files to rename in the list.' :
					!picked.length ?
						'Every ticked file is already published, and a published ' +
							'file keeps the name it went up with.' :
						skipped ? 'Published files keep the name they went up ' +
							'with, so ' + plural( skipped, 'ticked file' ) + ' ' +
							( skipped === 1 ? 'is' : 'are' ) + ' left as ' +
							( skipped === 1 ? 'it is' : 'they are' ) + '.' : '';
				heading.text( says ).toggle( !!says );
				apply.setLabel( picked.length ?
					'Rename ' + plural( picked.length, 'file' ) : 'Rename' );
				apply.setDisabled( !picked.length || !pattern );
				sample.setLabel( pattern && picked.length ?
					'First: ' + nameFromPattern( pattern, 0, picked.length,
						extensionOf( picked[ 0 ].meta.filename ) ) +
					' · last: ' + nameFromPattern( pattern, picked.length - 1,
						picked.length,
						extensionOf( picked[ picked.length - 1 ].meta.filename ) ) :
					'' );
			}
			input.on( 'change', refresh );
			// Ticking a file redraws the toolbar, and this panel is part of
			// what the toolbar is saying while it is open.
			dlg.refreshRename = refresh;
			apply.on( 'click', function () {
				var pattern = input.getValue().trim(),
					picked = writableSelection();
				if ( !pattern || !picked.length ) {
					return;
				}
				// Through numberNames(), not a loop of its own. That function
				// is where a rename also forgets what Commons said about the
				// OLD name, and this panel was quietly skipping it: a file
				// renamed from here kept "Name already taken on Commons" about
				// a title it no longer had. Reported 2026-09-20 through the
				// other door, the copy panel, which did go through it.
				numberNames( picked, pattern );
				// The ticks were how the files were picked for naming, and left
				// on they change what Publish does. Reported on 31 October 2026.
				// Two sets were named one after the other and then published,
				// and the set named last, still ticked, went up on its own,
				// ahead of the set listed above it, which went on the next
				// press. The button said "Publish 3 ticked files", which is easy
				// not to read straight after naming.
				releaseTicks( selectedJobs() );
				asTool( function () {
					dlg.headSelectAll.setSelected( false );
				} );
				dlg.$rename.hide();
				dlg.refreshRename = null;
				mw.notify( 'Renamed ' + plural( picked.length, 'file' ) + ' and unticked them.' );
			} );
			// Enter in the box does what the button beside it does, as in any
			// form with one action.
			input.on( 'enter', function () {
				if ( !apply.isDisabled() ) {
					apply.emit( 'click' );
				}
			} );
			var cancel = new OO.ui.ButtonWidget( { label: 'Cancel' } );
			cancel.on( 'click', function () {
				dlg.$rename.hide();
				dlg.refreshRename = null;
			} );
			// What a pattern does, in full, beside the box it is typed into.
			// Asked for on 1 November 2026, about this panel. Every example in
			// it is checked against nameFromPattern by a test.
			var patternHelp = 'Type the name once, and each ticked file gets it ' +
				'with a number, in the order the files are listed. Without a #, ' +
				'the number goes at the end, so Wien over twelve files gives ' +
				'Wien 01.jpg to Wien 12.jpg. A # says where the number goes, and ' +
				'how many you type is the fewest digits it gets, so ' +
				'Wien ### 2023-12-14 gives Wien 001 2023-12-14.jpg. A large set ' +
				'always gets the digits it needs to sort. Each file keeps its own ' +
				'extension, so there is no need to type one. Files already ' +
				'published keep their names, and the files are unticked once they ' +
				'are named.';
			dlg.$rename.append(
				heading,
				helpOnHover( new OO.ui.FieldLayout( input, { label: 'Pattern', align: 'top',
					help: patternHelp } ), patternHelp ).$element,
				$( '<div>' ).addClass( 'cbu-nearby-dist' ).append( sample.$element ),
				$( '<div>' ).addClass( 'cbu-copy-actions' )
					.append( apply.$element, cancel.$element )
			);
			refresh();                       // fill the heading, label and preview
			// The pattern is the one thing to type, so the caret goes there.
			// It can be typed before the files are ticked, and the preview
			// fills in as they are.
			input.focus();
		} );

		dlg.onlyProblems = new OO.ui.ToggleButtonWidget( { label: '' } );
		dlg.onlyProblems.toggle( false );
		dlg.onlyProblems.setTitle( 'The files that will not go if you press ' +
			'Publish now, with the reason on each row.' );
		/*
		 * Show the rows the filter lets through, whenever the flags change.
		 *
		 * It used to run only when the button was pressed, so the visibility
		 * was a photograph of the flags at that instant. Pressing Check a
		 * second time with the filter on re-flagged a different set and moved
		 * nothing, which hid exactly the rows it had just flagged. Since the
		 * marking became continuous this morning the flags change on every
		 * redraw, so the photograph was stale almost at once.
		 */
		dlg.applyProblemFilter = function ( keepFocused ) {
			var on = dlg.onlyProblems.getValue(),
				// What is being typed into, when the marking asks, see below.
				focused = keepFocused && document.activeElement;
			function showOrHide( job ) {
				if ( !rows[ job.id ] ) {
					return;
				}
				// A count nobody can act on is decoration. Pressing a group in
				// the bar narrows the list to exactly its members, which is
				// the half of aggregation that makes it honest: the number is
				// checkable rather than something to take on trust.
				var mine = !causeShown || ( causeOf( job ) || {} ).key === causeShown,
					shown = ( !on && !causeShown ) || ( !!job.flagged && mine );
				// The row the user is typing in stays. Found 2026-10-23. With
				// the filter on, one keystroke into the description of a file
				// held only for lacking one was enough for it to stop being
				// held, and its row was hidden under the caret, which took the
				// focus and the rest of the sentence with it. Only the
				// continuous marking asks for this, so pressing the filter or a
				// group in the bar still applies the whole rule. The row goes
				// once the focus has left it, which is asked a moment later,
				// because going from one of its fields to the next leaves the
				// first one too. Long enough a moment for a click to finish,
				// since the rows below move up when this one goes, and a
				// button that moves between its press and its release is not
				// clicked at all.
				if ( !shown && focused &&
					rows[ job.id ].panel.$element[ 0 ].contains( focused ) ) {
					var $panel = rows[ job.id ].panel.$element;
					shown = true;
					$panel.off( 'focusout.cbuKept' )
						.on( 'focusout.cbuKept', function () {
							setTimeout( function () {
								if ( !$panel[ 0 ].contains( document.activeElement ) ) {
									$panel.off( 'focusout.cbuKept' );
									if ( dlg.onlyProblems.getValue() ) {
										dlg.applyProblemFilter( true );
									}
								}
							}, 300 );
						} );
				}
				rows[ job.id ].panel.$element.toggle( shown );
				// Kept on the row too, because copying down must leave out
				// exactly the rows this hides. See shownByFilter.
				rows[ job.id ].filteredOut = !shown;
				// A tick you cannot see is a tick you cannot take back. With
				// the filter on, the select-all box sat directly above three
				// visible rows and the bin beside it removed all three
				// hundred. Taken as the tool, so that a file Publish was asked
				// for is still asked for, see tickedByTool.
				if ( !shown ) {
					asTool( function () {
						rows[ job.id ].check.setSelected( false );
					} );
				}
			}
			// The rows it unticks are drawn into the summary once, after the
			// last of them, see ticksAtOnce().
			ticksAtOnce( function () {
				jobs.forEach( showOrHide );
			} );
			// The copy panel counts only the rows shown, so what it says it
			// will write to changes with them. Switching the filter does not
			// always pass through updateSummary(), which is where its labels
			// are otherwise made again, and a label left from before would
			// promise four files over a Copy that writes two hundred.
			if ( dlg.copyPanel && dlg.copyPanel.panel.$element.is( ':visible' ) ) {
				dlg.copyPanel.labelTargets();
				dlg.copyPanel.refreshLabels();
			}
		};
		dlg.onlyProblems.on( 'change', function ( on ) {
			if ( !on ) {
				// Switched off, so whatever a check was showing is finished
				// with and the ordinary rule takes the flags back.
				flagsFromCheck = false;
				causeShown = '';
			}
			dlg.applyProblemFilter();
			// As the tool. With the box above the list ticked, resetting it
			// unticks every row on screen, and that is not the user saying no.
			asTool( function () {
				dlg.headSelectAll.setSelected( false );
			} );
			if ( on ) {
				var first = jobs.filter( function ( job ) {
					return job.flagged;
				} )[ 0 ];
				if ( first ) {
					focusJob( first );
				}
			}
		} );

		/*
		 * Say why nothing can go, when nothing can go.
		 *
		 * This used to be a button called "Check batch". Ten of the eleven
		 * things it reports are already written on the row the moment they
		 * become true, and the marking of which rows cannot go is continuous,
		 * so the button had almost nothing of its own left. What it still does
		 * that nothing else does is total the cautions that do not block,
		 * above all a file with no categories at all, and take the user to the
		 * first row worth looking at.
		 *
		 * So the work stays and the button goes. Publish already called this
		 * whenever nothing could start, which is the only moment anybody
		 * needed it, and that is now the only door.
		 */
		function reportWhyNothingGoes() {
			// The template lookup is a request, so the answer may land after
			// this report is drawn. Ask now: the rows update themselves.
			checkTemplates( jobs );
			var report = validateBatch( jobs, blobs );
			// Only the files with something to press. A file uploading right
			// now is also "not ready", and treating that as a problem would
			// flag half the batch in the middle of a healthy run.
			var stopped = ( report.notReady || [] ).filter( function ( entry ) {
				return entry.job.state === STATES.ERROR;
			} ).map( function ( entry ) {
				return entry.job;
			} );
			// "See the rows" is useless advice in a list of three hundred. Mark
			// them, take the user to the first one, and offer to hide the rest.
			var offenders = [].concat( report.unacceptable || [], report.noLicense || [],
				report.noDescription, report.nameTaken,
				report.clashing || [], report.missingTemplate || [],
				report.missingLanguage || [],
				report.missingLicence || [],
				// A file stopped by an error has nothing wrong with its fields,
				// so it was in none of these lists and the user was told to
				// "see the rows" without being told which. Its row is where the
				// Retry button is.
				stopped );
			// Each file once, where its first problem puts it, because the
			// first is the row the user is taken to. Found 2026-10-23. Six
			// files with refused names and no description were each counted
			// twice, so the filter offered the 12 files needing attention in a
			// list of six, and one file with two problems was given a filter
			// that is only offered for more than one.
			var counted = {};
			offenders = offenders.filter( function ( job ) {
				var first = !counted[ job.id ];
				counted[ job.id ] = true;
				return first;
			} );
			// A warning whenever a file waits for somebody, and plain otherwise,
			// since this is only said when nothing can go. Found 2026-10-23. It
			// was green unless a file had no description or had stopped, a rule
			// from the "Check batch" button, when a clean check deserved it.
			// Two taken names were answered in green, as if something had gone,
			// and a list holding only published files was told that everything
			// was ready to upload. A file whose publish is out is on its way,
			// which is not a fault.
			mw.notify( jobs.every( function ( job ) {
				return job.state === STATES.DONE;
			} ) ? 'Every file on this list is published already, so there is ' +
				'nothing left to send.' : describeReport( report ),
			offenders.length || report.notLoaded.length ? { type: 'warn' } : {} );
			markOffenders( offenders );
			// Only the row it takes you to. Opening all of them meant that a
			// batch where every file lacked a licence answered one press of
			// Publish with a hundred and fifty open forms, and the only way
			// back was a second control whose whole job was closing them
			// again. The filter below shows the rest, still shut, and each
			// one opens when it is looked at.
			if ( offenders.length ) {
				if ( rows[ offenders[ 0 ].id ] ) {
					rows[ offenders[ 0 ].id ].setExpanded( true );
				}
				focusJob( offenders[ 0 ] );
			}
			// Switch the filter OFF before hiding it. ToggleButtonWidget#toggle
			// is Element#toggle: it changes visibility, not the pressed state,
			// so hiding it while on left 297 rows invisible with no way back.
			if ( offenders.length <= 1 ) {
				dlg.onlyProblems.setValue( false );
			}
			flagsFromCheck = true;
			dlg.onlyProblems.toggle( offenders.length > 1 );
			dlg.onlyProblems.setLabel( 'Show only the ' +
				plural( offenders.length, 'file needing attention',
					'files needing attention' ) );
		}

		dlg.clearButton = new OO.ui.ButtonWidget( {
			label: 'Remove the published files from this list'
		} );
		dlg.clearButton.on( 'click', function ( sweeping ) {
			// Only the automatic sweep says `sweeping`, and only it spares a
			// row that is still being used to set P18.
			// Neither leaves a file whose captions are not saved, which would
			// otherwise lose them without a word. It goes once they are, or
			// from the bin on its own row.
			var gone = jobs.filter( function ( j ) {
				return j.state === STATES.DONE && !structuredHeld( j ) &&
					!( sweeping && settingP18( j ) );
			} );
			gone.forEach( function ( j ) {
				// Marked before the record goes: saveJob refuses a cancelled
				// job, and without this any later write to the same object,
				// the undo of an "overwrite these fields", a title check,
				// wrote the row straight back into storage.
				j.cancelled = true;
				deleteJob( j.id );
				if ( rows[ j.id ] ) {
					// Same clean-up as removing a row by hand: an object URL
					// pins the whole decoded image until it is revoked, and the
					// File keeps the batch in memory.
					if ( rows[ j.id ].objectUrl ) {
						URL.revokeObjectURL( rows[ j.id ].objectUrl );
					}
					// And its menus, which are not inside the panel.
					rows[ j.id ].dropMenus();
					rows[ j.id ].panel.$element.remove();
					delete rows[ j.id ];
				}
				delete blobs[ j.id ];
			} );
			lastTicked = null;               // the indexes just moved
			// The same list, so that a row left on screen keeps its job.
			jobs = jobs.filter( function ( j ) {
				return gone.indexOf( j ) === -1;
			} );
			updateSummary();
		} );

		dlg.summary = new OO.ui.LabelWidget( { label: '' } );

		// Closing the tab is a supported way to stop. The metadata and the
		// filekeys are in IndexedDB, only the bytes are not. Say plainly what
		// to do to pick the batch back up.
		dlg.notice = new OO.ui.MessageWidget( {
			type: 'notice', label: '', classes: [ 'cbu-notice' ]
		} );
		// A name the rows can point at. Collapsing the sentence off a hundred
		// and forty rows is only safe for somebody using a screen reader if
		// each of those rows still SAYS what is wrong with it, and the way to
		// do that without repeating the text in the page is to describe the
		// row by the one node that carries it. MDN is explicit that the target
		// of aria-describedby does not have to be visible to the eye, and it
		// is visible here anyway.
		dlg.notice.$element.attr( 'id', 'cbu-shared-problem' );
		dlg.notice.toggle( false );

		var bar = new OO.ui.HorizontalLayout( {
			classes: [ 'cbu-toolbar' ],
			// Start on the left where the eye lands, the two menus next, the
			// filter after them, and Settings pushed to the far right because
			// it is where you go, not what you do. Select all moved into the
			// list header, beside the boxes it ticks.
			items: [
				dlg.startButton,
				dlg.renameButton,
				dlg.presetButton,
				dlg.onlyProblems,
				new OO.ui.Widget( { classes: [ 'cbu-toolbar-gap' ] } ),
				dlg.setupButton
			]
		} );
		// Kept alive off screen. Nothing on the toolbar triggers these, and
		// both own real behaviour and their own disabled state: clearButton is
		// what the sticky bar and the automatic sweep press, and
		// publishSelectedButton is what Publish does when files are ticked.
		dlg.$hidden = $( '<div>' ).css( 'display', 'none' ).append(
			dlg.clearButton.$element, dlg.publishSelectedButton.$element
		);
		// "Add a folder" used to sit here as a third way of doing what the
		// picker and a drop already do, and it was the one that made the panel
		// read as a choice to be made: "creo que agrega un nivel de complejidad
		// y confusion" (2026-09-25). A folder still comes in whole by being
		// dragged onto this panel, which asks nothing and takes several at
		// once, so that is what the line under the button says.
		//
		// One line, since 4 November 2026. OOUI's own "Drop files here" sat
		// above a line of ours saying "Or drag them in, whole folders
		// included", two sentences about one gesture, so its line now says
		// both. OOUI writes that line once, when the widget is made, and
		// never again; if it ever stops existing, its own words stay.
		dlg.picker.$element.find( '.oo-ui-selectFileInputWidget-dropLabel' )
			.text( 'Drop files or whole folders here' );

		dlg.$setup = $( '<div>' ).addClass( 'cbu-settings' ).hide();
		// The batch fields that used to sit here, template, licence, source,
		// author, language, and a button to push them over the files already
		// listed, were a second, weaker copy of a preset. The same fields,
		// applied to the same files, edited on a screen with no files on it.
		// There is one mechanism now. The preset marked Default is what a new
		// file starts from, any preset can be given that job, and pushing one
		// over the files already listed is simply applying it to them.

		var themeInput = new OO.ui.RadioSelectInputWidget( {
				options: [
					{ data: 'auto', label: 'Follow the wiki' },
					{ data: 'light', label: 'Always light' },
					{ data: 'dark', label: 'Always dark' }
				]
			} ),
			showLog = new OO.ui.CheckboxInputWidget(),
			showAllFields = new OO.ui.CheckboxInputWidget(),
			reuseCats = new OO.ui.CheckboxInputWidget(),
			sortLangs = new OO.ui.CheckboxInputWidget(),
			captionsBox = new OO.ui.CheckboxInputWidget(),
			depictsBox = new OO.ui.CheckboxInputWidget(),
			showNearby = new OO.ui.CheckboxInputWidget(),
			keepBytesBox = new OO.ui.CheckboxInputWidget(),
			prestashBox = new OO.ui.CheckboxInputWidget(),
			inOrderBox = new OO.ui.CheckboxInputWidget(),
			tidyBox = new OO.ui.CheckboxInputWidget(),
			langInput = makeLanguageInput( '' ),
			chunkInput = new OO.ui.DropdownInputWidget( { options: [
				{ data: 'big', label: 'Fewest requests, up to 32 MB at a time' },
				{ data: 'balanced', label: 'Balanced, up to 10 MB at a time' },
				{ data: 'small', label: 'Smallest, 5 MB at a time' }
			] } ),
			settingsSaved = new OO.ui.LabelWidget( { label: '' } );

		var filling = false,
			settingsTimer = null,
			languageTimer = null,
			// The code languageTimer is carrying to the Default preset, or null.
			languagePending = null,
			// The code the box was last changed to, which Commons can still
			// turn down after it was stored. See the 'verdict' listener below.
			languageChosen = null;

		/**
		 * The language a new file really starts in, as the box should say it.
		 *
		 * That is the Default preset's when it carries one, and the stored
		 * setting only when the preset leaves the language open. Showing the
		 * setting alone had the box saying one language while every new file
		 * started in another.
		 *
		 * @return {string} a code, or '' for the interface language
		 */
		function defaultLanguageNow() {
			return presetLanguage( defaultPreset() ) || ( settings && settings.lang ) || '';
		}

		/**
		 * What the box stands for, which is the code on its way to the preset
		 * while there is one.
		 *
		 * Found 2026-10-17. Every other setting redraws the preset lists, and
		 * the box with them, and the box was given the preset's old language
		 * while the new one was still on its way. Tick one box within the two
		 * seconds and en was back where fr had been typed, tick another and
		 * the form read that en as a choice. The carry was called off, en was
		 * stored, and nothing said that fr was gone.
		 *
		 * @return {string}
		 */
		function languageShown() {
			return languagePending !== null ? languagePending : defaultLanguageNow();
		}

		/**
		 * Put that language in the box. Not while the box is being typed in,
		 * because the presets are redrawn on every change to any of them.
		 */
		function showDefaultLanguage() {
			if ( !settings || langInput.editing ) {
				return;
			}
			var was = filling;
			filling = true;
			try {
				langInput.setValue( languageShown() );
			} finally {
				filling = was;
			}
		}
		dlg.showDefaultLanguage = showDefaultLanguage;

		/**
		 * Carry the language chosen here into the Default preset.
		 *
		 * Once the typing stops, as the settings page is written, so that one
		 * code typed letter by letter is one edit of the presets page and not
		 * five. Through savePresetsOr(), which every preset button uses, so a
		 * page that refuses the edit puts the preset and the box back, and
		 * says so. A code that Commons has said has no template by then is not
		 * carried, because it would hold every new file.
		 *
		 * @param {string} code The code chosen, or '' for the interface language
		 */
		function scheduleDefaultLanguage( code ) {
			clearTimeout( languageTimer );
			languagePending = code;
			languageTimer = setTimeout( function () {
				// Not while the caret is still in the box. A pause in the middle
				// of a code wrote the half typed fr of frr to the presets page
				// and said new files would start in it. Found in review on
				// 2026-10-17. Leaving the box reads the form again anyway.
				if ( langInput.editing ) {
					scheduleDefaultLanguage( code );
					return;
				}
				languagePending = null;
				var undo = languageTemplateProblem( code ) ? null :
					setDefaultLanguage( code );
				if ( !undo ) {
					return;
				}
				savePresetsOr( undo, function () {
					refreshPresetPanels();
					mw.notify( code ?
						'New files will start in ' + code + ', which is now the ' +
							'language of your Default preset.' :
						'New files will start in your interface language, and your ' +
							'Default preset no longer sets one.' );
				} );
			}, 2000 );
		}

		function fillSettingsForm() {
			// Setting a widget's value fires 'change', and every one of those
			// handlers writes the WHOLE form back to `settings`. Filling the
			// form therefore used to save a half-filled version over the stored
			// one: the first widget filled triggered a save that read the rest
			// of the form while it was still empty, and every boolean that had
			// not been reached yet was persisted as false. His settings page
			// really had showNearby and showDuplicates all false,
			// which he had never chosen.
			// try/finally, because if anything below throws the flag stays true
			// and readSettingsForm returns early FOR EVER. The whole settings
			// panel becomes silently read-only, which is exactly how the theme
			// stopped responding.
			filling = true;
			try {
			themeInput.setValue( settings.theme );
			showLog.setSelected( !!settings.showLog );
			showAllFields.setSelected( !!settings.showAllFields );
			reuseCats.setSelected( settings.reuseCategories !== false );
			sortLangs.setSelected( !!settings.sortLanguages );
			captionsBox.setSelected( settings.writeCaptions !== false );
			depictsBox.setSelected( settings.showDepicts !== false );
			showNearby.setSelected( settings.showNearby !== false );
			keepBytesBox.setSelected( settings.keepBytes !== false );
			prestashBox.setSelected( settings.prestash !== false );
			inOrderBox.setSelected( settings.publishInOrder !== false );
			tidyBox.setSelected( settings.tidyPublished !== false );
			chunkInput.setValue( CHUNK_CHOICES[ settings.chunkSize ] ?
				settings.chunkSize : DEFAULT_CHUNK );
			// Empty means "follow the interface", and the placeholder shows
			// which language that currently is rather than making the reader
			// work it out from their preferences.
			showDefaultLanguage();
			langInput.$input.attr( 'placeholder', uiLanguage() );
			renderLicenses();
			// The batch widgets were built from the module defaults BEFORE the
			// stored settings arrived, so the panel showed one thing while
			// `defaults` held another, and the first keystroke in the panel
			// wrote the stale widgets back, reverting the saved author, source,
			// template and licence.
			refreshLicenseOptions();
			} finally {
				filling = false;
			}
			// Found 2026-10-24. When the settings page could not be read, this
			// screen showed the defaults as if they were the user's own, and
			// nothing said otherwise until a change could not be saved.
			if ( settingsUnread ) {
				settingsSaved.setLabel( 'Your settings could not be read this ' +
					'time, so the defaults are shown, and your settings page will ' +
					'not be written over. Reload the page to try again.' );
			}
		}

		function readSettingsForm() {
			if ( filling ) {
				return;
			}
			settings.theme = themeInput.getValue();
			settings.showLog = showLog.isSelected();
			settings.showAllFields = showAllFields.isSelected();
			settings.reuseCategories = reuseCats.isSelected();
			settings.sortLanguages = sortLangs.isSelected();
			settings.writeCaptions = captionsBox.isSelected();
			settings.showDepicts = depictsBox.isSelected();
			settings.showNearby = showNearby.isSelected();
			settings.keepBytes = keepBytesBox.isSelected();
			settings.prestash = prestashBox.isSelected();
			settings.publishInOrder = inOrderBox.isSelected();
			settings.tidyPublished = tidyBox.isSelected();
			settings.chunkSize = chunkInput.getValue();
			// An empty box hands the choice back to the interface language; a
			// half-typed code is not a choice at all and must not be stored.
			// settledValue(), so that a box merely clicked into does not read
			// as "follow the interface" and save that over a chosen language.
			var wantedLang = String( langInput.settledValue() || '' )
				.trim().toLowerCase(),
				// What new files started in until now, which is what the box
				// shows, so a box saying anything else was changed by hand.
				before = defaultLanguageNow(),
				chosen = null;
			if ( !wantedLang ) {
				settings.lang = '';
				defaults.lang = uiLanguage();
				settleDefaultLanguage();
				chosen = '';
			} else if ( !languageProblem( wantedLang, knownLanguages ) &&
				!languageTemplateProblem( wantedLang ) ) {
				// Against the list as well as the shape, once the list is
				// here, because what is stored now reaches the Default preset
				// and es-4, on its way to es-419, has the shape of a code.
				settings.lang = wantedLang;
				defaults.lang = wantedLang;
				chosen = wantedLang;
			}
			// Only a code the box was changed to reaches the preset, never
			// the one it already showed because the theme was switched, and
			// never half a code. Back to what it showed, nothing is carried.
			if ( chosen !== null && chosen !== before ) {
				languageChosen = chosen;
				scheduleDefaultLanguage( chosen );
			} else if ( chosen !== null ) {
				clearTimeout( languageTimer );
				languagePending = null;
			}
			refreshLicenseOptions();
			applySettings();
			// One edit per keystroke was being posted to Commons. Wait for the
			// typing to stop before writing a wiki page.
			scheduleSave();
		}

		/**
		 * Write the settings page once the changes stop.
		 *
		 * One edit per keystroke was being posted to Commons. Shared with the
		 * row toggle through dlg.scheduleSettingsSave, so there is one timer
		 * and one write however the preference was changed.
		 *
		 * Only typing waits for the pause now. Found 2026-10-23. A box ticked
		 * or a choice picked waited the same two seconds, and a tab closed in
		 * them kept the old value on the page, though the tab had already
		 * acted on the new one. Switching off the copy kept in the browser
		 * freed the disk at once, and the next visit went back to copying
		 * every file into it. Such a change is finished the moment it is
		 * made, so it goes on the next turn, through the same timer, with
		 * whatever typing was still waiting.
		 *
		 * @param {boolean} [now] Write at once rather than after the pause
		 */
		function scheduleSave( now ) {
			settingsSaved.setLabel( 'Not saved yet…' );
			clearTimeout( settingsTimer );
			settingsTimer = setTimeout( function () {
				saveSettings().then( function () {
					settingsSaved.setLabel( 'Saved to ' + settingsPage() );
				}, function ( code ) {
					// Not called a failure when nobody can say, see UNANSWERED.
					settingsSaved.setLabel( ( code === UNANSWERED ? 'Perhaps not saved: ' :
						'Could not save: ' ) + code );
				} );
			}, now ? 0 : 2000 );
		}

		[ themeInput, showLog, showAllFields, reuseCats, sortLangs, captionsBox, depictsBox,
			showNearby,
			keepBytesBox, prestashBox, inOrderBox, tidyBox, chunkInput
			]
			.forEach( function ( widget ) {
				widget.on( 'change', function () {
					readSettingsForm();
					if ( !filling ) {
						scheduleSave( true );
					}
				} );
			} );
		// Not in the list above: the language box empties itself when it is
		// entered and fills itself back in when it is left, and every change
		// here schedules an edit to a page on Commons. Clicking a box and
		// changing your mind is not a setting being changed.
		langInput.onRealChange( readSettingsForm );

		/**
		 * Take back a code chosen here that Commons has since turned down.
		 *
		 * Commons can answer after the box was left. es-419 typed without a
		 * pause was stored, and on its way to the preset, before anyone knew
		 * it has no template. Found 2026-10-17. Nothing here marks a file, so
		 * the code is taken back the way leaving the box takes it back, which
		 * goes through readSettingsForm like any change. Only a code chosen
		 * here, so that one a preset was given elsewhere is not rewritten
		 * unasked, and not under the caret.
		 *
		 * @return {boolean} whether it was taken back
		 */
		function refuseChosenLanguage() {
			var value = langInput.getValue(),
				problem = languageTemplateProblem( value );
			if ( !problem || value !== languageChosen || langInput.editing ) {
				return false;
			}
			mw.notify( problem, { type: 'warn' } );
			langInput.setValue( langInput.takeBackTo() );
			return true;
		}
		// Emptying the box the usual way, a click and then Backspace, never
		// reached the settings. Found 2026-10-17. The click empties the box by
		// itself, so Backspace changes no value and leaving fires no change,
		// and the preset kept its language while the help text said that empty
		// follows the interface. So what the box is left saying is read when
		// it is not what the box stood for. Bound after the box's own
		// handlers, which is what makes this read what they decided. An
		// answer that came while the caret was in the box is acted on here.
		langInput.$input.on( 'blur', function () {
			if ( !settings || refuseChosenLanguage() ||
				langInput.getValue() === languageShown() ) {
				return;
			}
			// Read only when something was typed. A box left as it was found,
			// a click and nothing more, is drawn again instead. It is not
			// redrawn while it has the caret, so what it stood for may have
			// moved meanwhile, and reading it would carry the old code back.
			if ( langInput.touched ) {
				readSettingsForm();
			} else {
				showDefaultLanguage();
			}
		} );
		langInput.on( 'verdict', refuseChosenLanguage );
		// The theme is applied on its own as well. It is the one setting whose
		// effect must be instant, and it should not depend on the save path.
		themeInput.on( 'change', function () {
			if ( filling ) {
				return;
			}
			settings.theme = themeInput.getValue();
			applySettings();
		} );
		dlg.fillSettingsForm = fillSettingsForm;
		// The row's own "Fields that come from the batch settings" button sets
		// the same preference, so the box here has to follow it. Under the
		// same guard as the rest of the filling, because setting a widget
		// fires 'change' and every one of those writes the whole form back.
		dlg.syncFieldsBox = function () {
			filling = true;
			try {
				showAllFields.setSelected( !!settings.showAllFields );
			} finally {
				filling = false;
			}
		};
		// The row's toggle is a click as well, so it is written at once.
		dlg.scheduleSettingsSave = function () {
			scheduleSave( true );
		};

		var settingsDone = new OO.ui.ButtonWidget( {
			icon: 'previous', framed: false, flags: [ 'progressive' ],
			// The label stays for anyone reading the page aloud; the arrow is
			// enough for anyone looking at it.
			label: 'Back to the files', invisibleLabel: true,
			title: 'Back to the files',
			classes: [ 'cbu-back' ]
		} );
		settingsDone.on( 'click', function () {
			dlg.showScreen( 'queue' );
		} );

		// Declared before the card that holds it. This used to hang under the
		// whole screen in a strip of its own, worded almost exactly like the
		// presets' JSON link, so neither said which page it opened.
		var settingsAsJson = new OO.ui.ButtonWidget( {
			label: 'Edit this page as JSON',
			framed: false,
			icon: 'code',
			title: settingsPage(),
			href: mw.util.getUrl( settingsPage() ),
			target: '_blank'
		} );

		dlg.$settingsBody = $( '<div>' ).addClass( 'cbu-settings-body' );
		dlg.$setup.append( $( '<div>' ).addClass( 'cbu-settings-head' ).append(
			settingsDone.$element,
			$( '<h2>' ).text( 'Settings' )
		), dlg.$settingsBody );
		dlg.$settingsBody.append( new OO.ui.FieldsetLayout( {
			label: 'Your metadata presets',
			items: [
				new OO.ui.FieldLayout( new OO.ui.Widget( {
					$content: dlg.$presetsSetup
				} ), {
					label: 'Named sets of metadata', align: 'top',
					help: 'One is marked Default: that is what every file added ' +
						'from now on starts from, and any of them can be given ' +
						'the job. Applying one to files you have chosen is done ' +
						'beside the list, where the files are.'
				} )
			]
		} ).$element, new OO.ui.FieldsetLayout( {
			label: 'Your licence templates',
			items: [
				new OO.ui.FieldLayout( new OO.ui.Widget( {
					$content: dlg.$licenses
				} ), {
					label: 'What the licence box offers', align: 'top',
					classes: [ 'cbu-wide' ],
					help: 'The ones shipped with the tool are yours to rename ' +
						'or remove. One is marked Default: that is the licence ' +
						'a new file is given. "Another template…" always stays, ' +
						'so a licence that is not on the list can still be ' +
						'typed in when a file needs it.'
				} )
			]
		} ).$element, new OO.ui.FieldsetLayout( {
			label: 'What you want to see',
			items: [
				new OO.ui.FieldLayout( themeInput, { label: 'Theme', align: 'top' } ),
				new OO.ui.FieldLayout( langInput, {
					label: 'Language a description starts in', align: 'top',
					classes: [ 'cbu-opt' ],
					help: 'This is the language of the preset marked Default, ' +
						'so changing it here changes that preset. ' +
						'Left empty this follows your interface language, ' +
						'which is the better guess than English but is still a ' +
						'guess: plenty of people read Commons in one language ' +
						'and describe their photographs in another. Every row ' +
						'can still be changed one at a time, and a file can ' +
						'carry descriptions in several languages at once.'
				} ),
				new OO.ui.FieldLayout( showAllFields, {
					label: 'Always show source, author, licence and the rest',
					align: 'inline',
					classes: [ 'cbu-opt' ],
					help: 'Source, author, licence, location and other ' +
						'information are behind one toggle on each row, ' +
						'because a batch usually answers them once for all ' +
						'its files. Tick this if you need one of them file by ' +
						'file, such as {{Personality rights}} on pictures of ' +
						'people who are not public figures. The toggle on any ' +
						'row does the same thing and is remembered here.'
				} ),
				new OO.ui.FieldLayout( reuseCats, {
					label: 'Categories already used in this batch', align: 'inline',
					classes: [ 'cbu-opt' ],
					help: 'Under the Categories box, the categories the other ' +
						'files in this queue already carry, as buttons. A ' +
						'category input cannot be pasted into, so naming the ' +
						'same three people across a shoot otherwise means ' +
						'typing each name again for every photograph.'
				} ),
				new OO.ui.FieldLayout( sortLangs, {
					label: 'Descriptions in alphabetical order of language',
					align: 'inline', classes: [ 'cbu-opt' ],
					help: 'A file described in several languages publishes ' +
						'them in the order you typed them. Tick this to ' +
						'publish them ordered by language code instead, so ' +
						'the page reads the same way every time. Left off ' +
						'because the first language is often chosen on ' +
						'purpose, usually the language of the place.'
				} ),
				new OO.ui.FieldLayout( captionsBox, {
					label: 'A caption in each language, taken from the description',
					align: 'inline', classes: [ 'cbu-opt' ],
					help: 'Once a file is published, it is given a caption in ' +
						'each language of its description, which is the short ' +
						'line Commons shows on the file page and uses in its ' +
						'search. The Caption field of each file shows what ' +
						'will be written and can be changed there. Untick this ' +
						'to publish files without captions.'
				} ),
				new OO.ui.FieldLayout( depictsBox, {
					label: 'A Depicts field, with the subjects the categories suggest',
					align: 'inline', classes: [ 'cbu-opt' ],
					help: 'Under the Categories box of each file, what the file ' +
						'shows, as items of Wikidata, given to it once it is ' +
						'published. Untick this to have no such field, and ' +
						'nothing written for it.'
				} ),
				new OO.ui.FieldLayout( showNearby, {
					label: 'Nearby subjects with no image', align: 'inline',
					classes: [ 'cbu-opt' ] } ),
				new OO.ui.FieldLayout( showLog, {
					label: 'A running log of everything the tool does',
					align: 'inline', classes: [ 'cbu-opt' ] } ),
				new OO.ui.FieldLayout( settingsSaved, { label: ' ', align: 'top' } )
			]
		} ).$element, new OO.ui.FieldsetLayout( {
			// The card began as one storage checkbox, and the name it kept
			// disowned the two settings in it that are about SENDING bytes
			// rather than keeping them, the request size and the head start.
			// The order the files are published in joined them on 2026-09-28.
			label: 'What is sent, in what order, and what is kept',
			items: [
				new OO.ui.FieldLayout( chunkInput, {
					label: 'How much to send in one request',
					align: 'top',
					classes: [ 'cbu-opt' ],
					help: 'Measured against Commons: a 24 MB photograph took ' +
						'30.8 seconds in five 5 MB pieces and 24.5 seconds in ' +
						'one, so each extra request costs about a second and a ' +
						'half. Asking for more at once is faster; the price is ' +
						'that a failure part way through resends more. Turn it ' +
						'down on a connection that drops.'
				} ),
				new OO.ui.FieldLayout( tidyBox, {
					label: 'Take files off this list once they are published',
					align: 'inline',
					classes: [ 'cbu-opt' ],
					help: 'A row goes a few seconds after its own file lands, ' +
						'long enough to see it finish, rather than waiting for ' +
						'the whole queue to drain. Nothing is deleted on ' +
						'Commons. To describe a new batch from a file you have ' +
						'already uploaded, name it in the copy panel instead ' +
						'of keeping its row here for ever.'
				} ),
				new OO.ui.FieldLayout( prestashBox, {
					label: 'Send the files as soon as they are added',
					align: 'inline',
					classes: [ 'cbu-opt' ],
					help: 'The bytes go to your own upload stash on Commons ' +
						'straight away, before the files are described. Nothing ' +
						'is published by it: only Publish puts a file on ' +
						'Commons, and the stash is private to you. What it buys ' +
						'is that a file already sent never has to be found on ' +
						'this computer again, a reload, a closed tab or a full ' +
						'disk stop mattering. It costs your upstream bandwidth ' +
						'before you have decided anything, and Commons keeps a ' +
						'stashed file for two days, after which it is simply ' +
						'sent again.'
				} ),
				new OO.ui.FieldLayout( inOrderBox, {
					label: 'Publish the files in the order they are listed',
					align: 'inline',
					classes: [ 'cbu-opt' ],
					help: 'The order a file lands in is the order it appears ' +
						'in your upload feed and in other people\'s ' +
						'watchlists, and nothing can put it back afterwards. ' +
						'With this on, one file is published at a time, from ' +
						'the top of the list down, so a batch sorted by the ' +
						'day the photographs were taken reaches Commons in ' +
						'that day order. With "Send the files as soon as they ' +
						'are added" on, which it is unless you turned it off, ' +
						'the transports this one is not using go on sending ' +
						'the rest of the batch, which is where nearly all of ' +
						'the waiting is; with it off, one file goes at a time ' +
						'from beginning to end and a large batch takes ' +
						'noticeably longer. Turn this off to publish three at ' +
						'once and let them land in whichever order Commons ' +
						'answers.'
				} ),
				new OO.ui.FieldLayout( keepBytesBox, {
					label: 'Keep a copy of the files in this browser',
					align: 'inline',
					classes: [ 'cbu-opt' ],
					help: 'What lets a batch carry on by itself after the tab is ' +
						'closed or the computer is turned off, with nothing to ' +
						'select again. Each copy is deleted the moment its file ' +
						'is published, and no more than half the space this ' +
						'browser offers is ever used. Turn it off to keep the ' +
						'disk untouched and pick the files again by hand.'
				} ),
				new OO.ui.FieldLayout( new OO.ui.Widget( {
					$content: $( '<div>' ).append( settingsAsJson.$element )
				} ), {
					label: 'These settings', align: 'top',
					help: 'Kept as JSON on ' + settingsPage() + '. The presets ' +
						'are a page of their own, opened from their own card.'
				} )
			]
		} ).$element );

		dlg.$logText = $( '<pre>' ).addClass( 'cbu-log' );
		/*
		 * Two small icons in the bar of the box itself, not two labelled
		 * buttons on a line of their own above it.
		 *
		 * Asked for on 4 November 2026: the copy icon alone, small, inside the
		 * log, and a broom for clearing it. The labels stay for screen
		 * readers, which is what invisibleLabel keeps, and the title says the
		 * same to a pointer. Each target is 24 px square, the minimum of WCAG
		 * 2.2 SC 2.5.8, around a 16 px icon, the small size of Codex.
		 */
		// A record nobody can hand over is a record nobody uses. This is the
		// text people paste into a bug report, so it has to leave in one piece.
		dlg.logCopy = new OO.ui.ButtonWidget( {
			label: 'Copy the log', invisibleLabel: true, title: 'Copy the log',
			icon: 'copy', framed: false
		} );
		dlg.logCopy.on( 'click', function () {
			// The plain half: colours are for reading, a bug report wants text.
			var text = logLines.map( function ( entry ) {
				return entry.plain;
			} ).join( '\n' );
			if ( navigator.clipboard && navigator.clipboard.writeText ) {
				navigator.clipboard.writeText( text ).then( function () {
					logCopied();
					mw.notify( plural( logLines.length, 'line' ) + ' copied.' );
				}, function () {
					mw.notify( 'The browser would not let the script copy it. ' +
						'Select the text and copy it by hand.', { type: 'warn' } );
				} );
				return;
			}
			mw.notify( 'This browser has no clipboard for scripts. Select the ' +
				'text and copy it by hand.', { type: 'warn' } );
		} );
		/*
		 * The answer where the eye already is: the icon turns into a check for
		 * two seconds, as GitHub's and Carbon's copy buttons do, and goes back.
		 * The notice the click sends still says how many lines went, and it is
		 * what a screen reader hears, since notices are announced politely.
		 */
		var copiedTimer = null;
		function logCopied() {
			clearTimeout( copiedTimer );
			dlg.logCopy.setIcon( 'check' ).setTitle( 'Copied' );
			copiedTimer = setTimeout( function () {
				dlg.logCopy.setIcon( 'copy' ).setTitle( 'Copy the log' );
			}, 2000 );
		}
		// After Copy, and in that order on purpose: the record goes, and the
		// button that hands it over is the one to meet first. A broom, not the
		// bin: on this page the bin removes files from the list, and one icon
		// meaning two things is how a click lands on the wrong one. Undo is
		// offered for a moment after, see clearLog().
		dlg.logClear = new OO.ui.ButtonWidget( {
			label: 'Clear the log', invisibleLabel: true, icon: 'cbuBroom',
			framed: false,
			title: 'Clear the log. The queue and the files are untouched, and ' +
				'Undo brings the lines back for a few seconds.'
		} );
		dlg.logClear.on( 'click', clearLog );
		dlg.$log = $( '<div>' ).addClass( 'cbu-log-wrap' ).append(
			// The name of the box and its two actions in a bar at its top,
			// inside the same dark space, the actions on the right, where the
			// eye is already going when it has finished reading the name.
			$( '<div>' ).addClass( 'cbu-log-head' ).append(
				$( '<div>' ).addClass( 'cbu-log-title' ).text( 'Log' ),
				$( '<div>' ).addClass( 'cbu-log-actions' ).append(
					dlg.logCopy.$element, dlg.logClear.$element
				)
			),
			dlg.$logText
		).hide();

		// A header row above the list, laid out on the same grid as a file row,
		// so the select-all box and the remove-all bin sit in exactly the same
		// column as the per-row ones. That is the arrangement a file manager,
		// Gmail or GitHub uses, and the reason it works is that the control you
		// want is always in the place your eye already went.
		dlg.headCount = new OO.ui.LabelWidget( { label: '' } );
		dlg.headSelectAll = new OO.ui.CheckboxInputWidget();
		// Its name, which "6 files" beside it stood in for until 4 November
		// 2026, when that count went to the line under the toolbar. A box with
		// no name is read out as "checkbox, not checked".
		dlg.headSelectAll.$input.attr( {
			'aria-label': 'Tick every file shown',
			title: 'Tick every file shown'
		} );
		dlg.headSelectAll.on( 'change', function () {
			if ( dlg.unaskRemoveList ) {
				dlg.unaskRemoveList();       // a question nobody is answering
			}
			var on = dlg.headSelectAll.isSelected();
			// The summary is drawn once, when the last row has changed, see
			// ticksAtOnce().
			ticksAtOnce( function () {
				jobs.forEach( function ( job ) {
					// Only what is on screen: with the filter on, this box means
					// "these", not "the three hundred behind them".
					if ( rows[ job.id ] && rows[ job.id ].panel.$element.is( ':visible' ) ) {
						rows[ job.id ].check.setSelected( on );
					}
				} );
			} );
		} );
		// The bin stands beside the select-all box, in the same column as the
		// per-row bins, so it acts on what is TICKED, the rule every list with
		// checkboxes follows, and the only reading that makes its position mean
		// anything. Emptying the whole list is the same gesture as anywhere
		// else: tick the box next to it, then press the bin.
		dlg.headRemoveAll = new OO.ui.ButtonWidget( {
			icon: 'trash', framed: false, flags: [ 'destructive' ],
			title: 'Remove the ticked files'
		} );
		dlg.headRemoveAll.confirming = false;
		function unaskRemoveList() {
			dlg.headRemoveAll.confirming = false;
			clearTimeout( dlg.headRemoveAll.timer );
			updateSummary();
		}
		dlg.unaskRemoveList = unaskRemoveList;
		// The files of `list` that the bin leaves because Commons is already
		// publishing them, see beyondRecall(). Said, as the published ones
		// are, or their rows look as if the bin had missed them.
		function stayedPublishing( list ) {
			var stayed = list.filter( beyondRecall ).length;
			if ( stayed ) {
				mw.notify( plural( stayed, 'file' ) + ' being published stayed. ' +
					'A publish that has been sent cannot be called back, so ' +
					( stayed === 1 ? 'its row stays' : 'their rows stay' ) +
					' until Commons has answered.' );
			}
			return stayed;
		}
		dlg.headRemoveAll.on( 'click', function () {
			var ticked = selectedJobs();
			if ( !ticked.length ) {
				// Nothing ticked means the list itself, and a hundred and
				// fifty rows is not something to lose to one stray click, so
				// it asks twice. Undo is offered afterwards as well, but a
				// toast you have to catch is not a substitute for being asked.
				var whole = jobs.filter( function ( job ) {
					return job.state !== STATES.DONE && !beyondRecall( job );
				} );
				if ( !whole.length ) {
					return;
				}
				if ( !dlg.headRemoveAll.confirming ) {
					dlg.headRemoveAll.confirming = true;
					dlg.headRemoveAll.askedAt = Date.now();
					dlg.headRemoveAll.timer = setTimeout( unaskRemoveList, 6000 );
					updateSummary();
					return;
				}
				// The second click of a double-click is part of the press that
				// asked, not the answer to it. Found 2026-10-23. A double-click,
				// a habit many people have with any button, asked and answered
				// in one gesture, and the whole list went before the question
				// could be read, with only the Undo of a passing notice left.
				if ( Date.now() - dlg.headRemoveAll.askedAt < DOUBLE_CLICK_MS ) {
					return;
				}
				unaskRemoveList();
				removeJobs( whole, 'the whole list, ' + plural( whole.length, 'file' ), true );
				stayedPublishing( jobs );
				// Published rows are not part of this. They leave on their own
				// a few seconds after they land, and the one thing worse than
				// a list that will not empty is one that empties the receipts.
				return;
			}
			unaskRemoveList();
			var doomed = ticked.filter( function ( job ) {
					return job.state !== STATES.DONE && !beyondRecall( job );
				} ),
				// Said before anything is removed, because a bin that finds
				// nothing else to take returns without a word.
				publishing = stayedPublishing( ticked );
			if ( !doomed.length ) {
				return;
			}
			removeJobs( doomed, plural( doomed.length, 'file' ) + ' from the list' );
			// Published files are not removed here, they have their own action,
			// and saying nothing about them left their rows ticked on screen
			// as if the bin had missed them.
			var kept = ticked.length - doomed.length - publishing;
			if ( kept ) {
				mw.notify( plural( kept, 'published file' ) + ' stayed. They go ' +
					'on their own a few seconds after they land, or with the ' +
					'button in the bar above that counts them.' );
			}
		} );

		/*
		 * Report a problem, from inside the thing that has it.
		 *
		 * His idea, 2026-09-25. The talk page of this tool already carries
		 * three threads from people who found it and went there by hand; what
		 * they could not bring with them is which build they were on, which is
		 * the first thing missing from every report. This posts a new section
		 * to that page, signed by whoever wrote it, with the diagnostics
		 * attached if they say so.
		 *
		 * Three rules, and they are what separate this from a bot:
		 * nothing is posted until the exact wikitext has been SHOWN and Send
		 * pressed; it carries the writer's own signature, so it is their edit
		 * under their account and this is only the form; and the file names,
		 * which live in the log lines and nowhere else, are off unless asked
		 * for, in a box that says so.
		 */
		dlg.$report = $( '<div>' ).addClass( 'cbu-copy-panel' ).hide();

		function openReport() {
			if ( dlg.$report.is( ':visible' ) ) {
				dlg.$report.hide();
				return;
			}
			var close = new OO.ui.ButtonWidget( {
					icon: 'close', framed: false, title: 'Close'
				} ),
				fBody = new OO.ui.MultilineTextInputWidget( {
					rows: 6, autosize: true,
					placeholder: 'What happened, what you expected, and what you ' +
						'were doing at the time. In English, like the rest of ' +
						'the page.'
				} ),
				send = new OO.ui.ButtonWidget( {
					label: 'Send it', flags: [ 'primary', 'progressive' ]
				} ),
				cancel = new OO.ui.ButtonWidget( { label: 'Cancel' } ),
				bodyField = new OO.ui.FieldLayout( fBody, {
					label: 'What happened?', align: 'top',
					// One line, under the field, in the place OOUI puts
					// guidance. The panel used to open with a paragraph above
					// the box and a preview of the whole wikitext below it,
					// and both went: "me parece innecesario mostrar"
					// (2026-09-25). What is left is the part somebody who is
					// not the author of the tool needs before pressing Send,
					// which is where it goes and what travels with it.
					help: 'Goes to ' + REPORT_PAGE + ' as a new section with ' +
						'your signature. The log and anything the browser ' +
						'reported go with it, folded; those lines carry your ' +
						'file names.',
					helpInline: true
				} );

			function details() {
				var tail = logLines.slice( -REPORT_LOG_LINES ).map( function ( entry ) {
					return entry.plain;
				} );
				return [
					reportFacts(),
					tail.length ? 'What the tool was doing:\n' + tail.join( '\n' ) : '',
					consoleErrors.length ?
						'Errors the browser threw:\n' + consoleErrors.join( '\n' ) : ''
				];
			}
			function text() {
				return buildReportWikitext( fBody.getValue(), details() );
			}

			send.on( 'click', function () {
				var bodyBad = reportBodyProblem( fBody.getValue() );
				bodyField.setErrors( bodyBad ? [ bodyBad ] : [] );
				if ( bodyBad ) {
					return;
				}
				send.setDisabled( true ).setLabel( 'Sending…' );
				api.postWithEditToken( {
					action: 'edit',
					title: REPORT_PAGE,
					section: 'new',
					sectiontitle: reportHeading( fBody.getValue() ),
					text: text(),
					summary: 'New section from the batch upload tool',
					formatversion: 2
				} ).then( function ( data ) {
					// An edit Commons did not make can come back as an answer
					// rather than an error. Found 2026-10-23. When ConfirmEdit
					// asks for a CAPTCHA, the answer says so with no error in it,
					// mw.Api resolves it, and the panel said "Posted. Thank you."
					// and closed over a report that was never saved, which the
					// next opening of the panel then emptied. So only a saved
					// edit counts as posted, and anything else is kept as a
					// refusal is.
					var edit = data && data.edit || {};
					if ( edit.result !== 'Success' ) {
						send.setDisabled( false ).setLabel( 'Send it' );
						bodyField.setErrors( [ ( edit.captcha ?
							'Commons asked for a CAPTCHA before saving it, and this ' +
								'panel cannot show one' :
							'Commons did not save the edit (' + ( edit.result || 'no answer' ) +
								')' ) + '. Nothing was posted, and what you wrote is still ' +
							'here, to post by hand as a new section of ' + REPORT_PAGE + '.' ] );
						return;
					}
					dlg.$report.hide();
					var said = $( '<span>' ).append(
						document.createTextNode( 'Posted. Thank you. ' ),
						$( '<a>' ).attr( {
							href: mw.util.getUrl( REPORT_PAGE ),
							target: '_blank'
						} ).text( 'Open the thread' )
					);
					mw.notify( said[ 0 ], { autoHide: false } );
				}, function ( code, result ) {
					// The panel stays open on purpose. It holds the only copy
					// of what was written.
					send.setDisabled( false ).setLabel( 'Send it' );
					bodyField.setErrors( [ 'Commons refused the edit (' +
						uploadErrorText( code, result ) + '). Nothing was ' +
						'posted, and what you wrote is still here.' ] );
				} );
			} );
			cancel.on( 'click', function () {
				dlg.$report.hide();
			} );

			dlg.$report.empty().show().append(
				$( '<div>' ).addClass( 'cbu-panel-head' ).append(
					$( '<span>' ).addClass( 'cbu-panel-title' )
						.text( 'Report a problem or an idea' ),
					close.$element
				),
				new OO.ui.FieldsetLayout( {
					classes: [ 'cbu-fields' ],
					items: [ bodyField ]
				} ).$element,
				$( '<div>' ).addClass( 'cbu-copy-actions' )
					.append( send.$element, cancel.$element )
			);
			close.on( 'click', function () {
				dlg.$report.hide();
			} );
			dlg.$report[ 0 ].scrollIntoView( { block: 'nearest' } );
			fBody.focus();
		}

		dlg.$listHead = $( '<div>' ).addClass( 'cbu-list-head' ).append(
			$( '<div>' ).addClass( 'cbu-head-main' ).append( dlg.headCount.$element ),
			$( '<div>' ).addClass( 'cbu-actions-col' ).append(
				dlg.headSelectAll.$element, dlg.headRemoveAll.$element
			)
		);
		// Beside the bin, where it was asked for, see collapseAll().
		dlg.headCollapseAll = new OO.ui.ButtonWidget( {
			icon: 'collapse', framed: false,
			title: 'Fold every open file'
		} );
		dlg.headCollapseAll.toggle( false );
		dlg.headCollapseAll.on( 'click', collapseAll );
		dlg.headSelectAll.$element.after( dlg.headCollapseAll.$element );

		dlg.$list = $( '<div>' ).addClass( 'cbu-list' );
		// The class scopes the rules that change OOUI's own look, since the
		// stylesheet is added on every page the script runs on.
		dlg.content = new OO.ui.PanelLayout( { padded: true, expanded: false,
			classes: [ 'cbu-workspace' ] } );
		// The toolbar and the count are what a long batch is steered with, so
		// they stay put instead of scrolling away at row 120 of 300. The
		// settings panel now opens BELOW its own button rather than above it.
		// The way back has to be where the problem is READ, and the problem is
		// read at row two hundred. Both recovery buttons live in the bar that
		// stays on screen, not in the panel at the top that scrolls away with
		// the first ten files: a message telling you to press something you
		// cannot see is not an instruction, it is a dead end.
		// What the pinned bar opens is pinned under it. Reported 2026-09-20:
		// the bar follows you down the list, so pressing Presets at file two
		// hundred asked a question at the top of the screen and put the answer
		// at the top of the DOCUMENT, and the tool scrolled the whole way up to
		// show it. These three act on the ticked files, which can be anywhere,
		// so there is no row to hang them off: the bar is what they belong to.
		dlg.$stickyPanels = $( '<div>' ).addClass( 'cbu-sticky-panels' );
		var $sticky = $( '<div>' ).addClass( 'cbu-sticky' ).append(
			bar.$element,
			$( '<div>' ).addClass( 'cbu-rescue' ).append(
				dlg.reconnectButton.$element, dlg.findButton.$element,
				dlg.captionsButton.$element, dlg.tidyButton.$element
			),
			$( '<div>' ).addClass( 'cbu-summary' ).append( dlg.summary.$element ),
			dlg.$stickyPanels
		);
		// Two screens, not one page with a panel wedged into it. While the
		// settings are open there is no queue to drive, so choosing files,
		// starting the queue or acting on a selection are not merely useless,
		// they are misleading: the tool would be inviting work in a place that
		// is not about the work.
		var $intro = $( [] );
		if ( !introSeen() ) {
			$intro = $( '<div>' ).addClass( 'cbu-intro' ).append(
				$( '<div>' ).addClass( 'cbu-intro-title' ).text(
					'Batch upload, and what it does that UploadWizard does not' ),
				$( '<ul>' ).addClass( 'cbu-intro-list' ).append(
					INTRO_POINTS.map( function ( point ) {
						return $( '<li>' ).append(
							$( '<b>' ).text( point[ 0 ] + ' ' ),
							document.createTextNode( point[ 1 ] )
						)[ 0 ];
					} )
				),
				$( '<div>' ).addClass( 'cbu-intro-again' ).append(
					document.createTextNode( 'Shown once. It is on ' ),
					$( '<a>' ).attr( {
						href: mw.util.getUrl( DOC_PAGE ), target: '_blank'
					} ).text( 'the documentation page' ),
					document.createTextNode( ' whenever you want it again.' )
				)
			);
			// Marked as read here rather than on some later gesture: the panel
			// is on the screen, and a reload is not a second first time.
			rememberIntroSeen();
		}
		dlg.$queue = $( '<div>' ).addClass( 'cbu-screen-queue' ).append(
			$intro,
			$( '<div>' ).addClass( 'cbu-top' ).append(
				dlg.picker.$element,
				$( '<div>' ).addClass( 'cbu-top-more' ).append( dlg.$folders )
			),
			dlg.notice.$element,
			$sticky,
			dlg.copyPanel.panel.$element,
			dlg.$rename,
			dlg.$presets,
			dlg.$sessions,
			dlg.$listHead,
			dlg.$list,
			dlg.$log
		);

		dlg.content.$element[ 0 ].addEventListener( 'drop', onFolderDrop, true );
		// A drop only fires where a dragover was prevented, so the whole panel
		// has to accept the drag for a folder dropped beside the box to count.
		dlg.content.$element[ 0 ].addEventListener( 'dragover', function ( event ) {
			if ( event.dataTransfer &&
				Array.prototype.indexOf.call( event.dataTransfer.types || [],
					'Files' ) !== -1 ) {
				event.preventDefault();
				// Saying "copy" rather than leaving it to the browser. The
				// default for a file dragged onto a page is to OPEN it, and
				// that is what used to happen to anything dropped beside the
				// picker instead of on it.
				event.dataTransfer.dropEffect = 'copy';
			}
		}, true );

		dlg.content.$element.append(
			dlg.$hidden,
			dlg.$queue,
			dlg.$setup,
			dlg.$report,
			$( '<div>' ).addClass( 'cbu-about' ).append(
				$( '<a>' ).attr( {
					href: mw.util.getUrl( DOC_PAGE ),
					target: '_blank'
				} ).text( 'About this tool, and what it borrowed from other upload tools' ),
				document.createTextNode( ' · ' ),
				$( '<a>' ).attr( { href: '#' } )
					.text( 'Report a problem or an idea' )
					.on( 'click', function ( event ) {
						event.preventDefault();
						openReport();
					} )
			)
		);
		return dlg;
	}


	/**
	 * A close button on every notice of the workspace.
	 *
	 * Asked for on 2026-11-11. MediaWiki closes a notice wherever it is
	 * clicked, which nothing on the notice says, and most of them go by
	 * themselves after a few seconds while the rest stay until then. Only on
	 * the workspace, where the notices are this tool's. Elsewhere it leaves
	 * the wiki's own alone.
	 */
	function closableNotices() {
		mw.loader.using( 'mediawiki.notification' ).then( function () {
			// MediaWiki makes its area once the page is ready, from a ready
			// handler of its own that is ahead of this one. By its id, which
			// MediaWiki calls deprecated, and by its class if the id goes.
			$( function () {
				var area = document.getElementById( 'mw-notification-area' ) ||
					document.querySelector( '.mw-notification-area' );
				if ( !area ) {
					return;
				}
				equipNotices( area );
				new MutationObserver( function () {
					equipNotices( area );
				} ).observe( area, { childList: true } );
			} );
		} );
	}

	/**
	 * Give each notice in the area that has no close button one.
	 *
	 * A real button, first in the notice, so it can be reached from the
	 * keyboard as well, where a notice could not be closed at all. Its click
	 * reaches the notice, which MediaWiki closes, and it closes it too, in
	 * case MediaWiki ever stops. Closing twice does nothing.
	 *
	 * Its class is its own. cbu-notice-close is the close button of the
	 * workspace's message bar, and a rule for this one under that name moved
	 * that one over the message it closes. Found in review on 2026-11-11.
	 *
	 * @param {HTMLElement} area
	 */
	function equipNotices( area ) {
		Array.prototype.forEach.call( area.children, function ( note ) {
			if ( !/(^|\s)mw-notification(\s|$)/.test( note.className ) ||
				note.querySelector( '.cbu-toast-close' ) ) {
				return;
			}
			var button = document.createElement( 'button' );
			button.type = 'button';
			button.className = 'cbu-toast-close';
			button.title = 'Close';
			button.setAttribute( 'aria-label', 'Close' );
			button.textContent = '×';
			button.addEventListener( 'click', function () {
				var notice = $( note ).data( 'mw-notification' );
				if ( notice && notice.close ) {
					notice.close();
				}
			} );
			note.insertBefore( button, note.firstChild );
		} );
	}

	/** Take over the content area of Special:BlankPage with the workspace. */
	function mountWorkspace() {
		if ( dialog ) {
			return;
		}
		dialog = buildWorkspace();
		closableNotices();
		updateFolderBar();                   // say which folders are on file
		// Files added from now until the Default preset is in wait for it,
		// and are let in however the reading ends. See heldFiles.
		heldFiles = [];
		loadSettings().then( function ( loaded ) {
			if ( loaded.batch ) {
				$.extend( defaults, loaded.batch );
			}
			// After the migrated batch defaults, so an explicit choice wins
			// over both that and the interface language guessed in init().
			if ( loaded.lang ) {
				defaults.lang = loaded.lang;
				settleDefaultLanguage();
			}
			if ( dialog.fillSettingsForm ) {
				dialog.fillSettingsForm();
			}
			refreshLicenseOptions();
			applySettings();
			// Sending ahead of time waits for the settings, so the files that
			// came back at start-up are only worth looking at now. Without this
			// they sat unsent until something else happened to wake the queue.
			pump();
			// Loaded up front, not when the panel is first opened: the default
			// preset is what a file added a second later starts from, and the
			// old settings are migrated into it here.
			return loadPresets();
		} ).then( function () {
			if ( dialog && dialog.refreshPresetPanels ) {
				dialog.refreshPresetPanels();
			}
		} ).then( addHeldFiles, addHeldFiles );
		$( '#firstHeading' ).text( 'Batch upload' );
		document.title = 'Batch upload - Wikimedia Commons';
		var $content = $( '#mw-content-text' );
		$content.empty().append( dialog.content.$element );
		jobs.forEach( function ( job ) {
			if ( !rows[ job.id ] ) {
				appendRow( job );
			}
		} );
		updateSummary();
	}

	/** Everywhere else, the entry points are ordinary links to that page. */
	function workspaceUrl() {
		return mw.util.getUrl( WORKSPACE_PAGE );
	}

	/* -------------------------------------------------------------- boot */

	/**
	 * Turn a map of selectors into dark-theme rules.
	 *
	 * @param {Object} map selector -> declarations
	 * @return {string}
	 */
	function darkRules( pairs ) {
		return pairs.map( function ( pair ) {
			var scoped = pair[ 0 ].split( ',' ).map( function ( part ) {
					return 'html.cbu-dark ' + part.trim();
				} ).join( ',' ),
				body = pair[ 1 ].split( ';' ).filter( Boolean )
					.map( function ( declaration ) {
						return declaration.trim() + ' !important';
					} ).join( ';' );
			return scoped + '{' + body + '}';
		} ).join( '\n' );
	}

	var CSS = [
		'.cbu-row{margin-bottom:.4em;padding:.4em .6em}',
		'.cbu-row.cbu-done{opacity:.6}',
		'.cbu-row.cbu-error{border-color:#d73333}',
		// The expanded row: image, form, generated page. The form column keeps a
		// readable width; the other two take what is left, which is where the
		// empty half of the screen went.
		'.cbu-body-cols{display:flex;gap:1.5em;align-items:flex-start;flex-wrap:wrap}',
		// The image column exists only when there IS an image. Reserving 22em
		// for a picture that never loaded is what pushed the form into the
		// middle of the screen with both sides empty.
		'.cbu-col-image{flex:0 0 auto;max-width:24em}',
		'.cbu-col-image:empty,.cbu-col-image.cbu-no-image{display:none}',
		'.cbu-col-form{flex:1 1 32em;min-width:22em;max-width:52em}',
		'.cbu-big-thumb{max-width:100%;max-height:24em;border-radius:2px;' +
			'border:1px solid var(--border-color-base,#c8ccd1)}',
		'.cbu-tab-code .cbu-raw textarea{width:100%;min-height:24em}',
		'.cbu-tab-code .oo-ui-fieldsetLayout{max-width:none}',
		// The row header: a fixed column of controls on the right, so their
		// position never depends on how long a file name is.
		'.cbu-head-row{display:flex;align-items:center;gap:.5em}',
		'.cbu-head-main{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}',
		'.cbu-actions-col{flex:0 0 auto;display:flex;align-items:center;gap:.2em;' +
			'margin-left:auto}',
		'.cbu-row:hover{background:var(--background-color-interactive-subtle,#f8f9fa)}',
		'.cbu-preset-tag{display:inline-block;font-size:.75em;border-radius:2px;' +
			'padding:.1em .5em;margin-left:.4em;vertical-align:middle;' +
			'white-space:nowrap;border:1px solid transparent;cursor:pointer;' +
			'font-family:inherit;line-height:1.5}',
		// The state that says a file has no preset yet. Quiet enough to sit on
		// three hundred rows without reading as three hundred things to do,
		// and solid enough to find when it is what you are looking for.
		'.cbu-preset-tag-empty{background:transparent;' +
			'color:var(--color-subtle,#72777d);' +
			'border:1px dashed var(--border-color-base,#c8ccd1)}',
		'.cbu-preset-tag:hover{filter:brightness(.92)}',
		'.cbu-preset-tag-empty:hover{filter:none;' +
			'background:var(--background-color-neutral,#eaecf0)}',
		'.cbu-raw textarea{font-family:monospace;font-size:.85em}',
		'.cbu-new-param{display:flex;gap:.5em;align-items:center}',
		'.cbu-location-group{display:flex;gap:.3em;align-items:center;flex-wrap:wrap}',
		// Drawn here rather than fetched: an icon that depends on a request is
		// an icon that is sometimes missing, and these are the two marks that
		// tell one map from the other. Percent-encoded so no quote or hash in
		// the SVG can end the CSS string it lives in.
		'.cbu-map-google .oo-ui-iconElement-icon,' +
			'.cbu-map-osm .oo-ui-iconElement-icon{background-size:contain;' +
			'background-repeat:no-repeat;background-position:center;opacity:1}',
		'.cbu-map-google .oo-ui-iconElement-icon{background-image:url(' +
			'"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%3E%3Cpath%20fill%3D%22%23EA4335%22%20d%3D%22M12%202a7.2%207.2%200%200%200-7.2%207.2C4.8%2014.7%2012%2022%2012%2022s7.2-7.3%207.2-12.8A7.2%207.2%200%200%200%2012%202z%22%2F%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%229.2%22%20r%3D%222.7%22%20fill%3D%22%23fff%22%2F%3E%3C%2Fsvg%3E")}',
		'.cbu-map-osm .oo-ui-iconElement-icon{background-image:url(' +
			'"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%3E%3Cpath%20fill%3D%22%238BC34A%22%20d%3D%22M2.6%205.4%209%203.2l6%202.2%206.4-2.2v15.4L15%2020.8l-6-2.2-6.4%202.2z%22%2F%3E%3Cpath%20fill%3D%22none%22%20stroke%3D%22%2333691E%22%20stroke-width%3D%221.3%22%20d%3D%22M9%203.2v15.4M15%205.4v15.4%22%2F%3E%3Cpath%20fill%3D%22none%22%20stroke%3D%22%2333691E%22%20stroke-width%3D%221.1%22%20d%3D%22M2.6%2011.5%209%209.6l6%201.9%206.4-1.9%22%2F%3E%3C%2Fsvg%3E")}',
		'.cbu-location-group .oo-ui-textInputWidget{flex:1 1 12em}',
		'.cbu-location-group .oo-ui-buttonWidget{min-width:2em}',
		'.cbu-rescue{display:flex;gap:.5em;flex-wrap:wrap;margin:.3em 0}',
		'.cbu-sealed{opacity:.55;pointer-events:none}',
		// Two lines, not a tall stack: the destination is one small question
		// at the top of the panel, above the fourteen field boxes.
		'.cbu-copy-onto .oo-ui-radioOptionWidget{padding:.1em 0}',
		'.cbu-local-name{font-weight:normal;font-size:.85em;opacity:.65;' +
			'margin-left:.5em}',
		'.cbu-copy-down .oo-ui-labelElement-label{margin-left:-.4em;' +
			'font-size:1.1em;line-height:1}',
		'.cbu-field-problem{color:#bf3c2c;font-size:.85em;margin:.2em 0 .4em}',
		// The text is the value; the calendar is an aid sitting beside it.
		'.cbu-tabs{margin-bottom:12px}',
		'.cbu-desc-row{margin-bottom:.4em}',
		'.cbu-desc-line{display:flex;gap:.4em;align-items:flex-start}',
		'.cbu-desc-row .cbu-desc-lang{flex:0 0 9em}',
		'.cbu-desc-row .cbu-desc-lang input{text-align:center}',
		'.cbu-desc-row .oo-ui-multilineTextInputWidget{flex:1 1 auto}',
		// A caption line, its language where the description's language box is.
		// The 8px is the margin OOUI gives that box.
		'.cbu-desc-row .cbu-cap-lang{flex:0 0 9em;margin-right:8px;text-align:center;' +
			'padding-top:.45em}',
		'.cbu-desc-row .cbu-cap-input{flex:1 1 auto;width:auto;max-width:none}',
		'.cbu-desc-row .cbu-cap-count{flex:0 0 auto;font-size:.85em;padding-top:.6em;' +
			'color:var(--color-subtle,#54595d)}',
		// A depicts line: the star, the name that links to Wikidata, what
		// Wikidata says it is, and the button that takes it off.
		'.cbu-dep-line{display:flex;align-items:center;gap:.3em;margin-bottom:.15em}',
		'.cbu-dep-line .cbu-dep-about{color:var(--color-subtle,#54595d);font-size:.9em;' +
			'flex:1 1 auto;min-width:0}',
		'.cbu-dep-suggest{align-items:center}',
		'.cbu-dep-suggest .cbu-dep-from{color:var(--color-subtle,#54595d);font-size:.9em}',
		'.cbu-date-group{display:flex;gap:.4em;align-items:flex-start}',
		'.cbu-date-group .oo-ui-textInputWidget{flex:1 1 auto;max-width:22em}',
		'.cbu-date-group .oo-ui-popupButtonWidget{flex:0 0 auto}',
		// One dark box, its bar and its record together. The border is for the
		// dark theme, where the page around it is nearly as dark as it is.
		'.cbu-log-wrap{margin:1em 0;background:#0d1117;border:1px solid #30363d;' +
			'border-radius:3px;overflow:hidden}',
		'.cbu-log-head{display:flex;align-items:center;justify-content:space-between;' +
			'gap:.5em;padding:2px 4px 2px .75em;border-bottom:1px solid #21262d}',
		'.cbu-log-title{color:#8b949e;font-size:.8em;' +
			'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
		'.cbu-log-actions{display:flex;gap:2px}',
		// Small, and still 24 px to aim at, see the buttons. OOUI places the
		// icon of a frameless button absolutely and pads the button around
		// it; here it is centred in a square instead. Marked important, as
		// OOUI's stylesheet loads after this one and these are its elements.
		'.cbu-log-actions .oo-ui-buttonWidget{margin:0!important}',
		'.cbu-log-actions .oo-ui-buttonElement-button{display:flex!important;' +
			'align-items:center;justify-content:center;width:24px;height:24px;' +
			'min-width:24px!important;min-height:24px!important;padding:0!important;' +
			'border-radius:2px}',
		'.cbu-log-actions .oo-ui-buttonElement-button:hover,' +
			'.cbu-log-actions .oo-ui-buttonElement-button:focus{' +
			'background:rgba(255,255,255,.12)!important}',
		// OOUI icons are black, and this bar is dark whatever the theme, so
		// they are turned white here as the dark theme turns them everywhere.
		'.cbu-log-actions .oo-ui-iconElement-icon{position:static!important;' +
			'width:16px!important;height:16px!important;min-width:16px!important;' +
			'min-height:16px!important;background-size:16px 16px!important;' +
			'filter:invert(1)!important;opacity:.7}',
		'.cbu-log-actions .oo-ui-buttonElement-button:hover .oo-ui-iconElement-icon,' +
			'.cbu-log-actions .oo-ui-buttonElement-button:focus .oo-ui-iconElement-icon' +
			'{opacity:1}',
		// Neither Codex nor OOUI has a broom. Drawn for this on the 20 px grid
		// of their icons, black like theirs, so it takes the same treatment.
		'.cbu-workspace .oo-ui-icon-cbuBroom{background-image:url(' +
			'"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2020%2020%22%3E%3Cg%20transform%3D%22rotate(45%2010%2010)%22%3E%3Crect%20x%3D%228.9%22%20y%3D%22-1.7%22%20width%3D%222.2%22%20height%3D%229.6%22%20rx%3D%221.1%22%2F%3E%3Crect%20x%3D%226.2%22%20y%3D%228.5%22%20width%3D%227.6%22%20height%3D%222.3%22%20rx%3D%22.6%22%2F%3E%3Cpath%20d%3D%22M6%2011.6h2.3l-.45%206.5H4.5zm3%200h2v6.5H9zm2.7%200H14l1.5%206.5h-3.35z%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E")}',
		'.cbu-folders{margin:0;display:flex;flex-wrap:wrap;align-items:center;' +
			'gap:.4em;font-size:.9em;justify-content:center}',
		'.cbu-folders-label{color:#54595d}',
		'.cbu-folder-chip{display:inline-flex;align-items:center;gap:.2em;' +
			'padding:.1em .2em .1em .6em;border:1px solid var(--border-color-base,#c8ccd1);' +
			'border-radius:2px;background:var(--background-color-neutral,#f8f9fa)}',
		// The skin gives a <pre> a border and a margin of its own, and the box
		// around this one already has both.
		'.cbu-log{background:#0d1117;color:#c9d1d9;font-size:.8em;padding:.6em;' +
			'max-height:22em;overflow:auto;white-space:pre;' +
			'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
			'line-height:1.45;margin:0;border:0;border-radius:0}',
		'.cbu-log-t{color:#484f58}',
		'.cbu-log-since{color:#6e7681}',
		'.cbu-log-file{color:#79c0ff}',
		'.cbu-log-ok{color:#3fb950}',
		'.cbu-log-bad{color:#ff7b72;font-weight:bold}',
		'.cbu-log-warn{color:#d29922}',
		'.cbu-log-info{color:#d2a8ff}',
		'.cbu-log-plain{color:#c9d1d9}',
		'.cbu-log-k{color:#6e7681}',
		'.cbu-log-v{color:#a5d6ff}',
		// The line that is still happening, so the eye goes to it.
		'.cbu-log-live{color:#3fb950;background:#161b22;display:block}',
		// An explicit theme choice beats both the wiki and the desktop. The
		// surfaces below are the ones a browser check found still white when
		// only the rows were painted: the page itself, every input, every
		// textarea and the menus, which are rendered outside our container.
		// Dark surfaces.
		//
		// Built rather than written out, for two reasons learnt the hard way.
		// OOUI's own stylesheet loads AFTER anything mw.util.addCSS inserts, so
		// a rule of equal weight loses on order alone, every declaration here
		// is therefore marked important and the selector is anchored on <html>.
		// And OOUI icons are black SVG backgrounds, invisible on a dark surface,
		// so they are inverted rather than recoloured, which no rule can do.

		darkRules( [
			[ 'body,#content,#mw-content-text,.mw-body,#mw-panel,#mw-head',
				'background:#101418;color:#eaecf0' ],
			[ '#firstHeading,h1,h2,h3',
				'color:#eaecf0;border-bottom-color:#54595d' ],
			[ 'a,a:visited,#mw-panel a,.cbu-about a',
				'color:#88aaff' ],
			[ '.cbu-sticky',
				'background:#101418;border-bottom-color:#54595d;color:#eaecf0' ],
			[ '.cbu-row',
				'background:#1b1f23;color:#eaecf0;border-color:#54595d' ],
			[ '.cbu-row:hover',
				'background:#22262b' ],
			[ '.cbu-list-head',
				'border-bottom-color:#54595d;color:#c8ccd1' ],
			[ '.cbu-state',
				'background:#2c3136;color:#c8ccd1' ],
			[ '.cbu-notes',
				'color:#f0a13c' ],
			[ '.cbu-row.cbu-flagged',
				'background:#2d2210;border-left-color:#f0a13c' ],
			[ '.cbu-summary,.cbu-nearby-head,.cbu-nearby-dist',
				'color:#c8ccd1' ],
			[ 'input,textarea,select,.oo-ui-textInputWidget input,' +
				'.oo-ui-textInputWidget textarea,.cbu-preview,' +
				'.oo-ui-tagMultiselectWidget-handle,' +
				'.mw-widgets-categoryMultiselectWidget .oo-ui-tagMultiselectWidget-handle',
				'background:#1b1f23;color:#eaecf0;border-color:#54595d' ],
			[ 'input::placeholder,textarea::placeholder',
				'color:#9aa0a6' ],
			[ '.oo-ui-labelElement-label,.oo-ui-fieldLayout-header,label,' +
				'.oo-ui-fieldLayout .oo-ui-labelElement-label,' +
				'.oo-ui-tagItemWidget .oo-ui-labelElement-label',
				'color:#eaecf0' ],
			[ '.oo-ui-dropdownWidget-handle,.oo-ui-dropdownInputWidget,' +
				'.oo-ui-menuSelectWidget,.oo-ui-popupWidget-body,' +
				'.oo-ui-popupWidget-popup,.oo-ui-tagItemWidget',
				'background:#1b1f23;color:#eaecf0;border-color:#54595d' ],
			[ '.oo-ui-menuOptionWidget',
				'color:#eaecf0' ],
			[ '.oo-ui-menuOptionWidget.oo-ui-optionWidget-highlighted',
				'background:#2c3136;color:#fff' ],
			[ '.oo-ui-buttonElement-framed>.oo-ui-buttonElement-button',
				'background:#27292d;color:#eaecf0;border-color:#54595d' ],
			[ '.oo-ui-buttonElement-frameless>.oo-ui-buttonElement-button',
				'color:#88aaff' ],
			[ '.oo-ui-flaggedElement-primary.oo-ui-flaggedElement-progressive>' +
				'.oo-ui-buttonElement-button',
				'background:#36c;color:#fff;border-color:#36c' ],
			[ '.oo-ui-flaggedElement-destructive>.oo-ui-buttonElement-button',
				'color:#ff8a80' ],
			// The states OOUI draws with colours of its own, which the rules
			// above outweigh. Found 2026-10-23. In the dark theme a button
			// that was disabled, pressed in or chosen looked like any other,
			// so the problem filter gave no sign of being on, a Publish that
			// could do nothing looked ready, and a row did not show which of
			// its tabs was open. More specific than the rules above, so they
			// win at the same weight.
			[ '.oo-ui-buttonElement-framed.oo-ui-buttonElement-active>' +
				'.oo-ui-buttonElement-button',
				'background:#2a4b8d;color:#fff;border-color:#36c' ],
			[ '.oo-ui-buttonElement-framed.oo-ui-buttonElement-pressed>' +
				'.oo-ui-buttonElement-button',
				'background:#202326' ],
			[ '.oo-ui-buttonElement-framed.oo-ui-widget-disabled>' +
				'.oo-ui-buttonElement-button,' +
				'.oo-ui-flaggedElement-primary.oo-ui-flaggedElement-progressive.' +
				'oo-ui-widget-disabled>.oo-ui-buttonElement-button',
				'background:#1b1f23;color:#72777d;border-color:#3c4043' ],
			[ '.oo-ui-buttonElement-frameless.oo-ui-widget-disabled>' +
				'.oo-ui-buttonElement-button',
				'color:#72777d' ],
			[ '.oo-ui-selectFileInputWidget-dropTarget,.oo-ui-selectFileInputWidget-info',
				'background:#1b1f23;border-color:#54595d;color:#c8ccd1' ],
			[ '.cbu-top', 'border-color:#54595d' ],
			[ '.cbu-intro', 'background:#1b1f23;color:#eaecf0' ],
			[ '.cbu-copy-panel,.cbu-sessions',
				'background:#1b1f23;border-color:#54595d' ],
			[ '.cbu-panel-head', 'border-bottom-color:#54595d' ],
			[ '.cbu-row.cbu-drop-onto', 'background:#1b2733' ],
			[ '.cbu-manager .cbu-nearby-item', 'border-bottom-color:#3c4043' ],
			[ '.cbu-preset-chip,.cbu-cat-chip', 'background:#27292d;' +
				'border-color:#54595d;color:#eaecf0' ],
			[ '.cbu-folders-label', 'color:#a2a9b1' ],
			[ '.oo-ui-messageWidget',
				'background:#1b1f23;border-color:#54595d;color:#eaecf0' ],
			[ '.oo-ui-fieldsetLayout,.cbu-settings-head',
				'border-color:#54595d' ],
			[ '.oo-ui-iconElement-icon,.oo-ui-indicatorElement-indicator',
				'filter:invert(1) hue-rotate(180deg)' ]
		] ),
		'.cbu-light body,.cbu-light #content{background:#fff;color:#202122}',
		'.cbu-light .cbu-sticky{background:#fff;border-bottom-color:#c8ccd1}',
		'.cbu-light .cbu-row{background:#fff;color:#202122}',
		// A check that says "see the rows" has to make the rows findable.
		'.cbu-row.cbu-flagged{border-left:4px solid #b45900;background:#fef6e7}',
		'.skin-theme-clientpref-night .cbu-row.cbu-flagged{background:#2d2210}',
		'.cbu-row.cbu-just-focused{outline:2px solid #3366cc;outline-offset:2px}',
		'.cbu-row.cbu-uploading,.cbu-row.cbu-publishing{border-color:#3366cc}',
		'.cbu-summary{margin:.5em 0;color:var(--color-subtle,#54595d)}',
		'.cbu-thumb{max-height:44px;max-width:64px;margin-right:.5em;border-radius:2px;' +
			'vertical-align:middle;object-fit:cover}',
		// These panels open in the middle of the queue screen, so they need an
		// edge: with no border and no background the preset manager ran
		// straight into the file list and the upload panel above it, and
		// nothing said where one ended and the next began.
		'.cbu-copy-panel,.cbu-sessions{margin:1em 0;max-width:44em;' +
			'border:1px solid var(--border-color-base,#c8ccd1);' +
			'border-left:4px solid #36c;border-radius:2px;padding:1em 1.2em;' +
			'background:var(--background-color-neutral-subtle,#fdfdfd);' +
			'box-shadow:0 1px 4px rgba(0,0,0,.08)}',
		'.cbu-panel-head{display:flex;align-items:center;justify-content:' +
			'space-between;gap:1em;margin-bottom:.6em;padding-bottom:.5em;' +
			'border-bottom:1px solid var(--border-color-base,#c8ccd1)}',
		'.cbu-panel-title{font-weight:bold}',
		// The close button sits in the corner of the bar, out of the reading
		// path, and the room for it is made by the bar rather than taken from
		// the sentence. Absolute, because whether the widget itself lays its
		// children out in a row is OOUI's business and changes between
		// versions.
		// Both selectors name the OOUI class as well as ours, which is two
		// classes against one: OOUI's stylesheet loads after this one, so a
		// rule of equal weight would lose on order alone, and both of these
		// are on elements OOUI also styles.
		'.oo-ui-messageWidget.cbu-notice{position:relative;padding-right:2.4em}',
		'.oo-ui-buttonWidget.cbu-notice-close{position:absolute;top:.2em;' +
			'right:.2em}',
		'.cbu-preset-default{background:#36c;color:#fff;border-radius:2px;' +
			'padding:.1em .5em;font-size:.85em}',
		'.cbu-settings-body .cbu-panel-head{display:none}',
		// The name of a preset or a licence is never narrower than its
		// longest word. Seen 2026-11-06 in a screenshot of Settings: with
		// minmax(0,1fr) the fields beside it took the room, and a name of one
		// word, "Default", was drawn over them. The fields give way instead,
		// cut with an ellipsis by the rule below.
		'.cbu-manager .cbu-nearby-item{display:grid;align-items:center;' +
			'grid-template-columns:minmax(min-content,1fr) minmax(0,auto) auto auto auto;' +
			'gap:.2em .6em;padding:.35em 0;' +
			'border-bottom:1px solid var(--border-color-subtle,#eaecf0)}',
		'.cbu-manager .cbu-nearby-item>*{min-width:0}',
		// One line for the cells of a row, the code of a licence and the
		// fields of a preset, so a long one cannot widen the card. Only those.
		// Found 2026-10-23. Written for every sentence of that class in the
		// panel, it cut the help of the presets bar and of the Settings cards
		// to one line, "Reload the page to try again" included.
		'.cbu-manager .cbu-nearby-item>.cbu-nearby-dist{overflow:hidden;' +
			'text-overflow:ellipsis;white-space:nowrap}',
		'.cbu-manager .cbu-copy-actions{margin-top:.8em}',
		// Seven licences must not make one card five times the height of the
		// next: the list scrolls inside its own card instead.
		'.cbu-settings-body .cbu-manager{max-height:24em;overflow-y:auto}',
		// A row of presets to pick up, not a list to administer.
		'.cbu-preset-bar{display:flex;flex-wrap:wrap;gap:.5em;margin:.2em 0 .8em}',
		'.cbu-preset-chip{display:inline-flex;align-items:center;gap:.4em;' +
			'cursor:grab;font:inherit;padding:.35em .8em;border-radius:2px;' +
			'border:1px solid var(--border-color-base,#c8ccd1);' +
			'background:var(--background-color-interactive-subtle,#f8f9fa);' +
			'color:inherit}',
		'.cbu-preset-chip:hover{background:var(--background-color-interactive,#eaecf0)}',
		'.cbu-preset-chip:active{cursor:grabbing}',
		// The row being aimed at has to look like a target while the preset is
		// over it, or a drop is a guess.
		'.cbu-row.cbu-drop-onto{outline:2px solid #36c;outline-offset:-2px;' +
			'background:#eaf3ff}',
		'.cbu-copy-actions{margin-top:.5em}',
		// Above the field boxes, so the way to clear them is met before the
		// fourteen of them rather than after.
		'.cbu-tick-row{display:flex;align-items:center;gap:.4em;margin:.4em 0 .2em}',
		// The reuse strip under Categories. Quieter and smaller than a preset
		// chip: these are shortcuts beside a field, not objects to pick up.
		'.cbu-cats-used{display:flex;flex-wrap:wrap;gap:.3em;margin:.3em 0 0}',
		// A shared problem named rather than explained. Quieter than the full
		// sentence it stands for, and still a word rather than a colour, which
		// is what WCAG 1.4.1 asks of anything carrying meaning.
		'.cbu-notes.cbu-note-short{font-style:italic;opacity:.85}',
		'.cbu-cat-chip{font:inherit;font-size:.85em;padding:.15em .6em;' +
			'border-radius:2px;cursor:pointer;' +
			'border:1px solid var(--border-color-base,#c8ccd1);' +
			'background:var(--background-color-interactive-subtle,#f8f9fa);' +
			'color:inherit}',
		'.cbu-cat-chip:hover:enabled{background:var(--background-color-interactive,#eaecf0)}',
		'.cbu-cat-chip:disabled{opacity:.45;cursor:default}',
		'.cbu-tick-label{color:var(--color-subtle,#54595d);font-size:.9em}',
		'.cbu-preview{background:var(--background-color-neutral-subtle,#f8f9fa);' +
			'border:1px solid var(--border-color-base,#c8ccd1);padding:.6em;' +
			'font-size:.85em;overflow-x:auto}',
		'.cbu-state{display:inline-block;font-size:.8em;text-transform:uppercase;' +
			'letter-spacing:.03em;color:var(--color-subtle,#54595d);' +
			'background:var(--background-color-interactive-subtle,#eaecf0);border-radius:2px;' +
			'padding:.1em .5em;white-space:nowrap}',
		'.cbu-row.cbu-error .cbu-state{background:var(--background-color-error-subtle,#fee7e6);' +
			'color:var(--color-error,#bf3c2c)}',
		'.cbu-row.cbu-done .cbu-state{background:var(--background-color-success-subtle,#d5fdf4);' +
			'color:#096450}',
		'.cbu-notes{color:#b45900;font-weight:700;font-size:.9em;margin:.2em 0 0 3.6em}',
		'.cbu-sessions{margin:.4em 0 .8em;max-width:44em}',
		// The list header, on the same grid as a row.
		'.cbu-list-head{display:flex;align-items:center;gap:.5em;padding:.3em .6em;' +
			'border-bottom:1px solid var(--border-color-base,#c8ccd1);' +
			'margin-bottom:.4em;color:var(--color-subtle,#54595d)}',
		// Settings: its own place, with sections that read as sections.
		'.cbu-settings{max-width:none;margin:0 0 1.5em}',
		// The way back is an arrow on the left, where a way back belongs, and it
		// is the thing you can press. The arrow drawn before the heading was
		// decoration, and the button that worked sat at the far right.
		'.cbu-settings-head{border-bottom:1px solid var(--border-color-base,#c8ccd1);' +
			'padding-bottom:.6em;margin-bottom:1.2em;display:flex;gap:.4em;' +
			'align-items:center}',
		'.cbu-back{flex:0 0 auto;margin-left:-.4em}',
		'.cbu-settings-head h2{margin:0;border:0;font-size:1.4em}',



		// The sections are cards that flow into as many columns as fit. A
		// settings page wants a readable column, not a stretched one, so the
		// width is spent on putting the groups SIDE BY SIDE rather than on
		// making any single field wider.
		'.cbu-settings-body{display:grid;gap:1.5em 2.5em;align-items:start;' +
			'grid-template-columns:repeat(auto-fit,minmax(26em,32em))}',
		'.cbu-settings-body .oo-ui-fieldsetLayout{max-width:none;margin:0;' +
			'border:1px solid var(--border-color-base,#c8ccd1);border-radius:2px;' +
			'padding:1em 1.2em 1.2em}',
		'.cbu-settings .oo-ui-fieldsetLayout-header{font-weight:700;font-size:1.05em;' +
			'margin-bottom:.6em}',
		'.cbu-settings .oo-ui-fieldLayout{display:block;margin:0 0 14px 0}',
		'.cbu-settings .oo-ui-fieldLayout .oo-ui-inputWidget{width:100%}',
		// Only the four display switches; the radio inside "Theme" has its own
		// field layouts and a width rule aimed at it tore the labels off.
		'.cbu-settings .cbu-opt{margin:0 0 .3em}',
		'.cbu-settings .cbu-opt .oo-ui-inputWidget{width:auto}',
		'.cbu-settings .oo-ui-radioSelectInputWidget .oo-ui-fieldLayout{' +
			'display:block;width:auto;margin:0 0 .2em}',
		'.cbu-settings .oo-ui-radioSelectInputWidget .oo-ui-inputWidget{width:auto}',
		'.cbu-toolbar{margin:.4em 0;display:flex;align-items:center;gap:.4em}',
		'.cbu-toolbar-gap{flex:1 1 auto}',
		'.cbu-group{margin-left:1.5em}',
		'.cbu-nearby{margin:.4em 0 .8em;max-width:44em}',
		'.cbu-nearby-head{color:var(--color-subtle,#54595d);margin-bottom:.3em}',
		'.cbu-nearby-item{margin:.2em 0}',
		'.cbu-nearby-dist{color:#72777d;font-size:.9em}',
		'.cbu-about{margin:1em 0 .3em;font-size:.85em;color:var(--color-subtle,#54595d)}',
		'.cbu-uw-entry{margin:.6em 0 1em;text-align:center}',
		'.cbu-uw-hint{color:var(--color-subtle,#54595d);font-size:.9em;margin-top:.3em}',
		// One column, and each field only as wide as its answer.
		//
		// The multi-column grid that used to be here was written to fill the
		// dialog width, and the evidence is against it: "Present fields in a
		// single column layout" is NN/g's third recommendation, because columns
		// break the vertical rhythm and fields get skipped, and Baymard's
		// exception covers two or three inputs that are parts of ONE value, not
		// a description beside a category. Baymard also asks that a field's
		// width estimate the length of its answer, so a date is not as wide as
		// a description. The width of the dialog is for the LIST, not for
		// stretching a form across it.
		'.cbu-fields .oo-ui-fieldLayout{display:block;margin:0 0 12px 0}',
		'.cbu-fields{margin-bottom:20px}',
		// The help icon of a field beside its label, where it is looked for.
		// OOUI floats it to the right edge of the field, which here is the edge
		// of a column the boxes stop well short of, so it sat out on its own
		// and was not seen, reported on 1 November 2026. Compact, so the label
		// line keeps its height. Inside the workspace only.
		'.cbu-workspace .oo-ui-fieldLayout-align-top > .oo-ui-fieldLayout-body > ' +
			'.oo-ui-fieldLayout-header{display:flex;align-items:center}',
		'.cbu-workspace .oo-ui-fieldLayout-align-top > .oo-ui-fieldLayout-body > ' +
			'.oo-ui-fieldLayout-header > .oo-ui-fieldLayout-help{float:none;order:1;' +
			'margin:0 0 0 .15em}',
		'.cbu-workspace .oo-ui-fieldLayout-align-top > .oo-ui-fieldLayout-body > ' +
			'.oo-ui-fieldLayout-header > .oo-ui-fieldLayout-help > .oo-ui-buttonElement-button{' +
			'min-width:20px;min-height:20px;height:20px;padding:0 0 0 20px}',
		'.cbu-workspace .oo-ui-fieldLayout-align-top > .oo-ui-fieldLayout-body > ' +
			'.oo-ui-fieldLayout-header > .oo-ui-fieldLayout-help > .oo-ui-buttonElement-button > ' +
			'.oo-ui-iconElement-icon{left:0}',
		// Fields fill the column they are in, with a ceiling per kind so a date
		// is not as wide as a description. Fixed widths left a ragged right
		// edge and wasted whatever the column had spare.
		'.cbu-fields .oo-ui-fieldLayout .oo-ui-inputWidget{width:100%;max-width:40em}',
		'.cbu-fields .cbu-narrow .oo-ui-inputWidget{max-width:14em}',
		'.cbu-fields .cbu-wide .oo-ui-inputWidget{max-width:100%}',
		'.cbu-row-tools{margin:0 0 12px}',
		'.cbu-list .oo-ui-fieldsetLayout{max-width:none}',
		'.cbu-copy-panel .oo-ui-fieldLayout{display:block;margin:0 0 16px 0}',
		'.cbu-copy-panel .oo-ui-inputWidget{max-width:34em}',
		// Two columns, by the width there is rather than by a breakpoint.
		// auto-fit drops to one column on its own when the panel is narrow,
		// which is what a phone gets.
		//
		// The floor is a length OR 45%, whichever is larger, and that second
		// half is what holds it to two. With a plain 18em floor the count
		// followed the panel width, so the only thing stopping a third column
		// was the 44em cap on the panel: measured in Chrome, raising that cap
		// to 80em gave four columns, which chops a list of fourteen into
		// pieces of four and three. At 45% a third column cannot fit at any
		// width at all.
		'.cbu-two-col > .oo-ui-fieldsetLayout-group{display:grid;' +
			'grid-template-columns:repeat(auto-fit,minmax(max(18em,45%),1fr));' +
			'column-gap:1.8em;align-items:start}',
		// The ones that are a sentence, a paragraph or a bag of category
		// names, rather than one short answer.
		'.cbu-two-col > .oo-ui-fieldsetLayout-group > .cbu-span{grid-column:1/-1}',
		// A grid item is a block, so a field that measured itself against the
		// old full width would otherwise overflow its column.
		'.cbu-two-col .oo-ui-fieldLayout .oo-ui-inputWidget{max-width:100%}',
		// Pinned, so a long batch keeps its controls and its count in view.
		//
		// The background follows the PAGE, not the operating system. Keying this
		// off prefers-color-scheme painted a near-black bar across a white
		// Commons page for anyone whose desktop is dark, which is most people
		// in the evening. MediaWiki's own night mode is a class on <html>, and
		// the Codex token resolves with it; the literal is only the fallback for
		// a wiki that ships neither.
		// Bounded, because everything in the pinned bar covers the list while
		// you scroll. Past this it scrolls inside itself instead of growing.
		'.cbu-sticky-panels{max-height:42vh;overflow:auto}',
		'.cbu-sticky-panels .cbu-copy-panel{margin:.6em 0 .2em}',
		'.cbu-sticky{position:sticky;top:0;z-index:2;' +
			'background:var(--background-color-base,#fff);' +
			'border-bottom:1px solid var(--border-color-base,#c8ccd1);' +
			'padding:8px 0;margin-bottom:8px}',
		'.skin-theme-clientpref-night .cbu-sticky{background:#101418;' +
			'border-bottom-color:#54595d}',
		// The one element that should be wide is the generated wikitext, and it
		// was the narrowest thing on screen.
		'.cbu-preview{white-space:pre;max-width:64em}',
		// Once files are loaded, the drop target is a header, not a landing pad.
		// It has to be height, not min-height: OOUI fixes the empty drop target
		// at 8.815em, so a min-height never collapsed it and the panel kept
		// three lines of dead space above every batch.
		'.cbu-has-files .cbu-top .oo-ui-selectFileInputWidget-dropTarget' +
			'{height:auto;padding:0}',
		'.cbu-has-files .cbu-top .oo-ui-selectFileInputWidget-selectButton' +
			'{margin:0}',
		// Choosing files and choosing folders are the same decision, so they are
		// one panel. Sitting the folder button OUTSIDE the box the drop target
		// draws made it look like a stray control that belonged to something
		// else, so the box loses its own border and the panel wears it.
		'.cbu-top{display:flex;flex-direction:column;gap:.5em;' +
			'border:1px dashed var(--border-color-base,#c8ccd1);border-radius:2px;' +
			'padding:.9em;margin-bottom:.8em}',
		'.cbu-top .oo-ui-selectFileInputWidget{max-width:none;width:100%}',
		'.cbu-top .oo-ui-selectFileInputWidget-dropTarget{border:0;' +
			'background:transparent;height:auto;padding:0}',
		// OOUI centres the button inside an empty drop target. Left-aligning
		// the folder controls under it is what made them look like a stray
		// control belonging to something else, so the whole panel is centred
		// on the same axis instead.
		'.cbu-top .oo-ui-selectFileInputWidget-selectButton{margin:1.2em 0 .6em}',
		// The introduction is for an empty screen. The moment there are files
		// the panel carries cbu-has-files and this is in the way of the work.
		'.cbu-intro{max-width:52em;margin:0 0 1.2em;padding:.9em 1.1em;' +
			'border-left:4px solid #36c;border-radius:2px;' +
			'background:var(--background-color-neutral-subtle,#f8f9fa)}',
		'.cbu-has-files .cbu-intro{display:none}',
		'.cbu-intro-title{font-weight:bold;margin-bottom:.4em}',
		'.cbu-intro-list{margin:0;padding-left:1.2em;line-height:1.5}',
		'.cbu-intro-list li{margin:.25em 0}',
		'.cbu-intro-again{margin-top:.6em;font-size:.9em;color:#54595d}',
		'.cbu-top-more{display:flex;gap:1em;align-items:center;flex-wrap:wrap;' +
			'justify-content:center}',
		// An empty list has no line under the toolbar: summaryText() says
		// nothing then, and the box above says what to do.
		'.cbu-workspace:not(.cbu-has-files) .cbu-summary{display:none}',
		// With files in the list this is no longer a landing pad, so it gives
		// the room back to the list.
		'.cbu-has-files .cbu-top{padding:.5em .9em}',
		// The close button of a notice, see equipNotices(). Floated into the
		// top corner rather than placed there, so it changes nothing about how
		// MediaWiki positions and animates the notice itself, and in the
		// notice's own colour, which follows the wiki's dark mode. Only inside
		// a notice, so the rule can never reach a button of the workspace.
		'.mw-notification>.cbu-toast-close{float:right;margin:-.35em -1em 0 .5em;' +
			'padding:0 .3em;border:0;background:none;color:inherit;font:inherit;' +
			'font-size:1.3em;line-height:1;opacity:.55;cursor:pointer}',
		'.mw-notification>.cbu-toast-close:hover,' +
			'.mw-notification>.cbu-toast-close:focus{opacity:1}'
	].join( '\n' );

	var started = false;

	function init() {
		if ( started ) {
			return;                          // the failure path may call it too
		}
		started = true;
		var user = mw.config.get( 'wgUserName' );
		defaults.author = '[[User:' + user + '|' + user + ']]';
		defaults.lang = uiLanguage();
		api = new mw.Api( {
			// If the session silently rotates to another user (or to anon),
			// fail loudly instead of publishing under the wrong name.
			parameters: { assert: 'user', assertuser: mw.config.get( 'wgUserName' ) }
		} );
		mw.util.addCSS( CSS );

		// The queue is another tab's, see takeQueue(). Said where the workspace
		// would be, with what to do about it, and no part of the workspace is
		// built here.
		if ( onWorkspacePage() && queueElsewhere ) {
			$( '#firstHeading' ).text( 'Batch upload' );
			$( '#mw-content-text' ).empty().append( $( '<p>' ).text(
				'Batch upload is already open in another tab of this browser, and ' +
				'only one tab at a time can run the queue. Carry on in that tab, ' +
				'or close it and reload this page to work here instead. Nothing ' +
				'has been lost.' ) );
		}
		if ( onWorkspacePage() && !queueElsewhere ) {
			settleDefaultLanguage();
			$( '#firstHeading' ).text( 'Batch upload' );
			if ( storageError ) {
				$( '#mw-content-text' ).empty().append( $( '<p>' ).text(
					'The queue could not be opened: ' + storageError + '. ' +
					'This normally means another tab has an older version of ' +
					'Batch upload open. Close the other tabs and reload this ' +
					'page, nothing has been lost.' ) );
				return;
			}
			$( '#mw-content-text' ).text( 'Loading the workspace…' );

			var settled = false;

			function startWorkspace() {
				mw.loader.using( UI_MODULES ).then( function ( require ) {
					settled = true;
					try {
						jpegmeta = require( 'mediawiki.libs.jpegmeta' );
					} catch ( e ) {
						jpegmeta = null;
					}
					// The files taken out of storage before the reader loaded
					// were passed over, unread. See applyExif().
					if ( jpegmeta ) {
						ensureExif();
					}
					mountWorkspace();
				}, function ( error ) {
					settled = true;
					$( '#mw-content-text' ).text(
						'The workspace could not load its interface modules. ' +
						( error && error.message ? error.message : '' ) );
				} );
			}

			startWorkspace();

			// A tab that is not being rendered never runs requestAnimationFrame,
			// and MediaWiki flushes its stylesheets from inside one. Every
			// .styles and .icons module therefore stays in 'executing' and
			// mw.loader.using() never resolves, measured: 25 modules stuck, all
			// of them CSS. Opening this page in a background tab, which the
			// toolbox link invites with a middle click, would hang for ever on
			// "Loading the workspace…". So say what is happening, and start
			// again the moment the tab is looked at.
			// The retry is registered NOW, not inside the timeout below: Chrome
			// does not merely throttle a hidden tab, it FREEZES it, and a frozen
			// tab runs no timers at all, so a listener armed inside setTimeout
			// would never exist. visibilitychange still fires on waking.
			$( document ).on( 'visibilitychange.cbu', function () {
				if ( settled || document.hidden ) {
					return;
				}
				$( document ).off( 'visibilitychange.cbu' );
				$( '#mw-content-text' ).text( 'Loading the workspace…' );
				startWorkspace();
			} );

			setTimeout( function () {
				if ( settled ) {
					return;
				}
				$( '#mw-content-text' ).empty().append( $( '<p>' ).text(
					document.hidden ?
						'Waiting for this tab to be brought to the front: a ' +
						'background tab cannot finish loading the interface.' :
						'Still loading the interface…'
				) );
			}, 8000 );
		}

		// Only where the queue actually runs. On any other page there is
		// nothing in flight to lose, and the browser's "Leave site?" box is
		// then pure obstruction.
		if ( onWorkspacePage() ) {
			window.addEventListener( 'beforeunload', function ( e ) {
				// And while captions are being saved, which a closed page
				// leaves for a button on each row.
				if ( jobs.some( function ( j ) {
					return j.state === STATES.UPLOADING || j.state === STATES.PUBLISHING ||
						structuredWriting( j );
				} ) ) {
					e.preventDefault();
					e.returnValue = '';
				}
			} );
		}

		// Sit next to "Upload file" in the toolbox. This is an upload tool, so
		// it belongs where someone already goes to upload.
		// A real link to a real address. Middle-click it, bookmark it, reload
		// into it after a crash. That is the point of moving off the modal.
		// Wherever "Upload file" actually is, which is NOT the toolbox here.
		// This anchored on #t-upload, the toolbox entry MediaWiki ships by
		// default, and Commons does not use it: its sidebar puts
		// upload-url|uploadbtn in the "participate" block, so the link is
		// #n-uploadbtn inside #p-participate and #t-upload does not exist at
		// all. The link was therefore appended to the end of the Tools box,
		// nowhere near the thing it was meant to sit beside, which is what he
		// noticed on 2026-09-20.
		//
		// The box is found from the link rather than named, so this keeps
		// working if Commons moves the entry again, if another wiki puts it
		// somewhere else, or in a skin that arranges the sidebar differently.
		function portletOf( node ) {
			var at = node;
			while ( at && at !== document.body ) {
				if ( at.id && at.id.indexOf( 'p-' ) === 0 ) {
					return at.id;
				}
				at = at.parentNode;
			}
			return null;
		}
		var uploadLink = document.getElementById( 'n-uploadbtn' ) ||
				document.getElementById( 't-upload' ),
			where = ( uploadLink && portletOf( uploadLink ) ) || 'p-tb';
		// As a gadget the link is put there by the loader, which runs on every
		// page, and this file is loaded only where it is needed. See
		// commons-batch-uploader-loader.js, which puts it in the same place.
		if ( !document.getElementById( 't-cbu' ) ) {
			mw.util.addPortletLink(
				where, workspaceUrl(), 'Batch upload', 't-cbu',
				'Describe a batch of files first, upload them in the background',
				null, uploadLink ? uploadLink.nextElementSibling : null
			);
		}

		// And offer the handoff exactly where the waiting happens. Directly under
		// UploadWizard's own "Select media files to share" button.
		if ( mw.config.get( 'wgCanonicalSpecialPageName' ) === 'UploadWizard' ) {
			attachToUploadWizard();
		}
	}

	/**
	 * Put the entry point directly under UploadWizard's own "Select media files
	 * to share" button.
	 *
	 * UploadWizard builds that selector asynchronously and can take a very long
	 * time to get there, on 2026-08-13 it did not finish at all in one browser,
	 * even with ?safemode=1, sitting on its spinner with ext.uploadWizard stuck
	 * in state 'loaded'. So this watches the DOM rather than polling on a
	 * deadline: whenever the anchor shows up, the button follows it.
	 */
	function attachToUploadWizard() {
		function attach() {
			// .mwe-upwiz-add-files-0 wraps the SelectFileInputWidget whose
			// button reads "Select media files to share".
			var anchor = document.querySelector( '.mwe-upwiz-add-files-0' ) ||
				document.querySelector( '[class^="mwe-upwiz-add-files-"]' );
			if ( !anchor || document.querySelector( '.cbu-uw-entry' ) ) {
				return !!anchor;
			}
			var button = new OO.ui.ButtonWidget( {
				label: 'Batch upload, describe first, upload in the background',
				icon: 'upload',
				href: workspaceUrl()
			} );
			$( anchor ).after(
				$( '<div>' ).addClass( 'cbu-uw-entry' ).append(
					button.$element,
					$( '<div>' ).addClass( 'cbu-uw-hint' ).text(
						'For large batches: pick the files, write the metadata right ' +
						'away, and let the uploads run in the background.'
					)
				)
			);
			return true;
		}

		if ( attach() ) {
			return;
		}
		var observer = new MutationObserver( function () {
			if ( attach() ) {
				observer.disconnect();
			}
		} );
		observer.observe( document.body, { childList: true, subtree: true } );
	}

	/**
	 * Become the one tab that runs the queue, unless another tab already does.
	 *
	 * Found 2026-10-23. Nothing stopped the workspace being opened twice, from
	 * the toolbox link, a bookmark or a restored session. The second tab's
	 * start-up pass took the files the first was sending for what a crash
	 * leaves behind and put them back to waiting. Both tabs then sent the same
	 * files, each carrying on into the other's half sent session, and each
	 * wrote its own copy of every record over the other's, so what was typed
	 * in one tab was lost and files published or removed there came back
	 * after a reload.
	 *
	 * A Web Lock belongs to the page that took it and goes with that page,
	 * whether it is closed, reloaded or crashes, so it is never left behind to
	 * keep the user out of their own queue. Only the workspace asks for it,
	 * so it never stands in the way of the database being upgraded from
	 * another page. A browser without Web Locks goes on as before.
	 *
	 * @return {Promise<boolean>} whether this tab runs the queue
	 */
	function takeQueue() {
		if ( !onWorkspacePage() ) {
			return Promise.resolve( false );
		}
		if ( !navigator.locks || typeof navigator.locks.request !== 'function' ) {
			return Promise.resolve( true );
		}
		return new Promise( function ( resolve ) {
			var asked = navigator.locks.request( 'commons-batch-uploader-queue',
				{ ifAvailable: true }, function ( lock ) {
					queueElsewhere = !lock;
					resolve( !!lock );
					// Held for as long as this page is open, by a promise that
					// never settles.
					return lock ? new Promise( function () {} ) : null;
				} );
			asked.then( null, function () {
				resolve( true );
			} );
		} ).then( null, function () {
			// A browser that has the API and refuses the request all the same
			// is taken as one without it.
			return true;
		} );
	}

	/**
	 * Ask Commons whether the publishes that were out when the page went away
	 * landed, and put each of those files where the answer says.
	 *
	 * Found 2026-10-23. The start-up pass put a file it found publishing back
	 * to waiting without asking, though MediaWiki finishes a publish it has
	 * received. The name check then found the photograph that publish had put
	 * on Commons, the row called the name taken by a file of the user's own,
	 * and "Publish anyway" sent the same photograph again as a new version of
	 * itself. That check also writes over the version alreadyPublished() tells
	 * this file's own publish apart by, so these files are asked about first
	 * and are left out of it until they have been answered.
	 *
	 * Every file whose publish nobody has the answer to, not only the ones
	 * found PUBLISHING. Found 2026-10-24. A publish whose answer was lost, and
	 * whose check got no answer either, puts its file back to wait with
	 * publishBegan still on it, and after a reload that file was taken for one
	 * never sent, so its name was checked against the photograph its own
	 * publish had put on Commons.
	 *
	 * The file is PUBLISHING while it is asked about, whatever its record
	 * says, which keeps it from the queue, and its bin waits as beyondRecall()
	 * makes it wait for any publish whose answer is not in. A file found on
	 * Commons is not put through setState(). It was published before this
	 * page was opened, and counting it as published by this run would arm the
	 * end of batch pause and put it in the count in the tab title. No answer
	 * is not a yes, and leaves the file waiting, as the start-up pass always
	 * did, or stopped where it had stopped.
	 *
	 * Nor is it a no. Found 2026-10-24. It was taken for one, and the name
	 * check that followed at once wrote over the version this file's publish
	 * is told apart by. Such a file keeps publishBegan and stays out of the
	 * name check, and the next start-up, or the check before its next
	 * publish, asks again. So does a file over ASYNC_BYTES found not there,
	 * which Commons' job queue may still be putting up.
	 *
	 * @param {Object[]} list Jobs found PUBLISHING at start-up, or still
	 *  carrying publishBegan
	 */
	function askWhetherLanded( list ) {
		list.forEach( function ( job ) {
			var wasStopped = job.state === STATES.ERROR;
			job.state = STATES.PUBLISHING;
			publishSent[ job.id ] = true;
			alreadyPublished( job ).then( function ( landed ) {
				delete publishSent[ job.id ];
				if ( job.cancelled ) {
					return;
				}
				if ( landed ) {
					delete job.publishBegan;
					job.error = null;
					job.pageTitle = job.meta.filename;
					job.state = STATES.DONE;
					// Its captions as well, which setState() would have asked
					// for. Noted only: found on opening the tool, they wait on
					// the row for their button.
					queueStructured( job );
					// The copy in the browser has done its job, as setState()
					// says of every published file.
					if ( job.stored ) {
						deleteBytes( job.id );
						job.stored = false;
					}
					logEvent( 'published before the page was closed or reloaded', null,
						job.meta.filename );
				} else {
					// Settled by a no about a publish Commons finishes before
					// it answers, and by nothing else. See publishBegan in
					// processJob().
					if ( landed === false && ( job.stashedSize || 0 ) <= ASYNC_BYTES ) {
						delete job.publishBegan;
					}
					job.state = wasStopped ? STATES.ERROR :
						fullyStashed( job ) ? STATES.STASHED : STATES.NEW;
					logEvent( 'state ' + job.state, null, job.meta.filename );
				}
				saveJob( job );
				if ( !landed ) {
					// The name only once the version it was told apart by is
					// not needed any more, which it still is while the file is
					// marked.
					if ( !job.publishBegan ) {
						checkTitles( [ job ] );
					}
					checkTemplates( [ job ] );
				}
				if ( rows[ job.id ] ) {
					rows[ job.id ].refreshStatus();
				}
				updateSummary();
				pump();
			} );
		} );
	}

	/**
	 * Start nothing that cannot be recorded, once another tab has upgraded
	 * the database.
	 *
	 * Found 2026-10-23. This page closes its connection when that happens, so
	 * that the upgrade can go ahead, and every write after it is dropped. The
	 * queue went on all the same. Files were sent ahead of time and published
	 * with nothing recorded, and after the reload the notice asks for they
	 * came back as waiting, to be sent again or to be held as names taken by
	 * the user's own files. So the queue waits, stashEligible() and
	 * notReadyReason() refuse every file, and every transfer that has not yet
	 * sent its publish is stopped. Its file stays as it is on the page, and
	 * the reload takes it from the last checkpoint that was written. A publish
	 * already sent is left to finish, since it cannot be called back, and the
	 * start-up after the reload asks whether it landed. See askWhetherLanded().
	 */
	function stopForUpgrade() {
		upgradedElsewhere = true;
		paused = true;
		jobs.forEach( function ( job ) {
			if ( aborters[ job.id ] && !beyondRecall( job ) ) {
				try {
					aborters[ job.id ]();
				} catch ( e ) {}
			}
		} );
		updateSummary();
	}

	// The pure helpers are exported under Node so commons-batch-uploader.test.js
	// can exercise them. ResourceLoader gives a gadget a module object too, so
	// having one does not mean Node, and the start-up below goes on. Only the
	// lack of mw stops it.
	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			sanitizeTitle: sanitizeTitle,
			parseCategories: parseCategories,
			withoutCategoryLinks: withoutCategoryLinks,
			buildWikitext: buildWikitext,
			buildWikitextFromFields: buildWikitextFromFields,
			copyFields: copyFields,
			plural: plural,
			summaryText: summaryText,
			uploadSummary: uploadSummary,
			exifDateToIso: exifDateToIso,
			webmHead: webmHead,
			webmTagsAt: webmTagsAt,
			iso6709: iso6709,
			metaFromWebm: metaFromWebm,
			videosLeftOut: videosLeftOut,
			videosLeftOutText: videosLeftOutText,
			isoDate: isoDate,
			nearbyQuery: nearbyQuery,
			parseSparqlItems: parseSparqlItems,
			jobCoords: jobCoords,
			exifCoordEdits: exifCoordEdits,
			fullyStashed: fullyStashed,
			suspectHemisphere: suspectHemisphere,
			overridable: overridable,
			stillWarned: stillWarned,
			ownVersions: ownVersions,
			escapeTemplateValue: escapeTemplateValue,
			unescapeTemplateValue: unescapeTemplateValue,
			titleProblem: titleProblem,
			utf8Length: utf8Length,
			templateFor: templateFor,
			licenseWikitext: licenseWikitext,
			customLicence: customLicence,
			licenseOptions: licenseOptions,
			licenseOptionsFor: licenseOptionsFor,
			templateOptionsFor: templateOptionsFor,
			seedLicenses: seedLicenses,
			setSettings: function ( value ) {
				settings = value;            // the tests drive the licence list
			},
			setPresets: function ( value ) {
				presets = value;             // and the default preset
			},
			usableLicense: usableLicense,
			applyDefaults: applyDefaults,
			parseSettings: parseSettings,
			descriptionWikitext: descriptionWikitext,
			descriptionList: descriptionList,
			captionLines: captionLines,
			linksAsWords: linksAsWords,
			pageWords: pageWords,
			captionFromDescription: captionFromDescription,
			fileCaptions: fileCaptions,
			captionNote: captionNote,
			carryCaptions: carryCaptions,
			captionsStatus: captionsStatus,
			categoryCounts: categoryCounts,
			structuredWhat: structuredWhat,
			depictsList: depictsList,
			suggestedSubjects: suggestedSubjects,
			depictsClaims: depictsClaims,
			writtenLanguages: writtenLanguages,
			cutText: cutText,
			descriptionTexts: descriptionTexts,
			CAPTION_MAX: CAPTION_MAX,
			CAPTION_EASY: CAPTION_EASY,
			hasDescription: hasDescription,
			blankDescriptions: blankDescriptions,
			presetLanguage: presetLanguage,
			languageProblem: languageProblem,
			languageOnItsWay: languageOnItsWay,
			wrappedLanguages: wrappedLanguages,
			missingLanguages: missingLanguages,
			languageTemplateProblem: languageTemplateProblem,
			// The object itself, so a test can say what Commons answered.
			templateExistsCache: templateExistsCache,
			CUSTOM_LICENSE: CUSTOM_LICENSE,
			UNANSWERED: UNANSWERED,
			parsePresets: parsePresets,
			presetFromMeta: presetFromMeta,
			applyPreset: applyPreset,
			presetColour: presetColour,
			TEMPLATES: TEMPLATES,
			nameFromPattern: nameFromPattern,
			extensionOf: extensionOf,
			metaFromJpeg: metaFromJpeg,
			validateBatch: validateBatch,
			describeReport: describeReport,
			notReadyReason: notReadyReason,
			warningText: warningText,
			retryable: retryable,
			stashNotFound: stashNotFound,
			stashExceptionRetryable: stashExceptionRetryable,
			serverStopped: serverStopped,
			CHUNK_CHOICES: CHUNK_CHOICES,
			DOUBLE_CLICK_MS: DOUBLE_CLICK_MS,
			partialStash: partialStash,
			uploadErrorText: uploadErrorText,
			plainWikitext: plainWikitext,
			STATES: STATES,
			stashEligible: stashEligible,
			COPYABLE: COPYABLE,
			copyDownTargets: copyDownTargets,
			syncDescriptionFields: syncDescriptionFields,
			dateProblem: dateProblem,
			templateKey: templateKey,
			parseTitleBlacklist: parseTitleBlacklist,
			normalisedTitle: normalisedTitle,
			blacklistedName: blacklistedName,
			underscoreMeansSpace: underscoreMeansSpace,
			genericName: genericName,
			deletedVersions: deletedVersions,
			seriesBase: seriesBase,
			seriesWidth: seriesWidth,
			seriesNumber: seriesNumber,
			templateSpec: templateSpec,
			canonicalTemplate: canonicalTemplate,
			splitTemplateParts: splitTemplateParts,
			skipExtensionTag: skipExtensionTag,
			topLevelTemplates: topLevelTemplates,
			templateParams: templateParams,
			descriptionsFromWikitext: descriptionsFromWikitext,
			fieldsFromWikitext: fieldsFromWikitext,
			hasCopyableMeta: hasCopyableMeta,
			batchCategories: batchCategories,
			publishPlan: publishPlan,
			locationFromParams: locationFromParams,
			locationTemplate: locationTemplate,
			onWorkspacePage: onWorkspacePage,
			escapeForPre: escapeForPre,
			reportHeading: reportHeading,
			reportBodyProblem: reportBodyProblem,
			buildReportWikitext: buildReportWikitext,
			WORKSPACE_PAGE: WORKSPACE_PAGE
		};
	}

	if ( typeof mw === 'undefined' || mw.config.get( 'wgUserName' ) === null ) {
		return;
	}

	// One copy per page. With the gadget switched on and the line in the
	// user's own common.js still there, both copies would run, and the second
	// would find the queue taken by the first and say it is open in another
	// tab. The first copy to get here is the one that runs, which is a matter
	// of which request comes back first, so the other says in the console
	// which version it left the page to.
	if ( window.commonsBatchUploader ) {
		if ( mw.log && mw.log.warn ) {
			mw.log.warn( '[commons-batch-uploader] ' + SCRIPT_VERSION + ' did not start, ' +
				'since ' + window.commonsBatchUploader + ' runs on this page already' );
		}
		return;
	}
	window.commonsBatchUploader = SCRIPT_VERSION;

	var storageError = null,
		// Another tab of this browser runs the queue. See takeQueue().
		queueElsewhere = false;

	mw.loader.using( BOOT_MODULES ).then( function () {
		return openDb();
	} ).then( function ( database ) {
		db = database;
		dbLive = true;
		// A newer version of this script in another tab must be able to upgrade
		// the database. Holding it open blocked that tab outright, which is how
		// one forgotten tab removed the button everywhere.
		db.onversionchange = function () {
			db.close();
			dbLive = false;
			stopForUpgrade();
			storageError = 'another tab is running a newer version of this ' +
				'script; reload this page';
			mw.notify( 'Batch upload has been updated in another tab. Reload ' +
				'this page to carry on.', { type: 'warn', autoHide: false } );
		};
		return takeQueue();
	} ).then( function ( mine ) {
		// Only the tab that runs the queue reads it, so no other page holds a
		// copy of a record to write back over it. Found 2026-10-23. The
		// start-up pass below ran on every page of Commons, and put the files
		// a workspace open in another tab was sending back to waiting.
		return mine ? loadJobs() : [];
	} ).then( function ( stored ) {
		jobs = stored;
		// Anything caught mid-flight by a crash restarts from its last known
		// checkpoint: a held filekey means only the publish call is left.
		// Only the ones caught mid-flight need rewriting. Saving all of them on
		// every page load churned the whole batch for nothing.
		jobs.forEach( function ( job ) {
			// No licence is chosen here. Found 2026-10-23. A repair meant for the
			// defaults of August, which gave every new file the empty 'Another
			// template…' choice, turned any file left on that choice with its box
			// still empty into CC BY-SA 4.0 as the uploader's own work, whenever
			// a page of Commons was opened, though its row held the file and said
			// why. The defaults are mended where they are made, in usableLicense(),
			// and an empty box is now a choice somebody is in the middle of making.
			if ( job.prestashing !== undefined ) {
				delete job.prestashing;      // written by a version that saved it
				saveJob( job );
			}
			// "Publish this one now" is an answer to a question asked a moment
			// ago, not a standing order. It is written to storage only because
			// setState saves the whole job, and it must not survive a reload:
			// publishing is always asked for, and a tab opened tomorrow would
			// otherwise put files on Commons with nobody watching.
			if ( job.publishNow ) {
				delete job.publishNow;
				saveJob( job );
			}
			// A message about a login, written by a version that had no way of
			// taking it off again. The session it complains about is two
			// sessions ago; the file was never the problem.
			forgetSessionError( job );
			// A file left stopped with no reason recorded, by a version that
			// cleared the message and not the state. It cannot be reported and
			// it cannot be retried by itself, so it goes back to waiting.
			if ( job.state === STATES.ERROR && !job.error ) {
				job.state = fullyStashed( job ) ? STATES.STASHED : STATES.NEW;
				saveJob( job );
			}
			// A filekey written by a version that did not record how much of
			// the file it stood for may be half a transfer, which is the bug
			// that published a 5 MB slice of a photograph. Send those again
			// rather than trust them: the bytes are on this disk.
			//
			// Only the ones with no offset. A checkpoint written after a middle
			// chunk records no size either, by design, because the size is
			// written only when the last chunk lands, and its offset is where
			// the transfer carries on. Found 2026-10-16. Asking about the size
			// alone caught every one of them, so a 700 MB file interrupted at
			// 60% was sent again from its first byte after each reload. A
			// checkpoint cannot be published by mistake, because fullyStashed()
			// refuses a filekey with an offset behind it, and the repair below
			// puts an interrupted one back to waiting.
			if ( job.filekey && !job.offset && !job.stashedSize &&
				job.state !== STATES.DONE ) {
				job.filekey = null;
				job.offset = 0;
				if ( job.state === STATES.STASHED ) {
					job.state = STATES.NEW;
				}
				saveJob( job );
			}
			// A file found publishing is left as it is. Its publish may have
			// landed, and askWhetherLanded() asks Commons once the API is there.
			if ( job.state === STATES.UPLOADING ) {
				job.state = fullyStashed( job ) ? STATES.STASHED : STATES.NEW;
				saveJob( job );
			}
			// The photograph is brought into step with the point its page
			// names, which the code box does only once the typing pauses, see
			// buildForm(). Found in review on 2026-10-25. A tab closed, reloaded
			// or crashed in the three seconds after the last keystroke there
			// never got that far, and nothing did it afterwards, so the next
			// publish put the stash made with the old point on Commons under a
			// page that had moved the point or taken it out, and a transfer cut
			// short carried on from its checkpoint, behind a head written with
			// the old point. Only for a photograph whose EXIF has been read,
			// since until then its own point counts as an edit and a good stash
			// would be dropped, and no read has begun in this page yet. The
			// read settles the others when it lands, see applyExif(). A file
			// published or removed is left alone, and so is one whose publish
			// may be out, which askWhetherLanded() sees to.
			if ( job.exifNow && job.state !== STATES.DONE && job.state !== STATES.PUBLISHING &&
				!job.publishBegan && !job.cancelled ) {
				syncExifCoords( job );
			}
		} );
		// Before the interface, so that anything the mount itself throws is
		// caught and can be reported. An error during boot is the one nobody
		// can describe afterwards.
		watchErrors();
		init();
		// Everything past this point is the QUEUE, and the queue belongs to the
		// workspace page. Reading the kept bytes back, sending files ahead of
		// time and warning about a transfer in progress were all running on
		// every page of Commons: the tool was uploading in the background while
		// the user read an unrelated article, and every page they left asked
		// "Leave site? Changes you made may not be saved" (reported 2026-08-24).
		// Elsewhere this script is one link in the toolbox and nothing else.
		if ( !onWorkspacePage() ) {
			return null;
		}
		// Nor in a workspace whose queue another tab runs, where init() has
		// said so. See takeQueue().
		if ( queueElsewhere ) {
			return null;
		}
		// Ask Commons about the names again, every time the queue comes back.
		//
		// Reported 2026-09-20 with a batch of CT scans. Nothing re-checked a
		// restored queue, so a verdict written when the files still carried
		// their camera names, 0041.jpg and friends, survived the rename AND
		// the reload, and five rows said "Name already taken on Commons"
		// about titles that did not exist. Five of a hundred and fifty, which
		// is exactly how many of the ORIGINAL names are on Commons.
		//
		// It is the right thing to do quite apart from that bug. A batch can
		// sit in this browser for days, and a name that was free when it was
		// prepared may be taken by now, or the other way round. The answer is
		// one request per fifty files.
		//
		// NOT forgetNameVerdicts() here. Nothing about these names has
		// changed, and checkTitles overwrites the answer anyway. Clearing
		// them made every file look newly unknown, which set a hundred and
		// fifty rows redrawing one at a time as the answers trickled in, and
		// a list that grows a row at a time for a minute drags everything
		// below it down the screen, including an open autocomplete menu.
		// Is the login still good? Asked ONCE, before anything is sent.
		//
		// Reported 2026-09-20. A session that had quietly expired was found
		// out one file at a time by the transport, so the answer arrived as a
		// hundred and forty identical error messages rather than as one. A
		// batch left overnight is the ordinary case for this tool, and an
		// expired login is the ordinary thing to come back to.
		var loggedOut = 'You are not logged in on this page any more, so ' +
			'nothing will be sent. Log in again in another tab, come ' +
			'back and press Publish. Nothing has been lost.';
		api.get( { action: 'query', meta: 'userinfo', formatversion: 2 } ).then(
			function ( data ) {
				var who = ( ( data.query || {} ).userinfo || {} ).name;
				if ( who && who !== mw.config.get( 'wgUserName' ) ) {
					sessionDied( null );
					mw.notify( loggedOut, { type: 'warn', autoHide: false } );
				}
			},
			// How the answer actually comes. Found 2026-10-23. Every request
			// this tool makes asserts the user, so a session that has gone
			// is refused with assertuserfailed instead of being answered with
			// another name, and nothing above ever ran. Only a code about the
			// login counts. A dropped connection or a busy wiki says nothing
			// about it, and calling the session dead for one would pause the
			// queue and stop every file being sent ahead of time.
			function ( code ) {
				if ( sessionCode( code ) ) {
					sessionDied( null );
					mw.notify( loggedOut, { type: 'warn', autoHide: false } );
				}
			} );
		// The files whose publish was out when the page went away, or whose
		// publish nobody has the answer to yet, asked about before the names
		// are and kept out of that check until they have been answered. See
		// askWhetherLanded().
		var unanswered = jobs.filter( function ( job ) {
			return job.state === STATES.PUBLISHING || ( !!job.publishBegan &&
				job.state !== STATES.DONE && !job.cancelled );
		} );
		askWhetherLanded( unanswered );
		var restored = jobs.filter( function ( job ) {
			return job.state !== STATES.DONE && !job.cancelled && job.meta.filename &&
				unanswered.indexOf( job ) === -1;
		} );
		if ( restored.length ) {
			logEvent( 'asking about the names again', { files: restored.length } );
			checkTitles( restored );
			// And about their templates, licences and languages, which hold a
			// file too. Rows are built only when opened, so nothing else asks
			// for a queue that comes back, and a verdict from another day
			// would stand until somebody opened each row.
			checkTemplates( restored );
		}
		// The bytes we kept come back first, and silently. No folder, no
		// permission, no picker. Only what is still missing after that is worth
		// bothering the user about.
		return restoreBytes().then( function () {
			if ( jobs.some( function ( job ) {
				return !blobs[ job.id ] && job.state !== STATES.DONE;
			} ) ) {
				return resumeFromRemembered( false ).then( function ( state ) {
					// Not offered for files that were read and matched nothing,
					// since pressing it would read the same files again.
					folderResumeAvailable = state !== 'unavailable' && state !== 'no-match';
					updateSummary();
					// The rows were drawn before any of this was known, and
					// what they say about a missing file depends on it.
					refreshAllRows();
				} );
			}
			folderResumeAvailable = folderPickingSupported() || filePickingSupported();
			refreshAllRows();
		} );
	} ).catch( function ( error ) {
		mw.log.error( '[commons-batch-uploader] could not start', error );
		storageError = ( error && error.message ) || 'storage unavailable';
		// The way in still has to exist. Without a database the queue cannot
		// run, but a page with no button and no message is indistinguishable
		// from a script that was never installed, and the usual cause is a
		// forgotten tab, which the user can only fix if they are told.
		try {
			init();
		} catch ( e ) {
			mw.log.error( '[commons-batch-uploader] no entry point either', e );
		}
		if ( mw.notify ) {
			mw.notify( 'Batch upload could not reach its storage (' +
				storageError + '). If another tab has it open, close that tab ' +
				'and reload.', { type: 'error', autoHide: false } );
		}
	} );
}() );
