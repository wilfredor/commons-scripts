// [[Category:User scripts by Wilfredor|webamp]] <nowiki>
/**
 * Webamp on Wikimedia Commons
 * --------------------------------------------------------------------------
 * Features:
 *   - "🎵 Webamp" button (floating + in personal menu) on every page.
 *   - On category pages (namespace 14): "🎵 Play this category" and
 *     "➕ Add to playlist" buttons next to the page title.
 *   - In Webamp's playlist ADD menu (and right-click context menu):
 *       • ADD URL   , paste any audio URL.
 *       • ADD FILE  , type a Commons file name (with or without "File:").
 *       • ADD CAT   , type a Commons category name (with or without
 *                      "Category:") and append every audio file in it.
 *       • This category  , quick-append the current category page.
 *       • <playlist name>, load any playlist from your manifest.
 *   - The active playlist is persisted to localStorage and restored next
 *     time you open Webamp (no expiration).
 *   - Optional manifest of playlists at
 *       User:YourName/webamp-playlists.json
 *
 * Install:
 *   1) Paste this file at
 *        https://commons.wikimedia.org/wiki/Special:MyPage/common.js
 *   2) (Optional) Create User:YourName/webamp-playlists.json
 *   3) Hard-reload Commons (Ctrl/Cmd+Shift+R).
 *
 * webamp-playlists.json formats (any of):
 *   A) [ { "name": "Bach", "tracks": [
 *           { "file": "File:…", "title": "…", "artist": "…" } ] }, … ]
 *   B) { "Bach": [ {track…} ], "Mozart": [ {track…} ] }
 *   C) [ { "file": "File:…", "title": "…", "artist": "…" }, … ]
 *
 * Notes:
 *   - Loads Webamp on demand from [[User:Wilfredor/webamp.bundle.js]] on
 *     Commons itself, so nothing is fetched from a third party. If Commons CSP ever blocks
 *     it, host webamp.bundle.min.js as a gadget and change WEBAMP_URL.
 */
