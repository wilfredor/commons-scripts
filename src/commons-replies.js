// [[Category:User scripts by Wilfredor|commons-replies]] <nowiki>
/**
 * Commons replies, the answers to what you wrote, until you deal with them.
 *
 * Why this exists
 * ---------------
 * The bell at the top of the page only knows about a reply when somebody pings
 * you or when you are subscribed to the topic. Measured on one busy account
 * over eleven weeks, 64 comments were written underneath one of its own and
 * the bell rang for 13 of them. Three things are behind that, and none of them
 * is a setting that covers the rest.
 *
 * - A topic subscription needs a level 2 heading. Featured picture
 *   candidates, valued image candidates and deletion requests are written
 *   under level 3, so nobody can be subscribed to them at all.
 * - A quality image review is written inside a gallery caption, where
 *   DiscussionTools does not see a signature, so for it no comment was made.
 * - Everything else depends on being subscribed, which is off by default on
 *   older accounts.
 *
 * So this does not listen to the bell. It finds the pages you commented on
 * from your own contributions, asks which of them changed, reads those, and
 * works out what was said after you.
 *
 * What it writes
 * --------------
 * Nothing on the wiki. It reads, and it keeps what it found in this browser.
 *
 * What it does not do
 * -------------------
 * It runs while a Commons page is open, because that is when a user script
 * runs. With no tab open nothing is checked and nothing is announced, and the
 * next page opened catches up.
 */
