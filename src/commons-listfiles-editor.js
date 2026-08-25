// [[Category:User scripts by Wilfredor|commons-listfiles-editor]] <nowiki>
/**
 * Commons ListFiles Editor — rename, describe and categorise from the list.
 *
 * Why this exists
 * ---------------
 * [[Special:ListFiles]] shows a hundred of your files at once with their
 * thumbnails, which is exactly the view in which you notice that twelve of them
 * are called "Untitled-2.jpg", that a description is in the wrong language, or
 * that a whole shoot never got its category. Acting on any of it meant opening
 * each file page, editing, going back, losing your place, and doing it again.
 *
 * So the editing happens here. Every row gets a form that renames the file,
 * rewrites the description and edits the categories, and a bar at the top does
 * a category to every ticked file at once.
 *
 * What it does NOT do
 * -------------------
 * The "Description" column of that table is the UPLOAD COMMENT — the summary
 * typed when the file was sent — and MediaWiki keeps it in the image table,
 * where nothing can edit it. The description this script writes is the one on
 * the file page, inside {{Information}}, which is the one readers see.
 *
 * Every page edit is SURGICAL: the description parameter and the category lines
 * are replaced where they stand and the rest of the page is left byte for byte
 * as it was. A file page carries templates, assessments and structured data
 * that no script should rewrite because it was asked to fix a typo.
 *
 * Renaming uses action=move, which needs the filemover right, and leaves a
 * redirect behind by default because everything that links to the old name
 * keeps working that way.
 */
