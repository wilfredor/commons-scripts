// [[Category:User scripts by Wilfredor|commons-licence-review]] <nowiki>
/**
 * A licence reviewer's queue: the files of a review category one under the
 * other, each with what its page says about where it came from, and the
 * review signed in one click once the source or its archived copy has been
 * opened from the card.
 *
 * Why this exists
 * ---------------
 * On 3 December 2026 Category:License review needed held 88,594 files, its
 * video branch 36,103 and its audio branch 8,894. Flickr and iNaturalist have
 * bots that sign the easy cases, FlickreviewR 2 and INaturalistReviewBot, both
 * editing that day. YouTube's, YouTubeReviewBot, has not edited since July
 * 2021, so every YouTube source waits for a person, and so does whatever the
 * other two bots could not decide.
 *
 * Reviewing one of them by hand is the same walk every time: open the file,
 * find the source in the description, open it, look for an archived copy from
 * the time of the upload, come back, open the editor, press the button of the
 * LicenseReview gadget. The gadget signs from the edit form, one page at a
 * time, and its YouTube pass rebuilds the video id from the page text: it has
 * written {{YouTubeReview|id=BdkjbjhAH48=ab_channel=TennesseeTitans|desc|...}}
 * and {{YouTubeReview|id=rom YouTube|DqIBRheYkyE|...}}; on 3 December 2026 the
 * second was on 2,034 file pages.
 *
 * So the evidence and the signature sit on the same card: the source links the
 * page gives, a link to the archived copy nearest the upload, the licence the
 * page gives, what a bot said, and what should stop the review. Signing is one
 * click, offered once one of the card's source or archive links has been
 * opened, and the id of a YouTube video is read from its template or from the
 * address of the video, never from prose.
 *
 * What the other tools and the deletion requests taught it, 3 December 2026
 * -------------------------------------------------------------------------
 * - MediaWiki:Gadget-LicenseReview.js signs {{LicenseReview}} as site, user
 *   and date, marks the edit minor, and in the same edit takes off
 *   {{ArrangedLicenseReview}} and the "Tasnimnews review needed" categories
 *   and their like, which some news agency pages carry as plain text. It
 *   signs {{FinnaReview}}, {{European Parliament}} and {{EC-Audiovisual
 *   Center}} with the same three fields, and it will not save a review of a
 *   Flickr author listed on Commons:Questionable Flickr images/Users or
 *   User:FlickreviewR/bad-authors. This script does all of that, but for
 *   one thing: the gadget takes {{ArrangedLicenseReview}} off whole, and on
 *   1,091 of the 1,152 pages whose template had an archive= it was the only
 *   archived copy of the source on the page. This script keeps that copy
 *   where it shows: in {{YouTubeReview}} or {{iNaturalistreview}}, which
 *   have a place for it, and otherwise at the end of the source field, as
 *   {{Wayback}} for a copy of the Wayback Machine. {{LicenseReview}} has
 *   none: an archive= given to it is not shown.
 * - On 5 December 2026, 44 files in the YouTube queue had only
 *   {{ArrangedLicenseReview}}, which the gadget does not sign, so they never
 *   left the queue. This script signs a {{LicenseReview}} in its place.
 * - The gadget's YouTube pass looks for "1=" after {{From YouTube}}; when the
 *   id is not written "1=", the search gives -1 and the id starts one letter
 *   into the template's name, hence "id=rom YouTube". It was reported on its
 *   talk page in April 2022. On 2,033 of the 2,034 pages the id could be
 *   read from the next parameter, from {{From YouTube}} or from the link to
 *   the video, and they were mended on 3 December 2026, keeping reviewer and
 *   date; the other page gives no id at all. When the page has "|id="
 *   anywhere at all, the gadget keeps the review's parameters and adds the
 *   reviewer, with no id and no date. The YouTube queue held 10 reviews
 *   signed without an id, which still count as open; 6 of them are on pages
 *   with an "|id=" in another template. And when the page writes the
 *   template in another way, as {{youtubereview}} or {{YouTube Review}},
 *   the gadget reads the id after the first twelve characters of the page,
 *   mostly "desc" of =={{int:filedesc}}==: on 5 December 2026, 829 saved reviews
 *   ended in "desc", and 2,147 of the 8,306 files of the queue wrote the
 *   template in such a way. This script reads the template by any of its
 *   spellings.
 * - Commons:Questionable YouTube videos/Users lists 50 channels by id, with
 *   the reason, and User:YouTubeReviewBot/Trusted 91 that are not in doubt.
 * - Of the 600 latest deletion requests that mention YouTube, 432 were
 *   closed, 81% as deleted. The reasons that ended so most often: footage
 *   taken from somebody else (91% of 74), logos (90% of 20), trailers, films
 *   and episodes (67% of 66).
 *
 * What it never does
 * ------------------
 * - Sign a review of a file the reviewer uploaded, or uploaded a version of.
 *   Commons:License review forbids it since 21 February 2012, and says such
 *   reviews are void.
 * - Fail a review. Failing tags the file and notifies the uploader with a
 *   notice that depends on the site, and the LicenseReview gadget does that
 *   from the editor, which every card links to.
 * - Request anything outside the Wikimedia API unless the reviewer turns on
 *   the lookups, and then only from the services in LOOKUP_HOSTS, about the
 *   source the card shows: its address or its id, nothing about the reviewer.
 * - Edit without a click, or over a newer revision: every edit carries the
 *   revision it was read from.
 */
