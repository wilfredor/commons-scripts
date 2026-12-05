/**
 * Tests for commons-licence-review.js.
 *
 * The templates are the ones found in the review queues on 3 December 2026.
 * What can go wrong here is a signature in the wrong place: a review signed
 * twice, a YouTube id read from prose, a file the reviewer uploaded, or a
 * page that changed since it was read. Each of those is a case below.
 */
'use strict';
var assert = require( 'assert' );
var fs = require( 'fs' );
var path = require( 'path' );
var SRC = path.join( __dirname, '..', 'src', 'commons-licence-review.js' );
var lib = require( SRC );
var source = fs.readFileSync( SRC, 'utf8' );

var pass = 0;
function t( name, fn ) {
	fn();
	pass++;
	console.log( '  ok  ' + name );
}

function pend( text ) {
	return lib.pendingReviews( lib.templates( text ) );
}

var ED_GAMBLE = '=={{int:filedesc}}==\n{{Information\n|description={{en|1=Ed Gamble}}\n' +
	'|date=2016-09-21\n|source={{From YouTube|1=GQqPS6UecPo|2=https://www.youtube.com/watch?v=GQqPS6UecPo ' +
	'"Waffle TV At Freshers Week!" by Waffle TV on YouTube}}\n' +
	'|author=User of Waffle TV YouTube channel (https://www.youtube.com/channel/UCx)\n|permission=\n}}\n\n' +
	'=={{int:license-header}}==\n{{YouTube CC-BY}}\n{{LicenseReview}}\n';

var WORSHIP = '{{Information\n|description={{en|1=Sunday worship}}\n' +
	'|source={{From YouTube|WTZzRmPY1dM|Sunday worship service - December 8}}\n|author=Faith Presbyterian Church\n' +
	'|date=2024-12-08\n|permission=\n}}\n{{YouTube CC-BY}}{{YouTubeReview}}\n';

// File:Team 888poker 2019.jpg on 3 December 2026: signed by a reviewer without
// the id, so the template still shows it unsigned and files it for review.
var POKER = '{{Information\n|source={{From YouTube|1=NR4RGZ99cRU|2=888poker.es\u2122 - Resumen del 888poker Live ' +
	'Barcelona 2019|t=46}}\n}}\n{{YouTube CC-BY|888poker Spain}}\n{{YouTubeReview|archive=http://web.archive.org/web/' +
	'20191017161716/https://www.youtube.com/watch?v=NR4RGZ99cRU|reviewer=Leoboudv}}\n';

// File:Adelpha iphiclus 456945595.jpg as it was on 3 December 2026, made by
// iNaturalist2Commons and rotated by SteinsplitterBot the same day.
var ADELPHA = '{{Information\n|description={{en|Pointed Sister (\'\'Adelpha iphiclus\'\') in Ecuador}}\n' +
	'|date=2024-07-21\n|source=https://www.inaturalist.org/photos/456945595\n' +
	'|author=[https://www.inaturalist.org/users/24190 Jackie Riley]\n|permission={{Cc-by-4.0}}\n|other versions=\n}}\n' +
	'{{Location|-1.0892268958|-77.9479399381}}\n{{iNaturalist|255075772}}\n' +
	'{{iNaturalistreview |status=error |reviewdate=2026-11-23 |reviewer=INaturalistReviewBot |reason=notmatching}}\n\n' +
	'[[Category:Adelpha iphiclus]]\n[[Category:Uploaded with iNaturalist2Commons]]\n';
var ADELPHA_VERSIONS = [
	{ user: 'SteinsplitterBot', comment: 'Bot: Image rotated by 180°' },
	{ user: 'YukiKoKo', comment: 'Uploaded from iNaturalist using iNaturalist2Commons' }
];

/* -------------------------------------------------------------- wikitext */

t( 'parameters are split where MediaWiki splits them', function () {
	assert.deepStrictEqual( lib.splitTop( 'a|{{b|c}}|[[d|e]]|f', '|' ), [ 'a', '{{b|c}}', '[[d|e]]', 'f' ] );
	// The first equals sign names the parameter; the rest belong to the value,
	// which is how a YouTube address with ?v= survives in a named parameter.
	var p = lib.readParams( [ '2=https://www.youtube.com/watch?v=GQqPS6UecPo x', 'WTZzRmPY1dM', 'Status = error ' ] );
	assert.strictEqual( lib.val( p, '2' ), 'https://www.youtube.com/watch?v=GQqPS6UecPo x' );
	assert.strictEqual( lib.val( p, '1' ), 'WTZzRmPY1dM' );
	assert.strictEqual( lib.val( p, 'status' ), 'error' );
	assert.strictEqual( lib.val( p, 'missing' ), '' );
} );

t( 'templates nested in {{Information}} are found, with their names normalised', function () {
	var names = lib.templates( ED_GAMBLE ).map( function ( x ) {
		return x.name;
	} );
	assert.deepStrictEqual( names, [ 'Int:filedesc', 'Information', 'En', 'From YouTube', 'Int:license-header',
		'YouTube CC-BY', 'LicenseReview' ] );
	assert.strictEqual( lib.templates( '{{LicenseReview' ).length, 0, 'an unclosed template is not read' );
} );

/* --------------------------------------------------------------- reviews */

t( 'an empty {{LicenseReview}} is open, a signed one is not', function () {
	assert.deepStrictEqual( pend( ED_GAMBLE ).signable.map( function ( s ) {
		return s.kind;
	} ), [ 'lr' ] );
	assert.strictEqual( pend( '{{LicenseReview|site=https://catalog.archives.gov/id/1|user=Ciell|date=2023-01-08}}' ).signable.length, 0 );
	// Uploaded with the site filled in and nobody's name: still open.
	assert.strictEqual( pend( '{{LicenseReview|site=https://catalog.archives.gov/id/2}}' ).signable.length, 1 );
	assert.strictEqual( pend( '{{License review}}' ).signable.length, 1, 'the spaced name' );
	// Its redirects, as File:Vladimir Djordjevic, Serbian playwright 2.jpg uses one.
	[ 'Review', 'LR', 'Lr', 'License check', 'LicenseCheck', 'Licence Review', 'Lisence Review', 'Lisencereview',
		'Telif-inceleme', 'review' ].forEach( function ( n ) {
		assert.strictEqual( pend( '{{cc-by-sa-4.0}}\n{{' + n + '}}' ).signable.length, 1, n );
	} );
	assert.strictEqual( pend( '{{Reviewed}}' ).signable.length, 0 );
	assert.strictEqual( pend( '{{Review|site=https://rastko.rs/x|user=Ciell|date=2023-01-08}}' ).signable.length, 0 );
} );

t( 'a {{YouTubeReview}} is open while its id is empty, and closed once it has one, however broken', function () {
	assert.strictEqual( pend( WORSHIP ).signable[ 0 ].kind, 'yt' );
	assert.strictEqual( pend( '{{YouTubeReview|id=GQqPS6UecPo|title=x|date=2019-02-01}}' ).signable.length, 0 );
	// Without an id it is open, whoever signed: File:Team 888poker 2019.jpg and
	// File:Один из производственных цехов Кизлярского коньячного завода.webm.
	assert.strictEqual( pend( POKER ).signable[ 0 ].kind, 'yt' );
	assert.strictEqual( pend( '{{YouTubeReview|id=|date=2025-08-10|reviewer=Sikander}}' ).signable.length, 1 );
	assert.strictEqual( lib.reviewedBy( lib.templates( POKER ) ), null );
	// What the gadget wrote on 2023-01-08: signed, however broken.
	assert.strictEqual( pend( '{{YouTubeReview|id=BdkjbjhAH48=ab_channel=TennesseeTitans|desc|date=2023-01-08|reviewer=Ciell}}' )
		.signable.length, 0 );
} );

t( 'iNaturalist: error waits for a person, no status waits for the bot, fail is not signed here', function () {
	assert.strictEqual( pend( ADELPHA ).signable[ 0 ].kind, 'inat' );
	assert.deepStrictEqual( pend( '{{iNaturalistreview}}' ), { signable: [], botWaits: [ 'INaturalistReviewBot' ] } );
	assert.strictEqual( pend( '{{iNaturalistreview |status=fail |reviewlicense=cc-by-nc-4.0}}' ).signable.length, 0 );
	assert.strictEqual( pend( '{{iNaturalistreview |status=pass |author=davidepuddu |reviewer=AntiCompositeNumber}}' )
		.signable.length, 0 );
} );

t( '{{ArrangedLicenseReview}} is signed only where no other review template is', function () {
	var alr = '{{ArrangedLicenseReview|kategori=YouTube videos review needed|archive=https://web.archive.org/web/2019/x}}';
	// Alone, as on 44 files of the YouTube queue on 5 December 2026, which the
	// gadget never closes.
	assert.deepStrictEqual( pend( alr ).signable.map( function ( s ) {
		return s.kind;
	} ), [ 'arranged' ] );
	// Beside an open review, that review is the one signed.
	assert.deepStrictEqual( pend( alr + '{{LicenseReview}}' ).signable.map( function ( s ) {
		return s.kind;
	} ), [ 'lr' ] );
	// Beside a signed review, a review its bot has not read, or a review of a
	// site this script does not know: nothing to sign here.
	[ '{{LicenseReview|site=x|user=Ciell|date=2023-01-08}}', '{{iNaturalistreview}}', '{{Picasareview|Ciell|2012-01-01}}',
		'{{RevengerTime uploads needing license review}}' ].forEach( function ( r ) {
		assert.strictEqual( pend( alr + r ).signable.length, 0, r );
	} );
	// Two of them are one review.
	assert.strictEqual( pend( alr + '\n' + alr.replace( '2019', '2020' ) ).signable.length, 1 );
} );

