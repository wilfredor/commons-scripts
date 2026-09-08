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
				// A template that says where it came from. source:exif means a
				// bot copied the EXIF in here, so this is not a second witness,
				// it is the same number again. See fromExif below.
				found.fromExif = args.some( function ( a ) {
					return /^source\s*:\s*exif$/i.test( a );
				} );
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
	function exifCoord( metadata, swapped ) {
		var by = {}, i, lat, lon;
		// Fields only a camera writes. Without one of them the GPS was put
		// there by whatever pipeline produced the file, and a scan of an 1898
		// postcard carrying a coordinate is not a camera saying where it was.
		var HARDWARE = [ 'FNumber', 'ISOSpeedRatings', 'ExposureTime', 'FocalLength' ];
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
		// A camera that never got a fix writes something rather than nothing,
		// and the something is always one of these. Nought by nought is in the
		// Atlantic. Ninety by nought is the North Pole, which is what
		// File:16-09-02-Wahlkampfabschluss in Warnemuende-RR2 4842.jpg carries
		// and what this wrote over a coordinate a person had set in 2020.
		if ( ( lat === 0 && lon === 0 ) || Math.abs( lat ) === 90 ) {
			return null;
		}
		// Latitude and longitude the wrong way round. On
		// File:Borsigwalde Klinnerweg-001.JPG the EXIF reads 13.30, 52.58 and
		// the file is in Berlin, at 52.58, 13.30. Read in the order given it
		// lands in the Arabian Sea. It cannot be told apart from a real pair
		// in general, but it can when the swap is what the other side says,
		// which is the only case where this matters.
		if ( swapped && Math.abs( swapped.lat - lon ) < 0.001 &&
			Math.abs( swapped.lon - lat ) < 0.001 ) {
			return null;
		}
		if ( !( by.Make || by.Model ) ) {
			return null;
		}
		for ( i = 0; i < HARDWARE.length; i++ ) {
			if ( by[ HARDWARE[ i ] ] !== undefined ) {
				return { lat: lat, lon: lon };
			}
		}
		return null;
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
	 * Which side the evidence is on, for a whole file.
	 *
	 * Three answers and only two of them are actionable. Across 200 files of
	 * the mismatching category the split was 80 for the wikitext, 26 for the
	 * structured data and 6 too close to call, with another 88 carrying no
	 * usable EXIF at all. So a batch that assumed the wikitext always wins
	 * would write a wrong coordinate on close to a quarter of what it touched,
	 * which is why this returns the evidence's answer and not the policy's.
	 *
	 * @param {?Object} local
	 * @param {?Object} sdc
	 * @param {?Object} exif
	 * @return {string} 'wikitext', 'sdc' or 'undecided'
	 */
	function classify( local, sdc, exif ) {
		var b = exifBacks( exif, local, sdc );
		if ( !b || !b.backs ) {
			return 'undecided';
		}
		// The reasoning below was wrong in both directions and this is what it
		// cost. On File:Venezia- Piazza San Marco - 50337056581.jpg the
		// uploader removed the EXIF claim by hand in September 2020, set the
		// right one, and marked the file page "bad location". In August 2025
		// Rkieferbot put the EXIF back into the wikitext, its summary reading
		// "Bot: Inserted location tag from EXIF". This then read the wikitext
		// and the EXIF agreeing and overwrote his correction with a point 474
		// metres away, on the Rialto bridge instead of Piazza San Marco, from
		// a camera, a Nikon D750, that has no GPS receiver in it at all.
		//
		// So when the template says where its numbers came from and the answer
		// is the EXIF, there is nothing here to compare. Two readings of one
		// number are not two witnesses.
		if ( local && local.fromExif ) {
			return 'undecided';
		}
		// The two directions are NOT symmetric, and reading them as though
		// they were is the mistake this nearly shipped.
		//
		// Structured data P1259 is written FROM the EXIF by bots. Rkieferbot's
		// own edit summaries say so outright, "Bot: Replaced {{GPS EXIF}} with
		// {{location}} using local EXIF data", and BotMultichill's say "Found
		// GPS coordinates in EXIF". So "the EXIF agrees with the structured
		// data" is not a witness agreeing with a claim, it is the same number
		// read twice, and what it really means is that a human moved the
		// wikitext away from what the camera recorded. On File:"Ancla" -
		// Willie Gutman - 01.jpg the bot wrote the EXIF into SDC and the
		// uploader then edited the wikitext to something 107 metres away.
		// Overwriting that would undo somebody's correction.
		//
		// The other direction carries real information: the EXIF agrees with
		// the wikitext and the structured data does not, which means the
		// statement did not come from this file's EXIF and has drifted.
		return b.backs === 'wikitext' ? 'wikitext' : 'undecided';
	}

	/**
	 * The same location template with new numbers and nothing else changed.
	 *
	 * A file page carries assessments, structured data and templates that no
	 * script should rewrite because it was asked to correct two numbers, so
	 * this replaces the coordinates where they stand and leaves every other
	 * byte alone. The trailing parameters matter: region, heading, source and
	 * the rest ride along untouched, because losing a heading is losing
	 * information nobody asked to delete.
	 *
	 * Returns null when there is nothing safe to do, which includes a template
	 * written in degrees and minutes and a page with no such template at all.
	 *
	 * @param {string} wikitext
	 * @param {Array<string>} names
	 * @param {number} lat
	 * @param {number} lon
	 * @return {?string}
	 */
	function replaceLocation( wikitext, names, lat, lon ) {
		var re = /\{\{\s*([A-Za-z ]+?)\s*\|([^{}]*)\}\}/g,
			out = null, m, name, args, i, eq, key, done;
		while ( ( m = re.exec( wikitext || '' ) ) !== null ) {
			name = m[ 1 ].replace( /\s+/g, ' ' ).trim().toLowerCase();
			if ( names.indexOf( name ) === -1 ) {
				continue;
			}
			args = m[ 2 ].split( '|' );
			// Never touch degrees and minutes.
			for ( i = 0; i < args.length; i++ ) {
				if ( /^\s*[NSEW]\s*$/i.test( args[ i ] ) ) {
					return null;
				}
			}

			done = false;
			for ( i = 0; i < args.length; i++ ) {
				eq = args[ i ].indexOf( '=' );
				if ( eq <= 0 ) {
					continue;
				}
				key = args[ i ].slice( 0, eq ).trim().toLowerCase();
				if ( key === 'lat' ) {
					args[ i ] = args[ i ].slice( 0, eq + 1 ) + num( lat );
					done = true;
				} else if ( key === 'lon' ) {
					args[ i ] = args[ i ].slice( 0, eq + 1 ) + num( lon );
					done = true;
				}
			}
			if ( !done ) {
				if ( args.length < 2 ) {
					return null;
				}
				args[ 0 ] = keepSpacing( args[ 0 ], num( lat ) );
				args[ 1 ] = keepSpacing( args[ 1 ], num( lon ) );
			}

			out = wikitext.slice( 0, m.index ) +
				'{{' + m[ 1 ] + '|' + args.join( '|' ) + '}}' +
				wikitext.slice( m.index + m[ 0 ].length );
			return out;
		}
		return null;
	}

	/** A number written the way a coordinate is written, without exponentials. */
	function num( v ) {
		var s = ( Math.round( v * 1e7 ) / 1e7 ).toFixed( 7 ).replace( /0+$/, '' ).replace( /\.$/, '' );
		return s;
	}

	/** The new value with the old parameter's own leading and trailing spaces. */
	function keepSpacing( original, value ) {
		var lead = ( /^\s*/.exec( original ) || [ '' ] )[ 0 ],
			tail = ( /\s*$/.exec( original ) || [ '' ] )[ 0 ];
		return lead + value + tail;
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

	function rowFor( p, entity ) {
		var rev = p.revisions && p.revisions[ 0 ],
			wikitext = ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '',
			ii = p.imageinfo && p.imageinfo[ 0 ],
			local = parseLocation( wikitext, PAIRS[ 0 ].templates ),
			sdc = sdcCoord( entity, PAIRS[ 0 ].prop ),
			exif = exifCoord( ii && ii.metadata, sdc ),
			v = verdict( local, sdc );
		if ( v.state === 'agree' ) {
			// Both sides say the same thing and the category still lists it.
			// Not a fault to fix, an index to refresh.
			return { title: p.title, stale: true };
		}
		if ( v.state !== 'differ' ) {
			return null;
		}
		return {
			title: p.title, pageid: p.pageid, wikitext: wikitext,
			local: local, sdc: sdc, exif: exif, distance: v.distance,
			backs: classify( local, sdc, exif ), lastrevid: entity.lastrevid
		};
	}

	/**
	 * A continuation token, checked before it is sent.
	 *
	 * politeGet retries maxlag and 429 and rethrows everything else, and
	 * badcontinue is everything else. A corrupted key would therefore kill
	 * every future run over that category after reading nothing, with no way
	 * for the person in front of it to know why. The token has a shape, so it
	 * can be checked: type, hex of the uppercased sortkey, page id.
	 */
	function goodToken( t ) {
		return typeof t === 'string' && /^(?:file|page|subcat)\|[0-9a-fA-F]*\|\d+$/.test( t );
	}

	function tokenHex( t ) {
		var m = /^[^|]*\|([0-9a-fA-F]*)\|/.exec( t || '' );
		return m ? m[ 1 ].toLowerCase() : '';
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			haversine: haversine,
			formatDistance: formatDistance,
			parseLocation: parseLocation,
			sdcCoord: sdcCoord,
			exifCoord: exifCoord,
			exifBacks: exifBacks,
			classify: classify,
			replaceLocation: replaceLocation,
			verdict: verdict,
			mediaId: mediaId,
			rowFor: rowFor,
			goodToken: goodToken,
			tokenHex: tokenHex,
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
			'.sdcco .sdcco-note{color:#54595d;margin-top:6px}' +
			'.sdcco-batch{padding:8px 12px}' +
			'.sdcco-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}' +
			'.sdcco-bar strong{flex:0 0 auto}' +
			'.sdcco-bar button{margin:0}' +
			'.sdcco-progress{flex:1 1 160px;min-width:120px;height:12px}' +
			'.sdcco-bar .sdcco-status{margin:0;flex:0 0 auto;font-variant-numeric:tabular-nums}' +
			'.sdcco-fold{margin-top:8px}' +
			'.sdcco-fold>summary{cursor:pointer;color:#3366cc}' +
			'.sdcco-fold[open]>summary{margin-bottom:6px}'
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
		post( params ).then( function () {
			say( box, 'Written. Reload to see it.' );
		}, function ( why ) {
			b.disabled = false;
			say( box, 'Failed: ' + reason( why ) );
		} );
	}

	function removeSdc( sdc, ctx, box, b ) {
		b.disabled = true;
		say( box, 'Deleting…' );
		post( {
			action: 'wbremoveclaims',
			claim: sdc.guid,
			baserevid: ctx.lastrevid,
			tags: 'ToolSDC',
			summary: 'Removing a coordinate that contradicts the file page'
		} ).then( function () {
			say( box, 'Deleted. Reload to see it.' );
		}, function ( why ) {
			b.disabled = false;
			say( box, 'Failed: ' + reason( why ) );
		} );
	}

	function errorText( code, data ) {
		return {
			code: ( data && data.error && data.error.code ) || String( code || 'unknown' ),
			info: ( data && data.error && data.error.info ) ||
				String( code || 'unknown error' )
		};
	}

	/** What to show a person about a failure. */
	function reason( e ) {
		return ( e && e.info ) || String( e || 'unknown error' );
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
				// wbgetentities keys its answer by M-id and returns no title,
				// so the caller has to hold the mapping itself.
				entity = ( ( r[ 1 ] && r[ 1 ].entities ) || {} )[ mediaId( pageid ) ] || {},
				ctx = { mid: mediaId( pageid ), lastrevid: entity.lastrevid, title: title },
				exif = exifCoord( ii && ii.metadata,
					sdcCoord( entity, PAIRS[ 0 ].prop ) ),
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


	/* ------------------------------------------------------ a whole category */

	// The files the category page is showing, which is what the reader is
	// looking at. Nothing is fetched beyond the page, the same stance
	// commons-subcat-overlap takes.
	function galleryTitles() {
		var boxes = document.querySelectorAll(
				'#mw-category-media li.gallerybox, .mw-category-generated li.gallerybox, ul.gallery li.gallerybox' ),
			out = [], i, a, t;
		for ( i = 0; i < boxes.length; i++ ) {
			a = boxes[ i ].querySelector( 'a.mw-file-description, a[href*="/wiki/File:"]' );
			if ( !a ) {
				continue;
			}
			try {
				t = decodeURIComponent( ( a.getAttribute( 'href' ) || '' )
					.replace( /^.*\/wiki\//, '' ) ).replace( /_/g, ' ' );
			} catch ( e ) {
				continue;
			}
			if ( /^File:/.test( t ) && out.indexOf( t ) === -1 ) {
				out.push( t );
			}
		}
		return out;
	}

	function readBatch( titles ) {
		return Promise.all( [
			api.get( {
				action: 'query', titles: titles.join( '|' ),
				prop: 'revisions|imageinfo', rvprop: 'content', rvslots: 'main',
				iiprop: 'metadata', formatversion: 2
			} ),
			api.get( {
				action: 'wbgetentities', sites: 'commonswiki', titles: titles.join( '|' ),
				props: 'claims|info', formatversion: 2
			} )
		] ).then( function ( r ) {
			var pages = ( r[ 0 ] && r[ 0 ].query && r[ 0 ].query.pages ) || [],
				ents = ( r[ 1 ] && r[ 1 ].entities ) || {},
				rows = [];
			pages.forEach( function ( p ) {
				if ( !p.pageid ) {
					return;
				}
				var rev = p.revisions && p.revisions[ 0 ],
					wikitext = ( rev && rev.slots && rev.slots.main && rev.slots.main.content ) || '',
					ii = p.imageinfo && p.imageinfo[ 0 ],
					entity = ents[ mediaId( p.pageid ) ] || {},
					local = parseLocation( wikitext, PAIRS[ 0 ].templates ),
					sdc = sdcCoord( entity, PAIRS[ 0 ].prop ),
					exif = exifCoord( ii && ii.metadata, sdc ),
					v = verdict( local, sdc );
				if ( v.state !== 'differ' ) {
					return;
				}
				rows.push( {
					title: p.title,
					pageid: p.pageid,
					wikitext: wikitext,
					local: local,
					sdc: sdc,
					exif: exif,
					distance: v.distance,
					backs: classify( local, sdc, exif ),
					lastrevid: entity.lastrevid
				} );
			} );
			return rows;
		} );
	}

	// Reading a whole category is hundreds of requests, so it is done the way
	// the API asks for it rather than as fast as the browser can go.
	//
	//   Serial, never in parallel. Each batch waits for the one before it.
	//   maxlag=5 on every read, which is the switch that lets the servers say
	//   "not now" when replication is behind, instead of us finding out by
	//   being throttled.
	//   A pause between batches. At fifty files and two requests per batch,
	//   400ms puts the whole 19,446 file category at about seven minutes,
	//   which is polite and still usable.
	//   And when the answer is maxlag or 429, it waits longer and tries again
	//   rather than hammering, doubling up to a ceiling.
	var READ_PAUSE = 400,
		MAX_BACKOFF = 30000,
		CURSOR = 'sdcco-cursor:';

	function sleep( ms ) {
		return new Promise( function ( resolve ) {
			setTimeout( resolve, ms );
		} );
	}

	/**
	 * One read, with the server's own back pressure honoured.
	 *
	 * @param {Object} params
	 * @param {number} [wait] current backoff
	 * @return {Promise}
	 */
	function politeGet( params, wait ) {
		var p = {}, k;
		for ( k in params ) {
			if ( Object.prototype.hasOwnProperty.call( params, k ) ) {
				p[ k ] = params[ k ];
			}
		}
		p.maxlag = 5;
		return api.get( p ).then( null, function ( code, data ) {
			var lag = code === 'maxlag' || ( data && data.error && data.error.code === 'maxlag' ),
				busy = code === 'ratelimited' || ( data && data.textStatus === 'error' &&
					data.xhr && data.xhr.status === 429 );
			if ( !lag && !busy ) {
				throw ( data && data.error && data.error.info ) || code || 'read failed';
			}
			var next = Math.min( MAX_BACKOFF, ( wait || 1000 ) * 2 );
			return sleep( next ).then( function () {
				return politeGet( params, next );
			} );
		} );
	}

	function batchPanel( random ) {
		styles();
		var box = el( 'div', 'sdcco sdcco-batch' ),
			from = random ? null : fileFrom(),
			// An explicit page of the category, arrived at through its own
			// pagination, is somebody saying where to look. It outranks the
			// cursor, which is only this tool's memory of itself.
			saved = ( from || random ) ? null : readCursor(),
			state = { rows: [], stale: [], read: 0, base: ( saved && saved.read ) || 0,
				total: 0, stopped: false, paused: false, from: from,
				random: !!random, seen: {}, dry: 0, resumed: !!saved,
				cont: ( saved && saved.cont ) || null, boxes: [], waiters: [] };

		// The controls live in a bar of their own, outside the list. A run over
		// nineteen thousand files is something you watch and steer, and having
		// to scroll past two hundred rows to reach the stop button is not
		// steering it.
		var bar = el( 'div', 'sdcco-bar' );
		bar.appendChild( el( 'strong', null, 'Coordinates, wikitext against structured data' +
			( random ? ', sampled at random' : '' ) ) );

		var progress = document.createElement( 'progress' );
		progress.className = 'sdcco-progress';
		progress.value = 0;
		progress.max = 1;
		bar.appendChild( progress );

		var status = el( 'span', 'sdcco-status sdcco-note',
			saved ? 'Carrying on where the last run stopped, ' + saved.read + ' in…' :
				( random ? 'Drawing at random…' : 'Reading…' ) );
		bar.appendChild( status );

		var pause = button( 'Pause', 'Stop reading for a moment, without losing what is found', function ( b ) {
			state.paused = !state.paused;
			b.textContent = state.paused ? 'Continue' : 'Pause';
			if ( !state.paused ) {
				var w = state.waiters;
				state.waiters = [];
				w.forEach( function ( fn ) {
					fn();
				} );
			}
		} );
		var stop = button( 'Stop', 'Stop reading and keep what has been found', function ( b ) {
			state.stopped = true;
			state.paused = false;
			b.disabled = true;
			pause.disabled = true;
			state.waiters.splice( 0 ).forEach( function ( fn ) {
				fn();
			} );
		} );
		bar.appendChild( pause );
		bar.appendChild( stop );
		if ( saved ) {
			bar.appendChild( button( 'Start over',
				'Forget where the last run stopped and read the category from the beginning',
				function () {
					state.stopped = true;
					saveCursor( null );
					state.waiters.splice( 0 ).forEach( function ( fn ) {
						fn();
					} );
					box.parentNode.removeChild( box );
					batchPanel( false );
				} ) );
		}
		box.appendChild( bar );

		// The findings themselves are folded away. On a tracking category this
		// is hundreds of rows above the files somebody came to look at, and a
		// panel that pushes the page down before it has found anything is a
		// panel in the way.
		var fold = document.createElement( 'details' );
		fold.className = 'sdcco-fold';
		var sum = document.createElement( 'summary' );
		sum.appendChild( document.createTextNode( 'Show what was found' ) );
		fold.appendChild( sum );
		var table = el( 'div' );
		fold.appendChild( table );
		box.appendChild( fold );

		state.ui = { progress: progress, status: status, pause: pause, stop: stop,
			bar: bar, fold: fold, summary: sum, table: table };

		var anchor = document.querySelector( '#mw-content-text' );
		if ( anchor ) {
			anchor.insertBefore( box, anchor.firstChild );
		}

		// How many files there are, so the bar means something rather than
		// spinning.
		politeGet( {
			action: 'query', prop: 'categoryinfo',
			titles: mw.config.get( 'wgPageName' ).replace( /_/g, ' ' ), formatversion: 2
		} ).then( function ( d ) {
			var pg = ( d && d.query && d.query.pages && d.query.pages[ 0 ] ) || {};
			state.total = ( pg.categoryinfo && pg.categoryinfo.files ) || 0;
			if ( state.total ) {
				progress.max = state.total;
			}
		}, function () {} );

		walkCategory( box, status, table, stop, state );
	}

	/**
	 * The whole category, not the two hundred the page happens to render.
	 *
	 * The page shows 200 of more than nineteen thousand, so reading the
	 * rendered gallery would cap the tool at one per cent of the backlog and
	 * hide the rest behind ninety seven page loads. It pages through the
	 * category itself instead, drawing each batch as it arrives so the first
	 * findings are usable within seconds, pausing and stopping when asked. A
	 * category is only read when the link is clicked, so nobody pays for this
	 * who did not ask.
	 *
	 * It starts where the reader is: a category opened at its second page
	 * carries filefrom in the URL, and continuing from there is what somebody
	 * working through a backlog expects.
	 */
	/**
	 * Where the last run over this category stopped.
	 *
	 * A pass over nineteen thousand files is long enough that it always gets
	 * stopped partway, and starting from the beginning every time means
	 * reading the same first few thousand for ever and never reaching the
	 * rest. Reading in a random order would spread the sampling out, but it
	 * would also revisit files it has already cleared and leave others
	 * untouched by luck, and it never promises to have covered the category.
	 * A cursor that keeps its place does.
	 *
	 * Keeping it is safe because the continuation token is an absolute anchor
	 * rather than an offset into a result set. It reads
	 * file|<hex of the uppercased sortkey>|<pageid> and means "the member
	 * after this one", so replaying it a day later returns the same page, and
	 * the files this tool corrects leaving the category in between does not
	 * disturb it. Checked against the API: the same token twice gives the same
	 * batch, and a token built by hand from the sortkey MADRID lands on
	 * Madrid (2 de 2).jpg.
	 *
	 * @return {Object|null} { cont, read, when }
	 */
	function categoryName() {
		return mw.config.get( 'wgPageName' ).replace( /_/g, ' ' );
	}

	function readCursor() {
		try {
			return JSON.parse( window.localStorage.getItem( CURSOR + mw.config.get( 'wgPageName' ) ) );
		} catch ( e ) {
			return null;
		}
	}

	function saveCursor( c ) {
		if ( c ) {
			if ( !goodToken( c.cont ) ) {
				return;
			}
			// Two tabs on one category would otherwise clobber each other,
			// and the loser is whichever got further. The hex is the
			// uppercased sortkey byte for byte, so comparing it as a string
			// is the same comparison the server makes.
			var had = readCursor();
			if ( had && tokenHex( had.cont ) > tokenHex( c.cont ) ) {
				return;
			}
		}
		try {
			if ( c ) {
				window.localStorage.setItem( CURSOR + mw.config.get( 'wgPageName' ),
					JSON.stringify( c ) );
			} else {
				window.localStorage.removeItem( CURSOR + mw.config.get( 'wgPageName' ) );
			}
		} catch ( e ) {}
	}

	/** The category page's own pagination, when somebody arrived through it. */
	function fileFrom() {
		var m = /[?&]filefrom=([^&]*)/.exec( location.search );
		if ( !m ) {
			return null;
		}
		try {
			return decodeURIComponent( m[ 1 ].replace( /\+/g, ' ' ) );
		} catch ( e ) {
			return null;
		}
	}

	/**
	 * The two ways of asking a category for fifty files.
	 *
	 * In order, which is what a cursor needs, and at random, which is what
	 * somebody who only wants to find work now needs. The search index answers
	 * incategory with sort=random and hands back the same fifty pages with
	 * their wikitext and their EXIF, so the rest of the walk cannot tell the
	 * difference. It cannot be paginated, sroffset on a random sort is
	 * refused, so it is drawn again instead, and repeats are dropped.
	 */
	function walkParams( state ) {
		var params = {
			action: 'query',
			prop: 'revisions|imageinfo',
			rvprop: 'content',
			rvslots: 'main',
			iiprop: 'metadata',
			formatversion: 2
		};
		if ( state.random ) {
			params.generator = 'search';
			params.gsrsearch = 'incategory:"' +
				categoryName().replace( /^Category:/, '' ) + '"';
			params.gsrnamespace = 6;
			params.gsrsort = 'random';
			params.gsrlimit = 50;
			return params;
		}
		params.generator = 'categorymembers';
		params.gcmtitle = categoryName();
		params.gcmtype = 'file';
		params.gcmlimit = 50;
		if ( state.cont ) {
			params.gcmcontinue = state.cont;
		} else if ( state.from ) {
			params.gcmstartsortkeyprefix = state.from;
		}
		return params;
	}

	var DRY_DRAWS = 3;

	/** Move to the next page and remember it. */
	function step( state, d ) {
		if ( state.random ) {
			return;
		}
		state.cont = d[ 'continue' ].gcmcontinue;
		saveCursor( { cont: state.cont, read: state.base + state.read,
			when: new Date().toISOString() } );
	}

	function moreToRead( state, d ) {
		if ( !state.random ) {
			return !!( d && d[ 'continue' ] && d[ 'continue' ].gcmcontinue );
		}
		if ( state.dry >= DRY_DRAWS ) {
			return false;
		}
		return !state.total || state.read < state.total;
	}

	function walkCategory( box, status, table, stop, state ) {
		var params = walkParams( state );

		return whenResumed( state ).then( function () {
			if ( state.stopped ) {
				return finish( box, status, table, stop, state, null );
			}
			return politeGet( params ).then( function ( d ) {
				var drawn = ( d && d.query && d.query.pages ) || [],
					pages = [],
					ids = [];
				drawn.forEach( function ( p ) {
					if ( !p.pageid || state.seen[ p.pageid ] ) {
						return;
					}
					state.seen[ p.pageid ] = true;
					pages.push( p );
					ids.push( mediaId( p.pageid ) );
				} );
				// A draw that turns up nothing new means the sampling has
				// covered what it is going to cover.
				if ( state.random && drawn.length && !pages.length ) {
					state.dry++;
				} else {
					state.dry = 0;
				}
				state.read += pages.length;
				tick( state );
				// A batch with nothing new in it is not the end. Files can be
				// deleted between the category read and the page read, and a
				// random draw repeats itself by nature. Stopping here would
				// leave that hole unread for ever.
				if ( !ids.length ) {
					if ( state.stopped || !moreToRead( state, d ) ) {
						return finish( box, status, table, stop, state, d );
					}
					step( state, d );
					return sleep( READ_PAUSE ).then( function () {
						return walkCategory( box, status, table, stop, state );
					} );
				}
				return politeGet( {
					action: 'wbgetentities', ids: ids.join( '|' ), props: 'claims|info',
					formatversion: 2
				} ).then( function ( e ) {
					var ents = ( e && e.entities ) || {};
					pages.forEach( function ( p ) {
						var row = rowFor( p, ents[ mediaId( p.pageid ) ] || {} );
						if ( !row ) {
							return;
						}
						if ( row.stale ) {
							// Nothing to correct, only an index to refresh.
							state.stale.push( row.title );
							return;
						}
						state.rows.push( row );
						state.ui.table.appendChild( drawRow( row, state ) );
					} );
					tick( state );
					if ( state.stopped || !moreToRead( state, d ) ) {
						return finish( box, status, table, stop, state, d );
					}
					step( state, d );
					return sleep( READ_PAUSE ).then( function () {
						return walkCategory( box, status, table, stop, state );
					} );
				} );
			} );
		} ).catch( function ( err ) {
			var why = ( err && err.message ) ? err.message : String( err ),
				wedged = state.resumed && !state.read;
			if ( wedged ) {
				// It failed on the very first request of a resumed run, so
				// the saved place is the likeliest thing wrong with it.
				// Leaving it there would fail the same way for ever.
				saveCursor( null );
			}
			state.ui.status.textContent = 'Stopped after ' +
				( state.base + state.read ) + ' files: ' + why +
				( wedged ? '. The saved place was dropped, the next run reads from the beginning.' : '' );
			finish( box, status, table, stop, state, null );
		} );
	}

	/** Held here while paused, released when continued or stopped. */
	function whenResumed( state ) {
		if ( !state.paused ) {
			return Promise.resolve();
		}
		return new Promise( function ( resolve ) {
			state.waiters.push( resolve );
		} );
	}

	function tick( state ) {
		var ui = state.ui;
		if ( !ui ) {
			return;
		}
		if ( state.total ) {
			ui.progress.value = Math.min( state.base + state.read, state.total );
			ui.progress.removeAttribute( 'data-indeterminate' );
		}
		ui.status.textContent = ( state.base + state.read ) +
			( state.total ? ' of ' + state.total : '' ) +
			' read, ' + state.rows.length + ' disagree, ' + countDecided( state ) + ' settled' +
			( state.paused ? ' (paused)' : '' );
		ui.summary.textContent = state.rows.length ?
			'Show the ' + state.rows.length + ' that disagree' : 'Nothing found yet';
	}

	function countDecided( state ) {
		var n = 0, i;
		for ( i = 0; i < state.rows.length; i++ ) {
			if ( state.rows[ i ].backs === 'wikitext' ) {
				n++;
			}
		}
		return n;
	}

	/**
	 * Category membership is computed, not stored.
	 *
	 * Module:Coordinates puts a file in the mismatching category through the
	 * location template, and the page's own notice says not to add files by
	 * hand. So nothing here removes a file from it: a file leaves when the page
	 * is parsed again and the template no longer asks for it.
	 *
	 * That parse does not happen on its own after a structured data edit,
	 * because the statement lives in a different slot from the wikitext. All
	 * five files corrected earlier were still listed afterwards. A purge with
	 * forcelinkupdate re-parses and they leave, which was checked on two of
	 * them.
	 *
	 * The same is true of files that were never wrong: 83 of the first 250 read
	 * had two sides that already agree and were sitting in the category on a
	 * stale index. They leave the same way, and it costs a null edit, which is
	 * to say nothing at all.
	 *
	 * @param {Array<string>} titles
	 * @return {Promise}
	 */
	function refresh( titles ) {
		if ( !titles.length ) {
			return Promise.resolve();
		}
		return post( {
			action: 'purge',
			forcelinkupdate: 1,
			titles: titles.slice( 0, 20 ).join( '|' )
		} ).then( function () {
			return titles.length > 20 ?
				sleep( 2500 ).then( function () {
					return refresh( titles.slice( 20 ) );
				} ) :
				null;
		} );
	}

	function finish( box, status, table, stop, state, d ) {
		var ui = state.ui;
		ui.pause.parentNode.removeChild( ui.pause );
		ui.stop.parentNode.removeChild( ui.stop );
		var more = d && d[ 'continue' ] && d[ 'continue' ].gcmcontinue;
		if ( !state.random && d && d.query ) {
			// state.cont is only assigned once a batch has been accepted, and
			// Stop returns before that, so it still holds the token that
			// began the batch just read. The response has the true next page.
			if ( more ) {
				saveCursor( { cont: more, read: state.base + state.read,
					when: new Date().toISOString() } );
			} else {
				// The end of the category. The next run starts over.
				saveCursor( null );
			}
		}
		if ( state.total ) {
			ui.progress.value = state.stopped ?
				( state.base + state.read ) : ( state.total || state.read );
		}
		ui.status.textContent = state.read + ' read here, ' + state.rows.length +
			' disagree, ' + countDecided( state ) + ' the camera settles' +
			( state.stale.length ? ', ' + state.stale.length + ' already agree' : '' ) +
			( state.random ?
				( state.stopped ? '. Stopped. Every run draws a different sample.' :
					'. The draws stopped turning up anything new.' ) :
				( state.stopped && more ?
					'. Stopped ' + ( state.base + state.read ) + ' into the category. ' +
						'The next run carries on from here.' :
					( d && !more ? '. That is the whole category, the next run starts over.' :
						'.' ) ) );
		ui.summary.textContent = state.rows.length ?
			'Show the ' + state.rows.length + ' that disagree' : 'Nothing to show';
		addApply( box, state );
		addRefresh( box, state );
	}

	/**
	 * The files that are listed here and should not be.
	 *
	 * Their two sides already agree, so there is nothing to correct; the
	 * category is holding them on an index that was never refreshed. A purge
	 * re-parses the page and they leave. It writes nothing.
	 */
	function addRefresh( box, state ) {
		if ( !state.stale.length ) {
			return;
		}
		var ui = state.ui,
			go = button( 'Refresh ' + state.stale.length + ' that already agree',
				'They are listed here on a stale index. This re-parses their pages so ' +
				'they leave the category. Nothing is written.',
				function ( b ) {
					b.disabled = true;
					ui.status.textContent = 'Refreshing ' + state.stale.length + '…';
					refresh( state.stale.slice() ).then( function () {
						ui.status.textContent = state.stale.length +
							' refreshed. They leave the category as their pages are re-parsed.';
					}, function ( why ) {
						b.disabled = false;
						ui.status.textContent = 'Refresh failed: ' + reason( why );
					} );
				} );
		ui.bar.appendChild( go );
	}

	/**
	 * The apply control, in the bar with the others rather than under the list.
	 *
	 * Applying is the part with consequences, so it keeps its own progress and
	 * its own pause and stop: a run of a hundred edits should be interruptible
	 * halfway through by the person who started it, and what is already written
	 * stays written.
	 */
	function addApply( box, state ) {
		var ui = state.ui,
			todo = state.boxes;
		if ( !todo.length ) {
			return;
		}
		var go = button( 'Apply the ticked ones', 'Each one is a separate edit under your own ' +
			'account, written slowly, in the direction the camera points', function ( b ) {
			b.disabled = true;
			applySelected( state, b );
		} );
		ui.bar.appendChild( go );
		ui.apply = go;
	}

	function applySelected( state, go ) {
		var ui = state.ui,
			todo = state.boxes.filter( function ( b ) {
				return b.cb.checked;
			} ),
			done = 0,
			failed = 0;

		state.stopped = false;
		state.paused = false;
		ui.progress.value = 0;
		ui.progress.max = todo.length || 1;

		var pause = button( 'Pause', 'Stop between edits, without undoing any', function ( b ) {
			state.paused = !state.paused;
			b.textContent = state.paused ? 'Continue' : 'Pause';
			if ( !state.paused ) {
				state.waiters.splice( 0 ).forEach( function ( fn ) {
					fn();
				} );
			}
		} );
		var stop = button( 'Stop', 'Stop after the edit in flight. What is written stays written',
			function ( b ) {
				state.stopped = true;
				state.paused = false;
				b.disabled = true;
				pause.disabled = true;
				state.waiters.splice( 0 ).forEach( function ( fn ) {
					fn();
				} );
			} );
		ui.bar.appendChild( pause );
		ui.bar.appendChild( stop );

		function report() {
			ui.progress.value = done + failed;
			ui.status.textContent = ( done + failed ) + ' of ' + todo.length +
				' written' + ( failed ? ', ' + failed + ' failed' : '' ) +
				( state.paused ? ' (paused)' : '' );
		}

		function step( i ) {
			if ( i >= todo.length || state.stopped ) {
				pause.parentNode.removeChild( pause );
				stop.parentNode.removeChild( stop );
				go.disabled = false;
				go.textContent = 'Apply the ticked ones';
				ui.status.textContent = 'Done. ' + done + ' written, ' + failed + ' failed' +
					( state.stopped && i < todo.length ? ', stopped with ' +
						( todo.length - i ) + ' left' : '' ) + '.';
				return;
			}
			whenResumed( state ).then( function () {
				if ( state.stopped ) {
					return step( todo.length );
				}
				var b = todo[ i ],
					note = b.row.line.querySelector( '.sdcco-status' );
				note.textContent = 'writing…';
				return applyOne( b.row ).then( function () {
					done++;
					note.textContent = 'done';
					b.cb.disabled = true;
					b.cb.checked = false;
					// The statement lives in a different slot from the wikitext,
					// so the category does not notice on its own. All five files
					// corrected by hand earlier were still listed afterwards.
					refresh( [ b.row.title ] ).then( function () {
						note.textContent = 'done, left the category';
					}, function () {} );
				}, function ( e ) {
					failed++;
					note.textContent = 'failed: ' + reason( e );
				} ).then( function () {
					report();
					// Slowly on purpose. The account has no bot flag and this is
					// a person deciding file by file, so it should look like it.
					return sleep( 1200 ).then( function () {
						step( i + 1 );
					} );
				} );
			} );
		}
		report();
		step( 0 );
	}

	/** One row, drawn as its batch arrives rather than at the end. */
	function drawRow( r, state ) {
		var line = el( 'div', 'sdcco-row' ),
			cb;
		// The test is for the one value that can be written, not against the
		// one that cannot. Asking "is it undecided" ticked every row that was
		// neither, and a run of them came back saying the batch does not
		// rewrite wikitext, which is true and was nobody's intention.
		if ( r.backs !== 'wikitext' ) {
			line.appendChild( el( 'span', 'sdcco-k', 'no evidence' ) );
		} else {
			cb = document.createElement( 'input' );
			cb.type = 'checkbox';
			cb.checked = true;
			state.boxes = state.boxes || [];
			state.boxes.push( { cb: cb, row: r } );
			line.appendChild( cb );
		}
		var a = el( 'a', null, r.title.replace( /^File:/, '' ) );
		a.href = mw.util.getUrl( r.title );
		a.target = '_blank';
		a.rel = 'noopener';
		line.appendChild( a );
		line.appendChild( el( 'span', 'sdcco-note', formatDistance( r.distance ) + ' apart' ) );
		if ( r.backs !== 'wikitext' ) {
			line.appendChild( el( 'span', 'sdcco-note',
				r.exif ? 'the camera is as far from one as the other' : 'no usable camera GPS' ) );
		} else {
			line.appendChild( el( 'span', 'sdcco-near', 'EXIF backs the ' +
				( r.backs === 'wikitext' ? 'wikitext' : 'structured data' ) ) );
		}
		line.appendChild( el( 'span', 'sdcco-status sdcco-note' ) );
		r.line = line;
		return line;
	}

	/**
	 * A write, as a plain promise that settles on what the API actually said.
	 *
	 * mw.Api hands back a jQuery promise that resolves with several arguments
	 * and rejects with (code, result), and chaining a native promise onto that
	 * is where this went wrong: every edit in a run of twenty five landed
	 * correctly and every one of them was reported as failed. Wrapping it once,
	 * here, means the rest of the file deals with one kind of promise and the
	 * answer comes from the response body rather than from how a thenable was
	 * adopted.
	 *
	 * @param {Object} params
	 * @return {Promise}
	 */
	function post( params ) {
		return new Promise( function ( resolve, reject ) {
			api.postWithToken( 'csrf', params ).then( function ( data ) {
				if ( data && data.error ) {
					reject( errorText( data.error.code, data ) );
					return;
				}
				resolve( data );
			}, function ( code, data ) {
				reject( errorText( code, data ) );
			} );
		} );
	}

	/**
	 * Whether the statement is still the one that was read.
	 *
	 * A MediaInfo entity shares its revision history with the file page, so
	 * baserevid goes stale for any edit at all, a category added by a bot
	 * included. In a run of 670 that took twenty minutes, 15 came back with
	 * "Edit conflict. Could not patch the current revision." Dropping
	 * baserevid would make them all pass, and would also let the tool
	 * overwrite a coordinate somebody corrected while it was running. So the
	 * conflict is answered by reading the entity again and asking whether the
	 * value that was wrong is still there.
	 *
	 * @param {Object} r the row
	 * @return {Promise<Object>} the fresh entity, rejects if it moved
	 */
	function stillWrong( r ) {
		return Promise.resolve( politeGet( {
			action: 'wbgetentities', ids: mediaId( r.pageid ),
			props: 'claims|info', formatversion: 2
		} ) ).then( function ( d ) {
			var ent = ( d && d.entities && d.entities[ mediaId( r.pageid ) ] ) || {},
				now = sdcCoord( ent, PAIRS[ 0 ].prop );
			if ( !now || now.guid !== r.sdc.guid ||
				now.lat !== r.sdc.lat || now.lon !== r.sdc.lon ) {
				throw { code: 'moved',
					info: 'somebody changed this while the run was going, left alone' };
			}
			return ent;
		} );
	}

	function applyOne( r ) {
		if ( r.backs === 'wikitext' ) {
			return writeClaim( r, r.lastrevid ).then( null, function ( e ) {
				if ( e && e.code !== 'editconflict' && e.code !== 'failed-save' ) {
					throw e;
				}
				return stillWrong( r ).then( function ( ent ) {
					return writeClaim( r, ent.lastrevid );
				} );
			} );
		}
		// The batch only ever writes structured data. Rewriting somebody's
		// wikitext in bulk on the strength of an EXIF that the structured data
		// was itself copied from would undo human corrections at scale, which
		// is the one thing this must not do. That direction stays on the file
		// page, where a person is looking at one file and can judge it.
		return Promise.reject( { code: 'wikitext',
			info: 'the batch does not rewrite wikitext' } );
	}

	function writeClaim( r, baserevid ) {
		return post( {
			action: 'wbsetclaim',
			claim: JSON.stringify( {
				id: r.sdc.guid,
				type: 'statement',
				rank: r.sdc.rank,
				qualifiers: r.sdc.qualifiers || undefined,
				mainsnak: {
					snaktype: 'value',
					property: PAIRS[ 0 ].prop,
					datavalue: {
						type: 'globecoordinate',
						value: {
							latitude: r.local.lat,
							longitude: r.local.lon,
							precision: r.sdc.precision || 0.000001,
							globe: r.sdc.globe || 'http://www.wikidata.org/entity/Q2'
						}
					}
				}
			} ),
			baserevid: baserevid,
			tags: 'ToolSDC',
			summary: 'Coordinates from the file page, which the camera EXIF agrees with'
		} );
	}

	/**
	 * Why the category run is switched off.
	 *
	 * It decided which side to keep by asking whether the camera agreed with
	 * the wikitext, on the reasoning that bots copy the EXIF into structured
	 * data but not into the wikitext. They copy it into both. Rkieferbot's
	 * edit summary is "Bot: Inserted location tag from EXIF". So the test
	 * compared one number with itself and passed, and where somebody had
	 * already corrected the statement by hand it wrote over them.
	 */
	var BATCH_OFF = 'The category run is switched off. Its test for which side ' +
		'to keep was wrong and it overwrote corrections that people had made by ' +
		'hand. The file page panel still works, because there a person is looking ' +
		'at one file and deciding.';

	function offNotice() {
		styles();
		var box = el( 'div', 'sdcco sdcco-batch' );
		box.appendChild( el( 'strong', null, 'Coordinates, wikitext against structured data' ) );
		box.appendChild( el( 'div', 'sdcco-note', BATCH_OFF ) );
		var anchor = document.querySelector( '#mw-content-text' );
		if ( anchor ) {
			anchor.insertBefore( box, anchor.firstChild );
		}
	}

	function setupCategory() {
		function entry( label, id, tip, random ) {
			var link = mw.util.addPortletLink( 'p-cactions', '#', label, id, tip );
			if ( !link ) {
				return;
			}
			link.addEventListener( 'click', function ( e ) {
				e.preventDefault();
				if ( document.querySelector( '.sdcco' ) ) {
					return;
				}
				if ( random === null ) {
					offNotice();
					return;
				}
				batchPanel( random );
			} );
		}
		if ( BATCH_OFF ) {
			entry( 'Reconcile coordinates (off)', 'ca-sdcco', BATCH_OFF, null );
			return;
		}
		entry( 'Reconcile coordinates', 'ca-sdcco',
			'Read the category in order, carrying on from where the last run stopped', false );
		entry( 'Reconcile a random sample', 'ca-sdcco-rand',
			'Draw fifty files at a time from anywhere in the category', true );
	}

	function start() {
		var ns = mw.config.get( 'wgNamespaceNumber' );
		if ( mw.config.get( 'wgAction' ) !== 'view' || !mw.config.get( 'wgUserName' ) ) {
			return;
		}
		if ( ns !== 6 && ns !== 14 ) {
			return;
		}
		mw.loader.using( UI_MODULES ).then( function () {
			api = new mw.Api();
			if ( ns === 6 ) {
				run();
			} else {
				// A category is read only when asked. Reading two hundred files
				// on every category view would be somebody else paying for a
				// question nobody asked.
				setupCategory();
			}
		} );
	}

	start();
}() );
// </nowiki>
