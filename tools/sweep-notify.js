#!/usr/bin/env node
/**
 * Tells how the daily run of commons-sweep went, on the services connected
 * in the router's panel: Telegram, ntfy and a webhook of any kind.
 *
 *     node sweep-notify.js --connections <file> --log <file> --from <bytes>
 *         --code <N> --told <file> [--dry-run] [--print]
 *     node sweep-notify.js --connections <file> --test telegram|ntfy|webhook
 *     node sweep-notify.js --connections <file> --telegram-chats
 *
 * The connections file is written by the panel, readable by root only:
 *     { "when": "always|attention|errors",
 *       "telegram": { "on": true, "token": "...", "chat": "..." },
 *       "ntfy": { "on": true, "server": "https://ntfy.sh", "topic": "...", "token": "" },
 *       "webhook": { "on": true, "url": "https://..." } }
 *
 * What is told comes from the part of the log this run wrote. The same thing
 * to look at is told once and not every day: --told is the list of the last
 * time. Nothing here writes on Commons, and a message that cannot be sent
 * changes nothing of the run. No token or address is ever printed.
 */
'use strict';

var fs = require( 'fs' );

var NAMES = { telegram: 'Telegram', ntfy: 'ntfy', webhook: 'Webhook' };
var TIMEOUT_MS = 20000;
var MAX_ITEMS = 12;
// Telegram takes 4096 characters, ntfy 4096 bytes and Discord 2000 characters.
var MAX_TEXT = 1800;
var MAX_BYTES = 3700;

function read( file ) {
	try {
		return fs.readFileSync( file, 'utf8' );
	} catch ( e ) {
		return '';
	}
}

function json( text, otherwise ) {
	try {
		return JSON.parse( text ) || otherwise;
	} catch ( e ) {
		return otherwise;
	}
}

/**
 * The run as its log tells it.
 *
 * @param {string} log What this run wrote
 * @param {number} code Its exit status
 * @return {Object} { status, summary, items, errors }: lines without time
 */
function digest( log, code ) {
	var out = { status: code === 0 ? 'ok' : code === 2 ? 'errors' : 'failed', summary: [], items: [], errors: [] };
	log.split( '\n' ).forEach( function ( line ) {
		var m = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d (\S+) (.+)$/.exec( line );
		if ( !m ) {
			return;
		}
		if ( m[ 1 ] === '=' ) {
			out.summary.push( m[ 2 ] );
		} else if ( m[ 1 ] === '👁' || m[ 1 ] === '⚠' ) {
			out.items.push( m[ 2 ] );
		} else if ( m[ 1 ] === '✗' ) {
			out.errors.push( m[ 2 ] );
		}
	} );
	return out;
}

/** Whether this run is worth a message, and what is new in it. */
function worth( run, when, told ) {
	run.fresh = run.items.filter( function ( i ) {
		return told.indexOf( i ) === -1;
	} );
	return when === 'always' || run.status !== 'ok' || ( when !== 'errors' && run.fresh.length > 0 );
}

function clip( s, n ) {
	var chars = Array.from( s );
	return chars.length > n ? chars.slice( 0, n - 1 ).join( '' ) + '…' : s;
}

function title( run, dryRun ) {
	return 'Commons Sweep: ' + { ok: 'terminado', errors: 'terminado con errores', failed: 'no terminó' }[ run.status ] +
		( dryRun ? ' (ensayo)' : '' );
}

/**
 * What the run did, its errors and what is new to look at, as much as fits:
 * whole lines only. The items it has are left in run.shown, since what did
 * not fit has not been told.
 */
function body( run ) {
	var out = '',
		old = run.items.length - run.fresh.length,
		// Room for the lines that close the message.
		room = 120;
	function fits( text ) {
		return Array.from( text ).length + room <= MAX_TEXT && Buffer.byteLength( text ) + room <= MAX_BYTES;
	}
	function add( line ) {
		var next = out + ( out ? '\n' : '' ) + line;
		if ( !fits( next ) ) {
			return false;
		}
		out = next;
		return true;
	}
	function block( head, list ) {
		var n = 0;
		if ( list.length && add( '\n' + head ) ) {
			while ( n < Math.min( list.length, MAX_ITEMS ) && add( '• ' + clip( list[ n ], 200 ) ) ) {
				n++;
			}
			if ( n < list.length ) {
				out += '\n… y ' + ( list.length - n ) + ' más';
			}
		}
		return list.slice( 0, n );
	}
	run.summary.forEach( add );
	block( 'Errores:', run.errors );
	run.shown = block( 'Para mirar:', run.fresh );
	if ( old ) {
		out += '\n\nYa avisado y sigue igual: ' + old;
	}
	return out.trim() || 'Sin más detalles; mira el registro en el panel.';
}

