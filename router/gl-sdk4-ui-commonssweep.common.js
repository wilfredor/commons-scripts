// Commons Sweep: panel page (view "commonssweep") for the daily run of commons-sweep on this
// router, built with the panel's own components like the Site Report and DNS Protection pages.
// Text comes from /www/i18n/gl-sdk4-ui-commonssweep.<lang>.json through $t.
module.exports = (function () {
  var PARTS = ['fpc', 'qi', 'vi', 'file', 'queue', 'talk', 'sdc', 'report'];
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
    '.commonssweep .cs-error{margin:16px 0 0;color:var(--error);font-size:14px}',
    '@media (max-width:537px){.commonssweep .cs-list>li{flex-wrap:wrap}.commonssweep .cs-list>li>div:last-child{flex-shrink:1;min-width:0}}'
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
    return { enabled: !!s.enabled, dry_run: !!s.dry_run, window_from: s.window_from, window_to: s.window_to, parts: parts };
  }

  function minutes(v) {
    var m = /^(\d\d):(\d\d)$/.exec(v || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
  }

  return {
    name: 'commonssweep',
    data: function () {
      return { info: null, settings: null, error: '', saving: false, starting: false, logDate: '', log: null,
        account: { user: '', password: '' }, accountTouched: false, savingAccount: false, checking: false, check: null };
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
          // The log is read again while a run is going and once when it ends.
          if (self.logDate && (!self.log || r.running || wasRunning)) self.loadLog();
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
        return h('li', { class: { 'is-sub': !!sub } }, [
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
      else if (info.tries >= 4) todayText = t('today_gave_up');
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
      var partRows = PARTS.map(function (p) {
        var off = !s.enabled || (p === 'talk' && !s.parts.file);
        return row(t('part_' + p), sw(s.parts, p, off), t('part_' + p + '_tip'), true);
      });
      var settingsCard = card(t('settings_title'), [
        h('ul', { staticClass: 'cs-list' }, [
          row(t('enabled_label'), sw(s, 'enabled'), t('enabled_tip')),
          row(t('window_label'), h('span', { staticClass: 'cs-window' }, [
            h('gl-time-pick', { model: model(s, 'window_from') }),
            h('span', t('window_and')),
            h('gl-time-pick', { model: model(s, 'window_to') })
          ]), t('window_tip')),
          row(t('dry_label'), sw(s, 'dry_run'), t('dry_tip')),
          h('li', [h('div', [h('span', t('parts_label'))]), h('div')])
        ].concat(partRows)),
        h('div', { staticClass: 'cs-btns' }, [
          h('gl-button', { attrs: { type: 'primary', disabled: !self.dirty || self.saving }, on: { click: self.save } }, self.$t('core.apply'))
        ])
      ]);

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
        settingsCard,
        accountCard,
        logCard
      ]);
    }
  };
})();
