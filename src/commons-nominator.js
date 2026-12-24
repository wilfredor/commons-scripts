// [[Category:User scripts by Wilfredor|commons-nominator]] <nowiki>
/*
 * Commons Nominator, Wilfredor
 *
 * Adds "Nominate for…" links on Commons File: pages for the three
 * image-quality processes, and files the nomination with ONE edit per
 * explicit click (strictly human-paced, nothing is written without a click):
 *
 *   • 🌟 Featured Picture (FPC), creates the nomination subpage and
 *       transcludes it at the top of the candidate list. Enforces the
 *       2-active-nomination cap (rule 11).  [extracted from fpc-archiver.js]
 *   • 🅀 Quality Image (QIC), adds one gallery line under today's UTC
 *       date heading on the QIC candidate list. Enforces the 5-per-day cap.
 *   • Ⓥ Valued Image (VIC), creates the nomination subpage and appends
 *       the file to the {{VICs}} list. No daily/open cap (per-scope uniqueness
 *       is a reviewer judgement, surfaced as a reminder).
 *
 * The FP nomination flow (button + dialog + gallery picker + submit) was moved
 * out of fpc-archiver.js verbatim; the archiver is now the closer + EXIF panel
 * only. The deep image-quality engine (camera DB, diffraction, sharpness) is
 * NOT duplicated here, the dialog shows lightweight, objective hard-rule
 * checks only.
 *
 * Install: add to Special:MyPage/common.js
 *     mw.loader.load('/w/index.php?title=User:Wilfredor/commons-nominator.js&action=raw&ctype=text/javascript');
 */
( function () {
    'use strict';

    var ns = mw.config.get( 'wgNamespaceNumber' );
    var page = mw.config.get( 'wgPageName' ) || '';
    var isFilePage = ns === 6 && /^File:/.test( page );
    // FPC nomination-subpage editor, the rule-11 banner guard (moved from
    // fpc-archiver.js). Fires when the user manually opens the editor for a
    // brand-new FPC nomination subpage (File:/Set/removal variants).
    var isFpcEditPage = /^Commons:Featured[ _]picture[ _]candidates\/(File:|Set\/|removal\/)/.test( page );
    var isFpcNomPage = /^Commons:Featured[ _]picture[ _]candidates\/File:/.test( page );
    var isFpcPage = /^Commons:Featured[ _]picture[ _]candidates(?:\/|$)/.test( page );
    var isCategoryPage = ns === 14;
    // The links belong on these pages only. The guard used to return here,
    // before any of the constants below were set, which left nothing that
    // another script could ask of this one anywhere else. commons-sweep asks
    // it to nominate from the user's queue on whatever page its button is
    // pressed, so the constants are always set and only the links wait.
    var onItsPages = isFilePage || isFpcPage || isCategoryPage;

    // Canonical page titles used across the three processes.
    var QIC_LIST = 'Commons:Quality images candidates/candidate list';
    // Where a promoted Quality Image ends up, whichever template put it there,
    // {{QualityImage}} or {{Assessments|quality=1}}. Checked against 500 of
    // this user's own Quality Images on 2026-09-25: 500 of them were in it.
    var QI_CATEGORY = 'Category:Quality images';
    var VIC_LIST = 'Commons:Valued image candidates/candidate list';
    // QIC: "No more than five images per day can be added by a single nominator."
    var QIC_DAILY_CAP = 5;
    // FPC general rules 1 and 11: "The voting period is 9 complete days
    // counted from the nomination", and "Only two active nominations by the
    // same user (that is, nominations under review and not yet closed) are
    // allowed". Delistings have two more of their own: "Only two active
    // delisting nominations per user, which is in addition to the limit of
    // two active regular nominations".
    var FPC_VOTING_DAYS = 9;
    var FPC_ACTIVE_CAP = 2;
    // COM:IG, the two megapixel floor for bitmapped images.
    var QI_MIN_PIXELS = 2000000;
    var TICK_PICK = 'Pick this one, then use the button at the bottom right';
    // How long the prefilled QIC caption may be. See the note where it is used.
    var QIC_DESC_MAX = 120;
    var VIC_SUBPAGE_PREFIX = 'Commons:Valued image candidates/';
    var MONTHS = [ 'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December' ];

    // Shared cache for the FP gallery icon map (also the catalog of every known
    // leaf gallery name). Populated lazily on the first FP-nominate dialog open.
    var fpgIconMapPromise = null;

    if ( onItsPages ) {
        mw.loader.using( [ 'mediawiki.api', 'mediawiki.notification', 'mediawiki.util', 'mediawiki.ForeignApi' ] ).done( function () {
            injectStyles();
            var api = new mw.Api();
            if ( isFilePage ) {
                setupNominateButtons( api );
            } else if ( isFpcPage && mw.config.get( 'wgAction' ) === 'view' ) {
                setupFpcRenameButtons( api );
            } else if ( isFpcEditPage ) {
                checkActiveNomLimitOnEdit( api );
            } else if ( isCategoryPage ) {
                setupCategoryActions( api );
            }
        } );
    }

    // Dispatcher: insert all three nominate links on a File: page. Each link
    // runs its own precheck + dialog; they share helpers but never auto-fire.
    function setupNominateButtons( api ) {
        setupNominateButton( api );   // 🌟 FP  (full dialog: gallery + samples)
        setupQicNominateLink( api );  // 🅀 QIC (≤5/day guard)
        setupVicNominateLink( api );  // Ⓥ VIC (subpage + {{VICs}} append)
        setupPotdLink( api );         // 🗓 POTD (FP never POTD → next free date)
        setupWikidataImageLink( api );// 🖼 set this FP as its depicted item's Wikidata image (P18)
        setupSuggestArticlesLink( api ); // 🔎 find en.wp articles this FP could illustrate
    }


    function normalizeFileTitle( value ) {
        value = String( value || '' ).replace( /_/g, ' ' ).trim();
        value = value.replace( /^\s*(?:File|Image)\s*:\s*/i, '' ).replace( /\s+/g, ' ' );
        return value ? 'File:' + value : '';
    }

    function titleCore( title ) {
        return String( title || '' ).replace( /^(?:File|Image):/i, '' );
    }

    function mwTitlePattern( title ) {
        return String( title || '' ).replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ).replace( /[ _]+/g, '[ _]+' );
    }

    function replaceFpcFileRefs( wt, oldFile, newFile ) {
        var oldCore = titleCore( oldFile );
        var newCore = titleCore( newFile );
        var linkRe = new RegExp( '(\\[\\[\\s*:?\\s*)(File|Image)(\\s*:\\s*)' +
            mwTitlePattern( oldCore ) + '(?=([\\]|#]))', 'gi' );
        wt = wt.replace( linkRe, function ( m, open, nsText, colon ) {
            return open + 'File' + colon + newCore;
        } );
        [
            'File:' + oldCore,
            'Image:' + oldCore,
            'File:' + oldCore.replace( / /g, '_' ),
            'Image:' + oldCore.replace( / /g, '_' )
        ].sort( function ( a, b ) { return b.length - a.length; } ).forEach( function ( old ) {
            wt = wt.split( old ).join( 'File:' + newCore );
        } );
        wt = wt.split( oldCore ).join( newCore );
        wt = wt.split( oldCore.replace( / /g, '_' ) ).join( newCore.replace( / /g, '_' ) );
        return wt;
    }

    function replaceFpcNomPageRefs( wt, oldNom, newNom ) {
        return wt.replace( new RegExp( mwTitlePattern( oldNom ), 'gi' ), newNom );
    }

    function currentFpcNomParts() {
        var current = ( mw.config.get( 'wgPageName' ) || '' ).replace( /_/g, ' ' );
        var m = current.match( /^Commons:Featured picture candidates\/(File:.+?)(\/\d+)?$/ );
        if ( !m ) return null;
        return {
            oldNom: current,
            oldFile: normalizeFileTitle( m[ 1 ] ),
            suffix: m[ 2 ] || ''
        };
    }

    function fpcNomPartsFromTitle( nomPage ) {
        nomPage = String( nomPage || '' ).replace( /_/g, ' ' );
        var m = nomPage.match( /^Commons:Featured picture candidates\/(File:.+?)(\/\d+)?$/ );
        if ( !m ) return null;
        return {
            oldNom: nomPage,
            oldFile: normalizeFileTitle( m[ 1 ] ),
            suffix: m[ 2 ] || ''
        };
    }

    function headingNomPageForRename( head ) {
        var editLink = head && head.querySelector && head.querySelector( '.mw-editsection a[href*="title="]' );
        if ( editLink ) {
            try {
                var url = new URL( editLink.href, location.href );
                var title = ( url.searchParams.get( 'title' ) || '' ).replace( /_/g, ' ' );
                if ( /^Commons:Featured picture candidates\/File:/.test( title ) ) return title;
            } catch ( e ) {}
        }
        var fileLink = head && head.querySelector && head.querySelector( 'a[href*="/wiki/File:"]' );
        if ( fileLink ) {
            var raw = fileLink.getAttribute( 'href' ) || '';
            try { raw = decodeURIComponent( raw.replace( /^\/wiki\//, '' ) ).replace( /_/g, ' ' ); } catch ( e2 ) {}
            if ( /^File:/.test( raw ) ) return 'Commons:Featured picture candidates/' + raw;
        }
        return null;
    }

    function moveWikiPage( oldTitle, newTitle, reason, api ) {
        return apiWriteWithMaxlagRetry( function () {
            return api.postWithToken( 'csrf', {
                action: 'move',
                from: oldTitle,
                to: newTitle,
                reason: reason,
                movetalk: 1,
                maxlag: 5,
                assert: 'user',
                formatversion: 2
            } );
        } );
    }

    function editWikiPage( title, newText, summary, api ) {
        return editWikiPageTransform( title, function () { return newText; }, summary, api );
    }

    function editWikiPageTransform( title, transform, summary, api ) {
        return fetchPage( title, api ).then( function ( pageData ) {
            if ( pageData.missing ) throw new Error( 'Missing page: ' + title );
            var newText = transform( pageData.wt );
            if ( pageData.wt === newText ) return { skipped: true };
            return apiWriteWithMaxlagRetry( function () {
                return api.postWithToken( 'csrf', {
                    action: 'edit',
                    title: title,
                    text: newText,
                    summary: summary,
                    baserevid: pageData.baserevid,
                    basetimestamp: pageData.basetimestamp,
                    maxlag: 5,
                    nocreate: 1,
                    assert: 'user',
                    formatversion: 2
                } );
            }, title );
        } );
    }

    function apiWriteWithMaxlagRetry( makeRequest, label ) {
        var waited = 0;
        function run() {
            return Promise.resolve( makeRequest() ).catch( function ( err ) {
                var code = err && ( err.code || err.error && err.error.code ) || err;
                var lag = parseFloat( err && ( err.lag || err.error && err.error.lag ) || 0 );
                if ( code !== 'maxlag' ) throw err;
                if ( waited >= 300 ) throw err;
                var wait = Math.max( 5, Math.min( lag || 5, 60 ) );
                waited += wait;
                try { console.warn( '[commons-nominator] maxlag while writing ' + ( label || 'page' ) + '; retrying in ' + wait + 's' ); } catch ( e ) {}
                return new Promise( function ( resolve ) {
                    setTimeout( resolve, wait * 1000 );
                } ).then( run );
            } );
        }
        return run();
    }

    function addFpcRenameButton( heading, parts, api ) {
        if ( !heading || !parts || heading.querySelector( '.cn-fpc-rename-btn' ) ) return;
        var btn = document.createElement( 'button' );
        btn.className = 'cn-fpc-rename-btn';
        btn.type = 'button';
        btn.textContent = 'Rename';
        btn.title = 'Rename the file and keep this FPC nomination in sync';
        btn.addEventListener( 'click', function () {
            showFpcRenameDialog( parts, api );
        } );
        heading.appendChild( btn );
    }

    function setupFpcRenameButtons( api ) {
        var currentParts = currentFpcNomParts();
        if ( currentParts ) addFpcRenameButton( document.getElementById( 'firstHeading' ), currentParts, api );
        document.querySelectorAll( '.mw-heading' ).forEach( function ( head ) {
            var nomPage = headingNomPageForRename( head );
            addFpcRenameButton( head, fpcNomPartsFromTitle( nomPage ), api );
        } );
    }

    function showFpcRenameDialog( parts, api ) {
        var modal = buildModal( 'Rename FPC file' );
        modal.submitBtn.textContent = 'Rename';
        var oldCore = titleCore( parts.oldFile );
        modal.body.innerHTML =
            '<section class="cn-rename-form">' +
            '  <label>Current file<input class="cn-rename-old" type="text" readonly></label>' +
            '  <label>New file name<input class="cn-rename-new" type="text" autocomplete="off"></label>' +
            '  <label>Reason<input class="cn-rename-reason" type="text" autocomplete="off"></label>' +
            '  <div class="cn-rename-plan"></div>' +
            '</section>';
        var oldInput = modal.body.querySelector( '.cn-rename-old' );
        var newInput = modal.body.querySelector( '.cn-rename-new' );
        var reasonInput = modal.body.querySelector( '.cn-rename-reason' );
        var planEl = modal.body.querySelector( '.cn-rename-plan' );
        oldInput.value = parts.oldFile;
        newInput.value = oldCore;
        reasonInput.value = 'more descriptive file name';
        newInput.select();

        function renderPlan() {
            var newFile = normalizeFileTitle( newInput.value );
            var valid = newFile && newFile !== parts.oldFile;
            modal.submitBtn.disabled = !valid;
            if ( !valid ) {
                planEl.textContent = 'Enter a different file name.';
                return;
            }
            var newNom = 'Commons:Featured picture candidates/' + newFile + parts.suffix;
            planEl.innerHTML =
                '<b>Will update:</b>' +
                '<ul>' +
                '<li>' + escapeHtml( parts.oldFile ) + ' -> ' + escapeHtml( newFile ) + '</li>' +
                '<li>' + escapeHtml( parts.oldNom ) + ' -> ' + escapeHtml( newNom ) + '</li>' +
                '<li>Nomination body and FPC candidate list transclusion</li>' +
                '</ul>';
        }
        newInput.addEventListener( 'input', renderPlan );
        renderPlan();

        modal.submitBtn.addEventListener( 'click', function () {
            var newFile = normalizeFileTitle( newInput.value );
            var newNom = 'Commons:Featured picture candidates/' + newFile + parts.suffix;
            var reason = reasonInput.value.trim() || 'more descriptive file name';
            var moveSummary = reason + '; keep FPC nomination in sync';
            var editSummary = 'Update FPC nomination after file rename: [[' + parts.oldFile + ']] -> [[' + newFile + ']]';
            modal.submitBtn.disabled = true;
            modal.cancelBtn.disabled = true;
            modal.status.textContent = 'Reading pages...';
            Promise.all( [
                fetchPage( parts.oldNom, api ),
                fetchPage( 'Commons:Featured picture candidates/candidate list', api ),
                fetchPage( newFile, api ),
                fetchPage( newNom, api )
            ] ).then( function ( reads ) {
                if ( reads[ 0 ].missing ) throw new Error( 'The nomination page is missing.' );
                if ( reads[ 1 ].missing ) throw new Error( 'The FPC candidate list is missing.' );
                if ( !reads[ 2 ].missing ) throw new Error( 'The target file already exists: ' + newFile );
                if ( !reads[ 3 ].missing ) throw new Error( 'The target nomination page already exists: ' + newNom );
                modal.status.textContent = 'Moving file...';
                return moveWikiPage( parts.oldFile, newFile, moveSummary, api ).then( function () {
                    modal.status.textContent = 'Moving nomination...';
                    return moveWikiPage( parts.oldNom, newNom, moveSummary, api );
                } ).then( function () {
                    modal.status.textContent = 'Updating nomination body...';
                    return editWikiPageTransform( newNom, function ( wt ) {
                        return replaceFpcFileRefs( wt, parts.oldFile, newFile );
                    }, editSummary, api );
                } ).then( function () {
                    modal.status.textContent = 'Updating candidate list...';
                    return editWikiPageTransform( 'Commons:Featured picture candidates/candidate list', function ( wt ) {
                        return replaceFpcNomPageRefs( wt, parts.oldNom, newNom );
                    }, editSummary, api );
                } ).then( function () {
                    modal.status.textContent = 'Done. Opening renamed nomination...';
                    setTimeout( function () {
                        window.location.href = '/wiki/' + encodeURIComponent( newNom.replace( / /g, '_' ) );
                    }, 500 );
                } );
            } ).catch( function ( err ) {
                modal.submitBtn.disabled = false;
                modal.cancelBtn.disabled = false;
                modal.status.innerHTML = '<span style="color:#b91c1c">' + escapeHtml( err && err.message || err ) + '</span>';
            } );
        } );
    }

    // File page: for a FP not yet featured on en.wp, offer article discovery.
    function setupSuggestArticlesLink( api ) {
        var pageName = mw.config.get( 'wgPageName' ) || '';
        if ( !/^File:/.test( pageName ) ) return;
        var link = addFileActionLink( 'pt-enfp-suggest', '🔎 Find en.wp articles',
            'List English Wikipedia articles where this featured picture could be placed' );
        if ( !link ) return;
        var li = link.closest( 'li' ) || link;
        li.style.display = 'none'; // only a FP that is not already an en.wp FP qualifies
        Promise.all( [ checkFileAssessments( pageName, api ), fetchPage( pageName, api ) ] ).then( function ( r ) {
            var a = r[ 0 ], wt = ( r[ 1 ] && r[ 1 ].wt ) || '';
            if ( a.isFP && !isAlreadyEnFp( wt ) ) li.style.display = '';
        } ).catch( function () {} );
        link.addEventListener( 'click', function ( e ) { e.preventDefault(); showSuggestArticlesDialog( pageName, api ); } );
    }

    // ─── Shared helpers (copied verbatim from fpc-archiver.js) ───────────────
    function escapeAttr( s ) {
        return String( s || '' ).replace( /"/g, '&quot;' ).replace( /</g, '&lt;' ).replace( />/g, '&gt;' );
    }

    function escapeHtml( s ) {
        return String( s || '' ).replace( /&/g, '&amp;' ).replace( /</g, '&lt;' ).replace( />/g, '&gt;' )
            .replace( /"/g, '&quot;' ).replace( /'/g, '&#39;' );
    }

    function canonUser( s ) {
        s = ( s || '' ).replace( /_/g, ' ' ).trim();
        if ( !s ) return '';
        return s.charAt( 0 ).toUpperCase() + s.slice( 1 );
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
            target = target.replace( /[#/].*$/, '' ).trim();
            if ( target ) lastUser = canonUser( target );
        }
        return lastUser || '';
    }

    // ─── Shared infrastructure (QIC/VIC + light readiness) ──────────────────

    // Lightweight, self-contained readiness checks for the FP nominate dialog.
    // The full image-quality engine (camera DB, diffraction, sharpness, crop
    // heuristics) lives in fpc-archiver.js and is deliberately NOT duplicated
    // here: those heuristics need ground truth and have caused false-positive
    // friction with nominators. We surface only objective, hard-rule signals
    // from imageinfo. The MediaInfo-caption and depicts checks are appended by
    // the caller (fetchPreSubmitReadiness).
    function runLightChecks( ii ) {
        var checks = [];
        var w = ii.width || 0, h = ii.height || 0;
        var mp = ( w * h ) / 1e6;
        if ( w && h && mp < 2 ) {
            checks.push( {
                name: 'Below FP resolution minimum',
                pass: false,
                note: 'Image is ' + mp.toFixed( 1 ) + ' MP (' + w + '×' + h + ' px). ' +
                    'Featured pictures normally need at least 2 MP unless there is a special ' +
                    'reason (e.g. a rare historical image, or an SVG).'
            } );
        }
        return checks;
    }

    // Insert a file-page action link, in BOTH #filetoc and the cactions portlet
    // (so it shows regardless of skin/gadget conflicts). Returns the primary
    // clickable <a>, or null if there is nowhere to place it.
    // #filetoc is a plain <ul> in this skin: MediaWiki no longer lays its items
    // out inline, so every gadget that appends to it adds another bullet on
    // another line. Four one-word actions became a four-line list above the
    // photograph. They are a row of actions, so they are laid out as one,
    // and the row covers whatever other gadgets put there too, which is the
    // point: they belong together.
    var filetocStyled = false;

    function styleFileToc() {
        if ( filetocStyled || !document.getElementById( 'filetoc' ) ) {
            return;
        }
        filetocStyled = true;
        mw.util.addCSS(
            '#filetoc{display:flex;flex-wrap:wrap;align-items:center;' +
                'gap:.25em 1.5em;list-style:none;margin-left:0;padding-left:0}' +
            '#filetoc>li{display:inline-block;list-style:none;margin:0}' +
            '#filetoc>li::marker{content:none}'
        );
    }

    function addFileActionLink( id, label, title ) {
        var primary = null;
        var fileToc = document.getElementById( 'filetoc' );
        if ( fileToc ) {
            styleFileToc();
            var li = document.createElement( 'li' );
            li.id = id;
            var a = document.createElement( 'a' );
            a.href = '#';
            a.textContent = label;
            a.title = title;
            li.appendChild( a );
            fileToc.appendChild( li );
            primary = a;
        }
        var portlet = mw.util.addPortletLink( 'p-cactions', '#', label, id + '-portlet', title )
            || mw.util.addPortletLink( 'p-views', '#', label, id + '-portlet', title );
        if ( portlet ) {
            if ( !primary ) {
                primary = portlet;
            } else {
                portlet.addEventListener( 'click', function ( e ) { e.preventDefault(); primary.click(); } );
            }
        }
        return primary;
    }

    // Build a centred modal reusing the FP nominate dialog's chrome. Returns
    // { overlay, dialog, close, body, footer }. Esc / × / Cancel dismiss it.
    function buildModal( titleHtml ) {
        var overlay = document.createElement( 'div' );
        overlay.className = 'fpc-archiver-nominate-overlay';
        var dialog = document.createElement( 'div' );
        dialog.className = 'fpc-archiver-nominate-dialog cn-compact-dialog';
        dialog.innerHTML =
            '<div class="fpc-nominate-header">' +
            '  <div class="fpc-nominate-title">' + titleHtml + '</div>' +
            '  <button type="button" class="fpc-nominate-close" title="Close (Esc)">×</button>' +
            '</div>' +
            '<div class="fpc-nominate-body cn-compact-body"></div>' +
            '<div class="fpc-nominate-footer">' +
            '  <div class="fpc-nominate-status"></div>' +
            '  <div class="fpc-nominate-actions">' +
            '    <button class="fpc-nominate-cancel">Cancel</button>' +
            '    <button class="fpc-nominate-submit"><b>Submit nomination</b></button>' +
            '  </div>' +
            '</div>';
        overlay.appendChild( dialog );
        document.body.appendChild( overlay );
        function close() {
            document.removeEventListener( 'keydown', escHandler );
            overlay.remove();
        }
        var escHandler = function ( e ) { if ( e.key === 'Escape' ) close(); };
        document.addEventListener( 'keydown', escHandler );
        dialog.querySelector( '.fpc-nominate-close' ).addEventListener( 'click', close );
        dialog.querySelector( '.fpc-nominate-cancel' ).addEventListener( 'click', close );
        return {
            overlay: overlay,
            dialog: dialog,
            close: close,
            body: dialog.querySelector( '.cn-compact-body' ),
            status: dialog.querySelector( '.fpc-nominate-status' ),
            submitBtn: dialog.querySelector( '.fpc-nominate-submit' ),
            cancelBtn: dialog.querySelector( '.fpc-nominate-cancel' )
        };
    }

    // Generic single-revision page read. Returns { wt, baserevid, basetimestamp,
    // missing }. REJECTS on a genuine read failure so callers do NOT silently
    // treat a transient API error as "page empty / not nominated".
    function fetchPage( title, api ) {
        return api.get( {
            action: 'query', titles: title,
            prop: 'revisions', rvprop: 'content|timestamp|ids', rvslots: 'main',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            if ( p.missing ) return { wt: '', baserevid: 0, basetimestamp: null, missing: true };
            var rev = p.revisions && p.revisions[ 0 ];
            if ( !rev || !rev.slots || !rev.slots.main ) {
                throw new Error( 'Could not read [[' + title + ']].' );
            }
            return {
                wt: rev.slots.main.content || '',
                baserevid: rev.revid,
                basetimestamp: rev.timestamp,
                missing: false
            };
        } );
    }

    // Extract positional parameter 1 of the first {{/Xxx|…|…}} template on a
    // line, honouring {{…}} and [[…]] nesting (so a [[User:X|X]] pipe inside the
    // parameter is NOT mistaken for the parameter separator). Used to read the
    // NOMINATOR signature (param 1) without counting reviewer sigs (param 2).
    function firstTemplateParam1( s ) {
        var start = s.indexOf( '{{/' );
        if ( start < 0 ) return '';
        var brace = 0, bracket = 0, i = start, firstPipe = -1;
        for ( ; i < s.length; i++ ) {
            var two = s.substr( i, 2 );
            if ( two === '{{' ) { brace++; i++; continue; }
            if ( two === '}}' ) { brace--; i++; if ( brace === 0 ) break; continue; }
            if ( two === '[[' ) { bracket++; i++; continue; }
            if ( two === ']]' ) { if ( bracket > 0 ) bracket--; i++; continue; }
            if ( brace === 1 && bracket === 0 && s.charAt( i ) === '|' ) {
                if ( firstPipe < 0 ) { firstPipe = i; }
                else { return s.slice( firstPipe + 1, i ); }
            }
        }
        return firstPipe >= 0 ? s.slice( firstPipe + 1, i ) : '';
    }

    // True if the given wikitext fragment links to [[User:<canon>]] (any
    // talk/user variant). Used to attribute a nomination to its signer.
    function fragmentHasUser( frag, canon ) {
        var re = /\[\[\s*:?\s*User(?:[ _]talk)?\s*:\s*([^\]|]+?)\s*(?:\|[^\]]*)?\]\]/gi;
        var m;
        while ( ( m = re.exec( frag ) ) !== null ) {
            if ( canonUser( m[ 1 ].replace( /[#/].*$/, '' ).trim() ) === canon ) return true;
        }
        return false;
    }

    // Make a user free-text field safe to interpolate into a wiki template
    // parameter. Returns { ok, value, error }. It does NOT blindly entity-encode
    // braces (VIC scopes legitimately contain [[links]] and {{c|…}} templates);
    // instead it REQUIRES the field to be brace/bracket balanced, so it can
    // never close the surrounding template early or leak the rest of the page,
    // and converts only TOP-LEVEL pipes to {{!}} (pipes inside [[…]] / {{…}}
    // are left intact). Unbalanced input is rejected so the caller can ask the
    // user to fix it rather than silently writing corrupt wikitext to a shared
    // page (which would also break the param-1 nominator-sig parsing the QIC
    // daily-cap relies on).
    function sanitizeWikiField( s ) {
        var v = ( s || '' ).replace( /[\r\n]+/g, ' ' ).replace( /\s+/g, ' ' ).trim();
        var brace = 0, bracket = 0, out = '';
        for ( var i = 0; i < v.length; i++ ) {
            var two = v.substr( i, 2 );
            if ( two === '{{' ) { brace++; out += two; i++; continue; }
            if ( two === '}}' ) { brace--; if ( brace < 0 ) return { ok: false, error: 'an unbalanced "}}"' }; out += two; i++; continue; }
            if ( two === '[[' ) { bracket++; out += two; i++; continue; }
            if ( two === ']]' ) { bracket--; if ( bracket < 0 ) return { ok: false, error: 'an unbalanced "]]"' }; out += two; i++; continue; }
            if ( v.charAt( i ) === '|' && brace === 0 && bracket === 0 ) { out += '{{!}}'; continue; }
            out += v.charAt( i );
        }
        if ( brace !== 0 ) return { ok: false, error: 'an unbalanced "{{"' };
        if ( bracket !== 0 ) return { ok: false, error: 'an unbalanced "[["' };
        return { ok: true, value: out };
    }

    // ─── Featured Picture nomination (moved verbatim from fpc-archiver.js) ───
    // ─── 2-active-nomination limit enforcement on subpage creation ───────────
    // Per FPC rule 11: a nominator may not have more than 2 open nominations
    // at once. When the user starts creating a new FPC subpage and already has
    // two that are still being voted on, saving is disabled and the banner
    // says which they are. There is no way past it: asked on 2026-12-09 that a
    // third nomination be refused, not warned about.
    function checkActiveNomLimitOnEdit( api ) {
        var pageName = ( mw.config.get( 'wgPageName' ) || '' ).replace( /_/g, ' ' );
        var action = mw.config.get( 'wgAction' );
        var articleId = mw.config.get( 'wgArticleId' );
        var user = mw.config.get( 'wgUserName' );
        if ( !user ) return;
        if ( action !== 'edit' && action !== 'submit' ) return;
        // Only on FPC nomination subpages (File:, Set/, removal/)
        if ( !/^Commons:Featured picture candidates\/(File:|Set\/|removal\/)/.test( pageName ) ) return;
        // Only when creating a NEW page (articleId 0 = page doesn't exist yet)
        if ( articleId !== 0 ) return;
        fetchActiveNomsByUser( user, api ).then( function ( noms ) {
            var counting = nomsCountingAgainstCap( noms, pageName );
            if ( counting.length < FPC_ACTIVE_CAP ) return;
            lockNominationSave( activeNomLimitHtml( counting, pageName ),
                'Save blocked. ' + activeNomLimitText( counting, pageName ) );
        } ).catch( function ( err ) {
            // A read failure is not "0 active nominations": read that way, it
            // is how a third one gets saved. Saving waits until the count can
            // be read, which a reload tries again.
            try { console.warn( '[commons-nominator] rule-11 precheck read failed:', err ); } catch ( e ) {}
            lockNominationSave(
                '<div class="fpc-archiver-2nom-head">⚠ Your active FPC nominations could not be counted</div>' +
                '<div>The candidate list could not be read, so it is not known whether this would be one ' +
                'nomination too many (' + activeNomRule( isDelistNomination( pageName ) ) + '). ' +
                'Saving is disabled; reload the page to check again.</div>',
                'Save blocked: your active FPC nominations could not be counted. Reload the page to check again.' );
        } );
    }

    function isDelistNomination( nomPage ) {
        return /^Commons:Featured picture candidates\/removal\//i.test( String( nomPage || '' ).replace( /_/g, ' ' ) );
    }

    // The limit as the rules page numbers it. Each of its sections numbers
    // its own list, so the delisting limit is the fifth featuring and
    // delisting rule, not a sixteenth rule.
    function activeNomRule( delist ) {
        return delist ? 'featuring and delisting rule 5' : 'rule 11';
    }

    /**
     * The user's nominations that count against the limit for a new one.
     *
     * Pure, so the rule can be tested. fetchActiveNomsByUser has already left
     * out the closed, withdrawn and denied ones; what is left counts while it
     * is being voted on, to the end of its nine days. Regular nominations
     * count against a regular one and delistings against a delisting, as
     * the rules keep them apart.
     *
     * Until 2026-12-09 a nomination stopped counting two days before its vote
     * ended, which let a third one be filed while both others were still open.
     *
     * @param {Array} noms [ { title, daysOld } ]
     * @param {string} newNomPage The nomination page about to be created
     * @return {Array} The ones that count, the one closest to its end first
     */
    function nomsCountingAgainstCap( noms, newNomPage ) {
        var delist = isDelistNomination( newNomPage );
        return ( noms || [] ).filter( function ( n ) {
            return n.daysOld < FPC_VOTING_DAYS && isDelistNomination( n.title ) === delist;
        } ).sort( function ( a, b ) {
            return b.daysOld - a.daysOld;
        } );
    }

    /**
     * Why a new nomination is refused, in one paragraph for a dialog or an error.
     *
     * @param {Array} counting From nomsCountingAgainstCap
     * @param {string} newNomPage
     * @return {string}
     */
    function activeNomLimitText( counting, newNomPage ) {
        var delist = isDelistNomination( newNomPage );
        return 'You already have ' + counting.length + ' ' +
            ( delist ? 'delisting nominations' : 'FPC nominations' ) + ' still being voted on: ' +
            counting.map( function ( n ) {
                return n.title.replace( /^Commons:Featured picture candidates\//, '' ) + ' (' +
                    Math.max( 0, FPC_VOTING_DAYS - n.daysOld ).toFixed( 1 ) + ' days of voting left)';
            } ).join( ', ' ) + '. FPC ' + activeNomRule( delist ) + ' allows ' + FPC_ACTIVE_CAP +
            ' at a time, so a new one can be nominated once one of them closes.';
    }

    function fetchActiveNomsByUser( username, api ) {
        return api.get( {
            action: 'query', titles: 'Commons:Featured picture candidates/candidate list',
            prop: 'revisions', rvprop: 'content', rvslots: 'main',
            formatversion: 2
        } ).then( function ( res ) {
            var page = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            if ( !page.revisions ) return [];
            var wt = page.revisions[ 0 ].slots.main.content || '';
            var transclusions = wt.match( /\{\{(Commons:Featured picture candidates\/[^|}\n]+)\}\}/g ) || [];
            var titles = transclusions.map( function ( m ) {
                return m.slice( 2, -2 ).trim();
            } );
            if ( !titles.length ) return [];
            // Batch-fetch subpages
            var batches = [];
            for ( var i = 0; i < titles.length; i += 40 ) batches.push( titles.slice( i, i + 40 ) );
            return Promise.all( batches.map( function ( b ) {
                return api.get( {
                    action: 'query', titles: b.join( '|' ),
                    prop: 'revisions', rvprop: 'content', rvslots: 'main',
                    formatversion: 2
                } );
            } ) ).then( function ( results ) {
                var matched = [];
                results.forEach( function ( res ) {
                    ( res.query && res.query.pages || [] ).forEach( function ( p ) {
                        if ( p.missing || !p.revisions ) return;
                        var wt = p.revisions[ 0 ].slots.main.content || '';
                        var nominator = detectUploader( wt );
                        if ( !nominator ) return;
                        // Rule 11 counts subpages OWNED by the user (the user who
                        // created them = the nominator), not files they uploaded
                        // or created. The nominator is the user whose signature
                        // sits closest to the first UTC timestamp in the wikitext.
                        if ( canonUser( nominator ) !== canonUser( username ) ) return;
                        // Skip nominations that are effectively done but still
                        // transcluded in candidate_list because FPCBot hasn't
                        // archived them yet (the bot polls every ~30 min, so
                        // there is always a window where closed noms sit here).
                        // Any of the following means the slot is no longer
                        // "spent" against the nominator's rule-11 budget:
                        //   - {{FPC-results-reviewed}}    closer wrote a verdict
                        //   - {{FPC-results-unreviewed}}  FPCBot counted the votes:
                        //                                 the vote is over
                        //     (and FPC-delist-results-… for a delisting)
                        //   - {{Withdraw}}                nominator pulled out
                        //   - {{FPX|...}}                 5th-day-rule fast-fail
                        //   - {{FPD|...}}                 disqualified (rule 11 etc.)
                        if ( /\{\{\s*FPC-(?:delist-)?results-(?:un)?reviewed\b/i.test( wt ) ) return;
                        if ( /\{\{\s*Withdraw\s*[}|]/i.test( wt ) ) return;
                        if ( /\{\{\s*FPX\s*[}|]/i.test( wt ) ) return;
                        if ( /\{\{\s*FPD\s*[}|]/i.test( wt ) ) return;
                        // Detect nomination date, the first UTC timestamp in wikitext.
                        var ts = firstUtcTimestamp( wt );
                        if ( !ts ) return;
                        var daysOld = ( Date.now() - ts.getTime() ) / 86400000;
                        matched.push( { title: p.title, daysOld: daysOld } );
                    } );
                } );
                return matched;
            } );
        } );
        // NOTE: deliberately NOT catching here. A transient read failure must
        // REJECT so the click-time precheck (Promise.all + catch) surfaces a
        // "retry" message instead of silently treating the error as "0 active
        // nominations" and letting the user nominate past the rule-11 cap.
    }

    function firstUtcTimestamp( wt ) {
        var months = { January: 0, February: 1, March: 2, April: 3, May: 4, June: 5,
            July: 6, August: 7, September: 8, October: 9, November: 10, December: 11 };
        var m = wt.match( /(\d{1,2}):(\d{2}),\s+(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\s*\(UTC\)/ );
        if ( !m ) return null;
        return new Date( Date.UTC( parseInt( m[ 5 ], 10 ), months[ m[ 4 ] ], parseInt( m[ 3 ], 10 ),
            parseInt( m[ 1 ], 10 ), parseInt( m[ 2 ], 10 ) ) );
    }

    /** The banner's words when a new nomination would be one too many. */
    function activeNomLimitHtml( counting, newNomPage ) {
        var delist = isDelistNomination( newNomPage );
        var listHtml = counting.map( function ( n ) {
            var rem = Math.max( 0, FPC_VOTING_DAYS - n.daysOld ).toFixed( 1 );
            var name = n.title.replace( /^Commons:Featured picture candidates\//, '' );
            return '<li><a href="/wiki/' + encodeURIComponent( n.title ) + '" target="_blank">' +
                escapeAttr( name ) + '</a>, <b>' + rem + ' days</b> of voting left</li>';
        } ).join( '' );
        return '<div class="fpc-archiver-2nom-head">⚠ FPC two-active-' +
                ( delist ? 'delisting' : 'nomination' ) + ' limit (' + activeNomRule( delist ) + ')</div>' +
            '<div>You already have <b>' + counting.length + '</b> active ' +
                ( delist ? 'delisting nominations' : 'nominations' ) + ', still being voted on:</div>' +
            '<ul>' + listHtml + '</ul>' +
            '<div>Per <a href="https://commons.wikimedia.org/wiki/Commons:Featured_picture_candidates/rules#' +
                ( delist ? 'Featuring_and_delisting_rules' : 'General_rules' ) + '" target="_blank">' +
                activeNomRule( delist ) + '</a>, a new one can be published once one of them closes. ' +
            'Saving is disabled.</div>';
    }

    /**
     * Disable saving on the edit form, with a banner on top saying why.
     *
     * Nothing turns it back on. It used to offer "I understand, let me save
     * anyway", which made the limit a warning; on 2026-12-09 the user asked
     * that a third nomination not be allowed at all.
     *
     * @param {string} bannerHtml
     * @param {string} notice What a blocked save says
     */
    function lockNominationSave( bannerHtml, notice ) {
        var banner = document.createElement( 'div' );
        banner.className = 'fpc-archiver-2nom-banner';
        banner.innerHTML = bannerHtml;

        // Insert at the top of the editor area
        var host = document.getElementById( 'mw-content-text' ) || document.body;
        host.insertBefore( banner, host.firstChild );

        // Disable save buttons (both old-skin and 2010+ wikieditor variants)
        [ '#wpSave', 'button[name="wpSave"]', '#wpSaveWidget button', '.ve-ui-toolbar-saveButton button' ]
            .forEach( function ( sel ) {
                document.querySelectorAll( sel ).forEach( function ( b ) {
                    b.disabled = true;
                    b.dataset.fpcLockedReason = 'commons-nominator: 2-active-nomination limit';
                    b.title = 'Disabled by commons-nominator. See the banner above.';
                } );
            } );

        // Intercept form submit at the capture phase as a hard block
        var form = document.getElementById( 'editform' );
        if ( form ) {
            form.addEventListener( 'submit', function ( e ) {
                e.preventDefault();
                e.stopImmediatePropagation();
                window.scrollTo( { top: 0, behavior: 'smooth' } );
                mw.notify( notice, { type: 'error', autoHide: false } );
            }, true );
        }
    }

    // ─── Nominate-for-FP button on File: pages ──────────────────────────────
    // Adds a "Nominate for FP" portlet link on File: pages. Click → checks the
    // user's active-nominations count (rule 11) and either blocks with a
    // message or opens a small dialog to compose the nomination, then creates
    // the subpage + appends the transclusion to the candidate list.
    function setupNominateButton( api ) {
        var _ns = mw.config.get( 'wgNamespaceNumber' );
        var _page = mw.config.get( 'wgPageName' ) || '';
        var _user = mw.config.get( 'wgUserName' );
        try { console.log( '[fpc-archiver] setupNominateButton invoked', { ns: _ns, page: _page, user: _user, hasFiletoc: !!document.getElementById( 'filetoc' ) } ); } catch (e) {}
        if ( _ns !== 6 ) return; // File: namespace only
        var pageName = _page;
        if ( !/^File:/.test( pageName ) ) return;
        var user = _user;
        if ( !user ) return;
        // Skip if file is already a featured picture (has FPpromoted template),
        // quick heuristic via category check would require an extra request,
        // so we just allow nomination and let the wiki rules check duplicates.
        // Insert the nominate link in MULTIPLE places so the user always sees
        // it regardless of skin / gadget conflicts:
        //   1. As an <li> inside #filetoc (the "File · File history · File
        //      usage on Commons · Metadata" bar) so it sits next to the QI
        //      nominator gadget link, that's where users actually look on a
        //      file page.
        //   2. As a portlet link in p-cactions (Vector 2022 "More" dropdown,
        //      tab on legacy Vector) so it shows up in the skin chrome too.
        // Whichever one renders first becomes the canonical `link` (the
        // promise chain below updates its label/colour from QI/VI/FP state).
        var link;
        var TITLE_TEXT = '🌟 Nominate for FP';
        var TITLE_DESC = 'Nominate this file for Featured Picture Candidates (rule-11 checked)';
        var fileToc = document.getElementById( 'filetoc' );
        if ( fileToc ) {
            var li = document.createElement( 'li' );
            li.id = 'pt-fpc-nominate';
            var aLink = document.createElement( 'a' );
            aLink.href = '#';
            aLink.textContent = TITLE_TEXT;
            aLink.title = TITLE_DESC;
            li.appendChild( aLink );
            // Append at the END so the QI nominator (which prepends) stays
            // visually first, both coexist without fighting for first slot.
            fileToc.appendChild( li );
            link = aLink;
            try { console.log( '[fpc-archiver] Nominate link added to #filetoc' ); } catch (e) {}
        }
        // Always also add a portlet link (different id) as a backup target,
        // useful when the user's custom CSS hides #filetoc or when something
        // else clears it after our insertion.
        var portletLink = mw.util.addPortletLink(
            'p-cactions', '#', TITLE_TEXT,
            'pt-fpc-nominate-portlet', TITLE_DESC
        ) || mw.util.addPortletLink(
            'p-views', '#', TITLE_TEXT,
            'pt-fpc-nominate-portlet', TITLE_DESC
        );
        if ( portletLink ) {
            try { console.log( '[fpc-archiver] Nominate link added to portlet' ); } catch (e) {}
            if ( !link ) link = portletLink;
            // Mirror clicks from the portlet to the primary handler.
            if ( link !== portletLink ) {
                portletLink.addEventListener( 'click', function ( e ) {
                    e.preventDefault();
                    link.click();
                } );
            }
        }
        if ( !link ) {
            try { console.warn( '[fpc-archiver] Could not insert Nominate link, no #filetoc and no portlet target' ); } catch (e) {}
            return;
        }

        // Both the QI/VI assessment check AND the "is this file currently
        // being nominated?" check fire in parallel. The link is held disabled
        // (pointer-events:none + faded) until BOTH resolve so a fast click
        // never opens a Nominate dialog for a file that already has an
        // active nomination, the dialog would just alert "Cannot nominate"
        // anyway, so the gate avoids the confusing intermediate state.
        link.style.pointerEvents = 'none';
        link.style.opacity = '0.6';
        if ( portletLink ) { portletLink.style.pointerEvents = 'none'; portletLink.style.opacity = '0.6'; }
        var assessmentsPromise = checkFileAssessments( pageName, api );
        var nomCheckPromise = checkFileAlreadyNominated( pageName, api );
        Promise.all( [ assessmentsPromise, nomCheckPromise ] ).then( function ( results ) {
            var a = results[ 0 ];
            var existingNom = results[ 1 ];
            // Re-enable interaction. Specific cases below may strip the click
            // handler entirely (via clone+replace), which is fine.
            link.style.pointerEvents = '';
            link.style.opacity = '';
            if ( portletLink ) { portletLink.style.pointerEvents = ''; portletLink.style.opacity = ''; }
            // Priority 1: file already has an open FPC nomination → morph the
            // link into a "📋 Open FPC nomination" pointer at the existing
            // subpage. Clone+replace strips the click handler so the dialog
            // never opens; the link follows the href on normal click.
            if ( existingNom ) {
                var nomUrl = '/wiki/' + encodeURI( existingNom.replace( / /g, '_' ) );
                function morphToOpenLink( a2 ) {
                    if ( !a2 ) return;
                    a2.textContent = '📋 Open FPC nomination';
                    a2.title = 'This file already has an open FPC nomination: ' + existingNom;
                    a2.href = nomUrl;
                    var clone = a2.cloneNode( true );
                    if ( a2.parentNode ) a2.parentNode.replaceChild( clone, a2 );
                }
                morphToOpenLink( link );
                morphToOpenLink( portletLink );
                return;
            }
            // Priority 2: assessment styling (QI / VI / FP).
            var li = link.closest( 'li' ) || link;
            if ( a.isFP ) {
                li.classList.add( 'fpc-nominate-already-fp', 'cn-disabled' );
                link.setAttribute( 'aria-disabled', 'true' );
                link.title = 'Inactive, already a Featured Picture; it can\'t be nominated again.';
            } else if ( a.isQI && a.isVI ) {
                li.classList.add( 'fpc-nominate-qi-vi' );
                link.textContent = '🌟 Nominate for FP (QI + VI ✓)';
                link.title = 'Already both Quality Image and Valued Image. Strong FP candidate.';
            } else if ( a.isQI ) {
                li.classList.add( 'fpc-nominate-qi' );
                link.textContent = '🌟 Nominate for FP (QI ✓)';
                link.title = 'Already a Quality Image. Strong FP candidate.';
            } else if ( a.isVI ) {
                li.classList.add( 'fpc-nominate-vi' );
                link.textContent = '🌟 Nominate for FP (VI ✓)';
                link.title = 'Already a Valued Image';
            }
        } );

        link.addEventListener( 'click', function ( e ) {
            e.preventDefault();
            // Inactive when already a Featured Picture, bail before any
            // "Checking…"/network so the link does nothing (the tooltip explains).
            if ( ( link.closest( 'li' ) || link ).classList.contains( 'cn-disabled' ) ) return;
            link.style.opacity = '0.5';
            var oldText = link.textContent;
            link.textContent = 'Checking…';
            // Three preconditions, all checked in parallel:
            //   (1) File is not already a Featured Picture
            //   (2) File is not currently nominated (subpage transcluded in
            //       candidate list)
            //   (3) User has fewer than 2 nominations still being voted on (rule 11)
            Promise.all( [
                assessmentsPromise,
                checkFileAlreadyNominated( pageName, api ),
                fetchActiveNomsByUser( user, api )
            ] ).then( function ( results ) {
                link.style.opacity = '';
                link.textContent = oldText;
                var assess = results[ 0 ];
                var existingNom = results[ 1 ];
                var activeNoms = results[ 2 ];
                if ( assess.isFP ) {
                    alert( 'Cannot nominate. This image is already a Featured Picture.\n\n' +
                        'Found in category: "' + assess.fpCategory + '".' );
                    return;
                }
                if ( existingNom ) {
                    var goto = confirm( 'Cannot nominate. This image already has an open FPC nomination:\n\n' +
                        existingNom + '\n\nOpen the existing nomination?' );
                    if ( goto ) {
                        window.location.href = '/wiki/' + encodeURIComponent( existingNom );
                    }
                    return;
                }
                var newNomPage = 'Commons:Featured picture candidates/' + pageName;
                var counting = nomsCountingAgainstCap( activeNoms, newNomPage );
                if ( counting.length >= FPC_ACTIVE_CAP ) {
                    alert( 'Cannot nominate. ' + activeNomLimitText( counting, newNomPage ) );
                    return;
                }
                showNominationDialog( pageName, user, api );
            } ).catch( function ( err ) {
                link.style.opacity = '';
                link.textContent = oldText;
                console.warn( '[fpc-archiver] nominate-precheck failed:', err );
                alert( 'Failed to check nomination preconditions. Please retry in a moment.' );
            } );
        } );
    }

    // Detect Featured Picture / Quality Image / Valued Image assessments,
    // primarily via the templates that the assessment processes add to the
    // file's description page, with category membership as fallback. All three
    // are independent tracks on Commons; a file can hold any combination.
    /**
     * What a file page SAYS about its own assessments.
     *
     * Pure, and apart from the request, because this is the part that was
     * wrong. The featured test had two forms from the start, the template and
     * {{Assessments|featured=1}}; the quality test had only the template, so a
     * page carrying {{Assessments|quality=1}} and nothing else read as not a
     * Quality Image and only the category fallback saved it. That page shape
     * is the ordinary one: it is what {{Assessments}} writes.
     *
     * @param {string} wt file page wikitext
     * @return {Object} { isFP, isQI, isVI }
     */
    function assessmentsInWikitext( wt ) {
        var text = String( wt || '' );
        //   FP: {{Featured picture}}, {{FP}}, {{Assessments|...featured=1...}}
        //   QI: {{QualityImage}}, {{Quality image}}, {{Assessments|...quality=1...}}
        //   VI: {{Valued image}}, {{VI}}, {{Assessments|...valued=1...}}, which
        //   is where commons-promotion-filer puts it when there is a QI or FP too
        var fpTplRe = /\{\{\s*(?:Featured[ _]?picture|FP|Featured[ _]image|Featured[ _]media)\s*[}|]/i;
        var fpAssessRe = /\{\{\s*Assessments\b[^}]*\b(?:com[-_ ]?featured|featured)\s*=\s*(?:1|yes|true)\b/i;
        var qiTplRe = /\{\{\s*(?:QualityImage|Quality[ _]image)\b/i;
        var qiAssessRe = /\{\{\s*Assessments\b[^}]*\b(?:com[-_ ]?quality|quality)\s*=\s*(?:1|yes|true)\b/i;
        var viTplRe = /\{\{\s*(?:[Vv]alued[ _]image|VI)\s*[|}]/;
        var viAssessRe = /\{\{\s*Assessments\b[^}]*\bvalued\s*=\s*(?:1|yes|true)\b/i;
        return {
            isFP: fpTplRe.test( text ) || fpAssessRe.test( text ),
            isQI: qiTplRe.test( text ) || qiAssessRe.test( text ),
            isVI: viTplRe.test( text ) || viAssessRe.test( text )
        };
    }

    function checkFileAssessments( filePageName, api ) {
        return api.get( {
            action: 'query', titles: filePageName,
            prop: 'revisions|categories',
            rvprop: 'content', rvslots: 'main',
            cllimit: 'max',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            var cats = ( p.categories || [] ).map( function ( c ) { return c.title; } );

            var said = assessmentsInWikitext( wt );

            // Category-level detection (fallback, covers cases where the
            // bot updated the category but the descriptive template was
            // already removed or not yet added)
            var fpCatRe = /^Category:Featured (?:pictures? on Wikimedia Commons|pictures? by User:|pictures? of |picture(?: of the (?:day|year))?)/i;
            var qiCatRe = /^Category:Quality images?\b/i;
            var viCatRe = /^Category:Valued images?\b/i;

            var isFP = said.isFP;
            var isQI = said.isQI;
            var isVI = said.isVI;
            var fpCat = null, qiCat = null, viCat = null;
            for ( var i = 0; i < cats.length; i++ ) {
                if ( !fpCat && fpCatRe.test( cats[ i ] ) ) fpCat = cats[ i ];
                if ( !qiCat && qiCatRe.test( cats[ i ] ) ) qiCat = cats[ i ];
                if ( !viCat && viCatRe.test( cats[ i ] ) ) viCat = cats[ i ];
            }
            if ( !isFP && fpCat ) isFP = true;
            if ( !isQI && qiCat ) isQI = true;
            if ( !isVI && viCat ) isVI = true;

            return {
                isFP: isFP, fpCategory: fpCat,
                isQI: isQI, qiCategory: qiCat,
                isVI: isVI, viCategory: viCat,
                categories: cats
            };
        } ).catch( function () {
            return { isFP: false, isQI: false, isVI: false, categories: [] };
        } );
    }

    /**
     * Which of these files are already Quality Images, asked of the categories.
     *
     * NOT of imageinfo's Assessments field, which is what the category scan
     * used to trust on its own. That field is computed from these very
     * categories when the page is parsed and then CACHED, and the cache can be
     * years behind the page. Measured 2026-09-25 on
     * [[:File:Place Royale and Notre-Dame-des-Victoires at night.jpg]]: the
     * field came back as the empty string while the page carried
     * {{Assessments|quality=1|featured=1}} and sat in Category:Quality images,
     * and one action=purge turned the same field into "quality|featured". That
     * one stale answer is how a Quality Image was offered for nomination, filed
     * on the candidate list on 24 September and declined by a reviewer with
     * "Already a QI".
     *
     * The categories come from the categorylinks table and have no such cache
     * in front of them. Fifty titles per request, as everywhere else here.
     *
     * @param {string[]} titles
     * @param {Object} api
     * @return {Promise<Object>} title -> true for the ones already promoted
     */
    function fetchAlreadyQi( titles, api ) {
        var found = {};
        var chain = Promise.resolve();
        for ( var i = 0; i < titles.length; i += 50 ) {
            ( function ( batch ) {
                chain = chain.then( function () {
                    return api.get( {
                        action: 'query', prop: 'categories',
                        clcategories: QI_CATEGORY, cllimit: 'max',
                        titles: batch.join( '|' ), format: 'json', formatversion: 2
                    } ).then( function ( r ) {
                        ( ( r.query && r.query.pages ) || [] ).forEach( function ( p ) {
                            if ( ( p.categories || [] ).length ) {
                                found[ p.title ] = true;
                            }
                        } );
                    }, function () {
                        // A failed request must not read as "none of them is a
                        // Quality Image". The callers treat an unknown file as
                        // one to leave alone.
                        batch.forEach( function ( t ) {
                            found[ t ] = found[ t ] || null;
                        } );
                    } );
                } );
            }( titles.slice( i, i + 50 ) ) );
        }
        return chain.then( function () {
            return found;
        } );
    }

    // Check if a File: page already has an open FPC nomination, i.e. the
    // candidate-list page transcludes its candidate subpage (including any
    // renomination variants like .../File:X.jpg/2).
    function checkFileAlreadyNominated( filePageName, api ) {
        return api.get( {
            action: 'query', titles: 'Commons:Featured picture candidates/candidate list',
            prop: 'revisions', rvprop: 'content', rvslots: 'main',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            if ( !p.revisions ) return null;
            var wt = p.revisions[ 0 ].slots.main.content || '';
            // MediaWiki treats '_' and ' ' as interchangeable in titles, and
            // the candidate list mixes both spellings (e.g. some entries say
            // ``{{Commons:Featured picture candidates/…}}`` while others say
            // ``{{Commons:Featured_picture_candidates/…}}``, with similarly
            // mixed underscores/spaces inside the file name itself). Match
            // either character at every position so the precheck can't miss
            // an existing nomination because of a typographic detail.
            // Also accept ``/<N>`` renomination suffix.
            var escaped = filePageName.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );
            var nameClass = escaped.replace( /[ _]/g, '[ _]' );
            var re = new RegExp( '\\{\\{\\s*Commons:Featured[ _]picture[ _]candidates/' + nameClass + '(/\\d+)?\\s*\\}\\}' );
            var m = wt.match( re );
            if ( !m ) return null;
            return 'Commons:Featured picture candidates/' + filePageName.replace( /_/g, ' ' ) + ( m[ 1 ] || '' );
        } ).catch( function () { return null; } );
    }

    function showNominationDialog( filePageName, user, api ) {
        var fileTitle = filePageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        // Declared at the dialog-host scope (not inside the .then callback
        // below) so the submit click handler, which lives inside renderDialog
        // and fires much later, can close over it. Assigned once the author
        // fetch resolves.
        var authorParsed = null;
        var originalUploader = null;
        // Fetch original uploader, topical categories, author (from the
        // Information template's |Author= line), and the FP gallery icon map
        // (also acts as the catalog of every known leaf gallery name) in
        // parallel. The icon-map is shared cache so we don\'t re-fetch it on
        // every Nominate click.
        Promise.all( [
            fetchOriginalUploader( filePageName, api ),
            fetchTopicalCategories( filePageName, api ),
            fetchAuthorFromInformation( filePageName, api ),
            loadFpgIconMap( api )
        ] ).then( function ( results ) {
            originalUploader = results[ 0 ];
            var cats = results[ 1 ];
            authorParsed = results[ 2 ];
            var iconMap = results[ 3 ];
            var needsNotify = originalUploader && originalUploader !== user;
            // The gallery the categories and the file name point to
            // (suggestFpGallery), or none.
            return suggestFpGallery( filePageName, cats, iconMap, api ).then( function ( suggested ) {
                // Only pre-fill when the suggested gallery actually exists on
                // Commons, avoids the embarrassment of pre-filling a
                // redlinked path that the user would then have to debug.
                if ( !suggested ) {
                    renderDialog( originalUploader, needsNotify, null );
                    return;
                }
                return new Promise( function ( resolve ) {
                    api.get( {
                        action: 'query',
                        titles: 'Commons:Featured pictures/' + suggested,
                        prop: 'info',
                        format: 'json', formatversion: 2
                    } ).done( function ( r ) {
                        var pp = ( r && r.query && r.query.pages && r.query.pages[ 0 ] ) || {};
                        renderDialog( originalUploader, needsNotify, pp.missing ? null : suggested );
                        resolve();
                    } ).fail( function () {
                        renderDialog( originalUploader, needsNotify, null );
                        resolve();
                    } );
                } );
            } );
        } );

        function renderDialog( originalUploader, needsNotify, suggestedGallery ) {
            var overlay = document.createElement( 'div' );
            overlay.className = 'fpc-archiver-nominate-overlay';
            var dialog = document.createElement( 'div' );
            dialog.className = 'fpc-archiver-nominate-dialog';
            var notifyHtml = needsNotify
                ? '<label class="fpc-nominate-option"><input type="checkbox" class="fpc-nominate-notify" checked> ' +
                    'Notify <b>' + escapeAttr( originalUploader ) + '</b> on their talk page (in English)</label>'
                : '';
            dialog.innerHTML =
                // Header: single compact line, title + close button.
                '<div class="fpc-nominate-header">' +
                '  <div class="fpc-nominate-title">Nominate <i>' + escapeAttr( fileTitle ) + '</i> for Featured Picture</div>' +
                '  <button type="button" class="fpc-nominate-close" title="Close (Esc)">×</button>' +
                '</div>' +

                // Body: two-column layout. Left = form, right = readiness panel.
                '<div class="fpc-nominate-body">' +
                '  <div class="fpc-nominate-col-form">' +

                // Gallery
                '    <section class="fpc-nominate-section">' +
                '      <div class="fpc-nominate-section-title">Gallery</div>' +
                '      <div class="fpc-nominate-gallery-wrap">' +
                '        <input type="text" class="fpc-nominate-gallery" autocomplete="off" spellcheck="false" placeholder="Type to search or pick from the tree below e.g. Plants/Asterales" value="' + ( suggestedGallery ? escapeAttr( suggestedGallery ) : '' ) + '">' +
                '        <div class="fpc-nominate-gallery-suggest" hidden></div>' +
                '        <div class="fpc-nominate-gallery-tree"></div>' +
                '      </div>' +
                ( suggestedGallery
                    ? '      <div class="fpc-nominate-gallery-hint">📂 Pre-filled from this file\'s categories, verify it matches your subject.</div>'
                    : '' ) +
                '    </section>' +

                // Pitch
                '    <section class="fpc-nominate-section">' +
                '      <div class="fpc-nominate-section-title">Pitch <span class="fpc-nominate-section-hint">(optional)</span></div>' +
                '      <textarea class="fpc-nominate-comment" placeholder="What makes this image special? Anything reviewers should know."></textarea>' +
                '    </section>' +

                // Options
                '    <section class="fpc-nominate-section">' +
                '      <div class="fpc-nominate-options">' +
                '        <label class="fpc-nominate-option"><input type="checkbox" class="fpc-nominate-selfsupport" checked> ' +
                '          Add my <code>{{Support}}</code> vote automatically</label>' +
                '        ' + notifyHtml +
                '      </div>' +
                '    </section>' +

                '  </div>' + // /fpc-nominate-col-form

                // Right column: gallery samples (top) + readiness panel (bottom).
                '  <aside class="fpc-nominate-col-readiness">' +
                '    <div class="fpc-nominate-samples-section">' +
                '      <div class="fpc-nominate-section-title">Samples of this category</div>' +
                '      <div class="fpc-nominate-samples-body">Pick a gallery on the left to see samples.</div>' +
                '    </div>' +
                '    <div class="fpc-nominate-readiness-section">' +
                '      <div class="fpc-nominate-section-title">Readiness check</div>' +
                '      <div class="fpc-nominate-readiness-body">🔍 Running checks…</div>' +
                '    </div>' +
                '  </aside>' +

                '</div>' + // /fpc-nominate-body

                // Footer: sticky action bar.
                '<div class="fpc-nominate-footer">' +
                '  <div class="fpc-nominate-status"></div>' +
                '  <div class="fpc-nominate-actions">' +
                '    <button class="fpc-nominate-cancel">Cancel</button>' +
                '    <button class="fpc-nominate-submit"><b>Submit nomination</b></button>' +
                '  </div>' +
                '</div>';
            overlay.appendChild( dialog );
            document.body.appendChild( overlay );

            var galleryInput = dialog.querySelector( '.fpc-nominate-gallery' );
            var commentInput = dialog.querySelector( '.fpc-nominate-comment' );
            var supportCb = dialog.querySelector( '.fpc-nominate-selfsupport' );
            var notifyCb = dialog.querySelector( '.fpc-nominate-notify' );
            var statusEl = dialog.querySelector( '.fpc-nominate-status' );
            var submitBtn = dialog.querySelector( '.fpc-nominate-submit' );
            var cancelBtn = dialog.querySelector( '.fpc-nominate-cancel' );

            cancelBtn.addEventListener( 'click', function () { overlay.remove(); } );
            var closeBtn = dialog.querySelector( '.fpc-nominate-close' );
            if ( closeBtn ) closeBtn.addEventListener( 'click', function () { overlay.remove(); } );
            // Click-outside-to-close removed: too easy to wipe the form by
            // accident. Use ×, Cancel, or Esc to dismiss.
            var escHandler = function ( e ) { if ( e.key === 'Escape' ) overlay.remove(); };
            document.addEventListener( 'keydown', escHandler );
            // Cleanup the listener when the overlay is removed so it doesn't
            // pile up across nominate sessions.
            new MutationObserver( function ( muts, obs ) {
                if ( !document.body.contains( overlay ) ) {
                    document.removeEventListener( 'keydown', escHandler );
                    obs.disconnect();
                }
            } ).observe( document.body, { childList: true, subtree: false } );

            // Sample-thumbnails state. Declared BEFORE setupGalleryTreeBrowser
            // because the tree\'s onNavigate callback fires synchronously
            // during setup, and would read samplesBody as undefined if the
            // ref were assigned after the call.
            var samplesBody = dialog.querySelector( '.fpc-nominate-samples-body' );
            var samplesTimer = null;
            var samplesActivePath = null; // most-recent requested path, to ignore stale responses
            function showSamplesFor( rawPath ) {
                var parts = ( rawPath || '' ).split( '#' );
                var path = parts[ 0 ].trim();
                var section = parts[ 1 ] ? parts[ 1 ].trim() : null;
                // samplesActivePath is keyed by the FULL identifier (path +
                // optional section) so picking a section on the same page
                // doesn\'t race against the whole-page fetch.
                var key = path + ( section ? '#' + section : '' );
                samplesActivePath = key;
                if ( !samplesBody ) return; // defensive: dialog DOM not ready
                if ( !path ) {
                    samplesBody.textContent = 'Pick a gallery on the left to see samples.';
                    return;
                }
                samplesBody.textContent = '🔍 Loading samples…';
                fetchGallerySamples( path, section, api ).then( function ( samples ) {
                    if ( samplesActivePath !== key ) return; // user moved on
                    renderGallerySamples( samples, samplesBody, path, section );
                } ).catch( function () {
                    if ( samplesActivePath !== key ) return;
                    samplesBody.textContent = 'Could not load samples for this gallery.';
                } );
            }
            function refreshSamplesFromInput() { showSamplesFor( galleryInput.value ); }
            galleryInput.addEventListener( 'change', refreshSamplesFromInput );
            galleryInput.addEventListener( 'input', function () {
                clearTimeout( samplesTimer );
                samplesTimer = setTimeout( refreshSamplesFromInput, 500 );
            } );

            // Hook up the gallery autocomplete (live prefix-search against
            // existing Commons:Featured pictures/* subpages so the user can't
            // submit a redlink). Bound only after dialog mounts because we
            // need both the input and its suggest container in the DOM.
            setupGalleryAutocomplete( galleryInput, dialog.querySelector( '.fpc-nominate-gallery-suggest' ), api );
            // In-dialog gallery navigator. Always visible, autocomplete and
            // tree-pick are complementary, no toggle. Starts at the parent of
            // the pre-filled suggestion (or root) so siblings are visible.
            setupGalleryTreeBrowser(
                dialog.querySelector( '.fpc-nominate-gallery-tree' ),
                dialog.querySelector( '.fpc-nominate-gallery-suggest' ),
                galleryInput,
                api,
                function ( navigatedPath ) {
                    // Whenever the user drills into a tree node (without
                    // committing it to the input yet), refresh the samples
                    // for that level so the right column shows what kind of
                    // images live there. Empty path = root → show "pick one".
                    showSamplesFor( navigatedPath );
                }
            );
            refreshSamplesFromInput();

            // Kick off the readiness check asynchronously so the dialog
            // renders immediately. Submit stays enabled regardless of the
            // result, the panel is informational, not a blocker.
            var readinessBody = dialog.querySelector( '.fpc-nominate-readiness-body' );
            fetchPreSubmitReadiness( filePageName, api ).then( function ( data ) {
                renderPreSubmitReadiness( data, readinessBody );
            } ).catch( function ( err ) {
                readinessBody.innerHTML = '<span style="color:#9ca3af">Could not run readiness check (' +
                    escapeAttr( ( err && err.message ) || 'unknown error' ) + '). Submitting is still safe.</span>';
            } );

            submitBtn.addEventListener( 'click', function () {
                var gallery = galleryInput.value.trim().replace( /_/g, ' ' ).replace( /\s+/g, ' ' );
                var comment = commentInput.value.trim();
                var selfSupport = supportCb.checked;
                var notifyUploader = notifyCb && notifyCb.checked && needsNotify;
                submitBtn.disabled = true;
                cancelBtn.disabled = true;
                statusEl.textContent = 'Creating nomination subpage…';
                var attribution = buildAttributionLine( authorParsed, originalUploader, user );
                submitNomination( filePageName, fileTitle, user, gallery, comment, selfSupport, attribution, api )
                    .then( function ( subpageTitle ) {
                        statusEl.textContent = 'Adding to candidate list…';
                        return addTransclusionToCandidateList( subpageTitle, api )
                            .then( function () { return subpageTitle; } );
                    } )
                    .then( function ( subpageTitle ) {
                        if ( notifyUploader ) {
                            statusEl.textContent = 'Notifying original uploader…';
                            return postTalkNotification( originalUploader, filePageName, fileTitle, subpageTitle, api )
                                .then( function () { return subpageTitle; } )
                                // Don't fail the nomination if the talk-page
                                // notification post fails (e.g., user has
                                // protected talk page).
                                .catch( function () { return subpageTitle; } );
                        }
                        return subpageTitle;
                    } )
                    .then( function ( subpageTitle ) {
                        statusEl.textContent = 'Done! Opening your nomination…';
                        setTimeout( function () {
                            window.location.href = '/wiki/' + encodeURIComponent( subpageTitle );
                        }, 1000 );
                    } )
                    .catch( function ( err ) {
                        var msg = err && err.error ? ( err.error.code + ': ' + err.error.info ) : ( err && err.message ? err.message : String( err ) );
                        statusEl.innerHTML = '<span style="color:#b91c1c"><b>Error:</b> ' + escapeAttr( msg ) + '</span>';
                        submitBtn.disabled = false;
                        cancelBtn.disabled = false;
                    } );
            } );
        }
    }

    // Returns the username of the user who first uploaded the file (the oldest
    // imageinfo revision). Useful for the courtesy talk-page notification when
    // the nominator differs from the original uploader.
    function fetchOriginalUploader( filePageName, api ) {
        return api.get( {
            action: 'query', titles: filePageName,
            prop: 'imageinfo',
            iiprop: 'user|timestamp',
            iilimit: 'max',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var revs = p.imageinfo || [];
            if ( !revs.length ) return null;
            return revs[ revs.length - 1 ].user || null;
        } ).catch( function () { return null; } );
    }

    // Topical categories of the file (excluding hidden meta cats). Used by
    // the nomination dialog to pre-suggest a gallery via suggestFpGallery().
    function fetchTopicalCategories( filePageName, api ) {
        return api.get( {
            action: 'query', titles: filePageName,
            prop: 'categories', cllimit: 'max', clshow: '!hidden',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            return ( p.categories || [] ).map( function ( c ) { return c.title.replace( /^Category:/, '' ); } );
        } ).catch( function () { return []; } );
    }

    // Extract the |Author= line from the file's Information / Artwork / Art
    // Photo template, plus any username embedded in it (the typical patterns
    // are [[User:X|…]], {{u|X}}, {{User:X}}, or a Special:Contributions link).
    // Falls back to the raw text when no username can be identified, callers
    // that want to dedupe against the uploader/nominator should only treat
    // the username as identity-comparable.
    function fetchAuthorFromInformation( filePageName, api ) {
        return api.get( {
            action: 'query', titles: filePageName,
            prop: 'revisions', rvprop: 'content', rvslots: 'main',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            return parseAuthorField( wt );
        } ).catch( function () { return { raw: null, username: null }; } );
    }

    function parseAuthorField( wt ) {
        // Match |Author= or |author= or |artist= or |photographer=. The value
        // can span the rest of the line; stop at the next top-level pipe (i.e.
        // the next "|" not nested inside {{…}}). Brace-counting is simpler than
        // a non-greedy regex and avoids accidentally grabbing later fields.
        var labelRe = /\|\s*(?:[Aa]uthor|[Aa]rtist|[Pp]hotographer)\s*=\s*/g;
        var labelMatch = labelRe.exec( wt );
        if ( !labelMatch ) return { raw: null, username: null };
        var start = labelMatch.index + labelMatch[ 0 ].length;
        var depth = 0;
        var end = wt.length;
        for ( var i = start; i < wt.length; i++ ) {
            var ch = wt[ i ];
            if ( ch === '{' && wt[ i + 1 ] === '{' ) { depth++; i++; continue; }
            // A closer while depth is already 0 is the END of the enclosing
            // template, not a nested one. Letting depth go negative made the
            // value run on until some later "{{" brought it back to 0, so an
            // Author field that is the last parameter swallowed the rest of the
            // page into the nomination's attribution sentence.
            if ( ch === '}' && wt[ i + 1 ] === '}' ) { if ( depth === 0 ) { end = i; break; } depth--; i++; continue; }
            if ( ch === '[' && wt[ i + 1 ] === '[' ) { depth++; i++; continue; }
            if ( ch === ']' && wt[ i + 1 ] === ']' ) { if ( depth === 0 ) { end = i; break; } depth--; i++; continue; }
            if ( depth === 0 && ( ch === '|' || ch === '\n' ) ) {
                end = i;
                // Allow the value to continue across a newline if the next
                // non-whitespace char is not a new pipe (covers multi-line
                // author fields). Single-line is fine, so break.
                if ( ch === '\n' ) {
                    var rest = wt.slice( i + 1 ).match( /^\s*/ );
                    var afterWs = i + 1 + ( rest ? rest[ 0 ].length : 0 );
                    if ( wt[ afterWs ] === '|' || wt[ afterWs ] === '}' ) break;
                    continue;
                }
                break;
            }
        }
        var raw = wt.slice( start, end ).trim();
        if ( !raw ) return { raw: null, username: null };
        // Search for an embedded username.
        var u = raw.match( /\[\[\s*User\s*:\s*([^|\]\n]+?)\s*[\|\]]/i ) ||
            raw.match( /\{\{\s*(?:u|user|User|U)\s*\|\s*([^|}]+?)\s*[\|}]/i ) ||
            raw.match( /\{\{\s*User\s*:\s*([^|}\s]+?)\s*[\|}]/i ) ||
            raw.match( /Special:Contributions\s*\/\s*([^|\]\s]+)/i );
        var username = u ? u[ 1 ].trim() : null;
        // {{Creator:<full name>}} templates resolve to a wiki user via the
        // creator\'s Linkback / Wikidata "alternative name" mapping. We can\'t
        // resolve them generically from the client without an extra API call,
        // but we DO recognize the script-owner\'s own Creator template by
        // name so files Wilfredor uploaded with the canonical
        // {{Creator:Wilfredo Rafael Rodriguez Hernandez}} dedupe to himself
        // for the attribution sentence. Other users adding their own Creator
        // template should add their alias here.
        if ( !username ) {
            var creator = raw.match( /\{\{\s*Creator\s*:\s*([^|}]+?)\s*[\|}]/i );
            if ( creator ) {
                var name = creator[ 1 ].trim();
                if ( /^Wilfredo\s+Rafael\s+Rodriguez\s+Hernandez$/i.test( name ) ) {
                    username = 'Wilfredor';
                }
            }
        }
        return { raw: raw, username: username };
    }

    // Build the auto-attribution sentence appended to {{Info}}.
    // Rules (with dedupe across author A, uploader U, nominator N):
    //   A === U === N            → "My own work."
    //   A === N (and U == A)     → "My own work."
    //   A === N (U different)    → "I am the photographer; uploaded by <U>."
    //   A === U (A != N)         → "Created and uploaded by <A>."
    //   U === N (A != U)         → "Created by <A>."   (no need to say I uploaded)
    //   All three different      → "Created by <A>, uploaded by <U>."
    //   No A info, U == N        → ""                  (nominator uploaded own; nothing to say)
    //   No A info, U != N        → "Uploaded by <U>."
    function buildAttributionLine( authorParsed, uploader, nominator ) {
        if ( !authorParsed ) authorParsed = { raw: null, username: null };
        var A = authorParsed.username;
        var Araw = authorParsed.raw;
        var U = uploader || null;
        var N = nominator || null;
        function userLink( u ) { return '[[User:' + u + '|' + u + ']]'; }
        // Pick a display token for the author. If no username, use raw text
        // (escape any wikilinks the field already contains is unnecessary,
        // the value comes verbatim from the file's Information template).
        var aLink = A ? userLink( A ) : ( Araw || null );
        var uLink = U ? userLink( U ) : null;
        if ( A && A === U && A === N ) return 'My own work.';
        if ( A && A === N ) {
            if ( U && U === A ) return 'My own work.';
            if ( U && U !== A ) return 'I am the photographer; uploaded by ' + uLink + '.';
            return 'I am the photographer.';
        }
        if ( A && A === U ) {
            return 'Created and uploaded by ' + aLink + '.';
        }
        if ( aLink && U && U === N ) {
            return 'Created by ' + aLink + '.';
        }
        if ( aLink && uLink ) {
            return 'Created by ' + aLink + ', uploaded by ' + uLink + '.';
        }
        if ( aLink && !uLink ) {
            return 'Created by ' + aLink + '.';
        }
        if ( !aLink && uLink && U !== N ) {
            return 'Uploaded by ' + uLink + '.';
        }
        return '';
    }

    // ─── QIC own-work eligibility ────────────────────────────────────────────
    // Quality Image Candidates require the image to be the own work of a
    // Wikimedian, and this tool limits QIC nominations to the CURRENT USER's
    // own work (the QIC link is disabled on any file that isn't yours). "Own
    // work" is recognised from the file page when EITHER signal holds:
    //   1. the |Author=/|artist=/|photographer= field resolves to the current
    //      user, a [[User:X]] / {{u|X}} / {{User:X}} / Special:Contributions
    //      link, or the owner's own {{Creator:…}} template (see parseAuthorField).
    //   2. the description carries an own-work marker ({{own}}, {{own work}} or
    //      {{self}}) AND the file's ORIGINAL uploader is the current user, an
    //      own-work template asserts "uploader == author", so it only proves the
    //      current user's authorship when the uploader is the current user.
    // Everything else (another Wikimedian's own work, a third party's
    // {{Creator:…}}, a plain real-name credit, a public-domain / agency source)
    // is treated as NOT the user's own work.
    var OWN_WORK_RE = /\{\{\s*(?:own(?:[ _]work)?|self)\s*[|}]/i;

    function computeOwnWork( wt, uploader, user ) {
        wt = wt || '';
        var author = parseAuthorField( wt );
        var uNorm = canonUser( user || '' );
        var isOwn = false;
        // (1) Author field resolves to the current user.
        if ( uNorm && author.username && canonUser( author.username ) === uNorm ) {
            isOwn = true;
        }
        // (2) Own-work marker + the file's uploader is the current user.
        if ( !isOwn && uNorm && uploader && canonUser( uploader ) === uNorm && OWN_WORK_RE.test( wt ) ) {
            isOwn = true;
        }
        return { isOwn: isOwn, author: author, uploader: uploader || null };
    }

    // One API round-trip: the file wikitext (author + own-work marker) plus the
    // original uploader (imageinfo, oldest revision) → the computeOwnWork()
    // verdict. On a read error it resolves { isOwn:true, unknown:true } so the
    // link is NOT falsely disabled at load, the click-time re-check gates the
    // actual nomination, and a persistent network failure there surfaces the
    // generic precondition error instead of a wrong "not your own work" claim.
    function checkFileOwnWork( filePageName, user, api ) {
        return api.get( {
            action: 'query', titles: filePageName,
            prop: 'revisions|imageinfo',
            rvprop: 'content', rvslots: 'main',
            iiprop: 'user', iilimit: 'max',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            var revs = p.imageinfo || [];
            var uploader = revs.length ? ( revs[ revs.length - 1 ].user || null ) : null;
            return computeOwnWork( wt, uploader, user );
        } ).catch( function () {
            return { isOwn: true, unknown: true, author: { raw: null, username: null }, uploader: null };
        } );
    }

    // Reason clause appended to the "limited to your own work" message. Name the
    // credited author, else the uploader, when known.
    function ownWorkReason( ow ) {
        if ( ow && ow.author && ow.author.username ) return ' (this file credits ' + ow.author.username + ').';
        if ( ow && ow.uploader ) return ' (uploaded by ' + ow.uploader + ').';
        return '.';
    }

    // Single-file fetch + runChecks for the pre-submit readiness panel shown
    // inside the Nominate dialog. Mirrors what runReadinessChecks does for the
    // batch FPC-page case, condensed to one title. Includes MediaInfo caption /
    // depicts checks because those are top-five blockers reviewers flag.
    function fetchPreSubmitReadiness( filePageName, api ) {
        return api.get( {
            action: 'query', titles: filePageName,
            prop: 'imageinfo|revisions|categories|globalusage|duplicatefiles',
            iiprop: 'size|mime|url|commonmetadata|user|timestamp|sha1',
            iilimit: 'max',
            rvprop: 'content', rvslots: 'main',
            cllimit: 'max', clshow: '!hidden',
            gulimit: 50, guprop: 'url',
            dflimit: 5,
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var allII = p.imageinfo || [];
            var ii = allII[ 0 ] || {};
            var firstUp = allII[ allII.length - 1 ];
            if ( firstUp ) {
                ii.__firstUploadTimestamp = firstUp.timestamp;
                ii.__firstUploadUser = firstUp.user;
            }
            ii.__pageid = p.pageid;
            ii.__duplicateFiles = ( p.duplicatefiles || [] ).map( function ( d ) { return d.name; } );
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            var cats = ( p.categories || [] ).map( function ( c ) { return c.title.replace( /^Category:/, '' ); } );
            ii.__isFP = /\{\{\s*(?:Featured[ _]?(?:picture|image|media)|FP)\s*[}|]/i.test( wt ) ||
                cats.some( function ( c ) { return /^Featured pictures?\b/i.test( c ); } );
            ii.__isQI = /\{\{\s*(?:QualityImage|Quality[ _]image)\b/i.test( wt ) ||
                cats.some( function ( c ) { return /^Quality images?\b/i.test( c ); } );
            ii.__isVI = /\{\{\s*(?:[Vv]alued[ _]image|VI)\s*[|}]/.test( wt ) ||
                cats.some( function ( c ) { return /^Valued images?\b/i.test( c ); } );
            var gu = p.globalusage || [];
            ii.__globalUsage = { articleCount: gu.length, truncated: gu.length >= 50 };
            // Fetch MediaInfo statements BEFORE running checks so runChecks
            // can consult them (P170 author / P571 date / P7482 source / etc.)
            // and skip the corresponding wikitext-only checks when the data
            // lives on the M-entity.
            var miPromise = ii.__pageid ? api.get( {
                action: 'wbgetentities',
                ids: 'M' + ii.__pageid,
                // M-entities expose statements (not claims). Request 'claims'
                // because the API does not recognise 'statements' as a prop
                // name, the server then populates the response under either
                // statements or claims and we check both keys.
                props: 'labels|claims',
                format: 'json', formatversion: 2
            } ).then( function ( r2 ) {
                var ent = r2 && r2.entities && r2.entities[ 'M' + ii.__pageid ];
                return {
                    labels: ( ent && ent.labels ) || {},
                    statements: ( ent && ( ent.statements || ent.claims ) ) || {}
                };
            } ).catch( function () { return { labels: {}, statements: {} }; } ) :
                Promise.resolve( { labels: {}, statements: {} } );
            return miPromise.then( function ( mi ) {
                ii.__mediaInfoStatements = mi.statements;
                ii.__mediaInfoLabels = mi.labels;
                // Lightweight hard-rule checks only, the full quality engine
                // (runChecks) stays in fpc-archiver.js and is not duplicated here.
                var checks = runLightChecks( ii );
                // MediaInfo caption: accept either a non-empty Wikibase label
                // or a non-empty Information template description (most
                // uploaders write descriptions in |description={{en|…}}).
                var hasLabel = Object.keys( mi.labels ).some( function ( k ) {
                    return mi.labels[ k ] && mi.labels[ k ].value && mi.labels[ k ].value.trim();
                } );
                var hasInfoDescription = /\|\s*[Dd]escription\s*=\s*\{?\{?\s*[a-z]{2,3}\s*\|\s*[^\s}|][^\n}]*/i.test( wt ) ||
                    /\|\s*[Dd]escription\s*=\s*[^\n|{][^\n|]*/.test( wt );
                if ( !hasLabel && !hasInfoDescription ) {
                    checks.push( { name: 'MediaInfo caption empty', pass: false,
                        note: 'No caption is set in MediaInfo for any language and the Information template has no description either. Add a short caption on the file page before submitting, reviewers expect at least a one-sentence description.' } );
                }
                // Depicts: accept P180 OR a template-based equivalent
                // ({{Depicts}}, {{Wikidata}}, {{Object location}}, etc.).
                var hasP180 = mi.statements.P180 && mi.statements.P180.length;
                var hasTplDepicts = /\{\{\s*(?:Depicts|Wikidata|Object[ _]location|based on|main subject)\b/i.test( wt );
                if ( !hasP180 && !hasTplDepicts ) {
                    checks.push( { name: 'No depicts (P180) statement', pass: false,
                        note: 'MediaInfo has no "depicts" (P180) statement and the file description has no {{Depicts}} / {{Wikidata}} template either. Add at least one depicts entry on the file page before submitting.' } );
                }
                return { checks: checks, imageinfo: ii, wt: wt, cats: cats };
            } );
        } );
    }

    // Render the verdict pill + 3-5 most-relevant signals into the dialog's
    // readiness body. Severity is a copy of renderReadinessBadge's heuristic,
    // critical issues bubble to the top, the rest collapse into a "+ N more".
    function renderPreSubmitReadiness( data, container ) {
        var checks = data.checks || [];
        var failed = checks.filter( function ( c ) { return !c.pass; } );
        container.innerHTML = '';
        var pill = document.createElement( 'div' );
        pill.className = 'fpc-nominate-readiness-pill';
        if ( failed.length === 0 ) {
            pill.classList.add( 'fpc-ready-ok' );
            pill.textContent = '✓ FP-ready (no metadata-level issues)';
            container.appendChild( pill );
            return;
        }
        var criticalRe = /Heavy crop|Severely (?:under|over)exposed|Hard (?:highlight|shadow) clipping|Possible AI-generated|Single colour channel clipped|Tilted (?:horizon|verticals)|Chromatic aberration|Visible noise|Native camera resolution|JPEG blocking|Lens distortion|Heavy vignetting|Banding|Date predates camera|Stitching seam|Over-sharpening|Over-cooked HDR|Information \/ Artwork|missing|Below 60%|Exported below|blown|crushed|MediaInfo|depicts/i;
        var score = failed.reduce( function ( s, c ) { return s + ( criticalRe.test( c.name ) ? 2 : 1 ); }, 0 );
        if ( failed.length <= 2 && score <= 3 ) {
            pill.classList.add( 'fpc-ready-borderline' );
            pill.textContent = '⚠ Borderline (' + failed.length + ' issue' + ( failed.length > 1 ? 's' : '' ) + ')';
        } else {
            pill.classList.add( 'fpc-ready-risky' );
            pill.textContent = '⚠ Risky (' + failed.length + ' issues, severity ' + Math.min( 5, Math.ceil( score / 2 ) ) + '/5)';
        }
        container.appendChild( pill );
        // Critical first, then the rest. Cap at 5 lines, overflow into "more".
        failed.sort( function ( a, b ) {
            return ( criticalRe.test( b.name ) ? 1 : 0 ) - ( criticalRe.test( a.name ) ? 1 : 0 );
        } );
        var lines = document.createElement( 'div' );
        lines.className = 'fpc-nominate-readiness-lines';
        // Right column has room, show every issue with the full explanation
        // visible inline (no truncation, no hover-to-reveal). Severity badge in
        // front of the name makes the priority scannable.
        var maxShown = 8;
        failed.slice( 0, maxShown ).forEach( function ( c ) {
            var item = document.createElement( 'div' );
            item.className = 'fpc-nominate-readiness-line';
            var crit = criticalRe.test( c.name );
            if ( crit ) item.classList.add( 'fpc-nominate-readiness-line-critical' );
            var badge = crit ? '<span class="fpc-nominate-readiness-badge fpc-readiness-badge-crit">!</span>' :
                '<span class="fpc-nominate-readiness-badge fpc-readiness-badge-warn">•</span>';
            item.innerHTML = badge + '<div class="fpc-nominate-readiness-line-body">' +
                '<div class="fpc-nominate-readiness-line-name">' + escapeAttr( c.name ) + '</div>' +
                '<div class="fpc-nominate-readiness-line-note">' + escapeAttr( c.note || '' ) + '</div>' +
                '</div>';
            lines.appendChild( item );
        } );
        container.appendChild( lines );
        if ( failed.length > maxShown ) {
            var more = document.createElement( 'div' );
            more.className = 'fpc-nominate-readiness-more';
            more.textContent = '… and ' + ( failed.length - maxShown ) + ' more (full list runs on the FPC page after submit).';
            container.appendChild( more );
        }
    }

    // The galleries offered for what was typed: those whose path starts with
    // it, then those with a part or word that does ("Rosales" finds
    // Plants/Rosales), case aside; ten at most.
    function matchGalleryPaths( paths, typed ) {
        var q = String( typed || '' ).trim().toLowerCase();
        if ( !q ) return [];
        var first = [], then = [];
        ( paths || [] ).slice().sort().forEach( function ( p ) {
            var lower = p.toLowerCase();
            if ( lower.indexOf( q ) === 0 ) {
                first.push( p );
            } else if ( lower.indexOf( '/' + q ) >= 0 || lower.indexOf( ' ' + q ) >= 0 ) {
                then.push( p );
            }
        } );
        return first.concat( then ).slice( 0, 10 );
    }

    // Suggestions for the Gallery field, so that it autocompletes to a real,
    // existing gallery instead of a redlinked guess: the gallery pages
    // (matchGalleryPaths), or Commons' prefix search when they cannot be
    // read. Strips the "Commons:Featured pictures/" prefix when inserting
    // the result (the script always adds it back at submit time).
    function setupGalleryAutocomplete( input, dropdown, api ) {
        var debounceTimer = null;
        var lastQuery = '';
        var activeIdx = -1;
        var currentResults = [];
        var galleryPaths = null;

        function GALLERY_PREFIX() { return 'Commons:Featured pictures/'; }

        function close() {
            dropdown.hidden = true;
            dropdown.innerHTML = '';
            activeIdx = -1;
            currentResults = [];
        }

        function render( results, query ) {
            currentResults = results;
            dropdown.innerHTML = '';
            if ( !results.length ) {
                dropdown.hidden = true;
                return;
            }
            results.forEach( function ( r, i ) {
                var item = document.createElement( 'div' );
                item.className = 'fpc-nominate-gallery-suggest-item';
                if ( i === activeIdx ) item.classList.add( 'active' );
                // Highlight the user's typed substring inside the suggestion.
                var label = r;
                if ( query ) {
                    var qLower = query.toLowerCase();
                    var rLower = label.toLowerCase();
                    var idx = rLower.indexOf( qLower );
                    if ( idx >= 0 ) {
                        label = escapeAttr( r.slice( 0, idx ) ) +
                            '<mark>' + escapeAttr( r.slice( idx, idx + query.length ) ) + '</mark>' +
                            escapeAttr( r.slice( idx + query.length ) );
                    } else {
                        label = escapeAttr( r );
                    }
                } else {
                    label = escapeAttr( r );
                }
                item.innerHTML = label;
                item.addEventListener( 'mousedown', function ( e ) {
                    // mousedown not click, fires before blur so the dropdown
                    // doesn't close before our handler runs.
                    e.preventDefault();
                    input.value = r;
                    close();
                    input.focus();
                    input.dispatchEvent( new Event( 'change' ) );
                } );
                dropdown.appendChild( item );
            } );
            dropdown.hidden = false;
        }

        function search( raw ) {
            // Strip section anchor for the search, galleries are pages, anchors
            // are headings inside them. The user types "Plants/Asterales#Subfamily"
            // but we search "Plants/Asterales".
            var q = raw.split( '#' )[ 0 ].trim();
            if ( !q ) { close(); return; }
            if ( q === lastQuery ) return;
            lastQuery = q;
            // The galleries themselves, read once a session without their
            // redirects (fpgIndex): Commons' prefix search offers a
            // redirect's name ("Objects/Rocks and Minerals") in place of the
            // gallery it leads to. Its search is still there if they cannot
            // be read.
            if ( !galleryPaths ) {
                galleryPaths = Promise.all( [ loadFpgIconMap( api ), loadFpgPages( api ) ] ).then( function ( r ) {
                    return Object.keys( fpgIndex( r[ 0 ], r[ 1 ] ).pages );
                } ).catch( function () { return []; } );
            }
            galleryPaths.then( function ( known ) {
                if ( q !== lastQuery ) return; // a newer query has been issued
                if ( known.length ) {
                    render( matchGalleryPaths( known, q ), q );
                } else {
                    galleryPaths = null;
                    prefixSearch( q );
                }
            } );
        }

        function prefixSearch( q ) {
            api.get( {
                action: 'query',
                list: 'prefixsearch',
                pssearch: GALLERY_PREFIX() + q,
                psnamespace: 4,
                pslimit: 10,
                format: 'json', formatversion: 2
            } ).done( function ( res ) {
                if ( q !== lastQuery ) return; // a newer query has been issued
                var matches = ( res && res.query && res.query.prefixsearch ) || [];
                // Reject the same non-gallery patterns the tree filters out
                // (file-shaped subpages, namespace-prefixed pages, media leaf
                // names) so the autocomplete never offers a path that would
                // produce a broken {{Gallery:}} link.
                var NON_GALLERY = /(?:^|\/)(?:File|Image|Talk|Special|Category|User|Media|MediaWiki):/i;
                var MEDIA_LEAF = /\.(?:jpg|jpeg|png|gif|svg|tif|tiff|webp|ogv|webm|pdf|djvu)$/i;
                var paths = matches
                    .map( function ( m ) { return ( m.title || '' ).replace( /^Commons:Featured pictures\//, '' ); } )
                    .filter( function ( p ) {
                        if ( !p ) return false;
                        if ( NON_GALLERY.test( p ) ) return false;
                        if ( MEDIA_LEAF.test( p.split( '/' ).pop() || '' ) ) return false;
                        return true;
                    } );
                render( paths, q );
            } ).fail( function () { /* silent, autocomplete is best-effort */ } );
        }

        input.addEventListener( 'input', function () {
            clearTimeout( debounceTimer );
            debounceTimer = setTimeout( function () { search( input.value ); }, 200 );
        } );
        input.addEventListener( 'focus', function () {
            // Re-open on focus if the user already has text typed.
            if ( input.value.trim() ) search( input.value );
        } );
        input.addEventListener( 'blur', function () {
            // Small delay so a click on a suggestion still registers.
            setTimeout( close, 150 );
        } );
        input.addEventListener( 'keydown', function ( e ) {
            if ( dropdown.hidden ) return;
            if ( e.key === 'ArrowDown' ) {
                e.preventDefault();
                activeIdx = Math.min( currentResults.length - 1, activeIdx + 1 );
                render( currentResults, lastQuery );
            } else if ( e.key === 'ArrowUp' ) {
                e.preventDefault();
                activeIdx = Math.max( -1, activeIdx - 1 );
                render( currentResults, lastQuery );
            } else if ( e.key === 'Enter' && activeIdx >= 0 ) {
                e.preventDefault();
                input.value = currentResults[ activeIdx ];
                close();
            } else if ( e.key === 'Escape' ) {
                e.preventDefault();
                close();
            }
        } );
    }

    // Parse Template:Commons FP galleries into a map of gallery path → icon
    // filename so the tree browser can show the same visual cue Commons uses
    // in its index navbox. Cached at the module level so repeated dialog opens
    // don't re-fetch.
    function loadFpgIconMap( api ) {
        if ( fpgIconMapPromise ) return fpgIconMapPromise;
        fpgIconMapPromise = api.get( {
            action: 'query',
            titles: 'Template:Commons FP galleries',
            prop: 'revisions',
            rvprop: 'content', rvslots: 'main',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var wt = ( p.revisions && p.revisions[ 0 ] && p.revisions[ 0 ].slots && p.revisions[ 0 ].slots.main && p.revisions[ 0 ].slots.main.content ) || '';
            var map = {};
            // Match `[[File:<icon>|...]] [[Commons:Featured pictures/<path>|...]]`
            // (the row format the template uses for every link). First match
            // wins so the most prominent listing of a path takes precedence.
            var re = /\[\[\s*File\s*:\s*([^|\]\n]+?)\s*\|[^\]\n]*\]\]\s*\[\[\s*Commons:Featured pictures\/([^|\]\n]+?)\s*(?:\||\]\])/g;
            var m;
            while ( ( m = re.exec( wt ) ) ) {
                var icon = m[ 1 ].trim();
                var path = m[ 2 ].trim();
                if ( icon && path && !map[ path ] ) map[ path ] = icon;
            }
            return map;
        } ).catch( function () { return {}; } );
        return fpgIconMapPromise;
    }

    // Build the Special:FilePath URL for a Commons file at a target width.
    // Used by the tree browser to render the navbox icon next to each row.
    function commonsThumbUrl( filename, width ) {
        return 'https://commons.wikimedia.org/wiki/Special:FilePath/' +
            encodeURIComponent( filename ) + '?width=' + ( width || 20 );
    }

    // Fetch a small batch of representative images from the given FP gallery
    // path. Two modes:
    //   • No section anchor → grab images from the whole page in one round
    //     trip with generator=images.
    //   • With section anchor (e.g. "Animals/Amphibians#Gallery of Amphibia") →
    //     look up the section index, then ask action=parse for just that
    //     section's images so we only sample the relevant subset (not every
    //     image on the parent page).
    // Filter out SVG icons + tiny files so navbox icons / nav arrows don't
    // pollute the grid. Results cached per (path, section?) combo.
    var fpgSamplesCache = {};
    function fetchGallerySamples( galleryPath, sectionAnchor, api ) {
        // Back-compat: callers used to pass (path, api) when there was no
        // section concept. Detect and shift.
        if ( sectionAnchor && typeof sectionAnchor !== 'string' && !api ) {
            api = sectionAnchor;
            sectionAnchor = null;
        }
        var cacheKey = galleryPath + ( sectionAnchor ? '#' + sectionAnchor : '' );
        if ( fpgSamplesCache[ cacheKey ] ) return Promise.resolve( fpgSamplesCache[ cacheKey ] );
        var pageTitle = 'Commons:Featured pictures/' + galleryPath;
        function postFilter( samples ) {
            return samples.filter( function ( s ) {
                if ( !s.thumb ) return false;
                if ( /svg/.test( s.mime || '' ) ) return false;
                if ( ( s.width || 0 ) < 200 ) return false;
                return true;
            } ).slice( 0, 12 );
        }
        function whole() {
            return api.get( {
                action: 'query',
                titles: pageTitle,
                generator: 'images',
                gimlimit: 100,
                prop: 'imageinfo',
                iiprop: 'url|size|mime',
                iiurlwidth: 150,
                format: 'json', formatversion: 2
            } ).then( function ( res ) {
                var pages = ( res && res.query && res.query.pages ) || [];
                return postFilter( pages.map( function ( p ) {
                    var ii = ( p.imageinfo && p.imageinfo[ 0 ] ) || {};
                    return {
                        title: p.title,
                        thumb: ii.thumburl,
                        url: ii.descriptionurl || ( '/wiki/' + encodeURIComponent( p.title ) ),
                        mime: ii.mime,
                        width: ii.width,
                        height: ii.height
                    };
                } ) );
            } );
        }
        function sectionImages( sectionIdx ) {
            return api.get( {
                action: 'parse',
                page: pageTitle,
                section: sectionIdx,
                prop: 'images',
                format: 'json', formatversion: 2
            } ).then( function ( r ) {
                var names = ( r && r.parse && r.parse.images ) || [];
                if ( !names.length ) return [];
                // imageinfo for the section\'s files (cap at 50, MW limit).
                var titles = names.slice( 0, 50 ).map( function ( n ) { return 'File:' + n; } );
                return api.get( {
                    action: 'query',
                    titles: titles.join( '|' ),
                    prop: 'imageinfo',
                    iiprop: 'url|size|mime',
                    iiurlwidth: 150,
                    format: 'json', formatversion: 2
                } ).then( function ( res ) {
                    var pages = ( res && res.query && res.query.pages ) || [];
                    return postFilter( pages.map( function ( p ) {
                        var ii = ( p.imageinfo && p.imageinfo[ 0 ] ) || {};
                        return {
                            title: p.title,
                            thumb: ii.thumburl,
                            url: ii.descriptionurl || ( '/wiki/' + encodeURIComponent( p.title ) ),
                            mime: ii.mime,
                            width: ii.width,
                            height: ii.height
                        };
                    } ) );
                } );
            } );
        }
        var resultPromise;
        if ( sectionAnchor ) {
            // Resolve section name → index via prop=sections, then fetch.
            resultPromise = api.get( {
                action: 'parse',
                page: pageTitle,
                prop: 'sections',
                format: 'json', formatversion: 2
            } ).then( function ( r ) {
                var secs = ( r && r.parse && r.parse.sections ) || [];
                var target = String( sectionAnchor ).replace( /<[^>]+>/g, '' ).trim();
                var match = null;
                for ( var i = 0; i < secs.length; i++ ) {
                    var clean = String( secs[ i ].line || '' ).replace( /<[^>]+>/g, '' ).trim();
                    if ( clean === target || secs[ i ].anchor === target.replace( /\s+/g, '_' ) ) {
                        match = secs[ i ];
                        break;
                    }
                }
                if ( !match ) return whole(); // unknown section → safe fallback
                return sectionImages( match.index );
            } ).catch( function () { return whole(); } );
        } else {
            resultPromise = whole();
        }
        return resultPromise.then( function ( samples ) {
            fpgSamplesCache[ cacheKey ] = samples;
            return samples;
        } );
    }

    function renderGallerySamples( samples, container, path, section ) {
        container.innerHTML = '';
        var hrefPath = '/wiki/Commons:Featured%20pictures/' + encodeURI( path ) +
            ( section ? '#' + encodeURIComponent( section ).replace( /%20/g, '_' ) : '' );
        var labelPath = path + ( section ? ' § ' + section : '' );
        if ( !samples.length ) {
            container.innerHTML = '<div class="fpc-nominate-samples-empty">No images found in <a href="' +
                escapeAttr( hrefPath ) + '" target="_blank">this ' + ( section ? 'section' : 'gallery page' ) +
                '</a>. The path may be empty or new.</div>';
            return;
        }
        var grid = document.createElement( 'div' );
        grid.className = 'fpc-nominate-samples-grid';
        samples.forEach( function ( s ) {
            var a = document.createElement( 'a' );
            a.href = s.url;
            a.target = '_blank';
            a.rel = 'noopener';
            a.className = 'fpc-nominate-samples-thumb';
            a.title = s.title.replace( /^File:/, '' );
            var img = document.createElement( 'img' );
            img.src = s.thumb;
            img.loading = 'lazy';
            img.alt = '';
            a.appendChild( img );
            grid.appendChild( a );
        } );
        container.appendChild( grid );
        var meta = document.createElement( 'div' );
        meta.className = 'fpc-nominate-samples-meta';
        meta.innerHTML = 'Showing ' + samples.length + ' image' + ( samples.length === 1 ? '' : 's' ) +
            ' in <a href="' + escapeAttr( hrefPath ) + '" target="_blank">' + escapeAttr( labelPath ) + '</a>.';
        container.appendChild( meta );
    }

    // Fetch short Wikidata descriptions for a batch of taxon / topic names so
    // the tree browser can show "order of mammals" under "Carnivora", etc.
    // Resolves via the English Wikipedia sitelink, then reads the Wikidata
    // description for the en language. CORS-enabled, so we hit wikidata.org
    // directly from the script.
    var fpgDescCache = {};
    function fetchTaxonDescriptions( names ) {
        var titles = names.map( function ( n ) { return n.split( '/' ).pop(); } );
        var uncached = titles.filter( function ( t ) { return !( t in fpgDescCache ); } );
        if ( !uncached.length ) {
            var hit = {};
            titles.forEach( function ( t ) { hit[ t ] = fpgDescCache[ t ]; } );
            return Promise.resolve( hit );
        }
        var url = 'https://www.wikidata.org/w/api.php?' + new URLSearchParams( {
            action: 'wbgetentities',
            sites: 'enwiki',
            titles: uncached.join( '|' ),
            props: 'descriptions',
            languages: 'en',
            format: 'json',
            origin: '*'
        } ).toString();
        return fetch( url ).then( function ( r ) { return r.json(); } ).then( function ( d ) {
            var entities = d && d.entities || {};
            Object.keys( entities ).forEach( function ( q ) {
                var ent = entities[ q ];
                var label = ent.sitelinks && ent.sitelinks.enwiki && ent.sitelinks.enwiki.title;
                var desc = ent.descriptions && ent.descriptions.en && ent.descriptions.en.value;
                if ( label && desc ) fpgDescCache[ label ] = desc;
            } );
            // Cache misses as empty string so we don't refetch.
            uncached.forEach( function ( t ) {
                if ( !( t in fpgDescCache ) ) fpgDescCache[ t ] = '';
            } );
            var out = {};
            titles.forEach( function ( t ) { out[ t ] = fpgDescCache[ t ]; } );
            return out;
        } ).catch( function () {
            // Cache misses so we don't keep retrying a broken endpoint.
            uncached.forEach( function ( t ) { fpgDescCache[ t ] = ''; } );
            var out = {};
            titles.forEach( function ( t ) { out[ t ] = ''; } );
            return out;
        } );
    }

    // ─── The gallery the nomination dialog offers ───────────────────────────
    //
    // Measured on 2026-12-09 against the 524 pictures promoted from September
    // to November 2026: the gallery the dialog used to fill in was the right
    // one, or one above it, for half of them and a wrong one for 45%. Two
    // causes made most of the wrong ones. When the file's own categories
    // named no gallery, it climbed up to three levels of parent categories
    // and took the first gallery name found anywhere in them, where general
    // words wait ("Objects" in "Deep-sky objects", "People", "Transport").
    // And of two galleries with one name it took the shorter path, so every
    // church went to Places/Interiors/Religious buildings and a façade to
    // Non-photographic media/Exteriors.
    //
    // Now each of the file's categories says what it is about (its subject:
    // "Churches in Paris" is about churches), and so does the file name; a
    // category that names nothing is followed up to its parents, whose word
    // counts for less the higher it is found. The picture's own clues then
    // settle inside or outside, photograph or painting, and the area with
    // the most said for it wins. A living thing's line is followed up to its
    // order, as the old walk did, and a gallery with a page for the country
    // or family the categories name is given as that page.
    //
    // The right gallery or one above it, then and now: for those 524, 49%
    // then and 78% now, a wrong one 45% then and 19% now. For the 499
    // promoted from June to August 2026, 54% and 78%, wrong 37% and 18%;
    // their failures were looked at for the last rules. For the 448 promoted
    // from March to May 2026, which no rule had been written against, 52%
    // and 69%, wrong 42% and 28%. The few rules then added for what those
    // showed wrong (Münster the city, chess sets, the Library of Congress's
    // cartoons, a painting named with its maker) made it 73% and 24%.

    // Text as the word lists below read it: lower case, without accents,
    // every run of other characters made one space, and a space at each end,
    // so that " word " is a whole word.
    var FPG_LETTERS = { 'ß': 'ss', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ł': 'l', 'đ': 'd', 'ı': 'i', 'þ': 'th', 'ð': 'd' };
    function fpgFold( s ) {
        s = String( s || '' ).toLowerCase().replace( /[ßøæœłđıþð]/g, function ( c ) { return FPG_LETTERS[ c ]; } );
        if ( s.normalize ) s = s.normalize( 'NFD' ).replace( /[\u0300-\u036f]/g, '' );
        return ' ' + s.replace( /[^a-z0-9\u0400-\u04ff]+/g, ' ' ).trim() + ' ';
    }

    // Which words name which gallery. A category's subject is read against
    // them, the word nearest its end deciding, as English names the thing
    // last ("Granite sculptures" are sculptures, a "Capitoline temple" a
    // temple); the file name is read for all of them. The words of other
    // languages are there mostly for file names. Flags:
    //   g  a general word, worth half: "buildings" or "landscapes" beside a
    //      word naming the kind of building or landscape;
    //   n  paintings, drawings, maps and the like: counted only when the
    //      picture is one;
    //   o  old photographs.
    var FPG_LIVING_RE = /^(?:Animals|Plants|Fungi|Other lifeforms)(?:\/|$)/;
    var FPG_RULES = [
        // Places
        [ 'Places/Architecture/Religious buildings', 'churche?s?|chapels?|cathedrals?|basilicas?|mosques?|masjids?|synagogues?|temples?|monaster(?:y|ies)|abbeys?|prior(?:y|ies)|convents?|minsters?|shrines?|pagodas?|stupas?|gompas?|gurdwaras?|mandirs?|mausole(?:um|ums|a)|imamzadehs?|zaouias?|zawiyas?|kirk|kerke?n?|kirke|kyrka|[a-z]*kirchen?|[a-z]*kapellen?|dom|duomo|[a-z]+er munster|munster (?:st|sankt|unserer)|eglises?|chapelles?|cathedrales?|basiliques?|abbayes?|mosquees?|iglesias?|capillas?|catedral(?:es)?|mezquitas?|monasterios?|chiesa|chiese|cappell[ae]|cattedrale|abbazia|monastero|moschea|igrejas?|capelas?|mosteiros?|kosciol|kostel|klasztor|klooster|kloster|crkva|црква|цркви|церковь|церкви|храм|собор|манастир|монастырь|мечеть|джамия|camii|houses? of worship|places? of worship|bell towers?|belfr(?:y|ies)|campaniles?|minarets?|cloisters?' ],
        [ 'Places/Architecture/Castles and fortifications', 'manege militaire|armou?r(?:y|ies)|arsenals?|barracks|kasernen?|casernes?|castles?|fortress(?:es)?|forts?|fortifications?|citadels?|city walls?|town walls?|defensive walls?|ramparts?|bastions?|strongholds?|kasbahs?|alcazabas?|alcazars?|ksars?|burg|burgen|burgruinen?|festungs?|festungen|kastells?|zitadellen?|chateau|chateaux|castillos?|castell|castello|castelli|castelo|fortalezas?|zamek|zamki|hrad|hrady|kremlin|крепость|крепост|замок|hadrian s wall|great wall' ],
        [ 'Places/Architecture/Palaces', 'palaces?|palais|palacios?|palazz[oi]|palast|palaste|residenz|residencia|дворец|дворцы|sarays?|sarayi' ],
        [ 'Places/Architecture/Palaces', 'schloss|schlosser', 'g' ],
        [ 'Places/Architecture/Bridges', 'bridges?|viaducts?|aqueducts?|footbridges?|[a-z]*brucken?|ponts?|puentes?|ponti|ponte|мост|мосты|kopru|koprusu' ],
        [ 'Places/Architecture/Towers', 'towers?|[a-z]*turme?|torres?|lighthouses?|leuchtturme?|phares?|faros?|vuurtorens?|башня|башни|kulesi' ],
        [ 'Places/Architecture/Cityscapes', 'cityscapes?|skylines?|townscapes?|old towns?|old city|historic (?:centre|center|district|quarter)s?|city (?:centre|center)s?|downtown|streets?|strassen?|gassen?|rues?|calles?|ruas?|alleys?|alleyways?|squares?|plazas?|piazzas?|rooftops?|roofscapes?|urban landscapes?|street scenes?|slums?|favelas?|shanty ?towns?|informal settlements?' ],
        [ 'Places/Architecture/Exteriors', 'houses?|villas?|mansions?|manors?|manor houses?|city halls?|town halls?|[a-z]*haus|[a-z]*hauser|pavilions?|cenotaphs?|obelisks?|maisons?|casas?|cottages?|farmhouses?|barns?|windmills?|watermills?|skyscrapers?|high rises?|highrises?|tower blocks?|apartment buildings?|residential buildings?|office buildings?|куќа|куќи|кућа|capitoline temples?|capitol temples?|roman temples?|greek temples?|ancient temples?|temple ruins?|forums?|roman basilicas?|amphitheat(?:re|er)s?|archaeological sites?|archeological sites?|sites? archeologiques?|ruins|ruines|ruinen' ],
        [ 'Places/Architecture/Exteriors', 'buildings?|architecture|structures?|monuments?|memorials?|exteriors?|halls?|gebaude|edificios?|здание|hotels?|theat(?:re|er)s?|opera houses?|schools?|universit(?:y|ies)|hospitals?', 'g' ],
        [ 'Places/Interiors', 'interiors?|dining rooms?|living rooms?|drawing rooms?|bedrooms?|kitchens?|bathrooms?|throne rooms?|music rooms?|banquet halls?|reception rooms?|ballrooms?|corridors?|lobb(?:y|ies)|cisterns?|salons?|reading rooms?|librar(?:y|ies)(?! of congress)|bibliotheks?|bibliotheque|biblioteca|galerie|galleria|galerias|passages?' ],
        [ 'Places/Architecture/Transport', '(?:train|railway|rail|bus|metro|subway|underground|tram) stations?|stations?|bahnhofe?|hauptbahnhofe?|bahnhofsgebaude|gares?|estaciones?|estacion|stazioni|stazione|estacao|airports?|flughafen|aeroports?|aeropuertos?|terminals?|harbou?rs?|ports?|marinas?|piers?|jett(?:y|ies)|docks?|quays?|wharfs?|wharves|canals?|locks?|railway lines?|railway tracks?|level crossings?|signal boxes?|anlegers?|ostanleger' ],
        [ 'Places/Architecture/Transport', 'railways?|railroads?|eisenbahnstrecken?|bahnstrecken?', 'g' ],
        [ 'Places/Roads', 'roads?|highways?|motorways?|freeways?|autobahns?|expressways?|trails?|paths?|footpaths?|hiking trails?|avenues?|alleen?|allees?|serpentines?|hairpin bends?|carreteras?|estradas?|strade|tunnels?|roadways?|lanes?' ],
        [ 'Places/Industry', 'industr(?:y|ies|ial)|factor(?:y|ies)|power (?:plants?|stations?)|nuclear power|wind turbines?|wind farms?|wind parks?|windparks?|windpark|solar (?:parks?|farms?|panels?)|dams?|mines?|mining|quarr(?:y|ies)|steinbruche?|blast furnaces?|hochofen|ironworks|steelworks|steel mills?|refiner(?:y|ies)|oil rigs?|oil platforms?|factory chimneys?|freestanding chimneys?|cooling towers?|gasometers?|cranes?|shipyards?|warehouses?|kraftwerke?|zechen?|bergwerke?|рудник|рудници|fabriken?|usines?|fabricas?|fabbrica|sinter plants?|pylons?|power lines?|transmission towers?' ],
        [ 'Places/Natural', 'landscapes?|scenery|nature|mountains?|mountain ranges?|peaks?|summits?|hills?|valleys?|canyons?|gorges?|cliffs?|crags?|rock formations?|fjords?|glaciers?|volcano(?:es|s)?|craters?|calderas?|lava|lava fields?|volcanic fields?|ice ?fields?|snow ?fields?|boulder fields?|mount|mt|mont|monte|caves?|caverns?|deserts?|dunes?|forests?|woods|woodlands?|jungles?|rainforests?|meadows?|grasslands?|prairies?|steppes?|wetlands?|marsh(?:es)?|swamps?|bogs?|moors?|heaths?|heathlands?|tundras?|beaches?|coasts?|coastlines?|shores?|seashores?|seascapes?|bays?|capes?|headlands?|peninsulas?|islands?|isles?|islets?|archipelagos?|atolls?|reefs?|lagoons?|seas?|oceans?|lakes?|ponds?|lochs?|rivers?|streams?|creeks?|brooks?|waterfalls?|falls|cascades?|rapids?|springs?|estuar(?:y|ies)|deltas?|wilderness|waterbodies|water bodies|plains?|plateaus?|massifs?|ridges?|mountain passes?|alps|berge?|gebirge|lacs?|lagos?|lago|playas?|plages?|spiaggia|praias?|prainhas?|strand|озеро|горы|гора|река', 'g' ],
        [ 'Places/Natural', 'national parks?|nationalparks?|nationalpark|provincial parks?|state parks?|regional parks?|nature reserves?|nature parks?|naturparks?|naturschutzgebiete?|biosphere reserves?|biospharenreservats?|protected areas?|geoparks?|wildlife reserves?|tiger reserves?|game reserves?|wildlife sanctuar(?:y|ies)' ],
        [ 'Places/Gardens', 'gardens?|garten|jardins?|jardines|jardin|giardin[oi]|jardim|botanical gardens?|botanic gardens?|arboret(?:um|ums|a)|parks?|park benches?|parkland|schlossgarten|schlosspark|hofgarten|kurpark|stadtpark|flower beds?|topiar(?:y|ies)|greenhouses?|glasshouses?|orangeries?|garden ponds?' ],
        [ 'Places/Agriculture', 'agricultur(?:e|al)|agricultural (?:fields?|land|landscapes?)|farms?|farmland|farmyards?|(?:carrot|wheat|rice|tea|rapeseed|canola|lavender|sunflower|corn|maize|barley|rye|oat|potato|cabbage|tulip|poppy|cotton|hop|sugarcane|flax) (?:fields?|plantations?)|plantations?|vineyards?|orchards?|crops?|harvests?|harvesting|haystacks?|hay bales?|straw bales?|terraced fields?|rice terraces?|paddy fields?|paddies|tea gardens?|pastures?|grazing|beekeeping|apiar(?:y|ies)|beehives?' ],
        [ 'Places/Agriculture', 'fields?|champs?|campos?|felder|feld', 'g' ],
        [ 'Places/Cemeteries', 'cemeter(?:y|ies)|graveyards?|churchyards?|necropol(?:is|es|ises)|necropoles?|tombs?|graves?|gravestones?|tombstones?|headstones?|burial grounds?|friedhofe?|cimetieres?|cementerios?|cimiteri|cimitero|кладбище|гробишта' ],
        [ 'Places/Satellite images', 'satellite (?:images?|imagery|photos?|photographs?|views?|pictures?)|from space|earth from space|full disk earth|full earth|photos? of earth|images? of earth|meteosat|landsat|sentinel 2|himawari' ],
        // Objects
        [ 'Objects/Architectural elements', 'doors?|doorways?|windows?|portals?|gates?|gateways?|columns?|capitals?|pillars?|arches|arch|archways?|balcon(?:y|ies)|balustrades?|railings?|stairs?|staircases?|stairways?|facades?|fassaden?|walls?|tiles?|tile panels?|azulejos?|fretwork|stucco|mouldings?|moldings?|cornices?|friezes?|gargoyles?|spires?|pinnacles?|roofs?|floors?|pavements?|tympan(?:a|ums?)|rose windows?|trifora|bifora|niches?|architectural elements?|architectural details?|ornaments?|ornamentation|tracery|keystones?|corbels?|chimneys?|porches?|porticos?|porticoes|loggias?|shutters?|door knockers?|house numbers?|[a-z]*fenster|portale|portali|portails?|portadas?' ],
        [ 'Objects/Sculptures', 'sculptures?|statues?|statuettes?|reliefs?|high reliefs?|bas reliefs?|busts?|figurines?|carvings?|skulpturen?|statuen|esculturas?|sculture|estatuas?|statua|скульптуры?|статуя|статуи|gable stones?' ],
        [ 'Objects/Vehicles/Rail vehicles', 'trains?|locomotives?|railcars?|rail vehicles?|rolling stock|multiple units?|trams?|tramcars?|streetcars?|trolleys?|railway (?:coaches|carriages|cars|wagons)|passenger cars?|wagons?|steam locomotives?|dampflok[a-z]*|lokomotiven?|zuge|triebwagen|shinkansen|heritage railways?|museum railways?|museumsbahnen?|museumseisenbahnen?|steam railways?|dampfbahnen?|dampfeisenbahnen?' ],
        [ 'Objects/Vehicles/Rail vehicles', 'rail transport', 'g' ],
        [ 'Objects/Vehicles/Water transport', 'ships?|boats?|sailboats?|sailing ships?|yachts?|ferr(?:y|ies)|ferryboats?|steamships?|steamboats?|steamers?|vessels?|watercraft|gondolas?|tugboats?|barges?|submarines?|cruisers?|warships?|frigates?|schiffe?|bateaux?|barcos?|dragon boats?|junks?|dhows?|feluccas?' ],
        [ 'Objects/Vehicles/Water transport', 'canoes?|kayaks?', 'g' ],
        [ 'Objects/Vehicles/Air transport', 'smoke trails?|contrails?|vapou?r trails?|aircraft|aircrafts|airplanes?|aeroplanes?|airliners?|jets?|helicopters?|gliders?|airships?|hot air balloons?|flugzeuge?|avions?|aviones?|aerei' ],
        [ 'Objects/Vehicles/Land vehicles', 'cars?|automobiles?|trucks?|lorr(?:y|ies)|buses|bus|motorcycles?|motorbikes?|bicycles?|tractors?|minivans?|campervans?|camper vans?|jeeps?|taxis?|autos?|carriages?|vehicles?' ],
        [ 'Objects/Geology and chemistry', 'minerals?|mineral specimens?|crystals?|gemstones?|gems?|geology|geological|chemistry|chemicals?|chemical (?:elements?|compounds?|reactions?)|rock samples?|outcrops?|meteorites?|sulfates?|sulphates?|sulfides?|oxides?|cathodes?|anodes?|electrodes?|precipitates?|nucleation|birefringence|thin sections?' ],
        [ 'Objects/Geology and chemistry', 'slates?|schists?|basalts?|quartz|calcite|pyrite|fluorite|amethysts?|agates?|geodes?', 'g' ],
        [ 'Objects/Monetary items', 'coins?|banknotes?|bank notes?|currenc(?:y|ies)|money|medals?|medallions?|postage stamps?' ],
        [ 'Objects', 'knives|knife|kitchen knives|swords?|daggers?|clocks?|jewel(?:le)?ry|vases?|pottery|porcelain|helmets?|armou?rs?|goldhut|golden hats?|crowns?|chalices?|reliquar(?:y|ies)|incense|incense sticks?|telephones?|payphones?|phone booths?|telephone booths?|telephone boxes?|orelhoes|orelhao|miniaturenpark|miniature parks?|model railways?|scale models?|chess|chess pieces?|chess sets?|chessboards?|chess boards?|board games?|playing cards|dice|dominoes|mahjong|monstrances?|ciboria|ciborium|thuribles?|censers?|crosiers?|pipe organs?|church organs?|organs?|orgeln?|harmoniums?' ],
        [ 'Objects', 'objects?|artefacts?|artifacts?|tools?|instruments?|clocks?|watches?|jewel(?:le)?ry|jewels?|weapons?|swords?|guns?|firearms?|armou?rs?|helmets?|shields?|toys?|dolls?|vases?|pottery|ceramics?|porcelain|jugs?|bowls?|cups?|glassware|lamps?|candles?|matches|lanterns?|bells?|textiles?|carpets?|rugs?|clothing|costumes?|dresses?|hats?|shoes?|masks?|books?|furniture|chairs?|padlocks?|keys?|machines?|machinery|engines?|telescopes?|cameras?|bottles?|flags?|crowns?|miniatures?|miniature parks?|luggage|bags?|suitcases?|bag tags?|armbands?', 'g' ],
        // Living things. Their orders and families are found by name too,
        // from the galleries themselves (fpgIndex).
        [ 'Animals/Birds', 'birds?|aves|owls?|raptors?|eagles?|hawks?|falcons?|kites?|vultures?|parrots?|songbirds?|hummingbirds?|finches?|waterfowl|ducks?|geese|swans?|gulls?|herons?|egrets?|storks?|seabirds?|shorebirds?|waders?|pigeons?|doves?|woodpeckers?|kingfishers?|penguins?|vogel|oiseaux|accipitriformes|anseriformes|apodiformes|bucerotiformes|caprimulgiformes|charadriiformes|ciconiiformes|columbiformes|coraciiformes|cuculiformes|falconiformes|galliformes|gaviiformes|gruiformes|passeriformes|pelecaniformes|phoenicopteriformes|piciformes|podicipediformes|procellariiformes|psittaciformes|sphenisciformes|strigiformes|suliformes|trogoniformes|otidiformes|struthioniformes' ],
        [ 'Animals/Mammals/Carnivora', 'carnivora|cats?|kittens?|dogs?|puppies|wolves|wolf|foxes|fox|bears?|lions?|tigers?|leopards?|jaguars?|cheetahs?|lynx(?:es)?|otters?|badgers?|seals?|sea lions?|weasels?|martens?|raccoons?|hyenas?|mongooses?|felidae|canidae|ursidae|mustelidae|pinnipedia' ],
        [ 'Animals/Mammals/Artiodactyla', 'artiodactyla|deer|elk|moose|cattle|cows?|bulls?|oxen|sheep|goats?|pigs?|boars?|camels?|giraffes?|hippopotamus(?:es)?|antelopes?|gazelles?|bison|buffalo(?:es)?|yaks?|ibex(?:es)?|chamois|reindeer|alpacas?|llamas?|cervidae|bovidae|suidae|camelidae' ],
        [ 'Animals/Mammals/Primates', 'primates?|monkeys?|apes?|macaques?|lemurs?|gorillas?|chimpanzees?|orangutans?|baboons?' ],
        [ 'Animals/Mammals', 'mammals?|mammalia|cetaceans?|whales?|dolphins?|rodents?|squirrels?|mice|rats?|bats?|elephants?|horses?|ponies|donkeys?|rhinos?|rhinoceros(?:es)?|zebras?|kangaroos?|wallabies|wombats?|koalas?|hedgehogs?|rabbits?|hares?|perissodactyla|rodentia|chiroptera|lagomorpha|eulipotyphla|cetacea|proboscidea|diprotodontia|marsupials?' ],
        [ 'Animals/Reptiles', 'reptiles?|reptilia|snakes?|lizards?|turtles?|tortoises?|crocodiles?|alligators?|geckos?|iguanas?|chameleons?|vipers?|monitors?|monitor lizards?|varanus|squamata|serpentes|testudines|crocodilia' ],
        [ 'Animals/Amphibians', 'amphibians?|amphibia|frogs?|toads?|salamanders?|newts?|anura|caudata|urodela' ],
        [ 'Animals/Fish', 'fish|fishes|sharks?|seahorses?|eels?|cichlids?|trout|salmon|carps?|actinopterygii|chondrichthyes|teleostei' ],
        [ 'Animals/Arthropods/Lepidoptera', 'lepidoptera|butterfl(?:y|ies)|moths?|caterpillars?' ],
        [ 'Animals/Arthropods/Odonata', 'odonata|dragonfl(?:y|ies)|damselfl(?:y|ies)' ],
        [ 'Animals/Birds/Coraciiformes', 'bee eaters?|beeeaters?|hoopoes?|motmots?' ],
        [ 'Animals/Arthropods/Hymenoptera', 'hymenoptera|bees?|bumblebees?|wasps?|ants?|hornets?' ],
        [ 'Animals/Arthropods/Diptera', 'diptera|flies|hoverfl(?:y|ies)|mosquito(?:es)?' ],
        [ 'Animals/Arthropods/Arachnida', 'arachnida|arachnids?|spiders?|scorpions?|ticks?|mites?|araneae|opiliones' ],
        [ 'Animals/Arthropods', 'arthropods?|arthropoda|insects?|insecta|beetles?|longhorns?|ladybirds?|ladybugs?|grasshoppers?|crickets?|cicadas?|crustaceans?|crustacea|crabs?|lobsters?|shrimps?|prawns?|millipedes?|centipedes?|coleoptera|hemiptera|orthoptera|mantodea|neuroptera|trichoptera|ephemeroptera|decapoda|isopoda|myriapoda' ],
        [ 'Animals/Shells', 'shells|seashells?' ],
        [ 'Animals/Bones and fossils', 'fossils?|bones|skeletons?|skulls?' ],
        [ 'Animals', 'animals?|animalia|fauna|wildlife|molluscs?|mollusks?|mollusca|snails?|slugs?|octopus(?:es)?|squids?|cuttlefish|nudibranchs?|jellyfish|medusae?|cnidarians?|cnidaria|corals?|sea anemones?|starfish|sea stars?|echinoderms?|sea urchins?|worms?|[a-z]+idae|[a-z]+inae', 'g' ],
        [ 'Animals', 'zoos?|zoologico|zoological gardens?|zoological parks?|zoologischer garten|tierpark|safari parks?|wildlife parks?|aquariums?' ],
        [ 'Plants/Rosales', 'rosales|rosaceae|roses?|rosa|apples?|cherr(?:y|ies)|cotoneasters?|hawthorns?|strawberr(?:y|ies)|rowans?|elms?|ulmaceae|nettles?|urticaceae|figs?|moraceae' ],
        [ 'Plants/Asterales', 'asterales|asteraceae|asters?|daisies|daisy|sunflowers?|dandelions?|thistles?|chamomile|campanulaceae|bellflowers?' ],
        [ 'Plants/Asparagales', 'asparagales|orchids?|orchidaceae|iris(?:es)?|iridaceae|asparagaceae|amaryllidaceae|agaves?|daffodils?|narcissus|hyacinths?|alliums?' ],
        [ 'Plants/Fagales', 'fagales|fagaceae|betulaceae|juglandaceae|oaks?|quercus|beech(?:es)?|fagus|birch(?:es)?|betula|alders?|alnus|hazels?|corylus|hornbeams?|carpinus|walnuts?|juglans|chestnuts?|castanea' ],
        [ 'Plants/Ranunculales', 'ranunculales|ranunculaceae|papaveraceae|berberidaceae|buttercups?|ranunculus|popp(?:y|ies)|papaver|anemones?|clematis|aquilegia|columbines?|hellebores?|berberis|barberr(?:y|ies)' ],
        [ 'Plants', 'plants?|plantae|flora|flowers?|blossoms?|trees?|shrubs?|bushes|herbs?|grass|grasses|ferns?|mosses?|cacti|cactus|succulents?|leaves|leaf|foliage|fruits?|berries|seeds?|bark|botanic|botanical|[a-z]+aceae|pinales|lamiales|gentianales|ericales|caryophyllales|malvales|sapindales|fabales|myrtales|poales|liliales|alismatales|saxifragales|apiales|dipsacales|solanales|boraginales|brassicales|malpighiales|cornales|vitales|arecales', 'g' ],
        [ 'Fungi', 'fungi|fungus|mushrooms?|toadstools?|agaricales|boletales|russulales|polyporales|pezizales|helotiales|hymenochaetales|cantharellales|basidiomycota|ascomycota|agaricomycetes|lecanorales|lichens?|slime moulds?|slime molds?|myxomycetes|myxogastria|pilze|champignons|hongos|funghi|grzyby|грибы' ],
        // Sky, weather, people and the rest
        [ 'Astronomy', 'astronom(?:y|ical)|astrophotograph(?:y|s)|deep sky(?: objects?)?|nebula[es]?|galax(?:y|ies)|star clusters?|globular clusters?|open clusters?|star fields?|stars|star trails?|milky way|messier(?: [0-9]+)?|ngc [0-9]+|ic [0-9]+|sh2 [0-9]+|sharpless [0-9]+|andromeda(?: galaxy)?|pleiades|comets?|planets?|jupiter|saturn|eclipses?|solar eclipses?|lunar eclipses?|sunspots?|solar prominences?|meteors?|meteor showers?|night sk(?:y|ies)|zodiacal light|cometary globules?' ],
        [ 'Astronomy', 'moons?|lunar|full moon', 'g' ],
        [ 'Space exploration', 'space exploration|spacecraft|space shuttles?|sts [0-9]+|iss|international space station|astronauts?|cosmonauts?|spacewalks?|rockets?|rocket launches?|space probes?|soyuz|space stations?|astronaut photography|spacehab' ],
        [ 'Natural phenomena', 'natural phenomena|solar storms?|geomagnetic storms?|lightning|lightnings|rainbows?|halos?|sun dogs?|auroras?|aurora borealis|aurora australis|northern lights|polar lights|zorza polarna|polarlicht|nordlicht|eruptions?|volcanic eruptions?|lava flows?|lava fountains?|lava lakes?|geysers?|snowflakes?|snow crystals?|ice crystals?|hoarfrost|icicles?|crepuscular rays|sunbeams?|light rays|mirages?|fata morgana|sea foam|whirlpools?|tornado(?:es)?|waterspouts?|frost flowers?|bioluminescence|noctilucent clouds|fogbows?|light pillars?' ],
        [ 'Natural phenomena/Weather', 'weather|fog|foggy|mist|misty|cloudscapes?|storms?|storm clouds?|thunderstorms?|rain|snowfall|snowstorms?|blizzards?|hail|sea of clouds|inversions?|nebel|nebelfall|brouillard|niebla|nebbia|туман|clouds', 'g' ],
        [ 'People/Work', 'workers?|at work|occupations?|professions?|fishermen|fishers|farmers|craftsm[ae]n|artisans?|blacksmiths?|potters?|weavers?|vendors?|sellers?|merchants?|police officers?|policemen|police|firefighters?|soldiers?|military personnel|guards?|musicians?|singers?|vocalists?|performers?|dancers?|actors?|actresses?|concerts?|live performances?|porters?|miners|construction workers?|labou?rers?|nurses?|doctors?|chefs?|cooks?' ],
        [ 'People/Portrait', 'portraits?|portrait photographs?|headshots?|self portraits?|selfies?' ],
        [ 'People', 'people|persons?|men|women|woman|children|child|kids|boys?|girls?|bab(?:y|ies)|crowds?|pilgrims?|tourists?|human behaviou?r|humans?|faces?|families|elderly|teenagers?|couples?|child behaviou?r|[0-9]+ (?:men|women|people|persons|children)', 'g' ],
        [ 'People', 'carnivals?|festivals?|parades?|processions?|celebrations?|ceremon(?:y|ies)|weddings?|rituals?|pilgrimages?|protests?|demonstrations?|hajj|umrah|red carpets?|turquoise carpets?' ],
        [ 'People', 'births|deaths' ],
        [ 'Sports', 'sports?|athletes?|athletics|football|soccer|basketball|tennis|skiers?|ski jumping|snowboard(?:ing|ers?)|surfers?|swimmers?|olympics?|olympic games|marathons?|motorsports?|motocross|enduro|enduro riders?|rall(?:y|ies)|equestrian(?:ism)?|horse racing|climbers?|regattas?|golf|rugby|hockey|ice hockey|volleyball|handball|boxing|wrestling|judo|karate|fencing|gymnastics|figure skating|skateboarding|grand prix|grand national' ],
        [ 'Sports', 'cycling|skiing|surfing|swimming|races?|racing|climbing|rowing|skating', 'g' ],
        [ 'Food and drink', 'food|foods|dishes|cuisine|meals?|desserts?|cakes?|pastr(?:y|ies)|breads?|cheeses?|sweets|candies|chocolates?|beverages?|drinks?|beers?|coffee|honey|comb honey|honeycombs?|spices?|sushi|soups?|salads?|sandwiches?|cocktails?|wines?' ],
        [ 'Historical', 'historical (?:photographs?|images?|photos?)|historic photographs?|old photographs?|vintage photographs?|archival photographs?|daguerreotypes?|ambrotypes?|tintypes?|albumen prints?|glass plate negatives?|lantern slides?|restorations|restored photographs?', 'o' ],
        // Pictures that are not photographs
        [ 'Non-photographic media/Computer-generated', 'fractals?|fractal art|mandelbrot(?: sets?)?|mandelbulb(?:er)?|julia sets?|menger sponges?|renders?|renderings?|computer generated|cgi|3d (?:renders?|models?|graphics)|ray tracing|povray|orbit traps?', 'n' ],
        [ 'Non-photographic media/Maps', 'maps|map of|maps of|atlas(?:es)?|cartograph(?:y|ic)|globes?', 'n' ],
        [ 'Non-photographic media/Science', 'diagrams?|charts?|graphs?|schematics?|scientific illustrations?|anatomical (?:drawings?|illustrations?)|botanical illustrations?|infographics?', 'n' ],
        [ 'Non-photographic media/Printed', 'prints?|engravings?|etchings?|lithographs?|chromolithographs?|woodcuts?|posters?|aquatints?|mezzotints?|book illustrations?|illustrations?', 'n' ],
        [ 'Non-photographic media/Religion', 'icons|iconography|saints?|madonnas?|virgin mary|annunciation|nativity|crucifixion|christ|jesus|biblical|hodegetria|theotokos|religious (?:paintings?|art)|altarpieces?|christian art|(?:hindu|buddhist|jain) (?:paintings?|art)|krishna|radha|shiva|parvati|vishnu|ganesh(?:a)?|hanuman|durga|lakshmi|buddhas?|bodhisattvas?|deit(?:y|ies)|gods|goddess(?:es)?|last supper|apostles?|angels?|prophets?|muhammad', 'n' ],
        [ 'Non-photographic media/People', 'portrait paintings?|figure paintings?|odalisques?|nudes?|genre paintings?|cartoons?|caricatures?', 'n' ],
        [ 'Non-photographic media/Exteriors', 'landscape paintings?|cityscape paintings?|seascape paintings?|paysages?|vedut[ae]', 'n' ],
        [ 'Non-photographic media/Others', 'paintings?|oil paintings?|watercolou?rs?|gouaches?|drawings?|sketch(?:es)?|pastels?|tempera|coats? of arms|heraldry|manuscripts?', 'gn' ]
    ].map( function ( r ) {
        var flags = r[ 2 ] || '';
        return { path: r[ 0 ], re: new RegExp( ' (?:' + r[ 1 ] + ')(?= )' + ( FPG_LIVING_RE.test( r[ 0 ] ) ? '(?! [0-9])' : '' ), 'g' ),
            generic: flags.indexOf( 'g' ) >= 0, npm: flags.indexOf( 'n' ) >= 0, old: flags.indexOf( 'o' ) >= 0 };
    } );

    // The rule a subject (folded) is read by, and its words in brackets:
    // a word of photographs before one of paintings, which may name a saint
    // a church is named after; a word naming a kind of thing before a
    // general one ("Rosa canina fruit" is a rose); the words in brackets
    // before the name they explain ("Aurora (ship, 1900)" is a ship); then
    // the word nearest the end, and the longer. null when there is none.
    function fpgRuleAt( text, paren ) {
        var best = null, bestKey = null;
        [ text, paren || '' ].forEach( function ( t, inParen ) {
            FPG_RULES.forEach( function ( r ) {
                var m;
                r.re.lastIndex = 0;
                while ( ( m = r.re.exec( t ) ) ) {
                    var key = [ r.npm ? 0 : 1, r.generic ? 0 : 1, inParen, m.index + m[ 0 ].length, m[ 0 ].length ];
                    var better = !bestKey;
                    for ( var i = 0; !better && i < key.length && key[ i ] >= bestKey[ i ]; i++ ) {
                        better = key[ i ] > bestKey[ i ];
                    }
                    if ( better ) {
                        best = r;
                        bestKey = key;
                    }
                }
            } );
        } );
        return best;
    }

    // Categories that say nothing about what the picture shows: who took it
    // and with what, when, how the light was, and the registers of listed
    // buildings, which take in every kind of building. They are still read
    // for clues of inside or outside (fpgEvidence).
    var FPG_SKIP_RE = /^(?:Quality images|Valued images|Featured pictures|Pictures of the day|Media |Photographs (?:taken|by)|Photographs of .+ by |Photos (?:by|from)|Pictures by|Images (?:by|with|from)|Files (?:by|from|with)|Taken with|Created with|Uploaded|Self-published|Supported by|CC[- ]|GFDL|User |Wiki Loves|Wikiexpedition|Image sources|Location |Lens |Time [0-9]|Focus[- ]stacked|Stitched|HDR images|High dynamic range|Long exposure photography|Minimalist photographs|Symmetry|Hot and cold colou?rs|Meme templates|(?:Blue|Clear|Cloudy) sky|Clouds (?:and blue sky|at sunset|at sunrise|in|of|over) |(?:Golden|Blue) hour|(?:Sunsets?|Sunrises?|Afterglow|Dusk|Dawn|Twilight|Nights?|Mornings?|Evenings?)(?: (?:in|of|at|over)\b|$)|Cultural heritage monuments|Monuments historiques|Listed buildings|Rijksmonument|Baudenkm|Kulturdenkm|National Register of Historic Places|Heritage sites|World Heritage|(?:January|February|March|April|May|June|July|August|September|October|November|December) [0-9]{4}\b(?!.*\b(?:solar|lunar|geomagnetic|eclipses?|storms?|auroras?|floods?|eruptions?|earthquakes?|tornado(?:es)?|hurricanes?|meteors?|comets?)\b)|.+ as prey$|.+ in (?:art|heraldry)$|[0-9]{4} in |[0-9]{4}s? (?:aerial )?(?:photographs|photos|images)\b)/i;

    // How a category frames what it is about. "Views from X" are views of
    // what lies around X; "views of X", or "Black and white photographs of
    // X", are about X; "Interior of X" is about X seen from inside.
    var FPG_VIEW_FROM_RE = /^(?:panoramic\s+)?(?:views?|panoramas?|vistas?)\s+from\s+/i;
    var FPG_VIEW_RE = /^(?:general\s+|panoramic\s+|aerial\s+|annotated\s+)?(?:(?:views?|panoramas?|vistas?|aerial\s+photographs?)\s+of|panoramics?\s+(?:of|in))\s+/i;
    var FPG_FRAME_RE = /^(?:(?:black[- ]and[- ]white|colou?r|night|aerial|front|frontal|rear|back|side|lateral|left|right|top|bottom|three[- ]quarter|contre[- ]jour|backlit|silhouetted|snowy|misty|foggy|water|photographic|annotated|underwater|infrared|panoramic|monochrome|historical|historic|old|vintage|close-up|macro|bokeh|long[- ]exposure|minimalist|high[- ]speed|amateur|general|winter|summer|autumn|spring|microscopic|microscope|electron\s+microscope|scanning\s+electron\s+microscope|dark[- ]field|bright[- ]field|polari[sz]ed\s+light|ultraviolet|uv)\s+)*(?:(?:photographs?|photos?|pictures?|images?|views?|scans?|details?|close-ups?|panoramas?|vistas?|silhouettes?|reflections?|shadows?|focus[- ]stacking\s+images?)\s+(?:of|showing|taken\s+(?:in|at))|panoramics?\s+(?:of|in))\s+(?:the\s+)?/i;
    var FPG_SIDE_RE = /^(?:interiors?|exteriors?|insides?|inside\s+views?|facades?|façades?|details?)\s*(?:of|in|,)\s+(?:the\s+)?/i;
    var FPG_TAIL_RE = /\s+(?:in|of|by|at|from|on|near|with|for|during|photographed|taken|seen|viewed|under|over|along|between|around|across|to|after|before|since|as)\s+.*$|\s+(?:eating|feeding|hunting|catching|carrying|attacking|swimming|flying|mating|sleeping|resting|perching|sitting|standing|walking|running|nesting|singing|calling|preening|grooming|drinking|bathing|foraging|grazing|landing|descending|ascending|climbing|wearing|holding|playing)\b.*$|\s+[-–—]\s+.*$|\s*[,:;/].*$/i;

    /**
     * What a category is about: its subject, folded (fpgFold), with any words
     * in brackets apart ("Italie (ship, 1908)" is a ship).
     *
     * @param {string} cat Without "Category:"
     * @return {Object} { text, paren, view, from }
     */
    function fpgSubject( cat ) {
        // A few phrases whose "of" is not where the subject ends.
        var s = String( cat || '' ).trim().replace( /\bat work\b/i, 'workers' )
            .replace( /\b(?:house|place)s? of worship\b/ig, 'temples' ).replace( /\bbod(?:y|ies) of water\b/ig, 'waterbodies' )
            .replace( /\bred bull\b/ig, 'Redbull' );
        // Brackets are set aside and kept only if they follow the subject
        // itself: in "Flight of the Red Arrows (BAE Hawk)" they do not.
        var parens = [];
        s = s.replace( /\s*\(([^()]*)\)/g, function ( m, inner ) {
            parens.push( inner );
            return ' \u0001' + ( parens.length - 1 ) + '\u0001 ';
        } ).replace( /\s+/g, ' ' ).trim();
        var from = FPG_VIEW_FROM_RE.test( s );
        var view = FPG_VIEW_RE.test( s );
        s = s.replace( FPG_VIEW_FROM_RE, '' ).replace( FPG_FRAME_RE, '' ).replace( FPG_SIDE_RE, '' ).replace( FPG_TAIL_RE, '' ).trim();
        var paren = '';
        s = s.replace( /\s*\u0001([0-9]+)\u0001/g, function ( m, i ) {
            paren += ' ' + parens[ +i ];
            return '';
        } );
        return { text: fpgFold( s ), paren: fpgFold( paren ), view: view, from: from };
    }

    // The gallery a category names, or null. viewOf: the category was a
    // place's view ("Views of Martigny") and this is one of its parents, so a
    // town or city in it makes the picture a cityscape.
    var FPG_RAIL_CLASS_RE = /\b(?:class|baureihe|reeks|řada)\s+(?:[a-z]{1,3}\s?)?[0-9]{2,}|\b[0-9]{2,}\s+class\b/i;
    var FPG_SETTLEMENT_RE = / (?:cities|city|towns?|villages?|municipalit(?:y|ies)|communes?|populated places|settlements?|neighbou?rhoods?|boroughs?|suburbs?|old towns?)(?= )/;
    function fpgCategoryHit( cat, index, viewOf ) {
        if ( FPG_SKIP_RE.test( cat ) ) return null;
        // A locomotive's or a train's class, whatever it is named after
        // ("GWR 4073 Class 4079 Pendennis Castle").
        if ( FPG_RAIL_CLASS_RE.test( cat ) ) return { path: 'Objects/Vehicles/Rail vehicles', generic: false };
        var sub = fpgSubject( cat );
        if ( sub.from ) {
            // A view from a place: a landscape if the place is a natural one.
            var fromRule = fpgRuleAt( sub.text, sub.paren );
            return { path: fromRule && /^Places\/Natural/.test( fromRule.path ) ? 'Places/Natural' : 'Places/Architecture/Cityscapes', generic: true };
        }
        var living = index.living[ sub.text.trim() ];
        if ( living ) return { path: living, generic: /^(?:Animals|Plants)$/.test( living ), living: true, taxon: true };
        var r = fpgRuleAt( sub.text, sub.paren );
        // A person's trade in brackets says who, not what the picture shows:
        // "Aidan (singer)".
        if ( r && r.path === 'People/Work' && !fpgRuleAt( sub.text, '' ) ) return { path: 'People', generic: false };
        if ( !r && viewOf && FPG_SETTLEMENT_RE.test( fpgFold( cat ) ) ) {
            return { path: 'Places/Architecture/Cityscapes', generic: false };
        }
        if ( !r ) return null;
        return { path: r.path, generic: r.generic, npm: r.npm, old: r.old, living: FPG_LIVING_RE.test( r.path ) };
    }

    // What the file name and every category of the file, the skipped ones
    // too, say about the picture itself rather than its subject.
    var FPG_INSIDE_RE = / (?:(?!gibraltar)[a-z]*altar(?:s|e|es)?|[a-z]*kanzel|[a-z]*orgel|interiors?|inside|indoors?|interieurs?|interno|interni|innen[a-z]*|naves?|aisles?|chancels?|choirs?|choeurs?|chor|presbyter(?:y|ies)|altars?|altare|autels?|hochaltar|altarpieces?|retables?|reredos|crypts?|cryptes?|krypta|cripta|pulpits?|kanzel|pews?|organs?|orgel|orgues?|organo|iconostas[ie]s|иконостас|mihrabs?|minbars?|chandeliers?|stoups?|ceilings?|vaults?|vaulting|vaulted|gewolbe|voutes?|bovedas?|volta|volte|decke|decken[a-z]*|plafonds?|soffitt[oi]|techos?|cupolas?|cupulas?|coupoles?|kuppel[a-z]*|dachstuhl|trusses|frescoe?s?|fresken|mosaics?|mosaik[a-z]*|mosaiques?|stained glass|vitraux|vitrail|vidrieras?|vetrat[ae]|kirchenschiff|langhaus|saal|[a-z]+saal|salles?|rooms?|corridors?|staircases?|cellarium|cisterns?|pavimentos?|floors?|fussboden)(?= )/g;
    var FPG_CEILING_RE = / (?:ceilings?|vaults?|vaulting|vaulted|gewolbe|voutes?|bovedas?|volta|volte|decke|decken[a-z]*|plafonds?|soffitt[oi]|techos?|cupolas?|cupulas?|coupoles?|kuppel[a-z]*|domes?|dachstuhl|trusses)(?= )/g;
    var FPG_OUTSIDE_RE = / (?:exteriors?|exterieurs?|aussen[a-z]*|facades?|fassaden?|fachadas?|facciat[ae]|gevels?|blue sky|clouds?|sunsets?|sunrises?|dusk|dawn|blue hour|golden hour|night|nights|illuminated|aerial|panoramas?|skylines?|views of|general views?|bell towers?|towers?|spires?|roofs?|brick buildings?|snow|trees?|gardens?|(?:west|east|north|south|front|side|rear) (?:views?|sides?|facades?)|seen from)(?= )/g;
    var FPG_NONPHOTO_RE = / (?:(?:paintings?|drawings?|engravings?|etchings?|lithographs?|woodcuts?|watercolou?rs?|gouaches?|prints|illustrations?|sketches|pastels) (?:by|from|in the|in)|[0-9]{4} (?:paintings|drawings|engravings|prints)|(?:portrait|landscape|figure|genre|oil|history|religious|marine|still life|pointillistic|impressionist|post impressionist|expressionist|baroque|renaissance) paintings?|oil on (?:canvas|panel|wood)|fractal art|fractals?|mandelbrot|mandelbulb[a-z]*|julia sets?|computer generated|3d renders?|renderings? of|maps of|cartography|diagrams? of|google art project|cartoons?|caricatures?)(?= )/;
    var FPG_OLD_RE = / (?:historical (?:photographs?|images?|photos?)|historic photographs?|old photographs?|vintage photographs?|archival photographs?|daguerreotypes?|ambrotypes?|tintypes?|albumen prints?|glass plate negatives?|lantern slides?|restorations|restored photographs?|retouched photographs?|colori[sz]ed (?:photographs?|portraits?|portrait photographs?)|sepia photographs?|photographs distributed by|associated press|1[89][0-9]{2}s? photographs?|in the 19th century|19th century photographs?|lccn[0-9]*|gallica|btv1b[0-9a-z]*|dpla|nadar|mathew brady|farm security administration)(?= )/;

    // A category dating the picture before 1980: "June 1944 in Normandy".
    var FPG_OLD_DATE_RE = /^(?:(?:January|February|March|April|May|June|July|August|September|October|November|December) )?(?:18[0-9]{2}|19[0-7][0-9])s?(?:\s+in\s|:|\s.*\bphotographs?\b|\s.*\bphotos?\b)/;
    function fpgCount( re, text ) {
        return ( text.match( re ) || [] ).length;
    }

    /**
     * The picture's own clues: seen from inside, looking up at a ceiling, a
     * painting or other picture that is not a photograph, an old photograph.
     *
     * @param {string} titleCore The file name without namespace or extension
     * @param {string[]} cats
     * @param {boolean} vector An SVG
     * @return {Object} { inside, ceiling, nonPhoto, old, century }
     */
    var FPG_BY_MAKER_RE = / by [A-Z\u00C0-\u024F]/;
    var FPG_SCULPTURE_RE = / (?:sculptures?|statues?|statuettes?|reliefs?|busts?|figurines?|carvings?|skulpturen?|marble|bronze)(?= )/;
    function fpgEvidence( titleCore, cats, vector ) {
        var text = fpgFold( titleCore + ' | ' + ( cats || [] ).join( ' | ' ) );
        var inside = fpgCount( FPG_INSIDE_RE, text ) > fpgCount( FPG_OUTSIDE_RE, text );
        var old = FPG_OLD_RE.test( text ) || /(?:^|[^0-9])18[0-9]0s(?![0-9])/.test( titleCore ) ||
            ( cats || [] ).some( function ( c ) { return FPG_OLD_DATE_RE.test( c ); } );
        var artwork = !FPG_SCULPTURE_RE.test( text ) && ( cats || [] ).some( function ( c ) {
            if ( !FPG_BY_MAKER_RE.test( c ) ) return false;
            var sub = fpgSubject( c ), r = fpgRuleAt( sub.text, sub.paren );
            return !!( r && r.npm );
        } );
        var year = old && /(?:^|[^0-9])(1[89])[0-9]{2}(?![0-9])/.exec( titleCore + ' ' + ( cats || [] ).join( ' ' ) );
        return {
            inside: inside,
            ceiling: inside && fpgCount( FPG_CEILING_RE, text ) > 0,
            nonPhoto: !!vector || artwork || FPG_NONPHOTO_RE.test( text ),
            old: old,
            century: year ? year[ 1 ] + '00s' : ''
        };
    }

    // The gallery a vote goes to once the clues are known; null when the
    // picture cannot be in it.
    function fpgRoute( path, ev ) {
        var religious = /^Places\/(?:Architecture|Interiors)\/Religious buildings(?:\/|$)/.test( path );
        if ( ev.nonPhoto ) {
            if ( /^Non-photographic media(?:\/|$)/.test( path ) ) return path;
            if ( /^(?:People|Sports)(?:\/|$)/.test( path ) ) return 'Non-photographic media/People';
            if ( religious ) return 'Non-photographic media/Religion';
            if ( /^Places(?:\/|$)/.test( path ) ) return 'Non-photographic media/Exteriors';
            return 'Non-photographic media/Others';
        }
        if ( ev.old ) {
            return /^People(?:\/|$)/.test( path ) ? 'Historical/People' : 'Historical' + ( ev.century ? '/' + ev.century : '' );
        }
        if ( religious ) {
            if ( !ev.inside ) return 'Places/Architecture/Religious buildings';
            return ev.ceiling ? 'Places/Interiors/Religious buildings/Ceilings' : 'Places/Interiors/Religious buildings';
        }
        if ( ev.inside && /^Places\/Architecture\/(?:Exteriors|Palaces|Castles and fortifications)$/.test( path ) ) {
            // A hall's painted ceiling is an architectural element; the
            // Ceilings gallery is a church's.
            return ev.ceiling ? 'Objects/Architectural elements' : 'Places/Interiors';
        }
        return path;
    }

    var FPG_BW_RE = /^(?:Black[- ]and[- ]white|Monochrome|B&W) (?:photographs|photos|images|photography)\b/i;
    var FPG_DEPTH_WEIGHT = [ 1, 0.5, 0.3, 0.2 ];
    var FPG_MIN_SCORE = 0.25;

    /**
     * The gallery for a picture, from what its categories were found to say.
     *
     * Pure, so it can be tested. Each category gave the galleries it names
     * (fpgWalk): one of the file's own counts 1, one found above it 0.5, 0.3
     * or 0.2 by how far above, a general word half that, and a living
     * thing's order or family 1 wherever it was found, taxonomy being
     * reliable that far; shared among the galleries the categories found
     * name, by how many name each, and up to twice as much when many agree.
     * The file name's words share 0.6, or 0.3
     * when they come after its subject ("in …"). The clues move or
     * drop the votes (fpgRoute); the area with most wins, animals counting
     * half again when a category names one, and plants in a garden; within
     * it, the gallery whose line gathered most; and if that gallery has a
     * page for a country or family named in the categories or the file
     * name, that page.
     *
     * @param {string} fileTitle
     * @param {string[]} cats The file's categories, without "Category:"
     * @param {Object} walk From fpgWalk: { origins: [ { hits, depth } ], names }
     * @param {Object} index From fpgIndex
     * @return {string|null}
     */
    function pickFpGallery( fileTitle, cats, walk, index ) {
        var core = String( fileTitle || '' ).replace( /_/g, ' ' ).replace( /^(?:File|Image):/i, '' ).replace( /\.[a-z0-9]{2,5}$/i, '' );
        var ev = fpgEvidence( core, cats, /\.svg$/i.test( fileTitle || '' ) );
        var score = {}, order = [], animal = false, plant = false;
        function vote( hit, w ) {
            if ( hit.npm && !ev.nonPhoto ) return;
            var path = fpgRoute( hit.path, ev );
            if ( !path ) return;
            if ( !Object.prototype.hasOwnProperty.call( score, path ) ) {
                score[ path ] = 0;
                order.push( path );
            }
            score[ path ] += w * ( hit.generic ? 0.5 : 1 );
            if ( hit.taxon && !hit.generic && /^Animals\//.test( path ) ) animal = true;
            if ( hit.living && !hit.generic && /^Plants\//.test( path ) ) plant = true;
        }
        // Categories with the same general subject ("Trees in Dülmen",
        // "Trees in cemeteries") count less each time it is repeated.
        var generic = {};
        ( walk.origins || [] ).forEach( function ( o ) {
            if ( !o.hits || !o.hits.length ) return;
            // Shared by how many of the categories found say each gallery,
            // and up to twice as much when many agree.
            var count = {}, distinct = [];
            o.hits.forEach( function ( h ) {
                if ( !count[ h.path ] ) {
                    count[ h.path ] = 0;
                    distinct.push( h );
                }
                count[ h.path ]++;
            } );
            distinct.forEach( function ( h ) {
                var n = count[ h.path ];
                var w = ( h.living ? 1 : FPG_DEPTH_WEIGHT[ o.depth ] || 0.1 ) * n / o.hits.length * Math.min( 2, 1 + 0.1 * ( n - 1 ) );
                if ( h.generic && o.key ) {
                    var k = h.path + '|' + o.key;
                    generic[ k ] = ( generic[ k ] || 0 ) + 1;
                    w /= generic[ k ];
                }
                vote( h, w );
            } );
        } );
        // Black and white photographs often go to their own gallery.
        var bw = ( cats || [] ).filter( function ( c ) { return FPG_BW_RE.test( c ); } ).length;
        if ( bw ) vote( { path: 'Photo techniques/Black and White', generic: false }, 0.8 * bw );
        // The file name's words: those of its subject share 0.6, the others
        // ("… in Jardin botanique Roger-Van den Hende") 0.3.
        var titleText = fpgFold( core );
        var framed = core.replace( FPG_FRAME_RE, '' ).replace( FPG_SIDE_RE, '' );
        var subjectPart = framed.replace( FPG_TAIL_RE, '' );
        var parts = [ fpgFold( subjectPart ), fpgFold( framed.slice( subjectPart.length ) ) ], named = [ [], [] ];
        parts.forEach( function ( text, i ) {
            FPG_RULES.forEach( function ( r ) {
                r.re.lastIndex = 0;
                if ( r.re.test( text ) && named[ 0 ].indexOf( r ) < 0 && named[ i ].indexOf( r ) < 0 ) named[ i ].push( r );
            } );
        } );
        named.forEach( function ( list, i ) {
            list.forEach( function ( r ) {
                vote( { path: r.path, generic: r.generic, npm: r.npm }, ( i ? 0.3 : 0.6 ) / list.length );
            } );
        } );
        var area = {}, top = null;
        order.forEach( function ( p ) {
            var t = p.split( '/' )[ 0 ];
            area[ t ] = ( area[ t ] || 0 ) + score[ p ];
        } );
        // An animal a category names is the picture's subject more often
        // than the plant, park or lake it was photographed in.
        if ( animal ) area.Animals *= 1.5;
        // So is a plant photographed in a garden.
        if ( plant && score[ 'Places/Gardens' ] ) area.Plants *= 1.5;
        Object.keys( area ).forEach( function ( t ) {
            if ( !top || area[ t ] > area[ top ] ) top = t;
        } );
        if ( !top || area[ top ] < FPG_MIN_SCORE ) return null;
        var best = null, bestSupport = -1;
        order.forEach( function ( p ) {
            if ( p.split( '/' )[ 0 ] !== top ) return;
            var support = 0;
            order.forEach( function ( q ) {
                if ( p === q || p.indexOf( q + '/' ) === 0 ) support += score[ q ];
            } );
            if ( support > bestSupport + 1e-9 ||
                Math.abs( support - bestSupport ) < 1e-9 && p.split( '/' ).length > best.split( '/' ).length ) {
                best = p;
                bestSupport = support;
            }
        } );
        return fpgDescend( best, walk.names || {}, titleText, index );
    }

    // <path>, or the page below it for the country or family the categories
    // and file name name most, when they name one more than any other.
    function fpgDescend( path, names, titleText, index ) {
        var kids = index.children[ path ] || [];
        if ( kids.length ) {
            var texts = [ { t: titleText, w: 1 } ];
            Object.keys( names ).forEach( function ( n ) {
                if ( names[ n ] <= 1 ) texts.push( { t: fpgFold( n ), w: names[ n ] === 0 ? 1 : 0.5 } );
            } );
            var bestKid = null, bestScore = 0, second = 0;
            kids.forEach( function ( k ) {
                var key = fpgFold( k.split( '/' ).pop() ), s = 0;
                texts.forEach( function ( x ) {
                    if ( x.t.indexOf( key ) >= 0 ) s += x.w;
                } );
                if ( s > bestScore ) {
                    second = bestScore;
                    bestScore = s;
                    bestKid = k;
                } else if ( s > second ) {
                    second = s;
                }
            } );
            if ( bestKid && bestScore >= 1 && bestScore > second ) path = bestKid;
        }
        // Only a gallery page that is there: an icon map path may have none.
        while ( path && index.hasPages && !index.pages[ path ] ) {
            path = path.indexOf( '/' ) > 0 ? path.replace( /\/[^/]*$/, '' ) : null;
        }
        return path;
    }

    /**
     * What the galleries are: the icon map's paths and the gallery pages,
     * the living ones by name (fpgCategoryHit), and each one's pages below.
     *
     * @param {Object} iconMap From loadFpgIconMap
     * @param {string[]} pages From loadFpgPages, paths below Commons:Featured pictures/
     * @return {Object} { living, children, pages, hasPages }
     */
    function fpgIndex( iconMap, pages ) {
        var tops = {}, known = {}, index = { living: {}, children: {}, pages: {}, hasPages: false };
        Object.keys( iconMap || {} ).forEach( function ( p ) {
            tops[ p.split( '/' )[ 0 ] ] = true;
            known[ p ] = true;
        } );
        ( pages || [] ).forEach( function ( p ) {
            // Galleries only: not the chronological lists, translations,
            // statistics or the odd file-named page.
            if ( !tops[ p.split( '/' )[ 0 ] ] || /[:.]|sandbox/i.test( p ) ) return;
            known[ p ] = true;
            index.pages[ p ] = true;
            index.hasPages = true;
        } );
        Object.keys( known ).forEach( function ( p ) {
            var leaf = p.split( '/' ).pop();
            if ( FPG_LIVING_RE.test( p ) && !/^In their habitats$/i.test( leaf ) ) {
                var key = fpgFold( leaf ).trim();
                if ( !index.living[ key ] || index.living[ key ].length > p.length ) index.living[ key ] = p;
            }
            var parent = p.replace( /\/[^/]*$/, '' );
            if ( parent !== p && index.pages[ p ] ) ( index.children[ parent ] = index.children[ parent ] || [] ).push( p );
        } );
        return index;
    }

    // Every gallery page below Commons:Featured pictures/, as paths below it;
    // redirects left out. Asked once a session.
    var fpgPagesPromise = null;
    function loadFpgPages( api ) {
        if ( fpgPagesPromise ) return fpgPagesPromise;
        var out = [];
        function step( cont, round ) {
            var params = { action: 'query', list: 'allpages', apprefix: 'Featured pictures/', apnamespace: 4,
                apfilterredir: 'nonredirects', aplimit: 500, format: 'json', formatversion: 2 };
            if ( cont ) params.apcontinue = cont;
            return api.get( params ).then( function ( res ) {
                ( ( res && res.query && res.query.allpages ) || [] ).forEach( function ( p ) {
                    out.push( String( p.title || '' ).replace( /^Commons:Featured pictures\//, '' ) );
                } );
                var next = res && res.continue && res.continue.apcontinue;
                return next && round < 4 ? step( next, round + 1 ) : out;
            } );
        }
        fpgPagesPromise = step( '', 0 ).catch( function () {
            fpgPagesPromise = null;
            return [];
        } );
        return fpgPagesPromise;
    }

    // The visible parents of each of <titles> (category names without
    // "Category:"), fifty names to a request, each request read to its end.
    function fetchParentMap( titles, api ) {
        var out = {}, batches = [];
        titles.forEach( function ( t ) { out[ t ] = []; } );
        for ( var i = 0; i < titles.length; i += 50 ) batches.push( titles.slice( i, i + 50 ) );
        return Promise.all( batches.map( function ( batch ) {
            var byTitle = {};
            batch.forEach( function ( t ) { byTitle[ 'Category:' + t ] = t; } );
            function step( cont, round ) {
                var params = { action: 'query', titles: Object.keys( byTitle ).join( '|' ), prop: 'categories',
                    cllimit: 'max', clshow: '!hidden', format: 'json', formatversion: 2 };
                if ( cont ) params.clcontinue = cont;
                return api.get( params ).then( function ( res ) {
                    var norm = {};
                    ( ( res && res.query && res.query.normalized ) || [] ).forEach( function ( n ) { norm[ n.to ] = n.from; } );
                    ( ( res && res.query && res.query.pages ) || [] ).forEach( function ( p ) {
                        var t = byTitle[ norm[ p.title ] || p.title ];
                        if ( !t ) return;
                        ( p.categories || [] ).forEach( function ( c ) {
                            out[ t ].push( String( c.title || '' ).replace( /^Category:/, '' ) );
                        } );
                    } );
                    var next = res && res.continue && res.continue.clcontinue;
                    return next && round < 4 ? step( next, round + 1 ) : null;
                } );
            }
            return step( '', 0 ).catch( function () {} );
        } ) ).then( function () { return out; } );
    }

    var FPG_SEARCH_DEPTH = 3; // how far up a category that names nothing is followed
    var FPG_TAXON_DEPTH = 5; // how far up a species is followed to its order
    var FPG_LEVEL_TITLES = 150; // categories asked about at each level, three requests
    // A taxon's category: "Mareca strepera", "Anatidae", "Arenaria (bird)".
    var FPG_TAXON_RE = /^[A-Z][a-z]+(?: [a-z]+){0,2}(?: \([^()]+\))?$/;

    /**
     * What each of the file's categories names, found by following it up.
     *
     * A category that names a gallery is done with, unless it is a living
     * thing's, which is followed up through the taxa above it to the order
     * or family that has a gallery of its own. One that names nothing is
     * followed up to three levels. All of the file's categories' parents
     * are read, for the countries in them (fpgDescend).
     *
     * @param {string[]} cats
     * @param {Object} index From fpgIndex
     * @param {Object} api
     * @return {Promise<Object>} { origins: [ { cat, hits, depth } ], names: { name: depth } }
     */
    function fpgWalk( cats, index, api ) {
        var names = {};
        var origins = ( cats || [] ).filter( function ( c ) {
            names[ c ] = 0;
            return !FPG_SKIP_RE.test( c );
        } ).map( function ( c ) {
            var sub = fpgSubject( c );
            return { cat: c, key: sub.text.trim(), open: [ c ], seen: {}, hits: null, depth: 0, view: sub.view };
        } );
        function level( depth ) {
            var grow = [];
            origins.forEach( function ( o ) {
                var found = [];
                o.open.forEach( function ( t ) {
                    if ( o.seen[ t ] ) return;
                    o.seen[ t ] = true;
                    var hit = fpgCategoryHit( t, index, depth > 0 && o.view );
                    if ( hit ) found.push( hit );
                } );
                if ( !o.hits ) {
                    if ( found.length ) {
                        o.hits = found;
                        o.depth = depth;
                    }
                } else if ( o.hits.length === 1 && o.hits[ 0 ].living ) {
                    found.forEach( function ( h ) {
                        if ( h.path.indexOf( o.hits[ 0 ].path + '/' ) === 0 ) o.hits = [ h ];
                    } );
                }
                var h0 = o.hits && o.hits.length === 1 && o.hits[ 0 ];
                if ( !o.hits ) {
                    o.expand = depth < FPG_SEARCH_DEPTH ? o.open : [];
                } else if ( h0 && h0.living && index.children[ h0.path ] && depth < FPG_TAXON_DEPTH ) {
                    o.expand = o.open.filter( function ( t ) { return FPG_TAXON_RE.test( t ); } );
                } else {
                    o.expand = [];
                }
                o.expand.forEach( function ( t ) {
                    if ( grow.indexOf( t ) < 0 ) grow.push( t );
                } );
            } );
            if ( depth === 0 ) {
                Object.keys( names ).forEach( function ( c ) {
                    if ( grow.indexOf( c ) < 0 ) grow.push( c );
                } );
            }
            grow = grow.slice( 0, FPG_LEVEL_TITLES );
            if ( !grow.length ) return Promise.resolve();
            return fetchParentMap( grow, api ).then( function ( parentsOf ) {
                var more = false;
                Object.keys( parentsOf ).forEach( function ( t ) {
                    parentsOf[ t ].forEach( function ( p ) {
                        if ( !( p in names ) ) names[ p ] = depth + 1;
                    } );
                } );
                origins.forEach( function ( o ) {
                    var next = [];
                    o.expand.forEach( function ( t ) {
                        ( parentsOf[ t ] || [] ).forEach( function ( p ) {
                            if ( !o.seen[ p ] && next.indexOf( p ) < 0 ) next.push( p );
                        } );
                    } );
                    o.open = next;
                    if ( next.length ) more = true;
                } );
                return more ? level( depth + 1 ) : null;
            } );
        }
        return level( 0 ).then( function () {
            return { origins: origins, names: names };
        } );
    }

    /**
     * The gallery to fill in for a picture, or null to leave the field empty.
     *
     * @param {string} fileTitle
     * @param {string[]} cats The file's visible categories, without "Category:"
     * @param {Object} iconMap From loadFpgIconMap
     * @param {Object} api
     * @return {Promise<string|null>}
     */
    function suggestFpGallery( fileTitle, cats, iconMap, api ) {
        return loadFpgPages( api ).then( function ( pages ) {
            var index = fpgIndex( iconMap, pages );
            return fpgWalk( cats || [], index, api ).then( function ( walk ) {
                return pickFpGallery( fileTitle, cats || [], walk, index );
            } );
        } ).catch( function ( err ) {
            try { console.warn( '[commons-nominator] gallery suggestion failed:', err ); } catch ( e ) {}
            return null;
        } );
    }

    // The Featured pictures galleries one level below <prefix> (empty for the
    // top) and the sections of the gallery page at <prefix>, for the tree
    // browser below.
    //
    // Redirects are left out: they are other names for a gallery, not
    // galleries. Listed, they showed as rows of their own beside the gallery
    // they lead to: "Architecute" beside "Architecture", "satelite images"
    // beside "Satellite images", "objects" beside "Objects", and "Rocks and
    // Minerals" with "Rocks and minerals". On 2026-12-09 nine of the 358 pages
    // under Commons:Featured pictures/ were redirects, and the user reported
    // the dialog's list showing rows twice.
    function fetchGalleryLevel( prefix, api ) {
        var PREFIX = 'Featured pictures/';
        var FULL_PREFIX = 'Commons:' + PREFIX;
        // Two concurrent calls: (1) child pages under this prefix via
        // allpages, (2) sections of the page AT this prefix (if it exists)
        // via parse, only meaningful when prefix is non-empty.
        var fullPrefix = FULL_PREFIX + ( prefix ? prefix + '/' : '' );
        var childrenP = api.get( {
            action: 'query',
            list: 'allpages',
            apprefix: PREFIX + ( prefix ? prefix + '/' : '' ),
            apnamespace: 4,
            apfilterredir: 'nonredirects',
            aplimit: 500,
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var pages = ( res && res.query && res.query.allpages ) || [];
            // Reduce to immediate-child segments only (Plants/Asterales,
            // not Plants/Asterales/Subfamily/etc.). Strip the FULL_PREFIX
            // and our current sub-prefix, then keep what comes before the
            // next "/".
            var seen = {};
            var children = [];
            // 2-3 letter all-lowercase segments are ISO-639 language codes
            // (de, es, fr, ja, ru, zh-…) for translated gallery indexes
            // maintained by each language community, NOT nomination
            // targets. Filter them out at the root level so the user
            // sees content galleries (Plants, Animals, …) only. Deeper
            // levels keep all children, they're already content paths.
            var isRoot = !prefix;
            var LANG_CODE_RE = /^[a-z]{2,3}(?:-[a-z0-9]+)?$/;
            // Skip subpages that aren\'t real gallery destinations:
            //   • File:<name>.<ext>  → someone created a subpage shaped
            //     like a file ref under Commons:Featured pictures/;
            //     selecting one as a gallery would write a broken link.
            //   • Image:<name>       → legacy alias for File:.
            //   • <name>.<ext>       → filename-shaped leaf with a media
            //     extension (jpg, png, …) but no namespace.
            //   • Talk pages / candidate-list maintenance subpages.
            var NON_GALLERY_RE = /^(?:File|Image|Talk|Special|Category|User|Media|MediaWiki):/i;
            var MEDIA_LIKE_RE = /\.(?:jpg|jpeg|png|gif|svg|tif|tiff|webp|ogv|webm|pdf|djvu)$/i;
            pages.forEach( function ( p ) {
                var rest = ( p.title || '' ).slice( fullPrefix.length );
                if ( !rest ) return;
                var nextSeg = rest.split( '/' )[ 0 ];
                if ( !nextSeg || seen[ nextSeg ] ) return;
                if ( isRoot && LANG_CODE_RE.test( nextSeg ) ) return;
                if ( NON_GALLERY_RE.test( nextSeg ) ) return;
                if ( MEDIA_LIKE_RE.test( nextSeg ) ) return;
                seen[ nextSeg ] = true;
                children.push( ( prefix ? prefix + '/' : '' ) + nextSeg );
            } );
            children.sort();
            return children;
        } );
        var sectionsP = prefix ? api.get( {
            action: 'parse',
            page: FULL_PREFIX + prefix,
            prop: 'sections',
            format: 'json', formatversion: 2
        } ).then( function ( res ) {
            var secs = ( res && res.parse && res.parse.sections ) || [];
            // sec.line may contain HTML (bold, italics, links). Strip tags
            // for display. Filter out "Gallery of <page>", that's the
            // page-level boilerplate heading, not a useful subsection
            // anchor (selecting it is equivalent to picking the page
            // without an anchor at all).
            var pageName = prefix.split( '/' ).pop();
            var redundantRe = new RegExp( '^\\s*Gallery of\\s+' + pageName.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ) + '\\s*$', 'i' );
            // A heading can come more than once on a page. A gallery link
            // reaches only the first of them, as its anchor is the heading's
            // text, and that is what FPCBot looks for too: each is listed
            // once.
            var seenSection = {};
            // Include headings up to level 3 (=== Subfamily : … ===) so
            // taxonomically-deeper FP galleries (Plants/Asterales has
            // Order > Family > Subfamily) are reachable. Level 4+ tends
            // to be noise (image counts, etc.) and is left out.
            return secs.filter( function ( s ) {
                var lvl = parseInt( s.level, 10 );
                return ( lvl >= 1 && lvl <= 3 );
            } )
                .map( function ( s ) {
                    // Many FP gallery section headings render with a U+00A0
                    // non-breaking space (e.g. \"Subfamily : Foo\") which
                    // looks identical to a regular space on screen but
                    // would never match if the user typed a normal space
                    // into the gallery input. Normalize to plain spaces so
                    // both display and the committed anchor are consistent.
                    var raw = String( s.line || s.anchor || '' )
                        .replace( /<[^>]+>/g, '' )
                        .replace( / /g, ' ' )
                        .trim();
                    return raw;
                } )
                .filter( function ( t ) {
                    if ( !t || redundantRe.test( t ) || seenSection[ t ] ) return false;
                    seenSection[ t ] = true;
                    return true;
                } );
        } ).catch( function () { return []; } ) : Promise.resolve( [] );
        return Promise.all( [ childrenP, sectionsP ] ).then( function ( r ) {
            return { children: r[ 0 ], sections: r[ 1 ] };
        } );
    }

    // Tree browser for the Featured pictures gallery hierarchy. Drills into
    // Commons:Featured pictures/<X>/<Y>/… one level at a time, then offers
    // section anchors of the final page so the picked path lands directly on
    // the relevant subsection. allpages results are cached per-prefix so
    // repeat navigations don't re-hit the API.
    function setupGalleryTreeBrowser( tree, suggest, input, api, onNavigate ) {
        var cache = {}; // prefix -> { children: [paths], sections: [titles] }
        var current = ''; // empty = root (under Commons:Featured pictures/)
        var iconMap = null;
        var iconMapResolving = false;

        // Initial position: parent of the pre-filled suggestion so the user
        // sees siblings, most useful entry point. Empty input → root.
        var startPath = ( input.value || '' ).split( '#' )[ 0 ].replace( /\/$/, '' );
        if ( startPath && startPath.indexOf( '/' ) >= 0 ) {
            startPath = startPath.slice( 0, startPath.lastIndexOf( '/' ) );
        } else {
            startPath = '';
        }
        navigate( startPath );
        // Initial samples preview should reflect the pre-filled value (input)
        // if any, otherwise the start path the tree opens at.
        if ( onNavigate ) onNavigate( ( input.value || '' ).split( '#' )[ 0 ] || startPath );
        // Icon-map fetch in parallel; re-renders the current level when ready.
        iconMapResolving = true;
        loadFpgIconMap( api ).then( function ( m ) {
            iconMap = m;
            if ( cache[ current ] ) renderLevel( current, cache[ current ] );
        } );

        function navigate( prefix ) {
            current = prefix;
            tree.innerHTML = '<div class="fpc-nominate-gallery-tree-loading">Loading…</div>';
            // Tell the host (right column) about the new level so it can
            // refresh its samples panel even though the input hasn\'t changed.
            if ( onNavigate ) onNavigate( prefix );
            fetchLevel( prefix ).then( function ( data ) {
                if ( current !== prefix ) return; // user navigated away
                renderLevel( prefix, data );
            } ).catch( function () {
                tree.innerHTML = '<div class="fpc-nominate-gallery-tree-empty">Could not load, try again.</div>';
            } );
        }

        function fetchLevel( prefix ) {
            if ( cache[ prefix ] ) return Promise.resolve( cache[ prefix ] );
            return fetchGalleryLevel( prefix, api ).then( function ( data ) {
                cache[ prefix ] = data;
                return data;
            } );
        }

        function renderLevel( prefix, data ) {
            tree.innerHTML = '';
            // Breadcrumb. Each segment is clickable to drill back.
            var crumbs = document.createElement( 'div' );
            crumbs.className = 'fpc-nominate-gallery-tree-crumbs';
            var rootCrumb = document.createElement( 'a' );
            rootCrumb.href = '#';
            rootCrumb.textContent = 'Featured pictures';
            rootCrumb.addEventListener( 'click', function ( e ) { e.preventDefault(); navigate( '' ); } );
            crumbs.appendChild( rootCrumb );
            if ( prefix ) {
                var parts = prefix.split( '/' );
                var accum = '';
                parts.forEach( function ( p, i ) {
                    var sep = document.createElement( 'span' );
                    sep.textContent = ' / ';
                    sep.className = 'fpc-nominate-gallery-tree-sep';
                    crumbs.appendChild( sep );
                    accum = accum ? accum + '/' + p : p;
                    var a = document.createElement( 'a' );
                    a.href = '#';
                    a.textContent = p;
                    var localAccum = accum;
                    a.addEventListener( 'click', function ( e ) { e.preventDefault(); navigate( localAccum ); } );
                    crumbs.appendChild( a );
                } );
            }
            tree.appendChild( crumbs );

            // "Pick this page" shortcut when we're inside a leaf page.
            if ( prefix ) {
                var pickHere = document.createElement( 'button' );
                pickHere.type = 'button';
                pickHere.className = 'fpc-nominate-gallery-tree-pick-here';
                pickHere.textContent = '✓ Use ' + prefix + ' (no section)';
                pickHere.addEventListener( 'click', function () { commit( prefix, '' ); } );
                tree.appendChild( pickHere );
            }

            // Body: two columns (subgalleries on left, sections on right)
            // when both are present; one column otherwise.
            var body = document.createElement( 'div' );
            body.className = 'fpc-nominate-gallery-tree-body';
            tree.appendChild( body );

            if ( data.children.length ) {
                var col1 = document.createElement( 'div' );
                col1.className = 'fpc-nominate-gallery-tree-col';
                var h1 = document.createElement( 'div' );
                h1.className = 'fpc-nominate-gallery-tree-colhead';
                h1.textContent = data.children.length + ' subgallery group' + ( data.children.length > 1 ? 'ies' : '' );
                col1.appendChild( h1 );
                data.children.forEach( function ( path ) {
                    var item = document.createElement( 'div' );
                    item.className = 'fpc-nominate-gallery-tree-item';
                    var name = path.split( '/' ).pop();
                    var label = escapeAttr( name );
                    // Prefer the navbox icon from Template:Commons FP galleries,
                    // it gives a visual cue (silhouette, emoji) that matches
                    // what Commons uses elsewhere. Fallback to 📁 if no entry.
                    var icon = iconMap && iconMap[ path ];
                    var iconHtml = icon
                        ? '<img class="fpc-nominate-gallery-tree-icon" src="' +
                            escapeAttr( commonsThumbUrl( icon, 20 ) ) + '" alt="" loading="lazy">'
                        : '<span class="fpc-nominate-gallery-tree-icon-fallback">📁</span>';
                    item.innerHTML = iconHtml +
                        '<div class="fpc-nominate-gallery-tree-text">' +
                        '<div class="fpc-nominate-gallery-tree-name">' + label + '</div>' +
                        '<div class="fpc-nominate-gallery-tree-desc" data-name="' + escapeAttr( name ) + '"></div>' +
                        '</div>';
                    item.title = path;
                    item.addEventListener( 'click', function () { navigate( path ); } );
                    col1.appendChild( item );
                } );
                // Lazy-fetch one-line descriptions for every visible row in a
                // single Wikidata batch (re-used cache across navigations).
                var allNames = data.children.map( function ( p ) { return p.split( '/' ).pop(); } );
                if ( allNames.length ) {
                    fetchTaxonDescriptions( allNames ).then( function ( descMap ) {
                        col1.querySelectorAll( '.fpc-nominate-gallery-tree-desc' ).forEach( function ( el ) {
                            var n = el.getAttribute( 'data-name' );
                            var d = descMap[ n ];
                            if ( d ) el.textContent = d;
                        } );
                    } );
                }
                body.appendChild( col1 );
            }

            if ( data.sections.length ) {
                var col2 = document.createElement( 'div' );
                col2.className = 'fpc-nominate-gallery-tree-col';
                var h2 = document.createElement( 'div' );
                h2.className = 'fpc-nominate-gallery-tree-colhead';
                h2.textContent = data.sections.length + ' section' + ( data.sections.length > 1 ? 's' : '' );
                col2.appendChild( h2 );
                data.sections.forEach( function ( sec ) {
                    var item = document.createElement( 'div' );
                    item.className = 'fpc-nominate-gallery-tree-item fpc-nominate-gallery-tree-section';
                    item.innerHTML = '📑 ' + escapeAttr( sec );
                    item.title = prefix + '#' + sec;
                    item.addEventListener( 'click', function () { commit( prefix, sec ); } );
                    col2.appendChild( item );
                } );
                body.appendChild( col2 );
            }

            if ( !data.children.length && !data.sections.length ) {
                var empty = document.createElement( 'div' );
                empty.className = 'fpc-nominate-gallery-tree-empty';
                empty.textContent = 'This level has no subgalleries or sections. Use the breadcrumb to back out.';
                tree.appendChild( empty );
            }
        }

        function commit( prefix, section ) {
            input.value = section ? ( prefix + '#' + section ) : prefix;
            input.dispatchEvent( new Event( 'change' ) );
        }
    }

    // Post a courtesy notification on the uploader's User talk page (in English).
    function postTalkNotification( uploader, filePageName, fileTitle, subpageTitle, api ) {
        var section = 'Featured picture nomination of ' + fileTitle;
        var text =
            'Hi {{ping|' + uploader + '}}, just letting you know that I have nominated your image [[:' + filePageName + '|' + fileTitle + ']] ' +
            'for Featured Picture status. You can follow the discussion and (if you wish) participate at ' +
            '[[' + subpageTitle + ']]. The voting period is nine days; criticism is normal and not personal. ' +
            'Cheers, --~~~~';
        return api.postWithToken( 'csrf', {
            action: 'edit',
            title: 'User talk:' + uploader,
            section: 'new',
            sectiontitle: section,
            text: text,
            summary: 'Notifying FPC nomination of [[:' + filePageName + ']] (via [[User:Wilfredor/fpc-archiver.js|fpc-archiver]])',
            assert: 'user',
            formatversion: 2
        } );
    }

    function submitNomination( filePageName, fileTitle, user, gallery, comment, selfSupport, attribution, api ) {
        var subpageTitle = 'Commons:Featured picture candidates/' + filePageName;
        var content = buildNominationTemplate( filePageName, fileTitle, user, gallery, comment, selfSupport, attribution );
        // Re-check rule 11 HERE, not only when the dialog opened. The FP dialog
        // carries a gallery tree browser and a readiness panel, so users sit in
        // it for minutes, long enough to file another nomination from a second
        // tab, or for one to have been filed already. QIC and VIC both re-check
        // at submit; FP was the exception. A failed read rejects rather than
        // reading as "0 active nominations".
        return fetchActiveNomsByUser( user, api ).then( function ( activeNoms ) {
            var counting = nomsCountingAgainstCap( activeNoms, subpageTitle );
            if ( counting.length >= FPC_ACTIVE_CAP ) {
                throw new Error( activeNomLimitText( counting, subpageTitle ) );
            }
            return api.postWithToken( 'csrf', {
                action: 'edit',
                title: subpageTitle,
                text: content,
                summary: 'Nominating for FP (via [[User:Wilfredor/commons-nominator.js|commons-nominator]])',
                createonly: 1,
                assert: 'user',
                formatversion: 2
            } );
        } ).then( function () { return subpageTitle; } );
    }

    function addTransclusionToCandidateList( subpageTitle, api ) {
        // The candidate list explicitly asks for new noms at the TOP of the
        // section ("DO NOT ADD NEW NOMINATIONS RIGHT ABOVE THIS LINE, BUT AT
        // THE TOP OF THIS SECTION"). Appending at end was the previous
        // behaviour and put new noms below the line. Now: fetch the page,
        // insert right after the section heading. Underscores in subpageTitle
        // are normalised to spaces to match the convention used by every
        // other transclusion in the list.
        var pretty = subpageTitle.replace( /_/g, ' ' );
        var insertLine = '{{' + pretty + '}}';
        return api.get( {
            action: 'query', titles: 'Commons:Featured picture candidates/candidate list',
            prop: 'revisions', rvprop: 'content|ids|timestamp', rvslots: 'main',
            format: 'json', formatversion: 2, curtimestamp: 1
        } ).then( function ( res ) {
            var p = ( res && res.query && res.query.pages && res.query.pages[ 0 ] ) || {};
            var rev = ( p.revisions && p.revisions[ 0 ] ) || {};
            var wt = ( rev.slots && rev.slots.main && rev.slots.main.content ) || '';
            if ( !wt ) throw new Error( 'Could not read candidate list.' );
            // Idempotency: if the transclusion is already there, leave the
            // list alone (the postClose / archive flow may re-call this on
            // an already-completed run).
            // Build the dup matcher from the FULL subpage title (space/underscore
            // tolerant). The previous version tried to strip the prefix with a
            // regex that expected an escaped slash and never matched, so it
            // doubled the prefix and the idempotency check never fired.
            var dupRe = new RegExp( '\\{\\{\\s*' +
                pretty.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ).replace( /[ _]/g, '[ _]' ) +
                '\\s*\\}\\}' );
            if ( dupRe.test( wt ) ) return { skipped: true };
            // Insert immediately after the section heading "== Featured
            // picture candidates ==" so the new nom is the FIRST entry.
            var headingRe = /(== *Featured picture candidates *==\s*\n)/;
            var newText;
            if ( headingRe.test( wt ) ) {
                // Replacer function: insertLine embeds the file name, which may
                // contain "$" sequences that a replacement string would expand.
                newText = wt.replace( headingRe, function ( m, heading ) { return heading + insertLine + '\n'; } );
            } else {
                // Fallback: prepend at the very top (safer than appending at
                // the end where the "DO NOT ADD" comment lives).
                newText = insertLine + '\n' + wt;
            }
            return api.postWithToken( 'csrf', {
                action: 'edit',
                title: 'Commons:Featured picture candidates/candidate list',
                text: newText,
                summary: 'Adding [[' + pretty + ']] to candidate list ' +
                    '(via [[User:Wilfredor/commons-nominator.js|commons-nominator]])',
                // Pin the edit. Without this a nomination filed by someone else
                // between our read and this write is silently overwritten, its
                // transclusion vanishes while its subpage lives on. Every other
                // list writer here (QIC, VIC, en.wp) already pins; this was the
                // one that didn't.
                baserevid: rev.revid,
                basetimestamp: rev.timestamp,
                starttimestamp: res.curtimestamp,
                nocreate: 1,
                assert: 'user',
                formatversion: 2
            } );
        } );
    }

    function buildNominationTemplate( filePageName, fileTitle, user, gallery, comment, selfSupport, attribution ) {
        // wgPageName arrives with underscores; the canonical FPC nomination
        // template uses spaces everywhere so the heading renders as
        // \"File:Name with spaces.jpg\" rather than \"File:Name_with_…\".
        var pretty = filePageName.replace( /_/g, ' ' );
        var subpage = 'Commons:Featured picture candidates/' + pretty;
        var nineDaysSecs = 9 * 24 * 3600;
        var endTs = Math.floor( Date.now() / 1000 ) + nineDaysSecs;
        var sig = '--~~~~';
        var infoParts = [ '{{Info}}' ];
        if ( comment ) infoParts.push( comment );
        if ( attribution ) infoParts.push( attribution );
        infoParts.push( sig );
        // Standard FPC nomination format used by every other open nom (the
        // wpImageAnnotator wrapper makes the image render centred + enables
        // the image-notes gadget; without it the image floats left and the
        // page looks broken). FPVotingPeriodFlag carries the unix timestamp
        // when the 9-day voting period ends, FPCBot reads this for its
        // expiry checks.
        var lines = [];
        lines.push( '===[[:' + pretty + ']]===' );
        lines.push(
            '{{FPVotingPeriodFlag|' + endTs + '}}' +
            '<small>Voting period ends on <b>' + new Date( endTs * 1000 ).toUTCString().replace( / GMT$/, ' (UTC)' ) +
            '</b> (unless closed by the [[COM:FPC#5th-day|5th-day rule]])</small><br>' +
            "<small>Voters ''must'' check: [[COM:FN|File name]]{{·}}[[COM:IG|Quality]]{{·}}" +
            '[[Template:Information#Template parameters|Image description]]{{·}}' +
            '[[Commons:Copyright tags|License]]{{·}}[[COM:CAT#Categorization tips|Categories]] ' +
            '(what, where, who, when)</small><br>'
        );
        lines.push(
            'Visit the [[' + subpage + '|nomination page]] to add or modify ' +
            '[[Help:Gadget-ImageAnnotator|image notes]].'
        );
        lines.push( '<div class="wpImageAnnotatorEnable">' );
        lines.push(
            '<span class="wpImageAnnotatorPageName" style="display:none;">' +
            'Featured picture candidates/' + pretty + '</span>'
        );
        lines.push(
            '<span class="wpImageAnnotatorFullName" style="display:none;">' +
            subpage + '</span>'
        );
        lines.push(
            '<div class="wpImageAnnotatorFile">[[' + pretty + '|500x320px|' +
            escapeAttr( fileTitle ) + ']]</div>'
        );
        lines.push(
            '<div style="display:none;"><div><div>' +
            '<!--Dummy marker to have image notes inserted below this line-->' +
            '{{ImageNoteEnd|id=-1}}'
        );
        lines.push( '</div>' );
        lines.push( '</div>' );
        lines.push( '' );
        if ( gallery ) {
            lines.push( "*'''Gallery:''' [[Commons:Featured pictures/" + gallery + ']]' );
        } else {
            lines.push( "*'''Gallery:''' <!-- add gallery link, e.g. [[Commons:Featured pictures/Plants/Asterales#Subfamily : Asteroideae]] -->" );
        }
        lines.push( '*' + infoParts.join( ' ' ) );
        if ( selfSupport ) {
            lines.push( '*{{Support}} ' + sig );
        }
        // Trailing newline matters: when this subpage is transcluded directly
        // above the next nom on the candidate list, MediaWiki needs a hard
        // line break between Cosmos\'s last `*{{Support}} sig` line and the
        // next nom\'s `===File:…===` heading. Without it, the following
        // heading is parsed as inline content of Cosmos\'s last list item and
        // the next nom\'s title disappears from the rendered FPC page.
        return lines.join( '\n' ) + '\n';
    }

    // ─── Quality Image Candidates (QIC) ─────────────────────────────────────
    // QIC nomination = ONE gallery line under today's UTC date heading on a
    // single shared list page. Hard rule: no more than 5 images per day per
    // nominator. There is no per-nomination subpage and no open-nomination cap.

    function qicTodayHeadingText() {
        var d = new Date();
        return MONTHS[ d.getUTCMonth() ] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
    }

    // Whitespace-tolerant, line-anchored matcher for today's date heading.
    // MediaWiki does NOT normalise heading spacing, so "==June 13, 2026=="
    // and "== June 13, 2026 ==" both persist; an exact-spaced indexOf would
    // miss a hand-spaced section, return 0 noms, and let the 5/day cap be
    // silently exceeded (plus create a duplicate section). The date text is
    // letters/digits/comma/space only, so it is regex-safe verbatim.
    function qicTodayHeadingRe() {
        return new RegExp( '^==[ \\t]*' + qicTodayHeadingText() + '[ \\t]*==[ \\t]*$', 'm' );
    }

    // True if the file already has a line on the QIC candidate list (open
    // nomination or one awaiting QICbot archival).
    //
    // The namespace is OPTIONAL. The list is a gallery, where the File:
    // prefix may be left off, and five of the 644 nomination lines live on
    // 2026-08-27 were written that way. Requiring the prefix answered "not
    // nominated" for every one of them, and that is the answer that lets a
    // second nomination be posted over an open one.
    function qicAlreadyNominated( wt, filePageName ) {
        var name = filePageName.replace( /^File:/, '' );
        var esc = name.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ).replace( /[ _]/g, '[ _]' );
        var re = new RegExp(
            '\\n\\s*(?:(?:File|Image)[ _]?:[ _]?)?' + esc + '\\s*\\|\\s*\\{\\{\\s*/', 'i' );
        return re.test( '\n' + wt );
    }

    // Count the user's OWN nominations under today's (UTC) date section. Reads
    // parameter 1 (the nominator signature) only, so the user's reviews of
    // other people's nominations (which sign parameter 2) do NOT inflate the
    // count and falsely block them.
    function countQicNomsToday( wt, user ) {
        var mh = qicTodayHeadingRe().exec( wt );
        if ( !mh ) return 0;
        var rest = wt.slice( mh.index + mh[ 0 ].length );
        var nextSec = rest.search( /\n==[^=]/ );
        var section = nextSec >= 0 ? rest.slice( 0, nextSec ) : rest;
        var canon = canonUser( user );
        var count = 0;
        section.split( /\n/ ).forEach( function ( line ) {
            // Count ANY relative subpage template ({{/Nomination}}, {{/Promotion}},
            // {{/Decline}}, {{/Discuss}}, {{/Withdrawn}}, future variants…) whose
            // parameter 1 holds the user's signature. Enumerating verdict names
            // drifts: a withdrawn-but-same-day nom keeps the nominator sig in
            // param 1 and still counts toward the 5/day budget, so missing it
            // would let the user post a 6th.
            if ( !/\{\{\s*\/[A-Za-z]/.test( line ) ) return;
            var p1 = firstTemplateParam1( line );
            if ( p1 && fragmentHasUser( p1, canon ) ) count++;
        } );
        return count;
    }

    function setupQicNominateLink( api ) {
        var pageName = mw.config.get( 'wgPageName' ) || '';
        var user = mw.config.get( 'wgUserName' );
        if ( !user || !/^File:/.test( pageName ) ) return;
        var link = addFileActionLink( 'pt-qic-nominate', '🅀 Nominate for QI',
            'Nominate this file for Quality Image (max 5 per day)' );
        if ( !link ) return;
        // Soft styling hint once we know the assessment + own-work state. Grey
        // the link out when the file is already a Quality Image OR is not the
        // current user's own work (QIC is limited to your own work).
        Promise.all( [
            checkFileAssessments( pageName, api ),
            checkFileOwnWork( pageName, user, api )
        ] ).then( function ( r ) {
            var a = r[ 0 ], ow = r[ 1 ];
            var li = link.closest( 'li' ) || link;
            if ( a.isQI ) {
                li.classList.add( 'cn-already', 'cn-disabled' );
                link.setAttribute( 'aria-disabled', 'true' );
                link.title = 'Inactive, this file is already a Quality Image' +
                    ( a.qiCategory ? ' (in "' + a.qiCategory + '").' : '.' );
            } else if ( ow && ow.isOwn === false ) {
                li.classList.add( 'cn-notown', 'cn-disabled' );
                link.setAttribute( 'aria-disabled', 'true' );
                link.title = 'Inactive, Quality Image nominations are limited to your own work' +
                    ownWorkReason( ow );
            }
        } ).catch( function () {} );

        link.addEventListener( 'click', function ( e ) {
            e.preventDefault();
            // Inactive when the file is already a Quality Image, bail out BEFORE
            // any "Checking…"/network, so the link does nothing at all (like the
            // FP link, which doesn't act on already-featured files).
            if ( ( link.closest( 'li' ) || link ).classList.contains( 'cn-disabled' ) ) return;
            var old = link.textContent;
            qicNominateFile( pageName, user, api, function ( busy ) {
                link.textContent = busy ? 'Checking…' : old;
                link.style.pointerEvents = busy ? 'none' : '';
            }, function ( why ) {
                if ( why === 'already-qi' ) {
                    ( link.closest( 'li' ) || link ).classList.add( 'cn-already', 'cn-disabled' );
                }
            } );
        } );
    }

    // The QIC nomination, for any file, not just the one being looked at.
    //
    // Everything below the entry point was already written against a file name
    // rather than against wgPageName, so the only thing tying a nomination to
    // the current page was the link that started it. This is the ONE FILE
    // path, the link on a File: page; picking several on a category page goes
    // through insertQicLines, which writes them in a single edit and owns the
    // same rules for a list rather than for one.
    //
    // Every precondition is re-read from the live candidate list at the moment
    // of the click, so a caller that has been showing a stale worklist for an
    // hour cannot talk this into exceeding the cap.
    //
    // @param {string} pageName  File:Something.jpg
    // @param {string} user      the nominator
    // @param {Object} api       mw.Api
    // @param {Function} [busy]  called with true while checking, false after
    // @param {Function} [failed] called with a short reason when it will not run
    function qicNominateFile( pageName, user, api, busy, failed, onDone ) {
        function setBusy( b ) {
            if ( busy ) busy( b );
        }
        function refuse( why, message ) {
            if ( failed ) failed( why );
            if ( message ) alert( message );
        }
        setBusy( true );
        return Promise.all( [
            checkFileAssessments( pageName, api ),
            fetchPage( QIC_LIST, api ),
            checkFileOwnWork( pageName, user, api )
        ] ).then( function ( r ) {
            setBusy( false );
            var assess = r[ 0 ];
            var list = r[ 1 ];
            var ow = r[ 2 ];
            if ( assess.isQI ) {
                refuse( 'already-qi', null );
                return;
            }
            if ( ow && ow.isOwn === false ) {
                refuse( 'not-own-work',
                    'Cannot nominate for Quality Image: QIC nominations are limited to ' +
                    'your own work' + ownWorkReason( ow ) );
                return;
            }
            if ( !list || list.wt === null || list.wt === undefined ) {
                // Refusing beats guessing. Reading a failed request as "0
                // nominations today" is how the cap gets exceeded.
                refuse( 'unreadable',
                    'Cannot nominate for Quality Image: the candidate list could not be read. ' +
                    'Please try again in a moment.' );
                return;
            }
            if ( qicAlreadyNominated( list.wt, pageName ) ) {
                refuse( 'already-nominated',
                    'This file already has an open QIC nomination on the candidate list.' );
                return;
            }
            var todayCount = countQicNomsToday( list.wt, user );
            if ( todayCount >= QIC_DAILY_CAP ) {
                refuse( 'cap-reached',
                    'Cannot nominate. QIC allows no more than ' + QIC_DAILY_CAP +
                    ' images per day per nominator, ' +
                    'and you already have ' + todayCount + ' under today\'s (UTC) date section.' );
                return;
            }
            showQicDialog( pageName, user, todayCount, api, onDone );
        } ).catch( function () {
            setBusy( false );
            refuse( 'error',
                'Failed to check QIC preconditions (network or API error). Please retry in a moment.' );
        } );
    }

    // onDone, when given, replaces the jump to the candidate list. A caller
    // working through a list of files wants to stay on its list; the file page
    // has nowhere to stay, so it still navigates.
    function showQicDialog( filePageName, user, todayCount, api, onDone ) {
        var fileTitle = filePageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var m = buildModal( 'Nominate <i>' + escapeAttr( fileTitle ) + '</i> for Quality Image' );
        m.body.innerHTML =
            '<section class="fpc-nominate-section">' +
            '  <div class="fpc-nominate-section-title">Short description</div>' +
            '  <textarea class="cn-qic-desc" placeholder="One short line shown next to the thumbnail, e.g. &quot;Bell tower of the Church of San Fiz de Solovio, Santiago de Compostela (Spain)&quot;."></textarea>' +
            '  <div class="cn-hint">Quality Image is assessed by a single reviewer against ' +
            '    <a href="https://commons.wikimedia.org/wiki/Commons:Image_guidelines" target="_blank">the image guidelines</a> ' +
            '    (technical quality: focus, exposure, composition). It is independent of FP and VI.</div>' +
            '</section>' +
            '<section class="fpc-nominate-section">' +
            '  <div class="cn-quota">You have <b>' + todayCount + ' / 5</b> QIC nominations under today\'s (UTC) date section.</div>' +
            '</section>';
        var descInput = m.body.querySelector( '.cn-qic-desc' );
        descInput.focus();

        // Prefill with a trimmed version of the file's English description so the
        // nominator starts from real text instead of a blank box.
        //
        // The cut used to be 240 characters, which is not a cut: measured over
        // the 155 real descriptions on the candidate list, the median is 64
        // characters, the 75th is 80 and the 90th is 103, and only 2 per cent
        // reach 240. So the old limit almost never fired and a file page's
        // prose went in whole, three times longer than anything around it. At
        // 120 it trims the 9 per cent that are genuinely long and leaves the
        // rest alone, and because the trimmer prefers a sentence end past the
        // half way mark, what usually survives is the first sentence, which is
        // what a caption wants.
        descInput.placeholder = 'Loading the file\'s English description…';
        fetchEnglishDescription( filePageName, api ).then( function ( d ) {
            descInput.placeholder = 'One short line shown next to the thumbnail.';
            if ( d && !descInput.value.trim() ) {
                descInput.value = truncateDescription( d, QIC_DESC_MAX );
                descInput.setSelectionRange( descInput.value.length, descInput.value.length );
            }
        } );

        m.submitBtn.addEventListener( 'click', function () {
            var clean = sanitizeWikiField( descInput.value );
            if ( !clean.ok ) {
                m.status.innerHTML = '<span style="color:#b91c1c">The description has ' +
                    escapeAttr( clean.error ) + 'please fix it before submitting.</span>';
                descInput.focus();
                return;
            }
            m.submitBtn.disabled = true;
            m.cancelBtn.disabled = true;
            m.status.textContent = 'Adding to the QIC candidate list…';
            var line = buildQicLine( filePageName, clean.value, user );
            insertQicLine( filePageName, line, user, api ).then( function ( r ) {
                // The writer asks again what the click asked, against the page
                // as it is now, and may refuse. That is not a nomination, and
                // the dialog used to say "Nominated." all the same.
                if ( !r.done.length ) {
                    m.status.innerHTML = '<span style="color:#b91c1c"><b>Not nominated:</b> ' +
                        escapeAttr( r.refused.length ? r.refused[ 0 ].why : 'nothing was written' ) + '.</span>';
                    m.submitBtn.disabled = false;
                    m.cancelBtn.disabled = false;
                    return;
                }
                if ( onDone ) {
                    m.status.textContent = 'Nominated.';
                    setTimeout( function () {
                        m.close();
                        onDone( filePageName );
                    }, 600 );
                    return;
                }
                m.status.textContent = 'Done! Opening the QIC candidate list…';
                setTimeout( function () {
                    window.location.href = '/wiki/' + encodeURI( QIC_LIST.replace( / /g, '_' ) );
                }, 1000 );
            } ).catch( function ( err ) {
                var msg = err && err.error ? ( err.error.code + ': ' + err.error.info )
                    : ( err && err.message ? err.message : String( err ) );
                m.status.innerHTML = '<span style="color:#b91c1c"><b>Error:</b> ' + escapeAttr( msg ) + '</span>';
                m.submitBtn.disabled = false;
                m.cancelBtn.disabled = false;
            } );
        } );
    }

    // Build the gallery line. The description and the nominator signature are
    // parameter 1; parameter 2 is left EMPTY for the reviewer's verdict. The
    // signature ~~~~ is sent literally and expanded server-side by PST when
    // this edit saves (the file source is escaped at upload so PST does not
    // sign the .js page itself).
    // `cleanDescription` MUST already be sanitised (balanced, top-level pipes
    // neutralised) by sanitizeWikiField, the dialog does that and surfaces an
    // error to the user on invalid input, so an unbalanced "}}" can never reach
    // here and close {{/Nomination}} early.
    function buildQicLine( filePageName, cleanDescription, user ) {
        var pretty = filePageName.replace( /_/g, ' ' );
        var desc = ( cleanDescription || '' ).trim();
        if ( !desc ) {
            // Commons titles cannot contain { } [ ] | < > so the filename
            // fallback is inherently safe to interpolate.
            desc = pretty.replace( /^File:/, '' ).replace( /\.[^.]+$/, '' );
        }
        // Sign CLIENT-SIDE: a plain [[User:X|X]] link plus a UTC timestamp we
        // format ourselves. We deliberately do NOT sign with tildes here. This
        // nomination rewrites the whole candidate-list page with a `text=`
        // edit, and on that edit the server pre-save transform was observed NOT
        // to expand the signature tildes, so a literal five-tilde run was saved
        // into the line (the nominator signature then showed as raw tildes
        // instead of a timestamp). Formatting the timestamp ourselves makes the
        // signature correct regardless of PST. A plain link (not the user's
        // *custom* signature, whose nicknames / <span>s / int-message talk link
        // render badly inside {{/Nomination}} in a <gallery mw-notalk> caption)
        // is the QIC convention and is what the daily-count parser keys off.
        var sig = '--[[User:' + user + '|' + user + ']] ' + qicSignatureTimestamp();
        return pretty + '|{{/Nomination|' + desc + ' ' + sig + ' |}}';
    }

    // Current UTC time in MediaWiki's signature format, e.g.
    // "07:05, 6 July 2026 (UTC)". Zero-padded 2-digit hour and minute, day
    // without a leading zero, full month name. Matches what a five-tilde
    // timestamp expands to, so scripted QIC signatures read like hand-signed
    // ones. (Uses the browser clock in UTC, as the date-section heading
    // already does, so the timestamp and the section stay consistent.)
    function qicSignatureTimestamp() {
        var d = new Date();
        function p2( n ) { return ( n < 10 ? '0' : '' ) + n; }
        return p2( d.getUTCHours() ) + ':' + p2( d.getUTCMinutes() ) + ', ' +
            d.getUTCDate() + ' ' + MONTHS[ d.getUTCMonth() ] + ' ' +
            d.getUTCFullYear() + ' (UTC)';
    }

    // The text of an HTML fragment. Without a page, as in the daily run of
    // commons-sweep under Node, there is no element to read it with; until
    // 24 December 2026 that failed quietly and 17 nominations went out with
    // the file name for a description.
    function plainText( html ) {
        if ( typeof document !== 'undefined' ) {
            var tmp = document.createElement( 'div' );
            tmp.innerHTML = html;
            return tmp.textContent || tmp.innerText || '';
        }
        var named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
        return String( html ).replace( /<!--[\s\S]*?-->|<(style|script)\b[\s\S]*?<\/\1\s*>|<[^>]*>/gi, '' )
            .replace( /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function ( all, e ) {
                if ( e.charAt( 0 ) !== '#' ) return named[ e.toLowerCase() ] || all;
                var n = /^#x/i.test( e ) ? parseInt( e.slice( 2 ), 16 ) : parseInt( e.slice( 1 ), 10 );
                return n <= 0x10ffff ? String.fromCodePoint( n ) : all;
            } );
    }

    // Fetch the file's ENGLISH description (extmetadata, language=en), as plain
    // text (HTML stripped), used to prefill the QIC description field.
    function fetchEnglishDescription( filePageName, api ) {
        return api.get( {
            action: 'query', prop: 'imageinfo', iiprop: 'extmetadata',
            iiextmetadatalanguage: 'en', titles: filePageName, format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var pages = r && r.query && r.query.pages;
            var ii = pages && pages[ 0 ] && pages[ 0 ].imageinfo && pages[ 0 ].imageinfo[ 0 ];
            var raw = ii && ii.extmetadata && ii.extmetadata.ImageDescription && ii.extmetadata.ImageDescription.value;
            if ( !raw ) return '';
            return plainText( raw ).replace( /\s+/g, ' ' ).trim();
        }, function () { return ''; } );
    }

    // The file's own (non-hidden) categories, offered as the VIC scope dropdown.
    function fetchFileCategories( filePageName, api ) {
        return api.get( {
            action: 'query', prop: 'categories', clshow: '!hidden', cllimit: 'max',
            titles: filePageName, format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var p = r && r.query && r.query.pages && r.query.pages[ 0 ];
            return ( ( p && p.categories ) || [] ).map( function ( c ) {
                return c.title.replace( /^Category:/, '' );
            } );
        }, function () { return []; } );
    }

    // Trim a description to one short line, preferring a sentence boundary.
    // The sentence end used to have to fall past the half way mark of the cut,
    // which made sense when the cut was 240 and stops making sense at 120: a
    // first sentence of 46 characters is a good caption and was being rejected
    // for being early, leaving a word-cut fragment of a second sentence in its
    // place. What the rule is really guarding against is a cut so short it says
    // nothing, so it now guards on an absolute floor instead of a fraction.
    var SENTENCE_FLOOR = 30;

    function truncateDescription( text, max ) {
        max = max || 240;
        text = ( text || '' ).trim();
        if ( text.length <= max ) return text;
        var cut = text.slice( 0, max );
        var sentEnd = Math.max( cut.lastIndexOf( '. ' ), cut.lastIndexOf( '! ' ), cut.lastIndexOf( '? ' ) );
        if ( sentEnd >= SENTENCE_FLOOR ) return cut.slice( 0, sentEnd + 1 ).trim();
        var sp = cut.lastIndexOf( ' ' );
        return ( sp > 0 ? cut.slice( 0, sp ) : cut ).trim() + '…';
    }

    // ─── Picture of the Day (POTD) ──────────────────────────────────────────
    // Per Commons:Picture of the day/Instructions, anyone may put a Featured
    // Picture that was never POTD on the next FREE date. Three edits:
    //   1. Template:Potd/<date>          -> {{Potd filename|1=<name>|...}}
    //   2. Template:Potd/<date> (en)     -> {{Potd description|...}}
    //   3. the file page                 -> {{Picture of the day|year=|month=|day=}}
    var POTD_PREFIX = 'Template:Potd/';

    function potd2( n ) { return ( n < 10 ? '0' : '' ) + n; }
    function potdDateStr( d ) {
        return d.getUTCFullYear() + '-' + potd2( d.getUTCMonth() + 1 ) + '-' + potd2( d.getUTCDate() );
    }

    // The file name currently sitting in the slot ('' when empty or absent),
    // normalised the way the page title is (underscores → spaces).
    function potdFilenameOf( wt ) {
        var m = /\{\{\s*Potd filename\s*\|([\s\S]*?)\}\}/i.exec( wt || '' );
        if ( !m ) return '';
        var body = m[ 1 ];
        var nm = /(?:^|\|)\s*1\s*=\s*([\s\S]*?)(?=\||$)/.exec( body );
        var p1 = nm ? nm[ 1 ] : body.split( '|' )[ 0 ];
        return p1.replace( /<!--[\s\S]*?-->/g, '' ).replace( /_/g, ' ' ).trim();
    }

    // A Potd/<date> page whose filename slot is empty is free to fill.
    function potdFilenameEmpty( wt ) {
        var m = /\{\{\s*Potd filename\s*\|([\s\S]*?)\}\}/i.exec( wt || '' );
        if ( !m ) return false;
        var body = m[ 1 ];
        var nm = /(?:^|\|)\s*1\s*=\s*([\s\S]*?)(?=\||$)/.exec( body );
        var p1 = nm ? nm[ 1 ] : body.split( '|' )[ 0 ];
        return p1.replace( /<!--[\s\S]*?-->/g, '' ).trim() === '';
    }

    // A run of dates, and whether each slot is free, in ONE request.
    // Fifty titles is the limit for an account without apihighlimits, which
    // this one does not have (checked 2026-09-25).
    function potdSlots( dates, api ) {
        return api.get( {
            action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main',
            titles: dates.map( function ( d ) { return POTD_PREFIX + d; } ).join( '|' ),
            format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var free = {};
            ( ( r.query && r.query.pages ) || [] ).forEach( function ( p ) {
                var d = String( p.title ).slice( POTD_PREFIX.length );
                free[ d ] = p.missing ? true : potdFilenameEmpty(
                    ( p.revisions && p.revisions[ 0 ] &&
                        p.revisions[ 0 ].slots.main.content ) || '' );
            } );
            return free;
        } );
    }

    function potdDatesFrom( startDate, count, step ) {
        var out = [], t = Date.parse( startDate + 'T00:00:00Z' ), i;
        for ( i = 0; i < count; i++ ) {
            out.push( potdDateStr( new Date( t + i * ( step || 1 ) * 86400000 ) ) );
        }
        return out;
    }

    // Last time's answer, kept between sessions. The booked run grows by a day
    // at a time, so yesterday's boundary is where to start looking.
    var POTD_HINT_KEY = 'cn-potd-next-free';

    function potdHint() {
        try {
            var v = window.localStorage.getItem( POTD_HINT_KEY );
            return /^\d{4}-\d\d-\d\d$/.test( v || '' ) ? v : null;
        } catch ( e ) {
            return null;
        }
    }

    function rememberPotdHint( dateStr ) {
        try {
            window.localStorage.setItem( POTD_HINT_KEY, dateStr );
        } catch ( e ) {}
    }

    /**
     * The first date with a free POTD slot.
     *
     * POTD is booked years ahead on Commons: measured on 2026-09-25, every day
     * from tomorrow to 2028-12-14 was taken and the first free slot was 812
     * days out. Walking there fifty days at a time is seventeen requests one
     * after another, about eight seconds of a link reading "Finding a free
     * date...", which is what it did.
     *
     * Two things make it quick, and one idea had to be thrown away.
     *
     * The idea that does not work is probing: fifty dates twenty days apart
     * reach a thousand days ahead in ONE request, and the first free sample
     * looks like the end of the booked run. It is not. Measured the same day:
     * past 2028-12-14 the schedule is PATCHY, free days at 12-15, 12-18,
     * 12-29, and taken days between and after them, so the first free sample
     * landed on 2029-02-04 and the tool would have booked seven weeks later
     * than it had to. Sampling can only be trusted on a solid run and this is
     * not one.
     *
     * What is left is the honest scan, done properly:
     *   1. Last time's answer first, if there is one. The boundary moves by a
     *      day or two, so the fifty days from it nearly always hold the next
     *      free slot. One request, and this is the ordinary case for somebody
     *      who schedules more than one picture.
     *   2. Otherwise fifty days at a time as before, but five of those at once
     *      and the earliest hit among them wins. Same requests, a fifth of the
     *      waiting: 812 days is four rounds rather than seventeen.
     */
    function findNextFreePotdDate( api ) {
        var BATCH = 50, LANES = 5, MAX_DAYS = 2000,
            tomorrow = potdDateStr( new Date( Date.now() + 86400000 ) );

        function dayAt( offset ) {
            return potdDateStr( new Date( Date.parse( tomorrow + 'T00:00:00Z' ) +
                offset * 86400000 ) );
        }

        function firstFreeIn( dates ) {
            return potdSlots( dates, api ).then( function ( free ) {
                for ( var i = 0; i < dates.length; i++ ) {
                    if ( free[ dates[ i ] ] ) {
                        return dates[ i ];
                    }
                }
                return null;
            } );
        }

        function windowFrom( from ) {
            return firstFreeIn( potdDatesFrom( from, BATCH, 1 ) );
        }

        function round( offset ) {
            if ( offset >= MAX_DAYS ) {
                return Promise.resolve( null );
            }
            var lanes = [], i;
            for ( i = 0; i < LANES && offset + i * BATCH < MAX_DAYS; i++ ) {
                lanes.push( potdDatesFrom( dayAt( offset + i * BATCH ), BATCH, 1 ) );
            }
            return Promise.all( lanes.map( firstFreeIn ) ).then( function ( hits ) {
                // In lane order, so the first answer is the earliest date and
                // not merely the first request to come back.
                for ( var j = 0; j < hits.length; j++ ) {
                    if ( hits[ j ] ) {
                        return hits[ j ];
                    }
                }
                return round( offset + lanes.length * BATCH );
            } );
        }

        var hint = potdHint(),
            first = hint && hint > tomorrow ?
                windowFrom( hint ) : Promise.resolve( null );
        return first.then( function ( d ) {
            // A hint only ever points INTO the booked run or at its far side,
            // so a date found from it is not necessarily the earliest one
            // there is. It is checked against the scan below only when it
            // finds nothing, which is the honest cheap case: the days before
            // a remembered boundary were taken when it was remembered, and a
            // day is not given back once it is booked.
            return d || round( 0 );
        } ).then( function ( d ) {
            if ( d ) {
                rememberPotdHint( d );
            }
            return d;
        } );
    }

    function setupPotdLink( api ) {
        var pageName = mw.config.get( 'wgPageName' ) || '';
        var user = mw.config.get( 'wgUserName' );
        if ( !user || !/^File:/.test( pageName ) ) return;
        var link = addFileActionLink( 'pt-potd-set', '🗓 Make Picture of the Day',
            'Schedule this featured picture as Picture of the Day on the next free date' );
        if ( !link ) return;
        var li = link.closest( 'li' ) || link;
        li.style.display = 'none'; // only an FP that was never POTD qualifies
        Promise.all( [ checkFileAssessments( pageName, api ), fetchPage( pageName, api ) ] ).then( function ( r ) {
            var a = r[ 0 ], wt = ( r[ 1 ] && r[ 1 ].wt ) || '';
            var wasPotd = /\{\{\s*Picture of the day\b/i.test( wt ) ||
                ( a.categories || [] ).some( function ( c ) { return /Picture of the day|Pictures of the day/i.test( c ); } );
            if ( a.isFP && !wasPotd ) li.style.display = '';
        } ).catch( function () {} );

        link.addEventListener( 'click', function ( e ) {
            e.preventDefault();
            var old = link.textContent;
            link.textContent = 'Finding a free date (POTD is booked ~2 yrs ahead)…';
            link.style.pointerEvents = 'none';
            findNextFreePotdDate( api ).then( function ( dateStr ) {
                link.textContent = old; link.style.pointerEvents = '';
                if ( !dateStr ) { alert( 'No free Picture of the Day slot found in the next ~5 years, the schedule is completely full that far out. Try again later.' ); return; }
                showPotdDialog( pageName, user, dateStr, api, function ( booked ) {
                    // The file is scheduled now, so the way to schedule it is
                    // not an offer any more. Said rather than simply removed,
                    // because the link is where the user last looked.
                    li.style.display = '';
                    link.textContent = '\uD83D\uDDD3 Picture of the Day: ' + booked;
                    link.title = 'Scheduled by you a moment ago.';
                    link.style.pointerEvents = 'none';
                    link.style.opacity = '.7';
                } );
            } ).catch( function () {
                link.textContent = old; link.style.pointerEvents = '';
                alert( 'Failed to scan POTD dates (network or API error).' );
            } );
        } );
    }

    // ─── Category page: per-FP action links (POTD + en.wiki FP) ─────────────
    // One action bar per thumbnail, created on first use. The QI button is
    // attached as soon as the assessments are known and the featured-picture
    // buttons arrive later, after two more rounds of requests, so they have to
    // land in the same container rather than in two stacked ones.
    function qiBar( box ) {
        if ( !box._cnBar ) {
            box._cnBar = document.createElement( 'div' );
            box._cnBar.className = 'cn-cat-actions';
            box.appendChild( box._cnBar );
        }
        return box._cnBar;
    }

    function setupCategoryActions( api ) {
        var user = mw.config.get( 'wgUserName' );
        if ( !user ) return;
        var boxes = document.querySelectorAll( '#mw-category-media li.gallerybox, .mw-category-generated li.gallerybox, ul.gallery li.gallerybox' );
        if ( !boxes.length ) return;
        var byTitle = {}, titles = [];
        Array.prototype.forEach.call( boxes, function ( box ) {
            var a = box.querySelector( 'a.mw-file-description, a[href*="/wiki/File:"]' );
            if ( !a ) return;
            var title = '';
            try { title = decodeURIComponent( ( a.getAttribute( 'href' ) || '' ).replace( /^.*\/wiki\//, '' ) ).replace( /_/g, ' ' ); } catch ( e ) {}
            if ( !/^File:/.test( title ) ) return;
            if ( !byTitle[ title ] ) { byTitle[ title ] = box; titles.push( title ); }
        } );
        if ( !titles.length ) return;

        // Identify which gallery files are Commons FPs (extmetadata Assessments).
        var fpFiles = [];
        var isQi = {};
        var isPicture = {};
        var facts = { isQi: isQi, isPicture: isPicture, fp: fpFiles };
        var chain = Promise.resolve();
        for ( var i = 0; i < titles.length; i += 50 ) {
            ( function ( batch ) {
                chain = chain.then( function () {
                    return api.get( qiFactsQuery( batch ) ).then( function ( r ) {
                        qiFactsFromPages( ( r.query && r.query.pages ) || [], facts );
                    }, function () {} );
                } );
            } )( titles.slice( i, i + 50 ) );
        }
        var capUsed = 0;
        var applyCap = function () {};
        function applyCapTo( qi ) {
            var left = QIC_DAILY_CAP - capUsed;
            if ( left > 0 ) {
                qi.classList.remove( 'cn-cat-qi-off' );
                qi.title = qi.getAttribute( 'data-cn-title' ) || qi.title;
                // The tick's own state is decided by refreshTicks, which
                // knows how many are already picked. Re-enabling it here would
                // undo that every time the cap is recomputed.
                return;
            }
            qi.classList.add( 'cn-cat-qi-off' );
            qi.title = 'You have already used all ' + QIC_DAILY_CAP +
                ' Quality Image nominations for today (UTC). The count resets at 00:00 UTC.';
            // A tick that cannot be acted on is a lie. Clearing it also takes
            // the batch bar away, since picked() skips the spent ones.
            if ( qi._cnTick ) {
                qi._cnTick.checked = false;
                qi._cnTick.disabled = true;
                qi._cnTick.title = qi.title;
            }
        }

        chain.then( function () {
            // Every file on the page that is not already a Quality Image gets
            // one control on its own thumbnail: a box to tick. A featured
            // picture without the quality assessment is the strong case, so it
            // is drawn differently rather than being the only one offered: on
            // this user's own featured pictures the gap was 84 of 212.
            //
            // It used to be a box AND a button that nominated that one file on
            // the spot, through a dialog where the caption could be edited.
            // Two controls per thumbnail on a page that holds hundreds, for
            // one gesture, and an in-between step of editing a description that
            // was not wanted: the checkboxes were the way to nominate
            // (2026-09-25). So the pill is a LABEL for the box
            // now. Pressing either the box or the words ticks it, which makes
            // the target bigger than the box was, and the batch bar at the
            // bottom right does the nominating for however many are ticked.
            //
            // Whether a file is the current user's own work is NOT checked
            // here. It costs one wikitext read per file and a category page
            // can hold hundreds, so it is asked at the moment of writing, by
            // insertQicLines, which refuses with a reason rather than guessing
            // beforehand.
            var qiButtons = [];

            titles.forEach( function ( title ) {
                if ( isQi[ title ] || !isPicture[ title ] ) return;
                var box = byTitle[ title ];
                if ( !box || box._cnQi ) return;
                box._cnQi = true;
                var isFp = fpFiles.indexOf( title ) !== -1;
                var qi = document.createElement( 'label' );
                qi.className = 'cn-cat-link cn-cat-qi' + ( isFp ? ' cn-cat-qi-fp' : '' );
                qi.title = isFp ?
                    'A Featured Picture that is not a Quality Image yet. ' + TICK_PICK :
                    TICK_PICK;
                qi.setAttribute( 'data-cn-title', qi.title );
                // A disabled input gets no tooltip, so the reason for being
                // unavailable would never be read. Checked in Chrome 152:
                // elementFromPoint over a disabled checkbox returns the input
                // itself, and only pointer-events:none on it hands the hover to
                // a wrapper whose title does show. So the explanation lives on
                // the wrapper and the box is just the box.
                var cbWrap = document.createElement( 'span' );
                cbWrap.className = 'cn-tick-wrap';
                var cb = document.createElement( 'input' );
                cb.type = 'checkbox';
                cb.className = 'cn-cat-tick';
                cbWrap.appendChild( cb );
                cb._cnWrap = cbWrap;
                cb.addEventListener( 'change', function () {
                    refreshPicked();
                    // Another window may have nominated since this page was
                    // drawn. Asking again the moment somebody starts picking
                    // costs one request and stops the whole selection being
                    // refused at the end.
                    recheckCap();
                } );
                var words = document.createElement( 'span' );
                words.textContent = isFp ? '\uD83C\uDD70 QI \u2605' : '\uD83C\uDD70 QI';
                qi.appendChild( cbWrap );
                qi.appendChild( words );
                qi._cnTick = cb;
                qi._cnTitle = title;
                qiButtons.push( qi );
                setTickState( cb, false, qi.title );
                qiBar( box ).appendChild( qi );
            } );

            // One read and one write for however many are ticked. See
            // insertQicLines for why this groups inside a single click and
            // never across time.
            var pickBar = null, pickBtn = null, pickNote = null, recheckAt = 0;
            /**
             * Take away the files that are already waiting at QIC.
             *
             * A file with an open nomination is not a Quality Image yet, so the
             * assessment check says nothing about it and the button appeared.
             * Clicking it got as far as the write and was refused there, which
             * is late. The candidate list is already being read for the daily
             * count, so knowing this costs no extra request.
             */
            function dropAlreadyNominated( wt ) {
                qiButtons.slice().forEach( function ( b ) {
                    if ( !b.parentNode || !qicAlreadyNominated( wt, b._cnTitle ) ) {
                        return;
                    }
                    var note = document.createElement( 'span' );
                    note.className = 'cn-cat-pending';
                    note.textContent = 'at QIC';
                    note.title = 'This file already has an open nomination on the ' +
                        'Quality Image candidate list.';
                    b.parentNode.insertBefore( note, b );
                    b.parentNode.removeChild( b );
                } );
                qiButtons = qiButtons.filter( function ( b ) {
                    return b.parentNode;
                } );
            }

            function recheckCap() {
                var now = Date.now();
                if ( now - recheckAt < 20000 ) {
                    return;
                }
                recheckAt = now;
                fetchPage( QIC_LIST, api ).then( function ( list ) {
                    if ( !list || list.wt === null || list.wt === undefined ) {
                        return;
                    }
                    // A second window may also have nominated one of the
                    // files on this page, not only used up the allowance.
                    dropAlreadyNominated( list.wt );
                    var live = countQicNomsToday( list.wt, user );
                    if ( live !== capUsed ) {
                        capUsed = live;
                        applyCap();
                    }
                }, function () {} );
            }
            /** One place that decides how a tick looks and what it explains. */
            function setTickState( cb, blocked, why ) {
                cb.disabled = blocked;
                if ( cb._cnWrap ) {
                    cb._cnWrap.title = why;
                    cb._cnWrap.className = 'cn-tick-wrap' +
                        ( blocked ? ' cn-tick-wrap-off' : '' );
                }
            }

            function picked() {
                return qiButtons.filter( function ( b ) {
                    return b._cnTick && b._cnTick.checked && b.parentNode &&
                        !b.classList.contains( 'cn-cat-qi-off' );
                } );
            }
            /**
             * What can still be ticked, which is not the same as what exists.
             *
             * Letting somebody tick twenty when three slots are left and then
             * refusing seventeen is telling them afterwards what could have
             * been said before. Once the ticked count reaches the allowance the
             * rest of the boxes go unavailable, and unticking one brings them
             * back.
             */
            function refreshTicks() {
                var chosen = picked(),
                    st = qicTickState( capUsed, chosen.length ),
                    i;
                // The cap is read from the wiki a moment after the page is
                // drawn, so somebody quick can tick six before the answer says
                // only two are left. Dropping the excess here is the only
                // honest moment: later it is a refusal after the fact.
                for ( i = 0; i < st.drop; i++ ) {
                    chosen.pop()._cnTick.checked = false;
                }
                qiButtons.forEach( function ( b ) {
                    var cb = b._cnTick;
                    if ( !cb || !b.parentNode ) {
                        return;
                    }
                    if ( !st.left ) {
                        cb.checked = false;
                        setTickState( cb, true, 'All ' + QIC_DAILY_CAP + ' Quality Image ' +
                            'nominations for today (UTC) are used. The count resets at 00:00 UTC.' );
                        return;
                    }
                    var block = st.full && !cb.checked;
                    setTickState( cb, block, block ?
                        'You have picked all ' + st.left +
                            ( st.left === 1 ? ' nomination' : ' nominations' ) +
                            ' you have left today. Untick one to choose a different file.' :
                        TICK_PICK );
                } );
                return st;
            }

            function refreshPicked() {
                // refreshTicks may untick the excess, so the count has to be
                // read after it and not before.
                var st = refreshTicks(),
                    n = picked().length;
                if ( !n ) {
                    if ( pickBar ) {
                        pickBar.parentNode.removeChild( pickBar );
                        pickBar = null;
                    }
                    return;
                }
                if ( !pickBar ) {
                    pickBar = document.createElement( 'div' );
                    pickBar.className = 'cn-pick-bar';
                    pickBtn = document.createElement( 'button' );
                    pickBtn.type = 'button';
                    pickBtn.className = 'cn-pick-go';
                    pickBtn.addEventListener( 'click', function () {
                        nominatePicked();
                    } );
                    pickNote = document.createElement( 'span' );
                    pickNote.className = 'cn-pick-note';
                    pickBar.appendChild( pickBtn );
                    pickBar.appendChild( pickNote );
                    document.body.appendChild( pickBar );
                }
                pickBtn.textContent = 'Nominate the ' + n + ' ticked for QI';
                pickBtn.disabled = false;
                // Said here as well as on each box, because a tooltip has to
                // be hunted for and this is the question somebody is asking the
                // moment the boxes stop responding.
                pickNote.textContent = st.room ?
                    st.room + ' more can still be picked today' :
                    'That is all ' + st.left + ' you have left today. The other boxes ' +
                        'are closed until you untick one.';
            }
            function nominatePicked() {
                var chosen = picked();
                if ( !chosen.length ) {
                    return;
                }
                pickBtn.disabled = true;
                pickNote.textContent = 'Reading the descriptions…';
                // The description each nomination carries is the file's own,
                // shortened, which is what the single-file dialog prefills and
                // what a reviewer expects to read next to the thumbnail. Asking
                // for five of them by hand would undo the point of the batch.
                Promise.all( chosen.map( function ( b ) {
                    return fetchEnglishDescription( b._cnTitle, api ).then( function ( d ) {
                        var clean = sanitizeWikiField( truncateDescription( d || '', QIC_DESC_MAX ) );
                        return { title: b._cnTitle, btn: b,
                            line: buildQicLine( b._cnTitle,
                                clean.ok ? clean.value : '', user ) };
                    }, function () {
                        return { title: b._cnTitle, btn: b,
                            line: buildQicLine( b._cnTitle, '', user ) };
                    } );
                } ) ).then( function ( items ) {
                    pickNote.textContent = 'Writing one edit…';
                    return insertQicLines( items, user, api ).then( function ( r ) {
                        var byTitleBtn = {};
                        items.forEach( function ( it ) {
                            byTitleBtn[ it.title ] = it.btn;
                        } );
                        r.done.forEach( function ( t ) {
                            var b = byTitleBtn[ t ];
                            if ( b && b.parentNode ) {
                                // The tick is inside it, so this takes both.
                                b.parentNode.removeChild( b );
                            }
                        } );
                        // Taken from the page rather than counted here, so a
                        // second window's nominations are included.
                        capUsed = r.used;
                        applyCap();
                        if ( r.refused.length ) {
                            r.refused.forEach( function ( x ) {
                                var b = byTitleBtn[ x.title ];
                                if ( b && b._cnTick ) {
                                    b._cnTick.checked = false;
                                }
                            } );
                            alert( ( r.done.length ? r.done.length +
                                ' nominated in one edit. ' : 'Nothing was nominated. ' ) +
                                r.refused.length + ' refused: ' +
                                r.refused.map( function ( x ) {
                                    return x.title.replace( /^File:/, '' ) + ' (' + x.why + ')';
                                } ).join( '; ' ) +
                                ( r.refused.some( function ( x ) {
                                    return x.why === 'daily cap';
                                } ) ? '\n\nThe list says you have ' + r.used +
                                    ' today. Another window or another device counts too.' : '' ) );
                        }
                        refreshPicked();
                    } );
                } ).catch( function ( err ) {
                    pickBtn.disabled = false;
                    pickNote.textContent = 'Failed: ' +
                        ( err && err.message ? err.message : String( err ) );
                } );
            }

            // The daily cap, shown before the click rather than discovered by it.
            // One extra request, and only when there is at least one button on
            // the page that it could apply to.
            applyCap = function () {
                qiButtons.forEach( applyCapTo );
                refreshPicked();
            };
            if ( qiButtons.length ) {
                fetchPage( QIC_LIST, api ).then( function ( list ) {
                    if ( !list || list.wt === null || list.wt === undefined ) return;
                    dropAlreadyNominated( list.wt );
                    capUsed = countQicNomsToday( list.wt, user );
                    applyCap();
                }, function () {} );
            }

            if ( !fpFiles.length ) return;
            // For each FP gather, in parallel: (a) which en.wikipedia articles use
            // it (ns 0), and (b) its file wikitext, so we can hide the en-FP link
            // when it is ALREADY a Featured Picture on en.wp, and hide POTD when it
            // was already Picture of the Day.
            var usage = {}, already = {}; // already[title] = { enfp:Bool, potd:Bool }
            var uchain = Promise.resolve();
            for ( var j = 0; j < fpFiles.length; j += 50 ) {
                ( function ( batch ) {
                    uchain = uchain.then( function () {
                        return api.get( { action: 'query', prop: 'globalusage', titles: batch.join( '|' ), gulimit: 'max', guprop: 'namespace', format: 'json', formatversion: 2 } ).then( function ( r ) {
                            ( ( r.query && r.query.pages ) || [] ).forEach( function ( p ) {
                                var arts = ( ( p.globalusage ) || [] ).filter( function ( u ) { return u.wiki === 'en.wikipedia.org' && String( u.ns ) === '0'; } ).map( function ( u ) { return String( u.title ).replace( /_/g, ' ' ); } );
                                arts = arts.filter( function ( v, k ) { return arts.indexOf( v ) === k; } );
                                if ( arts.length ) usage[ p.title ] = arts;
                            } );
                        }, function () {} );
                    } );
                } )( fpFiles.slice( j, j + 50 ) );
            }
            var wchain = Promise.resolve();
            for ( var w = 0; w < fpFiles.length; w += 50 ) {
                ( function ( batch ) {
                    wchain = wchain.then( function () {
                        return api.get( { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: batch.join( '|' ), format: 'json', formatversion: 2 } ).then( function ( r ) {
                            ( ( r.query && r.query.pages ) || [] ).forEach( function ( p ) {
                                var rev = p.revisions && p.revisions[ 0 ];
                                var wt = ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '';
                                already[ p.title ] = { enfp: isAlreadyEnFp( wt ), potd: isAlreadyPotd( wt ) };
                            } );
                        }, function () {} );
                    } );
                } )( fpFiles.slice( w, w + 50 ) );
            }
            Promise.all( [ uchain, wchain ] ).then( function () {
                fpFiles.forEach( function ( title ) {
                    var box = byTitle[ title ];
                    if ( !box || box._cnDone ) return;
                    box._cnDone = true;
                    var flag = already[ title ] || {};
                    var bar = qiBar( box );
                    if ( !flag.potd ) {
                        var potd = document.createElement( 'a' );
                        potd.href = '#'; potd.className = 'cn-cat-link'; potd.textContent = '🗓 POTD';
                        potd.title = 'Schedule this FP as Picture of the Day (next free date)';
                        potd.addEventListener( 'click', function ( e ) { e.preventDefault(); runPotdForFile( title, user, api, potd ); } );
                        bar.appendChild( potd );
                    }
                    var arts = usage[ title ];
                    if ( arts && arts.length && !flag.enfp ) {
                        var enfp = document.createElement( 'a' );
                        enfp.href = '#'; enfp.className = 'cn-cat-link cn-cat-enfp'; enfp.textContent = '⭐ en-FP';
                        enfp.title = 'Nominate as Featured Picture on English Wikipedia, used in: ' + arts.join( ', ' );
                        enfp.addEventListener( 'click', function ( e ) { e.preventDefault(); showEnFpDialog( title, user, arts, api ); } );
                        bar.appendChild( enfp );
                    } else if ( !flag.enfp && ( !arts || !arts.length ) ) {
                        // Not used on en.wp yet → help find articles so it can qualify.
                        var find = document.createElement( 'a' );
                        find.href = '#'; find.className = 'cn-cat-link cn-cat-find'; find.textContent = '🔎 Articles';
                        find.title = 'Find en.wikipedia articles where this FP could be placed (so it can later become an en-FP)';
                        find.addEventListener( 'click', function ( e ) { e.preventDefault(); showSuggestArticlesDialog( title, api ); } );
                        bar.appendChild( find );
                    }
                    // When it is already featured on en.wp / already POTD, show a
                    // quiet static badge instead of an actionable link.
                    if ( flag.enfp || flag.potd ) {
                        var done = [];
                        if ( flag.enfp ) done.push( '★ en-FP' );
                        if ( flag.potd ) done.push( '🗓 POTD' );
                        var badge = document.createElement( 'span' );
                        badge.className = 'cn-cat-flag';
                        badge.textContent = done.join( ' · ' );
                        badge.title = 'Already ' + [ flag.enfp ? 'a Featured Picture on English Wikipedia' : '', flag.potd ? 'a Picture of the Day' : '' ].filter( Boolean ).join( ' and ' ) + 'nothing to do.';
                        bar.appendChild( badge );
                    }
                } );
            } );
        } );
    }

    // Reusable POTD launcher (used by the File-page link and the category links).
    function runPotdForFile( filePageName, user, api, linkEl ) {
        var old = linkEl.textContent; linkEl.textContent = '…'; linkEl.style.pointerEvents = 'none';
        fetchPage( filePageName, api ).then( function ( d ) {
            var wt = ( d && d.wt ) || '';
            if ( /\{\{\s*Picture of the day\b/i.test( wt ) ) {
                alert( 'This file is already scheduled as (or was) Picture of the Day.' );
                linkEl.textContent = old; linkEl.style.pointerEvents = ''; return;
            }
            return findNextFreePotdDate( api ).then( function ( dateStr ) {
                linkEl.textContent = old; linkEl.style.pointerEvents = '';
                if ( !dateStr ) { alert( 'No free Picture of the Day slot found in the next ~5 years.' ); return; }
                showPotdDialog( filePageName, user, dateStr, api, function ( booked ) {
                    linkEl.textContent = '\uD83D\uDDD3 ' + booked;
                    linkEl.title = 'Scheduled as Picture of the Day by you a moment ago.';
                    linkEl.style.pointerEvents = 'none';
                    linkEl.style.opacity = '.7';
                } );
            } );
        } ).catch( function () { linkEl.textContent = old; linkEl.style.pointerEvents = ''; alert( 'Failed (network/API error).' ); } );
    }

    // ─── Wikidata image (P18), propagate a FP to its depicted item ──────────
    // FPCBot tags the file and galleries but never pushes the picture to the
    // depicted Wikidata item, whose P18 feeds infoboxes across ALL Wikipedias.
    // Offered on FP files that have a "depicts" (P180) statement.
    function fetchDepicts( pageid, api ) {
        return api.get( { action: 'wbgetclaims', entity: 'M' + pageid, property: 'P180', format: 'json', formatversion: 2 } ).then( function ( r ) {
            var cl = ( r.claims && r.claims.P180 ) || [];
            cl.sort( function ( a, b ) { return ( b.rank === 'preferred' ? 1 : 0 ) - ( a.rank === 'preferred' ? 1 : 0 ); } );
            return cl.map( function ( c ) { return c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value && c.mainsnak.datavalue.value.id; } ).filter( Boolean );
        }, function () { return []; } );
    }

    function setupWikidataImageLink( api ) {
        var pageName = mw.config.get( 'wgPageName' ) || '';
        var user = mw.config.get( 'wgUserName' );
        var pageid = mw.config.get( 'wgArticleId' );
        if ( !user || !/^File:/.test( pageName ) || !pageid ) return;
        var link = addFileActionLink( 'pt-wd-image', '🖼 Set as Wikidata image',
            'Use this featured picture as the image (P18) of its depicted Wikidata item' );
        if ( !link ) return;
        var li = link.closest( 'li' ) || link;
        li.style.display = 'none'; // only FPs that depict something qualify
        Promise.all( [ checkFileAssessments( pageName, api ), fetchDepicts( pageid, api ) ] ).then( function ( r ) {
            if ( r[ 0 ].isFP && r[ 1 ].length ) li.style.display = '';
        } ).catch( function () {} );
        link.addEventListener( 'click', function ( e ) { e.preventDefault(); openWikidataImageDialog( pageName, pageid, api ); } );
    }

    function openWikidataImageDialog( pageName, pageid, api ) {
        var filename = pageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var m = buildModal( 'Set as Wikidata image, <i>' + escapeAttr( filename ) + '</i>' );
        m.body.innerHTML = '<section class="fpc-nominate-section"><div class="cn-quota">Loading the depicted Wikidata items…</div></section>';
        if ( m.submitBtn ) m.submitBtn.style.display = 'none';
        var wd = ( typeof mw.ForeignApi === 'function' ) ? new mw.ForeignApi( 'https://www.wikidata.org/w/api.php' ) : null;
        fetchDepicts( pageid, api ).then( function ( qids ) {
            if ( !qids.length ) { m.body.innerHTML = '<section class="fpc-nominate-section"><div class="cn-quota">No “depicts” (P180) statements on this file, add some first, then this can link them.</div></section>'; return; }
            if ( !wd ) { m.body.innerHTML = '<section class="fpc-nominate-section"><div class="cn-quota">Cross-wiki API unavailable.</div></section>'; return; }
            var lang = mw.config.get( 'wgUserLanguage' ) || 'en';
            wd.get( { action: 'wbgetentities', ids: qids.join( '|' ), props: 'labels|claims', languages: lang + '|en', format: 'json', formatversion: 2 } ).then( function ( r ) {
                var ents = r.entities || {};
                var rows = qids.map( function ( q ) {
                    var e = ents[ q ] || {};
                    var lab = ( e.labels && ( e.labels[ lang ] || e.labels.en ) && ( e.labels[ lang ] || e.labels.en ).value ) || q;
                    return { q: q, label: lab, hasImage: !!( e.claims && e.claims.P18 && e.claims.P18.length ) };
                } );
                m.body.innerHTML = '<section class="fpc-nominate-section"><div class="cn-hint">Pick the item this picture best represents. Only items <b>without</b> an image can be set, a featured picture is a strong choice for an empty infobox image across every Wikipedia.</div><div class="cn-wd-rows"></div></section>';
                var box = m.body.querySelector( '.cn-wd-rows' );
                rows.forEach( function ( row ) {
                    var div = document.createElement( 'div' ); div.className = 'cn-wd-row';
                    var a = document.createElement( 'a' ); a.href = 'https://www.wikidata.org/wiki/' + row.q; a.target = '_blank'; a.rel = 'noopener'; a.textContent = row.label + ' (' + row.q + ')';
                    div.appendChild( a );
                    if ( row.hasImage ) { var s = document.createElement( 'span' ); s.className = 'cn-wd-has'; s.textContent = 'already has an image'; div.appendChild( s ); }
                    else {
                        var b = document.createElement( 'button' ); b.type = 'button'; b.className = 'cn-wd-set'; b.textContent = 'Set this FP as its image';
                        b.addEventListener( 'click', function () { setWikidataImage( wd, row.q, filename, b, m ); } );
                        div.appendChild( document.createTextNode( ' ' ) ); div.appendChild( b );
                    }
                    box.appendChild( div );
                } );
            }, function () { m.body.innerHTML = '<section class="fpc-nominate-section"><div class="cn-quota">Could not read Wikidata.</div></section>'; } );
        } );
    }

    function setWikidataImage( wd, qid, filename, btn, m ) {
        if ( !confirm( 'Set [[' + filename + ']] as the image (P18) of ' + qid + ' on Wikidata?\n\nThis updates infoboxes that use this item across all Wikipedias. Only do it if the picture clearly represents the subject. (You must be logged in to Wikidata.)' ) ) return;
        btn.disabled = true; btn.textContent = 'Saving…';
        wd.postWithToken( 'csrf', {
            action: 'wbcreateclaim', entity: qid, property: 'P18', snaktype: 'value',
            value: JSON.stringify( filename ),
            summary: 'Set image to a Commons featured picture, via [[:c:User:Wilfredor/commons-nominator.js]]',
            format: 'json', formatversion: 2
        } ).done( function ( res ) {
            if ( res && res.success ) {
                var ok = document.createElement( 'span' ); ok.className = 'cn-wd-done'; ok.textContent = ' ✓ set';
                if ( btn.parentNode ) btn.parentNode.replaceChild( ok, btn );
                if ( m.status ) m.status.textContent = qid + ' now uses this image.';
            } else { btn.disabled = false; btn.textContent = 'Set this FP as its image'; alert( 'Failed to set the image.' ); }
        } ).fail( function ( code ) {
            btn.disabled = false; btn.textContent = 'Set this FP as its image';
            alert( 'Failed' + ( code ? ' (' + code + ')' : '' ) + 'are you logged in to Wikidata?' );
        } );
    }

    // ─── English Wikipedia Featured Picture nomination (cross-wiki) ──────────
    var EN_FPC = 'Wikipedia:Featured picture candidates';
    var EN_MONTHS = [ 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec' ];
    // Common paths under [[Wikipedia:Featured pictures/…]] for the category picker.
    var EN_FP_CATS = [
        'Animals/Birds', 'Animals/Insects', 'Animals/Mammals', 'Animals/Marine life',
        'Animals/Reptiles and amphibians', 'Animals/Others',
        'Artwork/Culture, entertainment, and lifestyle', 'Artwork/Paintings', 'Artwork/Sculptures', 'Artwork/Others',
        'Culture, entertainment, and lifestyle/Currency', 'Culture, entertainment, and lifestyle/Others',
        'Diagrams, drawings, and maps/Maps', 'Diagrams, drawings, and maps/Others',
        'Engineering and technology/Machinery', 'Engineering and technology/Others',
        'History/Events', 'History/Others',
        'Natural phenomena/Weather', 'Natural phenomena/Others',
        'People/Others', 'People/Portraits',
        'Places/Architecture', 'Places/Interiors', 'Places/Natural',
        'Plants/Flowers', 'Plants/Fungi', 'Plants/Others',
        'Sciences/Astronomy', 'Sciences/Biology', 'Sciences/Geology', 'Sciences/Medicine',
        'Space/Others',
        'Vehicles/Air', 'Vehicles/Land', 'Vehicles/Water'
    ];

    // Read the first {{Assessments|…}} block's parameter list (inner text), or ''.
    function assessmentsBody( wt ) {
        var m = /\{\{\s*Assessments\b([^}]*)\}\}/i.exec( wt || '' );
        return m ? m[ 1 ] : '';
    }
    // Is this file ALREADY a Featured Picture on English Wikipedia?
    // Recorded on Commons via {{Assessments|…|enwiki=1|…}} (or enwiki=<subpage>).
    function isAlreadyEnFp( wt ) {
        if ( !wt ) return false;
        if ( /\|\s*enwiki\s*=\s*(?!0\b|no\b|false\b)[^|}\s][^|}]*/i.test( assessmentsBody( wt ) ) ) return true;
        // Legacy standalone {{Featured picture|wikipedia=en…}} tag.
        if ( /\{\{\s*Featured[ _]picture\b[^}]*\|\s*wikipedia\s*=\s*[^|}]*\ben\b/i.test( wt ) ) return true;
        return false;
    }
    // Was this file ALREADY Picture of the Day? (scheduled or historic)
    function isAlreadyPotd( wt ) {
        if ( !wt ) return false;
        if ( /\{\{\s*Picture of the day\b/i.test( wt ) ) return true;
        if ( /\|\s*potd\s*=\s*(?!0\b|no\b|false\b)[^|}\s][^|}]*/i.test( assessmentsBody( wt ) ) ) return true;
        return false;
    }

    function showEnFpDialog( filePageName, user, articles, api ) {
        var name = filePageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var bare = name.replace( /\.[^.]+$/, '' );
        var m = buildModal( 'English Wikipedia FP, <i>' + escapeAttr( name ) + '</i>' );
        var catOptions = EN_FP_CATS.map( function ( c ) { return '<option value="' + escapeAttr( c ) + '"></option>'; } ).join( '' );
        m.body.innerHTML =
            '<section class="fpc-nominate-section"><div class="cn-quota cn-quota-warn">⚠ This creates a nomination on <b>English Wikipedia</b> (cross-wiki), you must be logged in there. Nothing is saved until you confirm. Voting runs 9 days.</div></section>' +
            '<div class="cn-enfp-grid">' +
            '  <div class="cn-enfp-thumb"><img alt="" /><div class="cn-enfp-thumb-cap"></div></div>' +
            '  <div class="cn-enfp-fields">' +
            '    <section class="fpc-nominate-section"><div class="fpc-nominate-section-title">Caption</div><textarea class="cn-enfp-caption" rows="2"></textarea></section>' +
            '    <section class="fpc-nominate-section"><div class="fpc-nominate-section-title">Reason / encyclopedic value <span class="fpc-nominate-section-hint">(required)</span></div><textarea class="cn-enfp-reason" rows="3" placeholder="Why it is FP-worthy AND the encyclopedic value it adds to the article(s)."></textarea></section>' +
            '    <section class="fpc-nominate-section"><div class="fpc-nominate-section-title">Articles it appears in</div><textarea class="cn-enfp-articles" rows="2"></textarea></section>' +
            '    <section class="fpc-nominate-section"><div class="fpc-nominate-section-title">FP category <span class="fpc-nominate-section-hint">(required)</span></div>' +
            '      <input class="cn-enfp-cat" type="text" list="cn-enfp-catlist" autocomplete="off" placeholder="e.g. Animals/Mammals">' +
            '      <datalist id="cn-enfp-catlist">' + catOptions + '</datalist>' +
            '      <div class="cn-hint">Path under <a href="https://en.wikipedia.org/wiki/Wikipedia:Featured_pictures" target="_blank" rel="noopener">Wikipedia:Featured pictures/</a>, start typing to pick one (e.g. <code>Places/Architecture</code>).</div></section>' +
            '    <section class="fpc-nominate-section"><div class="fpc-nominate-section-title">Creator</div><input class="cn-enfp-creator" type="text" placeholder="User:Name or a name"></section>' +
            '  </div>' +
            '</div>' +
            '<section class="fpc-nominate-section"><div class="fpc-nominate-section-title">Exact wikitext to be posted</div><pre class="cn-enfp-preview" aria-live="polite"></pre></section>';
        var capI = m.body.querySelector( '.cn-enfp-caption' ), reaI = m.body.querySelector( '.cn-enfp-reason' ),
            artI = m.body.querySelector( '.cn-enfp-articles' ), catI = m.body.querySelector( '.cn-enfp-cat' ), creI = m.body.querySelector( '.cn-enfp-creator' ),
            preI = m.body.querySelector( '.cn-enfp-preview' ),
            thumbImg = m.body.querySelector( '.cn-enfp-thumb img' ), thumbCap = m.body.querySelector( '.cn-enfp-thumb-cap' );
        artI.value = ( articles || [] ).map( function ( a ) { return '[[' + a + ']]'; } ).join( ' ' );
        capI.value = "'''Original''' – " + bare;
        // Load a thumbnail + prefill caption fragment / creator from Commons metadata.
        api.get( { action: 'query', prop: 'imageinfo', iiprop: 'extmetadata|user|url', iiurlwidth: 320, titles: filePageName, format: 'json', formatversion: 2 } ).then( function ( r ) {
            var ii = ( ( ( r.query || {} ).pages || [] )[ 0 ] || {} ).imageinfo;
            ii = ii && ii[ 0 ];
            if ( !ii ) return;
            if ( ii.thumburl ) { thumbImg.src = ii.thumburl; }
            var em = ii.extmetadata || {};
            var desc = em.ImageDescription && em.ImageDescription.value;
            if ( desc ) { var tmp = document.createElement( 'div' ); tmp.innerHTML = desc; capI.value = "'''Original''' – " + ( tmp.textContent || '' ).replace( /\s+/g, ' ' ).trim().slice( 0, 200 ); }
            var artist = em.Artist && em.Artist.value;
            if ( artist ) { var t2 = document.createElement( 'div' ); t2.innerHTML = artist; creI.value = ( t2.textContent || '' ).replace( /\s+/g, ' ' ).trim().slice( 0, 60 ); }
            else if ( ii.user ) creI.value = 'User:' + ii.user;
            if ( thumbCap ) thumbCap.textContent = bare;
            refreshPreview();
        } ).catch( function () {} );

        // Build the exact nomination wikitext from the current field values.
        function buildNom() {
            var end = Math.floor( Date.now() / 1000 ) + 9 * 24 * 3600;
            var d = new Date( end * 1000 );
            var ends = d.getUTCDate() + ' ' + EN_MONTHS[ d.getUTCMonth() ] + ' ' + d.getUTCFullYear();
            var endsT = ( '0' + d.getUTCHours() ).slice( -2 ) + ':' + ( '0' + d.getUTCMinutes() ).slice( -2 ) + ':' + ( '0' + d.getUTCSeconds() ).slice( -2 );
            var creator = creI.value.trim() || ( 'User:' + user );
            var crLink = /^User:/i.test( creator ) ? '[[' + creator + '|' + creator.replace( /^User:/i, '' ) + ']]' : creator;
            var now = new Date();
            var monthCat = MONTHS[ now.getUTCMonth() ] + ' ' + now.getUTCFullYear();
            return '===[[' + EN_FPC + '/' + name + '|' + bare + ']]===\n' +
                '{{FPCnom/VotingEnds|' + end + '}}<small>Voting period ends on <b>' + ends + ' </b> at <b>' + endsT + ' (UTC)</b></small>\n' +
                '[[File:' + name + '|thumb|right|900x260px|' + ( capI.value.trim() || ( "'''Original''' – " + bare ) ) + ']]\n' +
                ';Reason:' + ( reaI.value.trim() || '…' ) + '\n' +
                ';Articles in which this image appears:' + ( artI.value.trim() || '' ) + '\n' +
                ';FP category for this image:[[Wikipedia:Featured pictures/' + ( catI.value.trim() || '…' ) + ']]\n' +
                ';Creator:' + crLink + '\n\n' +
                "* '''Support as nominator''' – ~~~~\n" +
                // The float-clearing footer: without {{clear}} the right-floated
                // image overflows into the NEXT nomination on the FPC page. The
                // marker + <noinclude> categories mirror the standard FPC layout.
                '<!-- additional votes go above this line  -->\n' +
                '{{clear}}\n' +
                '<noinclude>[[Category:Featured picture nominations]] [[Category:Featured picture nominations/' + monthCat + ']]</noinclude>\n';
        }
        function refreshPreview() { if ( preI ) preI.textContent = buildNom(); }
        [ capI, reaI, artI, catI, creI ].forEach( function ( el ) { el.addEventListener( 'input', refreshPreview ); } );
        refreshPreview();

        m.submitBtn.textContent = 'Post to en.wiki';
        m.submitBtn.addEventListener( 'click', function () {
            var reason = reaI.value.trim(), cat = catI.value.trim();
            if ( !reason ) { m.status.innerHTML = '<span style="color:#b91c1c">A reason / EV is required.</span>'; reaI.focus(); return; }
            if ( !cat ) { m.status.innerHTML = '<span style="color:#b91c1c">The FP category is required.</span>'; catI.focus(); return; }
            // The live preview above already shows the EXACT wikitext, so the
            // "Post to en.wiki" click is itself the confirmation, no native
            // confirm() popup. Post, then close the dialog and notify success.
            var nomText = buildNom();
            m.submitBtn.disabled = true; m.cancelBtn.disabled = true;
            m.status.textContent = 'Posting to English Wikipedia…';
            var url = 'https://en.wikipedia.org/wiki/' + encodeURIComponent( ( EN_FPC + '/' + name ).replace( / /g, '_' ) );
            submitEnwikiFp( name, nomText ).then( function () {
                m.close();
                var link = document.createElement( 'a' );
                link.href = url; link.target = '_blank'; link.rel = 'noopener';
                link.textContent = bare;
                var msg = document.createElement( 'span' );
                msg.appendChild( document.createTextNode( '⭐ Nominated on English Wikipedia: ' ) );
                msg.appendChild( link );
                mw.notify( msg, { type: 'success', autoHide: false, title: 'Featured picture candidate' } );
            } ).catch( function ( err ) {
                m.status.innerHTML = '<span style="color:#b91c1c"><b>Error:</b> ' + escapeAttr( err && err.message ? err.message : ( err && err.error ? err.error.code + ': ' + err.error.info : String( err ) ) ) + '</span>';
                m.submitBtn.disabled = false; m.cancelBtn.disabled = false;
            } );
        } );
    }

    function submitEnwikiFp( name, nomText ) {
        if ( typeof mw.ForeignApi !== 'function' ) return Promise.reject( new Error( 'mw.ForeignApi unavailable.' ) );
        var enApi = new mw.ForeignApi( 'https://en.wikipedia.org/w/api.php' );
        var sub = EN_FPC + '/' + name;
        // 1) create the nomination subpage (createonly, never overwrite).
        return enApi.postWithToken( 'csrf', {
            action: 'edit', title: sub, text: nomText,
            summary: 'Nominating for [[WP:FPC|featured picture]] via [[:c:User:Wilfredor/commons-nominator.js]]',
            createonly: 1, assert: 'user', formatversion: 2
        } ).then( function () {
            // 2) transclude it at the top of the Current-nominations group.
            return enApi.get( { action: 'query', prop: 'revisions', rvprop: 'content|timestamp', rvslots: 'main', titles: EN_FPC, curtimestamp: 1, format: 'json', formatversion: 2 } ).then( function ( r ) {
                var p = r && r.query && r.query.pages && r.query.pages[ 0 ];
                var rev = p && p.revisions && p.revisions[ 0 ];
                var wt = rev && rev.slots && rev.slots.main && rev.slots.main.content;
                if ( !wt ) throw new Error( 'could not read ' + EN_FPC );
                var tpl = '{{' + sub + '}}\n';
                if ( wt.indexOf( tpl.trim() ) >= 0 ) return null; // already transcluded
                var anchorRe = /Place new nominations at the TOP of the group\s*-->/i;
                var mm = anchorRe.exec( wt );
                var newText;
                if ( mm ) { var at = mm.index + mm[ 0 ].length; newText = wt.slice( 0, at ) + '\n' + tpl + wt.slice( at ); }
                else { var fi = wt.search( /\{\{Wikipedia:Featured picture candidates\// ); if ( fi < 0 ) throw new Error( 'could not locate the nominations list' ); newText = wt.slice( 0, fi ) + tpl + wt.slice( fi ); }
                return enApi.postWithToken( 'csrf', {
                    action: 'edit', title: EN_FPC, text: newText,
                    summary: 'Adding [[' + sub + ']] to the featured picture candidates',
                    basetimestamp: rev.timestamp, starttimestamp: r.curtimestamp, nocreate: 1, assert: 'user', formatversion: 2
                } );
            } );
        } );
    }

    // ─── Discover en.wp articles where a FP could be placed ─────────────────
    // For a FP not yet used on English Wikipedia, list candidate articles so the
    // user can add the image and later nominate it as an en.wp Featured Picture.
    // Candidates come from two complementary sources:
    //   • the file's Wikidata "depicts" (P180) items → their en.wp sitelinks
    //     (the most on-topic, an article ABOUT what the picture shows), and
    //   • a full-text search on en.wp built from the filename + description.
    // Articles whose infobox still has no image are flagged as the best targets.
    var EN_STOPWORDS = /^(the|and|for|with|from|near|into|onto|over|under|this|that|these|those|its|his|her|their|los|las|del|una|uno|por|para|con|und|der|die|das|von|dem|des|sur|dans|avec|une)$/i;
    // Distinct significant words (≥3 chars, non-stopword), in order of appearance.
    function queryTerms( bare, desc ) {
        var seen = {}, words = [];
        ( bare + ' ' + ( desc || '' ) ).replace( /\([^)]*\)/g, ' ' )
            .split( /[^A-Za-zÀ-ÿ]+/ ).forEach( function ( w ) {
                if ( w.length < 3 || EN_STOPWORDS.test( w ) ) return;
                var k = w.toLowerCase();
                if ( seen[ k ] ) return; seen[ k ] = 1; words.push( w );
            } );
        return words;
    }
    function buildSearchQuery( bare, desc ) { return queryTerms( bare, desc ).slice( 0, 8 ).join( ' ' ); }
    // Relevance gate: does an article title share ≥1 significant word with the
    // file's own terms? Keeps text-search noise (loosely-matching articles) out.
    function titleShares( title, termSet ) {
        var words = String( title ).split( /[^A-Za-zÀ-ÿ]+/ );
        for ( var i = 0; i < words.length; i++ ) {
            var w = words[ i ];
            if ( w.length >= 3 && !EN_STOPWORDS.test( w ) && termSet[ w.toLowerCase() ] ) return true;
        }
        return false;
    }

    function flagEmptyInfobox( cands, enApi ) {
        if ( !enApi || !cands.length ) return Promise.resolve();
        var titles = cands.map( function ( c ) { return c.title; } );
        var chain = Promise.resolve();
        for ( var i = 0; i < titles.length; i += 40 ) {
            ( function ( batch ) {
                chain = chain.then( function () {
                    return enApi.get( { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: batch.join( '|' ), format: 'json', formatversion: 2 } ).then( function ( r ) {
                        var wtByTitle = {};
                        ( ( r.query && r.query.pages ) || [] ).forEach( function ( p ) {
                            var rev = p.revisions && p.revisions[ 0 ];
                            wtByTitle[ String( p.title ).replace( /_/g, ' ' ) ] = ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '';
                        } );
                        cands.forEach( function ( c ) {
                            if ( !( c.title in wtByTitle ) ) return;
                            var wt = wtByTitle[ c.title ];
                            c.hasInfobox = /\{\{\s*Infobox/i.test( wt );
                            var mimg = /\|\s*image(?:_?file|_?name)?\s*=\s*([^\n|]*)/i.exec( wt );
                            c.emptyImage = c.hasInfobox && !( mimg && mimg[ 1 ].trim() );
                        } );
                    }, function () {} );
                } );
            } )( titles.slice( i, i + 40 ) );
        }
        return chain.then( function () {
            cands.sort( function ( a, b ) { return ( b.emptyImage ? 1 : 0 ) - ( a.emptyImage ? 1 : 0 ); } );
        } );
    }

    function suggestionRow( c ) {
        var row = document.createElement( 'div' ); row.className = 'cn-sugg-row' + ( c.emptyImage ? ' cn-sugg-good' : '' );
        var enc = encodeURIComponent( c.title.replace( / /g, '_' ) );
        var head = document.createElement( 'div' ); head.className = 'cn-sugg-head';
        var a = document.createElement( 'a' ); a.href = 'https://en.wikipedia.org/wiki/' + enc; a.target = '_blank'; a.rel = 'noopener'; a.textContent = c.title; a.className = 'cn-sugg-title';
        head.appendChild( a );
        var src = document.createElement( 'span' ); src.className = 'cn-sugg-src cn-sugg-src-' + c.src; src.textContent = c.why; head.appendChild( src );
        if ( c.emptyImage ) { var g = document.createElement( 'span' ); g.className = 'cn-sugg-badge'; g.textContent = 'empty infobox image'; head.appendChild( g ); }
        else if ( c.illustrated ) { var g2 = document.createElement( 'span' ); g2.className = 'cn-sugg-badge cn-sugg-badge-muted'; g2.textContent = 'already illustrated'; head.appendChild( g2 ); }
        row.appendChild( head );
        if ( c.note ) { var n = document.createElement( 'div' ); n.className = 'cn-sugg-note'; n.textContent = c.note; row.appendChild( n ); }
        var edit = document.createElement( 'a' ); edit.href = 'https://en.wikipedia.org/w/index.php?title=' + enc + '&action=edit'; edit.target = '_blank'; edit.rel = 'noopener'; edit.textContent = 'Open editor →'; edit.className = 'cn-sugg-link';
        row.appendChild( edit );
        return row;
    }

    function renderSuggestions( name, cands, quota, listEl ) {
        // An article "already illustrated" = has an infobox that already carries an
        // image. Those are poor targets, so hide them behind a toggle by default;
        // articles with an empty infobox image or no infobox stay visible.
        cands.forEach( function ( c ) { c.illustrated = ( c.hasInfobox === true && !c.emptyImage ); } );
        var primary = cands.filter( function ( c ) { return !c.illustrated; } );
        var hidden = cands.filter( function ( c ) { return c.illustrated; } );
        var good = primary.filter( function ( c ) { return c.emptyImage; } ).length;

        quota.innerHTML = 'Found <b>' + primary.length + '</b> candidate article' + ( primary.length === 1 ? '' : 's' ) +
            ( good ? '<b>' + good + '</b> with an empty infobox image (best targets).' : '.' ) +
            ' Add the picture to a fitting one, then reload this page, the ⭐ en-FP action appears once it is used in an article.';

        // Ready-to-paste file snippet.
        var snip = document.createElement( 'div' ); snip.className = 'cn-sugg-snip';
        var inp = document.createElement( 'input' ); inp.type = 'text'; inp.readOnly = true;
        inp.value = '[[File:' + name + '|thumb|' + name.replace( /\.[^.]+$/, '' ) + ']]';
        var copy = document.createElement( 'button' ); copy.type = 'button'; copy.className = 'cn-sugg-copy'; copy.textContent = 'Copy';
        copy.addEventListener( 'click', function () {
            inp.select();
            var done = function () { copy.textContent = 'Copied ✓'; setTimeout( function () { copy.textContent = 'Copy'; }, 1500 ); };
            if ( navigator.clipboard && navigator.clipboard.writeText ) { navigator.clipboard.writeText( inp.value ).then( done, function () { try { document.execCommand( 'copy' ); done(); } catch ( e ) {} } ); }
            else { try { document.execCommand( 'copy' ); done(); } catch ( e ) {} }
        } );
        snip.appendChild( inp ); snip.appendChild( copy );
        listEl.appendChild( snip );

        if ( !primary.length ) {
            var none = document.createElement( 'div' ); none.className = 'cn-sugg-note';
            none.textContent = hidden.length ? 'Every candidate already has an infobox image, see the ' + hidden.length + ' below.' : 'No article candidates without an image were found.';
            listEl.appendChild( none );
        }
        primary.forEach( function ( c ) { listEl.appendChild( suggestionRow( c ) ); } );

        if ( hidden.length ) {
            var wrap = document.createElement( 'div' ); wrap.className = 'cn-sugg-hidden'; wrap.style.display = 'none';
            hidden.forEach( function ( c ) { wrap.appendChild( suggestionRow( c ) ); } );
            var toggle = document.createElement( 'a' ); toggle.href = '#'; toggle.className = 'cn-sugg-toggle';
            toggle.textContent = 'Show ' + hidden.length + ' already-illustrated article' + ( hidden.length === 1 ? '' : 's' ) + ' ▾';
            toggle.addEventListener( 'click', function ( e ) {
                e.preventDefault();
                var open = wrap.style.display === 'none';
                wrap.style.display = open ? '' : 'none';
                toggle.textContent = ( open ? 'Hide ' : 'Show ' ) + hidden.length + ' already-illustrated article' + ( hidden.length === 1 ? '' : 's' ) + ( open ? ' ▴' : ' ▾' );
            } );
            listEl.appendChild( toggle );
            listEl.appendChild( wrap );
        }
    }

    function showSuggestArticlesDialog( fileTitle, api ) {
        var name = fileTitle.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var bare = name.replace( /\.[^.]+$/, '' );
        var m = buildModal( 'Find en.wp articles, <i>' + escapeAttr( name ) + '</i>' );
        if ( m.submitBtn ) m.submitBtn.style.display = 'none';
        m.body.innerHTML = '<section class="fpc-nominate-section"><div class="cn-quota">Looking for English Wikipedia articles this picture could illustrate…</div></section><div class="cn-sugg-list"></div>';
        var listEl = m.body.querySelector( '.cn-sugg-list' );
        var quota = m.body.querySelector( '.cn-quota' );
        var enApi = ( typeof mw.ForeignApi === 'function' ) ? new mw.ForeignApi( 'https://en.wikipedia.org/w/api.php' ) : null;
        var wd = ( typeof mw.ForeignApi === 'function' ) ? new mw.ForeignApi( 'https://www.wikidata.org/w/api.php' ) : null;

        api.get( { action: 'query', titles: fileTitle, prop: 'info|imageinfo', iiprop: 'extmetadata', iiextmetadatafilter: 'ImageDescription', format: 'json', formatversion: 2 } ).then( function ( r ) {
            var p = ( ( r.query || {} ).pages || [] )[ 0 ] || {};
            var pageid = p.pageid;
            var ii = p.imageinfo && p.imageinfo[ 0 ];
            var descHtml = ii && ii.extmetadata && ii.extmetadata.ImageDescription && ii.extmetadata.ImageDescription.value;
            var descTxt = '';
            if ( descHtml ) { var t = document.createElement( 'div' ); t.innerHTML = descHtml; descTxt = ( t.textContent || '' ).replace( /\s+/g, ' ' ).trim(); }

            var depictsP = ( pageid && wd ) ? fetchDepicts( pageid, api ).then( function ( qids ) {
                if ( !qids.length ) return [];
                return wd.get( { action: 'wbgetentities', ids: qids.join( '|' ), props: 'labels|descriptions|sitelinks', languages: 'en', sitefilter: 'enwiki', format: 'json', formatversion: 2 } ).then( function ( rr ) {
                    var ents = rr.entities || {};
                    return qids.map( function ( q ) {
                        var e = ents[ q ] || {};
                        var sl = e.sitelinks && e.sitelinks.enwiki && e.sitelinks.enwiki.title;
                        if ( !sl ) return null;
                        var lab = ( e.labels && e.labels.en && e.labels.en.value ) || sl;
                        var edesc = ( e.descriptions && e.descriptions.en && e.descriptions.en.value ) || '';
                        return { title: sl, why: 'depicts “' + lab + '”', note: edesc, src: 'depicts' };
                    } ).filter( Boolean );
                }, function () { return []; } );
            } ) : Promise.resolve( [] );

            var terms = queryTerms( bare, descTxt );
            var termSet = {}; terms.forEach( function ( w ) { termSet[ w.toLowerCase() ] = 1; } );
            var q = terms.slice( 0, 8 ).join( ' ' );
            var searchP = ( enApi && q ) ? enApi.get( { action: 'query', list: 'search', srsearch: q, srnamespace: 0, srlimit: 12, srprop: 'snippet', format: 'json', formatversion: 2 } ).then( function ( rr ) {
                return ( ( rr.query && rr.query.search ) || [] )
                    // Relevance gate: keep only results whose title shares a word
                    // with the file, drops loosely-matching full-text noise.
                    .filter( function ( s ) { return titleShares( s.title, termSet ); } )
                    .map( function ( s ) {
                        var snip = ( s.snippet || '' ).replace( /<[^>]+>/g, '' ).replace( /&[a-z]+;/g, ' ' ).replace( /\s+/g, ' ' ).trim();
                        return { title: s.title, why: 'text match', note: snip, src: 'search' };
                    } );
            }, function () { return []; } ) : Promise.resolve( [] );

            return Promise.all( [ depictsP, searchP ] ).then( function ( res ) {
                var byTitle = {}, cands = [];
                res[ 0 ].concat( res[ 1 ] ).forEach( function ( c ) {
                    var k = c.title.replace( /_/g, ' ' );
                    if ( byTitle[ k ] ) { if ( c.src === 'depicts' ) byTitle[ k ].why = c.why + ' · ' + byTitle[ k ].why; return; }
                    c.title = k; byTitle[ k ] = c; cands.push( c );
                } );
                if ( !cands.length ) { quota.textContent = 'No obvious article candidates found. Try adding a “depicts” statement on the file, then reopen this.'; return; }
                return flagEmptyInfobox( cands, enApi ).then( function () { renderSuggestions( name, cands, quota, listEl ); } );
            } );
        } ).catch( function () { quota.textContent = 'Could not gather candidates (network/API error).'; } );
    }

    function showPotdDialog( filePageName, user, dateStr, api, onDone ) {
        var fileTitle = filePageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var m = buildModal( 'Picture of the Day, <i>' + escapeAttr( fileTitle ) + '</i>' );
        m.body.innerHTML =
            '<section class="fpc-nominate-section">' +
            '  <div class="cn-quota">Next free date: <b>' + dateStr + '</b> (UTC)' +
            ( function () {
                var days = Math.round( ( Date.parse( dateStr + 'T00:00:00Z' ) - Date.now() ) / 86400000 );
                var months = Math.round( days / 30.4 );
                return days > 60 ? 'about <b>' + months + ' months</b> from now (POTD is scheduled far ahead; this is the earliest empty slot).' : 'the slot is currently empty.';
            }() ) +
            '</div>' +
            '</section>' +
            '<section class="fpc-nominate-section">' +
            '  <div class="fpc-nominate-section-title">English description</div>' +
            '  <textarea class="cn-potd-desc"></textarea>' +
            '  <div class="cn-hint">Goes into {{Potd description}}; also adds {{Picture of the day}} to the file page. ' +
            '    <b>Tip:</b> like other POTD entries, link the key terms, <code>{{w|Subject}}</code> or <code>[[:en:Place|Place]]</code>, and italicise titles/species (<code>\'\'…\'\'</code>); a plain line works but reads poorer. ' +
            '    Self-service per <a href="https://commons.wikimedia.org/wiki/Commons:Picture_of_the_day/Instructions" target="_blank">the POTD instructions</a>.</div>' +
            '</section>';
        var descInput = m.body.querySelector( '.cn-potd-desc' );
        descInput.placeholder = 'Loading the file\'s English description…';
        descInput.focus();
        fetchEnglishDescription( filePageName, api ).then( function ( d ) {
            descInput.placeholder = 'One or two sentences shown under the image.';
            if ( d && !descInput.value.trim() ) descInput.value = truncateDescription( d, 300 );
        } );

        m.submitBtn.addEventListener( 'click', function () {
            var desc = sanitizeWikiField( descInput.value );
            if ( !desc.ok ) {
                m.status.innerHTML = '<span style="color:#b91c1c">The description has ' + escapeAttr( desc.error ) + 'please fix it.</span>';
                descInput.focus(); return;
            }
            if ( !desc.value ) {
                m.status.innerHTML = '<span style="color:#b91c1c">Please add a short description.</span>';
                descInput.focus(); return;
            }
            // Sent, and out of the way. Three edits take a moment and there is
            // nothing left to decide while they run, so the dialog closes on
            // the press and the answer arrives as a notification. Nor does it
            // carry the user off to the template page afterwards: they were
            // reading a file page and that is where they stay. Both asked for
            // on 2026-09-25.
            //
            // The tab has to stay open for the edits to finish, as for any
            // page doing work in the background, so the notification is the
            // only thing that says they did.
            m.close();
            mw.notify( 'Scheduling ' + fileTitle + ' as Picture of the Day for ' +
                dateStr + '\u2026' );
            schedulePotd( filePageName, dateStr, desc.value, api ).then( function () {
                var said = document.createElement( 'span' );
                said.appendChild( document.createTextNode(
                    'Picture of the Day set for ' + dateStr + '. ' ) );
                var to = document.createElement( 'a' );
                to.href = mw.util.getUrl( POTD_PREFIX + dateStr );
                to.textContent = 'Open the template';
                said.appendChild( to );
                mw.notify( said, { autoHide: false } );
                if ( onDone ) {
                    onDone( dateStr );
                }
            } ).catch( function ( err ) {
                var msg = err && err.message ? err.message : ( err && err.error ? err.error.code + ': ' + err.error.info : String( err ) );
                // Not auto-hidden, and it names the date: the work stopped
                // half way through three edits and somebody has to know which
                // day to look at.
                mw.notify( 'Picture of the Day for ' + dateStr + ' was not set: ' +
                    msg, { type: 'error', autoHide: false } );
            } );
        } );
    }

    function schedulePotd( filePageName, dateStr, description, api ) {
        var name = filePageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var parts = dateStr.split( '-' ), Y = parts[ 0 ], M = parts[ 1 ], D = parts[ 2 ];
        var fnPage = POTD_PREFIX + dateStr;
        var descPage = POTD_PREFIX + dateStr + ' (en)';
        // 1) filename, re-check the slot is STILL free, then set it (never overwrite).
        return fetchPage( fnPage, api ).then( function ( fp ) {
            if ( !fp.missing && !potdFilenameEmpty( fp.wt ) ) {
                // Our OWN name already in the slot means an earlier attempt got
                // past this step and failed at the caption or the file page.
                // Skip ahead instead of refusing. Otherwise the retry reports
                // "filled by someone else", us, and the day stays scheduled
                // with an image and no caption, unfixable from the UI.
                if ( potdFilenameOf( fp.wt ) === name ) return null;
                throw new Error( 'The slot for ' + dateStr + ' was just filled by someone else, reopen to pick the next free date.' );
            }
            var fnText = '{{Potd filename|1=' + name +
                '\n<!--DON\'T EDIT BELOW THIS LINE. IT FILLS OUT THE REST FOR YOU. \n-->|2=' + Y + '|3=' + M + '|4=' + D + '}}';
            return api.postWithToken( 'csrf', {
                action: 'edit', title: fnPage, text: fnText,
                summary: 'Set Picture of the Day (' + dateStr + '): ' + name + ' via [[User:Wilfredor/commons-nominator.js|commons-nominator]]',
                basetimestamp: fp.basetimestamp || undefined, baserevid: fp.baserevid || undefined,
                assert: 'user', formatversion: 2
            } );
        } ).then( function () {
            var dText = '{{Potd description|1=' + description + '|2=en|3=' + Y + '|4=' + M + '|5=' + D + '}}';
            // Read first so the write can be pinned: this was the only one of
            // the three POTD edits with no conflict protection, so it would
            // blindly overwrite a caption written between our steps.
            return fetchPage( descPage, api ).then( function ( dp ) {
                return api.postWithToken( 'csrf', {
                    action: 'edit', title: descPage, text: dText,
                    summary: 'POTD description (' + dateStr + ') via [[User:Wilfredor/commons-nominator.js|commons-nominator]]',
                    basetimestamp: dp.basetimestamp || undefined, baserevid: dp.baserevid || undefined,
                    assert: 'user', formatversion: 2
                } );
            } );
        } ).then( function () {
            return fetchPage( filePageName, api ).then( function ( fpage ) {
                if ( /\{\{\s*Picture of the day\b/i.test( fpage.wt ) ) return null;
                return api.postWithToken( 'csrf', {
                    action: 'edit', title: filePageName,
                    prependtext: '{{Picture of the day|year=' + Y + '|month=' + M + '|day=' + D + '}}\n',
                    summary: 'Scheduled as Picture of the Day ' + dateStr + ' via [[User:Wilfredor/commons-nominator.js|commons-nominator]]',
                    basetimestamp: fpage.basetimestamp || undefined, baserevid: fpage.baserevid || undefined,
                    assert: 'user', formatversion: 2
                } );
            } );
        } );
    }

    // Splice the new line into the candidate list. Re-reads fresh wikitext,
    // re-checks the dup + 5/day guards against it (closing the precheck→submit
    // race), pins baserevid/basetimestamp, and inserts at the TOP of today's
    // gallery (creating today's date section if this is the day's first nom).
    function insertQicLine( filePageName, line, user, api ) {
        return insertQicLines( [ { title: filePageName, line: line } ], user, api );
    }

    /**
     * One read, one write, however many files.
     *
     * The candidate list is 216 KB and takes about 200 edits a day, so five
     * separate nominations are five reads and five writes of that page to add
     * five gallery lines. The resulting wikitext is identical either way, which
     * is why this is safe to group.
     *
     * What is NOT safe is holding nominations across time, which is the obvious
     * next idea and a worse one. A queue has to live in localStorage, and a
     * private window or another machine loses it with no sign; the 5-a-day cap
     * is enforced by reading the live page at the moment of writing, so a held
     * queue decides against stale numbers; and what sits in a queue is not
     * nominated, it is just sitting in a browser. Everything here happens
     * inside one click, so there is nothing to remember and nothing to lose.
     *
     * @param {Array} items [ { title, line } ], in the order they were picked
     * @param {string} user
     * @param {Object} api
     * @return {Promise<Object>} { done: [ titles ], refused: [ { title, why } ] }
     */
    function insertQicLines( items, user, api ) {
        // Asked here, of the one writer, and not left to whoever drew the
        // buttons. The single file path re-reads the file at the moment of the
        // click and refuses a Quality Image; this path trusted a map built when
        // the page was drawn, from a cached field, and filed a nomination for a
        // file that had been a Quality Image for years. A reviewer declined it
        // with "Already a QI", which is somebody else's minute spent on a
        // question this tool had the answer to.
        //
        // Whose work it is gets asked here too. A category page draws its
        // tick boxes without reading hundreds of file pages, and nothing read
        // them later either, so a ticked picture by somebody else went on the
        // list as the user's own (found 5 December 2026). It is five files at
        // most, one read each.
        var wanted = items.map( function ( it ) {
            return it.title;
        } );
        return Promise.all( [
            fetchAlreadyQi( wanted, api ),
            Promise.all( wanted.map( function ( t ) {
                return checkFileOwnWork( t, user, api );
            } ) )
        ] ).then( function ( r ) {
            var sorted = refuseBeforeWriting( items, r[ 0 ], r[ 1 ] );
            return insertQicLinesChecked( sorted.left, sorted.refused, user, api );
        } );
    }

    /**
     * Which files are refused before the candidate list is read.
     *
     * Pure so it can be tested. A file whose page could not be read is
     * refused too, because on a category page nothing else has asked whose
     * work it is.
     *
     * @param {Array} items [ { title, line } ]
     * @param {Object} promoted title: true for each Quality Image
     * @param {Array} owns the computeOwnWork() verdicts, in the order of items
     * @return {Object} { left: [ items ], refused: [ { title, why } ] }
     */
    function refuseBeforeWriting( items, promoted, owns ) {
        var left = [],
            refused = [];
        items.forEach( function ( it, i ) {
            var ow = owns[ i ];
            if ( promoted[ it.title ] ) {
                refused.push( { title: it.title, why: 'already a Quality Image' } );
            } else if ( !ow || ow.unknown ) {
                refused.push( { title: it.title, why: 'its page could not be read to see whose work it is' } );
            } else if ( !ow.isOwn ) {
                refused.push( { title: it.title, why: 'not your own work' +
                    ( ow.author && ow.author.username ? ', it credits ' + ow.author.username :
                        ow.uploader ? ', uploaded by ' + ow.uploader : '' ) } );
            } else {
                left.push( it );
            }
        } );
        return { left: left, refused: refused };
    }

    function insertQicLinesChecked( items, promotedRefusals, user, api ) {
        // The list is read even when every file was refused above, because the
        // caller sets its idea of today's count from what comes back and
        // answering 0 would hand it five slots it does not have.
        return fetchPage( QIC_LIST, api ).then( function ( data ) {
            var wt = data.wt, i;
            if ( wt === null || wt === undefined ) {
                throw new Error( 'The candidate list could not be read.' );
            }
            var sorted = qicPickWithinCap( wt, items, user ),
                take = sorted.take,
                refused = promotedRefusals.concat( sorted.refused ),
                // What the wiki says right now, which is the only number that
                // settles it. A second window has its own idea of the count and
                // both of them can be out of date.
                cntNow = countQicNomsToday( wt, user );
            if ( !take.length ) {
                return { done: [], refused: refused, used: cntNow };
            }
            var text = wt;
            // Written back to front so each insertion point is still valid, and
            // because each new line goes to the top of the gallery, this leaves
            // them in the order they were picked.
            for ( i = take.length - 1; i >= 0; i-- ) {
                text = qicWithLine( text, take[ i ].line );
            }
            var names = take.map( function ( t ) {
                return '[[:' + t.title.replace( /_/g, ' ' ) + ']]';
            } );
            return api.postWithToken( 'csrf', {
                action: 'edit',
                title: QIC_LIST,
                text: text,
                summary: 'Nominating ' + ( take.length > 1 ?
                    take.length + ' files for QI: ' + names.join( ', ' ) :
                    names[ 0 ] + ' for QI' ) +
                    ' (via [[User:Wilfredor/commons-nominator.js|commons-nominator]])',
                baserevid: data.baserevid,
                basetimestamp: data.basetimestamp,
                nocreate: 1,
                assert: 'user',
                formatversion: 2
            } ).then( function () {
                return { done: take.map( function ( t ) {
                    return t.title;
                } ), refused: refused, used: cntNow + take.length };
            } );
        } );
    }

    /**
     * Which of the offered files this edit may actually nominate.
     *
     * Pure, and separate from the writing, because this is the part that can
     * break a rule. The cap has to be counted once against the page as read
     * and then against what this same edit is about to add. Asking "is the
     * page's count below five" once per file passes five times over and puts
     * nine nominations under one date heading.
     *
     * @param {string} wt the candidate list as read
     * @param {Array} items [ { title, line } ]
     * @param {string} user
     * @return {Object} { take: [ items ], refused: [ { title, why } ] }
     */
    function qicPickWithinCap( wt, items, user ) {
        var refused = [], take = [], i,
            cnt = countQicNomsToday( wt, user );
        for ( i = 0; i < items.length; i++ ) {
            if ( qicAlreadyNominated( wt, items[ i ].title ) ) {
                refused.push( { title: items[ i ].title, why: 'already nominated' } );
            } else if ( cnt + take.length >= QIC_DAILY_CAP ) {
                refused.push( { title: items[ i ].title, why: 'daily cap' } );
            } else {
                take.push( items[ i ] );
            }
        }
        return { take: take, refused: refused };
    }

    /**
     * How many more may be ticked, and whether the ones already ticked fit.
     *
     * Pure so it can be tested, because the DOM version of this was wrong
     * twice: first it only blocked once the whole day was spent, then it read
     * the picked count before dropping the excess.
     *
     * `pickedCount` may exceed the allowance when the page was drawn before
     * the cap came back from the wiki, so the caller is told how many to drop
     * rather than being trusted to notice.
     *
     * @param {number} capUsed nominations already on the list today
     * @param {number} pickedCount boxes currently ticked
     * @return {Object} { left, room, drop, full }
     */
    function qicTickState( capUsed, pickedCount ) {
        var left = Math.max( 0, QIC_DAILY_CAP - ( capUsed || 0 ) ),
            drop = Math.max( 0, ( pickedCount || 0 ) - left ),
            kept = ( pickedCount || 0 ) - drop;
        return {
            left: left,
            drop: drop,
            room: Math.max( 0, left - kept ),
            full: kept >= left
        };
    }

    /** Put one gallery line at the top of today's section, creating it if new. */
    function qicWithLine( wt, line ) {
        var heading = '== ' + qicTodayHeadingText() + ' ==',
            mh = qicTodayHeadingRe().exec( wt );
        if ( mh ) {
            var secStart = mh.index + mh[ 0 ].length,
                nextSec = wt.slice( secStart ).search( /\n==[^=]/ ),
                secEnd = nextSec >= 0 ? secStart + nextSec : wt.length,
                // Tolerate gallery attributes (e.g. "<gallery mode=packed>").
                galRe = /<gallery\b[^>]*>/g;
            galRe.lastIndex = secStart;
            var gm = galRe.exec( wt );
            if ( !gm || gm.index >= secEnd ) {
                throw new Error( "Could not find today's <gallery> block." );
            }
            var insertAt = gm.index + gm[ 0 ].length;
            return wt.slice( 0, insertAt ) + '\n' + line + wt.slice( insertAt );
        }
        var block = '\n\n' + heading + '\n<gallery>\n' + line + '\n</gallery>\n',
            anchor = 'new nominations -->',
            aIdx = wt.indexOf( anchor );
        if ( aIdx >= 0 ) {
            var after = aIdx + anchor.length;
            return wt.slice( 0, after ) + block + wt.slice( after );
        }
        var nomH = wt.search( /^=\s*Nominations\s*=/m );
        if ( nomH < 0 ) {
            throw new Error( 'Could not locate the QIC nominations section.' );
        }
        var nl = wt.indexOf( '\n', nomH );
        return wt.slice( 0, nl + 1 ) + block + wt.slice( nl + 1 );
    }

    // ─── Nominating from a queue (asked by commons-sweep) ───────────────────

    /**
     * The request that tells, for up to fifty files at once, whether each is
     * a Quality Image, a picture and big enough. qiFactsFromPages reads it.
     *
     * @param {string[]} titles At most fifty
     * @return {Object} The query, for api.get
     */
    function qiFactsQuery( titles ) {
        return {
            action: 'query', prop: 'imageinfo|categories', iiprop: 'extmetadata|mediatype|size',
            iiextmetadatafilter: 'Assessments', clcategories: QI_CATEGORY, cllimit: 'max',
            titles: titles.join( '|' ), format: 'json', formatversion: 2
        };
    }

    /**
     * What a category page asks before it draws a QI tick box, and what the
     * queue asks before it takes a file: is it a Quality Image, is it a
     * picture of at least two megapixels, is it a featured picture.
     *
     * One function for both, so the queue is held to exactly the rules the
     * tick boxes are, and pure so the tests can hold them.
     *
     * @param {Object[]} pages query.pages of the answer to qiFactsQuery
     * @param {Object} [facts] { isQi: {}, isPicture: {}, fp: [] } to add to
     * @return {Object} facts, keyed by page title
     */
    function qiFactsFromPages( pages, facts ) {
        facts = facts || { isQi: {}, isPicture: {}, fp: [] };
        ( pages || [] ).forEach( function ( p ) {
            var ii = p.imageinfo && p.imageinfo[ 0 ];
            var ass = ii && ii.extmetadata && ii.extmetadata.Assessments && ii.extmetadata.Assessments.value;
            // The field is a pipe separated list, "quality|featured|potd",
            // so one request already answers both questions for every file
            // on the page. Nothing extra is fetched for the QI button.
            if ( ass && /quality/i.test( ass ) ) facts.isQi[ p.title ] = true;
            // And the categories themselves, in the same
            // request, because that field is computed from them
            // at parse time and then cached: it came back empty
            // for a file that had been a Quality Image for
            // years, the button was drawn, and a reviewer
            // declined the nomination with "Already a QI". See
            // fetchAlreadyQi for the measurement.
            if ( ( p.categories || [] ).length ) facts.isQi[ p.title ] = true;
            // Quality Image is a picture assessment with a size
            // floor, and a category holds neither only pictures
            // nor only large ones. Offering to nominate a two
            // hour webm was the first thing this did on a real
            // page.
            //
            // COM:IG: "Images should have at least 2 real
            // megapixels of information (with the exception of
            // animations, videos, and SVGs)". So a bitmap under
            // two megapixels is a near certain fail and gets no
            // button; an SVG is exempt from the floor and keeps
            // one. A file whose dimensions did not come back is
            // given the benefit of the doubt, because refusing
            // on missing data would hide good pictures.
            if ( ii && ii.mediatype === 'DRAWING' ) {
                facts.isPicture[ p.title ] = true;
            } else if ( ii && ii.mediatype === 'BITMAP' ) {
                facts.isPicture[ p.title ] = !ii.width || !ii.height ||
                    ( ii.width * ii.height ) >= QI_MIN_PIXELS;
            }
            if ( ass && /featured/i.test( ass ) ) facts.fp.push( p.title );
        } );
        return facts;
    }

    /**
     * Why a file of the queue is not nominated, before anything else is
     * asked of it, or null when it may go on.
     *
     * The code says what the caller can do about it. 'qi' and 'listed' are
     * done with: the file is a Quality Image already, or it is waiting on the
     * candidate list, so the sweep takes it out of the queue as it does the
     * ones it nominates. 'small' stays in the queue for its owner to look at.
     *
     * @param {string} title
     * @param {Object} facts What qiFactsFromPages found
     * @param {string} listWt The QIC candidate list as read
     * @return {Object|null} { title, code, why }
     */
    function queueRefusal( title, facts, listWt ) {
        if ( facts.isQi[ title ] ) {
            return { title: title, code: 'qi', why: 'already a Quality Image' };
        }
        if ( qicAlreadyNominated( listWt, title ) ) {
            return { title: title, code: 'listed', why: 'already nominated' };
        }
        if ( !facts.isPicture[ title ] ) {
            return { title: title, code: 'small', why: 'not a picture of at least two megapixels' };
        }
        return null;
    }

    /**
     * The code of one of insertQicLines' refusals, which only say why in
     * words. That writer asks again at the moment of writing, so a file can
     * be refused there that passed here a second earlier.
     *
     * @param {string} why
     * @return {string}
     */
    function refusalCode( why ) {
        var w = String( why || '' );
        if ( /Quality Image/.test( w ) ) return 'qi';
        if ( /already nominated/.test( w ) ) return 'listed';
        if ( /daily cap/.test( w ) ) return 'cap';
        if ( /not your own work/.test( w ) ) return 'notOwn';
        return 'unreadable';
    }

    /**
     * Nominate the first files of a queue that QIC will take, as many as
     * are left of today's five, in one edit.
     *
     * Asked by commons-sweep, the one button that also files the finished
     * FPC nominations and the promotion notices. The queue is the user's
     * own category, read oldest first by the caller; here each file is asked
     * what a category page asks before it draws a tick box, then whether it
     * is on the candidate list, then whose work it is, and the first ones
     * that pass are written by insertQicLines, which asks again at the
     * moment of writing. Files are read fifty at a time and only until
     * enough have passed, so a queue of three thousand costs one request
     * when its first five are good.
     *
     * @param {string[]} titles File titles, in the order to try them
     * @param {Object} api
     * @param {Object} [opts] { dryRun: nothing is written, onProgress( event ),
     *  max: at most this many, for a caller that reads its queue in parts }
     * @return {Promise<Object>} { done, picked, refused: [ { title, code, why } ],
     *  used, left, lines: { title: line } }
     */
    function nominateQueue( titles, api, opts ) {
        opts = opts || {};
        var say = opts.onProgress || function () {};
        var user = mw.config.get( 'wgUserName' );
        if ( !user ) {
            return Promise.reject( new Error( 'Not logged in.' ) );
        }
        return fetchPage( QIC_LIST, api ).then( function ( list ) {
            if ( list.missing || !list.wt ) {
                throw new Error( 'The candidate list could not be read.' );
            }
            var used = countQicNomsToday( list.wt, user ),
                left = Math.max( 0, Math.min( QIC_DAILY_CAP - used,
                    typeof opts.max === 'number' ? opts.max : QIC_DAILY_CAP ) ),
                picked = [],
                refused = [],
                at = 0;
            say( { kind: 'cap', used: used, left: left } );
            if ( !left ) {
                return { done: [], picked: [], refused: [], used: used, left: 0, lines: {} };
            }

            function nextBatch() {
                if ( picked.length >= left || at >= titles.length ) {
                    return Promise.resolve();
                }
                var batch = titles.slice( at, at + 50 );
                at += 50;
                return api.get( qiFactsQuery( batch ) ).then( function ( r ) {
                    var facts = qiFactsFromPages( ( r.query && r.query.pages ) || [] ),
                        maybe = [];
                    batch.forEach( function ( t ) {
                        var no = queueRefusal( t, facts, list.wt );
                        if ( no ) {
                            refused.push( no );
                            say( { kind: 'refused', title: t, code: no.code, why: no.why } );
                        } else {
                            maybe.push( t );
                        }
                    } );
                    return ownOnes( maybe, 0 );
                } ).then( nextBatch );
            }

            // One read per file, in order, and no more than needed.
            function ownOnes( maybe, k ) {
                if ( picked.length >= left || k >= maybe.length ) {
                    return Promise.resolve();
                }
                var t = maybe[ k ];
                return checkFileOwnWork( t, user, api ).then( function ( ow ) {
                    var no = refuseBeforeWriting( [ { title: t } ], {}, [ ow ] ).refused[ 0 ];
                    if ( no ) {
                        no.code = ow && !ow.unknown ? 'notOwn' : 'unreadable';
                        refused.push( no );
                        say( { kind: 'refused', title: t, code: no.code, why: no.why } );
                    } else {
                        picked.push( t );
                        say( { kind: 'picked', title: t, count: picked.length, left: left } );
                    }
                    return ownOnes( maybe, k + 1 );
                } );
            }

            return nextBatch().then( function () {
                // The description each nomination carries is the file's own,
                // shortened, as the category page writes it.
                return Promise.all( picked.map( function ( t ) {
                    return fetchEnglishDescription( t, api ).then( function ( d ) {
                        var clean = sanitizeWikiField( truncateDescription(
                            // Nobody reads these lines before they are saved, and an
                            // unclosed comment would hide the rest of the list.
                            ( d || '' ).replace( /[<>~]/g, '' ), QIC_DESC_MAX ) );
                        return { title: t, line: buildQicLine( t, clean.ok ? clean.value : '', user ) };
                    }, function () {
                        return { title: t, line: buildQicLine( t, '', user ) };
                    } );
                } ) );
            } ).then( function ( items ) {
                var lines = {};
                items.forEach( function ( it ) {
                    lines[ it.title ] = it.line;
                } );
                if ( opts.dryRun || !items.length ) {
                    return { done: [], picked: picked, refused: refused, used: used, left: left, lines: lines };
                }
                say( { kind: 'writing', count: items.length } );
                return insertQicLines( items, user, api ).then( function ( r ) {
                    return {
                        done: r.done,
                        picked: picked,
                        refused: refused.concat( r.refused.map( function ( x ) {
                            return { title: x.title, code: refusalCode( x.why ), why: x.why };
                        } ) ),
                        used: r.used,
                        left: left,
                        lines: lines
                    };
                } );
            } );
        } );
    }

    // ─── Valued Image Candidates (VIC) ──────────────────────────────────────
    // VIC nomination = create a per-file subpage with {{VIC}} (scope required),
    // then append the bare filename to the {{VICs}} list. No daily/open cap.
    // Per-scope uniqueness ("most valued image of its kind") is a reviewer
    // judgement; we surface it as a reminder, not a hard block.

    function vicAlreadyNominated( wt, filePageName ) {
        var name = filePageName.replace( /^File:/, '' );
        var esc = name.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ).replace( /[ _]/g, '[ _]' );
        return new RegExp( '\\n\\s*\\|\\s*' + esc + '\\s*(?:\\n|$)', 'i' ).test( '\n' + wt );
    }

    function setupVicNominateLink( api ) {
        var pageName = mw.config.get( 'wgPageName' ) || '';
        var user = mw.config.get( 'wgUserName' );
        if ( !user || !/^File:/.test( pageName ) ) return;
        var link = addFileActionLink( 'pt-vic-nominate', 'Ⓥ Nominate for VI',
            'Nominate this file for Valued Image' );
        if ( !link ) return;
        var assessState = checkFileAssessments( pageName, api );
        assessState.then( function ( a ) {
            if ( a.isVI ) {
                // VI is per-scope, so being a VI does NOT block a nomination for a
                // DIFFERENT scope, the link stays active; the tooltip just informs.
                ( link.closest( 'li' ) || link ).classList.add( 'cn-already' );
                link.title = 'Already a Valued Image, VI is per-scope, so you can still nominate it for a different scope.';
            }
        } ).catch( function () {} );

        link.addEventListener( 'click', function ( e ) {
            e.preventDefault();
            var old = link.textContent;
            link.textContent = 'Checking…';
            link.style.pointerEvents = 'none';
            Promise.all( [ assessState, fetchPage( VIC_LIST, api ) ] ).then( function ( r ) {
                link.textContent = old;
                link.style.pointerEvents = '';
                var assess = r[ 0 ];
                var list = r[ 1 ];
                if ( vicAlreadyNominated( list.wt, pageName ) ) {
                    alert( 'This file already has an open VIC nomination on the candidate list.' );
                    return;
                }
                // Already a VI? No popup, the tooltip already explains it is
                // per-scope; proceed straight to the dialog (new scope).
                showVicDialog( pageName, user, api );
            } ).catch( function () {
                link.textContent = old;
                link.style.pointerEvents = '';
                alert( 'Failed to check VIC preconditions (network or API error). Please retry in a moment.' );
            } );
        } );
    }

    function showVicDialog( filePageName, user, api ) {
        var fileTitle = filePageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var m = buildModal( 'Nominate <i>' + escapeAttr( fileTitle ) + '</i> for Valued Image' );
        m.body.innerHTML =
            '<section class="fpc-nominate-section">' +
            '  <div class="fpc-nominate-section-title">Scope <span class="fpc-nominate-section-hint">(required)</span></div>' +
            '  <select class="cn-vic-cat"><option value="">pick one of this file\'s categories to fill the scope</option></select>' +
            '  <textarea class="cn-vic-scope" placeholder="What this is the most valuable illustration OF, e.g. [[:Category:Foo|A short caption describing the subject]]"></textarea>' +
            '  <div class="cn-hint">The scope defines what the image illustrates. Only ONE image can be the ' +
            '    Valued Image of a given scope, so keep it specific. Please enable the ' +
            '    <a href="https://commons.wikimedia.org/wiki/Special:Preferences#mw-prefsection-gadgets" target="_blank">FastCCI gadget</a> ' +
            '    and check no similar-scope VI already exists.</div>' +
            '</section>' +
            '<section class="fpc-nominate-section">' +
            '  <div class="fpc-nominate-section-title">Orientation</div>' +
            '  <select class="cn-vic-orientation">' +
            '    <option value="landscape">landscape</option>' +
            '    <option value="portrait">portrait</option>' +
            '    <option value="panorama">panorama</option>' +
            '  </select>' +
            '</section>' +
            '<section class="fpc-nominate-section">' +
            '  <div class="fpc-nominate-section-title">Reason <span class="fpc-nominate-section-hint">(optional)</span></div>' +
            '  <textarea class="cn-vic-reason" placeholder="Why this image best illustrates the scope (optional)."></textarea>' +
            '</section>' +
            '<section class="fpc-nominate-section">' +
            '  <div class="fpc-nominate-section-title">Used in <span class="fpc-nominate-section-hint">(optional)</span></div>' +
            '  <textarea class="cn-vic-usedin" placeholder="Articles/pages that use this image, one per line."></textarea>' +
            '  <div class="cn-hint">If the image is already used in articles, listing them here <b>reinforces the value argument</b>. Auto-filled from the file\'s real usages, edit as you like. Not required to nominate.</div>' +
            '</section>';
        var scopeInput = m.body.querySelector( '.cn-vic-scope' );
        var reasonInput = m.body.querySelector( '.cn-vic-reason' );
        var orientInput = m.body.querySelector( '.cn-vic-orientation' );
        var catSelect = m.body.querySelector( '.cn-vic-cat' );
        var usedinInput = m.body.querySelector( '.cn-vic-usedin' );

        // Auto-fill "used in" from the file's real article usages (GlobalUsage).
        usedinInput.placeholder = 'Looking up where this image is used…';
        fetchVicUsedIn( filePageName, api ).then( function ( list ) {
            usedinInput.placeholder = 'Articles/pages that use this image, one per line.';
            if ( list && !usedinInput.value.trim() ) usedinInput.value = list;
        } );

        // Prefill the reason with the standard VIC wording (still editable).
        // Verified against promoted nominations: the reason is plain
        // "best in scope", the category lives in the separate scope= field and
        // is NOT repeated here.
        reasonInput.value = 'best in scope';

        // Populate the scope dropdown from the file's categories; picking one
        // writes a ready-made [[:Category:X|X]] scope that stays editable.
        fetchFileCategories( filePageName, api ).then( function ( cats ) {
            cats.forEach( function ( c ) {
                var o = document.createElement( 'option' );
                o.value = c; o.textContent = c;
                catSelect.appendChild( o );
            } );
        } );
        catSelect.addEventListener( 'change', function () {
            var c = catSelect.value;
            if ( c ) {
                scopeInput.value = '[[:Category:' + c + '|' + c + ']]';
                // Standard VIC reason is plain "best in scope" (the scope itself
                // is the scope= field, not repeated in the reason), keep it
                // unless the nominator typed something custom.
                if ( !reasonInput.value.trim() || /^best in scope\b/i.test( reasonInput.value.trim() ) ) {
                    reasonInput.value = 'best in scope';
                }
            }
            scopeInput.focus();
        } );
        scopeInput.focus();

        m.submitBtn.addEventListener( 'click', function () {
            var scope = sanitizeWikiField( scopeInput.value );
            if ( !scope.ok ) {
                m.status.innerHTML = '<span style="color:#b91c1c">The scope has ' +
                    escapeAttr( scope.error ) + 'please fix it.</span>';
                scopeInput.focus();
                return;
            }
            if ( !scope.value ) {
                m.status.innerHTML = '<span style="color:#b91c1c">A scope is required for a VIC nomination.</span>';
                scopeInput.focus();
                return;
            }
            var reason = sanitizeWikiField( reasonInput.value );
            if ( !reason.ok ) {
                m.status.innerHTML = '<span style="color:#b91c1c">The reason has ' +
                    escapeAttr( reason.error ) + 'please fix it.</span>';
                reasonInput.focus();
                return;
            }
            var usedin = sanitizeUsedIn( usedinInput.value );
            if ( !usedin.ok ) {
                m.status.innerHTML = '<span style="color:#b91c1c">The "used in" list has ' +
                    escapeAttr( usedin.error ) + 'please fix it.</span>';
                usedinInput.focus();
                return;
            }
            m.submitBtn.disabled = true;
            m.cancelBtn.disabled = true;
            m.status.textContent = 'Creating the VIC nomination subpage…';
            submitVic( filePageName, scope.value, reason.value, orientInput.value, usedin.value, api )
                .then( function ( subpageTitle ) {
                    m.status.textContent = 'Done! Opening your nomination…';
                    setTimeout( function () {
                        window.location.href = '/wiki/' + encodeURIComponent( subpageTitle );
                    }, 1000 );
                } )
                .catch( function ( err ) {
                    var msg = err && err.error ? ( err.error.code + ': ' + err.error.info )
                        : ( err && err.message ? err.message : String( err ) );
                    m.status.innerHTML = '<span style="color:#b91c1c"><b>Error:</b> ' + escapeAttr( msg ) + '</span>';
                    m.submitBtn.disabled = false;
                    m.cancelBtn.disabled = false;
                } );
        } );
    }

    // Canonical {{VIC}} subpage. subst:SUBPAGENAME / subst:VI-time / ~~~ are
    // resolved server-side by PST when this edit saves, which reproduces the
    // exact title encoding the site uses. The <noinclude>/<includeonly> switch
    // makes the page render {{VIC}} standalone and {{VIC-thumb}} when the
    // {{VICs}} list transcludes it.
    // `cleanScope` / `cleanReason` MUST already be sanitised by sanitizeWikiField
    // (balanced braces/brackets, top-level pipes neutralised), the dialog does
    // that and rejects invalid input, so the free text cannot close {{VIC}}
    // early or inject a stray template parameter.
    // Light multi-line sanitiser for the "used in" list. Balance/neutralise each
    // line via sanitizeWikiField but KEEP the line breaks (it is a bullet list).
    function sanitizeUsedIn( s ) {
        var lines = ( s || '' ).split( /\r?\n/ );
        var out = [];
        for ( var i = 0; i < lines.length; i++ ) {
            if ( !lines[ i ].trim() ) continue;
            var r = sanitizeWikiField( lines[ i ] );
            if ( !r.ok ) return r;
            out.push( r.value );
        }
        return { ok: true, value: out.join( '\n' ) };
    }

    // Build the "used in" bullet list from the file's GlobalUsage on content
    // (article, ns 0) pages of Wikipedias, as [[:lang:Title]] interwiki links.
    function fetchVicUsedIn( filePageName, api ) {
        return api.get( {
            action: 'query', prop: 'globalusage', titles: filePageName,
            gulimit: 'max', guprop: 'namespace', format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var p = r && r.query && r.query.pages && r.query.pages[ 0 ];
            var gu = ( p && p.globalusage ) || [];
            var out = [], seen = {};
            gu.forEach( function ( u ) {
                if ( String( u.ns ) !== '0' ) return; // article (content) namespace only
                var mw_ = ( u.wiki || '' ).match( /^([a-z-]+)\.wikipedia\.org$/ ); // Wikipedias
                if ( !mw_ ) return;
                var link = '* [[:' + mw_[ 1 ] + ':' + String( u.title ).replace( /_/g, ' ' ) + ']]';
                if ( !seen[ link ] ) { seen[ link ] = true; out.push( link ); }
            } );
            return out.slice( 0, 20 ).join( '\n' );
        }, function () { return ''; } );
    }

    function buildVicSubpage( cleanScope, cleanReason, orientation, cleanUsedIn ) {
        var orient = /^(landscape|portrait|panorama)$/.test( orientation ) ? orientation : 'landscape';
        var sc = ( cleanScope || '' ).trim();
        var rs = ( cleanReason || '' ).trim();
        var L = [];
        L.push( '<noinclude>=== {{subst:SUBPAGENAME}} ===' );
        L.push( '' );
        L.push( '{{VIC</noinclude><includeonly>{{VIC-thumb</includeonly>' );
        L.push( '|subpage={{subst:SUBPAGENAME}}' );
        L.push( '|image={{subst:SUBPAGENAME}}' );
        L.push( '|date={{subst:VI-time}}' );
        L.push( '|nominator=~~~' );
        L.push( '|scope=' + sc );
        L.push( '|orientation=' + orient + ' <!-- change to portrait or panorama if relevant -->' );
        var ui = ( cleanUsedIn || '' ).trim();
        L.push( ui ? '|usedin=\n' + ui : '|usedin=<!-- List of links to usages on Wikimedia project content pages (optional) -->' );
        L.push( '|status=nominated <!-- Change to supported, opposed or discussed as appropriate when adding reviews -->' );
        L.push( '|reason=' + ( rs ? rs : '<!-- Reason for nominating (optional) -->' ) );
        L.push( '|review=<!-- Itemized list of review comments. -->' );
        L.push( '}}' );
        return L.join( '\n' );
    }

    // Create the subpage FIRST (createonly), then append to the {{VICs}} list.
    // If the list append fails the subpage is left as an orphan, the error is
    // surfaced verbatim so the user can retry that step rather than re-creating.
    function submitVic( filePageName, scope, reason, orientation, usedin, api ) {
        var name = filePageName.replace( /^File:/, '' ).replace( /_/g, ' ' );
        var subpageTitle = VIC_SUBPAGE_PREFIX + name;
        var content = buildVicSubpage( scope, reason, orientation, usedin );
        return api.postWithToken( 'csrf', {
            action: 'edit',
            title: subpageTitle,
            text: content,
            summary: 'Nominating for VI (via [[User:Wilfredor/commons-nominator.js|commons-nominator]])',
            createonly: 1,
            assert: 'user',
            formatversion: 2
        } ).catch( function ( err ) {
            // Make a retry after a partial run resumable. If step 1 already
            // succeeded on an earlier click (orphan subpage) the API now rejects
            // with "articleexists". Treat that as "subpage already there" and
            // fall through to the list append, appendVicListEntry's own
            // idempotency guard completes the nomination instead of dead-ending.
            if ( err && err.error && err.error.code === 'articleexists' ) return null;
            throw err;
        } ).then( function () {
            return appendVicListEntry( name, api ).then( function () { return subpageTitle; } );
        } );
    }

    // Append "|<filename>" as the last entry inside {{VICs}}, immediately above
    // the "ADD NEW NOMINATIONS ABOVE THIS LINE" anchor. Pins baserevid; idem-
    // potent if the entry is already present.
    function appendVicListEntry( name, api ) {
        return fetchPage( VIC_LIST, api ).then( function ( data ) {
            var wt = data.wt;
            if ( vicAlreadyNominated( wt, 'File:' + name ) ) {
                return { skipped: true };
            }
            var anchor = '<!--ADD NEW NOMINATIONS ABOVE THIS LINE--->';
            var idx = wt.indexOf( anchor );
            if ( idx < 0 ) {
                throw new Error( 'Subpage was created, but the VIC list insertion anchor was not found,' +
                    'please add "|' + name + '" to the {{VICs}} list manually.' );
            }
            var newText = wt.slice( 0, idx ) + '|' + name + '\n' + wt.slice( idx );
            return api.postWithToken( 'csrf', {
                action: 'edit',
                title: VIC_LIST,
                text: newText,
                summary: 'Adding [[:File:' + name + ']] to the VIC candidate list ' +
                    '(via [[User:Wilfredor/commons-nominator.js|commons-nominator]])',
                baserevid: data.baserevid,
                basetimestamp: data.basetimestamp,
                nocreate: 1,
                assert: 'user',
                formatversion: 2
            } );
        } );
    }

    function injectStyles() {
        var css = [
            // Portlet link color hints depending on existing assessments.
            // QI = green, VI = blue, QI+VI = purple (synergy hint), already FP = greyed.
            '#pt-fpc-nominate.fpc-nominate-qi a { background:#d1fae5 !important; color:#047857 !important; font-weight:bold; }',
            '#pt-fpc-nominate.fpc-nominate-vi a { background:#dbeafe !important; color:#1d4ed8 !important; font-weight:bold; }',
            '#pt-fpc-nominate.fpc-nominate-qi-vi a { background:linear-gradient(135deg,#d1fae5,#dbeafe) !important; color:#5b21b6 !important; font-weight:bold; }',
            '#pt-fpc-nominate.fpc-nominate-already-fp a { background:#f3f4f6 !important; color:#9ca3af !important; text-decoration:line-through; cursor:not-allowed; }',
            // Nominate-for-FP dialog (modal triggered by portlet link).
            '.fpc-archiver-nominate-overlay { position:fixed; inset:0; background:rgba(15,23,42,0.5); backdrop-filter:blur(2px); -webkit-backdrop-filter:blur(2px); z-index:10000; display:flex; align-items:center; justify-content:center; padding:24px; }',
            // Dialog is resizable via the bottom-right corner. min sizes keep
            // it usable, max sizes keep it within viewport.
            '.fpc-archiver-nominate-dialog { background:#fff; color:#0f172a; border-radius:8px; width:min(1180px, calc(100vw - 48px)); height:min(720px, calc(100vh - 48px)); min-width:640px; min-height:480px; max-width:calc(100vw - 48px); max-height:calc(100vh - 48px); display:flex; flex-direction:column; box-shadow:0 20px 60px rgba(0,0,0,0.35); font-size:14px; line-height:1.4; overflow:hidden; resize:both; }',
            // Header: single compact bar with title + close button.
            '.fpc-archiver-nominate-dialog .fpc-nominate-header { display:flex; align-items:center; gap:12px; padding:12px 18px; background:#f8fafc; border-bottom:1px solid #e2e8f0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-title { font-size:15px; font-weight:bold; color:#0f172a; flex:1; min-width:0; line-height:1.3; word-break:break-word; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-title i { font-style:normal; color:#1e3a8a; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-close { background:none; border:none; color:#64748b; font-size:22px; line-height:1; padding:2px 8px; cursor:pointer; border-radius:4px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-close:hover { background:#e2e8f0; color:#0f172a; }',
            // Body: two columns side by side. Each column scrolls independently
            // so a long readiness list doesn\'t push the form off-screen.
            '.fpc-archiver-nominate-dialog .fpc-nominate-body { display:flex; gap:0; flex:1; min-height:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-col-form { flex:0 0 44%; min-width:0; padding:14px 20px 18px; overflow-y:auto; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-col-readiness { flex:1; min-width:0; padding:14px 20px 18px; background:#fafbfc; border-left:1px solid #e2e8f0; overflow-y:auto; }',
            '@media (max-width:820px) { .fpc-archiver-nominate-dialog { min-width:unset; width:calc(100vw - 32px); } .fpc-archiver-nominate-dialog .fpc-nominate-body { flex-direction:column; } .fpc-archiver-nominate-dialog .fpc-nominate-col-form, .fpc-archiver-nominate-dialog .fpc-nominate-col-readiness { flex:1 1 auto; } .fpc-archiver-nominate-dialog .fpc-nominate-col-readiness { border-left:none; border-top:1px solid #e2e8f0; } }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-section { margin:0 0 14px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-section-title { font-size:12.5px; font-weight:bold; color:#475569; text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-section-hint { font-size:11.5px; color:#94a3b8; font-weight:normal; text-transform:none; letter-spacing:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-comment { width:100%; box-sizing:border-box; height:80px; padding:8px 10px; font-family:inherit; font-size:13px; border:1px solid #cbd5e1; border-radius:5px; resize:vertical; line-height:1.4; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-comment:focus { outline:none; border-color:#1d4ed8; box-shadow:0 0 0 2px rgba(29,78,216,0.15); }',
            // Options row (self-support + notify).
            '.fpc-archiver-nominate-dialog .fpc-nominate-options { display:flex; flex-direction:column; gap:6px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-option { display:flex; align-items:center; gap:8px; font-size:13px; color:#334155; padding:6px 10px; background:#f8fafc; border-radius:5px; cursor:pointer; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-option:hover { background:#f1f5f9; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-option input { margin:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-option code { background:#e0e7ff; color:#3730a3; padding:1px 5px; border-radius:3px; font-size:0.9em; }',
            // Footer.
            '.fpc-archiver-nominate-dialog .fpc-nominate-footer { padding:10px 18px; border-top:1px solid #e2e8f0; background:#fff; display:flex; align-items:center; gap:12px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-actions { display:flex; gap:8px; margin-left:auto; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-hint { color:#0e7490; font-size:12px; margin:6px 0 0; background:#ecfeff; padding:6px 10px; border-radius:4px; border-left:3px solid #06b6d4; }',
            // Live-search autocomplete dropdown under the Gallery input.
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-wrap { position:relative; margin-top:4px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery { width:100%; padding:6px 8px; box-sizing:border-box; font-family:inherit; font-size:inherit; border:1px solid #d1d5db; border-radius:3px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery:focus { outline:none; border-color:#1e40af; box-shadow:0 0 0 2px rgba(30,64,175,0.15); }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-suggest { position:absolute; top:100%; left:0; right:0; background:#fff; border:1px solid #d1d5db; border-top:none; border-radius:0 0 3px 3px; max-height:240px; overflow-y:auto; z-index:10001; box-shadow:0 4px 12px rgba(0,0,0,0.12); }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-suggest-item { padding:6px 10px; cursor:pointer; font-size:0.9em; color:#111827; border-bottom:1px solid #f3f4f6; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-suggest-item:last-child { border-bottom:none; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-suggest-item:hover, .fpc-archiver-nominate-dialog .fpc-nominate-gallery-suggest-item.active { background:#eff6ff; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-suggest-item mark { background:#fde68a; color:#92400e; padding:0 1px; border-radius:2px; }',
            // Tree-browser panel under the input.
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree { margin-top:6px; border:1px solid #d1d5db; border-radius:4px; background:#fff; max-height:340px; overflow-y:auto; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-crumbs { padding:6px 10px; background:#f9fafb; border-bottom:1px solid #e5e7eb; font-size:0.88em; color:#374151; position:sticky; top:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-crumbs a { color:#1e40af; text-decoration:none; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-crumbs a:hover { text-decoration:underline; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-sep { color:#9ca3af; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-pick-here { display:block; width:calc(100% - 16px); margin:8px; padding:6px 10px; background:#ecfdf5; border:1px solid #6ee7b7; color:#065f46; border-radius:3px; cursor:pointer; text-align:left; font-size:0.88em; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-pick-here:hover { background:#d1fae5; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-body { display:flex; gap:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-col { flex:1; min-width:0; padding:4px 0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-col + .fpc-nominate-gallery-tree-col { border-left:1px solid #e5e7eb; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-colhead { padding:4px 10px; font-size:0.78em; text-transform:uppercase; color:#6b7280; letter-spacing:0.04em; font-weight:bold; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-item { padding:6px 10px; cursor:pointer; font-size:0.9em; color:#111827; line-height:1.3; display:flex; align-items:flex-start; gap:10px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-icon { width:22px; height:22px; object-fit:contain; flex-shrink:0; margin-top:1px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-icon-fallback { width:22px; display:inline-block; text-align:center; flex-shrink:0; margin-top:1px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-text { flex:1; min-width:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-name { font-weight:500; color:#111827; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-desc { font-size:11px; color:#94a3b8; line-height:1.3; margin-top:1px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-desc:empty { display:none; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-item:hover { background:#eff6ff; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-section { color:#5b21b6; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-loading, .fpc-archiver-nominate-dialog .fpc-nominate-gallery-tree-empty { padding:14px; color:#6b7280; font-size:0.88em; text-align:center; }',
            '.fpc-archiver-nominate-dialog button { padding:8px 16px; border:1px solid #cbd5e1; background:#fff; border-radius:5px; cursor:pointer; font-size:13px; font-weight:500; color:#334155; transition:background 0.12s, border-color 0.12s, transform 0.06s; }',
            '.fpc-archiver-nominate-dialog button:hover { background:#f1f5f9; border-color:#94a3b8; }',
            '.fpc-archiver-nominate-dialog button:active { transform:translateY(1px); }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-submit { background:linear-gradient(180deg,#2563eb,#1d4ed8); color:#fff; border-color:#1e3a8a; padding:8px 20px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-submit:hover { background:linear-gradient(180deg,#1d4ed8,#1e3a8a); border-color:#1e3a8a; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-submit:disabled { background:#94a3b8; cursor:default; border-color:#94a3b8; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-status { font-size:12.5px; color:#475569; flex:1; min-width:0; }',
            // Samples-of-this-category panel (right column, top).
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-section { margin:0 0 18px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-body { font-size:12.5px; color:#475569; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(110px, 1fr)); gap:6px; margin-top:4px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-thumb { display:block; aspect-ratio:1/1; background:#e2e8f0; border-radius:4px; overflow:hidden; border:1px solid #e2e8f0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-thumb img { width:100%; height:100%; object-fit:cover; display:block; transition:transform 0.18s; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-thumb:hover img { transform:scale(1.06); }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-meta { margin-top:8px; font-size:11px; color:#94a3b8; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-meta a { color:#1d4ed8; text-decoration:none; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-empty { font-size:12px; color:#94a3b8; padding:8px 0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-samples-empty a { color:#1d4ed8; text-decoration:none; }',
            // Pre-submit readiness panel (verdict pill + N key signals).
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-section { margin:0; padding:0; padding-top:14px; border-top:1px solid #e2e8f0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-pill { display:inline-block; padding:3px 10px; border-radius:12px; font-weight:bold; font-size:0.88em; }',
            '.fpc-archiver-nominate-dialog .fpc-ready-ok { background:#d1fae5; color:#047857; border:1px solid #6ee7b7; }',
            '.fpc-archiver-nominate-dialog .fpc-ready-borderline { background:#fef3c7; color:#92400e; border:1px solid #fbbf24; }',
            '.fpc-archiver-nominate-dialog .fpc-ready-risky { background:#fee2e2; color:#991b1b; border:1px solid #f87171; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-lines { margin:10px 0 0; padding:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-line { display:flex; gap:10px; padding:10px 12px; background:#fff; border:1px solid #e2e8f0; border-radius:5px; margin-bottom:6px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-line-critical { border-color:#fca5a5; background:#fef2f2; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-badge { width:20px; height:20px; flex-shrink:0; border-radius:50%; display:flex; align-items:center; justify-content:center; font-weight:bold; font-size:12px; line-height:1; }',
            '.fpc-archiver-nominate-dialog .fpc-readiness-badge-warn { background:#fef3c7; color:#92400e; }',
            '.fpc-archiver-nominate-dialog .fpc-readiness-badge-crit { background:#fee2e2; color:#991b1b; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-line-body { flex:1; min-width:0; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-line-name { font-weight:bold; font-size:13px; color:#0f172a; margin-bottom:3px; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-line-note { font-size:12px; line-height:1.45; color:#475569; }',
            '.fpc-archiver-nominate-dialog .fpc-nominate-readiness-more { margin-top:6px; font-size:11.5px; color:#94a3b8; font-style:italic; text-align:center; }',
            // Rule-11 banner shown on FPC subpage creation when user is over limit.
            '.fpc-archiver-2nom-banner { background:#fef3c7; border:2px solid #d97706; color:#7c2d12; padding:14px 18px; margin:12px 0 18px; border-radius:6px; line-height:1.5; }',
            '.fpc-archiver-2nom-banner .fpc-archiver-2nom-head { font-size:1.05em; font-weight:bold; margin-bottom:6px; }',
            '.fpc-archiver-2nom-banner ul { margin:6px 0 8px 24px; }',
            // commons-nominator: QIC/VIC portlet hints + compact dialog.
            '#pt-qic-nominate.cn-already a, #pt-vic-nominate.cn-already a, #pt-qic-nominate.cn-notown a { color:#9ca3af !important; }',
            '.cn-disabled a { cursor:default !important; opacity:0.6; text-decoration:none !important; }',
            '.cn-fpc-rename-btn { margin-left:10px; padding:3px 8px; font-size:12px; line-height:1.2; border:1px solid #a2a9b1; border-radius:3px; background:#f8f9fa; color:#202122; cursor:pointer; vertical-align:middle; }',
            '.cn-fpc-rename-btn:hover { background:#fff; border-color:#72777d; }',
            '.cn-rename-form { display:grid; gap:10px; min-width:min(560px, 82vw); }',
            '.cn-rename-form label { display:grid; gap:4px; font-size:12px; font-weight:700; color:#334155; }',
            '.cn-rename-form input { box-sizing:border-box; width:100%; padding:7px 9px; border:1px solid #cbd5e1; border-radius:5px; font-size:13px; font-weight:400; color:#0f172a; background:#fff; }',
            '.cn-rename-form input[readonly] { background:#f8fafc; color:#475569; }',
            '.cn-rename-plan { margin-top:2px; padding:10px 12px; border:1px solid #e2e8f0; border-radius:5px; background:#f8fafc; font-size:12.5px; color:#334155; }',
            '.cn-rename-plan ul { margin:6px 0 0 18px; padding:0; }',
            '.cn-cat-actions { margin:3px 0 2px; text-align:center; line-height:1.4; }',
            '.cn-tick-wrap { display:inline-block; vertical-align:middle; margin:0 4px 0 0; }',
            // The hover has to land here and not on the box, or the disabled
            // box swallows it and the explanation is never shown.
            '.cn-tick-wrap-off { cursor:not-allowed; }',
            '.cn-tick-wrap-off .cn-cat-tick { pointer-events:none; }',
            '.cn-cat-tick { vertical-align:middle; margin:0; cursor:pointer; }',
            '.cn-cat-pending { display:inline-block; padding:1px 6px; border-radius:2px;',
            '  background:#eaecf0; color:#54595d; font-size:.85em; }',
            '.cn-cat-tick:disabled { cursor:not-allowed; opacity:.45; }',
            // Fixed, because the point of ticking several thumbnails is that
            // you scroll while you do it, and a button that scrolls away is a
            // button you have to go and find again.
            '.cn-pick-bar { position:fixed; z-index:90; right:16px; bottom:16px;',
            '  display:flex; align-items:center; gap:8px; padding:8px 12px;',
            '  background:#fff; border:1px solid #a2a9b1; border-radius:4px;',
            '  box-shadow:0 2px 8px rgba(0,0,0,.2); font-size:.9em; }',
            '.cn-pick-go { padding:5px 12px; border:1px solid #3366cc; border-radius:2px;',
            '  background:#3366cc; color:#fff; cursor:pointer; font-weight:600; }',
            '.cn-pick-go:disabled { background:#c8ccd1; border-color:#c8ccd1; cursor:default; }',
            '.cn-pick-note { color:#54595d; }',
            '@media (prefers-color-scheme: dark) {',
            '  .cn-pick-bar { background:#202122; border-color:#54595d; color:#eaecf0; }',
            '  .cn-pick-note { color:#a2a9b1; }',
            '}',
            '.cn-cat-link { display:inline-block; margin:1px 3px; padding:1px 7px; font-size:11px; font-weight:600; border-radius:9px; background:#1f2937; color:#fff !important; text-decoration:none !important; cursor:pointer; }',
            '.cn-cat-link:hover { background:#374151; }',
            // QI nomination. A plain file gets a quiet grey pill; a featured
            // picture that is still not a quality image gets a filled green one,
            // because that is the case worth acting on and it has to read as
            // different from a beat away rather than on hover.
            // The QI pill is the LABEL of its own tick box, so the two sit on
            // one line and the whole pill is the target.
            '.cn-cat-link.cn-cat-qi { background:#6b7280; display:inline-flex; align-items:center; }',
            '.cn-cat-link.cn-cat-qi .cn-cat-tick { width:12px; height:12px; }',
            '.cn-cat-link.cn-cat-qi:hover { background:#4b5563; }',
            '.cn-cat-link.cn-cat-qi-fp { background:#15803d; box-shadow:0 0 0 2px #bbf7d0; }',
            '.cn-cat-link.cn-cat-qi-fp:hover { background:#166534; }',
            // The daily cap is spent. Still visible, so the picture is not
            // silently forgotten, but plainly not pressable.
            '.cn-cat-link.cn-cat-qi-off, .cn-cat-link.cn-cat-qi-off:hover { background:#d1d5db; color:#6b7280 !important; cursor:default; box-shadow:none; }',
            '.cn-cat-link.cn-cat-enfp { background:#b45309; }',
            '.cn-cat-link.cn-cat-enfp:hover { background:#92400e; }',
            '.cn-cat-flag { display:inline-block; margin:1px 3px; padding:1px 7px; font-size:11px; font-weight:600; border-radius:9px; background:#e2e8f0; color:#475569; cursor:default; }',
            '.cn-cat-link.cn-cat-find { background:#0f766e; }',
            '.cn-cat-link.cn-cat-find:hover { background:#115e59; }',
            '.cn-sugg-snip { display:flex; gap:6px; margin:0 0 10px; }',
            '.cn-sugg-snip input { flex:1; min-width:0; padding:6px 8px; font-size:12px; border:1px solid #cbd5e1; border-radius:5px; background:#f8fafc; color:#334155; }',
            '.cn-sugg-copy { padding:6px 12px; border:0; border-radius:5px; background:#1d4ed8; color:#fff; font-weight:600; cursor:pointer; }',
            '.cn-sugg-copy:hover { background:#1e40af; }',
            '.cn-sugg-row { padding:8px 0; border-top:1px solid #eef2f7; }',
            '.cn-sugg-row.cn-sugg-good { background:#f0fdf4; margin:0 -8px; padding:8px; border-top:0; border-radius:6px; }',
            '.cn-sugg-head { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }',
            '.cn-sugg-title { color:#1d4ed8; font-weight:600; font-size:13px; }',
            '.cn-sugg-src { font-size:10.5px; font-weight:600; padding:1px 6px; border-radius:8px; background:#e2e8f0; color:#475569; }',
            '.cn-sugg-src-depicts { background:#ede9fe; color:#6d28d9; }',
            '.cn-sugg-badge { font-size:10.5px; font-weight:700; padding:1px 6px; border-radius:8px; background:#16a34a; color:#fff; }',
            '.cn-sugg-badge-muted { background:#cbd5e1 !important; color:#475569 !important; }',
            '.cn-sugg-note { font-size:12px; color:#64748b; line-height:1.4; margin:3px 0 2px; }',
            '.cn-sugg-link { font-size:12px; color:#0f766e; font-weight:600; }',
            '.cn-sugg-toggle { display:inline-block; margin:10px 0 2px; font-size:12px; font-weight:600; color:#475569; }',
            '.cn-sugg-hidden .cn-sugg-row { opacity:0.72; }',
            '.cn-enfp-cat, .cn-enfp-creator { width:100%; box-sizing:border-box; padding:6px 8px; font-size:13px; border:1px solid #cbd5e1; border-radius:5px; }',
            '.cn-quota.cn-quota-warn { background:#fffbeb; border-color:#fcd34d; color:#78350f; }',
            '.cn-enfp-grid { display:flex; gap:14px; align-items:flex-start; }',
            '.cn-enfp-grid .cn-enfp-fields { flex:1; min-width:0; }',
            '.cn-enfp-thumb { flex:0 0 168px; width:168px; text-align:center; }',
            '.cn-enfp-thumb img { max-width:100%; border-radius:6px; border:1px solid #e2e8f0; background:#f8fafc; display:block; }',
            '.cn-enfp-thumb-cap { margin-top:4px; font-size:11px; color:#64748b; line-height:1.35; word-break:break-word; }',
            '.cn-enfp-preview { margin:0; padding:8px 10px; background:#0f172a; color:#e2e8f0; border-radius:5px; font-size:11.5px; line-height:1.5; white-space:pre-wrap; word-break:break-word; max-height:190px; overflow:auto; }',
            '@media (max-width:520px){ .cn-enfp-grid { display:block; } .cn-enfp-thumb { width:auto; margin-bottom:10px; } }',
            '.cn-wd-row { padding:6px 0; border-top:1px solid #eef2f7; font-size:13px; }',
            '.cn-wd-row:first-child { border-top:0; }',
            '.cn-wd-row a { color:#1d4ed8; }',
            '.cn-wd-has { color:#64748b; font-style:italic; }',
            '.cn-wd-set { margin-left:6px; padding:3px 10px; background:#0d9488; color:#fff; border:0; border-radius:4px; font-weight:600; cursor:pointer; }',
            '.cn-wd-set:hover { background:#0f766e; }',
            '.cn-wd-set:disabled { opacity:0.6; cursor:default; }',
            '.cn-wd-done { color:#0d9488; font-weight:700; }',
            '.fpc-archiver-nominate-dialog.cn-compact-dialog { width:min(560px, calc(100vw - 48px)); height:auto; max-height:min(640px, calc(100vh - 48px)); min-width:unset; min-height:unset; resize:none; }',
            '.fpc-archiver-nominate-dialog.cn-compact-dialog .cn-compact-body { display:block; padding:16px 20px; overflow-y:auto; }',
            '.fpc-archiver-nominate-dialog .cn-compact-body textarea { width:100%; box-sizing:border-box; min-height:64px; padding:8px 10px; font-family:inherit; font-size:13px; border:1px solid #cbd5e1; border-radius:5px; resize:vertical; line-height:1.4; }',
            '.fpc-archiver-nominate-dialog .cn-compact-body textarea:focus, .fpc-archiver-nominate-dialog .cn-compact-body select:focus { outline:none; border-color:#1d4ed8; box-shadow:0 0 0 2px rgba(29,78,216,0.15); }',
            '.fpc-archiver-nominate-dialog .cn-compact-body select { padding:6px 8px; font-family:inherit; font-size:13px; border:1px solid #cbd5e1; border-radius:5px; }',
            '.fpc-archiver-nominate-dialog .cn-hint { color:#475569; font-size:12px; margin-top:6px; line-height:1.45; }',
            '.fpc-archiver-nominate-dialog .cn-hint a { color:#1d4ed8; }',
            '.fpc-archiver-nominate-dialog .cn-quota { font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:5px; padding:8px 10px; }',
            ''
        ].join( '\n' );
        var s = document.createElement( 'style' );
        s.textContent = css;
        document.head.appendChild( s );
    }

    // What another script may ask of this one: commons-sweep nominates from
    // the user's queue with it, on whatever page its button is pressed. Fired
    // last, once every constant above has its value, and mw.hook remembers
    // the firing, so a script that loads after this one still receives it.
    // ─── VIC from a queue (asked by commons-sweep) ──────────────────────────
    // VIC has no limit of its own (checked on its pages on 2026-12-17), so
    // this one is measured on how people nominate there: 303 nominations by
    // 31 users from 17 November to 17 December 2026, about ten a day for the
    // whole project; the busiest nominator made 64, two on a median day and
    // never more than four. Two a day and ten a week keeps one person's queue
    // under that, and pressing twice in a day does not get round it.
    var VIC_PER_RUN = 2;
    var VIC_WEEKLY_CAP = 10;
    // Between two nominations, each of them two edits.
    var VIC_PAUSE_MS = 1500;
    // How many files one press checks, refused ones included: three reads
    // each, so a queue of refusals cannot turn one press into hundreds.
    var VIC_CHECK_LIMIT = 40;

    // The pre-analysis of the user's own pictures: one entry per file, with
    // the scope found for it. Written from outside this script, read here.
    function vicPlanTitle( user ) {
        return 'User:' + user + '/vic-candidates.json';
    }

    /**
     * The scope written into {{VIC}}: the category, shown with its Wikidata
     * item's English label and qualified by the item's description, the way
     * nominators write a scope by hand. Without an item, the category alone.
     *
     * @param {string} category With or without the namespace
     * @param {string} [label]
     * @param {string} [description]
     * @return {string} Wikitext, '' for no category
     */
    function vicScopeText( category, label, description ) {
        var cat = String( category || '' ).replace( /^\s*Category\s*:/i, '' ).replace( /_/g, ' ' ).trim();
        if ( !cat || /[\[\]|{}<>~#]/.test( cat ) ) return '';
        // Wikidata is edited by anyone: nothing that wikitext reads, links,
        // templates, tags, comments or a signature, gets through from it.
        var shown = String( label || '' ).replace( /[\[\]|{}<>~]/g, '' ).trim() || cat;
        var desc = String( description || '' ).replace( /[\[\]|{}<>~]/g, '' ).trim();
        return '[[:Category:' + cat + '|' + shown + ']]' + ( desc ? ' (' + desc + ')' : '' );
    }

    /** English labels and descriptions of Wikidata items; {} when it cannot be read. */
    function fetchWikidataLabels( qids ) {
        var ids = qids.filter( function ( q, i ) { return /^Q\d+$/.test( q ) && qids.indexOf( q ) === i; } );
        if ( !ids.length || typeof fetch !== 'function' ) return Promise.resolve( {} );
        var url = 'https://www.wikidata.org/w/api.php?' + new URLSearchParams( {
            action: 'wbgetentities', ids: ids.slice( 0, 50 ).join( '|' ), props: 'labels|descriptions',
            languages: 'en', format: 'json', origin: '*'
        } ).toString();
        return fetch( url ).then( function ( r ) { return r.json(); } ).then( function ( d ) {
            var out = {};
            Object.keys( ( d && d.entities ) || {} ).forEach( function ( q ) {
                var e = d.entities[ q ];
                out[ q ] = {
                    label: e.labels && e.labels.en ? e.labels.en.value : '',
                    description: e.descriptions && e.descriptions.en ? e.descriptions.en.value : ''
                };
            } );
            return out;
        } ).catch( function () { return {}; } );
    }

    /**
     * Whether a category already holds a Valued Image. Search answers this,
     * the name with underscores and no quotes: quoted, an OR of categories
     * found nothing (measured on 2026-12-17).
     */
    function vicScopeTaken( category, api ) {
        var name = String( category || '' ).replace( /^\s*Category\s*:/i, '' ).trim().replace( / /g, '_' );
        // A quote ends the name early; an answer without a count is no answer.
        if ( !name || /"/.test( name ) ) return Promise.reject( new Error( 'unsearchable category' ) );
        // A VI filed in a subcategory still holds the scope when its {{VI}}
        // names this category, as it does on four of 214 queued files
        // checked on 2026-12-17; incategory alone does not reach it.
        var spaced = name.replace( /_/g, ' ' ),
            pattern = spaced.replace( /[.*+?^${}()|[\]\\\/]/g, '\\$&' );
        function count( srsearch ) {
            return api.get( {
                action: 'query', list: 'search', srsearch: srsearch,
                srnamespace: 6, srlimit: 1, srinfo: 'totalhits', srprop: '', format: 'json', formatversion: 2
            } ).then( function ( r ) {
                var info = r && r.query && r.query.searchinfo;
                if ( !info || typeof info.totalhits !== 'number' ) throw new Error( 'no search count' );
                return info.totalhits;
            } );
        }
        return Promise.all( [
            count( 'hastemplate:VI incategory:' + name ),
            count( 'hastemplate:VI insource:/\\{\\{ *VI *\\|[^\\n]*' + pattern + '/' ),
            // The same two for a Valued Image whose {{VI}} went into one
            // {{Assessments}} with its other awards, scope and all.
            count( 'hastemplate:Assessments insource:/valued *= *1/ incategory:' + name ),
            count( 'hastemplate:Assessments insource:/val-cat *=[^\\n]*' + pattern + '/' )
        ] ).then( function ( n ) {
            return n.some( function ( hits ) { return hits > 0; } );
        } );
    }

    /**
     * How many VIC nominations the user has opened today (UTC) and in the
     * last seven days, from the nomination subpages among their new pages.
     *
     * @return {Promise<Object>} { today, week }
     */
    function vicNominationsMade( user, api ) {
        var now = new Date(),
            dayStart = Date.UTC( now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() ),
            weekStart = Date.now() - 7 * 86400000;
        return api.get( {
            action: 'query', list: 'usercontribs', ucuser: user, ucnamespace: 4, ucshow: 'new',
            ucend: new Date( weekStart ).toISOString(), uclimit: 500, ucprop: 'title|timestamp',
            format: 'json', formatversion: 2
        } ).then( function ( r ) {
            var out = { today: 0, week: 0 };
            ( ( r && r.query && r.query.usercontribs ) || [] ).forEach( function ( c ) {
                if ( String( c.title ).indexOf( VIC_SUBPAGE_PREFIX ) !== 0 || c.title === VIC_LIST ) return;
                var t = Date.parse( c.timestamp );
                if ( t >= weekStart ) out.week++;
                if ( t >= dayStart ) out.today++;
            } );
            return out;
        } );
    }

    /**
     * Nominate the first files of the user's VI queue that VIC will take.
     *
     * Asked by commons-sweep, as nominateQueue is for QI. Each file needs its
     * scope from the pre-analysis (vicPlanTitle); one that has none, that is
     * on the candidate list, that has been nominated before, or whose scope
     * has meanwhile got a Valued Image, is refused with a code, and the
     * caller decides which codes take it out of the queue.
     *
     * @param {string[]} titles File titles, in the order to try them
     * @param {Object} api
     * @param {Object} [opts] { dryRun, onProgress( event ), max }
     * @return {Promise<Object>} { done, picked, refused: [ { title, code, why } ], scopes: { title: scope } }
     */
    function nominateVicQueue( titles, api, opts ) {
        opts = opts || {};
        var say = opts.onProgress || function () {};
        var user = mw.config.get( 'wgUserName' );
        if ( !user ) {
            return Promise.reject( new Error( 'Not logged in.' ) );
        }
        var planName = vicPlanTitle( user ), max;
        // A count that cannot be read is no count: nothing is nominated.
        return Promise.all( [ fetchPage( planName, api ), fetchPage( VIC_LIST, api ),
            vicNominationsMade( user, api ) ] ).then( function ( r ) {
            var planPage = r[ 0 ], list = r[ 1 ], plan = {}, made = r[ 2 ];
            max = Math.max( 0, Math.min( typeof opts.max === 'number' ? opts.max : VIC_PER_RUN,
                VIC_PER_RUN - made.today, VIC_WEEKLY_CAP - made.week ) );
            say( { kind: 'cap', today: made.today, week: made.week, perDay: VIC_PER_RUN,
                perWeek: VIC_WEEKLY_CAP, left: max } );
            if ( !max ) {
                return { done: [], picked: [], refused: [], scopes: {}, left: 0, made: made };
            }
            if ( list.missing || !list.wt ) {
                throw new Error( 'The VIC candidate list could not be read.' );
            }
            if ( !planPage.missing ) {
                var parsed;
                try {
                    parsed = JSON.parse( planPage.wt );
                } catch ( e ) {
                    throw new Error( planName + ' is not valid JSON.' );
                }
                ( ( parsed && parsed.candidates ) || [] ).forEach( function ( c ) {
                    if ( c && c.file ) plan[ normalizeFileTitle( c.file ) ] = c;
                } );
            }
            var picked = [], refused = [], done = [], scopes = {}, at = 0, checked = 0;
            function refuse( t, code, why ) {
                refused.push( { title: t, code: code, why: why } );
                say( { kind: 'refused', title: t, code: code, why: why } );
            }
            function next() {
                if ( picked.length >= max || at >= titles.length || checked >= VIC_CHECK_LIMIT ) {
                    return Promise.resolve();
                }
                var t = normalizeFileTitle( titles[ at++ ] ),
                    entry = plan[ t ];
                if ( !entry || !entry.scopeCategory ) {
                    refuse( t, 'noPlan', 'it has no scope in ' + planName );
                    return next();
                }
                if ( vicAlreadyNominated( list.wt, t ) ) {
                    refuse( t, 'listed', 'already on the VIC candidate list' );
                    return next();
                }
                if ( !vicScopeText( entry.scopeCategory ) ) {
                    refuse( t, 'noPlan', 'its scope in ' + planName + ' is not a category name' );
                    return next();
                }
                checked++;
                var sub = VIC_SUBPAGE_PREFIX + t.replace( /^File:/, '' );
                // Being a VI already is no refusal: a VI is one for its scope,
                // and this is another.
                return Promise.all( [
                    fetchPage( sub, api ),
                    vicScopeTaken( entry.scopeCategory, api )
                ] ).then( function ( rr ) {
                    var subpage = rr[ 0 ];
                    if ( !subpage.missing ) {
                        // A subpage of this user's that never reached the list
                        // is a nomination half written: the list line is all
                        // it lacks, and taking the file out of the queue for
                        // it would lose the nomination.
                        var mine = new RegExp( '\\|\\s*nominator\\s*=\\s*\\[\\[\\s*User\\s*:\\s*' +
                            user.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ).replace( / /g, '[ _]' ) + '\\s*[|\\]]', 'i' );
                        if ( mine.test( subpage.wt ) && /\|\s*status\s*=\s*nominated\b/i.test( subpage.wt ) ) {
                            picked.push( { title: t, entry: entry, resume: true } );
                            say( { kind: 'picked', title: t, count: picked.length, left: max } );
                        } else {
                            refuse( t, 'nominatedBefore', 'it has been nominated for VI before, at ' + sub );
                        }
                    } else if ( rr[ 1 ] ) {
                        refuse( t, 'scopeTaken', 'its scope, ' + entry.scopeCategory + ', already has a Valued Image' );
                    } else {
                        picked.push( { title: t, entry: entry } );
                        say( { kind: 'picked', title: t, count: picked.length, left: max } );
                    }
                }, function () {
                    refuse( t, 'unreadable', 'it could not be checked' );
                } ).then( next );
            }
            return next().then( function () {
                return fetchWikidataLabels( picked.map( function ( x ) { return x.entry.scopeQid || ''; } ) );
            } ).then( function ( wd ) {
                picked.forEach( function ( x ) {
                    var item = wd[ x.entry.scopeQid ] || {},
                        clean = sanitizeWikiField( vicScopeText( x.entry.scopeCategory, item.label, item.description ) );
                    scopes[ x.title ] = clean.ok ? clean.value : vicScopeText( x.entry.scopeCategory );
                } );
                var titlesPicked = picked.map( function ( x ) { return x.title; } );
                if ( opts.dryRun || !picked.length ) {
                    return { done: [], picked: titlesPicked, refused: refused, scopes: scopes };
                }
                say( { kind: 'writing', count: picked.length } );
                var k = 0;
                function write() {
                    if ( k >= picked.length ) return Promise.resolve();
                    var x = picked[ k++ ];
                    var writing = x.resume ?
                        appendVicListEntry( x.title.replace( /^File:/, '' ), api ) :
                        fetchVicUsedIn( x.title, api ).then( function ( usedin ) {
                        var ui = sanitizeUsedIn( usedin );
                            return submitVic( x.title, scopes[ x.title ], 'best in scope',
                                x.entry.orientation || 'landscape', ui.ok ? ui.value : '', api );
                        } );
                    return writing.then( function () {
                        done.push( x.title );
                        say( { kind: 'nominated', title: x.title, scope: scopes[ x.title ] } );
                    }, function ( err ) {
                        var code = err && err.error ? err.error.code : ( typeof err === 'string' ? err : '' );
                        // A session that has ended fails every one after it.
                        if ( /^(assertuserfailed|assertnamedfailed|notloggedin)$/.test( code ) ) throw err;
                        refuse( x.title, 'failed', 'the nomination could not be written (' +
                            ( code || ( err && err.message ) || 'error' ) + ')' );
                    } ).then( function () {
                        return k < picked.length ? new Promise( function ( resolve ) {
                            setTimeout( resolve, opts.pauseMs === undefined ? VIC_PAUSE_MS : opts.pauseMs );
                        } ) : null;
                    } ).then( write );
                }
                return write().then( function () {
                    return { done: done, picked: titlesPicked, refused: refused, scopes: scopes };
                } );
            } );
        } );
    }

    mw.hook( 'commonsNominator.api' ).fire( {
        nominateQueue: nominateQueue,
        nominateVicQueue: nominateVicQueue,
        // How many more FPC nominations rule 11 leaves the user now.
        freeFpcSlots: function ( user, api ) {
            return fetchActiveNomsByUser( user, api ).then( function ( noms ) {
                return Math.max( 0, FPC_ACTIVE_CAP -
                    nomsCountingAgainstCap( noms, 'Commons:Featured picture candidates/File:' ).length );
            } );
        },
        vicPerRun: VIC_PER_RUN,
        vicWeeklyCap: VIC_WEEKLY_CAP,
        dailyCap: QIC_DAILY_CAP
    } );

}() );
