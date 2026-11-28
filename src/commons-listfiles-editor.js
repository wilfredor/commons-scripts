// [[Category:User scripts by Wilfredor|commons-listfiles-editor]] <nowiki>
/**
 * Commons ListFiles Editor, rename, describe and categorise from the list.
 *
 * Why this exists
 * ---------------
 * [[Special:ListFiles]] shows a hundred of your files at once with their
 * thumbnails, which is exactly the view in which you notice that twelve of them
 * are called "Untitled-2.jpg", that a description is in the wrong language, or
 * that a whole shoot never got its category. Acting on any of it meant opening
 * each file page, editing, going back, losing your place, and doing it again.
 *
 * So the editing happens here. Every row gets a form that renames the file,
 * rewrites the description in every language it carries, and edits the
 * categories, and a bar at the top does a category to every ticked file at
 * once. The tick boxes take a shift-click the way a file manager does: tick
 * one, shift-click another, and every row between them follows.
 *
 * What it does NOT do
 * -------------------
 * The "Description" column of that table is the UPLOAD COMMENT, the summary
 * typed when the file was sent, and MediaWiki keeps it in the image table,
 * where nothing can edit it. The description this script writes is the one on
 * the file page, inside {{Information}}, which is the one readers see.
 *
 * Every page edit is SURGICAL. The description parameter and the category lines
 * are replaced where they stand and the rest of the page is left byte for byte
 * as it was. A file page carries templates, assessments and structured data
 * that no script should rewrite because it was asked to fix a typo. Comments,
 * and whatever nowiki and its siblings hold, are set aside while the page is
 * read, as MediaWiki sets them aside, so nothing written inside one is taken
 * for part of the page.
 *
 * Renaming uses action=move, which needs the movefile right, so the name, the
 * reason and the redirect box are built only for an account that holds it:
 * offering a field whose save Commons is going to refuse is worse than not
 * offering the field. The redirect is left behind by default, because
 * everything that links to the old name keeps working that way, and the box
 * that says otherwise needs suppressredirect, which is a right of its own.
 */
