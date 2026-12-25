#!/usr/bin/env node
/**
 * commons-sweep with nobody at the screen: the same press of "QI/FP", run
 * from a machine at home once a day.
 *
 * It does not carry its own copy of the scripts. It reads them from Commons
 * through the API, the versions deployed on User:Wilfredor, so what runs here is what runs in
 * the browser, with the same checks, and a fix deployed there is the fix here
 * the next day. fpc-archiver.js and commons-nominator.js run as they do in a
 * page, against a small stand-in for the parts of mw they use, and offer
 * their work through mw.hook as they do there; commons-sweep.js and
 * commons-promotion-filer.js are loaded as modules, which is how their tests
 * load them.
 *
 * Signing in is with a bot password (Special:BotPasswords), read from a file
 * that only its owner can read:
 *
 *     COMMONS_USER=Wilfredor@sweep
 *     COMMONS_PASSWORD=...
 *
 * Usage:
 *     node sweep-headless.js --credentials /root/commons-sweep/credentials [--dry-run]
 *         [--parts fpc,qi,vi,file,queue,talk,sdc,report]
 *     node sweep-headless.js --credentials <file> --check   (sign in, nothing more)
 *
 * What the router's panel can change comes in the environment, each with its
 * usual value when it is absent (see options() and paced()):
 *     SWEEP_QI_MAX SWEEP_VI_MAX SWEEP_QUEUE_MAX SWEEP_SDC_MAX
 *     SWEEP_QI_QUEUE SWEEP_VI_QUEUE SWEEP_FP_QUEUE
 *     SWEEP_REPORT_QI SWEEP_REPORT_VI SWEEP_REPORT_FP SWEEP_REPORT_UPLOADS (0: left out)
 *     SWEEP_EDITS_PER_MINUTE (0 or absent: no pace of its own)
 *
 * Exit status: 0 when the run finished, 1 when it could not start or the
 * session ended, 2 when a part reported an error.
 */
'use strict';

var https = require( 'https' );
var fs = require( 'fs' );
var vm = require( 'vm' );
var Module = require( 'module' );

var COMMONS = 'https://commons.wikimedia.org/w/api.php';
// A user agent that says what this is, as the API etiquette asks, and no more.
var AGENT = 'commons-sweep-headless/1.0 (https://commons.wikimedia.org/wiki/User:Wilfredor/commons-sweep.js)';

var args = process.argv.slice( 2 );
function arg( name ) {
	var i = args.indexOf( name );
	return i === -1 ? null : args[ i + 1 ];
}
var dryRun = args.indexOf( '--dry-run' ) !== -1;
// --check: sign in and stop there, for the panel's "Test" button.
var checkOnly = args.indexOf( '--check' ) !== -1;
var credFile = arg( '--credentials' );
var scriptsFrom = arg( '--scripts' ); // a local folder instead of Commons, for testing
// --parts fpc,qi,vi,...: only these (the router's panel turns parts off).
// A --parts with no list after it is a mistake, not "all": it runs nothing.
var parts = args.indexOf( '--parts' ) !== -1 ? String( arg( '--parts' ) || '' ).split( ',' ).filter( function ( p ) {
	return /^(fpc|qi|vi|file|queue|talk|sdc|report)$/.test( p );
} ) : null;

/** A whole number of the environment, or undefined. */
function number( name ) {
	var v = process.env[ 'SWEEP_' + name ];
	return /^\d{1,4}$/.test( v || '' ) ? Number( v ) : undefined;
}
function options() {
	function looked( name ) {
		return process.env[ 'SWEEP_REPORT_' + name ] !== '0';
	}
	return {
		qiMax: number( 'QI_MAX' ), viMax: number( 'VI_MAX' ),
		queueMax: number( 'QUEUE_MAX' ), sdcMax: number( 'SDC_MAX' ),
		queues: { qi: process.env.SWEEP_QI_QUEUE, vi: process.env.SWEEP_VI_QUEUE, fp: process.env.SWEEP_FP_QUEUE },
		categories: { qi: process.env.SWEEP_QI_CATEGORY, vi: process.env.SWEEP_VI_CATEGORY, fp: process.env.SWEEP_FP_CATEGORY },
		report: { qi: looked( 'QI' ), vi: looked( 'VI' ), fp: looked( 'FP' ), uploads: looked( 'UPLOADS' ) }
	};
}