( function () {
	'use strict';

	var UI_MODULES = [
			'oojs-ui-core', 'oojs-ui-widgets',
			'oojs-ui.styles.icons-editing-core', 'oojs-ui.styles.icons-interactions',
			'oojs-ui.styles.icons-moderation', 'oojs-ui.styles.icons-movement',
			'mediawiki.widgets', 'mediawiki.widgets.CategoryMultiselectWidget',
			'mediawiki.api', 'mediawiki.util'
		],
		DEFAULT_MOVE_REASON = 'File renamed: the uploader asked for a name that ' +
			'describes what the file shows ([[COM:FR#1|criterion 1]])',
		api = null,
		overlay = null,
		rows = {};

	/* ------------------------------------------------------- wikitext */

	/**
	 * Split a template's inner text at the pipes that separate its parameters.
	 * A pipe inside a nested template or a link belongs to that one.
	 *
	 * @param {string} inner
	 * @return {Object[]} { text, start, end } for the name and each parameter
	 */
	function splitParams( inner ) {
		var out = [],
			depth = 0,
			from = 0,
			i = 0;
		while ( i < inner.length ) {
			var two = inner.slice( i, i + 2 );
			if ( two === '{{' || two === '[[' ) {
				depth++;
				i += 2;
				continue;
			}
			if ( two === '}}' || two === ']]' ) {
				depth = Math.max( 0, depth - 1 );
				i += 2;
				continue;
			}
			if ( inner.charAt( i ) === '|' && depth === 0 ) {
				out.push( { text: inner.slice( from, i ), start: from, end: i } );
				from = i + 1;
			}
			i++;
		}
		out.push( { text: inner.slice( from ), start: from, end: inner.length } );
		return out;
	}

	/**
	 * The first template of the page and where its text sits.
	 *
	 * @param {string} text
	 * @return {Object|null} { name, inner, innerStart, innerEnd }
	 */
	function firstTemplate( text ) {
		var s = String( text || '' ),
			depth = 0,
			start = -1,
			i = 0;
		while ( i < s.length ) {
			var two = s.slice( i, i + 2 );
			if ( two === '{{' ) {
				if ( depth === 0 ) {
					start = i;
				}
				depth++;
				i += 2;
				continue;
			}
			if ( two === '}}' ) {
				depth--;
				i += 2;
				if ( depth <= 0 && start >= 0 ) {
					var innerStart = start + 2,
						innerEnd = i - 2,
						inner = s.slice( innerStart, innerEnd ),
						name = splitParams( inner )[ 0 ].text.trim();
					// A heading is written {{int:filedesc}} and is not a
					// template of the page in any useful sense.
					if ( !/^(int|msg|#[a-z]+)\s*:/i.test( name ) ) {
						return { name: name, inner: inner,
							innerStart: innerStart, innerEnd: innerEnd };
					}
					depth = 0;
					start = -1;
				}
				continue;
			}
			i++;
		}
		return null;
	}

	/** Where the description parameter's VALUE sits in the page, or null. */
	function descriptionSpan( text ) {
		var tpl = firstTemplate( text );
		if ( !tpl ) {
			return null;
		}
		var parts = splitParams( tpl.inner ),
			found = null;
		parts.slice( 1 ).forEach( function ( part ) {
			if ( found ) {
				return;
			}
			var eq = part.text.indexOf( '=' );
			if ( eq === -1 ) {
				return;
			}
			if ( part.text.slice( 0, eq ).trim().toLowerCase() !== 'description' ) {
				return;
			}
			found = {
				start: tpl.innerStart + part.start + eq + 1,
				end: tpl.innerStart + part.end,
				value: part.text.slice( eq + 1 )
			};
		} );
		return found;
	}

	/**
	 * The description as the editor should show it: one text per language.
	 *
	 * @param {string} text Page wikitext
	 * @return {Object[]} { lang, text }, possibly empty
	 */
	function readDescriptions( text ) {
		var span = descriptionSpan( text );
		if ( !span ) {
			return [];
		}
		var value = span.value.trim(),
			out = [],
			re = /\{\{\s*([a-z][a-z-]{1,11})\s*\|\s*(?:1\s*=\s*)?([\s\S]*?)\}\}(?=\s*(?:\{\{|$))/gi,
			m;
		while ( ( m = re.exec( value ) ) !== null ) {
			out.push( { lang: m[ 1 ].toLowerCase(), text: m[ 2 ].trim() } );
		}
		if ( !out.length && value ) {
			out.push( { lang: '', text: value } );
		}
		return out;
	}

	/**
	 * Put a description back, touching nothing else on the page.
	 *
	 * @param {string} text Page wikitext
	 * @param {Object[]} descriptions { lang, text }
	 * @return {string}
	 */
	function writeDescriptions( text, descriptions ) {
		var span = descriptionSpan( text );
		if ( !span ) {
			return text;
		}
		var value = ( descriptions || [] ).filter( function ( d ) {
			return String( d.text || '' ).trim();
		} ).map( function ( d ) {
			var body = String( d.text ).trim();
			return d.lang ? '{{' + d.lang + '|1=' + body + '}}' : body;
		} ).join( '\n' ),
			// The spaces and newlines around the old value are the page's
			// formatting, not part of the description. Dropping them would put
			// |description= and |date= on one line and show up as a change in
			// every diff for ever after.
			lead = ( span.value.match( /^[ \t]*/ ) || [ '' ] )[ 0 ],
			trail = ( span.value.match( /[ \t\n]*$/ ) || [ '' ] )[ 0 ];
		return text.slice( 0, span.start ) + lead + value + trail +
			text.slice( span.end );
	}

	/**
	 * Every category the page carries, in the order it carries them.
	 *
	 * @param {string} text
	 * @return {string[]}
	 */
	function readCategories( text ) {
		var out = [];
		String( text || '' ).replace(
			/\[\[\s*[Cc]ategory\s*:\s*([^\]|]+?)\s*(?:\|[^\]]*)?\]\]/g,
			function ( all, name ) {
				out.push( name.replace( /_/g, ' ' ).trim() );
				return all;
			}
		);
		return out;
	}

	/**
	 * Write a new set of categories.
	 *
	 * The ones that stay keep their place and their sort key: a category with
	 * "|*" on it is sorted deliberately and rewriting it as a plain link would
	 * quietly change how the file sits in that category. Only the removed ones
	 * go, and the new ones are appended.
	 *
	 * @param {string} text
	 * @param {string[]} wanted
	 * @return {string}
	 */
	function writeCategories( text, wanted ) {
		var keep = {},
			seen = {};
		( wanted || [] ).forEach( function ( name ) {
			keep[ String( name ).replace( /_/g, ' ' ).trim().toLowerCase() ] = true;
		} );
		var out = String( text || '' ).replace(
			/[ \t]*\[\[\s*[Cc]ategory\s*:\s*([^\]|]+?)\s*(?:\|[^\]]*)?\]\][ \t]*\n?/g,
			function ( all, name ) {
				var key = name.replace( /_/g, ' ' ).trim().toLowerCase();
				if ( !keep[ key ] ) {
					return '';               // taken off
				}
				seen[ key ] = true;
				return all;
			}
		);
		var added = ( wanted || [] ).filter( function ( name ) {
			return !seen[ String( name ).replace( /_/g, ' ' ).trim().toLowerCase() ];
		} );
		if ( !added.length ) {
			return out;
		}
		return out.replace( /\s*$/, '\n' ) + added.map( function ( name ) {
			return '[[Category:' + String( name ).replace( /_/g, ' ' ).trim() + ']]';
		} ).join( '\n' ) + '\n';
	}

	/**
	 * Why this new name would be refused, or null.
	 *
	 * The same rules MediaWiki applies, checked here so a rename is not sent
	 * only to come back as an error code.
	 *
	 * @param {string} name Without the File: prefix
	 * @param {string} current The name it has now
	 * @return {string|null}
	 */
	function renameProblem( name, current ) {
		var value = String( name || '' ).trim();
		if ( !value ) {
			return 'A file needs a name.';
		}
		if ( value === String( current || '' ).trim() ) {
			return null;                     // nothing to do is not a problem
		}
		if ( /[#<>\[\]|{}]/.test( value ) ) {
			return 'A title cannot contain # < > [ ] | { or }.';
		}
		var dot = value.lastIndexOf( '.' );
		if ( dot <= 0 || dot === value.length - 1 ) {
			return 'The name needs to keep its file extension.';
		}
		if ( value.slice( dot + 1 ).toLowerCase() !==
			String( current || '' ).slice( String( current ).lastIndexOf( '.' ) + 1 )
				.toLowerCase() ) {
			return 'The extension has to stay the same: it describes what the ' +
				'file IS, and Commons refuses a rename that changes it.';
		}
		return null;
	}

	/* ----------------------------------------------------------- api */

	function readPage( title ) {
		return api.get( {
			action: 'query', prop: 'revisions', rvprop: 'content|timestamp',
			rvslots: 'main', titles: title, formatversion: 2, curtimestamp: 1
		} ).then( function ( data ) {
			var page = ( ( data.query || {} ).pages || [] )[ 0 ] || {},
				rev = ( page.revisions || [] )[ 0 ] || {};
			if ( page.missing ) {
				return $.Deferred().reject( 'missing' ).promise();
			}
			return {
				text: ( ( rev.slots || {} ).main || {} ).content || '',
				timestamp: rev.timestamp,
				start: data.curtimestamp
			};
		} );
	}

	function savePage( title, text, summary, page ) {
		return api.postWithEditToken( {
			action: 'edit', title: title, text: text, summary: summary,
			// Refuse to write over an edit made while this form was open.
			basetimestamp: page.timestamp, starttimestamp: page.start,
			nocreate: 1, formatversion: 2
		} );
	}

	function moveFile( from, to, reason, leaveRedirect ) {
		var params = {
			action: 'move', from: from, to: to, reason: reason,
			movetalk: 1, ignorewarnings: 0, formatversion: 2
		};
		if ( !leaveRedirect ) {
			params.noredirect = 1;
		}
		return api.postWithEditToken( params );
	}

	/* ------------------------------------------------------------ ui */

	function fileTitleOf( tr ) {
		var link = tr.querySelector( '.TablePager_col_img_name a[title^="File:"]' );
		return link ? link.getAttribute( 'title' ) : null;
	}

	/**
	 * The form for one file, built the first time it is asked for.
	 *
	 * @param {HTMLElement} tr The row it belongs to
	 * @param {string} title Full title, with the File: prefix
	 */
	function RowEditor( tr, title ) {
		this.tr = tr;
		this.title = title;
		this.loaded = false;
		this.$panel = $( '<div>' ).addClass( 'clf-panel' ).hide();
		this.$row = $( '<tr>' ).addClass( 'clf-row' ).append(
			$( '<td>' ).attr( 'colspan', tr.children.length ).append( this.$panel )
		);
		$( tr ).after( this.$row );
	}

	RowEditor.prototype.toggle = function () {
		if ( this.$panel.is( ':visible' ) ) {
			this.$panel.hide();
			return;
		}
		this.$panel.show();
		if ( !this.loaded ) {
			this.load();
		}
	};

	RowEditor.prototype.load = function () {
		var self = this;
		this.loaded = true;
		this.$panel.empty().append( $( '<div>' ).addClass( 'clf-loading' )
			.text( 'Reading ' + this.title + '…' ) );
		readPage( this.title ).then( function ( page ) {
			self.page = page;
			self.build( page );
		}, function ( code ) {
			self.$panel.empty().append( $( '<div>' ).addClass( 'clf-bad' )
				.text( 'Could not read the page: ' + code ) );
		} );
	};

	RowEditor.prototype.build = function ( page ) {
		var self = this,
			bare = this.title.replace( /^File:/, '' ),
			descriptions = readDescriptions( page.text ),
			first = descriptions[ 0 ] || { lang: 'en', text: '' };

		this.fName = new OO.ui.TextInputWidget( { value: bare } );
		this.fReason = new OO.ui.TextInputWidget( {
			value: DEFAULT_MOVE_REASON, disabled: true
		} );
		this.keepRedirect = new OO.ui.CheckboxInputWidget( { selected: true } );
		this.fName.on( 'change', function () {
			var changed = self.fName.getValue().trim() !== bare;
			self.fReason.setDisabled( !changed );
			self.nameField.setNotices(
				changed ? [ 'Renaming leaves a redirect unless you untick it, so ' +
					'nothing that links to the old name breaks.' ] : [] );
		} );
		this.nameField = new OO.ui.FieldLayout( this.fName, {
			label: 'Name', align: 'top'
		} );

		this.fLang = new OO.ui.TextInputWidget( {
			value: first.lang || 'en', classes: [ 'clf-lang' ]
		} );
		this.fDesc = new OO.ui.MultilineTextInputWidget( {
			value: first.text, rows: 3, autosize: true
		} );
		this.otherLanguages = descriptions.slice( 1 );

		this.fCats = new mw.widgets.CategoryMultiselectWidget( {
			api: new mw.Api(), $overlay: overlay || true
		} );
		this.fCats.setValue( readCategories( page.text ) );

		// What the page said when it was opened. "Edited" means the user
		// changed one of these, NOT that the writer would produce different
		// bytes: a description stored as {{pt-br|text}} comes back out as
		// {{pt-br|1=text}}, which is safer and is still not a change anybody
		// asked for. Comparing values instead of bytes is what stops an
		// untouched row from claiming it has unsaved work.
		this.original = {
			name: bare,
			lang: first.lang || 'en',
			text: first.text,
			categories: readCategories( page.text ).join( '\u001f' )
		};

		// The toolbar's count is this question asked of every open row, so it
		// has to be asked again whenever any of them changes.
		[ this.fName, this.fLang, this.fDesc, this.fCats ].forEach( function ( widget ) {
			widget.on( 'change', refreshGlobalSave );
		} );

		this.save = new OO.ui.ButtonWidget( {
			label: 'Save', flags: [ 'primary', 'progressive' ]
		} );
		this.save.on( 'click', function () {
			self.saveNow();
		} );
		this.cancel = new OO.ui.ButtonWidget( { label: 'Close', framed: false } );
		this.cancel.on( 'click', function () {
			self.$panel.hide();
		} );
		this.status = new OO.ui.LabelWidget( { label: '' } );
		this.status.$element.addClass( 'clf-status' );

		var langAndDesc = new OO.ui.Widget( { classes: [ 'clf-desc-line' ] } );
		langAndDesc.$element.append( this.fLang.$element, this.fDesc.$element );

		this.$panel.empty().append( new OO.ui.FieldsetLayout( {
			classes: [ 'clf-fields' ],
			items: [
				this.nameField,
				new OO.ui.FieldLayout( this.fReason, {
					label: 'Reason for the rename', align: 'top'
				} ),
				new OO.ui.FieldLayout( this.keepRedirect, {
					label: 'Leave a redirect behind', align: 'inline'
				} ),
				new OO.ui.FieldLayout( langAndDesc, {
					label: 'Description', align: 'top',
					help: 'The description on the file page, inside ' +
						'{{Information}}. The "Description" column of this table ' +
						'is the upload comment, which nothing can edit.'
				} ),
				new OO.ui.FieldLayout( this.fCats, {
					label: 'Categories', align: 'top'
				} )
			]
		} ).$element );
		if ( this.otherLanguages.length ) {
			this.$panel.append( $( '<div>' ).addClass( 'clf-note' ).text(
				'This file also has a description in ' +
				this.otherLanguages.map( function ( d ) {
					return d.lang;
				} ).join( ', ' ) + '. Those are left exactly as they are.' ) );
		}
		this.$panel.append( $( '<div>' ).addClass( 'clf-actions' ).append(
			this.save.$element, this.cancel.$element, this.status.$element
		) );
	};

	/** Say something in the row's own status line. */
	RowEditor.prototype.say = function ( text, kind ) {
		this.status.setLabel( text );
		this.status.$element.removeClass( 'clf-bad clf-ok' )
			.addClass( kind ? 'clf-' + kind : '' );
	};

	/**
	 * What this row would save, or null when it would save nothing.
	 *
	 * The single place that decides what "edited" means, so the row's own Save
	 * and the one that saves the lot cannot disagree about it — and so the
	 * count in the toolbar is the same question, asked cheaply.
	 *
	 * @return {Object|null} { bare, wanted, text, changedPage }
	 */
	RowEditor.prototype.pending = function () {
		if ( !this.page || !this.fName ) {
			return null;                     // never opened, so never edited
		}
		var bare = this.title.replace( /^File:/, '' ),
			wanted = this.fName.getValue().trim(),
			lang = this.fLang.getValue().trim().toLowerCase(),
			body = this.fDesc.getValue(),
			cats = this.fCats.getValue(),
			untouched = this.original &&
				wanted === this.original.name &&
				lang === this.original.lang &&
				body === this.original.text &&
				cats.join( '\u001f' ) === this.original.categories;
		if ( untouched ) {
			return null;
		}
		var descriptions = [ { lang: lang, text: body } ].concat( this.otherLanguages ),
			text = writeCategories(
				writeDescriptions( this.page.text, descriptions ), cats
			);
		if ( text === this.page.text && wanted === bare ) {
			return null;
		}
		return { bare: bare, wanted: wanted, text: text,
			changedPage: text !== this.page.text };
	};

	/** Saved, so get out of the way and say so where it will be seen. */
	RowEditor.prototype.finish = function ( message ) {
		var self = this;
		this.loaded = false;                 // read it again if it is reopened
		mw.notify( message );
		this.$panel.hide();
		$( this.tr ).addClass( 'clf-just-saved' );
		setTimeout( function () {
			$( self.tr ).removeClass( 'clf-just-saved' );
		}, 2500 );
		refreshGlobalSave();
	};

	/**
	 * Write this row's changes.
	 *
	 * Resolves either way, with whether it worked: the caller saving forty rows
	 * must not stop at the first one Commons refuses.
	 *
	 * @return {jQuery.Promise} resolving to true when it was saved
	 */
	RowEditor.prototype.saveNow = function () {
		var self = this,
			job = this.pending();
		if ( !job ) {
			return $.Deferred().resolve( true ).promise();
		}
		var problem = renameProblem( job.wanted, job.bare );
		if ( problem ) {
			this.$panel.show();
			this.say( problem, 'bad' );
			return $.Deferred().resolve( false ).promise();
		}
		this.save.setDisabled( true );
		this.say( 'Saving…' );

		// The page edit goes FIRST, while the title it was read from still
		// exists. Renaming first would leave the edit writing to a redirect.
		var chain = $.Deferred().resolve().promise();
		if ( job.changedPage ) {
			chain = chain.then( function () {
				return savePage( self.title, job.text,
					'Description and categories edited from [[Special:ListFiles]] ' +
					'(via [[User:Wilfredor/commons-listfiles-editor.js|listfiles-editor]])',
					self.page );
			} );
		}
		if ( job.wanted !== job.bare ) {
			chain = chain.then( function () {
				return moveFile( self.title, 'File:' + job.wanted,
					self.fReason.getValue().trim() || DEFAULT_MOVE_REASON,
					self.keepRedirect.isSelected() );
			} ).then( function () {
				self.title = 'File:' + job.wanted;
				var link = self.tr.querySelector( '.TablePager_col_img_name a' );
				if ( link ) {
					link.textContent = job.wanted;
					link.setAttribute( 'title', self.title );
					link.setAttribute( 'href', mw.util.getUrl( self.title ) );
				}
			} );
		}

		return chain.then( function () {
			self.save.setDisabled( false );
			self.finish( 'Saved ' + job.wanted );
			return true;
		}, function ( code, result ) {
			// A failure keeps the form open on purpose: it holds the only copy
			// of what was typed.
			self.save.setDisabled( false );
			self.$panel.show();
			self.say( 'Failed: ' + code +
				( result && result.error ? ' — ' + result.error.info : '' ), 'bad' );
			return $.Deferred().resolve( false ).promise();
		} );
	};

	/* ------------------------------------------------- the whole list */

	function eachRow( fn ) {
		Array.prototype.forEach.call(
			document.querySelectorAll( 'table.listfiles tbody tr' ),
			function ( tr ) {
				if ( tr.classList.contains( 'clf-row' ) ) {
					return;                  // one of ours
				}
				var title = fileTitleOf( tr );
				if ( title ) {
					fn( tr, title );
				}
			}
		);
	}

	/**
	 * Every row that has something waiting to be written.
	 *
	 * @return {Object[]} RowEditors
	 */
	function editedRows() {
		return Object.keys( rows ).map( function ( title ) {
			return rows[ title ].editor;
		} ).filter( function ( editor ) {
			return editor.pending();
		} );
	}

	var globalSave = null;

	function refreshGlobalSave() {
		if ( !globalSave ) {
			return;
		}
		var count = editedRows().length;
		globalSave.toggle( count > 0 );
		globalSave.setLabel( 'Save ' + plural( count, 'edited file' ) );
	}

	/**
	 * Write every row that was edited, one after another.
	 *
	 * Sequential, and it does NOT stop at the first refusal: forty rows saved
	 * except one is a result the user can act on, while "it stopped somewhere"
	 * is not. Each row reports for itself; the ones that failed stay open with
	 * the reason in them.
	 *
	 * @param {Function} onProgress
	 * @return {jQuery.Promise} resolving to how many failed
	 */
	function saveEveryRow( onProgress ) {
		var todo = editedRows(),
			failed = 0,
			done = 0;
		return todo.reduce( function ( chain, editor ) {
			return chain.then( function () {
				return editor.saveNow().then( function ( ok ) {
					done++;
					if ( !ok ) {
						failed++;
					}
					onProgress( done, todo.length, editor.title );
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			refreshGlobalSave();
			return failed;
		} );
	}

	function tickedTitles() {
		return Object.keys( rows ).filter( function ( title ) {
			return rows[ title ].check && rows[ title ].check.isSelected();
		} );
	}

	/**
	 * Add or remove one category across every ticked file.
	 *
	 * One page at a time on purpose: this is somebody's watchlist and somebody
	 * else's recent changes, and forty simultaneous edits from a script read as
	 * a bot that was not asked for.
	 *
	 * @param {string} category
	 * @param {boolean} remove
	 * @param {Function} onProgress
	 * @return {jQuery.Promise}
	 */
	function categoriseAll( category, remove, onProgress ) {
		var titles = tickedTitles(),
			done = 0,
			failed = [];
		return titles.reduce( function ( chain, title ) {
			return chain.then( function () {
				return readPage( title ).then( function ( page ) {
					var current = readCategories( page.text ),
						low = category.toLowerCase(),
						has = current.some( function ( name ) {
							return name.toLowerCase() === low;
						} ),
						wanted;
					if ( remove ) {
						if ( !has ) {
							done++;
							onProgress( done, titles.length, title, 'not in it' );
							return null;
						}
						wanted = current.filter( function ( name ) {
							return name.toLowerCase() !== low;
						} );
					} else {
						if ( has ) {
							done++;
							onProgress( done, titles.length, title, 'already there' );
							return null;
						}
						wanted = current.concat( [ category ] );
					}
					return savePage( title, writeCategories( page.text, wanted ),
						( remove ? 'Removing [[Category:' : 'Adding [[Category:' ) +
						category + ']] (via ' +
						'[[User:Wilfredor/commons-listfiles-editor.js|listfiles-editor]])',
						page ).then( function () {
						done++;
						onProgress( done, titles.length, title, remove ? 'removed' : 'added' );
					} );
				} ).fail( function ( code ) {
					failed.push( title + ': ' + code );
					done++;
					onProgress( done, titles.length, title, 'failed' );
				} );
			} );
		}, $.Deferred().resolve().promise() ).then( function () {
			return failed;
		} );
	}

	function buildToolbar() {
		var input = new mw.widgets.CategoryMultiselectWidget( {
				api: new mw.Api(), $overlay: overlay || true
			} ),
			add = new OO.ui.ButtonWidget( {
				label: 'Add to the ticked files', icon: 'add', flags: [ 'progressive' ]
			} ),
			drop = new OO.ui.ButtonWidget( {
				label: 'Remove from them', icon: 'subtract', flags: [ 'destructive' ]
			} ),
			all = new OO.ui.ButtonWidget( { label: 'Tick all', framed: false } ),
			status = new OO.ui.LabelWidget( { label: '' } );

		// Editing ten rows and pressing Save ten times is the thing this
		// script was supposed to end, not reproduce one level up. The row's own
		// Save stays for the file you came to fix; this one is for the session.
		globalSave = new OO.ui.ButtonWidget( {
			label: 'Save 0 edited files', icon: 'check', flags: [ 'primary', 'progressive' ]
		} );
		globalSave.toggle( false );
		globalSave.on( 'click', function () {
			globalSave.setDisabled( true );
			saveEveryRow( function ( done, total, title ) {
				status.setLabel( done + '/' + total + '  ' +
					title.replace( /^File:/, '' ) );
			} ).then( function ( failed ) {
				globalSave.setDisabled( false );
				status.setLabel( failed ?
					plural( failed, 'file' ) + ' could not be saved; ' +
						'those rows are still open with the reason in them' :
					'All saved.' );
			} );
		} );

		function run( remove ) {
			var names = input.getValue();
			if ( !names.length ) {
				status.setLabel( 'Name a category first.' );
				return;
			}
			if ( !tickedTitles().length ) {
				status.setLabel( 'Tick the files it should apply to.' );
				return;
			}
			add.setDisabled( true );
			drop.setDisabled( true );
			var category = names[ 0 ];
			categoriseAll( category, remove, function ( done, total, title, what ) {
				status.setLabel( done + '/' + total + '  ' +
					title.replace( /^File:/, '' ) + ' — ' + what );
			} ).then( function ( failed ) {
				add.setDisabled( false );
				drop.setDisabled( false );
				status.setLabel( failed.length ?
					plural( failed.length, 'file' ) + ' failed: ' + failed.join( '; ' ) :
					'Done.' );
			} );
		}

		add.on( 'click', function () {
			run( false );
		} );
		drop.on( 'click', function () {
			run( true );
		} );
		all.on( 'click', function () {
			var target = tickedTitles().length !== Object.keys( rows ).length;
			Object.keys( rows ).forEach( function ( title ) {
				rows[ title ].check.setSelected( target );
			} );
		} );

		var bar = $( '<div>' ).addClass( 'clf-toolbar' ).append(
			$( '<span>' ).addClass( 'clf-toolbar-label' )
				.text( 'A category, for every ticked file:' ),
			input.$element, add.$element, drop.$element, all.$element,
			globalSave.$element, status.$element
		);
		$( 'table.listfiles' ).before( bar );
	}

	function plural( n, word ) {
		return n + ' ' + word + ( n === 1 ? '' : 's' );
	}

	function decorate() {
		eachRow( function ( tr, title ) {
			if ( rows[ title ] ) {
				return;
			}
			var editor = new RowEditor( tr, title ),
				check = new OO.ui.CheckboxInputWidget(),
				button = new OO.ui.ButtonWidget( {
					icon: 'edit', framed: false,
					title: 'Rename, describe and categorise it here'
				} );
			button.on( 'click', function () {
				editor.toggle();
			} );
			var cell = tr.querySelector( '.TablePager_col_img_name' );
			if ( cell ) {
				$( cell ).prepend( check.$element, button.$element );
			}
			rows[ title ] = { editor: editor, check: check };
		} );
	}

	var CSS = [
		'.clf-toolbar{display:flex;gap:.5em;align-items:center;flex-wrap:wrap;' +
			'margin:.6em 0;padding:.5em;border:1px solid var(--border-color-base,#c8ccd1);' +
			'border-radius:2px}',
		'.clf-toolbar-label{font-weight:bold}',
		'.clf-toolbar .oo-ui-widget{max-width:28em}',
		'.clf-panel{padding:.6em 0}',
		'.clf-fields{max-width:52em}',
		'.clf-desc-line{display:flex;gap:.5em;align-items:flex-start}',
		'.clf-desc-line .clf-lang{flex:0 0 5em}',
		'.clf-desc-line .oo-ui-multilineTextInputWidget{flex:1 1 auto}',
		'.clf-actions{display:flex;gap:.6em;align-items:center;margin-top:.5em}',
		'.clf-status{font-size:.9em}',
		'.clf-ok{color:#14866d}',
		'.clf-bad{color:#bf3c2c}',
		'.clf-note{font-size:.9em;color:#54595d;margin:.3em 0}',
		'.clf-loading{color:#54595d}',
		'.clf-just-saved{background:#d5fdf4;transition:background 1s ease-out}',
		'table.listfiles .TablePager_col_img_name .oo-ui-buttonWidget{margin-right:.3em}'
	].join( '\n' );

	/* --------------------------------------------------------- boot */

	if ( typeof module !== 'undefined' && module.exports ) {
		module.exports = {
			splitParams: splitParams,
			firstTemplate: firstTemplate,
			descriptionSpan: descriptionSpan,
			readDescriptions: readDescriptions,
			writeDescriptions: writeDescriptions,
			readCategories: readCategories,
			writeCategories: writeCategories,
			renameProblem: renameProblem
		};
		return;
	}

	if ( typeof mw === 'undefined' ) {
		return;
	}
	// Loaded twice — from common.js and from a gadget, or by a second
	// mw.loader.load — this would build a second toolbar and a second button in
	// every row. Measured while testing: four loads, four toolbars.
	if ( window.commonsListFilesEditorLoaded ) {
		return;
	}
	window.commonsListFilesEditorLoaded = true;
	var special = mw.config.get( 'wgCanonicalSpecialPageName' );
	if ( special !== 'Listfiles' && special !== 'ListFiles' &&
		special !== 'MyUploads' ) {
		return;
	}
	if ( mw.config.get( 'wgUserName' ) === null ) {
		return;
	}

	// Stamped by upload_fpc_scripts.py as it deploys.
	var SCRIPT_VERSION = 'dev',
		uiStarted = false;

	function startUi() {
		if ( uiStarted ) {
			return;
		}
		mw.loader.using( UI_MODULES ).then( function () {
			if ( uiStarted ) {
				return;
			}
			uiStarted = true;
			build();
		} );
	}

	// A tab that is not being rendered never runs requestAnimationFrame, and
	// MediaWiki flushes its stylesheets from inside one, so an icon module can
	// sit in 'executing' for ever and mw.loader.using() never resolves.
	// Measured on 2026-08-25 in a background tab: three icon modules stuck,
	// no toolbar, no error. Opening a file list in a background tab is
	// ordinary, so the load is tried again the moment the tab is looked at.
	document.addEventListener( 'visibilitychange', function () {
		if ( !document.hidden ) {
			startUi();
		}
	} );
	startUi();

	function build() {
		api = new mw.Api( {
			parameters: {
				assert: 'user', assertuser: mw.config.get( 'wgUserName' )
			}
		} );
		mw.util.addCSS( CSS );
		overlay = $( '<div>' ).addClass( 'clf-overlay' ).appendTo( document.body );
		if ( !document.querySelector( 'table.listfiles' ) ) {
			return;
		}
		console.info( '[listfiles-editor] build ' + SCRIPT_VERSION + ' — ready' );
		buildToolbar();
		decorate();
		// Editing is batched now, so leaving the page can throw work away. The
		// browser only allows this warning when there IS something to lose.
		window.addEventListener( 'beforeunload', function ( e ) {
			if ( editedRows().length ) {
				e.preventDefault();
				e.returnValue = '';
			}
		} );
	}
}() );
// </nowiki>
