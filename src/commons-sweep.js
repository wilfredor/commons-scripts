// [[Category:User scripts by Wilfredor|commons-sweep]] <nowiki>
/**
 * commons-sweep: the day's housekeeping of a Commons photographer, behind one
 * button and one progress bar.
 *
 * A press on "🧹 QI/FP" does these things, one after the other:
 *
 * 1. Featured picture candidates. Every nomination on the candidate list that
 *    is ready is finished the way fpc-archiver.js finishes it from its own
 *    buttons: closed once its time is up, FPCBot's close confirmed when the
 *    votes that count agree with FPCBot's count, a reviewed result parked.
 *    What needs a person, such as alternatives, a count that differs, votes
 *    of blocked accounts, a missing gallery or a delisting, is left as it is
 *    and listed with the reason.
 * 2. Quality image candidates. The oldest files of "Category:Next QI
 *    Nominations by <you>" are nominated through commons-nominator.js, as
 *    many as are left of today's five and with the checks its own buttons
 *    make, and each one nominated leaves that category, which works as a
 *    queue. A file that is a Quality Image already, or is on the candidate
 *    list already, leaves it too; any other file it could not take stays,
 *    and is listed with the reason.
 * 3. Valued image candidates, from "Category:Next VI Nominations by <you>",
 *    the same way, two a day and ten a week.
 * 4. Your categories. Every picture whose promotion notice is in a section
 *    about to be archived goes into your own category of its kind, through
 *    commons-promotion-filer.js and with its rule: only a picture whose page
 *    says it is yours, and only into a category you already have. In the same
 *    edit its awards go in one {{Assessments}} when it has more than one.
 * 5. The talk page. The sections QICbot, FPCBot and VICBot2 open with a
 *    promotion notice are moved, whole, to "User talk:<you>/Archivo QI",
 *    "/Archivo FP" and "/Archivo VI". Those archives are written first, so a
 *    run that stops halfway leaves a notice in two places and never in none.
 *    Before that, pictures that are Featured already leave
 *    "Category:Next FP Nominations by <you>".
 * 6. A report of what only you can settle, which writes nothing: your QI and
 *    VI candidates declined or discussed, a free place at Featured pictures,
 *    and recent uploads with a deletion tag or a category that is not there.
 *
 * One more runs only when it is asked for by name, as the router's panel can:
 * the award of each promoted picture in its structured data, ten a run.
 *
 * In the browser it writes nothing by itself: nothing on a timer and nothing
 * when a page loads. tools/sweep-headless.js runs the same parts with nobody
 * at the screen, once a day, from a machine its owner set up for it. Each part that fails is reported and the next one still runs, except
 * when the session has ended, which stops them all. "Detener" stops it before
 * the next nomination or file.
 *
 * Add ?sweepdry=1 to the address of any page for a run that only says what it
 * would do.
 *
 * It needs fpc-archiver.js, commons-nominator.js and
 * commons-promotion-filer.js loaded as well, in the versions that offer their
 * work to other scripts (mw.hook 'fpcArchiver.api', 'commonsNominator.api'
 * and 'promotionFiler.api').
 *
 * Install: add to your Special:MyPage/common.js, after the other three,
 *     importScript( 'User:Wilfredor/commons-sweep.js' );
 */