t( 'open reviews given nothing beside the one review are its copies, and go with its signature', function () {
	function kinds( s ) {
		var p = pend( s ).signable;
		return p.map( function ( x ) {
			return x.kind + ( x.extra ? '+' + x.extra.length : '' );
		} ).join( ' ' );
	}
	// File:Giao Linh.jpg, File:Stephanie Medina.png and File:Philip Billing
	// 2019.png on 5 December 2026.
	assert.strictEqual( kinds( '{{YouTubeReview}}\n{{YouTubeReview}}' ), 'yt+1' );
	assert.strictEqual( kinds( '{{Youtubereview}}\n{{Licensereview}}' ), 'lr+1', '{{LicenseReview}}, as YouTubeReview is deprecated' );
	assert.strictEqual( kinds( '{{youtubereview}}\n{{LicenseReview|https://www.youtube.com/watch?v=t7hl5g7FIvE}}' ), 'lr+1' );
	assert.strictEqual( kinds( '{{YouTubeReview|title=x}}\n{{LicenseReview}}' ), 'yt+1', 'the one given something' );
	assert.strictEqual( kinds( '{{YouTubeReview|id=}}\n{{LicenseReview|site=}}' ), 'lr+1', 'empty fields are nothing' );
	// Two given something are two reviews, and so are reviews of other kinds.
	assert.strictEqual( kinds( '{{YouTubeReview|title=x}}\n{{LicenseReview|site=y}}' ), 'yt lr' );
	assert.strictEqual( kinds( '{{FinnaReview}}\n{{LicenseReview}}' ), 'site lr' );
	assert.strictEqual( kinds( WORSHIP ), 'yt' );
} );

t( 'reviews with fields of their own go to the editor, a bare Flickr review waits for FlickreviewR 2', function () {
	function other( s ) {
		return lib.otherPending( lib.templates( s ) );
	}
	assert.deepStrictEqual( other( '{{FlickreviewR|status=public_domain_mark|reviewlicense=Public Domain Mark|reviewer=FlickreviewR 2}}' ),
		[ 'FlickreviewR' ] );
	// The Customs and Border Protection files in "(review needed)" had passed.
	assert.deepStrictEqual( other( '{{FlickreviewR|status=passed|author=CBP Photography|reviewlicense=United States Government Work}}' ), [] );
	assert.deepStrictEqual( other( '{{European Parliament}}' ), [] );
	assert.deepStrictEqual( other( '{{iNaturalistreview |status=fail-archive |reviewlicense=Cc-by-nc-4.0}}' ),
		[ 'INaturalistreview' ] );
	assert.deepStrictEqual( other( '{{iNaturalistreview |status=fail |reviewlicense=Cc-by-nc-4.0}}' ), [] );
	assert.deepStrictEqual( other( '{{GODL-India|status=confirmed|reviewer=X}}' ), [] );
	assert.deepStrictEqual( pend( '{{Flickrreview}}' ).botWaits, [ 'FlickreviewR 2' ] );
	assert.deepStrictEqual( pend( '{{Flickreview}}' ).botWaits, [ 'FlickreviewR 2' ] );
	assert.deepStrictEqual( pend( '{{Flickr review needed}}' ).botWaits, [ 'FlickreviewR 2' ] );
	assert.deepStrictEqual( pend( '{{Flickrreview|Wilfredor|2026-12-03}}' ).botWaits, [] );
} );

t( 'a review signed already is told apart from a page with nothing to sign', function () {
	function by( text ) {
		return lib.reviewedBy( lib.templates( text ) );
	}
	// Both stay in "Files with archived source and marked for license review"
	// because of {{ArrangedLicenseReview}}, which EatchaBot no longer takes off.
	assert.deepStrictEqual( by( '{{LicenseReview|site=https://catalog.archives.gov/id/16458|user=TheSandDoctor|date=2023-01-08}}\n' +
		'{{ArrangedLicenseReview|site=US government|archive=https://web.archive.org/web/20190828000219/x}}' ),
		{ who: 'TheSandDoctor', date: '2023-01-08' } );
	assert.deepStrictEqual( by( '{{LicenseReview|site={{From Vimeo|1=324369344|2=OSCARS}}|user=Sanandros|date=2023-01-30}}' ),
		{ who: 'Sanandros', date: '2023-01-30' } );
	assert.deepStrictEqual( by( '{{YouTubeReview|id=GQqPS6UecPo|date=2019-02-01}}' ), { who: 'YouTubeReviewBot', date: '2019-02-01' } );
	assert.deepStrictEqual( by( '{{iNaturalistreview |status=pass |author=kueda |reviewdate=2026-12-03 |reviewer=INaturalistReviewBot}}' ),
		{ who: 'INaturalistReviewBot', date: '2026-12-03' } );
	assert.deepStrictEqual( by( '{{Flickrreview|Wilfredor|2026-12-03}}' ), { who: 'Wilfredor', date: '2026-12-03' } );
	// File:Dianna Agron hosts GLAAD Media Awards.webm: a plain category, no template.
	assert.strictEqual( by( '{{From YouTube|1=i3oBCnJw3VE}}\n{{cc-by-2.5}}\n[[Category:YouTube videos review needed]]' ), null );
	assert.strictEqual( by( '{{LicenseReview}}' ), null );
	assert.strictEqual( by( '{{iNaturalistreview |status=error |reviewer=INaturalistReviewBot}}' ), null );
} );

/* --------------------------------------------------------------- sources */

t( 'the source links are the ones the page gives, without duplicates', function () {
	var l = lib.sourceLinks( lib.templates( ED_GAMBLE ) );
	assert.deepStrictEqual( l.map( function ( x ) {
		return x.url + ' ' + x.kind;
	} ), [ 'https://www.youtube.com/watch?v=GQqPS6UecPo source' ] );
	l = lib.sourceLinks( lib.templates( WORSHIP ) );
	assert.deepStrictEqual( l.map( function ( x ) {
		return x.url;
	} ), [ 'https://www.youtube.com/watch?v=WTZzRmPY1dM' ] );
	l = lib.sourceLinks( lib.templates( ADELPHA ) );
	assert.deepStrictEqual( l.map( function ( x ) {
		return x.url;
	} ), [ 'https://www.inaturalist.org/photos/456945595', 'https://www.inaturalist.org/observations/255075772' ] );
	l = lib.sourceLinks( lib.templates( '{{LicenseReview}}\n{{ArrangedLicenseReview|site=US government|archive=' +
		'https://web.archive.org/web/20190828/https://catalog.archives.gov/id/2654}}' ) );
	assert.deepStrictEqual( l, [ { url: 'https://web.archive.org/web/20190828/https://catalog.archives.gov/id/2654',
		label: 'Archived copy given on the page', kind: 'archive' } ] );
	assert.deepStrictEqual( lib.urlsIn( 'see [https://example.org/a.jpg here].' ), [ 'https://example.org/a.jpg' ] );
} );

t( 'a source link is called by the item it names', function () {
	assert.deepStrictEqual( lib.sourceLinks( lib.templates( ADELPHA ) ).map( function ( x ) {
		return x.label;
	} ), [ 'iNaturalist photo 456945595', 'iNaturalist observation 255075772' ] );
	assert.strictEqual( lib.sourceLinks( lib.templates( ED_GAMBLE ) )[ 0 ].label, 'YouTube video GQqPS6UecPo' );
	assert.strictEqual( lib.labelFor( 'https://www.youtube.com/watch?feature=share&v=GQqPS6UecPo' ), 'YouTube video GQqPS6UecPo' );
	assert.strictEqual( lib.labelFor( 'https://youtu.be/GQqPS6UecPo' ), 'YouTube video GQqPS6UecPo' );
	assert.strictEqual( lib.labelFor( 'https://www.flickr.com/photos/cbpphotos/52312345678/' ), 'Flickr photo 52312345678' );
	assert.strictEqual( lib.labelFor( 'https://digitaltmuseum.se/021016/foto' ), 'digitaltmuseum.se' );
	assert.deepStrictEqual( lib.sourceLinks( lib.templates( '{{Information|source=https://web.archive.org/web/2016/https://x.org/a}}' ) ),
		[ { url: 'https://web.archive.org/web/2016/https://x.org/a', label: 'Archived copy given on the page', kind: 'archive' } ] );
} );

t( 'the archived copy is a Wayback link on the day of the upload', function () {
	assert.strictEqual( lib.wayback( 'https://www.youtube.com/watch?v=GQqPS6UecPo', '2016-10-04T11:22:33Z' ),
		'https://web.archive.org/web/20161004/https://www.youtube.com/watch?v=GQqPS6UecPo' );
} );