( function () {
	'use strict';

	var DOC = 'User:Wilfredor/commons-licence-review',
		SUMMARY = '[[Commons:License review|License review]] passed with [[' + DOC +
			'|commons-licence-review]]',
		// Files read per batch from a category: a batch is three or four
		// requests, and twenty cards are about what fits in a sitting.
		BATCH = 20,
		// A standard thumbnail width: the API hands back whatever width it is
		// asked for, and only the standard steps are served.
		THUMB = 250,
		// The categories a pending review puts a file in, by their names on
		// 3 December 2026: License review needed and its branches, the
		// "<site> review needed" ones and the "needing human review" ones.
		QUEUE = /license review|review needed|needing human review/i,
		// Spacemedia's "Milimedia files, Bavaria (review needed)" and its
		// siblings ask for categories and a visual check, not for a licence.
		NOT_QUEUE = /media files\b/i,
		YT_ID = /^[A-Za-z0-9_-]{11}$/,
		// The id in the address of a YouTube video, exactly eleven characters.
		YT_URL = /(?:youtube\.com\/(?:watch\?(?:[^#\s\]]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/i,
		// {{LicenseReview}} by any of its names: its fifteen redirects on
		// 3 December 2026 were the spellings of "licence review" and "licence
		// check", Review, LR and Telif-inceleme. File:Vladimir Djordjevic,
		// Serbian playwright 2.jpg waited under {{Review}}.
		LR_NAME = /^(?:Li[cs]en[cs]e ?(?:review|check)|Review|LR|Telif-inceleme)$/i,
		// {{Flickrreview}} and its redirects, Flickreview and Flickr review
		// needed among them.
		FLICKR_NAME = /^Flickr? ?review(?: needed)?$/i,
		// What stops a review: a deletion request or a deletion tag already on
		// the page. The review waits for its outcome.
		DELETION = /\{\{\s*(?:delete|copyvio|speedy ?delet(?:e|ion)|SD|no (?:permission|license|licence|source)(?: since)?|dw no source since|nld|npd|nsd)\s*(?:\||\}\})/i,
		// Words that say a file is not free, whoever wrote them on the page.
		// commons-licence-conflicts' words, and two that credit a source without
		// licensing anything.
		RESERVED = /all rights reserved|without (?:the )?(?:(?:express|prior|written) )*permission|may not (?:be )?(?:use|used|reuse|reused|reproduce|reproduced|edit|edited|copied|copy)\b|not to be (?:used|reproduced)|tous droits r[ée]serv|todos los derechos reservados|alle rechte vorbehalten|tutti i diritti riservati|used with permission|courtesy of/i,
		// The licences iNaturalist offers that Commons takes, as
		// INaturalistReviewBot writes them in reviewlicense.
		INAT_LICENCES = [
			{ value: 'Cc-zero', label: 'CC0' },
			{ value: 'Cc-by-4.0', label: 'CC BY 4.0' },
			{ value: 'Cc-by-sa-4.0', label: 'CC BY-SA 4.0' }
		],
		// iNaturalist keeps photos at up to 2048 pixels on the long side, so a
		// larger file did not come from there as it is.
		INAT_MAX = 2048,
		// An iNaturalist login: letters, digits, "_" and "-". A number alone is
		// a user id, which the review template would show as the author.
		INAT_LOGIN = /^(?!\d+$)[A-Za-z0-9_-]{1,40}$/,
		// The largest frame YouTube serves, 4K.
		YT_MAX = 3840,
		// Review templates that take the same three fields as {{LicenseReview}},
		// site, user and date, and that the LicenseReview gadget signs so:
		// Finna's, with 48,983 files waiting on 3 December 2026, the European
		// Parliament's, with 616, the European Commission's Audiovisual
		// Centre's, and Indafotó's.
		SITE_NAME = /^(?:FinnaReview|European Parliament|EC-Audiovisual Center|Indafotó review)$/i,
		// Categories that news agency pages carry as plain text beside
		// {{LicenseReview}}, and that the LicenseReview gadget takes off when it
		// signs. On 3 December 2026 Tasnimnews review needed held 12,328 files,
		// Mehrnews 2,153, Farsnews 1,315, Khamenei.ir 355 and SNN 37.
		NEWS_QUEUE = /\[\[\s*Category\s*:\s*(?:(?:Tasnim|Moj|Fars|Mehr|Nasim)news|SNN|CSS|Khamenei\.ir) review needed\s*(?:\|[^\]]*)?\]\]/gi,
		// The queue's own categories, which the review templates give, written
		// on the page by hand. A signature leaves such a page in the queue: on
		// 5 December 2026, 27 files of the YouTube queue had one, 8 of them
		// with a review signed years before, 10 with no review template at all.
		TYPED_QUEUE = /\[\[\s*Category\s*:\s*(?:Licen[cs]e[ _]review[ _]needed(?:[ _]\((?:video|audio)\))?|YouTube(?:[ _](?:videos|images))?[ _]review[ _]needed)\s*(?:\|[^\]]*)?\]\]/gi,
		// {{ArrangedLicenseReview}} files a page in the queue whatever its
		// review says. EatchaBot took it off after a review until December
		// 2023, and the gadget takes it off when it signs.
		ARRANGED = /^Arranged ?licen[cs]e ?review$/i,
		// The description templates whose source field names the source:
		// {{Musical work}} is the one the sound files of the queue use.
		DESCRIPTION = /^(?:Information|Artwork|Photograph|Book|Art photo|Musical work)$/i,
		// INaturalistReviewBot reads a bare {{INaturalistreview}} within the
		// day: on 3 December 2026 the 1,444 files waiting for it had all come in
		// since 04:24 UTC. A longer wait is said on the card, because a bot that
		// stops says nothing: YouTubeReviewBot stopped in July 2021, EatchaBot
		// in December 2023, and their queues grew.
		BOT_DAYS = 2,
		// The reasons INaturalistReviewBot gives when it cannot decide, as its
		// code (inrbot.py, version 2.7.2) gives them. It compares the current
		// version of the file with every photo of the observation, by SHA-1
		// and then by how it looks.
		INAT_REASONS = {
			nourl: 'no iNaturalist link it could read',
			apierr: 'iNaturalist’s API did not give one observation for the link',
			inatlicense: 'no licence it knows on iNaturalist',
			notfound: 'no photo it could find on iNaturalist',
			notmatching: 'no photo of the observation like the current version of the file'
		},
		// Picture agencies and stock sites, whose pictures are seldom free:
		// commons-licence-conflicts' list, by the forms that cannot be
		// something else ("Getty" alone is also the Getty Museum).
		AGENCIES = [
			/\bgetty ?images\b/i, /\bassociated press\b/i, /\bAP (?:photo|images|newsroom)\b/i,
			/\breuters\b/i, /\bAFP\b/, /\bagence france[- ]presse\b/i, /\bEPA[- ]EFE\b/i,
			/\beuropean pressphoto\b/i, /\bshutterstock\b/i, /\balamy\b/i, /\bistock(?:photo)?\b/i,
			/\bcorbis\b/i, /\bdpa\b/, /\bdeutsche presse[- ]agentur\b/i, /\bANSA\b/, /\bxinhua\b/i,
			/\bTASS\b/, /\bsipa (?:press|usa)\b/i, /\bbloomberg\b/i, /\bnurphoto\b/i,
			/\bzuma (?:press|wire)\b/i, /\bimago images\b/i, /\bkeystone[- ](?:sda|press)\b/i,
			/\bmagnum photos\b/i, /\bagencia efe\b/i, /\bkyodo\b/i, /\byonhap\b/i, /\banadolu\b/i,
			/\bPA (?:images|wire|media)\b/, /\bpress association\b/i, /\brex features\b/i,
			/\bsplash news\b/i, /\bwireimage\b/i, /\bdreamstime\b/i, /\badobe ?stock\b/i,
			/\b123rf\b/i, /\bdepositphotos\b/i
		],
		// What the deletion requests about YouTube files held against them most
		// often, read in the name of the file and the title of the video. Of
		// the 600 latest such requests on 3 December 2026, those that named a
		// logo ended deleted in 18 of the 20 closed, a trailer, film or episode
		// in 44 of 66, a music video or song in 12 of 14, and footage from
		// security, body or dashboard cameras in the 2 closed. An episode alone
		// is not pointed out: "The Bitcoin Show - Episode 035" is the channel's
		// own show.
		YT_HINTS = [
			{ re: /\blogos?\b/i, says: 'The name says logo: a logo shown in a CC BY video is not licensed by it.' },
			{ re: /\btrailer\b|\bteaser\b|\bmusic video\b|\bofficial (?:music )?video\b|\bvevo\b|\blyrics?\b|\bfull (?:movie|film|episode)\b/i,
				says: 'Trailers, music videos, films and full episodes are seldom the channel’s own work: check who made what is shown.' },
			{ re: /\bcctv\b|\bbody ?cam\b|\bdash ?cam\b|\bsecurity (?:camera|footage)\b/i,
				says: 'Footage from security, body or dashboard cameras is seldom the channel’s own.' }
		],
		// The lists Commons keeps of sources not to trust, and of YouTube
		// channels that are, read once per page. The LicenseReview gadget will
		// not pass a Flickr user on either Flickr list; YouTubeReviewBot skipped
		// the channels of its bad-authors page and passed those of its trusted
		// one without looking for the licence.
		LISTS = {
			qfi: 'Commons:Questionable Flickr images/Users',
			flickrBad: 'User:FlickreviewR/bad-authors',
			qyv: 'Commons:Questionable YouTube videos/Users',
			ytBad: 'User:YouTubeReviewBot/bad-authors',
			ytTrusted: 'User:YouTubeReviewBot/Trusted'
		},
		// The services the lookups ask, when the reviewer turns them on, all of
		// them reachable from a Commons page under its content security policy
		// of 3 December 2026: iNaturalist's API and its store of openly
		// licensed photos, the Internet Archive's "available" API, YouTube's
		// thumbnails and Data API, and Flickr's API. youtube.com itself,
		// web.archive.org and www.inaturalist.org are not reachable, and are
		// only linked.
		LOOKUP_HOSTS = [ 'api.inaturalist.org', 'inaturalist-open-data.s3.amazonaws.com', 'archive.org',
			'i.ytimg.com', 'www.googleapis.com', 'api.flickr.com' ],
		// Where the lookups setting and the keys are kept: in this browser only,
		// never on a wiki page, where anybody could read them.
		STORE = { on: 'clr-lookups', youtube: 'clr-youtube-key', flickr: 'clr-flickr-key' },
		// iNaturalist's licence codes as INaturalistReviewBot maps them, the
		// version taken to be 4.0, as its review specification says.
		INAT_CODES = { cc0: 'Cc-zero', 'cc-by': 'Cc-by-4.0', 'cc-by-sa': 'Cc-by-sa-4.0' },
		// Stamped by upload_fpc_scripts.py as it deploys.
		SCRIPT_VERSION = 'dev';

	/* ------------------------------------------------------------ wikitext */

	/**
	 * Split at a separator that is not inside a template or a link. With max,
	 * the last part keeps the rest, as MediaWiki reads "name=value=more".
	 */
	function splitTop( s, sep, max ) {
		var parts = [], depth = 0, last = 0, i, two;
		for ( i = 0; i < s.length; i++ ) {
			two = s.substr( i, 2 );
			if ( two === '{{' || two === '[[' ) {
				depth++;
				i++;
				continue;
			}
			if ( ( two === '}}' || two === ']]' ) && depth > 0 ) {
				depth--;
				i++;
				continue;
			}
			if ( depth === 0 && s.charAt( i ) === sep ) {
				parts.push( s.slice( last, i ) );
				last = i + 1;
				if ( max && parts.length === max - 1 ) {
					break;
				}
			}
		}
		parts.push( s.slice( last ) );
		return parts;
	}

	function normalName( s ) {
		var n = String( s ).replace( /_/g, ' ' ).replace( /\s+/g, ' ' ).trim().replace( /^template:/i, '' );
		return n.charAt( 0 ).toUpperCase() + n.slice( 1 );
	}

	/**
	 * Named parameters by their name in lower case, positional ones in order.
	 * "1=x" and a first unnamed "x" are the same parameter, as in MediaWiki.
	 */
	function readParams( parts ) {
		// order keeps the named ones as written, to write back those a
		// signature does not set.
		var p = { named: {}, positional: [], order: [] };
		parts.forEach( function ( part ) {
			var kv = splitTop( part, '=', 2 );
			if ( kv.length === 2 ) {
				p.named[ kv[ 0 ].trim().toLowerCase() ] = kv[ 1 ].trim();
				p.order.push( [ kv[ 0 ].trim(), kv[ 1 ].trim() ] );
			} else {
				p.positional.push( part.trim() );
			}
		} );
		return p;
	}

	function val( p, key ) {
		var v = p.named[ String( key ).toLowerCase() ];
		if ( v === undefined && /^\d+$/.test( String( key ) ) ) {
			v = p.positional[ Number( key ) - 1 ];
		}
		return v === undefined ? '' : String( v ).trim();
	}

	/**
	 * Every template of a page, nested ones included, as it is written. A
	 * review template often sits inside {{Information}}'s permission field, so
	 * the scan goes on inside each template it finds.
	 */
	function templates( text ) {
		var out = [], at = 0, open, i, depth, parts;
		text = String( text || '' );
		while ( ( open = text.indexOf( '{{', at ) ) !== -1 ) {
			depth = 0;
			for ( i = open; i < text.length - 1; i++ ) {
				if ( text.charAt( i ) === '{' && text.charAt( i + 1 ) === '{' ) {
					depth++;
					i++;
				} else if ( text.charAt( i ) === '}' && text.charAt( i + 1 ) === '}' ) {
					depth--;
					i++;
					if ( depth === 0 ) {
						break;
					}
				}
			}
			if ( depth !== 0 ) {
				break;
			}
			parts = splitTop( text.slice( open + 2, i - 1 ), '|' );
			out.push( {
				start: open,
				text: text.slice( open, i + 1 ),
				name: normalName( parts[ 0 ] ),
				params: readParams( parts.slice( 1 ) )
			} );
			at = open + 2;
		}
		return out;
	}

	function named( tpls, re ) {
		return tpls.filter( function ( t ) {
			return re.test( t.name );
		} );
	}

	/* ------------------------------------------------------------- reviews */

	// The reviews this script signs, and when each is still open.
	// {{YouTubeReview}} is open while its id is empty: the template then shows
	// an unsigned {{LicenseReview}} and files the page as YouTube review
	// needed, whoever is named as reviewer. With an id and no reviewer,
	// YouTubeReviewBot passed it. An iNaturalist review with status=error is
	// one INaturalistReviewBot could not decide; status=fail means it found
	// the licence not free, which is not signed here.
	var SIGNABLE = [
		{ kind: 'lr', re: LR_NAME, open: function ( p ) {
			return !val( p, 'user' );
		} },
		{ kind: 'site', re: SITE_NAME, open: function ( p ) {
			return !val( p, 'user' );
		} },
		{ kind: 'yt', re: /^YouTube ?review$/i, open: function ( p ) {
			return !val( p, 'id' );
		} },
		{ kind: 'inat', re: /^INaturalist ?review$/i, open: function ( p ) {
			return ( val( p, 'status' ) || val( p, '1' ) ).toLowerCase() === 'error';
		} }
	];

	function pendingReviews( tpls, text ) {
		var out = { signable: [], botWaits: [] }, typed;
		tpls.forEach( function ( t ) {
			SIGNABLE.forEach( function ( k ) {
				if ( k.re.test( t.name ) && k.open( t.params ) ) {
					out.signable.push( { kind: k.kind, tpl: t } );
				}
			} );
			// Not read by its bot yet: the bot signs it, and the policy asks to
			// wait for it.
			if ( /^INaturalist ?review$/i.test( t.name ) && !val( t.params, 'status' ) && !val( t.params, '1' ) ) {
				out.botWaits.push( 'INaturalistReviewBot' );
			}
			if ( FLICKR_NAME.test( t.name ) && !t.params.positional.length &&
				!Object.keys( t.params.named ).length ) {
				out.botWaits.push( 'FlickreviewR 2' );
			}
		} );
		oneOfCopies( out );
		// {{ArrangedLicenseReview}} alone asks for a review the gadget does not
		// sign, and with no other review template on the page the signature is
		// a {{LicenseReview}} in its place. A page that has any other review
		// template, of a site this script does not know, is left to the editor.
		if ( !out.signable.length && !out.botWaits.length && !tpls.some( function ( t ) {
			return /review|licen[cs]e ?check|^LR$/i.test( t.name ) && !ARRANGED.test( t.name );
		} ) ) {
			named( tpls, ARRANGED ).slice( 0, 1 ).forEach( function ( t ) {
				out.signable.push( { kind: 'arranged', tpl: t } );
			} );
			// A queue category written by hand, with nothing else to sign: the
			// signature takes its place, as {{ArrangedLicenseReview}}'s does.
			typed = out.signable.length ? [] : typedQueue( text );
			if ( typed.length ) {
				out.signable.push( { kind: 'category', tpl: { start: typed[ 0 ].start, text: typed[ 0 ].text, name: 'Category',
					params: { named: {}, positional: [], order: [] } } } );
			}
		}
		return out;
	}

	/**
	 * The queue categories written on the page by hand, where they are, but
	 * for those inside a comment, which put nothing in the queue.
	 */
	function typedQueue( text ) {
		var out = [], m, re = new RegExp( TYPED_QUEUE.source, 'gi' ), comments = [], c,
			cre = /<!--[\s\S]*?(?:-->|$)/g;
		text = String( text || '' );
		while ( ( c = cre.exec( text ) ) ) {
			comments.push( [ c.index, c.index + c[ 0 ].length ] );
		}
		while ( ( m = re.exec( text ) ) ) {
			if ( !comments.some( function ( r ) {
				return m.index >= r[ 0 ] && m.index < r[ 1 ];
			} ) ) {
				out.push( { start: m.index, text: m[ 0 ] } );
			}
		}
		return out;
	}

	/** A template given nothing, as {{YouTubeReview}} or {{LicenseReview|site=}}. */
	function isBare( t ) {
		return !t.params.positional.some( function ( v ) {
			return v !== '';
		} ) && !t.params.order.some( function ( kv ) {
			return kv[ 1 ] !== '';
		} );
	}

	/**
	 * Open reviews of a licence and of a YouTube video given nothing but the
	 * one with something are one review, which one signature closes: the one
	 * given something, or else {{LicenseReview}}, since {{YouTubeReview}} is
	 * deprecated in its favour, or else the first. The others go in the same
	 * edit, as extra. On 5 December 2026, 9 files of the YouTube queue had
	 * two such, as File:Giao Linh.jpg had {{YouTubeReview}} twice, and the
	 * gadget signed one and left the other open.
	 */
	function oneOfCopies( out ) {
		var full, keep;
		if ( out.signable.length < 2 || out.signable.some( function ( s ) {
			return s.kind !== 'lr' && s.kind !== 'yt';
		} ) ) {
			return;
		}
		full = out.signable.filter( function ( s ) {
			return !isBare( s.tpl );
		} );
		if ( full.length > 1 ) {
			return;
		}
		keep = full[ 0 ] || out.signable.filter( function ( s ) {
			return s.kind === 'lr';
		} )[ 0 ] || out.signable[ 0 ];
		keep.extra = out.signable.filter( function ( s ) {
			return s !== keep;
		} ).map( function ( s ) {
			return s.tpl;
		} );
		out.signable = [ keep ];
	}

	/**
	 * Reviews this script leaves to the LicenseReview gadget, which knows them,
	 * and when each is still open: a Flickr review its bot could not pass, and
	 * the review templates of other sites with fields of their own, by the
	 * forms the gadget writes.
	 */
	function otherPending( tpls ) {
		return tpls.filter( function ( t ) {
			var status = val( t.params, 'status' ).toLowerCase();
			if ( /^FlickreviewR$/i.test( t.name ) ) {
				return !!status && status !== 'passed';
			}
			if ( /^(?:GODL-India|NROER|Cc-by-3\.0-BollywoodHungama)$/i.test( t.name ) ) {
				return status !== 'confirmed';
			}
			if ( /^Cc-by-sa-3\.0-FilmiTadka$/i.test( t.name ) ) {
				return val( t.params, '1' ) !== 'passed';
			}
			if ( /^(?:Ipernityreview|Picasareview)$/i.test( t.name ) ) {
				return !t.params.positional.length && !Object.keys( t.params.named ).length;
			}
			// A licence that is not free on iNaturalist now and a copy archived
			// before: the template files it for a person to read that copy.
			if ( /^INaturalist ?review$/i.test( t.name ) ) {
				return ( val( t.params, 'status' ) || val( t.params, '1' ) ).toLowerCase() === 'fail-archive';
			}
			return false;
		} ).map( function ( t ) {
			return t.name;
		} );
	}

	/* ------------------------------------------------------------- sources */

	function urlsIn( s ) {
		return ( String( s || '' ).match( /https?:\/\/[^\s|\]}<>"]+/g ) || [] ).map( function ( u ) {
			return u.replace( /[.,;:)']+$/, '' );
		} );
	}

	function hostOf( url ) {
		var m = /^https?:\/\/(?:www\.)?([^\/?#]+)/i.exec( url );
		return m ? m[ 1 ] : url;
	}

	/** What a source link is called on the card: the item, where one is named. */
	function labelFor( url ) {
		var m;
		if ( ( m = /inaturalist\.org\/(photos|observations)\/(\d+)/i.exec( url ) ) ) {
			return 'iNaturalist ' + ( m[ 1 ].toLowerCase() === 'photos' ? 'photo ' : 'observation ' ) + m[ 2 ];
		}
		if ( ( m = YT_URL.exec( url ) ) ) {
			return 'YouTube video ' + m[ 1 ];
		}
		if ( ( m = /flickr\.com\/photos\/[^\/]+\/(\d+)/i.exec( url ) ) ) {
			return 'Flickr photo ' + m[ 1 ];
		}
		return hostOf( url );
	}

	/**
	 * The id of a video as {{From YouTube}} gives it: the id alone, the id
	 * with what a copied address carries after it, as "nG3VvxvKouY&ab_channel=
	 * TennesseeTitans", the id with the title after a space, or the address
	 * of the video. On 5 December 2026, 120 of the 5,069 files of the YouTube
	 * queue with {{From YouTube}} gave it something else than the id alone:
	 * 73 the id and the rest of an address, 6 the id and a title, 19 nothing,
	 * and 22 an id with letters too many or too few, as "wT-hpx8E1HO2_4",
	 * where which eleven are the id is not guessed. Before a title, the id
	 * has to look like one, with a digit, a "-" or a "_" or a capital past
	 * its first letter, so that a word of eleven letters is not taken for it.
	 */
	function idIn( s ) {
		var m;
		s = String( s || '' ).trim();
		if ( YT_ID.test( s ) ) {
			return s;
		}
		if ( ( m = /^([A-Za-z0-9_-]{11})[&?#%;]/.exec( s ) ) ) {
			return m[ 1 ];
		}
		m = /^([A-Za-z0-9_-]{11})\s/.exec( s );
		if ( m && /[0-9_-]|^.+[A-Z]/.test( m[ 1 ] ) ) {
			return m[ 1 ];
		}
		m = YT_URL.exec( s );
		return m ? m[ 1 ] : '';
	}

	/**
	 * The links a reviewer opens: the source the page names, an archived copy
	 * the page names, and nothing the script made up. Kind "source" or
	 * "archive". Duplicates go.
	 */
	function sourceLinks( tpls ) {
		var out = [], seen = {};
		function add( url, label, kind ) {
			var key;
			url = String( url || '' ).trim();
			// Two addresses of one video or photo are one source.
			key = kind === 'source' && label !== hostOf( url ) ? 'item ' + label : url;
			if ( !/^https?:\/\//i.test( url ) || seen[ key ] ) {
				return;
			}
			seen[ key ] = true;
			out.push( { url: url, label: label, kind: kind } );
		}
		tpls.forEach( function ( t ) {
			var id = '';
			if ( /^From YouTube$/i.test( t.name ) ) {
				id = idIn( val( t.params, '1' ) || val( t.params, 'id' ) );
				if ( id ) {
					add( 'https://www.youtube.com/watch?v=' + id, 'YouTube video ' + id, 'source' );
				}
			} else if ( /^INaturalist$/i.test( t.name ) ) {
				id = val( t.params, '1' );
				if ( /^\d+$/.test( id ) ) {
					add( 'https://www.inaturalist.org/observations/' + id, 'iNaturalist observation ' + id, 'source' );
				}
			} else if ( ARRANGED.test( t.name ) ) {
				urlsIn( val( t.params, 'archive' ) ).forEach( function ( u ) {
					add( u, 'Archived copy given on the page', 'archive' );
				} );
			} else if ( LR_NAME.test( t.name ) || SITE_NAME.test( t.name ) || FLICKR_NAME.test( t.name ) ||
				/^(?:INaturalist ?review|FlickreviewR|YouTube ?review)$/i.test( t.name ) ) {
				urlsIn( val( t.params, 'site' ) + ' ' + val( t.params, 'sourceurl' ) ).forEach( function ( u ) {
					add( u, labelFor( u ), 'source' );
				} );
				urlsIn( val( t.params, 'archive' ) ).forEach( function ( u ) {
					add( u, 'Archived copy given on the page', 'archive' );
				} );
			} else if ( DESCRIPTION.test( t.name ) ) {
				urlsIn( val( t.params, 'source' ) ).forEach( function ( u ) {
					var archived = /web\.archive\.org|archive\.(?:today|ph|is)/i.test( u );
					add( u, archived ? 'Archived copy given on the page' : labelFor( u ), archived ? 'archive' : 'source' );
				} );
			}
		} );
		return out;
	}

	/** The Wayback Machine's copy of a page nearest a day: a link, not a request. */
	function wayback( url, iso ) {
		return 'https://web.archive.org/web/' + String( iso || '' ).slice( 0, 10 ).replace( /-/g, '' ) + '/' + url;
	}

	/**
	 * The id of the video: from the review, from {{From YouTube}}, or else
	 * from the addresses of YouTube videos the page links to as its source,
	 * when they are all one video. On 3 December 2026, 2,149 of the 4,550 open
	 * reviews among the first 5,000 files of "YouTube review needed" gave the
	 * video only as a link, as File:Mabel Moreno 2019.png does in |source=;
	 * 99 named no video the script could read.
	 */
	function youTubeId( tpls, pend ) {
		var id = pend ? ( val( pend.tpl.params, 'id' ) || val( pend.tpl.params, '1' ) ) : '',
			from = named( tpls, /^From YouTube$/i )[ 0 ],
			ids = [];
		if ( !YT_ID.test( id ) && from ) {
			id = idIn( val( from.params, '1' ) || val( from.params, 'id' ) );
		}
		if ( !YT_ID.test( id ) ) {
			sourceLinks( tpls ).forEach( function ( l ) {
				var m = l.kind === 'source' && YT_URL.exec( l.url );
				if ( m && ids.indexOf( m[ 1 ] ) === -1 ) {
					ids.push( m[ 1 ] );
				}
			} );
			id = ids.length === 1 ? ids[ 0 ] : '';
		}
		return YT_ID.test( id ) ? id : '';
	}

	/**
	 * A title only when it is plain text, since it goes inside a template:
	 * the review's, {{From YouTube}}'s, or the text of a link to the video
	 * that is the whole |source=.
	 */
	function youTubeTitle( tpls, pend ) {
		var from = named( tpls, /^From YouTube$/i )[ 0 ],
			info = named( tpls, /^Information$/i )[ 0 ],
			title = pend ? val( pend.tpl.params, 'title' ) : '',
			m;
		if ( !title && from ) {
			title = val( from.params, '2' ) || val( from.params, 'title' );
		}
		if ( !title && info ) {
			m = /^\[\s*(https?:\/\/\S+)\s+([^\]]+)\]$/.exec( val( info.params, 'source' ) );
			if ( m && YT_URL.test( m[ 1 ] ) ) {
				title = m[ 2 ].trim();
			}
		}
		return title && !/https?:|[|{}[\]=]/.test( title ) && title.length <= 200 ? title : '';
	}

	/**
	 * The iNaturalist login of the author, which INaturalistReviewBot writes
	 * and {{iNaturalistreview}} links as inaturalist.org/people/<author>. The
	 * pages iNaturalist2Commons makes give the author as a numbered
	 * /users/<id> link with the display name, and a display name would make
	 * that link a broken one, so without a login the field stays empty, as the
	 * LicenseReview gadget leaves it.
	 */
	function iNatAuthor( tpls, pend ) {
		var fromReview = pend ? val( pend.tpl.params, 'author' ) : '',
			info = named( tpls, /^Information$/i )[ 0 ],
			author = info ? val( info.params, 'author' ) : '',
			m = /inaturalist\.org\/people\/([A-Za-z0-9_-]+)(?=[\s\]\/|?#]|$)/i.exec( author );
		if ( INAT_LOGIN.test( fromReview ) ) {
			return fromReview;
		}
		return m && !/^\d+$/.test( m[ 1 ] ) ? m[ 1 ] : '';
	}

	/** The licences the page gives, by template name, {{self}} opened up. */
	function licencesOn( tpls ) {
		var out = [], seen = {};
		function add( n ) {
			n = normalName( n );
			if ( n && !seen[ n.toLowerCase() ] ) {
				seen[ n.toLowerCase() ] = true;
				out.push( n );
			}
		}
		tpls.forEach( function ( t ) {
			if ( /^Self$/i.test( t.name ) ) {
				t.params.positional.forEach( add );
			} else if ( /^(?:Cc[- ]|Cc0$|Cc-zero$|PD-|YouTube CC|GFDL|FAL$|Attribution|OGL|Flickr-no known copyright)/i.test( t.name ) ) {
				add( t.name );
			}
		} );
		return out;
	}

	/**
	 * What the card says the licence is: the one Commons reads from the page,
	 * with the template names when they say more, as "YouTube CC-BY" does.
	 */
	function licenceLine( read, names ) {
		names = names || [];
		if ( read ) {
			names = names.filter( function ( n ) {
				return n.toLowerCase().replace( /[- ]/g, '' ) !== read.toLowerCase().replace( /[- ]/g, '' );
			} );
			return read + ( names.length ? ' (' + names.join( ', ' ) + ')' : '' );
		}
		return names.join( ', ' ) || 'none found';
	}

	/** Who signed a review already on the page, and when, or null. */
	function reviewedBy( tpls ) {
		var out = null;
		tpls.some( function ( t ) {
			var p = t.params;
			if ( ( LR_NAME.test( t.name ) || SITE_NAME.test( t.name ) ) && val( p, 'user' ) ) {
				out = { who: val( p, 'user' ), date: val( p, 'date' ) };
			} else if ( /^YouTube ?review$/i.test( t.name ) && val( p, 'id' ) ) {
				// An id and no reviewer: YouTubeReviewBot passed it.
				out = { who: val( p, 'reviewer' ) || 'YouTubeReviewBot', date: val( p, 'date' ) };
			} else if ( /^INaturalist ?review$/i.test( t.name ) && /^pass/i.test( val( p, 'status' ) || val( p, '1' ) ) ) {
				out = { who: val( p, 'reviewer' ), date: val( p, 'reviewdate' ) };
			} else if ( /^FlickreviewR$/i.test( t.name ) && val( p, 'status' ) === 'passed' ) {
				out = { who: val( p, 'reviewer' ) || 'FlickreviewR', date: val( p, 'reviewdate' ) };
			} else if ( FLICKR_NAME.test( t.name ) && val( p, '1' ) ) {
				out = { who: val( p, '1' ), date: val( p, '2' ) };
			}
			return !!out;
		} );
		return out;
	}

	/* --------------------------------------------------------------- signing */

	/** A value that goes inside a template parameter: no pipes, no braces. */
	function clean( s ) {
		return String( s || '' ).trim().replace( /\|/g, '%7C' ).replace( /[{}]/g, '' );
	}

	/**
	 * The signed form of a pending review, in the form each template's
	 * documentation gives, as the LicenseReview gadget writes {{LicenseReview}}
	 * and as INaturalistReviewBot writes its own passes. A page that had only
	 * {{ArrangedLicenseReview}} gets a {{LicenseReview}} in its place.
	 */
	function signedTemplate( pend, o ) {
		var rest, keep,
			// The copy that only {{ArrangedLicenseReview}} gave, which the same
			// edit takes off, where the review shows it: {{YouTubeReview}} and
			// {{iNaturalistreview}} do. The others go to the source field.
			archive = placeArchives( pend, o ).review;
		if ( pend.kind === 'lr' || pend.kind === 'arranged' || pend.kind === 'category' ) {
			return '{{LicenseReview|site=' + clean( o.site ) + '|user=' + o.user + '|date=' + o.date + '}}';
		}
		if ( pend.kind === 'site' ) {
			// What else the template was given stays where it was, such as the
			// year in {{European Parliament|2026}}, which the gadget drops.
			rest = pend.tpl.params.positional.map( function ( v ) {
				return '|' + v;
			} ).join( '' ) + pend.tpl.params.order.filter( function ( kv ) {
				return kv[ 1 ] !== '' && [ 'site', 'user', 'date' ].indexOf( kv[ 0 ].toLowerCase() ) === -1;
			} ).map( function ( kv ) {
				return '|' + kv[ 0 ] + '=' + kv[ 1 ];
			} ).join( '' );
			return '{{' + pend.tpl.name + rest + '|site=' + clean( o.site ) + '|user=' + o.user + '|date=' + o.date + '}}';
		}
		if ( pend.kind === 'yt' ) {
			// What the template was given besides, such as archive=, stays.
			keep = pend.tpl.params.order.filter( function ( kv ) {
				return kv[ 1 ] !== '' && [ 'id', 'title', 'date', 'reviewer' ].indexOf( kv[ 0 ].toLowerCase() ) === -1;
			} ).map( function ( kv ) {
				return '|' + kv[ 0 ] + '=' + kv[ 1 ];
			} ).join( '' );
			return '{{YouTubeReview|id=' + o.id + ( o.title ? '|title=' + clean( o.title ) : '' ) + keep +
				( archive ? '|archive=' + archive : '' ) + '|date=' + o.date + '|reviewer=' + o.user + '}}';
		}
		if ( pend.kind === 'inat' ) {
			return '{{iNaturalistreview |status=pass |author=' + clean( o.author ) + ' |sourceurl=' + clean( o.site ) +
				' |archive=' + ( archive || clean( val( pend.tpl.params, 'archive' ) ) ) + ' |reviewdate=' + o.date +
				' |reviewer=' + o.user + ' |reviewlicense=' + o.licence + ' |reason=manual}}';
		}
		throw new Error( 'kind' );
	}

	/** What is missing before a review can be signed, or '' when nothing is. */
	function missing( pend, o ) {
		if ( !o.user || !/^\d{4}-\d{2}-\d{2}$/.test( o.date ) ) {
			return 'user or date';
		}
		if ( placeArchives( pend, o ).source.length && o.hasSource === false ) {
			return 'the editor, since the page has no source field to keep the archived copy that only ' +
				'{{ArrangedLicenseReview}} gives, which signing takes off';
		}
		if ( ( pend.kind === 'lr' || pend.kind === 'site' || pend.kind === 'arranged' || pend.kind === 'category' ) && !clean( o.site ) ) {
			return 'the site the licence was read on';
		}
		if ( pend.kind === 'yt' && !YT_ID.test( o.id || '' ) ) {
			return 'the id of the video';
		}
		if ( pend.kind === 'inat' ) {
			if ( !/^https?:\/\/(?:www\.)?inaturalist\.org\//i.test( o.site || '' ) ) {
				return 'the iNaturalist address';
			}
			if ( !INAT_LICENCES.some( function ( l ) {
				return l.value === o.licence;
			} ) ) {
				return 'the licence on iNaturalist';
			}
			if ( o.author && !INAT_LOGIN.test( o.author ) ) {
				return 'the author’s login on iNaturalist, or nothing';
			}
			// The bot passes a photo whose licence the page gives, and changes
			// the page's licence first when it is another one. That change is
			// made in the editor, so a page with another licence waits for it.
			if ( Array.isArray( o.onPage ) && !o.onPage.some( function ( n ) {
				return licenceKey( n ) === licenceKey( o.licence );
			} ) ) {
				return 'the page to give the licence iNaturalist gives: change it in the editor first';
			}
		}
		return '';
	}

	/** One spelling per licence: Cc-zero and CC0, Cc-by-4.0 and CC BY 4.0. */
	function licenceKey( s ) {
		var k = String( s || '' ).trim().toLowerCase().replace( /[\s_]+/g, '-' );
		return k === 'cc0' ? 'cc-zero' : k;
	}

	/**
	 * The archived copies that only {{ArrangedLicenseReview}} gives, which
	 * taking it off would take off the page. On 3 December 2026, 1,091 of the
	 * 1,152 pages whose {{ArrangedLicenseReview}} had an archive= gave that copy
	 * nowhere else, and the LicenseReview gadget removes the template whole.
	 * On some pages its "archive" is the video itself, which the page gives
	 * when it names the video's id elsewhere, as {{From YouTube}} does.
	 */
	function arrangedArchives( text ) {
		var arranged = named( templates( text ), ARRANGED ), rest = String( text ), out = [];
		arranged.forEach( function ( t ) {
			rest = rest.split( t.text ).join( '' );
		} );
		arranged.forEach( function ( t ) {
			var a = String( val( t.params, 'archive' ) || '' ).trim(),
				video = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test( a ) && YT_URL.exec( a );
			if ( /^https?:\/\/[^\s|{}]+$/i.test( a ) && rest.indexOf( a.replace( /^https?:/i, '' ) ) === -1 &&
				!( video && rest.indexOf( video[ 1 ] ) !== -1 ) && out.indexOf( a ) === -1 ) {
				out.push( a );
			}
		} );
		return out;
	}

	/** Those of them the signature has to keep: the Read on address keeps its own. */
	function keptArchives( o ) {
		return ( o.kept || [] ).filter( function ( a ) {
			return a !== clean( o.site );
		} );
	}

	/**
	 * Where the copies to keep go: into the review when it shows an archived
	 * copy and has none of its own, as {{YouTubeReview}} and
	 * {{iNaturalistreview}} do, and otherwise to the end of the source field.
	 * {{LicenseReview}} takes site, user and date only; an archive= given to
	 * it shows nowhere, and no category says it is there.
	 */
	function placeArchives( pend, o ) {
		var kept = keptArchives( o );
		if ( ( pend.kind === 'yt' || pend.kind === 'inat' ) && kept.length === 1 && !val( pend.tpl.params, 'archive' ) ) {
			return { review: kept[ 0 ], source: [] };
		}
		return { review: '', source: kept };
	}

	/**
	 * An archived copy as the source field gives it: {{Wayback}} for the
	 * Wayback Machine's, which were 973 of the 1,014 copies to keep on
	 * 5 December 2026, and the address as it is for the others, archive.ph
	 * and megalodon.jp among them.
	 */
	function archiveText( a ) {
		var m = /^https?:\/\/web\.archive\.org\/web\/(\d{4,14}|\*)(?:[a-z]{2}_)?\/(\S+)$/i.exec( a );
		if ( m ) {
			return '{{Wayback|url=' + m[ 2 ] + ( m[ 1 ] === '*' ? '' : '|date=' + m[ 1 ] ) + '}}';
		}
		return a;
	}

	/**
	 * Where the value of the source field ends, past its last letter: the
	 * source of the first {{Information}}, {{Artwork}}, {{Photograph}},
	 * {{Book}}, {{Art photo}} or {{Musical work}}, the last one given when it
	 * is given twice, as MediaWiki reads it. null when the page has none.
	 */
	function sourceEnd( text ) {
		var found = null;
		templates( text ).some( function ( t ) {
			var parts, pos, i, kv;
			if ( !DESCRIPTION.test( t.name ) ) {
				return false;
			}
			parts = splitTop( t.text.slice( 2, -2 ), '|' );
			pos = t.start + 2 + parts[ 0 ].length + 1;
			for ( i = 1; i < parts.length; i++ ) {
				kv = splitTop( parts[ i ], '=', 2 );
				if ( kv.length === 2 && kv[ 0 ].trim().toLowerCase() === 'source' ) {
					found = { at: pos + parts[ i ].replace( /\s+$/, '' ).length, empty: !kv[ 1 ].trim() };
				}
				pos += parts[ i ].length + 1;
			}
			return !!found;
		} );
		return found;
	}

	/** The text with the copies at the end of its source field, or null. */
	function withArchives( text, list ) {
		var s = sourceEnd( text );
		if ( !s ) {
			return null;
		}
		return text.slice( 0, s.at ) + ( s.empty ? '' : '<br>' ) + list.map( archiveText ).join( ' ' ) + text.slice( s.at );
	}

	/**
	 * What a signature takes off the page besides, as the LicenseReview gadget
	 * does when it signs: {{ArrangedLicenseReview}}, which would keep the page
	 * in the queue, and the agency queue categories written as text.
	 */
	function queueMarks( text ) {
		var out = [];
		named( templates( text ), ARRANGED ).forEach( function ( t ) {
			if ( out.indexOf( t.text ) === -1 ) {
				out.push( t.text );
			}
		} );
		( String( text ).match( NEWS_QUEUE ) || [] ).concat( typedQueue( text ).map( function ( c ) {
			return c.text;
		} ) ).forEach( function ( c ) {
			if ( out.indexOf( c ) === -1 ) {
				out.push( c );
			}
		} );
		return out;
	}

	/** The text without the marks: a line that is nothing else goes whole. */
	function withoutMarks( text, marks ) {
		marks.forEach( function ( m ) {
			text = text.split( '\n' ).filter( function ( line ) {
				return line.trim() !== m;
			} ).join( '\n' ).split( m ).join( '' );
		} );
		return text;
	}

	/** Where a review stands in the text, to compare a reading with another. */
	function placeOf( pend ) {
		return [ pend.tpl.start, pend.tpl.text ].concat( ( pend.extra || [] ).map( function ( t ) {
			return t.start + ' ' + t.text;
		} ) ).join( '\n' );
	}

	/**
	 * The page with its pending review signed. It refuses when the text does
	 * not give that one review, at the place it was read, with the same copies
	 * of it, which is what a page edited since looks like.
	 */
	function signedText( text, pend, o ) {
		var lack, marks, k, now, edits, place, out, opt = {};
		for ( k in o ) {
			if ( Object.prototype.hasOwnProperty.call( o, k ) ) {
				opt[ k ] = o[ k ];
			}
		}
		text = String( text );
		opt.kept = arrangedArchives( text );
		opt.hasSource = !!sourceEnd( text );
		o = opt;
		lack = missing( pend, o );
		if ( lack ) {
			throw new Error( 'missing: ' + lack );
		}
		now = pendingReviews( templates( text ), text ).signable;
		if ( now.length !== 1 || placeOf( now[ 0 ] ) !== placeOf( pend ) ) {
			throw new Error( 'changed' );
		}
		marks = queueMarks( text );
		// From the end of the text, so that each place is still where it was.
		edits = [ { t: now[ 0 ].tpl, by: signedTemplate( pend, o ) } ].concat( ( now[ 0 ].extra || [] ).map( function ( t ) {
			return { t: t, by: '' };
		} ) ).sort( function ( a, b ) {
			return b.t.start - a.t.start;
		} );
		out = text;
		edits.forEach( function ( e ) {
			var from = e.t.start, to = e.t.start + e.t.text.length,
				lineStart = out.lastIndexOf( '\n', from - 1 ) + 1,
				lineEnd = out.indexOf( '\n', to );
			if ( lineEnd === -1 ) {
				lineEnd = out.length;
			}
			// A copy alone on its line goes with its line.
			if ( !e.by && !out.slice( lineStart, from ).trim() && !out.slice( to, lineEnd ).trim() ) {
				from = lineStart;
				to = Math.min( lineEnd + 1, out.length );
			}
			out = out.slice( 0, from ) + e.by + out.slice( to );
		} );
		out = withoutMarks( out, marks );
		place = placeArchives( pend, o );
		if ( place.source.length ) {
			out = withArchives( out, place.source );
			if ( out === null ) {
				throw new Error( 'missing: the source field' );
			}
		}
		return out;
	}

	/* ------------------------------------------------------------ warnings */

	/**
	 * What stops the signature, what the reviewer should look at first, and
	 * what speaks for the file. info: name, text, tpls, pend, links, versions
	 * (newest first, as the API gives them), user, mime, width, height,
	 * embedded (the file's own metadata), and lists (readLists' answer, false
	 * when they could not be read, left out where they are not wanted).
	 */
	function factsFor( info ) {
		var stops = [], warns = [], goods = [], versions = info.versions || [],
			first = versions[ versions.length - 1 ],
			later = [], m, ytId, inatPend;
		if ( versions.some( function ( v ) {
			return v.user === info.user;
		} ) ) {
			stops.push( 'You uploaded this file or a version of it, and a reviewer may not review their own uploads.' );
		}
		if ( DELETION.test( info.text || '' ) ) {
			stops.push( 'A deletion tag or request is on the page; the review waits for its outcome.' );
		}
		if ( info.pend.signable.length > 1 ) {
			stops.push( 'More than one review waits on this page; sign it in the editor.' );
		}
		// Later versions by somebody else, each with its upload comment: a bot
		// rotating a photo is the common case, and its comment says so.
		versions.slice( 0, -1 ).forEach( function ( v ) {
			var said = v.user + ( v.comment ? ' (' + String( v.comment ).slice( 0, 80 ) + ')' : '' );
			if ( first && v.user !== first.user && later.indexOf( said ) === -1 ) {
				later.push( said );
			}
		} );
		if ( later.length ) {
			warns.push( 'Overwritten after the first upload by ' + later.slice( 0, 3 ).join( ', ' ) +
				( later.length > 3 ? ' and ' + ( later.length - 3 ) + ' more' : '' ) +
				': compare the first version with the source.' );
		}
		if ( !info.links.some( function ( l ) {
			return l.kind === 'source';
		} ) ) {
			warns.push( 'The page links to no source.' );
		} else if ( info.links.every( function ( l ) {
			return l.kind !== 'source' || /^https?:\/\/[^\/]+\/?$/.test( l.url );
		} ) ) {
			warns.push( 'The source given is the home page of a site, not the page of the file.' );
		}
		m = RESERVED.exec( info.text || '' );
		if ( m ) {
			warns.push( 'The page says “' + m[ 0 ] + '”.' );
		}
		if ( info.links.some( function ( l ) {
			return /inaturalist\.org/i.test( l.url );
		} ) && Math.max( info.width || 0, info.height || 0 ) > INAT_MAX ) {
			warns.push( 'Larger than iNaturalist keeps photos (' + INAT_MAX + ' px on the long side).' );
		}
		ytId = youTubeId( info.tpls, null );
		if ( ytId && /^image\//.test( info.mime || '' ) && ( info.width || 0 ) > YT_MAX ) {
			warns.push( 'Wider than YouTube serves a video (' + YT_MAX + ' px).' );
		}
		info.pend.signable.forEach( function ( s ) {
			var who = s.kind === 'yt' && val( s.tpl.params, 'reviewer' );
			if ( who ) {
				warns.push( who + ' signed it' + ( val( s.tpl.params, 'date' ) ? ' on ' + val( s.tpl.params, 'date' ) : '' ) +
					' without the video id, so the template still counts it as open; signing puts your name in its place.' );
			}
		} );
		inatPend = info.pend.signable.filter( function ( s ) {
			return s.kind === 'inat';
		} )[ 0 ];
		if ( inatPend ) {
			m = val( inatPend.tpl.params, 'reason' );
			warns.push( 'INaturalistReviewBot could not decide' +
				( val( inatPend.tpl.params, 'reviewdate' ) ? ' on ' + val( inatPend.tpl.params, 'reviewdate' ) : '' ) +
				( m ? ': ' + ( INAT_REASONS[ m.toLowerCase() ] || 'it said “' + m + '”' ) : '' ) + '.' );
			// On 3 December 2026, 113 of the 215 files in "iNaturalist images
			// needing human review" had been rotated after the upload, 112 of
			// them by SteinsplitterBot, and the bot had found no match for every
			// one of them: it compares the current version, not the first.
			if ( /notmatching/i.test( val( inatPend.tpl.params, 'reason' ) ) && versions.slice( 0, -1 ).some( function ( v ) {
				return /rotat/i.test( v.comment || '' );
			} ) ) {
				warns.push( 'A rotation after the upload is a likely reason: the bot compares the current version.' );
			}
			// The twenty sounds in the same category that day had all been
			// left with "notfound".
			if ( isSound( info ) ) {
				warns.push( 'The file is a sound: the bot looked for a photo, and on iNaturalist a sound has a licence of its own, ' +
					'which can differ from the photos’.' );
			}
		}
		named( info.tpls, /^FlickreviewR$/i ).forEach( function ( t ) {
			var status = val( t.params, 'status' );
			if ( status && status !== 'passed' ) {
				warns.push( 'FlickreviewR 2 left it as “' + status + '”' +
					( val( t.params, 'reviewlicense' ) ? ', licence read: ' + val( t.params, 'reviewlicense' ) : '' ) + '.' );
			}
		} );
		named( info.tpls, /^INaturalist ?review$/i ).forEach( function ( t ) {
			if ( ( val( t.params, 'status' ) || val( t.params, '1' ) ).toLowerCase() === 'fail-archive' ) {
				warns.push( 'INaturalistReviewBot read ' + ( val( t.params, 'reviewlicense' ) || 'a licence that is not free' ) +
					' on iNaturalist, and found a copy archived before: pass it only if that copy shows a free licence.' );
			}
		} );
		listFacts( info, stops, goods );
		ytFacts( info, ytId, warns );
		m = agencyIn( creditText( info.tpls ) + '\n' + embeddedValues( info.embedded ).join( '\n' ) );
		if ( m ) {
			warns.push( 'The author or the credit names ' + m + ', a picture agency or stock site, whose pictures are seldom free.' );
		}
		embeddedValues( info.embedded ).some( function ( v ) {
			var r = RESERVED.exec( v );
			if ( r ) {
				warns.push( 'The file’s own metadata says “' + r[ 0 ] + '”.' );
			}
			return !!r;
		} );
		return { stops: stops, warns: warns, goods: goods };
	}

	/**
	 * Who the page says made the file, and whom it credits: the author fields
	 * of its description templates. The description and the source can name
	 * an agency for another reason, as a video about Michael Bloomberg does.
	 */
	function creditText( tpls ) {
		return tpls.filter( function ( t ) {
			return /^(?:Information|Artwork|Photograph|Art photo|Book)$/i.test( t.name );
		} ).map( function ( t ) {
			return [ 'author', 'artist', 'photographer', 'credit', 'credit line' ].map( function ( k ) {
				return val( t.params, k );
			} ).join( '\n' );
		} ).join( '\n' );
	}

	/** The picture agency or stock site a text names, or ''. */
	function agencyIn( text ) {
		var found = '';
		AGENCIES.some( function ( re ) {
			var m = re.exec( String( text || '' ) );
			if ( m ) {
				found = m[ 0 ];
			}
			return !!m;
		} );
		return found;
	}

	/**
	 * The fields of the file's own metadata that say who holds the rights, as
	 * commons-licence-conflicts reads them: a picture agency writes its name
	 * there, and a photographer their terms.
	 */
	function readEmbedded( common ) {
		var wanted = [ 'Copyright', 'Artist', 'Credit', 'UsageTerms' ],
			out = {};
		function flat( v ) {
			if ( v === null || v === undefined ) {
				return '';
			}
			if ( Array.isArray( v ) ) {
				return v.filter( function ( item ) {
					return !( item && item.name === '_type' );
				} ).map( flat ).filter( Boolean ).join( '; ' );
			}
			return typeof v === 'object' ? flat( v.value ) : String( v );
		}
		( common || [] ).forEach( function ( item ) {
			if ( item && wanted.indexOf( item.name ) !== -1 ) {
				out[ item.name ] = flat( item.value );
			}
		} );
		return out;
	}

	function embeddedValues( embedded ) {
		return Object.keys( embedded || {} ).map( function ( k ) {
			return String( embedded[ k ] || '' );
		} ).filter( Boolean );
	}

	/**
	 * The Flickr users and the YouTube channels of the page against the lists
	 * Commons keeps. A listed Flickr user stops the signature, as the
	 * LicenseReview gadget will not pass one, and so does a listed channel,
	 * with the reason the list gives; a trusted channel is said.
	 */
	function listFacts( info, stops, goods ) {
		var lists = info.lists;
		if ( lists === undefined ) {
			return;
		}
		if ( !lists ) {
			// The gadget does not save either when it cannot read them.
			stops.push( 'The lists of questionable Flickr users and YouTube channels could not be read: reload the page.' );
			return;
		}
		flickrUsers( info.text ).some( function ( u ) {
			var hit = lists.flickr[ u.toLowerCase() ];
			if ( hit ) {
				stops.push( 'The Flickr user ' + u + ' is on ' + hit.list + ( hit.why ? ' (' + plainWhy( hit.why ) + ')' : '' ) +
					', and the LicenseReview gadget does not pass their photos.' );
			}
			return !!hit;
		} );
		youTubeChannels( info.text ).forEach( function ( c ) {
			var bad = lists.ytBad[ c ], good = lists.ytTrusted[ c ];
			if ( bad ) {
				stops.push( 'The channel ' + ( bad.name || c ) + ' is on ' + bad.list +
					( bad.why ? ': ' + plainWhy( bad.why ) : '.' ) );
			} else if ( good ) {
				goods.push( 'The channel ' + ( good.name || c ) + ' is on ' + good.list + '.' );
			}
		} );
	}

	/** A reason from a list, as plain text. */
	function plainWhy( s ) {
		return String( s ).replace( /\{\{\s*user\s*\|\s*([^}|]*?)\s*(?:\|[^}]*)?\}\}/gi, 'User:$1' )
			.replace( /\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1' ).replace( /\[https?:\/\/\S+\s+([^\]]*)\]/g, '$1' )
			.replace( /\{\{[^{}]*\}\}|'{2,}|<[^>]*>/g, '' ).replace( /\s+/g, ' ' ).trim().slice( 0, 200 );
	}

	/**
	 * What the name of a YouTube file and the title of its video say, by what
	 * the deletion requests held against such files, and the time in the video
	 * the frame was taken at, which saves looking for it.
	 */
	function ytFacts( info, ytId, warns ) {
		var from = named( info.tpls, /^From YouTube$/i )[ 0 ],
			said = [ info.name || '', youTubeTitle( info.tpls, null ) ].join( ' ' ),
			t = from ? val( from.params, 't' ) : '';
		if ( !ytId ) {
			return;
		}
		YT_HINTS.forEach( function ( h ) {
			if ( h.re.test( said ) ) {
				warns.push( h.says );
			}
		} );
		if ( /^\d+$/.test( t ) ) {
			warns.push( 'The frame is at ' + clock( Number( t ) ) + ' in the video.' );
		}
	}

	/** Seconds as YouTube shows a time: 1:02, or 1:02:03. */
	function clock( n ) {
		var h = Math.floor( n / 3600 ), mi = Math.floor( n % 3600 / 60 ), se = n % 60;
		return ( h ? h + ':' + ( mi < 10 ? '0' : '' ) : '' ) + mi + ':' + ( se < 10 ? '0' : '' ) + se;
	}

	/**
	 * The Flickr users a page names, found as the LicenseReview gadget finds
	 * them before it checks the lists: numeric ids such as 11121189@N04, and
	 * the user in a flickr.com/people/ or /photos/ address. Every one of them
	 * is checked, where the gadget checks the first.
	 */
	function flickrUsers( text ) {
		var out = [];
		function add( u ) {
			if ( u && out.indexOf( u ) === -1 && !/^(?:tags|search|groups|explore|albums|galleries)$/i.test( u ) ) {
				out.push( u );
			}
		}
		text = String( text || '' );
		( text.match( /\b\d{1,11}@N\d{2}\b/g ) || [] ).forEach( add );
		( text.match( /flickr\.com\/(?:people|photos)\/[^\/\s|\]}<>"?#]+/gi ) || [] ).forEach( function ( u ) {
			u = u.replace( /^.*\//, '' );
			try {
				u = decodeURIComponent( u );
			} catch ( e ) {
				// A broken escape is matched as it is written.
			}
			add( u );
		} );
		return out;
	}

	/** The YouTube channel ids a page gives: "UC" and 22 more characters. */
	function youTubeChannels( text ) {
		var out = [];
		( String( text || '' ).match( /\bUC[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/g ) || [] ).forEach( function ( c ) {
			if ( out.indexOf( c ) === -1 ) {
				out.push( c );
			}
		} );
		return out;
	}

	/** "# UCYxRlFDqcWM4y7FfpiAN3KQ (The White House)": the id and the name. */
	function channelLines( text ) {
		var out = [];
		String( text || '' ).replace( /<!--[\s\S]*?-->/g, '' ).split( '\n' ).forEach( function ( line ) {
			var m = /\b(UC[A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])(?:\s*\((.*)\))?/.exec( line );
			if ( m ) {
				out.push( { id: m[ 1 ], name: String( m[ 2 ] || '' ).trim() } );
			}
		} );
		return out;
	}

	/**
	 * The lists, from their wikitext: {{qfi|screen name|alias|numeric id|why}}
	 * rows and one numeric id a line for Flickr, {{qyv|name|channel id|why}}
	 * rows and "# UC… (name)" lines for YouTube. A Flickr user is known by the
	 * alias and the numeric id, which are what an address gives.
	 */
	function readLists( texts ) {
		var out = { flickr: {}, ytBad: {}, ytTrusted: {} };
		function uncommented( k ) {
			return String( texts[ k ] || '' ).replace( /<!--[\s\S]*?-->/g, '' );
		}
		templates( uncommented( 'qfi' ) ).forEach( function ( t ) {
			if ( /^Qfi$/i.test( t.name ) ) {
				[ val( t.params, '2' ), val( t.params, '3' ) ].forEach( function ( v ) {
					if ( v ) {
						out.flickr[ v.toLowerCase() ] = { list: LISTS.qfi, why: val( t.params, '4' ) };
					}
				} );
			}
		} );
		uncommented( 'flickrBad' ).split( '\n' ).forEach( function ( line ) {
			var id = line.trim().toLowerCase();
			if ( /^\d{1,11}@n\d{2}$/.test( id ) && !out.flickr[ id ] ) {
				out.flickr[ id ] = { list: LISTS.flickrBad, why: '' };
			}
		} );
		templates( uncommented( 'qyv' ) ).forEach( function ( t ) {
			var id = val( t.params, '2' );
			if ( /^Qyv$/i.test( t.name ) && /^UC[A-Za-z0-9_-]{22}$/.test( id ) ) {
				out.ytBad[ id ] = { list: LISTS.qyv, name: val( t.params, '1' ), why: val( t.params, '3' ) };
			}
		} );
		channelLines( texts.ytBad ).forEach( function ( c ) {
			out.ytBad[ c.id ] = out.ytBad[ c.id ] || { list: LISTS.ytBad, name: c.name, why: '' };
		} );
		channelLines( texts.ytTrusted ).forEach( function ( c ) {
			out.ytTrusted[ c.id ] = { list: LISTS.ytTrusted, name: c.name };
		} );
		return out;
	}

	/* ------------------------------------------------------------- lookups */

	/**
	 * The observation, the photo and the sound of an iNaturalist file, by the
	 * first link of each kind, as INaturalistReviewBot reads them.
	 * {{iNaturalist}} gives the observation. The sound can also come from the
	 * name of the file: the twenty sounds in the queue on 3 December 2026,
	 * named "iNaturalist observation-… sound-….wav", link only the observation.
	 */
	function iNatIds( tpls, name ) {
		var out = { obs: '', photo: '', sound: '' },
			kinds = { photos: 'photo', observations: 'obs', sounds: 'sound' },
			named = /\bsound-(\d+)\.\w+$/i.exec( name || '' );
		sourceLinks( tpls ).forEach( function ( l ) {
			var m = /inaturalist\.org\/(photos|observations|sounds)\/(\d+)/i.exec( l.url ),
				k = m && kinds[ m[ 1 ].toLowerCase() ];
			if ( k && !out[ k ] ) {
				out[ k ] = m[ 2 ];
			}
		} );
		if ( !out.sound && named ) {
			out.sound = named[ 1 ];
		}
		return out;
	}

	/**
	 * Whether a file is a sound: an audio type, or an Ogg or WebM file with
	 * no picture, which is how the API gives an Ogg Vorbis or Opus sound.
	 */
	function isSound( info ) {
		var mime = String( info && info.mime || '' );
		return /^audio\//.test( mime ) || ( /ogg|webm/.test( mime ) && !( info.width > 0 ) );
	}

	/**
	 * What iNaturalist says of the photo, or with sound true of the sound: its
	 * licence as the review writes it, the observer's login, which
	 * INaturalistReviewBot writes as the author, and the addresses of a photo.
	 * obs is an observation as the API gives it, id the id of the photo or
	 * the sound, or '' when the page gives none, and then an observation of
	 * one photo is that photo, of one sound that sound. A sound has a licence
	 * of its own, so the photos of the observation never answer for it.
	 */
	function iNatFacts( obs, id, sound ) {
		var all = obs && ( sound ? obs.sounds : obs.photos ) || [],
			p = all.filter( function ( x ) {
				return id ? String( x.id ) === String( id ) : all.length === 1;
			} )[ 0 ] || null,
			code = p ? String( p.license_code || '' ).toLowerCase() : '',
			url = p && p.url && !sound ? String( p.url ) : '';
		return {
			found: !!p,
			login: obs && obs.user && INAT_LOGIN.test( obs.user.login || '' ) ? obs.user.login : '',
			code: code,
			licence: INAT_CODES[ code ] || '',
			// The original, as the bot builds it: the size in the address is
			// the only part that changes.
			original: url.replace( /\/square\.(\w+)(?=$|\?)/, '/original.$1' ),
			medium: url.replace( /\/square\.(\w+)(?=$|\?)/, '/medium.$1' )
		};
	}

	/**
	 * The Wayback Machine's answer about a source: the copy's address and day,
	 * and how many days from the upload it is, since the copy the API calls
	 * the closest can be years after the day asked. null when there is none.
	 */
	function waybackFacts( answer, iso ) {
		var c = answer && answer.archived_snapshots && answer.archived_snapshots.closest,
			ts = String( c && c.timestamp || '' ), day;
		if ( !c || !c.available || !/^\d{8}/.test( ts ) ) {
			return null;
		}
		day = ts.slice( 0, 4 ) + '-' + ts.slice( 4, 6 ) + '-' + ts.slice( 6, 8 );
		return {
			url: String( c.url || '' ).replace( /^http:/, 'https:' ),
			day: day,
			days: Math.round( ( Date.parse( day ) - Date.parse( String( iso || '' ).slice( 0, 10 ) ) ) / 864e5 ),
			status: String( c.status || '' )
		};
	}

	/** How far a day is from the upload, in words. */
	function distance( days ) {
		var n = Math.abs( days ),
			u = n < 60 ? [ n, 'day' ] : ( n < 730 ? [ Math.round( n / 30.44 ), 'month' ] : [ Math.round( n / 365.25 ), 'year' ] );
		if ( !days ) {
			return 'the day of the upload';
		}
		return u[ 0 ] + ' ' + u[ 1 ] + ( u[ 0 ] === 1 ? '' : 's' ) + ( days < 0 ? ' before' : ' after' ) + ' the upload';
	}

	/**
	 * What YouTube's Data API says of a video now: whether its licence is
	 * Creative Commons, its channel, and the day it was published. item is one
	 * of videos.list's items, or nothing for a video it does not give, which
	 * is a deleted or private one.
	 */
	function youTubeFacts( item ) {
		var sn = item && item.snippet || {};
		if ( !item ) {
			return null;
		}
		return {
			cc: !!( item.status && item.status.license === 'creativeCommon' ),
			channel: String( sn.channelId || '' ),
			channelTitle: String( sn.channelTitle || '' ),
			published: String( sn.publishedAt || '' ).slice( 0, 10 )
		};
	}

	/**
	 * Whether Commons takes a Flickr licence, by its address, as FlickreviewR 2
	 * reads it: CC BY and CC BY-SA of any version, CC0 and the United States
	 * Government Work pass; the Public Domain Mark and "no known copyright
	 * restrictions" ask for a reason; NC and ND fail, and so does all rights
	 * reserved.
	 */
	function flickrFree( url, id ) {
		url = String( url || '' );
		if ( /\/licenses\/by(?:-sa)?\/\d|\/publicdomain\/zero\/|usa\.gov/.test( url ) || String( id ) === '8' ) {
			return 'yes';
		}
		if ( /\/publicdomain\/mark\/|flickr\.com\/commons\/usage/.test( url ) || /^(?:7|10)$/.test( String( id ) ) ) {
			return 'check';
		}
		return 'no';
	}

	/**
	 * What Flickr says of a photo now: its licence by name, whether Commons
	 * takes it, its owner and the day it was posted. info is getInfo's answer,
	 * licences licenses.getInfo's, by id.
	 */
	function flickrFacts( info, licences ) {
		var p = info && info.stat === 'ok' && info.photo, l;
		if ( !p ) {
			return null;
		}
		l = ( licences || {} )[ String( p.license ) ] || { name: 'licence ' + p.license, url: '' };
		return {
			licence: l.name,
			free: flickrFree( l.url, p.license ),
			owner: p.owner || {},
			posted: p.dates && /^\d+$/.test( String( p.dates.posted ) ) ?
				new Date( Number( p.dates.posted ) * 1000 ).toISOString().slice( 0, 10 ) : ''
		};
	}

	/** The id of the Flickr photo the page links to, or ''. */
	function flickrPhoto( links ) {
		var id = '';
		links.some( function ( l ) {
			var m = l.kind === 'source' && /flickr\.com\/photos\/[^\/]+\/(\d+)/i.exec( l.url );
			id = m ? m[ 1 ] : '';
			return !!id;
		} );
		return id;
	}

	/* --------------------------------------------------------------- notes */

	/**
	 * Notes another check left for the reviewer, from a JSON page of their own:
	 * { "File name.jpg": { "verdict": "pass", "note": "..." } }. A user's JSON
	 * pages can be edited by that user only, so the notes are theirs.
	 */
	function notesFrom( o ) {
		var out = {};
		if ( !o || typeof o !== 'object' ) {
			return out;
		}
		Object.keys( o ).forEach( function ( k ) {
			var v = o[ k ], key = String( k ).replace( /_/g, ' ' ).replace( /^File:/i, '' ).trim();
			if ( typeof v === 'string' ) {
				v = { note: v };
			}
			if ( v && typeof v === 'object' ) {
				out[ key ] = {
					verdict: /^(pass|fail|check)$/.test( v.verdict ) ? v.verdict : 'check',
					note: String( v.note || '' )
				};
			}
		} );
		return out;
	}

	function isQueue( name ) {
		return QUEUE.test( name ) && !NOT_QUEUE.test( name );
	}

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			splitTop: splitTop,
			readParams: readParams,
			val: val,
			templates: templates,
			pendingReviews: pendingReviews,
			reviewedBy: reviewedBy,
			otherPending: otherPending,
			sourceLinks: sourceLinks,
			urlsIn: urlsIn,
			labelFor: labelFor,
			wayback: wayback,
			youTubeId: youTubeId,
			youTubeTitle: youTubeTitle,
			iNatAuthor: iNatAuthor,
			licencesOn: licencesOn,
			licenceLine: licenceLine,
			signedTemplate: signedTemplate,
			signedText: signedText,
			arrangedArchives: arrangedArchives,
			placeArchives: placeArchives,
			archiveText: archiveText,
			sourceEnd: sourceEnd,
			idIn: idIn,
			isBare: isBare,
			queueMarks: queueMarks,
			typedQueue: typedQueue,
			missing: missing,
			licenceKey: licenceKey,
			factsFor: factsFor,
			creditText: creditText,
			agencyIn: agencyIn,
			readEmbedded: readEmbedded,
			plainWhy: plainWhy,
			clock: clock,
			flickrUsers: flickrUsers,
			youTubeChannels: youTubeChannels,
			channelLines: channelLines,
			readLists: readLists,
			iNatIds: iNatIds,
			isSound: isSound,
			iNatFacts: iNatFacts,
			waybackFacts: waybackFacts,
			distance: distance,
			youTubeFacts: youTubeFacts,
			flickrFree: flickrFree,
			flickrFacts: flickrFacts,
			flickrPhoto: flickrPhoto,
			notesFrom: notesFrom,
			isQueue: isQueue,
			INAT_LICENCES: INAT_LICENCES,
			LOOKUP_HOSTS: LOOKUP_HOSTS
		};
		return;
	}

	/* ------------------------------------------------------------------ UI */

	var CSS =
		'.clr-panel{margin:0 0 1em;padding:.75em 1em;border:1px solid var(--border-color-subtle,#c8ccd1);' +
			'border-radius:2px;background:var(--background-color-neutral-subtle,#f8f9fa)}' +
		'.clr-head{display:flex;flex-wrap:wrap;gap:.6em;align-items:center;margin:0 0 .4em}' +
		'.clr-card{display:flex;gap:1em;align-items:flex-start;padding:.8em 0;' +
			'border-top:1px solid var(--border-color-subtle,#c8ccd1)}' +
		'.clr-thumb{flex:0 0 ' + THUMB + 'px;text-align:center}' +
		// A portrait thumbnail is held to a square, so the card is not taller
		// than its text needs.
		'.clr-thumb img{max-width:' + THUMB + 'px;max-height:' + THUMB + 'px;width:auto;height:auto}' +
		'.clr-noprev{display:block;padding:2em 0;color:var(--color-subtle,#54595d)}' +
		'.clr-body{flex:1 1 auto;min-width:0}' +
		'.clr-body p,.clr-body ul{margin:.25em 0}' +
		'.clr-title{font-weight:bold}' +
		// A flex row, because the links are appended with no space between
		// them, so a plain line has nowhere to break and runs off the card.
		'.clr-links{display:flex;flex-wrap:wrap;gap:.2em 1.2em}' +
		'.clr-links a{overflow-wrap:anywhere}' +
		'.clr-links a.clr-opened::after{content:" \\2713"}' +
		'.clr-stop{color:var(--color-destructive,#bf3c2c)}' +
		'.clr-warn{color:var(--color-warning,#886425)}' +
		'.clr-good{color:var(--color-success,#177860)}' +
		'.clr-quiet{color:var(--color-subtle,#54595d)}' +
		'.clr-facts:empty{display:none}' +
		'.clr-other{margin:.6em 0 0}' +
		'.clr-other img{max-width:' + THUMB + 'px;max-height:' + THUMB + 'px;width:auto;height:auto}' +
		'.clr-other figcaption{font-size:.85em;color:var(--color-subtle,#54595d)}' +
		'.clr-settings{display:inline-flex;flex-wrap:wrap;gap:.4em;align-items:center;margin-left:auto}' +
		'.clr-key{width:16em}' +
		'.clr-note{padding:.2em .5em;border-left:3px solid #a2a9b1}' +
		'.clr-note-pass{border-color:#14866d}.clr-note-fail{border-color:#bf3c2c}.clr-note-check{border-color:#ac6600}' +
		'.clr-form{display:flex;flex-wrap:wrap;gap:.5em 1.2em;align-items:center;margin:.6em 0 .2em}' +
		'.clr-field{display:inline-flex;align-items:center;gap:.4em;margin:0}' +
		'.clr-field>span{white-space:nowrap}' +
		'.clr-field select{min-width:0;width:auto}' +
		'.clr-field-wide{flex:1 1 100%}' +
		'.clr-field-wide input{flex:1 1 auto;min-width:10em}' +
		'.clr-login{width:11em}' +
		'.clr-actions{display:flex;flex-wrap:wrap;gap:.5em;margin:.5em 0 .2em}' +
		'.clr-writes{font-size:.85em;color:var(--color-subtle,#54595d);overflow-wrap:anywhere}' +
		'.clr-done{opacity:.65}' +
		'@media (max-width:720px){.clr-card{flex-direction:column}.clr-thumb{flex-basis:auto}}';

	// lists stays undefined until the lists are read, and is false when they
	// could not be.
	var api, user, canSign, notes = {}, lists;

	function today() {
		return new Date().toISOString().slice( 0, 10 );
	}

	function message( type, text ) {
		return $( '<div>' ).addClass( 'cdx-message cdx-message--block cdx-message--' + type )
			.attr( 'role', type === 'error' ? 'alert' : 'status' ).append(
				$( '<span>' ).addClass( 'cdx-message__icon' ),
				$( '<div>' ).addClass( 'cdx-message__content' ).text( text ) );
	}

	function button( text, primary ) {
		return $( '<button>' ).attr( 'type', 'button' ).addClass( 'cdx-button' +
			( primary ? ' cdx-button--action-progressive cdx-button--weight-primary' : '' ) ).text( text );
	}

	/** A control with its label around it, so the two never wrap apart. */
	function field( label, $control, wide ) {
		return $( '<label>' ).addClass( 'clr-field' + ( wide ? ' clr-field-wide' : '' ) )
			.append( $( '<span>' ).text( label ), $control );
	}

	/**
	 * One batch of files with their text and every version of the file. The
	 * query is continued inside itself until the API calls the batch complete,
	 * so that a file with many versions comes with all of them; the
	 * continuation for the next batch comes back with it.
	 */
	function readFiles( query ) {
		var base = $.extend( {
				action: 'query',
				formatversion: 2,
				prop: 'revisions|imageinfo',
				rvprop: 'content|ids|timestamp',
				rvslots: 'main',
				iiprop: 'user|timestamp|comment|size|mime|url|sha1',
				iiurlwidth: THUMB,
				iilimit: 'max'
			}, query ),
			pages = {},
			order = [];
		function step( cont ) {
			return api.get( $.extend( {}, base, cont ) ).then( function ( r ) {
				( r.query && r.query.pages || [] ).forEach( function ( p ) {
					var have = pages[ p.pageid ];
					if ( !have ) {
						pages[ p.pageid ] = p;
						order.push( p.pageid );
						return;
					}
					if ( p.imageinfo ) {
						have.imageinfo = ( have.imageinfo || [] ).concat( p.imageinfo );
					}
					if ( p.revisions && !have.revisions ) {
						have.revisions = p.revisions;
					}
				} );
				if ( r.continue && !r.batchcomplete ) {
					return step( r.continue );
				}
				return {
					pages: order.map( function ( id ) {
						return pages[ id ];
					} ),
					next: r.continue || null
				};
			} );
		}
		return step( {} );
	}

	/**
	 * The licence Commons reads from each page's licence templates, by title,
	 * which knows templates such as {{Fars}} that licencesOn does not. Asked
	 * apart from readFiles, which reads every version of a file: there the API
	 * would work it out once per version.
	 */
	function readLicences( pages ) {
		if ( !pages.length ) {
			return $.Deferred().resolve( pages ).promise();
		}
		return api.get( {
			action: 'query',
			formatversion: 2,
			titles: pages.map( function ( p ) {
				return p.title;
			} ).join( '|' ),
			prop: 'imageinfo',
			iiprop: 'extmetadata|commonmetadata',
			iiextmetadatafilter: 'LicenseShortName',
			iiextmetadatalanguage: 'en',
			iimetadataversion: 'latest'
		} ).then( function ( r ) {
			var by = {}, embedded = {};
			( r.query && r.query.pages || [] ).forEach( function ( p ) {
				var ii = p.imageinfo && p.imageinfo[ 0 ], m = ii && ii.extmetadata;
				if ( m && m.LicenseShortName && m.LicenseShortName.value ) {
					by[ p.title ] = String( m.LicenseShortName.value ).replace( /<[^>]*>/g, '' ).trim();
				}
				embedded[ p.title ] = readEmbedded( ii && ii.commonmetadata );
			} );
			pages.forEach( function ( p ) {
				p.licence = by[ p.title ] || '';
				p.embedded = embedded[ p.title ] || {};
			} );
			return pages;
		}, function () {
			// Without it the card falls back on the template names.
			return pages;
		} );
	}

	/**
	 * The next files of a category, in the order of the category page. That
	 * order comes from sort keys, which {{LicenseReview}} sets, and the API
	 * gives pages by id, so the list is read first and the pages by its ids.
	 */
	function readBatch( cat, cont ) {
		return api.get( $.extend( {
			action: 'query',
			formatversion: 2,
			list: 'categorymembers',
			cmtitle: cat,
			cmtype: 'file',
			// The time a file came into the queue, to tell how long a bot
			// has left it there.
			cmprop: 'ids|timestamp',
			cmlimit: BATCH
		}, cont ) ).then( function ( r ) {
			var members = r.query && r.query.categorymembers || [],
				ids = members.map( function ( m ) {
					return m.pageid;
				} ),
				since = {},
				next = r.continue || null;
			members.forEach( function ( m ) {
				since[ m.pageid ] = m.timestamp;
			} );
			if ( !ids.length ) {
				return { pages: [], next: next };
			}
			return readFiles( { pageids: ids.join( '|' ) } ).then( function ( f ) {
				return readLicences( f.pages );
			} ).then( function ( pages ) {
				pages.sort( function ( a, b ) {
					return ids.indexOf( a.pageid ) - ids.indexOf( b.pageid );
				} );
				pages.forEach( function ( p ) {
					p.since = since[ p.pageid ] || '';
				} );
				return { pages: pages, next: next };
			} );
		} );
	}

	function readNotes() {
		return api.get( {
			action: 'query',
			formatversion: 2,
			prop: 'revisions',
			rvprop: 'content',
			rvslots: 'main',
			titles: 'User:' + user + '/licence-review-notes.json'
		} ).then( function ( r ) {
			var p = r.query.pages[ 0 ];
			if ( p.missing || !p.revisions ) {
				return {};
			}
			try {
				return notesFrom( JSON.parse( p.revisions[ 0 ].slots.main.content ) );
			} catch ( e ) {
				return {};
			}
		}, function () {
			return {};
		} );
	}

	/** The lists of LISTS, read once per page. */
	function readListPages() {
		var keys = Object.keys( LISTS );
		return api.get( {
			action: 'query',
			formatversion: 2,
			prop: 'revisions',
			rvprop: 'content',
			rvslots: 'main',
			titles: keys.map( function ( k ) {
				return LISTS[ k ];
			} ).join( '|' )
		} ).then( function ( r ) {
			var texts = {};
			( r.query && r.query.pages || [] ).forEach( function ( p ) {
				keys.forEach( function ( k ) {
					if ( LISTS[ k ] === p.title && p.revisions ) {
						texts[ k ] = p.revisions[ 0 ].slots.main.content;
					}
				} );
			} );
			return readLists( texts );
		}, function () {
			return false;
		} );
	}

	/**
	 * The card of one file. It says what kind of card it is in data-state,
	 * "sign", "editor", "bot" or "done", and in data-open whether a review
	 * waits on the page at all. Its data, under "clr", holds what the lookups
	 * need and the ways they add to the card.
	 */
	function card( page ) {
		var title = page.title,
			name = title.replace( /^File:/, '' ),
			rev = page.revisions && page.revisions[ 0 ],
			text = rev ? rev.slots.main.content : '',
			versions = page.imageinfo || [],
			latest = versions[ 0 ] || {},
			first = versions[ versions.length - 1 ] || {},
			tpls = templates( text ),
			pend = pendingReviews( tpls, text ),
			links = sourceLinks( tpls ),
			facts = factsFor( {
				name: name, text: text, tpls: tpls, pend: pend, links: links, versions: versions, user: user,
				mime: latest.mime, width: latest.width, height: latest.height, embedded: page.embedded,
				lists: lists || false
			} ),
			one = pend.signable.length === 1 ? pend.signable[ 0 ] : null,
			other = otherPending( tpls ),
			// The button unlocks when a link of the card is opened, so a page
			// with no link is reviewed in the editor.
			// A YouTube review with no video id on the page has nothing the card
			// can name, and no field to type it in: the editor.
			noId = !!one && one.kind === 'yt' && !youTubeId( tpls, one ),
			signable = !!one && !facts.stops.length && canSign && links.length > 0 && !noId,
			reviewed = reviewedBy( tpls ),
			arranged = named( tpls, ARRANGED ).length > 0,
			marks = queueMarks( text ),
			kept = arrangedArchives( text ),
			hasSource = !!sourceEnd( text ),
			// "sign": this card signs it; "editor": a review waits that the
			// gadget in the editor handles, or the page has no template to sign;
			// "bot": its bot has not read it yet; "done": somebody signed it.
			state = signable ? 'sign' : ( pend.signable.length || other.length ? 'editor' :
				( pend.botWaits.length ? 'bot' : ( reviewed ? 'done' : 'editor' ) ) ),
			opened = false,
			// What a lookup found that stops the signature.
			late = [],
			$card = $( '<div>' ).addClass( 'clr-card' ).attr( 'data-state', state )
				.attr( 'data-open', pend.signable.length || other.length ? '1' : '0' ),
			$thumb = $( '<div>' ).addClass( 'clr-thumb' ),
			$body = $( '<div>' ).addClass( 'clr-body' ),
			$facts = $( '<ul>' ).addClass( 'clr-facts' ),
			$result = $( '<div>' ),
			$sign, $site, $licence, $author, $writes, $fields, listId, firstSite, onPage, waited,
			note = notes[ name ],
			archives = [],
			hooks;

		function opts() {
			return {
				user: user,
				date: today(),
				site: $site ? $site.val() : '',
				id: youTubeId( tpls, one ),
				title: youTubeTitle( tpls, one ),
				licence: $licence ? $licence.val() : '',
				author: $author ? $author.val() : '',
				onPage: one && one.kind === 'inat' ? licencesOn( tpls ) : undefined,
				kept: kept,
				hasSource: hasSource
			};
		}
		function refresh() {
			var o, lack, moved, off;
			if ( !$sign ) {
				return;
			}
			o = opts();
			lack = missing( one, o );
			moved = placeArchives( one, o ).source;
			// A copy of the review given nothing goes, and is said with the rest.
			off = ( one.extra || [] ).map( function ( t ) {
				return t.text;
			} ).concat( marks );
			// The wikitext in <code>: in the panel's small type a pipe reads as
			// an "l", as in "{{LicenseReviewlsite=".
			$writes.empty();
			if ( lack ) {
				$writes.text( 'Needs ' + lack + '.' );
			} else {
				$writes.append( 'Writes ', wikitext( signedTemplate( one, o ) ) );
				if ( moved.length ) {
					$writes.append( ', adds ', wikitext( moved.map( archiveText ).join( ' ' ) ), ' to the source' );
				}
				off.forEach( function ( t, i ) {
					$writes.append( i ? ' and ' : ', and takes off ', wikitext( t ) );
				} );
			}
			$sign.prop( 'disabled', !opened || !!lack || late.length > 0 );
			$sign.attr( 'title', late.length ? late[ 0 ] : ( !opened ? 'Open the source or its archived copy first' : '' ) );
		}
		function link( l ) {
			return $( '<a>' ).attr( { href: l.url, target: '_blank', rel: 'noopener noreferrer', title: l.title || null } )
				.text( l.label ).on( 'click auxclick', function () {
					$( this ).addClass( 'clr-opened' );
					opened = true;
					refresh();
				} );
		}
		function fact( cls, s ) {
			$facts.append( $( '<li>' ).addClass( cls ).text( s ) );
		}
		function wikitext( s ) {
			return $( '<code>' ).text( s );
		}

		$card.append( $thumb.append(
			$( '<a>' ).attr( { href: mw.util.getUrl( title ), target: '_blank' } ).append(
				latest.thumburl ? $( '<img>' ).attr( { src: latest.thumburl, alt: name, loading: 'lazy' } ) :
					$( '<span>' ).addClass( 'clr-noprev' ).text( latest.mime || 'No preview' ) ) ), $body );

		$body.append(
			$( '<p>' ).addClass( 'clr-title' ).append( $( '<a>' ).attr( { href: mw.util.getUrl( title ), target: '_blank' } ).text( name ) ),
			$( '<p>' ).text( 'Uploaded by ' + ( first.user || '?' ) + ' on ' + String( first.timestamp || '' ).slice( 0, 10 ) +
				( latest.width ? ', ' + latest.width + ' × ' + latest.height + ' px' : '' ) + '.' ),
			$( '<p>' ).text( 'Licence on the page: ' + licenceLine( page.licence, licencesOn( tpls ) ) + '.' )
		);
		if ( links.length || versions.length > 1 ) {
			$body.append( $( '<p>' ).addClass( 'clr-links' ).append(
				links.map( link ),
				links.filter( function ( l ) {
					return l.kind === 'source';
				} ).slice( 0, 2 ).map( function ( l ) {
					var $a = link( { url: wayback( l.url, first.timestamp ), label: 'Archived: ' + l.label,
						title: 'The Wayback Machine’s copy nearest the upload, ' + String( first.timestamp || '' ).slice( 0, 10 ) } );
					archives.push( { url: l.url, label: l.label, $link: $a } );
					return $a;
				} ),
				// The file as the uploader took it from the source, to compare
				// with it. It is not the source, so it does not unlock the button.
				versions.length > 1 && first.url ? $( '<a>' ).attr( { href: first.url, target: '_blank', rel: 'noopener' } )
					.text( 'First version (' + String( first.timestamp || '' ).slice( 0, 10 ) + ')' ) : ''
			) );
		}
		if ( note ) {
			$body.append( $( '<p>' ).addClass( 'clr-note clr-note-' + note.verdict )
				.text( 'Note (' + note.verdict + '): ' + note.note ) );
		}
		$body.append( $facts );
		facts.stops.forEach( function ( s ) {
			fact( 'clr-stop', s );
		} );
		facts.warns.forEach( function ( s ) {
			fact( 'clr-warn', s );
		} );
		facts.goods.forEach( function ( s ) {
			fact( 'clr-good', s );
		} );
		if ( state === 'bot' ) {
			waited = page.since ? Math.floor( ( Date.now() - Date.parse( page.since ) ) / 864e5 ) : 0;
			$body.append( $( '<p>' ).text( 'Waiting for ' + pend.botWaits[ 0 ] + ', which signs it by itself' +
				( page.since ? ', since ' + page.since.slice( 0, 10 ) : '' ) + '.' +
				( waited > BOT_DAYS ? ' That is longer than it takes: if it has stopped, the review can be done in the editor.' : '' ) ) );
		} else if ( !pend.signable.length && other.length ) {
			$body.append( $( '<p>' ).text( 'The open review is in {{' + other[ 0 ] + '}}, to be passed or failed in the editor.' ) );
		} else if ( state === 'done' ) {
			// {{ArrangedLicenseReview}} files the page in the queue whatever the
			// review says, and its bot took it off after a review.
			// So does a queue category written by hand, which nothing takes off.
			$body.append( $( '<p>' ).text( 'Reviewed by ' + ( reviewed.who || '?' ) +
				( reviewed.date ? ' on ' + reviewed.date : '' ) + '.' +
				( arranged ? ' Only {{ArrangedLicenseReview}} keeps it in the queue.' :
					( typedQueue( text ).length ? ' Only ' + typedQueue( text )[ 0 ].text +
						', written on the page, keeps it in the queue: it can go in the editor.' : '' ) ) ) );
		} else if ( !pend.signable.length ) {
			$body.append( $( '<p>' ).text( arranged ?
				'{{ArrangedLicenseReview}} asks for a review, and there is no review template to sign.' :
				'There is no review template on the page to sign.' ) );
		}

		// The buttons of a card, in one row under its fields.
		function actions( $first ) {
			return $( '<div>' ).addClass( 'clr-actions' ).append( $first || '',
				$( '<a>' ).addClass( 'cdx-button cdx-button--fake-button cdx-button--fake-button--enabled' )
					.attr( { href: mw.util.getUrl( title, { action: 'edit' } ), target: '_blank' } ).text( 'Open in the editor' ),
				button( 'Skip' ).on( 'click', function () {
					$card.slideUp( 150 );
				} ) );
		}

		if ( signable ) {
			$writes = $( '<div>' ).addClass( 'clr-writes' );
			$sign = button( 'Sign review', true ).on( 'click', sign );
			$fields = $( '<div>' ).addClass( 'clr-form' );
			if ( one.kind !== 'yt' ) {
				listId = 'clr-sites-' + page.pageid;
				firstSite = links.filter( function ( l ) {
					return one.kind !== 'inat' || /inaturalist\.org/i.test( l.url );
				} )[ 0 ];
				$site = $( '<input>' ).attr( { type: 'text', list: listId } )
					.addClass( 'cdx-text-input__input' ).val( firstSite ? firstSite.url : '' ).on( 'input', refresh );
				$fields.append( field( one.kind === 'inat' ? 'iNaturalist page' : 'Read on', $site, true ),
					$( '<datalist>' ).attr( 'id', listId ).append( links.map( function ( l ) {
						return $( '<option>' ).val( l.url );
					} ) ) );
			}
			if ( one.kind === 'inat' ) {
				onPage = licencesOn( tpls ).map( licenceKey );
				$licence = $( '<select>' ).addClass( 'cdx-select' ).append(
					$( '<option>' ).val( '' ).text( 'choose…' ),
					INAT_LICENCES.map( function ( l ) {
						return $( '<option>' ).val( l.value ).text( l.label );
					} ) ).on( 'change', refresh );
				INAT_LICENCES.forEach( function ( l ) {
					if ( onPage.indexOf( licenceKey( l.value ) ) !== -1 ) {
						$licence.val( l.value );
					}
				} );
				$author = $( '<input>' ).attr( { type: 'text', placeholder: 'optional' } )
					.addClass( 'cdx-text-input__input clr-login' ).val( iNatAuthor( tpls, one ) ).on( 'input', refresh );
				$fields.append( field( 'Licence on iNaturalist', $licence ), field( 'Author’s login', $author ) );
			}
			$body.append( $fields.children().length ? $fields : '', actions( $sign ), $writes );
			refresh();
		} else {
			$body.append( actions() );
			if ( one && !canSign && !facts.stops.length ) {
				$body.append( $( '<p>' ).text( 'Only licence reviewers and administrators sign reviews.' ) );
			} else if ( noId && !facts.stops.length ) {
				$body.append( $( '<p>' ).text( 'The page gives no id of the video for the review to name: sign it in the editor.' ) );
			}
		}
		$body.append( $result );

		// What the lookups need, and how they add to the card.
		hooks = {
			asked: false,
			inat: iNatIds( tpls, name ),
			sound: isSound( latest ),
			ytId: youTubeId( tpls, one ),
			flickr: flickrPhoto( links ),
			// The bytes are compared for the reviews that wait for a person,
			// and only for a picture: a WebM made of a photo never matches it.
			hashes: one && one.kind === 'inat' && /^image\//.test( latest.mime || '' ) ? versions.map( function ( v ) {
				return v.sha1;
			} ) : null,
			uploaded: String( first.timestamp || '' ),
			archives: archives,
			good: function ( s ) {
				fact( 'clr-good', s );
			},
			warn: function ( s ) {
				fact( 'clr-warn', s );
			},
			stop: function ( s ) {
				fact( 'clr-stop', s );
				late.push( s );
				refresh();
			},
			failed: function ( what ) {
				fact( 'clr-quiet', 'No answer from ' + what + '.' );
			},
			fill: function ( licence, login ) {
				if ( $licence && licence ) {
					$licence.val( licence );
				}
				if ( $author && login && !$author.val() ) {
					$author.val( login );
				}
				refresh();
			},
			thumb: function ( url, label ) {
				$thumb.append( $( '<figure>' ).addClass( 'clr-other' ).append(
					$( '<img>' ).attr( { src: outside( url ), alt: label, loading: 'lazy', referrerpolicy: 'no-referrer' } ),
					$( '<figcaption>' ).text( label ) ) );
			},
			// A channel or an owner the page does not give, which only the
			// lookup told: the page's own were checked with the rest.
			channel: function ( id, channelTitle ) {
				var bad = lists && lists.ytBad[ id ], good = lists && lists.ytTrusted[ id ];
				if ( youTubeChannels( text ).indexOf( id ) !== -1 ) {
					return;
				}
				if ( bad ) {
					hooks.stop( 'The channel ' + ( channelTitle || bad.name || id ) + ' is on ' + bad.list +
						( bad.why ? ': ' + plainWhy( bad.why ) : '.' ) );
				} else if ( good ) {
					hooks.good( 'The channel ' + ( channelTitle || good.name || id ) + ' is on ' + good.list + '.' );
				}
			},
			owner: function ( owner ) {
				var given = flickrUsers( text ).map( function ( u ) {
					return u.toLowerCase();
				} );
				[ owner.nsid, owner.path_alias ].some( function ( u ) {
					var hit = u && lists && lists.flickr[ String( u ).toLowerCase() ];
					if ( hit && given.indexOf( String( u ).toLowerCase() ) === -1 ) {
						hooks.stop( 'The Flickr user ' + u + ' is on ' + hit.list + ( hit.why ? ' (' + plainWhy( hit.why ) + ')' : '' ) +
							', and the LicenseReview gadget does not pass their photos.' );
					}
					return !!hit;
				} );
			},
			archived: function ( a, f ) {
				a.$link.attr( { href: f.url, title: 'The Wayback Machine’s copy closest to the upload' } )
					.text( 'Archived ' + f.day + ', ' + distance( f.days ) +
						( f.status && f.status !== '200' ? ' (answered ' + f.status + ')' : '' ) + ': ' + a.label );
			},
			notArchived: function ( a ) {
				// Saving a copy is not evidence of the licence at the upload, so
				// the link that asks for one does not unlock the button.
				a.$link.replaceWith( $( '<a>' ).attr( { href: 'https://web.archive.org/save/' + a.url, target: '_blank',
					rel: 'noopener noreferrer' } ).text( 'Not archived: save ' + a.label ) );
			}
		};
		$card.data( 'clr', hooks );

		function sign() {
			var o = opts(), newText;
			try {
				newText = signedText( text, one, o );
			} catch ( e ) {
				$result.empty().append( message( 'error', /^missing: /.test( e.message ) ?
					'Needs ' + e.message.replace( /^missing: /, '' ) + '.' :
					'The review is not on the page as it was read. Open the page in the editor.' ) );
				return;
			}
			$sign.prop( 'disabled', true );
			api.postWithEditToken( {
				action: 'edit',
				formatversion: 2,
				pageid: page.pageid,
				text: newText,
				baserevid: rev.revid,
				basetimestamp: rev.timestamp,
				nocreate: 1,
				assert: 'user',
				// As the LicenseReview gadget marks a pass.
				minor: 1,
				watchlist: 'nochange',
				summary: SUMMARY
			} ).then( function ( r ) {
				if ( !r.edit || r.edit.result !== 'Success' ) {
					throw new Error( 'no success' );
				}
				$card.addClass( 'clr-done' ).attr( 'data-state', 'signed' );
				$card.find( 'input,select,button' ).prop( 'disabled', true );
				$result.empty().append( message( 'success', 'Signed.' ).find( '.cdx-message__content' ).append( ' ',
					$( '<a>' ).attr( { href: mw.util.getUrl( title, { diff: r.edit.newrevid } ), target: '_blank' } ).text( 'See the edit' ) ).end() );
			} ).then( null, function ( code ) {
				$sign.prop( 'disabled', false );
				$result.empty().append( message( 'error', code === 'editconflict' ?
					'Somebody edited the page after it was read. Reload to see it again.' :
					'Not saved (' + ( code && code.message || code || 'no answer' ) + ').' ) );
			} );
		}
		return $card;
	}

	/* -------------------------------------------------------------- lookups */

	var FLICKR_API = 'https://api.flickr.com/services/rest/',
		flickrNames = null;

	function lookupsOn() {
		return mw.storage.get( STORE.on ) === '1';
	}

	/** An address outside Wikimedia: given only while the lookups are on, and for their hosts. */
	function outside( url ) {
		var host = /^https:\/\/([^\/?#]+)/.exec( String( url || '' ) );
		return lookupsOn() && host && LOOKUP_HOSTS.indexOf( host[ 1 ] ) !== -1 ? url : '';
	}

	/**
	 * The one place a request leaves Wikimedia: only while the lookups are on,
	 * only to LOOKUP_HOSTS, and with no cookies and no referrer, so a service
	 * learns which source it is asked about and not which page asks. as is
	 * 'json', 'buffer', or 'none' when the answer's status is all that counts.
	 */
	function lookup( url, as ) {
		if ( !outside( url ) ) {
			return Promise.reject( new Error( 'not allowed' ) );
		}
		return fetch( url, { credentials: 'omit', referrerPolicy: 'no-referrer' } ).then( function ( r ) {
			var body = as === 'none' ? Promise.resolve( null ) : ( as === 'buffer' ? r.arrayBuffer() : r.json() );
			return body.then( function ( b ) {
				return { ok: r.ok, status: r.status, body: b };
			}, function () {
				return { ok: false, status: r.status, body: null };
			} );
		} );
	}

	function unique( a ) {
		return a.filter( function ( x, i ) {
			return a.indexOf( x ) === i;
		} );
	}

	function chunks( a, n ) {
		var out = [], i;
		for ( i = 0; i < a.length; i += n ) {
			out.push( a.slice( i, i + n ) );
		}
		return out;
	}

	/** Runs the jobs, at most n at a time. */
	function queue( jobs, n ) {
		var next = 0, i;
		function run() {
			if ( next < jobs.length ) {
				jobs[ next++ ]().then( run, run );
			}
		}
		for ( i = 0; i < n; i++ ) {
			run();
		}
	}

	/**
	 * Which version of the file the picture at the address is, byte for byte:
	 * its place in hashes, newest first, or -1. INaturalistReviewBot tries
	 * "jpg" when "jpeg" fails, and so does this.
	 */
	function sameBytes( url, hashes ) {
		var other = /\.jpeg$/.test( url ) ? url.replace( /\.jpeg$/, '.jpg' ) :
			( /\.jpg$/.test( url ) ? url.replace( /\.jpg$/, '.jpeg' ) : '' );
		return lookup( url, 'buffer' ).then( function ( r ) {
			return r.ok || !other ? r : lookup( other, 'buffer' );
		} ).then( function ( r ) {
			if ( !r.ok ) {
				throw new Error( String( r.status ) );
			}
			return crypto.subtle.digest( 'SHA-1', r.body );
		} ).then( function ( d ) {
			return hashes.indexOf( Array.prototype.map.call( new Uint8Array( d ), function ( b ) {
				return ( b < 16 ? '0' : '' ) + b.toString( 16 );
			} ).join( '' ) );
		} );
	}

	/** What iNaturalist says of the photo or the sound of one card. */
	function iNatCard( h, obs ) {
		var what = h.sound ? 'sound' : 'photo',
			id = h.sound ? h.inat.sound : h.inat.photo,
			f = iNatFacts( obs, id, h.sound ),
			n = obs ? ( ( h.sound ? obs.sounds : obs.photos ) || [] ).length : 0,
			label = INAT_LICENCES.filter( function ( l ) {
				return l.value === f.licence;
			} ).map( function ( l ) {
				return l.label;
			} )[ 0 ];
		if ( !obs ) {
			h.warn( 'iNaturalist does not show observation ' + h.inat.obs + ' now: it was deleted or hidden.' );
			return;
		}
		if ( !f.found ) {
			h.warn( 'Observation ' + h.inat.obs + ( id ? ' has no ' + what + ' ' + id + ' now.' :
				( n ? ' has ' + n + ' ' + what + 's: open it to see which one this is.' : ' has no ' + what + ' now.' ) ) );
			return;
		}
		if ( label ) {
			h.good( 'iNaturalist gives the ' + what + ' ' + label + ' now' + ( f.login ? '; the observer is ' + f.login : '' ) + '.' );
			h.fill( f.licence, f.login );
		} else {
			h.warn( 'iNaturalist gives the ' + what + ' ' + ( f.code ? f.code.toUpperCase() : 'no licence' ) +
				' now: pass it only on a copy archived when it was free.' );
		}
		if ( f.medium ) {
			h.thumb( f.medium, 'On iNaturalist' );
		}
		if ( h.hashes && f.original ) {
			sameBytes( f.original, h.hashes ).then( function ( at ) {
				var n = h.hashes.length;
				if ( at === -1 ) {
					h.warn( 'No version of the file is the photo on iNaturalist byte for byte: compare the two pictures.' );
				} else {
					h.good( ( at === n - 1 ? ( n > 1 ? 'The first version' : 'The file' ) : 'A later version' ) +
						' is the photo on iNaturalist, byte for byte.' );
				}
			}, function () {
				h.failed( 'iNaturalist’s store of photos' );
			} );
		}
	}

	/**
	 * iNaturalist, one request for the observations of a batch: the licence of
	 * each photo, its observer, and for a review that waits for a person, the
	 * photo compared with the file byte for byte.
	 */
	function askINat( hooks ) {
		var want = hooks.filter( function ( h ) {
				return h.inat.obs;
			} ),
			ids = unique( want.map( function ( h ) {
				return h.inat.obs;
			} ) );
		if ( !ids.length ) {
			return;
		}
		lookup( 'https://api.inaturalist.org/v1/observations?per_page=200&id=' + ids.join( ',' ), 'json' ).then( function ( r ) {
			var by = {};
			if ( !r.ok || !r.body ) {
				throw new Error( String( r.status ) );
			}
			( r.body.results || [] ).forEach( function ( o ) {
				by[ o.id ] = o;
			} );
			want.forEach( function ( h ) {
				iNatCard( h, by[ h.inat.obs ] );
			} );
		} ).then( null, function () {
			want.forEach( function ( h ) {
				h.failed( 'iNaturalist' );
			} );
		} );
	}

	/**
	 * YouTube: the picture it shows for each video, which it no longer has for
	 * a deleted or private one, and with a key of the reviewer's, the Data
	 * API's word on the licence and the channel, fifty videos a request.
	 */
	function askYouTube( hooks ) {
		var want = hooks.filter( function ( h ) {
				return h.ytId;
			} ),
			key = mw.storage.get( STORE.youtube ) || '';
		want.forEach( function ( h ) {
			var pic = 'https://i.ytimg.com/vi/' + h.ytId + '/mqdefault.jpg';
			lookup( pic, 'none' ).then( function ( r ) {
				if ( r.ok ) {
					h.thumb( pic, 'On YouTube' );
				} else if ( r.status === 404 ) {
					h.warn( 'YouTube shows no picture for this video now: it was most likely deleted or made private, ' +
						'and then only an archived copy shows its licence.' );
				}
			}, function () {
				h.failed( 'YouTube’s pictures' );
			} );
		} );
		if ( !key ) {
			return;
		}
		chunks( unique( want.map( function ( h ) {
			return h.ytId;
		} ) ), 50 ).forEach( function ( part ) {
			var mine = want.filter( function ( h ) {
				return part.indexOf( h.ytId ) !== -1;
			} );
			lookup( 'https://www.googleapis.com/youtube/v3/videos?part=snippet,status&id=' + part.join( ',' ) +
				'&key=' + encodeURIComponent( key ), 'json' ).then( function ( r ) {
				var by = {};
				if ( !r.ok || !r.body ) {
					throw new Error( String( r.body && r.body.error && r.body.error.message || r.status ) );
				}
				( r.body.items || [] ).forEach( function ( it ) {
					by[ it.id ] = it;
				} );
				mine.forEach( function ( h ) {
					var f = youTubeFacts( by[ h.ytId ] );
					if ( !f ) {
						h.warn( 'YouTube’s Data API does not give this video now: it was deleted or made private.' );
					} else if ( f.cc ) {
						h.good( 'YouTube gives the video a Creative Commons licence now, on ' + ( f.channelTitle || f.channel ) +
							( f.published ? ', published ' + f.published : '' ) + '.' );
					} else {
						h.warn( 'YouTube gives the video its standard licence now: pass it only on a copy archived when it was ' +
							'Creative Commons.' );
					}
					if ( f && f.channel ) {
						h.channel( f.channel, f.channelTitle );
					}
				} );
			} ).then( null, function ( e ) {
				mine.forEach( function ( h ) {
					h.failed( 'YouTube’s Data API (' + ( e && e.message || 'no answer' ) + ')' );
				} );
			} );
		} );
	}

	/**
	 * The Wayback Machine: for the first two sources of each card, the copy it
	 * keeps closest to the day of the upload, three requests at a time.
	 */
	function askWayback( hooks ) {
		var jobs = [];
		hooks.forEach( function ( h ) {
			h.archives.forEach( function ( a ) {
				jobs.push( function () {
					return lookup( 'https://archive.org/wayback/available?url=' + encodeURIComponent( a.url ) +
						'&timestamp=' + h.uploaded.replace( /\D/g, '' ).slice( 0, 14 ), 'json' ).then( function ( r ) {
						var f = r.ok && waybackFacts( r.body, h.uploaded );
						if ( f ) {
							h.archived( a, f );
						} else if ( r.ok ) {
							h.notArchived( a );
						} else {
							h.failed( 'the Wayback Machine' );
						}
					}, function () {
						h.failed( 'the Wayback Machine' );
					} );
				} );
			} );
		} );
		queue( jobs, 3 );
	}

	/** Flickr's licences by id, asked once a page. */
	function flickrLicences( key ) {
		if ( !flickrNames ) {
			flickrNames = lookup( FLICKR_API + '?method=flickr.photos.licenses.getInfo&format=json&nojsoncallback=1&api_key=' +
				encodeURIComponent( key ), 'json' ).then( function ( r ) {
				var by = {};
				if ( !r.ok || !r.body || r.body.stat !== 'ok' ) {
					flickrNames = null;
					throw new Error( String( r.body && r.body.message || r.status ) );
				}
				( r.body.licenses && r.body.licenses.license || [] ).forEach( function ( l ) {
					by[ String( l.id ) ] = { name: l.name, url: l.url };
				} );
				return by;
			} );
		}
		return flickrNames;
	}

	/**
	 * Flickr, with a key of the reviewer's: the licence of each photo now, its
	 * owner against the lists, and the day it was posted.
	 */
	function askFlickr( hooks ) {
		var key = mw.storage.get( STORE.flickr ) || '',
			want = hooks.filter( function ( h ) {
				return h.flickr;
			} );
		if ( !key || !want.length ) {
			return;
		}
		flickrLicences( key ).then( function ( licences ) {
			queue( want.map( function ( h ) {
				return function () {
					return lookup( FLICKR_API + '?method=flickr.photos.getInfo&format=json&nojsoncallback=1&api_key=' +
						encodeURIComponent( key ) + '&photo_id=' + h.flickr, 'json' ).then( function ( r ) {
						var f = r.ok && flickrFacts( r.body, licences );
						if ( !f ) {
							// Flickr's code 1 is "Photo not found".
							if ( r.body && r.body.stat === 'fail' && Number( r.body.code ) === 1 ) {
								h.warn( 'Flickr does not show this photo now: it was deleted or made private.' );
							} else {
								h.failed( 'Flickr' + ( r.body && r.body.message ? ' (' + r.body.message + ')' : '' ) );
							}
							return;
						}
						if ( f.free === 'yes' ) {
							h.good( 'Flickr gives the photo “' + f.licence + '” now' + ( f.posted ? '; it was posted on ' + f.posted : '' ) + '.' );
						} else if ( f.free === 'check' ) {
							h.warn( 'Flickr gives the photo “' + f.licence + '” now, which needs a reason on the page why it is free.' );
						} else {
							h.warn( 'Flickr gives the photo “' + f.licence + '” now, which Commons does not take: pass it only on a ' +
								'copy archived when it was free.' );
						}
						h.owner( f.owner );
					}, function () {
						h.failed( 'Flickr' );
					} );
				};
			} ), 2 );
		}, function ( e ) {
			want.forEach( function ( h ) {
				h.failed( 'Flickr (' + ( e && e.message || 'no answer' ) + ')' );
			} );
		} );
	}

	/**
	 * Asks the services about the sources of the cards not asked yet, and adds
	 * what they say to each card. Nothing is asked while the lookups are off.
	 */
	function enrich( $cards ) {
		var hooks = $cards.map( function () {
			return $( this ).data( 'clr' );
		} ).get().filter( function ( h ) {
			return h && !h.asked;
		} );
		if ( !lookupsOn() || !hooks.length ) {
			return;
		}
		hooks.forEach( function ( h ) {
			h.asked = true;
		} );
		askINat( hooks );
		askYouTube( hooks );
		askWayback( hooks );
		askFlickr( hooks );
	}

	/** A key of the reviewer's, kept in this browser only. */
	function keyField( label, key ) {
		return $( '<input>' ).attr( { type: 'text', placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false' } )
			.addClass( 'cdx-text-input__input clr-key' ).val( mw.storage.get( key ) || '' ).on( 'change', function () {
				var v = this.value.trim();
				if ( v ) {
					mw.storage.set( key, v );
				} else {
					mw.storage.remove( key );
				}
			} );
	}

	/**
	 * The switch of the lookups, and the keys, in this browser. Turning it on
	 * asks about the cards already shown.
	 */
	function settings() {
		var $keys = $( '<span>' ).append( keyField( 'YouTube Data API key', STORE.youtube ),
				keyField( 'Flickr API key', STORE.flickr ) ).toggle( lookupsOn() ),
			$box = $( '<input>' ).attr( 'type', 'checkbox' ).prop( 'checked', lookupsOn() ).on( 'change', function () {
				mw.storage.set( STORE.on, this.checked ? '1' : '0' );
				$keys.toggle( this.checked );
				if ( this.checked ) {
					enrich( $( '.clr-card' ) );
				}
			} );
		return $( '<span>' ).addClass( 'clr-settings' ).append(
			$( '<label>' ).attr( 'title', 'Asks iNaturalist, the Internet Archive and YouTube, and with your keys YouTube’s Data API ' +
				'and Flickr, about the source of each card. They are sent the address or the id of the source, with no cookie ' +
				'and no referrer; like any site, they see your IP address.' ).append( $box, ' Look up the sources' ),
			$keys );
	}

	/* ------------------------------------------------------- category page */

	function startCategory() {
		var cat = String( mw.config.get( 'wgPageName' ) ).replace( /_/g, ' ' ),
			says = 'The files of this category that wait for a licence review, with their sources, and a button to sign. ' +
				'Nothing is written until you sign.',
			// The panel starts where the category page starts, so that a later
			// page of a large queue is reviewed from there.
			from = mw.util.getParamValue( 'filefrom' ),
			$panel = null, $count, $list, $more, read = 0, counts = { sign: 0, editor: 0, bot: 0, done: 0 },
			next = from ? { cmstartsortkeyprefix: from } : {};
		function open( e ) {
			e.preventDefault();
			if ( !$panel ) {
				build();
			}
			$panel.show();
			$panel[ 0 ].scrollIntoView( { block: 'start' } );
		}
		if ( isQueue( cat ) && $( '.mw-indicators' ).length ) {
			// With a space on each side, as MediaWiki writes its own: two
			// indicators added by scripts ran together, as in "Check
			// licencesReview licences", whichever of them came first.
			$( '.mw-indicators' ).first().append( ' ', $( '<div>' ).addClass( 'mw-indicator noprint' ).attr( 'id', 'mw-indicator-clr' ).append(
				$( '<a>' ).attr( { href: '#', role: 'button', title: says } ).text( 'Review licences' ).on( 'click', open )
			), ' ' );
		}
		$( mw.util.addPortletLink( 'p-tb', '#', 'Review licences', 't-clr-review', says ) ).on( 'click', open );

		function tally() {
			$count.text( read + ( read === 1 ? ' file read: ' : ' files read: ' ) + counts.sign + ' to sign here, ' +
				counts.editor + ' for the editor, ' + counts.bot + ' waiting for a bot, ' + counts.done + ' already reviewed.' );
		}
		function load() {
			$more.prop( 'disabled', true ).text( 'Reading…' );
			readBatch( cat, next ).then( function ( r ) {
				var $new = $();
				r.pages.forEach( function ( p ) {
					var $c = card( p );
					counts[ $c.attr( 'data-state' ) ] = ( counts[ $c.attr( 'data-state' ) ] || 0 ) + 1;
					read++;
					$list.append( $c );
					$new = $new.add( $c );
				} );
				enrich( $new );
				tally();
				next = r.next;
				$more.prop( 'disabled', !next ).text( next ? 'Read ' + BATCH + ' more' : 'All files read' );
			}, function ( code ) {
				$more.prop( 'disabled', false ).text( 'Try again' );
				$list.append( message( 'error', 'The files could not be read (' + ( code || 'no answer' ) + ').' ) );
			} );
		}
		function build() {
			mw.util.addCSS( CSS );
			$count = $( '<span>' );
			$list = $( '<div>' );
			$more = button( 'Read ' + BATCH + ' more' ).on( 'click', load );
			$panel = $( '<div>' ).addClass( 'clr-panel noprint' ).append(
				$( '<div>' ).addClass( 'clr-head' ).append(
					$( '<strong>' ).text( 'Licence review' ), $count,
					$( '<a>' ).attr( 'href', mw.util.getUrl( DOC ) ).text( 'Help' ), settings() ),
				canSign ? '' : message( 'notice', 'Only licence reviewers and administrators sign reviews; the cards still show the evidence.' ),
				$list, $more );
			$( '#mw-content-text' ).prepend( $panel );
			$.when( readNotes(), readListPages() ).then( function ( n, l ) {
				notes = n;
				lists = l;
				load();
			} );
		}
	}

	/* ----------------------------------------------------------- file page */

	function startFile() {
		var cats = mw.config.get( 'wgCategories' ) || [];
		if ( !cats.some( isQueue ) ) {
			return;
		}
		$.when( readNotes(), readListPages(), readFiles( { titles: mw.config.get( 'wgPageName' ) } ).then( function ( r ) {
			return readLicences( r.pages ).then( function () {
				return r;
			} );
		} ) ).then( function ( n, l, r ) {
			var $c;
			notes = n;
			lists = l;
			if ( !r.pages.length ) {
				return;
			}
			$c = card( r.pages[ 0 ] );
			// Only a review waiting on the page earns a card there: a category
			// that merely sounds like a queue leaves the page alone.
			if ( $c.attr( 'data-open' ) !== '1' ) {
				return;
			}
			mw.util.addCSS( CSS );
			$( '#mw-content-text' ).prepend( $( '<div>' ).addClass( 'clr-panel noprint' ).append(
				$( '<div>' ).addClass( 'clr-head' ).append( $( '<strong>' ).text( 'Licence review' ),
					$( '<a>' ).attr( 'href', mw.util.getUrl( DOC ) ).text( 'Help' ), settings() ), $c ) );
			enrich( $c );
		} );
	}

	function start() {
		user = mw.config.get( 'wgUserName' );
		if ( !user || mw.config.get( 'wgAction' ) !== 'view' ) {
			return;
		}
		// The people Commons:License review lets sign: the image-reviewer group
		// and administrators.
		canSign = ( mw.config.get( 'wgUserGroups' ) || [] ).some( function ( g ) {
			return g === 'image-reviewer' || g === 'sysop';
		} );
		if ( mw.config.get( 'wgNamespaceNumber' ) === 14 ) {
			mw.loader.using( [ 'mediawiki.api', 'mediawiki.util', 'mediawiki.storage', 'codex-styles' ] ).then( function () {
				api = new mw.Api();
				console.info( '[licence-review] build ' + SCRIPT_VERSION + ', ready' );
				startCategory();
			} );
			return;
		}
		// An old revision is not the page a review would be signed on.
		if ( mw.config.get( 'wgNamespaceNumber' ) === 6 &&
			mw.config.get( 'wgRevisionId' ) === mw.config.get( 'wgCurRevisionId' ) ) {
			mw.loader.using( [ 'mediawiki.api', 'mediawiki.util', 'mediawiki.storage', 'codex-styles' ] ).then( function () {
				api = new mw.Api();
				console.info( '[licence-review] build ' + SCRIPT_VERSION + ', ready' );
				startFile();
			} );
		}
	}

	start();
}() );
// </nowiki>
