// [[Category:User scripts by Wilfredor|commons-promotion-filer]] <nowiki>
/**
 * File your own promoted pictures in your own categories.
 *
 * What it is for
 * --------------
 * QICbot, FPCBot and VICBot2 leave a notice on your talk page every time a picture of
 * yours is promoted, and those notices are the only complete record of what
 * you have had promoted. Nothing files the picture into the category you keep
 * them in, so the category drifts behind the notices, quietly, for years.
 *
 * Measured on this author's talk page on 2026-09-27, before any of this was
 * written: 705 Quality Image notices and 170 Featured Picture ones across the
 * talk page and its 44 archives, against 1703 files in
 * [[:Category:Quality images by Wilfredor]] and 216 in
 * [[:Category:Featured pictures by User:Wilfredor]]. 152 promoted files were
 * missing from the first and 55 from the second.
 *
 * What it writes
 * --------------
 * The category, at the end of the file page, and the template that says what
 * the picture was promoted to. Until December 2026 it wrote the category and
 * no more. The bots leave one template each, so a picture promoted three
 * times ended up with {{Assessments|featured=1}}, {{QualityImage}} and {{VI}}
 * in three corners of its page, and Commons has one that says it all,
 * {{Assessments|featured=1|quality=1|valued=1}}. See markAwards.
 *
 * All of it in one edit for each file, and on one press: there is no list to
 * approve first. The page of your talk page then loses the notices of what
 * was filed.
 *
 * One other page, and only when you press for it: the page of your own
 * category, when it is not where Pi bot counts these categories from or has
 * no page at all. See offerStatistics.
 *
 * What it refuses to write
 * -----------------------
 * A file somebody else uploaded. You may nominate other people's pictures, and
 * 4 of those 152 and 7 of those 55 were other people's: a category that says
 * "by User:Wilfredor" must not collect them. They are listed as skipped rather
 * than silently dropped.
 *
 * Reading the whole trail is cheap
 * --------------------------------
 * The talk page and its archives are 45 pages, which is 3 requests and 2.7
 * seconds, measured. So it reads all of them and compares the result with the
 * category, rather than walking backwards until it meets a file that is
 * already filed: promotions are not archived in the order they happened, and
 * one file filed by hand out of order would stop that walk early.
 *
 * Which subpages those are is asked, not guessed from their names, and the
 * asking happens before the buttons are drawn: the same answer says whether
 * this account has any promotion notices at all, and a button that files
 * Quality Images for somebody who has never had one is an offer to do
 * nothing. See noticePages.
 *
 * Credits
 * -------
 * The notices it reads are written by [[User:QICbot|QICbot]],
 * [[User:FPCBot|FPCBot]] and [[User:VICBot2|VICBot2]]; nothing here is copied
 * from any of them.
 */
