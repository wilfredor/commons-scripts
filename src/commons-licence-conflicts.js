// [[Category:User scripts by Wilfredor|commons-licence-conflicts]] <nowiki>
/**
 * What a file page says against its own licence.
 *
 * Why this exists
 * ---------------
 * Whoever checks a licence on Commons makes the same comparison by hand: the
 * licence template on one side, and on the other what the file says about
 * itself in its EXIF, IPTC or XMP, the credit line, and the licence in the
 * structured data. It came up in about seventeen threads of the copyright
 * Village pump in September and October 2026. Most were a government public
 * domain tag on work credited to somebody else, the rest a conflict between
 * the tag and the file's own metadata or its structured data. Counted in
 * September, 22,430 files carried a free licence beside restrictive text and
 * 5,631 had a structured data licence that contradicts the wikitext. Nothing
 * on the file page puts the two side by side: User:TheDJ/datacheck.js shows
 * the raw metadata without comparing it with anything.
 *
 * So this reads the three and shows only what disagrees, beside the licence.
 * It never decides that a file is not free, it never tags and it never edits:
 * every line it shows can have an innocent explanation, and the note says so.
 *
 * What it was measured on, 15 November 2026
 * -----------------------------------------
 * - File:Chargé d’Affaires at the U.S. Embassy in Nicaragua, Elias Baumann.jpg:
 *   a public domain page by the State Department, whose file says
 *   "© 2026 United States Embassy, Nicaragua", marks itself as copyrighted and
 *   carries the usage terms "You may not use, reuse, edit without express
 *   permission of copyright owner". This is the case the tool is for.
 * - File:Trier Quant Marktkreuz.jpg: public domain tags only, and structured
 *   data that says CC BY-SA 4.0 and copyrighted.
 * - 34,913 files, found by search, whose structured data gives CC BY 4.0
 *   while the page gives CC BY-SA 4.0 and nothing else, among them photographs
 *   by Frank Schulenburg and Charles J. Sharp. Structured data granting more
 *   than the page does is worth seeing.
 * - Search finds 1,176,721 files with a public domain tag and structured data
 *   saying copyrighted, and they are mostly photographs of public domain works,
 *   the fountain of Diana at the Louvre for one, whose page gives a licence for
 *   the photograph as well. That is not a contradiction, which is why the
 *   copyright status is compared only when every licence on the page is public
 *   domain.
 * - Category:Incorrect EXIF copyright is full of "Copyright,Spreadtrum,2011"
 *   and an artist called "Artist", which phones write by themselves. Those are
 *   left out, or the note would be on thousands of pages for nothing.
 *
 * Where it reads
 * --------------
 * The licences are read off the page itself, from the machine readable marks
 * every licence template carries (span.licensetpl). The structured data comes
 * with the page too, in wbEntity. Only the file's own metadata needs a
 * request, one per file page.
 */