/**
 * What has been told, for the next time: a thing that went away is
 * forgotten, so that it is told again if it comes back. When something could
 * not be read, what is not there may only be unread, and is kept.
 */
function remember( run, told, sent ) {
	var whole = run.status === 'ok' && !run.items.some( function ( i ) {
			return /no se pudo leer/.test( i );
		} ),
		kept = told.filter( function ( i ) {
			return !whole || run.items.indexOf( i ) !== -1;
		} );
	return kept.concat( sent ? run.shown : [] ).slice( -500 );
}

/** An address of the home network, the only place plain http may go to. */
function atHome( host ) {
	return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test( host ) && /^[\d.]+$|^localhost$/.test( host ) ||
		/\.(lan|local|home\.arpa)$/.test( host );
}

function address( text ) {
	var url;
	try {
		url = new URL( text );
	} catch ( e ) {
		throw new Error( 'the address is not valid' );
	}
	if ( url.protocol !== 'https:' && !( url.protocol === 'http:' && atHome( url.hostname ) ) ) {
		throw new Error( 'the address must be https, or http inside the home network' );
	}
	return url;
}

function ask( url, init ) {
	return fetch( url, Object.assign( { redirect: 'manual', signal: AbortSignal.timeout( TIMEOUT_MS ) }, init ) )
		.then( function ( res ) {
			return res.text().then( function ( text ) {
				return { ok: res.ok, status: res.status, body: json( text, {} ) };
			} );
		}, function ( err ) {
			// The cause names a host at most; the message of a bad address has all of it.
			var why = err && ( err.name === 'TimeoutError' ? 'no answer' : err.cause && err.cause.code );
			throw new Error( 'could not connect' + ( why ? ' (' + why + ')' : '' ) );
		} );
}

function post( url, data, headers ) {
	return ask( url, {
		method: 'POST',
		headers: Object.assign( { 'Content-Type': 'application/json' }, headers ),
		body: JSON.stringify( data )
	} ).then( function ( res ) {
		if ( !res.ok ) {
			var why = res.body.description || res.body.error;
			throw new Error( 'HTTP ' + res.status + ( typeof why === 'string' ? ': ' + clip( why, 160 ) : '' ) );
		}
		return res.body;
	} );
}

function telegram( c, method ) {
	if ( !/^\d+:[\w-]{20,}$/.test( c.token || '' ) ) {
		throw new Error( 'there is no valid bot token' );
	}
	return 'https://api.telegram.org/bot' + c.token + '/' + method;
}

var SEND = {
	telegram: function ( c, m ) {
		if ( !c.chat ) {
			throw new Error( 'there is no chat yet' );
		}
		return post( telegram( c, 'sendMessage' ),
			{ chat_id: c.chat, text: m.title + '\n\n' + m.text, disable_web_page_preview: true } );
	},
	ntfy: function ( c, m ) {
		if ( !/^[\w-]{1,64}$/.test( c.topic || '' ) ) {
			throw new Error( 'there is no topic' );
		}
		return post( address( c.server || 'https://ntfy.sh' ), {
			topic: c.topic, title: m.title, message: m.text, priority: m.data.status === 'ok' ? 3 : 4
		}, c.token ? { Authorization: 'Bearer ' + c.token } : {} );
	},
	webhook: function ( c, m ) {
		// "text" is what Slack and Mattermost show, "content" what Discord does.
		return post( address( c.url ), Object.assign( {
			source: 'commons-sweep', title: m.title, text: m.title + '\n' + m.text, content: m.title + '\n' + m.text,
			// What others wrote about a picture must not ping a Discord server.
			allowed_mentions: { parse: [] }
		}, m.data ) );
	}
};

/** Sends to each name; { name: null or why it failed }. */
function sendAll( connections, names, m ) {
	var out = {};
	return Promise.all( names.map( function ( name ) {
		return Promise.resolve().then( function () {
			return SEND[ name ]( connections[ name ] || {}, m );
		} ).then( function () {
			out[ name ] = null;
		}, function ( err ) {
			out[ name ] = err.message;
		} );
	} ) ).then( function () {
		return out;
	} );
}