/** The time of the machine, as run.sh writes it in the same log. */
function stamp() {
	var d = new Date();
	return new Date( d.getTime() - d.getTimezoneOffset() * 60000 ).toISOString().replace( 'T', ' ' ).slice( 0, 19 );
}
function out( line ) {
	process.stdout.write( stamp() + ' ' + line + '\n' );
}

/* ------------------------------------------------------------ http */

function Client( endpoint ) {
	this.endpoint = endpoint;
	this.cookies = {};
}
// A refusal for going too fast is waited out, as the API etiquette asks:
// the Retry-After it gives, or half a minute, up to four times. See once()
// for which refusals those are.
var RETRIES = 4;

function wait( ms ) {
	return new Promise( function ( resolve ) {
		setTimeout( resolve, ms );
	} );
}

// Requests under way, waits included, and when the last one ended (see guard).
var busy = 0,
	lastDone = Date.now(),
	watching = null,
	unhandled = 0;

function tracked( promise ) {
	function ended() {
		busy--;
		lastDone = Date.now();
	}
	busy++;
	promise.then( ended, ended );
	return promise;
}

Client.prototype.request = function ( method, params ) {
	return tracked( this.attempt( method, params, 0 ) );
};

/**
 * Waits for the turn of a write: with a pace set, two writes are never closer
 * than it allows, whichever part asks. A write is a POST with a token; what
 * is only read or parsed, and signing in, goes straight.
 */
var editsPerMinute = number( 'EDITS_PER_MINUTE' ) || 0,
	nextWrite = 0;
function paced( method, params ) {
	if ( !editsPerMinute || method !== 'POST' || !params.token ) {
		return Promise.resolve();
	}
	var now = Date.now(),
		at = Math.max( now, nextWrite );
	nextWrite = at + 60000 / editsPerMinute;
	return at > now ? wait( at - now ) : Promise.resolve();
}

Client.prototype.attempt = function ( method, params, attempt ) {
	var self = this;
	return paced( method, params ).then( function () {
		return self.once( method, params );
	} ).then( null, function ( e ) {
		if ( e && e.retryAfter && attempt < RETRIES ) {
			out( '… Commons asks to slow down; waiting ' + Math.round( e.retryAfter / 1000 ) + ' s' );
			return wait( e.retryAfter ).then( function () {
				return self.attempt( method, params, attempt + 1 );
			} );
		}
		throw e;
	} );
};