( function () {
	'use strict';

	var DOC = 'User:Wilfredor/commons-licence-conflicts',
		// Said once before the lines of a named agency or stock site, and read
		// again by nextSteps(), which sends those lines to VRT.
		AGENCY_NOTE = 'A picture agency or stock site is named, and their pictures are seldom free',
		// The licences most used in structured data, each checked against
		// Wikidata on 2026-11-15, its label and its SPDX identifier. Anything
		// else is looked up on Wikidata when it turns up.
		SDC_LICENCES = {
			Q6938433: { key: 'cc0', label: 'CC0' },
			Q18199165: { key: 'cc-by-sa-4.0', label: 'CC BY-SA 4.0' },
			Q20007257: { key: 'cc-by-4.0', label: 'CC BY 4.0' },
			Q14946043: { key: 'cc-by-sa-3.0', label: 'CC BY-SA 3.0' },
			Q14947546: { key: 'cc-by-3.0', label: 'CC BY 3.0' },
			Q19113751: { key: 'cc-by-sa-2.5', label: 'CC BY-SA 2.5' },
			Q18810333: { key: 'cc-by-2.5', label: 'CC BY 2.5' },
			Q19068220: { key: 'cc-by-sa-2.0', label: 'CC BY-SA 2.0' },
			Q19125117: { key: 'cc-by-2.0', label: 'CC BY 2.0' },
			Q47001652: { key: 'cc-by-sa-1.0', label: 'CC BY-SA 1.0' },
			Q75209430: { key: 'cc-sa-1.0', label: 'CC SA 1.0' },
			Q42716613: { key: 'cc-by-sa-3.0', label: 'CC BY-SA 3.0 DE' },
			Q50829104: { key: 'gfdl', label: 'GFDL 1.2 or later' },
			Q26921686: { key: 'gfdl', label: 'GFDL 1.2' },
			Q7257361: { key: 'pdm', label: 'Public Domain Mark 1.0' }
		},
		SDC_STATUS = {
			Q19652: 'pd',
			Q50423863: 'copyrighted',
			// The status of CC0: copyrighted, and waived. It agrees with CC0
			// and with a public domain tag alike.
			Q88088423: 'dedicated'
		},
		// Picture agencies and stock sites, whose pictures are seldom free.
		// Only the forms that cannot be something else: "Getty" alone is also
		// the Getty Museum, whose open content is free, and "EPA" alone is also
		// the American environment agency, whose work is public domain.
		AGENCIES = [
			/\bgetty ?images\b/i, /\bassociated press\b/i, /\bAP (?:photo|images|newsroom)\b/i,
			/\breuters\b/i, /\bAFP\b/, /\bagence france[- ]presse\b/i, /\bEPA[- ]EFE\b/i,
			/\beuropean pressphoto\b/i, /\bshutterstock\b/i, /\balamy\b/i, /\bistock(?:photo)?\b/i,
			/\bcorbis\b/i, /\bdpa\b/, /\bdeutsche presse[- ]agentur\b/i, /\bANSA\b/, /\bxinhua\b/i,
			/\bTASS\b/, /\bsipa (?:press|usa)\b/i, /\bbloomberg\b/i, /\bnurphoto\b/i,
			/\bzuma (?:press|wire)\b/i, /\bimago images\b/i, /\bkeystone[- ](?:sda|press)\b/i,
			/\bmagnum photos\b/i, /\bagencia efe\b/i, /\bkyodo\b/i, /\byonhap\b/i, /\banadolu\b/i,
			/\bPA (?:images|wire|media)\b/, /\bpress association\b/i, /\brex features\b/i,
			/\bsplash news\b/i, /\bwireimage\b/i, /\bdreamstime\b/i, /\badobe ?stock\b/i,
			/\b123rf\b/i, /\bdepositphotos\b/i, /\bunsplash\b/i, /\bpixabay\b/i
		],
		// What a camera, a phone or a program writes when nobody has told it a
		// name, read after the copyright words and the years are taken away.
		PLACEHOLDER = new RegExp( '^(?:artist|author|creator|owner|camera owner|copyright owner|' +
			'unknown|anonymous|none|user|photographer|default|picasa|your name|name|' +
			// "Artist-freed" beside "Copyright,Spreadtrum,2011" from the same
			// phones: 22 of the files sampled on 15 November 2026.
			'artist freed|freed|' +
			'spreadtrum|mediatek|qualcomm|hisilicon|unisoc|allwinner|rockchip|sigmastar|' +
			'novatek|ambarella|sunplus|generalplus|mstar)' +
			'(?: (?:inc|ltd|co|corp|corporation|limited|company))?$' ),
		LICENCE_WORDS = /creative ?commons|\bcc[- ]?by\b|\bcc[- ]?0\b|\bcc[- ]zero\b|public domain|domaine public|dominio p[uú]blico|gemeinfrei|\bgfdl\b|gnu free documentation|copyleft|free licen[cs]e/i,
		RESERVED = /all rights reserved|without (?:the )?(?:(?:express|prior|written) )*permission|may not (?:be )?(?:use|used|reuse|reused|reproduce|reproduced|edit|edited|copied|copy)\b|not to be (?:used|reproduced)|tous droits r[ée]serv|todos los derechos reservados|alle rechte vorbehalten|tutti i diritti riservati/i,
		// A letter of Latin script, and the accents NFKD takes off letters, built
		// from their code points so that no editor can turn them into anything else.
		NOT_LETTERS = new RegExp( '[^a-z' + String.fromCharCode( 0xc0 ) + '-' +
			String.fromCharCode( 0x24f ) + ']+', 'g' ),
		COMBINING = new RegExp( '[' + String.fromCharCode( 0x300 ) + '-' +
			String.fromCharCode( 0x36f ) + ']', 'g' ),
		// What says that somebody keeps a copyright, rather than naming somebody.
		CLAIM = /©|\(c\)|\bcopyright\b|\bcopr\b|all rights reserved/i,
		// The courtesy text the US government puts in its photographs, which
		// Commons does not take for a copyright claim: Homeland Security's and
		// the White House's, 26 of the marks of the same check.
		GOV_TERMS = /\bas a courtesy\b|official white house photograph/i,
		// A sentence about copyright that claims nothing.
		NOT_A_CLAIM = /[^.]*\bcopyright (?:status|tags?|templates?)\b[^.]*\.?/gi,
		// How long one request may take before it is given up: a request that
		// never answered left a check of a category at "Checking… 987/987" for
		// good on 15 November 2026.
		WAIT = { timeout: 60000 },
		// The most files a check of a category reads, its subcategories included:
		// about a hundred requests.
		CHECK_CAP = 1000,
		// Every version of the Creative Commons licences, for a template that
		// gives one and the ones after it.
		CC_VERSIONS = [ '1.0', '2.0', '2.5', '3.0', '4.0' ],
		// How each line of a note begins, by where it was read.
		SAYS = {
			'file Copyright': 'the copyright line in the file says ',
			'file UsageTerms': 'the usage terms in the file say ',
			'file Artist': 'the artist line in the file says ',
			'file Credit': 'the credit line in the file says ',
			'page Author': 'the author line of this page says ',
			'page Credit': 'the source line of this page says ',
			'sdc Licence': 'the structured data gives ',
			'sdc Copyright status': 'the structured data says '
		},
		OWN_WORK = /own work|self-photographed|selbst fotografiert|eigenes werk|travail personnel|trabajo propio|obra pr[oó]pria/i;

	/* ----------------------------------------------------------- reading */

	/**
	 * Text without the wiki and HTML markup it was written in.
	 *
	 * [[User:Plozessor|Stephan van Helden]] is the name Stephan van Helden,
	 * not the markup, and an author line read from the API comes as HTML.
	 *
	 * @param {*} value
	 * @return {string}
	 */
	function plain( value ) {
		return String( value === null || value === undefined ? '' : value )
			.replace( /\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1' )
			.replace( /\{\{[^{}]*\}\}/g, ' ' )
			.replace( /<[^>]*>/g, ' ' )
			.replace( /&nbsp;|&#160;/g, ' ' )
			.replace( /&quot;/g, '"' ).replace( /&#0?39;|&apos;/g, '’' )
			.replace( /&lt;/g, '<' ).replace( /&gt;/g, '>' ).replace( /&amp;/g, '&' )
			.replace( /\s+/g, ' ' ).trim();
	}

	/**
	 * One value of the file's metadata as text.
	 *
	 * The API gives a field written in languages as a list of
	 * {name, value} with a {name: '_type'} entry beside them, and a list of
	 * names as a plain list. Either comes out as one line.
	 *
	 * @param {*} value
	 * @return {string}
	 */
	function flatValue( value ) {
		if ( value === null || value === undefined ) {
			return '';
		}
		if ( Array.isArray( value ) ) {
			var parts = [];
			value.forEach( function ( item ) {
				var text;
				if ( item && typeof item === 'object' ) {
					if ( item.name === '_type' ) {
						return;
					}
					text = flatValue( item.value );
				} else {
					text = item === null || item === undefined ? '' : String( item );
				}
				if ( text && parts.indexOf( text ) === -1 ) {
					parts.push( text );
				}
			} );
			return parts.join( '; ' );
		}
		if ( typeof value === 'object' ) {
			return flatValue( value.value );
		}
		return String( value );
	}

	/**
	 * The fields of the file's own metadata that can speak about rights.
	 *
	 * @param {Object[]} common imageinfo commonmetadata
	 * @return {Object} field name -> text
	 */
	function readEmbedded( common ) {
		var wanted = [ 'Copyright', 'Artist', 'Credit', 'UsageTerms', 'Copyrighted', 'WebStatement' ],
			out = {};
		( common || [] ).forEach( function ( item ) {
			if ( item && wanted.indexOf( item.name ) !== -1 ) {
				out[ item.name ] = flatValue( item.value );
			}
		} );
		return out;
	}

	/**
	 * The licences and copyright statuses of the structured data.
	 *
	 * A deprecated statement is somebody saying that it is wrong, so it is not
	 * read as a claim.
	 *
	 * @param {Object|null} entity
	 * @return {Object} { licences: [Q-ids], statuses: [Q-ids] }
	 */
	function sdcFacts( entity ) {
		var statements = ( entity && ( entity.statements || entity.claims ) ) || {};
		function ids( property ) {
			return ( statements[ property ] || [] ).filter( function ( c ) {
				return c && c.rank !== 'deprecated' && c.mainsnak &&
					c.mainsnak.snaktype === 'value' && c.mainsnak.datavalue &&
					c.mainsnak.datavalue.value && c.mainsnak.datavalue.value.id;
			} ).map( function ( c ) {
				return c.mainsnak.datavalue.value.id;
			} );
		}
		return { licences: ids( 'P275' ), statuses: ids( 'P6216' ) };
	}

	/* --------------------------------------------------------- comparing */

	/**
	 * One key per licence, whatever it is written as.
	 *
	 * The page says "CC BY-SA 4.0", Wikidata says "Creative Commons
	 * Attribution-ShareAlike 4.0 International" and SPDX says "CC-BY-SA-4.0".
	 * A port to a country is the same licence for this purpose, so "3.0 de"
	 * reads as 3.0.
	 *
	 * @param {string} text
	 * @return {string}
	 */
	function licenceKey( text ) {
		var t = String( text || '' ).toLowerCase().replace( /_/g, ' ' ).trim();
		if ( !t ) {
			return '';
		}
		if ( /cc0|publicdomain\/zero|public domain dedication|\bcc[- ]zero\b/.test( t ) ) {
			return 'cc0';
		}
		if ( /\bpdm\b|public domain mark|publicdomain\/mark|cc-pdm/.test( t ) ) {
			return 'pdm';
		}
		if ( /public domain|^pd\b/.test( t ) ) {
			return 'pd';
		}
		if ( /gfdl|free documentation/.test( t ) ) {
			return 'gfdl';
		}
		// The GNU licences and the Free Art License, compared by family:
		// "GPLv2+" on the page, "GNU General Public License, version 2.0 or
		// later" or GPL-2.0-or-later on Wikidata. A CC0 page whose structured
		// data gave the GPL went unseen before, in the tracking category of CC0
		// pages with a different licence in their structured data.
		if ( /\blgpl|lesser general public/.test( t ) ) {
			return 'lgpl';
		}
		if ( /\bagpl|affero/.test( t ) ) {
			return 'agpl';
		}
		if ( /\bgpl|general public licen/.test( t ) ) {
			return 'gpl';
		}
		if ( /free art licen|licence art libre|\bfal\b|\blal\b/.test( t ) ) {
			return 'fal';
		}
		// The Korea Open Government License, by its type.
		if ( /\bkogl\b|korea open government licen/.test( t ) ) {
			var type = /type ?(\d)/.exec( t );
			return 'kogl' + ( type ? '-' + type[ 1 ] : '' );
		}
		// Flickr's "no known copyright restrictions", which the page calls
		// "No restrictions" and Wikidata by its full name.
		if ( /no known copyright restrictions|^no restrictions$/.test( t ) ) {
			return 'nkcr';
		}
		// "OGL 3" on the page, "Open Government Licence v3.0" on Wikidata.
		if ( /\bogl\b|open government licen[cs]e/.test( t ) ) {
			var ogl = /(\d+)(?:\.\d+)?/.exec( t );
			return 'ogl' + ( ogl ? '-' + ogl[ 1 ] : '' );
		}
		if ( /\bcc\b|creative ?commons|creativecommons\.org/.test( t ) ) {
			var parts = [],
				version = /(\d+\.\d+)/.exec( t );
			if ( /\bby\b|attribution/.test( t ) ) {
				parts.push( 'by' );
			}
			if ( /\bnc\b|noncommercial|non-commercial/.test( t ) ) {
				parts.push( 'nc' );
			}
			if ( /\bnd\b|noderiv|no derivatives/.test( t ) ) {
				parts.push( 'nd' );
			}
			if ( /\bsa\b|sharealike|share alike/.test( t ) ) {
				parts.push( 'sa' );
			}
			return 'cc-' + parts.join( '-' ) + ( version ? '-' + version[ 1 ] : '' );
		}
		return t.replace( /[^a-z0-9]+/g, '-' ).replace( /^-+|-+$/g, '' );
	}

	/**
	 * Whether a key is one this compares with confidence.
	 *
	 * A rarer licence is named one way by its template and another by
	 * Wikidata, and two names of one licence must not read as a contradiction:
	 * a sample of 200 files on 15 November 2026 had "OGL 3" against "Open
	 * Government Licence v3.0". So the structured data is compared with the
	 * page only when both sides are licences this knows.
	 */
	function knownKey( key ) {
		return /^(?:cc0|pd|pdm|gfdl|nkcr|ogl(?:-\d+)?|gpl|lgpl|agpl|fal|kogl-\d|cc-[a-z]+(?:-[a-z]+)*-\d+\.\d+)$/.test( key || '' );
	}

	/** 'pd' for a public domain tag, 'cc0' for the waiver, else 'copyrighted'. */
	function licenceKind( key ) {
		if ( key === 'pd' || key === 'pdm' ) {
			return 'pd';
		}
		return key === 'cc0' ? 'cc0' : 'copyrighted';
	}

	/** Default text a device writes by itself, which says nothing. */
	function isPlaceholder( text ) {
		var t = plain( text ).toLowerCase()
			.replace( /copyright|\(c\)|©|all rights reserved|\d{4}/g, ' ' )
			.replace( NOT_LETTERS, ' ' ).trim();
		// "(C) Caplio R2 User": some cameras put their own name before "User".
		return !t || PLACEHOLDER.test( t ) || /\buser$/.test( t );
	}

	/** A licence written into the file, which is a statement, not a claim. */
	function isLicenceStatement( text ) {
		return LICENCE_WORDS.test( plain( text ) );
	}

	/** The agency or stock site a text names, or ''. */
	function agencyIn( text ) {
		var t = plain( text ),
			found = '';
		AGENCIES.some( function ( re ) {
			var m = re.exec( t );
			if ( m ) {
				found = m[ 0 ];
			}
			return !!m;
		} );
		return found;
	}

	function nameWords( text ) {
		return plain( text ).toLowerCase().normalize( 'NFKD' ).replace( COMBINING, '' )
			.replace( /copyright|\(c\)|©|all rights reserved|\bphoto(?:graph)?(?:y)?\b|\bimage\b|\bby\b|\bthe\b|\d+/g, ' ' )
			.split( /[^a-z]+/ ).filter( function ( w ) {
				return w.length >= 3;
			} );
	}

	/** Whether two strings share a run of at least `n` letters. */
	function shareRun( a, b, n ) {
		for ( var i = 0; i + n <= a.length; i++ ) {
			if ( b.indexOf( a.substr( i, n ) ) !== -1 ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Whether two credits can be the same person.
	 *
	 * Generous on purpose, because a user name beside a real name is the
	 * commonest shape there is: "Wilfredor" and "Wilfredo Rodriguez" pass, and
	 * so do "Charles J. Sharp" and "Sharp Photography". A credit with no name in
	 * it at all cannot contradict anything.
	 *
	 * @param {string} a
	 * @param {string} b
	 * @return {boolean}
	 */
	function sameCredit( a, b ) {
		var x = nameWords( a ),
			y = nameWords( b );
		if ( !x.length || !y.length ) {
			return true;
		}
		var cx = x.join( '' ),
			cy = y.join( '' );
		if ( cx.indexOf( cy ) !== -1 || cy.indexOf( cx ) !== -1 ) {
			return true;
		}
		// A word of one inside the other, as Osseman in Dosseman, the way a
		// user name is often made of an initial and a surname, and more
		// loosely six letters in a row, as moorthy in KRISHNAMOORTHY M and
		// Kmoorthy1969, both from samples of 15 November 2026.
		return x.some( function ( w ) {
			return ( w.length >= 4 && y.indexOf( w ) !== -1 ) || ( w.length >= 5 && cy.indexOf( w ) !== -1 );
		} ) || y.some( function ( w ) {
			return w.length >= 5 && cx.indexOf( w ) !== -1;
		} ) || shareRun( cx, cy, 6 );
	}

	/**
	 * Whether a key is an older version of a licence the page gives.
	 *
	 * {{self|GFDL|cc-by-sa-3.0,2.5,2.0,1.0}} marks only CC BY-SA 3.0 as
	 * machine readable, while its structured data rightly lists all four, as on
	 * File:Ioannis Kapodistrias International Airport.JPG. A newer version than
	 * the page gives is still a difference: CC BY-SA 4.0 in the structured data
	 * of a page that gives 2.5.
	 */
	function olderVersionOf( key, keys ) {
		var m = /^(cc-[a-z-]+?)-(\d+\.\d+)$/.exec( key || '' );
		return !!m && keys.some( function ( k ) {
			var n = /^(cc-[a-z-]+?)-(\d+\.\d+)$/.exec( k );
			return !!n && n[ 1 ] === m[ 1 ] && parseFloat( n[ 2 ] ) >= parseFloat( m[ 2 ] );
		} );
	}

	/**
	 * The licence versions a page gives, read off the names of the licence
	 * templates it uses.
	 *
	 * The page itself cannot say: {{self|cc-by-sa-3.0,2.5,2.0,1.0}} marks only
	 * its first version as machine readable. But it transcludes
	 * Template:Cc-by-sa-3.0,2.5,2.0,1.0, whose name says all four. Without
	 * this, olderVersionOf() had to let any older version through, and the
	 * tracking category of CC BY 4.0 pages with a different licence in their
	 * structured data showed what that hid: CC BY 1.0 and CC BY 3.0 in the
	 * structured data of pages that give CC BY 4.0 alone.
	 *
	 * @param {string[]} titles Template titles, as prop=templates gives them
	 * @return {string[]} Keys such as 'cc-by-sa-2.5'
	 */
	function versionsFromTemplates( titles ) {
		var keys = [];
		( titles || [] ).forEach( function ( title ) {
			var m = /^Template:Cc-((?:by|nc|nd|sa)(?:-(?:by|nc|nd|sa))*)-(\d\.\d(?:,\d\.\d)*)(\+)?(?:-[a-z-]+)?$/i
					.exec( String( title || '' ) ),
				versions;
			if ( !m ) {
				return;
			}
			versions = m[ 2 ].split( ',' );
			// "Or later": Template:Cc-by-sa-2.0+ gives 2.0 and every version
			// after it, and the page marks the newest, CC BY-SA 4.0, as its
			// licence. Seen on 15 November 2026 in the files of Auto Zürich
			// 2026, whose structured data rightly gives 4.0.
			if ( m[ 3 ] ) {
				versions = CC_VERSIONS.filter( function ( v ) {
					return parseFloat( v ) >= parseFloat( versions[ 0 ] );
				} );
			}
			versions.forEach( function ( version ) {
				var key = 'cc-' + m[ 1 ].toLowerCase() + '-' + version;
				if ( keys.indexOf( key ) === -1 ) {
					keys.push( key );
				}
			} );
		} );
		return keys;
	}

	/**
	 * Whether the templates of the page are needed to compare its structured
	 * data: only when the structured data gives an older version of a licence
	 * the page gives, which a multi-version template explains and nothing
	 * else does.
	 *
	 * @param {Object} facts As for findConflicts()
	 * @return {boolean}
	 */
	function needsTemplates( facts ) {
		var keys = ( facts.licences || [] ).map( licenceKey );
		return ( facts.sdcLicences || [] ).some( function ( lic ) {
			return !!lic && !!lic.key && keys.indexOf( lic.key ) === -1 && olderVersionOf( lic.key, keys );
		} );
	}

	function listOf( items ) {
		if ( items.length < 2 ) {
			return items.join( '' );
		}
		return items.slice( 0, -1 ).join( ', ' ) + ' and ' + items[ items.length - 1 ];
	}

	/**
	 * Everything on the page that disagrees with its licence.
	 *
	 * Pure, so that what the note will say can be tested on the real cases.
	 *
	 * @param {Object} facts
	 * @param {string[]} facts.licences Licence names read off the page
	 * @param {string} [facts.author] The page's author line, as text
	 * @param {string} [facts.credit] The page's credit or source line
	 * @param {string} [facts.uploader]
	 * @param {Object} [facts.embedded] See readEmbedded()
	 * @param {Object[]} [facts.sdcLicences] { key, label } each
	 * @param {string[]} [facts.sdcStatuses] Q-ids of P6216
	 * @param {boolean} [facts.reproduction] A faithful reproduction of a two
	 *  dimensional work, by its PD-Art or PD-scan category
	 * @param {boolean} [facts.uploaderTrusted] The uploader has the autopatrol
	 *  right
	 * @param {string[]} [facts.pageVersions] Every licence version the page's
	 *  templates give, see versionsFromTemplates(); without it an older
	 *  version in the structured data is let through
	 * @param {boolean} [facts.exifDisowned] The page carries {{Wrong Exif}}
	 * @return {Object[]} { source: 'file'|'page'|'sdc', field, text, note }
	 */
	function findConflicts( facts ) {
		var out = [],
			names = [],
			keys = [],
			kinds = [];
		( facts.licences || [] ).forEach( function ( name ) {
			var label = String( name || '' ).trim(),
				key = licenceKey( label );
			if ( key && keys.indexOf( key ) === -1 ) {
				keys.push( key );
				names.push( label );
				if ( kinds.indexOf( licenceKind( key ) ) === -1 ) {
					kinds.push( licenceKind( key ) );
				}
			}
		} );
		var pdOnly = kinds.length > 0 && kinds.every( function ( k ) {
				return k === 'pd';
			} ),
			// What CommonsMetadata says of a page without proper fields is not
			// an author or a source.
			author = /^no machine-readable/i.test( plain( facts.author ) ) ? '' : plain( facts.author ),
			credit = /^no machine-readable/i.test( plain( facts.credit ) ) ? '' : plain( facts.credit ),
			ownWork = OWN_WORK.test( credit ),
			// A faithful reproduction of a public domain painting carries the
			// museum's or the photographer's notice in its metadata, and
			// Commons does not recognise that claim. Measured on a sample of
			// 200 files on 15 November 2026: the Art UK imports all say
			// "Copyright information and licence terms for this image can be
			// found on the Art UK website".
			reproduction = !!facts.reproduction,
			embedded = facts.embedded || {},
			// Each note is said once, before the lines it explains, so it is
			// written as the start of a sentence they finish.
			allPd = 'Every licence on this page is public domain, but',
			agencyNote = AGENCY_NOTE;

		function add( source, field, text, note ) {
			var same = out.some( function ( f ) {
				return f.source === source && f.field === field && f.text === text;
			} );
			if ( !same ) {
				out.push( { source: source, field: field, text: text, note: note } );
			}
		}

		// What the file says about itself, unless somebody has already said on
		// the page, with {{Wrong Exif}}, that it is wrong.
		[ 'Copyright', 'UsageTerms', 'Artist', 'Credit' ].forEach( function ( field ) {
			var text = plain( embedded[ field ] );
			if ( facts.exifDisowned || !text || isPlaceholder( text ) || isLicenceStatement( text ) ) {
				return;
			}
			var agency = agencyIn( text );
			if ( pdOnly && reproduction ) {
				return;
			}
			if ( pdOnly ) {
				// A photographer's name on a public domain page is the normal
				// case, a government photographer's say, and the copyright line
				// of a camera often holds nothing but that name: checking the
				// subcategories of Category:21st-century male diplomats of the
				// United States on 15 November 2026, 371 of 532 marks were
				// "FREDDIE EVERETT", a State Department photographer, and 23
				// "DEPARTMENT OF STATE". So a copyright line counts when it
				// claims something, and the courtesy text of a government is
				// not a claim.
				if ( !agency && GOV_TERMS.test( text ) ) {
					return;
				}
				if ( agency || RESERVED.test( text ) || field === 'UsageTerms' ||
					( field === 'Copyright' && CLAIM.test( text ) ) ) {
					add( 'file', field, text, agency ? agencyNote : allPd );
				}
				return;
			}
			if ( agency ) {
				add( 'file', field, text, agencyNote );
				return;
			}
			// An uploader with the autopatrol right writing a name of their own
			// into their files is the normal case: in the same sample,
			// "Dominicus Johannes Bergsma" in the files of Famberhorst.
			if ( ownWork && field !== 'UsageTerms' && author && !facts.uploaderTrusted &&
				!sameCredit( text, author ) && !sameCredit( text, facts.uploader ) ) {
				add( 'file', field, text, 'This page says own work by ' + author + ', but' );
			}
		} );
		// The mark alone is often what a photographer's software sets with a
		// bare name, as in the same check; it counts beside a line that claims.
		if ( pdOnly && !reproduction && !facts.exifDisowned &&
			/^\s*true\s*$/i.test( String( embedded.Copyrighted || '' ) ) &&
			out.some( function ( f ) {
				return f.source === 'file';
			} ) ) {
			add( 'file', 'Copyrighted', 'True', allPd );
		}

		// The page's own author and credit lines.
		[ [ 'Author', author ], [ 'Credit', credit ] ].forEach( function ( pair ) {
			var text = pair[ 1 ];
			if ( !text ) {
				return;
			}
			// "This tag does not indicate the copyright status of the attached
			// work. A normal copyright tag is still required.", which the US
			// military templates put in the source line, is not a claim either:
			// 89 of the marks of the same check.
			var agency = agencyIn( text ),
				claim = CLAIM.test( text.replace( NOT_A_CLAIM, ' ' ) ) &&
					!isLicenceStatement( text );
			if ( agency ) {
				add( 'page', pair[ 0 ], text, agencyNote );
			} else if ( pdOnly && claim ) {
				add( 'page', pair[ 0 ], text, allPd );
			}
		} );

		// The structured data. A licence it gives that no licence on the page
		// gives, and a status that contradicts every licence there.
		if ( keys.length ) {
			// On a page with public domain tags only, "this page gives public
			// domain" says less than the note the other lines already carry.
			var pageGives = pdOnly ? allPd : 'This page gives ' + listOf( names ) + ', but';
			var shownSdc = [];
			( facts.sdcLicences || [] ).forEach( function ( lic ) {
				var key = lic && lic.key,
					onPage = keys.indexOf( key ) !== -1 ||
						( key === 'pdm' && keys.indexOf( 'pd' ) !== -1 ) ||
						( key === 'pd' && keys.indexOf( 'pdm' ) !== -1 ) ||
						( facts.pageVersions ? facts.pageVersions.indexOf( key ) !== -1 :
							olderVersionOf( key, keys ) );
				// One line per licence: File:Acre - Akko Tower.jpg names the GPL
				// twice in its structured data, by two items.
				if ( key && !onPage && knownKey( key ) && keys.every( knownKey ) &&
					shownSdc.indexOf( key ) === -1 ) {
					shownSdc.push( key );
					add( 'sdc', 'Licence', lic.label || key, pageGives );
				}
			} );
			var statuses = ( facts.sdcStatuses || [] ).map( function ( q ) {
				return SDC_STATUS[ q ] || '';
			} );
			// Somebody's own work released into the public domain is
			// copyrighted and waived, so "copyrighted" is only half wrong there.
			if ( statuses.indexOf( 'copyrighted' ) !== -1 && pdOnly && !ownWork ) {
				add( 'sdc', 'Copyright status', 'copyrighted', allPd );
			}
			if ( statuses.indexOf( 'pd' ) !== -1 && statuses.indexOf( 'copyrighted' ) === -1 &&
				statuses.indexOf( 'dedicated' ) === -1 && kinds.indexOf( 'pd' ) === -1 &&
				kinds.indexOf( 'cc0' ) === -1 ) {
				add( 'sdc', 'Copyright status', 'public domain', pageGives );
			}
		}
		return out;
	}

	/**
	 * What to look at next for the lines of one group. The note decides
	 * nothing, so it points at where the answer is rather than at a fix: the
	 * source for a claim, VRT for an agency or for somebody else's name on own
	 * work, and the page history for the structured data, which usually
	 * repeats the licence templates and so differs from them when one of the
	 * two was changed later. Asked for on 2026-11-15: the note said what was
	 * wrong and not what to do about it.
	 *
	 * @param {Object[]} items The findings of one group
	 * @return {string[]} 'agency', 'own', 'claim' or 'sdc', each once, in the
	 *  order of their lines
	 */
	function nextSteps( items ) {
		var steps = [];
		( items || [] ).forEach( function ( f ) {
			var step = f.note === AGENCY_NOTE ? 'agency' :
				/^This page says own work by /.test( f.note ) ? 'own' :
					f.source === 'sdc' ? 'sdc' : 'claim';
			if ( steps.indexOf( step ) === -1 ) {
				steps.push( step );
			}
		} );
		return steps;
	}

	/**
	 * A licence key as a short name: 'cc-by-sa-4.0' is CC BY-SA 4.0. Read
	 * back by licenceKey() as the same key.
	 *
	 * @param {string} key
	 * @return {string}
	 */
	function labelOf( key ) {
		var cc = /^cc-([a-z-]+)-(\d+\.\d+)$/.exec( key || '' ),
			names = {
				cc0: 'CC0', pd: 'Public domain', pdm: 'PDM', gfdl: 'GFDL', nkcr: 'No restrictions',
				gpl: 'GPL', lgpl: 'LGPL', agpl: 'AGPL', fal: 'FAL', ogl: 'OGL'
			};
		if ( cc ) {
			return 'CC ' + cc[ 1 ].toUpperCase() + ' ' + cc[ 2 ];
		}
		return names[ key ] || String( key || '' ).replace( /^ogl-(\d+)$/, 'OGL $1' )
			.replace( /^kogl-(\d)$/, 'KOGL Type $1' );
	}

	/**
	 * The licences a page gives, read off the names of its templates, for a
	 * page that is not open: a category page shows many files and none of
	 * their licence boxes. Only licences this compares with confidence are
	 * kept, and the helpers of the licence templates are left out.
	 *
	 * @param {string[]} titles Template titles, as prop=templates gives them
	 * @return {string[]} Short names such as 'CC BY-SA 4.0'
	 */
	function licencesFromTemplates( titles ) {
		var keys = [];
		( titles || [] ).forEach( function ( title ) {
			var name = String( title || '' ).replace( /^Template:/, '' ),
				key;
			// The helpers of the licence templates, and their subpages, such
			// as Template:Cc-by-sa-1.0+/en, say nothing alone.
			if ( /\/|layout|tag$|migration|review|^self$/i.test( name ) ) {
				return;
			}
			key = licenceKey( name );
			if ( knownKey( key ) && keys.indexOf( key ) === -1 ) {
				keys.push( key );
			}
		} );
		versionsFromTemplates( titles ).forEach( function ( key ) {
			if ( keys.indexOf( key ) === -1 ) {
				keys.push( key );
			}
		} );
		return keys.map( labelOf );
	}

	/**
	 * What the templates of a page say, for findConflicts(), when the page is
	 * not the one open: its licences and their versions, whether it is a
	 * faithful reproduction (PD-Art, PD-scan) and whether it carries
	 * {{Wrong Exif}}.
	 *
	 * @param {string[]} titles
	 * @return {Object}
	 */
	function templateFacts( titles ) {
		var t = titles || [];
		return {
			licences: licencesFromTemplates( t ),
			pageVersions: versionsFromTemplates( t ),
			reproduction: t.some( function ( x ) {
				return /^Template:(?:PD-Art|PD-scan|Licensed-PD-Art)(?:$|[-\s(|])/i.test( x );
			} ),
			exifDisowned: t.indexOf( 'Template:Wrong Exif' ) !== -1
		};
	}

	/**
	 * What one imageinfo answer says, for findConflicts(): what the file says
	 * about itself, and the page's author and source lines. Only what the
	 * page says counts as the page: CommonsMetadata gives the same fields
	 * from the file when the page says nothing.
	 *
	 * @param {Object} info One imageinfo entry
	 * @return {Object}
	 */
	function infoFacts( info ) {
		var ext = ( info && info.extmetadata ) || {};
		function fromPage( name ) {
			var v = ext[ name ];
			return v && v.source === 'commons-desc-page' ? v.value : '';
		}
		return {
			embedded: readEmbedded( info && info.commonmetadata ),
			author: fromPage( 'Artist' ),
			credit: fromPage( 'Credit' ),
			uploader: ( info && info.user ) || ''
		};
	}

	/**
	 * One finding as a line of plain text, for the tooltip of a thumbnail.
	 *
	 * @param {Object} f
	 * @return {string}
	 */
	function lineText( f ) {
		if ( f.source === 'file' && f.field === 'Copyrighted' ) {
			return 'the file marks itself as copyrighted';
		}
		return ( SAYS[ f.source + ' ' + f.field ] || ( f.field + ': ' ) ) + '“' + f.text + '”';
	}

	/**
	 * All the findings of a file as one text, a group after another.
	 *
	 * @param {Object[]} findings
	 * @return {string}
	 */
	function findingsText( findings ) {
		var groups = [];
		findings.forEach( function ( f ) {
			var g = groups.filter( function ( x ) {
				return x.note === f.note;
			} )[ 0 ];
			if ( !g ) {
				g = { note: f.note, lines: [] };
				groups.push( g );
			}
			g.lines.push( lineText( f ) );
		} );
		return groups.map( function ( g ) {
			return g.note + ': ' + g.lines.join( '; ' ) + '.';
		} ).join( ' ' );
	}

	/**
	 * The files of a category and, down to `depth` levels, of its
	 * subcategories, each once and with the category it was found in, at most
	 * `cap` of them. A category met again, as Commons trees loop, is not read
	 * twice.
	 *
	 * Asked for on 2026-11-15: the check of a category should go down into its
	 * subcategories. The cap keeps a tree of thousands of files from turning
	 * into hundreds of requests.
	 *
	 * @param {string} root
	 * @param {number} depth 0 for the category alone
	 * @param {number} cap
	 * @param {Function} members Called with a category and how many files
	 *  there is still room for; returns a promise of { files, subcats }
	 * @return {Object} A promise, of the kind members gives, of { files:
	 *  [ { title, category } ], categories, capped, deeper }
	 */
	function walkCategories( root, depth, cap, members ) {
		var files = [],
			seenFiles = {},
			seenCats = {},
			read = 0;
		seenCats[ root ] = true;
		function level( queue, d ) {
			var below = [];
			function one( i ) {
				if ( i >= queue.length || files.length >= cap ) {
					if ( d < depth && below.length && files.length < cap ) {
						return level( below, d + 1 );
					}
					return { files: files, categories: read, capped: files.length >= cap,
						deeper: below.length > 0 };
				}
				return members( queue[ i ], cap - files.length ).then( function ( m ) {
					read++;
					( m.files || [] ).forEach( function ( title ) {
						if ( !seenFiles[ title ] && files.length < cap ) {
							seenFiles[ title ] = true;
							files.push( { title: title, category: queue[ i ] } );
						}
					} );
					( m.subcats || [] ).forEach( function ( cat ) {
						if ( !seenCats[ cat ] ) {
							seenCats[ cat ] = true;
							below.push( cat );
						}
					} );
					return one( i + 1 );
				} );
			}
			return one( 0 );
		}
		return level( [ root ], 0 );
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			nextSteps: nextSteps,
			versionsFromTemplates: versionsFromTemplates,
			labelOf: labelOf,
			licencesFromTemplates: licencesFromTemplates,
			templateFacts: templateFacts,
			infoFacts: infoFacts,
			lineText: lineText,
			findingsText: findingsText,
			walkCategories: walkCategories,
			needsTemplates: needsTemplates,
			plain: plain,
			flatValue: flatValue,
			readEmbedded: readEmbedded,
			sdcFacts: sdcFacts,
			licenceKey: licenceKey,
			licenceKind: licenceKind,
			knownKey: knownKey,
			isPlaceholder: isPlaceholder,
			isLicenceStatement: isLicenceStatement,
			agencyIn: agencyIn,
			sameCredit: sameCredit,
			findConflicts: findConflicts,
			SDC_LICENCES: SDC_LICENCES,
			SDC_STATUS: SDC_STATUS
		};
		return;
	}

	if ( typeof mw === 'undefined' ) {
		return;
	}

	/* ------------------------------------------------------------- page */

	/** The licences the page gives, read off their templates' own marks. */
	function pageLicences( root ) {
		var out = [];
		$( root ).find( '.licensetpl' ).each( function () {
			var name = $( this ).find( '.licensetpl_short' ).first().text().trim() ||
				$( this ).find( '.licensetpl_link' ).first().text().trim();
			if ( name && out.indexOf( name ) === -1 ) {
				out.push( name );
			}
		} );
		return out;
	}

	/**
	 * The licences of the structured data, with a key each.
	 *
	 * The common ones are in SDC_LICENCES. Any other is asked of Wikidata,
	 * which names it in SPDX when it can; if Wikidata does not answer, that
	 * licence is left out rather than guessed.
	 */
	function resolveLicences( qids ) {
		return licenceMap( qids ).then( function ( map ) {
			return qids.map( function ( q ) {
				return map[ q ];
			} ).filter( Boolean );
		} );
	}

	/**
	 * The same, as a map from Q-id to licence, for the files of a category
	 * page, whose unknown licences are asked of Wikidata together, fifty at a
	 * time.
	 *
	 * @param {string[]} qids
	 * @return {jQuery.Promise} Resolves to { Q-id: { key, label } }
	 */
	function licenceMap( qids ) {
		var map = {},
			unknown = [],
			asks = [];
		qids.forEach( function ( q ) {
			if ( SDC_LICENCES[ q ] ) {
				map[ q ] = SDC_LICENCES[ q ];
			} else if ( unknown.indexOf( q ) === -1 ) {
				unknown.push( q );
			}
		} );
		if ( !unknown.length ) {
			return $.Deferred().resolve( map ).promise();
		}
		for ( var i = 0; i < unknown.length; i += 50 ) {
			asks.push( unknown.slice( i, i + 50 ) );
		}
		return mw.loader.using( 'mediawiki.ForeignApi' ).then( function () {
			var wikidata = new mw.ForeignApi( 'https://www.wikidata.org/w/api.php', { anonymous: true } );
			return $.when.apply( $, asks.map( function ( ids ) {
				return wikidata.get( {
					action: 'wbgetentities', ids: ids.join( '|' ), props: 'labels|claims',
					languages: 'en', formatversion: 2
				}, WAIT ).then( function ( data ) {
					ids.forEach( function ( q ) {
						var e = ( data && data.entities && data.entities[ q ] ) || {},
							label = e.labels && e.labels.en && e.labels.en.value,
							spdx = ( ( e.claims || e.statements || {} ).P2479 || [] ).map( function ( c ) {
								return c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
							} ).filter( Boolean )[ 0 ];
						if ( label || spdx ) {
							map[ q ] = { key: licenceKey( spdx || label ), label: label || spdx };
						}
					} );
				}, function () {
					return null;
				} );
			} ) );
		} ).then( function () {
			return map;
		}, function () {
			return map;
		} );
	}

	/** Where the note goes: under the heading of the licence, whatever language it is in. */
	function placeNote( $note ) {
		var root = document.querySelector( '#mw-imagepage-content .mw-parser-output' ) ||
				document.getElementById( 'mw-imagepage-content' ),
			licence = root && root.querySelector( '.licensetpl' ),
			top = licence;
		if ( !root ) {
			return false;
		}
		if ( !licence ) {
			$( root ).prepend( $note );
			return true;
		}
		while ( top.parentNode && top.parentNode !== root ) {
			top = top.parentNode;
		}
		for ( var prev = top.previousElementSibling; prev; prev = prev.previousElementSibling ) {
			if ( /^H[1-6]$/.test( prev.tagName ) || ( prev.classList && prev.classList.contains( 'mw-heading' ) ) ) {
				$( prev ).after( $note );
				return true;
			}
		}
		$( top ).before( $note );
		return true;
	}

	/**
	 * One line of the note, as a sentence that finishes its group's note.
	 *
	 * @param {Object} f A finding
	 * @return {jQuery}
	 */
	function sentence( f ) {
		var lead = SAYS[ f.source + ' ' + f.field ];
		if ( f.source === 'file' && f.field === 'Copyrighted' ) {
			return $( '<li>' ).text( 'the file marks itself as copyrighted' );
		}
		return $( '<li>' ).append( document.createTextNode( lead || ( f.field + ': ' ) ),
			$( '<q>' ).text( f.text ) );
	}

	function link( title, text, query ) {
		return $( '<a>' ).attr( 'href', mw.util.getUrl( title, query ) ).text( text );
	}

	/**
	 * A button for a reader who is logged in, a plain link to the page that
	 * explains the action otherwise, or when the gadget cannot be loaded.
	 *
	 * @param {string} text
	 * @param {string} fallback
	 * @param {Function} run Called with AjaxQuickDelete
	 * @return {jQuery}
	 */
	function action( text, fallback, run ) {
		if ( !mw.config.get( 'wgUserName' ) ) {
			return link( fallback, text );
		}
		return $( '<a>' ).attr( { href: mw.util.getUrl( fallback ), role: 'button' } )
			.addClass( 'lcc-action' ).text( text ).on( 'click', function ( e ) {
				e.preventDefault();
				mw.loader.using( 'ext.gadget.AjaxQuickDelete' ).then( function () {
					run( window.AjaxQuickDelete );
				}, function () {
					location.href = mw.util.getUrl( fallback );
				} );
			} );
	}

	/** QuickDelete's deletion request for a page, which asks for the reason. */
	function nominateButton( page ) {
		return action( 'Nominate for deletion', 'Commons:Deletion requests', function ( aqd ) {
			aqd.nominateForDeletion( page );
		} );
	}

	/**
	 * The arguments of the "No permission" link of QuickDelete, for a page,
	 * with the reason added and the confirmation asked for.
	 */
	function noPermissionButton( page, why ) {
		return action( 'Tag as missing permission', 'Template:No permission since', function ( aqd ) {
			aqd.insertTagOnPage( '{{subst:npd}}', 'Missing permission: ' + why,
				'{{subst:image permission|1=%FILE%}}',
				'Please send permission for %FILE% to [[COM:VRT|VRT]]', '', page, true );
		} );
	}

	var WHY = {
		agency: 'a picture agency is named',
		own: 'the file names somebody else as its author'
	};

	/**
	 * The line under a group that says what to check, and the action that fits
	 * when the answer is no.
	 *
	 * Asked for on 2026-11-15: a suggested tag should come with a one-click
	 * action. The action is Commons' own: AjaxQuickDelete, a default gadget,
	 * opens its dialog, asks for the reason or for confirmation, tags the file
	 * and tells the uploader, which a tag added by hand forgets. This script
	 * still writes nothing itself. {{Wrong Exif}} is not offered: its
	 * documentation keeps it for metadata written by a maker's software or
	 * hardware, which this already leaves out as default text.
	 *
	 * @param {string[]} steps See nextSteps()
	 * @return {jQuery}
	 */
	function stepLine( steps ) {
		var page = mw.config.get( 'wgPageName' ),
			$p = $( '<p>' ).addClass( 'lcc-next' ).append( $( '<i>' ).text( 'What to check: ' ) ),
			parts = {
				claim: [ 'the source given on this page. If it does not support the licence: ', nominateButton( page ),
					', which asks for the reason and lets others look at it.' ],
				agency: [ 'whether the picture comes from the agency. If it does, it can only stay with ' +
					'permission from the agency, sent to ', link( 'Commons:Volunteer Response Team', 'VRT' ),
					': ', noPermissionButton( page, WHY.agency ), ' gives the uploader seven days for it.' ],
				own: [ 'whether the uploader is that person. If not: ', noPermissionButton( page, WHY.own ),
					', which gives the uploader seven days to send the permission of that person to ',
					link( 'Commons:Volunteer Response Team', 'VRT' ), '.' ],
				sdc: [ 'the ', link( page, 'history', { action: 'history' } ),
					' of this page. The structured data usually repeats the licence templates, so the side ' +
					'changed later is the one to look at.' ]
			};
		steps.forEach( function ( step, i ) {
			if ( i ) {
				$p.append( document.createTextNode( ' Also ' ) );
			}
			parts[ step ].forEach( function ( part ) {
				$p.append( typeof part === 'string' ? document.createTextNode( part ) : part );
			} );
		} );
		return $p;
	}

	/**
	 * The same action under a thumbnail of a category page, for that file,
	 * with what to check first in its tooltip, since the file page is not
	 * open. Asked for on 2026-11-15: the action should be offered right
	 * there, beside the mark.
	 *
	 * @param {string} step See nextSteps()
	 * @param {string} page The file
	 * @return {jQuery}
	 */
	function stepButton( step, page ) {
		if ( step === 'claim' ) {
			return nominateButton( page ).attr( 'title', 'Check first the source given on its page: ' +
				'this is for a source that does not support the licence. It asks for the reason.' );
		}
		if ( step === 'agency' || step === 'own' ) {
			return noPermissionButton( page, WHY[ step ] ).attr( 'title', step === 'agency' ?
				'For a picture that comes from the agency without its permission. It asks for a ' +
					'confirmation and gives the uploader seven days to send the permission to VRT.' :
				'For an uploader who is not the person the file names. It asks for a confirmation and ' +
					'gives the uploader seven days to send the permission of that person to VRT.' );
		}
		return link( page, 'History', { action: 'history' } ).attr( 'title', 'The structured data ' +
			'usually repeats the licence templates, so the side changed later is the one to look at.' );
	}

	function draw( findings ) {
		var groups = [],
			$body = $( '<div>' );
		mw.util.addCSS(
			'.lcc-note{margin:.5em 0 1em;padding:.6em .9em;border:1px solid ' +
				'var(--border-color-warning,#fc3);border-left-width:4px;border-radius:2px;' +
				'background:var(--background-color-warning-subtle,#fef6e7);font-size:.92em}' +
			'.lcc-note p{margin:.4em 0 0}' +
			// A class, because Commons pulls a list that follows a paragraph up by
			// half a line with a rule that outweighs a plain .lcc-note ul.
			'.lcc-note .lcc-lines{margin:.2em 0 .2em 1.4em}' +
			'.lcc-note li{margin:0 0 .15em}' +
			'.lcc-note .lcc-next{margin:.15em 0 0}' +
			'.lcc-note .lcc-action{font-weight:bold;white-space:nowrap}' +
			'.lcc-foot{margin-top:.4em;color:var(--color-subtle,#54595d);font-size:.92em}'
		);
		// The lines in the order found, under their notes in the order first met.
		findings.forEach( function ( f ) {
			var group = groups.filter( function ( g ) {
				return g.note === f.note;
			} )[ 0 ];
			if ( !group ) {
				group = { note: f.note, items: [] };
				groups.push( group );
			}
			group.items.push( f );
		} );
		groups.forEach( function ( g ) {
			var $list = $( '<ul>' ).addClass( 'lcc-lines' );
			g.items.forEach( function ( f ) {
				$list.append( sentence( f ) );
			} );
			$body.append( $( '<p>' ).text( g.note + ':' ), $list, stepLine( nextSteps( g.items ) ) );
		} );
		// noprint: a note for checking, not part of the page someone prints.
		var $note = $( '<div>' ).addClass( 'lcc-note noprint' ).attr( 'role', 'note' ).append(
			$( '<b>' ).text( 'What this page says against its licence' ),
			$body,
			$( '<div>' ).addClass( 'lcc-foot' ).append(
				document.createTextNode( 'Shown for checking, not as a verdict: each of these can ' +
					'have an innocent explanation. ' ),
				$( '<a>' ).attr( 'href', mw.util.getUrl( DOC ) ).text( 'About this note' )
			)
		);
		placeNote( $note );
	}

	function run() {
		var api = new mw.Api(),
			root = document.getElementById( 'mw-imagepage-content' ),
			licences = pageLicences( root ),
			entity = mw.config.get( 'wbEntity' ),
			entityId = mw.config.get( 'wbEntityId' ) || ( 'M' + mw.config.get( 'wgArticleId' ) );
		if ( typeof entity === 'string' ) {
			try {
				entity = JSON.parse( entity );
			} catch ( e ) {
				entity = null;
			}
		}
		// The structured data comes with the page; asked for only where it
		// did not.
		var gotEntity = entity ? $.Deferred().resolve( entity ).promise() :
			api.get( { action: 'wbgetentities', ids: entityId, formatversion: 2 } ).then( function ( d ) {
				return ( d && d.entities && d.entities[ entityId ] ) || null;
			}, function () {
				return $.Deferred().resolve( null ).promise();
			} );
		var facts = { licences: licences };
		gotEntity.then( function ( ent ) {
			var sdc = sdcFacts( ent );
			facts.sdcStatuses = sdc.statuses;
			return resolveLicences( sdc.licences );
		} ).then( function ( sdcLicences ) {
			facts.sdcLicences = sdcLicences;
			return api.get( {
				action: 'query', titles: mw.config.get( 'wgPageName' ), prop: 'imageinfo',
				iiprop: 'extmetadata|commonmetadata|user', iimetadataversion: 'latest',
				iiextmetadatalanguage: 'en', iiextmetadatafilter: 'Artist|Credit', formatversion: 2
			} );
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {};
			$.extend( facts, infoFacts( ( page.imageinfo || [] )[ 0 ] ) );
			facts.reproduction = ( mw.config.get( 'wgCategories' ) || [] ).some( function ( c ) {
				return /^PD-(?:Art|scan)\b|digital representation of 2D work/.test( c );
			} );
			// The category {{Wrong Exif}} puts the page in.
			facts.exifDisowned = ( mw.config.get( 'wgCategories' ) || [] )
				.indexOf( 'Incorrect EXIF copyright' ) !== -1;
			if ( !needsTemplates( facts ) ) {
				return null;
			}
			// Which versions a multi-version licence template gives, asked only
			// when an older version in the structured data makes it matter. When
			// the answer does not come, the older version is let through.
			return api.get( {
				action: 'query', titles: mw.config.get( 'wgPageName' ), prop: 'templates',
				tlnamespace: 10, tllimit: 'max', formatversion: 2
			} ).then( function ( d ) {
				var p = ( ( d.query || {} ).pages || [] )[ 0 ] || {};
				facts.pageVersions = versionsFromTemplates( ( p.templates || [] ).map( function ( t ) {
					return t.title;
				} ) );
			}, function () {
				return null;
			} );
		} ).then( function () {
			var findings = findConflicts( facts ),
				ownWorkLines = findings.some( function ( f ) {
					return /^This page says own work by /.test( f.note );
				} );
			if ( !ownWorkLines || !facts.uploader ) {
				return findings;
			}
			// Asked only when it would change the note.
			return api.get( {
				action: 'query', list: 'users', ususers: facts.uploader, usprop: 'rights',
				formatversion: 2
			} ).then( function ( d ) {
				var u = ( ( d.query || {} ).users || [] )[ 0 ] || {};
				facts.uploaderTrusted = ( u.rights || [] ).indexOf( 'autopatrol' ) !== -1;
				return findConflicts( facts );
			}, function () {
				return findings;
			} );
		} ).then( function ( findings ) {
			if ( findings && findings.length ) {
				draw( findings );
			}
		} );
	}

	/* --------------------------------------------------------- category */

	/** The thumbnail of each file read, for the list of a category check. */
	function thumbsOf( pages ) {
		var thumbs = {};
		Object.keys( pages ).forEach( function ( t ) {
			if ( pages[ t ].info && pages[ t ].info.thumburl ) {
				thumbs[ t ] = pages[ t ].info.thumburl;
			}
		} );
		return thumbs;
	}

	/**
	 * Everything findConflicts() needs for the files of a category page, read
	 * fifty at a time: their metadata and templates, their structured data,
	 * the licences that names, and the rights of the uploaders that the own
	 * work check asks about.
	 *
	 * @param {string[]} titles
	 * @param {Function} [progress] Called with how many files have been read
	 * @return {jQuery.Promise} Resolves to { findings: { title: findings },
	 *  thumbs: { title: url } }
	 */
	function checkFiles( titles, progress ) {
		var api = new mw.Api(),
			pages = {},
			chunks = [],
			chain = $.Deferred().resolve().promise(),
			read = 0,
			i;
		for ( i = 0; i < titles.length; i += 50 ) {
			chunks.push( titles.slice( i, i + 50 ) );
		}
		function each( list, ask ) {
			var done = $.Deferred().resolve().promise();
			list.forEach( function ( item ) {
				done = done.then( function () {
					return ask( item );
				} );
			} );
			return done;
		}
		function askPages( chunk ) {
			var params = {
				action: 'query', titles: chunk.join( '|' ), prop: 'imageinfo|templates',
				iiprop: 'extmetadata|commonmetadata|user|url', iiurlwidth: 120, iimetadataversion: 'latest',
				iiextmetadatalanguage: 'en', iiextmetadatafilter: 'Artist|Credit',
				tlnamespace: 10, tllimit: 'max', formatversion: 2
			};
			function next( cont ) {
				return api.get( $.extend( {}, params, cont ), WAIT ).then( function ( d ) {
					( ( d.query || {} ).pages || [] ).forEach( function ( p ) {
						var page = pages[ p.title ] || ( pages[ p.title ] = { pageid: p.pageid, templates: [] } );
						if ( p.imageinfo && p.imageinfo[ 0 ] ) {
							page.info = p.imageinfo[ 0 ];
						}
						( p.templates || [] ).forEach( function ( t ) {
							page.templates.push( t.title );
						} );
					} );
					return d.continue ? next( d.continue ) : null;
				} );
			}
			return next( {} ).then( function () {
				read += chunk.length;
				if ( progress ) {
					progress( read );
				}
			} );
		}
		chain = each( chunks, askPages );
		return chain.then( function () {
			var ids = Object.keys( pages ).filter( function ( t ) {
					return pages[ t ].pageid;
				} ).map( function ( t ) {
					return 'M' + pages[ t ].pageid;
				} ),
				idChunks = [],
				entities = {};
			for ( i = 0; i < ids.length; i += 50 ) {
				idChunks.push( ids.slice( i, i + 50 ) );
			}
			return each( idChunks, function ( chunk ) {
				return api.get( { action: 'wbgetentities', ids: chunk.join( '|' ), props: 'claims', formatversion: 2 }, WAIT )
					.then( function ( d ) {
						$.extend( entities, ( d && d.entities ) || {} );
					} );
			} ).then( function () {
				return entities;
			} );
		} ).then( function ( entities ) {
			var qids = [];
			Object.keys( pages ).forEach( function ( t ) {
				var page = pages[ t ],
					sdc = sdcFacts( entities[ 'M' + page.pageid ] );
				page.sdc = sdc;
				sdc.licences.forEach( function ( q ) {
					if ( qids.indexOf( q ) === -1 ) {
						qids.push( q );
					}
				} );
			} );
			return licenceMap( qids );
		} ).then( function ( map ) {
			var found = {},
				facts = {},
				askUsers = [];
			Object.keys( pages ).forEach( function ( t ) {
				var page = pages[ t ];
				if ( !page.info ) {
					return;
				}
				facts[ t ] = $.extend( templateFacts( page.templates ), infoFacts( page.info ), {
					sdcStatuses: page.sdc.statuses,
					sdcLicences: page.sdc.licences.map( function ( q ) {
						return map[ q ];
					} ).filter( Boolean )
				} );
				found[ t ] = findConflicts( facts[ t ] );
				if ( found[ t ].some( function ( f ) {
					return /^This page says own work by /.test( f.note );
				} ) && facts[ t ].uploader && askUsers.indexOf( facts[ t ].uploader ) === -1 ) {
					askUsers.push( facts[ t ].uploader );
				}
			} );
			if ( !askUsers.length ) {
				return { findings: found, thumbs: thumbsOf( pages ) };
			}
			// The rights of the uploaders, only for the own work lines.
			var trusted = {},
				userChunks = [];
			for ( i = 0; i < askUsers.length; i += 50 ) {
				userChunks.push( askUsers.slice( i, i + 50 ) );
			}
			return each( userChunks, function ( chunk ) {
				return api.get( { action: 'query', list: 'users', ususers: chunk.join( '|' ), usprop: 'rights', formatversion: 2 }, WAIT )
					.then( function ( d ) {
						( ( d.query || {} ).users || [] ).forEach( function ( u ) {
							trusted[ u.name ] = ( u.rights || [] ).indexOf( 'autopatrol' ) !== -1;
						} );
					} );
			} ).then( function () {
				Object.keys( facts ).forEach( function ( t ) {
					if ( trusted[ facts[ t ].uploader ] ) {
						facts[ t ].uploaderTrusted = true;
						found[ t ] = findConflicts( facts[ t ] );
					}
				} );
				return { findings: found, thumbs: thumbsOf( pages ) };
			} );
		} );
	}

	/**
	 * On a category page, a check of the licences of its files, started by a
	 * badge by the title, by the Tools menu or by a line above the files.
	 *
	 * Asked for on 2026-11-15, one thing after another: that the note be seen
	 * from a category; that it say where it was asked and not only far down
	 * on one thumbnail; that it go down into the subcategories; and that what
	 * it finds be a list rather than marks scattered over two hundred
	 * thumbnails. So it reads every file of the category, not only the ones
	 * the page shows, lists the ones it marks with their reasons and their
	 * action, marks them on this page too, and then offers to go one or two
	 * levels down, up to a thousand files. It runs only when pressed, since
	 * two hundred files take about twenty requests.
	 */
	function startCategory() {
		var $media = $( '#mw-category-media' ),
			$boxes = $media.find( 'li.gallerybox' ),
			home = String( mw.config.get( 'wgPageName' ) ).replace( /_/g, ' ' ),
			byTitle = {},
			shown = 0;
		$boxes.each( function () {
			var a = $( this ).find( 'a.galleryfilename' )[ 0 ] || $( this ).find( 'a[href*="/wiki/File:"]' )[ 0 ],
				title = a && ( a.title || decodeURIComponent( a.pathname.replace( /^\/wiki\//, '' ) ).replace( /_/g, ' ' ) );
			if ( title && /^File:/.test( title ) && !byTitle[ title ] ) {
				byTitle[ title ] = this;
				shown++;
			}
		} );
		if ( !shown ) {
			return;
		}
		mw.util.addCSS(
			'.lcc-cat{margin:.4em 0 .3em}' +
			'.lcc-cat-run{font-weight:bold}' +
			'.lcc-cat > a{margin-left:.6em}' +
			'.lcc-cat > a.lcc-cat-run:first-child{margin-left:0}' +
			'li.gallerybox.lcc-flagged{outline:2px solid var(--border-color-warning,#fc3);outline-offset:1px}' +
			'.lcc-badge{display:inline-block;margin:0 .3em .2em 0;padding:0 .45em;border:1px solid ' +
				'var(--border-color-warning,#fc3);border-radius:2px;background:' +
				'var(--background-color-warning-subtle,#fef6e7);color:inherit;font-size:.85em;font-weight:bold}' +
			'.lcc-only li.gallerybox:not(.lcc-flagged){display:none}' +
			'.lcc-acts{margin:.2em 0 .1em;font-size:.85em}' +
			'.lcc-acts a{margin-right:.6em}' +
			'.lcc-acts .lcc-action{font-weight:bold}' +
			'.lcc-results{list-style:none;margin:.2em 0 1em;padding:0}' +
			'.lcc-results li{display:flex;gap:.8em;align-items:flex-start;margin:0;padding:.5em 0;' +
				'border-top:1px solid var(--border-color-subtle,#c8ccd1)}' +
			'.lcc-results li > a:first-child{flex:none;width:96px}' +
			'.lcc-results img{display:block;max-width:96px;height:auto}' +
			'.lcc-why{font-size:.9em;margin:.15em 0}' +
			'.lcc-from{color:var(--color-subtle,#54595d);font-size:.85em}' +
			'#mw-indicator-lcc a{display:inline-block;padding:0 .5em;border:1px solid ' +
				'var(--border-color-warning,#fc3);border-radius:2px;background:' +
				'var(--background-color-warning-subtle,#fef6e7);color:inherit;font-weight:bold;font-size:.9em}'
		);
		var api = new mw.Api(),
			$bar = $( '<div>' ).addClass( 'lcc-cat noprint' ),
			$results = $( '<ol>' ).addClass( 'lcc-results noprint' ),
			$run = $( '<a>' ).attr( { href: '#', role: 'button' } ).addClass( 'lcc-cat-run' )
				.text( 'Check the licences of the files in this category' ),
			says = 'Look for the files of this category whose page or file says something against their ' +
				'licence. It changes nothing.',
			$badge = $( '<a>' ).attr( { href: '#', role: 'button', title: says } ).text( 'Check licences' ),
			$gallery = $boxes.first().closest( 'ul.gallery' ),
			done = {},
			thumbs = {},
			from = {},
			running = false,
			checked = -1;
		function files( n ) {
			return n === 1 ? '1 file' : n + ' files';
		}
		$bar.append( $run );
		$gallery.before( $bar, $results );
		function go( e ) {
			e.preventDefault();
			if ( running ) {
				return;
			}
			if ( checked >= 0 ) {
				$bar[ 0 ].scrollIntoView( { block: 'start' } );
				return;
			}
			runCheck( 0 );
		}
		$run.on( 'click', go );
		if ( $( '.mw-indicators' ).length ) {
			$( '<div>' ).addClass( 'mw-indicator noprint' ).attr( 'id', 'mw-indicator-lcc' ).append(
				$badge.on( 'click', go )
			).appendTo( $( '.mw-indicators' ).first() );
		}
		$( mw.util.addPortletLink( 'p-tb', '#', 'Check licences', 't-lcc-check', says ) ).on( 'click', go );

		// The files of one category, as many as there is room for, and all its
		// subcategories.
		function members( cat, room ) {
			var out = { files: [], subcats: [] };
			function list( type, cont ) {
				return api.get( $.extend( {
					action: 'query', list: 'categorymembers', cmtitle: cat, cmtype: type,
					cmlimit: 'max', formatversion: 2
				}, cont ), WAIT ).then( function ( d ) {
					( ( d.query || {} ).categorymembers || [] ).forEach( function ( m ) {
						( type === 'subcat' ? out.subcats : out.files ).push( m.title );
					} );
					if ( d.continue && ( type === 'subcat' || out.files.length < room ) ) {
						return list( type, d.continue );
					}
				} );
			}
			return list( 'file', {} ).then( function () {
				return list( 'subcat', {} );
			} ).then( function () {
				return out;
			} );
		}

		// A thumbnail of this page, outlined and marked, with its action.
		function mark( t ) {
			var $box = $( byTitle[ t ] ),
				$text = $box.find( '.gallerytext' ).first(),
				$acts = $( '<div>' ).addClass( 'lcc-acts noprint' );
			if ( $box.hasClass( 'lcc-flagged' ) ) {
				return;
			}
			$box.addClass( 'lcc-flagged' );
			$( '<a>' ).addClass( 'lcc-badge' ).attr( {
				href: mw.util.getUrl( t ),
				title: findingsText( done[ t ] ) + ' The file page shows the note and what to check.'
			} ).text( 'Licence' ).prependTo( $text.length ? $text : $box );
			nextSteps( done[ t ] ).forEach( function ( step ) {
				$acts.append( stepButton( step, t ) );
			} );
			$acts.appendTo( $text.length ? $text : $box );
		}

		// One line of the list: the thumbnail, the name, where it was found,
		// the reasons and the action.
		function row( t ) {
			var $acts = $( '<div>' ).addClass( 'lcc-acts' ),
				$name = $( '<div>' ).append(
					$( '<a>' ).attr( 'href', mw.util.getUrl( t ) ).text( t.replace( /^File:/, '' ) ) );
			if ( from[ t ] && from[ t ] !== home ) {
				$name.append( $( '<span>' ).addClass( 'lcc-from' ).append(
					document.createTextNode( ' in ' ), link( from[ t ], from[ t ].replace( /^Category:/, '' ) ) ) );
			}
			nextSteps( done[ t ] ).forEach( function ( step ) {
				$acts.append( stepButton( step, t ) );
			} );
			return $( '<li>' ).append(
				$( '<a>' ).attr( 'href', mw.util.getUrl( t ) ).append( thumbs[ t ] ?
					$( '<img>' ).attr( { src: thumbs[ t ], alt: '', loading: 'lazy' } ) : '' ),
				$( '<div>' ).append( $name, $( '<div>' ).addClass( 'lcc-why' ).text( findingsText( done[ t ] ) ), $acts )
			);
		}

		function runCheck( depth ) {
			running = true;
			$badge.text( 'Listing…' );
			$bar.text( depth ? 'Listing the files of the subcategories…' : 'Listing the files of this category…' );
			mw.notify( 'Checking the licences of the files in this category' +
				( depth ? ' and its subcategories, ' + ( depth === 1 ? 'one level' : 'two levels' ) + ' down' : '' ) +
				'. It takes a few seconds for every two hundred files, and changes nothing.', { tag: 'lcc' } );
			walkCategories( home, depth, CHECK_CAP, members ).then( function ( walk ) {
				var todo = walk.files.map( function ( f ) {
					from[ f.title ] = from[ f.title ] || f.category;
					return f.title;
				} ).filter( function ( t ) {
					return !done[ t ];
				} );
				$badge.text( 'Checking… 0/' + todo.length );
				$bar.text( 'Checking the licences of ' + files( todo.length ) + '…' );
				return checkFiles( todo, function ( read ) {
					$badge.text( 'Checking… ' + read + '/' + todo.length );
				} ).then( function ( res ) {
					$.extend( done, res.findings );
					$.extend( thumbs, res.thumbs );
					todo.forEach( function ( t ) {
						done[ t ] = done[ t ] || [];
					} );
					return walk;
				} );
			} ).then( function ( walk ) {
				running = false;
				checked = depth;
				show( walk, depth );
			}, function ( code ) {
				running = false;
				$badge.text( 'Check failed' );
				$bar.text( 'The check could not finish (' + ( code || 'no answer' ) + ').' );
				mw.notify( 'The licence check could not finish (' + ( code || 'no answer' ) + ').',
					{ tag: 'lcc', type: 'error' } );
			} );
		}

		function show( walk, depth ) {
			var titles = walk.files.map( function ( f ) {
					return f.title;
				} ),
				flagged = titles.filter( function ( t ) {
					return done[ t ] && done[ t ].length;
				} ),
				where = depth ? 'in this category and its subcategories, ' +
					( depth === 1 ? 'one level' : 'two levels' ) + ' down (' + walk.categories + ' categories)' :
					'of this category',
				said = 'Checked ' + ( walk.capped ? 'the first ' : '' ) + files( titles.length ) + ' ' + where + ': ' +
					( !flagged.length ? 'none has anything on its page against its licence.' :
						files( flagged.length ) + ( flagged.length === 1 ? ' has something on its page against its licence.' :
							' have something on their page against their licence.' ) ) +
					( walk.capped ? ' It stops at ' + CHECK_CAP + ' files; open a subcategory to check the rest there.' : '' );
			flagged.forEach( function ( t ) {
				if ( byTitle[ t ] ) {
					mark( t );
				}
			} );
			$badge.text( flagged.length ? flagged.length + ' of ' + titles.length + ' marked' : 'None of ' + titles.length );
			$bar.empty().append( document.createTextNode( said ) );
			if ( walk.deeper && depth < 2 && !walk.capped ) {
				[ depth + 1, 2 ].filter( function ( d, k, all ) {
					return all.indexOf( d ) === k;
				} ).forEach( function ( d ) {
					$bar.append( $( '<a>' ).attr( { href: '#', role: 'button' } ).addClass( 'lcc-cat-run' )
						.text( d === 1 ? 'Also its subcategories' : 'Two levels down' ).on( 'click', function ( e ) {
							e.preventDefault();
							if ( !running ) {
								runCheck( d );
							}
						} ) );
				} );
			}
			if ( flagged.some( function ( t ) {
				return byTitle[ t ];
			} ) ) {
				var $only = $( '<a>' ).attr( { href: '#', role: 'button' } ).text( 'Show only the marked thumbnails' );
				$only.on( 'click', function ( ev ) {
					ev.preventDefault();
					$gallery.toggleClass( 'lcc-only' );
					$only.text( $gallery.hasClass( 'lcc-only' ) ? 'Show all the thumbnails' : 'Show only the marked thumbnails' );
				} );
				$bar.append( $only );
			}
			$results.empty();
			flagged.forEach( function ( t ) {
				$results.append( row( t ) );
			} );
			mw.notify( said, { tag: 'lcc', autoHideSeconds: 'long' } );
			$bar[ 0 ].scrollIntoView( { block: 'start' } );
		}
	}

	function start() {
		if ( mw.config.get( 'wgNamespaceNumber' ) === 14 && mw.config.get( 'wgAction' ) === 'view' &&
			document.getElementById( 'mw-category-media' ) ) {
			mw.loader.using( [ 'mediawiki.api', 'mediawiki.util', 'mediawiki.notification' ] ).then( startCategory );
			return;
		}
		// An old revision shows the licences the page had then, while the file
		// and the structured data are today's, so the two are not compared.
		if ( mw.config.get( 'wgNamespaceNumber' ) !== 6 || mw.config.get( 'wgAction' ) !== 'view' ||
			mw.config.get( 'wgRevisionId' ) !== mw.config.get( 'wgCurRevisionId' ) ||
			!document.getElementById( 'mw-imagepage-content' ) ) {
			return;
		}
		mw.loader.using( [ 'mediawiki.api', 'mediawiki.util' ] ).then( run );
	}

	start();
}() );
// </nowiki>