/** Who has written to the bot lately, to pick the chat from: [ { id, name } ]. */
function telegramChats( c ) {
	return ask( telegram( c, 'getUpdates' ), {} ).then( function ( res ) {
		if ( !res.body.ok ) {
			throw new Error( 'HTTP ' + res.status + ( res.body.description ? ': ' + clip( String( res.body.description ), 160 ) : '' ) );
		}
		var seen = {};
		( res.body.result || [] ).forEach( function ( u ) {
			var chat = ( u.message || u.channel_post || u.my_chat_member || {} ).chat;
			if ( chat ) {
				seen[ chat.id ] = clip( String( chat.title || chat.username || chat.first_name || chat.id ), 60 );
			}
		} );
		return Object.keys( seen ).map( function ( id ) {
			return { id: id, name: seen[ id ] };
		} );
	} );
}

function main( args ) {
	function arg( name ) {
		var i = args.indexOf( name );
		return i === -1 ? null : args[ i + 1 ];
	}
	function say( line ) {
		// The time of the machine, as the rest of the log.
		var d = new Date();
		process.stdout.write( new Date( d.getTime() - d.getTimezoneOffset() * 60000 ).toISOString()
			.replace( 'T', ' ' ).slice( 0, 19 ) + ' ' + line + '\n' );
	}
	var connections = json( read( arg( '--connections' ) || '' ), {} ),
		test = arg( '--test' );

	if ( args.indexOf( '--telegram-chats' ) !== -1 ) {
		return telegramChats( connections.telegram || {} ).then( function ( chats ) {
			process.stdout.write( JSON.stringify( { ok: true, chats: chats } ) + '\n' );
		}, function ( err ) {
			process.stdout.write( JSON.stringify( { ok: false, reason: err.message } ) + '\n' );
		} );
	}
	if ( test ) {
		if ( !SEND[ test ] ) {
			return Promise.reject( new Error( 'unknown connection' ) );
		}
		return sendAll( connections, [ test ], {
			title: 'Commons Sweep: prueba', text: 'Si lees esto, la conexión funciona.', data: { status: 'test' }
		} ).then( function ( r ) {
			process.stdout.write( JSON.stringify( r[ test ] ? { ok: false, reason: r[ test ] } : { ok: true } ) + '\n' );
		} );
	}

	var names = Object.keys( SEND ).filter( function ( name ) {
			return connections[ name ] && connections[ name ].on === true;
		} ),
		toldFile = arg( '--told' ),
		told = json( read( toldFile || '' ), [] ),
		dryRun = args.indexOf( '--dry-run' ) !== -1,
		log = Buffer.from( read( arg( '--log' ) || '' ), 'utf8' ).slice( Number( arg( '--from' ) ) || 0 ).toString( 'utf8' ),
		run = digest( log, Number( arg( '--code' ) ) );
	if ( !Array.isArray( told ) ) {
		told = [];
	}
	function keep( sent ) {
		// A run that failed read nothing of what there is to look at.
		if ( toldFile && run.status !== 'failed' ) {
			fs.writeFileSync( toldFile, JSON.stringify( remember( run, told, sent ) ) );
		}
	}
	if ( !names.length ) {
		return Promise.resolve();
	}
	if ( !worth( run, connections.when, told ) ) {
		keep( false );
		return Promise.resolve();
	}
	var m = { title: title( run, dryRun ), text: body( run ), data: {
		status: run.status, dry_run: dryRun, summary: run.summary, new_items: run.fresh, errors: run.errors
	} };
	if ( args.indexOf( '--print' ) !== -1 ) {
		process.stdout.write( m.title + '\n\n' + m.text + '\n' );
		return Promise.resolve();
	}
	return sendAll( connections, names, m ).then( function ( r ) {
		var sent = 0;
		names.forEach( function ( name ) {
			if ( r[ name ] ) {
				say( '⚠ aviso por ' + NAMES[ name ] + ' no enviado: ' + r[ name ] );
			} else {
				sent++;
				say( '→ aviso enviado por ' + NAMES[ name ] );
			}
		} );
		keep( sent > 0 );
	} );
}

if ( require.main === module ) {
	main( process.argv.slice( 2 ) ).then( null, function ( err ) {
		process.stdout.write( JSON.stringify( { ok: false, reason: err.message } ) + '\n' );
		process.exitCode = 1;
	} );
} else {
	module.exports = { digest: digest, remember: remember, worth: worth, title: title, body: body, address: address, sendAll: sendAll,
		telegramChats: telegramChats, main: main };
}