( function () {
	'use strict';

	// Stamped by upload_fpc_scripts.py when it deploys.
	var SCRIPT_VERSION = 'dev';
	var IS_BROWSER = typeof mw !== 'undefined' && !!mw.config && !!mw.loader;
	var VIA = ' (via [[User:Wilfredor/commons-sweep.js|commons-sweep]])';
	// The templates a promotion section opens with, by kind. QICbot writes the
	// first; FPCBot, and fpc-archiver.js writing as FPCBot does, the others:
	// the nominator's notice, the old and the new set notice, and the notices
	// to the uploader and to the creator.
	var NOTICES = {
		qi: [ 'QICpromoted' ],
		fp: [ 'FPpromotion', 'FPpromotionSet', 'FPpromotionSet2', 'FPpromotedUploader', 'FPpromotedCreator' ],
		// VICbot's, which opens a section of its own as QICbot does.
		vi: [ 'VICpromoted' ]
	};
	var KINDS = [ 'qi', 'fp', 'vi' ];
	// A set's notice comes right after the gallery of its files.
	var SET_NOTICES = [ 'FPpromotionSet', 'FPpromotionSet2' ];
	// What MiszaBot heads the other archives of the talk page with.
	var ARCHIVE_HEADER = '{{Talkarchive}}';
	// An archive that grows without end stops rendering long before MediaWiki
	// refuses it at 2 MB: every notice is a Lua call and a thumbnail. So, as
	// MiszaBot does with maxarchivesize, a full archive is followed by the
	// same name with a number: "Archivo QI", then "Archivo QI 2", and so on.
	var ARCHIVE_MAX_BYTES = 150000;
	// How many names of a series one request asks about.
	var ARCHIVE_SERIES = 50;
	// Between two edits of file pages, as commons-promotion-filer.js waits.
	var EDIT_PAUSE_MS = 700;
	// The queue is read this many files at a time, oldest first.
	var QUEUE_READ = 500;
	// How much of the bar each part takes, roughly by how long it takes:
	// parking one featured picture is eleven edits.
	var PARTS = [ 'fpc', 'qi', 'vi', 'file', 'queue', 'talk', 'sdc', 'report' ];
	var WEIGHTS = { fpc: 0.46, qi: 0.17, vi: 0.09, file: 0.09, queue: 0.02, talk: 0.11, sdc: 0.02, report: 0.04 };
	// Only when asked for by name: see sdcPart.
	var OPTIONAL = [ 'sdc' ];
	// Edits of one run in the parts whose backlog is long or whose queue is.
	var QUEUE_CAP = 5;
	var SDC_CAP = 10;
	// The most an option can raise those two to.
	var CAP_LIMIT = 50;
	var SDC_PAUSE_MS = 5000;
	// "Commons quality assessment" (P6731) of each kind of promotion.
	var ASSESSMENT = { qi: 'Q63348069', fp: 'Q63348049', vi: 'Q63348040' };
	var ASSESSMENT_NAME = { qi: 'quality image', fp: 'featured picture', vi: 'valued image' };
	// What the report reads.
	var QIC_LIST = 'Commons:Quality images candidates/candidate list';
	var VIC_LIST = 'Commons:Valued image candidates/candidate list';
	var VIC_BASE = 'Commons:Valued image candidates/';
	var UPLOAD_ROUNDS = 12;
	var TAGS = [ 'Delete', 'Copyvio', 'SD', 'Speedydelete', 'No permission since', 'No source since', 'No license since',
		'Dw no source since', 'Rename' ].map( function ( t ) {
		return 'Template:' + t;
	} );
	// How long a part waits for the script it needs to offer its work.
	var API_WAIT_MS = 15000;
	// The heading of a level-2 section, which is where every bot notice is.
	var SECTION_SPLIT = /(?=^==[^=][^\n]*==[ \t]*$)/m;

	/* -------------------------------------------------------------- pure */

	function queueCategory( user ) {
		return 'Category:Next QI Nominations by ' + user;
	}

	function viQueueCategory( user ) {
		return 'Category:Next VI Nominations by ' + user;
	}

	function fpQueueCategory( user ) {
		return 'Category:Next FP Nominations by ' + user;
	}

	/**
	 * The category a kind is nominated from: the one named in the options,
	 * or "Next QI Nominations by <you>" and its like.
	 */
	function queueOf( d, kind ) {
		var named = bareName( ( d.options.queues || {} )[ kind ] );
		return named ? 'Category:' + named :
			{ qi: queueCategory, vi: viQueueCategory, fp: fpQueueCategory }[ kind ]( d.user );
	}

	/** A category name as it was typed, without its namespace or underscores. */
	function bareName( typed ) {
		return String( typed || '' ).replace( /^\s*Category\s*:\s*/i, '' ).replace( /[ _]+/g, ' ' ).trim();
	}

	/**
	 * Your category of each kind: the one named in the options, or the one
	 * the filer finds. One named and not on Commons is not created, and the
	 * usual one does not take its place: the kind has none and `absent` says
	 * which it was, so that nothing goes where it was not asked to.
	 *
	 * @return {Promise<Object>} { own: { qi, fp, vi }, absent: { qi, fp, vi } }
	 */
	function ownCategories( d, filer ) {
		var named = {},
			titles = [];
		KINDS.forEach( function ( kind ) {
			var name = bareName( ( d.options.categories || {} )[ kind ] );
			if ( name ) {
				named[ kind ] = name;
				titles.push( 'Category:' + name );
			}
		} );
		return filer.existingCategories( d.api, d.user ).then( function ( found ) {
			if ( !titles.length ) {
				return { own: found, absent: {} };
			}
			return settle( d.api.get( { action: 'query', titles: titles.join( '|' ), prop: 'categoryinfo',
				formatversion: 2 } ) ).then( function ( res ) {
				var query = ( res && res.query ) || {},
					as = {},
					there = {},
					out = { own: {}, absent: {} };
				( query.normalized || [] ).forEach( function ( x ) {
					as[ x.from ] = x.to;
				} );
				( query.pages || [] ).forEach( function ( page ) {
					there[ page.title ] = !page.invalid &&
						( !page.missing || !!( page.categoryinfo && page.categoryinfo.files ) );
				} );
				KINDS.forEach( function ( kind ) {
					var title = 'Category:' + named[ kind ];
					title = as[ title ] || title;
					if ( !named[ kind ] ) {
						out.own[ kind ] = found[ kind ];
					} else if ( there[ title ] ) {
						out.own[ kind ] = title.slice( 9 );
					} else {
						out.absent[ kind ] = title;
					}
				} );
				return out;
			} );
		} );
	}

	/** `n` when it is a number, `most` at the most; without one, `usual`. */
	function capped( n, most, usual ) {
		return typeof n === 'number' && n >= 0 ? Math.min( n, most ) : usual === undefined ? most : usual;
	}

	function archivePages( user ) {
		return {
			qi: 'User talk:' + user + '/Archivo QI',
			fp: 'User talk:' + user + '/Archivo FP',
			vi: 'User talk:' + user + '/Archivo VI'
		};
	}

	function escapeRe( s ) {
		return String( s ).replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
	}

	/**
	 * A page name as wikitext may spell it: the first letter in either case,
	 * a space or an underscore wherever there is one, as MediaWiki reads it.
	 *
	 * @param {string} name
	 * @return {string} A regular expression source
	 */
	function namePattern( name ) {
		var first = name.charAt( 0 ),
			head = first.toUpperCase() !== first.toLowerCase() ?
				'[' + escapeRe( first.toUpperCase() ) + escapeRe( first.toLowerCase() ) + ']' :
				escapeRe( first );
		return head + escapeRe( name.slice( 1 ) ).replace( / /g, '[ _]+' );
	}

	/**
	 * The file page without one category: its line, when it is on a line of
	 * its own, or the link and the space before it.
	 *
	 * Null when the page does not name the category in a [[Category:]] link,
	 * which is the case when a template puts the file in it: that is not
	 * undone from here, and the file is listed for its owner.
	 *
	 * @param {string} wikitext
	 * @param {string} category With or without the namespace
	 * @return {string|null}
	 */
	function withoutCategory( wikitext, category ) {
		var name = String( category || '' ).replace( /^\s*Category\s*:/i, '' )
			.replace( /[ _]+/g, ' ' ).trim();
		if ( !name ) {
			return null;
		}
		var link = '\\[\\[[ _]*[Cc][Aa][Tt][Ee][Gg][Oo][Rr][Yy][ _]*:[ _]*' + namePattern( name ) +
				'[ _]*(?:\\|[^\\]\\n]*)?\\]\\]',
			text = String( wikitext || '' ),
			out = text
				.replace( new RegExp( '^[ \\t]*' + link + '[ \\t]*(?:\\n|$)', 'gm' ), '' )
				.replace( new RegExp( '[ \\t]?' + link, 'g' ), '' );
		return out === text ? null : out;
	}

	/** A template's name as MediaWiki compares it. */
	function templateKey( name ) {
		var n = String( name || '' ).replace( /_/g, ' ' ).replace( /^\s*Template\s*:/i, '' ).trim();
		return n.charAt( 0 ).toUpperCase() + n.slice( 1 );
	}

	/** 'qi', 'fp' or null: which kind of promotion notice a template is. */
	function noticeKind( name ) {
		var key = templateKey( name ),
			found = null;
		Object.keys( NOTICES ).forEach( function ( kind ) {
			if ( NOTICES[ kind ].indexOf( key ) !== -1 ) {
				found = kind;
			}
		} );
		return found;
	}

	/**
	 * The promotion notices in a text, in order: the kind, the template and
	 * what its first parameter names, the file or, for a set, the set.
	 *
	 * @param {string} text
	 * @return {Object[]} { kind, template, name }
	 */
	function noticesIn( text ) {
		var out = [],
			clean = String( text || '' ).replace( /<!--[\s\S]*?-->/g, '' ),
			re = /\{\{\s*([^|{}\n]+?)\s*\|\s*([^|{}\n]*)/g,
			m;
		while ( ( m = re.exec( clean ) ) ) {
			var kind = noticeKind( m[ 1 ] );
			if ( kind ) {
				out.push( { kind: kind, template: templateKey( m[ 1 ] ),
					name: m[ 2 ].replace( /_/g, ' ' ).trim() } );
			}
		}
		return out;
	}

	/**
	 * The kind of notice a section opens with, or null.
	 *
	 * A bot opens its own section and writes the notice first, under the
	 * heading; FPCBot puts a set's gallery first and the set's notice right
	 * after it. A section that opens with anything else is somebody's
	 * conversation, which is left alone even when a notice is pasted into it
	 * further down.
	 *
	 * @param {string} section A level-2 section, heading included
	 * @return {string|null}
	 */
	function openingNotice( section ) {
		var nl = section.indexOf( '\n' );
		if ( nl === -1 ) {
			return null;
		}
		var body = section.slice( nl + 1 ).replace( /<!--[\s\S]*?-->/g, '' ).replace( /^\s+/, '' ),
			gallery = /^<gallery\b[^>]*>[\s\S]*?<\/gallery\s*>\s*/i.exec( body );
		if ( gallery ) {
			body = body.slice( gallery[ 0 ].length );
		}
		var m = /^\{\{\s*([^|{}\n]+?)\s*[|}]/.exec( body );
		if ( !m ) {
			return null;
		}
		if ( gallery && SET_NOTICES.indexOf( templateKey( m[ 1 ] ) ) === -1 ) {
			return null;
		}
		return noticeKind( m[ 1 ] );
	}

	/**
	 * The talk page split into what stays and the promotion sections to
	 * archive, each kind to its own archive.
	 *
	 * A section moves whole, with whatever was written under its notice,
	 * which is what archiving a thread means. The top of the page, above the
	 * first heading, never moves: the archiving bot's settings live there.
	 *
	 * @param {string} wikitext
	 * @return {Object} { text, moved: { qi: [ sections ], fp: [ sections ] },
	 *  notices: { qi: [ notices ], fp: [ notices ] }, left: [ notices that stay ] }
	 */
	function noticeSections( wikitext ) {
		var out = { text: '', moved: { qi: [], fp: [], vi: [] }, notices: { qi: [], fp: [], vi: [] }, left: [] },
			kept = [];
		String( wikitext || '' ).split( SECTION_SPLIT ).forEach( function ( part ) {
			var kind = /^==[^=]/.test( part ) ? openingNotice( part ) : null,
				found = noticesIn( part );
			if ( !kind ) {
				kept.push( part );
				out.left = out.left.concat( found );
				return;
			}
			out.moved[ kind ].push( part.replace( /\s+$/, '' ) );
			out.notices[ kind ] = out.notices[ kind ].concat( found );
		} );
		out.text = kept.join( '' );
		return out;
	}

	/**
	 * The page as it is now, without the sections that were archived, for a
	 * talk page that changed between the read and the save. A section that
	 * changed meanwhile, a reply added under its notice, is no longer the
	 * one archived and stays; it is counted, and the archive has the copy
	 * from before the reply.
	 *
	 * @param {string} wikitext
	 * @param {string[]} sections As noticeSections moved them
	 * @return {Object} { text, missing }
	 */
	function withoutSections( wikitext, sections ) {
		var missing = sections.map( function ( s ) {
				return s.replace( /\s+$/, '' );
			} ),
			kept = String( wikitext || '' ).split( SECTION_SPLIT ).filter( function ( part ) {
				var at = missing.indexOf( part.replace( /\s+$/, '' ) );
				if ( at === -1 ) {
					return true;
				}
				missing.splice( at, 1 );
				return false;
			} );
		return { text: kept.join( '' ), missing: missing.length };
	}

	function plural( n, one, many ) {
		return n + ' ' + ( n === 1 ? one : many );
	}

	/**
	 * The cut with only the sections in `only` still moving; every other
	 * promotion section stays on the talk page, counted in `held`.
	 *
	 * This is what keeps a notice from being archived before its picture is
	 * in your category: nothing reads the archives afterwards, so a section
	 * archived with its picture unfiled would be a picture never filed. The
	 * file part clears a section once every picture it names is settled, and
	 * a section it never saw (one that arrived after it read the page) is not
	 * cleared either.
	 *
	 * @param {Object} cut As noticeSections returns it
	 * @param {string[]} only Sections, trimmed, that may move
	 * @return {Object} The same shape, plus held: a number
	 */
	function heldBack( cut, only ) {
		var out = { text: cut.text, moved: {}, notices: {}, left: cut.left, held: 0 };
		KINDS.forEach( function ( kind ) {
			out.moved[ kind ] = [];
			out.notices[ kind ] = [];
			cut.moved[ kind ].forEach( function ( section ) {
				if ( only.indexOf( section.replace( /\s+$/, '' ) ) !== -1 ) {
					out.moved[ kind ].push( section );
					out.notices[ kind ] = out.notices[ kind ].concat( noticesIn( section ) );
				} else {
					out.held++;
				}
			} );
		} );
		return out;
	}

	/** The edit summary of the talk page, naming the archives written. */
	function talkSummary( cut, pages ) {
		var bits = [];
		KINDS.forEach( function ( kind ) {
			var name = kind.toUpperCase();
			if ( cut.moved[ kind ].length ) {
				bits.push( plural( cut.notices[ kind ].length, name + ' promotion notice', name + ' promotion notices' ) +
					' to [[' + pages[ kind ] + ']]' );
			}
		} );
		var last = bits.pop();
		return 'Archiving ' + ( bits.length ? bits.join( ', ' ) + ' and ' : '' ) + last + VIA;
	}

	/** Why a refusal of commons-nominator.js takes a file out of the queue. */
	function leavesQueue( code ) {
		return code === 'qi' ? 'Already a Quality Image' :
			code === 'listed' ? 'Already nominated for QI' : null;
	}

	/**
	 * Why a refusal takes a file out of the VI queue. A file with no scope in
	 * the plan, one that could not be checked and one whose nomination could
	 * not be written stay, for the next press.
	 */
	function leavesViQueue( code ) {
		return code === 'listed' ? 'Already nominated for VI' :
			code === 'nominatedBefore' ? 'Nominated for VI before' :
			code === 'vi' ? 'Already a Valued Image' :
			code === 'scopeTaken' ? 'Its scope already has a Valued Image' : null;
	}

	/** The length MediaWiki gives a text: bytes of UTF-8. */
	function byteLength( s ) {
		return encodeURIComponent( String( s || '' ) ).replace( /%[0-9A-F]{2}/gi, '_' ).length;
	}

	/** "Archivo QI", "Archivo QI 2", "Archivo QI 3"... */
	function archiveSeries( base, n ) {
		var out = [ base ];
		for ( var i = 2; i <= n; i++ ) {
			out.push( base + ' ' + i );
		}
		return out;
	}

	/**
	 * Which page of an archive's series takes what is coming: the last one
	 * there is, or the next when the last has no room left. A new page takes
	 * it all, however much it is.
	 *
	 * @param {Object[]} pages As the API describes the series: { title, missing, length }
	 * @param {string} base
	 * @param {number} adding Bytes
	 * @return {Object} { title, exists }
	 */
	function pickArchive( pages, base, adding ) {
		var names = archiveSeries( base, ARCHIVE_SERIES ),
			info = {},
			last = -1;
		( pages || [] ).forEach( function ( p ) {
			info[ p.title ] = p;
		} );
		names.forEach( function ( t, i ) {
			if ( info[ t ] && !info[ t ].missing ) {
				last = i;
			}
		} );
		if ( last === -1 ) {
			return { title: base, exists: false };
		}
		if ( ( info[ names[ last ] ].length || 0 ) + adding <= ARCHIVE_MAX_BYTES ) {
			return { title: names[ last ], exists: true };
		}
		return { title: base + ' ' + ( last + 2 ), exists: false };
	}

	/* ------------------------------------------------------------- wiki */

	/**
	 * An mw.Api call as a Promise, failing with the API's error code and
	 * message, which jQuery hands over as two arguments.
	 */
	function settle( request ) {
		return new Promise( function ( resolve, reject ) {
			request.then( resolve, function ( code, data ) {
				var err = new Error( ( data && data.error && data.error.info ) ||
					( typeof code === 'string' ? code : ( code && code.message ) || 'API error' ) );
				err.code = ( data && data.error && data.error.code ) || ( typeof code === 'string' ? code : code && code.code );
				reject( err );
			} );
		} );
	}

	/**
	 * The API's error code, from an Error or from the bare code mw.Api
	 * rejects with, which is what commons-nominator.js passes on.
	 */
	function errorCode( err ) {
		return typeof err === 'string' ? err :
			String( ( err && ( err.code || err.error && err.error.code ) ) || '' );
	}

	function sessionEnded( err ) {
		return /^(assertuserfailed|assertnamedfailed|notloggedin)$/.test( errorCode( err ) );
	}

	function readPage( api, title ) {
		return settle( api.get( {
			action: 'query', titles: title, prop: 'revisions',
			rvprop: 'content|ids|timestamp', rvslots: 'main', formatversion: 2
		} ) ).then( function ( res ) {
			var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {},
				rev = p.revisions && p.revisions[ 0 ];
			if ( p.missing || !rev ) {
				return { exists: false, text: '', revid: 0 };
			}
			return {
				exists: true,
				text: ( rev.slots && rev.slots.main && rev.slots.main.content ) || '',
				revid: rev.revid
			};
		} );
	}

	function save( api, params ) {
		var p = { action: 'edit', assert: 'user', formatversion: 2 };
		Object.keys( params ).forEach( function ( k ) {
			p[ k ] = params[ k ];
		} );
		return settle( api.postWithToken( 'csrf', p ) ).then( function ( res ) {
			if ( !res || !res.edit || res.edit.result !== 'Success' ) {
				var err = new Error( 'the edit of ' + p.title + ' was not saved' );
				err.code = 'notsaved';
				throw err;
			}
			return res.edit;
		} );
	}

	function pause( ms ) {
		return new Promise( function ( resolve ) {
			setTimeout( resolve, ms );
		} );
	}

	/**
	 * Files of the queue, oldest first, from where the last read stopped.
	 *
	 * @return {Promise<Object>} { titles, cont }
	 */
	function listQueue( api, category, cont ) {
		var q = {
			action: 'query', list: 'categorymembers', cmtitle: category, cmtype: 'file',
			cmsort: 'timestamp', cmdir: 'asc', cmlimit: QUEUE_READ, cmprop: 'title', formatversion: 2
		};
		if ( cont ) {
			q.cmcontinue = cont;
		}
		return settle( api.get( q ) ).then( function ( res ) {
			var more = res && res[ 'continue' ];
			return {
				titles: ( ( res && res.query && res.query.categorymembers ) || [] ).map( function ( m ) {
					return m.title;
				} ),
				cont: ( more && more.cmcontinue ) || null
			};
		} );
	}

	/**
	 * Take one file out of the queue, pinned to the revision read.
	 *
	 * @return {Promise<Object>} { done } or { skipped: why }
	 */
	function takeOutOfQueue( api, title, category, why ) {
		return readPage( api, title ).then( function ( page ) {
			if ( !page.exists ) {
				return { skipped: 'no se pudo leer la página del archivo' };
			}
			var text = withoutCategory( page.text, category );
			if ( text === null ) {
				return { skipped: 'la página no nombra la categoría en una línea [[Category:]]; ' +
					'¿la pone una plantilla?' };
			}
			return save( api, {
				title: title, text: text, baserevid: page.revid, nocreate: 1,
				minor: 1, watchlist: 'nochange',
				summary: why + ', out of [[:' + category + ']]' + VIA
			} ).then( function () {
				return { done: true };
			} );
		} );
	}

	/** The page of an archive's series that takes what is coming. */
	function currentArchive( api, base, adding ) {
		return settle( api.get( {
			action: 'query', titles: archiveSeries( base, ARCHIVE_SERIES ).join( '|' ),
			prop: 'info', formatversion: 2
		} ) ).then( function ( res ) {
			return pickArchive( res && res.query && res.query.pages, base, adding );
		} );
	}

	/**
	 * Add sections at the end of an archive: the last page of its series,
	 * which is made, with the header of the other archives, when it is new.
	 *
	 * A section that is there already is not written again. That is a run
	 * that stopped after writing the archive and before taking the sections
	 * off the talk page, for a network that dropped or a session that ended:
	 * the next press finds them in both places, and only finishes the job.
	 *
	 * @param {Object} api
	 * @param {string} base The first page of the series
	 * @param {string[]} sections
	 * @param {Function} summary Given the sections written, the edit summary
	 * @return {Promise<string>} The page written, or that had them all
	 */
	function appendToArchive( api, base, sections, summary ) {
		return currentArchive( api, base, byteLength( sections.join( '\n\n' ) ) + 2 ).then( function ( page ) {
			var there = page.exists ? readPage( api, page.title ) : Promise.resolve( { text: '' } );
			return there.then( function ( archive ) {
				var fresh = sections.filter( function ( section ) {
						return archive.text.indexOf( section ) === -1;
					} ),
					body = fresh.join( '\n\n' );
				if ( !fresh.length ) {
					return page.title;
				}
				function append() {
					return save( api, { title: page.title, appendtext: '\n\n' + body, nocreate: 1,
						summary: summary( fresh ) } );
				}
				var write = page.exists ? append() :
					save( api, { title: page.title, text: ARCHIVE_HEADER + '\n\n' + body, createonly: 1,
						summary: summary( fresh ) } ).then( null, function ( err ) {
						// Made a moment ago, by another tab.
						if ( errorCode( err ) === 'articleexists' ) {
							return append();
						}
						throw err;
					} );
				return write.then( function () {
					return page.title;
				} );
			} );
		} );
	}

	/**
	 * Move the promotion sections of the user's talk page to its two archives.
	 *
	 * The archives are written first, so a run that stops halfway leaves a
	 * notice in two places and never in none. The talk page is then read
	 * AGAIN and only the sections archived, as they were, are taken off it:
	 * QICbot posts in the middle of the night, and saving the text read at
	 * the start would take a notice that arrived meanwhile with it. A section
	 * somebody answered in the meantime is no longer the one archived, and
	 * stays.
	 *
	 * @param {Object} api
	 * @param {Object} opts { user, pages: { qi, fp } (the first page of each
	 *  archive), dryRun, onProgress( event ) }
	 * @return {Promise<Object>} { qi: [ notices ], fp: [ notices ], sections: { qi, fp },
	 *  left: [ notices that stay ], missing: sections that changed, written: { qi, fp } }
	 */
	function archiveNotices( api, opts ) {
		var talk = 'User talk:' + opts.user,
			pages = opts.pages || archivePages( opts.user ),
			say = opts.onProgress || function () {};
		return readPage( api, talk ).then( function ( page ) {
			var cut = noticeSections( page.text );
			if ( opts.only ) {
				cut = heldBack( cut, opts.only );
			}
			var moved = cut.moved.qi.concat( cut.moved.fp, cut.moved.vi ),
				report = {
					qi: cut.notices.qi, fp: cut.notices.fp, vi: cut.notices.vi,
					sections: { qi: cut.moved.qi.length, fp: cut.moved.fp.length, vi: cut.moved.vi.length },
					left: cut.left, missing: 0, written: {}, held: cut.held || 0
				};
			say( { kind: 'read', report: report } );
			if ( !page.exists || !moved.length ) {
				return report;
			}
			var chain = Promise.resolve();
			KINDS.forEach( function ( kind ) {
				if ( !cut.moved[ kind ].length ) {
					return;
				}
				chain = chain.then( function () {
					if ( opts.dryRun ) {
						return currentArchive( api, pages[ kind ], byteLength( cut.moved[ kind ].join( '\n\n' ) ) + 2 )
							.then( function ( p ) {
								return p.title;
							} );
					}
					return appendToArchive( api, pages[ kind ], cut.moved[ kind ], function ( written ) {
						return 'Archiving ' + plural( noticesIn( written.join( '\n' ) ).length, 'promotion notice',
							'promotion notices' ) + ' from [[' + talk + ']]' + VIA;
					} );
				} ).then( function ( title ) {
					report.written[ kind ] = title;
					say( { kind: 'archived', what: kind, title: title } );
				} );
			} );
			function takeOff( attempt ) {
				return readPage( api, talk ).then( function ( fresh ) {
					var again = withoutSections( fresh.text, moved );
					report.missing = again.missing;
					if ( again.text === fresh.text ) {
						return null;
					}
					return save( api, {
						title: talk, text: again.text, baserevid: fresh.revid, nocreate: 1,
						summary: talkSummary( cut, report.written )
					} ).then( null, function ( err ) {
						if ( attempt < 2 && errorCode( err ) === 'editconflict' ) {
							return takeOff( attempt + 1 );
						}
						throw err;
					} );
				} );
			}
			return chain.then( function () {
				return opts.dryRun ? null : takeOff( 1 ).then( function () {
					say( { kind: 'saved' } );
				} );
			} ).then( function () {
				return report;
			} );
		} );
	}

	/* ------------------------------------------------------------ parts */

	var ACTION = { close: 'Cerrando', confirm: 'Confirmando', archive: 'Archivando' };
	var DONE = { close: 'Cerrada', confirm: 'Confirmada', archive: 'Archivada' };
	var RESULT = {
		featured: 'destacada', 'not featured': 'no destacada', withdrawn: 'retirada',
		FPXed: 'cerrada con FPX', FPDed: 'cerrada con FPD',
		delisted: 'retirada de FP', 'not delisted': 'se mantiene como FP'
	};

	function shortNom( nomPage ) {
		return String( nomPage || '' ).replace( /^Commons:Featured picture candidates\//, '' );
	}

	function message( err ) {
		return ( err && ( err.message || err.info ) ) || String( err );
	}

	/**
	 * Featured picture candidates: what is ready, through fpc-archiver.js.
	 */
	function fpcPart( d ) {
		var ui = d.ui,
			count = 0,
			index = 0,
			sub = 0;
		function at( frac, status ) {
			ui.progress( 'fpc', frac, status );
		}
		at( 0, 'Esperando a fpc-archiver.js…' );
		return d.archiver().then( function ( archiver ) {
			at( 0.01, 'Leyendo la lista de candidatas…' );
			return archiver.archiveReady( d.api, {
				dryRun: d.dryRun,
				shouldStop: d.shouldStop,
				onProgress: function ( ev ) {
					if ( ev.kind === 'list' ) {
						at( 0.02, 'Leyendo ' + plural( ev.total, 'candidatura', 'candidaturas' ) + '…' );
					} else if ( ev.kind === 'loaded' ) {
						at( 0.02 + 0.18 * ev.done / ev.total, 'Leyendo candidaturas: ' + ev.done + ' de ' + ev.total );
					} else if ( ev.kind === 'plan' ) {
						count = ev.count;
						at( 0.2, count ? plural( count, 'candidatura lista', 'candidaturas listas' ) :
							'Ninguna candidatura lista' );
						ui.log( 'ℹ', 'FPC: ' + plural( count, 'lista', 'listas' ) + ' para cerrar o archivar, ' +
							plural( ev.waiting, 'sigue', 'siguen' ) + ' en votación o esperando a FPCBot' +
							( ev.left ? ', ' + plural( ev.left, 'necesita', 'necesitan' ) + ' revisión a mano' : '' ) + '.' );
					} else if ( ev.kind === 'start' ) {
						index = ev.index;
						sub = 0;
						at( 0.2 + 0.8 * ( index - 1 ) / count,
							ACTION[ ev.action ] + ' ' + index + ' de ' + count + ': ' + shortNom( ev.nomPage ) );
					} else if ( ev.kind === 'step' ) {
						// About a dozen steps in a parking.
						sub = Math.min( sub + 1 / 12, 0.95 );
						at( 0.2 + 0.8 * ( index - 1 + sub ) / count, shortNom( ev.nomPage ) + ': ' + ev.line );
					} else if ( ev.kind === 'end' ) {
						at( 0.2 + 0.8 * index / count );
						if ( ev.error ) {
							ui.log( '✗', ( DONE[ ev.action ] || ev.action ) + ' falló: ' + ev.error, ev.nomPage );
						} else if ( ev.outcome && !ev.outcome.left ) {
							ui.log( ev.outcome.partial ? '⚠' : '✓', ( DONE[ ev.action ] || ev.action ) +
								( d.dryRun ? ' (ensayo)' : '' ) + ', ' + ( RESULT[ ev.outcome.result ] || ev.outcome.result || '' ) +
								( ev.outcome.partial ? '; el archivado tuvo errores, FPCBot lo termina' : '' ), ev.nomPage );
						}
					}
				}
			} );
		} ).then( function ( report ) {
			report.left.forEach( function ( l ) {
				ui.log( '⚠', 'Para revisar a mano: ' + l.why, l.nomPage );
			} );
			var by = { close: 0, confirm: 0, archive: 0 };
			report.done.forEach( function ( x ) {
				by[ x.action ]++;
			} );
			return 'FPC: ' + plural( by.close, 'cerrada', 'cerradas' ) + ', ' +
				plural( by.confirm, 'confirmada', 'confirmadas' ) + ', ' +
				plural( by.archive, 'archivada', 'archivadas' ) +
				( report.failed.length ? ', ' + report.failed.length + ' con error' : '' ) +
				( report.left.length ? ', ' + report.left.length + ' para revisar' : '' ) +
				( report.stopped ? ' (detenido)' : '' ) + ( d.dryRun ? ' (ensayo)' : '' ) + '.';
		} );
	}

	/**
	 * Quality image candidates: the head of the queue, through
	 * commons-nominator.js, and the files done with out of the queue.
	 */
	function qiPart( d ) {
		var ui = d.ui,
			category = queueOf( d, 'qi' ),
			nominated = [],
			refused = [],
			remaining = null,
			used = null;
		function at( frac, status ) {
			ui.progress( 'qi', frac, status );
		}
		at( 0, 'Esperando a commons-nominator.js…' );
		return d.nominator().then( function ( nominator ) {
			// The day's five are Commons' own and nominateQueue counts them;
			// an option can only ask for fewer.
			var cap = nominator.dailyCap || 5,
				most = capped( d.options.qiMax, cap );
			function round( cont ) {
				at( 0.05, 'Leyendo la cola ' + category + '…' );
				return listQueue( d.api, category, cont ).then( function ( page ) {
					if ( !page.titles.length ) {
						return null;
					}
					return nominator.nominateQueue( page.titles, d.api, {
						dryRun: d.dryRun,
						max: remaining !== null ? remaining : most < cap ? most : undefined,
						onProgress: function ( ev ) {
							if ( ev.kind === 'cap' && used === null ) {
								used = ev.used;
								ui.log( 'ℹ', 'QI: hoy llevas ' + ev.used + ' de ' + cap + ' nominaciones; ' +
									( ev.used >= cap ? 'no queda ninguna.' : 'quedan ' + ( cap - ev.used ) + '.' ) +
									( most < cap ? ' Tope de esta pasada: ' + most + '.' : '' ) );
							} else if ( ev.kind === 'picked' ) {
								at( 0.15 + 0.5 * ev.count / ev.left, 'Elegida ' + ev.count + ' de ' + ev.left + ': ' + ev.title );
							} else if ( ev.kind === 'refused' ) {
								at( 0.15, 'Revisando la cola…' );
							} else if ( ev.kind === 'writing' ) {
								at( 0.65, 'Escribiendo ' + plural( ev.count, 'nominación', 'nominaciones' ) +
									' en la lista de candidatas…' );
							}
						}
					} ).then( function ( r ) {
						var got = d.dryRun ? r.picked : r.done;
						nominated = nominated.concat( got );
						refused = refused.concat( r.refused );
						remaining = ( remaining === null ? r.left : remaining ) - got.length;
						if ( remaining > 0 && page.cont && !d.shouldStop() ) {
							return round( page.cont );
						}
						return null;
					} );
				} );
			}
			return round( null );
		} ).then( function () {
			nominated.forEach( function ( t ) {
				ui.log( '✓', d.dryRun ? 'Se nominaría a QI (ensayo)' : 'Nominada a QI', t );
			} );
			var out = nominated.map( function ( t ) {
				return { title: t, why: 'Nominated for QI' };
			} );
			refused.forEach( function ( r ) {
				var why = leavesQueue( r.code );
				if ( why ) {
					out.push( { title: r.title, why: why } );
					ui.log( '→', ( r.code === 'qi' ? 'Ya es QI' : 'Ya está en la lista de candidatas' ) +
						( d.dryRun ? ': saldría de la cola (ensayo)' : ': sale de la cola' ), r.title );
				} else {
					ui.log( '⚠', 'Se queda en la cola: ' + r.why, r.title );
				}
			} );
			if ( !nominated.length && !refused.length ) {
				ui.log( 'ℹ', used === null ? 'QI: la cola ' + category + ' está vacía.' : 'QI: nada que nominar hoy.' );
			}
			var taken = 0,
				i = 0;
			function next() {
				if ( i >= out.length ) {
					return Promise.resolve();
				}
				if ( d.shouldStop() ) {
					ui.log( '→', plural( out.length - i, 'archivo sigue', 'archivos siguen' ) +
						' en la cola: detenido antes de sacarlos. Saldrán en la próxima pasada.' );
					return Promise.resolve();
				}
				var item = out[ i++ ];
				at( 0.7 + 0.3 * ( i - 1 ) / out.length,
					( d.dryRun ? 'Saldría de la cola: ' : 'Sacando de la cola: ' ) + item.title );
				if ( d.dryRun ) {
					return next();
				}
				return takeOutOfQueue( d.api, item.title, category, item.why ).then( function ( r ) {
					if ( r.done ) {
						taken++;
					} else {
						ui.log( '⚠', 'No salió de la cola: ' + r.skipped, item.title );
					}
				}, function ( err ) {
					var ended = sessionEnded( err );
					if ( !ended && errorCode( err ) !== 'ratelimited' ) {
						ui.log( '✗', 'No salió de la cola: ' + message( err ), item.title );
						return;
					}
					// Every file after this one would fail the same way.
					ui.log( '⚠', plural( out.length - i + 1, 'archivo sigue', 'archivos siguen' ) + ' en la cola: ' +
						( ended ? 'la sesión terminó.' : 'Commons pidió más calma entre ediciones.' ) +
						' Saldrán en la próxima pasada.' );
					if ( ended ) {
						throw err;
					}
					i = out.length;
				} ).then( function () {
					return i < out.length ? pause( d.pauseMs === undefined ? EDIT_PAUSE_MS : d.pauseMs ) : null;
				} ).then( next );
			}
			return next().then( function () {
				return 'QI: ' + plural( nominated.length, 'nominada', 'nominadas' ) +
					( d.dryRun ? ' (ensayo)' : ', ' + plural( taken, 'archivo salió', 'archivos salieron' ) + ' de la cola' ) + '.';
			} );
		} );
	}

	/**
	 * Valued image candidates: the head of "Category:Next VI Nominations by
	 * <you>", through commons-nominator.js, each with the scope its
	 * pre-analysis found, and the files done with out of the queue. Says
	 * nothing when the queue is empty, which it is for anyone who never
	 * filled it.
	 */
	function viPart( d ) {
		var ui = d.ui,
			category = queueOf( d, 'vi' );
		function at( frac, status ) {
			ui.progress( 'vi', frac, status );
		}
		at( 0, 'Leyendo la cola ' + category + '…' );
		return listQueue( d.api, category, null ).then( function ( page ) {
			if ( !page.titles.length ) {
				return null;
			}
			return d.nominator().then( function ( nominator ) {
				if ( typeof nominator.nominateVicQueue !== 'function' ) {
					ui.log( 'ℹ', 'VI: esta versión de commons-nominator.js no nomina a VI desde la cola.' );
					return null;
				}
				return nominator.nominateVicQueue( page.titles, d.api, {
					dryRun: d.dryRun,
					max: typeof d.options.viMax === 'number' ? d.options.viMax : undefined,
					onProgress: function ( ev ) {
						if ( ev.kind === 'cap' ) {
							ui.log( 'ℹ', 'VI: hoy llevas ' + ev.today + ' de ' + ev.perDay + ' y esta semana ' + ev.week +
								' de ' + ev.perWeek + '; ' + ( ev.left ? plural( ev.left, 'queda', 'quedan' ) + ' hoy.' :
								'no queda ninguna hoy.' ) );
						} else if ( ev.kind === 'picked' ) {
							at( 0.1 + 0.3 * ev.count / ev.left, 'Elegida ' + ev.count + ' de ' + ev.left + ': ' + ev.title );
						} else if ( ev.kind === 'refused' ) {
							at( 0.1, 'Revisando la cola…' );
						} else if ( ev.kind === 'nominated' ) {
							at( 0.6, 'Nominada a VI: ' + ev.title );
						}
					}
				} ).then( function ( r ) {
					return finishVi( d, category, r, at );
				} );
			} );
		} );
	}

	function finishVi( d, category, r, at ) {
		var ui = d.ui,
			nominated = d.dryRun ? r.picked : r.done,
			out = nominated.map( function ( t ) {
				ui.log( '✓', ( d.dryRun ? 'Se nominaría a VI (ensayo)' : 'Nominada a VI' ) +
					( r.scopes && r.scopes[ t ] ? ', ámbito ' + r.scopes[ t ] : '' ), t );
				return { title: t, why: 'Nominated for VI' };
			} ),
			taken = 0,
			i = 0;
		r.refused.forEach( function ( x ) {
			var why = leavesViQueue( x.code );
			if ( why ) {
				out.push( { title: x.title, why: why } );
				ui.log( '→', why + ( d.dryRun ? ': saldría de la cola (ensayo)' : ': sale de la cola' ), x.title );
			} else {
				ui.log( '⚠', 'Se queda en la cola de VI: ' + x.why, x.title );
			}
		} );
		function next() {
			if ( i >= out.length || d.dryRun ) {
				return Promise.resolve();
			}
			if ( d.shouldStop() ) {
				ui.log( '→', plural( out.length - i, 'archivo sigue', 'archivos siguen' ) +
					' en la cola de VI: detenido antes de sacarlos. Saldrán en la próxima pasada.' );
				return Promise.resolve();
			}
			var item = out[ i++ ];
			at( 0.7 + 0.3 * ( i - 1 ) / out.length, 'Sacando de la cola: ' + item.title );
			return takeOutOfQueue( d.api, item.title, category, item.why ).then( function ( res ) {
				if ( res.done ) {
					taken++;
				} else {
					ui.log( '⚠', 'No salió de la cola: ' + res.skipped, item.title );
				}
			}, function ( err ) {
				if ( sessionEnded( err ) ) {
					throw err;
				}
				ui.log( '✗', 'No salió de la cola: ' + message( err ), item.title );
			} ).then( function () {
				return i < out.length ? pause( d.pauseMs === undefined ? EDIT_PAUSE_MS : d.pauseMs ) : null;
			} ).then( next );
		}
		return next().then( function () {
			return 'VI: ' + plural( nominated.length, 'nominada', 'nominadas' ) +
				( d.dryRun ? ' (ensayo)' : ', ' + plural( taken, 'archivo salió', 'archivos salieron' ) + ' de la cola' ) + '.';
		} );
	}

	/**
	 * Your categories: every picture whose promotion notice is in a section
	 * about to be archived goes into your own category of its kind, before the
	 * section leaves the talk page. The work is commons-promotion-filer.js's,
	 * with its rule: only a picture the page says is yours, and only into a
	 * category that is there already.
	 */
	var KIND_NAME = { qi: 'QI', fp: 'FP', vi: 'VI' };

	function filePart( d ) {
		var ui = d.ui,
			talk = 'User talk:' + d.user;
		// Nothing is cleared until this part says so: if it fails half way,
		// the talk part moves nothing.
		d.cleared = [];
		ui.progress( 'file', 0.05, 'Buscando avisos de promoción…' );
		return readPage( d.api, talk ).then( function ( page ) {
			var cut = noticeSections( page.text );
			if ( !KINDS.some( function ( kind ) {
				return cut.moved[ kind ].length;
			} ) ) {
				return null;
			}
			// By kind: a picture filed as one is not filed as the other.
			var settled = { qi: {}, fp: {}, vi: {} };
			function clear( kind ) {
				cut.moved[ kind ].forEach( function ( section ) {
					var names = filer.filesInNotices( section, filer.templates[ kind ] );
					if ( names.every( function ( n ) {
						return settled[ kind ][ n ];
					} ) ) {
						d.cleared.push( section.replace( /\s+$/, '' ) );
					}
				} );
			}
			var filer;
			return d.filer().then( function ( offered ) {
				filer = offered;
				return ownCategories( d, filer ).then( function ( mine ) {
					var cats = mine.own,
						lines = [],
						chain = Promise.resolve();
					KINDS.forEach( function ( kind, n ) {
						var files = cut.moved[ kind ].length ?
							filer.filesInNotices( cut.moved[ kind ].join( '\n\n' ), filer.templates[ kind ] ) : [];
						if ( !files.length ) {
							clear( kind );
							return;
						}
						if ( !cats[ kind ] ) {
							ui.log( '⚠', KIND_NAME[ kind ] + ( mine.absent[ kind ] ?
								': la categoría elegida no existe (' + mine.absent[ kind ] + '); ' :
								': no tienes categoría propia de este tipo; ' ) +
								plural( files.length, 'aviso se queda', 'avisos se quedan' ) + ' en tu discusión.' );
							return;
						}
						chain = chain.then( function () {
							if ( d.shouldStop() ) {
								return null;
							}
							ui.progress( 'file', ( n + 0.2 ) / KINDS.length, KIND_NAME[ kind ] + ': revisando ' +
								plural( files.length, 'foto', 'fotos' ) + '…' );
							return filer.fileOwnPromotions( d.api, {
								user: d.user, files: files, category: cats[ kind ], dryRun: d.dryRun,
								kind: kind,
								// Not offered by the versions before December 2026.
								facts: filer.noticeFacts &&
									filer.noticeFacts( cut.moved[ kind ].join( '\n\n' ) )[ kind ],
								shouldStop: d.shouldStop,
								pauseMs: d.pauseMs,
								onProgress: function ( ev ) {
									if ( ev.kind === 'written' ) {
										ui.progress( 'file', ( n + 0.6 ) / KINDS.length, 'En ' + cats[ kind ] + ': ' + ev.title );
									}
								}
							} ).then( function ( r ) {
								var put = d.dryRun ? r.file : r.written;
								// Settled: in the category now or before, not yours,
								// or deleted. A write that failed is not, and its
								// notice stays on the talk page for the next run.
								[ put, r.filed, r.notYours, r.gone ].forEach( function ( list ) {
									list.forEach( function ( now ) {
										( r.noticeOf[ now ] || [ now ] ).forEach( function ( was ) {
											settled[ kind ][ was ] = true;
										} );
									} );
								} );
								clear( kind );
								put.forEach( function ( t ) {
									ui.log( '✓', ( d.dryRun ? 'Iría a ' : 'Archivada en ' ) + cats[ kind ] +
										( d.dryRun ? ' (ensayo)' : '' ), t );
								} );
								( r.marked || [] ).forEach( function ( x ) {
									ui.log( '✓', ( d.dryRun ? 'Llevaría ' : 'Lleva ' ) + ( x.kinds.length > 1 ?
										x.kinds.map( function ( k ) {
											return KIND_NAME[ k ];
										} ).join( ' + ' ) + ' en una sola {{Assessments}}' :
										'la plantilla de ' + KIND_NAME[ x.kinds[ 0 ] ] ) +
										( d.dryRun ? ' (ensayo)' : '' ), x.title );
								} );
								r.notYours.forEach( function ( t ) {
									ui.log( '→', KIND_NAME[ kind ] + ': no se archiva, la página no dice que sea tuya', t );
								} );
								r.failed.forEach( function ( x ) {
									ui.log( '✗', KIND_NAME[ kind ] + ': no se pudo escribir (' + x.why + ')', x.title );
								} );
								if ( !put.length && !r.filed.length ) {
									return;
								}
								lines.push( KIND_NAME[ kind ] + ' ' + put.length + ( r.filed.length ?
									' (+' + r.filed.length + ' ya estaban)' : '' ) );
							} );
						} );
					} );
					return chain.then( function () {
						return lines.length ? 'Categorías: ' + lines.join( ', ' ) +
							( d.dryRun ? ' (ensayo).' : '.' ) : null;
					} );
				} );
			} );
		} );
	}

	/** The talk page: the promotion sections, to their archives. */
	function talkPart( d ) {
		var ui = d.ui,
			pages = archivePages( d.user );
		ui.progress( 'talk', 0.05, 'Leyendo tu página de discusión…' );
		return archiveNotices( d.api, {
			user: d.user,
			pages: pages,
			dryRun: d.dryRun,
			only: d.cleared || [],
			onProgress: function ( ev ) {
				if ( ev.kind === 'read' ) {
					ui.progress( 'talk', 0.3, 'Archivando avisos…' );
				} else if ( ev.kind === 'archived' ) {
					ui.progress( 'talk', 0.3 + 0.2 * ( KINDS.indexOf( ev.what ) + 1 ),
						( d.dryRun ? 'Iría a ' : 'Escrito ' ) + ev.title );
				} else if ( ev.kind === 'saved' ) {
					ui.progress( 'talk', 0.95, 'Discusión guardada' );
				}
			}
		} ).then( function ( r ) {
			KINDS.forEach( function ( kind ) {
				if ( r.sections[ kind ] ) {
					ui.log( '✓', ( d.dryRun ? 'Se archivarían ' : 'Archivados ' ) +
						plural( r[ kind ].length, 'aviso ' + kind.toUpperCase(), 'avisos ' + kind.toUpperCase() ) +
						' en ' + plural( r.sections[ kind ], 'sección', 'secciones' ) +
						( d.dryRun ? ' (ensayo)' : '' ), r.written[ kind ] || pages[ kind ] );
				}
			} );
			if ( r.left.length ) {
				ui.log( '⚠', plural( r.left.length, 'aviso se queda', 'avisos se quedan' ) +
					' en tu discusión: están dentro de una conversación, no en una sección propia.' );
			}
			if ( r.held ) {
				ui.log( '⚠', plural( r.held, 'sección de promoción se queda', 'secciones de promoción se quedan' ) +
					' en tu discusión: sus fotos no se pudieron archivar en tu categoría. Se reintenta en la próxima pasada.' );
			}
			if ( r.missing ) {
				ui.log( '⚠', plural( r.missing, 'sección cambió', 'secciones cambiaron' ) +
					' mientras se archivaba: el archivo tiene la copia de antes del cambio y tu discusión ' +
					'se quedó como está ahora. Revísala.' );
			}
			if ( !r.sections.qi && !r.sections.fp && !r.sections.vi && !r.held ) {
				ui.log( 'ℹ', 'Discusión: no hay avisos QI, FP ni VI que archivar.' );
			}
			// The kinds that had notices; QI and FP are always said, as before VI
			// was one of them, so a quiet day still reads as "0 and 0".
			var said = KINDS.filter( function ( kind ) {
					return kind !== 'vi' || r.vi.length;
				} ).map( function ( kind ) {
					var name = kind.toUpperCase();
					return plural( r[ kind ].length, 'aviso ' + name, 'avisos ' + name );
				} ),
				last = said.pop();
			return 'Discusión: ' + said.join( ', ' ) + ' y ' + last +
				( d.dryRun ? ' por archivar (ensayo).' : ' archivados.' );
		} );
	}

	/** `titles` in requests of fifty, one after the other: { title: page }. */
	function readMany( api, titles, params ) {
		var out = {},
			at = 0;
		function next() {
			if ( at >= titles.length ) {
				return Promise.resolve( out );
			}
			var q = { action: 'query', titles: titles.slice( at, at + 50 ).join( '|' ), formatversion: 2 };
			Object.keys( params ).forEach( function ( k ) {
				q[ k ] = params[ k ];
			} );
			at += 50;
			return settle( api.get( q ) ).then( function ( res ) {
				( ( res && res.query && res.query.pages ) || [] ).forEach( function ( p ) {
					out[ p.title ] = p;
				} );
				return next();
			} );
		}
		return next();
	}

	function contentOf( page ) {
		var rev = page && !page.missing && page.revisions && page.revisions[ 0 ];
		return ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '';
	}

	var CONTENT = { prop: 'revisions', rvprop: 'content', rvslots: 'main' };

	/** The files of a category, all of them. */
	function wholeQueue( api, category ) {
		function more( cont, got ) {
			return listQueue( api, category, cont ).then( function ( page ) {
				got = got.concat( page.titles );
				return page.cont ? more( page.cont, got ) : got;
			} );
		}
		return more( null, [] );
	}

	/**
	 * The Featured Picture queue: a picture that is one already leaves it, as
	 * the other two queues do with theirs. Nothing is nominated from it. The
	 * picture and its gallery are the photographer's choice.
	 */
	function queuePart( d ) {
		var ui = d.ui,
			category = queueOf( d, 'fp' ),
			taken = 0,
			filer;
		ui.progress( 'queue', 0, 'Leyendo la cola ' + category + '…' );
		return d.filer().then( function ( offered ) {
			filer = offered;
			if ( typeof filer.awards !== 'function' ) {
				ui.log( 'ℹ', 'Cola FP: esta versión de commons-promotion-filer.js no dice qué premios lleva una página.' );
				return [];
			}
			return wholeQueue( d.api, category );
		} ).then( function ( titles ) {
			if ( !titles.length ) {
				return null;
			}
			return readMany( d.api, titles, CONTENT ).then( function ( pages ) {
				var out = titles.filter( function ( t ) {
						return filer.awards( contentOf( pages[ t ] ) ).fp;
					} ).slice( 0, capped( d.options.queueMax, CAP_LIMIT, QUEUE_CAP ) ),
					i = 0;
				function next() {
					if ( i >= out.length || d.shouldStop() ) {
						return Promise.resolve();
					}
					var title = out[ i++ ];
					ui.progress( 'queue', 0.5 + 0.5 * i / out.length, title );
					if ( d.dryRun ) {
						ui.log( '→', 'Ya es FP: saldría de la cola (ensayo)', title );
						return next();
					}
					return takeOutOfQueue( d.api, title, category, 'Already a Featured Picture' ).then( function ( r ) {
						if ( r.done ) {
							taken++;
							ui.log( '→', 'Ya es FP: sale de la cola', title );
						} else {
							ui.log( '⚠', 'No salió de la cola de FP: ' + r.skipped, title );
						}
						return pause( d.pauseMs === undefined ? EDIT_PAUSE_MS : d.pauseMs );
					} ).then( next );
				}
				return next().then( function () {
					return out.length ? 'Cola FP: ' + ( d.dryRun ? plural( out.length, 'saldría', 'saldrían' ) + ' (ensayo).' :
						plural( taken, 'archivo salió', 'archivos salieron' ) + ', ya son FP.' ) : null;
				} );
			} );
		} );
	}

	/** Whether an entity's statements hold this assessment already. */
	function hasAssessment( entity, item ) {
		var list = ( ( entity && ( entity.statements || entity.claims ) ) || {} ).P6731 || [];
		return list.some( function ( c ) {
			var v = c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
			return !!v && ( v.id === item || 'Q' + v[ 'numeric-id' ] === item );
		} );
	}

	/** The statement "Commons quality assessment" with one value, with no date: none is known for certain. */
	function assessmentClaim( item ) {
		return {
			mainsnak: { snaktype: 'value', property: 'P6731', datatype: 'wikibase-item', datavalue: {
				type: 'wikibase-entityid',
				value: { 'entity-type': 'item', 'numeric-id': Number( item.slice( 1 ) ), id: item }
			} },
			type: 'statement',
			rank: 'normal'
		};
	}

	/**
	 * What your promoted pictures were promoted to, in their structured data.
	 *
	 * Only adds. The search says which files may lack the statement, and it
	 * runs behind, so everything is read again before writing: the file is in
	 * your category of that kind, you uploaded the version it shows, its page
	 * carries that award now, and the statement is not there. What cannot be
	 * read is not written.
	 */
	function sdcPart( d ) {
		var ui = d.ui,
			left = capped( d.options.sdcMax, CAP_LIMIT, SDC_CAP ),
			by = { qi: 0, fp: 0, vi: 0 },
			filer;
		function one( kind, page ) {
			var item = ASSESSMENT[ kind ],
				id = 'M' + page.pageid;
			return settle( d.api.get( { action: 'wbgetentities', ids: id, props: 'info|claims', formatversion: 2 } ) )
				.then( function ( res ) {
					var entity = res && res.entities && res.entities[ id ];
					// With no entity in the answer nothing is known, and
					// nothing is written; one that says missing is empty.
					if ( !entity || hasAssessment( entity, item ) ) {
						return;
					}
					left--;
					by[ kind ]++;
					if ( d.dryRun ) {
						ui.log( '✓', 'Se añadiría ' + KIND_NAME[ kind ] + ' a sus datos estructurados (ensayo)', page.title );
						return;
					}
					return settle( d.api.postWithToken( 'csrf', {
						action: 'wbeditentity', id: id, baserevid: page.lastrevid, assert: 'user', formatversion: 2,
						data: JSON.stringify( { claims: [ assessmentClaim( item ) ] } ),
						summary: 'Commons quality assessment: ' + ASSESSMENT_NAME[ kind ] + VIA
					} ) ).then( function ( saved ) {
						if ( !saved || !saved.success ) {
							throw new Error( 'los datos estructurados de ' + page.title + ' no se guardaron' );
						}
						ui.log( '✓', KIND_NAME[ kind ] + ' añadido a sus datos estructurados', page.title );
						return pause( d.pauseMs === undefined ? SDC_PAUSE_MS : d.pauseMs );
					}, function ( err ) {
						by[ kind ]--;
						// These would fail for every file after it as well.
						if ( sessionEnded( err ) || /^(ratelimited|permissiondenied|maxlag|blocked)$/.test( errorCode( err ) ) ) {
							throw err;
						}
						ui.log( '✗', 'Datos estructurados: ' + message( err ), page.title );
					} );
				} );
		}
		function ofKind( kind, category ) {
			if ( !category || left <= 0 || d.shouldStop() ) {
				return null;
			}
			var cat = 'Category:' + category.replace( /^Category:/, '' );
			ui.progress( 'sdc', KINDS.indexOf( kind ) / 3, KIND_NAME[ kind ] + ': buscando datos estructurados que faltan…' );
			return settle( d.api.get( {
				action: 'query', list: 'search', srnamespace: 6, srlimit: 50, srprop: '', formatversion: 2,
				srsearch: 'incategory:"' + cat.slice( 9 ) + '" -haswbstatement:P6731=' + ASSESSMENT[ kind ]
			} ) ).then( function ( res ) {
				var titles = ( ( res && res.query && res.query.search ) || [] ).map( function ( s ) {
					return s.title;
				} );
				return titles.length ? readMany( d.api, titles, {
					prop: 'revisions|info|imageinfo|categories', rvprop: 'content', rvslots: 'main',
					iiprop: 'user', clcategories: cat, cllimit: 50
				} ).then( function ( pages ) {
					return titles.map( function ( t ) {
						return pages[ t ];
					} );
				} ) : [];
			} ).then( function ( pages ) {
				pages = pages.filter( function ( p ) {
					return p && !p.missing && !p.redirect && p.pageid && p.lastrevid &&
						( p.categories || [] ).length && p.imageinfo && p.imageinfo[ 0 ] &&
						p.imageinfo[ 0 ].user === d.user && filer.awards( contentOf( p ) )[ kind ];
				} );
				return pages.reduce( function ( chain, p ) {
					return chain.then( function () {
						return left > 0 && !d.shouldStop() ? one( kind, p ) : null;
					} );
				}, Promise.resolve() );
			} );
		}
		return d.filer().then( function ( offered ) {
			filer = offered;
			if ( typeof filer.awards !== 'function' ) {
				ui.log( 'ℹ', 'Datos estructurados: hace falta una versión más nueva de commons-promotion-filer.js.' );
				return null;
			}
			return ownCategories( d, filer ).then( function ( mine ) {
				var cats = mine.own;
				return KINDS.reduce( function ( chain, kind ) {
					return chain.then( function () {
						return ofKind( kind, cats[ kind ] );
					} );
				}, Promise.resolve() );
			} ).then( function () {
				var n = by.qi + by.fp + by.vi;
				return n ? 'Datos estructurados: ' + KINDS.map( function ( kind ) {
					return KIND_NAME[ kind ] + ' ' + by[ kind ];
				} ).join( ', ' ) + ( d.dryRun ? ' (ensayo).' : '.' ) : null;
			} );
		} );
	}

	/**
	 * Your lines on the Quality image list that want a look: declined, under
	 * discussion, or still open with something written under them.
	 *
	 * The nominator is the last user linked before the first date, which is
	 * where the signature is: a description can link somebody before it. A line that cannot be read is not told about.
	 *
	 * @return {Object[]} { title, state, said }
	 */
	function qicNews( wikitext, user ) {
		var out = [];
		String( wikitext || '' ).split( '\n' ).forEach( function ( line ) {
			var m = /^\s*(File:[^|\n]+?)\s*\|\s*\{\{\s*\/(Nomination|Decline|Discuss)\s*\|(.*)$/i.exec( line );
			if ( !m ) {
				return;
			}
			var who = /.*\[\[\s*User:([^|\]\/#]+)/i.exec( m[ 3 ].split( '(UTC)' )[ 0 ] ),
				state = m[ 2 ].toLowerCase(),
				cut = m[ 3 ].search( /\(UTC\)[^|]*\|/ ),
				said = cut === -1 ? '' : plainWords( m[ 3 ].slice( cut ).replace( /^\(UTC\)[^|]*\|/, '' ) );
			if ( !who || who[ 1 ].replace( /_/g, ' ' ).trim() !== user || ( state === 'nomination' && !said ) ) {
				return;
			}
			out.push( { title: m[ 1 ].replace( /_/g, ' ' ), state: state, said: said } );
		} );
		return out;
	}

	/** The words of a comment, for one line of a report. */
	function plainWords( text ) {
		var t = String( text || '' ).replace( /<[^>]*>/g, ' ' )
			.replace( /\{\{\s*([^{}|]*)(?:\|[^{}]*)?\}\}/g, '($1)' )
			.replace( /\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1' )
			.replace( /'{2,}/g, '' ).replace( /\}\}\s*$/, '' ).replace( /\s+/g, ' ' ).trim();
		return t.length > 160 ? t.slice( 0, 159 ) + '…' : t;
	}

	/** Your Valued image candidates under discussion or opposed. */
	function vicNews( pages, user ) {
		return Object.keys( pages ).map( function ( title ) {
			var text = contentOf( pages[ title ] ),
				who = /\|\s*nominator\s*=[^\n]*?\[\[\s*User:([^|\]\/#]+)/i.exec( text ),
				state = /\|\s*status\s*=\s*(\w+)/i.exec( text );
			return who && state && who[ 1 ].replace( /_/g, ' ' ).trim() === user &&
				/^(discussed|opposed|undecided)$/i.test( state[ 1 ] ) ?
				{ title: title, state: state[ 1 ].toLowerCase() } : null;
		} ).filter( Boolean );
	}

	var STATE = { decline: 'rechazada', discuss: 'en discusión', nomination: 'con comentario',
		discussed: 'en discusión', opposed: 'con voto en contra', undecided: 'sin decidir' };

	/**
	 * What only you can settle, said and not touched: nothing here writes.
	 * One thing that cannot be read does not silence the others.
	 */
	function reportPart( d ) {
		var ui = d.ui,
			count = 0,
			unread = 0;
		function tell( text, title ) {
			count++;
			ui.log( '👁', text, title );
		}
		function qic() {
			return readPage( d.api, QIC_LIST ).then( function ( page ) {
				qicNews( page.text, d.user ).forEach( function ( x ) {
					tell( 'QI ' + STATE[ x.state ] + ( x.said ? ': ' + x.said : '' ), x.title );
				} );
			} );
		}
		function vic() {
			return readPage( d.api, VIC_LIST ).then( function ( page ) {
				var names = [],
					re = /^\s*\|\s*([^|{}=\n]+\.\w{3,4})\s*$/gm,
					m;
				while ( ( m = re.exec( page.text ) ) ) {
					names.push( VIC_BASE + m[ 1 ].replace( /_/g, ' ' ).trim() );
				}
				return readMany( d.api, names, CONTENT );
			} ).then( function ( pages ) {
				vicNews( pages, d.user ).forEach( function ( x ) {
					tell( 'VI ' + STATE[ x.state ], x.title );
				} );
			} );
		}
		function slots() {
			return d.nominator().then( function ( nominator ) {
				return typeof nominator.freeFpcSlots === 'function' ? nominator.freeFpcSlots( d.user, d.api ) : 0;
			} ).then( function ( free ) {
				if ( free > 0 ) {
					tell( 'FP: ' + plural( free, 'puesto libre', 'puestos libres' ) + ' para nominar desde tu cola',
						queueOf( d, 'fp' ) );
				}
			} );
		}
		/** The newest uploads, for tags that ask for something and categories that do not exist. */
		function uploads() {
			var at = 0,
				red = {};
			function round( cont ) {
				var q = {
					action: 'query', generator: 'allimages', gaiuser: d.user, gaisort: 'timestamp', gaidir: 'descending',
					gailimit: 50, prop: 'templates|categories', tltemplates: TAGS.join( '|' ), tllimit: 'max',
					clshow: '!hidden', cllimit: 'max', formatversion: 2
				};
				Object.keys( cont || {} ).forEach( function ( k ) {
					q[ k ] = cont[ k ];
				} );
				return settle( d.api.get( q ) ).then( function ( res ) {
					( ( res && res.query && res.query.pages ) || [] ).forEach( function ( p ) {
						( p.templates || [] ).forEach( function ( t ) {
							tell( 'lleva {{' + t.title.replace( /^Template:/, '' ) + '}}', p.title );
						} );
						( p.categories || [] ).forEach( function ( c ) {
							( red[ c.title ] = red[ c.title ] || [] ).push( p.title );
						} );
					} );
					var more = res && res[ 'continue' ];
					return more && ++at < UPLOAD_ROUNDS && !d.shouldStop() ? round( more ) : null;
				} );
			}
			return round( null ).then( function () {
				return readMany( d.api, Object.keys( red ), { prop: 'info' } );
			} ).then( function ( pages ) {
				Object.keys( pages ).forEach( function ( c ) {
					if ( pages[ c ].missing && red[ c ] ) {
						tell( 'categoría que no existe, en ' + plural( red[ c ].length, 'foto', 'fotos' ) + ' (' +
							red[ c ][ 0 ] + ')', c );
					}
				} );
			} );
		}
		var looks = [ [ 'QI', qic, 'qi' ], [ 'VI', vic, 'vi' ], [ 'FP', slots, 'fp' ],
			[ 'subidas recientes', uploads, 'uploads' ] ].filter( function ( look ) {
			return ( d.options.report || {} )[ look[ 2 ] ] !== false;
		} );
		if ( !looks.length ) {
			return null;
		}
		return looks.reduce( function ( chain, look, i ) {
				return chain.then( function () {
					if ( d.shouldStop() ) {
						return null;
					}
					ui.progress( 'report', i / looks.length, 'Informe: ' + look[ 0 ] + '…' );
					return look[ 1 ]().then( null, function ( err ) {
						if ( sessionEnded( err ) ) {
							throw err;
						}
						unread++;
						ui.log( '⚠', 'Informe, ' + look[ 0 ] + ': no se pudo leer (' + message( err ) + ')' );
					} );
				} );
			}, Promise.resolve() ).then( function () {
				// "Nothing" is only said when all of it was read, and a
				// part that read nothing has not finished.
				if ( unread && !count ) {
					throw new Error( 'no se pudo leer ' + ( unread === looks.length ? 'nada' : 'todo' ) );
				}
				return 'Informe: ' + ( count ? plural( count, 'cosa', 'cosas' ) + ' para mirar.' : 'nada que mirar.' );
			} );
	}

	/** The API as one part sees it: given up, that part writes no more. */
	function fenced( api, over ) {
		var f = Object.create( api );
		[ 'post', 'postWithToken', 'postWithEditToken' ].forEach( function ( name ) {
			f[ name ] = function () {
				if ( over() ) {
					throw new Error( 'the part that asked for this edit was given up' );
				}
				return api[ name ].apply( api, arguments );
			};
		} );
		return f;
	}

	/**
	 * The parts, one after the other. A part that fails is reported and
	 * the next one still runs, unless the session has ended.
	 *
	 * @param {Object} d { api, user, archiver(), nominator(), filer(), ui, dryRun, shouldStop(),
	 *  parts: names of the parts to run (when absent, all but the OPTIONAL),
	 *  guard( name ): a promise that fails when the part has to be given up,
	 *   for a caller with nobody to notice that it hangs,
	 *  options: what the router's panel can change, each with its usual value
	 *   when absent: { qiMax, viMax, queueMax, sdcMax: at most this many a run,
	 *   queues, categories: { qi, vi, fp }: the names nominated from, and the
	 *   ones your promoted pictures are filed in, report: { qi, vi, fp, uploads }:
	 *   false leaves that look out },
	 *  pauseMs: between two edits of file pages }
	 * @return {Promise<string[]>} One line of summary per part that ran
	 */
	function runSweep( d ) {
		var lines = [],
			parts = { fpc: fpcPart, qi: qiPart, vi: viPart, file: filePart, queue: queuePart,
				talk: talkPart, sdc: sdcPart, report: reportPart };
		return PARTS.reduce( function ( chain, name ) {
			return chain.then( function () {
				if ( d.shouldStop() ) {
					return;
				}
				// d.parts: only these, as the router's panel can ask. The talk
				// part on its own moves nothing: it waits for the file part to
				// clear each section, and that part did not run.
				if ( d.parts ? d.parts.indexOf( name ) === -1 : OPTIONAL.indexOf( name ) !== -1 ) {
					return;
				}
				var over = false,
					own = Object.assign( {}, d, {
						options: d.options || {},
						api: d.guard ? fenced( d.api, function () {
							return over;
						} ) : d.api,
						// A part given up writes nothing after the item it was on.
						shouldStop: function () {
							return over || d.shouldStop();
						}
					} );
				return Promise.resolve().then( function () {
					var work = parts[ name ]( own );
					return d.guard ? Promise.race( [ work, d.guard( name ) ] ) : work;
				} ).then( function ( line ) {
					// What the file part cleared is what the talk part may move.
					d.cleared = own.cleared;
					return line;
				}, function ( err ) {
					over = true;
					// Given up half way, it cleared nothing for certain.
					d.cleared = name === 'file' ? [] : own.cleared;
					throw err;
				} ).then( function ( line ) {
					if ( line ) {
						lines.push( line );
					}
				}, function ( err ) {
					d.ui.log( '✗', ( { fpc: 'FPC', qi: 'QI', vi: 'VI', file: 'Categorías',
						queue: 'Cola FP', sdc: 'Datos estructurados', report: 'Informe' }[ name ] || 'Discusión' ) +
						': ' + message( err ) );
					if ( sessionEnded( err ) ) {
						throw err;
					}
				} ).then( function () {
					d.ui.progress( name, 1 );
				} );
			} );
		}, Promise.resolve() ).then( function () {
			return lines;
		} );
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			queueCategory: queueCategory,
			viQueueCategory: viQueueCategory,
			leavesViQueue: leavesViQueue,
			archivePages: archivePages,
			withoutCategory: withoutCategory,
			noticesIn: noticesIn,
			openingNotice: openingNotice,
			noticeSections: noticeSections,
			withoutSections: withoutSections,
			talkSummary: talkSummary,
			byteLength: byteLength,
			pickArchive: pickArchive,
			errorCode: errorCode,
			listQueue: listQueue,
			takeOutOfQueue: takeOutOfQueue,
			appendToArchive: appendToArchive,
			archiveNotices: archiveNotices,
			runSweep: runSweep,
			WEIGHTS: WEIGHTS,
			qicNews: qicNews,
			vicNews: vicNews,
			assessmentClaim: assessmentClaim,
			hasAssessment: hasAssessment
		};
		return;
	}

	if ( !IS_BROWSER || !mw.config.get( 'wgUserName' ) ) {
		return;
	}

	/* --------------------------------------------------------------- UI */

	var user = mw.config.get( 'wgUserName' ),
		dryRun = /[?&]sweepdry=1(?:&|$)/.test( location.search ),
		running = false,
		apis = {};

	/**
	 * The API another script offers through mw.hook. The scripts this one
	 * needs are loaded by common.js on every page, and mw.hook remembers what
	 * was fired before the wait began, so only a script that is missing, or
	 * an older version that offers nothing, makes this wait run out.
	 */
	function need( hook, page ) {
		if ( !apis[ hook ] ) {
			apis[ hook ] = new Promise( function ( resolve, reject ) {
				var got = false;
				mw.hook( hook ).add( function ( offered ) {
					if ( !got ) {
						got = true;
						resolve( offered );
					}
				} );
				setTimeout( function () {
					if ( !got ) {
						reject( new Error( page + ' no respondió. ¿Está en tu common.js, y publicada la versión ' +
							'que ofrece su trabajo a otros scripts?' ) );
					}
				}, API_WAIT_MS );
			} );
			apis[ hook ].then( null, function () {
				delete apis[ hook ];
			} );
		}
		return apis[ hook ];
	}

	var CSS = [
		'.csw-panel { position:fixed; right:16px; bottom:16px; z-index:1000; width:min(460px, calc(100vw - 32px));',
		'  max-height:70vh; display:flex; flex-direction:column; box-sizing:border-box; padding:12px 14px;',
		'  background:var(--background-color-base, #fff); color:var(--color-base, #202122);',
		'  border:1px solid var(--border-color-base, #a2a9b1); border-radius:6px;',
		'  box-shadow:0 4px 16px rgba(0,0,0,.25); font-size:13px; line-height:1.4; }',
		'.csw-head { display:flex; align-items:center; gap:8px; margin-bottom:8px; }',
		'.csw-title { flex:1; font-weight:bold; }',
		'.csw-head button { cursor:pointer; border:1px solid var(--border-color-base, #a2a9b1); border-radius:4px;',
		'  background:var(--background-color-interactive-subtle, #f8f9fa); color:inherit; padding:2px 10px; }',
		'.csw-head button:disabled { opacity:.5; cursor:default; }',
		'.csw-bar { height:12px; border-radius:6px; overflow:hidden;',
		'  background:var(--background-color-disabled-subtle, #eaecf0); }',
		'.csw-fill { height:100%; width:0; background:var(--background-color-progressive, #36c); transition:width .3s; }',
		'.csw-done .csw-fill { background:var(--background-color-success, #14866d); }',
		'.csw-line { display:flex; gap:8px; margin:6px 0; min-height:1.4em; }',
		'.csw-pct { flex:none; min-width:3.2em; }',
		'.csw-status { flex:1; color:var(--color-subtle, #54595d);',
		'  white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
		'.csw-log { margin:0; padding:0; list-style:none; overflow:auto; flex:1;',
		'  border-top:1px solid var(--border-color-subtle, #c8ccd1); padding-top:6px; }',
		'.csw-log li { margin:2px 0; word-break:break-word; }',
		'.csw-icon { display:inline-block; width:1.4em; }',
		'.csw-summary { margin-top:6px; font-weight:bold; }'
	].join( '\n' );

	function panel() {
		var root = document.createElement( 'div' );
		root.className = 'csw-panel';
		root.setAttribute( 'role', 'dialog' );
		root.setAttribute( 'aria-label', 'Limpieza QI/FP' );
		root.innerHTML = '<div class="csw-head"><span class="csw-title"></span>' +
			'<button type="button" class="csw-stop">Detener</button>' +
			'<button type="button" class="csw-close" aria-label="Cerrar" disabled>×</button></div>' +
			'<div class="csw-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
			'<div class="csw-fill"></div></div>' +
			'<div class="csw-line"><b class="csw-pct">0 %</b><span class="csw-status" aria-live="polite"></span></div>' +
			'<ol class="csw-log"></ol>';
		root.querySelector( '.csw-title' ).textContent = '🧹 Limpieza QI/FP' +
			( dryRun ? ', ensayo: no se escribe nada' : '' );
		document.body.appendChild( root );
		var bar = root.querySelector( '.csw-bar' ),
			fill = root.querySelector( '.csw-fill' ),
			pct = root.querySelector( '.csw-pct' ),
			status = root.querySelector( '.csw-status' ),
			log = root.querySelector( '.csw-log' ),
			shown = 0;
		return {
			root: root,
			progress: function ( part, frac, text ) {
				var before = 0;
				for ( var i = 0; i < PARTS.length && PARTS[ i ] !== part; i++ ) {
					before += WEIGHTS[ PARTS[ i ] ];
				}
				// The bar never goes back: a part that ends early jumps ahead.
				shown = Math.max( shown, Math.min( 1, before + WEIGHTS[ part ] * Math.max( 0, Math.min( 1, frac ) ) ) );
				var n = Math.round( shown * 100 );
				fill.style.width = n + '%';
				pct.textContent = n + ' %';
				bar.setAttribute( 'aria-valuenow', String( n ) );
				if ( text ) {
					status.textContent = text;
					status.title = text;
				}
			},
			log: function ( icon, text, title ) {
				var li = document.createElement( 'li' ),
					mark = document.createElement( 'span' );
				mark.className = 'csw-icon';
				mark.textContent = icon;
				li.appendChild( mark );
				if ( title ) {
					var a = document.createElement( 'a' );
					a.href = mw.util.getUrl( title );
					a.textContent = title.replace( /^Commons:Featured picture candidates\//, '' );
					a.target = '_blank';
					a.rel = 'noopener';
					li.appendChild( a );
					li.appendChild( document.createTextNode( ': ' ) );
				}
				li.appendChild( document.createTextNode( text ) );
				log.appendChild( li );
				log.scrollTop = log.scrollHeight;
			},
			finish: function ( lines, seconds ) {
				root.classList.add( 'csw-done' );
				this.progress( 'report', 1, 'Terminado en ' + ( seconds >= 60 ? Math.floor( seconds / 60 ) + ' min ' : '' ) +
					( seconds % 60 ) + ' s.' );
				var sum = document.createElement( 'div' );
				sum.className = 'csw-summary';
				sum.textContent = lines.join( ' ' );
				root.appendChild( sum );
				// The summary takes room from the log: keep its last lines in view.
				log.scrollTop = log.scrollHeight;
			}
		};
	}

	function guard( e ) {
		e.preventDefault();
		e.returnValue = '';
		return '';
	}

	function start() {
		if ( running ) {
			return;
		}
		running = true;
		// The panel of the previous run, if it is still open.
		Array.prototype.forEach.call( document.querySelectorAll( '.csw-panel' ), function ( old ) {
			old.remove();
		} );
		var ui = panel(),
			stopping = false,
			began = Date.now(),
			stop = ui.root.querySelector( '.csw-stop' ),
			close = ui.root.querySelector( '.csw-close' );
		stop.addEventListener( 'click', function () {
			stopping = true;
			stop.disabled = true;
			stop.textContent = 'Deteniendo…';
		} );
		close.addEventListener( 'click', function () {
			ui.root.remove();
		} );
		window.addEventListener( 'beforeunload', guard );
		console.info( '[commons-sweep] build ' + SCRIPT_VERSION + ', run started' + ( dryRun ? ' (dry run)' : '' ) );
		runSweep( {
			api: new mw.Api(),
			user: user,
			dryRun: dryRun,
			ui: ui,
			shouldStop: function () {
				return stopping;
			},
			archiver: function () {
				return need( 'fpcArchiver.api', 'fpc-archiver.js' );
			},
			nominator: function () {
				return need( 'commonsNominator.api', 'commons-nominator.js' );
			},
			filer: function () {
				return need( 'promotionFiler.api', 'commons-promotion-filer.js' );
			}
		} ).then( function ( lines ) {
			return lines;
		}, function ( err ) {
			ui.log( '✗', sessionEnded( err ) ?
				'Detenido: la sesión terminó (' + message( err ) + '). Vuelve a entrar y pulsa de nuevo.' :
				'Detenido por un error: ' + message( err ) );
			return [];
		} ).then( function ( lines ) {
			running = false;
			window.removeEventListener( 'beforeunload', guard );
			stop.remove();
			close.disabled = false;
			ui.finish( lines.concat( stopping ? [ 'Detenido a petición.' ] : [] ),
				Math.round( ( Date.now() - began ) / 1000 ) );
		} );
	}

	mw.loader.using( [ 'mediawiki.api', 'mediawiki.util' ] ).then( function () {
		mw.util.addCSS( CSS );
		var where = document.getElementById( 'p-views' ) ? 'p-views' :
				document.getElementById( 'p-cactions' ) ? 'p-cactions' : 'p-tb',
			link = mw.util.addPortletLink( where, '#', '🧹 QI/FP' + ( dryRun ? ' (ensayo)' : '' ), 'ca-commons-sweep',
				'Cierra y archiva las FPC listas, nomina a QI y a VI lo primero de tus colas, pone tus fotos ' +
				'promovidas en tus categorías y archiva los avisos QI, FP y VI de tu discusión' + ( dryRun ? '. Ensayo: no escribe nada' : '' ) );
		if ( !link ) {
			return;
		}
		link.addEventListener( 'click', function ( e ) {
			e.preventDefault();
			start();
		} );
		console.info( '[commons-sweep] build ' + SCRIPT_VERSION + ', ready' );
	} );

}() );
// </nowiki>