Client.prototype.once = function ( method, params ) {
	var self = this,
		body = new URLSearchParams(),
		url = new URL( self.endpoint );
	params = Object.assign( { format: 'json', formatversion: 2 }, params );
	// The API's own retry signal for an overloaded database comes back as an
	// error with code maxlag; it is waited out like a 429.
	Object.keys( params ).forEach( function ( k ) {
		var v = params[ k ];
		if ( v === undefined || v === null || v === false ) {
			return;
		}
		if ( v === true ) {
			v = '1';
		}
		( method === 'GET' ? url.searchParams : body ).append( k, Array.isArray( v ) ? v.join( '|' ) : String( v ) );
	} );
	var data = method === 'POST' ? body.toString() : null;
	return new Promise( function ( resolve, reject ) {
		var req = https.request( url, {
			method: method,
			headers: Object.assign( {
				'User-Agent': AGENT,
				Cookie: Object.keys( self.cookies ).map( function ( k ) {
					return k + '=' + self.cookies[ k ];
				} ).join( '; ' )
			}, data ? {
				'Content-Type': 'application/x-www-form-urlencoded',
				'Content-Length': Buffer.byteLength( data )
			} : {} ),
			timeout: 120000
		}, function ( res ) {
			( res.headers[ 'set-cookie' ] || [] ).forEach( function ( c ) {
				var kv = c.split( ';' )[ 0 ], at = kv.indexOf( '=' );
				self.cookies[ kv.slice( 0, at ) ] = kv.slice( at + 1 );
			} );
			var chunks = [];
			res.on( 'data', function ( c ) {
				chunks.push( c );
			} );
			// Cut off half way there is no 'end', and no error on the
			// request either: it would count as under way for ever.
			res.on( 'close', function () {
				if ( !res.complete ) {
					reject( { code: 'http', data: { error: { code: 'http', info: 'the answer was cut off' } } } );
				}
			} );
			res.on( 'end', function () {
				var text = Buffer.concat( chunks ).toString( 'utf8' );
				// 429 is a refusal before anything was done, so it is always
				// safe to ask again. A 503 can come after the edit was saved,
				// and an append sent twice is written twice: only a read is
				// asked again after one.
				if ( res.statusCode === 429 || ( res.statusCode === 503 && method === 'GET' ) ) {
					var after = Number( res.headers[ 'retry-after' ] );
					return reject( { code: 'ratelimited', retryAfter: ( after > 0 && after < 600 ? after : 30 ) * 1000,
						data: { error: { code: 'ratelimited', info: 'HTTP ' + res.statusCode } } } );
				}
				if ( res.statusCode >= 500 ) {
					return reject( { code: 'http', data: { error: { code: 'http', info: 'HTTP ' + res.statusCode } } } );
				}
				try {
					var json = JSON.parse( text );
					if ( json && json.error && json.error.code === 'maxlag' ) {
						return reject( { code: 'maxlag', retryAfter: 5000, data: json } );
					}
					resolve( json );
				} catch ( e ) {
					reject( { code: 'badjson', data: { error: { code: 'badjson', info: text.slice( 0, 200 ) } } } );
				}
			} );
		} );
		req.on( 'timeout', function () {
			req.destroy( new Error( 'timeout' ) );
		} );
		req.on( 'error', function ( e ) {
			reject( { code: 'http', data: { error: { code: 'http', info: e.message } } } );
		} );
		if ( data ) {
			req.write( data );
		}
		req.end();
	} );
};

/* ------------------------------------------- what the scripts see as mw */

/**
 * A promise that rejects as mw.Api does, with ( code, data ), so that the
 * handlers written for the browser read the same arguments here.
 */
function jq( promise ) {
	function fail( handler ) {
		return function ( e ) {
			return e && e.code !== undefined && !( e instanceof Error ) ? handler( e.code, e.data ) : handler( e );
		};
	}
	return {
		then: function ( ok, no ) {
			return jq( promise.then( ok, no && fail( no ) ) );
		},
		'catch': function ( no ) {
			return jq( promise.then( null, fail( no ) ) );
		},
		done: function ( ok ) {
			promise.then( ok, function () {} );
			return this;
		},
		fail: function ( no ) {
			promise.then( null, fail( no ) );
			return this;
		},
		always: function ( fn ) {
			promise.then( fn, fn );
			return this;
		},
		promise: function () {
			return this;
		}
	};
}

function Api( client ) {
	this.client = client;
	this.tokens = {};
}
function checked( res ) {
	if ( res && res.error ) {
		return Promise.reject( { code: res.error.code, data: res } );
	}
	return res;
}
Api.prototype.get = function ( params ) {
	return jq( this.client.request( 'GET', params ).then( checked ) );
};
Api.prototype.post = function ( params ) {
	return jq( this.client.request( 'POST', params ).then( checked ) );
};
Api.prototype.getToken = function ( type ) {
	var self = this;
	if ( self.tokens[ type ] ) {
		return jq( Promise.resolve( self.tokens[ type ] ) );
	}
	return jq( self.client.request( 'GET', { action: 'query', meta: 'tokens', type: type } ).then( checked )
		.then( function ( res ) {
			self.tokens[ type ] = res.query.tokens[ type + 'token' ];
			return self.tokens[ type ];
		} ) );
};
Api.prototype.postWithToken = function ( type, params ) {
	var self = this;
	return jq( Promise.resolve( self.getToken( type ) ).then( function ( token ) {
		var p = Object.assign( {}, params );
		p.token = token;
		return self.client.request( 'POST', p ).then( function ( res ) {
			if ( res && res.error && res.error.code === 'badtoken' ) {
				delete self.tokens[ type ];
				return Promise.resolve( self.getToken( type ) ).then( function ( fresh ) {
					p.token = fresh;
					return self.client.request( 'POST', p );
				} );
			}
			return res;
		} ).then( checked );
	} ) );
};
Api.prototype.postWithEditToken = function ( params ) {
	return this.postWithToken( 'csrf', params );
};
Api.prototype.edit = function () {
	throw new Error( 'mw.Api.edit is not offered here' );
};

