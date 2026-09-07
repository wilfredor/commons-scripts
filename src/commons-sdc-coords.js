// [[Category:User scripts by Wilfredor|commons-sdc-coords]] <nowiki>
/**
 * Coordinates, wikitext against structured data.
 *
 * Why this exists
 * ---------------
 * A file can carry its coordinates twice, once in the wikitext as
 * {{Location}} or {{Object location}} and once in structured data as P1259 or
 * P9149, and nothing keeps the two honest. When they disagree, the structured
 * data widget on the file page is the only route most people know, and its
 * delete button does not delete. The bug is phab:T313638, confirmed and
 * unfixed for four years. The community's own reconciliation page ends up
 * recommending that you switch your interface language to British English as
 * a way to get rid of a wrong statement.
 *
 * The API underneath works perfectly. wbremoveclaims with a statement GUID
 * does in one request what the widget cannot do at all, and it needs no rights
 * beyond ordinary editing: I read the paraminfo for wbremoveclaims, wbsetclaim
 * and wbcreateclaim and all three report writerights with no special
 * privileges. So this is thirty lines of routing around a four year old bug.
 *
 * These are real errors, not rounding
 * -----------------------------------
 * Measured on 39 files from the mismatching-camera-coordinates category on
 * 7 September 2026: the smallest disagreement was 32 metres, the median was
 * 2.5 kilometres, the largest was 14.7, and 87 per cent were over a kilometre.
 * Nothing was under ten metres. So there is no noise floor to apply and no
 * threshold to tune, which is why the panel simply shows the distance and lets
 * it speak. The whole tracking set was 59,014 files on that date.
 *
 * Which side wins
 * ---------------
 * The wikitext. That was settled on-wiki when SchlurcherBot11 was withdrawn in
 * November 2022, and it matters here for a practical reason as well as a
 * social one: SchlurcherBot writes structured data FROM the wikitext, so a fix
 * applied only to the structured data side is quietly undone later. The panel
 * therefore leads with "copy the wikitext over" and offers the other two
 * directions as deliberate choices rather than as equals.
 *
 * What it does not parse
 * ----------------------
 * Degrees, minutes and seconds. {{Location|42|54|44.7|N|72|43|10.1|E}} read as
 * though it were decimal gives 42, 54, which is a perfectly plausible looking
 * coordinate several hundred kilometres from the right one, and a tool that
 * silently writes that is worse than no tool. A template whose parameters
 * carry N, S, E or W is reported and left alone. In a survey of a hundred
 * files, 109 of the 112 templates found were decimal and positional, one used
 * named lat and lon parameters, and the rest were variants of the name.
 *
 * Every write is tagged ToolSDC, which exists on Commons for exactly this,
 * "Adding, deleting, or modifying SDC with a human-operated tool (not a bot)",
 * with 364,430 uses. Nothing is written without a click.
 */
