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
 * already sent. Where it has something to draw it puts a Commons / Social pair
 * of tabs above the page title, so that the page as MediaWiki drew it is one
 * click away and one click back. Each of the four pieces also has its own
 * switch under Social layer in the toolbox, unchecking all four leaves the
 * pages exactly as MediaWiki drew them and asks the API for nothing, and
 * removing the line from common.js removes the script itself.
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
 * 1. A user page gets a profile header: the person's newest upload as the
 *    cover, their groups and join date as plain facts, and their recent
 *    uploads as a strip. The user page itself stays exactly where it was,
 *    underneath.
 * 2. The thank link on a history page, a diff and a feed row becomes a Like
 *    button. It calls the same [[mw:Extension:Thanks]] API the link always
 *    called, so a like IS a thank: public, logged, and not undoable, which is
 *    why it asks once before sending.
 * 3. A talk page is drawn as a post with comments under it. The indentation
 *    that a wiki discussion carries in colons is the reply nesting that a
 *    comment thread carries in indentation, so this is a rendering of the
 *    structure that was already there, not a new one.
 * 4. The DiscussionTools subscribe link on a section becomes a Follow button.
 *    It is that link, restyled and clicked through, because subscription
 *    belongs to DiscussionTools and a second implementation of it would drift.
 * 5. Following a user gives a feed of their recent activity. The list of who
 *    you follow lives in this browser, not on the wiki, so nobody can be told
 *    they have followers and no page has to be written to hold the list.
 *
 * Why it is careful about traffic
 * -------------------------------
 * Commons serves a lot of people, and a script that fires a request on every
 * page view is a cost everybody else pays for a question nobody asked. So:
 * the talk rendering makes NO requests at all, it reads HTML the page already
 * contains. A profile costs one request, because list=users, list=allimages
 * and list=logevents answer in the same query, and it is cached for ten
 * minutes. The
 * feed costs one request for the contributions of every followed account at
 * once, plus one for thumbnails, and only when the panel is opened, and it is
 * cached for five minutes so that reopening the panel costs nothing.
 *
 * Nothing is written without a click: a like is a click, and there is no other
 * write in the file.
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
		// The four switches below are for somebody tuning the layer piece by
		// piece. This one is not a fifth piece: it is the layer itself, held
		// where a reader can reach it without knowing there is a toolbox, so
		// that "show me the page Commons drew" is one click and one click back.
		VIEW_KEY = 'commons-social:view',
		SOCIAL = 'social',
		CLASSIC = 'classic',
		// Four pieces, four switches. All to nothing was the first shape of
		// this and it was the wrong one: somebody who wants discussions drawn
		// as comments does not necessarily want a profile header over their
		// own user page, and having to choose between all of it and none of it
		// is how a script ends up uninstalled rather than adjusted.
		DEFAULT_PREFS = { profile: true, talk: true, likes: true, feed: true },
		PREF_LABELS = [
			[ 'profile', 'Profile header on user pages' ],
			[ 'talk', 'Discussions as comment threads' ],
			[ 'likes', 'Thanks as Like buttons' ],
			[ 'feed', 'Feed of the people you follow' ]
		],
		FEED_KEY = 'commons-social:feed',
		PROFILE_KEY = 'commons-social:profile:',
		// list=usercontribs takes fifty names in one request, so fifty is the
		// point where the feed would need a second round trip. The cap is the
		// API's, not a guess, and it is enforced when following rather than
		// when reading so that the feed can never quietly drop somebody.
		MAX_FOLLOWS = 50,
		FEED_ROWS = 60,
		FEED_TTL = 5 * 60 * 1000,
		PROFILE_TTL = 10 * 60 * 1000,
		RECENT_UPLOADS = 8,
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

	// Anything but the one word that means classic reads as the social view,
	// so a half written or unknown value leaves the reader on the default
	// rather than on a page they never asked to change.
	function readView( raw ) {
		return String( raw ) === CLASSIC ? CLASSIC : SOCIAL;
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
		return !!( entry && entry.at && ( now - entry.at ) >= 0 &&
			( now - entry.at ) < ttl );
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

	// Split into requests of at most `size`. Only one is ever needed at the
	// current cap, but the cap is an API limit rather than a law, and a feed
	// that silently stopped at fifty would be a bug nobody could see.
	function packUsers( list, size ) {
		var out = [], i;
		for ( i = 0; i < list.length; i += size ) {
			out.push( list.slice( i, i + size ) );
		}
		return out;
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

	/* --------------------------------------------------- which page is it */

	// One place that decides what runs where, so that the answer can be tested
	// without a browser and so that a page this has no business touching is
	// visibly a page this has no business touching.
	function plan( cfg, prefs, chosen ) {
		var ns = Number( cfg.ns ),
			action = cfg.action,
			subpage = /\//.test( String( cfg.title || '' ) ),
			view = action === 'view',
			// The classic view is the whole layer standing down, not four
			// preferences set to false: the preferences are still there,
			// untouched, waiting for the reader to come back.
			social = readView( chosen ) === SOCIAL;
		prefs = prefs || DEFAULT_PREFS;
		return {
			// A profile belongs on the person's own page, not on a subpage of
			// it: [[User:X/gallery]] is a gallery and a header above it would
			// be in the way.
			profile: social && !!prefs.profile && view && !subpage && ( ns === 2 || ns === 3 ),
			// Thanks live where a revision does.
			likes: social && !!prefs.likes && ( action === 'history' || !!cfg.diff ),
			// Talk namespaces, and the project namespace because that is where
			// Commons keeps the discussions people actually argue in.
			talk: social && !!prefs.talk && view && ( ns % 2 === 1 || ns === 4 ),
			// The panel is a button in the personal menu and reads nothing
			// until it is opened, so it costs a page nothing to offer it.
			feed: social && !!prefs.feed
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
			apiTime: apiTime,
			sanitiseUser: sanitiseUser,
			readFollows: readFollows,
			isFollowed: isFollowed,
			toggleFollow: toggleFollow,
			cacheFresh: cacheFresh,
			verbFor: verbFor,
			plainSummary: plainSummary,
			packUsers: packUsers,
			threadComments: threadComments,
			commentCount: commentCount,
			summariseProfile: summariseProfile,
			countText: countText,
			plan: plan,
			readPrefs: readPrefs,
			readView: readView,
			SOCIAL: SOCIAL,
			CLASSIC: CLASSIC,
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
			'wgRelevantUserName', 'wgScript' ] ),
		// A browser with site data blocked throws on the property access
		// itself, not on the read, so even asking has to be wrapped.
		prefs = readPrefs( stored( PREFS_KEY ) ),
		PAGE = {
			ns: CONF.wgNamespaceNumber,
			action: CONF.wgAction,
			title: CONF.wgTitle,
			diff: CONF.wgDiffNewId
		},
		VIEW = readView( stored( VIEW_KEY ) ),
		WHAT = plan( PAGE, prefs, VIEW ),
		settingsPanel = null,
		follows = readFollows( stored( FOLLOW_KEY ) ),
		feedPanel = null,
		feedBody = null,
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
		node.style.lineHeight = size + 'px';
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

	/* --------------------------------------------------------- like button */

	// A like IS a thank. It goes in [[Special:Log/thanks]] under the reader's
	// own name, the person on the other end gets a notification, and there is
	// no way to take it back. So it asks, once per click, in those words. The
	// confirm is not ceremony: a button that looks like a like button on a
	// social network is a button people press without reading, and this one
	// has a consequence that one does not.
	function likeRevision( revid, btn ) {
		btn.disabled = true;
		mw.loader.using( [ 'oojs-ui-windows' ] ).then( function () {
			return OO.ui.confirm(
				'Send public thanks for this edit? It appears in the public ' +
				'thanks log under your name and cannot be undone.',
				{ actions: [
					{ action: 'accept', label: 'Send thanks', flags: [ 'primary', 'progressive' ] },
					{ action: 'reject', label: 'Cancel', flags: 'safe' }
				] }
			);
		} ).then( function ( ok ) {
			if ( !ok ) {
				btn.disabled = false;
				return;
			}
			return api.postWithToken( 'csrf', {
				action: 'thank',
				rev: revid,
				source: 'commons-social',
				formatversion: 2
			} ).then( function () {
				btn.className = 'cs-btn cs-like cs-liked';
				btn.textContent = 'Liked';
			}, function ( code ) {
				btn.disabled = false;
				btn.title = 'Thanks failed: ' + code;
				mw.notify( 'Thanks could not be sent: ' + code, { type: 'error' } );
			} );
		} );
	}

	function likeButton( revid ) {
		var b = button( 'Like', 'cs-like', function () {
			likeRevision( revid, b );
		} );
		b.title = 'Send public thanks for this edit';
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
			b = el( 'span', 'cs-btn cs-like cs-liked', 'Liked' );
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
				// The feed is now wrong, and a stale answer that looks fresh
				// is worse than a second request.
				store( FEED_KEY, null );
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
		actions.appendChild( link( pageUrl( 'Special:ListFiles/' + user ),
			'cs-btn', 'Uploads' ) );
		actions.appendChild( link( pageUrl( 'Special:Contributions/' + user ),
			'cs-btn', 'Activity' ) );
		bar.appendChild( actions );
		card.appendChild( bar );

		stats.appendChild( statTile( String( facts.edits ), 'edits' ) );
		stats.appendChild( statTile( countText( thanks, thanksCapped ),
			'thanks received' ) );
		stats.appendChild( statTile( facts.joined ?
			relativeTime( facts.joined, Date.now() ) : 'before 2005', 'joined' ) );
		stats.appendChild( statTile( images.length >= RECENT_UPLOADS ?
			RECENT_UPLOADS + '+' : String( images.length ), 'recent uploads' ) );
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
			cell.appendChild( el( 'div', 'cs-strip-head', 'Recent uploads' ) );
			cell.appendChild( strip );
			card.appendChild( cell );
		}
		return card;
	}

	// One request. list=users, list=allimages and list=logevents answer in the
	// same query, so a profile is a single round trip, and a repeat visit
	// inside ten minutes is none at all.
	function loadProfile( user ) {
		var cached = fetchStored( PROFILE_KEY + user );
		if ( cacheFresh( cached, Date.now(), PROFILE_TTL ) ) {
			return Promise.resolve( cached.data );
		}
		return api.get( {
			action: 'query',
			formatversion: 2,
			list: 'users|allimages|logevents',
			ususers: user,
			usprop: 'editcount|registration|groups',
			aiuser: user,
			aisort: 'timestamp',
			aidir: 'descending',
			ailimit: RECENT_UPLOADS,
			aiprop: 'url|timestamp',
			aiurlwidth: THUMB_WIDTH,
			letype: 'thanks',
			letitle: 'User:' + user,
			lelimit: THANKS_CAP,
			leprop: 'title'
		} ).then( function ( data ) {
			var q = ( data && data.query ) || {},
				out = {
					user: ( q.users || [ {} ] )[ 0 ] || {},
					images: q.allimages || [],
					thanks: ( q.logevents || [] ).length,
					thanksCapped: !!( data && data['continue'] &&
						data['continue'].lecontinue )
				};
			store( PROFILE_KEY + user, { at: Date.now(), data: out } );
			return out;
		} );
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
			content.insertBefore(
				buildProfileCard( user, summariseProfile( d.user, Date.now() ),
					d.images, d.thanks, d.thanksCapped ),
				content.firstChild );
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
		var out = [], current = null, i, node;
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
			}
		}
		return out;
	}

	// Indentation, in document order. A dd that itself contains a nested list
	// yields the dd first and the nested items after it, which is the order a
	// person reads them in and the order the reply nesting is defined by.
	function collectBlocks( nodes, depth, out ) {
		var i, node, j, child;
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
						collectBlocks( [ child ], depth + 1, out );
					} else if ( /^(DL|UL|OL)$/.test( child.nodeName ) ) {
						collectBlocks( [ child ], depth + 1, out );
					}
				}
			} else if ( node.nodeName === 'DD' || node.nodeName === 'LI' ) {
				collectBlocks( [ node ], depth, out );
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

	function userFromLink( a ) {
		var t = a.getAttribute( 'title' ) || '', m, href;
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
	}

	function commentCard( entry, isReply ) {
		var card = el( 'div', 'cs-comment' + ( isReply ? ' cs-reply' : '' ) ),
			bubble = el( 'div', 'cs-bubble' ),
			head = el( 'div', 'cs-comment-head' ),
			body = el( 'div', 'cs-comment-body' ),
			actions = el( 'div', 'cs-comment-actions' ),
			replyLinks, i;

		card.appendChild( avatarOf( entry.author, 34 ) );
		head.appendChild( link( pageUrl( 'User:' + entry.author ), 'cs-author',
			entry.author ) );
		if ( entry.time ) {
			head.appendChild( el( 'span', 'cs-when',
				relativeTime( entry.time, Date.now() ) ) );
		}
		bubble.appendChild( head );

		for ( i = 0; i < entry.own.length; i++ ) {
			body.appendChild( entry.own[ i ] );
		}
		trimSignature( body );
		bubble.appendChild( body );

		// The reply control is DiscussionTools', moved rather than rebuilt.
		// Reply is the one action here that writes to the wiki, and the tool
		// that owns it already handles edit conflicts, signatures and the
		// visual editor.
		replyLinks = body.querySelectorAll( '.ext-discussiontools-init-replylink-buttons' );
		for ( i = 0; i < replyLinks.length; i++ ) {
			actions.appendChild( replyLinks[ i ] );
		}
		if ( actions.childNodes.length ) {
			bubble.appendChild( actions );
		}
		card.appendChild( bubble );
		return card;
	}

	// DiscussionTools owns subscription. This relabels its link and lets it do
	// the work, then reads the state back out of it afterwards, because the
	// class it sets is the only honest answer to whether you are subscribed.
	function adoptSubscribe( heading, meta ) {
		var node = heading.querySelector ?
			heading.querySelector( '.ext-discussiontools-init-section-subscribe-link' ) : null,
			wrap = node && node.parentNode;

		function relabel() {
			var on = /subscribed/.test( node.className || '' ) ||
				/unsubscribe|following/i.test( node.textContent || '' );
			node.textContent = on ? 'Following' : 'Follow';
			node.className = node.className.replace( / ?cs-subscribe( cs-on)?/, '' ) +
				' cs-subscribe' + ( on ? ' cs-on' : '' );
			node.title = on ?
				'You get a notification when somebody posts in this discussion' :
				'Get a notification when somebody posts in this discussion';
		}

		if ( !node ) {
			return;
		}
		relabel();
		// DT rewrites its own link when the request comes back, and there is no
		// event to listen for, so the label is read again shortly after.
		node.addEventListener( 'click', function () {
			setTimeout( relabel, 400 );
			setTimeout( relabel, 1500 );
		} );
		meta.appendChild( node );
		if ( wrap && !String( wrap.textContent || '' ).replace( /\s+/g, '' ) &&
			wrap.parentNode ) {
			wrap.parentNode.removeChild( wrap );
		}
	}

	function renderSection( sec ) {
		var blocks = collectBlocks( sec.nodes ),
			flat = [], plain = [], i, own, text, links, author, post, head,
			meta, list, groups, j, group, replies;

		for ( i = 0; i < blocks.length; i++ ) {
			own = blocks[ i ].item ? ownChildren( blocks[ i ].el ) : [ blocks[ i ].el ];
			text = textOfNodes( own );
			links = userLinksIn( own );
			author = links.length ? userFromLink( links[ links.length - 1 ] ) : null;
			if ( author && SIG_RE.test( text ) ) {
				flat.push( {
					depth: blocks[ i ].depth,
					own: own,
					author: author,
					time: parseTimestamp( text )
				} );
			} else if ( flat.length ) {
				// An unsigned block after a signed one is the same person
				// still talking: a second paragraph, a quote, a table of
				// results. It belongs to the comment above it.
				flat[ flat.length - 1 ].own =
					flat[ flat.length - 1 ].own.concat( own );
			} else if ( String( text ).replace( /\s+/g, '' ) ) {
				plain.push( blocks[ i ].el );
			}
		}

		// Nothing recognisable is not a thread. A gallery, a vote count, a
		// bot report: left exactly as the wiki drew it.
		if ( !flat.length ) {
			return false;
		}

		post = el( 'section', 'cs-post' );
		head = el( 'div', 'cs-post-head' );
		meta = el( 'div', 'cs-post-meta' );
		groups = threadComments( flat );
		head.appendChild( sec.heading );
		meta.appendChild( el( 'span', 'cs-count', commentCount( groups ) + ' ' +
			plural( commentCount( groups ), 'comment', 'comments' ) ) );
		adoptSubscribe( sec.heading, meta );
		head.appendChild( meta );
		post.appendChild( head );

		if ( plain.length ) {
			list = el( 'div', 'cs-post-body' );
			for ( i = 0; i < plain.length; i++ ) {
				list.appendChild( plain[ i ] );
			}
			post.appendChild( list );
		}

		list = el( 'div', 'cs-comments' );
		post.appendChild( list );
		for ( i = 0; i < groups.length; i++ ) {
			group = groups[ i ];
			list.appendChild( commentCard( group.comment, false ) );
			if ( group.replies.length ) {
				replies = el( 'div', 'cs-replies' );
				for ( j = 0; j < group.replies.length; j++ ) {
					replies.appendChild( commentCard( group.replies[ j ], true ) );
				}
				list.appendChild( replies );
			}
		}
		return post;
	}

	function enhanceTalk() {
		var root = document.querySelector( '#mw-content-text .mw-parser-output' ),
			sections, i, post, slot, j;
		if ( !root ) {
			return;
		}
		sections = sectionsOf( root );
		for ( i = 0; i < sections.length; i++ ) {
			// The card takes the heading node with it, so where the section
			// began has to be marked before the rendering moves anything.
			slot = el( 'div', 'cs-slot' );
			root.insertBefore( slot, sections[ i ].heading );
			post = renderSection( sections[ i ] );
			if ( !post ) {
				root.removeChild( slot );
				continue;
			}
			root.replaceChild( post, slot );
			for ( j = 0; j < sections[ i ].nodes.length; j++ ) {
				if ( sections[ i ].nodes[ j ].parentNode === root ) {
					root.removeChild( sections[ i ].nodes[ j ] );
				}
			}
		}
	}

	/* ----------------------------------------------------------- the feed */

	// One request for every followed account at once. usercontribs takes the
	// names pipe separated, so following forty people costs exactly what
	// following one does, and the panel only asks when it is opened.
	function loadFeed( force ) {
		var cached = fetchStored( FEED_KEY ), batches;
		if ( !force && cacheFresh( cached, Date.now(), FEED_TTL ) ) {
			return Promise.resolve( cached.rows || [] );
		}
		if ( !follows.length ) {
			return Promise.resolve( [] );
		}
		batches = packUsers( follows, MAX_FOLLOWS );
		return Promise.all( batches.map( function ( names ) {
			return api.get( {
				action: 'query',
				formatversion: 2,
				list: 'usercontribs',
				ucuser: names.join( '|' ),
				uclimit: FEED_ROWS,
				ucprop: 'title|timestamp|comment|ids|flags|sizediff'
			} );
		} ) ).then( function ( answers ) {
			var rows = [], i;
			for ( i = 0; i < answers.length; i++ ) {
				rows = rows.concat(
					( answers[ i ].query && answers[ i ].query.usercontribs ) || [] );
			}
			rows.sort( function ( a, b ) {
				return apiTime( b.timestamp ) - apiTime( a.timestamp );
			} );
			rows = rows.slice( 0, FEED_ROWS );
			return withThumbnails( rows );
		} ).then( function ( rows ) {
			store( FEED_KEY, { at: Date.now(), rows: rows } );
			return rows;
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
			'cs-btn', 'See the change' ) );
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
		feedBody.textContent = '';
		feedBody.appendChild( el( 'div', 'cs-empty', 'Loading.' ) );
		loadFeed( force ).then( renderFeed, function ( code ) {
			feedBody.textContent = '';
			feedBody.appendChild( el( 'div', 'cs-empty',
				'The feed could not be loaded: ' + code ) );
		} );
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

	/* --------------------------------------------------- the two views */

	function saveView( next ) {
		try {
			window.localStorage.setItem( VIEW_KEY, next );
			return true;
		} catch ( e ) {
			mw.notify( 'This browser will not store the setting.', { type: 'error' } );
			return false;
		}
	}

	// Every piece is decided while the page loads, and two of them replace
	// nodes MediaWiki drew, so there is no honest way to put a page back
	// without asking the server for it again. Hence a reload, immediately, on
	// the click: a switch that asks you to press it and then press Reload is
	// a switch people stop believing in.
	function switchView( next ) {
		if ( VIEW !== next && saveView( next ) ) {
			window.location.reload();
		}
	}

	// A pair of tabs rather than a checkbox, because the reader is not
	// enabling a feature, they are choosing which version of this page they
	// are reading, and both versions are legitimate.
	function viewTab( label, value, title ) {
		var on = VIEW === value,
			tab = button( label, 'cs-view-tab' + ( on ? ' cs-view-on' : '' ),
				function () {
					switchView( value );
				} );
		tab.title = title;
		tab.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
		return tab;
	}

	// Only where there is something to choose between. On a category, a search
	// result or a file description the layer draws nothing either way, and a
	// control that changes nothing visible is how a reader learns to distrust
	// the controls that do.
	function mountViewToggle() {
		var here = plan( PAGE, prefs, SOCIAL ),
			wrap,
			anchor;
		if ( !( here.profile || here.talk || here.likes ) ) {
			return;
		}
		wrap = el( 'div', 'cs-view' );
		wrap.appendChild( el( 'span', 'cs-view-label', 'View' ) );
		wrap.appendChild( viewTab( 'Commons', CLASSIC,
			'This page exactly as MediaWiki drew it' ) );
		wrap.appendChild( viewTab( 'Social', SOCIAL,
			'Profiles, comment threads and likes' ) );
		anchor = document.querySelector( '#firstHeading, .mw-first-heading' );
		if ( anchor && anchor.parentNode ) {
			anchor.parentNode.insertBefore( wrap, anchor );
			return;
		}
		anchor = document.getElementById( 'mw-content-text' ) || document.body;
		anchor.insertBefore( wrap, anchor.firstChild );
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

	function toggleSettings() {
		if ( !settingsPanel ) {
			settingsPanel = buildSettings();
			return;
		}
		settingsPanel.style.display =
			settingsPanel.style.display === 'none' ? '' : 'none';
	}

	function addPortlets() {
		var feedLink, settingsLink;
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
			everythingOff( prefs ) || VIEW === CLASSIC ?
				'Social layer (off)' : 'Social layer',
			't-cs-settings', 'Choose which parts of the social layer are drawn' );
		if ( settingsLink ) {
			settingsLink.addEventListener( 'click', function ( ev ) {
				ev.preventDefault();
				toggleSettings();
			} );
		}
	}

	/* ---------------------------------------------------------------- CSS */

	// Colours come from the skin's own Codex variables where the skin defines
	// them, with a fallback for the skins that do not, so this follows the
	// reader into dark mode instead of painting a white card in the middle of
	// a dark page.
	var CSS = [
		'.cs-profile{margin:0 0 1.2em;border:1px solid var(--border-color-base,#c8ccd1);' +
			'border-radius:8px;overflow:hidden;background:var(--background-color-base,#fff)}',
		'.cs-cover{height:200px;background:#54595d center/cover no-repeat;position:relative}',
		'.cs-cover-empty{height:90px;background:linear-gradient(90deg,#36c,#663366)}',
		'.cs-cover-credit{position:absolute;right:8px;bottom:8px;color:#fff;' +
			'background:rgba(0,0,0,.55);padding:2px 8px;border-radius:10px;font-size:.78em}',
		'.cs-cover-credit:visited,.cs-cover-credit:hover{color:#fff}',
		'.cs-profile-bar{display:flex;flex-wrap:wrap;align-items:flex-end;' +
			'gap:12px;padding:0 16px 10px;margin-top:-34px}',
		'.cs-ident{display:flex;align-items:flex-end;gap:12px;flex:1 1 auto}',
		'.cs-ident .cs-avatar{border:3px solid var(--background-color-base,#fff)}',
		'.cs-name{margin:0 0 2px!important;border:0!important;padding:0!important;font-size:1.5em}',
		'.cs-groups{color:var(--color-subtle,#54595d);font-size:.85em;padding-bottom:4px}',
		'.cs-actions{display:flex;gap:6px;flex-wrap:wrap;padding-bottom:4px}',
		'.cs-avatar{display:inline-block;border-radius:50%;color:#fff;' +
			'text-align:center;font-weight:bold;flex:0 0 auto;overflow:hidden}',
		'.cs-btn{display:inline-block;padding:4px 12px;border-radius:14px;' +
			'border:1px solid var(--border-color-base,#a2a9b1);cursor:pointer;' +
			'background:var(--background-color-interactive-subtle,#f8f9fa);' +
			'color:var(--color-base,#202122);font-size:.85em;line-height:1.5;text-decoration:none}',
		'.cs-btn:hover{background:var(--background-color-interactive,#eaecf0);text-decoration:none}',
		'.cs-btn.cs-primary{background:#36c;border-color:#36c;color:#fff}',
		'.cs-btn.cs-primary.cs-on{background:var(--background-color-interactive,#eaecf0);' +
			'border-color:var(--border-color-base,#a2a9b1);color:var(--color-base,#202122)}',
		'.cs-btn.cs-liked{background:#36c;border-color:#36c;color:#fff;cursor:default}',
		'.cs-stats{display:flex;gap:8px;flex-wrap:wrap;padding:0 16px 12px}',
		'.cs-stat{flex:1 1 110px;text-align:center;padding:8px 4px;border-radius:6px;' +
			'background:var(--background-color-interactive-subtle,#f8f9fa)}',
		'.cs-stat strong{display:block;font-size:1.15em}',
		'.cs-stat span{font-size:.8em;color:var(--color-subtle,#54595d)}',
		'.cs-strip-wrap{padding:0 16px 14px}',
		'.cs-strip-head{font-size:.8em;color:var(--color-subtle,#54595d);padding-bottom:6px}',
		'.cs-strip{display:flex;gap:6px;overflow-x:auto;padding-bottom:4px}',
		'.cs-shot img{height:110px;width:auto;border-radius:4px;display:block}',
		'.cs-post{border:1px solid var(--border-color-base,#c8ccd1);border-radius:8px;' +
			'margin:0 0 1.1em;background:var(--background-color-base,#fff);overflow:hidden}',
		'.cs-post-head{padding:10px 14px 8px;border-bottom:1px solid ' +
			'var(--border-color-subtle,#eaecf0)}',
		'.cs-post-head h2,.cs-post-head h3,.cs-post-head .mw-heading{margin:0!important;' +
			'border:0!important;padding:0!important}',
		'.cs-post-meta{display:flex;align-items:center;gap:10px;margin-top:4px;' +
			'font-size:.82em;color:var(--color-subtle,#54595d)}',
		'.cs-subscribe{cursor:pointer;color:#36c}',
		'.cs-subscribe.cs-on{font-weight:bold}',
		'.cs-post-body{padding:10px 14px;border-bottom:1px solid ' +
			'var(--border-color-subtle,#eaecf0)}',
		'.cs-comments{padding:10px 14px 14px}',
		'.cs-comment{display:flex;gap:9px;margin:0 0 10px}',
		'.cs-replies{margin-left:43px}',
		'.cs-bubble{flex:1 1 auto;min-width:0;background:' +
			'var(--background-color-interactive-subtle,#f0f2f5);border-radius:14px;' +
			'padding:8px 13px}',
		'.cs-comment-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}',
		'.cs-author{font-weight:bold}',
		'.cs-when{font-size:.78em;color:var(--color-subtle,#54595d)}',
		'.cs-comment-body>*:first-child{margin-top:.2em}',
		'.cs-comment-body>*:last-child{margin-bottom:0}',
		'.cs-comment-body dl,.cs-comment-body ul{margin:.3em 0}',
		'.cs-comment-actions{display:flex;gap:10px;align-items:center;' +
			'margin-top:6px;font-size:.85em}',
		'.cs-feed{position:fixed;top:0;right:0;width:390px;max-width:100%;height:100%;' +
			'z-index:1000;display:flex;flex-direction:column;box-shadow:0 0 14px rgba(0,0,0,.25);' +
			'background:var(--background-color-base,#fff);' +
			'border-left:1px solid var(--border-color-base,#c8ccd1)}',
		'.cs-feed-head{display:flex;justify-content:space-between;align-items:center;' +
			'padding:10px 12px;border-bottom:1px solid var(--border-color-subtle,#eaecf0)}',
		'.cs-feed-tools{display:flex;gap:6px}',
		'.cs-feed-tools button{padding:3px 10px;border-radius:12px;cursor:pointer;' +
			'border:1px solid var(--border-color-base,#a2a9b1);' +
			'background:var(--background-color-interactive-subtle,#f8f9fa);' +
			'color:var(--color-base,#202122)}',
		'.cs-feed-following{padding:6px 12px;font-size:.78em;' +
			'color:var(--color-subtle,#54595d);' +
			'border-bottom:1px solid var(--border-color-subtle,#eaecf0)}',
		'.cs-feed-body{overflow-y:auto;padding:10px 12px;flex:1 1 auto}',
		'.cs-row{display:flex;gap:9px;margin:0 0 12px}',
		'.cs-row-line{margin-top:2px;font-size:.9em}',
		'.cs-row-summary{font-size:.82em;color:var(--color-subtle,#54595d);margin-top:3px;' +
			'overflow-wrap:anywhere}',
		'.cs-row-shot{display:block;margin-top:7px}',
		'.cs-row-shot img{max-width:100%;border-radius:8px;display:block}',
		'.cs-empty{color:var(--color-subtle,#54595d);font-size:.9em;padding:8px 2px}',
		'.cs-settings{position:fixed;right:14px;bottom:14px;width:320px;max-width:94vw;' +
			'z-index:1001;border-radius:8px;box-shadow:0 2px 14px rgba(0,0,0,.28);' +
			'background:var(--background-color-base,#fff);' +
			'border:1px solid var(--border-color-base,#c8ccd1)}',
		'.cs-settings-body{padding:10px 12px}',
		'.cs-settings-row{display:block;padding:3px 0;cursor:pointer}',
		'.cs-settings-note{font-size:.78em;color:var(--color-subtle,#54595d);' +
			'margin-top:8px}',
		'.cs-settings-foot{display:flex;flex-wrap:wrap;gap:6px;align-items:center;' +
			'padding:0 12px 12px}',
		'.cs-settings-foot .cs-settings-note{margin:0;flex:1 1 100%}',
		'.cs-view{display:flex;align-items:center;gap:6px;margin:0 0 6px;font-size:.85em}',
		'.cs-view-label{color:var(--color-subtle,#54595d)}',
		'.cs-view-tab{padding:1px 10px;border-radius:12px;line-height:1.6;' +
			'border:1px solid var(--border-color-base,#a2a9b1);cursor:pointer;' +
			'background:var(--background-color-interactive-subtle,#f8f9fa);' +
			'color:var(--color-base,#202122);font-size:1em}',
		'.cs-view-tab:hover{background:var(--background-color-interactive,#eaecf0)}',
		'.cs-view-tab.cs-view-on{background:#36c;border-color:#36c;color:#fff;cursor:default}',
		'@media (max-width:640px){.cs-feed{width:100%}.cs-replies{margin-left:18px}}'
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

	function run() {
		mw.util.addCSS( CSS );
		addPortlets();
		guard( 'view toggle', mountViewToggle );
		if ( WHAT.likes ) {
			guard( 'likes', function () {
				enhanceThanks( document.getElementById( 'mw-content-text' ) ||
					document.body );
			} );
		}
		if ( WHAT.profile ) {
			guard( 'profile', enhanceProfile );
		}
		if ( WHAT.talk ) {
			guard( 'talk', enhanceTalk );
		}
	}

	function startUi() {
		if ( uiStarted ) {
			return;
		}
		uiStarted = true;
		mw.loader.using( UI_MODULES ).then( function () {
			api = new mw.Api();
			console.info( '[commons-social] build ' + SCRIPT_VERSION + ', ready' );
			// DiscussionTools decorates the page after the content hook, and
			// its reply links and subscribe links are the two things this
			// borrows rather than reimplements, so the rendering waits for the
			// document to be complete rather than for the content alone.
			if ( document.readyState === 'complete' ) {
				run();
			} else {
				window.addEventListener( 'load', run );
			}
		} );
	}

	startUi();
}() );
// </nowiki>