t( 'the YouTube id comes from a template, never from prose', function () {
	var tpls = lib.templates( WORSHIP ), p = pend( WORSHIP ).signable[ 0 ];
	assert.strictEqual( lib.youTubeId( tpls, p ), 'WTZzRmPY1dM' );
	// The id the gadget wrote on 2023-01-08, with nothing else on the page.
	var broken = lib.templates( '{{YouTubeReview|id=BdkjbjhAH48=ab_channel=TennesseeTitans}}' );
	assert.strictEqual( lib.youTubeId( broken, { tpl: broken[ 0 ] } ), '' );
	assert.strictEqual( lib.youTubeTitle( tpls, p ), 'Sunday worship service - December 8' );
	// File:Mabel Moreno 2019.png: the video is only a link in |source=.
	var MABEL = '{{Information\n|source=[https://www.youtube.com/watch?v=irNs8C48Tbk Premios India Catalina 2019]\n}}\n' +
		'{{YouTube CC-BY}}\n{{YouTubeReview|archive=https://web.archive.org/web/20190612074858/https://www.youtube.com/watch?v=irNs8C48Tbk}}';
	var mt = lib.templates( MABEL ), mp = pend( MABEL ).signable[ 0 ];
	assert.strictEqual( lib.youTubeId( mt, mp ), 'irNs8C48Tbk' );
	assert.strictEqual( lib.youTubeTitle( mt, mp ), 'Premios India Catalina 2019' );
	// Two videos named as the source: which one is not guessed.
	var two = lib.templates( '{{Information|source=https://youtu.be/irNs8C48Tbk and https://youtu.be/B_txm0eQP1c}}{{YouTubeReview}}' );
	assert.strictEqual( lib.youTubeId( two, { tpl: two[ 1 ] } ), '' );
	// An id longer than eleven characters is not an id.
	assert.strictEqual( lib.labelFor( 'https://www.youtube.com/watch?v=irNs8C48TbkXYZ' ), 'youtube.com' );
	// A title with a template in it is left out.
	assert.strictEqual( lib.youTubeTitle( lib.templates( '{{Information|source=[https://www.youtube.com/watch?v=QJLCMzsHqwo ' +
		'Sister Circle {{!}} TVONE]}}' ), null ), '' );
	// A title that is an address and a quote is left out rather than escaped.
	assert.strictEqual( lib.youTubeTitle( lib.templates( ED_GAMBLE ), null ), '' );
	assert.strictEqual( lib.youTubeTitle( lib.templates( '{{From YouTube|WTZzRmPY1dM|a [[b]]}}' ), null ), '' );
} );

t( '{{From YouTube}} gives the id with what a copied address carried after it, never a word for it', function () {
	// From the YouTube queue on 5 December 2026: File:Captains for Titans at
	// Texans NOV2024.png, File:Florian Wirtz 2024.jpg.
	assert.strictEqual( lib.idIn( 'nG3VvxvKouY&ab_channel=TennesseeTitans' ), 'nG3VvxvKouY' );
	assert.strictEqual( lib.idIn( 'bAToNePf4is&ab' ), 'bAToNePf4is' );
	assert.strictEqual( lib.idIn( 'vzcjpHXkWY4&' ), 'vzcjpHXkWY4' );
	assert.strictEqual( lib.idIn( 'DfosA0N5irY MAGICAL NIGHT FLORIAN WIRTZ {{!}} Bayer Leverkusen' ), 'DfosA0N5irY' );
	assert.strictEqual( lib.idIn( 'https://youtu.be/DfosA0N5irY?si=x' ), 'DfosA0N5irY' );
	assert.strictEqual( lib.idIn( ' WTZzRmPY1dM ' ), 'WTZzRmPY1dM' );
	// Fourteen or thirteen letters: which eleven is not guessed.
	assert.strictEqual( lib.idIn( 'wT-hpx8E1HO2_4' ), '' );
	assert.strictEqual( lib.idIn( 'wU8rwBBio5gID' ), '' );
	// A word of eleven letters before a title is a word.
	assert.strictEqual( lib.idIn( 'Documentary about the city' ), '' );
	assert.strictEqual( lib.idIn( '' ), '' );
	var page = lib.templates( '{{Information|source={{From YouTube|1=nG3VvxvKouY&ab_channel=TennesseeTitans|2=Titans at Texans}}}}' +
		'{{youtubereview}}' );
	assert.deepStrictEqual( lib.sourceLinks( page ).map( function ( l ) {
		return l.url;
	} ), [ 'https://www.youtube.com/watch?v=nG3VvxvKouY' ] );
	assert.strictEqual( lib.youTubeId( page, pend( '{{youtubereview}}' ).signable[ 0 ] ), 'nG3VvxvKouY' );
} );

t( 'the iNaturalist author is a login or nothing, never a display name', function () {
	// The template links inaturalist.org/people/<author>, so "Jackie Riley"
	// would be a broken link, and the page gives no login.
	assert.strictEqual( lib.iNatAuthor( lib.templates( ADELPHA ), pend( ADELPHA ).signable[ 0 ] ), '' );
	var named = lib.templates( '{{iNaturalistreview |status=error |author=davidepuddu}}' );
	assert.strictEqual( lib.iNatAuthor( named, { tpl: named[ 0 ] } ), 'davidepuddu' );
	assert.strictEqual( lib.iNatAuthor( lib.templates( '{{Information|author=[https://www.inaturalist.org/people/jackieriley Jackie Riley]}}' ),
		null ), 'jackieriley' );
	assert.strictEqual( lib.iNatAuthor( lib.templates( '{{Information|author=[https://www.inaturalist.org/people/24190 x]}}' ), null ), '' );
	assert.strictEqual( lib.iNatAuthor( lib.templates( '{{Information|author=[[User:X|Some One]]}}' ), null ), '' );
} );

t( 'the licences of the page are read from their templates, {{self}} opened up', function () {
	assert.deepStrictEqual( lib.licencesOn( lib.templates( '{{self|cc-by-sa-4.0|GFDL}}' ) ), [ 'Cc-by-sa-4.0', 'GFDL' ] );
	assert.deepStrictEqual( lib.licencesOn( lib.templates( ED_GAMBLE ) ), [ 'YouTube CC-BY' ] );
	assert.deepStrictEqual( lib.licencesOn( lib.templates( ADELPHA ) ), [ 'Cc-by-4.0' ] );
} );

t( 'the licence line is what Commons reads, with the template when it says more', function () {
	assert.strictEqual( lib.licenceLine( 'CC BY 4.0', [ 'Cc-by-4.0' ] ), 'CC BY 4.0' );
	assert.strictEqual( lib.licenceLine( 'CC BY 3.0', [ 'YouTube CC-BY' ] ), 'CC BY 3.0 (YouTube CC-BY)' );
	assert.strictEqual( lib.licenceLine( 'Public domain', [ 'PD-Iran' ] ), 'Public domain (PD-Iran)' );
	// {{Fars}}, which licencesOn does not know, as Commons reads it.
	assert.strictEqual( lib.licenceLine( 'CC BY 4.0', [] ), 'CC BY 4.0' );
	assert.strictEqual( lib.licenceLine( '', [ 'Cc-by-sa-4.0' ] ), 'Cc-by-sa-4.0' );
	assert.strictEqual( lib.licenceLine( '', [] ), 'none found' );
} );

t( 'one video given by two addresses is one link, two pages of one site are two', function () {
	var l = lib.sourceLinks( lib.templates( '{{Information|source=https://www.youtube.com/watch?v=XS4Zl5CD6Ig&t=5s ' +
		'and https://youtu.be/XS4Zl5CD6Ig}}\n{{From YouTube|XS4Zl5CD6Ig}}' ) );
	assert.deepStrictEqual( l.map( function ( x ) {
		return x.url;
	} ), [ 'https://www.youtube.com/watch?v=XS4Zl5CD6Ig&t=5s' ] );
	l = lib.sourceLinks( lib.templates( '{{Information|source=https://www.farsnews.ir/news/1 https://www.farsnews.ir/photo/2}}' ) );
	assert.strictEqual( l.length, 2 );
} );

/* --------------------------------------------------------------- signing */

var O = { user: 'Wilfredor', date: '2026-12-03' };
function with_( extra ) {
	var o = {}, k;
	for ( k in O ) {
		o[ k ] = O[ k ];
	}
	for ( k in extra ) {
		o[ k ] = extra[ k ];
	}
	return o;
}

t( '{{LicenseReview}} is signed where it stands, as the gadget writes it', function () {
	var p = pend( ED_GAMBLE ).signable[ 0 ],
		out = lib.signedText( ED_GAMBLE, p, with_( { site: 'https://www.youtube.com/watch?v=GQqPS6UecPo' } ) );
	assert.strictEqual( out, ED_GAMBLE.replace( '{{LicenseReview}}',
		'{{LicenseReview|site=https://www.youtube.com/watch?v=GQqPS6UecPo|user=Wilfredor|date=2026-12-03}}' ) );
	// A pipe in the address would end the parameter.
	assert.strictEqual( lib.signedTemplate( p, with_( { site: 'https://x.org/a|b' } ) ),
		'{{LicenseReview|site=https://x.org/a%7Cb|user=Wilfredor|date=2026-12-03}}' );
} );

t( '{{YouTubeReview}} gets the id and the title from the templates', function () {
	var p = pend( WORSHIP ).signable[ 0 ], tpls = lib.templates( WORSHIP );
	assert.strictEqual( lib.signedTemplate( p, with_( { id: lib.youTubeId( tpls, p ), title: lib.youTubeTitle( tpls, p ) } ) ),
		'{{YouTubeReview|id=WTZzRmPY1dM|title=Sunday worship service - December 8|date=2026-12-03|reviewer=Wilfredor}}' );
	assert.throws( function () {
		lib.signedText( WORSHIP, p, with_( { id: 'BdkjbjhAH48=ab_channel' } ) );
	}, /missing: the id/ );
} );

t( 'a YouTube review keeps what it was given, and the signature is the new reviewer\'s', function () {
	var tpls = lib.templates( POKER ), p = pend( POKER ).signable[ 0 ];
	assert.strictEqual( lib.signedTemplate( p, with_( { id: lib.youTubeId( tpls, p ), title: lib.youTubeTitle( tpls, p ) } ) ),
		'{{YouTubeReview|id=NR4RGZ99cRU|title=888poker.es\u2122 - Resumen del 888poker Live Barcelona 2019' +
		'|archive=http://web.archive.org/web/20191017161716/https://www.youtube.com/watch?v=NR4RGZ99cRU' +
		'|date=2026-12-03|reviewer=Wilfredor}}' );
	// The archived copy it was given is on the card.
	assert.ok( lib.sourceLinks( tpls ).some( function ( l ) {
		return l.kind === 'archive' && /20191017161716/.test( l.url );
	} ) );
	var w = facts( POKER ).warns.join( ' ' );
	assert.ok( /Leoboudv signed it without the video id/.test( w ), w );
	assert.ok( /Sikander signed it on 2025-08-10 without/.test( facts( '{{From YouTube|C61NfRNbASg}}{{YouTube CC-BY}}' +
		'{{YouTubeReview|id=|date=2025-08-10|reviewer=Sikander}}' ).warns.join( ' ' ) ) );
} );

