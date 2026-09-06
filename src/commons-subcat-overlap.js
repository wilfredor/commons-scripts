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
 * The tree it reads is the topic tree
 * -----------------------------------
 * Hidden subcategories are left out of it. [[:Category:Quality images of X]]
 * sits under X and is hidden because it is an assessment rather than a place,
 * and a file in both is the assessment working, not an over-categorisation.
 * Counted on [[:Category:Parque Florestal de Monsanto]], 30 of the 114 files
 * on the page would have been reported for that one reason alone.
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
 * There is nothing to press and nothing to set. It reads the files the page is
 * showing, which is what a person is looking at, as the page opens. A category
 * of nine thousand comes in pages of two hundred and each page reads itself,
 * so nothing is found that is not in front of the reader and nothing is
 * fetched twice. Wide trees are the exception and wait for a word to be
 * clicked, because the cost rises with the number of subcategories and firing
 * that at the servers on every category view would be somebody else paying for
 * a question nobody asked.
 *
 * The answer is written ON THE CATEGORY PAGE'S OWN THUMBNAILS. Whether a
 * photograph belongs in a street category as well as in the category of a
 * building on that street depends on what the photograph shows, so the finding
 * has to reach the reader where the picture is. The page has already drawn
 * every file; a gallery of our own underneath would be the same pictures twice
 * and a scroll between the question and the thing it is about. A marked
 * thumbnail says what it is also in, and the panel above is an index into the
 * page rather than a copy of it.
 *
 * So the wording here stays descriptive. The question is "which files in this
 * category are also below it, and through what path", never "which files are
 * wrong". Whether a photograph of a building on a street belongs in the street
 * category depends on what the photograph shows, which is not in the category
 * tree and not for a script to decide.
 */