function makeMw( commons, user ) {
	var hooks = {};
	function hook( name ) {
		var h = hooks[ name ] || ( hooks[ name ] = { fired: null, handlers: [] } );
		return {
			add: function ( fn ) {
				h.handlers.push( fn );
				if ( h.fired ) {
					fn.apply( null, h.fired );
				}
				return this;
			},
			fire: function () {
				h.fired = Array.prototype.slice.call( arguments );
				h.handlers.forEach( function ( fn ) {
					fn.apply( null, h.fired );
				} );
				return this;
			}
		};
	}
	var config = {
		wgUserName: user, wgNamespaceNumber: -1, wgCanonicalNamespace: 'Special',
		wgCanonicalSpecialPageName: 'Blankpage', wgTitle: 'Blankpage', wgPageName: 'Special:BlankPage',
		wgServer: 'https://commons.wikimedia.org', wgScriptPath: '/w', wgArticlePath: '/wiki/$1',
		wgAction: 'view', wgDBname: 'commonswiki', wgUserLanguage: 'en', wgContentLanguage: 'en'
	};
	var never = { then: function () {
		return never;
	}, done: function () {
		return never;
	}, fail: function () {
		return never;
	} };
	return {
		config: { get: function ( k ) {
			return config[ k ];
		}, exists: function ( k ) {
			return k in config;
		} },
		hook: hook,
		// Every page script draws its buttons once its modules are loaded.
		// Here they never are: nothing is drawn, and what is offered through
		// mw.hook, outside that wait, is all that runs.
		loader: { using: function () {
			return never;
		}, load: function () {}, getState: function () {
			return null;
		} },
		Api: function () {
			return commons;
		},
		ForeignApi: function ( url ) {
			return new Api( new Client( url ) );
		},
		notify: function () {},
		message: function ( k ) {
			return { text: function () {
				return k;
			}, plain: function () {
				return k;
			} };
		},
		msg: function ( k ) {
			return k;
		},
		util: {
			getUrl: function ( t ) {
				return '/wiki/' + encodeURIComponent( String( t || '' ).replace( / /g, '_' ) );
			},
			wikiScript: function () {
				return '/w/index.php';
			},
			addCSS: function () {},
			addPortletLink: function () {
				return null;
			}
		},
		user: { getName: function () {
			return user;
		}, isAnon: function () {
			return false;
		}, options: { get: function () {
			return null;
		} } },
		storage: { get: function () {
			return null;
		}, set: function () {} }
	};
}

/* ---------------------------------------------------------- guard */

// Longer than any wait of the scripts themselves, which is half a minute.
var IDLE_MS = 120000;
var STOP_AFTER_MS = 45 * 60000;
var began = Date.now(),
	toldLate = false;

/**
 * A promise that fails when the part under way will not finish: nothing is
 * being asked of any wiki, and nothing has been for two minutes. Its timer
 * also keeps Node alive, which with nothing left to wait for would end the
 * run with status 0 and the rest of the parts never run.
 *
 * What a part throws with nobody listening is written down and no more (see
 * the handler below): what threw may be a side errand of a part that is
 * doing well. If it was not, the part goes quiet and this gives it up.
 */
function guard( name ) {
	lastDone = Date.now();
	clearInterval( watching );
	return new Promise( function ( resolve, reject ) {
		watching = setInterval( function () {
			if ( !busy && Date.now() - lastDone > IDLE_MS ) {
				clearInterval( watching );
				reject( new Error( name + ' stopped answering and was given up' ) );
			}
		}, 1000 );
	} );
}