t( 'an iNaturalist error review is signed as a manual pass, with the licence read there', function () {
	var p = pend( ADELPHA ).signable[ 0 ],
		o = with_( { site: 'https://www.inaturalist.org/photos/456945595', licence: 'Cc-by-4.0', author: 'jackieriley' } );
	assert.strictEqual( lib.signedTemplate( p, o ),
		'{{iNaturalistreview |status=pass |author=jackieriley |sourceurl=https://www.inaturalist.org/photos/456945595 ' +
		'|archive= |reviewdate=2026-12-03 |reviewer=Wilfredor |reviewlicense=Cc-by-4.0 |reason=manual}}' );
	assert.throws( function () {
		lib.signedText( ADELPHA, p, with_( { site: o.site, licence: 'cc-by-nc-4.0', author: 'x' } ) );
	}, /licence on iNaturalist/ );
	assert.throws( function () {
		lib.signedText( ADELPHA, p, with_( { site: 'https://www.flickr.com/photos/x/1', licence: 'Cc-by-4.0', author: 'x' } ) );
	}, /iNaturalist address/ );
	assert.throws( function () {
		lib.signedText( ADELPHA, p, with_( { site: o.site, licence: 'Cc-by-4.0', author: 'Jackie Riley' } ) );
	}, /login on iNaturalist/ );
	// No login is what the LicenseReview gadget writes too.
	assert.ok( lib.signedText( ADELPHA, p, with_( { site: o.site, licence: 'Cc-by-4.0', author: '' } ) )
		.indexOf( '{{iNaturalistreview |status=pass |author= |sourceurl=https://www.inaturalist.org/photos/456945595 ' ) !== -1 );
} );

t( 'the reviews of other sites that take a site, a user and a date are signed so, keeping what else they had', function () {
	function signed( text ) {
		var p = pend( text ).signable[ 0 ];
		return p.kind + ' ' + lib.signedTemplate( p, with_( { site: 'https://x.org/1' } ) );
	}
	// Finna's queue held 48,983 files on 3 December 2026, the European
	// Parliament's 616.
	assert.strictEqual( signed( '{{FinnaReview}}' ), 'site {{FinnaReview|site=https://x.org/1|user=Wilfredor|date=2026-12-03}}' );
	assert.strictEqual( signed( '{{European Parliament|2026}}' ),
		'site {{European Parliament|2026|site=https://x.org/1|user=Wilfredor|date=2026-12-03}}' );
	assert.strictEqual( signed( '{{EC-Audiovisual Center|site=}}' ),
		'site {{EC-Audiovisual Center|site=https://x.org/1|user=Wilfredor|date=2026-12-03}}' );
	assert.strictEqual( signed( '{{Indafotó review}}' ), 'site {{Indafotó review|site=https://x.org/1|user=Wilfredor|date=2026-12-03}}' );
	assert.strictEqual( pend( '{{FinnaReview|site=https://finna.fi/1|user=Ciell|date=2024-01-01}}' ).signable.length, 0 );
	assert.deepStrictEqual( lib.reviewedBy( lib.templates( '{{European Parliament|site=x|user=Ciell|date=2023-01-01}}' ) ),
		{ who: 'Ciell', date: '2023-01-01' } );
	assert.throws( function () {
		lib.signedText( '{{FinnaReview}}', pend( '{{FinnaReview}}' ).signable[ 0 ], with_( { site: '' } ) );
	}, /missing: the site/ );
} );

t( 'a signature takes off {{ArrangedLicenseReview}} and the agency queue categories, as the gadget does', function () {
	var page = ED_GAMBLE + '{{ArrangedLicenseReview|site=YouTube|archive=https://web.archive.org/web/2019/x}}\n' +
			'[[Category:Ed Gamble]]\n[[Category:Tasnimnews review needed]]\n[[Category:Mehrnews review needed|x]]\n',
		p = pend( page ).signable[ 0 ],
		out = lib.signedText( page, p, with_( { site: 'https://www.youtube.com/watch?v=GQqPS6UecPo' } ) );
	assert.deepStrictEqual( lib.queueMarks( page ), [ '{{ArrangedLicenseReview|site=YouTube|archive=https://web.archive.org/web/2019/x}}',
		'[[Category:Tasnimnews review needed]]', '[[Category:Mehrnews review needed|x]]' ] );
	assert.ok( !/Arranged|review needed/.test( out ), out );
	assert.ok( /\[\[Category:Ed Gamble\]\]\n$/.test( out ), 'the other categories stay, and no empty lines' );
	// The archived copy it gave goes to the source field, where it shows, and
	// not into {{LicenseReview}}, which would not show it.
	assert.ok( out.indexOf( '{{LicenseReview|site=https://www.youtube.com/watch?v=GQqPS6UecPo|user=Wilfredor|date=2026-12-03}}' ) !== -1, out );
	assert.ok( out.indexOf( 'by Waffle TV on YouTube}}<br>{{Wayback|url=x|date=2019}}\n|author=' ) !== -1, out );
	// Nothing else to take off: the page is the same but for the review.
	assert.deepStrictEqual( lib.queueMarks( ED_GAMBLE ), [] );
} );

t( 'an archived copy that only {{ArrangedLicenseReview}} gives stays on the page, where it shows', function () {
	var arch = 'https://web.archive.org/web/20200307000000/https://www.youtube.com/watch?v=8rWxO6iRUjs',
		arranged = '\n{{ArrangedLicenseReview|kateg0ri=YouTube review needed|archive=' + arch + '}}\n',
		page = ED_GAMBLE + arranged,
		yt = '{{From YouTube|8rWxO6iRUjs|Harischandra}}\n{{YouTubeReview}}' + arranged + '{{YouTube CC-BY|Channel}}',
		inat = ADELPHA + arranged, out;
	assert.deepStrictEqual( lib.arrangedArchives( page ), [ arch ] );
	// Given elsewhere on the page, with http or https: nothing to keep.
	assert.deepStrictEqual( lib.arrangedArchives( page + 'Archived: ' + arch.replace( 'https:', 'http:' ) ), [] );
	assert.deepStrictEqual( lib.arrangedArchives( ED_GAMBLE ), [] );
	// Read on the copy itself: it is the site, and is not written twice.
	out = lib.signedText( page, pend( page ).signable[ 0 ], with_( { site: arch } ) );
	assert.strictEqual( out.split( arch ).length, 2, out );
	// {{YouTubeReview}} has a place for it.
	out = lib.signedText( yt, pend( yt ).signable[ 0 ], with_( { id: '8rWxO6iRUjs' } ) );
	assert.ok( out.indexOf( '{{YouTubeReview|id=8rWxO6iRUjs|archive=' + arch + '|date=2026-12-03|reviewer=Wilfredor}}' ) !== -1, out );
	assert.ok( !/Arranged/.test( out ) );
	// So has {{iNaturalistreview}}.
	out = lib.signedText( inat, pend( inat ).signable[ 0 ], with_( { site: 'https://www.inaturalist.org/photos/456945595',
		licence: 'Cc-by-4.0', author: 'jackieriley' } ) );
	assert.ok( out.indexOf( ' |archive=' + arch + ' |reviewdate=2026-12-03' ) !== -1, out );
	// A review that has a copy of its own keeps it, and the other goes to the
	// source field; with no source field to take it, the editor.
	yt = yt.replace( '{{YouTubeReview}}', '{{YouTubeReview|archive=https://web.archive.org/web/2016/y}}' );
	assert.throws( function () {
		lib.signedText( yt, pend( yt ).signable[ 0 ], with_( { id: '8rWxO6iRUjs' } ) );
	}, /missing: the editor, since the page has no source field/ );
	yt = '{{Information\n|source={{From YouTube|8rWxO6iRUjs|Harischandra}}\n}}\n' + yt.replace( '{{From YouTube|8rWxO6iRUjs|Harischandra}}\n', '' );
	out = lib.signedText( yt, pend( yt ).signable[ 0 ], with_( { id: '8rWxO6iRUjs' } ) );
	assert.ok( out.indexOf( '|source={{From YouTube|8rWxO6iRUjs|Harischandra}}<br>{{Wayback|url=https://www.youtube.com/watch?v=8rWxO6iRUjs' +
		'|date=20200307000000}}\n}}' ) !== -1, out );
	assert.ok( out.indexOf( '{{YouTubeReview|id=8rWxO6iRUjs|archive=https://web.archive.org/web/2016/y|date=2026-12-03|reviewer=Wilfredor}}' ) !== -1, out );
} );

