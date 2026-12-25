// Commons Sweep: panel page (view "commonssweep") for the daily run of commons-sweep on this
// router, built with the panel's own components like the Site Report and DNS Protection pages.
// Text comes from /www/i18n/gl-sdk4-ui-commonssweep.<lang>.json through $t.
module.exports = (function () {
  var PARTS = ['fpc', 'qi', 'vi', 'file', 'queue', 'talk', 'sdc', 'report'];
  // What each part can be told, under its own switch.
  var OF_PART = {
    qi: [['qi_max', 'number', [1, 2, 3, 4, 5]], ['qi_queue', 'queue', 'Next QI Nominations by ']],
    vi: [['vi_max', 'number', [1, 2]], ['vi_queue', 'queue', 'Next VI Nominations by ']],
    queue: [['queue_max', 'number', [1, 5, 10, 20, 50]], ['fp_queue', 'queue', 'Next FP Nominations by ']],
    sdc: [['sdc_max', 'number', [5, 10, 20, 50]]],
    report: [['report_qi', 'switch'], ['report_vi', 'switch'], ['report_fp', 'switch'], ['report_uploads', 'switch']]
  };
  var PACES = [0, 3, 6, 12, 20];
  var TRIES = [1, 2, 4, 6, 8];
  var LOG_DAYS = [7, 30, 90, 365];
  var FIELDS = ['days', 'edits_per_minute', 'tries', 'log_days'];
  PARTS.forEach(function (p) { (OF_PART[p] || []).forEach(function (f) { FIELDS.push(f[0]); }); });
  var CONNECTIONS = ['telegram', 'ntfy', 'webhook'];
  var POLL_MS = 5000;
  var REFRESH_MS = 60000;

  var CSS = [
    '.commonssweep .cs-card+.cs-card{margin-top:20px}',
    '.commonssweep .cs-desc{display:flex;align-items:flex-start;padding:14px 15px;font-size:14px;line-height:1.4;border-radius:5px;color:var(--info);background-color:var(--info-background)}',
    '.commonssweep .cs-desc .icon-info{margin-right:14px;font-size:14px;line-height:1.4}',
    '.commonssweep .cs-desc p{margin:0}',
    '.commonssweep .cs-desc p+p{margin-top:6px}',
    '.commonssweep .cs-list>li{min-height:50px;padding:14px 15px;display:flex;justify-content:space-between;align-items:center;gap:10px;border-bottom:1px solid var(--divider)}',
    '.commonssweep .cs-list>li>div:first-child{flex:1;min-width:0;color:var(--text-weak);display:flex;align-items:center;font-size:14px}',
    '.commonssweep .cs-list>li>div:first-child .iconfont{font-size:14px;margin-left:4px}',
    '.commonssweep .cs-list>li>div:last-child{flex-shrink:0;text-align:right;font-size:14px;color:var(--text-regular)}',
    '.commonssweep .cs-list>li.is-sub>div:first-child{padding-left:16px}',
    '.commonssweep .cs-list .el-select{width:200px}',
    '.commonssweep .cs-state{display:inline-flex;align-items:center;gap:6px}',
    '.commonssweep .cs-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background-color:var(--text-weak)}',
    '.commonssweep .cs-dot.is-ok{background-color:var(--success)}',
    '.commonssweep .cs-dot.is-bad{background-color:var(--error)}',
    '.commonssweep .cs-dot.is-wait{background-color:var(--warning-hover)}',
    '.commonssweep .cs-btns{display:flex;justify-content:center;align-items:center;gap:10px;margin-top:20px}',
    '.commonssweep .cs-btns .gl-button,.commonssweep .cs-btns button{min-width:124px;height:36px}',
    '.commonssweep .cs-summary{margin:0;padding:10px 15px 0 31px;font-size:13px;line-height:20px;color:var(--text-regular)}',
    '.commonssweep .cs-summary li{list-style:disc}',
    '.commonssweep .cs-window{display:inline-flex;align-items:center;gap:8px}',
    '.commonssweep .cs-log{margin:12px 0 0;padding:12px 14px;max-height:480px;overflow:auto;border-radius:5px;background-color:var(--background-subtitle);' +
      'font:12px/18px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--text-regular);white-space:pre-wrap;word-break:break-word}',
    '.commonssweep .cs-log .is-bad{color:var(--error)}',
    '.commonssweep .cs-log .is-warn{color:var(--warning-hover)}',
    '.commonssweep .cs-log .is-ok{color:var(--success)}',
    '.commonssweep .cs-weak{color:var(--text-weak);font-size:13px}',
    '.commonssweep .cs-input{width:280px}',
    '.commonssweep .cs-list>li.is-deep>div:first-child{padding-left:36px;font-size:13px}',
    '.commonssweep .cs-list .cs-narrow .el-select{width:170px}',
    '.commonssweep .cs-list .cs-wide .el-select{width:280px}',
    '.commonssweep .cs-days{display:inline-flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}',
    '.commonssweep .cs-day{min-width:42px;height:30px;padding:0 6px;border:1px solid #b9bfcc;border-radius:5px;background:none;color:#868d9d;font-size:13px;cursor:pointer}',
    '.commonssweep .cs-day.is-on{border-color:var(--primary);color:var(--primary);font-weight:600}',
    '.commonssweep .cs-list>li.cs-setup{display:block;padding:0}',
    '.commonssweep .cs-list>li.cs-setup>.cs-conn{display:block;padding:12px 15px 16px 31px;text-align:left;font-size:13px;line-height:20px;color:var(--text-regular)}',
    '.commonssweep .cs-conn ol{margin:0 0 10px;padding-left:18px}',
    '.commonssweep .cs-conn ol li{list-style:decimal;display:list-item;min-height:0;padding:0;border:0}',
    '.commonssweep .cs-conn .cs-fields{display:flex;flex-wrap:wrap;align-items:center;gap:10px}',
    '.commonssweep .cs-acts{display:inline-flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:6px 12px}',
    '.commonssweep .cs-link{padding:0;border:0;background:none;color:var(--primary);font-size:14px;cursor:pointer}',
    '.commonssweep .cs-link:disabled{color:var(--text-weak);cursor:default}',
    '.commonssweep .cs-error{margin:16px 0 0;color:var(--error);font-size:14px}',
    '@media (max-width:537px){.commonssweep .cs-list>li{flex-wrap:wrap}.commonssweep .cs-list>li>div:last-child{flex-shrink:1;min-width:0}' +
      '.commonssweep .cs-list .cs-wide .el-select{width:240px}.commonssweep .cs-days{gap:4px}.commonssweep .cs-day{min-width:34px;padding:0 3px;font-size:12px}' +
      '.commonssweep .cs-list>li:has(.cs-days)>div:first-child,.commonssweep .cs-list>li:has(.cs-wide)>div:first-child{flex-basis:100%}' +
      '.commonssweep .cs-list>li:has(.cs-days)>div:last-child,.commonssweep .cs-list>li:has(.cs-wide)>div:last-child{margin-left:auto}}'
  ];

  function addCss() {
    var s = document.getElementById('commonssweep-css');
    if (!s) {
      s = document.createElement('style');
      s.id = 'commonssweep-css';
      document.head.appendChild(s);
    }
    s.textContent = CSS.join('\n');
  }

  function isCancel(e) {
    return !!(e && (e.__CANCEL__ || e.type === 'cancel' || /cancel/i.test(String(e.message || ''))));
  }

  function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function form(s) {
    var parts = {};
    PARTS.forEach(function (p) { parts[p] = !!(s.parts && s.parts[p]); });
    var out = { enabled: !!s.enabled, dry_run: !!s.dry_run, window_from: s.window_from, window_to: s.window_to, parts: parts };
    FIELDS.forEach(function (k) { out[k] = s[k]; });
    out.days = out.days || '1234567';
    return out;
  }

  function minutes(v) {
    var m = /^(\d\d):(\d\d)$/.exec(v || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
  }

  function typed() {
    return { telegram: { token: '', chat: '' }, ntfy: { server: '', topic: '', token: '' }, webhook: { url: '' } };
  }

  function randomTopic() {
    var a = new Uint8Array(12);
    window.crypto.getRandomValues(a);
    return 'commons-sweep-' + Array.prototype.map.call(a, function (n) { return (n % 36).toString(36); }).join('');
  }

  return {
    name: 'commonssweep',
    data: function () {
      return { info: null, settings: null, error: '', saving: false, starting: false, logDate: '', log: null,
        account: { user: '', password: '' }, accountTouched: false, savingAccount: false, checking: false, check: null,
        conn: typed(), open: '', busyConn: '', chats: [], connState: {} };
    },
    computed: {
      dirty: function () {
        return !!(this.info && this.settings && !same(this.settings, form(this.info.settings)));
      }
    },
    created: function () {
      this.alive = true;
      this.seq = 0;
      addCss();
      this.load();
    },
    beforeDestroy: function () {
      this.alive = false;
      clearTimeout(this.timer);
    },
    methods: {
      t: function (key, values) {
        return this.$t('commonssweep.' + key, values);
      },
      call: function (method, args) {
        return this.$rpcRequest('call', ['sid', 'commonssweep', method, args || {}]).then(function (r) {
          if (r && r.err_code) throw r;
          return r;
        });
      },
      load: function (reset) {
        var self = this;
        var seq = ++self.seq;
        clearTimeout(self.timer);
        return self.call('get').then(function (r) {
          if (!r || !r.settings) throw new Error('bad answer');
          if (!self.alive || seq !== self.seq) return;
          var before = self.info;
          var wasRunning = before && before.running;
          self.info = r;
          self.error = '';
          var next = form(r.settings);
          var edited = before && self.settings && !same(self.settings, form(before.settings));
          if (!self.settings || reset || !edited) self.settings = next;
          // The user name as saved, unless it is being typed; the password box is never filled.
          if (!self.accountTouched) self.account.user = (r.account && r.account.user) || '';
          var dates = r.dates || [];
          if (!self.logDate || dates.indexOf(self.logDate) === -1) self.logDate = dates[0] || '';
          // The log is read again each time: what was told is written after the run ends.
          if (self.logDate) self.loadLog();
          if (wasRunning && !r.running) {
            self.$message.closeAll();
            var code = r.last && r.last.code;
            if (code === 0) self.$message.success(self.t('run_done'));
            else if (code === 2) self.$message.warning(self.t('run_done_errors'));
            else self.$message.error(self.t('run_failed'));
          }
        }).catch(function (e) {
          if (self.alive && seq === self.seq && !isCancel(e)) self.error = self.t('load_error');
        }).then(function () {
          if (!self.alive || seq !== self.seq) return;
          var busy = self.starting || (self.info && self.info.running);
          self.timer = setTimeout(function () { self.load(); }, busy ? POLL_MS : REFRESH_MS);
        });
      },
      loadLog: function () {
        var self = this;
        var d = self.logDate;
        if (!d) { self.log = null; return; }
        self.call('log', { date: d }).then(function (r) {
          if (self.alive && d === self.logDate) self.log = r;
        }).catch(function () {});
      },
      save: function () {
        var self = this;
        var s = self.settings;
        if (minutes(s.window_to) - minutes(s.window_from) < 30) {
          self.$message.closeAll();
          self.$message.warning(self.t('window_short'));
          return;
        }
        self.saving = true;
        self.$message.closeAll();
        self.$message({ message: self.$t('msg.being_process'), iconClass: 'iconfont icon-loading', duration: 0 });
        self.call('set', JSON.parse(JSON.stringify(s))).then(function () {
          self.$message.closeAll();
          self.$message.success(self.$t('msg.success'));
          return self.load(true);
        }).catch(function (e) {
          self.$message.closeAll();
          self.$message.error(self.t('save_error') + (e && e.err_msg ? ' (' + e.err_msg + ')' : ''));
        }).then(function () {
          self.saving = false;
        });
      },
      askRun: function () {
        var self = this;
        if (self.starting || (self.info && self.info.running)) return;
        self.$alert(self.t('run_confirm'), self.$t('core.attention_title'), {
          showCancel: true,
          showClose: false,
          confirmText: self.t('run_btn'),
          onConfirm: function () {
            self.starting = true;
            self.call('run_now').then(function () {
              self.$message.closeAll();
              self.$message({ message: self.t('run_started'), iconClass: 'iconfont icon-loading', duration: 0 });
              setTimeout(function () { self.starting = false; self.load(); }, 2000);
            }).catch(function (e) {
              self.starting = false;
              self.$message.closeAll();
              self.$message.error(self.t('start_error') + (e && e.err_msg ? ' (' + e.err_msg + ')' : ''));
            });
          }
        });
      },
      saveAccount: function () {
        var self = this;
        var a = self.account;
        var user = String(a.user || '').trim();
        if (!/^[^@=\s][^@=]*@[A-Za-z0-9_.-]+$/.test(user)) {
          self.$message.closeAll();
          self.$message.warning(self.t('user_bad'));
          return;
        }
        if (a.password && !/^[A-Za-z0-9]{8,128}$/.test(a.password)) {
          self.$message.closeAll();
          self.$message.warning(self.t('password_bad'));
          return;
        }
        self.savingAccount = true;
        self.check = null;
        var args = { user: user };
        if (a.password) args.password = a.password;
        self.call('set_credentials', args).then(function () {
          a.password = '';
          self.accountTouched = false;
          self.$message.closeAll();
          self.$message.success(self.t('account_saved'));
          return self.load(true).then(function () { return self.testAccount(); });
        }).catch(function (e) {
          self.$message.closeAll();
          self.$message.error(self.t('save_error') + (e && e.err_msg ? ' (' + e.err_msg + ')' : ''));
        }).then(function () {
          self.savingAccount = false;
        });
      },
      testAccount: function () {
        var self = this;
        self.checking = true;
        self.check = null;
        return self.call('check_credentials').then(function (r) {
          self.check = r;
        }).catch(function (e) {
          self.check = { ok: false, reason: (e && e.err_msg) || '' };
        }).then(function () {
          self.checking = false;
        });
      },
      toggleDay: function (d) {
        var on = this.settings.days.indexOf(d) !== -1;
        var next = '1234567'.split('').filter(function (x) {
          return x === d ? !on : this.settings.days.indexOf(x) !== -1;
        }, this).join('');
        if (next) this.settings.days = next;
      },
      setConnection: function (args) {
        var self = this;
        return self.call('set_connection', args).then(function (r) {
          self.info.connections = r.connections;
          return r;
        });
      },
      openConnection: function (name) {
        var c = this.info.connections[name];
        this.open = this.open === name ? '' : name;
        this.conn = typed();
        this.chats = [];
        if (name === 'ntfy') {
          this.conn.ntfy.server = c.server;
          this.conn.ntfy.topic = c.topic || (this.topic = this.topic || randomTopic());
        }
      },
      connState_: function (name, tone, text) {
        this.$set(this.connState, name, text ? { tone: tone, text: text } : null);
      },
      // Runs one step after another for a connection, with its row busy, and says what went wrong.
      working: function (name, steps) {
        var self = this;
        if (self.busyConn) return;
        self.busyConn = name;
        self.connState_(name, 'wait', self.t('conn_working'));
        Promise.resolve().then(steps).catch(function (e) {
          self.connState_(name, 'bad', (e && (e.err_msg || e.reason)) || self.t('save_error'));
        }).then(function () {
          self.busyConn = '';
        });
      },
      testStep: function (name) {
        var self = this;
        return self.call('check_connection', { name: name }).then(function (r) {
          if (!r.ok) throw r;
          self.connState_(name, 'ok', self.t('conn_test_ok'));
          setTimeout(function () {
            var now = self.connState[name];
            if (self.alive && now && now.tone === 'ok') self.connState_(name);
          }, 6000);
        });
      },
      testConnection: function (name) {
        var self = this;
        self.working(name, function () { return self.testStep(name); });
      },
      connect: function (name) {
        var self = this;
        var v = self.conn[name];
        var done = function () {
          self.open = '';
          self.conn = typed();
          return self.testStep(name);
        };
        self.working(name, function () {
          if (name === 'webhook') return self.setConnection({ name: name, url: v.url.trim(), on: true }).then(done);
          if (name === 'ntfy') {
            var args = { name: name, server: v.server.trim(), topic: v.topic.trim(), on: true };
            if (v.token.trim()) args.token = v.token.trim();
            return self.setConnection(args).then(done);
          }
          // Telegram: the bot, then who has written to it, then that chat.
          var pick = function (chat) {
            return self.setConnection({ name: name, chat: chat.id, chat_name: chat.name, on: true }).then(function () {
              self.chats = [];
              return done();
            });
          };
          if (v.chat && v.token === self.chatsOf) return pick(self.chats.filter(function (c) { return c.id === v.chat; })[0]);
          var token = v.token.trim();
          return (token ? self.setConnection({ name: name, token: token }) : Promise.resolve()).then(function () {
            return self.call('check_telegram_chats');
          }).then(function (r) {
            if (!r.ok) throw r;
            // An empty list arrives as an object from Lua.
            self.chats = Array.isArray(r.chats) ? r.chats : [];
            self.chatsOf = v.token;
            v.chat = '';
            if (self.chats.length === 1) return pick(self.chats[0]);
            self.connState_(name, 'wait', self.t(self.chats.length ? 'telegram_pick' : 'telegram_none'));
          });
        });
      },
      switchConnection: function (name, on) {
        var self = this;
        self.working(name, function () {
          return self.setConnection({ name: name, on: on }).then(function () { self.connState_(name); });
        });
      },
      forgetConnection: function (name) {
        var self = this;
        self.$alert(self.t('conn_forget_confirm', { name: self.t('conn_' + name) }), self.$t('core.attention_title'), {
          showCancel: true,
          showClose: false,
          confirmText: self.t('conn_forget'),
          onConfirm: function () {
            self.working(name, function () {
              return self.setConnection({ name: name, forget: true }).then(function () { self.connState_(name); });
            });
          }
        });
      },
      setWhen: function (when) {
        var self = this;
        self.setConnection({ when: when }).then(function () {
          self.$message.closeAll();
          self.$message.success(self.$t('msg.success'));
        }).catch(function () {
          self.$message.closeAll();
          self.$message.error(self.t('save_error'));
        });
      },
      clock: function (epoch) {
        var d = new Date(epoch * 1000);
        var p = function (n) { return (n < 10 ? '0' : '') + n; };
        return p(d.getHours()) + ':' + p(d.getMinutes());
      }
    },
    render: function (h) {
      var self = this;
      var t = self.t;
      var info = self.info;
      var s = self.settings;

      var model = function (obj, key) {
        return { value: obj[key], callback: function (v) { obj[key] = v; }, expression: key };
      };
      var row = function (label, control, tip, sub) {
        return h('li', { class: { 'is-sub': sub === true, 'is-deep': sub === 'deep' } }, [
          h('div', [
            h('span', label),
            tip ? h('el-tooltip', { attrs: { placement: 'top', content: tip } }, [h('span', { staticClass: 'iconfont icon-info' })]) : null
          ]),
          h('div', [control])
        ]);
      };
      var sw = function (obj, key, disabled) {
        return h('gl-switch', { attrs: { size: 'small', disabled: !!disabled }, model: model(obj, key) });
      };
      // A choice among a few values; the one saved is always among them.
      var choice = function (obj, key, values, label, disabled) {
        var all = values.indexOf(obj[key]) === -1 ? values.concat(obj[key]) : values;
        return h('span', { staticClass: 'cs-narrow' }, [h('el-select', {
          attrs: { 'popper-class': 'main-select', disabled: !!disabled }, model: model(obj, key)
        }, all.map(function (v) { return h('el-option', { key: String(v), attrs: { value: v, label: label ? label(v) : String(v) } }); }))]);
      };
      var link = function (text, click, disabled) {
        return h('button', { staticClass: 'cs-link', attrs: { type: 'button', disabled: !!disabled }, on: { click: click } }, text);
      };
      var state = function (tone, text) {
        return h('span', { staticClass: 'cs-state' }, [h('span', { staticClass: 'cs-dot', class: tone ? 'is-' + tone : '' }), h('span', text)]);
      };
      var card = function (title, body) {
        return h('gl-card', { staticClass: 'cs-card' }, [
          h('span', { staticClass: 'card-title', attrs: { slot: 'title' }, slot: 'title' }, title)
        ].concat(body));
      };
      var desc = function (paragraphs) {
        return h('div', { staticClass: 'cs-desc' }, [
          h('span', { staticClass: 'iconfont icon-info' }),
          h('div', paragraphs.map(function (p) { return h('p', p); }))
        ]);
      };

      if (!info || !s) {
        return h('div', { staticClass: 'commonssweep' }, [
          h('gl-title', { attrs: { title: self.$t('menu_commonssweep') } }),
          self.error ? h('p', { staticClass: 'cs-error' }, self.error) : null
        ]);
      }

      // ---- Status
      var saved = info.settings;
      var anyPart = PARTS.some(function (p) { return saved.parts[p]; });
      var status;
      if (!info.installed || !info.node) status = state('bad', t('not_installed'));
      else if (!info.credentials) status = state('bad', t('no_credentials'));
      else if (info.running) status = state('wait', t('running'));
      else if (!saved.enabled) status = state('', t('paused'));
      else if (!anyPart) status = state('', t('no_parts'));
      else status = state('ok', saved.dry_run ? t('active_dry') : t('active'));

      var todayText;
      if (info.running) todayText = t('today_running');
      else if (info.done) todayText = t('today_done');
      else if (!saved.enabled) todayText = t('today_paused');
      else if (info.day_off) todayText = t('today_day_off');
      else if (info.tries >= saved.tries) todayText = t('today_gave_up', { n: saved.tries });
      else if (info.planned) todayText = info.planned > info.now ? t('today_at', { time: self.clock(info.planned) }) :
        (info.tries ? t('today_retry', { n: info.tries }) : t('today_soon'));
      else todayText = t('today_unplanned');

      var last = info.last;
      var lastText = last ? t('last_at', { when: last.time.slice(0, 16) }) : t('never');
      var lastTone = !last ? '' : last.code === 0 ? 'ok' : last.code === 2 ? 'wait' : 'bad';
      var lastWord = !last ? '' : last.code === 0 ? t('last_ok') : last.code === 2 ? t('last_errors') : t('last_failed');

      var statusCard = card(t('status_title'), [
        desc([t('desc_1'), t('desc_2')]),
        h('ul', { staticClass: 'cs-list' }, [
          row(t('status_label'), status),
          row(t('today_label'), h('span', todayText)),
          row(t('last_label'), last ? h('span', [state(lastTone, lastWord + ' · ' + lastText)]) : h('span', { staticClass: 'cs-weak' }, lastText))
        ]),
        last && last.summary && last.summary.length ? h('ul', { staticClass: 'cs-summary' }, last.summary.map(function (l) { return h('li', l); })) : null,
        h('div', { staticClass: 'cs-btns' }, [
          h('gl-button', {
            attrs: { type: 'primary', disabled: info.running || self.starting || !info.credentials || !info.installed || !anyPart },
            on: { click: self.askRun }
          }, info.running || self.starting ? t('running') : t('run_btn'))
        ])
      ]);

      // ---- Account
      var a = self.account;
      var acc = info.account || {};
      var input = function (key, attrs) {
        return h('el-input', {
          staticClass: 'cs-input',
          attrs: attrs,
          model: { value: a[key], callback: function (v) { a[key] = v; self.accountTouched = true; self.check = null; }, expression: key }
        });
      };
      var checkLine = null;
      if (self.checking) checkLine = state('wait', t('checking'));
      else if (self.check && self.check.ok) checkLine = state('ok', t('check_ok', { user: self.check.user }));
      else if (self.check) checkLine = state('bad', t('check_bad') + (self.check.reason ? ': ' + self.check.reason : ''));
      var accountDirty = self.accountTouched && (a.password || String(a.user || '').trim() !== (acc.user || ''));
      var accountCard = card(t('account_title'), [
        desc([t('account_desc_1'), t('account_desc_2')]),
        h('ul', { staticClass: 'cs-list' }, [
          row(t('user_label'), input('user', { placeholder: 'Wilfredor@sweep', autocomplete: 'off' }), t('user_tip')),
          row(t('password_label'), input('password', {
            type: 'password', 'show-password': true, autocomplete: 'new-password',
            placeholder: acc.has_password ? t('password_kept') : t('password_none')
          }), t('password_tip')),
          checkLine ? row(t('check_label'), checkLine) : null
        ]),
        h('div', { staticClass: 'cs-btns' }, [
          h('gl-button', { attrs: { disabled: self.checking || !acc.has_password || accountDirty }, on: { click: self.testAccount } }, t('test_btn')),
          h('gl-button', { attrs: { type: 'primary', disabled: !accountDirty || self.savingAccount }, on: { click: self.saveAccount } }, self.$t('core.apply'))
        ])
      ]);

      // ---- Settings
      var apply = function () {
        return h('div', { staticClass: 'cs-btns' }, [
          h('gl-button', { attrs: { type: 'primary', disabled: !self.dirty || self.saving }, on: { click: self.save } }, self.$t('core.apply'))
        ]);
      };
      var userName = String(acc.user || '').split('@')[0] || 'Wilfredor';
      var partRows = [];
      PARTS.forEach(function (p) {
        var off = !s.enabled || (p === 'talk' && !s.parts.file);
        partRows.push(row(t('part_' + p), sw(s.parts, p, off), t('part_' + p + '_tip'), true));
        if (off || !s.parts[p]) return;
        (OF_PART[p] || []).forEach(function (f) {
          var control = f[1] === 'switch' ? sw(s, f[0]) :
            f[1] === 'number' ? choice(s, f[0], f[2]) :
              h('el-input', { staticClass: 'cs-input', attrs: { placeholder: f[2] + userName, maxlength: 200 }, model: model(s, f[0]) });
          partRows.push(row(t(f[0]), control, f[1] === 'queue' ? t('queue_tip') : null, 'deep'));
        });
      });
      var scheduleCard = card(t('schedule_title'), [
        h('ul', { staticClass: 'cs-list' }, [
          row(t('enabled_label'), sw(s, 'enabled'), t('enabled_tip')),
          row(t('days_label'), h('span', { staticClass: 'cs-days' }, '1234567'.split('').map(function (d) {
            var on = s.days.indexOf(d) !== -1;
            return h('button', {
              key: d, staticClass: 'cs-day', class: { 'is-on': on },
              attrs: { type: 'button', role: 'checkbox', 'aria-checked': String(on) }, on: { click: function () { self.toggleDay(d); } }
            }, t('day_' + d));
          })), t('days_tip')),
          row(t('window_label'), h('span', { staticClass: 'cs-window' }, [
            h('gl-time-pick', { model: model(s, 'window_from') }),
            h('span', t('window_and')),
            h('gl-time-pick', { model: model(s, 'window_to') })
          ]), t('window_tip')),
          row(t('tries_label'), choice(s, 'tries', TRIES), t('tries_tip')),
          row(t('pace_label'), choice(s, 'edits_per_minute', PACES, function (v) { return v ? t('pace_n', { n: v }) : t('pace_free'); }), t('pace_tip')),
          row(t('log_days_label'), choice(s, 'log_days', LOG_DAYS, function (v) { return t('n_days', { n: v }); })),
          row(t('dry_label'), sw(s, 'dry_run'), t('dry_tip'))
        ]),
        apply()
      ]);
      var settingsCard = card(t('parts_label'), [h('ul', { staticClass: 'cs-list' }, partRows), apply()]);

      // ---- Connections
      var con = info.connections || {};
      var field = function (obj, key, placeholder, secret) {
        return h('el-input', {
          staticClass: 'cs-input',
          attrs: secret ? { type: 'password', 'show-password': true, autocomplete: 'new-password', placeholder: placeholder } :
            { autocomplete: 'off', placeholder: placeholder },
          model: model(obj, key)
        });
      };
      var steps = function (keys, values) {
        return h('ol', keys.map(function (k) { return h('li', t(k, values)); }));
      };
      var setup = {
        telegram: function () {
          var v = self.conn.telegram;
          return [steps(['telegram_1', 'telegram_2', 'telegram_3']), h('div', { staticClass: 'cs-fields' }, [
            field(v, 'token', con.telegram.has_token ? t('password_kept') : t('telegram_token'), true),
            self.chats.length > 1 ? h('el-select', { attrs: { 'popper-class': 'main-select', placeholder: t('telegram_chat') }, model: model(v, 'chat') },
              self.chats.map(function (c) { return h('el-option', { key: c.id, attrs: { value: c.id, label: c.name } }); })) : null
          ])];
        },
        ntfy: function () {
          var v = self.conn.ntfy;
          return [steps(['ntfy_1', 'ntfy_2', 'ntfy_3']), h('div', { staticClass: 'cs-fields' }, [
            field(v, 'topic', t('ntfy_topic')),
            field(v, 'server', 'https://ntfy.sh'),
            field(v, 'token', con.ntfy.has_token ? t('password_kept') : t('ntfy_token'), true)
          ])];
        },
        webhook: function () {
          return [steps(['webhook_1', 'webhook_2']), h('div', { staticClass: 'cs-fields' }, [
            field(self.conn.webhook, 'url', con.webhook.has_url ? t('password_kept') : 'https://', true)
          ])];
        }
      };
      var ready = {
        telegram: function (v) { return v.token.trim() || con.telegram.has_token; },
        ntfy: function (v) { return v.topic.trim(); },
        webhook: function (v) { return v.url.trim(); }
      };
      var connRows = [];
      if (info.connections) CONNECTIONS.forEach(function (name) {
        var c = con[name];
        var made = name === 'telegram' ? c.has_token && c.chat : name === 'ntfy' ? c.topic : c.has_url;
        var to = name === 'telegram' ? (c.chat_name || c.chat) : name === 'ntfy' ? c.topic : c.host;
        var said = self.connState[name];
        var busy = !!self.busyConn;
        connRows.push(row(t('conn_' + name), h('span', { staticClass: 'cs-acts' }, [
          said ? state(said.tone, said.text) : made ? state(c.on ? 'ok' : '', (c.on ? t('conn_on') : t('paused')) + ' · ' + to) : null,
          made ? link(t('test_btn'), function () { self.testConnection(name); }, busy) : null,
          link(self.open === name ? t('conn_close') : made ? t('conn_change') : t('conn_connect'), function () { self.openConnection(name); }, busy),
          made || c.has_token ? link(t('conn_forget'), function () { self.forgetConnection(name); }, busy) : null,
          made ? h('gl-switch', { attrs: { size: 'small', disabled: busy }, model: {
            value: c.on, callback: function (v) { self.switchConnection(name, v); }, expression: 'on'
          } }) : null
        ]), t('conn_' + name + '_tip')));
        if (self.open === name) {
          connRows.push(h('li', { key: 'setup-' + name, staticClass: 'cs-setup' }, [h('div', { staticClass: 'cs-conn' }, setup[name]().concat([
            h('div', { staticClass: 'cs-btns' }, [h('gl-button', {
              attrs: { type: 'primary', disabled: busy || !ready[name](self.conn[name]) }, on: { click: function () { self.connect(name); } }
            }, t('conn_connect'))])
          ]))]));
        }
      });
      var connectionsCard = info.connections ? card(t('conn_title'), [
        desc([t('conn_desc')]),
        h('ul', { staticClass: 'cs-list' }, [
          row(t('when_label'), h('span', { staticClass: 'cs-wide' }, [h('el-select', { attrs: { 'popper-class': 'main-select' }, model: {
            value: con.when, callback: self.setWhen, expression: 'when'
          } }, ['always', 'attention', 'errors'].map(function (w) {
            return h('el-option', { key: w, attrs: { value: w, label: t('when_' + w) } });
          }))]), t('when_tip'))
        ].concat(connRows))
      ]) : null;

      // ---- Log
      var dates = info.dates || [];
      var logLines = self.log && self.log.date === self.logDate ? self.log.lines : [];
      var logCard = card(t('log_title'), [
        h('ul', { staticClass: 'cs-list' }, [
          row(t('log_day'), dates.length ? h('el-select', {
            attrs: { 'popper-class': 'main-select', placeholder: ' ' },
            model: { value: self.logDate, callback: function (v) { self.logDate = v; self.log = null; self.loadLog(); }, expression: 'logDate' }
          }, dates.map(function (d) { return h('el-option', { key: d, attrs: { value: d, label: d } }); })) : h('span', { staticClass: 'cs-weak' }, t('no_logs')))
        ]),
        dates.length ? h('div', { staticClass: 'cs-log' }, (self.log && self.log.cut ? [h('div', { staticClass: 'is-warn' }, t('log_cut'))] : [])
          .concat(logLines.map(function (l) {
            var tone = /\s✗\s/.test(l) ? 'is-bad' : /\s⚠\s/.test(l) ? 'is-warn' : /\s✓\s/.test(l) ? 'is-ok' : '';
            return h('div', { class: tone }, l);
          }))) : null
      ]);

      return h('div', { staticClass: 'commonssweep' }, [
        h('gl-title', { attrs: { title: self.$t('menu_commonssweep') } }),
        self.error ? h('p', { staticClass: 'cs-error' }, self.error) : null,
        statusCard,
        scheduleCard,
        settingsCard,
        connectionsCard,
        accountCard,
        logCard
      ]);
    }
  };
})();