/* global mw */
( function () {
	'use strict';

	// Webamp itself, served from Commons rather than from npm's CDN.
	//
	// It used to be https://unpkg.com/webamp@^2/built/webamp.bundle.min.js.
	// The Commons CSP does allow unpkg, so that worked, but it sent every
	// reader's address to a third party and the ^2 range meant the version
	// could change underneath without anything here changing. The bundle is
	// 917 kB, which fits comfortably inside the two megabyte limit on a wiki
	// page, so it lives at User:Wilfredor/webamp.bundle.js and is loaded from
	// the same origin as everything else.
	//
	// That page holds the bundle with its control characters written as \uXXXX
	// escapes. Stored raw, MediaWiki hands them back as replacement characters,
	// and the ones that matter are the ZIP signatures the skin loader compares
	// against, so the player would have loaded and then failed to open a single
	// skin. In minified JavaScript a raw control character can only sit inside
	// a string or a regex, so the escape means the same thing to the engine.
	// Written out rather than built with mw.util.getUrl, because this runs at
	// the top of the file and mediawiki.util is not loaded until the bottom.
	var WEBAMP_URL = '/w/index.php?title=User:Wilfredor/webamp.bundle.js' +
		'&action=raw&ctype=text/javascript';
	var MANIFEST_SUBPAGE = 'webamp-playlists.json';
	var STATE_KEY = 'webamp-commons-state-v1';
	var WINDOW_POS_KEY = 'webamp-commons-windows-v1';
	var CATEGORY_TRACK_LIMIT = 500;
	var SUBCAT_DEFAULT_DEPTH = 2;
	var SUBCAT_MAX_DEPTH = 5;

	// ---------- i18n --------------------------------------------------------
	// Add more languages by extending the I18N object. Falls back to English.
	var I18N = {
		en: {
			'loading': 'Loading Webamp…',
			'menu-label': 'Webamp',
			'open-webamp': 'Open Webamp',
			'open-webamp-tt': 'Open Webamp with my playlists',
			'play-cat': 'Play this category',
			'play-cat-tt': 'Replace the current playlist with audio files from this category',
			'add-cat-page': 'Add to playlist',
			'add-cat-page-tt': 'Append audio files from this category to the current playlist',
			'play-cat-rec': 'Play recursively',
			'play-cat-rec-tt': 'Like Play, but also include audio from subcategories (up to a few levels deep)',
			'cat-loading': 'Loading category…',
			'cat-empty': 'No audio files in $1',
			'cat-loading-x': 'Loading $1…',
			'tracks-added': 'Added $1 track(s).',
			'file-not-found': 'File not found: $1',
			'files-loading': 'Loading $1 file(s)…',
			'no-files-found': 'No files found.',
			'this-cat': 'This category',
			'menu-add-url': 'ADD URL…',
			'menu-add-file': 'ADD FILE…',
			'menu-add-cat': 'ADD CAT…',
			'menu-save-pl': 'SAVE PLAYLIST…',
			'dlg-add-url': 'Audio URL:',
			'dlg-add-file-title': 'Add Commons audio files',
			'dlg-add-file-ph': 'Type to search audio files (ogg, flac, opus, wav, mp3, m4a)…',
			'dlg-add-file-ok': 'Add files',
			'dlg-add-cat-title': 'Add a Commons category',
			'dlg-add-cat-ph': 'Type a category name…',
			'dlg-add-cat-ok': 'Add category',
			'dlg-include-subcats': 'Include subcategories',
			'dlg-max-depth': 'Max depth (levels):',
			'dlg-max-files': 'Max files to import:',
			'dlg-save-title': 'Save playlist',
			'dlg-save-ph': 'My playlist',
			'dlg-save-ok': 'Save',
			'cancel': 'Cancel',
			'save-success': 'Saved "$1" with $2 track(s).',
			'save-failed': 'Save failed: $1',
			'save-empty': 'Playlist is empty.',
			'save-no-files': 'No Commons files in playlist (URL-only tracks cannot be saved).',
			'must-login': 'You must be logged in.',
			'license': 'License',
			'author': 'Author',
			'file-page': 'Open file page'
		},
		es: {
			'loading': 'Cargando Webamp…',
			'menu-label': 'Webamp',
			'open-webamp': 'Abrir Webamp',
			'open-webamp-tt': 'Abrir Webamp con mis listas de reproducción',
			'play-cat': 'Reproducir esta categoría',
			'play-cat-tt': 'Reemplazar la lista actual con los audios de esta categoría',
			'add-cat-page': 'Añadir a la lista',
			'add-cat-page-tt': 'Añadir los audios de esta categoría al final de la lista actual',
			'play-cat-rec': 'Reproducir recursivamente',
			'play-cat-rec-tt': 'Como Reproducir, pero incluyendo audios de subcategorías (varios niveles)',
			'cat-loading': 'Cargando categoría…',
			'cat-empty': 'No hay audios en $1',
			'cat-loading-x': 'Cargando $1…',
			'tracks-added': 'Añadida(s) $1 pista(s).',
			'file-not-found': 'Archivo no encontrado: $1',
			'files-loading': 'Cargando $1 archivo(s)…',
			'no-files-found': 'No se encontraron archivos.',
			'this-cat': 'Esta categoría',
			'menu-add-url': 'ADD URL…',
			'menu-add-file': 'ADD FILE…',
			'menu-add-cat': 'ADD CAT…',
			'menu-save-pl': 'GUARDAR LISTA…',
			'dlg-add-url': 'URL de audio:',
			'dlg-add-file-title': 'Añadir archivos de audio de Commons',
			'dlg-add-file-ph': 'Escribe para buscar audios (ogg, flac, opus, wav, mp3, m4a)…',
			'dlg-add-file-ok': 'Añadir archivos',
			'dlg-add-cat-title': 'Añadir categoría de Commons',
			'dlg-add-cat-ph': 'Escribe el nombre de una categoría…',
			'dlg-add-cat-ok': 'Añadir categoría',
			'dlg-include-subcats': 'Incluir subcategorías',
			'dlg-max-depth': 'Profundidad máxima (niveles):',
			'dlg-max-files': 'Máximo de archivos a importar:',
			'dlg-save-title': 'Guardar lista de reproducción',
			'dlg-save-ph': 'Mi lista',
			'dlg-save-ok': 'Guardar',
			'cancel': 'Cancelar',
			'save-success': 'Guardada "$1" con $2 pista(s).',
			'save-failed': 'Error al guardar: $1',
			'save-empty': 'La lista está vacía.',
			'save-no-files': 'No hay archivos de Commons en la lista (las pistas solo-URL no se guardan).',
			'must-login': 'Debes haber iniciado sesión.',
			'license': 'Licencia',
			'author': 'Autor',
			'file-page': 'Abrir página del archivo'
		}
	};

	function _t( key ) {
		var lang = ( mw.config.get( 'wgUserLanguage' ) || mw.config.get( 'wgContentLanguage' ) || 'en' ).split( '-' )[ 0 ];
		var bundle = I18N[ lang ] || I18N.en;
		var s = bundle[ key ] || I18N.en[ key ] || key;
		for ( var i = 1; i < arguments.length; i++ ) {
			s = s.replace( '$' + i, String( arguments[ i ] ) );
		}
		return s;
	}

	// PNG icon for the ADD CAT button (replaces the original ADD DIR sprite).
	// Paste the base64 of your PNG here (without the "data:image/png;base64,"
	// prefix). Recommended size matches the native ADD DIR button (~22x12 px).
	// Leave empty to fall back to a plain "CAT" text label.
	var ADD_CAT_ICON_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAABYAAAASCAMAAABo+94fAAAAGFBMVEUvN01OWG5XZHZ5gpaBkqWttMS/zdPt//9STElyAAAACXBIWXMAAAsTAAALEwEAmpwYAAAE9GlUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz4gPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyIgeDp4bXB0az0iQWRvYmUgWE1QIENvcmUgOS4xLWMwMDIgNzkuYjdjNjRjY2Y5LCAyMDI0LzA3LzE2LTEyOjM5OjA0ICAgICAgICAiPiA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPiA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczp4bXA9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC8iIHhtbG5zOmRjPSJodHRwOi8vcHVybC5vcmcvZGMvZWxlbWVudHMvMS4xLyIgeG1sbnM6cGhvdG9zaG9wPSJodHRwOi8vbnMuYWRvYmUuY29tL3Bob3Rvc2hvcC8xLjAvIiB4bWxuczp4bXBNTT0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLyIgeG1sbnM6c3RFdnQ9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZUV2ZW50IyIgeG1wOkNyZWF0b3JUb29sPSJBZG9iZSBQaG90b3Nob3AgMjYuMCAoTWFjaW50b3NoKSIgeG1wOkNyZWF0ZURhdGU9IjIwMjYtMDQtMThUMTQ6NDg6MTktMDM6MDAiIHhtcDpNb2RpZnlEYXRlPSIyMDI2LTA0LTE4VDE0OjUxOjU4LTAzOjAwIiB4bXA6TWV0YWRhdGFEYXRlPSIyMDI2LTA0LTE4VDE0OjUxOjU4LTAzOjAwIiBkYzpmb3JtYXQ9ImltYWdlL3BuZyIgcGhvdG9zaG9wOkNvbG9yTW9kZT0iMiIgeG1wTU06SW5zdGFuY2VJRD0ieG1wLmlpZDo1Y2I5NmRiMy04NDY5LTRmZjItOWEyMy05ODFiZGYyMWI0ODUiIHhtcE1NOkRvY3VtZW50SUQ9InhtcC5kaWQ6NWNiOTZkYjMtODQ2OS00ZmYyLTlhMjMtOTgxYmRmMjFiNDg1IiB4bXBNTTpPcmlnaW5hbERvY3VtZW50SUQ9InhtcC5kaWQ6NWNiOTZkYjMtODQ2OS00ZmYyLTlhMjMtOTgxYmRmMjFiNDg1Ij4gPHhtcE1NOkhpc3Rvcnk+IDxyZGY6U2VxPiA8cmRmOmxpIHN0RXZ0OmFjdGlvbj0iY3JlYXRlZCIgc3RFdnQ6aW5zdGFuY2VJRD0ieG1wLmlpZDo1Y2I5NmRiMy04NDY5LTRmZjItOWEyMy05ODFiZGYyMWI0ODUiIHN0RXZ0OndoZW49IjIwMjYtMDQtMThUMTQ6NDg6MTktMDM6MDAiIHN0RXZ0OnNvZnR3YXJlQWdlbnQ9IkFkb2JlIFBob3Rvc2hvcCAyNi4wIChNYWNpbnRvc2gpIi8+IDwvcmRmOlNlcT4gPC94bXBNTTpIaXN0b3J5PiA8L3JkZjpEZXNjcmlwdGlvbj4gPC9yZGY6UkRGPiA8L3g6eG1wbWV0YT4gPD94cGFja2V0IGVuZD0iciI/PjVp/HkAAABkSURBVBiVdY5BDsAgDMPMVPL/9/bQ7gAbGmU9RMiKglvncGlclUYYZOlmGgCOcJ4gx4RLDivgaW83PpQ2bOvpaAa0flWTiHdbS+fdRho6GvS7vZsUnYl9M/83KRgwIg/cMk7tG+FxKVAXyRlCAAAAAElFTkSuQmCC';
				// Optional second PNG used while the cursor hovers / the button is
				// pressed (mimics the two-frame sprite behaviour of native Webamp
				// buttons). Leave empty to keep the same icon for both states.
				var ADD_CAT_ICON_HOVER_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAABYAAAASCAMAAABo+94fAAAAGFBMVEUAAAALDxYZICpXZHZneYZ5ip6Jmq2tvMRwzsuHAAAACXBIWXMAAAsTAAALEwEAmpwYAAAE9GlUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz4gPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyIgeDp4bXB0az0iQWRvYmUgWE1QIENvcmUgOS4xLWMwMDIgNzkuYjdjNjRjY2Y5LCAyMDI0LzA3LzE2LTEyOjM5OjA0ICAgICAgICAiPiA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPiA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczp4bXA9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC8iIHhtbG5zOmRjPSJodHRwOi8vcHVybC5vcmcvZGMvZWxlbWVudHMvMS4xLyIgeG1sbnM6cGhvdG9zaG9wPSJodHRwOi8vbnMuYWRvYmUuY29tL3Bob3Rvc2hvcC8xLjAvIiB4bWxuczp4bXBNTT0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLyIgeG1sbnM6c3RFdnQ9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZUV2ZW50IyIgeG1wOkNyZWF0b3JUb29sPSJBZG9iZSBQaG90b3Nob3AgMjYuMCAoTWFjaW50b3NoKSIgeG1wOkNyZWF0ZURhdGU9IjIwMjYtMDQtMThUMTU6MDY6MjgtMDM6MDAiIHhtcDpNb2RpZnlEYXRlPSIyMDI2LTA0LTE4VDE1OjA3OjU0LTAzOjAwIiB4bXA6TWV0YWRhdGFEYXRlPSIyMDI2LTA0LTE4VDE1OjA3OjU0LTAzOjAwIiBkYzpmb3JtYXQ9ImltYWdlL3BuZyIgcGhvdG9zaG9wOkNvbG9yTW9kZT0iMiIgeG1wTU06SW5zdGFuY2VJRD0ieG1wLmlpZDo4YTVlZDVmYS1iMWE2LTQxMTYtOTIyZS1iMmYxZWNhMjUzZjEiIHhtcE1NOkRvY3VtZW50SUQ9InhtcC5kaWQ6OGE1ZWQ1ZmEtYjFhNi00MTE2LTkyMmUtYjJmMWVjYTI1M2YxIiB4bXBNTTpPcmlnaW5hbERvY3VtZW50SUQ9InhtcC5kaWQ6OGE1ZWQ1ZmEtYjFhNi00MTE2LTkyMmUtYjJmMWVjYTI1M2YxIj4gPHhtcE1NOkhpc3Rvcnk+IDxyZGY6U2VxPiA8cmRmOmxpIHN0RXZ0OmFjdGlvbj0iY3JlYXRlZCIgc3RFdnQ6aW5zdGFuY2VJRD0ieG1wLmlpZDo4YTVlZDVmYS1iMWE2LTQxMTYtOTIyZS1iMmYxZWNhMjUzZjEiIHN0RXZ0OndoZW49IjIwMjYtMDQtMThUMTU6MDY6MjgtMDM6MDAiIHN0RXZ0OnNvZnR3YXJlQWdlbnQ9IkFkb2JlIFBob3Rvc2hvcCAyNi4wIChNYWNpbnRvc2gpIi8+IDwvcmRmOlNlcT4gPC94bXBNTTpIaXN0b3J5PiA8L3JkZjpEZXNjcmlwdGlvbj4gPC9yZGY6UkRGPiA8L3g6eG1wbWV0YT4gPD94cGFja2V0IGVuZD0iciI/PnewcQIAAABoSURBVBiVbY5JDgQhDAPLEP//wWnBHIbe0uTgSBYpSo3d9G1L0FW7OUegL2aMAGZ9DbF2YpIzWIS0E+6IdZhvzvmfXQQfk3iFFG1WFY4H27fOxcb+6xh/2dWk6Fx1vsyl3jcmUhu1BH54piFRkh+q1QAAAABJRU5ErkJggg==';

	var webampInstance = null;
	var currentTracks = null;
	var currentPlaylistName = '';
	var currentTrackIndex = 0;
	var saveTimer = null;

	// ---------- generic helpers ---------------------------------------------

	function loadScript( url ) {
		return new Promise( function ( resolve, reject ) {
			var s = document.createElement( 'script' );
			s.src = url;
			s.async = true;
			s.onload = function () { resolve(); };
			s.onerror = function () { reject( new Error( 'Could not load ' + url ) ); };
			document.head.appendChild( s );
		} );
	}

	function normalizeFileTitle( name ) {
		var t = String( name ).replace( /_/g, ' ' ).trim();
		if ( !t ) { return ''; }
		if ( !/^File:/i.test( t ) && !/^Archivo:/i.test( t ) ) {
			t = 'File:' + t;
		}
		return t;
	}

	function normalizeCategoryName( name ) {
		var t = String( name ).replace( /_/g, ' ' ).trim();
		if ( !t ) { return ''; }
		if ( !/^Category:/i.test( t ) && !/^Categoría:/i.test( t ) ) {
			t = 'Category:' + t;
		}
		return t;
	}

	function isAudioMime( mime, title ) {
		mime = mime || '';
		return mime.indexOf( 'audio/' ) === 0 ||
			mime === 'application/ogg' ||
			/\.(ogg|oga|opus|wav|flac|mp3|m4a)$/i.test( title || '' );
	}

	function trackFromImageInfo( pageTitle, info ) {
		return {
			url: info.url,
			commonsFile: pageTitle,
			metaData: {
				artist: '',
				title: pageTitle.replace( /^File:/, '' ).replace( /\.[a-z0-9]+$/i, '' )
			}
		};
	}

	// ---------- user manifest -----------------------------------------------

	function fetchManifest( user ) {
		var pageTitle = 'User:' + user + '/' + MANIFEST_SUBPAGE;
		return new mw.Api().get( {
			action: 'query',
			prop: 'revisions',
			titles: pageTitle,
			rvprop: 'content',
			rvslots: 'main',
			formatversion: 2
		} ).then( function ( data ) {
			var page = data.query.pages[ 0 ];
			if ( page.missing ) {
				throw new Error( 'Page does not exist: ' + pageTitle );
			}
			var raw = page.revisions[ 0 ].slots.main.content;
			var parsed;
			try { parsed = JSON.parse( raw ); }
			catch ( e ) { throw new Error( 'Invalid JSON at ' + pageTitle ); }
			return normalizeManifest( parsed, pageTitle );
		} );
	}

	function normalizeManifest( parsed, pageTitle ) {
		var list;
		if ( Array.isArray( parsed ) ) {
			if ( parsed.length && parsed[ 0 ] && parsed[ 0 ].file ) {
				list = [ { name: 'My playlist', tracks: parsed } ];
			} else {
				list = parsed;
			}
		} else if ( parsed && typeof parsed === 'object' ) {
			list = Object.keys( parsed ).map( function ( k ) {
				return { name: k, tracks: parsed[ k ] };
			} );
		} else {
			throw new Error( 'Unrecognised format at ' + pageTitle );
		}
		list.forEach( function ( pl, i ) {
			if ( !pl.name ) { pl.name = 'Playlist ' + ( i + 1 ); }
			if ( !Array.isArray( pl.tracks ) ) {
				throw new Error( 'Playlist "' + pl.name + '" does not contain a tracks array.' );
			}
		} );
		return list;
	}

	function resolveFileUrls( entries ) {
		if ( !entries.length ) { return Promise.resolve( [] ); }
		var titles = entries.map( function ( e ) { return normalizeFileTitle( e.file ); } );
		var chunks = [];
		for ( var i = 0; i < titles.length; i += 50 ) {
			chunks.push( titles.slice( i, i + 50 ) );
		}
		var api = new mw.Api();
		return Promise.all( chunks.map( function ( chunk ) {
			return api.get( {
				action: 'query',
				titles: chunk.join( '|' ),
				prop: 'imageinfo',
				iiprop: 'url|mime',
				redirects: 1,
				formatversion: 2
			} );
		} ) ).then( function ( responses ) {
			var urlByTitle = {};
			var normalizedMap = {};
			responses.forEach( function ( resp ) {
				( resp.query.normalized || [] ).forEach( function ( n ) {
					normalizedMap[ n.from ] = n.to;
				} );
				( resp.query.redirects || [] ).forEach( function ( r ) {
					normalizedMap[ r.from ] = r.to;
				} );
				( resp.query.pages || [] ).forEach( function ( p ) {
					if ( p.imageinfo && p.imageinfo[ 0 ] ) {
						urlByTitle[ p.title ] = p.imageinfo[ 0 ];
					}
				} );
			} );
			return entries.map( function ( e ) {
				var t = normalizeFileTitle( e.file );
				while ( normalizedMap[ t ] ) { t = normalizedMap[ t ]; }
				var info = urlByTitle[ t ];
				if ( !info ) { return null; }
				return {
					url: info.url,
					commonsFile: t,
					metaData: {
						artist: e.artist || '',
						title: e.title || t.replace( /^File:/, '' )
					},
					duration: typeof e.duration === 'number' ? e.duration : undefined
				};
			} ).filter( Boolean );
		} );
	}

	// ---------- categories --------------------------------------------------

	function getCategoryInfo( categoryTitle ) {
		return new mw.Api().get( {
			action: 'query',
			prop: 'categoryinfo',
			titles: categoryTitle,
			formatversion: 2
		} ).then( function ( data ) {
			var page = data.query && data.query.pages && data.query.pages[ 0 ];
			if ( !page || !page.categoryinfo ) {
				return { files: 0, subcats: 0, exists: !( page && page.missing ) };
			}
			return {
				files: page.categoryinfo.files || 0,
				subcats: page.categoryinfo.subcats || 0,
				exists: true
			};
		} ).catch( function () {
			return { files: 0, subcats: 0, exists: false };
		} );
	}

	function getCategoryTracks( categoryTitle, options ) {
		options = options || {};
		var maxDepth = Math.min(
			typeof options.maxDepth === 'number' ? options.maxDepth : 0,
			SUBCAT_MAX_DEPTH
		);
		var maxFiles = Math.max( 1, Math.min(
			typeof options.maxFiles === 'number' ? options.maxFiles : CATEGORY_TRACK_LIMIT,
			5000
		) );
		var api = new mw.Api();
		var collected = [];
		var visited = {};

		function fetchOne( catTitle, depth ) {
			if ( visited[ catTitle ] ) { return Promise.resolve(); }
			visited[ catTitle ] = true;
			if ( collected.length >= maxFiles ) { return Promise.resolve(); }

			var subcats = [];
			function fetchPage( cont ) {
				var params = {
					action: 'query',
					generator: 'categorymembers',
					gcmtitle: catTitle,
					gcmtype: depth < maxDepth ? 'file|subcat' : 'file',
					gcmlimit: 'max',
					prop: 'imageinfo',
					iiprop: 'url|mime',
					formatversion: 2
				};
				if ( cont ) {
					for ( var k in cont ) { params[ k ] = cont[ k ]; }
				}
				return api.get( params ).then( function ( data ) {
					var pages = ( data.query && data.query.pages ) || [];
					pages.forEach( function ( p ) {
						if ( p.ns === 14 ) {
							subcats.push( p.title );
							return;
						}
						var info = p.imageinfo && p.imageinfo[ 0 ];
						if ( !info ) { return; }
						if ( !isAudioMime( info.mime, p.title ) ) { return; }
						if ( collected.length >= maxFiles ) { return; }
						collected.push( trackFromImageInfo( p.title, info ) );
					} );
					if ( data.continue && collected.length < maxFiles ) {
						return fetchPage( data.continue );
					}
				} );
			}

			return fetchPage().then( function () {
				if ( depth >= maxDepth ) { return; }
				return subcats.reduce( function ( p, sc ) {
					return p.then( function () {
						if ( collected.length >= maxFiles ) { return; }
						return fetchOne( sc, depth + 1 );
					} );
				}, Promise.resolve() );
			} );
		}

		return fetchOne( categoryTitle, 0 ).then( function () {
			return collected;
		} );
	}

	// ---------- persistent state --------------------------------------------

	function saveState() {
		if ( !currentTracks || !currentTracks.length ) { return; }
		try {
			localStorage.setItem( STATE_KEY, JSON.stringify( {
				timestamp: Date.now(),
				tracks: currentTracks,
				name: currentPlaylistName,
				index: currentTrackIndex
			} ) );
		} catch ( e ) { /* quota; ignore */ }
	}

	function loadState() {
		try {
			var raw = localStorage.getItem( STATE_KEY );
			if ( !raw ) { return null; }
			return JSON.parse( raw );
		} catch ( e ) { return null; }
	}

	function saveWindowPositions() {
		var positions = {};
		[ 'main', 'equalizer', 'playlist' ].forEach( function ( name ) {
			var el = document.querySelector(
				'#webamp #' + name + '-window, #webamp .' + name + '-window'
			);
			if ( !el ) { return; }
			var top = parseInt( el.style.top, 10 );
			var left = parseInt( el.style.left, 10 );
			if ( !isNaN( top ) && !isNaN( left ) ) {
				positions[ name ] = { x: left, y: top };
			}
		} );
		if ( Object.keys( positions ).length ) {
			try { localStorage.setItem( WINDOW_POS_KEY, JSON.stringify( positions ) ); } catch ( e ) {}
		}
	}

	function loadWindowPositions() {
		try {
			var raw = localStorage.getItem( WINDOW_POS_KEY );
			return raw ? JSON.parse( raw ) : null;
		} catch ( e ) { return null; }
	}

	// ---------- host styles -------------------------------------------------

	function injectWebampHostStyles() {
		if ( document.getElementById( 'webamp-host-styles' ) ) { return; }
		var style = document.createElement( 'style' );
		style.id = 'webamp-host-styles';
		style.textContent =
			'#webamp-host{position:fixed;top:0;left:0;width:0;height:0;z-index:99999;}' +
			'#webamp-host > *{pointer-events:auto;}' +
			'#webamp{z-index:99999!important;}';
		document.head.appendChild( style );
	}

	// ---------- active Webamp -----------------------------------------------

	function setPlaylist( tracks, name ) {
		currentTracks = tracks;
		currentPlaylistName = name || '';
		currentTrackIndex = 0;
		saveState();
		if ( !webampInstance ) { return; }
		if ( typeof webampInstance.setTracksToPlay === 'function' ) {
			webampInstance.setTracksToPlay( tracks );
		} else {
			webampInstance.appendTracks( tracks );
		}
	}

	function appendToPlaylist( tracks ) {
		if ( !tracks || !tracks.length ) { return 0; }
		// No deduplicamos: Webamp no expone eventos de cambio de playlist,
		// así que no podemos saber si el usuario quitó pistas con REM. Es
		// preferible permitir duplicados a bloquear adiciones legítimas.
		currentTracks = ( currentTracks || [] ).concat( tracks );
		saveState();
		if ( webampInstance && typeof webampInstance.appendTracks === 'function' ) {
			webampInstance.appendTracks( tracks );
		}
		mw.notify( _t( 'tracks-added', tracks.length ), { tag: 'webamp' } );
		return tracks.length;
	}

	// ---------- track info panel (license + author + file link) -------------

	function fetchTrackInfo( commonsFile ) {
		return new mw.Api().get( {
			action: 'query',
			titles: commonsFile,
			prop: 'imageinfo',
			iiprop: 'extmetadata|url',
			iiextmetadatafilter: 'LicenseShortName|Artist|Credit',
			formatversion: 2
		} ).then( function ( data ) {
			var pages = data.query && data.query.pages;
			if ( !pages || !pages[ 0 ] || !pages[ 0 ].imageinfo ) { return null; }
			var info = pages[ 0 ].imageinfo[ 0 ];
			var ext = info.extmetadata || {};
			return {
				url: info.descriptionurl,
				license: ( ext.LicenseShortName || {} ).value,
				author: ( ext.Artist || {} ).value
			};
		} );
	}

	function ensureInfoPanel() {
		var panel = document.getElementById( 'webamp-info' );
		if ( panel ) { return panel; }
		panel = document.createElement( 'div' );
		panel.id = 'webamp-info';
		panel.style.cssText = [
			'position:fixed', 'right:16px', 'top:560px', 'width:275px',
			'box-sizing:border-box',
			'background:rgba(20,20,20,0.92)', 'color:#ddd',
			'font:11px sans-serif', 'padding:6px 8px',
			'border:1px solid #444', 'border-radius:2px',
			'z-index:99999', 'display:none', 'pointer-events:auto'
		].join( ';' );
		document.body.appendChild( panel );
		return panel;
	}

	function updateInfoPanel( info ) {
		var panel = ensureInfoPanel();
		if ( !info ) { panel.style.display = 'none'; panel.innerHTML = ''; return; }
		var rows = [];
		if ( info.url ) {
			rows.push( '<div><a href="' + info.url + '" target="_blank" rel="noopener" style="color:#7ab7ff">📄 ' + _t( 'file-page' ) + '</a></div>' );
		}
		if ( info.license ) {
			rows.push( '<div>📜 ' + _t( 'license' ) + ': ' + String( info.license ).replace( /<[^>]*>/g, '' ) + '</div>' );
		}
		if ( info.author ) {
			// Author may be HTML; strip tags for a single-line display.
			var authorText = String( info.author ).replace( /<[^>]*>/g, ' ' ).replace( /\s+/g, ' ' ).trim();
			rows.push( '<div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">👤 ' + _t( 'author' ) + ': ' + authorText + '</div>' );
		}
		panel.innerHTML = rows.join( '' );
		panel.style.display = rows.length ? 'block' : 'none';
	}

	function handleTrackChange( track ) {
		if ( !track || !currentTracks ) { updateInfoPanel( null ); return; }
		var match = null;
		for ( var i = 0; i < currentTracks.length; i++ ) {
			if ( currentTracks[ i ].url === track.url ) { match = currentTracks[ i ]; break; }
		}
		if ( !match || !match.commonsFile ) { updateInfoPanel( null ); return; }
		fetchTrackInfo( match.commonsFile ).then( updateInfoPanel ).catch( function () {
			updateInfoPanel( null );
		} );
	}

	// ---------- patch playlist ADD bar (.add-url / .add-file / .add-dir) ----

	function patchPlaylistAddMenu() {
		var seen = new WeakSet();

		function patch() {
			// Buscar en TODO el documento. El menú se renderiza/destruye al
			// abrir y cerrar (PlaylistMenu monta los hijos solo si selected).
			var addFile = document.querySelector( '.add-file' );
			if ( addFile && !seen.has( addFile ) ) {
				seen.add( addFile );
				// eslint-disable-next-line no-console
				console.log( '[Webamp] patching ADD FILE' );
				addFile.title = 'Add a Commons file by name';
				addFile.addEventListener( 'click', function ( e ) {
					e.stopImmediatePropagation();
					e.preventDefault();
					pickerAddCommonsFile();
				}, true );
			}

			var addDir = document.querySelector( '.add-dir' );
			if ( addDir && !seen.has( addDir ) ) {
				seen.add( addDir );
				// eslint-disable-next-line no-console
				console.log( '[Webamp] patching ADD DIR -> ADD CAT' );
				addDir.title = 'Add a Commons category by name';
				if ( window.getComputedStyle( addDir ).position === 'static' ) {
					addDir.style.position = 'relative';
				}
				var overlay = document.createElement( 'div' );
				overlay.className = 'webamp-cat-overlay';
				var baseStyle = [
					'position:absolute',
					'top:0', 'right:0', 'bottom:0', 'left:0',
					'pointer-events:none', 'box-sizing:border-box'
				];
				if ( ADD_CAT_ICON_BASE64 ) {
					overlay.style.cssText = baseStyle.concat( [
						'background-image:url(data:image/png;base64,' + ADD_CAT_ICON_BASE64 + ')',
						'background-repeat:no-repeat',
						'background-position:center',
						'background-size:contain',
						'image-rendering:pixelated'
					] ).join( ';' );
				} else {
					overlay.textContent = 'CAT';
					overlay.style.cssText = baseStyle.concat( [
						'display:flex', 'align-items:center', 'justify-content:center',
						'background:#222', 'color:#fff',
						'font-weight:bold', 'font-size:8px',
						'font-family:Arial,sans-serif'
					] ).join( ';' );
				}
				addDir.appendChild( overlay );

				// Two-frame "sprite" behaviour: swap background image on
				// hover/press, like native Webamp buttons do.
				var normalBg = ADD_CAT_ICON_BASE64
					? 'url(data:image/png;base64,' + ADD_CAT_ICON_BASE64 + ')'
					: '';
				var hoverBg = ( ADD_CAT_ICON_HOVER_BASE64 || ADD_CAT_ICON_BASE64 )
					? 'url(data:image/png;base64,' + ( ADD_CAT_ICON_HOVER_BASE64 || ADD_CAT_ICON_BASE64 ) + ')'
					: '';

				function setHover() {
					if ( hoverBg ) {
						overlay.style.setProperty( 'background-image', hoverBg, 'important' );
					}
					overlay.style.setProperty( 'transform', 'none', 'important' );
				}
				function setActive() {
					if ( hoverBg ) {
						overlay.style.setProperty( 'background-image', hoverBg, 'important' );
					}
					overlay.style.setProperty( 'transform', 'translate(1px,1px)', 'important' );
				}
				function setNormal() {
					if ( normalBg ) {
						overlay.style.setProperty( 'background-image', normalBg, 'important' );
					}
					overlay.style.setProperty( 'transform', 'none', 'important' );
				}
				addDir.addEventListener( 'mouseenter', setHover );
				addDir.addEventListener( 'mouseleave', setNormal );
				addDir.addEventListener( 'mousedown', setActive );
				addDir.addEventListener( 'mouseup', setHover );

				addDir.addEventListener( 'click', function ( e ) {
					e.stopImmediatePropagation();
					e.preventDefault();
					pickerAddCommonsCategory();
				}, true );
			}
		}

		patch();
		new MutationObserver( patch ).observe(
			document.body, { childList: true, subtree: true }
		);
	}

	// ---------- file pickers (ADD button + context menu) --------------------

	// ---------- OOUI prompts (autocomplete) ---------------------------------

	function loadOOUI() {
		return mw.loader.using( [
			'oojs-ui-core',
			'oojs-ui-windows',
			'oojs-ui.styles.icons-media',
			'oojs-ui.styles.icons-interactions',
			'mediawiki.widgets',
			'mediawiki.widgets.TitlesMultiselectWidget'
		] );
	}

	function audioOptionFilter( opt ) {
		var title = ( opt.getData && opt.getData() ) || opt.getLabel && opt.getLabel() || '';
		return /\.(ogg|oga|opus|wav|flac|mp3|m4a)$/i.test( String( title ) );
	}

	var AudioFileInputCls = null;
	function getAudioFileInputClass() {
		if ( AudioFileInputCls ) { return AudioFileInputCls; }
		function AudioFileInput( config ) {
			config = config || {};
			config.namespace = 6;
			mw.widgets.TitleInputWidget.call( this, config );
		}
		OO.inheritClass( AudioFileInput, mw.widgets.TitleInputWidget );
		AudioFileInput.prototype.getApiParams = function ( query ) {
			var params = mw.widgets.TitleInputWidget.prototype.getApiParams.call( this, query );
			params.gpslimit = 50;
			return params;
		};
		AudioFileInput.prototype.getLookupMenuOptionsFromData = function ( data ) {
			var options = mw.widgets.TitleInputWidget.prototype.getLookupMenuOptionsFromData.call( this, data );
			return options.filter( audioOptionFilter );
		};
		AudioFileInputCls = AudioFileInput;
		return AudioFileInput;
	}

	function patchLookupForAudio( target ) {
		if ( !target ) { return false; }
		var patched = false;
		if ( typeof target.getApiParams === 'function' && !target.__webampPatched ) {
			var origParams = target.getApiParams.bind( target );
			target.getApiParams = function ( q ) {
				var p = origParams( q );
				p.gpslimit = 50;
				return p;
			};
			patched = true;
		}
		if ( typeof target.getLookupMenuOptionsFromData === 'function' && !target.__webampPatched ) {
			var origOpts = target.getLookupMenuOptionsFromData.bind( target );
			target.getLookupMenuOptionsFromData = function ( data ) {
				return origOpts( data ).filter( audioOptionFilter );
			};
			patched = true;
		}
		if ( patched ) { target.__webampPatched = true; }
		return patched;
	}

	var AudioFilesMultiCls = null;
	function getAudioFilesMultiClass() {
		if ( AudioFilesMultiCls ) { return AudioFilesMultiCls; }
		function AudioFilesMulti( config ) {
			config = config || {};
			config.namespace = 6;
			mw.widgets.TitlesMultiselectWidget.call( this, config );
			// 1) Parchea cualquier método de lookup que encontremos.
			var candidates = [ this, this.input, this.searchWidget ];
			for ( var k in this ) {
				if ( this[ k ] && typeof this[ k ] === 'object' &&
						typeof this[ k ].getLookupMenuOptionsFromData === 'function' ) {
					candidates.push( this[ k ] );
				}
			}
			candidates.forEach( patchLookupForAudio );
			// 2) Red de seguridad: intercepta `menu.addItems()` para filtrar
			// cualquier opción que llegue al desplegable, sin importar la
			// ruta interna que la haya generado.
			var menu = this.menu;
			if ( menu && typeof menu.addItems === 'function' && !menu.__webampPatched ) {
				var orig = menu.addItems.bind( menu );
				menu.addItems = function ( items, index ) {
					var filtered = ( items || [] ).filter( function ( item ) {
						var data = ( item && item.getData ) ? item.getData() : ( item && item.data );
						var label = ( item && item.getLabel ) ? item.getLabel() : '';
						return /\.(ogg|oga|opus|wav|flac|mp3|m4a)$/i.test(
							String( data || label || '' )
						);
					} );
					return orig( filtered, index );
				};
				menu.__webampPatched = true;
			}
		}
		OO.inheritClass( AudioFilesMulti, mw.widgets.TitlesMultiselectWidget );
		AudioFilesMultiCls = AudioFilesMulti;
		return AudioFilesMulti;
	}

	function showAutocompletePrompt( opts ) {
		// opts: { title, namespace, placeholder, okLabel, audioOnly, multiSelect }
		return loadOOUI().then( function () {
			return new Promise( function ( resolve ) {
				var input;
				if ( opts.multiSelect ) {
					if ( opts.audioOnly && opts.namespace === 6 ) {
						var AudioMulti = getAudioFilesMultiClass();
						input = new AudioMulti( {
							placeholder: opts.placeholder || ''
						} );
					} else {
						input = new mw.widgets.TitlesMultiselectWidget( {
							namespace: opts.namespace,
							placeholder: opts.placeholder || ''
						} );
					}
				} else if ( opts.audioOnly && opts.namespace === 6 ) {
					var AudioInput = getAudioFileInputClass();
					input = new AudioInput( {
						relative: false,
						showRedirectTargets: true,
						placeholder: opts.placeholder || ''
					} );
				} else {
					input = new mw.widgets.TitleInputWidget( {
						namespace: opts.namespace,
						relative: false,
						showRedirectTargets: true,
						placeholder: opts.placeholder || ''
					} );
				}
				var inputField = new OO.ui.FieldLayout( input, { align: 'top' } );

				var subcatsCheckbox = null;
				var depthInput = null;
				var limitInput = null;
				var subcatFieldset = null;
				if ( opts.showSubcatsCheckbox ) {
					subcatsCheckbox = new OO.ui.CheckboxInputWidget( { selected: false } );
					depthInput = new OO.ui.NumberInputWidget( {
						value: SUBCAT_DEFAULT_DEPTH, min: 1, max: SUBCAT_MAX_DEPTH, step: 1, isInteger: true
					} );
					limitInput = new OO.ui.NumberInputWidget( {
						value: CATEGORY_TRACK_LIMIT, min: 1, max: 5000, step: 50, isInteger: true
					} );

					var subcatField = new OO.ui.FieldLayout( subcatsCheckbox, {
						label: _t( 'dlg-include-subcats' ), align: 'inline'
					} );
					var depthField = new OO.ui.FieldLayout( depthInput, {
						label: _t( 'dlg-max-depth' ), align: 'left'
					} );
					var limitField = new OO.ui.FieldLayout( limitInput, {
						label: _t( 'dlg-max-files' ), align: 'left'
					} );

					subcatFieldset = new OO.ui.FieldsetLayout( {
						items: [ subcatField, depthField, limitField ]
					} );
					subcatFieldset.$element.css( { marginTop: '12px', display: 'none' } );

					function updateSubcatFields() {
						var on = subcatsCheckbox.isSelected();
						depthInput.setDisabled( !on );
						limitInput.setDisabled( !on );
					}
					subcatsCheckbox.on( 'change', updateSubcatFields );
					updateSubcatFields();

					// Mostrar el bloque de subcategorías solo si la categoría
					// elegida tiene alguna. Comprobamos cada vez que cambia el
					// valor (con un pequeño debounce).
					var subcatTimer = null;
					function checkCategoryHasSubcats() {
						clearTimeout( subcatTimer );
						subcatTimer = setTimeout( function () {
							var v = input.getValue();
							if ( !v ) { subcatFieldset.$element.css( 'display', 'none' ); return; }
							getCategoryInfo( normalizeCategoryName( v ) ).then( function ( info ) {
								subcatFieldset.$element.css( 'display', info.subcats > 0 ? '' : 'none' );
								if ( info.subcats === 0 && subcatsCheckbox.isSelected() ) {
									subcatsCheckbox.setSelected( false );
								}
							} );
						}, 300 );
					}
					input.on( 'change', checkCategoryHasSubcats );
				}

				var okBtn = new OO.ui.ButtonWidget( {
					label: opts.okLabel || 'Add',
					flags: [ 'primary', 'progressive' ]
				} );
				var cancelBtn = new OO.ui.ButtonWidget( { label: 'Cancel' } );

				var actions = document.createElement( 'div' );
				actions.style.cssText = 'margin-top:14px;display:flex;gap:8px;justify-content:flex-end';
				actions.appendChild( cancelBtn.$element[ 0 ] );
				actions.appendChild( okBtn.$element[ 0 ] );

				var heading = document.createElement( 'h3' );
				heading.textContent = opts.title;
				heading.style.cssText = 'margin:0 0 12px 0;font-size:1.1em;font-weight:bold';

				var box = document.createElement( 'div' );
				box.style.cssText = 'background:#fff;padding:20px;border-radius:2px;min-width:440px;box-shadow:0 4px 16px rgba(0,0,0,0.3);font-family:sans-serif;color:#202122';
				box.appendChild( heading );
				box.appendChild( inputField.$element[ 0 ] );
				if ( subcatFieldset ) { box.appendChild( subcatFieldset.$element[ 0 ] ); }
				box.appendChild( actions );

				var overlay = document.createElement( 'div' );
				overlay.id = 'webamp-prompt-overlay';
				overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:100000;display:flex;align-items:center;justify-content:center';
				overlay.appendChild( box );

				function close( value ) {
					if ( overlay.parentNode ) {
						overlay.parentNode.removeChild( overlay );
					}
					resolve( value );
				}

				function getResult() {
					var val = input.getValue();
					var primary;
					if ( opts.multiSelect ) {
						primary = ( val && val.length ) ? val : null;
					} else {
						primary = val ? String( val ).trim() : null;
					}
					if ( !primary ) { return null; }
					if ( subcatsCheckbox ) {
						return {
							value: primary,
							includeSubcats: subcatsCheckbox.isSelected(),
							maxDepth: depthInput ? Number( depthInput.getValue() ) : SUBCAT_DEFAULT_DEPTH,
							maxFiles: limitInput ? Number( limitInput.getValue() ) : CATEGORY_TRACK_LIMIT
						};
					}
					return primary;
				}

				cancelBtn.on( 'click', function () { close( null ); } );
				okBtn.on( 'click', function () { close( getResult() ); } );
				if ( input.$input ) {
					input.$input.on( 'keydown', function ( e ) {
						if ( e.which === 27 ) {
							close( null );
						} else if ( e.which === 13 && !opts.multiSelect ) {
							close( getResult() );
						}
						// En multi-select, Enter añade la sugerencia
						// destacada como tag, no debemos interceptarlo.
					} );
				}
				overlay.addEventListener( 'click', function ( e ) {
					if ( e.target === overlay ) { close( null ); }
				} );

				document.body.appendChild( overlay );
				setTimeout( function () { input.focus(); }, 0 );
			} );
		} );
	}

	function pickerAddUrl() {
		loadOOUI().then( function () {
			return OO.ui.prompt( _t( 'dlg-add-url' ), {
				size: 'medium',
				textInput: { placeholder: 'https://…' }
			} );
		} ).then( function ( url ) {
			if ( !url ) { return; }
			appendToPlaylist( [ {
				url: url,
				metaData: { artist: '', title: url }
			} ] );
		} );
		return [];
	}

	function pickerAddCommonsFile() {
		showAutocompletePrompt( {
			title: _t( 'dlg-add-file-title' ),
			namespace: 6,
			audioOnly: true,
			multiSelect: true,
			placeholder: _t( 'dlg-add-file-ph' ),
			okLabel: _t( 'dlg-add-file-ok' )
		} ).then( function ( names ) {
			if ( !names || !names.length ) { return; }
			var entries = names.map( function ( n ) { return { file: normalizeFileTitle( n ) }; } );
			mw.notify( _t( 'files-loading', entries.length ), { tag: 'webamp' } );
			return resolveFileUrls( entries ).then( function ( tracks ) {
				if ( !tracks.length ) {
					mw.notify( _t( 'no-files-found' ), { type: 'warn', tag: 'webamp' } );
					return;
				}
				appendToPlaylist( tracks );
			} );
		} ).catch( function ( err ) {
			mw.notify( 'Error: ' + ( err.message || err ), { type: 'error', tag: 'webamp' } );
		} );
		return [];
	}

	function pickerAddCommonsCategory() {
		showAutocompletePrompt( {
			title: _t( 'dlg-add-cat-title' ),
			namespace: 14,
			placeholder: _t( 'dlg-add-cat-ph' ),
			okLabel: _t( 'dlg-add-cat-ok' ),
			showSubcatsCheckbox: true
		} ).then( function ( result ) {
			if ( !result ) { return; }
			var name = result.value || result;
			var depth = ( result.includeSubcats ) ? ( result.maxDepth || SUBCAT_DEFAULT_DEPTH ) : 0;
			var maxFiles = result.maxFiles || CATEGORY_TRACK_LIMIT;
			var cat = normalizeCategoryName( name );
			mw.notify( _t( 'cat-loading-x', cat ), { tag: 'webamp' } );
			return getCategoryTracks( cat, { maxDepth: depth, maxFiles: maxFiles } ).then( function ( tracks ) {
				if ( !tracks.length ) {
					mw.notify( _t( 'cat-empty', cat ), { type: 'warn', tag: 'webamp' } );
					return;
				}
				appendToPlaylist( tracks );
			} );
		} ).catch( function ( err ) {
			mw.notify( 'Error: ' + ( err.message || err ), { type: 'error', tag: 'webamp' } );
		} );
		return [];
	}

	function pickerSavePlaylist() {
		loadOOUI().then( function () {
			return OO.ui.prompt( _t( 'dlg-save-title' ), {
				size: 'medium',
				textInput: { placeholder: _t( 'dlg-save-ph' ) }
			} );
		} ).then( function ( name ) {
			if ( !name ) { return; }
			savePlaylistToManifest( name.trim() );
		} );
		return [];
	}

	function savePlaylistToManifest( name ) {
		var user = mw.config.get( 'wgUserName' );
		if ( !user ) {
			mw.notify( _t( 'must-login' ), { type: 'error', tag: 'webamp' } );
			return;
		}
		if ( !currentTracks || !currentTracks.length ) {
			mw.notify( _t( 'save-empty' ), { type: 'warn', tag: 'webamp' } );
			return;
		}
		var saveable = currentTracks.filter( function ( t ) { return t.commonsFile; } );
		if ( !saveable.length ) {
			mw.notify( _t( 'save-no-files' ), { type: 'warn', tag: 'webamp' } );
			return;
		}
		var pageTitle = 'User:' + user + '/' + MANIFEST_SUBPAGE;
		var api = new mw.Api();
		fetchManifest( user ).catch( function () { return []; } ).then( function ( manifest ) {
			manifest = ( manifest || [] ).filter( function ( p ) { return p.name !== name; } );
			manifest.push( {
				name: name,
				tracks: saveable.map( function ( t ) {
					return {
						file: t.commonsFile,
						title: ( t.metaData && t.metaData.title ) || '',
						artist: ( t.metaData && t.metaData.artist ) || ''
					};
				} )
			} );
			return api.postWithToken( 'csrf', {
				action: 'edit',
				title: pageTitle,
				text: JSON.stringify( manifest, null, 2 ),
				contentmodel: 'json',
				summary: 'Webamp: save playlist "' + name + '" (' + saveable.length + ' tracks)'
			} );
		} ).then( function () {
			mw.notify( _t( 'save-success', name, saveable.length ), { tag: 'webamp' } );
		} ).catch( function ( err ) {
			mw.notify( _t( 'save-failed', err.message || err ), { type: 'error', tag: 'webamp', autoHide: false } );
		} );
	}

	function pickerAddCurrentCategory() {
		if ( mw.config.get( 'wgNamespaceNumber' ) !== 14 ) {
			mw.notify( 'Open a category page first.', { type: 'warn', tag: 'webamp' } );
			return [];
		}
		var cat = mw.config.get( 'wgPageName' ).replace( /_/g, ' ' );
		mw.notify( _t( 'cat-loading-x', cat ), { tag: 'webamp' } );
		return getCategoryTracks( cat ).then( function ( tracks ) {
			if ( !tracks.length ) {
				mw.notify( _t( 'cat-empty', cat ), { type: 'warn', tag: 'webamp' } );
				return [];
			}
			appendToPlaylist( tracks );
			return [];
		} );
	}

	function buildFilePickers( manifest ) {
		// Order matters: these entries replace Webamp's default ADD URL /
		// ADD FILE / ADD DIR pickers. Keep URL/FILE/CAT in that order so
		// the ADD button menu reads naturally.
		var pickers = [
			{ contextMenuName: _t( 'menu-add-url' ),  filePicker: pickerAddUrl,             requiresNetwork: true },
			{ contextMenuName: _t( 'menu-add-file' ), filePicker: pickerAddCommonsFile,     requiresNetwork: true },
			{ contextMenuName: _t( 'menu-add-cat' ),  filePicker: pickerAddCommonsCategory, requiresNetwork: true },
			{ contextMenuName: _t( 'menu-save-pl' ),  filePicker: pickerSavePlaylist,       requiresNetwork: true },
			{ contextMenuName: _t( 'this-cat' ),      filePicker: pickerAddCurrentCategory, requiresNetwork: true }
		];
		( manifest || [] ).forEach( function ( pl ) {
			pickers.push( {
				contextMenuName: '▶ ' + pl.name,
				filePicker: function () {
					return resolveFileUrls( pl.tracks ).then( function ( tracks ) {
						if ( !tracks.length ) {
							mw.notify( 'Playlist "' + pl.name + '" has no valid tracks.', { type: 'warn', tag: 'webamp' } );
							return [];
						}
						setPlaylist( tracks, pl.name );
						return [];
					} );
				},
				requiresNetwork: true
			} );
		} );
		return pickers;
	}

	function ensureWebamp( opts ) {
		opts = opts || {};

		if ( webampInstance ) {
			if ( opts.tracks ) { setPlaylist( opts.tracks, opts.name ); }
			webampInstance.reopen();
			return Promise.resolve();
		}

		var user = mw.config.get( 'wgUserName' );
		mw.notify( _t( 'loading' ), { tag: 'webamp', autoHide: true } );

		return Promise.all( [
			loadScript( WEBAMP_URL ),
			user ? fetchManifest( user ).catch( function () { return []; } ) : Promise.resolve( [] )
		] ).then( function ( results ) {
			var manifest = results[ 1 ];
			if ( opts.tracks && opts.tracks.length ) {
				return { manifest: manifest, initial: opts.tracks, name: opts.name || '', autoplay: false };
			}
			var saved = loadState();
			if ( saved && saved.tracks && saved.tracks.length ) {
				return { manifest: manifest, initial: saved.tracks, name: saved.name || '', autoplay: true };
			}
			if ( manifest.length ) {
				return resolveFileUrls( manifest[ 0 ].tracks ).then( function ( t ) {
					return { manifest: manifest, initial: t, name: manifest[ 0 ].name, autoplay: false };
				} );
			}
			return { manifest: manifest, initial: [], name: '', autoplay: false };
		} ).then( function ( ctx ) {
			var Webamp = window.Webamp;
			if ( !Webamp ) { throw new Error( 'Webamp is not available.' ); }
			if ( !Webamp.browserIsSupported() ) { throw new Error( 'Browser is not supported.' ); }

			// Webamp positions its windows at (0,0) absolute by default,
			// which would cover the Commons header. Move them to the
			// top-right so Commons stays visible underneath. Si hay
			// posiciones guardadas (el usuario movió las ventanas), las
			// usamos en su lugar.
			var rightX = Math.max( 0, ( window.innerWidth || 1280 ) - 290 );
			var savedPos = loadWindowPositions() || {};
			var initialLayout = {
				main:      { position: savedPos.main      || { x: rightX, y: 80  } },
				equalizer: { position: savedPos.equalizer || { x: rightX, y: 196 } },
				playlist:  {
					position: savedPos.playlist || { x: rightX, y: 312 },
					size: { extraWidth: 0, extraHeight: 4 }
				}
			};

			injectWebampHostStyles();

			webampInstance = new Webamp( {
				initialTracks: ctx.initial,
				filePickers: buildFilePickers( ctx.manifest ),
				zIndex: 99999,
				__initialWindowLayout: initialLayout
			} );

			// Render into a dedicated div: passing document.body here would
			// make React (which Webamp uses internally) wipe the entire
			// Commons page when it mounts.
			var host = document.getElementById( 'webamp-host' );
			if ( !host ) {
				host = document.createElement( 'div' );
				host.id = 'webamp-host';
				document.body.appendChild( host );
			}

			currentTracks = ctx.initial;
			currentPlaylistName = ctx.name;
			currentTrackIndex = 0;
			saveState();

			if ( typeof webampInstance.onTrackDidChange === 'function' ) {
				webampInstance.onTrackDidChange( function ( track ) {
					if ( track && currentTracks ) {
						for ( var i = 0; i < currentTracks.length; i++ ) {
							if ( currentTracks[ i ].url === track.url ) {
								currentTrackIndex = i;
								break;
							}
						}
						saveState();
					}
					handleTrackChange( track );
				} );
			}
			// Note: we do NOT clear state on close, the last playlist is
			// remembered between sessions.

			if ( !saveTimer ) {
				saveTimer = setInterval( function () {
					saveState();
					saveWindowPositions();
				}, 5000 );
			}

			return webampInstance.renderWhenReady( host ).then( function () {
				patchPlaylistAddMenu();
				if ( ctx.autoplay && typeof webampInstance.play === 'function' ) {
					try { webampInstance.play(); } catch ( e ) { /* autoplay may be blocked */ }
				}
			} );
		} ).catch( function ( err ) {
			mw.notify( 'Webamp: ' + ( err && err.message ? err.message : err ), {
				type: 'error', tag: 'webamp', autoHide: false
			} );
			// eslint-disable-next-line no-console
			console.error( '[Webamp]', err );
		} );
	}

	function playCategoryFromUI( categoryTitle, opts ) {
		opts = opts || {};
		mw.notify( _t( 'cat-loading' ), { tag: 'webamp' } );
		return getCategoryTracks( categoryTitle, { maxDepth: opts.recursive ? SUBCAT_DEFAULT_DEPTH : 0 } ).then( function ( tracks ) {
			if ( !tracks.length ) {
				throw new Error( _t( 'cat-empty', categoryTitle ) );
			}
			return ensureWebamp( { tracks: tracks, name: categoryTitle } );
		} ).catch( function ( err ) {
			mw.notify( err.message || String( err ), { type: 'error', tag: 'webamp' } );
		} );
	}

	function appendCategoryFromUI( categoryTitle, opts ) {
		opts = opts || {};
		if ( !webampInstance ) { return playCategoryFromUI( categoryTitle, opts ); }
		mw.notify( _t( 'cat-loading' ), { tag: 'webamp' } );
		return getCategoryTracks( categoryTitle, { maxDepth: opts.recursive ? SUBCAT_DEFAULT_DEPTH : 0 } ).then( function ( tracks ) {
			if ( !tracks.length ) {
				throw new Error( _t( 'cat-empty', categoryTitle ) );
			}
			appendToPlaylist( tracks );
		} ).catch( function ( err ) {
			mw.notify( err.message || String( err ), { type: 'error', tag: 'webamp' } );
		} );
	}

	// ---------- UI insertion ------------------------------------------------

	// One menu of its own, rather than three loose entries in More.
	//
	// The three actions were added straight to p-cactions, so on a category
	// page they sat among Move, Protect, Delete and the rest with nothing
	// saying they belonged together or belonged to a music player. Vector 2022
	// draws a portlet created with mw.util.addPortlet as a real dropdown, so
	// they get one, placed next to More.
	//
	// mw.util.addPortlet arrived in MediaWiki 1.40. Where it is missing, or
	// where a skin declines to draw the new portlet, the links fall back to the
	// old behaviour rather than disappearing.
	var MENU_ID = 'p-webamp',
		menuTried = false;

	function webampMenu() {
		var existing = document.getElementById( MENU_ID );
		if ( existing ) {
			return MENU_ID;
		}
		if ( menuTried || typeof mw.util.addPortlet !== 'function' ) {
			return null;
		}
		menuTried = true;
		try {
			mw.util.addPortlet( MENU_ID, _t( 'menu-label' ), '#p-cactions' );
		} catch ( e ) {
			return null;
		}
		return document.getElementById( MENU_ID ) ? MENU_ID : null;
	}

	function addWebampPortletLink( label, tooltip, id, onClick ) {
		if ( document.getElementById( id ) ) {
			return;
		}
		var link = null,
			target = webampMenu();
		if ( target ) {
			link = mw.util.addPortletLink( target, '#', label, id, tooltip );
		}
		if ( !link ) {
			// No dedicated menu available. Put it where it used to go.
			var allPortlets = Array.prototype.map.call(
					document.querySelectorAll( '[id^="p-"]' ),
					function ( el ) { return el.id; }
				),
				preferred = [ 'p-cactions', 'p-views', 'p-tb', 'p-personal', 'p-namespaces' ],
				i;
			for ( i = 0; i < preferred.length; i++ ) {
				if ( allPortlets.indexOf( preferred[ i ] ) === -1 ) {
					continue;
				}
				link = mw.util.addPortletLink( preferred[ i ], '#', label, id, tooltip );
				if ( link ) {
					break;
				}
			}
			if ( !link && allPortlets.length ) {
				link = mw.util.addPortletLink( allPortlets[ 0 ], '#', label, id, tooltip );
			}
		}
		if ( !link ) {
			// eslint-disable-next-line no-console
			console.warn( '[Webamp] Could not add "' + id + '" to any portlet' );
			return;
		}
		link.addEventListener( 'click', function ( ev ) {
			ev.preventDefault();
			onClick();
		} );
	}

	function addCategoryPlayButton() {
		if ( mw.config.get( 'wgNamespaceNumber' ) !== 14 ) { return; }
		var pageName = mw.config.get( 'wgPageName' ).replace( /_/g, ' ' );
		// Solo añadimos las acciones que tienen sentido para esta categoría:
		// si no hay archivos no mostramos Play/Add; si no hay subcategorías
		// no mostramos Play recursively.
		getCategoryInfo( pageName ).then( function ( info ) {
			if ( info.files > 0 ) {
				addWebampPortletLink( '🎵 ' + _t( 'play-cat' ), _t( 'play-cat-tt' ),
					'pt-webamp-play-cat',
					function () { playCategoryFromUI( pageName ); } );
				addWebampPortletLink( '➕ ' + _t( 'add-cat-page' ), _t( 'add-cat-page-tt' ),
					'pt-webamp-add-cat',
					function () { appendCategoryFromUI( pageName ); } );
			}
			// Los mensajes y la lectura recursiva existían, pero ningún enlace
			// la ofrecía (visto el 5 de diciembre de 2026).
			if ( info.subcats > 0 ) {
				addWebampPortletLink( '🎵 ' + _t( 'play-cat-rec' ), _t( 'play-cat-rec-tt' ),
					'pt-webamp-play-cat-rec',
					function () { playCategoryFromUI( pageName, { recursive: true } ); } );
			}
		} );
	}

	function addEntryPoints() {
		// Entrada principal en el menú More.
		addWebampPortletLink( '🎵 ' + _t( 'open-webamp' ), _t( 'open-webamp-tt' ),
			'pt-webamp', function () { ensureWebamp(); } );

		addCategoryPlayButton();
	}

	function bootstrap() {
		if ( document.readyState === 'loading' ) {
			document.addEventListener( 'DOMContentLoaded', addEntryPoints, { once: true } );
		} else {
			addEntryPoints();
		}
	}

	mw.loader.using( [ 'mediawiki.util', 'mediawiki.api' ] ).then(
		bootstrap,
		function ( err ) {
			// eslint-disable-next-line no-console
			console.error( '[Webamp] mw.loader.using failed:', err );
		}
	);
}() );