t( 'an archived copy is written as {{Wayback}} when it is the Wayback Machine’s, as it is otherwise', function () {
	assert.strictEqual( lib.archiveText( 'https://web.archive.org/web/20190828000219/https://catalog.archives.gov/id/2654' ),
		'{{Wayback|url=https://catalog.archives.gov/id/2654|date=20190828000219}}' );
	// A copy for embedding, "if_", is the same copy.
	assert.strictEqual( lib.archiveText( 'https://web.archive.org/web/20200101120000if_/https://x.org/a?b=1&c=2' ),
		'{{Wayback|url=https://x.org/a?b=1&c=2|date=20200101120000}}' );
	// Every copy of the page, as {{Wayback}} links it without a date.
	assert.strictEqual( lib.archiveText( 'http://web.archive.org/web/*/https://x.org/a' ), '{{Wayback|url=https://x.org/a}}' );
	assert.strictEqual( lib.archiveText( 'https://archive.ph/TZDwn' ), 'https://archive.ph/TZDwn' );
	assert.strictEqual( lib.archiveText( 'https://megalodon.jp/2019-0101-0000-00/x.jp' ), 'https://megalodon.jp/2019-0101-0000-00/x.jp' );
} );

t( 'the source field is found in its template, wherever it is and however it is written', function () {
	var page = '{{Information\n|description={{en|1=a {{!}} b}}\n|Source = [https://x.org/a A] {{ISOdate|2019}}  \n|author=x\n}}';
	var s = lib.sourceEnd( page );
	assert.ok( /\|Source = \[https:\/\/x\.org\/a A\] \{\{ISOdate\|2019\}\}$/.test( page.slice( 0, s.at ) ), page.slice( 0, s.at ) );
	assert.strictEqual( page.slice( s.at ), '  \n|author=x\n}}' );
	assert.strictEqual( s.empty, false );
	s = lib.sourceEnd( '{{Artwork\n|source=\n|author=x}}' );
	assert.strictEqual( s.empty, true );
	assert.strictEqual( '{{Artwork\n|source=\n|author=x}}'.slice( 0, s.at ), '{{Artwork\n|source=' );
	// Given twice, the last is the one MediaWiki shows.
	page = '{{Information|source=a|source=b|author=c}}';
	assert.strictEqual( page.slice( 0, lib.sourceEnd( page ).at ), '{{Information|source=a|source=b' );
	// File:Aaduthu Paaduthu pani chestunte (Audio) Todi Kodallu.ogg gives it in {{Musical work}}.
	page = '{{Musical work\n |title = x\n |source ={{From YouTube|1=-_tClCNsEUI|2=x}}\n |permission =\n}}';
	assert.strictEqual( page.slice( 0, lib.sourceEnd( page ).at ), '{{Musical work\n |title = x\n |source ={{From YouTube|1=-_tClCNsEUI|2=x}}' );
	// A source inside another template's parameter is not the page's.
	assert.strictEqual( lib.sourceEnd( '{{Other|source=a}}' ), null );
	assert.strictEqual( lib.sourceEnd( 'no template' ), null );
} );

t( 'a page with only {{ArrangedLicenseReview}} gets a signed {{LicenseReview}} in its place', function () {
	// File:Hendick Lui Chi Hang in Sheung Tak outside sidewalk 20201208.png:
	// its "archive" is the video, which {{From YouTube}} gives already.
	var page = '=={{int:filedesc}}==\n{{Information\n|source={{From YouTube|1=HWCzgh90rk0|2=https://www.youtube.com/watch?v=HWCzgh90rk0}}\n' +
			'|author=BarryMa TV\n}}\n{{BarryMa TV}}\n{{ArrangedLicenseReview|kateg0ri=YouTube review needed|' +
			'archive=https://www.youtube.com/watch?v=HWCzgh90rk0}}\n[[Category:Videos of Hong Kong]]\n',
		p = pend( page ).signable[ 0 ],
		out = lib.signedText( page, p, with_( { site: 'https://www.youtube.com/watch?v=HWCzgh90rk0' } ) );
	assert.strictEqual( p.kind, 'arranged' );
	assert.deepStrictEqual( lib.arrangedArchives( page ), [] );
	assert.strictEqual( out, page.replace( /\{\{ArrangedLicenseReview[^}]*\}\}/,
		'{{LicenseReview|site=https://www.youtube.com/watch?v=HWCzgh90rk0|user=Wilfredor|date=2026-12-03}}' ) );
	// Its own copy, which the page does not give: to the source field.
	page = page.replace( 'archive=https://www.youtube.com/watch?v=HWCzgh90rk0', 'archive=https://web.archive.org/web/20201208000000/' +
		'https://www.youtube.com/watch?v=HWCzgh90rk0' );
	out = lib.signedText( page, pend( page ).signable[ 0 ], with_( { site: 'https://www.youtube.com/watch?v=HWCzgh90rk0' } ) );
	assert.ok( out.indexOf( 'v=HWCzgh90rk0}}<br>{{Wayback|url=https://www.youtube.com/watch?v=HWCzgh90rk0|date=20201208000000}}\n|author=' ) !== -1, out );
	assert.ok( !/Arranged/.test( out ), out );
	assert.throws( function () {
		lib.signedText( page, pend( page ).signable[ 0 ], with_( { site: '' } ) );
	}, /missing: the site/ );
} );

t( 'a queue category written by hand goes with the signature, and alone it is signed in its place', function () {
	// File:Nao Oikawa 2022-04-01.jpg on 5 December 2026: nothing but the category.
	var page = '{{Information\n|source={{From YouTube|1=6g8OxwAr0pU|2=https://www.youtube.com/watch?v=6g8OxwAr0pU}}\n}}\n' +
			'{{YouTube CC-BY}}\n[[Category:Nao Oikawa]]\n[[Category:YouTube review needed]]\n',
		p = pend( page ),
		out;
	assert.deepStrictEqual( lib.typedQueue( page ), [ { start: page.indexOf( '[[Category:YouTube review needed]]' ),
		text: '[[Category:YouTube review needed]]' } ] );
	// Without the text, no category is seen: the templates alone ask nothing.
	assert.strictEqual( p.signable.length, 0 );
	p = lib.pendingReviews( lib.templates( page ), page );
	assert.strictEqual( p.signable[ 0 ].kind, 'category' );
	out = lib.signedText( page, p.signable[ 0 ], with_( { site: 'https://www.youtube.com/watch?v=6g8OxwAr0pU' } ) );
	assert.strictEqual( out, page.replace( '[[Category:YouTube review needed]]',
		'{{LicenseReview|site=https://www.youtube.com/watch?v=6g8OxwAr0pU|user=Wilfredor|date=2026-12-03}}' ) );
	// Beside an open review, the signature takes the category off.
	page = '{{Information\n|source={{From YouTube|1=bc6wJnmEVYU}}\n}}\n{{LicenseReview}}\n[[Category:X]]\n' +
		'[[Category:YouTube_images_review_needed|Honjo]]\n';
	p = lib.pendingReviews( lib.templates( page ), page ).signable[ 0 ];
	assert.strictEqual( p.kind, 'lr' );
	out = lib.signedText( page, p, with_( { site: 'https://www.youtube.com/watch?v=bc6wJnmEVYU' } ) );
	assert.ok( !/review needed/.test( out ) && /\[\[Category:X\]\]\n$/.test( out ), out );
	// The other spellings of the queue, and not what only sounds like it.
	[ '[[Category:License review needed]]', '[[ category : Licence review needed (audio) ]]', '[[Category:YouTube videos review needed]]' ]
		.forEach( function ( c ) {
			assert.strictEqual( lib.typedQueue( c ).length, 1, c );
		} );
	[ '[[Category:Youtube images Pending Review uploaded by Diddykong1130]]', '[[Category:Tasnimnews review needed]]',
		'<!-- [[Category:YouTube review needed]] -->', '[[:Category:YouTube review needed]]' ].forEach( function ( c ) {
		assert.strictEqual( lib.typedQueue( c ).length, 0, c );
	} );
	// Beside a review template of a site the script does not know: the editor.
	assert.strictEqual( lib.pendingReviews( lib.templates( '{{Picasareview}}[[Category:License review needed]]' ),
		'{{Picasareview}}[[Category:License review needed]]' ).signable.length, 0 );
} );

t( 'the copies of an open review go with the signature, a lone line with its line', function () {
	// File:Giao Linh.jpg on 5 December 2026.
	var page = '{{Information\n|source={{From YouTube|1=PGG0xW2RvIA|2=x}}\n}}\n{{YouTubeReview}}\n{{YouTube CC-BY}}\n{{YouTubeReview}}\n',
		p = pend( page ).signable[ 0 ],
		out = lib.signedText( page, p, with_( { id: 'PGG0xW2RvIA' } ) );
	assert.strictEqual( out, '{{Information\n|source={{From YouTube|1=PGG0xW2RvIA|2=x}}\n}}\n' +
		'{{YouTubeReview|id=PGG0xW2RvIA|date=2026-12-03|reviewer=Wilfredor}}\n{{YouTube CC-BY}}\n' );
	// Beside other text on its line, the copy goes and the text stays.
	page = '{{Information\n|source={{From YouTube|3nVGMXkAw2o|t=5m49s}}\n}}\n{{Youtubereview}}\n{{YouTube CC-BY}} {{Licensereview}}\n';
	p = pend( page ).signable[ 0 ];
	out = lib.signedText( page, p, with_( { site: 'https://www.youtube.com/watch?v=3nVGMXkAw2o' } ) );
	assert.strictEqual( out, '{{Information\n|source={{From YouTube|3nVGMXkAw2o|t=5m49s}}\n}}\n{{YouTube CC-BY}} ' +
		'{{LicenseReview|site=https://www.youtube.com/watch?v=3nVGMXkAw2o|user=Wilfredor|date=2026-12-03}}\n' );
	// A page that has a copy more, or one less, than when it was read: not signed.
	assert.throws( function () {
		lib.signedText( page + '{{YouTubeReview}}', p, with_( { site: 'https://www.youtube.com/watch?v=3nVGMXkAw2o' } ) );
	}, /changed/ );
	assert.throws( function () {
		lib.signedText( page.replace( '{{Youtubereview}}', '' ), p, with_( { site: 'https://www.youtube.com/watch?v=3nVGMXkAw2o' } ) );
	}, /changed/ );
} );

