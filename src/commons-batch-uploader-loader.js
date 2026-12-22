// [[Category:User scripts by Wilfredor|commons-batch-uploader-loader]] <nowiki>
/**
 * What commons-batch-uploader runs on every page when it is a gadget.
 *
 * The tool is close to a megabyte of source, more than any gadget on Commons
 * today, and every page but two needs only its link in the sidebar. So the
 * gadget is this file, which puts the link there, and the tool is a hidden
 * gadget of its own that this file loads on the two pages that use it. One is
 * the workspace, Special:BlankPage/batch-upload, and the other is
 * UploadWizard, where the tool puts its button under the file picker.
 * VisualFileChange and POTYEnhancements are divided the same way, a small
 * gadget in front and a hidden core behind it.
 *
 * Imported from a user's own common.js instead, it loads the tool from its
 * user page, which is how the gadget can be tried before it exists. Since
 * version 223 this file is also what User:Wilfredor/commons-batch-uploader.js
 * holds, the page every user of the script imports. The tool moved to
 * User:Wilfredor/commons-batch-uploader/core.js, so the megabyte is fetched
 * and parsed on the two pages that use it and not on every page of Commons.
 * It is fetched from Commons by its full address, because the script is also
 * imported from other wikis, where a page of that name does not exist.
 *
 * The link is the one the tool makes when it runs on its own, in the same
 * place and with the same id, which is how the tool knows not to add a second
 * one. commons-batch-uploader.test.js holds the two files to that.
 */
( function () {
	'use strict';

	var CORE_GADGET = 'ext.gadget.commons-batch-uploader.core',
		CORE_PAGE = 'User:Wilfredor/commons-batch-uploader/core.js',
		CORE_URL = 'https://commons.wikimedia.org/w/index.php?title=' +
			CORE_PAGE + '&action=raw&ctype=text/javascript',
		WORKSPACE_PAGE = 'Special:BlankPage/batch-upload',
		// Whether ResourceLoader runs this file, as it does a gadget. The same
		// test as in commons-batch-uploader.js.
		AS_GADGET = typeof module !== 'undefined' && !!module && !!module.exports &&
			typeof mw !== 'undefined';

	if ( typeof mw === 'undefined' || mw.config.get( 'wgUserName' ) === null ) {
		return;
	}

	/** The pages the tool itself has something to do on. */
	function wanted() {
		var special = mw.config.get( 'wgCanonicalSpecialPageName' );
		return special === 'UploadWizard' || ( special === 'Blankpage' &&
			/batch-upload/i.test( mw.config.get( 'wgPageName' ) || '' ) );
	}

	/** The sidebar box a link sits in, found from the link. */
	function portletOf( node ) {
		var at = node;
		while ( at && at !== document.body ) {
			if ( at.id && at.id.indexOf( 'p-' ) === 0 ) {
				return at.id;
			}
			at = at.parentNode;
		}
		return null;
	}

	/**
	 * The tool, on the two pages that use it. Asked for before the link is
	 * made, so it is on its way as early as it can be. Loaded from its page it
	 * can fail on its own, a second request after this one, and then the
	 * workspace would stay the blank page MediaWiki serves, so it says so.
	 */
	function loadTool() {
		if ( AS_GADGET ) {
			mw.loader.load( CORE_GADGET );
			return;
		}
		mw.loader.getScript( CORE_URL ).then( null, function () {
			if ( mw.config.get( 'wgCanonicalSpecialPageName' ) === 'Blankpage' ) {
				$( '#mw-content-text' ).text( 'The batch uploader could not be loaded. ' +
					'Reload the page to try again.' );
			}
		} );
	}

	mw.loader.using( 'mediawiki.util' ).then( function () {
		$( function () {
			if ( wanted() ) {
				loadTool();
			}
			var uploadLink = document.getElementById( 'n-uploadbtn' ) ||
					document.getElementById( 't-upload' ),
				where = ( uploadLink && portletOf( uploadLink ) ) || 'p-tb';
			if ( !document.getElementById( 't-cbu' ) ) {
				mw.util.addPortletLink(
					where, mw.util.getUrl( WORKSPACE_PAGE ), 'Batch upload', 't-cbu',
					'Describe a batch of files first, upload them in the background',
					null, uploadLink ? uploadLink.nextElementSibling : null
				);
			}
		} );
	} );
}() );
