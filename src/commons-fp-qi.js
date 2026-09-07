// [[Category:User scripts by Wilfredor|commons-fp-qi]] <nowiki>
/**
 * Featured pictures that were never nominated as quality images.
 *
 * Why this exists
 * ---------------
 * A featured picture has already cleared a higher bar than a quality image
 * asks for, so an FP that is not also a QI is almost always an oversight
 * rather than a judgement. Finding them means opening your featured pictures
 * one at a time and looking for the second assessment, so nobody does it, and
 * the gap accumulates quietly for years.
 *
 * Measured on Category:Featured pictures by User:Wilfredor on 7 September
 * 2026: 212 featured pictures, 128 of them also quality images, 84 not. At
 * the five-a-day nomination cap that is seventeen days of work that nothing
 * on Commons currently surfaces.
 *
 * It reads the category, not a search
 * -----------------------------------
 * The obvious way to ask this question is a CirrusSearch for the assessment
 * template with featured set and quality unset. That is what was tried first
 * and it is wrong: it answered 245 for the same user the category answers 84
 * for. The template is written several ways, so a regex over the wikitext
 * misses quality images whose assessment does not match the pattern, and every
 * miss becomes a file offered for a nomination it already has. The membership
 * of Category:Quality images is maintained by the assessment templates
 * themselves and does not care how they were typed.
 *
 * So the reading is two exact questions rather than one fuzzy one: who is in
 * Category:Featured pictures by User:X, and which of those are also in
 * Category:Quality images. One request answers both for fifty files, because
 * clcategories filters the returned category list down to the single category
 * being asked about, and a file that comes back with no categories array is a
 * file that is not in it.
 *
 * It does not nominate
 * --------------------
 * commons-nominator.js already nominates to QIC, and it already knows the
 * things that make that safe: the five-per-day cap, whether the file is
 * already on the candidate list, whether the image is the current user's own
 * work, and how today's heading is spaced. Re-implementing any of that here
 * would put two copies of one rule in two files that can drift apart, and the
 * rule that would break first is the cap.
 *
 * What this does instead is tell you how many of today's five you have left,
 * read from the same candidate page the nominator writes to, so you do not
 * open twenty candidates for three slots. Each picture links to its file page,
 * where the nominator's own button is.
 *
 * Nothing here writes to any page.
 *
 * A note on eligibility
 * ---------------------
 * Quality images must be the work of a Wikimedian, which holds by construction
 * for your own featured pictures. Photographic reproductions of two-dimensional
 * works of art made by a Wikimedian are eligible too, and the guidelines say so
 * explicitly, so the paintings in the list are not mistakes. What the list
 * cannot judge for you is whether a given picture is worth the nomination, and
 * it deliberately does not try: it shows the picture at a size you can decide
 * from.
 */