// Node ends the process for either of these, which from 17 to 24 December
// 2026 cost every part after the one that failed, and on the 23rd the day.
function stray( err ) {
	unhandled++;
	out( '✗ unhandled: ' + String( ( err && ( err.stack || err.message || err.code ) ) || err )
		.split( '\n' ).slice( 0, 3 ).join( ' | ' ) );
}
process.on( 'unhandledRejection', stray );
process.on( 'uncaughtException', stray );

/* ------------------------------------------------------------ run */

function readCredentials( file ) {
	var text = fs.readFileSync( file, 'utf8' ),
		got = {};
	// One per line as documented, but a paste that lost its line break puts
	// both on one, so each name starts a value that runs to the next name.
	var re = /(COMMONS_[A-Z]+)\s*=\s*([\s\S]*?)\s*(?=COMMONS_[A-Z]+\s*=|$)/g,
		m;
	while ( ( m = re.exec( text ) ) ) {
		got[ m[ 1 ] ] = m[ 2 ];
	}
	if ( !got.COMMONS_USER || !got.COMMONS_PASSWORD ) {
		throw new Error( file + ' needs COMMONS_USER and COMMONS_PASSWORD' );
	}
	return got;
}

function login( client, name, password ) {
	return client.request( 'GET', { action: 'query', meta: 'tokens', type: 'login' } ).then( function ( res ) {
		return client.request( 'POST', {
			action: 'login', lgname: name, lgpassword: password, lgtoken: res.query.tokens.logintoken
		} );
	} ).then( function ( res ) {
		if ( !res.login || res.login.result !== 'Success' ) {
			throw new Error( 'sign-in refused: ' + ( res.login ? res.login.result + ' ' + ( res.login.reason || '' ) :
				JSON.stringify( res ).slice( 0, 200 ) ) );
		}
		return res.login.lgusername;
	} );
}

/**
 * The scripts as they are on Commons now. Read through the API and not with
 * action=raw: the raw address is cached for up to 14 days under every spelling
 * but the one an edit purges, and on 2026-12-17 it served a version replaced
 * an hour before.
 */
function sources( client, names ) {
	if ( scriptsFrom ) {
		return Promise.resolve( names.map( function ( name ) {
			return fs.readFileSync( scriptsFrom + '/' + name, 'utf8' );
		} ) );
	}
	var titles = names.map( function ( name ) {
		return 'User:Wilfredor/' + name;
	} );
	return client.request( 'GET', {
		action: 'query', prop: 'revisions', rvprop: 'content|ids', rvslots: 'main', titles: titles.join( '|' )
	} ).then( function ( res ) {
		var byTitle = {};
		( ( res.query || {} ).pages || [] ).forEach( function ( p ) {
			var rev = ( p.revisions || [] )[ 0 ];
			byTitle[ p.title ] = rev && rev.slots && rev.slots.main && rev.slots.main.content;
		} );
		return titles.map( function ( title ) {
			if ( !byTitle[ title ] ) {
				throw new Error( title + ' could not be read' );
			}
			return byTitle[ title ];
		} );
	} );
}

/** A script as a module, the way its tests load it. */
function asModule( text, name ) {
	var m = new Module( name );
	m._compile( text, name );
	return m.exports;
}

