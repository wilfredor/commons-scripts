// [[Category:User scripts by Wilfredor|commons-batch-uploader-exif]] <nowiki>
/**
 * Byte surgery on JPEG metadata segments, for commons-batch-uploader.
 *
 * Not wired into the tool yet. This is the risky half of "edit the EXIF before
 * uploading", written and tested on its own first.
 *
 * The point of doing it segment by segment is that the image data is never
 * touched. A JPEG is a chain of markers, and the metadata lives in its own
 * links of that chain: EXIF in APP1 tagged "Exif\0\0", XMP in another APP1
 * tagged with the Adobe namespace, IPTC and Photoshop resources in APP13.
 * Dropping those links leaves every scan byte exactly as the camera wrote it,
 * so nothing is re-encoded and no quality is lost. Re-encoding through a canvas
 * would strip the metadata too, and would also throw away the original
 * compression, which for a 60 MP photograph is unacceptable.
 */
( function () {
	'use strict';

	var SOI = 0xD8,          // start of image
		SOS = 0xDA,          // start of scan: after this comes entropy-coded data
		APP1 = 0xE1,
		APP13 = 0xED;

	function ascii( bytes, offset, length ) {
		var out = '', i;
		for ( i = 0; i < length; i++ ) {
			out += String.fromCharCode( bytes[ offset + i ] );
		}
		return out;
	}

	/**
	 * Classify a JPEG marker segment.
	 *
	 * @param {Uint8Array} bytes
	 * @param {number} start Offset of the 0xFF byte
	 * @param {number} length Payload length, including the two length bytes
	 * @return {string|null} 'exif' | 'xmp' | 'iptc' | null when it is not metadata
	 */
	function classify( bytes, start, length ) {
		var marker = bytes[ start + 1 ],
			head = ascii( bytes, start + 4, Math.min( 29, length ) );
		if ( marker === APP1 && head.indexOf( 'Exif\u0000' ) === 0 ) {
			return 'exif';
		}
		if ( marker === APP1 && head.indexOf( 'http://ns.adobe.com/xap/1.0/' ) === 0 ) {
			return 'xmp';
		}
		if ( marker === APP13 && head.indexOf( 'Photoshop 3.0\u0000' ) === 0 ) {
			return 'iptc';
		}
		return null;
	}

	/**
	 * List the metadata segments of a JPEG.
	 *
	 * @param {Uint8Array} bytes
	 * @return {Array|null} segments, or null when this is not a JPEG
	 */
	function findMetadataSegments( bytes ) {
		if ( !bytes || bytes.length < 4 || bytes[ 0 ] !== 0xFF || bytes[ 1 ] !== SOI ) {
			return null;
		}
		var found = [],
			i = 2;
		while ( i + 3 < bytes.length ) {
			if ( bytes[ i ] !== 0xFF ) {
				return found;                 // desynchronised, stop rather than guess
			}
			var marker = bytes[ i + 1 ];
			if ( marker === SOS ) {
				return found;                 // image data from here on
			}
			// Standalone markers carry no payload.
			if ( marker === 0x01 || ( marker >= 0xD0 && marker <= 0xD9 ) ) {
				i += 2;
				continue;
			}
			var length = ( bytes[ i + 2 ] << 8 ) | bytes[ i + 3 ];
			if ( length < 2 ) {
				return found;
			}
			var kind = classify( bytes, i, length ),
				end = i + 2 + length;
			if ( kind ) {
				// The caller may only have read the head of the file. A segment
				// that runs past what we hold cannot be removed or rewritten:
				// doing so would splice the file at the wrong place and corrupt
				// it. Mark it so the caller can widen the window and retry.
				found.push( { kind: kind, start: i, end: end,
					truncated: end > bytes.length } );
			}
			i += 2 + length;
		}
		return found;
	}

	/**
	 * Return a copy of the JPEG without the chosen metadata segments.
	 *
	 * @param {Uint8Array} bytes
	 * @param {string[]} kinds Any of 'exif', 'xmp', 'iptc'
	 * @return {Object} { bytes, removed } — the input is returned untouched when
	 *  there is nothing to remove or the file is not a JPEG
	 */
	function stripMetadata( bytes, kinds ) {
		var segments = findMetadataSegments( bytes );
		if ( !segments ) {
			return { bytes: bytes, removed: [] };
		}
		var doomed = segments.filter( function ( s ) {
			return kinds.indexOf( s.kind ) !== -1;
		} );
		if ( doomed.some( function ( s ) {
			return s.truncated;
		} ) ) {
			// Better to change nothing than to cut the file in the wrong place.
			return { bytes: bytes, removed: [], truncated: true };
		}
		if ( !doomed.length ) {
			return { bytes: bytes, removed: [] };
		}
		var keep = bytes.length - doomed.reduce( function ( sum, s ) {
				return sum + ( s.end - s.start );
			}, 0 ),
			out = new Uint8Array( keep ),
			at = 0,
			cursor = 0;
		doomed.forEach( function ( s ) {
			out.set( bytes.subarray( cursor, s.start ), at );
			at += s.start - cursor;
			cursor = s.end;
		} );
		out.set( bytes.subarray( cursor ), at );
		return { bytes: out, removed: doomed.map( function ( s ) {
			return s.kind;
		} ) };
	}


	/* ------------------------------------------------------------- writing */

	/*
	 * Writing EXIF means rebuilding the TIFF block inside the APP1 segment:
	 * every value larger than four bytes lives in a data area referenced by an
	 * offset, so changing one field moves the others and all the offsets have
	 * to be recomputed. The original byte order is kept and untouched values
	 * are re-emitted verbatim, which avoids converting anything by hand.
	 *
	 * Two things are deliberately NOT carried over, and the interface says so:
	 *   MakerNote (0x927C)  its content encodes absolute offsets into the old
	 *                       block, so moving it produces a corrupt structure.
	 *                       Dropping it also removes the camera serial number.
	 *   IFD1                the embedded preview thumbnail, whose data is
	 *                       addressed the same way. Commons builds its own
	 *                       thumbnails, so nothing of value is lost.
	 */

	var TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 },
		TAG = {
			DateTime: 0x0132,
			Software: 0x0131,
			Artist: 0x013B,
			Copyright: 0x8298,
			ExifIFD: 0x8769,
			GpsIFD: 0x8825,
			DateTimeOriginal: 0x9003,
			DateTimeDigitized: 0x9004,
			MakerNote: 0x927C,
			CameraOwnerName: 0xA430,
			BodySerialNumber: 0xA431,
			LensSerialNumber: 0xA435
		};

	function num( bytes, offset, size, little ) {
		var value = 0, i;
		for ( i = 0; i < size; i++ ) {
			value += bytes[ offset + ( little ? i : size - 1 - i ) ] * Math.pow( 256, i );
		}
		return value;
	}

	function putNum( bytes, offset, size, value, little ) {
		var i;
		for ( i = 0; i < size; i++ ) {
			bytes[ offset + ( little ? i : size - 1 - i ) ] = ( value / Math.pow( 256, i ) ) & 0xFF;
		}
	}

	/**
	 * Read the EXIF block of a JPEG into plain objects.
	 *
	 * @param {Uint8Array} bytes
	 * @return {Object|null} { little, ifd0, exif, gps } with entry arrays, or null
	 */
	function parseExif( bytes ) {
		var segments = findMetadataSegments( bytes ),
			seg = ( segments || [] ).filter( function ( s ) {
				return s.kind === 'exif';
			} )[ 0 ];
		if ( !seg ) {
			return null;
		}
		if ( seg.truncated ) {
			return null;                            // only part of it was read
		}
		var tiff = seg.start + 10,                  // after FFE1, length, "Exif\0\0"
			little = bytes[ tiff ] === 0x49;
		if ( num( bytes, tiff + 2, 2, little ) !== 42 ) {
			return null;
		}

		function readIfd( at ) {
			var count = num( bytes, at, 2, little ),
				entries = [],
				i;
			for ( i = 0; i < count; i++ ) {
				var p = at + 2 + i * 12,
					tag = num( bytes, p, 2, little ),
					type = num( bytes, p + 2, 2, little ),
					n = num( bytes, p + 4, 4, little ),
					size = ( TYPE_SIZE[ type ] || 1 ) * n,
					from = size > 4 ? tiff + num( bytes, p + 8, 4, little ) : p + 8;
				if ( from + size > bytes.length ) {
					continue;                        // truncated, skip rather than guess
				}
				entries.push( {
					tag: tag, type: type, count: n,
					value: bytes.slice( from, from + size )
				} );
			}
			return entries;
		}

		function pointer( entries, tag ) {
			var hit = entries.filter( function ( e ) {
				return e.tag === tag;
			} )[ 0 ];
			return hit ? num( hit.value, 0, 4, little ) : null;
		}

		var ifd0 = readIfd( tiff + num( bytes, tiff + 4, 4, little ) ),
			exifAt = pointer( ifd0, TAG.ExifIFD ),
			gpsAt = pointer( ifd0, TAG.GpsIFD );
		return {
			little: little,
			segment: seg,
			ifd0: ifd0.filter( function ( e ) {
				return e.tag !== TAG.ExifIFD && e.tag !== TAG.GpsIFD;
			} ),
			exif: exifAt ? readIfd( tiff + exifAt ) : [],
			gps: gpsAt ? readIfd( tiff + gpsAt ) : []
		};
	}

	function asciiBytes( text ) {
		var out = new Uint8Array( text.length + 1 ), i;
		for ( i = 0; i < text.length; i++ ) {
			out[ i ] = text.charCodeAt( i ) & 0xFF;
		}
		return out;
	}

	function rationals( values, little ) {
		var out = new Uint8Array( values.length * 8 );
		values.forEach( function ( pair, i ) {
			putNum( out, i * 8, 4, pair[ 0 ], little );
			putNum( out, i * 8 + 4, 4, pair[ 1 ], little );
		} );
		return out;
	}

	function setEntry( entries, tag, type, count, value ) {
		var existing = entries.filter( function ( e ) {
			return e.tag === tag;
		} )[ 0 ];
		if ( existing ) {
			existing.type = type;
			existing.count = count;
			existing.value = value;
		} else {
			entries.push( { tag: tag, type: type, count: count, value: value } );
		}
	}

	function dropEntry( entries, tag ) {
		var at = entries.map( function ( e ) {
			return e.tag;
		} ).indexOf( tag );
		if ( at !== -1 ) {
			entries.splice( at, 1 );
		}
	}

	/** Decimal degrees to the three rationals EXIF stores. */
	function degreesToRationals( value ) {
		var abs = Math.abs( value ),
			deg = Math.floor( abs ),
			minFloat = ( abs - deg ) * 60,
			min = Math.floor( minFloat ),
			sec = Math.round( ( minFloat - min ) * 60 * 10000 );
		return [ [ deg, 1 ], [ min, 1 ], [ sec, 10000 ] ];
	}

	/**
	 * Apply changes to a parsed structure.
	 *
	 * @param {Object} exif From parseExif
	 * @param {Object} changes { date, latitude, longitude, remove: [] }
	 */
	function applyChanges( exif, changes ) {
		var little = exif.little;
		if ( changes.date ) {
			// EXIF timestamps are exactly 20 bytes, "YYYY:MM:DD HH:MM:SS" and a NUL.
			var stamp = asciiBytes( changes.date );
			setEntry( exif.exif, TAG.DateTimeOriginal, 2, stamp.length, stamp );
			setEntry( exif.exif, TAG.DateTimeDigitized, 2, stamp.length, stamp );
			setEntry( exif.ifd0, TAG.DateTime, 2, stamp.length, stamp );
		}
		if ( typeof changes.latitude === 'number' && typeof changes.longitude === 'number' ) {
			setEntry( exif.gps, 0x0000, 1, 4, new Uint8Array( [ 2, 3, 0, 0 ] ) );
			setEntry( exif.gps, 0x0001, 2, 2, asciiBytes( changes.latitude >= 0 ? 'N' : 'S' ) );
			setEntry( exif.gps, 0x0002, 5, 3,
				rationals( degreesToRationals( changes.latitude ), little ) );
			setEntry( exif.gps, 0x0003, 2, 2, asciiBytes( changes.longitude >= 0 ? 'E' : 'W' ) );
			setEntry( exif.gps, 0x0004, 5, 3,
				rationals( degreesToRationals( changes.longitude ), little ) );
		}
		( changes.remove || [] ).forEach( function ( name ) {
			if ( name === 'gps' ) {
				exif.gps = [];
				return;
			}
			var tag = TAG[ name ];
			if ( tag ) {
				dropEntry( exif.ifd0, tag );
				dropEntry( exif.exif, tag );
			}
		} );
		// Never re-emitted, see the note above.
		dropEntry( exif.exif, TAG.MakerNote );
		// InteroperabilityIFD is a pointer into the block we are replacing.
		// Carrying the number over leaves it aimed at an offset that no longer
		// means anything in the new, smaller block, which some readers follow
		// and then report garbage.
		dropEntry( exif.exif, 0xA005 );
		return exif;
	}

	/**
	 * Serialise a parsed and modified structure back into an APP1 segment.
	 *
	 * @param {Object} exif
	 * @return {Uint8Array}
	 */
	function serializeExif( exif ) {
		var little = exif.little,
			ifd0 = exif.ifd0.slice(),
			hasExif = exif.exif.length > 0,
			hasGps = exif.gps.length > 0;

		if ( hasExif ) {
			ifd0.push( { tag: TAG.ExifIFD, type: 4, count: 1, value: new Uint8Array( 4 ) } );
		}
		if ( hasGps ) {
			ifd0.push( { tag: TAG.GpsIFD, type: 4, count: 1, value: new Uint8Array( 4 ) } );
		}
		[ ifd0, exif.exif, exif.gps ].forEach( function ( list ) {
			list.sort( function ( a, b ) {
				return a.tag - b.tag;
			} );
		} );

		function ifdSize( list ) {
			return 2 + list.length * 12 + 4;
		}
		function dataSize( list ) {
			return list.reduce( function ( sum, e ) {
				return sum + ( e.value.length > 4 ? e.value.length + ( e.value.length % 2 ) : 0 );
			}, 0 );
		}

		var base = 8,                                    // after the TIFF header
			ifd0At = base,
			exifAt = ifd0At + ifdSize( ifd0 ) + dataSize( ifd0 ),
			gpsAt = exifAt + ( hasExif ? ifdSize( exif.exif ) + dataSize( exif.exif ) : 0 ),
			total = gpsAt + ( hasGps ? ifdSize( exif.gps ) + dataSize( exif.gps ) : 0 ),
			tiff = new Uint8Array( total );

		tiff[ 0 ] = tiff[ 1 ] = little ? 0x49 : 0x4D;
		putNum( tiff, 2, 2, 42, little );
		putNum( tiff, 4, 4, ifd0At, little );

		function writeIfd( list, at, nextIfd ) {
			var dataAt = at + ifdSize( list );
			putNum( tiff, at, 2, list.length, little );
			list.forEach( function ( e, i ) {
				var p = at + 2 + i * 12;
				putNum( tiff, p, 2, e.tag, little );
				putNum( tiff, p + 2, 2, e.type, little );
				putNum( tiff, p + 4, 4, e.count, little );
				if ( e.tag === TAG.ExifIFD ) {
					putNum( tiff, p + 8, 4, exifAt, little );
				} else if ( e.tag === TAG.GpsIFD ) {
					putNum( tiff, p + 8, 4, gpsAt, little );
				} else if ( e.value.length > 4 ) {
					putNum( tiff, p + 8, 4, dataAt, little );
					tiff.set( e.value, dataAt );
					dataAt += e.value.length + ( e.value.length % 2 );
				} else {
					tiff.set( e.value, p + 8 );
				}
			} );
			putNum( tiff, at + 2 + list.length * 12, 4, nextIfd || 0, little );
		}

		writeIfd( ifd0, ifd0At, 0 );                     // no IFD1: see the note
		if ( hasExif ) {
			writeIfd( exif.exif, exifAt, 0 );
		}
		if ( hasGps ) {
			writeIfd( exif.gps, gpsAt, 0 );
		}

		var header = asciiBytes( 'Exif' ),
			payload = new Uint8Array( 6 + tiff.length );
		payload.set( header.subarray( 0, 4 ), 0 );
		payload[ 4 ] = payload[ 5 ] = 0;
		payload.set( tiff, 6 );

		var length = payload.length + 2,
			out = new Uint8Array( 4 + payload.length );
		out[ 0 ] = 0xFF;
		out[ 1 ] = 0xE1;
		out[ 2 ] = ( length >> 8 ) & 0xFF;
		out[ 3 ] = length & 0xFF;
		out.set( payload, 4 );
		return out;
	}

	/**
	 * Correct a timestamp without moving a single other byte.
	 *
	 * This is the case that matters most in practice, a camera clock left on the
	 * wrong time zone, and it can be done in place: an EXIF timestamp is always
	 * exactly twenty bytes, so the new value fits where the old one sat. Nothing
	 * is relocated, which means the MakerNote and the embedded thumbnail survive
	 * untouched. A full rebuild cannot promise that, because the MakerNote
	 * encodes absolute offsets into the block it came from.
	 *
	 * @param {Uint8Array} bytes
	 * @param {string} date "YYYY:MM:DD HH:MM:SS"
	 * @return {Object} { bytes, patched }
	 */
	function patchDateInPlace( bytes, date ) {
		var exif = parseExif( bytes );
		if ( !exif || !/^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test( date || '' ) ) {
			return { bytes: bytes, patched: false };
		}
		var tiff = exif.segment.start + 10,
			little = exif.little,
			wanted = [ TAG.DateTimeOriginal, TAG.DateTimeDigitized, TAG.DateTime ],
			targets = [];

		// Walk the raw IFDs again, this time to note where each value LIVES.
		function scan( at ) {
			var count = num( bytes, at, 2, little ), i;
			for ( i = 0; i < count; i++ ) {
				var p = at + 2 + i * 12,
					tag = num( bytes, p, 2, little ),
					type = num( bytes, p + 2, 2, little ),
					n = num( bytes, p + 4, 4, little );
				if ( tag === TAG.ExifIFD ) {
					scan( tiff + num( bytes, p + 8, 4, little ) );
				} else if ( wanted.indexOf( tag ) !== -1 && type === 2 && n === 20 ) {
					// A 20-byte value is always stored by offset, but a
					// malformed file can carry a zero or wild one, and writing
					// there would land on the TIFF header or past the segment.
					var valueAt = tiff + num( bytes, p + 8, 4, little );
					if ( valueAt >= tiff + 8 && valueAt + 20 <= exif.segment.end &&
						valueAt + 20 <= bytes.length ) {
						targets.push( valueAt );
					}
				}
			}
		}
		scan( tiff + num( bytes, tiff + 4, 4, little ) );
		if ( !targets.length ) {
			return { bytes: bytes, patched: false };
		}
		var out = bytes.slice(),
			stamp = asciiBytes( date );
		targets.forEach( function ( at ) {
			out.set( stamp, at );
		} );
		return { bytes: out, patched: true };
	}

	/**
	 * Rewrite a JPEG with a corrected EXIF block.
	 *
	 * @param {Uint8Array} bytes
	 * @param {Object} changes { date, latitude, longitude, remove: [] }
	 * @return {Uint8Array} a new array, or the input when there is no EXIF
	 */
	function rewriteExif( bytes, changes ) {
		var exif = parseExif( bytes );
		if ( !exif ) {
			return bytes;
		}
		// The lossless path, when a date is the only thing being corrected.
		var onlyDate = changes.date &&
			typeof changes.latitude !== 'number' &&
			typeof changes.longitude !== 'number' &&
			!( changes.remove || [] ).length;
		if ( onlyDate ) {
			var patched = patchDateInPlace( bytes, changes.date );
			if ( patched.patched ) {
				return patched.bytes;
			}
		}
		var segment = serializeExif( applyChanges( exif, changes ) ),
			head = bytes.subarray( 0, exif.segment.start ),
			tail = bytes.subarray( exif.segment.end ),
			out = new Uint8Array( head.length + segment.length + tail.length );
		out.set( head, 0 );
		out.set( segment, head.length );
		out.set( tail, head.length + segment.length );
		return out;
	}

	var api = {
		findMetadataSegments: findMetadataSegments,
		stripMetadata: stripMetadata,
		classify: classify,
		parseExif: parseExif,
		applyChanges: applyChanges,
		serializeExif: serializeExif,
		rewriteExif: rewriteExif,
		patchDateInPlace: patchDateInPlace,
		degreesToRationals: degreesToRationals,
		TAG: TAG
	};

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = api;
	} else {
		window.cbuExifSurgery = api;
	}
}() );