( function () {
	'use strict';

	var UI_MODULES = [ 'mediawiki.api', 'mediawiki.util' ],
		// The candidate list the nominator writes to. Read here only to count
		// what is already filed today.
		QIC_PAGE = 'Commons:Quality images candidates/candidate_list',
		// Commons:Quality images candidates: "No more than five images per day
		// can be added by a single nominator."
		DAILY_CAP = 5,
		// Fifty is the title limit for a user without apihighlimits, and it is
		// also the page size that keeps the thumbnails arriving in visible
		// batches rather than in one long wait.
		BATCH = 50,
		// Wide enough to judge a photograph from, small enough that eighty of
		// them do not cost more than the question is worth.
		THUMB = 320,
		// The heading the nominator looks for. Kept in the same shape here on
		// purpose: there is no module system on a wiki, so the two files carry
		// the same three lines, and this comment is the link between them.
		MONTHS = [ 'January', 'February', 'March', 'April', 'May', 'June',
			'July', 'August', 'September', 'October', 'November', 'December' ],
		api = null,
		running = false;

	/* ------------------------------------------------------------- reading */

	function plural( n, word, many ) {
		return n + ' ' + ( n === 1 ? word : ( many || word + 's' ) );
	}

	/** The category that holds one user's featured pictures. */
	function featuredCategory( user ) {
		return 'Category:Featured pictures by User:' + user;
	}

	/**
	 * The featured pictures that are not also quality images.
	 *
	 * Takes the pages of one API response. A page whose categories array is
	 * absent or empty is not in the filtered category, which is what
	 * clcategories makes true: it is the only category that could have been
	 * returned, so its absence is the answer rather than a truncation.
	 *
	 * @param {Array} pages
	 * @return {Array} the pages without the assessment
	 */
	function withoutQi( pages ) {
		var out = [], i;
		for ( i = 0; i < ( pages || [] ).length; i++ ) {
			if ( !pages[ i ].categories || !pages[ i ].categories.length ) {
				out.push( pages[ i ] );
			}
		}
		return out;
	}

	/** Today's date heading on the candidate list, in UTC as the page is. */
	function qicHeadingText( now ) {
		var d = now || new Date();
		return MONTHS[ d.getUTCMonth() ] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
	}

	/**
	 * How many nominations this user has already filed today.
	 *
	 * Counts parameter 1 of each nomination template, which is the nominator's
	 * signature. Parameter 2 is the reviewer, so a user who has reviewed other
	 * people's candidates today is not counted as having nominated them.
	 *
	 * MediaWiki does not normalise heading spacing, so both "==June 13, 2026=="
	 * and "== June 13, 2026 ==" survive on the page and the match has to
	 * tolerate either. An exact-spaced search returns zero on a hand-spaced
	 * section, which would report five free slots on a day the cap was already
	 * spent.
	 *
	 * @param {string} wt the candidate list wikitext
	 * @param {string} user
	 * @param {string} heading today's heading text
	 * @return {number}
	 */
	function countNomsToday( wt, user, heading ) {
		var re = new RegExp( '^==[ \\t]*' + heading + '[ \\t]*==[ \\t]*$', 'm' ),
			start = re.exec( wt || '' ),
			body, next, name, count = 0, line;
		if ( !start ) {
			return 0;
		}
		body = wt.slice( start.index + start[ 0 ].length );
		next = /^==[^=]/m.exec( body );
		if ( next ) {
			body = body.slice( 0, next.index );
		}
		name = String( user || '' ).replace( /_/g, ' ' );
		line = body.split( '\n' );
		for ( var i = 0; i < line.length; i++ ) {
			if ( nominatedBy( line[ i ], name ) ) {
				count++;
			}
		}
		return count;
	}

	/**
	 * Whether one line of the candidate list is a nomination by this user.
	 *
	 * The signature sits in the first parameter of the nomination template.
	 * Anything after the first pipe inside the braces belongs to whoever
	 * reviewed it, and reading that as well is how a reviewer gets told they
	 * have no slots left.
	 *
	 * @param {string} line
	 * @param {string} user
	 * @return {boolean}
	 */
	function nominatedBy( line, user ) {
		var m = /\{\{\s*\/[^|}]*\|([^|}]*)/.exec( line || '' );
		if ( !m || !user ) {
			return false;
		}
		return m[ 1 ].replace( /_/g, ' ' ).indexOf( user ) !== -1;
	}

	/** Slots left today, never below zero. */
	function slotsLeft( used ) {
		return Math.max( 0, DAILY_CAP - ( used || 0 ) );
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			withoutQi: withoutQi,
			qicHeadingText: qicHeadingText,
			countNomsToday: countNomsToday,
			nominatedBy: nominatedBy,
			slotsLeft: slotsLeft,
			featuredCategory: featuredCategory,
			plural: plural,
			DAILY_CAP: DAILY_CAP
		};
		return;
	}

	/* ---------------------------------------------------------- the panel */

	function el( tag, cls, text ) {
		var n = document.createElement( tag );
		if ( cls ) {
			n.className = cls;
		}
		if ( text !== undefined ) {
			n.appendChild( document.createTextNode( text ) );
		}
		return n;
	}

	function style() {
		if ( document.getElementById( 'fpqi-style' ) ) {
			return;
		}
		var s = el( 'style' );
		s.id = 'fpqi-style';
		s.appendChild( document.createTextNode(
			'.fpqi{position:fixed;inset:0;z-index:1000;background:rgba(255,255,255,.97);' +
				'overflow:auto;padding:24px 28px 60px;font-family:sans-serif}' +
			'.fpqi h2{margin:0 0 4px;font-size:1.4em}' +
			'.fpqi .fpqi-sub{color:#54595d;margin:0 0 18px}' +
			'.fpqi .fpqi-close{position:absolute;top:18px;right:22px;font-size:1.6em;' +
				'cursor:pointer;background:none;border:0;line-height:1;color:#54595d}' +
			'.fpqi .fpqi-slots{display:inline-block;padding:3px 9px;border-radius:2px;' +
				'background:#eaf3ff;color:#3366cc;font-size:.9em;margin-left:8px}' +
			'.fpqi .fpqi-slots.none{background:#fee7e6;color:#b32424}' +
			'.fpqi-grid{display:flex;flex-wrap:wrap;gap:14px;margin-top:16px}' +
			'.fpqi-card{width:320px;border:1px solid #c8ccd1;background:#fff}' +
			'.fpqi-card img{display:block;width:100%;height:auto;background:#f8f9fa}' +
			'.fpqi-card a.fpqi-name{display:block;padding:7px 9px;font-size:.85em;' +
				'line-height:1.35;word-break:break-word}' +
			'.fpqi-note{color:#54595d;margin-top:22px;max-width:60em;line-height:1.5}'
		) );
		document.head.appendChild( s );
	}

	function overlay() {
		style();
		var box = el( 'div', 'fpqi' ),
			close = el( 'button', 'fpqi-close', '×' );
		close.title = 'Close';
		close.onclick = function () {
			box.parentNode.removeChild( box );
			running = false;
		};
		box.appendChild( close );
		document.body.appendChild( box );
		return box;
	}

	/* ------------------------------------------------------------- running */

	function readSlots( user ) {
		return api.get( {
			action: 'query',
			prop: 'revisions',
			rvprop: 'content',
			rvslots: 'main',
			titles: QIC_PAGE,
			formatversion: 2
		} ).then( function ( d ) {
			var pages = d && d.query && d.query.pages,
				rev = pages && pages[ 0 ] && pages[ 0 ].revisions &&
					pages[ 0 ].revisions[ 0 ],
				wt = rev && rev.slots && rev.slots.main && rev.slots.main.content;
			return countNomsToday( wt || '', user, qicHeadingText() );
		} ).catch( function () {
			// The count is a convenience. If the candidate list cannot be
			// read, say nothing about slots rather than guessing a number the
			// reader might spend.
			return null;
		} );
	}

	/**
	 * Walk the user's featured pictures, one page of fifty at a time, and draw
	 * the ones without the second assessment as they arrive.
	 */
	function walk( user, grid, status, seen ) {
		var params = {
			action: 'query',
			generator: 'categorymembers',
			gcmtitle: featuredCategory( user ),
			gcmtype: 'file',
			gcmlimit: BATCH,
			prop: 'categories|imageinfo',
			clcategories: 'Category:Quality images',
			cllimit: 'max',
			iiprop: 'url',
			iiurlwidth: THUMB,
			formatversion: 2
		};
		if ( seen.cont ) {
			params.gcmcontinue = seen.cont;
		}
		return api.get( params ).then( function ( d ) {
			var pages = ( d && d.query && d.query.pages ) || [],
				missing = withoutQi( pages ),
				i;
			seen.total += pages.length;
			for ( i = 0; i < missing.length; i++ ) {
				seen.found++;
				grid.appendChild( card( missing[ i ] ) );
			}
			status.textContent = plural( seen.found, 'featured picture' ) +
				' without the quality assessment, out of ' + seen.total + ' read';
			if ( d && d[ 'continue' ] && d[ 'continue' ].gcmcontinue ) {
				seen.cont = d[ 'continue' ].gcmcontinue;
				return walk( user, grid, status, seen );
			}
			if ( !seen.found ) {
				status.textContent = 'Every one of your ' + seen.total +
					' featured pictures is already a quality image.';
			}
			return seen;
		} );
	}

	function card( page ) {
		var c = el( 'div', 'fpqi-card' ),
			ii = page.imageinfo && page.imageinfo[ 0 ],
			name = page.title.replace( /^File:/, '' ),
			link;
		if ( ii && ii.thumburl ) {
			var img = el( 'img' );
			img.src = ii.thumburl;
			img.alt = '';
			img.loading = 'lazy';
			c.appendChild( img );
		}
		link = el( 'a', 'fpqi-name', name );
		link.href = mw.util.getUrl( page.title );
		link.target = '_blank';
		link.rel = 'noopener';
		link.title = 'Open the file page, where the nominator button is';
		c.appendChild( link );
		return c;
	}

	function run() {
		if ( running ) {
			return;
		}
		running = true;

		var user = mw.config.get( 'wgUserName' );
		if ( !user ) {
			mw.notify( 'Log in first: this reads your own featured pictures.' );
			running = false;
			return;
		}

		var box = overlay(),
			head = el( 'h2', null, 'Featured pictures without a quality assessment' ),
			sub = el( 'p', 'fpqi-sub' ),
			status = el( 'div' ),
			grid = el( 'div', 'fpqi-grid' );
		sub.appendChild( document.createTextNode( featuredCategory( user ).replace( /^Category:/, '' ) ) );
		box.appendChild( head );
		box.appendChild( sub );
		box.appendChild( status );
		box.appendChild( grid );
		status.textContent = 'Reading…';

		readSlots( user ).then( function ( used ) {
			if ( used === null ) {
				return;
			}
			var left = slotsLeft( used ),
				tag = el( 'span', 'fpqi-slots' + ( left ? '' : ' none' ),
					left ? plural( left, 'nomination' ) + ' left today' :
						'no nominations left today' );
			sub.appendChild( tag );
		} );

		walk( user, grid, status, { total: 0, found: 0, cont: null } )
			.then( function () {
				var note = el( 'p', 'fpqi-note' );
				note.appendChild( document.createTextNode(
					'Nothing here has been changed. Open a picture to nominate it, ' +
					'where commons-nominator.js checks the daily cap, whether it is ' +
					'already on the candidate list, and whether it is your own work.' ) );
				box.appendChild( note );
			} )
			.catch( function ( e ) {
				status.textContent = 'Could not read the category: ' +
					( e && e.message ? e.message : 'unknown error' ) +
					'. The category may not exist yet if none of your pictures is featured.';
			} );
	}

	/* ---------------------------------------------------------- the link */

	function startUi() {
		if ( document.getElementById( 't-fpqi' ) ) {
			return;
		}
		mw.loader.using( UI_MODULES ).then( function () {
			if ( document.getElementById( 't-fpqi' ) ) {
				return;
			}
			api = new mw.Api();
			var link = mw.util.addPortletLink(
				'p-tb', '#', 'FP without QI', 't-fpqi',
				'Your featured pictures that were never nominated as quality images'
			);
			if ( link ) {
				link.onclick = function ( e ) {
					e.preventDefault();
					run();
				};
			}
		} );
	}

	// A tab opened in the background can leave a style module stuck in
	// 'executing', so mw.loader.using() never settles and the link never
	// appears. Try again the moment the tab is looked at.
	document.addEventListener( 'visibilitychange', function () {
		if ( !document.hidden ) {
			startUi();
		}
	} );
	startUi();
}() );
// </nowiki>
