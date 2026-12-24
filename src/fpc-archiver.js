// [[Category:User scripts by Wilfredor|fpc-archiver]] <nowiki>
/*
 * FPC Archiver, Wilfredor
 *
 * Closes Commons FPC nominations using the canonical FPCBot rules.
 * Adds a "Close…" button on every nomination heading, and an
 * "Auto-close expired" bar at the top of the page.
 *
 * Rules implemented (per User:FPCBot source):
 *   - Voting period: 9 days.
 *   - Featured iff:  support >= 7 AND support >= 2 * oppose.
 *   - Rules of the 5th day (single-image noms only):
 *       * Hopeless:        support <= 1                  -> not featured.
 *       * Clear winner:    support >= 10 AND oppose == 0 -> featured.
 *   - Cancellation:   {{Withdraw}} / {{FPX}} / {{FPD}}    -> withdrawn / FPXed / FPDed.
 *     (Bot waits 1 day since last edit before archiving.)
 *
 * Votes are read as FPCBot reads them: its own lists of vote templates, the
 * translated ones included, and nothing inside comments, struck text,
 * nowiki, {{Strikethrough}}, image notes or collapse boxes.
 *
 * Votes that do not count (struck with the reason when closing):
 *   - after day 9, or below the result template;
 *   - unsigned, when the page history cannot say who added it, or by an IP;
 *   - by an account that did not yet have 10 days and 100 edits outside user
 *     and talk pages when the vote was cast (own nominations excepted);
 *   - a person's earlier votes, when they voted more than once.
 * A vote signed with a name renamed since is judged as the account it is
 * now, and an unsigned one as the vote of whoever added it to the page.
 * Votes of accounts blocked for sock puppetry or locked globally are listed
 * for the closer, who decides. Confirm checks FPCBot's count the same way.
 * fpc-voter.js stops the vote before it is cast in the same cases it can see.
 *
 * Output template (used by the bot's review step):
 *   {{FPC-results-reviewed|support=X|oppose=Y|neutral=Z|featured=yes|no|gallery=...|sig=~~~~}}
 *
 * Heading is updated to:
 *   === [[:File:X.jpg]], featured ===          (promoted)
 *   === [[:File:X.jpg]], not featured ===      (rejected, withdrawn, FPXed, FPDed)
 *
 * Note: FPCBot does the rest of the archival work, moving the file to galleries,
 * tagging the file page with {{Assessments|featured=1}}, adding the per-user
 * "Featured pictures by User:X" category, etc., on its next run.
 *
 * Install: add to your Special:MyPage/common.js as
 *     mw.loader.load('/w/index.php?title=User:Wilfredor/fpc-archiver.js&action=raw&ctype=text/javascript');
 */
( function () {
    'use strict';

    // Under Node (the test runner) there is no mw, so nothing may touch it at
    // module level and the early page-guards move into the bootstrap at the
    // foot of the file. This mirrors fpc-voter.js, which is testable for the
    // same reason. Without it the whole file is unreachable from a test.
    var IS_BROWSER = typeof mw !== 'undefined' && !!mw.config && !!mw.loader;
    var page = IS_BROWSER ? ( mw.config.get( 'wgPageName' ) || '' ) : '';
    var isFpcPage = /^Commons:Featured_picture_candidates(\/|$)/.test( page );

    var VOTING_DAYS = 9;
    var FIFTH_DAY = 5;
    var DAY_MS = 86400000;
    // COM:FPC/rules, General rules 4: "Only registered contributors whose
    // Commons accounts have at least 10 days and 100 constructive, stable
    // edits on Commons (excluding user and talk pages) can vote." fpc-voter.js
    // holds the same numbers and reads the rule the same way, and
    // fpc-archiver.test.js compares the two files: a vote the voter let
    // through and the closer then strikes is what both are there to prevent.
    var ELIGIBLE_DAYS = 10;
    var ELIGIBLE_EDITS = 100;
    // An account with a thousand edits that was registered a year before the
    // vote reached its hundred edits outside user and talk pages long before,
    // so its edits are not looked up one by one. This shortcut can only let a
    // vote count; it never strikes one.
    var LONG_STANDING_EDITS = 1000;
    var LONG_STANDING_DAYS = 365;
    // Commons' namespaces that are neither User nor talk, as listed by
    // siteinfo on 2026-11-04, for when wgFormattedNamespaces cannot be read.
    var QUALIFYING_NS_FALLBACK = [ 0, 4, 6, 8, 10, 12, 14, 100, 102, 104, 106, 460, 486, 828, 1198, 1728, 2600 ];
    // Each user keeps their own whitelist under their own userspace, so the
    // script can be installed by anyone without trying to write to a page they
    // don't own.
    var WHITELIST_PAGE = 'User:' +
        ( ( IS_BROWSER && mw.config.get( 'wgUserName' ) ) || 'Anonymous' ) + '/fpc-eligible-users.json';
    var noms = [];
    // { username: { eligible, eligibleSince, editcount, checkedAt } }. Entries
    // from before eligibleSince also carry ageDays and are looked up again.
    var whitelist = {};
    var whitelistLoaded = false;
    // Asked for already, by init() or by archiveReady, which can run on a
    // page where init() never did.
    var whitelistRequested = false;
    var whitelistUnread = false;
    var whitelistDirty = false;
    // Cache kept by the image-info helper.
    var imageInfoCache = {};
    var fpcTipEl = null;

    // Stamped by upload_fpc_scripts.py when it deploys, and said out loud once:
    // "the closer is not there" and "the closer is there and did nothing" look
    // identical from outside, and one console line tells them apart.
    var SCRIPT_VERSION = 'dev';
    var uiStarted = false;

    function startUi() {
        if ( uiStarted ) return;
        mw.loader.using( [ 'mediawiki.api', 'mediawiki.notification', 'mediawiki.util' ] )
            .done( function () {
                if ( uiStarted ) return;
                uiStarted = true;
                console.info( '[fpc-archiver] build ' + SCRIPT_VERSION + ', ready' );
                init();
            } );
    }

    if ( IS_BROWSER && mw.config.get( 'wgNamespaceNumber' ) !== -1 && isFpcPage ) {
        // Nomination (FP/QIC/VIC) lives in commons-nominator.js; this script is
        // the FPC closer only.
        startUi();
        // A tab that is not being rendered never runs requestAnimationFrame,
        // and MediaWiki flushes its stylesheets from inside one, so a module
        // can sit in 'executing' for ever and mw.loader.using() never resolves.
        // Measured on 2026-08-24: in a background tab mediawiki.notification
        // stayed 'executing' and the closer never appeared. Opening half a
        // dozen FPC pages in background tabs is exactly how a closer works, so
        // the load is tried again the moment the tab is looked at.
        document.addEventListener( 'visibilitychange', function () {
            if ( !document.hidden ) {
                startUi();
            }
        } );
    }

    function init() {
        var api = new mw.Api();
        injectStyles();
        loadWhitelist( api );
        loadPersonalStats( api );
        // Dedupe by nomPage: the main FPC page transcludes candidate_list
        // AND daily logs, so the same nom can appear with two .mw-heading
        // anchors. Keep only the first occurrence so rule-11 and the rest
        // of the per-nom logic don't double-count.
        var seenNomPages = {};
        document.querySelectorAll( '.mw-heading' ).forEach( function ( head ) {
            var nomPage = headingNomPage( head );
            if ( !nomPage ) return;
            if ( seenNomPages[ nomPage ] ) return;
            seenNomPages[ nomPage ] = true;
            // fileTitle is what comes after "Commons:Featured picture candidates/".
            // Handles "File:Foo.jpg", "File:Foo.jpg/2" (renomination), "Set/Bar", "removal/File:Baz.jpg".
            var rest = nomPage.replace( /^Commons:Featured picture candidates\//, '' );
            // Strip a trailing "/2", "/3", etc. for display purposes
            var fileTitle = rest.replace( /\/\d+$/, '' );
            var entry = {
                head: head,
                fileTitle: fileTitle,
                nomPage: nomPage,
                isRenomination: /\/\d+$/.test( rest ),
                isSet: /^Set\//.test( rest ),
                isDelist: /^removal\//.test( rest ),
                status: 'unloaded'
            };
            noms.push( entry );
            attachWidget( entry, api );
            compactNomMetadata( entry );
        } );
        attachBulkBar( api );
        collapsePageIntro();
        prefetchAll( api );
        installUnloadGuard();
        resumePendingCloses( api );
        setupImageNotes( api );
    }

    // In-place image notes on the FPC main page. The wpImageAnnotator gadget
    // wraps every nom\'s image in a wpImageAnnotatorEnable div pointing at the
    // nom subpage. The gadget itself only shows / adds notes when the current
    // page IS the subpage. This bridges the gap: for every transcluded wrapper
    // on the FPC main page we read the subpage wikitext, render {{ImageNote}}
    // rectangles over the image, and let the user click-drag to add new ones
    // (which then write back to the subpage).
    function setupImageNotes( api ) {
        var wrappers = Array.prototype.slice.call(
            document.querySelectorAll( '.wpImageAnnotatorEnable' )
        );
        if ( !wrappers.length ) return;
        // Build a queue: each wrapper paired with its subpage title + image.
        var queue = [];
        wrappers.forEach( function ( w ) {
            var full = w.querySelector( '.wpImageAnnotatorFullName' );
            var subpage = full && ( full.textContent || '' ).trim();
            var img = w.querySelector( '.wpImageAnnotatorFile img, img' );
            if ( !subpage || !img ) return;
            queue.push( { wrapper: w, subpage: subpage, img: img } );
        } );
        if ( !queue.length ) return;
        // Batch-fetch the subpages in groups of 30.
        for ( var s = 0; s < queue.length; s += 30 ) {
            ( function ( slice ) {
                api.get( {
                    action: 'query',
                    titles: slice.map( function ( q ) { return q.subpage; } ).join( '|' ),
                    prop: 'revisions',
                    rvprop: 'content', rvslots: 'main',
                    format: 'json', formatversion: 2
                } ).done( function ( res ) {
                    var pages = ( res && res.query && res.query.pages ) || [];
                    var byTitle = {};
                    pages.forEach( function ( p ) {
                        try {
                            byTitle[ p.title ] = p.revisions[ 0 ].slots.main.content;
                        } catch ( e ) {}
                    } );
                    slice.forEach( function ( q ) {
                        var wt = byTitle[ q.subpage ] || '';
                        if ( !wt ) return;
                        var notes = parseImageNotes( wt );
                        attachNoteLayer( q.wrapper, q.img, q.subpage, notes, api );
                    } );
                } );
            } )( queue.slice( s, s + 30 ) );
        }
    }

    function parseImageNotes( wt ) {
        // {{ImageNote|id=N|x=X|y=Y|w=W|h=H|dimx=DX|dimy=DY|style=N}}
        //   <free-form text spanning multiple lines>
        // {{ImageNoteEnd|id=N}}
        var notes = [];
        var re = /\{\{\s*ImageNote\s*\|([^}]+)\}\}([\s\S]*?)\{\{\s*ImageNoteEnd\s*\|\s*id\s*=\s*(\d+)\s*\}\}/g;
        var m;
        while ( ( m = re.exec( wt ) ) ) {
            var params = {};
            m[ 1 ].split( '|' ).forEach( function ( p ) {
                var eq = p.indexOf( '=' );
                if ( eq < 0 ) return;
                params[ p.slice( 0, eq ).trim() ] = p.slice( eq + 1 ).trim();
            } );
            notes.push( {
                id: parseInt( params.id || m[ 3 ], 10 ),
                x: parseInt( params.x, 10 ) || 0,
                y: parseInt( params.y, 10 ) || 0,
                w: parseInt( params.w, 10 ) || 0,
                h: parseInt( params.h, 10 ) || 0,
                dimx: parseInt( params.dimx, 10 ) || 0,
                dimy: parseInt( params.dimy, 10 ) || 0,
                style: params.style || '1',
                text: m[ 2 ].trim()
            } );
        }
        return notes;
    }

    function attachNoteLayer( wrapper, img, subpage, notes, api ) {
        // Suppress the native browser tooltip from img title= / parent
        // anchor title= attributes, those appear in addition to the loupe
        // and our note tooltip, creating triple-overlay visual noise. Keep
        // the alt= attribute intact for accessibility / screen readers.
        if ( img.hasAttribute( 'title' ) ) {
            img.dataset.fpcOrigTitle = img.getAttribute( 'title' );
            img.removeAttribute( 'title' );
        }
        var parentLink = img.closest( 'a' );
        if ( parentLink && parentLink.hasAttribute( 'title' ) ) {
            parentLink.dataset.fpcOrigTitle = parentLink.getAttribute( 'title' );
            parentLink.removeAttribute( 'title' );
        }
        function build() {
            if ( !img.complete || !img.naturalWidth ) {
                img.addEventListener( 'load', build, { once: true } );
                return;
            }
            // The image\'s parent container becomes positioning context.
            var ctn = img.parentNode;
            if ( !ctn ) return;
            if ( getComputedStyle( ctn ).position === 'static' ) {
                ctn.style.position = 'relative';
            }
            var layer = ctn.querySelector( ':scope > .fpc-archiver-notes-layer' );
            if ( layer ) layer.remove();
            layer = document.createElement( 'div' );
            layer.className = 'fpc-archiver-notes-layer';
            // Default: pointer-events:none so the loupe (zoom tool) still
            // receives clicks on the image. The toggle button below flips
            // the layer into add-mode when the user wants to draw a note.
            layer.dataset.mode = 'view';
            layer.style.pointerEvents = 'none';
            ctn.appendChild( layer );
            // Toggle button placed BELOW the image (not over it). Switches
            // between view mode (loupe still works) and add mode (click-drag
            // captured for drawing a new note rectangle).
            var toggle = document.createElement( 'button' );
            toggle.type = 'button';
            toggle.className = 'fpc-archiver-notes-toggle';
            toggle.textContent = '📝 Add note';
            toggle.title = 'Toggle add-note mode (loupe disabled while drawing)';
            toggle.addEventListener( 'click', function ( e ) {
                e.preventDefault();
                e.stopPropagation();
                if ( layer.dataset.mode === 'view' ) {
                    layer.dataset.mode = 'add';
                    layer.style.pointerEvents = 'auto';
                    toggle.textContent = '✕ Stop adding';
                    toggle.classList.add( 'fpc-archiver-notes-toggle-active' );
                } else {
                    layer.dataset.mode = 'view';
                    layer.style.pointerEvents = 'none';
                    toggle.textContent = '📝 Add note';
                    toggle.classList.remove( 'fpc-archiver-notes-toggle-active' );
                }
            } );
            // Anchor the button just after the image\'s file/figure container.
            var anchor = img.closest( '.wpImageAnnotatorFile, .thumb, figure, .floatright, .floatleft' ) || ctn;
            if ( anchor && anchor.parentNode ) {
                anchor.parentNode.insertBefore( toggle, anchor.nextSibling );
            } else {
                ctn.appendChild( toggle );
            }

            function sync() {
                var rect = img.getBoundingClientRect();
                var ctnRect = ctn.getBoundingClientRect();
                layer.style.top = ( rect.top - ctnRect.top ) + 'px';
                layer.style.left = ( rect.left - ctnRect.left ) + 'px';
                layer.style.width = rect.width + 'px';
                layer.style.height = rect.height + 'px';
                var sx = rect.width / img.naturalWidth;
                var sy = rect.height / img.naturalHeight;
                layer.querySelectorAll( '.fpc-archiver-note' ).forEach( function ( el ) {
                    var n = el._note;
                    if ( !n ) return;
                    var rx = n.dimx ? rect.width  / n.dimx : sx;
                    var ry = n.dimy ? rect.height / n.dimy : sy;
                    el.style.left = ( n.x * rx ) + 'px';
                    el.style.top  = ( n.y * ry ) + 'px';
                    el.style.width  = ( n.w * rx ) + 'px';
                    el.style.height = ( n.h * ry ) + 'px';
                } );
            }
            // Render existing notes
            notes.forEach( function ( n ) {
                var el = document.createElement( 'div' );
                el.className = 'fpc-archiver-note';
                el._note = n;
                el.dataset.noteId = n.id;
                var tip = document.createElement( 'div' );
                tip.className = 'fpc-archiver-note-tip';
                tip.textContent = n.text;
                el.appendChild( tip );
                layer.appendChild( el );
            } );
            sync();
            window.addEventListener( 'resize', sync );
            // Re-sync periodically in case the image lazy-loads or the layout
            // changes (vote panel expanding, etc.).
            var resizeObs = new ResizeObserver( sync );
            try { resizeObs.observe( img ); } catch ( e ) {}

            // Click-drag to add a new note. The layer captures mousedown only
            // on empty space; existing notes get pointer-events:auto so they
            // bubble before reaching the layer.
            setupNoteAddHandler( layer, img, subpage, notes, api, sync );
        }
        build();
    }

    function setupNoteAddHandler( layer, img, subpage, notes, api, sync ) {
        var draft = null, startX = 0, startY = 0, drawing = false;
        layer.addEventListener( 'mousedown', function ( e ) {
            if ( e.target !== layer ) return; // click on existing note
            var r = layer.getBoundingClientRect();
            startX = e.clientX - r.left;
            startY = e.clientY - r.top;
            drawing = true;
            draft = document.createElement( 'div' );
            draft.className = 'fpc-archiver-note-draft';
            draft.style.left = startX + 'px';
            draft.style.top  = startY + 'px';
            draft.style.width = '0px';
            draft.style.height = '0px';
            layer.appendChild( draft );
            e.preventDefault();
        } );
        document.addEventListener( 'mousemove', function ( e ) {
            if ( !drawing ) return;
            var r = layer.getBoundingClientRect();
            var x = e.clientX - r.left;
            var y = e.clientY - r.top;
            draft.style.left = Math.min( startX, x ) + 'px';
            draft.style.top  = Math.min( startY, y ) + 'px';
            draft.style.width  = Math.abs( x - startX ) + 'px';
            draft.style.height = Math.abs( y - startY ) + 'px';
        } );
        document.addEventListener( 'mouseup', function () {
            if ( !drawing ) return;
            drawing = false;
            // Swallow the click event that the browser fires right after
            // mouseup. Without this, the click bubbles to the underlying
            // [[File:X.jpg|…]] anchor and the file description page opens
            // in a new tab as soon as the user releases the drag.
            var swallow = function ( e ) { e.preventDefault(); e.stopPropagation(); };
            document.addEventListener( 'click', swallow, true );
            setTimeout( function () { document.removeEventListener( 'click', swallow, true ); }, 400 );
            var w = parseInt( draft.style.width, 10 )  || 0;
            var h = parseInt( draft.style.height, 10 ) || 0;
            if ( w < 8 || h < 8 ) { draft.remove(); return; }
            // Convert rendered-pixel coords back to image\'s natural coords.
            var rect = img.getBoundingClientRect();
            var sx = img.naturalWidth  / rect.width;
            var sy = img.naturalHeight / rect.height;
            var nx = Math.round( parseInt( draft.style.left, 10 ) * sx );
            var ny = Math.round( parseInt( draft.style.top,  10 ) * sy );
            var nw = Math.round( w * sx );
            var nh = Math.round( h * sy );
            // Polished modal in place of the native prompt, multi-line input,
            // Cancel/Add buttons, Esc + Ctrl+Enter shortcuts.
            promptNoteText( function ( text ) {
                if ( !text ) { draft.remove(); return; }
                draft.style.opacity = '0.5';
                saveImageNoteInner( text );
            } );
            function saveImageNoteInner( text ) {
            saveImageNote( subpage, notes, nx, ny, nw, nh, img.naturalWidth, img.naturalHeight, text, api )
                .then( function ( newId ) {
                    notes.push( { id: newId, x: nx, y: ny, w: nw, h: nh, dimx: img.naturalWidth, dimy: img.naturalHeight, style: '2', text: text } );
                    draft.remove();
                    var el = document.createElement( 'div' );
                    el.className = 'fpc-archiver-note';
                    el._note = notes[ notes.length - 1 ];
                    el.dataset.noteId = newId;
                    var tip = document.createElement( 'div' );
                    tip.className = 'fpc-archiver-note-tip';
                    tip.textContent = text;
                    el.appendChild( tip );
                    layer.appendChild( el );
                    sync();
                    mw.notify( 'Image note added (#' + newId + ')', { type: 'success' } );
                } )
                .catch( function ( err ) {
                    draft.remove();
                    mw.notify( 'Failed to save note: ' + ( ( err && err.message ) || err ), { type: 'error' } );
                } );
            }
        } );
    }

    function promptNoteText( cb ) {
        var existing = document.querySelector( '.fpc-archiver-note-modal-overlay' );
        if ( existing ) existing.remove();
        var ov = document.createElement( 'div' );
        ov.className = 'fpc-archiver-note-modal-overlay';
        var modal = document.createElement( 'div' );
        modal.className = 'fpc-archiver-note-modal';
        modal.innerHTML =
            '<div class="fpc-archiver-note-modal-head">Add image note</div>' +
            '<textarea class="fpc-archiver-note-modal-ta" placeholder="Describe what this region shows..."></textarea>' +
            '<div class="fpc-archiver-note-modal-hint">Ctrl/⌘+Enter to submit · Esc to cancel</div>' +
            '<div class="fpc-archiver-note-modal-actions">' +
            '  <button type="button" class="fpc-archiver-note-modal-cancel">Cancel</button>' +
            '  <button type="button" class="fpc-archiver-note-modal-submit">Add note</button>' +
            '</div>';
        ov.appendChild( modal );
        document.body.appendChild( ov );
        var ta = modal.querySelector( '.fpc-archiver-note-modal-ta' );
        var ok = modal.querySelector( '.fpc-archiver-note-modal-submit' );
        var no = modal.querySelector( '.fpc-archiver-note-modal-cancel' );
        setTimeout( function () { ta.focus(); }, 50 );
        function done( v ) { ov.remove(); cb( v ); }
        ok.addEventListener( 'click', function () { done( ta.value.trim() || null ); } );
        no.addEventListener( 'click', function () { done( null ); } );
        ta.addEventListener( 'keydown', function ( e ) {
            if ( e.key === 'Enter' && ( e.ctrlKey || e.metaKey ) ) { e.preventDefault(); ok.click(); }
            else if ( e.key === 'Escape' ) { e.preventDefault(); no.click(); }
        } );
    }

    function saveImageNote( subpage, existing, x, y, w, h, dimx, dimy, text, api ) {
        return api.get( {
            action: 'query', titles: subpage,
            prop: 'revisions', rvprop: 'content', rvslots: 'main',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var page = res.query.pages[ 0 ];
            if ( page.missing ) throw new Error( 'Subpage missing.' );
            var wt = page.revisions[ 0 ].slots.main.content;
            // Re-parse to determine the next free id (could differ from
            // `existing` if another editor added notes in the meantime).
            var fresh = parseImageNotes( wt );
            var maxId = fresh.reduce( function ( a, n ) { return Math.max( a, n.id || 0 ); }, 0 );
            var newId = maxId + 1;
            var noteBlock = '{{ImageNote|id=' + newId +
                '|x=' + x + '|y=' + y + '|w=' + w + '|h=' + h +
                '|dimx=' + dimx + '|dimy=' + dimy + '|style=2}}\n' +
                text + '\n{{ImageNoteEnd|id=' + newId + '}}\n';
            // Insert after the canonical dummy marker line so notes stack in
            // the standard hidden-div bucket the gadget already manages.
            var markerRe = /(\{\{\s*ImageNoteEnd\s*\|\s*id\s*=\s*-1\s*\}\}\n?)/;
            var newWt;
            if ( markerRe.test( wt ) ) {
                // Replacer FUNCTION, not a string. NoteBlock carries the text
                // the user typed, and a replacement string expands $&, $`, $'
                // and $N, a note containing one would splice page content in.
                newWt = wt.replace( markerRe, function ( m, marker ) { return marker + noteBlock; } );
            } else {
                // No marker: append at end of the wpImageAnnotator hidden
                // container if we can find it; otherwise tack onto wikitext.
                newWt = wt + '\n' + noteBlock;
            }
            return api.postWithToken( 'csrf', {
                action: 'edit',
                title: subpage,
                text: newWt,
                summary: 'Add image note #' + newId + ' via fpc-archiver',
                nocreate: 1,
                assert: 'user',
                formatversion: 2
            } ).then( function ( er ) {
                if ( !er || !er.edit || er.edit.result !== 'Success' ) {
                    throw new Error( 'Edit failed.' );
                }
                return newId;
            } );
        } );
    }


    function headingNomPage( head ) {
        // Real nomination subpages only, skip documentation transclusions like
        // ".../What to do after voting is finished", ".../guidelines", etc.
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
        var fileLink = head.querySelector( 'a[href*="/wiki/File:"]' );
        if ( fileLink ) {
            var hrefPart = fileLink.getAttribute( 'href' ).replace( /^\/wiki\//, '' );
            var raw;
            try { raw = decodeURIComponent( hrefPart ); }
            catch ( e ) { raw = hrefPart; }
            // Without an [edit] link (logged out, or section editing turned
            // off in the preferences) only the file is known. A delisting
            // lives under removal/, and says so in its heading, which the
            // form that opens one writes as "[[:File:X]] (delist)"
            // (Template:FPCdelistNewPreload). Read as a nomination, the Red
            // Panda delisting pointed at a page that does not exist
            // (7 November 2026). Spaces, as the [edit] link gives the title.
            if ( /^File:/.test( raw ) ) {
                return 'Commons:Featured picture candidates/' +
                    ( /\(\s*delist\b/i.test( head.textContent || '' ) ? 'removal/' : '' ) + raw.replace( /_/g, ' ' );
            }
        }
        return null;
    }

    // ─── Personal FPC stats (your nomination + voting record) ────────────────
    function loadPersonalStats( api ) {
        var userName = mw.config.get( 'wgUserName' );
        if ( !userName ) return; // anonymous viewer
        var pill = document.createElement( 'span' );
        pill.className = 'fpc-archiver-stats-pill';
        pill.textContent = '📊 your stats…';
        pill.title = 'Loading your FPC history';
        // Insert into the bulk bar once it exists.
        var attach = function () {
            var bar = document.querySelector( '.fpc-archiver-bulk' );
            if ( !bar ) return setTimeout( attach, 200 );
            bar.appendChild( pill );
        };
        attach();
        var until = new Date();
        var since = new Date( until.getTime() - 365 * 86400000 );
        // Phase 1: nominations they CREATED.
        api.get( {
            action: 'query', list: 'usercontribs',
            ucuser: userName, ucnamespace: 4,
            ucshow: 'new',
            ucstart: until.toISOString(), ucend: since.toISOString(),
            uclimit: 500,
            ucprop: 'title|timestamp|sizediff',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var contribs = ( res && res.query && res.query.usercontribs ) || [];
            var nomTitles = [];
            var seen = {};
            contribs.forEach( function ( c ) {
                var t = c.title || '';
                if ( !/^Commons:Featured picture candidates\/(File:|Set\/|removal\/)/.test( t ) ) return;
                if ( seen[ t ] ) return;
                seen[ t ] = true;
                nomTitles.push( t );
            } );
            // Phase 2: fetch current state of each nomination subpage in batches.
            return fetchNomStates( nomTitles, api ).then( function ( states ) {
                // Phase 3: count vote contributions (edits to FPC subpages
                // that are NOT creations and NOT user's own noms).
                return api.get( {
                    action: 'query', list: 'usercontribs',
                    ucuser: userName, ucnamespace: 4,
                    ucstart: until.toISOString(), ucend: since.toISOString(),
                    uclimit: 500, ucprop: 'title|comment',
                    format: 'json', formatversion: 2
                } ).then( function ( res2 ) {
                    var voteTitles = {};
                    ( res2 && res2.query && res2.query.usercontribs || [] ).forEach( function ( c ) {
                        var t = c.title || '';
                        if ( !/^Commons:Featured picture candidates\/(File:|Set\/|removal\/)/.test( t ) ) return;
                        if ( seen[ t ] ) return; // skip own noms
                        voteTitles[ t ] = true;
                    } );
                    renderStatsPill( pill, states, Object.keys( voteTitles ).length, since );
                } );
            } );
        } ).catch( function () { pill.textContent = '📊 stats failed'; } );
    }

    function fetchNomStates( titles, api ) {
        var out = { featured: 0, notFeatured: 0, withdrawn: 0, pending: 0, total: titles.length };
        if ( !titles.length ) return Promise.resolve( out );
        var batches = [];
        for ( var i = 0; i < titles.length; i += 30 ) batches.push( titles.slice( i, i + 30 ) );
        return Promise.all( batches.map( function ( batch ) {
            return api.get( {
                action: 'query', titles: batch.join( '|' ),
                prop: 'revisions', rvprop: 'content', rvslots: 'main',
                format: 'json', formatversion: 2
            } );
        } ) ).then( function ( results ) {
            results.forEach( function ( r ) {
                ( r && r.query && r.query.pages || [] ).forEach( function ( p ) {
                    if ( p.missing ) { out.pending++; return; }
                    var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots.main.content ) || '';
                    if ( /\{\{\s*Withdraw\s*[}|]/i.test( wt ) || /\{\{\s*FPX\s*[}|]/i.test( wt ) || /\{\{\s*FPD\s*[}|]/i.test( wt ) ) {
                        out.withdrawn++;
                        return;
                    }
                    // First heading line decides: ", featured" / ", not featured" suffix
                    var heading = wt.match( /^={2,4}\s*[^\n=]+={2,4}/m );
                    var head = heading ? heading[ 0 ] : '';
                    if ( /,\s*featured\s*=/i.test( head ) ) out.featured++;
                    else if ( /,\s*not\s+featured\s*=/i.test( head ) ) out.notFeatured++;
                    else if ( /\{\{\s*FPC-results-reviewed\b[^}]*featured\s*=\s*yes/i.test( wt ) ) out.featured++;
                    else if ( /\{\{\s*FPC-results-reviewed\b[^}]*featured\s*=\s*no/i.test( wt ) ) out.notFeatured++;
                    else out.pending++;
                } );
            } );
            return out;
        } );
    }

    function renderStatsPill( pill, states, voteCount, since ) {
        var closed = states.featured + states.notFeatured + states.withdrawn;
        var pct = closed > 0 ? Math.round( states.featured / closed * 100 ) : null;
        var label = '📊 ' + states.featured + '/' + closed + ' featured';
        if ( pct !== null ) label += ' (' + pct + '%)';
        label += ' · ' + voteCount + ' votes';
        pill.textContent = label;
        pill.title =
            'Your FPC activity since ' + since.toISOString().slice( 0, 10 ) + ':\n' +
            '• Nominations: ' + states.total + ' total\n' +
            '  – featured: ' + states.featured + '\n' +
            '  – not featured: ' + states.notFeatured + '\n' +
            '  – withdrawn/FPXed/FPDed: ' + states.withdrawn + '\n' +
            '  – still pending: ' + states.pending + '\n' +
            '• Votes on others’ noms: ' + voteCount + '\n' +
            ( pct !== null ? '• Success rate among closed: ' + pct + '%\n' : '' );
    }

    function loadWhitelist( api ) {
        whitelistRequested = true;
        api.get( {
            action: 'query',
            titles: WHITELIST_PAGE,
            prop: 'revisions',
            rvprop: 'content',
            rvslots: 'main',
            format: 'json',
            formatversion: 2
        } ).done( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            if ( !p.revisions || !p.revisions.length ) {
                whitelist = {};
                whitelistLoaded = true;
                return;
            }
            try {
                whitelist = JSON.parse( p.revisions[ 0 ].slots.main.content ) || {};
            } catch ( e ) {
                whitelist = {};
            }
            whitelistLoaded = true;
        } ).fail( function () {
            whitelist = {};
            whitelistLoaded = true;
            // What the page holds is not known, so it is not written over.
            whitelistUnread = true;
        } );
    }

    /**
     * The whitelist, read before any voter is checked.
     *
     * saveWhitelist writes the whole page from what is in memory, so a check
     * made before the page was read would save the few voters it looked up
     * over everything the page held. waitForWhitelist gives up after five
     * seconds and lets that happen; archiveReady waits here instead, longer,
     * and checks nobody when the page does not come.
     *
     * @param {Object} api
     * @return {Promise} Rejected when the page was not read in time
     */
    function ensureWhitelist( api ) {
        if ( !whitelistRequested ) loadWhitelist( api );
        return new Promise( function ( resolve, reject ) {
            var waited = 0;
            ( function poll() {
                if ( whitelistLoaded && !whitelistUnread ) return resolve();
                if ( whitelistUnread || ( waited += 100 ) > 30000 ) {
                    return reject( new Error( WHITELIST_PAGE + ' could not be read; no voter was checked' ) );
                }
                setTimeout( poll, 100 );
            }() );
        } );
    }

    function saveWhitelist( api ) {
        // A page that could not be read would be replaced by the few voters
        // looked up since.
        if ( !whitelistDirty || whitelistUnread ) return Promise.resolve();
        // Clear the dirty flag BEFORE the API call so concurrent writes to
        // `whitelist` during the network round-trip flip it back to true and
        // trigger a follow-up save. Setting it after the response means any
        // entry added in that window is lost (regression observed pre-fix).
        whitelistDirty = false;
        var text = JSON.stringify( whitelist, null, 2 );
        return api.postWithToken( 'csrf', {
            action: 'edit',
            title: WHITELIST_PAGE,
            text: text,
            summary: 'Update FPC eligibility whitelist (via fpc-archiver.js)',
            contentmodel: 'json',
            assert: 'user',
            formatversion: 2
        } ).fail( function () { whitelistDirty = true; } );
    }

    function isIp( name ) {
        // IPv4 or IPv6
        return /^\d{1,3}(\.\d{1,3}){3}$/.test( name ) ||
            /^[0-9a-f:]+:[0-9a-f:]+$/i.test( name );
    }

    // ─── Voting eligibility ─────────────────────────────────────────────────
    // Until November 2026 this read an account's whole edit count and its
    // age on the day of the close. Both err the same way. The count took in
    // the user and talk pages the rule leaves out, and an account that only
    // reached a hundred edits after voting looked eligible by the time its
    // vote was counted: one account cast 13 votes in August 2026 before it
    // had a hundred edits outside user and talk pages, and every one of them
    // counted. A vote now counts when the account met the rule at the moment
    // it was cast.
    //
    // That moment does not change once it is known, so the whitelist keeps it
    // as eligibleSince and no longer expires. Entries written before, which
    // only say "eligible" as of some day, are looked up again once.

    /**
     * The namespaces whose edits count toward the hundred, every one that is
     * neither User nor a talk namespace. The rule says "excluding user and
     * talk pages" without saying whose talk pages, so all of them are left
     * out, User talk among them.
     *
     * @param {Object|null} formatted wgFormattedNamespaces, id -> name
     * @return {number[]}
     */
    function qualifyingNamespaces( formatted ) {
        var ids = Object.keys( formatted || {} ).map( Number ).filter( function ( n ) {
            return !isNaN( n ) && n >= 0 && n % 2 === 0 && n !== 2;
        } );
        return ( ids.length ? ids : QUALIFYING_NS_FALLBACK.slice() ).sort( function ( a, b ) { return a - b; } );
    }

    /**
     * When an account met the rule: ten days after it was registered and at
     * its hundredth live edit outside user and talk pages, whichever came
     * later. The API does not list deleted edits, and the rule asks for stable
     * ones, so those do not count either.
     *
     * @param {number|null} registered Registration time in ms, null for an
     *  account older than registration dates
     * @param {number[]} times Its qualifying edits in ms, oldest first
     * @return {number|null} null while it has fewer than a hundred
     */
    function eligibleSince( registered, times ) {
        if ( !times || times.length < ELIGIBLE_EDITS ) return null;
        var hundredth = times[ ELIGIBLE_EDITS - 1 ];
        return typeof registered === 'number' ?
            Math.max( hundredth, registered + ELIGIBLE_DAYS * DAY_MS ) : hundredth;
    }

    /**
     * Whether an account is busy and old enough at `at` for its votes to
     * count without looking up its edits. Accounts from before registration
     * dates have none, and with a thousand edits they qualify.
     *
     * @param {number} editcount
     * @param {number|null} registered ms
     * @param {number} at ms
     * @return {boolean}
     */
    function isLongStanding( editcount, registered, at ) {
        if ( !( editcount >= LONG_STANDING_EDITS ) ) return false;
        if ( typeof registered !== 'number' ) return true;
        return at - registered >= LONG_STANDING_DAYS * DAY_MS;
    }

    // How Commons administrators word a block for sock puppetry in the block
    // log: "Abusing multiple accounts", "[[COM:SOCK|Sockpuppetry]]", "Block
    // evasion", "Long-term abuse". Beyond-X-U and The NMI User were blocked
    // as "Abusing multiple accounts" on 30 October 2026, after they had voted
    // on 214 nominations between them.
    var SOCK_BLOCK_RE = /multiple accounts|sock\s*-?\s*pupp|block[ -]evasion|evad(?:e|es|ed|ing)\s+(?:a\s+|the\s+|their\s+)?block|long[- ]term abuse|\bLTA\b/i;

    /**
     * The sitewide block of a user from list=users&usprop=blockinfo when it
     * was given for sock puppetry, or null. A partial block, or a block for
     * anything else, says nothing about the votes the account cast before.
     *
     * @param {Object} u One user of list=users, formatversion 2
     * @return {Object|null} {by, at, reason}
     */
    function sockBlockOf( u ) {
        if ( !u || !u.blockid || u.blockpartial ) return null;
        var reason = String( u.blockreason || '' );
        if ( !SOCK_BLOCK_RE.test( reason ) ) return null;
        return { by: u.blockedby || '', at: u.blockedtimestamp || '', reason: reason };
    }

    function utcStamp( ms ) {
        return new Date( ms ).toISOString().slice( 0, 16 ).replace( 'T', ' ' ) + ' UTC';
    }

    /**
     * Why a vote does not count, or null when it does.
     *
     * `decision` marks the votes the closer has to decide on: those of an
     * account blocked for sock puppetry or globally locked. Whether the main
     * account of a sock puppeteer keeps its own votes was argued at
     * Commons talk:Featured picture candidates in November 2026 and not
     * settled, so they are shown and struck only on the closer's say.
     * Own nominations waive the age and edit rule, never the others.
     *
     * A reason about the voter says so when the voter is not the name the
     * signature shows: a name renamed since is judged as the account it
     * belongs to now, and an unsigned vote as whoever added it to the page
     * (attributeUnsigned).
     *
     * @param {Object} r A vote record ({signer, sigTime, late, byHistory})
     * @param {Object|null} facts What verifyEligibility found for its signer
     * @param {Object} [opts] {isNominator, afterResult, now}
     * @return {Object|null} {reason, decision}
     */
    function voteProblem( r, facts, opts ) {
        opts = opts || {};
        if ( r.late ) return { reason: 'vote added after the voting period (day 10 or later)' };
        if ( opts.afterResult ) return { reason: 'vote added after the result was posted' };
        if ( !r.signer ) return { reason: 'unsigned vote' };
        if ( !facts ) return { reason: 'unknown user', decision: true };
        var notes = [];
        if ( r.byHistory ) notes.push( 'unsigned, added by ' + r.signer );
        if ( facts.account && canonUser( facts.account ) !== canonUser( r.signer ) ) {
            notes.push( 'the account is now ' + facts.account );
        }
        function problem( reason, decision ) {
            reason += notes.length ? '; ' + notes.join( '; ' ) : '';
            return decision ? { reason: reason, decision: true } : { reason: reason };
        }
        if ( facts.ip ) return problem( 'IP voter (anonymous)' );
        if ( facts.missing ) return problem( 'user not found' );
        if ( facts.sock ) {
            return problem( 'account blocked for abusing multiple accounts' +
                ( facts.sock.by ? ' by ' + facts.sock.by : '' ) +
                ( facts.sock.at ? ' on ' + String( facts.sock.at ).slice( 0, 10 ) : '' ), true );
        }
        if ( facts.locked ) return problem( 'account globally locked', true );
        if ( opts.isNominator ) return null;
        var at = typeof r.sigTime === 'number' ? r.sigTime : ( opts.now || Date.now() );
        if ( isLongStanding( facts.editcount, facts.registration, at ) ) return null;
        if ( facts.eligibleSince === null ) {
            return problem( 'needs ' + ELIGIBLE_EDITS + ' edits outside user and talk pages, has ' +
                ( facts.qualifying || 0 ) );
        }
        if ( typeof facts.eligibleSince !== 'number' ) {
            return problem( 'eligibility could not be checked', true );
        }
        if ( at < facts.eligibleSince ) {
            return problem( 'not yet eligible when this vote was cast (eligible from ' +
                utcStamp( facts.eligibleSince ) + ')' );
        }
        return null;
    }

    // What the closer has learnt about each voter, for this page load.
    var voterFacts = {};
    var lockChecked = {};

    function formattedNamespaces() {
        return IS_BROWSER ? mw.config.get( 'wgFormattedNamespaces' ) : null;
    }

    // At most `limit` requests in flight. Opening the FPC page reads the
    // voters of sixty nominations at once, and a burst of usercontribs reads
    // was throttled with HTTP 429 when this was measured.
    function runLimited( tasks, limit ) {
        var i = 0;
        function worker() {
            if ( i >= tasks.length ) return Promise.resolve();
            var task = tasks[ i++ ];
            return Promise.resolve().then( task ).then( worker );
        }
        var workers = [];
        for ( var w = 0; w < Math.min( limit, tasks.length ); w++ ) workers.push( worker() );
        return Promise.all( workers );
    }

    // A name that was renamed is looked up, and kept in the whitelist, as the
    // account it is now (resolveRenamed).
    function lookupEligibleSince( key, api ) {
        var f = voterFacts[ key ];
        var account = f.account || key;
        return asPromise( api.get( {
            action: 'query',
            list: 'usercontribs',
            ucuser: account,
            ucdir: 'newer',
            uclimit: ELIGIBLE_EDITS,
            ucnamespace: qualifyingNamespaces( formattedNamespaces() ).join( '|' ),
            ucprop: 'timestamp',
            format: 'json',
            formatversion: 2
        } ) ).then( function ( res ) {
            var times = ( res && res.query && res.query.usercontribs || [] ).map( function ( c ) {
                return Date.parse( c.timestamp );
            } );
            f.qualifying = times.length;
            f.eligibleSince = eligibleSince( f.registration, times );
            if ( f.eligibleSince !== null ) {
                whitelist[ account ] = {
                    eligible: true,
                    eligibleSince: new Date( f.eligibleSince ).toISOString(),
                    editcount: f.editcount,
                    checkedAt: new Date().toISOString().slice( 0, 10 )
                };
                whitelistDirty = true;
            }
        } );
    }

    function lookupLock( key, api ) {
        return asPromise( api.get( {
            action: 'query',
            meta: 'globaluserinfo',
            guiuser: voterFacts[ key ].account || key,
            format: 'json',
            formatversion: 2
        } ) ).then( function ( res ) {
            var g = res && res.query && res.query.globaluserinfo;
            voterFacts[ key ].locked = !!( g && g.locked );
            lockChecked[ key ] = true;
        } );
    }

    /**
     * Where a renamed name went, from the rename log of Commons, which global
     * renames write to too. Of several renames of one name, the first at or
     * after `at`, the time of the vote, since the name was that account's when
     * it signed; with none after it, the last one before, since a signature
     * typed by hand can keep a name its account gave up. With no time, the
     * last one.
     *
     * @param {string} name
     * @param {number|undefined} at ms
     * @param {Object} api
     * @return {Promise<Object|null>} {name, at}
     */
    function renamedTo( name, at, api ) {
        return asPromise( api.get( {
            action: 'query',
            list: 'logevents',
            letype: 'renameuser',
            letitle: 'User:' + name,
            leprop: 'timestamp|details',
            lelimit: 50,
            format: 'json',
            formatversion: 2
        } ) ).then( function ( res ) {
            var moves = ( res && res.query && res.query.logevents || [] ).map( function ( e ) {
                var p = e.params || {};
                return { name: canonUser( p.newuser || p[ '4::newuser' ] || p[ '0' ] || '' ), at: Date.parse( e.timestamp ) };
            } ).filter( function ( e ) {
                return !!e.name && !isNaN( e.at );
            } ).sort( function ( a, b ) {
                return a.at - b.at;
            } );
            if ( typeof at !== 'number' ) return moves[ moves.length - 1 ] || null;
            return moves.filter( function ( e ) { return e.at >= at; } )[ 0 ] || moves[ moves.length - 1 ] || null;
        } );
    }

    /**
     * The account behind a name a vote was signed with, when no account has
     * that name now, or the one that has it was registered after the vote and
     * so did not cast it: the name was renamed since, and the vote is judged
     * as that account's. FPCBot reads templates and never asks who signed
     * them. B81161625 voted on four nominations from 29 November to
     * 1 December 2026 and was renamed Wi9 that afternoon; its votes were
     * struck as "user not found" while FPCBot counted them, its support of
     * its own nomination "Lighthouse with Bad Weather" among them.
     * Renames are followed one after the other, four at most.
     *
     * @param {string} key The name as signed, canonical
     * @param {number|undefined} at When it first voted here, ms
     * @param {Object} api
     * @return {Promise} Never rejected; replaces voterFacts[ key ] when found
     */
    function resolveRenamed( key, at, api ) {
        voterFacts[ key ].renameChecked = true;
        var hops = 0;
        function follow( name, since ) {
            return renamedTo( name, since, api ).then( function ( move ) {
                if ( !move ) return null;
                return asPromise( api.get( {
                    action: 'query',
                    list: 'users',
                    ususers: move.name,
                    usprop: 'editcount|registration|blockinfo',
                    format: 'json',
                    formatversion: 2
                } ) ).then( function ( res ) {
                    var u = res && res.query && res.query.users && res.query.users[ 0 ];
                    var gone = !u || !!u.missing || !!u.invalid,
                        reg = u && u.registration ? Date.parse( u.registration ) : null;
                    // Renamed again since, or the new name taken since by
                    // another account.
                    if ( gone || ( reg !== null && reg > move.at ) ) {
                        return ++hops < 4 ? follow( move.name, move.at ) : null;
                    }
                    return u;
                } );
            } );
        }
        return follow( key, at ).then( function ( u ) {
            if ( !u ) return;
            voterFacts[ key ] = {
                account: canonUser( u.name ),
                registration: u.registration ? Date.parse( u.registration ) : null,
                editcount: u.editcount || 0,
                sock: sockBlockOf( u ),
                renameChecked: true
            };
        } ).then( null, function () {} );
    }

    /**
     * What is known about each voter: registration, edit count, when they
     * met the voting rule, and a block for sock puppetry. With
     * `opts.checkLocks` also whether the account is locked globally, which
     * costs a request per voter and is asked for when one nomination is being
     * closed, not for the whole page.
     *
     * `eligible` and `reason` say whether a vote cast now would count. A vote
     * cast earlier is judged at its own time by voteProblem().
     *
     * A name that no account has now, or that an account registered after the
     * vote has, is followed through the rename log, and its facts are those of
     * the account it is now, named in `account` (resolveRenamed).
     *
     * @param {string[]} usernames
     * @param {Object} api
     * @param {Object} [opts] {firstVote: {user: ms}, checkLocks: boolean}
     * @return {Promise<Object>} canonical username -> facts
     */
    function verifyEligibility( usernames, api, opts ) {
        opts = opts || {};
        var firstVote = opts.firstVote || {};
        var now = Date.now();
        var out = {};
        var toQuery = [];
        ( usernames || [] ).forEach( function ( name ) {
            var key = canonUser( name );
            if ( !key || Object.prototype.hasOwnProperty.call( out, key ) ) return;
            if ( isIp( key ) ) {
                out[ key ] = { ip: true, eligible: false, reason: 'IP voter (anonymous)' };
                return;
            }
            out[ key ] = null;
            if ( !voterFacts[ key ] ) toQuery.push( key );
        } );
        var batches = [];
        for ( var i = 0; i < toQuery.length; i += 50 ) {
            batches.push( toQuery.slice( i, i + 50 ) );
        }
        return Promise.all( batches.map( function ( batch ) {
            return asPromise( api.get( {
                action: 'query',
                list: 'users',
                ususers: batch.join( '|' ),
                usprop: 'editcount|registration|blockinfo',
                format: 'json',
                formatversion: 2
            } ) );
        } ) ).then( function ( results ) {
            results.forEach( function ( res ) {
                ( res && res.query && res.query.users || [] ).forEach( function ( u ) {
                    voterFacts[ canonUser( u.name ) ] = ( u.missing || u.invalid ) ? { missing: true } : {
                        registration: u.registration ? Date.parse( u.registration ) : null,
                        editcount: u.editcount || 0,
                        sock: sockBlockOf( u )
                    };
                } );
            } );
            var renamed = Object.keys( out ).filter( function ( key ) {
                var f = voterFacts[ key ], at = firstVote[ key ];
                if ( out[ key ] || !f || f.account || f.renameChecked ) return false;
                return !!f.missing ||
                    ( typeof f.registration === 'number' && typeof at === 'number' && f.registration > at );
            } );
            return runLimited( renamed.map( function ( key ) {
                return function () { return resolveRenamed( key, firstVote[ key ], api ); };
            } ), 3 );
        } ).then( function () {
            var lookups = Object.keys( out ).filter( function ( key ) {
                var f = voterFacts[ key ];
                if ( out[ key ] || !f || f.missing || f.eligibleSince !== undefined ) return false;
                var cached = whitelist[ f.account || key ];
                if ( cached && cached.eligibleSince && !isNaN( Date.parse( cached.eligibleSince ) ) ) {
                    f.eligibleSince = Date.parse( cached.eligibleSince );
                    return false;
                }
                var at = typeof firstVote[ key ] === 'number' ? firstVote[ key ] : now;
                return !isLongStanding( f.editcount, f.registration, at );
            } );
            return runLimited( lookups.map( function ( key ) {
                return function () { return lookupEligibleSince( key, api ); };
            } ), 3 );
        } ).then( function () {
            if ( !opts.checkLocks ) return;
            return runLimited( Object.keys( out ).filter( function ( key ) {
                return !out[ key ] && voterFacts[ key ] && !voterFacts[ key ].missing && !lockChecked[ key ];
            } ).map( function ( key ) {
                return function () { return lookupLock( key, api ); };
            } ), 3 );
        } ).then( function () {
            Object.keys( out ).forEach( function ( key ) {
                if ( out[ key ] ) return;
                var f = voterFacts[ key ] || { missing: true };
                var problem = voteProblem( { signer: key, sigTime: now }, f, { now: now } );
                out[ key ] = {
                    account: f.account || null,
                    missing: !!f.missing,
                    registration: f.registration,
                    editcount: f.editcount,
                    eligibleSince: f.eligibleSince,
                    qualifying: f.qualifying,
                    sock: f.sock || null,
                    locked: f.locked,
                    eligible: !problem,
                    reason: problem ? problem.reason : ''
                };
            } );
            return out;
        } );
    }

    // The earliest signed vote of each voter, so a long-standing account is
    // judged at the oldest vote that has to be checked.
    function firstVoteTimes( records ) {
        var out = {};
        ( records || [] ).forEach( function ( r ) {
            if ( !r.signer || typeof r.sigTime !== 'number' ) return;
            var key = canonUser( r.signer );
            if ( !( key in out ) || r.sigTime < out[ key ] ) out[ key ] = r.sigTime;
        } );
        return out;
    }

    // The line of the result template, FPCBot's or a closer's, or null. A vote
    // below it was added after the nomination was counted: after day 9, or
    // after a rule of the fifth day had closed the voting, which the rules
    // treat the same way. One quoted inside a comment or struck is not it.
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

    /**
     * Sort the vote records of a nomination into those that count and those
     * that do not, with the reason for each, the same way for the badge, the
     * Close panel, the close itself and the Confirm panel, so none of them
     * can disagree with another about which votes count.
     *
     * @param {Object} entry {wikitext, uploader}
     * @param {Object[]} records From extractVoteRecords
     * @param {Object} facts From verifyEligibility
     * @param {Object} [opts] {keepFlagged: count the votes marked `decision`}
     * @return {Object} {valid: records, invalid: [{signer, reason, kind, decision, record}]}
     */
    function judgeRecords( entry, records, facts, opts ) {
        opts = opts || {};
        var resultLine = resultLineIndex( entry.wikitext );
        var nominator = entry.uploader;
        var now = opts.now || Date.now();
        var valid = [], invalid = [];
        ( records || [] ).forEach( function ( r ) {
            if ( r.kind === 'comment' ) return;
            var key = r.signer ? canonUser( r.signer ) : '';
            var f = key ? ( facts && facts[ key ] ) || null : null;
            // The account a renamed name is now, so that one person's votes
            // under two names are one vote (countOnePerPerson).
            r.account = f && f.account ? f.account : null;
            var problem = voteProblem( r, f, {
                isNominator: !!( nominator && key && norm( key ) === norm( nominator ) ),
                afterResult: resultLine !== null && r.lineIndex > resultLine,
                now: now
            } );
            if ( problem && problem.decision && opts.keepFlagged ) problem = null;
            r.invalid = problem ? problem.reason : null;
            r.decision = !!( problem && problem.decision );
            if ( problem ) {
                invalid.push( { signer: r.signer || '(anon)', reason: problem.reason, kind: r.kind,
                    decision: !!problem.decision, record: r } );
            } else {
                valid.push( r );
            }
        } );
        return { valid: valid, invalid: invalid };
    }

    // Both counts a panel can write once the voters are checked: with the
    // votes of blocked or locked accounts struck, and with them kept, as the
    // closer decides. Records stay in page order, since the last vote of a
    // person is the one that counts.
    function setCheckedTallies( entry, records, judged ) {
        entry.invalidVotes = judged.invalid;
        entry.filteredTally = countOnePerPerson( judged.valid );
        entry.filteredTallyKeep = countOnePerPerson( ( records || [] ).filter( function ( r ) {
            return r.kind !== 'comment' && ( !r.invalid || r.decision );
        } ) );
    }

    // One nomination's voters checked the way its close will check them,
    // locks included, so a panel can show the outcome before anything is
    // written.
    function checkNominationVoters( entry, api ) {
        if ( !entry.wikitext ) return Promise.reject( new Error( 'the nomination is not loaded' ) );
        var records = extractVoteRecords( entry.wikitext, entry.startDate, entry.isDelist ).records;
        return attributeUnsigned( entry, records, api ).then( function () {
            var voters = signersOf( records );
            return verifyEligibility( voters, api, { firstVote: firstVoteTimes( records ), checkLocks: true } );
        } ).then( function ( facts ) {
            var judged = judgeRecords( entry, records, facts );
            entry.voteRecords = records;
            setCheckedTallies( entry, records, judged );
            renderBadge( entry );
            return judged;
        } );
    }

    // Each name that signed a vote, once, in page order.
    function signersOf( records ) {
        var voters = [], seen = {};
        ( records || [] ).forEach( function ( r ) {
            if ( r.kind === 'comment' || !r.signer || seen[ r.signer ] ) return;
            seen[ r.signer ] = true;
            voters.push( r.signer );
        } );
        return voters;
    }

    /**
     * Who cast each unsigned vote, read from the history of the nomination:
     * the author of the edit that put it on the page, at the time of that
     * edit. FPCBot counts a vote whether or not it is signed; here a vote
     * counts when its voter may vote, and an unsigned one was struck without
     * finding out who that was. On "Tuman Oko complex, Samarkand" (November
     * 2026) IssamBarhoumi wrote {{S}} on one line and signed the next one,
     * in the same edit, and FPCBot's 12 supports were 11 here.
     *
     * The vote is found in each revision by its line: by the line up to forty
     * characters past the vote when more follows it, which a later change to
     * the end of the line does not lose, else by the whole line. It is
     * attributed only when no other line of the page reads the same, and
     * when the history shows it coming in once and staying: a line that was
     * on the page before, under another vote, or that was taken out and put
     * back, cannot say whose it is, and its vote stays unsigned. So does
     * every vote when the history cannot be read.
     *
     * @param {Object} entry {nomPage, wikitext, startDate}
     * @param {Object[]} records From extractVoteRecords; changed in place:
     *  signer, sigTime, late and byHistory
     * @param {Object} api
     * @return {Promise} Never rejected
     */
    function attributeUnsigned( entry, records, api ) {
        var lines = String( entry && entry.wikitext || '' ).split( /\n/ ).map( trimEnd ),
            unsigned = ( records || [] ).filter( function ( r ) {
                return r.kind !== 'comment' && !r.signer;
            } );
        if ( !unsigned.length || !entry.nomPage ) return Promise.resolve();
        function trimEnd( l ) {
            return String( l ).replace( /\s+$/, '' );
        }
        function startsWith( head ) {
            return function ( l ) { return l.indexOf( head ) === 0; };
        }
        function equals( whole ) {
            return function ( l ) { return trimEnd( l ) === whole; };
        }
        var wanted = unsigned.map( function ( r ) {
            var line = lines[ r.lineIndex ] || '',
                close = line.indexOf( '}}', r.tplStart ),
                head = close < 0 ? line : trimEnd( line.slice( 0, close + 2 + 40 ) ),
                test = head.length < line.length ? startsWith( head ) : equals( line );
            return lines.filter( test ).length === 1 ? { r: r, test: test } : null;
        } ).filter( Boolean );
        if ( !wanted.length ) return Promise.resolve();
        var deadline = entry.startDate ? entry.startDate.getTime() + VOTING_DAYS * DAY_MS : null;
        return readHistory( entry.nomPage, api ).then( function ( revs ) {
            wanted.forEach( function ( w ) {
                var added = [], before = false;
                revs.forEach( function ( v, i ) {
                    var here = v.text.split( /\n/ ).some( w.test );
                    if ( here && !before ) added.push( i );
                    before = here;
                } );
                var v = added.length === 1 ? revs[ added[ 0 ] ] : null;
                if ( !v || !before || !v.user || isNaN( v.at ) ) return;
                w.r.signer = canonUser( v.user );
                w.r.sigTime = v.at;
                w.r.late = deadline !== null && w.r.sigTime > deadline;
                w.r.byHistory = true;
            } );
        } ).then( null, function () {} );
    }

    // The revisions of a page, oldest first, with their text: five hundred
    // at most, fifty a request, which is as many as the API gives with text.
    function readHistory( title, api ) {
        var revs = [];
        function page( cont ) {
            var q = { action: 'query', prop: 'revisions', titles: title, rvprop: 'user|timestamp|content',
                rvslots: 'main', rvlimit: 50, rvdir: 'newer', format: 'json', formatversion: 2 };
            if ( cont ) q.rvcontinue = cont;
            return asPromise( api.get( q ) ).then( function ( res ) {
                var p = res && res.query && res.query.pages && res.query.pages[ 0 ];
                ( p && p.revisions || [] ).forEach( function ( v ) {
                    revs.push( {
                        user: v.userhidden ? '' : ( v.user || '' ),
                        at: Date.parse( v.timestamp ),
                        text: ( v.slots && v.slots.main && v.slots.main.content ) || ''
                    } );
                } );
                var next = res && res[ 'continue' ] && res[ 'continue' ].rvcontinue;
                return next && revs.length < 500 ? page( next ) : revs;
            } );
        }
        return page( null );
    }

    // ─── Under-reviewed queue (read-only triage) ────────────────────────────
    // Measured over 1575 closed nominations: 52 failed without a single oppose,
    // and 25 of those sat at 4-6 supports, 10% of ALL failures, with 13 just
    // one vote short. 68% of them received no further vote after day 5. They
    // were not rejected; nobody looked in time. This surfaces that state while
    // there is still room to act.
    //
    // Deliberately NEUTRAL and read-only: it lists every open nomination in
    // that state regardless of who nominated it, never singles out the running
    // user's own, and writes nothing anywhere. Filtering this to your own
    // nominations, or notifying voters from it, would be canvassing.
    var UNDER_REVIEWED_MIN_SUPPORT = 7; // FPC promotion threshold

    function underReviewedNoms() {
        return noms.filter( function ( n ) {
            if ( n.status !== 'loaded' || !n.tally ) return false;
            if ( n.isDelist ) return false;                        // asks for supports, a delisting has none
            if ( n.cancelled || n.unreviewed ) return false;      // already decided
            if ( typeof n.ageDays !== 'number' ) return false;
            if ( n.ageDays >= VOTING_DAYS ) return false;          // voting is over
            return n.tally.oppose === 0 && n.tally.support < UNDER_REVIEWED_MIN_SUPPORT;
        } ).sort( function ( a, b ) {
            return b.ageDays - a.ageDays;                          // least time left first
        } );
    }

    function renderUnderReviewed() {
        var host = document.querySelector( '.fpc-archiver-underreviewed' );
        if ( !host ) return;
        var list = underReviewedNoms();
        if ( !list.length ) { host.innerHTML = ''; return; }
        var linkFor = function ( p ) {
            if ( mw.util && mw.util.getUrl ) return mw.util.getUrl( p );
            return '/wiki/' + encodeURIComponent( p ).replace( /%3A/g, ':' ).replace( /%2F/g, '/' );
        };
        var rows = list.map( function ( n ) {
            var left = VOTING_DAYS - n.ageDays;
            var missing = UNDER_REVIEWED_MIN_SUPPORT - n.tally.support;
            var cls = 'fpc-archiver-ur-row' + ( left < 3 ? ' fpc-archiver-ur-urgent' : '' );
            return '<li class="' + cls + '"><a href="' + escapeAttr( linkFor( n.nomPage ) ) + '">' +
                escapeAttr( String( n.fileTitle || '' ).replace( /^File:/, '' ) ) + '</a>' +
                '<span class="fpc-archiver-ur-meta">' + n.tally.support + '/' + UNDER_REVIEWED_MIN_SUPPORT +
                ' · needs ' + missing + ' more · ' + left.toFixed( 1 ) + ' day' +
                ( left < 1.05 && left >= 0.95 ? '' : 's' ) + ' left</span></li>';
        } ).join( '' );
        host.innerHTML = '<details class="fpc-archiver-ur"><summary>👁 ' + list.length +
            ' nomination' + ( list.length === 1 ? '' : 's' ) + ' under-reviewed ' +
            '(no opposition, below ' + UNDER_REVIEWED_MIN_SUPPORT + ' supports)</summary>' +
            '<ul class="fpc-archiver-ur-list">' + rows + '</ul>' +
            '<div class="fpc-archiver-ur-note">Not a defect list, these simply have not been looked at enough yet. ' +
            'Shown for every nominator equally; this panel makes no edits.</div></details>';
    }

    function attachBulkBar( api ) {
        if ( !noms.length ) return;
        var bar = document.createElement( 'div' );
        bar.className = 'fpc-archiver-bulk';
        bar.innerHTML =
            '<b>FPC archiver:</b> ' +
            '<span class="fpc-archiver-bulk-summary">scanning…</span> ' +
            '<button type="button" class="fpc-archiver-auto-btn">Auto-close ready</button> ' +
            '<label><input type="checkbox" class="fpc-archiver-auto-dry" checked> Dry-run (preview only)</label>' +
            '<div class="fpc-archiver-underreviewed"></div>';
        var firstHead = noms[ 0 ].head;
        firstHead.parentNode.insertBefore( bar, firstHead );
        bar.querySelector( '.fpc-archiver-auto-btn' ).addEventListener( 'click', function () {
            var dry = bar.querySelector( '.fpc-archiver-auto-dry' ).checked;
            autoCloseReady( api, { dryRun: dry } );
        } );
    }


    // Boundary-aware, space-flexible key match. A plain substring test is wrong
    // for camera models: e.g. the key "X100S" is a substring of "GFX100S" and
    // would mislabel a Fujifilm GFX100S II (102 MP) as an X100S (16.3 MP).
    // We instead require the key to sit on word boundaries (not glued to an
    // adjacent letter/digit) and treat spaces in the key as optional, so
    // "GFX 100S II" still matches the EXIF model "GFX100S II" (no space).
    var _cameraKeyRe = {};

    // Classify the camera body type by Make + Model + EXIF context.
    function attachWidget( entry, api ) {
        var btn = document.createElement( 'button' );
        btn.type = 'button';
        btn.className = 'fpc-archiver-btn';
        btn.textContent = 'Close…';
        btn.title = 'Close FPC nomination: ' + entry.nomPage;
        btn.addEventListener( 'click', function ( e ) {
            e.preventDefault();
            openCloser( entry, api );
        } );
        var wrap = document.createElement( 'span' );
        wrap.className = 'fpc-archiver-wrap';
        // Hide initially; toggled visible only when the nom is ready to close.
        wrap.style.display = 'none';
        wrap.appendChild( btn );

        // Archive button, shown for noms that have already been closed (via
        // {{FPC-results-reviewed}}) but still sit in the candidate list because
        // FPCBot hasn't run yet. Click triggers our own post-close sequence.
        // Every step is idempotent so it is safe to fire even if the bot has
        // already done some of the work.
        var arcBtn = document.createElement( 'button' );
        arcBtn.type = 'button';
        arcBtn.className = 'fpc-archiver-btn fpc-archiver-btn-archive';
        arcBtn.textContent = '🗂 Archive';
        arcBtn.title = "Run FPCBot's post-close steps now (idempotent)";
        arcBtn.addEventListener( 'click', function ( e ) {
            e.preventDefault();
            openArchiver( entry, api );
        } );
        var arcWrap = document.createElement( 'span' );
        arcWrap.className = 'fpc-archiver-wrap fpc-archiver-wrap-archive';
        arcWrap.style.display = 'none';
        arcWrap.appendChild( arcBtn );

        // Confirm button, shown when the bot has written {{FPC-results-
        // unreviewed}} (its "Unconfirmed results: …" auto-close) but a human
        // reviewer hasn\'t signed off yet. Click converts the unreviewed
        // template into a signed {{FPC-results-reviewed}}, updates the
        // heading, and runs the full 9-step parking procedure, all in one
        // session, so the bot\'s tentative verdict becomes the final close.
        var confBtn = document.createElement( 'button' );
        confBtn.type = 'button';
        confBtn.className = 'fpc-archiver-btn fpc-archiver-btn-confirm';
        confBtn.textContent = '✓ Confirm & archive';
        confBtn.title = "Confirm FPCBot's auto-close (convert {{FPC-results-unreviewed}} to {{FPC-results-reviewed}} signed by you, then run the parking procedure)";
        confBtn.addEventListener( 'click', function ( e ) {
            e.preventDefault();
            openConfirmer( entry, api );
        } );
        var confWrap = document.createElement( 'span' );
        confWrap.className = 'fpc-archiver-wrap fpc-archiver-wrap-confirm';
        confWrap.style.display = 'none';
        confWrap.appendChild( confBtn );

        widgetsRow( entry.head ).appendChild( wrap );
        widgetsRow( entry.head ).appendChild( arcWrap );
        widgetsRow( entry.head ).appendChild( confWrap );
        entry.closeWrap = wrap;
        entry.archiveWrap = arcWrap;
        entry.confirmWrap = confWrap;
    }

    // Hide all action buttons (Close…, 🗂 Archive, ✓ Confirm & archive) for an
    // entry while its action panel is being shown. Stops the user from
    // re-triggering a flow that's already in progress (or queueing a second
    // panel underneath the active one). When the panel is dismissed or the
    // action finishes, the calling site re-runs renderBadge( entry ) which
    // restores the correct per-state visibility.
    function hideActionButtons( entry ) {
        if ( entry.closeWrap )   entry.closeWrap.style.display   = 'none';
        if ( entry.archiveWrap ) entry.archiveWrap.style.display = 'none';
        if ( entry.confirmWrap ) entry.confirmWrap.style.display = 'none';
    }

    // Mark an action (close / archive / confirm) as in progress so any other
    // code path that runs renderBadge while the post-close sequence is still
    // mid-flight (e.g. checkQuotaLimits clearing an overLimit flag on the
    // just-closed entry, or sub-steps inside postCloseActions) keeps the
    // heading buttons hidden instead of surfacing a fresh Archive button on
    // top of the panel that is already running the same work.
    function setActionInProgress( entry, on ) {
        entry.actionInProgress = !!on;
        if ( on ) hideActionButtons( entry );
    }

    function prefetchAll( api ) {
        // Phase 1: load every nom's wikitext + run tally.
        var loadPromises = noms.map( function ( entry ) {
            return loadNom( entry, api ).then( function () {
                renderBadge( entry );
                updateBulkSummary();
                return entry;
            } );
        } );
        // Phase 2: once all are loaded, verify voter eligibility across all noms
        // (batched in one or few API calls), then re-render badges with invalid counts.
        Promise.all( loadPromises ).then( function () {
            return waitForWhitelist();
        } ).then( function () {
            checkQuotaLimits();
            verifyAllVoters( api );
            runDiscussionAnalysis();
            detectAlreadyArchivedNoms( api );
        } );
    }

    // For every closed nom on the page, check whether its transclusion is
    // still in candidate list. If NOT, the post-close sequence already ran
    // (in this session or a previous one), so mark entry.archived and
    // re-render so the Archive button doesn't surface for noms whose work
    // is already done. One API call shared across all entries on the page.
    function detectAlreadyArchivedNoms( api ) {
        var closedNoms = noms.filter( function ( e ) {
            return e.alreadyClosed && e.wikitext &&
                /\{\{\s*FPC-results-reviewed\b/i.test( e.wikitext );
        } );
        if ( !closedNoms.length ) return;
        readWikitext( FPC.CANDIDATE_LIST_PAGE, api ).then( function ( page ) {
            if ( !page.exists ) return;
            closedNoms.forEach( function ( entry ) {
                var pattern = new RegExp( wikipattern( entry.nomPage ) );
                if ( !pattern.test( page.text ) ) {
                    entry.archived = true;
                    renderBadge( entry );
                }
            } );
        } ).catch( function () { /* network error, leave the button visible */ } );
    }

    // ─── Discussion-pattern analysis ─────────────────────────────────────────
    // Detect signals derived from real long-discussed FPCs:
    //  - first-time nominator (encouraging context)
    //  - unresolved conditional supports ("I'll support when …")
    //  - unresolved license/copyright/FoP questions
    //  - political/off-topic oppose votes (rule: vote on the image, not politics)
    function runDiscussionAnalysis() {
        noms.forEach( function ( entry ) {
            if ( entry.status !== 'loaded' || entry.alreadyClosed || entry.cancelled ) return;
            var wt = entry.wikitext;
            entry.discussion = {
                firstNom: isFirstNomination( wt ),
                conditional: findConditionalSupports( wt ),
                licenseQ: findUnresolvedLicenseQuestion( wt ),
                politicalOpposes: findPoliticalOpposes( wt )
            };
            renderDiscussionPills( entry );
        } );
    }

    function isFirstNomination( wt ) {
        return /\b(first|primera|first-?time|première)\s+(?:FPC\s+)?nomination\b/i.test( wt ) ||
            /\bmy\s+first\s+nomination\b/i.test( wt ) ||
            /перва[яй]\s+номинаци/i.test( wt );
    }

    function findConditionalSupports( wt ) {
        var out = [];
        wt.split( /\n/ ).forEach( function ( line ) {
            // Accept the strength-word prefix the main vote gate does
            // ("*weak {{support}}" etc.) so "I'll weak support when…" patterns
            // are picked up.
            if ( !/^[*#]+\s*(?:(?:very\s+)?(?:weak|strong)\s+)?\{\{\s*(s|sup|support|(?:weak|strong)\s*support)\b/i.test( line.trim() ) ) return;
            // Look for "(I'll|will|would) support (when|if|after|once)"
            if ( /(?:i['’]?ll|will|would|going\s+to|wish\s+to|happy\s+to)\s+(?:then\s+)?support\s+(when|if|after|once)\b/i.test( line ) ||
                 /support\s+(?:will|would)\s+follow\s+(?:when|if|after|once)\b/i.test( line ) ) {
                out.push( line );
            }
        } );
        return out;
    }

    function findUnresolvedLicenseQuestion( wt ) {
        return /\{\{\s*(\?|question)\s*\}\}[^\n]*\b(licens|copyright|FoP|freedom of panorama|permission|authorship|derivative|origin|public\s+domain)\b/i.test( wt );
    }

    function findPoliticalOpposes( wt ) {
        var politicalKW = /\b(war|propaganda|regime|terror|aggress|russia(n)?\s+aggress|ukraine|israel|palest|hitler|trump|putin|nazi|fascis|communism|genocide|invasion|invader|murder)/i;
        var imageKW = /\b(sharp|soft|blur|focus|composi|light|expos|noise|grain|colou?r|saturat|contrast|highlight|shadow|wb|white\s*balance|horizon|tilt|frame|crop|fring|chromat|vignett|subject|perspectiv|DoF|depth\s+of\s+field|JPEG|artifact|resolution|megapix|detail|clarity|fov|tonal)/i;
        var lines = wt.split( /\n/ );
        var found = [];
        lines.forEach( function ( line ) {
            var trimmed = line.trim();
            if ( !/^[*#]+\s*(?:(?:very\s+)?(?:weak|strong)\s+)?\{\{\s*(o|opp|oppose|(?:very\s+)?(?:weak|strong)\s*o(?:ppose)?)\b/i.test( trimmed ) ) return;
            if ( politicalKW.test( line ) && !imageKW.test( line ) ) {
                found.push( line );
            }
        } );
        return found;
    }

    function renderDiscussionPills( entry ) {
        var row = widgetsRow( entry.head );
        // Clean previous discussion pills
        row.querySelectorAll( '.fpc-archiver-disc' ).forEach( function ( el ) { el.remove(); } );
        var d = entry.discussion;
        if ( !d ) return;
        if ( d.firstNom ) addPill( row, '✨ first-time nominator', 'first nomination by this user, be encouraging in feedback', 'first' );
        if ( d.conditional.length ) addPill( row, '⏳ ' + d.conditional.length + ' conditional support' + ( d.conditional.length > 1 ? 's' : '' ),
            'Some voters wrote "I will support when …". The nominator should act on these:\n' + d.conditional.map( function ( l ) { return '• ' + l.slice( 0, 180 ); } ).join( '\n' ), 'cond' );
        if ( d.licenseQ ) addPill( row, '⚖ unresolved license question',
            'A {{question}} about license, copyright, or Freedom of Panorama is present. Verify it was answered before closing.', 'lic' );
        if ( d.politicalOpposes.length ) addPill( row, '🚫 ' + d.politicalOpposes.length + ' off-topic oppose' + ( d.politicalOpposes.length > 1 ? 's' : '' ),
            'Vote(s) cite political/subject reasons without addressing image quality (per FPC rules, evaluate the image, not politics):\n' +
            d.politicalOpposes.map( function ( l ) { return '• ' + l.slice( 0, 200 ); } ).join( '\n' ), 'pol' );
    }

    function addPill( row, text, title, kind ) {
        var p = document.createElement( 'span' );
        p.className = 'fpc-archiver-disc fpc-archiver-disc-' + kind;
        p.textContent = text;
        p.title = title;
        row.appendChild( p );
    }









    // Help-icon, small ⓘ rendered with a native title tooltip explaining the
    // adjacent metric. Plain text only (native tooltip can't render HTML) so
    // the help strings are written as simple sentences.
    // Per-check explanation of the underlying methodology, what data source,
    // formula, threshold, and limitation each readiness check uses. Returns
    // empty string for unrecognised names (the ⓘ icon then renders nothing,
    // i.e. no tooltip, graceful degradation for checks we haven't documented
    // yet). Lookups are exact first, then loose prefix on the static table.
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
        // Position next to the icon, but flip to the left edge if the
        // tooltip would overflow the viewport on the right.
        var r = target.getBoundingClientRect();
        var top = r.bottom + window.scrollY + 6;
        var left = r.left + window.scrollX;
        // Allow auto-sizing first, then clamp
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
    // Delegated listeners, work for any .fpc-help icon added now or later
    // (EXIF aside, check panel, etc.) without per-icon binding. Guarded twice
    // over: the test runner has no document, and the file used to return early
    // on non-FPC pages, so binding these anywhere else would be a new
    // behaviour, three document-level listeners on every Commons page, on a
    // selector fpc-voter.js also listens for.
    if ( IS_BROWSER && isFpcPage ) {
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
        // The ampersand first. Left alone, a file name holding "&amp;" came
        // back from an option's value as "&", so it no longer matched itself.
        return String( s || '' ).replace( /&/g, '&amp;' ).replace( /"/g, '&quot;' )
            .replace( /</g, '&lt;' ).replace( />/g, '&gt;' );
    }

    function checkQuotaLimits() {
        // Rule 11: "Only two active nominations by the same user [...] are allowed".
        // ACTIVE = not closed (no reviewed) AND not awaiting review (no unreviewed)
        //        AND not cancelled (no Withdraw/FPX/FPD).
        // A nom with {{FPC-results-unreviewed}} is finished from the voting
        // perspective and shouldn't count against the user's quota.
        // The nominator is detected as the LAST [[User:X]] before the first UTC
        // timestamp (entry.uploader), which is the signer of the nomination,
        // distinct from the author/creator of the photo.
        // Clear any previous overLimit state so re-runs (after a close) start
        // from a clean slate and previously-flagged noms get the pill removed
        // when the nominator drops back under the limit.
        var changed = [];
        noms.forEach( function ( entry ) {
            if ( entry.overLimit ) {
                entry.overLimit = false;
                entry.overLimitInfo = null;
                changed.push( entry );
            }
        } );
        // Dedupe by nomPage first: when the main FPC page transcludes both
        // the candidate list AND the daily logs, the same nom can appear
        // twice in the DOM. Without this we'd double-count it against the
        // nominator's quota.
        var seenNomPage = {};
        var byNominator = {};
        noms.forEach( function ( entry ) {
            if ( entry.status !== 'loaded' ) return;
            if ( entry.alreadyClosed || entry.unreviewed || entry.cancelled ) return;
            // "Active" per the rule means "under review and NOT yet closed", so a
            // nomination whose 9-day voting period is already up (its verdict has
            // resolved past "leave open", speedy promote/decline or time-out)
            // is effectively finished and must NOT count against the quota.
            if ( entry.verdict && entry.verdict.result !== 'leave open' ) return;
            if ( !entry.nomPage || seenNomPage[ entry.nomPage ] ) return;
            seenNomPage[ entry.nomPage ] = true;
            var nom = norm( entry.uploader );
            if ( !nom ) return;
            // Delist nominations have their OWN quota of two. The rules page is
            // explicit: "Only two active delisting nominations per user, which
            // is in addition to the limit of two active regular nominations."
            // Pooling them meant a user with two regular nominations plus one
            // delisting got the ⚠ over-limit pill, and the panel offered a
            // one-click {{FPD}} on a perfectly legal nomination.
            var bucket = nom + ( /\/removal\//i.test( entry.nomPage || '' ) ? '|delist' : '|regular' );
            ( byNominator[ bucket ] = byNominator[ bucket ] || [] ).push( entry );
        } );
        Object.keys( byNominator ).forEach( function ( nom ) {
            var list = byNominator[ nom ];
            if ( list.length <= 2 ) return;
            list.sort( function ( a, b ) {
                return ( a.startDate ? a.startDate.getTime() : 0 ) - ( b.startDate ? b.startDate.getTime() : 0 );
            } );
            list.slice( 2 ).forEach( function ( entry, i ) {
                entry.overLimit = true;
                entry.overLimitInfo = {
                    nominator: entry.uploader,
                    totalActive: list.length,
                    siblings: list.map( function ( n ) { return n.fileTitle; } ),
                    // The two genuinely-active nominations that fill the quota (the
                    // oldest two), shown as links when the pill is clicked.
                    activeSiblings: list.slice( 0, 2 ).map( function ( n ) {
                        return { fileTitle: n.fileTitle, nomPage: n.nomPage };
                    } )
                };
                // Rule 11 doesn't authorise immediate closing, the remedy is
                // {{FPD}} + 24h, normally after the nominator gets a chance to
                // withdraw one of their other noms. We expose this as a pill
                // only; the Close button stays hidden until the regular voting
                // period expires (or some other actionable rule fires).
                changed.push( entry );
            } );
        } );
        // Re-render every entry whose overLimit state changed (added or
        // cleared) so the ⚠ pill appears or disappears in place.
        var seen = {};
        changed.forEach( function ( entry ) {
            if ( !entry.nomPage || seen[ entry.nomPage ] ) return;
            seen[ entry.nomPage ] = true;
            renderBadge( entry );
        } );
    }

    // Click on the "⚠ over 2-nom limit" pill. Show the nominator's two genuinely-
    // active nominations (as links) plus the over-limit close action.
    function toggleOverLimitPanel( entry, pillEl ) {
        var host = pillEl.parentNode;
        var existing = host.querySelector( '.fpc-archiver-ol-panel' );
        if ( existing ) { existing.remove(); return; }
        var info = entry.overLimitInfo || {};
        var actives = info.activeSiblings || [];
        var linkFor = function ( nomPage ) {
            if ( mw.util && mw.util.getUrl ) return mw.util.getUrl( nomPage );
            return '/wiki/' + encodeURIComponent( nomPage ).replace( /%3A/g, ':' ).replace( /%2F/g, '/' );
        };
        var html = '<div class="fpc-archiver-ol-h">⚠ ' + escapeAttr( info.nominator || entry.uploader || 'This user' ) +
            ' has ' + ( info.totalActive || '3+' ) + ' active nominations, the limit is two.</div>';
        if ( actives.length ) {
            html += '<div class="fpc-archiver-ol-sub">The two active nominations counting toward the limit (not withdrawn, not awaiting review, not expired):</div>' +
                '<ul class="fpc-archiver-ol-list">' + actives.map( function ( s ) {
                    return '<li><a href="' + escapeAttr( linkFor( s.nomPage ) ) + '" target="_blank" rel="noopener">' + escapeAttr( s.fileTitle ) + '</a></li>';
                } ).join( '' ) + '</ul>';
        }
        html += '<div class="fpc-archiver-ol-note">This nomination is the excess. The remedy is {{FPD}} with a 24h grace period, so the nominator can withdraw one of the two above first. FPCBot removes it after 24h unless resolved.</div>' +
            '<div class="fpc-archiver-ol-actions">' +
                '<button type="button" class="fpc-archiver-ol-fpd">Close as over-limit ({{FPD}})</button>' +
                '<button type="button" class="fpc-archiver-ol-x">Dismiss</button>' +
            '</div>';
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-archiver-ol-panel';
        panel.innerHTML = html;
        host.insertBefore( panel, pillEl.nextSibling );
        panel.querySelector( '.fpc-archiver-ol-x' ).addEventListener( 'click', function () { panel.remove(); } );
        panel.querySelector( '.fpc-archiver-ol-fpd' ).addEventListener( 'click', function () { closeOverLimitFPD( entry, this, panel ); } );
    }

    // Insert {{FPD|…over the limit…}} on the excess nomination. One conflict-safe
    // edit, signed by the clicking user; never automatic.
    function closeOverLimitFPD( entry, btn, panel ) {
        if ( !entry || !entry.nomPage ) return;
        var info = entry.overLimitInfo || {};
        var nominator = info.nominator || entry.uploader || 'the nominator';
        if ( !window.confirm(
            'Flag this nomination as over the two-nomination limit?\n\n' +
            nominator + ' has ' + ( info.totalActive || '3+' ) + ' active nominations (limit 2).\n\n' +
            'This adds {{FPD}} to:\n' + entry.nomPage + '\n\n' +
            'FPCBot removes it in 24 h unless the nominator withdraws one of their other open nominations first. One edit, signed by you.'
        ) ) return;
        if ( btn ) { btn.disabled = true; btn.textContent = 'Submitting…'; }
        var restore = function () { if ( btn ) { btn.disabled = false; btn.textContent = 'Close as over-limit ({{FPD}})'; } };
        var api = new mw.Api();
        api.get( {
            action: 'query', prop: 'revisions', rvprop: 'content|timestamp', rvslots: 'main',
            titles: entry.nomPage, format: 'json', formatversion: 2, curtimestamp: 1
        } ).then( function ( r ) {
            var p = r && r.query && r.query.pages && r.query.pages[ 0 ];
            var rev = p && p.revisions && p.revisions[ 0 ];
            var wt = rev && rev.slots && rev.slots.main && rev.slots.main.content;
            if ( !wt ) { mw.notify( 'Could not read the nomination text.', { type: 'error' } ); restore(); return; }
            if ( /\{\{\s*FP[DX]\s*[|}]/i.test( wt ) ) { mw.notify( 'This nomination already has {{FPD}}/{{FPX}}.', { type: 'info' } ); if ( panel ) panel.remove(); return; }
            var fpd = '\n* {{FPD|Over the limit of two active nominations ([[COM:FPC]] rule 11). Please withdraw one of your other open nominations first. --~~~~}}';
            var newText = wt.replace( /\s*$/, '' ) + fpd + '\n';
            api.postWithToken( 'csrf', {
                action: 'edit', title: entry.nomPage, text: newText,
                summary: 'Over the limit of two active nominations ([[COM:FPC]] rule 11): {{FPD}}, 24h grace, via [[User:Wilfredor/fpc-archiver.js|fpc-archiver.js]]',
                basetimestamp: rev.timestamp, starttimestamp: r.curtimestamp, nocreate: 1, assert: 'user'
            } ).done( function ( res ) {
                if ( res && res.edit && res.edit.result === 'Success' ) {
                    entry.wikitext = newText;
                    entry.cancelled = 'FPDed';
                    mw.notify( '{{FPD}} added, FPCBot will remove it in 24 h unless resolved.', { type: 'success' } );
                    if ( panel ) panel.remove();
                    renderBadge( entry );
                    checkQuotaLimits();
                } else {
                    mw.notify( 'Edit failed: ' + ( res && res.edit && res.edit.info || 'unknown' ), { type: 'error' } );
                    restore();
                }
            } ).fail( function ( code, e ) {
                mw.notify( 'Edit failed: ' + ( code || ( e && e.error && e.error.info ) || 'network' ), { type: 'error' } );
                restore();
            } );
        }, function () { mw.notify( 'Could not read the nomination text.', { type: 'error' } ); restore(); } );
    }

    function waitForWhitelist() {
        return new Promise( function ( resolve ) {
            if ( whitelistLoaded ) return resolve();
            var iv = setInterval( function () {
                if ( whitelistLoaded ) { clearInterval( iv ); resolve(); }
            }, 100 );
            setTimeout( function () { clearInterval( iv ); resolve(); }, 5000 );
        } );
    }

    function verifyAllVoters( api ) {
        // Collect unique voters across all open noms (skip already-closed).
        var open = noms.filter( function ( entry ) {
            return entry.status === 'loaded' && !entry.alreadyClosed;
        } );
        open.forEach( function ( entry ) {
            entry.voteRecords = extractVoteRecords( entry.wikitext, entry.startDate, entry.isDelist ).records;
        } );
        // Who cast an unsigned vote is read first, so that it is checked
        // with the others (attributeUnsigned). A history is read only for a
        // nomination with an unsigned vote, three at a time like the edits.
        runLimited( open.map( function ( entry ) {
            return function () { return attributeUnsigned( entry, entry.voteRecords, api ); };
        } ), 3 ).then( null, function ( e ) {
            console.warn( '[fpc-archiver] reading who cast the unsigned votes failed:', e );
        } ).then( function () {
            checkAllVoters( api );
        } );
    }

    function checkAllVoters( api ) {
        var voters = [];
        var seen = {};
        noms.forEach( function ( entry ) {
            if ( !entry.voteRecords || entry.status !== 'loaded' || entry.alreadyClosed ) return;
            entry.voteRecords.forEach( function ( r ) {
                if ( r.kind === 'comment' ) return;
                if ( !r.signer || seen[ r.signer ] ) return;
                seen[ r.signer ] = true;
                voters.push( r.signer );
            } );
        } );
        if ( !voters.length ) return;
        var allRecords = [];
        noms.forEach( function ( entry ) {
            if ( entry.voteRecords ) allRecords = allRecords.concat( entry.voteRecords );
        } );
        var voterCheckPromise = verifyEligibility( voters, api, { firstVote: firstVoteTimes( allRecords ) } );
        voterCheckPromise.catch( function ( e ) {
            console.warn( '[fpc-archiver] voter eligibility check failed:', e );
        } );
        voterCheckPromise.then( function ( facts ) {
            // For each nom, compute filtered tally + invalid list. The
            // records keep their verdict too (r.invalid): the close panel
            // counts each version of a nomination with alternatives from them.
            noms.forEach( function ( entry ) {
                if ( !entry.voteRecords ) return;
                setCheckedTallies( entry, entry.voteRecords, judgeRecords( entry, entry.voteRecords, facts ) );
                renderBadge( entry );
            } );
            updateBulkSummary();
        } );
    }

    function loadNom( entry, api ) {
        if ( entry.wikitext ) return Promise.resolve( entry );
        entry.status = 'loading';
        // Fetch the CURRENT (latest) revision so we count all the votes that
        // have accumulated. The nomination start time is recovered separately
        // from the earliest UTC signature inside that wikitext, which always
        // includes the nominator's original signature.
        return api.get( {
            action: 'query',
            titles: entry.nomPage,
            prop: 'revisions',
            rvprop: 'content|timestamp',
            rvslots: 'main',
            format: 'json',
            formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            if ( !p.revisions || !p.revisions.length ) {
                entry.status = 'missing';
                return entry;
            }
            entry.wikitext = p.revisions[ 0 ].slots.main.content;
            entry.lastRevTime = p.revisions[ 0 ].timestamp;
            analyse( entry );
            entry.status = 'loaded';
            return entry;
        } ).catch( function () {
            entry.status = 'error';
            return entry;
        } );
    }

    function analyse( entry ) {
        var wt = entry.wikitext;
        entry.startDate = nominationStartDate( wt );
        entry.tally = tallyVotes( wt, entry.startDate, entry.isDelist );
        entry.uploader = detectUploader( wt );
        entry.ageDays = entry.startDate ? ( Date.now() - entry.startDate.getTime() ) / 86400000 : null;
        entry.lastEditDate = entry.lastRevTime ? new Date( entry.lastRevTime ) : entry.startDate;
        entry.cancelled = detectCancellation( wt, entry.tally.support );
        entry.imageCount = estimateImageCount( wt );
        // Thumbnails included, which estimateImageCount leaves out and which
        // is how most alternatives are posted.
        entry.hasAlternatives = !entry.isSet && detectAlternativeFiles( wt ).length > 1;
        entry.gallery = detectGallery( wt );
        // Distinguish bot-added "unreviewed" (awaiting human confirm) from finalized "reviewed".
        // A delisting has result templates of its own, FPC-delist-results-…,
        // and looking only for the others left a closed one looking open.
        var results = entry.isDelist ? 'FPC-delist-results-' : 'FPC-results-';
        entry.unreviewed = findResultTemplate( wt, results + 'unreviewed' );
        entry.reviewed = findResultTemplate( wt, results + 'reviewed' );
        entry.delistAndReplace = !!entry.isDelist && ( entry.imageCount > 1 || hasDelistAndReplaceVote( wt ) );
        entry.alreadyClosed = !!entry.reviewed; // only 'reviewed' counts as final close
        entry.verdict = computeVerdict( entry );
    }


    // Returns a single best-guess gallery path (string after
    // "Commons:Featured pictures/") given the file's categories. Optionally
    // takes a list of EXIF / wikitext signals already known to the caller.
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

    function findResultTemplate( wt, name ) {
        // Brace-balanced match for {{<name>|...}} returning { start, end, params:{key:value} }.
        var pattern = new RegExp( '\\{\\{\\s*' + name + '\\b', 'i' );
        var m = pattern.exec( wt );
        if ( !m ) return null;
        var i = m.index;
        var depth = 0;
        var j = i;
        while ( j < wt.length ) {
            if ( wt.substr( j, 2 ) === '{{' ) { depth++; j += 2; continue; }
            if ( wt.substr( j, 2 ) === '}}' ) {
                depth--;
                j += 2;
                if ( depth === 0 ) break;
                continue;
            }
            j++;
        }
        if ( depth !== 0 ) return null;
        var raw = wt.substring( i, j );
        var inside = raw.replace( /^\{\{\s*[^|}]+\|?/, '' ).replace( /\}\}$/, '' );
        var params = {};
        var parts = splitTopPipes( inside );
        parts.forEach( function ( part ) {
            var eq = part.indexOf( '=' );
            if ( eq < 0 ) return;
            var k = part.slice( 0, eq ).trim().toLowerCase();
            var v = part.slice( eq + 1 ).trim();
            params[ k ] = v;
        } );
        return { start: i, end: j, raw: raw, params: params };
    }

    function splitTopPipes( s ) {
        var parts = [];
        var buf = '';
        var brace = 0;
        var bracket = 0;
        for ( var k = 0; k < s.length; k++ ) {
            var two = s.substr( k, 2 );
            if ( two === '{{' ) { brace++; buf += two; k++; continue; }
            if ( two === '}}' ) { if ( brace > 0 ) brace--; buf += two; k++; continue; }
            if ( two === '[[' ) { bracket++; buf += two; k++; continue; }
            if ( two === ']]' ) { if ( bracket > 0 ) bracket--; buf += two; k++; continue; }
            if ( s[ k ] === '|' && brace === 0 && bracket === 0 ) {
                parts.push( buf );
                buf = '';
                continue;
            }
            buf += s[ k ];
        }
        parts.push( buf );
        return parts;
    }

    // True when offset `idx` sits inside a <s>/<del>/<strike> span. Lets the
    // caller ask "is THIS template struck?" rather than "does the line contain
    // a strike tag anywhere?", which is not the same question.
    function isStruckAt( s, idx ) {
        var re = /<\s*(\/?)\s*(?:s|del|strike)\s*>/gi;
        var depth = 0, m;
        while ( ( m = re.exec( s ) ) !== null ) {
            if ( m.index >= idx ) break;
            depth += m[ 1 ] ? -1 : 1;
        }
        return depth > 0;
    }

    // True when offset `idx` sits inside <nowiki>, <code> or <pre>. A template
    // written there is being shown, not cast: "vote with <code>{{Support}}</code>"
    // is instructions, not a support. Same shape as isStruckAt so both questions
    // are asked about a position rather than about the whole line.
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

    // What a vote record is called on screen. A delisting's records carry the
    // kinds of a nomination (see classifyTemplate), named here for what they are.
    function kindWord( entry, kind ) {
        if ( !entry || !entry.isDelist ) return kind;
        return kind === 'support' ? 'delist' : kind === 'oppose' ? 'keep' : kind;
    }

    // The words of a result. FPCBot's DelistCandidate writes
    // FPC-delist-results-…, with delist=, keep= and delisted= where a
    // nomination has support=, oppose= and featured=, and ends the heading
    // with "delisted" or "not delisted" (fix_heading).
    function resultWords( entry ) {
        var d = !!( entry && entry.isDelist );
        return {
            yes: d ? 'delisted' : 'featured',
            no: d ? 'not delisted' : 'not featured',
            flag: d ? 'delisted' : 'featured',
            pro: d ? 'delist' : 'support',
            con: d ? 'keep' : 'oppose',
            template: d ? 'FPC-delist-results-' : 'FPC-results-'
        };
    }

    // A count as the panels show it, "8S · 1O · 0N", or on a delisting
    // "8 delist · 1 keep · 0 neutral", where an S and an O would name votes
    // nobody cast.
    function tallyText( entry, t ) {
        if ( entry && entry.isDelist ) {
            return t.support + ' delist · ' + t.oppose + ' keep · ' + t.neutral + ' neutral';
        }
        return t.support + 'S · ' + t.oppose + 'O · ' + t.neutral + 'N';
    }

    // A delist-and-replace nomination. FPCBot (is_delist_and_replace) knows one
    // by a second full-size image or by a vote template of its own, and leaves
    // both the count and the work to a person.
    function hasDelistAndReplaceVote( wt ) {
        var s = ( wt || '' ).replace( /<!--[\s\S]*?-->/g, '' );
        var re = /\{\{\s*(?:delistandreplace|delist[ _]and[ _]replace|dar|d&r)\s*[}|]/gi, m;
        while ( ( m = re.exec( s ) ) !== null ) {
            if ( !isStruckAt( s, m.index ) && !isVerbatimAt( s, m.index ) ) return true;
        }
        return false;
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

    /**
     * Where the votes on one physical line begin. Usually the line itself.
     *
     * A vote can land on the line of the vote above it, straight after that
     * one's date. On "Himmeltindan from Smoerdalskammen (3).jpg", on
     * 3 November 2026, one edit pasted a support twice, once on its own line
     * and once right after the "(UTC)" of the support above. Read as one line
     * it had one signer, the last, so the support above was taken for the
     * second voter's and then dropped as their repeat: 12 supports where there
     * were 13. FPCBot counts templates, not lines, and made it 14.
     *
     * @param {string} line
     * @return {Object[]} [{start, end}], offsets into `line`
     */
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

    // The vote in one segment of a line, trimmed, or null. `tplStart` is the
    // template's offset inside `s`; the caller makes it one into the line.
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

    // The date a signature carries, as ~~~~ writes it on Commons.
    var SIG_STAMP_SRC = '(\\d{1,2}):(\\d{2}),\\s+(\\d{1,2})\\s+(January|February|March|April|' +
        'May|June|July|August|September|October|November|December)\\s+(\\d{4})\\s*\\(UTC\\)';

    // Whether `rest` holds only what can follow the user link of a signature
    // before its date: markup, punctuation, nothing a person wrote. A date is
    // looked for by the caller, which reads up to it.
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

    // Who signed the line, or null when nobody did.
    //
    // It used to be whoever the last user link named, and an unsigned vote that
    // mentions somebody went to them. In the Valmy Battle painting delisting
    // (2013) an unsigned {{Keep}} ended "Just improper upload by [[User:Tomer
    // T|Tomer T]], only file description needs to be corrected." It was read
    // as Tomer T's, and one vote per person then dropped Tomer T's own
    // {{Delist}}. A signature ends the line or stands just before its date, so
    // a link followed by more of somebody's sentence is a mention, and a line
    // with no signature is unsigned, which the close already knows what to do
    // with. An {{Unsigned}} template stands for a signature where it is
    // (unsignedTemplates).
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

    // MediaWiki canonicalises the first character of a username to uppercase
    // (and underscores ↔ spaces are equivalent). Apply this so links to
    // [[User:Foo]] and [[User talk:foo]] resolve to the same user.
    function canonUser( s ) {
        s = ( s || '' ).replace( /_/g, ' ' ).trim();
        if ( !s ) return '';
        return s.charAt( 0 ).toUpperCase() + s.slice( 1 );
    }

    function tallyVotes( wikitext, startDate, delist ) {
        // Backwards-compatible tally (used for badges + initial verdict
        // before eligibility verification). Does NOT skip invalid voters here.
        var ext = extractVoteRecords( wikitext, startDate, delist );
        var t = { support: 0, oppose: 0, neutral: 0, weakSupport: 0, weakOppose: 0,
            comment: 0, skippedLate: 0, skippedRepeat: 0, repeatVoters: [] };
        // One vote per person. Without this a reviewer who opposes, sees a new
        // version uploaded and then supports was counted BOTH times, their
        // superseded oppose kept dragging the ratio down. The LAST vote is the
        // one that stands, which is how a human reads the thread, so records are
        // walked in reverse and earlier ones by the same signer are dropped.
        // Unsigned votes cannot be attributed and are left alone.
        var seenSigner = {};
        var records = ext.records.slice().reverse().filter( function ( r ) {
            if ( r.kind === 'comment' || !r.signer ) return true;
            var k = canonUser( r.signer );
            if ( seenSigner[ k ] ) {
                t.skippedRepeat++;
                if ( t.repeatVoters.indexOf( r.signer ) < 0 ) t.repeatVoters.push( r.signer );
                return false;
            }
            seenSigner[ k ] = true;
            return true;
        } ).reverse();
        records.forEach( function ( r ) {
            if ( r.kind === 'comment' ) { t.comment++; return; }
            if ( r.late ) { t.skippedLate++; return; }
            if ( r.kind === 'support' ) {
                t.support++;
                if ( /^(?:[Ww]eak[ _](?:support|[Ss])|[Ww]Support)$/.test( r.name ) ) t.weakSupport++;
            } else if ( r.kind === 'oppose' ) {
                t.oppose++;
                if ( /^(?:[Ww]eak[ _](?:oppose|[Oo])|[Ww]eako)$/.test( r.name ) ) t.weakOppose++;
            } else if ( r.kind === 'neutral' ) {
                t.neutral++;
            }
        } );
        return t;
    }

    /**
     * Support, oppose and neutral from the votes that count, one per person,
     * the last one. tallyVotes() has always done this for the badge and the
     * panel's own tally, but the close counted every record, so a reviewer
     * who supported twice without striking the first support was written
     * into the result twice (the Godrevy Lighthouse July 2026 nomination,
     * closed with this script). A person's invalid late vote cannot cancel an
     * earlier valid one here, since only the votes that count come in.
     * An unsigned record has nobody to match and counts on its own, though
     * the close strikes those before they get here.
     *
     * @param {Object[]} records Vote records that count ({kind, signer})
     * @return {Object} {support, oppose, neutral}
     */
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

    // The LAST timestamp on the line, because that is where the signature is.
    // Taking the first one let any quoted date hijack the value. A nominator
    // writing "*{{Info}} discussed at [[COM:VP]] 09:00, 1 January 2026 (UTC);
    // my own work. --~~~~" anchored the voting period six months early, so the
    // period read as long expired and every real vote was struck as late. The
    // same mismatch made a voter's quoted date launder their own late vote,
    // since extractSignerFromLine already takes the LAST user link.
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

    function detectCancellation( wt, supportCount ) {
        // {{Withdraw}}, {{FPX|...}}, {{FPD|...}} anywhere counts. Match all the
        // withdraw spellings/shortcuts, {{Withdraw}}, {{Withdrawn}}, {{Wd}},
        // {{Wdn}} (the trailing "n" of {{withdrawn}} was previously missed, so the
        // nom looked like it was still in voting and no Close button appeared).
        if ( /\{\{\s*(?:Withdrawn?|Wdn?)\s*[}|]/i.test( wt ) ) return 'withdrawn';
        if ( /\{\{\s*FPX\s*[}|]/i.test( wt ) ) {
            // Per rules: FPX is only valid if no support votes other than the nominator.
            // Nominator's implicit/explicit support counts as 1. So total supports must be <= 1.
            if ( typeof supportCount === 'number' && supportCount > 1 ) return null;
            return 'FPXed';
        }
        if ( /\{\{\s*FPD\s*[}|]/i.test( wt ) ) return 'FPDed';
        return null;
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

    // Returns the deduped list of full File: titles for the candidate images in
    // the nomination body, the lead image AND any alternatives, so the closer
    // can pick the winner from a dropdown. The alternative ("Variante" /
    // "Alternative" / "edit") is almost always posted as a THUMB, e.g.
    // [[File:...edit.jpg|thumb|x300px|edit]]; the old code EXCLUDED thumbs, so it
    // hid the winning edit entirely and the ORIGINAL got promoted by mistake
    // (the bug this fixes). We now include thumbs, but only STRUCTURAL links. A
    // [[File:]] on a line WITHOUT a signature (so an image a voter embeds inside
    // a signed comment isn't mistaken for an alternative), with a real media
    // extension, and not an icon-sized (< 100px) decoration.
    function detectAlternativeFiles( wt ) {
        return alternativeImageLines( wt ).map( function ( im ) { return im.file; } );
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

    /**
     * The tally of each version of a nomination with alternatives. A vote is
     * given to the last candidate image above it, since votes are cast under
     * the version they are about, and a vote above every image goes to the
     * first one. On 110 real closes with alternatives this matched the
     * closer's count in 74%, and in 88% since 2016, against 5% for the
     * whole-page sum. The rest is the closer's judgement, a support for the
     * original carried over to a small edit for instance, so the close panel
     * shows these numbers for the closer to correct and never writes them
     * unseen.
     *
     * Pictures shown above the first signature belong to the nomination
     * itself, a crop or a diagram in the nominator's text, and are not
     * versions voted on apart. One such diagram in an astronomy nomination
     * took every vote away from the picture that won. The first signature
     * and not the first vote, because a vote the voter struck is no record,
     * and an original left with only struck votes and comments would then
     * lose its alternative.
     *
     * @param {Object[]} records Vote records that count ({kind, lineIndex})
     * @param {Object[]} images alternativeImageLines() output
     * @param {number} [firstVoteLine] Where the discussion starts, the
     *   firstSignedLineOf() the page. The first vote in `records` when not given.
     * @return {Object} file -> {support, oppose, neutral}
     */
    function tallyByVersion( records, images, firstVoteLine ) {
        var out = {};
        images.forEach( function ( im ) {
            out[ im.file ] = { support: 0, oppose: 0, neutral: 0 };
        } );
        if ( !images.length ) {
            return out;
        }
        if ( firstVoteLine === undefined ) {
            firstVoteLine = firstVoteLineOf( records );
        }
        var versions = images.filter( function ( im, i ) {
            return i === 0 || im.line > firstVoteLine;
        } );
        // One vote per person and version, the last one, as in tallyVotes().
        // Someone may vote on both versions, and counts once in each.
        var seen = {};
        ( records || [] ).slice().reverse().forEach( function ( r ) {
            if ( r.kind !== 'support' && r.kind !== 'oppose' && r.kind !== 'neutral' ) return;
            var owner = versions[ 0 ].file;
            versions.forEach( function ( im ) {
                if ( im.line <= r.lineIndex ) owner = im.file;
            } );
            if ( r.signer ) {
                var key = owner + '\n' + canonUser( r.signer );
                if ( seen[ key ] ) return;
                seen[ key ] = true;
            }
            out[ owner ][ r.kind ]++;
        } );
        return out;
    }

    /**
     * The first line of a nomination that carries a signature, where the
     * discussion starts, or Infinity when there is none.
     *
     * @param {string} wt
     * @return {number}
     */
    function firstSignedLineOf( wt ) {
        var TS = /\d{1,2}:\d{2}, \d{1,2} \w+ \d{4} \(UTC\)/,
            lines = ( wt || '' ).split( /\n/ );
        for ( var i = 0; i < lines.length; i++ ) {
            if ( TS.test( lines[ i ] ) ) return i;
        }
        return Infinity;
    }

    /**
     * The line of the first support, oppose or neutral among `records`, or
     * Infinity when there is none.
     *
     * @param {Object[]} records
     * @return {number}
     */
    function firstVoteLineOf( records ) {
        var first = Infinity;
        ( records || [] ).forEach( function ( r ) {
            if ( ( r.kind === 'support' || r.kind === 'oppose' || r.kind === 'neutral' ) &&
                 r.lineIndex < first ) first = r.lineIndex;
        } );
        return first;
    }

    /**
     * FPC's pass rule, at least seven supports and twice as many as opposes.
     *
     * @param {Object} t {support, oppose}
     * @return {boolean}
     */
    function votesPass( t ) {
        return t.support >= 7 && t.support >= 2 * t.oppose;
    }

    // FPCBot's numbers in its unreviewed result, or null.
    // On a delisting they are delist= and keep=, and read as support= and
    // oppose= they were none.
    function botTally( entry ) {
        var u = entry && entry.unreviewed && entry.unreviewed.params;
        if ( !u ) return null;
        var w = resultWords( entry );
        return { support: parseInt( u[ w.pro ], 10 ) || 0, oppose: parseInt( u[ w.con ], 10 ) || 0,
            neutral: parseInt( u.neutral, 10 ) || 0 };
    }

    // Two counts with the same supports, opposes and neutrals. A count not
    // made yet (the voters still being checked) matches nothing.
    function sameTally( a, b ) {
        return !!( a && b ) && a.support === b.support && a.oppose === b.oppose && a.neutral === b.neutral;
    }

    function computeVerdict( entry ) {
        // Returns { result, reason }.
        var t = entry.tally;
        var age = entry.ageDays;
        var done = age !== null && age >= VOTING_DAYS;
        // The rules of the fifth day are for a single picture. FPCBot does
        // not apply them with alternatives either, whose votes are split.
        var single = entry.imageCount <= 1 && !entry.hasAlternatives;
        // A delisting is judged by the same rules, with delist votes on the
        // side that passes and keep votes on the other. FPCBot does the same,
        // its DelistCandidate inherits is_passed, is_done and the rules of the
        // fifth day. Only the words change.
        var delist = !!entry.isDelist,
            yes = delist ? 'delisted' : 'featured',
            no = delist ? 'not delisted' : 'not featured',
            pro = delist ? 'Delist' : 'S',
            con = delist ? 'Keep' : 'O';
        // If bot already wrote an unreviewed result, trust its featured= flag
        // (the bot has its own counter that may include votes my regex misses).
        if ( entry.unreviewed ) {
            var flag = delist ? 'delisted' : 'featured';
            var fp = ( entry.unreviewed.params[ flag ] || '' ).toLowerCase();
            var res = fp === 'yes' ? yes : no;
            return { result: res, reason: 'bot tally awaiting review (' + flag + '=' + fp + ')' };
        }
        if ( entry.cancelled ) {
            return { result: entry.cancelled, reason: entry.cancelled + ' (cancelled by template)' };
        }
        if ( entry.delistAndReplace ) {
            return { result: 'leave open', reason: 'delist and replace, which FPCBot leaves to a person to count and process' };
        }
        var pass = t.support >= 7 && t.support >= 2 * t.oppose;
        if ( done ) {
            return pass
                ? { result: yes, reason: 'passed: ' + pro + '=' + t.support + ' >=7 and ' + pro + '>=2*' + con + '=' + t.oppose }
                : { result: no, reason: 'failed: ' + pro + '=' + t.support + ', ' + con + '=' + t.oppose };
        }
        if ( single && age !== null && age >= FIFTH_DAY ) {
            if ( t.support <= 1 ) {
                return { result: no, reason: '5th-day hopeless rule (' + pro + '<=1)' };
            }
            if ( t.support >= 10 && t.oppose === 0 ) {
                return { result: yes, reason: '5th-day clear-winner rule (' + pro + '>=10, ' + con + '=0)' };
            }
        }
        return { result: 'leave open', reason: 'voting ongoing, no early-close rule applies' };
    }

    // Distance from the promotion rule (support >= 7 AND support >= 2 x oppose),
    // phrased from whichever side the nomination currently sits on. Returns ''
    // when there is nothing useful to say.
    function voteMargin( t, delist ) {
        if ( !t ) return '';
        var S = t.support || 0, O = t.oppose || 0;
        var passing = S >= 7 && S >= 2 * O;
        // On a delisting the two sides are delist and keep (see classifyTemplate).
        var pro = delist ? ' delist vote' : ' support', con = delist ? ' keep' : ' oppose';
        if ( !passing ) {
            var need = Math.max( 7 - S, 2 * O - S );
            if ( need <= 0 ) return '';
            return 'needs ' + need + ' more' + pro + ( need === 1 ? '' : 's' );
        }
        // Passing: how many further opposes would break S >= 2 x O?
        var flip = Math.floor( S / 2 ) - O + 1;
        if ( flip <= 0 ) return '';
        return flip === 1 ? '1' + con + ' from failing' : flip + con + 's from failing';
    }

    function renderBadge( entry ) {
        // archiveReady's entries come from the candidate list, not from a
        // heading on this page, and have nothing to draw on.
        if ( entry.status !== 'loaded' || !entry.head ) return;
        var hostRow = ( entry.head.nextElementSibling && entry.head.nextElementSibling.classList.contains( 'fpc-widgets-row' ) ) ? entry.head.nextElementSibling : null;
        if ( hostRow ) {
            hostRow.querySelectorAll( '.fpc-archiver-badge, .fpc-archiver-invalid, .fpc-archiver-overlimit' ).forEach( function ( el ) { el.remove(); } );
        }

        var badge = document.createElement( 'span' );
        badge.className = 'fpc-archiver-badge';
        var bits = [];
        if ( entry.ageDays !== null ) bits.push( entry.ageDays.toFixed( 1 ) + 'd old' );
        var t = entry.filteredTally || entry.tally;
        var delist = !!entry.isDelist;
        var voteSummary = [];
        if ( t.support ) voteSummary.push( t.support + ' ' + kindWord( entry, 'support' ) );
        if ( t.oppose ) voteSummary.push( t.oppose + ' ' + kindWord( entry, 'oppose' ) );
        if ( t.neutral ) voteSummary.push( t.neutral + ' neutral' );
        bits.push( voteSummary.length ? voteSummary.join( ', ' ) : 'no votes' );
        // How close is this to flipping? Measured over 1,575 closed
        // nominations: 4% of promotions passed with zero margin, one absent
        // supporter and they would have failed, and 25 failures sat at 4-6
        // supports with nobody objecting. That margin is the one thing about a
        // nomination that reliably tells a closer or a reviewer something the
        // raw tally does not, so it belongs on the badge.
        var margin = voteMargin( t, delist );
        if ( margin && !entry.alreadyClosed && !entry.cancelled && !entry.delistAndReplace ) bits.push( margin );
        if ( entry.alreadyClosed ) {
            badge.classList.add( 'fpc-archiver-badge-closed' );
            bits.push( 'closed' );
        } else if ( entry.unreviewed ) {
            badge.classList.add( 'fpc-archiver-badge-expired' );
            bits.push( 'awaiting review → ' + entry.verdict.result );
        } else if ( entry.cancelled ) {
            badge.classList.add( 'fpc-archiver-badge-expired' );
            bits.push( entry.cancelled );
        } else if ( entry.delistAndReplace ) {
            badge.classList.add( 'fpc-archiver-badge-expired' );
            bits.push( 'delist and replace, counted by hand' );
        } else if ( entry.verdict.result !== 'leave open' ) {
            badge.classList.add( 'fpc-archiver-badge-expired' );
            bits.push( 'ready to close → ' + entry.verdict.result );
        } else if ( entry.ageDays !== null ) {
            badge.classList.add( 'fpc-archiver-badge-open' );
            bits.push( Math.max( 0, ( VOTING_DAYS - entry.ageDays ) ).toFixed( 1 ) + 'd remaining' );
        }
        if ( entry.changedSinceLoad ) bits.push( 'changed since this page was loaded, reload to see it' );
        badge.textContent = bits.join( ' · ' );
        badge.title = entry.verdict.reason;
        var row = widgetsRow( entry.head );
        row.appendChild( badge );

        if ( entry.invalidVotes && entry.invalidVotes.length ) {
            var inv = document.createElement( 'span' );
            inv.className = 'fpc-archiver-invalid';
            inv.textContent = entry.invalidVotes.length + ' invalid';
            inv.title = entry.invalidVotes.map( function ( v ) {
                return kindWord( entry, v.kind ) + ' by ' + v.signer + ': ' + v.reason;
            } ).join( '\n' );
            inv.addEventListener( 'click', function () {
                showInvalidPanel( entry );
            } );
            row.appendChild( inv );
        }
        if ( entry.overLimit && entry.overLimitInfo ) {
            var ol = document.createElement( 'span' );
            ol.className = 'fpc-archiver-overlimit';
            ol.textContent = '⚠ over 2-nom limit';
            ol.title = 'Click: see this user\'s two active nominations and the over-limit close option ({{FPD}}).';
            ol.tabIndex = 0;
            ol.setAttribute( 'role', 'button' );
            ol.addEventListener( 'click', function ( e ) { e.preventDefault(); e.stopPropagation(); toggleOverLimitPanel( entry, ol ); } );
            ol.addEventListener( 'keydown', function ( e ) { if ( e.key === 'Enter' || e.key === ' ' ) { e.preventDefault(); toggleOverLimitPanel( entry, ol ); } } );
            row.appendChild( ol );
        }

        var can = headingActions( entry );
        if ( entry.closeWrap ) entry.closeWrap.style.display = can.close ? '' : 'none';
        if ( entry.archiveWrap ) entry.archiveWrap.style.display = can.archive ? '' : 'none';
        if ( entry.confirmWrap ) entry.confirmWrap.style.display = can.confirm ? '' : 'none';
    }

    // Which of Close, Archive and Confirm the heading of a loaded entry offers.
    function headingActions( entry ) {
        // While a Close/Archive/Confirm flow is mid-execution, every button
        // stays hidden regardless of what the per-state checks below would
        // otherwise compute. Stops a parallel quota-recompute or an inner
        // re-render from surfacing a second-trigger button on top of the
        // panel that is already running the same work.
        // A delisting is closed and confirmed with its own result template
        // (see doClose), and FPCBot parks it from there. Two are left to a
        // person, as FPCBot leaves them: delist and replace, which nobody
        // counts by machine, and a withdrawn delisting, which FPCBot moves
        // to the log by itself.
        // A nomination a Confirm found changed since the page was loaded is
        // not offered again until a reload shows what changed.
        var delistable = !entry.isDelist || ( !entry.delistAndReplace && !entry.cancelled );
        var open = !entry.actionInProgress && delistable && !entry.changedSinceLoad;
        // Archive shows only for noms that have a result template (manually
        // closed, awaiting FPCBot) AND haven't been archived in this session
        // yet. Once archived, every step is idempotent so re-running is safe,
        // but visually surfacing the button again would just confuse.
        // Never on a delisting: Archive runs the parking of a promotion.
        var hasResultTpl = !!entry.wikitext && /\{\{\s*FPC-results-reviewed\b/i.test( entry.wikitext );
        return {
            // Close is hidden for any nom that ALREADY has a result template,
            // both {{FPC-results-reviewed}} (final close) and
            // {{FPC-results-unreviewed}} (bot auto-close pending human
            // verification). Re-opening a closed nom for re-close is risky
            // and not what the closer usually wants.
            close: open && !entry.alreadyClosed && !entry.unreviewed && entry.verdict.result !== 'leave open',
            archive: open && hasResultTpl && !entry.archived,
            // Confirm is for noms where FPCBot wrote its auto-close
            // ({{FPC-results-unreviewed}}) but a human reviewer hasn't turned
            // that into the final reviewed template yet.
            confirm: open && !!entry.unreviewed && !entry.archived && !entry.alreadyClosed
        };
    }

    function showInvalidPanel( entry ) {
        var existing = document.querySelector( '.fpc-archiver-invalid-panel' );
        if ( existing ) existing.remove();
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-archiver-invalid-panel';
        var rows = entry.invalidVotes.map( function ( v ) {
            return '<li><b>' + kindWord( entry, v.kind ) + '</b> by <code>' + escapeAttr( v.signer ) + '</code>: ' +
                escapeAttr( v.reason ) + ( v.decision ? ' <i>(the closer decides)</i>' : '' ) + '</li>';
        } ).join( '' );
        panel.innerHTML =
            '<div class="fpc-archiver-head">Invalid votes</div>' +
            '<ul>' + rows + '</ul>' +
            '<div class="fpc-archiver-info"><i>These votes will be struck (with attribution preserved) when the nomination is closed via this script. ' +
            'Those of blocked or locked accounts are struck only if the closer leaves them unticked in the Close panel.</i></div>' +
            '<button type="button" class="fpc-archiver-cancel">Close</button>';
        openPanelUnder( entry, panel );
        panel.querySelector( '.fpc-archiver-cancel' ).addEventListener( 'click', function () { panel.remove(); } );
    }

    function updateBulkSummary() {
        // archiveReady also runs where there is no page at all (the daily
        // run of commons-sweep, under Node). Every close it saved there died
        // here from 17 to 24 December 2026, and took the rest of the day's
        // run with it.
        if ( typeof document === 'undefined' ) return;
        var el = document.querySelector( '.fpc-archiver-bulk-summary' );
        if ( !el ) return;
        var loaded = noms.filter( function ( n ) { return n.status === 'loaded'; } );
        var ready = loaded.filter( readyForAutoClose );
        var promoted = ready.filter( function ( n ) { return n.verdict.result === 'featured'; } );
        var rejected = ready.filter( function ( n ) { return n.verdict.result === 'not featured'; } );
        var withdrawn = ready.filter( function ( n ) {
            return n.verdict.result === 'withdrawn' || n.verdict.result === 'FPXed' || n.verdict.result === 'FPDed';
        } );
        el.textContent =
            loaded.length + '/' + noms.length + ' loaded · ' +
            ready.length + ' ready (' +
            promoted.length + ' featured, ' +
            rejected.length + ' not featured, ' +
            withdrawn.length + ' cancelled)';
        renderUnderReviewed();
    }

    function readyForAutoClose( n ) {
        if ( n.status !== 'loaded' ) return false;
        if ( n.alreadyClosed ) return false;
        // A delisting is closed from its own panel, where the closer sees the
        // delist and keep votes before a picture loses its star. Before it
        // was told apart, one with no support votes went into the bulk close
        // as "not featured" from its fifth day.
        if ( n.isDelist ) return false;
        if ( n.verdict.result === 'leave open' ) return false;
        // With alternatives, which version won and by how many votes is the
        // closer's call, and FPCBot leaves it to a person as well. Closing one
        // in bulk wrote the whole-page sum into the result, and the parking
        // that followed then stopped for want of alternative=.
        // Both counts, because parking stops on either: the same file shown
        // twice counts as two images there.
        if ( ( n.verdict.result === 'featured' || n.verdict.result === 'not featured' ) && !n.isSet &&
             ( detectAlternativeFiles( n.wikitext || '' ).length > 1 ||
               ( n.imageCount || estimateImageCount( n.wikitext || '' ) ) > 1 ) ) return false;
        // Cancelled noms require >1 day since last edit (give nominator chance to recant).
        if ( /^(withdrawn|FPXed|FPDed)$/.test( n.verdict.result ) ) {
            var sinceLast = n.lastEditDate ? ( Date.now() - n.lastEditDate.getTime() ) / 86400000 : 0;
            if ( sinceLast < 1 ) return false;
        }
        return true;
    }

    function autoCloseReady( api, opts ) {
        var queue = noms.filter( readyForAutoClose );
        if ( !queue.length ) {
            mw.notify( 'No nominations ready to close.', { type: 'info' } );
            return;
        }
        if ( opts.dryRun ) {
            var lines = queue.map( function ( n ) {
                return '• ' + n.fileTitle + ' → ' + n.verdict.result +
                    ' (' + n.tally.support + 's/' + n.tally.oppose + 'o/' + n.tally.neutral + 'n) · ' +
                    n.verdict.reason;
            } ).join( '\n' );
            window.alert( 'Dry-run: would close ' + queue.length + ' nominations:\n\n' + lines );
            return;
        }
        var idx = 0;
        next();
        function next() {
            if ( idx >= queue.length ) {
                mw.notify( 'Auto-close complete (' + queue.length + ').', { type: 'success' } );
                return;
            }
            var entry = queue[ idx++ ];
            doClose( {
                api: api,
                entry: entry,
                note: 'Auto-closed: ' + entry.verdict.reason,
                onDone: function () { setTimeout( next, 800 ); }
            } );
        }
    }

    function openCloser( entry, api ) {
        var existing = document.querySelector( '.fpc-archiver-panel' );
        if ( existing ) existing.remove();
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-archiver-panel';
        panel.innerHTML = '<div class="fpc-archiver-status">Loading…</div>';
        openPanelUnder( entry, panel );
        setActionInProgress( entry, true );
        loadNom( entry, api ).then( function () {
            if ( entry.status !== 'loaded' ) {
                panel.innerHTML = '<div class="fpc-archiver-error">Could not load nomination.</div>';
                return;
            }
            renderCloser( panel, entry, api );
        } );
    }

    // Run the post-close sequence on an already-closed nom. Used for noms
    // that another user (or this user) already wrote the result template on,
    // but FPCBot hasn't processed yet. Idempotent: any step already done by
    // the bot is skipped on read.
    function openArchiver( entry, api ) {
        var existing = document.querySelector( '.fpc-archiver-panel' );
        if ( existing ) existing.remove();
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-archiver-panel';
        panel.innerHTML = '<div class="fpc-archiver-status">Loading…</div>';
        openPanelUnder( entry, panel );
        setActionInProgress( entry, true );
        var loadPromise = ( entry.status === 'loaded' && entry.wikitext )
            ? Promise.resolve()
            : Promise.resolve( loadNom( entry, api ) );
        loadPromise.then( function () {
            if ( entry.status !== 'loaded' ) {
                panel.innerHTML = '<div class="fpc-archiver-error">Could not load nomination.</div>';
                return;
            }
            renderArchiver( panel, entry, api );
        } );
    }

    // Show a confirm-the-bot panel: lets the reviewer turn FPCBot's
    // {{FPC-results-unreviewed}} ("Unconfirmed results: …") into a signed
    // {{FPC-results-reviewed}} in one click, then runs the full parking
    // procedure. Modelled after openArchiver but with an extra "rewrite the
    // template" step before the post-close sequence.
    function openConfirmer( entry, api ) {
        var existing = document.querySelector( '.fpc-archiver-panel' );
        if ( existing ) existing.remove();
        var panel = document.createElement( 'div' );
        panel.className = 'fpc-archiver-panel';
        panel.innerHTML = '<div class="fpc-archiver-status">Loading…</div>';
        openPanelUnder( entry, panel );
        setActionInProgress( entry, true );
        var loadPromise = ( entry.status === 'loaded' && entry.wikitext )
            ? Promise.resolve()
            : Promise.resolve( loadNom( entry, api ) );
        loadPromise.then( function () {
            if ( entry.status !== 'loaded' ) {
                panel.innerHTML = '<div class="fpc-archiver-error">Could not load nomination.</div>';
                return;
            }
            renderConfirmer( panel, entry, api );
        } );
    }

    // What the Confirm panel says when it writes nothing, by refusal code.
    var CONFIRM_REFUSALS = {
        vanished: 'The nomination page is gone. Nothing was written.',
        reviewed: 'A reviewed result was saved on this nomination after the page was loaded, so nothing was ' +
            'written. Archive it to finish with that result.',
        changed: 'The nomination changed since this page was loaded, most likely a new vote or comment. ' +
            'Nothing was written. Reload the page and confirm again.'
    };

    /**
     * Save the reviewed result in place of FPCBot's unreviewed one, on the
     * nomination as the Confirm panel read it and never on a newer one.
     *
     * The panel is drawn from the wikitext fetched when the candidate list
     * loaded, which can be hours old by the time of the click, and the save
     * replaces the whole page. Sent unpinned, it put that old text back over
     * whatever had been written since. On 28 June 2026 Radomianin reviewed the
     * close of "Покровська церква 2017 WLM’25 15.jpg" at 15:07:22, and a
     * Confirm saved five seconds later took that review out again. The Close
     * panel has read the page again before saving since September, and this
     * one did not.
     *
     * Nothing is written over a page that changed. When the change is a
     * reviewed result, somebody else's or one of this closer's own whose answer
     * never arrived, it has a code of its own, so the panel can offer to
     * archive the close that is there now.
     *
     * The save names the revision it was compared with in baserevid and leaves
     * basetimestamp out. With basetimestamp MediaWiki ignores a conflict with
     * the same account, so a comment this closer saved from another tab in the
     * moment between the read and the save would be replaced. With baserevid
     * alone it merges the two edits or refuses this one.
     *
     * @param {Object} entry
     * @param {string} loadedText The wikitext the panel was built from
     * @param {string} newText
     * @param {string} summary
     * @param {Object} api
     * @return {Promise<Object>} The edit. A refusal rejects with the code
     *  'vanished', 'reviewed' or 'changed', and the page as it was read in
     *  `fresh`.
     */
    function saveConfirmedResult( entry, loadedText, newText, summary, api ) {
        return readWikitext( entry.nomPage, api ).then( function ( fresh ) {
            var refusal = !fresh.exists ? 'vanished' :
                fresh.text === loadedText ? '' :
                new RegExp( '\\{\\{\\s*' + resultWords( entry ).template + 'reviewed\\b', 'i' ).test( fresh.text ) ?
                    'reviewed' : 'changed';
            if ( refusal ) {
                var err = new Error( CONFIRM_REFUSALS[ refusal ] );
                err.code = refusal;
                err.fresh = fresh;
                throw err;
            }
            return asPromise( api.postWithToken( 'csrf', {
                action: 'edit',
                title: entry.nomPage,
                text: newText,
                summary: summary,
                nocreate: 1,
                assert: 'user',
                baserevid: fresh.revid
            } ) ).then( function ( res ) {
                if ( !res || !res.edit || res.edit.result !== 'Success' ) {
                    throw new Error( 'Edit failed: ' + JSON.stringify( res ) );
                }
                return res.edit;
            } );
        } );
    }

    /**
     * What the Confirm panel says once the voters are checked: whether the
     * votes that count agree with FPCBot's count, the result they give, and
     * each vote that does not count, with its reason.
     *
     * @param {Object} bot FPCBot's {support, oppose, neutral}
     * @param {Object} mine The votes that count, {support, oppose, neutral}
     * @param {Object[]} invalid judgeRecords().invalid
     * @param {string[]} repeats Voters with more than one vote (tallyVotes)
     * @param {string} botResult 'featured' or 'not featured', on a delisting
     *  'delisted' or 'not delisted'
     * @param {boolean} [delist] A delisting, whose words those are
     * @return {Object} {same, result, flips, problems: [{who, kind, reason, decision}]}
     */
    function confirmCheck( bot, mine, invalid, repeats, botResult, delist ) {
        var same = bot.support === mine.support && bot.oppose === mine.oppose && bot.neutral === mine.neutral;
        var words = resultWords( { isDelist: !!delist } );
        var result = votesPass( mine ) ? words.yes : words.no;
        var problems = ( invalid || [] ).map( function ( x ) {
            return { who: x.signer, kind: x.kind, reason: x.reason, decision: !!x.decision };
        } ).concat( ( repeats || [] ).map( function ( name ) {
            return { who: name, kind: '', reason: 'voted more than once; the last vote counts', decision: false };
        } ) );
        return { same: same, result: result, flips: result !== botResult, problems: problems };
    }

    function showConfirmCheck( panel, check, bar, submit, entry, api, counts, status, judged ) {
        var mine = entry.filteredTally || { support: 0, oppose: 0, neutral: 0 };
        var c = confirmCheck( counts, mine, judged.invalid, entry.tally && entry.tally.repeatVoters, status, entry.isDelist );
        // An unsigned vote that counts as the vote of whoever added it
        // (attributeUnsigned) is named too: the closer may want to see it.
        c.problems = c.problems.concat( ( judged.valid || [] ).filter( function ( r ) {
            return r.byHistory;
        } ).map( function ( r ) {
            return { who: r.signer, kind: r.kind, reason: 'unsigned; counted as the vote of who added it (page history)' };
        } ) );
        var fmt = function ( t ) { return tallyText( entry, t ); };
        if ( c.same && !c.problems.length ) {
            check.innerHTML = '✓ Voters checked: the votes that count match FPCBot\'s count (' + fmt( mine ) + ').';
            return;
        }
        var list = c.problems.map( function ( p ) {
            return '<li>' + ( p.kind ? '<b>' + escapeAttr( kindWord( entry, p.kind ) ) + '</b> by ' : '' ) +
                '<code>' + escapeAttr( p.who ) + '</code>: ' + escapeAttr( p.reason ) +
                ( p.decision ? ' <i>(yours to decide in the Close panel)</i>' : '' ) + '</li>';
        } ).join( '' );
        check.innerHTML = ( c.same ?
            'The votes that count match FPCBot\'s count (' + fmt( mine ) + '), but look at these:' :
            '<span class="fpc-archiver-discrepancy">⚠ FPCBot counted ' + fmt( counts ) +
                '; the votes that count are ' + fmt( mine ) +
                ( c.flips ? ', which makes it <b>' + c.result + '</b>, not ' + status : '' ) + '.</span>' ) +
            ( list ? '<ul>' + list + '</ul>' : '' );
        var review = document.createElement( 'button' );
        review.type = 'button';
        review.className = 'fpc-archiver-submit fpc-archiver-review-count';
        review.textContent = 'Review and close with the checked count…';
        // The Close panel writes over FPCBot's result, strikes the votes that
        // do not count with the reason, and asks about the ones that are the
        // closer's call. Nothing is written until its Apply.
        review.addEventListener( 'click', function () { renderCloser( panel, entry, api ); } );
        bar.insertBefore( review, submit );
        submit.textContent = c.same ? confirmLabel( entry ) : '✓ Confirm FPCBot\'s count anyway';
    }

    // Confirm archives a nomination too. A delisting it only confirms, and
    // FPCBot parks it (see showDelistHandover).
    function confirmLabel( entry ) {
        return entry && entry.isDelist ? '✓ Confirm' : '✓ Confirm & archive';
    }

    function renderConfirmer( panel, entry, api ) {
        var wt = entry.wikitext || '';
        var words = resultWords( entry );
        if ( !entry.unreviewed ) {
            panel.innerHTML = '<div class="fpc-archiver-error">No {{' + words.template +
                'unreviewed}} template in this nom.</div>';
            return;
        }
        var u = entry.unreviewed.params || {};
        var fp = ( u[ words.flag ] || '' ).toLowerCase();
        var status = ( fp === 'yes' ) ? words.yes : words.no;
        var galleryLink = entry.isDelist ? '' : u.gallery || extractGalleryFromResultTemplate( wt );
        var counts = botTally( entry );

        panel.innerHTML = '';
        var head = document.createElement( 'div' );
        head.className = 'fpc-archiver-head';
        head.textContent = "Confirm FPCBot's auto-close: " + entry.nomPage;
        panel.appendChild( head );

        var info = document.createElement( 'div' );
        info.className = 'fpc-archiver-info';
        info.innerHTML =
            "<b>FPCBot's verdict:</b> <code>" + status + '</code>' +
            '<br><b>Bot tally:</b> ' + tallyText( entry, counts ) +
            ( entry.isDelist ?
                '<br><small>Click <b>Confirm</b> to rewrite the bot\'s {{FPC-delist-results-unreviewed}} as a signed ' +
                    '{{FPC-delist-results-reviewed}} and update the heading. FPCBot parks it at its next run.</small>' :
                '<br><b>Gallery:</b> ' + ( galleryLink ? '<code>' + galleryLink + '</code>' : '<i>(none)</i>' ) +
                '<br><small>Click <b>Confirm &amp; archive</b> to rewrite the bot\'s {{FPC-results-unreviewed}} as a signed ' +
                    '{{FPC-results-reviewed}}, update the heading, and run the full 9-step parking procedure.</small>' );
        panel.appendChild( info );

        var bar = document.createElement( 'div' );
        bar.className = 'fpc-archiver-bar';
        var submit = document.createElement( 'button' );
        submit.type = 'button';
        submit.className = 'fpc-archiver-submit fpc-archiver-submit-confirm';
        submit.textContent = confirmLabel( entry );
        var cancel = document.createElement( 'button' );
        cancel.type = 'button';
        cancel.className = 'fpc-archiver-cancel';
        cancel.textContent = 'Cancel';
        bar.appendChild( submit );
        bar.appendChild( cancel );
        panel.appendChild( bar );

        // FPCBot counts every vote template on the page, and Confirm copied
        // that count as it stood, so none of the checks a close makes reached
        // the nominations the bot closes, which are most of them. Of the 777
        // nominations closed from August to early November 2026, seven were
        // recorded with somebody's vote counted twice, among them "Divlji
        // konji na Stolovima.jpg" and "Halsey @ Hollywood Forever". The votes
        // are now checked here the way a close checks them, and when the two
        // counts differ the closer sees why and chooses which to write.
        var check = document.createElement( 'div' );
        check.className = 'fpc-archiver-info fpc-archiver-confirm-check';
        panel.insertBefore( check, bar );
        if ( entry.hasAlternatives ) {
            check.innerHTML = '<i>Votes not checked: with alternatives, count them in the Close panel.</i>';
        } else {
            submit.disabled = true;
            submit.textContent = 'Checking the voters…';
            check.innerHTML = '<i>Checking the voters…</i>';
            checkNominationVoters( entry, api ).then( function ( judged ) {
                submit.disabled = false;
                submit.textContent = confirmLabel( entry );
                showConfirmCheck( panel, check, bar, submit, entry, api, counts, status, judged );
            }, function ( e ) {
                submit.disabled = false;
                submit.textContent = confirmLabel( entry );
                check.innerHTML = '⚠ The voters could not be checked (' +
                    escapeAttr( ( e && e.message ) || 'network error' ) +
                    '). Confirming writes FPCBot\'s count unchecked.';
            } );
        }

        // One line for whatever stopped the save, replaced rather than stacked
        // when the closer tries again.
        function showProblem( text ) {
            var box = panel.querySelector( '.fpc-archiver-confirm-problem' );
            if ( !box ) {
                box = document.createElement( 'div' );
                box.className = 'fpc-archiver-error fpc-archiver-confirm-problem';
                panel.insertBefore( box, info.nextSibling );
            }
            box.textContent = text;
        }

        cancel.addEventListener( 'click', function () { panel.remove(); setActionInProgress( entry, false ); renderBadge( entry ); } );
        submit.addEventListener( 'click', function () {
            submit.disabled = true; submit.textContent = 'Saving…';
            cancel.disabled = true;
            var newText = confirmedText( entry, wt, counts, status, galleryLink );
            var summary = confirmSummary( entry, counts, status );
            saveConfirmedResult( entry, wt, newText, summary, api ).then( function () {
                var stale = panel.querySelector( '.fpc-archiver-confirm-problem' );
                if ( stale ) stale.remove();
                entry.wikitext = newText;
                entry.alreadyClosed = true;
                entry.reviewed = findResultTemplate( newText, words.template + 'reviewed' );
                entry.unreviewed = null;
                if ( entry.isDelist ) {
                    info.style.display = 'none';
                    check.style.display = 'none';
                    removeBar( bar );
                    showDelistHandover( panel, status );
                    setActionInProgress( entry, false );
                    renderBadge( entry );
                    mw.notify( 'Confirmed: ' + entry.nomPage + ' ' + status + '. FPCBot parks it at its next run.',
                        { type: 'success' } );
                    return;
                }
                renderBadge( entry );
                // See doSaveClose: renderBadge here would surface the Archive
                // button during the post-close sequence that's about to run
                // in-place. Keep the heading buttons hidden until the
                // sequence's own renderBadge fires with archived=true.
                hideActionButtons( entry );
                info.style.display = 'none';
                recordPendingClose( entry, status, galleryLink );
                showPostClosePanel( panel, status );
                postCloseActions( entry, status, galleryLink, counts, api, function ( line ) {
                    appendPostCloseLine( panel, line );
                } ).then( function ( summary ) {
                    clearPending( entry.nomPage );
                    appendPostCloseLine( panel, summary );
                    entry.archived = true;
                    setActionInProgress( entry, false );
                    renderBadge( entry );
                    hidePreActionInfo( panel );
                    removeBar( bar );
                    mw.notify( 'Confirm + archive complete: ' + entry.nomPage, { type: 'success' } );
                }, function ( err ) {
                    appendPostCloseLine( panel, '✗ ' + ( ( err && err.message ) || err ) );
                    // The result template is already written and entry.unreviewed
                    // is now null, so the normal submit handler would throw on
                    // entry.unreviewed.start, and if it did not, it would
                    // re-post the PRE-edit wikitext and undo the close. Only the
                    // parking sequence is left to retry, and it is idempotent.
                    var again = submit.cloneNode( false );
                    again.disabled = false;
                    again.textContent = '↻ Retry archiving';
                    again.addEventListener( 'click', function () {
                        again.disabled = true; again.textContent = 'Archiving…';
                        postCloseActions( entry, status, galleryLink, counts, api, function ( line ) {
                            appendPostCloseLine( panel, line );
                        } ).then( function ( summary ) {
                            clearPending( entry.nomPage );
                            appendPostCloseLine( panel, summary );
                            entry.archived = true;
                            setActionInProgress( entry, false );
                            renderBadge( entry );
                            hidePreActionInfo( panel );
                            removeBar( bar );
                            mw.notify( 'Confirm + archive complete: ' + entry.nomPage, { type: 'success' } );
                        }, function ( e2 ) {
                            appendPostCloseLine( panel, '✗ ' + ( ( e2 && e2.message ) || e2 ) );
                            again.disabled = false; again.textContent = '↻ Retry archiving';
                        } );
                    } );
                    if ( submit.parentNode ) submit.parentNode.replaceChild( again, submit );
                    cancel.disabled = false;
                    mw.notify( 'The close was saved, but archiving had errors: ' +
                        ( ( err && err.message ) || err ), { type: 'error', autoHide: false } );
                } );
            }, function ( e ) {
                cancel.disabled = false;
                if ( e && e.code === 'reviewed' ) {
                    // The page now holds a reviewed close, and finishing one
                    // is the Archive panel's work. Built from the page as it
                    // is, so it shows the result that is really there.
                    entry.wikitext = e.fresh.text;
                    entry.lastRevTime = e.fresh.timestamp;
                    analyse( entry );
                    renderBadge( entry );
                    if ( entry.isDelist ) {
                        // There is no Archive for a delisting: FPCBot parks
                        // it from the result that is there now.
                        showProblem( 'A reviewed result was saved on this delisting after the page was loaded, ' +
                            'so nothing was written. FPCBot parks it from that result.' );
                        submit.textContent = confirmLabel( entry );
                        return;
                    }
                    showProblem( e.message );
                    var arc = submit.cloneNode( false );
                    arc.className = 'fpc-archiver-submit fpc-archiver-submit-archive';
                    arc.disabled = false;
                    arc.textContent = '🗂 Archive';
                    arc.addEventListener( 'click', function () {
                        renderArchiver( panel, entry, api );
                    } );
                    if ( submit.parentNode ) submit.parentNode.replaceChild( arc, submit );
                    return;
                }
                if ( e && ( e.code === 'changed' || e.code === 'vanished' ) ) {
                    // Trying again would compare with the same old text, so
                    // the button stays off, and the heading offers nothing,
                    // until the page is reloaded.
                    entry.changedSinceLoad = true;
                    renderBadge( entry );
                    showProblem( e.message );
                    submit.textContent = confirmLabel( entry );
                    return;
                }
                showProblem( 'Confirm failed: ' + ( ( e && e.message ) || e ) );
                submit.disabled = false; submit.textContent = '↻ Retry';
            } );
        } );
    }

    /**
     * The nomination with FPCBot's unreviewed result turned into a signed
     * reviewed one and the result in its heading: what Confirm saves, from
     * its panel or from archiveReady, which must not write it any other way.
     *
     * @param {Object} entry With the unreviewed template found by analyse
     * @param {string} wt The text that template was found in
     * @param {Object} counts FPCBot's count (botTally)
     * @param {string} status 'featured' or 'not featured', on a delisting
     *  'delisted' or 'not delisted'
     * @param {string} galleryLink
     * @return {string}
     */
    function confirmedText( entry, wt, counts, status, galleryLink ) {
        var u = entry.unreviewed.params || {};
        // Build the converted template. ~~~~ expands server-side on save.
        var lines = entry.isDelist ? [
            '{{FPC-delist-results-reviewed',
            '|delist=' + counts.support,
            '|keep=' + counts.oppose,
            '|neutral=' + counts.neutral,
            '|delisted=' + ( status === 'delisted' ? 'yes' : 'no' )
        ] : [
            '{{FPC-results-reviewed',
            '|support=' + counts.support,
            '|oppose=' + counts.oppose,
            '|neutral=' + counts.neutral,
            '|featured=' + ( status === 'featured' ? 'yes' : 'no' )
        ];
        if ( galleryLink ) lines.push( '|gallery=' + galleryLink );
        if ( u.alternative && !entry.isDelist ) lines.push( '|alternative=' + u.alternative );
        lines.push( '|sig=--' + '~' + '~~' + '~' );
        lines.push( '}}' );
        var newTemplate = lines.join( '' );
        var newText = wt.slice( 0, entry.unreviewed.start ) + newTemplate + wt.slice( entry.unreviewed.end );
        return updateHeadingLine( newText, status );
    }

    function confirmSummary( entry, counts, status ) {
        return "Confirming FPCBot's auto-close as " + status +
            ' (' + ( entry.isDelist ?
                counts.support + ' delist/' + counts.oppose + ' keep/' + counts.neutral + ' neutral' :
                counts.support + 's/' + counts.oppose + 'o/' + counts.neutral + 'n' ) + ')' +
            ' via [[User:Wilfredor/fpc-archiver.js|fpc-archiver]]';
    }

    // Detect status keyword from a closed nom's wikitext. Returns one of
    // 'featured', 'not featured', 'FPXed', 'FPDed', 'withdrawn', or null if
    // no result template is present.
    function detectClosedStatus( wt ) {
        if ( !/\{\{\s*FPC-results-reviewed\b/i.test( wt ) ) return null;
        var tpl = findResultTemplate( wt, 'FPC-results-reviewed' );
        if ( !tpl ) return null;
        if ( ( tpl.params.featured || '' ).toLowerCase() === 'yes' ) return 'featured';
        if ( /\{\{\s*FPX\b/i.test( wt ) ) return 'FPXed';
        if ( /\{\{\s*FPD\b/i.test( wt ) ) return 'FPDed';
        if ( /\{\{\s*Withdrawn?\b|\{\{\s*Wdn?\b/i.test( wt ) ) return 'withdrawn';
        return 'not featured';
    }

    function renderArchiver( panel, entry, api ) {
        var wt = entry.wikitext || '';
        var status = detectClosedStatus( wt );
        if ( !status ) {
            panel.innerHTML = '<div class="fpc-archiver-error">No {{FPC-results-reviewed}} template in this nom. Close it first, then archive.</div>';
            return;
        }
        var galleryLink = extractGalleryFromResultTemplate( wt );
        var counts = extractCountsFromResultTemplate( wt );
        // For multi-alt closes the result template's `alternative=` parameter
        // identifies the winner. Promotion steps must target THAT file, not
        // the subpage's name. Override entry.fileTitle here so postCloseActions
        // (which is shared with the close path) reads the correct title.
        var resultTpl = findResultTemplate( wt, 'FPC-results-reviewed' );
        var pickedAlt = resultTpl && resultTpl.params && resultTpl.params.alternative;
        if ( !entry.isSet && pickedAlt && /^File:/i.test( pickedAlt ) ) {
            entry.fileTitle = pickedAlt.trim().replace( /_/g, ' ' );
        }
        panel.innerHTML = '';

        var head = document.createElement( 'div' );
        head.className = 'fpc-archiver-head';
        head.textContent = 'Archive: ' + entry.nomPage;
        panel.appendChild( head );

        var info = document.createElement( 'div' );
        info.className = 'fpc-archiver-info';
        info.innerHTML =
            '<b>Result:</b> <code>' + status + '</code>' +
            '<br><b>Gallery:</b> ' + ( galleryLink ? '<code>' + galleryLink + '</code>' : '<i>(none)</i>' ) +
            '<br><b>Votes from result template:</b> ' +
                counts.support + 'S · ' + counts.oppose + 'O · ' + counts.neutral + 'N' +
            '<br><small>Will run the same 9-step post-close sequence as a fresh close. ' +
                'Steps already done by FPCBot (or a previous archive attempt) skip automatically.</small>';
        panel.appendChild( info );

        var bar = document.createElement( 'div' );
        bar.className = 'fpc-archiver-bar';
        var submit = document.createElement( 'button' );
        submit.type = 'button';
        submit.className = 'fpc-archiver-submit fpc-archiver-submit-archive';
        submit.textContent = '🗂 Archive now';
        var cancel = document.createElement( 'button' );
        cancel.type = 'button';
        cancel.className = 'fpc-archiver-cancel';
        cancel.textContent = 'Cancel';
        bar.appendChild( submit );
        bar.appendChild( cancel );
        panel.appendChild( bar );

        cancel.addEventListener( 'click', function () { panel.remove(); setActionInProgress( entry, false ); renderBadge( entry ); } );
        submit.addEventListener( 'click', function () {
            submit.disabled = true; submit.textContent = 'Archiving…';
            cancel.disabled = true;
            // Hide pre-archive info while the sequence is running, the
            // post-close panel below replaces it.
            info.style.display = 'none';
            recordPendingClose( entry, status, galleryLink );
            showPostClosePanel( panel, status );
            postCloseActions( entry, status, galleryLink, counts, api, function ( line ) {
                appendPostCloseLine( panel, line );
            } ).then( function ( summary ) {
                clearPending( entry.nomPage );
                appendPostCloseLine( panel, summary );
                entry.archived = true;
                setActionInProgress( entry, false );
                renderBadge( entry );
                hidePreActionInfo( panel );
                removeBar( bar );
                mw.notify( 'Archive complete: ' + entry.nomPage, { type: 'success' } );
            }, function ( err ) {
                appendPostCloseLine( panel, '✗ ' + ( ( err && err.message ) || err ) );
                // Re-enable the buttons so the user can retry or dismiss.
                submit.disabled = false; submit.textContent = '↻ Retry';
                cancel.disabled = false;
                mw.notify( 'Archive had errors: ' + ( ( err && err.message ) || err ),
                    { type: 'error', autoHide: false } );
            } );
        } );
    }

    // After a successful close/archive, remove the action bar entirely. The
    // post-close progress log above already conveys completion; an extra
    // "Dismiss" button is just noise.
    function removeBar( bar ) {
        if ( bar && bar.parentNode ) bar.parentNode.removeChild( bar );
    }

    // Hide the pre-action info block (close panel. Tally/age/verdict; archive
    // panel: result/gallery/votes preview) so the post-close progress isn't
    // shown alongside redundant pre-action metadata.
    function hidePreActionInfo( panel ) {
        if ( !panel ) return;
        var nodes = panel.querySelectorAll( '.fpc-archiver-info, .fpc-archiver-head, .fpc-archiver-form' );
        nodes.forEach( function ( n ) { n.style.display = 'none'; } );
    }

    function renderCloser( panel, entry, api ) {
        var t = entry.tally;
        var v = entry.verdict;
        var dateStr = new Date().toISOString().slice( 0, 10 );
        var words = resultWords( entry );
        var suggested = v.result === 'leave open' ? words.yes : v.result;
        panel.innerHTML = '';
        var head = document.createElement( 'div' );
        head.className = 'fpc-archiver-head';
        head.textContent = 'Close: ' + entry.nomPage;
        panel.appendChild( head );

        var info = document.createElement( 'div' );
        info.className = 'fpc-archiver-info';
        // With alternatives every vote belongs to one version, and the count
        // above is all of them added together. Count each version from the
        // votes under its image, leaving out the ones already found invalid.
        // A delisting the panel is offered for has one picture (see
        // headingActions).
        var images = entry.isSet || entry.isDelist ? [] : alternativeImageLines( entry.wikitext || '' );
        var hasAlts = images.length > 1;
        // Over FPCBot's result, reached from the Confirm panel when the bot's
        // count and the checked one differ, the Result follows the votes that
        // count rather than the bot's featured= flag.
        if ( entry.unreviewed && !hasAlts && !entry.cancelled && entry.filteredTally ) {
            suggested = votesPass( entry.filteredTally ) ? words.yes : words.no;
        }
        var versionTally = {};
        if ( hasAlts ) {
            var allRecords = entry.voteRecords ||
                ( entry.wikitext ? extractVoteRecords( entry.wikitext, entry.startDate, entry.isDelist ).records : [] );
            versionTally = tallyByVersion( allRecords.filter( function ( r ) {
                return r.kind !== 'comment' && !r.late && r.signer && !r.invalid;
            } ), images, firstSignedLineOf( entry.wikitext ) );
        }
        var votesLine = '<b>My tally' + ( hasAlts ? ' (whole page, every version)' : '' ) + ':</b> ' +
            tallyText( entry, t );
        // Votes cast outside a top-level bullet, or mid-sentence in a reply, are
        // counted but named here. They are the ones a closer most often wants to
        // look at with their own eyes, and until now they were counted silently.
        var votesExt = entry.wikitext ? extractVoteRecords( entry.wikitext, entry.startDate, entry.isDelist ) : null;
        var loose = ( votesExt && votesExt.records ? votesExt.records : [] ).filter( function ( r ) {
            return r.informal && r.kind !== 'comment' && !r.late;
        } );
        if ( loose.length ) {
            votesLine += '<br><b>Counted from a sub-thread, please check:</b> ' +
                loose.map( function ( r ) {
                    return escapeAttr( ( r.signer || '?' ) + ' (' + kindWord( entry, r.kind ) + ', line ' + ( r.lineIndex + 1 ) + ')' );
                } ).join( ', ' );
        }
        var discrepancy = null;
        if ( entry.unreviewed ) {
            var u = entry.unreviewed.params;
            // Missing params in the bot template → treat as 0 (otherwise
            // NaN propagates through the delta math and the panel always
            // flags a spurious discrepancy).
            var ub = botTally( entry );
            var us = ub.support, uo = ub.oppose, un = ub.neutral;
            // Compare tallies. The script's count is authoritative for the
            // numbers it would write, including sub-thread / informal votes
            // FPCBot misses. A divergence almost always means the bot OR the
            // script picked up a vote the other didn't; the closer must
            // resolve before writing the result template.
            var deltaS = t.support - us, deltaO = t.oppose - uo, deltaN = t.neutral - un;
            if ( deltaS !== 0 || deltaO !== 0 || deltaN !== 0 ) {
                discrepancy = { deltaS: deltaS, deltaO: deltaO, deltaN: deltaN, u: u };
            }
            var botLine = '<b>Bot tally (unreviewed):</b> ' +
                tallyText( entry, ub ) + ' · ' + words.flag + '=' + escapeAttr( u[ words.flag ] || '' );
            if ( discrepancy ) {
                var signed = function ( n ) { return ( n >= 0 ? '+' : '' ) + n; };
                botLine = '<span class="fpc-archiver-discrepancy">⚠ ' + botLine +
                    ' &nbsp;&nbsp;<b>Δ vs my tally:</b> ' +
                    tallyText( entry, { support: signed( deltaS ), oppose: signed( deltaO ), neutral: signed( deltaN ) } ) +
                    ', REVIEW the discussion before applying</span>';
            } else {
                botLine += ' <i>(matches my tally)</i>';
            }
            votesLine += '<br>' + botLine;
        }
        info.innerHTML =
            votesLine +
            '<br><b>Age:</b> ' + ( entry.ageDays !== null ? entry.ageDays.toFixed( 1 ) + ' days' : '(unknown)' ) +
            '<br><b>Suggested:</b> <code>' + v.result + '</code>, ' + v.reason +
            ( entry.cancelled ? '<br><b>Cancelled:</b> ' + entry.cancelled : '' ) +
            '<br><b>Uploader detected:</b> ' + ( entry.uploader || '(unknown)' );
        panel.appendChild( info );

        // Unsigned votes the check of the voters gave to whoever added them
        // to the page (attributeUnsigned), named like the sub-thread votes
        // above. Drawn again when the panel's own check comes back.
        var tracedBox = document.createElement( 'div' );
        tracedBox.className = 'fpc-archiver-info fpc-archiver-traced';
        panel.appendChild( tracedBox );
        function renderTraced() {
            // Hidden with the rest of the info once the close has run.
            if ( info.style.display === 'none' ) return;
            var traced = ( entry.voteRecords || [] ).filter( function ( r ) {
                return r.byHistory && r.kind !== 'comment' && !r.invalid;
            } );
            tracedBox.style.display = traced.length ? '' : 'none';
            tracedBox.innerHTML = traced.length ?
                '<b>Unsigned, counted as the votes of who added them (page history), please check:</b> ' +
                traced.map( function ( r ) {
                    return escapeAttr( r.signer + ' (' + kindWord( entry, r.kind ) + ', line ' + ( r.lineIndex + 1 ) + ')' );
                } ).join( ', ' ) : '';
        }
        renderTraced();

        // The votes of accounts blocked for sock puppetry or locked globally,
        // listed before anything is written, with the closer's choice. The
        // list is redrawn when the panel's own check of the voters comes back
        // (it reads locks, which the page-wide check does not).
        var flagBox = document.createElement( 'div' );
        flagBox.className = 'fpc-archiver-flagged';
        flagBox.style.display = 'none';
        panel.appendChild( flagBox );
        var flaggedShown = 0;
        function keepFlaggedTicked() {
            var cb = flagBox.querySelector( '.fpc-archiver-keep-flagged' );
            return !!( cb && cb.checked );
        }
        function renderFlagged() {
            var list = ( entry.invalidVotes || [] ).filter( function ( x ) { return x.decision; } );
            var keep = keepFlaggedTicked();
            flaggedShown = list.length;
            if ( !list.length ) { flagBox.innerHTML = ''; flagBox.style.display = 'none'; return; }
            flagBox.style.display = '';
            flagBox.innerHTML = '<b>⚠ Votes from blocked or locked accounts</b><ul>' +
                list.map( function ( x ) {
                    return '<li><b>' + escapeAttr( kindWord( entry, x.kind ) ) + '</b> by <code>' +
                        escapeAttr( x.signer ) + '</code>: ' + escapeAttr( x.reason ) + '</li>';
                } ).join( '' ) + '</ul>' +
                '<label><input type="checkbox" class="fpc-archiver-keep-flagged"' + ( keep ? ' checked' : '' ) +
                '> Count these votes anyway</label>' +
                '<div class="fpc-archiver-flagged-note">Left unticked, they are struck with the reason, like any ' +
                'other invalid vote.</div>';
            flagBox.querySelector( '.fpc-archiver-keep-flagged' ).addEventListener( 'change', function () {
                syncResult();
                renderPreview();
            } );
        }
        renderFlagged();

        var form = document.createElement( 'div' );
        form.className = 'fpc-archiver-form';
        var galleryRow = '';
        // A delisting goes in no gallery.
        if ( !entry.isDelist && !entry.gallery && !( entry.unreviewed && entry.unreviewed.params.gallery ) ) {
            galleryRow = '<label><b>Gallery</b> <small>(no `gallery=` detected in nom; required if featured)</small>:<br>' +
                '<input type="text" class="fpc-archiver-gallery-input" placeholder="Places/Architecture/Bridges#Germany" size="60"></label>';
        }
        // Alternative picker: only for non-set noms with multiple images in
        // the body. The result template's `alternative=` parameter (and the
        // promotion steps) must point at the winner the closer chose; FPCBot
        // would refuse to promote without it.
        var altRow = '';
        var votesRow = '';
        var altFiles = [];
        if ( !entry.isSet ) {
            altFiles = images.map( function ( im ) { return im.file; } );
            // estimateImageCount only counts [[File:]] links; detectAlternativeFiles
            // also counts [[Image:]]. Drive the picker off the broader detection
            // so noms mixing File: and Image: prefixes still get a dropdown.
            if ( altFiles.length > 1 ) {
                // Preselect the winner: an existing/bot `alternative=` if it names
                // a detected file (normalise underscores↔spaces first, bot values
                // use underscores, e.g. File:Foo_edit.jpg, which never === the
                // space form and silently fell back to the ORIGINAL), else the
                // LAST image, which in the usual "original + edit/Variante" layout
                // is the edit (the common winner). The closer still confirms via
                // the live preview below.
                var altNorm = function ( x ) { return String( x || '' ).replace( /_/g, ' ' ).trim(); };
                var preselected = altNorm( entry.unreviewed && entry.unreviewed.params.alternative );
                if ( !preselected || altFiles.indexOf( preselected ) < 0 ) preselected = altFiles[ altFiles.length - 1 ];
                altRow = '<label><b>Selected alternative</b> <small>(' + altFiles.length +
                    ' images detected; pick the winner, used as `alternative=` and as the file to promote)</small>:<br>' +
                    '<select class="fpc-archiver-alt">' +
                    altFiles.map( function ( f ) {
                        var sel = ( f === preselected ) ? ' selected' : '';
                        return '<option value="' + escapeAttr( f ) + '"' + sel + '>' + escapeAttr( f ) + '</option>';
                    } ).join( '' ) +
                    '</select></label>';
                var pre = versionTally[ preselected ] || { support: 0, oppose: 0, neutral: 0 };
                votesRow = '<div class="fpc-archiver-votes-row"><b>Votes for this version</b> ' +
                    '<small>(counted under its image, correct them if some belong to another version)</small>:<br>' +
                    [ 'support', 'oppose', 'neutral' ].map( function ( k ) {
                        return '<label class="fpc-archiver-votes-field">' + k.charAt( 0 ).toUpperCase() + k.slice( 1 ) +
                            ' <input type="number" min="0" step="1" class="fpc-archiver-votes" data-kind="' + k +
                            '" value="' + pre[ k ] + '"></label>';
                    } ).join( '' ) +
                    '<div class="fpc-archiver-votes-hint">Under each image: ' +
                    altFiles.map( function ( f ) {
                        var c = versionTally[ f ] || { support: 0, oppose: 0, neutral: 0 };
                        return escapeAttr( f.replace( /^File:/, '' ) ) + ' ' +
                            c.support + 'S · ' + c.oppose + 'O · ' + c.neutral + 'N';
                    } ).join( '; ' ) + '</div></div>';
            }
        }
        // A delisting is delisted or not. Withdrawn ones are FPCBot's, and
        // FPX and FPD are for nominations.
        var choices = entry.isDelist ?
            [ [ 'delisted', 'delisted (loses its star)' ], [ 'not delisted', 'not delisted (stays featured)' ] ] :
            [ [ 'featured', 'featured (promoted)' ], [ 'not featured', 'not featured' ], [ 'withdrawn', 'withdrawn' ],
                [ 'FPXed', 'FPXed' ], [ 'FPDed', 'FPDed' ] ];
        form.innerHTML =
            '<label><b>Result:</b> <select class="fpc-archiver-result">' +
                choices.map( function ( c ) {
                    return '<option value="' + c[ 0 ] + '"' + ( suggested === c[ 0 ] ? ' selected' : '' ) + '>' +
                        c[ 1 ] + '</option>';
                } ).join( '' ) +
            '</select></label>' +
            altRow +
            votesRow +
            galleryRow;
        panel.appendChild( form );

        // Live preview of the result template that will be written. Matches
        // the Archive panel's info card so the closer sees the exact same
        // shape (Result / Gallery / Votes / Alternative / Template wikitext)
        // before clicking Apply. Re-renders whenever any form input changes.
        var preview = document.createElement( 'div' );
        preview.className = 'fpc-archiver-info fpc-archiver-preview';
        panel.appendChild( preview );

        // The fields the closer has typed in, one flag per kind, so a
        // corrected neutral does not freeze the supports at a count taken
        // before the voters were checked. Picking another version puts that
        // version's own count back and forgets them.
        var editedKinds = {};
        function anyEdited() {
            return Object.keys( editedKinds ).length > 0;
        }
        function votesFromFields() {
            var out = { support: 0, oppose: 0, neutral: 0 };
            panel.querySelectorAll( '.fpc-archiver-votes' ).forEach( function ( el ) {
                var n = parseInt( el.value, 10 );
                out[ el.getAttribute( 'data-kind' ) ] = n > 0 ? n : 0;
            } );
            return out;
        }
        function votesTyped() {
            var all = votesFromFields(), out = {};
            Object.keys( editedKinds ).forEach( function ( k ) { out[ k ] = all[ k ]; } );
            return out;
        }
        // The Result was suggested from the whole page, where the versions
        // are added together. Until the closer picks one themselves it
        // follows the selected version's votes.
        var resultTouched = false;
        function syncResult() {
            if ( resultTouched || entry.cancelled ) return;
            var sel = panel.querySelector( '.fpc-archiver-result' );
            if ( !sel ) return;
            if ( hasAlts ) {
                sel.value = votesPass( votesFromFields() ) ? words.yes : words.no;
            } else if ( checkedTally() ) {
                // A single picture follows the checked count once there is one,
                // with or without the votes the closer decides on.
                sel.value = votesPass( checkedTally() ) ? words.yes : words.no;
            }
        }
        // The votes that count as the panel stands: with the votes of blocked
        // or locked accounts kept when the closer ticked that, else struck.
        function checkedTally() {
            return keepFlaggedTicked() && entry.filteredTallyKeep ? entry.filteredTallyKeep : entry.filteredTally;
        }

        function snapshotOpts() {
            var resultSel = panel.querySelector( '.fpc-archiver-result' );
            var galInput = panel.querySelector( '.fpc-archiver-gallery-input' );
            var altSel = panel.querySelector( '.fpc-archiver-alt' );
            var snap = {
                entry: entry,
                manualResult: resultSel ? resultSel.value : suggested,
                galleryOverride: galInput ? galInput.value.trim() : '',
                selectedAlternative: altSel ? altSel.value : '',
                filteredTally: checkedTally(),
                // FPCBot's numbers only when they are the ones the close will
                // write, which is the rule doClose applies. Without the second
                // half the preview showed the bot's count while the close
                // wrote the checked one, whenever FPCBot had counted a vote
                // twice and no vote was invalid.
                useUnreviewedTally: ( entry.unreviewed && !( entry.invalidVotes || [] ).length &&
                        sameTally( botTally( entry ), checkedTally() ) ) ? botTally( entry ) : null
            };
            if ( hasAlts ) {
                // The fields are the count, never the whole-page sum. FPCBot
                // leaves support=X on these, so its numbers are not used either.
                snap.filteredTally = votesFromFields();
                snap.useUnreviewedTally = null;
            }
            return snap;
        }

        function renderPreview() {
            var snap = snapshotOpts();
            var tpl = buildResultTemplate( snap );
            var tallyForPreview = snap.useUnreviewedTally || snap.filteredTally || entry.tally;
            var altText = snap.selectedAlternative
                ? '<code>' + escapeAttr( snap.selectedAlternative ) + '</code>'
                : '<i>(none)</i>';
            var gallery = ( entry.unreviewed && entry.unreviewed.params.gallery ) ||
                entry.gallery || snap.galleryOverride || '';
            preview.innerHTML =
                '<b>Will write:</b>' +
                '<br><b>Result:</b> <code>' + snap.manualResult + '</code>' +
                ( entry.isDelist ? '' :
                    '<br><b>Gallery:</b> ' + ( gallery ? '<code>' + escapeAttr( gallery ) + '</code>' : '<i>(none)</i>' ) ) +
                '<br><b>Votes:</b> ' + tallyText( entry, tallyForPreview ) +
                ( hasAlts ? ( anyEdited() ? ' <i>(as you corrected them)</i>' : ' <i>(under the selected image)</i>' ) : '' ) +
                ( ( !entry.isSet && altFiles.length > 1 ) ? '<br><b>Selected alternative:</b> ' + altText : '' ) +
                '<br><b>Template:</b> <code style="word-break:break-all; font-size:0.85em;">' + escapeAttr( tpl ) + '</code>';
        }
        if ( hasAlts ) {
            // Registered before the generic listeners below, so the preview
            // they redraw already shows the new version's numbers.
            panel.querySelector( '.fpc-archiver-alt' ).addEventListener( 'change', function ( ev ) {
                var c = versionTally[ ev.target.value ] || { support: 0, oppose: 0, neutral: 0 };
                panel.querySelectorAll( '.fpc-archiver-votes' ).forEach( function ( el ) {
                    el.value = c[ el.getAttribute( 'data-kind' ) ];
                } );
                editedKinds = {};
                syncResult();
            } );
            panel.querySelectorAll( '.fpc-archiver-votes' ).forEach( function ( el ) {
                el.addEventListener( 'input', function () {
                    editedKinds[ el.getAttribute( 'data-kind' ) ] = true;
                    syncResult();
                    renderPreview();
                } );
            } );
            panel.querySelector( '.fpc-archiver-result' ).addEventListener( 'change', function () {
                resultTouched = true;
            } );
            syncResult();
        } else {
            panel.querySelector( '.fpc-archiver-result' ).addEventListener( 'change', function () {
                resultTouched = true;
            } );
        }
        renderPreview();
        // The check the close itself will make, run now so the panel shows its
        // outcome first: the votes that count, and the votes the closer has to
        // decide on, locks included.
        checkNominationVoters( entry, api ).then( function () {
            if ( !document.body.contains( panel ) ) return;
            renderTraced();
            renderFlagged();
            syncResult();
            renderPreview();
        }, function ( e ) {
            console.warn( '[fpc-archiver] voter check for the Close panel failed:', e );
        } );
        panel.querySelectorAll( '.fpc-archiver-result, .fpc-archiver-alt, .fpc-archiver-gallery-input' )
            .forEach( function ( el ) {
                el.addEventListener( 'change', renderPreview );
                el.addEventListener( 'input', renderPreview );
            } );

        var bar = document.createElement( 'div' );
        bar.className = 'fpc-archiver-bar';
        var submit = document.createElement( 'button' );
        submit.type = 'button';
        submit.className = 'fpc-archiver-submit';
        submit.textContent = 'Apply close';
        var cancel = document.createElement( 'button' );
        cancel.type = 'button';
        cancel.className = 'fpc-archiver-cancel';
        cancel.textContent = 'Cancel';
        bar.appendChild( submit );
        bar.appendChild( cancel );
        panel.appendChild( bar );

        cancel.addEventListener( 'click', function () { panel.remove(); setActionInProgress( entry, false ); renderBadge( entry ); } );
        submit.addEventListener( 'click', function () {
            var result = panel.querySelector( '.fpc-archiver-result' ).value;
            var galleryInput = panel.querySelector( '.fpc-archiver-gallery-input' );
            var altSelect = panel.querySelector( '.fpc-archiver-alt' );
            doClose( {
                api: api,
                entry: entry,
                panel: panel,
                manualResult: result,
                galleryOverride: galleryInput ? galleryInput.value.trim() : '',
                selectedAlternative: altSelect ? altSelect.value : '',
                // Only the numbers the closer typed. The rest doClose counts
                // again for the chosen version after striking invalid votes.
                manualTally: hasAlts && anyEdited() ? votesTyped() : null,
                fieldsTally: hasAlts ? votesFromFields() : null,
                resultAuto: !resultTouched && !entry.cancelled,
                // The votes of blocked or locked accounts: kept only when ticked,
                // and how many the closer was shown, so a close that finds more
                // stops and shows them first.
                keepFlagged: keepFlaggedTicked(),
                flaggedShown: flaggedShown,
                onFlagged: function () {
                    renderFlagged();
                    syncResult();
                    renderPreview();
                },
                date: dateStr
            } );
        } );
    }

    function buildResultTemplate( opts ) {
        var entry = opts.entry;
        var t = opts.useUnreviewedTally || opts.filteredTally || entry.tally;
        var result = opts.manualResult || entry.verdict.result;
        // The template FPCBot's DelistCandidate writes, reviewed. A plain
        // delisting has one picture, so neither a gallery nor an alternative.
        if ( entry.isDelist ) {
            return '{{FPC-delist-results-reviewed|delist=' + t.support + '|keep=' + t.oppose +
                '|neutral=' + t.neutral + '|delisted=' + ( result === 'delisted' ? 'yes' : 'no' ) + '|sig=~~~~}}';
        }
        var featured = result === 'featured' ? 'yes' : 'no';
        var params = [
            'support=' + t.support,
            'oppose=' + t.oppose,
            'neutral=' + t.neutral,
            'featured=' + featured
        ];
        if ( featured === 'yes' ) {
            var gallery = ( entry.unreviewed && entry.unreviewed.params.gallery ) ||
                entry.gallery ||
                opts.galleryOverride;
            params.push( 'gallery=' + ( gallery || '' ) );
        }
        var alternative = opts.selectedAlternative ||
            ( entry.unreviewed && entry.unreviewed.params.alternative ) || '';
        if ( alternative ) {
            params.push( 'alternative=' + alternative );
        }
        params.push( 'sig=~~~~' );
        return '{{FPC-results-reviewed|' + params.join( '|' ) + '}}';
    }

    function updateHeadingLine( wt, result ) {
        // Append ", featured" or ", not featured" to the first === ... === heading.
        // Treat any non-'featured' (withdrawn/FPXed/FPDed/not featured) as 'not featured'.
        // A delisting's are "delisted" and "not delisted", as FPCBot writes them.
        var keyword = /^(?:featured|delisted|not delisted)$/.test( result ) ? result : 'not featured';
        var headRe = /^(\s*===\s*)(.*?)(\s*===\s*)$/m;
        var m = wt.match( headRe );
        if ( !m ) return wt;
        var title = m[ 2 ].trim();
        // Strip any existing ", featured"/", not featured" suffix
        title = title.replace( /,\s*(?:not\s+)?(?:featured|delisted)\s*$/i, '' ).trim();
        var newTitle = title + ', ' + keyword;
        // Function replacement: titles with literal $1/$& must not be reparsed
        // as backreferences when the replacement string is interpolated.
        return wt.replace( headRe, function ( _all, pre, _mid, post ) {
            return pre + newTitle + post;
        } );
    }

    // A toast, unless the nomination is being finished by archiveReady, whose
    // caller draws its own progress and would get one toast per nomination
    // on top of it. Everything a toast says there reaches it as a line too.
    function toast( entry, msg, options ) {
        if ( entry && entry.quiet ) return;
        mw.notify( msg, options );
    }

    function doClose( opts ) {
        // A delisting is closed with its own template and words (see
        // resultWords). Two kinds are refused before anything is written,
        // the ones FPCBot leaves to a person: delist and replace, and a
        // withdrawn delisting, which FPCBot moves to the log itself. Nothing
        // is disabled yet at this point, so an early return leaves the panel
        // usable.
        var delistRefusal = opts.entry && opts.entry.isDelist && (
            opts.entry.delistAndReplace || estimateImageCount( opts.entry.wikitext || '' ) > 1 ||
                hasDelistAndReplaceVote( opts.entry.wikitext || '' ) ?
                'A delist-and-replace nomination is counted and processed by hand, as FPCBot leaves it.' :
            opts.entry.cancelled ?
                'This delisting is ' + opts.entry.cancelled + '; FPCBot moves it to the log a day after its last edit.' : '' );
        if ( delistRefusal ) {
            toast( opts.entry, delistRefusal + ' Nothing was written.', { type: 'error', autoHide: false } );
            return;
        }
        var words = resultWords( opts.entry );
        var submit = opts.panel ? opts.panel.querySelector( '.fpc-archiver-submit' ) : null;
        var cancel = opts.panel ? opts.panel.querySelector( '.fpc-archiver-cancel' ) : null;
        if ( submit ) { submit.disabled = true; submit.textContent = 'Verifying voters…'; }
        if ( cancel ) cancel.disabled = true;
        var entry = opts.entry;
        var result = opts.manualResult || entry.verdict.result;

        // 1. Extract every vote record.
        var ext = extractVoteRecords( entry.wikitext, entry.startDate, entry.isDelist );
        var voteRecords = ext.records.filter( function ( r ) { return r.kind !== 'comment'; } );
        // 2. Find who cast the unsigned votes (attributeUnsigned), collect
        // unique voters and verify eligibility (skip if signer unknown).
        // Locks are read here, for this nomination's voters only. The Close
        // panel has read them already when it was opened from one.
        attributeUnsigned( entry, voteRecords, opts.api ).then( function () {
            return verifyEligibility( signersOf( voteRecords ), opts.api,
                { firstVote: firstVoteTimes( voteRecords ), checkLocks: true } );
        } ).then( function ( facts ) {
            // 3. Build strike rewrites and recount.
            var judged = judgeRecords( entry, voteRecords, facts, { keepFlagged: !!opts.keepFlagged } );
            var flagged = judged.invalid.filter( function ( v ) { return v.decision; } );
            // The votes of blocked or locked accounts are the closer's call.
            // Auto-close has nobody to ask, so it leaves the nomination open;
            // a panel that has not shown them yet shows them and waits.
            if ( flagged.length && opts.keepFlagged === undefined && !opts.panel ) {
                toast( entry, entry.fileTitle + ' left open: ' + flagged.length + ' vote(s) from blocked or ' +
                    'locked accounts need a decision. Close it from its own panel.', { type: 'warn', autoHide: false } );
                if ( opts.onDone ) opts.onDone( null, 'skipped' );
                return;
            }
            if ( flagged.length && opts.panel && opts.flaggedShown !== flagged.length ) {
                setCheckedTallies( entry, voteRecords, judged );
                if ( opts.onFlagged ) opts.onFlagged( judged );
                if ( submit ) { submit.disabled = false; submit.textContent = 'Apply close'; }
                if ( cancel ) cancel.disabled = false;
                mw.notify( flagged.length + ' vote(s) from blocked or locked accounts were found. ' +
                    'They are listed in the panel; decide on them and apply again.', { type: 'warn', autoHide: false } );
                return;
            }
            var kept = judged.valid;          // the records that count
            var struckLines = {};             // lineIndex -> [ { at, end, reason } ]
            judged.invalid.forEach( function ( v ) {
                var r = v.record;
                ( struckLines[ r.lineIndex ] = struckLines[ r.lineIndex ] || [] ).push( {
                    at: r.tplStart, end: r.segEnd, reason: v.reason
                } );
            } );
            var counted = countOnePerPerson( kept );

            // 4. Mutate wikitext: strike each invalid vote and say why. Right to
            // left on a line, so the offsets of the votes before it still hold.
            var lines = entry.wikitext.split( /\n/ );
            Object.keys( struckLines ).forEach( function ( k ) {
                var idx = parseInt( k, 10 );
                struckLines[ k ].sort( function ( a, b ) { return b.at - a.at; } ).forEach( function ( s ) {
                    lines[ idx ] = strikeVoteAt( lines[ idx ], s.at, s.end, s.reason );
                } );
            } );
            var strikedText = lines.join( '\n' );

            // 4b. If this nom is being closed for the 2-nom-limit (FPDed reason),
            // add a {{FPD}} tag to the body so the rendered nom shows the reason
            // and so the bot/other tools recognise the cancellation pattern.
            if ( ( opts.manualResult === 'FPDed' || result === 'FPDed' ) &&
                 entry.overLimit && !/\{\{\s*FPD\s*[}|]/i.test( strikedText ) ) {
                var fpdLine = '*{{FPD|over the 2-active-nomination limit per ' +
                    '[[Commons:Featured picture candidates/rules#General rules|rule 11]] --~~~~}}';
                // Insert just before the result template or at the end.
                strikedText = strikedText.replace( /\s*$/, '\n' + fpdLine + '\n' );
            }

            // 5. Recompute verdict using only counted votes (overrides initial entry.verdict).
            var T = counted;
            // With alternatives each vote belongs to one version, and `counted`
            // is all of them added together. The closer's corrected numbers
            // win, otherwise the chosen version's own votes, counted after the
            // striking above.
            var images = !entry.isSet && !entry.isDelist && opts.selectedAlternative ?
                alternativeImageLines( entry.wikitext ) : [];
            var perVersion = images.length > 1;
            if ( perVersion ) {
                var own = tallyByVersion( kept, images, firstSignedLineOf( entry.wikitext ) )[ opts.selectedAlternative ] ||
                    opts.fieldsTally || counted;
                T = { support: own.support, oppose: own.oppose, neutral: own.neutral };
                Object.keys( opts.manualTally || {} ).forEach( function ( k ) {
                    T[ k ] = opts.manualTally[ k ];
                } );
                // A Result the panel set itself was judged on counts taken
                // before the voters were checked, and could promote a picture
                // left short of seven valid supports once one was struck. It is
                // judged again on the count that is written. A closer's own
                // choice stands.
                if ( opts.resultAuto ) {
                    result = votesPass( T ) ? words.yes : words.no;
                }
            }
            var pass = T.support >= 7 && T.support >= 2 * T.oppose;
            // For 5th-day rule on still-active noms only, but at this point we are closing.
            // Use manualResult if user picked, otherwise auto-decide based on filtered tally.
            if ( !opts.manualResult ) {
                if ( entry.cancelled ) result = entry.cancelled;
                else result = pass ? words.yes : words.no;
            } else if ( opts.resultAuto && !perVersion && !entry.cancelled ) {
                // The Result the panel suggested was read off the count before
                // the voters were checked, or off FPCBot's. Left as suggested,
                // it follows the count that is written: a nomination left with
                // six valid supports is not recorded as featured.
                result = pass ? words.yes : words.no;
            }
            opts.useUnreviewedTally = null;
            // Always use the FILTERED counts in the result template.
            opts.filteredTally = {
                support: T.support, oppose: T.oppose, neutral: T.neutral
            };
            // Only adopt the bot's unreviewed tally when (a) there are no
            // struck votes AND (b) the bot's counts match what the script
            // independently counted. If they diverge, the script picked up
            // something FPCBot missed (typically a sub-thread {{o}}), write
            // the SCRIPT's counts so the closer doesn't inherit the bot's
            // miscount. The close-panel UI already surfaced the Δ to the
            // closer at this point.
            if ( !perVersion && entry.unreviewed && Object.keys( struckLines ).length === 0 ) {
                var bot = botTally( entry );
                if ( sameTally( bot, T ) ) opts.useUnreviewedTally = bot;
            }
            opts.manualResult = result;
            var tpl = buildResultTemplate( opts );

            // 6. Assemble new text.
            var newText;
            // entry.unreviewed's offsets were measured before any vote was
            // struck, and a struck line is longer, so splicing at them glued
            // the new result onto a vote line and left the tail of FPCBot's
            // template behind. The template is found again in the text that
            // is saved.
            var botTpl = entry.unreviewed && findResultTemplate( strikedText, words.template + 'unreviewed' );
            if ( botTpl ) {
                newText = strikedText.slice( 0, botTpl.start ) + tpl + strikedText.slice( botTpl.end );
            } else {
                // Concatenate, `tpl` embeds the gallery link, which is free
                // text from the close panel, and a replacement string would
                // expand any $& / $` / $' / $N inside it.
                newText = strikedText.replace( /\s*$/, '' ) + '\n\n' + tpl + '\n';
            }
            newText = updateHeadingLine( newText, result );

            if ( submit ) submit.textContent = 'Saving…';
            // T, so the edit summary gives the count the result records.
            doSaveClose( opts, newText, struckLines, T, result );
        } ).catch( function ( e ) {
            toast( entry, 'Failed to verify voters: ' + ( ( e && e.message ) || e ), { type: 'error' } );
            if ( submit ) { submit.disabled = false; submit.textContent = 'Apply close'; }
            if ( cancel ) cancel.disabled = false;
            // Bulk-close ('Auto-close expired') chains noms via opts.onDone.
            // Without forwarding the failure, a single voter-verify rejection
            // stalls the entire batch silently.
            if ( opts.onDone ) opts.onDone( e );
        } );
    }

    /**
     * Strike the vote template that starts at `at` and give the reason.
     *
     * Real-world Commons convention (e.g. 2013 Bač fortress nom):
     *   *<s>{{Support}}</s> -- [[User:X|X]] HH:MM (UTC) <small>Ineligible…, sorry --[[User:Closer|Closer]] HH:MM (UTC)</small>
     * Only the *vote template* is wrapped in <s>; the voter's signature is
     * preserved for attribution. The closer's reason and signature go at the
     * end of the vote's part of the line, `end`, so on a line holding two
     * votes (see voteSegments) the note stays with the vote it is about.
     *
     * This used to strike the first template after the bullet and nothing
     * else, so a vote under ":*", or one cast mid-sentence ("*::Thanks,
     * {{s}} now"), was left out of the count and left standing on the page,
     * where a reader saw a vote the result had not counted.
     *
     * @param {string} line
     * @param {number} at Offset of the vote's "{{" in `line`
     * @param {number} [end] Where the vote's part of the line ends
     * @param {string} reason
     * @return {string} The line, unchanged when no template starts at `at`
     */
    function strikeVoteAt( line, at, end, reason ) {
        if ( typeof at !== 'number' || at < 0 || line.slice( at, at + 2 ) !== '{{' ) return line;
        // Brace-balanced scan: find the }} that closes the template so votes
        // with parameters or nested refs (e.g., {{Support|per {{u|X}}}}) get
        // wrapped in full rather than left unstruck.
        var depth = 0, i = at;
        while ( i < line.length - 1 ) {
            if ( line.charAt( i ) === '{' && line.charAt( i + 1 ) === '{' ) { depth++; i += 2; continue; }
            if ( line.charAt( i ) === '}' && line.charAt( i + 1 ) === '}' ) { depth--; i += 2; if ( !depth ) break; continue; }
            i++;
        }
        if ( depth !== 0 ) return line; // unbalanced, bail out
        var stop = typeof end === 'number' && end >= i ? end : line.length;
        var after = line.slice( i, stop );
        var trail = after.match( /\s*$/ )[ 0 ];
        return line.slice( 0, at ) + '<s>' + line.slice( at, i ) + '</s>' +
            after.slice( 0, after.length - trail.length ) +
            ' <small>Ineligible to vote: ' + reason + ' --~~~~</small>' + trail + line.slice( stop );
    }

    function doSaveClose( opts, newText, struckLines, counted, result ) {
        var entry = opts.entry;
        var submit = opts.panel ? opts.panel.querySelector( '.fpc-archiver-submit' ) : null;
        var cancel = opts.panel ? opts.panel.querySelector( '.fpc-archiver-cancel' ) : null;
        // Votes, not lines: one line can hold two (see voteSegments).
        var told = false; // whether onDone was called
        var struckCount = Object.keys( struckLines ).reduce( function ( n, k ) {
            return n + ( struckLines[ k ].length || 1 );
        }, 0 );

        // Re-read before writing, and refuse if the page moved underneath us.
        //
        // `newText` was built from a snapshot. PrefetchAll() fills
        // entry.wikitext for every nomination at page load and loadNom() opens
        // with `if ( entry.wikitext ) return`, so it is never refreshed. This is
        // a full-page write with no basetimestamp, so a vote cast between page
        // load and this click was both missing from the tally AND silently
        // erased by the save, with the result template then recording the
        // wrong count. Every other writer in this file pins its edit; this one
        // did not.
        // It is pinned with baserevid and no basetimestamp, as Confirm's save
        // is (saveConfirmedResult). With basetimestamp MediaWiki ignores a
        // conflict with the same account, so an edit from another tab in the
        // moment between the read and the save would be replaced.
        readWikitext( entry.nomPage, opts.api ).then( function ( fresh ) {
            if ( !fresh.exists ) { fail( new Error( 'Nomination page vanished.' ) ); return; }
            if ( fresh.text !== entry.wikitext ) {
                fail( new Error( 'The nomination changed since this page was loaded, ' +
                    'most likely a new vote. Nothing was written. Reload and close again so ' +
                    'the tally includes it.' ) );
                return;
            }
            return asPromise( opts.api.postWithToken( 'csrf', {
                action: 'edit',
                title: entry.nomPage,
                text: newText,
                summary: 'Close ' + entry.nomPage + ': ' + result +
                    ' (' + ( entry.isDelist ?
                        counted.support + ' delist/' + counted.oppose + ' keep/' + counted.neutral + ' neutral' :
                        counted.support + 's/' + counted.oppose + 'o/' + counted.neutral + 'n' ) +
                    ( struckCount ? ', ' + struckCount + ' invalid struck' : '' ) + ')' +
                    ' via [[User:Wilfredor/fpc-archiver.js|fpc-archiver.js]]',
                nocreate: 1,
                assert: 'user',
                baserevid: fresh.revid
            } ) ).then( onSaved, fail );
        }, fail ).then( null, function ( e ) {
            // Thrown by the code above and not refused by the wiki. Without
            // this nobody is told, and archiveReady waits for ever. It says
            // the close may be saved already, because then the next one would
            // go the same way (see archiveReady).
            if ( told ) return;
            var err = e instanceof Error ? e : new Error( String( ( e && e.message ) || e ) );
            err.afterSave = true;
            if ( opts.onDone ) {
                told = true;
                opts.onDone( err );
            } else {
                console.error( '[fpc-archiver] the close broke after it was sent', err );
            }
        } );

        function onSaved( res ) {
            if ( !res || !res.edit || res.edit.result !== 'Success' ) {
                fail( res );
                return;
            }
            entry.wikitext = newText;
            entry.alreadyClosed = true;
            renderBadge( entry );
            // renderBadge here surfaces the Archive button (hasResultTpl=true,
            // archived=false), but the post-close sequence below is about to
            // run that work in-place. Keep the heading buttons hidden until the
            // sequence completes (where another renderBadge with archived=true
            // hides them via the regular path).
            hideActionButtons( entry );
            updateBulkSummary();
            // Re-run rule-11 quota check because this nominator just freed a
            // slot. Other noms by the same user that were flagged "over limit"
            // should drop the pill now.
            checkQuotaLimits();
            saveWhitelist( opts.api ).catch( function () {} );
            if ( entry.isDelist ) {
                // The parking below is a promotion's. A delisting is parked
                // by FPCBot from the reviewed result just saved, at its next
                // run (see showDelistHandover).
                entry.reviewed = findResultTemplate( newText, 'FPC-delist-results-reviewed' );
                entry.unreviewed = null;
                hidePreActionInfo( opts.panel );
                removeBar( opts.panel && opts.panel.querySelector( '.fpc-archiver-bar' ) );
                var delistPreview = opts.panel && opts.panel.querySelector( '.fpc-archiver-preview' );
                if ( delistPreview ) delistPreview.style.display = 'none';
                showDelistHandover( opts.panel, result );
                setActionInProgress( entry, false );
                renderBadge( entry );
                finishKeepPanel( 'Closed: ' + result +
                    ( struckCount ? ' (' + struckCount + ' invalid vote(s) struck)' : '' ) +
                    '. FPCBot parks it at its next run.' );
                return;
            }
            // Don\'t refreshNomSection on close, that re-parses the page and
            // wipes every sibling between this nom\'s heading and the next,
            // including the post-close progress panel. The Archive flow
            // doesn\'t call this either; matching its behaviour keeps the
            // checklist visible until the user dismisses or reloads.

            // Post-close: replicate FPCBot's parking procedure in this session.
            // Bot still runs every ~30 min; every step is idempotent so both
            // agents converge to no-op once one finishes.
            var galleryLink = extractGalleryFromResultTemplate( newText );
            var counts = extractCountsFromResultTemplate( newText );
            // For alt noms, the user picked a winner, override entry.fileTitle
            // so the promotion steps (featured list, Assessments, chrono) act
            // on the chosen file rather than the one the subpage was named after.
            if ( opts.selectedAlternative && !entry.isSet ) {
                entry.fileTitle = opts.selectedAlternative;
            }
            recordPendingClose( entry, result, galleryLink );
            // Hide the closer form / preview / action bar BEFORE the
            // post-close sequence runs so the progress checklist is the
            // only thing visible in the panel, matches the Archive flow\'s
            // visual treatment instead of leaving the form rendered above
            // the progress lines.
            hidePreActionInfo( opts.panel );
            var closeBarHide = opts.panel && opts.panel.querySelector( '.fpc-archiver-bar' );
            if ( closeBarHide ) closeBarHide.style.display = 'none';
            var closePreviewHide = opts.panel && opts.panel.querySelector( '.fpc-archiver-preview' );
            if ( closePreviewHide ) closePreviewHide.style.display = 'none';
            showPostClosePanel( opts.panel, result );
            return postCloseActions( entry, result, galleryLink, counts, opts.api, function ( line ) {
                appendPostCloseLine( opts.panel, line );
                // archiveReady has no panel and shows the steps itself.
                if ( opts.onProgress ) opts.onProgress( line );
            } ).then( function ( summary ) {
                clearPending( entry.nomPage );
                appendPostCloseLine( opts.panel, summary );
                entry.archived = true;
                setActionInProgress( entry, false );
                renderBadge( entry );
                hidePreActionInfo( opts.panel );
                var closeBar = opts.panel && opts.panel.querySelector( '.fpc-archiver-bar' );
                removeBar( closeBar );
                finishKeepPanel( 'Closed: ' + result +
                    ( struckCount ? ' (' + struckCount + ' invalid vote(s) struck)' : '' ) +
                    '. ' + summary );
            }, function ( err ) {
                appendPostCloseLine( opts.panel, '✗ ' + ( ( err && err.message ) || err ) );
                if ( opts.onProgress ) opts.onProgress( '✗ ' + ( ( err && err.message ) || err ) );
                // Restore the bar so the closer can dismiss or retry.
                if ( submit ) { submit.disabled = false; submit.textContent = 'Apply close'; }
                if ( cancel ) cancel.disabled = false;
                finishKeepPanel( 'Closed: ' + result + '. Post-close had errors; FPCBot will finish remaining steps.' );
            } );
        }

        // Use `finishKeepPanel` after the post-close runs. It surfaces a toast
        // and fires onDone but leaves the panel intact so the progress log
        // stays visible (matches the Archive button's UX).
        function finishKeepPanel( msg ) {
            toast( entry, msg, { type: 'success', autoHide: true } );
            told = true;
            if ( opts.onDone ) opts.onDone( null, msg );
        }

        function done( msg ) {
            toast( entry, msg, { type: 'success', autoHide: true } );
            if ( opts.panel ) opts.panel.innerHTML = '<div class="fpc-archiver-status">' + msg + '</div>';
            if ( opts.onDone ) opts.onDone( null, msg );
        }

        function fail( e ) {
            // An Error's message is not one of its enumerable properties, so
            // JSON.stringify gives "{}" for it. That was all a closer saw when
            // the nomination had changed since the page loaded.
            var msg = ( e && e.error && e.error.info ) || ( e && e.message ) || JSON.stringify( e );
            toast( entry, 'Close failed: ' + msg, { type: 'error', autoHide: false } );
            if ( submit ) { submit.disabled = false; submit.textContent = 'Apply close'; }
            if ( cancel ) cancel.disabled = false;
            told = true;
            if ( opts.onDone ) opts.onDone( e );
        }
    }

    function norm( s ) {
        return ( s || '' ).replace( /[_\s]+/g, ' ' ).trim().toLowerCase();
    }

    // Where a panel opens: under the row of badges and buttons, which both
    // scripts look for right under the heading. Opened between the two, a
    // badge redrawn while the panel was open (the voter check of the Close
    // and Confirm panels redraws it) went into a second row above the panel,
    // and the first kept its old badge under the panel until the page was
    // reloaded (7 November 2026).
    function openPanelUnder( entry, panel ) {
        var row = entry.head.nextElementSibling,
            after = row && row.classList && row.classList.contains( 'fpc-widgets-row' ) ? row : entry.head;
        after.parentNode.insertBefore( panel, after.nextSibling );
    }

    // Shared per-heading container that sits BELOW the nom title so widgets
    // (vote buttons, close button, badges, pills) don't clutter the heading row.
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
    function refreshNomSection( nomPage, api ) {
        return api.get( {
            action: 'parse',
            page: nomPage,
            prop: 'text',
            disabletoc: 1,
            format: 'json',
            formatversion: 2
        } ).then( function ( res ) {
            if ( !res || !res.parse ) return;
            var html = typeof res.parse.text === 'string' ? res.parse.text : ( res.parse.text && res.parse.text[ '*' ] );
            if ( !html ) return;
            var targetHead = findHeadingForNom( nomPage );
            if ( !targetHead ) return;
            var tmp = document.createElement( 'div' );
            tmp.innerHTML = html;
            var parserOutput = tmp.querySelector( '.mw-parser-output' ) || tmp;
            // Drop the first heading in the parsed output (it's the nom's own
            // === File: …  ===) so we don't duplicate it.
            var firstHeading = parserOutput.querySelector( '.mw-heading' );
            if ( firstHeading ) firstHeading.remove();
            // Remove existing siblings between this heading and the NEXT nom's
            // heading, walking past sub-section headings (e.g.,
            // ====Alternative====) whose edit link still points at this nom.
            // Otherwise the alt section is left in place and the freshly
            // parsed output duplicates it.
            var current = targetHead.nextElementSibling;
            while ( current ) {
                if ( current.classList && current.classList.contains( 'mw-heading' ) ) {
                    var otherNom = headingNomPage( current );
                    if ( otherNom && otherNom !== nomPage ) break;
                    if ( !otherNom ) break;
                }
                var next = current.nextElementSibling;
                current.parentNode.removeChild( current );
                current = next;
            }
            // Insert new nodes after targetHead, preserving order.
            var nodes = Array.prototype.slice.call( parserOutput.childNodes );
            var anchor = targetHead;
            nodes.forEach( function ( node ) {
                anchor.parentNode.insertBefore( node, anchor.nextSibling );
                anchor = node;
            } );
            // Re-fire a custom event so the voter can update its prior-vote check.
            document.dispatchEvent( new CustomEvent( 'fpc-nom-refreshed', { detail: { nomPage: nomPage } } ) );
        } );
    }

    function findHeadingForNom( nomPage ) {
        var headings = document.querySelectorAll( '.mw-heading' );
        for ( var i = 0; i < headings.length; i++ ) {
            var head = headings[ i ];
            var editLink = head.querySelector( '.mw-editsection a[href*="title="]' );
            if ( !editLink ) continue;
            try {
                var url = new URL( editLink.href, location.href );
                var title = ( url.searchParams.get( 'title' ) || '' ).replace( /_/g, ' ' );
                if ( title === nomPage ) return head;
            } catch ( e ) {}
        }
        return null;
    }

    function detectUploader( wt ) {
        // The nominator is the user whose signature is closest to (immediately
        // before) the FIRST UTC timestamp in the wikitext, that signature is
        // the one the nominator added when creating the nomination.
        // Common patterns:
        //   *{{Info}} … Created by [[User:Creator]] – nominated by --[[User:Nominator]] (talk) 12:00, 1 Jan 2026 (UTC)
        //   *{{Info}} … My photo. --[[User:Nominator]] 12:00, 1 Jan 2026 (UTC)
        var tsRe = /\d{1,2}:\d{2},\s+\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\s*\(UTC\)/;
        var tsMatch = wt.match( tsRe );
        if ( !tsMatch ) {
            // Fallback to first User: anywhere.
            var fallback = wt.match( /\[\[User:([^\]|]+)/ );
            return fallback ? fallback[ 1 ].trim() : '';
        }
        var tsPos = tsMatch.index;
        var preStart = Math.max( 0, tsPos - 300 );
        var pre = wt.slice( preStart, tsPos );
        var lastUser = null;
        var re = /\[\[\s*:?\s*(?:User(?:[ _]talk)?|Special[ _]?:?[ _]?Contributions)\s*[:/]\s*([^\]|]+?)\s*(?:\|[^\]]*)?\]\]/gi;
        var m;
        while ( ( m = re.exec( pre ) ) !== null ) {
            var target = m[ 1 ].trim();
            var pgm = target.match( /^\{\{\s*(?:PAGENAME|ucfirst|lc|uc)\s*:\s*([^}]+?)\s*\}\}$/i );
            if ( pgm ) target = pgm[ 1 ].trim();
            // A colon left at the end of the link, as in extractSignerFromLine.
            target = target.replace( /[#/].*$/, '' ).replace( /:+\s*$/, '' ).trim();
            if ( target ) lastUser = canonUser( target );
        }
        return lastUser || '';
    }

    function nominationStartDate( wt ) {
        // Canonical start time is the signature on the {{Info}} "nominated by"
        // line, written by the nominator when the subpage was created. The
        // naive "earliest sig in the body" approach is unsafe. Voters or the
        // nominator sometimes paste a pre-nomination comment (e.g. a question
        // raised on the file's talk page days before the nomination) into the
        // body. That sig predates the nomination and, if used as anchor, makes
        // the script believe the 9-day voting period has already ended,
        // surfacing the Close button before voting actually finishes.
        var lines = wt.split( /\n/ );
        for ( var i = 0; i < lines.length; i++ ) {
            var l = lines[ i ];
            // Any {{Info}} line with a signature, NOT only the ones spelled
            // "nominated by": a quarter of live nominations are self-noms
            // written as "*{{Info}} My own work. --~~~~" with no such phrase,
            // and requiring it dropped them onto the unsafe earliest-signature
            // fallback below, the very failure this anchor exists to prevent.
            if ( /\{\{\s*Info\b/i.test( l ) ) {
                var t = lineSignatureTime( l );
                if ( t !== null ) return new Date( t );
            }
        }
        // Fallback: earliest sig anywhere. Kept for non-standard nominations
        // (delist/removal subpages and any nom that omits the {{Info}} line).
        var re = /(\d{1,2}):(\d{2}),\s+(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\s*\(UTC\)/g;
        var months = { January: 0, February: 1, March: 2, April: 3, May: 4, June: 5, July: 6, August: 7, September: 8, October: 9, November: 10, December: 11 };
        var oldest = null;
        var m;
        while ( ( m = re.exec( wt ) ) !== null ) {
            var d = Date.UTC( +m[ 5 ], months[ m[ 4 ] ], +m[ 3 ], +m[ 1 ], +m[ 2 ] );
            if ( oldest === null || d < oldest ) oldest = d;
        }
        return oldest !== null ? new Date( oldest ) : null;
    }

    // ─── Post-close actions (FPCBot parking procedure replica) ───────────────
    //
    // Each helper takes `api` last and never references a module-scope api,
    // because the real one is local to init(). All writes read-first and skip
    // when the target is already in the desired state, required for safe
    // coexistence with FPCBot.

    var FPC = {
        FP_PREFIX:               'Commons:Featured pictures/',
        CHRONO_PREFIX:           'Commons:Featured pictures/chronological/',
        GALLERY_LIST_PAGE_NAME:  'Commons:Featured pictures, list',
        CANDIDATE_LIST_PAGE:     'Commons:Featured picture candidates/candidate list',
        FPC_PREFIX:              'Commons:Featured picture candidates/',
        FPC_LOG_PREFIX:          'Commons:Featured picture candidates/Log/',
        MAX_LOG_ENTRIES:         100,
        USER_TALK_NS:            'User talk:',
        UNSORTED_HEADING:        'Unsorted',
        SUCCESS_KEYWORD:         'featured',
        FAIL_KEYWORD:            'not featured',
        ASSESSMENTS_RE:          /\{\{\s*[Aa]ssessments\s*(\|[\s\S]*?)\}\}/,
        // The {{Info}} paragraph only, up to the first line that opens with a
        // bullet, an indent or a heading, or a blank line. Reading on into the
        // page took a voter's "created by" and a user link for the creator and
        // sent that user a creator notice. FPCBot stops at the end of the line, but
        // that misses creators credited on a continuation line, as in Luc
        // Viatour's astronomy nominations. Measured on 704 nominations from
        // July to September 2026, this finds the same creator as before in
        // every one.
        CREATOR_RE:              /\{\{[Ii]nfo\}\}(?:[^\n]|\n(?![ \t]*[*#:=]|[ \t]*\n))+?[Cc]reated +(?:(?:and|&) +(?:[a-z]+ +)?uploaded +)?by +\[\[[Uu]ser:([^|\]\n]+)[|\]]/,
        VALID_BASIC_GALLERIES: {
            animals: 1, astronomy: 1, 'food and drink': 1, fungi: 1,
            historical: 1, 'natural phenomena': 1, 'non-photographic media': 1,
            objects: 1, 'other lifeforms': 1, people: 1, 'photo techniques': 1,
            places: 1, plants: 1, 'space exploration': 1, sports: 1
        },
        OBJECT_SECTS_IN_ARCH_RE: /(?:fences|floors|ground|ornaments|railings|stained[ _-]glass)/i,
        MONTHS: [
            'January', 'February', 'March', 'April', 'May', 'June',
            'July', 'August', 'September', 'October', 'November', 'December'
        ],
        // Sort-key constants (NFKD + diacritic strip + punctuation handling)
        SORT_TRANSLATIONS: { 'Æ': 'AE', 'æ': 'ae', 'Œ': 'OE', 'œ': 'oe',
            'Đ': 'D', 'đ': 'd', 'Ł': 'L', 'ł': 'l', 'Ø': 'O', 'ø': 'o', 'ß': 'ss' }
    };

    function wikipattern( text ) {
        // MediaWiki treats '_' and ' ' as interchangeable in titles, so the
        // idempotency check must match either form. Replace both characters
        // with the class "[ _]". (fpcbot's Python version relied on older
        // re.escape behavior to escape spaces; we do it explicitly.)
        var escaped = ( text || '' ).replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
        return escaped.replace( /[ _]/g, '[ _]' );
    }

    function bareFilename( filename ) {
        var m = ( filename || '' ).match( /^(?:File|Image):(.+?)\.\w{2,4}$/i );
        return m ? m[ 1 ].trim() : filename;
    }

    // Strip the leading "removal/", "Set/", "File:"/"Image:" prefixes from a
    // relative nom-subpage name. Mirrors fpcbot's MIDDLE_NOMINATION_NAME
    // pattern, used to derive the "clean" name FPCBot writes into
    // {{Assessments|com-nom=…}}, {{FPpromotionSet2|<setName>|…}}, and the
    // chronological-archive set title.
    function stripNomPrefixes( relPath ) {
        return ( relPath || '' ).replace(
            /^ *(?:removal *\/ *)?(?:[Ss]et *\/|(?:[Ff]ile|[Ii]mage) *:) */,
            ''
        );
    }

    function parseGalleryLink( raw ) {
        if ( !raw ) return null;
        var link = raw.replace( /[ _ ]+/g, ' ' ).trim();
        if ( link.indexOf( '%' ) >= 0 ) {
            try { link = decodeURIComponent( link ); } catch ( e ) { /* keep encoded */ }
        }
        var parts = link.split( '#' );
        var pageName = ( parts[ 0 ] || '' ).trim();
        var section = parts[ 1 ] ? parts[ 1 ].trim() : '';
        if ( !pageName ) return null;
        var basicGallery = pageName.split( '/' )[ 0 ].trim();
        return { pageName: pageName, section: section, basicGallery: basicGallery };
    }

    function nameToSortKey( name ) {
        if ( !name ) return '';
        var s;
        try {
            s = name.trim().normalize( 'NFKD' );
        } catch ( e ) {
            return name;
        }
        // Strip combining marks (diacritics)
        s = s.replace( /\p{M}+/gu, '' );
        // Apply auxiliary translations (Æ→AE, ß→ss, etc.)
        s = s.split( '' ).map( function ( ch ) {
            return Object.prototype.hasOwnProperty.call( FPC.SORT_TRANSLATIONS, ch )
                ? FPC.SORT_TRANSLATIONS[ ch ] : ch;
        } ).join( '' );
        // Remove punctuation that should disappear (quotes, soft-hyphen, zero-width)
        s = s.replace( /['"`\u00B4\u201E\u201C\u201D\u201A\u2018\u2019\u00AB\u00BB\u2039\u203A\u00AD\u200B\u200C\u200D]+/g, '' );
        // Replace separator-style punctuation with space
        s = s.replace( /[,:;?!\-()/+*^~\u00BF\u00A1\u2013\u2014\u2026\u00B7\u2022\u2020\u00A0\u037E\u0387]+/g, ' ' );
        // Strip leading whitespace + dots
        s = s.replace( /^[\s.]+/, '' );
        // Collapse whitespace runs
        s = s.replace( /\s+/g, ' ' );
        // Remove space before a stand-alone '.'
        s = s.replace( / (?=\.[^.])/g, '' );
        return s.trim();
    }

    function isSameUser( a, b ) {
        if ( !a || !b ) return false;
        return a.charAt( 0 ).toUpperCase() === b.charAt( 0 ).toUpperCase() &&
            a.slice( 1 ) === b.slice( 1 );
    }

    function fpcDelay( ms ) {
        return new Promise( function ( resolve ) { setTimeout( resolve, ms ); } );
    }

    // Wrap mw.Api deferred objects as native Promises so chaining stays clean.
    function asPromise( deferred ) {
        return new Promise( function ( resolve, reject ) {
            deferred.then( resolve, function ( code, data ) {
                var err = new Error(
                    ( data && data.error && data.error.info ) ||
                    ( typeof code === 'string' ? code : 'API error' )
                );
                err.code = ( data && data.error && data.error.code ) || code;
                err.info = ( data && data.error && data.error.info ) || '';
                reject( err );
            } );
        } );
    }

    function readWikitext( title, api ) {
        return asPromise( api.get( {
            action: 'query',
            titles: title,
            prop: 'revisions',
            rvprop: 'content|timestamp|ids',
            rvslots: 'main',
            redirects: 1,
            format: 'json',
            formatversion: 2
        } ) ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            if ( p.missing ) return { exists: false, text: '', timestamp: null, resolvedTitle: title };
            var rev = ( p.revisions && p.revisions[ 0 ] ) || {};
            return {
                exists: true,
                // Commons answers a title it cannot hold (a %27 copied from a
                // URL, a stray bracket) with `invalid` and no `missing`, so
                // `exists` alone says yes to it.
                invalid: !!p.invalid,
                text: ( rev.slots && rev.slots.main && rev.slots.main.content ) || '',
                timestamp: rev.timestamp || null,
                revid: rev.revid || null,
                resolvedTitle: p.title || title
            };
        } );
    }

    function saveWikitext( title, text, summary, api, opts ) {
        opts = opts || {};
        var params = {
            action: 'edit',
            title: title,
            summary: summary + ' (via [[User:Wilfredor/fpc-archiver.js|fpc-archiver]])',
            format: 'json',
            formatversion: 2,
            assert: 'user',
            bot: 0
        };
        // appendtext is applied on the server to whatever the page holds
        // then, so nothing written in between can be lost.
        if ( opts.append ) {
            params.appendtext = text;
        } else {
            params.text = text;
        }
        if ( opts.basetimestamp ) params.basetimestamp = opts.basetimestamp;
        if ( opts.createonly ) params.createonly = 1;
        if ( opts.nocreate )   params.nocreate   = 1;
        return asPromise( api.postWithToken( 'csrf', params ) ).then( function ( res ) {
            if ( !res || !res.edit || res.edit.result !== 'Success' ) {
                var info = ( res && res.error && res.error.info ) || 'edit failed';
                var e = new Error( info );
                e.code = res && res.error && res.error.code;
                throw e;
            }
            // MediaWiki raises no edit conflict between two edits by the same
            // account, so a close in another browser, on another device or
            // on the mobile site can save the page between our read and our
            // save, and this save then drops what it added. The revision we
            // replaced says so. Better a step that fails, naming the page,
            // than a line that is quietly gone.
            // An edit by another account in between is fine. MediaWiki then
            // either merged the two or refused ours with editconflict, and
            // oldrevid names that edit after a merge too.
            if ( opts.baserevid && res.edit.oldrevid && res.edit.oldrevid !== opts.baserevid ) {
                return ownRevisionSince( title, opts.baserevid, res.edit.oldrevid, api ).then( function ( own ) {
                    if ( own ) {
                        var over = new Error( 'Saving ' + title + ' replaced revision ' + own +
                            ', made by this account after revision ' + opts.baserevid + ' was read. ' +
                            'Check that page by hand: what that edit added may be gone.' );
                        over.code = 'overwrote';
                        throw over;
                    }
                    return res.edit;
                } );
            }
            return res.edit;
        } );
    }

    /**
     * The newest revision of a page after `since`, up to `upto`, that this
     * account made, or 0. Those are the ones MediaWiki lets a later save by
     * the same account replace without a conflict.
     *
     * When the account cannot be told, every revision counts as its own.
     *
     * @param {string} title
     * @param {number} since The revision that was read
     * @param {number} upto The revision the save replaced
     * @param {Object} api
     * @return {Promise<number>}
     */
    function ownRevisionSince( title, since, upto, api ) {
        var me = runningUserName();
        return asPromise( api.get( {
            action: 'query',
            prop: 'revisions',
            titles: title,
            rvprop: 'ids|user',
            rvstartid: upto,
            rvendid: since,
            rvlimit: 50,
            format: 'json',
            formatversion: 2
        } ) ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {},
                hit = ( p.revisions || [] ).filter( function ( r ) {
                    return r.revid !== since && ( !me || isSameUser( r.user || '', me ) );
                } )[ 0 ];
            return hit ? hit.revid : 0;
        } );
    }

    function runningUserName() {
        return typeof mw !== 'undefined' && mw.config && mw.config.get ?
            ( mw.config.get( 'wgUserName' ) || '' ) : '';
    }

    // Retry transient errors with exponential backoff (1s, 3s, 9s, 27s).
    // assertuserfailed is NOT transient, the user got logged out.
    function saveWithRetry( title, text, summary, api, opts ) {
        opts = opts || {};
        var attempts = 0;
        var maxAttempts = 4;
        function tryOnce() {
            attempts++;
            return saveWikitext( title, text, summary, api, opts ).catch( function ( err ) {
                var code = err && err.code;
                var info = ( err && ( err.info || err.message ) ) || String( err );
                if ( code === 'assertuserfailed' ) {
                    mw.notify( 'Your Commons session expired. Please refresh and log in again, half-finished actions will resume on next load.',
                        { type: 'error', autoHide: false } );
                    throw err;
                }
                var transient = code === 'editconflict' || code === 'ratelimited' ||
                    code === 'maxlag' || code === 'readonly' || code === 'badtoken' ||
                    /503|504|network|timeout/i.test( info );
                if ( !transient || attempts >= maxAttempts ) throw err;
                if ( code === 'editconflict' && opts.refetch ) {
                    return opts.refetch().then( function ( fresh ) {
                        text = opts.merge ? opts.merge( fresh ) : fresh;
                        var delay = 1000 * Math.pow( 3, attempts - 1 );
                        return fpcDelay( delay ).then( tryOnce );
                    } );
                }
                var d = 1000 * Math.pow( 3, attempts - 1 );
                return fpcDelay( d ).then( tryOnce );
            } );
        }
        return tryOnce();
    }

    // ─── Brace-balanced template-position finder (port of find_template_pos) ─
    function findTemplatePos( text, namesPattern, startPos ) {
        var re = new RegExp( '(\\{\\{\\s*(?:' + namesPattern + ')\\s*)[|{}]' );
        var sub = text.slice( startPos || 0 );
        var m = re.exec( sub );
        if ( !m ) return null;
        var baseStart = ( startPos || 0 ) + m.index;
        var lvl = 0;
        var cp = baseStart + m[ 1 ].length;
        while ( cp < text.length ) {
            var ns = text.indexOf( '{{', cp );
            var ne = text.indexOf( '}}', cp );
            if ( ne === -1 ) return null;
            if ( ns === -1 ) {
                if ( !lvl ) return { start: baseStart, stop: ne + 2 };
                lvl--; cp = ne + 2;
            } else if ( !lvl && ne < ns ) {
                return { start: baseStart, stop: ne + 2 };
            } else if ( ne < ns ) {
                lvl--; cp = ne + 2;
            } else {
                lvl++; cp = ns + 2;
            }
        }
        return null;
    }

    // ─── Extracting state from the result template we just wrote ─────────────
    function extractGalleryFromResultTemplate( wt ) {
        var t = findResultTemplate( wt, 'FPC-results-reviewed' );
        return t && t.params.gallery ? t.params.gallery.trim() : '';
    }

    function extractCountsFromResultTemplate( wt ) {
        // Use the brace-balanced parser so params in any order/whitespace work.
        var t = findResultTemplate( wt, 'FPC-results-reviewed' );
        if ( !t ) return { support: 0, oppose: 0, neutral: 0 };
        return {
            support: parseInt( t.params.support, 10 ) || 0,
            oppose:  parseInt( t.params.oppose, 10 )  || 0,
            neutral: parseInt( t.params.neutral, 10 ) || 0
        };
    }

    /**
     * The parameters of the last reviewed result on the page, which is the
     * one in force when a nomination was closed more than once. Empty when
     * there is none.
     *
     * @param {string} wt Nomination wikitext
     * @return {Object}
     */
    function currentResultParams( wt ) {
        var text = wt || '',
            re = /\{\{\s*FPC-results-reviewed\b/gi,
            last = -1,
            m;
        while ( ( m = re.exec( text ) ) !== null ) {
            last = m.index;
        }
        var t = last < 0 ? null : findResultTemplate( text.slice( last ), 'FPC-results-reviewed' );
        return ( t && t.params ) || {};
    }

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

    /**
     * A page title as a closer typed it into a template, read the way a
     * wikilink would be. Comments go, character references and %XX sequences
     * are decoded, underscores become spaces. Real alternative= values carry
     * all of these, a %27 pasted from an address bar among them, and Commons
     * rejects such a title as invalid rather than finding the file.
     *
     * @param {string} raw
     * @return {string}
     */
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
     * The file the reviewed result names in alternative=, as a title, or ''
     * when it names none. That is the file that was promoted, however the
     * nomination was closed, and FPCBot reads it from the same place.
     *
     * No case is changed here. JavaScript would turn a leading "ß" into "SS"
     * and a Georgian letter into its capital, and Commons does neither, so
     * the canonical spelling is left to the API when the file is looked up.
     *
     * @param {string} wt Nomination wikitext
     * @return {string} "File:Name.jpg" or ''
     */
    function chosenAlternative( wt ) {
        var name = titleFromWikitext( currentResultParams( wt ).alternative ),
            m = name.match( /^(?:File|Image)\s*:\s*(\S.*)$/i );
        if ( m ) {
            return 'File:' + m[ 1 ];
        }
        // A bare file name, as some closers write it. It still has to exist.
        return /^[^:]+\.(?:jpe?g|png|gif|tiff?|svg|webp|xcf|pdf|djvu|ogv|webm)$/i.test( name ) ?
            'File:' + name : '';
    }

    function extractSetFiles( wt ) {
        // Port of set_files(): first <gallery>...</gallery> block, lines starting
        // with "File:" or "Image:", or, as a fallback, any line that looks like
        // a filename with a media extension.
        var m = ( wt || '' ).match( /<gallery[^>]*>([\s\S]+?)<\/gallery>/i );
        if ( !m ) return [];
        var inside = m[ 1 ];
        var files = [];
        var re = /^[ \t]*(?:[Ff]ile|[Ii]mage)[ \t]*:([^\n|]+)/gm;
        var x;
        while ( ( x = re.exec( inside ) ) !== null ) {
            files.push( 'File:' + x[ 1 ].replace( /_/g, ' ' ).trim() );
        }
        if ( !files.length ) {
            var fallback = /^[ \t]*([^|\n:<>\[\]]+\.(?:jpe?g|tiff?|png|svg|webp|xcf))/gim;
            while ( ( x = fallback.exec( inside ) ) !== null ) {
                files.push( 'File:' + x[ 1 ].replace( /_/g, ' ' ).trim() );
            }
        }
        return files;
    }

    // ─── Talk-page guard: respect {{nobots}} / {{bots|deny=…}} ──────────────
    function talkPageAllowsBot( text, runningUser ) {
        if ( /\{\{\s*nobots\s*\}\}/i.test( text ) ) return false;
        var m = text.match( /\{\{\s*[Bb]ots\b([^}]*)\}\}/ );
        if ( !m ) return true;
        var args = m[ 1 ];
        var deny = args.match( /\|\s*deny\s*=\s*([^|}\n]+)/i );
        if ( deny ) {
            var list = deny[ 1 ].split( ',' ).map( function ( s ) { return s.trim(); } );
            if ( list.indexOf( 'all' ) >= 0 ) return false;
            if ( runningUser && list.some( function ( u ) { return isSameUser( u, runningUser ); } ) ) return false;
        }
        var allow = args.match( /\|\s*allow\s*=\s*([^|}\n]+)/i );
        if ( allow ) {
            var allowed = allow[ 1 ].split( ',' ).map( function ( s ) { return s.trim(); } );
            if ( allowed.indexOf( 'all' ) >= 0 ) return true;
            if ( runningUser && allowed.some( function ( u ) { return isSameUser( u, runningUser ); } ) ) return true;
            return false;
        }
        return true;
    }

    // ─── Subject mapping for archive categories ─────────────────────────────
    function detectSubjectPhrase( galleryLink ) {
        if ( !galleryLink ) return { phrase: 'without subject', key: '!Without' };
        var link = galleryLink.toLowerCase();
        var section = link.indexOf( '#' ) >= 0 ? link.split( '#' )[ 1 ] : '';
        var pagePath = link.split( '#' )[ 0 ];
        var parts = pagePath.split( /\s*\/\s*/ ).map( function ( p ) { return p.trim(); } );
        var basic = parts[ 0 ];
        if ( !Object.prototype.hasOwnProperty.call( FPC.VALID_BASIC_GALLERIES, basic ) ) {
            return { phrase: 'without subject', key: '!Without' };
        }
        var next = parts[ 1 ] || '';
        var subject;
        switch ( basic ) {
            case 'historical':
                subject = 'historical images'; break;
            case 'places':
                if ( next === 'architecture' )      subject = link.indexOf( 'cityscapes' ) >= 0 ? 'cityscapes and settlements' : 'architecture';
                else if ( next === 'interiors' )    subject = 'architecture';
                else if ( next === 'natural' )      subject = 'natural scenes';
                else if ( next === 'settlements' )  subject = 'cityscapes and settlements';
                else                                subject = 'places';
                break;
            case 'objects':
                if ( next === 'architectural elements' ) {
                    subject = FPC.OBJECT_SECTS_IN_ARCH_RE.test( section ) ? 'objects' : 'architecture';
                } else if ( next === 'vehicles' ) {
                    subject = 'vehicles';
                } else {
                    subject = 'objects';
                }
                break;
            default:
                subject = basic;
        }
        return {
            phrase: 'of ' + subject,
            key: subject.charAt( 0 ).toUpperCase() + subject.slice( 1 )
        };
    }

    /**
     * The gallery a nomination asks for on its "Gallery:" line, relative to
     * Commons:Featured pictures/, cleaned the way FPCBot's
     * find_gallery_of_file() and clean_gallery_link() clean it. Empty when
     * there is none. Comments and struck text do not count.
     *
     * @param {string} wt Nomination wikitext
     * @return {string} "Animals/Birds/Passeriformes#Paridae", or ''
     */
    function galleryFromNomination( wt ) {
        var m = /Gallery[^\n]+?\[\[[Cc]ommons: ?[Ff]eatured[_ ]pictures ?\/([^\n\]]+)/
            .exec( filterNomination( wt ) );
        return m ? cleanGalleryLink( m[ 1 ] ) : '';
    }

    /**
     * The nomination without what FPCBot's filter_content() leaves out:
     * comments, struck text in <s>, <strike> or <del>, <nowiki>,
     * {{Strikethrough}}, image notes and collapse boxes. The same rules, so
     * that both of them read the same Gallery line.
     *
     * @param {string} wt
     * @return {string}
     */
    function filterNomination( wt ) {
        var text = String( wt || '' )
            .replace( /<!--[\s\S]*?-->/g, '' )
            .replace( /<(s(?:trike)?|del|nowiki)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, '' );
        var pos = 0, t;
        while ( ( t = findTemplatePos( text, '[Ss]trikethrough', pos ) ) ) {
            text = text.slice( 0, t.start ) + text.slice( t.stop );
            pos = t.start;
        }
        return text
            .replace( /\{\{\s*[Ii]mageNote\s*\|[\s\S]*?\}\}[\s\S]*?\{\{\s*[iI]mageNoteEnd[\s\S]*?\}\}/g, '' )
            .replace( /\{\{\s*[Cc](?:ollapse[ _]top|ot)\s*\|[\s\S]*?\}\}[\s\S]*?\{\{\s*[Cc](?:ollapse[ _]bottom|ob)\s*\}\}/g, '' );
    }

    // gallery= as FPCBot's clean_gallery_link() reads it.
    function cleanGalleryLink( raw ) {
        // Escape by escape, as Python's unquote() decodes, so that one stray
        // "%" does not leave every other one encoded.
        return String( raw || '' ).replace( /[ _\u00A0]+/g, ' ' ).trim()
            .replace( /(?:%[0-9A-Fa-f]{2})+/g, function ( run ) {
                try { return decodeURIComponent( run ); } catch ( e ) { return run; }
            } );
    }

    /**
     * Create the archive categories a closed nomination is about to be put
     * in, when they do not exist yet, with the text FPCBot gives them.
     *
     * FPCBot creates them while it parks a nomination, but only after
     * checking that the nomination is not already in the month's category.
     * So when this script parks the first nomination of a month, or of a
     * new subject, FPCBot later skips that page and nothing ever creates
     * the category.
     *
     * @param {Object} c {year, monthCat, monthNum, statusCat, statusSuperCat,
     *     subjectCat, subject, setCat}
     * @param {Object} api
     * @return {Promise}
     */
    function ensureArchiveCategories( c, api ) {
        var header = '{{FPC archive category header|year=' + c.year + '}}',
            maintenance = c.subject.key.charAt( 0 ) === '!',
            yearCat = 'Category:' + c.year + ' featured picture candidates',
            byMonth = 'Category:' + c.year + ' featured picture candidates by month',
            byType = 'Category:' + c.year + ' featured picture candidates by type',
            typeCat = 'Category:' + c.year + ' candidates for featured picture status',
            bySubject = 'Category:' + c.year + ' featured picture candidates by subject',
            subjectSuper = 'Category:Featured picture candidates ' + c.subject.phrase;
        // Each entry is created when it is missing. The order runs from the
        // category the page names up to the supercategories, as FPCBot does.
        var wanted = [
            [ c.monthCat, header + '\n\n[[' + byMonth + '| ' + c.monthNum + ']]',
                'Created new candidate archive category for the month' ],
            [ byMonth, header + '\n\n[[' + yearCat + '| Month]]',
                'Created new candidate archive supercategory \'by month\'' ],
            [ yearCat, header + '\n\n[[Category:Featured picture candidates by year| ' + c.year + ']]',
                'Created new candidate archive supercategory for the year' ],
            [ c.statusCat, header + '\n\n[[' + typeCat + '| ]]\n[[' + c.statusSuperCat + '| ' + c.year + ']]',
                'Created new candidate archive category for the status' ],
            [ typeCat, header + '\n\n[[' + byType + '| +]]',
                'Created new candidate archive supercategory for the type' ],
            [ byType, header + '\n\n[[' + yearCat + '| Type]]',
                'Created new candidate archive supercategory \'by type\'' ],
            [ c.subjectCat, ( maintenance ?
                '{{FPC archive category header|year=' + c.year + '|maintenance=yes}}' : header ) +
                '\n\n[[' + bySubject + '|' + c.subject.key + ']]\n[[' + subjectSuper + '| ' + c.year + ']]',
                'Created new candidate archive category for the subject' ],
            [ bySubject, header + '\n\n[[' + yearCat + '| Subject]]',
                'Created new candidate archive supercategory \'by subject\'' ],
            [ subjectSuper, ( maintenance ? '{{FPC archive category header|maintenance=yes}}' :
                '{{FPC archive category header}}' ) +
                '\n\n[[Category:Featured picture candidates by subject|' + c.subject.key + ']]',
                'Created new candidate archive supercategory for the subject' ]
        ];
        if ( c.setCat ) {
            wanted.push( [ c.setCat, header + '\n\n[[' + byType + '| >]]\n' +
                '[[Category:Featured picture set nominations| ' + c.year + ']]',
                'Created new candidate archive category for set nominations' ] );
        }
        return asPromise( api.get( {
            action: 'query',
            titles: wanted.map( function ( w ) { return w[ 0 ]; } ).join( '|' ),
            format: 'json',
            formatversion: 2
        } ) ).then( function ( res ) {
            var missing = {};
            ( ( res.query && res.query.pages ) || [] ).forEach( function ( p ) {
                if ( p.missing ) missing[ p.title ] = true;
            } );
            return wanted.reduce( function ( chain, w ) {
                if ( !missing[ w[ 0 ] ] ) return chain;
                return chain.then( function () {
                    return saveWithRetry( w[ 0 ], w[ 1 ], w[ 2 ], api, { createonly: 1 } )
                        .then( null, function ( err ) {
                            // Somebody else created it a moment ago.
                            if ( err && err.code === 'articleexists' ) return null;
                            throw err;
                        } );
                } );
            }, Promise.resolve() );
        } );
    }

    function statusCatNames( year, status ) {
        var s = status;
        if ( s === 'featured' || s === 'delisted' ) s = 'successful';
        else if ( s === 'not featured' || s === 'not delisted' ) s = 'unsuccessful';
        // else: keep withdrawn/FPXed/FPDed as-is
        // Status / supercat both use "candidates for featured picture status"
        // (canonical on Commons, matches FPCBot). Earlier versions of this
        // script used "featured picture candidates" which created phantom
        // categories that nothing else linked to.
        return {
            statusCat: 'Category:' + year + ' ' + s + ' candidates for featured picture status',
            superCat:  'Category:' + ( s.charAt( 0 ).toUpperCase() + s.slice( 1 ) ) +
                ' candidates for featured picture status'
        };
    }

    // ─── Pre-flight validations ─────────────────────────────────────────────
    function preflightAuth( api ) {
        return asPromise( api.get( {
            action: 'query', meta: 'userinfo', format: 'json', formatversion: 2
        } ) ).then( function ( res ) {
            var u = res.query && res.query.userinfo;
            if ( !u || u.anon !== undefined ) {
                throw new Error( 'Not logged in. Cannot perform post-close actions.' );
            }
            return u.name;
        } );
    }


    // ─── STEP G: archive categories on nom subpage ─────────────────────────
    function addArchiveCategories( entry, status, galleryLink, api ) {
        var subpageName = entry.nomPage;
        var now = new Date();
        var year = now.getUTCFullYear();
        var monthName = FPC.MONTHS[ now.getUTCMonth() ];
        var monthCat = 'Category:' + monthName + ' ' + year + ' featured picture candidates';
        return readWikitext( subpageName, api ).then( function ( page ) {
            if ( !page.exists ) throw new Error( 'Nom subpage vanished' );
            var oldText = page.text;
            if ( oldText.indexOf( monthCat ) >= 0 ) {
                return { skipped: true };
            }
            var statusCats = statusCatNames( year, status );
            // The subject comes from where FPCBot takes it. For a featured
            // picture that is gallery= in the result, cleaned. For anything
            // else it is the nomination's own Gallery line, because gallery=
            // is written only when the picture is featured. Reading gallery=
            // for those too is how a nomination that failed or was withdrawn
            // was always filed "without subject", 104 of the 109 pages in
            // that category for 2026.
            var subject = detectSubjectPhrase( status === 'featured' ?
                cleanGalleryLink( galleryLink ) : galleryFromNomination( oldText ) );
            var subjectCat = 'Category:' + year + ' featured picture candidates ' + subject.phrase;
            var cats = [ monthCat, statusCats.statusCat, subjectCat ];
            if ( entry.isSet ) {
                cats.push( 'Category:' + year + ' featured picture set nominations' );
            }
            // Sort key from the bare nom base name. Strip:
            //   1. FPC subpage prefix,
            //   2. trailing /N renomination index,
            //   3. File:/Image: namespace,
            //   4. file extension, without (3) the sort key would start with
            //      "." and sort under punctuation instead of the actual letter.
            var bareNom = subpageName
                .replace( /^Commons:Featured picture candidates\//, '' )
                .replace( /\/\d+\s*$/, '' )
                .replace( /^File:/i, '' )
                .replace( /\.[A-Za-z0-9]{2,5}$/, '' );
            var key = nameToSortKey( bareNom );
            var newText = oldText.replace( /\s+$/, '' ) + '\n\n<noinclude>\n' +
                '{{DEFAULTSORT:' + key + '}}\n' +
                cats.map( function ( c ) { return '[[' + c + ']]\n'; } ).join( '' ) +
                '</noinclude>';
            var summary = 'Added candidate archive categories ' +
                cats.map( function ( c ) { return '[[' + c + ']]'; } ).join( ', ' );
            // Before the page names them, so that a failure here fails the
            // step while the retry can still see there is work to do.
            return ensureArchiveCategories( {
                year: year,
                monthCat: monthCat,
                monthNum: ( now.getUTCMonth() + 1 ).toString().padStart( 2, '0' ),
                statusCat: statusCats.statusCat,
                statusSuperCat: statusCats.superCat,
                subjectCat: subjectCat,
                subject: subject,
                setCat: entry.isSet ? cats[ 3 ] : ''
            }, api ).then( function () {
                // Creating categories can take ten saves at the start of a
                // year, long enough for a comment to land on the nomination.
                return readWikitext( subpageName, api );
            } ).then( function ( fresh ) {
                if ( fresh.text.indexOf( monthCat ) >= 0 ) {
                    return { skipped: true };
                }
                return saveWithRetry( fresh.resolvedTitle || subpageName,
                    fresh.text.replace( /\s+$/, '' ) + newText.slice( oldText.replace( /\s+$/, '' ).length ),
                    summary, api, {
                        basetimestamp: fresh.timestamp,
                        baserevid: fresh.revid
                    } ).then( function () { return { skipped: false }; } );
            } );
        } );
    }

    // ─── STEP H: append to monthly log (with auto-rotation at 100) ──────────
    function addToLog( subpageName, status, api ) {
        var now = new Date();
        var year = now.getUTCFullYear();
        var monthName = FPC.MONTHS[ now.getUTCMonth() ];
        var monthNum = ( now.getUTCMonth() + 1 ).toString().padStart( 2, '0' );
        // Match fpcbot: find the LAST existing log part for this month, then
        // try writing there. Only if that part is full do we start a new one.
        // Starting at part 1 unconditionally would write to a stale earlier
        // part if a higher-numbered part already exists.
        function findLastExistingPart( i ) {
            var name = FPC.FPC_LOG_PREFIX + monthName + ' ' + year + '-' + ( i + 1 );
            return readWikitext( name, api ).then( function ( page ) {
                if ( page.exists ) return findLastExistingPart( i + 1 );
                return i; // last existing part is `i`; first non-existing is i+1
            } );
        }
        // Anchored on the whole transclusion, the way removeFromCandidateList
        // does it. Unanchored, wikipattern('…/File:B.jpg') also matches inside
        // '{{…/File:B.jpg/2}}', so a renomination made the script believe the
        // original was already logged and silently skip it.
        var entryRe = new RegExp( '\\{\\{\\s*' + wikipattern( subpageName ) + '\\s*\\}\\}' );

        return findLastExistingPart( 0 ).then( function ( startPart ) {
            // Look for the entry across EVERY existing part, not just the one
            // about to be written. Checking only the target part meant that
            // once a month rolled over to part 2, a nomination already sitting
            // in part 1 was logged a second time.
            var scan = Promise.resolve( false );
            for ( var i = 1; i <= startPart; i++ ) {
                ( function ( n ) {
                    scan = scan.then( function ( found ) {
                        if ( found ) return true;
                        return readWikitext( FPC.FPC_LOG_PREFIX + monthName + ' ' + year + '-' + n, api )
                            .then( function ( p ) { return p.exists && entryRe.test( p.text ); },
                                function () { return false; } );
                    } );
                } )( i );
            }
            return scan.then( function ( already ) {
                if ( already ) return { skipped: true, reason: 'already in this month\'s log' };
                return writeToLog( startPart );
            } );

            function writeToLog( startPart ) {
            // startPart === 0 → no log for the month yet, start fresh at 1.
            // startPart >= 1 → use that part; if full, roll to next.
            var partNo = Math.max( 1, startPart );
            function tryPart() {
                var logPageName = FPC.FPC_LOG_PREFIX + monthName + ' ' + year + '-' + partNo;
                return readWikitext( logPageName, api ).then( function ( page ) {
                    if ( page.exists ) {
                        if ( entryRe.test( page.text ) ) {
                            return { skipped: true };
                        }
                        var count = ( page.text.match( /\{\{\s*Commons:Featured picture candidates\/[^}]+?\s*\}\}/g ) || [] ).length;
                        if ( count >= FPC.MAX_LOG_ENTRIES ) {
                            partNo++;
                            return tryPart();
                        }
                        var summary = 'Added [[' + subpageName + ']] (' + status + ')';
                        return saveWithRetry( page.resolvedTitle || logPageName,
                            '\n{{' + subpageName + '}}', summary, api, { append: true, nocreate: 1 }
                        ).then( function () {
                            return confirmSaved( page.resolvedTitle || logPageName, entryRe, api );
                        } );
                    } else {
                        var freshText = '{{FPC log page header|month=' + monthNum +
                            '|year=' + year + '|part=' + partNo + '}}\n\n' +
                            '{{' + subpageName + '}}';
                        var freshSummary = 'Started new log page, added [[' + subpageName + ']] (' + status + ')';
                        return saveWithRetry( logPageName, freshText, freshSummary, api, {
                            createonly: 1
                        } ).then( function () { return { skipped: false }; } );
                    }
                } );
            }
            return tryPart();
            }
        } );
    }

    /**
     * Read the page back and make sure the line just added is on it.
     *
     * The serialised closes are what stops two of them overwriting each
     * other. This is the check that the save really holds, so a line that is
     * gone again fails the step, the nomination stays in the candidate list
     * and the retry journal puts it back, instead of being lost without
     * anybody noticing for four months.
     *
     * @param {string} title
     * @param {RegExp} entryRe
     * @param {Object} api
     * @return {Promise} {skipped: false}, or rejects
     */
    function confirmSaved( title, entryRe, api ) {
        return readWikitext( title, api ).then( function ( page ) {
            if ( !page.exists || !entryRe.test( page.text ) ) {
                throw new Error( 'The new line is not on ' + title +
                    ' after saving it, so another edit has taken it out' );
            }
            return { skipped: false };
        } );
    }

    // ─── STEP I: remove transclusion from candidate list ───────────────────
    function removeFromCandidateList( subpageName, status, api ) {
        return readWikitext( FPC.CANDIDATE_LIST_PAGE, api ).then( function ( page ) {
            if ( !page.exists ) throw new Error( 'Candidate list page missing' );
            var pattern = new RegExp( ' *\\{\\{\\s*' + wikipattern( subpageName ) + '\\s*\\}\\} *\\n?' );
            var newText = page.text.replace( pattern, '' );
            if ( newText === page.text ) return { skipped: true };
            var summary = 'Removed [[' + subpageName + ']] (' + status + ')';
            return saveWithRetry( page.resolvedTitle || FPC.CANDIDATE_LIST_PAGE, newText, summary, api, {
                basetimestamp: page.timestamp,
                baserevid: page.revid
            } ).then( function () { return { skipped: false }; } );
        } );
    }

    // ─── STEP A: prepend to Commons:Featured pictures, list ────────────────
    function addToFeaturedList( fileTitle, basicGallery, api ) {
        return readWikitext( FPC.GALLERY_LIST_PAGE_NAME, api ).then( function ( page ) {
            if ( !page.exists ) throw new Error( FPC.GALLERY_LIST_PAGE_NAME + ' is missing' );
            if ( new RegExp( wikipattern( fileTitle ) ).test( page.text ) ) {
                return { skipped: true };
            }
            var escSection = basicGallery.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
            var re = new RegExp(
                '\\n==\\s*\\{\\{\\{\\s*\\d+\\s*\\|\\s*(' + escSection + ')\\s*\\}\\}\\}\\s*==\\s*' +
                '<gallery[^\\n>]*>([\\s\\S]+?)</gallery>',
                'i'
            );
            var m = re.exec( page.text );
            if ( !m ) {
                throw new Error( 'Cannot find section ' + basicGallery + ' on ' + FPC.GALLERY_LIST_PAGE_NAME );
            }
            var realSection = m[ 1 ];
            // Body sits between the opening "<gallery...>" tag and "</gallery>".
            // Locate by tag boundary (robust against body strings that happen
            // to look like the heading).
            var openTagPos = m[ 0 ].indexOf( '<gallery' );
            var openEndPos = m[ 0 ].indexOf( '>', openTagPos ) + 1;
            var closePos = m[ 0 ].lastIndexOf( '</gallery>' );
            var bodyStart = m.index + openEndPos;
            var bodyEnd = m.index + closePos;
            var oldBody = page.text.slice( bodyStart, bodyEnd );
            var entries = oldBody.trim().split( /\n/ );
            var keep = entries.slice( 0, 3 ).map( function ( s ) { return s.trim(); } ).filter( Boolean ).join( '\n' );
            var newBody = '\n' + fileTitle + '|' + bareFilename( fileTitle ) +
                ( keep ? '\n' + keep : '' ) + '\n';
            var newText = page.text.slice( 0, bodyStart ) + newBody + page.text.slice( bodyEnd );
            var summary = 'Added [[' + fileTitle + ']] to section \'' + realSection + '\'';
            return saveWithRetry( page.resolvedTitle || FPC.GALLERY_LIST_PAGE_NAME, newText, summary, api, {
                basetimestamp: page.timestamp,
                baserevid: page.revid
            } ).then( function () { return { skipped: false }; } );
        } );
    }

    // ─── STEP B: add to gallery page ───────────────────────────────────────
    function findGalleryInsertionPlace( gallery, oldText ) {
        if ( !gallery.section ) {
            return { warning: 'No section anchor; using Unsorted.' };
        }
        // Same idea as fpcbot: spaces before colons are optional in the anchor.
        // Also tolerate U+00A0 (non-breaking space), FP gallery section
        // headings like "Subfamily : Asteroideae" use nbsp from a template,
        // not a regular space, but users / our tree-browser send a regular
        // space. Treating any whitespace-ish run as equivalent makes the
        // match work either way.
        var esc = gallery.section.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
        // Build the matcher in ONE pass. The old two-pass replace corrupted
        // its own output: the space inside a just-inserted nbsp character
        // class was re-matched by the second pass and mangled the class, so
        // EVERY anchor containing a colon failed to match and the file was
        // parked under 'Unsorted' (e.g. the taxonomic 'Family : Muridae' /
        // 'Subfamily : Asteroideae' gallery headings). Around a colon the
        // surrounding whitespace is optional; any other whitespace run
        // tolerates a regular space or U+00A0 (nbsp, used by some templates).
        esc = esc.replace( /[ \u00a0]*:[ \u00a0]*|[ \u00a0]+/g, function ( seg ) {
            return seg.indexOf( ':' ) >= 0 ? '[ \\u00a0]*:[ \\u00a0]*' : '[ \\u00a0]+';
        } );
        var headRe = new RegExp( '\\n=+[ \\u00a0]*(' + esc + ')[ \\u00a0]*=+(?:[ \\u00a0]*\\n)+', 'i' );
        var m = headRe.exec( oldText );
        if ( !m ) return { warning: 'Section anchor not found.' };
        var realSection = m[ 1 ];
        // After the heading we allow at most one non-heading line OR a comment
        // block before the associated <gallery>. Split into two capture groups
        // so we know both the "after tag" pos AND where trailing whitespace
        // ends, replicates fpcbot's slice(match.end(1), match.end(0)).
        var afterPos = m.index + m[ 0 ].length;
        var sub = oldText.slice( afterPos );
        var assocRe = /^((?:[^<= \n][^\n]+\n\s*| *<!--[\s\S]+?-->\s*)?<gallery\b[^>]*>)(\s*)/;
        var am = assocRe.exec( sub );
        if ( !am ) return { warning: 'Heading not followed by <gallery>.' };
        if ( realSection === FPC.UNSORTED_HEADING ) {
            return { warning: 'Anchor is Unsorted section itself.' };
        }
        return {
            realSection: realSection,
            start: afterPos + am[ 1 ].length,
            end:   afterPos + am[ 0 ].length
        };
    }

    function findUnsortedInsertionPlace( oldText ) {
        var start = oldText.lastIndexOf( '<gallery' );
        if ( start < 0 ) return null;
        var re = />(?: *\n)*/;
        var m = re.exec( oldText.slice( start ) );
        if ( !m ) return null;
        // Replace the slice [bracket+1, end-of-trailing-newlines), matches
        // fpcbot's slice(match.start(0) + 1, match.end(0)).
        return {
            start: start + m.index + 1,
            end:   start + m.index + m[ 0 ].length
        };
    }

    /**
     * The heading of the section a file is listed under on a gallery page, or
     * '' when the file is not on it or sits above the first heading.
     *
     * @param {string} text Gallery page wikitext
     * @param {string} fileTitle
     * @return {string}
     */
    function sectionHolding( text, fileTitle ) {
        var found = new RegExp( wikipattern( fileTitle ) ).exec( text || '' );
        if ( !found ) {
            return '';
        }
        var before = text.slice( 0, found.index ),
            headingRe = /^=+[ \t]*(.+?)[ \t]*=+[ \t]*$/gm,
            heading = '',
            h;
        while ( ( h = headingRe.exec( before ) ) !== null ) {
            heading = h[ 1 ];
        }
        return heading;
    }

    function addToGalleryPage( fileTitles, gallery, api ) {
        var fullPageName = FPC.FP_PREFIX + gallery.pageName;
        return readWikitext( fullPageName, api ).then( function ( page ) {
            if ( !page.exists ) throw new Error( 'Gallery page ' + fullPageName + ' missing' );
            var newFiles = fileTitles.filter( function ( f ) {
                return !( new RegExp( wikipattern( f ) ).test( page.text ) );
            } );
            if ( !newFiles.length ) {
                // Already listed, by an earlier run that stopped before the
                // notices or by somebody else. Say under which heading, so the
                // notices link where the picture is and not where the
                // nomination guessed it would go.
                return { skipped: true, listedIn: sectionHolding( page.text, fileTitles[ 0 ] ) };
            }
            var entries = newFiles.map( function ( f ) {
                return f + '|' + bareFilename( f ) + '\n';
            } ).join( '' );
            var place = findGalleryInsertionPlace( gallery, page.text );
            var startPos, endPos, sectionLabel, landedIn;
            if ( place.start != null ) {
                startPos = place.start;
                endPos = place.end;
                sectionLabel = 'section \'' + place.realSection + '\'';
                landedIn = place.realSection;
            } else {
                var unsorted = findUnsortedInsertionPlace( page.text );
                if ( !unsorted ) {
                    throw new Error( 'No Unsorted section on ' + fullPageName );
                }
                startPos = unsorted.start;
                endPos = unsorted.end;
                sectionLabel = 'the \'Unsorted\' section';
                landedIn = FPC.UNSORTED_HEADING;
            }
            // Put each entry on its own line. Write a newline after the
            // <gallery...> opening tag, then the entries (each already ends in
            // `\n`). This matches FPCBot's one-entry-per-line format, which
            // external gallery-scanning tools rely on. The replaced slice
            // [startPos,endPos) already consumed the whitespace that followed
            // the opening tag, so writing exactly one leading `\n` keeps it at
            // a single newline and does NOT accumulate blank lines over
            // repeated promotions.
            var newText = page.text.slice( 0, startPos ) + '\n' + entries +
                page.text.slice( endPos );
            var first = newFiles[ 0 ];
            var summary = 'Added [[' + first + ']]' +
                ( newFiles.length > 1 ? ' and ' + ( newFiles.length - 1 ) + ' more set file(s)' : '' ) +
                ' to ' + sectionLabel;
            return saveWithRetry( page.resolvedTitle || fullPageName, newText, summary, api, {
                basetimestamp: page.timestamp,
                baserevid: page.revid
            } ).then( function () {
                // Where it ACTUALLY landed, which is not always where the
                // nomination said it would: an anchor that matches no heading,
                // or no anchor at all, sends the file to 'Unsorted'.
                return { skipped: false, section: landedIn };
            } );
        } );
    }

    // ─── STEP B2: make the result box point where the picture really is ────
    /**
     * The gallery link on the nomination is what the nominator follows to see
     * their picture in the FP gallery, and a bare page name drops them at the
     * top of a page that can hold seventy sections and hundreds of images,
     * reported by a nominator on 2026-08-24, whose picture was findable only by
     * searching the page. The section is known once the image has been placed,
     * so the link is rewritten to carry it. Nothing else in the template is
     * touched, and a link that already names the right section is left alone.
     *
     * @param {string} nomPage
     * @param {Object} gallery Parsed gallery link ({pageName, section})
     * @param {string} landedIn The heading the file was actually written under
     * @param {Object} api
     * @return {Promise}
     */
    /**
     * Put a new value in the `gallery=` parameter of the results template.
     *
     * @param {string} text Nomination wikitext
     * @param {string} wanted New value, "Path#Section"
     * @return {string|null} the new text, or null when there is nothing to do
     */
    function replaceGalleryParam( text, wanted ) {
        var re = /(\{\{\s*FPC-results-reviewed\b[^}]*?\|\s*gallery\s*=\s*)([^|}]*)/i,
            m = re.exec( String( text || '' ) );
        if ( !m || m[ 2 ].trim() === wanted ) {
            return null;                     // no parameter, or already right
        }
        return text.slice( 0, m.index + m[ 1 ].length ) + wanted +
            text.slice( m.index + m[ 0 ].length );
    }

    function fixGalleryAnchor( nomPage, gallery, landedIn, api ) {
        if ( !landedIn || landedIn === gallery.section ) {
            return Promise.resolve( { skipped: true, reason: 'already points at ' +
                ( gallery.section || 'nothing to fix' ) } );
        }
        var wanted = gallery.pageName + '#' + landedIn;
        return readWikitext( nomPage, api ).then( function ( page ) {
            if ( !page.exists ) {
                return { skipped: true, reason: 'nomination page is gone' };
            }
            var rewritten = replaceGalleryParam( page.text, wanted );
            if ( !rewritten ) {
                return { skipped: true, reason: 'nothing to correct' };
            }
            var newText = rewritten;
            return saveWithRetry( page.resolvedTitle || nomPage, newText,
                'Pointing the gallery link at the section the image was added to (' +
                landedIn + ') (via [[User:Wilfredor/fpc-archiver.js|fpc-archiver]])',
                api, { basetimestamp: page.timestamp, baserevid: page.revid }
            ).then( function () { return { skipped: false }; } );
        } );
    }

    // ─── STEP C: {{Assessments}} on File: page ─────────────────────────────
    function updateAssessmentsTemplate( oldText, featuredVal, comNom ) {
        var m = FPC.ASSESSMENTS_RE.exec( oldText );
        if ( !m ) return { found: false, upToDate: false, newText: oldText };
        var paramStart = m.index + m[ 0 ].indexOf( m[ 1 ] );
        var paramEnd = paramStart + m[ 1 ].length;
        var params = m[ 1 ];
        var fstr = String( featuredVal );
        var fre = /\|\s*featured\s*=\s*(\w+)/;
        var fm = fre.exec( params );
        var afterIdx;
        if ( fm ) {
            if ( fm[ 1 ] !== fstr ) {
                var fValStart = fm.index + fm[ 0 ].indexOf( fm[ 1 ] );
                params = params.slice( 0, fValStart ) + fstr + params.slice( fValStart + fm[ 1 ].length );
                afterIdx = fValStart + fstr.length;
            } else {
                afterIdx = fm.index + fm[ 0 ].length;
            }
        } else {
            params += '|featured=' + fstr;
            afterIdx = params.length;
        }
        var cre = /\|\s*(com-nom|subpage)\s*=\s*(.+?)\s*(?:$|[{}|\n])/;
        var cm = cre.exec( params );
        if ( cm ) {
            var nameStart = cm.index + cm[ 0 ].indexOf( cm[ 1 ] );
            if ( cm[ 1 ] === 'subpage' ) {
                params = params.slice( 0, nameStart ) + 'com-nom' + params.slice( nameStart + 'subpage'.length );
            }
            // Recompute value position after potential rename (length is equal so positions unchanged).
            var valRe = /\|\s*com-nom\s*=\s*(.+?)\s*(?:$|[{}|\n])/;
            var cm2 = valRe.exec( params );
            if ( cm2 && cm2[ 1 ] !== comNom ) {
                var valStart = cm2.index + cm2[ 0 ].indexOf( cm2[ 1 ] );
                params = params.slice( 0, valStart ) + comNom + params.slice( valStart + cm2[ 1 ].length );
            }
        } else {
            params = params.slice( 0, afterIdx ) + '|com-nom=' + comNom + params.slice( afterIdx );
        }
        if ( params === m[ 1 ] ) {
            return { found: true, upToDate: true, newText: oldText };
        }
        var newText = oldText.slice( 0, paramStart ) + params + oldText.slice( paramEnd );
        return { found: true, upToDate: false, newText: newText };
    }

    function addAssessments( fileTitle, subpageRel, api ) {
        return readWikitext( fileTitle, api ).then( function ( page ) {
            if ( !page.exists ) return { skipped: true, reason: 'file page missing' };
            var oldText = page.text;
            var result = updateAssessmentsTemplate( oldText, 1, subpageRel );
            var newText;
            if ( result.found ) {
                if ( result.upToDate ) return { skipped: true };
                newText = result.newText;
            } else {
                var tmpl = '{{Assessments|featured=1|com-nom=' + subpageRel + '}}';
                var end = 0;
                var lh = /\n== *\{\{ *int:license-header *\}\} *==/.exec( oldText );
                if ( lh ) {
                    end = lh.index;
                } else {
                    var loc = findTemplatePos( oldText, '(?:[Oo]bject[ _])?[Ll]ocation(?:[ _]dec)?', 0 );
                    if ( loc ) {
                        end = loc.stop;
                    } else {
                        var info = findTemplatePos( oldText, '[Ii]nformation|[Aa]rtwork|[Pp]hotograph|[Aa]rt[ _][Pp]hoto', 0 );
                        if ( info ) end = info.stop;
                    }
                }
                if ( end ) {
                    newText = oldText.slice( 0, end ).replace( /\s+$/, '' ) + '\n' + tmpl + '\n\n' +
                        oldText.slice( end ).replace( /^\s+/, '' );
                } else {
                    newText = tmpl + '\n\n' + oldText.replace( /^\s+/, '' );
                }
            }
            return saveWithRetry( page.resolvedTitle || fileTitle, newText, 'FP promotion', api, {
                basetimestamp: page.timestamp,
                baserevid: page.revid
            } ).then( function () { return { skipped: false }; } );
        } );
    }

    // ─── STEP C2: FP assessment in structured data (P6731) ─────────────────
    // The structured-data twin of {{Assessments|featured=1}}. The claim
    // "Commons quality assessment" (P6731) = "Wikimedia Commons featured
    // picture" (Q63348049), qualified with the promotion date (P580).
    // FPCBot implements this (fpc.py add_assessment_to_media_info) but has
    // had the call disabled since 2026-04-01, and no other bot fills the gap,
    // so barely 6% of new FPs carry the claim even though it is step 6 of
    // "What to do after voting is finished".
    var FP_ASSESSMENT_ITEM = 63348049;

    function hasFpAssessmentClaim( claims ) {
        var list = ( claims && claims.P6731 ) || [];
        return list.some( function ( c ) {
            var v = c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
            return !!v && ( v.id === 'Q' + FP_ASSESSMENT_ITEM ||
                v[ 'numeric-id' ] === FP_ASSESSMENT_ITEM );
        } );
    }

    // Wikibase time values need the leading "+" and a nulled-out time part;
    // precision 11 = day, the finest Wikidata actually stores (T57755).
    function fpAssessmentStatement( day ) {
        return {
            mainsnak: {
                snaktype: 'value',
                property: 'P6731',
                datatype: 'wikibase-item',
                datavalue: {
                    value: {
                        'entity-type': 'item',
                        'numeric-id': FP_ASSESSMENT_ITEM,
                        id: 'Q' + FP_ASSESSMENT_ITEM
                    },
                    type: 'wikibase-entityid'
                }
            },
            type: 'statement',
            rank: 'normal',
            qualifiers: {
                P580: [ {
                    snaktype: 'value',
                    property: 'P580',
                    datatype: 'time',
                    datavalue: {
                        value: {
                            time: '+' + day + 'T00:00:00Z',
                            precision: 11,
                            before: 0,
                            after: 0,
                            timezone: 0,
                            calendarmodel: 'http://www.wikidata.org/entity/Q1985727'
                        },
                        type: 'time'
                    }
                } ]
            },
            'qualifiers-order': [ 'P580' ]
        };
    }

    function addMediaInfoAssessment( fileTitle, day, api ) {
        // redirects:1 to match readWikitext, a file renamed between
        // nomination and close leaves a redirect behind, and the MediaInfo
        // entity that matters is the TARGET's, not the redirect's (STEP C
        // writes {{Assessments}} to the target for the same reason).
        return asPromise( api.get( {
            action: 'query', titles: fileTitle, prop: 'info', redirects: 1,
            format: 'json', formatversion: 2
        } ) ).then( function ( res ) {
            var p = res.query && res.query.pages && res.query.pages[ 0 ];
            if ( !p || p.missing || !p.pageid ) return { skipped: true, reason: 'file page missing' };
            var mid = 'M' + p.pageid;
            // A file with no structured data at all has no MediaInfo entity
            // yet, and wbgetclaims then answers "no-such-entity". That single
            // code is an empty claim set, not a failure, wbeditentity creates
            // the entity on save. Every OTHER error must propagate. Treating a
            // transient 503/maxlag as "no claims" would add a SECOND P6731
            // claim to a file that already has one, and nothing downstream
            // would notice.
            return asPromise( api.get( {
                action: 'wbgetclaims', entity: mid, property: 'P6731',
                format: 'json', formatversion: 2
            } ) ).then( function ( r ) { return r.claims || {}; }, function ( err ) {
                if ( err && err.code === 'no-such-entity' ) return {};
                throw err;
            } )
                .then( function ( claims ) {
                    // Only the FP value blocks. A file may legitimately carry
                    // P6731 for its Quality Image status (Q63348069) and must
                    // still get the featured-picture claim alongside it.
                    if ( hasFpAssessmentClaim( claims ) ) {
                        return { skipped: true, reason: 'claim already present' };
                    }
                    return asPromise( api.postWithToken( 'csrf', {
                        action: 'wbeditentity',
                        id: mid,
                        baserevid: p.lastrevid,
                        data: JSON.stringify( { claims: [ fpAssessmentStatement( day ) ] } ),
                        summary: 'FP promotion: Commons quality assessment = featured picture' +
                            ' (via [[User:Wilfredor/fpc-archiver.js|fpc-archiver]])',
                        format: 'json',
                        formatversion: 2,
                        assert: 'user',
                        bot: 0
                    } ) ).then( function ( r ) {
                        if ( !r || !r.success ) throw new Error( 'structured-data edit failed' );
                        return { skipped: false };
                    } );
                } );
        } );
    }

    // ─── STEP D: chronological archive ─────────────────────────────────────
    function fetchUploader( fileTitle, api ) {
        return asPromise( api.get( {
            action: 'query', titles: fileTitle, prop: 'imageinfo',
            iiprop: 'user', iilimit: 'max', format: 'json', formatversion: 2
        } ) ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var ii = p.imageinfo || [];
            if ( !ii.length ) return null;
            return ii[ ii.length - 1 ].user || null;
        } );
    }

    function fetchNominator( nomPage, api ) {
        return asPromise( api.get( {
            action: 'query', titles: nomPage, prop: 'revisions',
            rvprop: 'user', rvlimit: 1, rvdir: 'newer',
            format: 'json', formatversion: 2
        } ) ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var revs = p.revisions || [];
            return revs.length ? revs[ 0 ].user : null;
        } );
    }

    function detectCreator( wt ) {
        var m = ( wt || '' ).match( FPC.CREATOR_RE );
        return m ? m[ 1 ].replace( /_/g, ' ' ).trim() : '';
    }

    function userLink( name ) {
        // When the name is missing, write the bare string "Unknown" (matches
        // fpcbot, which returns it from nominator()/uploader() without a
        // wikilink so we don't pollute the wiki with redlinks to the
        // non-existent User:Unknown page).
        return name ? '[[User:' + name + '|' + name + ']]' : 'Unknown';
    }

    function addToCurrentMonth( fileTitles, entry, gallery, counts, api ) {
        var firstFile = fileTitles[ 0 ];
        var now = new Date();
        var year = now.getUTCFullYear();
        var monthName = FPC.MONTHS[ now.getUTCMonth() ];
        var monthNum = ( now.getUTCMonth() + 1 ).toString().padStart( 2, '0' );
        var monthPage = FPC.CHRONO_PREFIX + monthName + ' ' + year;
        return readWikitext( monthPage, api ).then( function ( page ) {
            var oldText = page.exists ? page.text : '';
            var jobLabel;
            var count;
            if ( oldText ) {
                if ( new RegExp( wikipattern( firstFile ) ).test( oldText ) ) {
                    return { skipped: true };
                }
                var galRe = /<gallery\b[^>]*>(\n[\s\S]*?)<\/gallery>/;
                var gm = galRe.exec( oldText );
                if ( !gm ) {
                    throw new Error( 'No <gallery> on ' + monthPage );
                }
                count = ( gm[ 1 ].match( /\n/g ) || [ '' ] ).length;
                jobLabel = 'Added';
            } else {
                oldText = '== ' + monthName + ' ' + year + ' ==\n' +
                    '<noinclude>[[Category:Featured picture candidate chronological archives| ' +
                    year + ' ' + monthNum + ']]</noinclude>\n' +
                    '<gallery>\n</gallery>';
                count = 1;
                jobLabel = 'Started new chronological archive page, added';
            }
            // Resolve creator/uploader/nominator
            return Promise.all( [
                fetchNominator( entry.nomPage, api ),
                fetchUploader( firstFile, api )
            ] ).then( function ( arr ) {
                var nominator = arr[ 0 ];
                var uploader = arr[ 1 ];
                var creator = detectCreator( entry.wikitext );
                var title, summary;
                if ( entry.isSet ) {
                    // Display name: strip "Set/" prefix and trailing "/N" so
                    // it reads "Set: Foo bar" not "Set: Set/Foo bar".
                    var setBase = stripNomPrefixes(
                        entry.nomPage.replace( /^Commons:Featured picture candidates\//, '' )
                    ).replace( /\/\d+\s*$/, '' );
                    title = 'Set: ' + setBase + ' (' + fileTitles.length + ' files)';
                    summary = jobLabel + ' set [[' + entry.nomPage + '|' + setBase + ']]';
                } else {
                    title = bareFilename( firstFile );
                    summary = jobLabel + ' [[' + firstFile + ']]';
                }
                var creatorHint = creator ? 'created by ' + userLink( creator ) + ', ' : '';
                var newEntry = firstFile + '|[[' + entry.nomPage + '|' + count + ']] \'\'\'' +
                    title + '\'\'\'<br> ' + creatorHint +
                    'uploaded by ' + userLink( uploader ) + ', ' +
                    'nominated by ' + userLink( nominator ) + ',<br> ' +
                    '{{s|' + counts.support + '}}, {{o|' + counts.oppose + '}}, {{n|' + counts.neutral + '}}\n';
                // A string first argument still expands $ patterns in the
                // replacement, and newEntry carries the file title plus three
                // usernames, any of which may legitimately contain "$".
                var newText = oldText.replace( '</gallery>', function () { return newEntry + '</gallery>'; } );
                var saveOpts = page.exists
                    ? { basetimestamp: page.timestamp, baserevid: page.revid }
                    : { createonly: 1 };
                return saveWithRetry( page.resolvedTitle || monthPage, newText, summary, api, saveOpts )
                    .then( function () {
                        return confirmSaved( page.resolvedTitle || monthPage,
                            new RegExp( wikipattern( firstFile ) ), api );
                    } );
            } );
        } );
    }

    // ─── STEP E: notify nominator ──────────────────────────────────────────
    /**
     * A link to the gallery section the picture now sits in, labelled with
     * the last part of the page name and the section ("Bridges › United
     * Kingdom") rather than the raw path with its hash. Empty when there is
     * no section.
     *
     * @param {string} target "Path/To/Gallery#Section"
     * @return {string}
     */
    function galleryLink( target ) {
        var place = gallerySection( target );
        if ( !place ) {
            return '';
        }
        var leaf = place.page.replace( /\/+$/, '' ).split( '/' ).pop().trim() || place.page;
        return '[[' + FPC.FP_PREFIX + place.page + '#' + place.section + '|' + leaf + ' › ' +
            place.section.replace( /_/g, ' ' ) + ']]';
    }

    /**
     * "Path/To/Gallery#Section" split into its page and its section, or null
     * when either is missing.
     *
     * @param {string} target
     * @return {Object|null} {page, section}
     */
    function gallerySection( target ) {
        var value = String( target || '' ).trim(),
            cut = value.indexOf( '#' ),
            page = ( cut < 0 ? value : value.slice( 0, cut ) ).trim(),
            section = cut < 0 ? '' : value.slice( cut + 1 ).trim();
        // A page-top link is the thing the gallery link exists to replace, so
        // no section means no link. Better silent than pointing at nothing.
        if ( !page || !section ) {
            return null;
        }
        // The anchor MediaWiki builds is the heading as it reads, not as it
        // is written. Commons:Featured pictures/Fungi has a section headed
        // "Family : ''incertae sedis''", and with the quotes left in, the
        // link went to an anchor that does not exist.
        section = section.replace( /'{2,}/g, '' ).replace( /<[^>]*>/g, '' )
            .replace( /\s+/g, ' ' ).trim();
        if ( !section ) {
            return null;
        }
        return { page: page, section: section };
    }

    /**
     * The optional parameters of {{FPpromotion}} and {{FPpromotionSet2}} that
     * carry the final tally and the gallery section, as they follow
     * subpage= in the call. Empty when there is neither.
     *
     * Both templates took them on 16 October 2026, after
     * Commons talk:Featured picture candidates agreed to it, and they render
     * nothing when absent, so a notice written without them still reads as
     * every older one does. The same rules as the sentence they replace
     * apply. No tally without a single support, because 0/0/0 is what a
     * missing result box looks like, and no gallery without a section.
     *
     * @param {Object} [counts] {support, oppose, neutral}
     * @param {string} [galleryTarget] "Path/To/Gallery#Section"
     * @return {string}
     */
    function promotionParams( counts, galleryTarget ) {
        var c = counts || {},
            support = Number( c.support ) || 0,
            place = gallerySection( galleryTarget ),
            out = '';
        if ( support >= 1 ) {
            out += '|support=' + support + '|oppose=' + ( Number( c.oppose ) || 0 ) +
                '|neutral=' + ( Number( c.neutral ) || 0 );
        }
        if ( place ) {
            out += '|gallerypage=' + templateValue( place.page ) +
                '|gallerysection=' + templateValue( place.section.replace( /_/g, ' ' ) );
        }
        return out;
    }

    // A pipe inside a parameter value would start another parameter. Not
    // {{!}}, which turns back into a pipe inside the template's own
    // [[target|label]] and cuts the link short there.
    function templateValue( value ) {
        return String( value ).replace( /\|/g, '&#124;' );
    }

    /**
     * The tally in words, "25 support votes and none against" or "12 support
     * votes, 2 against and 1 neutral". Empty without a single support.
     *
     * @param {Object} counts {support, oppose, neutral}
     * @return {string}
     */
    function voteSummary( counts ) {
        var c = counts || {},
            s = Number( c.support ) || 0,
            o = Number( c.oppose ) || 0,
            n = Number( c.neutral ) || 0;
        // extractCountsFromResultTemplate() answers 0/0/0 when it finds no
        // result box, and somebody's talk page is the wrong place to say a
        // picture passed with no votes.
        if ( s < 1 ) {
            return '';
        }
        var parts = [ s + ( s === 1 ? ' support vote' : ' support votes' ),
            o > 0 ? o + ' against' : 'none against' ];
        if ( n > 0 ) {
            parts.push( n + ' neutral' );
        }
        return parts.length === 2 ?
            parts[ 0 ] + ' and ' + parts[ 1 ] :
            parts[ 0 ] + ', ' + parts[ 1 ] + ' and ' + parts[ 2 ];
    }

    /**
     * What a notice to the uploader or the creator says after its template.
     * Who nominated the picture, how the vote went and where it is now
     * listed. The nominator's own notice carries the last two as parameters
     * of {{FPpromotion}} instead (promotionParams), and
     * {{FPpromotedUploader}} and {{FPpromotedCreator}} have no such
     * parameters.
     *
     * The nominator's name goes here, unlinked, and not in the template.
     * {{FPpromotedUploader|nominator=}} would name them but then leaves a
     * sentence without a verb ("The image X, which was nominated by Y at Z."),
     * and a link to their user page would notify the nominator a second time
     * about a promotion their own notice has just announced. Keeping the
     * template call exactly as FPCBot writes it also keeps the two duplicate
     * checks, ours and the bot's, recognising each other's notices.
     *
     * @param {Object} counts {support, oppose, neutral}
     * @param {string} galleryTarget "Path/To/Gallery#Section"
     * @param {string} [nominator] Only for a notice to somebody else
     * @return {string} Empty, or text that starts with a space
     */
    function promotionNote( counts, galleryTarget, nominator ) {
        var votes = voteSummary( counts ),
            link = galleryLink( galleryTarget ),
            lead = '';
        if ( nominator ) {
            lead = 'It was nominated by ' + nominator +
                ( votes ? ' and passed with ' + votes : '' );
        } else if ( votes ) {
            lead = 'It passed with ' + votes;
        }
        if ( !lead ) {
            return link ? ' It is now listed at ' + link + '.' : '';
        }
        if ( !link ) {
            return ' ' + lead + '.';
        }
        // After the nominator's name one sentence would run to three "and"s,
        // so it becomes two.
        return nominator ?
            ' ' + lead + '. It is now listed at ' + link + '.' :
            ' ' + lead + ', and it is now listed at ' + link + '.';
    }

    /**
     * The heading of a promotion notice, with the picture's name in it.
     *
     * Every notice used to be headed just "FP Promotion", so by September 2026
     * User talk:Giles Laurent carried 84 of them under two headings. A table
     * of contents like that cannot find any one picture, and every
     * new-message notification arrived with the same title.
     *
     * @param {string} name File name without "File:" and extension, or the set title
     * @param {boolean} [isSet]
     * @return {string}
     */
    function promotionHeading( name, isSet ) {
        return '== ' + ( isSet ? 'Set Promoted to FP' : 'FP Promotion' ) + ': ' +
            String( name || '' ).trim() + ' ==';
    }

    /**
     * Tell the nominator, and tell them WHERE and by how much.
     *
     * {{FPpromotion}} links to the nomination, which is the page they already
     * know; what they actually want to see is their picture standing in the FP
     * gallery. Leaving that out is what sent one nominator hunting through a
     * seventy-section gallery page and then to the closer's talk page to ask
     * (2026-08-24), so the notice carries the section the image was really
     * added to, not the one the nomination guessed at, and the final tally.
     * Both go in as parameters of the template (promotionParams), so they
     * are drawn inside its box.
     *
     * @param {string[]} fileTitles
     * @param {Object} entry
     * @param {string} runningUser
     * @param {Object} api
     * @param {string} [galleryTarget] "Path/To/Gallery#Section"
     * @param {Object} [counts] {support, oppose, neutral}
     * @return {Promise}
     */
    function notifyNominator( fileTitles, entry, runningUser, api, galleryTarget, counts ) {
        return fetchNominator( entry.nomPage, api ).then( function ( nominator ) {
            if ( !nominator ) return { skipped: true, reason: 'no nominator' };
            var talkTitle = FPC.USER_TALK_NS + nominator;
            return readWikitext( talkTitle, api ).then( function ( talk ) {
                if ( !talk.exists ) return { skipped: true, reason: 'undefined talk page' };
                if ( !talkPageAllowsBot( talk.text, runningUser ) ) {
                    return { skipped: true, reason: 'talk page disallows bot edits' };
                }
                var resolved = talk.resolvedTitle;
                // The {{FPpromotion}} / {{FPpromotionSet2}} templates prepend
                // "Commons:Featured picture candidates/" to the `subpage=`
                // value when rendering the link. Pass the RELATIVE form
                // ("File:Foo.jpg" or "File:Foo.jpg/2"), not the full nom path,
                // otherwise the rendered link is doubled and 404s.
                var fullNomPage = entry.nomPage;
                var subpageRel = fullNomPage.replace( /^Commons:Featured picture candidates\//, '' );
                var head, template, body, summary;
                if ( entry.isSet ) {
                    // FPpromotionSet2's first param is the clean set title
                    // (no "Set/" prefix, no "/N" suffix), fpcbot calls it
                    // subpage_name(keep_prefix=False, keep_number=False).
                    var setBase = stripNomPrefixes( subpageRel ).replace( /\/\d+\s*$/, '' );
                    head = '{{FPpromotionSet2|' + setBase + '|subpage=' + subpageRel;
                    if ( noticeAlreadyThere( head, talk.text ) ) {
                        return { skipped: true };
                    }
                    template = head + promotionParams( counts, galleryTarget ) + '}}';
                    var entries = fileTitles.map( function ( f ) {
                        return '  ' + f + '|' + bareFilename( f );
                    } ).join( '\n' );
                    body = talk.text.replace( /\s+$/, '' ) + '\n\n' +
                        promotionHeading( setBase, true ) + '\n' +
                        '<gallery mode="packed-hover" heights="120px">\n' +
                        entries + '\n</gallery>\n' +
                        template + ' /~~~~';
                    summary = 'FP promotion of set [[' + fullNomPage + '|' + setBase + ']]';
                } else {
                    var fn = fileTitles[ 0 ];
                    head = '{{FPpromotion|' + fn + '|subpage=' + subpageRel;
                    if ( noticeAlreadyThere( head, talk.text ) ) {
                        return { skipped: true };
                    }
                    template = head + promotionParams( counts, galleryTarget ) + '}}';
                    body = talk.text.replace( /\s+$/, '' ) + '\n\n' +
                        promotionHeading( bareFilename( fn ) ) + '\n' +
                        template + ' /~~~~';
                    summary = 'FP promotion of [[' + fn + ']]';
                }
                return saveWithRetry( resolved, body, summary, api, {
                    basetimestamp: talk.timestamp,
                    baserevid: talk.revid
                } ).then( function () { return { skipped: false }; } );
            } );
        } );
    }

    /**
     * Whether a talk page already has this promotion notice, with or without
     * the tally and gallery parameters after subpage=. Only the call up to
     * subpage= is compared, because an earlier, interrupted run, FPCBot or a
     * closer working by hand may have written it with or without them.
     *
     * @param {string} head The call up to and including the subpage= value
     * @param {string} text
     * @return {boolean}
     */
    function noticeAlreadyThere( head, text ) {
        return new RegExp( wikipattern( head ) + '\\s*(?:\\||\\}\\})' ).test( text || '' );
    }

    // ─── STEP F: notify uploader and creator ───────────────────────────────
    // `note` is the promotionNote() sentence, the same for every recipient of
    // one nomination.
    function notifyUploaderOrCreator( filename, role, username, subpageName, ignored, redirects, runningUser, api, note, nominator ) {
        var tmplName = role === 'uploader' ? 'FPpromotedUploader' : 'FPpromotedCreator';
        var initialTitle = FPC.USER_TALK_NS + username;
        if ( ignored[ initialTitle ] ) return Promise.resolve( { skipped: true } );
        var talkTitle = redirects[ initialTitle ] || initialTitle;
        return readWikitext( talkTitle, api ).then( function ( talk ) {
            if ( !talk.exists ) {
                ignored[ initialTitle ] = true;
                return { skipped: true, reason: 'undefined talk page' };
            }
            if ( talk.resolvedTitle && talk.resolvedTitle !== talkTitle ) {
                redirects[ initialTitle ] = talk.resolvedTitle;
                talkTitle = talk.resolvedTitle;
            }
            // An upload account whose talk page redirects to the nominator's
            // belongs to the nominator, who has just had their own notice. A
            // second one would even name them in the third person.
            if ( nominator && isSameUser( talkTitle.replace( /^User[ _]talk:/i, '' ), nominator ) ) {
                ignored[ initialTitle ] = true;
                return { skipped: true, reason: 'talk page is the nominator\'s' };
            }
            if ( !talkPageAllowsBot( talk.text, runningUser ) ) {
                ignored[ initialTitle ] = true;
                return { skipped: true, reason: 'bots-deny' };
            }
            var template = '{{' + tmplName + '|' + filename + '|subpage=' + subpageName + '}}';
            if ( new RegExp( wikipattern( template ) ).test( talk.text ) ) {
                return { skipped: true };
            }
            var newText = talk.text.replace( /\s+$/, '' ) + '\n\n' +
                promotionHeading( bareFilename( filename ) ) + '\n' +
                template + ( note || '' ) + ' /~~~~';
            return saveWithRetry( talkTitle, newText, 'FP promotion of [[' + filename + ']]', api, {
                basetimestamp: talk.timestamp,
                baserevid: talk.revid
            } ).then( function () { return { skipped: false }; } );
        }, function ( err ) {
            ignored[ initialTitle ] = true;
            throw err;
        } );
    }

    /**
     * Tell the uploader and the creator, when they are not the nominator.
     *
     * They used to get less than the nominator did, not even the gallery
     * section, although the photographer is usually the one who cares most.
     * They now get the same sentence, plus the name of whoever nominated their
     * picture, which their templates do not say.
     *
     * @param {string[]} fileTitles
     * @param {Object} entry
     * @param {string} runningUser
     * @param {Object} api
     * @param {string} [galleryTarget] "Path/To/Gallery#Section"
     * @param {Object} [counts] {support, oppose, neutral}
     * @return {Promise}
     */
    function notifyUploaderAndCreator( fileTitles, entry, runningUser, api, galleryTarget, counts ) {
        // Same template prefix-doubling concern as notifyNominator. Pass the
        // relative subpage to the {{FPpromotedUploader}} / {{FPpromotedCreator}}
        // templates, which prepend "Commons:Featured picture candidates/".
        var subpageName = entry.nomPage.replace( /^Commons:Featured picture candidates\//, '' );
        var ignored = {};
        var redirects = {};
        return fetchNominator( entry.nomPage, api ).then( function ( nominator ) {
            var creator = detectCreator( entry.wikitext );
            var note = promotionNote( counts, galleryTarget, nominator );
            var chain = Promise.resolve();
            var any = false;
            fileTitles.forEach( function ( filename ) {
                chain = chain.then( function () {
                    return fetchUploader( filename, api ).then( function ( uploader ) {
                        var sub = Promise.resolve();
                        if ( uploader && !isSameUser( uploader, nominator || '' ) ) {
                            any = true;
                            sub = sub.then( function () {
                                return notifyUploaderOrCreator( filename, 'uploader', uploader,
                                    subpageName, ignored, redirects, runningUser, api, note, nominator )
                                    .then( null, function () { /* one failure shouldn't kill the chain */ } );
                            } ).then( function () { return fpcDelay( 200 ); } );
                        }
                        if ( creator && !isSameUser( creator, nominator || '' ) &&
                             ( !uploader || !isSameUser( creator, uploader ) ) ) {
                            any = true;
                            sub = sub.then( function () {
                                return notifyUploaderOrCreator( filename, 'creator', creator,
                                    subpageName, ignored, redirects, runningUser, api, note, nominator )
                                    .then( null, function () {} );
                            } ).then( function () { return fpcDelay( 200 ); } );
                        }
                        return sub;
                    } );
                } );
            } );
            return chain.then( function () { return { skipped: !any }; } );
        } );
    }

    // ─── Master dispatcher ─────────────────────────────────────────────────
    // A refusal a retry cannot fix (bad gallery=, unpicked alternative, a
    // nomination type this script does not implement). Marked so the caller
    // drops the journal entry instead of replaying it on every page load for
    // the next 24 h, the way a transient step failure should be replayed.
    function permanentError( msg ) {
        var e = new Error( msg );
        e.permanent = true;
        return e;
    }

    // One post-close sequence at a time, in this tab and across tabs.
    //
    // Every sequence reads and rewrites the same shared pages, the month's
    // log, the chronological list, the gallery pages and the candidate list.
    // Two of them running together each read the page, and the second save
    // was built on a copy without the first one's line. MediaWiki does not
    // report an edit conflict between two edits by the same account, so
    // basetimestamp did not catch it. Between June and October 2026 that
    // erased 66 entries from the FPC logs and 13 from the chronological
    // lists, each one a few seconds after it was written. Closing several
    // nominations in a row, the resume of interrupted closes (which started
    // them all at once) and a second tab all did it. navigator.locks reaches
    // every tab of this browser, and the chain below covers a browser
    // without it.
    var CLOSE_LOCK = 'fpc-archiver-postclose',
        closeChain = Promise.resolve(),
        closesQueued = 0;

    function serialiseClose( fn, onProgress ) {
        if ( closesQueued > 0 && onProgress ) {
            onProgress( '⋯ Waiting for the previous close to finish' );
        }
        closesQueued++;
        function run() {
            var locks = typeof navigator !== 'undefined' && navigator.locks;
            if ( !locks || !locks.request ) {
                return fn();
            }
            var started = false;
            function inside() {
                started = true;
                return fn();
            }
            return locks.request( CLOSE_LOCK, { ifAvailable: true }, function ( lock ) {
                if ( lock ) {
                    return inside();
                }
                if ( onProgress ) {
                    onProgress( '⋯ Waiting for a close in another tab to finish' );
                }
                return locks.request( CLOSE_LOCK, inside );
            } ).then( null, function ( err ) {
                // A browser that refuses the lock (a SecurityError in some
                // sandboxed frames) must not stop every close. The queue in
                // this tab still holds.
                if ( !started ) {
                    return fn();
                }
                throw err;
            } );
        }
        var done = closeChain.then( run, run );
        closeChain = done.then( function () { closesQueued--; }, function () { closesQueued--; } );
        return done;
    }

    function postCloseActions( entry, result, galleryLinkRaw, counts, api, onProgress ) {
        return serialiseClose( function () {
            return closeRunner( entry, result, galleryLinkRaw, counts, api, onProgress );
        }, onProgress );
    }

    // What postCloseActions queues. A seam for the tests, which swap in a
    // stand-in to see that two closes never run at once.
    var closeRunner = function () {
        return runPostCloseActions.apply( null, arguments );
    };

    function runPostCloseActions( entry, result, galleryLinkRaw, counts, api, onProgress ) {
        var subpageName = entry.nomPage;
        var subpageRel = subpageName.replace( /^Commons:Featured picture candidates\//, '' );
        var status = result;
        // entry.wikitext may have set-files data; if entry stub lacks wikitext, fetch it.
        function ensureWikitext() {
            if ( entry.wikitext ) return Promise.resolve( entry.wikitext );
            return readWikitext( subpageName, api ).then( function ( p ) {
                entry.wikitext = p.text || '';
                return entry.wikitext;
            } );
        }
        return ensureWikitext().then( function ( wt ) {
            // Counts may be stale on resume, re-parse from nom subpage.
            if ( !counts ) counts = extractCountsFromResultTemplate( wt );
            var fileTitles;
            if ( entry.isSet ) {
                fileTitles = extractSetFiles( wt );
                if ( !fileTitles.length && entry.fileTitle ) fileTitles = [ entry.fileTitle ];
            } else {
                // The file in alternative= comes first, whatever path closed
                // the nomination. Only Archive and Close used to switch to it,
                // so Confirm wrote the winner into the result and then
                // promoted the original.
                // For renominations the subpage tail is 'File:Foo.jpg/2'; strip
                // the trailing /N before rebuilding a File: title so resume mode
                // doesn't fabricate an invalid file name.
                fileTitles = [ chosenAlternative( wt ) || entry.fileTitle || (
                    'File:' + subpageRel.replace( /^File:/i, '' ).replace( /\/\d+\s*$/, '' )
                ) ];
            }
            // Clean name for {{Assessments|com-nom=…}}: same as FPCBot's
            // subpage_name(keep_prefix=False, keep_number=True), strips
            // Set/, File:, Image:, removal/ but keeps the /N renom index.
            var comNom = stripNomPrefixes( subpageRel );
            var gallery = parseGalleryLink( galleryLinkRaw );
            // Filled in by the gallery step, read by the ones after it.
            var landedInSection = null;
            // The section the notices may name, one this run has seen the
            // picture in, because it just put it there or found it already
            // listed there. Never the one the nomination guessed. A failed
            // gallery step leaves it empty and the notices then leave the
            // gallery out, since a retry never rewrites a notice and a dead
            // link in one would stay for good.
            var listedInSection = null;
            function noticeTarget() {
                return listedInSection ? gallery.pageName + '#' + listedInSection : '';
            }
            // More than one candidate image on the page, thumbnails included,
            // since that is how most alternatives are posted.
            var hasAlternatives = !entry.isSet && detectAlternativeFiles( wt ).length > 1;
            // A nomination with an alternative has its votes split between
            // the versions, and the Close panel adds them all together.
            // FPCBot does not count these at all and leaves support=X for a
            // human. The notices leave such a tally out rather than print a sum.
            var noticeCounts = hasAlternatives ? null : counts;

            var failures = [];

            function logStep( stepName, statusStr, detail ) {
                var line = '[fpc-archiver][postclose] ' + subpageName + ' :: ' + stepName + ' :: ' + statusStr;
                if ( detail ) line += ' :: ' + detail;
                console.log( line );
            }

            function step( label, key, fn ) {
                return function () {
                    onProgress( '⋯ ' + label );
                    logStep( key, 'START' );
                    return Promise.resolve().then( fn ).then( function ( r ) {
                        var prefix = ( r && r.skipped ) ? '↷ ' : '✓ ';
                        if ( r && r.skipped && r.reason ) prefix += '(' + r.reason + ') ';
                        onProgress( prefix + label );
                        logStep( key, r && r.skipped ? 'SKIP' : 'OK', r && r.reason );
                        return fpcDelay( 200 );
                    }, function ( err ) {
                        onProgress( '✗ ' + label + ', ' + ( err && err.message || err ) );
                        logStep( key, 'FAIL', ( err && err.message ) || String( err ) );
                        // Record, but don't propagate: one failed step must not
                        // block the rest. The tally is what keeps STEP I from
                        // de-transcluding a nomination whose promotion edits
                        // failed, that would strand it where neither this
                        // script nor FPCBot would ever pick it up again, and
                        // what makes the whole run reject at the end so the
                        // resume journal survives for a retry.
                        failures.push( { key: key, label: label, message: ( err && err.message ) || String( err ) } );
                        return fpcDelay( 200 );
                    } );
                };
            }

            // Read before anything is written, like the session check below.
            // What comes back is the title as Commons spells it, normalised
            // and with a rename followed, or '' when the page is missing or
            // the title is not one Commons can hold.
            var winner = status === FPC.SUCCESS_KEYWORD && !entry.isSet ? chosenAlternative( wt ) : '';
            return Promise.all( [
                preflightAuth( api ),
                winner ? readWikitext( winner, api ).then( function ( p ) {
                    return p.exists && !p.invalid ? ( p.resolvedTitle || winner ) : '';
                } ) : ''
            ] ).then( function ( pre ) {
                var runningUser = pre[ 0 ],
                    winnerTitle = pre[ 1 ];
                // Critical safety: if featured but no usable gallery, REFUSE to
                // park the nomination. Skipping promotion-only steps but still
                // running G/H/I would remove the transclusion from the candidate
                // list while no FP-list/Assessments/etc. edits happened, and
                // FPCBot wouldn't pick it back up either (it keys off the same
                // signal). Better to leave everything in place for manual fix.
                // The parking of a delisting is FPCBot's. Its work is the
                // inverse of a promotion (drop from the FP list and every
                // gallery, set featured=2), and entry.fileTitle is the
                // un-stripped "removal/File:X.jpg", which is not a real title.
                // Running the promotion sequence on it would write a broken
                // entry onto the FP landing page and tag the picture being
                // removed as featured. Close and Confirm save a delisting's
                // result and stop before this (see showDelistHandover); this
                // stays as the backstop for any other way in.
                if ( /^removal\//i.test( subpageRel ) ) {
                    onProgress( '✗ HALT: a delisting is parked by FPCBot from its reviewed result, ' +
                        'not by this script.' );
                    logStep( 'preflight', 'HALT', 'delisting, parked by FPCBot' );
                    toast( entry, 'Post-close refused: a delisting is parked by FPCBot from its reviewed result.',
                        { type: 'error', autoHide: false } );
                    clearPending( subpageName );
                    throw permanentError( 'A delisting is parked by FPCBot; nothing was written.' );
                }
                if ( status === FPC.SUCCESS_KEYWORD && !gallery ) {
                    onProgress( '✗ HALT: featured but gallery= is empty or invalid. ' +
                        'Fix the {{FPC-results-reviewed|gallery=…}} parameter, then re-run close.' );
                    logStep( 'preflight', 'HALT', 'featured without gallery' );
                    toast( entry, 'Post-close halted: nom is featured but gallery= is empty. Fix and re-close.',
                        { type: 'error', autoHide: false } );
                    clearPending( subpageName );
                    throw permanentError( 'Halted, gallery= is empty or invalid; nothing was written.' );
                }
                // Featured + multiple alternatives + no alternative= in
                // result template AND no entry.fileTitle override means we
                // don't know which file to promote. FPCBot refuses the same.
                if ( status === FPC.SUCCESS_KEYWORD && !entry.isSet ) {
                    var imgCount = entry.imageCount || estimateImageCount( wt );
                    // The same result chosenAlternative() reads, with any
                    // comment taken out, so a value that is only a comment
                    // counts as no value at all.
                    var altInTpl = String( currentResultParams( wt ).alternative || '' )
                        .replace( /<!--[\s\S]*?(?:-->|$)/g, '' ).trim();
                    if ( imgCount > 1 && !altInTpl ) {
                        onProgress( '✗ HALT: this nom has ' + imgCount + ' alternatives but no `alternative=` ' +
                            'in the result template. Set it (e.g., alternative=File:Winner.jpg) and re-run.' );
                        logStep( 'preflight', 'HALT', 'multi-alt without alternative= param' );
                        toast( entry, 'Post-close halted: multi-image nom with no alternative= selected.',
                            { type: 'error', autoHide: false } );
                        clearPending( subpageName );
                        throw permanentError( 'Halted, multi-image nomination with no alternative= selected; ' +
                            'nothing was written.' );
                    }
                    // Refused as FPCBot refuses them. An alternative= that names
                    // no file would promote the original without a word, and
                    // one that names a missing file would put a red link in the
                    // FP list, the gallery and every notice. With a single
                    // image there is nothing to choose, so an unreadable value
                    // is ignored there, as it always was.
                    if ( altInTpl && !winner && ( hasAlternatives || imgCount > 1 ) ) {
                        onProgress( '✗ HALT: alternative=' + altInTpl + ' does not name a file. ' +
                            'Write it as alternative=File:Winner.jpg and re-run.' );
                        logStep( 'preflight', 'HALT', 'alternative= is not a file title' );
                        toast( entry, 'Post-close halted: alternative= does not name a file.',
                            { type: 'error', autoHide: false } );
                        clearPending( subpageName );
                        throw permanentError( 'Halted, alternative= does not name a file; nothing was written.' );
                    }
                    if ( winner && !winnerTitle ) {
                        onProgress( '✗ HALT: ' + winner + ', named in alternative=, is not a file on Commons. ' +
                            'Correct the name and re-run.' );
                        logStep( 'preflight', 'HALT', 'alternative= names a missing or invalid file' );
                        toast( entry, 'Post-close halted: the file named in alternative= is not on Commons.',
                            { type: 'error', autoHide: false } );
                        clearPending( subpageName );
                        throw permanentError( 'Halted, ' + winner + ' is not a file on Commons; nothing was written.' );
                    }
                    // Promote it under the title Commons uses, so the gallery,
                    // the FP list and the notices spell it the way the page does.
                    if ( winnerTitle ) {
                        fileTitles[ 0 ] = winnerTitle;
                    }
                }
                var chain = Promise.resolve();
                if ( status === FPC.SUCCESS_KEYWORD ) {
                    chain = chain
                        .then( step( 'Add to ' + FPC.GALLERY_LIST_PAGE_NAME, 'featuredList', function () {
                            // A set is represented by its FIRST file only, like
                            // FPCBot (fpc.py add_to_featured_list: `filename =
                            // files[0]`). Inserting every file would be wrong
                            // twice over: each insert keeps just the 3 previous
                            // entries, so a 4-file set fills all four slots of
                            // the section and wipes every other recent FP off
                            // the landing page.
                            return addToFeaturedList( fileTitles[ 0 ], gallery.basicGallery, api );
                        } ) )
                        .then( step( 'Add to gallery ' + gallery.pageName, 'galleryPage', function () {
                            return addToGalleryPage( fileTitles, gallery, api )
                                .then( function ( r ) {
                                    landedInSection = r && r.section;
                                    listedInSection = ( r && ( r.section || r.listedIn ) ) || null;
                                    return r;
                                } );
                        } ) )
                        .then( step( 'Point the gallery link at that section', 'galleryAnchor', function () {
                            return fixGalleryAnchor( subpageName, gallery,
                                landedInSection, api );
                        } ) )
                        .then( step( 'Add {{Assessments}} to ' + fileTitles.length + ' file(s)', 'assessments', function () {
                            var p = Promise.resolve( { skipped: true } );
                            fileTitles.forEach( function ( f ) {
                                p = p.then( function () {
                                    return addAssessments( f, comNom, api ).then( function ( r ) {
                                        return fpcDelay( 200 ).then( function () { return r; } );
                                    } );
                                } );
                            } );
                            return p;
                        } ) )
                        .then( step( 'Add P6731 assessment to structured data', 'mediaInfo', function () {
                            // P580 records the promotion date. The bot reads it
                            // off the nom subpage's last revision, i.e. the close
                            // edit this run just made, so at day precision that
                            // is today, except on a journal resume across midnight.
                            var day = new Date().toISOString().slice( 0, 10 );
                            var p = Promise.resolve( { skipped: true } );
                            fileTitles.forEach( function ( f ) {
                                p = p.then( function () {
                                    return addMediaInfoAssessment( f, day, api ).then( function ( r ) {
                                        return fpcDelay( 200 ).then( function () { return r; } );
                                    } );
                                } );
                            } );
                            return p;
                        } ) )
                        .then( step( 'Add to chronological archive', 'chrono', function () {
                            return addToCurrentMonth( fileTitles, entry, gallery, counts, api );
                        } ) )
                        .then( step( 'Notify nominator', 'notifyNominator', function () {
                            return notifyNominator( fileTitles, entry, runningUser, api,
                                noticeTarget(), noticeCounts );
                        } ) )
                        .then( step( 'Notify uploader and creator', 'notifyUploaderCreator', function () {
                            return notifyUploaderAndCreator( fileTitles, entry, runningUser, api,
                                noticeTarget(), noticeCounts );
                        } ) );
                }
                chain = chain
                    .then( step( 'Add archive categories', 'archiveCats', function () {
                        return addArchiveCategories( entry, status, galleryLinkRaw, api );
                    } ) )
                    .then( step( 'Add to monthly log', 'log', function () {
                        return addToLog( subpageName, status, api );
                    } ) )
                    .then( step( 'Remove from candidate list', 'removeCandidate', function () {
                        // De-transclusion is the point of no return: FPCBot keys
                        // off this same transclusion, so removing it after an
                        // earlier step failed strands the nomination where
                        // neither the bot nor a later run will finish it. Leave
                        // it listed and let the retry deal with it.
                        if ( failures.length ) {
                            return { skipped: true, reason: failures.length +
                                ' earlier step(s) failed, leaving it listed so it can be retried' };
                        }
                        return removeFromCandidateList( subpageName, status, api );
                    } ) );
                return chain.then( function () {
                    if ( failures.length ) {
                        throw new Error( failures.length + ' step(s) failed (' +
                            failures.map( function ( f ) { return f.key; } ).join( ', ' ) +
                            '). The nomination was left in the candidate list and the ' +
                            'retry journal was kept, reload to resume, or fix and re-run.' );
                    }
                    return 'Post-close actions complete.';
                } );
            } );
        } );
    }

    // ─── Persistent pending-close journal (resume on interrupted sessions) ──
    var PENDING_KEY = 'fpcArchiver.pendingClose';

    function readPending() {
        try { return JSON.parse( localStorage.getItem( PENDING_KEY ) || '[]' ); }
        catch ( e ) { return []; }
    }

    function writePending( list ) {
        try { localStorage.setItem( PENDING_KEY, JSON.stringify( list ) ); }
        catch ( e ) { /* quota or private mode, not fatal */ }
    }

    function recordPendingClose( entry, result, galleryLink ) {
        var pending = readPending();
        pending = pending.filter( function ( p ) { return p.nomPage !== entry.nomPage; } );
        pending.push( {
            nomPage: entry.nomPage,
            fileTitle: entry.fileTitle,
            isSet: !!entry.isSet,
            result: result,
            galleryLink: galleryLink,
            startedAt: Date.now()
        } );
        writePending( pending );
    }

    function clearPending( nomPage ) {
        var pending = readPending().filter( function ( p ) { return p.nomPage !== nomPage; } );
        writePending( pending );
    }

    function resumePendingCloses( api ) {
        var pending = readPending();
        if ( !pending.length ) return;
        // Drop entries older than 24h, by then FPCBot finished anyway.
        var now = Date.now();
        var fresh = pending.filter( function ( p ) { return now - p.startedAt < 86400000; } );
        if ( fresh.length !== pending.length ) writePending( fresh );
        if ( !fresh.length ) return;
        // Every tab that loads reads the same journal. While another tab is
        // closing, leave the journal to it, or each page load would queue a
        // full replay of every entry in front of the user's own closes.
        var locks = typeof navigator !== 'undefined' && navigator.locks;
        if ( locks && locks.query ) {
            locks.query().then( function ( state ) {
                var busy = ( state.held || [] ).concat( state.pending || [] )
                    .some( function ( l ) { return l.name === CLOSE_LOCK; } );
                if ( !busy ) {
                    replayPending( fresh, api );
                }
            }, function () { replayPending( fresh, api ); } );
            return;
        }
        replayPending( fresh, api );
    }

    function replayPending( fresh, api ) {
        mw.notify( 'fpc-archiver: resuming ' + fresh.length + ' interrupted close sequence(s)',
            { type: 'info', autoHide: true } );
        fresh.forEach( function ( p ) {
            var stub = {
                nomPage: p.nomPage,
                fileTitle: p.fileTitle,
                isSet: !!p.isSet,
                wikitext: null
            };
            postCloseActions( stub, p.result, p.galleryLink, null, api, function ( line ) {
                console.log( '[fpc-archiver][resume] ' + p.nomPage + ': ' + line );
            } ).then( function () {
                clearPending( p.nomPage );
                mw.notify( 'Resume of ' + p.nomPage + ' complete', { type: 'success' } );
            }, function ( err ) {
                console.error( '[fpc-archiver][resume] failed:', err );
            } );
        } );
    }

    // ─── Finishing what is ready, from any page (asked by commons-sweep) ───

    /**
     * The nominations the candidate list transcludes, as entries like the
     * ones init() makes from the headings of a page, but with no heading.
     *
     * Read as FPCBot reads them (find_candidates): comments taken out, one
     * entry per transclusion, in the order of the list, and a transclusion
     * of a section left alone, as FPCBot leaves it. Only the three kinds of
     * subpage a heading is read for (headingNomPage).
     *
     * @param {string} wt The candidate list
     * @return {Object[]} Entries with status 'unloaded' and head null
     */
    function candidateEntries( wt ) {
        var text = String( wt || '' ).replace( /<!--[\s\S]*?-->/g, '' ),
            re = /\{\{\s*(Commons:Featured[ _]picture[ _]candidates\/[^\n}]+?)\s*\}\}/g,
            seen = {},
            out = [],
            m;
        while ( ( m = re.exec( text ) ) ) {
            if ( /#|&num;/i.test( m[ 1 ] ) ) continue;
            var nomPage = m[ 1 ].replace( /[ _]+/g, ' ' );
            if ( !/^Commons:Featured picture candidates\/(File:|Set\/|removal\/)/.test( nomPage ) ) continue;
            if ( seen[ nomPage ] ) continue;
            seen[ nomPage ] = true;
            var rest = nomPage.replace( /^Commons:Featured picture candidates\//, '' );
            out.push( {
                head: null,
                fileTitle: rest.replace( /\/\d+$/, '' ),
                nomPage: nomPage,
                isRenomination: /\/\d+$/.test( rest ),
                isSet: /^Set\//.test( rest ),
                isDelist: /^removal\//.test( rest ),
                status: 'unloaded'
            } );
        }
        return out;
    }

    // How far back a withdrawal that left the list unclosed is looked for,
    // counted from the nomination's own date.
    var ORPHAN_MAX_AGE_DAYS = 60;

    /**
     * Withdrawn nominations that are no longer on the candidate list and
     * were never closed or logged, as loaded entries.
     *
     * A nominator who withdraws often takes the transclusion off the list
     * as well. FPCBot reads only the list, and so did this script, so the
     * nomination stayed open for good and never reached the log: five of
     * them between 17 and 28 November 2026 (Mount Denali, China State Grid,
     * three by JackyM59).
     *
     * The age is the nomination's, never the last edit's. On 10 November
     * 2026 a mass edit touched hundreds of old nominations, and by last edit
     * 126 withdrawals from past years, logged the old way or not at all,
     * looked recent; by the date of the nomination, five did. One already
     * in a Log/ page, or with a result of any kind, is left alone, so this
     * only ever closes, and only what detectCancellation calls withdrawn.
     *
     * Any failure gives none: this is extra to the list, never in its way.
     *
     * @param {Object} listed nomPage -> true, the ones the list holds
     * @param {Object} api
     * @return {Promise<Object[]>} Loaded entries with orphan: true
     */
    function orphanedWithdrawals( listed, api ) {
        var cutoff = Date.now() - ORPHAN_MAX_AGE_DAYS * 86400000,
            hits = [];

        // A page last edited before the cutoff was nominated before it too.
        function search( offset, round ) {
            return asPromise( api.get( {
                action: 'query',
                list: 'search',
                srsearch: 'insource:/\\{\\{ *(withdrawn?|wdn?) *[|}]/i ' +
                    '-insource:/FPC-(delist-)?results-(un)?reviewed/ ' +
                    'prefix:Commons:Featured_picture_candidates/',
                srnamespace: 4,
                srsort: 'last_edit_desc',
                srprop: 'timestamp',
                srlimit: 500,
                sroffset: offset,
                format: 'json',
                formatversion: 2
            } ) ).then( function ( res ) {
                var found = ( res && res.query && res.query.search ) || [],
                    recent = found.filter( function ( h ) {
                        var t = Date.parse( h.timestamp || '' );
                        return !isNaN( t ) && t >= cutoff;
                    } );
                hits = hits.concat( recent );
                if ( recent.length === found.length && res.continue && round < 4 ) {
                    return search( res.continue.sroffset, round + 1 );
                }
            } );
        }

        function inBatches( list, fn ) {
            var out = [], p = Promise.resolve();
            for ( var i = 0; i < list.length; i += 50 ) {
                ( function ( batch ) {
                    p = p.then( function () {
                        return asPromise( fn( batch ) ).then( function ( r ) {
                            out = out.concat( ( r && r.query && r.query.pages ) || [] );
                        } );
                    } );
                } )( list.slice( i, i + 50 ) );
            }
            return p.then( function () { return out; } );
        }

        var entries;
        return search( 0, 0 ).then( function () {
            entries = candidateEntries( hits.map( function ( h ) {
                return '{{' + h.title + '}}';
            } ).join( '\n' ) ).filter( function ( e ) {
                // A withdrawn delisting is FPCBot's (sweepAction).
                return !listed[ e.nomPage ] && !e.isDelist;
            } );
            return inBatches( entries.map( function ( e ) { return e.nomPage; } ), function ( titles ) {
                return api.get( { action: 'query', prop: 'transcludedin', titles: titles.join( '|' ),
                    tinamespace: 4, tilimit: 'max', format: 'json', formatversion: 2 } );
            } );
        } ).then( function ( pages ) {
            var logged = {};
            pages.forEach( function ( p ) {
                if ( ( p.transcludedin || [] ).some( function ( t ) {
                    return /^Commons:Featured picture candidates\/Log\//.test( t.title );
                } ) ) logged[ p.title ] = true;
            } );
            entries = entries.filter( function ( e ) { return !logged[ e.nomPage ]; } );
            return inBatches( entries.map( function ( e ) { return e.nomPage; } ), function ( titles ) {
                return api.get( { action: 'query', prop: 'revisions', titles: titles.join( '|' ),
                    rvprop: 'content|timestamp', rvslots: 'main', format: 'json', formatversion: 2 } );
            } );
        } ).then( function ( pages ) {
            var byTitle = {};
            pages.forEach( function ( p ) { byTitle[ p.title ] = p; } );
            return entries.filter( function ( e ) {
                var p = byTitle[ e.nomPage ],
                    rev = p && p.revisions && p.revisions[ 0 ];
                if ( !rev || !rev.slots || !rev.slots.main ) return false;
                // What loadNom does, so that loadAll skips it.
                e.wikitext = rev.slots.main.content || '';
                e.lastRevTime = rev.timestamp;
                analyse( e );
                e.status = 'loaded';
                e.orphan = true;
                return e.cancelled === 'withdrawn' && !e.alreadyClosed && !e.unreviewed &&
                    !!e.startDate && e.startDate.getTime() >= cutoff;
            } );
        } ).then( null, function () { return []; } );
    }

    /**
     * What archiveReady does with a loaded nomination: the button its heading
     * would offer (headingActions), where using it needs nobody's judgement,
     * or nothing. Nothing comes with `wait` when it is only not time yet, and
     * with `why` alone when a person has to look.
     *
     * The refusals are the ones the parking would stop at after the result
     * was saved, asked before anything is written, so nothing is left half
     * done for want of a gallery or of the winning alternative.
     *
     * @param {Object} entry Loaded by loadNom
     * @return {Object} { action: 'close'|'confirm'|'archive'|null, wait, why }
     */
    function sweepAction( entry ) {
        if ( entry.status !== 'loaded' ) {
            return { action: null, why: 'the nomination could not be read' };
        }
        var wt = entry.wikitext || '',
            can = headingActions( entry ),
            several = !entry.isSet && ( !!entry.hasAlternatives ||
                ( entry.imageCount || estimateImageCount( wt ) ) > 1 );
        if ( can.archive ) {
            var status = detectClosedStatus( wt ),
                alt = String( currentResultParams( wt ).alternative || '' )
                    .replace( /<!--[\s\S]*?(?:-->|$)/g, '' ).trim();
            if ( status === FPC.SUCCESS_KEYWORD && !extractGalleryFromResultTemplate( wt ) ) {
                return { action: null, why: 'featured, but its result names no gallery' };
            }
            if ( status === FPC.SUCCESS_KEYWORD && several && !alt ) {
                return { action: null, why: 'featured with alternatives, and its result does not say which' };
            }
            return { action: 'archive' };
        }
        if ( can.confirm ) {
            var u = entry.unreviewed.params || {},
                words = resultWords( entry );
            if ( several ) {
                return { action: null, why: 'alternatives, whose votes are counted in the Close panel' };
            }
            if ( !entry.isDelist && ( u[ words.flag ] || '' ).toLowerCase() === 'yes' &&
                    !( u.gallery || extractGalleryFromResultTemplate( wt ) ) ) {
                return { action: null, why: 'featured by FPCBot, but its result names no gallery' };
            }
            return { action: 'confirm' };
        }
        if ( can.close ) {
            if ( readyForAutoClose( entry ) ) {
                if ( entry.verdict.result === FPC.SUCCESS_KEYWORD && !entry.gallery ) {
                    return { action: null, why: 'featured, but the nomination names no gallery' };
                }
                return { action: 'close' };
            }
            if ( /^(withdrawn|FPXed|FPDed)$/.test( entry.verdict.result ) ) {
                return { action: null, wait: true, why: entry.verdict.result + ', closed a day after its last edit' };
            }
            return { action: null, why: entry.isDelist ? 'a delisting, closed from its own panel' :
                'alternatives, whose winner the closer chooses' };
        }
        if ( entry.isDelist && entry.alreadyClosed ) {
            return { action: null, wait: true, why: 'a reviewed delisting, which FPCBot parks' };
        }
        if ( entry.isDelist && entry.cancelled ) {
            return { action: null, wait: true, why: 'a delisting ' + entry.cancelled + ', which FPCBot logs' };
        }
        if ( entry.delistAndReplace && entry.ageDays !== null && entry.ageDays >= VOTING_DAYS ) {
            return { action: null, why: 'delist and replace, counted by hand' };
        }
        return { action: null, wait: true, why: entry.verdict.reason };
    }

    /** Close one nomination as "Auto-close expired" does, with no panel. */
    function sweepClose( entry, api, line ) {
        return new Promise( function ( resolve, reject ) {
            doClose( {
                api: api,
                entry: entry,
                onProgress: line,
                onDone: function ( err, msg ) {
                    if ( err ) return reject( err );
                    if ( msg === 'skipped' ) {
                        return resolve( { left: 'votes from blocked or locked accounts, which the closer decides' } );
                    }
                    var result = detectClosedStatus( entry.wikitext || '' ) || entry.verdict.result;
                    // The close is saved either way. A parking that failed
                    // leaves the nomination listed, for FPCBot or a retry.
                    resolve( entry.archived ? { result: result, note: 'closed and archived' } :
                        { result: result, partial: true, note: 'closed; archiving had errors, FPCBot finishes it' } );
                }
            } );
        } );
    }

    /**
     * Confirm FPCBot's close when the votes that count agree with its count
     * and no vote needs a decision, then park it, as the Confirm panel does.
     * Anything else is left for the panel, where the closer sees why.
     */
    function sweepConfirm( entry, api, line, dryRun ) {
        var wt = entry.wikitext,
            words = resultWords( entry ),
            u = entry.unreviewed.params || {},
            status = ( u[ words.flag ] || '' ).toLowerCase() === 'yes' ? words.yes : words.no,
            galleryLink = entry.isDelist ? '' : u.gallery || extractGalleryFromResultTemplate( wt ),
            counts = botTally( entry );
        return checkNominationVoters( entry, api ).then( function ( judged ) {
            var mine = entry.filteredTally || { support: 0, oppose: 0, neutral: 0 },
                c = confirmCheck( counts, mine, judged.invalid, entry.tally && entry.tally.repeatVoters,
                    status, entry.isDelist );
            if ( !c.same ) {
                return { left: 'FPCBot counted ' + tallyText( entry, counts ) + ', the votes that count are ' +
                    tallyText( entry, mine ) + ( c.flips ? ', which makes it ' + c.result : '' ) };
            }
            if ( c.problems.length ) {
                return { left: c.problems.map( function ( p ) {
                    return p.who + ': ' + p.reason;
                } ).join( '; ' ) };
            }
            if ( dryRun ) {
                return { result: status, note: 'would be confirmed' };
            }
            var newText = confirmedText( entry, wt, counts, status, galleryLink );
            return saveConfirmedResult( entry, wt, newText, confirmSummary( entry, counts, status ), api ).then( function () {
                entry.wikitext = newText;
                entry.alreadyClosed = true;
                entry.reviewed = findResultTemplate( newText, words.template + 'reviewed' );
                entry.unreviewed = null;
                if ( entry.isDelist ) {
                    return { result: status, note: 'confirmed; FPCBot parks it at its next run' };
                }
                recordPendingClose( entry, status, galleryLink );
                return postCloseActions( entry, status, galleryLink, counts, api, line ).then( function () {
                    clearPending( entry.nomPage );
                    entry.archived = true;
                    return { result: status, note: 'confirmed and archived' };
                }, function ( err ) {
                    line( '✗ ' + ( ( err && err.message ) || err ) );
                    return { result: status, partial: true, note: 'confirmed; archiving had errors, FPCBot finishes it' };
                } );
            }, function ( e ) {
                // Refused before anything was written: the page changed,
                // went, or was reviewed by somebody else since it was read.
                if ( e && CONFIRM_REFUSALS[ e.code ] ) {
                    return { left: e.message };
                }
                throw e;
            } );
        } );
    }

    /** Park a reviewed result, as the Archive panel does. */
    function sweepArchive( entry, api, line ) {
        var wt = entry.wikitext,
            status = detectClosedStatus( wt ),
            galleryLink = extractGalleryFromResultTemplate( wt ),
            counts = extractCountsFromResultTemplate( wt ),
            tpl = findResultTemplate( wt, 'FPC-results-reviewed' ),
            alt = tpl && tpl.params && tpl.params.alternative;
        // The promotion is of the file alternative= names (see renderArchiver).
        if ( !entry.isSet && alt && /^File:/i.test( alt ) ) {
            entry.fileTitle = alt.trim().replace( /_/g, ' ' );
        }
        recordPendingClose( entry, status, galleryLink );
        return postCloseActions( entry, status, galleryLink, counts, api, line ).then( function () {
            clearPending( entry.nomPage );
            entry.archived = true;
            return { result: status, note: 'archived' };
        } );
    }

    /**
     * Finish every nomination on the candidate list that is ready, one after
     * the other, with the Close, Confirm or Archive its heading would offer:
     * Close as "Auto-close expired" does it, Confirm when the votes that
     * count agree with FPCBot's count and none of them needs a decision, and
     * Archive where a reviewed result is waiting to be parked. What needs a
     * person is left as it is and listed with the reason.
     *
     * Asked by commons-sweep, from any page. Nothing here draws: what happens
     * reaches the caller as events, and no toast is shown.
     *
     * @param {Object} api
     * @param {Object} [opts] { dryRun: write nothing, onProgress( event ),
     *  shouldStop(): asked before each nomination }
     * @return {Promise<Object>} { done: [ { nomPage, action, result, note,
     *  partial } ], left: [ { nomPage, why } ], failed: [ { nomPage, action,
     *  why } ], waiting, stopped }
     */
    function archiveReady( api, opts ) {
        opts = opts || {};
        var say = opts.onProgress || function () {},
            stop = opts.shouldStop || function () { return false; },
            report = { done: [], left: [], failed: [], waiting: 0, stopped: false };

        function loadAll( entries ) {
            var at = 0, loaded = 0;
            function worker() {
                if ( at >= entries.length ) return Promise.resolve();
                var e = entries[ at++ ];
                return Promise.resolve( loadNom( e, api ) ).then( function () {
                    say( { kind: 'loaded', done: ++loaded, total: entries.length } );
                    return worker();
                } );
            }
            // Six at a time. The FPC page reads them all at once, which is
            // more than a page that is about to write needs to ask.
            var workers = [];
            for ( var k = 0; k < Math.min( 6, entries.length ); k++ ) workers.push( worker() );
            return Promise.all( workers );
        }

        function runOne( p, line ) {
            if ( p.action === 'close' ) {
                if ( !opts.dryRun ) return sweepClose( p.entry, api, line );
                return checkNominationVoters( p.entry, api ).then( function ( judged ) {
                    return judged.invalid.some( function ( v ) { return v.decision; } ) ?
                        { left: 'votes from blocked or locked accounts, which the closer decides' } :
                        { result: p.entry.verdict.result, note: 'would be closed' };
                } );
            }
            if ( p.action === 'confirm' ) return sweepConfirm( p.entry, api, line, opts.dryRun );
            if ( opts.dryRun ) {
                return Promise.resolve( { result: detectClosedStatus( p.entry.wikitext ), note: 'would be archived' } );
            }
            return sweepArchive( p.entry, api, line );
        }

        return readWikitext( FPC.CANDIDATE_LIST_PAGE, api ).then( function ( page ) {
            if ( !page.exists ) throw new Error( FPC.CANDIDATE_LIST_PAGE + ' could not be read' );
            var entries = candidateEntries( page.text ), listed = {};
            entries.forEach( function ( e ) { listed[ e.nomPage ] = true; } );
            return orphanedWithdrawals( listed, api ).then( function ( orphans ) {
                entries = entries.concat( orphans );
                entries.forEach( function ( e ) { e.quiet = true; } );
                say( { kind: 'list', total: entries.length, orphans: orphans.length } );
                return loadAll( entries ).then( function () { return entries; } );
            } );
        } ).then( function ( entries ) {
            var plan = [];
            entries.forEach( function ( e ) {
                var a = sweepAction( e );
                if ( a.action ) plan.push( { entry: e, action: a.action } );
                else if ( a.wait ) report.waiting++;
                else report.left.push( { nomPage: e.nomPage, why: a.why } );
            } );
            say( { kind: 'plan', count: plan.length, left: report.left.length, waiting: report.waiting,
                plan: plan.map( function ( p ) { return { nomPage: p.entry.nomPage, action: p.action }; } ) } );
            if ( !plan.length ) return report;
            // Before any voter is checked (ensureWhitelist).
            return ensureWhitelist( api ).then( function () {
                var i = 0;
                function next() {
                    if ( i >= plan.length ) return Promise.resolve();
                    if ( stop() ) {
                        report.stopped = true;
                        return Promise.resolve();
                    }
                    var p = plan[ i++ ];
                    function line( l ) {
                        say( { kind: 'step', nomPage: p.entry.nomPage, line: l } );
                    }
                    say( { kind: 'start', index: i, count: plan.length, nomPage: p.entry.nomPage, action: p.action } );
                    return Promise.resolve().then( function () {
                        return runOne( p, line );
                    } ).then( function ( r ) {
                        if ( r.left ) {
                            report.left.push( { nomPage: p.entry.nomPage, why: r.left } );
                        } else {
                            report.done.push( { nomPage: p.entry.nomPage, action: p.action,
                                result: r.result, note: r.note, partial: !!r.partial } );
                        }
                        say( { kind: 'end', index: i, count: plan.length, nomPage: p.entry.nomPage,
                            action: p.action, outcome: r } );
                    }, function ( err ) {
                        var why = ( err && ( err.info || err.message ) ) || String( err );
                        report.failed.push( { nomPage: p.entry.nomPage, action: p.action, why: why } );
                        say( { kind: 'end', index: i, count: plan.length, nomPage: p.entry.nomPage,
                            action: p.action, error: why } );
                        // A session that has ended stops everything after it.
                        if ( err && /^(assertuserfailed|assertnamedfailed|notloggedin)$/.test( String( err.code || '' ) ) ) {
                            err.report = report;
                            throw err;
                        }
                        // Saved and then broken by the code itself: every
                        // close after it would be left unparked the same way.
                        if ( err && err.afterSave ) {
                            report.stopped = true;
                            i = plan.length;
                        }
                    } ).then( function () {
                        return opts.dryRun || i >= plan.length ? null : fpcDelay( 800 );
                    } ).then( next );
                }
                return next();
            } ).then( function () {
                if ( opts.dryRun ) return null;
                return Promise.resolve( saveWhitelist( api ) ).then( null, function () {} );
            } ).then( function () {
                return report;
            } );
        } );
    }

    // Per-nom: hide the verbose meta paragraph that appears under every
    // nom heading, "Voting period ends on …", the "Voters must check …"
    // links row, and the "Visit the nomination page to add or modify image
    // notes" line. All of this is either decorative or replaced by the
    // script's own badges (the X.Xd-remaining indicator already shows the
    // voting deadline). Also wrap a compact pill with hours-remaining for
    // the nom that uses the script's tally + age data.
    function compactNomMetadata( entry ) {
        var node = entry.head.nextElementSibling;
        var hops = 0;
        while ( node && hops++ < 20 ) {
            if ( node.classList && node.classList.contains( 'mw-heading' ) ) break;
            var txt = node.textContent || '';
            // The single <p> usually carries Voting period + Voters must check
            // + Visit-the-nomination-page line. Hide it wholesale.
            if ( /Voting period ends on/i.test( txt ) ||
                 /Voters\s+\S{1,12}\s+check\s*:/i.test( txt ) ||
                 /^\s*Visit\s+the\b/i.test( txt ) ) {
                node.style.display = 'none';
            }
            node = node.nextElementSibling;
        }
    }

    // Wrap the page's introductory content (everything BEFORE the first
    // nomination heading) in a collapsed <details>. Cleans up the FPC main
    // page so the noms are the first thing you see. Open/closed state is
    // persisted in localStorage so the user's choice survives page loads.
    function collapsePageIntro() {
        var parser = document.querySelector( '.mw-parser-output' );
        if ( !parser ) return;
        // Find the first NOM heading (not just any .mw-heading, section
        // headers like "== Daily log ==" don't carry a nomPage and we want
        // those collapsed too if they come before the first nom).
        var firstNomHead = null;
        var headings = parser.querySelectorAll( '.mw-heading' );
        for ( var i = 0; i < headings.length; i++ ) {
            if ( headingNomPage( headings[ i ] ) ) {
                firstNomHead = headings[ i ];
                break;
            }
        }
        if ( !firstNomHead ) return;
        // Walk only at parser-output's direct children to avoid pulling out
        // mw-heading wrappers that the nom is nested under.
        var collect = [];
        var node = parser.firstChild;
        while ( node && node !== firstNomHead && !( node.contains && node.contains( firstNomHead ) ) ) {
            // Never swallow our own bulk bar. attachBulkBar() runs first and
            // inserts it immediately before the first nom heading, so it sits
            // inside this range, collapsing it hid the summary, the
            // auto-close button and the under-reviewed queue behind a closed
            // <details> on every fresh load.
            if ( !( node.classList && node.classList.contains( 'fpc-archiver-bulk' ) ) ) {
                collect.push( node );
            }
            node = node.nextSibling;
        }
        if ( collect.length < 2 ) return; // nothing meaningful above the noms
        var details = document.createElement( 'details' );
        details.className = 'fpc-archiver-intro';
        var savedOpen = false;
        try { savedOpen = localStorage.getItem( 'fpcArchiver.introOpen' ) === '1'; }
        catch ( e ) {}
        details.open = savedOpen;
        details.addEventListener( 'toggle', function () {
            try { localStorage.setItem( 'fpcArchiver.introOpen', details.open ? '1' : '0' ); }
            catch ( e ) {}
        } );
        var summary = document.createElement( 'summary' );
        summary.className = 'fpc-archiver-intro-summary';
        summary.textContent = 'Show FPC page introduction (rules, guidance, links)';
        details.appendChild( summary );
        collect.forEach( function ( n ) { details.appendChild( n ); } );
        parser.insertBefore( details, firstNomHead );
    }

    function installUnloadGuard() {
        window.addEventListener( 'beforeunload', function ( e ) {
            var pending = readPending();
            var active = pending.filter( function ( p ) { return Date.now() - p.startedAt < 60000; } );
            if ( !active.length ) return;
            e.preventDefault();
            // String is ignored by modern browsers but property must be set.
            e.returnValue = 'fpc-archiver is still saving close actions.';
            return e.returnValue;
        } );
    }

    // ─── Post-close UI: progress panel ─────────────────────────────────────
    function showPostClosePanel( panel, result ) {
        if ( !panel ) return;
        // Replace any prior "Saving…" status with a fresh post-close panel.
        var existing = panel.querySelector( '.fpc-archiver-postclose' );
        if ( existing ) existing.parentNode.removeChild( existing );
        var div = document.createElement( 'div' );
        div.className = 'fpc-archiver-postclose';
        var h = document.createElement( 'h4' );
        h.textContent = 'Closed as ' + result + '. Post-close actions:';
        var ul = document.createElement( 'ul' );
        ul.className = 'fpc-archiver-postclose-log';
        div.appendChild( h );
        div.appendChild( ul );
        panel.appendChild( div );
    }

    // What happens to a delisting once its reviewed result is saved, said in
    // the panel. FPCBot parks it at its next run (05:00, 13:00 and 21:00 UTC,
    // Candidate.park): it adds the word to the heading when it is missing,
    // takes a delisted picture out of the list of recent FPs, its galleries
    // and {{Assessments}}, and moves the nomination to the log. That is the
    // inverse of the parking this script runs for a promotion, and FPCBot has
    // done it alone for every delisting so far.
    function showDelistHandover( panel, result ) {
        showPostClosePanel( panel, result );
        appendPostCloseLine( panel, '✓ Result and heading saved' );
        appendPostCloseLine( panel, '↷ ' + ( result === 'delisted' ?
            'FPCBot takes the picture out of the FP list, its galleries and {{Assessments}} and moves the ' +
                'nomination to the log at its next run (05:00, 13:00 or 21:00 UTC)' :
            'FPCBot moves the nomination to the log at its next run (05:00, 13:00 or 21:00 UTC)' ) );
    }

    function appendPostCloseLine( panel, line ) {
        if ( !panel ) return;
        var ul = panel.querySelector( '.fpc-archiver-postclose-log' );
        if ( !ul ) return;
        var label = line.replace( /^[⋯✓↷✗] +/, '' ).replace( /, [\s\S]*$/, '' );
        var children = Array.prototype.slice.call( ul.children );
        var existing = null;
        for ( var i = 0; i < children.length; i++ ) {
            var t = children[ i ].textContent;
            var tlabel = t.replace( /^[⋯✓↷✗] +/, '' ).replace( /, [\s\S]*$/, '' );
            if ( tlabel === label ) { existing = children[ i ]; break; }
        }
        if ( existing ) { existing.textContent = line; return; }
        var li = document.createElement( 'li' );
        li.textContent = line;
        ul.appendChild( li );
    }

    function injectStyles() {
        var css = [
            '.fpc-archiver-wrap { display:inline-block; margin-left:8px; vertical-align:middle; }',
            '.fpc-archiver-btn { background:#7c3aed; color:#fff; border:0; border-radius:3px; padding:2px 10px; font-size:0.85em; cursor:pointer; font-weight:600; }',
            '.fpc-archiver-btn:hover { background:#6d28d9; }',
            // Archive button shown for already-closed noms (run FPCBot tasks).
            // Amber to distinguish from the violet Close button.
            '.fpc-archiver-btn-archive { background:#d97706; }',
            '.fpc-archiver-btn-archive:hover { background:#b45309; }',
            '.fpc-archiver-submit-archive { background:#d97706; }',
            '.fpc-archiver-submit-archive:hover { background:#b45309; }',
            // Confirm-the-bot button, emerald to distinguish from purple
            // Close and amber Archive.
            '.fpc-archiver-btn-confirm { background:#059669; }',
            '.fpc-archiver-btn-confirm:hover { background:#047857; }',
            '.fpc-archiver-submit-confirm { background:#059669; }',
            '.fpc-archiver-submit-confirm:hover { background:#047857; }',
            '.fpc-archiver-panel { margin:8px 0 16px; padding:10px; border:1px solid #d0d7de; background:#faf5ff; border-radius:6px; max-width:760px; }',
            '.fpc-archiver-head { font-weight:600; margin-bottom:4px; }',
            '.fpc-archiver-info { font-size:0.9em; margin-bottom:6px; color:#374151; }',
            '.fpc-archiver-preview { background:#f3f4f6; border-left:3px solid #7c3aed; padding:6px 10px; margin:6px 0; border-radius:3px; }',
            '.fpc-archiver-intro { margin:8px 0 16px; border:1px solid #d8b4fe; border-radius:6px; background:#faf5ff; }',
            '.fpc-archiver-intro-summary { padding:8px 12px; cursor:pointer; font-weight:600; color:#6d28d9; user-select:none; }',
            '.fpc-archiver-intro-summary:hover { background:#f3e8ff; border-radius:6px 6px 0 0; }',
            '.fpc-archiver-intro[open] .fpc-archiver-intro-summary { border-bottom:1px solid #d8b4fe; }',
            '.fpc-archiver-intro[open] > :not(summary) { padding:0 12px; }',
            '.fpc-archiver-form label { display:block; margin:4px 0; font-size:0.9em; }',
            '.fpc-archiver-form input[type=text] { width:60%; padding:2px 4px; }',
            '.fpc-archiver-form select { padding:2px 4px; }',
            '.fpc-archiver-votes-row { margin:4px 0; font-size:0.9em; }',
            '.fpc-archiver-form label.fpc-archiver-votes-field { display:inline-block; margin:2px 14px 2px 0; }',
            '.fpc-archiver-votes { width:4.5em; padding:2px 4px; }',
            '.fpc-archiver-votes-hint { color:#6b7280; font-size:0.9em; margin-top:2px; }',
            '.fpc-archiver-bar { margin-top:8px; display:flex; gap:6px; }',
            '.fpc-archiver-submit { background:#7c3aed; color:#fff; border:0; border-radius:3px; padding:4px 12px; cursor:pointer; font-weight:600; }',
            '.fpc-archiver-cancel { background:#6b7280; color:#fff; border:0; border-radius:3px; padding:4px 12px; cursor:pointer; font-weight:600; }',
            '.fpc-archiver-status { font-weight:600; color:#065f46; }',
            '.fpc-archiver-error { font-weight:600; color:#991b1b; }',
            '.fpc-archiver-bulk { margin:8px 0; padding:8px 10px; border:1px solid #d8b4fe; background:#faf5ff; border-radius:6px; font-size:0.92em; display:flex; gap:10px; align-items:center; flex-wrap:wrap; }',
            '.fpc-archiver-bulk label { display:inline-flex; align-items:center; gap:4px; }',
            '.fpc-archiver-bulk-summary { color:#4b5563; }',
            '.fpc-archiver-auto-btn { background:#7c3aed; color:#fff; border:0; border-radius:3px; padding:3px 12px; cursor:pointer; font-weight:600; }',
            '.fpc-archiver-underreviewed { flex-basis:100%; }',
            '.fpc-archiver-ur > summary { cursor:pointer; color:#7c3aed; font-weight:600; }',
            '.fpc-archiver-ur-list { margin:6px 0 0 0; padding:0; list-style:none; columns:2; column-gap:22px; }',
            '.fpc-archiver-ur-row { break-inside:avoid; padding:1px 0; }',
            '.fpc-archiver-ur-meta { color:#6b7280; margin-left:6px; font-size:0.9em; }',
            '.fpc-archiver-ur-urgent .fpc-archiver-ur-meta { color:#b45309; font-weight:600; }',
            '.fpc-archiver-ur-note { margin-top:6px; color:#6b7280; font-size:0.88em; font-style:italic; }',
            '@media (max-width:900px) { .fpc-archiver-ur-list { columns:1; } }',
            '.fpc-archiver-badge { margin-left:8px; padding:1px 6px; border-radius:3px; font-size:0.75em; vertical-align:middle; }',
            '.fpc-archiver-badge-open { background:#dbeafe; color:#1e40af; }',
            '.fpc-archiver-badge-expired { background:#fee2e2; color:#991b1b; font-weight:600; }',
            '.fpc-archiver-badge-closed { background:#d1fae5; color:#065f46; }',
            '.fpc-archiver-invalid { margin-left:6px; padding:1px 8px; border-radius:3px; font-size:0.75em; vertical-align:middle; background:#fef3c7; color:#92400e; font-weight:600; cursor:pointer; }',
            '.fpc-archiver-invalid:hover { background:#fde68a; }',
            '.fpc-archiver-invalid-panel { margin:8px 0 16px; padding:10px; border:1px solid #fcd34d; background:#fffbeb; border-radius:6px; max-width:760px; }',
            '.fpc-archiver-invalid-panel ul { margin:6px 0 6px 1.2em; }',
            '.fpc-archiver-invalid-panel code { background:#fef3c7; padding:1px 4px; border-radius:2px; }',
            // Votes of blocked or locked accounts, shown in the Close panel with
            // the closer's choice, and the voter check in the Confirm panel.
            '.fpc-archiver-flagged { margin:8px 0; padding:8px 10px; border:1px solid #fca5a5; background:#fef2f2; border-radius:4px; }',
            '.fpc-archiver-flagged ul, .fpc-archiver-confirm-check ul { margin:4px 0 6px 1.2em; }',
            '.fpc-archiver-flagged-note { font-size:0.85em; color:#7f1d1d; margin-top:4px; }',
            '.fpc-archiver-overlimit { padding:1px 8px; border-radius:3px; font-size:0.72em; vertical-align:middle; font-weight:600; background:#fef3c7; color:#92400e; cursor:pointer; }',
            '.fpc-archiver-overlimit:hover { background:#fde68a; }',
            '.fpc-archiver-ol-panel { display:block; margin:6px 0 10px; padding:10px 12px; max-width:560px; border:1px solid #f59e0b; background:#fffbeb; border-radius:6px; font-size:0.85em; color:#1f2937; line-height:1.5; }',
            '.fpc-archiver-ol-h { font-weight:700; color:#92400e; margin-bottom:5px; }',
            '.fpc-archiver-ol-sub { font-size:0.92em; color:#4b5563; margin-bottom:3px; }',
            '.fpc-archiver-ol-list { margin:0 0 8px; padding-left:18px; }',
            '.fpc-archiver-ol-list li { margin-bottom:2px; }',
            '.fpc-archiver-ol-list a { color:#1d4ed8; }',
            '.fpc-archiver-ol-note { font-size:0.85em; color:#6b7280; margin-bottom:9px; }',
            '.fpc-archiver-ol-actions { display:flex; gap:8px; }',
            '.fpc-archiver-ol-fpd { background:#b45309; color:#fff; border:0; border-radius:4px; padding:5px 12px; font-weight:600; cursor:pointer; }',
            '.fpc-archiver-ol-fpd:hover { background:#92400e; }',
            '.fpc-archiver-ol-fpd:disabled { opacity:0.6; cursor:default; }',
            '.fpc-archiver-ol-x { background:none; border:1px solid #d1d5db; border-radius:4px; padding:5px 10px; cursor:pointer; color:#374151; }',
            '.fpc-archiver-image-tip { position:absolute; z-index:9999; background:#1f2937; color:#f9fafb; padding:6px 10px; border-radius:4px; font-size:0.8em; box-shadow:0 4px 12px rgba(0,0,0,0.2); max-width:280px; }',
            '.fpc-archiver-checktool { margin-left:auto; }',
            '.fpc-archiver-check-input { padding:2px 6px; }',
            '.fpc-archiver-check-btn { background:#0369a1; color:#fff; border:0; border-radius:3px; padding:3px 10px; cursor:pointer; font-weight:600; }',
            '.fpc-archiver-check-panel { margin:8px 0 16px; padding:10px; border:1px solid #93c5fd; background:#eff6ff; border-radius:6px; max-width:none; }',
            '.fpc-archiver-check-list { margin:6px 0; list-style:none; padding:0; columns:2; column-gap:18px; }',
            '@media (max-width: 1100px) { .fpc-archiver-check-list { columns:1; } }',
            '.fpc-archiver-check-list li { padding:3px 0; border-top:1px solid #e5e7eb; break-inside:avoid; -webkit-column-break-inside:avoid; page-break-inside:avoid; }',
            '.fpc-archiver-check-list li:first-child { border-top:0; }',
            '.fpc-archiver-check-fail b { color:#b91c1c; }',
            '.fpc-archiver-check-pass { color:#4b5563; }',
            '.fpc-archiver-check-pass b { color:#065f46; }',
            // Severity gradient: sev-1 (mild yellow) → sev-5 (alarming red)
            '@keyframes fpc-pulse { 0%,100% { box-shadow:0 0 6px rgba(220,38,38,0.5); } 50% { box-shadow:0 0 10px rgba(220,38,38,0.9); } }',
            '.fpc-archiver-disc { padding:1px 8px; border-radius:3px; font-size:0.72em; vertical-align:middle; font-weight:600; cursor:help; }',
            '.fpc-archiver-disc-first { background:#cffafe; color:#155e75; }',
            '.fpc-archiver-disc-cond { background:#fef9c3; color:#854d0e; }',
            '.fpc-archiver-disc-lic { background:#fed7aa; color:#9a3412; }',
            '.fpc-archiver-disc-pol { background:#fecaca; color:#991b1b; }',
            '.fpc-archiver-loupe-btn { position:absolute; z-index:9998; background:#ffffffcc; backdrop-filter:blur(2px); border:1px solid #d0d7de; border-radius:4px; padding:2px 6px; font-size:16px; cursor:pointer; box-shadow:0 2px 6px rgba(0,0,0,0.15); }',
            '.fpc-archiver-loupe-btn:hover { background:#ffffff; }',
            '.fpc-archiver-loupe-panel { position:absolute; z-index:99999; border:3px solid #fff; border-radius:50%; box-shadow:0 4px 20px rgba(0,0,0,0.4); background-repeat:no-repeat; background-color:#000; overflow:hidden; }',
            '.fpc-archiver-loupe-status { position:absolute; top:18px; left:50%; transform:translateX(-50%); background:rgba(0,0,0,0.65); color:#fff; font-size:0.8em; padding:3px 10px; border-radius:10px; pointer-events:none; white-space:nowrap; font-weight:600; }',
            '.fpc-archiver-loupe-ring { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; opacity:0; transition:opacity 0.15s; }',
            '.fpc-archiver-loupe-loading .fpc-archiver-loupe-ring { opacity:1; }',
            '@keyframes fpc-loupe-spin { 0% { transform: rotate(-90deg); } 100% { transform: rotate(270deg); } }',
            // EXIF aside, anchored beside image via JS-set top/left, same coord
            // system as the old hover tooltip (rect + window.scroll), so it stays
            // in the same spot the hover used. Sectioned for readability.
            // EXIF aside: position:absolute in document.body, anchored to the
            // right edge of the image. Original approach, doesn't disturb the
            // document layout at all.
            // Below-image variant for panoramic photos. In-flow block at a
            // fixed comfortable reading width (matches the side-aside\'s
            // 680px), never stretches to the panorama\'s 1200+ px width.
            // In-place image notes on the FPC main page.
            '.fpc-archiver-notes-layer { position:absolute; pointer-events:auto; cursor:crosshair; z-index:5; }',
            '.fpc-archiver-note { position:absolute; box-sizing:border-box; border:2px solid #3b82f6; background:rgba(59,130,246,0.10); pointer-events:auto; cursor:help; transition:background 0.12s; }',
            '.fpc-archiver-note:hover { background:rgba(59,130,246,0.28); border-color:#1d4ed8; z-index:2; }',
            '.fpc-archiver-note-tip { position:absolute; top:100%; left:0; margin-top:4px; padding:6px 10px; background:#1f2937; color:#f9fafb; font-size:12px; line-height:1.4; white-space:pre-wrap; border-radius:4px; box-shadow:0 4px 12px rgba(0,0,0,0.28); max-width:340px; opacity:0; pointer-events:none; transition:opacity 0.12s; z-index:10; }',
            // Show the tooltip only while the loupe is hidden (otherwise both
            // overlays compete on hover and the page gets noisy). The loupe
            // sets display:block as an inline style when active, none when
            // hidden, match the active form to suppress the tooltip.
            '.fpc-archiver-note:hover .fpc-archiver-note-tip { opacity:1; }',
            'body:has(.fpc-archiver-loupe-panel[style*="display: block"]) .fpc-archiver-note-tip { opacity:0 !important; }',
            '.fpc-archiver-note-draft { position:absolute; box-sizing:border-box; border:2px dashed #f59e0b; background:rgba(245,158,11,0.18); pointer-events:none; }',
            // Toggle button placed BELOW the image (not over it).
            '.fpc-archiver-notes-toggle { display:inline-block; margin:6px 0 0; background:#1f2937; color:#f9fafb; border:none; padding:4px 12px; border-radius:4px; font-size:11.5px; font-weight:600; cursor:pointer; box-shadow:0 1px 3px rgba(0,0,0,0.15); transition:background 0.12s; vertical-align:middle; }',
            '.fpc-archiver-notes-toggle:hover { background:#111827; }',
            '.fpc-archiver-notes-toggle-active { background:#dc2626; }',
            '.fpc-archiver-notes-toggle-active:hover { background:#b91c1c; }',
            // Polished add-note modal in place of the native prompt.
            '.fpc-archiver-note-modal-overlay { position:fixed; inset:0; background:rgba(15,23,42,0.55); backdrop-filter:blur(2px); -webkit-backdrop-filter:blur(2px); z-index:10005; display:flex; align-items:center; justify-content:center; padding:20px; }',
            '.fpc-archiver-note-modal { background:#fff; color:#0f172a; border-radius:8px; width:460px; max-width:100%; padding:18px 22px; box-shadow:0 20px 60px rgba(0,0,0,0.35); font-size:14px; }',
            '.fpc-archiver-note-modal-head { font-weight:bold; font-size:16px; margin-bottom:10px; color:#0f172a; }',
            '.fpc-archiver-note-modal-ta { width:100%; box-sizing:border-box; height:110px; padding:8px 10px; font-family:inherit; font-size:13px; border:1px solid #cbd5e1; border-radius:5px; resize:vertical; line-height:1.45; }',
            '.fpc-archiver-note-modal-ta:focus { outline:none; border-color:#1d4ed8; box-shadow:0 0 0 2px rgba(29,78,216,0.15); }',
            '.fpc-archiver-note-modal-hint { color:#94a3b8; font-size:11.5px; margin:4px 0 12px; }',
            '.fpc-archiver-note-modal-actions { display:flex; justify-content:flex-end; gap:8px; }',
            '.fpc-archiver-note-modal-actions button { padding:7px 16px; border:1px solid #cbd5e1; background:#fff; border-radius:5px; cursor:pointer; font-size:13px; font-weight:500; color:#334155; }',
            '.fpc-archiver-note-modal-actions button:hover { background:#f1f5f9; }',
            '.fpc-archiver-note-modal-submit { background:linear-gradient(180deg,#2563eb,#1d4ed8) !important; color:#fff !important; border-color:#1e3a8a !important; }',
            '.fpc-archiver-note-modal-submit:hover { background:linear-gradient(180deg,#1d4ed8,#1e3a8a) !important; }',
            // Sensor-size visualizer, proportional sensor icon in the sensor
            // info row. Larger box = larger sensor. Colour gradient from red
            // (small/phone) to purple (large/medium format).
            // Outer dark frame = chip package/PCB. Inner span (set inline by JS)
            // = colored active sensor area with sub-pixel pattern.
            // Floats right inside the camera section so it doesn't eat horizontal
            // space on the camera-name line.
            // Subtle help icon ⓘ at end of EXIF rows; native title tooltip on hover.
            '.fpc-exif-cam-link { color:inherit; text-decoration:none; border-bottom:1px dotted rgba(251,191,36,0.45); }',
            '.fpc-exif-cam-link:hover { color:#fbbf24; border-bottom-color:#fbbf24; }',
            '.fpc-exif-cam-type { margin-left:6px; padding:1px 6px; border-radius:3px; background:#374151; color:#fbbf24; font-size:0.85em; vertical-align:middle; }',
            '.fpc-exif-climate { margin-top:2px; }',
            // Inline EXIF block used for SET nominations, placed below each
            // gallery thumb in the document flow (no absolute positioning, so
            // multiple thumbs in a row don\'t overlap).
            '.fpc-archiver-stats-pill { background:#fef3c7; color:#78350f; padding:2px 10px; border-radius:4px; font-size:0.85em; font-weight:600; margin-left:auto; cursor:help; }',
            '.fpc-archiver-discrepancy { display:inline-block; background:#fee2e2; color:#991b1b; padding:3px 8px; border-radius:4px; border-left:3px solid #b91c1c; margin-top:2px; }',
            // Educational-value tier inside EXIF aside. Five levels, warmer
            // gradient as adoption climbs. Stars use a dim "empty" track so
            // even Bajo shows the full 5-star scale for context.
            // Post-close progress panel, shown under the close panel after the
            // result template is written. Each step gets one line that updates
            // in-place (⋯ → ✓ / ↷ / ✗) as the sequence runs.
            '.fpc-archiver-postclose { margin-top:12px; padding:10px; background:#f9fafb; border:1px solid #e5e7eb; border-radius:4px; }',
            '.fpc-archiver-postclose h4 { margin:0 0 6px; font-size:1em; color:#374151; }',
            '.fpc-archiver-postclose-log { margin:0; padding-left:18px; font-family:ui-monospace,Menlo,Consolas,monospace; font-size:0.82em; color:#1f2937; }',
            '.fpc-archiver-postclose-log li { padding:1px 0; list-style:none; }'
        ].join( '\n' );
        var s = document.createElement( 'style' );
        s.textContent = css;
        document.head.appendChild( s );
    }

    // Pure functions exposed for fpc-archiver.test.js. Everything here is
    // input→output with no DOM and no API, which is exactly the part worth
    // regression-testing: the vote parser, the voting-period anchor, the
    // verdict, the quota split and the wikitext splicing.
    if ( typeof module !== 'undefined' && module.exports ) {
        module.exports = {
            constants: { VOTING_DAYS: VOTING_DAYS, FIFTH_DAY: FIFTH_DAY,
                ELIGIBLE_DAYS: ELIGIBLE_DAYS, ELIGIBLE_EDITS: ELIGIBLE_EDITS,
                LONG_STANDING_EDITS: LONG_STANDING_EDITS, LONG_STANDING_DAYS: LONG_STANDING_DAYS },
            eligibility: {
                qualifyingNamespaces: qualifyingNamespaces,
                eligibleSince: eligibleSince,
                isLongStanding: isLongStanding,
                sockBlockOf: sockBlockOf,
                voteProblem: voteProblem,
                verifyEligibility: verifyEligibility,
                firstVoteTimes: firstVoteTimes,
                resultLineIndex: resultLineIndex,
                judgeRecords: judgeRecords,
                confirmCheck: confirmCheck,
                renamedTo: renamedTo,
                attributeUnsigned: attributeUnsigned,
                // A fresh page load: nothing learnt about any voter yet.
                _reset: function ( list ) {
                    voterFacts = {};
                    lockChecked = {};
                    whitelist = list || {};
                },
                _whitelist: function () { return whitelist; }
            },
            votes: {
                voteSegments: voteSegments,
                strikeVoteAt: strikeVoteAt,
                isStruckAt: isStruckAt,
                isVerbatimAt: isVerbatimAt,
                classifyTemplate: classifyTemplate,
                extractSignerFromLine: extractSignerFromLine,
                lineSignatureTime: lineSignatureTime,
                unsignedTemplates: unsignedTemplates,
                blankIgnored: blankIgnored,
                extractVoteRecords: extractVoteRecords,
                tallyVotes: tallyVotes,
                countOnePerPerson: countOnePerPerson,
                detectCancellation: detectCancellation,
                estimateImageCount: estimateImageCount,
                detectAlternativeFiles: detectAlternativeFiles,
                computeVerdict: computeVerdict,
                kindWord: kindWord,
                hasDelistAndReplaceVote: hasDelistAndReplaceVote,
                analyse: analyse,
                headingActions: headingActions
            },
            dates: { nominationStartDate: nominationStartDate },
            naming: {
                stripNomPrefixes: stripNomPrefixes,
                nameToSortKey: nameToSortKey,
                bareFilename: bareFilename,
                wikipattern: wikipattern,
                parseGalleryLink: parseGalleryLink,
                canonUser: canonUser
            },
            archive: {
                detectSubjectPhrase: detectSubjectPhrase,
                galleryFromNomination: galleryFromNomination,
                cleanGalleryLink: cleanGalleryLink,
                filterNomination: filterNomination,
                ensureArchiveCategories: ensureArchiveCategories,
                serialiseClose: serialiseClose,
                postCloseActions: postCloseActions,
                _setCloseRunner: function ( fn ) {
                    var previous = closeRunner;
                    closeRunner = fn;
                    return previous;
                },
                addArchiveCategories: addArchiveCategories,
                confirmSaved: confirmSaved,
                saveWikitext: saveWikitext,
                addToLog: addToLog,
                saveConfirmedResult: saveConfirmedResult,
                addToCurrentMonth: addToCurrentMonth,
                statusCatNames: statusCatNames,
                findGalleryInsertionPlace: findGalleryInsertionPlace,
                galleryLink: galleryLink,
                promotionParams: promotionParams,
                noticeAlreadyThere: noticeAlreadyThere,
                notifyNominator: notifyNominator,
                alternativeImageLines: alternativeImageLines,
                tallyByVersion: tallyByVersion,
                firstVoteLineOf: firstVoteLineOf,
                firstSignedLineOf: firstSignedLineOf,
                votesPass: votesPass,
                readyForAutoClose: readyForAutoClose,
                doClose: doClose,
                headingNomPage: headingNomPage,
                openPanelUnder: openPanelUnder,
                buildResultTemplate: buildResultTemplate,
                updateHeadingLine: updateHeadingLine,
                botTally: botTally,
                resultWords: resultWords,
                tallyText: tallyText,
                chosenAlternative: chosenAlternative,
                currentResultParams: currentResultParams,
                titleFromWikitext: titleFromWikitext,
                detectCreator: detectCreator,
                sectionHolding: sectionHolding,
                voteSummary: voteSummary,
                promotionNote: promotionNote,
                promotionHeading: promotionHeading,
                replaceGalleryParam: replaceGalleryParam,
                findUnsortedInsertionPlace: findUnsortedInsertionPlace,
                updateAssessmentsTemplate: updateAssessmentsTemplate
            },
            margin: { voteMargin: voteMargin },
            queue: { underReviewedNoms: underReviewedNoms, _setNoms: function ( n ) { noms = n; } },
            sweep: {
                candidateEntries: candidateEntries,
                sweepAction: sweepAction,
                archiveReady: archiveReady,
                confirmedText: confirmedText,
                confirmSummary: confirmSummary,
                ensureWhitelist: ensureWhitelist,
                // The whitelist as a fresh page load finds it, read or not.
                _whitelistState: function ( loaded, unread ) {
                    whitelistLoaded = loaded;
                    whitelistUnread = unread;
                    whitelistRequested = loaded || unread;
                    whitelistDirty = false;
                }
            }
        };
    }

    // What another script may ask of this one, on any page: commons-sweep
    // finishes every nomination that is ready with it. Fired last, once every
    // constant above has its value, and mw.hook remembers the firing, so a
    // script that loads after this one still receives it.
    if ( IS_BROWSER && mw.hook ) {
        mw.hook( 'fpcArchiver.api' ).fire( { archiveReady: archiveReady } );
    }

}() );
