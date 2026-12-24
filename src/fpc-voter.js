// [[Category:User scripts by Wilfredor|fpc-voter]] <nowiki>
/*
 * FPC Voter, Wilfredor
 *
 * A voting + image-analysis assistant for Wikimedia Commons:
 *   - Commons:Featured picture candidates
 *   - Commons:Featured picture candidates/Log/* (per-day log pages)
 *
 * Adds quick-vote buttons (Support / Oppose / Neutral / Question / Info /
 * Comment / Request / Withdraw, plus Delist & replace / Keep on removal noms)
 * to each nomination, an optional rationale panel, and a collapsible
 * image-metrics panel per file. The script only ever WRITES to the
 * nomination subpage, and only on an explicit click, one edit at a time,
 * at human pace (no bulk/burst edits). Read/analysis calls are batched with
 * limited concurrency and lazy-loaded as nominations scroll into view.
 *
 * Architecture (single ResourceLoader-friendly IIFE, no build step):
 *   Util, small string/format helpers (pure)
 *   Wikitext, pure parsers/validators (date anchor, nominator, votes,
 *               5th-day rule, closure, alternatives). Unit-tested in Node.
 *   Metrics, imageinfo -> display model + flags + panel rendering.
 *   Api, batched, de-duplicated, cached MediaWiki reads.
 *   UI, toolbars, panels, refresh, lazy observer.
 *
 * The pure modules are exported via module.exports when run under Node so
 * fpc-voter.test.js can exercise them with fixtures; the browser bootstrap
 * runs only when `mw` is present.
 *
 * Install: add to your Special:MyPage/common.js as
 *   mw.loader.load('/w/index.php?title=User:Wilfredor/fpc-voter.js&action=raw&ctype=text/javascript');
 *
 * NOTE on deployment: literal {{ and ~~~~ in this source are rewritten to
 * {{ / ~... by upload_fpc_scripts.py before saving, so MediaWiki's
 * pre-save transform does not (a) sign the file with the uploader's sig or
 * (b) record the page as a template transcluder. Both evaluate back to the
 * intended characters at runtime. Keep using literal {{...}} and ~~~~ here.
 */
( function () {
    'use strict';

    // ----- constants ------------------------------------------------------
    var SCRIPT_LINK = '[[User:Wilfredor/fpc-voter.js|fpc-voter.js]]';
    // Which save of the script is running. upload_fpc_scripts.py writes
    // "v<n> <time>" here, n being the save's place in the page history and so
    // its entry in User:Wilfredor/fpc-voter/Changelog; the working copy says dev.
    var SCRIPT_VERSION = 'dev';
    var VOTING_DAYS = 9;            // COM:FPC voting period (verified current)
    var MIN_MEGAPIXELS = 2;         // COM:FPC#Resolution hard minimum (raster)
    var FRESH_VOTE_SECONDS = 60;    // speed-bump if voting < this after start
    var ELIGIBLE_DAYS = 10;         // COM:FPC voter eligibility
    var ELIGIBLE_EDITS = 100;       // COM:FPC voter eligibility
    // The voting rule as fpc-archiver.js applies it when it closes: the
    // hundred edits are counted outside user and talk pages, and an account
    // with a thousand edits registered a year ago is taken as eligible without
    // counting. fpc-archiver.test.js checks both files read it alike, so this
    // never offers a vote the closer will strike.
    var LONG_STANDING_EDITS = 1000;
    var LONG_STANDING_DAYS = 365;
    var QUALIFYING_NS_FALLBACK = [ 0, 4, 6, 8, 10, 12, 14, 100, 102, 104, 106, 460, 486, 828, 1198, 1728, 2600 ];
    var BATCH_LIMIT = 50;           // API titles= cap (non-bot)
    var MAX_CONCURRENT = 5;         // simultaneous read batches (throttle)

    var MONTHS = { January: 0, February: 1, March: 2, April: 3, May: 4, June: 5,
        July: 6, August: 7, September: 8, October: 9, November: 10, December: 11 };
    var MONTH_RE = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
    // A signed UTC timestamp; tolerates a stray duplicated year before (UTC).
    var TS_RE_SRC = '(\\d{1,2}):(\\d{2}),\\s+(\\d{1,2})\\s+(' + MONTH_RE + ')\\s+(\\d{4})(?:\\s+\\d{4})?\\s*\\(UTC\\)';

    // role: 'any' | 'nominator' | 'non-nominator'
    var PROMO_VOTES = [
        { key: 's',  label: 'Support',      tpl: '{{Support}}',      color: '#1a7f37', isVote: true,  role: 'any' },
        { key: 'ws', label: 'Weak support', short: 'Weak', tpl: '{{Weak support}}', color: '#4f9d6b', isVote: true,  role: 'any' },
        { key: 'o',  label: 'Oppose',       tpl: '{{Oppose}}',       color: '#b91c1c', isVote: true,  role: 'non-nominator' },
        { key: 'wo', label: 'Weak oppose',  short: 'Weak', tpl: '{{Weak oppose}}',  color: '#cf6b5a', isVote: true,  role: 'non-nominator' },
        { key: 'n',  label: 'Neutral',      tpl: '{{Neutral}}',      color: '#6b7280', isVote: true,  role: 'non-nominator' },
        { key: 'q', label: 'Question', tpl: '{{Question}}', color: '#9333ea', isVote: false, role: 'any' },
        { key: 'i', label: 'Info',     tpl: '{{Info}}',     color: '#0369a1', isVote: false, role: 'nominator' },
        { key: 'c', label: 'Comment',  tpl: '{{Comment}}',  color: '#0891b2', isVote: false, role: 'any' },
        { key: 'r', label: 'Request',  tpl: '{{Request}}',  color: '#0f766e', isVote: false, role: 'any' },
        { key: 'w', label: 'Withdraw', tpl: '{{Withdraw}}', color: '#92400e', isVote: false, role: 'nominator' }
    ];
    // Removal / delist nominations use a different vote vocabulary. A
    // delisting is voted with {{Delist}} and {{Keep}}, the only votes FPCBot
    // and fpc-archiver.js count there. {{Delistandreplace}} belongs to a
    // delist-and-replace nomination: it is not counted as a delist vote, and
    // one of them makes FPCBot leave the whole nomination to a person. This
    // list offered it, and not {{Delist}}, on every delisting until
    // 7 November 2026; voteSetFor() now offers it only where it applies.
    var DELIST_VOTES = [
        { key: 'dr', label: 'Delist and replace', tpl: '{{Delistandreplace}}', color: '#9a3412', isVote: true,  role: 'any', replaceOnly: true },
        { key: 'd', label: 'Delist',   tpl: '{{Delist}}',   color: '#b91c1c', isVote: true,  role: 'any' },
        { key: 'k', label: 'Keep',     tpl: '{{Keep}}',     color: '#1a7f37', isVote: true,  role: 'any' },
        { key: 'q', label: 'Question', tpl: '{{Question}}', color: '#9333ea', isVote: false, role: 'any' },
        { key: 'i', label: 'Info',     tpl: '{{Info}}',     color: '#0369a1', isVote: false, role: 'nominator' },
        { key: 'c', label: 'Comment',  tpl: '{{Comment}}',  color: '#0891b2', isVote: false, role: 'any' },
        { key: 'w', label: 'Withdraw', tpl: '{{Withdraw}}', color: '#92400e', isVote: false, role: 'nominator' }
    ];
    // Quick critique tags (from Commons "Polling templates") offered in the More
    // dropdown, inserted into a Comment so the reviewer can add their note.
    var CRITIQUE_TAGS = [
        { tpl: '{{OE}}', label: 'Overexposed' },
        { tpl: '{{UE}}', label: 'Underexposed' },
        { tpl: '{{CA}}', label: 'Chromatic aberration' },
        { tpl: '{{OOF}}', label: 'Out of focus' },
        { tpl: '{{Dust}}', label: 'Dust spots' },
        { tpl: '{{Bad crop}}', label: 'Bad crop' },
        { tpl: '{{Overprocessed}}', label: 'Overprocessed' },
        { tpl: '{{Oversaturated}}', label: 'Oversaturated' },
        { tpl: '{{White balance}}', label: 'White balance' }
    ];

    /* ===================================================================== *
     *  Eligibility, who may vote (COM:FPC/rules, General rules 4)
     * ===================================================================== */
    // "Only registered contributors whose Commons accounts have at least 10
    // days and 100 constructive, stable edits on Commons (excluding user and
    // talk pages) can vote. Exception: registered users can always vote in
    // their own nominations." This used to read the account's whole edit
    // count, user and talk pages included, so it could offer a vote that
    // fpc-archiver.js, counting the edits the rule counts, then struck.
    var Eligibility = {
        /**
         * The namespaces whose edits count toward the hundred: neither User
         * nor any talk namespace, User talk among them.
         * @param {Object|null} formatted wgFormattedNamespaces, id -> name
         * @returns {number[]}
         */
        qualifyingNamespaces: function ( formatted ) {
            var ids = Object.keys( formatted || {} ).map( Number ).filter( function ( n ) {
                return !isNaN( n ) && n >= 0 && n % 2 === 0 && n !== 2;
            } );
            return ( ids.length ? ids : QUALIFYING_NS_FALLBACK.slice() ).sort( function ( a, b ) { return a - b; } );
        },

        /**
         * When the account met the rule: ten days after registration and at
         * its hundredth live edit in those namespaces, whichever came later.
         * @param {number|null} registered ms, null for accounts older than
         *  registration dates
         * @param {number[]} times Qualifying edits in ms, oldest first
         * @returns {number|null} null while it has fewer than a hundred
         */
        eligibleSince: function ( registered, times ) {
            if ( !times || times.length < ELIGIBLE_EDITS ) return null;
            var hundredth = times[ ELIGIBLE_EDITS - 1 ];
            return typeof registered === 'number' ?
                Math.max( hundredth, registered + ELIGIBLE_DAYS * 86400000 ) : hundredth;
        },

        /** A thousand edits and registered a year before `at`: no need to count. */
        isLongStanding: function ( editcount, registered, at ) {
            if ( !( editcount >= LONG_STANDING_EDITS ) ) return false;
            if ( typeof registered !== 'number' ) return true;
            return at - registered >= LONG_STANDING_DAYS * 86400000;
        },

        /**
         * The person about to vote, at `now`.
         * @param {Object} info {registration, editcount, eligibleSince, qualifying}
         * @param {number} now ms
         * @returns {Object} {eligible, ageDays, editcount, qualifying}
         */
        decide: function ( info, now ) {
            var reg = typeof info.registration === 'number' ? info.registration : null;
            var eligible = Eligibility.isLongStanding( info.editcount, reg, now ) ||
                ( typeof info.eligibleSince === 'number' && now >= info.eligibleSince );
            return {
                eligible: eligible,
                ageDays: reg === null ? null : ( now - reg ) / 86400000,
                editcount: info.editcount || 0,
                qualifying: typeof info.qualifying === 'number' ? info.qualifying : null
            };
        }
    };

    /* ===================================================================== *
     *  Util, pure helpers
     * ===================================================================== */
    var Util = {
        /** Loose normalise for human comparison (case/space-insensitive). */
        norm: function ( s ) { return ( s || '' ).replace( /[_\s]+/g, ' ' ).trim().toLowerCase(); },

        /**
         * MediaWiki username equality: first letter case-insensitive, the rest
         * case-sensitive, underscores == spaces. Avoids folding two distinct
         * accounts (JoeBloggs vs Joebloggs) together.
         * @returns {boolean}
         */
        userEquals: function ( a, b ) {
            a = ( a || '' ).replace( /_/g, ' ' ).trim();
            b = ( b || '' ).replace( /_/g, ' ' ).trim();
            if ( !a || !b ) return false;
            if ( a.charAt( 0 ).toUpperCase() !== b.charAt( 0 ).toUpperCase() ) return false;
            return a.slice( 1 ) === b.slice( 1 );
        },

        /** Strip HTML tags and decode a few common entities to plain text. */
        htmlToText: function ( html ) {
            if ( html == null ) return '';
            var s = String( html ).replace( /<[^>]*>/g, ' ' );
            s = s.replace( /&nbsp;/g, ' ' ).replace( /&amp;/g, '&' )
                .replace( /&lt;/g, '<' ).replace( /&gt;/g, '>' )
                .replace( /&quot;/g, '"' ).replace( /&#0?39;|&apos;/g, "'" )
                .replace( /&#(\d+);/g, function ( _, n ) { return String.fromCharCode( +n ); } );
            return s.replace( /\s+/g, ' ' ).trim();
        },

        /** Escape text for safe insertion as HTML. */
        escapeHtml: function ( s ) {
            return String( s == null ? '' : s ).replace( /[&<>"']/g, function ( c ) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ c ];
            } );
        },

        /**
         * Parse an EXIF rational ("25/1", "1050/10") or number to a Number.
         * @returns {?number}
         */
        rational: function ( v ) {
            if ( v == null ) return null;
            if ( typeof v === 'number' ) return v;
            var m = String( v ).match( /^\s*(-?\d+)\s*\/\s*(-?\d+)\s*$/ );
            if ( m ) { var d = +m[ 2 ]; return d ? ( +m[ 1 ] / d ) : null; }
            var n = parseFloat( v );
            return isNaN( n ) ? null : n;
        },

        /** Human-readable byte size. */
        bytes: function ( n ) {
            if ( !n && n !== 0 ) return '?';
            if ( n < 1024 ) return n + ' B';
            if ( n < 1048576 ) return ( n / 1024 ).toFixed( 0 ) + ' KB';
            return ( n / 1048576 ).toFixed( 1 ) + ' MB';
        },

        /** Greatest common divisor (for aspect-ratio reduction). */
        gcd: function ( a, b ) { a = Math.abs( a ); b = Math.abs( b ); while ( b ) { var t = b; b = a % b; a = t; } return a; }
    };

    /* ===================================================================== *
     *  Wikitext, pure parsers / validators (unit-tested)
     * ===================================================================== */
    var Wikitext = {
        /**
         * Authoritative voting-period END from {{FPVotingPeriodFlag|<unixts>}}.
         * This is the drift-proof anchor; signatures are only a fallback.
         * @returns {?Date}
         */
        votingEndDate: function ( wt ) {
            var m = ( wt || '' ).match( /\{\{\s*FPVotingPeriodFlag\s*\|\s*(\d{6,})\s*\}\}/i );
            return m ? new Date( parseInt( m[ 1 ], 10 ) * 1000 ) : null;
        },

        /**
         * Fallback nomination start = the nominator's signature, i.e. the
         * FIRST signed UTC timestamp in the body (the "nominated by … (UTC)"
         * line, the same anchor detectNominator keys off). Only used when
         * {{FPVotingPeriodFlag}} is absent. Must NOT use the global-oldest sig:
         * a stray earlier timestamp (a quoted prior discussion, a pasted dated
         * comment, a re-nomination's copied closing remark) would inflate
         * ageDays and falsely mark an open nom "expired", hiding all vote
         * buttons (the same bug fixed in fpc-archiver per project memory).
         * @returns {?Date}
         */
        nominationStartDate: function ( wt ) {
            var m = ( wt || '' ).match( new RegExp( TS_RE_SRC ) );
            if ( !m ) return null;
            return new Date( Date.UTC( +m[ 5 ], MONTHS[ m[ 4 ] ], +m[ 3 ], +m[ 1 ], +m[ 2 ] ) );
        },

        /**
         * Voting start (for age/freshness): prefer flag end - 9d, else oldest
         * signature. Both are UTC.
         * @returns {?Date}
         */
        startDate: function ( wt ) {
            var end = Wikitext.votingEndDate( wt );
            if ( end ) return new Date( end.getTime() - VOTING_DAYS * 86400000 );
            return Wikitext.nominationStartDate( wt );
        },

        /**
         * Nominator = signer immediately before the FIRST UTC timestamp.
         * Handles "created by [[User:A]] - nominated by --[[User:B]] (UTC)".
         * @returns {string}
         */
        detectNominator: function ( wt ) {
            wt = wt || '';
            var tsMatch = wt.match( new RegExp( TS_RE_SRC ) );
            if ( !tsMatch ) {
                var fb = wt.match( /\[\[\s*:?\s*User(?:[ _]talk)?\s*:\s*([^\]|#/]+)/i );
                return fb ? fb[ 1 ].trim().replace( /_/g, ' ' ) : '';
            }
            var pre = wt.slice( Math.max( 0, tsMatch.index - 300 ), tsMatch.index );
            return Wikitext._lastSigner( pre ) || '';
        },

        /**
         * Last signer candidate in a text segment. The [[User:…]] /
         * [[User talk:…]] / {{u|…}} closest to the end, EXCLUDING "per
         * [[User:…]]" / "see [[User:…]]" mentions. Returns the username or null.
         * @returns {?string}
         */
        _lastSigner: function ( seg ) {
            var candidates = [];
            // [[User:X]] / [[User talk:X]] / [[Special:Contributions/X]]
            var linkRe = /\[\[\s*:?\s*(?:User(?:[ _]talk)?|Special[ _]?:?[ _]?Contributions)\s*[:/]\s*(?:\{\{\s*(?:PAGENAME|ucfirst|lc|uc)\s*:\s*)?([^|\]\n#/]+?)\s*(?:[#/][^|\]\n]*)?(?:\||\]\])/gi;
            var m;
            while ( ( m = linkRe.exec( seg ) ) !== null ) {
                candidates.push( { name: m[ 1 ].trim(), idx: m.index, pre: seg.slice( Math.max( 0, m.index - 6 ), m.index ) } );
            }
            // Signature templates {{u|X}} {{ping|X}} {{noping|X}} {{reply to|X}}
            var tplRe = /\{\{\s*(?:u|ping|noping|reply[ _]to|user)\s*\|\s*([^|}\n]+?)\s*[|}]/gi;
            while ( ( m = tplRe.exec( seg ) ) !== null ) {
                candidates.push( { name: m[ 1 ].trim(), idx: m.index, pre: seg.slice( Math.max( 0, m.index - 6 ), m.index ) } );
            }
            // Drop "per …"/"see …" attributions; keep real sigs.
            candidates = candidates.filter( function ( c ) { return !/\b(?:per|see|cf|via)\s*$/i.test( c.pre ); } );
            if ( !candidates.length ) return null;
            candidates.sort( function ( a, b ) { return a.idx - b.idx; } );
            var name = candidates[ candidates.length - 1 ].name.replace( /_/g, ' ' ).trim();
            return name || null;
        },

        /**
         * Detect images for a nomination. Returns the lead-region [[File:]]
         * links AND <gallery> "File:…|caption" lines (Set noms). Body links
         * after the first vote/comment bullet are excluded so comparison
         * images in rationales don't masquerade as candidates.
         * @returns {string[]} normalised "File:Name" titles
         */
        detectImages: function ( wt ) {
            wt = wt || '';
            // Cut the lead region at the first list line that holds a template
            // (i.e. the first {{Info}}/{{Support}}/comment bullet).
            var lines = wt.split( /\n/ );
            var cut = lines.length;
            for ( var i = 0; i < lines.length; i++ ) {
                if ( /^[*#:].*\{\{/.test( lines[ i ] ) ) { cut = i; break; }
            }
            var lead = lines.slice( 0, cut ).join( '\n' );
            var seen = {}, files = [];
            function add( name ) {
                name = name.split( '|' )[ 0 ].trim().replace( /_/g, ' ' ).replace( /^Image:/i, 'File:' );
                if ( !/^File:/i.test( name ) ) name = 'File:' + name;
                name = name.replace( /^File:\s*/i, 'File:' );
                var key = name.toLowerCase();
                if ( seen[ key ] ) return;
                seen[ key ] = true; files.push( name );
            }
            // Bracketed [[File:…]] in the lead, skipping thumbs and tiny px.
            ( lead.match( /\[\[\s*(?:File|Image):[^\]]+\]\]/gi ) || [] ).forEach( function ( link ) {
                var inner = link.slice( 2, -2 );
                if ( /\|\s*thumb\s*[|\]]/i.test( inner ) ) return;
                var px = inner.match( /\|\s*(\d+)(?:x\d+)?\s*px\b/i );
                if ( px && parseInt( px[ 1 ], 10 ) < 100 ) return;
                add( inner );
            } );
            // <gallery> bare "File:Name|caption" lines (Set noms). Scan whole
            // wikitext; FPCBot comment lines start with <!-- not File:.
            var gal = wt.match( /<gallery[^>]*>([\s\S]*?)<\/gallery>/i );
            if ( gal ) {
                gal[ 1 ].split( /\n/ ).forEach( function ( line ) {
                    var gm = line.match( /^\s*(File|Image):([^|\n]+)/i );
                    if ( gm ) add( gm[ 1 ] + ':' + gm[ 2 ] );
                } );
            }
            return files;
        },

        /** True if a <gallery> block is present (Set nomination). */
        hasGallery: function ( wt ) { return /<gallery[^>]*>/i.test( wt || '' ); },

        /**
         * Decide whether this nomination genuinely offers alternatives (per-alt
         * voting). Requires an explicit declaration AND >1 lead image, and is
         * never true for removal or Set noms.
         * @returns {boolean}
         */
        isAltNomination: function ( wt, nomPage, images ) {
            if ( /\/removal\//i.test( nomPage || '' ) ) return false;
            if ( Wikitext.hasGallery( wt ) ) return false;
            images = images || Wikitext.detectImages( wt );
            if ( images.length <= 1 ) return false;
            var declared = /={3,}\s*Alternative|\{\{\s*Alt(?:ernative)?\b|\balt(?:ernative)?\s*\d*\b/i.test( wt || '' );
            return declared;
        },

        /** Map a template name (lower-cased) to a vote label, or null. */
        voteLabel: function ( tpl ) {
            tpl = String( tpl || '' ).toLowerCase().replace( /\s+/g, ' ' ).trim();
            if ( /^(?:s|sup|support|vote support)$/.test( tpl ) ||
                 /^(?:very\s+)?(?:weak|strong)\s+(?:s|support)$/.test( tpl ) ) return 'Support';
            if ( /^(?:o|opp|oppose|vote oppose)$/.test( tpl ) ||
                 /^(?:very\s+)?(?:weak|strong)\s+(?:o|oppose)$/.test( tpl ) ) return 'Oppose';
            if ( /^(?:n|neutral)$/.test( tpl ) ||
                 /^(?:very\s+)?(?:weak|strong)\s+(?:n|neutral)$/.test( tpl ) ) return 'Neutral';
            if ( /^(?:keep)$/.test( tpl ) ) return 'Keep';
            if ( /^(?:delist|delist and replace|delistandreplace|d&r|dr)$/.test( tpl ) ) return 'Delist';
            return null;
        },

        /**
         * Extract the brace-balanced template starting at or after `from` on a
         * single line. @returns {?{raw:string,end:number}}
         */
        _balancedTemplate: function ( line, from ) {
            var start = line.indexOf( '{{', from );
            if ( start < 0 ) return null;
            var depth = 0, pos = start;
            while ( pos < line.length - 1 ) {
                if ( line.charAt( pos ) === '{' && line.charAt( pos + 1 ) === '{' ) { depth++; pos += 2; continue; }
                if ( line.charAt( pos ) === '}' && line.charAt( pos + 1 ) === '}' ) { depth--; pos += 2; if ( !depth ) break; continue; }
                pos++;
            }
            if ( depth !== 0 ) return null;
            return { raw: line.slice( start, pos ), end: pos };
        },

        /** First positional parameter of a balanced template, depth/`=`-aware. */
        _firstPositionalParam: function ( raw ) {
            // strip outer {{ }}
            var inner = raw.replace( /^\{\{/, '' ).replace( /\}\}$/, '' );
            var parts = [], depth = 0, buf = '';
            for ( var i = 0; i < inner.length; i++ ) {
                var c = inner.charAt( i ), c2 = inner.charAt( i + 1 );
                if ( c === '{' && c2 === '{' ) { depth++; buf += '{{'; i++; continue; }
                if ( c === '}' && c2 === '}' ) { depth--; buf += '}}'; i++; continue; }
                if ( c === '|' && depth === 0 ) { parts.push( buf ); buf = ''; continue; }
                buf += c;
            }
            parts.push( buf );
            for ( var p = 1; p < parts.length; p++ ) {
                if ( parts[ p ].indexOf( '=' ) === -1 ) return parts[ p ].trim();
            }
            return '';
        },

        /**
         * True if the template at `idx` on `line` sits inside an open
         * <s>/<del>/<strike>. Tolerates attributes/whitespace on the tags
         * (e.g. `<s style="color:#888">`), a literal "<s>"-only check would
         * miss a styled strike and either drop a struck vote or, worse, fail to
         * recognise a still-LIVE styled vote (a double-vote hazard).
         */
        _isStruckAt: function ( line, idx ) {
            var seg = line.slice( 0, idx );
            var lastOpen = -1, lastClose = -1, m;
            var openRe = /<\s*(?:s|del|strike)(?:\s[^>]*)?>/gi;
            var closeRe = /<\s*\/\s*(?:s|del|strike)\s*>/gi;
            while ( ( m = openRe.exec( seg ) ) !== null ) lastOpen = m.index;
            while ( ( m = closeRe.exec( seg ) ) !== null ) lastClose = m.index;
            return lastOpen > lastClose;
        },

        /**
         * Every Support/Oppose/Neutral/Keep/Delist vote attributable to `name`.
         * Attribution = the signer (last non-"per" [[User:…]]/{{u|…}} before the
         * line's last UTC timestamp). Continuation window breaks on ANY new
         * list/indent item (incl. ':'-replies) so a replier never steals a vote.
         * @returns {Array<{label,alt,informal,struck,line,rawTemplate}>}
         */
        findUserVotes: function ( wt, name ) {
            var lines = ( wt || '' ).split( /\n/ );
            var out = [];
            for ( var i = 0; i < lines.length; i++ ) {
                var s = lines[ i ];
                var t = s.trim();
                // Any list/indent line carrying a template (markup-prefix tolerant).
                if ( !/^[*#:]+/.test( t ) || s.indexOf( '{{' ) < 0 ) continue;
                var topLevel = /^[*#]+/.test( t );

                // Attribution anchor for THIS line. Prefer the line's OWN first
                // signed timestamp and take the signer before it, so a second
                // signer later on the same physical line cannot steal the vote.
                // Only when the line carries no timestamp of its own do we
                // extend through genuine soft-wrap continuation lines, bounded
                // by the next list/indent item, a heading, OR a blank line (a
                // real soft-wrap never spans a blank line).
                var tsM = new RegExp( TS_RE_SRC ).exec( s );
                var sigSeg;
                if ( tsM ) {
                    sigSeg = s.slice( 0, tsM.index );
                } else {
                    var win = s;
                    for ( var j = i + 1; j < lines.length; j++ ) {
                        if ( !lines[ j ].trim() ) break;
                        if ( /^[*#:]+/.test( lines[ j ].trim() ) ) break;
                        if ( /^={2,}/.test( lines[ j ] ) ) break;
                        win += '\n' + lines[ j ];
                    }
                    var wm = new RegExp( TS_RE_SRC ).exec( win );
                    if ( !wm ) continue;
                    sigSeg = win.slice( 0, wm.index );
                }
                var signer = Wikitext._lastSigner( sigSeg );
                if ( !signer || !Util.userEquals( signer, name ) ) continue;

                // Emit one entry per vote-bearing template on the line, each with
                // its OWN struck flag, so a live {{Support}} that follows a
                // struck {{Oppose}} (changed mind on one line), or a vote after a
                // leading {{Comment}}, is still seen (and strikeable / counted as
                // already-voted, preventing a double vote).
                var scanFrom = 0, start;
                while ( ( start = s.indexOf( '{{', scanFrom ) ) >= 0 ) {
                    var bal = Wikitext._balancedTemplate( s, scanFrom );
                    if ( !bal ) break;
                    scanFrom = bal.end;
                    var nm = bal.raw.match( /^\{\{\s*([A-Za-z][A-Za-z _&-]*?)\s*[|}]/ );
                    if ( !nm ) continue;
                    var label = Wikitext.voteLabel( nm[ 1 ] );
                    if ( !label ) continue;
                    out.push( {
                        label: label,
                        alt: Wikitext.normalizeAlt( Wikitext._firstPositionalParam( bal.raw ) ),
                        informal: !topLevel,
                        struck: Wikitext._isStruckAt( s, start ),
                        line: i,
                        // Offset of THIS occurrence. Without it strikeUserVotes
                        // had to indexOf() the template text, which finds the
                        // first copy on the line, so a line carrying the same
                        // vote template twice left the second one live.
                        start: start,
                        lineRaw: s,
                        rawTemplate: bal.raw
                    } );
                }
            }
            return out;
        },

        /**
         * Wrap each of `name`'s LIVE (non-struck) vote templates in <s>…</s>
         * with a strike note. Defensively re-verifies the signer of each line
         * belongs to `name` before touching it. Idempotent. @returns {string}
         */
        strikeUserVotes: function ( wt, name, reason, onlyLine ) {
            // `onlyLine`, when given, picks the votes to strike by their line:
            // the ones on one version of a nomination with alternatives.
            var votes = Wikitext.findUserVotes( wt, name ).filter( function ( v ) {
                return !onlyLine || onlyLine( v.line );
            } );
            if ( !votes.length ) return wt;
            var lines = ( wt || '' ).split( /\n/ );
            // Splice by recorded offset, RIGHT TO LEFT within each line, so an
            // earlier vote's offset is still valid after a later one has been
            // wrapped. The old code searched for the template text from the
            // start of the already-modified line. With two identical votes on
            // one line it re-found the first (now struck) copy, bailed out, and
            // silently left the second one live while reporting success.
            var live = votes.filter( function ( v ) { return !v.struck; } );
            live.sort( function ( a, b ) {
                return a.line === b.line ? b.start - a.start : b.line - a.line;
            } );
            var noted = {};
            live.forEach( function ( v ) {
                var s = lines[ v.line ];
                if ( typeof s !== 'string' ) return;
                // Verify the recorded offset still holds the expected text; if
                // the line moved under us, do nothing rather than corrupt it.
                if ( s.substr( v.start, v.rawTemplate.length ) !== v.rawTemplate ) return;
                if ( Wikitext._isStruckAt( s, v.start ) ) return;
                lines[ v.line ] = s.slice( 0, v.start ) + '<s>' + v.rawTemplate + '</s>' +
                    s.slice( v.start + v.rawTemplate.length );
                noted[ v.line ] = true;
            } );
            // One rationale per line, appended after every strike on it is done.
            Object.keys( noted ).forEach( function ( ln ) {
                lines[ ln ] += ' <small>Striking my vote' + ( reason ? ': ' + reason : '' ) + ' --~~~~</small>';
            } );
            return lines.join( '\n' );
        },

        /**
         * Normalise an alt slot. Only an actual alternative designator counts:
         * "2"/"alt 2"/"Alternative 2" -> "alt 2", "alt A" -> "alt a". Free text
         * (e.g. a "per {{u|X}}" rationale passed as the first positional param)
         * returns '' so it is treated as a generic vote for duplicate detection,
         * not a phantom alt slot.
         */
        normalizeAlt: function ( raw ) {
            if ( !raw ) return '';
            var t = String( raw ).trim();
            if ( !t ) return '';
            var m = t.match( /^(?:alt(?:ernative)?\s*)?(\d+)$/i );
            if ( m ) return 'alt ' + m[ 1 ];
            var l = t.match( /^alt(?:ernative)?\s*([a-z])$/i );
            if ( l ) return 'alt ' + l[ 1 ].toLowerCase();
            return '';
        },

        /**
         * The votes that count, as fpc-archiver.js counts them at the close
         * (see Count): one per person, the last one, replies included, late and
         * unsigned votes left out. A delisting is counted with its own votes,
         * Delist and Keep. @returns {{support,oppose,neutral,keep,delist}}
         */
        tallyVotes: function ( wt, delist ) {
            var t = Count.tally( wt, Wikitext.votingStart( wt ), !!delist );
            return delist ?
                { support: 0, oppose: 0, neutral: t.neutral, keep: t.oppose, delist: t.support } :
                { support: t.support, oppose: t.oppose, neutral: t.neutral, keep: 0, delist: 0 };
        },

        /** When voting began: nine days before the end the page gives, else the nomination's signature. */
        votingStart: function ( wt ) {
            var end = Wikitext.votingEndDate( wt );
            return end ? new Date( end.getTime() - VOTING_DAYS * 86400000 ) : Wikitext.nominationStartDate( wt );
        },

        /** The label this file uses for a kind Count reads. */
        countLabel: function ( kind, delist ) {
            if ( kind === 'support' ) return delist ? 'Delist' : 'Support';
            if ( kind === 'oppose' ) return delist ? 'Keep' : 'Oppose';
            return kind === 'neutral' ? 'Neutral' : null;
        },

        /**
         * Per-vote timeline: [{ kind, t }] of the votes that count (see
         * tallyVotes), kind being Support/Oppose/Neutral, or Delist/Keep on a
         * delisting, and t the time of the voter's signature.
         */
        voteTimeline: function ( wt, delist ) {
            return Count.counted( wt, Wikitext.votingStart( wt ), !!delist ).filter( function ( r ) {
                return typeof r.sigTime === 'number';
            } ).map( function ( r ) {
                return { kind: Wikitext.countLabel( r.kind, delist ), t: r.sigTime };
            } );
        },

        /**
         * Characterise the VOTE PATTERN of a nomination (snowball / contested /
         * quiet), a "look here" signal, never an accusation. Returns
         * { s, o, n, total, spanH, supSpanFromStartH, supBeforeOpp, label, tone, delist }
         * or null when there are no votes. On a delisting `s` counts the
         * delist votes, the side that passes, and `o` the keep votes: sided the
         * other way, six delist votes and no keep read as "contested (0S/6O)".
         */
        votePattern: function ( wt, startDate, delist ) {
            var tl = Wikitext.voteTimeline( wt, delist );
            if ( !tl.length ) return null;
            var pro = delist ? 'Delist' : 'Support', con = delist ? 'Keep' : 'Oppose';
            var sup = tl.filter( function ( v ) { return v.kind === pro; } );
            var opp = tl.filter( function ( v ) { return v.kind === con; } );
            var neu = tl.filter( function ( v ) { return v.kind === 'Neutral'; } );
            var s = sup.length, o = opp.length, n = neu.length, total = s + o + n;
            var times = tl.map( function ( v ) { return v.t; } ).sort( function ( a, b ) { return a - b; } );
            var spanH = ( times[ times.length - 1 ] - times[ 0 ] ) / 3600000;
            var startMs = startDate ? startDate.getTime() : times[ 0 ];
            var supTimes = sup.map( function ( v ) { return v.t; } ).sort( function ( a, b ) { return a - b; } );
            var supSpanFromStartH = supTimes.length ? ( supTimes[ supTimes.length - 1 ] - startMs ) / 3600000 : null;
            var firstOpp = o ? Math.min.apply( null, opp.map( function ( v ) { return v.t; } ) ) : null;
            var supBeforeOpp = firstOpp ? sup.filter( function ( v ) { return v.t <= firstOpp; } ).length : s;
            var label, tone;
            if ( total < 3 ) { label = 'low engagement'; tone = 'quiet'; }
            else if ( o === 0 && s >= 5 && supSpanFromStartH !== null && supSpanFromStartH <= 48 ) { label = 'rapid unanimous'; tone = 'snowball'; }
            else if ( o === 0 && s >= 5 ) { label = 'unanimous'; tone = 'snowball'; }
            else if ( o > 0 ) { label = 'contested'; tone = 'contested'; }
            else { label = 'building'; tone = 'quiet'; }
            return { s: s, o: o, n: n, total: total, spanH: spanH, supSpanFromStartH: supSpanFromStartH, supBeforeOpp: supBeforeOpp, label: label, tone: tone, delist: !!delist };
        },

        /**
         * 5th-day speedy-close check. Applies only to single-image PROMOTION
         * noms from day 5; never to Sets, alternative noms, or removals.
         * @returns {?('hopeless'|'clear-winner')}
         */
        checkFifthDayRule: function ( wt, ageDays, opts ) {
            opts = opts || {};
            if ( ageDays === null || ageDays === undefined || ageDays < 5 ) return null;
            if ( /\/removal\//i.test( opts.nomPage || '' ) ) return null;       // delist noms excluded
            if ( opts.isAltNom ) return null;                                   // Alternative-image exception
            var images = opts.images || Wikitext.detectImages( wt );
            if ( Wikitext.hasGallery( wt ) || images.length > 1 ) return null;  // sets / multi-image
            var c = Wikitext.tallyVotes( wt );
            if ( c.support <= 1 ) return 'hopeless';        // "fewer than two support votes"
            if ( c.support >= 10 && c.oppose === 0 ) return 'clear-winner';
            return null;
        },

        /** Closed by FPCBot results template or a closure heading. */
        isClosed: function ( wt ) {
            wt = wt || '';
            if ( /\{\{\s*FPC-(?:delist-)?results-(?:un)?reviewed\b/i.test( wt ) ) return true;
            if ( /^={2,}\s*.*?,\s*(?:not\s+)?(?:featured|delisted)\s*={2,}/im.test( wt ) ) return true;
            return false;
        },

        /**
         * Withdrawn / FPX / FPD detection, line-gated, struck-aware. {{Withdraw}}
         * only counts when signed by the nominator; {{FPX}}/{{FPD}} from any
         * reviewer. @returns {?('withdrawn'|'FPXed'|'FPDed')}
         */
        detectCancellation: function ( wt, nominator ) {
            var lines = ( wt || '' ).split( /\n/ );
            for ( var i = 0; i < lines.length; i++ ) {
                var line = lines[ i ];
                var m = line.match( /^[*#]+\s*(?:'{2,5}\s*)?(\{\{\s*(Withdraw|withdrawn|Nomination withdrawn|FPX|FPD)\b)/i );
                if ( !m ) continue;
                var idx = line.indexOf( '{{', line.indexOf( m[ 2 ] ) - 4 );
                if ( idx >= 0 && Wikitext._isStruckAt( line, idx ) ) continue;
                var tok = m[ 2 ].toLowerCase();
                if ( /^(?:withdraw|withdrawn|nomination withdrawn)/.test( tok ) ) {
                    // Only the nominator may withdraw.
                    if ( nominator ) {
                        var win = line;
                        for ( var j = i + 1; j < lines.length && !/^[*#:]+/.test( lines[ j ].trim() ); j++ ) win += '\n' + lines[ j ];
                        var signer = Wikitext._lastSigner( win );
                        if ( signer && !Util.userEquals( signer, nominator ) ) continue;
                    }
                    return 'withdrawn';
                }
                if ( tok === 'fpx' ) return 'FPXed';
                if ( tok === 'fpd' ) return 'FPDed';
            }
            return null;
        }
    };

    /* ===================================================================== *
     *  Count, the votes of a nomination as fpc-archiver.js counts them
     * ===================================================================== */
    // The voter showed one count and the closer wrote another. Its own tally
    // read only the top-level lines, so a vote cast in a reply did not count,
    // and it added a vote twice when somebody voted twice; the vote report had
    // a third reading, and took the first user link on a line for the voter,
    // so "per [[User:X]]" was X's vote. Both decide things a voter sees: the
    // rules of the fifth day hide the vote buttons, and the report says how
    // many supports are missing.
    //
    // The functions below are copied from fpc-archiver.js without a change,
    // and fpc-archiver.test.js runs both files over real nominations and
    // fails if they ever count differently. Fix a reading in both files.
    var Count = ( function () {
        // The vote templates FPCBot counts, as fpc.py lists them in
        // SUPPORT_TEMPLATES, OPPOSE_TEMPLATES, NEUTRAL_TEMPLATES, DELIST_TEMPLATES
        // and KEEP_TEMPLATES (Zitrax/FPCBot, 7 November 2026). A name counts as it
        // is written there: either case for the first letter, a space or an
        // underscore between words, nothing else. Reading the bot's own list is
        // what keeps the two counts from parting over a template. This file had a
        // list of its own, with {{ws}} and {{wo}} for weak votes, which on Commons
        // are WikispeciesCompact and the Wolof description, and {{Strong s}},
        // {{Strong o}}, {{Weak n}}, {{Weak neutral}} and {{Vote oppose}}, which do
        // not exist; FPCBot counted none of them.
        var VOTE_NAME_RE = {
            support: /^(?:[Ss]upport|[Ss]upp?|[Ss]|[Vv]ote[ _]support|[Ss]trong[ _]support|[Ss]Support|[Ww]eak[ _]support|[Ww]eak[ _][Ss]|[Ww]Support|[Aa][ _]favore?|[Aa][ _]favuri|[Aa]poio|[AaÁá][ _]fabor|[Dd]estek|[Kk]yllä|[Oo]ui|[Pp]our|[Pp]ro|[Pp]RO|[Ss][Ff]or|[Ss]amþykkt|[Ss]im|[Ss]tödjer|[Ss]ubteno|[Ss]up|[Ss]í|[Tt]acaíocht|[Tt]ak|[Tt]aurä|[Vv]oor|[Yy]es|[Υυ]πέρ|[Зз]а|[Пп]адтрымліваю|דעב|เห็นด้วย|ჰო|支持|賛成|찬성)$/,
            oppose: /^(?:[Oo]ppose|[Oo]pp|[Oo]|[Ss]trong[ _]oppose|[Ss]Oppose|[Ww]eak[ _]oppose|[Ww]eak[ _][Oo]|[Ww]eako|FPX[ _]contested|[Cc]ontr[aeo]|[Cc]ontrario|[Cc]untrariu|[Dd]iscordo|[Dd]íliostaigh|[Ee]i|[Ee]n[ _]contra|[Ii][ _]gcoinne|[Kk]ar[sş]i|[Kk]ontra|[Kk]ontraŭi|[Ll]ivari|[Mm]autohe|[Mm]ot|[Nn]ein|[Nn]ie|[Nn]o|[Nn]ão|[Oo]pponera|[Ss]tödjer[ _]ej|[Tt]egen|[Áá][ _]móti|[Пп]ротив|[Сс]упраць|נגד|ไม่เห็นด้วย|反対|除外|반대)$/,
            neutral: /^(?:[Nn]eutral|[Nn]eu|[Nn]|[Vv]n|[Hh]lutlaus|[Nn]eodrach|[Nn]eutr[aeo]|[Nn]eutrale|[Nn]eŭtrala|[Nn]iutrali|[Nn]øytral|[Oo]partisk|[Tt]arafs[iı]z|[Вв]оздерживаюсь|[Вв]оздржан|[Нн]эўтральна|נמנע|เป็นกลาง|中立|중립)$/,
            delist: /^(?:[Dd]elist)$/,
            keep: /^(?:[Kk]eep|[Kk]|[Vv]ote[ _]keep|[Vv]keep|[Vv]k|[Ss]trong[ _]keep|[Ww]eak[ _]keep|[Ww]k|[Vv]wk|[Bb]ehalten|[Bb]ehold|[Bb]ehåll|[Cc]onserver|[Gg]arder|[Mm]antenere?|[Mm]anter|[Ss]avi|[Зз]адржи|เก็บ|保留|維持)$/
        };

        var SIG_STAMP_SRC = '(\\d{1,2}):(\\d{2}),\\s+(\\d{1,2})\\s+(January|February|March|April|' +
            'May|June|July|August|September|October|November|December)\\s+(\\d{4})\\s*\\(UTC\\)';

        var SOCK_BLOCK_RE = /multiple accounts|sock\s*-?\s*pupp|block[ -]evasion|evad(?:e|es|ed|ing)\s+(?:a\s+|the\s+|their\s+)?block|long[- ]term abuse|\bLTA\b/i;

        function isStruckAt( s, idx ) {
            var re = /<\s*(\/?)\s*(?:s|del|strike)\s*>/gi;
            var depth = 0, m;
            while ( ( m = re.exec( s ) ) !== null ) {
                if ( m.index >= idx ) break;
                depth += m[ 1 ] ? -1 : 1;
            }
            return depth > 0;
        }

        function isVerbatimAt( s, idx ) {
            var re = /<\s*(\/?)\s*(nowiki|code|pre|syntaxhighlight|tt)\b[^>]*>/gi;
            var open = {}, m, any = 0;
            while ( ( m = re.exec( s ) ) !== null ) {
                if ( m.index >= idx ) break;
                var tag = m[ 2 ].toLowerCase();
                open[ tag ] = ( open[ tag ] || 0 ) + ( m[ 1 ] ? -1 : 1 );
            }
            for ( var k in open ) if ( open[ k ] > 0 ) any = 1;
            return !!any;
        }

        function classifyTemplate( name, delist ) {
            // `name` as it is written between the braces, trimmed (see
            // VOTE_NAME_RE).
            // A delisting is voted with {{Delist}} and {{Keep}}, and FPCBot counts
            // nothing else there for or against, so a {{Support}} on one is not a
            // vote. Delist is the side that passes, so it takes the place of
            // support and keep that of oppose, and the counting, the eligibility
            // check and the rules work on a delisting unchanged. kindWord() gives
            // them their own names on screen.
            // A comment is one of the templates people comment with. {{c}}, {{i}},
            // {{q}} and {{r}} were read as comments too, and a vote after them on
            // the same line did not count, but on Commons they link a category,
            // indent, show a Wikidata label and ping a user.
            name = String( name || '' ).trim();
            if ( delist ) {
                if ( VOTE_NAME_RE.delist.test( name ) ) return 'support';
                if ( VOTE_NAME_RE.keep.test( name ) ) return 'oppose';
            } else {
                if ( VOTE_NAME_RE.support.test( name ) ) return 'support';
                if ( VOTE_NAME_RE.oppose.test( name ) ) return 'oppose';
            }
            if ( VOTE_NAME_RE.neutral.test( name ) ) return 'neutral';
            if ( /^(?:[Cc]omment|[Cc]mt|[Ii]nfo|[Qq]uestion|[Rr]equest)$/.test( name ) ) return 'comment';
            return '';
        }

        function signatureTail( rest ) {
            var s = rest;
            // Templates from the inside out, since a signature can nest them, as
            // ArionStar's {{#ifeq:{{lc:{{padleft:|5|…}}}}|user:|…}} does, then the
            // links left, which are the signature's own or the template's.
            while ( /\{\{[^{}]*\}\}/.test( s ) ) {
                s = s.replace( /\{\{[^{}]*\}\}/g, '' );
            }
            s = s.replace( /\[\[[^[\]]*\]\]/g, '' )
                .replace( /<[^>]*>/g, '' )
                .replace( /'{2,}/g, '' )
                .replace( /&[a-z]+;|&#\d+;/gi, '' )
                .replace( /[\s.,;:!?()[\]|*~"'\u2019\u2022\u00b7\u2013\u2014-]+/g, '' );
            return s.length <= 2;
        }

        /**
         * The {{Unsigned}} templates of a line: somebody else's note of who wrote
         * a comment left without a signature, and when. Commons has them with the
         * user first, {{Unsigned}} and {{UnsignedIP}}, and with the date first,
         * {{Unsigned2}}, {{Unsigned3}}, {{Unsigned4}}, {{UnsignedIP2}} and
         * {{UnsignedIP4}}. A vote closed by one was read as unsigned and struck,
         * though FPCBot counted it: Tuxyso's support on "Large skipper (Ochlodes
         * sylvanus)" in November 2026, marked {{Unsigned|1= Tuxyso|2= 13:23,
         * 8 November 2026}}.
         *
         * @param {string} line
         * @return {Object[]} [{user, date, index, end}] in line order; date in ms,
         *  or null when it gives none that can be read
         */
        function unsignedTemplates( line ) {
            var months = { January: 0, February: 1, March: 2, April: 3, May: 4, June: 5, July: 6, August: 7,
                September: 8, October: 9, November: 10, December: 11 };
            var out = [], re = /\{\{\s*([Uu]nsigned(?:[ _-]?[Ii][Pp])?([234])?)\s*\|([^{}]*)\}\}/g, m;
            while ( ( m = re.exec( line ) ) !== null ) {
                var p = {}, n = 1;
                m[ 3 ].split( '|' ).forEach( function ( part ) {
                    var named = part.match( /^\s*(\d+)\s*=([\s\S]*)$/ );
                    if ( named ) p[ named[ 1 ] ] = named[ 2 ].trim();
                    else p[ n++ ] = part.trim();
                } );
                var dateFirst = !!m[ 2 ],
                    user = String( p[ dateFirst ? 2 : 1 ] || '' )
                        .replace( /^\[\[\s*:?\s*(?:User|Special[ _]?:?[ _]?Contributions)\s*[:/]\s*([^\]|]*)[\s\S]*$/i, '$1' )
                        .replace( /^\s*User\s*:/i, '' ).trim(),
                    d = String( p[ dateFirst ? 1 : 2 ] || '' ).match( /(\d{1,2}):(\d{2}),\s+(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/ );
                if ( !user ) continue;
                out.push( {
                    user: canonUser( user ),
                    date: d ? Date.UTC( +d[ 5 ], months[ d[ 4 ] ], +d[ 3 ], +d[ 1 ], +d[ 2 ] ) : null,
                    index: m.index,
                    end: m.index + m[ 0 ].length
                } );
            }
            return out;
        }

        function extractSignerFromLine( line ) {
            var links = [];
            var re = /\[\[\s*:?\s*(?:User(?:[ _]talk)?|Special[ _]?:?[ _]?Contributions)\s*[:/]\s*([^\]|]+?)\s*(?:\|[^\]]*)?\]\]/gi;
            var m;
            while ( ( m = re.exec( line ) ) !== null ) {
                var target = m[ 1 ].trim();
                var pgm = target.match( /^\{\{\s*(?:PAGENAME|ucfirst|lc|uc)\s*:\s*([^}]+?)\s*\}\}$/i );
                if ( pgm ) target = pgm[ 1 ].trim();
                // A colon is never part of a user name, and one left at the end of
                // the link is a slip: Lmbuga signed [[User:Lmbuga:|Lmbuga]] on
                // "Museum Ulugh Beg Observatory, Samarkand (Uzbekistan).jpg"
                // (December 2026), and the vote went to a user that cannot exist.
                target = target.replace( /[#/].*$/, '' ).replace( /:+\s*$/, '' ).trim();
                if ( target ) links.push( { user: canonUser( target ), end: m.index + m[ 0 ].length } );
            }
            unsignedTemplates( line ).forEach( function ( u ) {
                links.push( { user: u.user, end: u.end } );
            } );
            links.sort( function ( a, b ) { return a.end - b.end; } );
            if ( !links.length ) return null;
            // The last link, when nothing but a signature follows it. This is the
            // usual case, and also a signature without a date after a date quoted
            // earlier in the comment.
            var last = links[ links.length - 1 ];
            if ( signatureTail( line.slice( last.end ) ) ) return last.user;
            // Otherwise the last link standing just before a date, when the line
            // goes on after the signature, as in "--[[User:A|A]] 10:00, 1 January
            // 2026 (UTC) see also [[User:B|B]]", or as Crisco 1492 signs and then
            // adds "<small>edited 18:55, 19 October 2026 (UTC)</small>".
            var stamps = [], sm, stampRe = new RegExp( SIG_STAMP_SRC, 'g' );
            while ( ( sm = stampRe.exec( line ) ) !== null ) stamps.push( sm.index );
            for ( var i = links.length - 1; i >= 0; i-- ) {
                var next = stamps.filter( function ( at ) { return at >= links[ i ].end; } )[ 0 ];
                if ( next !== undefined && signatureTail( line.slice( links[ i ].end, next ) ) ) {
                    return links[ i ].user;
                }
            }
            return null;
        }

        function canonUser( s ) {
            s = ( s || '' ).replace( /_/g, ' ' ).trim();
            if ( !s ) return '';
            return s.charAt( 0 ).toUpperCase() + s.slice( 1 );
        }

        function lineSignatureTime( line ) {
            var re = new RegExp( SIG_STAMP_SRC, 'g' );
            var months = { January: 0, February: 1, March: 2, April: 3, May: 4, June: 5, July: 6, August: 7, September: 8, October: 9, November: 10, December: 11 };
            var m, last = null;
            while ( ( m = re.exec( line ) ) !== null ) last = m;
            // An {{Unsigned}} after the last date stands for the signature, and
            // its date is the vote's. Its date is written without "(UTC)".
            var after = unsignedTemplates( line ).filter( function ( u ) {
                return u.date !== null && ( !last || u.index > last.index );
            } ).pop();
            if ( after ) return after.date;
            if ( !last ) return null;
            return Date.UTC( +last[ 5 ], months[ last[ 4 ] ], +last[ 3 ], +last[ 1 ], +last[ 2 ] );
        }

        function voteSegments( line ) {
            var out = [], from = 0, m;
            var re = /\(UTC\)\s*(?=[*#:]+\s*(?:<\s*(?:s|del|strike)\b[^>]*>\s*)?\{\{)/gi;
            while ( ( m = re.exec( line ) ) !== null ) {
                var cut = m.index + m[ 0 ].length;
                if ( cut >= line.length ) break;
                out.push( { start: from, end: cut } );
                from = cut;
            }
            out.push( { start: from, end: line.length } );
            return out;
        }

        function readVoteSegment( s, firstOnLine, delist ) {
            if ( firstOnLine ) {
                // Gate: bullet/colon prefix, optionally followed by a vote-strength
                // word (weak / strong / very weak / very strong / sup) that some
                // voters write OUTSIDE the template, e.g. "*weak {{support}}".
                // Without this leniency Rhododendrites-style "weak {{support}}"
                // votes were dropped at the line-level filter and never reached
                // the classifier.
                // Gate on the bullet only. Requiring the template to open the line
                // dropped votes cast mid-sentence, which is how people write when
                // they change their mind in a sub-thread: "*::Thanks, {{s}} now.".
                // What keeps prose from voting by accident is the scan below, which
                // stops at the first template that actually classifies, plus the
                // `informal` flag the close panel shows the closer.
                if ( !/^[*#:]+/.test( s ) ) return null;
            }
            // The FIRST NON-STRUCK template on the line decides. Testing the
            // whole line for a strike tag was wrong twice over. It dropped the
            // live half of a changed vote ("<s>{{Oppose}} CA</s> {{Support}}
            // fixed"), and it dropped any vote followed by a struck phrase plus
            // a later template ("{{Support}} <s>license unclear</s> resolved by
            // {{u|Alice}}"). Stopping at the first LIVE template still prevents
            // a {{Support}} quoted further down a {{Comment}} line from
            // counting, which is why we don't simply scan for any vote template.
            // A name is read in any script, as FPCBot reads it: {{за}} is a
            // support, and so is {{Pro}}. The scan read Latin letters only, and
            // the support of PetarM written {{за}} on "Црква „Св. Богородица“ -
            // Добромирово 4.jpg" (December 2026) was not counted. Like FPCBot, a
            // template that does not close on its line is not a vote.
            var voteRe = /\{\{\s*([^{}|\n]+?)\s*(?=\}\}|\|)/g;
            var m, name = null, kind = null, at = -1;
            while ( ( m = voteRe.exec( s ) ) !== null ) {
                if ( isStruckAt( s, m.index ) ) continue;
                if ( isVerbatimAt( s, m.index ) ) continue;
                if ( s.indexOf( '}}', m.index ) < 0 ) continue;
                var nm = m[ 1 ];
                var kd = classifyTemplate( nm, delist );
                // Templates that are not votes are stepped over rather than
                // ending the scan. "*Thanks {{u|Alice}}, {{s}} now" is a support;
                // stopping at {{u}} threw it away. A quoted {{Support}} further
                // down a {{Comment}} line is still safe, because {{Comment}}
                // classifies and therefore stops the scan first.
                if ( !kd ) continue;
                name = nm; kind = kd; at = m.index;
                break;
            }
            if ( !kind ) return null;
            // No limit on how far into the line the vote sits. There was one,
            // eighty characters of text before the template, meant to keep
            // prose about a vote from counting as one. Measured on the 1,009
            // nominations of July to October 2026 it kept out no prose at all
            // and dropped 11 real votes, each the conclusion of a longer
            // comment, such as "I therefore regretfully {{o}} for now" or "I'm
            // changing my vote back to {{Oppose}}". One was the second support
            // of "ОУ „Реџо Рушит“ - Горно Строгомиште 4.jpg", closed with this
            // script on 31 October 2026 as one support. These lines are
            // informal, so the close panel still names them.
            return {
                name: name,
                kind: kind,
                signer: extractSignerFromLine( s ),
                sigTime: lineSignatureTime( s ),
                informal: !/^[*#]+\s*\{\{/.test( s ),
                tplStart: at
            };
        }

        function extractVoteRecords( wikitext, startDate, delist ) {
            // Returns list of vote records: { lineIndex, raw, name, kind, signer, sigTime, informal }
            // for every line starting with a bullet (*/#) OR a colon-indent (:)
            // that carries a vote/comment template. FPCBot counts every live vote
            // template on the page, at any indent and anywhere in the line. This
            // parser is stricter in one way only, the first template on a line
            // that classifies decides, so a {{Support}} quoted on a {{Comment}}
            // line stays a comment. The `informal` flag marks a vote cast in a
            // sub-thread or after other text, so the close panel can name it.
            // `delist` reads the page as a delisting, where {{Delist}} and {{Keep}}
            // are the votes (see classifyTemplate).
            // A record also says where on its line it sits: segStart and segEnd
            // bound the vote's part of the line (see voteSegments) and tplStart is
            // where its template begins, so a close strikes that template and no
            // other.
            // What FPCBot leaves out before it counts is read as blank text
            // (blankIgnored), which keeps every offset, so `raw` is still the line
            // as written and a strike lands where the record says.
            var deadline = startDate ? startDate.getTime() + VOTING_DAYS * 86400000 : null;
            var written = String( wikitext || '' ).split( /\n/ );
            var lines = blankIgnored( wikitext ).split( /\n/ );
            var records = [];
            lines.forEach( function ( line, idx ) {
                voteSegments( line ).forEach( function ( seg, k ) {
                    var segText = line.slice( seg.start, seg.end );
                    var lead = segText.length - segText.replace( /^\s+/, '' ).length;
                    var record = readVoteSegment( segText.trim(), k === 0, delist );
                    if ( !record ) return;
                    record.lineIndex = idx;
                    record.raw = written[ idx ];
                    record.segStart = seg.start;
                    record.segEnd = seg.end;
                    record.tplStart = seg.start + lead + record.tplStart;
                    record.late = deadline !== null && record.sigTime !== null && record.sigTime > deadline;
                    records.push( record );
                } );
            } );
            return { records: records, deadline: deadline };
        }

        /**
         * The text with what FPCBot does not count blanked out: every character
         * but the line breaks becomes a space, so what is left keeps its line and
         * its offset. FPCBot's filter_content() takes out comments, struck text,
         * nowiki, {{Strikethrough}}, image notes and collapse boxes before it
         * counts, and a vote in any of them used to count here.
         *
         * Struck text on one line is left as it is for isStruckAt, which follows
         * nested tags as the page shows them. A strike or a nowiki that runs over
         * several lines is blanked between its tags, which stay, so the lines it
         * covers hold no vote and its first and last line still read as struck
         * up to and from the tags.
         *
         * @param {string} wt
         * @return {string} As long as `wt`, with the same line breaks
         */
        function blankIgnored( wt ) {
            function blank( s ) {
                return s.replace( /[^\n]/g, ' ' );
            }
            var s = String( wt || '' ).replace( /<!--[\s\S]*?-->/g, blank );
            s = s.replace( /(<(s(?:trike)?|del|nowiki)(?:\s[^>]*)?>)([\s\S]*?)(<\/\2\s*>)/gi,
                function ( all, open, tag, inner, close ) {
                    return inner.indexOf( '\n' ) < 0 ? all : open + blank( inner ) + close;
                } );
            // {{Strikethrough|…}}, nested templates and all, found the way
            // FPCBot's find_template_pos() finds it.
            var re = /\{\{\s*[Ss]trikethrough\s*(?=[|{}])/g, m;
            while ( ( m = re.exec( s ) ) !== null ) {
                var lvl = 0, cp = m.index + m[ 0 ].length, end = -1;
                while ( cp < s.length ) {
                    var ns = s.indexOf( '{{', cp ), ne = s.indexOf( '}}', cp );
                    if ( ne < 0 ) break;
                    if ( ns < 0 || ne < ns ) {
                        if ( !lvl ) {
                            end = ne + 2;
                            break;
                        }
                        lvl--;
                        cp = ne + 2;
                    } else {
                        lvl++;
                        cp = ns + 2;
                    }
                }
                if ( end < 0 ) break;
                s = s.slice( 0, m.index ) + blank( s.slice( m.index, end ) ) + s.slice( end );
                re.lastIndex = end;
            }
            return s
                .replace( /\{\{\s*[Ii]mageNote\s*\|[\s\S]*?\}\}[\s\S]*?\{\{\s*[iI]mageNoteEnd[\s\S]*?\}\}/g, blank )
                .replace( /\{\{\s*[Cc](?:ollapse[ _]top|ot)\s*\|[\s\S]*?\}\}[\s\S]*?\{\{\s*[Cc](?:ollapse[ _]bottom|ob)\s*\}\}/g, blank );
        }

        function countOnePerPerson( records ) {
            var out = { support: 0, oppose: 0, neutral: 0 },
                seen = {};
            ( records || [] ).slice().reverse().forEach( function ( r ) {
                if ( r.kind !== 'support' && r.kind !== 'oppose' && r.kind !== 'neutral' ) return;
                if ( r.signer ) {
                    // The account, when the name signed has been renamed since
                    // (see verifyEligibility): a person is one person under both.
                    var k = canonUser( r.account || r.signer );
                    if ( seen[ k ] ) return;
                    seen[ k ] = true;
                }
                out[ r.kind ]++;
            } );
            return out;
        }

        function resultLineIndex( wt ) {
            var re = /\{\{\s*FPC-(?:delist-)?results-(?:un)?reviewed\b/gi, m;
            wt = wt || '';
            while ( ( m = re.exec( wt ) ) !== null ) {
                var before = wt.slice( 0, m.index );
                if ( before.lastIndexOf( '<!--' ) > before.lastIndexOf( '-->' ) ) continue;
                var lineStart = before.lastIndexOf( '\n' ) + 1;
                var upTo = wt.slice( lineStart, m.index + 2 );
                if ( isStruckAt( upTo, m.index - lineStart ) || isVerbatimAt( upTo, m.index - lineStart ) ) continue;
                return ( before.match( /\n/g ) || [] ).length;
            }
            return null;
        }

        function sockBlockOf( u ) {
            if ( !u || !u.blockid || u.blockpartial ) return null;
            var reason = String( u.blockreason || '' );
            if ( !SOCK_BLOCK_RE.test( reason ) ) return null;
            return { by: u.blockedby || '', at: u.blockedtimestamp || '', reason: reason };
        }

        /**
         * The votes that count, as the close counts them: live, signed, cast
         * within the voting period and above any result template, and only the
         * last one of each person.
         *
         * @param {string} wt
         * @param {Date|null} start When the voting period began
         * @param {boolean} delist A delisting, whose votes are Delist and Keep
         * @returns {Object[]} Vote records ({kind, signer, sigTime, lineIndex, …})
         */
        function counted( wt, start, delist ) {
            var resultLine = resultLineIndex( wt || '' );
            var live = extractVoteRecords( wt || '', start || null, !!delist ).records.filter( function ( r ) {
                return r.kind !== 'comment' && !r.late && !!r.signer &&
                    ( resultLine === null || r.lineIndex <= resultLine );
            } );
            var seen = {}, out = [];
            live.slice().reverse().forEach( function ( r ) {
                var k = canonUser( r.signer );
                if ( seen[ k ] ) return;
                seen[ k ] = true;
                out.push( r );
            } );
            return out.reverse();
        }

        /** {support, oppose, neutral} of the votes that count. */
        function tally( wt, start, delist ) {
            return countOnePerPerson( counted( wt, start, delist ) );
        }

        /**
         * People who voted more than once, whose earlier votes FPCBot still
         * counts: the bot reads templates, not signatures.
         * @returns {string[]}
         */
        function repeatVoters( wt, start, delist ) {
            var n = {}, out = [];
            extractVoteRecords( wt || '', start || null, !!delist ).records.forEach( function ( r ) {
                if ( r.kind === 'comment' || !r.signer ) return;
                var k = canonUser( r.signer );
                n[ k ] = ( n[ k ] || 0 ) + 1;
                if ( n[ k ] === 2 ) out.push( k );
            } );
            return out;
        }

        /**
         * The counted votes cast by accounts blocked for sock puppetry, and the
         * count without them, which is what the nomination stands at if the
         * closer strikes them.
         *
         * @param {string} wt
         * @param {Date|null} start
         * @param {boolean} delist
         * @param {Object} blocks canonical name -> sockBlockOf() result or null
         * @returns {Object} {votes: [{signer, kind, block}], without: {support, oppose, neutral}}
         */
        function blockedVotes( wt, start, delist, blocks ) {
            var votes = [], rest = [];
            counted( wt, start, delist ).forEach( function ( r ) {
                var b = blocks && blocks[ canonUser( r.signer ) ];
                if ( b ) votes.push( { signer: r.signer, kind: r.kind, block: b } );
                else rest.push( r );
            } );
            return { votes: votes, without: countOnePerPerson( rest ) };
        }


        // ----- Versions and delistings, as fpc-archiver.js reads them --------
        // Copied from fpc-archiver.js function by function, like the vote
        // reading above, and compared with it by fpc-archiver.test.js. The
        // voter took the versions of a nomination from the images above the
        // first vote, so an alternative posted under its own heading once the
        // votes had begun, which is how most are posted, went unseen: a vote on
        // one version hid the buttons of the other, a vote was appended under
        // the last version whatever it was meant for, and the fifth-day rule
        // added up the votes of both. Found 7 November 2026.
        function charFromCode( n ) {
            if ( !( n > 0 && n <= 0x10FFFF ) ) {
                return '';
            }
            if ( n <= 0xFFFF ) {
                return String.fromCharCode( n );
            }
            n -= 0x10000;
            return String.fromCharCode( 0xD800 + ( n >> 10 ), 0xDC00 + ( n & 0x3FF ) );
        }

        function titleFromWikitext( raw ) {
            var named = { amp: '&', quot: '"', apos: '\'', lt: '<', gt: '>', nbsp: ' ' };
            return String( raw || '' )
                .replace( /<!--[\s\S]*?(?:-->|$)/g, '' )
                .replace( /&#(\d+);/g, function ( all, n ) { return charFromCode( parseInt( n, 10 ) ); } )
                .replace( /&#x([0-9a-f]+);/gi, function ( all, n ) { return charFromCode( parseInt( n, 16 ) ); } )
                .replace( /&(amp|quot|apos|lt|gt|nbsp);/g, function ( all, name ) { return named[ name ]; } )
                .replace( /(?:%[0-9A-Fa-f]{2})+/g, function ( run ) {
                    try {
                        return decodeURIComponent( run );
                    } catch ( e ) {
                        return run;
                    }
                } )
                .replace( /_/g, ' ' )
                .replace( /\s+/g, ' ' )
                .trim()
                .replace( /^:\s*/, '' );
        }

        /**
         * The candidate images of a nomination with the line each first appears
         * on, in page order. Same rules as detectAlternativeFiles(), which reads
         * its list from here.
         *
         * @param {string} wt Nomination wikitext
         * @return {Object[]} [{file: 'File:X.jpg', line: 6}, ...]
         */
        function alternativeImageLines( wt ) {
            var TS = /\d{1,2}:\d{2}, \d{1,2} \w+ \d{4} \(UTC\)/;
            var MEDIA_RE = /\.(?:jpe?g|png|tiff?|gif|svg|webp|xcf)$/i;
            var seen = {};
            var images = [];
            ( wt || '' ).split( /\n/ ).forEach( function ( line, lineIndex ) {
                if ( TS.test( line ) ) return;   // signed vote/comment line, its images aren't alternatives
                var links = line.match( /\[\[\s*(?:File|Image):[^\]]+\]\]/gi ) || [];
                links.forEach( function ( link ) {
                    var inner = link.slice( 2, -2 );
                    var pxMatch = inner.match( /\|\s*(\d+)\s*px\b/i );
                    if ( pxMatch && parseInt( pxMatch[ 1 ], 10 ) < 100 ) return;
                    // Read as MediaWiki reads a link, so "&amp;" or "%27" in the
                    // wikitext gives the file's real name.
                    var name = titleFromWikitext( inner.split( '|' )[ 0 ] );
                    name = name.replace( /^Image:/i, 'File:' );
                    if ( !/^File:/i.test( name ) ) name = 'File:' + name;
                    if ( !MEDIA_RE.test( name ) ) return;
                    if ( seen[ name ] ) return;
                    seen[ name ] = true;
                    images.push( { file: name, line: lineIndex } );
                } );
            } );
            return images;
        }

        function firstSignedLineOf( wt ) {
            var TS = /\d{1,2}:\d{2}, \d{1,2} \w+ \d{4} \(UTC\)/,
                lines = ( wt || '' ).split( /\n/ );
            for ( var i = 0; i < lines.length; i++ ) {
                if ( TS.test( lines[ i ] ) ) return i;
            }
            return Infinity;
        }

        function estimateImageCount( wt ) {
            // Crude: count [[File:.*]] occurrences that look like full-size images
            // (no |thumb|, no |XX px under 100). Used only for the 5th-day rule.
            var images = wt.match( /\[\[\s*File:[^\]]+\]\]/gi ) || [];
            var count = 0;
            images.forEach( function ( link ) {
                var inner = link.slice( 2, -2 );
                if ( /\|\s*thumb\s*[|\]]/i.test( inner ) ) return;
                var pxMatch = inner.match( /\|\s*(\d+)\s*px\b/i );
                if ( pxMatch && parseInt( pxMatch[ 1 ], 10 ) < 100 ) return;
                count++;
            } );
            return count;
        }

        function hasDelistAndReplaceVote( wt ) {
            var s = ( wt || '' ).replace( /<!--[\s\S]*?-->/g, '' );
            var re = /\{\{\s*(?:delistandreplace|delist[ _]and[ _]replace|dar|d&r)\s*[}|]/gi, m;
            while ( ( m = re.exec( s ) ) !== null ) {
                if ( !isStruckAt( s, m.index ) && !isVerbatimAt( s, m.index ) ) return true;
            }
            return false;
        }

        // The versions of a nomination voted on apart, as the close reads them
        // (tallyByVersion in fpc-archiver.js): the first candidate image, and
        // every one shown below the first signature, each with its line. The
        // pictures above the first signature belong to the nominator's text.
        function versions( wt ) {
            var first = firstSignedLineOf( wt );
            return alternativeImageLines( wt ).filter( function ( im, i ) {
                return i === 0 || im.line > first;
            } );
        }

        // The version a line of the page belongs to, by its index in `vs`: the
        // last one shown above it, as the close gives each vote to the version
        // it was cast under. A line above them all belongs to the first.
        function versionOfLine( vs, lineIndex ) {
            var owner = 0;
            ( vs || [] ).forEach( function ( im, i ) {
                if ( im.line <= lineIndex ) owner = i;
            } );
            return owner;
        }

        // The page with `line` added at the end of the votes of version `k`:
        // before the blank lines, the heading and any unsigned line that open
        // the next version, or at the end of the page for the last one.
        function placeVote( wt, vs, k, line ) {
            var lines = String( wt || '' ).replace( /\s+$/, '' ).split( '\n' );
            if ( !vs || k >= vs.length - 1 ) return lines.join( '\n' ) + '\n' + line;
            var at = vs[ k + 1 ].line,
                signed = new RegExp( SIG_STAMP_SRC );
            while ( at > 0 && !/^\s*[*#:]/.test( lines[ at - 1 ] ) && !signed.test( lines[ at - 1 ] ) ) at--;
            lines.splice( at, 0, line );
            return lines.join( '\n' );
        }

        return {
            voteSegments: voteSegments,
            extractSignerFromLine: extractSignerFromLine,
            canonUser: canonUser,
            lineSignatureTime: lineSignatureTime,
            extractVoteRecords: extractVoteRecords,
            resultLineIndex: resultLineIndex,
            sockBlockOf: sockBlockOf,
            counted: counted,
            tally: tally,
            repeatVoters: repeatVoters,
            blockedVotes: blockedVotes,
            alternativeImageLines: alternativeImageLines,
            firstSignedLineOf: firstSignedLineOf,
            estimateImageCount: estimateImageCount,
            hasDelistAndReplaceVote: hasDelistAndReplaceVote,
            versions: versions,
            versionOfLine: versionOfLine,
            placeVote: placeVote
        };
    }() );

    /* ===================================================================== *
     *  Metrics, imageinfo -> display model + flags + panel
     * ===================================================================== */
    var Metrics = {
        IIPROP: 'size|mime|mediatype|extmetadata|metadata|commonmetadata|bitdepth|url|sha1|canonicaltitle',

        /** Read a commonmetadata array value by EXIF tag name. */
        _cm: function ( ii, key ) {
            var arr = ii.commonmetadata || ii.metadata || [];
            if ( !Array.isArray( arr ) ) return null;
            for ( var i = 0; i < arr.length; i++ ) if ( arr[ i ] && arr[ i ].name === key ) return arr[ i ].value;
            return null;
        },

        /** Read an extmetadata text value (decoded to plain text). */
        _em: function ( ii, key ) {
            var em = ii.extmetadata || {};
            return em[ key ] && em[ key ].value != null ? Util.htmlToText( em[ key ].value ) : null;
        },

        /**
         * Build the display model from one imageinfo object. Degrades
         * gracefully when fields are missing. @returns {object}
         */
        extract: function ( ii, title ) {
            ii = ii || {};
            var w = ii.width || 0, h = ii.height || 0;
            var mp = ( w * h ) / 1e6;
            var mime = ii.mime || '';
            var mediatype = ii.mediatype || '';
            var isRaster = mediatype === 'BITMAP' || /^image\/(jpeg|png|tiff|webp|gif)/.test( mime );
            var isVector = mediatype === 'DRAWING' || /svg/.test( mime );
            var isVideo = mediatype === 'VIDEO' || mediatype === 'AUDIO';
            var bytesPerMP = mp > 0 ? ii.size / mp : null;

            var aspect = null;
            if ( w && h ) { var g = Util.gcd( w, h ) || 1; aspect = ( w / g ) + ':' + ( h / g ); }

            var exif = isVideo ? {} : {
                make: Metrics._cm( ii, 'Make' ),
                model: Metrics._cm( ii, 'Model' ),
                lens: Metrics._cm( ii, 'LensModel' ) || Metrics._cm( ii, 'Lens' ),
                iso: Metrics._cm( ii, 'ISOSpeedRatings' ),
                fnumber: Util.rational( Metrics._cm( ii, 'FNumber' ) ),
                exposure: Metrics._cm( ii, 'ExposureTime' ),
                focal: Util.rational( Metrics._cm( ii, 'FocalLength' ) ),
                software: Metrics._cm( ii, 'Software' ),
                taken: Metrics._em( ii, 'DateTimeOriginal' )
            };
            var hasExif = !!( exif.make || exif.model || exif.iso || exif.fnumber || exif.exposure || exif.focal );

            var lat = Metrics._em( ii, 'GPSLatitude' ), lon = Metrics._em( ii, 'GPSLongitude' );
            var latN = parseFloat( lat ), lonN = parseFloat( lon );
            // Validate BOTH coordinates, a non-numeric GPSLongitude would
            // otherwise render "NaN" and a dead map link.
            var gps = ( lat && lon && !isNaN( latN ) && !isNaN( lonN ) ) ? { lat: latN, lon: lonN } : null;

            var assess = ( Metrics._em( ii, 'Assessments' ) || '' ).split( '|' ).map( function ( s ) { return s.trim(); } ).filter( Boolean );

            var model = {
                title: title || ii.canonicaltitle || '',
                width: w, height: h, megapixels: mp, aspect: aspect,
                bytes: ii.size || 0, mime: mime, mediatype: mediatype, bitdepth: ii.bitdepth || null,
                sha1: ii.sha1 || null, url: ii.url || null,
                isRaster: isRaster, isVector: isVector, isVideo: isVideo,
                bytesPerMP: bytesPerMP,
                license: Metrics._em( ii, 'LicenseShortName' ),
                licenseId: ( ii.extmetadata && ii.extmetadata.License && ii.extmetadata.License.value ) || null,
                licenseUrl: Metrics._em( ii, 'LicenseUrl' ),
                artist: Metrics._em( ii, 'Artist' ),
                credit: Metrics._em( ii, 'Credit' ),
                gps: gps,
                assessments: assess,
                categories: ( Metrics._em( ii, 'Categories' ) || '' ).split( '|' ).map( function ( s ) { return s.trim(); } ).filter( Boolean ),
                exif: exif, hasExif: hasExif,
                duplicates: ( ii.duplicatefiles || [] ).map( function ( d ) { return d.name; } ),
                thumburl: ii.thumburl || null
            };
            model.flags = Metrics.flags( model );
            model.softNotes = Metrics.softNotes( model );
            return model;
        },

        /**
         * HARD, objective flags only (safe to colour). @returns {Array<{level,text}>}
         * level: 'bad' (red) | 'warn' (amber) | 'ok' (green)
         */
        flags: function ( m ) {
            var f = [];
            if ( m.isVector ) {
                f.push( { level: 'ok', text: 'Vector (SVG), resolution-independent; 2 MP rule N/A' } );
            } else if ( m.isVideo ) {
                // no resolution flag for AV
            } else if ( m.megapixels && m.megapixels < MIN_MEGAPIXELS ) {
                f.push( { level: 'bad', text: 'Below ' + MIN_MEGAPIXELS + ' MP (' + m.megapixels.toFixed( 1 ) +
                    ' MP), typically rejected unless strong mitigating reasons (historical/irreplaceable).' } );
            } else if ( m.megapixels ) {
                f.push( { level: 'ok', text: m.megapixels.toFixed( 1 ) + ' MP, meets resolution minimum' } );
            }
            if ( !m.license && !m.licenseId ) {
                f.push( { level: 'warn', text: 'No license detected in metadata, verify the file has a valid copyright tag.' } );
            }
            return f;
        },

        /**
         * SOFT, neutral notes (NEVER coloured, disclaimers only). These are
         * hints for a human, calibrated not to false-positive on legit large
         * exports / restorations. @returns {string[]}
         */
        softNotes: function ( m ) {
            var n = [];
            if ( m.isRaster && /jpeg/.test( m.mime ) && m.bytesPerMP != null && m.megapixels >= 1 ) {
                // Only whisper at genuinely low byte budgets; large FPs vary widely.
                var kbPerMP = m.bytesPerMP / 1024;
                if ( kbPerMP < 150 ) n.push( 'Low byte budget (' + kbPerMP.toFixed( 0 ) + ' KB/MP), could indicate strong JPEG compression; inspect at full size (not a defect by itself).' );
            }
            if ( !m.isVideo && !m.isVector && !m.hasExif ) {
                n.push( 'No camera EXIF, normal for restorations, scans, screenshots and many PD works; not a defect.' );
            }
            if ( m.exif && m.exif.iso && Number( m.exif.iso ) >= 3200 ) {
                n.push( 'High ISO (' + m.exif.iso + '), check shadows/uniform areas for noise at full size.' );
            }
            if ( m.exif && m.exif.software && /photoshop|lightroom|gimp|topaz|gigapixel/i.test( m.exif.software ) ) {
                n.push( 'Edited in ' + m.exif.software + 'routine; relevant only if it suggests upscaling/over-processing.' );
            }
            if ( m.duplicates && m.duplicates.length ) {
                n.push( 'Exact-pixel duplicate(s) on Commons: ' + m.duplicates.slice( 0, 3 ).join( ', ' ) + ( m.duplicates.length > 3 ? '…' : '' ) );
            }
            return n;
        },

        /** One-line plain-text summary for the "copy to rationale" button. */
        summaryText: function ( m ) {
            var parts = [];
            if ( m.width ) parts.push( m.width + '×' + m.height + ' (' + m.megapixels.toFixed( 1 ) + ' MP)' );
            if ( m.mime ) parts.push( m.mime.replace( 'image/', '' ).toUpperCase() );
            if ( m.bytes ) parts.push( Util.bytes( m.bytes ) );
            var e = m.exif || {};
            var cam = [ e.make, e.model ].filter( Boolean ).join( ' ' );
            if ( cam ) parts.push( cam );
            var shot = [];
            if ( e.focal ) shot.push( Math.round( e.focal ) + 'mm' );
            if ( e.fnumber ) shot.push( 'f/' + ( Math.round( e.fnumber * 10 ) / 10 ) );
            if ( e.exposure ) shot.push( e.exposure + 's' );
            if ( e.iso ) shot.push( 'ISO ' + e.iso );
            if ( shot.length ) parts.push( shot.join( ' ' ) );
            if ( m.license ) parts.push( m.license );
            return parts.join( ' · ' );
        }
    };

    /* ===================================================================== *
     *  Browser-only code below (guarded). Everything above is pure.
     * ===================================================================== */

    /* ===================================================================== *
     *  PREFERENCES, a discreet gear opens a settings panel; choices apply
     *  live and persist to a JSON page in the user's own space
     *  (User:<name>/fpc-voter.json), mirrored to localStorage for instant
     *  load on the next visit. All cosmetic prefs are driven by CSS custom
     *  properties written into a single <style> element, so applying a change
     *  is just re-emitting that stylesheet, no per-element churn.
     * ===================================================================== */
    var PREFS_PAGE_SUFFIX = '/fpc-voter.json';
    var PREFS_LS_KEY = 'fpc-voter-prefs-v1';
    // hex = bright (reads on the dark box / used for chrome); dark = a deeper
    // shade with enough contrast to read on a white background (light theme).
    var ACCENTS = [
        { key: 'amber',  hex: '#fbbf24', dark: '#b45309' },
        { key: 'sky',    hex: '#38bdf8', dark: '#0369a1' },
        { key: 'emerald',hex: '#34d399', dark: '#047857' },
        { key: 'rose',   hex: '#fb7185', dark: '#be123c' },
        { key: 'violet', hex: '#c084fc', dark: '#7c3aed' }
    ];
    var BOX_WIDTHS = { compact: 560, normal: 680, wide: 820 };
    // key === the data-sec slug emitted on each .fpc-exif-sec wrapper.
    var INFO_SECTIONS = [
        { key: 'headline',         label: 'Technical headline' },
        { key: 'camera',           label: 'Camera & sensor' },
        { key: 'capture',          label: 'Capture (exposure)' },
        { key: 'shooting-context', label: 'Shooting context' },
        { key: 'likely-genre',     label: 'Likely genre' },
        { key: 'output',           label: 'Output / file' },
        { key: 'when-where',       label: 'When & where' },
        { key: 'author',           label: 'Author & FP count' },
        { key: 'educational-value',label: 'Educational value' },
        { key: 'other-assessments',label: 'Other assessments' },
        { key: 'provenance',       label: 'Provenance' }
    ];
    var PREFS_DEFAULTS = {
        version: 1,
        theme: 'dark',          // 'dark' | 'light' | 'auto'
        accent: 'amber',
        fontScale: 1,           // 0.8 .. 1.4
        boxWidth: 'normal',     // compact | normal | wide
        hiddenSections: {},     // { sectionKey: true } => hidden
        hiddenButtons: {},      // { voteLabel: true } => that vote button is hidden
        hidePastVotes: false,   // blur others' votes until hover (vote bias-free)
        showInfoBox: true,
        showLoupe: true,
        showReadinessPill: true,
        showHelpIcons: true,
        animate: true
    };
    var prefs = clonePrefs( PREFS_DEFAULTS );
    var prefsUser = null;

    function clonePrefs( p ) {
        var out = JSON.parse( JSON.stringify( PREFS_DEFAULTS ) );
        if ( p && typeof p === 'object' ) {
            Object.keys( PREFS_DEFAULTS ).forEach( function ( k ) {
                if ( k === 'hiddenSections' || k === 'hiddenButtons' ) {
                    out[ k ] = {};
                    if ( p[ k ] && typeof p[ k ] === 'object' ) {
                        Object.keys( p[ k ] ).forEach( function ( s ) {
                            if ( p[ k ][ s ] ) out[ k ][ s ] = true;
                        } );
                    }
                } else if ( p[ k ] !== undefined ) {
                    out[ k ] = p[ k ];
                }
            } );
        }
        // sanity clamps
        out.fontScale = Math.max( 0.8, Math.min( 1.4, parseFloat( out.fontScale ) || 1 ) );
        if ( [ 'dark', 'light', 'auto' ].indexOf( out.theme ) < 0 ) out.theme = 'dark';
        if ( !BOX_WIDTHS[ out.boxWidth ] ) out.boxWidth = 'normal';
        if ( !ACCENTS.some( function ( a ) { return a.key === out.accent; } ) ) out.accent = 'amber';
        return out;
    }

    function prefsPageTitle() { return 'User:' + prefsUser + PREFS_PAGE_SUFFIX; }
    function accentHex( key ) {
        for ( var i = 0; i < ACCENTS.length; i++ ) if ( ACCENTS[ i ].key === key ) return ACCENTS[ i ].hex;
        return '#fbbf24';
    }
    function accentDark( key ) {
        for ( var i = 0; i < ACCENTS.length; i++ ) if ( ACCENTS[ i ].key === key ) return ACCENTS[ i ].dark;
        return '#b45309';
    }
    function effectiveTheme() {
        if ( prefs.theme === 'auto' ) {
            return ( window.matchMedia && window.matchMedia( '(prefers-color-scheme: light)' ).matches ) ? 'light' : 'dark';
        }
        return prefs.theme;
    }

    // Emit the single dynamic stylesheet that realises the current prefs.
    function applyPrefs() {
        var style = document.getElementById( 'fpc-pref-style' );
        if ( !style ) {
            style = document.createElement( 'style' );
            style.id = 'fpc-pref-style';
            ( document.head || document.documentElement ).appendChild( style );
        }
        var accent = accentHex( prefs.accent );
        var light = effectiveTheme() === 'light';
        // Bold values were amber by default; recolour to the chosen accent. On a
        // white background a bright accent washes out, so use the deeper shade.
        var accentText = light ? accentDark( prefs.accent ) : accent;
        var css = [];
        css.push( ':root{--fpc-font-scale:' + prefs.fontScale + ';--fpc-box-w:' + ( BOX_WIDTHS[ prefs.boxWidth ] || 680 ) + 'px;--fpc-accent:' + accent + ';}' );
        // Recolour value text + the camera-type badge to the accent (both boxes).
        // Section labels stay muted grey by design, flooding them with accent is noisy.
        css.push( '.fpc-archiver-exif-side b,.fpc-archiver-exif-below b{color:' + accentText + ' !important;}' );
        css.push( '.fpc-exif-cam-type{background:' + accentText + '22 !important;color:' + accentText + ' !important;}' );
        if ( light ) {
            // Mirror the existing .fpc-archiver-exif-inline palette, which is already
            // tuned for light backgrounds (verified in injectStyles).
            css.push(
                '.fpc-archiver-exif-side,.fpc-archiver-exif-below{background:#ffffff !important;color:#1f2937 !important;box-shadow:0 4px 16px rgba(0,0,0,0.2) !important;}' +
                '.fpc-archiver-exif-side small,.fpc-archiver-exif-below small{color:#6b7280 !important;}' +
                '.fpc-archiver-exif-side a,.fpc-archiver-exif-below a{color:#1d4ed8 !important;}' +
                '.fpc-archiver-exif-side .fpc-exif-sec-label,.fpc-archiver-exif-below .fpc-exif-sec-label{color:#4b5563 !important;}' +
                '.fpc-archiver-exif-side .fpc-help,.fpc-archiver-exif-below .fpc-help{background:rgba(0,0,0,0.07) !important;color:#6b7280 !important;}' +
                '.fpc-archiver-exif-side .fpc-tech-verdict.fpc-tech-warn,.fpc-archiver-exif-below .fpc-tech-verdict.fpc-tech-warn{color:#b45309 !important;}' +
                '.fpc-archiver-exif-side .fpc-edu-tier-exceptional,.fpc-archiver-exif-below .fpc-edu-tier-exceptional{color:#92400e !important;text-shadow:none !important;}' +
                '.fpc-archiver-exif-side .fpc-edu-tier-outstanding,.fpc-archiver-exif-below .fpc-edu-tier-outstanding{color:#b45309 !important;}' +
                '.fpc-archiver-exif-side .fpc-edu-tier-high,.fpc-archiver-exif-below .fpc-edu-tier-high{color:#3f6212 !important;}' +
                '.fpc-archiver-exif-side .fpc-edu-tier-medium,.fpc-archiver-exif-below .fpc-edu-tier-medium{color:#1e40af !important;}' +
                '.fpc-archiver-exif-side .fpc-edu-tier-low,.fpc-archiver-exif-below .fpc-edu-tier-low{color:#374151 !important;}' +
                '.fpc-exif-sec{border-color:#e5e7eb !important;}' +
                '.fpc-exif-cam-link{color:inherit !important;}'
            );
        }
        if ( !prefs.animate ) {
            css.push( '.fpc-archiver-exif-side,.fpc-archiver-exif-below{transition:none !important;}' );
        }
        Object.keys( prefs.hiddenSections ).forEach( function ( k ) {
            if ( prefs.hiddenSections[ k ] ) css.push( '.fpc-exif-sec[data-sec="' + k + '"]{display:none !important;}' );
        } );
        Object.keys( prefs.hiddenButtons ).forEach( function ( k ) {
            if ( prefs.hiddenButtons[ k ] ) css.push( '.fpc-voter-btn[data-vote-label="' + k.replace( /"/g, '' ) + '"]{display:none !important;}' );
        } );
        if ( !prefs.showHelpIcons ) css.push( '.fpc-help{display:none !important;}' );
        if ( !prefs.showInfoBox ) css.push( '.fpc-archiver-exif-side,.fpc-archiver-exif-below{display:none !important;}' );
        if ( !prefs.showReadinessPill ) css.push( '.fpc-archiver-ready{display:none !important;}' );
        style.textContent = css.join( '\n' );
        // Past-vote blur is a body-class toggle (the static CSS lives in injectStyles).
        if ( document.body ) document.body.classList.toggle( 'fpc-hide-past-votes', !!prefs.hidePastVotes );
        var gear = document.getElementById( 'fpc-opts-gear' );
        if ( gear ) gear.style.setProperty( '--fpc-accent', accent );
    }

    function loadPrefs( userName ) {
        prefsUser = userName;
        try {
            var ls = window.localStorage && localStorage.getItem( PREFS_LS_KEY );
            if ( ls ) prefs = clonePrefs( JSON.parse( ls ) );
        } catch ( e ) {}
        applyPrefs();
        if ( typeof mw === 'undefined' || !mw.Api ) return Promise.resolve();
        return new mw.Api().get( {
            action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main',
            titles: prefsPageTitle(), format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var p = ( ( r && r.query && r.query.pages ) || [] )[ 0 ];
            var wt = p && p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content;
            if ( wt ) {
                try {
                    prefs = clonePrefs( JSON.parse( wt ) );
                    applyPrefs();
                    try { localStorage.setItem( PREFS_LS_KEY, JSON.stringify( prefs ) ); } catch ( e ) {}
                } catch ( e ) {}
            }
        } ).catch( function () {} );
    }

    function savePrefs() {
        try { localStorage.setItem( PREFS_LS_KEY, JSON.stringify( prefs ) ); } catch ( e ) {}
        if ( typeof mw === 'undefined' || !mw.Api ) return Promise.resolve();
        return new mw.Api().postWithToken( 'csrf', {
            action: 'edit', title: prefsPageTitle(), text: JSON.stringify( prefs, null, '\t' ),
            summary: 'Update FPC-Helper preferences (via fpc-voter.js)', contentmodel: 'json', format: 'json',
            // prefsUser is captured once at init and never refreshed, so a
            // session switch in another tab would otherwise write this into the
            // PREVIOUS user's userspace under the new account. Assert that the
            // account saving is the one the title was built from.
            assert: 'user', assertuser: prefsUser
        } );
    }

    function mountOptionsButton() {
        if ( document.getElementById( 'fpc-opts-gear' ) ) return;
        var gear = document.createElement( 'button' );
        gear.id = 'fpc-opts-gear';
        gear.type = 'button';
        gear.className = 'fpc-opts-gear';
        gear.title = 'FPC-Helper options';
        gear.setAttribute( 'aria-label', 'FPC-Helper options' );
        gear.textContent = '⚙';
        gear.style.setProperty( '--fpc-accent', accentHex( prefs.accent ) );
        gear.addEventListener( 'click', openOptionsPanel );
        document.body.appendChild( gear );
    }

    function openOptionsPanel() {
        var existing = document.getElementById( 'fpc-opts-panel' );
        if ( existing ) { if ( existing._close ) existing._close(); else existing.remove(); return; } // toggle
        var panel = document.createElement( 'div' );
        panel.id = 'fpc-opts-panel';
        panel.className = 'fpc-opts-panel';
        var accentSwatches = ACCENTS.map( function ( a ) {
            return '<button type="button" class="fpc-opts-swatch" data-accent="' + a.key + '" title="' + a.key +
                '" style="background:' + a.hex + '"></button>';
        } ).join( '' );
        var sectionRows = INFO_SECTIONS.map( function ( s ) {
            return '<label class="fpc-opts-check"><input type="checkbox" data-sec="' + s.key + '"> ' + s.label + '</label>';
        } ).join( '' );
        // Unique list of vote actions (promotion + delist vocab) for the toggle.
        var voteLabels = [], seenLbl = {};
        PROMO_VOTES.concat( DELIST_VOTES ).forEach( function ( v ) {
            if ( !seenLbl[ v.label ] ) { seenLbl[ v.label ] = true; voteLabels.push( v.label ); }
        } );
        var voteButtonRows = voteLabels.map( function ( lbl ) {
            return '<label class="fpc-opts-check"><input type="checkbox" data-btn="' + escapeAttr( lbl ) + '"> ' + escapeAttr( lbl ) + '</label>';
        } ).join( '' );
        panel.innerHTML =
            '<div class="fpc-opts-head">FPC-Helper options<button type="button" class="fpc-opts-x" title="Close">×</button></div>' +
            '<div class="fpc-opts-body">' +
                '<div class="fpc-opts-group"><div class="fpc-opts-gl">Theme</div>' +
                    '<div class="fpc-opts-seg" data-name="theme">' +
                        '<button type="button" data-val="dark">Dark</button>' +
                        '<button type="button" data-val="light">Light</button>' +
                        '<button type="button" data-val="auto">Auto</button>' +
                    '</div></div>' +
                '<div class="fpc-opts-group"><div class="fpc-opts-gl">Accent</div>' +
                    '<div class="fpc-opts-swatches">' + accentSwatches + '</div></div>' +
                '<div class="fpc-opts-group"><div class="fpc-opts-gl">Text size <span class="fpc-opts-val" id="fpc-opts-fsval"></span></div>' +
                    '<input type="range" id="fpc-opts-font" min="0.8" max="1.4" step="0.05"></div>' +
                '<div class="fpc-opts-group"><div class="fpc-opts-gl">Info-box width</div>' +
                    '<div class="fpc-opts-seg" data-name="boxWidth">' +
                        '<button type="button" data-val="compact">Compact</button>' +
                        '<button type="button" data-val="normal">Normal</button>' +
                        '<button type="button" data-val="wide">Wide</button>' +
                    '</div></div>' +
                '<div class="fpc-opts-group"><div class="fpc-opts-gl">Show</div>' +
                    '<label class="fpc-opts-check"><input type="checkbox" data-flag="showInfoBox"> Info overview box</label>' +
                    '<label class="fpc-opts-check"><input type="checkbox" data-flag="showReadinessPill"> FP-ready pill</label>' +
                    '<label class="fpc-opts-check"><input type="checkbox" data-flag="showLoupe"> Hover zoom (loupe)</label>' +
                    '<label class="fpc-opts-check"><input type="checkbox" data-flag="showHelpIcons"> Help (?) icons</label>' +
                    '<label class="fpc-opts-check"><input type="checkbox" data-flag="animate"> Smooth animations</label>' +
                    '<label class="fpc-opts-check"><input type="checkbox" data-flag="hidePastVotes"> Hide past votes until hover ' +
                        '<span class="fpc-opts-i" title="Blurs everyone else\'s existing Support/Oppose/Neutral votes on each nomination until you hover them. Vote on the image itself first, free of the bandwagon / herd effect, then hover to read the discussion. Your own vote and comments stay visible.">ⓘ</span></label>' +
                '</div>' +
                '<div class="fpc-opts-group"><div class="fpc-opts-gl">Vote buttons to show</div>' +
                    voteButtonRows +
                '</div>' +
                '<div class="fpc-opts-group"><div class="fpc-opts-gl">Info-box sections</div>' +
                    sectionRows +
                '</div>' +
            '</div>' +
            '<div class="fpc-opts-foot">' +
                '<button type="button" class="fpc-opts-reset">Reset</button>' +
                '<span class="fpc-opts-status" id="fpc-opts-status"></span>' +
                '<button type="button" class="fpc-opts-save">Save</button>' +
            '</div>';
        document.body.appendChild( panel );

        // Close on Escape or a click outside the panel/gear.
        function closePanel() {
            document.removeEventListener( 'keydown', onDocKey, true );
            document.removeEventListener( 'mousedown', onDocClick, true );
            panel.remove();
        }
        function onDocKey( e ) { if ( e.key === 'Escape' ) closePanel(); }
        function onDocClick( e ) {
            var gear = document.getElementById( 'fpc-opts-gear' );
            if ( panel.contains( e.target ) || ( gear && gear.contains( e.target ) ) ) return;
            closePanel();
        }
        document.addEventListener( 'keydown', onDocKey, true );
        document.addEventListener( 'mousedown', onDocClick, true );
        panel._close = closePanel;

        function syncControls() {
            panel.querySelectorAll( '.fpc-opts-seg[data-name="theme"] button' ).forEach( function ( b ) {
                b.classList.toggle( 'on', b.dataset.val === prefs.theme );
            } );
            panel.querySelectorAll( '.fpc-opts-seg[data-name="boxWidth"] button' ).forEach( function ( b ) {
                b.classList.toggle( 'on', b.dataset.val === prefs.boxWidth );
            } );
            panel.querySelectorAll( '.fpc-opts-swatch' ).forEach( function ( b ) {
                b.classList.toggle( 'on', b.dataset.accent === prefs.accent );
            } );
            var font = panel.querySelector( '#fpc-opts-font' );
            font.value = prefs.fontScale;
            panel.querySelector( '#fpc-opts-fsval' ).textContent = Math.round( prefs.fontScale * 100 ) + '%';
            panel.querySelectorAll( 'input[data-flag]' ).forEach( function ( c ) {
                c.checked = !!prefs[ c.dataset.flag ];
            } );
            panel.querySelectorAll( 'input[data-sec]' ).forEach( function ( c ) {
                c.checked = !prefs.hiddenSections[ c.dataset.sec ];
            } );
            panel.querySelectorAll( 'input[data-btn]' ).forEach( function ( c ) {
                c.checked = !prefs.hiddenButtons[ c.dataset.btn ];
            } );
        }
        // mark "dirty" -> the Save button glows until persisted
        function dirty() {
            applyPrefs();
            panel.classList.add( 'fpc-opts-dirty' );
            var st = panel.querySelector( '#fpc-opts-status' );
            if ( st ) st.textContent = '';
        }
        panel.querySelectorAll( '.fpc-opts-seg button' ).forEach( function ( b ) {
            b.addEventListener( 'click', function () {
                prefs[ b.parentNode.dataset.name ] = b.dataset.val;
                syncControls(); dirty();
            } );
        } );
        panel.querySelectorAll( '.fpc-opts-swatch' ).forEach( function ( b ) {
            b.addEventListener( 'click', function () { prefs.accent = b.dataset.accent; syncControls(); dirty(); } );
        } );
        panel.querySelector( '#fpc-opts-font' ).addEventListener( 'input', function () {
            prefs.fontScale = parseFloat( this.value );
            panel.querySelector( '#fpc-opts-fsval' ).textContent = Math.round( prefs.fontScale * 100 ) + '%';
            dirty();
        } );
        panel.querySelectorAll( 'input[data-flag]' ).forEach( function ( c ) {
            c.addEventListener( 'change', function () { prefs[ c.dataset.flag ] = c.checked; dirty(); } );
        } );
        panel.querySelectorAll( 'input[data-sec]' ).forEach( function ( c ) {
            c.addEventListener( 'change', function () {
                if ( c.checked ) delete prefs.hiddenSections[ c.dataset.sec ];
                else prefs.hiddenSections[ c.dataset.sec ] = true;
                dirty();
            } );
        } );
        panel.querySelectorAll( 'input[data-btn]' ).forEach( function ( c ) {
            c.addEventListener( 'change', function () {
                if ( c.checked ) delete prefs.hiddenButtons[ c.dataset.btn ];
                else prefs.hiddenButtons[ c.dataset.btn ] = true;
                dirty();
            } );
        } );
        panel.querySelector( '.fpc-opts-x' ).addEventListener( 'click', closePanel );
        panel.querySelector( '.fpc-opts-reset' ).addEventListener( 'click', function () {
            prefs = clonePrefs( PREFS_DEFAULTS );
            syncControls(); dirty();
        } );
        panel.querySelector( '.fpc-opts-save' ).addEventListener( 'click', function () {
            var st = panel.querySelector( '#fpc-opts-status' );
            var saveBtn = panel.querySelector( '.fpc-opts-save' );
            st.textContent = 'Saving…'; saveBtn.disabled = true;
            savePrefs().then( function () {
                st.textContent = 'Saved ✓';
                panel.classList.remove( 'fpc-opts-dirty' );
                saveBtn.disabled = false;
                if ( mw && mw.notify ) mw.notify( 'FPC-Helper preferences saved.', { type: 'success' } );
            }, function ( code ) {
                st.textContent = 'Save failed' + ( code ? ' (' + code + ')' : '' ) + ', kept locally';
                saveBtn.disabled = false;
            } );
        } );
        syncControls();
    }

    function bootstrap( mw ) {
        if ( mw.config.get( 'wgNamespaceNumber' ) === -1 ) return;
        var page = mw.config.get( 'wgPageName' ) || '';
        if ( !/^Commons:Featured_picture_candidates(\/|$)/.test( page ) ) return;
        // Which version is running in this browser, as opposed to a stale
        // cached copy, so a report can name it instead of guessing.
        try { console.info( '[fpc-voter] ' + SCRIPT_VERSION ); } catch ( e ) {}
        var userName = mw.config.get( 'wgUserName' );
        if ( !userName ) return; // anonymous, voting blocked anyway

        mw.loader.using( [ 'mediawiki.api', 'mediawiki.notification', 'mediawiki.util' ] ).done( function () {
            init( mw, userName );
        } );
    }

    function init( mw, userName ) {
        var api = new mw.Api();
        injectStyles();
        // Preferences are non-essential cosmetics, never let them break voting.
        try {
            loadPrefs( userName );  // apply saved cosmetic/section prefs (local first, then userspace JSON)
            mountOptionsButton();   // discreet ⚙ gear, bottom-right
        } catch ( e ) { try { console.warn( '[fpc-voter] prefs init failed', e ); } catch ( e2 ) {} }
        setupLoupe();   // wire the hover-zoom magnifier once (moved from archiver init)
        // Warm the reviewer topical profiles so the vote report opens instantly.
        // One 8 KB read, cached for a month; failure just drops the Subject line.
        loadProfiles( api ).catch( function () {} );

        /* ---- batched, de-duplicated, cached readers --------------------- */
        var Api = makeApi( api );

        // Current-user eligibility, fetched once and shared (also reachable by
        // refreshNomSection, unlike the old init-only closure). Counted as
        // fpc-archiver.js counts it at the close: a hundred edits outside user
        // and talk pages (see Eligibility). Once an account qualifies it always
        // will, so the moment is kept in localStorage and its edits are read
        // once per account rather than on every page.
        var eligibleKey = 'fpcVoter.eligibleSince.' + userName;
        var userInfoPromise = api.get( {
            action: 'query', meta: 'userinfo', uiprop: 'registrationdate|editcount',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var u = ( res && res.query && res.query.userinfo ) || {};
            var now = Date.now();
            var info = {
                registration: u.registrationdate ? Date.parse( u.registrationdate ) : null,
                editcount: u.editcount || 0
            };
            var known = NaN;
            try { known = Date.parse( localStorage.getItem( eligibleKey ) || '' ); } catch ( e ) {}
            if ( !isNaN( known ) ) info.eligibleSince = known;
            // Nothing to count: busy and old enough, already known, or not a
            // hundred edits even with user and talk pages in.
            if ( info.editcount < ELIGIBLE_EDITS && typeof info.eligibleSince !== 'number' ) info.eligibleSince = null;
            if ( info.eligibleSince !== undefined || Eligibility.isLongStanding( info.editcount, info.registration, now ) ) {
                return Eligibility.decide( info, now );
            }
            return api.get( {
                action: 'query', list: 'usercontribs', ucuser: userName, ucdir: 'newer',
                uclimit: ELIGIBLE_EDITS,
                ucnamespace: Eligibility.qualifyingNamespaces( mw.config.get( 'wgFormattedNamespaces' ) ).join( '|' ),
                ucprop: 'timestamp', format: 'json', formatversion: 2
            } ).then( function ( r ) {
                var times = ( r && r.query && r.query.usercontribs || [] ).map( function ( c ) {
                    return Date.parse( c.timestamp );
                } );
                info.qualifying = times.length;
                info.eligibleSince = Eligibility.eligibleSince( info.registration, times );
                if ( info.eligibleSince !== null ) {
                    try { localStorage.setItem( eligibleKey, new Date( info.eligibleSince ).toISOString() ); } catch ( e ) {}
                }
                return Eligibility.decide( info, now );
            } );
        } ).then( null, function () { return { ageDays: null, editcount: 0, qualifying: null, eligible: false }; } );

        var ctx = { mw: mw, api: api, Api: Api, userName: userName, userInfoPromise: userInfoPromise, observer: null };

        // Dedupe headings by nomPage (sub-section headings share the nomPage).
        var seen = {};
        // Hydrate on first intersection. We do NOT unobserve up front. A hydrate
        // that fails on a transient batched-API error (maxlag/503/network) must be
        // able to retry on a later intersection tick (scroll away + back) instead
        // of leaving the nom stuck with a bare "FPC:" hint until a full reload,
        // that was the intermittent "no box and no buttons" bug. hydrateNom() does
        // the unobserve itself once it SUCCEEDS; the _nom / _hydrating guards stop
        // duplicate or overlapping fires.
        var observer = ( 'IntersectionObserver' in window ) ? new IntersectionObserver( function ( entries ) {
            entries.forEach( function ( en ) {
                if ( !en.isIntersecting ) return;
                var w = en.target;
                if ( w._nom || w._hydrating ) return;
                w._hydrating = true;
                hydrateNom( ctx, w.__fpcHead, w.__fpcNom );
            } );
        }, { rootMargin: '600px 0px' } ) : null;
        ctx.observer = observer;

        document.querySelectorAll( '.mw-heading' ).forEach( function ( head ) {
            var nomPage = headingNomPage( head );
            if ( !nomPage || seen[ nomPage ] ) return;
            seen[ nomPage ] = true;
            var widget = attachWidget( ctx, head, nomPage );
            if ( observer ) {
                widget.__fpcHead = head; widget.__fpcNom = nomPage;
                observer.observe( widget );
            } else {
                hydrateNom( ctx, head, nomPage );
            }
        } );
    }

    /* --------------------------------------------------------------------- *
     *  Batched API: one titles= query per ≤50 pages, in-flight dedupe, cache,
     *  ≤MAX_CONCURRENT simultaneous batches, maxlag on reads, cancellation.
     * --------------------------------------------------------------------- */
    function makeApi( api ) {
        var revCache = {};      // nomPage -> Promise<context-rev>
        var iiCache = {};       // fileTitle -> Promise<imageinfo>
        var revQueue = [];      // pending { title, resolve, reject }
        var iiQueue = [];
        var revScheduled = false, iiScheduled = false;
        var active = 0;

        function runBatch( fn ) {
            if ( active >= MAX_CONCURRENT ) { setTimeout( function () { runBatch( fn ); }, 80 ); return; }
            active++;
            fn().then( finish, finish );
            function finish() { active--; }
        }

        function flushRev() {
            revScheduled = false;
            while ( revQueue.length ) {
                var batch = revQueue.splice( 0, BATCH_LIMIT );
                ( function ( batch ) {
                    runBatch( function () {
                        var titles = batch.map( function ( b ) { return b.title; } );
                        return api.get( {
                            action: 'query', titles: titles.join( '|' ),
                            prop: 'revisions', rvprop: 'ids|timestamp|content', rvslots: 'main',
                            curtimestamp: 1, maxlag: 5, format: 'json', formatversion: 2
                        } ).then( function ( res ) {
                            var byTitle = {};
                            var pages = ( res && res.query && res.query.pages ) || [];
                            var cur = res && res.curtimestamp;
                            pages.forEach( function ( p ) {
                                byTitle[ ( p.title || '' ).replace( /_/g, ' ' ) ] = p;
                            } );
                            batch.forEach( function ( b ) {
                                var p = byTitle[ b.title.replace( /_/g, ' ' ) ];
                                if ( !p || p.missing || !p.revisions || !p.revisions.length ) {
                                    b.resolve( { missing: true } );
                                } else {
                                    var rev = p.revisions[ 0 ];
                                    b.resolve( { wikitext: rev.slots.main.content, revid: rev.revid, timestamp: rev.timestamp, curtimestamp: cur } );
                                }
                            } );
                        }, function ( err ) { batch.forEach( function ( b ) { b.reject( err ); } ); } );
                    } );
                } )( batch );
            }
        }

        function flushIi() {
            iiScheduled = false;
            while ( iiQueue.length ) {
                var batch = iiQueue.splice( 0, BATCH_LIMIT );
                ( function ( batch ) {
                    runBatch( function () {
                        var titles = batch.map( function ( b ) { return b.title; } );
                        return api.get( {
                            action: 'query', titles: titles.join( '|' ),
                            prop: 'imageinfo|duplicatefiles', iiprop: Metrics.IIPROP,
                            iiurlwidth: 320, dflimit: 5, maxlag: 5, format: 'json', formatversion: 2
                        } ).then( function ( res ) {
                            var byTitle = {};
                            ( ( res && res.query && res.query.pages ) || [] ).forEach( function ( p ) {
                                byTitle[ ( p.title || '' ).replace( /_/g, ' ' ) ] = p;
                            } );
                            batch.forEach( function ( b ) {
                                var p = byTitle[ b.title.replace( /_/g, ' ' ) ];
                                if ( !p || p.missing || !p.imageinfo || !p.imageinfo.length ) { b.resolve( null ); return; }
                                var ii = p.imageinfo[ 0 ];
                                ii.duplicatefiles = p.duplicatefiles || [];
                                b.resolve( ii );
                            } );
                        }, function ( err ) { batch.forEach( function ( b ) { b.reject( err ); } ); } );
                    } );
                } )( batch );
            }
        }

        return {
            /** Read a nomination subpage (cached, batched). */
            revision: function ( nomPage ) {
                if ( revCache[ nomPage ] ) return revCache[ nomPage ];
                var p = new Promise( function ( resolve, reject ) {
                    revQueue.push( { title: nomPage, resolve: resolve, reject: reject } );
                } );
                if ( !revScheduled ) { revScheduled = true; setTimeout( flushRev, 60 ); }
                revCache[ nomPage ] = p;
                // Don't let a transient API failure poison the cache. A rejected
                // promise must NOT stay cached, or every later call returns the
                // stale rejection until reload. Drop it so the next call retries.
                p.catch( function () { if ( revCache[ nomPage ] === p ) { delete revCache[ nomPage ]; } } );
                return p;
            },
            /** Invalidate a cached revision (after we edit it). */
            invalidate: function ( nomPage ) { delete revCache[ nomPage ]; },
            /** Fresh (uncached) read for the read-modify-write edit path. */
            freshRevision: function ( nomPage ) {
                return api.get( {
                    action: 'query', titles: nomPage, prop: 'revisions',
                    rvprop: 'ids|timestamp|content', rvslots: 'main', curtimestamp: 1,
                    format: 'json', formatversion: 2
                } ).then( function ( res ) {
                    var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
                    if ( !p.revisions || !p.revisions.length ) return { missing: true };
                    var rev = p.revisions[ 0 ];
                    return { wikitext: rev.slots.main.content, revid: rev.revid, timestamp: rev.timestamp, curtimestamp: res.curtimestamp };
                } );
            },
            /** Imageinfo for a File: title (cached, batched). */
            imageInfo: function ( fileTitle ) {
                if ( iiCache[ fileTitle ] ) return iiCache[ fileTitle ];
                var p = new Promise( function ( resolve, reject ) {
                    iiQueue.push( { title: fileTitle, resolve: resolve, reject: reject } );
                } );
                if ( !iiScheduled ) { iiScheduled = true; setTimeout( flushIi, 60 ); }
                iiCache[ fileTitle ] = p;
                // Same anti-poisoning guard as revision(). A rejected fetch
                // must not remain cached, or the file's metrics panel stays
                // broken until reload after one transient blip.
                p.catch( function () { if ( iiCache[ fileTitle ] === p ) { delete iiCache[ fileTitle ]; } } );
                return p;
            }
        };
    }

    /* --------------------------------------------------------------------- *
     *  Heading / nom resolution
     * --------------------------------------------------------------------- */
    function headingNomPage( head ) {
        var editLink = head.querySelector( '.mw-editsection a[href*="title="]' );
        if ( editLink ) {
            try {
                var url = new URL( editLink.href, location.href );
                var title = url.searchParams.get( 'title' );
                if ( title ) {
                    title = title.replace( /_/g, ' ' );
                    if ( /^Commons:Featured picture candidates\/(File:|Set\/|removal\/)/.test( title ) ) return title;
                }
            } catch ( e ) {}
        }
        var link = head.querySelector( 'a[href*="/wiki/File:"]' );
        if ( link ) {
            var raw = decodeURIComponent( link.getAttribute( 'href' ).replace( /^\/wiki\//, '' ) );
            if ( /^File:/.test( raw ) ) return 'Commons:Featured picture candidates/' + raw;
        }
        return null;
    }

    function findHeadingForNom( nomPage ) {
        var headings = document.querySelectorAll( '.mw-heading' );
        for ( var i = 0; i < headings.length; i++ ) {
            var editLink = headings[ i ].querySelector( '.mw-editsection a[href*="title="]' );
            if ( !editLink ) continue;
            try {
                var url = new URL( editLink.href, location.href );
                if ( ( url.searchParams.get( 'title' ) || '' ).replace( /_/g, ' ' ) === nomPage ) return headings[ i ];
            } catch ( e ) {}
        }
        return null;
    }

    /* --------------------------------------------------------------------- *
     *  Per-nom hydration: load context, render metrics + apply gating.
     * --------------------------------------------------------------------- */
    function hydrateNom( ctx, head, nomPage ) {
        var widget = findWidget( nomPage ) || attachWidget( ctx, head, nomPage );
        return Promise.all( [ loadNomContext( ctx, nomPage ), ctx.userInfoPromise ] ).then( function ( arr ) {
            var nom = arr[ 0 ];
            nom.userInfo = arr[ 1 ];
            applyContext( ctx, widget, nom );
            renderExifEngine( ctx, head, nom );
            widget._hydrating = false;
            widget._hydrateFails = 0;
            if ( ctx.observer ) ctx.observer.unobserve( widget ); // hydrated OK → stop watching
        } ).catch( function ( err ) {
            // A transient batched-API failure (maxlag/503/network) rejected the
            // load (or a render threw). Never leave a bare "FPC:", show a visible,
            // retriable control. The batched readers already dropped the rejected
            // cache entry (anti-poison), so a retry genuinely re-fetches.
            widget._hydrating = false;
            widget._hydrateFails = ( widget._hydrateFails || 0 ) + 1;
            if ( typeof console !== 'undefined' && console.error ) {
                console.error( 'FPC voter: hydrate failed for', nomPage, err );
            }
            Array.prototype.slice.call( widget.querySelectorAll( '.fpc-voter-already, .fpc-voter-retry' ) )
                .forEach( function ( el ) { el.remove(); } );
            appendBadge( widget, 'could not load this nomination (network or server busy)', 'fpc-voter-already' );
            var retry = document.createElement( 'button' );
            retry.type = 'button';
            retry.className = 'fpc-voter-btn fpc-voter-retry';
            retry.textContent = '↻ Retry';
            retry.title = 'Reload this nomination';
            retry.style.background = '#6b7280';
            retry.addEventListener( 'click', function ( e ) {
                e.preventDefault();
                if ( widget._hydrating ) return;
                widget._hydrating = true;
                hydrateNom( ctx, head, nomPage );
            } );
            widget.appendChild( retry );
            // Auto-retry on the next intersection (scroll away + back), but cap it
            // so a genuine (non-transient) failure can't loop forever, after a few
            // fails stop auto-watching and rely on the manual Retry button only.
            if ( ctx.observer ) {
                if ( widget._hydrateFails >= 3 ) ctx.observer.unobserve( widget );
                else ctx.observer.observe( widget );
            }
        } );
    }

    function loadNomContext( ctx, nomPage ) {
        return ctx.Api.revision( nomPage ).then( function ( rev ) {
            if ( rev.missing ) return { missing: true, nomPage: nomPage };
            var wt = rev.wikitext;
            var end = Wikitext.votingEndDate( wt );
            var start = end ? new Date( end.getTime() - VOTING_DAYS * 86400000 ) : Wikitext.nominationStartDate( wt );
            var ageDays = start ? ( Date.now() - start.getTime() ) / 86400000 : null;
            var nominator = Wikitext.detectNominator( wt );
            var isRemoval = /\/removal\//i.test( nomPage );
            var isSet = /\/Set\//i.test( nomPage ) || Wikitext.hasGallery( wt );
            // The versions voted on apart, read as the close reads them, so a
            // version posted under its own heading after the votes began counts.
            var versions = isRemoval || isSet ? [] : Count.versions( wt );
            var isAltNom = versions.length > 1;
            var images = isAltNom ? versions.map( function ( v ) { return v.file; } ) : Wikitext.detectImages( wt );
            var expired = end ? Date.now() >= end.getTime() : ( ageDays !== null && ageDays >= VOTING_DAYS );
            return {
                nomPage: nomPage, wikitext: wt, revid: rev.revid, timestamp: rev.timestamp,
                nominator: nominator,
                votePattern: Wikitext.votePattern( wt, start, /\/removal\//i.test( nomPage ) ),
                priorVotes: Wikitext.findUserVotes( wt, ctx.userName ),
                closed: Wikitext.isClosed( wt ),
                cancelled: Wikitext.detectCancellation( wt, nominator ),
                startDate: start, endDate: end, ageDays: ageDays, expired: expired,
                fifthDayClosed: Wikitext.checkFifthDayRule( wt, ageDays, { nomPage: nomPage, isAltNom: isAltNom, images: images } ),
                images: images, isAltNom: isAltNom, versions: versions,
                isRemoval: isRemoval,
                // As FPCBot and fpc-archiver.js tell one: more than one image,
                // or a delist-and-replace vote already cast.
                delistAndReplace: isRemoval && ( Count.estimateImageCount( wt ) > 1 || Count.hasDelistAndReplaceVote( wt ) ),
                isSet: isSet
            };
        } );
    }

    /* --------------------------------------------------------------------- *
     *  Toolbar
     * --------------------------------------------------------------------- */
    function voteSetFor( nom ) {
        if ( !nom.isRemoval ) return PROMO_VOTES;
        return DELIST_VOTES.filter( function ( v ) { return !v.replaceOnly || nom.delistAndReplace; } );
    }

    function findWidget( nomPage ) {
        var rows = document.querySelectorAll( '.fpc-voter-toolbar' );
        for ( var i = 0; i < rows.length; i++ ) if ( rows[ i ].dataset.nom === nomPage ) return rows[ i ];
        return null;
    }

    function attachWidget( ctx, head, nomPage ) {
        var existing = findWidget( nomPage );
        if ( existing ) return existing;
        var wrap = document.createElement( 'div' );
        wrap.className = 'fpc-voter-toolbar fpc-voter-toolbar-bottom';
        wrap.dataset.nom = nomPage;
        wrap._nomPage = nomPage;
        wrap._head = head;
        wrap._ctx = ctx;
        // Buttons are (re)built in applyContext once we know promotion vs delist.
        insertToolbarAtBottomOfNom( wrap, head, nomPage );
        return wrap;
    }

    function buildToolbarButtons( ctx, widget, nom ) {
        var voteSet = voteSetFor( nom );
        var secondary = [];
        // Vote buttons stay; the non-vote actions (Comment/Question/Request/Info/
        // Withdraw) collapse into one "⋯ More" dropdown together with the quick
        // critique tags.
        voteSet.forEach( function ( v ) {
            if ( !v.isVote ) { secondary.push( v ); return; }
            var btn = document.createElement( 'button' );
            btn.dataset.voteLabel = v.label; // lets options hide specific buttons via CSS
            btn.type = 'button';
            btn.className = 'fpc-voter-btn';
            btn.dataset.voteKind = 'vote';
            btn.dataset.role = v.role;
            btn.textContent = v.short || v.label;
            btn.title = 'Vote ' + v.label + ' on ' + nom.nomPage;
            btn.style.background = v.color;
            btn.addEventListener( 'click', function ( e ) {
                e.preventDefault();
                openPanel( ctx, widget, nom.nomPage, v );
            } );
            widget.appendChild( btn );
        } );
        buildMoreDropdown( ctx, widget, nom, secondary, voteSet );
    }

    // The "⋯ More" dropdown: secondary discussion actions + quick critique tags.
    function buildMoreDropdown( ctx, widget, nom, secondary, voteSet ) {
        var commentCfg = voteSet.filter( function ( v ) { return v.label === 'Comment'; } )[ 0 ];
        var wrap = document.createElement( 'span' );
        wrap.className = 'fpc-voter-more-wrap fpc-voter-btn-sep';
        var btn = document.createElement( 'button' );
        btn.type = 'button';
        btn.className = 'fpc-voter-btn fpc-voter-more-btn';
        btn.textContent = '⋯ More';
        btn.title = 'Comment / Question / Request / Info / Withdraw and quick critique tags ({{OE}}, {{CA}}, …)';
        var menu = document.createElement( 'div' );
        menu.className = 'fpc-voter-more-menu';
        // The list opens in the browser's top layer, above everything on the
        // page. Seen on 6 November 2026 on the candidate list, where it opened
        // under the information box of the nomination below. That box hangs
        // from the body with a z-index of 9998, and this list lives in the page
        // content, which Vector makes a stacking context of its own
        // (.vector-body and .mw-page-container both have z-index 0), so no
        // z-index given to the list could lift it over the box. A browser
        // without popovers keeps the list where it was, as before.
        var topLayer = typeof menu.showPopover === 'function';
        if ( topLayer ) menu.setAttribute( 'popover', 'manual' );
        var following = 0;
        // In the top layer the list is placed in page coordinates, so that it
        // scrolls with the page and makes the page longer when it reaches past
        // the end, as it did in place. Placed against the window, its last
        // items could not be scrolled to at the foot of a nomination page.
        // While open it is put back under its button on every frame, as the
        // image above grows when its box fills in. It closes once its button
        // has left the page, as when a refresh or a new set of buttons takes
        // the old ones away, and once the browser has closed it by itself.
        function placeMenu() {
            if ( !document.body.contains( btn ) || !menu.matches( ':popover-open' ) ) { closeMenu(); return; }
            var r = btn.getBoundingClientRect();
            menu.style.top = ( r.bottom + window.pageYOffset + 3 ) + 'px';
            menu.style.left = ( r.left + window.pageXOffset ) + 'px';
            following = requestAnimationFrame( placeMenu );
        }
        function closeMenu() {
            wrap.classList.remove( 'open' );
            document.removeEventListener( 'mousedown', onDoc, true );
            if ( topLayer ) {
                cancelAnimationFrame( following );
                if ( menu.matches( ':popover-open' ) ) menu.hidePopover();
            }
        }
        function onDoc( e ) { if ( !wrap.contains( e.target ) ) closeMenu(); }
        function addItem( label, role, cls, onClick ) {
            var it = document.createElement( 'button' );
            it.type = 'button';
            it.className = 'fpc-voter-menu-item' + ( cls ? ' ' + cls : '' );
            if ( role ) it.dataset.role = role;
            it.textContent = label;
            it.addEventListener( 'click', function ( e ) { e.preventDefault(); closeMenu(); onClick(); } );
            menu.appendChild( it );
            return it;
        }
        secondary.forEach( function ( v ) {
            addItem( v.label, v.role, null, function () { openPanel( ctx, widget, nom.nomPage, v ); } );
        } );
        if ( commentCfg && CRITIQUE_TAGS.length ) {
            var hdr = document.createElement( 'div' );
            hdr.className = 'fpc-voter-menu-hdr';
            hdr.textContent = 'Quick critique (added to a comment)';
            menu.appendChild( hdr );
            CRITIQUE_TAGS.forEach( function ( t ) {
                addItem( t.label, 'any', 'fpc-voter-tag', function () {
                    openPanel( ctx, widget, nom.nomPage, commentCfg, null, t.tpl + ' ' );
                } );
            } );
        }
        btn.addEventListener( 'click', function ( e ) {
            e.preventDefault(); e.stopPropagation();
            if ( wrap.classList.contains( 'open' ) ) { closeMenu(); return; }
            wrap.classList.add( 'open' );
            document.addEventListener( 'mousedown', onDoc, true );
            if ( topLayer ) { menu.showPopover(); placeMenu(); }
        } );
        // Left open from the keyboard, the list in the top layer would cover
        // everything, this script's own windows too, so it closes once focus
        // moves on to something outside it.
        wrap.addEventListener( 'focusout', function ( e ) {
            if ( e.relatedTarget && !wrap.contains( e.relatedTarget ) && wrap.classList.contains( 'open' ) ) closeMenu();
        } );
        wrap.appendChild( btn ); wrap.appendChild( menu );
        widget.appendChild( wrap );
    }

    /* --------------------------------------------------------------------- *
     *  Gating, show/hide buttons by nom state, eligibility, role, prior votes.
     * --------------------------------------------------------------------- */
    function applyContext( ctx, widget, nom ) {
        // Reset: drop any prior badges / generated buttons, keep the hint. The
        // wrap of the More list goes as well, or each new set of buttons left
        // an empty one behind, its list still open when it had been.
        Array.prototype.slice.call( widget.querySelectorAll( '.fpc-voter-btn, .fpc-voter-more-wrap, .fpc-voter-already, .fpc-voter-nominator, .fpc-voter-votepattern, .fpc-voter-blocked' ) )
            .forEach( function ( el ) { el.remove(); } );
        if ( nom.missing ) {
            appendBadge( widget, 'nomination subpage not found / deleted', 'fpc-voter-already' );
            return;
        }
        widget._nom = nom;
        if ( !nom.closed ) flagBlockedVotes( ctx, widget, nom );
        buildToolbarButtons( ctx, widget, nom );
        renderVotePatternBadge( widget, nom.votePattern );

        var nominator = nom.nominator || '';
        var isNominator = nominator && Util.userEquals( nominator, ctx.userName );
        widget._isNominator = isNominator;

        // 1. Closed / cancelled -> hide all vote/comment buttons.
        if ( nom.closed || nom.cancelled ) {
            hideButtons( widget, '.fpc-voter-btn' );
            appendBadge( widget, nom.closed ? 'closed' : nom.cancelled, 'fpc-voter-already' );
            return;
        }
        // 2. Expired or 5th-day closed -> hide all buttons.
        if ( nom.expired || nom.fifthDayClosed ) {
            hideButtons( widget, '.fpc-voter-btn' );
            var label = nom.expired ? 'voting ended' :
                ( nom.fifthDayClosed === 'hopeless' ? 'closed by 5th-day rule (hopeless)' : 'closed by 5th-day rule (clear winner)' );
            appendBadge( widget, label, 'fpc-voter-already' );
            return;
        }
        // 3. Eligibility (waived for own nomination).
        var info = nom.userInfo || {};
        if ( !info.eligible && !isNominator ) {
            hideButtons( widget, '.fpc-voter-btn[data-vote-kind="vote"]' );
            // The rule as the closer applies it, so the person is told the
            // edits that count, not their whole edit count.
            appendBadge( widget, 'voting needs an account ' + ELIGIBLE_DAYS + ' days old with ' + ELIGIBLE_EDITS +
                ' edits outside user and talk pages (you: ' +
                ( typeof info.ageDays === 'number' ? info.ageDays.toFixed( 0 ) + ' days' : '?' ) + ', ' +
                ( typeof info.qualifying === 'number' ? info.qualifying + ' such edits' : ( info.editcount || 0 ) + ' edits in all' ) + ')',
                'fpc-voter-already' );
        }
        // 4. Role restrictions.
        widget.querySelectorAll( '.fpc-voter-btn, .fpc-voter-menu-item' ).forEach( function ( btn ) {
            if ( btn.dataset.role === 'nominator' && !isNominator ) btn.style.display = 'none';
            if ( btn.dataset.role === 'non-nominator' && isNominator ) btn.style.display = 'none';
        } );

        // 5. Prior votes. Struck votes are retracted -> don't block.
        var live = ( nom.priorVotes || [] ).filter( function ( v ) { return !v.struck; } );
        var struck = ( nom.priorVotes || [] ).filter( function ( v ) { return v.struck; } );
        widget._priorVotes = live;
        // Attach the per-line editor to any signed line by the current user,
        // whether it is a vote or a plain follow-up comment.
        attachInlineVoteEdit( ctx, widget, nom );

        if ( !nom.isAltNom ) {
            if ( live.length ) {
                hideButtons( widget, '.fpc-voter-btn[data-vote-kind="vote"]' );
                appendBadge( widget, 'Already voted: ' + live.map( describeVote ).join( '; ' ), 'fpc-voter-already' );
                // The same button as on a nomination with alternatives, which
                // is where the documentation of the script says it is.
                appendEditVoteButton( ctx, widget );
                tagVotesForBlur( widget._head, ctx.userName );
                attachThankButtons( ctx, widget._head, widget._nomPage, isNominator, nom );
            } else {
                if ( struck.length ) appendBadge( widget, 'Your earlier vote was struck, you may re-vote', 'fpc-voter-nominator' );
                if ( isNominator ) appendBadge( widget, 'you are the nominator', 'fpc-voter-nominator' );
                // Nominators who only posted {{Info}} (no self-support) still get
                // the per-line 🙏 and the "Thank all supporters" button.
                attachThankButtons( ctx, widget._head, widget._nomPage, isNominator, nom );
            }
            return;
        }
        // Multi-alt: render per-alt vote rows for uncovered alts.
        hideButtons( widget, '.fpc-voter-btn[data-vote-kind="vote"]' );
        var covered = {};
        live.forEach( function ( v ) {
            v.alt = 'alt ' + ( Count.versionOfLine( nom.versions, v.line ) + 1 );
            covered[ v.alt ] = true;
        } );
        widget._uncoveredAlts = nom.images.map( function ( _, i ) { return 'alt ' + ( i + 1 ); } )
            .filter( function ( a ) { return !covered[ a ]; } );
        if ( live.length ) { appendBadge( widget, 'You voted: ' + live.map( describeVote ).join( '; ' ), 'fpc-voter-already' ); appendEditVoteButton( ctx, widget ); }
        else if ( isNominator ) appendBadge( widget, 'you are the nominator', 'fpc-voter-nominator' );

        nom.images.forEach( function ( fname, i ) {
            var altSlot = 'alt ' + ( i + 1 );
            if ( covered[ altSlot ] ) return;
            if ( !info.eligible && !isNominator ) return;
            voteSetFor( nom ).filter( function ( v ) { return v.isVote; } ).forEach( function ( v ) {
                if ( v.role === 'nominator' && !isNominator ) return;
                if ( v.role === 'non-nominator' && isNominator ) return;
                var btn = document.createElement( 'button' );
                btn.type = 'button';
                btn.className = 'fpc-voter-btn';
                btn.dataset.voteKind = 'vote';
                btn.textContent = v.label + ' ' + altSlot;
                btn.title = v.label + ' on ' + altSlot + ' (' + fname + ')';
                btn.style.background = v.color;
                btn.addEventListener( 'click', function ( e ) { e.preventDefault(); openPanel( ctx, widget, nom.nomPage, v, altSlot ); } );
                widget.appendChild( btn );
            } );
        } );
    }

    function hideButtons( widget, sel ) {
        widget.querySelectorAll( sel ).forEach( function ( b ) { b.style.display = 'none'; } );
    }
    function appendBadge( widget, text, cls ) {
        var b = document.createElement( 'span' ); b.className = cls; b.textContent = text; widget.appendChild( b );
    }
    // Accounts blocked for sock puppetry among the people whose votes count,
    // read with one list=users request per fifty new names and kept for the
    // page. Shown while the nomination is open, when one more vote can still
    // settle it: on 30 October 2026 two accounts of one person were blocked
    // after voting on 214 nominations, and the closed ones that rested on their
    // votes could then only be argued over.
    var voterBlocks = {};          // canonical name -> Count.sockBlockOf() or null
    var voterBlocksPending = {};   // canonical name -> the read under way

    function readVoterBlocks( api, names ) {
        var waits = [], fresh = [];
        names.forEach( function ( n ) {
            if ( Object.prototype.hasOwnProperty.call( voterBlocks, n ) ) return;
            if ( voterBlocksPending[ n ] ) {
                if ( waits.indexOf( voterBlocksPending[ n ] ) < 0 ) waits.push( voterBlocksPending[ n ] );
                return;
            }
            if ( fresh.indexOf( n ) < 0 ) fresh.push( n );
        } );
        for ( var i = 0; i < fresh.length; i += 50 ) {
            ( function ( batch ) {
                var p = Promise.resolve( api.get( {
                    action: 'query', list: 'users', ususers: batch.join( '|' ), usprop: 'blockinfo',
                    format: 'json', formatversion: 2
                } ) ).then( function ( res ) {
                    ( res && res.query && res.query.users || [] ).forEach( function ( u ) {
                        voterBlocks[ Count.canonUser( u.name ) ] = Count.sockBlockOf( u );
                    } );
                    batch.forEach( function ( n ) {
                        if ( !Object.prototype.hasOwnProperty.call( voterBlocks, n ) ) voterBlocks[ n ] = null;
                        delete voterBlocksPending[ n ];
                    } );
                }, function () {
                    // Unread, so the next hydration asks again; no warning is shown.
                    batch.forEach( function ( n ) { delete voterBlocksPending[ n ]; } );
                } );
                batch.forEach( function ( n ) { voterBlocksPending[ n ] = p; } );
                waits.push( p );
            }( fresh.slice( i, i + 50 ) ) );
        }
        return Promise.all( waits ).then( function () { return voterBlocks; } );
    }

    /**
     * What the warning says: whose vote, why the account is blocked, and where
     * the nomination stands without those votes, which is where it stands if
     * the closer strikes them.
     *
     * @param {Object} b Count.blockedVotes()
     * @param {boolean} delist
     * @returns {string}
     */
    function blockedVotesText( b, delist ) {
        var pro = delist ? 'delist vote' : 'support', con = delist ? 'keep vote' : 'oppose';
        var kindName = function ( k ) { return k === 'support' ? pro : k === 'oppose' ? con : k; };
        var plural = function ( n, w ) { return n + ' ' + w + ( n === 1 ? '' : 's' ); };
        var lines = b.votes.map( function ( v ) {
            return v.signer + ' (' + kindName( v.kind ) + '): blocked for abusing multiple accounts' +
                ( v.block.by ? ' by ' + v.block.by : '' ) +
                ( v.block.at ? ' on ' + String( v.block.at ).slice( 0, 10 ) : '' ) + '.';
        } );
        var w = b.without;
        var passes = w.support >= 7 && w.support >= 2 * w.oppose;
        var need = Math.max( 7 - w.support, 2 * w.oppose - w.support );
        lines.push( 'Without ' + ( b.votes.length === 1 ? 'it' : 'them' ) + ': ' + plural( w.support, pro ) + ', ' +
            plural( w.oppose, con ) + ', which ' + ( passes ? 'passes.' : 'needs ' + plural( need, 'more ' + pro ) + '.' ) );
        lines.push( 'Whether such votes count is for the closer to decide.' );
        return lines.join( '\n' );
    }

    function flagBlockedVotes( ctx, widget, nom ) {
        if ( !nom.wikitext ) return;
        var delist = !!nom.isRemoval;
        var names = Count.counted( nom.wikitext, nom.startDate, delist ).map( function ( r ) {
            return Count.canonUser( r.signer );
        } );
        if ( !names.length ) return;
        readVoterBlocks( ctx.api, names ).then( function ( blocks ) {
            var b = Count.blockedVotes( nom.wikitext, nom.startDate, delist, blocks );
            Array.prototype.slice.call( widget.querySelectorAll( '.fpc-voter-blocked' ) )
                .forEach( function ( el ) { el.remove(); } );
            if ( !b.votes.length ) return;
            var badge = document.createElement( 'span' );
            badge.className = 'fpc-voter-blocked';
            badge.textContent = '⚠ ' + ( b.votes.length === 1 ? '1 vote' : b.votes.length + ' votes' ) +
                ' from a blocked account';
            badge.title = blockedVotesText( b, delist );
            widget.appendChild( badge );
        }, function () {} );
    }

    function renderVotePatternBadge( widget, p ) {
        if ( !p || !p.total ) return;
        var b = document.createElement( 'span' );
        b.className = 'fpc-voter-votepattern fpc-voter-votepattern-' + ( p.tone || 'quiet' );
        b.textContent = 'pattern: ' + p.label + ' (' + p.s + ( p.delist ? 'D/' : 'S/' ) + p.o + ( p.delist ? 'K' : 'O' ) +
            ( p.n ? '/' + p.n + 'N' : '' ) + ')';
        var title = 'Voting pattern only; not evidence by itself. ' +
            p.s + ( p.delist ? ' delist, ' : ' support, ' ) + p.o + ( p.delist ? ' keep, ' : ' oppose, ' ) + p.n + ' neutral.';
        if ( p.supSpanFromStartH !== null && p.supSpanFromStartH !== undefined ) {
            title += ' Supports arrived across about ' + formatHours( p.supSpanFromStartH ) + ' from nomination start.';
        }
        if ( p.o > 0 ) title += ( p.delist ? ' Delist votes before the first keep: ' : ' Supports before the first oppose: ' ) +
            p.supBeforeOpp + '.';
        b.title = title;
        widget.appendChild( b );
    }
    function formatHours( h ) {
        if ( h === null || h === undefined || !isFinite( h ) ) return '?';
        if ( h < 1 ) return Math.round( h * 60 ) + 'm';
        if ( h < 48 ) return Math.round( h ) + 'h';
        return Math.round( h / 24 ) + 'd';
    }
    function appendEditVoteButton( ctx, widget ) {
        if ( widget.querySelector( '.fpc-voter-edit-vote' ) ) return;
        var btn = document.createElement( 'button' );
        btn.type = 'button';
        btn.className = 'fpc-voter-btn fpc-voter-edit-vote';
        btn.textContent = '✏ Edit my vote';
        btn.title = 'Strike or change your existing vote on this nom';
        btn.style.background = '#7c3aed';
        btn.addEventListener( 'click', function ( e ) { e.preventDefault(); openEditVotePanel( ctx, widget, widget._nomPage ); } );
        widget.appendChild( btn );
    }
    // The user's live votes on a page. With alternatives each carries the
    // version it sits under, 'alt 1' for the first, as the close counts it.
    function votesByVersion( wt, userName, alternatives ) {
        var vs = alternatives ? Count.versions( wt ) : [];
        return Wikitext.findUserVotes( wt, userName ).filter( function ( v ) { return !v.struck; } ).map( function ( v ) {
            if ( alternatives ) v.alt = 'alt ' + ( Count.versionOfLine( vs, v.line ) + 1 );
            return v;
        } );
    }

    function describeVote( v ) {
        var s = v.label;
        if ( v.alt ) s += ' (' + v.alt + ')';
        if ( v.informal ) s += ' (in discussion)';
        if ( v.struck ) s += ' (struck)';
        return s;
    }


    /* --------------------------------------------------------------------- *
     *  Vote panel
     * --------------------------------------------------------------------- */
    function openPanel( ctx, anchor, nomPage, vote, forcedAlt, prefill ) {
        closeOpenPanel();
        var nom = anchor._nom || {};
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-voter-panel';
        panel.dataset.nom = nomPage;
        panel.setAttribute( 'role', 'dialog' );
        panel.setAttribute( 'aria-label', vote.label + ' on this nomination' );

        var altSelect = buildAltControl( panel, nom, forcedAlt, anchor );

        var textarea = document.createElement( 'textarea' );
        textarea.placeholder = 'Optional rationale (signature added automatically)';
        textarea.rows = 3;
        textarea.setAttribute( 'aria-label', 'Rationale' );
        if ( prefill ) textarea.value = prefill; // e.g. a critique tag "{{OE}} "
        var status = document.createElement( 'div' );
        status.className = 'fpc-voter-status';
        status.setAttribute( 'role', 'status' );
        status.setAttribute( 'aria-live', 'polite' );
        if ( vote.isVote ) status.textContent = 'Checking your previous votes…';

        var bar = document.createElement( 'div' );
        bar.className = 'fpc-voter-bar';
        var submitBtn = button( 'Submit ' + vote.label, 'fpc-voter-submit', vote.color );
        var cancelBtn = button( 'Cancel', 'fpc-voter-cancel', '#6b7280' );
        bar.appendChild( submitBtn ); bar.appendChild( cancelBtn );

        panel.appendChild( textarea );
        panel.appendChild( status );
        panel.appendChild( bar );
        insertPanelAtBottomOfNom( panel, anchor, nomPage );
        textarea.focus();
        panel.addEventListener( 'keydown', function ( e ) { if ( e.key === 'Escape' ) panel.remove(); } );
        cancelBtn.addEventListener( 'click', function () { panel.remove(); } );

        if ( vote.isVote ) {
            submitBtn.disabled = true;
            ctx.Api.revision( nomPage ).then( function ( rev ) {
                var prior = rev.missing ? [] : votesByVersion( rev.wikitext, ctx.userName, !!altSelect );
                function gate() {
                    var sel = altSelect ? Wikitext.normalizeAlt( altSelect.value.replace( /^alt\s*/i, '' ) ) : '';
                    var conflict = prior.filter( function ( v ) { return v.alt === ( sel || 'alt 1' ); } );
                    if ( !altSelect && prior.length ) conflict = prior; // single-image: any prior blocks
                    if ( conflict.length ) {
                        status.className = 'fpc-voter-status fpc-voter-status-block';
                        status.innerHTML = 'You already voted <b>' + conflict.map( describeVote ).join( '; ' ) + '</b>' +
                            ( altSelect ? ' on <code>' + Util.escapeHtml( sel || 'alt 1' ) + '</code>. Pick a different alternative.' :
                                '. One vote per nomination, use Comment / Edit my vote instead.' );
                        submitBtn.disabled = true;
                    } else if ( prior.length && altSelect ) {
                        status.className = 'fpc-voter-status fpc-voter-status-warn';
                        status.innerHTML = 'Previous vote(s): <b>' + prior.map( describeVote ).join( '; ' ) + '</b>. This will be ADDITIONAL.';
                        submitBtn.disabled = false;
                    } else { status.style.display = 'none'; submitBtn.disabled = false; }
                }
                gate();
                if ( altSelect ) altSelect.addEventListener( 'change', gate );
            }, function () {
                status.className = 'fpc-voter-status fpc-voter-status-warn';
                status.textContent = 'Could not verify previous votes. Submitting is still allowed.';
                submitBtn.disabled = false;
            } );
        } else { status.remove(); }

        submitBtn.addEventListener( 'click', function () {
            // Disable synchronously BEFORE the async freshRevision read, so a
            // fast double-click cannot fire two submits that each pass the
            // TOCTOU re-check and append the vote twice (MediaWiki merges
            // same-user edit conflicts rather than rejecting them). resetPanel /
            // failPanel re-enable the button on any abort/retry path.
            if ( submitBtn.disabled ) return;
            submitBtn.disabled = true;
            submitVote( ctx, nomPage, vote, textarea.value.trim(), panel );
        } );
    }

    function buildAltControl( panel, nom, forcedAlt, anchor ) {
        var images = ( nom && nom.images ) || [];
        if ( forcedAlt ) {
            var hidden = document.createElement( 'input' );
            hidden.type = 'hidden'; hidden.className = 'fpc-voter-alt'; hidden.value = forcedAlt;
            panel.appendChild( hidden );
            var info = document.createElement( 'div' );
            info.className = 'fpc-voter-alt-fixed';
            var idx = parseInt( forcedAlt.replace( /\D/g, '' ), 10 ) - 1;
            info.innerHTML = '<b>Voting on:</b> ' + Util.escapeHtml( forcedAlt + ( images[ idx ] ? ' (' + images[ idx ] + ')' : '' ) );
            panel.appendChild( info );
            return hidden;
        }
        if ( !nom || !nom.isAltNom || images.length <= 1 ) return null;
        var label = document.createElement( 'label' );
        label.className = 'fpc-voter-alt-label';
        label.textContent = 'For which version?';
        var sel = document.createElement( 'select' );
        sel.className = 'fpc-voter-alt';
        images.forEach( function ( f, i ) {
            var opt = document.createElement( 'option' ); opt.value = 'alt ' + ( i + 1 ); opt.textContent = 'alt ' + ( i + 1 ) + ', ' + f; sel.appendChild( opt );
        } );
        var uncovered = ( anchor && anchor._uncoveredAlts ) || [];
        if ( uncovered.length ) sel.value = uncovered[ 0 ];
        label.appendChild( document.createElement( 'br' ) );
        label.appendChild( sel );
        panel.appendChild( label );
        return sel;
    }

    /* --------------------------------------------------------------------- *
     *  Submit (vote), preventive checks, then conflict-safe write.
     * --------------------------------------------------------------------- */
    function submitVote( ctx, nomPage, vote, rationale, panel ) {
        if ( vote.tpl === '{{Oppose}}' || vote.tpl === '{{Weak oppose}}' ) {
            var why = analyseOpposeText( rationale );
            if ( why && !window.confirm( why + '\n\nSubmit the vote anyway?' ) ) { resetPanel( panel, vote ); return; }
        }
        if ( !vote.isVote ) { doSubmitVote( ctx, nomPage, vote, rationale, panel ); return; }
        // Freshness speed-bump + submit-time duplicate re-check on a FRESH read.
        ctx.Api.freshRevision( nomPage ).then( function ( rev ) {
            if ( rev.missing ) { failPanel( panel, vote, 'nomination subpage is missing' ); return; }
            var start = Wikitext.startDate( rev.wikitext );
            var seconds = start ? ( Date.now() - start.getTime() ) / 1000 : null;
            var anchor = findWidget( nomPage );
            var isNominator = anchor && anchor._isNominator;
            if ( seconds !== null && seconds < FRESH_VOTE_SECONDS && !isNominator ) {
                if ( !window.confirm( 'This nomination was created ' + Math.round( seconds ) + 's ago. Did you actually evaluate the image before voting?\n\nSubmit anyway?' ) ) { resetPanel( panel, vote ); return; }
            }
            // Submit-time duplicate re-check (TOCTOU guard).
            var altSelect = panel.querySelector( '.fpc-voter-alt' );
            var sel = altSelect && altSelect.value ? Wikitext.normalizeAlt( altSelect.value.replace( /^alt\s*/i, '' ) ) : '';
            var prior = votesByVersion( rev.wikitext, ctx.userName, !!altSelect );
            var conflict = altSelect ? prior.filter( function ( v ) { return v.alt === ( sel || 'alt 1' ); } ) : prior;
            if ( conflict.length ) { failPanel( panel, vote, 'you already voted (' + conflict.map( describeVote ).join( '; ' ) + '), reload to edit it' ); return; }
            doSubmitVote( ctx, nomPage, vote, rationale, panel, rev );
        }, function ( e ) {
            // Do NOT fall through to an unpinned blind append on a failed fresh
            // read, that skips both the baserevid pin and the TOCTOU duplicate
            // re-check. Fail and let the user retry instead.
            failPanel( panel, vote, 'could not read the current page state, please retry (' + apiError( e ) + ')' );
        } );
    }

    function doSubmitVote( ctx, nomPage, vote, rationale, panel, rev ) {
        if ( vote.isVote && !( rev && rev.revid ) ) {
            // A vote must be pinned to a fresh revision we actually read.
            failPanel( panel, vote, 'could not verify the current page state, please retry' );
            return;
        }
        var altSelect = panel.querySelector( '.fpc-voter-alt' );
        var altParam = altSelect && altSelect.value ? altSelect.value : '';
        // No "|alt 2" in the template: {{Support|alt 2}} shows "alt 2" instead
        // of "Support", and the close reads the version from where the vote
        // sits, not from it. The vote goes under its version instead.
        var line = '* ' + vote.tpl + ( rationale ? ' ' + rationale : '' ) + ' --~~~~';
        var vs = rev && rev.wikitext ? Count.versions( rev.wikitext ) : [];
        var k = altParam ? parseInt( altParam.replace( /\D/g, '' ), 10 ) - 1 : 0;
        var submitBtn = panel.querySelector( '.fpc-voter-submit' );
        var cancelBtn = panel.querySelector( '.fpc-voter-cancel' );
        submitBtn.disabled = true; cancelBtn.disabled = true; submitBtn.textContent = 'Submitting…';
        var params = {
            action: 'edit', title: nomPage,
            summary: 'Voting ' + vote.label + ( altParam && vs[ k ] ? ' on ' + vs[ k ].file : '' ) + ' via ' + SCRIPT_LINK,
            // assertuser pins the edit to the account the script gated on; a
            // mid-session account switch yields assertuserfailed instead of a
            // mis-attributed vote signed by the new account.
            nocreate: 1, assert: 'user', assertuser: ctx.userName
        };
        // A version followed by another is written into the page read above,
        // whose revision the edit is pinned to; the last one, or a nomination
        // with one image, is appended as before.
        if ( altParam && vs.length > 1 && k >= 0 && k < vs.length - 1 ) params.text = Count.placeVote( rev.wikitext, vs, k, line );
        else params.appendtext = '\n' + line;
        // A page written whole is pinned by its revision alone (7 November
        // 2026). Given a basetimestamp, MediaWiki passes over a conflict with
        // the same account, so a comment saved from another tab in between
        // would be lost; with baserevid alone it merges or refuses.
        if ( rev && rev.revid ) {
            params.baserevid = rev.revid;
            if ( !params.text ) params.basetimestamp = rev.timestamp;
            params.starttimestamp = rev.curtimestamp;
        }
        ctx.api.postWithToken( 'csrf', params ).done( function ( res ) {
            if ( res && res.edit && res.edit.result === 'Success' ) {
                ctx.mw.notify( vote.label + ' vote submitted on ' + nomPage, { type: 'success' } );
                panel.remove();
                ctx.Api.invalidate( nomPage );
                refreshNomSection( ctx, nomPage ).catch( function () {} );
            } else { fail( res ); }
        } ).fail( fail );
        function fail( e ) { failPanel( panel, vote, apiError( e ) ); }
    }

    /* --------------------------------------------------------------------- *
     *  Edit / strike vote, conflict-safe read-modify-write.
     * --------------------------------------------------------------------- */
    function openEditVotePanel( ctx, anchor, nomPage ) {
        closeOpenPanel();
        var prior = ( anchor && anchor._priorVotes ) || [];
        var nom = anchor._nom || {};
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-voter-panel';
        panel.dataset.nom = nomPage;
        panel.setAttribute( 'role', 'dialog' );
        panel.innerHTML = '<div class="fpc-voter-label">Edit your vote on this nomination</div>' +
            '<div class="fpc-voter-current"><b>Current vote(s):</b> ' + Util.escapeHtml( prior.map( describeVote ).join( '; ' ) || '(none detected)' ) + '</div>';

        var actionLabel = document.createElement( 'label' );
        actionLabel.style.cssText = 'display:block;font-size:0.9em;margin-bottom:6px;';
        actionLabel.innerHTML = '<b>Action:</b> ';
        var actionSelect = document.createElement( 'select' );
        var actions = [ { v: 'strike', t: 'Strike only' } ].concat( voteSetFor( nom ).filter( function ( v ) {
            return v.isVote && !/^Weak /.test( v.label );
        } ).map( function ( v ) { return { v: v.label, t: 'Strike and re-vote: ' + v.label }; } ) );
        actions.forEach( function ( o ) { var opt = document.createElement( 'option' ); opt.value = o.v; opt.textContent = o.t; actionSelect.appendChild( opt ); } );
        actionLabel.appendChild( actionSelect );
        panel.appendChild( actionLabel );

        var altSelect = null;
        if ( nom.isAltNom && ( nom.images || [] ).length > 1 ) {
            var al = document.createElement( 'label' ); al.className = 'fpc-voter-alt-label'; al.textContent = 'On which version:';
            altSelect = document.createElement( 'select' ); altSelect.className = 'fpc-voter-alt';
            nom.images.forEach( function ( f, i ) { var opt = document.createElement( 'option' ); opt.value = 'alt ' + ( i + 1 ); opt.textContent = 'alt ' + ( i + 1 ) + ', ' + f; altSelect.appendChild( opt ); } );
            // The version of the first vote there is to change.
            if ( prior.length && prior[ 0 ].alt ) altSelect.value = prior[ 0 ].alt;
            al.appendChild( document.createElement( 'br' ) ); al.appendChild( altSelect ); panel.appendChild( al );
        }

        var textarea = document.createElement( 'textarea' );
        textarea.placeholder = 'Optional reason (added to strike note and the new vote)';
        textarea.rows = 2;
        panel.appendChild( textarea );

        var bar = document.createElement( 'div' ); bar.className = 'fpc-voter-bar';
        var submitBtn = button( 'Apply', 'fpc-voter-submit', '#7c3aed' );
        var cancelBtn = button( 'Cancel', 'fpc-voter-cancel', '#6b7280' );
        bar.appendChild( submitBtn ); bar.appendChild( cancelBtn );
        panel.appendChild( bar );
        insertPanelAtBottomOfNom( panel, anchor, nomPage );
        panel.addEventListener( 'keydown', function ( e ) { if ( e.key === 'Escape' ) panel.remove(); } );
        cancelBtn.addEventListener( 'click', function () { panel.remove(); } );

        submitBtn.addEventListener( 'click', function () {
            var action = actionSelect.value, reason = textarea.value.trim();
            submitBtn.disabled = true; cancelBtn.disabled = true; submitBtn.textContent = 'Applying…';
            applyEdit( 0 );
            function applyEdit( attempt ) {
                ctx.Api.freshRevision( nomPage ).then( function ( rev ) {
                    if ( rev.missing ) { fail( 'subpage missing' ); return; }
                    var oldWt = rev.wikitext;
                    // With alternatives only the votes on the chosen version
                    // are struck, and the new one goes under that version.
                    var vs = altSelect ? Count.versions( oldWt ) : [];
                    var k = altSelect ? parseInt( altSelect.value.replace( /\D/g, '' ), 10 ) - 1 : 0;
                    var newWt = Wikitext.strikeUserVotes( oldWt, ctx.userName, reason, altSelect ? function ( line ) {
                        return Count.versionOfLine( vs, line ) === k;
                    } : null );
                    if ( newWt === oldWt && action === 'strike' ) { fail( 'nothing to strike (vote already struck, or not found by signature)' ); return; }
                    if ( action !== 'strike' ) {
                        var cfg = voteSetFor( nom ).filter( function ( v ) { return v.label === action; } )[ 0 ];
                        if ( !cfg ) { fail( 'unknown action' ); return; }
                        // Build by concatenation, NEVER as a replace() replacement:
                        // `reason` is free text the voter typed, and a replacement
                        // string expands $&, $`, $' and $N. A rationale containing
                        // a backtick-dollar pasted the whole preceding wikitext
                        // into the vote line.
                        var newLine = '* ' + cfg.tpl + ( reason ? ' ' + reason : '' ) + ' --~~~~';
                        newWt = altSelect && vs.length > 1 ? Count.placeVote( newWt, vs, k, newLine ) + '\n' :
                            newWt.replace( /\s*$/, '' ) + '\n' + newLine + '\n';
                    }
                    ctx.api.postWithToken( 'csrf', {
                        action: 'edit', title: nomPage, text: newWt,
                        summary: ( action === 'strike' ? 'Striking my vote' : 'Changing my vote to ' + action ) + ' via ' + SCRIPT_LINK,
                        nocreate: 1, assert: 'user', assertuser: ctx.userName,
                        // The whole page, so pinned by its revision alone, as a
                        // vote placed under its version is (see doSubmitVote).
                        baserevid: rev.revid, starttimestamp: rev.curtimestamp
                    } ).done( function ( er ) {
                        if ( er && er.edit && er.edit.result === 'Success' ) {
                            ctx.mw.notify( 'Vote updated on ' + nomPage, { type: 'success' } );
                            panel.remove();
                            ctx.Api.invalidate( nomPage );
                            refreshNomSection( ctx, nomPage ).catch( function () {} );
                        } else { fail( er ); }
                    } ).fail( function ( code, e ) {
                        if ( code === 'editconflict' && attempt < 2 ) { applyEdit( attempt + 1 ); return; } // re-read & retry (strike is idempotent)
                        fail( e || code );
                    } );
                }, function ( e ) { fail( e ); } );
            }
            function fail( e ) {
                ctx.mw.notify( 'Edit failed: ' + apiError( e ), { type: 'error', autoHide: false } );
                submitBtn.disabled = false; cancelBtn.disabled = false; submitBtn.textContent = 'Apply';
            }
        } );
    }

    // True only for ACTUAL vote icons (Support/Oppose/Neutral/Keep/Delist and
    // the weak/strong variants). NOT comments/questions/info/withdraw, those
    // render as "Pictogram_voting_*" (note: "voting" contains "vote", which is
    // why a naive /vote/ test wrongly flagged comments). Weak support/oppose use
    // GA_candidate / BA_candidate (no "vote" in the name), so match those too.
    function isRealVoteIcon( im ) {
        if ( !im || ( im.closest && im.closest( 's, del, strike' ) ) ) return false;
        var s = ( im.getAttribute( 'src' ) || '' ) + ' ' + ( im.getAttribute( 'alt' ) || '' );
        if ( /pictogram/i.test( s ) ) return false; // comment / question / info / withdraw
        return /symbol[ _].*[ _]vote|GA[ _]candidate|BA[ _]candidate/i.test( s );
    }

    /* --------------------------------------------------------------------- *
     *  Inline "✏ edit" placed right next to the user's own vote in the DOM,
     *  opening a real editor that loads the actual wikitext of that vote line.
     * --------------------------------------------------------------------- */
    function attachInlineVoteEdit( ctx, widget, nom ) {
        var head = widget && widget._head;
        if ( !head || !ctx.userName ) return;
        var userSlug = ctx.userName.replace( /\s/g, '_' ).replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
        var sigRe = new RegExp( '/(?:wiki/)?User(?:[ _]talk)?:' + userSlug + '(?:$|[?#&/])', 'i' );
        function isUserSig( a ) {
            if ( a.closest( 's, del, strike' ) ) return false;
            var href = a.getAttribute( 'href' ) || '';
            try { href = decodeURIComponent( href ); } catch ( e ) {}
            return sigRe.test( href.replace( /\s/g, '_' ) );
        }
        function ownSigLinkFromMarker( marker ) {
            var el = marker && marker.nextElementSibling;
            while ( el ) {
                if ( el.matches && el.matches( '[data-mw-comment-end], .ext-discussiontools-init-replylink-buttons' ) ) break;
                if ( el.matches && el.matches( 'a.ext-discussiontools-init-timestamplink' ) ) break;
                if ( el.tagName === 'A' && isUserSig( el ) ) return el;
                el = el.nextElementSibling;
            }
            return null;
        }
        function timestampAfterMarker( marker ) {
            var el = marker && marker.nextElementSibling;
            while ( el ) {
                if ( el.matches && el.matches( '[data-mw-comment-end]' ) ) break;
                if ( el.matches && el.matches( 'a.ext-discussiontools-init-timestamplink' ) ) return el;
                el = el.nextElementSibling;
            }
            return null;
        }
        // Walk the nodes between this heading and the next, the votes live there.
        var node = head.nextElementSibling;
        while ( node ) {
            if ( node.classList && node.classList.contains( 'mw-heading' ) ) break;
            if ( node.querySelectorAll ) {
                node.querySelectorAll( 'span[data-mw-comment-sig]' ).forEach( function ( marker ) {
                    if ( marker._fpcInlineDone ) return;
                    var item = marker.closest( 'li, dd' );
                    if ( !item ) return;
                    var hasVote = false;
                    item.querySelectorAll( 'img' ).forEach( function ( im ) {
                        if ( hasVote || im.closest( 's, del, strike' ) ) return;
                        if ( isRealVoteIcon( im ) ) hasVote = true;
                    } );
                    // Must be signed by the current user. It may be a vote or a
                    // plain follow-up comment; the editor targets this exact
                    // signed line by timestamp.
                    var sigEl = ownSigLinkFromMarker( marker );
                    if ( !sigEl ) return;
                    marker._fpcInlineDone = true;
                    var b = document.createElement( 'button' );
                    b.type = 'button';
                    b.className = 'fpc-voter-inline-edit';
                    b.textContent = hasVote ? '✏ edit vote' : '✏ edit';
                    b.title = hasVote ? 'Edit the actual wikitext of this vote' : 'Edit the actual wikitext of this comment';
                    b.addEventListener( 'click', function ( e ) {
                        var ts = timestampAfterMarker( marker );
                        e.preventDefault(); e.stopPropagation();
                        openVoteLineEditor( ctx, item, nom.nomPage, ts ? ts.textContent : '', hasVote );
                    } );
                    // Place it after the timestamp when DiscussionTools exposes
                    // one, otherwise right after the user link.
                    var tsEl = timestampAfterMarker( marker );
                    var after = tsEl || sigEl;
                    if ( after.parentNode ) after.parentNode.insertBefore( b, after.nextSibling );
                    else item.appendChild( b );
                } );
            }
            node = node.nextElementSibling;
        }
    }

    // Tag OTHER people's vote lines so the "hide past votes" option can blur them
    // (bias-free voting). The user's own vote is left visible. Tagging is always
    // applied; the body class decides whether the blur is active, so the option
    // toggles live without re-rendering.
    function tagVotesForBlur( head, userName ) {
        if ( !head ) return;
        var slug = ( userName || '' ).replace( /\s/g, '_' ).replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
        var sigRe = slug ? new RegExp( '/(?:wiki/)?User(?:[ _]talk)?:' + slug + '(?:$|[?#&/])', 'i' ) : null;
        var node = head.nextElementSibling;
        while ( node ) {
            if ( node.classList && node.classList.contains( 'mw-heading' ) ) break;
            if ( node.querySelectorAll ) {
                node.querySelectorAll( 'li' ).forEach( function ( li ) {
                    if ( li._fpcBlurDone ) return;
                    var hasVote = false;
                    li.querySelectorAll( 'img' ).forEach( function ( im ) {
                        if ( isRealVoteIcon( im ) ) hasVote = true;
                    } );
                    if ( !hasVote ) return;
                    if ( sigRe ) {
                        var own = false;
                        li.querySelectorAll( 'a' ).forEach( function ( a ) {
                            var h = a.getAttribute( 'href' ) || '';
                            try { h = decodeURIComponent( h ); } catch ( e ) {}
                            if ( sigRe.test( h.replace( /\s/g, '_' ) ) ) own = true;
                        } );
                        if ( own ) return; // keep my own vote visible
                    }
                    li._fpcBlurDone = true;
                    li.classList.add( 'fpc-past-vote' );
                } );
            }
            node = node.nextElementSibling;
        }
    }

    // ── Thank button next to each signed vote/comment ───────────────────────
    // MediaWiki's Thanks (action=thank) thanks a user for a specific revision.
    // We place a 🙏 next to every signed contribution that isn't the current
    // user's, resolve the revision that added it (matched by signer + signature
    // timestamp against the page history), thank it, then show a tiny "(thanked)".
    var _thankHistCache = {};
    var THANK_MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
    function parseSigDate( s ) {
        var m = ( s || '' ).match( /(\d{1,2}):(\d{2}), (\d{1,2}) (\w+) (\d{4})/ );
        if ( !m ) return null;
        var mo = THANK_MONTHS[ m[ 4 ].toLowerCase() ];
        if ( mo === undefined ) return null;
        return new Date( Date.UTC( +m[ 5 ], mo, +m[ 3 ], +m[ 1 ], +m[ 2 ] ) );
    }
    function fetchNomHistory( nomPage, api ) {
        if ( _thankHistCache[ nomPage ] ) return _thankHistCache[ nomPage ];
        _thankHistCache[ nomPage ] = api.get( {
            action: 'query', prop: 'revisions', titles: nomPage,
            rvprop: 'ids|user|timestamp', rvlimit: 'max', format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var p = r && r.query && r.query.pages && r.query.pages[ 0 ];
            return ( p && p.revisions ) || [];
        }, function () { return []; } );
        return _thankHistCache[ nomPage ];
    }
    // ─── Thank supporters (single 🙏 + "Thank all supporters") ─────────────
    // Persistence: MediaWiki's thanks log records only the RECIPIENT, never the
    // diff, so after a reload there is no API way to know which vote you already
    // thanked. We remember thanked REVISION ids mapped to WHEN we thanked, on a
    // DEDICATED page, User:<you>/fpc-thanked.json, kept OUT of the small prefs
    // config. Loaded LAZILY (only the first time a nominator opens their own
    // nom), cached for the session, written back one edit per thank action
    // (the batch writes once at the end).
    // SELF-CLEANING: an entry only matters while its nomination is OPEN (the
    // ~9-day voting period); once the nom closes you never thank there again, so
    // the entry is dead weight. We EXPIRE entries after 30 days (well past any
    // nom's life), pruning on every load and before every save, so the file
    // only ever holds the last ~month of thanks (a few KB), never a growing log.
    // (The same supporter voting on a DIFFERENT nomination is a different
    // revision, so they are still correctly thanked once per nomination.)
    var THANK_ALL_DELAY_MS = 1200;          // space batch thanks out (human pace, not a burst)
    var THANKED_TTL_MS = 30 * 24 * 60 * 60 * 1000;   // 30 days
    var THANKED_PAGE_SUFFIX = '/fpc-thanked.json';
    var thankedRevs = {};                   // { "<revid>": <thankedAtMs> }, filled by loadThanked
    var thankedLoadPromise = null;          // session cache, fetch at most once
    var thankedLoadOk = false;              // did the read actually succeed?
    var thankedBaseRev = 0;                 // revision the save is pinned to
    var thankedBaseTs = null;

    function thankedPageTitle() { return 'User:' + prefsUser + THANKED_PAGE_SUFFIX; }

    // Lazy + cached. Never rejects (a missing page just means "nothing thanked
    // yet"). Merges (doesn't clobber) so a thank issued before the fetch lands
    // survives; migrates any legacy `true` value to "now"; expires old entries.
    function loadThanked( api ) {
        if ( thankedLoadPromise ) return thankedLoadPromise;
        thankedLoadPromise = api.get( {
            action: 'query', prop: 'revisions', rvprop: 'content|ids|timestamp', rvslots: 'main',
            titles: thankedPageTitle(), format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var p = ( ( r && r.query && r.query.pages ) || [] )[ 0 ];
            var rev = p && p.revisions && p.revisions[ 0 ];
            var wt = rev && rev.slots && rev.slots.main && rev.slots.main.content;
            // Remember what we read so the save can be pinned to it, and record
            // that the read actually succeeded. A missing page is a legitimate
            // empty log; a failed request is NOT, and must never be mistaken
            // for one (see the rejection handler below).
            thankedBaseRev = rev ? rev.revid : 0;
            thankedBaseTs = rev ? rev.timestamp : null;
            thankedLoadOk = true;
            if ( wt ) {
                try {
                    var o = JSON.parse( wt ), now = Date.now();
                    if ( o && typeof o === 'object' ) Object.keys( o ).forEach( function ( k ) {
                        if ( o[ k ] ) thankedRevs[ k ] = typeof o[ k ] === 'number' ? o[ k ] : now;
                    } );
                } catch ( e ) {}
            }
            pruneThanked();
            return thankedRevs;
        }, function () {
            // The read failed. Do NOT cache that as "nothing thanked yet":
            // every supporter would look un-thanked, Thank-all would re-notify
            // people who were already thanked, and saveThanked would then
            // overwrite the on-wiki log with just those entries, destroying the
            // history. Clear the cached promise so a later attempt retries, and
            // leave thankedLoadOk false so no save is allowed meanwhile.
            thankedLoadPromise = null;
            thankedLoadOk = false;
            return thankedRevs;
        } );
        return thankedLoadPromise;
    }

    function isThanked( revid ) {
        var ts = revid && thankedRevs[ String( revid ) ];
        return !!ts && ( Date.now() - ts ) <= THANKED_TTL_MS;
    }
    function markThanked( revid ) { if ( revid ) thankedRevs[ String( revid ) ] = Date.now(); }
    // Drop entries older than the TTL (a closed nom is never re-thanked); a hard
    // 5000 backstop guards against a pathological burst inside the TTL window.
    function pruneThanked() {
        var now = Date.now();
        Object.keys( thankedRevs ).forEach( function ( k ) {
            if ( !( ( now - thankedRevs[ k ] ) <= THANKED_TTL_MS ) ) delete thankedRevs[ k ];
        } );
        var keys = Object.keys( thankedRevs );
        if ( keys.length > 5000 ) {
            keys.sort( function ( a, b ) { return thankedRevs[ b ] - thankedRevs[ a ]; } ).slice( 5000 )
                .forEach( function ( k ) { delete thankedRevs[ k ]; } );
        }
    }
    function saveThanked( api ) {
        // Refuse to write a log we never managed to read, that write would be
        // a full overwrite of whatever is on the wiki with a partial state.
        if ( !thankedLoadOk ) {
            return Promise.reject( new Error(
                'The thanked-supporters log could not be read, so it will not be overwritten. ' +
                'Reload and try again.' ) );
        }
        pruneThanked();
        return api.postWithToken( 'csrf', {
            action: 'edit', title: thankedPageTitle(), text: JSON.stringify( thankedRevs ),
            summary: 'Update FPC thanked-supporters log (via fpc-voter.js)',
            contentmodel: 'json', format: 'json',
            // Pinned, and asserted against the account the title was built from:
            // prefsUser is captured once at init and never refreshed, so after a
            // session switch this would otherwise write into the PREVIOUS user's
            // userspace under the new account. Every vote path already asserts.
            baserevid: thankedBaseRev || undefined,
            basetimestamp: thankedBaseTs || undefined,
            assert: 'user', assertuser: prefsUser
        } );
    }
    function _normU( s ) { return String( s || '' ).replace( /_/g, ' ' ).trim().toLowerCase(); }

    // One {signer, ts} per person who cast a LIVE (non-struck) {{Support}},
    // parsed from wikitext with the same signer/timestamp anchoring as
    // findUserVotes, excluding yourself. Deduped per person.
    function enumerateSupporters( wt ) {
        var lines = ( wt || '' ).split( /\n/ ), out = [], seen = {};
        for ( var i = 0; i < lines.length; i++ ) {
            var s = lines[ i ], t = s.trim();
            if ( !/^[*#:]+/.test( t ) || s.indexOf( '{{' ) < 0 ) continue;
            var tsM = new RegExp( TS_RE_SRC ).exec( s );
            if ( !tsM ) continue;                       // a real vote signs on its own line
            var signer = Wikitext._lastSigner( s.slice( 0, tsM.index ) );
            if ( !signer ) continue;
            var scanFrom = 0, start, hasSupport = false;
            while ( ( start = s.indexOf( '{{', scanFrom ) ) >= 0 ) {
                var bal = Wikitext._balancedTemplate( s, scanFrom );
                if ( !bal ) break;
                scanFrom = bal.end;
                var nm = bal.raw.match( /^\{\{\s*([A-Za-z][A-Za-z _&-]*?)\s*[|}]/ );
                if ( nm && Wikitext.voteLabel( nm[ 1 ] ) === 'Support' && !Wikitext._isStruckAt( s, start ) ) hasSupport = true;
            }
            if ( !hasSupport ) continue;
            if ( prefsUser && Util.userEquals( signer, prefsUser ) ) continue;
            var k = _normU( signer );
            if ( seen[ k ] ) continue;
            seen[ k ] = true;
            out.push( { signer: signer, ts: tsM[ 0 ] } );
        }
        return out;
    }

    // Best revision by `signer` whose timestamp is closest to the signature.
    function resolveRev( revs, signer, sigTs ) {
        var target = parseSigDate( sigTs ), best = null, bestDiff = Infinity;
        ( revs || [] ).forEach( function ( rv ) {
            if ( !Util.userEquals( rv.user, signer ) ) return;
            var d = target ? Math.abs( new Date( rv.timestamp ).getTime() - target.getTime() ) : 0;
            if ( d < bestDiff ) { bestDiff = d; best = rv; }
        } );
        return best;
    }

    // Resolves true on success OR already-thanked (there is no way to pre-check,
    // so treat an already-thanked/bad-target response as done rather than
    // re-notifying); rejects on a genuine failure so the caller can surface it.
    function thankRev( ctx, revid ) {
        return ctx.api.postWithToken( 'csrf', { action: 'thank', rev: revid, source: 'User:Wilfredor/fpc-voter.js' } )
            .then(
                function ( res ) { return !!( res && ( res.result === 'success' || ( res.result && res.result.success ) ) ); },
                function ( code ) {
                    if ( /already|invalidrecipient|notarget/i.test( String( code || '' ) ) ) return true;
                    return Promise.reject( code );
                }
            );
    }

    function replaceWithThanked( btn ) {
        if ( !btn ) return;
        var done = document.createElement( 'span' );
        done.className = 'fpc-voter-thanked';
        done.textContent = '(thanked)';
        if ( btn.parentNode ) btn.parentNode.replaceChild( done, btn );
    }

    // Single per-line thank (🙏 next to one signature; thanks any signer).
    function doThank( ctx, nomPage, signer, sigTs, btn ) {
        btn.disabled = true;
        var old = btn.textContent;
        btn.textContent = '…';
        Promise.all( [ fetchNomHistory( nomPage, ctx.api ), loadThanked( ctx.api ) ] ).then( function ( res0 ) {
            var revs = res0[ 0 ];
            var best = resolveRev( revs, signer, sigTs );
            if ( !best ) { ctx.mw.notify( 'No edit by ' + signer + ' found to thank.', { type: 'warn' } ); btn.disabled = false; btn.textContent = old; return; }
            if ( isThanked( best.revid ) ) { replaceWithThanked( btn ); return; }
            thankRev( ctx, best.revid ).then( function ( ok ) {
                if ( ok ) { markThanked( best.revid ); saveThanked( ctx.api ); replaceWithThanked( btn ); }
                else { btn.disabled = false; btn.textContent = old; ctx.mw.notify( 'Thank failed.', { type: 'error' } ); }
            }, function ( code ) {
                btn.disabled = false; btn.textContent = old;
                ctx.mw.notify( 'Thank failed' + ( code ? ' (' + code + ')' : '' ) + '.', { type: 'error' } );
            } );
        } );
    }

    function attachThankButtons( ctx, head, nomPage, isNominator, nom ) {
        // Thanking is the nominator's gesture, only the nominator of THIS
        // nomination sees the 🙏 buttons (next to each other participant's line).
        if ( !isNominator || !head || !ctx.userName || head._fpcThankAllDone ) return;
        head._fpcThankAllDone = true;
        var entries = [];   // { li, sigEl, signer, sigTs, revid, btn }
        var node = head.nextElementSibling;
        while ( node ) {
            if ( node.classList && node.classList.contains( 'mw-heading' ) ) break;
            if ( node.querySelectorAll ) {
                node.querySelectorAll( 'li' ).forEach( function ( li ) {
                    if ( li._fpcThankDone ) return;
                    var clone = li.cloneNode( true );
                    Array.prototype.forEach.call( clone.querySelectorAll( 'li' ), function ( x ) { x.remove(); } );
                    var ownText = clone.textContent || '';
                    var ts = ownText.match( /\d{1,2}:\d{2}, \d{1,2} \w+ \d{4} \(UTC\)/g );
                    if ( !ts ) return;
                    var sigTs = ts[ ts.length - 1 ];
                    var signer = null, sigEl = null;
                    Array.prototype.forEach.call( li.querySelectorAll( 'a' ), function ( a ) {
                        var pp = a.parentElement, nested = false;
                        while ( pp && pp !== li ) { if ( pp.tagName === 'LI' ) { nested = true; break; } pp = pp.parentElement; }
                        if ( nested || a.closest( 's, del, strike' ) ) return;
                        var href = a.getAttribute( 'href' ) || '';
                        try { href = decodeURIComponent( href ); } catch ( e ) {}
                        var m = href.replace( /\s/g, '_' ).match( /\/(?:wiki\/)?User:([^\/?#]+)$/i );
                        if ( m ) { signer = m[ 1 ].replace( /_/g, ' ' ); sigEl = a; }
                    } );
                    if ( !signer || Util.userEquals( signer, ctx.userName ) ) return;
                    li._fpcThankDone = true;
                    // DEFER: do NOT create the button yet. We first need to know
                    // whether this vote was already thanked, an already-thanked
                    // vote must never show the 🙏 button (not even a flash), only a
                    // small "(thanked)" note. Record the spot; fill it after load.
                    entries.push( { li: li, sigEl: sigEl, signer: signer, sigTs: sigTs } );
                } );
            }
            node = node.nextElementSibling;
        }

        function place( en, el ) {
            if ( en.sigEl && en.sigEl.parentNode ) en.sigEl.parentNode.insertBefore( el, en.sigEl.nextSibling );
            else if ( en.li ) en.li.appendChild( el );
        }
        function thankedNote() {
            var sp = document.createElement( 'span' );
            sp.className = 'fpc-voter-thanked';
            sp.textContent = '(thanked)';
            return sp;
        }
        function thankButton( en ) {
            var b = document.createElement( 'button' );
            b.type = 'button';
            b.className = 'fpc-voter-thank';
            b.textContent = '🙏 thank';
            b.title = 'Thank ' + en.signer + ' for this contribution';
            b.addEventListener( 'click', function ( e ) { e.preventDefault(); e.stopPropagation(); doThank( ctx, nomPage, en.signer, en.sigTs, b ); } );
            return b;
        }

        // After history + the thanked-log load: place a "(thanked)" note on votes
        // already thanked, and the 🙏 button only on the rest. Then add the
        // "Thank all supporters" batch button for supporters not yet thanked.
        var supporters = enumerateSupporters( nom && nom.wikitext || '' );
        Promise.all( [ fetchNomHistory( nomPage, ctx.api ), loadThanked( ctx.api ) ] ).then( function ( res0 ) {
            var revs = res0[ 0 ];
            entries.forEach( function ( en ) {
                var rev = resolveRev( revs, en.signer, en.sigTs );
                en.revid = rev && rev.revid;
                if ( isThanked( en.revid ) ) { place( en, thankedNote() ); }
                else { en.btn = thankButton( en ); place( en, en.btn ); }
            } );
            var pending = [];
            supporters.forEach( function ( sp ) {
                var rev = resolveRev( revs, sp.signer, sp.ts );
                if ( rev && !isThanked( rev.revid ) ) pending.push( { signer: sp.signer, revid: rev.revid } );
            } );
            if ( pending.length ) addThankAllButton( ctx, head, pending, entries );
        } );
    }

    // The batch button: only shown when >=1 supporter is still un-thanked.
    // Thanks them one at a time (throttled), then writes prefs ONCE.
    function addThankAllButton( ctx, head, pending, entries ) {
        var bar = document.createElement( 'span' );
        bar.className = 'fpc-voter-thank-all-bar';
        bar.style.marginLeft = '0.75em';
        var btn = document.createElement( 'button' );
        btn.type = 'button';
        btn.className = 'fpc-voter-thank fpc-voter-thank-all';
        btn.textContent = '🙏 Thank all supporters (' + pending.length + ')';
        btn.title = 'Send Thanks, one at a time, to the ' + pending.length + ' supporter(s) you have not thanked yet.';
        bar.appendChild( btn );
        head.appendChild( bar );
        btn.addEventListener( 'click', function ( e ) {
            e.preventDefault(); e.stopPropagation();
            btn.disabled = true;
            var i = 0, okCount = 0, dirty = false;
            function finish() {
                if ( dirty ) saveThanked( ctx.api );
                entries.forEach( function ( en ) { if ( isThanked( en.revid ) ) replaceWithThanked( en.btn ); } );
                btn.textContent = okCount ? '🙏 Thanked ' + okCount + ' supporter(s)' : 'Nothing left to thank';
                setTimeout( function () { if ( bar.parentNode ) bar.parentNode.removeChild( bar ); }, 3000 );
            }
            function step() {
                if ( i >= pending.length ) return finish();
                var pnd = pending[ i ];
                if ( isThanked( pnd.revid ) ) { i++; return step(); }
                btn.textContent = '🙏 Thanking ' + ( i + 1 ) + '/' + pending.length + '…';
                thankRev( ctx, pnd.revid ).then( function ( ok ) {
                    if ( ok ) { markThanked( pnd.revid ); dirty = true; okCount++; }
                    i++; setTimeout( step, THANK_ALL_DELAY_MS );
                }, function ( code ) {
                    ctx.mw.notify( 'Thank failed for ' + pnd.signer + ( code ? ' (' + code + ')' : '' ) + '.', { type: 'error' } );
                    i++; setTimeout( step, THANK_ALL_DELAY_MS );
                } );
            }
            step();
        } );
    }

    function ownSignatureRegex( userName ) {
        var userSlug = String( userName || '' ).replace( /\s/g, '_' ).replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
        return new RegExp(
            '\\[\\[\\s*:?(?:User|User[ _]talk|Special[ _]?:?[ _]?Contributions)\\s*[:/]\\s*' +
            userSlug + '(?:[\\]|#/?]|\\||\\s)',
            'i'
        );
    }

    function extractUtcStamp( text ) {
        var m = String( text || '' ).match( /\d{1,2}:\d{2},\s+\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\s*\(UTC\)/ );
        return m ? m[ 0 ] : '';
    }

    function ownSignedLineIndexes( wt, userName, stamp ) {
        var lines = String( wt || '' ).split( '\n' );
        var sigRe = ownSignatureRegex( userName );
        var out = [];
        for ( var i = 0; i < lines.length; i++ ) {
            if ( stamp && lines[ i ].indexOf( stamp ) < 0 ) continue;
            if ( sigRe.test( lines[ i ] ) ) out.push( i );
        }
        return out;
    }

    // Real in-place editor: loads the exact wikitext line of the user's signed
    // vote/comment, lets them edit it, and replaces that one line conflict-safe.
    function openVoteLineEditor( ctx, anchorEl, nomPage, clickedStampText, clickedHasVote ) {
        closeOpenPanel();
        var clickedStamp = extractUtcStamp( clickedStampText || anchorEl && anchorEl.textContent );
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-voter-panel';
        panel.dataset.nom = nomPage;
        panel.setAttribute( 'role', 'dialog' );
        panel.innerHTML = '<div class="fpc-voter-label">Loading your comment text…</div>';
        if ( anchorEl && anchorEl.parentNode ) anchorEl.parentNode.insertBefore( panel, anchorEl.nextSibling );
        else insertPanelAtBottomOfNom( panel, anchorEl, nomPage );
        panel.addEventListener( 'keydown', function ( e ) { if ( e.key === 'Escape' ) panel.remove(); } );

        function closeBar() {
            var bar = document.createElement( 'div' ); bar.className = 'fpc-voter-bar';
            var c = button( 'Close', 'fpc-voter-cancel', '#6b7280' );
            c.addEventListener( 'click', function () { panel.remove(); } );
            bar.appendChild( c ); panel.appendChild( bar );
        }

        ctx.Api.freshRevision( nomPage ).then( function ( rev ) {
            if ( rev.missing ) { panel.innerHTML = '<div class="fpc-voter-label">Nomination subpage is missing.</div>'; closeBar(); return; }
            var lines = rev.wikitext.split( '\n' );
            var idxs = ownSignedLineIndexes( rev.wikitext, ctx.userName, clickedStamp );
            if ( !idxs.length && clickedStamp ) idxs = ownSignedLineIndexes( rev.wikitext, ctx.userName, '' );
            if ( idxs.length > 1 ) {
                var voteLines = {};
                Wikitext.findUserVotes( rev.wikitext, ctx.userName ).forEach( function ( v ) { voteLines[ v.line ] = true; } );
                var narrowed = idxs.filter( function ( line ) {
                    return clickedHasVote ? !!voteLines[ line ] : !voteLines[ line ];
                } );
                if ( narrowed.length ) idxs = narrowed;
            }
            if ( !idxs.length ) { panel.innerHTML = '<div class="fpc-voter-label">No signed comment of yours was found here (it may be signed under a different name).</div>'; closeBar(); return; }
            render( lines, idxs );
        }, function ( e ) { panel.innerHTML = '<div class="fpc-voter-label">Could not read the nomination (' + apiError( e ) + ').</div>'; closeBar(); } );

        function render( lines, idxs ) {
            panel.innerHTML = '';
            var lab = document.createElement( 'div' ); lab.className = 'fpc-voter-label';
            lab.textContent = 'Edit the actual wikitext of this vote/comment' + ( idxs.length > 1 ? ', pick one:' : ':' );
            panel.appendChild( lab );
            var sel = null;
            if ( idxs.length > 1 ) {
                sel = document.createElement( 'select' ); sel.className = 'fpc-voter-alt';
                idxs.forEach( function ( li, k ) { var o = document.createElement( 'option' ); o.value = String( k ); o.textContent = ( lines[ li ] || '' ).replace( /\s+/g, ' ' ).slice( 0, 70 ); sel.appendChild( o ); } );
                panel.appendChild( sel );
            }
            var ta = document.createElement( 'textarea' ); ta.className = 'fpc-voter-line'; ta.rows = 3;
            panel.appendChild( ta );
            var hint = document.createElement( 'div' ); hint.className = 'fpc-voter-hint';
            hint.textContent = 'Your real signed line, edit the text, keep your signature. Saving replaces exactly this line.';
            panel.appendChild( hint );
            var bar = document.createElement( 'div' ); bar.className = 'fpc-voter-bar';
            var saveBtn = button( 'Save', 'fpc-voter-submit', '#7c3aed' );
            var cancelBtn = button( 'Cancel', 'fpc-voter-cancel', '#6b7280' );
            bar.appendChild( saveBtn ); bar.appendChild( cancelBtn ); panel.appendChild( bar );
            cancelBtn.addEventListener( 'click', function () { panel.remove(); } );

            var curIdx = function () { return idxs[ sel ? parseInt( sel.value, 10 ) : 0 ]; };
            var loadLine = function () { ta.value = lines[ curIdx() ] || ''; };
            loadLine();
            if ( sel ) sel.addEventListener( 'change', loadLine );

            saveBtn.addEventListener( 'click', function () {
                var original = lines[ curIdx() ];
                var edited = ta.value;
                if ( edited === original ) { ctx.mw.notify( 'No change made.', { type: 'info' } ); return; }
                if ( !edited.trim() ) { ctx.mw.notify( 'The line can\'t be empty, use the toolbar “Edit my vote” → Strike to retract.', { type: 'error' } ); return; }
                saveBtn.disabled = true; cancelBtn.disabled = true; saveBtn.textContent = 'Saving…';
                apply( 0 );
                function apply( attempt ) {
                    ctx.Api.freshRevision( nomPage ).then( function ( fr ) {
                        if ( fr.missing ) { fail( 'subpage missing' ); return; }
                        // Match the vote as a WHOLE LINE. indexOf() found the
                        // first occurrence anywhere in the page, so a reviewer
                        // quoting the line verbatim further up the thread,
                        // routine in a disputed nomination, got their quote
                        // rewritten while the real vote stayed untouched. And
                        // if the same line genuinely appears twice there is no
                        // way to tell which is yours, so refuse rather than
                        // guess.
                        var trimEnd = function ( s ) { return s.replace( /\s+$/, '' ); };
                        var wtLines = fr.wikitext.split( '\n' );
                        var target = trimEnd( original );
                        var hits = [];
                        for ( var li = 0; li < wtLines.length; li++ ) {
                            if ( trimEnd( wtLines[ li ] ) === target ) hits.push( li );
                        }
                        if ( !hits.length ) { fail( 'your vote line changed on the page since you opened this, close and reopen to edit the current text' ); return; }
                        if ( hits.length > 1 ) { fail( 'that exact line appears more than once on the page, so this cannot tell which one is your vote, edit the nomination directly' ); return; }
                        wtLines[ hits[ 0 ] ] = edited;
                        var newWt = wtLines.join( '\n' );
                        ctx.api.postWithToken( 'csrf', {
                            action: 'edit', title: nomPage, text: newWt,
                            summary: 'Editing my vote via ' + SCRIPT_LINK,
                            nocreate: 1, assert: 'user', assertuser: ctx.userName,
                            // Pinned by the revision alone (see doSubmitVote).
                            baserevid: fr.revid, starttimestamp: fr.curtimestamp
                        } ).done( function ( er ) {
                            if ( er && er.edit && er.edit.result === 'Success' ) {
                                ctx.mw.notify( 'Your vote was updated on ' + nomPage, { type: 'success' } );
                                panel.remove();
                                ctx.Api.invalidate( nomPage );
                                refreshNomSection( ctx, nomPage ).catch( function () {} );
                            } else { fail( er ); }
                        } ).fail( function ( code, e ) {
                            if ( code === 'editconflict' && attempt < 2 ) { apply( attempt + 1 ); return; }
                            fail( e || code );
                        } );
                    }, function ( e ) { fail( e ); } );
                }
                function fail( e ) { ctx.mw.notify( 'Edit failed: ' + apiError( e ), { type: 'error', autoHide: false } ); saveBtn.disabled = false; cancelBtn.disabled = false; saveBtn.textContent = 'Save'; }
            } );
        }
    }

    /* --------------------------------------------------------------------- *
     *  Oppose-text helper (unchanged heuristics)
     * --------------------------------------------------------------------- */
    function analyseOpposeText( raw ) {
        var text = ( raw || '' ).trim();
        if ( text.length < 8 ) return 'Per FPC rules, opposes need a clear reason. Describe the actual image issue (composition, lighting, sharpness, etc.).';
        if ( /^(no|nope|sorry|meh|bad|poor|low quality|not good|i don'?t like|i dont like|no me gusta|you can do better|you could do better|you should do better|boring|uninteresting|not interest)/i.test( text ) )
            return 'This sounds like an unhelpful oppose reason ("I don\'t like it", "you can do better"). Explain the actual technical/visual concern.';
        var imageKW = /\b(sharp|soft|blur|focus|composi|light|expos|noise|grain|colou?r|saturat|contrast|highlight|shadow|wb|white\s*balance|horizon|tilt|frame|crop|fring|chromat|vignett|subject|perspectiv|DoF|depth\s+of\s+field|JPEG|artifact|resolution|megapix|detail|clarity|fov|tonal|reflection|background|foreground|symmetr|distract|distort|alignment|overshad)/i;
        if ( /^(you (can|could|should|might) (do|take|try)|compare (it|this)|my (photo|picture|version) is better|i would (take|do|make))/i.test( text ) && !imageKW.test( text ) )
            return 'This sounds like a comparative oppose ("you can do better") without naming a specific image issue. Cite the concrete problem.';
        if ( /\b(war|propaganda|regime|terror|aggress|ukraine|israel|palest|hitler|trump|putin|nazi|fascis|communism|genocide|invasion|invader|murder)/i.test( text ) && !imageKW.test( text ) )
            return 'This oppose appears to be about politics/subject, not the image. FPC votes evaluate visual/technical merit. Add a technical reason if you have one.';
        return null;
    }

    /* --------------------------------------------------------------------- *
     *  Section refresh, rebuild toolbar from scratch (no stale context).
     * --------------------------------------------------------------------- */
    function refreshNomSection( ctx, nomPage ) {
        if ( refreshNomSection._busy && refreshNomSection._busy[ nomPage ] ) return Promise.resolve();
        refreshNomSection._busy = refreshNomSection._busy || {};
        refreshNomSection._busy[ nomPage ] = true;
        return ctx.api.get( {
            action: 'parse', page: nomPage, prop: 'text', disabletoc: 1, format: 'json', formatversion: 2
        } ).then( function ( res ) {
            if ( !res || !res.parse ) return;
            var html = typeof res.parse.text === 'string' ? res.parse.text : ( res.parse.text && res.parse.text[ '*' ] );
            if ( !html ) return;
            var head = findHeadingForNom( nomPage );
            if ( !head ) return;
            var tmp = document.createElement( 'div' );
            tmp.innerHTML = html;
            var parserOutput = tmp.querySelector( '.mw-parser-output' ) || tmp;
            var firstHeading = parserOutput.querySelector( '.mw-heading' );
            if ( firstHeading ) firstHeading.remove();
            // Remove this nom's old DOM (incl. our metrics wrap + toolbar).
            var node = head.nextElementSibling;
            while ( node ) {
                if ( node.classList && node.classList.contains( 'mw-heading' ) ) {
                    var other = headingNomPage( node );
                    if ( !other || other !== nomPage ) break;
                }
                var next = node.nextElementSibling;
                // Leave fpc-archiver.js's row alone. It sits at head.nextSibling
                // and holds Close… / 🗂 Archive / ✓ Confirm, which that script
                // builds once from its own init() and never rebuilds, so
                // sweeping it away here removed those buttons for the rest of
                // the session every time anyone cast, changed or struck a vote.
                // The archiver has its own copy of this function deliberately
                // disconnected for exactly this reason; the guard belongs here
                // too.
                if ( !( node.classList && node.classList.contains( 'fpc-widgets-row' ) ) ) {
                    node.parentNode.removeChild( node );
                }
                node = next;
            }
            var anchor = head;
            Array.prototype.slice.call( parserOutput.childNodes ).forEach( function ( n ) {
                anchor.parentNode.insertBefore( n, anchor.nextSibling );
                anchor = n;
            } );
            // Rebuild toolbar + metrics with FRESH context.
            hydrateNom( ctx, head, nomPage );
        } ).then( function () {
            refreshNomSection._busy[ nomPage ] = false;
        }, function ( e ) { refreshNomSection._busy[ nomPage ] = false; throw e; } );
    }

    /* --------------------------------------------------------------------- *
     *  DOM insertion helpers
     * --------------------------------------------------------------------- */
    function insertToolbarAtBottomOfNom( wrap, head, nomPage ) {
        var node = head.nextElementSibling, last = head;
        while ( node ) {
            if ( node.classList && node.classList.contains( 'mw-heading' ) ) {
                var other = headingNomPage( node );
                if ( !other || other !== nomPage ) break;
            }
            last = node; node = node.nextElementSibling;
        }
        last.parentNode.insertBefore( wrap, last.nextSibling );
    }

    function insertPanelAtBottomOfNom( panel, fallbackAnchor, nomPage ) {
        var toolbar = findWidget( nomPage );
        if ( toolbar ) { toolbar.parentNode.insertBefore( panel, toolbar.nextSibling ); return; }
        fallbackAnchor.parentNode.insertBefore( panel, fallbackAnchor.nextSibling );
    }

    function closeOpenPanel() { var e = document.querySelector( '.fpc-voter-panel' ); if ( e ) e.remove(); }

    /* --------------------------------------------------------------------- *
     *  Small UI utilities
     * --------------------------------------------------------------------- */
    function button( text, cls, bg ) {
        var b = document.createElement( 'button' );
        b.type = 'button'; b.textContent = text; b.className = cls; if ( bg ) b.style.background = bg;
        return b;
    }
    function resetPanel( panel, vote ) {
        var s = panel.querySelector( '.fpc-voter-submit' ), c = panel.querySelector( '.fpc-voter-cancel' );
        if ( s ) { s.disabled = false; s.textContent = 'Submit ' + vote.label; }
        if ( c ) c.disabled = false;
    }
    function failPanel( panel, vote, msg ) {
        if ( typeof mw !== 'undefined' ) mw.notify( 'Vote failed: ' + msg, { type: 'error', autoHide: false } );
        resetPanel( panel, vote );
    }
    /** Turn an API error into an actionable message. */
    function apiError( e ) {
        if ( typeof e === 'string' ) {
            if ( e === 'editconflict' ) return 'edit conflict, someone edited the page; reload and retry';
            if ( e === 'protectedpage' ) return 'the page is protected';
            if ( e === 'blocked' ) return 'your account is blocked';
            if ( e === 'ratelimited' ) return 'rate limited, wait a moment and retry';
            if ( e === 'missingtitle' || e === 'nocreate-missing' ) return 'the nomination subpage does not exist (it may have been moved/deleted)';
            return e;
        }
        return ( e && e.error && e.error.info ) || ( e && e.info ) || 'unknown error';
    }

    /* --------------------------------------------------------------------- *
     *  Styles
     * --------------------------------------------------------------------- */
    /* ===================================================================== *
     *  Image-analysis engine (moved from fpc-archiver.js)
     *  The EXIF "info box" + FP-ready readiness + camera DB + OpenCV/canvas/ELA
     *  + loupe. Drives off a per-nom `entry` built by renderExifEngine() below,
     *  exactly like the archiver's old prefetch pipeline did, but here it lives
     *  with the VOTER (the tool you use while reviewing), and the archiver keeps
     *  only the closing/archiving functions.
     * ===================================================================== */

    // Fetch the rich per-file data the engine needs (imageinfo + wikitext + cats
    // + globalusage + duplicate files), and stamp the __annotations buildExifSummary
    // and runChecks consume. Mirrors the archiver's old runReadinessChecks fetch.
    function fetchEngineReadinessData( fileTitle, api ) {
        return api.get( {
            action: 'query', titles: fileTitle, redirects: 1,
            prop: 'imageinfo|revisions|categories|duplicatefiles|globalusage',
            iiprop: 'size|mime|url|commonmetadata|user|timestamp|sha1', iilimit: 'max',
            rvprop: 'content', rvslots: 'main', cllimit: 'max', clshow: '!hidden',
            dflimit: 5, gulimit: 50, guprop: 'url', format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var pages = ( res && res.query && res.query.pages ) || [];
            var redirects = ( res && res.query && res.query.redirects ) || [];
            var redirMap = {}; redirects.forEach( function ( r ) { redirMap[ r.from ] = r.to; } );
            var byTitle = {}; pages.forEach( function ( p ) { byTitle[ p.title ] = p; } );
            var p = byTitle[ redirMap[ fileTitle ] || fileTitle ] || pages[ 0 ];
            if ( !p || p.missing ) return null;
            var allII = p.imageinfo || [];
            var ii = allII[ 0 ];
            if ( !ii || !ii.width ) return null;
            var firstUp = allII[ allII.length - 1 ];
            if ( firstUp ) { ii.__firstUploadTimestamp = firstUp.timestamp; ii.__firstUploadUser = firstUp.user; }
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            var cats = ( p.categories || [] ).map( function ( c ) { return c.title.replace( 'Category:', '' ); } );
            ii.__duplicateFiles = ( p.duplicatefiles || [] ).map( function ( d ) { return d.name; } );
            ii.__pageid = p.pageid;
            ii.__isQI = /\{\{\s*(?:QualityImage|Quality[ _]image)\b/i.test( wt ) || cats.some( function ( c ) { return /^Quality images?\b/i.test( c ); } );
            ii.__isVI = /\{\{\s*(?:[Vv]alued[ _]image|VI)\s*[|}]/.test( wt ) || cats.some( function ( c ) { return /^Valued images?\b/i.test( c ); } );
            ii.__isFP = /\{\{\s*(?:Featured[ _]?(?:picture|image|media)|FP)\s*[}|]/i.test( wt ) ||
                /\{\{\s*Assessments\b[^}]*\bfeatured\s*=\s*[1y]/i.test( wt ) ||
                cats.some( function ( c ) { return /^Featured pictures?\b/i.test( c ); } );
            var gu = p.globalusage || [];
            var wikiSet = {}, byWiki = {};
            gu.forEach( function ( u ) {
                if ( !u.wiki ) return;
                wikiSet[ u.wiki ] = ( wikiSet[ u.wiki ] || 0 ) + 1;
                if ( !byWiki[ u.wiki ] ) byWiki[ u.wiki ] = [];
                byWiki[ u.wiki ].push( { title: u.title, url: u.url } );
            } );
            ii.__globalUsage = {
                articleCount: gu.length, wikis: Object.keys( wikiSet ),
                topWikis: Object.keys( wikiSet ).sort( function ( a, b ) { return wikiSet[ b ] - wikiSet[ a ]; } ).slice( 0, 5 ).map( function ( w ) { return { wiki: w, count: wikiSet[ w ] }; } ),
                usagesByWiki: byWiki, sampleUrls: gu.slice( 0, 3 ).map( function ( u ) { return u.url; } ), truncated: gu.length >= 50
            };
            return { ii: ii, wt: wt, cats: cats };
        } ).catch( function () { return null; } );
    }

    // Per-nom entry point: build the engine `entry` and render the readiness pill
    // + EXIF aside. Mirrors the archiver's old single-file readiness path (sets
    // and delist noms are skipped, exactly as runReadinessChecks did).
    function renderExifEngine( ctx, head, nom ) {
        if ( !nom || nom.missing || nom.closed ) return;
        if ( nom.isSet || nom.isRemoval ) return;
        if ( !nom.images || !nom.images.length ) return;
        var fileTitle = nom.images[ 0 ];
        if ( !/^File:/.test( fileTitle ) ) return;
        var entry = {
            head: head, fileTitle: fileTitle, nomPage: nom.nomPage,
            isSet: false, isDelist: false, gallery: detectGallery( nom.wikitext ),
            // Kept for the vote report, which reads the nomination rather than
            // the file. nom.wikitext is already in hand, no extra request.
            nomWikitext: nom.wikitext,
            nomStartMs: nom.startDate ? +nom.startDate : null
        };
        recordPageVoters( nom.nomPage, nom.wikitext );
        fetchEngineReadinessData( fileTitle, ctx.api ).then( function ( data ) {
            if ( !data ) return;
            entry.readiness = { checks: runChecks( fileTitle, data.ii, data.wt, data.cats ), imageinfo: data.ii, wikitext: data.wt, cats: data.cats };
            renderReadinessBadge( entry );
            setTimeout( function () { runCanvasAnalysis( entry ); }, 50 );
            setTimeout( function () { runAsyncReadinessChecks( entry, ctx.api ); }, 100 );
        } );
    }

    var CAMERA_WIKI_TITLE = {
        'Air 2S': 'DJI Air',
        'COOLPIX 5400': 'Nikon Coolpix 5400',
        'COOLPIX A': 'Nikon Coolpix A',
        'COOLPIX P1000': 'Nikon Coolpix P1000',
        'COOLPIX P7000': 'Nikon Coolpix P7000',
        'COOLPIX P7100': 'Nikon Coolpix P7100',
        'COOLPIX P900': 'Nikon Coolpix P900',
        'DC-G6': 'Panasonic Lumix DMC-G6',
        'DC-G7': 'Panasonic Lumix DMC-G7',
        'DC-G80': 'Panasonic Lumix DMC-G85/G80',
        'DC-G85': 'Panasonic Lumix DMC-G85/G80',
        'DC-G9': 'Panasonic Lumix DC-G9',
        'DC-G9 II': 'Panasonic Lumix DC-G9',
        'DC-GH5': 'Panasonic Lumix DC-GH5',
        'DC-GH5M2': 'Panasonic Lumix DC-GH5M2',
        'DC-GH6': 'Panasonic Lumix DC-GH6',
        'DC-GH7': 'Panasonic Lumix DC-GH7',
        'DC-GX80': 'Panasonic Lumix DMC-GX8',
        'DC-GX9': 'Panasonic Lumix DC-GX9',
        'DMC-GH1': 'Panasonic Lumix DMC-GH1',
        'DMC-GH2': 'Panasonic Lumix DMC-GH2',
        'DMC-GH3': 'Panasonic Lumix DMC-GH3',
        'DMC-GH4': 'Panasonic Lumix DMC-GH4',
        'DMC-GH5': 'Panasonic Lumix DC-GH5',
        'DMC-GH5S': 'Panasonic Lumix DC-GH5S',
        'DMC-GX7': 'Panasonic Lumix DMC-GX7',
        'DSC-RX1': 'Sony Cyber-shot DSC-RX1',
        'DSC-RX10': 'Sony Cyber-shot DSC-RX10',
        'DSC-RX100': 'Sony Cyber-shot DSC-RX100 series',
        'DSC-RX100M2': 'Sony Cyber-shot DSC-RX100 series',
        'DSC-RX100M3': 'Sony Cyber-shot DSC-RX100 series',
        'DSC-RX100M4': 'Sony Cyber-shot DSC-RX100 IV',
        'DSC-RX10M2': 'Sony Cyber-shot DSC-RX10 II',
        'DSC-RX1R': 'Sony Cyber-shot DSC-RX1',
        'DSLR-A550': 'Sony Alpha 550',
        'DSLR-A580': 'Sony Alpha 580',
        'DSLR-A700': 'Sony Alpha 700',
        'DSLR-A850': 'Sony Alpha 850',
        'DSLR-A900': 'Sony Alpha 900',
        'E-3': 'Olympus E-3',
        'E-30': 'Olympus E-30',
        'E-300': 'Olympus E-300',
        'E-330': 'Olympus E-330',
        'E-410': 'Olympus E-410',
        'E-420': 'Olympus E-420',
        'E-450': 'Olympus E-450',
        'E-5': 'Olympus E-5',
        'E-500': 'Olympus E-500',
        'E-510': 'Olympus E-510',
        'E-520': 'Olympus E-520',
        'E-620': 'Olympus E-620',
        'E-M1': 'Olympus OM-D E-M1',
        'E-M10': 'Olympus OM-D E-M10',
        'E-M10MarkII': 'Olympus OM-D E-M10 Mark II',
        'E-M10MarkIII': 'Olympus OM-D E-M10 Mark III',
        'E-M10MarkIV': 'Olympus OM-D E-M10 Mark IV',
        'E-M1MarkII': 'Olympus OM-D E-M1 Mark II',
        'E-M1MarkIII': 'Olympus OM-D E-M1 Mark III',
        'E-M1X': 'Olympus OM-D E-M1',
        'E-M5': 'Olympus OM-D E-M5',
        'E-M5MarkII': 'Olympus OM-D E-M5 Mark II',
        'E-M5MarkIII': 'Olympus OM-D E-M5 Mark III',
        'E-PL7': 'Olympus PEN E-PL7',
        'E-PL9': 'Olympus PEN E-PL9',
        'EOS 1000D': 'Canon EOS 1000D',
        'EOS 100D': 'Canon EOS 100D',
        'EOS 10D': 'Canon EOS 10D',
        'EOS 1100D': 'Canon EOS 1100D',
        'EOS 1200D': 'Canon EOS 1200D',
        'EOS 1300D': 'Canon EOS 1300D',
        'EOS 1500D': 'Canon EOS 2000D',
        'EOS 2000D': 'Canon EOS 2000D',
        'EOS 200D': 'Canon EOS 200D',
        'EOS 20D': 'Canon EOS 20D',
        'EOS 250D': 'Canon EOS 250D',
        'EOS 300D': 'Canon EOS 300D',
        'EOS 30D': 'Canon EOS 30D',
        'EOS 350D': 'Canon EOS 350D',
        'EOS 400D': 'Canon EOS 400D',
        'EOS 40D': 'Canon EOS 40D',
        'EOS 450D': 'Canon EOS 450D',
        'EOS 500D': 'Canon EOS 500D',
        'EOS 50D': 'Canon EOS 50D',
        'EOS 550D': 'Canon EOS 550D',
        'EOS 5D': 'Canon EOS 5D',
        'EOS 5D Mark II': 'Canon EOS 5D Mark II',
        'EOS 5D Mark III': 'Canon EOS 5D Mark III',
        'EOS 5D Mark IV': 'Canon EOS 5D Mark IV',
        'EOS 5DS': 'Canon EOS 5DS',
        'EOS 5DS R': 'Canon EOS 5DS',
        'EOS 600D': 'Canon EOS 600D',
        'EOS 60D': 'Canon EOS 60D',
        'EOS 650D': 'Canon EOS 650D',
        'EOS 6D': 'Canon EOS 6D',
        'EOS 6D Mark II': 'Canon EOS 6D Mark II',
        'EOS 700D': 'Canon EOS 700D',
        'EOS 70D': 'Canon EOS 70D',
        'EOS 750D': 'Canon EOS 750D',
        'EOS 760D': 'Canon EOS 750D',
        'EOS 77D': 'Canon EOS 77D',
        'EOS 7D': 'Canon EOS 7D',
        'EOS 7D Mark II': 'Canon EOS 7D Mark II',
        'EOS 800D': 'Canon EOS 800D',
        'EOS 80D': 'Canon EOS 80D',
        'EOS 850D': 'Canon EOS 850D',
        'EOS 90D': 'Canon EOS 90D',
        'EOS D30': 'Canon EOS D30',
        'EOS D60': 'Canon EOS D60',
        'EOS M': 'Canon EOS M',
        'EOS M10': 'Canon EOS M10',
        'EOS M100': 'Canon EOS M100',
        'EOS M2': 'Canon EOS M2',
        'EOS M200': 'Canon EOS M200',
        'EOS M3': 'Canon EOS M3',
        'EOS M5': 'Canon EOS M5',
        'EOS M50': 'Canon EOS M50',
        'EOS M50 Mark II': 'Canon EOS M50 Mark II',
        'EOS M6': 'Canon EOS M6',
        'EOS M6 Mark II': 'Canon EOS M6 Mark II',
        'EOS R': 'Canon EOS R',
        'EOS R1': 'Canon EOS R1',
        'EOS R10': 'Canon EOS R10',
        'EOS R100': 'Canon EOS R100',
        'EOS R3': 'Canon EOS R3',
        'EOS R5': 'Canon EOS R5',
        'EOS R5 Mark II': 'Canon EOS R5 Mark II',
        'EOS R50': 'Canon EOS R50',
        'EOS R5C': 'Canon EOS R5',
        'EOS R6': 'Canon EOS R6',
        'EOS R6 Mark II': 'Canon EOS R6 Mark II',
        'EOS R6 Mark III': 'Canon EOS R6 Mark III',
        'EOS R7': 'Canon EOS R7',
        'EOS R8': 'Canon EOS R8',
        'EOS RP': 'Canon EOS RP',
        'EOS-1D Mark IV': 'Canon EOS-1D Mark IV',
        'EOS-1D X': 'Canon EOS-1D X',
        'EOS-1D X Mark II': 'Canon EOS-1D X Mark II',
        'EOS-1D X Mark III': 'Canon EOS-1D X Mark III',
        'EOS-1Ds Mark II': 'Canon EOS-1Ds Mark II',
        'EOS-1Ds Mark III': 'Canon EOS-1Ds Mark III',
        'GFX 100': 'Fujifilm GFX100',
        'GFX 100 II': 'Fujifilm GFX100 II',
        'GFX 100S': 'Fujifilm GFX100S',
        'GFX 100S II': 'Fujifilm GFX100S II',
        'GFX 50R': 'Fujifilm GFX 50R',
        'GFX 50S': 'Fujifilm GFX 50S',
        'GFX 50S II': 'Fujifilm GFX 50S',
        'ILCA-77M2': 'Sony Alpha 77 II',
        'ILCA-99': 'Sony Alpha 99',
        'ILCA-99M2': 'Sony α99 II',
        'ILCE-1': 'Sony α1',
        'ILCE-1M2': 'Sony α1 II',
        'ILCE-5000': 'Sony α5000',
        'ILCE-5100': 'Sony α5100',
        'ILCE-6000': 'Sony α6000',
        'ILCE-6300': 'Sony α6300',
        'ILCE-6400': 'Sony α6400',
        'ILCE-6500': 'Sony α6500',
        'ILCE-6600': 'Sony α6600',
        'ILCE-6700': 'Sony α6700',
        'ILCE-7': 'Sony α7',
        'ILCE-7M2': 'Sony α7 II',
        'ILCE-7M3': 'Sony α7 III',
        'ILCE-7M4': 'Sony α7 IV',
        'ILCE-9': 'Sony α9',
        'ILCE-9M3': 'Sony α9 III',
        'LEICA M (Typ 240)': 'Leica M (Typ 240)',
        'LEICA M-P': 'Leica M (Typ 240)',
        'LEICA M10': 'Leica M10',
        'LEICA M11': 'Leica M11',
        'LEICA M11 Monochrom': 'Leica M11',
        'LEICA M11-P': 'Leica M11',
        'LEICA M9': 'Leica M9',
        'LEICA Q': 'Leica Q',
        'LEICA Q2': 'Leica Q2',
        'LEICA Q3': 'Leica Q3',
        'LEICA Q3 43': 'Leica Q3 43',
        'LEICA SL': 'Leica SL (Typ 601)',
        'LEICA SL2': 'Leica SL2',
        'LEICA SL2-S': 'Leica SL2',
        'LEICA SL3': 'Leica SL3',
        'LEICA SL3-S': 'Leica SL3',
        'Mavic 2 Pro': 'DJI Mavic',
        'Mavic 2 Zoom': 'DJI Mavic',
        'Mavic 3': 'DJI Mavic',
        'Mavic 3 Pro': 'DJI Mavic',
        'Mavic Air': 'DJI Air',
        'Mavic Air 2': 'DJI Air',
        'Mavic Pro': 'DJI Mavic',
        'Mi 13 Ultra': 'Xiaomi 13',
        'Mi 14 Ultra': 'Xiaomi 14',
        'Mini 2': 'DJI Mini',
        'Mini 3': 'DJI Mini',
        'Mini 3 Pro': 'DJI Mini',
        'NEX-5N': 'Sony NEX-5',
        'NEX-5R': 'Sony NEX-5R',
        'NEX-5T': 'Sony NEX-5T',
        'NEX-6': 'Sony NEX-6',
        'NEX-7': 'Sony NEX-7',
        'NIKON D100': 'Nikon D100',
        'NIKON D200': 'Nikon D200',
        'NIKON D3': 'Nikon D3',
        'NIKON D300': 'Nikon D300',
        'NIKON D3000': 'Nikon D3000',
        'NIKON D300S': 'Nikon D300S',
        'NIKON D3100': 'Nikon D3100',
        'NIKON D3200': 'Nikon D3200',
        'NIKON D3300': 'Nikon D3300',
        'NIKON D3400': 'Nikon D3400',
        'NIKON D3500': 'Nikon D3500',
        'NIKON D3S': 'Nikon D3S',
        'NIKON D3X': 'Nikon D3X',
        'NIKON D4': 'Nikon D4',
        'NIKON D40': 'Nikon D40',
        'NIKON D40X': 'Nikon D40',
        'NIKON D4S': 'Nikon D4S',
        'NIKON D5': 'Nikon D5',
        'NIKON D50': 'Nikon D50',
        'NIKON D500': 'Nikon D500',
        'NIKON D5000': 'Nikon D5000',
        'NIKON D5100': 'Nikon D5100',
        'NIKON D5200': 'Nikon D5200',
        'NIKON D5300': 'Nikon D5300',
        'NIKON D5500': 'Nikon D5500',
        'NIKON D5600': 'Nikon D5600',
        'NIKON D6': 'Nikon D6',
        'NIKON D60': 'Nikon D60',
        'NIKON D600': 'Nikon D600',
        'NIKON D610': 'Nikon D610',
        'NIKON D70': 'Nikon D70',
        'NIKON D700': 'Nikon D700',
        'NIKON D7000': 'Nikon D7000',
        'NIKON D70s': 'Nikon D70',
        'NIKON D7100': 'Nikon D7100',
        'NIKON D7200': 'Nikon D7200',
        'NIKON D750': 'Nikon D750',
        'NIKON D7500': 'Nikon D7500',
        'NIKON D780': 'Nikon D780',
        'NIKON D80': 'Nikon D80',
        'NIKON D800': 'Nikon D800',
        'NIKON D800E': 'Nikon D800',
        'NIKON D810': 'Nikon D810',
        'NIKON D810A': 'Nikon D810',
        'NIKON D850': 'Nikon D850',
        'NIKON D90': 'Nikon D90',
        'NIKON Df': 'Nikon Df',
        'NIKON Z 30': 'Nikon Z30',
        'NIKON Z 5': 'Nikon Z5',
        'NIKON Z 50': 'Nikon Z50',
        'NIKON Z 50_2': 'Nikon Z50II',
        'NIKON Z 5_2': 'Nikon Z5II',
        'NIKON Z 6': 'Nikon Z6',
        'NIKON Z 6_2': 'Nikon Z6II',
        'NIKON Z 6_3': 'Nikon Z6III',
        'NIKON Z 7': 'Nikon Z7',
        'NIKON Z 7_2': 'Nikon Z7II',
        'NIKON Z 8': 'Nikon Z8',
        'NIKON Z 9': 'Nikon Z9',
        'NIKON Z f': 'Nikon Zf',
        'NIKON Z fc': 'Nikon Zfc',
        'NIKON Z6': 'Nikon Z6',
        'NIKON Z6II': 'Nikon Z6II',
        'NIKON Z6III': 'Nikon Z6III',
        'NIKON Z7': 'Nikon Z7',
        'NIKON Z7II': 'Nikon Z7II',
        'OM-1': 'Olympus OM-1',
        'OM-1 Mark II': 'OM System OM-1',
        'OM-3': 'Olympus OM-3',
        'OM-5': 'OM System OM-5',
        'OnePlus 10 Pro': 'OnePlus 10 Pro',
        'OnePlus 11': 'OnePlus 11',
        'OnePlus 12': 'OnePlus 12',
        'PEN-F': 'Olympus PEN-F',
        'PENTAX 645D': 'Pentax 645D',
        'PENTAX 645Z': 'Pentax 645Z',
        'PENTAX K-1': 'Pentax K-1',
        'PENTAX K-3': 'Pentax K-3',
        'PENTAX K-3 II': 'Pentax K-3 II',
        'PENTAX K-3 Mark III': 'Pentax K-3 Mark III',
        'PENTAX K-3 Mark III Monochrome': 'Pentax K-3 Mark III',
        'PENTAX K-5': 'Pentax K-5',
        'PENTAX K-5 II': 'Pentax K-5 II',
        'PENTAX K-5 IIs': 'Pentax K-5 II',
        'PENTAX K-50': 'Pentax K-50',
        'PENTAX K-70': 'Pentax K-70',
        'Pixel 3': 'Pixel 3',
        'Pixel 4': 'Pixel 4',
        'Pixel 5': 'Pixel 5',
        'Pixel 6': 'Pixel 6',
        'Pixel 6 Pro': 'Pixel 6',
        'Pixel 6a': 'Pixel 6a',
        'Pixel 7': 'Pixel 7',
        'Pixel 7 Pro': 'Pixel 7',
        'Pixel 7a': 'Pixel 7a',
        'Pixel 8': 'Pixel 8',
        'Pixel 8 Pro': 'Pixel 8',
        'Pixel 8a': 'Pixel 8a',
        'Pixel 9': 'Pixel 9',
        'Pixel 9 Pro': 'Pixel 9',
        'Pixel 9 Pro XL': 'Pixel 9',
        'PowerShot G1 X': 'Canon PowerShot G1 X',
        'PowerShot G1 X Mark II': 'Canon PowerShot G1 X Mark II',
        'PowerShot G3 X': 'Canon PowerShot G3 X',
        'PowerShot G5 X': 'Canon PowerShot G5 X',
        'PowerShot G7 X': 'Canon PowerShot G7 X',
        'PowerShot G7 X Mark II': 'Canon PowerShot G7 X',
        'PowerShot G9 X': 'Canon PowerShot G9 X',
        'PowerShot G9 X Mark II': 'Canon PowerShot G9 X Mark II',
        'PowerShot S100': 'Canon PowerShot S100',
        'PowerShot S110': 'Canon PowerShot S110',
        'PowerShot S120': 'Canon PowerShot S120',
        'PowerShot S95': 'Canon PowerShot S95',
        'RICOH GR II': 'Ricoh GR (large sensor compact camera)',
        'RICOH GR III': 'Ricoh GR (large sensor compact camera)',
        'RICOH GR IIIx': 'Ricoh GR (large sensor compact camera)',
        'SIGMA fp': 'Sigma fp',
        'SIGMA fp L': 'Sigma fp',
        // SM-S901/S908 are the Galaxy S22 / S22 Ultra, SM-S918 the S23 Ultra,
        // SM-S928 the S24 Ultra (the S9x1/S9x6/S9x8 codes run by generation).
        'SM-S901': 'Samsung Galaxy S22',
        'SM-S908': 'Samsung Galaxy S22',
        'SM-S918': 'Samsung Galaxy S23',
        'SM-S928': 'Samsung Galaxy S24',
        'X-A3': 'Fujifilm X-A3',
        'X-A5': 'Fujifilm X-A5',
        'X-A7': 'Fujifilm X-A7',
        'X-E1': 'Fujifilm X-E1',
        'X-E2': 'Fujifilm X-E2',
        'X-E2S': 'Fujifilm X-E2',
        'X-E3': 'Fujifilm X-E3',
        'X-E4': 'Fujifilm X-E4',
        'X-E5': 'Fujifilm X-E5',
        'X-H1': 'Fujifilm X-H1',
        'X-H2': 'Fujifilm X-H2S',
        'X-H2S': 'Fujifilm X-H2S',
        'X-Pro1': 'Fujifilm X-Pro1',
        'X-Pro2': 'Fujifilm X-Pro2',
        'X-Pro3': 'Fujifilm X-Pro3',
        'X-S10': 'Fujifilm X-S10',
        'X-S20': 'Fujifilm X-S20',
        'X-T1': 'Fujifilm X-T1',
        'X-T10': 'Fujifilm X-T10',
        'X-T100': 'Fujifilm X-T100',
        'X-T2': 'Fujifilm X-T2',
        'X-T20': 'Fujifilm X-T20',
        'X-T200': 'Fujifilm X-T200',
        'X-T3': 'Fujifilm X-T3',
        'X-T30': 'Fujifilm X-T30',
        'X-T30 II': 'Fujifilm X-T30 II',
        'X-T4': 'Fujifilm X-T4',
        'X-T5': 'Fujifilm X-T5',
        'X100': 'Fujifilm X100',
        'X100F': 'Fujifilm X100',
        'X100S': 'Fujifilm X100',
        'X100T': 'Fujifilm X100',
        'X100V': 'Fujifilm X100',
        'X100VI': 'Fujifilm X100',
        'ZV-E10': 'Sony ZV-E10',
        'ZV-E10 II': 'Sony ZV-E10 II',
        'iPhone 11': 'IPhone 11',
        'iPhone 11 Pro': 'IPhone 11 Pro',
        'iPhone 11 Pro Max': 'IPhone 11 Pro',
        'iPhone 12': 'IPhone 12',
        'iPhone 12 Pro': 'IPhone 12 Pro',
        'iPhone 12 Pro Max': 'IPhone 12 Pro',
        'iPhone 12 mini': 'IPhone 12',
        'iPhone 13': 'IPhone 13',
        'iPhone 13 Pro': 'IPhone 13 Pro',
        'iPhone 13 Pro Max': 'IPhone 13 Pro',
        'iPhone 13 mini': 'IPhone 13',
        'iPhone 14': 'IPhone 14',
        'iPhone 14 Plus': 'IPhone 14',
        'iPhone 14 Pro': 'IPhone 14 Pro',
        'iPhone 14 Pro Max': 'IPhone 14 Pro',
        'iPhone 15': 'IPhone 15',
        'iPhone 15 Plus': 'IPhone 15',
        'iPhone 15 Pro': 'IPhone 15 Pro',
        'iPhone 15 Pro Max': 'IPhone 15 Pro',
        'iPhone 16': 'IPhone 16',
        'iPhone 16 Plus': 'IPhone 16',
        'iPhone 16 Pro': 'IPhone 16 Pro',
        'iPhone 16 Pro Max': 'IPhone 16 Pro',
        'iPhone X': 'IPhone X',
        'iPhone XR': 'IPhone XR',
        'iPhone XS': 'IPhone XS',
        'iPhone XS Max': 'IPhone XS',
        // Added 2026-11-05 for the cameras of June–November 2026 nominations that
        // had no link. Each title was resolved on en.wikipedia (redirects followed)
        // and checked to cover the model; series articles stand in where the
        // model has none (the α7 article covers the α7R, α7C, α7CR and α7C II).
        'EOS R6m2': 'Canon EOS R6 Mark II', 'EOS R5m2': 'Canon EOS R5 Mark II', 'EOS M50m2': 'Canon EOS M50 Mark II',
        'EOS DIGITAL REBEL XTi': 'Canon EOS 400D', 'EOS REBEL T2i': 'Canon EOS 550D', 'EOS REBEL T3i': 'Canon EOS 600D',
        'EOS REBEL T5': 'Canon EOS 1200D', 'EOS REBEL T5i': 'Canon EOS 700D',
        'PowerShot SX700 HS': 'Canon PowerShot S', 'DIGITAL IXUS 860 IS': 'Canon Digital IXUS',
        'ILCE-7RM5': 'Sony α7R V', 'ILCE-7RM4A': 'Sony α7R IV', 'ILCE-7RM4': 'Sony α7R IV',
        'ILCE-7RM3A': 'Sony α7R III', 'ILCE-7RM3': 'Sony α7R III', 'ILCE-7RM2': 'Sony α7R II', 'ILCE-7R': 'Sony α7',
        'ILCE-7CR': 'Sony α7', 'ILCE-7CM2': 'Sony α7', 'ILCE-7C': 'Sony α7',
        'DSC-RX1RM2': 'Sony Cyber-shot DSC-RX1', 'DSC-RX10M3': 'Sony RX', 'DSC-RX100M7A': 'Sony Cyber-shot DSC-RX100 series',
        'DSC-HX90V': 'Sony Cyber-shot DSC-HX90V', 'DSC-HX400V': 'Sony Cyber-shot DSC-HX400V',
        'NEX-F3': 'Sony NEX-F3', 'NEX-3': 'Sony NEX-5', 'SLT-A77V': 'Sony Alpha 77', 'DSLR-A100': 'Sony Alpha 100', 'DSLR-A350': 'Sony Alpha 350',
        'NIKON ZR': 'Nikon ZR', 'NIKON D2Xs': 'Nikon D2X',
        'DC-FZ10002': 'Panasonic Lumix DMC-FZ1000', 'DMC-FZ1000': 'Panasonic Lumix DMC-FZ1000', 'DMC-FZ200': 'Panasonic Lumix DMC-FZ200',
        'DMC-FZ28': 'Panasonic Lumix DMC-FZ28', 'DMC-G80': 'Panasonic Lumix DMC-G85/G80', 'DC-S5M2': 'Panasonic Lumix DC-S5', 'DC-S5': 'Panasonic Lumix DC-S5',
        'LEICA D-Lux 4': 'Panasonic Lumix DMC-LX3', 'E-P1': 'Olympus PEN E-P1', 'GR IV': 'Ricoh GR (large sensor compact camera)', 'X-M5': 'Fujifilm X-M5',
        'X1D': 'Hasselblad', 'X2D 100C': 'Hasselblad', 'HASSELBLAD Stellar': 'Sony Cyber-shot DSC-RX100 series',
        'P45+': 'Phase One (company)', 'iXH 150MP': 'Phase One (company)',
        'L1D-20c': 'DJI Mavic', 'L2D-20c': 'DJI Mavic', 'FC220': 'DJI Mavic', 'FC2204': 'DJI Mavic', 'FC4170': 'DJI Mavic', 'FC4382': 'DJI Mavic',
        'FC2103': 'DJI Air', 'FC3170': 'DJI Air', 'FC3411': 'DJI Air', 'FC8282': 'DJI Air', 'FC8284': 'DJI Air',
        'FC7203': 'DJI Mini', 'FC7303': 'DJI Mini', 'FC3582': 'DJI Mini', 'FC3682': 'DJI Mini', 'FC8482': 'DJI Mini', 'FC6310': 'DJI Phantom',
        'Galaxy S23 Ultra': 'Samsung Galaxy S23', 'Galaxy S24 Ultra': 'Samsung Galaxy S24', 'Galaxy A14': 'Samsung Galaxy A14',
        'OPPO Find X7 Ultra': 'Oppo Find X7', 'OnePlus 13': 'OnePlus 13'
    };

    var CAMERA_NOMINAL_MP = {
        // ── Canon EOS R-series (mirrorless full-frame / APS-C) ──
        'EOS R1': 24.2, 'EOS R3': 24.1, 'EOS R5 Mark II': 45, 'EOS R5C': 45, 'EOS R5': 45,
        'EOS R6 Mark III': 32.5, 'EOS R6 Mark II': 24.2, 'EOS R6': 20.1,
        // Add some more recent/missing from major brands
        'X-T50': 40.2, 'X-T40': 26.1,
        'LEICA SL3-S': 24, 'LEICA SL3': 60, 'LEICA M11 Monochrom': 60, 'LEICA M11-P': 60,
        'LEICA D-Lux 8': 17, 'LEICA Q3 43': 60,
        'EOS R7': 32.5, 'EOS R8': 24.2, 'EOS R10': 24.2, 'EOS R50': 24.2, 'EOS R100': 24.1,
        'EOS RP': 26.2, 'EOS R': 30.3,
        // ── Canon EOS 5D / 1D series (full-frame DSLR) ──
        'EOS-1D X Mark III': 20.2, 'EOS-1D X Mark II': 20.2, 'EOS-1D X': 18.1,
        'EOS-1Ds Mark III': 21.1, 'EOS-1Ds Mark II': 16.7, 'EOS-1D Mark IV': 16.1,
        'EOS 5D Mark IV': 30.4, 'EOS 5D Mark III': 22.3, 'EOS 5D Mark II': 21.1, 'EOS 5D': 12.8,
        'EOS 5DS R': 50.6, 'EOS 5DS': 50.6,
        'EOS 6D Mark II': 26.2, 'EOS 6D': 20.2,
        // ── Canon EOS xxD/xxxD (APS-C DSLR) ──
        'EOS 7D Mark II': 20.2, 'EOS 7D': 18,
        'EOS 90D': 32.5, 'EOS 80D': 24.2, 'EOS 77D': 24.2, 'EOS 70D': 20.2, 'EOS 60D': 18, 'EOS 50D': 15.1, 'EOS 40D': 10.1,
        'EOS 850D': 24.1, 'EOS 800D': 24.2, 'EOS 760D': 24.2, 'EOS 750D': 24.2, 'EOS 700D': 18, 'EOS 650D': 18,
        'EOS 250D': 24.1, 'EOS 200D': 24.2, 'EOS 100D': 18,
        'EOS 2000D': 24.1, 'EOS 1500D': 24.1, 'EOS 1300D': 18, 'EOS 1200D': 18,
        'EOS M6 Mark II': 32.5, 'EOS M50 Mark II': 24.1, 'EOS M50': 24.1, 'EOS M6': 24.2, 'EOS M5': 24.2,
        'EOS M3': 24.2, 'EOS M10': 18, 'EOS M100': 24.2, 'EOS M200': 24.2, 'EOS M2': 18, 'EOS M': 18,
        // ── Canon Rebel/Kiss series (APS-C DSLR, older) ──
        'EOS 600D': 18, 'EOS 550D': 18, 'EOS 500D': 15.1, 'EOS 450D': 12.2,
        'EOS 400D': 10.1, 'EOS 350D': 8, 'EOS 300D': 6.3,
        'EOS 1100D': 12.2, 'EOS 1000D': 10.1,
        'EOS 30D': 8.2, 'EOS 20D': 8.2, 'EOS 10D': 6.3, 'EOS D60': 6.3, 'EOS D30': 3.1,
        // ── Sony Alpha (mirrorless) ──
        'ILCE-1M2': 50.1, 'ILCE-1': 50.1,
        'ILCE-9M3': 24.6, 'ILCE-9M2': 24.2, 'ILCE-9': 24.2,
        'ILCE-7RM5': 61, 'ILCE-7RM4A': 61, 'ILCE-7RM4': 61, 'ILCE-7RM3A': 42.4, 'ILCE-7RM3': 42.4, 'ILCE-7RM2': 42.4, 'ILCE-7R': 36.4,
        'ILCE-7SM3': 12.1, 'ILCE-7SM2': 12.2, 'ILCE-7S': 12.2,
        'ILCE-7M4': 33, 'ILCE-7M3': 24.2, 'ILCE-7M2': 24.3, 'ILCE-7': 24.3,
        'ILCE-7CR': 61, 'ILCE-7CM2': 33, 'ILCE-7C': 24.2,
        'ILCE-6700': 26, 'ILCE-6600': 24.2, 'ILCE-6500': 24.2, 'ILCE-6400': 24.2, 'ILCE-6300': 24.2, 'ILCE-6100': 24.2, 'ILCE-6000': 24.3, 'ILCE-5100': 24.3, 'ILCE-5000': 20.1,
        'ZV-E1': 12.1, 'ZV-E10 II': 26, 'ZV-E10': 24.2,
        // Sony DSLR / SLT
        'DSLR-A900': 24.6, 'DSLR-A850': 24.6, 'DSLR-A700': 12.2, 'DSLR-A580': 16.2, 'DSLR-A550': 14.2,
        'ILCA-99M2': 42.4, 'ILCA-99': 24.3, 'ILCA-77M2': 24.3,
        // Sony RX series (compact)
        'DSC-RX1RM2': 42.4, 'DSC-RX1R': 24.3, 'DSC-RX1': 24.3,
        'DSC-RX100M7': 20.1, 'DSC-RX100M6': 20.1, 'DSC-RX100M5A': 20.1, 'DSC-RX100M5': 20.1, 'DSC-RX100M4': 20.1, 'DSC-RX100M3': 20.1, 'DSC-RX100M2': 20.2, 'DSC-RX100': 20.2,
        'DSC-RX10M4': 20.1, 'DSC-RX10M3': 20.1, 'DSC-RX10M2': 20.2, 'DSC-RX10': 20.2,
        'NEX-7': 24.3, 'NEX-6': 16.1, 'NEX-5N': 16.1, 'NEX-5T': 16.1, 'NEX-5R': 16.1,
        // ── Nikon Z (mirrorless) ──
        'NIKON Z 9': 45.7, 'NIKON Z 8': 45.7, 'NIKON Z f': 24.5, 'NIKON Z fc': 20.9,
        'NIKON Z 7_2': 45.7, 'NIKON Z 7': 45.7, 'NIKON Z7II': 45.7, 'NIKON Z7': 45.7,
        'NIKON Z 6_3': 24.5, 'NIKON Z 6_2': 24.5, 'NIKON Z 6': 24.5, 'NIKON Z6III': 24.5, 'NIKON Z6II': 24.5, 'NIKON Z6': 24.5,
        'NIKON Z 5_2': 24.5, 'NIKON Z 5': 24.3, 'NIKON Z 50_2': 20.9, 'NIKON Z 50': 20.9, 'NIKON Z 30': 20.9,
        // Nikon DSLR full-frame
        'NIKON D6': 20.8, 'NIKON D5': 20.8, 'NIKON D4S': 16.2, 'NIKON D4': 16.2, 'NIKON D3X': 24.5, 'NIKON D3S': 12.1, 'NIKON D3': 12.1,
        'NIKON D850': 45.7, 'NIKON D810A': 36.3, 'NIKON D810': 36.3, 'NIKON D800E': 36.3, 'NIKON D800': 36.3,
        'NIKON D780': 24.5, 'NIKON D750': 24.3, 'NIKON D610': 24.3, 'NIKON D600': 24.3, 'NIKON D700': 12.1, 'NIKON Df': 16.2,
        // Nikon DSLR APS-C
        'NIKON D500': 20.9, 'NIKON D300S': 12.3, 'NIKON D300': 12.3, 'NIKON D200': 10.2, 'NIKON D100': 6.1,
        'NIKON D7500': 20.9, 'NIKON D7200': 24.2, 'NIKON D7100': 24.1, 'NIKON D7000': 16.2,
        'NIKON D5600': 24.2, 'NIKON D5500': 24.2, 'NIKON D5300': 24.2, 'NIKON D5200': 24.1, 'NIKON D5100': 16.2, 'NIKON D5000': 12.3,
        'NIKON D3500': 24.2, 'NIKON D3400': 24.2, 'NIKON D3300': 24.2, 'NIKON D3200': 24.2, 'NIKON D3100': 14.2, 'NIKON D3000': 10.2,
        'NIKON D90': 12.3, 'NIKON D80': 10.2, 'NIKON D70': 6.1, 'NIKON D70s': 6.1, 'NIKON D60': 10.2, 'NIKON D50': 6.1, 'NIKON D40': 6.1, 'NIKON D40X': 10.2,
        // ── Fujifilm X (APS-C) and GFX (medium format) ──
        'X-H2S': 26.1, 'X-H2': 40.2, 'X-H1': 24.3,
        'X-T5': 40.2, 'X-T4': 26.1, 'X-T3': 26.1, 'X-T2': 24.3, 'X-T1': 16.3,
        'X-T30 II': 26.1, 'X-T30': 26.1, 'X-T20': 24.3, 'X-T10': 16.3, 'X-T200': 24.2, 'X-T100': 24.2,
        'X-Pro3': 26.1, 'X-Pro2': 24.3, 'X-Pro1': 16.3,
        'X-E5': 40.2, 'X-E4': 26.1, 'X-E3': 24.3, 'X-E2S': 16.3, 'X-E2': 16.3, 'X-E1': 16.3,
        'X-S20': 26.1, 'X-S10': 26.1,
        'X100VI': 40.2, 'X100V': 26.1, 'X100F': 24.3, 'X100T': 16.3, 'X100S': 16.3, 'X100': 12.3,
        'X-A7': 24.2, 'X-A5': 24.2, 'X-A3': 24.2,
        'GFX 100 II': 102, 'GFX 100S II': 102, 'GFX 100S': 102, 'GFX 100': 102,
        'GFX 50S II': 51.4, 'GFX 50S': 51.4, 'GFX 50R': 51.4,
        // FPC-used bodies verified against manufacturer specs (camera-verify pass).
        // EXIF-string aliases (R6m2/M50m2) map to the same MP as the canonical key.
        'EOS R6m2': 24.2, 'EOS M50m2': 24.1, 'EOS DIGITAL REBEL XTi': 10.1,
        'PowerShot G15': 12.1, 'PowerShot G5': 5,
        'DSLR-A100': 10.2, 'PENTAX K10D': 10.2, 'X-M1': 16.3, 'NIKON D2X': 12.4, 'X1D': 50,
        // ── Panasonic / Lumix ──
        'DC-S1R II': 44.3, 'DC-S1R': 47.3, 'DC-S1H': 24.2, 'DC-S1': 24.2,
        'DC-S5M2X': 24.2, 'DC-S5M2': 24.2, 'DC-S5': 24.2,
        'DC-GH7': 25.2, 'DC-GH6': 25.2, 'DMC-GH5S': 10.2, 'DC-GH5M2': 20.3, 'DMC-GH5': 20.3, 'DC-GH5': 20.3, 'DMC-GH4': 16, 'DMC-GH3': 16, 'DMC-GH2': 16, 'DMC-GH1': 12.1,
        'DC-G9 II': 25.2, 'DC-G9': 20.3, 'DC-G99': 20.3, 'DC-G95': 20.3, 'DC-G91': 20.3,
        'DC-G85': 16, 'DC-G80': 16, 'DC-G7': 16, 'DC-G6': 16,
        'DC-GX9': 20.3, 'DC-GX85': 16, 'DC-GX80': 16, 'DMC-GX7': 16,
        // ── Olympus / OM System ──
        'OM-1 Mark II': 20.4, 'OM-1': 20.4, 'OM-5': 20.4, 'OM-3': 20.4,
        'E-M1X': 20.4, 'E-M1MarkIII': 20.4, 'E-M1MarkII': 20.4, 'E-M1': 16.3,
        'E-M5MarkIII': 20.4, 'E-M5MarkII': 16.1, 'E-M5': 16.1,
        'E-M10MarkIV': 20.3, 'E-M10MarkIII': 16.1, 'E-M10MarkII': 16.1, 'E-M10': 16.1,
        'PEN-F': 20.3, 'E-PL10': 16.1, 'E-PL9': 16.1, 'E-PL8': 16.1, 'E-PL7': 16.1,
        // ── Older Olympus 4/3 DSLRs (Four Thirds, not Micro 4/3) ──
        'E-5': 12.3, 'E-3': 10.1, 'E-30': 12.3, 'E-620': 12.3, 'E-600': 12.3,
        'E-520': 10, 'E-510': 10, 'E-500': 8, 'E-450': 10, 'E-420': 10, 'E-410': 10, 'E-330': 7.5, 'E-300': 8,
        // ── Pentax / Ricoh GR ──
        'PENTAX K-1 Mark II': 36.4, 'PENTAX K-1': 36.4,
        'PENTAX K-3 Mark III Monochrome': 25.7, 'PENTAX K-3 Mark III': 25.7, 'PENTAX K-3 II': 24.4, 'PENTAX K-3': 24.4,
        'PENTAX K-70': 24.2, 'PENTAX K-50': 16.3, 'PENTAX K-5 IIs': 16.3, 'PENTAX K-5 II': 16.3, 'PENTAX K-5': 16.3,
        'PENTAX 645Z': 51.4, 'PENTAX 645D': 40,
        'RICOH GR IIIx': 24.2, 'RICOH GR III': 24.2, 'RICOH GR II': 16.2,
        // ── Leica ──
        'LEICA M11': 60, 'LEICA M10': 24, 'LEICA M9': 18, 'LEICA M-P': 24, 'LEICA M (Typ 240)': 24,
        'LEICA SL2-S': 24.6, 'LEICA SL2': 47.3, 'LEICA SL': 24,
        'LEICA Q3': 60, 'LEICA Q2': 47.3, 'LEICA Q': 24,
        // ── Hasselblad / Phase One / Sigma / Leica medium format ──
        'X2D 100C': 100, 'X1D II 50C': 50, 'X1D-50c': 50, 'H6D-100c': 100, 'H6D-50c': 50, 'CFV 100C': 100,
        'IQ4 150MP': 151, 'IQ3 100MP': 101, 'IQ1 100MP': 101, 'IQ3 80MP': 80, 'IQ250': 50,
        'SIGMA fp L': 61, 'SIGMA fp': 24.6,
        // ── Smartphones (main rear camera nominal MP; many shoot at lower bin-default) ──
        'iPhone 16 Pro Max': 48, 'iPhone 16 Pro': 48, 'iPhone 16 Plus': 48, 'iPhone 16': 48,
        'iPhone 15 Pro Max': 48, 'iPhone 15 Pro': 48, 'iPhone 15 Plus': 48, 'iPhone 15': 48,
        'iPhone 14 Pro Max': 48, 'iPhone 14 Pro': 48, 'iPhone 14 Plus': 12, 'iPhone 14': 12,
        'iPhone 13 Pro Max': 12, 'iPhone 13 Pro': 12, 'iPhone 13': 12, 'iPhone 13 mini': 12,
        'iPhone 12 Pro Max': 12, 'iPhone 12 Pro': 12, 'iPhone 12': 12, 'iPhone 12 mini': 12,
        'iPhone 11 Pro Max': 12, 'iPhone 11 Pro': 12, 'iPhone 11': 12,
        'iPhone XS Max': 12, 'iPhone XS': 12, 'iPhone XR': 12, 'iPhone X': 12,
        'Pixel 9 Pro XL': 50, 'Pixel 9 Pro': 50, 'Pixel 9': 50,
        'Pixel 8 Pro': 50, 'Pixel 8a': 64, 'Pixel 8': 50,
        'Pixel 7 Pro': 50, 'Pixel 7a': 64, 'Pixel 7': 50,
        'Pixel 6 Pro': 50, 'Pixel 6a': 12, 'Pixel 6': 50,
        'Pixel 5': 12.2, 'Pixel 4': 12.2, 'Pixel 3': 12.2,
        'SM-S928': 200, 'SM-S918': 200, 'SM-S908': 108, 'SM-S901': 50,
        'OnePlus 12': 50, 'OnePlus 11': 50, 'OnePlus 10 Pro': 48,
        'X90 Pro': 50.3, 'Mi 14 Ultra': 50, 'Mi 13 Ultra': 50,
        // ── DJI drones (EXIF Model is the camera-module code, e.g., FC2103, not "Mavic") ──
        'FC2103': 12,      // DJI Mavic Air (original, 2018), 1/2.3" 12MP
        'FC3411': 20,      // DJI Air 2S (2021), 1" 20MP
        'L1D-20c': 20,     // Mavic 2 Pro Hasselblad camera model id
        'FC2403': 20,      // DJI Mavic 3 (Cine), 4/3 Hasselblad
        'FC6310': 20.1,    // DJI Phantom 4 Pro, 1"
        'FC6520': 20.8,    // DJI Inspire 2 (X5S), 4/3
        'FC3170': 48,      // DJI Mavic Air 2, 1/2" 48 MP
        'FC4170': 12,      // DJI Mavic 3 tele camera (162 mm eq.), 1/2" 12 MP
        'FC7203': 12,      // DJI Mavic Mini (2019), 1/2.3" 12 MP
        'FC2204': 12,      // DJI Mavic 2 Zoom (2018), 1/2.3" 12 MP
        'FC8482': 48,      // DJI Mini 4 Pro (2023), 1/1.3" 48MP (12MP is the binned mode)
        'FC8284': 48,      // DJI Air 3 medium tele (70 mm eq.), 1/1.3" 48 MP
        // Checked 2026-11-05 (see DRONE_SENSOR): the FC4170, FC2204, FC8284 and
        // FC7203 lines above were corrected the same day, they had other drones' specs.
        'L2D-20c': 20,     // DJI Mavic 3 / 3 Classic / 3 Pro Hasselblad camera, 4/3 20 MP
        'FC4382': 48,      // DJI Mavic 3 Pro medium tele (70 mm eq.), 1/1.3" 48 MP
        'FC8282': 48,      // DJI Air 3 wide (2023), 1/1.3" 48 MP
        'FC3582': 48,      // DJI Mini 3 Pro (2022), 1/1.3" 48 MP
        'FC3682': 12,      // DJI Mini 3 (2022), 1/1.3" 12 MP
        'FC7303': 12,      // DJI Mini 2 (2020), 1/2.3" 12 MP
        'FC220': 12.4,     // DJI Mavic Pro original, 1/2.3"
        'FC230': 12.4,     // DJI Phantom 4
        'FC300S': 12.4,    // DJI Phantom 3 Pro
        'FC300X': 12.4,    // DJI Phantom 3 Advanced/Standard
        // ── Older compacts seen in FPC ──
        'COOLPIX P7100': 10.1, 'COOLPIX P7000': 10.1, 'COOLPIX P900': 16, 'COOLPIX P1000': 16,
        'COOLPIX A': 16.2, 'COOLPIX 8800': 8, 'COOLPIX 5400': 5,
        'PowerShot G1 X Mark III': 24.2, 'PowerShot G1 X Mark II': 13.1, 'PowerShot G1 X': 14.3,
        'PowerShot G7 X Mark III': 20.1, 'PowerShot G7 X Mark II': 20.1, 'PowerShot G7 X': 20.2,
        'PowerShot G9 X Mark II': 20.1, 'PowerShot G9 X': 20.2,
        'PowerShot G5 X Mark II': 20.1, 'PowerShot G5 X': 20.2, 'PowerShot G3 X': 20.2,
        'PowerShot S95': 10, 'PowerShot S100': 12.1, 'PowerShot S110': 12.1, 'PowerShot S120': 12.1,
        // Added 2026-06-13 from a 3-month FPC nomination scan: Canon Rebel/Kiss
        // US/JP EXIF aliases of bodies already present under global names, plus
        // missing/recent bodies. Specs verified vs manufacturer. (Boundary-aware
        // matcher: 'EOS REBEL T5' won't swallow 'T5i', etc.)
        'EOS REBEL T5i': 18, 'EOS REBEL T4i': 18, 'EOS REBEL T5': 18, 'EOS REBEL T3': 12.2, 'EOS REBEL SL1': 18,
        'EOS Rebel T7i': 24.2, 'EOS Kiss X4': 18, 'EOS DIGITAL REBEL XS': 10.1, 'EOS-1D Mark III': 10.1,
        'ZV-E10M2': 26, 'NEX-F3': 16.1, 'SLT-A55V': 16.2, 'SLT-A77V': 24.3, 'SLT-A77': 24.3, 'DSC-R1': 10.3,
        'DMC-GF2': 12.1, 'DMC-G1': 12.1, 'DMC-G80': 16, 'DC-FZ10002': 20.1,
        'E-P1': 12.3, 'XF10': 24.2, 'HERO9 Black': 20, 'NIKON ZR': 24.5,
        // Added 2026-11-05 from the cameras of the 1,424 files nominated June to
        // November 2026 that the table missed, specs from the manufacturers.
        // Phones list the main camera; their usual 12 MP / 24 MP files are the
        // pixel-binned output, which the native-resolution check accepts.
        'EOS R5m2': 45, 'EOS REBEL T3i': 18, 'EOS REBEL T2i': 18,
        'NIKON D2Xs': 12.4, 'NEX-3': 14.2, 'DSLR-A350': 14.2,
        'X-M5': 26.1, 'GR IV': 25.7, 'HASSELBLAD Stellar': 20.2, 'LEICA D-Lux 4': 10.1,
        'DSC-RX100M7A': 20.1, 'DSC-HX90V': 18.2, 'DSC-HX400V': 20.4,
        'DMC-FZ1000': 20.1, 'DMC-FZ200': 12.1, 'DMC-FZ28': 10.1, 'DMC-TZ5': 9.1, 'DC-G100': 20.3,
        'PowerShot SX700 HS': 16.1, 'DIGITAL IXUS 860 IS': 8,
        'Galaxy S23 Ultra': 200, 'Galaxy S24 Ultra': 200, 'Galaxy A14': 50, 'SM-A215': 16,
        'vivo X200 Pro': 50, 'OPPO Find X7 Ultra': 50, 'OnePlus 13': 50, 'realme C65 5G': 50, 'motorola one hyper': 64,
        'iXH 150MP': 151,
        // Medium-format digital BACKS (real cameras, fixed sensor MP). Specs
        // verified 2026-06-13. Multishot ceilings (H5D-50c MS, Sinar 54H) are in
        // CAMERA_HIGHRES_MP. Flatbed/repro SCANNERS are handled by classifyCamera
        // (kind 'scanner'), NOT here, they have no fixed MP.
        'P45+': 39, 'P65+': 60.5, 'H 25': 22, 'Leaf Aptus-II 12': 80,
        'Hasselblad H4D-40': 40, 'Hasselblad H5D-50c MS': 50, 'CFMS': 39, 'Sinar 54H': 22
    };

    // Sensor-shift / pixel-shift HIGH-RES output ceiling (MP) for bodies that
    // can legitimately produce a single image LARGER than their sensor MP via a
    // multi-frame high-res mode (Olympus/OM High Res Shot, Panasonic HighRes,
    // Sony Pixel Shift Multi Shooting 16-shot, Fuji Pixel Shift Multi-Shot,
    // Nikon pixel shift). Used as the upper bound for the "native camera
    // resolution" check so an in-spec high-res capture is NOT mis-flagged as
    // upscaling/undisclosed stitching. Verified vs manufacturer specs 2026-06-13.
    // EXCLUDED on purpose (mode does NOT increase pixel count): Pentax Pixel
    // Shift Resolution, Sony A7R III 4-shot, original E-M1/E-M5 (no HRS), Fuji
    // GFX 50-series & Hasselblad X1D (no multi-shot), Nikon Z9 (no pixel shift).
    // Keys MUST match CAMERA_NOMINAL_MP keys (same matcher).
    var CAMERA_HIGHRES_MP = {
        // Olympus / OM System High Res Shot (tripod 80MP RAW; handheld 50MP).
        'E-M1X': 80, 'E-M1MarkIII': 80, 'E-M1MarkII': 80, 'E-M5MarkIII': 80, 'E-M5MarkII': 64,
        'OM-1 Mark II': 80, 'OM-1': 80, 'OM-5': 80, 'OM-3': 80,
        // Panasonic High Resolution mode.
        'DC-G9 II': 100, 'DC-G9': 80.6, 'DC-S1R II': 177, 'DC-S1R': 187, 'DC-S1H': 96, 'DC-S1': 96,
        // Sony Pixel Shift Multi Shooting (16-shot composite; A7R III is 4-shot, no MP gain → omitted).
        'ILCE-7RM5': 240.8, 'ILCE-7RM4A': 240.8, 'ILCE-7RM4': 240.8, 'ILCE-1M2': 199, 'ILCE-1': 199,
        // Fujifilm Pixel Shift Multi-Shot (GFX 100-series only).
        'GFX 100 II': 400, 'GFX 100S II': 400, 'GFX 100S': 400, 'GFX 100': 400,
        // Nikon pixel shift (firmware; Z8 only, Z9 has none).
        'NIKON Z 8': 180, 'NIKON Z8': 180,
        // Medium-format multishot backs (sensor-shift micro-step → quadrupled res).
        'Hasselblad H5D-50c MS': 200, 'Sinar 54H': 88
    };

    // [ maxNativeISO, fastestShutterDenominator ] per body (top FPC bodies),
    // verified vs manufacturer 2026-06-13. Used to flag EXIF that is physically
    // impossible for the body (corrupt / edited / wrong-camera metadata):
    //   • shutter faster than the body's top speed (incl. electronic), there is
    //     no "extended" shutter, so this is a clean signal.
    //   • ISO far above native (×8), generous so legit EXTENDED/Hi ISO is never
    //     flagged; only catches absurd values.
    var CAMERA_LIMITS = {
        'ILCE-1': [32000, 32000], 'ILCE-1M2': [32000, 32000], 'ILCE-7M3': [51200, 8000],
        'ILCE-7RM3': [32000, 8000], 'ILCE-7RM4': [32000, 8000], 'ILCE-7RM5': [32000, 8000],
        'DSLR-A550': [12800, 4000], 'DMC-GH3': [12800, 4000], 'DC-GH5': [25600, 16000], 'DC-S5M2': [51200, 8000],
        'NIKON D750': [12800, 4000], 'NIKON D7100': [6400, 8000], 'NIKON D850': [25600, 8000],
        'NIKON D300': [3200, 8000], 'NIKON D300S': [3200, 8000], 'NIKON D5200': [6400, 4000],
        'NIKON D90': [3200, 4000], 'NIKON D700': [6400, 8000], 'NIKON D5100': [6400, 4000],
        'NIKON D7000': [6400, 8000], 'NIKON D500': [51200, 8000], 'NIKON D800E': [6400, 8000],
        'NIKON D800': [6400, 8000], 'NIKON D810': [12800, 8000], 'NIKON Z 9': [25600, 32000], 'NIKON Z 8': [25600, 32000],
        'Canon EOS 5D Mark II': [6400, 8000], 'Canon EOS 5DS R': [6400, 8000], 'Canon EOS 80D': [16000, 8000],
        'Canon EOS M': [12800, 4000], 'Canon EOS 6D': [25600, 4000], 'Canon EOS 500D': [3200, 4000],
        'Canon EOS 5D Mark III': [25600, 8000], 'Canon EOS-1D X Mark II': [51200, 8000], 'Canon EOS 7D': [6400, 8000],
        'Canon EOS 5D Mark IV': [32000, 8000], 'Canon EOS 400D DIGITAL': [1600, 4000], 'Canon EOS R6m2': [102400, 16000],
        'Canon EOS 50D': [3200, 8000], 'Canon EOS 60D': [6400, 8000], 'Canon EOS 40D': [1600, 8000],
        'Canon EOS R': [40000, 8000], 'Canon EOS R5': [51200, 8000], 'Canon EOS R3': [102400, 64000],
        'E-M5MarkII': [25600, 16000], 'E-M1MarkIII': [25600, 32000], 'OM-1': [102400, 32000],
        'PENTAX K-5 II': [12800, 8000], 'GFX 100S': [12800, 16000], 'FUJIFILM X-T5': [12800, 180000],
        // Added 2026-11-05 for the most used bodies of June–November 2026 nominations,
        // from the manufacturers' spec sheets. 'NIKON Z 6' would also match the
        // Z 6_2 and Z 6_3 ('_' ends a name), so the Z 6_3, which reaches 1/16000
        // electronically, has its own line.
        'Canon EOS 250D': [25600, 4000], 'Canon EOS 200D II': [25600, 4000], 'Canon EOS 200D': [25600, 4000],
        'Canon EOS 800D': [25600, 4000], 'Canon EOS M50m2': [25600, 4000], 'Canon EOS R10': [32000, 16000],
        'Canon EOS R8': [102400, 16000], 'Canon EOS R6 Mark III': [64000, 16000], 'Canon EOS R5m2': [51200, 32000],
        'NIKON Z 7_2': [25600, 8000], 'NIKON Z 6_3': [64000, 16000], 'NIKON Z 6': [51200, 8000],
        'NIKON D3500': [25600, 4000], 'NIKON D3300': [12800, 4000],
        'DSC-RX1RM2': [25600, 4000], 'ILCE-7CR': [32000, 8000], 'ILCE-7M4': [51200, 8000]
    };

    var CAMERA_RELEASE_YEAR = {
        'EOS R1': 2024, 'EOS R3': 2021, 'EOS R5 Mark II': 2024, 'EOS R5C': 2022, 'EOS R5': 2020,
        'EOS R6 Mark III': 2025, 'EOS R6 Mark II': 2022, 'EOS R6': 2020, 'EOS R7': 2022, 'EOS R8': 2023, 'EOS R10': 2022, 'EOS R50': 2023, 'EOS R100': 2023,
        'EOS RP': 2019, 'EOS R': 2018,
        'EOS-1D X Mark III': 2020, 'EOS-1D X Mark II': 2016, 'EOS-1D X': 2012,
        'EOS 5D Mark IV': 2016, 'EOS 5D Mark III': 2012, 'EOS 5D Mark II': 2008, 'EOS 5D': 2005,
        'EOS 5DS R': 2015, 'EOS 5DS': 2015,
        'EOS 6D Mark II': 2017, 'EOS 6D': 2012,
        'EOS 7D Mark II': 2014, 'EOS 7D': 2009,
        'EOS 90D': 2019, 'EOS 80D': 2016, 'EOS 77D': 2017, 'EOS 70D': 2013, 'EOS 60D': 2010, 'EOS 50D': 2008, 'EOS 40D': 2007,
        'EOS 850D': 2020, 'EOS 800D': 2017, 'EOS 700D': 2013, 'EOS 600D': 2011, 'EOS 550D': 2010, 'EOS 500D': 2009,
        'EOS 450D': 2008, 'EOS 400D': 2006, 'EOS 350D': 2005, 'EOS 300D': 2003, 'EOS 1100D': 2011, 'EOS 1000D': 2008,
        'EOS 30D': 2006, 'EOS 20D': 2004, 'EOS 10D': 2003, 'EOS D60': 2002, 'EOS D30': 2000,
        'EOS M': 2012, 'EOS M2': 2013, 'EOS M3': 2015, 'EOS M10': 2015, 'EOS M100': 2017, 'EOS M200': 2019,
        'EOS 250D': 2019, 'EOS 200D': 2017,
        'ILCE-1': 2021, 'ILCE-9M3': 2024, 'ILCE-9M2': 2019, 'ILCE-9': 2017,
        'ILCE-7RM5': 2022, 'ILCE-7RM4': 2019, 'ILCE-7RM3': 2017, 'ILCE-7RM2': 2015, 'ILCE-7R': 2013,
        'ILCE-7SM3': 2020, 'ILCE-7SM2': 2015, 'ILCE-7S': 2014,
        'ILCE-7M4': 2021, 'ILCE-7M3': 2018, 'ILCE-7M2': 2014, 'ILCE-7': 2013,
        'ILCE-7CR': 2023, 'ILCE-7CM2': 2023, 'ILCE-7C': 2020,
        'ILCE-6700': 2023, 'ILCE-6600': 2019, 'ILCE-6500': 2016, 'ILCE-6400': 2019, 'ILCE-6300': 2016, 'ILCE-6000': 2014,
        'NIKON Z 9': 2021, 'NIKON Z 8': 2023, 'NIKON Z f': 2023, 'NIKON Z fc': 2021,
        'NIKON Z 7_2': 2020, 'NIKON Z 7': 2018, 'NIKON Z 6_3': 2024, 'NIKON Z 6_2': 2020, 'NIKON Z 6': 2018,
        'NIKON Z 5': 2020, 'NIKON Z 50': 2019,
        'NIKON D6': 2020, 'NIKON D5': 2016, 'NIKON D4S': 2014, 'NIKON D4': 2012,
        'NIKON D850': 2017, 'NIKON D810': 2014, 'NIKON D800': 2012,
        'NIKON D780': 2020, 'NIKON D750': 2014, 'NIKON D610': 2013, 'NIKON D600': 2012,
        'NIKON D500': 2016, 'NIKON D7500': 2017, 'NIKON D7200': 2015, 'NIKON D7100': 2013,
        'X-T5': 2022, 'X-T4': 2020, 'X-T3': 2018, 'X-T2': 2016,
        'X-H2S': 2022, 'X-H2': 2022,
        'X-Pro3': 2019, 'X-Pro2': 2016,
        'X100VI': 2024, 'X100V': 2020, 'X100F': 2017,
        'GFX 100S II': 2024, 'GFX 100 II': 2023, 'GFX 100S': 2021, 'GFX 100': 2019, 'GFX 50S II': 2021, 'GFX 50S': 2017, 'GFX 50R': 2018,
        // FPC-used bodies verified against manufacturer specs (camera-verify pass).
        'EOS R6m2': 2022, 'EOS M50m2': 2020, 'EOS DIGITAL REBEL XTi': 2006,
        'PowerShot G15': 2012, 'PowerShot G5': 2003,
        'DSLR-A100': 2006, 'PENTAX K10D': 2006, 'X-M1': 2013, 'NIKON D2X': 2004, 'X1D': 2016,
        'SLT-A77V': 2011, 'SLT-A77': 2011,
        'iPhone 16': 2024, 'iPhone 15': 2023, 'iPhone 14': 2022, 'iPhone 13': 2021, 'iPhone 12': 2020,
        'iPhone 11': 2019, 'iPhone XS': 2018, 'iPhone X': 2017,
        'Pixel 9': 2024, 'Pixel 8': 2023, 'Pixel 7': 2022, 'Pixel 6': 2021, 'Pixel 5': 2020,
        'DC-GH5': 2017, 'DMC-GH3': 2012, 'DMC-GH4': 2014, 'DMC-GH1': 2009,
        'FC2103': 2018, 'FC3411': 2021, 'L1D-20c': 2018, 'FC2403': 2021, 'FC6310': 2016,
        'FC6520': 2016, 'FC3170': 2020, 'FC4170': 2021, 'FC7203': 2019, 'FC8482': 2023,
        'FC220': 2016, 'FC230': 2016, 'FC300S': 2015, 'FC300X': 2015,
        'COOLPIX P7100': 2011, 'COOLPIX P900': 2015, 'COOLPIX P1000': 2018, 'COOLPIX A': 2013,
        'PowerShot G1 X Mark III': 2017, 'PowerShot G7 X Mark III': 2019, 'PowerShot G7 X Mark II': 2016,
        'PowerShot G5 X Mark II': 2019,
        // ── Release-year fill-ins for popular cameras seen in FPC ──
        // Nikon DSLRs (FF + APS-C) missing years
        'NIKON D810A': 2015, 'NIKON D800E': 2012, 'NIKON D700': 2008, 'NIKON Df': 2013,
        'NIKON D3X': 2008, 'NIKON D3S': 2009, 'NIKON D3': 2007,
        'NIKON D300S': 2009, 'NIKON D300': 2007, 'NIKON D200': 2005, 'NIKON D100': 2002,
        'NIKON D7000': 2010,
        'NIKON D5600': 2016, 'NIKON D5500': 2015, 'NIKON D5300': 2013, 'NIKON D5200': 2012, 'NIKON D5100': 2011, 'NIKON D5000': 2009,
        'NIKON D3500': 2018, 'NIKON D3400': 2016, 'NIKON D3300': 2014, 'NIKON D3200': 2012, 'NIKON D3100': 2010, 'NIKON D3000': 2009,
        'NIKON D90': 2008, 'NIKON D80': 2006, 'NIKON D70s': 2005, 'NIKON D70': 2004, 'NIKON D60': 2008, 'NIKON D50': 2005, 'NIKON D40X': 2007, 'NIKON D40': 2006,
        // Nikon Z missing
        'NIKON Z7II': 2020, 'NIKON Z7': 2018, 'NIKON Z6III': 2024, 'NIKON Z6II': 2020, 'NIKON Z6': 2018,
        'NIKON Z 5_2': 2024, 'NIKON Z 50_2': 2024, 'NIKON Z 30': 2022,
        // Sony Alpha missing
        'ILCE-1M2': 2024, 'ILCE-7RM4A': 2020, 'ILCE-7RM3A': 2021,
        'ILCE-6100': 2019, 'ILCE-5100': 2014, 'ILCE-5000': 2014,
        'ZV-E1': 2023, 'ZV-E10 II': 2024, 'ZV-E10': 2021,
        // Sony DSLR / SLT
        'DSLR-A900': 2008, 'DSLR-A850': 2009, 'DSLR-A700': 2007, 'DSLR-A580': 2010, 'DSLR-A550': 2009,
        'ILCA-99M2': 2016, 'ILCA-99': 2012, 'ILCA-77M2': 2014,
        // Sony RX
        'DSC-RX1RM2': 2015, 'DSC-RX1R': 2013, 'DSC-RX1': 2012,
        'DSC-RX100M7': 2019, 'DSC-RX100M6': 2018, 'DSC-RX100M5A': 2018, 'DSC-RX100M5': 2016,
        'DSC-RX100M4': 2015, 'DSC-RX100M3': 2014, 'DSC-RX100M2': 2013, 'DSC-RX100': 2012,
        'DSC-RX10M4': 2017, 'DSC-RX10M3': 2016, 'DSC-RX10M2': 2015, 'DSC-RX10': 2013,
        // NEX
        'NEX-7': 2011, 'NEX-6': 2012, 'NEX-5T': 2013, 'NEX-5R': 2012, 'NEX-5N': 2011,
        // Fujifilm X / GFX missing
        'X-H1': 2018,
        'X-T50': 2024, 'X-T40': 2025, 'X-T30 II': 2021, 'X-T30': 2019, 'X-T20': 2017, 'X-T10': 2014, 'X-T1': 2014,
        'X-T200': 2020, 'X-T100': 2018,
        'X-Pro1': 2012,
        'X-E5': 2025, 'X-E4': 2021, 'X-E3': 2017, 'X-E2S': 2016, 'X-E2': 2013, 'X-E1': 2012,
        'X-S20': 2023, 'X-S10': 2020,
        'X100T': 2014, 'X100S': 2013, 'X100': 2010,
        'X-A7': 2019, 'X-A5': 2018, 'X-A3': 2016,
        'GFX 100 II': 2023, 'GFX 100S II': 2024, 'GFX 100S': 2021,
        'GFX 50S II': 2021, 'GFX 50S': 2017, 'GFX 50R': 2018,
        // Panasonic missing
        'DC-S1R II': 2025, 'DC-S1R': 2019, 'DC-S1H': 2019, 'DC-S1': 2019,
        'DC-S5M2X': 2023, 'DC-S5M2': 2023, 'DC-S5': 2020,
        'DC-GH7': 2024, 'DC-GH6': 2022, 'DMC-GH5S': 2018, 'DC-GH5M2': 2021, 'DMC-GH5': 2017, 'DMC-GH4': 2014, 'DMC-GH2': 2010, 'DMC-GH1': 2009,
        'DC-G9 II': 2023, 'DC-G9': 2018, 'DC-G99': 2019, 'DC-G95': 2019, 'DC-G91': 2019,
        'DC-G85': 2016, 'DC-G80': 2016, 'DC-G7': 2015, 'DC-G6': 2013,
        'DC-GX9': 2018, 'DC-GX85': 2016, 'DC-GX80': 2016, 'DMC-GX7': 2013,
        // Olympus / OM System missing
        'OM-1 Mark II': 2024, 'OM-1': 2022, 'OM-5': 2022, 'OM-3': 2025,
        'E-M1X': 2019, 'E-M1MarkIII': 2020, 'E-M1MarkII': 2016, 'E-M1': 2013,
        'E-M5MarkIII': 2019, 'E-M5MarkII': 2015, 'E-M5': 2012,
        'E-M10MarkIV': 2020, 'E-M10MarkIII': 2017, 'E-M10MarkII': 2015, 'E-M10': 2014,
        'PEN-F': 2016, 'E-PL10': 2019, 'E-PL9': 2018, 'E-PL8': 2016, 'E-PL7': 2014,
        // Pentax
        'PENTAX K-1 Mark II': 2018, 'PENTAX K-1': 2016,
        'PENTAX K-3 Mark III Monochrome': 2023, 'PENTAX K-3 Mark III': 2021, 'PENTAX K-3 II': 2015, 'PENTAX K-3': 2013,
        'PENTAX K-70': 2016, 'PENTAX K-50': 2013, 'PENTAX K-5 IIs': 2012, 'PENTAX K-5 II': 2012, 'PENTAX K-5': 2010,
        'PENTAX 645Z': 2014, 'PENTAX 645D': 2010,
        'RICOH GR IIIx': 2021, 'RICOH GR III': 2018, 'RICOH GR II': 2015,
        // Leica
        'LEICA M11-P': 2023, 'LEICA M11 Monochrom': 2023, 'LEICA M11': 2022, 'LEICA M10': 2017, 'LEICA M9': 2009,
        'LEICA M-P': 2014, 'LEICA M (Typ 240)': 2013,
        'LEICA SL3-S': 2024, 'LEICA SL3': 2024, 'LEICA SL2-S': 2020, 'LEICA SL2': 2019, 'LEICA SL': 2015,
        'LEICA Q3 43': 2024, 'LEICA Q3': 2023, 'LEICA Q2': 2019, 'LEICA Q': 2015,
        'LEICA D-Lux 8': 2024,
        // Hasselblad / Phase One / Sigma medium format
        'X2D 100C': 2022, 'X1D II 50C': 2019, 'X1D-50c': 2016, 'H6D-100c': 2016, 'H6D-50c': 2016, 'CFV 100C': 2023,
        'IQ4 150MP': 2018, 'IQ3 100MP': 2016, 'IQ1 100MP': 2015, 'IQ3 80MP': 2017, 'IQ250': 2014,
        'SIGMA fp L': 2021, 'SIGMA fp': 2019,
        // iPhones missing
        'iPhone 16 Pro Max': 2024, 'iPhone 16 Pro': 2024, 'iPhone 16 Plus': 2024,
        'iPhone 15 Pro Max': 2023, 'iPhone 15 Pro': 2023, 'iPhone 15 Plus': 2023,
        'iPhone 14 Pro Max': 2022, 'iPhone 14 Pro': 2022, 'iPhone 14 Plus': 2022,
        'iPhone 13 Pro Max': 2021, 'iPhone 13 Pro': 2021, 'iPhone 13 mini': 2021,
        'iPhone 12 Pro Max': 2020, 'iPhone 12 Pro': 2020, 'iPhone 12 mini': 2020,
        'iPhone 11 Pro Max': 2019, 'iPhone 11 Pro': 2019,
        'iPhone XS Max': 2018, 'iPhone XR': 2018,
        // Pixel missing
        'Pixel 9 Pro XL': 2024, 'Pixel 9 Pro': 2024,
        'Pixel 8 Pro': 2023, 'Pixel 8a': 2024,
        'Pixel 7 Pro': 2022, 'Pixel 7a': 2023,
        'Pixel 6 Pro': 2021, 'Pixel 6a': 2022,
        'Pixel 4': 2019, 'Pixel 3': 2018,
        // Samsung Galaxy S
        'SM-S928': 2024, 'SM-S918': 2023, 'SM-S908': 2022, 'SM-S901': 2022,
        // OnePlus / Xiaomi / Vivo
        'OnePlus 12': 2024, 'OnePlus 11': 2023, 'OnePlus 10 Pro': 2022,
        'X90 Pro': 2022, 'Mi 14 Ultra': 2024, 'Mi 13 Ultra': 2023,
        // Canon EOS DSLR Rebel/older missing
        'EOS 200D': 2017, 'EOS 100D': 2013, 'EOS 2000D': 2018, 'EOS 1500D': 2018, 'EOS 1300D': 2016, 'EOS 1200D': 2014,
        'EOS 760D': 2015, 'EOS 750D': 2015, 'EOS 650D': 2012,
        'EOS M6 Mark II': 2019, 'EOS M50 Mark II': 2020, 'EOS M50': 2018, 'EOS M6': 2017, 'EOS M5': 2016,
        // Canon Powershot missing
        'PowerShot G1 X Mark II': 2014, 'PowerShot G1 X': 2012,
        'PowerShot G7 X': 2014, 'PowerShot G9 X Mark II': 2017, 'PowerShot G9 X': 2015,
        'PowerShot G5 X': 2015, 'PowerShot G3 X': 2015,
        'PowerShot S95': 2010, 'PowerShot S100': 2011, 'PowerShot S110': 2012, 'PowerShot S120': 2013,
        // Coolpix missing
        'COOLPIX P7000': 2010, 'COOLPIX 8800': 2004, 'COOLPIX 5400': 2003,
        // DJI drones missing
        'FC8284': 2023, 'FC2204': 2018,
        // Added 2026-06-13 (3-month FPC scan), release years for the new MP entries.
        'EOS REBEL T5i': 2013, 'EOS REBEL T4i': 2012, 'EOS REBEL T5': 2014, 'EOS REBEL T3': 2011, 'EOS REBEL SL1': 2013,
        'EOS Rebel T7i': 2017, 'EOS Kiss X4': 2010, 'EOS DIGITAL REBEL XS': 2008, 'EOS-1D Mark III': 2007,
        'ZV-E10M2': 2024, 'NEX-F3': 2012, 'SLT-A55V': 2010, 'DSC-R1': 2005,
        'DMC-GF2': 2010, 'DMC-G1': 2008, 'DMC-G80': 2016, 'DC-FZ10002': 2019,
        'E-P1': 2009, 'XF10': 2018, 'HERO9 Black': 2020, 'NIKON ZR': 2025,
        // Medium-format digital backs.
        'P45+': 2007, 'P65+': 2008, 'H 25': 2004, 'Leaf Aptus-II 12': 2010,
        'Hasselblad H4D-40': 2010, 'Hasselblad H5D-50c MS': 2014, 'CFMS': 2006, 'Sinar 54H': 2002,
        // Added 2026-11-05 with the megapixel entries of the same day. The
        // RX100M7A is the RX100 VII sold in another kit; 2019 is the VII's year.
        'EOS R5m2': 2024, 'EOS REBEL T3i': 2011, 'EOS REBEL T2i': 2010,
        'NIKON D2Xs': 2006, 'NEX-3': 2010, 'DSLR-A350': 2008, 'E-510': 2007,
        'X-M5': 2024, 'GR IV': 2025, 'HASSELBLAD Stellar': 2013, 'LEICA D-Lux 4': 2008,
        'DSC-RX100M7A': 2019, 'DSC-HX90V': 2015, 'DSC-HX400V': 2014,
        'DMC-FZ1000': 2014, 'DMC-FZ200': 2012, 'DMC-FZ28': 2008, 'DMC-TZ5': 2008, 'DC-G100': 2020,
        'PowerShot SX700 HS': 2014, 'DIGITAL IXUS 860 IS': 2007,
        'Galaxy S23 Ultra': 2023, 'Galaxy S24 Ultra': 2024, 'Galaxy A14': 2023, 'SM-A215': 2020,
        'vivo X200 Pro': 2024, 'OPPO Find X7 Ultra': 2024, 'OnePlus 13': 2024, 'realme C65 5G': 2024, 'motorola one hyper': 2019,
        'L2D-20c': 2021, 'FC4382': 2023, 'FC8282': 2023, 'FC3582': 2022, 'FC3682': 2022, 'FC7303': 2020
    };

    // DJI camera modules by their EXIF Model code: [ width mm, height mm, label ].
    // Checked 2026-11-05 against the English Wikipedia redirect from each code
    // (FC7303 → DJI Mini#Mini 2, L2D-20c → DJI Mavic#DJI Mavic 3, FC4170 and
    // FC4382 → the Mavic 3 series, …), DJI's spec sheets, and the focal length
    // the files record (FC4382 at 19.35 mm is the 70 mm-equivalent tele on a
    // 1/1.3" sensor; FC4170 at 29.9 mm is the 162 mm one on a 1/2" sensor).
    var DRONE_SENSOR = {
        'L2D-20c': [ 17.3, 13, '4/3 (DJI Mavic 3 Hasselblad)' ],
        'FC6520': [ 17.3, 13, '4/3 (DJI Zenmuse X5S)' ],
        'L1D-20c': [ 13.2, 8.8, '1" (DJI Mavic 2 Pro Hasselblad)' ],
        'FC6310': [ 13.2, 8.8, '1" (DJI Phantom 4 Pro)' ],
        'FC3411': [ 13.2, 8.8, '1" (DJI Air 2S)' ],
        'FC4382': [ 9.6, 7.2, '1/1.3" (DJI Mavic 3 Pro 70 mm)' ],
        'FC8282': [ 9.6, 7.2, '1/1.3" (DJI Air 3 wide)' ],
        'FC8284': [ 9.6, 7.2, '1/1.3" (DJI Air 3 70 mm)' ],
        'FC8482': [ 9.6, 7.2, '1/1.3" (DJI Mini 4 Pro)' ],
        'FC3582': [ 9.6, 7.2, '1/1.3" (DJI Mini 3 Pro)' ],
        'FC3682': [ 9.6, 7.2, '1/1.3" (DJI Mini 3)' ],
        'FC3170': [ 6.4, 4.8, '1/2" (DJI Mavic Air 2)' ],
        'FC4170': [ 6.4, 4.8, '1/2" (DJI Mavic 3 tele)' ],
        'FC2103': [ 6.17, 4.55, '1/2.3" (DJI Mavic Air)' ],
        'FC2204': [ 6.17, 4.55, '1/2.3" (DJI Mavic 2 Zoom)' ],
        'FC220': [ 6.17, 4.55, '1/2.3" (DJI Mavic Pro)' ],
        'FC7203': [ 6.17, 4.55, '1/2.3" (DJI Mavic Mini)' ],
        'FC7303': [ 6.17, 4.55, '1/2.3" (DJI Mini 2)' ],
        'FC330': [ 6.17, 4.55, '1/2.3" (DJI Phantom 4)' ],
        'FC300X': [ 6.17, 4.55, '1/2.3" (DJI Phantom 3 Professional)' ],
        'FC1102': [ 6.17, 4.55, '1/2.3" (DJI Spark)' ]
    };
    var _droneSensorKeys = null;

    // Sensor of a camera: crop factor, size in mm and a label. The make is
    // optional but lets brand-only rules (Fujifilm, Nikon, Ricoh, DJI) apply
    // when the model alone does not name the brand ("D780", "GR IV", "FC3582").
    // Order matters: the specific models first, then brand defaults, then the
    // generic fallback by kind.
    function sensorSpecs( cameraType, model, make ) {
        if ( !cameraType ) return null;
        var s = ( model || '' ).toLowerCase();
        var full = ( ( make || '' ) + ' ' + ( model || '' ) ).toLowerCase();
        var kind = cameraType.kind;
        var crop, wMm, hMm, label, approx = false;
        function set( c, w, h, l, a ) { crop = c; wMm = w; hMm = h; label = l; approx = !!a; }
        var droneKey = null;
        if ( kind === 'drone' ) {
            if ( !_droneSensorKeys ) _droneSensorKeys = _sortedKeysByLen( DRONE_SENSOR );
            droneKey = _matchCameraKey( make, model, _droneSensorKeys );
        }
        var nikon = /\bnikon\b/.test( full ), fuji = /\bfuji/.test( full );

        if ( droneKey ) {
            var ds = DRONE_SENSOR[ droneKey ];
            set( Math.round( 43.27 / Math.sqrt( ds[ 0 ] * ds[ 0 ] + ds[ 1 ] * ds[ 1 ] ) * 10 ) / 10, ds[ 0 ], ds[ 1 ], ds[ 2 ] );

        // ── Canon EOS: full frame, APS-H (1D before the 1D X), APS-C ──
        } else if ( /eos[ -]?(?:5d|6d|1d ?x|1ds|r\b|r1\b|r3\b|r5(?:\b|c\b|m\d|\s?mark)|r6(?:\b|m\d|\s?mark)|r8\b|rp\b)/.test( s ) ) {
            set( 1.0, 36, 24, 'Full Frame (Canon)' );
        } else if ( /eos[ -]?1d\b/.test( s ) ) {
            set( 1.3, 28.1, 18.7, 'APS-H (Canon EOS-1D)' );
        } else if ( /eos m\d*(?:m\d)?\b|eos r ?(?:7|10|50|100)\b|eos[ -]?[1-9]d\b|eos[ -]?\d{2,4}d\b|eos d\d{2}\b|\brebel\b|\bkiss\b/.test( s ) ) {
            set( 1.6, 22.3, 14.9, 'APS-C (Canon)' );

        // ── Pentax: every digital K body but the K-1 is APS-C ──
        } else if ( /\bpentax\b.*\bk-?1\b/.test( s ) || /\bk-1\b/.test( s ) ) {
            set( 1.0, 36, 24, 'Full Frame (Pentax K-1)' );
        } else if ( /\bpentax k-?\w+|\bpentax \*ist/.test( s ) ) {
            set( 1.5, 23.5, 15.6, 'APS-C (Pentax)' );
        } else if ( /\bpentax 645/.test( s ) ) {
            set( 0.79, 44, 33, 'Medium Format (Pentax 645)' );

        // ── Sony: full frame (incl. the RX1 compacts), APS-C (incl. the
        // DSLR-A bodies other than the A850/A900), 1" RX, small Cyber-shots ──
        } else if ( /\bslt-a ?(?:99|900)|dslr-a ?(?:900|850)|ilca-99\b|ilca-99 ?m2|ilce-(?:1|9)(?:m\d)?\b|ilce-7\w*|dsc-rx1(?!0)\w*|zv-e1\b/.test( s ) ) {
            set( 1.0, 36, 24, 'Full Frame (Sony)' );
        } else if ( /\bslt-a|ilca-\w+|dslr-a\d+|nex-|ilce-(?:3|5|6)\d{3}\b|a6\d00\b|zv-e10\w*/.test( s ) ) {
            set( 1.5, 23.5, 15.6, 'APS-C (Sony)' );
        } else if ( /dsc-rx10\w*|dsc-rx100\w*|dsc-rx0\w*|\bzv-1\w*/.test( s ) ) {
            set( 2.7, 13.2, 8.8, '1" (Sony RX)' );
        } else if ( /\bdsc-(?:hx|wx|w|h|tx|t|qx|s)\d/.test( s ) ) {
            set( 5.6, 6.17, 4.55, 'compact sensor (~1/2.3")', true );

        // ── Nikon: FX, Z full frame, Z DX, Nikon 1, DX ──
        } else if ( nikon && /(?:^|\s)d(?:850|810a?|800e?|780|750|700|610|600|f|[3-6][sx]?)\b/.test( s ) ) {
            set( 1.0, 36, 24, 'Full Frame (Nikon FX)' );
        } else if ( nikon && /\bz ?(?:9|8|7|6|5|f|r)(?:_\d)?\b/.test( s ) ) {
            set( 1.0, 36, 24, 'Full Frame (Nikon Z)' );
        } else if ( nikon && /\bz ?(?:50|30|fc)(?:_\d)?\b/.test( s ) ) {
            set( 1.5, 23.5, 15.6, 'APS-C (Nikon Z DX)' );
        } else if ( nikon && /\b1 [jsv]\d/.test( s ) ) {
            set( 2.7, 13.2, 8.8, '1" (Nikon 1)' );
        } else if ( nikon && /(?:^|\s)d\d+\w*/.test( s ) ) {
            set( 1.5, 23.5, 15.6, 'APS-C (Nikon DX)' );
        } else if ( nikon && /coolpix a\b/.test( s ) ) {
            set( 1.5, 23.6, 15.6, 'APS-C (Nikon Coolpix A)' );
        } else if ( nikon && /coolpix (?:p7\d00|p6000|5400)\b/.test( s ) ) {
            set( 4.6, 7.44, 5.58, 'compact sensor (~1/1.7")' );
        } else if ( nikon && /coolpix (?:p\d{3,4}|b\d{3}|s\d{3,4}|l\d{2,3}|a\d{3,4}|w\d{3})\b/.test( s ) ) {
            set( 5.6, 6.17, 4.55, 'compact sensor (~1/2.3")', true );

        // ── Fujifilm: GFX before X ("gfx100s" contains "x100"); the X10/X20/
        // X30/XQ compacts are 2/3", not APS-C ──
        } else if ( /\bgfx/.test( s ) ) {
            set( 0.79, 43.8, 32.9, 'Medium Format (Fujifilm GFX)' );
        } else if ( fuji && /\bx-?(?:10|20|30)\b|\bxq\d|\bxf1\b|\bx-?s1\b/.test( s ) ) {
            set( 3.9, 8.8, 6.6, '2/3" (Fujifilm)' );
        } else if ( fuji && /\bx-?(?:t|h|e|s|m|a)\d+\w*|\bx-?pro\d*|\bx100\w*|\bx70\b|\bxf10\b/.test( s ) ) {
            set( 1.5, 23.5, 15.6, 'APS-C (Fujifilm X)' );

        // ── Medium-format backs and bodies: the 54×40 mm "full-frame 645"
        // sensors (IQ4 150MP, IQ3 100MP, iXH, H6D-100c, P65+), the P45+, then
        // the common 44×33 mm size ──
        } else if ( kind === 'mediumformat' && /\b(?:iq4|iq3 ?100|ixh|150 ?mp|h6d-?(?:100|400)c|p65|iq[1-3]?80)/.test( full ) ) {
            set( 0.64, 53.4, 40, 'Medium Format (54×40 mm)' );
        } else if ( kind === 'mediumformat' && /\bp45/.test( full ) ) {
            set( 0.7, 49.1, 36.8, 'Medium Format (49×37 mm)' );
        } else if ( kind === 'mediumformat' ) {
            set( 0.79, 44, 33, 'Medium Format' );

        } else if ( /e-?(?:3|5|30|330|410|420|450|500|510|520|600|620)\b/.test( s ) ) {
            // Older Olympus 4/3 (same dimensions as M4/3)
            set( 2.0, 17.3, 13, 'Four Thirds (Olympus)' );

        // ── Panasonic: S full frame, 1" compacts, Four Thirds compacts ──
        } else if ( /\bdc-s\d\w*/.test( s ) ) {
            set( 1.0, 36, 24, 'Full Frame (Panasonic S)' );
        } else if ( /(?:dmc|dc)-(?:fz1000\w*|fz2500|fz2000|tz10[01]|tz110|tz20[02]|zs[12]00|lx1[05])\b/.test( s ) ) {
            set( 2.7, 13.2, 8.8, '1" (Panasonic)' );
        } else if ( /(?:dmc|dc)-lx100\w*|\bd-lux ?[78]\b/.test( s ) ) {
            set( 2.2, 17.3, 13, 'Four Thirds (multi-aspect compact)' );
        } else if ( /(?:dmc|dc)-(?:fz|tz|zs|fs|fh|sz|ts|ft|xs)\d/.test( s ) ) {
            set( 5.6, 6.17, 4.55, 'compact sensor (~1/2.3")', true );

        // ── Ricoh GR: APS-C since 2013; the GR DIGITAL line is 1/1.7" ──
        } else if ( /ricoh|pentax/.test( full ) && /\bgr\b/.test( s ) && !/gr digital/.test( s ) ) {
            set( 1.5, 23.5, 15.6, 'APS-C (Ricoh GR)' );

        // ── Canon compacts: 1" G X, 1.5" G1 X, APS-C G1 X Mark III, 1/1.7"
        // G and S, 1/2.3" SX / IXUS / ELPH / A ──
        } else if ( /\bg[579] ?x\b/.test( s ) ) {
            set( 2.7, 13.2, 8.8, '1" (Canon G-series)' );
        } else if ( /\bg1 ?x mark ?iii\b/.test( s ) ) {
            set( 1.6, 22.3, 14.9, 'APS-C (Canon G1 X Mark III)' );
        } else if ( /\bg1 ?x\b/.test( s ) ) {
            set( 1.9, 18.7, 14, '1.5" (Canon G1 X)' );
        } else if ( /powershot (?:g\d+|s\d+)\b/.test( s ) ) {
            set( 4.6, 7.44, 5.58, 'compact sensor (~1/1.7")' );
        } else if ( /powershot (?:sx|a)\d+|\bixus\b|\belph\b|\bixy\b/.test( s ) ) {
            set( 5.6, 6.17, 4.55, 'compact sensor (~1/2.3")', true );

        // ── Hasselblad Stellar: a Sony RX100 under another name ──
        } else if ( kind === 'compact' && /\bstellar\b/.test( full ) ) {
            set( 2.7, 13.2, 8.8, '1" (Hasselblad Stellar)' );

        } else if ( kind === 'mirrorless' && cameraType.aspect === 1.333 ) {
            set( 2.0, 17.3, 13, 'Micro 4/3' );
        } else if ( kind === 'mirrorless' || kind === 'dslr' ) {
            set( 1.0, 36, 24, 'Full Frame' );
        } else if ( kind === 'phone' ) {
            set( 5.5, 6.4, 4.8, 'phone sensor (~1/2.55")', true );
        } else if ( kind === 'compact' ) {
            set( 4.0, 7.6, 5.7, 'compact sensor (~1/1.7")', true );
        } else if ( kind === 'drone' && ( /mavic ?3\b|mavic ?3 ?pro/.test( s ) || /\bfc2403\b/.test( s ) ) ) {
            set( 2.0, 17.3, 13, '4/3 (DJI Mavic 3)' );
        } else if ( kind === 'drone' ) {
            set( 5.5, 6.2, 4.6, '1/2.3" (small drone sensor)', true );
        } else {
            // Aerial/satellite, scanners, line-scan and unknown kinds: no sensor we can show.
            return null;
        }
        var sensorMm2 = wMm * hMm;
        return { crop: crop, sensorMm2: sensorMm2, wMm: wMm, hMm: hMm, label: label, approx: approx };
    }

    // Pixel pitch in micrometres. Derivation:
    //   pixel area (mm²) = sensorMm2 / (MP × 1e6)
    //   pixel side  (mm) = sqrt(pixel area)
    //   pixel side  (μm) = pixel side (mm) × 1000
    //   = sqrt(sensorMm2 / (MP × 1e6)) × 1000
    //   = sqrt(sensorMm2 / MP)                  (algebraic simplification)
    // Previous version multiplied by an extra 1000, produced numbers in the
    // thousands instead of the correct single-digit μm.

    function pixelPitchUm( sensorMm2, megapixels ) {
        if ( !sensorMm2 || !megapixels ) return null;
        return Math.sqrt( sensorMm2 / megapixels );
    }

    // Where diffraction costs detail on a sensor, from its pixel pitch: it
    // starts near f/(2 × pitch µm) and is plain at 100% by f/(4 × pitch µm), so
    // a 4 µm sensor stays crisp to about f/8 and is visibly softer by f/16, a
    // 61 MP full frame (3.8 µm) by f/15, a 24 MP one (6 µm) only past f/22.
    // Null for a guessed sensor (phones, unlisted compacts) or no megapixels;
    // callers then keep fixed thresholds by sensor class.
    function diffractionApertures( sensor, camera ) {
        var mp = camera && camera.mp;
        if ( !sensor || sensor.approx || !mp ) return null;
        var pitch = pixelPitchUm( sensor.sensorMm2, mp );
        if ( !pitch || pitch < 0.5 || pitch > 15 ) return null;
        return { pitch: pitch, onset: 2 * pitch, visible: 4 * pitch };
    }

    // "an APS-C (Canon) sensor", "a Micro 4/3 sensor".
    function aSensor( label ) {
        return ( /^[AEIOU]/.test( label ) ? 'an ' : 'a ' ) + label + ' sensor';
    }

    // A computed f-number, such as a diffraction limit: f/7.5, f/8.8, f/15.
    function fNumTxt( n ) {
        return n < 10 ? String( Math.round( n * 10 ) / 10 ) : String( Math.round( n ) );
    }

    // A lens aperture as the lens is marked: the APEX MaxApertureValue gives
    // 5.66 for an f/5.6 lens and 7.0 for an f/7.1 one, so a value within 3% of a
    // third stop is that stop; anything else (DJI's f/1.7) is kept as read.
    var F_STOPS = [ 0.95, 1, 1.1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.5, 2.8, 3.2, 3.5, 4, 4.5, 5, 5.6, 6.3, 7.1, 8, 9, 10, 11, 13, 14, 16, 18, 20, 22, 25, 29, 32, 36, 40, 45, 51, 57, 64 ];
    function fStopTxt( n ) {
        for ( var i = 0; i < F_STOPS.length; i++ ) {
            if ( Math.abs( Math.log( n / F_STOPS[ i ] ) ) < 0.03 ) return String( F_STOPS[ i ] );
        }
        return fNumTxt( n );
    }

    // The spec a lens name carries: "RF100-500mm F4.5-7.1 L IS USM" is a
    // 100–500 mm zoom opening to f/4.5 at 100 mm and f/7.1 at 500 mm. Returns
    // the focal range, the widest aperture at each end (null when the name has
    // none, as in "10.0 - 18.0 mm"), macro, stabilisation, and a teleconverter
    // named in the string ("+ MC-20", "+1.4x"), whose factor the focal range
    // and apertures already include. Null when the name has no focal length.
    function lensSpecFromName( name ) {
        var s = String( name || '' ).trim();
        if ( !s ) return null;
        var fr = s.match( /(\d{1,4}(?:\.\d)?)\s*[-–~]\s*(\d{1,4}(?:\.\d)?)\s*mm/i );
        var fp = !fr && s.match( /(?:^|[^\d.])(\d{1,4}(?:\.\d)?)\s*mm/i );
        if ( !fr && !fp ) return null;
        var lo = parseFloat( fr ? fr[ 1 ] : fp[ 1 ] ), hi = fr ? parseFloat( fr[ 2 ] ) : lo;
        if ( !( lo >= 1 && hi >= lo && hi <= 2000 ) ) return null;
        // Aperture markers only: "f/2.8", an F after a space, a bracket or "mm"
        // ("XF18-55mmF2.8-4"), then "1:2.8". Never an F glued to a mount prefix
        // ("EF24-70" is not f/24), and "1:" last so a "1:1 macro" is not f/1.
        var AP = '(\\d{1,2}(?:\\.\\d{1,2})?)(?:\\s*[-–]\\s*(\\d{1,2}(?:\\.\\d{1,2})?))?';
        var am = s.match( new RegExp( '(?:f\\/|(?:^|[\\s(]|mm)F)\\s*' + AP, 'i' ) ) || s.match( new RegExp( '1:\\s*' + AP ) );
        var wide = am ? parseFloat( am[ 1 ] ) : null;
        var tele = am && am[ 2 ] ? parseFloat( am[ 2 ] ) : wide;
        if ( !( wide >= 0.7 && wide <= 45 && tele >= wide && tele <= 64 ) ) wide = tele = null;
        var tc = 1, tm;
        if ( ( tm = s.match( /\b(?:MC|TC)-?(1\.?4|1\.?7|2\.?0)(?:E|x|TC)?\b/i ) ) ) tc = tm[ 1 ].indexOf( '.' ) >= 0 ? parseFloat( tm[ 1 ] ) : parseInt( tm[ 1 ], 10 ) / 10;
        else if ( ( tm = s.match( /\bSEL(14|20)TC\b/i ) ) ) tc = parseInt( tm[ 1 ], 10 ) / 10;
        else if ( ( tm = s.match( /(?:\+|\bextender\b|\btele-?converter\b)\s*(?:RF|EF|Z)?\s*(1\.4|1\.7|2(?:\.0)?)\s*x/i ) ) ) tc = parseFloat( tm[ 1 ] );
        return {
            focal: [ lo * tc, hi * tc ],
            aperture: wide ? [ Math.round( wide * tc * 10 ) / 10, Math.round( tele * tc * 10 ) / 10 ] : null,
            macro: /\b(?:macro|micro)\b/i.test( s ),
            stabilized: /\b(?:IS|OSS|VR|VC|OS|OIS|O\.I\.S)\b/.test( s ),
            teleconverter: tc > 1 ? tc : null
        };
    }

    // The widest aperture the lens had at the focal length used. EXIF
    // MaxApertureValue records it (APEX: N = √2^Av), for the focal in use and
    // with any teleconverter; without it, the lens name gives it for a prime, a
    // constant-aperture zoom, or a zoom used at either end of its range.
    function maxApertureAt( meta, spec, focalMm ) {
        var av = meta && meta.MaxApertureValue ? parseFloat( exifNumber( meta.MaxApertureValue, 3 ) ) : NaN;
        if ( av > 0 && av < 10 ) return { n: Math.pow( Math.SQRT2, av ), from: 'exif' };
        if ( !spec || !spec.aperture ) return null;
        var a = spec.aperture, f = spec.focal;
        if ( a[ 0 ] === a[ 1 ] ) return { n: a[ 0 ], from: 'lens' };
        if ( focalMm > 0 && focalMm <= f[ 0 ] * 1.05 ) return { n: a[ 0 ], from: 'lens' };
        if ( focalMm > 0 && focalMm >= f[ 1 ] * 0.95 ) return { n: a[ 1 ], from: 'lens' };
        return null;
    }

    // How the exposure sat against the lens: wide open, or how many stops down
    // from wide open. Lenses are softest wide open (corners above all) and
    // sharpest one to three stops down, so this is what explains a soft frame.
    // Null without an f-number; maxAp null when the lens maximum is unknown or
    // the f-number is wider than it (an adapted or speed-boosted lens).
    function apertureContext( meta, lensName ) {
        var fnum = meta && ( meta.FNumber || meta.ApertureValue ) ? parseFloat( exifNumber( meta.FNumber || meta.ApertureValue, 2 ) ) : NaN;
        if ( !( fnum > 0 ) ) return null;
        var spec = lensSpecFromName( lensName );
        var max = maxApertureAt( meta, spec, parseFloat( exifNumber( meta.FocalLength || '', 1 ) ) );
        if ( !max || fnum < max.n * 0.94 ) return { fnum: fnum, spec: spec, maxAp: null, stops: null, wideOpen: null };
        var stops = 2 * Math.log( fnum / max.n ) / Math.LN2;
        return { fnum: fnum, spec: spec, maxAp: max.n, from: max.from, stops: stops, wideOpen: stops < 0.17 };
    }

    // Stops as photographers count them, in thirds: "⅔ stop", "1⅓ stops", "2 stops".
    function stopsTxt( stops ) {
        var t = Math.round( stops * 3 ), whole = Math.floor( t / 3 ), third = t % 3;
        var frac = third === 1 ? '⅓' : third === 2 ? '⅔' : '';
        return ( whole ? whole : '' ) + frac + ( t <= 3 ? ' stop' : ' stops' );
    }

    // "100–500 mm, f/4.5–7.1" from a lensSpecFromName result.
    function lensFocalTxt( ls ) {
        var r = function ( n ) { return String( Math.round( n * 10 ) / 10 ); };
        var f = ls.focal[ 0 ] === ls.focal[ 1 ] ? r( ls.focal[ 0 ] ) + ' mm' : r( ls.focal[ 0 ] ) + '–' + r( ls.focal[ 1 ] ) + ' mm';
        var a = ls.aperture ? ( ls.aperture[ 0 ] === ls.aperture[ 1 ] ? ', f/' + ls.aperture[ 0 ] : ', f/' + ls.aperture[ 0 ] + '–' + ls.aperture[ 1 ] ) : '';
        return f + a;
    }

    // The pixel-binned outputs of a quad-Bayer sensor: a 48 MP phone or drone
    // camera saves 12 MP by default (2×2 binning), a 200 MP one 12.5 MP or
    // 50 MP, and 48 MP iPhones 24 MP. A file at one of these sizes is the camera
    // working as designed, not a crop or a downsized export.
    function binnedOutputsMp( camera, cameraType, make ) {
        if ( !camera || !cameraType || !( cameraType.kind === 'phone' || cameraType.kind === 'drone' ) || camera.mp < 40 ) return [];
        var out = [ camera.mp / 4 ];
        if ( camera.mp >= 160 ) out.push( camera.mp / 16 );
        if ( /apple/i.test( make || '' ) ) out.push( camera.mp / 2 );
        return out;
    }

    // Depth of field & hyperfocal distance using the standard circle of confusion
    // approach. CoC = 0.03mm for FF, scaled by crop factor for smaller sensors.
    // All distances in meters.

    function depthOfFieldStats( focalMm, fnum, cropFactor, subjectM ) {
        if ( !focalMm || !fnum || !cropFactor ) return null;
        var coc = 0.03 / cropFactor; // mm
        var hyperfocalMm = ( focalMm * focalMm ) / ( fnum * coc );
        var hyperfocalM = hyperfocalMm / 1000;
        if ( !subjectM ) {
            return { hyperfocalM: hyperfocalM, near: null, far: null, dof: null };
        }
        var f = focalMm / 1000;
        var H = hyperfocalM;
        var s = subjectM;
        var near = ( H * s ) / ( H + ( s - f ) );
        var far;
        if ( s >= H ) far = Infinity;
        else far = ( H * s ) / ( H - ( s - f ) );
        var dof = far === Infinity ? Infinity : far - near;
        return { hyperfocalM: hyperfocalM, near: near, far: far, dof: dof };
    }

    function dofLabel( dof ) {
        if ( dof === null || dof === undefined ) return null;
        if ( dof === Infinity ) return 'near-infinite DoF';
        if ( dof < 0.05 ) return 'extremely shallow DoF';
        if ( dof < 0.3 ) return 'shallow DoF';
        if ( dof < 2 ) return 'moderate DoF';
        if ( dof < 20 ) return 'deep DoF';
        return 'very deep DoF';
    }

    function extractWikitextLocation( wt ) {
        if ( !wt ) return null;
        var tplRe = /\{\{\s*([^|{}\n]+)\|([^{}]*)\}\}/gi, m;
        while ( ( m = tplRe.exec( wt ) ) ) {
            var name = m[ 1 ].trim().replace( /_/g, ' ' ).replace( /\s+/g, ' ' ).toLowerCase();
            if ( !/^(?:location(?: dec)?|object location(?: dec)?|camera location|coord|coordinates?|coor(?: dms| dec)?)$/.test( name ) ) continue;
            var args = m[ 2 ].split( '|' ).map( function ( p ) { return p.trim(); } );
            var named = {};
            args.forEach( function ( p ) {
                var eq = p.indexOf( '=' );
                if ( eq > 0 ) named[ p.slice( 0, eq ).trim().toLowerCase() ] = p.slice( eq + 1 ).trim();
            } );
            var latArg = named.lat || named.latitude;
            var lonArg = named.lon || named.long || named.longitude;
            if ( latArg && lonArg && /^-?\d+(?:\.\d+)?$/.test( latArg ) && /^-?\d+(?:\.\d+)?$/.test( lonArg ) ) {
                return { lat: parseFloat( latArg ), lon: parseFloat( lonArg ) };
            }
            var positional = args.filter( function ( p ) { return p.indexOf( '=' ) < 0; } );
            // Decimal form: {{Location dec|49.193|2.485|...}},
            // {{Object_location_dec|...}}, {{Coord|49.193|2.485|...}}.
            if ( positional.length >= 2 && /^-?\d+(?:\.\d+)?$/.test( positional[ 0 ] ) && /^-?\d+(?:\.\d+)?$/.test( positional[ 1 ] ) ) {
                return { lat: parseFloat( positional[ 0 ] ), lon: parseFloat( positional[ 1 ] ) };
            }
            // DMS form: {{Location|49|11|34|N|2|29|6|E|...}}
            if ( positional.length >= 8 &&
                /^\d+(?:\.\d+)?$/.test( positional[ 0 ] ) && /^\d+(?:\.\d+)?$/.test( positional[ 1 ] ) &&
                /^\d+(?:\.\d+)?$/.test( positional[ 2 ] ) && /^[NS]$/i.test( positional[ 3 ] ) &&
                /^\d+(?:\.\d+)?$/.test( positional[ 4 ] ) && /^\d+(?:\.\d+)?$/.test( positional[ 5 ] ) &&
                /^\d+(?:\.\d+)?$/.test( positional[ 6 ] ) && /^[EW]$/i.test( positional[ 7 ] ) ) {
                var lat = parseFloat( positional[ 0 ] ) + parseFloat( positional[ 1 ] ) / 60 + parseFloat( positional[ 2 ] ) / 3600;
                if ( positional[ 3 ].toUpperCase() === 'S' ) lat = -lat;
                var lon = parseFloat( positional[ 4 ] ) + parseFloat( positional[ 5 ] ) / 60 + parseFloat( positional[ 6 ] ) / 3600;
                if ( positional[ 7 ].toUpperCase() === 'W' ) lon = -lon;
                return { lat: lat, lon: lon };
            }
        }
        return null;
    }

    // Reverse-geocode lat/lon → human-readable place via Wikipedia geosearch.
    // Uses mw.ForeignApi to en.wikipedia.org (allowed by Wikimedia CSP, unlike
    // external services like Nominatim which are blocked by connect-src).
    // Returns the closest Wikipedia article title, which for FPC photos is
    // usually the place / landmark / village identifying the location.
    var geocodeCache = {};


    function reverseGeocode( gps ) {
        if ( !gps || typeof gps.lat !== 'number' || typeof gps.lon !== 'number' ) return Promise.resolve( null );
        var key = gps.lat.toFixed( 3 ) + ',' + gps.lon.toFixed( 3 );
        if ( geocodeCache[ key ] ) return geocodeCache[ key ];
        if ( typeof mw === 'undefined' || !mw.ForeignApi ) {
            geocodeCache[ key ] = Promise.resolve( null );
            return geocodeCache[ key ];
        }
        var wpApi = new mw.ForeignApi( 'https://en.wikipedia.org/w/api.php' );
        geocodeCache[ key ] = wpApi.get( {
            action: 'query',
            list: 'geosearch',
            gscoord: gps.lat + '|' + gps.lon,
            gsradius: 10000,
            gslimit: 5,
            format: 'json'
        } ).then( function ( res ) {
            var results = ( res && res.query && res.query.geosearch ) || [];
            if ( !results.length ) return null;
            var r = results[ 0 ];
            var distSuffix = ( typeof r.dist === 'number' && r.dist > 1000 )
                ? ' (' + ( r.dist / 1000 ).toFixed( 1 ) + ' km away)'
                : '';
            // Enrich with country via Wikidata (P17). If unavailable, fall
            // back to bare article title.
            return fetchArticleCountry( r.title ).then( function ( country ) {
                if ( country && country !== r.title ) {
                    return r.title + ', ' + country + distSuffix;
                }
                return r.title + distSuffix;
            } ).catch( function () { return r.title + distSuffix; } );
        } ).catch( function () { return null; } );
        return geocodeCache[ key ];
    }

    // Given an English Wikipedia article title, return its country name via
    // Wikidata P17 (country property). Cached by article title.
    var countryByArticleCache = {};
    var countryLabelByQidCache = {};
    // ─── Freedom-of-Panorama country risk table ───────────────────────────
    // Source: Commons:Freedom of Panorama (snapshot 2026). Restrictive entries
    // disallow commercial reuse of 3D works (architecture, sculptures) in
    // public spaces, which makes Commons-hosting questionable for FP
    // candidates centred on such works. Permissive countries are not listed
    // (no flag). Some entries (Italy, France) have nuances, copy ALL the
    // hedge into the user-visible note so the flag is read as "verify", not
    // "violation".
    var FOP_RESTRICTIVE = {
        'Italy':       'No FoP. Architecture and public sculpture are protected; Commons hosting needs the architect\'s or sculptor\'s permission until the work enters PD (life + 70 y).',
        'France':      'No FoP for commercial reuse since 2016. Buildings and sculptures by living architects or those who died after 1955 may need permission; Commons hosts only "de minimis" or PD works.',
        // Belgium and Cyprus were listed here in error and have been REMOVED:
        // both grant full freedom of panorama, commercial use included
        // (Belgium since July 2016). Verified against Commons:Copyright rules
        // by territory, whose infobox reads "Freedom of panorama = Yes" for
        // each. Listing a permissive country here produces a copyright warning
        // on a perfectly hostable nomination.
        'Greece':      'No FoP. Buildings and sculptures need rightsholder permission until PD.',
        'Ukraine':     'No FoP. Buildings and public works need permission.',
        'United Arab Emirates': 'No FoP. Architecture and public art need permission.',
        'Saudi Arabia':'No FoP. Architecture and public art need permission.',
        'Kuwait':      'No FoP. Architecture and public art need permission.',
        'Iran':        'No FoP. Architecture and public art need permission.',
        'Vietnam':     'FoP limited to non-commercial uses only.',
        // Iceland: the old note said "sculptures OK", which is falsely
        // permissive. Article 16 puts buildings AND works of art under the same
        // rule, photography is allowed, but anything exploited for marketing
        // owes remuneration, so Commons treats the country as no-FoP for both.
        'Iceland':     'No FoP for commercial reuse. Buildings and public artworks are treated alike: photographs are fine until the work is the main subject of a commercial use. Overview shots where no single work dominates are usually acceptable.',
        'Slovenia':    'FoP limited; commercial reuse may need permission.',
        'Bulgaria':    'No FoP for commercial reuse.',
        'Estonia':     'FoP limited; commercial reuse may need permission.',
        'Latvia':      'FoP limited; commercial reuse may need permission.',
        'Lithuania':   'No FoP for sculptures and 3D works.'
    };

    // Heuristic detection of "image likely shows architecture or 3D art" from
    // categories. Returns one of: 'architecture', 'sculpture', or null.



    function detectFopSubject( cats ) {
        if ( !cats || !cats.length ) return null;
        var joined = cats.join( ' · ' ).toLowerCase();
        if ( /\b(sculptures?|statues?|monuments?|fountains?|memorials?|public art|street art|murals?|graffiti)\b/.test( joined ) ) return 'sculpture';
        if ( /\b(buildings?|architecture|church(?:es)?|cathedral|basilica|mosque|synagogue|temple|skyscrapers?|castles?|chateaux|palac(?:e|es)|towers?|bridges?|stadiums?|villas?|houses?|interior(?:s)?)\b/.test( joined ) ) return 'architecture';
        return null;
    }

    // Heuristic country extraction from the file\'s categories and wikitext.
    // Returns the country string (e.g. "Italy") or null.

    function detectCountry( cats, wt ) {
        // 1. {Location|lat|lon|country=IT} or |country= in description.
        var ccMatch = ( wt || '' ).match( /\|\s*country\s*=\s*([A-Za-z][A-Za-z\s-]+)/ );
        if ( ccMatch ) {
            var raw = ccMatch[ 1 ].trim();
            // Two-letter ISO code → expand the most common ones.
            var iso = { IT: 'Italy', FR: 'France', BE: 'Belgium', GR: 'Greece', UA: 'Ukraine',
                AE: 'United Arab Emirates', SA: 'Saudi Arabia', KW: 'Kuwait', IR: 'Iran',
                VN: 'Vietnam', CY: 'Cyprus', IS: 'Iceland', SI: 'Slovenia', BG: 'Bulgaria',
                EE: 'Estonia', LV: 'Latvia', LT: 'Lithuania' };
            if ( iso[ raw.toUpperCase() ] ) return iso[ raw.toUpperCase() ];
            return raw;
        }
        // 2. Categories ending in "in Italy", "in France", etc.
        if ( cats && cats.length ) {
            for ( var i = 0; i < cats.length; i++ ) {
                var m = cats[ i ].match( /\sin\s+([A-Z][A-Za-z\s\-]+)$/ );
                if ( m && FOP_RESTRICTIVE[ m[ 1 ].trim() ] ) return m[ 1 ].trim();
            }
            // Fallback: any category with the bare country name.
            for ( var j = 0; j < cats.length; j++ ) {
                for ( var country in FOP_RESTRICTIVE ) {
                    if ( cats[ j ].indexOf( country ) >= 0 ) return country;
                }
            }
        }
        return null;
    }


    function detectFopRisk( cats, wt, meta ) {
        var subject = detectFopSubject( cats );
        if ( !subject ) return null;
        var country = detectCountry( cats, wt );
        if ( !country || !FOP_RESTRICTIVE[ country ] ) return null;

        // ─── EXEMPTIONS ───────────────────────────────────────────────────
        // 1. Author / work already PD by template. If the file declares any
        //    of {PD-old}, {PD-art}, {PD-anon-1923}, {PD-Italy} etc., the FoP
        //    issue is moot (no rightsholder to clear).
        if ( /\{\{\s*PD-(?:old|old-\d+|anon|art|US|Italy|Russia|because)/i.test( wt ) ) return null;
        // 2. Explicit FoP-by-jurisdiction or de-minimis disclosure.
        if ( /\{\{\s*(?:FoP|FOP|De[- ]?minimis|Incidental[- ]?inclusion|Not[- ]?FoP-applicable)/i.test( wt ) ) return null;
        // 3. Image clearly old enough that the architect / sculptor is almost
        //    certainly PD by age. Capture year < 1955 → most authors who died
        //    in/before 1955 are already past life+70. Doesn't catch every
        //    case, but eliminates obvious false alarms on historical archives.
        var year = null;
        if ( meta && meta.DateTimeOriginal ) {
            var dt = parseExifDate( meta.DateTimeOriginal );
            if ( dt ) year = dt.getFullYear();
        }
        if ( !year ) {
            var wmYear = ( wt || '' ).match( /\|\s*date\s*=\s*(?:\{\{[^}]*\|)?\s*(\d{4})/ );
            if ( wmYear ) year = parseInt( wmYear[ 1 ], 10 );
        }
        if ( year && year < 1955 ) return null;
        // 4. Indoor museum photographs of paintings / 2D art. Covered by the
        //    artwork's own copyright (or PD-art when applicable), not by FoP.
        //    Skip when categories indicate a 2D museum context.
        var joined = ( cats || [] ).join( ' · ' ).toLowerCase();
        if ( /\b(paintings?|drawings?|engravings?|illustrations?|prints?|posters?|manuscripts?)\b/.test( joined ) &&
                !/\b(buildings?|sculptures?|statues?|fountains?|monuments?)\b/.test( joined ) ) return null;

        return {
            name: 'Possible Freedom-of-Panorama issue',
            pass: true, // info-level, legal nuance, not a verdict.
            note: 'Image appears to depict ' + ( subject === 'architecture' ? 'architecture' : 'a sculpture or 3D public artwork' ) +
                ' in ' + country + '. ' + FOP_RESTRICTIVE[ country ] + ' ' +
                'This is a categorical heuristic, not a copyright determination. The flag is suppressed when the file declares a PD template, an FoP exception, or a pre-1955 date, and when the subject is clearly a 2D museum work. ' +
                'Please verify against [[Commons:Freedom of Panorama]] for the specific country and work before treating this as an issue.'
        };
    }


    function fetchArticleCountry( articleTitle ) {
        if ( !articleTitle ) return Promise.resolve( null );
        if ( countryByArticleCache[ articleTitle ] ) return countryByArticleCache[ articleTitle ];
        if ( typeof mw === 'undefined' || !mw.ForeignApi ) {
            return Promise.resolve( null );
        }
        var wpApi = new mw.ForeignApi( 'https://en.wikipedia.org/w/api.php' );
        countryByArticleCache[ articleTitle ] = wpApi.get( {
            action: 'query', titles: articleTitle,
            prop: 'pageprops', ppprop: 'wikibase_item',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var qid = p.pageprops && p.pageprops.wikibase_item;
            if ( !qid ) return null;
            return fetchCountryQidForEntity( qid ).then( function ( countryQid ) {
                if ( !countryQid ) return null;
                return fetchEntityLabel( countryQid );
            } );
        } ).catch( function () { return null; } );
        return countryByArticleCache[ articleTitle ];
    }


    function fetchCountryQidForEntity( qid ) {
        var wdApi = new mw.ForeignApi( 'https://www.wikidata.org/w/api.php' );
        return wdApi.get( {
            action: 'wbgetentities', ids: qid,
            props: 'claims', format: 'json'
        } ).then( function ( res ) {
            var ent = res.entities && res.entities[ qid ];
            if ( !ent || !ent.claims || !ent.claims.P17 || !ent.claims.P17.length ) return null;
            var snak = ent.claims.P17[ 0 ].mainsnak;
            if ( !snak || !snak.datavalue || !snak.datavalue.value ) return null;
            return snak.datavalue.value.id || null;
        } ).catch( function () { return null; } );
    }


    function fetchEntityLabel( qid ) {
        if ( countryLabelByQidCache[ qid ] ) return countryLabelByQidCache[ qid ];
        var wdApi = new mw.ForeignApi( 'https://www.wikidata.org/w/api.php' );
        countryLabelByQidCache[ qid ] = wdApi.get( {
            action: 'wbgetentities', ids: qid,
            props: 'labels', languages: 'en',
            format: 'json'
        } ).then( function ( res ) {
            var ent = res.entities && res.entities[ qid ];
            return ent && ent.labels && ent.labels.en ? ent.labels.en.value : null;
        } ).catch( function () { return null; } );
        return countryLabelByQidCache[ qid ];
    }

    // Historical weather at the capture location & time via Open-Meteo Archive
    // API (free, no key, data back to 1940). Cached by lat/lon/date (~110m,
    // daily granularity). Picks the hour closest to capture time.
    // Historical day/hour weather REMOVED, Open-Meteo blocked by Wikimedia
    // CSP and no Wikimedia-hosted weather endpoint exists.
    //
    // We can however show CLIMATE NORMALS (typical monthly averages), many
    // Wikipedia articles about places carry a {{Weather box}} template with
    // monthly high/low/mean temperatures. Fetching the article via Wikipedia
    // API is CSP-allowed. Not as precise as actual-day weather, but useful as
    // "this location in this month is typically X°C" context.
    var climateCache = {};


    function fetchClimateNormals( articleTitle, month ) {
        if ( !articleTitle || !month ) return Promise.resolve( null );
        var key = articleTitle + ':' + month;
        if ( climateCache[ key ] ) return climateCache[ key ];
        if ( typeof mw === 'undefined' || !mw.ForeignApi ) {
            climateCache[ key ] = Promise.resolve( null );
            return climateCache[ key ];
        }
        var wpApi = new mw.ForeignApi( 'https://en.wikipedia.org/w/api.php' );
        climateCache[ key ] = wpApi.get( {
            action: 'query', titles: articleTitle,
            redirects: 1,
            prop: 'revisions',
            rvprop: 'content', rvslots: 'main',
            formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            if ( !wt ) return null;
            return parseWeatherBox( wt, month );
        } ).catch( function () { return null; } );
        return climateCache[ key ];
    }


    function parseWeatherBox( wt, month ) {
        var names = [ 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec' ];
        var m = names[ month - 1 ];
        if ( !m ) return null;
        // Tolerant regex: month abbreviation followed by high|low|mean and unit (C).
        // Also supports French "Mensuelles" templates? For now English only.
        function findVal( label, unit ) {
            var re = new RegExp( '\\|\\s*' + m + '\\s+' + label + '\\s+' + unit + '\\s*=\\s*(-?\\d+(?:\\.\\d+)?)', 'i' );
            var mm = wt.match( re );
            return mm ? parseFloat( mm[ 1 ] ) : null;
        }
        var highC = findVal( 'high', 'C' );
        var lowC = findVal( 'low', 'C' );
        var meanC = findVal( 'mean', 'C' );
        // Some articles only have °F, convert.
        if ( highC === null ) {
            var highF = findVal( 'high', 'F' );
            if ( highF !== null ) highC = ( highF - 32 ) * 5 / 9;
        }
        if ( lowC === null ) {
            var lowF = findVal( 'low', 'F' );
            if ( lowF !== null ) lowC = ( lowF - 32 ) * 5 / 9;
        }
        if ( meanC === null ) {
            var meanF = findVal( 'mean', 'F' );
            if ( meanF !== null ) meanC = ( meanF - 32 ) * 5 / 9;
        }
        if ( highC === null && lowC === null && meanC === null ) return null;
        return { highC: highC, lowC: lowC, meanC: meanC, monthName: m };
    }

    // Software string is shown as-is (whitespace normalised). OS name is kept
    // in plain text rather than mapped to emoji icons, icon mapping created
    // misleading visual cues for ambiguous Software fields.

    function formatSoftware( s ) {
        if ( !s ) return '';
        return s.replace( /\s+/g, ' ' ).trim();
    }

    // Build a sensor-size visual: a small rectangle drawn at the sensor's
    // actual aspect ratio (3:2, 4:3, etc.), proportional to its area, AND
    // coloured on a red→orange→yellow→green→blue→purple gradient where small
    // sensors are red (compromised) and large ones are blue/purple (premium).
    var MAX_SENSOR_REF_AREA_MM2 = 1500;
    var MAX_SENSOR_BOX_PX = 90;
    // Best-effort mapping from a sensor label to the Wikipedia article that
    // describes that format. For obscure compact / phone / 1/2.x" sensors we
    // fall back to the general "Image sensor format" page which has sections
    // for every size.



    function sensorWikiUrl( sensor ) {
        if ( !sensor || !sensor.label ) return 'https://en.wikipedia.org/wiki/Image_sensor_format';
        var l = sensor.label.toLowerCase();
        if ( l.indexOf( 'full frame' ) >= 0 || l.indexOf( '35mm' ) >= 0 || l.indexOf( '35 mm' ) >= 0 ) {
            // "Full-frame DSLR camera" does NOT exist on en.wikipedia, the sensor
            // description lives on the general image-sensor-format article.
            return 'https://en.wikipedia.org/wiki/Image_sensor_format#Common_image_sensor_formats';
        }
        if ( l.indexOf( 'aps-c' ) >= 0 ) return 'https://en.wikipedia.org/wiki/APS-C';
        if ( l.indexOf( 'medium format' ) >= 0 ) return 'https://en.wikipedia.org/wiki/Medium_format';
        if ( l.indexOf( 'micro 4/3' ) >= 0 ) return 'https://en.wikipedia.org/wiki/Micro_Four_Thirds_system';
        if ( l.indexOf( 'four thirds' ) >= 0 ) return 'https://en.wikipedia.org/wiki/Four_Thirds_system';
        if ( /\b1"|1-inch/.test( l ) ) return 'https://en.wikipedia.org/wiki/Image_sensor_format#1-inch_(13.2_mm_×_8.8_mm)';
        return 'https://en.wikipedia.org/wiki/Image_sensor_format';
    }

    // Best-effort canonical title guesses for the camera, in priority order.
    // We try the cleanest brand-prefixed model first, then fall back to the
    // raw "<Make> <Model>" combo from EXIF, then known model-name re-mappings
    // for series that don't match their Wikipedia titles (e.g. Sony ILCE-7M4
    // is published as "Sony α7 IV"). resolveCameraArticleAsync() probes each
    // candidate against the live Wikipedia API and uses the first that exists.

    function cameraArticleGuesses( make, model ) {
        var m = ( model || '' ).trim();
        var brand = ( make || '' ).trim();
        if ( !m && !brand ) return [];
        var clean = m && brand && m.toLowerCase().indexOf( brand.toLowerCase() ) === 0 ? m : ( brand + ' ' + m ).trim();
        var guesses = [];
        function push( t ) { if ( t && guesses.indexOf( t ) < 0 ) guesses.push( t ); }

        // Per-brand canonical form. EXIF "Make" can be "NIKON CORPORATION",
        // "Canon", "OLYMPUS IMAGING CORP." etc., normalise to the brand
        // Wikipedia uses in its article titles.
        var brandLower = brand.toLowerCase();
        var brandCanon = brand;
        if ( /canon/.test( brandLower ) ) brandCanon = 'Canon';
        else if ( /nikon/.test( brandLower ) ) brandCanon = 'Nikon';
        else if ( /sony/.test( brandLower ) ) brandCanon = 'Sony';
        else if ( /fujifilm|fuji photo/.test( brandLower ) ) brandCanon = 'Fujifilm';
        else if ( /olympus/.test( brandLower ) ) brandCanon = 'Olympus';
        else if ( /panasonic/.test( brandLower ) ) brandCanon = 'Panasonic';
        else if ( /pentax|ricoh imaging/.test( brandLower ) ) brandCanon = 'Pentax';
        else if ( /^ricoh/.test( brandLower ) ) brandCanon = 'Ricoh';
        else if ( /leica/.test( brandLower ) ) brandCanon = 'Leica';
        else if ( /hasselblad/.test( brandLower ) ) brandCanon = 'Hasselblad';
        else if ( /sigma/.test( brandLower ) ) brandCanon = 'Sigma';
        else if ( /apple/.test( brandLower ) ) brandCanon = 'Apple';

        // Canonical "Brand Model" guess (e.g. "Canon EOS R5", "Nikon D850").
        if ( m ) push( ( brandCanon + ' ' + m ).replace( /\s+/g, ' ' ).trim() );
        // Raw EXIF combo.
        if ( clean ) push( clean );

        // Sony ILCE-7M4 → Sony α7 IV.
        var ilce = m.match( /^ilce-(\d)([cm])?(\d?)/i );
        if ( ilce ) {
            var line = ilce[ 1 ];
            var suffix = ilce[ 2 ] ? ilce[ 2 ].toUpperCase() : '';
            var rev = ilce[ 3 ];
            var roman = { '2': ' II', '3': ' III', '4': ' IV', '5': ' V' }[ rev ] || '';
            push( 'Sony α' + line + suffix + roman );
            push( 'Sony Alpha ' + line + suffix + roman );
        }
        // Older Sony Alpha DSLR (DSLR-A900 / SLT-A99 → Sony α900 / α99).
        var sltDslr = m.match( /^(?:dslr|slt|ilca)-?a?\s*(\d{2,4})/i );
        if ( sltDslr ) {
            push( 'Sony α' + sltDslr[ 1 ] );
            push( 'Sony Alpha ' + sltDslr[ 1 ] );
        }
        // Nikon "NIKON D850" sometimes appears in Model, strip the brand prefix
        // so it isn't doubled (push covers dedupe anyway).
        var nikonDoubled = m.match( /^nikon\s+(.+)/i );
        if ( nikonDoubled ) push( 'Nikon ' + nikonDoubled[ 1 ] );

        return guesses;
    }

    var _cameraArticleCache = null;


    function loadCameraArticleCache() {
        if ( _cameraArticleCache !== null ) return _cameraArticleCache;
        try {
            _cameraArticleCache = JSON.parse( localStorage.getItem( 'fpcArchiver.cameraArticles' ) || '{}' );
        } catch ( e ) {
            _cameraArticleCache = {};
        }
        return _cameraArticleCache;
    }

    function saveCameraArticleCache() {
        try { localStorage.setItem( 'fpcArchiver.cameraArticles', JSON.stringify( _cameraArticleCache ) ); } catch ( e ) {}
    }


    function resolveCameraLinkInside( root ) {
        var link = root.querySelector && root.querySelector( '.fpc-exif-cam-link-pending' );
        if ( !link ) return;
        var make = link.getAttribute( 'data-fpc-cam-make' );
        var model = link.getAttribute( 'data-fpc-cam-model' );
        resolveCameraArticleAsync( make, model, function ( title ) {
            if ( !link.isConnected ) return;
            link.classList.remove( 'fpc-exif-cam-link-pending' );
            if ( title ) {
                link.href = 'https://en.wikipedia.org/wiki/' + encodeURIComponent( title.replace( / /g, '_' ) );
                link.title = 'Wikipedia: ' + title;
            } else {
                // No matching article, replace the anchor with plain text
                // so the user can't click through to nowhere.
                var span = document.createElement( 'span' );
                span.innerHTML = link.innerHTML;
                span.title = 'No Wikipedia article found for this camera model';
                link.parentNode.replaceChild( span, link );
            }
        } );
    }


    function resolveCameraArticleAsync( make, model, cb ) {
        var guesses = cameraArticleGuesses( make, model );
        if ( !guesses.length ) { cb( null ); return; }
        var cache = loadCameraArticleCache();
        var cacheKey = guesses.join( '|' );
        if ( cache[ cacheKey ] !== undefined ) { cb( cache[ cacheKey ] || null ); return; }
        // Query en.wikipedia in a single batch, follow redirects, take the
        // first guess whose page is real (no `missing` flag).
        var wpApi;
        try { wpApi = new mw.ForeignApi( 'https://en.wikipedia.org/w/api.php' ); }
        catch ( e ) { cb( null ); return; }
        wpApi.get( {
            action: 'query',
            titles: guesses.join( '|' ),
            redirects: 1,
            prop: 'info',
            format: 'json',
            formatversion: 2
        } ).done( function ( res ) {
            var pages = ( res && res.query && res.query.pages ) || [];
            var redirects = ( res && res.query && res.query.redirects ) || [];
            var redirMap = {};
            redirects.forEach( function ( r ) { redirMap[ r.from ] = r.to; } );
            var existing = {};
            pages.forEach( function ( p ) { if ( !p.missing ) existing[ p.title ] = true; } );
            var hit = null;
            for ( var i = 0; i < guesses.length; i++ ) {
                var g = guesses[ i ];
                var resolved = redirMap[ g ] || g;
                if ( existing[ resolved ] ) { hit = resolved; break; }
            }
            cache[ cacheKey ] = hit || '';
            saveCameraArticleCache();
            cb( hit );
        } ).fail( function () { cb( null ); } );
    }


    function sensorBoxHTML( sensor ) {
        if ( !sensor || !sensor.wMm || !sensor.hMm ) return '';
        var scale = Math.sqrt( sensor.sensorMm2 / MAX_SENSOR_REF_AREA_MM2 );
        var refW = MAX_SENSOR_BOX_PX;
        var w = Math.max( 10, Math.round( refW * scale * ( sensor.wMm / 44 ) ) );
        var h = Math.max( 8, Math.round( w * ( sensor.hMm / sensor.wMm ) ) );
        var color = sensorColorByArea( sensor.sensorMm2 );
        var darker = sensorColorByArea( sensor.sensorMm2, 30 );
        var title = sensor.label + ', ' + sensor.wMm + '×' + sensor.hMm + 'mm = ' + Math.round( sensor.sensorMm2 ) + ' mm²';
        // Real-sensor visual: dark chip frame (outer) + colored active area
        // (inner) with sub-pixel Bayer-like dots so it reads as imaging silicon
        // and not just a flat colored block.
        var innerStyle =
            'display:block;width:' + w + 'px;height:' + h + 'px;' +
            'background:' +
                'radial-gradient(circle at 22% 22%,rgba(255,255,255,0.18),transparent 60%),' +
                'linear-gradient(135deg,' + color + ',' + darker + '),' +
                'repeating-linear-gradient(0deg,rgba(255,255,255,0.10) 0 1px,transparent 1px 3px),' +
                'repeating-linear-gradient(90deg,rgba(0,0,0,0.18) 0 1px,transparent 1px 3px);' +
            'box-shadow:inset 0 0 0 1px rgba(255,255,255,0.22),inset 0 -1px 0 1px rgba(0,0,0,0.35);';
        var url = sensorWikiUrl( sensor );
        return '<a class="fpc-sensor-box" href="' + escapeAttr( url ) + '" target="_blank" rel="noopener" title="' + escapeAttr( title ) + ', open the Wikipedia article">' +
            '<span class="fpc-sensor-box-active" style="' + innerStyle + '"></span>' +
            '</a>';
    }

    // Sensor area → HSL colour. Log-scaled so the visible range covers
    // phone (~30 mm²) to medium format (~1500 mm²).
    //   ≤25 mm² → red (hue 0)        ≥1500 → purple (hue 280)

    function sensorColorByArea( mm2, lightness ) {
        var L = typeof lightness === 'number' ? lightness : 50;
        var minA = 25, maxA = 1500;
        var t = Math.log( mm2 / minA ) / Math.log( maxA / minA );
        if ( t < 0 ) t = 0; else if ( t > 1 ) t = 1;
        var hue = Math.round( t * 280 );
        return 'hsl(' + hue + ', 70%, ' + L + '%)';
    }

    // Safe string coercion for EXIF metadata. Commons API may return values
    // as arrays (e.g. multiple Software tags) or numbers; many heuristics
    // call .toLowerCase()/.trim() which would crash on non-string values.

    function metaStr( v ) {
        if ( v === null || v === undefined ) return '';
        if ( Array.isArray( v ) ) return v.map( metaStr ).join( ' ' );
        if ( typeof v === 'object' ) {
            // EXIF can return { _type, value } objects; try .value first.
            if ( v.value !== undefined ) return metaStr( v.value );
            return '';
        }
        return String( v );
    }

    // Sort DB keys longest-first so the most specific model wins. Without this,
    // "Canon EOS R6 Mark III" matches "EOS R6 Mark II" via substring (the
    // Mark II key is a substring of Mark III).
    var _cameraReleaseYearKeys = null, _cameraNominalMpKeys = null;


    function _sortedKeysByLen( obj ) {
        return Object.keys( obj ).sort( function ( a, b ) { return b.length - a.length; } );
    }
    // Boundary-aware, space-flexible key match. A plain substring test is wrong
    // for camera models: e.g. the key "X100S" is a substring of "GFX100S" and
    // would mislabel a Fujifilm GFX100S II (102 MP) as an X100S (16.3 MP).
    // We instead require the key to sit on word boundaries (not glued to an
    // adjacent letter/digit) and treat spaces in the key as optional, so
    // "GFX 100S II" still matches the EXIF model "GFX100S II" (no space).
    var _cameraKeyRe = {};


    function _cameraKeyRegex( key ) {
        if ( _cameraKeyRe[ key ] ) return _cameraKeyRe[ key ];
        var esc = key.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ).replace( /\s+/g, '\\s*' );
        // Samsung writes the model code with a market suffix ("SM-S918B",
        // "SM-S918U"), so an SM- key takes one more letter or digit.
        if ( /^SM-[A-Z]\d{3}$/i.test( key ) ) esc += '[a-z0-9]?';
        var re = new RegExp( '(?:^|[^a-z0-9])' + esc + '(?:[^a-z0-9]|$)', 'i' );
        _cameraKeyRe[ key ] = re;
        return re;
    }

    function _matchCameraKey( make, model, keys ) {
        var hay = ( ( make || '' ) + ' ' + ( model || '' ) ).trim();
        if ( !hay ) return null;
        for ( var i = 0; i < keys.length; i++ ) {
            if ( _cameraKeyRegex( keys[ i ] ).test( hay ) ) return keys[ i ];
        }
        return null;
    }

    function cameraReleaseYear( make, model ) {
        if ( !_cameraReleaseYearKeys ) _cameraReleaseYearKeys = _sortedKeysByLen( CAMERA_RELEASE_YEAR );
        var k = _matchCameraKey( make, model, _cameraReleaseYearKeys );
        return k ? CAMERA_RELEASE_YEAR[ k ] : null;
    }


    var _cameraHighResKeys = null;
    function expectedMpForCamera( make, model ) {
        if ( !_cameraNominalMpKeys ) _cameraNominalMpKeys = _sortedKeysByLen( CAMERA_NOMINAL_MP );
        var k = _matchCameraKey( make, model, _cameraNominalMpKeys );
        if ( !k ) return null;
        var out = { name: k, mp: CAMERA_NOMINAL_MP[ k ] };
        // Attach the sensor-shift/pixel-shift high-res ceiling, if this body has one.
        if ( !_cameraHighResKeys ) _cameraHighResKeys = _sortedKeysByLen( CAMERA_HIGHRES_MP );
        var hk = _matchCameraKey( make, model, _cameraHighResKeys );
        if ( hk ) out.highResMp = CAMERA_HIGHRES_MP[ hk ];
        return out;
    }

    // ─── Lens database (curated, FPC-seeded) ────────────────────────────────
    // Per lens: maxAp (widest f-number), focal [min,max] mm, sweet [from,to]
    // (the sharpness sweet-spot aperture range), macro (true ≈1:1), grade
    // ('pro'|'prosumer'|'consumer'), use, and a short optical-character note.
    // Matched boundary-tolerantly on the EXIF LensModel; generic EXIF strings
    // ("600.0 mm f/4.0", "18.0-55.0 mm") carry no model and simply don't match
    // (no data = no flag). Grows each month from the FPC lens scan.
    var LENS_DB = {
        'EF100mm f/2.8L Macro IS USM': { maxAp: 2.8, focal: [ 100, 100 ], sweet: [ 5.6, 8 ], macro: true, grade: 'pro', use: 'macro', note: 'Reference macro, tack-sharp even wide open; 1:1.' },
        'FE 90mm F2.8 Macro G OSS': { maxAp: 2.8, focal: [ 90, 90 ], sweet: [ 5.6, 8 ], macro: true, grade: 'pro', use: 'macro', note: 'Superb 1:1 macro; razor sharp across the frame.' },
        'FE 135mm F1.8 GM': { maxAp: 1.8, focal: [ 135, 135 ], sweet: [ 2.8, 4 ], macro: false, grade: 'pro', use: 'portrait/short tele', note: 'Exceptional, tack-sharp wide open, superb bokeh.' },
        'XF18mmF1.4 R LM WR': { maxAp: 1.4, focal: [ 18, 18 ], sweet: [ 2.8, 4 ], macro: false, grade: 'pro', use: 'wide prime/street', note: 'Sharp wide open across the frame.' },
        'EF24-70mm f/2.8L II USM': { maxAp: 2.8, focal: [ 24, 70 ], sweet: [ 5.6, 8 ], macro: false, grade: 'pro', use: 'standard zoom', note: 'Reference standard zoom; very sharp, even corners.' },
        'EF16-35mm f/4L IS USM': { maxAp: 4, focal: [ 16, 35 ], sweet: [ 8, 11 ], macro: false, grade: 'pro', use: 'wide/landscape', note: 'Strong corners, a landscape favourite.' },
        'NIKKOR Z 24-120mm f/4 S': { maxAp: 4, focal: [ 24, 120 ], sweet: [ 5.6, 8 ], macro: false, grade: 'pro', use: 'standard zoom', note: 'Excellent constant f/4; sharp across the range.' },
        'FE 70-200mm F4 G OSS': { maxAp: 4, focal: [ 70, 200 ], sweet: [ 5.6, 8 ], macro: false, grade: 'prosumer', use: 'tele/portrait', note: 'Sharp; the GM II is a step up but this is strong.' },
        'RF70-200mm F4 L IS USM': { maxAp: 4, focal: [ 70, 200 ], sweet: [ 5.6, 8 ], macro: false, grade: 'pro', use: 'tele/portrait', note: 'Compact and very sharp through the range.' },
        'AF-S Nikkor 70-200mm f/2.8G ED VR II': { maxAp: 2.8, focal: [ 70, 200 ], sweet: [ 4, 5.6 ], macro: false, grade: 'pro', use: 'tele/portrait/sports', note: 'Classic pro tele; sharp wide open.' },
        'FE 200-600mm F5.6-6.3 G OSS': { maxAp: 5.6, focal: [ 200, 600 ], sweet: [ 8, 8 ], macro: false, grade: 'prosumer', use: 'wildlife tele', note: 'Very sharp; slight softening at 600 mm wide open.' },
        'FE 400-800mm F6.3-8 G OSS': { maxAp: 6.3, focal: [ 400, 800 ], sweet: [ 8, 11 ], macro: false, grade: 'prosumer', use: 'super-tele/wildlife', note: 'Big reach; sharpest stopped down a touch.' },
        'EF100-400mm f/4.5-5.6L IS II USM': { maxAp: 4.5, focal: [ 100, 400 ], sweet: [ 8, 8 ], macro: false, grade: 'pro', use: 'wildlife tele', note: 'Excellent; sharp throughout the zoom.' },
        'RF100-400mm F5.6-8 IS USM': { maxAp: 5.6, focal: [ 100, 400 ], sweet: [ 8, 11 ], macro: false, grade: 'consumer', use: 'light tele', note: 'Great value; soft at 400 mm wide open.' },
        'NIKKOR Z 100-400mm f/4.5-5.6 VR S': { maxAp: 4.5, focal: [ 100, 400 ], sweet: [ 8, 8 ], macro: false, grade: 'pro', use: 'wildlife tele', note: 'Excellent S-line tele; sharp wide open.' },
        'RF800mm F11 IS STM': { maxAp: 11, focal: [ 800, 800 ], sweet: [ 11, 11 ], macro: false, grade: 'specialty', use: 'super-tele', note: 'Fixed f/11; surprisingly sharp centre, needs light + high ISO.' },
        'EF70-300mm f/4-5.6 IS II USM': { maxAp: 4, focal: [ 70, 300 ], sweet: [ 8, 8 ], macro: false, grade: 'consumer', use: 'tele', note: 'Decent consumer tele; soft at 300 mm wide open.' },
        'EF-S18-135mm f/3.5-5.6 IS STM': { maxAp: 3.5, focal: [ 18, 135 ], sweet: [ 5.6, 8 ], macro: false, grade: 'consumer', use: 'travel/general', note: 'All-rounder; soft corners wide open and at 135 mm.' },
        'XF18-55mmF2.8-4 R LM OIS': { maxAp: 2.8, focal: [ 18, 55 ], sweet: [ 5.6, 8 ], macro: false, grade: 'prosumer', use: 'kit-plus standard', note: 'Above-average kit zoom; sharp centre.' },
        // Added 2026-11-05: the most used named lenses of the files nominated June
        // to November 2026 (the generic "18.0-55.0 mm f/3.5-5.6" strings carry
        // no model and are read by lensSpecFromName instead). Focal range,
        // aperture, magnification and year from the makers; the notes are facts,
        // not optical verdicts, and sweetRule marks a sweet spot set by the usual
        // rule (about two stops down from wide open, earlier on Micro 4/3, where
        // diffraction starts sooner), not measured for the lens.
        'RF100-500mm F4.5-7.1 L IS USM': { maxAp: 4.5, focal: [ 100, 500 ], sweet: [ 8, 8 ], sweetRule: true, macro: false, grade: 'pro', use: 'wildlife tele', note: 'Canon L super-telephoto zoom (2020), f/7.1 at the long end; takes the RF 1.4× and 2× extenders from 300 mm.' },
        'NIKKOR Z 24-70mm f/2.8 S': { maxAp: 2.8, focal: [ 24, 70 ], sweet: [ 5.6, 8 ], sweetRule: true, macro: false, grade: 'pro', use: 'standard zoom', note: 'Nikon Z S-line standard zoom, constant f/2.8 (the name also matches the 2025 S II).' },
        'EF-M18-55mm f/3.5-5.6 IS STM': { maxAp: 3.5, focal: [ 18, 55 ], sweet: [ 5.6, 8 ], sweetRule: true, macro: false, grade: 'consumer', use: 'kit zoom', note: 'Canon EOS M kit zoom (2012), 29–88 mm equivalent.' },
        'EF-S55-250mm f/4-5.6 IS STM': { maxAp: 4, focal: [ 55, 250 ], sweet: [ 8, 8 ], sweetRule: true, macro: false, grade: 'consumer', use: 'tele zoom', note: 'Canon APS-C kit telephoto (2013), 88–400 mm equivalent.' },
        'M.40-150mm F2.8': { maxAp: 2.8, focal: [ 40, 150 ], sweet: [ 4, 5.6 ], sweetRule: true, macro: false, grade: 'pro', use: 'tele zoom', note: 'Olympus M.Zuiko PRO telephoto zoom (2014), 80–300 mm equivalent; takes the MC-14 and MC-20 teleconverters.' },
        'OM 90mm F3.5': { maxAp: 3.5, focal: [ 90, 90 ], sweet: [ 5.6, 5.6 ], sweetRule: true, macro: true, mag: 2, grade: 'pro', use: 'macro', note: 'OM System M.Zuiko 90mm F3.5 Macro IS PRO (2024): 2:1 magnification, lens stabilisation.' },
        'OLYMPUS M.12-100mm F4.0': { maxAp: 4, focal: [ 12, 100 ], sweet: [ 4, 5.6 ], sweetRule: true, macro: false, grade: 'pro', use: 'travel/standard zoom', note: 'Olympus M.Zuiko PRO all-in-one zoom (2016), 24–200 mm equivalent, lens IS that works with the body IS.' },
        'OLYMPUS M.60mm F2.8 Macro': { maxAp: 2.8, focal: [ 60, 60 ], sweet: [ 4, 5.6 ], sweetRule: true, macro: true, grade: 'prosumer', use: 'macro', note: 'Olympus 1:1 macro (2012), 120 mm equivalent.' },
        'FE 24-105mm F4 G OSS': { maxAp: 4, focal: [ 24, 105 ], sweet: [ 5.6, 8 ], sweetRule: true, macro: false, grade: 'prosumer', use: 'standard zoom', note: 'Sony G standard zoom (2017), constant f/4.' },
        'EF24-105mm f/4L IS USM': { maxAp: 4, focal: [ 24, 105 ], sweet: [ 5.6, 8 ], sweetRule: true, macro: false, grade: 'pro', use: 'standard zoom', note: 'Canon L standard zoom (2005), constant f/4.' },
        'NIKKOR Z 180-600mm f/5.6-6.3 VR': { maxAp: 5.6, focal: [ 180, 600 ], sweet: [ 8, 8 ], sweetRule: true, macro: false, grade: 'prosumer', use: 'wildlife tele', note: 'Nikon Z super-telephoto zoom (2023), internal zooming.' },
        'EF50mm f/1.4 USM': { maxAp: 1.4, focal: [ 50, 50 ], sweet: [ 2.8, 5.6 ], sweetRule: true, macro: false, grade: 'prosumer', use: 'standard prime', note: 'Canon standard prime (1993).' },
        'GF35-70mmF4.5-5.6 WR': { maxAp: 4.5, focal: [ 35, 70 ], sweet: [ 8, 8 ], sweetRule: true, macro: false, grade: 'prosumer', use: 'standard zoom', note: 'Fujifilm GFX compact standard zoom (2019), 28–55 mm equivalent.' },
        'EF-S18-55mm f/4-5.6 IS STM': { maxAp: 4, focal: [ 18, 55 ], sweet: [ 5.6, 8 ], sweetRule: true, macro: false, grade: 'consumer', use: 'kit zoom', note: 'Canon APS-C kit zoom (2017).' },
        'EF-S60mm f/2.8 Macro USM': { maxAp: 2.8, focal: [ 60, 60 ], sweet: [ 5.6, 8 ], sweetRule: true, macro: true, grade: 'prosumer', use: 'macro', note: 'Canon APS-C 1:1 macro (2004), 96 mm equivalent.' },
        'TAMRON SP 60mm f/2 Di II Macro': { maxAp: 2, focal: [ 60, 60 ], sweet: [ 4, 5.6 ], sweetRule: true, macro: true, grade: 'prosumer', use: 'macro', note: 'Tamron APS-C 1:1 macro (2009) that opens to f/2.' },
        'TAMRON SP 15-30mm F2.8 Di VC USD': { maxAp: 2.8, focal: [ 15, 30 ], sweet: [ 5.6, 8 ], sweetRule: true, macro: false, grade: 'prosumer', use: 'ultra-wide zoom', note: 'Tamron full-frame ultra-wide zoom, stabilised (VC); the name also matches the G2.' },
        'RF24-105mm F4-7.1 IS STM': { maxAp: 4, focal: [ 24, 105 ], sweet: [ 8, 8 ], sweetRule: true, macro: false, grade: 'consumer', use: 'kit zoom', note: 'Canon RF kit zoom (2020), f/7.1 at the long end.' }
    };
    var _lensKeys = null;
    function _normLens( s ) { return String( s || '' ).toLowerCase().replace( /[^a-z0-9]/g, '' ); }
    function lensInfo( lensModel ) {
        var n = _normLens( lensModel );
        if ( n.length < 5 ) return null;
        if ( !_lensKeys ) {
            _lensKeys = Object.keys( LENS_DB ).map( function ( k ) { return { k: k, n: _normLens( k ) }; } )
                .sort( function ( a, b ) { return b.n.length - a.n.length; } ); // longest (most specific) first
        }
        for ( var i = 0; i < _lensKeys.length; i++ ) {
            if ( n.indexOf( _lensKeys[ i ].n ) >= 0 ) {
                var d = LENS_DB[ _lensKeys[ i ].k ];
                return { name: _lensKeys[ i ].k, maxAp: d.maxAp, focal: d.focal, sweet: d.sweet, sweetRule: !!d.sweetRule, macro: !!d.macro, mag: d.mag || null, grade: d.grade, use: d.use, note: d.note };
            }
        }
        return null;
    }

    var _cameraLimitsKeys = null;
    // [maxNativeISO, fastestShutterDenom] for a body, or null if not in the table.
    function cameraLimits( make, model ) {
        if ( !_cameraLimitsKeys ) _cameraLimitsKeys = _sortedKeysByLen( CAMERA_LIMITS );
        var k = _matchCameraKey( make, model, _cameraLimitsKeys );
        return k ? CAMERA_LIMITS[ k ] : null;
    }

    // Classify the camera body type by Make + Model + EXIF context.

    function classifyCamera( make, model, meta ) {
        var combined = ( ( make || '' ) + ' ' + ( model || '' ) ).toLowerCase();
        if ( !combined.trim() ) return null;
        // Flatbed / repro / film SCANNERS, these have no fixed sensor MP (output
        // = scan area × dpi), so the native-MP / diffraction / DoF checks do not
        // apply. Detect and label them so reviewers see "digitized by scanner"
        // instead of a misleading "not in DB" or a bogus MP/panorama flag.
        if ( /\b(cruse|metis|i2s\b|zeutschel|bookeye|qidenus|treventus|crowley|scanmate|howtek|imacon|flextight|coolscan|filmscan|microtek|plustek|opticfilm|silverfast|canoscan)\b/.test( combined ) ||
                /epson (expression|perfection|gt-)|expression \d+xl|kaiser (scando|copylizer)|\bscando\b|\bicoss\b|cruse synchron|drum scan|\blide ?\d{2,3}\b/.test( combined ) ) {
            return { kind: 'scanner', icon: '🖨️', label: 'flatbed/repro scanner', aspect: null };
        }
        // Line-scan cameras (industrial, used for line-scan photos of trains and
        // the like): one row of pixels records the subject as it moves past, so
        // the long side is set by how long the scan ran, not by a sensor size.
        if ( /\b(alkeria|line[ -]?scan|linescan)\b/.test( combined ) ) {
            return { kind: 'linescan', icon: '📏', label: 'line-scan camera', aspect: null };
        }
        // Drone keywords (L1D-20c / L2D-20c are the Hasselblad cameras of the
        // DJI Mavic 2 Pro and Mavic 3, whose EXIF Make is "Hasselblad").
        if ( /\b(dji|mavic|phantom|inspire|spark|air ?2|mini ?2|mini ?3|fpv|autel|skydio|hubsan|fimi)\b/.test( combined ) ||
                /\bfc\d{3,4}\b|\bl[12]d-?20c\b/.test( combined ) ) {
            // Most photographic drones: FT sensor (Mavic 2/3 Pro, Inspire) → 4:3.
            // 1" sensor drones (Air 2S) → 3:2. Default null (unknown), caller falls back.
            return { kind: 'drone', icon: '🛰️', label: 'drone/aerial', aspect: null };
        }
        // Smartphone Make brands
        if ( /\b(apple|samsung|google|huawei|xiaomi|oneplus|oppo|vivo|realme|motorola|sony ericsson|lg|honor|asus|nokia|nothing)\b/.test( ( make || '' ).toLowerCase() ) ) {
            if ( /\b(ilce|dslr|nex|dsc|ilca)\b/.test( combined ) ) {
                // Sony camera body, fall through below
            } else {
                return { kind: 'phone', icon: '📱', label: 'smartphone', aspect: 1.333 };
            }
        }
        if ( /^iphone/i.test( model || '' ) ) {
            return { kind: 'phone', icon: '📱', label: 'smartphone', aspect: 1.333 };
        }
        if ( /\b(pixel \d|sm-[a-z]\d|mi \d|redmi|f1|x90|find x)\b/i.test( combined ) ) {
            return { kind: 'phone', icon: '📱', label: 'smartphone', aspect: 1.333 };
        }
        // Medium-format BEFORE generic mirrorless (Fuji GFX, Hasselblad X1D/X2D
        // are mirrorless bodies but with MF sensors → 4:3 native, not 3:2).
        // Model numbers run on (GFX100S, M50m2, Z50_2, RX1RM2), so the patterns
        // below end each name with \w* before the closing \b: a bare \d\b would
        // fail on the second digit and drop the body to the brand fallback.
        if ( /\b(iq[1-4]\w*|h[1-6]d\w*|x1d\w*|x2d\w*|cfv\w*|907x|phase one|gfx ?\d+\w*|pentax 645\w*)\b/.test( combined ) ) {
            return { kind: 'mediumformat', icon: '📸', label: 'medium format', aspect: 1.333 };
        }
        // Olympus / OM compacts and the Four Thirds DSLRs carry the "olympus"
        // make too, so they are told apart before the Micro Four Thirds rule.
        if ( /\b(tg-\d+|xz-\d+|stylus\w*|sh-\d+|sp-\d{3}\w*)\b/.test( combined ) ) {
            return { kind: 'compact', icon: '📸', label: 'compact', aspect: 1.333 };
        }
        if ( /olympus/.test( combined ) && /\be-(?:1|3|5|30|300|330|400|410|420|450|500|510|520|600|620)\b/.test( combined ) ) {
            return { kind: 'dslr', icon: '📷', label: 'DSLR (Olympus 4/3)', aspect: 1.333 };
        }
        // Micro Four Thirds (4:3 native, mirrorless bodies with a different
        // aspect from full-frame mirrorless).
        if ( /\b(om-|olympus|e-m\d\w*|e-pl?\d+\w*|pen-f|(?:dc|dmc)-g[hxfm]?\d+\w*|lumix g)\b/.test( combined ) ) {
            return { kind: 'mirrorless', icon: '🎥', label: 'mirrorless (Four Thirds)', aspect: 1.333 };
        }
        // Full-frame / APS-C mirrorless (3:2 native). "eos r" must not take the
        // Rebel DSLRs, hence the lookahead.
        if ( /\b(eos r(?!ebel)\w*|eos m\w*|ilce-\w+|zv-e\w+|nikon z ?\w*|x-?(?:t|h|e|s|m|a)\d+\w*|x-?pro\d*|x100\w*|xf10|x70|dc-s\d\w*|leica (?:m|sl|q|cl|tl)\w*)\b/.test( combined ) ) {
            return { kind: 'mirrorless', icon: '🎥', label: 'mirrorless', aspect: 1.5 };
        }
        // DSLRs (3:2 native, Canon/Nikon/Pentax/Sony A-mount). Also Sony SLT
        // (translucent mirror).
        if ( /\b(eos[ -]?\d{1,4}d\w*|eos[ -]?d\d+|eos (?:digital )?rebel\w*|eos kiss\w*|nikon d\w+|pentax k-?\w+|dslr-a\w*|ilca-\w+|slt-a\w+|\bd[3-6]\b)\b/i.test( combined ) ) {
            return { kind: 'dslr', icon: '📷', label: 'DSLR', aspect: 1.5 };
        }
        // Sony NEX (older E-mount mirrorless APS-C: NEX-3, NEX-5N, NEX-C3, NEX-F3)
        if ( /\bnex-?[a-z]?\d+\w*/.test( combined ) ) {
            return { kind: 'mirrorless', icon: '🎥', label: 'mirrorless (Sony NEX APS-C)', aspect: 1.5 };
        }
        // Sigma (DP, dp Quattro, fp)
        if ( /\b(sigma fp|sigma sd|sigma dp)/.test( combined ) ) {
            return { kind: 'mirrorless', icon: '🎥', label: 'mirrorless (Sigma)', aspect: 1.5 };
        }
        // Compact / fixed-lens, 3:2 sensors (Sony RX, Ricoh GR, 1" Lumix, Canon G X).
        if ( /\b(dsc-rx\w*|zv-1\w*|x10|x20|x30|xq\d|xf1|g1 ?x\w*|g[579] ?x\w*|d-lux\w*|c-lux\w*|v-lux\w*|lf-?1|stellar)\b/.test( combined ) ||
                ( /\bricoh\b/.test( combined ) && /\bgr\b/.test( combined ) ) ||
                /\b(?:dmc|dc)-(?:fz1000\w*|fz2500|fz2000|tz10[01]|tz110|tz20[02]|zs[12]00|lx1[05])\b/.test( combined ) ) {
            return { kind: 'compact', icon: '📸', label: 'compact', aspect: 1.5 };
        }
        // Small-sensor compacts and bridges (4:3): Lumix FZ/TZ/LX, Cyber-shot
        // HX/WX, PowerShot/IXUS, Coolpix.
        if ( /\b(coolpix|powershot|ixus|elph|ixy|tg-\d)\b/.test( combined ) ||
                /\b(?:dmc|dc)-(?:fz|tz|zs|lx|fx|fs|fh|sz|ts|ft|xs)\d+\w*/.test( combined ) ||
                /\bdsc-(?:hx|wx|w|h|tx|t|qx|s)\d+\w*/.test( combined ) ) {
            return { kind: 'compact', icon: '📸', label: 'compact', aspect: 1.333 };
        }
        // Action cameras
        if ( /\b(gopro|insta360|osmo action)\b/.test( combined ) ) {
            return { kind: 'compact', icon: '📸', label: 'action camera', aspect: 1.333 };
        }
        if ( meta && meta.GPSAltitude && parseFloat( meta.GPSAltitude ) > 300 ) {
            return { kind: 'aerial', icon: '🛰️', label: 'aerial (high GPS altitude)', aspect: null };
        }
        // Final fallback: known camera-maker brand → guess from brand even if
        // model is unrecognised. Lets sensorSpecs return *something* instead
        // of nothing for off-the-beaten-path bodies.
        var makeLc = ( make || '' ).toLowerCase();
        if ( /\b(canon|nikon|sony|leica|sigma|ricoh|pentax)\b/.test( makeLc ) ) {
            return { kind: 'mirrorless', icon: '📷', label: 'camera (assumed FF 35mm)', aspect: 1.5 };
        }
        if ( /\b(olympus|om-system|panasonic|lumix)\b/.test( makeLc ) ) {
            return { kind: 'mirrorless', icon: '🎥', label: 'camera (assumed 4/3)', aspect: 1.333 };
        }
        if ( /\b(fujifilm|fuji)\b/.test( makeLc ) ) {
            return { kind: 'mirrorless', icon: '🎥', label: 'Fujifilm camera', aspect: 1.5 };
        }
        if ( /\b(hasselblad|phase one|mamiya|leaf|imacon)\b/.test( makeLc ) ) {
            return { kind: 'mediumformat', icon: '📸', label: 'medium format', aspect: 1.333 };
        }
        return { kind: 'unknown', icon: '📷', label: 'camera', aspect: null };
    }

    // Typical native aspect ratio (long/short) for the camera kind. Used to
    // distinguish a crop (AR differs) from a downsized export (AR matches).
    // DSLR & most mirrorless: 3:2 = 1.5. Phones/compacts/medium format: 4:3 = 1.333.
    // Drones typically expose 3:2 (DJI Hasselblad sensors) or 4:3.
    // Map raw Laplacian-variance sharpness number to a plain-language label.
    // Measured on the downsampled-to-canvas thumbnail; calibration is empirical
    // against many real Commons FPs.
    //   <30: blurry        30–100: soft         100–250. Acceptable
    //   250–1000: sharp    1000–2000: very sharp >2000. Exceptional detail

    function sharpnessLabel( lapVar ) {
        if ( lapVar < 30 ) return 'blurry';
        if ( lapVar < 100 ) return 'soft';
        if ( lapVar < 250 ) return 'acceptable sharpness';
        if ( lapVar < 1000 ) return 'sharp';
        if ( lapVar < 2000 ) return 'very sharp';
        return 'exceptional detail';
    }

    function sharpnessText( lapVar ) {
        return sharpnessLabel( lapVar ) + ' (detail score ' + Math.round( lapVar ) + ')';
    }

    // Detect focus-stacked images. Two signal sources, either is high confidence:
    //   (a) {{Focus stacked image}} / {{Focus stack}} / {{Stacked}} etc. in description
    //   (b) EXIF Software signature (Helicon Focus, Zerene Stacker, PS Auto-blend)
    // Description templates are more reliable, the author explicitly declares it.

    function detectFocusStack( meta, wt ) {
        var byTemplate = !!( wt && /\{\{\s*(?:focus[ _-]?stacked?(?:[ _-]?image)?|focus[ _-]?stacking|stacked[ _-]?image|focus[ _-]?merge)\s*[}|]/i.test( wt ) );
        var sw = ( meta && meta.Software ? String( meta.Software ) : '' );
        var lc = sw.toLowerCase();
        var byExif = /\b(helicon focus|zerene stacker|combinez(?:p)?|focus magic|tufuse|photoacute|focus stack|focusmerge|focus merge|stackshot|photoshop.*?auto-blend|affinity.*?focus merge)\b/.test( lc );
        if ( !byTemplate && !byExif ) return null;
        var source = byTemplate && byExif ? 'template + EXIF' : ( byTemplate ? 'description template' : 'EXIF Software' );
        return { confidence: 'high', source: source, software: sw || null };
    }

    // Detect HDR (multi-exposure merged) images. Sources:
    //   (a) {{HDR}}, {{HDRI}}, {{High dynamic range}}, {{Tone mapped}} templates
    //   (b) EXIF Software signature (Photomatix, Aurora HDR, LR HDR Merge, enfuse)

    function detectHdr( meta, wt ) {
        var byTemplate = !!( wt && /\{\{\s*(?:hdri?|high[ _-]?dynamic[ _-]?range|tone[ _-]?mapped?|hdr[ _-]?image|hdri[ _-]?image)\s*[}|]/i.test( wt ) );
        var sw = ( meta && meta.Software ? String( meta.Software ) : '' );
        var lc = sw.toLowerCase();
        var byExif = /\b(photomatix|aurora hdr|hdr efex|hdrtist|nik hdr|easyhdr|sns-hdr|machinery hdr|fusion hdr|hdr expose|hdr darkroom|hdr projects|merge to hdr|hdr merge|enfuse|luminance hdr|qtpfsgui|hdrshop|adobe camera raw.*hdr|lightroom.*hdr)\b/.test( lc );
        if ( !byTemplate && !byExif ) return null;
        var source = byTemplate && byExif ? 'template + EXIF' : ( byTemplate ? 'description template' : 'EXIF Software' );
        return { confidence: 'high', source: source, software: sw || null };
    }

    // Detect whether the image is a stitched panorama. Three independent signals;
    // ≥2 signals → high confidence, 1 signal → low confidence. Signals:
    //   (a) very wide aspect ratio (≥ 2.5:1, natural photo aspects max around 16:9 ≈ 1.78)
    //   (b) total MP is significantly larger than the camera body's native MP
    //   (c) EXIF Software field names a known stitcher (PTGui, Hugin, Autopano,
    //       Microsoft ICE, Lightroom Panorama, etc.)

    function detectPanorama( imageinfo, camera, meta, wt ) {
        if ( !imageinfo || !imageinfo.width || !imageinfo.height ) return null;
        var w = imageinfo.width, h = imageinfo.height;
        var aspect = Math.max( w, h ) / Math.min( w, h );
        var actualMp = ( w * h ) / 1e6;
        var sw = ( meta && meta.Software ? String( meta.Software ) : '' ).toLowerCase();

        // Author-declared template is the strongest signal.
        var byTemplate = !!( wt && /\{\{\s*(?:panorama|pano|photo[ _-]?panorama|stitched[ _-]?(?:panorama|image)|image[ _-]?stitching)\s*[}|]/i.test( wt ) );
        var wideAR = aspect >= 2.5;
        var bigPanorama = camera && actualMp > camera.mp * 1.25;
        var stitcherSoftware = /\b(ptgui|hugin|autopano|microsoft ice|image composite editor|ice 2|panoweaver|kolor|autostitch|nikon transfer.*?pano|sony.*?sweep|easypano)\b/.test( sw ) ||
            /\bpanorama\b/.test( sw );
        var signals = ( wideAR ? 1 : 0 ) + ( bigPanorama ? 1 : 0 ) + ( stitcherSoftware ? 1 : 0 );
        if ( !byTemplate && signals === 0 ) return null;
        var estFrames = ( bigPanorama && camera ) ? Math.max( 2, Math.round( actualMp / camera.mp ) ) : null;
        var signalList = [];
        if ( byTemplate ) signalList.push( 'description template ({{Panorama}})' );
        if ( wideAR ) signalList.push( 'aspect ' + aspect.toFixed( 2 ) + ':1' );
        if ( bigPanorama ) signalList.push( 'image MP > 1.25× camera native' );
        if ( stitcherSoftware ) signalList.push( 'EXIF Software = "' + meta.Software + '"' );
        // Template alone is high confidence; otherwise need ≥2 EXIF signals.
        var confidence = ( byTemplate || signals >= 2 ) ? 'high' : 'low';
        return {
            confidence: confidence,
            byTemplate: byTemplate,
            wideAR: wideAR,
            bigPanorama: bigPanorama,
            stitcherSoftware: stitcherSoftware,
            estFrames: estFrames,
            aspect: aspect,
            actualMp: actualMp,
            signalsTxt: signalList.join( '; ' )
        };
    }

    // Compute approximate native pixel dimensions for a camera from its MP and
    // sensor aspect. e.g., 45 MP @ 3:2 → ≈ 8216 × 5477 (real EOS R5: 8192×5464).

    function nativeDimensionsFor( camera, cameraType ) {
        if ( !camera || typeof camera.mp !== 'number' || camera.mp <= 0 ) return null;
        var ar = nativeAspectFor( cameraType );
        if ( !ar ) return null;
        var totalPx = camera.mp * 1e6;
        var shortSide = Math.sqrt( totalPx / ar );
        var longSide = shortSide * ar;
        return { long: Math.round( longSide ), short: Math.round( shortSide ) };
    }

    // Analyse how much the image was cropped vs native, broken down by axis.
    // Returns retention percentages (width/height) + linear crop factor (the
    // "zoom-in" equivalent) + raw dims. Caller decides how to render.

    function cropAnalysis( imageinfo, native ) {
        if ( !imageinfo || !native || !imageinfo.width || !imageinfo.height ) return null;
        var iLong = Math.max( imageinfo.width, imageinfo.height );
        var iShort = Math.min( imageinfo.width, imageinfo.height );
        var nLong = native.long, nShort = native.short;
        if ( iLong > nLong * 1.05 || iShort > nShort * 1.05 ) return null; // image bigger than DB native, stale DB or wrong camera
        var longRetained = iLong / nLong;
        var shortRetained = iShort / nShort;
        var totalRatio = ( iLong * iShort ) / ( nLong * nShort );
        var linearCrop = totalRatio > 0 ? 1 / Math.sqrt( totalRatio ) : 1;
        // Direction of crop: if image is wider than native (image AR > native AR),
        // more of the short side (vertical) was cropped → "tighter top/bottom".
        var imageAR = iLong / iShort;
        var nativeAR = nLong / nShort;
        var direction = null;
        if ( imageAR > nativeAR + 0.03 ) direction = 'top/bottom';
        else if ( imageAR < nativeAR - 0.03 ) direction = 'left/right';
        else direction = 'symmetric';
        return {
            longRetained: longRetained,
            shortRetained: shortRetained,
            totalRatio: totalRatio,
            linearCrop: linearCrop,
            direction: direction,
            nativeDims: { long: nLong, short: nShort },
            imageDims: { long: iLong, short: iShort }
        };
    }


    function nativeAspectFor( cameraType ) {
        if ( !cameraType ) return null;
        // Prefer the explicit per-camera value (handles M4/3, MF, etc.).
        if ( typeof cameraType.aspect === 'number' ) return cameraType.aspect;
        // Fallbacks for older entries without aspect field.
        switch ( cameraType.kind ) {
            case 'dslr':
            case 'mirrorless':
                return 1.5;
            case 'phone':
            case 'mediumformat':
                return 1.333;
            default:
                // Drone/aerial/compact/unknown vary, return null, caller falls back to neutral wording.
                return null;
        }
    }

    // Quality / EXIF-based flags. Returns array of { level, name, note }.

    // Map a Make or Model string to a camera BRAND family, or '' if unknown.
    // Treats corporate families as one (Ricoh=Pentax, OM=Olympus). Used to flag
    // Make/Model brand mismatches (copied/spoofed EXIF). Returns '' when the
    // pattern is unrecognised so the caller never flags on uncertainty.
    function brandOf( s ) {
        s = ( s || '' ).toLowerCase();
        if ( !s.trim() ) return '';
        if ( /\bcanon\b|\beos\b|powershot|\bixus\b|\bixy\b/.test( s ) ) return 'canon';
        if ( /\bnikon\b|coolpix|\bd[0-9]{1,3}\b|\bz ?[0-9]\b|\bz ?(?:f|fc|r)\b|nikonscan/.test( s ) ) return 'nikon';
        if ( /\bsony\b|\bilce\b|\bilca\b|\bnex-|\bslt-|\bdsc-|\bdslr-a/.test( s ) ) return 'sony';
        if ( /fujifilm|fuji\b|finepix|\bgfx\b|\bx-(?:t|h|pro|e|s|a|m)|x100|xf10/.test( s ) ) return 'fujifilm';
        if ( /panasonic|lumix|\bdmc-|\bdc-[gs]?[a-z]?\d/.test( s ) ) return 'panasonic';
        if ( /olympus|om digital|om system|\bom-[0-9d]|\be-m[0-9]|\be-p[0-9]|\be-pl|\bpen\b/.test( s ) ) return 'olympus';
        if ( /pentax|ricoh|\bgr ?ii|\bgr ?iii/.test( s ) ) return 'pentax';
        if ( /hasselblad|\bx1d\b|\bx2d\b|\b907x\b|\bh\dd\b|cfv/.test( s ) ) return 'hasselblad';
        if ( /leica\b|\bm[0-9]{1,2}\b.*leica|\bq[0-9]?\b.*leica|d-lux|v-lux|c-lux/.test( s ) ) return 'leica';
        if ( /sigma\b|\bfp\b|\bdp[0-9]|\bsd[0-9]/.test( s ) ) return 'sigma';
        if ( /phase ?one|\bp[0-9]{2}\+|\biq[0-9]/.test( s ) ) return 'phaseone';
        if ( /\bleaf\b|aptus/.test( s ) ) return 'leaf';
        if ( /apple|iphone|ipad/.test( s ) ) return 'apple';
        if ( /samsung|galaxy|\bsm-[a-z]/.test( s ) ) return 'samsung';
        if ( /google|pixel \d/.test( s ) ) return 'google';
        if ( /xiaomi|redmi|poco\b/.test( s ) ) return 'xiaomi';
        if ( /\bdji\b|mavic|phantom|\bfc\d{3,4}\b/.test( s ) ) return 'dji';
        if ( /gopro|hero\d/.test( s ) ) return 'gopro';
        return '';
    }

    // In-camera crop / digital-teleconverter multipliers, by brand. EXTENSIBLE
    // config (not hardcoded inside the rule), applied ON TOP of the body's base
    // sensor crop; these legitimately raise the 35mm-equivalent focal, which is
    // why a naive feq-vs-baseCrop test false-flags them (e.g. Nikon DX 1.3× crop).
    var CROP_MODE_FACTORS = {
        // "Hardware" sensor-area crop modes (real, lossless-area crops). Accepted
        // as INFO without a maker-note because they genuinely raise the equiv.
        hardware: {
            nikon:     [ 1.3, 1.5 ],   // DX 1.3× crop; FX→DX (×1.5)
            canon:     [ 1.3, 1.6 ],   // APS-H ×1.3; FF→APS-C ×1.6
            sony:      [ 1.5 ],        // FF→APS-C / Super 35 ≈ ×1.5
            fujifilm:  [ 1.25, 1.4 ],  // sports-finder / crop
            panasonic: [ 1.4 ],
            'default': [ 1.3, 1.4, 1.5, 1.6 ]
        },
        // "Digital" teleconverter / zoom. Accepted ONLY with corroboration (a
        // DigitalZoomRatio tag, or a correspondingly reduced output resolution).
        digital: {
            fujifilm:  [ 1.4, 2.0 ],
            panasonic: [ 1.4, 2.0 ],
            olympus:   [ 2.0 ],
            om:        [ 2.0 ],
            nikon:     [ 2.0 ],
            'default': [ 1.4, 2.0 ]
        }
    };

    // 35mm-equivalent vs sensor-crop consistency, CROP-MODE AWARE. Returns a flag
    // {level,name,note} or null. Avoids false positives from in-camera crop modes,
    // digital teleconverters, APS-C/DX crop on full-frame, video / high-speed crop
    // and EXIF rounding by testing the equiv against the base crop AND a set of
    // plausible extra crop multipliers; DigitalZoomRatio, reduced output resolution
    // and maker-note crop fields decide the severity (OK / INFO / WARNING).
    function focalEquivConsistency( meta, imageinfo, make, model, cameraType ) {
        if ( !meta ) return null;
        // Skip cameras whose true sensor crop is uncertain, compacts, bridges and
        // phones vary wildly (≈2.7–6×) and we cannot compute a reliable base crop,
        // so the EXIF equiv is the only ground truth and a comparison only invents
        // false positives. The check is meaningful for interchangeable-lens bodies.
        if ( cameraType && ( cameraType.kind === 'compact' || cameraType.kind === 'phone' ||
            cameraType.kind === 'unknown' || cameraType.kind === 'scanner' ) ) return null;
        var feq = parseFloat( exifNumber( meta.FocalLengthIn35mmFilm || meta.FocalLengthIn35mmFormat || meta.FocalLength35efl || '', 1 ) );
        var freal = parseFloat( exifNumber( meta.FocalLength || '', 1 ) );
        var spec = sensorSpecs( cameraType, model, make );
        // Insufficient / unusable metadata → no flag (missing or zero ⇒ no warning).
        if ( !( feq > 0 ) || !( freal > 0 ) || !spec || !spec.crop || spec.approx ) return null;
        var baseCrop = spec.crop;
        var extra = ( feq / freal ) / baseCrop;          // multiplier beyond the base crop
        // Equiv at/below the base crop (incl. EXIF rounding and focal reducers) is fine.
        if ( extra <= 1.10 ) return null;
        // Above ~2.5× the base crop is almost always a small-sensor compact/bridge
        // whose true crop we cannot know (classifyCamera mislabels many as
        // mirrorless and sensorSpecs then guesses ×1–×2), NOT an ILC crop mode
        // (the largest, m4/3 + 2× digital TC, lands ≈2.0). Skipping avoids the
        // false positives; the trade-off is we don't flag a confirmed-FF body with
        // grossly edited EXIF, which is rare and ambiguous with a compact anyway.
        if ( extra > 2.5 ) return null;

        var brand = brandOf( make ) || brandOf( model ) || 'default';
        var pick = function ( tbl ) { return ( tbl[ brand ] && tbl[ brand ].length ) ? tbl[ brand ] : tbl[ 'default' ]; };
        var TOL_REL = 0.10, TOL_ABS = 5;                 // ≥5 mm or 10% (allows 312→320 rounding)
        var matches = function ( mult ) {
            var expEq = freal * baseCrop * mult;
            return Math.abs( feq - expEq ) <= Math.max( TOL_ABS, TOL_REL * expEq );
        };

        // Auxiliary signals.
        var dz = parseFloat( exifNumber( meta.DigitalZoomRatio || '', 3 ) );
        var hasDz = dz > 1.01;
        var makerCrop = !!( meta.CropMode || meta.CropHiSpeed || meta.HighSpeedCrop ||
            meta.DXCrop || meta.AutoDXCrop || meta.SensorCrop );
        var resExtra = null;                             // crop inferred from reduced output resolution
        var camDb = expectedMpForCamera( make, model );
        var nd = camDb ? nativeDimensionsFor( camDb, cameraType ) : null;
        var imgLong = imageinfo ? Math.max( imageinfo.width || 0, imageinfo.height || 0 ) : 0;
        if ( nd && nd.long && imgLong ) {
            var rf = nd.long / imgLong;
            if ( rf > 1.05 ) resExtra = rf;              // output smaller than native → possible crop
        }
        var resCorroborates = !!( resExtra && Math.abs( resExtra - extra ) <= Math.max( 0.3, 0.18 * extra ) );

        // 1) A declared digital zoom that explains it → consistent, no flag.
        if ( hasDz && Math.abs( extra - dz ) <= Math.max( 0.1, TOL_REL * dz ) ) return null;
        // 2) A hardware crop mode this body offers → OK (silent) if a maker-note or
        //    the output resolution confirms it, else INFO.
        var hw = pick( CROP_MODE_FACTORS.hardware );
        for ( var i = 0; i < hw.length; i++ ) {
            if ( matches( hw[ i ] ) ) {
                if ( makerCrop || resCorroborates ) return null;
                return { level: 'info', name: 'EXIF focal-length vs sensor crop',
                    note: 'The 35mm-equivalent (' + feq.toFixed( 0 ) + 'mm) is ≈×' + extra.toFixed( 2 ) +
                        ' the base sensor crop (×' + baseCrop + '), consistent with an in-camera crop mode (≈' + hw[ i ] + '×, a 1.3×/DX/APS-C crop or video crop) rather than an error. No crop-mode EXIF field is present to confirm it, so this is informational.' };
            }
        }
        // 3) A digital teleconverter (≈1.4×/2×) ONLY if corroborated.
        var dig = pick( CROP_MODE_FACTORS.digital );
        for ( var k = 0; k < dig.length; k++ ) {
            if ( matches( dig[ k ] ) && ( hasDz || resCorroborates ) ) {
                return { level: 'info', name: 'EXIF focal-length vs sensor crop',
                    note: 'The 35mm-equivalent (' + feq.toFixed( 0 ) + 'mm) matches a ≈' + dig[ k ] + '× digital teleconverter / crop on top of the base sensor crop, corroborated by ' +
                        ( hasDz ? 'the DigitalZoomRatio tag' : 'the reduced output resolution' ) + '. Informational.' };
            }
        }
        // 4) Output resolution alone implies a crop of about this factor → INFO.
        if ( resCorroborates ) {
            return { level: 'info', name: 'EXIF focal-length vs sensor crop',
                note: 'The 35mm-equivalent implies a ≈×' + extra.toFixed( 2 ) + ' crop and the output resolution is reduced by about the same factor, so an in-camera crop is plausible. Informational.' };
        }
        // 5) Nothing plausible explains it → WARNING.
        return { level: 'warn', name: 'EXIF focal-length inconsistency',
            note: 'The 35mm-equivalent focal length (' + feq.toFixed( 0 ) + 'mm vs ' + freal.toFixed( 0 ) +
                'mm actual) does not match the base sensor crop (×' + baseCrop + ') or any plausible in-camera crop / digital-zoom mode. ' +
                'This may be caused by an in-camera crop mode, digital zoom, video crop, or edited EXIF.' };
    }

    function exifQualityFlags( imageinfo, meta, cameraType, panorama ) {
        var flags = [];
        if ( !meta ) meta = {};
        var make = metaStr( meta.Make ).trim();
        var model = metaStr( meta.Model ).trim();
        // The sensor, when it is known rather than guessed (phones and unlisted
        // compacts are approximate): its size scales the ISO and focal rules below.
        var sensor = sensorSpecs( cameraType, model, make );
        var knownSensor = sensor && !sensor.approx ? sensor : null;

        // ISO. Noise follows the total light the sensor gathers, so the same ISO
        // is noisier on a smaller sensor: ISO 3200 on Micro 4/3 (a quarter of
        // the full-frame area) is about ISO 12800 on full frame. The thresholds
        // are full-frame ones, applied to that equivalent, but not below ISO
        // 400: a small sensor at its base ISO is doing the best it can.
        var iso = parseInt( meta.ISOSpeedRatings || meta.ISO || '', 10 );
        if ( !isNaN( iso ) && iso > 0 ) {
            var isoEq = knownSensor && iso >= 400 ? Math.round( iso * knownSensor.crop * knownSensor.crop / 100 ) * 100 : iso;
            var isoTxt = 'ISO ' + iso + ( isoEq !== iso ? ' on ' + aSensor( knownSensor.label ) + ' (about ISO ' + isoEq + ' full-frame equivalent in noise)' : '' );
            if ( isoEq >= 12800 ) flags.push( { level: 'warn', name: 'Very high ISO',
                note: isoTxt + '. Heavy luminance and chroma noise is almost certain at this sensitivity, check shadow areas at 100% for grain and colour blotches.' } );
            else if ( isoEq >= 6400 ) flags.push( { level: 'info', name: 'High ISO',
                note: isoTxt + '. Visible noise likely in shadows; sharpness may also drop slightly as in-camera NR kicks in.' } );
            else if ( isoEq >= 3200 ) flags.push( { level: 'info', name: 'Elevated ISO',
                note: isoTxt + '. Modern full-frame and APS-C bodies handle this cleanly; expect only mild grain.' } );
        }

        // Exposure / motion blur
        var exposureRaw = meta.ExposureTime || '';
        var expSec = parseExposure( exposureRaw );
        if ( expSec !== null ) {
            // Rational-safe: meta.FocalLength is an EXIF rational ("3000/10" =
            // 300mm); a bare parseFloat would read it as 3000mm and falsely
            // trip the reciprocal-rule motion-blur flag.
            // Canon never writes the 35 mm equivalent, so the raw focal length
            // stands in; on a crop body it must be scaled by the crop, or 250 mm
            // on an APS-C Canon (400 mm equivalent) would be held to 1/250 s.
            var focal35 = parseFloat( exifNumber( meta.FocalLengthIn35mmFilm || meta.FocalLengthIn35mmFormat || '', 0 ) );
            if ( !( focal35 > 0 ) ) {
                focal35 = parseFloat( exifNumber( meta.FocalLength || '', 1 ) );
                if ( focal35 > 0 && knownSensor ) focal35 = Math.round( focal35 * knownSensor.crop );
            }
            var reciprocal = focal35 > 0 ? 1 / focal35 : null;
            if ( expSec >= 1 ) {
                flags.push( { level: 'info', name: 'Long exposure',
                    note: 'Shutter ' + exposureRaw + 's (' + expSec.toFixed( 2 ) + 's), tripod or stabilised support implied. Look for unintended blur on moving elements (water, clouds, leaves).' } );
            } else if ( reciprocal && expSec > reciprocal * 2 ) {
                flags.push( {
                    level: 'warn', name: 'Possible motion blur',
                    note: 'Shutter ' + exposureRaw + 's at ' + focal35 + 'mm equivalent. Reciprocal rule says 1/' + Math.round( focal35 ) + 's is the safe hand-held floor, this exposure is about ' + ( expSec * focal35 ).toFixed( 1 ) + '× slower than that. Confirm with measured sharpness before flagging.'
                } );
            }
        }

        // AI / generative software
        var swStr = metaStr( meta.Software );
        var sw = swStr.toLowerCase();
        if ( /(adobe firefly|midjourney|dall.?e|stable diffusion|generative (?:fill|expand)|gen ?ai|ai image|leonardo\.?ai|ideogram|\bflux\.1|imagen|nightcafe|playground ?ai|bing image creator|invokeai|comfyui|automatic1111|fooocus)/i.test( sw ) ) {
            flags.push( { level: 'warn', name: 'Possible AI-generated',
                note: 'EXIF Software field contains "' + swStr + '", a known generative-AI tool. Verify the image is photographic, or disclose any AI fill / generative-expand in the description.' } );
        }
        // AI upscalers / super-resolution, relevant to undisclosed MP inflation
        // and heavy AI processing. Info-level (Topaz DeNoise etc. are commonly
        // accepted on FPs); the hard native-MP check catches real upscaling.
        else if ( /(topaz|gigapixel|photo ?ai|on1 resize|perfect resize|let.?s enhance|upscayl|real.?esrgan|bigjpg|remini|super ?resolution|ai ?clear)/i.test( sw ) ) {
            flags.push( { level: 'info', name: 'AI enhancement / upscaling software',
                note: 'EXIF Software is "' + swStr + '", an AI denoise/sharpen/upscale tool. Fine if used moderately; just confirm the image was not enlarged beyond the sensor\'s native resolution and that detail looks natural at 100%.' } );
        }

        // HDR / tone-mapped software
        if ( /(photomatix|aurora hdr|hdr efex|hdrtist|nik hdr|easyhdr|sns-hdr|machinery hdr|fusion hdr)/i.test( sw ) ) {
            flags.push( { level: 'info', name: 'HDR tone-mapping software',
                note: 'EXIF Software is "' + swStr + '", a tone-mapping tool. Declare HDR in the description with {{HDR}} so reviewers know the look is intentional.' } );
        }

        // JPEG compression heuristic (file size per megapixel).
        // Calibration sanity-check with real high-quality exports:
        //   • Lightroom Classic q≈85 sRGB:    250–450 KB/MP (typical for FP)
        //   • Photoshop "Save for web" q≈80: 150–300 KB/MP
        //   • Truly heavy / phone-grade comp:  <120 KB/MP (visible blocking)
        // Previous thresholds (<300 heavy, <500 moderate) gave false alarms on
        // normal pro-pipeline exports.
        var pixels = ( imageinfo.width || 0 ) * ( imageinfo.height || 0 );
        if ( /jpeg|jpg/i.test( imageinfo.mime || '' ) && pixels > 0 && imageinfo.size > 0 ) {
            var kbPerMp = ( imageinfo.size / 1024 ) / ( pixels / 1e6 );
            var fileSizeMb = ( imageinfo.size / 1048576 ).toFixed( 1 );
            if ( kbPerMp < 120 ) {
                flags.push( { level: 'warn', name: 'Heavy JPEG compression',
                    note: kbPerMp.toFixed( 0 ) + ' KB/MP (' + fileSizeMb + ' MB total for ' + ( pixels / 1e6 ).toFixed( 1 ) + ' MP). Typical FP exports land at 250–450 KB/MP; below 120 is phone-grade. Block-edge artefacts will likely show at 100% zoom on smooth gradients (skies, skin).' } );
            } else if ( kbPerMp < 200 ) {
                flags.push( { level: 'info', name: 'Moderate JPEG compression',
                    note: kbPerMp.toFixed( 0 ) + ' KB/MP (' + fileSizeMb + ' MB for ' + ( pixels / 1e6 ).toFixed( 1 ) + ' MP). Slightly leaner than a typical Lightroom q≈85 export (~250–450 KB/MP) but usually fine.' } );
            }
        }

        // EXIF stripped (no camera fields at all)
        var dtOrig = metaStr( meta.DateTimeOriginal || meta.DateTime ).trim();
        if ( !make && !model && !dtOrig ) {
            flags.push( { level: 'info', name: 'No EXIF metadata',
                note: 'No Make, Model, or capture date present. Common with scans, screenshots, web-saved images, or exports that strip metadata. Not a blocker, just makes provenance harder to verify.' } );
        }

        // Date sanity: DateTimeOriginal year vs camera release year.
        if ( dtOrig && ( make || model ) ) {
            var release = cameraReleaseYear( make, model );
            var ym = dtOrig.match( /^(\d{4})/ );
            if ( release && ym ) {
                var photoYear = parseInt( ym[ 1 ], 10 );
                if ( photoYear < release ) {
                    flags.push( { level: 'warn', name: 'Date predates camera',
                        note: 'EXIF DateTimeOriginal says ' + photoYear + ', but the ' + ( make + ' ' + model ).trim() + ' was released in ' + release + '. The EXIF was likely manipulated or simply wrong.' } );
                }
            }
        }

        // ── Make/Model brand mismatch (copied/spoofed EXIF) ──
        if ( make && model ) {
            var mkB = brandOf( make ), mdB = brandOf( model );
            // Only integrated-body consumer brands: medium-format systems
            // (Hasselblad/Phase One/Leaf/Sinar) and rebadges (Leica=Panasonic)
            // legitimately mix back/body brands, so they must NOT be flagged.
            var MAJORS = { canon: 1, nikon: 1, sony: 1, fujifilm: 1, panasonic: 1, olympus: 1, pentax: 1, apple: 1, samsung: 1, google: 1, xiaomi: 1 };
            if ( mkB && mdB && mkB !== mdB && MAJORS[ mkB ] && MAJORS[ mdB ] ) {
                flags.push( { level: 'warn', name: 'Make/Model brand mismatch',
                    note: 'EXIF Make "' + make + '" (' + mkB + ') and Model "' + model + '" (' + mdB + ') are different brands, usually metadata copied/spoofed from another file or edited. Treat the rest of the EXIF here with suspicion.' } );
            }
        }

        // ── EXIF date in the future / impossibly early ──
        var yMatch = dtOrig.match( /^(\d{4})/ );
        if ( yMatch ) {
            var py2 = parseInt( yMatch[ 1 ], 10 );
            var nowY = new Date().getUTCFullYear();
            if ( py2 > nowY ) {
                flags.push( { level: 'warn', name: 'EXIF date in the future',
                    note: 'EXIF DateTimeOriginal year is ' + py2 + ', in the future. The camera clock was wrong or the EXIF was edited.' } );
            } else if ( py2 < 1990 && ( make || model ) ) {
                flags.push( { level: 'warn', name: 'Implausible EXIF date',
                    note: 'EXIF DateTimeOriginal year ' + py2 + ' predates digital cameras like the ' + ( make + ' ' + model ).trim() + ', so the clock was wrong or the EXIF was edited.' } );
            }
        }

        // ── 35mm-equivalent vs sensor crop consistency (crop-mode aware) ──
        var freal = parseFloat( exifNumber( meta.FocalLength || '', 1 ) );
        var feqFlag = focalEquivConsistency( meta, imageinfo, make, model, cameraType );
        if ( feqFlag ) flags.push( feqFlag );

        // ── Lens / body mount sanity, INFO only, restricted to CLOSED mounts
        // (Canon RF, Nikon Z) that have no AF adapter from other systems, so a
        // native RF/Z lens on a foreign body is almost certainly spoofed EXIF.
        // Adaptable mounts (EF, F, E…) are NOT flagged (adapters are normal). ──
        var lensStr = metaStr( meta.LensModel || meta.Lens ).trim();
        if ( lensStr && ( make || model ) ) {
            var bodyBrand = brandOf( make ) || brandOf( model );
            if ( bodyBrand && bodyBrand !== 'canon' && /(?:^|[^a-z])RF[ -]?\d/i.test( lensStr ) ) {
                flags.push( { level: 'info', name: 'Lens/body mount mismatch',
                    note: 'EXIF lens "' + lensStr + '" looks like a Canon RF-mount lens, but the body reads as ' + bodyBrand + '. RF is a closed mount with no autofocus adapter from other systems, usually spoofed/edited lens EXIF. (Ignore if a rare adapter was genuinely used.)' } );
            } else if ( bodyBrand && bodyBrand !== 'nikon' && /nikkor\s*z\b/i.test( lensStr ) ) {
                flags.push( { level: 'info', name: 'Lens/body mount mismatch',
                    note: 'EXIF lens "' + lensStr + '" is a Nikon Z-mount lens, but the body reads as ' + bodyBrand + '. Z is a closed mount, usually spoofed/edited lens EXIF.' } );
            }
        }

        // ── Lens ↔ settings coherence (forensic, fires ONLY on the physically
        // impossible) ─────────────────────────────────────────────────────────
        // Parse the EXIF LensModel for its own limits (focal range, widest
        // aperture) and flag settings the NAMED lens cannot produce, a strong
        // metadata-authenticity signal. Conservative: generous teleconverter /
        // speed-booster margins, and skipped entirely when the lens string is
        // ambiguous or names a TC / focal reducer (which legitimately shift these).
        var fnum0 = ( meta.FNumber || meta.ApertureValue ) ? parseFloat( exifNumber( meta.FNumber || meta.ApertureValue, 2 ) ) : NaN;
        if ( lensStr && ( freal > 0 || ( !isNaN( fnum0 ) && fnum0 > 0 ) ) &&
            !/teleconv|extender|\bTC[- ]?\d|\b\d(?:\.\d)?x\b|speed ?booster|metabones|focal reducer|booster/i.test( lensStr ) ) {
            var lrM = lensStr.match( /(\d{1,4})\s*[-–]\s*(\d{1,4})\s*mm/ );
            var lpM = !lrM && lensStr.match( /(?:^|[^\d.])(\d{1,4})\s*mm/ );
            var lensLo = lrM ? parseFloat( lrM[ 1 ] ) : ( lpM ? parseFloat( lpM[ 1 ] ) : null );
            var lensHi = lrM ? parseFloat( lrM[ 2 ] ) : lensLo;
            // Aperture markers only: "f/2.8" or "1:2.8" (unambiguous), or a
            // space-bounded "F2.8" (Sony/Pentax style). NEVER a bare "F" glued to
            // a letter, that is a mount prefix ("EF24-70" → would misread f/24).
            var laM = lensStr.match( /(?:f\/|1:)\s*(\d{1,2}(?:\.\d)?)/i ) || lensStr.match( /(?:^|[\s(])F(\d{1,2}(?:\.\d)?)/ );
            var lensApWide = laM ? parseFloat( laM[ 1 ] ) : null;
            if ( lensLo && lensHi && lensLo >= 4 && lensHi <= 2000 && freal > 0 &&
                ( freal < lensLo * 0.9 || freal > lensHi * 2.1 ) ) {
                flags.push( { level: 'warn', name: 'Focal length outside lens range',
                    note: 'EXIF LensModel "' + lensStr + '" covers ' + ( lensLo === lensHi ? lensLo + 'mm' : lensLo + '–' + lensHi + 'mm' ) +
                        ', but FocalLength reads ' + freal.toFixed( 0 ) + 'mm, outside what this lens can produce (a teleconverter margin is already allowed). Usually a wrong lens tag or edited EXIF.' } );
            }
            if ( lensApWide && lensApWide >= 0.7 && lensApWide <= 45 && !isNaN( fnum0 ) && fnum0 > 0 &&
                fnum0 < lensApWide * 0.66 ) {
                flags.push( { level: 'warn', name: 'Aperture wider than the lens allows',
                    note: 'EXIF LensModel "' + lensStr + '" opens to f/' + lensApWide + ' at its widest, but FNumber reads f/' + fnum0 +
                        ', wider than the lens physically allows (a speed-booster margin is already allowed). Usually edited EXIF or a wrong lens tag.' } );
            }
        }

        // ── GPS "null island" (0,0) placeholder, INFO ──
        var gpsChk = getGpsInfo( meta );
        if ( gpsChk && Math.abs( gpsChk.lat ) < 0.0001 && Math.abs( gpsChk.lon ) < 0.0001 ) {
            flags.push( { level: 'info', name: 'GPS at 0°,0° (null island)',
                note: 'EXIF GPS is essentially 0°,0°, the "null island" in the Atlantic, a classic placeholder/garbage coordinate, not the real location. Remove or fix the GPS tag.' } );
        }

        // ── ISO / shutter beyond what the body can physically do (corrupt EXIF) ──
        var lim = cameraLimits( make, model );
        if ( lim ) {
            if ( !isNaN( iso ) && iso > 0 && iso > lim[ 0 ] * 8 ) {
                flags.push( { level: 'warn', name: 'Impossible ISO for this body',
                    note: 'EXIF ISO ' + iso + ' is far above the maximum the ' + ( make + ' ' + model ).trim() + ' can produce (native max ' + lim[ 0 ] + ', extended modes included), almost certainly corrupt or wrong-camera EXIF.' } );
            }
            if ( expSec !== null && expSec > 0 ) {
                var shDenom = Math.round( 1 / expSec );
                if ( shDenom > lim[ 1 ] * 1.06 ) {
                    flags.push( { level: 'warn', name: 'Shutter faster than the camera allows',
                        note: 'EXIF shutter 1/' + shDenom + 's is faster than the ' + ( make + ' ' + model ).trim() + '\'s fastest speed (1/' + lim[ 1 ] + 's, electronic shutter included). A camera cannot expose faster than its top shutter, the EXIF is corrupt, edited, or copied from a different body.' } );
                }
            }
        }

        // Diffraction limit (f/16+ on small sensors).
        // meta.FNumber is an EXIF rational ("28/10" = f/2.8); parseFloat alone
        // would read "28/10" as 28, mislabelling f/2.8 as f/28 and firing a
        // bogus diffraction warning. Parse the rational via exifNumber() (the
        // same helper the capabilities readout near line ~7897 already uses).
        var fnum = ( meta.FNumber || meta.ApertureValue )
            ? parseFloat( exifNumber( meta.FNumber || meta.ApertureValue, 2 ) ) : NaN;
        // From the pixel pitch when the sensor and its megapixels are known
        // (a 61 MP full frame softens by f/15, a 24 MP one only past f/22);
        // otherwise the fixed thresholds by sensor class below.
        var diff = diffractionApertures( knownSensor, expectedMpForCamera( make, model ) );
        if ( !isNaN( fnum ) && fnum > 0 && diff && fnum >= diff.visible ) {
            flags.push( { level: 'info', name: 'Diffraction-limited aperture',
                note: 'f/' + fnum + ' on ' + aSensor( knownSensor.label ) + ' with ' + diff.pitch.toFixed( 2 ) + ' µm pixels: diffraction starts to soften fine detail near f/' + fNumTxt( diff.onset ) +
                    ' and is visible at 100% from about f/' + fNumTxt( diff.visible ) + '. For maximum sharpness next time stay near f/' + fNumTxt( diff.onset ) + ', or stop down only as far as the depth of field needs.' } );
        } else if ( !isNaN( fnum ) && fnum > 0 && cameraType && !diff ) {
            var diffThresh = 22; // FF: f/22 starts to diffract
            if ( cameraType.kind === 'phone' || cameraType.kind === 'compact' ) diffThresh = 8;
            else if ( /^m43|olympus|panasonic/i.test( ( make + ' ' + model ) ) ) diffThresh = 11;
            else if ( /fujifilm|x-t|x-h|x-pro|x100/i.test( ( make + ' ' + model ) ) ) diffThresh = 16; // APS-C
            else if ( /eos r7|eos m|eos \d{2,3}d|d3|d5|d7/i.test( ( make + ' ' + model ) ) ) diffThresh = 16; // APS-C
            if ( fnum >= diffThresh ) {
                var sensorHint = cameraType.kind === 'phone' ? 'phone-sized sensor'
                    : cameraType.kind === 'compact' ? 'small compact sensor'
                    : /m43|olympus|panasonic/i.test( make + ' ' + model ) ? 'Four Thirds sensor'
                    : /fujifilm|x-t|x-h|x-pro|x100|eos r7|eos m|eos \d{2,3}d|d3|d5|d7/i.test( make + ' ' + model ) ? 'APS-C sensor'
                    : 'full-frame sensor';
                flags.push( { level: 'info', name: 'Diffraction-limited aperture',
                    note: 'f/' + fnum + ' on a ' + sensorHint + ' (diffraction softens detail beyond f/' + diffThresh + '). For maximum sharpness next time consider f/' + ( diffThresh - 3 ) + '–f/' + ( diffThresh - 1 ) + '.' } );
            }
        }

        // Color space (not sRGB)
        var cs = parseInt( meta.ColorSpace || '', 10 );
        if ( !isNaN( cs ) && cs !== 1 ) {
            var csLabel = cs === 2 ? 'Adobe RGB' : ( cs === 65535 ? 'Uncalibrated' : 'unusual (' + cs + ')' );
            flags.push( { level: 'info', name: 'Non-sRGB color space',
                note: 'Color space tagged as ' + csLabel + ' (EXIF value ' + cs + '). Most browsers will render this with muted, washed-out colours unless converted to sRGB before upload.' } );
        }

        // Aspect ratio / heavy crop. Skip the "Panorama aspect ratio" info if a
        // higher-confidence "Stitched panorama" check was already created, it
        // would be redundant. Skip "Cropped aspect ratio" for panoramas (they
        // are inherently wide; comparison to camera native AR doesn't apply).
        var isHighConfPanorama = panorama && panorama.confidence === 'high';
        if ( imageinfo.width && imageinfo.height && !isHighConfPanorama && !( cameraType && cameraType.kind === 'linescan' ) ) {
            var ar = Math.max( imageinfo.width, imageinfo.height ) / Math.min( imageinfo.width, imageinfo.height );
            if ( ar >= 2.2 ) {
                flags.push( { level: 'info', name: 'Panorama aspect ratio',
                    note: ar.toFixed( 2 ) + ':1 aspect (' + imageinfo.width + '×' + imageinfo.height + '), wide enough to suggest a stitched panorama, but no panorama EXIF signature was found. Could be in-camera sweep mode or a wide crop from a single frame.' } );
            } else if ( ar < 1.1 && ar > 1 ) {
                flags.push( { level: 'info', name: 'Near-square crop',
                    note: ar.toFixed( 2 ) + ':1 (' + imageinfo.width + '×' + imageinfo.height + '), almost square. No major sensor uses this aspect natively, so the frame was almost certainly cropped to a square-ish composition.' } );
            } else if ( cameraType && ( cameraType.kind === 'dslr' || cameraType.kind === 'mirrorless' || cameraType.kind === 'mediumformat' ) ) {
                // Compare against camera's known native aspect (4:3 for M4/3 & MF,
                // 3:2 for full-frame/APS-C). Only flag when image AR is far from
                // BOTH 3:2 and 4:3 (i.e. clearly cropped, not just choosing the
                // other standard aspect). Excludes near-square (handled above).
                var nat = typeof cameraType.aspect === 'number' ? cameraType.aspect : 1.5;
                var off3_2 = Math.abs( ar - 1.5 );
                var off4_3 = Math.abs( ar - 1.333 );
                var offNat = Math.abs( ar - nat );
                if ( offNat > 0.07 && off3_2 > 0.07 && off4_3 > 0.07 && ar > 1.1 && ar < 1.45 ) {
                    flags.push( { level: 'info', name: 'Cropped aspect ratio',
                        note: 'Image is ' + ar.toFixed( 2 ) + ':1 (' + imageinfo.width + '×' + imageinfo.height + '), but ' + ( make + ' ' + model ).trim() + ' shoots ' + nat.toFixed( 2 ) + ':1 natively. The mismatch indicates the frame was cropped after capture.' } );
                }
            }
        }

        return flags;
    }

    // Parse GPS lat/lon from EXIF. Commons returns values as numeric arrays
    // or as strings depending on the metadata format.

    function getGpsInfo( meta ) {
        if ( !meta ) return null;
        var lat = parseGpsCoord( meta.GPSLatitude );
        var lon = parseGpsCoord( meta.GPSLongitude );
        if ( lat === null || lon === null ) return null;
        var latRef = ( meta.GPSLatitudeRef || 'N' ).charAt( 0 ).toUpperCase();
        var lonRef = ( meta.GPSLongitudeRef || 'E' ).charAt( 0 ).toUpperCase();
        if ( latRef === 'S' ) lat = -lat;
        if ( lonRef === 'W' ) lon = -lon;
        // Cameras that never got a fix write 0/0, which is a point in the Gulf
        // of Guinea. Rendering it as a location put a confident coordinate pill
        // on the nomination and sent the reverse geocoder looking for articles
        // there. Out-of-range and non-finite values come from corrupt rationals
        // and are no more usable.
        if ( !isFinite( lat ) || !isFinite( lon ) ) return null;
        if ( lat === 0 && lon === 0 ) return null;
        if ( Math.abs( lat ) > 90 || Math.abs( lon ) > 180 ) return null;
        return { lat: lat, lon: lon };
    }


    function parseGpsCoord( v ) {
        if ( v === null || v === undefined ) return null;
        if ( typeof v === 'number' ) return v;
        // String forms: "55/1, 30/1, 0/1" (dms fractions) or "55.5083" or "55 deg 30' 30.0\""
        var s = String( v );
        if ( /^-?\d+(\.\d+)?$/.test( s ) ) return parseFloat( s );
        // DMS fractions: split by comma
        var parts = s.split( /,/ );
        if ( parts.length === 3 ) {
            var nums = parts.map( function ( p ) {
                var f = p.trim().split( '/' );
                if ( f.length === 2 ) return parseFloat( f[ 0 ] ) / parseFloat( f[ 1 ] );
                return parseFloat( p );
            } );
            if ( nums.every( function ( n ) { return !isNaN( n ) && isFinite( n ); } ) ) {
                return nums[ 0 ] + nums[ 1 ] / 60 + nums[ 2 ] / 3600;
            }
        }
        // One or two rationals: "33/1" for a whole degree, "33/1, 30/1" for
        // degrees and minutes. Some tools write these instead of the full
        // three-part form, and returning null for them dropped the location
        // from the file entirely.
        if ( parts.length === 1 || parts.length === 2 ) {
            var vals = parts.map( function ( p ) {
                var f = p.trim().split( '/' );
                if ( f.length === 2 ) return parseFloat( f[ 0 ] ) / parseFloat( f[ 1 ] );
                return parseFloat( p );
            } );
            if ( vals.every( function ( n ) { return !isNaN( n ) && isFinite( n ); } ) ) {
                return vals.length === 1 ? vals[ 0 ] : vals[ 0 ] + vals[ 1 ] / 60;
            }
        }
        return null;
    }


    function parseExposure( s ) {
        if ( !s ) return null;
        s = s.toString();
        // Format "1/250" or "0.004"
        if ( s.indexOf( '/' ) >= 0 ) {
            var parts = s.split( '/' );
            var num = parseFloat( parts[ 0 ] );
            var den = parseFloat( parts[ 1 ] );
            if ( den === 0 || isNaN( num ) || isNaN( den ) ) return null;
            return num / den;
        }
        var v = parseFloat( s );
        return isNaN( v ) ? null : v;
    }


    function runChecks( title, imageinfo, wt, cats ) {
        var pixels = ( imageinfo.width || 0 ) * ( imageinfo.height || 0 );
        var isVector = ( imageinfo.mime || '' ).indexOf( 'svg' ) >= 0;
        var hasInformation = /\{\{\s*Information\b/i.test( wt ) || /\{\{\s*Artwork\b/i.test( wt ) || /\{\{\s*Art Photo\b/i.test( wt );
        var hasDescription = /\|\s*[Dd]escription\s*=\s*[^\n|][^\n|]/.test( wt );
        var hasSource = /\|\s*[Ss]ource\s*=\s*[^\n|][^\n|]/.test( wt );
        var hasAuthor = /\|\s*(?:[Aa]uthor|[Aa]rtist|[Pp]hotographer)\s*=\s*[^\n|][^\n|]/.test( wt );
        var hasDate = /\|\s*[Dd]ate\s*=\s*[^\n|][^\n|]/.test( wt );
        // Wikidata-backed fallbacks: when a file uses {{Artwork|wikidata=Qxxx}},
        // {{Wikidata Infobox}}, or {{Information field|name=…|wikidata=Qxxx}},
        // the Information / Artwork field columns can legitimately be blank on
        // the wikitext because they pull from the linked Wikidata item at parse
        // time. Treat any of these as supplying author / date / source so the
        // template-fed FP candidates aren't false-flagged.
        var hasWikidataBackedTpl = /\{\{\s*Artwork\b[^}]*\|\s*wikidata\s*=\s*Q\d+/i.test( wt ) ||
            /\{\{\s*(?:Wikidata Infobox|Information field)\b[^}]*\|\s*wikidata\s*=\s*Q\d+/i.test( wt ) ||
            /\|\s*wikidata\s*=\s*Q\d+\s*(?:\||\})/i.test( wt );
        // MediaInfo statements (passed in as imageinfo.__mediaInfoStatements
        // when the caller has them). P170 = creator, P571 = inception date,
        // P7482 = source of file. Any present statement satisfies the
        // corresponding field check.
        var miStatements = ( imageinfo && imageinfo.__mediaInfoStatements ) || {};
        function miHas( pid ) { return !!( miStatements[ pid ] && miStatements[ pid ].length ); }
        if ( !hasAuthor && ( hasWikidataBackedTpl || miHas( 'P170' ) ) ) hasAuthor = true;
        if ( !hasDate && ( hasWikidataBackedTpl || miHas( 'P571' ) ) ) hasDate = true;
        if ( !hasSource && ( hasWikidataBackedTpl || miHas( 'P7482' ) ) ) hasSource = true;
        if ( !hasDescription && hasWikidataBackedTpl ) hasDescription = true;
        var META_RE = new RegExp( [
            // Attribution/authorship (any user name after "by")
            ' by [A-ZА-ЯÀ-Ý][^,]*$',
            '^(Files|Pictures|Photographs|Images|Media|Photos) by ',
            // Per-user authorship/upload
            '^Files (?:uploaded|created) by ',
            '^Self-(?:published|portraits?)',
            '^Personal (?:pictures|photographs|files|images) of ',
            // Assessment / project meta
            '^Featured (?:pictures?|photographs?|media)\\b',
            '^Quality images?\\b',
            '^Valued images?\\b',
            '\\bcandidates? for featured\\b',
            '\\bpictures? featured on ',
            '^Picture of the (?:day|year)',
            '^Pictures of the (?:day|year)',
            // Maintenance / housekeeping
            '^Pages using ',
            '^Files (?:needing|with|using|not |from Flickr|from )',
            '^Media (?:needing|uploaded) ',
            '^Retouched (?:pictures|images)',
            '^Restored (?:pictures|images)',
            // Camera/lens specifics
            '^Taken with ',
            '^Camera (?:Make|Model)',
            // Wiki contest cats
            '^Wikipedia takes',
            '^Wiki Loves',
            '\\bWLM \\d',
            '\\bWLE \\d',
            // Date archives
            '^\\d{4}-\\d{2}-\\d{2}\\b',
            '^\\d{4} in ',
            '^\\d{4} photographs',
            '\\bphotographs taken on \\d',
            // Other meta
            '^Categor(?:y|ies) ',
            '^Files supported by ',
            '^Featured pictures supported',
            '\\bin the public domain$',
            '^Photographs of (?:paintings?|sculptures?) by ',
            '^Photographs by '
        ].join( '|' ), 'i' );
        var topicalCats = cats.filter( function ( c ) { return !META_RE.test( c ); } );
        var hasGfdl = /\{\{\s*(GFDL|gfdl)\b/.test( wt ) && !/\{\{\s*(cc-|CC-|self|own|PD-)/i.test( wt );

        // ─── Per-field value extraction for personalized check notes ─────────
        // Pulls the raw text out of |description=, |author=, |source=, |date=
        // so the readiness notes can quote what the file actually says instead
        // of stating "populated".
        function tplFieldVal( field ) {
            var re = new RegExp( '\\|\\s*' + field + '\\s*=\\s*([^\\n|][^\\n]*)', 'i' );
            var m = wt.match( re );
            if ( !m ) return '';
            var v = m[ 1 ].trim();
            // Unwrap {{en|...}}, {{es|...}} and similar lang containers
            v = v.replace( /\{\{\s*(?:lang\|)?[a-z]{2,3}\s*\|\s*1?\s*=?\s*([^}|]*)\s*[^}]*\}\}/gi, '$1' );
            // Strip remaining templates and HTML
            v = v.replace( /\{\{[^}]*\}\}/g, '' ).replace( /<[^>]+>/g, '' );
            // Flatten wiki-links: [[a|b]] → b, [[a]] → a
            v = v.replace( /\[\[[^\]|]*\|([^\]]+)\]\]/g, '$1' ).replace( /\[\[([^\]]+)\]\]/g, '$1' );
            return v.replace( /\s+/g, ' ' ).trim();
        }
        function clip( s, n ) {
            if ( !s ) return '';
            return s.length > n ? s.slice( 0, n - 1 ) + '…' : s;
        }
        var descVal = tplFieldVal( 'description' );
        var sourceVal = tplFieldVal( 'source' );
        var authorVal = tplFieldVal( 'author' ) || tplFieldVal( 'photographer' ) || tplFieldVal( 'artist' );
        var dateVal = tplFieldVal( 'date' );
        // License tags actually present in the wikitext
        var licMatches = wt.match( /\{\{\s*(cc-[^|}\s]+|Cc-[^|}\s]+|PD-[^|}\s]+|self|GFDL[^|}\s]*|Self|FAL|Free Art License)/g ) || [];
        var licenseTags = licMatches.map( function ( s ) { return s.replace( /^\{\{\s*/, '' ); } );
        var licenseTagsUniq = [];
        licenseTags.forEach( function ( t ) { if ( licenseTagsUniq.indexOf( t ) === -1 ) licenseTagsUniq.push( t ); } );
        var licenseStr = licenseTagsUniq.slice( 0, 3 ).join( ', ' );

        // Camera-native resolution check
        var meta = {};
        ( imageinfo.commonmetadata || [] ).forEach( function ( m ) { meta[ m.name ] = m.value; } );
        var make = metaStr( meta.Make ).trim();
        var model = metaStr( meta.Model ).trim();
        var camera = expectedMpForCamera( make, model );
        var cameraType = classifyCamera( make, model, meta );
        var panorama = detectPanorama( imageinfo, camera, meta, wt );
        var focusStack = detectFocusStack( meta, wt );
        var hdr = detectHdr( meta, wt );
        var sizeCheck = null;
        if ( cameraType && cameraType.kind === 'linescan' ) {
            // A line-scan image is long by design: one side is the sensor line,
            // the other the scan duration, so there is no native frame to match.
            sizeCheck = { name: 'Line-scan camera', pass: true,
                note: 'EXIF device "' + ( make + ' ' + model ).trim() + '" is a line-scan camera: a single row of pixels records the subject as it moves past, so one side of the image is the sensor line (' +
                    Math.min( imageinfo.width || 0, imageinfo.height || 0 ) + ' px here) and the other is set by how long the scan ran. The native-resolution, panorama and crop checks do not apply. ' +
                    'Judge the scan itself: the subject moving at an even speed (no stretched or squashed parts), a clean background without banding, and sharp detail along the line.' };
        } else if ( panorama && panorama.confidence === 'high' ) {
            // Panorama detected → camera-native math doesn't apply (image is
            // larger than a single frame). Report it as panorama instead.
            var pNote = 'Image is a stitched panorama' +
                ( panorama.estFrames ? ' (~' + panorama.estFrames + ' source frames)' : '' ) +
                ( panorama.aspect ? ', aspect ' + panorama.aspect.toFixed( 2 ) + ':1, ' : ', ' ) +
                ( pixels / 1e6 ).toFixed( 1 ) + ' MP total' +
                ( camera ? ' (single-frame EXIF = ' + camera.name + ', ' + camera.mp + ' MP)' : '' ) + '. ' +
                'Signals: ' + panorama.signalsTxt + '. ' +
                'For panoramas, ignore the usual native-MP check; instead look for stitching seams, exposure mismatch between panels, ' +
                'and projection-induced distortion. Single-frame EXIF (ISO, shutter, aperture) only reflects one source image.';
            sizeCheck = { name: 'Stitched panorama', pass: true, note: pNote, __panorama: panorama };
        } else if ( camera && pixels > 0 ) {
            var actualMp = pixels / 1e6;
            var ratio = actualMp / camera.mp;
            // Phones and drones with quad-Bayer sensors save a pixel-binned file
            // by default (12 MP from 48 MP); below the full size, compare with the
            // nearest binned output at or above the file instead.
            var binnedMp = null;
            if ( ratio < 0.9 ) {
                binnedOutputsMp( camera, cameraType, make ).sort( function ( a, b ) { return a - b; } ).some( function ( b ) {
                    if ( actualMp <= b * 1.15 ) { binnedMp = b; return true; }
                    return false;
                } );
            }
            var nativeDims = nativeDimensionsFor( binnedMp ? { mp: binnedMp } : camera, cameraType );
            var crop = cropAnalysis( imageinfo, nativeDims );
            // A high-confidence panorama is already handled in the earlier
            // branch. Reaching this branch means: no panorama template, no
            // panorama EXIF signature. If the image is still bigger than the
            // sensor's native MP, that's a red flag (AI upscaling / undisclosed
            // stitch / wrong camera DB entry). Focus-stacks and HDR don't
            // increase pixel count, so we don't need to exempt them.
            var pass, note;
            if ( camera.highResMp && actualMp > camera.mp * 1.15 && actualMp <= camera.highResMp * 1.12 ) {
                // In-spec sensor-shift / pixel-shift high-res capture, legitimately
                // larger than the single-frame sensor MP, so NOT upscaling or stitching.
                pass = true;
                note = actualMp.toFixed( 1 ) + ' MP from a ' + camera.mp + ' MP ' + camera.name +
                    '. This body has a sensor-shift high-resolution mode (Olympus/OM High Res Shot, ' +
                    'Panasonic High Resolution, or Sony/Fujifilm/Nikon Pixel Shift) that composites a single ' +
                    'image up to ~' + camera.highResMp + ' MP, so ' + actualMp.toFixed( 1 ) + ' MP is consistent ' +
                    'with high-res mode, not AI upscaling or undisclosed stitching. (Single-frame sensor = ' + camera.mp + ' MP.)';
            } else if ( ratio >= 0.9 && ratio <= 1.15 ) {
                pass = true;
                note = 'Image is at full resolution: ' + actualMp.toFixed( 1 ) + ' MP from a ' + camera.mp + ' MP ' + camera.name +
                    ', which is ' + ( ratio * 100 ).toFixed( 0 ) + '% of native.';
            } else if ( binnedMp && actualMp >= binnedMp * 0.9 ) {
                pass = true;
                note = 'Image is at full resolution for the camera\'s pixel-binned mode: ' + actualMp.toFixed( 1 ) + ' MP from a ' + camera.mp + ' MP ' + camera.name +
                    ', whose sensor merges neighbouring pixels into a ' + ( Math.round( binnedMp * 10 ) / 10 ) + ' MP file by default. Not a crop or a downsized export.';
            } else if ( binnedMp ) {
                pass = false;
                note = actualMp.toFixed( 1 ) + ' MP from a ' + camera.mp + ' MP ' + camera.name + ', which is ' + ( actualMp / binnedMp * 100 ).toFixed( 0 ) + '% of its ' + ( Math.round( binnedMp * 10 ) / 10 ) +
                    ' MP pixel-binned output (the default file of this sensor). Likely cropped or exported below native. Check sharpness and crop direction.';
            } else if ( ratio > 1.15 ) {
                pass = false;
                note = actualMp.toFixed( 1 ) + ' MP from a ' + camera.mp + ' MP ' + camera.name +
                    ', which is ' + ( ratio * 100 ).toFixed( 0 ) + '% of native. That is about ' + ( actualMp - camera.mp ).toFixed( 1 ) + ' MP more than the sensor can deliver. ' +
                    'No panorama template is in the description and no panorama EXIF signature is present. Typical causes are AI or interpolated upscaling (Topaz, Lightroom Super Resolution, Photoshop Preserve Details 2.0), undisclosed stitching, or a wrong camera DB entry. ' +
                    'If this is actually a panorama, add {{Panorama}} or {{Stitch}} to the description so the check exempts it.';
            } else {
                pass = false;
                note = actualMp.toFixed( 1 ) + ' MP from a ' + camera.mp + ' MP ' + camera.name +
                    ', which is ' + ( ratio * 100 ).toFixed( 0 ) + '% of native pixels. Likely cropped or exported below native. Check sharpness and crop direction.';
            }
            sizeCheck = { name: 'Native camera resolution', pass: pass, note: note,
                __ratio: ratio, __camera: camera, __crop: crop, __nativeDims: nativeDims };
        } else if ( cameraType && cameraType.kind === 'scanner' ) {
            sizeCheck = { name: 'Digitized by scanner', pass: true,
                note: 'EXIF device "' + ( make + ' ' + model ).trim() + '" is a flatbed/repro scanner. Its output resolution is set by scan area × dpi, not a fixed sensor, so the native-MP, diffraction and depth-of-field checks do not apply. Judge it as a reproduction: even illumination, no skew/keystone, full tonal range, no moiré.' };
        } else if ( make || model ) {
            sizeCheck = { name: 'Native camera resolution', pass: true,
                note: 'The camera "' + ( make + ' ' + model ).trim() + '" is not in the local DB, so the image cannot be compared against the sensor\'s native MP.' };
        }

        // EXIF quality flags + genre-aware technique flags (category-derived genre
        // vs the settings real FPs of that genre use).
        var qualityFlags = exifQualityFlags( imageinfo, meta, cameraType, panorama );
        var __genre = genreForImage( imageinfo, wt, cats );
        if ( __genre ) qualityFlags = qualityFlags.concat( genreTechniqueFlags( __genre, meta ) );
        var gps = getGpsInfo( meta );
        var wtGps = extractWikitextLocation( wt );
        var locationWithheld = /\{\{\s*(?:Location[ _]withheld|Location[ _]estimated|Location[ _]possible)\b/i.test( wt );

        // Camera info missing in BOTH EXIF and description (for own-work claims).
        var make = metaStr( meta.Make ).trim();
        var model = metaStr( meta.Model ).trim();
        var dtOrig = metaStr( meta.DateTimeOriginal || meta.DateTime ).trim();
        var ownWork = /\{\{\s*own\b/i.test( wt ) || /\{\{\s*self\s*\|/i.test( wt );
        var cameraMentionRe = /\b(Canon|Nikon|Sony|Fujifilm|Fuji|Leica|Panasonic|Lumix|Olympus|OM[ -]System|Pentax|Hasselblad|Phase[ -]One|Sigma|Ricoh|GoPro|DJI|Mavic|Phantom|iPhone|Google Pixel|Samsung Galaxy|Huawei|Xiaomi|OnePlus|Kodak|Polaroid|Mamiya|EOS\s?[A-Z\d-]+|ILCE[ -]?\d|NIKON\s?Z|D8[1-5]\d|D7\d\d|X-?T\d|X-?H\d|X-?Pro\d|GFX\s?\d|X100|RX1|RX10|RX100)\b/i;
        var noExifCamera = !make && !model && !dtOrig;
        var descMentionsCamera = cameraMentionRe.test( wt );
        var cameraInfoCheck = null;
        if ( ownWork && noExifCamera && !descMentionsCamera ) {
            cameraInfoCheck = { name: 'No camera info', pass: true,
                note: 'No EXIF Make/Model/Date and the description names no camera. Often a privacy-stripped export, FPC does not require camera EXIF for own work, so this is not a defect, just harder-to-verify provenance.' };
        } else if ( noExifCamera && !descMentionsCamera ) {
            cameraInfoCheck = { name: 'No camera info', pass: true,
                note: 'EXIF is stripped and the description does not mention a camera. This is acceptable if the file is a scan, historical work, or derivative.' };
        }

        var checks = [
            { name: 'Resolution ≥ 2 MP (or SVG)',
              pass: isVector || pixels >= 2e6,
              note: isVector
                ? 'SVG vector graphic, resolution-independent, the 2 MP minimum doesn\'t apply.'
                : ( pixels >= 2e6
                    ? ( pixels / 1e6 ).toFixed( 1 ) + ' MP (' + ( imageinfo.width || '?' ) + '×' + ( imageinfo.height || '?' ) + '), comfortably above FP\'s 2 MP floor.'
                    : 'Only ' + ( pixels / 1e6 ).toFixed( 1 ) + ' MP (' + ( imageinfo.width || '?' ) + '×' + ( imageinfo.height || '?' ) + '). FP requires at least 2 MP.' ) },
            { name: 'Information, Artwork, or Art Photo template',
              pass: hasInformation,
              note: hasInformation
                ? ( /\{\{\s*Artwork\b/i.test( wt ) ? '{{Artwork}}' : ( /\{\{\s*Art Photo\b/i.test( wt ) ? '{{Art Photo}}' : '{{Information}}' ) ) + ' template detected.'
                : 'No {{Information}}, {{Artwork}} or {{Art Photo}} template found in the wikitext. One is required so reviewers can see the fields they\'re evaluating.' },
            { name: 'Description field populated',
              pass: hasDescription,
              note: hasDescription
                ? ( descVal ? '“' + clip( descVal, 110 ) + '”'
                    : ( hasWikidataBackedTpl ? 'Description is pulled from a linked Wikidata item (wikitext field is blank).' : 'Description is filled.' ) )
                : 'The description= field is empty or missing, add at least a one-sentence summary of what the image shows.' },
            { name: 'Source field populated',
              pass: hasSource,
              note: hasSource
                ? ( sourceVal ? 'Source: ' + clip( sourceVal, 80 )
                    : ( miHas( 'P7482' ) ? 'Source supplied via MediaInfo statement (P7482).'
                        : ( hasWikidataBackedTpl ? 'Source pulled from linked Wikidata item.' : 'Source is filled.' ) ) )
                : 'The source= field is empty or missing. For own work say "{{own}}"; for external add a verifiable URL or institution.' },
            { name: 'Author or photographer field',
              pass: hasAuthor,
              note: hasAuthor
                ? ( authorVal ? 'Author: ' + clip( authorVal, 80 )
                    : ( miHas( 'P170' ) ? 'Author supplied via MediaInfo creator statement (P170).'
                        : ( hasWikidataBackedTpl ? 'Author pulled from linked Wikidata item.' : 'Author field is filled.' ) ) )
                : 'Neither author=, photographer= nor artist= is populated. Reviewers need to know who shot/created the image.' },
            { name: 'Date field',
              pass: hasDate,
              note: hasDate
                ? ( dateVal ? 'Date: ' + clip( dateVal, 60 )
                    : ( miHas( 'P571' ) ? 'Date supplied via MediaInfo inception statement (P571).'
                        : ( hasWikidataBackedTpl ? 'Date pulled from linked Wikidata item.' : 'Date is filled.' ) ) )
                : 'The date= field is missing. Add the capture date (yyyy-mm-dd) or at least the year.' },
            { name: 'Has topical categories (excluding meta)',
              pass: topicalCats.length >= 1,
              note: topicalCats.length === 0
                ? 'No topical (subject) categories, only meta/maintenance cats. Add at least one category describing what the image is about.'
                : topicalCats.length + ' topical categor' + ( topicalCats.length === 1 ? 'y' : 'ies' ) + ': ' +
                    topicalCats.slice( 0, 3 ).map( function ( c ) { return c.replace( /^Category:/, '' ); } ).join( ', ' ) +
                    ( topicalCats.length > 3 ? ' (+' + ( topicalCats.length - 3 ) + ' more)' : '' ) + '.' },
            { name: 'License is not GFDL-only',
              pass: !hasGfdl,
              note: hasGfdl
                ? 'Only GFDL is declared (no CC/PD fallback). GFDL-only licensing is no longer accepted at FPC, add a CC-BY-SA, CC-BY or compatible license.'
                : ( licenseStr ? 'License: ' + licenseStr + '.' : 'License tag present and accepted.' ) }
        ];
        if ( sizeCheck ) checks.push( sizeCheck );
        if ( cameraInfoCheck ) checks.push( cameraInfoCheck );

        // ─── Bad date sanity (future date / pre-photography era) ─────────────
        if ( meta.DateTimeOriginal ) {
            var dt = parseExifDate( meta.DateTimeOriginal );
            if ( dt ) {
                var now = Date.now();
                var dayMs = 86400000;
                if ( dt.getTime() > now + dayMs ) {
                    var daysAhead = Math.round( ( dt.getTime() - now ) / dayMs );
                    checks.push( { name: 'Future capture date', pass: false,
                        note: 'EXIF DateTimeOriginal is ' + dt.toISOString().slice( 0, 10 ) + ', which is ' +
                            daysAhead + ' day' + ( daysAhead === 1 ? '' : 's' ) + ' in the future. ' +
                            'Either the camera clock was wrong or the EXIF was manipulated.' } );
                } else if ( dt.getFullYear() < 1839 ) {
                    checks.push( { name: 'Date before photography existed', pass: false,
                        note: 'EXIF DateTimeOriginal year is ' + dt.getFullYear() + '. Photography was invented in 1839, so this date is invalid.' } );
                } else if ( dt.getFullYear() === 1970 && dt.getMonth() === 0 && dt.getDate() === 1 ) {
                    checks.push( { name: 'Unix-epoch date', pass: false,
                        note: 'EXIF DateTimeOriginal is 1970-01-01, the Unix epoch sentinel. Typical of stripped or corrupted metadata.' } );
                }
            }
        }

        // ─── Restrictive license (NC / ND / hybrids) ─────────────────────────
        // Commons does not accept NC/ND content. Either the file shouldn\'t be
        // here, or the template is wrong. Either way it\'s not FP-eligible.
        if ( /\{\{\s*(?:cc-by-nc(?:-sa|-nd)?|cc-by-nd|cc-nc(?:-sa|-nd)?|cc-nd|cc-sa-nc|by-nc-sa-\d|by-nc-\d|by-nd-\d)\b/i.test( wt ) ) {
            checks.push( { name: 'Restrictive license (NC/ND)', pass: false,
                note: 'File contains a non-commercial (NC) or no-derivatives (ND) Creative Commons template. These licenses are not Commons-compatible and not eligible for FP.' } );
        }

        // ─── Active maintenance / deletion templates ─────────────────────────
        // A file with any of these on it is in a contested state and shouldn't
        // be at FPC at all, let alone considered for promotion.
        var maintenancePatterns = [
            { re: /\{\{\s*(?:speedy(?:delete)?|db-[a-z0-9]+)\s*[\}|]/i, label: 'speedy deletion' },
            { re: /\{\{\s*delete\s*[\}|]/i, label: '{{Delete}}' },
            { re: /\{\{\s*(?:copyvio|copyright[- ]?violation)\s*[\}|]/i, label: 'copyright violation' },
            { re: /\{\{\s*(?:no[- ]?source|nsd|subst:nsd)\s*[\}|]/i, label: 'no source' },
            { re: /\{\{\s*(?:no[- ]?license|nld|subst:nld)\s*[\}|]/i, label: 'no license' },
            { re: /\{\{\s*(?:no[- ]?permission|npd|subst:npd)\s*[\}|]/i, label: 'no permission' },
            { re: /\{\{\s*permission[ _]pending\s*[\}|]/i, label: 'permission pending' },
            { re: /\{\{\s*(?:disputed|disputed[- ]?(?:copyright|fair[- ]?use))\s*[\}|]/i, label: 'disputed copyright' },
            { re: /\{\{\s*(?:fair[- ]?use|non[- ]?free|nonfree)\s*[\}|]/i, label: 'fair-use claim' },
            { re: /\{\{\s*duplicate\s*[\}|]/i, label: 'duplicate' },
            { re: /\{\{\s*watermark\s*[\}|]/i, label: 'watermark' },
            { re: /\{\{\s*(?:bad[- ]?name|rename|move)\s*[\}|]/i, label: 'rename request' },
            { re: /\{\{\s*(?:retouch[- ]?picture|convert[- ]?to[- ]?svg)\s*[\}|]/i, label: 'retouch / convert pending' }
        ];
        var maintenanceHits = [];
        maintenancePatterns.forEach( function ( p ) {
            if ( p.re.test( wt ) ) maintenanceHits.push( p.label );
        } );
        if ( maintenanceHits.length ) {
            // Watermark / retouch / rename are non-blocking informational; the
            // others are hard blockers. Split into two checks so reviewers see
            // both signals separately.
            var blockers = [ 'speedy deletion', '{{Delete}}', 'copyright violation', 'no source',
                'no license', 'no permission', 'permission pending', 'disputed copyright',
                'fair-use claim', 'duplicate' ];
            var blocking = maintenanceHits.filter( function ( h ) { return blockers.indexOf( h ) >= 0; } );
            var info = maintenanceHits.filter( function ( h ) { return blockers.indexOf( h ) < 0; } );
            if ( blocking.length ) {
                checks.push( { name: 'Active maintenance / deletion template', pass: false,
                    note: 'Wikitext contains: ' + blocking.join( ', ' ) + '. ' +
                        'The file is in a contested state on Commons. It shouldn\'t be at FPC at all until the underlying copyright, source, license, or permission issue is resolved.' } );
            }
            if ( info.length ) {
                checks.push( { name: 'Disclosure template present', pass: true,
                    note: 'Wikitext contains: ' + info.join( ', ' ) + '. Not a blocker for FPC, but reviewers should be aware of the disclosure.' } );
            }
        }

        // ─── Deletion-request category (file is currently on a DR) ───────────
        // categories list has Commons-injected "Deletion requests …" / "Files
        // for discussion" / "Files with disputed copyright status" entries.
        var drCats = cats.filter( function ( c ) {
            return /Deletion requests|Files with disputed copyright status|Possibly unfree (?:files|images)|Files at Deletion Requests/i.test( c );
        } );
        if ( drCats.length ) {
            checks.push( { name: 'File is at a deletion request', pass: false,
                note: 'File is in category: ' + drCats.slice( 0, 2 ).join( ', ' ) + '. ' +
                    'An active DR or disputed-status flag means the file might not even survive on Commons. FPC review should pause until the DR is resolved.' } );
        }

        // ─── Conflicting / impossible license combinations ───────────────────
        // Only flag a TRUE conflict. A born-digital own-work PD release
        // ({{PD-self}}, {{CC0}}/{{cc-zero}}) on the SAME file as a CC-BY/SA
        // attribution license. Those are mutually exclusive on a single work.
        //
        // Do NOT flag "underlying-work" PD markers ({{PD-art}}, {{PD-old}},
        // {{PD-US…}}, {{PD-USGov}}, {{PD-Italy}}, {{Licensed-PD-Art}}, etc.)
        // alongside a CC license: that is the STANDARD, correct dual-licensing
        // pattern for reproduction FPs (photographs of 2D works, scans of
        // old prints, museum repros, US-government source images). The PD tag
        // covers the depicted/underlying work; the CC tag covers the
        // photographer's / contributor's own contribution. Reproduction FPs
        // are a recurring FP category, flagging them as "wrong license"
        // produces false positives on legitimately-licensed files.
        var hasOwnPdRelease = /\{\{\s*(?:PD-self|CC0|cc-zero)\b/i.test( wt );
        var hasCcAttr = /\{\{\s*(?:cc-by(?:-sa)?-[1-4]\.?\d*|cc-by-sa|cc-by)\b/i.test( wt );
        if ( hasOwnPdRelease && hasCcAttr ) {
            checks.push( { name: 'Conflicting license tags', pass: false,
                note: 'A public-domain own-work release ({{PD-self}} or {{CC0}}) and a separate Creative-Commons attribution license are both present on the same work. ' +
                    'For a single own work these are mutually exclusive: a PD/CC0 release waives all rights and needs no attribution, whereas CC-BY requires attribution. ' +
                    'This is usually an uploader copy-paste from a template, pick the intended one before review. ' +
                    '(Note: {{PD-art}}/{{PD-old}}/{{PD-USGov}} + a CC tag is NOT a conflict, that is the normal dual-license pattern for reproductions, where PD covers the underlying work and CC covers the photographer.)' } );
        }

        // ─── Useless source ──────────────────────────────────────────────────
        // Source field is populated but says nothing verifiable ("internet",
        // "Google", "unknown", random URLs to file-sharing). These slip past
        // the simple "source populated" check.
        var srcMatch = wt.match( /\|\s*[Ss]ource\s*=\s*([^|}\n]+)/ );
        if ( srcMatch ) {
            var srcText = srcMatch[ 1 ].trim().toLowerCase();
            var useless = /^(?:internet|google|google images|web|the web|unknown|none|n\/a|no recuerdo|wiki|wikipedia|google\.com)$/.test( srcText ) ||
                /^(?:varios|various)$/.test( srcText ) ||
                /^https?:\/\/(?:imgur\.com|imageshack|tinypic|photobucket|flickr\.com\/.*\?|i\.redd\.it)\b/i.test( srcText );
            if ( useless ) {
                checks.push( { name: 'Useless source field', pass: false,
                    note: 'Source is "' + srcMatch[ 1 ].trim() + '". This is not a verifiable provenance: reviewers cannot confirm copyright status from strings like "internet", "google", or file-sharing URLs. ' +
                        'For own work, use the {{own}} template. For external sources, provide a stable URL (publisher, museum, archive) or a full citation.' } );
            }
        }

        // ─── Freedom of Panorama risk (heuristic) ─────────────────────────────
        // Cross-references the file's implied country (from categories like
        // "Buildings in Italy" or templates like {Location|...|country=IT}) with
        // a list of countries whose FoP rules are restrictive enough that
        // architecture and 3D works in public spaces are NOT freely usable.
        // Multiple exemptions baked in (pre-1955 work, PD templates already
        // present, declared FoP exceptions, museum 2D content) keep this
        // info-level rather than fail-level so it acts as a "verify" prompt.
        var fopCheck = detectFopRisk( cats, wt, meta );
        if ( fopCheck ) checks.push( fopCheck );

        // Commons image guidelines recommend geocoding with a coordinate
        // template ({{Location}}, {{Object location}}, {{Coord}}, etc.).
        // For place-documentation genres (landscape,
        // architecture, aerial, city/venue views), missing coordinates are a
        // real review problem; for wildlife, macro, portraits, and sensitive
        // subjects it remains informational or can be explicitly withheld.
        if ( !gps && !wtGps && !locationWithheld ) {
            var geoRequired = geolocationExpectedForImage( __genre, wt, cats );
            checks.push( { name: geoRequired ? 'Missing geolocation' : 'No geolocation', pass: !geoRequired,
                note: geoRequired
                    ? 'No EXIF GPS and no recognised coordinate template found ({{Location}}, {{Object location}}, {{Coord}}, etc.). For place-based FPC subjects such as landscapes, architecture, interiors, aerials, monuments, city views, and venue documentation, reviewers normally expect coordinates or at least an estimated/object location.'
                    : 'No EXIF GPS and no recognised coordinate template found ({{Location}}, {{Object location}}, {{Coord}}, etc.). Commons image guidelines recommend geocoding when it is safe and meaningful. If exact coordinates are sensitive, add {{Location estimated}}, {{Location possible}}, {{Location withheld}}, or mention a nearby place instead.' } );
        }

        // Append camera-type info row (always passes, informational).
        if ( cameraType && cameraType.kind !== 'unknown' ) {
            checks.push( {
                name: 'Camera type',
                pass: true,
                note: cameraType.icon + ' ' + cameraType.label + '. Model: ' + ( ( make + ' ' + model ).trim() || 'unknown' ) + '.'
            } );
        }
        // Append EXIF quality flags as additional check rows.
        qualityFlags.forEach( function ( f ) {
            checks.push( {
                name: f.name,
                pass: f.level !== 'warn',
                note: f.note + ( f.level === 'warn' ? ' (warning)' : '' )
            } );
        } );
        checks.__cameraType = cameraType;
        checks.__panorama = panorama;
        checks.__focusStack = focusStack;
        checks.__hdr = hdr;

        // Surface composite-technique info pills BEFORE other checks, so the
        // reader sees them at the top and understands why other checks are
        // relaxed/adapted.
        if ( focusStack ) {
            var fsSource = focusStack.source === 'description template'
                ? 'Image description declares this is a focus-stacked image ({{Focus stacked image}} template).'
                : focusStack.source === 'EXIF Software'
                    ? 'EXIF Software identifies a focus-stacking tool ("' + focusStack.software + '").'
                    : 'Description template AND EXIF Software ("' + focusStack.software + '") both identify this as a focus-stacked image.';
            checks.unshift( {
                name: 'Focus-stacked image', pass: true,
                note: fsSource + ' ' +
                    'Focus stacking merges multiple frames at different focus distances to produce uniform front-to-back sharpness. ' +
                    'Common in macro, landscape and product photography. The single-frame EXIF (ISO/shutter/aperture) only reflects one source frame; sharpness across the whole image is intentional and not over-sharpening. ' +
                    'For evaluation, check for stacking artifacts (halos around objects at depth transitions, doubled edges, ghosting on moving subjects).'
            } );
        }
        if ( hdr ) {
            var hdrSource = hdr.source === 'description template'
                ? 'Image description declares this is an HDR image ({{HDR}}/{{HDRI}}/{{Tone mapped}} template).'
                : hdr.source === 'EXIF Software'
                    ? 'EXIF Software identifies an HDR / exposure-merge tool ("' + hdr.software + '").'
                    : 'Description template AND EXIF Software ("' + hdr.software + '") both identify this as HDR.';
            checks.unshift( {
                name: 'HDR composite (multi-exposure)', pass: true,
                note: hdrSource + ' ' +
                    'HDR images are merged from multiple exposures to capture an extended dynamic range. ' +
                    'Common in landscapes with bright skies, interiors with windows, sunsets. ' +
                    'Expect: low/no clipping (well-done HDR has detail in shadows AND highlights), possibly low contrast (flat tone-mapping is sometimes intentional), and a heavier processing footprint. ' +
                    'Look for: halo artifacts around high-contrast edges, ghosting on moving subjects, an unnatural "painterly" look in poorly tone-mapped HDR.'
            } );
        }
        checks.__gps = gps;
        return checks;
    }


    // Shared classification so the EXIF-box headline, the readiness pill and the
    // check panel all AGREE on what is an image-QUALITY issue (vs a process /
    // metadata fixup) and which is the most severe, that congruence is what makes
    // the box headline literally the panel's top line, not a separate duplicate.
    var QUALITY_SOFT_RE = /Gallery line|Gallery target|MediaInfo caption|depicts|Red-linked categor|Description field|Author or photographer|Date field|Has topical categor|Source field|Information, Artwork|License|Disclosure template|deletion request|maintenance|caption empty|No depicts|Conflicting license|Restrictive license|not GFDL/i;
    var QUALITY_CRITICAL_RE = /Heavy crop|Severely (?:under|over)exposed|Hard (?:highlight|shadow) clipping|Possible AI-generated|Native camera resolution|Date predates camera|Stitch|Over-sharpening|Over-cooked HDR|blown|crushed|Impossible ISO|Heavy JPEG|Very high ISO|Date before photography/i;

    // ─── Depicts (P180) suggestions from the file's categories ──────────────
    // SUGGEST and click, never automatic. A wrong depicts statement is worse
    // than a missing one: it feeds search, reuse tools and other projects, and
    // nobody re-checks it afterwards. Categories are a good source of
    // candidates and a poor source of certainty, they carry locations,
    // authors, dates and maintenance topics next to real subjects, so the
    // reviewer picks.
    //
    // Resolution uses the chain that works. The Commons category's own Wikidata
    // item by sitelink, then, when that item is itself a category
    // (P31 = Q4167836), its P301 "category's main topic" to reach the subject.
    var CAT_META_RE = /^(files?|media|photograph|picture|image|video)s? (by|from|with|without)\b|^(files?|media) (needing|requiring|lacking)\b|\b(uploaded by|taken (with|on|by)|by user|self-published|licen[cs]e|CC-BY|PD-|copyright|watermark|retouched|quality images|featured pictures|valued images|assessed|to be |for review|check needed)\b|^\d{3,4}s?$|^(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}$/i;
    var META_ITEMS = { Q4167836: 1, Q4167410: 1, Q11266439: 1, Q13406463: 1, Q20010800: 1 };

    function itemIds( claims, prop ) {
        return ( ( claims && claims[ prop ] ) || [] ).map( function ( c ) {
            return c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value &&
                c.mainsnak.datavalue.value.id;
        } ).filter( Boolean );
    }

    function depictsCandidates( cats ) {
        var usable = ( cats || [] ).filter( function ( c ) { return !CAT_META_RE.test( c ); } ).slice( 0, 40 );
        if ( !usable.length ) return Promise.resolve( [] );
        if ( typeof mw.ForeignApi !== 'function' ) return Promise.resolve( null );
        var wd = new mw.ForeignApi( 'https://www.wikidata.org/w/api.php' );
        var lang = mw.config.get( 'wgUserLanguage' ) || 'en';
        return wd.get( {
            action: 'wbgetentities', sites: 'commonswiki',
            titles: usable.map( function ( c ) { return 'Category:' + c; } ).join( '|' ),
            props: 'claims', redirects: 'yes', format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var want = [], seen = {};
            Object.keys( ( r && r.entities ) || {} ).forEach( function ( q ) {
                var e = r.entities[ q ];
                if ( !/^Q\d+$/.test( q ) || e.missing ) return;
                var meta = itemIds( e.claims, 'P31' ).some( function ( i ) { return META_ITEMS[ i ]; } );
                if ( !meta ) { if ( !seen[ q ] ) { seen[ q ] = 1; want.push( q ); } return; }
                itemIds( e.claims, 'P301' ).forEach( function ( t ) {
                    if ( !seen[ t ] ) { seen[ t ] = 1; want.push( t ); }
                } );
            } );
            if ( !want.length ) return [];
            return wd.get( {
                action: 'wbgetentities', ids: want.slice( 0, 30 ).join( '|' ),
                props: 'labels|descriptions|claims', languages: lang + '|en',
                format: 'json', formatversion: 2
            } ).then( function ( r2 ) {
                var out = [];
                want.slice( 0, 30 ).forEach( function ( q ) {
                    var e = ( r2.entities || {} )[ q ];
                    if ( !e || e.missing ) return;
                    if ( itemIds( e.claims, 'P31' ).some( function ( i ) { return META_ITEMS[ i ]; } ) ) return;
                    var lb = ( e.labels && ( e.labels[ lang ] || e.labels.en ) ) || {};
                    var ds = ( e.descriptions && ( e.descriptions[ lang ] || e.descriptions.en ) ) || {};
                    out.push( { id: q, label: lb.value || q, desc: ds.value || '' } );
                } );
                return out;
            } );
        }, function () { return null; } );
    }

    function addDepicts( pageid, qid ) {
        return new mw.Api().postWithToken( 'csrf', {
            action: 'wbcreateclaim', entity: 'M' + pageid, property: 'P180',
            snaktype: 'value', value: JSON.stringify( { 'entity-type': 'item', id: qid } ),
            summary: 'Add depicts suggested from the file categories, via ' +
                '[[c:User:Wilfredor/fpc-voter.js|fpc-voter]]',
            format: 'json', formatversion: 2, assert: 'user', bot: 0
        } );
    }

    function runDepictsFix( check, slot, btn ) {
        btn.disabled = true; btn.textContent = 'Looking up…';
        depictsCandidates( check.__fixCats ).then( function ( list ) {
            btn.style.display = 'none';
            if ( list === null ) { slot.textContent = ' Wikidata is not reachable from here.'; return; }
            if ( !list.length ) {
                slot.textContent = ' No usable Wikidata item in this file\'s categories, add depicts by hand.';
                return;
            }
            var hint = document.createElement( 'div' );
            hint.className = 'fpc-fix-hint';
            hint.textContent = 'Add only what the picture actually shows. Categories also carry ' +
                'places, authors and dates, which are not depicts.';
            slot.appendChild( hint );
            list.forEach( function ( c ) {
                var row = document.createElement( 'div' );
                row.className = 'fpc-fix-row';
                var a = document.createElement( 'a' );
                a.href = 'https://www.wikidata.org/wiki/' + c.id;
                a.target = '_blank'; a.rel = 'noopener';
                a.textContent = c.label + ' (' + c.id + ')';
                var d = document.createElement( 'span' );
                d.className = 'fpc-fix-desc';
                d.textContent = c.desc ? ', ' + c.desc : '';
                var b = document.createElement( 'button' );
                b.type = 'button'; b.className = 'fpc-fix-add'; b.textContent = 'Add';
                b.addEventListener( 'click', function () {
                    b.disabled = true; b.textContent = 'Adding…';
                    addDepicts( check.__fixPageid, c.id ).then( function () {
                        var ok = document.createElement( 'span' );
                        ok.className = 'fpc-fix-done'; ok.textContent = ' ✓ added';
                        if ( b.parentNode ) b.parentNode.replaceChild( ok, b );
                    }, function ( code ) {
                        b.disabled = false; b.textContent = 'Add';
                        d.textContent += ' [failed: ' + ( code || 'error' ) + ']';
                    } );
                } );
                row.appendChild( a ); row.appendChild( d );
                row.appendChild( document.createTextNode( ' ' ) ); row.appendChild( b );
                slot.appendChild( row );
            } );
        } );
    }

    function renderCheckPanel( panel, title, checks, imageinfo ) {
        var passed = checks.filter( function ( c ) { return c.pass; } );
        var failed = checks.filter( function ( c ) { return !c.pass; } );
        // Split fails into image-QUALITY issues vs process/metadata fixups, then
        // rank the quality issues by severity so the panel's FIRST item is the
        // same "main quality factor" the EXIF-box headline names. The panel is the
        // single detailed home; the headline is just this list's top line.
        var qFailed = failed.filter( function ( c ) { return !QUALITY_SOFT_RE.test( c.name ); } );
        var sFailed = failed.filter( function ( c ) { return QUALITY_SOFT_RE.test( c.name ); } );
        qFailed.sort( function ( a, b ) { return ( QUALITY_CRITICAL_RE.test( b.name ) ? 1 : 0 ) - ( QUALITY_CRITICAL_RE.test( a.name ) ? 1 : 0 ); } );
        function row( c, main ) {
            var icon = c.pass ? '✓' : '⚠';
            var cls = c.pass ? 'fpc-archiver-check-pass' : 'fpc-archiver-check-fail';
            var tag = main ? ' <span class="fpc-check-main">main factor</span>' : '';
            return '<li class="' + cls + '">' + icon + ' <b>' + c.name + '</b>' + tag +
                helpIcon( checkMethodology( c.name ) ) +
                ': <span>' + escapeAttr( c.note ) + '</span>' +
                ( c.__fix ? ' <button type="button" class="fpc-fix-btn" data-fix-name="' +
                    escapeAttr( c.name ) + '">' + escapeAttr( c.__fixLabel || 'Fix' ) + '</button>' +
                    '<div class="fpc-fix-slot"></div>' : '' ) +
                '</li>';
        }
        var header = failed.length === 0
            ? '✅ FP-ready · ' + passed.length + ' checks'
            : '⚠️ ' + failed.length + ' possible issue' + ( failed.length > 1 ? 's' : '' ) +
              ' · ' + passed.length + ' check' + ( passed.length > 1 ? 's' : '' ) + ' OK';
        panel.innerHTML =
            '<div class="fpc-archiver-head">' + header + '</div>' +
            '<ul class="fpc-archiver-check-list">' +
                qFailed.map( function ( c, i ) { return row( c, i === 0 ); } ).join( '' ) +
                sFailed.map( function ( c ) { return row( c, false ); } ).join( '' ) +
                passed.map( function ( c ) { return row( c, false ); } ).join( '' ) +
            '</ul>' +
            '<button type="button" class="fpc-archiver-cancel">Close</button>';
        // Wire any inline fixers. The button carries the check name so the
        // handler can find the record that holds the data it needs.
        Array.prototype.forEach.call( panel.querySelectorAll( '.fpc-fix-btn' ), function ( b ) {
            var name = b.getAttribute( 'data-fix-name' );
            var c = checks.filter( function ( x ) { return x.name === name; } )[ 0 ];
            if ( !c ) return;
            b.addEventListener( 'click', function () {
                var slot = b.parentNode.querySelector( '.fpc-fix-slot' );
                if ( c.__fix === 'depicts' ) runDepictsFix( c, slot, b );
            } );
        } );
        panel.querySelector( '.fpc-archiver-cancel' ).addEventListener( 'click', function () { panel.remove(); } );
    }


    function runAsyncReadinessChecks( entry, api ) {
        if ( !entry.readiness || entry.asyncReadinessDone ) return;
        entry.asyncReadinessDone = true;
        var ii = entry.readiness.imageinfo;
        if ( !ii ) return;
        if ( !api ) return; // safety: this function needs the mw.Api instance

        // Non-existent gallery target, FPCBot can't promote a nom whose
        // Gallery: line points to a redlinked page. analyse() already
        // extracted the gallery path into entry.gallery from the nom
        // subpage wikitext loaded by loadNom(); just verify it exists.
        var galleryRaw = entry.gallery;
        if ( !galleryRaw ) {
            // No Gallery: line at all, bot can't promote and the closer
            // will be forced to pick one manually. Surface this with a
            // suggestion if we can guess from the categories.
            var sugg = suggestGallery( entry.readiness.cats, entry.readiness.wikitext );
            entry.readiness.checks.push( {
                __asyncOnly: true,
                name: 'Gallery line missing',
                pass: false,
                note: 'No "Gallery: [[Commons:Featured pictures/X]]" line was found in the nomination wikitext. ' +
                    'FPCBot needs this to know where to add the file if it is featured.' +
                    ( sugg ? ' Based on the file\'s categories, a likely fit is [[Commons:Featured pictures/' + sugg + ']]. Verify the page exists and matches your subject.' : '' ) +
                    ' Pick the correct gallery from [[Template:Commons FP galleries]] and add the line.'
            } );
            renderReadinessBadge( entry );
        }
        if ( galleryRaw ) {
            // Strip section anchor for the existence check, the page exists
            // or doesn't regardless of which #section the nominator named.
            var pageOnly = String( galleryRaw ).split( '#' )[ 0 ].trim();
            if ( pageOnly ) {
                var galleryTitle = 'Commons:Featured pictures/' + pageOnly;
                api.get( {
                    action: 'query',
                    titles: galleryTitle,
                    prop: 'info',
                    format: 'json', formatversion: 2
                } ).done( function ( r2 ) {
                    var gp = ( r2 && r2.query && r2.query.pages && r2.query.pages[ 0 ] ) || {};
                    if ( gp.missing ) {
                        var suggestion = suggestGallery( entry.readiness.cats, entry.readiness.wikitext );
                        var suggestionTxt = '';
                        if ( suggestion ) {
                            suggestionTxt = ' Based on the file\'s categories, a likely correct gallery is [[Commons:Featured pictures/' + suggestion + ']]. Verify that page exists and matches your subject before substituting.';
                        }
                        entry.readiness.checks.push( {
                            __asyncOnly: true,
                            name: 'Gallery target does not exist',
                            pass: false,
                            note: 'Gallery line points to [[' + galleryTitle + ']], but that page does not exist on Commons. ' +
                                'FPCBot cannot promote the image to a non-existent gallery, and the close link in the nomination would be redlinked. ' +
                                'A common cause is that the nominator picked an outdated or wrong path, for example "Architecture" instead of "Places, Architecture".' +
                                suggestionTxt +
                                ' Pick the correct gallery from [[Template:Commons FP galleries]] and update the nomination.'
                        } );
                        renderReadinessBadge( entry );
                    }
                } );
            }
        }

        // Red-linked categories, categorylinks keeps the row even when the
        // category page doesn't exist, so we have to verify each one. A non-
        // existent category isn't navigable by reviewers and breaks the
        // discoverability that categories are supposed to provide.
        var allCats = entry.readiness.cats || [];
        var META_RE_LOCAL = /Featured pictures|Quality images|Valued images|Pictures of the Year|Featured picture candidates|Quality image candidates|Valued image candidates|Photographs by|Self-published work|Files (?:with|by|from|uploaded)|All media|Media (?:with|missing|needing)|Created with|License migration|GFDL|CC-/i;
        var topicalForCheck = allCats.filter( function ( c ) { return !META_RE_LOCAL.test( c ); } );
        if ( topicalForCheck.length ) {
            // Batch up to 50 per request (API limit).
            var titles = topicalForCheck.slice( 0, 50 ).map( function ( c ) { return 'Category:' + c; } );
            api.get( {
                action: 'query',
                titles: titles.join( '|' ),
                prop: 'info',
                format: 'json',
                formatversion: 2
            } ).done( function ( res ) {
                var pages = ( res && res.query && res.query.pages ) || [];
                var missing = pages.filter( function ( p ) { return p.missing; } )
                    .map( function ( p ) { return p.title.replace( 'Category:', '' ); } );
                if ( missing.length ) {
                    entry.readiness.checks.push( {
                        __asyncOnly: true,
                        name: 'Red-linked categor' + ( missing.length === 1 ? 'y' : 'ies' ),
                        pass: false,
                        note: missing.length + ' categor' + ( missing.length === 1 ? 'y does' : 'ies do' ) +
                            ' not exist on Commons: ' + missing.slice( 0, 6 ).join( ', ' ) +
                            ( missing.length > 6 ? ' and ' + ( missing.length - 6 ) + ' more' : '' ) + '. ' +
                            'A redlinked category provides no discoverability and usually means a typo, a stale rename, ' +
                            'or the wrong namespace. Either fix the name (HotCat helps here, or search for the correct one) or create the category page.'
                    } );
                    renderReadinessBadge( entry );
                }
            } );
        }

        // Empty MediaInfo caption AND empty depicts (P180), both surface
        // discoverability problems but are independent. Caption is for
        // multilingual search & accessibility; depicts is for structured
        // reuse / cross-project linking. Query both in a single API call.
        if ( ii.__pageid ) {
            api.get( {
                action: 'wbgetentities',
                ids: 'M' + ii.__pageid,
                props: 'labels|claims',
                format: 'json',
                formatversion: 2
            } ).done( function ( res ) {
                var ent = res && res.entities && res.entities[ 'M' + ii.__pageid ];
                var labels = ( ent && ent.labels ) || {};
                var statements = ( ent && ( ent.statements || ent.claims ) ) || {};
                var langs = Object.keys( labels ).filter( function ( k ) {
                    return labels[ k ] && labels[ k ].value && labels[ k ].value.trim();
                } );
                // Attach statements to imageinfo and re-run runChecks so the
                // Wikidata-backed fields (P170 creator, P571 inception,
                // P7482 source) drop their false-positive flags. We then
                // splice in the previously-pushed async-only checks so
                // gallery / category / etc. signals from earlier in this
                // function are preserved.
                ii.__mediaInfoStatements = statements;
                ii.__mediaInfoLabels = labels;
                // Preserve every check that didn't come from runChecks. The
                // async-pushed ones (__asyncOnly) AND the canvas-pushed ones
                // (__canvas, ELA / Laplacian / etc.), both can have already
                // landed before this wbgetentities response.
                var asyncOnly = ( entry.readiness.checks || [] ).filter( function ( c ) {
                    return c.__asyncOnly || c.__canvas;
                } );
                var fresh = runChecks( entry.fileTitle, ii, entry.readiness.wikitext || '', entry.readiness.cats || [] );
                entry.readiness.checks = fresh.concat( asyncOnly );
                var anyChange = true;
                // Caption: accept a non-empty Information description line as
                // a substitute (matches the pre-submit logic).
                var hasInfoDescription = /\|\s*[Dd]escription\s*=\s*\{?\{?\s*[a-z]{2,3}\s*\|\s*[^\s}|][^\n}]*/i.test( entry.readiness.wikitext || '' ) ||
                    /\|\s*[Dd]escription\s*=\s*[^\n|{][^\n|]*/.test( entry.readiness.wikitext || '' );
                if ( langs.length === 0 && !hasInfoDescription ) {
                    entry.readiness.checks.push( { __asyncOnly: true, name: 'MediaInfo caption empty', pass: false,
                        note: 'No caption is set in MediaInfo for any language and the Information template has no description either. ' +
                            'Featured Pictures benefit from at least a short caption: it improves discoverability through ' +
                            'multilingual search, accessibility for screen readers, and reuse outside Commons. ' +
                            'Add a short caption, one sentence in any language, on the file page.' } );
                }
                var depicts = statements.P180 || [];
                // Depicts: also accept template-based forms ({{Depicts}},
                // {{Wikidata}}, {{Object location}}, etc.) to avoid false
                // positives on older or Wikidata-backed files.
                var hasTplDepicts = /\{\{\s*(?:Depicts|Wikidata|Object[ _]location|based on|main subject)\b/i.test( entry.readiness.wikitext || '' );
                if ( depicts.length === 0 && !hasTplDepicts ) {
                    entry.readiness.checks.push( { __asyncOnly: true, name: 'No depicts (P180) statement', pass: false,
                        __fix: 'depicts', __fixLabel: 'Suggest from categories',
                        __fixCats: entry.readiness.cats || [],
                        __fixPageid: entry.readiness.imageinfo && entry.readiness.imageinfo.__pageid,
                        note: 'MediaInfo has no "depicts" statement and the file description has no {{Depicts}} / {{Wikidata}} template either. ' +
                            'This is the structured-data equivalent of categories: ' +
                            'it tells other Wikimedia projects, search engines, and reuse tools what the image is of. ' +
                            'Add at least one depicts entry on the file page, for example the Wikidata item for the main subject.' } );
                }
                if ( anyChange ) renderReadinessBadge( entry );
            } );
        }

        // #11: File significantly older than uploader account.
        // Strong signal of suspicious uploads (copyvio / not-own-work claim).
        var uploader = ii.__firstUploadUser;
        var captureDate = null;
        var meta = exifMetaToObject( ii.commonmetadata );
        if ( meta && meta.DateTimeOriginal ) captureDate = parseExifDate( meta.DateTimeOriginal );
        if ( uploader && captureDate && !/^\d{1,3}(\.\d{1,3}){3}$/.test( uploader ) ) {
            api.get( {
                action: 'query',
                list: 'users',
                ususers: uploader,
                usprop: 'registration',
                format: 'json',
                formatversion: 2
            } ).done( function ( res ) {
                var u = res && res.query && res.query.users && res.query.users[ 0 ];
                if ( !u || !u.registration ) return;
                var regDate = new Date( u.registration );
                if ( isNaN( regDate.getTime() ) ) return;
                var ageDaysGap = ( regDate.getTime() - captureDate.getTime() ) / 86400000;
                // Only flag when the photo predates the account by ≥ 2 years.
                // Anything shorter has too many innocent explanations (delayed
                // upload, second account, prior IP edits) and would be drama-bait.
                if ( ageDaysGap > 730 ) {
                    var years = ( ageDaysGap / 365.25 ).toFixed( 1 );
                    checkOwnWorkClaim( entry.readiness.wikitext, function ( isOwn ) {
                        entry.readiness.checks.push( {
                            __asyncOnly: true,
                            name: 'File older than uploader account',
                            pass: false,
                            note: 'EXIF capture date is ' + captureDate.toISOString().slice( 0, 10 ) +
                                ' but the uploader (' + uploader + ') registered on ' + u.registration.slice( 0, 10 ) +
                                ', which is ' + years + ' years later. ' +
                                ( isOwn ?
                                    'Combined with an "own work" claim this is a red flag. Verify with the uploader that the camera and file genuinely came from them.' :
                                    'Not necessarily a problem. The user may have shot on film, scanned later, or migrated from another account. Worth a sanity check.' )
                        } );
                        renderReadinessBadge( entry );
                    } );
                }
            } );
        }
    }


    function checkOwnWorkClaim( wt, cb ) {
        // Heuristic: {{own}} / "own work" / source=self appearing in the wikitext.
        var s = ( wt || '' ).toLowerCase();
        var isOwn = /\{\{\s*own(\s*\||\s*\}\})/.test( s ) ||
            /\|\s*source\s*=\s*\{\{\s*own/.test( s ) ||
            /\|\s*source\s*=\s*own work/.test( s ) ||
            /\|\s*source\s*=\s*self/.test( s );
        cb( isOwn );
    }


    function exifMetaToObject( cm ) {
        if ( !cm ) return {};
        if ( !Array.isArray( cm ) ) return cm; // already an object
        var o = {};
        cm.forEach( function ( e ) { if ( e && e.name ) o[ e.name ] = e.value; } );
        return o;
    }

    // ─── Canvas-based image analysis (no external libs) ─────────────────────
    // Loads a downsampled thumb of the file and computes: sharpness (Laplacian
    // variance), highlight/shadow clipping, color cast (R/G/B drift from grey-
    // world), mean luminance, saturation, contrast. Appends results as
    // additional readiness checks.

    function runCanvasAnalysis( entry ) {
        if ( !entry.fileTitle || entry.canvasAnalysis ) return;
        entry.canvasAnalysis = 'running';
        var url = '/wiki/Special:FilePath/' + entry.fileTitle.replace( /^File:/, '' ) + '?width=600';
        analyseImageFromUrl( url ).then( function ( m ) {
            entry.canvasAnalysis = m;
            // Stash sharpness onto the imageinfo so the EXIF aside's JPEG
            // quality label can disambiguate compression vs denoise once the
            // canvas analysis lands. renderReadinessBadge re-fires the aside
            // so the label updates from "low size (comp. or denoise)" to one
            // of the sharpness-aware verdicts.
            if ( entry.readiness && entry.readiness.imageinfo ) {
                entry.readiness.imageinfo.__sharpness = m.sharpness;
                entry.readiness.imageinfo.__noiseFloor = m.noiseFloor;
            }
            appendCanvasChecks( entry, m );
            renderReadinessBadge( entry );
            // ELA forensics requires re-compressing the image, so it runs as
            // a separate async pass after the basic canvas metrics are in.
            setTimeout( function () { runEla( entry, url ); }, 200 );
        } ).catch( function () {
            entry.canvasAnalysis = 'error';
        } );
    }

    // Error Level Analysis (heuristic, JPEG-only).
    // Re-encode the thumbnail at quality 90 and compare pixel-wise with the
    // original. Real photographs lose detail uniformly because every pixel
    // went through the same JPEG quantisation. Regions that have been edited
    // (clone-stamped, comped, generative-filled) were re-saved at a different
    // quality than the surrounding pixels; their re-encoding error differs
    // measurably from the rest of the frame. We bucket the error into 16×16
    // blocks and look for blocks whose mean error is well above the global
    // mean, those are the suspicious patches.
    //
    // Caveats baked into the threshold and the message. Every meaningful
    // edit (selective sharpening, dodge-and-burn, masked colour grade) also
    // leaves an ELA signature. A flag here is "possibly composited / cloned",
    // not "manipulated". False positives are common; verify visually before
    // ever quoting this in a public discussion.

    function runEla( entry, url ) {
        if ( !entry.readiness ) return;
        if ( !/\.jpe?g$/i.test( entry.fileTitle ) ) return; // ELA needs JPEG semantics
        var ii = entry.readiness.imageinfo;
        if ( !ii || !/jpe?g/i.test( ii.mime || '' ) ) return;

        // ─── EXEMPTIONS, drop the analysis entirely before it runs ────────
        // (a) The image's stored JPEG is already so high-quality that
        //     re-encoding at 90 leaves uniformly tiny errors everywhere AND
        //     any noise dominates the signal. Skip for KB·MP⁻¹ ≥ 250 (typical
        //     of Lightroom q ≥ 90 export).
        var meta = exifMetaToObject( ii.commonmetadata );
        var pixels = ( ii.width || 0 ) * ( ii.height || 0 );
        if ( ii.size > 0 && pixels > 0 ) {
            var kbPerMp = ( ii.size / 1024 ) / ( pixels / 1e6 );
            if ( kbPerMp >= 250 ) return; // pristine export, ELA is noise
            if ( kbPerMp < 80 ) return;   // heavily compressed, ELA is also noise
        }
        // (b) EXIF Software is a raw converter or non-destructive editor that
        //     fully rebuilds pixels. ELA on its output is meaningless because
        //     every pixel was rendered fresh from raw, not edited.
        var sw = ( meta && meta.Software ? String( meta.Software ) : '' ).toLowerCase();
        if ( /(lightroom|capture one|darktable|rawtherapee|on1|affinity photo|dxo (?:photolab|optics)|aurora hdr|nik collection|luminar|topaz|skylum|silkypix)/.test( sw ) ) return;

        analyseElaFromUrl( url ).then( function ( result ) {
            if ( !result || !result.suspicious ) return;
            entry.readiness.checks.push( {
                __canvas: true,
                name: 'Possible local edit (ELA heuristic)',
                pass: true, // info-level: ELA is too uncertain for a hard fail.
                note: 'Error-Level Analysis on a re-encoded copy of the image flagged ' +
                    result.suspiciousBlocks + ' out of ' + result.totalBlocks + ' blocks where re-compression error spikes ' +
                    result.peakRatio.toFixed( 1 ) + '× the image average, AND those blocks form ' +
                    result.clusterCount + ' contiguous cluster' + ( result.clusterCount === 1 ? '' : 's' ) +
                    ' (largest cluster: ' + result.largestCluster + ' blocks). ' +
                    'Spatial clustering matters: isolated high-error blocks are noise, while clusters can indicate clone-stamping, object removal, composite layers, or generative fill. ' +
                    'This is a heuristic prompt only. Selective sharpening, masked colour grading, software-stitched panoramas, and HDR merges can produce similar signatures. ' +
                    'Skips already apply for raw-converted exports, very high-quality JPEGs, and very low-quality JPEGs. ' +
                    'Verify visually and read the relevant area at 100% zoom before drawing any conclusion. Never cite ELA alone as evidence of manipulation.'
            } );
            renderReadinessBadge( entry );
        } ).catch( function () {} );
    }


    function analyseElaFromUrl( url ) {
        return new Promise( function ( resolve, reject ) {
            var img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = function () {
                try {
                    // Work at a fixed analysis size, ELA needs enough pixels
                    // to bucket into blocks but stays cheap.
                    var aw = 400;
                    var ah = Math.round( aw * img.naturalHeight / img.naturalWidth );
                    var c1 = document.createElement( 'canvas' );
                    c1.width = aw; c1.height = ah;
                    var ctx1 = c1.getContext( '2d' );
                    ctx1.drawImage( img, 0, 0, aw, ah );
                    var origData = ctx1.getImageData( 0, 0, aw, ah ).data;

                    // Re-encode the same canvas at JPEG quality 90 and load
                    // it back. The difference between the two pixel arrays
                    // is the per-pixel re-compression error.
                    c1.toBlob( function ( blob ) {
                        if ( !blob ) { resolve( null ); return; }
                        var url2 = URL.createObjectURL( blob );
                        var img2 = new Image();
                        img2.onload = function () {
                            try {
                                var c2 = document.createElement( 'canvas' );
                                c2.width = aw; c2.height = ah;
                                var ctx2 = c2.getContext( '2d' );
                                ctx2.drawImage( img2, 0, 0, aw, ah );
                                var newData = ctx2.getImageData( 0, 0, aw, ah ).data;
                                URL.revokeObjectURL( url2 );
                                resolve( computeElaMetrics( origData, newData, aw, ah ) );
                            } catch ( e ) {
                                URL.revokeObjectURL( url2 );
                                resolve( null );
                            }
                        };
                        img2.onerror = function () { URL.revokeObjectURL( url2 ); resolve( null ); };
                        img2.src = url2;
                    }, 'image/jpeg', 0.9 );
                } catch ( e ) { resolve( null ); }
            };
            img.onerror = function () { resolve( null ); };
            img.src = url;
        } );
    }


    function computeElaMetrics( a, b, w, h ) {
        // Per-pixel absolute difference summed over R+G+B (alpha ignored).
        // Bucket into 16×16 blocks; compute mean error per block.
        var BS = 16;
        var bw = Math.floor( w / BS );
        var bh = Math.floor( h / BS );
        if ( bw < 4 || bh < 4 ) return null;
        var blocks = new Float32Array( bw * bh );
        for ( var by = 0; by < bh; by++ ) {
            for ( var bx = 0; bx < bw; bx++ ) {
                var sum = 0;
                for ( var dy = 0; dy < BS; dy++ ) {
                    for ( var dx = 0; dx < BS; dx++ ) {
                        var px = ( by * BS + dy ) * w + ( bx * BS + dx );
                        var i = px * 4;
                        sum += Math.abs( a[ i ] - b[ i ] ) + Math.abs( a[ i + 1 ] - b[ i + 1 ] ) + Math.abs( a[ i + 2 ] - b[ i + 2 ] );
                    }
                }
                blocks[ by * bw + bx ] = sum / ( BS * BS * 3 );
            }
        }
        // Global mean and stddev of block-level errors.
        var n = blocks.length;
        var mean = 0;
        for ( var k = 0; k < n; k++ ) mean += blocks[ k ];
        mean /= n;
        var vsum = 0;
        for ( var kk = 0; kk < n; kk++ ) { var d = blocks[ kk ] - mean; vsum += d * d; }
        var std = Math.sqrt( vsum / n );
        // Suspicious blocks: error > mean + 4σ AND > 2× mean.
        var peak = 0;
        var suspiciousMask = new Uint8Array( n );
        var suspiciousBlocks = 0;
        for ( var kkk = 0; kkk < n; kkk++ ) {
            if ( blocks[ kkk ] > peak ) peak = blocks[ kkk ];
            if ( blocks[ kkk ] > mean + 4 * std && blocks[ kkk ] > mean * 2 + 0.5 ) {
                suspiciousMask[ kkk ] = 1;
                suspiciousBlocks++;
            }
        }
        var peakRatio = mean > 0.0001 ? peak / mean : 0;

        // SPATIAL CLUSTERING via 4-connected flood fill. Isolated suspicious
        // blocks are statistical noise; contiguous clusters of ≥3 are the
        // shape a real edit would leave. Without this filter, ELA's false
        // positive rate is much higher.
        var clusterCount = 0;
        var largestCluster = 0;
        var clusteredBlocks = 0;
        var visited = new Uint8Array( n );
        for ( var sy = 0; sy < bh; sy++ ) {
            for ( var sx = 0; sx < bw; sx++ ) {
                var idx = sy * bw + sx;
                if ( !suspiciousMask[ idx ] || visited[ idx ] ) continue;
                // BFS from (sx, sy).
                var stack = [ idx ];
                visited[ idx ] = 1;
                var sz = 0;
                while ( stack.length ) {
                    var p = stack.pop();
                    sz++;
                    var px2 = p % bw, py2 = ( p - px2 ) / bw;
                    var neigh = [
                        px2 > 0 ? p - 1 : -1,
                        px2 < bw - 1 ? p + 1 : -1,
                        py2 > 0 ? p - bw : -1,
                        py2 < bh - 1 ? p + bw : -1
                    ];
                    for ( var nn2 = 0; nn2 < 4; nn2++ ) {
                        var q = neigh[ nn2 ];
                        if ( q < 0 ) continue;
                        if ( !suspiciousMask[ q ] || visited[ q ] ) continue;
                        visited[ q ] = 1;
                        stack.push( q );
                    }
                }
                if ( sz >= 3 ) {
                    clusterCount++;
                    clusteredBlocks += sz;
                    if ( sz > largestCluster ) largestCluster = sz;
                }
            }
        }

        // Final trigger: peakRatio ≥ 5 AND ≥ 1 spatial cluster of ≥ 3 blocks.
        // The clustering requirement is the most important false-positive
        // reducer added in this revision.
        var suspicious = peakRatio >= 5 && clusterCount >= 1 && largestCluster >= 3;
        return {
            blocks: blocks,
            blockW: bw,
            blockH: bh,
            meanError: mean,
            stdError: std,
            peakError: peak,
            peakRatio: peakRatio,
            suspiciousBlocks: suspiciousBlocks,
            clusterCount: clusterCount,
            largestCluster: largestCluster,
            clusteredBlocks: clusteredBlocks,
            totalBlocks: n,
            suspicious: suspicious
        };
    }


    /* ===================================================================== *
     *  DEEP INSPECT, heavy, on-demand, high-resolution pixel forensics.
     *  Never auto-runs (it downloads a large image and crunches every pixel);
     *  only fires when the user clicks the button inside the info box. Opens a
     *  modal with tabs: Overview · ELA · Sharpness · Exposure · Noise. Each
     *  analysis is wrapped so one failing never aborts the others.
     * ===================================================================== */
    var DEEP_MAX_SIDE = 4096;   // server thumbnail width we request (deep, but bounded)
    var DEEP_MAX_PIXELS = 24e6; // hard area cap so a 100 MP original can't OOM the tab
    var DEEP_DISPLAY_W = 760;   // on-screen size of result canvases

    function deepInspectUrl( fileTitle ) {
        return '/wiki/Special:FilePath/' + encodeURIComponent( fileTitle.replace( /^File:/, '' ) ) + '?width=' + DEEP_MAX_SIDE;
    }

    // "Hot" colormap: black → red → yellow → white for t in [0,1].
    function deepColormap( t ) {
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        var r = Math.min( 1, t * 3 ) * 255;
        var g = Math.min( 1, Math.max( 0, t * 3 - 1 ) ) * 255;
        var b = Math.min( 1, Math.max( 0, t * 3 - 2 ) ) * 255;
        return [ r | 0, g | 0, b | 0 ];
    }

    function mountDeepInspectButton( container, fileTitle, imageinfo, wt ) {
        if ( !container || !fileTitle || container.querySelector( '.fpc-deep-btn' ) ) return;
        var btn = document.createElement( 'button' );
        btn.type = 'button';
        btn.className = 'fpc-deep-btn';
        btn.textContent = '🔬 Deep inspect';
        btn.title = 'Heavy full-resolution pixel analysis (ELA · sharpness map · clipping · noise · resolution), informed by this file\'s camera/EXIF. Runs only when you click.';
        btn.addEventListener( 'click', function ( e ) { e.preventDefault(); e.stopPropagation(); openDeepInspect( fileTitle, imageinfo, wt ); } );
        container.appendChild( btn );
    }

    function deepDefer( fn ) { return new Promise( function ( res ) { setTimeout( function () { res( fn() ); }, 0 ); } ); }

    // Pull the facts the info box already knows (camera, ISO, aperture, genre,
    // native sensor MP) so Deep-Inspect conclusions can be contextualised:
    // high noise is normal at ISO 12800; soft corners are expected in macro;
    // and a file bigger than the camera's sensor is upscaling, full stop.
    function deepContext( imageinfo, wt ) {
        var C = { iso: null, fnum: null, focal35: null, make: '', model: '', cameraLabel: '', camKind: '', fileMP: 0, nativeMP: null, highResMp: null, genreKey: '', genreLabel: '', diffraction: 22 };
        if ( !imageinfo ) return C;
        C.fileMP = ( ( imageinfo.width || 0 ) * ( imageinfo.height || 0 ) ) / 1e6;
        var meta = {}; ( imageinfo.commonmetadata || [] ).forEach( function ( m ) { meta[ m.name ] = m.value; } );
        C.make = metaStr( meta.Make ); C.model = metaStr( meta.Model );
        C.lensModel = metaStr( meta.LensModel || meta.Lens || '' );
        try { C.lens = lensInfo( C.lensModel ); } catch ( e ) { C.lens = null; }
        C.iso = meta.ISOSpeedRatings ? parseInt( meta.ISOSpeedRatings, 10 ) : null;
        C.fnum = ( meta.FNumber || meta.ApertureValue ) ? parseFloat( exifNumber( meta.FNumber || meta.ApertureValue, 2 ) ) : null;
        C.focal35 = ( meta.FocalLengthIn35mmFormat || meta.FocalLengthIn35mmFilm ) ? parseInt( meta.FocalLengthIn35mmFormat || meta.FocalLengthIn35mmFilm, 10 ) : null;
        try { C.shutterTxt = meta.ExposureTime ? exifShutter( meta.ExposureTime ) : ''; } catch ( e ) { C.shutterTxt = ''; }
        try { var ct = classifyCamera( C.make, C.model, meta ); if ( ct ) { C.camKind = ct.kind || ''; C.cameraLabel = ct.label || ''; } } catch ( e ) {}
        try { var cam = ( C.make || C.model ) ? expectedMpForCamera( C.make, C.model ) : null; if ( cam ) { C.nativeMP = cam.mp; C.highResMp = cam.highResMp || null; } } catch ( e ) {}
        try { var g = genreForImage( imageinfo, wt ); if ( g ) { C.genreKey = g.key || ''; C.genreLabel = g.label || ''; } } catch ( e ) {}
        var mm = C.make + ' ' + C.model;
        if ( C.camKind === 'phone' || C.camKind === 'compact' ) C.diffraction = 8;
        else if ( /m43|olympus|panasonic|lumix|four thirds|om-/i.test( mm ) ) C.diffraction = 11;
        else if ( /fujifilm|x-t|x-h|x-pro|x100|aps-?c/i.test( mm ) || C.camKind === 'mirrorless' ) C.diffraction = 16;
        // Where diffraction is visible on this very sensor, from its pixel pitch,
        // when the sensor and its megapixels are known; the class values above
        // stay for phones and unlisted bodies.
        try {
            var dAp = ct ? diffractionApertures( sensorSpecs( ct, C.model, C.make ), cam ) : null;
            if ( dAp ) { C.diffraction = +fNumTxt( dAp.visible ); C.pixelPitch = dAp.pitch; }
        } catch ( e ) {}
        try { C.aperture = apertureContext( meta, C.lensModel ); } catch ( e ) { C.aperture = null; }
        return C;
    }

    // Expert-style synthesis: weigh each measured finding against the GENRE and
    // whether the lens/camera/settings support it. The same defect is acceptable
    // in one genre and disqualifying in another, a soft corner is fine for a
    // 600 mm wildlife shot, fatal for an architecture nomination.
    function deepSynthesis( C, M, verdicts ) {
        var g = C.genreKey || '', label = C.genreLabel || 'general photography';
        var lens = ( C.lensModel || '' ).toLowerCase();
        var isMacroLens = /macro|micro/.test( lens ) || !!( C.lens && C.lens.macro );
        var isTele = ( C.focal35 && C.focal35 >= 200 ) || /\b(?:600|500|400|300|150-600|200-600|100-400|100-500)\b/.test( lens ) || !!( C.lens && C.lens.focal && C.lens.focal[ 1 ] >= 200 );
        var sweetTxt = function ( s ) { return s[ 0 ] === s[ 1 ] ? 'f/' + s[ 0 ] : 'f/' + s[ 0 ] + '–' + s[ 1 ]; };
        var isWide = C.focal35 && C.focal35 <= 35;
        var fastAperture = C.fnum && C.fnum <= 2.8;
        var diffraction = C.fnum && C.fnum >= C.diffraction;
        var wideOpen = !!( C.aperture && C.aperture.wideOpen );
        var demandsCornerSharp = /landscape|architecture|aerial/.test( g );
        var demandsLowNoise = /landscape|architecture|product|repro|still/.test( g );
        var tolShallow = /macro|wildlife|portrait|bird/.test( g );
        var tolHighIso = /wildlife|bird|astro|sport|action|wedding|event|concert|night/.test( g );

        var expected = [], concern = [];

        if ( M.sharp ) {
            var soft = M.sharp.critPct < 20, softCorners = M.sharp.cornerRatio < 0.4;
            if ( tolShallow && ( soft || softCorners ) ) {
                expected.push( 'Low overall sharpness (' + M.sharp.critPct.toFixed( 0 ) + '% of the frame critically sharp) is by design for ' + label + ( isTele ? ' on a ' + ( C.focal35 ? C.focal35 + 'mm ' : '' ) + 'telephoto' : isMacroLens ? ' with a macro lens' : fastAperture ? ' at f/' + C.fnum : '' ) + ', most of the frame is intentional bokeh. The right test is whether the in-focus subject is tack-sharp, not the overall %.' );
            } else if ( ( soft || softCorners ) && diffraction ) {
                expected.push( 'Softness is consistent with diffraction at f/' + C.fnum + ' (past ~f/' + C.diffraction + ' for this sensor)' + ( isMacroLens ? ', the normal depth-vs-sharpness trade-off in macro' : '' ) + ', physics, not technique.' );
            } else if ( softCorners && demandsCornerSharp ) {
                concern.push( label.charAt( 0 ).toUpperCase() + label.slice( 1 ) + ' is judged on edge-to-edge sharpness, but the corners are soft' + ( C.fnum && !diffraction ? ' with no diffraction excuse at f/' + C.fnum : '' ) +
                    ( wideOpen ? ', shot wide open (one or two stops down usually sharpens the corners)' : '' ) + ', a real weakness here.' );
            } else if ( soft ) {
                concern.push( 'Only ' + M.sharp.critPct.toFixed( 0 ) + '% of the frame is critically sharp and neither the aperture (' + ( C.fnum ? 'f/' + C.fnum : 'n/a' ) + ') nor the genre explains it, check focus and shake.' );
            }
            // Lens-database context: sweet-spot aperture and known optical character.
            if ( C.lens && ( soft || softCorners ) ) {
                if ( C.fnum && C.lens.sweet && C.fnum > C.lens.sweet[ 1 ] + 0.4 && C.fnum >= C.diffraction - 1 ) {
                    expected.push( 'Shot at f/' + C.fnum + ', past the ' + C.lens.name + '’s sharpest aperture (~' + sweetTxt( C.lens.sweet ) + '), some softness is the lens stopped too far down.' );
                } else if ( softCorners && /soft corner|wide open/i.test( C.lens.note ) ) {
                    expected.push( 'Known trait of the ' + C.lens.name + ': ' + C.lens.note );
                }
            }
            if ( softCorners && wideOpen && !demandsCornerSharp && !( C.lens && /soft corner|wide open/i.test( C.lens.note || '' ) ) ) {
                expected.push( 'The corners are softer than the centre at f/' + C.fnum + ' with the lens wide open, where almost every lens is weakest at the edges; one or two stops down usually evens it out.' );
            }
        }
        if ( M.noise ) {
            if ( M.noise.noiseShadow > 9 ) {
                if ( tolHighIso && C.iso && C.iso >= 3200 ) expected.push( 'Shadow noise (σ ' + M.noise.noiseShadow.toFixed( 1 ) + ') is normal at ISO ' + C.iso + ', which ' + label + ' routinely needs, acceptable.' );
                else if ( C.iso && C.iso <= 200 ) concern.push( 'Noise at only ISO ' + C.iso + ' is unexpected' + ( demandsLowNoise ? '; ' + label + ' is judged strictly on cleanliness' : '' ) + ', likely a heavy crop or pushed shadows.' );
                else concern.push( 'Shadow noise is high (σ ' + M.noise.noiseShadow.toFixed( 1 ) + ')' + ( C.iso ? ' at ISO ' + C.iso : '' ) + ( demandsLowNoise ? ', and clean output matters for ' + label : '' ) + '.' );
            }
            if ( M.noise.blockRatio > 1.5 ) concern.push( 'Visible JPEG 8×8 blocking, over-compression that hurts in any genre.' );
        }
        if ( M.expo ) {
            if ( M.expo.blownPct > 2 ) {
                if ( /landscape|wildlife|bird|astro/.test( g ) && M.expo.blownPct < 5 ) expected.push( 'A little highlight clipping (' + M.expo.blownPct.toFixed( 1 ) + '%) is often unavoidable in ' + label + ' (bright sky, sun, speculars), acceptable if it is not on the subject.' );
                else concern.push( 'Blown highlights over ' + M.expo.blownPct.toFixed( 1 ) + '%, lost detail in the brightest areas.' );
            }
            if ( M.expo.crushedPct > 3 ) concern.push( 'Crushed shadows (' + M.expo.crushedPct.toFixed( 1 ) + '%) with no recoverable detail.' );
        }
        if ( M.freq ) {
            if ( M.freq.oversize ) concern.push( 'The file is larger than this camera\'s sensor can produce, upscaled in software, a hard problem in every genre.' );
            else if ( M.freq.effFraction < 0.6 ) {
                if ( tolShallow ) expected.push( 'Lower effective resolution matches the shallow-DoF look of ' + label + ', much of the frame is intentionally out of focus.' );
                else concern.push( 'Effective resolution (~' + M.freq.detailMP.toFixed( 1 ) + ' MP real) sits well below the pixel count, the image is soft for its size.' );
            }
            if ( M.freq.hasPeak ) concern.push( 'A periodic frequency pattern was found, check for moiré or a generative-AI grid.' );
        }

        var sit = [];
        if ( C.model || C.cameraLabel ) sit.push( C.model || C.cameraLabel );
        if ( C.lensModel ) sit.push( C.lensModel ); else if ( C.focal35 ) sit.push( C.focal35 + 'mm eq' );
        var sett = [];
        if ( C.fnum ) sett.push( 'f/' + C.fnum );
        if ( C.shutterTxt ) sett.push( C.shutterTxt );
        if ( C.iso ) sett.push( 'ISO ' + C.iso );
        var cap = label.charAt( 0 ).toUpperCase() + label.slice( 1 );
        var situation = cap + ( sit.length ? ' · ' + sit.join( ' + ' ) : '' ) + ( sett.length ? ' · ' + sett.join( ', ' ) : '' );

        var tone = concern.length >= 2 ? 'bad' : concern.length === 1 ? 'warn' : 'good';
        var verdict = concern.length
            ? 'Weighed against what ' + label + ' demands, ' + ( concern.length > 1 ? 'the genuine concerns remain' : 'the one genuine concern is' ) + ' below, the rest is explained by the gear and settings.'
            : ( expected.length
                ? 'Technically sound for ' + label + ': everything the pixel analysis flagged is explained by the genre, lens and settings. Decide it on composition and encyclopedic value.'
                : 'No technical issues found, and nothing the genre would even excuse. Decide it on composition and encyclopedic value.' );
        return { tone: tone, situation: situation, expected: expected, concern: concern, verdict: verdict };
    }

    function loadDeepImage( fileTitle ) {
        return new Promise( function ( resolve, reject ) {
            var img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = function () {
                try {
                    var nw = img.naturalWidth, nh = img.naturalHeight;
                    // Analyse natively, but downscale by AREA so a 100 MP original
                    // can't blow the tab's memory. Most FP files stay native.
                    var sc = ( nw * nh > DEEP_MAX_PIXELS ) ? Math.sqrt( DEEP_MAX_PIXELS / ( nw * nh ) ) : 1;
                    var w = Math.max( 1, Math.round( nw * sc ) ), h = Math.max( 1, Math.round( nh * sc ) );
                    var canvas = document.createElement( 'canvas' );
                    canvas.width = w; canvas.height = h;
                    var ctx = canvas.getContext( '2d' );
                    ctx.drawImage( img, 0, 0, w, h );
                    var data = ctx.getImageData( 0, 0, w, h ).data; // SecurityError if tainted
                    var luma = new Float32Array( w * h );
                    for ( var i = 0, p = 0; i < w * h; i++, p += 4 ) {
                        luma[ i ] = data[ p ] * 0.299 + data[ p + 1 ] * 0.587 + data[ p + 2 ] * 0.114;
                    }
                    resolve( { img: img, canvas: canvas, data: data, luma: luma, w: w, h: h, nativeW: nw, nativeH: nh } );
                } catch ( e ) { reject( e && e.name === 'SecurityError' ? 'tainted' : 'decode' ); }
            };
            img.onerror = function () { reject( 'load' ); };
            img.src = deepInspectUrl( fileTitle );
        } );
    }

    // Composite a scaled-down copy of the source image into a display canvas,
    // optionally with an overlay canvas painted on top.
    function deepDisplayCanvas( srcCanvas, overlay, overlayAlpha, baseDim ) {
        var w = srcCanvas.width, h = srcCanvas.height;
        var s = Math.min( 1, DEEP_DISPLAY_W / w );
        var dw = Math.max( 1, Math.round( w * s ) ), dh = Math.max( 1, Math.round( h * s ) );
        var c = document.createElement( 'canvas' );
        c.width = dw; c.height = dh;
        var ctx = c.getContext( '2d' );
        ctx.drawImage( srcCanvas, 0, 0, dw, dh );
        if ( baseDim ) { ctx.fillStyle = 'rgba(0,0,0,' + baseDim + ')'; ctx.fillRect( 0, 0, dw, dh ); }
        if ( overlay ) {
            ctx.globalAlpha = ( overlayAlpha === undefined ? 1 : overlayAlpha );
            ctx.imageSmoothingEnabled = ( overlay.width < dw ); // smooth heatmaps, crisp pixel overlays
            ctx.drawImage( overlay, 0, 0, dw, dh );
            ctx.globalAlpha = 1;
        }
        return c;
    }

    function deepPct( x, n ) { return n ? ( 100 * x / n ).toFixed( x / n < 0.001 ? 3 : 2 ) + '%' : '0%'; }

    // ── Exposure: clipping overlay + per-channel & luma histograms ──────────
    function deepExposure( D ) {
        var w = D.w, h = D.h, data = D.data, n = w * h;
        var hY = new Float64Array( 256 ), hR = new Float64Array( 256 ), hG = new Float64Array( 256 ), hB = new Float64Array( 256 );
        var blown = 0, crushed = 0, clipR = 0, clipG = 0, clipB = 0;
        var ov = document.createElement( 'canvas' ); ov.width = w; ov.height = h;
        var octx = ov.getContext( '2d' );
        var oimg = octx.createImageData( w, h ), od = oimg.data;
        for ( var i = 0, p = 0; i < n; i++, p += 4 ) {
            var r = data[ p ], g = data[ p + 1 ], b = data[ p + 2 ];
            var y = D.luma[ i ] | 0;
            hY[ y ]++; hR[ r ]++; hG[ g ]++; hB[ b ]++;
            if ( r >= 250 ) clipR++; if ( g >= 250 ) clipG++; if ( b >= 250 ) clipB++;
            if ( r >= 252 && g >= 252 && b >= 252 ) { blown++; od[ p ] = 255; od[ p + 1 ] = 45; od[ p + 2 ] = 45; od[ p + 3 ] = 200; }
            else if ( y <= 4 ) { crushed++; od[ p ] = 60; od[ p + 1 ] = 110; od[ p + 2 ] = 255; od[ p + 3 ] = 200; }
        }
        octx.putImageData( oimg, 0, 0 );
        // histogram strip
        var hist = document.createElement( 'canvas' ); hist.width = 256; hist.height = 90;
        var hctx = hist.getContext( '2d' );
        hctx.fillStyle = '#0b0f17'; hctx.fillRect( 0, 0, 256, 90 );
        function drawHist( hh, color, mode ) {
            var max = 0; for ( var k = 1; k < 255; k++ ) if ( hh[ k ] > max ) max = hh[ k ];
            if ( !max ) return;
            hctx.globalCompositeOperation = mode || 'lighter';
            hctx.fillStyle = color;
            for ( var x = 0; x < 256; x++ ) {
                var v = Math.min( 1, hh[ x ] / max ) * 88;
                hctx.fillRect( x, 90 - v, 1, v );
            }
        }
        drawHist( hR, 'rgba(239,68,68,0.8)' ); drawHist( hG, 'rgba(34,197,94,0.8)' ); drawHist( hB, 'rgba(59,130,246,0.8)' );
        drawHist( hY, 'rgba(255,255,255,0.5)' );
        hctx.globalCompositeOperation = 'source-over';
        var html = '<div class="fpc-deep-stat">' +
            '<b>Blown highlights</b> (R,G,B all ≥252): ' + deepPct( blown, n ) +
            ' · <b>Crushed shadows</b> (luma ≤4): ' + deepPct( crushed, n ) + '<br>' +
            'Per-channel clipped ≥250, <span style="color:#f87171">R ' + deepPct( clipR, n ) + '</span> · ' +
            '<span style="color:#4ade80">G ' + deepPct( clipG, n ) + '</span> · ' +
            '<span style="color:#60a5fa">B ' + deepPct( clipB, n ) + '</span></div>' +
            '<div class="fpc-deep-note">Red = clipped highlights, blue = blocked shadows on the photo. A little highlight clipping (speculars, sun) is normal; large red areas on the subject lose detail. Per-channel clipping can mean a colour cast even when luma looks fine.</div>';
        // ── personalised conclusion from THIS image's numbers ──
        var bP = 100 * blown / n, cP = 100 * crushed / n;
        var chans = [ 100 * clipR / n, 100 * clipG / n, 100 * clipB / n ];
        var maxC = Math.max.apply( null, chans ), minC = Math.min.apply( null, chans );
        var vt = 'good', parts = [];
        if ( bP > 2 ) { vt = 'bad'; parts.push( 'Highlights are clipping across ' + bP.toFixed( 1 ) + '% of the frame, detail is gone in the brightest areas; check whether it falls on the subject or just sky/speculars.' ); }
        else if ( bP > 0.3 ) { vt = 'warn'; parts.push( 'Minor highlight clipping (' + bP.toFixed( 2 ) + '%), most likely speculars or bright sky, usually acceptable.' ); }
        if ( cP > 3 ) { vt = 'bad'; parts.push( 'Shadows are blocking up (' + cP.toFixed( 1 ) + '%) with lost detail in the darks.' ); }
        else if ( cP > 0.8 ) { if ( vt === 'good' ) vt = 'warn'; parts.push( 'Some shadow clipping (' + cP.toFixed( 2 ) + '%).' ); }
        if ( maxC > 1 && maxC > minC * 3 && maxC - minC > 1 ) { if ( vt === 'good' ) vt = 'warn'; parts.push( 'One channel clips far more than the others, a saturated hue is blowing out (possible colour cast).' ); }
        if ( !parts.length ) parts.push( 'Exposure is well controlled, negligible clipping at both ends and a full tonal range.' );
        return { overlay: deepDisplayCanvas( D.canvas, ov, 1 ), extra: hist, html: html, verdict: { tone: vt, text: parts.join( ' ' ) }, summary: 'Blown ' + deepPct( blown, n ) + ' · crushed ' + deepPct( crushed, n ), metrics: { blownPct: bP, crushedPct: cP } };
    }

    // ── Sharpness / focus map (tile gradient energy) ────────────────────────
    function deepSharpness( D, C ) {
        var w = D.w, h = D.h, L = D.luma;
        var TILE = Math.max( 6, Math.round( Math.min( w, h ) / 64 ) );
        var cols = Math.floor( w / TILE ), rows = Math.floor( h / TILE );
        if ( cols < 4 || rows < 4 ) return { html: '<div class="fpc-deep-note">Image too small for a sharpness map.</div>' };
        var vals = new Float32Array( cols * rows ), max = 0;
        for ( var ty = 0; ty < rows; ty++ ) for ( var tx = 0; tx < cols; tx++ ) {
            var e = 0, cnt = 0, x0 = tx * TILE, y0 = ty * TILE;
            for ( var yy = 1; yy < TILE; yy++ ) for ( var xx = 1; xx < TILE; xx++ ) {
                var idx = ( y0 + yy ) * w + ( x0 + xx );
                var gx = L[ idx ] - L[ idx - 1 ], gy = L[ idx ] - L[ idx - w ];
                e += gx * gx + gy * gy; cnt++;
            }
            var v = cnt ? e / cnt : 0; vals[ ty * cols + tx ] = v; if ( v > max ) max = v;
        }
        var hm = document.createElement( 'canvas' ); hm.width = cols; hm.height = rows;
        var hctx = hm.getContext( '2d' ), him = hctx.createImageData( cols, rows ), hd = him.data;
        for ( var t = 0; t < cols * rows; t++ ) {
            var nv = max ? Math.sqrt( vals[ t ] / max ) : 0; // perceptual
            // dark -> green ramp
            hd[ t * 4 ] = ( ( 1 - nv ) * 30 ) | 0;
            hd[ t * 4 + 1 ] = ( 40 + nv * 215 ) | 0;
            hd[ t * 4 + 2 ] = ( ( 1 - nv ) * 60 ) | 0;
            hd[ t * 4 + 3 ] = 255;
        }
        hctx.putImageData( him, 0, 0 );
        var crit = 0; for ( var ci = 0; ci < cols * rows; ci++ ) if ( max && Math.sqrt( vals[ ci ] / max ) > 0.55 ) crit++;
        var critPct = 100 * crit / ( cols * rows );
        // centre vs corners
        function regionMean( cx0, cy0, cx1, cy1 ) {
            var s = 0, c = 0; for ( var yy = cy0; yy < cy1; yy++ ) for ( var xx = cx0; xx < cx1; xx++ ) { s += vals[ yy * cols + xx ]; c++; } return c ? s / c : 0;
        }
        var cw = Math.max( 1, ( cols / 4 ) | 0 ), ch = Math.max( 1, ( rows / 4 ) | 0 );
        var centre = regionMean( ( cols / 2 - cw / 2 ) | 0, ( rows / 2 - ch / 2 ) | 0, ( cols / 2 + cw / 2 ) | 0, ( rows / 2 + ch / 2 ) | 0 );
        var corners = ( regionMean( 0, 0, cw, ch ) + regionMean( cols - cw, 0, cols, ch ) + regionMean( 0, rows - ch, cw, rows ) + regionMean( cols - cw, rows - ch, cols, rows ) ) / 4;
        var ratio = centre > 0 ? corners / centre : 1;
        var cornerNote = ratio < 0.35 ? 'Corners are much softer than the centre (' + ( ratio * 100 ).toFixed( 0 ) + '%), typical of a wide-open or lower-grade lens; fine for some genres, weak for architecture/repro.'
            : ratio < 0.6 ? 'Corners somewhat softer than the centre (' + ( ratio * 100 ).toFixed( 0 ) + '%).'
            : 'Corner-to-centre sharpness is fairly even (' + ( ratio * 100 ).toFixed( 0 ) + '%).';
        var svt = 'good', sparts = [];
        var lensLc = ( C && C.lensModel || '' ).toLowerCase();
        var shallowTol = C && ( /macro|wildlife|portrait|bird/.test( C.genreKey ) || /macro|micro/.test( lensLc ) || ( C.focal35 && C.focal35 >= 180 ) || ( C.fnum && C.fnum <= 2.8 ) );
        var diffraction = C && C.fnum && C.fnum >= C.diffraction;
        var gName = C && ( C.genreLabel || C.genreKey ) ? ( C.genreLabel || C.genreKey ) : '';
        var gearWhy = C && C.focal35 >= 180 ? ' on a ' + C.focal35 + 'mm telephoto' : ( /macro|micro/.test( lensLc ) ? ' with a macro lens' : ( C && C.fnum && C.fnum <= 2.8 ? ' at f/' + C.fnum : '' ) );
        if ( shallowTol ) {
            // For shallow-DoF work a low "critically sharp %" is BY DESIGN (bokeh):
            // don't alarm, and don't drag in architecture. Ask the right question.
            if ( critPct < 25 ) {
                sparts.push( 'Only ' + critPct.toFixed( 0 ) + '% of the frame is critically sharp, but that is exactly what ' + ( gName || 'a shallow-depth-of-field shot' ) + gearWhy + ' should look like: most of the frame is intentional bokeh. The overall % is not the right measure here, what matters is that the in-focus subject (eyes, key detail) is tack-sharp. Verify the subject at 100%.' );
            } else {
                sparts.push( critPct.toFixed( 0 ) + '% of the frame carries crisp detail, ample for ' + ( gName || 'this style' ) + '.' );
            }
            if ( ratio < 0.4 ) sparts.push( 'Soft corners are normal and not judged for this type of shot.' );
        } else {
            // Genres where overall and corner sharpness genuinely matter.
            if ( critPct < 8 ) { svt = 'bad'; sparts.push( 'Only ' + critPct.toFixed( 0 ) + '% of the frame is critically sharp, soft overall; check for missed focus or motion blur before supporting.' ); }
            else if ( critPct < 20 ) { svt = 'warn'; sparts.push( 'Just ' + critPct.toFixed( 0 ) + '% of the frame is critically sharp, confirm the key detail is tack-sharp.' ); }
            else { sparts.push( critPct.toFixed( 0 ) + '% of the frame carries crisp detail.' ); }
            if ( ratio < 0.35 ) {
                if ( svt === 'good' ) svt = 'warn';
                sparts.push( 'Corners are much softer than the centre (' + ( ratio * 100 ).toFixed( 0 ) + '%)' + ( /landscape|architecture|aerial/.test( ( C && C.genreKey ) || '' ) ? ', a real weakness for ' + gName + ', which is judged on edge-to-edge sharpness' : '' ) + '.' );
            } else if ( ratio > 0.7 ) { sparts.push( 'Sharpness holds up evenly from centre to corners.' ); }
            if ( ( svt !== 'good' ) && diffraction ) {
                sparts.push( 'Some of this is diffraction at f/' + C.fnum + ' (past ~f/' + C.diffraction + ' for this sensor), physics, not technique.' );
                if ( svt === 'bad' ) svt = 'warn';
            }
        }
        var html = '<div class="fpc-deep-stat"><b>Centre vs corners:</b> ' + cornerNote + '</div>' +
            '<div class="fpc-deep-note">Greener = more local detail (sharper); dark = soft/out-of-focus or smooth sky. Use it to check the intended subject is the sharpest thing and to spot missed focus or motion blur. Smooth backgrounds and bokeh read as dark, that is normal.</div>';
        return { overlay: deepDisplayCanvas( D.canvas, hm, 0.78, 0.45 ), html: html, verdict: { tone: svt, text: sparts.join( ' ' ) }, summary: critPct.toFixed( 0 ) + '% critically sharp · corner/centre ' + ( ratio * 100 ).toFixed( 0 ) + '%', metrics: { critPct: critPct, cornerRatio: ratio } };
    }

    // ── Noise + JPEG blocking + banding + chromatic aberration ──────────────
    function deepNoise( D, C ) {
        var w = D.w, h = D.h, L = D.luma, data = D.data;
        var TILE = 16, cols = Math.floor( w / TILE ), rows = Math.floor( h / TILE );
        var flatSigmas = [], shadowSig = [], midSig = [];
        for ( var ty = 0; ty < rows; ty++ ) for ( var tx = 0; tx < cols; tx++ ) {
            var x0 = tx * TILE, y0 = ty * TILE, s = 0, s2 = 0, gsum = 0, c = 0;
            for ( var yy = 0; yy < TILE; yy++ ) for ( var xx = 0; xx < TILE; xx++ ) {
                var idx = ( y0 + yy ) * w + ( x0 + xx ), v = L[ idx ];
                s += v; s2 += v * v; c++;
                if ( xx ) gsum += Math.abs( v - L[ idx - 1 ] );
            }
            var mean = s / c, varr = s2 / c - mean * mean, sigma = varr > 0 ? Math.sqrt( varr ) : 0;
            var grad = gsum / c;
            // "flat" = low directional gradient. There sigma ≈ noise, not detail.
            if ( grad < 2.2 ) {
                flatSigmas.push( sigma );
                if ( mean < 60 ) shadowSig.push( sigma ); else if ( mean < 200 ) midSig.push( sigma );
            }
        }
        function median( arr ) { if ( !arr.length ) return 0; arr.sort( function ( a, b ) { return a - b; } ); return arr[ arr.length >> 1 ]; }
        var noiseMid = median( midSig ), noiseShadow = median( shadowSig ), noiseFlat = median( flatSigmas );
        // JPEG 8×8 blockiness: luma discontinuity ON the grid vs off it.
        var onB = 0, onC = 0, offB = 0, offC = 0;
        for ( var y = 0; y < h; y++ ) for ( var x = 8; x < w; x++ ) {
            var d = Math.abs( L[ y * w + x ] - L[ y * w + x - 1 ] );
            if ( x % 8 === 0 ) { onB += d; onC++; } else { offB += d; offC++; }
        }
        var blockRatio = ( offC && onC && ( offB / offC ) > 0.01 ) ? ( onB / onC ) / ( offB / offC ) : 1;
        // Chromatic aberration, measure the colour fringe that is LOCAL to the
        // edge, not the scene's own colour. Raw |R-B| at an edge is a false
        // positive on any coloured boundary (a red flower on blue sky is not CA).
        // Real lateral CA adds an R/B misregistration fringe AT the transition
        // that is absent a few pixels to either side, so we subtract the R-B
        // already present on both flat sides and keep only the edge excess. We
        // also require the fringe to sit on a near-NEUTRAL edge (both sides low
        // chroma), coloured edges are excluded, which is where CA is visible
        // and judged. This removed the bulk of the earlier false positives.
        var caSum = 0, caN = 0;
        for ( var yy2 = 2; yy2 < h - 2; yy2 += 2 ) for ( var xx2 = 4; xx2 < w - 4; xx2 += 2 ) {
            var id = yy2 * w + xx2;
            if ( Math.abs( L[ id ] - L[ id - 1 ] ) <= 32 ) continue; // need a strong luma edge
            var pl = ( id - 4 ) * 4, pr = ( id + 3 ) * 4;
            var rbLeft = data[ pl ] - data[ pl + 2 ], rbRight = data[ pr ] - data[ pr + 2 ];
            // Skip intrinsically coloured edges: if either flat side is already
            // strongly tinted, any R-B here is scene colour, not a CA fringe.
            if ( Math.abs( rbLeft ) > 35 || Math.abs( rbRight ) > 35 ) continue;
            var pe = id * 4;
            var rbEdge = ( ( data[ pe ] - data[ pe + 2 ] ) + ( data[ pe - 4 ] - data[ pe - 2 ] ) ) / 2;
            caSum += Math.abs( rbEdge - ( rbLeft + rbRight ) / 2 );
            caN++;
        }
        var caIdx = caN ? caSum / caN : 0;
        var blockTxt = blockRatio > 1.6 ? 'visible (×' + blockRatio.toFixed( 2 ) + ' on the 8-px grid), likely heavy JPEG compression'
            : blockRatio > 1.25 ? 'mild (×' + blockRatio.toFixed( 2 ) + ')' : 'not detected (×' + blockRatio.toFixed( 2 ) + ')';
        var caTxt = caIdx > 26 ? 'noticeable edge fringing (' + caIdx.toFixed( 0 ) + ')' : caIdx > 15 ? 'mild (' + caIdx.toFixed( 0 ) + ')' : 'low (' + caIdx.toFixed( 0 ) + ')';
        var html = '<div class="fpc-deep-stat">' +
            '<b>Noise σ</b>, shadows: ' + noiseShadow.toFixed( 1 ) + ' · midtones: ' + noiseMid.toFixed( 1 ) + ' · overall flat: ' + noiseFlat.toFixed( 1 ) + '<br>' +
            '<b>JPEG 8×8 blocking:</b> ' + blockTxt + '<br>' +
            '<b>Chromatic aberration</b> (R/B split at edges): ' + caTxt + '</div>' +
            '<div class="fpc-deep-note">Noise σ is the luminance standard deviation in flat patches (≈ grain). σ under ~3 is clean; shadow σ above ~8 shows up at 100%. Very low σ everywhere can mean heavy denoise (waxy detail). Blocking points to over-compression; CA is purple/green fringing fixable in post.</div>';
        var nvt = 'good', nparts = [];
        if ( noiseShadow > 9 ) { nvt = 'warn'; nparts.push( 'Shadow noise is high (σ ' + noiseShadow.toFixed( 1 ) + '), grain will show at 100% in the darks.' ); }
        if ( noiseFlat > 0 && noiseFlat < 1.1 && noiseMid < 1.1 ) { if ( nvt === 'good' ) nvt = 'warn'; nparts.push( 'Flat areas are unusually clean (σ ' + noiseFlat.toFixed( 1 ) + '), possible heavy denoise; look for waxy, smeared fine detail.' ); }
        if ( blockRatio > 1.6 ) { nvt = 'bad'; nparts.push( 'Visible JPEG 8×8 blocking (×' + blockRatio.toFixed( 2 ) + '), the file is over-compressed; gradients and fine detail suffer.' ); }
        else if ( blockRatio > 1.25 ) { if ( nvt === 'good' ) nvt = 'warn'; nparts.push( 'Mild JPEG blocking (×' + blockRatio.toFixed( 2 ) + ').' ); }
        if ( caIdx > 30 ) { if ( nvt === 'good' ) nvt = 'warn'; nparts.push( 'Noticeable colour fringing localised on neutral high-contrast edges (likely lateral CA), check edges at 100%; usually correctable.' ); }
        // Context from the info box. Judge noise against the ISO it was shot at.
        if ( C && C.iso ) {
            if ( noiseShadow > 9 && C.iso >= 3200 ) { nparts.push( 'At ISO ' + C.iso + ' this much shadow noise is expected and acceptable for the exposure.' ); if ( nvt === 'warn' ) nvt = 'good'; }
            else if ( noiseShadow > 8 && C.iso <= 200 ) { nparts.push( 'Noticeable noise at only ISO ' + C.iso + ' is unusual, likely a heavy crop, pushed shadows, or a long exposure.' ); if ( nvt === 'good' ) nvt = 'warn'; }
            else if ( noiseFlat > 0 && noiseFlat < 1.1 && C.iso >= 1600 ) { nparts.push( 'Very clean for ISO ' + C.iso + ', consistent with capable high-ISO hardware or (watch for) aggressive denoise.' ); }
        }
        if ( !nparts.length ) nparts.push( 'Clean: low noise, no compression blocking, negligible fringing.' );
        return { html: html, verdict: { tone: nvt, text: nparts.join( ' ' ) }, summary: 'noise σ ' + noiseFlat.toFixed( 1 ) + ' · block ×' + blockRatio.toFixed( 2 ), metrics: { noiseFlat: noiseFlat, noiseShadow: noiseShadow, blockRatio: blockRatio, caIdx: caIdx } };
    }

    // ── ELA visual heatmap + reuse of the block clustering stats ────────────
    function deepEla( D ) {
        return new Promise( function ( resolve ) {
            try {
                D.canvas.toBlob( function ( blob ) {
                    if ( !blob ) { resolve( { html: '<div class="fpc-deep-note">ELA unavailable (re-encode failed).</div>' } ); return; }
                    var url2 = URL.createObjectURL( blob );
                    var img2 = new Image();
                    img2.onload = function () {
                        try {
                            var w = D.w, h = D.h;
                            var c2 = document.createElement( 'canvas' ); c2.width = w; c2.height = h;
                            var x2 = c2.getContext( '2d' ); x2.drawImage( img2, 0, 0, w, h );
                            var b = x2.getImageData( 0, 0, w, h ).data;
                            URL.revokeObjectURL( url2 );
                            var a = D.data;
                            var heat = document.createElement( 'canvas' ); heat.width = w; heat.height = h;
                            var hctx = heat.getContext( '2d' ), him = hctx.createImageData( w, h ), hd = him.data;
                            var SCALE = 14;
                            for ( var i = 0, p = 0; i < w * h; i++, p += 4 ) {
                                var err = ( Math.abs( a[ p ] - b[ p ] ) + Math.abs( a[ p + 1 ] - b[ p + 1 ] ) + Math.abs( a[ p + 2 ] - b[ p + 2 ] ) ) / 3;
                                var t = Math.min( 1, err * SCALE / 255 ), cm = deepColormap( t );
                                hd[ p ] = cm[ 0 ]; hd[ p + 1 ] = cm[ 1 ]; hd[ p + 2 ] = cm[ 2 ]; hd[ p + 3 ] = 255;
                            }
                            hctx.putImageData( him, 0, 0 );
                            var stats = computeElaMetrics( a, b, w, h );
                            var sline = stats
                                ? ( '<b>Block stats:</b> peak error ' + stats.peakRatio.toFixed( 1 ) + '× the mean across ' + stats.totalBlocks + ' blocks; ' +
                                    stats.suspiciousBlocks + ' high-error block' + ( stats.suspiciousBlocks === 1 ? '' : 's' ) + ' forming ' + stats.clusterCount + ' cluster' + ( stats.clusterCount === 1 ? '' : 's' ) +
                                    ' (largest ' + stats.largestCluster + '). ' + ( stats.suspicious ? '<span style="color:#fbbf24">Clustered hotspots, worth a close look.</span>' : 'No clustered hotspots.' ) )
                                : 'Image too small for block stats.';
                            var html = '<div class="fpc-deep-stat">' + sline + '</div>' +
                                '<div class="fpc-deep-note">Brighter = larger re-compression error. Real photos re-compress evenly, so a uniform texture is expected; <b>bright clusters that follow an object\'s outline</b> can hint at clone-stamping, composites or generative fill, but selective sharpening, masks, stitched panoramas and HDR also light up. A heuristic prompt to look closer, never proof. Edges and high-detail areas are naturally brighter.</div>';
                            var evd = ( stats && stats.suspicious )
                                ? { tone: 'warn', text: 'ELA flags ' + stats.clusterCount + ' clustered hotspot' + ( stats.clusterCount === 1 ? '' : 's' ) + ' (peak ×' + stats.peakRatio.toFixed( 1 ) + ' the mean error). Inspect those areas at 100% for clone-stamping, composites or generative fill, but selective sharpening, masked grades, stitched panoramas and HDR also trigger this. This is a prompt to look, never proof.' }
                                : { tone: 'good', text: 'No clustered ELA anomalies, consistent with a single unedited capture, within ELA\'s limits (it can only flag suspicious clustering, never clear an image).' };
                            resolve( { overlay: deepDisplayCanvas( heat, null, 1 ), html: html, verdict: evd, summary: stats ? ( 'ELA peak ×' + stats.peakRatio.toFixed( 1 ) + ( stats.suspicious ? ' ⚠' : '' ) ) : 'ELA n/a' } );
                        } catch ( e ) { resolve( { html: '<div class="fpc-deep-note">ELA failed: ' + ( e && e.message || e ) + '</div>' } ); }
                    };
                    img2.onerror = function () { URL.revokeObjectURL( url2 ); resolve( { html: '<div class="fpc-deep-note">ELA re-encode could not be read.</div>' } ); };
                    img2.src = url2;
                }, 'image/jpeg', 0.9 );
            } catch ( e ) { resolve( { html: '<div class="fpc-deep-note">ELA unavailable in this browser.</div>' } ); }
        } );
    }

    // In-place iterative radix-2 Cooley–Tukey FFT (re/im are Float64Array, len = 2^k).
    function fft1d( re, im, inverse ) {
        var n = re.length, i, j, bit, len, s, k;
        for ( i = 1, j = 0; i < n; i++ ) {
            for ( bit = n >> 1; j & bit; bit >>= 1 ) j ^= bit;
            j ^= bit;
            if ( i < j ) { var tr = re[ i ]; re[ i ] = re[ j ]; re[ j ] = tr; var ti = im[ i ]; im[ i ] = im[ j ]; im[ j ] = ti; }
        }
        for ( len = 2; len <= n; len <<= 1 ) {
            var ang = ( inverse ? 2 : -2 ) * Math.PI / len, wr = Math.cos( ang ), wi = Math.sin( ang );
            for ( s = 0; s < n; s += len ) {
                var cr = 1, ci = 0;
                for ( k = 0; k < ( len >> 1 ); k++ ) {
                    var a = s + k, b = a + ( len >> 1 );
                    var xr = re[ b ] * cr - im[ b ] * ci, xi = re[ b ] * ci + im[ b ] * cr;
                    re[ b ] = re[ a ] - xr; im[ b ] = im[ a ] - xi;
                    re[ a ] += xr; im[ a ] += xi;
                    var ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
                }
            }
        }
        if ( inverse ) for ( i = 0; i < n; i++ ) { re[ i ] /= n; im[ i ] /= n; }
    }

    // Frequency-domain forensics: detect upscaling / effective resolution and
    // periodic artefacts. Analysed on the MOST DETAILED native crop (a flat sky
    // crop would falsely read as low-resolution), so the spectrum reflects the
    // true detail ceiling of the capture.
    function deepFrequency( D, C ) {
        var w = D.w, h = D.h, L = D.luma;
        var N = 1024; if ( w < N || h < N ) N = 512; if ( w < N || h < N ) N = 256; if ( w < N || h < N ) return { html: '<div class="fpc-deep-note">Image too small for frequency analysis.</div>' };
        // Pick the highest-variance candidate crop (most detail).
        var cands = [ [ ( w - N ) >> 1, ( h - N ) >> 1 ], [ 0, 0 ], [ w - N, 0 ], [ 0, h - N ], [ w - N, h - N ], [ ( w - N ) >> 1, 0 ], [ ( w - N ) >> 1, h - N ] ];
        var best = cands[ 0 ], bestVar = -1;
        cands.forEach( function ( o ) {
            var s = 0, s2 = 0, step = 7;
            for ( var y = 0; y < N; y += step ) for ( var x = 0; x < N; x += step ) { var v = L[ ( o[ 1 ] + y ) * w + ( o[ 0 ] + x ) ]; s += v; s2 += v * v; }
            var nn = Math.ceil( N / step ) * Math.ceil( N / step ), vv = s2 / nn - ( s / nn ) * ( s / nn );
            if ( vv > bestVar ) { bestVar = vv; best = o; }
        } );
        var ox = best[ 0 ], oy = best[ 1 ];
        var re = new Float64Array( N * N ), im = new Float64Array( N * N );
        var mean = 0, i, x, y; for ( i = 0; i < N * N; i++ ) { y = ( i / N ) | 0; x = i % N; mean += L[ ( oy + y ) * w + ( ox + x ) ]; } mean /= N * N;
        var win = new Float64Array( N ); for ( i = 0; i < N; i++ ) win[ i ] = 0.5 - 0.5 * Math.cos( 2 * Math.PI * i / ( N - 1 ) );
        for ( y = 0; y < N; y++ ) for ( x = 0; x < N; x++ ) { re[ y * N + x ] = ( L[ ( oy + y ) * w + ( ox + x ) ] - mean ) * win[ x ] * win[ y ]; }
        var rr = new Float64Array( N ), ri = new Float64Array( N );
        for ( y = 0; y < N; y++ ) { for ( x = 0; x < N; x++ ) { rr[ x ] = re[ y * N + x ]; ri[ x ] = im[ y * N + x ]; } fft1d( rr, ri, false ); for ( x = 0; x < N; x++ ) { re[ y * N + x ] = rr[ x ]; im[ y * N + x ] = ri[ x ]; } }
        for ( x = 0; x < N; x++ ) { for ( y = 0; y < N; y++ ) { rr[ y ] = re[ y * N + x ]; ri[ y ] = im[ y * N + x ]; } fft1d( rr, ri, false ); for ( y = 0; y < N; y++ ) { re[ y * N + x ] = rr[ y ]; im[ y * N + x ] = ri[ y ]; } }
        // Radial power spectrum (freq index folds at N/2).
        var half = N >> 1, radial = new Float64Array( half ), rcnt = new Float64Array( half );
        var maxMag = 0, peakOff = 0;
        for ( y = 0; y < N; y++ ) { var fy = y < half ? y : N - y; for ( x = 0; x < N; x++ ) {
            var fx = x < half ? x : N - x, r = Math.round( Math.sqrt( fx * fx + fy * fy ) );
            var mag = re[ y * N + x ] * re[ y * N + x ] + im[ y * N + x ] * im[ y * N + x ];
            if ( r < half ) { radial[ r ] += mag; rcnt[ r ]++; }
            // strongest off-axis, mid/high-freq component → periodic pattern hint
            if ( fx > 6 && fy > 6 && ( fx + fy ) > half * 0.5 && mag > maxMag ) { maxMag = mag; }
            if ( ( fx > 3 && fy > 3 ) && ( fx + fy ) > 10 ) peakOff += mag;
        } }
        for ( i = 0; i < half; i++ ) if ( rcnt[ i ] ) radial[ i ] /= rcnt[ i ];
        // Reference low-freq energy and noise floor.
        var refLow = ( radial[ 2 ] + radial[ 3 ] + radial[ 4 ] + radial[ 5 ] ) / 4 || 1;
        var floor = 0, fc = 0; for ( i = half - 4; i < half; i++ ) { floor += radial[ i ]; fc++; } floor = fc ? floor / fc : 0;
        // Cutoff: largest radius whose (smoothed) power stays above max(floor*4, refLow*8e-4).
        var thr = Math.max( floor * 4, refLow * 8e-4 ), cutoff = 1;
        for ( i = 4; i < half - 1; i++ ) { var sm = ( radial[ i - 1 ] + radial[ i ] + radial[ i + 1 ] ) / 3; if ( sm > thr ) cutoff = i; }
        var effFraction = cutoff / half;
        // Cliff steepness: how fast it falls just past the cutoff (interpolation = sharp cliff).
        var below = radial[ Math.min( half - 1, cutoff + 3 ) ] || floor + 1e-9;
        var cliff = ( radial[ cutoff ] || 1 ) / ( below + 1e-9 );
        // Periodic peak strength relative to the broadband mid-band energy.
        var periodic = peakOff > 0 ? maxMag / ( peakOff / ( half * half ) ) : 0;
        var hasPeak = periodic > 1500 && maxMag > floor * 50;

        var analMP = ( w * h ) / 1e6, nominalMP = ( ( D.nativeW || w ) * ( D.nativeH || h ) ) / 1e6;
        var detailMP = analMP * effFraction * effFraction;

        // 2D log-magnitude spectrum image (fft-shifted: DC centred).
        var spec = document.createElement( 'canvas' ); spec.width = N; spec.height = N;
        var sctx = spec.getContext( '2d' ), sim = sctx.createImageData( N, N ), sd = sim.data;
        var lmax = 0; for ( i = 0; i < N * N; i++ ) { var m2 = Math.log( 1 + Math.sqrt( re[ i ] * re[ i ] + im[ i ] * im[ i ] ) ); if ( m2 > lmax ) lmax = m2; }
        for ( y = 0; y < N; y++ ) for ( x = 0; x < N; x++ ) {
            var sx = ( x + half ) % N, sy = ( y + half ) % N, src = sy * N + sx;
            var g = lmax ? ( Math.log( 1 + Math.sqrt( re[ src ] * re[ src ] + im[ src ] * im[ src ] ) ) / lmax * 255 ) | 0 : 0;
            var di = ( y * N + x ) * 4; sd[ di ] = g; sd[ di + 1 ] = g; sd[ di + 2 ] = g; sd[ di + 3 ] = 255;
        }
        sctx.putImageData( sim, 0, 0 );

        // Cross-check the file's pixel count against the camera's KNOWN native
        // resolution (from the info-box camera DB). A file materially larger than
        // the sensor can produce is upscaling regardless of the spectrum, the
        // single most decisive cue, so it leads the verdict when available.
        var camNative = C && C.nativeMP ? C.nativeMP : null;
        var camCeil = ( C && C.highResMp ) ? C.highResMp : ( camNative ? camNative * 1.1 : null );
        var oversize = camCeil && nominalMP > camCeil * 1.18;

        var vt = 'good', parts = [];
        var fracTxt = ( effFraction * 100 ).toFixed( 0 ) + '%';
        if ( oversize ) {
            vt = 'bad';
            parts.push( 'The file is ' + nominalMP.toFixed( 1 ) + ' MP but ' + escapeAttr( C.cameraLabel || ( C.make + ' ' + C.model ).trim() || 'this camera' ) + ' captures only ~' + camNative.toFixed( 0 ) + ' MP natively' + ( C.highResMp ? ' (' + C.highResMp + ' MP in pixel-shift)' : '' ) + ', so the image was enlarged beyond the sensor, i.e. upscaled in software.' );
            parts.push( effFraction < 0.7 ? 'The frequency spectrum agrees: real detail only reaches ' + fracTxt + ' of Nyquist (~' + detailMP.toFixed( 1 ) + ' MP effective).' : 'Curiously the spectrum still shows detail to ' + fracTxt + ' of Nyquist, check whether it was upscaled then re-sharpened.' );
        } else if ( effFraction < 0.55 ) {
            vt = 'bad';
            parts.push( 'High-frequency detail cuts off at only ' + fracTxt + ' of the sensor Nyquist, the file carries roughly ' + detailMP.toFixed( 1 ) + ' MP of real detail out of ' + nominalMP.toFixed( 1 ) + ' MP nominal.' );
            var soft = ( camNative && nominalMP <= camNative * 1.1 );
            parts.push( soft ? 'The pixel count matches the sensor, so this is a soft capture (focus, lens, diffraction or shake), not upscaling.'
                : cliff > 6 ? 'The cutoff is a sharp cliff, which specifically points to interpolation / upscaling.' : 'The roll-off is gradual, reading as a soft capture rather than deliberate upscaling.' );
        } else if ( effFraction < 0.78 ) {
            vt = 'warn';
            parts.push( 'Detail extends to ' + fracTxt + ' of Nyquist (~' + detailMP.toFixed( 1 ) + ' of ' + nominalMP.toFixed( 1 ) + ' MP effective), slightly soft or mild anti-aliasing; not full sensor resolution but not obviously upscaled.' );
        } else {
            parts.push( 'Detail reaches ' + fracTxt + ' of Nyquist, the image resolves essentially to its pixel grid; resolution looks honest (~' + detailMP.toFixed( 1 ) + ' MP effective)' + ( camNative ? ', matching the ' + camNative.toFixed( 0 ) + ' MP sensor' : '' ) + '.' );
        }
        if ( hasPeak ) { if ( vt === 'good' ) vt = 'warn'; parts.push( 'A strong periodic frequency component was found, possible sensor moiré, a fabric/screen pattern, or (rarely) a generative-AI grid. Inspect the bright off-centre dots in the spectrum.' ); }

        var html = '<div class="fpc-deep-stat">' +
            '<b>Effective detail:</b> ' + detailMP.toFixed( 1 ) + ' MP of ' + nominalMP.toFixed( 1 ) + ' MP nominal (' + fracTxt + ' of Nyquist)' +
            ' · <b>cutoff cliff:</b> ×' + cliff.toFixed( 1 ) + ( hasPeak ? ' · <b>periodic peak:</b> yes' : '' ) +
            ( analMP < nominalMP - 0.5 ? '<br><small>Analysed at ' + analMP.toFixed( 1 ) + ' MP (the original exceeds the safe in-browser size); the cutoff fraction still holds.</small>' : '' ) +
            '</div>' +
            '<div class="fpc-deep-note">This is the 2-D frequency spectrum (DC centred). A bright region filling the frame = detail at every scale; a small bright disk ringed by black = missing high frequencies (soft or upscaled). A hard square/circular edge to the bright area is the tell-tale of interpolation. Isolated bright dots away from the centre = a repeating pattern (moiré / screen / AI). Heuristic, confirm by viewing at 100%.</div>';
        return { overlay: spec, html: html, verdict: { tone: vt, text: parts.join( ' ' ) },
            summary: detailMP.toFixed( 1 ) + '/' + nominalMP.toFixed( 1 ) + ' MP effective (' + fracTxt + ' Nyquist)' + ( hasPeak ? ' · periodic peak' : '' ),
            metrics: { effFraction: effFraction, detailMP: detailMP, nominalMP: nominalMP, cliff: cliff, hasPeak: hasPeak, oversize: !!oversize } };
    }

    function openDeepInspect( fileTitle, imageinfo, wt ) {
        if ( document.getElementById( 'fpc-deep-modal' ) ) return;
        var C = deepContext( imageinfo, wt );
        var modal = document.createElement( 'div' );
        modal.id = 'fpc-deep-modal';
        modal.className = 'fpc-deep-modal';
        var name = fileTitle.replace( /^File:/, '' );
        modal.innerHTML =
            '<div class="fpc-deep-back"></div>' +
            '<div class="fpc-deep-card">' +
                '<div class="fpc-deep-head"><span class="fpc-deep-title">🔬 Deep inspection: ' + escapeAttr( name ) + '</span>' +
                    '<button type="button" class="fpc-deep-x" title="Close">×</button></div>' +
                '<div class="fpc-deep-tabs">' +
                    '<button type="button" data-tab="overview" class="on">Overview</button>' +
                    '<button type="button" data-tab="ela">ELA</button>' +
                    '<button type="button" data-tab="sharp">Sharpness</button>' +
                    '<button type="button" data-tab="expo">Exposure</button>' +
                    '<button type="button" data-tab="noise">Noise</button>' +
                    '<button type="button" data-tab="freq">Resolution</button>' +
                '</div>' +
                '<div class="fpc-deep-status">Loading image at up to ' + DEEP_MAX_SIDE + ' px…</div>' +
                '<div class="fpc-deep-bodies">' +
                    '<div class="fpc-deep-pane on" data-pane="overview"></div>' +
                    '<div class="fpc-deep-pane" data-pane="ela"></div>' +
                    '<div class="fpc-deep-pane" data-pane="sharp"></div>' +
                    '<div class="fpc-deep-pane" data-pane="expo"></div>' +
                    '<div class="fpc-deep-pane" data-pane="noise"></div>' +
                    '<div class="fpc-deep-pane" data-pane="freq"></div>' +
                '</div>' +
            '</div>';
        document.body.appendChild( modal );
        function close() { document.removeEventListener( 'keydown', onKey, true ); modal.remove(); }
        function onKey( e ) { if ( e.key === 'Escape' ) close(); }
        document.addEventListener( 'keydown', onKey, true );
        modal.querySelector( '.fpc-deep-x' ).addEventListener( 'click', close );
        modal.querySelector( '.fpc-deep-back' ).addEventListener( 'click', close );
        modal.querySelectorAll( '.fpc-deep-tabs button' ).forEach( function ( b ) {
            b.addEventListener( 'click', function () {
                modal.querySelectorAll( '.fpc-deep-tabs button' ).forEach( function ( x ) { x.classList.toggle( 'on', x === b ); } );
                modal.querySelectorAll( '.fpc-deep-pane' ).forEach( function ( pane ) { pane.classList.toggle( 'on', pane.dataset.pane === b.dataset.tab ); } );
            } );
        } );
        var status = modal.querySelector( '.fpc-deep-status' );
        function pane( k ) { return modal.querySelector( '.fpc-deep-pane[data-pane="' + k + '"]' ); }
        var verdicts = {};
        function verdictBanner( v ) {
            if ( !v ) return '';
            var icon = v.tone === 'bad' ? '⚠' : v.tone === 'warn' ? '•' : '✓';
            return '<div class="fpc-deep-verdict fpc-deep-' + v.tone + '"><span class="fpc-deep-vicon">' + icon + '</span> ' + v.text + '</div>';
        }
        var M = {};
        function fill( k, res ) {
            var pn = pane( k ); pn.innerHTML = '';
            if ( res && res.metrics ) M[ k ] = res.metrics;
            if ( res && res.verdict ) { verdicts[ k ] = res.verdict; var vb = document.createElement( 'div' ); vb.innerHTML = verdictBanner( res.verdict ); pn.appendChild( vb ); }
            if ( res && res.overlay ) { res.overlay.className = 'fpc-deep-canvas'; pn.appendChild( res.overlay ); }
            if ( res && res.extra ) { res.extra.className = 'fpc-deep-hist'; pn.appendChild( res.extra ); }
            if ( res && res.html ) { var d = document.createElement( 'div' ); d.innerHTML = res.html; pn.appendChild( d ); }
        }
        var summary = {};
        function safe( label, fn ) {
            try { return fn(); } catch ( e ) { return { html: '<div class="fpc-deep-note">' + label + ' failed: ' + escapeAttr( String( e && e.message || e ) ) + '</div>' }; }
        }

        loadDeepImage( fileTitle ).then( function ( D ) {
            var resInfo = ( D.nativeW && ( D.nativeW !== D.w ) ) ? ( D.w + '×' + D.h + ' of ' + D.nativeW + '×' + D.nativeH + ' native' ) : ( D.w + '×' + D.h + ' px' );
            status.textContent = 'Analysing ' + resInfo + '…  (exposure)';
            return deepDefer( function () { var r = safe( 'Exposure', function () { return deepExposure( D ); } ); fill( 'expo', r ); summary.expo = r.summary; return D; } )
            .then( function () { status.textContent = 'Analysing… (sharpness)'; return deepDefer( function () { var r = safe( 'Sharpness', function () { return deepSharpness( D, C ); } ); fill( 'sharp', r ); summary.sharp = r.summary; return D; } ); } )
            .then( function () { status.textContent = 'Analysing… (noise & artefacts)'; return deepDefer( function () { var r = safe( 'Noise', function () { return deepNoise( D, C ); } ); fill( 'noise', r ); summary.noise = r.summary; return D; } ); } )
            .then( function () { status.textContent = 'Analysing… (frequency / resolution, this is the slow one)'; return deepDefer( function () { var r = safe( 'Resolution (FFT)', function () { return deepFrequency( D, C ); } ); fill( 'freq', r ); summary.freq = r.summary; return D; } ); } )
            .then( function () { status.textContent = 'Analysing… (ELA forensics)'; return deepEla( D ).then( function ( r ) { fill( 'ela', r ); summary.ela = r.summary; return D; } ); } )
            .then( function () {
                status.textContent = 'Done, analysed ' + resInfo + '. Heuristics to guide the eye, not verdicts; verify at 100%.';
                // Transparent composite technical-quality score (NOT an ML model,
                // Wikimedia CSP blocks external ML libs; this is deterministic and
                // derived from the measurements above). Composition is NOT scored.
                var score = 10;
                if ( M.sharp ) { score -= Math.max( 0, ( 25 - M.sharp.critPct ) ) * 0.07; if ( M.sharp.cornerRatio < 0.4 ) score -= 0.5; }
                if ( M.noise ) { if ( M.noise.noiseShadow > 9 ) score -= Math.min( 1.8, ( M.noise.noiseShadow - 9 ) * 0.18 ); if ( M.noise.blockRatio > 1.25 ) score -= Math.min( 2.5, ( M.noise.blockRatio - 1.25 ) * 3 ); }
                if ( M.expo ) score -= Math.min( 2, M.expo.blownPct * 0.3 + M.expo.crushedPct * 0.2 );
                if ( M.freq ) { if ( M.freq.effFraction < 0.78 ) score -= Math.min( 3, ( 0.78 - M.freq.effFraction ) * 7 ); if ( M.freq.hasPeak ) score -= 0.3; }
                score = Math.max( 1, Math.min( 10, score ) );
                var scoreTone = score >= 8 ? 'good' : score >= 6 ? 'warn' : 'bad';
                var labels = { expo: 'Exposure', sharp: 'Sharpness', noise: 'Noise & compression', freq: 'Resolution honesty', ela: 'Forensics (ELA)' };
                var order = [ 'expo', 'sharp', 'noise', 'freq', 'ela' ];
                var rows = order.map( function ( k ) {
                    var v = verdicts[ k ];
                    return '<li class="fpc-deep-srow fpc-deep-' + ( v ? v.tone : 'good' ) + '"><b>' + labels[ k ] + ':</b> ' + ( v ? v.text : 'n/a' ) + '</li>';
                } ).join( '' );
                // Genre-/lens-/settings-aware expert synthesis.
                var S = deepSynthesis( C, M, verdicts );
                var listHtml = function ( arr, cls, icon ) {
                    if ( !arr.length ) return '';
                    return '<div class="fpc-deep-' + cls + '"><div class="fpc-deep-llbl">' + icon + '</div><ul>' +
                        arr.map( function ( t ) { return '<li>' + t + '</li>'; } ).join( '' ) + '</ul></div>';
                };
                pane( 'overview' ).innerHTML =
                    '<div class="fpc-deep-score fpc-deep-' + scoreTone + '"><span class="fpc-deep-scoreval">' + score.toFixed( 1 ) + '</span><span class="fpc-deep-scoremax">/10</span>' +
                        '<span class="fpc-deep-scorelbl">Composite technical-quality score<br><small>deterministic, from the measurements below, not an aesthetic/ML rating; composition excluded</small></span></div>' +
                    '<div class="fpc-deep-ctx">📋 ' + escapeAttr( S.situation ) + '</div>' +
                    '<div class="fpc-deep-verdict fpc-deep-' + S.tone + '"><span class="fpc-deep-vicon">' + ( S.tone === 'bad' ? '⚠' : S.tone === 'warn' ? '•' : '✓' ) + '</span> ' + S.verdict + '</div>' +
                    listHtml( S.concern, 'concernlist', '⚠ Genuine concerns for this type of photo' ) +
                    listHtml( S.expected, 'expectlist', '✓ Flagged, but expected / acceptable here' ) +
                    '<div class="fpc-deep-subh">Per-measurement detail</div>' +
                    '<ul class="fpc-deep-sum">' + rows + '</ul>' +
                    '<div class="fpc-deep-note">Conclusions weigh each measurement against the genre, lens, camera and settings shown above, the same defect can be acceptable in one type of photo and disqualifying in another. Figures come from a server image up to ' + DEEP_MAX_SIDE + ' px. Composition and encyclopedic value are never measured here.</div>';
            } );
        } ).catch( function ( err ) {
            status.textContent = err === 'tainted'
                ? 'Could not read the pixels, the browser blocked the canvas (CORS). Try a hard reload; if it persists this image host disallows pixel reads.'
                : 'Could not load the image for analysis (' + err + ').';
        } );
    }


    function analyseImageFromUrl( url ) {
        return new Promise( function ( resolve, reject ) {
            var img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = function () {
                var w = img.naturalWidth, h = img.naturalHeight;
                // Cap analysis size to 500×500 area for performance.
                var scale = Math.min( 1, Math.sqrt( 250000 / ( w * h ) ) );
                var aw = Math.max( 32, Math.round( w * scale ) );
                var ah = Math.max( 32, Math.round( h * scale ) );
                var canvas = document.createElement( 'canvas' );
                canvas.width = aw;
                canvas.height = ah;
                var ctx = canvas.getContext( '2d' );
                try {
                    ctx.drawImage( img, 0, 0, aw, ah );
                    var data = ctx.getImageData( 0, 0, aw, ah ).data;
                    resolve( computeImageMetrics( data, aw, ah ) );
                } catch ( e ) {
                    reject( e );
                }
            };
            img.onerror = reject;
            img.src = url;
        } );
    }


    function computeImageMetrics( rgba, w, h ) {
        var n = w * h;
        var sumR = 0, sumG = 0, sumB = 0;
        var sumY = 0, sumY2 = 0;
        var clipLow = 0, clipHigh = 0;
        // Per-channel clipping: a channel can be blown even when luminance
        // isn't (e.g., saturated red flower, neon sign), important for FP.
        var clipR = 0, clipG = 0, clipB = 0;
        var clipR0 = 0, clipG0 = 0, clipB0 = 0;
        var sumS = 0, nSat = 0;
        // Pixels dimmer than this are excluded from the saturation average:
        // their hue is dominated by noise and HSV over-reports them.
        var SAT_MIN_VALUE = 40;
        var lum = new Float32Array( n );
        var lumHist = new Uint32Array( 256 );
        for ( var i = 0, j = 0; i < rgba.length; i += 4, j++ ) {
            var r = rgba[ i ], g = rgba[ i + 1 ], b = rgba[ i + 2 ];
            sumR += r; sumG += g; sumB += b;
            var y = 0.299 * r + 0.587 * g + 0.114 * b;
            sumY += y; sumY2 += y * y;
            lum[ j ] = y;
            var yBin = y < 0 ? 0 : ( y > 255 ? 255 : ( y | 0 ) );
            lumHist[ yBin ]++;
            if ( y < 5 ) clipLow++;
            if ( y > 250 ) clipHigh++;
            if ( r >= 254 ) clipR++;
            if ( g >= 254 ) clipG++;
            if ( b >= 254 ) clipB++;
            if ( r <= 1 ) clipR0++;
            if ( g <= 1 ) clipG0++;
            if ( b <= 1 ) clipB0++;
            var mx = Math.max( r, g, b ), mn = Math.min( r, g, b );
            // Average saturation over LIT pixels only. HSV saturation is
            // scale-invariant, so a dark pixel like RGB(10,20,60) scores 0.83
            // even though it carries almost no colour. A blue-hour or night
            // cityscape is mostly such pixels, and averaging them in pushed it
            // past the "Over-cooked HDR" threshold, a check that counts double
            // because it is in QUALITY_CRITICAL_RE. Below this level chroma is
            // mostly sensor noise.
            if ( mx >= SAT_MIN_VALUE ) { sumS += ( mx - mn ) / mx; nSat++; }
        }
        var meanY = sumY / n;
        var varY = sumY2 / n - meanY * meanY;
        var meanR = sumR / n, meanG = sumG / n, meanB = sumB / n;
        var grayMean = ( meanR + meanG + meanB ) / 3;
        var castR = ( meanR - grayMean ) / 255;
        var castG = ( meanG - grayMean ) / 255;
        var castB = ( meanB - grayMean ) / 255;

        // Highlight cast: mean R/G/B of the brightest ~5% pixels. True
        // highlights are near-neutral regardless of overall scene tone; a cast
        // on the highlights themselves is a stronger WB-error signal than an
        // overall cast (which can be golden hour, tungsten, blue hour, etc.).
        var cumHl = 0, p95Lum = 255;
        for ( var kk = 255; kk >= 0; kk-- ) {
            cumHl += lumHist[ kk ];
            if ( cumHl >= n * 0.05 ) { p95Lum = kk; break; }
        }
        var hlR = 0, hlG = 0, hlB = 0, hlN = 0;
        for ( var jj = 0, ii = 0; jj < n; jj++, ii += 4 ) {
            if ( lum[ jj ] >= p95Lum ) {
                hlR += rgba[ ii ]; hlG += rgba[ ii + 1 ]; hlB += rgba[ ii + 2 ];
                hlN++;
            }
        }
        var highlightCast = null;
        if ( hlN >= 50 ) {
            var hlMeanR = hlR / hlN, hlMeanG = hlG / hlN, hlMeanB = hlB / hlN;
            var hlAvg = ( hlMeanR + hlMeanG + hlMeanB ) / 3;
            var hcR = ( hlMeanR - hlAvg ) / 255;
            var hcG = ( hlMeanG - hlAvg ) / 255;
            var hcB = ( hlMeanB - hlAvg ) / 255;
            highlightCast = {
                r: hcR, g: hcG, b: hcB,
                magnitude: Math.max( Math.abs( hcR ), Math.abs( hcG ), Math.abs( hcB ) )
            };
        }
        // Laplacian variance for sharpness (normalised by mean to remove brightness bias)
        var sumLap = 0, sumLap2 = 0, m = 0;
        for ( var yy = 1; yy < h - 1; yy++ ) {
            for ( var xx = 1; xx < w - 1; xx++ ) {
                var idx = yy * w + xx;
                var lap = lum[ idx ] * 4 - lum[ idx - w ] - lum[ idx + w ] - lum[ idx - 1 ] - lum[ idx + 1 ];
                sumLap += lap; sumLap2 += lap * lap; m++;
            }
        }
        var lapMean = sumLap / m;
        var lapVar = sumLap2 / m - lapMean * lapMean;

        // Noise-floor estimation. Divide the image into small blocks, compute
        // local std-dev per block, then take the 10th-percentile. Uniform
        // blocks (sky, smooth background) report std-dev ≈ sensor noise level
        // because there's no real signal varying inside them. A clean
        // denoised image will have noiseFloor ≈ 0–1; a noisy unprocessed
        // image will have noiseFloor ≥ 3; heavy compression in flat regions
        // pulls it back near zero, but compression also wrecks sharpness so
        // sharpness + noiseFloor together disambiguate denoise vs heavy comp.
        var blockSize = 16;
        var bw = Math.floor( w / blockSize );
        var bh = Math.floor( h / blockSize );
        var blockStds = [];
        for ( var by = 0; by < bh; by++ ) {
            for ( var bx = 0; bx < bw; bx++ ) {
                var bs = 0, bs2 = 0, bn = blockSize * blockSize;
                for ( var dy = 0; dy < blockSize; dy++ ) {
                    var rowBase = ( by * blockSize + dy ) * w + bx * blockSize;
                    for ( var dx = 0; dx < blockSize; dx++ ) {
                        var ly = lum[ rowBase + dx ];
                        bs += ly; bs2 += ly * ly;
                    }
                }
                var bmean = bs / bn;
                var bvar = bs2 / bn - bmean * bmean;
                if ( bvar > 0 ) blockStds.push( Math.sqrt( bvar ) );
            }
        }
        var noiseFloor = null;
        if ( blockStds.length >= 10 ) {
            blockStds.sort( function ( a, b ) { return a - b; } );
            noiseFloor = blockStds[ Math.floor( blockStds.length * 0.1 ) ];
        }

        return {
            pixels: n,
            meanLuminance: meanY,
            contrast: Math.sqrt( varY ),
            clipLow: clipLow / n,
            clipHigh: clipHigh / n,
            channelClipHigh: { r: clipR / n, g: clipG / n, b: clipB / n },
            channelClipLow: { r: clipR0 / n, g: clipG0 / n, b: clipB0 / n },
            cast: { r: castR, g: castG, b: castB },
            castMagnitude: Math.max( Math.abs( castR ), Math.abs( castG ), Math.abs( castB ) ),
            highlightCast: highlightCast,
            saturation: nSat ? sumS / nSat : 0,
            sharpness: lapVar,
            noiseFloor: noiseFloor
        };
    }


    function appendCanvasChecks( entry, m ) {
        if ( !entry.readiness ) return;
        var checks = entry.readiness.checks;
        // Drop previous canvas-derived rows (if any)
        for ( var i = checks.length - 1; i >= 0; i-- ) {
            if ( checks[ i ].__canvas ) checks.splice( i, 1 );
        }

        // Macro / telephoto detection, heavy cropping is a normal compositional
        // choice for these and shouldn't trigger the "below 60% of native MP"
        // warning when the image still measures sharp.
        var canvasMeta = entry.readiness.imageinfo && entry.readiness.imageinfo.commonmetadata
            ? exifMetaToObject( entry.readiness.imageinfo.commonmetadata ) : {};
        // FocalLengthIn35mmFilm is a plain integer, but FocalLength is a
        // RATIONAL: "500/10" is 50 mm. A bare parseFloat read that as 500, so
        // isTele (>=200) was true for essentially every body that omits the
        // 35 mm tag, most full-frame ones, and the note printed a fabricated
        // "500mm equivalent" for a 50 mm frame. The raw value is also not a
        // 35 mm equivalent, so the fallback must be scaled by the body's crop.
        var canvasSpecs = checks.__cameraType
            ? sensorSpecs( checks.__cameraType, metaStr( canvasMeta.Model ), metaStr( canvasMeta.Make ) ) : null;
        var canvasCrop = canvasSpecs && canvasSpecs.crop ? canvasSpecs.crop : null;
        var canvasFocal35 = parseFloat( exifNumber(
            canvasMeta.FocalLengthIn35mmFilm || canvasMeta.FocalLengthIn35mmFormat, 1 ) );
        if ( isNaN( canvasFocal35 ) && canvasCrop ) {
            var canvasFocalReal = parseFloat( exifNumber( canvasMeta.FocalLength, 1 ) );
            if ( !isNaN( canvasFocalReal ) ) canvasFocal35 = canvasFocalReal * canvasCrop;
        }
        var canvasLens = ( metaStr( canvasMeta.LensModel ) + ' ' + metaStr( canvasMeta.Lens ) + ' ' + metaStr( canvasMeta.LensInfo ) ).toLowerCase();
        // Also a rational ("38/100" = 0.38 m); parsed raw it became 38, so the
        // <=0.6 m close-subject test never fired and macro detection rested on
        // the lens name alone.
        var canvasSubjDist = parseFloat( exifNumber( canvasMeta.SubjectDistance, 2 ) );
        var canvasSubjRange = parseInt( canvasMeta.SubjectDistanceRange || '', 10 );
        var isMacroLens = /\bmacro\b|\bmicro[- ]?nikkor\b|\b1[:.]1\b/.test( canvasLens );
        var isCloseSubject = ( !isNaN( canvasSubjDist ) && canvasSubjDist > 0 && canvasSubjDist <= 0.6 ) || canvasSubjRange === 1;
        var isMacro = isMacroLens || isCloseSubject;
        var isTele = !isNaN( canvasFocal35 ) && canvasFocal35 >= 200;
        var teleFocalTxt = !isNaN( canvasFocal35 ) ? Math.round( canvasFocal35 ) + 'mm equivalent' : 'telephoto';

        // Reconcile EXIF-based heuristic warnings against actual image metrics:
        // if the canvas says the image is genuinely sharp, the EXIF motion-blur
        // heuristic is almost certainly a false alarm (tripod, IS, flash, etc).
        var sharpEnough = m.sharpness >= 100;
        var verySharp = m.sharpness >= 250;
        // A warning the measurement answers becomes a pass, so it also loses
        // the "(warning)" the flag list put at the end of its note.
        var settled = function ( note ) { return String( note || '' ).replace( / \(warning\)$/, '' ); };
        checks.forEach( function ( c ) {
            if ( c.name === 'Possible motion blur' && sharpEnough ) {
                c.pass = true;
                c.name = 'Slow shutter (image still sharp)';
                c.note = settled( c.note ) + ' But the image measures ' + sharpnessText( m.sharpness ) +
                    ', so a tripod, stabilisation or flash likely held it steady.';
            }
            if ( c.name === 'Very high ISO' && m.contrast > 50 && verySharp ) {
                c.pass = true;
                c.name = 'High ISO (image still clean)';
                c.note = settled( c.note ) + ' But the image measures ' + sharpnessText( m.sharpness ) + ' and contrasty, so noise reduction was likely effective.';
            }
            // 1. Diffraction warning + canvas sharpness
            if ( c.name === 'Diffraction-limited aperture' ) {
                if ( m.sharpness >= 150 ) {
                    c.pass = true;
                    c.name = 'Stopped-down but sharp';
                    c.note = settled( c.note ) + ' The image measures ' + sharpnessText( m.sharpness ) + ', so diffraction is not a problem here.';
                } else if ( m.sharpness < 60 ) {
                    c.pass = false;
                    c.name = 'Diffraction softness confirmed';
                    c.note += ' The image measures ' + sharpnessText( m.sharpness ) + ', diffraction is the likely cause.';
                }
            }
            // 2. Native resolution + crop reconciliation.
            //    Uses cropAnalysis() data (computed at runChecks time) to give
            //    a concrete, plain-language explanation: how much was cropped
            //    on each axis, equivalent zoom-in factor, and whether the
            //    resulting MP is plenty for FP.
            if ( c.name === 'Native camera resolution' && typeof c.__ratio === 'number' && c.__ratio < 0.9 ) {
                var ii = entry.readiness && entry.readiness.imageinfo;
                var crop = c.__crop;
                var nDims = c.__nativeDims;
                var camName = c.__camera ? c.__camera.name : 'camera';
                var imgAR = ii && ii.width && ii.height
                    ? Math.max( ii.width, ii.height ) / Math.min( ii.width, ii.height )
                    : null;
                var nativeAR = nativeAspectFor( checks.__cameraType );
                var canDecide = imgAR !== null && nativeAR !== null;
                var cropped = canDecide && Math.abs( imgAR - nativeAR ) > 0.05;
                var downsized = canDecide && !cropped;
                var pct = ( c.__ratio * 100 ).toFixed( 0 );
                var sharpTxt = 'sharpness: ' + sharpnessText( m.sharpness );

                // Build a plain-language crop description like:
                // "native 8192×5464 → 6001×3840 (73% width, 70% height retained,
                //  ~1.4× tighter framing, top/bottom cropped more)"
                var cropTxt = '';
                if ( crop ) {
                    var pctWidth = ( crop.longRetained * 100 ).toFixed( 0 );
                    var pctHeight = ( crop.shortRetained * 100 ).toFixed( 0 );
                    var zoom = crop.linearCrop.toFixed( 2 );
                    var dirNote = crop.direction === 'symmetric'
                        ? 'roughly symmetric crop'
                        : crop.direction + ' cropped more than the other axis';
                    cropTxt = 'native ' + nDims.long + '×' + nDims.short + ' → ' +
                        crop.imageDims.long + '×' + crop.imageDims.short + ' (' + pctWidth +
                        '% of width, ' + pctHeight + '% of height retained, ~' + zoom +
                        '× tighter framing, like a ' + zoom + 'x teleconverter; ' + dirNote + ')';
                } else if ( canDecide ) {
                    cropTxt = 'image aspect ' + imgAR.toFixed( 2 ) + ':1, camera native ' + nativeAR.toFixed( 2 ) + ':1';
                }

                var resultMp = ii && ii.width && ii.height ? ( ii.width * ii.height ) / 1e6 : 0;
                var abundantMp = resultMp >= 15;

                if ( c.__ratio < 0.6 ) {
                    if ( cropped ) {
                        if ( abundantMp ) {
                            c.pass = true;
                            c.name = 'Cropped composition (' + resultMp.toFixed( 1 ) + ' MP)';
                            c.note = 'The image was cropped from the camera\'s full frame: ' + cropTxt + '. ' +
                                'Only ' + pct + '% of the original pixels remain, but the result is still ' +
                                resultMp.toFixed( 1 ) + ' MP, far above FP\'s 2 MP minimum and roughly the resolution of a 24 MP camera shooting full-frame. ' +
                                'On a high-MP body this kind of crop is a normal compositional choice, not a quality concern. ' + sharpTxt + '.';
                        } else if ( ( isMacro || isTele ) && resultMp >= 6 ) {
                            // No sharpness condition here any more. The old rule
                            // also demanded m.sharpness >= 250, which this genre
                            // structurally fails: in macro and wildlife most of
                            // the frame is intentional bokeh, so global Laplacian
                            // variance is low BY DESIGN. Those images fell through
                            // to the generic "Heavy crop" failure below, the same
                            // shape as the flag that caused public friction with a
                            // nominator. Heavy framing is normal here, so this is
                            // informational and never a defect.
                            c.pass = true;
                            c.name = isMacro
                                ? 'Macro crop (' + resultMp.toFixed( 1 ) + ' MP)'
                                : 'Telephoto crop (' + resultMp.toFixed( 1 ) + ' MP)';
                            c.note = 'The image was cropped from the camera\'s full frame: ' + cropTxt + '. ' +
                                'Only ' + resultMp.toFixed( 1 ) + ' MP remain (' + pct + '% of native), but EXIF indicates a ' +
                                ( isMacro ? 'macro / close-up shot' : 'telephoto shot (' + teleFocalTxt + ')' ) +
                                'heavy framing is a normal compositional choice for this kind of photo. ' + sharpTxt +
                                ( m.sharpness < 250
                                    ? '. A low overall sharpness figure is expected for this genre. Out-of-focus ' +
                                      'background dominates the frame by design, so judge the subject at full size ' +
                                      'rather than by that number'
                                    : '' ) + '.';
                        } else if ( ( isMacro || isTele ) && resultMp < 6 ) {
                            c.pass = false;
                            c.name = 'Extreme crop on ' + ( isMacro ? 'macro' : 'telephoto' ) + ' (' + resultMp.toFixed( 1 ) + ' MP)';
                            c.note = 'Cropped from full frame: ' + cropTxt + '. EXIF indicates a ' +
                                ( isMacro ? 'macro / close-up' : 'telephoto shot (' + teleFocalTxt + ')' ) +
                                ', which normally excuses heavy framing, but only ' + resultMp.toFixed( 1 ) + ' MP remain (' + pct +
                                '% of the ' + c.__camera.mp + ' MP sensor). Below ~6 MP even tele/macro starts to look like overcrop; consider a wider crop if possible. ' + sharpTxt + '.';
                        } else {
                            c.pass = false;
                            c.name = 'Heavy crop (only ' + resultMp.toFixed( 1 ) + ' MP retained)';
                            c.note = 'The image was cropped from the camera\'s full frame: ' + cropTxt + '. ' +
                                'After the crop only ' + resultMp.toFixed( 1 ) + ' MP remain (' + pct + '% of native). ' +
                                'The cropped resolution is on the low side, consider whether a less aggressive crop or a higher-resolution source would be possible. ' + sharpTxt + '.';
                        }
                    } else if ( downsized ) {
                        if ( abundantMp ) {
                            c.pass = true;
                            c.name = 'Exported at ' + resultMp.toFixed( 1 ) + ' MP (below native)';
                            c.note = 'Image aspect matches the camera\'s native ' + nativeAR.toFixed( 2 ) + ':1 (no crop detected), ' +
                                'but the image was exported at only ' + pct + '% of native MP (' + resultMp.toFixed( 1 ) + ' MP of ' + camName + '\'s ' + c.__camera.mp + ' MP). ' +
                                'Still plenty of resolution for FP, but for the archive consider exporting at full resolution. ' + sharpTxt + '.';
                        } else {
                            c.pass = false;
                            c.name = 'Exported well below native MP';
                            c.note = 'Image aspect matches the camera\'s native ' + nativeAR.toFixed( 2 ) + ':1 (no crop detected), ' +
                                'but only ' + resultMp.toFixed( 1 ) + ' MP were exported from a ' + c.__camera.mp + ' MP ' + camName +
                                ' (' + pct + '% of native). Looks downsized at export, consider re-exporting at full resolution. ' + sharpTxt + '.';
                        }
                    } else {
                        if ( abundantMp ) {
                            c.pass = true;
                            c.name = 'Below 60% of native (' + resultMp.toFixed( 1 ) + ' MP)';
                            c.note = 'Image is ' + pct + '% of the camera\'s native MP (' + resultMp.toFixed( 1 ) + ' MP of ' + c.__camera.mp + ' MP). ' +
                                'Camera native aspect ratio unknown so I can\'t tell whether this is a crop or a downsized export, but ' +
                                resultMp.toFixed( 1 ) + ' MP is plenty for FP either way. ' + sharpTxt + '.';
                        } else if ( ( isMacro || isTele ) && m.sharpness >= 250 && resultMp >= 6 ) {
                            c.pass = true;
                            c.name = isMacro
                                ? 'Macro framing (' + resultMp.toFixed( 1 ) + ' MP)'
                                : 'Telephoto framing (' + resultMp.toFixed( 1 ) + ' MP)';
                            c.note = 'Image is ' + pct + '% of camera native (' + resultMp.toFixed( 1 ) + ' MP of ' + c.__camera.mp + ' MP), but EXIF indicates a ' +
                                ( isMacro ? 'macro / close-up shot' : 'telephoto shot (' + teleFocalTxt + ')' ) +
                                '. Heavy framing crops are a normal compositional choice for this kind of photo, and the image still measures ' + sharpTxt + '.';
                        } else if ( ( isMacro || isTele ) && resultMp < 6 ) {
                            c.pass = false;
                            c.name = 'Extreme crop on ' + ( isMacro ? 'macro' : 'telephoto' ) + ' (' + resultMp.toFixed( 1 ) + ' MP)';
                            c.note = 'EXIF indicates a ' + ( isMacro ? 'macro / close-up' : 'telephoto shot (' + teleFocalTxt + ')' ) +
                                ', which normally justifies heavy framing, but only ' + resultMp.toFixed( 1 ) + ' MP remain (' + pct +
                                '% of the ' + c.__camera.mp + ' MP sensor). Below ~6 MP even tele/macro context starts to feel like an overcrop; if you have access to the original, a less aggressive crop would print and view better. ' + sharpTxt + '.';
                        } else {
                            c.pass = false;
                            c.name = 'Below 60% of native MP';
                            c.note = 'Image is only ' + pct + '% of the camera\'s native MP (' + resultMp.toFixed( 1 ) + ' MP of ' + c.__camera.mp + ' MP). ' +
                                'Could be a heavy crop or a downsized export (camera native aspect unknown). ' + sharpTxt + '.';
                        }
                    }
                } else if ( m.sharpness >= 150 ) {
                    c.pass = true;
                    if ( cropped ) {
                        c.name = 'Cropped but sharp';
                        c.note = 'Image was cropped: ' + cropTxt + ' (' + pct + '% of native MP, ' + resultMp.toFixed( 1 ) + ' MP retained). ' +
                            'Image still measures sharp, the crop is tight but image quality holds up. ' + sharpTxt + '.';
                    } else if ( downsized ) {
                        c.name = 'Downsized but sharp';
                        c.note = 'Image aspect matches camera native (no crop). Exported at ' + pct + '% of native MP (' + resultMp.toFixed( 1 ) +
                            ' MP of ' + c.__camera.mp + ' MP). Image still measures sharp; for archival quality consider exporting at full resolution. ' + sharpTxt + '.';
                    } else {
                        c.name = 'Below native, still sharp';
                        c.note = 'Image is ' + pct + '% of camera native MP (' + resultMp.toFixed( 1 ) + ' MP) and still measures sharp. ' + sharpTxt + '.';
                    }
                } else if ( m.sharpness < 80 ) {
                    if ( cropped ) {
                        c.name = 'Heavy crop, softened';
                        c.note = 'Image was cropped: ' + cropTxt + ' (' + pct + '% of native MP, ' + resultMp.toFixed( 1 ) + ' MP retained). ' +
                            'Image measures soft, the crop magnifies any softness in the source. ' + sharpTxt + '.';
                    } else if ( downsized ) {
                        c.name = 'Downsized + soft';
                        c.note = 'Image aspect matches camera native (no crop detected). Exported at ' + pct + '% of native MP, and image measures soft. ' + sharpTxt + '.';
                    } else {
                        c.note = 'Image is ' + pct + '% of camera native MP and measures soft. ' + sharpTxt + '.';
                    }
                }
                // 80 ≤ sharpness < 150 in the 60–90% bucket. Leave pass=false (default
                // from initial Native-camera-resolution check) with the original
                // neutral note "likely cropped or downsized", no reconciliation.
            }
            // 3. JPEG compression + sharpness (over-sharpening detection).
            //    Only fire on TRUE heavy compression (<120 KB/MP), not moderate;
            //    and require very high Lap variance, detailed scenes (foliage,
            //    stonework) legitimately have Lap > 1000 without sharpening.
            //    Stays info-level: detection is heuristic without halo analysis.
            if ( c.name === 'Heavy JPEG compression' && m.sharpness > 1500 ) {
                c.pass = false;
                c.name = 'Possible over-sharpening on heavy compression';
                c.note += 'image measures ' + sharpnessText( m.sharpness ) + ' for this compression level; check for halos at high-contrast edges';
            }
            // 4. HDR + saturation. Threshold 0.7 for "over-cooked" (was 0.55,
            //    which mis-flagged genuine HDR sunsets with saturated skies).
            //    Sunset/sunrise scenes legitimately hit 0.55–0.65 saturation.
            if ( c.name === 'HDR tone-mapping software' ) {
                if ( m.saturation > 0.70 ) {
                    c.pass = false;
                    c.name = 'Over-cooked HDR (very high saturation)';
                    c.note += 'and saturation is very high (' + ( m.saturation * 100 ).toFixed( 0 ) + '%). This combination is often associated with the "fake HDR" look (artificial colours, halos, glowing edges). Verify the image looks natural and not painterly.';
                } else if ( m.saturation < 0.40 ) {
                    c.pass = true;
                    c.name = 'HDR processed (restrained)';
                    c.note += 'saturation is moderate (' + ( m.saturation * 100 ).toFixed( 0 ) + '%), tone-mapping looks restrained.';
                }
            }
            // 5. AI-generated reinforcement
            if ( c.name === 'Possible AI-generated' ) {
                // Very smooth noise (low contrast variance in flat regions) is a tell of AI generation
                if ( m.contrast < 35 && m.sharpness < 80 ) {
                    c.note += 'image also has unusually smooth tonal distribution; strong AI suspicion';
                }
            }
        } );
        // Sharpness, qualitative label so reviewers don't need to know what
        // "Laplacian variance" means. The number stays in parens for those who do.
        var sharp = m.sharpness;
        var sharpCheck;
        if ( sharp < 30 ) {
            sharpCheck = { pass: false, note: 'Image is blurry. Detail score is ' + Math.round( sharp ) +
                '; typical sharp images land between 250 and 1500. Likely out of focus, with motion blur, or a heavy downscaling artefact.' };
        } else if ( sharp < 100 ) {
            // Info, not fail. Global Laplacian variance is measured over the whole
            // (downscaled) frame, so large smooth regions drag it into this band even
            // when the in-focus subject is tack-sharp. Several named intentional looks
            // legitimately sit here, atmospheric/haze, long-exposure smoothed water or
            // cloud, soft-focus or shallow-DoF portraits with big OOF areas, minimalist
            // negative-space. Mirror the CV "Low fine detail" treatment (info-level for
            // exactly these cases) rather than hard-failing them. The local 3×3 sharpness
            // heatmap is what catches a genuinely soft subject.
            sharpCheck = { pass: true, note: 'Image measures soft overall. Detail score is ' + Math.round( sharp ) +
                '; typical sharp images land between 250 and 1500. This can be intentional (haze, long exposure, shallow depth of field, soft-focus) or genuinely soft, check the in-focus subject at 100%.' };
        } else if ( sharp < 250 ) {
            sharpCheck = { pass: true, note: 'Image has acceptable sharpness. Detail score is ' + Math.round( sharp ) +
                '; typical sharp images land between 250 and 1500. Borderline, but OK for FP when the subject is in focus.' };
        } else {
            sharpCheck = { pass: true, note: 'Image is ' + sharpnessLabel( sharp ) + '. Detail score is ' + Math.round( sharp ) +
                '. The higher the number, the more fine micro-detail. Typical sharp FPs land between 250 and 1500; focus-stacks and very detailed scenes can exceed 2000.' };
        }
        checks.push( { __canvas: true, name: 'Sharpness', pass: sharpCheck.pass, note: sharpCheck.note } );
        // Highlight / shadow clipping, contextual.
        // A photo with mean luminance ≥180 is high-key (bright scene); a photo
        // with mean ≤80 is low-key (dark scene). Clipping in the consistent
        // direction is usually compositional, not a defect.
        var hPct = ( m.clipHigh * 100 ).toFixed( 1 );
        var lPct = ( m.clipLow * 100 ).toFixed( 1 );
        var highKey = m.meanLuminance > 180;
        var lowKey = m.meanLuminance < 80;
        if ( m.clipHigh > 0.05 ) {
            if ( highKey ) {
                checks.push( { __canvas: true, name: 'High-key composition', pass: true,
                    note: hPct + '% of pixels are near-white with a bright mean of ' + m.meanLuminance.toFixed( 0 ) + ' on a 0-255 scale. Likely intentional.' } );
            } else {
                checks.push( { __canvas: true, name: 'Highlights blown', pass: false,
                    note: hPct + '% of pixels are clipped at white while the mean luminance is only ' + m.meanLuminance.toFixed( 0 ) + '. Detail is likely lost.' } );
            }
        } else if ( m.clipHigh > 0.01 && !highKey ) {
            checks.push( { __canvas: true, name: 'Highlight clipping', pass: true, note: hPct + '% near-white pixels. Just for information.' } );
        }
        if ( m.clipLow > 0.05 ) {
            if ( lowKey ) {
                checks.push( { __canvas: true, name: 'Low-key composition', pass: true,
                    note: lPct + '% of pixels are near-black with a dark mean of ' + m.meanLuminance.toFixed( 0 ) + ' on a 0-255 scale. Likely intentional.' } );
            } else {
                checks.push( { __canvas: true, name: 'Shadows crushed', pass: false,
                    note: lPct + '% of pixels are pure black while the mean luminance is ' + m.meanLuminance.toFixed( 0 ) + '. Detail is likely lost.' } );
            }
        } else if ( m.clipLow > 0.02 && !lowKey ) {
            checks.push( { __canvas: true, name: 'Shadow clipping', pass: true, note: lPct + '% near-black pixels. Just for information.' } );
        }
        // Per-channel clipping: a single channel can be blown out (e.g. red
        // flower at sunset) even when luminance looks balanced. Lost detail in
        // that channel = unrecoverable saturated patches.
        if ( m.channelClipHigh ) {
            var ch = m.channelClipHigh;
            var channelsClipped = [];
            if ( ch.r > 0.02 && ch.r > Math.max( ch.g, ch.b ) * 1.5 ) channelsClipped.push( { name: 'red', pct: ch.r } );
            if ( ch.g > 0.02 && ch.g > Math.max( ch.r, ch.b ) * 1.5 ) channelsClipped.push( { name: 'green', pct: ch.g } );
            if ( ch.b > 0.02 && ch.b > Math.max( ch.r, ch.g ) * 1.5 ) channelsClipped.push( { name: 'blue', pct: ch.b } );
            if ( channelsClipped.length ) {
                var ccLine = channelsClipped.map( function ( c ) { return c.name + ' (' + ( c.pct * 100 ).toFixed( 1 ) + '%)'; } ).join( ', ' );
                checks.push( { __canvas: true, name: 'Saturated colour channel', pass: true,
                    note: 'One channel sits at 255 in places: ' + ccLine + '. Common and usually intentional in vivid subjects (red flowers, sunsets, neon, deep-blue telephoto skies). Just check the brightest such patches for any lost texture; recover highlights in raw only if detail is actually gone.' } );
            }
        }
        // Color cast, distinguish scene/lighting cast (golden hour, blue hour,
        // tungsten, sunset) from genuine white-balance error. Whites/highlights
        // should be near-neutral if WB is correct, regardless of overall scene
        // tone. Both branches are info-level (pass=true) because color cast is
        // inherently ambiguous: warm light during golden hour is not a defect.
        var castDir = '';
        if ( Math.abs( m.cast.r ) > Math.abs( m.cast.g ) && Math.abs( m.cast.r ) > Math.abs( m.cast.b ) ) castDir = m.cast.r > 0 ? 'warm red' : 'cyan';
        else if ( Math.abs( m.cast.g ) > Math.abs( m.cast.b ) ) castDir = m.cast.g > 0 ? 'green' : 'magenta';
        else castDir = m.cast.b > 0 ? 'cool blue' : 'yellow';
        if ( m.castMagnitude > 0.08 ) {
            var hc = m.highlightCast;
            var hlMag = hc ? hc.magnitude : null;
            if ( hlMag !== null && hlMag < 0.03 ) {
                // Highlights are neutral → cast comes from scene lighting, not WB.
                checks.push( { __canvas: true, name: 'Strong scene tone (lighting)', pass: true,
                    note: 'Image has an overall ' + castDir + ' tone with a channel drift of ' + ( m.castMagnitude * 100 ).toFixed( 1 ) +
                        '%, but the brightest 5% of pixels are near-neutral, with only ' + ( hlMag * 100 ).toFixed( 1 ) +
                        '% deviation. That means white balance is correct, and the cast comes from the scene\'s lighting (golden hour, blue hour, indoor tungsten, sunset or sunrise). Not a defect.' } );
            } else if ( hlMag !== null && hlMag >= 0.05 ) {
                // Highlights carry the cast too → likely WB issue, but still info-level.
                checks.push( { __canvas: true, name: 'Possible white-balance issue', pass: true,
                    note: 'Overall ' + castDir + ' tone with a channel drift of ' + ( m.castMagnitude * 100 ).toFixed( 1 ) +
                        '%, and the brightest 5% of pixels also lean ' + castDir + ' (' + ( hlMag * 100 ).toFixed( 1 ) +
                        '% deviation). True highlights should be roughly neutral, so this pattern often indicates a white-balance error. ' +
                        'However, when shot in special light such as heavy tungsten or deep golden hour with no neutral whites in frame, this can still be correct. ' +
                        'Verify against any white or grey reference, and correct in raw conversion if needed.' } );
            } else {
                // Borderline highlight neutrality, describe without blaming.
                checks.push( { __canvas: true, name: 'Strong color tone', pass: true,
                    note: 'Image has a strong overall ' + castDir + ' tone with a channel drift of ' + ( m.castMagnitude * 100 ).toFixed( 1 ) +
                        '%. This could be from scene lighting like golden hour, from colour grading, or from a white-balance error. ' +
                        ( hlMag !== null
                            ? 'Highlight pixels show ' + ( hlMag * 100 ).toFixed( 1 ) + '% deviation, borderline between scene cast and a WB issue.'
                            : 'Not enough bright pixels to assess highlight neutrality.' ) } );
            }
        } else if ( m.castMagnitude > 0.04 ) {
            checks.push( { __canvas: true, name: 'Mild color tone', pass: true,
                note: 'Slight ' + castDir + ' tint with a channel drift of ' + ( m.castMagnitude * 100 ).toFixed( 1 ) + '%. Usually fine, just for information.' } );
        }
        // Luminance: too dark/bright, but only flag as problem when the image
        // is ALSO low-contrast (mean dark + flat = underexposed; mean dark +
        // good contrast = moody/artistic, OK).
        if ( m.meanLuminance < 40 ) {
            if ( m.contrast < 25 ) {
                checks.push( { __canvas: true, name: 'Underexposed and flat', pass: false,
                    note: 'Mean luminance is ' + m.meanLuminance.toFixed( 0 ) + ' and contrast is ' + m.contrast.toFixed( 0 ) + '. The image looks both dark and flat.' } );
            } else {
                checks.push( { __canvas: true, name: 'Dark scene', pass: true,
                    note: 'Mean luminance is ' + m.meanLuminance.toFixed( 0 ) + ' but contrast is ' + m.contrast.toFixed( 0 ) + '. Reads as moody or intentional.' } );
            }
        } else if ( m.meanLuminance > 215 ) {
            if ( m.contrast < 25 ) {
                checks.push( { __canvas: true, name: 'Overexposed and flat', pass: false,
                    note: 'Mean luminance is ' + m.meanLuminance.toFixed( 0 ) + ' and contrast is ' + m.contrast.toFixed( 0 ) + '. The image looks washed out.' } );
            } else {
                checks.push( { __canvas: true, name: 'Bright scene', pass: true,
                    note: 'Mean luminance is ' + m.meanLuminance.toFixed( 0 ) + ' with good contrast at ' + m.contrast.toFixed( 0 ) + '. Likely a high-key composition.' } );
            }
        }
        // Saturation extremes
        if ( m.saturation > 0.78 ) checks.push( { __canvas: true, name: 'Highly saturated colours', pass: true, note: 'Mean saturation is ' + ( m.saturation * 100 ).toFixed( 0 ) + '%. Often intentional (golden hour, sunsets, vivid flowers/foliage); just check the brightest colours still hold texture instead of going flat.' } );
        else if ( m.saturation < 0.05 ) checks.push( { __canvas: true, name: 'Near grayscale', pass: true, note: 'Mean saturation is ' + ( m.saturation * 100 ).toFixed( 1 ) + '%. The image is essentially black-and-white.' } );
        // Low contrast. Skip when HDR is detected, flat tone-mapping is a
        // standard HDR look and not a defect.
        if ( m.contrast < 25 && !checks.__hdr ) {
            checks.push( { __canvas: true, name: 'Low contrast', pass: true,
                note: 'Luminance standard deviation is only ' + m.contrast.toFixed( 1 ) + ' (typical photos land 40–80). The image is flat, commonly a hazy/foggy scene, blue hour, or a flat tone-mapped look, all often intentional. Reviewer should weigh whether it is deliberate.' } );
        }
    }


    // #1 Synthesised "technical headline", collapses every image-QUALITY
    // check (sharpness, exposure, clipping, noise, compression, resolution,
    // AI / processing signals) into ONE limiting-factor line for the EXIF box.
    // Process/metadata fixups are excluded, those belong to the readiness pill.
    function buildTechVerdict( checks, genre ) {
        if ( !checks ) return null;
        // Same classification + ranking the check panel uses, so the headline is
        // literally the panel's top quality item (congruent, not a duplicate).
        var qFailed = checks.filter( function ( c ) { return !c.pass && !QUALITY_SOFT_RE.test( c.name ); } );
        // Clean state is already conveyed by the "✓ FP-ready" pill, don't
        // duplicate it in the box. Only surface a headline when there IS a
        // quality factor worth pointing at.
        if ( !qFailed.length ) return null;
        qFailed.sort( function ( a, b ) { return ( QUALITY_CRITICAL_RE.test( b.name ) ? 1 : 0 ) - ( QUALITY_CRITICAL_RE.test( a.name ) ? 1 : 0 ); } );
        var more = qFailed.length - 1;
        // Concrete tooltip: list the ACTUAL flag(s) with the measurement behind
        // each (each check's own note carries the numbers, Lap variance, ISO,
        // % clipped, KB/MP, etc.), not a generic blurb.
        var detail = qFailed.slice( 0, 6 ).map( function ( c ) {
            return '• ' + c.name + ( c.note ? ', ' + c.note : '' );
        } ).join( '\n\n' ) +
            ( qFailed.length > 6 ? '\n\n…and ' + ( qFailed.length - 6 ) + ' more.' : '' ) +
            ( genre ? '\n\nGenre context (from the FP category + lens): looks like ' + genre.label +
                '. ' + genre.guide + ' Judge the flags above with that in mind.' : '' ) +
            '\n\nThese are the automatic image-quality flags ranked by severity (the first is the headline). A pointer to where to look at 100%, not a verdict, composition and encyclopedic value are human calls. Process/metadata fixups are excluded; the "✓ FP-ready" pill covers those.';
        return { tone: 'warn', detail: detail, text: 'Main quality factor: <b>' + escapeAttr( qFailed[ 0 ].name ) + '</b>' +
            ( more > 0 ? ' <small>(+' + more + ' more flag' + ( more > 1 ? 's' : '' ) + ')</small>' : '' ) };
    }

    // ─── Per-nomination vote report ─────────────────────────────────────────
    // The nomination-level counterpart to the project-wide audit of closed
    // nominations. Everything here describes THE NOMINATION against corpus
    // baselines, never the people who voted, which that audit showed carries no
    // information the tally does not already hold.
    //
    // Recomputed on 5 November 2026 over 2,872 closed nominations: the 1,575 of
    // the first audit and those of June to November 2026, counted with Count
    // (one vote per person, the last, replies included). 2,491 of them were
    // decided by their votes; withdrawn, FPXed and FPDed ones, delistings and
    // nominations with alternatives are left out. Run over the first audit's
    // nominations alone, the same method gives back its figures: its promotion
    // table to 1.1 points on average and its percentiles to within a point.
    var CORPUS = {
        opposeRate: 0.048,      // project-wide share of votes that are opposes
        medianSupport: 13,      // median supports among promoted nominations (12 before)
        q1Support: 10,
        q3Support: 16,
        medianVotes: 12,        // median total votes per nomination
        zeroMarginShare: 0.05,  // promotions that passed by exactly one vote (4% before)
        stalledDay: 5           // 63% of neglected failures got nothing after this
    };
    // Percentile of a support count among the 2,043 promoted nominations.
    var SUPPORT_PCTL = [ [ 7, 0 ], [ 9, 10 ], [ 11, 31 ], [ 13, 49 ], [ 16, 72 ], [ 20, 92 ] ];

    // Historical promotion rate by age band, support band and whether any
    // opposition is present, over the 2,457 closed nominations whose vote
    // timeline could be reconstructed. Each nomination is looked at once in
    // each age band, on its last day (2, 4, 6 and 9 days), if it was still open
    // then. Key is "<age><support><oppose>":
    //   age     0 = ≤2d   1 = 3-4d   2 = 5-6d   3 = 7-9d
    //   support 0 = 0-2   1 = 3-5    2 = 6-8    3 = 9+
    //   oppose  0 = none  1 = one or more
    // Only cells with 20 or more nominations behind them are present; anything
    // else reports nothing rather than a number invented from a handful.
    var OUTCOME = { '000': 36, '001': 10, '010': 88, '011': 49, '020': 100, '021': 85,
        '030': 100, '031': 98, '100': 6, '101': 1, '110': 60, '111': 31, '120': 98, '121': 77,
        '130': 100, '131': 99, '200': 0, '201': 1, '210': 29, '211': 14, '220': 97,
        '221': 73, '230': 100, '231': 98, '300': 0, '301': 0, '310': 0, '311': 0,
        '320': 88, '321': 64, '330': 100, '331': 98 };

    function outcomeRate( ageDays, S, O ) {
        if ( typeof ageDays !== 'number' || ageDays < 0 ) return null;
        var a = ageDays <= 2 ? 0 : ( ageDays <= 4 ? 1 : ( ageDays <= 6 ? 2 : 3 ) );
        var s = S <= 2 ? 0 : ( S <= 5 ? 1 : ( S <= 8 ? 2 : 3 ) );
        var v = OUTCOME[ '' + a + s + ( O > 0 ? 1 : 0 ) ];
        return typeof v === 'number' ? v : null;
    }

    function supportPercentile( s ) {
        var p = 0;
        for ( var i = 0; i < SUPPORT_PCTL.length; i++ ) if ( s >= SUPPORT_PCTL[ i ][ 0 ] ) p = SUPPORT_PCTL[ i ][ 1 ];
        return p;
    }

    // Topical activity of frequent reviewers, kept in a page the user owns
    // rather than baked into this script: it is data about named people, so it
    // stays under their control and deleting the page turns the feature off.
    // Activity only, which subjects someone reviews, never how they judge.
    var PROFILES_PAGE = 'User:Wilfredor/fpc-reviewer-profiles.json';
    var PROFILES_LS = 'fpcVoter.reviewerProfiles';
    var PROFILES_TTL = 30 * 86400000;
    var profilesData = null, profilesPromise = null;

    function loadProfiles( api ) {
        if ( profilesPromise ) return profilesPromise;
        try {
            var c = JSON.parse( localStorage.getItem( PROFILES_LS ) || 'null' );
            if ( c && Date.now() - c.at < PROFILES_TTL && c.doc ) {
                profilesData = c.doc;
                profilesPromise = Promise.resolve( c.doc );
                return profilesPromise;
            }
        } catch ( e ) {}
        profilesPromise = api.get( {
            action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main',
            titles: PROFILES_PAGE, format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var p = ( ( r && r.query && r.query.pages ) || [] )[ 0 ];
            var wt = p && p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots &&
                p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content;
            var doc = null;
            try { doc = wt ? JSON.parse( wt ) : null; } catch ( e ) { doc = null; }
            profilesData = doc;
            try { localStorage.setItem( PROFILES_LS, JSON.stringify( { at: Date.now(), doc: doc } ) ); } catch ( e ) {}
            return doc;
        }, function () { profilesPromise = null; return null; } );   // let a later open retry
        return profilesPromise;
    }

    // How many of this nomination's reviewers habitually review this subject,
    // "over-index" meaning their own share of it is at least 1.5x the project's.
    // Reviewers really do specialise (one reviews Historical 72% of the time
    // against a project rate of 5%), so this says whether the picture has been
    // looked at by people who know the genre.
    function subjectMatch( voters, subject ) {
        if ( !profilesData || !profilesData.reviewers || !subject ) return null;
        var base = ( profilesData.baseline || {} )[ subject ];
        if ( !base ) return null;
        var known = 0, matched = 0;
        voters.forEach( function ( name ) {
            var p = profilesData.reviewers[ name ];
            if ( !p ) return;
            known++;
            if ( ( p.t && p.t[ subject ] || 0 ) >= base * 1.5 ) matched++;
        } );
        return known ? { known: known, matched: matched, subject: subject } : null;
    }

    // Who has voted where, across the nominations hydrated on this page so far.
    // Built from wikitext already in hand, no extra requests, and it grows as
    // more of the page is scrolled into view.
    var pageVoters = {};

    function recordPageVoters( nomPage, wt ) {
        voteSigners( nomPage, wt ).forEach( function ( name ) {
            ( pageVoters[ name ] = pageVoters[ name ] || {} )[ nomPage ] = true;
        } );
    }

    // Who has a live vote on a nomination, read the way the close reads it:
    // the signer is the last user link before the date, so "per [[User:X]]" in
    // somebody's comment is not a vote by X. It used to be the first user link.
    function voteSigners( nomPage, wt ) {
        var seen = {}, out = [];
        Count.extractVoteRecords( wt || '', null, /\/removal\//i.test( nomPage || '' ) ).records.forEach( function ( r ) {
            if ( r.kind === 'comment' || !r.signer || seen[ r.signer ] ) return;
            seen[ r.signer ] = true;
            out.push( r.signer );
        } );
        return out;
    }

    // How many of this nomination's reviewers are also active on the rest of the
    // page? A panel of regulars and a panel of passers-by are different things,
    // and it is the one contrast between voters that needs no history lookup.
    function panelShape( nomPage, wt ) {
        var voters = voteSigners( nomPage, wt ), regulars = 0;
        voters.forEach( function ( name ) {
            var seen = pageVoters[ name ] ? Object.keys( pageVoters[ name ] ).length : 0;
            if ( seen >= 3 ) regulars++;
        } );
        return { total: voters.length, regulars: regulars, voters: voters };
    }

    // The votes the report weighs, the ones that count (see Count): supports
    // and opposes, or delist and keep votes on a delisting, with their times.
    function reportVotes( wt, delist ) {
        return Count.counted( wt, Wikitext.votingStart( wt ), !!delist ).filter( function ( r ) {
            return r.kind === 'support' || r.kind === 'oppose';
        } ).map( function ( r ) {
            return { kind: r.kind === 'support' ? 'S' : 'O', at: typeof r.sigTime === 'number' ? r.sigTime : null };
        } );
    }

    function passes( S, O ) { return S >= 7 && S >= 2 * O; }

    // How often would the outcome change if only a fraction of these reviewers
    // had happened to turn up? Project-wide this is 17% at 70% attendance; a
    // nomination well above that is one whose result rests on who showed up.
    function fragility( votes, keep ) {
        var S = 0, O = 0, i;
        for ( i = 0; i < votes.length; i++ ) votes[ i ].kind === 'S' ? S++ : O++;
        var actual = passes( S, O ), flips = 0, runs = 300;
        for ( var r = 0; r < runs; r++ ) {
            var s2 = 0, o2 = 0;
            for ( i = 0; i < votes.length; i++ ) {
                if ( Math.random() < keep ) votes[ i ].kind === 'S' ? s2++ : o2++;
            }
            if ( passes( s2, o2 ) !== actual ) flips++;
        }
        return flips / runs;
    }

    function nominationReport( wt, startMs, delist ) {
        var votes = reportVotes( wt, delist );
        var S = 0, O = 0, last = null, first = null;
        votes.forEach( function ( v ) {
            v.kind === 'S' ? S++ : O++;
            if ( v.at ) {
                if ( last === null || v.at > last ) last = v.at;
                if ( first === null || v.at < first ) first = v.at;
            }
        } );
        var now = Date.now();
        return {
            support: S, oppose: O, total: S + O,
            passing: passes( S, O ),
            needSupport: passes( S, O ) ? 0 : Math.max( 7 - S, 2 * O - S ),
            opposesToFlip: passes( S, O ) ? Math.max( 0, Math.floor( S / 2 ) - O + 1 ) : 0,
            percentile: supportPercentile( S ),
            fragility: votes.length ? fragility( votes, 0.7 ) : null,
            quietDays: last === null ? null : ( now - last ) / 86400000,
            ageDays: startMs ? ( now - startMs ) / 86400000 : ( first === null ? null : ( now - first ) / 86400000 )
        };
    }

    function toggleVoteReport( entry, btn ) {
        var open = entry.head.parentNode.querySelector( '.fpc-voter-report[data-for="' + escapeAttr( entry.nomPage ) + '"]' );
        if ( open ) { open.remove(); btn.classList.remove( 'is-open' ); return; }
        var r = nominationReport( entry.nomWikitext, entry.nomStartMs, /\/removal\//i.test( entry.nomPage || '' ) );
        var panel = panelShape( entry.nomPage, entry.nomWikitext );
        var subj = entry.gallery ? String( entry.gallery ).split( '/' )[ 0 ].split( '#' )[ 0 ].trim() : null;
        var match = subjectMatch( panel.voters, subj );
        var odds = r.ageDays === null ? null : outcomeRate( r.ageDays, r.support, r.oppose );

        // Lead with the answer in plain words, then the numbers behind it. The
        // previous version was six equal rows of percentages and made the
        // reader do the interpreting.
        var headline, tone;
        if ( odds === null ) { headline = 'Too early to say'; tone = ''; }
        else if ( odds >= 90 ) { headline = 'On track to pass'; tone = 'ok'; }
        else if ( odds >= 60 ) { headline = 'Likely to pass'; tone = 'ok'; }
        else if ( odds >= 35 ) { headline = 'Could go either way'; tone = 'warn'; }
        else { headline = 'Unlikely to pass as it stands'; tone = 'warn'; }

        var says = [];
        if ( !r.passing ) {
            says.push( 'Needs ' + r.needSupport + ' more support' + ( r.needSupport === 1 ? '' : 's' ) +
                ' to reach the threshold.' );
        } else if ( r.opposesToFlip <= 1 ) {
            says.push( 'One more oppose would sink it, about 5% of all promotions were this close.' );
        } else {
            says.push( 'Passing with ' + r.opposesToFlip + ' opposes of room.' );
        }
        if ( r.quietDays !== null && r.quietDays >= 3 && !r.passing ) {
            says.push( 'No vote for ' + Math.floor( r.quietDays ) +
                ' days, nominations that stall like this rarely recover.' );
        }
        // About the count, not the reviewer: whether some of the votes in it
        // may be struck. Read from the blocks the toolbar has already fetched.
        var blocked = Count.blockedVotes( entry.nomWikitext, entry.nomStartMs ? new Date( entry.nomStartMs ) : null,
            /\/removal\//i.test( entry.nomPage || '' ), voterBlocks );
        if ( blocked.votes.length ) {
            var bw = blocked.without, bPass = passes( bw.support, bw.oppose );
            var bNeed = Math.max( 7 - bw.support, 2 * bw.oppose - bw.support );
            says.push( ( blocked.votes.length === 1 ? 'One vote' : blocked.votes.length + ' votes' ) +
                ' in this count ' + ( blocked.votes.length === 1 ? 'is' : 'are' ) +
                ' from an account blocked for abusing multiple accounts; without ' +
                ( blocked.votes.length === 1 ? 'it' : 'them' ) + ' it ' +
                ( bPass ? 'still passes.' : 'needs ' + bNeed + ' more support' + ( bNeed === 1 ? '' : 's' ) + '.' ) );
        }
        if ( r.fragility !== null && r.fragility > 0.25 ) {
            says.push( 'The result rests on who turned up: it would change ' +
                Math.round( 100 * r.fragility ) + '% of the time if 3 in 10 reviewers had not voted.' );
        }

        var bar = odds === null ? '' :
            '<div class="rp-bar"><span style="width:' + odds + '%"></span></div>' +
            '<div class="rp-barlab">' + odds + '% of nominations at this age and standing were promoted</div>';

        var detail = [
            [ 'Votes', r.support + ' support · ' + r.oppose + ' oppose',
              'a typical nomination ends with ' + CORPUS.medianSupport ],
            [ 'Panel', panel.total + ' reviewer' + ( panel.total === 1 ? '' : 's' ) +
                ( panel.regulars ? ', ' + panel.regulars + ' also active elsewhere on this page' : '' ),
              panel.regulars >= 3 ? 'seen by the regulars' : 'mostly one-off visitors so far' ],
            [ 'Turnout risk', r.fragility === null ? 'n/a' : Math.round( 100 * r.fragility ) + '%',
              '17% is normal across the project' ]
        ].concat( match ? [
            [ 'Subject', match.matched + ' of ' + match.known + ' regulars review ' + match.subject + ' often',
              match.matched ? 'seen by people who know the genre' : 'no ' + match.subject + ' specialist has looked yet' ]
        ] : [] ).map( function ( d ) {
            return '<div class="rp-row"><span class="rp-k">' + d[ 0 ] + '</span>' +
                '<span class="rp-v">' + escapeAttr( d[ 1 ] ) + '</span>' +
                '<span class="rp-h">' + escapeAttr( d[ 2 ] ) + '</span></div>';
        } ).join( '' );

        var box = document.createElement( 'div' );
        box.className = 'fpc-voter-report';
        box.setAttribute( 'data-for', entry.nomPage );
        box.innerHTML =
            '<div class="rp-head ' + ( tone ? 'rp-' + tone : '' ) + '">' + escapeAttr( headline ) + '</div>' +
            bar +
            '<p class="rp-says">' + escapeAttr( says.join( ' ' ) ) + '</p>' +
            '<div class="rp-detail">' + detail + '</div>' +
            '<div class="rp-foot">Compared with 2,872 closed nominations. Describes the nomination, ' +
            'not the reviewers, who casts a vote carries no information the tally does not already hold.</div>';
        var host = entry.head.nextElementSibling;
        entry.head.parentNode.insertBefore( box, host ? host.nextSibling : entry.head.nextSibling );
        btn.classList.add( 'is-open' );
    }

    function renderReadinessBadge( entry ) {
        var existRow = ( entry.head.nextElementSibling && entry.head.nextElementSibling.classList.contains( 'fpc-widgets-row' ) ) ? entry.head.nextElementSibling : null;
        // Every element this function appends must be listed here. It runs nine
        // times per nomination, on mount, after the canvas analysis, and after
        // each async check lands, so anything missing from this sweep is
        // appended again on every pass. The vote-report button was, and showed
        // up nine times over.
        if ( existRow ) existRow.querySelectorAll( '.fpc-archiver-ready, .fpc-archiver-cam, .fpc-archiver-gps, .fpc-archiver-usage, .fpc-voter-report-btn' ).forEach( function ( e ) { e.remove(); } );
        if ( !entry.readiness ) return;
        var checks = entry.readiness.checks;
        var failed = checks.filter( function ( c ) { return !c.pass; } );
        var pill = document.createElement( 'span' );
        pill.className = 'fpc-archiver-ready';
        if ( failed.length === 0 ) {
            pill.classList.add( 'fpc-archiver-ready-ok' );
            pill.textContent = '✓ FP-ready';
            pill.title = '✓ FP-ready, no automatic issues found. Click for the full checklist.';
        } else {
            // Separate IMAGE-QUALITY/rule fails from process/discoverability
            // "fixups" (missing gallery line, empty caption, no depicts,
            // red-linked categories, metadata fields). A clean high-MP FP that
            // merely lacks process metadata must NOT be painted orange like a
            // real quality defect, the pill colour reflects quality fails only.
            var softRe = /Gallery line|Gallery target|MediaInfo caption|depicts|Red-linked categor|Description field|Author or photographer|Date field|Has topical categories/i;
            var qFailed = failed.filter( function ( c ) { return !softRe.test( c.name ); } );
            var sFailed = failed.filter( function ( c ) { return softRe.test( c.name ); } );
            if ( qFailed.length === 0 ) {
                // Only fixups, no quality defects → keep the neutral OK palette.
                pill.classList.add( 'fpc-archiver-ready-ok' );
                pill.textContent = '✓ FP-ready · ' + sFailed.length + ' fixup' + ( sFailed.length > 1 ? 's' : '' );
                pill.title = '✓ No image-quality issues, ' + sFailed.length + ' process/metadata fixup' +
                    ( sFailed.length > 1 ? 's' : '' ) + '. Click for details.';
            } else {
                // Severity-weighted colour from QUALITY fails only; critical ×2.
                var criticalRe = /Heavy crop|Severely (?:under|over)exposed|Hard (?:highlight|shadow) clipping|Possible AI-generated|Tilted (?:horizon|verticals)|Chromatic aberration|Visible noise|Native camera resolution|JPEG blocking|Lens distortion|Heavy vignetting|Banding|Date predates camera|Stitching seam|Over-sharpening|Over-cooked HDR|Information \/ Artwork|Below 60%|Exported below|blown|crushed/i;
                var score = qFailed.reduce( function ( s, c ) {
                    return s + ( criticalRe.test( c.name ) ? 2 : 1 );
                }, 0 );
                var sev = score >= 8 ? 5 : score >= 6 ? 4 : score >= 4 ? 3 : score >= 2 ? 2 : 1;
                pill.classList.add( 'fpc-archiver-ready-bad' );
                pill.classList.add( 'fpc-archiver-ready-sev-' + sev );
                pill.textContent = '⚠ ' + qFailed.length;
                pill.title = '⚠ ' + qFailed.length + ' possible quality issue' + ( qFailed.length > 1 ? 's' : '' ) +
                    ' (severity ' + sev + '/5)' + ( sFailed.length ? ' + ' + sFailed.length + ' process fixup' + ( sFailed.length > 1 ? 's' : '' ) : '' ) +
                    '. Click for the full list.';
            }
        }
        pill.addEventListener( 'click', function () { showReadinessPanel( entry ); } );
        var row = widgetsRow( entry.head );
        row.appendChild( pill );

        // Vote report, beside the readiness pill. FP-ready judges the picture;
        // this judges the nomination, how the vote stands, how much of it rests
        // on who happened to turn up, and whether it has gone quiet.
        if ( entry.nomWikitext ) {
            var rbtn = document.createElement( 'button' );
            rbtn.type = 'button';
            rbtn.className = 'fpc-voter-report-btn';
            rbtn.textContent = '📊 Vote report';
            rbtn.title = 'How this nomination stands against 2,872 closed ones';
            rbtn.addEventListener( 'click', function () { toggleVoteReport( entry, rbtn ); } );
            // A re-render replaces the button; if the reader had the report
            // open, keep it looking open rather than silently desyncing.
            if ( entry.head.parentNode.querySelector(
                '.fpc-voter-report[data-for="' + escapeAttr( entry.nomPage ) + '"]' ) ) {
                rbtn.classList.add( 'is-open' );
            }
            row.appendChild( rbtn );
        }

        // Camera type pill is now rendered inside the EXIF aside, next to the
        // camera name, removed from the widgets row to avoid duplication.
        var gps = checks.__gps;
        if ( gps ) {
            var gpsPill = document.createElement( 'a' );
            gpsPill.className = 'fpc-archiver-gps';
            gpsPill.textContent = '🌐 ' + gps.lat.toFixed( 4 ) + ', ' + gps.lon.toFixed( 4 );
            gpsPill.title = 'Open in OpenStreetMap';
            gpsPill.target = '_blank';
            gpsPill.rel = 'noopener';
            gpsPill.href = 'https://www.openstreetmap.org/?mlat=' + gps.lat + '&mlon=' + gps.lon + '#map=15/' + gps.lat + '/' + gps.lon;
            row.appendChild( gpsPill );
        }

        // GlobalUsage signal is now rendered as a tier line inside the EXIF
        // aside (see buildExifSummary → 'Educational value' section).

        // Stamp the synthesised technical headline so the EXIF aside renders it
        // at the top (re-stamped each pass, refines once Canvas checks land).
        // Pass the category-derived genre so the headline's tooltip reads the
        // flags in the right style context (macro DoF / wildlife crop / etc.).
        if ( entry.readiness.imageinfo ) {
            var tvGenre = genreForImage( entry.readiness.imageinfo, entry.readiness.wikitext );
            entry.readiness.imageinfo.__techVerdict = buildTechVerdict( checks, tvGenre );
        }

        // Always-visible EXIF block, positioned beside the image (same spot where
        // the old hover tooltip appeared).
        attachExifAside( entry );
    }

    // Tier classification for encyclopedic / educational value, derived from
    // the file's GlobalUsage report (count of articles across all Wikimedia
    // projects that transclude the image). Thresholds are calibrated against
    // typical FPC outcomes, a freshly-promoted FP usually starts in Bajo/Medio
    // and gradually rises as projects pick it up. Truncated counts (our query
    // caps results at 50) implicitly fall into Excepcional.

    function educationalTier( gu ) {
        if ( !gu ) return null;
        var n = gu.articleCount;
        var wk = ( gu.wikis && gu.wikis.length ) || 0;
        // Cross-wiki breadth is a stronger value signal than raw count in one
        // project: an image on 6 distinct wikis is more broadly useful than 6
        // articles on a single wiki. Breadth nudges the tier up, cheap, uses
        // the wikis[] already in the GlobalUsage report (no extra requests).
        var breadthNote = wk >= 3 ? ' Present on ' + wk + ' distinct wikis, broad cross-project reach.' : '';
        function t( key, label, stars, hint ) { return { key: key, label: label, stars: stars, hint: hint + breadthNote }; }
        if ( gu.truncated || n >= 50 ) return t( 'exceptional', 'Exceptional', 5, 'Used in 50+ pages, iconic encyclopedic value.' );
        if ( n >= 25 || wk >= 6 )      return t( 'outstanding', 'Outstanding', 4, 'Widespread cross-wiki use, high educational impact.' );
        if ( n >= 10 || wk >= 4 )      return t( 'high',        'High',        3, 'Used in many articles, clear educational value.' );
        if ( n >= 3  || wk >= 3 )      return t( 'medium',      'Medium',      2, 'Some encyclopedic adoption, moderate value.' );
        if ( n >= 1 )                  return t( 'low',         'Low',         1, 'Limited use so far, niche or recent upload.' );
        return                         t( 'unused',      'Unused',      0, 'Not currently used in any article, encyclopedic value unproven.' );
    }

    // Build a "wiki (count)" list for the usage tooltip, one wiki per line,
    // descending by count. No article titles, just where the image lands.

    function formatUsageTooltip( gu ) {
        if ( !gu ) return '';
        var byWiki = gu.usagesByWiki || {};
        var wikis = Object.keys( byWiki ).sort( function ( a, b ) { return byWiki[ b ].length - byWiki[ a ].length; } );
        if ( !wikis.length ) return '';
        return wikis.map( function ( w ) {
            return w + ' (' + byWiki[ w ].length + ')';
        } ).join( '\n' );
    }

    // Find the main image element of a nomination (the thumbnail/figure between
    // the heading and the next heading).
    // Find the main <img> element of a nomination (between this heading and the
    // next). Used to anchor the always-visible EXIF aside.

    function findNomImage( head ) {
        var node = head.nextElementSibling;
        while ( node ) {
            if ( node.classList && node.classList.contains( 'mw-heading' ) ) break;
            if ( node.querySelector ) {
                var img = node.querySelector( 'img' );
                if ( img && img.naturalWidth >= 100 || ( img && img.width >= 100 ) ) return img;
                if ( img && !img.complete ) return img;
            }
            node = node.nextElementSibling;
        }
        return null;
    }

    // Walk siblings between this heading and the next; return per-image entries
    // for set nominations. Each entry: { img, link, container, fileTitle }.
    // Tries .gallerybox first (most common), then falls back to any large image
    // inside the section that has a File: link.

    function findSetImages( head ) {
        var entries = [];
        var seen = {};
        var node = head.nextElementSibling;
        while ( node ) {
            if ( node.classList && node.classList.contains( 'mw-heading' ) ) break;
            if ( node.querySelectorAll ) {
                // Prefer .gallerybox structure
                node.querySelectorAll( '.gallerybox, li.gallerybox' ).forEach( function ( gb ) {
                    var img = gb.querySelector( 'img' );
                    var link = gb.querySelector( 'a.mw-file-description, a[href*="/wiki/File:"]' );
                    if ( !img || !link ) return;
                    var t = extractFileTitle( link );
                    if ( !t || seen[ t ] ) return;
                    seen[ t ] = true;
                    var captionEl = gb.querySelector( '.gallerytext, .thumbcaption' ) || gb;
                    entries.push( { img: img, link: link, container: captionEl, fileTitle: t } );
                } );
                // Fallback: any large img with a File link, when no gallerybox exists
                if ( !node.querySelector( '.gallerybox, li.gallerybox' ) ) {
                    node.querySelectorAll( 'a[href*="/wiki/File:"]' ).forEach( function ( link ) {
                        var img = link.querySelector( 'img' );
                        if ( !img ) return;
                        if ( ( img.naturalWidth || img.width ) < 100 ) return;
                        var t = extractFileTitle( link );
                        if ( !t || seen[ t ] ) return;
                        seen[ t ] = true;
                        var container = link.closest( '.thumbinner, figure, .floatright, .floatleft, span, p' ) || link.parentNode;
                        entries.push( { img: img, link: link, container: container, fileTitle: t } );
                    } );
                }
            }
            node = node.nextElementSibling;
        }
        return entries;
    }


    function extractFileTitle( link ) {
        var href = link.getAttribute( 'href' ) || '';
        var m = href.match( /\/wiki\/(File:[^?#]+)/ );
        if ( !m ) return null;
        try { return decodeURIComponent( m[ 1 ] ).replace( /_/g, ' ' ); }
        catch ( e ) { return m[ 1 ].replace( /_/g, ' ' ); }
    }


    function attachExifAside( entry ) {
        if ( !entry.readiness ) return;
        // Set nominations: walk each gallery thumb and attach its own EXIF aside.
        if ( entry.isSet ) {
            var api = new mw.Api();
            attachSetExifAsides( entry, api );
            return;
        }
        if ( !entry.readiness.imageinfo ) return;
        var img = findNomImage( entry.head );
        if ( !img ) return;
        attachAsideToImage( img, entry.readiness.imageinfo, entry.fileTitle, entry.readiness.wikitext );
    }


    function attachSetExifAsides( entry, api ) {
        var setEntries = findSetImages( entry.head );
        setEntries.forEach( function ( se ) {
            if ( se.container.querySelector( ':scope > .fpc-archiver-exif-inline' ) ) return;
            fetchRawImageInfo( se.fileTitle, api ).then( function ( res ) {
                if ( !res || !res.ii ) return;
                res.ii.__title = se.fileTitle;
                var exifText = buildExifSummary( res.ii, res.wt );
                if ( !exifText ) return;
                var block = document.createElement( 'div' );
                block.className = 'fpc-archiver-exif-inline';
                block.dataset.fpcKey = entry.fileTitle + '::' + se.fileTitle;
                block.innerHTML = exifText;
                se.container.appendChild( block );
                triggerGeocodeForElement( block );
                triggerAuthorFpCount( block );
            } );
        } );
    }


    // Pull the AUTHOR from the file description (Information/Photograph/Artwork
    // author field, a [[User:…]] / {{u|…}} credit, {{Creator:…}}, plain text, or
    // an own-work credit → the uploader). The author is often NOT the uploader or
    // nominator. Returns { user, name } or null (user is null for non-Commons-user
    // authors, in which case no FP count is shown).
    function extractAuthor( wt, imageinfo ) {
        wt = wt || '';
        var m = wt.match( /\|\s*(?:author|photographer|artist)\s*=\s*([^\n]*)/i );
        var raw = m ? m[ 1 ].trim() : '';
        var user = null, name = '', creator = false, um;
        if ( ( um = raw.match( /\[\[\s*User\s*:\s*([^\]|#/]+?)\s*(?:\|\s*([^\]]*?))?\s*\]\]/i ) ) ) {
            user = um[ 1 ].replace( /_/g, ' ' ).trim();
            name = ( um[ 2 ] && um[ 2 ].trim() ) || user;
        } else if ( ( um = raw.match( /\{\{\s*(?:u|user|ut|user[ _]?link)\s*\|\s*(?:1\s*=\s*)?([^}|]+?)\s*[}|]/i ) ) ) {
            user = um[ 1 ].trim();
            name = user;
        } else if ( ( um = raw.match( /\{\{\s*User\s*:\s*([^/}|]+)/i ) ) ) {
            // User-subpage attribution template, e.g. {{User:The Photographer/info}}.
            user = um[ 1 ].replace( /_/g, ' ' ).trim();
            name = user;
        } else if ( ( um = raw.match( /\{\{\s*Creator\s*:\s*([^}|]+)/i ) ) ) {
            name = um[ 1 ].trim(); creator = true;   // creator entity (countable via its template)
        } else if ( raw ) {
            name = raw.replace( /\{\{[^}]*\}\}/g, '' ).replace( /\[\[[^\]|]*\|([^\]]+)\]\]/g, '$1' )
                .replace( /\[\[([^\]]+)\]\]/g, '$1' ).replace( /<[^>]+>/g, '' ).replace( /'{2,}/g, '' ).trim();
        }
        if ( !user && !creator ) {
            var ownWork = /\{\{\s*own\b|own work|self-?made|^self$/i.test( raw );
            if ( ownWork && imageinfo && imageinfo.__firstUploadUser ) { user = imageinfo.__firstUploadUser; if ( !name ) name = user; }
        }
        name = ( name || '' ).replace( /\s+/g, ' ' ).trim();
        if ( !user && !creator && USER_ALIASES[ _norm( name ) ] ) user = name;
        if ( user && CANONICAL_USER_NAMES[ _norm( user ) ] ) {
            user = CANONICAL_USER_NAMES[ _norm( user ) ];
            name = user;
        }
        if ( name.length > 60 ) name = name.slice( 0, 57 ) + '…';
        return name ? { user: user, name: name, creator: creator } : null;
    }

    // Featured-picture count for a Commons USER (cached). Exact from the curated
    // "Category:Featured pictures by <user>"; falls back to a username-scoped
    // CirrusSearch when that category doesn't exist.
    // FP count + RANK for an author. Primary source: the daily Pi-bot leaderboard
    // "Commons:Featured pictures/Statistics/Featured pictures by creator", a
    // sortable table of User → count that the bot maintains across all the
    // inconsistently-named per-author categories. Gives the official count AND a
    // real rank among the (opt-in) listed creators. Fetched + parsed ONCE/session.
    var _fpLeaderboard = null;
    function fetchFpLeaderboard() {
        if ( _fpLeaderboard ) return _fpLeaderboard;
        if ( typeof mw === 'undefined' || !mw.Api ) return ( _fpLeaderboard = Promise.resolve( null ) );
        _fpLeaderboard = new mw.Api().get( {
            action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main',
            titles: 'Commons:Featured pictures/Statistics/Featured pictures by creator',
            format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var p = ( ( r && r.query && r.query.pages ) || [] )[ 0 ];
            var wt = p && p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content;
            if ( !wt ) return null;
            var byNorm = {};
            wt.split( '\n' ).forEach( function ( line ) {
                var m = line.match( /\[\[\s*User:\s*([^\]|]+).*?\[\[\s*:?\s*Category:\s*([^\]|]+).*align="right"\s*\|\s*(\d+)/i );
                if ( !m ) return;
                var user = m[ 1 ].trim(), cat = m[ 2 ].trim(), n = parseInt( m[ 3 ], 10 );
                var k = user.toLowerCase().replace( /[^a-z0-9]/g, '' );
                if ( !k ) return;
                if ( !byNorm[ k ] || n > byNorm[ k ].n ) byNorm[ k ] = { user: user, n: n, cat: cat };
            } );
            var list = Object.keys( byNorm ).map( function ( k ) { return byNorm[ k ]; } );
            list.sort( function ( a, b ) { return b.n - a.n; } );
            list.forEach( function ( e, i ) { e.rank = i + 1; } );   // mutates byNorm entries
            return { byNorm: byNorm, total: list.length };
        } ).catch( function () { return null; } );
        return _fpLeaderboard;
    }
    var authorFpCache = {};
    var USER_ALIASES = {
        wilfredor: [ 'The Photographer' ],
        thephotographer: [ 'Wilfredor' ]
    };
    var CANONICAL_USER_NAMES = {
        wilfredor: 'Wilfredor',
        thephotographer: 'Wilfredor'
    };
    function userAliases( name ) {
        var out = [], seen = {};
        function add( s ) {
            s = ( s || '' ).replace( /_/g, ' ' ).replace( /\s+/g, ' ' ).trim();
            var k = _norm( s );
            if ( !k || seen[ k ] ) return;
            seen[ k ] = true; out.push( s );
        }
        add( name );
        ( USER_ALIASES[ _norm( name ) ] || [] ).forEach( add );
        return out;
    }
    function fpSearchQuery( spec ) {
        return fpSearchQueries( spec )[ 0 ] || 'insource:"featured=1"';
    }
    function fpSearchQueries( spec ) {
        // Match the contributor as an actual credit-line link, "User:Name" (or
        // the "Creator:Name" template), NOT the bare word. A bare insource:"Granada"
        // also hits every file merely categorised under or captioned about Granada,
        // Spain, wildly overcounting (the reported 58-vs-real bug). The User:/Creator:
        // prefix restricts the match to the author/uploader signature.
        var toks = spec.creator
            ? [ 'Creator:' + spec.creator ]
            : userAliases( spec.user ).map( function ( u ) { return 'User:' + u; } );
        toks = toks.map( function ( t ) { return ( t || '' ).replace( /"/g, '' ); } ).filter( Boolean );
        return toks.map( function ( t ) { return 'insource:"featured=1" insource:"' + t + '"'; } );
    }
    function _norm( s ) { return ( s || '' ).toLowerCase().replace( /[^a-z0-9]/g, '' ); }
    function authorFpCount( spec ) {
        var key = 'u:' + ( spec.user || '' ) + '|c:' + ( spec.creator || '' ) + '|up:' + ( spec.uploader || '' );
        if ( authorFpCache[ key ] ) return authorFpCache[ key ];
        authorFpCache[ key ] = fetchFpLeaderboard().then( function ( lb ) {
            if ( lb ) {
                // Try the author's own identity first, then the own-work uploader
                // (same Commons user as the creator when the credit is a display-
                // name Creator, e.g. {{Creator:Diego Delso}} uploaded by Poco a poco).
                var cands = [];
                userAliases( spec.user ).forEach( function ( u ) { cands.push( u ); } );
                cands.push( spec.creator );
                userAliases( spec.uploader ).forEach( function ( u ) { cands.push( u ); } );
                for ( var i = 0; i < cands.length; i++ ) {
                    if ( !cands[ i ] ) continue;
                    var e = lb.byNorm[ _norm( cands[ i ] ) ];
                    if ( e ) return { n: e.n, rank: e.rank, total: lb.total,
                        fpsHref: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent( ( 'Category:' + e.cat ).replace( / /g, '_' ) ),
                        rankHref: 'https://commons.wikimedia.org/wiki/Commons:Featured_pictures/Statistics/Featured_pictures_by_creator' };
                }
            }
            // Not on the (opt-in) leaderboard → CirrusSearch count of the AUTHOR, no rank.
            if ( typeof mw === 'undefined' || !mw.Api ) return null;
            var qs = fpSearchQueries( spec.user ? { user: spec.user } : { creator: spec.creator } );
            return Promise.all( qs.map( function ( q ) {
                return new mw.Api().get( {
                    action: 'query', list: 'search', srsearch: q, srnamespace: 6, srlimit: 1, srinfo: 'totalhits', format: 'json'
                } ).then( function ( r ) {
                    var hits = ( r && r.query && r.query.searchinfo && r.query.searchinfo.totalhits ) || 0;
                    return { n: hits, q: q };
                } ).catch( function () { return { n: 0, q: q }; } );
            } ) ).then( function ( rows ) {
                rows.sort( function ( a, b ) { return b.n - a.n; } );
                var best = rows[ 0 ] || { n: 0, q: qs[ 0 ] || '' };
                return { n: best.n, rank: null, fpsHref: 'https://commons.wikimedia.org/w/index.php?fulltext=1&ns6=1&search=' + encodeURIComponent( best.q ), rankHref: null };
            } );
        } ).catch( function () { return null; } );
        return authorFpCache[ key ];
    }
    function triggerAuthorFpCount( el ) {
        var slot = el.querySelector( '.fpc-author-fp' );
        if ( !slot ) return;
        var spec = ( slot.dataset.fpcFpUser || slot.dataset.fpcFpCreator ) ? {
            user: slot.dataset.fpcFpUser || null,
            creator: slot.dataset.fpcFpCreator || null,
            uploader: slot.dataset.fpcFpUploader || null
        } : null;
        if ( !spec ) { slot.remove(); return; }
        authorFpCount( spec ).then( function ( res ) {
            if ( !slot.isConnected ) return;
            if ( !res || !res.n ) {
                // No FP count → drop the WHOLE Author line. The bare author name
                // is redundant with the file's own description/info.
                var sec = slot.closest ? slot.closest( '.fpc-exif-sec' ) : null;
                if ( sec ) sec.remove(); else slot.remove();
                return;
            }
            // Two separate links: the COUNT opens this author's featured pictures;
            // the RANK opens the leaderboard table.
            var txt = res.n + ' FP' + ( res.n > 1 ? 's' : '' );
            var html = '(<a href="' + res.fpsHref + '" target="_blank" rel="noopener" title="' +
                escapeAttr( 'See this author\'s featured pictures' ) + '">' + txt + '</a>';
            if ( res.rank ) {
                html += ' · <a href="' + res.rankHref + '" target="_blank" rel="noopener" title="' +
                    escapeAttr( '#' + res.rank + ' of ' + res.total + ' on the daily "Featured pictures by creator" leaderboard (opt-in)' ) +
                    '">#' + res.rank + '</a>';
            }
            html += ')';
            slot.innerHTML = html;
        } );
    }

    function triggerGeocodeForElement( el ) {
        var slot = el.querySelector( '.fpc-exif-geocode' );
        if ( !slot ) return;
        var coords = slot.dataset.fpcGeocode;
        if ( !coords ) return;
        var p = coords.split( ',' );
        if ( p.length !== 2 ) return;
        var gps = { lat: parseFloat( p[ 0 ] ), lon: parseFloat( p[ 1 ] ) };
        var climateMonth = parseInt( slot.dataset.fpcClimateMonth || '0', 10 );
        // A Google Maps link to actually SEE the place, shown whether or not a
        // Wikipedia article matched the coordinates.
        var mapsHref = 'https://www.google.com/maps/search/?api=1&query=' + gps.lat + ',' + gps.lon;
        var mapsLink = ' <a class="fpc-exif-maps" href="' + escapeAttr( mapsHref ) +
            '" target="_blank" rel="noopener" title="Show this location on Google Maps">📍 Google Maps</a>';
        reverseGeocode( gps ).then( function ( label ) {
            if ( !slot.isConnected ) return;
            if ( !label ) {
                // No Wikipedia article matched, still show the coordinates with a
                // Google Maps link so the reviewer can see the place.
                slot.innerHTML = gps.lat.toFixed( 5 ) + ', ' + gps.lon.toFixed( 5 ) + mapsLink;
                return;
            }
            slot.innerHTML = escapeAttr( label ) + mapsLink;
            // Chain climate normals lookup using the article title we just got.
            // Strip distance suffix " (X km away)" before passing as article title.
            if ( !climateMonth ) return;
            var articleTitle = label.replace( /\s*\(\d+(?:\.\d+)?\s*km away\)\s*$/, '' );
            fetchClimateNormals( articleTitle, climateMonth ).then( function ( clim ) {
                if ( !slot.isConnected ) return;
                if ( !clim ) return;
                var parts = [];
                if ( typeof clim.highC === 'number' ) parts.push( 'high ' + clim.highC.toFixed( 0 ) + '°C' );
                if ( typeof clim.lowC === 'number' ) parts.push( 'low ' + clim.lowC.toFixed( 0 ) + '°C' );
                if ( typeof clim.meanC === 'number' && parts.length === 0 ) parts.push( 'mean ' + clim.meanC.toFixed( 0 ) + '°C' );
                if ( !parts.length ) return;
                var climEl = document.createElement( 'div' );
                climEl.className = 'fpc-exif-climate';
                climEl.innerHTML = '<small>' + clim.monthName + ' avg: ' + parts.join( ' / ' ) +
                    ' <i>(climate normal at ' + escapeAttr( articleTitle ) + ', not the captured day)</i></small>' +
                    helpIcon(
                        'Useful as a sanity check on EXIF + image content: a snow scene in a location averaging 28°C high in that month doesn\'t fit (or the photo was taken at much higher elevation). Helps spot misdated EXIF.\n\n' +
                        'Caveats: climate normals are decades-averaged, they hide heat waves, freak snowfalls, microclimates near coasts/mountains. Image taken at the same place but on a higher peak will be 5–10°C colder than the lowland normal.\n\n' +
                        'Data source: the {{Weather box}} template that volunteer editors keep on Wikipedia articles for cities and regions. Many smaller places (villages, parks) don\'t have one, in those cases this line is silent.'
                    );
                slot.parentNode.insertBefore( climEl, slot.nextSibling );
            } );
        } );
    }

    var rawImageInfoCache = {};


    function fetchRawImageInfo( title, api ) {
        if ( rawImageInfoCache[ title ] ) return rawImageInfoCache[ title ];
        rawImageInfoCache[ title ] = api.get( {
            action: 'query', titles: title,
            redirects: 1,
            prop: 'imageinfo|revisions|duplicatefiles',
            iiprop: 'size|mime|commonmetadata|user|timestamp|sha1',
            iilimit: 'max',
            rvprop: 'content', rvslots: 'main',
            dflimit: 5,
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var allII = p.imageinfo || [];
            var ii = allII[ 0 ] || null;
            if ( ii ) {
                var firstUp = allII[ allII.length - 1 ];
                if ( firstUp ) {
                    ii.__firstUploadTimestamp = firstUp.timestamp;
                    ii.__firstUploadUser = firstUp.user;
                }
                ii.__duplicateFiles = ( p.duplicatefiles || [] ).map( function ( d ) { return d.name; } );
            }
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            return ii && ii.width ? { ii: ii, wt: wt } : null;
        } ).catch( function () { return null; } );
        return rawImageInfoCache[ title ];
    }


    function attachAsideToImage( img, imageinfo, key, wt ) {
        if ( !prefs.showInfoBox ) return; // user turned the overview off in options
        // Remove any prior aside for this key (re-render).
        document.querySelectorAll( '.fpc-archiver-exif-side, .fpc-archiver-exif-below' ).forEach( function ( el ) {
            if ( el.dataset.fpcKey === key ) {
                if ( el._cleanup ) el._cleanup();
                el.remove();
            }
        } );
        if ( imageinfo ) imageinfo.__title = key;
        var exifText = buildExifSummary( imageinfo, wt );
        if ( !exifText ) return;

        // Panoramic images (aspect > 2.5) get the EXIF block placed BELOW the
        // image as a normal block element, never scaled, never floated. The
        // side-anchored aside would force a panorama to grow to the EXIF
        // height, producing an absurd 2000+ px wide image. Below-placement
        // keeps the image at its authored size.
        var ratio = ( imageinfo && imageinfo.width && imageinfo.height )
            ? ( imageinfo.width / imageinfo.height ) : 0;
        var isPanoramic = ratio >= 2.5;
        // A box with no room beside its image comes here as well, from the
        // frame loop of the side placement below.
        function placeBelow( target ) {
            var below = document.createElement( 'div' );
            below.className = 'fpc-archiver-exif-below';
            below.dataset.fpcKey = key;
            below.innerHTML = exifText;
            var anchor = target.closest( '.thumb, figure, .floatright, .floatleft, .wpImageAnnotatorFile' ) || target;
            if ( anchor.parentNode ) {
                anchor.parentNode.insertBefore( below, anchor.nextSibling );
            } else {
                document.body.appendChild( below );
            }
            // Gentle fade-in (no image scaling happens in the below-placement case).
            if ( !( window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches ) ) {
                below.style.opacity = '0';
                below.style.transition = 'opacity .35s ease';
                requestAnimationFrame( function () { requestAnimationFrame( function () { below.style.opacity = '1'; } ); } );
            }
            triggerGeocodeForElement( below );
            triggerAuthorFpCount( below );
            resolveCameraLinkInside( below );
            mountDeepInspectButton( below, key, imageinfo, wt );
            [ 'mousedown', 'mouseup', 'click', 'dblclick' ].forEach( function ( evt ) {
                below.addEventListener( evt, function ( e ) { e.stopPropagation(); } );
            } );
        }
        if ( isPanoramic ) {
            placeBelow( img );
            return;
        }

        var aside = document.createElement( 'div' );
        aside.className = 'fpc-archiver-exif-side';
        aside.dataset.fpcKey = key;
        aside.innerHTML = exifText;
        // Anchor the aside in document.body with absolute positioning derived
        // from the image's current bounding rect, and re-sync every animation
        // frame while the aside is alive. Cheap (~60fps) and correct: the
        // aside follows the image through any layout change (vote panel
        // appearing, image lazy-loading, window resize, etc.) on the very
        // next frame, with no MutationObserver false-positives or DOM-flow
        // surprises from container-relative positioning.
        document.body.appendChild( aside );
        // The aside starts invisible and fades in, so its first appearance is
        // gentle rather than a pop. It is laid out at full size immediately
        // (opacity doesn't affect offsetHeight), so we can still measure its
        // height to scale the image before revealing it.
        var prefersReduced = ( window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches ) || !prefs.animate;
        var asideRevealed = false;
        if ( !prefersReduced ) {
            aside.style.opacity = '0';
            aside.style.transition = 'opacity .35s ease';
        }
        function revealAside() {
            if ( asideRevealed || prefersReduced ) return;
            asideRevealed = true;
            requestAnimationFrame( function () { aside.style.opacity = '1'; } );
        }
        triggerGeocodeForElement( aside );
        triggerAuthorFpCount( aside );
        resolveCameraLinkInside( aside );
        mountDeepInspectButton( aside, key, imageinfo, wt );

        // Swallow clicks so they don't reach MediaWiki / MediaViewer / other
        // gadgets that hook clicks on file-page anchors. Clicks on legitimate
        // child links inside the aside (e.g. the "first" duplicate link)
        // still navigate because we only stopPropagation, not preventDefault.
        // Also ensures dragging across the aside selects text instead of
        // bubbling up to something that interprets it as an image click.
        [ 'mousedown', 'mouseup', 'click', 'dblclick' ].forEach( function ( evt ) {
            aside.addEventListener( evt, function ( e ) { e.stopPropagation(); } );
        } );

        var imgContainer = img.closest( '.thumb, figure.mw-default-size, figure[typeof~="mw:File"], figure.mw-halign-right, figure.mw-halign-left, figure.mw-halign-center, figure.mw-halign-none, .floatright, .floatleft' );
        var thumbInner = img.closest( '.thumbinner, figure, .gallerybox' );
        // Capture the image's rendered size as authored by MediaWiki (the
        // FPC nom's `400px` etc.), then only scale UP when the EXIF aside is
        // taller than the image. We compute the new width explicitly so the
        // image preserves the FPC-intended width when no scaling is needed
        // (setting width:auto would let the <img> revert to its source
        // resolution and grow unnecessarily).
        var origStyleW = img.style.width;
        var origStyleH = img.style.height;
        var origContainerMinH = imgContainer ? imgContainer.style.minHeight : '';
        var origContainerMinW = imgContainer ? imgContainer.style.minWidth : '';
        var origThumbMinH = thumbInner ? thumbInner.style.minHeight : '';
        var origThumbMinW = thumbInner ? thumbInner.style.minWidth : '';
        var baseW = 0, baseH = 0;
        function captureBase() {
            baseW = img.offsetWidth;
            baseH = img.offsetHeight;
        }
        if ( img.complete && img.naturalWidth ) {
            captureBase();
        } else {
            img.addEventListener( 'load', captureBase, { once: true } );
        }
        var lastScaleH = -1;
        // Manual per-frame tween of the image size. We do NOT use a CSS
        // transition here: the size is set in the same frame the aside is
        // created/measured, where transitions are unreliable (the browser often
        // coalesces the change and skips the animation). Interpolating the size
        // ourselves every rAF frame is guaranteed to animate.
        var tween = null; // { fromW, fromH, toW, toH, start, dur, restore }
        var nowMs = function () {
            return ( window.performance && window.performance.now ) ? window.performance.now() : Date.now();
        };
        function applySize( w, h ) {
            img.style.width = w + 'px';
            img.style.height = h + 'px';
            if ( imgContainer ) { imgContainer.style.minHeight = h + 'px'; imgContainer.style.minWidth = w + 'px'; }
            if ( thumbInner && thumbInner !== imgContainer ) { thumbInner.style.minHeight = h + 'px'; thumbInner.style.minWidth = w + 'px'; }
        }
        function restoreSize() {
            img.style.width = origStyleW;
            img.style.height = origStyleH;
            if ( imgContainer ) { imgContainer.style.minHeight = origContainerMinH; imgContainer.style.minWidth = origContainerMinW; }
            if ( thumbInner && thumbInner !== imgContainer ) { thumbInner.style.minHeight = origThumbMinH; thumbInner.style.minWidth = origThumbMinW; }
        }
        function startTween( toW, toH, restore ) {
            if ( prefersReduced ) {
                if ( restore ) restoreSize(); else applySize( toW, toH );
                revealAside();
                return;
            }
            tween = { fromW: img.offsetWidth || baseW, fromH: img.offsetHeight || baseH,
                toW: toW, toH: toH, restore: !!restore, start: nowMs(), dur: 380 };
        }
        function advanceTween() {
            if ( !tween ) return;
            var t = ( nowMs() - tween.start ) / tween.dur;
            if ( t < 0 ) t = 0;
            if ( t >= 1 ) {
                if ( tween.restore ) restoreSize(); else applySize( tween.toW, tween.toH );
                tween = null;
                revealAside(); // box appears only after the image has finished growing
                return;
            }
            var e = t < 0.5 ? 2 * t * t : -1 + ( 4 - 2 * t ) * t; // easeInOutQuad
            applySize(
                Math.round( tween.fromW + ( tween.toW - tween.fromW ) * e ),
                Math.round( tween.fromH + ( tween.toH - tween.fromH ) * e )
            );
        }
        // Remember the image\'s src so we can rebind to a replacement <img>
        // node if MediaWiki gadgets (DiscussionTools "Reply", FlaggedRevs
        // diff, live previews) re-render the comment section and detach the
        // original. Without this rebind, the aside would self-destruct
        // permanently the first time the user replies anywhere on the page.
        var imgSrc = img.currentSrc || img.src || '';
        var imgFile = ( imgSrc.match( /Special:FilePath\/([^?]+)/ ) || [ , null ] )[ 1 ] || null;

        var rafHandle = 0;
        var lastTop = -1;
        var lastLeft = -1;
        var lastHeight = -1;
        var alive = true;
        var detachedSinceFrame = 0; // frames the img has been detached
        function findReplacementImg() {
            // Try same src first (exact match).
            var candidates = document.querySelectorAll( '.fpc-widgets-row ~ * img, figure img, .wpImageAnnotatorFile img, .mw-file-element img, .thumbinner img' );
            for ( var i = 0; i < candidates.length; i++ ) {
                var c = candidates[ i ];
                if ( ( c.currentSrc || c.src || '' ) === imgSrc ) return c;
            }
            // Fall back to FilePath portion match (CDN may rewrite the URL).
            if ( imgFile ) {
                for ( var j = 0; j < candidates.length; j++ ) {
                    var s = candidates[ j ].currentSrc || candidates[ j ].src || '';
                    if ( s.indexOf( imgFile ) >= 0 ) return candidates[ j ];
                }
            }
            return null;
        }
        function tick() {
            if ( !alive ) return;
            rafHandle = requestAnimationFrame( tick );
            if ( !document.body.contains( img ) ) {
                // The image was detached. Don\'t self-destruct yet, try to
                // rebind to a replacement node. Grace period of ~120 frames
                // (≈2 s at 60 fps) absorbs DiscussionTools / live-preview
                // re-renders that briefly tear out then re-insert content.
                var replacement = findReplacementImg();
                if ( replacement ) {
                    // An old image still loading must not measure the new one
                    // later, once that one has been grown.
                    img.removeEventListener( 'load', captureBase );
                    img = replacement;
                    imgContainer = img.closest( '.thumb, figure.mw-default-size, figure[typeof~="mw:File"], figure.mw-halign-right, figure.mw-halign-left, figure.mw-halign-center, figure.mw-halign-none, .floatright, .floatleft' );
                    thumbInner = img.closest( '.thumbinner, figure, .gallerybox' );
                    detachedSinceFrame = 0;
                    aside.style.display = 'block';
                    // The new node comes at the size the page gives it, and
                    // nothing had sized it to the box. Seen on 6 November 2026,
                    // after a vote refreshed the nomination, the box kept its
                    // height beside an image half as tall and covered the votes
                    // under it. So the new image gets the page's own sizes back,
                    // in case it is a node that comes back already grown, and is
                    // grown to the box on this same frame. It is the same picture
                    // at the same URL, so while it loads the size measured on the
                    // first one holds. Its own load is waited for only when the
                    // first never had one, as by then it may have been grown.
                    restoreSize();
                    lastScaleH = -1;
                    if ( img.complete && img.naturalWidth ) captureBase();
                    else if ( !baseH ) img.addEventListener( 'load', captureBase, { once: true } );
                    // Continue this frame with the new img.
                } else {
                    aside.style.display = 'none';
                    detachedSinceFrame++;
                    if ( detachedSinceFrame > 120 ) {
                        cleanup();
                        aside.remove();
                    }
                    return;
                }
            } else if ( detachedSinceFrame ) {
                detachedSinceFrame = 0;
                aside.style.display = 'block';
            }
            var rect = img.getBoundingClientRect();
            var top = rect.top + window.scrollY;
            var left = rect.right + window.scrollX + 8;
            if ( top !== lastTop || left !== lastLeft ) {
                aside.style.top = top + 'px';
                aside.style.left = left + 'px';
                lastTop = top;
                lastLeft = left;
            }
            // Advance the manual size tween (if any) every frame.
            advanceTween();
            // Scale the image proportionally only when the EXIF aside is taller
            // than the image's authored size, otherwise the aside would extend
            // below the image and cover comments. When EXIF is shorter, leave the
            // image untouched. A change in target height (re)starts the tween.
            var h = aside.offsetHeight;
            if ( h > 0 && baseH > 0 && h !== lastScaleH ) {
                lastScaleH = h;
                lastHeight = h;
                if ( h > baseH ) {
                    startTween( Math.round( baseW * ( h / baseH ) ), h, false );
                } else {
                    startTween( baseW, baseH, true ); // animate back to authored size
                }
            }
            // A box with no room beside its image goes under it, as a
            // panorama's does. Beside a nomination at a window 1054 px wide it
            // ran past the right edge of the page (5 December 2026). The room
            // is measured for the image at the size it is growing to, so the
            // box moves once, before the image has grown.
            var room = document.documentElement ? document.documentElement.clientWidth : 0;
            var boxW = aside.offsetWidth;
            if ( room > 0 && boxW > 0 && rect.left + ( tween ? tween.toW : img.offsetWidth ) + 8 + boxW > room ) {
                cleanup();
                aside.remove();
                placeBelow( img );
            }
        }
        function cleanup() {
            alive = false;
            if ( rafHandle ) cancelAnimationFrame( rafHandle );
            img.style.transition = '';
            img.style.width = origStyleW;
            img.style.height = origStyleH;
            if ( imgContainer ) {
                imgContainer.style.transition = '';
                imgContainer.style.minHeight = origContainerMinH;
                imgContainer.style.minWidth = origContainerMinW;
            }
            if ( thumbInner && thumbInner !== imgContainer ) {
                thumbInner.style.transition = '';
                thumbInner.style.minHeight = origThumbMinH;
                thumbInner.style.minWidth = origThumbMinW;
            }
        }
        aside._cleanup = cleanup;
        tick();
    }

    // Build the always-visible EXIF block as structured HTML with sections and
    // interpretation hints that go beyond raw metadata (35mm-equivalent focal,
    // aperture/shutter/ISO context, golden-hour detection, % of native MP,
    // JPEG quality from KB/MP, etc.).

    // Genre taxonomy. FP subject CATEGORIES are the strongest, least-ambiguous
    // style signal and disambiguate an otherwise-ambiguous focal length: ≈100 mm
    // on an INSECT is a macro, the same 100 mm on a BIRD is a telephoto. So
    // classify category-FIRST, then fall back to lens / focal / aperture.
    var GENRE_CAT_RE = {
        astro: /(astronom|astrophoto|milky ?way|galax|nebula|\bstars?\b|star ?field|star ?trail|star ?cluster|aurora|comet|eclipse|night sky|deep[- ]?sky|supernova|constellation)/,
        macro: /(insect|arthropod|beetle|coleoptera|butterfl|moth|lepidoptera|spider|arachnid|\bbees?\b|wasps?|hornet|hymenoptera|\bants?\b|\bflies\b|\bfly\b|diptera|dragonfl|damselfl|odonata|grasshopper|orthoptera|mantis|weevil|cicada|aphid|hemiptera|caterpillar|\blarva|\bbugs?\b|snails?|\bslugs?\b|gastropod|macro photograph|close-?ups?|extreme close|focus[- ]?stack)/,
        wildlife: /(\bbirds?\b|\baves\b|ornitholog|raptor|owls?|eagles?|hawks?|falcons?|herons?|egrets?|ducks?|geese|swans?|passerine|waders?|seabird|songbird|mammal|wildlife|\bfauna|\bdeer\b|\bfox(?:es)?\b|wolf|wolves|bears?|primate|monkey|\bapes?\b|felid|feline|big cat|leopard|tiger|lions?|antelope|rodent|squirrel|reptil|snakes?|serpent|lizard|crocodil|alligator|turtles?|tortoise|amphibian|frogs?|\btoad|whales?|dolphin|cetacean|\bseals?\b|otter|sharks?|\bfish\b|marine life|underwater)/,
        architecture: /(architectur|buildings?|church|cathedral|basilica|chapel|mosque|synagogue|\btemples?|shrine|pagoda|castles?|fortress|fortification|citadel|\bwalls?\b|rampart|palaces?|\bmanor|\bbridges?|viaduct|aqueduct|towers?|skyscraper|monument|memorial|\binteriors?\b|\bnave\b|facade|façade|\bruins?\b|amphitheatre|colosseum|lighthouse|railway station|cityscape|skyline)/,
        landscape: /(landscapes?|mountains?|\bpeaks?\b|\balps\b|\bhills?\b|valley|canyon|gorge|\blakes?\b|\brivers?\b|waterfalls?|\bcascade|coast|seascape|\bseas?\b|\bocean|\bbeach|\bcliffs?\b|\bfjord|glaciers?|\bdesert|\bdunes?\b|forests?|woodland|\bfields?\b|meadow|sunsets?|sunrise|cloudscape|panoramas?|wetland|\bmoor\b|tundra|volcano|\bcaves?\b)/,
        portrait: /(portraits?|self-?portrait|\bpeople\b|\bperson\b|\bmen\b|\bwomen\b|\bman\b|\bwoman\b|\bfaces?\b|\bmodels?\b|headshot)/,
        aerial: /(\baerial\b|\bdrones?\b|bird'?s-?eye|from the air)/
    };
    // Each genre carries SEVERAL phrasings of "how FPC judges this", picked
    // deterministically per image (see genreForImage) so the same line doesn't
    // repeat across noms. Each variant is a complete sentence that also reads well
    // after "Genre context: looks like X." in the technical-headline tooltip.
    var GENRE_META = {
        astro: { label: 'astrophotography', guides: [
            'Judged on pinpoint stars, low shadow noise, light-pollution gradients, and any tracking or stacking used.',
            'Look at how tight and round the stars are, how clean the shadows stay, and whether the sky is free of gradients.',
            'What counts here is star sharpness and controlled noise above all, plus a neutral sky; tracking or stacking is normal.',
            'Weighed mostly on sharp, round points of light and noise, then on how well gradients and the sky were handled.'
        ] },
        macro: { label: 'macro / close-up', guides: [
            'It lives or dies on where the razor-thin focus falls; check the key detail is sharp and whether frames were stacked for depth.',
            'Depth of field is inherently tiny, what matters is that the crucial plane (eyes, stamen) is sharp, and how any focus stack blended.',
            'Judge the exact focus plane and how the shallow depth was handled; stacking for more front-to-back detail is common and fine.',
            'The thin DoF is a given here; look at whether the important detail landed in focus and how cleanly any stack merged.'
        ] },
        wildlife: { label: 'wildlife / telephoto', guides: [
            'Judged mostly on a tack-sharp subject and eye, the moment or behaviour caught, and clean separation from the background, a heavy crop is normal here.',
            'Look first at eye sharpness and the pose; reviewers routinely forgive a tight crop on a distant animal.',
            'What carries it is a critically sharp eye, a telling moment, and a clean background; cropping in hard on a far subject is expected, not a fault.',
            'The bar is a sharp subject (especially the eye) plus behaviour or gesture, a big crop is part of the genre.'
        ] },
        architecture: { label: 'architecture', guides: [
            'Judged on corrected verticals and perspective, even sharpness across the frame, and Freedom-of-Panorama for the structure.',
            'Look for straight verticals with no keystoning, edge-to-edge detail, and check the country\'s FoP rules for the building.',
            'What matters is perspective control, uniform corner-to-corner sharpness, and whether Freedom-of-Panorama covers the depicted work.',
            'Weighed on clean verticals, even corners, and the FoP status of the building or monument.'
        ] },
        landscape: { label: 'landscape', guides: [
            'Weighed on corner-to-corner sharpness, a level horizon, and the quality of light more than anything else.',
            'Look for edge-to-edge detail, a straight horizon, and light that gives the scene depth.',
            'What counts is sharpness across the whole frame, a true horizon, and flattering light.',
            'Judged on front-to-back and side-to-side sharpness, a level horizon, and the light.'
        ] },
        portrait: { label: 'portrait', guides: [
            'Judged on eye and face focus, natural skin rendering, and how cleanly the subject separates from the background.',
            'Look first at whether the eyes are critically sharp, then at skin tones and subject-background separation.',
            'What carries it is focus on the eyes, believable skin, and a clean background.',
            'Weighed on eye sharpness, natural skin, and separation from the backdrop.'
        ] },
        aerial: { label: 'aerial / drone', guides: [
            'Judged on overall sharpness despite platform motion, the perspective, and whether any stitching and the horizon hold up.',
            'Look at how sharp it stayed given the moving platform, plus the vantage and a level horizon.',
            'What matters is holding sharpness in spite of motion, a clean perspective, and a straight horizon if stitched.',
            'Weighed on sharpness from a moving platform, the chosen vantage, and horizon/stitch integrity.'
        ] }
    };
    // Stable per-image hash so a genre line is varied across noms but fixed for a
    // given image (no flicker when the box re-renders after canvas analysis).
    function _genreSeed( s ) {
        s = String( s || '' ); var h = 0;
        for ( var i = 0; i < s.length; i++ ) h = ( ( h << 5 ) - h + s.charCodeAt( i ) ) | 0;
        return Math.abs( h );
    }
    function classifyGenre( catText, focalEq, fnum, subjM, shutSec, iso, lensLc ) {
        catText = catText || '';
        function R( g, why ) { return { key: g, label: GENRE_META[ g ].label, guide: GENRE_META[ g ].guides[ 0 ], why: why }; }
        // 1) Confident category match for a SPECIFIC subject (NOT the landscape
        //    catch-all), the strongest, least-ambiguous cue. Order: most
        //    specific subject first.
        var SPECIFIC = [ 'astro', 'macro', 'wildlife', 'architecture', 'portrait', 'aerial' ];
        for ( var i = 0; i < SPECIFIC.length; i++ ) {
            if ( GENRE_CAT_RE[ SPECIFIC[ i ] ].test( catText ) ) return R( SPECIFIC[ i ], 'from its FP category' );
        }
        // 2) Gear cues that BEAT a generic "landscape" category. A macro lens (or
        //    very close focus) means a close-up even if the file is filed under a
        //    scene category like "Forests". Also resolves the scientific-name long
        //    tail (Nymphalidae, Coccinellidae…) that keywords can't enumerate.
        var isMacroLens = /\bmacro\b|micro[- ]?nikkor|\b1[:.]1\b|\bmp-e\b/.test( lensLc || '' );
        var isClose = ( subjM !== null && subjM !== undefined && subjM > 0 && subjM < 0.5 );
        if ( shutSec !== null && shutSec !== undefined && shutSec >= 8 && iso && iso >= 1600 ) return R( 'astro', 'a long exposure at high ISO' );
        if ( isMacroLens || isClose ) return R( 'macro', isMacroLens ? 'a macro lens' : 'a very close focus distance' );
        // 3) A landscape CATEGORY is a confident subject, it beats a tele-focal
        //    wildlife guess (telephoto-compressed landscapes exist).
        if ( GENRE_CAT_RE.landscape.test( catText ) ) return R( 'landscape', 'from its FP category' );
        // 4) Remaining gear / focal cues.
        if ( focalEq && focalEq >= 300 ) return R( 'wildlife', 'a long telephoto' );
        if ( focalEq && focalEq >= 45 && focalEq <= 200 && fnum && fnum <= 2.8 &&
            subjM !== null && subjM !== undefined && subjM >= 0.7 && subjM <= 6 ) return R( 'portrait', 'short tele at a wide aperture on a close subject' );
        if ( focalEq && focalEq <= 50 && fnum && fnum >= 8 ) return R( 'landscape', 'a wide lens stopped down' );
        return null;
    }

    // Extract the genre inputs from imageinfo + file wikitext (categories) and
    // classify. Shared by the EXIF box ("Likely genre") and the technical
    // headline's tooltip so both read the same genre.
    function genreForImage( imageinfo, wt, cats ) {
        if ( !imageinfo ) return null;
        var meta = {};
        ( imageinfo.commonmetadata || [] ).forEach( function ( m ) { meta[ m.name ] = m.value; } );
        var make = metaStr( meta.Make ), model = metaStr( meta.Model );
        var cameraType = classifyCamera( make, model, meta );
        var sensor = sensorSpecs( cameraType, model, make );
        var focal = meta.FocalLength ? parseFloat( exifNumber( meta.FocalLength, 1 ) ) : null;
        var focal35 = ( meta.FocalLengthIn35mmFormat || meta.FocalLengthIn35mmFilm ) ?
            parseInt( meta.FocalLengthIn35mmFormat || meta.FocalLengthIn35mmFilm, 10 ) : null;
        var fnum = ( meta.FNumber || meta.ApertureValue ) ? parseFloat( exifNumber( meta.FNumber || meta.ApertureValue, 2 ) ) : null;
        var shutSec = meta.ExposureTime ? exifSeconds( meta.ExposureTime ) : null;
        var iso = meta.ISOSpeedRatings ? parseInt( meta.ISOSpeedRatings, 10 ) : null;
        var lensLc = metaStr( meta.LensModel || meta.Lens ).toLowerCase();
        var focalEq = focal35 || ( focal && sensor ? focal * sensor.crop : null );
        var subjM = meta.SubjectDistance ? exifSeconds( meta.SubjectDistance ) : null;
        var catText = ( ( wt || '' ).match( /\[\[\s*category\s*:[^\]|#]+/gi ) || [] )
            .concat( cats || [] ).join( ' · ' ).toLowerCase();
        var gen = classifyGenre( catText, focalEq, fnum, subjM, shutSec, iso, lensLc );
        if ( gen ) {
            // Vary the guidance phrasing per image (stable for this file) so the
            // same sentence doesn't repeat across nominations.
            var variants = GENRE_META[ gen.key ].guides;
            var seedKey = imageinfo.__title || ( ( imageinfo.width || '' ) + 'x' + ( imageinfo.height || '' ) + make + model );
            gen.guide = variants[ _genreSeed( seedKey ) % variants.length ];
        }
        return gen;
    }

    function geolocationExpectedForImage( gen, wt, cats ) {
        if ( gen && ( gen.key === 'landscape' || gen.key === 'architecture' || gen.key === 'aerial' ) ) return true;
        var text = ( ( wt || '' ).match( /\[\[\s*category\s*:[^\]|#]+/gi ) || [] )
            .concat( cats || [] ).join( ' · ' ).toLowerCase();
        if ( GENRE_CAT_RE.wildlife.test( text ) || GENRE_CAT_RE.macro.test( text ) || GENRE_CAT_RE.portrait.test( text ) ) return false;
        return /\b(?:views?|cityscapes?|skylines?|streets?|squares?|plazas?|parks?|gardens?|beaches?|coasts?|rivers?|lakes?|waterfalls?|mountains?|valleys?|caves?|interiors?|rooms?|halls?|museums?|stations?|airports?|bridges?|monuments?|memorials?|statues?|sculptures?|buildings?|churches?|cathedrals?|mosques?|temples?|castles?|palaces?|fortresses?|lighthouses?|venues?|sites?|locations?|places?)\b/.test( text );
    }

    // Genre-aware technique flags, CALIBRATED against real FP EXIF distributions
    // (sampled from "Featured pictures of …" categories 2026-06-14). Deep-DoF
    // genres, landscape / architecture / cityscape / interior / aerial, are
    // shot near base ISO and stopped down to f/8–f/11; well under 10% of real FPs
    // break this. INFO-level only (FP exceptions exist, such as selective focus
    // or dim interiors), "look here" prompts, not failures. Astro is deliberately
    // excluded (its aperture is bimodal, moon and planets at f/8 to f/14 against
    // f/1.8–2.8), and wildlife motion is already covered by the reciprocal flag.
    function genreTechniqueFlags( gen, meta ) {
        if ( !gen || !meta ) return [];
        var out = [];
        var fnum = ( meta.FNumber || meta.ApertureValue ) ? parseFloat( exifNumber( meta.FNumber || meta.ApertureValue, 2 ) ) : null;
        var iso = meta.ISOSpeedRatings ? parseInt( exifNumber( meta.ISOSpeedRatings, 0 ), 10 ) : null;
        if ( gen.key === 'landscape' || gen.key === 'architecture' || gen.key === 'aerial' ) {
            if ( fnum && fnum < 4 ) out.push( { level: 'info', name: 'Wide aperture for the genre',
                note: 'f/' + fnum + ' on what looks like a ' + gen.label + ' shot. FP ' + gen.label + 's are typically f/8–f/11 for front-to-back sharpness (real FPs rarely go wider than f/5.6), a wide aperture here risks soft corners or an out-of-focus foreground unless selective focus was intended.' } );
            if ( iso && iso > 1600 ) out.push( { level: 'info', name: 'High ISO for the genre',
                note: 'ISO ' + iso + ' on a ' + gen.label + '. These are almost always shot near base ISO (100–200) on a stable support; this is unusually high, check the shadows for noise that would not survive FP scrutiny.' } );
        }
        return out;
    }

    function buildExifSummary( imageinfo, wt ) {
        if ( !imageinfo ) return null;
        var meta = {};
        ( imageinfo.commonmetadata || [] ).forEach( function ( m ) { meta[ m.name ] = m.value; } );

        // ─── Common values used across multiple sections ─────────────────────
        var make = metaStr( meta.Make ).trim();
        var model = metaStr( meta.Model ).trim();
        var cam = ( model && make && model.toLowerCase().indexOf( make.toLowerCase() ) === 0 )
            ? model : ( make + ' ' + model ).trim();
        var lens = metaStr( meta.LensModel || meta.Lens ).trim();
        var cameraType = classifyCamera( make, model, meta );
        var sensor = sensorSpecs( cameraType, model, make );
        var focal = meta.FocalLength ? parseFloat( exifNumber( meta.FocalLength, 1 ) ) : null;
        var focal35 = ( meta.FocalLengthIn35mmFormat || meta.FocalLengthIn35mmFilm ) ?
            parseInt( meta.FocalLengthIn35mmFormat || meta.FocalLengthIn35mmFilm, 10 ) : null;
        var fnum = ( meta.FNumber || meta.ApertureValue ) ? parseFloat( exifNumber( meta.FNumber || meta.ApertureValue, 2 ) ) : null;
        var shutterStr = meta.ExposureTime ? exifShutter( meta.ExposureTime ) : null;
        var iso = meta.ISOSpeedRatings ? parseInt( meta.ISOSpeedRatings, 10 ) : null;
        var gps = getGpsInfo( meta );
        if ( !gps && wt ) gps = extractWikitextLocation( wt );
        var captureDate = parseExifDate( meta.DateTimeOriginal );
        // Prefer the FIRST upload date (original publication on Commons) over
        // the latest file revision, re-uploads are often years later and
        // confuse "captured then sat X years before upload".
        var uploadDate = ( imageinfo.__firstUploadTimestamp && new Date( imageinfo.__firstUploadTimestamp ) )
            || ( imageinfo.timestamp && new Date( imageinfo.timestamp ) )
            || null;
        var sections = [];
        function secKey( label ) {
            return label
                ? label.toLowerCase().replace( /[^a-z0-9]+/g, '-' ).replace( /^-|-$/g, '' )
                : 'camera'; // the label-less first block is the camera/sensor section
        }
        function pushSection( label, lines ) {
            if ( !lines.length ) return;
            var head = label ? '<span class="fpc-exif-sec-label">' + label + '</span>' : '';
            sections.push( { key: secKey( label ), html: head + lines.join( '<br>' ) } );
        }

        // ─── TECHNICAL HEADLINE (synthesised, see buildTechVerdict) ─────────
        var tv = imageinfo.__techVerdict;
        if ( tv ) {
            sections.push( { key: 'headline', html: '<span class="fpc-tech-verdict fpc-tech-' + tv.tone + '">' + tv.text +
                helpIcon( tv.detail || '' ) + '</span>' } );
        }

        // ─── BLOCK 1: CAMERA & SENSOR ────────────────────────────────────────
        // Sensor box is floated to the top-right of the section (via CSS) and
        // PREPENDED to the camera line (not its own row), so there's no <br>
        // between the box and the camera title, text flows to its left.
        var camLines = [];
        var firstLine = '';
        if ( sensor ) firstLine += sensorBoxHTML( sensor );
        if ( cam || lens ) {
            var headBits = [];
            if ( cam ) {
                var typeBadge = '';
                if ( cameraType && cameraType.kind !== 'unknown' ) {
                    typeBadge = ' <small class="fpc-exif-cam-type">' + escapeAttr( cameraType.label ) + '</small>';
                }
                var releaseYr = cameraReleaseYear( make, model );
                var yrTxt = releaseYr ? ' <small>(' + releaseYr + ')</small>' : '';
                // Try the static DB first (covers ~90% of FPC cameras and
                // points to a real verified Wikipedia article). If the model
                // isn't in the DB, emit a "pending" link and let
                // resolveCameraLinkInside() probe en.wikipedia.org at render
                // time. Either way, no Special:Search redirect, only real
                // articles, or plain text if none exists.
                var camDb = expectedMpForCamera( make, model );
                var staticTitle = camDb && CAMERA_WIKI_TITLE[ camDb.name ];
                var camHtml;
                if ( staticTitle ) {
                    var url = 'https://en.wikipedia.org/wiki/' + encodeURIComponent( staticTitle.replace( / /g, '_' ) );
                    camHtml = '<a class="fpc-exif-cam-link" href="' + escapeAttr( url ) +
                        '" target="_blank" rel="noopener" title="Wikipedia: ' + escapeAttr( staticTitle ) +
                        '"><b>' + escapeAttr( cam ) + '</b></a>';
                } else {
                    camHtml = '<a class="fpc-exif-cam-link fpc-exif-cam-link-pending" href="#" data-fpc-cam-make="' + escapeAttr( make || '' ) +
                        '" data-fpc-cam-model="' + escapeAttr( model || '' ) +
                        '" target="_blank" rel="noopener" title="Looking up Wikipedia article…"><b>' + escapeAttr( cam ) + '</b></a>';
                }
                headBits.push( camHtml + yrTxt + typeBadge );
            }
            if ( lens ) {
                var lensTip = '';
                try {
                    var li = lensInfo( lens );
                    var ls = lensSpecFromName( lens );
                    var tcTxt = ls && ls.teleconverter ? '\nWith a ' + ls.teleconverter + '× teleconverter: ' + lensFocalTxt( ls ) + ' in use.' : '';
                    if ( li ) {
                        var sw = li.sweet[ 0 ] === li.sweet[ 1 ] ? 'f/' + li.sweet[ 0 ] : 'f/' + li.sweet[ 0 ] + '–' + li.sweet[ 1 ];
                        lensTip = helpIcon(
                            li.name + '\n\n' +
                            ( li.sweetRule ? 'Typical sweet spot (the usual rule, not measured for this lens): ' : 'Sharpness sweet spot: ' ) + sw +
                            ( li.macro ? '\nMacro: ' + ( li.mag ? li.mag + ':1' : '~1:1' ) : '' ) +
                            '\nMax aperture: f/' + li.maxAp + ' · ' + li.use + ' · ' + li.grade + '-grade' + tcTxt + '\n\n' +
                            li.note + '\n\n' +
                            'From the curated FPC lens database, used to put the deep-inspection sharpness/aperture calls in context.'
                        );
                    } else if ( ls ) {
                        lensTip = helpIcon(
                            lens + '\n\n' + lensFocalTxt( ls ) + ( ls.macro ? '\nMacro lens' : '' ) + ( ls.stabilized ? '\nOptically stabilised' : '' ) + tcTxt + '\n\n' +
                            'Read from the lens name' + ( ls.teleconverter ? ' (the teleconverter is included in these figures)' : '' ) + '. Most lenses are sharpest about two stops down from wide open and softest, above all in the corners, wide open.'
                        );
                    }
                } catch ( e ) {}
                headBits.push( '<small class="fpc-exif-lens">' + escapeAttr( lens ) + '</small>' + lensTip );
            }
            firstLine += headBits.join( '  ·  ' );
        }
        if ( firstLine ) camLines.push( firstLine );
        if ( sensor ) {
            var sBits = [ sensor.label + ' <small>(' + sensor.wMm + '×' + sensor.hMm + 'mm' +
                ( sensor.approx ? ', approx' : '' ) + ')</small>' ];
            if ( sensor.crop !== 1.0 ) sBits.push( '<small>crop ' + sensor.crop + 'x</small>' );
            // Pixel pitch is a SENSOR property, use the camera's native MP
            // (from DB), NOT the image's MP (which differs when cropped/upscaled).
            var camDbForPitch = expectedMpForCamera( make, model );
            var pitchMP = ( camDbForPitch && camDbForPitch.mp ) || ( imageinfo.width * imageinfo.height / 1e6 );
            var ppx = pixelPitchUm( sensor.sensorMm2, pitchMP );
            if ( ppx ) sBits.push( '<small>pixel pitch ' + ppx.toFixed( 2 ) + 'μm</small>' );
            camLines.push( '<small>' + sBits.join( ' · ' ) + '</small>' +
                helpIcon(
                    'Pixel pitch is how big each pixel is on the sensor. Rough guide: pro full-frame sits at 4–6 μm, modern APS-C at 3.5–4.5 μm, Micro 4/3 around 3.3 μm, 1″ compacts 2.4 μm, and phones rarely above 1.5 μm.\n\n' +
                    'Why it matters: smaller pixels capture finer detail but get noisy sooner, usually past ISO 1600, which is where FPC reviewers start looking closely. They also hit diffraction earlier: softening begins around f/(pitch × 2), so a 4 μm sensor stays crisp to about f/8 but is visibly softer by f/16.\n\n' +
                    'Crop factor sets the field of view: 50 mm on a 1.5× APS-C frames like 75 mm on full-frame. It also drives depth of field, bigger sensors give shallower focus at the same f-stop.'
                ) );
        }
        pushSection( '', camLines );

        // ─── BLOCK 2: CAPTURE SETTINGS ───────────────────────────────────────
        var capLines = [];
        var capBits = [];
        if ( focal ) {
            var focalTxt = Math.round( focal ) + 'mm';
            if ( focal35 && Math.abs( focal35 - focal ) >= 2 ) focalTxt += ' <small>(' + focal35 + 'mm eq.)</small>';
            capBits.push( focalTxt );
        }
        if ( fnum ) capBits.push( 'f/' + ( fnum < 10 ? fnum.toFixed( 1 ) : fnum.toFixed( 0 ) ) );
        if ( shutterStr ) capBits.push( shutterStr );
        if ( iso ) capBits.push( 'ISO ' + iso );
        if ( capBits.length ) {
            // Append FF-equivalent inline (cross-format reference) but skip the
            // descriptive interp ("sweet-spot", "fast handheld", etc.) per user
            // request, keep just the raw technical values.
            if ( focal && fnum && sensor && sensor.crop !== 1.0 ) {
                capBits.push( '<small>≈ FF: ' + Math.round( focal * sensor.crop ) + 'mm f/' + ( fnum * sensor.crop ).toFixed( 1 ) + '</small>' );
            }
            capLines.push( capBits.join( ' · ' ) +
                helpIcon(
                    'Where lenses are sharpest: most peak about 2 stops down from wide open, for an f/2.8 lens that\'s f/5.6–f/8. Beyond f/11 even top glass softens from diffraction, so stopping down further trades sharpness for depth of field.\n\n' +
                    'Hand-holding rule of thumb (no stabilisation): keep the shutter at 1/(focal × crop) or faster. Modern IS/IBIS buys 3–5 extra stops, so a sharp shot at a slow shutter used either a tripod or stabilisation.\n\n' +
                    'ISO: each doubling is one stop more light and a bit more noise. As a guide, pro full-frame stays clean to about ISO 6400, APS-C shows noise from 3200, and M4/3 or phones push it past 1600.\n\n' +
                    '"≈ FF" rewrites the focal length and aperture as their full-frame equivalents, so you can compare angle of view and depth of field across different sensor sizes.'
                ) );
            pushSection( 'Capture', capLines );
        }

        // ─── BLOCK 2b: SHOOTING CONTEXT (synthesised) ────────────────────────
        // One human line so quality is judged in context, not against studio
        // ideals: EV (camera-independent light level) from the exposure triangle
        // + reciprocal-rule / per-sensor ISO-ceiling rules of thumb.
        var shutSec = meta.ExposureTime ? exifSeconds( meta.ExposureTime ) : null;
        if ( fnum && shutSec && iso ) {
            var ev = Math.log( fnum * fnum / shutSec ) / Math.LN2 - Math.log( iso / 100 ) / Math.LN2;
            var light = ev >= 14 ? 'Bright daylight'
                : ev >= 11 ? 'Daylight / open shade'
                : ev >= 8 ? 'Overcast or bright indoors'
                : ev >= 5 ? 'Low light / indoors'
                : 'Very low light / night';
            var ctxNotes = [];
            var focalEq = focal35 || ( focal && sensor ? focal * sensor.crop : null );
            if ( focalEq && focalEq >= 200 && shutSec > ( 1 / focalEq ) ) {
                ctxNotes.push( 'long lens (' + Math.round( focalEq ) + 'mm eq.) below the 1/focal reciprocal, needs IS or a tripod for sharpness' );
            }
            if ( shutSec >= 1 ) ctxNotes.push( 'long exposure (' + ( shutterStr || shutSec + 's' ) + '), tripod territory' );
            // The aperture against the lens (wide open is where lenses are
            // softest, corners above all) and against the sensor (past where
            // diffraction shows at 100% for its pixel size).
            var apc = apertureContext( meta, lens );
            if ( apc && apc.maxAp ) {
                if ( apc.wideOpen ) ctxNotes.push( 'shot wide open (f/' + fStopTxt( apc.maxAp ) + ' is the lens\'s widest at this focal length), where lenses are softest, above all in the corners' );
                else if ( apc.stops >= 0.3 ) ctxNotes.push( stopsTxt( apc.stops ) + ' down from the lens\'s widest (f/' + fStopTxt( apc.maxAp ) + ')' );
            }
            var dfr = diffractionApertures( sensor, expectedMpForCamera( make, model ) );
            if ( dfr && fnum >= dfr.visible ) ctxNotes.push( 'f/' + fStopTxt( fnum ) + ' is past where diffraction visibly softens this sensor (about f/' + fNumTxt( dfr.visible ) + ' for its ' + dfr.pitch.toFixed( 2 ) + ' µm pixels)' );
            else if ( dfr && fnum >= dfr.onset ) ctxNotes.push( 'at f/' + fStopTxt( fnum ) + ' diffraction is starting to soften fine detail (from about f/' + fNumTxt( dfr.onset ) + ' for this sensor\'s ' + dfr.pitch.toFixed( 2 ) + ' µm pixels), still mild' );
            if ( apc && apc.spec && apc.spec.teleconverter ) ctxNotes.push( 'with a ' + apc.spec.teleconverter + '× teleconverter (' + lensFocalTxt( apc.spec ) + ')' );
            var isoCeil = sensor ? ( sensor.crop <= 1.05 ? 6400 : sensor.crop <= 1.7 ? 3200 : 1600 ) : 3200;
            if ( iso >= isoCeil * 2 ) ctxNotes.push( 'ISO ' + iso + ' is high for ' + ( sensor ? sensor.label : 'this sensor class' ) + ', expect some noise' );
            var ctxLine = light + ' <small>(EV ' + ev.toFixed( 0 ) + ')</small>';
            if ( ctxNotes.length ) ctxLine += '<br><small>· ' + ctxNotes.join( '<br>· ' ) + '</small>';
            ctxLine += helpIcon(
                'EV (exposure value) sums up how much light the scene had, independent of the camera, roughly: 15 bright sun on snow, 13 hazy sun, 11 overcast, 8 a bright room, 4 a dim interior, below 1 night. It comes from the aperture, shutter and ISO (EV = log2(N²/t) − log2(ISO/100)).\n\n' +
                'The point is to judge the photo in context: noise and softness are expected in hard light and forgiven, but less so in easy light. The reciprocal rule and the per-sensor ISO ceilings are only rough guides, a tripod, stabilisation or a clean modern sensor easily beat them, so read these as "worth a look", not faults.'
            );
            pushSection( 'Shooting context', [ ctxLine ] );
        }

        // ─── BLOCK 2c: LIKELY GENRE → tailored review guidance (synthesised) ──
        // "Looks like X" from focal + aperture + DoF/subject distance + category
        // hints, with how FPC tends to judge that genre. Guidance, not a verdict;
        // emitted only when the signals are clear, else silent (no guessing).
        var focalEqG = focal35 || ( focal && sensor ? focal * sensor.crop : null );
        var gen = genreForImage( imageinfo, wt );
        if ( gen ) {
            var gBits = [];
            if ( focalEqG ) gBits.push( Math.round( focalEqG ) + 'mm eq.' );
            if ( fnum && fnum > 0 ) gBits.push( 'f/' + ( fnum < 10 ? fnum.toFixed( 1 ) : fnum.toFixed( 0 ) ) );
            if ( gen.key === 'astro' && shutterStr ) gBits.push( shutterStr );
            var gLine = 'Looks like <b>' + gen.label + '</b>' + ( gBits.length ? ' <small>(' + gBits.join( ' · ' ) + ')</small>' : '' ) +
                '<br><small>' + gen.guide + '</small>' +
                helpIcon(
                    'A best guess at the genre, so the photo is judged by the right yardstick, a razor-thin depth of field is normal for macro, and a heavy crop is normal for a distant bird. It reads the FP categories first (the subject is the clearest clue), then the lens, focal length, aperture and focus distance, because the same focal means different things by subject: ≈100 mm is a macro on an insect but a telephoto on a bird. Detected here ' + gen.why + '. It is only a hint, when the signals are unclear the line is left off rather than guessed.'
                );
            pushSection( 'Likely genre', [ gLine ] );
        }

        // ─── BLOCK 3: OUTPUT (file dimensions + DoF context) ─────────────────
        var outLines = [];
        if ( imageinfo.width && imageinfo.height ) {
            var mp = imageinfo.width * imageinfo.height / 1e6;
            outLines.push( '<b>Image:</b> ' + imageinfo.width + ' × ' + imageinfo.height + ' = <b>' + mp.toFixed( 1 ) + ' MP</b>' +
                helpIcon(
                    'What the pixel count is good for: 6 MP fills a 1080p screen, 8 MP a 4K screen, and 24 MP approaches 8K. In print, 23 MP makes a 50 × 33 cm gallery print at 300 DPI, or a 100 × 67 cm poster at 150 DPI.\n\n' +
                    'FPC accepts anything from 2 MP up, but most of today\'s featured pictures are 12 MP or more, and reviewers expect the resolution to match the camera\'s class.'
                ) );
            var camDb = expectedMpForCamera( make, model );
            if ( camDb && camDb.mp ) {
                var pct = Math.round( mp / camDb.mp * 100 );
                var nativeDims = nativeDimensionsFor( camDb, cameraType );
                var nativeStr = nativeDims ? nativeDims.long + ' × ' + nativeDims.short + ' = ' : '';
                var nativeHelp = helpIcon(
                    'How much of the sensor the image actually uses. Below ~70% of native, the usual concern in FPC discussion is "unnecessary loss of detail", though wildlife often passes at 30–50% (the subject was simply far away), while landscapes below ~80% tend to draw questions.\n\n' +
                    'Absolute pixels matter more than the percentage, though: 50% of a 45 MP body still beats a full 24 MP frame, whereas a 10 MP body cropped to 80% is harder to defend.\n\n' +
                    'Above 110% usually means a stitched panorama (fine), an upscale (worth checking), or simply that the camera is not in our database.'
                );
                if ( pct < 95 ) {
                    outLines.push( '<b>Camera native max:</b> ' + nativeStr + '<b>' + camDb.mp + ' MP</b> ' +
                        '<small>this image uses <b>' + pct + '%</b> of sensor pixels</small>' + nativeHelp );
                } else if ( pct > 110 ) {
                    if ( camDb.highResMp && mp <= camDb.highResMp * 1.12 ) {
                        outLines.push( '<b>Camera native max:</b> ' + nativeStr + '<b>' + camDb.mp + ' MP</b> ' +
                            '<small>image is <b>' + pct + '%</b> (' + mp.toFixed( 1 ) + ' MP), consistent with this body\'s sensor-shift high-res mode (up to ~' + camDb.highResMp + ' MP)</small>' + nativeHelp );
                    } else {
                        outLines.push( '<b>Camera native max:</b> ' + nativeStr + '<b>' + camDb.mp + ' MP</b> ' +
                            '<small>image is <b>' + pct + '%</b> of native (stitched panorama?)</small>' + nativeHelp );
                    }
                } else {
                    outLines.push( '<b>Camera native max:</b> ' + nativeStr + '<b>' + camDb.mp + ' MP</b> ' +
                        '<small>image at full sensor resolution</small>' + nativeHelp );
                }
            }
        }
        if ( imageinfo.size ) {
            var mb = imageinfo.size / 1024 / 1024;
            var fmt = imageinfo.mime ? imageinfo.mime.replace( /^image\//, '' ).toUpperCase() : '';
            var sizeLine = mb.toFixed( 1 ) + ' MB' + ( fmt ? ' ' + fmt : '' );
            if ( imageinfo.width && imageinfo.height && /jpeg|jpg/i.test( imageinfo.mime || '' ) ) {
                var kbMp = ( imageinfo.size / 1024 ) / ( imageinfo.width * imageinfo.height / 1e6 );
                sizeLine += ' <small>· ' + Math.round( kbMp ) + ' KB/MP (' +
                    jpegQualityLabel( kbMp, imageinfo.__sharpness, imageinfo.__noiseFloor ) + ')</small>';
            }
            outLines.push( sizeLine +
                helpIcon(
                    'File size per megapixel hints at how much detail survived the JPEG export. Typical FP-grade exports: 300–500 KB/MP for detail-rich landscapes and architecture, 200–350 for portraits (skin smoothing removes fine detail), and 100–200 for sky-heavy scenes.\n\n' +
                    'A low number alone can\'t tell heavy compression apart from heavy noise reduction, both strip fine detail. So once the canvas analysis lands, the label weighs three things together: KB/MP (file economy), sharpness (how well edges survived), and the noise floor (sensor noise left in flat areas).\n\n' +
                    'That separates the cases: denoising leaves pixels clean but still sharp; heavy compression leaves them soft and low-detail; a small file that still shows noise was just compressed hard. Above ~700 KB/MP on a sharp image is simply a high-quality export of a busy scene (foliage, stonework, fabric).'
                ) );
        }
        // Depth of field at this shot, shown ONLY when EXIF gives a real
        // subject distance. (The hyperfocal "Landscape focus tip" was removed:
        // it fired on any wide shot regardless of the actual scene and added no
        // value.)
        if ( focal && fnum && sensor ) {
            var subjectM = meta.SubjectDistance ? exifSeconds( meta.SubjectDistance ) : null;
            var dof = depthOfFieldStats( focal, fnum, sensor.crop, subjectM );
            if ( dof && dof.dof !== null && dof.dof !== Infinity && subjectM ) {
                outLines.push( 'Sharpness depth at this shot: from <b>' +
                    dof.near.toFixed( 1 ) + 'm to ' + ( dof.far === Infinity ? '∞' : dof.far.toFixed( 1 ) + 'm' ) +
                    '</b> <small>(focus was at ' + subjectM.toFixed( 1 ) + 'm,' + dofLabel( dof.dof ) + ')</small>' +
                    helpIcon(
                        'How deep the in-focus zone is. For reference: strong portrait isolation needs under 30 cm at the subject, a group needs 1–3 m to keep everyone sharp, and 1:1 macro often has under 5 mm even at f/16.\n\n' +
                        'When FPC says "the eye isn\'t sharp", it\'s usually just 5–10 cm of depth landing on the cheek or nose instead of the iris, modern eye-detect autofocus has mostly solved this.\n\n' +
                        '"Acceptably sharp" is measured against a circle of confusion scaled to the sensor, so at 100% zoom the sharp zone looks a little narrower than these numbers.'
                    ) );
            }
        }
        pushSection( 'Output', outLines );

        // ─── BLOCK 4: WHEN & WHERE ───────────────────────────────────────────
        var whenLines = [];
        if ( meta.DateTimeOriginal ) {
            var dRaw = metaStr( meta.DateTimeOriginal );
            var dMatch = dRaw.match( /^(\d{4}):(\d{2}):(\d{2})(?:\s+(\d{2}):(\d{2}))?/ );
            if ( dMatch ) {
                var dStr = dMatch[ 1 ] + '-' + dMatch[ 2 ] + '-' + dMatch[ 3 ];
                if ( dMatch[ 4 ] ) dStr += ' ' + dMatch[ 4 ] + ':' + dMatch[ 5 ];
                var todLabel = dMatch[ 4 ] ? timeOfDayLabel(
                    parseInt( dMatch[ 4 ], 10 ),
                    parseInt( dMatch[ 5 ], 10 ),
                    gps,
                    dMatch[ 1 ] + '-' + dMatch[ 2 ] + '-' + dMatch[ 3 ]
                ) : null;
                var dateLine = dStr;
                if ( todLabel ) {
                    dateLine += ' <small>· ' + todLabel + '</small>';
                }
                // Moon: inline on the same line, only when the scene is dark
                // (night / blue hour / twilight), when moonlight actually
                // matters for the image.
                var isNightish = todLabel && /night|blue hour|twilight/i.test( todLabel );
                if ( isNightish && captureDate ) {
                    var moon = moonPhaseAt( captureDate );
                    if ( moon ) {
                        dateLine += ' <small>· ' + moon.name + ' (' +
                            ( moon.illumination * 100 ).toFixed( 0 ) + '% lit)</small>';
                    }
                }
                dateLine += helpIcon(
                    'Golden hour (sun 0–6° up) gives warm light, long shadows and depth, flattering for most outdoor subjects. Blue hour (sun -6° to -3°) is the brief 20–40 minute window where city lights balance a deep blue sky.\n\n' +
                    'Midday sun (above 30°) is harsh: short shadows, bluish shadows on faces, washed-out colour. Good for deserts, peaks and sports; tough for portraits, food and fine architecture.\n\n' +
                    'The sun\'s elevation is worked out astronomically from the GPS latitude and the capture date, so the label holds at any latitude and season, including high-latitude summers with no real night.\n\n' +
                    'The moon only shows when the scene is actually dark and GPS is present, since its phase doesn\'t matter for a daytime shot.'
                );
                whenLines.push( dateLine );
            }
        }
        if ( gps ) {
            var monthForClimate = '';
            if ( meta.DateTimeOriginal ) {
                var mm = metaStr( meta.DateTimeOriginal ).match( /^(\d{4}):(\d{2}):/ );
                if ( mm ) monthForClimate = String( parseInt( mm[ 2 ], 10 ) );
            }
            whenLines.push( '<span class="fpc-exif-geocode" data-fpc-geocode="' + escapeAttr( gps.lat + ',' + gps.lon ) +
                '" data-fpc-climate-month="' + escapeAttr( monthForClimate ) + '">looking up location…</span>' +
                helpIcon(
                    'GPS marks where the camera was, not always the subject: a long telephoto can sit hundreds of metres away, a drone records its hover point, and underwater housings drop GPS entirely.\n\n' +
                    'The location is matched to the nearest Wikipedia article, handy for a sanity check ("does this really look like Patagonia?") and for suggesting categories. "(X km away)" appears when the nearest article\'s centre is far enough to warrant caution, since big places like national parks can span tens of kilometres.\n\n' +
                    'The country comes from Wikidata\'s "country" (P17) property.'
                ) );
        }
        pushSection( 'When & Where', whenLines );

        // ─── BLOCK 4a: AUTHOR (from the description) + their FP count ─────────
        var author = extractAuthor( wt, imageinfo );
        if ( author && ( author.user || author.creator ) ) {
            var fpAttr = author.user
                ? ' data-fpc-fp-user="' + escapeAttr( author.user ) + '"'
                : ' data-fpc-fp-creator="' + escapeAttr( author.name ) + '"';
            // On own work the uploader is the same Commons user as the creator,
            // pass it so the leaderboard rank resolves even when the credit is a
            // display-name {{Creator:…}} (e.g. Diego Delso → uploaded by Poco a poco).
            if ( imageinfo.__firstUploadUser && /\{\{\s*own\b/i.test( wt ) ) {
                fpAttr += ' data-fpc-fp-uploader="' + escapeAttr( imageinfo.__firstUploadUser ) + '"';
            }
            var authLine = escapeAttr( author.name ) +
                ' <span class="fpc-author-fp"' + fpAttr + '>…</span>' +
                helpIcon(
                    'The author is read from the file description (the Information / Photograph / Artwork field, a [[User:…]] or {{Creator:…}} credit, or an own-work credit pointing to the uploader), not from who uploaded or nominated the file, which can be different people.\n\n' +
                    'The number in parentheses is this author\'s featured-picture total, with their rank (#N) when they appear on the daily "Featured pictures by creator" leaderboard (maintained by Pi bot across all the inconsistently-named per-author categories). Authors not on that opt-in list fall back to a Commons search count, shown without a rank. Click the number to open the leaderboard or the matching files. Plain-text names with no Commons user or Creator get no count, since a name-only match would be unreliable.'
                );
            pushSection( 'Author', [ authLine ] );
        }

        // ─── BLOCK 4b: EDUCATIONAL VALUE (from GlobalUsage) ──────────────────
        var gu = imageinfo.__globalUsage;
        var tier = educationalTier( gu );
        if ( tier ) {
            var n = gu ? gu.articleCount : 0;
            var wikiCount = gu ? gu.wikis.length : 0;
            var fileTitleForLink = ( imageinfo.__title || '' ).replace( /^File:/, '' );
            var usageUrl = fileTitleForLink
                ? 'https://commons.wikimedia.org/wiki/Special:GlobalUsage/' + encodeURIComponent( fileTitleForLink )
                : null;
            var fullStars = '★'.repeat( tier.stars );
            var emptyStars = '☆'.repeat( 5 - tier.stars );
            var countTxt = ( gu && gu.truncated ? '50+' : n ) + ' page' + ( n === 1 ? '' : 's' ) +
                ( wikiCount > 1 ? ' · ' + wikiCount + ' wikis' : '' );
            var label = '<b class="fpc-edu-tier fpc-edu-tier-' + tier.key + '">' + tier.label + '</b>';
            var stars = '<span class="fpc-edu-stars fpc-edu-tier-' + tier.key + '">' +
                fullStars + '<span class="fpc-edu-stars-empty">' + emptyStars + '</span></span>';
            // Hover tooltip on the count. List the specific articles/pages
            // grouped by wiki. Truncated to keep the native tip readable.
            var usageList = formatUsageTooltip( gu );
            var hoverTitle = ( usageList
                ? 'Used in:\n' + usageList + '\n\nClick to open the full GlobalUsage report.'
                : 'No usages recorded yet. Click to open the GlobalUsage report.' );
            var countHtml = usageUrl
                ? '<a href="' + usageUrl + '" target="_blank" rel="noopener" title="' + escapeAttr( hoverTitle ) + '">' + countTxt + '</a>'
                : '<span title="' + escapeAttr( hoverTitle ) + '">' + countTxt + '</span>';
            var line = label + ' ' + stars + ' <small>· ' + countHtml + '</small>';
            var topWikiTxt = '';
            if ( gu && gu.topWikis && gu.topWikis.length ) {
                topWikiTxt = gu.topWikis.slice( 0, 4 ).map( function ( w ) {
                    return w.wiki + ' (' + w.count + ')';
                } ).join( ', ' );
            }
            line += helpIcon(
                tier.hint + '\n\n' +
                'Tiers by number of pages used: Exceptional ≥50, Outstanding ≥25, High ≥10, Medium ≥3, Low 1–2, Unused 0.\n\n' +
                'On Commons, part of an image\'s value is how widely projects actually use it, a stunning photo in zero articles is harder to justify than a solid one in fifty.\n\n' +
                ( topWikiTxt ? 'Most-used on: ' + topWikiTxt + '.\n\n' : '' ) +
                'Counts come from the GlobalUsage extension (article-space uses across all Wikimedia projects), capped at 50, so "50+" means at least fifty. Hover the count to see the actual pages.'
            );
            pushSection( 'Educational value', [ line ] );
        }

        // ─── BLOCK 4c: OTHER ASSESSMENTS (FP / QI / VI badges) ───────────────
        // Render the OFFICIAL Commons logos for each assessment track the file
        // holds. FP detection is intentionally broad, Commons FP OR FP on any
        // Wikipedia project (caught via the "Featured pictures..." category).
        if ( imageinfo.__isFP || imageinfo.__isQI || imageinfo.__isVI ) {
            var iconBadges = [];
            function officialBadge( filename, alt, hoverTitle, linkHref ) {
                // 16px display, 32px thumb for retina sharpness.
                var src = 'https://commons.wikimedia.org/wiki/Special:FilePath/' +
                    encodeURIComponent( filename ) + '?width=32';
                return '<a href="' + linkHref + '" target="_blank" rel="noopener" ' +
                    'title="' + escapeAttr( hoverTitle ) + '" ' +
                    'style="text-decoration:none;display:inline-block;vertical-align:middle;margin-right:4px;">' +
                    '<img src="' + src + '" alt="' + escapeAttr( alt ) +
                    '" style="width:16px;height:16px;vertical-align:middle;"></a>';
            }
            if ( imageinfo.__isFP ) {
                iconBadges.push( officialBadge(
                    'Cscr-featured.svg', 'FP',
                    'Featured Picture (Commons or any Wikipedia)',
                    'https://commons.wikimedia.org/wiki/Commons:Featured_pictures'
                ) );
            }
            if ( imageinfo.__isQI ) {
                iconBadges.push( officialBadge(
                    'Quality images logo.svg', 'QI',
                    'Quality Image, passed Commons QI review',
                    'https://commons.wikimedia.org/wiki/Commons:Quality_images'
                ) );
            }
            if ( imageinfo.__isVI ) {
                iconBadges.push( officialBadge(
                    'Valued image seal.svg', 'VI',
                    'Valued Image, best illustration of its subject on Commons',
                    'https://commons.wikimedia.org/wiki/Commons:Valued_image_candidates'
                ) );
            }
            pushSection( 'Other assessments', [ iconBadges.join( '' ) + helpIcon(
                'Featured Picture (FP): the top award, counted here whether it is a Commons FP or an FP on any Wikipedia.\n\n' +
                'Quality Image (QI): a smaller technical-quality award. A file with QI has already cleared the basic technical bar FPC looks for.\n\n' +
                'Valued Image (VI): "the best on Commons for this subject", the strongest sign of usefulness, separate from artistic merit.\n\n' +
                'The three are independent, so a file can hold any combination of them.'
            ) ] );
        }

        // ─── BLOCK 5: PROVENANCE & EXTRAS ────────────────────────────────────
        var provLines = [];
        if ( captureDate && uploadDate ) {
            var days = daysBetween( captureDate, uploadDate );
            if ( days !== null && days >= 0 ) {
                var ageTxt, showDaysSuffix = true;
                if ( days < 7 ) { ageTxt = days + ' day' + ( days === 1 ? '' : 's' ); showDaysSuffix = false; }
                else if ( days < 60 ) ageTxt = Math.round( days / 7 ) + ' weeks';
                else if ( days < 730 ) ageTxt = Math.round( days / 30 ) + ' months';
                else ageTxt = ( days / 365 ).toFixed( 1 ) + ' years';
                provLines.push( 'Sat <b>' + ageTxt + '</b> before upload' +
                    ( showDaysSuffix ? ' <small>(' + days + ' days)</small>' : '' ) +
                    helpIcon(
                        'How long the photo sat between capture and upload, which hints at the nominator: under 48 h means a fresh shot the photographer is excited about, so processing is still fluid and feedback may be welcome; weeks usually means a considered upload.\n\n' +
                        'Years usually means an archival upload, scanned slides, photos saved until "ready", or simply a forgotten backlog. Reviewers don\'t hold the gap against the photo, but a multi-year gap paired with very recent heavy EXIF edits can raise the question of how much was changed before upload.\n\n' +
                        'Measured from the EXIF capture date to the file\'s first upload on Commons (the oldest version, not a later re-upload).'
                    ) );
            }
        }
        if ( imageinfo.__duplicateFiles && imageinfo.__duplicateFiles.length ) {
            var dupCount = imageinfo.__duplicateFiles.length;
            provLines.push( '<b>' + dupCount + '</b> exact duplicate' + ( dupCount > 1 ? 's' : '' ) +
                ' on Commons <small>(<a href="https://commons.wikimedia.org/wiki/File:' +
                encodeURIComponent( imageinfo.__duplicateFiles[ 0 ] ) +
                '" target="_blank">first</a>)</small>' +
                helpIcon(
                    'Byte-for-byte identical files (same SHA1) under different names. Usually harmless, the photographer re-uploaded under a better name and the old one was never deleted. Occasionally it\'s someone re-uploading another author\'s FP to claim it.\n\n' +
                    'For FPC, reviewers usually keep the copy with the better description, categories and licence history. A duplicate isn\'t a reason to oppose on its own, but it can prompt "nominate the other one" or "merge the histories first".\n\n' +
                    'This only catches exact copies, a resized or re-exported version won\'t match.'
                ) );
        }
        var swDisplay = metaStr( meta.Software );
        var csLabel = '';
        if ( meta.ColorSpace ) {
            var cs = parseInt( meta.ColorSpace, 10 );
            if ( cs === 1 ) csLabel = 'sRGB';
            else if ( cs === 2 ) csLabel = 'Adobe RGB';
            else if ( cs === 65535 ) csLabel = 'Uncalibrated';
            else csLabel = 'EXIF ' + cs;
        }
        var provSmall = [];
        if ( csLabel ) provSmall.push( '<b>Color:</b> ' + escapeAttr( csLabel ) );
        if ( swDisplay ) provSmall.push( '<b>Software:</b> ' + escapeAttr( formatSoftware( swDisplay.slice( 0, 80 ) ) ) );
        if ( provSmall.length ) provLines.push( '<small>' + provSmall.join( ' · ' ) + '</small>' +
            helpIcon(
                'sRGB is the web standard that browsers and uncalibrated screens assume. Adobe RGB holds more vivid greens and cyans but only looks right on a colour-managed setup, elsewhere it renders dull, because the wider values get read as sRGB.\n\n' +
                'For Commons pictures meant for web viewing, sRGB is the safe choice; Adobe RGB or ProPhoto sometimes survive Commons\' processing but show unreliably across viewers.\n\n' +
                'The Software field is not a colour space. It only shows the editor/exporter workflow, Photoshop, Lightroom, Capture One and DxO are common. "Generative", "AI" or "Firefly" are worth a closer look given FPC\'s evolving stance on AI-assisted images.'
            ) );
        pushSection( 'Provenance', provLines );

        return sections.length
            ? sections.map( function ( s ) { return '<div class="fpc-exif-sec" data-sec="' + s.key + '">' + s.html + '</div>'; } ).join( '' )
            : null;
    }

    // === "Irresistible to know" helpers ====================================

    // Moon phase at a given UTC date. Returns name, illumination 0-1, icon.
    // Reference new moon: 2000-01-06 18:14 UTC = JD 2451550.26.

    function moonPhaseAt( date ) {
        if ( !date ) return null;
        var jd = date.getTime() / 86400000 + 2440587.5;
        var SYNODIC = 29.530588853;
        var age = ( ( ( jd - 2451550.26 ) % SYNODIC ) + SYNODIC ) % SYNODIC;
        var fraction = age / SYNODIC;
        var illum = ( 1 - Math.cos( 2 * Math.PI * fraction ) ) / 2;
        var name, icon;
        if ( fraction < 0.03 || fraction > 0.97 ) { name = 'new moon'; icon = '🌑'; }
        else if ( fraction < 0.22 ) { name = 'waxing crescent'; icon = '🌒'; }
        else if ( fraction < 0.28 ) { name = 'first quarter'; icon = '🌓'; }
        else if ( fraction < 0.47 ) { name = 'waxing gibbous'; icon = '🌔'; }
        else if ( fraction < 0.53 ) { name = 'full moon'; icon = '🌕'; }
        else if ( fraction < 0.72 ) { name = 'waning gibbous'; icon = '🌖'; }
        else if ( fraction < 0.78 ) { name = 'last quarter'; icon = '🌗'; }
        else { name = 'waning crescent'; icon = '🌘'; }
        return { name: name, illumination: illum, ageDays: age, icon: icon };
    }

    // Print sizes at common DPI values from image pixel dimensions.

    function daysBetween( a, b ) {
        if ( !a || !b ) return null;
        return Math.round( ( b.getTime() - a.getTime() ) / 86400000 );
    }

    // Parse EXIF DateTimeOriginal "YYYY:MM:DD HH:MM:SS" to Date (UTC-naive,
    // treated as local at the photographed location).

    function parseExifDate( v ) {
        if ( !v ) return null;
        var s = metaStr( v );
        var m = s.match( /^(\d{4}):(\d{2}):(\d{2})(?:\s+(\d{2}):(\d{2}):(\d{2}))?/ );
        if ( !m ) return null;
        return new Date( Date.UTC(
            parseInt( m[ 1 ], 10 ), parseInt( m[ 2 ], 10 ) - 1, parseInt( m[ 3 ], 10 ),
            m[ 4 ] ? parseInt( m[ 4 ], 10 ) : 0,
            m[ 5 ] ? parseInt( m[ 5 ], 10 ) : 0,
            m[ 6 ] ? parseInt( m[ 6 ], 10 ) : 0
        ) );
    }

    // Stolencameras.eu lookup link for a serial number.

    function exifSeconds( v ) {
        var s = String( v );
        if ( s.indexOf( '/' ) >= 0 ) {
            var p = s.split( '/' );
            var n = parseFloat( p[ 0 ] ), d = parseFloat( p[ 1 ] );
            if ( d ) return n / d;
        }
        return parseFloat( s ) || null;
    }

    // Interpretation helpers, concise, neutral wording.

    function jpegQualityLabel( kbMp, sharpness, noiseFloor ) {
        // Disambiguate heavy compression vs aggressive denoising by combining
        // KB/MP with two canvas measurements:
        //   • sharpness (Laplacian variance), how well edges are preserved.
        //     Compression damages edges; denoise keeps them.
        //   • noiseFloor (10th-percentile block std-dev), sensor noise that
        //     survives in uniform regions. Denoise drives this near 0;
        //     compression in flat regions ALSO drives it down, BUT compression
        //     simultaneously kills sharpness, so the two metrics together
        //     separate the cases cleanly.
        //
        //                    sharp + low noise → denoised (clean output)
        //                    sharp + high noise → no denoise, no comp.; unusual at low KB/MP
        //                    soft  + low noise → over-compressed / over-smoothed
        //                    soft  + high noise → compression artifacts on a noisy source
        if ( kbMp < 120 ) {
            if ( sharpness != null && noiseFloor != null ) {
                if ( noiseFloor < 1.5 && sharpness >= 700 )  return 'low size, clean & sharp, denoised';
                if ( noiseFloor < 1.5 && sharpness < 250 )   return 'low size, smoothed flat, heavy comp. or aggressive smoothing';
                if ( noiseFloor >= 3 )                        return 'low size, noise preserved, likely heavy comp.';
                if ( sharpness >= 700 )                       return 'low size, sharp, denoise or quality export';
                return 'low size, comp. or moderate denoise';
            }
            if ( sharpness != null ) {
                if ( sharpness >= 800 ) return 'low size, sharp, likely denoised';
                if ( sharpness >= 250 ) return 'low size, decent detail, denoise or moderate comp.';
                return 'low size, soft, likely heavy comp.';
            }
            return 'low size (comp. or denoise)';
        }
        if ( kbMp < 200 ) {
            if ( sharpness != null && noiseFloor != null && sharpness >= 500 && noiseFloor < 2 ) {
                return 'moderate size, sharp & clean, likely denoised';
            }
            if ( sharpness != null && sharpness >= 600 ) return 'moderate size, sharp (likely denoised)';
            return 'moderate compression';
        }
        if ( kbMp < 350 ) return 'high quality';
        if ( kbMp < 600 ) return 'very high quality';
        return 'archive quality';
    }
    // Map a time-of-day label to an icon prefix.


    // Solar-elevation-based time-of-day label. Needs GPS latitude + capture date
    // because sunrise/sunset varies with latitude and time of year (golden hour
    // at 8am works in Madrid in March, but in Tromsø in June the sun is already
    // high at 8am, and in December it isn't even up yet).
    //
    // When GPS missing: degrade gracefully to plain "morning/afternoon/evening"
    // based on the local clock alone, DO NOT claim golden hour, which would be
    // geographically wrong.

    function timeOfDayLabel( h, mi, gps, dateYmd ) {
        var hour = h + ( mi || 0 ) / 60;
        if ( !gps || typeof gps.lat !== 'number' || !dateYmd ) {
            // Generic clock-based label only; no lighting claims.
            if ( hour < 5 || hour >= 22 ) return 'night (clock time, no GPS)';
            if ( hour < 11 ) return 'morning (clock time, no GPS)';
            if ( hour < 14 ) return 'midday (clock time, no GPS)';
            if ( hour < 18 ) return 'afternoon (clock time, no GPS)';
            return 'evening (clock time, no GPS)';
        }
        // Day-of-year from yyyy-mm-dd
        var parts = dateYmd.split( '-' );
        if ( parts.length !== 3 ) return null;
        var dt = new Date( Date.UTC( parseInt( parts[ 0 ], 10 ), parseInt( parts[ 1 ], 10 ) - 1, parseInt( parts[ 2 ], 10 ) ) );
        var jan1 = new Date( Date.UTC( dt.getUTCFullYear(), 0, 1 ) );
        var dayOfYear = Math.round( ( dt - jan1 ) / 86400000 ) + 1;
        // Approximate solar declination (degrees)
        var decl = 23.44 * Math.sin( 2 * Math.PI * ( dayOfYear - 80 ) / 365.25 );
        // Hour angle from local solar noon (treat EXIF local time ≈ local solar
        // time; error ≤ ~1h from equation-of-time + DST + lon-vs-tz offset,
        // tolerable for a rough lighting label)
        var H = 15 * ( hour - 12 );
        var phi = gps.lat * Math.PI / 180;
        var dRad = decl * Math.PI / 180;
        var HRad = H * Math.PI / 180;
        var elevRad = Math.asin( Math.sin( phi ) * Math.sin( dRad ) + Math.cos( phi ) * Math.cos( dRad ) * Math.cos( HRad ) );
        var elev = elevRad * 180 / Math.PI;
        var sunTxt = ' (sun ' + ( elev >= 0 ? '+' : '' ) + elev.toFixed( 0 ) + '°)';
        if ( elev < -6 ) return 'night' + sunTxt;
        if ( elev < -3 ) return 'blue hour' + sunTxt;
        if ( elev < 0 ) return 'civil twilight' + sunTxt;
        if ( elev < 6 ) return 'golden hour' + sunTxt;
        if ( elev < 30 ) return 'low/diffuse light' + sunTxt;
        if ( elev < 50 ) return 'mid daylight' + sunTxt;
        return 'high sun' + sunTxt;
    }


    function exifNumber( v, decimals ) {
        if ( v === undefined || v === null ) return '?';
        var s = String( v );
        if ( s.indexOf( '/' ) >= 0 ) {
            var p = s.split( '/' );
            var n = parseFloat( p[ 0 ] ), d = parseFloat( p[ 1 ] );
            if ( d ) return ( n / d ).toFixed( decimals );
        }
        var f = parseFloat( s );
        return isNaN( f ) ? s : f.toFixed( decimals );
    }


    function exifShutter( v ) {
        var s = String( v );
        if ( s.indexOf( '/' ) >= 0 ) {
            var p = s.split( '/' );
            var n = parseFloat( p[ 0 ] ), d = parseFloat( p[ 1 ] );
            if ( d && n ) {
                if ( n < d ) return '1/' + Math.round( d / n ) + 's';
                return ( n / d ).toFixed( 1 ) + 's';
            }
        }
        return s + 's';
    }


    function showReadinessPanel( entry ) {
        var existing = document.querySelector( '.fpc-archiver-check-panel' );
        if ( existing ) closeReadinessPanel( existing );
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-archiver-check-panel';
        // Inner wrapper carries the visible styling (border/background/padding); the
        // outer element is the animation host whose max-height we ease 0 → full.
        var inner = document.createElement( 'div' );
        inner.className = 'fpc-archiver-check-inner';
        panel.appendChild( inner );

        var reduce = window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches;

        // Opening the panel widens the shrink-to-fit section, so the nomination
        // image (max-width:100%) grows to fill it. Naively that growth is an instant
        // layout snap, the "jump". We choreograph it in two beats instead:
        //   1. ease the IMAGE from its old width up to its new width, then
        //   2. once it settles, gently slide+fade the info box open.
        // Lock the image at its current width first so inserting the panel can't
        // move it before we are ready to animate.
        var nomImg = ( !reduce ) ? findNomImage( entry.head ) : null;
        var w0 = nomImg ? Math.round( nomImg.getBoundingClientRect().width ) : 0;
        if ( nomImg && w0 > 0 ) {
            nomImg.style.width = w0 + 'px';
            nomImg.style.maxWidth = 'none';
            nomImg.style.height = 'auto';
        }

        entry.head.parentNode.insertBefore( panel, entry.head.nextSibling );
        renderCheckPanel( inner, entry.fileTitle, entry.readiness.checks, entry.readiness.imageinfo );
        // renderCheckPanel bound "Close" to inner.remove(); rebind it (via a fresh
        // clone to drop the old listener) so closing eases the whole panel shut.
        var oldBtn = inner.querySelector( '.fpc-archiver-cancel' );
        if ( oldBtn ) {
            var newBtn = oldBtn.cloneNode( true );
            oldBtn.parentNode.replaceChild( newBtn, oldBtn );
            newBtn.addEventListener( 'click', function () { closeReadinessPanel( panel ); } );
        }

        if ( reduce ) return; // no inline animation styles, appears instantly

        // Beat 2 prep: capture the panel's natural height, then force it collapsed.
        // The explicit reflow (reading offsetHeight) commits the 0px start state so
        // the later transition actually fires instead of being coalesced away.
        var fullH = panel.scrollHeight;
        panel.style.overflow = 'hidden';
        panel.style.opacity = '0';
        panel.style.transition = 'none';
        panel.style.maxHeight = '0px';
        panel.offsetHeight; // eslint-disable-line no-unused-expressions, force reflow

        var revealPanel = function () {
            panel.style.transition = 'max-height .35s ease, opacity .3s ease';
            panel.style.maxHeight = fullH + 'px';
            panel.style.opacity = '1';
            var pdone = function ( e ) {
                if ( e && e.propertyName && e.propertyName !== 'max-height' ) return;
                panel.removeEventListener( 'transitionend', pdone );
                panel.style.maxHeight = 'none';
                panel.style.overflow = '';
                panel.style.transition = '';
            };
            panel.addEventListener( 'transitionend', pdone );
            setTimeout( function () { pdone( null ); }, 700 );
        };

        var clearImg = function () {
            nomImg.style.transition = '';
            nomImg.style.width = '';
            nomImg.style.maxWidth = '';
            nomImg.style.height = '';
        };

        if ( nomImg && w0 > 0 ) {
            // Measure the natural width now the panel exists (container widened),
            // then re-lock at the old width and force a reflow so the width
            // transition has a committed start value.
            nomImg.style.width = '';
            var w1 = Math.round( nomImg.getBoundingClientRect().width );
            nomImg.style.width = w0 + 'px';
            nomImg.style.transition = 'none';
            nomImg.offsetWidth; // eslint-disable-line no-unused-expressions, force reflow
            if ( w1 > w0 + 2 ) {
                // Beat 1: ease the image up; reveal the panel once it settles.
                var settled = false;
                var onSettle = function ( e ) {
                    if ( e && e.propertyName && e.propertyName !== 'width' ) return;
                    if ( settled ) return;
                    settled = true;
                    nomImg.removeEventListener( 'transitionend', onSettle );
                    clearImg();
                    revealPanel();
                };
                nomImg.addEventListener( 'transitionend', onSettle );
                setTimeout( function () { onSettle( null ); }, 500 );
                nomImg.style.transition = 'width .35s ease';
                nomImg.style.width = w1 + 'px';
            } else {
                clearImg(); // no real growth, go straight to the box
                revealPanel();
            }
        } else {
            revealPanel();
        }
    }

    function closeReadinessPanel( panel ) {
        if ( !panel || panel._closing ) return;
        panel._closing = true;
        var fin = function () { if ( panel._done ) return; panel._done = true; panel.remove(); };
        var reduce = window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches;
        if ( reduce ) { fin(); return; }
        var h = Math.round( panel.getBoundingClientRect().height );
        panel.style.overflow = 'hidden';
        panel.style.transition = 'none';
        panel.style.maxHeight = h + 'px';
        panel.offsetHeight; // eslint-disable-line no-unused-expressions, force reflow
        panel.style.transition = 'max-height .25s ease, opacity .25s ease';
        panel.style.maxHeight = '0px';
        panel.style.opacity = '0';
        panel.addEventListener( 'transitionend', function ( e ) {
            if ( e.propertyName === 'max-height' ) fin();
        } );
        setTimeout( fin, 400 );
    }

    // ─── Loupe: auto-activating floating zoom window ─────────────────────────
    // Single global panel. While the cursor is over any nom image, it appears
    // beside the cursor showing the area at adjustable zoom (default 1× native).
    // Scroll-wheel or in-panel ± buttons control zoom. Esc fully disables.
    var LOUPE_SIZE = 320;
    var LOUPE_ZOOM_DEFAULT = 1;   // 100% native
    var LOUPE_ZOOM_MIN = 1;       // never below native
    var LOUPE_ZOOM_MAX = 16;
    var LOUPE_ZOOM_STEP = 1.25;
    var loupeZoom = LOUPE_ZOOM_DEFAULT;
    var loupePanel = null;
    var loupeImg = null;        // image currently being magnified
    var loupeNatW = 0, loupeNatH = 0;
    var loupeImgUrl = null;
    var loupeDisabled = false;  // user toggled off via Esc
    var loupeLastEvent = null;
    var loupeUrlCache = {};


    function setupLoupe() {
        document.addEventListener( 'mousemove', onLoupeMouseMove );
        document.addEventListener( 'wheel', onLoupeWheel, { passive: false } );
        document.addEventListener( 'keydown', function ( e ) {
            if ( e.key === 'Escape' ) toggleLoupeDisabled();
        } );
    }


    function toggleLoupeDisabled() {
        loupeDisabled = !loupeDisabled;
        if ( loupeDisabled && loupePanel ) loupePanel.style.display = 'none';
        mw.notify( 'Loupe ' + ( loupeDisabled ? 'disabled (press Esc to re-enable)' : 'enabled' ), { autoHide: true } );
    }


    function ensureLoupePanel() {
        if ( loupePanel ) return loupePanel;
        loupePanel = document.createElement( 'div' );
        loupePanel.className = 'fpc-archiver-loupe-panel';
        loupePanel.style.width = LOUPE_SIZE + 'px';
        loupePanel.style.height = LOUPE_SIZE + 'px';
        loupePanel.style.display = 'none';
        loupePanel.innerHTML =
            '<svg class="fpc-archiver-loupe-ring" viewBox="0 0 320 320">' +
                '<circle class="fpc-archiver-loupe-ring-bg" cx="160" cy="160" r="145" fill="none" stroke="rgba(255,255,255,0.25)" stroke-width="6"></circle>' +
                '<circle class="fpc-archiver-loupe-ring-fg" cx="160" cy="160" r="145" fill="none" stroke="#10b981" stroke-width="6" stroke-linecap="round" transform="rotate(-90 160 160)"></circle>' +
            '</svg>' +
            '<div class="fpc-archiver-loupe-status">100%</div>';
        document.body.appendChild( loupePanel );
        return loupePanel;
    }


    function onLoupeMouseMove( e ) {
        if ( loupeDisabled || !prefs.showLoupe ) return;
        if ( loupePanel && loupePanel.contains( e.target ) ) return;
        loupeLastEvent = { clientX: e.clientX, clientY: e.clientY };
        // Match the rendered image inside:
        //   - regular nominations (.wpImageAnnotatorFile, .mw-file-element)
        //   - set nominations (gallery images)
        var img = e.target.closest && e.target.closest(
            '.wpImageAnnotatorFile img, .mw-file-element img, .gallerybox img, .gallerybox .thumb a img, li.gallerybox img'
        );
        if ( !img ) {
            if ( loupePanel ) loupePanel.style.display = 'none';
            return;
        }
        ensureLoupePanel();
        if ( img !== loupeImg ) {
            loupeImg = img;
            swapLoupeImage( img );
        }
        // Always position panel next to cursor (even while loading) so it
        // doesn't jump when the image finishes loading.
        positionLoupePanelToCursor( e );
        if ( loupeNatW ) updateLoupePosition( e );
    }


    function positionLoupePanelToCursor( e ) {
        if ( !loupePanel || !loupeImg ) return;
        var r = loupeImg.getBoundingClientRect();
        if ( e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom ) {
            return;
        }
        loupePanel.style.display = 'block';
        var ps = LOUPE_SIZE;
        var px = e.clientX + 24 + window.scrollX;
        var py = e.clientY + 24 + window.scrollY;
        if ( e.clientX + 24 + ps > window.innerWidth ) px = e.clientX - ps - 24 + window.scrollX;
        if ( e.clientY + 24 + ps > window.innerHeight ) py = e.clientY - ps - 24 + window.scrollY;
        loupePanel.style.left = px + 'px';
        loupePanel.style.top = py + 'px';
    }


    function onLoupeWheel( e ) {
        if ( loupeDisabled || !loupePanel || loupePanel.style.display === 'none' ) return;
        if ( !loupeImg ) return;
        // Wheel must be over the source image or the loupe panel.
        var overImg = loupeImg.contains( e.target ) || loupePanel.contains( e.target );
        if ( !overImg ) return;
        e.preventDefault();
        var factor = e.deltaY > 0 ? 1 / LOUPE_ZOOM_STEP : LOUPE_ZOOM_STEP;
        loupeZoom = Math.max( LOUPE_ZOOM_MIN, Math.min( LOUPE_ZOOM_MAX, loupeZoom * factor ) );
        applyLoupeZoom();
    }


    function swapLoupeImage( img ) {
        var fileLink = img.closest( 'a' );
        var url = fileLink && fileLink.href ? deriveFullResUrl( fileLink.href ) : img.src;
        if ( url === loupeImgUrl ) return;
        loupeImgUrl = url;
        var info = loupePanel.querySelector( '.fpc-archiver-loupe-status' );
        info.textContent = '';
        loupeNatW = 0;
        loupeNatH = 0;
        loupePanel.classList.add( 'fpc-archiver-loupe-loading' );
        loupePanel.style.backgroundImage = 'none';
        if ( loupeUrlCache[ url ] ) {
            // Cached metadata: load fast (browser cache should serve immediately).
            loupePanel.style.backgroundImage = 'url(' + url + ')';
            loupeNatW = loupeUrlCache[ url ].w;
            loupeNatH = loupeUrlCache[ url ].h;
            loupePanel.classList.remove( 'fpc-archiver-loupe-loading' );
            applyLoupeZoom();
            if ( loupeLastEvent ) updateLoupePosition( loupeLastEvent );
            return;
        }
        // Always start with an indeterminate spinner so the user sees activity
        // immediately, even before the server reports Content-Length.
        setLoupeProgress( null );
        var fallbackImageProbe = function () {
            var probe = new Image();
            probe.onload = function () {
                loupeUrlCache[ url ] = { w: probe.naturalWidth, h: probe.naturalHeight };
                if ( loupeImgUrl !== url ) return;
                loupeNatW = probe.naturalWidth;
                loupeNatH = probe.naturalHeight;
                loupePanel.style.backgroundImage = 'url(' + url + ')';
                loupePanel.classList.remove( 'fpc-archiver-loupe-loading' );
                applyLoupeZoom();
                if ( loupeLastEvent ) updateLoupePosition( loupeLastEvent );
            };
            probe.onerror = function () {
                loupePanel.classList.remove( 'fpc-archiver-loupe-loading' );
                var info = loupePanel.querySelector( '.fpc-archiver-loupe-status' );
                if ( info ) info.textContent = 'failed';
            };
            probe.src = url;
        };
        // Try progress tracking via XHR for an accurate %; fall back to a plain
        // Image probe if XHR fails (CORS, network, anything).
        var xhr = new XMLHttpRequest();
        var xhrFailed = false;
        try {
            xhr.open( 'GET', url, true );
            xhr.responseType = 'blob';
            xhr.onprogress = function ( ev ) {
                if ( loupeImgUrl !== url ) return;
                if ( ev.lengthComputable ) {
                    var pct = Math.round( ev.loaded / ev.total * 100 );
                    setLoupeProgress( pct );
                }
            };
            xhr.onload = function () {
                if ( xhr.status < 200 || xhr.status >= 300 ) {
                    if ( !xhrFailed ) { xhrFailed = true; fallbackImageProbe(); }
                    return;
                }
                if ( loupeImgUrl !== url ) return;
                var blobUrl = URL.createObjectURL( xhr.response );
                var probe = new Image();
                probe.onload = function () {
                    loupeUrlCache[ url ] = { w: probe.naturalWidth, h: probe.naturalHeight };
                    if ( loupeImgUrl !== url ) return;
                    loupeNatW = probe.naturalWidth;
                    loupeNatH = probe.naturalHeight;
                    loupePanel.style.backgroundImage = 'url(' + blobUrl + ')';
                    loupePanel.classList.remove( 'fpc-archiver-loupe-loading' );
                    setLoupeProgress( 100 );
                    applyLoupeZoom();
                    if ( loupeLastEvent ) updateLoupePosition( loupeLastEvent );
                };
                probe.src = blobUrl;
            };
            xhr.onerror = function () {
                if ( !xhrFailed ) { xhrFailed = true; fallbackImageProbe(); }
            };
            xhr.ontimeout = xhr.onerror;
            xhr.send();
        } catch ( e ) {
            fallbackImageProbe();
        }
    }


    function setLoupeProgress( pct ) {
        if ( !loupePanel ) return;
        var info = loupePanel.querySelector( '.fpc-archiver-loupe-status' );
        if ( pct === null || pct === undefined ) {
            info.textContent = 'loading…';
        } else {
            info.textContent = 'loading ' + pct + '%';
        }
        // Update the SVG ring's stroke-dashoffset for visual progress
        var ring = loupePanel.querySelector( '.fpc-archiver-loupe-ring-fg' );
        if ( ring ) {
            var c = 2 * Math.PI * 145; // circumference for r=145
            if ( pct === null || pct === undefined ) {
                ring.style.strokeDasharray = '20 ' + c;
                ring.style.strokeDashoffset = '0';
                ring.classList.add( 'fpc-archiver-loupe-ring-spin' );
            } else {
                ring.classList.remove( 'fpc-archiver-loupe-ring-spin' );
                ring.style.strokeDasharray = c + ' ' + c;
                ring.style.strokeDashoffset = ( c * ( 1 - pct / 100 ) ) + '';
            }
        }
    }


    function applyLoupeZoom() {
        if ( !loupeNatW || !loupePanel ) return;
        loupePanel.style.backgroundSize = ( loupeNatW * loupeZoom ) + 'px ' + ( loupeNatH * loupeZoom ) + 'px';
        if ( loupeLastEvent ) updateLoupePosition( loupeLastEvent );
    }


    function updateLoupePosition( e ) {
        if ( !loupeImg || !loupePanel || !loupeNatW ) return;
        var r = loupeImg.getBoundingClientRect();
        if ( e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom ) return;
        positionLoupePanelToCursor( e );
        var fx = ( e.clientX - r.left ) / r.width;
        var fy = ( e.clientY - r.top ) / r.height;
        var bx = loupeNatW * loupeZoom * fx;
        var by = loupeNatH * loupeZoom * fy;
        var ps = LOUPE_SIZE;
        loupePanel.style.backgroundPosition = -( bx - ps / 2 ) + 'px ' + -( by - ps / 2 ) + 'px';
        loupePanel.querySelector( '.fpc-archiver-loupe-status' ).textContent =
            Math.round( loupeZoom * 100 ) + '%';
    }


    function deriveFullResUrl( pageHref ) {
        var m = pageHref.match( /\/wiki\/(File:[^?#]+)/i );
        if ( !m ) return pageHref;
        return '/wiki/Special:FilePath/' + m[ 1 ].replace( /^File:/, '' );
    }


    function checkMethodology( name ) {
        if ( !name ) return '';
        if ( Object.prototype.hasOwnProperty.call( CHECK_METHODOLOGY, name ) ) return CHECK_METHODOLOGY[ name ];
        for ( var prefix in CHECK_METHODOLOGY ) {
            if ( Object.prototype.hasOwnProperty.call( CHECK_METHODOLOGY, prefix ) &&
                    name.indexOf( prefix ) === 0 ) return CHECK_METHODOLOGY[ prefix ];
        }
        return '';
    }
    var CHECK_METHODOLOGY = {
        // ─── Metadata and wikitext rules ──────────────────────────────────
        'Resolution ≥ 2 MP (or SVG)':
            'Source: file imageinfo (width × height from the MediaWiki API).\n' +
            'Pass if width × height ≥ 2,000,000 px, or mime = image/svg+xml. SVG is exempt because it has no native resolution.\n' +
            'Threshold rooted in the original (mid-2000s) FPC rule. Practical floor today is much higher, see [[Commons:Featured picture candidates/rules]].',
        'Information, Artwork, or Art Photo template':
            'Regex on the file wikitext looking for {Information}, {Artwork}, {Art Photo}, or {Photograph} template invocations (case-insensitive).\n' +
            'Pass if at least one is present. Without it the description, source and author fields can\'t be reliably extracted by tools or bots.',
        'Description field populated':
            'Parses the |description= parameter inside {Information} or {Artwork}.\n' +
            'Fails when the value is empty, single-character, or pure whitespace. Pure language-template wrappers ({en|}, {es|}) without content also count as empty.',
        'Source field populated':
            'Parses the |source= parameter. Fails when empty.\n' +
            'A separate "Useless source field" check then catches cases where the field is populated with non-verifiable strings like "internet", "google", or random file-sharing URLs.',
        'Author or photographer field':
            'Parses |author= or |photographer= from {Information} or {Artwork}. Fails when empty.\n' +
            'A bare {own} without a User: link is treated as populated (the uploader is the implicit author).',
        'Date field':
            'Parses |date= from {Information} or {Artwork}. Fails when empty.\n' +
            'Other checks ("Future capture date", "Date before photography existed", "Date predates camera") test the *value* once it\'s present.',
        'Has topical categories (excluding meta)':
            'Source: action=query&prop=categories&clshow=!hidden.\n' +
            'Filters out meta categories (Featured pictures, Quality images, Valued images, "Photographs by X", license-tracking, "Files uploaded by", etc.). Pass if ≥1 topical category remains.',
        'License is not GFDL-only':
            'Regex on wikitext for {GFDL} or {gfdl} without any of {cc-…}, {CC-…}, {PD-…}, {self}, {own}, {CC0}.\n' +
            'GFDL-only files exist on Commons (legacy uploads pre-2009) but FPC strongly discourages promoting them, re-use is impractical.',
        'Restrictive license (NC/ND)':
            'Regex matches CC-BY-NC, CC-BY-ND, CC-BY-NC-SA, CC-BY-NC-ND, by-nc-N, by-nd-N. None are Commons-compatible, the file shouldn\'t be hosted here at all, let alone become an FP.\n' +
            'If matched, either the template is wrong or this is a wrong-license upload that should go to DR.',
        'Conflicting license tags':
            'Detects co-presence of an OWN-WORK PD release ({{PD-self}} or {{CC0}}/{{cc-zero}}) AND a CC-BY/CC-BY-SA attribution license on the same work.\n' +
            'Those are mutually exclusive for a single own work: a PD/CC0 release needs no attribution; CC-BY does. Likely an uploader copy-paste, pick one before review.\n' +
            'Underlying-work PD markers ({{PD-art}}, {{PD-old}}, {{PD-US…}}, {{PD-USGov}}) alongside a CC tag are NOT flagged, that is the normal dual-license pattern for reproductions (PD covers the depicted work, CC covers the photographer).',
        'Active maintenance / deletion template':
            'Regex sweep for blocking templates in wikitext: {Speedydelete}, {Delete}, {Copyvio}, {No source}, {No license}, {No permission}, {Permission pending}, {Disputed}, {Fair-use}, {Duplicate}.\n' +
            'Any hit means the file is in a contested copyright or source state, should not be nominated until resolved.',
        'Disclosure template present':
            'Same sweep as above, but for non-blocking templates: {Watermark}, {Retouch}, {Rename}, {Convert to SVG}.\n' +
            'These are author-disclosed flags, not blockers, but reviewers should be aware of them when judging the image.',
        'File is at a deletion request':
            'Source: file categories. Looks for "Deletion requests", "Files with disputed copyright status", "Possibly unfree files", "Files at Deletion Requests".\n' +
            'These cats are auto-injected by DR templates. Even without finding the template directly, category presence confirms an active DR.',
        'Useless source field':
            'Parses |source=. Triggers when the value is one of: "internet", "google", "google images", "web", "unknown", "none", "n/a", "varios", "wiki", "wikipedia", "mine", "me", or a URL on imgur, imageshack, tinypic, photobucket, or other file-sharing hosts.\n' +
            'These slip past the simpler "Source field populated" check because they\'re non-empty but non-verifiable.',
        'Future capture date':
            'Parses EXIF DateTimeOriginal via parseExifDate(). Triggers when the parsed Date is more than 1 day in the future.\n' +
            'Usually a camera with an unset or wrong clock, or manipulated EXIF.',
        'Date before photography existed':
            'EXIF DateTimeOriginal year < 1839 (the year photography was invented by Niépce and Daguerre).\n' +
            'Almost always a corrupted or placeholder EXIF date.',
        'Unix-epoch date':
            'EXIF DateTimeOriginal = exactly 1970-01-01 00:00:00.\n' +
            'Classic sentinel value when EXIF was stripped or the camera clock was never set.',
        'Native camera resolution':
            'Pixel count from imageinfo vs camera DB nominal MP (~450 entries).\n' +
            'Pass band: 90–115 % of native. ≥1.15× without a panorama signature → fail (AI upscale, undisclosed stitch, or DB drift). <0.90 → fail (heavy crop or sub-native export).\n' +
            'Limitation: the DB might be stale or missing the exact body; flagged checks always include the model name so reviewers can override.',
        'Stitched panorama':
            'Detection signals (any 2 of 3 = high confidence; description template alone = high; otherwise low):\n' +
            '• {Panorama} or {Stitch} template in description\n' +
            '• Aspect ratio ≥ 2.5:1\n' +
            '• Image MP > 1.25× native single-frame\n' +
            '• EXIF Software contains a known stitcher (PTGui, Hugin, Autopano, ICE, Autostitch, …)\n' +
            'When high-confidence, the native-MP check is exempted (panoramas legitimately exceed sensor MP).',
        'Focus-stacked image':
            'Detects {Focus stacked image} template in wikitext, or EXIF Software matching known focus-stacking tools (Helicon Focus, Zerene Stacker, Photoshop Auto-Blend, CombineZ).\n' +
            'When detected, sharpness uniformity checks are interpreted differently, uniform front-to-back sharpness is intentional, not over-sharpening.',
        'HDR composite (multi-exposure)':
            'Detects {HDR}, {HDRI}, or {Tone mapped} template, or EXIF Software matching HDR tools (Photomatix, Aurora HDR, Nik HDR Efex, …).\n' +
            'Reconciliations: HDR + high saturation → "Over-cooked HDR"; HDR + low contrast can be intentional flat tone-mapping.',
        // ─── Async, API-driven ────────────────────────────────────────────
        'MediaInfo caption empty':
            'API: action=wbgetentities&ids=M<pageid>&props=labels.\n' +
            'Fails when every language\'s label is missing or whitespace.\n' +
            'FPs benefit from a caption: improves multilingual search, accessibility (screen readers), and reuse outside Commons.',
        'No depicts (P180) statement':
            'API: action=wbgetentities&ids=M<pageid>&props=claims.\n' +
            'Fails when claims.P180 is empty (no "depicts" statement).\n' +
            'Depicts is the structured-data parallel to categories, tells reusing tools and projects WHAT the image is OF (a Wikidata item, not a Commons category).',
        'File older than uploader account':
            'API: action=query&list=users&usprop=registration on the FIRST uploader (iilimit=max, last entry = oldest revision).\n' +
            'Compares user.registration vs EXIF DateTimeOriginal. Fails only when capture predates account by ≥2 years.\n' +
            'Two-year buffer avoids flagging delayed uploads, second accounts, prior IP edits. When combined with an {own} claim the wording escalates.',
        'Gallery line missing':
            'Detects when the nomination wikitext has no "Gallery:" line at all (detectGallery returns null).\n' +
            'FPCBot writes the gallery=… parameter into the result template at close time and uses it to add the promoted file to the right gallery page; without it, the closer has to pick manually.\n' +
            'suggestGallery() then runs a category-keyword rule table (~60 patterns covering Animals subfamilies, Plants, Fungi, Places sub-types, People, Things, Historical, Microscopy) against the file\'s topical categories. The first matching rule is offered as a suggestion. Always verify the suggested page exists and matches the actual subject.',
        'Gallery target does not exist':
            'detectGallery() extracts the path from the *Gallery:* line in the nom subpage wikitext (handles {{COM:FP/X}}, [[Commons:Featured pictures/X]], underscore-and-space variants, and section anchors).\n' +
            'Then prop=info on Commons:Featured_pictures/<path>. Fails when MediaWiki returns missing=true.\n' +
            'When this fails, suggestGallery() also runs a category-keyword rule table against the file\'s topical categories and appends the first matching gallery to the message as a suggested fix.\n' +
            'FPCBot can\'t promote to a redlinked gallery, so this must be fixed before close.',
        'Red-linked categories':
            'API: action=query&prop=info on every topical category found on the file (excluding meta cats).\n' +
            'Fails when any returns missing=true.\n' +
            'A redlinked category gives the file zero discoverability. Causes: typo, stale rename, wrong namespace, or the category genuinely needs to be created.',
        // ─── EXIF-derived quality flags ────────────────────────────────────
        'Very high ISO':
            'EXIF ISOSpeedRatings ≥ 12800.\n' +
            'Downgraded to info-only when Laplacian variance proves the image still measures clean and contrasty (modern bodies handle 12800 well; older ones don\'t).',
        'High ISO':
            'EXIF ISO 6400, info-only. Modern full-frame bodies tolerate this with minor noise; APS-C and M4/3 start visibly degrading. Reviewers should look at noise and grain at 100 %.',
        'Possible motion blur':
            'Compares EXIF ShutterSpeedValue against focal length using the reciprocal rule (1 ÷ focal_eq seconds).\n' +
            'Downgraded if measured sharpness (Laplacian variance) is high, implies tripod, IS, or flash.',
        'AI enhancement / upscaling software':
            'EXIF Software or ProcessingSoftware contains one of: Firefly, Midjourney, DALL-E, Stable Diffusion, Generative Fill, Generative Expand, Sky Replacement, Nightshade.\n' +
            'Reinforced when canvas analysis shows unusually smooth tonal distribution (AI-smoothing signature).',
        'HDR tone-mapping software':
            'EXIF Software matches one of: Photomatix, Aurora HDR, Nik HDR Efex, EasyHDR, Luminance HDR. Reconciled with saturation: high saturation → "Over-cooked HDR"; moderate → "HDR processed (restrained)".',
        'Heavy JPEG compression':
            'KB-per-megapixel heuristic: file_size_kb ÷ megapixels.\n' +
            'Threshold: <120 KB·MP⁻¹ → Heavy; 120–200 → Moderate. Calibrated against Lightroom Classic exports at quality ~85 sRGB (which typically land 250–450 KB·MP⁻¹).',
        'Diffraction-limited aperture':
            'Sensor-aware threshold on EXIF FNumber: f/22+ on full frame, f/16+ on APS-C, f/11+ on M4/3, f/8+ on phones and 1″ compacts.\n' +
            'Below the threshold + low sharpness → reinforced; high sharpness → dismissed.',
        'Non-sRGB color space':
            'EXIF ColorSpace = 2 (Adobe RGB) or 65535 (Uncalibrated). Browsers may render reduced saturation. Not a fatal issue but worth a check.',
        'No EXIF metadata':
            'imageinfo.commonmetadata is empty, or has no DateTimeOriginal, Make, or Model.\n' +
            'Could be a scan, screenshot, social-media-stripped file, or deliberately removed. Reviewer should ask about provenance.',
        'Date predates camera':
            'EXIF DateTimeOriginal year < cameraReleaseYear(make, model). Catches manipulated EXIF that doesn\'t match the supposed device.',
        'No camera info':
            'Fires only when the file claims {own} work AND no EXIF Make or Model AND no camera mention in the description.\n' +
            'Not a blocker but raises questions about provenance for own-work claims.',
        // ─── Canvas-derived (pixel analysis on a ~500×500 thumbnail) ────────
        'Highly saturated colours':
            'Canvas analysis on a downsampled (~500×500 px) thumbnail.\n' +
            'Per pixel: S = (max(R,G,B) − min(R,G,B)) ÷ max(R,G,B), the HSV saturation. Mean across all pixels.\n' +
            'Threshold: >0.65 → flag. Limitation: golden hour, sunsets, and autumn foliage legitimately hit 0.55–0.70.',
        'Near grayscale':
            'Same HSV-saturation method. Mean < 0.05 → flag. Could be intentional B&W or a colour-cast failure; check intent in the description.',
        'Low contrast':
            'Standard deviation of luminance Y = 0.299R + 0.587G + 0.114B over the thumbnail.\n' +
            'Threshold: σ < 35 (on a 0–255 scale) → flag. Flat tone-mapped HDR or hazy long-distance shots can legitimately read low.',
        'Underexposed and flat':
            'Mean luminance < 50 AND contrast > 30 (would be "Severely underexposed" if both are extreme). Low-key compositions are intentional, reviewer should weigh.',
        'Overexposed and flat':
            'Mean luminance > 215. High-key compositions exist legitimately (snow, fog, beach), context matters.',
        'Highlight clipping':
            'Fraction of pixels with luminance > 250.\n' +
            'Threshold: ≥1.5 % AND scene mean luminance < 180 → flag (clipping inconsistent with the scene). High-key compositions naturally hit it.',
        'Shadow clipping':
            'Fraction of pixels with luminance < 5. Threshold: ≥1.5 % AND mean luminance > 80 → flag.',
        'Highlights blown':
            'Per-channel: ≥2 % of pixels with R, G, or B value ≥254 (channel blown even when luminance isn\'t).\n' +
            'Catches blown reds in flowers, blue skies pushed to 255, fluorescent neons, non-recoverable detail loss.',
        'Strong color tone':
            'Per-channel mean (R, G, B) deviation from grey-world (overall mean). Magnitude in normalised units; >0.04 → flag.\n' +
            'Reinforced by highlight cast (mean R, G, B of the brightest 5 % of pixels), true highlights should be near-neutral.',
        'Sharpness':
            'Laplacian variance: for each pixel computes lap = 4·Y − Y(↑) − Y(↓) − Y(←) − Y(→), then variance over all pixels (normalised by mean to remove brightness bias).\n' +
            'Higher = more high-frequency detail. Threshold tunes for "soft" (<100), "OK" (100–500), "rich detail" (>1500).\n' +
            'High lap variance can come from genuine detail (foliage, texture), not necessarily over-sharpening.',
        'Possible AI-generated':
            'Texture entropy + tonal-distribution smoothness on the canvas analysis. Fires when distribution is unusually smooth AND no EXIF camera info or EXIF Software indicates a generator.\n' +
            'Heuristic, false positives possible on extreme post-processing. Reinforced if EXIF Software directly names an AI tool.',
        // ─── Polemic / heuristic-heavy (all info-level by design) ──────────
        'Possible Freedom-of-Panorama issue':
            'Cross-reference of two heuristic signals:\n' +
            '  1. Country detection from |country= in wikitext, from categories ending in "in <Country>", or from a bare country mention.\n' +
            '  2. Subject detection from category keywords: buildings, architecture, churches, castles, sculptures, statues, monuments, public art, etc.\n' +
            'When both match a country whose FoP rules restrict commercial reuse of 3D works (Italy, France, Belgium, Greece, Ukraine, UAE, Saudi Arabia, Kuwait, Iran, and several smaller jurisdictions), the file is flagged for review.\n' +
            'Auto-exemptions: the check is skipped when the wikitext already declares a PD template (PD-old, PD-art, etc.), an FoP-specific template, a de-minimis disclosure, a capture date before 1955, or when the subject is clearly 2D museum content (paintings, drawings, prints). This is info-level, not a verdict. Always defer to [[Commons:Freedom of Panorama]] for the depicted work.',
        'Possible local edit (ELA heuristic)':
            'Error-Level Analysis on the JPEG thumbnail. The image is re-encoded at quality 90 and compared pixel-by-pixel against the original. 16×16-block-mean error is computed; blocks whose error is above mean + 4σ AND more than 2× the mean are candidates.\n' +
            'Candidates are then clustered with 4-connected flood fill. The trigger requires peakRatio ≥ 5× the image average AND at least one contiguous cluster of 3 or more candidate blocks. Isolated suspicious blocks are treated as statistical noise and ignored.\n' +
            'Auto-exemptions before the analysis even runs: file is not a JPEG; KB·MP⁻¹ ≥ 250 (a pristine export where re-encoding error is uniformly tiny); KB·MP⁻¹ < 80 (heavily compressed already, the ELA signal is dominated by quantisation noise); EXIF Software is a raw converter (Lightroom, Capture One, Darktable, RawTherapee, ON1, Affinity Photo, DxO, Luminar, Topaz, Skylum, SilkyPix). On those workflows ELA on the output is meaningless because every pixel was rendered fresh from raw, not edited.\n' +
            'Info-level only. Selective sharpening, masked colour grading, software-stitched panoramas, and HDR merges can produce similar signatures. Never cite ELA alone as evidence of manipulation.',
        // ─── Composite-source indicator ────────────────────────────────────
        'Camera type':
            'Pattern match on EXIF Make plus Model: DSLR, mirrorless, smartphone, drone, compact, medium format, or aerial (high GPS altitude).\n' +
            'Drives sensor-aware thresholds (diffraction, sharpness expectations, JPEG floor).'
    };



    function helpIcon( text ) {
        if ( !text ) return '';
        // Custom tooltip via data-fpc-tip rather than `title`. Browsers
        // hard-code a ~500ms delay on native title tooltips that no JS can
        // shorten; with our own DOM tip we can show on mouseenter with no
        // perceived delay.
        return ' <span class="fpc-help" data-fpc-tip="' + escapeAttr( text ) + '">ⓘ</span>';
    }

    var fpcTipEl = null;

    // Help-icon tooltip (moved with helpIcon from fpc-archiver.js). helpIcon()
    // emits <span class="fpc-help" data-fpc-tip="…">; these delegated listeners
    // show the tip for any such icon (EXIF aside, readiness check panel, …).
    function ensureTipEl() {
        if ( fpcTipEl ) return fpcTipEl;
        fpcTipEl = document.createElement( 'div' );
        fpcTipEl.className = 'fpc-archiver-tip';
        fpcTipEl.style.display = 'none';
        document.body.appendChild( fpcTipEl );
        return fpcTipEl;
    }
    function showTip( target ) {
        var text = target.getAttribute( 'data-fpc-tip' );
        if ( !text ) return;
        var tip = ensureTipEl();
        tip.textContent = text;
        tip.style.display = 'block';
        var r = target.getBoundingClientRect();
        var top = r.bottom + window.scrollY + 6;
        var left = r.left + window.scrollX;
        tip.style.left = '0px';
        tip.style.top = '0px';
        var tw = tip.offsetWidth;
        if ( left + tw > window.scrollX + document.documentElement.clientWidth - 12 ) {
            left = window.scrollX + document.documentElement.clientWidth - tw - 12;
        }
        tip.style.left = left + 'px';
        tip.style.top = top + 'px';
    }
    function hideTip() {
        if ( fpcTipEl ) fpcTipEl.style.display = 'none';
    }
    if ( typeof document !== 'undefined' && document.addEventListener ) {
        document.addEventListener( 'mouseover', function ( e ) {
            var t = e.target && e.target.closest && e.target.closest( '.fpc-help[data-fpc-tip]' );
            if ( t ) showTip( t );
        }, true );
        document.addEventListener( 'mouseout', function ( e ) {
            var t = e.target && e.target.closest && e.target.closest( '.fpc-help[data-fpc-tip]' );
            if ( t ) hideTip();
        }, true );
        document.addEventListener( 'scroll', hideTip, true );
    }



    function escapeAttr( s ) {
        return String( s || '' ).replace( /"/g, '&quot;' ).replace( /</g, '&lt;' ).replace( />/g, '&gt;' );
    }


    function suggestGallery( cats, wt ) {
        if ( !cats || !cats.length ) return null;
        // FP_GALLERY_RULES is declared in commons-nominator.js and was never
        // copied here, so the loop below threw a ReferenceError for any file
        // with categories. Both call sites sit inside runAsyncReadinessChecks,
        // uncaught, so the throw aborted it and silently killed the six checks
        // that follow, including the "Gallery line missing" one it was meant
        // to enrich. Degrade to "no suggestion" until the table is shared.
        if ( typeof FP_GALLERY_RULES === 'undefined' ) return null;
        var joined = cats.join( ' · ' );
        for ( var i = 0; i < FP_GALLERY_RULES.length; i++ ) {
            if ( FP_GALLERY_RULES[ i ].re.test( joined ) ) return FP_GALLERY_RULES[ i ].gallery;
        }
        return null;
    }


    function detectGallery( wt ) {
        // Match the nomination's gallery line. Real-world formats seen:
        //   *'''Gallery:''' [[Commons:Featured pictures/People/Work#Dancers_performing]]
        //   *'''Gallery:''' [[:Commons:Featured pictures/Historical/People#1890-1899]]   (colon prefix)
        //   *'''Gallery:''' [[Commons:Featured_pictures/Plants#Order_:_Poales]]          (underscore form)
        //   * Gallery: [[Commons:Featured pictures/Places/Cityscapes|Cityscapes]]
        //   * Suggested gallery: [[...]]
        // The template's "gallery" parameter is the path AFTER "Commons:Featured pictures/".
        // Normalise underscores to spaces in the captured gallery path so the
        // canonical wikitext form is used everywhere ("Plants/Rosales#Family :
        // Rosaceae" rather than "Plants/Rosales#Family_:_Rosaceae"). Both are
        // valid links but the space form is what readers see in the rendered
        // gallery link.
        function clean( s ) { return s.trim().replace( /_/g, ' ' ).replace( /\s+/g, ' ' ); }
        // 1. Label "Gallery" followed by [[Commons:Featured pictures/...]] link
        var m = wt.match( /\bgallery\b[^\[\n]{0,80}\[\[\s*:?\s*Commons\s*:\s*Featured[ _]pictures\s*\/([^\]|]+)/i );
        if ( m ) return clean( m[ 1 ] );
        // 2. COM:FP shortcut
        m = wt.match( /\bgallery\b[^\[\n]{0,80}\[\[\s*:?\s*COM:FP\s*\/([^\]|]+)/i );
        if ( m ) return clean( m[ 1 ] );
        // 3. Fallback: any Commons:Featured pictures/ link in the body, outside
        // bot-generated result templates and HTML comments
        var stripped = wt
            .replace( /\{\{\s*FPC-results-(?:un)?reviewed\b[\s\S]*?\}\}/gi, '' )
            .replace( /<!--[\s\S]*?-->/g, '' );
        m = stripped.match( /\[\[\s*:?\s*Commons\s*:\s*Featured[ _]pictures\s*\/([^\]|]+)/i );
        if ( m ) return clean( m[ 1 ] );
        return null;
    }


    function widgetsRow( head ) {
        var row = head.nextElementSibling;
        if ( row && row.classList && row.classList.contains( 'fpc-widgets-row' ) ) return row;
        row = document.createElement( 'div' );
        row.className = 'fpc-widgets-row';
        head.parentNode.insertBefore( row, head.nextSibling );
        return row;
    }

    // Re-parse the nom subpage and replace the rendered section in the FPC
    // main page DOM. Lets votes / close results show up without a full reload.

    function injectStyles() {
        var css = [
            '.fpc-archiver-head { font-weight:600; margin-bottom:4px; }',
            '.fpc-archiver-cancel { background:#6b7280; color:#fff; border:0; border-radius:3px; padding:4px 12px; cursor:pointer; font-weight:600; }',
            '.fpc-archiver-checktool { margin-left:auto; }',
            '.fpc-archiver-check-input { padding:2px 6px; }',
            '.fpc-archiver-check-btn { background:#0369a1; color:#fff; border:0; border-radius:3px; padding:3px 10px; cursor:pointer; font-weight:600; }',
            '.fpc-archiver-check-panel { margin:8px 0 16px; max-width:none; }',
            '.fpc-archiver-check-inner { padding:10px; border:1px solid #93c5fd; background:#eff6ff; border-radius:6px; }',
            '.fpc-archiver-check-list { margin:6px 0; list-style:none; padding:0; columns:17em; column-gap:18px; }',
            '.fpc-archiver-check-list li { padding:3px 0; border-top:1px solid #e5e7eb; break-inside:avoid; -webkit-column-break-inside:avoid; page-break-inside:avoid; }',
            '.fpc-archiver-check-list li:first-child { border-top:0; }',
            '.fpc-archiver-check-fail b { color:#b91c1c; }',
            '.fpc-check-main { display:inline-block; margin-left:6px; padding:0 6px; font-size:0.7em; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:#fff; background:#b91c1c; border-radius:8px; vertical-align:middle; }',
            '.fpc-archiver-check-pass { color:#4b5563; }',
            '.fpc-archiver-check-pass b { color:#065f46; }',
            '@keyframes fpc-pulse { 0%,100% { box-shadow:0 0 6px rgba(220,38,38,0.5); } 50% { box-shadow:0 0 10px rgba(220,38,38,0.9); } }',
            '.fpc-archiver-loupe-btn { position:absolute; z-index:9998; background:#ffffffcc; backdrop-filter:blur(2px); border:1px solid #d0d7de; border-radius:4px; padding:2px 6px; font-size:16px; cursor:pointer; box-shadow:0 2px 6px rgba(0,0,0,0.15); }',
            '.fpc-archiver-loupe-btn:hover { background:#ffffff; }',
            '.fpc-archiver-loupe-panel { position:absolute; z-index:99999; border:3px solid #fff; border-radius:50%; box-shadow:0 4px 20px rgba(0,0,0,0.4); background-repeat:no-repeat; background-color:#000; overflow:hidden; }',
            '.fpc-archiver-loupe-status { position:absolute; top:18px; left:50%; transform:translateX(-50%); background:rgba(0,0,0,0.65); color:#fff; font-size:0.8em; padding:3px 10px; border-radius:10px; pointer-events:none; white-space:nowrap; font-weight:600; }',
            '.fpc-archiver-loupe-ring { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; opacity:0; transition:opacity 0.15s; }',
            '.fpc-archiver-loupe-loading .fpc-archiver-loupe-ring { opacity:1; }',
            '@keyframes fpc-loupe-spin { 0% { transform: rotate(-90deg); } 100% { transform: rotate(270deg); } }',
            '.fpc-exif-maps { white-space:nowrap; color:inherit; text-decoration:none; border-bottom:1px dotted rgba(96,165,250,0.5); }',
            '.fpc-exif-maps:hover { color:#60a5fa; border-bottom-color:#60a5fa; }',
            '.fpc-exif-cam-link { color:inherit; text-decoration:none; border-bottom:1px dotted rgba(251,191,36,0.45); }',
            '.fpc-exif-cam-link:hover { color:#fbbf24; border-bottom-color:#fbbf24; }',
            '.fpc-exif-cam-type { margin-left:6px; padding:1px 6px; border-radius:3px; background:#374151; color:#fbbf24; font-size:0.85em; vertical-align:middle; }',
            '.fpc-exif-climate { margin-top:2px; }',
            '.fpc-archiver-tip-text { color:#6b7280; font-style:italic; }',
            '.fpc-archiver-ready { margin-left:6px; padding:1px 9px; border-radius:3px; font-size:0.85em; vertical-align:middle; font-weight:600; cursor:pointer; }',
            '.fpc-archiver-ready-ok { background:#d1fae5; color:#065f46; }',
            '.fpc-archiver-ready-sev-1 { background:#fef3c7; color:#92400e; }',
            '.fpc-archiver-ready-sev-2 { background:#fde68a; color:#7c2d12; }',
            '.fpc-archiver-ready-sev-3 { background:#fdba74; color:#9a3412; }',
            '.fpc-archiver-ready-sev-4 { background:#fb923c; color:#7c2d12; box-shadow:0 0 4px rgba(251,146,60,0.5); }',
            '.fpc-archiver-ready-sev-5 { background:#dc2626; color:#fff; box-shadow:0 0 6px rgba(220,38,38,0.7); animation:fpc-pulse 2s infinite; }',
            '.fpc-archiver-cam { margin-left:4px; padding:1px 6px; border-radius:3px; font-size:0.7em; vertical-align:middle; background:#e5e7eb; color:#374151; }',
            '.fpc-archiver-cam-phone { background:#fce7f3; color:#9f1239; }',
            '.fpc-archiver-cam-dslr { background:#dbeafe; color:#1e40af; }',
            '.fpc-archiver-cam-mirrorless { background:#e0e7ff; color:#3730a3; }',
            '.fpc-archiver-cam-drone { background:#dcfce7; color:#14532d; }',
            '.fpc-archiver-cam-mediumformat { background:#fef3c7; color:#78350f; }',
            '.fpc-archiver-cam-compact { background:#f3e8ff; color:#581c87; }',
            '.fpc-archiver-cam-aerial { background:#cffafe; color:#155e75; }',
            '.fpc-archiver-gps { display:inline-block; padding:1px 6px; border-radius:3px; font-size:0.7em; vertical-align:middle; background:#ecfeff; color:#0e7490; text-decoration:none; font-weight:600; }',
            '.fpc-archiver-gps:hover { background:#a5f3fc; text-decoration:none; }',
            '.fpc-archiver-usage { display:inline-block; padding:1px 6px; border-radius:3px; font-size:0.7em; vertical-align:middle; background:#f1f5f9; color:#475569; text-decoration:none; font-weight:600; margin-left:4px; }',
            '.fpc-archiver-usage:hover { background:#e2e8f0; text-decoration:none; }',
            '.fpc-archiver-usage-mid { background:#fef3c7; color:#92400e; }',
            '.fpc-archiver-usage-mid:hover { background:#fde68a; }',
            '.fpc-archiver-usage-high { background:#fed7aa; color:#9a3412; box-shadow:0 0 0 1px rgba(154,52,18,0.25); }',
            '.fpc-archiver-usage-high:hover { background:#fdba74; }',
            '.fpc-archiver-loupe-ring-spin { animation: fpc-loupe-spin 1s linear infinite; transform-origin:160px 160px; }',
            '.fpc-widgets-row { display:flex; flex-wrap:wrap; gap:6px; align-items:center; padding:4px 0 8px; }',
            '.fpc-past-vote { transition:filter .12s ease, opacity .12s ease; }',
            'body.fpc-hide-past-votes .fpc-past-vote { filter:blur(4px); opacity:0.5; }',
            'body.fpc-hide-past-votes .fpc-past-vote:hover { filter:none; opacity:1; }',
            '.fpc-opts-i { cursor:help; color:#9ca3af; font-weight:700; margin-left:2px; }',
            '.fpc-voter-more-wrap { position:relative; display:inline-block; }',
            '.fpc-voter-more-btn { background:#475569; }',
            '.fpc-voter-more-menu { display:none; position:absolute; left:0; top:100%; margin-top:3px; z-index:9999; min-width:200px; background:#fff; border:1px solid #cbd5e1; border-radius:6px; box-shadow:0 6px 20px rgba(0,0,0,0.18); padding:4px; max-height:60vh; overflow-y:auto; }',
            '.fpc-voter-more-wrap.open .fpc-voter-more-menu { display:block; }',
            '.fpc-voter-more-menu:popover-open { display:block; position:absolute; inset:auto; margin:0; }',
            '.fpc-voter-menu-item { display:block; width:100%; text-align:left; background:none; border:0; padding:5px 10px; font-size:0.9em; color:#1f2937; cursor:pointer; border-radius:4px; }',
            '.fpc-voter-menu-item:hover { background:#eff6ff; }',
            '.fpc-voter-menu-item.fpc-voter-tag { color:#92400e; }',
            '.fpc-voter-menu-item.fpc-voter-tag:hover { background:#fef3c7; }',
            '.fpc-voter-menu-hdr { font-size:0.72em; text-transform:uppercase; letter-spacing:0.04em; color:#94a3b8; padding:7px 10px 3px; border-top:1px solid #e2e8f0; margin-top:3px; }',
            '.fpc-voter-thank { margin-left:6px; padding:0 6px; font-size:0.76em; font-weight:600; color:#fff; background:#0d9488; border:0; border-radius:9px; cursor:pointer; vertical-align:middle; opacity:0.8; }',
            '.fpc-voter-thank:hover { opacity:1; }',
            '.fpc-voter-thank:disabled { opacity:0.5; cursor:default; }',
            '.fpc-voter-thanked { margin-left:6px; font-size:0.7em; color:#0d9488; font-style:italic; vertical-align:middle; }',
            '.fpc-voter-inline-edit { margin-left:6px; padding:0 6px; font-size:0.78em; font-weight:600; color:#fff; background:#7c3aed; border:0; border-radius:9px; cursor:pointer; vertical-align:middle; opacity:0.85; }',
            '.fpc-voter-inline-edit:hover { opacity:1; }',
            '.fpc-voter-line { width:100%; box-sizing:border-box; font-family:monospace; font-size:0.9em; }',
            '.fpc-voter-hint { font-size:0.8em; color:#6b7280; margin:4px 0 6px; }',
            '.fpc-archiver-exif-side { position:absolute; z-index:9998; width:var(--fpc-box-w, 680px); max-width:calc(100vw - 40px); font-size:calc(0.85em * var(--fpc-font-scale, 1)); color:#e5e7eb; background:#1f2937; padding:0; border-radius:4px; line-height:1.55; box-shadow:0 4px 12px rgba(0,0,0,0.18); user-select:text; -webkit-user-select:text; cursor:text; pointer-events:auto; }',
            '.fpc-archiver-exif-below { display:block; margin:8px 0 12px; width:var(--fpc-box-w, 680px); max-width:calc(100vw - 40px); font-size:calc(0.85em * var(--fpc-font-scale, 1)); color:#e5e7eb; background:#1f2937; padding:0; border-radius:4px; line-height:1.55; box-shadow:0 4px 12px rgba(0,0,0,0.18); user-select:text; -webkit-user-select:text; cursor:text; }',
            '.fpc-archiver-exif-side *:not(a):not(.fpc-help) { user-select:text; -webkit-user-select:text; }',
            '.fpc-archiver-exif-side b { color:#fbbf24; }',
            '.fpc-archiver-exif-side small { color:#9ca3af; font-size:0.92em; }',
            '.fpc-archiver-exif-side .fpc-exif-sec, .fpc-archiver-exif-below .fpc-exif-sec { padding:5px 12px; border-top:1px solid #374151; }',
            '.fpc-archiver-exif-side .fpc-exif-sec-label, .fpc-archiver-exif-below .fpc-exif-sec-label { display:inline-block; vertical-align:top; color:#9ca3af; font-size:0.78em; text-transform:uppercase; letter-spacing:0.06em; margin:1px 7px 0 0; font-weight:600; }',
            '.fpc-archiver-exif-side .fpc-exif-sec, .fpc-archiver-exif-below .fpc-exif-sec:first-child { border-top:0; }',
            '.fpc-tech-verdict { display:block; font-weight:600; }',
            '.fpc-author-fp { color:#9ca3af; font-size:0.92em; }',
            '.fpc-archiver-exif-inline .fpc-author-fp { color:#6b7280; }',
            '.fpc-archiver-exif-side .fpc-tech-verdict.fpc-tech-warn, .fpc-archiver-exif-below .fpc-tech-verdict.fpc-tech-warn { color:#fbbf24; }',
            '.fpc-archiver-exif-inline .fpc-tech-verdict.fpc-tech-warn { color:#b45309; }',
            '.fpc-help { display:inline-block; width:14px; height:14px; line-height:14px; text-align:center; margin-left:4px; color:#9ca3af; background:rgba(255,255,255,0.08); border-radius:50%; font-size:0.78em; font-weight:bold; cursor:help; user-select:none; }',
            '.fpc-archiver-tip { position:absolute; z-index:10000; max-width:420px; padding:8px 10px; background:#111827; color:#f3f4f6; border:1px solid #374151; border-radius:5px; font-size:0.82em; line-height:1.45; white-space:pre-wrap; box-shadow:0 6px 18px rgba(0,0,0,0.35); pointer-events:none; }',
            '.fpc-help:hover { color:#fbbf24; background:rgba(251,191,36,0.18); }',
            '.fpc-sensor-box { display:inline-block; float:right; margin:0 0 6px 10px; padding:3px; background:linear-gradient(160deg,#1a1f2e 0%,#0a0d14 100%); border-radius:2px; box-shadow:inset 0 0 0 1px #2d3748, 0 1px 2px rgba(0,0,0,0.5); position:relative; text-decoration:none; cursor:pointer; }',
            '.fpc-sensor-box:hover { box-shadow:inset 0 0 0 1px #4b5563, 0 2px 6px rgba(251,191,36,0.35); }',
            '.fpc-sensor-box::before { content:""; position:absolute; left:1px; top:50%; width:1.5px; height:60%; margin-top:-30%; background:#facc15; border-radius:0.5px; box-shadow:0 0 1px rgba(250,204,21,0.6); }',
            '.fpc-sensor-box::after { content:""; position:absolute; right:1px; top:50%; width:1.5px; height:60%; margin-top:-30%; background:#facc15; border-radius:0.5px; box-shadow:0 0 1px rgba(250,204,21,0.6); }',
            '.fpc-archiver-exif-inline .fpc-exif-cam-type { background:#e5e7eb; color:#92400e; }',
            '.fpc-archiver-exif-inline { font-size:0.72em; color:#374151; background:#f9fafb; border:1px solid #d1d5db; border-left:3px solid #6b7280; padding:0; margin:6px 0 2px; border-radius:0 4px 4px 0; line-height:1.4; max-width:340px; }',
            '.fpc-archiver-exif-inline b { color:#111827; }',
            '.fpc-archiver-exif-inline small { color:#6b7280; font-size:0.92em; }',
            '.fpc-archiver-exif-inline .fpc-exif-sec { padding:4px 6px; border-top:1px solid #e5e7eb; }',
            '.fpc-archiver-exif-inline .fpc-exif-sec:first-child { border-top:0; }',
            '.fpc-archiver-exif-side .fpc-edu-tier, .fpc-archiver-exif-below .fpc-edu-tier { font-weight:700; }',
            '.fpc-archiver-exif-side .fpc-edu-tier-exceptional, .fpc-archiver-exif-below .fpc-edu-tier-exceptional { color:#fcd34d; text-shadow:0 0 4px rgba(252,211,77,0.5); }',
            '.fpc-archiver-exif-side .fpc-edu-tier-outstanding, .fpc-archiver-exif-below .fpc-edu-tier-outstanding { color:#fbbf24; }',
            '.fpc-archiver-exif-side .fpc-edu-tier-high, .fpc-archiver-exif-below .fpc-edu-tier-high        { color:#a3e635; }',
            '.fpc-archiver-exif-side .fpc-edu-tier-medium, .fpc-archiver-exif-below .fpc-edu-tier-medium      { color:#60a5fa; }',
            '.fpc-archiver-exif-side .fpc-edu-tier-low, .fpc-archiver-exif-below .fpc-edu-tier-low         { color:#9ca3af; }',
            '.fpc-archiver-exif-side .fpc-edu-tier-unused, .fpc-archiver-exif-below .fpc-edu-tier-unused      { color:#6b7280; font-style:italic; }',
            '.fpc-archiver-exif-side .fpc-edu-stars, .fpc-archiver-exif-below .fpc-edu-stars { margin-left:6px; letter-spacing:1px; }',
            '.fpc-archiver-exif-side .fpc-edu-stars-empty, .fpc-archiver-exif-below .fpc-edu-stars-empty { color:#4b5563; }',
            '.fpc-archiver-exif-inline .fpc-edu-tier-exceptional { color:#92400e; font-weight:700; }',
            '.fpc-archiver-exif-inline .fpc-edu-tier-outstanding { color:#b45309; font-weight:700; }',
            '.fpc-archiver-exif-inline .fpc-edu-tier-high        { color:#3f6212; font-weight:700; }',
            '.fpc-archiver-exif-inline .fpc-edu-tier-medium      { color:#1e40af; font-weight:700; }',
            '.fpc-archiver-exif-inline .fpc-edu-tier-low         { color:#374151; font-weight:600; }',
            '.fpc-archiver-exif-inline .fpc-edu-tier-unused      { color:#6b7280; font-style:italic; }',
            '.fpc-archiver-exif-inline .fpc-edu-stars { margin-left:6px; letter-spacing:1px; }',
            '.fpc-archiver-exif-inline .fpc-edu-stars-empty { color:#d1d5db; }',
            '.fpc-voter-toolbar { display:inline-flex; gap:4px; margin-left:8px; vertical-align:middle; flex-wrap:wrap; }',
            '.fpc-voter-toolbar-bottom { display:flex; align-items:center; gap:6px; margin:12px 0 4px; padding:8px 10px; border-top:1px solid #d0d7de; background:#f9fafb; border-radius:4px; flex-wrap:wrap; }',
            '.fpc-voter-toolbar-hint { font-size:0.85em; color:#4b5563; font-weight:600; margin-right:4px; }',
            '.fpc-voter-btn { color:#fff; border:0; border-radius:3px; padding:3px 10px; font-size:0.85em; cursor:pointer; font-weight:600; }',
            '.fpc-fix-btn { background:#eef2ff; color:#3730a3; border:1px solid #c7d2fe; border-radius:3px; padding:1px 8px; font-size:0.85em; cursor:pointer; margin-left:4px; }',
            '.fpc-fix-btn:hover { background:#3730a3; color:#fff; }',
            '.fpc-fix-slot { margin:4px 0 0 14px; }',
            '.fpc-fix-hint { color:#6b7280; font-size:0.88em; font-style:italic; margin-bottom:3px; }',
            '.fpc-fix-row { padding:1px 0; }',
            '.fpc-fix-desc { color:#6b7280; font-size:0.9em; }',
            '.fpc-fix-add { background:#166534; color:#fff; border:0; border-radius:3px; padding:1px 8px; font-size:0.82em; cursor:pointer; }',
            '.fpc-fix-done { color:#166534; font-weight:600; }',
            '.fpc-voter-report-btn { background:#eef2ff; color:#3730a3; border:1px solid #c7d2fe; border-radius:3px; padding:2px 9px; font-size:0.82em; cursor:pointer; font-weight:600; margin-left:6px; }',
            '.fpc-voter-report-btn:hover, .fpc-voter-report-btn.is-open { background:#3730a3; color:#fff; border-color:#3730a3; }',
            '.fpc-voter-report { margin:6px 0 10px; padding:10px 12px; border:1px solid #c7d2fe; border-left:3px solid #4f46e5; background:#f8faff; border-radius:3px; font-size:0.88em; max-width:640px; }',
            '.fpc-voter-report .rp-head { font-size:1.12em; font-weight:700; color:#1f2937; margin-bottom:8px; }',
            '.fpc-voter-report .rp-head.rp-ok { color:#166534; }',
            '.fpc-voter-report .rp-head.rp-warn { color:#b45309; }',
            '.fpc-voter-report .rp-bar { height:8px; background:#e5e7eb; border-radius:4px; overflow:hidden; margin-bottom:4px; }',
            '.fpc-voter-report .rp-bar span { display:block; height:100%; background:#4f46e5; }',
            '.fpc-voter-report .rp-barlab { color:#6b7280; font-size:0.86em; margin-bottom:10px; }',
            '.fpc-voter-report .rp-says { margin:0 0 12px; line-height:1.5; }',
            '.fpc-voter-report .rp-detail { border-top:1px solid #dbeafe; padding-top:8px; }',
            '.fpc-voter-report .rp-row { display:grid; grid-template-columns:9.5em auto 1fr; gap:8px; align-items:baseline; padding:2px 0; }',
            '.fpc-voter-report .rp-k { color:#6b7280; }',
            '.fpc-voter-report .rp-v { font-weight:600; font-variant-numeric:tabular-nums; }',
            '.fpc-voter-report .rp-h { color:#6b7280; font-size:0.92em; }',
            '.fpc-voter-report .rp-ok .rp-v { color:#166534; }',
            '.fpc-voter-report .rp-warn .rp-v { color:#b45309; }',
            '.fpc-voter-report .rp-foot { margin-top:8px; color:#6b7280; font-size:0.86em; font-style:italic; }',
            '@media (max-width:700px) { .fpc-voter-report .rp-row { grid-template-columns:1fr; gap:0; } }',
            '.fpc-voter-btn-sep { margin-left:16px; }',
            '.fpc-voter-btn:hover { opacity:0.85; }',
            '.fpc-voter-btn:focus-visible { outline:2px solid #1d4ed8; outline-offset:1px; }',
            '.fpc-voter-panel { margin:8px 0 16px; padding:8px; border:1px solid #d0d7de; background:#f6f8fa; border-radius:6px; max-width:680px; }',
            '.fpc-voter-label { font-weight:600; margin-bottom:4px; font-size:0.9em; color:#24292f; }',
            '.fpc-voter-current { font-size:0.85em; color:#374151; margin-bottom:6px; }',
            '.fpc-voter-panel textarea { width:100%; min-height:60px; font-family:inherit; box-sizing:border-box; padding:4px 6px; }',
            '.fpc-voter-alt-label { display:block; font-size:0.9em; color:#24292f; font-weight:600; margin:0 0 6px; }',
            'select.fpc-voter-alt { width:100%; padding:3px 6px; margin-top:3px; font-family:inherit; box-sizing:border-box; }',
            '.fpc-voter-alt-fixed { font-size:0.85em; color:#24292f; background:#fef3c7; border:1px solid #fcd34d; padding:4px 8px; border-radius:3px; margin-bottom:6px; }',
            '.fpc-voter-status { margin:6px 0; padding:4px 8px; border-radius:4px; font-size:0.85em; }',
            '.fpc-voter-status-warn { background:#fef3c7; color:#92400e; }',
            '.fpc-voter-status-block { background:#fee2e2; color:#991b1b; font-weight:600; }',
            '.fpc-voter-bar { margin-top:6px; display:flex; gap:6px; }',
            '.fpc-voter-submit, .fpc-voter-cancel { color:#fff; border:0; border-radius:3px; padding:4px 12px; cursor:pointer; font-weight:600; }',
            '.fpc-voter-submit:disabled, .fpc-voter-cancel:disabled { opacity:0.5; cursor:default; }',
            '.fpc-voter-votepattern { display:inline-block; padding:2px 8px; border-radius:3px; font-size:0.85em; font-weight:600; background:#f3f4f6; color:#374151; }',
            '.fpc-voter-votepattern-snowball { background:#dcfce7; color:#166534; }',
            '.fpc-voter-votepattern-contested { background:#ffedd5; color:#9a3412; }',
            '.fpc-voter-votepattern-quiet { background:#e5e7eb; color:#374151; }',
            '.fpc-voter-already { display:inline-block; background:#fee2e2; color:#991b1b; padding:2px 8px; border-radius:3px; font-size:0.85em; font-weight:600; }',
            '.fpc-voter-blocked { display:inline-block; background:#fef3c7; color:#92400e; padding:2px 8px; border-radius:3px; font-size:0.85em; font-weight:600; cursor:help; }',
            '.fpc-voter-nominator { display:inline-block; background:#dbeafe; color:#1e40af; padding:2px 8px; border-radius:3px; font-size:0.85em; font-weight:600; }',
            // metrics
            '@media (max-width:640px){ .fpc-voter-panel{max-width:100%;} }',
            // ── Options: discreet gear + settings panel ──
            '.fpc-opts-gear { position:fixed; right:16px; bottom:16px; z-index:99990; width:46px; height:46px; border-radius:50%; border:0; cursor:pointer; font-size:24px; line-height:46px; text-align:center; color:#fff; background:#1f2937; opacity:0.5; box-shadow:0 2px 8px rgba(0,0,0,0.3); transition:opacity .2s, transform .2s; }',
            '.fpc-opts-gear:hover { opacity:1; transform:rotate(45deg); color:var(--fpc-accent,#fbbf24); }',
            '.fpc-opts-panel { position:fixed; right:16px; bottom:62px; z-index:99991; width:300px; max-width:calc(100vw - 32px); max-height:calc(100vh - 96px); overflow-y:auto; background:#111827; color:#e5e7eb; border:1px solid #374151; border-radius:8px; box-shadow:0 10px 40px rgba(0,0,0,0.5); font-size:13px; animation:fpc-opts-in .18s ease; }',
            '@keyframes fpc-opts-in { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:none; } }',
            '.fpc-opts-head { display:flex; align-items:center; justify-content:space-between; padding:10px 12px; font-weight:700; border-bottom:1px solid #374151; position:sticky; top:0; background:#111827; }',
            '.fpc-opts-x { background:none; border:0; color:#9ca3af; font-size:20px; line-height:1; cursor:pointer; padding:0 2px; }',
            '.fpc-opts-x:hover { color:#fff; }',
            '.fpc-opts-body { padding:10px 12px; }',
            '.fpc-opts-group { margin-bottom:14px; }',
            '.fpc-opts-gl { font-size:11px; text-transform:uppercase; letter-spacing:0.04em; color:#9ca3af; margin-bottom:6px; }',
            '.fpc-opts-val { color:var(--fpc-accent,#fbbf24); font-weight:700; }',
            '.fpc-opts-seg { display:flex; gap:0; border:1px solid #374151; border-radius:6px; overflow:hidden; }',
            '.fpc-opts-seg button { flex:1; background:#1f2937; border:0; color:#d1d5db; padding:6px 4px; cursor:pointer; font-size:12px; }',
            '.fpc-opts-seg button:not(:last-child) { border-right:1px solid #374151; }',
            '.fpc-opts-seg button.on { background:var(--fpc-accent,#fbbf24); color:#111827; font-weight:700; }',
            '.fpc-opts-swatches { display:flex; gap:8px; }',
            '.fpc-opts-swatch { width:24px; height:24px; border-radius:50%; border:2px solid transparent; cursor:pointer; padding:0; }',
            '.fpc-opts-swatch.on { border-color:#fff; box-shadow:0 0 0 2px #111827, 0 0 0 4px currentColor; }',
            '.fpc-opts-check { display:block; padding:3px 0; cursor:pointer; }',
            '.fpc-opts-check input { margin-right:7px; vertical-align:middle; }',
            'input[type=range]#fpc-opts-font { width:100%; accent-color:var(--fpc-accent,#fbbf24); }',
            '.fpc-opts-foot { display:flex; align-items:center; gap:8px; padding:10px 12px; border-top:1px solid #374151; position:sticky; bottom:0; background:#111827; }',
            '.fpc-opts-reset { background:none; border:1px solid #374151; color:#d1d5db; border-radius:5px; padding:6px 10px; cursor:pointer; }',
            '.fpc-opts-reset:hover { border-color:#6b7280; }',
            '.fpc-opts-status { flex:1; font-size:12px; color:#9ca3af; }',
            '.fpc-opts-save { background:var(--fpc-accent,#fbbf24); border:0; color:#111827; font-weight:700; border-radius:5px; padding:6px 14px; cursor:pointer; }',
            '.fpc-opts-save:disabled { opacity:0.6; cursor:default; }',
            '.fpc-opts-dirty .fpc-opts-save { box-shadow:0 0 0 2px rgba(251,191,36,0.5); }',
            // ── Deep inspect: trigger button + modal ──
            '.fpc-deep-btn { display:inline-block; margin:3px 10px 8px; padding:1px 9px; border:1px solid rgba(167,139,250,0.5); border-radius:10px; background:transparent; color:#c4b5fd; font-weight:600; font-size:0.74em; letter-spacing:0.02em; cursor:pointer; opacity:0.72; transition:opacity .15s, background .15s; }',
            '.fpc-deep-btn:hover { opacity:1; background:rgba(124,58,237,0.18); }',
            '.fpc-deep-verdict { display:flex; gap:8px; align-items:flex-start; padding:9px 11px; border-radius:7px; font-size:0.9em; line-height:1.5; margin-bottom:12px; }',
            '.fpc-deep-vicon { font-weight:800; flex:0 0 auto; }',
            '.fpc-deep-verdict.fpc-deep-good { background:rgba(16,185,129,0.14); border:1px solid rgba(16,185,129,0.4); color:#d1fae5; }',
            '.fpc-deep-good .fpc-deep-vicon { color:#34d399; }',
            '.fpc-deep-verdict.fpc-deep-warn { background:rgba(251,191,36,0.13); border:1px solid rgba(251,191,36,0.4); color:#fef3c7; }',
            '.fpc-deep-warn .fpc-deep-vicon { color:#fbbf24; }',
            '.fpc-deep-verdict.fpc-deep-bad { background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.45); color:#fee2e2; }',
            '.fpc-deep-bad .fpc-deep-vicon { color:#f87171; }',
            '.fpc-deep-srow { list-style:none; margin-bottom:8px; padding:2px 0 2px 9px; border-left:3px solid #4b5563; }',
            '.fpc-deep-srow.fpc-deep-good { border-left-color:#34d399; }',
            '.fpc-deep-srow.fpc-deep-warn { border-left-color:#fbbf24; }',
            '.fpc-deep-srow.fpc-deep-bad { border-left-color:#f87171; }',
            '.fpc-deep-score { display:flex; align-items:center; gap:10px; padding:12px 14px; border-radius:8px; margin-bottom:12px; }',
            '.fpc-deep-score.fpc-deep-good { background:rgba(16,185,129,0.13); border:1px solid rgba(16,185,129,0.4); }',
            '.fpc-deep-score.fpc-deep-warn { background:rgba(251,191,36,0.12); border:1px solid rgba(251,191,36,0.4); }',
            '.fpc-deep-score.fpc-deep-bad { background:rgba(239,68,68,0.13); border:1px solid rgba(239,68,68,0.45); }',
            '.fpc-deep-scoreval { font-size:2.1em; font-weight:800; line-height:1; }',
            '.fpc-deep-score.fpc-deep-good .fpc-deep-scoreval { color:#34d399; }',
            '.fpc-deep-score.fpc-deep-warn .fpc-deep-scoreval { color:#fbbf24; }',
            '.fpc-deep-score.fpc-deep-bad .fpc-deep-scoreval { color:#f87171; }',
            '.fpc-deep-scoremax { font-size:1em; color:#9ca3af; margin-left:-6px; align-self:flex-end; margin-bottom:3px; }',
            '.fpc-deep-scorelbl { font-size:0.85em; color:#cbd5e1; line-height:1.4; }',
            '.fpc-deep-scorelbl small { color:#9ca3af; }',
            '.fpc-deep-ctx { font-size:0.84em; color:#93c5fd; background:rgba(37,99,235,0.1); border:1px solid rgba(37,99,235,0.3); border-radius:6px; padding:6px 10px; margin-bottom:12px; font-weight:600; }',
            '.fpc-deep-concernlist, .fpc-deep-expectlist { border-radius:7px; padding:9px 11px; margin-bottom:10px; }',
            '.fpc-deep-concernlist { background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.35); }',
            '.fpc-deep-expectlist { background:rgba(16,185,129,0.09); border:1px solid rgba(16,185,129,0.3); }',
            '.fpc-deep-llbl { font-size:0.8em; font-weight:700; letter-spacing:0.02em; margin-bottom:4px; }',
            '.fpc-deep-concernlist .fpc-deep-llbl { color:#f87171; }',
            '.fpc-deep-expectlist .fpc-deep-llbl { color:#34d399; }',
            '.fpc-deep-concernlist ul, .fpc-deep-expectlist ul { margin:0; padding-left:18px; line-height:1.5; font-size:0.9em; }',
            '.fpc-deep-concernlist li, .fpc-deep-expectlist li { margin-bottom:3px; }',
            '.fpc-deep-subh { font-size:0.78em; text-transform:uppercase; letter-spacing:0.05em; color:#9ca3af; margin:14px 0 4px; border-top:1px solid #1f2937; padding-top:10px; }',
            '.fpc-deep-modal { position:fixed; inset:0; z-index:100000; display:flex; align-items:center; justify-content:center; }',
            '.fpc-deep-back { position:absolute; inset:0; background:rgba(0,0,0,0.6); backdrop-filter:blur(2px); }',
            '.fpc-deep-card { position:relative; width:min(820px,calc(100vw - 24px)); max-height:calc(100vh - 48px); display:flex; flex-direction:column; background:#0f1420; color:#e5e7eb; border:1px solid #374151; border-radius:10px; box-shadow:0 20px 60px rgba(0,0,0,0.6); overflow:hidden; animation:fpc-opts-in .18s ease; }',
            '.fpc-deep-head { display:flex; align-items:center; justify-content:space-between; padding:11px 14px; border-bottom:1px solid #374151; }',
            '.fpc-deep-title { font-weight:700; font-size:0.95em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
            '.fpc-deep-x { background:none; border:0; color:#9ca3af; font-size:22px; line-height:1; cursor:pointer; padding:0 4px; }',
            '.fpc-deep-x:hover { color:#fff; }',
            '.fpc-deep-tabs { display:flex; gap:2px; padding:8px 10px 0; border-bottom:1px solid #374151; flex-wrap:wrap; }',
            '.fpc-deep-tabs button { background:#1b2230; border:0; color:#cbd5e1; padding:7px 13px; border-radius:6px 6px 0 0; cursor:pointer; font-size:0.9em; }',
            '.fpc-deep-tabs button.on { background:#2563eb; color:#fff; font-weight:700; }',
            '.fpc-deep-status { padding:8px 14px; font-size:0.85em; color:#9ca3af; border-bottom:1px solid #1f2937; }',
            '.fpc-deep-bodies { padding:12px 14px; overflow-y:auto; }',
            '.fpc-deep-pane { display:none; }',
            '.fpc-deep-pane.on { display:block; }',
            '.fpc-deep-canvas { display:block; width:100%; height:auto; border-radius:6px; background:#000; margin-bottom:10px; }',
            '.fpc-deep-hist { display:block; width:100%; height:auto; image-rendering:pixelated; border-radius:4px; margin-bottom:10px; }',
            '.fpc-deep-stat { font-size:0.92em; line-height:1.55; margin-bottom:6px; }',
            '.fpc-deep-stat b { color:#fbbf24; }',
            '.fpc-deep-note { font-size:0.82em; color:#9ca3af; line-height:1.5; }',
            '.fpc-deep-sum { margin:4px 0 12px; padding-left:0; line-height:1.55; }',
            '.fpc-deep-sum b { color:#e5e7eb; }'
        ].join( '\n' );
        var style = document.createElement( 'style' );
        style.textContent = css;
        document.head.appendChild( style );
    }

    /* ===================================================================== *
     *  Exports (Node tests) + browser bootstrap
     * ===================================================================== */
    if ( typeof module !== 'undefined' && module.exports ) {
        module.exports = {
            Util: Util, Wikitext: Wikitext, Metrics: Metrics, Eligibility: Eligibility, Count: Count,
            toolbar: { loadNomContext: loadNomContext, voteSetFor: voteSetFor, votesByVersion: votesByVersion },
            report: { nominationReport: nominationReport, panelShape: panelShape, blockedVotesText: blockedVotesText,
                readVoterBlocks: readVoterBlocks, _voterBlocks: function () { return voterBlocks; } },
            // Engine core exposed for the Node smoke test (the moved analysis engine).
            engine: { runChecks: runChecks, buildExifSummary: buildExifSummary, buildTechVerdict: buildTechVerdict, classifyGenre: classifyGenre, genreForImage: genreForImage, genreTechniqueFlags: genreTechniqueFlags, focalEquivConsistency: focalEquivConsistency, extractAuthor: extractAuthor, userAliases: userAliases, fpSearchQuery: fpSearchQuery, fpSearchQueries: fpSearchQueries, exifNumber: exifNumber, classifyCamera: classifyCamera, expectedMpForCamera: expectedMpForCamera, lensInfo: lensInfo, detectGallery: detectGallery, exifQualityFlags: exifQualityFlags, brandOf: brandOf, cameraLimits: cameraLimits,
                sensorSpecs: sensorSpecs, cameraReleaseYear: cameraReleaseYear, pixelPitchUm: pixelPitchUm,
                lensSpecFromName: lensSpecFromName, apertureContext: apertureContext, appendCanvasChecks: appendCanvasChecks },
            constants: { SCRIPT_VERSION: SCRIPT_VERSION, VOTING_DAYS: VOTING_DAYS, MIN_MEGAPIXELS: MIN_MEGAPIXELS, ELIGIBLE_DAYS: ELIGIBLE_DAYS, ELIGIBLE_EDITS: ELIGIBLE_EDITS,
                LONG_STANDING_EDITS: LONG_STANDING_EDITS, LONG_STANDING_DAYS: LONG_STANDING_DAYS },
            thanks: { enumerateSupporters: enumerateSupporters, resolveRev: resolveRev,
                _store: { revs: function () { return thankedRevs; }, isThanked: isThanked, markThanked: markThanked, pruneThanked: pruneThanked, TTL: THANKED_TTL_MS } }
        };
    }
    if ( typeof mw !== 'undefined' && mw.loader && mw.config ) {
        bootstrap( mw );
    }

}() );
