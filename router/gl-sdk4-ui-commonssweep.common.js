// Commons Sweep: panel page (view "commonssweep") for the daily run of commons-sweep on this
// router, built with the panel's own components like the Site Report and DNS Protection pages.
// Text comes from /www/i18n/gl-sdk4-ui-commonssweep.<lang>.json through $t.
module.exports = (function () {
  var PARTS = ['fpc', 'qi', 'vi', 'file', 'queue', 'talk', 'sdc', 'report'];
  // What each part can be told, under its own switch.
  var OF_PART = {
    qi: [['qi_max', 'number', [1, 2, 3, 4, 5]], ['qi_queue', 'queue']],
    vi: [['vi_max', 'number', [1, 2]], ['vi_queue', 'queue']],
    queue: [['queue_max', 'number', [1, 5, 10, 20, 50]], ['fp_queue', 'queue']],
    file: [['file_qi', 'own'], ['file_vi', 'own'], ['file_fp', 'own']],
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
  var LOOK_FIRST = 5;
  var WIKI = 'https://commons.wikimedia.org/';
  var QUEUE_NAME = { qi_queue: 'Next QI Nominations by ', vi_queue: 'Next VI Nominations by ', fp_queue: 'Next FP Nominations by ' };

  // The two spellings Commons uses for a photographer's own category of each kind, likeliest first.
  var OWN_NAME = {
    file_qi: ['Quality images by ', 'Quality images by User:'],
    file_vi: ['Valued images by ', 'Valued images by User:'],
    file_fp: ['Featured pictures by User:', 'Featured pictures by ']
  };

  // ---- What the sweep writes, in the panel's language. The sweep speaks Spanish, on Commons and in
  // its log; each phrase it has is known here by its shape, and one that is not is shown as it is.
  // `t` gives a text of "commonssweep" by its key.
  var RESULTS = {
    'destacada': 'featured', 'no destacada': 'not_featured', 'retirada': 'withdrawn', 'cerrada con FPX': 'fpx',
    'cerrada con FPD': 'fpd', 'retirada de FP': 'delisted', 'se mantiene como FP': 'kept'
  };
  var STATES = {
    'rechazada': 'declined', 'en discusión': 'discussed', 'con comentario': 'commented',
    'con voto en contra': 'opposed', 'sin decidir': 'undecided'
  };
  var ACTIONS = { Cerrada: 'closed', Confirmada: 'confirmed', Archivada: 'archived' };
  function noticeCounts(text) {
    return text.replace(/(\d+) avisos? (QI|FP|VI)/g, '$2 $1').replace(/ y /g, ', ');
  }
  var PHRASES = [
    // The summary, a line for each part.
    [/^FPC: (\d+) cerradas?, (\d+) confirmadas?, (\d+) archivadas?(?:, (\d+) con error)?(?:, (\d+) para revisar)?( \(detenido\))?\.$/, function (t, m) {
      return t('said_fpc', { a: m[1], b: m[2], c: m[3] }) + (m[4] ? ', ' + t('said_fpc_failed', { n: m[4] }) : '') +
        (m[5] ? ', ' + t('said_fpc_left', { n: m[5] }) : '') + (m[6] ? ' (' + t('said_stopped') + ')' : '');
    }],
    [/^(QI|VI): (\d+) nominadas?(?:, (\d+) archivos? sal(?:ió|ieron) de la cola)?\.$/, function (t, m) {
      return t('said_nominated', { k: m[1], n: m[2] }) + (m[3] ? ', ' + t('said_left_queue', { n: m[3] }) : '');
    }],
    [/^Categorías: (.+?)\.$/, function (t, m) { return t('said_filed', { what: m[1].replace(/ya estaban/g, t('said_already')) }); }],
    [/^Cola FP: (\d+) /, function (t, m) { return t('said_fp_queue', { n: m[1] }); }],
    [/^Discusión: (.+?) (?:por archivar|archivados)\.$/, function (t, m) { return t('said_talk', { what: noticeCounts(m[1]) }); }],
    [/^Datos estructurados: (QI \d.*)\.$/, function (t, m) { return t('said_sdc', { what: m[1] }); }],
    [/^Informe: (?:(\d+) cosas? para mirar|nada que mirar)\.$/, function (t, m) { return m[1] ? t('said_report', { n: m[1] }) : t('said_report_none'); }],
    // What needs a person.
    [/^(QI|VI) (rechazada|en discusión|con comentario|con voto en contra|sin decidir)(?:: (.*))?$/, function (t, m) {
      return t('said_state_' + STATES[m[2]], { k: m[1] }) + (m[3] ? ': ' + m[3] : '');
    }],
    [/^lleva (\{\{.+\}\})$/, function (t, m) { return t('said_tag', { tag: m[1] }); }],
    [/^categoría que no existe, en (\d+) fotos? \((.+)\)$/, function (t, m) { return [t('said_no_category', { n: m[1] }) + ': ', { title: m[2] }]; }],
    [/^FP: (\d+) puestos? libres? para nominar desde tu cola$/, function (t, m) { return t('said_slots', { n: m[1] }); }],
    [/^Para revisar a mano: (.+)$/, function (t, m) { return t('said_by_hand') + ': ' + m[1]; }],
    [/^Se queda en la cola(?: de VI)?: (.+)$/, function (t, m) { return t('said_stays') + ': ' + m[1]; }],
    [/^No salió de la cola(?: de FP)?: (.+)$/, function (t, m) { return t('said_not_out') + ': ' + m[1]; }],
    [/^(\d+) archivos? siguen? en la cola(?: de VI)?: .+$/, function (t, m) { return t('said_still_queued', { n: m[1] }); }],
    [/^(QI|FP|VI): la categoría elegida no existe \((.+)\); (\d+) avisos? .+$/, function (t, m) { return [t('said_category_absent', { k: m[1], n: m[3] }) + ' ', { title: m[2] }]; }],
    [/^(QI|FP|VI): no tienes categoría propia de este tipo; (\d+) avisos? .+$/, function (t, m) { return t('said_no_own_category', { k: m[1], n: m[2] }); }],
    [/^(\d+) avisos? se quedan? en tu discusión: .+$/, function (t, m) { return t('said_talk_left', { n: m[1] }); }],
    [/^(\d+) secci(?:ón|ones) de promoción se quedan? .+$/, function (t, m) { return t('said_talk_held', { n: m[1] }); }],
    [/^(\d+) secci(?:ón cambió|ones cambiaron) mientras .+$/, function (t, m) { return t('said_talk_changed', { n: m[1] }); }],
    [/^Informe, (.+?): no se pudo leer \((.*)\)$/, function (t, m) {
      return t('said_unread', { what: m[1] === 'subidas recientes' ? t('report_uploads') : m[1] }) + ': ' + m[2];
    }],
    [/^Se acabó el tiempo de esta pasada.*$/, function (t) { return t('said_late'); }],
    // What it did, one by one.
    [/^(Cerrada|Confirmada|Archivada), ([^;]+?)(; el archivado tuvo errores.*)?$/, function (t, m) {
      if (!RESULTS[m[2]]) return null;
      return t('said_' + ACTIONS[m[1]]) + ', ' + t('said_' + RESULTS[m[2]]) + (m[3] ? '; ' + t('said_partial') : '');
    }],
    [/^(Cerrada|Confirmada|Archivada) falló: (.+)$/, function (t, m) { return t('said_' + ACTIONS[m[1]]) + ', ' + t('said_failed') + ': ' + m[2]; }],
    [/^(?:Nominada|Se nominaría) a (QI|VI)(?:, ámbito (.+))?$/, function (t, m) {
      return t('said_nominated_to', { k: m[1] }) + (m[2] ? ' (' + plain(m[2]) + ')' : '');
    }],
    [/^(?:Archivada en|Iría a) (.+)$/, function (t, m) { return t('said_filed_in', { cat: m[1].replace(/^Category:/, '') }); }],
    [/^(?:Lleva|Llevaría) (.+)$/, function (t, m) {
      return t('said_marked', { what: m[1].replace('la plantilla de ', '').replace(' en una sola {{Assessments}}', '') });
    }],
    [/^(QI|FP|VI): no se archiva, la página no dice que sea tuya$/, function (t, m) { return t('said_not_yours', { k: m[1] }); }],
    [/^(QI|FP|VI): no se pudo escribir \((.*)\)$/, function (t, m) { return m[1] + ': ' + t('said_failed') + ': ' + m[2]; }],
    [/^(?:Se archivarían|Archivados) (\d+) avisos? (QI|FP|VI) en .+$/, function (t, m) { return t('said_talk', { what: m[2] + ' ' + m[1] }); }],
    [/^(?:Se añadiría (QI|FP|VI) a|(QI|FP|VI) añadido a) sus datos estructurados$/, function (t, m) { return t('said_sdc', { what: m[1] || m[2] }); }],
    [/^(Ya es QI|Ya es FP|Ya está en la lista de candidatas|.+?): (?:sale|saldría) de la cola$/, function (t, m) {
      return t('said_leaves') + ': ' + (m[1] === 'Ya es QI' ? t('said_is', { k: 'QI' }) : m[1] === 'Ya es FP' ? t('said_is', { k: 'FP' }) :
        m[1] === 'Ya está en la lista de candidatas' ? t('said_is_candidate') : m[1]);
    }],
    // How things stand.
    [/^FPC: (\d+) listas? para cerrar o archivar, (\d+) siguen? en votación o esperando a FPCBot(?:, (\d+) necesitan? revisión a mano)?\.$/, function (t, m) {
      return t('said_fpc_plan', { a: m[1], b: m[2] }) + (m[3] ? ', ' + t('said_fpc_left', { n: m[3] }) : '');
    }],
    [/^QI: hoy llevas (\d+) de (\d+) nominaciones;.*$/, function (t, m) { return t('said_qi_today', { a: m[1], b: m[2] }); }],
    [/^VI: hoy llevas (\d+) de (\d+) y esta semana (\d+) de (\d+);.*$/, function (t, m) {
      return t('said_vi_today', { a: m[1], b: m[2], c: m[3], d: m[4] });
    }],
    [/^QI: nada que nominar hoy\.$/, function (t) { return t('said_qi_nothing'); }],
    [/^(QI|VI|Cola FP): la cola .+ está vacía\.$/, function (t, m) { return m[1].replace('Cola ', '') + ': ' + t('said_queue_empty'); }],
    [/^Discusión: no hay avisos QI, FP ni VI que archivar\.$/, function (t) { return t('said_talk_none'); }]
  ];

  // Wikitext links as their words.
  function plain(text) {
    return text.replace(/\[\[:?(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1');
  }

  function phrase(text, t) {
    for (var i = 0; i < PHRASES.length; i++) {
      var m = PHRASES[i][0].exec(text);
      var words = m && PHRASES[i][1](t, m);
      // In Spanish the sweep's own words are the ones to show, with their singulars.
      if (words) return t('said_as_is') === '1' && typeof words === 'string' ? text : words;
    }
    return null;
  }

  // A line of the sweep, without its time and mark, as pieces: text, and { title } for a page of Commons.
  function said(text, t) {
    text = text.replace(/ \(ensayo\)/g, '');
    if (!/^(File|Category|Commons|User(?: talk)?|Template):/.test(text)) return [].concat(phrase(text, t) || text);
    // The title ends where what follows is something the sweep says: a category can have ": " in its name.
    for (var at = text.indexOf(': '); at !== -1; at = text.indexOf(': ', at + 1)) {
      var words = phrase(text.slice(at + 2), t);
      if (words) return [{ title: text.slice(0, at) }, ': '].concat(words);
    }
    at = text.indexOf(': ');
    return at === -1 ? [text] : [{ title: text.slice(0, at) }, ': ', text.slice(at + 2)];
  }

  function pageUrl(title) {
    return WIKI + 'wiki/' + encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':');
  }

  function shortTitle(title) {
    return title.replace(/^Commons:(?:Featured picture|Valued image) candidates\//, '').replace(/^File:/, '');
  }

  // A day's log as its runs, the last one first: { time, code, dry, lines: [{ icon, text }] }. `code` is
  // null for one with no end: still going, or cut.
  function runsOf(lines) {
    var out = [];
    var now = null;
    // What is written outside a run goes with the one before it: a message that could not be sent.
    var loose = [];
    var settle = function () {
      if (out.length) out[0].lines = out[0].lines.concat(loose);
      loose = [];
    };
    lines.forEach(function (l) {
      var m = /^\d{4}-\d\d-\d\d (\d\d:\d\d):\d\d (.+)$/.exec(l);
      if (!m) return;
      var end = /^exit (\d+)$/.exec(m[2]);
      if (end) {
        // A log from before "starting" was written can have a run that never signed in.
        now = now || { dry: false, lines: loose };
        loose = [];
        out.unshift({ time: m[1], code: Number(end[1]), dry: now.dry, lines: now.lines });
        now = null;
        return;
      }
      if (/^starting|^signed in as |^not signed in/.test(m[2])) {
        if (now && now.lines.length) out.unshift(now);
        settle();
        now = { time: m[1], code: null, dry: /dry run/.test(m[2]), lines: [] };
        return;
      }
      var mark = /^(✓|→|⚠|✗|ℹ|👁|=) (.+)$/.exec(m[2]);
      if (mark) (now ? now.lines : loose).push({ icon: mark[1], text: mark[2] });
    });
    settle();
    if (now) out.unshift(now);
    return out;
  }

  // The last minute of the day the run's time can fall on, as run.sh works it out: it leaves its
  // attempts room before the day changes in UTC. `offset` is the router's, in minutes.
  function latest(s, offset) {
    var from = minutes(s.window_from);
    var to = minutes(s.window_to);
    var change = (Math.floor((from - offset) / 1440) + 1) * 1440 + offset;
    return Math.max(from, Math.min(to, change - s.tries * 15 - 30));
  }

  function hhmm(n) {
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    return p(Math.floor(n / 60)) + ':' + p(n % 60);
  }

  // The next day after today (1 to 7) that it runs on: how many days ahead, and which.
  function nextDay(days, today) {
    for (var i = 1; i <= 7; i++) {
      var d = (today - 1 + i) % 7 + 1;
      if (days.indexOf(String(d)) !== -1) return { ahead: i, day: d };
    }
  }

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
    '.commonssweep a{display:inline;white-space:normal;color:var(--primary);text-decoration:none}',
    '.commonssweep a:hover{text-decoration:underline}',
    '.commonssweep .cs-look{padding:14px 15px 4px;font-size:14px;line-height:20px;color:var(--text-regular)}',
    '.commonssweep .cs-look h4{margin:0 0 8px;font-size:14px;font-weight:600}',
    '.commonssweep .cs-look li{display:flex;gap:10px;padding:5px 0}',
    '.commonssweep .cs-look li>span:last-child,.commonssweep .cs-run .cs-line>span:last-child{flex:1;min-width:0;overflow-wrap:anywhere;word-break:break-word}',
    '.commonssweep .cs-look li .cs-dot{flex:none;margin-top:6px}',
    '.commonssweep .cs-look .cs-link{margin-top:6px}',
    '.commonssweep .cs-part{display:inline-flex;align-items:center;gap:12px}',
    '.commonssweep .cs-list>li.cs-until{min-height:0;padding:10px 15px}',
    '.commonssweep .cs-list>li.cs-until>div:first-child{font-size:13px;text-align:left}',
    '.commonssweep .cs-field{display:inline-flex;flex-direction:column;align-items:flex-end;gap:4px}',
    '.commonssweep .cs-count{font-size:12px;line-height:16px;color:var(--text-weak)}',
    '.commonssweep .cs-count.is-bad{color:var(--error)}',
    '.commonssweep .cs-save{position:sticky;bottom:0;z-index:5;display:flex;justify-content:flex-end;align-items:center;gap:14px;margin-top:20px;' +
      'padding:12px 20px;border-radius:5px;background-color:var(--background-card);box-shadow:0 -2px 12px rgba(0,0,0,.18);font-size:14px;color:var(--text-regular)}',
    '.commonssweep .cs-save>span{flex:1}',
    '.commonssweep .cs-save .gl-button,.commonssweep .cs-save button.gl-button{min-width:110px;height:36px}',
    '.commonssweep .cs-run{margin-top:14px;border-radius:5px;background-color:var(--background-subtitle);padding:12px 14px;font-size:13px;line-height:20px;color:var(--text-regular);overflow-wrap:anywhere}',
    '.commonssweep .cs-run h4{display:flex;justify-content:space-between;gap:10px;margin:0;font-size:14px;font-weight:600}',
    '.commonssweep .cs-run h4+.cs-line{margin-top:6px}',
    '.commonssweep .cs-dry{margin-top:10px;border-top:1px solid var(--divider)}',
    '.commonssweep .cs-run .cs-line{display:flex;gap:8px}',
    '.commonssweep .cs-run .cs-line>span:first-child{flex:none;width:16px;text-align:center}',
    '.commonssweep .cs-run .is-bad>span:first-child,.commonssweep .cs-run .is-bad>span:last-child{color:var(--error)}',
    '.commonssweep .cs-run .is-warn>span:first-child{color:var(--warning-hover)}',
    '.commonssweep .cs-run .is-ok>span:first-child{color:var(--success)}',
    '.commonssweep .cs-run .is-sum{font-weight:600}',
    '.commonssweep .cs-error{margin:16px 0 0;color:var(--error);font-size:14px}',
    '@media (max-width:537px){.commonssweep .cs-list>li{flex-wrap:wrap}.commonssweep .cs-list>li>div:last-child{flex-shrink:1;min-width:0}' +
      '.commonssweep .cs-list .cs-wide .el-select{width:240px}.commonssweep .cs-days{gap:4px}.commonssweep .cs-day{min-width:34px;padding:0 3px;font-size:12px}' +
      '.commonssweep .cs-list>li:has(.cs-days)>div:first-child,.commonssweep .cs-list>li:has(.cs-wide)>div:first-child,.commonssweep .cs-dry>li>div:first-child{flex-basis:100%}' +
      '.commonssweep .cs-list>li:has(.cs-days)>div:last-child,.commonssweep .cs-list>li:has(.cs-wide)>div:last-child,.commonssweep .cs-dry>li>div:last-child{margin-left:auto}}'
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
    // For its tests.
    parts_: { said: said, runsOf: runsOf, latest: latest, nextDay: nextDay, pageUrl: pageUrl, hhmm: hhmm },
    data: function () {
      return { info: null, settings: null, error: '', saving: false, starting: false, logDate: '', log: null,
        account: { user: '', password: '' }, accountTouched: false, savingAccount: false, checking: false, check: null,
        conn: typed(), open: '', busyConn: '', chats: [], connState: {},
        shown: {}, allLook: false, details: false, queues: {} };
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
    // The day's log in full is read from its end, which is what is new.
    updated: function () {
      var el = this.$refs.raw;
      if (el && this.scrolled !== this.log) {
        this.scrolled = this.log;
        el.scrollTop = el.scrollHeight;
      }
    },
    beforeDestroy: function () {
      this.alive = false;
      clearTimeout(this.queueTimer);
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
          // A run takes files out of the queues.
          if (wasRunning && !r.running) self.queues = {};
          self.lookUpQueues();
          // The log is read again each time: what was told is written after the run ends.
          if (self.logDate) self.loadLog();
          if (wasRunning && !r.running) {
            self.$message.closeAll();
            var ended = r.last_dry || r.last;
            var code = ended && ended.code;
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
        var all = self.details;
        self.call('log', { date: d, all: all }).then(function (r) {
          if (self.alive && d === self.logDate && all === self.details && !same(r, self.log)) self.log = r;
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
      // The category a setting stands for: the one typed, or its usual one. Of the two usual
      // spellings of your own category, the one that is there and holds the most, as the sweep does.
      queueName: function (key) {
        var self = this;
        var typed = this.typedName(key);
        if (typed) return typed;
        var names = this.usualNames(key);
        return names.reduce(function (best, n) {
          var q = self.queues[n], b = self.queues[best];
          return q && !q.missing && (!b || b.missing || q.files > b.files) ? n : best;
        }, names[0]);
      },
      typedName: function (key) {
        return String(this.settings[key] || '').replace(/_/g, ' ').trim().replace(/^category\s*:\s*/i, '');
      },
      usualNames: function (key) {
        var user = String((this.info.account && this.info.account.user) || '').split('@')[0] || 'Wilfredor';
        return (OWN_NAME[key] || [QUEUE_NAME[key]]).map(function (n) { return n + user; });
      },
      // How many files each queue has, asked of Commons by this browser and once for each name.
      lookUpQueues: function () {
        var self = this;
        var names = [].concat.apply([], Object.keys(QUEUE_NAME).concat(Object.keys(OWN_NAME)).map(function (k) {
          var typed = self.typedName(k);
          return typed ? [typed] : self.usualNames(k);
        })).filter(function (n, i, all) {
          return self.queues[n] === undefined && all.indexOf(n) === i && !/[[\]{}|<>#]/.test(n);
        });
        if (!names.length) return;
        names.forEach(function (n) { self.$set(self.queues, n, null); });
        var forget = function () { names.forEach(function (n) { self.$delete(self.queues, n); }); };
        window.fetch(WIKI + 'w/api.php?action=query&prop=categoryinfo&format=json&formatversion=2&origin=*&titles=' +
          encodeURIComponent(names.map(function (n) { return 'Category:' + n; }).join('|')), { credentials: 'omit' })
          .then(function (r) { return r.json(); }).then(function (r) {
            if (!self.alive) return;
            var as = {};
            (r.query.normalized || []).forEach(function (x) { as[x.from] = x.to; });
            var by = {};
            r.query.pages.forEach(function (p) { by[p.title] = p; });
            names.forEach(function (n) {
              var p = by[as['Category:' + n] || 'Category:' + n];
              if (!p) return;
              var files = (p.categoryinfo && p.categoryinfo.files) || 0;
              self.$set(self.queues, n, { files: files, missing: !!p.missing && !files });
            });
          }).catch(forget);
      },
      queueTyped: function () {
        var self = this;
        clearTimeout(self.queueTimer);
        self.queueTimer = setTimeout(function () { if (self.alive) self.lookUpQueues(); }, 700);
      },
      toggleShown: function (key) {
        this.$set(this.shown, key, !this.shown[key]);
      },
      discard: function () {
        this.settings = form(this.info.settings);
      },
      start: function (args) {
        var self = this;
        self.starting = true;
        self.call('run_now', args).then(function () {
          self.$message.closeAll();
          self.$message({ message: self.t('run_started'), iconClass: 'iconfont icon-loading', duration: 0 });
          setTimeout(function () { self.starting = false; self.load(); }, 2000);
        }).catch(function (e) {
          self.starting = false;
          self.$message.closeAll();
          self.$message.error(self.t('start_error') + (e && e.err_msg ? ' (' + e.err_msg + ')' : ''));
        });
      },
      askRun: function () {
        var self = this;
        if (self.starting || (self.info && self.info.running)) return;
        self.$alert(self.t('run_confirm'), self.$t('core.attention_title'), {
          showCancel: true,
          showClose: false,
          confirmText: self.t('run_btn'),
          onConfirm: function () { self.start({}); }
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

      var words = function (text) {
        return said(text, t).map(function (x) {
          return typeof x === 'string' ? x :
            h('a', { attrs: { href: pageUrl(x.title), target: '_blank', rel: 'noopener noreferrer' } }, shortTitle(x.title));
        });
      };
      var until = hhmm(latest(saved, info.utc_offset || 0));
      var ahead = nextDay(saved.days || '1234567', (new Date(info.today + 'T12:00:00Z').getUTCDay() + 6) % 7 + 1);
      var later = ahead ? t('next_between', {
        day: ahead.ahead === 1 ? t('tomorrow') : t('day_' + ahead.day), from: saved.window_from, to: until
      }) : '';
      var nextText;
      if (info.running) nextText = t('today_running');
      else if (!saved.enabled) nextText = t('today_paused');
      else if (!anyPart) nextText = t('no_parts');
      else if (info.done || info.day_off) nextText = later;
      else if (info.tries >= saved.tries) nextText = t('today_gave_up', { n: saved.tries }) + ' ' + later;
      else if (info.planned) nextText = info.planned > info.now ? t('today_at', { time: self.clock(info.planned) }) :
        (info.tries ? t('today_retry', { n: info.tries }) : t('today_soon'));
      else nextText = t('today_unplanned');

      var endedAs = function (run) {
        return state(run.code === 0 ? 'ok' : run.code === 2 ? 'wait' : 'bad',
          t(run.code === 0 ? 'last_ok' : run.code === 2 ? 'last_errors' : 'last_failed') + ' · ' + run.time.slice(0, 16));
      };
      // An empty list arrives as an object from Lua.
      var list = function (v) { return Array.isArray(v) ? v : []; };
      var summary = function (run) {
        var all = list(run && run.summary);
        return all.length ? h('ul', { staticClass: 'cs-summary' }, all.map(function (l) { return h('li', words(l)); })) : null;
      };
      var last = info.last;
      var dry = info.last_dry;
      // What is to be looked at comes from the newest run that finished, dry or not: it only reads.
      var seen = [dry, last].filter(function (r) { return r && r.code !== 1; })[0] || last || dry;
      var look = seen ? list(seen.items) : [];
      var shownLook = self.allLook ? look : look.slice(0, LOOK_FIRST);
      var lookBlock = seen ? h('div', { staticClass: 'cs-look' }, [
        h('h4', t('look_title') + (look.length ? ' (' + look.length + ')' : '')),
        look.length ? h('ul', shownLook.map(function (l, i) {
          var at = l.indexOf(' ');
          var icon = l.slice(0, at);
          return h('li', { key: i }, [
            h('span', { staticClass: 'cs-dot', class: icon === '✗' ? 'is-bad' : icon === '⚠' ? 'is-wait' : '' }),
            h('span', words(l.slice(at + 1)))
          ]);
        })) : h('span', { staticClass: 'cs-weak' }, t('look_none')),
        look.length > LOOK_FIRST ? link(self.allLook ? t('show_less') : t('show_all', { n: look.length }), function () { self.allLook = !self.allLook; }) : null
      ]) : null;

      var cannot = info.running || self.starting || !info.credentials || !info.installed || !anyPart;
      var statusCard = card(t('status_title'), [
        desc([t('desc_1'), t('desc_2')]),
        h('ul', { staticClass: 'cs-list' }, [
          row(t('status_label'), status),
          row(t('next_label'), h('span', nextText)),
          row(t('last_label'), last ? endedAs(last) : h('span', { staticClass: 'cs-weak' }, t('never')))
        ]),
        summary(last),
        lookBlock,
        dry ? h('ul', { staticClass: 'cs-list cs-dry' }, [row(t('dry_last_label'), h('span', { staticClass: 'cs-part' }, [
          endedAs(dry), summary(dry) ? link(self.shown.dry ? t('options_hide') : t('show'), function () { self.toggleShown('dry'); }) : null
        ]), t('dry_last_tip'))]) : null,
        self.shown.dry ? summary(dry) : null,
        h('div', { staticClass: 'cs-btns' }, [
          h('gl-button', { attrs: { disabled: cannot }, on: { click: function () { self.start({ dry: true }); } } }, t('dry_btn')),
          h('gl-button', { attrs: { type: 'primary', disabled: cannot }, on: { click: self.askRun } }, info.running || self.starting ? t('running') : t('run_btn'))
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
      var queueField = function (key) {
        var q = self.queues[self.queueName(key)];
        return h('span', { staticClass: 'cs-field' }, [
          h('el-input', {
            staticClass: 'cs-input', attrs: { placeholder: self.queueName(key), maxlength: 200 },
            model: { value: s[key], callback: function (v) { s[key] = v; self.queueTyped(); }, expression: key }
          }),
          q ? h('span', { staticClass: 'cs-count', class: q.missing ? 'is-bad' : '' }, q.missing ? t('queue_missing') : t('queue_count', { n: q.files })) : null
        ]);
      };
      // What a part is set to, in a few words, for its folded row.
      var inShort = function (p) {
        return OF_PART[p].map(function (f) {
          if (f[1] === 'number') return t('n_a_run', { n: s[f[0]] });
          if (f[1] === 'switch') return null;
          if (f[1] === 'own') { var o = self.queues[self.queueName(f[0])]; return o && o.missing ? t(f[0]) + ': ' + t('queue_missing') : null; }
          var q = self.queues[self.queueName(f[0])];
          return q ? (q.missing ? t('queue_missing') : t('in_queue', { n: q.files })) : null;
        }).filter(Boolean).join(' · ');
      };
      var partRows = [];
      PARTS.forEach(function (p) {
        var off = !s.enabled || (p === 'talk' && !s.parts.file);
        var more = OF_PART[p] && !off && s.parts[p];
        var open = more && self.shown[p];
        partRows.push(row(t('part_' + p), h('span', { staticClass: 'cs-part' }, [
          more && !open ? h('span', { staticClass: 'cs-weak' }, inShort(p)) : null,
          more ? link(open ? t('options_hide') : t('options_show'), function () { self.toggleShown(p); }) : null,
          sw(s.parts, p, off)
        ]), t('part_' + p + '_tip')));
        if (!open) return;
        OF_PART[p].forEach(function (f) {
          var control = f[1] === 'switch' ? sw(s, f[0]) : f[1] === 'number' ? choice(s, f[0], f[2]) : queueField(f[0]);
          partRows.push(row(t(f[0]), control, f[1] === 'queue' ? t('queue_tip') : f[1] === 'own' ? t('own_tip') : null, 'deep'));
        });
      });
      var cut = latest(s, info.utc_offset || 0);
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
          cut < minutes(s.window_to) && minutes(s.window_to) - minutes(s.window_from) >= 30 ?
            h('li', { key: 'until', staticClass: 'cs-until' }, [h('div', { staticClass: 'cs-weak' }, t('window_until', { time: hhmm(cut) }))]) : null,
          row(t('dry_label'), sw(s, 'dry_run'), t('dry_tip')),
          h('li', { key: 'more' }, [h('div', [link(self.shown.schedule ? t('options_hide') : t('options_more'), function () { self.toggleShown('schedule'); })])])
        ].concat(self.shown.schedule ? [
          row(t('tries_label'), choice(s, 'tries', TRIES), t('tries_tip')),
          row(t('pace_label'), choice(s, 'edits_per_minute', PACES, function (v) { return v ? t('pace_n', { n: v }) : t('pace_free'); }), t('pace_tip')),
          row(t('log_days_label'), choice(s, 'log_days', LOG_DAYS, function (v) { return t('n_days', { n: v }); }))
        ] : []))
      ]);
      var settingsCard = card(t('parts_label'), [h('ul', { staticClass: 'cs-list' }, partRows)]);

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
      var TONES = { '✗': 'is-bad', '⚠': 'is-warn', '✓': 'is-ok', '=': 'is-sum' };
      var cutLine = self.log && self.log.cut ? h('div', { staticClass: 'cs-weak' }, t('log_cut')) : null;
      var runBlock = function (run, i) {
        var going = run.code === null && i === 0 && info.running && self.logDate === info.today;
        var head = going ? state('wait', t('running')) : state(run.code === 0 ? 'ok' : run.code === 2 ? 'wait' : 'bad',
          run.time + ' · ' + (run.dry ? t('dry_label') + ' · ' : '') + t(run.code === 0 ? 'last_ok' : run.code === 2 ? 'last_errors' : 'last_failed'));
        // Only the last one is open until it is asked for; the key counts from the day's first run.
        var key = 'run-' + self.logDate + '-' + (runs.length - i);
        var open = self.shown[key] === undefined ? i === 0 : self.shown[key];
        return h('div', { key: key, staticClass: 'cs-run' }, [h('h4', [
          head, run.lines.length ? link(open ? t('options_hide') : t('show'), function () { self.$set(self.shown, key, !open); }) : null
        ])].concat(!open ? [] : run.lines.map(function (l) {
          return h('div', { staticClass: 'cs-line', class: TONES[l.icon] || '' }, [h('span', l.icon === '=' ? '' : l.icon), h('span', words(l.text))]);
        })));
      };
      var runs = self.details ? [] : runsOf(list(logLines));
      var logCard = card(t('log_title'), [
        h('ul', { staticClass: 'cs-list' }, [
          row(t('log_day'), dates.length ? h('el-select', {
            attrs: { 'popper-class': 'main-select', placeholder: ' ' },
            model: { value: self.logDate, callback: function (v) { self.logDate = v; self.log = null; self.loadLog(); }, expression: 'logDate' }
          }, dates.map(function (d) { return h('el-option', { key: d, attrs: { value: d, label: d } }); })) : h('span', { staticClass: 'cs-weak' }, t('no_logs'))),
          dates.length ? row(t('log_details'), h('gl-switch', { attrs: { size: 'small' }, model: {
            value: self.details, callback: function (v) { self.details = v; self.log = null; self.loadLog(); }, expression: 'details'
          } }), t('log_details_tip')) : null
        ])
      ].concat(!self.log ? [] : self.details ? [h('div', { ref: 'raw', staticClass: 'cs-log' }, [cutLine].concat(list(logLines).map(function (l) {
        var tone = /\s✗\s/.test(l) ? 'is-bad' : /\s⚠\s/.test(l) ? 'is-warn' : /\s✓\s/.test(l) ? 'is-ok' : '';
        return h('div', { class: tone }, l);
      })))] : runs.length ? runs.map(runBlock).concat(cutLine) : [h('p', { staticClass: 'cs-weak' }, t('log_no_runs'))]));

      var saveBar = self.dirty ? h('div', { key: 'save', staticClass: 'cs-save' }, [
        h('span', t('unsaved')),
        link(t('discard'), self.discard, self.saving),
        h('gl-button', { attrs: { type: 'primary', disabled: self.saving }, on: { click: self.save } }, self.$t('core.apply'))
      ]) : null;

      return h('div', { staticClass: 'commonssweep' }, [
        h('gl-title', { attrs: { title: self.$t('menu_commonssweep') } }),
        self.error ? h('p', { staticClass: 'cs-error' }, self.error) : null,
        statusCard,
        scheduleCard,
        settingsCard,
        connectionsCard,
        accountCard,
        logCard,
        saveBar
      ]);
    }
  };
})();