( function () {
	'use strict';

	var QI_TEMPLATE = 'QICpromoted',
		// VICbot's notice. Its first parameter is the bare file name, with no
		// "File:" in front: {{VICpromoted|Laguna El Suero.jpg|scope|...}}, as
		// the 11 pages of this author's archives that carry one write it.
		VI_TEMPLATE = 'VICpromoted',
		// A promoted set is announced by one notice that names the SET, with
		// its files in a gallery FPCBot writes right above it. FPpromotionSet is
		// the shape until August 2025, its parameter the whole nomination page;
		// FPpromotionSet2 the one since, its parameter the set's title.
		SET_TEMPLATES = [ 'FPpromotionSet', 'FPpromotionSet2' ],
		FP_TEMPLATES = [ 'FPpromotion' ].concat( SET_TEMPLATES ),
		// The API takes fifty titles a request, and twenty pages of talk
		// archive at once is already more wikitext than any of them.
		READ_BATCH = 20,
		CHECK_BATCH = 50,
		// The pass that reads page text. Fifty file pages of wikitext in one
		// answer is a bigger reply than any of the others, so it is smaller.
		TEXT_BATCH = 25,
		// Between two edits. Nothing here is urgent and 150 edits in a row
		// from a browser should not read as a bot run.
		EDIT_PAUSE_MS = 700,
		// How many of the account's latest uploads are read for the names it
		// is credited as. Asked once, the first time the categories are.
		CREDIT_SAMPLE = 20,
		SETTINGS_KEY = 'cpf-categories',
		// Where Pi bot looks, once a day, for the categories it counts. A
		// category of somebody's pictures that sits directly in one of these is
		// a row of the page beside it; anywhere else, however near, it is not.
		// Said by Mike Peel on 20 November 2026, about the Featured Pictures
		// category of this script's own author, which had been taken out of
		// its parent in 2024 and was missing from the table since.
		STATS_PARENTS = {
			qi: 'Quality images by user',
			fp: 'Featured pictures by creator',
			vi: 'Valued images by user'
		},
		STATS_PAGES = {
			qi: 'Commons:Quality images by user',
			fp: 'Commons:Featured pictures/Statistics/Featured pictures by creator',
			vi: 'Commons:Valued images by user'
		},
		KINDS = [ 'qi', 'fp', 'vi' ],
		VIA = ' (via [[User:Wilfredor/commons-promotion-filer.js|' +
			'commons-promotion-filer]])',
		// Every name each award template answers to, its redirects included,
		// as the wiki listed them on 2026-12-23. The case counts, all but the
		// first letter's: {{VI}} is a Valued Image and {{vi}}, which is
		// Template:Vi, is a description in Vietnamese.
		AWARD_TEMPLATES = {
			Assessments: 'all', 'Featured picture mul': 'all',
			'Quality image': 'qi', 'Quality Image': 'qi', QualityImage: 'qi',
			'Valued image': 'vi', VI: 'vi',
			'Featured picture': 'fp', FeaturedPicture: 'fp', FP: 'fp',
			'VI-former': 'viFormer', DelistedPicture: 'fpFormer'
		},
		MONTHS = [ 'january', 'february', 'march', 'april', 'may', 'june', 'july',
			'august', 'september', 'october', 'november', 'december' ];

	/** What a kind's notices are called, in the order they are looked for. */
	function templatesOf( kind ) {
		return kind === 'fp' ? FP_TEMPLATES :
			[ kind === 'vi' ? VI_TEMPLATE : QI_TEMPLATE ];
	}

	/**
	 * Every file named by a promotion notice in this wikitext.
	 *
	 * The notices are template calls whose first parameter is the file:
	 * {{QICpromoted|File:X.jpg|the nomination|the review}}. Underscores and
	 * spaces are the same title on Commons, so they are normalised here, and
	 * the leading "File:" is kept because everything downstream is a title.
	 *
	 * @param {string} wikitext
	 * @param {string[]} templates Template names to look for
	 * @return {string[]} file titles, in the order they appear
	 */
	function filesInNotices( wikitext, templates ) {
		var out = [],
			seen = {},
			text = String( wikitext || '' );
		function add( title ) {
			if ( title && !seen[ title ] ) {
				seen[ title ] = true;
				out.push( title );
			}
		}
		templates.forEach( function ( name ) {
			var re = new RegExp( '\\{\\{\\s*' + name.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ) +
				'\\s*\\|\\s*([^|}\n]+)', 'gi' ),
				set = SET_TEMPLATES.indexOf( name ) !== -1,
				m;
			while ( ( m = re.exec( text ) ) ) {
				if ( set ) {
					// The parameter is the set, not a file; the files are the
					// gallery above the notice.
					( ( setGallery( text, m.index ) || {} ).files || [] ).forEach( add );
				} else {
					add( normaliseTitle( m[ 1 ], name === VI_TEMPLATE ) );
				}
			}
		} );
		return out;
	}

	/**
	 * The gallery of a set notice, and the files in it.
	 *
	 * FPCBot announces a promoted set with a gallery of its files and, on the
	 * very next line, the notice naming the set. The first set this author had
	 * promoted, on 2026-11-12, is what showed that reading only the notice
	 * finds nothing to file: its two pictures were in the gallery and nowhere
	 * else. Measured on 2026-11-13 over the talk pages that carry set notices,
	 * 51 of the old shape and 21 of the new: every gallery was directly above
	 * its notice with nothing but whitespace between. That is what is required
	 * here, so a gallery further up, which is somebody else's, is never read
	 * and never taken off a page.
	 *
	 * The old shape writes the first file on the same line as the gallery tag
	 * and no captions; the new one indents each file and captions it. Both are
	 * a title before the first pipe of a line.
	 *
	 * @param {string} text
	 * @param {number} at Index of the {{ that opens the set notice
	 * @return {Object|null} { start, end, files, complete } where start..end is
	 *  the gallery with its tags, and complete says every line of it was a file;
	 *  null when the notice has no gallery of its own
	 */
	function setGallery( text, at ) {
		var before = String( text || '' ).slice( 0, at ),
			close = /<\/gallery\s*>(\s*)$/i.exec( before );
		if ( !close ) {
			return null;
		}
		var start = before.toLowerCase().lastIndexOf( '<gallery', close.index ),
			opened = start === -1 ? -1 : before.indexOf( '>', start );
		if ( opened === -1 || opened > close.index ) {
			return null;
		}
		var files = [],
			complete = true;
		before.slice( opened + 1, close.index ).split( '\n' ).forEach( function ( line ) {
			if ( !line.trim() ) {
				return;
			}
			var title = normaliseTitle( line.split( '|' )[ 0 ] );
			if ( !title ) {
				complete = false;
			} else if ( files.indexOf( title ) === -1 ) {
				files.push( title );
			}
		} );
		return files.length ? {
			start: start,
			end: close.index + close[ 0 ].length - close[ 1 ].length,
			files: files,
			complete: complete
		} : null;
	}

	/**
	 * How many set notices in this wikitext have no gallery that can be read.
	 *
	 * Those name a set and nothing this can file, and the one thing worse than
	 * not filing them is not saying so: the count is shown with the plan.
	 *
	 * @param {string} wikitext
	 * @return {number}
	 */
	function unreadSets( wikitext ) {
		var text = String( wikitext || '' ),
			re = new RegExp( '\\{\\{\\s*(?:' + SET_TEMPLATES.join( '|' ) + ')\\s*\\|', 'gi' ),
			n = 0,
			m;
		while ( ( m = re.exec( text ) ) ) {
			if ( !setGallery( text, m.index ) ) {
				n++;
			}
		}
		return n;
	}

	/**
	 * VICBot2 writes L&#39;Ame for L'Ame in its notices. Asked of the wiki as
	 * written, everything after the # is a section, and the picture is one
	 * that does not exist.
	 */
	function decodeEntities( raw ) {
		return String( raw || '' ).replace( /&#(\d+);/g, function ( all, code ) {
			return String.fromCharCode( Number( code ) );
		} ).replace( /&#x([0-9a-f]+);/gi, function ( all, code ) {
			return String.fromCharCode( parseInt( code, 16 ) );
		} ).replace( /&quot;/g, '"' ).replace( /&amp;/g, '&' );
	}

	/**
	 * A title as Commons means it: spaces, not underscores, and one space
	 * where a run of them was. The notices are written by two different bots
	 * over fifteen years and both spellings are in there.
	 *
	 * @param {string} raw
	 * @return {string}
	 */
	function normaliseTitle( raw, bare ) {
		var t = decodeEntities( raw ).replace( /_/g, ' ' ).replace( /\s+/g, ' ' ).trim();
		if ( !t ) {
			return '';
		}
		// The VI notice names the file without its namespace. Only a name with
		// a file extension is taken as one, so a stray word is still nothing.
		if ( bare && !/^(?:File|Image)\s*:/i.test( t ) && /\.[A-Za-z0-9]{2,5}$/.test( t ) &&
			!/[:#<>[\]{}|]/.test( t ) ) {
			t = 'File:' + t;
		}
		// A notice always names a file; a stray parameter that does not is not
		// one of ours.
		if ( !/^(?:File|Image)\s*:/i.test( t ) ) {
			return '';
		}
		return 'File:' + t.replace( /^(?:File|Image)\s*:\s*/i, '' );
	}

	/**
	 * The value of the Author field, and the user it names if it names one.
	 *
	 * The same rule commons-nominator applies at QIC, for the same reason:
	 * whose picture this is, is what the file page says, not who happened to
	 * press upload last. Brace counting rather than a lazy regular expression,
	 * so a field holding {{Creator:Someone}} or a wikilink does not end at the
	 * first pipe inside it.
	 *
	 * @param {string} wikitext
	 * @return {Object} { raw, username }
	 */
	function fieldValue( wikitext, label ) {
		var wt = String( wikitext || '' ),
			found = label.exec( wt );
		if ( !found ) {
			return null;
		}
		var start = found.index + found[ 0 ].length,
			depth = 0,
			end = wt.length,
			i;
		for ( i = start; i < wt.length; i++ ) {
			var ch = wt.charAt( i ),
				next = wt.charAt( i + 1 );
			if ( ch === '{' && next === '{' ) {
				depth++; i++; continue;
			}
			if ( ch === '}' && next === '}' ) {
				if ( !depth ) { end = i; break; }
				depth--; i++; continue;
			}
			if ( ch === '[' && next === '[' ) {
				depth++; i++; continue;
			}
			if ( ch === ']' && next === ']' ) {
				if ( !depth ) { end = i; break; }
				depth--; i++; continue;
			}
			if ( !depth && ( ch === '|' || ch === '\n' ) ) {
				end = i;
				break;
			}
		}
		return wt.slice( start, end ).trim();
	}

	function authorField( wikitext ) {
		var found = fieldValue( wikitext,
			/\|\s*(?:[Aa]uthor|[Aa]rtist|[Pp]hotographer)\s*=\s*/g );
		if ( found === null ) {
			return { raw: null, username: null, linked: false };
		}
		var raw = found,
			// [[User:X]], [[User:X|label]], [[:en:User:X|label]] and the bare
			// name, which is how half of these pages are written.
			link = /\[\[\s*(?::?[a-z-]+:)?User\s*:\s*([^|\]]+)/i.exec( raw ) ||
				// {{U|name}}, {{user|name}}, {{ut|name}}: the short way half of
				// Commons credits an editor, and the way the author of
				// [[:File:Periodic table large.svg]] is credited. Read as "no
				// name at all" it made somebody else's drawing look unclaimed.
				/\{\{\s*(?:u|user|ut|userlink)\s*\|\s*([^|}]+)/i.exec( raw ),
			name = link ? link[ 1 ] :
				( /^[^[{|<]+$/.test( raw ) ? raw.replace( /\s*\(.*\)\s*$/, '' ) : null );
		// Whether the name is a LINK to an account or loose text matters. A
		// linked account is definitely another editor. Loose text is often the
		// uploader's own name written out, which is why it is not enough on
		// its own to say the picture belongs to somebody else.
		return { raw: raw, username: name ? name.trim() : null, linked: !!link };
	}

	/**
	 * Every page in user space that this author field points at.
	 *
	 * An Author field is not always one name. This one, on
	 * [[:File:Ballet Don Quijote en Teatro Teresa Carreño 3.jpg]], is two:
	 *
	 *   Theatrical Artwork by [[User:Laura Fiorucci|Laura Fiorucci]].
	 *   Picture by {{User:The Photographer/info}}
	 *
	 * The first name is the choreographer, the second is an attribution
	 * template of the photographer's own, and reading the field left to right
	 * gives the wrong one. Following where each points answers it without
	 * parsing English: User:The Photographer/info is a redirect to
	 * User:Wilfredor/info, so the field does name him, in the second half.
	 *
	 * @param {string} raw The author field
	 * @return {string[]} titles, "User:..." with no duplicates
	 */
	function userPagesIn( raw ) {
		var text = String( raw || '' ),
			out = [],
			patterns = [
				// [[User:X]], [[User:X|label]], [[:en:User:X]]
				/\[\[\s*(?::?[a-z-]+:)?(User\s*:[^|\]]+)/gi,
				// {{User:X/info}} and anything else transcluded from user space
				/\{\{\s*(User\s*:[^|}]+)/gi
			];
		patterns.forEach( function ( re ) {
			var m;
			while ( ( m = re.exec( text ) ) ) {
				var title = m[ 1 ].replace( /\s+/g, ' ' ).replace( /\s*:\s*/, ':' ).trim();
				if ( title && out.indexOf( title ) === -1 ) {
					out.push( title );
				}
			}
		} );
		return out;
	}

	/** Whether this page title is in that user's own space. */
	/**
	 * The source field, read the same way as the author field.
	 *
	 * A photograph of an artwork is an {{Artwork}} whose artist is the painter
	 * and whose source says who took the photograph:
	 * [[:File:Miranda en la Carraca by Arturo Michelena.jpg]] reads
	 * "Photographed by [[User:Wilfredor]]" there and names nobody in its
	 * author field at all. Reading the author field alone leaves the
	 * photograph of a painting looking unattributed.
	 *
	 * @param {string} wikitext
	 * @return {string}
	 */
	function sourceField( wikitext ) {
		return fieldValue( wikitext, /\|\s*(?:[Ss]ource)\s*=\s*/g );
	}

	/**
	 * The creator pages a field points at: {{Creator:Someone}}.
	 *
	 * @param {string} raw
	 * @return {string[]}
	 */
	function creatorPagesIn( raw ) {
		var text = String( raw || '' ),
			out = [],
			re = /\{\{\s*(Creator\s*:[^|}]+)/gi,
			m;
		while ( ( m = re.exec( text ) ) ) {
			var title = m[ 1 ].replace( /\s+/g, ' ' ).replace( /\s*:\s*/, ':' ).trim();
			if ( title && out.indexOf( title ) === -1 ) {
				out.push( title );
			}
		}
		return out;
	}

	/**
	 * Every page the attribution of this file points at.
	 *
	 * @param {string} wikitext
	 * @return {string[]}
	 */
	function attributionPages( wikitext ) {
		var out = userPagesIn( authorField( wikitext ).raw );
		function add( title ) {
			if ( title && out.indexOf( title ) === -1 ) {
				out.push( title );
			}
		}
		userPagesIn( sourceField( wikitext ) ).forEach( add );
		creatorPagesIn( authorField( wikitext ).raw ).forEach( add );
		// "Photo by {{Creator:Me}} of a painting" is said in the source too:
		// [[:File:A Brazilian family in Rio de Janeiro by Jean-Baptiste Debret
		// 1839.jpg]] was left alone for it on 24 December 2026.
		creatorPagesIn( sourceField( wikitext ) ).forEach( add );
		return out;
	}

	/**
	 * Whether a creator page is this user's own.
	 *
	 * A creator page is a person, and the person can be the user: his own is
	 * [[:Creator:Wilfredo Rafael Rodriguez Hernandez]], which carries
	 * "Alternative names = Wilfredor" and "type = commons user" and does not
	 * link to the account at all. So the page is read rather than followed,
	 * and what is compared is the name.
	 *
	 * @param {string} wikitext Of the creator page
	 * @param {string} user
	 * @return {boolean}
	 */
	function creatorIsUser( wikitext, user ) {
		var wt = String( wikitext || '' ),
			mine = false;
		userPagesIn( wt ).forEach( function ( page ) {
			if ( inUserSpace( page, user ) ) {
				mine = true;
			}
		} );
		var re = /\|\s*(?:Name|Alternative names)\s*=\s*([^\n|}]*)/gi,
			m;
		while ( ( m = re.exec( wt ) ) ) {
			m[ 1 ].split( /[,;\/]/ ).forEach( function ( part ) {
				if ( sameUser( part.trim(), user ) ) {
					mine = true;
				}
			} );
		}
		return mine;
	}

	function inUserSpace( title, user ) {
		var m = /^User\s*:\s*([^/]+)/i.exec( String( title || '' ) );
		return !!m && sameUser( m[ 1 ].trim(), user );
	}

	/** A user name as MediaWiki compares them. */
	function sameUser( a, b ) {
		function canon( x ) {
			return String( x || '' ).replace( /_/g, ' ' ).trim()
				.replace( /^./, function ( c ) {
					return c.toUpperCase();
				} );
		}
		return !!a && !!b && canon( a ) === canon( b );
	}

	/**
	 * Whether this picture is the user's own.
	 *
	 * Reported on 2026-09-27 about [[:File:El Coco, Coche Island.JPG]], which
	 * the tool called somebody else's: he took it and uploaded it in 2007, and
	 * another editor uploaded a cleaned up version of it in 2012. Asking who
	 * uploaded the version that is there NOW answers the wrong question, and
	 * the API will not give the first uploader of fifty files in one request.
	 *
	 * So the Author field decides, which is what the page itself says, and the
	 * uploader is only consulted when there is no author to read and the page
	 * claims own work.
	 *
	 * A name in the Author field is only evidence of somebody ELSE when it is
	 * somebody else: measured on his own files the same day, that field holds
	 * {{U|2012rc}} and [[User:Alvesgaspar]], which are accounts, and also
	 * {{User:The Photographer/info}} and Q15407629, which are not. The first
	 * is a template of his own that redirects to a category of his; the second
	 * is the Wikidata item of the sculptor whose work he photographed. Reading
	 * either as "this belongs to another editor" loses a picture of his.
	 *
	 * @param {string} wikitext
	 * @param {string|null} uploader of the version that is there now
	 * @param {string} user
	 * @param {Object} [accounts] name -> true for names that ARE accounts
	 * @param {Object} [minePages] "User:X" -> true for pages that resolve into
	 *  this user's own space
	 * @return {boolean|null} null when the page says nothing either way
	 */
	function ownsFile( wikitext, uploader, user, minePages ) {
		var author = authorField( wikitext ),
			named = author.username,
			points = attributionPages( wikitext ),
			mine = false;
		// Anywhere in the attribution, not only at the front of the author
		// field. A field reading "Artwork by A. Picture by ME" names two
		// people and the tool wants the second, which is the one that points
		// at the user's own space.
		points.forEach( function ( title ) {
			if ( inUserSpace( title, user ) ||
				( minePages && minePages[ title ] ) ) {
				mine = true;
			}
		} );
		if ( mine ) {
			return true;
		}
		if ( named && sameUser( named, user ) ) {
			return true;
		}
		if ( named && author.linked ) {
			// A linked account that is not this user is another editor.
			return false;
		}
		// The page's own claim of own work, which is the only thing that can
		// outweigh a name written loosely: an own-work file whose author field
		// spells the uploader's real name is the commonest shape of all.
		if ( /\{\{\s*(?:own|self|own photo|own work)\b/i.test( String( wikitext || '' ) ) ) {
			return sameUser( uploader, user );
		}
		if ( named || namesSomebody( author.raw ) ) {
			// Somebody is credited and it is not this user. That the name is
			// not a Commons account does not make the picture unclaimed:
			// [[:File:Grizzly Bear (Ursus arctos ssp.).jpg]] credits a
			// photographer on Flickr, and 18 pictures like it were filed in
			// this user's own category because a name nobody could resolve was
			// read as no name at all.
			return false;
		}
		return null;
	}

	/**
	 * Whether an attribution field credits anybody.
	 *
	 * Own-work markers do not count: a field holding nothing but {{own}} says
	 * the page claims the work, not who made it, and the claim is read
	 * elsewhere.
	 *
	 * @param {string} raw
	 * @return {boolean}
	 */
	function namesSomebody( raw ) {
		var text = String( raw || '' )
			.replace( /<!--[\s\S]*?-->/g, '' )
			.replace( /\{\{\s*(?:own|self|own photo|own work)[^}]*\}\}/gi, '' );
		return /[A-Za-z0-9\u00c0-\u024f]/.test( text );
	}

	/**
	 * What still has to be filed.
	 *
	 * Pure, and separate from every request, because this is the decision the
	 * whole tool exists to make and it is the one worth being able to test.
	 *
	 * @param {string[]} promoted Files named by the notices, already resolved
	 *  through any redirect
	 * @param {Object} inCategory title -> true for what is already filed
	 * @param {Object} owns title -> true, false, or null when not known
	 * @param {Object} exists title -> false when the page is not there
	 * @return {Object} { file: [], filed: [], notYours: [], gone: [] }
	 */
	function planFiling( promoted, inCategory, owns, exists ) {
		var plan = { file: [], filed: [], notYours: [], gone: [] };
		promoted.forEach( function ( title ) {
			if ( inCategory[ title ] ) {
				plan.filed.push( title );
				return;
			}
			if ( exists[ title ] === false ) {
				// Deleted. A rename is not this: those are followed before the
				// plan is made.
				plan.gone.push( title );
				return;
			}
			if ( owns[ title ] !== true ) {
				// False, and also null. Null used to be filed, on the reasoning
				// that a page saying nothing about its author is not evidence
				// of somebody else. It filed 18 pictures by Flickr
				// photographers into this user's own category on 27 September
				// 2026, because a name the tool could not resolve arrived here
				// as null. A category of your own pictures is a claim, and a
				// claim is not made on a maybe: what cannot be established is
				// listed instead, where one tick files it.
				plan.notYours.push( title );
				return;
			}
			plan.file.push( title );
		} );
		return plan;
	}

	/**
	 * Whether this page already carries this category, however it is spelled.
	 *
	 * The API answers the same question for fifty files at a time and that is
	 * what decides the plan; this is the second look, taken at the moment of
	 * writing, against the very text about to be edited. A category added by a
	 * template does not appear in the wikitext, which is why the API answer
	 * comes first and this one can only add a refusal, never an approval.
	 *
	 * @param {string} wikitext
	 * @param {string} category Without the namespace
	 * @return {boolean}
	 */
	function hasCategory( wikitext, category ) {
		var name = String( category || '' ).replace( /^Category:/i, '' ).trim();
		if ( !name ) {
			return false;
		}
		var pattern = name.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ).replace( /[ _]/g, '[ _]' ),
			re = new RegExp( '\\[\\[\\s*Category\\s*:\\s*' + pattern +
				'\\s*(?:\\|[^\\]]*)?\\]\\]', 'i' );
		return re.test( String( wikitext || '' ) );
	}

	/**
	 * The page with the category line added at the end.
	 *
	 * At the end and on its own line, which is where the last category of
	 * every file page written by a human already is. No sort key on a file
	 * page: these categories are read as a list of pictures, not as an index.
	 * A category page put into its statistics parent is the other case and
	 * takes one, because that parent IS read as an index, of people.
	 *
	 * @param {string} wikitext
	 * @param {string} category Without the namespace
	 * @param {string} [sortKey]
	 * @return {string|null} null when it is already there
	 */
	function withCategory( wikitext, category, sortKey ) {
		var name = String( category || '' ).replace( /^Category:/i, '' ).trim();
		if ( !name || hasCategory( wikitext, name ) ) {
			return null;
		}
		return String( wikitext || '' ).replace( /\s+$/, '' ) +
			'\n[[Category:' + name + ( sortKey ? '|' + sortKey : '' ) + ']]';
	}

	/* ---------------------------------------------------- the statistics */

	/**
	 * Who a category of pictures is by, which is what its parent sorts it
	 * under.
	 *
	 * Read off both parents on 2026-11-20: Quality images by Wilfredor sorts
	 * as Wilfredor, Featured pictures by User:Aconcagua as Aconcagua, Quality
	 * images by Mike1979 Russia as Mike1979 Russia. The LAST "by", because the
	 * person is at the end of the name and a subject can come before it, as
	 * in Featured pictures by country by User:Wilfredor. A name with no "by"
	 * in it is its own sort key.
	 *
	 * @param {string} category With or without the namespace
	 * @return {string}
	 */
	function statsSortKey( category ) {
		var name = String( category || '' ).replace( /^Category:/i, '' )
				.replace( /_/g, ' ' ).trim(),
			m = /^.*\bby\s+(?:User\s*:\s*)?(.+)$/i.exec( name );
		return m ? m[ 1 ].trim() : name;
	}

	/**
	 * The page a category of pictures gets when it has none.
	 *
	 * {{User category}} first, which is what Commons asks of a category kept
	 * by one account: it hides the category and lists it with the others, in
	 * one line. It was also the commonest shape among the fifty newest
	 * subcategories of each parent on 2026-11-20, 23 and 25 of them. Then the
	 * parent the statistics are counted from, under who the pictures are by.
	 *
	 * @param {string} kind 'qi' or 'fp'
	 * @param {string} category Without the namespace
	 * @return {string}
	 */
	function newCategoryPage( kind, category ) {
		return '{{User category}}\n[[Category:' + STATS_PARENTS[ kind ] + '|' +
			statsSortKey( category ) + ']]';
	}

	/**
	 * Where a category stands with the statistics, from one answer of the
	 * API: prop=categories, asked about its statistics parent alone, so that
	 * any category in the answer is that one, put there by a line or by a
	 * template.
	 *
	 * @param {Object} [page] The page, as formatversion 2 gives it
	 * @return {string|null} 'counted', 'outside' or 'missing', and null when
	 *  the answer says nothing about it
	 */
	function statsStanding( page ) {
		if ( !page || page.invalid ) {
			return null;
		}
		if ( page.missing ) {
			return 'missing';
		}
		return ( page.categories || [] ).length ? 'counted' : 'outside';
	}

	/**
	 * The names Commons uses for these categories, likeliest first.
	 *
	 * There are two spellings in use for each and no rule about which:
	 * [[:Category:Quality images by Ermell]] and
	 * [[:Category:Quality images by User:Tournasol7]] are both current. Over
	 * twelve accounts sampled on 2026-09-27 the split was 6 to 2 for Quality
	 * images and 4 to 2 for Featured pictures, with the rest keeping no such
	 * category at all. So the guess is a list, the wiki is asked which one is
	 * there, and what is asked the first time is still a question.
	 *
	 * The names the account is credited as come after the two spellings of its
	 * user name. Plozessor, asking on 2026-11-14, credits the pictures as
	 * [[User:Plozessor|Stephan van Helden]] and keeps 5,045 Quality Images in
	 * Category:Quality images by Stephan van Helden, under neither spelling
	 * of Plozessor, so the first run offered two names that account does not
	 * use, and the right ones had to be typed by hand.
	 *
	 * @param {string} kind 'qi', 'fp' or 'vi'
	 * @param {string} user
	 * @param {string[]} [names] The names the account's uploads credit it as
	 * @return {string[]}
	 */
	function categoryCandidates( kind, user, names ) {
		var out = kind === 'fp' ?
				[ 'Featured pictures by User:' + user, 'Featured pictures by ' + user ] :
				kind === 'vi' ?
					[ 'Valued images by ' + user, 'Valued images by User:' + user ] :
					[ 'Quality images by ' + user, 'Quality images by User:' + user ],
			lead = kind === 'fp' ? 'Featured pictures by ' :
				kind === 'vi' ? 'Valued images by ' : 'Quality images by ';
		( names || [] ).forEach( function ( name ) {
			if ( out.indexOf( lead + name ) === -1 ) {
				out.push( lead + name );
			}
		} );
		return out;
	}

	/**
	 * The names an upload's Author field credits this account as.
	 *
	 * Three shapes, measured on the accounts that keep such categories: the
	 * label of a link to the account's own user page, [[User:Plozessor|Stephan
	 * van Helden]]; a Creator template, which is how the author of this
	 * script is credited; and a name written as plain text. The user name itself is not
	 * one of them, it is a candidate already. Somebody else's link is not
	 * either: a picture of another photographer's work names them, not you.
	 *
	 * @param {string} wikitext A file page
	 * @param {string} user
	 * @return {string[]}
	 */
	function creditedNames( wikitext, user ) {
		var author = authorField( wikitext ),
			raw = author.raw || '',
			link = /\[\[\s*(?::?[a-z-]+:)?User\s*:\s*([^|\]]+)\|([^\]]+)\]\]/gi,
			creator = /\{\{\s*Creator\s*:\s*([^|}]+)/gi,
			out = [],
			m;
		function add( name ) {
			var clean = String( name || '' ).replace( /<[^>]*>/g, '' )
				// The apostrophes of italic and bold markup, by character code:
				// a bare one inside a pattern reads as the start of a string to
				// anything that scans this file for strings, the tests included.
				.replace( new RegExp( String.fromCharCode( 39 ) + '{2,}', 'g' ), '' )
				.replace( /&nbsp;|\s+/g, ' ' ).trim();
			// A category name cannot hold these, and a label that does is
			// markup this did not take apart, not a name.
			if ( clean && clean.length <= 100 && !/[[\]{}|#<>=]/.test( clean ) &&
				!sameUser( clean, user ) && out.indexOf( clean ) === -1 ) {
				out.push( clean );
			}
		}
		while ( ( m = link.exec( raw ) ) ) {
			// A subpage of the account's own, User:X/info, is still X.
			if ( sameUser( m[ 1 ].split( '/' )[ 0 ], user ) ) {
				add( m[ 2 ] );
			}
		}
		while ( ( m = creator.exec( raw ) ) ) {
			add( m[ 1 ] );
		}
		if ( !author.linked && author.username ) {
			add( author.username );
		}
		return out;
	}

	/**
	 * The candidate that exists and holds the most pictures, or the likeliest
	 * one, said to be new.
	 *
	 * `known` is false when the account keeps none of them, which was four of
	 * twelve sampled. Filing would then create the category, so the panel says
	 * so instead of presenting the name as if it had been found.
	 *
	 * The most pictures, because with names read off the uploads more than one
	 * can exist, and the one that holds the account's pictures is the one in
	 * use. An empty category still exists. Without counts, the order of the
	 * candidates decides, likeliest first.
	 *
	 * @param {string[]} candidates
	 * @param {Object} exists Category name (no namespace) -> true, or the
	 *  number of files in it
	 * @return {Object} {name, known}
	 */
	function pickExisting( candidates, exists ) {
		var found = null,
			most = -1;
		( candidates || [] ).forEach( function ( name ) {
			if ( !exists || !Object.prototype.hasOwnProperty.call( exists, name ) ||
				exists[ name ] === false ) {
				return;
			}
			var size = typeof exists[ name ] === 'number' ? exists[ name ] : 0;
			if ( size > most ) {
				found = name;
				most = size;
			}
		} );
		return found ? { name: found, known: true } :
			{ name: ( candidates || [] )[ 0 ] || '', known: false };
	}

	/**
	 * The likeliest name, with nothing asked of the wiki.
	 *
	 * @param {string} kind 'qi' or 'fp'
	 * @param {string} user
	 * @return {string}
	 */
	function guessCategory( kind, user ) {
		return categoryCandidates( kind, user )[ 0 ];
	}

	/* ---------------------------------------------- the award templates */

	/**
	 * Where a character stands in a text outside any {{call}} or [[link]],
	 * which is where MediaWiki reads a | or an = as belonging to the template.
	 *
	 * @param {string} text
	 * @param {string} ch
	 * @return {number[]}
	 */
	function topLevel( text, ch ) {
		var out = [],
			depth = 0,
			i = 0;
		while ( i < text.length ) {
			var two = text.substr( i, 2 );
			if ( two === '{{' || two === '[[' ) {
				depth++;
				i += 2;
			} else if ( depth && ( two === '}}' || two === ']]' ) ) {
				depth--;
				i += 2;
			} else {
				if ( !depth && text.charAt( i ) === ch ) {
					out.push( i );
				}
				i++;
			}
		}
		return out;
	}

	/**
	 * A template call taken apart.
	 *
	 * @param {string} call From its {{ to its }}
	 * @return {Object} { pieces, params } where pieces are what stands between
	 *  the pipes, the name first, and params the values by name or number
	 */
	function readCall( call ) {
		var inner = call.slice( 2, -2 ),
			pieces = [],
			params = {},
			from = 0,
			n = 0;
		topLevel( inner, '|' ).concat( [ inner.length ] ).forEach( function ( at ) {
			pieces.push( inner.slice( from, at ) );
			from = at + 1;
		} );
		pieces.slice( 1 ).forEach( function ( piece ) {
			var eq = topLevel( piece, '=' )[ 0 ];
			if ( eq === undefined ) {
				params[ ++n ] = piece.trim();
			} else {
				params[ piece.slice( 0, eq ).trim() ] = piece.slice( eq + 1 ).trim();
			}
		} );
		return { pieces: pieces, params: params };
	}

	/**
	 * The pieces of a call with one parameter set, in its place when it is
	 * there and at the end when it is not. What surrounds the value, a line
	 * for each parameter for instance, stays as somebody laid it out.
	 */
	function withParam( pieces, name, value ) {
		var out = pieces.slice(),
			at = -1,
			tail,
			eq;
		out.forEach( function ( piece, i ) {
			var sign = topLevel( piece, '=' )[ 0 ];
			if ( i && sign !== undefined && piece.slice( 0, sign ).trim() === name ) {
				at = i;
			}
		} );
		if ( at !== -1 ) {
			eq = topLevel( out[ at ], '=' )[ 0 ];
			tail = /\s*$/.exec( out[ at ].slice( eq + 1 ) )[ 0 ];
			out[ at ] = out[ at ].slice( 0, eq + 1 ) + value + tail;
			return out;
		}
		at = out.length - 1;
		tail = /\s*$/.exec( out[ at ] )[ 0 ];
		out[ at ] = out[ at ].slice( 0, out[ at ].length - tail.length );
		if ( at && !out[ at ] ) {
			out.pop();
		}
		out.push( name + '=' + value + tail );
		return out;
	}

	/**
	 * The text with what is in a comment or in nowiki turned to spaces, so
	 * that every index in it is an index in the text.
	 */
	function blanked( text ) {
		return text.replace( /<!--[\s\S]*?-->|<(nowiki|pre|syntaxhighlight)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
			function ( all ) {
				return all.replace( /[^\n]/g, ' ' );
			} );
	}

	/**
	 * The award templates on a file page.
	 *
	 * Comments and nowiki text are blanked first, to the same length, so that
	 * a template somebody commented out is not one and every index still
	 * points into the page itself.
	 *
	 * @param {string} wikitext
	 * @return {Object} { all, qi, vi, fp, viFormer, fpFormer }, each a list of
	 *  { start, end, pieces, params }
	 */
	function awardCalls( wikitext ) {
		var text = String( wikitext || '' ),
			seen = blanked( text ),
			out = { all: [], qi: [], vi: [], fp: [], viFormer: [], fpFormer: [] },
			re = /\{\{\s*(?:Template\s*:\s*)?([^{}|<>\n]+?)\s*(?=\||\}\})/gi,
			m;
		while ( ( m = re.exec( seen ) ) ) {
			var name = m[ 1 ].replace( /[ _]+/g, ' ' ).replace( /^./, function ( first ) {
					return first.toUpperCase();
				} ),
				kind = Object.prototype.hasOwnProperty.call( AWARD_TEMPLATES, name ) ?
					AWARD_TEMPLATES[ name ] : null,
				end = kind ? templateEnd( seen, m.index ) : -1;
			if ( end !== -1 ) {
				var call = readCall( text.slice( m.index, end ) );
				out[ kind ].push( { start: m.index, end: end,
					pieces: call.pieces, params: call.params } );
				re.lastIndex = end;
			}
		}
		return out;
	}

	/**
	 * The scope of a Valued Image as {{Assessments}} can carry it, or null.
	 *
	 * It must hold no template. FPCBot, and fpc-archiver.js after it, find
	 * the end of {{Assessments}} at the first }} there is, so on a page with
	 * val-cat={{c|Karloo Pool}} a later promotion to Featured Picture would
	 * be written inside the {{c}}. The one template scopes do use, {{c}}, is
	 * a link and is written as one.
	 *
	 * @param {string} raw
	 * @return {string|null}
	 */
	function plainScope( raw ) {
		var text = String( raw || '' )
			.replace( /<!--[\s\S]*?-->/g, '' )
			.replace( /\{\{\s*c\s*\|\s*([^{}|=[\]]+?)\s*(?:\|\s*([^{}|=[\]]+?)\s*)?\}\}/gi,
				function ( all, category, label ) {
					return '[[:Category:' + category + '|' + ( label || category ) + ']]';
				} )
			.replace( /\s+/g, ' ' ).trim();
		return !text || text === 'scope' || /\{\{|\}\}/.test( text ) ||
			topLevel( text, '|' ).length ? null : text;
	}

	/**
	 * When a {{VI}} says it was promoted, in milliseconds. Five tildes, which
	 * is what the template asks for, or a date written year first.
	 *
	 * @param {string} raw
	 * @return {number} NaN when it cannot be read
	 */
	function promotedAt( raw ) {
		var text = String( raw || '' ).trim(),
			m = /^(\d{1,2}):(\d{2}), (\d{1,2}) ([a-z]+) (\d{4})(?: \(UTC\))?$/i.exec( text ),
			month = m ? MONTHS.indexOf( m[ 4 ].toLowerCase() ) : -1;
		if ( m ) {
			return month === -1 ? NaN :
				Date.UTC( Number( m[ 5 ] ), month, Number( m[ 3 ] ), Number( m[ 1 ] ), Number( m[ 2 ] ) );
		}
		m = /^(\d{4})-(\d{2})-(\d{2})$/.exec( text );
		return m ? Date.UTC( Number( m[ 1 ] ), Number( m[ 2 ] ) - 1, Number( m[ 3 ] ) ) : NaN;
	}

	/** Whether a parameter of {{Assessments}} says yes. */
	function says( value ) {
		return !!value && !/^(?:0|no|false)$/i.test( value );
	}

	/** Whether a call has only these parameters, the empty ones aside. */
	function onlyParams( call, names ) {
		return Object.keys( call.params ).every( function ( name ) {
			return !call.params[ name ] || names.indexOf( name ) !== -1;
		} );
	}

	/** Whether two nomination names are one; not every one is a file name. */
	function sameNom( a, b ) {
		function plain( raw ) {
			return normaliseTitle( raw, true ) || String( raw || '' ).replace( /[ _]+/g, ' ' ).trim();
		}
		return plain( a ) === plain( b );
	}

	/**
	 * The file page with what it was promoted to said the way Commons says it.
	 *
	 * One award keeps the template its bot writes: {{QualityImage}}, {{VI}},
	 * or {{Assessments|featured=1}}. Two or three go in one {{Assessments}},
	 * and the templates that said the same thing apart come off. The case
	 * behind it is [[:File:Antiquarium, Münchner Residenz.jpg]], which on
	 * 24 December 2026 had all three, each in a different corner.
	 *
	 * Nothing the page said is lost on the way. The scope and the nomination
	 * of the {{VI}} go in val-cat and val-nom. {{VI}} also files the picture
	 * by the month it was promoted and {{Assessments}} does not, so those two
	 * categories are written out. And what it cannot take whole it leaves: a
	 * {{VI}} for each of two scopes, a scope with a template in it, a
	 * {{QualityImage}} with parameters of its own, two {{Assessments}}.
	 *
	 * A former award is not given back: featured=2 stays as it is.
	 *
	 * An award the page does not mention at all is added only from `facts`,
	 * which come from notices on the talk page now. One in an archive is
	 * years old, and the award may have been taken away since.
	 *
	 * @param {string} wikitext
	 * @param {Object} [facts] { qi: {}, fp: { nom }, vi: { scope, nom, date } },
	 *  each only when a notice says so
	 * @return {Object} { text, kinds } where kinds are the awards that are in
	 *  one {{Assessments}}, or the one whose template was added; none when the
	 *  text is as it was
	 */
	function markAwards( wikitext, facts ) {
		var text = String( wikitext || '' ),
			told = facts || {},
			on = awardCalls( text ),
			main = on.all[ 0 ],
			set = main ? main.params : {},
			same = { text: text, kinds: [] };
		if ( on.all.length > 1 ) {
			return same;
		}
		var has = {
				fp: !!set.featured || on.fp.length > 0 || ( !!told.fp && !on.fpFormer.length ),
				qi: says( set.quality ) || on.qi.length > 0 || !!told.qi,
				vi: says( set.valued ) || on.vi.length > 0 || !!told.vi
			},
			vi = null,
			fits = {
				fp: has.fp && set.featured !== '2' && on.fp.length < 2 && on.fp.every( function ( call ) {
					return onlyParams( call, [ 'subpage' ] );
				} ),
				qi: has.qi && on.qi.every( function ( call ) {
					return onlyParams( call, [] );
				} ),
				vi: false
			};
		if ( on.vi.length === 1 && onlyParams( on.vi[ 0 ], [ '1', '2', 'subpage' ] ) ) {
			vi = { scope: on.vi[ 0 ].params[ 1 ], date: on.vi[ 0 ].params[ 2 ],
				nom: on.vi[ 0 ].params.subpage };
		} else if ( !on.vi.length && !says( set.valued ) && told.vi ) {
			vi = told.vi;
		}
		if ( vi && !on.viFormer.length ) {
			// A picture can be the Valued Image of two scopes, and there is room
			// for one: what {{Assessments}} already names is not written over.
			fits.vi = !!plainScope( vi.scope ) && ( !vi.date || !isNaN( promotedAt( vi.date ) ) ) &&
				( set[ 'val-nom' ] ? sameNom( set[ 'val-nom' ], vi.nom ) :
					!set[ 'val-cat' ] || plainScope( vi.scope ).indexOf( set[ 'val-cat' ] ) !== -1 );
		} else if ( !on.vi.length && says( set.valued ) ) {
			fits.vi = true;
		}
		var together = [ 'fp', 'qi', 'vi' ].filter( function ( kind ) {
				return fits[ kind ];
			} ),
			cuts = [],
			added = [],
			out = text;

		if ( together.length > 1 || ( together.length && ( main || fits.fp ) ) ) {
			var pieces = main ? main.pieces : [ 'Assessments' ],
				nom = ( told.fp && told.fp.nom ) ||
					( on.fp.length && String( on.fp[ 0 ].params.subpage || '' )
						.replace( /^(?:File|Image)\s*:\s*|^Set\//i, '' ) );
			if ( fits.fp ) {
				if ( !set.featured ) {
					pieces = withParam( pieces, 'featured', '1' );
				}
				if ( nom && !set[ 'com-nom' ] && !set.subpage && !set.renamed ) {
					pieces = withParam( pieces, 'com-nom', nom );
				}
				cuts = cuts.concat( on.fp );
			}
			if ( fits.qi ) {
				if ( !says( set.quality ) ) {
					pieces = withParam( pieces, 'quality', '1' );
				}
				cuts = cuts.concat( on.qi );
			}
			if ( fits.vi && vi ) {
				if ( !says( set.valued ) ) {
					pieces = withParam( pieces, 'valued', '1' );
				}
				if ( vi.nom ) {
					pieces = withParam( pieces, 'val-nom', vi.nom );
				}
				pieces = withParam( pieces, 'val-cat', plainScope( vi.scope ) );
				cuts = cuts.concat( on.vi );
			}
			out = replaceCalls( text, main, '{{' + pieces.join( '|' ) + '}}', cuts );
			if ( fits.vi && vi && vi.date ) {
				var at = promotedAt( vi.date ),
					day = new Date( at ),
					month = day.getUTCFullYear() + '-' + ( '0' + ( day.getUTCMonth() + 1 ) ).slice( -2 );
				[ 'Valued images promoted ' + month,
					'Valued images sorted by promotion date' ].forEach( function ( category ) {
					out = withCategory( out, category, String( at / 1000 ) ) || out;
				} );
			}
			added = together;
		} else {
			together = [];
		}
		// What is not in the one template and not on the page either gets the
		// template its bot writes, at the end, where the bot writes it.
		if ( has.qi && !says( set.quality ) && !on.qi.length && together.indexOf( 'qi' ) === -1 ) {
			out = out.replace( /\s+$/, '' ) + '\n{{QualityImage}}';
			added = added.concat( [ 'qi' ] );
		}
		if ( told.vi && told.vi.scope && !says( set.valued ) && !on.vi.length &&
			!on.viFormer.length && together.indexOf( 'vi' ) === -1 ) {
			out = out.replace( /\s+$/, '' ) + '\n{{VI|' + told.vi.scope + '|' + ( told.vi.date || '' ) +
				( told.vi.nom ? '|subpage=' + told.vi.nom : '' ) + '}}';
			added = added.concat( [ 'vi' ] );
		}
		return out === text ? same : { text: out, kinds: added };
	}

	/**
	 * The page with one {{Assessments}} written and the calls it replaces cut.
	 *
	 * A new one goes under its own licence heading, which is where FPCBot puts
	 * it, and where there is no such heading in the place of the first call it
	 * replaces, or before the categories. A call alone on its lines takes
	 * those lines with it.
	 */
	function replaceCalls( text, main, call, cuts ) {
		var edits = cuts.map( function ( cut ) {
				var from = text.lastIndexOf( '\n', cut.start - 1 ) + 1,
					to = text.indexOf( '\n', cut.end );
				to = to === -1 ? text.length : to;
				if ( /\S/.test( text.slice( from, cut.start ) ) || /\S/.test( text.slice( cut.end, to ) ) ) {
					return { from: cut.start, to: cut.end, text: '' };
				}
				return { from: from, to: Math.min( to + 1, text.length ), text: '' };
			} ).sort( function ( a, b ) {
				return a.from - b.from;
			} ),
			licence = /^==[ \t]*\{\{\s*int:license-header\s*\}\}[ \t]*==/im.exec( blanked( text ) ),
			category = /^\[\[\s*Category\s*:/im.exec( blanked( text ) ),
			at;
		if ( main ) {
			edits.push( { from: main.start, to: main.end, text: call } );
		} else if ( !licence && edits.length ) {
			edits[ 0 ].text = call + ( /\n$/.test( text.slice( edits[ 0 ].from, edits[ 0 ].to ) ) ? '\n' : '' );
		} else {
			at = licence ? licence.index : category ? category.index : text.length;
			edits.push( { from: at, to: at,
				text: ( at === text.length && !/\n$/.test( text ) ? '\n' : '' ) + call + ( at < text.length ? '\n\n' : '' ) } );
		}
		edits.sort( function ( a, b ) {
			return b.from - a.from || b.to - a.to;
		} ).forEach( function ( edit ) {
			text = text.slice( 0, edit.from ) + edit.text + text.slice( edit.to );
		} );
		return text;
	}

	/**
	 * What the promotion notices of a page say about each picture, for
	 * markAwards: the nomination, and for a Valued Image its scope and when
	 * VICBot2 signed.
	 *
	 * @param {string} wikitext Of the talk page, or of some of its sections
	 * @return {Object} { qi, fp, vi }, each notice title -> facts
	 */
	function noticeFacts( wikitext ) {
		var text = String( wikitext || '' ),
			out = { qi: {}, fp: {}, vi: {} };
		KINDS.forEach( function ( kind ) {
			var re = new RegExp( '\\{\\{\\s*(' + templatesOf( kind ).join( '|' ) + ')\\s*\\|', 'gi' ),
				m;
			while ( ( m = re.exec( text ) ) ) {
				var end = templateEnd( text, m.index );
				if ( end === -1 ) {
					continue;
				}
				var params = readCall( text.slice( m.index, end ) ).params,
					title = normaliseTitle( params[ 1 ], kind === 'vi' ),
					nom = decodeEntities( params.subpage || params[ 1 ] ).replace( /_/g, ' ' )
						.replace( /^\s*Commons\s*:\s*Featured picture candidates\//i, '' )
						.replace( /^\s*(?:File|Image)\s*:\s*|^\s*Set\//i, '' ).trim();
				if ( /Set2?$/i.test( m[ 1 ] ) ) {
					( ( setGallery( text, m.index ) || {} ).files || [] ).forEach( function ( file ) {
						out.fp[ file ] = { nom: nom };
					} );
				} else if ( title && kind === 'vi' ) {
					var after = text.slice( end ).split( /^==[^=]/m )[ 0 ],
						signed = /\[\[\s*User\s*:\s*VICBot[^\n]*?(\d{1,2}:\d{2}, \d{1,2} \w+ \d{4} \(UTC\))/i.exec( after );
					// Promoted for two scopes at once: one {{Assessments}} has
					// room for one, so neither is told.
					out.vi[ title ] = out.vi[ title ] ? {} :
						{ scope: params[ 2 ] || '', nom: nom, date: signed ? signed[ 1 ] : '' };
				} else if ( title ) {
					out[ kind ][ title ] = kind === 'fp' ? { nom: nom } : {};
				}
				re.lastIndex = end;
			}
		} );
		return out;
	}

	/** The part of an edit summary that says what was done to the templates. */
	function awardSummary( kinds ) {
		var names = kinds.map( function ( kind ) {
				return kind.toUpperCase();
			} ),
			last = names.pop();
		return names.length ? names.join( ', ' ) + ' and ' + last +
			' in one [[Template:Assessments|Assessments]]' : 'marked as ' + last;
	}

	/* ------------------------------------------------------- tidying up */

	/**
	 * The end of the template call that starts at `at`, counting braces.
	 *
	 * A notice is one line in practice and would yield to a regular
	 * expression, but a line is not what a template is, and the one time the
	 * two differ is the time a talk page loses a paragraph.
	 *
	 * @param {string} text
	 * @param {number} at Index of the opening {{
	 * @return {number} index just past the closing }}, or -1
	 */
	function templateEnd( text, at ) {
		var depth = 0,
			i = at;
		while ( i < text.length - 1 ) {
			if ( text.charAt( i ) === '{' && text.charAt( i + 1 ) === '{' ) {
				depth++;
				i += 2;
				continue;
			}
			if ( text.charAt( i ) === '}' && text.charAt( i + 1 ) === '}' ) {
				depth--;
				i += 2;
				if ( !depth ) {
					return i;
				}
				continue;
			}
			i++;
		}
		return -1;
	}

	/**
	 * Whether this line is nothing but a signature.
	 *
	 * What is left of a promotion section once its notices are gone is the
	 * signature of whoever left them, QICbot on a Quality Image and the closer
	 * on a Featured Picture. That is not content to keep a section alive for,
	 * and a sentence somebody wrote IS: this is the test that tells them
	 * apart, and it errs towards keeping.
	 *
	 * @param {string} line
	 * @return {boolean}
	 */
	function signatureOnly( line ) {
		var text = String( line || '' ),
			stamp = /\d{1,2}:\d{2},\s*\d{1,2}\s+\w+\s+\d{4}\s*\(UTC\)/,
			signed = /\[\[\s*User(?:[ _]talk)?\s*:/i.test( text ) || stamp.test( text );
		if ( !signed ) {
			// Nothing here says "somebody signed this", so whatever it is, it
			// is content.
			return false;
		}
		// The links go WHOLE, label and all. Keeping the label left "QICbot"
		// and "talk" behind and every promotion section looked like it still
		// held something.
		var rest = text
			.replace( /\[\[[^\]]*\]\]/g, '' )
			.replace( /\{\{[^{}]*\}\}/g, '' )
			.replace( /<[^<>]{0,200}>/g, '' )
			.replace( stamp, '' )
			.replace( /[-\/:,.()\s\u2026]/g, '' );
		return rest === '';
	}

	/**
	 * Take the notices of files that are filed off a talk page.
	 *
	 * Three rules, and they are the whole of it, because this deletes somebody's
	 * talk page:
	 *
	 * 1. a notice goes only when ITS file is in the category. Not when this run
	 *    filed it, not when it looks done: when the picture is where it belongs.
	 * 2. nothing that is not a notice is ever removed.
	 * 3. a section goes only when what is left of it is whitespace and
	 *    signatures. One sentence from anybody and the section stays, with the
	 *    notices that are still pending in it.
	 *
	 * A set notice is the notice and the gallery of files above it, and it goes
	 * whole or not at all: only when EVERY file of the gallery is filed, and
	 * the two are cut separately, so that rule 2 would hold even if something
	 * ever stood between them.
	 *
	 * @param {string} wikitext
	 * @param {Object} filed title -> true
	 * @param {string[]} templates
	 * @return {Object} { text, files: [], sections: [], notices: n } where files
	 *  are the pictures whose notices went and notices how many notices that was
	 */
	function stripNotices( wikitext, filed, templates ) {
		var text = String( wikitext || '' ),
			names = templates.join( '|' ).replace( /[.*+?^${}()[\]\\]/g, '\\$&' ),
			opener = new RegExp( '\\{\\{\\s*(?:' + names + ')\\s*\\|', 'gi' ),
			setCall = new RegExp( '^\\{\\{\\s*(?:' + SET_TEMPLATES.join( '|' ) + ')\\s*\\|', 'i' ),
			// The heading keeps its own newline, so a section is its heading
			// plus everything up to the next one.
			parts = text.split( /(?=^==[^=][^\n]*==\s*$)/m ),
			removedFiles = [],
			removedSections = [],
			removedNotices = 0,
			pending = new RegExp( '\\{\\{\\s*(?:' + [ QI_TEMPLATE, VI_TEMPLATE ].concat( FP_TEMPLATES )
				.join( '|' ) + ')\\s*[|}]', 'i' ),
			out = [];

		function allFiled( files ) {
			return files.every( function ( file ) {
				return !!filed[ file ];
			} );
		}

		parts.forEach( function ( part ) {
			var head = /^(==[^=][^\n]*==\s*)$/m.exec( part.split( '\n' )[ 0 ] ),
				body = part,
				gone = [];
			opener.lastIndex = 0;
			// Each cut is [ from, to, the files it is the notice of ]. A set's
			// gallery is a cut with no files: it is not a notice, it goes with one.
			var m, cuts = [];
			while ( ( m = opener.exec( part ) ) ) {
				var end = templateEnd( part, m.index );
				if ( end === -1 ) {
					continue;
				}
				var call = part.slice( m.index, end );
				if ( setCall.test( call ) ) {
					var gallery = setGallery( part, m.index );
					if ( gallery && gallery.complete && allFiled( gallery.files ) ) {
						cuts.push( [ gallery.start, gallery.end, [] ] );
						cuts.push( [ m.index, end, gallery.files ] );
					}
				} else {
					var first = call.slice( call.indexOf( '|' ) + 1 ).split( /[|}]/ )[ 0 ],
						file = normaliseTitle( first, templates.indexOf( VI_TEMPLATE ) !== -1 );
					if ( file && filed[ file ] ) {
						cuts.push( [ m.index, end, [ file ] ] );
					}
				}
				opener.lastIndex = end;
			}
			if ( !cuts.length ) {
				out.push( part );
				return;
			}
			for ( var i = cuts.length - 1; i >= 0; i-- ) {
				body = body.slice( 0, cuts[ i ][ 0 ] ) + body.slice( cuts[ i ][ 1 ] );
				Array.prototype.push.apply( gone, cuts[ i ][ 2 ] );
				if ( cuts[ i ][ 2 ].length ) {
					removedNotices++;
				}
			}
			// Lines the cut emptied are not blank lines somebody wrote.
			var lines = body.split( '\n' ),
				kept = [],
				leftover = [];
			lines.forEach( function ( line, index ) {
				if ( head && index === 0 ) {
					kept.push( line );
					return;
				}
				if ( !line.trim() ) {
					kept.push( line );
					return;
				}
				kept.push( line );
				// A notice still here is of a picture that was not filed, and on
				// one line with its signature it reads as a signature.
				if ( !signatureOnly( line ) || pending.test( line ) ) {
					leftover.push( line );
				}
			} );
			if ( head && !leftover.length ) {
				removedSections.push( head[ 1 ].replace( /^=+|=+\s*$/g, '' ).trim() );
				removedFiles = removedFiles.concat( gone );
				return;                      // the whole section goes
			}
			removedFiles = removedFiles.concat( gone );
			out.push( kept.join( '\n' ) );
		} );
		return {
			text: out.join( '' ).replace( /\n{3,}/g, '\n\n' ).replace( /\s+$/, '' ) + '\n',
			files: removedFiles,
			sections: removedSections,
			notices: removedNotices
		};
	}

	/**
	 * How each kind's badge is drawn: in colour, greyed out, or not at all.
	 *
	 * Asked for on 2026-11-14. The two buttons were a bar across the top of
	 * the talk page, and the Quality Images one stood there with not one
	 * Quality Image notice on the page, because a notice in an archive was
	 * enough to draw it. Each kind now has a badge among the page indicators
	 * at the top right, in colour only while one of its notices is on the talk
	 * page itself, which is where the bots write and what the page is showing.
	 *
	 * A kind whose notices are only in the archives went in the Tools menu
	 * first, and was asked back the same day: out of sight was too far. Its
	 * badge is there, greyed out, because the bot that archives the page can
	 * take a notice away before its picture is filed, and that picture must
	 * not become one nothing will ever file. A kind with no notice anywhere
	 * has no badge.
	 *
	 * @param {Object|null} found { qi: [titles], fp: [titles] } of the pages
	 *  that carry notices, or null when the wiki could not be asked
	 * @param {string} talk Title of the talk page itself
	 * @return {Object} { badges: [], quiet: [] }, each a list of kinds
	 */
	function placement( found, talk ) {
		var out = { badges: [], quiet: [] };
		KINDS.forEach( function ( kind ) {
			if ( !found ) {
				// Not known, so both, which is where this stood before: a tool
				// that hides itself because a request failed is worse than one
				// that opens and says it found nothing.
				out.badges.push( kind );
			} else if ( ( found[ kind ] || [] ).indexOf( talk ) !== -1 ) {
				out.badges.push( kind );
			} else if ( ( found[ kind ] || [] ).length ) {
				out.quiet.push( kind );
			}
		} );
		return out;
	}

	/* ------------------------------------------------------------ storage */

	// What the browser refused to keep, for as long as the page is open.
	var unkept = {};

	function readStored( key ) {
		if ( Object.prototype.hasOwnProperty.call( unkept, key ) ) {
			return unkept[ key ];
		}
		try {
			return JSON.parse( window.localStorage.getItem( key ) || 'null' );
		} catch ( e ) {
			return null;
		}
	}

	function writeStored( key, value ) {
		try {
			window.localStorage.setItem( key, JSON.stringify( value ) );
			delete unkept[ key ];
			return true;
		} catch ( e ) {
			unkept[ key ] = value;
			return false;
		}
	}

	/* ------------------------------------------------------- the filing */

	/**
	 * A refusal of the API as an Error that keeps its code, so a caller can
	 * tell a session that ended (assertuserfailed) from any other failure.
	 */
	function asError( code ) {
		if ( code instanceof Error ) {
			return code;
		}
		var err = new Error( String( code || 'no answer' ) );
		err.code = typeof code === 'string' ? code : 'error';
		return err;
	}

	/** A category name as the API spells it in an answer. */
	function categoryName( raw ) {
		var name = String( raw || '' ).replace( /^\s*Category\s*:/i, '' )
			.replace( /[ _]+/g, ' ' ).trim();
		return name.charAt( 0 ).toUpperCase() + name.slice( 1 );
	}

	/**
	 * File promoted pictures: the category of each kind and the award
	 * template, in one edit for each file.
	 *
	 * This is the whole of the work, for the badge and for commons-sweep.js,
	 * which also runs it every day on a machine at home with nobody at the
	 * screen. It asks nothing. What is not certain it leaves alone and
	 * reports: only a picture the page says is yours is written to, by
	 * planFiling and ownsFile, unless its title is in `force`, which is the
	 * tick somebody put beside it.
	 *
	 * Every title in the answer is the name the file has now. A notice names
	 * it as it was called then, and 79 of the 705 names on this author's talk
	 * page had been renamed since, so `noticeOf` keeps the old names for
	 * whoever has to find the notice again.
	 *
	 * @param {Object} api Anything with get( params ) and
	 *  postWithToken( 'csrf', params ) that return thenables, as mw.Api does
	 * @param {Object} opts { user, kinds: [ { kind, category, files } ],
	 *  facts: see noticeFacts, of the notices that are on the talk page now;
	 *  the pictures they name get their template even when they are in the
	 *  category already; without facts no template is touched,
	 *  force: title -> true, dryRun, pauseMs, shouldStop(), onProgress( ev ) }
	 * @return {Promise<Object>} { plans: { kind: plan }, marked:
	 *  [ { title, kinds } ], failed: [ { title, why } ], written: [ titles ],
	 *  noticeOf: now -> [ notice titles ], why: now -> author field, stopped }
	 */
	function filePromotions( api, opts ) {
		var user = opts.user,
			say = opts.onProgress || function () {},
			pauseMs = opts.pauseMs === undefined ? EDIT_PAUSE_MS : opts.pauseMs,
			kinds = opts.kinds.map( function ( k ) {
				return { kind: k.kind, category: categoryName( k.category ), files: k.files };
			} ),
			resolved = {}, inCategory = {}, exists = {}, pages = {}, noticeOf = {}, facts = {},
			names = [], all = [],
			out = { plans: {}, marked: [], failed: [], written: [], noticeOf: noticeOf, why: {}, stopped: false };

		function get( params ) {
			return new Promise( function ( resolve, reject ) {
				api.get( params ).then( resolve, function ( code ) {
					reject( asError( code ) );
				} );
			} );
		}
		function batches( list, size, each ) {
			var chain = Promise.resolve();
			for ( var i = 0; i < list.length; i += size ) {
				( function ( batch ) {
					chain = chain.then( function () {
						return each( batch );
					} );
				}( list.slice( i, i + size ) ) );
			}
			return chain;
		}
		function content( page ) {
			var rev = ( page.revisions || [] )[ 0 ];
			return ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '';
		}
		function nowOf( title ) {
			return resolved[ title ] || title;
		}

		kinds.forEach( function ( k ) {
			if ( names.indexOf( 'Category:' + k.category ) === -1 ) {
				names.push( 'Category:' + k.category );
			}
			k.files.forEach( function ( title ) {
				if ( all.indexOf( title ) === -1 ) {
					all.push( title );
				}
			} );
		} );

		/* What each file is called now, and which categories it is in. */
		function look() {
			return batches( all, CHECK_BATCH, function ( batch ) {
				return get( {
					action: 'query', titles: batch.join( '|' ), redirects: 1,
					prop: 'categories', clcategories: names.join( '|' ),
					cllimit: 'max', formatversion: 2
				} ).then( function ( data ) {
					var query = data.query || {};
					batch.forEach( function ( title ) {
						resolved[ title ] = title;
					} );
					( query.normalized || [] ).concat( query.redirects || [] ).forEach( function ( r ) {
						batch.forEach( function ( from ) {
							if ( resolved[ from ] === r.from ) {
								resolved[ from ] = r.to;
							}
						} );
					} );
					( query.pages || [] ).forEach( function ( page ) {
						exists[ page.title ] = !page.missing;
						inCategory[ page.title ] = {};
						( page.categories || [] ).forEach( function ( c ) {
							inCategory[ page.title ][ categoryName( c.title ) ] = true;
						} );
					} );
				} );
			} ).then( function () {
				all.forEach( function ( title ) {
					var to = nowOf( title );
					noticeOf[ to ] = ( noticeOf[ to ] || [] ).concat( [ title ] );
				} );
				KINDS.forEach( function ( kind ) {
					var told = ( opts.facts || {} )[ kind ] || {};
					Object.keys( told ).forEach( function ( title ) {
						var to = nowOf( title );
						facts[ to ] = facts[ to ] || {};
						facts[ to ][ kind ] = told[ title ];
					} );
				} );
				kinds.forEach( function ( k ) {
					k.now = [];
					k.files.forEach( function ( title ) {
						if ( k.now.indexOf( nowOf( title ) ) === -1 ) {
							k.now.push( nowOf( title ) );
						}
					} );
				} );
			} );
		}

		/* The text of the ones that may have to be written to. */
		function read() {
			var unread = Object.keys( noticeOf ).filter( function ( title ) {
				return exists[ title ] !== false && ( facts[ title ] || kinds.some( function ( k ) {
					return k.now.indexOf( title ) !== -1 && !( inCategory[ title ] || {} )[ k.category ];
				} ) );
			} );
			say( { kind: 'reading', count: unread.length } );
			return batches( unread, TEXT_BATCH, function ( batch ) {
				return get( {
					action: 'query', titles: batch.join( '|' ),
					prop: 'revisions|imageinfo', rvprop: 'content', rvslots: 'main',
					iiprop: 'user', iilimit: 1, formatversion: 2
				} ).then( function ( data ) {
					( ( data.query || {} ).pages || [] ).forEach( function ( page ) {
						pages[ page.title ] = {
							wt: content( page ),
							last: ( ( page.imageinfo || [] )[ 0 ] || {} ).user || null,
							missing: !!page.missing
						};
					} );
				} );
			} );
		}

		/*
		 * The pages the attributions point at that are not obviously the
		 * user's own: user pages, which may redirect to his own space, and
		 * creator pages, which may BE him under his real name.
		 */
		function follow() {
			var points = [], creators = [], minePages = {};
			Object.keys( pages ).forEach( function ( title ) {
				attributionPages( pages[ title ].wt ).forEach( function ( page ) {
					var list = /^Creator:/i.test( page ) ? creators : points;
					if ( !inUserSpace( page, user ) && list.indexOf( page ) === -1 &&
						page.length < 200 ) {
						list.push( page );
					}
				} );
			} );
			return batches( points, CHECK_BATCH, function ( batch ) {
				return get( { action: 'query', titles: batch.join( '|' ), redirects: 1,
					prop: 'info', formatversion: 2 } ).then( function ( data ) {
					( ( data.query || {} ).redirects || [] ).forEach( function ( r ) {
						if ( inUserSpace( r.to, user ) ) {
							minePages[ r.from ] = true;
						}
					} );
				} );
			} ).then( function () {
				return batches( creators, TEXT_BATCH, function ( batch ) {
					return get( { action: 'query', titles: batch.join( '|' ),
						prop: 'revisions', rvprop: 'content', rvslots: 'main',
						formatversion: 2 } ).then( function ( data ) {
						( ( data.query || {} ).pages || [] ).forEach( function ( page ) {
							if ( creatorIsUser( content( page ), user ) ) {
								minePages[ page.title ] = true;
							}
						} );
					} );
				} );
			} ).then( function () {
				return minePages;
			}, function () {
				// Nothing could be resolved. Every judgement is then made on
				// the file page alone, which claims less rather than more.
				return null;
			} );
		}

		/** The page as this wants it, or null when it is that way already. */
		function wanted( wt, title, categories ) {
			var marks = opts.facts ? markAwards( wt, facts[ title ] ) : { text: wt, kinds: [] },
				text = marks.text,
				put = categories.filter( function ( category ) {
					var next = withCategory( text, category );
					text = next || text;
					return !!next;
				} );
			return text === wt ? null : { text: text, put: put, kinds: marks.kinds };
		}

		/* One edit for each file, in order, with a pause between them. */
		function write( jobs ) {
			var i = 0;
			function unsettle( job, why ) {
				kinds.forEach( function ( k ) {
					var plan = out.plans[ k.kind ],
						at = plan.filed.indexOf( job.title );
					if ( at !== -1 ) {
						plan.filed.splice( at, 1 );
					}
					if ( why && k.now.indexOf( job.title ) !== -1 ) {
						plan.failed.push( { title: job.title, why: why } );
					}
				} );
			}
			function next() {
				if ( i >= jobs.length ) {
					return Promise.resolve();
				}
				if ( opts.shouldStop && opts.shouldStop() ) {
					out.stopped = true;
					// Not written, so its notice is not done with either.
					jobs.slice( i ).forEach( function ( job ) {
						unsettle( job, null );
					} );
					return Promise.resolve();
				}
				var job = jobs[ i++ ];
				say( { kind: 'writing', title: job.title, index: i, count: jobs.length } );
				// Read again at the moment of writing, so that a page somebody
				// changed since the plan was made is not written over.
				return get( {
					action: 'query', titles: job.title, prop: 'revisions',
					rvprop: 'content|timestamp', rvslots: 'main', formatversion: 2
				} ).then( function ( data ) {
					var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
						rev = ( page.revisions || [] )[ 0 ];
					if ( page.missing || !rev ) {
						throw asError( 'missingtitle' );
					}
					var change = wanted( content( page ), job.title, job.categories );
					function done() {
						kinds.forEach( function ( k ) {
							if ( job.categories.indexOf( k.category ) === -1 ||
								k.now.indexOf( job.title ) === -1 ) {
								return;
							}
							// Put there by somebody else since is filed too,
							// and not something this wrote.
							out.plans[ k.kind ][ change && change.put.indexOf( k.category ) !== -1 ?
								'written' : 'filed' ].push( job.title );
						} );
						if ( change ) {
							out.written.push( job.title );
							if ( change.kinds.length ) {
								out.marked.push( { title: job.title, kinds: change.kinds } );
							}
							say( { kind: 'written', title: job.title, categories: change.put,
								marks: change.kinds } );
						}
					}
					if ( !change ) {
						return done();
					}
					var did = [];
					if ( change.put.length ) {
						did.push( 'Adding ' + change.put.map( function ( category ) {
							return '[[Category:' + category + ']]';
						} ).join( ' and ' ) );
					}
					if ( change.kinds.length ) {
						did.push( awardSummary( change.kinds ) );
					}
					return new Promise( function ( resolve, reject ) {
						api.postWithToken( 'csrf', {
							action: 'edit', title: job.title, text: change.text,
							summary: did.join( ', ' ) + VIA,
							basetimestamp: rev.timestamp,
							nocreate: 1, assert: 'user', formatversion: 2
						} ).then( resolve, function ( code ) {
							reject( asError( code ) );
						} );
					} ).then( done );
				} ).then( null, function ( err ) {
					// A session that has ended fails every one after it.
					if ( /^(assertuserfailed|assertnamedfailed|notloggedin)$/.test( err.code || err.message ) ) {
						throw err;
					}
					out.failed.push( { title: job.title, why: err.message } );
					unsettle( job, err.message );
					say( { kind: 'failed', title: job.title, why: err.message } );
				} ).then( function () {
					return i < jobs.length ? new Promise( function ( resolve ) {
						setTimeout( resolve, pauseMs );
					} ) : null;
				} ).then( next );
			}
			return next();
		}

		return look().then( read ).then( follow ).then( function ( minePages ) {
			var owns = {},
				jobs = [];
			Object.keys( pages ).forEach( function ( title ) {
				var page = pages[ title ];
				owns[ title ] = page.missing ? false : ( opts.force || {} )[ title ] === true ||
					ownsFile( page.wt, page.last, user, minePages );
				out.why[ title ] = authorField( page.wt ).raw || '';
			} );
			kinds.forEach( function ( k ) {
				var filed = {};
				k.now.forEach( function ( title ) {
					filed[ title ] = !!( inCategory[ title ] || {} )[ k.category ];
				} );
				out.plans[ k.kind ] = planFiling( k.now, filed, owns, exists );
				out.plans[ k.kind ].written = [];
				out.plans[ k.kind ].failed = [];
			} );
			Object.keys( pages ).forEach( function ( title ) {
				var categories = [];
				if ( owns[ title ] !== true ) {
					return;
				}
				kinds.forEach( function ( k ) {
					if ( out.plans[ k.kind ].file.indexOf( title ) !== -1 &&
						categories.indexOf( k.category ) === -1 ) {
						categories.push( k.category );
					}
				} );
				var change = wanted( pages[ title ].wt, title, categories );
				if ( categories.length || change ) {
					jobs.push( { title: title, categories: categories } );
				}
				if ( opts.dryRun && change && change.kinds.length ) {
					out.marked.push( { title: title, kinds: change.kinds } );
				}
			} );
			say( { kind: 'plan', plans: out.plans, count: jobs.length } );
			return opts.dryRun ? null : write( jobs );
		} ).then( function () {
			return out;
		} );
	}

	/**
	 * The same for one kind, which is how commons-sweep.js asks for it.
	 *
	 * @param {Object} api
	 * @param {Object} opts { user, files: notice titles, category (no
	 *  namespace), kind and facts: that kind's part of noticeFacts, when the
	 *  award templates are wanted too, dryRun, pauseMs, onProgress( ev ) }
	 * @return {Promise<Object>} { file, filed, notYours, gone, written,
	 *  failed: [ { title, why } ], marked: [ { title, kinds } ],
	 *  noticeOf: now -> [ notice titles ] }
	 */
	function fileOwnPromotions( api, opts ) {
		var kind = opts.kind || 'qi',
			facts = null;
		if ( !opts.user || !categoryName( opts.category ) || !( opts.files || [] ).length ) {
			return Promise.resolve( { file: [], filed: [], notYours: [], gone: [],
				written: [], failed: [], marked: [], noticeOf: {} } );
		}
		if ( opts.kind && opts.facts ) {
			facts = {};
			facts[ kind ] = opts.facts;
		}
		return filePromotions( api, {
			user: opts.user, facts: facts, dryRun: opts.dryRun, pauseMs: opts.pauseMs,
			shouldStop: opts.shouldStop, onProgress: opts.onProgress,
			kinds: [ { kind: kind, category: opts.category, files: opts.files } ]
		} ).then( function ( done ) {
			var plan = done.plans[ kind ];
			plan.marked = done.marked;
			plan.noticeOf = done.noticeOf;
			return plan;
		} );
	}

	/**
	 * Which category each kind goes in, asked of the wiki, with nobody to
	 * ask instead. Only one that is there already: a run on its own does not
	 * create a category in somebody's name, so a kind with none is null and
	 * is not filed. The names chosen with the gear, in this browser, come
	 * before the ones Commons usually gives these categories.
	 *
	 * @param {Object} api
	 * @param {string} user
	 * @return {Promise<Object>} { qi, fp, vi }, each a name or null
	 */
	function existingCategories( api, user ) {
		var kinds = KINDS,
			chosen = typeof window === 'undefined' ? {} : readStored( SETTINGS_KEY + ':' + user ) || {},
			lists = {},
			titles = [];
		kinds.forEach( function ( kind ) {
			lists[ kind ] = categoryCandidates( kind, user );
			if ( chosen[ kind ] ) {
				chosen[ kind ] = categoryName( chosen[ kind ] );
				lists[ kind ].push( chosen[ kind ] );
			}
			lists[ kind ].forEach( function ( name ) {
				titles.push( 'Category:' + name );
			} );
		} );
		return new Promise( function ( resolve, reject ) {
			api.get( { action: 'query', titles: titles.join( '|' ), prop: 'categoryinfo',
				formatversion: 2 } ).then( resolve, function ( code ) {
				reject( asError( code ) );
			} );
		} ).then( function ( data ) {
			var exists = {}, out = {};
			( ( data.query || {} ).pages || [] ).forEach( function ( page ) {
				var count = page.categoryinfo ? page.categoryinfo.files || 0 : 0;
				if ( !page.missing || count ) {
					exists[ String( page.title ).replace( /^Category:/, '' ) ] = count;
				}
			} );
			kinds.forEach( function ( kind ) {
				var pick = pickExisting( lists[ kind ], exists );
				out[ kind ] = chosen[ kind ] && exists[ chosen[ kind ] ] !== undefined ?
					chosen[ kind ] : pick.known ? pick.name : null;
			} );
			return out;
		} );
	}

	/**
	 * The awards a file page carries now, by the bots' own templates. A one
	 * and nothing else counts in {{Assessments}}: featured=2 is a picture
	 * that was featured and is not any more.
	 *
	 * @param {string} wikitext
	 * @return {Object} { qi, fp, vi }, each true or false
	 */
	function awards( wikitext ) {
		var calls = awardCalls( wikitext );
		function one( name ) {
			return calls.all.some( function ( c ) {
				return String( c.params[ name ] || '' ).trim() === '1';
			} );
		}
		return {
			qi: calls.qi.length > 0 || one( 'quality' ),
			fp: !calls.fpFormer.length && ( calls.fp.length > 0 || one( 'featured' ) ),
			vi: !calls.viFormer.length && ( calls.vi.length > 0 || one( 'valued' ) )
		};
	}

	/** What another script may ask of this one: see the hook below. */
	function offered() {
		return {
			fileOwnPromotions: fileOwnPromotions,
			existingCategories: existingCategories,
			filesInNotices: filesInNotices,
			noticeFacts: noticeFacts,
			awards: awards,
			templates: { qi: [ QI_TEMPLATE ], fp: FP_TEMPLATES, vi: [ VI_TEMPLATE ] }
		};
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			offered: offered,
			filesInNotices: filesInNotices,
			normaliseTitle: normaliseTitle,
			planFiling: planFiling,
			authorField: authorField,
			ownsFile: ownsFile,
			sameUser: sameUser,
			userPagesIn: userPagesIn,
			creatorPagesIn: creatorPagesIn,
			attributionPages: attributionPages,
			creatorIsUser: creatorIsUser,
			namesSomebody: namesSomebody,
			sourceField: sourceField,
			inUserSpace: inUserSpace,
			awardCalls: awardCalls,
			awards: awards,
			markAwards: markAwards,
			noticeFacts: noticeFacts,
			awardSummary: awardSummary,
			plainScope: plainScope,
			filePromotions: filePromotions,
			setGallery: setGallery,
			unreadSets: unreadSets,
			stripNotices: stripNotices,
			placement: placement,
			signatureOnly: signatureOnly,
			templateEnd: templateEnd,
			hasCategory: hasCategory,
			withCategory: withCategory,
			guessCategory: guessCategory,
			categoryCandidates: categoryCandidates,
			creditedNames: creditedNames,
			pickExisting: pickExisting,
			statsSortKey: statsSortKey,
			newCategoryPage: newCategoryPage,
			statsStanding: statsStanding,
			STATS_PARENTS: STATS_PARENTS,
			STATS_PAGES: STATS_PAGES,
			QI_TEMPLATE: QI_TEMPLATE,
			VI_TEMPLATE: VI_TEMPLATE,
			fileOwnPromotions: fileOwnPromotions,
			existingCategories: existingCategories,
			SET_TEMPLATES: SET_TEMPLATES,
			FP_TEMPLATES: FP_TEMPLATES
		};
		return;
	}

	if ( typeof mw === 'undefined' ) {
		return;
	}

	// What commons-sweep.js asks of this script, on any page: before the
	// check below, which keeps the badge to your own talk page. mw.hook
	// remembers the firing for a script that loads after this one.
	if ( mw.hook ) {
		mw.hook( 'promotionFiler.api' ).fire( offered() );
	}

	var user = mw.config.get( 'wgUserName' );
	// Your own talk page and nowhere else. The badges act on YOUR categories
	// and read YOUR notices, and on somebody else's talk page they would be an
	// offer to file their pictures in your category.
	if ( !user || mw.config.get( 'wgNamespaceNumber' ) !== 3 ||
		mw.config.get( 'wgTitle' ) !== user ) {
		return;
	}

	var NAMES = { qi: 'Quality Images', fp: 'Featured Pictures', vi: 'Valued Images' },
		// Read off the templates on 2026-09-27, not chosen by eye:
		// {{QualityImage}} draws the seal and {{FPpromotion}} the bronze star.
		// {{VI}} draws the third, read on 2026-12-23.
		BADGES = { qi: 'Quality images logo.svg', fp: 'Cscr-featured.svg',
			vi: 'Valued image seal.svg' },
		running = false,
		looking = false;

	mw.loader.using( [ 'mediawiki.api', 'mediawiki.util', 'oojs-ui-core',
		'oojs-ui-widgets', 'mediawiki.widgets',
		'oojs-ui.styles.icons-interactions' ]
	).then( function () {
		var api = new mw.Api();
		// Asked before anything is drawn. A badge that files Quality Images
		// on the talk page of somebody who has never had one is an offer to do
		// nothing, and the only way to find that out was to press it.
		noticePages( api ).then( function ( found ) {
			if ( found.qi.length || found.fp.length || found.vi.length ) {
				start( api, found );
			}
		}, function () {
			// The wiki could not be asked. Draw them all, which is where this
			// stood before: a tool that hides itself because a request failed
			// is worse than one that opens and says it found nothing.
			start( api, null );
		} );
	} );

	/**
	 * The badge Commons itself puts on the picture, as an image address.
	 *
	 * Not an OOUI icon. The packs have a generic tag and a generic star, and
	 * neither is what a Commons editor recognises: Quality Image is the seal
	 * of [[:File:Quality images logo.svg]], which {{QualityImage}} draws on
	 * the file page, and Featured Picture is the bronze star of
	 * [[:File:Cscr-featured.svg]], which {{FPpromotion}} draws. Read off
	 * those two templates rather than guessed.
	 *
	 * Special:FilePath renders the SVG at the width asked for, so this costs
	 * no request of its own, and the width is asked for at more than twice
	 * the drawn size so that it stays sharp on a dense screen.
	 *
	 * @param {string} file File name, no namespace
	 * @return {string}
	 */
	function badgeUrl( file ) {
		var url = mw.util.getUrl( 'Special:FilePath/' + file );
		return url + ( url.indexOf( '?' ) === -1 ? '?' : '&' ) + 'width=48';
	}

	/**
	 * The badge by the title, the gear beside it, and the panel under it.
	 *
	 * A badge is an indicator, the row at the top right where Commons already
	 * puts the marks of a page: small, where a Commons editor looks for such a
	 * mark, and it pushes nothing on the page down.
	 *
	 * One badge for every kind, asked for on 2026-11-14 after a day of two:
	 * the marks Commons itself draws, the first of them whole and the others
	 * on its corners. Each is in colour or greyed out by its own notices, and
	 * a kind with no notice anywhere is left out.
	 *
	 * The press does the work, all of it, and asks nothing. It used to open
	 * the lists with a button under each one, and on 2026-12-23 its author
	 * wanted no confirmation: the list only ever held what would be filed
	 * anyway. The panel says what was done, and Stop is there while it runs.
	 *
	 * The gear is therefore beside the badge and not in the panel: a category
	 * has to be changeable before anything is written to the old one.
	 *
	 * @param {Object} api
	 * @param {Object|null} found See placement()
	 */
	function start( api, found ) {
		mw.util.addCSS(
			'.cpf-indicator{margin-left:.4em}' +
			'.cpf-indicator a.cpf-badge{position:relative;display:inline-block;' +
				'padding:2px 6px 4px 6px;border-radius:2px;line-height:0}' +
			'.cpf-indicator a.cpf-badge:hover,.cpf-indicator a.cpf-badge:focus{' +
				'background:var(--background-color-interactive-subtle,#eaecf0)}' +
			// Height only, because neither badge is square: the seal is
			// 164x142 and the star 466x443, and a fixed width squashes both.
			'.cpf-indicator img{height:20px;width:auto;vertical-align:middle}' +
			// The others on the first one's lower corners, on a disc of the
			// page's own background so that they read against it.
			'.cpf-indicator img.cpf-mini{position:absolute;right:0;bottom:0;' +
				'height:12px;padding:1px;border-radius:50%;' +
				'background:var(--background-color-base,#fff)}' +
			'.cpf-indicator img.cpf-mini.cpf-left{right:auto;left:0}' +
			// Greyed out while only the archives have a notice of its kind,
			// and in colour again under the pointer, so it still reads as
			// something to press.
			'.cpf-indicator img.cpf-off{opacity:.45;filter:grayscale(1)}' +
			'.cpf-indicator a:hover img.cpf-off,.cpf-indicator a:focus img.cpf-off{' +
				'opacity:1;filter:none}' +
			'.cpf-indicator .oo-ui-buttonElement{margin:0;vertical-align:middle}' +
			'.cpf-panel{margin:.6em 0;padding:.8em 1em;border:1px solid ' +
				'var(--border-color-base,#c8ccd1);border-left:4px solid #36c;' +
				'border-radius:2px;background:var(--background-color-base,#fff)}' +
			'.cpf-list{max-height:22em;overflow:auto;margin:.6em 0;padding:.4em .6em;' +
				'border:1px solid var(--border-color-base,#c8ccd1);border-radius:2px;' +
				'font-size:.92em;line-height:1.6}' +
			'.cpf-note{color:var(--color-subtle,#54595d);font-size:.92em;margin:.3em 0}' +
			'.cpf-done{color:var(--color-success,#14866d)}' +
			'.cpf-failed{color:var(--color-error,#b32424)}'
		);

		var placed = placement( found, 'User talk:' + user ),
			kinds = KINDS.filter( function ( kind ) {
				return placed.badges.indexOf( kind ) !== -1 ||
					placed.quiet.indexOf( kind ) !== -1;
			} ),
			says = 'File my ' + kinds.map( function ( kind ) {
				return NAMES[ kind ] + ( placed.quiet.indexOf( kind ) !== -1 ?
					' (only in your archives)' : '' );
			} ).join( ', ' ).replace( /, ([^,]*)$/, ' and $1' ),
			panel = $( '<div>' ).addClass( 'cpf-panel' ).hide(),
			gear = new OO.ui.ButtonWidget( {
				icon: 'settings', framed: false,
				title: 'Which categories these go in'
			} ),
			$link = $( '<a>' ).addClass( 'cpf-badge' ).attr( {
				href: '#', role: 'button', title: says, 'aria-label': says
			} ),
			$indicators = $( '.mw-indicators' ).first();

		function hide() {
			panel.hide();
		}

		kinds.forEach( function ( kind, n ) {
			$link.append( $( '<img>' ).attr( { src: badgeUrl( BADGES[ kind ] ), alt: '' } )
				.toggleClass( 'cpf-mini', n > 0 )
				.toggleClass( 'cpf-left', n === 2 )
				.toggleClass( 'cpf-off', placed.quiet.indexOf( kind ) !== -1 ) );
		} );
		$link.on( 'click', function ( e ) {
			e.preventDefault();
			if ( running || looking ) {
				return;
			}
			if ( panel.is( ':visible' ) ) {
				panel.hide();
				return;
			}
			panel.empty().show();
			withCategories( kinds, api, panel, function ( answer ) {
				run( kinds, api, panel, found, {}, answer );
				// The pages are asked for again the next time: this run may
				// have emptied the talk page.
				found = null;
			}, hide );
		} );
		gear.on( 'click', function () {
			if ( running || looking ) {
				return;
			}
			lookUp( api, panel, function ( suggested ) {
				askCategories( panel, suggested, kinds, 'Save', function ( answer ) {
					panel.hide();
					mw.notify( answer.kept ? 'Saved in this browser.' :
						'This browser did not let it be saved.', { type: answer.kept ? 'info' : 'warn' } );
				}, hide );
			} );
		} );

		if ( !$indicators.length ) {
			// A skin with no row of indicators still gets the badge, at the
			// top of the page.
			$indicators = $( '<div>' ).addClass( 'mw-indicators' )
				.insertBefore( '#mw-content-text' );
		}
		$indicators.append( $( '<div>' ).addClass( 'mw-indicator cpf-indicator' )
			.attr( 'id', 'mw-indicator-cpf' ).append( $link, gear.$element ) );
		$( '#mw-content-text' ).before( panel );
	}

	/**
	 * Where the answer is kept.
	 *
	 * Keyed by account, because a browser is not one editor: on a shared
	 * machine the unkeyed name handed the second person the first person's
	 * categories, already answered, with no question asked.
	 *
	 * @return {string}
	 */
	function settingsKey() {
		return SETTINGS_KEY + ':' + user;
	}

	/**
	 * Where the answer of the tidy box is kept: by account, for the reason
	 * the categories are.
	 *
	 * @return {string}
	 */
	function tidyKey() {
		return 'cpf-tidy:' + user;
	}

	/**
	 * What is stored, with the conventional guess when nothing is.
	 *
	 * An account that has answered, but not for this kind, gets an empty name
	 * and not a guess: a guess would be written to.
	 */
	function categories() {
		// The unkeyed name is what the first version wrote, and it belonged to
		// whoever answered first, which on this machine is this account.
		var saved = readStored( settingsKey() ) ||
			readStored( SETTINGS_KEY ) || {},
			out = { asked: !!saved.asked };
		KINDS.forEach( function ( kind ) {
			out[ kind ] = saved[ kind ] || ( saved.asked ? '' : guessCategory( kind, user ) );
		} );
		return out;
	}

	/**
	 * Ask the wiki for the categories, with the badge and the gear out of
	 * reach until it has answered: a second press would start a second run.
	 *
	 * @param {Object} api
	 * @param {jQuery} panel
	 * @param {Function} then Gets what suggestCategories() found
	 */
	function lookUp( api, panel, then ) {
		looking = true;
		panel.empty().show().append( $( '<div>' ).addClass( 'cpf-note' )
			.text( 'Looking for your categories…' ) );
		suggestCategories( api ).then( function ( suggested ) {
			looking = false;
			then( suggested );
		} );
	}

	/**
	 * A box that completes category names, or a plain one where it cannot.
	 *
	 * The test is `typeof ... === 'function'`, which is the only shape that
	 * does not CALL the thing it is asking about. Written as
	 * `new mw.widgets.CategoryInputWidget ? a : b` it read as
	 * `( new mw.widgets.CategoryInputWidget ) ? a : b`, so the check WAS the
	 * call, and on a widget that does not exist under that name, which is the
	 * case, pressing the gear threw before the panel was drawn. Reported from
	 * the first press of it, 2026-09-27.
	 *
	 * The widget that does exist is TitleInputWidget with the category
	 * namespace, which is what the categories box of UploadWizard is built on.
	 *
	 * @param {string} value
	 * @return {OO.ui.TextInputWidget}
	 */
	function categoryInput( value ) {
		if ( mw.widgets && typeof mw.widgets.TitleInputWidget === 'function' ) {
			return new mw.widgets.TitleInputWidget( {
				namespace: 14, relative: true, validateTitle: false, value: value
			} );
		}
		return new OO.ui.TextInputWidget( { value: value } );
	}

	/**
	 * Ask Commons which of the candidate names each category actually has.
	 *
	 * Two requests. The first reads the account's latest uploads for the names
	 * it is credited as, the second asks which candidates exist and how many
	 * files each holds. A failure is not worth stopping the run for: without
	 * the uploads the candidates are the user name alone, and without the
	 * second answer the panel opens on the likeliest names with nothing
	 * claimed about them, which is where it stood before this asked at all.
	 *
	 * @param {Object} api
	 * @return {jQuery.Promise<Object|null>} {qi, fp, vi} of {name, known}
	 */
	function suggestCategories( api ) {
		return creditsOf( api ).then( function ( names ) {
			var lists = {},
				titles = [];
			KINDS.forEach( function ( kind ) {
				lists[ kind ] = categoryCandidates( kind, user, names );
				titles = titles.concat( lists[ kind ].map( function ( name ) {
					return 'Category:' + name;
				} ) );
			} );
			return api.get( {
				action: 'query', titles: titles.join( '|' ), prop: 'categoryinfo',
				formatversion: 2
			} ).then( function ( data ) {
				var exists = {};
				( ( data.query || {} ).pages || [] ).forEach( function ( page ) {
					var files = page.categoryinfo ? page.categoryinfo.files || 0 : 0;
					// A category with files and no page of its own is still
					// where those files are.
					if ( !page.missing || files ) {
						exists[ String( page.title ).replace( /^Category:/, '' ) ] = files;
					}
				} );
				var out = {};
				KINDS.forEach( function ( kind ) {
					out[ kind ] = pickExisting( lists[ kind ], exists );
				} );
				return out;
			} );
		} ).then( null, function () {
			return $.Deferred().resolve( null ).promise();
		} );
	}

	/**
	 * The names this account's own latest uploads credit it as, commonest
	 * first.
	 *
	 * @param {Object} api
	 * @return {jQuery.Promise<string[]>} At most three, none when not read
	 */
	function creditsOf( api ) {
		return api.get( {
			action: 'query', generator: 'allimages', gaiuser: user,
			gaisort: 'timestamp', gaidir: 'descending', gailimit: CREDIT_SAMPLE,
			prop: 'revisions', rvprop: 'content', rvslots: 'main', formatversion: 2
		} ).then( function ( data ) {
			var count = {};
			( ( data.query || {} ).pages || [] ).forEach( function ( page ) {
				var rev = ( page.revisions || [] )[ 0 ],
					wt = ( rev && rev.slots && rev.slots.main &&
						rev.slots.main.content ) || '';
				creditedNames( wt, user ).forEach( function ( name ) {
					count[ name ] = ( count[ name ] || 0 ) + 1;
				} );
			} );
			return Object.keys( count ).sort( function ( a, b ) {
				return count[ b ] - count[ a ];
			} ).slice( 0, 3 );
		}, function () {
			return $.Deferred().resolve( [] ).promise();
		} );
	}

	/**
	 * Go on once every kind has a category to go in.
	 *
	 * The question is asked once, the first time. After that only a kind that
	 * has no answer yet can bring it back, and only when Commons has no
	 * category of that kind under any of the account's names: one that is
	 * there is taken without a word, and one that is not is never made up.
	 *
	 * The answer is handed on and not read back from storage, which a browser
	 * may refuse to write.
	 *
	 * @param {string[]} kinds
	 * @param {Object} api
	 * @param {jQuery} panel
	 * @param {Function} then Gets { qi, fp, vi, tidy }
	 * @param {Function} cancelled
	 */
	function withCategories( kinds, api, panel, then, cancelled ) {
		var now = categories(),
			open = kinds.filter( function ( kind ) {
				return !now[ kind ];
			} );
		now.tidy = readStored( tidyKey() ) !== false;
		if ( now.asked && !open.length ) {
			then( now );
			return;
		}
		lookUp( api, panel, function ( suggested ) {
			if ( now.asked && suggested && open.every( function ( kind ) {
				return suggested[ kind ].known;
			} ) ) {
				open.forEach( function ( kind ) {
					now[ kind ] = suggested[ kind ].name;
				} );
				writeStored( settingsKey(), { qi: now.qi, fp: now.fp, vi: now.vi, asked: true } );
				then( now );
				return;
			}
			askCategories( panel, suggested, kinds, 'Save and file', then, cancelled );
		} );
	}

	/**
	 * The question asked the first time, and the settings panel afterwards.
	 *
	 * The same panel for both, because they are the same question.
	 *
	 * @param {jQuery} panel
	 * @param {Object|null} suggested What the wiki was found to have
	 * @param {string[]} kinds The ones that cannot be left empty
	 * @param {string} label What the button says it does
	 * @param {Function} then Once it is answered
	 * @param {Function} cancelled
	 */
	function askCategories( panel, suggested, kinds, label, then, cancelled ) {
		var now = categories(),
			inputs = {},
			missing = suggested && kinds.some( function ( kind ) {
				return !( now.asked && now[ kind ] ) && !suggested[ kind ].known;
			} ),
			// A box of its own since Plozessor looked for one on 20 November
			// 2026: the description said the script CAN clean the talk page.
			tidy = new OO.ui.CheckboxInputWidget( {
				selected: readStored( tidyKey() ) !== false
			} ),
			save = new OO.ui.ButtonWidget( {
				label: label, flags: [ 'primary', 'progressive' ]
			} ),
			cancel = new OO.ui.ButtonWidget( { label: 'Cancel' } );

		KINDS.forEach( function ( kind ) {
			var likely = suggested ? suggested[ kind ] :
				{ name: guessCategory( kind, user ), known: false };
			// A name nobody has checked is not saved for a kind that is not
			// being filed now: left empty, it is looked up when it is needed.
			inputs[ kind ] = categoryInput( now.asked && now[ kind ] ? now[ kind ] :
				likely.known || kinds.indexOf( kind ) !== -1 ? likely.name : '' );
		} );
		save.on( 'click', function () {
			var next = { asked: true };
			KINDS.forEach( function ( kind ) {
				next[ kind ] = String( inputs[ kind ].getValue() || '' )
					.replace( /^\s*Category\s*:/i, '' ).replace( /_/g, ' ' ).trim();
			} );
			if ( kinds.some( function ( kind ) {
				return !next[ kind ];
			} ) ) {
				mw.notify( 'Each kind you have notices of needs a category.', { type: 'warn' } );
				return;
			}
			next.kept = writeStored( settingsKey(), next );
			next.tidy = tidy.isSelected();
			next.kept = writeStored( tidyKey(), next.tidy ) && next.kept;
			then( next );
		} );
		cancel.on( 'click', cancelled );

		panel.empty().show().append(
			$( '<div>' ).append( $( '<b>' ).text( 'Where your promoted pictures go' ) ),
			$( '<div>' ).addClass( 'cpf-note' ).text( missing ?
				'Commons has no category yet under one of these names for ' + user +
					', so filing would create it. Change it if yours is called ' +
					'something else. Kept in this browser.' :
				'Change them if yours are named differently. Kept in this browser.' ),
			new OO.ui.FieldsetLayout( {
				items: KINDS.map( function ( kind ) {
					return new OO.ui.FieldLayout( inputs[ kind ], {
						label: NAMES[ kind ], align: 'top'
					} );
				} ).concat( [ new OO.ui.FieldLayout( tidy, {
					label: 'Take the notices of filed pictures off this page',
					align: 'inline'
				} ) ] )
			} ).$element,
			$( '<div>' ).append( save.$element, cancel.$element )
		);
		panel[ 0 ].scrollIntoView( { block: 'nearest' } );
	}

	/**
	 * Every page of this talk page's trail that holds a promotion notice.
	 *
	 * Which subpages are archives cannot be read from their names. This author
	 * calls them /Archive N, [[User:Poco a poco]] files by month (/2017-06)
	 * and [[User:Milseburg]] writes Archiv, so a name pattern written against
	 * one talk page reads nothing of the next: over twelve accounts on
	 * 2026-09-27, /Archive matched 0 of Poco a poco's 171 archive pages and
	 * none of Milseburg's 3. What those pages have in common is not their name
	 * but the notice, so the subpages are listed once and then asked which of
	 * them transclude one. It also finds the ones that are not archives at
	 * all: [[User:Basile Morin]] keeps promotion notices on /Boats and
	 * /Humour.
	 *
	 * Asked once, before anything is drawn, because the answer also says
	 * whether there is anything to offer: an account with no Quality Image
	 * notices anywhere should not be looking at a button that files them.
	 *
	 * @param {Object} api
	 * @return {jQuery.Promise<Object>} {qi: [titles], fp: [titles], vi: [titles]}
	 */
	function noticePages( api ) {
		var talk = 'User talk:' + user;
		return api.get( {
			action: 'query', list: 'allpages', apnamespace: 3,
			apprefix: user + '/', aplimit: 'max', formatversion: 2
		} ).then( function ( data ) {
			var subs = ( ( data.query || {} ).allpages || [] )
				.map( function ( page ) {
					return page.title;
				} );
			return carryingNotices( [ talk ].concat( subs ), api );
		} );
	}

	/**
	 * Which of these pages carry promotion notices, and of which kind.
	 *
	 * Fifty titles a request, and the answer is both the list of pages worth
	 * reading in full and the answer to whether there is anything to offer at
	 * all. A page that carries no notice is never read, which for an account
	 * whose archives are mostly conversation is most of them: 19 pages read of
	 * 27 for Mike Peel, 15 of 30 for Basile Morin, measured 2026-09-27.
	 *
	 * @param {string[]} pages
	 * @param {Object} api
	 * @return {jQuery.Promise<Object>} {qi: [...], fp: [...], vi: [...]}
	 */
	function carryingNotices( pages, api ) {
		var found = { qi: [], fp: [], vi: [] },
			wanted = [ QI_TEMPLATE, VI_TEMPLATE ].concat( FP_TEMPLATES ).map( function ( name ) {
				return 'Template:' + name;
			} ),
			chain = $.Deferred().resolve().promise();
		for ( var i = 0; i < pages.length; i += CHECK_BATCH ) {
			( function ( batch ) {
				chain = chain.then( function () {
					return api.get( {
						action: 'query', titles: batch.join( '|' ),
						prop: 'templates', tltemplates: wanted.join( '|' ),
						tllimit: 'max', formatversion: 2
					} ).then( function ( data ) {
						( ( data.query || {} ).pages || [] ).forEach( function ( page ) {
							( page.templates || [] ).forEach( function ( t ) {
								var kind = t.title === 'Template:' + QI_TEMPLATE ? 'qi' :
									t.title === 'Template:' + VI_TEMPLATE ? 'vi' : 'fp';
								if ( found[ kind ].indexOf( page.title ) === -1 ) {
									found[ kind ].push( page.title );
								}
							} );
						} );
					} );
				} );
			}( pages.slice( i, i + CHECK_BATCH ) ) );
		}
		return chain.then( function () {
			return found;
		} );
	}

	function readPages( pages, api ) {
		var texts = {},
			chain = $.Deferred().resolve().promise();
		for ( var i = 0; i < pages.length; i += READ_BATCH ) {
			( function ( batch ) {
				chain = chain.then( function () {
					return api.get( {
						action: 'query', titles: batch.join( '|' ),
						prop: 'revisions', rvprop: 'content', rvslots: 'main',
						formatversion: 2
					} ).then( function ( data ) {
						( ( data.query || {} ).pages || [] ).forEach( function ( p ) {
							var rev = ( p.revisions || [] )[ 0 ];
							texts[ p.title ] = ( rev && rev.slots && rev.slots.main &&
								rev.slots.main.content ) || '';
						} );
					} );
				} );
			}( pages.slice( i, i + READ_BATCH ) ) );
		}
		return chain.then( function () {
			return texts;
		} );
	}

	/**
	 * One press: read the notices, file the pictures, clear the notices, say
	 * what was done.
	 *
	 * @param {string[]} kinds
	 * @param {Object} api
	 * @param {jQuery} panel
	 * @param {Object|null} found The pages that carry notices, when known
	 * @param {Object} force title -> true, the ones ticked by hand
	 * @param {Object} chosen { qi, fp, vi, tidy }, as withCategories() answers
	 */
	function run( kinds, api, panel, found, force, chosen ) {
		var talk = 'User talk:' + user,
			stopping = false,
			sets = 0,
			stop = new OO.ui.ButtonWidget( { label: 'Stop' } ),
			$now = $( '<div>' ).addClass( 'cpf-note' ).attr( 'aria-live', 'polite' )
				.text( 'Reading your talk page and its archives…' ),
			$list = $( '<div>' ).addClass( 'cpf-list' ).hide();

		running = true;
		stop.on( 'click', function () {
			stopping = true;
			stop.setDisabled( true );
		} );
		panel.empty().show().append( $now, $list, stop.$element );
		panel[ 0 ].scrollIntoView( { block: 'nearest' } );

		function row( ok, title, text ) {
			$list.show().append( $( '<div>' ).addClass( ok ? 'cpf-done' : 'cpf-failed' ).append(
				document.createTextNode( ok ? '✓ ' : '✗ ' ),
				$( '<a>' ).attr( { href: mw.util.getUrl( title ), target: '_blank' } )
					.text( title.replace( /^File:/, '' ) ),
				document.createTextNode( ' ' + text )
			) );
			$list[ 0 ].scrollTop = $list[ 0 ].scrollHeight;
		}

		// The pages were worked out before the badge was drawn, so the run
		// starts by reading them rather than by asking which they are again.
		return Promise.resolve( found || noticePages( api ) ).then( function ( pages ) {
			var titles = [];
			kinds.forEach( function ( kind ) {
				pages[ kind ].forEach( function ( title ) {
					if ( titles.indexOf( title ) === -1 ) {
						titles.push( title );
					}
				} );
			} );
			return readPages( titles, api );
		} ).then( function ( texts ) {
			return filePromotions( api, {
				user: user,
				force: force,
				facts: noticeFacts( texts[ talk ] ),
				shouldStop: function () {
					return stopping;
				},
				kinds: kinds.map( function ( kind ) {
					var files = [];
					Object.keys( texts ).forEach( function ( title ) {
						sets += kind === 'fp' ? unreadSets( texts[ title ] ) : 0;
						filesInNotices( texts[ title ], templatesOf( kind ) ).forEach( function ( file ) {
							if ( files.indexOf( file ) === -1 ) {
								files.push( file );
							}
						} );
					} );
					return { kind: kind, category: chosen[ kind ], files: files };
				} ),
				onProgress: function ( ev ) {
					if ( ev.kind === 'reading' ) {
						$now.text( 'Reading ' + ev.count + ' file pages to see which are yours…' );
					} else if ( ev.kind === 'writing' ) {
						$now.text( 'Writing ' + ev.index + ' of ' + ev.count + '…' );
					} else if ( ev.kind === 'written' ) {
						row( true, ev.title, [ ev.categories.length ? 'in ' + ev.categories.join( ' and ' ) : '',
							ev.marks.length ? awardSummary( ev.marks ).replace( /\[\[.*\|(.*)\]\]/, '$1' ) : '' ]
							.filter( Boolean ).join( ', ' ) );
					} else if ( ev.kind === 'failed' ) {
						row( false, ev.title, 'could not be written (' + ev.why + ')' );
					}
				}
			} );
		} ).then( function ( done ) {
			// Stopped is stopped: the notices wait for the next press.
			if ( !chosen.tidy || stopping ) {
				return report( done, null );
			}
			$now.text( 'Tidying this page…' );
			return tidyTalk( kinds.map( function ( kind ) {
				return { templates: templatesOf( kind ),
					filed: noticeNames( done, done.plans[ kind ].filed.concat( done.plans[ kind ].written ) ) };
			} ), api ).then( function ( cut ) {
				report( done, cut );
			}, function ( err ) {
				report( done, null );
				panel.append( $( '<div>' ).addClass( 'cpf-failed' ).text(
					'The files were filed. This page was not tidied (' + asError( err ).message +
					'), which changes nothing about them.' ) );
			} );
		} ).then( null, function ( err ) {
			$now.removeClass( 'cpf-note' ).addClass( 'cpf-failed' ).text(
				'Stopped (' + asError( err ).message + '). What is listed here was written, ' +
				'and nothing else.' );
		} ).then( function () {
			running = false;
			stop.$element.remove();
		} );

		function report( done, cut ) {
			var said = [];
			if ( done.stopped ) {
				said.push( 'Stopped.' );
			}
			said.push( done.written.length ? done.written.length +
				( done.written.length === 1 ? ' file' : ' files' ) + ' written.' :
				'Nothing to file.' );
			if ( done.failed.length ) {
				said.push( done.failed.length + ' could not be written.' );
			}
			if ( cut ) {
				said.push( 'Took ' + cut.notices + ( cut.notices === 1 ? ' notice' : ' notices' ) +
					' off this page.' );
			}
			$now.removeClass( 'cpf-note' ).addClass( done.failed.length ? 'cpf-failed' : 'cpf-done' )
				.text( said.join( ' ' ) + ' ' );
			if ( cut ) {
				$now.append( $( '<a>' ).attr( 'href', mw.util.getUrl( talk ) ).text( 'Reload' ) );
			}
			kinds.forEach( function ( kind ) {
				var plan = done.plans[ kind ],
					$line = $( '<div>' ).addClass( 'cpf-note' ).append(
						document.createTextNode( NAMES[ kind ] + ': ' + plan.written.length + ' added to ' ),
						$( '<a>' ).attr( { href: mw.util.getUrl( 'Category:' + chosen[ kind ] ),
							target: '_blank' } ).text( chosen[ kind ] ),
						document.createTextNode( ', ' + plan.filed.length + ' already there' +
							( plan.gone.length ? ', ' + plan.gone.length + ' deleted' : '' ) + '.' )
					);
				panel.append( $line );
				offerStatistics( kind, chosen[ kind ], api, $line );
			} );
			if ( sets ) {
				// Said rather than left out: such a notice names the set and
				// nothing that can be filed.
				panel.append( $( '<div>' ).addClass( 'cpf-note' ).text( sets +
					' set notices have no gallery of their files right above them, so ' +
					'their pictures were not filed.' ) );
			}
			offerSkipped( done, kinds, api, panel, chosen );
		}
	}

	/**
	 * The titles a notice would use for these files.
	 *
	 * A notice names the file as it was called then, so for a picture renamed
	 * since, the name in the category and the name in the notice are two
	 * different strings. Both go in the set or the tidy walks past the very
	 * notices it is there to remove.
	 */
	function noticeNames( done, titles ) {
		var set = {};
		titles.forEach( function ( title ) {
			set[ title ] = true;
			( done.noticeOf[ title ] || [] ).forEach( function ( was ) {
				set[ was ] = true;
			} );
		} );
		return set;
	}

	/**
	 * What was left alone because its page credits somebody else, with the
	 * author line that decided it and a way to disagree.
	 *
	 * What is read is the Author field, and a picture of yours whose Author
	 * field names the sculptor is the case where that is wrong and you can
	 * see why in one line.
	 */
	function offerSkipped( done, kinds, api, panel, chosen ) {
		var skipped = [],
			ticked = {},
			$rows = $( '<div>' ).addClass( 'cpf-list' ),
			file = new OO.ui.ButtonWidget( { label: 'File the ticked ones', disabled: true } );
		kinds.forEach( function ( kind ) {
			done.plans[ kind ].notYours.forEach( function ( title ) {
				if ( skipped.indexOf( title ) === -1 ) {
					skipped.push( title );
				}
			} );
		} );
		if ( !skipped.length ) {
			return;
		}
		skipped.forEach( function ( title ) {
			var box = new OO.ui.CheckboxInputWidget();
			box.on( 'change', function ( on ) {
				if ( on ) {
					ticked[ title ] = true;
				} else {
					delete ticked[ title ];
				}
				file.setDisabled( !Object.keys( ticked ).length );
			} );
			$rows.append( $( '<div>' ).append(
				box.$element,
				$( '<a>' ).attr( { href: mw.util.getUrl( title ), target: '_blank' } )
					.text( ' ' + title.replace( /^File:/, '' ) ),
				$( '<span>' ).addClass( 'cpf-note' ).text( '  author: ' +
					( done.why[ title ] || 'none on the page' ).slice( 0, 90 ) )
			) );
		} );
		file.on( 'click', function () {
			run( kinds, api, panel, null, ticked, chosen );
		} );
		panel.append( $( '<details>' ).append(
			$( '<summary>' ).text( skipped.length + ' left alone, because the page does not ' +
				'say they are yours. Tick one to file it anyway.' ),
			$rows, file.$element
		) );
	}

	/**
	 * A line in the report when the category is not counted, with the
	 * button that puts it where it is.
	 *
	 * Asked on every run and said only when it is not so: a category that is
	 * counted needs no line about it. Asked after the report is drawn and put
	 * under the line of its kind, so nothing waits for it, and a request
	 * that fails says nothing rather than something wrong.
	 *
	 * The answer is a button, never an edit. A category page that exists gets
	 * the parent line at its end, from a text read again at the press, as a
	 * file page does. A category with no page, which is a red link on every
	 * picture filed in it, gets one, and that edit may only create: a page
	 * made by somebody else in the meantime is not written over.
	 *
	 * @param {string} kind
	 * @param {string} category Without the namespace
	 * @param {Object} api
	 * @param {jQuery} $line The line of its kind
	 */
	function offerStatistics( kind, category, api, $line ) {
		var parent = STATS_PARENTS[ kind ],
			table = STATS_PAGES[ kind ],
			title = 'Category:' + category;
		api.get( {
			action: 'query', titles: title, prop: 'categories',
			clcategories: 'Category:' + parent, formatversion: 2
		} ).then( function ( data ) {
			var standing = statsStanding( ( ( data.query || {} ).pages || [] )[ 0 ] );
			if ( standing !== 'missing' && standing !== 'outside' ) {
				return;
			}
			var add = new OO.ui.ButtonWidget( {
					label: ( standing === 'missing' ? 'Create it in Category:' :
						'Put it in Category:' ) + parent,
					flags: [ 'progressive' ]
				} ),
				$note = $( '<div>' ).addClass( 'cpf-note' ).append(
					document.createTextNode( title + ( standing === 'missing' ?
						' has no page yet, so ' :
						' is not in Category:' + parent + ', so ' ) ),
					$( '<a>' ).attr( { href: mw.util.getUrl( table ), target: '_blank' } )
						.text( 'the statistics Pi bot keeps' ),
					document.createTextNode( ' do not count these pictures' +
						( standing === 'missing' ? ', and it is a red link on every ' +
							'one of them. ' : '. ' ) ),
					add.$element
				);
			$line.after( $note );
			add.on( 'click', function () {
				add.setDisabled( true );
				var write = standing === 'missing' ?
					api.postWithEditToken( {
						action: 'edit', title: title,
						text: newCategoryPage( kind, category ),
						summary: 'A page for this category, in [[:Category:' + parent +
							']], which [[' + table + ']] is counted from' + VIA,
						createonly: 1, assert: 'user', formatversion: 2
					} ) :
					api.get( {
						action: 'query', titles: title, prop: 'revisions',
						rvprop: 'content|timestamp', rvslots: 'main', formatversion: 2
					} ).then( function ( data ) {
						var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
							rev = ( page.revisions || [] )[ 0 ],
							wt = ( rev && rev.slots && rev.slots.main &&
								rev.slots.main.content ) || '',
							next;
						if ( page.missing ) {
							return $.Deferred().reject( 'missingtitle' ).promise();
						}
						next = withCategory( wt, parent, statsSortKey( category ) );
						if ( !next ) {
							// Put there since the question was asked, by a line
							// this text already has. Not an edit and not a failure.
							return null;
						}
						return api.postWithEditToken( {
							action: 'edit', title: title, text: next,
							summary: 'Adding [[:Category:' + parent + ']], which [[' +
								table + ']] is counted from' + VIA,
							basetimestamp: rev && rev.timestamp,
							nocreate: 1, assert: 'user', formatversion: 2
						} );
					} );
				write.then( function () {
					$note.removeClass( 'cpf-note' ).addClass( 'cpf-done' ).text( title +
						' is in Category:' + parent + ' now. Pi bot counts it from its ' +
						'next daily update.' );
				}, function ( code ) {
					$note.removeClass( 'cpf-note' ).addClass( 'cpf-failed' ).text(
						'Could not write it (' + ( code || 'no answer' ) + '). Nothing ' +
						'was changed.' );
				} );
			} );
		} );
	}

	/**
	 * Take the notices of everything filed off the live talk page.
	 *
	 * The page is read AGAIN here rather than reusing the copy the plan was
	 * made from. A run over a hundred and fifty files takes minutes and QICbot
	 * posts in the middle of the night: writing the old text back would take
	 * the notice that arrived meanwhile with it.
	 *
	 * @param {Object[]} kinds { templates, filed: title -> true } for each
	 * @param {Object} api
	 * @return {Promise<Object|null>} { notices, sections }, null when there
	 *  was nothing to take off
	 */
	function tidyTalk( kinds, api ) {
		var talk = 'User talk:' + user;
		return Promise.resolve( api.get( {
			action: 'query', titles: talk, prop: 'revisions',
			rvprop: 'content|timestamp', rvslots: 'main', formatversion: 2
		} ) ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
				rev = ( page.revisions || [] )[ 0 ],
				wt = ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '',
				text = wt,
				out = { notices: 0, sections: 0 };
			kinds.forEach( function ( kind ) {
				var cut = stripNotices( text, kind.filed, kind.templates );
				if ( cut.notices ) {
					text = cut.text;
					out.notices += cut.notices;
					out.sections += cut.sections.length;
				}
			} );
			if ( !out.notices || text === wt ) {
				return null;
			}
			return Promise.resolve( api.postWithToken( 'csrf', {
				action: 'edit', title: talk, text: text,
				summary: 'Taking off ' + out.notices + ' promotion ' +
					( out.notices === 1 ? 'notice' : 'notices' ) +
					' whose pictures are filed' + VIA,
				basetimestamp: rev && rev.timestamp,
				nocreate: 1, assert: 'user', formatversion: 2
			} ) ).then( function () {
				return out;
			} );
		} );
	}
}() );
