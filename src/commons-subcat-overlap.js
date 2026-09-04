// [[Category:User scripts by Wilfredor|commons-subcat-overlap]] <nowiki>
/**
 * Commons subcategory overlap, which files here are also below here.
 *
 * Why this exists
 * ---------------
 * A category page shows the files that sit in it and, separately, the
 * subcategories under it. What it never shows is the overlap: the files that
 * are in this category AND in something below it. Answering that by hand means
 * opening every subcategory and comparing lists, so nobody does it.
 *
 * Proposed on Commons:Village pump, 27 August 2026. The design below is what
 * came out of that discussion rather than what went into it, and the two things
 * it does differently are both answers to Jmabel.
 *
 * It never edits anything
 * -----------------------
 * No page is written, no maintenance category is added, no backlog page is
 * built, nothing is queued for anybody else. The result lives in this browser
 * tab and goes when the tab goes. That is deliberate: an overlap is not a fault
 * on its own, and a persistent list of "flagged" files would be worked through
 * mechanically by somebody who was not there for the reasoning.
 *
 * It answers by relationship, not by file
 * ---------------------------------------
 * Measured on [[:Category:Second Avenue, Seattle]] before this was written:
 * 617 files, 81 subcategories, 252 files also below, through 55 category
 * relationships. Listed file by file that is 252 things to review; grouped by
 * the relationship that produced them it is 55 lines, the top of which are
 * whole buildings on that street (Hotel Seattle 40 files, the Alaska Building
 * 36), which is a street-and-building structure rather than 76 mistakes. Seven
 * relationships held a single file. A big group is almost always structural; it
 * is the lone result that is worth a human's attention, and grouping is what
 * makes the difference visible.
 *
 * The files themselves are shown as thumbnails, in the wiki's own gallery
 * markup, and only for the group being read. Whether a photograph belongs in
 * the street category depends on what the photograph shows, so a list of file
 * names would ask the reader to open every one of them, which is the work this
 * is supposed to save.
 *
 * So the wording here stays descriptive. The question is "which files in this
 * category are also below it, and through what path", never "which files are
 * wrong". Whether a photograph of a building on a street belongs in the street
 * category depends on what the photograph shows, which is not in the category
 * tree and not for a script to decide.
 */