function main() {
	var client = new Client( COMMONS ),
		user = null,
		errors = 0;
	// Inside a promise, so that a file that cannot be read stops the run as
	// any other failure to start does.
	var started = Promise.resolve().then( function () {
		if ( !credFile ) {
			return null;
		}
		var got = readCredentials( credFile );
		return login( client, got.COMMONS_USER, got.COMMONS_PASSWORD );
	} );
	return started.then( function ( name ) {
		if ( checkOnly ) {
			if ( !name ) {
				throw new Error( 'no --credentials given' );
			}
			out( 'signed in as ' + name + ' (check only)' );
			return 'checked';
		}
		if ( !name && !dryRun ) {
			throw new Error( 'no --credentials given: only --dry-run runs without signing in' );
		}
		user = name || arg( '--user' ) || 'Wilfredor';
		out( ( name ? 'signed in as ' + name : 'not signed in' ) + ( dryRun ? ', dry run' : '' ) +
			( parts ? ', parts: ' + ( parts.join( ', ' ) || 'none' ) : '' ) );
		var commons = new Api( client );
		global.mw = makeMw( commons, user );
		global.window = global;
		// Some scripts read Wikidata with fetch. In a browser it goes with the
		// browser's User-Agent; Node's own is refused by Wikimedia, and the
		// script then falls back quietly (a VI scope named by its category
		// instead of its label, seen on 2026-12-17). So ours goes with it.
		if ( typeof global.fetch === 'function' && !global.fetch.withAgent ) {
			var plainFetch = global.fetch;
			global.fetch = function ( url, init ) {
				init = Object.assign( {}, init );
				init.headers = Object.assign( { 'User-Agent': AGENT, 'Api-User-Agent': AGENT }, init.headers );
				init.signal = init.signal || AbortSignal.timeout( 60000 );
				return tracked( plainFetch( url, init ) );
			};
			global.fetch.withAgent = true;
		}
		return sources( client, [ 'fpc-archiver.js', 'commons-nominator.js', 'commons-promotion-filer.js',
			'commons-sweep.js' ] ).then( function ( texts ) {
			// The two that offer their work through mw.hook run as page
			// scripts: no `module` in sight, so they take their browser path.
			vm.runInThisContext( texts[ 0 ], { filename: 'fpc-archiver.js' } );
			vm.runInThisContext( texts[ 1 ], { filename: 'commons-nominator.js' } );
			var filer = asModule( texts[ 2 ], 'commons-promotion-filer.js' ),
				sweep = asModule( texts[ 3 ], 'commons-sweep.js' );
			function offered( hookName ) {
				return new Promise( function ( resolve, reject ) {
					var got = false;
					mw.hook( hookName ).add( function ( api ) {
						got = true;
						resolve( api );
					} );
					if ( !got ) {
						reject( new Error( hookName + ' was not offered: is the deployed script that version?' ) );
					}
				} );
			}
			var ui = {
				log: function ( icon, text, title ) {
					if ( icon === '✗' ) {
						errors++;
					}
					out( icon + ' ' + ( title ? title + ': ' : '' ) + text );
				},
				progress: function () {}
			};
			return sweep.runSweep( {
				api: commons, user: user, ui: ui, dryRun: dryRun, parts: parts, guard: guard,
				options: options(),
				// run.sh kills it at one hour. Before that it stops by itself,
				// between two items, and the rest is for the next day.
				shouldStop: function () {
					var late = Date.now() - began > STOP_AFTER_MS;
					if ( late && !toldLate ) {
						toldLate = true;
						out( '⚠ Se acabó el tiempo de esta pasada; el resto queda para la próxima.' );
					}
					return late;
				},
				archiver: function () {
					return offered( 'fpcArchiver.api' );
				},
				nominator: function () {
					return offered( 'commonsNominator.api' );
				},
				filer: function () {
					return Promise.resolve( filer.offered() );
				}
			} );
		} );
	} ).then( function ( lines ) {
		if ( lines === 'checked' ) {
			return 0;
		}
		lines.forEach( function ( line ) {
			out( '= ' + line );
		} );
		errors += unhandled;
		if ( errors && !lines.length ) {
			// Not one part finished: the network went, most likely. As a run
			// that could not start, it is tried again.
			out( 'finished with nothing done' );
			return 1;
		}
		out( errors ? 'finished with ' + errors + ' error(s)' : 'finished' );
		return errors ? 2 : 0;
	}, function ( err ) {
		out( '✗ stopped: ' + ( ( err && ( err.message || ( err.data && err.data.error && err.data.error.info ) ||
			err.code ) ) || String( err ) ) );
		return 1;
	} );
}

// Until main() says otherwise: a run that just drains away did not finish.
process.exitCode = 1;
main().then( function ( code ) {
	process.exitCode = code;
	// The scripts may leave a timer behind; nothing is waited for past here.
	setTimeout( function () {
		process.exit( code );
	}, 1000 ).unref();
} );