( function () {
	'use strict';

	var MODULES = [ 'mediawiki.api', 'mediawiki.util', 'mediawiki.storage' ],
		MINUTE = 60000,
		DAY = 24 * 60 * MINUTE,
		// How far back a conversation is followed. Most talk pages here
		// archive within the month, and a reply older than that is no longer
		// a conversation anybody is waiting in.
		WINDOW = 30 * DAY,
		// One round is a query for your contributions and one per fifty pages,
		// then a reading of each page that changed.
		EVERY = 3 * MINUTE,
		// The quality image list is 200 KB of wikitext and changes every few
		// minutes, so it is read less often than the rest.
		QIC_EVERY = 15 * MINUTE,
		// Told to slow down, it stays quiet for this long.
		PAUSE = 10 * MINUTE,
		// A talk page of 250 KB that nobody archives can take the wiki longer
		// than it allows itself, and then no waiting helps. It gets a minute,
		// is left for half a day, and the others go on. The panel names it,
		// since an answer on it would be missed.
		PATIENCE = MINUTE,
		LATER = DAY / 2,
		BATCH = 50,
		// Pages read at the same time. The API etiquette asks for no more
		// than three requests at once, and the first round has many.
		READERS = 2,
		// Comments kept for each thread. The newest are the ones shown, and
		// this all lives in five megabytes shared with every other script.
		KEEP = 12,
		SNIPPET = 160,
		QIC_PAGE = 'Commons:Quality images candidates/candidate list',
		// Talk namespaces, and Commons: itself, where the boards and the
		// candidate pages are.
		NAMESPACES = '1|3|4|5|7|9|11|13|15|101',
		COMMENT_TAG = 'discussiontools-added-comment',
		// Pages of votes. Somebody else's nomination that you voted on is not
		// a conversation of yours, so on these only what is addressed to you
		// counts, unless the nomination is your own.
		VOTING = /^Commons:(?:Featured picture|Valued image|Featured media) candidates\//,
		DELETION = /^Commons:(?:Deletion|Undeletion) requests\/(?!\d{4}\/|Archive)/,
		// Lists and logs that a comment is never written on, though the tag
		// says otherwise because transcluded lines look like one.
		NOT_TALK = /\/candidate list$|\/Log\/|\/Archive(?:s|\b|_)|\/chronological/,
		// What closing a nomination leaves in the edit summary. None of it is
		// taking part in the discussion.
		HOUSEKEEPING = /^(?:Close |Confirming FPCBot|Added candidate archive|Pointing the gallery|Removed |Adding )/,
		// A notice posted by a script, which nobody is expected to answer. If
		// somebody does answer it the reply is still found.
		BY_TOOL = /\(via \[\[/,
		// QICbot, FPCBot, "Some bot" and "Deletion Notification Bot 2", but not
		// Talbot or Abbot.
		BOT = /(?:[A-Z]b|B|\bb)ot[\s\d]*$|^MediaWiki message delivery$|^CommonsDelinker$/,
		MONTHS = { January: 0, February: 1, March: 2, April: 3, May: 4, June: 5,
			July: 6, August: 7, September: 8, October: 9, November: 10,
			December: 11 };

	/* ------------------------------------------------------ reading text */

	// The attribute part matters. Parsoid keeps the source of a template in an
	// attribute, and that source may well hold a ">". A tag that breaks the
	// line leaves a space behind and a link does not, or every name that is
	// followed by a comma comes out with a gap before it.
	function plainText( html ) {
		return String( html || '' )
			.replace( /<style[\s\S]*?<\/style>/gi, '' )
			.replace( /<\/?(?:p|div|br|hr|li|[uod]l|d[dt]|t[rdh]|table|h\d|blockquote)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, ' ' )
			.replace( /<(?:"[^"]*"|'[^']*'|[^'">])*>/g, '' )
			.replace( /&nbsp;|&#160;/g, ' ' )
			.replace( /&lt;/g, '<' )
			.replace( /&gt;/g, '>' )
			.replace( /&quot;/g, '"' )
			.replace( /&#0?39;|&apos;/g, '\'' )
			.replace( /&amp;/g, '&' )
			.replace( /\s+/g, ' ' )
			.trim();
	}

	// What somebody wrote, for the list. A greeting card with the signature in
	// the middle leaves its lower half to whoever answers below, so an answer
	// that opens with a box is quoted from where the box ends.
	function quoteOf( html ) {
		var rest = /^\s*<(?:div|table|figure|center)\b/i.test( html ) &&
			plainText( html.replace( /^[\s\S]*<\/(?:div|table|figure|center)>/i, '' ) );
		return shorten( /[^\W_]|[^\x00-\x7f]{2}/.test( rest || '' ) ? rest : plainText( html ) )
			// The dash that led to the signature.
			.replace( /[\s\u2013\u2014-]+$/, '' );
	}

	function shorten( text ) {
		return text.length > SNIPPET ?
			text.slice( 0, SNIPPET ).replace( /\s+\S*$/, '' ) + '…' : text;
	}

	function decoded( text ) {
		try {
			return decodeURIComponent( text );
		} catch ( e ) {
			// A stray percent sign in a link is not worth losing a page for.
			return text;
		}
	}

	// Whether a comment links to somebody's user page, which is what a ping is.
	function linksTo( html, name ) {
		var re = /href=(?:"([^"]*)"|'([^']*)')/g, m, target,
			want = name.replace( / /g, '_' );
		while ( ( m = re.exec( html || '' ) ) ) {
			target = decoded( ( m[ 1 ] || m[ 2 ] || '' ).replace( /&amp;/g, '&' ) )
				.replace( / /g, '_' )
				.replace( /^(?:\.\/|\/wiki\/|(?:https?:)?\/\/commons\.wikimedia\.org\/wiki\/)/, '' )
				.replace( /[?#].*$/, '' );
			if ( target === 'User:' + want || target === 'User_talk:' + want ) {
				return true;
			}
		}
		return false;
	}

	function isBot( name ) {
		return BOT.test( name || '' );
	}

	// A vote in favour of your own nomination is good news rather than a
	// question, so it goes with the news. One that asks for something does not.
	function isPlainSupport( text ) {
		return /^\W*(?:(?:weak|strong)\s+)?support\b/i.test( text ) &&
			!/\?|\b(?:please|could you|can you|would you)\b/i.test( text );
	}

	// The archiver writes the result into the heading, and until then into a
	// comment. Whatever was being discussed there is over, and the bots tell
	// the nominator how it ended.
	function isClosed( thread ) {
		return /,\s*(?:not featured|featured|delisted|not delisted|kept|withdrawn)\s*$/i.test( thread.title ) ||
			thread.comments.some( function ( c ) {
				return /^\W*Confirmed results\b/i.test( plainText( c.html ) );
			} );
	}

	/* ------------------------------------------------- which pages to read */

	function isOwnTalk( title, me ) {
		return title === 'User talk:' + me;
	}

	/**
	 * Whether an edit of yours means the page holds a conversation of yours.
	 *
	 * The tag is put on by the wiki whatever the comment was written with,
	 * but only under a level 2 heading, so votes and deletion requests have
	 * to be recognised by where they are.
	 */
	function followsFrom( edit, me ) {
		var title = edit.title;
		if ( title === QIC_PAGE || NOT_TALK.test( title ) ||
			title.indexOf( 'User talk:' + me + '/' ) === 0 ) {
			return false;
		}
		if ( ( edit.tags || [] ).indexOf( COMMENT_TAG ) >= 0 ) {
			return true;
		}
		return ( VOTING.test( title ) || DELETION.test( title ) ) &&
			!HOUSEKEEPING.test( edit.comment || '' );
	}

	// Newest first in, one entry for each page out.
	function pagesFrom( edits, me ) {
		var out = {};
		edits.forEach( function ( edit ) {
			var page;
			if ( !followsFrom( edit, me ) ) {
				return;
			}
			page = out[ edit.title ];
			if ( !page ) {
				page = out[ edit.title ] = { mine: edit.timestamp, myRev: edit.revid, tool: true };
			}
			if ( edit.timestamp > page.mine ) {
				page.mine = edit.timestamp;
				page.myRev = edit.revid;
			}
			if ( !BY_TOOL.test( edit.comment || '' ) ) {
				page.tool = false;
			}
		} );
		return out;
	}

	/* --------------------------------------------------- reading a thread */

	/**
	 * The threads of a page, each as a flat list in reading order.
	 *
	 * A heading inside another is listed twice, once in its parent and once
	 * by itself, so the second is skipped. A level 1 heading is a part of the
	 * page rather than a thread, and what is under it is taken separately.
	 */
	function threadsOf( items ) {
		var seen = {}, out = [];

		function gather( node, parents, list, headingsToo ) {
			( node.replies || [] ).forEach( function ( item ) {
				if ( item.type === 'heading' ) {
					if ( headingsToo ) {
						seen[ item.id ] = true;
						gather( item, [], list, true );
					}
					return;
				}
				list.push( {
					id: item.id,
					author: item.author,
					ts: item.timestamp,
					html: item.html || '',
					parents: parents
				} );
				gather( item, parents.concat( [ item.id ] ), list, headingsToo );
			} );
		}

		items.forEach( function ( heading ) {
			var list = [], level = heading.headingLevel;
			if ( seen[ heading.id ] ) {
				return;
			}
			gather( heading, [], list, level >= 2 );
			if ( list.length ) {
				out.push( {
					name: heading.name && heading.name !== 'h-' ? heading.name : heading.id,
					title: plainText( heading.html ),
					anchor: heading.id,
					comments: list
				} );
			}
		} );
		return out;
	}

	/**
	 * What is still open in one thread, or null when nothing is.
	 *
	 * @param {Object} thread As threadsOf() gives it
	 * @param {Object} opts
	 * @param {string} opts.me
	 * @param {string} opts.page
	 * @param {string} opts.since Older comments than this are left alone
	 * @return {Object|null}
	 */
	function openIn( thread, opts ) {
		var me = opts.me, byId = {}, mine = [], pend = [], wait = null, first, last,
			own = isOwnTalk( opts.page, me ),
			voting = VOTING.test( opts.page ),
			started = !!thread.comments.length && thread.comments[ 0 ].author === me;

		if ( voting && isClosed( thread ) ) {
			return null;
		}
		thread.comments.forEach( function ( c ) {
			byId[ c.id ] = c;
			if ( c.author === me ) {
				mine.push( c );
				if ( !first || c.ts < first ) {
					first = c.ts;
				}
			}
			if ( !isBot( c.author ) && ( !last || c.ts >= last.ts ) ) {
				last = c;
			}
		} );

		thread.comments.forEach( function ( c ) {
			var parent, underMe, pinged, toMe, answered, text;
			if ( c.author === me || isBot( c.author ) || c.ts < opts.since ) {
				return;
			}
			parent = byId[ c.parents[ c.parents.length - 1 ] ];
			underMe = !!parent && parent.author === me;
			pinged = linksTo( c.html, me );
			toMe = own || underMe || pinged;
			// Only what came after you. A signature carries no seconds, so an
			// answer in the same minute is told apart by hanging under yours.
			if ( !toMe && !( first && c.ts > first ) ) {
				return;
			}
			if ( voting && !toMe && !started ) {
				return;
			}
			text = plainText( c.html );
			if ( voting && ( started || underMe ) && !pinged && isPlainSupport( text ) ) {
				toMe = false;
			} else if ( voting && started ) {
				toMe = true;
			}

			// Answering one person does not answer another who wrote under the
			// same comment, so a later one of yours only counts when it hangs
			// from theirs, stands right beside it, or names them.
			answered = mine.some( function ( m ) {
				if ( m.parents.indexOf( c.id ) >= 0 ) {
					return true;
				}
				if ( m.ts <= c.ts ) {
					return false;
				}
				return !toMe || own || !parent ||
					m.parents[ m.parents.length - 1 ] === parent.id ||
					linksTo( m.html, c.author );
			} );
			if ( !answered ) {
				pend.push( { id: c.id, a: c.author, ts: c.ts, me: toMe ? 1 : 0,
					x: quoteOf( c.html ) } );
			}
		} );

		// A question of yours with nothing after it. Without the question mark
		// this would list every conversation you happened to close.
		if ( !pend.length && !voting && last && last.author === me &&
			last.ts >= opts.since && /[?？؟]/.test( plainText( last.html ) ) ) {
			wait = { id: last.id, ts: last.ts, x: quoteOf( last.html ) };
		}
		if ( !pend.length && !wait ) {
			return null;
		}
		pend.sort( function ( a, b ) {
			return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0;
		} );
		return {
			key: thread.name,
			title: thread.title || opts.page,
			anchor: thread.anchor,
			pend: trimmed( pend ),
			wait: wait
		};
	}

	// Newest first, and what is addressed to you is the last to be dropped.
	function trimmed( pend ) {
		var toMe, rest;
		if ( pend.length <= KEEP ) {
			return pend;
		}
		toMe = pend.filter( function ( p ) {
			return p.me;
		} ).slice( 0, KEEP );
		rest = pend.filter( function ( p ) {
			return !p.me;
		} ).slice( 0, KEEP - toMe.length );
		return toMe.concat( rest ).sort( function ( a, b ) {
			return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0;
		} );
	}

	// Pages where a thread that goes away is over rather than archived. The
	// board of current undeletion requests is one page for everybody and a bot
	// archives it, so it is not one of these.
	function endsWhenGone( page, me ) {
		return isOwnTalk( page, me ) || VOTING.test( page ) ||
			DELETION.test( page ) && !/\/Current requests$/.test( page );
	}

	// Whether a row still has something inside the window.
	function isLive( row, since ) {
		return !!row.pend.length && row.pend[ 0 ].ts >= since ||
			!!row.wait && row.wait.ts >= since;
	}

	/**
	 * The rows of a page after reading it again.
	 *
	 * A thread that is no longer on the page was archived, and an answer
	 * nobody saw is not less unseen for that, so it stays.
	 */
	function rowsOf( threads, before, opts ) {
		var here = {}, rows = [];
		threads.forEach( function ( thread ) {
			var row = openIn( thread, opts );
			here[ thread.name ] = true;
			if ( row ) {
				rows.push( row );
			}
		} );
		if ( !endsWhenGone( opts.page, opts.me ) ) {
			( before || [] ).forEach( function ( row ) {
				if ( !here[ row.key ] && row.pend.length && row.pend[ 0 ].ts >= opts.since ) {
					row.gone = 1;
					rows.push( row );
				}
			} );
		}
		return rows;
	}

	/* ------------------------------------------------ quality image list */

	function stampToIso( stamp ) {
		var m = /^(\d\d):(\d\d), (\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec( stamp );
		return m && MONTHS[ m[ 4 ] ] !== undefined ?
			new Date( Date.UTC( +m[ 5 ], MONTHS[ m[ 4 ] ], +m[ 3 ], +m[ 1 ], +m[ 2 ] ) )
				.toISOString().replace( '.000Z', 'Z' ) : null;
	}

	function wikitextToText( text ) {
		return text
			.replace( /<!--[\s\S]*?-->/g, '' )
			.replace( /<[^>]*>/g, ' ' )
			.replace( /\{\{\s*(?:s|support)\s*\}\}/gi, 'Support' )
			.replace( /\{\{\s*(?:o|oppose)\s*\}\}/gi, 'Oppose' )
			.replace( /\{\{\s*([^{}|]*)[^{}]*\}\}/g, '$1' )
			.replace( /\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1' )
			.replace( /'{2,}/g, '' )
			.replace( /\s+/g, ' ' )
			.replace( /^[\s*:|]+/, '' )
			.replace( /[\s-]+$/, '' );
	}

	// Every signature in a piece of wikitext, with what was written before it.
	function signedParts( text ) {
		var re = /(\d\d:\d\d, \d{1,2} [A-Z][a-z]+ \d{4}) \(UTC\)/g, m, from = 0, out = [],
			chunk, link, links, author, start;
		while ( ( m = re.exec( text ) ) ) {
			chunk = text.slice( from, m.index );
			from = re.lastIndex;
			// The tally the bot reads is signed too, and says nothing.
			if ( /\{\{\s*QICtotal/i.test( chunk ) ) {
				continue;
			}
			links = /\[\[\s*:?\s*User(?:[ _]talk)?\s*:\s*([^\]|#/]+)[^\]]*\]\]/gi;
			author = null;
			start = chunk.length;
			// The signature is the last link. One before it names whoever took
			// the photograph. A signature links the same person twice, the
			// page and the talk page, and the text ends at the first of them.
			while ( ( link = links.exec( chunk ) ) ) {
				if ( author !== link[ 1 ].replace( /_/g, ' ' ).trim() ||
					link.index - start > 200 ) {
					start = link.index;
				}
				author = link[ 1 ].replace( /_/g, ' ' ).trim();
			}
			if ( author ) {
				out.push( { author: author, ts: stampToIso( m[ 1 ] ), raw: chunk,
					text: wikitextToText( chunk.slice( 0, start ) ) } );
			}
		}
		return out.filter( function ( part ) {
			return part.ts;
		} );
	}

	/**
	 * Your nominations and reviews on the quality image list.
	 *
	 * Two shapes, a line in a gallery while a picture waits and a section of
	 * its own once it goes to consensual review. The bot takes a picture off
	 * the list once it is decided, and an objection nobody saw stays here.
	 */
	function qicRows( wikitext, opts, before ) {
		var entries = [], heading = '', current = null, rows = [], here = {};
		wikitext.split( '\n' ).forEach( function ( line ) {
			var m;
			if ( ( m = /^===\s*:?\s*(File:.*?)\s*===\s*$/.exec( line ) ) ) {
				current = { file: m[ 1 ], anchor: m[ 1 ], text: '' };
				entries.push( current );
			} else if ( ( m = /^={1,2}\s*([^=].*?)\s*={1,2}\s*$/.exec( line ) ) ) {
				heading = m[ 1 ];
				current = null;
			} else if ( ( m = /^\s*(?:(?:File|Image):)?([^|[\]{}<>=]+\.\w{3,4})\s*\|(\s*\{\{\/.*)$/i.exec( line ) ) ) {
				// A gallery does without the prefix, and some nominators do.
				current = null;
				entries.push( { file: 'File:' + m[ 1 ].trim(), anchor: heading, text: m[ 2 ] } );
			} else if ( current ) {
				current.text += line + '\n';
			}
		} );
		entries.forEach( function ( entry ) {
			var parts, first = null, lastMine = '', lastAt = -1, nominated, pend = [],
				file = entry.file.replace( /_/g, ' ' ).trim();
			here[ 'qic:' + file ] = true;
			// Cheap test first, since nearly all of the list is not yours.
			if ( entry.text.replace( /_/g, ' ' ).indexOf( ':' + opts.me ) < 0 ) {
				return;
			}
			parts = signedParts( entry.text );
			parts.forEach( function ( part, i ) {
				if ( part.author === opts.me ) {
					first = first === null ? i : first;
					if ( part.ts >= lastMine ) {
						lastMine = part.ts;
						lastAt = i;
					}
				}
			} );
			if ( first === null ) {
				return;
			}
			nominated = first === 0;
			parts.forEach( function ( part, i ) {
				var good;
				if ( i <= first || part.author === opts.me || isBot( part.author ) ||
					part.ts < opts.since || part.ts < lastMine ||
					// No seconds in a signature, so the order on the page decides.
					part.ts === lastMine && i < lastAt ) {
					return;
				}
				good = isPlainSupport( part.text ) || /^good quality\W*$/i.test( part.text );
				// Reviews of a picture you only voted on are somebody else's.
				if ( !nominated && good ) {
					return;
				}
				pend.push( { id: '', a: part.author, ts: part.ts, me: good ? 0 : 1,
					x: shorten( part.text ) } );
			} );
			if ( pend.length ) {
				pend.sort( function ( a, b ) {
					return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0;
				} );
				rows.push( { key: 'qic:' + file, title: file.replace( /^File:/, '' ),
					anchor: entry.anchor.replace( / /g, '_' ), pend: trimmed( pend ), wait: null } );
			}
		} );
		( before || [] ).forEach( function ( row ) {
			if ( !here[ row.key ] && isLive( row, opts.since ) && row.pend.some( function ( p ) {
				return p.me;
			} ) ) {
				row.gone = 1;
				rows.push( row );
			}
		} );
		return rows;
	}

	/* ------------------------------------------------- what is on the list */

	// DiscussionTools names a thread after who started it and when, which two
	// nominations sent off in the same minute share.
	function markKey( page, key ) {
		return page + '#' + key;
	}

	/**
	 * The three lists, out of everything kept.
	 *
	 * @param {Object} pages Title to { rows }
	 * @param {Object} done Thread to { t, m }, dismissed up to a time or muted
	 * @return {Object} replies, news and waiting, newest first
	 */
	function listsOf( pages, done ) {
		var out = { replies: [], news: [], waiting: [] };
		Object.keys( pages ).forEach( function ( page ) {
			( pages[ page ].rows || [] ).forEach( function ( row ) {
				var key = markKey( page, row.key ), mark = done[ key ] || {}, pend, toMe, shown;
				if ( mark.m ) {
					return;
				}
				pend = row.pend.filter( function ( p ) {
					return !mark.t || p.ts > mark.t;
				} );
				if ( pend.length ) {
					toMe = pend.filter( function ( p ) {
						return p.me;
					} );
					shown = toMe.length ? toMe : pend;
					out[ toMe.length ? 'replies' : 'news' ].push( { key: key, page: page,
						title: row.title, anchor: row.anchor, gone: row.gone, count: shown.length,
						others: pend.length - shown.length, last: shown[ 0 ], newest: pend[ 0 ].ts } );
				} else if ( row.wait && ( !mark.t || row.wait.ts > mark.t ) ) {
					out.waiting.push( { key: key, page: page, title: row.title,
						anchor: row.anchor, gone: row.gone, count: 0, others: 0,
						last: row.wait, newest: row.wait.ts } );
				}
			} );
		} );
		Object.keys( out ).forEach( function ( name ) {
			out[ name ].sort( function ( a, b ) {
				return a.last.ts < b.last.ts ? 1 : a.last.ts > b.last.ts ? -1 : 0;
			} );
		} );
		return out;
	}

	// The comments addressed to you that were not there before.
	function arrivals( page, before, after ) {
		var known = {}, out = [];
		( before || [] ).forEach( function ( row ) {
			row.pend.forEach( function ( p ) {
				known[ row.key + p.a + p.ts ] = true;
			} );
		} );
		after.forEach( function ( row ) {
			row.pend.forEach( function ( p ) {
				if ( p.me && !known[ row.key + p.a + p.ts ] ) {
					out.push( { a: p.a, title: row.title, key: markKey( page, row.key ), ts: p.ts } );
				}
			} );
		} );
		return out;
	}

	// The page a thread is on. A candidate page is named after the file, and
	// so is its heading, so the name would be there twice.
	function whereOf( page, title ) {
		var slash = page.indexOf( '/' );
		return slash > 0 && page.slice( slash + 1 ).replace( /^File:/, '' ) ===
			title.replace( /^File:/, '' ) ? page.slice( 0, slash ) : page;
	}

	function ago( ms ) {
		var minutes = Math.max( 0, Math.round( ms / MINUTE ) ), hours, days;
		if ( minutes < 1 ) {
			return 'just now';
		}
		if ( minutes < 60 ) {
			return minutes + ' min ago';
		}
		hours = Math.round( minutes / 60 );
		if ( hours < 24 ) {
			return hours + ( hours === 1 ? ' hour ago' : ' hours ago' );
		}
		days = Math.round( hours / 24 );
		return days + ( days === 1 ? ' day ago' : ' days ago' );
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			plainText: plainText,
			linksTo: linksTo,
			isBot: isBot,
			isPlainSupport: isPlainSupport,
			followsFrom: followsFrom,
			pagesFrom: pagesFrom,
			threadsOf: threadsOf,
			openIn: openIn,
			rowsOf: rowsOf,
			signedParts: signedParts,
			qicRows: qicRows,
			markKey: markKey,
			listsOf: listsOf,
			arrivals: arrivals,
			whereOf: whereOf,
			ago: ago,
			KEEP: KEEP
		};
		return;
	}

	/* ----------------------------------------------------------- the wiki */

	if ( typeof mw === 'undefined' || window.commonsRepliesLoaded ||
		!mw.config.get( 'wgUserName' ) || mw.config.get( 'wgDBname' ) !== 'commonswiki' ) {
		return;
	}
	window.commonsRepliesLoaded = true;

	// Stamped by upload_fpc_scripts.py as it deploys.
	var SCRIPT_VERSION = 'dev',
		ME = mw.config.get( 'wgUserName' ),
		// The account is in the name, for a browser that two people share.
		STATE_KEY = 'commons-replies:' + ME,
		// Kept apart from the rest. A round holds the state for as long as it
		// takes to read the pages, and saving it would undo whatever was
		// dismissed meanwhile, here or in another tab.
		DONE_KEY = 'commons-replies-done:' + ME,
		ALERTS_KEY = 'commons-replies-alerts:' + ME,
		api = null,
		running = false,
		// Also kept here. A browser with no room left stores nothing, and
		// without these it would start over every minute.
		lastRun = 0,
		pausedUntil = 0,
		progress = '',
		problem = '',
		tab = 'replies',
		undo = null,
		$link = null,
		$panel = null;

	function loadState() {
		var state = mw.storage.getObject( STATE_KEY );
		return state && state.v === 1 ? state : { v: 1, checked: 0, pages: {} };
	}

	function store( key, value ) {
		if ( mw.storage.setObject( key, value ) ) {
			return true;
		}
		problem = 'This browser has no room left to remember this.';
		return false;
	}

	function loadDone() {
		return mw.storage.getObject( DONE_KEY ) || {};
	}

	/**
	 * One request. mw.Api rejects with two arguments and await keeps only the
	 * first, which would lose the status that says to slow down.
	 */
	function ask( params, how, patience ) {
		params.formatversion = 2;
		return new Promise( function ( resolve, reject ) {
			api[ how || 'get' ]( params, patience ? { timeout: patience } : {} ).then( resolve, function ( code, data ) {
				var status = data && data.xhr && data.xhr.status,
					error = new Error( String( code ) );
				error.slowDown = code === 'ratelimited' || code === 'maxlag' ||
					status === 429 || status === 503;
				// Either side may be the one to give up.
				error.tooLong = code === 'http' && ( data && data.textStatus === 'timeout' ||
					status >= 500 && status !== 503 );
				error.offline = code === 'http' && !status && !error.tooLong;
				reject( error );
			} );
		} );
	}

	async function myEdits( since ) {
		var edits = [], more = {}, data;
		do {
			data = await ask( Object.assign( { action: 'query', list: 'usercontribs',
				ucuser: ME, ucnamespace: NAMESPACES, uclimit: 'max', ucend: since,
				ucprop: 'ids|title|timestamp|comment|tags' }, more ) );
			edits = edits.concat( data.query.usercontribs );
			more = data.continue;
		} while ( more );
		return edits;
	}

	// The current revision of each page, and nothing for one that is gone or
	// has become a redirect.
	async function currentRevisions( titles ) {
		var out = {}, i, data;
		for ( i = 0; i < titles.length; i += BATCH ) {
			// Posted for its length alone. Fifty titles in Cyrillic are more
			// than an address can hold.
			data = await ask( { action: 'query', prop: 'info',
				titles: titles.slice( i, i + BATCH ) }, 'post' );
			data.query.pages.forEach( function ( page ) {
				if ( !page.missing && !page.invalid && !page.redirect ) {
					out[ page.title ] = page.lastrevid;
				}
			} );
		}
		return out;
	}

	async function readPage( title, page, rev, since ) {
		var data = await ask( { action: 'discussiontoolspageinfo', oldid: rev,
				prop: 'threaditemshtml', threaditemsflags: 'excludesignatures' },
			'get', PATIENCE ),
			before = page.rows;
		page.rows = rowsOf( threadsOf( data.discussiontoolspageinfo.threaditemshtml || [] ),
			before, { me: ME, page: title, since: since } );
		page.rev = rev;
		page.tries = 0;
		delete page.later;
		return arrivals( title, before, page.rows );
	}

	async function readQic( state, now, since ) {
		var page = state.pages[ QIC_PAGE ] || ( state.pages[ QIC_PAGE ] = { rows: [] } ),
			data, latest, before;
		if ( now - ( page.read || 0 ) < QIC_EVERY ) {
			return [];
		}
		data = await ask( { action: 'query', prop: 'revisions', titles: QIC_PAGE,
			rvprop: 'ids|content', rvslots: 'main' } );
		latest = data.query.pages[ 0 ].revisions[ 0 ];
		before = page.rows;
		page.read = now;
		page.rows = qicRows( latest.slots.main.content, { me: ME, since: since }, before );
		return arrivals( QIC_PAGE, before, page.rows );
	}

	/**
	 * One round. Going to another page ends it half way, which on a wiki is
	 * the normal way for a page to end, so everything is stored as it is read
	 * and the next page goes on from there. What was found and not yet
	 * announced is stored with it, or it would be known and never said.
	 *
	 * @return {Promise<Object>} fresh and failure
	 */
	async function round() {
		var state = loadState(), now = Date.now(),
			since = new Date( now - WINDOW ).toISOString().replace( /\.\d+Z$/, 'Z' ),
			queue, found, revisions, edits, read = 0, total, failure = null, fresh, stored;

		// An hour of overlap, because the list of contributions can lag.
		edits = await myEdits( state.edits ?
			new Date( Math.max( now - WINDOW, state.edits - 60 * MINUTE ) ).toISOString() : since );
		found = pagesFrom( edits, ME );
		Object.keys( found ).forEach( function ( title ) {
			var page = state.pages[ title ] || ( state.pages[ title ] = { rows: [] } );
			page.mine = found[ title ].mine;
			page.myRev = found[ title ].myRev;
			page.tool = found[ title ].tool && page.tool !== false;
		} );
		state.pages[ 'User talk:' + ME ] = state.pages[ 'User talk:' + ME ] || { rows: [] };
		if ( edits.some( function ( edit ) {
			return edit.title === QIC_PAGE;
		} ) ) {
			state.qic = now;
		}
		state.edits = now;

		// A page goes when your last comment on it is old, but not while
		// somebody's answer to it is still recent.
		Object.keys( state.pages ).forEach( function ( title ) {
			var page = state.pages[ title ];
			page.rows = page.rows.filter( function ( row ) {
				return isLive( row, since );
			} );
			if ( title !== QIC_PAGE && !isOwnTalk( title, ME ) && page.mine < since &&
				!page.rows.length ) {
				delete state.pages[ title ];
			}
		} );

		revisions = await currentRevisions( Object.keys( state.pages ).filter( function ( title ) {
			return title !== QIC_PAGE;
		} ) );
		queue = Object.keys( state.pages ).filter( function ( title ) {
			var page = state.pages[ title ], rev = revisions[ title ];
			if ( title === QIC_PAGE ) {
				return false;
			}
			if ( !rev ) {
				// Moved or deleted. The comments can still be found by their
				// own names, so what was waiting there goes on waiting.
				page.rows.forEach( function ( row ) {
					row.gone = 1;
				} );
				if ( !page.rows.length && !isOwnTalk( title, ME ) ) {
					delete state.pages[ title ];
				}
				return false;
			}
			// A notice a script left for somebody, and nobody touched the page
			// since. There is nothing to read, and there are hundreds.
			if ( !page.rev && page.tool && page.myRev === rev ) {
				page.rev = rev;
				return false;
			}
			return page.rev !== rev && !( page.later > now );
		} );
		queue.sort( function ( a, b ) {
			a = isOwnTalk( a, ME ) ? '9' : state.pages[ a ].mine;
			b = isOwnTalk( b, ME ) ? '9' : state.pages[ b ].mine;
			return a < b ? 1 : a > b ? -1 : 0;
		} );
		total = queue.length;

		function remember( items ) {
			// Everything is new until the backlog has been read once, which
			// is not news.
			state.unsaid = state.baseline ? ( state.unsaid || [] ).concat( items ).slice( -20 ) : [];
		}

		async function reader() {
			var title, page, shown;
			while ( !failure && ( title = queue.shift() ) ) {
				page = state.pages[ title ];
				shown = page.rows.length;
				try {
					remember( await readPage( title, page, revisions[ title ], since ) );
				} catch ( error ) {
					if ( error.slowDown || error.offline ) {
						failure = error;
						return;
					}
					// One page that cannot be read must not stop the others,
					// nor be asked for every three minutes for ever. One that
					// took too long is not given up on, only put off.
					if ( error.tooLong ) {
						page.later = Date.now() + LATER;
					} else {
						page.tries = ( page.tries || 0 ) + 1;
					}
					if ( page.tries >= 3 ) {
						page.rev = revisions[ title ];
						page.tries = 0;
					}
					console.warn( '[replies] could not read ' + title, error );
				}
				read++;
				store( STATE_KEY, state );
				if ( total > 5 ) {
					progress = 'Reading page ' + read + ' of ' + total;
				}
				if ( shown || page.rows.length ) {
					paint();
				} else {
					paintStatus();
				}
			}
		}
		await Promise.all( Array.from( { length: READERS }, reader ) );

		if ( !failure && state.qic && now - state.qic < WINDOW ) {
			try {
				remember( await readQic( state, now, since ) );
			} catch ( error ) {
				failure = error;
			}
		}
		fresh = state.unsaid || [];
		state.unsaid = [];
		if ( !failure ) {
			state.baseline = 1;
		}
		state.checked = Date.now();
		if ( failure && failure.slowDown ) {
			state.pause = Date.now() + PAUSE;
		}
		stored = store( STATE_KEY, state );
		// What cannot be remembered would be announced again every round.
		return { fresh: stored ? fresh : [], failure: failure };
	}

	/**
	 * Checks, if it is time and no other tab is at it.
	 *
	 * The lock belongs to the browser rather than to the page, so ten open
	 * tabs still ask once, and it is let go by itself when a tab is closed.
	 */
	function check( now ) {
		if ( running || !navigator.locks ) {
			return;
		}
		navigator.locks.request( STATE_KEY, { ifAvailable: true }, async function ( lock ) {
			var state, result, failure;
			if ( !lock ) {
				if ( now ) {
					progress = 'Another tab is checking';
					paintStatus();
				}
				return;
			}
			progress = '';
			state = loadState();
			if ( Date.now() < Math.max( state.pause || 0, pausedUntil ) ||
				!now && Date.now() - Math.max( state.checked, lastRun ) < EVERY ) {
				paintStatus();
				return;
			}
			running = true;
			problem = '';
			progress = 'Checking';
			paintStatus();
			try {
				result = await round();
				failure = result.failure;
				announce( result.fresh );
			} catch ( error ) {
				failure = error;
			}
			lastRun = Date.now();
			if ( failure ) {
				problem = failure.offline ? 'Commons could not be reached.' :
					failure.slowDown ? 'Commons asked to slow down, trying again in ten minutes.' :
						'The last check failed. The browser console has the details.';
				console.warn( '[replies]', failure );
				if ( failure.slowDown ) {
					pausedUntil = Date.now() + PAUSE;
				}
			}
			running = false;
			progress = '';
			paint();
		} );
	}

	/* --------------------------------------------------------- telling you */

	function sentence( items ) {
		return items.length === 1 ?
			items[ 0 ].a + ' wrote to you in ' + items[ 0 ].title :
			items.length + ' new replies, the last from ' + items[ 0 ].a;
	}

	function alertsOn() {
		return mw.storage.get( ALERTS_KEY ) === '1' &&
			'Notification' in window && Notification.permission === 'granted';
	}

	// Done by the tab that found them. The others only repaint their count.
	function announce( items ) {
		var done = loadDone(), alert;
		items = items.filter( function ( item ) {
			var mark = done[ item.key ];
			return !mark || !mark.m && item.ts > mark.t;
		} ).sort( function ( a, b ) {
			return a.ts < b.ts ? 1 : -1;
		} );
		if ( !items.length ) {
			return;
		}
		if ( alertsOn() ) {
			try {
				alert = new Notification( 'Commons', { body: sentence( items ),
					tag: 'commons-replies' } );
				alert.onclick = function () {
					window.focus();
					alert.close();
					tab = 'replies';
					openPanel();
				};
				return;
			} catch ( e ) {
				// Browsers on phones have the name and refuse to build one.
			}
		}
		if ( !document.hidden ) {
			mw.notify( sentence( items ), { tag: 'commons-replies' } );
		}
	}

	/* ----------------------------------------------------------- the panel */

	var TABS = [
			[ 'replies', 'Replies to you', 'Nobody is waiting for you.' ],
			[ 'news', 'New in your threads', 'Nothing new where you took part.' ],
			[ 'waiting', 'Waiting for an answer', 'No question of yours is without an answer.' ]
		],
		CSS = [
			'#pt-commons-replies.cr-some a{font-weight:bold}',
			'.cr-panel{position:fixed;z-index:450;right:1em;width:30em;' +
				'max-width:calc(100vw - 2em);box-sizing:border-box;display:flex;' +
				'flex-direction:column;font-size:14px;line-height:1.45;' +
				'background:var(--background-color-base,#fff);' +
				'color:var(--color-base,#202122);' +
				'border:1px solid var(--border-color-base,#a2a9b1);' +
				'border-radius:2px;box-shadow:0 2px 8px rgba(0,0,0,.25)}',
			'.cr-panel button{font:inherit;color:inherit;background:none;' +
				'border:0;padding:.3em .5em;cursor:pointer}',
			'.cr-panel button:focus-visible{outline:2px solid #36c}',
			'.cr-tabs{display:flex;border-bottom:1px solid ' +
				'var(--border-color-subtle,#c8ccd1)}',
			'.cr-tabs button{flex:1;padding:.7em .4em}',
			'.cr-tabs button[aria-selected=true]{font-weight:bold;' +
				'box-shadow:inset 0 -2px 0 #36c}',
			'.cr-list{overflow-y:auto;flex:1;min-height:6em;margin:0;' +
				'padding:0;list-style:none}',
			'.cr-list li{margin:0;padding:.7em .9em;border-bottom:1px solid ' +
				'var(--border-color-subtle,#c8ccd1)}',
			'.cr-title{font-weight:bold;overflow-wrap:anywhere}',
			'.cr-where,.cr-foot,.cr-empty{color:var(--color-subtle,#54595d)}',
			'.cr-where{font-size:.9em;overflow-wrap:anywhere}',
			'.cr-text{margin:.2em 0;overflow-wrap:anywhere}',
			'.cr-panel .cr-list button{padding:.1em 0;margin-right:1em;' +
				'font-size:.9em;color:var(--color-progressive,#36c)}',
			'.cr-empty{padding:1.5em .9em}',
			'.cr-foot{display:flex;flex-wrap:wrap;align-items:center;' +
				'font-size:.9em;padding:.3em .5em;border-top:1px solid ' +
				'var(--border-color-subtle,#c8ccd1)}',
			'.cr-status{flex:1 1 100%;padding:.2em .4em}',
			'.cr-panel .cr-foot button{color:var(--color-progressive,#36c)}'
		].join( '\n' );

	function urlOf( row ) {
		var id = row.last.id;
		// Off the quality image list, where a review has no address.
		if ( row.gone && !id ) {
			return mw.util.getUrl( 'File:' + row.title );
		}
		// Archived since. The wiki keeps an index of where a comment went.
		if ( row.gone && id ) {
			return mw.util.getUrl( 'Special:GoToComment/' + id );
		}
		return mw.util.getUrl( row.page ) + '#' + encodeURIComponent( id || row.anchor );
	}

	// Every change to what was dismissed goes through here, reading first, so
	// that two tabs do not undo each other, and leaving a way back.
	function mark( rows, muted ) {
		var done = loadDone(), before = {}, old = Date.now() - 3 * WINDOW;
		Object.keys( done ).forEach( function ( key ) {
			if ( done[ key ].s < old && !done[ key ].m ) {
				delete done[ key ];
			}
		} );
		rows.forEach( function ( row ) {
			before[ row.key ] = done[ row.key ] || null;
			done[ row.key ] = { t: row.newest, s: Date.now() };
			if ( muted ) {
				done[ row.key ].m = 1;
			}
		} );
		if ( !store( DONE_KEY, done ) ) {
			paint();
			return;
		}
		undo = { before: before, text: muted ? 'Thread muted.' :
			rows.length === 1 ? 'Dismissed.' : rows.length + ' dismissed.' };
		paint();
	}

	function takeBack() {
		var done = loadDone();
		Object.keys( undo.before ).forEach( function ( key ) {
			if ( undo.before[ key ] ) {
				done[ key ] = undo.before[ key ];
			} else {
				delete done[ key ];
			}
		} );
		undo = null;
		store( DONE_KEY, done );
		paint();
	}

	function button( label, act ) {
		return $( '<button>' ).attr( 'type', 'button' ).text( label ).on( 'click', act );
	}

	function rowItem( row, now ) {
		var who = row.last.a ? row.last.a : 'You asked',
			when = ago( now - Date.parse( row.last.ts ) ),
			more = [];
		if ( row.count > 1 ) {
			more.push( row.count + ' comments' );
		}
		if ( row.others ) {
			more.push( row.others + ' more in the thread' );
		}
		if ( row.gone ) {
			more.push( 'archived' );
		}
		return $( '<li>' ).append(
			$( '<a>' ).addClass( 'cr-title' ).attr( 'href', urlOf( row ) ).text( row.title ),
			$( '<div>' ).addClass( 'cr-where' ).text( whereOf( row.page, row.title ) ),
			$( '<div>' ).addClass( 'cr-text' ).append(
				$( '<b>' ).text( who ), document.createTextNode( ' ' + row.last.x ) ),
			$( '<div>' ).addClass( 'cr-where' ).text( [ when ].concat( more ).join( ', ' ) ),
			button( 'Dismiss', function () {
				mark( [ row ] );
			} ).attr( 'title', 'Hide this until somebody writes again' ),
			button( 'Mute thread', function () {
				mark( [ row ], true );
			} ).attr( 'title', 'Never show this thread again' )
		);
	}

	function paintStatus() {
		var state, slow;
		if ( !$panel ) {
			return;
		}
		state = loadState();
		slow = Object.keys( state.pages ).filter( function ( title ) {
			return state.pages[ title ].later > Date.now();
		} );
		$panel.find( '.cr-status' ).text( progress || problem ||
			( state.checked ? 'Checked ' + ago( Date.now() - state.checked ) : 'Not checked yet' ) +
			( slow.length ? ', except ' + slow.join( ' and ' ) + ', too slow to read' : '' ) );
	}

	function paint() {
		var lists = listsOf( loadState().pages, loadDone() ), now = Date.now(),
			count = lists.replies.length, rows, $tabs, $list, $foot, scroll, held;

		$link.toggleClass( 'cr-some', count > 0 ).find( 'a' )
			.text( count ? 'Replies (' + count + ')' : 'Replies' );
		if ( !$panel ) {
			return;
		}
		rows = lists[ tab ];
		scroll = $panel.find( '.cr-list' ).scrollTop() || 0;
		// Painting again takes the button that was pressed off the page, and
		// the keyboard with it.
		held = $panel[ 0 ].contains( document.activeElement );

		$tabs = $( '<div>' ).addClass( 'cr-tabs' ).attr( 'role', 'tablist' );
		TABS.forEach( function ( t ) {
			$tabs.append( button( t[ 1 ] + ' (' + lists[ t[ 0 ] ].length + ')', function () {
				tab = t[ 0 ];
				undo = null;
				paint();
			} ).attr( { role: 'tab', 'aria-selected': String( tab === t[ 0 ] ) } ) );
		} );

		$list = $( '<ul>' ).addClass( 'cr-list' );
		rows.forEach( function ( row ) {
			$list.append( rowItem( row, now ) );
		} );
		if ( !rows.length ) {
			$list = $( '<div>' ).addClass( 'cr-list cr-empty' ).text( TABS.filter( function ( t ) {
				return t[ 0 ] === tab;
			} )[ 0 ][ 2 ] );
		}

		$foot = $( '<div>' ).addClass( 'cr-foot' ).append(
			$( '<div>' ).addClass( 'cr-status' ).attr( 'role', 'status' ) );
		if ( undo ) {
			$foot.append( document.createTextNode( undo.text ), button( 'Undo', takeBack ) );
		}
		$foot.append( button( 'Check now', function () {
			check( true );
		} ) );
		if ( rows.length > 1 ) {
			$foot.append( button( 'Dismiss all ' + rows.length, function () {
				mark( rows );
			} ) );
		}
		if ( 'Notification' in window ) {
			$foot.append( button( alertsOn() ? 'Turn desktop alerts off' :
				'Turn desktop alerts on', switchAlerts ) );
		}
		$panel.empty().append( $tabs, $list, $foot );
		$panel.find( '.cr-list' ).scrollTop( scroll );
		if ( held ) {
			$panel.trigger( 'focus' );
		}
		paintStatus();
	}

	function switchAlerts() {
		if ( alertsOn() ) {
			mw.storage.set( ALERTS_KEY, '0' );
			paint();
			return;
		}
		Notification.requestPermission().then( function ( answer ) {
			problem = answer === 'granted' ? '' :
				'Your browser blocks alerts from Commons. Allow them in its settings for this site.';
			mw.storage.set( ALERTS_KEY, answer === 'granted' ? '1' : '0' );
			paint();
		} );
	}

	function place() {
		var box = $link[ 0 ].getBoundingClientRect(),
			top = Math.max( 8, Math.min( box.bottom + 6, window.innerHeight / 2 ) );
		$panel.css( { top: top, maxHeight: window.innerHeight - top - 12 } );
	}

	function onKey( event ) {
		if ( event.key === 'Escape' ) {
			closePanel();
			$link.find( 'a' ).trigger( 'focus' );
		}
	}

	// Pointer down rather than click. By the time of a click, painting again
	// has removed the button that was pressed, and it no longer looks as if it
	// had been inside.
	function onPointer( event ) {
		if ( !$panel[ 0 ].contains( event.target ) && !$link[ 0 ].contains( event.target ) ) {
			closePanel();
		}
	}

	function closePanel() {
		if ( !$panel ) {
			return;
		}
		$panel.remove();
		$panel = null;
		undo = null;
		document.removeEventListener( 'keydown', onKey );
		document.removeEventListener( 'pointerdown', onPointer, true );
		window.removeEventListener( 'resize', place );
		$link.find( 'a' ).attr( 'aria-expanded', 'false' );
	}

	function openPanel() {
		if ( $panel ) {
			return;
		}
		$panel = $( '<div>' ).addClass( 'cr-panel' ).attr( { role: 'dialog',
			'aria-label': 'Replies', tabindex: -1 } ).appendTo( document.body );
		document.addEventListener( 'keydown', onKey );
		document.addEventListener( 'pointerdown', onPointer, true );
		window.addEventListener( 'resize', place );
		$link.find( 'a' ).attr( 'aria-expanded', 'true' );
		paint();
		place();
		$panel.trigger( 'focus' );
	}

	/* --------------------------------------------------------------- boot */

	function start() {
		var node = mw.util.addPortletLink(
			document.getElementById( 'p-vector-user-menu-overflow' ) ?
				'p-vector-user-menu-overflow' : 'p-personal',
			'#', 'Replies', 'pt-commons-replies',
			'Answers to what you wrote, until you deal with them', null, '#pt-mytalk' );
		if ( !node ) {
			console.warn( '[replies] this skin has no personal menu to put the link in' );
			return;
		}
		api = new mw.Api();
		mw.util.addCSS( CSS );
		$link = $( node );
		$link.find( 'a' ).attr( { role: 'button', 'aria-expanded': 'false' } )
			.on( 'click', function ( event ) {
				event.preventDefault();
				if ( $panel ) {
					closePanel();
				} else {
					openPanel();
				}
			} );
		// Another tab found something or dismissed something.
		window.addEventListener( 'storage', function ( event ) {
			if ( event.key === STATE_KEY || event.key === DONE_KEY ) {
				paint();
			}
		} );
		document.addEventListener( 'visibilitychange', function () {
			if ( !document.hidden ) {
				check();
			}
		} );
		console.info( '[replies] build ' + SCRIPT_VERSION + ', ready' );
		paint();
		check();
		setInterval( function () {
			check();
			paintStatus();
		}, MINUTE );
	}

	mw.loader.using( MODULES ).then( function () {
		$( start );
	} );
}() );
// </nowiki>