( function () {
	'use strict';

	// No OOUI. There is nothing to press, so nothing to build widgets with,
		// and the icon style modules were the one thing in here that could
		// hang for ever in a tab that is not being rendered.
	var UI_MODULES = [ 'mediawiki.api', 'mediawiki.util' ],
		// One level is direct subcategories, which is where nearly all of the
		// overlap sits. Deeper crawls cost a request per category and turn up
		// mostly structure, so the ceiling is low on purpose.
		MAX_DEPTH = 3,
		// A crawl of a big tree is somebody else's server. Both caps are
		// reported in the panel when they bite: a truncated answer that looks
		// complete is worse than no answer.
		MAX_CATEGORIES = 300,
		// titles= and clcategories= both take 50 values from an ordinary
		// account, but the count is not the binding limit. See packBatches().
		BATCH = 50,
		BATCH_BYTES = 3000,
		// {{Non-diffusing subcategory}} says in as many words that its content
		// is here AND in the parent, so an overlap through it is the intention.
		// Template:Non-diff redirects to it and the link tables record both.
		NON_DIFFUSING = [ 'Template:Non-diffusing subcategory', 'Template:Non-diff' ],
		// A user category is exempt from over-categorisation by the rule
		// itself, so a run over one is answering a question nobody asked.
		USER_CATEGORY = [ 'Template:User category', 'Template:Usercat' ],
		// Words that name a container rather than its subject, and the
		// abbreviations English writes without thinking.
		STOP_WORDS = { the: 1, and: 1, for: 1, with: 1, from: 1, images: 1,
			photographs: 1, photos: 1, files: 1, media: 1, pictures: 1,
			views: 1, members: 1, category: 1, categories: 1 },
		// "Second Avenue" is named by "2nd and Cherry" as surely as by "2nd
		// Ave", so the kind of thing a place is does not have to be in the
		// file name. On its own it names nothing: an Avenue Theatre is not
		// Second Avenue.
		TYPE_WORDS = { avenue: 1, street: 1, road: 1, square: 1, lane: 1,
			boulevard: 1, drive: 1, way: 1, place: 1, building: 1, hotel: 1 },
		ABBREVIATIONS = { first: '1st', second: '2nd', third: '3rd',
			fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th',
			eighth: '8th', ninth: '9th', tenth: '10th', avenue: 'ave',
			street: 'st', saint: 'st', mount: 'mt', road: 'rd', square: 'sq' },
		// One request per file, so only over the files that got that far, and
		// only when there are few enough of them to be worth the asking.
		HISTORY_CAP = 200,
		AUTO_HISTORY = 25,
		// What each answer means, for the mark's own tooltip. The colour of
		// the border is what carries it at a glance.
		HISTORY_SAYS = {
			before: 'This category was here first and the file was filed ' +
				'below later, which is the shape of something forgotten.',
			after: 'This category was added after the file was already filed ' +
				'below, so somebody decided it.',
			same: 'Both categories were added in the same edit.',
			unknown: 'The edit summaries do not say when these were added.'
		},
		// The files are whatever the page is showing, at most two hundred,
		// which is five batches, so what is left to decide the cost is the
		// width of the tree. A hundred subcategories is two queries' worth,
		// which puts the whole reading at about fifteen requests and a few
		// seconds, and that is worth doing as the page opens. Wider than that
		// and it waits to be asked, because firing it at the servers on every
		// category view would be somebody else paying for a question nobody
		// asked. Members of the Seattle City Council is 60 and reads itself,
		// Second Avenue, Seattle is 81 and reads itself.
		AUTO_SUBCATS = 100,
		api = null,
		running = false,
		stopped = false,
		// The mark drawn for each file, so a later answer can be written into
		// it without drawing the page again.
		marks = {};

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
		return { root: root, seen: seen, order: [], hidden: [],
			truncated: false };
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
			': ' + plural( counts.files, 'file' ) + ' on this page, ' +
			plural( counts.cats, 'category', 'categories' ) + ' below it, ' +
			counts.matched + ' of those files (' + share + '%) also below, ' +
			'through ' + plural( counts.groups, 'relationship' ) + ', ' +
			counts.alone + ' of which hold a single file.' +
			( counts.multi ? ' ' + counts.multi + ' of those files are below ' +
				'in more than one place.' : '' );
	}

	/* ------------------------------------------------------ what it is */

	/**
	 * The words that name what a category is about.
	 *
	 * "Category:Second Avenue, Seattle" is about Second Avenue; the part after
	 * the comma is where it is, and the words a container adds ("Photographs
	 * of") are not the subject either. Only used to see whether a file says in
	 * its own name that it belongs here, so a word too few costs nothing and a
	 * word too many would cost a wrong answer.
	 *
	 * @param {string} title
	 * @return {string[]}
	 */
	function subjectWords( title ) {
		var name = String( title || '' ).replace( /^Category:/, '' )
			.split( ',' )[ 0 ].split( '(' )[ 0 ];
		return ( name.toLowerCase().match( /[a-z0-9']+/g ) || [] )
			.filter( function ( word ) {
				return word.length > 2 && !STOP_WORDS[ word ];
			} );
	}

	/**
	 * Does this file say in its own name that it is of that subject.
	 *
	 * Measured on [[:Category:Second Avenue, Seattle]] before it was written.
	 * Of the 252 files the tool finds there, most carry the street in their own
	 * title, "2nd Ave looking north from Yesler Way", which is a photograph of
	 * the street that also shows a building on it and not a file that somebody
	 * forgot to take out of the parent.
	 *
	 * Every word has to be there, because one word out of two is how "Avenue
	 * Theatre" would pass for Second Avenue. Three or more allow a single miss.
	 * The abbreviations are the handful English writes without thinking. A file
	 * this fails to recognise stays in the pile to be looked at, which is the
	 * safe way round: the other way would hide a real one.
	 *
	 * @param {string} file
	 * @param {string[]} words From subjectWords()
	 * @return {boolean}
	 */
	function namesSubject( file, words ) {
		if ( !words || !words.length ) {
			return false;
		}
		var text = String( file || '' ).replace( /^File:/, '' )
			.replace( /\.[a-z0-9]+$/i, '' ).toLowerCase(),
			hits = 0,
			matched = {};
		words.forEach( function ( word ) {
			var forms = [ word ];
			if ( ABBREVIATIONS[ word ] ) {
				forms.push( ABBREVIATIONS[ word ] );
			}
			var found = forms.some( function ( form ) {
				return new RegExp( '(^|[^a-z0-9])' + form + '([^a-z0-9]|$)' )
					.test( text );
			} );
			if ( found ) {
				hits++;
				matched[ word ] = true;
			}
		} );
		// A word that only says what kind of thing this is does not have to
		// be there, as long as something else was.
		var named = words.filter( function ( word ) {
			return !TYPE_WORDS[ word ];
		} );
		if ( named.length && named.length < words.length ) {
			return named.every( function ( word ) {
				return matched[ word ];
			} );
		}
		return words.length > 2 ? hits >= words.length - 1 : hits === words.length;
	}

	/**
	 * What kind of finding this is, and why.
	 *
	 * Never a verdict. The two structural readings are the ones the numbers
	 * support: a file below in several places at once is almost always a
	 * general view, and a file whose own name carries the subject of this
	 * category is a file about this category. Everything else is left to be
	 * looked at, which is not the same as being wrong.
	 *
	 * @param {string} file
	 * @param {string[]} cats The categories below that hold it
	 * @param {string[]} words From subjectWords()
	 * @return {Object} { kind, why }
	 */
	function classifyHit( file, cats, words ) {
		if ( ( cats || [] ).length > 1 ) {
			return { kind: 'several',
				why: 'below in ' + cats.length + ' places at once' };
		}
		if ( namesSubject( file, words ) ) {
			return { kind: 'named', why: 'its own name carries this subject' };
		}
		return { kind: 'candidate', why: '' };
	}

	/**
	 * What the file's own history says about the two categories.
	 *
	 * Four answers and no prose. The one that matters is `before`, this
	 * category sitting here first while somebody filed the file below and left
	 * it, which is the only shape that looks like something forgotten rather
	 * than something decided.
	 *
	 * Measured on 22 of the candidates in [[:Category:Second Avenue, Seattle]]:
	 * 8 the same edit, 4 added afterwards, 1 of the forgotten shape, and 9
	 * where the summaries say nothing. Nearly all of them by one editor, the
	 * one who argued in the proposal that these are deliberate, which is what
	 * the history shows them to be.
	 *
	 * @param {Object[]} revisions Oldest first, with comment and timestamp
	 * @param {string} parent
	 * @param {string} child
	 * @return {string} before, after, same or unknown
	 */
	function historyVerdict( revisions, parent, child ) {
		var bare = function ( title ) {
				return String( title ).replace( /^Category:/, '' );
			},
			parentName = bare( parent ),
			childName = bare( child ),
			parentAt = null,
			childAt = null;
		( revisions || [] ).forEach( function ( rev ) {
			var comment = rev.comment || '';
			if ( /remov|delet/i.test( comment ) ) {
				return;                      // it says the opposite
			}
			if ( !parentAt && comment.indexOf( parentName ) !== -1 ) {
				parentAt = rev.timestamp;
			}
			if ( !childAt && comment.indexOf( childName ) !== -1 ) {
				childAt = rev.timestamp;
			}
		} );
		if ( !parentAt || !childAt ) {
			return 'unknown';
		}
		if ( parentAt === childAt ) {
			return 'same';
		}
		return parentAt > childAt ? 'after' : 'before';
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
	 * Which of these subcategories are part of the topic tree.
	 *
	 * A hidden category is not a place a photograph was filed, it is a label
	 * somebody's tooling added. {{Quality image}} puts its file in
	 * [[:Category:Quality images of X]], which sits as a subcategory of X and
	 * is hidden for exactly that reason, so reading it as "below" turns every
	 * assessment into a finding. Measured on
	 * [[:Category:Parque Florestal de Monsanto]]: 114 files on the page and 30
	 * of them also in its hidden quality-images subcategory, which would be
	 * thirty results all working as designed. Across eight categories sampled,
	 * 14 of 355 direct subcategories were hidden and every one of them was an
	 * assessment or a container of categories.
	 *
	 * A subcategory whose own page does not exist has no categoryinfo and is
	 * kept: it still holds files, and that is the kind that collects overlap.
	 *
	 * @param {Object[]} pages
	 * @return {Object} { titles, hidden }
	 */
	function topicOnly( pages ) {
		var titles = [],
			hidden = [];
		( pages || [] ).forEach( function ( page ) {
			if ( ( page.categoryinfo || {} ).hidden ) {
				hidden.push( page.title );
			} else {
				titles.push( page.title );
			}
		} );
		return { titles: titles, hidden: hidden };
	}

	/**
	 * The members of one category of one kind.
	 *
	 * Asked as a generator so that prop=categoryinfo rides along and says
	 * which of them are hidden. That costs nothing: the same one request per
	 * category either way, verified against a category of 500 subcategories
	 * with no warning and the same titles a plain list returns.
	 *
	 * @param {string} title
	 * @param {string} type 'subcat' or 'file'
	 * @param {number} cap Stop asking once this many are in hand
	 * @return {jQuery.Promise} resolving to { titles, hidden, truncated }
	 */
	function members( title, type, cap ) {
		var titles = [],
			hidden = [],
			truncated = false;
		return queryAll( {
			generator: 'categorymembers', gcmtitle: title, gcmtype: type,
			gcmlimit: 500, prop: 'categoryinfo'
		}, function ( pages ) {
			var sorted = topicOnly( pages );
			hidden = hidden.concat( sorted.hidden );
			sorted.titles.forEach( function ( name ) {
				if ( titles.length >= cap ) {
					truncated = true;
					return;
				}
				titles.push( name );
			} );
			return !truncated;
		} ).then( function () {
			return { titles: titles, hidden: hidden, truncated: truncated };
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
						descent.hidden = descent.hidden.concat( got.hidden );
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
	 * How many files and subcategories this category holds.
	 *
	 * One request, and it is what decides whether the reading happens by
	 * itself or waits to be asked for.
	 *
	 * @param {string} title
	 * @return {jQuery.Promise} resolving to { files, subcats }
	 */
	function sizeOf( title ) {
		var size = { files: 0, subcats: 0 };
		return queryAll( {
			prop: 'categoryinfo', titles: title
		}, function ( pages ) {
			pages.forEach( function ( page ) {
				var info = page.categoryinfo || {};
				size = { files: info.files || 0, subcats: info.subcats || 0 };
			} );
		} ).then( function () {
			return size;
		} );
	}

	/**
	 * Is this category one of somebody's own.
	 *
	 * COM:OVERCAT exempts user categories in as many words, so a tool that
	 * reports two thousand findings in one of them is reporting nothing.
	 *
	 * @param {string} title
	 * @return {jQuery.Promise} resolving to boolean
	 */
	function isUserCategory( title ) {
		var own = false;
		return queryAll( {
			prop: 'templates', titles: title,
			tltemplates: USER_CATEGORY.join( '|' ), tllimit: 'max'
		}, function ( pages ) {
			pages.forEach( function ( page ) {
				if ( ( page.templates || [] ).length ) {
					own = true;
				}
			} );
		} ).then( function () {
			return own;
		} );
	}

	/**
	 * The edit summaries of one file, oldest first.
	 *
	 * rvlimit cannot be used with more than one title, which is one request
	 * per file and the reason the history is a second, deliberate step rather
	 * than part of the run.
	 *
	 * @param {string} file
	 * @return {jQuery.Promise} resolving to revisions
	 */
	function revisionsOf( file ) {
		var revs = [];
		return queryAll( {
			prop: 'revisions', titles: file, rvprop: 'timestamp|comment',
			rvlimit: 'max', rvdir: 'newer'
		}, function ( pages ) {
			pages.forEach( function ( page ) {
				revs = revs.concat( page.revisions || [] );
			} );
		} ).then( function () {
			return revs;
		} );
	}

	/* --------------------------------------------------------------- ui */

	function link( title ) {
		return $( '<a>' ).attr( {
			href: mw.util.getUrl( title ), target: '_blank'
		} ).text( title.replace( /^(Category|File):/, '' ) );
	}

	/**
	 * The files the category page is already showing, by title.
	 *
	 * The answer belongs on those thumbnails and not in a gallery of its own.
	 * The page has drawn them, the reader is looking at them, and a second copy
	 * underneath would be the same pictures twice and a scroll between the
	 * question and the thing it is about.
	 *
	 * @return {Object} file title -> the gallerybox element
	 */
	function shownFiles() {
		var found = {};
		$( '.gallerybox a.galleryfilename' ).each( function () {
			var title = this.getAttribute( 'title' );
			if ( title && title.indexOf( 'File:' ) === 0 ) {
				found[ title ] = $( this ).closest( '.gallerybox' )[ 0 ];
			}
		} );
		return found;
	}

	/** Take the marks off, so a second run does not stack on the first. */
	function undecorate() {
		$( '.cso-mark' ).remove();
		$( '.cso-hit' ).removeClass( 'cso-hit' );
		$( '.cso-look' ).removeClass( 'cso-look' );
		marks = {};
	}

	/**
	 * Mark the thumbnails of the files that are also below.
	 *
	 * One subcategory, which is most of them, is named outright: reading it
	 * costs nothing and a click would. Several are counted and open into the
	 * list, because a photograph in five of them is almost always a general
	 * view and the number says that faster than the names do.
	 *
	 * @param {Object} hits file -> [ categories ]
	 * @return {number} How many of the findings are on this page
	 */
	function decorate( hits, kinds, nonDiff ) {
		var shown = shownFiles(),
			marked = 0;
		marks = {};
		Object.keys( hits ).forEach( function ( file ) {
			var box = shown[ file ];
			if ( !box ) {
				return;                      // on another page of the category
			}
			marked++;
			var kind = ( kinds || {} )[ file ] || { kind: 'candidate', why: '' };
			box.classList.add( kind.kind === 'candidate' ? 'cso-look' : 'cso-hit' );
			var cats = hits[ file ],
				$mark = $( '<div>' ).addClass( 'cso-mark' );
			marks[ file ] = { mark: $mark, box: box };
			if ( cats.length === 1 ) {
				$mark.append( $( '<span>' ).text( 'also in ' ), link( cats[ 0 ] ) );
				if ( ( nonDiff || {} )[ cats[ 0 ] ] ) {
					// The subcategory says outright that its content is in the
					// parent as well, so this one is answered already.
					$mark.append( $( '<div>' ).addClass( 'cso-why' )
						.text( 'that subcategory is marked non-diffusing' ) );
				}
			} else {
				var $others = $( '<ul>' ).addClass( 'cso-others' );
				cats.forEach( function ( cat ) {
					$others.append( $( '<li>' ).append( link( cat ) ) );
				} );
				$mark.append( $( '<details>' ).append(
					$( '<summary>' ).text( 'also in ' + cats.length +
						' subcategories' ),
					$others
				) );
			}
			if ( kind.why ) {
				$mark.append( $( '<div>' ).addClass( 'cso-why' ).text( kind.why ) );
			}
			$( box ).find( '.gallerytext' ).append( $mark );
		} );
		return marked;
	}

	/**
	 * Ask the history about the files nothing else explained.
	 *
	 * One request each, so it is a second step and only over the ones left.
	 *
	 * @param {Object} result
	 * @param {Function} say
	 * @return {jQuery.Promise}
	 */
	function askHistory( result, say ) {
		var left = Object.keys( result.hits ).filter( function ( file ) {
			return result.kinds[ file ].kind === 'candidate' && marks[ file ];
		} ).slice( 0, HISTORY_CAP ),
			done = 0,
			forgotten = 0,
			quiet = 0;
		return left.reduce( function ( chain, file ) {
			return chain.then( function () {
				if ( stopped ) {
					return null;
				}
				return revisionsOf( file ).then( function ( revs ) {
					done++;
					say( 'Reading histories, ' + done + '/' + left.length );
					var says = historyVerdict( revs, result.counts.root,
							result.hits[ file ][ 0 ] ),
						box = marks[ file ].box;
					// The border says it, the tooltip spells it out, and the
					// mark itself gains no more words.
					$( box ).attr( 'title', HISTORY_SAYS[ says ] );
					if ( says === 'before' ) {
						forgotten++;
						box.classList.remove( 'cso-look' );
						box.classList.add( 'cso-left' );
					} else if ( says !== 'unknown' ) {
						// Somebody decided this one, so it stops standing out
						// and stops being counted as unexplained.
						quiet++;
						box.classList.remove( 'cso-look' );
						box.classList.add( 'cso-hit' );
					}
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			return { read: left.length, forgotten: forgotten, quiet: quiet };
		} );
	}

	/**
	 * The whole answer, in one line.
	 *
	 * Everything else is on the thumbnails. A paragraph of preamble above a
	 * page of pictures is a paragraph nobody reads twice, so what is left here
	 * is the four numbers that say whether this category is worth a minute:
	 * how many files were read, how many are also below, and how many of those
	 * nothing explains. The caution that none of this is a fault is true and
	 * belongs somewhere, but on the hundredth run it is furniture, so it is in
	 * the line's own tooltip.
	 *
	 * @param {Object} result
	 * @return {Object} { text, title }
	 */
	function summaryLine( result ) {
		var counts = result.counts,
			caution = 'A file being in a category and below it describes the ' +
				'tree, not a fault. A photograph can belong in a street ' +
				'category and in the category of a building on that street. ' +
				'Nothing here has been edited or saved.';
		if ( result.userCategory ) {
			caution = 'This is a user category, and the over-categorisation ' +
				'rule exempts those. ' + caution;
		}
		if ( counts.hidden ) {
			caution = plural( counts.hidden, 'hidden category',
				'hidden categories' ) + ' below this one ' +
				( counts.hidden === 1 ? 'was' : 'were' ) + ' left out. ' +
				'A quality or featured category is a label put on the file, ' +
				'not a place it was filed. ' + caution;
		}
		if ( !counts.cats ) {
			return { text: 'No subcategories, so there is nothing below this ' +
				'one for a file to be in as well.', title: caution };
		}
		if ( !counts.matched ) {
			return { text: 'None of the ' + plural( counts.files, 'file' ) +
				' on this page is in one of the ' +
				plural( counts.cats, 'category', 'categories' ) + ' below.',
			title: caution };
		}
		// Once the histories have been read, some of what nothing explained
		// is explained, so the number here is the number of borders that are
		// still standing out on the page.
		var left = counts.candidate - ( result.quiet || 0 ),
			text = counts.matched + ' of the ' + plural( counts.files, 'file' ) +
				' on this page are also in one of the ' +
				plural( counts.cats, 'category', 'categories' ) + ' below, and ' +
				left + ' of those are not explained by anything.';
		if ( result.forgotten ) {
			text += ' ' + result.forgotten +
				( result.forgotten === 1 ?
					' of them was filed below after this category was already ' +
						'on it.' :
					' of them were filed below after this category was already ' +
						'on them.' );
		}
		if ( result.userCategory ) {
			text = 'User category, exempt from the rule. ' + text;
		}
		if ( result.stopped ) {
			text = 'Stopped part way. ' + text;
		}
		if ( result.truncatedCats ) {
			text += ' The tree was cut off at ' + MAX_CATEGORIES +
				' categories.';
		}
		return { text: text, title: caution };
	}

	/**
	 * Run the whole thing for this page.
	 *
	 * @param {string} root
	 * @param {number} depth
	 * @param {Function} say
	 * @return {jQuery.Promise}
	 */
	function run( root, depth, say ) {
		var result = { counts: { root: root, depth: depth },
			words: subjectWords( root ) };
		return isUserCategory( root ).then( function ( own ) {
			result.userCategory = own;
			return crawl( root, depth, say );
		} ).then( function ( descent ) {
			result.descent = descent;
			result.truncatedCats = descent.truncated;
			result.counts.cats = below( descent ).length;
			result.counts.hidden = descent.hidden.length;
			// The files are the ones the page is showing, which is a read of
			// the DOM rather than a request, and it is also the answer to a
			// category of nine thousand: page through it and each page reads
			// itself. Every finding is then in front of the reader by
			// construction, with nothing hiding on a page they are not on.
			var files = Object.keys( shownFiles() );
			result.counts.files = files.length;
			if ( !files.length || !result.counts.cats ) {
				return {};
			}
			return overlap( files, below( result.descent ), say );
		} ).then( function ( hits ) {
			result.hits = hits;
			result.groups = groupHits( hits );
			result.counts.matched = Object.keys( hits ).length;
			result.counts.multi = elsewhereCount( Object.keys( hits ), hits );
			// What each finding looks like, and why. Never a verdict, and it
			// fails towards "look at it" rather than towards "settled".
			result.kinds = {};
			result.counts.named = 0;
			result.counts.several = 0;
			result.counts.candidate = 0;
			Object.keys( hits ).forEach( function ( file ) {
				var kind = classifyHit( file, hits[ file ], result.words );
				result.kinds[ file ] = kind;
				result.counts[ kind.kind ]++;
			} );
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
			result.marks = decorate( result.hits || {}, result.kinds || {},
				result.marked || {} );
			return result;
		} );
	}

	/**
	 * The whole interface, which is a line of text.
	 *
	 * There is nothing to press. The reading happens when the page opens and
	 * writes itself onto the thumbnails, so a button would only be a step
	 * between somebody and an answer they already wanted. What is left in the
	 * line is what a run has to say for itself, and the two things that cannot
	 * be assumed live in it as words rather than as furniture, stopping a run
	 * while it goes and reading the histories afterwards.
	 *
	 * Depth stays at direct subcategories, which is where nearly all the
	 * overlap sits and what the proposal settled on. Anybody who wants two can
	 * set window.commonsSubcatOverlapDepth = 2 in their common.js.
	 */
	function buildPanel() {
		var root = mw.config.get( 'wgPageName' ).replace( /_/g, ' ' ),
			depth = Math.min( MAX_DEPTH, Math.max( 1,
				parseInt( window.commonsSubcatOverlapDepth, 10 ) || 1 ) ),
			last = null,
			$progress = $( '<span>' ).addClass( 'cso-progress' ),
			$text = $( '<span>' ).addClass( 'cso-text' ),
			$actions = $( '<span>' ).addClass( 'cso-actions' );

		$progress.hide();

		function say( text, title ) {
			$text.text( text ).attr( 'title', title || '' );
		}
		function working( on ) {
			$progress.toggle( !!on );
		}
		/**
		 * A thing to click that is a word in the line, not a button beside it.
		 *
		 * @param {string} label
		 * @param {Function} fn
		 * @return {jQuery}
		 */
		function action( label, fn ) {
			return $( '<a>' ).addClass( 'cso-action' ).attr( 'href', '#' )
				.text( label ).on( 'click', function ( e ) {
					e.preventDefault();
					fn();
				} );
		}

		function readHistories() {
			if ( !last ) {
				return $.Deferred().resolve().promise();
			}
			running = true;
			working( true );
			$actions.empty().append( action( 'stop', function () {
				stopped = true;
			} ) );
			return askHistory( last, say ).then( function ( got ) {
				last.forgotten = got.forgotten;
				last.quiet = got.quiet;
				var line = summaryLine( last );
				say( line.text, line.title );
			} ).always( function () {
				running = false;
				stopped = false;
				working( false );
				$actions.empty();
			} );
		}

		function start() {
			if ( running ) {
				return;
			}
			running = true;
			stopped = false;
			working( true );
			undecorate();
			$actions.empty().append( action( 'stop', function () {
				stopped = true;
			} ) );
			last = null;
			run( root, depth, say ).then( function ( result ) {
				last = result;
				var line = summaryLine( result );
				say( line.text, line.title );
				$actions.empty();
				if ( !result.counts.candidate ) {
					return null;
				}
				// The history is one request per file, so a handful of them
				// reads itself and a pile of them offers to. Nobody should
				// have to press anything to be told what the wiki already
				// knows about ten files.
				if ( result.counts.candidate <= AUTO_HISTORY ) {
					return readHistories();
				}
				$actions.append( action( 'read the history of the ' +
					plural( result.counts.candidate, 'file' ) + ' left',
				readHistories ) );
			}, function ( code ) {
				say( 'The wiki refused a request: ' + code );
				$actions.empty();
			} ).always( function () {
				// The histories, when they run, take over both flags before
				// this fires, and set them back themselves.
				if ( !running ) {
					return;
				}
				running = false;
				stopped = false;
				working( false );
			} );
		}

		var $box = $( '<div>' ).addClass( 'cso-box' )
				.append( $progress, $text, $actions ),
			$media = $( '#mw-category-media' ),
			$gallery = $media.find( '.gallery' ).first();
		// Right above the files, under the "Media in category" heading, since
		// that is what it writes on.
		if ( $gallery.length ) {
			$gallery.before( $box );
		} else if ( $media.length ) {
			$media.append( $box );
		} else if ( $( '.mw-category-generated' ).length ) {
			$( '.mw-category-generated' ).first().before( $box );
		} else {
			$( '#mw-content-text' ).append( $box );
		}

		// Setting window.commonsSubcatOverlapAuto = false leaves the line
		// there with the reading behind a word.
		if ( window.commonsSubcatOverlapAuto === false ) {
			say( '' );
			$actions.append( action( 'read this category', start ) );
			return;
		}
		sizeOf( root ).then( function ( size ) {
			if ( !size.subcats ) {
				return;                      // nothing below, nothing to read
			}
			if ( size.subcats <= AUTO_SUBCATS ) {
				start();
				return;
			}
			// Wide trees cost more than a page view should, so this one waits
			// for somebody to want it.
			say( plural( size.subcats, 'subcategory', 'subcategories' ) +
				' below this one, which is more than is read on sight.' );
			$actions.append( action( 'read it anyway', start ) );
		} );
	}

	var CSS = [
		'.cso-box{margin:.6em 0;font-size:.95em;line-height:1.6}',
		'.cso-action{margin-left:.6em}',
		// The bar that says it is working. A gradient walking across a thin
		// line, which needs no widget and no icons.
		'.cso-progress{display:inline-block;width:7em;height:.5em;' +
			'margin-right:.6em;vertical-align:middle;border-radius:2px;' +
			'background:linear-gradient(90deg,#eaecf0 25%,#36c 50%,#eaecf0 75%);' +
			'background-size:400% 100%;animation:cso-slide 1.4s linear infinite}',
		'@keyframes cso-slide{0%{background-position:100% 0}' +
			'100%{background-position:0 0}}',
		// The mark on the page's own thumbnail, and the box it sits in.
		'.cso-mark{margin-top:.25em;font-size:.85em;line-height:1.3}',
		'.cso-mark summary{cursor:pointer}',
		'.cso-others{margin:.2em 0 0 .6em;padding:0;list-style:none}',
		'.cso-why{color:#54595d}',
		// Pale for the ones something explains, strong for the ones left. A
		// border alone is a hairline in a wall of two hundred thumbnails, so
		// each one is also a wash of its own colour: at a glance the page has
		// patches rather than edges, and one red file in two hundred is
		// something the eye lands on rather than something to hunt for. The
		// alpha is low enough that the photograph is still the photograph. The
		// edges are a step darker than the wash they sit on, which is what
		// makes them read as edges over a photograph rather than as a haze.
		//
		// The wash is an inset shadow rather than a background, and that is
		// not a flourish. Measured on his own dark mode gadget, which repaints
		// background-color on everything it touches: a plain rgba background
		// came back as the gadget's own opaque grey, an overlay child was
		// painted over as well, and only !important or this survived. An inset
		// shadow wins without an !important war that the next gadget update
		// would restart. Outline rather than border for the edge, since a
		// border would widen the box and reflow the gallery.
		'.gallerybox.cso-hit{outline:2px solid #c8ccd1;border-radius:2px;' +
			'box-shadow:inset 0 0 0 999px rgba(127,127,127,.10)}',
		'.gallerybox.cso-look{outline:2px solid #edab00;border-radius:2px;' +
			'box-shadow:inset 0 0 0 999px rgba(255,204,51,.18)}',
		'.gallerybox.cso-left{outline:2px solid #b32424;border-radius:2px;' +
			'box-shadow:inset 0 0 0 999px rgba(221,51,51,.16)}'
	].join( '\n' );

	/* --------------------------------------------------------- boot */

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			packBatches: packBatches,
			topicOnly: topicOnly,
			newDescent: newDescent,
			addSubcats: addSubcats,
			below: below,
			pathOf: pathOf,
			groupHits: groupHits,
			elsewhereCount: elsewhereCount,
			subjectWords: subjectWords,
			namesSubject: namesSubject,
			classifyHit: classifyHit,
			historyVerdict: historyVerdict,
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