t( 'an iNaturalist pass waits for the page to give the licence iNaturalist gives', function () {
	var p = pend( ADELPHA ).signable[ 0 ],
		o = with_( { site: 'https://www.inaturalist.org/photos/456945595', licence: 'Cc-by-sa-4.0', author: '',
			onPage: lib.licencesOn( lib.templates( ADELPHA ) ) } );
	assert.ok( /the page to give the licence iNaturalist gives/.test( lib.missing( p, o ) ) );
	o.licence = 'Cc-by-4.0';
	assert.strictEqual( lib.missing( p, o ), '' );
	o.onPage = [ 'Cc0' ];
	o.licence = 'Cc-zero';
	assert.strictEqual( lib.missing( p, o ), '', 'CC0 by either name' );
	assert.strictEqual( lib.licenceKey( 'CC BY 4.0' ), 'cc-by-4.0' );
} );

t( 'nothing is signed on a page that is not as it was read', function () {
	var p = pend( ED_GAMBLE ).signable[ 0 ], o = with_( { site: 'https://www.youtube.com/watch?v=GQqPS6UecPo' } );
	assert.throws( function () {
		lib.signedText( ED_GAMBLE.replace( '{{LicenseReview}}', '' ), p, o );
	}, /changed/ );
	assert.throws( function () {
		lib.signedText( ED_GAMBLE + '{{LicenseReview}}', p, o );
	}, /changed/ );
	assert.throws( function () {
		lib.signedText( ED_GAMBLE, p, with_( { site: '  ' } ) );
	}, /missing: the site/ );
	assert.throws( function () {
		lib.signedText( ED_GAMBLE, p, { user: '', date: '2026-12-03', site: 'x' } );
	}, /missing: user or date/ );
} );

/* -------------------------------------------------------------- warnings */

function facts( text, extra ) {
	var tpls = lib.templates( text ), info = {
		text: text, tpls: tpls, pend: lib.pendingReviews( tpls ), links: lib.sourceLinks( tpls ),
		versions: [ { user: 'Neegzistuoja' } ], user: 'Wilfredor', mime: 'image/jpeg', width: 1280, height: 720
	}, k;
	for ( k in extra || {} ) {
		info[ k ] = extra[ k ];
	}
	return lib.factsFor( info );
}

t( 'a file the reviewer uploaded, or uploaded a version of, is never signed', function () {
	assert.strictEqual( facts( ED_GAMBLE ).stops.length, 0 );
	assert.strictEqual( facts( ED_GAMBLE, { versions: [ { user: 'Wilfredor' } ] } ).stops.length, 1 );
	assert.strictEqual( facts( ED_GAMBLE, { versions: [ { user: 'Wilfredor' }, { user: 'Neegzistuoja' } ] } ).stops.length, 1 );
} );

t( 'a deletion tag or two open reviews stop the signature', function () {
	assert.strictEqual( facts( '{{delete|reason=x|subpage=File:X.jpg}}\n' + ED_GAMBLE ).stops.length, 1 );
	assert.strictEqual( facts( '{{SD|G2}}\n' + ED_GAMBLE ).stops.length, 1 );
	assert.strictEqual( facts( ED_GAMBLE.replace( '{{LicenseReview}}', '{{LicenseReview|site=https://x.org/1}}' ) +
		'{{YouTubeReview|title=x}}' ).stops.length, 1 );
	// A copy given nothing is not a second review: it goes with the signature.
	assert.strictEqual( facts( ED_GAMBLE + '{{YouTubeReview}}' ).stops.length, 0 );
	// A template whose name starts like one of them is not one of them.
	assert.strictEqual( facts( '{{SDC statement has value}}\n' + ED_GAMBLE ).stops.length, 0 );
} );

t( 'what the reviewer should look at first is said, and stops nothing', function () {
	var w = facts( ED_GAMBLE, { versions: [ { user: 'Other' }, { user: 'Neegzistuoja' } ] } ).warns;
	assert.ok( /Overwritten after the first upload by Other/.test( w.join( ' ' ) ) );
	assert.ok( /links to no source/.test( facts( '{{LicenseReview}}' ).warns.join( ' ' ) ) );
	assert.ok( /all rights reserved/i.test( facts( ED_GAMBLE + 'All rights reserved' ).warns.join( ' ' ) ) );
	assert.ok( /Larger than iNaturalist/.test( facts( ADELPHA, { width: 4000, height: 3000 } ).warns.join( ' ' ) ) );
	assert.ok( !/Larger than iNaturalist/.test( facts( ADELPHA, { width: 2048, height: 1365 } ).warns.join( ' ' ) ) );
	// The bot's reason, as its code means it.
	assert.ok( /could not decide on 2026-11-23: no photo of the observation like the current version/
		.test( facts( ADELPHA ).warns.join( ' ' ) ) );
	assert.ok( /could not decide on 2026-11-23: it said “ConnectionError”/
		.test( facts( ADELPHA.replace( 'notmatching', 'ConnectionError' ) ).warns.join( ' ' ) ) );
	// Each reason reads as what the bot did not find, the twenty sounds' one too.
	assert.ok( /could not decide on 2026-11-23: no photo it could find on iNaturalist\./
		.test( facts( ADELPHA.replace( 'notmatching', 'notfound' ) ).warns.join( ' ' ) ) );
	// A bot's rotation is named, with the likely reason for the bot's doubt.
	w = facts( ADELPHA, { versions: ADELPHA_VERSIONS } ).warns.join( ' ' );
	assert.ok( /by SteinsplitterBot \(Bot: Image rotated by 180°\): compare the first version/.test( w ), w );
	assert.ok( /rotation after the upload is a likely reason/.test( w ) );
	assert.ok( !/rotation/.test( facts( ADELPHA.replace( 'notmatching', 'ConnectionError' ), { versions: ADELPHA_VERSIONS } )
		.warns.join( ' ' ).replace( /Image rotated/, '' ) ) );
	assert.ok( !/rotation after/.test( facts( ADELPHA ).warns.join( ' ' ) ) );
	w = facts( ED_GAMBLE, { versions: [ { user: 'A' }, { user: 'B' }, { user: 'C' }, { user: 'D' }, { user: 'E' } ] } ).warns.join( ' ' );
	assert.ok( /by A, B, C and 1 more:/.test( w ), w );
	assert.ok( /Wider than YouTube/.test( facts( ED_GAMBLE, { width: 6000, height: 4000 } ).warns.join( ' ' ) ) );
	assert.ok( /public_domain_mark/.test( facts( '{{FlickreviewR|status=public_domain_mark|reviewlicense=Public Domain Mark}}' )
		.warns.join( ' ' ) ) );
} );

// The lists as they were on 3 December 2026, a row or two of each, with the
// examples their pages keep in comments.
var LIST_TEXTS = {
	qfi: '{| class="sortable wikitable"\n<!--\n{{qfi|Screen Name|alphabetic_id|numeric_id|comment}}\n-->\n' +
		'{{qfi|(-: Make Me Smile :-)|make--me--smile|75634852@N08|4=Derivative works of adult photos presented as original photos}}\n' +
		'{{qfi|_IHemanI_||75838064@N05|Flickrwashing by {{user|Heman25}}}}\n|}',
	flickrBad: '#Add NSIDs of bad authors below this line. See [[Commons:Questionable Flickr images]] for more information.\n\n' +
		'100059906@N08\n10047629@N04\n',
	qyv: '<!--\n{{qyv|channel name|channel_id|comment}}\n-->\n' +
		'{{qyv|ABC7|UCVxBA3Cbu3pm8w8gEIoMEog|License laundering.}}\n',
	ytBad: '== Add ChannelID of bad authors below this line. ==\n#UC1n_PfsVqxllCcnMPlxBIjw (Wilbur Soot)\n',
	ytTrusted: '{{/Header}}\n== The Federal Government (USGov) ==\n# UCYxRlFDqcWM4y7FfpiAN3KQ (The White House)\n' +
		'# UCiMg06DjcUk5FRiM3g5sqoQ (Centers for Disease Control and Prevention (CDC) )\n'
};
var LISTS = lib.readLists( LIST_TEXTS );

t( 'the lists are read as the gadget and the bots read them, not their examples', function () {
	assert.deepStrictEqual( Object.keys( LISTS.flickr ).sort(), [ '100059906@n08', '10047629@n04', '75634852@n08', '75838064@n05',
		'make--me--smile' ] );
	assert.strictEqual( LISTS.flickr[ '75838064@n05' ].list, 'Commons:Questionable Flickr images/Users' );
	assert.strictEqual( LISTS.flickr[ '10047629@n04' ].list, 'User:FlickreviewR/bad-authors' );
	assert.strictEqual( lib.plainWhy( LISTS.flickr[ '75838064@n05' ].why ), 'Flickrwashing by User:Heman25' );
	assert.deepStrictEqual( LISTS.ytBad.UCVxBA3Cbu3pm8w8gEIoMEog, { list: 'Commons:Questionable YouTube videos/Users', name: 'ABC7',
		why: 'License laundering.' } );
	assert.strictEqual( LISTS.ytBad.UC1n_PfsVqxllCcnMPlxBIjw.name, 'Wilbur Soot' );
	assert.strictEqual( LISTS.ytTrusted.UCiMg06DjcUk5FRiM3g5sqoQ.name, 'Centers for Disease Control and Prevention (CDC)' );
	assert.ok( !LISTS.ytBad.channel_id && !LISTS.flickr.numeric_id );
	// A page that could not be read gives empty lists, not an error.
	assert.deepStrictEqual( lib.readLists( {} ), { flickr: {}, ytBad: {}, ytTrusted: {} } );
} );