( function () {
	'use strict';

	var UI_MODULES = [
			'oojs-ui-core', 'oojs-ui-widgets',
			'oojs-ui.styles.icons-editing-core', 'oojs-ui.styles.icons-interactions',
			'oojs-ui.styles.icons-moderation', 'oojs-ui.styles.icons-movement',
			'mediawiki.widgets', 'mediawiki.widgets.CategoryMultiselectWidget',
			'mediawiki.api', 'mediawiki.util'
		],
		DEFAULT_MOVE_REASON = 'File renamed: the uploader asked for a name that ' +
			'describes what the file shows ([[COM:FR#1|criterion 1]])',
		// Of the 1434 language codes MediaWiki knows, exactly one has more
		// than three letters and no hyphen. Checked against the list on
		// 2026-08-27; it is what tells {{en|1=text}} apart from
		// {{location|8.1|-63.5}} sitting inside a description.
		LANG_ONE_WORD = { simple: true },
		MAJOR_LANGUAGES = [ 'en', 'es', 'fr', 'de', 'pt', 'it', 'ru', 'zh',
			'ja', 'ar', 'nl', 'pl' ],
		api = null,
		overlay = null,
		rows = {},
		// What this account may do, once the wiki has said so. Null until
		// then, which is not the same as "may not": see renamePermissions().
		permissions = null,
		permissionsPromise = null,
		// The rows in the order the table shows them, which is the order a
		// shift-click means. Object keys would very nearly do, and "very
		// nearly" is not what a range selection can be built on.
		order = [],
		lastTicked = null,
		languages = null,
		LanguageInput = null;

	/* ------------------------------------------------------- wikitext */

	/*
	 * The tags whose content MediaWiki takes as one piece before it looks for
	 * the pipes and braces of a template, as Commons lists them
	 * (meta=siteinfo&siprop=extensiontags, 28 November 2026), and includeonly,
	 * whose content is not part of the page it is written on.
	 */
	var SET_ASIDE_TAGS = [ 'nowiki', 'pre', 'gallery', 'ref', 'references',
			'poem', 'math', 'chem', 'ce', 'score', 'syntaxhighlight', 'source',
			'timeline', 'graph', 'hiero', 'charinsert', 'inputbox', 'imagemap',
			'categorytree', 'templatestyles', 'templatedata', 'indicator',
			'section', 'languages', 'langconvert', 'maplink', 'mapframe',
			'page-collection', 'phonos', 'includeonly' ],
		// Tried exactly where a "<" was found (the y flag). The name has to end
		// where MediaWiki ends it, so <prefix> is not a pre tag.
		OPENING_TAG = new RegExp( '<(' + SET_ASIDE_TAGS.join( '|' ) +
			')(?=\\s|/>|>)[^>]*>', 'iy' ),
		// [[Category:Name|sort key]], name and key on one line, as a link is.
		CATEGORY_LINK = /\[\[\s*[Cc]ategory\s*:\s*([^\]|\n]+?)\s*(?:\|[^\]\n]*)?\]\]/g;

	/**
	 * The page with its comments and those tags set aside, so that it can be
	 * read by its pipes and braces, and a way to put them back.
	 *
	 * MediaWiki reads past a comment, and past whatever nowiki and its
	 * siblings hold, before it splits a template at its pipes or finds a
	 * category. This reader did not. A pipe in a comment cut a description
	 * short, two closing braces in a math formula ended the template early,
	 * and a category commented out was shown as one the file is in. Pointed
	 * out by Nux in the gadget proposal on 28 November 2026, after the
	 * NowikiHandler of pl:MediaWiki:Gadget-sk.js, whose idea this is. The page
	 * is read and changed with those pieces set aside, and they go back before
	 * it is saved.
	 *
	 * Each piece becomes a marker with no pipe, brace, bracket or equals sign
	 * in it, <<<c0>>> for a comment and <<<t1>>> for a tag, so a name can drop
	 * the comments written into it, as MediaWiki does, and keep anything else.
	 * Text that already looks like a marker gains a # on the way in and loses
	 * it on the way out.
	 *
	 * The pieces are found the way MediaWiki's preprocessor finds them, from
	 * the start, the first one to open winning. A comment that never closes
	 * runs to the end of the page, and so does an includeonly. Any other tag
	 * left open is only text, so it stays where it is and the page after it
	 * is read as usual. Tag names match in any case, and a tag that ends in a
	 * slash holds nothing.
	 *
	 * @param {string} text Page wikitext
	 * @return {Object} { text, show, openAtEnd } where show( hidden ) puts the
	 *  pieces back and openAtEnd is the marker of a piece that runs to the end
	 *  of the page because it never closes, or ''
	 */
	function hideMarkup( text ) {
		var source = String( text || '' ).replace( /<<<(#*[ct]\d+)>>>/g, '<<<#$1>>>' ),
			held = [],
			hidden = '',
			from = 0,
			openAtEnd = '',
			at = source.indexOf( '<' );

		while ( at !== -1 ) {
			var end = -1,
				open = false;
			if ( source.slice( at, at + 4 ) === '<!--' ) {
				end = source.indexOf( '-->', at + 4 );
				open = end === -1;
				end = open ? source.length : end + 3;
			} else {
				OPENING_TAG.lastIndex = at;
				var tag = OPENING_TAG.exec( source );
				if ( tag && tag[ 0 ].slice( -2 ) === '/>' ) {
					end = at + tag[ 0 ].length;
				} else if ( tag ) {
					var closing = new RegExp( '</' + tag[ 1 ] + '\\s*>', 'ig' );
					closing.lastIndex = at + tag[ 0 ].length;
					var close = closing.exec( source );
					if ( close ) {
						end = close.index + close[ 0 ].length;
					} else if ( tag[ 1 ].toLowerCase() === 'includeonly' ) {
						end = source.length;
						open = true;
					}
				}
			}
			if ( end === -1 ) {
				at = source.indexOf( '<', at + 1 );
				continue;
			}
			var marker = '<<<' + ( source.charAt( at + 1 ) === '!' ? 'c' : 't' ) +
				held.length + '>>>';
			held.push( source.slice( at, end ) );
			hidden += source.slice( from, at ) + marker;
			if ( open ) {
				openAtEnd = marker;
			}
			from = end;
			at = source.indexOf( '<', end );
		}

		return {
			text: hidden + source.slice( from ),
			openAtEnd: openAtEnd,
			show: function ( part ) {
				return String( part ).replace( /<<<[ct](\d+)>>>/g, function ( all, n ) {
					return n < held.length ? held[ n ] : all;
				} ).replace( /<<<#(#*[ct]\d+)>>>/g, '<<<$1>>>' );
			}
		};
	}

	/**
	 * A name as MediaWiki reads it, a template's, a parameter's or a
	 * category's, without the comments written into it.
	 *
	 * @param {string} hidden Text from hideMarkup()
	 * @return {string}
	 */
	function nameOf( hidden ) {
		return String( hidden ).replace( /<<<c\d+>>>/g, '' ).trim();
	}

	/**
	 * Split a template's inner text at the pipes that separate its parameters.
	 * A pipe inside a nested template or a link belongs to that one, and one
	 * inside a comment or a nowiki is out of sight, because this reads text
	 * that hideMarkup() has been over.
	 *
	 * @param {string} inner
	 * @return {Object[]} { text, start, end } for the name and each parameter
	 */
	function splitParams( inner ) {
		var out = [],
			depth = 0,
			from = 0,
			i = 0;
		while ( i < inner.length ) {
			var two = inner.slice( i, i + 2 );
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
			if ( inner.charAt( i ) === '|' && depth === 0 ) {
				out.push( { text: inner.slice( from, i ), start: from, end: i } );
				from = i + 1;
			}
			i++;
		}
		out.push( { text: inner.slice( from ), start: from, end: inner.length } );
		return out;
	}

	/**
	 * The first template of the page and where its text sits.
	 *
	 * @param {string} text Page wikitext, from hideMarkup()
	 * @return {Object|null} { name, inner, innerStart, innerEnd }
	 */
	function firstTemplate( text ) {
		var s = String( text || '' ),
			depth = 0,
			start = -1,
			i = 0;
		while ( i < s.length ) {
			var two = s.slice( i, i + 2 );
			if ( two === '{{' ) {
				if ( depth === 0 ) {
					start = i;
				}
				depth++;
				i += 2;
				continue;
			}
			if ( two === '}}' ) {
				depth--;
				i += 2;
				if ( depth <= 0 && start >= 0 ) {
					var innerStart = start + 2,
						innerEnd = i - 2,
						inner = s.slice( innerStart, innerEnd ),
						name = nameOf( splitParams( inner )[ 0 ].text );
					// A heading is written {{int:filedesc}} and is not a
					// template of the page in any useful sense.
					if ( !/^(int|msg|#[a-z]+)\s*:/i.test( name ) ) {
						return { name: name, inner: inner,
							innerStart: innerStart, innerEnd: innerEnd };
					}
					depth = 0;
					start = -1;
				}
				continue;
			}
			i++;
		}
		return null;
	}

	/**
	 * Where the description parameter's VALUE sits in the page, or null.
	 *
	 * @param {string} text Page wikitext, from hideMarkup()
	 * @return {Object|null} { start, end, value }
	 */
	function descriptionSpan( text ) {
		var tpl = firstTemplate( text );
		if ( !tpl ) {
			return null;
		}
		var parts = splitParams( tpl.inner ),
			found = null;
		parts.slice( 1 ).forEach( function ( part ) {
			if ( found ) {
				return;
			}
			var eq = part.text.indexOf( '=' );
			if ( eq === -1 ) {
				return;
			}
			if ( nameOf( part.text.slice( 0, eq ) ).toLowerCase() !== 'description' ) {
				return;
			}
			found = {
				start: tpl.innerStart + part.start + eq + 1,
				end: tpl.innerStart + part.end,
				value: part.text.slice( eq + 1 )
			};
		} );
		return found;
	}

	/**
	 * Is this template name a language code?
	 *
	 * The shape first: letters, digits and hyphens, which is how es-419 and
	 * nan-latn-tailo are written. Then the rule that does the real work. Every
	 * code MediaWiki knows is two or three letters, or carries a hyphen, and
	 * the only exception is "simple". Without that second half, {{location|8.1|
	 * -63.5}} and {{delete|reason}} read as descriptions in the languages
	 * "location" and "delete", and the next save rewrites them.
	 *
	 * @param {string} name
	 * @return {boolean}
	 */
	function isLanguageCode( name ) {
		var code = String( name || '' ).trim().toLowerCase();
		if ( code.length > 16 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test( code ) ) {
			return false;
		}
		return code.length <= 3 || code.indexOf( '-' ) !== -1 ||
			LANG_ONE_WORD[ code ] === true;
	}

	/**
	 * Where the template that starts at `from` ends, or -1 if it never does.
	 *
	 * @param {string} s
	 * @param {number} from Index of the opening braces
	 * @return {number} Index just past the closing braces
	 */
	function templateEnd( s, from ) {
		var depth = 0,
			i = from;
		while ( i < s.length ) {
			var two = s.slice( i, i + 2 );
			if ( two === '{{' ) {
				depth++;
				i += 2;
				continue;
			}
			if ( two === '}}' ) {
				depth--;
				i += 2;
				if ( depth <= 0 ) {
					return i;
				}
				continue;
			}
			i++;
		}
		return -1;
	}

	/**
	 * The description a language template holds, or null when it is not one.
	 *
	 * The text has to be the template's FIRST POSITIONAL parameter. That is
	 * what keeps {{LangSwitch|en=a|de=b}} and {{Multilingual description|...}}
	 * out: they carry named parameters and hold several languages at once, and
	 * reading one as a description would delete the rest on the next save.
	 *
	 * @param {string} inner The template's text, without the braces, from
	 *  hideMarkup()
	 * @return {Object|null} { lang, text }
	 */
	function languageBlock( inner ) {
		var parts = splitParams( inner ),
			name = parts[ 0 ].text.trim();
		if ( parts.length < 2 || !isLanguageCode( name ) ) {
			return null;
		}
		var body = parts.slice( 1 ).map( function ( part ) {
				return part.text;
			} ).join( '|' ),
			eq = body.indexOf( '=' ),
			named = body.match( /^\s*([A-Za-z0-9_ -]+?)\s*=/ );
		// A comment or a tag in front of the first equals sign stands where
		// the parameter's name would be. MediaWiki reads {{en|<!-- x -->1=a}}
		// as the parameter 1, so taking it all for the text would write it back
		// as {{en|1=<!-- x -->1=a}}, which shows "1=a". Carried as it stands.
		if ( eq !== -1 && /<<<[ct]\d+>>>/.test( body.slice( 0, eq ) ) ) {
			return null;
		}
		if ( named && named[ 1 ] !== '1' ) {
			return null;
		}
		return {
			lang: name.toLowerCase(),
			text: body.replace( /^\s*1\s*=/, '' ).trim()
		};
	}

	/**
	 * The description as the editor should show it. One text per language, in
	 * the order the page writes them.
	 *
	 * Anything in there that is NOT a language template comes back as an entry
	 * with no language holding its wikitext as it stands. It has to: the writer
	 * replaces the whole description with what this returns, so a block this
	 * reader failed to understand is a block the next save would delete.
	 *
	 * The page is read with its comments and tags set aside, and they are put
	 * back in the text of the line they were found in, so the form shows the
	 * wikitext as it is.
	 *
	 * @param {string} text Page wikitext
	 * @return {Object[]} { lang, text }, possibly empty
	 */
	function readDescriptions( text ) {
		var page = hideMarkup( text ),
			span = descriptionSpan( page.text );
		if ( !span ) {
			return [];
		}
		var value = span.value.trim(),
			out = [],
			from = 0,
			i = 0;

		function keepRaw( to ) {
			var raw = value.slice( from, to ).trim();
			if ( raw ) {
				out.push( { lang: '', text: raw } );
			}
		}

		while ( i < value.length ) {
			if ( value.slice( i, i + 2 ) !== '{{' ) {
				i++;
				continue;
			}
			var end = templateEnd( value, i );
			if ( end === -1 ) {
				break;
			}
			var block = languageBlock( value.slice( i + 2, end - 2 ) );
			if ( block ) {
				keepRaw( i );
				out.push( block );
				from = end;
			}
			i = end;
		}
		keepRaw( value.length );
		return out.map( function ( d ) {
			return { lang: d.lang, text: page.show( d.text ) };
		} );
	}

	/**
	 * One string for a set of descriptions, so two of them can be compared.
	 *
	 * @param {Object[]} descriptions
	 * @return {string}
	 */
	function descriptionKey( descriptions ) {
		return JSON.stringify( ( descriptions || [] ).map( function ( d ) {
			return [ String( d.lang || '' ).trim().toLowerCase(),
				String( d.text || '' ).trim() ];
		} ) );
	}

	/**
	 * Put a description back, touching nothing else on the page.
	 *
	 * The page around the description is put back from what hideMarkup()
	 * set aside. What was typed into the form goes in as it was typed and is
	 * never read for markers, so nothing typed can turn into one.
	 *
	 * @param {string} text Page wikitext
	 * @param {Object[]} descriptions { lang, text }
	 * @return {string}
	 */
	function writeDescriptions( text, descriptions ) {
		var page = hideMarkup( text ),
			span = descriptionSpan( page.text );
		if ( !span ) {
			return text;
		}
		var value = ( descriptions || [] ).filter( function ( d ) {
			return String( d.text || '' ).trim();
		} ).map( function ( d ) {
			var body = String( d.text ).trim();
			return d.lang ? '{{' + d.lang + '|1=' + body + '}}' : body;
		} ).join( '\n' ),
			// The spaces and newlines around the old value are the page's
			// formatting, not part of the description. Dropping them would put
			// |description= and |date= on one line and show up as a change in
			// every diff for ever after.
			lead = ( span.value.match( /^[ \t]*/ ) || [ '' ] )[ 0 ],
			trail = ( span.value.match( /[ \t\n]*$/ ) || [ '' ] )[ 0 ];
		return page.show( page.text.slice( 0, span.start ) ) + lead + value + trail +
			page.show( page.text.slice( span.end ) );
	}

	/**
	 * Why these descriptions cannot be written, or null.
	 *
	 * @param {Object[]} descriptions { lang, text }
	 * @return {string|null}
	 */
	function descriptionProblem( descriptions ) {
		var bad = null;
		( descriptions || [] ).forEach( function ( d ) {
			var lang = String( d.lang || '' ).trim();
			if ( bad || !lang || isLanguageCode( lang ) ) {
				return;
			}
			bad = '"' + lang + '" is not a language code. Commons wants the ' +
				'code and not the name, like es for espanol, because the ' +
				'description is written as a template with that name on it.';
		} );
		return bad;
	}

	/**
	 * What is worth saying about these descriptions without refusing them.
	 *
	 * Both of these are legitimate. Two descriptions in one language happen on
	 * old file pages, and a block with no code is how anything this reader did
	 * not understand, a {{LangSwitch}} among them, is carried through a save.
	 *
	 * @param {Object[]} descriptions
	 * @return {string[]}
	 */
	function descriptionNotes( descriptions ) {
		var seen = {},
			twice = [],
			raw = 0,
			notes = [];
		( descriptions || [] ).forEach( function ( d ) {
			var lang = String( d.lang || '' ).trim().toLowerCase();
			if ( !String( d.text || '' ).trim() ) {
				return;
			}
			if ( !lang ) {
				raw++;
				return;
			}
			if ( seen[ lang ] === true && twice.indexOf( lang ) === -1 ) {
				twice.push( lang );
			}
			seen[ lang ] = true;
		} );
		if ( twice.length ) {
			notes.push( 'This file has more than one description in ' +
				twice.join( ' and ' ) + '. The file page will show each of them.' );
		}
		if ( raw === 1 ) {
			notes.push( 'One line has no language code, so it goes in as the ' +
				'wikitext it is.' );
		} else if ( raw > 1 ) {
			notes.push( raw + ' lines have no language code, so they go in as ' +
				'the wikitext they are.' );
		}
		return notes;
	}

	/**
	 * The languages worth offering for what has been typed.
	 *
	 * Matched against the code, the autonym and the name in the reader's own
	 * language, because somebody looking for German knows it as de, as Deutsch
	 * or as German and not always the same one on the same day. An exact code
	 * wins, then a code that starts that way, then a name that does; the
	 * languages this file and this user already use break the ties.
	 *
	 * @param {Object[]} list { code, autonym, name }
	 * @param {string} query
	 * @param {string[]} preferred Codes to float to the top
	 * @param {number} [limit]
	 * @return {Object[]}
	 */
	function matchLanguages( list, query, preferred, limit ) {
		var q = String( query || '' ).trim().toLowerCase(),
			top = {},
			hits = [];
		( preferred || [] ).forEach( function ( code, i ) {
			var key = String( code || '' ).toLowerCase();
			if ( key && top[ key ] === undefined ) {
				top[ key ] = i;
			}
		} );
		( list || [] ).forEach( function ( entry ) {
			var code = String( entry.code || '' ).toLowerCase(),
				autonym = String( entry.autonym || '' ).toLowerCase(),
				name = String( entry.name || '' ).toLowerCase(),
				rank;
			if ( !q ) {
				rank = 4;
			} else if ( code === q ) {
				rank = 0;
			} else if ( code.indexOf( q ) === 0 ) {
				rank = 1;
			} else if ( autonym.indexOf( q ) === 0 || name.indexOf( q ) === 0 ) {
				rank = 2;
			} else if ( code.indexOf( q ) !== -1 || autonym.indexOf( q ) !== -1 ||
				name.indexOf( q ) !== -1 ) {
				rank = 3;
			} else {
				return;
			}
			hits.push( {
				entry: entry,
				rank: rank,
				preferred: top[ code ] === undefined ? 999 : top[ code ],
				code: code
			} );
		} );
		hits.sort( function ( a, b ) {
			if ( a.rank !== b.rank ) {
				return a.rank - b.rank;
			}
			if ( a.preferred !== b.preferred ) {
				return a.preferred - b.preferred;
			}
			return a.code < b.code ? -1 : ( a.code > b.code ? 1 : 0 );
		} );
		return hits.slice( 0, limit || 12 ).map( function ( hit ) {
			return hit.entry;
		} );
	}

	/**
	 * A category's name as the form shows it, from a link on the page.
	 *
	 * @param {Object} page From hideMarkup()
	 * @param {string} name What the link holds before its sort key
	 * @return {string}
	 */
	function categoryName( page, name ) {
		return page.show( nameOf( name ) ).replace( /_/g, ' ' ).trim();
	}

	/** What two spellings of the same category have in common. */
	function categoryKey( name ) {
		return String( name ).replace( /_/g, ' ' ).trim().toLowerCase();
	}

	/**
	 * Every category the page carries, in the order it carries them.
	 *
	 * Read with the comments and tags set aside. A category commented out, or
	 * written inside nowiki, is not one the file is in. Read as one, it was in
	 * the form as if it were, and the toolbar answered "already there" for a
	 * file that was not in the category at all.
	 *
	 * @param {string} text
	 * @return {string[]}
	 */
	function readCategories( text ) {
		var page = hideMarkup( text ),
			out = [];
		page.text.replace( CATEGORY_LINK, function ( all, name ) {
			out.push( categoryName( page, name ) );
			return all;
		} );
		return out;
	}

	/**
	 * Write a new set of categories.
	 *
	 * The ones that stay keep their place and their sort key. A category with
	 * "|*" on it is sorted deliberately and rewriting it as a plain link would
	 * quietly change how the file sits in that category. Only the removed ones
	 * go, and the new ones are appended.
	 *
	 * A link that goes takes its line with it only when the line held nothing
	 * else. Taking the line break after every link that went joined the next
	 * line to whatever stood in front of the link, so a heading on that next
	 * line stopped being a heading. Nothing is written inside a comment or a
	 * tag, since the page is changed with them set aside, and on a page that
	 * ends in a comment left open the new categories go in front of it, where
	 * MediaWiki can see them, instead of inside it, where it cannot.
	 *
	 * @param {string} text
	 * @param {string[]} wanted
	 * @return {string}
	 */
	function writeCategories( text, wanted ) {
		var page = hideMarkup( text ),
			// The spaces after a link go with it.
			link = new RegExp( CATEGORY_LINK.source + '[ \\t]*', 'g' ),
			keep = {},
			seen = {},
			lines = [];
		( wanted || [] ).forEach( function ( name ) {
			keep[ categoryKey( name ) ] = true;
		} );
		page.text.split( '\n' ).forEach( function ( line ) {
			var took = false,
				rest = line.replace( link, function ( all, name ) {
					var key = categoryKey( categoryName( page, name ) );
					if ( !keep[ key ] ) {
						took = true;
						return '';               // taken off
					}
					seen[ key ] = true;
					return all;
				} );
			if ( took && !rest.trim() ) {
				return;                          // nothing else was on the line
			}
			// A link at the end of a line leaves the spaces in front of it,
			// which the line did not end in before.
			if ( took && !/[ \t]$/.test( line ) ) {
				rest = rest.replace( /[ \t]+$/, '' );
			}
			lines.push( rest );
		} );
		var body = lines.join( '\n' ),
			tail = '',
			added = ( wanted || [] ).filter( function ( name ) {
				var key = categoryKey( name );
				if ( seen[ key ] ) {
					return false;
				}
				seen[ key ] = true;
				return true;
			} );
		if ( !added.length ) {
			return page.show( body );
		}
		if ( page.openAtEnd &&
			body.slice( -page.openAtEnd.length ) === page.openAtEnd ) {
			tail = page.openAtEnd;
			body = body.slice( 0, -tail.length );
		}
		return page.show( body ).replace( /\s*$/, '\n' ) + added.map( function ( name ) {
			return '[[Category:' + String( name ).replace( /_/g, ' ' ).trim() + ']]';
		} ).join( '\n' ) + '\n' + page.show( tail );
	}

	/**
	 * What adding or removing one category does to a page, or why it does
	 * nothing to it.
	 *
	 * @param {string} text Page wikitext
	 * @param {string} category
	 * @param {boolean} remove
	 * @return {Object} { text } with the page as it should be saved, or
	 *  { skip } saying why there is nothing to save
	 */
	function categoryChange( text, category, remove ) {
		var current = readCategories( text ),
			low = category.toLowerCase(),
			has = current.some( function ( name ) {
				return name.toLowerCase() === low;
			} );
		if ( remove && !has ) {
			return { skip: 'not in it' };
		}
		if ( !remove && has ) {
			return { skip: 'already there' };
		}
		return { text: writeCategories( text, remove ?
			current.filter( function ( name ) {
				return name.toLowerCase() !== low;
			} ) :
			current.concat( [ category ] ) ) };
	}

	/**
	 * Why this new name would be refused, or null.
	 *
	 * The same rules MediaWiki applies, checked here so a rename is not sent
	 * only to come back as an error code.
	 *
	 * @param {string} name Without the File: prefix
	 * @param {string} current The name it has now
	 * @return {string|null}
	 */
	function renameProblem( name, current ) {
		var value = String( name || '' ).trim();
		if ( !value ) {
			return 'A file needs a name.';
		}
		if ( value === String( current || '' ).trim() ) {
			return null;                     // nothing to do is not a problem
		}
		if ( /[#<>\[\]|{}]/.test( value ) ) {
			return 'A title cannot contain # < > [ ] | { or }.';
		}
		var dot = value.lastIndexOf( '.' );
		if ( dot <= 0 || dot === value.length - 1 ) {
			return 'The name needs to keep its file extension.';
		}
		if ( value.slice( dot + 1 ).toLowerCase() !==
			String( current || '' ).slice( String( current ).lastIndexOf( '.' ) + 1 )
				.toLowerCase() ) {
			return 'The extension has to stay the same: it describes what the ' +
				'file IS, and Commons refuses a rename that changes it.';
		}
		return null;
	}

	/**
	 * What the rename controls may do, given the rights this account holds.
	 *
	 * Somebody reading their own [[Special:ListFiles]] without the file mover
	 * right was still shown a name, a reason and a redirect box, all three of
	 * which Commons refuses on save. A form should not offer what it cannot
	 * carry out. Asked for by LetmeEditit on the talk page, 30 August 2026.
	 *
	 * A check that did not arrive is deliberately read as "may". Not knowing
	 * is not the same as being refused, and taking the rename away from a file
	 * mover because one request failed is the worse of the two mistakes; the
	 * move itself is checked by Commons either way.
	 *
	 * @param {string[]|null} rights From meta=userinfo, null if unknown
	 * @return {Object} { rename, suppressRedirect }
	 */
	function renamePermissions( rights ) {
		if ( !rights ) {
			return { rename: true, suppressRedirect: true };
		}
		return {
			rename: rights.indexOf( 'movefile' ) !== -1,
			// Unticking the box is a right of its own. Without it the redirect
			// is left behind whatever the box says, so there is no box.
			suppressRedirect: rights.indexOf( 'suppressredirect' ) !== -1
		};
	}

	/* ----------------------------------------------------------- api */

	function readPage( title ) {
		return api.get( {
			action: 'query', prop: 'revisions', rvprop: 'content|timestamp',
			rvslots: 'main', titles: title, formatversion: 2, curtimestamp: 1
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
				rev = ( page.revisions || [] )[ 0 ] || {};
			if ( page.missing ) {
				return $.Deferred().reject( 'missing' ).promise();
			}
			return {
				text: ( ( rev.slots || {} ).main || {} ).content || '',
				timestamp: rev.timestamp,
				start: data.curtimestamp
			};
		} );
	}

	function savePage( title, text, summary, page ) {
		return api.postWithEditToken( {
			action: 'edit', title: title, text: text, summary: summary,
			// Refuse to write over an edit made while this form was open.
			basetimestamp: page.timestamp, starttimestamp: page.start,
			nocreate: 1, formatversion: 2
		} );
	}

	function moveFile( from, to, reason, leaveRedirect ) {
		var params = {
			action: 'move', from: from, to: to, reason: reason,
			movetalk: 1, ignorewarnings: 0, formatversion: 2
		};
		if ( !leaveRedirect ) {
			params.noredirect = 1;
		}
		return api.postWithEditToken( params );
	}

	/**
	 * What this account may do, asked for once and shared by every row.
	 *
	 * Warmed as the list is decorated and waited on when a form is opened, so
	 * by the time a pencil is clicked the answer is already here.
	 *
	 * @return {jQuery.Promise} resolving to { rename, suppressRedirect }
	 */
	function userPermissions() {
		if ( !permissionsPromise ) {
			permissionsPromise = api.get( {
				action: 'query', meta: 'userinfo', uiprop: 'rights',
				formatversion: 2
			} ).then( function ( data ) {
				return ( ( data.query || {} ).userinfo || {} ).rights || [];
			}, function () {
				return $.Deferred().resolve( null ).promise();
			} ).then( function ( list ) {
				permissions = renamePermissions( list );
				return permissions;
			} );
		}
		return permissionsPromise;
	}

	/* ----------------------------------------------------- languages */

	/**
	 * Every language MediaWiki knows, asked for once.
	 *
	 * The list is 1434 languages and about 90 kB, so it is fetched the first
	 * time somebody opens a language box, never on page load, and the same
	 * promise is handed to every row afterwards.
	 *
	 * @return {jQuery.Promise} resolving to [ { code, autonym, name } ]
	 */
	function languageList() {
		if ( !languages ) {
			languages = api.get( {
				action: 'query', meta: 'languageinfo',
				liprop: 'code|autonym|name',
				uselang: mw.config.get( 'wgUserLanguage' ) || 'en',
				formatversion: 2
			} ).then( function ( data ) {
				var info = ( data.query || {} ).languageinfo || {};
				return Object.keys( info ).map( function ( code ) {
					return {
						code: code,
						autonym: info[ code ].autonym || code,
						name: info[ code ].name || ''
					};
				} );
			}, function () {
				// Not having the list is no reason to stop somebody typing es.
				return $.Deferred().resolve( [] ).promise();
			} );
		}
		return languages;
	}

	/**
	 * The language box: a text field that completes what is typed into it.
	 *
	 * Defined here rather than at the top of the file because it inherits from
	 * OOUI, which is not loaded until the modules arrive.
	 */
	function defineLanguageInput() {
		if ( LanguageInput || !OO.ui.mixin || !OO.ui.mixin.LookupElement ) {
			return;
		}

		function Widget( config ) {
			Widget.super.call( this, config );
			OO.ui.mixin.LookupElement.call( this, $.extend( {
				allowSuggestionsWhenEmpty: true,
				$overlay: overlay || true
			}, config ) );
			var widget = this;
			this.preferred = ( config || {} ).preferred || [];
			this.remembered = null;
			// Clicking a box that already says "en" should not mean selecting
			// three characters by hand before typing. It empties itself, which
			// is also what opens the whole list, and puts back what was there
			// if the box is left without choosing anything.
			this.$input.on( 'focus', function () {
				if ( widget.getValue() ) {
					widget.remembered = widget.getValue();
					widget.setValue( '' );
				}
			} );
			this.$input.on( 'blur', function () {
				if ( !widget.getValue() && widget.remembered ) {
					widget.setValue( widget.remembered );
				}
				widget.remembered = null;
			} );
		}
		OO.inheritClass( Widget, OO.ui.TextInputWidget );
		OO.mixinClass( Widget, OO.ui.mixin.LookupElement );

		/**
		 * The code this box stands for, which during a click is not the empty
		 * field: a global Save pressed while a language box has focus must not
		 * write a description with no language on it.
		 *
		 * @return {string}
		 */
		Widget.prototype.getCode = function () {
			return String( this.getValue().trim() || this.remembered || '' )
				.toLowerCase();
		};

		Widget.prototype.getLookupRequest = function () {
			var widget = this,
				deferred = $.Deferred();
			languageList().then( function ( list ) {
				deferred.resolve( matchLanguages( list, widget.getValue(),
					widget.preferred ) );
			}, function () {
				deferred.resolve( [] );
			} );
			// OOUI calls abort() on this the moment the next keystroke
			// supersedes it, and there is nothing here to abort. The list is
			// fetched once and everything after that is matching in memory.
			return deferred.promise( { abort: function () {} } );
		};

		Widget.prototype.getLookupCacheDataFromResponse = function ( response ) {
			return response || [];
		};

		Widget.prototype.getLookupMenuOptionsFromData = function ( data ) {
			return ( data || [] ).map( function ( entry ) {
				var label = entry.code + '  ' + entry.autonym;
				if ( entry.name &&
					entry.name.toLowerCase() !== entry.autonym.toLowerCase() ) {
					label += ' (' + entry.name + ')';
				}
				return new OO.ui.MenuOptionWidget( {
					data: entry.code, label: label
				} );
			} );
		};

		LanguageInput = Widget;
	}

	/* ------------------------------------------------------------ ui */

	function fileTitleOf( tr ) {
		var link = tr.querySelector( '.TablePager_col_img_name a[title^="File:"]' );
		return link ? link.getAttribute( 'title' ) : null;
	}

	/**
	 * The form for one file, built the first time it is asked for.
	 *
	 * @param {HTMLElement} tr The row it belongs to
	 * @param {string} title Full title, with the File: prefix
	 */
	function RowEditor( tr, title ) {
		this.tr = tr;
		this.title = title;
		this.loaded = false;
		this.$panel = $( '<div>' ).addClass( 'clf-panel' ).hide();
		this.$row = $( '<tr>' ).addClass( 'clf-row' ).append(
			$( '<td>' ).attr( 'colspan', tr.children.length ).append( this.$panel )
		);
		$( tr ).after( this.$row );
	}

	RowEditor.prototype.toggle = function () {
		if ( this.$panel.is( ':visible' ) ) {
			this.$panel.hide();
			return;
		}
		this.$panel.show();
		if ( !this.loaded ) {
			this.load();
		}
	};

	RowEditor.prototype.load = function () {
		var self = this;
		this.loaded = true;
		this.$panel.empty().append( $( '<div>' ).addClass( 'clf-loading' )
			.text( 'Reading ' + this.title + '…' ) );
		// The form is built from the rights as much as from the page, so it
		// waits for both. The rights were asked for when the list was
		// decorated, which leaves this waiting on the page read and nothing
		// else.
		$.when( readPage( this.title ), userPermissions() )
			.then( function ( page, rights ) {
				self.page = page;
				self.rights = rights;
				self.build( page );
			}, function ( code ) {
				self.$panel.empty().append( $( '<div>' ).addClass( 'clf-bad' )
					.text( 'Could not read the page: ' + code ) );
			} );
	};

	RowEditor.prototype.build = function ( page ) {
		var self = this,
			bare = this.title.replace( /^File:/, '' ),
			descriptions = readDescriptions( page.text ),
			// The rename fields, which an account that may not rename does not
			// get. Everything after them is the same for everybody.
			fields = [];

		if ( this.rights.rename ) {
			var redirectNote = this.rights.suppressRedirect ?
				'Renaming leaves a redirect unless you untick it, so nothing ' +
					'that links to the old name breaks.' :
				'Renaming leaves a redirect behind, so nothing that links to ' +
					'the old name breaks.';
			this.fName = new OO.ui.TextInputWidget( { value: bare } );
			this.fReason = new OO.ui.TextInputWidget( {
				value: DEFAULT_MOVE_REASON, disabled: true
			} );
			this.fName.on( 'change', function () {
				var changed = self.fName.getValue().trim() !== bare;
				self.fReason.setDisabled( !changed );
				self.nameField.setNotices( changed ? [ redirectNote ] : [] );
			} );
			this.nameField = new OO.ui.FieldLayout( this.fName, {
				label: 'Name', align: 'top'
			} );
			fields.push( this.nameField, new OO.ui.FieldLayout( this.fReason, {
				label: 'Reason for the rename', align: 'top'
			} ) );
			if ( this.rights.suppressRedirect ) {
				this.keepRedirect = new OO.ui.CheckboxInputWidget( {
					selected: true
				} );
				fields.push( new OO.ui.FieldLayout( this.keepRedirect, {
					label: 'Leave a redirect behind', align: 'inline'
				} ) );
			}
		}

		// A file can say the same thing in six languages and often should, so
		// the form holds as many lines as the page does and can grow another.
		this.descRows = [];
		this.hasDescriptionSlot = !!descriptionSpan( hideMarkup( page.text ).text );
		this.$descList = $( '<div>' ).addClass( 'clf-desc-list' );
		this.addLine = new OO.ui.ButtonWidget( {
			label: 'Add a description', icon: 'add', framed: false,
			classes: [ 'clf-add-desc' ]
		} );
		this.addLine.on( 'click', function () {
			self.addDescription( '', '', true );
		} );
		var descBox = new OO.ui.Widget( { classes: [ 'clf-desc-box' ] } );
		descBox.$element.append( this.$descList, this.addLine.$element );
		this.descField = new OO.ui.FieldLayout( descBox, {
			label: 'Description', align: 'top',
			help: 'The description on the file page, inside ' +
				'{{Information}}, one line per language. The "Description" ' +
				'column of this table is the upload comment, which nothing ' +
				'can edit.'
		} );

		this.fCats = new mw.widgets.CategoryMultiselectWidget( {
			api: new mw.Api(), $overlay: overlay || true
		} );
		this.fCats.setValue( readCategories( page.text ) );

		// What the page said when it was opened. "Edited" means the user
		// changed one of these, NOT that the writer would produce different
		// bytes: a description stored as {{pt-br|text}} comes back out as
		// {{pt-br|1=text}}, which is safer and is still not a change anybody
		// asked for. Comparing values instead of bytes is what stops an
		// untouched row from claiming it has unsaved work.
		this.original = {
			name: bare,
			descriptions: descriptionKey( descriptions ),
			categories: JSON.stringify( readCategories( page.text ) )
		};

		// The toolbar's count is this question asked of every open row, so it
		// has to be asked again whenever any of them changes. The description
		// lines wire themselves up as they are built.
		[ this.fName, this.fCats ].filter( Boolean ).forEach( function ( widget ) {
			widget.on( 'change', refreshGlobalSave );
		} );

		this.save = new OO.ui.ButtonWidget( {
			label: 'Save', flags: [ 'primary', 'progressive' ]
		} );
		this.save.on( 'click', function () {
			self.saveNow();
		} );
		this.cancel = new OO.ui.ButtonWidget( { label: 'Close', framed: false } );
		this.cancel.on( 'click', function () {
			self.$panel.hide();
		} );
		this.status = new OO.ui.LabelWidget( { label: '' } );
		this.status.$element.addClass( 'clf-status' );

		this.$panel.empty().append( new OO.ui.FieldsetLayout( {
			classes: [ 'clf-fields' ],
			items: fields.concat( [
				this.descField,
				new OO.ui.FieldLayout( this.fCats, {
					label: 'Categories', align: 'top'
				} )
			] )
		} ).$element );
		this.$panel.append( $( '<div>' ).addClass( 'clf-actions' ).append(
			this.save.$element, this.cancel.$element, this.status.$element
		) );

		descriptions.forEach( function ( d ) {
			self.addDescription( d.lang, d.text );
		} );
		if ( !this.hasDescriptionSlot ) {
			// Nowhere to put one. Saying so beats an empty box that swallows
			// whatever is typed into it.
			this.addLine.setDisabled( true );
			this.descField.setNotices( [ 'The first template on this page has ' +
				'no description parameter, so there is nowhere here to write ' +
				'one. The name and the categories still work.' ] );
		} else if ( !descriptions.length ) {
			this.addDescription( mw.config.get( 'wgUserLanguage' ) || 'en', '' );
		} else {
			this.updateDescriptionNotes();
		}
	};

	/**
	 * One more description on this file, in a language of its own.
	 *
	 * @param {string} lang
	 * @param {string} text
	 * @param {boolean} [focus] Put the cursor in the new language box
	 * @return {Object} The line that was added
	 */
	RowEditor.prototype.addDescription = function ( lang, text, focus ) {
		var self = this,
			entry = {};
		entry.lang = LanguageInput ?
			new LanguageInput( {
				value: lang, classes: [ 'clf-lang' ], placeholder: 'code',
				preferred: this.preferredLanguages()
			} ) :
			new OO.ui.TextInputWidget( { value: lang, classes: [ 'clf-lang' ] } );
		entry.text = new OO.ui.MultilineTextInputWidget( {
			value: text, rows: 3, autosize: true
		} );
		entry.remove = new OO.ui.ButtonWidget( {
			icon: 'trash', framed: false, title: 'Take this description off'
		} );
		entry.remove.on( 'click', function () {
			self.removeDescription( entry );
		} );
		entry.$line = $( '<div>' ).addClass( 'clf-desc-line' ).append(
			entry.lang.$element, entry.text.$element, entry.remove.$element
		);
		[ entry.lang, entry.text ].forEach( function ( widget ) {
			widget.on( 'change', function () {
				self.updateDescriptionNotes();
				refreshGlobalSave();
			} );
		} );
		this.descRows.push( entry );
		this.$descList.append( entry.$line );
		if ( focus ) {
			entry.lang.focus();
		}
		return entry;
	};

	/** Take one description line off the form. */
	RowEditor.prototype.removeDescription = function ( entry ) {
		this.descRows = this.descRows.filter( function ( other ) {
			return other !== entry;
		} );
		entry.$line.remove();
		this.updateDescriptionNotes();
		refreshGlobalSave();
	};

	/**
	 * What the description lines say now, in the order they are shown.
	 *
	 * @return {Object[]} { lang, text }
	 */
	RowEditor.prototype.descriptions = function () {
		return ( this.descRows || [] ).map( function ( entry ) {
			return {
				lang: entry.lang.getCode ? entry.lang.getCode() :
					entry.lang.getValue().trim().toLowerCase(),
				text: entry.text.getValue().trim()
			};
		} );
	};

	/**
	 * The codes an empty language box should offer first. The ones this file
	 * already uses, then the ones this reader is likely to write in.
	 *
	 * @return {string[]}
	 */
	RowEditor.prototype.preferredLanguages = function () {
		return ( this.descRows || [] ).map( function ( entry ) {
			return entry.lang.getValue().trim().toLowerCase();
		} ).concat( [
			mw.config.get( 'wgUserLanguage' ), mw.config.get( 'wgContentLanguage' )
		] ).concat( MAJOR_LANGUAGES ).filter( Boolean );
	};

	/** Say what is odd about the description lines, without refusing them. */
	RowEditor.prototype.updateDescriptionNotes = function () {
		if ( !this.descField || !this.hasDescriptionSlot ) {
			return;
		}
		this.descField.setNotices( descriptionNotes( this.descriptions() ) );
	};

	/** Say something in the row's own status line. */
	RowEditor.prototype.say = function ( text, kind ) {
		this.status.setLabel( text );
		this.status.$element.removeClass( 'clf-bad clf-ok' )
			.addClass( kind ? 'clf-' + kind : '' );
	};

	/**
	 * What this row would save, or null when it would save nothing.
	 *
	 * The single place that decides what "edited" means, so the row's own Save
	 * and the one that saves the lot cannot disagree about it, and so the
	 * count in the toolbar is the same question, asked cheaply.
	 *
	 * @return {Object|null} { bare, wanted, text, descriptions, changedPage }
	 */
	RowEditor.prototype.pending = function () {
		if ( !this.page || !this.fCats ) {
			return null;                     // never opened, so never edited
		}
		var bare = this.title.replace( /^File:/, '' ),
			// No name field means no right to a rename, and a file that keeps
			// the name it has.
			wanted = this.fName ? this.fName.getValue().trim() : bare,
			descriptions = this.descriptions(),
			cats = this.fCats.getValue(),
			untouched = this.original &&
				wanted === this.original.name &&
				descriptionKey( descriptions ) === this.original.descriptions &&
				JSON.stringify( cats ) === this.original.categories;
		if ( untouched ) {
			return null;
		}
		var text = writeCategories(
			writeDescriptions( this.page.text, descriptions ), cats
		);
		if ( text === this.page.text && wanted === bare ) {
			return null;
		}
		return { bare: bare, wanted: wanted, text: text,
			descriptions: descriptions, changedPage: text !== this.page.text };
	};

	/** Saved, so get out of the way and say so where it will be seen. */
	RowEditor.prototype.finish = function ( message ) {
		var self = this;
		// The page and the values it was compared against are the version
		// BEFORE this save, so they go with the panel. Keeping them had the
		// row going on reporting work that was already written: the toolbar
		// stayed at "Save 1 edited file" and leaving the page asked to
		// confirm. The row reads itself again if it is reopened.
		this.loaded = false;
		this.page = null;
		this.original = null;
		mw.notify( message );
		this.$panel.hide();
		$( this.tr ).addClass( 'clf-just-saved' );
		setTimeout( function () {
			$( self.tr ).removeClass( 'clf-just-saved' );
		}, 2500 );
		refreshGlobalSave();
	};

	/**
	 * Write this row's changes.
	 *
	 * Resolves either way, with whether it worked: the caller saving forty rows
	 * must not stop at the first one Commons refuses.
	 *
	 * @return {jQuery.Promise} resolving to true when it was saved
	 */
	RowEditor.prototype.saveNow = function () {
		var self = this,
			job = this.pending();
		if ( !job ) {
			return $.Deferred().resolve( true ).promise();
		}
		var problem = renameProblem( job.wanted, job.bare ) ||
			descriptionProblem( job.descriptions );
		if ( problem ) {
			this.$panel.show();
			this.say( problem, 'bad' );
			return $.Deferred().resolve( false ).promise();
		}
		this.save.setDisabled( true );
		this.say( 'Saving…' );

		// The page edit goes FIRST, while the title it was read from still
		// exists. Renaming first would leave the edit writing to a redirect.
		var chain = $.Deferred().resolve().promise();
		if ( job.changedPage ) {
			chain = chain.then( function () {
				return savePage( self.title, job.text,
					'Description and categories edited from [[Special:ListFiles]] ' +
					'(via [[User:Wilfredor/commons-listfiles-editor.js|listfiles-editor]])',
					self.page );
			} );
		}
		if ( job.wanted !== job.bare ) {
			chain = chain.then( function () {
				return moveFile( self.title, 'File:' + job.wanted,
					self.fReason.getValue().trim() || DEFAULT_MOVE_REASON,
					// No box to untick means the redirect is left, which is
					// what Commons would do with the request anyway.
					!self.keepRedirect || self.keepRedirect.isSelected() );
			} ).then( function () {
				self.title = 'File:' + job.wanted;
				var link = self.tr.querySelector( '.TablePager_col_img_name a' );
				if ( link ) {
					link.textContent = job.wanted;
					link.setAttribute( 'title', self.title );
					link.setAttribute( 'href', mw.util.getUrl( self.title ) );
				}
			} );
		}

		return chain.then( function () {
			self.save.setDisabled( false );
			self.finish( 'Saved ' + job.wanted );
			return true;
		}, function ( code, result ) {
			// A failure keeps the form open on purpose. It holds the only copy
			// of what was typed.
			self.save.setDisabled( false );
			self.$panel.show();
			self.say( 'Failed: ' + code +
				( result && result.error ? ', ' + result.error.info : '' ), 'bad' );
			return $.Deferred().resolve( false ).promise();
		} );
	};

	/* ------------------------------------------------- the whole list */

	function eachRow( fn ) {
		Array.prototype.forEach.call(
			document.querySelectorAll( 'table.listfiles tbody tr' ),
			function ( tr ) {
				if ( tr.classList.contains( 'clf-row' ) ) {
					return;                  // one of ours
				}
				var title = fileTitleOf( tr );
				if ( title ) {
					fn( tr, title );
				}
			}
		);
	}

	/**
	 * Every row that has something waiting to be written.
	 *
	 * @return {Object[]} RowEditors
	 */
	function editedRows() {
		return Object.keys( rows ).map( function ( title ) {
			return rows[ title ].editor;
		} ).filter( function ( editor ) {
			return editor.pending();
		} );
	}

	var globalSave = null;

	function refreshGlobalSave() {
		if ( !globalSave ) {
			return;
		}
		var count = editedRows().length;
		globalSave.toggle( count > 0 );
		globalSave.setLabel( 'Save ' + plural( count, 'edited file' ) );
	}

	/**
	 * Write every row that was edited, one after another.
	 *
	 * Sequential, and it does NOT stop at the first refusal. Forty rows saved
	 * except one is a result the user can act on, while "it stopped somewhere"
	 * is not. Each row reports for itself; the ones that failed stay open with
	 * the reason in them.
	 *
	 * @param {Function} onProgress
	 * @return {jQuery.Promise} resolving to how many failed
	 */
	function saveEveryRow( onProgress ) {
		var todo = editedRows(),
			failed = 0,
			done = 0;
		return todo.reduce( function ( chain, editor ) {
			return chain.then( function () {
				return editor.saveNow().then( function ( ok ) {
					done++;
					if ( !ok ) {
						failed++;
					}
					onProgress( done, todo.length, editor.title );
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			refreshGlobalSave();
			return failed;
		} );
	}

	function tickedTitles() {
		return Object.keys( rows ).filter( function ( title ) {
			return rows[ title ].check && rows[ title ].check.isSelected();
		} );
	}

	/**
	 * Add or remove one category across the files given.
	 *
	 * One page at a time on purpose. This is somebody's watchlist and somebody
	 * else's recent changes, and forty simultaneous edits from a script read as
	 * a bot that was not asked for.
	 *
	 * A file that fails is reported and the next one goes ahead. The chain of
	 * promises this used to be did not. jQuery's fail() hands back the promise
	 * it was given, refused, so the first refusal skipped every file after it
	 * and the buttons were never enabled again. Written with await since
	 * 28 November 2026, at Nux's suggestion, which makes the order plain.
	 * await takes a jQuery promise as it takes any other, and a refusal comes
	 * out of it as the error code.
	 *
	 * @param {string[]} titles
	 * @param {string} category
	 * @param {boolean} remove
	 * @param {Function} onProgress
	 * @return {Promise} resolving to the files that failed, with the reason
	 */
	async function categoriseAll( titles, category, remove, onProgress ) {
		var summary = ( remove ? 'Removing [[Category:' : 'Adding [[Category:' ) +
				category + ']] (via ' +
				'[[User:Wilfredor/commons-listfiles-editor.js|listfiles-editor]])',
			failed = [];
		for ( var i = 0; i < titles.length; i++ ) {
			var title = titles[ i ],
				what;
			try {
				var page = await readPage( title ),
					change = categoryChange( page.text, category, remove );
				if ( change.skip ) {
					what = change.skip;
				} else {
					await savePage( title, change.text, summary, page );
					what = remove ? 'removed' : 'added';
				}
			} catch ( code ) {
				failed.push( title + ': ' + code );
				what = 'failed';
			}
			onProgress( i + 1, titles.length, title, what );
		}
		return failed;
	}

	function buildToolbar() {
		var input = new mw.widgets.CategoryMultiselectWidget( {
				api: new mw.Api(), $overlay: overlay || true
			} ),
			add = new OO.ui.ButtonWidget( {
				label: 'Add to the ticked files', icon: 'add', flags: [ 'progressive' ]
			} ),
			drop = new OO.ui.ButtonWidget( {
				label: 'Remove from them', icon: 'subtract', flags: [ 'destructive' ]
			} ),
			all = new OO.ui.ButtonWidget( { label: 'Tick all', framed: false } ),
			status = new OO.ui.LabelWidget( { label: '' } );

		// Editing ten rows and pressing Save ten times is the thing this
		// script was supposed to end, not reproduce one level up. The row's own
		// Save stays for the file you came to fix; this one is for the session.
		globalSave = new OO.ui.ButtonWidget( {
			label: 'Save 0 edited files', icon: 'check', flags: [ 'primary', 'progressive' ]
		} );
		globalSave.toggle( false );
		globalSave.on( 'click', function () {
			globalSave.setDisabled( true );
			saveEveryRow( function ( done, total, title ) {
				status.setLabel( done + '/' + total + '  ' +
					title.replace( /^File:/, '' ) );
			} ).then( function ( failed ) {
				globalSave.setDisabled( false );
				status.setLabel( failed ?
					plural( failed, 'file' ) + ' could not be saved; ' +
						'those rows are still open with the reason in them' :
					'All saved.' );
			} );
		} );

		function run( remove ) {
			var names = input.getValue(),
				titles = tickedTitles();
			if ( !names.length ) {
				status.setLabel( 'Name a category first.' );
				return;
			}
			if ( !titles.length ) {
				status.setLabel( 'Tick the files it should apply to.' );
				return;
			}
			add.setDisabled( true );
			drop.setDisabled( true );
			categoriseAll( titles, names[ 0 ], remove, function ( done, total, title, what ) {
				status.setLabel( done + '/' + total + '  ' +
					title.replace( /^File:/, '' ) + ', ' + what );
			} ).then( function ( failed ) {
				add.setDisabled( false );
				drop.setDisabled( false );
				status.setLabel( failed.length ?
					plural( failed.length, 'file' ) + ' failed: ' + failed.join( '; ' ) :
					'Done.' );
			} );
		}

		add.on( 'click', function () {
			run( false );
		} );
		drop.on( 'click', function () {
			run( true );
		} );
		all.on( 'click', function () {
			var target = tickedTitles().length !== Object.keys( rows ).length;
			Object.keys( rows ).forEach( function ( title ) {
				rows[ title ].check.setSelected( target );
			} );
			// A range has to start from a box somebody clicked.
			lastTicked = null;
		} );

		var bar = $( '<div>' ).addClass( 'clf-toolbar' ).append(
			$( '<span>' ).addClass( 'clf-toolbar-label' )
				.text( 'A category, for every ticked file:' ),
			input.$element, add.$element, drop.$element, all.$element,
			globalSave.$element, status.$element
		);
		$( 'table.listfiles' ).before( bar );
	}

	function plural( n, word ) {
		return n + ' ' + word + ( n === 1 ? '' : 's' );
	}

	/**
	 * What the pencil promises, which is a rename only once the wiki has said
	 * this account may rename. Until the rights arrive it promises the part
	 * that is true of everybody, and gains the rest when they do.
	 *
	 * @return {string}
	 */
	function pencilTitle() {
		return permissions && permissions.rename ?
			'Rename, describe and categorise it here' :
			'Describe and categorise it here';
	}

	function decorate() {
		eachRow( function ( tr, title ) {
			if ( rows[ title ] ) {
				return;
			}
			var editor = new RowEditor( tr, title ),
				check = new OO.ui.CheckboxInputWidget(),
				button = new OO.ui.ButtonWidget( {
					icon: 'edit', framed: false,
					title: pencilTitle()
				} );
			button.on( 'click', function () {
				editor.toggle();
			} );
			// Ticking forty boxes one at a time is the other half of the work
			// this script exists to end. Tick one, shift-click another, and
			// every row between them takes the state of the box just clicked,
			// which is what every file manager and every mail client does.
			check.$input.on( 'click', function ( e ) {
				var index = order.indexOf( title );
				if ( e.shiftKey && lastTicked !== null && lastTicked !== index ) {
					// The box is already in its new state by the time a click
					// handler runs, so this is the state the range takes.
					tickRange( lastTicked, index, !!this.checked );
					// A shift-click across a table also selects the text in
					// it, which looks like something went wrong.
					if ( window.getSelection ) {
						window.getSelection().removeAllRanges();
					}
				}
				lastTicked = index;
			} );
			var cell = tr.querySelector( '.TablePager_col_img_name' );
			if ( cell ) {
				$( cell ).prepend( check.$element, button.$element );
			}
			rows[ title ] = { editor: editor, check: check, button: button };
			order.push( title );
		} );
	}

	/**
	 * Every box from one row to another takes the same state.
	 *
	 * @param {number} from Row index
	 * @param {number} to Row index
	 * @param {boolean} state
	 */
	function tickRange( from, to, state ) {
		var start = Math.min( from, to ),
			end = Math.max( from, to ),
			i;
		for ( i = start; i <= end; i++ ) {
			if ( rows[ order[ i ] ] ) {
				rows[ order[ i ] ].check.setSelected( state );
			}
		}
	}

	var CSS = [
		'.clf-overlay{position:absolute;top:0;left:0;z-index:100}',
		'.clf-toolbar{display:flex;gap:.5em;align-items:center;flex-wrap:wrap;' +
			'margin:.6em 0;padding:.5em;border:1px solid var(--border-color-base,#c8ccd1);' +
			'border-radius:2px}',
		'.clf-toolbar-label{font-weight:bold}',
		'.clf-toolbar .oo-ui-widget{max-width:28em}',
		'.clf-panel{padding:.6em 0}',
		'.clf-fields{max-width:52em}',
		'.clf-desc-line{display:flex;gap:.5em;align-items:flex-start;' +
			'margin-bottom:.4em}',
		'.clf-desc-line .clf-lang{flex:0 0 8em}',
		'.clf-desc-line .oo-ui-multilineTextInputWidget{flex:1 1 auto}',
		'.clf-desc-box{display:block}',
		'.clf-add-desc{margin-top:.2em}',
		'.clf-actions{display:flex;gap:.6em;align-items:center;margin-top:.5em}',
		'.clf-status{font-size:.9em}',
		'.clf-ok{color:#14866d}',
		'.clf-bad{color:#bf3c2c}',
		'.clf-note{font-size:.9em;color:#54595d;margin:.3em 0}',
		'.clf-loading{color:#54595d}',
		'.clf-just-saved{background:#d5fdf4;transition:background 1s ease-out}',
		'table.listfiles .TablePager_col_img_name .oo-ui-buttonWidget{margin-right:.3em}'
	].join( '\n' );

	/* --------------------------------------------------------- boot */

	// The helpers are exported under Node so the tests can reach them.
	// ResourceLoader gives a gadget a module object as well, so having one
	// does not mean Node, and the start-up below goes on. Found on 2026-11-11,
	// getting the script ready to be a gadget: it stopped here, and as a
	// gadget it would have done nothing at all. Only the lack of mw stops it.
	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			hideMarkup: hideMarkup,
			splitParams: splitParams,
			firstTemplate: firstTemplate,
			descriptionSpan: descriptionSpan,
			readDescriptions: readDescriptions,
			writeDescriptions: writeDescriptions,
			descriptionKey: descriptionKey,
			descriptionProblem: descriptionProblem,
			descriptionNotes: descriptionNotes,
			isLanguageCode: isLanguageCode,
			matchLanguages: matchLanguages,
			readCategories: readCategories,
			writeCategories: writeCategories,
			categoryChange: categoryChange,
			renameProblem: renameProblem,
			renamePermissions: renamePermissions
		};
	}

	if ( typeof mw === 'undefined' ) {
		return;
	}
	// Loaded twice, from common.js and from a gadget, or by a second
	// mw.loader.load, this would build a second toolbar and a second button in
	// every row. Measured while testing: four loads, four toolbars.
	if ( window.commonsListFilesEditorLoaded ) {
		return;
	}
	window.commonsListFilesEditorLoaded = true;
	var special = mw.config.get( 'wgCanonicalSpecialPageName' );
	if ( special !== 'Listfiles' && special !== 'ListFiles' &&
		special !== 'MyUploads' ) {
		return;
	}
	if ( mw.config.get( 'wgUserName' ) === null ) {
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
			build();
		} );
	}

	// A tab that is not being rendered never runs requestAnimationFrame, and
	// MediaWiki flushes its stylesheets from inside one, so an icon module can
	// sit in 'executing' for ever and mw.loader.using() never resolves.
	// Measured on 2026-08-25 in a background tab. Three icon modules stuck,
	// no toolbar, no error. Opening a file list in a background tab is
	// ordinary, so the load is tried again the moment the tab is looked at.
	document.addEventListener( 'visibilitychange', function () {
		if ( !document.hidden ) {
			startUi();
		}
	} );
	startUi();

	function build() {
		api = new mw.Api( {
			parameters: {
				assert: 'user', assertuser: mw.config.get( 'wgUserName' )
			}
		} );
		mw.util.addCSS( CSS );
		overlay = $( '<div>' ).addClass( 'clf-overlay' ).appendTo( document.body );
		defineLanguageInput();
		if ( !document.querySelector( 'table.listfiles' ) ) {
			return;
		}
		console.info( '[listfiles-editor] build ' + SCRIPT_VERSION + ', ready' );
		buildToolbar();
		decorate();
		// The list is usable before the wiki has answered, and the pencil is
		// written again when it does.
		userPermissions().then( function () {
			Object.keys( rows ).forEach( function ( title ) {
				rows[ title ].button.setTitle( pencilTitle() );
			} );
		} );
		// Editing is batched now, so leaving the page can throw work away. The
		// browser only allows this warning when there IS something to lose.
		window.addEventListener( 'beforeunload', function ( e ) {
			if ( editedRows().length ) {
				e.preventDefault();
				e.returnValue = '';
			}
		} );
	}
}() );
// </nowiki>