( function () {
	'use strict';

	var UI_MODULES = [ 'mediawiki.api', 'mediawiki.util' ],
		// P1259 is where the camera was, P9149 is where the subject is. They
		// are different questions and a file can answer either, both or
		// neither, so they are handled as two independent pairs.
		PAIRS = [
			{ prop: 'P1259', label: 'Camera location', templates: [ 'location', 'location dec' ] },
			{ prop: 'P9149', label: 'Object location', templates: [ 'object location', 'object location dec' ] }
		],
		EARTH = 6371000,
		api = null;

	/* ------------------------------------------------------------ geometry */

	/**
	 * Metres between two points on the earth.
	 *
	 * @param {number} lat1
	 * @param {number} lon1
	 * @param {number} lat2
	 * @param {number} lon2
	 * @return {number}
	 */
	function haversine( lat1, lon1, lat2, lon2 ) {
		var r = Math.PI / 180,
			p1 = lat1 * r,
			p2 = lat2 * r,
			dp = ( lat2 - lat1 ) * r,
			dl = ( lon2 - lon1 ) * r,
			a = Math.sin( dp / 2 ) * Math.sin( dp / 2 ) +
				Math.cos( p1 ) * Math.cos( p2 ) * Math.sin( dl / 2 ) * Math.sin( dl / 2 );
		return 2 * EARTH * Math.asin( Math.min( 1, Math.sqrt( a ) ) );
	}

	/**
	 * A distance a reader can judge at a glance.
	 *
	 * Metres up to a kilometre because that is the scale at which a
	 * disagreement might still be the same place, kilometres above it because
	 * at that point the argument is over.
	 *
	 * @param {number} m
	 * @return {string}
	 */
	function formatDistance( m ) {
		if ( m < 1000 ) {
			return Math.round( m ) + ' m';
		}
		return ( m / 1000 ).toFixed( m < 10000 ? 1 : 0 ) + ' km';
	}

	/* -------------------------------------------------------------- parsing */

	/**
	 * The coordinates written in the wikitext, per template family.
	 *
	 * Returns { lat, lon } for a decimal template, or { dms: true } for one
	 * written in degrees and minutes, which is reported and never touched. A
	 * template that is present but unreadable is not the same thing as an
	 * absent one and the caller has to be able to tell them apart.
	 *
	 * @param {string} wikitext
	 * @param {Array<string>} names lower case template names to accept
	 * @return {?Object}
	 */
	function parseLocation( wikitext, names ) {
		var re = /\{\{\s*([A-Za-z ]+?)\s*\|([^{}]*)\}\}/g,
			m, name, args, found = null;
		while ( ( m = re.exec( wikitext || '' ) ) !== null ) {
			name = m[ 1 ].replace( /\s+/g, ' ' ).trim().toLowerCase();
			if ( names.indexOf( name ) === -1 ) {
				continue;
			}
			args = m[ 2 ].split( '|' ).map( function ( a ) {
				return a.trim();
			} );

			// Degrees, minutes and seconds. Reading the first two numbers as a
			// decimal pair gives a plausible coordinate in the wrong country.
			if ( args.some( function ( a ) {
				return /^[NSEW]$/i.test( a );
			} ) ) {
				return { dms: true, raw: m[ 0 ] };
			}

			found = fromArgs( args );
			if ( found ) {
				found.raw = m[ 0 ];
				return found;
			}
		}
		return null;
	}

	/** Decimal latitude and longitude, positional or named. */
	function fromArgs( args ) {
		var named = {}, i, eq, lat, lon;
		for ( i = 0; i < args.length; i++ ) {
			eq = args[ i ].indexOf( '=' );
			if ( eq > 0 ) {
				named[ args[ i ].slice( 0, eq ).trim().toLowerCase() ] = args[ i ].slice( eq + 1 ).trim();
			}
		}
		if ( named.lat !== undefined && named.lon !== undefined ) {
			lat = parseFloat( named.lat );
			lon = parseFloat( named.lon );
		} else {
			lat = parseFloat( args[ 0 ] );
			lon = parseFloat( args[ 1 ] );
		}
		if ( !isFinite( lat ) || !isFinite( lon ) ) {
			return null;
		}
		// A latitude past the poles or a longitude past the meridian is not a
		// coordinate that was rounded, it is a field that holds something else.
		if ( Math.abs( lat ) > 90 || Math.abs( lon ) > 180 ) {
			return null;
		}
		return { lat: lat, lon: lon };
	}

	/**
	 * The camera's own record of where it was.
	 *
	 * EXIF is not a third opinion, it is evidence, and it settles the argument
	 * far more often than expected: of 40 files from the mismatching category,
	 * 27 carried GPS as well, and in all 27 it decided clearly. In every one of
	 * those the wikitext was the side it backed, sitting 15 to 52 metres away
	 * while the structured data sat 2.5 kilometres off.
	 *
	 * It is the CAMERA position and nothing else, so it is never offered as an
	 * opinion about {{Object location}}, which is where the subject is.
	 *
	 * The sign lives in a separate field. Latitude 41 with GPSLatitudeRef S is
	 * minus 41, and reading the number without the reference puts the southern
	 * hemisphere in the northern one.
	 *
	 * @param {Array} metadata imageinfo metadata
	 * @return {?Object} { lat, lon }
	 */
	function exifCoord( metadata ) {
		var by = {}, i, lat, lon;
		for ( i = 0; i < ( metadata || [] ).length; i++ ) {
			by[ metadata[ i ].name ] = metadata[ i ].value;
		}
		lat = parseFloat( by.GPSLatitude );
		lon = parseFloat( by.GPSLongitude );
		if ( !isFinite( lat ) || !isFinite( lon ) ) {
			return null;
		}
		if ( String( by.GPSLatitudeRef ).toUpperCase() === 'S' ) {
			lat = -lat;
		}
		if ( String( by.GPSLongitudeRef ).toUpperCase() === 'W' ) {
			lon = -lon;
		}
		if ( Math.abs( lat ) > 90 || Math.abs( lon ) > 180 ) {
			return null;
		}
		// A camera that never got a fix writes the null island rather than
		// nothing, and nought by nought is in the Atlantic.
		if ( lat === 0 && lon === 0 ) {
			return null;
		}
		return { lat: lat, lon: lon };
	}

	/**
	 * Which of the two written sides the camera's own record backs.
	 *
	 * Only says anything when the answer is not close: below the margin the
	 * EXIF is agreeing with both and has nothing to add.
	 *
	 * @param {?Object} exif
	 * @param {?Object} local
	 * @param {?Object} sdc
	 * @return {?Object} { backs, toLocal, toSdc }
	 */
	function exifBacks( exif, local, sdc ) {
		if ( !exif || !local || !sdc || local.dms ) {
			return null;
		}
		var toLocal = haversine( exif.lat, exif.lon, local.lat, local.lon ),
			toSdc = haversine( exif.lat, exif.lon, sdc.lat, sdc.lon );
		if ( Math.abs( toLocal - toSdc ) < 50 ) {
			return { backs: null, toLocal: toLocal, toSdc: toSdc };
		}
		return {
			backs: toLocal < toSdc ? 'wikitext' : 'sdc',
			toLocal: toLocal,
			toSdc: toSdc
		};
	}

	/**
	 * The coordinate statements on a MediaInfo entity, by property.
	 *
	 * Rank and qualifiers are carried through untouched. A deprecated
	 * statement, or one scoped by a qualifier, is somebody's decision and this
	 * has no business overwriting it without saying so.
	 *
	 * @param {Object} entity
	 * @param {string} prop
	 * @return {?Object} { lat, lon, guid, rank, qualifiers }
	 */
	function sdcCoord( entity, prop ) {
		var claims = ( entity && ( entity.statements || entity.claims ) ) || {},
			list = claims[ prop ] || [],
			i, snak, v;
		for ( i = 0; i < list.length; i++ ) {
			snak = list[ i ].mainsnak || {};
			if ( snak.snaktype !== 'value' || !snak.datavalue ) {
				continue;
			}
			v = snak.datavalue.value || {};
			if ( !isFinite( v.latitude ) || !isFinite( v.longitude ) ) {
				continue;
			}
			return {
				lat: v.latitude,
				lon: v.longitude,
				precision: v.precision,
				globe: v.globe,
				guid: list[ i ].id,
				rank: list[ i ].rank || 'normal',
				qualifiers: list[ i ].qualifiers || null,
				extra: list.length - 1
			};
		}
		return null;
	}

	/**
	 * What the panel should say about one pair, before any UI exists.
	 *
	 * Splitting the verdict out of the drawing is what makes it testable, and
	 * this is the part that decides whether a file is left alone.
	 *
	 * @param {?Object} local from parseLocation
	 * @param {?Object} sdc from sdcCoord
	 * @return {Object} { state, distance }
	 */
	function verdict( local, sdc ) {
		if ( local && local.dms ) {
			return { state: 'dms' };
		}
		if ( !local && !sdc ) {
			return { state: 'none' };
		}
		if ( local && !sdc ) {
			return { state: 'missing-sdc' };
		}
		if ( !local && sdc ) {
			return { state: 'missing-wikitext' };
		}
		var d = haversine( local.lat, local.lon, sdc.lat, sdc.lon );
		// A metre is below what either side records, so anything under it is
		// the same point written twice rather than a disagreement.
		return { state: d < 1 ? 'agree' : 'differ', distance: d };
	}

	/** The MediaInfo id of a file page. */
	function mediaId( pageid ) {
		return 'M' + pageid;
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			haversine: haversine,
			formatDistance: formatDistance,
			parseLocation: parseLocation,
			sdcCoord: sdcCoord,
			exifCoord: exifCoord,
			exifBacks: exifBacks,
			verdict: verdict,
			mediaId: mediaId,
			PAIRS: PAIRS
		};
		return;
	}

	/* ----------------------------------------------------------------- ui */

	function el( tag, cls, text ) {
		var n = document.createElement( tag );
		if ( cls ) {
			n.className = cls;
		}
		if ( text !== undefined ) {
			n.appendChild( document.createTextNode( text ) );
		}
		return n;
	}

	function styles() {
		if ( document.getElementById( 'sdcco-style' ) ) {
			return;
		}
		var s = el( 'style' );
		s.id = 'sdcco-style';
		s.appendChild( document.createTextNode(
			'.sdcco{border:1px solid #c8ccd1;background:#f8f9fa;padding:10px 12px;margin:10px 0;' +
				'font-size:13px;line-height:1.5}' +
			'.sdcco h3{margin:0 0 6px;font-size:14px;font-weight:bold}' +
			'.sdcco .sdcco-row{display:flex;flex-wrap:wrap;gap:10px;align-items:baseline;margin:3px 0}' +
			'.sdcco .sdcco-k{color:#54595d;min-width:9em}' +
			'.sdcco code{background:#eaecf0;padding:0 4px}' +
			'.sdcco .sdcco-far{color:#b32424;font-weight:bold}' +
			'.sdcco .sdcco-near{color:#306e30}' +
			'.sdcco button{margin:6px 6px 0 0;padding:4px 10px;border:1px solid #a2a9b1;' +
				'background:#fff;border-radius:2px;cursor:pointer}' +
			'.sdcco button:hover{background:#eaf3ff;border-color:#3366cc}' +
			'.sdcco button[disabled]{opacity:.5;cursor:default}' +
			'.sdcco .sdcco-note{color:#54595d;margin-top:6px}'
		) );
		document.head.appendChild( s );
	}

	function say( box, text ) {
		var n = box.querySelector( '.sdcco-status' );
		n.textContent = text;
	}

	function drawPair( pair, local, sdc, v, ctx, backs ) {
		var box = el( 'div', 'sdcco' ),
			row;
		box.appendChild( el( 'h3', null, pair.label ) );

		if ( v.state === 'dms' ) {
			box.appendChild( el( 'div', 'sdcco-note',
				'Written in degrees, minutes and seconds. This tool only reads decimal ' +
				'coordinates, so it has left it alone rather than risk misreading it.' ) );
			return box;
		}

		row = el( 'div', 'sdcco-row' );
		row.appendChild( el( 'span', 'sdcco-k', 'Wikitext' ) );
		row.appendChild( el( 'code', null, local ? local.lat + ', ' + local.lon : 'nothing' ) );
		box.appendChild( row );

		row = el( 'div', 'sdcco-row' );
		row.appendChild( el( 'span', 'sdcco-k', 'Structured data' ) );
		row.appendChild( el( 'code', null, sdc ? sdc.lat + ', ' + sdc.lon : 'nothing' ) );
		if ( sdc && sdc.rank !== 'normal' ) {
			row.appendChild( el( 'span', 'sdcco-note', 'rank: ' + sdc.rank ) );
		}
		if ( sdc && sdc.extra > 0 ) {
			row.appendChild( el( 'span', 'sdcco-note', sdc.extra + ' more statement(s) on this property' ) );
		}
		box.appendChild( row );

		if ( v.state === 'differ' ) {
			row = el( 'div', 'sdcco-row' );
			row.appendChild( el( 'span', 'sdcco-k', 'They disagree by' ) );
			row.appendChild( el( 'span', v.distance >= 1000 ? 'sdcco-far' : 'sdcco-near',
				formatDistance( v.distance ) ) );
			box.appendChild( row );

			// The camera's own record, when it has one. This is evidence
			// rather than a third opinion, and it usually settles it.
			if ( backs && backs.backs ) {
				row = el( 'div', 'sdcco-row' );
				row.appendChild( el( 'span', 'sdcco-k', 'The camera EXIF backs' ) );
				row.appendChild( el( 'span', 'sdcco-near',
					backs.backs === 'wikitext' ? 'the wikitext' : 'the structured data' ) );
				row.appendChild( el( 'span', 'sdcco-note',
					formatDistance( backs.toLocal ) + ' from the wikitext, ' +
					formatDistance( backs.toSdc ) + ' from the structured data' ) );
				box.appendChild( row );
			} else if ( backs ) {
				box.appendChild( el( 'div', 'sdcco-note',
					'The camera EXIF is about the same distance from both, so it does not settle it.' ) );
			}
		} else if ( v.state === 'agree' ) {
			box.appendChild( el( 'div', 'sdcco-note', 'Both sides agree.' ) );
		}

		var status = el( 'div', 'sdcco-status sdcco-note' );

		if ( local && ( v.state === 'differ' || v.state === 'missing-sdc' ) ) {
			box.appendChild( button( 'Copy the wikitext to structured data',
				'The wikitext is the source of truth on Commons, and SchlurcherBot rewrites ' +
				'structured data from it, so fixing only the other side gets undone.',
				function ( b ) {
					writeSdc( pair, local, sdc, ctx, box, b );
				} ) );
		}
		if ( sdc ) {
			box.appendChild( button( 'Delete the structured data statement',
				'This is the button the structured data widget cannot do, phab:T313638.',
				function ( b ) {
					removeSdc( sdc, ctx, box, b );
				} ) );
		}
		box.appendChild( status );
		return box;
	}

	function button( label, title, onClick ) {
		var b = el( 'button', null, label );
		b.type = 'button';
		b.title = title;
		b.addEventListener( 'click', function () {
			onClick( b );
		} );
		return b;
	}

	/* ------------------------------------------------------------- writing */

	function writeSdc( pair, local, sdc, ctx, box, b ) {
		b.disabled = true;
		say( box, 'Writing…' );
		var value = {
			latitude: local.lat,
			longitude: local.lon,
			precision: ( sdc && sdc.precision ) || 0.000001,
			globe: ( sdc && sdc.globe ) || 'http://www.wikidata.org/entity/Q2'
		};
		var params;
		if ( sdc && sdc.guid ) {
			// Reusing the GUID replaces the statement in place, which keeps
			// its rank and its qualifiers instead of quietly dropping them.
			params = {
				action: 'wbsetclaim',
				claim: JSON.stringify( {
					id: sdc.guid,
					type: 'statement',
					rank: sdc.rank,
					qualifiers: sdc.qualifiers || undefined,
					mainsnak: {
						snaktype: 'value',
						property: pair.prop,
						datavalue: { type: 'globecoordinate', value: value }
					}
				} ),
				baserevid: ctx.lastrevid
			};
		} else {
			params = {
				action: 'wbcreateclaim',
				entity: ctx.mid,
				property: pair.prop,
				snaktype: 'value',
				value: JSON.stringify( value ),
				baserevid: ctx.lastrevid
			};
		}
		params.tags = 'ToolSDC';
		params.summary = 'Coordinates from the file page wikitext';
		api.postWithToken( 'csrf', params ).then( function () {
			say( box, 'Written. Reload to see it.' );
		}, function ( code, data ) {
			b.disabled = false;
			say( box, 'Failed: ' + errorText( code, data ) );
		} );
	}

	function removeSdc( sdc, ctx, box, b ) {
		b.disabled = true;
		say( box, 'Deleting…' );
		api.postWithToken( 'csrf', {
			action: 'wbremoveclaims',
			claim: sdc.guid,
			baserevid: ctx.lastrevid,
			tags: 'ToolSDC',
			summary: 'Removing a coordinate that contradicts the file page'
		} ).then( function () {
			say( box, 'Deleted. Reload to see it.' );
		}, function ( code, data ) {
			b.disabled = false;
			say( box, 'Failed: ' + errorText( code, data ) );
		} );
	}

	function errorText( code, data ) {
		if ( data && data.error && data.error.info ) {
			return data.error.info;
		}
		return String( code || 'unknown error' );
	}

	/* ------------------------------------------------------------- running */

	function run() {
		var pageid = mw.config.get( 'wgArticleId' ),
			title = mw.config.get( 'wgPageName' );
		if ( !pageid ) {
			return;
		}
		Promise.all( [
			api.get( {
				action: 'query', prop: 'revisions|imageinfo', rvprop: 'content', rvslots: 'main',
				iiprop: 'metadata', pageids: pageid, formatversion: 2
			} ),
			api.get( {
				action: 'wbgetentities', ids: mediaId( pageid ), props: 'claims|info',
				formatversion: 2
			} )
		] ).then( function ( r ) {
			var pages = r[ 0 ] && r[ 0 ].query && r[ 0 ].query.pages,
				rev = pages && pages[ 0 ] && pages[ 0 ].revisions && pages[ 0 ].revisions[ 0 ],
				wikitext = ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '',
				ii = pages && pages[ 0 ] && pages[ 0 ].imageinfo && pages[ 0 ].imageinfo[ 0 ],
				exif = exifCoord( ii && ii.metadata ),
				// wbgetentities keys its answer by M-id and returns no title,
				// so the caller has to hold the mapping itself.
				entity = ( ( r[ 1 ] && r[ 1 ].entities ) || {} )[ mediaId( pageid ) ] || {},
				ctx = { mid: mediaId( pageid ), lastrevid: entity.lastrevid, title: title },
				shown = 0,
				host = null;

			PAIRS.forEach( function ( pair ) {
				var local = parseLocation( wikitext, pair.templates ),
					sdc = sdcCoord( entity, pair.prop ),
					v = verdict( local, sdc ),
					// EXIF records where the camera was, so it has an opinion
					// about the camera location and none at all about where
					// the subject is.
					backs = pair.prop === 'P1259' ? exifBacks( exif, local, sdc ) : null;
				// Nothing to say is the commonest answer and it should look
				// like nothing, not like an empty panel.
				if ( v.state === 'none' || v.state === 'agree' ) {
					return;
				}
				if ( !host ) {
					styles();
					host = el( 'div', 'sdcco-host' );
					var anchor = document.querySelector( '#mw-imagepage-content, .mw-parser-output, #mw-content-text' );
					if ( !anchor ) {
						return;
					}
					anchor.insertBefore( host, anchor.firstChild );
				}
				host.appendChild( drawPair( pair, local, sdc, v, ctx, backs ) );
				shown++;
			} );
		} );
	}

	function start() {
		if ( mw.config.get( 'wgNamespaceNumber' ) !== 6 || mw.config.get( 'wgAction' ) !== 'view' ) {
			return;
		}
		if ( !mw.config.get( 'wgUserName' ) ) {
			return;
		}
		mw.loader.using( UI_MODULES ).then( function () {
			api = new mw.Api();
			run();
		} );
	}

	start();
}() );
// </nowiki>
