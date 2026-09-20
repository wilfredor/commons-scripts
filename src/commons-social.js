// [[Category:User scripts by Wilfredor|commons-social]] <nowiki>
/**
 * Commons social layer, the community pages rendered the way people already
 * know how to read.
 *
 * What this is and what it is not
 * -------------------------------
 * It is not a skin. A skin is installed on the server and applies to everyone,
 * and nothing in a user script can reach that far. This runs in one volunteer's
 * browser, over the pages that volunteer opens, and rearranges what MediaWiki
 * already sent. Each of the four pieces has its own switch under Social layer
 * in the toolbox, unchecking all four leaves the pages exactly as MediaWiki
 * drew them and asks the API for nothing, and removing the line from common.js
 * removes the script itself.
 *
 * It is also not a social network. Nothing here invents a metric, ranks a
 * person, counts a follower in public, or puts a number on a photograph. Every
 * figure on screen is one that Commons already publishes on a special page:
 * edit count, registration date, user groups, the public thanks log. What
 * changes is that a newcomer can read them without being told which special
 * page they live on.
 *
 * The five things it does
 * -----------------------
 * 1. A user page gets a profile: a cover photograph, which is the person's
 *    newest upload, a round avatar, their groups, four counters and a grid of
 *    their recent photographs. Follow, Message, Photos, Timeline. The user
 *    page itself stays exactly where it was, underneath.
 * 2. A like is a like. It is [[mw:Extension:Thanks]] underneath, so it is
 *    public, logged and not undoable, which is why it asks once per session
 *    and then gets out of the way. Likes work on a history line, on a diff, on
 *    a feed row, and on any comment in a discussion: a comment is not a
 *    revision, so the edit that added it is looked up from the page history,
 *    filtered to that author, at the moment somebody presses the button.
 * 3. A discussion section is drawn as a post. The message that opened the
 *    thread IS the post, with its author at the top and the section title as
 *    the headline; everybody else is a comment underneath it in a grey bubble,
 *    replies indented once, the older ones behind "View 9 previous comments".
 *    Under the post: Like, Comment, Share. Under each comment: Like, Comment,
 *    Share, and the time. At the foot of every post, a box that says Write a
 *    comment.
 * 4. Follow, on a post, is the DiscussionTools topic subscription wearing the
 *    word for it. Where DiscussionTools draws its own button, that button is
 *    used and relabelled; where it draws none, the same thing is done through
 *    its API.
 * 5. Following a person gives a feed of what they have been doing. The list of
 *    who you follow lives in this browser, not on the wiki, so nobody is told
 *    they have followers and no page has to be written to hold the list.
 *
 * The words are the words of a feed, on purpose: Like, Follow, Comment, Share,
 * Photos, Timeline. Nothing underneath them changed. A like is still a thank,
 * Follow is still a subscription, Comment is still the reply tool, Photos is
 * still [[Special:ListFiles]]. Vocabulary is the cheapest thing to change and
 * the first thing a newcomer reads.
 *
 * The mapping
 * -----------
 * Every piece of this is one cumbersome thing on Commons rewritten as one
 * gesture that needs no explaining. The left column is what a volunteer does
 * today; the right column is what this draws instead. Nothing on the left is
 * removed, disabled or worked around: the gesture on the right performs it.
 *
 *   a talk page of colons and tildes  ->  a post with comments under it
 *   the thank link in a page history  ->  Like, on the comment itself
 *   topic subscription                ->  Follow
 *   the reply tool                    ->  a box that says Write a comment
 *   Special:ListFiles                 ->  Photos, a grid on the profile
 *   Special:Contributions             ->  Timeline
 *   the Echo alerts menu              ->  an inbox of notifications
 *   the watchlist, a table of diffs   ->  a feed of what changed
 *   a table of contents of 30 rows    ->  one line: jump to a topic
 *   a screen of banners and boxes     ->  the post, and See more
 *
 * The last two are the same rule as the rest, applied to the screen itself. A
 * discussion page on Commons spends its first screen on a tagline, a notice, a
 * language list, an archive box and a table of contents, and the conversation
 * starts below all of it. A feed spends its first screen on the first post.
 *
 * Why it is careful about traffic
 * -------------------------------
 * Commons serves a lot of people, and a script that fires a request on every
 * page view is a cost everybody else pays for a question nobody asked. So:
 * the talk rendering makes NO requests at all, it reads HTML the page already
 * contains. A profile costs one request, because a generator over the
 * person's uploads and list=users and list=logevents all answer in the same
 * query, and it is cached for ten minutes. The feed asks once per followed
 * account, only for the accounts whose answer has gone stale, four at a time,
 * only when the panel is opened, and each answer is cached for five minutes.
 *
 * Every number in here was measured against the live API rather than read off
 * a documentation page, and two came back other than expected: list=allimages
 * has no thumbnail width parameter at all, and a ucuser with two names in it
 * times out on Commons after thirty seconds, every time, while one name
 * answers in about 310 milliseconds. Both notes sit beside the code they
 * shaped.
 *
 * Nothing is written without a click. There are exactly three writes in the
 * file and every one of them is a button somebody pressed: a like, which is
 * Extension:Thanks; following or unfollowing a discussion, which is the
 * DiscussionTools subscription; and marking notifications read, which is
 * Echo's own. A like sends on the press, with no dialog in front of it, and
 * the tooltip on the button says what it does before it is pressed.
 */