t( 'a Flickr user or a YouTube channel on a list stops the signature, a trusted channel is said', function () {
	var f = facts( '{{Information|source=https://www.flickr.com/photos/make--me--smile/5432109876/}}{{LicenseReview}}',
		{ lists: LISTS } );
	assert.ok( /The Flickr user make--me--smile is on Commons:Questionable Flickr images\/Users \(Derivative works/
		.test( f.stops.join( ' ' ) ), f.stops.join( ' ' ) );
	// By the numeric id, wherever the page gives it, as the gadget finds it.
	assert.strictEqual( facts( '{{FlickreviewR|status=failed|sourceurl=https://flickr.com/photos/10047629@N04/1}}',
		{ lists: LISTS } ).stops.length, 1 );
	assert.strictEqual( facts( ED_GAMBLE, { lists: LISTS } ).stops.length, 0 );
	f = facts( ED_GAMBLE + '{{YouTubeReview|ChannelID=UCVxBA3Cbu3pm8w8gEIoMEog}}', { lists: LISTS } );
	assert.ok( /The channel ABC7 is on Commons:Questionable YouTube videos\/Users: License laundering\./.test( f.stops.join( ' ' ) ) );
	f = facts( ED_GAMBLE.replace( 'UCx', 'UCYxRlFDqcWM4y7FfpiAN3KQ' ), { lists: LISTS } );
	assert.deepStrictEqual( f.goods, [ 'The channel The White House is on User:YouTubeReviewBot/Trusted.' ] );
	// Lists that could not be read stop it, as the gadget does not save then.
	assert.ok( /could not be read/.test( facts( ED_GAMBLE, { lists: false } ).stops.join( ' ' ) ) );
	assert.deepStrictEqual( lib.flickrUsers( 'https://www.flickr.com/photos/tags/x https://flickr.com/people/a%40b/ 1234@N05' ),
		[ '1234@N05', 'a@b' ] );
	assert.deepStrictEqual( lib.youTubeChannels( 'UCVxBA3Cbu3pm8w8gEIoMEog UCVxBA3Cbu3pm8w8gEIoMEogX' ), [ 'UCVxBA3Cbu3pm8w8gEIoMEog' ] );
} );

t( 'an agency in the author, the credit or the file’s metadata is pointed out, not in the description', function () {
	assert.ok( /names Getty Images, a picture agency/.test( facts( '{{Information|author=Getty Images|source=x}}' ).warns.join( ' ' ) ) );
	assert.ok( !/agency/.test( facts( '{{Information|description=Michael Bloomberg speaks|author=Some One}}' ).warns.join( ' ' ) ) );
	var embedded = lib.readEmbedded( [ { name: 'Artist', value: 'John Doe/AFP' },
		{ name: 'Copyright', value: [ { name: 'x-default', value: '© 2019 All rights reserved' }, { name: '_type', value: 'lang' } ] },
		{ name: 'Model', value: 'D300' } ] );
	assert.deepStrictEqual( embedded, { Artist: 'John Doe/AFP', Copyright: '© 2019 All rights reserved' } );
	var w = facts( ED_GAMBLE, { embedded: embedded } ).warns.join( ' ' );
	assert.ok( /names AFP/.test( w ) && /metadata says “All rights reserved”/.test( w ), w );
	assert.strictEqual( lib.agencyIn( 'map photo' ), '' );
} );

t( 'what deletion requests held against YouTube files is pointed out, with the time of the frame', function () {
	var w = facts( POKER, { name: 'Team 888poker 2019.jpg' } ).warns.join( ' ' );
	assert.ok( /The frame is at 0:46 in the video\./.test( w ), w );
	assert.ok( /seldom the channel’s own work/.test( facts( ED_GAMBLE, { name: 'X (official music video).png' } ).warns.join( ' ' ) ) );
	assert.ok( /a logo shown in a CC BY video/.test( facts( ED_GAMBLE, { name: 'Team logo 2019.png' } ).warns.join( ' ' ) ) );
	// File:AndrewLee 2mins.ogg: an episode of the channel's own show.
	assert.ok( !/seldom/.test( facts( '{{From YouTube|KJAiGcKFtuE|The Bitcoin Show - Episode 035}}{{YouTubeReview}}',
		{ name: 'AndrewLee 2mins.ogg' } ).warns.join( ' ' ) ) );
	assert.ok( /seldom/.test( facts( '{{From YouTube|KJAiGcKFtuE|Harischandra Telugu Full Movie}}{{YouTubeReview}}' ).warns.join( ' ' ) ) );
	// Only for YouTube files: a logo uploaded from elsewhere is another matter.
	assert.ok( !/logo/.test( facts( '{{Information|source=https://x.org/a}}{{LicenseReview}}', { name: 'Logo.svg' } ).warns.join( ' ' ) ) );
	assert.strictEqual( lib.clock( 3723 ), '1:02:03' );
	assert.strictEqual( lib.clock( 5 ), '0:05' );
} );

t( 'a source that is the home page of a site is pointed out', function () {
	assert.ok( /home page of a site/.test( facts( '{{Information|source=https://www.tasnimnews.com/}}{{LicenseReview}}' ).warns.join( ' ' ) ) );
	assert.ok( !/home page/.test( facts( '{{Information|source=https://www.tasnimnews.com/fa/news/1}}{{LicenseReview}}' ).warns.join( ' ' ) ) );
} );

t( 'a fail with an archived copy says what the copy has to show', function () {
	assert.ok( /read Cc-by-nc-4\.0 on iNaturalist, and found a copy archived before/.test( facts(
		'{{iNaturalistreview |status=fail-archive |reviewlicense=Cc-by-nc-4.0 |archive=https://web.archive.org/web/2020/x}}' ).warns.join( ' ' ) ) );
} );

/* --------------------------------------------------------------- lookups */

t( 'the lookups read iNaturalist’s answers as INaturalistReviewBot does', function () {
	assert.deepStrictEqual( lib.iNatIds( lib.templates( ADELPHA ) ), { obs: '255075772', photo: '456945595', sound: '' } );
	var obs = { id: 255075772, user: { login: 'jackieriley', name: 'Jackie Riley' }, photos: [
		{ id: 456945594, license_code: 'cc-by-nc', url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/456945594/square.jpg' },
		{ id: 456945595, license_code: 'cc-by', url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/456945595/square.jpeg' } ] };
	assert.deepStrictEqual( lib.iNatFacts( obs, '456945595' ), { found: true, login: 'jackieriley', code: 'cc-by', licence: 'Cc-by-4.0',
		original: 'https://inaturalist-open-data.s3.amazonaws.com/photos/456945595/original.jpeg',
		medium: 'https://inaturalist-open-data.s3.amazonaws.com/photos/456945595/medium.jpeg' } );
	// Not a licence Commons takes, and no photo id with two photos: not guessed.
	assert.strictEqual( lib.iNatFacts( obs, '456945594' ).licence, '' );
	assert.strictEqual( lib.iNatFacts( obs, '' ).found, false );
	assert.strictEqual( lib.iNatFacts( undefined, '1' ).found, false );
	assert.strictEqual( lib.iNatFacts( { photos: [ { id: 1, license_code: null } ], user: { login: '24190' } }, '' ).login, '' );
} );

// File:INaturalist observation-257108475 sound-1277941.wav, as it was on
// 3 December 2026: the observation alone is linked.
var SPARROW = '{{Information\n | source = https://www.inaturalist.org/observations/257108475\n | author = [[User:Suntooooth]]\n}}\n' +
	'{{iNaturalist|257108475}}\n{{iNaturalistreview |status=error |reviewdate=2025-03-29 |reviewer=INaturalistReviewBot |reason=notfound}}\n' +
	'== {{int:license-header}} ==\n{{Cc-by-sa-4.0}}';

t( 'a sound is read as a sound, never by the licence of a photo of its observation', function () {
	assert.deepStrictEqual( lib.iNatIds( lib.templates( SPARROW ), 'INaturalist observation-257108475 sound-1277941.wav' ),
		{ obs: '257108475', photo: '', sound: '1277941' } );
	assert.strictEqual( lib.iNatIds( lib.templates( '{{Information|source=https://static.inaturalist.org/sounds/1277941.wav}}' ) ).sound, '1277941' );
	assert.ok( lib.isSound( { mime: 'audio/wav', width: 0 } ) );
	assert.ok( lib.isSound( { mime: 'application/ogg', width: 0 } ) );
	assert.ok( !lib.isSound( { mime: 'application/ogg', width: 640 } ) );
	assert.ok( !lib.isSound( { mime: 'video/webm', width: 448 } ) );
	assert.ok( !lib.isSound( { mime: 'image/jpeg', width: 2048 } ) );
	// One photo under CC BY and one sound under CC BY-NC: the sound is not CC BY.
	var obs = { id: 257108475, user: { login: 'suntooth' },
		photos: [ { id: 9, license_code: 'cc-by', url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/9/square.jpg' } ],
		sounds: [ { id: 1277941, license_code: 'cc-by-nc', file_url: 'https://static.inaturalist.org/sounds/1277941.wav' } ] };
	assert.deepStrictEqual( lib.iNatFacts( obs, '1277941', true ),
		{ found: true, login: 'suntooth', code: 'cc-by-nc', licence: '', original: '', medium: '' } );
	assert.strictEqual( lib.iNatFacts( obs, '', true ).code, 'cc-by-nc' );
	assert.strictEqual( lib.iNatFacts( obs, '1277942', true ).found, false );
	obs.sounds[ 0 ].license_code = 'cc-by-sa';
	assert.strictEqual( lib.iNatFacts( obs, '1277941', true ).licence, 'Cc-by-sa-4.0' );
	assert.ok( /The file is a sound/.test( facts( SPARROW, { mime: 'audio/wav', width: 0 } ).warns.join( ' ' ) ) );
	assert.ok( !/The file is a sound/.test( facts( SPARROW, { mime: 'image/jpeg', width: 2048 } ).warns.join( ' ' ) ) );
} );

t( 'the Wayback Machine’s closest copy is said with its distance from the upload, which can be after it', function () {
	var a = { archived_snapshots: { closest: { available: true, status: '200', timestamp: '20191017161716',
		url: 'http://web.archive.org/web/20191017161716/https://www.youtube.com/watch?v=NR4RGZ99cRU' } } };
	assert.deepStrictEqual( lib.waybackFacts( a, '2019-10-15T08:00:00Z' ), { url: 'https://web.archive.org/web/20191017161716/' +
		'https://www.youtube.com/watch?v=NR4RGZ99cRU', day: '2019-10-17', days: 2, status: '200' } );
	assert.strictEqual( lib.waybackFacts( { archived_snapshots: {} }, '2019-10-15' ), null );
	assert.strictEqual( lib.distance( 2 ), '2 days after the upload' );
	assert.strictEqual( lib.distance( -1 ), '1 day before the upload' );
	assert.strictEqual( lib.distance( 0 ), 'the day of the upload' );
	assert.strictEqual( lib.distance( 400 ), '13 months after the upload' );
	assert.strictEqual( lib.distance( 2000 ), '5 years after the upload' );
} );

t( 'YouTube’s and Flickr’s answers are read for the licence now, the channel and the owner', function () {
	assert.deepStrictEqual( lib.youTubeFacts( { id: 'NR4RGZ99cRU', status: { license: 'creativeCommon' },
		snippet: { channelId: 'UCx', channelTitle: '888poker Spain', publishedAt: '2019-10-15T10:00:00Z' } } ),
		{ cc: true, channel: 'UCx', channelTitle: '888poker Spain', published: '2019-10-15' } );
	assert.strictEqual( lib.youTubeFacts( { status: { license: 'youtube' } } ).cc, false );
	assert.strictEqual( lib.youTubeFacts( undefined ), null );
	assert.strictEqual( lib.flickrFree( 'https://creativecommons.org/licenses/by-sa/2.0/', '5' ), 'yes' );
	assert.strictEqual( lib.flickrFree( 'https://creativecommons.org/licenses/by-nc-sa/2.0/', '1' ), 'no' );
	assert.strictEqual( lib.flickrFree( 'https://creativecommons.org/publicdomain/mark/1.0/', '10' ), 'check' );
	assert.strictEqual( lib.flickrFree( '', '0' ), 'no' );
	var info = { stat: 'ok', photo: { license: '4', owner: { nsid: '10047629@N04', username: 'x' }, dates: { posted: '1571155200' } } };
	assert.deepStrictEqual( lib.flickrFacts( info, { 4: { name: 'Attribution License', url: 'https://creativecommons.org/licenses/by/2.0/' } } ),
		{ licence: 'Attribution License', free: 'yes', owner: { nsid: '10047629@N04', username: 'x' }, posted: '2019-10-15' } );
	assert.strictEqual( lib.flickrFacts( { stat: 'fail', code: 1, message: 'Photo not found' }, {} ), null );
	assert.strictEqual( lib.flickrPhoto( lib.sourceLinks( lib.templates( '{{Information|source=https://www.flickr.com/photos/cbpphotos/52312345678/}}' ) ) ),
		'52312345678' );
} );

/* ----------------------------------------------------------------- notes */

t( 'notes are keyed by file name, with or without the namespace', function () {
	assert.deepStrictEqual( lib.notesFrom( {
		'File:Ed_Gamble (comedian - Waffle TV).jpg': { verdict: 'pass', note: 'CC BY on YouTube' },
		'Jon Husted 2016-05-12.jpg': 'Video gone; archived copy of 2016 says CC BY',
		'X.jpg': { verdict: 'maybe' }
	} ), {
		'Ed Gamble (comedian - Waffle TV).jpg': { verdict: 'pass', note: 'CC BY on YouTube' },
		'Jon Husted 2016-05-12.jpg': { verdict: 'check', note: 'Video gone; archived copy of 2016 says CC BY' },
		'X.jpg': { verdict: 'check', note: '' }
	} );
	assert.deepStrictEqual( lib.notesFrom( null ), {} );
} );

t( 'the queues are the licence review categories, not the Spacemedia ones', function () {
	[ 'License review needed', 'License review needed (video)', 'YouTube videos review needed',
		'INaturalist images needing human review', 'Files with archived source and marked for license review',
		'Arranged license review project', 'RevengerTime uploads needing license review' ].forEach( function ( c ) {
		assert.ok( lib.isQueue( c ), c );
	} );
	[ 'Milimedia files, Bavaria (review needed)', 'Govmedia files, United States (review needed)',
		'Quality images by Wilfredor' ].forEach( function ( c ) {
		assert.ok( !lib.isQueue( c ), c );
	} );
} );

/* ----------------------------------------------------------- the source */

t( 'the page is protected by one open nowiki, as the deploy expects', function () {
	var lines = source.trimEnd().split( '\n' );
	assert.ok( /<nowiki>$/.test( lines[ 0 ] ) );
	assert.strictEqual( lines[ lines.length - 1 ], '// </nowiki>' );
	assert.strictEqual( source.split( '</nowiki>' ).length, 2 );
	assert.ok( source.indexOf( '~~~' ) === -1, 'no signature tildes' );
} );

t( 'nothing leaves Wikimedia but the lookups, off until the reviewer turns them on, and only to their hosts', function () {
	var body = function ( name ) {
			var at = source.indexOf( 'function ' + name + '(' );
			return source.slice( at, source.indexOf( '\n\t}\n', at ) );
		},
		hosts = [];
	[ /XMLHttpRequest/, /\$\.ajax\b/, /\$\.get(?:JSON|Script)?\s*\(/, /ForeignApi/, /new Image\b/, /sendBeacon/ ]
		.forEach( function ( re ) {
			assert.ok( !re.test( source ), String( re ) );
		} );
	// One fetch, in lookup, behind outside(), which knows the hosts and the switch.
	assert.strictEqual( source.split( /\bfetch\s*\(/ ).length, 2 );
	assert.ok( /^function lookup\( url, as \) \{\n\t\tif \( !outside\( url \) \)/.test( body( 'lookup' ) ) );
	assert.ok( /fetch\( url, \{ credentials: 'omit', referrerPolicy: 'no-referrer' \}/.test( body( 'lookup' ) ) );
	assert.ok( /lookupsOn\(\) && host && LOOKUP_HOSTS\.indexOf\( host\[ 1 \] \) !== -1/.test( body( 'outside' ) ) );
	assert.ok( /mw\.storage\.get\( STORE\.on \) === '1'/.test( body( 'lookupsOn' ) ), 'off unless turned on' );
	// Every picture is Commons' own thumbnail or goes through outside().
	( source.match( /\bsrc: [^,}]+/g ) || [] ).forEach( function ( m ) {
		assert.ok( /^src: (?:latest\.thumburl|outside\( url \))/.test( m ), m );
	} );
	// Every address asked is on one of the hosts.
	( source.match( /(?:lookup\( |FLICKR_API = |var pic = )'https:\/\/[^\/']+/g ) || [] ).forEach( function ( m ) {
		hosts.push( m.replace( /^.*https:\/\//, '' ) );
	} );
	assert.ok( hosts.length >= 4, hosts.join( ' ' ) );
	hosts.forEach( function ( h ) {
		assert.ok( lib.LOOKUP_HOSTS.indexOf( h ) !== -1, h );
	} );
	// The keys stay in the browser: they are read from its storage and sent
	// only to their own service.
	assert.strictEqual( source.split( 'STORE.youtube' ).length, 3 );
	assert.strictEqual( source.split( 'STORE.flickr' ).length, 3 );
} );

t( 'every edit is a click, on the revision that was read, never as a bot', function () {
	var edit = source.slice( source.indexOf( 'action: \'edit\'' ), source.indexOf( 'summary: SUMMARY' ) );
	assert.ok( /baserevid: rev\.revid/.test( edit ) );
	assert.ok( /nocreate: 1/.test( edit ) );
	assert.ok( /assert: 'user'/.test( edit ) );
	assert.ok( /minor: 1/.test( edit ), 'minor, as the gadget marks a pass' );
	assert.ok( !/\bbot\s*:/.test( edit ) );
	assert.strictEqual( source.split( 'postWithEditToken' ).length, 2, 'one place writes' );
	assert.ok( /\$sign = button\( 'Sign review', true \)\.on\( 'click', sign \)/.test( source ) );
} );

t( 'the link by the title keeps a space from the other indicators, and the edit shows as wikitext', function () {
	var add = source.slice( source.indexOf( 'isQueue( cat ) && $( \'.mw-indicators\' )' ) );
	add = add.slice( 0, add.indexOf( '}\n' ) );
	assert.ok( /\.append\( ' ', \$\( '<div>' \)[\s\S]*'mw-indicator-clr'[\s\S]*\), ' ' \);/.test( add ), add );
	assert.ok( !/appendTo\( \$\( '\.mw-indicators' \)/.test( source ) );
	// What the signature writes is shown as code, not as plain text.
	assert.ok( /\$writes\.append\( 'Writes ', wikitext\( signedTemplate\( one, o \) \) \)/.test( source ) );
	assert.ok( /function wikitext\( s \) \{\s*return \$\( '<code>' \)\.text\( s \);/.test( source ) );
} );

console.log( pass + ' passed' );