( function () {
	'use strict';

	var UI_MODULES = [
			'oojs-ui-core', 'oojs-ui-widgets',
			'oojs-ui.styles.icons-interactions',
			// The category page's own gallery styles, already loaded there,
			// so the files below look like the files above.
			'mediawiki.page.gallery.styles',
			'mediawiki.api', 'mediawiki.util'
		],
		// One level is direct subcategories, which is where nearly all of the
		// overlap sits. Deeper crawls cost a request per category and turn up
		// mostly structure, so the ceiling is low on purpose.
		MAX_DEPTH = 3,
		// A crawl of a big tree is somebody else's server. Both caps are
		// reported in the panel when they bite: a truncated answer that looks
		// complete is worse than no answer.
		MAX_CATEGORIES = 300,
		MAX_FILES = 5000,
		// titles= and clcategories= both take 50 values from an ordinary
		// account, but the count is not the binding limit. See packBatches().
		BATCH = 50,
		BATCH_BYTES = 3000,
		// What a category listing itself asks for. Same width means the
		// browser has the picture already, from the page it is sitting on.
		THUMB_WIDTH = 120,
		// {{Non-diffusing subcategory}} says in as many words that its content
		// is here AND in the parent, so an overlap through it is the intention.
		// Template:Non-diff redirects to it and the link tables record both.
		NON_DIFFUSING = [ 'Template:Non-diffusing subcategory', 'Template:Non-diff' ],
		api = null,
		running = false,
		stopped = false;

	/* ---------------------------------------------------------- counting */

	function plural( n, word, many ) {
		return n + ' ' + ( n === 1 ? word : ( many || word + 's' ) );
	}

	/**
	 * Titles packed into batches that fit BOTH limits.
	 *
	 * The API takes fifty titles, but the count is not what bites first. These
	 * queries are GETs and a URL is refused above about eight kilobytes, while
	 * Commons file names reach a hundred and fifty characters: the fifty
	 * longest names in [[:Category:Second Avenue, Seattle]] plus fifty category
	 * names came to 9170 bytes when this was measured, which is a 414 rather
	 * than an answer, and it would have failed only on the categories with the
	 * most descriptive names. So a batch ends at fifty titles or at its byte
	 * budget, whichever comes first.
	 *
	 * @param {string[]} titles
	 * @param {number} maxCount
	 * @param {number} maxBytes
	 * @return {Array[]}
	 */
	function packBatches( titles, maxCount, maxBytes ) {
		var out = [],
			batch = [],
			bytes = 0;
		( titles || [] ).forEach( function ( title ) {
			// The separator is a pipe, which travels as %7C.
			var size = encodeURIComponent( title ).length + 3;
			if ( batch.length &&
				( batch.length >= maxCount || bytes + size > maxBytes ) ) {
				out.push( batch );
				batch = [];
				bytes = 0;
			}
			batch.push( title );
			bytes += size;
		} );
		if ( batch.length ) {
			out.push( batch );
		}
		return out;
	}

	/* ------------------------------------------------------- the descent */

	/**
	 * A fresh crawl of the tree under one category.
	 *
	 * `seen` is both the visited set and the answer: a category is a key the
	 * moment it is first reached, which is what stops a cycle. Commons has
	 * them, and a category that is its own ancestor would otherwise be walked
	 * for ever. The value is the path taken to reach it, so the panel can say
	 * how a file two levels down was arrived at.
	 *
	 * @param {string} root
	 * @return {Object}
	 */
	function newDescent( root ) {
		var seen = {};
		seen[ root ] = [];
		return { root: root, seen: seen, order: [], truncated: false };
	}

	/**
	 * Record the subcategories of one category, and say which are new.
	 *
	 * A category already seen is NOT walked again: it was either reached by a
	 * shorter path already or it is a loop. Past the cap nothing more is
	 * recorded and the descent is marked truncated, which the panel says out
	 * loud.
	 *
	 * @param {Object} descent From newDescent()
	 * @param {string} parent
	 * @param {string[]} subs
	 * @return {string[]} The ones worth walking next
	 */
	function addSubcats( descent, parent, subs ) {
		var fresh = [];
		( subs || [] ).forEach( function ( sub ) {
			if ( Object.prototype.hasOwnProperty.call( descent.seen, sub ) ) {
				return;
			}
			if ( descent.order.length >= MAX_CATEGORIES ) {
				descent.truncated = true;
				return;
			}
			descent.seen[ sub ] = ( descent.seen[ parent ] || [] ).concat( [ parent ] );
			descent.order.push( sub );
			fresh.push( sub );
		} );
		return fresh;
	}

	/**
	 * Every category below the root, the root itself excluded.
	 *
	 * @param {Object} descent
	 * @return {string[]}
	 */
	function below( descent ) {
		return descent.order.slice();
	}

	/**
	 * How a category was reached, as text.
	 *
	 * @param {Object} descent
	 * @param {string} cat
	 * @return {string}
	 */
	function pathOf( descent, cat ) {
		var path = ( descent.seen[ cat ] || [] ).concat( [ cat ] );
		return path.map( function ( name ) {
			return name.replace( /^Category:/, '' );
		} ).join( ' > ' );
	}

	/* -------------------------------------------------------- the answer */

	/**
	 * The findings, gathered by the relationship that produced them.
	 *
	 * One file in three subcategories is three findings and appears in three
	 * groups, which is the honest shape: each of the three relationships is a
	 * separate thing to think about.
	 *
	 * @param {Object} hits file title -> [ category titles ]
	 * @return {Object[]} { category, files } biggest group first
	 */
	function groupHits( hits ) {
		var groups = {};
		Object.keys( hits ).forEach( function ( file ) {
			hits[ file ].forEach( function ( cat ) {
				if ( !groups[ cat ] ) {
					groups[ cat ] = [];
				}
				groups[ cat ].push( file );
			} );
		} );
		return Object.keys( groups ).map( function ( cat ) {
			return { category: cat, files: groups[ cat ].sort() };
		} ).sort( function ( a, b ) {
			if ( b.files.length !== a.files.length ) {
				return b.files.length - a.files.length;
			}
			return a.category < b.category ? -1 : 1;
		} );
	}

	/**
	 * How many of these files are below in more than one place.
	 *
	 * A photograph in five of the subcategories is almost always a general
	 * view, a street with five buildings on it or a group with five people in
	 * it. A photograph in exactly one is the one where the parent may really
	 * have nothing left to say. The number is already in hand, so it is shown
	 * rather than thrown away.
	 *
	 * @param {string[]} files
	 * @param {Object} hits file -> [ categories ]
	 * @return {number}
	 */
	function elsewhereCount( files, hits ) {
		return ( files || [] ).filter( function ( file ) {
			return ( ( hits || {} )[ file ] || [] ).length > 1;
		} ).length;
	}

	/**
	 * The figures, in a line that can be pasted into a discussion.
	 *
	 * The single-file count is there because it is the number that matters:
	 * those are the ones no structure explains.
	 *
	 * @param {Object} counts { root, files, cats, matched, groups, alone, depth }
	 * @return {string}
	 */
	function summarise( counts ) {
		var share = counts.files ?
			Math.round( 1000 * counts.matched / counts.files ) / 10 : 0;
		return counts.root.replace( /^Category:/, '' ) + ', depth ' + counts.depth +
			': ' + plural( counts.files, 'file' ) + ' directly in it, ' +
			plural( counts.cats, 'category', 'categories' ) + ' below it, ' +
			counts.matched + ' of those files (' + share + '%) also below, ' +
			'through ' + plural( counts.groups, 'relationship' ) + ', ' +
			counts.alone + ' of which hold a single file.' +
			( counts.multi ? ' ' + counts.multi + ' of those files are below ' +
				'in more than one place.' : '' );
	}

	/* ------------------------------------------------------------ the api */

	/**
	 * Every page of one query, merged.
	 *
	 * The limits here are per QUERY, not per title: fifty files with ten
	 * categories each is five hundred rows and the API will stop partway
	 * through and hand back a continuation. Reading only the first response
	 * silently loses categories, and a missing category here reads as "this
	 * file is not below", which is a wrong answer that looks like a right one.
	 *
	 * @param {Object} params
	 * @param {Function} onPages Each response's pages and members. Returning
	 *  false stops the continuation, which is how a cap avoids reading forty
	 *  more pages of a category it has already had enough of.
	 * @return {jQuery.Promise}
	 */
	function queryAll( params, onPages ) {
		function step( cont ) {
			if ( stopped ) {
				return $.Deferred().resolve().promise();
			}
			return api.get( $.extend( {}, params, cont, {
				action: 'query', formatversion: 2
			} ) ).then( function ( data ) {
				var more = onPages( ( data.query || {} ).pages || [],
					( data.query || {} ).categorymembers || [] );
				if ( data.continue && more !== false ) {
					return step( data.continue );
				}
			} );
		}
		return step( {} );
	}

	/**
	 * The members of one category of one kind.
	 *
	 * @param {string} title
	 * @param {string} type 'subcat' or 'file'
	 * @param {number} cap Stop asking once this many are in hand
	 * @return {jQuery.Promise} resolving to { titles, truncated }
	 */
	function members( title, type, cap ) {
		var titles = [],
			truncated = false;
		return queryAll( {
			list: 'categorymembers', cmtitle: title, cmtype: type, cmlimit: 500
		}, function ( pages, cms ) {
			cms.forEach( function ( m ) {
				if ( titles.length >= cap ) {
					truncated = true;
					return;
				}
				titles.push( m.title );
			} );
			return !truncated;
		} ).then( function () {
			return { titles: titles, truncated: truncated };
		} );
	}

	/**
	 * Walk the tree under the root, one level at a time.
	 *
	 * @param {string} root
	 * @param {number} depth
	 * @param {Function} say Progress
	 * @return {jQuery.Promise} resolving to a descent
	 */
	function crawl( root, depth, say ) {
		var descent = newDescent( root );

		function level( frontier, left ) {
			if ( !left || !frontier.length || stopped ) {
				return $.Deferred().resolve( descent ).promise();
			}
			var next = [];
			return frontier.reduce( function ( chain, cat ) {
				return chain.then( function () {
					if ( stopped ) {
						return null;
					}
					say( 'Reading the tree, ' +
						plural( descent.order.length, 'category', 'categories' ) +
						' so far' );
					return members( cat, 'subcat', MAX_CATEGORIES ).then( function ( got ) {
						next = next.concat( addSubcats( descent, cat, got.titles ) );
					} );
				} );
			}, $.Deferred().resolve().promise() ).then( function () {
				return level( next, left - 1 );
			} );
		}

		return level( [ root ], depth );
	}

	/**
	 * Which of these files are in which of these categories.
	 *
	 * Asked the cheap way round: rather than reading every file of every
	 * subcategory, each batch of files is asked only about the categories that
	 * the crawl found, so the answer comes back small and exact. Measured on
	 * Second Avenue, Seattle: 49 requests, the longest of them a URL of 4605
	 * bytes, for 617 files against 81 categories.
	 *
	 * @param {string[]} files
	 * @param {string[]} cats
	 * @param {Function} say Progress
	 * @return {jQuery.Promise} resolving to { file: [ category ] }
	 */
	function overlap( files, cats, say ) {
		var hits = {},
			batches = packBatches( files, BATCH, BATCH_BYTES ),
			slices = packBatches( cats, BATCH, BATCH_BYTES ),
			done = 0,
			work = [];
		batches.forEach( function ( batch ) {
			slices.forEach( function ( slice ) {
				work.push( { batch: batch, slice: slice } );
			} );
		} );
		return work.reduce( function ( chain, job ) {
			return chain.then( function () {
				if ( stopped ) {
					return null;
				}
				return queryAll( {
					prop: 'categories', titles: job.batch.join( '|' ),
					clcategories: job.slice.join( '|' ), cllimit: 'max'
				}, function ( pages ) {
					pages.forEach( function ( page ) {
						( page.categories || [] ).forEach( function ( cat ) {
							if ( !hits[ page.title ] ) {
								hits[ page.title ] = [];
							}
							if ( hits[ page.title ].indexOf( cat.title ) === -1 ) {
								hits[ page.title ].push( cat.title );
							}
						} );
					} );
				} ).then( function () {
					done++;
					say( 'Comparing, ' + done + '/' + work.length );
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			return hits;
		} );
	}

	/**
	 * Which of these categories say they are non-diffusing.
	 *
	 * Only the categories that actually produced a finding are asked about,
	 * which is a handful rather than the whole tree.
	 *
	 * @param {string[]} cats
	 * @return {jQuery.Promise} resolving to { category: true }
	 */
	function nonDiffusing( cats ) {
		var marked = {};
		return packBatches( cats, BATCH, BATCH_BYTES ).reduce( function ( chain, slice ) {
			return chain.then( function () {
				if ( stopped ) {
					return null;
				}
				return queryAll( {
					prop: 'templates', titles: slice.join( '|' ),
					tltemplates: NON_DIFFUSING.join( '|' ), tllimit: 'max'
				}, function ( pages ) {
					pages.forEach( function ( page ) {
						if ( ( page.templates || [] ).length ) {
							marked[ page.title ] = true;
						}
					} );
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			return marked;
		} );
	}

	/**
	 * A thumbnail for each of these files.
	 *
	 * Asked for only when a group is opened. Whether a photograph of a street
	 * belongs in the street category depends on what the photograph shows, so
	 * a list of file names asks the reader to open every one of them, which is
	 * the work this tool is supposed to save. The picture is the answer.
	 *
	 * @param {string[]} files
	 * @return {jQuery.Promise} resolving to { file: imageinfo }
	 */
	function thumbsFor( files ) {
		var out = {};
		return packBatches( files, BATCH, BATCH_BYTES ).reduce( function ( chain, batch ) {
			return chain.then( function () {
				return queryAll( {
					prop: 'imageinfo', titles: batch.join( '|' ),
					iiprop: 'url', iiurlwidth: THUMB_WIDTH
				}, function ( pages ) {
					pages.forEach( function ( page ) {
						var info = ( page.imageinfo || [] )[ 0 ];
						if ( info && info.thumburl ) {
							out[ page.title ] = info;
						}
					} );
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			return out;
		} );
	}

	/* --------------------------------------------------------------- ui */

	function link( title ) {
		return $( '<a>' ).attr( {
			href: mw.util.getUrl( title ), target: '_blank'
		} ).text( title.replace( /^(Category|File):/, '' ) );
	}

	/**
	 * The files of one group, as the wiki itself shows files.
	 *
	 * Deliberately the same markup a category listing emits, class for class.
	 * mediawiki.page.gallery.styles is already loaded on a category page, so
	 * the gallery inherits the skin, the dark mode and the sizing of the
	 * listing right above it, and there is no second look to learn.
	 *
	 * @param {string[]} files
	 * @param {Object} thumbs From thumbsFor()
	 * @return {jQuery}
	 */
	function galleryFor( files, thumbs, hits, current ) {
		var $ul = $( '<ul>' ).addClass( 'gallery mw-gallery-traditional' );
		files.forEach( function ( file ) {
			var info = thumbs[ file ] || {},
				href = mw.util.getUrl( file ),
				$inner = info.thumburl ?
					$( '<img>' ).attr( {
						src: info.thumburl, alt: '', loading: 'lazy',
						width: info.thumbwidth, height: info.thumbheight
					} ) :
					$( '<span>' ).addClass( 'cso-nothumb' ).text( 'no thumbnail' );
			$ul.append( $( '<li>' ).addClass( 'gallerybox' )
				.attr( 'style', 'width: 155px' )
				.append(
					$( '<div>' ).addClass( 'thumb' )
						.attr( 'style', 'width: 150px; height: 150px;' )
						.append( $( '<a>' ).attr( {
							href: href, target: '_blank'
						} ).append( $inner ) ),
					$( '<div>' ).addClass( 'gallerytext' ).append(
						$( '<a>' ).addClass( 'galleryfilename galleryfilename-truncate' )
							.attr( { href: href, target: '_blank', title: file } )
							.text( file.replace( /^File:/, '' ) ),
						alsoIn( file, hits, current )
					)
				) );
		} );
		return $ul;
	}

	/**
	 * The tag saying this file is below in more than one place, and where.
	 *
	 * Nothing at all when it is below only here, which is most of them: a tag
	 * on everything is a tag that says nothing.
	 *
	 * @param {string} file
	 * @param {Object} hits
	 * @param {string} current The category of the group being read
	 * @return {jQuery|string}
	 */
	function alsoIn( file, hits, current ) {
		var all = ( hits || {} )[ file ] || [];
		if ( all.length < 2 ) {
			return '';
		}
		var $others = $( '<ul>' ).addClass( 'cso-others' );
		all.forEach( function ( cat ) {
			if ( cat !== current ) {
				$others.append( $( '<li>' ).append( link( cat ) ) );
			}
		} );
		return $( '<details>' ).addClass( 'cso-multi' ).append(
			$( '<summary>' ).text( 'in ' + all.length + ' subcategories' )
				.attr( 'title', 'This file is below this category in ' +
					all.length + ' places. A file in several of them is ' +
					'usually a general view; a file in one is where the ' +
					'parent may have nothing left to say.' ),
			$others
		);
	}

	/**
	 * The files of one group as names, for when the thumbnails cannot be had.
	 *
	 * @param {string[]} files
	 * @return {jQuery}
	 */
	function plainList( files ) {
		var $ul = $( '<ul>' ).addClass( 'cso-files' );
		files.forEach( function ( file ) {
			$ul.append( $( '<li>' ).append( link( file ) ) );
		} );
		return $ul;
	}

	/**
	 * The result, biggest relationship first.
	 *
	 * @param {jQuery} $out
	 * @param {Object} result
	 */
	function render( $out, result ) {
		$out.empty();

		$out.append( $( '<p>' ).addClass( 'cso-figures' )
			.text( summarise( result.counts ) ) );
		$out.append( $( '<p>' ).addClass( 'cso-note' ).text(
			'A file being in a category and below it is a description of the ' +
			'tree, not a fault. A photograph can belong in a street category ' +
			'and in the category of a building on that street, or in a group ' +
			'and in the category of one person in it. Nothing here has been ' +
			'edited or saved.'
		) );
		if ( result.stopped ) {
			$out.append( $( '<p>' ).addClass( 'cso-warn' ).text(
				'Stopped part way, so this is part of the answer, not all of it.'
			) );
		}
		if ( result.truncatedCats ) {
			$out.append( $( '<p>' ).addClass( 'cso-warn' ).text(
				'The tree was cut off at ' + MAX_CATEGORIES + ' categories, so ' +
				'this is part of the answer, not all of it.'
			) );
		}
		if ( result.truncatedFiles ) {
			$out.append( $( '<p>' ).addClass( 'cso-warn' ).text(
				'Only the first ' + MAX_FILES + ' files of this category were ' +
				'read, so this is part of the answer, not all of it.'
			) );
		}
		if ( !result.groups.length && !result.stopped ) {
			$out.append( $( '<p>' ).text( result.counts.cats ?
				'No file directly in this category is in one of the ' +
					plural( result.counts.cats, 'category', 'categories' ) +
					' below it.' :
				'This category has no subcategories, so there is nothing ' +
					'below it for a file to be in as well.'
			) );
			return;
		}

		var $list = $( '<div>' ).addClass( 'cso-groups' );
		result.groups.forEach( function ( group ) {
			var $details = $( '<details>' ).addClass( 'cso-group' ),
				$summary = $( '<summary>' ).append(
					$( '<span>' ).addClass( 'cso-count' )
						.text( plural( group.files.length, 'file' ) ),
					$( '<span>' ).addClass( 'cso-path' )
						.text( pathOf( result.descent, group.category ) )
				),
				elsewhere = elsewhereCount( group.files, result.hits );
			if ( elsewhere ) {
				// A group whose files are nearly all somewhere else as well
				// is a group of general views, and that can be read without
				// opening it.
				$summary.append( $( '<span>' ).addClass( 'cso-also' )
					.text( elsewhere + ' of them also elsewhere below' ) );
			}
			if ( result.marked[ group.category ] ) {
				$summary.append( $( '<span>' ).addClass( 'cso-tag' )
					.attr( 'title', 'This subcategory carries ' +
						'{{Non-diffusing subcategory}}, which says its content ' +
						'is here and in the parent as well.' )
					.text( 'marked non-diffusing' ) );
			}
			if ( group.files.length === 1 ) {
				$summary.append( $( '<span>' ).addClass( 'cso-tag cso-alone' )
					.attr( 'title', 'A relationship that produced one file is ' +
						'the kind worth reading. A big group is usually the ' +
						'shape of the tree rather than a mistake.' )
					.text( 'on its own' ) );
			}
			// Nothing is fetched for a group nobody opens. Fifty-five
			// relationships is a page of headings; the pictures belong to the
			// one being read.
			var $slot = $( '<div>' ).addClass( 'cso-slot' );
			$details.on( 'toggle', function () {
				if ( !this.open || $details.data( 'filled' ) ) {
					return;
				}
				$details.data( 'filled', true );
				$slot.text( 'Loading the pictures\u2026' );
				thumbsFor( group.files ).then( function ( thumbs ) {
					$slot.empty().append( galleryFor( group.files, thumbs,
						result.hits, group.category ) );
				}, function () {
					$slot.empty().append( plainList( group.files ) );
				} );
			} );
			$details.append( $summary,
				$( '<p>' ).addClass( 'cso-in' ).append(
					$( '<span>' ).text( 'Both in ' ),
					link( result.counts.root ),
					$( '<span>' ).text( ' and in ' ),
					link( group.category )
				),
				$slot );
			$list.append( $details );
		} );
		$out.append( $list );
	}

	/**
	 * Run the whole thing for this page.
	 *
	 * @param {string} root
	 * @param {number} depth
	 * @param {jQuery} $out
	 * @param {Function} say
	 * @return {jQuery.Promise}
	 */
	function run( root, depth, $out, say ) {
		var result = { counts: { root: root, depth: depth } };
		return crawl( root, depth, say ).then( function ( descent ) {
			result.descent = descent;
			result.truncatedCats = descent.truncated;
			result.counts.cats = below( descent ).length;
			say( 'Reading the files of this category' );
			return members( root, 'file', MAX_FILES );
		} ).then( function ( files ) {
			result.truncatedFiles = files.truncated;
			result.counts.files = files.titles.length;
			if ( !files.titles.length || !result.counts.cats ) {
				return {};
			}
			return overlap( files.titles, below( result.descent ), say );
		} ).then( function ( hits ) {
			result.hits = hits;
			result.groups = groupHits( hits );
			result.counts.matched = Object.keys( hits ).length;
			result.counts.multi = elsewhereCount( Object.keys( hits ), hits );
			result.counts.groups = result.groups.length;
			result.counts.alone = result.groups.filter( function ( g ) {
				return g.files.length === 1;
			} ).length;
			say( 'Reading which subcategories are marked non-diffusing' );
			return nonDiffusing( result.groups.map( function ( g ) {
				return g.category;
			} ) );
		} ).then( function ( marked ) {
			result.marked = marked;
			result.stopped = stopped;
			render( $out, result );
			return result;
		} );
	}

	/**
	 * The depths on offer.
	 *
	 * One level is direct subcategories, which is where nearly all of the
	 * overlap sits. Each further level costs a request per category and turns
	 * up mostly structure, which is why the ceiling is MAX_DEPTH and not a box
	 * to type a number into.
	 *
	 * @return {Object[]}
	 */
	function depthOptions() {
		var out = [ { data: '1', label: 'Direct subcategories' } ],
			i;
		for ( i = 2; i <= MAX_DEPTH; i++ ) {
			out.push( { data: String( i ), label: i + ' levels down' } );
		}
		return out;
	}

	function buildPanel() {
		var root = mw.config.get( 'wgPageName' ).replace( /_/g, ' ' ),
			depth = new OO.ui.DropdownInputWidget( {
				options: depthOptions(), value: '1'
			} ),
			go = new OO.ui.ButtonWidget( {
				label: 'Files also in a subcategory', icon: 'search',
				flags: [ 'progressive' ]
			} ),
			stop = new OO.ui.ButtonWidget( {
				label: 'Stop', icon: 'close', flags: [ 'destructive' ]
			} ),
			status = new OO.ui.LabelWidget( { label: '' } ),
			$out = $( '<div>' ).addClass( 'cso-out' );

		stop.toggle( false );
		function say( text ) {
			status.setLabel( text );
		}

		go.on( 'click', function () {
			if ( running ) {
				return;
			}
			running = true;
			stopped = false;
			go.setDisabled( true );
			stop.toggle( true );
			$out.empty();
			var levels = Math.min( MAX_DEPTH,
				Math.max( 1, parseInt( depth.getValue(), 10 ) || 1 ) );
			run( root, levels, $out, say )
				.then( function () {
					say( stopped ? 'Stopped, so this is only part of the answer.' : '' );
				}, function ( code ) {
					say( 'The wiki refused a request: ' + code );
				} ).always( function () {
					running = false;
					stopped = false;
					go.setDisabled( false );
					stop.toggle( false );
				} );
		} );
		stop.on( 'click', function () {
			stopped = true;
			say( 'Stopping after the request in flight' );
		} );

		var $bar = $( '<div>' ).addClass( 'cso-bar' ).append(
			go.$element, depth.$element, stop.$element, status.$element
		);
		var $box = $( '<div>' ).addClass( 'cso-box' ).append( $bar, $out ),
			$anchor = $( '.mw-category-generated' ).first();
		if ( $anchor.length ) {
			$anchor.before( $box );
		} else {
			$( '#mw-content-text' ).append( $box );
		}
	}

	var CSS = [
		'.cso-box{margin:.8em 0}',
		'.cso-bar{display:flex;gap:.5em;align-items:center;flex-wrap:wrap;' +
			'padding:.5em;border:1px solid var(--border-color-base,#c8ccd1);' +
			'border-radius:2px}',
		'.cso-bar .oo-ui-dropdownInputWidget{max-width:16em}',
		'.cso-out{margin-top:.6em}',
		'.cso-figures{font-weight:bold;margin:.4em 0}',
		'.cso-note,.cso-warn{font-size:.92em;margin:.3em 0}',
		'.cso-note{color:#54595d}',
		'.cso-warn{color:#bf3c2c}',
		'.cso-group{padding:.25em 0;border-bottom:1px solid ' +
			'var(--border-color-subtle,#eaecf0)}',
		'.cso-group summary{cursor:pointer}',
		'.cso-count{display:inline-block;min-width:6em;font-weight:bold}',
		'.cso-path{color:#54595d}',
		'.cso-tag{margin-left:.6em;padding:0 .4em;border-radius:2px;' +
			'font-size:.85em;background:#eaecf0;color:#54595d}',
		'.cso-alone{background:#fef6e7}',
		'.cso-in{margin:.3em 0 .2em 6em;font-size:.92em}',
		'.cso-slot{margin:0 0 .4em 6em;min-height:1em}',
		'.cso-slot .gallery{margin:0}',
		'.cso-files{margin:0}',
		'.cso-nothumb{display:inline-block;padding-top:3em;font-size:.85em;' +
			'color:#54595d}',
		'.cso-also{margin-left:.8em;font-size:.9em;color:#54595d}',
		'.cso-multi{font-size:.85em;color:#54595d}',
		'.cso-multi summary{cursor:pointer}',
		'.cso-others{margin:.2em 0 0 .8em;padding:0;list-style:none;' +
			'text-align:left}'
	].join( '\n' );

	/* --------------------------------------------------------- boot */

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			packBatches: packBatches,
			newDescent: newDescent,
			addSubcats: addSubcats,
			below: below,
			pathOf: pathOf,
			groupHits: groupHits,
			elsewhereCount: elsewhereCount,
			summarise: summarise,
			plural: plural,
			MAX_CATEGORIES: MAX_CATEGORIES,
			MAX_DEPTH: MAX_DEPTH
		};
		return;
	}

	if ( typeof mw === 'undefined' ) {
		return;
	}
	if ( window.commonsSubcatOverlapLoaded ) {
		return;
	}
	window.commonsSubcatOverlapLoaded = true;
	// A category with no page of its own still lists its members, and is
	// exactly the kind that collects overlap, so wgArticleId is not required.
	if ( mw.config.get( 'wgNamespaceNumber' ) !== 14 ||
		mw.config.get( 'wgAction' ) !== 'view' ) {
		return;
	}

	// Stamped by upload_fpc_scripts.py as it deploys.
	var SCRIPT_VERSION = 'dev',
		uiStarted = false;

	function startUi() {
		if ( uiStarted ) {
			return;
		}
		mw.loader.using( UI_MODULES ).then( function () {
			if ( uiStarted ) {
				return;
			}
			uiStarted = true;
			// No assert and no edit token: this tool reads, and an account is
			// not needed to read a category.
			api = new mw.Api();
			mw.util.addCSS( CSS );
			console.info( '[subcat-overlap] build ' + SCRIPT_VERSION + ', ready' );
			buildPanel();
		} );
	}

	// A tab that is not being rendered never runs requestAnimationFrame, and
	// MediaWiki flushes its stylesheets from inside one, so an icon module can
	// sit in 'executing' for ever and mw.loader.using() never resolves. Opening
	// a category in a background tab is ordinary, so the load is tried again
	// the moment the tab is looked at.
	document.addEventListener( 'visibilitychange', function () {
		if ( !document.hidden ) {
			startUi();
		}
	} );
	startUi();
}() );
// </nowiki>