( function () {
	'use strict';

	var UI_MODULES = [ 'mediawiki.api', 'mediawiki.util', 'mediawiki.user' ],
		// The follow list is a browser preference, like a bookmark. Keeping it
		// off the wiki is the difference between "I read this person's work"
		// and a public follower count, and the second one is a thing Commons
		// has never had and should not get from a user script.
		FOLLOW_KEY = 'commons-social:follows',
		PREFS_KEY = 'commons-social:prefs',
		// Four pieces, four switches. All to nothing was the first shape of
		// this and it was the wrong one: somebody who wants discussions drawn
		// as comments does not necessarily want a profile header over their
		// own user page, and having to choose between all of it and none of it
		// is how a script ends up uninstalled rather than adjusted.
		DEFAULT_PREFS = { profile: true, talk: true, likes: true, feed: true,
			notifications: true },
		PREF_LABELS = [
			[ 'profile', 'Profile on user pages' ],
			[ 'talk', 'Discussions as posts and comments' ],
			[ 'likes', 'Like buttons' ],
			[ 'feed', 'Feed of the people you follow' ],
			[ 'notifications', 'Notifications inbox' ]
		],
		NOTIFY_ROWS = 50,
		// How long the conversation is watched for controls DiscussionTools
		// adds after the fact.
		DT_WATCH_MS = 30000,
		// Below this the window has no room for a column beside the feed, and
		// the one line control above the feed does the same work.
		SIDE_RAIL_MIN = 1180,
		// Long enough that a pointer crossing a line of text does not open
		// three of them on its way somewhere else.
		HOVER_DELAY = 450,
		HOVER_GRACE = 250,
		HOVER_WIDTH = 300,
		HOVER_SHOTS = 3,
		// The special pages that are a list of changes in disguise.
		// The width a row of the Photos list shows its picture at.
		LIST_THUMB = 200,
		TIMELINE_PAGES = [ 'Contributions', 'Listfiles', 'Watchlist',
			'Recentchanges', 'Recentchangeslinked', 'Log', 'Newimages',
			'Mycontributions', 'DeletedContributions' ],
		// One cache entry per followed account, so following somebody new
		// costs one request rather than rebuilding the whole feed.
		FEED_KEY = 'commons-social:feed:',
		WATCH_KEY = 'commons-social:watchlist',
		PROFILE_KEY = 'commons-social:profile:',
		// The shape of what is cached, not the version of the script. Bumped
		// when a cached payload stops meaning what it used to: the first
		// deployment stored profile images as list=allimages rows, the next
		// one read them as generator pages with a thumbnail on them, and for
		// ten minutes after the upgrade every profile drew an empty cover and
		// pulled eight full resolution originals into the strip. A reader who
		// upgrades should not have to wait out a cache to see it work.
		CACHE_SHAPE = 2,
		// list=usercontribs accepts fifty names in one ucuser, and on Commons
		// that query does not work: measured against the live API, two names
		// timed out at thirty seconds with DBQueryTimeoutError on every try,
		// while one name answered in about 310 milliseconds. So the feed asks
		// per account, each answer is cached under its own key, and the cap is
		// low because every followed account is a request the first time the
		// panel is opened and none at all while its answer is fresh.
		MAX_FOLLOWS = 30,
		// Four at a time. A burst of thirty parallel requests from a page load
		// is the kind of thing that gets a script talked about on the Village
		// pump, and the panel fills in waves either way.
		FEED_PARALLEL = 4,
		FEED_PER_USER = 10,
		FEED_ROWS = 60,
		FEED_TTL = 5 * 60 * 1000,
		PROFILE_TTL = 10 * 60 * 1000,
		RECENT_UPLOADS = 8,
		// How many comments a post opens with. The rest are behind "View N
		// previous comments", which is where a thread of twenty seven belongs.
		COMMENTS_SHOWN = 3,
		// How tall a post is allowed to be before it is folded, and how much
		// more than that there has to be for folding to be worth a button.
		POST_CLAMP = 340,
		MORE_SLACK = 24,
		COVER_WIDTH = 960,
		THUMB_WIDTH = 220,
		// The thanks log answers 500 rows to an ordinary account. A person with
		// more than that has been thanked a great deal and the exact number is
		// not the point, so it is reported as 500+ rather than paged through.
		THANKS_CAP = 500,
		MONTHS = [ 'January', 'February', 'March', 'April', 'May', 'June',
			'July', 'August', 'September', 'October', 'November', 'December' ],
		// Groups every account has. Printing them as though they were an
		// achievement is how a profile starts lying about a person.
		IMPLICIT_GROUPS = { '*': 1, user: 1, autoconfirmed: 1, '': 1 },
		// A signature timestamp in the wiki default, which is what Commons
		// stores regardless of what the reader's preferences render elsewhere.
		SIG_RE = /(\d{1,2}):(\d{2}), (\d{1,2}) ([A-Z][a-z]+) (\d{4}) \(UTC\)/,
		api = null;

	/* ------------------------------------------------------ small helpers */

	function plural( n, one, many ) {
		return n === 1 ? one : many;
	}

	// djb2. Only ever used to pick a colour, so collisions cost nothing.
	function hashOf( s ) {
		var h = 5381, i;
		for ( i = 0; i < s.length; i++ ) {
			h = ( ( h << 5 ) + h + s.charCodeAt( i ) ) & 0xffffffff;
		}
		return Math.abs( h );
	}

	// A letter tile in a colour derived from the name. Commons has no avatars
	// and inventing an image for somebody would be putting words in their
	// mouth, so the tile is deliberately abstract: it identifies a row at a
	// glance and claims nothing about the person.
	function colourFor( name ) {
		return 'hsl(' + ( hashOf( name ) % 360 ) + ',42%,42%)';
	}

	function initialsOf( name ) {
		var clean = String( name || '' ).replace( /^[^A-Za-z0-9À-ɏ]+/, '' );
		if ( !clean ) {
			return '?';
		}
		return clean.charAt( 0 ).toUpperCase();
	}

	// Relative for the first week, absolute after it. A discussion from March
	// is not "182 days ago" to anybody, and the date is what somebody would
	// quote when they answer it.
	function relativeTime( then, now ) {
		var d;
		if ( !then ) {
			return '';
		}
		d = Math.floor( ( now - then ) / 1000 );
		if ( d < 0 ) {
			return 'just now';
		}
		if ( d < 90 ) {
			return 'just now';
		}
		if ( d < 3600 ) {
			return Math.round( d / 60 ) + ' min ago';
		}
		if ( d < 86400 ) {
			return Math.round( d / 3600 ) + ' ' +
				plural( Math.round( d / 3600 ), 'hour', 'hours' ) + ' ago';
		}
		if ( d < 604800 ) {
			return Math.round( d / 86400 ) + ' ' +
				plural( Math.round( d / 86400 ), 'day', 'days' ) + ' ago';
		}
		d = new Date( then );
		return d.getUTCDate() + ' ' + MONTHS[ d.getUTCMonth() ] + ' ' +
			d.getUTCFullYear();
	}

	// "15:04, 3 September 2026 (UTC)" out of whatever else the line holds.
	// Signatures are customised on Commons more often than not, so the
	// timestamp is looked for anywhere in the text rather than at the end.
	function parseTimestamp( text ) {
		var m = SIG_RE.exec( String( text || '' ) ), month;
		if ( !m ) {
			return null;
		}
		month = MONTHS.indexOf( m[ 4 ] );
		if ( month < 0 ) {
			return null;
		}
		return Date.UTC( Number( m[ 5 ] ), month, Number( m[ 3 ] ),
			Number( m[ 1 ] ), Number( m[ 2 ] ) );
	}

	// An ISO stamp from the API, which is the other shape a time arrives in.
	function apiTime( s ) {
		var t = Date.parse( String( s || '' ) );
		return isNaN( t ) ? null : t;
	}

	function sanitiseUser( name ) {
		return String( name || '' )
			.replace( /^\s*(?:User|User talk)\s*:\s*/i, '' )
			.replace( /_/g, ' ' )
			.replace( /\s+/g, ' ' )
			.replace( /#.*$/, '' )
			.trim();
	}

	/* ------------------------------------------------------- follow list */

	// Stored as JSON, read defensively: this is localStorage, which anything
	// else in the browser can write to, and a corrupted value must not take
	// the page down with it.
	function readFollows( raw ) {
		var parsed, out = [], seen = {}, i, name;
		try {
			parsed = JSON.parse( raw );
		} catch ( e ) {
			return [];
		}
		if ( !parsed || Object.prototype.toString.call( parsed ) !== '[object Array]' ) {
			return [];
		}
		for ( i = 0; i < parsed.length; i++ ) {
			name = sanitiseUser( parsed[ i ] );
			if ( name && !seen[ name ] && out.length < MAX_FOLLOWS ) {
				seen[ name ] = 1;
				out.push( name );
			}
		}
		return out;
	}

	function isFollowed( list, name ) {
		var wanted = sanitiseUser( name ), i;
		for ( i = 0; i < list.length; i++ ) {
			if ( list[ i ] === wanted ) {
				return true;
			}
		}
		return false;
	}

	// Returns a new list and never mutates the old one, so a caller that fails
	// to store the result has not already changed what is on screen.
	function toggleFollow( list, name ) {
		var wanted = sanitiseUser( name ), out = [], i;
		if ( !wanted ) {
			return list.slice();
		}
		if ( isFollowed( list, wanted ) ) {
			for ( i = 0; i < list.length; i++ ) {
				if ( list[ i ] !== wanted ) {
					out.push( list[ i ] );
				}
			}
			return out;
		}
		out = list.slice();
		if ( out.length >= MAX_FOLLOWS ) {
			return null;
		}
		out.push( wanted );
		return out;
	}

	// Anything that is not a boolean is not an answer, so it falls back to the
	// default rather than to false: a corrupted preferences blob must not read
	// as "the user turned everything off".
	function readPrefs( raw ) {
		var parsed, out = {}, k;
		try {
			parsed = JSON.parse( raw );
		} catch ( e ) {
			parsed = null;
		}
		for ( k in DEFAULT_PREFS ) {
			out[ k ] = parsed && typeof parsed[ k ] === 'boolean' ?
				parsed[ k ] : DEFAULT_PREFS[ k ];
		}
		return out;
	}

	function everythingOff( prefs ) {
		var k;
		for ( k in DEFAULT_PREFS ) {
			if ( prefs[ k ] ) {
				return false;
			}
		}
		return true;
	}

	function cacheFresh( entry, now, ttl ) {
		return !!( entry && entry.v === CACHE_SHAPE && entry.at &&
			( now - entry.at ) >= 0 && ( now - entry.at ) < ttl );
	}

	function store( key, value ) {
		try {
			window.localStorage.setItem( key, JSON.stringify( value ) );
		} catch ( e ) {
			// A browser with storage disabled loses the follow list and keeps
			// working, which is the right way round.
		}
	}

	// A browser with site data blocked throws on the property access itself,
	// not on the read, so even asking has to be wrapped.
	function stored( key ) {
		try {
			return window.localStorage.getItem( key );
		} catch ( e ) {
			return null;
		}
	}

	function fetchStored( key ) {
		try {
			return JSON.parse( window.localStorage.getItem( key ) );
		} catch ( e ) {
			return null;
		}
	}

	/* -------------------------------------------------- feed vocabulary */

	// What a contribution row IS, said the way a person would say it. The
	// namespace and the new-page flag are the only evidence there is, and it
	// is enough for the four cases that make up nearly all of Commons.
	function verbFor( row ) {
		var ns = Number( row.ns );
		if ( ns === 6 ) {
			return row['new'] ? 'uploaded' : 'edited the file page for';
		}
		if ( ns === 14 ) {
			return row['new'] ? 'created the category' : 'edited the category';
		}
		if ( ns % 2 === 1 ) {
			return row['new'] ? 'started a discussion on' : 'commented on';
		}
		if ( ns === 4 ) {
			return 'worked on';
		}
		return row['new'] ? 'created' : 'edited';
	}

	// An edit summary arrives as wikitext and is shown as text. Section links
	// are the one piece of markup common enough to be worth unwrapping, since
	// a feed full of /* Foo */ reads like a fault.
	function plainSummary( comment ) {
		return String( comment || '' )
			.replace( /\/\*\s*(.*?)\s*\*\//g, '$1: ' )
			.replace( /\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2' )
			.replace( /\[\[([^\]]+)\]\]/g, '$1' )
			.replace( /'''?/g, '' )
			.replace( /\s+/g, ' ' )
			.trim();
	}

	// Split into groups of at most `size`, which the feed runs one group at a
	// time. Thirty accounts is thirty requests on a cold panel and they are not
	// all going out at once.
	function packUsers( list, size ) {
		var out = [], i;
		for ( i = 0; i < list.length; i += size ) {
			out.push( list.slice( i, i + size ) );
		}
		return out;
	}

	// Run `worker` over the list, `size` at a time, and answer with every
	// result in the original order. A worker that rejects contributes nothing
	// rather than taking the whole feed down with it: one account that has been
	// renamed must not blank the panel.
	function inWaves( list, size, worker ) {
		var groups = packUsers( list, size ), out = [];
		return groups.reduce( function ( chain, group ) {
			return chain.then( function () {
				return Promise.all( group.map( function ( item ) {
					return Promise.resolve( worker( item ) ).then( function ( r ) {
						return r;
					}, function () {
						return null;
					} );
				} ) ).then( function ( answers ) {
					out = out.concat( answers );
				} );
			} );
		}, Promise.resolve() ).then( function () {
			return out;
		} );
	}

	/* ----------------------------------------------------- talk threading */

	// Colons in wikitext are indentation, and indentation in a wiki discussion
	// is who answered whom. Comment threads render two levels, a comment and
	// its replies, so everything deeper is a reply to the same top comment: the
	// alternative is an eighty pixel left margin halfway down a long dispute,
	// which is the thing people complain about in the first place. The original
	// order is kept, so a deep back and forth still reads in sequence.
	function threadComments( flat ) {
		var out = [], current = null, i;
		for ( i = 0; i < flat.length; i++ ) {
			if ( flat[ i ].depth === 0 || !current ) {
				current = { comment: flat[ i ], replies: [] };
				out.push( current );
			} else {
				current.replies.push( flat[ i ] );
			}
		}
		return out;
	}

	// The reply count a post card carries. Counting the opening comment as a
	// reply is how a thread of one ends up claiming two.
	function commentCount( groups ) {
		var n = 0, i;
		for ( i = 0; i < groups.length; i++ ) {
			n += 1 + groups[ i ].replies.length;
		}
		return n;
	}

	/* ------------------------------------------------------ profile facts */

	// Only what Special:Contributions and the user list already print, shaped
	// for reading. Nothing derived, nothing scored.
	function summariseProfile( user, now ) {
		var groups = [], i, joined;
		user = user || {};
		for ( i = 0; i < ( user.groups || [] ).length; i++ ) {
			if ( !IMPLICIT_GROUPS[ user.groups[ i ] ] ) {
				// Commons spells its own groups both ways: filemover with an
				// underscore in some places, image-reviewer with a hyphen.
				// Neither is how a person would read it out.
				groups.push( user.groups[ i ].replace( /[_-]/g, ' ' ) );
			}
		}
		joined = apiTime( user.registration );
		return {
			name: user.name || '',
			edits: Number( user.editcount || 0 ),
			groups: groups,
			// Accounts from before 2005 have no registration timestamp at all,
			// which is a real state and not an error to hide.
			joined: joined,
			joinedText: joined ?
				relativeTime( joined, now ).replace( /^(\d)/, 'joined $1' ) :
				'joined before Commons kept the date'
		};
	}

	function countText( n, capped ) {
		return capped ? n + '+' : String( n );
	}

	// A post is clamped when there is meaningfully more of it than the clamp
	// shows. The slack matters: a body one or two pixels over would otherwise
	// get a See more that reveals nothing, on every post on the page.
	function needsMore( scrollHeight, clientHeight ) {
		return scrollHeight - clientHeight > MORE_SLACK;
	}

	// What a notification IS, said in one line. Echo can render its own wording
	// with notformat=html, and this does not use it: that wording is written for
	// a wiki ("X thanked you for your edit on Y") and the whole point here is the
	// other vocabulary. notformat=text does not exist at all, which the live API
	// answered with badvalue and an empty inbox, so this reads the structured
	// model and writes the sentence itself.
	//
	// A type nobody anticipated still produces a readable line, because the
	// fallback is the two things every notification has: who, and where.
	var NOTE_LINES = {
		'edit-thank': function ( who, what ) {
			return who + ' liked your edit on ' + what;
		},
		'thank-you-edit': function ( who, what ) {
			return 'Your edits reached a milestone' + ( what ? ' on ' + what : '' );
		},
		mention: function ( who, what ) {
			return who + ' tagged you in ' + what;
		},
		'mention-summary': function ( who, what ) {
			return who + ' tagged you in ' + what;
		},
		'edit-user-talk': function ( who ) {
			return who + ' wrote on your wall';
		},
		'dt-subscribed-new-comment': function ( who, what ) {
			return who + ' commented in ' + what + ', which you follow';
		},
		'dt-added-topic': function ( who, what ) {
			return who + ' posted in ' + what;
		},
		reverted: function ( who, what ) {
			return who + ' undid your edit on ' + what;
		},
		'page-linked': function ( who, what ) {
			return what + ' now links to a page of yours';
		},
		emailuser: function ( who ) {
			return who + ' sent you an email';
		},
		welcome: function () {
			return 'Welcome to Commons';
		}
	};

	// Three likes from the same person on the same day are one line on a feed
	// and three on a wiki. Measured on this account: 50 notifications came back
	// with 11 of them repeating a sentence word for word, because each one was
	// a different edit on the same page. Echo has a bundle parameter and it
	// did nothing here, so the grouping is done on what arrived: same type,
	// same person, same day.
	function bundleKey( n ) {
		var when = ( n && n.timestamp && n.timestamp.utciso8601 ) || '';
		return [ ( n && n.type ) || '?',
			( n && n.agent && n.agent.name ) || '?',
			String( when ).slice( 0, 10 ) ].join( '|' );
	}

	function bundleNotifications( rows ) {
		var out = [], index = {}, i, key;
		for ( i = 0; i < rows.length; i++ ) {
			key = bundleKey( rows[ i ] );
			if ( index[ key ] === undefined ) {
				index[ key ] = out.length;
				out.push( { first: rows[ i ], count: 1, unread: !rows[ i ].read } );
			} else {
				out[ index[ key ] ].count++;
				out[ index[ key ] ].unread = out[ index[ key ] ].unread ||
					!rows[ i ].read;
			}
		}
		return out;
	}

	// "Charlesjsharp liked 3 of your edits", not the same sentence three times.
	function bundleLine( item ) {
		var line = notificationLine( item.first ), m;
		if ( item.count < 2 ) {
			return line;
		}
		if ( item.first.type === 'edit-thank' ) {
			m = /^(.*?) liked your edit on /.exec( line );
			if ( m ) {
				return m[ 1 ] + ' liked ' + item.count + ' of your edits';
			}
		}
		return line + ' and ' + ( item.count - 1 ) + ' more';
	}

	function notificationLine( n ) {
		var who = ( n && n.agent && n.agent.name ) || 'Somebody',
			what = ( n && n.title && ( n.title.text || n.title.full ) ) || '',
			make = n && NOTE_LINES[ n.type ];
		if ( make ) {
			return make( who, what );
		}
		return who + ( what ? ' \u00b7 ' + what : '' );
	}

	/* --------------------------------------------------- which page is it */

	// One place that decides what runs where, so that the answer can be tested
	// without a browser and so that a page this has no business touching is
	// visibly a page this has no business touching.
	function plan( cfg, prefs ) {
		var ns = Number( cfg.ns ),
			action = cfg.action,
			subpage = /\//.test( String( cfg.title || '' ) ),
			view = action === 'view';
		prefs = prefs || DEFAULT_PREFS;
		return {
			// A profile belongs on the person's own page, not on a subpage of
			// it: [[User:X/gallery]] is a gallery and a header above it would
			// be in the way.
			profile: !!prefs.profile && view && !subpage && ( ns === 2 || ns === 3 ),
			// Thanks live where a revision does.
			likes: !!prefs.likes && ( action === 'history' || !!cfg.diff ),
			// Talk namespaces, and the project namespace because that is where
			// Commons keeps the discussions people actually argue in.
			talk: !!prefs.talk && view && ( ns % 2 === 1 || ns === 4 ),
			// A file page: one photograph and what is known about it.
			file: !!prefs.talk && view && ns === 6,
			// A category: a set of albums and a wall of photographs.
			category: !!prefs.talk && view && ns === 14,
			// One revision against another.
			diff: !!prefs.talk && !!cfg.diff,
			// A history, a list of contributions, a watchlist, a log: one
			// line per change, whatever the software calls the page.
			timeline: !!prefs.talk && ( cfg.action === 'history' ||
				TIMELINE_PAGES.indexOf( String( cfg.special || '' ) ) >= 0 ),
			// The panel is a button in the personal menu and reads nothing
			// until it is opened, so it costs a page nothing to offer it.
			feed: !!prefs.feed,
			notifications: !!prefs.notifications
		};
	}

	/* ------------------------------------------------------------- export */

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			plural: plural,
			colourFor: colourFor,
			initialsOf: initialsOf,
			relativeTime: relativeTime,
			parseTimestamp: parseTimestamp,
			parseCommentId: parseCommentId,
			cutTrailingConnector: cutTrailingConnector,
			apiTime: apiTime,
			sanitiseUser: sanitiseUser,
			readFollows: readFollows,
			isFollowed: isFollowed,
			toggleFollow: toggleFollow,
			cacheFresh: cacheFresh,
			CACHE_SHAPE: CACHE_SHAPE,
			verbFor: verbFor,
			plainSummary: plainSummary,
			packUsers: packUsers,
			inWaves: inWaves,
			FEED_PARALLEL: FEED_PARALLEL,
			threadComments: threadComments,
			collectBlocks: collectBlocks,
			commentCount: commentCount,
			summariseProfile: summariseProfile,
			countText: countText,
			plan: plan,
			needsMore: needsMore,
			widestInSrcset: widestInSrcset,
			withoutNamespace: withoutNamespace,
			albumCount: albumCount,
			shortAlbumName: shortAlbumName,
			commonTail: commonTail,
			dropTail: dropTail,
			notificationLine: notificationLine,
			bundleNotifications: bundleNotifications,
			bundleLine: bundleLine,
			POST_CLAMP: POST_CLAMP,
			readPrefs: readPrefs,
			everythingOff: everythingOff,
			DEFAULT_PREFS: DEFAULT_PREFS,
			PREF_LABELS: PREF_LABELS,
			MAX_FOLLOWS: MAX_FOLLOWS,
			FEED_TTL: FEED_TTL,
			PROFILE_TTL: PROFILE_TTL,
			THANKS_CAP: THANKS_CAP
		};
		return;
	}

	if ( typeof mw === 'undefined' ) {
		return;
	}
	if ( window.commonsSocialLoaded ) {
		return;
	}
	window.commonsSocialLoaded = true;

	// Stamped by upload_fpc_scripts.py as it deploys.
	var SCRIPT_VERSION = 'dev',
		CONF = mw.config.get( [ 'wgNamespaceNumber', 'wgAction', 'wgTitle',
			'wgPageName', 'wgUserName', 'wgDiffNewId', 'wgArticlePath',
			'wgRelevantUserName', 'wgScript', 'wgCanonicalSpecialPageName' ] ),
		// A browser with site data blocked throws on the property access
		// itself, not on the read, so even asking has to be wrapped.
		prefs = readPrefs( stored( PREFS_KEY ) ),
		WHAT = plan( {
			ns: CONF.wgNamespaceNumber,
			action: CONF.wgAction,
			title: CONF.wgTitle,
			diff: CONF.wgDiffNewId,
			special: CONF.wgCanonicalSpecialPageName
		}, prefs ),
		settingsPanel = null,
		// Which topics on this page the reader follows, and the buttons that
		// have to be repainted when the answer comes back.
		subscribed = {},
		followButtons = [],
		hoverCard = null,
		hoverFor = null,
		notifyPanel = null,
		notifyBody = null,
		bellCount = null,
		follows = readFollows( stored( FOLLOW_KEY ) ),
		feedPanel = null,
		feedBody = null,
		feedTab = 'people',
		uiStarted = false;

	/* ------------------------------------------------------------- the DOM */

	function el( tag, cls, text ) {
		var node = document.createElement( tag );
		if ( cls ) {
			node.className = cls;
		}
		if ( text !== undefined && text !== null ) {
			node.appendChild( document.createTextNode( String( text ) ) );
		}
		return node;
	}

	function link( href, cls, text ) {
		var a = el( 'a', cls, text );
		a.href = href;
		return a;
	}

	function pageUrl( title, query ) {
		var url = mw.util.getUrl( title );
		return query ? mw.util.getUrl( title, query ) : url;
	}

	function avatarOf( name, size ) {
		var node = el( 'span', 'cs-avatar', initialsOf( name ) );
		node.style.background = colourFor( name );
		node.style.width = size + 'px';
		node.style.height = size + 'px';
		// Centred by the box, not by line-height. The profile avatar carries a
		// four pixel border and box-sizing: border-box, so a line-height equal
		// to the full size pushed the letter down and the top of it was cut
		// off by the cover photograph above.
		node.style.fontSize = Math.round( size * 0.45 ) + 'px';
		node.title = name;
		return node;
	}

	function button( label, cls, onClick ) {
		var b = el( 'button', 'cs-btn ' + ( cls || '' ), label );
		b.type = 'button';
		b.addEventListener( 'click', onClick );
		return b;
	}

	// A Commons thumbnail URL carries its width in the file name, so a second
	// size is a string rewrite rather than a second request. The guard matters:
	// a file with no thumbnail at all, an SVG served whole, a PDF, all come
	// back without that segment and must be left alone.
	function atWidth( url, width ) {
		if ( !url || !/\/thumb\//.test( url ) || !/\/\d+px-/.test( url ) ) {
			return url;
		}
		return url.replace( /\/(\d+)px-/, '/' + width + 'px-' );
	}

	function saveFollows( list ) {
		follows = list;
		store( FOLLOW_KEY, list );
	}

	/* ---------------------------------------------------------------- icons */

	// Drawn here rather than loaded, because every icon set MediaWiki ships is
	// a ResourceLoader module and three glyphs are not worth a module that can
	// hang in a background tab. They are the three verbs of a post: like it,
	// say something, pass it on.
	var ICONS = {
		like: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">' +
			'<path fill="currentColor" d="M2 20h3V9H2v11zm19.8-9.6c0-.9-.7-1.6-1.6-1.6h-5l.8-3.7v-.3c0-.4-.2-.7-.4-1L14.8 3 8.9 8.9c-.3.3-.5.7-.5 1.2V18c0 .9.7 1.6 1.6 1.6h7.4c.7 0 1.3-.4 1.5-1l2.5-5.8c.1-.2.1-.4.1-.6v-1.8z"/></svg>',
		liked: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">' +
			'<circle cx="12" cy="12" r="11" fill="#1877F2"/>' +
			'<path fill="#fff" d="M6.4 18.2h2V10h-2v8.2zm11.4-7.7c0-.6-.5-1.1-1.1-1.1h-3.3l.5-2.5v-.2c0-.3-.1-.5-.3-.7l-.6-.6-3.9 3.9c-.2.2-.3.5-.3.8v5.2c0 .6.5 1.1 1.1 1.1h4.9c.5 0 .9-.3 1-.7l1.7-3.8c.1-.2.1-.3.1-.4v-1z"/></svg>',
		comment: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">' +
			'<path fill="none" stroke="currentColor" stroke-width="1.8" d="M12 3.5c5 0 9 3.2 9 7.2 0 4-4 7.2-9 7.2-.9 0-1.8-.1-2.6-.3L4.5 20l1-3.5C3.9 15.2 3 13.3 3 11.2 3 7.2 7 3.5 12 3.5z"/></svg>',
		share: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">' +
			'<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 12v7a1 1 0 001 1h14a1 1 0 001-1v-7M12 15V3m0 0L8 7m4-4l4 4"/></svg>'
	};

	function icon( name ) {
		var span = el( 'span', 'cs-icon' );
		span.innerHTML = ICONS[ name ];
		return span;
	}

	/* --------------------------------------------------------- like button */

	// A like is a thank underneath: public, recorded in the thanks log under the
	// reader's name, delivered as a notification, and not undoable. This asked
	// before sending, once per session, and it was asked to stop: a like is one
	// press on every feed anybody uses, and a dialog in front of it is a dialog
	// people learn to dismiss without reading, which protects nobody.
	//
	// What is left in its place is the tooltip on every one of these buttons,
	// which says what pressing it does before it is pressed, and the fact that
	// the button then reads Liked and stays that way.
	function paintLiked( btn ) {
		btn.className = 'cs-act cs-liked';
		btn.textContent = '';
		btn.appendChild( icon( 'liked' ) );
		btn.appendChild( el( 'span', null, 'Liked' ) );
		btn.disabled = true;
	}

	function sendLike( revid, btn ) {
		return api.postWithToken( 'csrf', {
			action: 'thank',
			rev: revid,
			source: 'commons-social',
			formatversion: 2
		} ).then( function () {
			paintLiked( btn );
		}, function ( code ) {
			btn.disabled = false;
			mw.notify( 'The like could not be sent: ' + code, { type: 'error' } );
		} );
	}

	function likeRevision( revid, btn ) {
		btn.disabled = true;
		sendLike( revid, btn );
	}

	// Thanks are per revision, and a comment is not a revision: it is a few
	// lines inside one. discussiontoolsfindcomment answers with oldid null for
	// a comment that is still on the page, so it is no help here. What does
	// work is the page's own history filtered to that author: the edit that
	// added the comment is the first one they made at or after the timestamp
	// in their signature. One request, and only when somebody presses Like.
	function revisionOfComment( entry ) {
		if ( !entry.author || !entry.time ) {
			return Promise.resolve( null );
		}
		return api.get( {
			action: 'query',
			formatversion: 2,
			prop: 'revisions',
			titles: CONF.wgPageName,
			rvprop: 'ids|timestamp|user',
			rvuser: entry.author,
			rvdir: 'newer',
			rvstart: new Date( entry.time ).toISOString(),
			rvlimit: 1
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ],
				rev = page && ( page.revisions || [] )[ 0 ];
			return rev ? rev.revid : null;
		} );
	}

	function likeCommentButton( entry ) {
		var b = el( 'button', 'cs-act' );
		b.type = 'button';
		b.appendChild( icon( 'like' ) );
		b.appendChild( el( 'span', null, 'Like' ) );
		b.title = 'Like this comment. On Commons a like is public thanks: it ' +
			'goes in the thanks log under your name and cannot be undone';
		b.addEventListener( 'click', function () {
			b.disabled = true;
			revisionOfComment( entry ).then( function ( revid ) {
				if ( !revid ) {
					b.disabled = false;
					mw.notify( 'The edit that added this comment could not ' +
						'be found, so there is nothing to like.',
						{ type: 'warn' } );
					return;
				}
				return sendLike( revid, b );
			}, function ( code ) {
				b.disabled = false;
				mw.notify( 'The history could not be read: ' + code,
					{ type: 'error' } );
			} );
		} );
		return b;
	}

	function likeButton( revid ) {
		var b = el( 'button', 'cs-act' );
		b.type = 'button';
		b.appendChild( icon( 'like' ) );
		b.appendChild( el( 'span', null, 'Like' ) );
		b.title = 'Like this edit. On Commons a like is public thanks: it goes ' +
			'in the thanks log under your name and cannot be undone';
		b.addEventListener( 'click', function () {
			likeRevision( revid, b );
		} );
		return b;
	}

	// Extension:Thanks writes its link as [[Special:Thanks/<revid>]], and the
	// already thanked state as a plain span. Both are replaced rather than
	// hidden, so that a page where the extension changed its markup degrades
	// into the ordinary thank link instead of into nothing.
	function enhanceThanks( root ) {
		var links = root.querySelectorAll( '.mw-thanks-thank-link' ),
			done = root.querySelectorAll( '.mw-thanks-thanked' ),
			i, a, m, b;
		for ( i = 0; i < links.length; i++ ) {
			a = links[ i ];
			m = /Thanks\/(\d+)/.exec( a.getAttribute( 'href' ) || '' );
			if ( !m ) {
				continue;
			}
			b = likeButton( m[ 1 ] );
			a.parentNode.replaceChild( b, a );
		}
		for ( i = 0; i < done.length; i++ ) {
			b = el( 'span', 'cs-act cs-liked' );
			b.appendChild( icon( 'liked' ) );
			b.appendChild( el( 'span', null, 'Liked' ) );
			done[ i ].parentNode.replaceChild( b, done[ i ] );
		}
	}

	/* ------------------------------------------------------------- profile */

	function statTile( value, label ) {
		var tile = el( 'div', 'cs-stat' );
		tile.appendChild( el( 'strong', null, value ) );
		tile.appendChild( el( 'span', null, label ) );
		return tile;
	}

	function followButton( user ) {
		var b = button( isFollowed( follows, user ) ? 'Following' : 'Follow',
			isFollowed( follows, user ) ? 'cs-primary cs-on' : 'cs-primary',
			function () {
				var next = toggleFollow( follows, user );
				if ( next === null ) {
					mw.notify( 'You are following ' + MAX_FOLLOWS +
						' accounts, which is all the feed can ask for in one ' +
						'request. Unfollow somebody first.', { type: 'warn' } );
					return;
				}
				saveFollows( next );
				b.textContent = isFollowed( follows, user ) ? 'Following' : 'Follow';
				b.className = 'cs-btn cs-primary' +
					( isFollowed( follows, user ) ? ' cs-on' : '' );
			} );
		b.title = 'Kept in this browser only. Nobody is told, and Commons ' +
			'stores no follower list.';
		return b;
	}

	function buildProfileCard( user, facts, images, thanks, thanksCapped ) {
		var card = el( 'section', 'cs-profile' ),
			cover = el( 'div', 'cs-cover' ),
			bar = el( 'div', 'cs-profile-bar' ),
			ident = el( 'div', 'cs-ident' ),
			actions = el( 'div', 'cs-actions' ),
			stats = el( 'div', 'cs-stats' ),
			strip, i, a, img, cell;

		// The cover is the person's newest upload, which is the one thing on a
		// Commons profile that is genuinely theirs and genuinely current.
		if ( images.length && images[ 0 ].thumburl ) {
			cover.style.backgroundImage = 'url("' +
				atWidth( images[ 0 ].thumburl, COVER_WIDTH ).replace( /"/g, '%22' ) + '")';
			cover.appendChild( link( pageUrl( images[ 0 ].title ), 'cs-cover-credit',
				'Newest upload: ' + images[ 0 ].title.replace( /^File:/, '' ) ) );
		} else {
			cover.className = 'cs-cover cs-cover-empty';
		}
		card.appendChild( cover );

		ident.appendChild( avatarOf( user, 88 ) );
		ident.appendChild( el( 'h2', 'cs-name', user ) );
		if ( facts.groups.length ) {
			ident.appendChild( el( 'div', 'cs-groups', facts.groups.join( ', ' ) ) );
		}
		bar.appendChild( ident );

		if ( user !== CONF.wgUserName ) {
			actions.appendChild( followButton( user ) );
		}
		actions.appendChild( link(
			pageUrl( 'User talk:' + user, { action: 'edit', section: 'new' } ),
			'cs-btn', 'Message' ) );
		// Photos and Timeline, not Uploads and Contributions: the page behind
		// each link is the same special page it always was, and the word in
		// front of it is the one a reader already has.
		actions.appendChild( link( pageUrl( 'Special:ListFiles/' + user ),
			'cs-btn', 'Photos' ) );
		actions.appendChild( link( pageUrl( 'Special:Contributions/' + user ),
			'cs-btn', 'Timeline' ) );
		bar.appendChild( actions );
		card.appendChild( bar );

		stats.appendChild( statTile( String( facts.edits ), 'edits' ) );
		stats.appendChild( statTile( countText( thanks, thanksCapped ),
			'likes received' ) );
		stats.appendChild( statTile( facts.joined ?
			relativeTime( facts.joined, Date.now() ) : 'before 2005', 'joined' ) );
		stats.appendChild( statTile( images.length >= RECENT_UPLOADS ?
			RECENT_UPLOADS + '+' : String( images.length ), 'recent photos' ) );
		card.appendChild( stats );

		if ( images.length ) {
			strip = el( 'div', 'cs-strip' );
			for ( i = 0; i < images.length; i++ ) {
				a = link( pageUrl( images[ i ].title ), 'cs-shot' );
				a.title = images[ i ].title.replace( /^File:/, '' );
				img = document.createElement( 'img' );
				img.src = images[ i ].thumburl || images[ i ].url;
				img.alt = '';
				img.loading = 'lazy';
				a.appendChild( img );
				strip.appendChild( a );
			}
			cell = el( 'div', 'cs-strip-wrap' );
			cell.appendChild( el( 'div', 'cs-strip-head', 'Photos' ) );
			cell.appendChild( strip );
			card.appendChild( cell );
		}
		return card;
	}

	// A generator answers in page order, not in the order it generated, so the
	// newest upload is not the first row: measured on this account the list came
	// back 3 September, 14 September, 5 September. The cover picture is the
	// newest one, so the sort is not decoration.
	function newestFirst( pages ) {
		var out = [], i, info;
		for ( i = 0; i < pages.length; i++ ) {
			info = ( pages[ i ].imageinfo || [] )[ 0 ];
			if ( info ) {
				out.push( {
					title: pages[ i ].title,
					thumburl: info.thumburl,
					url: info.url,
					timestamp: info.timestamp
				} );
			}
		}
		out.sort( function ( a, b ) {
			return apiTime( b.timestamp ) - apiTime( a.timestamp );
		} );
		return out;
	}

	// One request. The generator and list=users and list=logevents answer in
	// the same query, so a profile is a single round trip, and a repeat visit
	// inside ten minutes is none at all.
	function loadProfile( user ) {
		var cached = fetchStored( PROFILE_KEY + user );
		if ( cacheFresh( cached, Date.now(), PROFILE_TTL ) ) {
			return Promise.resolve( cached.data );
		}
		// list=allimages has no aiurlwidth, which was found by asking the live
		// API rather than by reading: it answered "Unrecognized parameter" and
		// every thumbnail came back undefined. As a generator it feeds
		// prop=imageinfo instead, which does take a width, and the profile is
		// still one request because list=users and list=logevents ride along.
		return api.get( {
			action: 'query',
			formatversion: 2,
			generator: 'allimages',
			gaiuser: user,
			gaisort: 'timestamp',
			gaidir: 'descending',
			gailimit: RECENT_UPLOADS,
			prop: 'imageinfo',
			iiprop: 'url|timestamp',
			iiurlwidth: THUMB_WIDTH,
			list: 'users|logevents',
			ususers: user,
			usprop: 'editcount|registration|groups',
			letype: 'thanks',
			letitle: 'User:' + user,
			lelimit: THANKS_CAP,
			leprop: 'title'
		} ).then( function ( data ) {
			var q = ( data && data.query ) || {},
				out = {
					user: ( q.users || [ {} ] )[ 0 ] || {},
					images: newestFirst( q.pages || [] ),
					thanks: ( q.logevents || [] ).length,
					thanksCapped: !!( data && data['continue'] &&
						data['continue'].lecontinue )
				};
			store( PROFILE_KEY + user, { v: CACHE_SHAPE, at: Date.now(), data: out } );
			return out;
		} );
	}

	// What Commons itself has said about somebody's pictures. Quality image,
	// valued image, featured picture: three assessments the community makes by
	// vote, each of which files the picture into a category of its own. The
	// count of that category is one request for all three, and it is the only
	// number on this profile that somebody else decided.
	//
	// A second request, not a third: the generator in the profile query owns
	// the titles parameter, so these cannot ride along with it. Both answers
	// are cached together for the ten minutes the profile is.
	function loadBadges( user ) {
		return api.get( {
			action: 'query',
			formatversion: 2,
			prop: 'categoryinfo',
			// Commons names these three categories two different ways and the
			// third one is the odd one: seen on a real file page, featured
			// pictures are filed under "Featured pictures by User:Name" with
			// the prefix, which is why that badge never appeared. Both
			// spellings are asked for and whichever exists answers.
			titles: [ 'Category:Quality images by ' + user,
				'Category:Quality images by User:' + user,
				'Category:Valued images by ' + user,
				'Category:Valued images by User:' + user,
				'Category:Featured pictures by ' + user,
				'Category:Featured pictures by User:' + user ].join( '|' )
		} ).then( function ( data ) {
			var pages = ( data.query || {} ).pages || [], out = [], seen = {},
				i, page, n, what;
			for ( i = 0; i < pages.length; i++ ) {
				page = pages[ i ];
				n = ( page.categoryinfo || {} ).files || 0;
				if ( page.missing !== undefined || !n ) {
					continue;
				}
				what = /Quality/.test( page.title ) ? 'quality images' :
					( /Valued/.test( page.title ) ? 'valued images' :
						'featured pictures' );
				// Both spellings of a category can exist. The badge is the
				// assessment, not the category, so it is said once.
				if ( seen[ what ] ) {
					continue;
				}
				seen[ what ] = 1;
				out.push( { count: n, what: what, title: page.title } );
			}
			return out;
		}, function () {
			// A profile without the badges is a profile; a profile that would
			// not draw because a category was missing is a bug.
			return [];
		} );
	}

	function badgeRow( badges ) {
		var row = el( 'div', 'cs-badges' ), i, badge;
		for ( i = 0; i < badges.length; i++ ) {
			badge = link( pageUrl( badges[ i ].title ), 'cs-badge' );
			badge.appendChild( el( 'strong', null, String( badges[ i ].count ) ) );
			badge.appendChild( el( 'span', null, ' ' + badges[ i ].what ) );
			row.appendChild( badge );
		}
		return row;
	}

	function enhanceProfile() {
		var user = sanitiseUser( CONF.wgRelevantUserName || CONF.wgTitle ),
			content = document.getElementById( 'mw-content-text' );
		if ( !user || !content ) {
			return;
		}
		loadProfile( user ).then( function ( d ) {
			// An account that does not exist answers with a missing user and
			// nothing else. A header over a red link would be inventing a
			// person, so there is no header.
			if ( d.user.missing !== undefined || d.user.invalid !== undefined ) {
				return;
			}
			// A query that answered nothing useful would draw a card reading
			// zero edits, zero thanks, joined before 2005, which is a portrait
			// of somebody who does not exist.
			if ( d.user.editcount === undefined && !d.user.registration ) {
				return;
			}
			var card = buildProfileCard( user,
				summariseProfile( d.user, Date.now() ),
				d.images, d.thanks, d.thanksCapped );
			content.insertBefore( card, content.firstChild );
			loadBadges( user ).then( function ( badges ) {
				var stats;
				if ( !badges.length ) {
					return;
				}
				stats = card.querySelector( '.cs-stats' );
				card.insertBefore( badgeRow( badges ),
					stats ? stats.nextSibling : null );
			} );
		}, function ( code ) {
			console.warn( '[commons-social] profile unavailable: ' + code );
		} );
	}

	/* ------------------------------------------------- talk as a thread */

	function isHeading( node ) {
		return node.nodeType === 1 && ( /^H[1-6]$/.test( node.nodeName ) ||
			( node.className && / ?mw-heading/.test( node.className ) ) );
	}

	// Sections as MediaWiki actually emits them: a heading, then everything up
	// to the next heading. Modern parser output wraps the heading in a div, old
	// cached output does not, so both shapes are accepted.
	function sectionsOf( root ) {
		var out = [], current = null, before = [], i, node;
		for ( i = 0; i < root.childNodes.length; i++ ) {
			node = root.childNodes[ i ];
			if ( node.nodeType === 3 && !String( node.nodeValue ).replace( /\s+/g, '' ) ) {
				continue;
			}
			if ( isHeading( node ) ) {
				current = { heading: node, nodes: [] };
				out.push( current );
			} else if ( current ) {
				current.nodes.push( node );
			} else if ( node.nodeType === 1 ) {
				// Everything above the first topic: the tabs, the welcome box,
				// the skip-to links, the language bar, the archive box. Kept
				// so it can be folded rather than thrown away.
				before.push( node );
			}
		}
		out.before = before;
		return out;
	}

	// The header of a Commons discussion page is a screen and a half of
	// notices before the first word anybody wrote. It is not noise, exactly:
	// it is the rules of the page, and somebody does need it once. So it
	// becomes one folded card at the top, closed, with the page name on it,
	// and opening it puts every one of those boxes back on the screen.
	function aboutCard( nodes ) {
		var card = el( 'section', 'cs-post cs-about' ),
			head = el( 'button', 'cs-about-head' ),
			body = el( 'div', 'cs-about-body cs-hidden' ),
			i;
		head.type = 'button';
		head.appendChild( el( 'span', 'cs-about-title',
			'About ' + CONF.wgPageName.replace( /_/g, ' ' ) ) );
		head.appendChild( el( 'span', 'cs-about-hint', 'Show' ) );
		head.addEventListener( 'click', function () {
			var open = !/cs-hidden/.test( body.className );
			body.className = 'cs-about-body' + ( open ? ' cs-hidden' : '' );
			head.lastChild.textContent = open ? 'Show' : 'Hide';
		} );
		for ( i = 0; i < nodes.length; i++ ) {
			body.appendChild( nodes[ i ] );
		}
		card.appendChild( head );
		card.appendChild( body );
		return card;
	}

	// Indentation, in document order. A dd that itself contains a nested list
	// yields the dd first and the nested items after it, which is the order a
	// person reads them in and the order the reply nesting is defined by.
	//
	// Every recursive call goes strictly DOWN the tree, into a list nested
	// inside an item. The first version of this handed an item back to itself
	// when it met one, which is a call with the identical argument and therefore
	// forever: on Commons:Village pump it threw RangeError, Maximum call stack
	// size exceeded, and the guard turned the whole talk rendering off. It went
	// unnoticed because a page whose comments are plain paragraphs, like most
	// user talk pages, has no list for it to happen in.
	function listsIn( element ) {
		var out = [], i, n;
		for ( i = 0; i < element.childNodes.length; i++ ) {
			n = element.childNodes[ i ];
			if ( n.nodeType === 1 && /^(DL|UL|OL)$/.test( n.nodeName ) ) {
				out.push( n );
			}
		}
		return out;
	}

	function collectBlocks( nodes, depth, out ) {
		var i, node, j, child, nested;
		out = out || [];
		depth = depth || 0;
		for ( i = 0; i < nodes.length; i++ ) {
			node = nodes[ i ];
			if ( node.nodeType !== 1 ) {
				continue;
			}
			if ( /^(DL|UL|OL)$/.test( node.nodeName ) ) {
				for ( j = 0; j < node.childNodes.length; j++ ) {
					child = node.childNodes[ j ];
					if ( child.nodeType !== 1 ) {
						continue;
					}
					if ( /^(DD|DT|LI)$/.test( child.nodeName ) ) {
						out.push( { el: child, depth: depth, item: true } );
						nested = listsIn( child );
						for ( var k = 0; k < nested.length; k++ ) {
							collectBlocks( [ nested[ k ] ], depth + 1, out );
						}
					} else if ( /^(DL|UL|OL)$/.test( child.nodeName ) ) {
						collectBlocks( [ child ], depth + 1, out );
					}
				}
			} else if ( /^(DD|DT|LI)$/.test( node.nodeName ) ) {
				// An item handed in on its own, which a section can start with.
				out.push( { el: node, depth: depth, item: true } );
				nested = listsIn( node );
				for ( j = 0; j < nested.length; j++ ) {
					collectBlocks( [ nested[ j ] ], depth + 1, out );
				}
			} else {
				out.push( { el: node, depth: depth } );
			}
		}
		return out;
	}

	// A list item's own content, with any nested list left out of it: the
	// nested list is somebody else's comment and is collected separately.
	function ownChildren( element ) {
		var out = [], i, n;
		for ( i = 0; i < element.childNodes.length; i++ ) {
			n = element.childNodes[ i ];
			if ( n.nodeType === 1 && /^(DL|UL|OL)$/.test( n.nodeName ) ) {
				continue;
			}
			out.push( n );
		}
		return out;
	}

	function textOfNodes( nodes ) {
		var s = '', i;
		for ( i = 0; i < nodes.length; i++ ) {
			s += nodes[ i ].textContent !== undefined ?
				nodes[ i ].textContent : ( nodes[ i ].nodeValue || '' );
		}
		return s;
	}

	// DiscussionTools stamps every signature it recognises with a comment id of
	// the form c-<author>-<yyyymmddhhmmss>-<section>. That is the wiki's own
	// answer to who wrote this and when, and it is right where reading the
	// links is wrong: a mass message signed by the person who wrote it and
	// delivered by MediaWiki message delivery has two names in the line, and
	// the permalink at the end of it points at the talk page, which is how
	// "last user link in the block" ended up attributing a message from GPSLeo
	// to the owner of the talk page it was left on.
	function parseCommentId( id ) {
		var m = /^c-(.+?)-(\d{14})/.exec( String( id || '' ) ), d;
		if ( !m ) {
			return null;
		}
		d = m[ 2 ];
		return {
			author: sanitiseUser( m[ 1 ].replace( /_/g, ' ' ) ),
			time: Date.UTC( Number( d.slice( 0, 4 ) ), Number( d.slice( 4, 6 ) ) - 1,
				Number( d.slice( 6, 8 ) ), Number( d.slice( 8, 10 ) ),
				Number( d.slice( 10, 12 ) ), Number( d.slice( 12, 14 ) ) )
		};
	}

	function userFromLink( a ) {
		var t = a.getAttribute( 'title' ) || '', m, href;
		// The timestamp at the end of a signature is a link to this very page
		// with a #c- fragment on it. It names a page, not a person.
		if ( /ext-discussiontools-init-timestamplink/.test( a.className || '' ) ||
			/#c-/.test( a.getAttribute( 'href' ) || '' ) ) {
			return null;
		}
		m = /^User(?: talk)?:(.+)$/.exec( t ) ||
			/^Special:Contributions\/(.+)$/.exec( t );
		if ( !m ) {
			try {
				href = decodeURIComponent( a.getAttribute( 'href' ) || '' );
			} catch ( e ) {
				href = a.getAttribute( 'href' ) || '';
			}
			m = /\/(?:wiki\/)?(?:User|User_talk):([^#?]+)/.exec( href ) ||
				/Special:Contributions\/([^#?]+)/.exec( href );
		}
		if ( !m ) {
			return null;
		}
		// [[User:X/sig]] names X, and a signature that links its own subpage is
		// common enough that dropping the subpage is the difference between an
		// author and a nonsense name.
		return sanitiseUser( String( m[ 1 ] ).replace( /\/.*$/, '' ) );
	}

	// The marker sits in the signature, so the last one in the block is the
	// signature of that block. A block with none is either an unsigned line or
	// a page DiscussionTools does not run on, and then the links are all there
	// is to go on.
	function signedBy( nodes ) {
		var marks = [], i, j, found, id;
		for ( i = 0; i < nodes.length; i++ ) {
			if ( nodes[ i ].nodeType !== 1 ) {
				continue;
			}
			if ( nodes[ i ].getAttribute &&
				nodes[ i ].getAttribute( 'data-mw-comment-sig' ) ) {
				marks.push( nodes[ i ].getAttribute( 'data-mw-comment-sig' ) );
			}
			found = nodes[ i ].querySelectorAll ?
				nodes[ i ].querySelectorAll( '[data-mw-comment-sig]' ) : [];
			for ( j = 0; j < found.length; j++ ) {
				marks.push( found[ j ].getAttribute( 'data-mw-comment-sig' ) );
			}
		}
		for ( i = marks.length - 1; i >= 0; i-- ) {
			id = parseCommentId( marks[ i ] );
			if ( id && id.author ) {
				return id;
			}
		}
		return null;
	}

	function userLinksIn( nodes ) {
		var out = [], i, j, found;
		for ( i = 0; i < nodes.length; i++ ) {
			if ( nodes[ i ].nodeType !== 1 ) {
				continue;
			}
			if ( nodes[ i ].nodeName === 'A' && userFromLink( nodes[ i ] ) ) {
				out.push( nodes[ i ] );
			}
			found = nodes[ i ].querySelectorAll ?
				nodes[ i ].querySelectorAll( 'a' ) : [];
			for ( j = 0; j < found.length; j++ ) {
				if ( userFromLink( found[ j ] ) ) {
					out.push( found[ j ] );
				}
			}
		}
		return out;
	}

	// What a signature is made of, and nothing else. Text nodes are only
	// accepted when they hold no letters, because a bold Support followed by a
	// signature would otherwise lose the word that was the entire comment.
	function isSigPiece( n ) {
		if ( n.nodeType === 3 ) {
			return !/[A-Za-zÀ-ɏ]/.test( n.nodeValue || '' );
		}
		if ( n.nodeType !== 1 ) {
			return false;
		}
		if ( n.nodeName === 'A' ) {
			return true;
		}
		if ( !/^(SPAN|SMALL|SUP|SUB|BDI|TIME)$/.test( n.nodeName ) ) {
			return false;
		}
		return !!( n.querySelector && n.querySelector( 'a' ) ) ||
			/\d{1,2}:\d{2}/.test( n.textContent || '' );
	}

	// What is left hanging when a signature is lifted out of the line. The
	// author is in the card header by then, so "Preceding unsigned comment
	// added by" with nothing after it, or the two dashes somebody types before
	// their signature, are the end of a sentence that is no longer there. Seen
	// on Commons:Village pump, where a whole thread ended on the word "by".
	function cutTrailingConnector( text ) {
		return String( text )
			.replace( /\s*(?:[-\u2013\u2014]{1,2}\s*)?Preceding unsigned comment added by\s*$/i, '' )
			.replace( /\s*(?:[-\u2013\u2014]{1,3})\s*$/, '' );
	}

	// {{unsigned}} renders as <small class="autosigned">, and the words of it
	// arrive split across several text nodes, so matching the phrase against a
	// single node does not find it: measured live, the last node of one held
	// only " comment added by ". The element is the reliable handle. Once the
	// signature has been lifted out of it, what is left has no timestamp in it
	// any more, and that is what says it is a leftover rather than an intact
	// note somebody else wrote.
	function dropUnsignedNote( body ) {
		var notes = body.querySelectorAll ?
			body.querySelectorAll( '.autosigned' ) : [], i, n;
		for ( i = notes.length - 1; i >= 0; i-- ) {
			n = notes[ i ];
			if ( /\d{1,2}:\d{2}/.test( n.textContent || '' ) ) {
				continue;
			}
			if ( n.parentNode ) {
				n.parentNode.removeChild( n );
			}
		}
	}

	// The last piece of text in the body, whatever it is nested in.
	function lastTextNode( node ) {
		var i, found;
		if ( node.nodeType === 3 ) {
			return /\S/.test( node.nodeValue || '' ) ? node : null;
		}
		for ( i = node.childNodes.length - 1; i >= 0; i-- ) {
			found = lastTextNode( node.childNodes[ i ] );
			if ( found ) {
				return found;
			}
		}
		return null;
	}

	// The author and the date are shown in the card header, so leaving them at
	// the end of the body as well is the same fact twice. Removing them is
	// conservative on purpose: if what would go is the whole comment, or if the
	// run does not end in a timestamp, nothing is touched.
	function trimSignature( body ) {
		var anchors = userLinksIn( [ body ] ), last, container, start, node,
			remove = [], text = '', i;
		if ( !anchors.length ) {
			return;
		}
		last = anchors[ anchors.length - 1 ];
		container = last.parentNode;
		if ( !container ) {
			return;
		}
		start = last;
		while ( start.previousSibling && isSigPiece( start.previousSibling ) ) {
			start = start.previousSibling;
		}
		node = start;
		while ( node ) {
			remove.push( node );
			text += node.textContent !== undefined ? node.textContent : ( node.nodeValue || '' );
			node = node.nextSibling;
		}
		if ( !SIG_RE.test( text ) ) {
			return;
		}
		for ( i = 0; i < remove.length; i++ ) {
			container.removeChild( remove[ i ] );
		}
		if ( !String( body.textContent || '' ).replace( /\s+/g, '' ) ) {
			for ( i = 0; i < remove.length; i++ ) {
				container.appendChild( remove[ i ] );
			}
			return;
		}
		if ( container !== body && container.parentNode &&
			!String( container.textContent || '' ).replace( /\s+/g, '' ) ) {
			container.parentNode.removeChild( container );
		}
		dropUnsignedNote( body );
		node = lastTextNode( body );
		if ( node ) {
			text = cutTrailingConnector( node.nodeValue );
			if ( text !== node.nodeValue ) {
				node.nodeValue = text;
			}
		}
	}

	// A comment the way a comment thread draws one: round avatar, a grey bubble
	// with the name in bold at the top of it, and underneath the bubble a row of
	// small actions. Like, Reply and the time, in that order, because that is
	// the order the eye already knows.
	// A comment is DECORATED WHERE IT IS. Nothing is moved into a card of ours
	// and nothing of the wiki's own structure is taken out of the document.
	//
	// The first version built new cards and moved the comment's nodes into
	// them, then removed the original <dl> and <dd> wrappers. DiscussionTools
	// inserts its reply editor relative to the nodes of the comment it was
	// asked about, so with those wrappers gone the tool went into reply mode,
	// the document title changed to "Replying on Commons:Help desk", and the
	// editor appeared nowhere at all: pressing Comment did, visibly, nothing.
	//
	// So: a class on the element the wiki already made, a header inserted at the
	// top of it, an action row appended at the bottom of it, and the reply
	// button moved into that row, which keeps it inside the same element and in
	// the same document order it was already in.
	function decorateComment( entry, isOpener ) {
		var host = entry.el,
			head = el( 'div', 'cs-c-head' ),
			actions = el( 'div', 'cs-c-actions' );

		host.className = ( host.className || '' ) + ' cs-c' +
			( isOpener ? ' cs-opener cs-clamp' : '' ) +
			( entry.depth > 0 ? ' cs-c-reply' : '' );

		head.appendChild( avatarOf( entry.author, isOpener ? 40 : 32 ) );
		head.appendChild( link( pageUrl( 'User:' + entry.author ), 'cs-author',
			entry.author ) );
		if ( entry.time ) {
			head.appendChild( el( 'span', 'cs-when',
				relativeTime( entry.time, Date.now() ) ) );
		}
		host.insertBefore( head, host.firstChild );

		actions.appendChild( likeCommentButton( entry ) );
		if ( entry.id ) {
			actions.appendChild( shareButton( entry.id ) );
		}
		// BEFORE the replies, not after them. A comment's replies are a list
		// nested inside it, so appending the row as the last child put it
		// underneath everything that answered it: on a thread ten deep that
		// came out as ten identical rows of Like, Share and Comment stacked at
		// the bottom of the post. The row belongs against the text it acts on.
		host.insertBefore( actions, listsIn( host )[ 0 ] || null );
		// The reply control is not looked for here: DiscussionTools may not
		// have added it yet. adoptReplyControls() brings it into this row
		// whenever it turns up, and it stays a child of the same comment.
		return host;
	}

	// DiscussionTools' own reply button, wearing the word for what it does
	// HERE. On the opening comment it adds a comment to the post, so it says
	// Comment; on a comment it answers that person, so it says Reply. That is
	// the distinction a feed makes and the one the wiki makes too: a reply to
	// the first comment of a section is a top level comment on the thread, and
	// a reply to somebody's comment is indented under it.
	function relabelReply( buttons, isOpener ) {
		var labels = buttons.querySelectorAll ?
			buttons.querySelectorAll( '.oo-ui-labelElement-label, a' ) : [],
			word = isOpener ? 'Comment' : 'Reply', i;
		if ( !/cs-replybtn/.test( buttons.className || '' ) ) {
			buttons.className += ' cs-replybtn';
		}
		for ( i = 0; i < labels.length; i++ ) {
			if ( /^\s*(reply|comment)\s*$/i.test( labels[ i ].textContent || '' ) ) {
				labels[ i ].textContent = word;
			}
		}
	}

	// Share is a link to this exact comment, which the wiki has anyway in the
	// shape of an anchor. Nothing is sent anywhere: it goes on the clipboard,
	// and if the browser will not have that, it goes in a box to copy by hand.
	function shareButton( commentId ) {
		var b = el( 'button', 'cs-act' ),
			url = location.origin + mw.util.getUrl( CONF.wgPageName ) + '#' + commentId;
		b.type = 'button';
		b.appendChild( icon( 'share' ) );
		b.appendChild( el( 'span', null, 'Share' ) );
		b.title = 'Copy a link to this comment';
		b.addEventListener( 'click', function () {
			if ( navigator.clipboard && navigator.clipboard.writeText ) {
				navigator.clipboard.writeText( url ).then( function () {
					mw.notify( 'Link copied.' );
				}, function () {
					window.prompt( 'Link to this comment:', url );
				} );
				return;
			}
			window.prompt( 'Link to this comment:', url );
		} );
		return b;
	}

	// Following a discussion is DiscussionTools' subscription, and it is done
	// through its own API rather than by pressing a link of its: measured on
	// User talk:Wilfredor, .ext-discussiontools-init-section-subscribe-link does
	// not exist any more. What the page has now is a section bar with a metadata
	// line and an overflow menu, and the subscribe control lives inside that
	// menu, which is not a thing another script can adopt. The API is stable and
	// documented: discussiontoolsgetsubscriptions reads the state of up to fifty
	// topics in one request, discussiontoolssubscribe changes one.
	function threadIdOf( heading ) {
		var h = heading.querySelector ?
			heading.querySelector( '[data-mw-thread-id]' ) : null;
		if ( !h && heading.getAttribute ) {
			h = heading.getAttribute( 'data-mw-thread-id' ) ? heading : null;
		}
		return h ? h.getAttribute( 'data-mw-thread-id' ) : null;
	}

	function paintFollow( btn, on ) {
		btn.textContent = on ? 'Following' : 'Follow';
		btn.className = 'cs-btn cs-follow' + ( on ? ' cs-on' : '' );
		btn.title = on ?
			'You get a notification when somebody posts in this discussion' :
			'Get a notification when somebody posts in this discussion';
	}

	// Where DiscussionTools draws its own subscribe button, that button is the
	// one to use: it is an OOUI widget with a bell on it, class
	// ext-discussiontools-init-section-subscribeButton, and it already knows
	// whether you are subscribed. Only its wording changes here, from
	// Subscribe to Follow, and it is moved next to the rest of the section
	// controls. Two buttons for one subscription is worse than either of them.
	function adoptSubscribeButton( heading, meta ) {
		var widget = heading.querySelector ?
			heading.querySelector( '.ext-discussiontools-init-section-subscribeButton' ) : null,
			label = widget ? widget.querySelector( '.oo-ui-labelElement-label' ) : null;

		function relabel() {
			var text = String( label.textContent || '' );
			if ( /^un/i.test( text ) || /subscribed/.test( widget.className || '' ) ) {
				label.textContent = 'Following';
			} else if ( /^(subscribe|follow)/i.test( text ) ) {
				label.textContent = 'Follow';
			}
		}

		if ( !widget || !label ) {
			return false;
		}
		relabel();
		// DiscussionTools rewrites the label when its own request comes back,
		// and there is no event to listen for.
		widget.addEventListener( 'click', function () {
			setTimeout( relabel, 400 );
			setTimeout( relabel, 1500 );
		} );
		widget.className += ' cs-adopted';
		meta.appendChild( widget );
		return true;
	}

	// Subscribing to a section of your own talk page is subscribing to being
	// told about your own talk page, which you already are.
	function ownTalkPage() {
		return Number( CONF.wgNamespaceNumber ) === 3 &&
			sanitiseUser( CONF.wgTitle ) === sanitiseUser( CONF.wgUserName );
	}

	function followButtonFor( threadId, meta ) {
		var btn = button( 'Follow', 'cs-follow', function () {
			var wanted = !subscribed[ threadId ];
			btn.disabled = true;
			api.postWithToken( 'csrf', {
				action: 'discussiontoolssubscribe',
				page: CONF.wgPageName,
				commentname: threadId,
				subscribe: wanted,
				formatversion: 2
			} ).then( function () {
				subscribed[ threadId ] = wanted;
				btn.disabled = false;
				paintFollow( btn, wanted );
			}, function ( code ) {
				btn.disabled = false;
				mw.notify( 'Could not change the subscription: ' + code,
					{ type: 'error' } );
			} );
		} );
		paintFollow( btn, !!subscribed[ threadId ] );
		followButtons.push( { id: threadId, btn: btn } );
		meta.appendChild( btn );
	}

	// One request for every topic on the page, after the page is drawn, and only
	// when somebody is logged in: an anonymous reader cannot subscribe to
	// anything and asking on their behalf would be a request for nothing.
	function loadSubscriptions() {
		var ids = [], i;
		for ( i = 0; i < followButtons.length; i++ ) {
			if ( ids.indexOf( followButtons[ i ].id ) < 0 && ids.length < 50 ) {
				ids.push( followButtons[ i ].id );
			}
		}
		if ( !ids.length || !CONF.wgUserName ) {
			return;
		}
		api.get( {
			action: 'discussiontoolsgetsubscriptions',
			commentname: ids,
			formatversion: 2
		} ).then( function ( data ) {
			var got = ( data && data.subscriptions ) || {}, j;
			for ( j in got ) {
				// 1 is subscribed, 0 is explicitly not, and a topic nobody has
				// ever pressed anything on is simply absent.
				subscribed[ j ] = got[ j ] === 1;
			}
			for ( j = 0; j < followButtons.length; j++ ) {
				paintFollow( followButtons[ j ].btn,
					!!subscribed[ followButtons[ j ].id ] );
			}
		}, function ( code ) {
			console.warn( '[commons-social] subscriptions unavailable: ' + code );
		} );
	}

	// The anchor of a comment is the VALUE of data-mw-comment-sig, not the id
	// of a data-mw-comment-start span: measured on Commons:Village pump there
	// were 84 signature markers and hardly any start markers, and the few
	// start markers that existed belonged to headings. Reading the wrong one
	// left Share off every post on the page.
	function commentIdIn( nodes ) {
		var i, j, found;
		for ( i = 0; i < nodes.length; i++ ) {
			if ( nodes[ i ].nodeType !== 1 ) {
				continue;
			}
			if ( nodes[ i ].getAttribute &&
				nodes[ i ].getAttribute( 'data-mw-comment-sig' ) ) {
				return nodes[ i ].getAttribute( 'data-mw-comment-sig' );
			}
			found = nodes[ i ].querySelectorAll ?
				nodes[ i ].querySelectorAll( '[data-mw-comment-sig]' ) : [];
			for ( j = 0; j < found.length; j++ ) {
				if ( found[ j ].getAttribute( 'data-mw-comment-sig' ) ) {
					return found[ j ].getAttribute( 'data-mw-comment-sig' );
				}
			}
		}
		return null;
	}

	// A thread is a post: somebody opened it, and everybody else commented on
	// it. That is the one structural idea in this file, and it is why the
	// opening comment is not drawn as a comment. It becomes the body of the
	// post, with its author at the top and the section title as the headline,
	// and the replies sit underneath it where replies go.
	// A thread is a post, and the post is built AROUND what the wiki drew
	// rather than out of it: the heading and every node of the section are moved
	// into one card, in the order they were in, with their own parents and
	// children untouched. Moving a node into a wrapper keeps the node; taking
	// its wrapper away does not, which is what broke the reply tool.
	function renderSection( sec ) {
		var blocks = collectBlocks( sec.nodes ),
			flat = [], i, own, text, links, author, said, post, top, byline,
			meta, threadId, opener, count, groups, slot, node;

		for ( i = 0; i < blocks.length; i++ ) {
			own = blocks[ i ].item ? ownChildren( blocks[ i ].el ) : [ blocks[ i ].el ];
			text = textOfNodes( own );
			said = signedBy( own );
			links = userLinksIn( own );
			author = said ? said.author :
				( links.length ? userFromLink( links[ links.length - 1 ] ) : null );
			if ( author && ( said || SIG_RE.test( text ) ) ) {
				flat.push( {
					el: blocks[ i ].el,
					depth: blocks[ i ].depth,
					author: author,
					time: said ? said.time : parseTimestamp( text ),
					id: commentIdIn( own )
				} );
			}
		}

		// Nothing recognisable is not a thread. A gallery, a vote count, a bot
		// report: left exactly as the wiki drew it.
		if ( !flat.length ) {
			return false;
		}

		opener = flat[ 0 ];
		groups = threadComments( flat.slice( 1 ) );
		count = flat.length - 1;

		for ( i = 0; i < flat.length; i++ ) {
			decorateComment( flat[ i ], i === 0 );
		}
		// The oldest comments of a long thread are folded away, the last three
		// stay open, and the button says how many are behind it.
		if ( groups.length > COMMENTS_SHOWN ) {
			for ( i = 0; i < groups.length - COMMENTS_SHOWN; i++ ) {
				hideGroup( groups[ i ], true );
			}
		}

		// The card, built around the section rather than out of it.
		post = el( 'article', 'cs-post' );
		top = el( 'header', 'cs-post-top' );
		top.appendChild( avatarOf( opener.author, 40 ) );
		byline = el( 'div', 'cs-byline' );
		byline.appendChild( link( pageUrl( 'User:' + opener.author ), 'cs-author',
			opener.author ) );
		byline.appendChild( el( 'div', 'cs-when', ( opener.time ?
			relativeTime( opener.time, Date.now() ) + ' \u00b7 ' : '' ) +
			CONF.wgPageName.replace( /_/g, ' ' ) ) );
		top.appendChild( byline );
		meta = el( 'div', 'cs-post-follow' );
		threadId = threadIdOf( sec.heading );
		// The subscribe button is NOT moved: it belongs to the heading, the
		// heading belongs to DiscussionTools, and it is put where it should look
		// by the stylesheet instead. Only a wiki that draws none gets ours.
		if ( !sec.heading.querySelector ||
			!sec.heading.querySelector( '.ext-discussiontools-init-section-subscribeButton' ) ) {
			if ( threadId && !ownTalkPage() ) {
				followButtonFor( threadId, meta );
			}
		}
		meta.appendChild( overflowMenu( sec.heading, post ) );
		top.appendChild( meta );

		// Put the card where the section starts, then move the section into it:
		// the heading first, then every node that followed it, in order.
		slot = el( 'div', 'cs-slot' );
		sec.heading.parentNode.insertBefore( slot, sec.heading );
		post.appendChild( top );
		post.appendChild( sec.heading );
		for ( i = 0; i < sec.nodes.length; i++ ) {
			post.appendChild( sec.nodes[ i ] );
		}
		if ( count ) {
			node = el( 'div', 'cs-tally', count + ' ' +
				plural( count, 'comment', 'comments' ) );
			post.insertBefore( node, flat[ 1 ] ? containerOf( post, flat[ 1 ].el ) : null );
		}
		if ( groups.length > COMMENTS_SHOWN ) {
			post.appendChild( moreCommentsButton(
				groups.length - COMMENTS_SHOWN, post ) );
		}
		post.appendChild( composer( post ) );
		slot.parentNode.replaceChild( post, slot );
		return post;
	}

	// Which child of the post contains this comment, so that something can be
	// inserted before it without reaching inside the wiki's own structure.
	function containerOf( post, node ) {
		var top = node;
		while ( top && top.parentNode && top.parentNode !== post ) {
			top = top.parentNode;
		}
		return top && top.parentNode === post ? top : null;
	}

	// Folding a comment away is a class on it and on its replies, not a move.
	function hideGroup( group, hidden ) {
		var i;
		setHidden( group.comment.el, hidden );
		for ( i = 0; i < group.replies.length; i++ ) {
			setHidden( group.replies[ i ].el, hidden );
		}
	}

	function setHidden( node, hidden ) {
		var has = /cs-folded/.test( node.className || '' );
		if ( hidden && !has ) {
			node.className += ' cs-folded';
		} else if ( !hidden && has ) {
			node.className = node.className.replace( / ?cs-folded/g, '' );
		}
	}

	// The three dots. Everything a post can do that is not one of the three
	// verbs goes in here, which is where the edit link of the section goes too:
	// [edit] beside a headline is wiki furniture, and a reader who wants it
	// knows to look under the dots.
	function overflowMenu( heading, post ) {
		var wrap = el( 'div', 'cs-menu' ),
			dots = el( 'button', 'cs-act cs-dots', '\u22ef' ),
			list = el( 'div', 'cs-menu-list' ),
			edit = heading.querySelector ?
				heading.querySelector( '.mw-editsection' ) : null,
			anchorEl = heading.querySelector ?
				heading.querySelector( '[id]' ) : null;

		dots.type = 'button';
		dots.title = 'More';
		dots.addEventListener( 'click', function ( ev ) {
			ev.stopPropagation();
			list.className = 'cs-menu-list' +
				( /cs-open/.test( list.className ) ? '' : ' cs-open' );
		} );
		document.addEventListener( 'click', function () {
			list.className = 'cs-menu-list';
		} );

		// The section edit link is a copy, not the original: taking it out of the
		// heading is the kind of move that broke the reply tool, so the heading
		// keeps everything it came with and the menu gets a link of its own.
		if ( edit && edit.querySelector( 'a' ) ) {
			list.appendChild( menuItem( 'Edit this section', function () {
				edit.querySelector( 'a' ).click();
			} ) );
		}
		if ( anchorEl && anchorEl.id ) {
			list.appendChild( menuItem( 'Copy link to this post', function () {
				copyLink( anchorEl.id );
			} ) );
		}
		list.appendChild( menuItem( 'Open the wikitext', function () {
			window.location.href = mw.util.getUrl( CONF.wgPageName,
				{ action: 'edit' } );
		} ) );
		list.appendChild( menuItem( 'Unfold the whole post', function () {
			var body = post.querySelector( '.cs-clamp' ), folded, i;
			if ( body ) {
				body.className = body.className.replace( ' cs-clamp', '' );
			}
			folded = post.querySelectorAll( '.cs-folded' );
			for ( i = 0; i < folded.length; i++ ) {
				setHidden( folded[ i ], false );
			}
		} ) );
		wrap.appendChild( dots );
		wrap.appendChild( list );
		return wrap;
	}

	function menuItem( label, onClick ) {
		var b = el( 'button', 'cs-menu-item', label );
		b.type = 'button';
		b.addEventListener( 'click', onClick );
		return b;
	}

	function copyLink( anchorId ) {
		var url = location.origin + mw.util.getUrl( CONF.wgPageName ) +
			'#' + anchorId;
		if ( navigator.clipboard && navigator.clipboard.writeText ) {
			navigator.clipboard.writeText( url ).then( function () {
				mw.notify( 'Link copied.' );
			}, function () {
				window.prompt( 'Link:', url );
			} );
			return;
		}
		window.prompt( 'Link:', url );
	}

	// The opening comment is the body of the post, so it is the one that gets a
	// fold when it runs long. Measured after it is in the document, because
	// nothing has a height before that.
	function foldLongPosts( root ) {
		var bodies = root.querySelectorAll( '.cs-opener.cs-clamp' ), i, body;

		function unfold( b, btn ) {
			return function () {
				b.className = b.className.replace( ' cs-clamp', '' );
				if ( btn.parentNode ) {
					btn.parentNode.removeChild( btn );
				}
			};
		}

		for ( i = 0; i < bodies.length; i++ ) {
			body = bodies[ i ];
			if ( !needsMore( body.scrollHeight, body.clientHeight ) ) {
				body.className = body.className.replace( ' cs-clamp', '' );
				continue;
			}
			( function ( b ) {
				var btn = el( 'button', 'cs-seemore', 'See more' );
				btn.type = 'button';
				btn.addEventListener( 'click', unfold( b, btn ) );
				if ( b.parentNode ) {
					b.parentNode.insertBefore( btn, b.nextSibling );
				}
			}( body ) );
		}
	}

	// The text of a section heading, and only that. The heading element also
	// holds DiscussionTools' section bar and the edit link, so reading its
	// textContent gave "SubscribeDuplicates/redundantLatest comment: 7 days
	// ago18 comments8 pe" in the column of topics.
	function headingText( post ) {
		var heading = post.querySelector( '.mw-heading, h2, h3, h4' ),
			inner = heading ? heading.querySelector( 'h2, h3, h4' ) : null,
			clone = ( inner || heading ),
			copy, junk, i;
		if ( !clone ) {
			return 'Topic';
		}
		copy = clone.cloneNode( true );
		junk = copy.querySelectorAll( '.ext-discussiontools-init-section-bar,' +
			'.ext-discussiontools-init-section-metadata,' +
			'.ext-discussiontools-init-section-subscribe,' +
			'.ext-discussiontools-init-section-subscribeButton,' +
			'.mw-editsection' );
		for ( i = 0; i < junk.length; i++ ) {
			if ( junk[ i ].parentNode ) {
				junk[ i ].parentNode.removeChild( junk[ i ] );
			}
		}
		return String( copy.textContent || 'Topic' )
			.replace( /\[\s*edit\s*\]/i, '' )
			.replace( /\s+/g, ' ' ).trim() || 'Topic';
	}

	// The right hand column. A feed has one, and on a wiki there is no chat
	// list to put in it, so it holds what a reader of a discussion page keeps
	// having to scroll back for: what this page is, and what is on it. On a
	// narrow window it is not drawn at all and the one line control above the
	// feed does the same work.
	function buildSideRail( posts, aboutNodes ) {
		var rail = el( 'aside', 'cs-side' ),
			card = el( 'div', 'cs-side-card' ),
			list = el( 'nav', 'cs-side-topics' ),
			i, row;

		card.appendChild( el( 'div', 'cs-side-head', posts.length + ' ' +
			plural( posts.length, 'topic', 'topics' ) + ' on this page' ) );
		for ( i = 0; i < posts.length; i++ ) {
			row = el( 'button', 'cs-side-topic',
				headingText( posts[ i ] ).slice( 0, 70 ) );
			row.type = 'button';
			( function ( post ) {
				row.addEventListener( 'click', function () {
					post.scrollIntoView( { block: 'start' } );
				} );
			}( posts[ i ] ) );
			list.appendChild( row );
		}
		card.appendChild( list );
		rail.appendChild( card );

		// The preamble of the page, which is the other thing a reader wants
		// once and never again, goes in the column instead of over the feed.
		if ( aboutNodes && aboutNodes.length ) {
			rail.appendChild( aboutCard( aboutNodes ) );
		}
		return rail;
	}

	// The table of contents of a discussion page is thirty rows of links above
	// the first thing anybody came to read. One line does the same work: the
	// topics, in order, in a control that jumps to one.
	function topicBar( posts ) {
		var bar = el( 'div', 'cs-topics' ),
			select = document.createElement( 'select' ),
			blank = document.createElement( 'option' ),
			i, option;

		blank.textContent = posts.length + ' ' +
			plural( posts.length, 'topic', 'topics' ) + ' on this page';
		blank.value = '';
		select.appendChild( blank );
		for ( i = 0; i < posts.length; i++ ) {
			option = document.createElement( 'option' );
			option.value = String( i );
			option.textContent = headingText( posts[ i ] ).slice( 0, 90 );
			select.appendChild( option );
		}
		select.addEventListener( 'change', function () {
			var chosen = posts[ Number( select.value ) ];
			if ( chosen ) {
				chosen.scrollIntoView( { block: 'start' } );
			}
		} );
		bar.appendChild( select );
		return bar;
	}

	// "View 9 previous comments", which is the one control on a post that
	// everybody presses without being told what it does.
	function moreCommentsButton( hidden, post ) {
		var b = el( 'button', 'cs-more', 'View ' + hidden + ' previous ' +
			plural( hidden, 'comment', 'comments' ) );
		b.type = 'button';
		b.addEventListener( 'click', function () {
			var closed = post.querySelectorAll( '.cs-folded' ), i;
			for ( i = 0; i < closed.length; i++ ) {
				setHidden( closed[ i ], false );
			}
			if ( b.parentNode ) {
				b.parentNode.removeChild( b );
			}
		} );
		return b;
	}

	// Commenting on a post is answering the post, not answering whoever spoke
	// last. The first version pressed the last reply button in the thread,
	// which on a long argument meant the new comment landed indented under
	// somebody else's reply fifteen levels down. The button to press is the
	// one on the OPENING comment: on a wiki that is a reply at the first
	// level, which is what a top level comment on a post is.
	function openerReplyButton( post ) {
		var opener = post.querySelector( '.cs-opener' );
		return opener ?
			opener.querySelector( '.cs-replybtn a, .cs-replybtn button' ) : null;
	}

	function commentOnPost( post ) {
		var button = openerReplyButton( post );
		if ( button ) {
			button.click();
			return;
		}
		// No reply tool on this page: the wiki's own new section form, which
		// is the other way to say something on a talk page.
		window.location.href = mw.util.getUrl( CONF.wgPageName,
			{ action: 'edit', section: 'new' } );
	}

	function commentJumpButton( post ) {
		var b = el( 'button', 'cs-act' );
		b.type = 'button';
		b.appendChild( icon( 'comment' ) );
		b.appendChild( el( 'span', null, 'Comment' ) );
		b.addEventListener( 'click', function () {
			commentOnPost( post );
		} );
		return b;
	}

	// The box at the foot of a post. It is not an editor of ours: pressing it
	// opens the reply tool, which is the thing that knows about signatures,
	// edit conflicts and the visual editor.
	function composer( post ) {
		var box = el( 'div', 'cs-composer' ),
			field = el( 'div', 'cs-composer-field',
				CONF.wgUserName ? 'Write a comment...' : 'Log in to comment' );
		box.appendChild( avatarOf( CONF.wgUserName || '?', 32 ) );
		box.appendChild( field );
		if ( CONF.wgUserName ) {
			field.addEventListener( 'click', function () {
				commentOnPost( post );
			} );
		}
		return box;
	}

	function enhanceTalk() {
		var root = document.querySelector( '#mw-content-text .mw-parser-output' ),
			sections, i, post, drawn;
		if ( !root ) {
			return;
		}
		sections = sectionsOf( root );
		drawn = [];
		for ( i = 0; i < sections.length; i++ ) {
			post = renderSection( sections[ i ] );
			if ( post ) {
				drawn.push( post );
			}
		}
		if ( !drawn.length ) {
			return;
		}
		// The topics go at the very top of the feed, above whatever headings the
		// page uses to group them, and the page's own preamble folds into a card
		// above that.
		root.insertBefore( topicBar( drawn ), root.firstChild );
		// The column takes the preamble with it, so it is built first and the
		// nodes are only put back over the feed when there is no column: what
		// the About card holds can only live in one place.
		if ( window.innerWidth >= SIDE_RAIL_MIN ) {
			document.body.appendChild( buildSideRail( drawn,
				sections.before || [] ) );
			// The room for it is reserved ONLY where it exists. The rule used
			// to apply to every wide page, so a category, a file page and a
			// list of changes all had 330 pixels of nothing down their right
			// hand side waiting for a column that was never built there.
			document.documentElement.className += ' cs-has-side';
		} else if ( sections.before && sections.before.length ) {
			root.insertBefore( aboutCard( sections.before ), root.firstChild );
		}
		// A heading whose section held no comments is a date or a group, not a
		// headline: on a feed it is a divider.
		for ( i = 0; i < sections.length; i++ ) {
			if ( sections[ i ].heading.parentNode === root &&
				sections[ i ].heading.className.indexOf( 'cs-divider' ) < 0 ) {
				sections[ i ].heading.className += ' cs-divider';
			}
		}
		foldLongPosts( root );
		// Whatever DiscussionTools has already added, and whatever it adds
		// from here on.
		adoptReplyControls( root );
		watchForReplyControls( root );
	}

	/* ------------------------------------------------------- who is that */

	// A name on a wiki is a blue word. Everywhere else people are a face, and
	// hovering one tells you who they are without leaving what you are
	// reading. Every piece of this already existed: the profile query, its ten
	// minute cache, the letter tile, the Follow button. What is new is that
	// they come to the pointer.
	//
	// It costs nothing until somebody hovers, and nothing at all the second
	// time they hover the same person: the answer is the one the profile card
	// uses, out of the same cache.
	function watchUserLinks() {
		var timer = null, leaving = null;

		function cancel() {
			if ( timer ) {
				clearTimeout( timer );
				timer = null;
			}
		}

		document.addEventListener( 'mouseover', function ( ev ) {
			var link = closestLink( ev.target ), name;
			if ( !link ) {
				return;
			}
			name = userFromLink( link );
			if ( !name || name === hoverFor ) {
				return;
			}
			cancel();
			// Not on the first pixel: a pointer crossing a line of text
			// passes over three names on its way somewhere else.
			timer = setTimeout( function () {
				showHoverCard( link, name );
			}, HOVER_DELAY );
		} );

		document.addEventListener( 'mouseout', function ( ev ) {
			var link = closestLink( ev.target );
			if ( !link && !closestOf( ev.target, 'cs-hovercard' ) ) {
				return;
			}
			cancel();
			if ( leaving ) {
				clearTimeout( leaving );
			}
			// A grace period, because the pointer has to cross the gap
			// between the word and the card to reach the card.
			leaving = setTimeout( hideHoverCard, HOVER_GRACE );
		} );

		document.addEventListener( 'mouseover', function ( ev ) {
			if ( closestOf( ev.target, 'cs-hovercard' ) && leaving ) {
				clearTimeout( leaving );
				leaving = null;
			}
		} );
	}

	function closestLink( node ) {
		var at = node;
		while ( at && at.nodeName ) {
			if ( at.nodeName === 'A' ) {
				return at;
			}
			at = at.parentNode;
		}
		return null;
	}

	function hideHoverCard() {
		if ( hoverCard && hoverCard.parentNode ) {
			hoverCard.parentNode.removeChild( hoverCard );
		}
		hoverCard = null;
		hoverFor = null;
	}

	function showHoverCard( link, name ) {
		var box = link.getBoundingClientRect();
		hideHoverCard();
		hoverFor = name;
		hoverCard = el( 'div', 'cs-hovercard' );
		hoverCard.appendChild( el( 'div', 'cs-empty', 'Loading.' ) );
		document.body.appendChild( hoverCard );
		// Above the word if there is no room under it, and never off the side.
		hoverCard.style.left = Math.max( 8, Math.min(
			box.left + window.pageXOffset,
			window.innerWidth - HOVER_WIDTH - 8 ) ) + 'px';
		hoverCard.style.top = ( box.bottom + window.pageYOffset + 6 ) + 'px';
		loadProfile( name ).then( function ( d ) {
			if ( hoverFor !== name || !hoverCard ) {
				return;
			}
			drawHoverCard( name, d );
		}, function () {
			if ( hoverCard ) {
				hoverCard.textContent = '';
				hoverCard.appendChild( el( 'div', 'cs-empty',
					'Nothing could be read about this account.' ) );
			}
		} );
	}

	function drawHoverCard( name, d ) {
		var facts = summariseProfile( d.user || {}, Date.now() ),
			head = el( 'div', 'cs-hover-head' ),
			strip = el( 'div', 'cs-hover-strip' ),
			stats = el( 'div', 'cs-hover-stats' ),
			actions = el( 'div', 'cs-hover-actions' ),
			i, shot, img;

		hoverCard.textContent = '';
		head.appendChild( avatarOf( name, 44 ) );
		( function () {
			var who = el( 'div', 'cs-hover-who' );
			who.appendChild( link( pageUrl( 'User:' + name ), 'cs-author', name ) );
			if ( facts.groups.length ) {
				who.appendChild( el( 'div', 'cs-groups',
					facts.groups.join( ', ' ) ) );
			}
			head.appendChild( who );
		}() );
		hoverCard.appendChild( head );

		stats.appendChild( el( 'span', null, String( facts.edits ) + ' edits' ) );
		stats.appendChild( el( 'span', null,
			countText( d.thanks, d.thanksCapped ) + ' likes' ) );
		if ( facts.joined ) {
			stats.appendChild( el( 'span', null,
				'joined ' + relativeTime( facts.joined, Date.now() ) ) );
		}
		hoverCard.appendChild( stats );

		for ( i = 0; i < ( d.images || [] ).length && i < HOVER_SHOTS; i++ ) {
			shot = link( pageUrl( d.images[ i ].title ), 'cs-hover-shot' );
			img = document.createElement( 'img' );
			img.src = d.images[ i ].thumburl || d.images[ i ].url;
			img.alt = '';
			img.loading = 'lazy';
			shot.appendChild( img );
			strip.appendChild( shot );
		}
		if ( strip.childNodes.length ) {
			hoverCard.appendChild( strip );
		}

		if ( name !== CONF.wgUserName ) {
			actions.appendChild( followButton( name ) );
		}
		actions.appendChild( link(
			pageUrl( 'User talk:' + name, { action: 'edit', section: 'new' } ),
			'cs-btn', 'Message' ) );
		actions.appendChild( link( pageUrl( 'Special:ListFiles/' + name ),
			'cs-btn', 'Photos' ) );
		hoverCard.appendChild( actions );
	}

	/* ----------------------------------------------------------- a diff */

	// A diff is the most read screen on a wiki after an article, and it is
	// still a bordered table of monospace with two grey headers. The words a
	// diff is made of are the ones a code review uses: what came out, what
	// went in, and who did it. So: a card, a face on each of the two headers,
	// and the lines painted the way every review tool paints them.
	function enhanceDiff() {
		var table = document.querySelector( 'table.diff' ),
			heads, i, cell, who;
		if ( !table || /cs-diff/.test( table.className || '' ) ) {
			return;
		}
		table.className += ' cs-diff';
		heads = table.querySelectorAll( '.diff-otitle, .diff-ntitle' );
		for ( i = 0; i < heads.length; i++ ) {
			cell = heads[ i ];
			who = cell.querySelector( '.mw-userlink' );
			if ( !who ) {
				continue;
			}
			cell.insertBefore( avatarOf( who.textContent, 28 ),
				cell.firstChild );
		}
	}

	/* ------------------------------------------------------- a timeline */

	// A history, a list of contributions, a watchlist and a log are all the
	// same thing on a wiki: one line per change, with the time, who did it,
	// where, and what they said about it. The software draws them as a bulleted
	// list of links run together. They are the last screens here that still
	// looked like 2010, and they are where the profile's own Timeline and
	// Photos links land, so a reader who presses those arrives somewhere else.
	//
	// The line is not rebuilt. A face goes at the front of it and the rest is
	// paint, which is the rule the reply tool taught.
	function withoutNamespace( title ) {
		var text = String( title || '' ).replace( /^[^:]{2,20}:/, '' );
		return text.replace( /^.*\//, '' ) || String( title || '?' );
	}

	function enhanceTimeline() {
		var rows = document.querySelectorAll(
				'ul.mw-contributions-list li, .mw-changeslist li, ul.special li' ),
			heads = document.querySelectorAll( '.mw-index-pager-list-header' ),
			i, row, who, face;

		for ( i = 0; i < rows.length; i++ ) {
			row = rows[ i ];
			if ( /cs-row-item/.test( row.className || '' ) ) {
				continue;
			}
			row.className = ( row.className || '' ) + ' cs-row-item';
			// On a history the face is whoever made the change; on a list of
			// somebody's own contributions every line is theirs, so the face
			// belongs to the page that was changed instead.
			who = row.querySelector( '.mw-userlink' ) ||
				row.querySelector( '.mw-contributions-title' ) ||
				row.querySelector( 'a.mw-changeslist-date' );
			// A page called "User:Wilfredor/commons-social.js" is not a person
			// called U: the namespace in front of a title is not what tells
			// one row from another.
			face = avatarOf( withoutNamespace( who ? who.textContent : '?' ), 32 );
			face.className += ' cs-row-face';
			row.insertBefore( face, row.firstChild );
		}
		for ( i = 0; i < heads.length; i++ ) {
			heads[ i ].className += ' cs-day';
		}
	}

	// Special:ListFiles is the Photos tab of a profile and it arrives without a
	// single photograph in it: the table has a date, a name, a size and a
	// description. The names are all there, so one request brings the pictures
	// for the whole page, fifty at a time, which is what prop=imageinfo takes.
	function showPhotosInList() {
		var rows = document.querySelectorAll( 'table.listfiles tr' ),
			titles = [], cells = {}, i, link, name;

		// Measured on Special:ListFiles: the table DOES have a thumbnail
		// column, it was simply empty until the pictures in it had loaded.
		// Asking for fifty more of the same pictures is a request nobody
		// needed and a second copy of each one in the row.
		if ( document.querySelector( 'table.listfiles .TablePager_col_thumb img' ) ) {
			return;
		}

		for ( i = 0; i < rows.length; i++ ) {
			link = rows[ i ].querySelector( 'a[title^="File:"]' );
			if ( !link ) {
				continue;
			}
			name = link.getAttribute( 'title' );
			if ( !cells[ name ] && titles.length < 50 ) {
				titles.push( name );
				cells[ name ] = link;
			}
		}
		if ( !titles.length ) {
			return;
		}
		api.get( {
			action: 'query',
			formatversion: 2,
			titles: titles.join( '|' ),
			prop: 'imageinfo',
			iiprop: 'url',
			iiurlwidth: LIST_THUMB
		} ).then( function ( data ) {
			var pages = ( data.query || {} ).pages || [], j, page, info, img;
			for ( j = 0; j < pages.length; j++ ) {
				page = pages[ j ];
				info = ( page.imageinfo || [] )[ 0 ];
				if ( !info || !info.thumburl || !cells[ page.title ] ) {
					continue;
				}
				img = document.createElement( 'img' );
				img.src = info.thumburl;
				img.alt = '';
				img.loading = 'lazy';
				img.className = 'cs-list-shot';
				cells[ page.title ].parentNode.insertBefore( img,
					cells[ page.title ] );
			}
		}, function ( code ) {
			console.warn( '[commons-social] photos unavailable: ' + code );
		} );
	}

	/* -------------------------------------------------- a wall of files */

	// One line with a Show on it, standing in for a heading and the block
	// under it. The block is not moved and not emptied: it is hidden, and the
	// line puts it back. Everything a file page knows is still on the file
	// page; what changes is that it is not all shouted at once.
	function foldSection( heading, body, label ) {
		var line, hint;
		if ( !heading || !body || /cs-folded-section/.test( body.className ) ) {
			return null;
		}
		line = el( 'button', 'cs-fold' );
		line.type = 'button';
		line.appendChild( el( 'span', 'cs-fold-label', label ) );
		hint = el( 'span', 'cs-fold-hint', 'Show' );
		line.appendChild( hint );
		body.className += ' cs-folded-section cs-hidden';
		heading.className = ( heading.className || '' ) + ' cs-hidden';
		line.addEventListener( 'click', function () {
			var open = /cs-hidden/.test( body.className );
			body.className = body.className.replace( / ?cs-hidden/, '' ) +
				( open ? '' : ' cs-hidden' );
			hint.textContent = open ? 'Hide' : 'Show';
		} );
		heading.parentNode.insertBefore( line, heading );
		return line;
	}

	// How many rows a table has, not counting the row of column names.
	function rowCount( table ) {
		var rows = table ? table.querySelectorAll( 'tr' ) : [];
		return Math.max( 0, rows.length - 1 );
	}

	// The three blocks at the foot of every file page: who uploaded which
	// version when, what uses the file, and what the camera recorded. Each one
	// is a table or a list that somebody reads once in a hundred visits.
	function foldFileDetails() {
		var history = document.getElementById( 'mw-imagepage-section-filehistory' ),
			usage = document.getElementById( 'mw-imagepage-section-linkstoimage' ),
			// Measured on a live file page: the EXIF block is a div with the
			// class mw-imagepage-section-metadata after an h2#metadata, not
			// the table class this first looked for, and the whole section
			// stayed open.
			meta = document.querySelector( '.mw-imagepage-section-metadata' ) ||
				document.querySelector( 'table.mw_metadata' ),
			versions, used, note;

		if ( history ) {
			versions = rowCount( history.querySelector( 'table.filehistory' ) );
			foldSection( headingBefore( history ), history,
				versions > 1 ? versions + ' versions of this file' :
					'File history' );
			note = history.querySelector( 'p' );
			if ( note ) {
				note.className = ( note.className || '' ) + ' cs-quiet';
			}
		}
		if ( usage ) {
			used = ( usage.querySelectorAll( 'li' ) || [] ).length;
			foldSection( headingBefore( usage ), usage,
				used ? 'Used on ' + used + ' ' + plural( used, 'page', 'pages' ) :
					'File usage' );
		}
		if ( meta ) {
			foldSection( headingBefore( meta ), meta, 'Camera and file details' );
		}
	}

	// The heading a block belongs to is the element before it, which on a file
	// page is an h2 the software put there.
	function headingBefore( node ) {
		var at = node.previousElementSibling;
		while ( at ) {
			if ( /^H[1-6]$/.test( at.nodeName ) ||
				( at.className && / ?mw-heading/.test( at.className ) ) ) {
				return at;
			}
			at = at.previousElementSibling;
		}
		return null;
	}

	// A category is a set of albums and a set of photographs. MediaWiki lists
	// the albums as links in columns under letters of the alphabet, with the
	// counts in brackets after each one. Same links, same counts, drawn as
	// cards: the counts are read out of the page rather than asked for, which
	// is why this costs nothing.
	function enhanceCategoryPage() {
		var subcats = document.getElementById( 'mw-subcategories' ),
			media = document.getElementById( 'mw-category-media' ),
			pages = document.getElementById( 'mw-pages' );
		if ( subcats ) {
			albumGrid( subcats );
		}
		quietHeading( media, 'Photos' );
		quietHeading( pages, 'Pages' );
	}

	// The wordy line under a heading says the same number the heading area can
	// say in two words, so the heading becomes a small label and the line goes.
	function quietHeading( block, label ) {
		var heading, note;
		if ( !block ) {
			return;
		}
		heading = headingBefore( block ) ||
			block.querySelector( 'h2, .mw-heading' );
		note = block.querySelector( 'p' );
		if ( heading ) {
			heading.className = ( heading.className || '' ) + ' cs-hidden';
			block.parentNode.insertBefore( el( 'div', 'cs-section-label', label ),
				block );
		}
		if ( note && /following|category has/.test( note.textContent || '' ) ) {
			note.className = ( note.className || '' ) + ' cs-hidden';
		}
	}

	// The albums are the wiki's own list, decorated. The first version built a
	// grid of its own and hid the list, and that broke two things at once on
	// Category:Files of Wilfredor by Subject: the little triangle that expands a
	// subcategory stopped working, because the tree it belongs to was hidden,
	// and every card came out blank, because the first <a> in one of those list
	// items is the EXPANDER, an anchor with no text and no href. Both are the
	// same mistake as rebuilding a discussion: take the markup apart and the
	// behaviour goes with it.
	function albumGrid( subcats ) {
		var items = subcats.querySelectorAll( '.mw-category-group li, .mw-category li' ),
			heading = headingBefore( subcats ) ||
				subcats.querySelector( 'h2, .mw-heading' ),
			parent = String( CONF.wgTitle || '' ),
			drawn = 0, i, note, names, link, tail;

		// What all of them end with, said once in the label instead of 127
		// times in the cards.
		names = [];
		for ( i = 0; i < items.length; i++ ) {
			link = items[ i ].querySelector( 'a[href*="/wiki/Category:"]' );
			if ( link && String( link.textContent || '' ).replace( /\s/g, '' ) ) {
				names.push( link.textContent );
			}
		}
		tail = commonTail( names );
		for ( i = 0; i < items.length; i++ ) {
			drawn += decorateAlbum( items[ i ], parent, tail ) ? 1 : 0;
		}
		if ( !drawn ) {
			return;
		}
		if ( heading ) {
			heading.className = ( heading.className || '' ) + ' cs-hidden';
		}
		note = subcats.querySelector( 'p' );
		if ( note && /category has|following/.test( note.textContent || '' ) ) {
			note.className = ( note.className || '' ) + ' cs-hidden';
		}
		// The words every one of them ended with, said once here instead of on
		// every card.
		subcats.insertBefore( el( 'div', 'cs-section-label', drawn + ' ' +
			plural( drawn, 'album', 'albums' ) +
			( tail && names.length ?
				' \u00b7 all ' + lastWords( names[ 0 ], tail ) : '' ) ),
			subcats.firstChild );
	}

	// One album, in place. A cover at the front, a shorter name, and the count
	// the page already carried. The expander and the children it opens are not
	// touched at all.
	function decorateAlbum( item, parent, tail ) {
		var link = item.querySelector( 'a[href*="/wiki/Category:"]' ),
			count = item.querySelector( 'span[title]' ),
			cover, name;
		// An item with no category link in it is not an album: on a tree page
		// the first anchor is the expander, which has neither text nor href.
		if ( !link || !String( link.textContent || '' ).replace( /\s/g, '' ) ||
			/cs-album/.test( item.className || '' ) ) {
			return false;
		}
		item.className = ( item.className || '' ) + ' cs-album';
		cover = el( 'span', 'cs-album-cover', initialsOf( link.textContent ) );
		cover.style.background = colourFor( link.textContent );
		item.insertBefore( cover, item.firstChild );
		if ( !link.getAttribute( 'title' ) ) {
			link.setAttribute( 'title', link.textContent );
		}
		name = shortAlbumName( link.textContent, parent );
		link.textContent = tail ? dropTail( name, tail ) || name : name;
		if ( count ) {
			count.className = ( count.className || '' ) + ' cs-album-count';
			// "(1 C, 4 F)" is shorthand for people who already know it. The
			// title attribute beside it is the sentence, and it is the one
			// this can read out loud.
			count.textContent = albumCount( count.getAttribute( 'title' ) ||
				count.textContent );
		}
		return true;
	}

	// The words every album in the list ends with. On Category:Files of
	// Wilfredor by Subject all 127 of them end in "by Wilfredor", and the
	// parent is called something else entirely, so comparing each child with
	// its parent finds nothing: the repetition is between the SIBLINGS. Two
	// words or more, shared by nearly all of them, and never the whole name.
	function commonTail( names ) {
		var shortest = null, depth = 0, best = 0, i, j, word, agree;
		for ( i = 0; i < names.length; i++ ) {
			j = String( names[ i ] || '' ).split( ' ' ).length;
			shortest = shortest === null ? j : Math.min( shortest, j );
		}
		if ( names.length < 3 || shortest === null ) {
			return 0;
		}
		for ( depth = 1; depth < shortest; depth++ ) {
			word = null;
			agree = 0;
			for ( i = 0; i < names.length; i++ ) {
				j = String( names[ i ] ).split( ' ' );
				j = ( j[ j.length - depth ] || '' ).toLowerCase();
				if ( word === null ) {
					word = j;
				}
				agree += ( j === word && j ) ? 1 : 0;
			}
			if ( agree / names.length < 0.7 ) {
				break;
			}
			best = depth;
		}
		return best >= 2 ? best : 0;
	}

	// The words that were dropped, for the label that says them once.
	function lastWords( name, words ) {
		var parts = String( name || '' ).split( ' ' );
		return parts.slice( Math.max( 0, parts.length - words ) ).join( ' ' );
	}

	function dropTail( name, words ) {
		var parts = String( name || '' ).split( ' ' );
		if ( !words || words >= parts.length ) {
			return String( name || '' );
		}
		return parts.slice( 0, parts.length - words ).join( ' ' );
	}

	// "Museums by Wilfredor" holding "BMW Museum by Wilfredor", "Munich
	// Residenz by Wilfredor", "Vatican Museums by Wilfredor": the last words
	// are the same on every card and they are the words of the page the reader
	// is already on. The shared tail goes, and what is left is what tells one
	// album from another. Nothing is stripped unless the parent ends the same
	// way, so a tree that does not repeat itself is left alone.
	function shortAlbumName( child, parent ) {
		var kid = String( child || '' ).split( ' ' ),
			mum = String( parent || '' ).split( ' ' ),
			shared = 0;
		while ( shared < kid.length - 1 && shared < mum.length &&
			kid[ kid.length - 1 - shared ].toLowerCase() ===
				mum[ mum.length - 1 - shared ].toLowerCase() ) {
			shared++;
		}
		// One shared word is usually a coincidence ("Museum"), two or more is
		// the pattern this is for ("by Wilfredor", "in Quebec City").
		if ( shared < 2 ) {
			return String( child || '' );
		}
		return kid.slice( 0, kid.length - shared ).join( ' ' ) ||
			String( child || '' );
	}

	// "Contains 0 subcategories, 0 pages, and 74 files" is already in the page,
	// on the span the software puts after the link. It only has to be said
	// shorter.
	function albumCount( text ) {
		var files = /(\d[\d,]*)\s+files?/i.exec( String( text || '' ) ),
			subs = /(\d[\d,]*)\s+subcategor/i.exec( String( text || '' ) ),
			out = [];
		if ( files && files[ 1 ] !== '0' ) {
			out.push( files[ 1 ] + ' ' +
				plural( Number( files[ 1 ].replace( /,/g, '' ) ), 'photo', 'photos' ) );
		}
		if ( subs && subs[ 1 ] !== '0' ) {
			out.push( subs[ 1 ] + ' ' +
				plural( Number( subs[ 1 ].replace( /,/g, '' ) ), 'album', 'albums' ) );
		}
		return out.join( ' \u00b7 ' ) || 'Empty';
	}


	// MediaWiki asks for 120 pixel thumbnails in a gallery, which is the right
	// size for the boxes it draws and too small for a tile of 200 and more:
	// stretched, they look soft.
	//
	// The sharper one has to be a width the servers will actually serve. The
	// first version of this rewrote the width in the URL to 320 and EVERY
	// PICTURE ON THE PAGE WENT BLANK: tested against the live thumbnailer on a
	// 5628 pixel wide file, 120 and 250 loaded and 320 and 400 did not. Commons
	// does not render an arbitrary size on demand for a large original.
	//
	// What is certainly available is what the page already names: the srcset
	// beside each picture, which the software filled with the sizes it had.
	// The biggest of those is the one to use, and if it fails anyway the
	// original goes back.
	function widestInSrcset( srcset ) {
		var entries = String( srcset || '' ).split( ',' ),
			best = null, bestAt = 0, i, bits, size;
		for ( i = 0; i < entries.length; i++ ) {
			bits = entries[ i ].replace( /^\s+|\s+$/g, '' ).split( /\s+/ );
			if ( !bits[ 0 ] ) {
				continue;
			}
			size = parseFloat( bits[ 1 ] || '1' ) || 1;
			if ( size >= bestAt ) {
				bestAt = size;
				best = bits[ 0 ];
			}
		}
		return best;
	}

	function sharpenGallery( root ) {
		var shots = root.querySelectorAll( 'ul.gallery .thumb img' ),
			i, img, wider;
		for ( i = 0; i < shots.length; i++ ) {
			img = shots[ i ];
			wider = widestInSrcset( img.getAttribute( 'srcset' ) );
			if ( !wider || wider === img.getAttribute( 'src' ) ) {
				continue;
			}
			( function ( picture, fallback ) {
				picture.addEventListener( 'error', function once() {
					picture.removeEventListener( 'error', once );
					picture.setAttribute( 'src', fallback );
				} );
			}( img, img.getAttribute( 'src' ) ) );
			img.setAttribute( 'src', wider );
		}
	}

	/* ------------------------------------------------------ a photograph */

	// A file page on Commons puts the picture between a line about preview
	// sizes and a table of previous versions. In a feed the picture IS the
	// page: it sits on a ground of its own, with its name over it and a row of
	// actions under it, and everything the wiki knows about it follows in a
	// card below. None of it is moved: the parts are decorated where they are.
	function enhanceFilePage() {
		var shell = document.querySelector( '.fullImageLink, .fullMedia' ),
			actions;
		if ( !shell || shell.querySelector( '.cs-photo-actions' ) ) {
			return;
		}
		shell.className += ' cs-photo';

		actions = el( 'div', 'cs-photo-actions' );
		// prefs.likes, not WHAT.likes: the second one answers "is this a page
		// with revisions on it", which a file page is not, and the Like button
		// went missing from every photograph on Commons because of it.
		if ( prefs.likes && CONF.wgUserName ) {
			actions.appendChild( photoLikeButton() );
		}
		actions.appendChild( photoShareButton() );
		actions.appendChild( fullSizeLink( shell ) );
		shell.appendChild( actions );
	}

	// Liking a photograph is thanking whoever put it here, which is the person
	// who made the first revision of its page. One request, on the press.
	function photoLikeButton() {
		var b = el( 'button', 'cs-act' );
		b.type = 'button';
		b.appendChild( icon( 'like' ) );
		b.appendChild( el( 'span', null, 'Like' ) );
		b.title = 'Like this photograph. On Commons a like is public thanks ' +
			'to the person who uploaded it, and it cannot be undone';
		b.addEventListener( 'click', function () {
			b.disabled = true;
			api.get( {
				action: 'query',
				formatversion: 2,
				prop: 'revisions',
				titles: CONF.wgPageName,
				rvprop: 'ids|user',
				rvdir: 'newer',
				rvlimit: 1
			} ).then( function ( data ) {
				var page = ( ( data.query || {} ).pages || [] )[ 0 ],
					rev = page && ( page.revisions || [] )[ 0 ];
				if ( !rev ) {
					b.disabled = false;
					mw.notify( 'The upload could not be found, so there is ' +
						'nothing to like.', { type: 'warn' } );
					return;
				}
				return sendLike( rev.revid, b );
			}, function ( code ) {
				b.disabled = false;
				mw.notify( 'The history could not be read: ' + code,
					{ type: 'error' } );
			} );
		} );
		return b;
	}

	function photoShareButton() {
		var b = el( 'button', 'cs-act' ),
			url = location.origin + mw.util.getUrl( CONF.wgPageName );
		b.type = 'button';
		b.appendChild( icon( 'share' ) );
		b.appendChild( el( 'span', null, 'Share' ) );
		b.title = 'Copy a link to this file';
		b.addEventListener( 'click', function () {
			if ( navigator.clipboard && navigator.clipboard.writeText ) {
				navigator.clipboard.writeText( url ).then( function () {
					mw.notify( 'Link copied.' );
				}, function () {
					window.prompt( 'Link to this file:', url );
				} );
				return;
			}
			window.prompt( 'Link to this file:', url );
		} );
		return b;
	}

	// The wiki already links the original, in the line above the picture that
	// nobody reads. Same link, said the way a photograph viewer says it.
	function fullSizeLink( shell ) {
		var original = shell.querySelector( 'a.internal, .fullMedia a' ),
			a = el( 'a', 'cs-act', 'Full size' );
		a.href = original ? original.getAttribute( 'href' ) :
			mw.util.getUrl( CONF.wgPageName );
		a.title = 'Open the file at its full resolution';
		return a;
	}

	/* ----------------------------------------------------------- the feed */

	// One request per followed account, and only for the accounts whose answer
	// has gone stale. The pipe separated ucuser that would have done all of
	// them at once is in the note on MAX_FOLLOWS: it times out on Commons.
	function loadOne( name ) {
		return api.get( {
			action: 'query',
			formatversion: 2,
			list: 'usercontribs',
			ucuser: name,
			uclimit: FEED_PER_USER,
			ucprop: 'title|timestamp|comment|ids|flags|sizediff'
		} ).then( function ( data ) {
			var rows = ( data.query && data.query.usercontribs ) || [];
			store( FEED_KEY + name, { v: CACHE_SHAPE, at: Date.now(), rows: rows } );
			return rows;
		} );
	}

	function loadFeed( force ) {
		var now = Date.now(), fresh = [], stale = [], i, cached;
		if ( !follows.length ) {
			return Promise.resolve( [] );
		}
		for ( i = 0; i < follows.length; i++ ) {
			cached = fetchStored( FEED_KEY + follows[ i ] );
			if ( !force && cacheFresh( cached, now, FEED_TTL ) ) {
				fresh = fresh.concat( cached.rows || [] );
			} else {
				stale.push( follows[ i ] );
			}
		}
		return inWaves( stale, FEED_PARALLEL, loadOne ).then( function ( answers ) {
			var rows = fresh, j;
			for ( j = 0; j < answers.length; j++ ) {
				rows = rows.concat( answers[ j ] || [] );
			}
			rows.sort( function ( a, b ) {
				return apiTime( b.timestamp ) - apiTime( a.timestamp );
			} );
			return withThumbnails( rows.slice( 0, FEED_ROWS ) );
		} );
	}

	// A feed of file names is a list of strings. One extra request turns it
	// into a feed of photographs, which is the whole reason somebody follows a
	// photographer, and fifty titles is one request whatever the feed holds.
	function withThumbnails( rows ) {
		var titles = [], seen = {}, i;
		for ( i = 0; i < rows.length; i++ ) {
			if ( Number( rows[ i ].ns ) === 6 && !seen[ rows[ i ].title ] &&
				titles.length < 50 ) {
				seen[ rows[ i ].title ] = 1;
				titles.push( rows[ i ].title );
			}
		}
		if ( !titles.length ) {
			return Promise.resolve( rows );
		}
		return api.get( {
			action: 'query',
			formatversion: 2,
			titles: titles.join( '|' ),
			prop: 'imageinfo',
			iiprop: 'url',
			iiurlwidth: THUMB_WIDTH
		} ).then( function ( data ) {
			var pages = ( data.query && data.query.pages ) || {}, by = {}, k, p;
			for ( k in pages ) {
				p = pages[ k ];
				if ( p && p.title && p.imageinfo && p.imageinfo[ 0 ] ) {
					by[ p.title ] = p.imageinfo[ 0 ].thumburl;
				}
			}
			for ( i = 0; i < rows.length; i++ ) {
				if ( by[ rows[ i ].title ] ) {
					rows[ i ].csthumb = by[ rows[ i ].title ];
				}
			}
			return rows;
		}, function () {
			// No thumbnails is a worse feed, not a broken one.
			return rows;
		} );
	}

	// The watchlist is the other feed Commons already has, served as a table of
	// diffs on a special page. Same rows, same cards, same Like button: what
	// changes is where the rows come from. One request, cached like the other.
	function loadWatchlist( force ) {
		var cached = fetchStored( WATCH_KEY );
		if ( !force && cacheFresh( cached, Date.now(), FEED_TTL ) ) {
			return Promise.resolve( cached.rows || [] );
		}
		return api.get( {
			action: 'query',
			formatversion: 2,
			list: 'watchlist',
			wllimit: FEED_ROWS,
			wlprop: 'title|ids|timestamp|user|comment|flags'
		} ).then( function ( data ) {
			var rows = ( data.query || {} ).watchlist || [];
			return withThumbnails( rows );
		} ).then( function ( rows ) {
			store( WATCH_KEY, { v: CACHE_SHAPE, at: Date.now(), rows: rows } );
			return rows;
		} );
	}

	function feedRow( row ) {
		var card = el( 'article', 'cs-row' ),
			bubble = el( 'div', 'cs-bubble' ),
			head = el( 'div', 'cs-comment-head' ),
			line = el( 'div', 'cs-row-line' ),
			summary = plainSummary( row.comment ),
			img, a;

		card.appendChild( avatarOf( row.user, 34 ) );
		head.appendChild( link( pageUrl( 'User:' + row.user ), 'cs-author', row.user ) );
		head.appendChild( el( 'span', 'cs-when',
			relativeTime( apiTime( row.timestamp ), Date.now() ) ) );
		bubble.appendChild( head );

		line.appendChild( document.createTextNode( verbFor( row ) + ' ' ) );
		line.appendChild( link( pageUrl( row.title ), 'cs-target',
			row.title.replace( /^File:/, '' ) ) );
		bubble.appendChild( line );

		if ( summary ) {
			bubble.appendChild( el( 'div', 'cs-row-summary', summary ) );
		}
		if ( row.csthumb ) {
			a = link( pageUrl( row.title ), 'cs-row-shot' );
			img = document.createElement( 'img' );
			img.src = row.csthumb;
			img.alt = '';
			img.loading = 'lazy';
			a.appendChild( img );
			bubble.appendChild( a );
		}

		a = el( 'div', 'cs-comment-actions' );
		// Thanking your own edit is not a thing the API allows, and an
		// anonymous reader has nothing to thank with.
		if ( row.revid && CONF.wgUserName && row.user !== CONF.wgUserName ) {
			a.appendChild( likeButton( row.revid ) );
		}
		a.appendChild( link( pageUrl( row.title, { diff: row.revid } ),
			'cs-act', 'See the change' ) );
		bubble.appendChild( a );
		card.appendChild( bubble );
		return card;
	}

	function renderFeed( rows ) {
		var i, empty;
		feedBody.textContent = '';
		if ( !follows.length ) {
			empty = el( 'div', 'cs-empty' );
			empty.appendChild( el( 'p', null,
				'You are not following anybody yet.' ) );
			empty.appendChild( el( 'p', null,
				'Open the user page of somebody whose work you follow and ' +
				'press Follow. The list is kept in this browser: nobody is ' +
				'told, and Commons stores no follower count.' ) );
			feedBody.appendChild( empty );
			return;
		}
		if ( !rows.length ) {
			feedBody.appendChild( el( 'div', 'cs-empty',
				'Nobody you follow has edited recently.' ) );
			return;
		}
		for ( i = 0; i < rows.length; i++ ) {
			feedBody.appendChild( feedRow( rows[ i ] ) );
		}
	}

	function refreshFeed( force ) {
		var loader = feedTab === 'watch' ? loadWatchlist : loadFeed;
		feedBody.textContent = '';
		feedBody.appendChild( el( 'div', 'cs-empty', 'Loading.' ) );
		loader( force ).then( function ( rows ) {
			if ( feedTab === 'watch' ) {
				renderWatchlist( rows );
			} else {
				renderFeed( rows );
			}
		}, function ( code ) {
			feedBody.textContent = '';
			feedBody.appendChild( el( 'div', 'cs-empty',
				'This could not be loaded: ' + code ) );
		} );
	}

	function renderWatchlist( rows ) {
		var i;
		feedBody.textContent = '';
		if ( !CONF.wgUserName ) {
			feedBody.appendChild( el( 'div', 'cs-empty',
				'Log in to see the pages you follow.' ) );
			return;
		}
		if ( !rows.length ) {
			feedBody.appendChild( el( 'div', 'cs-empty',
				'Nothing has changed on the pages you watch.' ) );
			return;
		}
		for ( i = 0; i < rows.length; i++ ) {
			feedBody.appendChild( feedRow( rows[ i ] ) );
		}
	}

	function buildFeedPanel() {
		var head = el( 'div', 'cs-feed-head' ),
			tools = el( 'div', 'cs-feed-tools' );
		feedPanel = el( 'aside', 'cs-feed' );
		head.appendChild( el( 'strong', null, 'Feed' ) );
		tools.appendChild( button( 'Refresh', '', function () {
			refreshFeed( true );
		} ) );
		tools.appendChild( button( 'Close', '', closeFeed ) );
		head.appendChild( tools );
		feedPanel.appendChild( head );
		// Two feeds, one panel: the people you follow, and the pages you
		// watch. Commons keeps them on two different special pages and calls
		// neither of them a feed.
		feedPanel.appendChild( feedTabs() );
		feedPanel.appendChild( el( 'div', 'cs-feed-following',
			follows.length ?
				'Following ' + follows.length + ' ' +
					plural( follows.length, 'account', 'accounts' ) +
					', in this browser only' :
				'Following nobody yet' ) );
		feedBody = el( 'div', 'cs-feed-body' );
		feedPanel.appendChild( feedBody );
		document.body.appendChild( feedPanel );
	}

	function feedTabs() {
		var bar = el( 'div', 'cs-tabs' ),
			people = el( 'button', 'cs-tab cs-on', 'People' ),
			watch = el( 'button', 'cs-tab', 'Pages' );

		function pick( which, on, off ) {
			return function () {
				feedTab = which;
				on.className = 'cs-tab cs-on';
				off.className = 'cs-tab';
				refreshFeed( false );
			};
		}
		people.type = 'button';
		watch.type = 'button';
		people.addEventListener( 'click', pick( 'people', people, watch ) );
		watch.addEventListener( 'click', pick( 'watch', watch, people ) );
		bar.appendChild( people );
		bar.appendChild( watch );
		return bar;
	}

	function closeFeed() {
		if ( feedPanel ) {
			feedPanel.style.display = 'none';
		}
	}

	function toggleFeed() {
		if ( !feedPanel ) {
			buildFeedPanel();
			refreshFeed( false );
			return;
		}
		if ( feedPanel.style.display === 'none' ) {
			feedPanel.style.display = '';
			refreshFeed( false );
		} else {
			closeFeed();
		}
	}

	/* -------------------------------------------------- notifications */

	// Echo is already the best thing on Commons and the worst placed: two
	// menus, a number on each, and a special page behind them. This is the
	// same data as one list, newest first, each line with the face of whoever
	// did it, in the words a feed would use for it.
	//
	// One request when the panel is opened, and one more only if the reader
	// presses Mark all as read. notlimit maxes at 50 for an ordinary account,
	// which is more than anybody reads in a sitting.
	// Unread only, unless the reader asks for the rest. An inbox that opens on
	// fifty notifications from August is a list nobody reads twice; what is
	// new is the whole reason anybody opens it.
	function loadNotifications( withRead ) {
		return api.get( {
			action: 'query',
			formatversion: 2,
			meta: 'notifications',
			notsections: 'alert|message',
			notprop: 'list|count',
			// flyout, html, model or special. There is no text, and asking
			// for one answered badvalue with an empty inbox behind it.
			notformat: 'model',
			notfilter: withRead ? 'read|!read' : '!read',
			notlimit: NOTIFY_ROWS
		} ).then( function ( data ) {
			var got = ( data.query || {} ).notifications || {};
			return {
				rows: got.list || [],
				count: ( got.rawcount !== undefined ? got.rawcount :
					( got.count || 0 ) )
			};
		} );
	}

	function notificationRow( item ) {
		var n = item.first,
			card = el( 'article', 'cs-note' + ( item.unread ? ' cs-unread' : '' ) ),
			column = el( 'div', 'cs-column' ),
			who = ( n.agent && n.agent.name ) || '',
			title = ( n.title && n.title.full ) || '';

		card.appendChild( avatarOf( who || title || '?', 36 ) );
		column.appendChild( el( 'div', 'cs-note-head', bundleLine( item ) ) );
		column.appendChild( el( 'div', 'cs-when',
			relativeTime( apiTime( n.timestamp && n.timestamp.utciso8601 ),
				Date.now() ) ) );
		card.appendChild( column );
		if ( title ) {
			card.addEventListener( 'click', function () {
				window.location.href = pageUrl( title );
			} );
		}
		return card;
	}

	function renderNotifications( answer, withRead ) {
		var items = bundleNotifications( answer.rows ), i, earlier;
		notifyBody.textContent = '';
		if ( !items.length ) {
			notifyBody.appendChild( el( 'div', 'cs-empty',
				withRead ? 'Nothing here.' : 'Nothing new.' ) );
		}
		for ( i = 0; i < items.length; i++ ) {
			notifyBody.appendChild( notificationRow( items[ i ] ) );
		}
		if ( !withRead ) {
			earlier = el( 'button', 'cs-more', 'Earlier' );
			earlier.type = 'button';
			earlier.addEventListener( 'click', function () {
				refreshNotifications( true );
			} );
			notifyBody.appendChild( earlier );
		}
	}

	function refreshNotifications( withRead ) {
		notifyBody.textContent = '';
		notifyBody.appendChild( el( 'div', 'cs-empty', 'Loading.' ) );
		loadNotifications( withRead ).then( function ( answer ) {
			renderNotifications( answer, withRead );
		}, function ( code ) {
			notifyBody.textContent = '';
			notifyBody.appendChild( el( 'div', 'cs-empty',
				'Notifications could not be loaded: ' + code ) );
		} );
	}

	function buildNotifyPanel() {
		var head = el( 'div', 'cs-feed-head' ),
			tools = el( 'div', 'cs-feed-tools' );
		notifyPanel = el( 'aside', 'cs-feed cs-notify' );
		head.appendChild( el( 'strong', null, 'Notifications' ) );
		// Marking everything read is a write, and it is one press with a
		// visible name on it, which is the rule for every write in this file.
		tools.appendChild( button( 'Mark all as read', '', function () {
			api.postWithToken( 'csrf', {
				action: 'echomarkread',
				all: 1,
				formatversion: 2
			} ).then( function () {
				paintBellCount( 0 );
				refreshNotifications();
			}, function ( code ) {
				mw.notify( 'Could not mark them read: ' + code, { type: 'error' } );
			} );
		} ) );
		tools.appendChild( button( 'Close', '', function () {
			notifyPanel.style.display = 'none';
		} ) );
		head.appendChild( tools );
		notifyPanel.appendChild( head );
		notifyBody = el( 'div', 'cs-feed-body' );
		notifyPanel.appendChild( notifyBody );
		document.body.appendChild( notifyPanel );
	}

	function toggleNotifications() {
		if ( !notifyPanel ) {
			buildNotifyPanel();
			refreshNotifications();
			return;
		}
		if ( notifyPanel.style.display === 'none' ) {
			notifyPanel.style.display = '';
			refreshNotifications();
		} else {
			notifyPanel.style.display = 'none';
		}
	}

	function paintBellCount( n ) {
		if ( !bellCount ) {
			return;
		}
		bellCount.textContent = n > 99 ? '99+' : String( n );
		bellCount.style.display = n ? '' : 'none';
	}

	/* --------------------------------------------------- the switches */

	// A rendering this opinionated has to be one click away from not happening,
	// and the settings link is added even when every piece is off, because a
	// switch you cannot reach is a script somebody uninstalls instead.
	function savePrefs( next ) {
		prefs = next;
		try {
			window.localStorage.setItem( PREFS_KEY, JSON.stringify( next ) );
			return true;
		} catch ( e ) {
			mw.notify( 'This browser will not store the setting.', { type: 'error' } );
			return false;
		}
	}

	// Each piece is decided while the page loads: the profile header is fetched
	// then, the comment cards replace the wikitext nodes then. So a change here
	// applies on the next load, and saying so with a button beats a checkbox
	// that silently does nothing until the reader happens to navigate.
	function buildSettings() {
		var panel = el( 'aside', 'cs-settings' ),
			head = el( 'div', 'cs-feed-head' ),
			body = el( 'div', 'cs-settings-body' ),
			foot = el( 'div', 'cs-settings-foot' ),
			note = el( 'div', 'cs-settings-note', '' ),
			i;

		function dirty() {
			note.textContent = 'Reload the page to apply.';
		}

		function row( key, label ) {
			var wrap = el( 'label', 'cs-settings-row' ),
				box = document.createElement( 'input' ),
				next;
			box.type = 'checkbox';
			box.checked = !!prefs[ key ];
			box.addEventListener( 'change', function () {
				next = {};
				for ( var k in DEFAULT_PREFS ) {
					next[ k ] = !!prefs[ k ];
				}
				next[ key ] = box.checked;
				if ( savePrefs( next ) ) {
					dirty();
				}
			} );
			wrap.appendChild( box );
			wrap.appendChild( document.createTextNode( ' ' + label ) );
			return wrap;
		}

		head.appendChild( el( 'strong', null, 'Social layer' ) );
		head.appendChild( button( 'Close', '', function () {
			panel.style.display = 'none';
		} ) );
		panel.appendChild( head );
		for ( i = 0; i < PREF_LABELS.length; i++ ) {
			body.appendChild( row( PREF_LABELS[ i ][ 0 ], PREF_LABELS[ i ][ 1 ] ) );
		}
		body.appendChild( el( 'div', 'cs-settings-note',
			'Kept in this browser. With everything unchecked the pages are exactly ' +
			'as MediaWiki drew them and nothing is requested.' ) );
		panel.appendChild( body );

		foot.appendChild( button( 'Turn everything off', '', function () {
			var next = {}, k, boxes = body.querySelectorAll( 'input' ), j;
			for ( k in DEFAULT_PREFS ) {
				next[ k ] = false;
			}
			if ( savePrefs( next ) ) {
				for ( j = 0; j < boxes.length; j++ ) {
					boxes[ j ].checked = false;
				}
				dirty();
			}
		} ) );
		foot.appendChild( button( 'Reload now', 'cs-primary', function () {
			window.location.reload();
		} ) );
		foot.appendChild( note );
		panel.appendChild( foot );
		document.body.appendChild( panel );
		return panel;
	}

	// Everything on, or everything off, in one press. The pieces are behind the
	// second button, because the common case is not "I would like the profile
	// header but not the comment threads", it is "not on this page, not now".
	function toggleAll() {
		var next = {}, turningOn = everythingOff( prefs ), k;
		for ( k in DEFAULT_PREFS ) {
			next[ k ] = turningOn;
		}
		if ( savePrefs( next ) ) {
			window.location.reload();
		}
	}

	// The switch, in the top bar where the rest of the account controls are.
	// It was a dot against the right edge of the window before this, collapsed
	// until the pointer happened to land on it, and the person it was built for
	// could not find it. A switch is a switch: a label, a track, a knob, and it
	// says which of the two views you are in before it is touched.
	function buildSwitch() {
		var off = everythingOff( prefs ),
			item = mw.util.addPortletLink( 'p-personal', '#', '', 'pt-cs-switch',
				'Switch between the social view and standard Commons' ),
			anchor = item && ( item.querySelector( 'a' ) || item ),
			track;
		if ( !anchor ) {
			return;
		}
		anchor.textContent = '';
		anchor.className += ' cs-switch-link';
		anchor.appendChild( el( 'span', 'cs-switch-label',
			off ? 'Classic Commons' : 'Social' ) );
		track = el( 'span', 'cs-switch' + ( off ? '' : ' cs-on' ) );
		track.appendChild( el( 'span', 'cs-switch-knob' ) );
		anchor.appendChild( track );
		anchor.addEventListener( 'click', function ( ev ) {
			ev.preventDefault();
			toggleAll();
		} );
	}

	function toggleSettings() {
		if ( !settingsPanel ) {
			settingsPanel = buildSettings();
			return;
		}
		settingsPanel.style.display =
			settingsPanel.style.display === 'none' ? '' : 'none';
	}

	function addPortlets() {
		var feedLink, settingsLink, bellLink;
		// The bell takes the count Echo already put in the page, so it is
		// right before anything is requested, and it asks for the list only
		// when somebody opens it.
		if ( WHAT.notifications && CONF.wgUserName ) {
			bellLink = mw.util.addPortletLink( 'p-personal', '#', 'Notifications',
				'pt-cs-bell', 'Everything that happened to you' );
			if ( bellLink ) {
				bellCount = el( 'span', 'cs-bell-count' );
				bellCount.style.display = 'none';
				( bellLink.querySelector( 'a' ) || bellLink )
					.appendChild( bellCount );
				paintBellCount( echoCountInPage() );
				bellLink.addEventListener( 'click', function ( ev ) {
					ev.preventDefault();
					toggleNotifications();
				} );
			}
		}
		// The feed link is not offered when the feed is off. It costs nothing
		// until it is opened, but a menu entry for a feature somebody switched
		// off is the script arguing with them.
		if ( WHAT.feed ) {
			feedLink = mw.util.addPortletLink( 'p-personal', '#', 'Feed',
				'pt-cs-feed', 'Recent activity from the people you follow' );
			if ( feedLink ) {
				feedLink.addEventListener( 'click', function ( ev ) {
					ev.preventDefault();
					toggleFeed();
				} );
			}
		}
		// The label names the thing, not the state: a link that reads "Social
		// layer: on" looks like the way to turn it on, which is the opposite of
		// what pressing it did.
		settingsLink = mw.util.addPortletLink( 'p-tb', '#',
			everythingOff( prefs ) ? 'Social layer (off)' : 'Social layer',
			't-cs-settings', 'Choose which parts of the social layer are drawn' );
		if ( settingsLink ) {
			settingsLink.addEventListener( 'click', function ( ev ) {
				ev.preventDefault();
				toggleSettings();
			} );
		}
	}

	// Echo has already rendered its own two counters into the page by the time
	// this runs, so the number on the bell costs nothing: it is read out of
	// the DOM rather than asked for again.
	function echoCountInPage() {
		var badges = document.querySelectorAll( '.mw-echo-notifications-badge' ),
			total = 0, i, n;
		for ( i = 0; i < badges.length; i++ ) {
			n = parseInt( badges[ i ].getAttribute( 'data-counter-num' ) ||
				badges[ i ].textContent, 10 );
			total += isNaN( n ) ? 0 : n;
		}
		return total;
	}

	/* -------------------------------------------------------- the chrome */

	// A feed has one place for notifications. Echo's own two badges stay in
	// the page when this is off and go when it is on, because two bells with
	// two different numbers on them is the confusion this was meant to end.
	function hideEchoBadges() {
		var badges = document.querySelectorAll(
				'#pt-notifications-alert,#pt-notifications-notice,' +
				'.mw-echo-notifications-badge' ),
			i, li;
		for ( i = 0; i < badges.length; i++ ) {
			li = badges[ i ];
			while ( li && li.tagName !== 'LI' && li.parentNode &&
				li.parentNode.id !== 'p-personal' ) {
				li = li.parentNode;
			}
			( li || badges[ i ] ).style.display = 'none';
		}
	}

	// The top bar is BUILT, not restyled. Measured on this wiki before it was:
	// the skin puts #left-navigation and #right-navigation at fixed heights
	// inside an absolutely positioned #mw-head, and once the tabs had the
	// padding of a pill in them the right hand group wrapped onto three lines,
	// 112 pixels tall, with the search field on the third. There is no padding
	// value that squares that; the geometry has to belong to whoever draws it.
	//
	// Nothing is thrown away. The personal links, the page tabs and the search
	// form are MOVED into the bar, which means every link another gadget added
	// to any of them comes along and keeps working.
	function buildTopBar() {
		var bar = el( 'header', 'cs-topbar' ),
			left = el( 'div', 'cs-topbar-left' ),
			right = el( 'div', 'cs-topbar-right' ),
			home = link( pageUrl( 'Main Page' ), 'cs-home', 'C' ),
			search = document.getElementById( 'p-search' ) ||
				document.querySelector( '.vector-search-box' ),
			personal = document.getElementById( 'p-personal' ),
			menu = pageActionsMenu();

		home.title = 'Wikimedia Commons';
		left.appendChild( home );
		if ( search ) {
			search.className += ' cs-topbar-search';
			left.appendChild( search );
		}
		if ( menu ) {
			right.appendChild( menu );
		}
		if ( personal ) {
			right.appendChild( topbarControls( personal ) );
			right.appendChild( accountMenu( personal ) );
		}
		bar.appendChild( left );
		bar.appendChild( right );
		document.body.insertBefore( bar, document.body.firstChild );
		document.documentElement.className += ' cs-hasbar';
	}

	// Three controls stay on the bar, because they are the three this view is
	// made of: what is new, what the people you follow have done, and which
	// view you are in. Measured with all twelve personal links in the bar
	// instead: the list was 68 pixels tall inside a 52 pixel bar and sat eight
	// pixels above it.
	var BAR_ITEMS = [ 'pt-cs-bell', 'pt-cs-feed', 'pt-cs-switch' ],
		// Echo's own two entries are hidden in the page, and a display:block
		// of ours inside the menu brought them back: Alerts (0) and Notices
		// (62) sitting under the face beside our own bell. They are left out
		// of the harvest instead of argued with in CSS.
		ECHO_ITEMS = [ 'pt-notifications-alert', 'pt-notifications-notice' ];

	// Take the LINKS, not the boxes they came in. The skin floats its list
	// items, positions some of them absolutely, and sets inline styles on a
	// few, so a moved container arrives with a layout of its own that no
	// amount of !important undoes: measured inside the menu, four entries
	// shared one line and two more were drawn over each other. A list item
	// carries its link, its id and its click handlers and nothing else, so
	// moving those into a plain list of ours leaves nothing to fight.
	function harvestItems( containers, skipIds ) {
		var list = el( 'ul', 'cs-menu-items' ), i, j, items, item;
		for ( i = 0; i < containers.length; i++ ) {
			if ( !containers[ i ] ) {
				continue;
			}
			items = containers[ i ].querySelectorAll( 'li' );
			for ( j = 0; j < items.length; j++ ) {
				item = items[ j ];
				if ( skipIds && skipIds.indexOf( item.id ) >= 0 ) {
					continue;
				}
				if ( !item.querySelector( 'a' ) ) {
					continue;
				}
				item.className = ( item.className || '' ) + ' cs-menu-row';
				list.appendChild( item );
			}
		}
		return list;
	}

	function topbarControls( personal ) {
		var holder = el( 'div', 'cs-topbar-controls' ), i, item;
		for ( i = 0; i < BAR_ITEMS.length; i++ ) {
			item = document.getElementById( BAR_ITEMS[ i ] );
			if ( item ) {
				item.className += ' cs-bar-item';
				holder.appendChild( item );
			}
		}
		return holder;
	}

	// And everything else the skin or another gadget put in the personal menu
	// goes behind the face: the language link, the talk page, preferences, the
	// watchlist, logging out. Nothing is dropped, it is one press away.
	function accountMenu( personal ) {
		var wrap = el( 'div', 'cs-menu cs-account' ),
			face = el( 'button', 'cs-facebtn' ),
			list = el( 'div', 'cs-menu-list' );

		face.type = 'button';
		face.title = CONF.wgUserName || 'Not logged in';
		face.appendChild( avatarOf( CONF.wgUserName || '?', 36 ) );
		face.addEventListener( 'click', function ( ev ) {
			ev.stopPropagation();
			list.className = 'cs-menu-list' +
				( /cs-open/.test( list.className ) ? '' : ' cs-open' );
		} );
		document.addEventListener( 'click', function () {
			list.className = 'cs-menu-list';
		} );
		list.appendChild( harvestItems( [ personal ],
			WHAT.notifications ? BAR_ITEMS.concat( ECHO_ITEMS ) : BAR_ITEMS ) );
		wrap.appendChild( face );
		wrap.appendChild( list );
		return wrap;
	}

	// Everything the skin calls a tab: View, Edit, Add topic, History, the
	// watch star, More, and whatever a gadget put beside them. In a feed that
	// is not a row of tabs, it is what sits behind the three dots.
	function pageActionsMenu() {
		var wrap = el( 'div', 'cs-menu cs-pagemenu' ),
			dots = el( 'button', 'cs-topbar-btn', '\u22ef' ),
			list = el( 'div', 'cs-menu-list' ),
			groups = [ document.getElementById( 'left-navigation' ),
				document.getElementById( 'right-navigation' ) ],
			i, moved = 0;

		dots.type = 'button';
		dots.title = 'This page';
		dots.addEventListener( 'click', function ( ev ) {
			ev.stopPropagation();
			list.className = 'cs-menu-list' +
				( /cs-open/.test( list.className ) ? '' : ' cs-open' );
		} );
		document.addEventListener( 'click', function () {
			list.className = 'cs-menu-list';
		} );
		for ( i = 0; i < groups.length; i++ ) {
			moved += groups[ i ] ? 1 : 0;
		}
		if ( !moved ) {
			return null;
		}
		list.appendChild( harvestItems( groups ) );
		wrap.appendChild( dots );
		wrap.appendChild( list );
		return wrap;
	}

	// The left rail. MediaWiki gives each of these links a stable id, so the
	// glyphs are a lookup rather than a guess, and a link this does not know
	// keeps its text and loses nothing.
	var RAIL_ICONS = {
		'n-mainpage-description': '\ud83c\udfe0',
		'n-Welcome': '\ud83d\udc4b',
		'n-portal': '\ud83d\udc65',
		'n-Village-pump': '\ud83d\udcac',
		'n-Help-center': '\u2753',
		'n-upload': '\u2b06\ufe0f',
		'n-recentchanges': '\ud83d\udd52',
		'n-Latest-files': '\ud83d\uddbc\ufe0f',
		'n-randompage': '\ud83c\udfb2',
		'n-contact': '\u2709\ufe0f',
		'n-specialpages': '\u2699\ufe0f',
		't-whatlinkshere': '\ud83d\udd17',
		't-recentchangeslinked': '\ud83d\udd01',
		't-contributions': '\ud83d\udcca',
		't-log': '\ud83d\udcdc',
		't-emailuser': '\u2709\ufe0f',
		't-upload': '\ud83d\udce4',
		't-specialpages': '\u2699\ufe0f',
		't-print': '\ud83d\udda8\ufe0f',
		't-permalink': '\ud83d\udd17',
		't-info': '\u2139\ufe0f'
	};

	// Two groups of links visible, the rest behind See more. A rail of thirty
	// entries is a menu; a rail of eight is somewhere to go.
	function dressRail() {
		var rail = document.getElementById( 'mw-panel' ),
			portals, i, j, items, id, icon, hidden = [], more;
		if ( !rail ) {
			return;
		}
		portals = rail.querySelectorAll( '.portal, .vector-menu-portal' );
		for ( i = 0; i < portals.length; i++ ) {
			items = portals[ i ].querySelectorAll( 'li' );
			for ( j = 0; j < items.length; j++ ) {
				id = items[ j ].id;
				// EVERY item gets one, known id or not. Measured before this:
				// the labels alternated between 22 and 70 pixels from the left
				// edge depending on whether the id was in the table, which is
				// what a rail looks like when half of it has a glyph.
				icon = el( 'span', 'cs-rail-icon',
					RAIL_ICONS[ id ] || '\u2022' );
				if ( !RAIL_ICONS[ id ] ) {
					icon.className += ' cs-rail-plain';
				}
				items[ j ].insertBefore( icon, items[ j ].firstChild );
			}
			if ( i > 1 ) {
				portals[ i ].className += ' cs-rail-hidden';
				hidden.push( portals[ i ] );
			}
		}
		if ( !hidden.length ) {
			return;
		}
		more = el( 'button', 'cs-rail-more', 'See more' );
		more.type = 'button';
		more.addEventListener( 'click', function () {
			var k, open = /cs-rail-hidden/.test( hidden[ 0 ].className );
			for ( k = 0; k < hidden.length; k++ ) {
				hidden[ k ].className = hidden[ k ].className
					.replace( ' cs-rail-hidden', '' ) +
					( open ? '' : ' cs-rail-hidden' );
			}
			more.textContent = open ? 'See less' : 'See more';
		} );
		rail.appendChild( more );
	}

	/* ---------------------------------------------------------------- CSS */

	// Colours come from the skin's own Codex variables where the skin defines
	// them, with a fallback for the skins that do not, so this follows the
	// reader into dark mode instead of painting a white card in the middle of
	// a dark page.
	var CSS = [
		// The palette of a social feed, named once and used everywhere: the blue
		// of a primary action, the grey a page sits on, white cards, a softer
		// grey for comment bubbles, and a muted grey for everything secondary.
		// Dark mode is the same idea with the values swapped, and it follows both
		// the reader's system setting and the switch MediaWiki puts on <html>.
		':root{--cs-blue:#1877F2;--cs-blue-hover:#166FE5;--cs-page:#f0f2f5;' +
			'--cs-card:#fff;--cs-bubble:#f0f2f5;--cs-text:#050505;' +
			'--cs-dim:#65676b;--cs-line:#ced0d4;--cs-hover:#f2f2f2}',
		// Dark follows THE WIKI, never the operating system on its own. Measured
		// live: this account reads Commons in the legacy skin, which puts no
		// theme class on <html> at all, and a bare prefers-color-scheme rule
		// painted the content area #18191a underneath a page that was still
		// white. So: night when MediaWiki says night, and the system setting
		// only counts when MediaWiki has been told to follow it.
		'.skin-theme-clientpref-night{--cs-page:#18191a;--cs-card:#242526;' +
			'--cs-bubble:#3a3b3c;--cs-text:#e4e6eb;--cs-dim:#b0b3b8;' +
			'--cs-line:#3e4042;--cs-hover:#3a3b3c}',
		'@media (prefers-color-scheme:dark){.skin-theme-clientpref-os{' +
			'--cs-page:#18191a;--cs-card:#242526;--cs-bubble:#3a3b3c;' +
			'--cs-text:#e4e6eb;--cs-dim:#b0b3b8;--cs-line:#3e4042;--cs-hover:#3a3b3c}}',
		// The feed sits on a grey ground, which is most of why a page of cards
		// reads as a feed at all. Only where this script actually drew something.
		'.cs-feedpage #content,.cs-feedpage .mw-body{background:var(--cs-page);' +
			'border-color:var(--cs-line)}',
		/* ------------------------------------------- the page around it */
		// The skin's own header is hidden and replaced, so the rules below are
		// about the bar this file draws rather than about squaring one that was
		// laid out in 2010 with absolute positions.
		'.cs-hasbar #mw-head,.cs-hasbar #mw-page-base,.cs-hasbar #mw-head-base{' +
			'display:none!important}',
		'.cs-hasbar body,body.cs-hasbar{padding-top:0}',
		'.cs-topbar{position:fixed;top:0;left:0;right:0;height:52px;z-index:1005;' +
			'display:flex;align-items:center;justify-content:space-between;' +
			'gap:12px;padding:0 14px;background:var(--cs-card);' +
			'box-shadow:0 1px 3px rgba(0,0,0,.18);box-sizing:border-box;' +
			'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
		'.cs-topbar-left,.cs-topbar-right{display:flex;align-items:center;gap:10px;' +
			'min-width:0}',
		'.cs-home{display:flex;align-items:center;justify-content:center;' +
			'width:40px;height:40px;border-radius:50%;background:var(--cs-blue);' +
			'color:#fff!important;font-weight:700;font-size:1.3em;flex:0 0 auto;' +
			'text-decoration:none}',
		'.cs-home:hover{background:var(--cs-blue-hover);text-decoration:none}',
		// The search field: the skin's own form, in a shape people recognise.
		'.cs-topbar-search{position:static!important;float:none!important;' +
			'margin:0!important;width:auto!important;max-width:320px}',
		'.cs-topbar-search h3,.cs-topbar-search .vector-menu-heading{display:none}',
		'.cs-topbar-search form,.cs-topbar-search #simpleSearch{' +
			'display:flex!important;align-items:center;margin:0!important;' +
			'background:var(--cs-bubble)!important;border:0!important;' +
			'border-radius:20px!important;box-shadow:none!important;' +
			'height:40px;padding:0 6px 0 14px;box-sizing:border-box}',
		'.cs-topbar-search input[type=search],.cs-topbar-search #searchInput{' +
			'background:transparent!important;border:0!important;box-shadow:none!important;' +
			'height:38px!important;width:220px!important;font-family:inherit;' +
			'font-size:.92em;color:var(--cs-text)}',
		'.cs-topbar-search #searchButton,.cs-topbar-search #mw-searchButton,' +
			'.cs-topbar-search .searchButton{background-position:center!important;' +
			'position:static!important;opacity:.6}',
		// The three controls that stay out, as pills on the bar.
		'.cs-topbar-controls{display:flex;align-items:center;gap:4px;' +
			'list-style:none;margin:0;padding:0}',
		'.cs-bar-item{list-style:none;margin:0!important;padding:0!important;' +
			'background:none!important;white-space:nowrap}',
		'.cs-bar-item a{display:inline-flex;align-items:center;gap:6px;' +
			'padding:8px 12px;border-radius:20px;font-size:.84em;font-weight:700;' +
			'color:var(--cs-text)!important;text-decoration:none;' +
			'background:var(--cs-bubble)}',
		'.cs-bar-item a:hover{background:var(--cs-hover);text-decoration:none}',
		// The face, and everything else behind it.
		'.cs-facebtn{border:0;background:none;cursor:pointer;padding:0;' +
			'border-radius:50%;line-height:0;flex:0 0 auto}',
		'.cs-facebtn:hover{box-shadow:0 0 0 3px var(--cs-hover)}',
		'.cs-account .cs-menu-list{min-width:230px;right:0;top:46px}',
		// A list of harvested links: one column, one shape, nothing inherited.
		'.cs-menu-items{display:block;margin:0;padding:0;list-style:none}',
		'.cs-menu-row{display:block!important;float:none!important;' +
			'position:static!important;margin:0!important;padding:0!important;' +
			'background:none!important;height:auto!important;width:auto!important;' +
			'list-style:none}',
		'.cs-menu-row a{display:block!important;padding:8px 10px!important;' +
			'border-radius:6px;font-size:.9em;font-weight:600;line-height:1.3;' +
			'color:var(--cs-text)!important;text-decoration:none;' +
			'background-image:none!important;border:0!important;' +
			'text-indent:0!important;height:auto!important;width:auto!important;' +
			'overflow:visible!important;white-space:nowrap}',
		'.cs-menu-row a:hover{background:var(--cs-hover)}',
		// The page actions, behind one round button, which is where a feed puts
		// everything that is about the thing you are looking at.
		'.cs-topbar-btn{display:flex;align-items:center;justify-content:center;' +
			'width:40px;height:40px;border-radius:50%;border:0;cursor:pointer;' +
			'background:var(--cs-bubble);color:var(--cs-text);font-size:1.3em;' +
			'line-height:1;font-family:inherit;flex:0 0 auto}',
		'.cs-topbar-btn:hover{background:var(--cs-hover)}',
		'.cs-pagemenu .cs-menu-list{min-width:240px;right:0;top:46px}',
		// Below the bar: the wiki content, no border, no rules.
		'.cs-hasbar #content{border:0!important;box-shadow:none!important;' +
			'margin-top:60px!important;padding-top:8px}',
		'.cs-feedpage .firstHeading{border:0!important;font-family:inherit;' +
			'font-size:1.6em;font-weight:700;color:var(--cs-text);padding:0 0 10px}',
		'.cs-feedpage .mw-indicators{display:none}',
		// The left rail, starting under the bar, every row the same shape.
		'.cs-hasbar #mw-panel{position:fixed;top:52px;left:0;width:168px;' +
			'bottom:0;overflow-y:auto;background:none;padding:8px 0 20px}',
		'.cs-hasbar #p-logo{display:none}',
		'.cs-feedpage #mw-panel .portal,.cs-feedpage #mw-panel .vector-menu-portal{' +
			'background:none!important;border:0!important;margin:0 0 6px;padding:0 6px}',
		'.cs-feedpage #mw-panel .vector-menu-heading,.cs-feedpage #mw-panel h3{' +
			'font-family:inherit;font-size:.72em!important;font-weight:700;' +
			'letter-spacing:.04em;text-transform:uppercase;color:var(--cs-dim)!important;' +
			'background:none!important;border:0!important;padding:10px 10px 4px!important}',
		'.cs-feedpage #mw-panel .vector-menu-content-list,' +
			'.cs-feedpage #mw-panel ul{margin:0;padding:0;list-style:none}',
		'.cs-feedpage #mw-panel li{list-style:none;margin:0 0 1px;padding:0;' +
			'display:flex;align-items:center;gap:8px;border-radius:8px;' +
			'background:none}',
		'.cs-feedpage #mw-panel li:hover{background:var(--cs-hover)}',
		'.cs-feedpage #mw-panel li a{font-family:inherit;font-size:.88em;' +
			'font-weight:600;color:var(--cs-text)!important;padding:7px 8px 7px 0;' +
			'flex:1 1 auto;text-decoration:none;line-height:1.25}',
		'.cs-rail-icon{display:inline-flex;align-items:center;justify-content:center;' +
			'width:28px;height:28px;border-radius:50%;background:var(--cs-bubble);' +
			'font-size:13px;margin-left:6px;flex:0 0 auto;line-height:1}',
		'.cs-rail-plain{color:var(--cs-dim);font-size:16px}',
		'.cs-rail-hidden{display:none!important}',
		'.cs-rail-more{display:block;width:calc(100% - 12px);margin:4px 6px 12px;' +
			'border:0;cursor:pointer;background:var(--cs-bubble);color:var(--cs-text);' +
			'font-family:inherit;font-weight:600;font-size:.84em;padding:8px;' +
			'border-radius:8px}',
		'.cs-rail-more:hover{background:var(--cs-hover)}',
		'.cs-feedpage #footer{border:0!important;background:none;' +
			'color:var(--cs-dim);font-size:.8em}',

		// A column, not a page width. Commons runs text to the full width of
		// the window, which is fine for an article and wrong for a
		// conversation: a post 1400 pixels wide is read by nobody. A page of
		// wiki content gets a wider one, because a gallery, a file page and a
		// category table were not written for 700 pixels.
		'.cs-feedpage #mw-content-text{max-width:700px;margin:0 auto}',
		// A page of wiki content takes the width it is given, up to the point
		// where a line of text stops being readable. A gallery, a category
		// table and a list of changes all want more than a thousand pixels on
		// a screen that has them.
		'.cs-plainpage #mw-content-text{max-width:1200px}',
		// One card around the whole content, rather than around the shapes this
		// file happened to know the names of: everything else, which is most
		// of Special:, was left on the grey ground looking like old Commons.
		'.cs-cardpage #mw-content-text{background:var(--cs-card);' +
			'border-radius:8px;padding:16px 20px;box-sizing:border-box;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.2)}',
		// A page of rows or a file page carries its own cards, and what is
		// left over on it is the form at the top: that gets one of its own.
		'.cs-feedpage #mw-content-text>form,' +
			'.cs-feedpage .mw-htmlform-ooui-wrapper,' +
			'.cs-feedpage .cloptions,' +
			'.cs-feedpage .mw-rcfilters-ui-filterWrapperWidget,' +
			'.cs-feedpage .mw-search-profile-tabs,' +
			'.cs-feedpage #mw-searchoptions{background:var(--cs-card)!important;' +
			'border:0!important;border-radius:8px!important;' +
			'padding:12px 14px!important;margin:0 0 12px!important;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.18)}',
		'.cs-plainpage .firstHeading{padding-left:4px}',
		/* ----------------------------------------------- a photograph */
		// The picture on a ground of its own, its name over it, a row of
		// actions under it, and everything the wiki knows about it in cards
		// below. The line about preview sizes and the table of old versions
		// are still there, quieter.
		'.cs-photo{background:#18191a!important;border-radius:12px;' +
			'padding:0!important;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.25);' +
			'margin-bottom:14px;text-align:center;position:relative}',
		'.cs-photo img{max-width:100%;height:auto;display:block;margin:0 auto;' +
			'border-radius:0}',
		'.cs-photo-name{color:#fff;font-weight:600;font-size:.95em;' +
			'text-align:left;padding:12px 16px 10px;overflow-wrap:anywhere;' +
			'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
		'.cs-photo-actions{display:flex;align-items:center;gap:4px;' +
			'padding:8px 12px;justify-content:center;background:#242526}',
		'.cs-photo-actions .cs-act{color:#b0b3b8!important;flex:1 1 0;' +
			'justify-content:center;text-decoration:none}',
		'.cs-photo-actions .cs-act:hover{background:rgba(255,255,255,.08)}',
		'.cs-photo-actions .cs-act.cs-liked{color:#fff!important}',
		// The preview line the wiki puts above the picture, and the caption
		// under it: small and grey rather than part of the photograph.
		'.cs-photo .fileInfo,.cs-photo .mw-filepage-resolutioninfo{' +
			'color:#b0b3b8!important;font-size:.78em;padding:0 16px 10px;' +
			'text-align:left}',
		'.cs-photo .fileInfo a,.cs-photo a.internal{color:#8ab4f8!important}',
		'.cs-plainpage .fullMedia,.cs-plainpage .wbmi-tabs-container,' +
			'.cs-plainpage #mw-imagepage-content,' +
			'.cs-plainpage .mw-imagepage-section-linkstoimage,' +
			'.cs-plainpage #filetoc,.cs-plainpage .mw-imagepage-section-filehistory{' +
			'background:var(--cs-card);border-radius:8px;padding:12px 16px;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.2);margin-bottom:12px}',
		'.cs-plainpage .filehistory{border-collapse:collapse;width:100%;' +
			'font-size:.86em}',
		'.cs-plainpage .filehistory th,.cs-plainpage .filehistory td{' +
			'border:0!important;border-bottom:1px solid var(--cs-line)!important;' +
			'padding:8px 6px!important;background:none!important}',

		/* --------------------------------------------------- albums */
		// The wiki's own list of subcategories, laid out as cards. display:
		// contents on the groups and their lists so that the list ITEMS become
		// the grid items: nothing is moved, which is what keeps the expander and
		// the children it opens working.
		'.cs-feedpage .mw-category{display:grid!important;gap:8px!important;' +
			'column-count:auto!important;columns:auto!important;' +
			'grid-template-columns:repeat(auto-fill,minmax(230px,1fr))!important}',
		'.cs-feedpage .mw-category-group,.cs-feedpage .mw-category-group ul{' +
			'display:contents!important}',
		// The card shape is on the wiki's own list item, not on a class this
		// file adds at DOM ready: otherwise the first paint is a bulleted list
		// and the cards arrive a moment later, which is the old Commons
		// showing through that somebody reported.
		'.cs-feedpage .mw-category li{list-style:none!important;margin:0!important;' +
			'padding:8px 10px!important;background:var(--cs-card);border-radius:8px;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.18);display:flex;align-items:center;' +
			'gap:10px;min-width:0}',
		'.cs-feedpage .mw-category li:hover{background:var(--cs-hover)}',
		'.cs-feedpage .mw-category li .CategoryTreeSection{display:flex;' +
			'align-items:center;flex-wrap:wrap;gap:8px;flex:1 1 auto;min-width:0}',
		'.cs-feedpage .mw-category li .CategoryTreeItem{display:flex;' +
			'align-items:center;gap:8px;flex:1 1 auto;min-width:0}',
		// break-word, not anywhere: "Astrophotography" came out as
		// "Astrophotogra phy" in a card with an expander taking part of the
		// room.
		'.cs-feedpage .mw-category li bdi{flex:1 1 auto;min-width:0;' +
			'overflow-wrap:break-word;background:none!important}',
		'.cs-feedpage .mw-category li a{font-weight:600;font-size:.88em;' +
			'color:var(--cs-text)!important;text-decoration:none;line-height:1.3}',
		'.cs-album-cover{display:flex;align-items:center;justify-content:center;' +
			'width:44px;height:44px;border-radius:8px;color:#fff;font-weight:700;' +
			'font-size:1.05em;flex:0 0 auto}',
		'.cs-album-count{flex:0 0 auto;font-size:.74em;color:var(--cs-dim);' +
			'white-space:nowrap}',
		// The expander keeps its place and its triangle, and what it opens goes
		// under the card rather than beside it.
		'.cs-feedpage .mw-category li .CategoryTreeChildren{flex:1 1 100%;' +
			'margin:6px 0 0;padding:6px 0 0;border-top:1px solid var(--cs-line)}',
		// What an expander opens: a row per child, the name and then its count
		// in grey, rather than the bracketed shorthand run together.
		'.cs-feedpage .mw-category li .CategoryTreeChildren .CategoryTreeItem{' +
			'display:flex;align-items:center;gap:8px;padding:4px 0;font-size:.9em}',
		'.cs-feedpage .mw-category li .CategoryTreeChildren bdi{flex:1 1 auto}',
		'.cs-feedpage .mw-category li .CategoryTreeChildren span[title]{' +
			'font-size:.8em;color:var(--cs-dim);white-space:nowrap}',
		'.cs-feedpage .mw-category li .CategoryTreeChildren .CategoryTreeSection{' +
			'display:block}',
		'.cs-feedpage .mw-category li .CategoryTreeEmptyBullet{display:none}',
		// A small grey label instead of a heading that repeats the page title
		// and a sentence that repeats the number.
		'.cs-section-label{font-size:.8em;font-weight:700;color:var(--cs-dim);' +
			'text-transform:uppercase;letter-spacing:.04em;margin:14px 0 8px}',
		'.cs-quiet{font-size:.78em;color:var(--cs-dim)}',
		// One line with a Show on it, standing in for a heading and its block.
		'.cs-fold{display:flex;width:100%;align-items:center;' +
			'justify-content:space-between;gap:10px;border:0;cursor:pointer;' +
			'background:var(--cs-card);border-radius:8px;padding:12px 14px;' +
			'margin:0 0 10px;font-family:inherit;color:var(--cs-text);' +
			'box-shadow:0 1px 2px rgba(0,0,0,.18)}',
		'.cs-fold:hover{background:var(--cs-hover)}',
		'.cs-fold-label{font-weight:600;font-size:.92em}',
		'.cs-fold-hint{color:var(--cs-blue);font-weight:600;font-size:.86em}',
		'.cs-folded-section{margin-bottom:12px}',
		// The letters the software groups subcategories under, and the line
		// that says the file cannot be overwritten: neither is news.
		'.cs-feedpage .mw-category-group h3{display:none}',
		'.cs-feedpage .mw-imagepage-upload-links{display:none}',
		// The caption of a tile keeps the name and drops the pixels and the
		// megabytes, which are on the file page and not what a wall is for.
		'.cs-feedpage ul.gallery .gallerytext{font-size:0!important}',
		// display:block, or the container keeps the zero line height that hides
		// the pixels and the megabytes and the name disappears with them.
		'.cs-feedpage ul.gallery .gallerytext .galleryfilename{display:block;' +
			'font-size:12px;line-height:1.3;color:var(--cs-dim)!important;' +
			'font-weight:600;max-height:2.7em;overflow:hidden}',

		/* ------------------------------- what every page still had */
		// The bar of categories at the foot of a page, which is on a talk
		// page, a file page and a category alike: the same chips the rest of
		// this uses, rather than a bordered box of blue links.
		'.cs-feedpage #catlinks{background:var(--cs-card)!important;' +
			'border:0!important;border-radius:8px;padding:12px 14px;' +
			'margin:14px 0 0;box-shadow:0 1px 2px rgba(0,0,0,.18)}',
		'.cs-feedpage #catlinks ul{display:flex;flex-wrap:wrap;gap:6px;' +
			'list-style:none;margin:0;padding:0}',
		'.cs-feedpage #catlinks li{margin:0;padding:0;border:0!important;' +
			'display:inline-block}',
		'.cs-feedpage #catlinks li a{display:inline-block;' +
			'background:var(--cs-bubble);border-radius:16px;padding:5px 12px;' +
			'font-size:.82em;font-weight:600;color:var(--cs-text)!important;' +
			'text-decoration:none}',
		'.cs-feedpage #catlinks li a:hover{background:var(--cs-hover)}',
		'.cs-feedpage #catlinks .mw-normal-catlinks>a,' +
			'.cs-feedpage #catlinks .mw-hidden-catlinks>a{background:none;' +
			'padding:0;font-size:.78em;font-weight:700;' +
			'text-transform:uppercase;letter-spacing:.04em;' +
			'color:var(--cs-dim)!important}',
		// A table in the middle of wiki content: one hairline, rounded, with
		// the heading row on the bubble grey, instead of a border on every
		// cell of it.
		'.cs-feedpage .mw-parser-output table.wikitable{border:0!important;' +
			'border-collapse:separate!important;border-spacing:0;' +
			'border-radius:8px;overflow:hidden;' +
			'box-shadow:0 0 0 1px var(--cs-line);background:var(--cs-card)}',
		'.cs-feedpage .mw-parser-output table.wikitable>*>tr>th{' +
			'background:var(--cs-bubble)!important;border:0!important;' +
			'border-bottom:1px solid var(--cs-line)!important;padding:8px 10px}',
		'.cs-feedpage .mw-parser-output table.wikitable>*>tr>td{' +
			'border:0!important;border-bottom:1px solid var(--cs-line)!important;' +
			'padding:8px 10px;background:none}',
		// The information a file page carries about a photograph: a label and
		// a value, not a grid of boxes.
		'.cs-plainpage table.fileinfotpl-type-information,' +
			'.cs-plainpage table.fileinfotpl-type-artwork,' +
			'.cs-plainpage table.commons-creator-table{border:0!important;' +
			'width:100%;border-collapse:collapse;background:none!important;' +
			'box-shadow:none}',
		'.cs-plainpage table.fileinfotpl-type-information td,' +
			'.cs-plainpage table.fileinfotpl-type-artwork td,' +
			'.cs-plainpage table.commons-creator-table td{border:0!important;' +
			'border-bottom:1px solid var(--cs-line)!important;' +
			'padding:10px 8px!important;background:none!important;' +
			'vertical-align:top}',
		'.cs-plainpage table.fileinfotpl-type-information td:first-child,' +
			'.cs-plainpage table.fileinfotpl-type-artwork td:first-child{' +
			'width:150px;font-size:.78em;font-weight:700;' +
			'text-transform:uppercase;letter-spacing:.04em;' +
			'color:var(--cs-dim)!important}',
		// The licence, which is a box drawn inside a box drawn inside a box.
		'.cs-plainpage .licensetpl,.cs-plainpage table.layouttemplate{' +
			'border:0!important;background:var(--cs-bubble)!important;' +
			'border-radius:8px;box-shadow:none!important;width:100%}',
		'.cs-plainpage .licensetpl td,.cs-plainpage table.layouttemplate td{' +
			'border:0!important;background:none!important;padding:10px 12px}',
		// The legend under a list of changes, which explains letters most
		// people already know.
		'.cs-feedpage .mw-changeslist-legend{background:var(--cs-card)!important;' +
			'border:0!important;border-radius:8px;padding:10px 14px!important;' +
			'margin:0 0 12px!important;box-shadow:0 1px 2px rgba(0,0,0,.18);' +
			'font-size:.84em;color:var(--cs-dim)}',
		'.cs-feedpage .mw-changeslist-legend dt{font-weight:700}',

		/* ------------------------------------------------- who is that */
		'.cs-hovercard{position:absolute;z-index:1006;width:300px;' +
			'background:var(--cs-card);border-radius:10px;padding:12px;' +
			'box-shadow:0 4px 18px rgba(0,0,0,.28);' +
			'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
			'font-size:.88em;color:var(--cs-text)}',
		'.cs-hover-head{display:flex;align-items:center;gap:10px}',
		'.cs-hover-who{min-width:0}',
		'.cs-hover-who .cs-author{font-weight:700;font-size:1.05em}',
		'.cs-hover-stats{display:flex;flex-wrap:wrap;gap:10px;margin:8px 0 0;' +
			'font-size:.84em;color:var(--cs-dim)}',
		'.cs-hover-strip{display:grid;grid-template-columns:repeat(3,1fr);' +
			'gap:4px;margin-top:10px}',
		'.cs-hover-shot{display:block;position:relative;padding-top:100%;' +
			'border-radius:6px;overflow:hidden}',
		'.cs-hover-shot img{position:absolute;top:0;left:0;width:100%;' +
			'height:100%;object-fit:cover;display:block}',
		'.cs-hover-actions{display:flex;gap:6px;margin-top:10px}',
		'.cs-hover-actions .cs-btn{flex:1 1 0;text-align:center;padding:6px 8px;' +
			'font-size:.84em}',

		/* --------------------------------------------------- a diff */
		// The words a diff is made of are the words a code review uses, and so
		// is the shape: one card, a header per side with a face on it, what
		// came out in red, what went in in green, and the changed words inside
		// a line picked out rather than the whole line shouted.
		'.cs-diff{width:100%;border:0!important;border-collapse:separate;' +
			'border-spacing:0;background:var(--cs-card);border-radius:8px;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.18);overflow:hidden;' +
			'margin:0 0 14px;table-layout:fixed}',
		'.cs-diff td,.cs-diff th{border:0!important}',
		'.cs-diff .diff-otitle,.cs-diff .diff-ntitle{background:var(--cs-bubble)!important;' +
			'padding:10px 14px!important;font-family:-apple-system,BlinkMacSystemFont,' +
			'"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:.86em;' +
			'vertical-align:top}',
		'.cs-diff .diff-otitle .cs-avatar,.cs-diff .diff-ntitle .cs-avatar{' +
			'float:left;margin:0 10px 6px 0}',
		'.cs-diff .diff-marker{width:22px;padding:0 4px!important;' +
			'color:var(--cs-dim);font-weight:700;text-align:center}',
		'.cs-diff .diff-addedline,.cs-diff .diff-deletedline,' +
			'.cs-diff .diff-context{font-size:.86em;line-height:1.5;' +
			'padding:4px 10px!important;border-radius:6px;' +
			'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
		'.cs-diff .diff-addedline{background:rgba(26,127,55,.10)!important;' +
			'border-left:3px solid #1a7f37!important}',
		'.cs-diff .diff-deletedline{background:rgba(179,38,30,.10)!important;' +
			'border-left:3px solid #b3261e!important}',
		'.cs-diff .diff-context{background:none!important;color:var(--cs-dim)}',
		'.cs-diff ins.diffchange{background:rgba(26,127,55,.28)!important;' +
			'border-radius:3px;padding:0 2px;text-decoration:none;font-weight:600}',
		'.cs-diff del.diffchange{background:rgba(179,38,30,.28)!important;' +
			'border-radius:3px;padding:0 2px;text-decoration:none;font-weight:600}',
		'.cs-diff .mw-diff-empty{color:var(--cs-dim)}',

		/* ------------------------------------------------- a search */
		// A result is a card with its picture on the left, which is what a
		// search for a photograph should look like on a site that is made of
		// photographs.
		// The picture and the text are inside one wrapper the software calls
		// searchResultImage, so THAT is the row and the item around it is just
		// the card: measured, a flex row on the item left the wrapper 949
		// pixels wide inside a card of 509 and the text ran out the side.
		'.cs-feedpage .searchresults,.cs-feedpage .mw-search-results-container{' +
			'width:auto!important;max-width:none!important}',
		'.cs-feedpage ul.mw-search-results{list-style:none;margin:0;padding:0;' +
			'display:grid;gap:8px;grid-template-columns:minmax(0,1fr);width:100%}',
		'.cs-feedpage li.mw-search-result{display:block;min-width:0;' +
			'background:var(--cs-card);border-radius:8px;padding:12px 14px;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.16);width:auto!important;' +
			'margin:0!important}',
		'.cs-feedpage li.mw-search-result:hover{background:var(--cs-hover)}',
		'.cs-feedpage .searchResultImage{display:flex!important;' +
			'align-items:flex-start;gap:12px;width:auto!important;' +
			'max-width:100%;padding:0!important}',
		'.cs-feedpage .searchResultImage-thumbnail{width:auto!important;' +
			'flex:0 0 auto;padding:0!important}',
		'.cs-feedpage .searchResultImage img{width:96px;height:96px;' +
			'max-width:none;object-fit:cover;border-radius:8px;display:block}',
		'.cs-feedpage .searchResultImage-text{padding:0!important;' +
			'flex:1 1 auto;min-width:0;overflow-wrap:anywhere}',
		'.cs-feedpage .mw-search-result-heading{font-size:1em;font-weight:700;' +
			'margin:0 0 4px}',
		'.cs-feedpage .searchresult{color:var(--cs-text);font-size:.88em;' +
			'line-height:1.45}',
		'.cs-feedpage .searchresult .searchmatch{background:rgba(24,119,242,.16);' +
			'border-radius:3px;padding:0 2px;font-weight:600}',
		'.cs-feedpage .mw-search-result-data{color:var(--cs-dim);' +
			'font-size:.78em;margin-top:4px}',

		/* ----------------------------------------------- a timeline */
		// One line per change, as a card: the face, then the time and where,
		// then what was said about it. Nothing is moved; the wiki's own list
		// item is the card.
		'.cs-feedpage ul.mw-contributions-list,.cs-feedpage .mw-changeslist ul,' +
			'.cs-feedpage ul.special{list-style:none!important;margin:0!important;' +
			'padding:0!important}',
		'.cs-feedpage .cs-row-item{list-style:none!important;display:flex;' +
			'flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 6px!important;' +
			'padding:10px 12px!important;background:var(--cs-card);' +
			'border-radius:8px;box-shadow:0 1px 2px rgba(0,0,0,.16);' +
			'font-size:.88em;line-height:1.35}',
		'.cs-feedpage .cs-row-item:hover{background:var(--cs-hover)}',
		'.cs-row-face{flex:0 0 auto}',
		'.cs-feedpage .cs-row-item .mw-changeslist-date,' +
			'.cs-feedpage .cs-row-item .mw-changeslist-time{font-weight:600;' +
			'color:var(--cs-text)!important}',
		'.cs-feedpage .cs-row-item .mw-userlink{font-weight:700}',
		// The tool links after a name, the bytes, the tags: all of it is there,
		// none of it shouts.
		'.cs-feedpage .cs-row-item .mw-usertoollinks,' +
			'.cs-feedpage .cs-row-item .mw-changeslist-links,' +
			'.cs-feedpage .cs-row-item .mw-history-histlinks,' +
			'.cs-feedpage .cs-row-item .mw-tag-markers{font-size:.86em;' +
			'color:var(--cs-dim)}',
		// The dots MediaWiki puts between the parts of a line are a separator
		// for a line, and these are not lines any more.
		'.cs-feedpage .cs-row-item .mw-changeslist-separator{display:none}',
		'.cs-feedpage .cs-row-item .comment{flex:1 1 100%;color:var(--cs-dim);' +
			'font-size:.95em;margin:0;padding-left:40px}',
		'.cs-feedpage .cs-row-item .mw-plusminus-pos,' +
			'.cs-feedpage .cs-row-item .mw-plusminus-neg,' +
			'.cs-feedpage .cs-row-item .mw-plusminus-null{' +
			'display:inline-block;padding:1px 8px;border-radius:12px;' +
			'font-size:.86em;font-weight:700;background:var(--cs-bubble)}',
		'.cs-feedpage .cs-row-item .mw-plusminus-pos{color:#1a7f37}',
		'.cs-feedpage .cs-row-item .mw-plusminus-neg{color:#b3261e}',
		// The day a group of changes happened, as a quiet label.
		'.cs-feedpage .cs-day{font-size:.78em!important;font-weight:700;' +
			'color:var(--cs-dim);text-transform:uppercase;letter-spacing:.04em;' +
			'margin:16px 0 8px!important;border:0!important;padding:0!important;' +
			'font-family:inherit}',
		// Special:ListFiles is a table, and the thumbnail in it is the point of
		// the page: it gets the room, the rest becomes a row of a card.
		'.cs-feedpage table.listfiles{border-collapse:separate;' +
			'border-spacing:0 6px;width:100%;background:none!important}',
		'.cs-feedpage table.listfiles thead{display:none}',
		'.cs-feedpage table.listfiles tr{background:var(--cs-card)!important;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.16)}',
		'.cs-feedpage table.listfiles td{border:0!important;' +
			'background:none!important;padding:10px 12px!important;' +
			'vertical-align:middle;font-size:.88em}',
		'.cs-feedpage table.listfiles td:first-child{border-radius:8px 0 0 8px}',
		'.cs-feedpage table.listfiles td:last-child{border-radius:0 8px 8px 0}',
		'.cs-list-shot,.cs-feedpage table.listfiles .TablePager_col_thumb img{' +
			'max-width:none;width:104px;height:104px;object-fit:cover;' +
			'border-radius:8px;display:block;margin:0}',
		'.cs-feedpage table.listfiles img{max-width:none;border-radius:8px;' +
			'display:block}',
		'.cs-feedpage table.listfiles .TablePager_col_img_name{font-weight:600}',

		/* ------------------------------------------- a wall of pictures */
		// A category is a wall of photographs, and MediaWiki draws it as a
		// list of bordered boxes with a caption under each one. Square tiles,
		// no borders, no boxes: the pictures next to each other, which is how
		// anybody looks through a set of them.
		// !important throughout, and not out of habit: this stylesheet is put
		// in the head before the document is ready, which is what stops the
		// page painting as old Commons first, and that means MediaWiki's own
		// gallery styles load AFTER it and win every tie. Measured: the grid
		// came back as display:block and the wall was one picture per row.
		'.cs-feedpage ul.gallery{display:grid!important;gap:6px!important;' +
			'margin:0!important;padding:0!important;' +
			'grid-template-columns:repeat(auto-fill,minmax(180px,1fr))!important}',
		'.cs-feedpage ul.gallery li.gallerybox{width:auto!important;' +
			'margin:0!important;display:block!important;border:0!important;' +
			'background:none!important;vertical-align:top}',
		'.cs-feedpage ul.gallery li.gallerybox>div{width:auto!important;' +
			'margin:0!important;background:none!important;border:0!important}',
		'.cs-feedpage ul.gallery .thumb{width:auto!important;height:auto!important;' +
			'margin:0!important;border:0!important;background:none!important;' +
			'border-radius:8px;overflow:hidden;position:relative!important;' +
			'padding-top:100%!important;display:block!important}',
		'.cs-feedpage ul.gallery .thumb>div,.cs-feedpage ul.gallery .thumb>span{' +
			'position:absolute!important;top:0;left:0;right:0;bottom:0;' +
			'width:auto!important;height:auto!important;margin:0!important;' +
			'display:block!important;line-height:0}',
		// The link between the box and the picture has to be stretched too, or
		// the picture's width:100% resolves against the 125 pixels the anchor
		// takes from the thumbnail and the tile stays mostly empty.
		'.cs-feedpage ul.gallery .thumb a{display:block!important;' +
			'width:100%!important;height:100%!important;line-height:0}',
		'.cs-feedpage ul.gallery .thumb img{width:100%!important;' +
			'height:100%!important;max-width:none!important;' +
			'object-fit:cover;display:block;transition:transform .2s}',
		'.cs-feedpage ul.gallery li.gallerybox:hover .thumb img{transform:scale(1.04)}',
		// The caption stays, because on Commons a file name is information,
		// but it reads as a caption instead of as a paragraph in a box.
		// No max-height in em on this one: the rule below sets its font size to
		// zero to hide the pixels and the megabytes, and 3.9em of nothing is
		// nothing, so the name went with them.
		'.cs-feedpage ul.gallery .gallerytext{line-height:1.3;' +
			'padding:6px 2px 0!important;text-align:left;color:var(--cs-dim)}',
		'.cs-feedpage ul.gallery .gallerytext p{margin:0}',
		// The list of subcategories and files under it: chips, not bullets.
		'.cs-feedpage .mw-category-group ul,.cs-feedpage .mw-category ul{' +
			'list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}',
		'.cs-feedpage .mw-category-group li,.cs-feedpage .mw-category li{' +
			'margin:0;padding:0}',
		// The chip shape is for a list of plain links, which is what the pages
		// of a category are. An album is a card, and the chip rule was still
		// painting a grey pill behind the name inside it.
		'.cs-feedpage .mw-category-group li:not(.cs-album) a,' +
			'.cs-feedpage .mw-category li:not(.cs-album) a{' +
			'display:inline-block;background:var(--cs-bubble);border-radius:16px;' +
			'padding:6px 12px;font-size:.84em;font-weight:600;' +
			'color:var(--cs-text)!important;text-decoration:none}',
		'.cs-feedpage .mw-category-group li:not(.cs-album) a:hover{' +
			'background:var(--cs-hover)}',
		'.cs-feedpage .mw-category-group h3{font-size:.8em!important;' +
			'font-weight:700;color:var(--cs-dim);text-transform:uppercase;' +
			'letter-spacing:.04em;margin:10px 0 6px}',
		// Wiki furniture that is a box inside the card: give it the card's own
		// radius rather than the skin's square borders.
		'.cs-plainpage .mw-parser-output table.wikitable,' +
			'.cs-plainpage .mw-parser-output .thumb,' +
			'.cs-plainpage .mw-parser-output .fileinfotpl-type-information{' +
			'border-radius:8px;overflow:hidden}',
		// The first screen of a discussion page goes on a tagline, a notice,
		// a language list and a table of contents. The conversation is what
		// the reader came for, so the furniture goes and the topics arrive as
		// one line instead.
		'.cs-feedpage #siteSub,.cs-feedpage #contentSub,' +
			'.cs-feedpage .toc,.cs-feedpage #toc,' +
			'.cs-feedpage .mw-table-of-contents-container,' +
			'.cs-feedpage #mw-toc-heading{display:none}',
		// A heading this left standing: small, grey, and out of the way of the
		// posts under it.
		'.cs-feedpage .cs-divider{margin:14px 0 6px!important;border:0!important;' +
			'padding:0!important;font-size:.82em!important;font-weight:600;' +
			'color:var(--cs-dim);text-transform:uppercase;letter-spacing:.04em}',
		'.cs-feedpage .cs-divider h1,.cs-feedpage .cs-divider h2,' +
			'.cs-feedpage .cs-divider h3{font-size:1em!important;border:0!important;' +
			'font-weight:600;font-family:inherit;color:var(--cs-dim);margin:0!important}',
		'.cs-feedpage .cs-divider .mw-editsection{display:none}',
		'.cs-about{padding:0;margin-bottom:10px}',
		'.cs-about-head{display:flex;width:100%;align-items:center;' +
			'justify-content:space-between;gap:10px;border:0;cursor:pointer;' +
			'background:transparent;font-family:inherit;padding:12px 16px;' +
			'color:var(--cs-text)}',
		'.cs-about-title{font-weight:600}',
		'.cs-about-hint{color:var(--cs-blue);font-weight:600;font-size:.88em}',
		'.cs-about-body{padding:0 16px 14px}',
		'.cs-about-body table{max-width:100%}',
		// The right hand column.
		'.cs-side{position:fixed;top:64px;right:16px;width:300px;' +
			'max-height:calc(100vh - 80px);overflow-y:auto;z-index:4;' +
			'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
		'.cs-side-card{background:var(--cs-card);border-radius:8px;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.2);padding:10px 12px;' +
			'margin-bottom:12px}',
		'.cs-side-head{font-weight:700;font-size:.92em;color:var(--cs-text);' +
			'padding:2px 4px 8px}',
		'.cs-side-topics{display:block}',
		'.cs-side-topic{display:block;width:100%;text-align:left;border:0;' +
			'background:transparent;cursor:pointer;font-family:inherit;' +
			'font-size:.86em;font-weight:600;color:var(--cs-text);' +
			'padding:7px 8px;border-radius:6px;line-height:1.3}',
		'.cs-side-topic:hover{background:var(--cs-hover)}',
		'.cs-side .cs-about{margin:0}',
		'@media (max-width:1179px){.cs-side{display:none}}',
		// And the feed moves over to make room for it, or the column is drawn
		// on top of the posts.
		'@media (min-width:1180px){.cs-topics{display:none}' +
			'.cs-has-side #content{padding-right:330px}}',
		'.cs-topics{position:sticky;top:0;z-index:5;padding:10px 0;' +
			'background:var(--cs-page)}',
		'.cs-topics select{width:100%;padding:9px 12px;border-radius:18px;' +
			'border:0;background:var(--cs-card);color:var(--cs-text);' +
			'font-family:inherit;font-size:.92em;font-weight:600;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.2)}',
		'.cs-post,.cs-profile,.cs-feed,.cs-settings{font-family:' +
			'-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
			'color:var(--cs-text)}',

		/* ------------------------------------------------------- the profile */
		'.cs-profile{margin:0 0 16px;border-radius:8px;overflow:hidden;' +
			'background:var(--cs-card);box-shadow:0 1px 2px rgba(0,0,0,.2)}',
		'.cs-cover{height:220px;background:var(--cs-bubble) center/cover no-repeat;' +
			'position:relative;border-radius:0 0 8px 8px}',
		'.cs-cover-empty{height:120px}',
		'.cs-cover-credit{position:absolute;right:10px;bottom:10px;color:#fff;' +
			'background:rgba(0,0,0,.55);padding:3px 10px;border-radius:14px;font-size:.78em}',
		'.cs-cover-credit:visited,.cs-cover-credit:hover{color:#fff}',
		'.cs-profile-bar{display:flex;flex-wrap:wrap;align-items:flex-end;gap:14px;' +
			'padding:0 20px 12px;margin-top:-42px}',
		'.cs-ident{display:flex;align-items:flex-end;gap:14px;flex:1 1 auto;min-width:0}',
		'.cs-ident .cs-avatar{border:4px solid var(--cs-card)}',
		'.cs-name{margin:0 0 4px!important;border:0!important;padding:0!important;' +
			'font-size:2em;font-weight:700;font-family:inherit;line-height:1.1;' +
			'overflow-wrap:anywhere;color:var(--cs-text)}',
		'.cs-groups{color:var(--cs-dim);font-size:.9em;padding-bottom:6px}',
		'.cs-actions{display:flex;gap:8px;flex-wrap:wrap;padding-bottom:6px}',
		'.cs-avatar{display:inline-flex;align-items:center;justify-content:center;' +
			'border-radius:50%;color:#fff;font-weight:600;flex:0 0 auto;' +
			'overflow:hidden;box-sizing:border-box;line-height:1;' +
			'position:relative;z-index:1}',
		'.cs-stats{display:flex;gap:0;flex-wrap:wrap;padding:0 20px 8px;' +
			'border-top:1px solid var(--cs-line);margin:0 20px;padding-top:10px}',
		'.cs-stat{flex:1 1 110px;text-align:center;padding:6px 4px}',
		'.cs-stat strong{display:block;font-size:1.25em;font-weight:700}',
		'.cs-stat span{font-size:.82em;color:var(--cs-dim)}',
		// What the community decided, next to what the software counted.
		'.cs-badges{display:flex;flex-wrap:wrap;gap:8px;padding:0 20px 10px}',
		'.cs-badge{display:inline-flex;align-items:baseline;gap:5px;' +
			'background:rgba(24,119,242,.12);color:var(--cs-blue)!important;' +
			'border-radius:16px;padding:5px 12px;font-size:.82em;' +
			'font-weight:600;text-decoration:none}',
		'.cs-badge:hover{background:rgba(24,119,242,.2);text-decoration:none}',
		'.cs-badge strong{font-size:1.1em}',
		'.cs-strip-wrap{padding:4px 20px 18px}',
		'.cs-strip-head{font-weight:600;padding-bottom:8px}',
		// A profile photo grid is small squares in a block, not a wall: on a
		// wide Commons page an unbounded four column grid drew cells three
		// hundred pixels tall and the profile became a gallery.
		'.cs-strip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));' +
			'gap:4px;border-radius:8px;overflow:hidden;max-width:520px}',
		'.cs-shot{display:block;position:relative;padding-top:100%;overflow:hidden}',
		'.cs-shot img{position:absolute;top:0;left:0;width:100%;height:100%;' +
			'object-fit:cover;display:block}',

		/* ---------------------------------------------------------- buttons */
		'.cs-btn{display:inline-block;padding:7px 14px;border-radius:6px;border:0;' +
			'cursor:pointer;background:var(--cs-bubble);color:var(--cs-text);' +
			'font-size:.9em;font-weight:600;line-height:1.3;text-decoration:none;' +
			'font-family:inherit}',
		'.cs-btn:visited{color:var(--cs-text)}',
		'.cs-btn:hover{background:var(--cs-hover);text-decoration:none;color:var(--cs-text)}',
		'.cs-btn.cs-primary,.cs-btn.cs-primary:visited{background:var(--cs-blue);color:#fff}',
		'.cs-btn.cs-primary:hover{background:var(--cs-blue-hover);color:#fff}',
		'.cs-btn.cs-primary.cs-on,.cs-btn.cs-primary.cs-on:visited{' +
			'background:var(--cs-bubble);color:var(--cs-text)}',
		// The three verbs of a post: grey, bold, small, with the glyph on the
		// left, and blue once the like has been sent.
		'.cs-act{display:inline-flex;align-items:center;gap:6px;border:0;' +
			'background:transparent;cursor:pointer;padding:6px 10px;border-radius:6px;' +
			'font-family:inherit;font-size:.88em;font-weight:600;color:var(--cs-dim)}',
		'.cs-act:hover{background:var(--cs-hover)}',
		'.cs-act[disabled]{cursor:default}',
		'.cs-act.cs-liked{color:var(--cs-blue)}',
		'.cs-icon{display:inline-flex;align-items:center}',

		/* ------------------------------------------------------- a post */
		// The card is wrapped AROUND the wiki's own markup, so these rules paint
		// definition lists and paragraphs rather than elements of ours. That is
		// the whole reason the reply tool still works: nothing of the wiki's
		// structure was taken out of the document to make this look like a feed.
		'.cs-post{background:var(--cs-card);border-radius:8px;margin:0 0 16px;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.2);padding:12px 0 4px}',
		'.cs-post-top{display:flex;align-items:center;gap:10px;padding:0 16px 8px}',
		'.cs-byline{flex:1 1 auto;min-width:0;line-height:1.2}',
		'.cs-byline .cs-author{font-weight:600;font-size:.98em}',
		'.cs-byline .cs-when{display:block;font-size:.8em;color:var(--cs-dim);' +
			'margin-top:2px}',
		'.cs-post-follow{flex:0 0 auto;display:flex;align-items:center;gap:6px}',
		// The section heading, which is still the wiki's heading, is the headline.
		'.cs-post>.mw-heading,.cs-post>h2,.cs-post>h3{margin:0 0 6px!important;' +
			'padding:0 16px!important;border:0!important;font-family:inherit;' +
			'font-size:1.25em;font-weight:700}',
		'.cs-post>.mw-heading h2,.cs-post>.mw-heading h3{margin:0!important;' +
			'border:0!important;font-family:inherit;font-size:1em;font-weight:700}',
		'.cs-post .mw-editsection{display:none}',
		// DiscussionTools' own bar under the heading: the metadata line goes, the
		// subscribe button stays exactly where it is and is painted to sit at the
		// right of the headline. Moving it was the other thing that broke.
		'.cs-post .ext-discussiontools-init-section-metadata{display:none}',
		'.cs-post .ext-discussiontools-init-section-bar{margin:0;padding:0 16px}',
		'.cs-post .ext-discussiontools-init-section-subscribeButton{float:right;' +
			'margin:-34px 0 0}',
		// The list the wiki uses for a thread: no indentation of its own beyond
		// one step per level, no bullets, no margins.
		'.cs-post dl,.cs-post ul,.cs-post ol{margin:0;padding:0}',
		// Indent twice and then stop. A wiki thread nests as deep as people
		// reply: measured on Commons:Help desk, one ran fifteen levels, and
		// with 34 pixels and a bubble padding at every level the text ended up
		// in a column ONE CHARACTER wide. A comment thread indents a reply
		// once, and everything under it keeps that one step.
		'.cs-post dd{margin-left:28px}',
		// From the third level down there is no indentation and no bubble: a
		// bubble inside a bubble loses the padding of the one around it at
		// every level, so fifteen of them shrink to nothing however small the
		// indent is. The avatar and the name in the header are what say who is
		// speaking by then, which is enough.
		'.cs-post dd dd dd.cs-c,.cs-post dd dd dd dd.cs-c,' +
			'.cs-post li li li.cs-c,.cs-post li li li li.cs-c{margin-left:0;' +
			'padding-left:0;padding-right:0;background:none;border-radius:0}',
		'.cs-post dd dd dd,.cs-post dd dd dd dd,' +
			'.cs-post li li li,.cs-post li li li li{margin-left:0}',
		'.cs-c{box-sizing:border-box;min-width:0}',
		'.cs-post>p,.cs-post>dl,.cs-post>ul{padding:0 16px}',
		// A comment: the bubble is on the wiki's own element.
		'.cs-c{position:relative;background:var(--cs-bubble);border-radius:18px;' +
			'padding:8px 14px;margin-bottom:8px;overflow-wrap:anywhere;' +
			'list-style:none}',
		'.cs-c::after{content:"";display:block;clear:both}',
		'.cs-c img{max-width:100%;height:auto}',
		'.cs-c figure,.cs-c .thumb{max-width:45%}',
		'.cs-c table{max-width:100%;display:block;overflow-x:auto}',
		'.cs-c>p{margin:.35em 0;padding:0}',
		'.cs-c>p:first-of-type{margin-top:0}',
		'.cs-c>dl,.cs-c>ul{margin:.4em 0 0;padding:0}',
		// The opening comment is the body of the post, not a bubble in it.
		'.cs-opener{background:none;border-radius:0;padding:0 16px;margin-bottom:0;' +
			'font-size:1em}',
		'.cs-c-head{display:flex;align-items:center;gap:8px;margin-bottom:4px}',
		'.cs-opener>.cs-c-head{display:none}',
		'.cs-c-head .cs-author{font-weight:600;font-size:.9em}',
		'.cs-c-head .cs-when{font-size:.78em;color:var(--cs-dim)}',
		'.cs-c-actions{display:flex;align-items:center;gap:2px;flex-wrap:wrap;' +
			'margin-top:4px}',
		'.cs-c-actions .cs-act{padding:2px 8px;font-size:.8em}',
		// The opening comment\'s row is the bar of the post: full width, ruled.
		'.cs-opener>.cs-c-actions{margin:10px 16px 0;padding:4px 0;' +
			'border-top:1px solid var(--cs-line);border-bottom:1px solid var(--cs-line);' +
			'margin-left:0;margin-right:0;padding-left:16px;padding-right:16px}',
		'.cs-opener>.cs-c-actions .cs-act{flex:1 1 0;justify-content:center;' +
			'font-size:.88em;padding:6px 10px}',
		// The reply button DiscussionTools adds is the third verb of the bar,
		// so on the opening comment it takes its share of the row like the
		// other two rather than sitting in it as a grey box of its own.
		'.cs-opener>.cs-c-actions .cs-replybtn{flex:1 1 0;justify-content:center;' +
			'margin:0}',
		'.cs-opener>.cs-c-actions .cs-replybtn a,' +
			'.cs-opener>.cs-c-actions .cs-replybtn .oo-ui-buttonElement-button{' +
			'display:flex!important;align-items:center;justify-content:center;' +
			'width:100%;padding:6px 10px!important;border-radius:6px;' +
			'background:transparent!important;font-size:1em}',
		'.cs-opener>.cs-c-actions .cs-replybtn a:hover{' +
			'background:var(--cs-hover)!important}',
		// And the overflow button that comes with it is a quiet one.
		'.cs-c-actions .ext-discussiontools-init-section-overflowMenuButton,' +
			'.cs-c-actions [class*=overflowMenuButton]{opacity:.55}',
		'.cs-c-actions [class*=overflowMenuButton]:hover{opacity:1}',
		'.cs-folded{display:none!important}',
		// The About card starts closed, and this rule went missing in a
		// rewrite of the stylesheet: the whole preamble of the page was
		// sitting open again at the top of the feed.
		'.cs-hidden{display:none}',
		'.cs-tally{padding:6px 16px 4px;font-size:.86em;color:var(--cs-dim)}',
		'.cs-more{border:0;background:transparent;cursor:pointer;font-family:inherit;' +
			'font-size:.88em;font-weight:600;color:var(--cs-dim);padding:4px 16px 8px}',
		'.cs-more:hover{text-decoration:underline}',
		// The fold on a long opening comment.
		'.cs-clamp{max-height:340px;overflow:hidden}',
		'.cs-seemore{border:0;background:transparent;cursor:pointer;' +
			'font-family:inherit;font-size:.9em;font-weight:600;' +
			'color:var(--cs-dim);padding:0 16px 8px}',
		'.cs-seemore:hover{text-decoration:underline}',
		// DiscussionTools' reply button, in the row, wearing our type.
		// The reply editor is inserted by DiscussionTools inside the comment it
		// answers, which here is a bubble with a radius and a padding. It gets
		// the width of the card and a plain ground, or it arrives squeezed
		// into the corner of a bubble with the signature wrapping beside it.
		'.cs-c [class*=replyWidget]{margin:10px 0 2px;width:auto;' +
			'max-width:100%;background:var(--cs-card);border-radius:12px;' +
			'box-shadow:0 1px 3px rgba(0,0,0,.18)}',
		'.cs-c [class*=replyWidget-bodyWrapper]{width:auto}',
		'.cs-c [class*=replyWidget] textarea{border-radius:10px!important;' +
			'font-family:inherit}',
		// The fine print. It is a licence notice and it stays, because that is
		// what a contribution to Commons is, but it reads as fine print
		// instead of as a paragraph: one grey line under the box.
		'[class*=replyWidget-footer]{font-size:.72em!important;' +
			'line-height:1.35;color:var(--cs-dim)!important;margin:6px 0 0}',
		'[class*=replyWidget-footer] p{margin:0}',
		// "Preferences" and "Share feedback about this feature" are not part
		// of writing a comment. Where :has() is understood the whole line
		// goes; everywhere else the two links do.
		'[class*=replyWidget-footer] p:has(a[href*="Special:Preferences"]){display:none}',
		'[class*=replyWidget-footer] a[href*="Special:Preferences"],' +
			'[class*=replyWidget-footer] a[href*="mediawiki.org"]{display:none}',
		// The reply button sits on the same line as Like and Share: its own
		// container brings a line height of its own and floated it upwards.
		'.cs-replybtn{font-size:.8em;font-weight:600;display:inline-flex;' +
			'align-items:center;align-self:center;margin:0 4px;line-height:1}',
		'.cs-c-actions{align-items:center}',
		'.cs-replybtn a,.cs-replybtn .oo-ui-buttonElement-button{' +
			'color:var(--cs-dim)!important;font-weight:600;padding:2px 8px!important}',
		'.cs-composer{display:flex;align-items:center;gap:8px;padding:10px 16px 12px}',
		'.cs-composer-field{flex:1 1 auto;background:var(--cs-bubble);' +
			'border-radius:18px;padding:8px 14px;color:var(--cs-dim);' +
			'font-size:.92em;cursor:pointer}',
		'.cs-composer-field:hover{background:var(--cs-hover)}',
		// The three dots, and what is under them.
		'.cs-menu{position:relative;display:inline-block}',
		'.cs-dots{font-size:1.2em;line-height:1;padding:4px 10px}',
		'.cs-menu-list{display:none;position:absolute;right:0;top:100%;' +
			'min-width:220px;z-index:20;background:var(--cs-card);' +
			'border-radius:8px;box-shadow:0 2px 12px rgba(0,0,0,.3);padding:6px}',
		'.cs-menu-list.cs-open{display:block}',
		'.cs-menu-item{display:block;width:100%;text-align:left;border:0;' +
			'background:transparent;cursor:pointer;font-family:inherit;' +
			'font-size:.9em;font-weight:600;color:var(--cs-text);' +
			'padding:8px 10px;border-radius:6px}',
		'.cs-menu-item:hover{background:var(--cs-hover)}',
		'.cs-menu-item a{color:var(--cs-text)}',
		'.cs-menu-item .mw-editsection-bracket{display:none}',

		/* ----------------------------------------------------------- feed */
		'.cs-feed{position:fixed;top:0;right:0;width:380px;max-width:100%;height:100%;' +
			'z-index:1003;display:flex;flex-direction:column;' +
			'box-shadow:-2px 0 12px rgba(0,0,0,.25);background:var(--cs-card);' +
			'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
		'.cs-feed-head{display:flex;justify-content:space-between;align-items:center;' +
			'padding:12px 14px;font-size:1.3em;font-weight:700}',
		'.cs-feed-tools{display:flex;gap:6px}',
		'.cs-feed-tools button{padding:6px 12px;border-radius:6px;border:0;' +
			'cursor:pointer;background:var(--cs-bubble);color:var(--cs-text);' +
			'font-weight:600;font-family:inherit;font-size:.72em}',
		'.cs-feed-following{padding:0 14px 8px;font-size:.78em;color:var(--cs-dim)}',
		'.cs-tabs{display:flex;gap:6px;padding:0 14px 8px}',
		'.cs-tab{flex:1 1 0;border:0;cursor:pointer;font-family:inherit;' +
			'font-weight:600;font-size:.86em;padding:7px 10px;border-radius:6px;' +
			'background:var(--cs-bubble);color:var(--cs-dim)}',
		'.cs-tab.cs-on{background:rgba(24,119,242,.12);color:var(--cs-blue)}',
		'.cs-feed-body{overflow-y:auto;padding:8px 12px 16px;flex:1 1 auto;' +
			'background:var(--cs-page)}',
		'.cs-row{display:flex;gap:8px;margin:0 0 10px;background:var(--cs-card);' +
			'border-radius:8px;padding:10px;box-shadow:0 1px 2px rgba(0,0,0,.15)}',
		'.cs-row .cs-author{font-weight:600}',
		// In a 380 pixel panel the name and the time were wrapping onto three
		// lines each. One line: who, when, and then what they did.
		'.cs-row .cs-comment-head{display:block}',
		'.cs-row .cs-when{display:inline;margin-left:6px}',
		'.cs-row-line{margin-top:2px;font-size:.9em}',
		'.cs-row-summary{font-size:.82em;color:var(--cs-dim);margin-top:3px;' +
			'overflow-wrap:anywhere}',
		'.cs-row-shot{display:block;margin:8px -10px -10px;border-radius:0 0 8px 8px;' +
			'overflow:hidden}',
		'.cs-row-shot img{max-width:100%;display:block}',
		'.cs-empty{color:var(--cs-dim);font-size:.9em;padding:10px 4px}',
		// The inbox. Unread is a blue wash and a dot, which is the whole of
		// what a notification list has to say before it is read.
		'.cs-note{display:flex;gap:10px;padding:10px;border-radius:8px;' +
			'cursor:pointer;margin-bottom:4px;background:var(--cs-card)}',
		'.cs-note:hover{background:var(--cs-hover)}',
		'.cs-note.cs-unread{background:rgba(24,119,242,.10)}',
		'.cs-note-head{font-size:.92em;line-height:1.35}',
		'.cs-note-body{font-size:.84em;color:var(--cs-dim);margin-top:2px;' +
			'overflow-wrap:anywhere}',
		'.cs-note .cs-when{display:block;font-size:.78em;color:var(--cs-blue);' +
			'margin-top:3px;font-weight:600}',
		'.cs-bell-count{display:inline-block;min-width:18px;height:18px;' +
			'line-height:18px;padding:0 5px;margin-left:5px;border-radius:9px;' +
			'background:#e41e3f;color:#fff;font-size:11px;font-weight:700;' +
			'text-align:center;vertical-align:middle;box-sizing:border-box}',

		/* --------------------------------------------------- the switch */
		'.cs-switch-link{display:inline-flex!important;align-items:center;gap:7px}',
		'.cs-switch-label{font-weight:700;color:var(--cs-text)}',
		'.cs-switch{display:inline-block;position:relative;width:34px;height:18px;' +
			'border-radius:9px;background:#bcc0c4;transition:background .15s;' +
			'vertical-align:middle;flex:0 0 auto}',
		'.cs-switch.cs-on{background:var(--cs-blue)}',
		'.cs-switch-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;' +
			'border-radius:50%;background:#fff;transition:left .15s;' +
			'box-shadow:0 1px 2px rgba(0,0,0,.35)}',
		'.cs-switch.cs-on .cs-switch-knob{left:18px}',
		'#pt-cs-switch a:hover .cs-switch-label{color:var(--cs-blue)}',
		'#pagehistory .cs-act,.diff .cs-act,.mw-diff-table .cs-act{' +
			'padding:0 6px;font-size:.8em;vertical-align:baseline}',

		/* ------------------------------------------------------- settings */
		'.cs-settings{position:fixed;right:14px;bottom:14px;width:320px;max-width:94vw;' +
			'z-index:1004;border-radius:8px;box-shadow:0 2px 16px rgba(0,0,0,.3);' +
			'background:var(--cs-card)}',
		'.cs-settings-body{padding:10px 14px}',
		'.cs-settings-row{display:block;padding:5px 0;cursor:pointer}',
		'.cs-settings-note{font-size:.78em;color:var(--cs-dim);margin-top:8px}',
		'.cs-settings-foot{display:flex;flex-wrap:wrap;gap:8px;align-items:center;' +
			'padding:0 14px 14px}',
		'.cs-settings-foot .cs-settings-note{margin:0;flex:1 1 100%}',
		'.cs-settings-foot button{padding:7px 14px;border-radius:6px;border:0;' +
			'cursor:pointer;background:var(--cs-bubble);color:var(--cs-text);' +
			'font-weight:600;font-family:inherit}',
		'.cs-settings-foot button.cs-primary{background:var(--cs-blue);color:#fff}',

		// A phone. The rail is a column this window has no room for, the feed is
		// the whole width, and two pictures fit across instead of four.
		'@media (max-width:768px){.cs-hasbar #mw-panel{display:none}' +
			'.cs-hasbar #content{margin-left:0!important;padding:8px 8px 0!important}' +
			'.cs-feedpage #mw-content-text{max-width:none}' +
			'.cs-topbar{padding:0 8px}.cs-topbar-search{max-width:none;flex:1 1 auto}' +
			'.cs-topbar-search input[type=search],.cs-topbar-search #searchInput{' +
			'width:100%!important}' +
			'.cs-switch-label{display:none}' +
			'.cs-feedpage ul.gallery{grid-template-columns:repeat(2,minmax(0,1fr))}' +
			'.cs-feedpage .mw-category{' +
			'grid-template-columns:repeat(auto-fill,minmax(150px,1fr))!important}' +
			'.cs-feedpage table.listfiles td{padding:6px!important}' +
			'.cs-diff{table-layout:auto}}',
		'@media (max-width:640px){.cs-feed{width:100%}.cs-reply{margin-left:18px}' +
			'.cs-strip{grid-template-columns:repeat(3,minmax(0,1fr))}' +
			'.cs-feedpage #mw-content-text{max-width:none}}'
	].join( '\n' );

	/* --------------------------------------------------------------- boot */

	// A rendering is never worth a broken page. If one of these throws, that
	// feature is off for this page view and the rest of the wiki carries on.
	function guard( name, fn ) {
		try {
			fn();
		} catch ( e ) {
			console.error( '[commons-social] ' + name + ' failed', e );
		}
	}

	// Three phases, and the order of them is the whole answer to the thing
	// somebody described as uncomfortable: the page arriving as ordinary
	// Commons and then rearranging itself into a feed.
	//
	// PHASE ONE runs the moment this file is evaluated, before the document is
	// ready and without waiting for a single module: the stylesheet goes into
	// the head by hand and the classes go onto <html>. From the first paint the
	// page is already grey, already a column, already without the skin header
	// and the table of contents. Nothing to rearrange, because nothing was ever
	// painted the old way.
	function paintEarly() {
		var style, root;
		if ( everythingOff( prefs ) ) {
			return;
		}
		// Not mw.util.addCSS: that needs a module, and a module needs a round
		// trip, and a round trip is exactly the flash being fixed here.
		style = document.createElement( 'style' );
		style.appendChild( document.createTextNode( CSS ) );
		( document.head || document.documentElement ).appendChild( style );
		root = document.documentElement;
		// Which of the two shapes this page is going to be is known from the
		// namespace alone, so it does not have to wait to be measured. A talk
		// page that turns out to hold no threads is corrected in phase three.
		root.className += ' cs-feedpage cs-hasbar' +
			( WHAT.talk || WHAT.profile ? '' : ' cs-plainpage' ) +
			// A page whose content is one block of anything gets one card
			// around the lot. Naming the shapes this file knew instead left
			// every page built out of something else, which is most of
			// Special:, on the grey ground looking like old Commons. A page of
			// rows and a file page carry their own cards, so not those two.
			( WHAT.timeline || WHAT.file ? '' : ' cs-cardpage' );
	}

	// PHASE TWO is the document being ready. The bar, the rail and the Like
	// buttons on a history page need the DOM and nothing else, and they are
	// what the reader looks at first, so they are not made to wait for the
	// slowest thing on the page.
	function runChrome() {
		addPortlets();
		guard( 'switch', buildSwitch );
		if ( WHAT.likes ) {
			guard( 'likes', function () {
				enhanceThanks( document.getElementById( 'mw-content-text' ) ||
					document.body );
			} );
		}
		if ( WHAT.notifications && CONF.wgUserName ) {
			guard( 'echo', hideEchoBadges );
		}
		if ( !everythingOff( prefs ) ) {
			guard( 'rail', dressRail );
			// Last of the three, because it moves the personal menu, and the
			// switch and the bell have to be in it by then.
			guard( 'topbar', buildTopBar );
		}
	}

	// PHASE THREE waits for the page to be complete, and it waits on purpose.
	// DiscussionTools parses the document when it starts, and the reply button
	// and the subscribe button are two things this borrows rather than builds;
	// restructuring a discussion out from under it means it finds no comments
	// and draws neither. So the posts are assembled last, after it has had its
	// turn, which is a reflow of the conversation rather than of the whole page.
	function runContent() {
		if ( WHAT.profile ) {
			guard( 'profile', enhanceProfile );
		}
		if ( WHAT.talk ) {
			guard( 'talk', enhanceTalk );
			guard( 'subscriptions', loadSubscriptions );
		}
		if ( WHAT.file ) {
			guard( 'file', enhanceFilePage );
		}
		// Every page can hold a gallery: a category, a user page, a talk page
		// with a set of candidates in it.
		if ( !everythingOff( prefs ) ) {
			guard( 'gallery', function () {
				sharpenGallery( document );
			} );
		}
		if ( WHAT.file ) {
			guard( 'filedetails', foldFileDetails );
		}
		if ( WHAT.category ) {
			guard( 'category', enhanceCategoryPage );
		}
		if ( WHAT.timeline ) {
			guard( 'timeline', enhanceTimeline );
		}
		if ( WHAT.diff ) {
			guard( 'diff', enhanceDiff );
		}
		// Anywhere a name appears, which is everywhere.
		if ( WHAT.profile || !everythingOff( prefs ) ) {
			guard( 'hovercards', watchUserLinks );
		}
		if ( String( CONF.wgCanonicalSpecialPageName ) === 'Listfiles' &&
			!everythingOff( prefs ) ) {
			guard( 'photos', showPhotosInList );
		}
		// A talk page with nothing this recognises as a thread is a page of
		// wiki content after all, so it gets the single card.
		if ( !everythingOff( prefs ) &&
			!document.querySelector( '.cs-post, .cs-profile' ) &&
			!/cs-plainpage/.test( document.documentElement.className ) ) {
			document.documentElement.className += ' cs-plainpage';
			if ( !WHAT.timeline && !WHAT.file &&
				!/cs-cardpage/.test( document.documentElement.className ) ) {
				document.documentElement.className += ' cs-cardpage';
			}
		}
	}

	function whenReady( fn ) {
		if ( document.readyState !== 'loading' ) {
			fn();
			return;
		}
		document.addEventListener( 'DOMContentLoaded', fn );
	}

	// DiscussionTools adds its reply button to each comment when it starts, and
	// it starts whenever it likes: measured on Commons:Help desk it ran after
	// window load on one visit and had not run at all fifteen seconds in on
	// another. Two earlier attempts both failed on that. Waiting for it left
	// the reader looking at raw wikitext; not waiting for it, back when this
	// file still rebuilt the discussion into cards of its own, left the tool
	// unable to find the comments at all.
	//
	// With the rendering decorating the wiki's own elements instead of
	// replacing them, neither is necessary: the posts are drawn at once, and
	// whatever the tool adds afterwards is taken into the row it belongs to as
	// it appears. An observer, not a timer, because a timer in a background tab
	// is throttled to a crawl and this has to work in a tab somebody opened and
	// left for later.
	function adoptReplyControls( root ) {
		var fresh = root.querySelectorAll(
				'.cs-c .ext-discussiontools-init-replylink-buttons:not(.cs-replybtn)' ),
			i, host, row;
		for ( i = 0; i < fresh.length; i++ ) {
			host = fresh[ i ];
			row = closestOf( host, 'cs-c' );
			relabelReply( host, !!row && /cs-opener/.test( row.className ) );
			row = row ? row.querySelector( ':scope > .cs-c-actions' ) : null;
			if ( row ) {
				row.appendChild( host );
			}
		}
	}

	function closestOf( node, className ) {
		var at = node;
		while ( at && at.className !== undefined ) {
			if ( ( ' ' + at.className + ' ' ).indexOf( ' ' + className + ' ' ) >= 0 ) {
				return at;
			}
			at = at.parentNode;
		}
		return null;
	}

	// Watch the conversation for half a minute, which is longer than anything
	// takes to load and short enough not to be a thing left running.
	function watchForReplyControls( root ) {
		var observer;
		if ( !window.MutationObserver ) {
			return;
		}
		observer = new MutationObserver( function () {
			guard( 'adopt', function () {
				adoptReplyControls( root );
			} );
		} );
		observer.observe( root, { childList: true, subtree: true } );
		setTimeout( function () {
			observer.disconnect();
		}, DT_WATCH_MS );
	}

	function whenLoaded( fn ) {
		if ( document.readyState === 'complete' ) {
			fn();
			return;
		}
		window.addEventListener( 'load', fn );
	}

	function startUi() {
		if ( uiStarted ) {
			return;
		}
		uiStarted = true;
		guard( 'paint', paintEarly );
		mw.loader.using( UI_MODULES ).then( function () {
			api = new mw.Api();
			console.info( '[commons-social] build ' + SCRIPT_VERSION + ', ready' );
			whenReady( function () {
				guard( 'chrome', runChrome );
				guard( 'content', runContent );
			} );
		} );
	}

	startUi();
}() );
// </nowiki>
