/* Creator Utility Lab — cul-agent.js: shared task-execution engine for the
 * AI Command Center (site/agent/). Plain JS, no dependencies, no modules.
 * 'use strict', ES5-style var/function, matching cul-store.js. Contract:
 * files/AI_AGENT_PLAN.md §3. Exposes window.CULAgent.
 * Storage: localStorage keys cul_agent_* (tasks, memory, settings,
 * schedules, logs, connections, outputs, stopped, usage); in-memory
 * fallback when localStorage throws. No IndexedDB here (jsdom must run it).
 * No network call anywhere except a fetch to the Worker URL
 * inside ai.call() (the site default, or an endpoint + model saved in
 * settings). Generation is AI-first: generative subtasks call the Worker
 * and are labelled "AI-generated — Workers AI (Gemma)"; when the AI call
 * fails the engine falls back to template output and says so in the
 * header and the task log. Nothing is faked as AI output, a live
 * trend, a published post, or a connected account. */
(function (global) {
  'use strict';

  var VERSION = 1;

  /* ---- Storage keys ---------------------------------------------------- */
  var KEYS = {
    tasks: 'cul_agent_tasks',
    memory: 'cul_agent_memory',
    settings: 'cul_agent_settings',
    schedules: 'cul_agent_schedules',
    logs: 'cul_agent_logs',
    connections: 'cul_agent_connections',
    outputs: 'cul_agent_outputs',
    stopped: 'cul_agent_stopped',
    usage: 'cul_agent_usage',
    templates: 'cul_agent_templates',
    context: 'cul_agent_context'
  };

  /* ---- Projects (defaults, user-editable in Memory; never hard-code one
   * project's rules into another) ---------------------------------------- */
  var PROJECTS = {
    health: { id: 'health', name: 'The Health Files', site: 'thehealthfilesofficial.wordpress.com', facebookPage: 'Health Files', facebookPageId: '61596165282055', language: 'English', channels: ['WordPress', 'Facebook'],
      cadence: ['Facebook post', 'WordPress article', 'Facebook post', 'Engage / reply to comments', 'Facebook post', 'WordPress article', 'Weekly review'],
      rules: ['Reputable sources only.', 'No invented citations or statistics.', 'A medical disclaimer goes on every health output.'] },
    inside: { id: 'inside', name: 'INSIDE YOU DAILY', site: '', facebookPage: '', facebookPageId: '', language: 'English', channels: ['YouTube Shorts'],
      cadence: ['Shorts script', 'Shorts script', 'Shorts script', 'Shorts script', 'Shorts script', 'Shorts script', 'Weekly review'],
      rules: ['Human-body facts, educational Shorts.', 'Blocked topics (sexual health) are refused with an explanation.', 'No diagnosis or treatment claims.'] },
    football: { id: 'football', name: 'Football World', site: '', facebookPage: 'Football World', facebookPageId: '61579485733080', language: 'English', channels: ['YouTube', 'Facebook'],
      cadence: ['Documentary outline', 'Facebook post', 'Documentary outline', 'Facebook post', 'Documentary outline', 'Facebook post', 'Weekly review'],
      rules: ['Verified facts only.', 'No fabricated stats, scores, dates or quotes.', 'Every output carries a "verify before publishing" checklist.'] }
  };
  var PROJECT_IDS = ['health', 'inside', 'football'];

  /* INSIDE YOU DAILY blocklist (plan §3). A topic matching any entry is
   * refused: the task fails with a clear "blocked topic" error, no output. */
  var INSIDE_BLOCKLIST = ['sex', 'sexual', 'porn', 'erectile', 'libido',
    'viagra', 'masturbat', 'orgasm', 'penis', 'vagina', 'genitals',
    'std', 'sti'];

  var STATUSES = ['pending', 'planning', 'running',
    'waiting_for_integration', 'completed', 'failed', 'retry_scheduled'];
  var CONNECTION_STATUSES = ['not_configured', 'awaiting_authorization',
    'connected', 'permission_denied', 'temporarily_unavailable',
    'quota_exhausted'];
  var INTENTS = ['research_topics', 'seo_package', 'facebook_posts',
    'wordpress_article', 'content_calendar', 'check_tasks', 'script',
    'thumbnail_brief', 'general'];

  var SUBTASK_TIMEOUT_MS = 30000;
  var MAX_RETRIES = 2;
  var DEFAULT_DAILY_LIMIT = 50;
  var TEMPLATE_LABEL = 'Template mode — no AI connected';
  var AI_LABEL = 'AI-generated — Workers AI (Gemma)';
  var HEALTH_DISCLAIMER = 'Medical disclaimer: This content is for general ' +
    'information only and is not medical advice. It does not replace ' +
    'professional advice, diagnosis or treatment. Speak to a qualified ' +
    'health professional about any health question or before changing ' +
    'any health habit.';
  var FOOTBALL_CHECKLIST = 'Verify before publishing:\n' +
    '- [ ] Every date, score and name checked against a reliable source\n' +
    '- [ ] No quote used unless you have the original source for it\n' +
    '- [ ] Every fact comes from a source you can name — nothing invented\n' +
    '- [ ] Footage and images are cleared for use\n' +
    '- [ ] Thumbnail text matches what the video actually shows';

  var WORD_NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  var STOPWORDS = ['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on',
    'for', 'with', 'about', 'how', 'why', 'what', 'is', 'are', 'by', 'at'];

  /* ---- In-memory fallback (used when localStorage throws) -------------- */
  var memoryStore = {};
  var lsUsable = null;

  function lsAvailable() {
    if (lsUsable !== null) return lsUsable;
    try {
      var k = '__cul_agent_probe__';
      global.localStorage.setItem(k, '1');
      global.localStorage.removeItem(k);
      lsUsable = true;
    } catch (e) { lsUsable = false; }
    return lsUsable;
  }
  function storeGet(key, fallback) {
    try {
      if (lsAvailable()) {
        var raw = global.localStorage.getItem(key);
        if (raw === null) return fallback;
        return JSON.parse(raw);
      }
    } catch (e) { /* fall through to memory */ }
    if (Object.prototype.hasOwnProperty.call(memoryStore, key)) {
      return memoryStore[key];
    }
    return fallback;
  }
  function storeSet(key, value) {
    try {
      if (lsAvailable()) {
        global.localStorage.setItem(key, JSON.stringify(value));
        return;
      }
    } catch (e) { /* fall through to memory */ }
    memoryStore[key] = value;
  }

  /* ---- Small helpers ---------------------------------------------------- */
  function newId(prefix) {
    return (prefix || 'task') + '_' + Date.now().toString(36) +
      Math.random().toString(36).slice(2, 8);
  }
  function nowISO() { return new Date().toISOString(); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function isValidDate(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    var d = new Date(iso + 'T12:00:00');
    return !isNaN(d) && d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' +
      pad(d.getDate()) === iso;
  }
  function addDays(iso, n) {
    if (!isValidDate(iso)) return todayISO();
    var d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() + Number(n));
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug',
    'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday',
    'Friday', 'Saturday'];
  function formatDate(iso) {
    if (!isValidDate(iso)) return iso || '';
    var d = new Date(iso + 'T12:00:00');
    return DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS[d.getMonth()] +
      ' ' + d.getFullYear();
  }
  function clone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }
  function titleCase(s) {
    return String(s || '').replace(/\w\S*/g, function (w) {
      return w.charAt(0).toUpperCase() + w.slice(1);
    });
  }
  function cleanSpaces(s) {
    return String(s || '').replace(/\s+/g, ' ').replace(/^[\s,.;:!?-]+/, '')
      .replace(/[\s,.;:!?-]+$/, '').trim();
  }
  function normaliseCommand(command) {
    return String(command || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function topicWords(topic) {
    var words = String(topic || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/);
    var out = [];
    words.forEach(function (w) {
      if (w && STOPWORDS.indexOf(w) === -1 && out.indexOf(w) === -1) out.push(w);
    });
    return out;
  }
  function truncate100(s) {
    s = String(s || '');
    if (s.length <= 100) return s;
    return s.slice(0, 97).trim() + '...';
  }

  /* ---- State ------------------------------------------------------------ */
  var listeners = [];
  var queueRunning = false;
  var runningTaskId = null;
  var initialised = false;

  function notify(task) {
    var copy = task ? clone(task) : null;
    listeners.forEach(function (cb) {
      try { cb(copy); } catch (e) { /* a listener must never break the engine */ }
    });
  }
  function onChange(cb) {
    if (typeof cb !== 'function') throw new Error('onChange needs a function');
    listeners.push(cb);
    return function () {
      var i = listeners.indexOf(cb);
      if (i !== -1) listeners.splice(i, 1);
    };
  }

  /* ---- Logs ------------------------------------------------------------- */
  function getLogs() { return storeGet(KEYS.logs, []); }
  function addLog(action, detail) {
    var logs = getLogs();
    logs.push({ t: nowISO(), action: action, detail: String(detail || '') });
    if (logs.length > 200) logs = logs.slice(logs.length - 200);
    storeSet(KEYS.logs, logs);
  }

  /* ---- Settings ---------------------------------------------------------- */
  function defaultSettings() {
    return {
      dailyLimit: DEFAULT_DAILY_LIMIT,
      theme: 'light',
      timezone: 'Asia/Karachi',
      aiEndpoint: '',
      aiModel: '',
      /* workers.* is what the Settings / Connected Accounts pages save
       * (endpoint, model). The engine reads it via effectiveAiConfig()
       * so a saved endpoint actually reaches ai.call(). No API key is
       * stored anywhere: the Worker needs no key (it calls Workers AI
       * through its AI binding). */
      workers: { endpoint: '', model: '' },
      publishing: { health: false, inside: false, football: false },
      automation: { health: true, inside: true, football: true }
    };
  }
  function getSettings() {
    var saved = storeGet(KEYS.settings, null);
    var base = defaultSettings();
    if (!saved || typeof saved !== 'object') return base;
    Object.keys(base).forEach(function (k) {
      if (saved[k] !== undefined) base[k] = saved[k];
    });
    if (typeof base.dailyLimit !== 'number' || isNaN(base.dailyLimit)) {
      base.dailyLimit = DEFAULT_DAILY_LIMIT;
    }
    base.dailyLimit = Math.max(10, Math.min(200, Math.round(base.dailyLimit)));
    /* Keep a saved workers.* object intact (field by field, so a partial
     * save never drops the stored endpoint): saveSettings() rebuilds from here,
     * so dropping it would silently wipe the Settings-page endpoint.
     * A workers.key saved by an older version is deliberately NOT copied
     * back here, so it is purged from storage on the next save. */
    if (saved.workers && typeof saved.workers === 'object') {
      base.workers = {
        endpoint: typeof saved.workers.endpoint === 'string' ? saved.workers.endpoint : '',
        model: typeof saved.workers.model === 'string' ? saved.workers.model : ''
      };
    }
    return base;
  }
  function saveSettings(patch) {
    var next = getSettings();
    Object.keys(patch || {}).forEach(function (k) { next[k] = patch[k]; });
    if (typeof next.dailyLimit === 'number') {
      next.dailyLimit = Math.max(10, Math.min(200, Math.round(next.dailyLimit)));
    }
    storeSet(KEYS.settings, next);
    syncAiStatus();
    return clone(next);
  }

  /* ---- Usage / daily limit ---------------------------------------------- */
  function getUsageRaw() {
    return storeGet(KEYS.usage, { date: todayISO(), count: 0 });
  }
  function resetDailyUsageIfNeeded() {
    var usage = getUsageRaw();
    if (!usage || usage.date !== todayISO()) {
      usage = { date: todayISO(), count: 0 };
      storeSet(KEYS.usage, usage);
    }
    return usage;
  }
  function getUsage() {
    var usage = resetDailyUsageIfNeeded();
    var settings = getSettings();
    return {
      date: usage.date,
      count: usage.count,
      limit: settings.dailyLimit,
      remaining: Math.max(0, settings.dailyLimit - usage.count)
    };
  }
  function incrementUsage() {
    var usage = resetDailyUsageIfNeeded();
    usage.count = (usage.count || 0) + 1;
    storeSet(KEYS.usage, usage);
    return usage;
  }

  /* ---- Connections ------------------------------------------------------- */
  function defaultConnections() {
    var now = nowISO();
    var D = function (status, detail) { return { status: status, detail: detail, updatedAt: now }; };
    return {
      youtube: D('not_configured', 'Not configured. Owner setup: create a Google Cloud project, enable the YouTube Data API v3, create OAuth 2.0 credentials, authorise the channel, then connect it here. Upload and scheduling are not possible until then.'),
      facebook: D('not_configured', 'Not configured. Owner setup: create a Meta developer app, add Facebook Login and the Graph API, request the pages_manage_posts permission (App Review if required), connect the Page, then connect it here. Publishing is not possible until then.'),
      wordpress: D('not_configured', 'Not configured. Owner setup: on thehealthfilesofficial.wordpress.com create an Application Password (or set up OAuth), then enter it in Settings. Publishing is not possible until then.'),
      workers_ai: D('not_configured', 'Not configured. Owner setup: create a Cloudflare Worker that proxies Workers AI, then set its URL and a verified model in Settings. No AI generation happens until then.')
    };
  }
  function getConnections() {
    var saved = storeGet(KEYS.connections, null);
    var base = defaultConnections();
    if (!saved || typeof saved !== 'object') return base;
    Object.keys(base).forEach(function (k) {
      if (saved[k] && typeof saved[k] === 'object') {
        if (CONNECTION_STATUSES.indexOf(saved[k].status) !== -1) {
          base[k].status = saved[k].status;
        }
        if (saved[k].detail) base[k].detail = saved[k].detail;
        if (saved[k].updatedAt) base[k].updatedAt = saved[k].updatedAt;
      }
    });
    return base;
  }
  function saveConnections(connections) {
    storeSet(KEYS.connections, connections);
    /* Keep the publicly exposed snapshot in sync: pages that read
     * CULAgent.connections must see the same stored value the engine
     * just wrote, not a load-time copy. */
    if (global.CULAgent) {
      try { global.CULAgent.connections = clone(connections); } catch (e) { /* snapshot is best-effort */ }
    }
  }
  function setConnection(name, status, detail) {
    if (!defaultConnections()[name]) throw new Error('Unknown connection: ' + name);
    if (CONNECTION_STATUSES.indexOf(status) === -1) {
      throw new Error('Unknown connection status: ' + status);
    }
    var connections = getConnections();
    connections[name] = {
      status: status,
      detail: detail || connections[name].detail,
      updatedAt: nowISO()
    };
    saveConnections(connections);
    return clone(connections[name]);
  }

  /* Persist the Workers AI connection status. The engine is the single
   * writer of cul_agent_connections.workers_ai: it is written here on a
   * real aiCall() outcome (and from the Settings Test via setConnection),
   * never from a guess. A storage failure must never break the AI call
   * that just succeeded or failed, so errors are swallowed. */
  function setStoredAiConnection(status, detail) {
    try { setConnection('workers_ai', status, detail); } catch (e) { /* stored status is best-effort */ }
  }

  /* ---- AI engine ----------------------------------------------------------
   * status is 'not_configured' until an endpoint + a model are resolved
   * (site defaults below, or saved settings); then 'awaiting_authorization'
   * (no test has ever succeeded). A successful call() moves it to
   * 'connected'; a failed request moves it to 'temporarily_unavailable';
   * a Worker quota reply (code 3036) moves it to 'quota_exhausted'.
   * call() throws a plain Error 'AI engine not configured' unless endpoint
   * + model are set, and NEVER falls back silently to fake generation —
   * including on a Worker {ok:false} reply, whose error text is thrown
   * verbatim. */
  /* ---- Workers AI default endpoint ---------------------------------------
   * DEFAULT_AI_ENDPOINT is the site-wide default Worker URL (live since
   * 6 Dec 2026, runs files/workers-ai/worker.js with the AI binding).
   * A saved user endpoint always wins over this
   * default (saved aiEndpoint first, then the workers.endpoint value saved
   * by Settings / Connected Accounts). No secret is ever stored here: the
   * Worker needs no key (it calls Workers AI through its AI binding). */
  var DEFAULT_AI_ENDPOINT = 'https://creator-lab-ai.hamadkhanmarwat33.workers.dev'; // deployed Worker URL (live 6 Dec 2026, runs the real worker.js with the AI binding)
  // Default model id, verified live 6 Dec 2026: the Worker smoke test and
  // the Settings Test both returned real text from this model. The Worker
  // ignores the caller-supplied model and always runs its own fixed MODEL,
  // so this value is only the engine's gate/display value — a saved model
  // in settings still wins over it, and a future deprecation would be
  // fixed in the Worker, not here.
  var DEFAULT_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it';

  /* Resolve the effective Workers AI config. Precedence for the endpoint:
   * saved aiEndpoint > saved workers.endpoint (Settings / Accounts pages)
   * > DEFAULT_AI_ENDPOINT above. Same precedence for the model, with
   * DEFAULT_AI_MODEL as the last fallback — so a fresh browser with no
   * saved settings still calls the Worker instead of silently staying in
   * template mode (that gap was found by the live browser test 6 Dec 2026:
   * the Test button passed while commands stayed in template mode, because
   * the model had no default). This also bridges the Settings pages, which
   * store the endpoint under workers.endpoint, to ai.call(), which
   * previously only read aiEndpoint — without this bridge a saved endpoint
   * never reached the engine. */
  function effectiveAiConfig() {
    var settings = getSettings();
    var w = (settings.workers && typeof settings.workers === 'object') ? settings.workers : {};
    return {
      endpoint: settings.aiEndpoint || w.endpoint || DEFAULT_AI_ENDPOINT || '',
      model: settings.aiModel || w.model || DEFAULT_AI_MODEL || ''
    };
  }

  /* Turn a Worker {ok:false, error, code} reply into an honest Error.
   * Quota errors (code 3036 / HTTP 429) get the plain-language prefix the
   * UI shows ("daily free allocation used up, resets 00:00 UTC") and set
   * ai.status to 'quota_exhausted'. Every other Worker error sets
   * 'temporarily_unavailable'. The Worker's own error text is always
   * carried in the message; nothing is invented and there is NEVER a
   * fallback to template output on a Worker error. */
  function workerError(data) {
    var code = data.code;
    var errText = (typeof data.error === 'string' && data.error) ? data.error : 'Workers AI request failed';
    var isQuota = code === 3036 || code === '3036' || /3036/.test(errText) ||
      /daily free allocation|neurons.*used up|allocation.*used up/i.test(errText);
    if (isQuota) {
      ai.status = 'quota_exhausted';
      setStoredAiConnection('quota_exhausted',
        'Workers AI daily free allocation used up (resets 00:00 UTC).');
      return new Error('Workers AI daily free allocation used up (resets 00:00 UTC): ' + errText);
    }
    ai.status = 'temporarily_unavailable';
    setStoredAiConnection('temporarily_unavailable',
      'The Worker answered with an error: ' + errText);
    return new Error('Workers AI error' + (code !== undefined && code !== null && code !== '' ? ' ' + code : '') + ': ' + errText);
  }

  function syncAiStatus() {
    var cfg = effectiveAiConfig();
    /* The STORED workers_ai status is the source of truth across reloads:
     * a previous real call already proved the Worker works, so in-memory
     * ai.status must reflect it instead of always restarting at
     * 'awaiting_authorization'. A stored 'not_configured' is promoted to
     * 'awaiting_authorization' once an endpoint + model resolve (the
     * Worker is configured but no real call has succeeded yet). A stored
     * connected/quota/temporarily_unavailable state is never demoted here
     * — only a real aiCall() outcome changes it. */
    var stored = null;
    try { stored = getConnections().workers_ai || null; } catch (e) { stored = null; }
    if (cfg.endpoint && cfg.model) {
      if (stored && stored.status === 'connected') ai.status = 'connected';
      else if (stored && stored.status === 'quota_exhausted') ai.status = 'quota_exhausted';
      else if (stored && stored.status === 'temporarily_unavailable') ai.status = 'temporarily_unavailable';
      else if (ai.status === 'not_configured') ai.status = 'awaiting_authorization';
      /* The stored status is NOT promoted here: it stays 'not_configured'
       * until a real AI call succeeds (aiCall) or an endpoint is saved
       * (Settings) — that is what makes Connected honest. */
    } else {
      ai.status = 'not_configured';
    }
    ai.endpoint = cfg.endpoint;
    ai.model = cfg.model;
    /* Keep the Command Center banner honest: it is static HTML, so rewrite
     * its first line from the real status on every load. (Found by the live
     * browser test 6 Dec 2026: the banner still claimed template mode
     * after the Worker was live.) */
    try {
      if (typeof document !== 'undefined' && document.getElementById) {
        var note = document.getElementById('engineNote');
        if (note) {
          var first = note.querySelector('strong');
          if (first) {
            if (ai.status === 'connected' || ai.status === 'awaiting_authorization') {
              first.textContent = 'AI connected — Workers AI (Gemma) is on.';
            } else if (ai.status === 'quota_exhausted') {
              first.textContent = 'AI paused — the daily free Workers AI allocation is used up (resets 00:00 UTC).';
            } else if (ai.status === 'temporarily_unavailable') {
              first.textContent = 'AI temporarily unavailable — the Worker answered with an error.';
            } else {
              first.textContent = 'Template mode — no AI connected.';
            }
          }
        }
      }
    } catch (e) { /* banner is cosmetic; never break init for it */ }
  }
  /* The AbortController for the in-flight aiCall(), if any. stopAll()
   * aborts it, and a subtask timeout aborts it too, so a STOP actually
   * cancels the Worker fetch instead of leaving it running in the
   * background. Only one task runs at a time, so a single controller is
   * enough; it is cleared as soon as its call settles. */
  var aiAbort = null;
  function abortAiCall() {
    if (aiAbort) {
      try { aiAbort.abort(); } catch (e) { /* already settled */ }
      aiAbort = null;
    }
  }
  function aiCall(prompt) {
    var cfg = effectiveAiConfig();
    var endpoint = cfg.endpoint;
    var model = cfg.model;
    if (!endpoint || !model) {
      return Promise.reject(new Error('AI engine not configured'));
    }
    if (typeof global.fetch !== 'function') {
      return Promise.reject(new Error('AI engine not configured'));
    }
    /* A stopped engine never starts a new AI call. (Checked after the
     * config checks so a stopped engine still reports 'not configured'
     * when nothing is configured at all.) */
    if (isStopped()) {
      return Promise.reject(new Error('Stopped by user'));
    }
    var controller = null;
    if (typeof AbortController !== 'undefined') {
      try { controller = new AbortController(); aiAbort = controller; } catch (e) { controller = null; }
    }
    return global.fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model, prompt: String(prompt || '') }),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        /* Worker contract (files/workers-ai/worker.js): {ok:true, text,
         * model} on success, {ok:false, error, code} on failure. An
         * {ok:false} reply is a genuine Worker error: surface it via
         * workerError() and never fall back to template output. The HTTP
         * status is checked after it, so a 429 carrying {ok:false,
         * code 3036} reports the quota message, not a bare HTTP error. */
        if (data && typeof data === 'object' && data.ok === false) {
          throw workerError(data);
        }
        if (!res.ok) {
          ai.status = 'temporarily_unavailable';
          setStoredAiConnection('temporarily_unavailable',
            'The Worker answered with HTTP ' + res.status + ' — not a working AI endpoint.');
          throw new Error('AI engine request failed: HTTP ' + res.status);
        }
        ai.status = 'connected';
        /* A real success flips the STORED status too — not just the
         * in-memory one. This is the write that makes Connected Accounts
         * and Limits show Connected. */
        setStoredAiConnection('connected',
          'Connected — the Worker answered with real AI text' +
          (data && typeof data.model === 'string' && data.model ? ' (model: ' + data.model + ')' : '') +
          '. Last successful call ' + nowISO() + '.');
        if (aiAbort === controller) aiAbort = null;
        if (data && typeof data === 'object') {
          if (typeof data.response === 'string') return data.response;
          if (typeof data.result === 'string') return data.result;
          if (typeof data.text === 'string') return data.text;
          if (data.choices && data.choices[0] &&
            data.choices[0].message &&
            typeof data.choices[0].message.content === 'string') {
            return data.choices[0].message.content;
          }
          if (typeof data.output === 'string') return data.output;
        }
        return JSON.stringify(data);
      });
    }).catch(function (err) {
      if (aiAbort === controller) aiAbort = null;
      /* An abort is a user STOP (or a subtask timeout), not an outage:
       * never let it flip the AI status to 'temporarily_unavailable',
       * and never let it overwrite a quota state workerError() set. */
      if (err && err.name === 'AbortError') throw err;
      if (isStopped()) throw err;
      /* Errors workerError() (or the HTTP branch above) already classified
       * keep the status and detail they set; only a transport failure
       * (fetch rejecting) flips the status here. */
      if (err && typeof err.message === 'string' &&
        (/^Workers AI daily free allocation/.test(err.message) ||
         /^Workers AI error/.test(err.message) ||
         /^AI engine request failed/.test(err.message))) {
        throw err;
      }
      if (ai.status !== 'quota_exhausted') {
        ai.status = 'temporarily_unavailable';
        setStoredAiConnection('temporarily_unavailable',
          'The Worker did not answer (' + (err && err.message ? err.message : 'network error') + ').');
      }
      throw err;
    });
  }
  var ai = {
    status: 'not_configured',
    endpoint: '',
    model: '',
    defaultEndpoint: DEFAULT_AI_ENDPOINT,
    call: aiCall
  };

  /* ---- Memory (per-project; never cross-apply rules) --------------------- */
  function getMemory() {
    var saved = storeGet(KEYS.memory, null);
    if (saved && typeof saved === 'object') return saved;
    var mem = {};
    PROJECT_IDS.forEach(function (id) {
      mem[id] = { notes: [], facts: [], rules: PROJECTS[id].rules.slice() };
    });
    storeSet(KEYS.memory, mem);
    return mem;
  }
  /* A memory entry is either a plain string (hand-typed, the historical
   * shape) or a write-back object {text, fromTaskId, addedAt,
   * kind:'accepted-output'}. Every renderer must handle BOTH types;
   * memoryEntryText() is the single normaliser — never read .text or
   * assume a string directly. */
  function memoryEntryText(entry) {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object' && typeof entry.text === 'string') return entry.text;
    return '';
  }
  function memoryEntryKind(entry) {
    if (entry && typeof entry === 'object' && entry.kind) return entry.kind;
    return 'hand-typed';
  }
  /* Write-back (Prompt 2, plan §4e): store a verbatim excerpt of an
   * accepted task output as a fact on the task's own project, with
   * provenance. Never paraphrases, never cross-project, never automatic
   * — the caller is always an explicit user click ("Remember this").
   * Returns {ok:true, entry} or {ok:false, error}. A second click for
   * the same task returns the existing entry instead of duplicating. */
  function rememberOutput(taskId, text, opts) {
    var options = opts || {};
    var tasks = getTasks();
    var task = null;
    tasks.forEach(function (t) { if (t.id === taskId) task = t; });
    if (!task) return { ok: false, error: 'Task not found: ' + taskId };
    var sourceText = (text !== undefined && text !== null) ? String(text)
      : (task.result && task.result.text ? String(task.result.text) : '');
    if (!sourceText.trim()) return { ok: false, error: 'Nothing to remember — this task has no output text.' };
    var excerpt = sourceText.length > 500 ? sourceText.slice(0, 499).trim() + '…' : sourceText;
    var project = task.project || options.project || null;
    if (!project || !PROJECTS[project]) {
      return { ok: false, error: 'This task has no project, so there is nowhere to remember it. Pick a project first.' };
    }
    var mem = getMemory();
    if (!mem[project] || typeof mem[project] !== 'object') mem[project] = { notes: [], facts: [], rules: PROJECTS[project].rules.slice() };
    if (!Array.isArray(mem[project].facts)) mem[project].facts = [];
    var existing = null;
    mem[project].facts.forEach(function (e) {
      if (e && typeof e === 'object' && e.fromTaskId === taskId) existing = e;
    });
    if (existing) return { ok: true, already: true, entry: clone(existing) };
    var entry = { text: excerpt, fromTaskId: taskId, addedAt: nowISO(), kind: 'accepted-output' };
    mem[project].facts.push(entry);
    storeSet(KEYS.memory, mem);
    addLog('memory_writeback', 'Remembered output from task ' + taskId + ' as a fact for ' + projectLabel(project) + '.');
    return { ok: true, entry: clone(entry) };
  }
  /* Forget one memory entry (write-back or hand-typed) by index within
   * one project's facts/notes array. Deleting the whole project memory
   * stays the memory page's own explicit action. */
  function removeMemoryEntry(project, field, index) {
    if (!PROJECTS[project]) return { ok: false, error: 'Unknown project: ' + project };
    if (field !== 'facts' && field !== 'notes') return { ok: false, error: 'Unknown memory field: ' + field };
    var mem = getMemory();
    if (!mem[project] || !Array.isArray(mem[project][field])) return { ok: false, error: 'No saved ' + field + ' for this project.' };
    if (index < 0 || index >= mem[project][field].length) return { ok: false, error: 'No memory entry at that position.' };
    var removed = mem[project][field].splice(index, 1)[0];
    storeSet(KEYS.memory, mem);
    return { ok: true, entry: removed };
  }

  /* ---- Prompt templates (Prompt 2, plan §4e) ---------------------------- */
  function defaultTemplates() {
    var now = nowISO();
    return [
      { id: 'tpl_builtin_research', name: 'Research topics', project: '', kind: 'research_topics', body: 'Research {count} video topics for {project} about {topic}', createdAt: now, updatedAt: now, builtin: true },
      { id: 'tpl_builtin_seo', name: 'SEO package', project: '', kind: 'seo_package', body: 'Create an SEO package for a video about {topic}', createdAt: now, updatedAt: now, builtin: true },
      { id: 'tpl_builtin_script', name: 'Script outline', project: '', kind: 'script', body: 'Write a script outline about {topic}', createdAt: now, updatedAt: now, builtin: true }
    ];
  }
  function getTemplates() {
    var saved = storeGet(KEYS.templates, null);
    if (saved === null || saved === undefined) {
      var seeded = defaultTemplates();
      storeSet(KEYS.templates, seeded);
      return clone(seeded);
    }
    if (!Array.isArray(saved)) return clone(defaultTemplates());
    return clone(saved);
  }
  function saveTemplates(list) { storeSet(KEYS.templates, list); return clone(list); }
  function templateSlots(body) {
    var slots = [];
    String(body || '').replace(/\{([a-zA-Z0-9_]+)\}/g, function (m, name) {
      if (slots.indexOf(name) === -1) slots.push(name);
      return m;
    });
    return slots;
  }
  /* Literal slot replacement: {topic}/{count}/{project} (or any
   * {slot} the caller supplies) are replaced; unknown slots are left
   * exactly as-is in the returned text so the user sees them. */
  function fillTemplate(id, values) {
    var list = getTemplates();
    var tpl = null;
    list.forEach(function (t) { if (t.id === id) tpl = t; });
    if (!tpl) return { ok: false, error: 'Template not found: ' + id, command: '' };
    var vals = values || {};
    var command = String(tpl.body || '');
    Object.keys(vals).forEach(function (k) {
      command = command.split('{' + k + '}').join(String(vals[k] === undefined || vals[k] === null ? '' : vals[k]));
    });
    var unknown = templateSlots(command);
    return { ok: true, command: command, template: clone(tpl), unknownSlots: unknown };
  }
  function saveTemplate(tpl) {
    if (!tpl || typeof tpl !== 'object') return { ok: false, error: 'No template given.' };
    var name = String(tpl.name || '').trim();
    var body = String(tpl.body || '').trim();
    if (!name) return { ok: false, error: 'A template needs a name.' };
    if (!body) return { ok: false, error: 'A template needs text.' };
    var list = getTemplates();
    var clash = null;
    list.forEach(function (t) {
      if (t.name && t.name.toLowerCase() === name.toLowerCase() && t.id !== tpl.id) clash = t;
    });
    if (clash) return { ok: false, error: 'A template named "' + name + '" already exists.' };
    var now = nowISO();
    var record;
    if (tpl.id) {
      var found = false;
      list = list.map(function (t) {
        if (t.id === tpl.id) {
          found = true;
          /* A builtin template is edited in place here only when the
           * caller explicitly passes its own id; the UI edits builtins
           * as a copy (duplicateTemplate) instead, so a builtin is
           * never silently overwritten by an edit form. */
          record = { id: t.id, name: name, project: tpl.project || '', kind: tpl.kind || '', body: body, createdAt: t.createdAt || now, updatedAt: now, builtin: !!t.builtin };
          return record;
        }
        return t;
      });
      if (!found) {
        record = { id: tpl.id, name: name, project: tpl.project || '', kind: tpl.kind || '', body: body, createdAt: tpl.createdAt || now, updatedAt: now, builtin: !!tpl.builtin };
        list.push(record);
      }
    } else {
      record = { id: newId('tpl'), name: name, project: tpl.project || '', kind: tpl.kind || '', body: body, createdAt: now, updatedAt: now, builtin: false };
      list.push(record);
    }
    saveTemplates(list);
    return { ok: true, template: clone(record) };
  }
  function deleteTemplate(id) {
    var list = getTemplates();
    var tpl = null;
    list.forEach(function (t) { if (t.id === id) tpl = t; });
    if (!tpl) return { ok: false, error: 'Template not found: ' + id };
    if (tpl.builtin) return { ok: false, error: 'Builtin templates cannot be deleted. Duplicate one to edit it as your own copy.' };
    saveTemplates(list.filter(function (t) { return t.id !== id; }));
    return { ok: true };
  }
  function duplicateTemplate(id) {
    var list = getTemplates();
    var tpl = null;
    list.forEach(function (t) { if (t.id === id) tpl = t; });
    if (!tpl) return { ok: false, error: 'Template not found: ' + id };
    var base = tpl.name + ' (copy)';
    var name = base, n = 2;
    while (list.some(function (t) { return t.name.toLowerCase() === name.toLowerCase(); })) { name = base + ' ' + n; n++; }
    var now = nowISO();
    var copy = { id: newId('tpl'), name: name, project: tpl.project || '', kind: tpl.kind || '', body: tpl.body, createdAt: now, updatedAt: now, builtin: false };
    list.push(copy);
    saveTemplates(list);
    return { ok: true, template: clone(copy) };
  }
  /* Reset restores the shipped builtin defaults and PRESERVES every
   * user-created template (builtin:false). It never deletes user work. */
  function resetTemplates() {
    var list = getTemplates().filter(function (t) { return !t.builtin; });
    var restored = defaultTemplates();
    var next = restored.concat(list);
    saveTemplates(next);
    return { ok: true, templates: clone(next), restored: restored.length, keptUser: list.length };
  }

  /* ---- Creator context (Prompt 2, plan §4e) ------------------------------ */
  function defaultContext() {
    return { channelName: '', niche: '', audience: '', tone: '', pastTitles: [], rejectedAngles: [], updatedAt: '' };
  }
  function normaliseContextList(v) {
    if (Array.isArray(v)) return v.map(function (x) { return String(x || '').trim(); }).filter(function (x) { return x; });
    if (typeof v === 'string') return v.split(/\r?\n|,/).map(function (x) { return x.trim(); }).filter(function (x) { return x; });
    return [];
  }
  function getContext(projectId) {
    var all = storeGet(KEYS.context, null);
    var ctx = (all && typeof all === 'object' && all[projectId] && typeof all[projectId] === 'object') ? all[projectId] : null;
    var base = defaultContext();
    if (!ctx) return base;
    Object.keys(base).forEach(function (k) { if (ctx[k] !== undefined) base[k] = ctx[k]; });
    base.pastTitles = normaliseContextList(base.pastTitles);
    base.rejectedAngles = normaliseContextList(base.rejectedAngles);
    return base;
  }
  function getAllContexts() {
    var out = {};
    PROJECT_IDS.forEach(function (id) { out[id] = getContext(id); });
    return out;
  }
  /* patch is merged over the project's own stored context only; another
   * project's context is never read or written here. */
  function saveContext(projectId, patch) {
    if (!PROJECTS[projectId]) return { ok: false, error: 'Unknown project: ' + projectId };
    var all = storeGet(KEYS.context, null);
    if (!all || typeof all !== 'object') all = {};
    var next = getContext(projectId);
    Object.keys(patch || {}).forEach(function (k) {
      if (k === 'pastTitles' || k === 'rejectedAngles') next[k] = normaliseContextList(patch[k]);
      else if (k === 'channelName' || k === 'niche' || k === 'audience' || k === 'tone') next[k] = String(patch[k] || '').trim();
    });
    next.updatedAt = nowISO();
    all[projectId] = next;
    storeSet(KEYS.context, all);
    return { ok: true, context: clone(next) };
  }
  /* Human-readable labels of the context fields that are actually set,
   * so the UI can list exactly what will be included before sending. */
  function contextIncludedFields(projectId) {
    var ctx = getContext(projectId);
    var fields = [];
    if (ctx.channelName) fields.push('channel name');
    if (ctx.niche) fields.push('niche');
    if (ctx.audience) fields.push('audience');
    if (ctx.tone) fields.push('tone');
    if (ctx.pastTitles.length) fields.push('past titles (' + ctx.pastTitles.length + ')');
    if (ctx.rejectedAngles.length) fields.push('rejected angles (' + ctx.rejectedAngles.length + ')');
    return fields;
  }
  function contextText(projectId) {
    var ctx = getContext(projectId);
    var parts = [];
    if (ctx.channelName) parts.push('Channel: ' + ctx.channelName);
    if (ctx.niche) parts.push('Niche: ' + ctx.niche);
    if (ctx.audience) parts.push('Audience: ' + ctx.audience);
    if (ctx.tone) parts.push('Tone: ' + ctx.tone);
    if (ctx.pastTitles.length) parts.push('Past titles that worked: ' + ctx.pastTitles.join('; '));
    if (ctx.rejectedAngles.length) parts.push('Rejected angles (do not use): ' + ctx.rejectedAngles.join('; '));
    return parts.join('\n');
  }
  function getSchedules() { return storeGet(KEYS.schedules, []); }
  function getOutputs() { return storeGet(KEYS.outputs, []); }
  function isStopped() {
    var v = storeGet(KEYS.stopped, false);
    if (v === true) return true;
    /* Legacy defence: the old hub STOP button wrote a raw '1' (not JSON),
     * which parses back as the number 1. Treat it as stopped too, so a
     * stop made before this fix still holds after it. The hub's own
     * isStopped() accepts '1' or 'true' for the same reason. */
    return v === 1 || v === '1';
  }

  /* ---- parseCommand ------------------------------------------------------
   * Returns {intent, project, topic, count, raw}. project is null when no
   * project keyword is present — the task then notes that the user must
   * pick a project; the engine never silently assumes one. */
  function detectProject(lower) {
    /* Multi-word project names win over bare keywords: "sexual health
     * for INSIDE YOU DAILY" must detect inside, not health. */
    if (lower.indexOf('the health files') !== -1 ||
      lower.indexOf('health files') !== -1) return 'health';
    if (lower.indexOf('inside you daily') !== -1 ||
      lower.indexOf('inside you') !== -1) return 'inside';
    if (lower.indexOf('football world') !== -1) return 'football';
    if (/\bhealth\b/.test(lower)) return 'health';
    if (/\binside\b/.test(lower)) return 'inside';
    if (/\bfootball\b/.test(lower)) return 'football';
    return null;
  }
  function detectIntent(lower) {
    if (/\b(check|show|list|review)\b[^.]*\btasks?\b/.test(lower) || lower.indexOf('task status') !== -1 || lower.indexOf('my tasks') !== -1 || lower.indexOf('what tasks') !== -1 || lower.indexOf('check tasks') !== -1) return 'check_tasks';
    if (lower.indexOf('calendar') !== -1 || lower.indexOf('7-day') !== -1 || lower.indexOf('7 day') !== -1 || (/\bplan\b/.test(lower) && (/\bweek\b/.test(lower) || /\bmonth\b/.test(lower))) || lower.indexOf('content plan') !== -1) return 'content_calendar';
    if (lower.indexOf('wordpress') !== -1 || (/\barticle\b/.test(lower) && (/\bwrite\b/.test(lower) || /\bdraft\b/.test(lower) || /\bcreate\b/.test(lower))) || lower.indexOf('blog post') !== -1 || lower.indexOf('blog article') !== -1) return 'wordpress_article';
    if (/\bscript\b/.test(lower)) return 'script';
    if (lower.indexOf('thumbnail') !== -1) return 'thumbnail_brief';
    if (lower.indexOf('seo') !== -1 || lower.indexOf('title and description') !== -1 || lower.indexOf('titles and description') !== -1 || ((lower.indexOf('optimise') !== -1 || lower.indexOf('optimize') !== -1) && lower.indexOf('title') !== -1)) return 'seo_package';
    if (lower.indexOf('facebook') !== -1 || lower.indexOf('caption') !== -1 || (/\bposts?\b/.test(lower) && (/\bwrite\b/.test(lower) || /\bdraft\b/.test(lower) || /\bcreate\b/.test(lower) || /\bmake\b/.test(lower)))) return 'facebook_posts';
    if (lower.indexOf('research') !== -1 || /\btopics?\b/.test(lower) || /\bideas?\b/.test(lower) || lower.indexOf('find me') !== -1) return 'research_topics';
    return 'general';
  }
  function extractCount(lower, intent) {
    var m = lower.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\b\s*(topics?|ideas?|posts?|articles?|scripts?|concepts?|days?|videos?|captions?)\b/);
    var n = null;
    if (m) {
      n = WORD_NUMBERS[m[1]] || parseInt(m[1], 10);
    } else {
      var d = lower.match(/\b(\d+)\s*-\s*day\b/);
      if (d) n = parseInt(d[1], 10);
    }
    if (n === null || isNaN(n) || n < 1) {
      if (intent === 'research_topics') return 5;
      if (intent === 'facebook_posts') return 2;
      if (intent === 'thumbnail_brief') return 3;
      if (intent === 'content_calendar') return 7;
      return 1;
    }
    if (intent === 'research_topics') return Math.max(1, Math.min(10, n));
    if (intent === 'facebook_posts') return Math.max(1, Math.min(5, n));
    if (intent === 'thumbnail_brief') return Math.max(1, Math.min(5, n));
    if (intent === 'content_calendar') return Math.max(1, Math.min(14, n));
    return Math.max(1, Math.min(10, n));
  }
  function extractTopic(raw, intent) {
    var quoted = raw.match(/"([^"]+)"/) || raw.match(/'([^']+)'/);
    if (quoted) return cleanSpaces(quoted[1]);
    var s = ' ' + String(raw || '') + ' ';
    /* Word-numbers ("two", "five") in a command almost always state a
     * count ("two facebook posts"), not part of the topic; strip them
     * before topic extraction. Digits are kept ("1995 Ajax team"). */
    s = s.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi, ' ');
    var stripPhrases = ['the health files', 'health files', 'inside you daily', 'inside you', 'football world', 'content calendar', '7-day', '7 day', 'seo package', 'seo', 'wordpress article', 'wordpress', 'facebook posts', 'facebook post', 'facebook', 'thumbnail brief', 'thumbnail', 'blog post', 'blog article', 'check tasks', 'task status', 'my tasks', 'research topics', 'topic ideas', 'research', 'topics', 'topic', 'ideas', 'idea', 'posts', 'post', 'article', 'script', 'captions', 'caption', 'calendar'];
    stripPhrases.forEach(function (p) {
      s = s.replace(new RegExp('\\b' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi'), ' ');
    });
    s = s.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\b\s*(topics?|ideas?|posts?|articles?|scripts?|concepts?|days?|videos?|captions?)\b/gi, ' ');
    s = s.replace(/\b(please|give me|show me|create|make|write|draft|generate|plan|find|find me|build|prepare|come up with|help me with|i want|i need|can you|could you|do a|do an|a|an)\b/gi, ' ');
    s = s.replace(/\b(about|on|for|of|to|in|into|with)\b/gi, ' ');
    s = cleanSpaces(s);
    if (!s) return intent === 'check_tasks' ? '' : 'General topic';
    return s;
  }
  function parseCommand(text) {
    var raw = String(text || '');
    var lower = raw.toLowerCase();
    var intent = detectIntent(lower);
    var project = detectProject(lower);
    var topic = extractTopic(raw, intent);
    var count = extractCount(lower, intent);
    return { intent: intent, project: project, topic: topic, count: count, raw: raw };
  }

  /* ---- Safety ------------------------------------------------------------ */
  function isBlockedTopic(project, topic) {
    if (project !== 'inside') return false;
    var lower = String(topic || '').toLowerCase();
    for (var i = 0; i < INSIDE_BLOCKLIST.length; i++) {
      if (lower.indexOf(INSIDE_BLOCKLIST[i]) !== -1) return INSIDE_BLOCKLIST[i];
    }
    return false;
  }
  function projectLabel(project) {
    return project && PROJECTS[project] ? PROJECTS[project].name : 'No project selected';
  }
  function applyProjectSuffix(text, project) {
    if (project === 'health' || project === 'inside') {
      return text + '\n\n---\n' + HEALTH_DISCLAIMER;
    }
    if (project === 'football') {
      return text + '\n\n---\n' + FOOTBALL_CHECKLIST;
    }
    return text;
  }
  function templateHeader(parsed) {
    var header = TEMPLATE_LABEL + '\n' +
      'This output was generated from templates and rules only. ' +
      'No AI engine is connected yet. Review and edit before publishing.';
    if (!parsed.project) {
      header += '\nNote: no project was detected from your command. ' +
        'Please pick a project (The Health Files / INSIDE YOU DAILY / ' +
        'Football World) before using this output.';
    }
    return header;
  }
  function aiHeader(parsed, partialFallback) {
    var header = AI_LABEL + '\n' +
      'This output was generated by real AI (Workers AI, Gemma) through ' +
      'the site\'s Cloudflare Worker. Review and edit before publishing.';
    if (partialFallback) {
      header += '\nNote: the AI failed on one or more steps, so those parts ' +
        'were generated from templates instead — they are labelled in the ' +
        'task log.';
    }
    if (!parsed.project) {
      header += '\nNote: no project was detected from your command. ' +
        'Please pick a project (The Health Files / INSIDE YOU DAILY / ' +
        'Football World) before using this output.';
    }
    return header;
  }

  /* ---- AI prompts for generative subtasks ---------------------------------
   * Each prompt asks for one concrete deliverable and forbids invented
   * statistics, citations and quotes. Prompts also tell the model NOT to
   * add a disclaimer/checklist — applyProjectSuffix() appends the project's
   * standard one, so the model adding its own would duplicate it.
   * Returns null for steps that must stay template-based (rule checks,
   * publishing waits, local reports, date tables). */
  function aiPromptFor(kind, parsed) {
    var topic = parsed.topic || 'this topic';
    var project = projectLabel(parsed.project);
    var count = parsed.count || 5;
    var noFooter = ' Do not add a disclaimer, sources list, or checklist at the end.';
    var honest = ' Do not invent statistics, view counts, citations, dates or quotes.';
    switch (kind) {
      case 'research_topics': return 'List ' + count + ' distinct YouTube video topic ideas about "' + topic + '" for ' + project + '. For each: a title and one sentence on why it is worth making.' + honest + noFooter;
      case 'seo_titles': return 'Write 5 YouTube title variants for a video about "' + topic + '" (' + project + '). Each title must be within 100 characters — give the character count after each one. Plain, specific wording; no clickbait.' + honest + noFooter;
      case 'seo_description': return 'Write a YouTube video description outline for a video about "' + topic + '" (' + project + '): a one-sentence hook, what the video covers, who it is for, and a call to action. Then suggest exactly 5 tags.' + honest + noFooter;
      case 'seo_chapters': return 'Write a chapters outline for a video about "' + topic + '" (' + project + '): 5 chapters with timestamps starting at 00:00, each at least 10 seconds apart, plus a one-line thumbnail brief (one clear subject, at most five words of on-image text).' + honest + noFooter;
      case 'facebook_captions': return 'Write 3 Facebook captions for a post about "' + topic + '" (' + project + '), warm plain-language tone, each under 3 lines.' + honest + noFooter;
      case 'facebook_hashtags': return 'Suggest 10 relevant hashtags for a Facebook post about "' + topic + '" (' + project + ').' + noFooter;
      case 'wp_headings': return 'Write a blog-post heading outline for an article about "' + topic + '" (' + project + '): 5 headings (H2s) that cover the subject in order.' + honest + noFooter;
      case 'wp_body': return 'Write the opening section (about 150 words) of a blog article about "' + topic + '" (' + project + '), in plain language.' + honest + noFooter;
      case 'wp_meta': return 'Write an SEO meta title (under 60 characters) and a meta description (under 160 characters) for an article about "' + topic + '" (' + project + ').' + noFooter;
      case 'calendar_plan': return 'Plan ' + count + ' video ideas about "' + topic + '" for ' + project + ' as a simple dated list across the next ' + count + ' days, one per day, each with a one-line angle.' + honest + noFooter;
      case 'script_hook': return 'Write a 15-second spoken hook for a video about "' + topic + '" (' + project + ') — the first lines a presenter would say to keep a viewer watching.' + honest + noFooter;
      case 'script_body': return 'Write a short presenter script outline (about 200 words) for a video about "' + topic + '" (' + project + '): hook, three main points in order, closing line.' + honest + noFooter;
      case 'thumbnail_concepts': return 'Suggest 3 thumbnail concepts for a video about "' + topic + '" (' + project + '): each with a one-line visual description and at most five words of on-image text.' + honest + noFooter;
      case 'general_plan': return 'Make a short practical plan for: "' + topic + '" (' + project + '). Steps in order, each one sentence.' + honest + noFooter;
      default: return null;
    }
  }

  /* ---- Generators (template + rule-based; qualitative only, no invented
   * volumes, scores, statistics, citations, dates or quotes) ------------- */
  var HEALTH_ANGLES = [
    { angle: 'The basics, explained simply', why: 'it answers a question people already ask, in plain language.' },
    { angle: 'Common questions people ask', why: 'it starts from what readers are already wondering about.' },
    { angle: 'Everyday habits that support it', why: 'it gives the reader something practical to take away.' },
    { angle: 'Myths and misunderstandings', why: 'clearing up a common misunderstanding is easy to share.' },
    { angle: 'When to speak to a professional', why: 'it is honest about limits, which builds trust.' },
    { angle: 'A simple routine to try this week', why: 'a small, doable next step keeps readers coming back.' },
  ];
  var INSIDE_ANGLES = [
    { angle: 'How it works inside the body', why: 'a clear "how it works" hook fits a short video well.' },
    { angle: 'A surprising fact, explained simply', why: 'surprise in the first seconds keeps viewers watching.' },
    { angle: 'An everyday example you can picture', why: 'a familiar example makes an unfamiliar fact stick.' },
    { angle: 'What most people get wrong', why: 'correcting a common mistake invites comments and shares.' },
    { angle: 'A quick fact to remember', why: 'one memorable takeaway suits the Shorts format.' },
    { angle: 'Your body doing its job, step by step', why: 'a step-by-step walkthrough is easy to follow on screen.' },
  ];
  var FOOTBALL_ANGLES = [
    { angle: 'The story behind it', why: 'fans come for the story, not just the result.' },
    { angle: 'Why fans still talk about it', why: 'a lasting talking point is a proven hook.' },
    { angle: 'The key moments, in order', why: 'a clear timeline is easy to follow in a documentary.' },
    { angle: 'What made it different', why: 'a clear "what was special here" angle gives the video a spine.' },
    { angle: 'What to check in the footage', why: 'it turns the video into something viewers watch closely.' },
    { angle: 'The people at the centre of it', why: 'a human focus carries a football story further than tactics alone.' },
  ];
  var GENERAL_ANGLES = [
    { angle: 'The basics, explained simply', why: 'it answers a question people already ask, in plain language.' },
    { angle: 'What most people get wrong', why: 'correcting a common mistake invites comments and shares.' },
    { angle: 'A practical next step', why: 'a small, doable next step keeps readers coming back.' },
    { angle: 'The story behind it', why: 'a story hook is easier to remember than a list of facts.' },
    { angle: 'Questions worth asking next', why: 'it leaves the audience with something to think about.' },
    { angle: 'A quick summary to remember', why: 'one memorable takeaway suits a short format.' },
  ];
  function anglesFor(project) {
    if (project === 'health') return HEALTH_ANGLES;
    if (project === 'inside') return INSIDE_ANGLES;
    if (project === 'football') return FOOTBALL_ANGLES;
    return GENERAL_ANGLES;
  }
  function genResearchTopics(parsed) {
    var angles = anglesFor(parsed.project);
    var lines = ['Topic ideas for "' + parsed.topic + '" (' + projectLabel(parsed.project) + ')', ''];
    for (var i = 0; i < parsed.count; i++) {
      var a = angles[i % angles.length];
      lines.push((i + 1) + '. ' + titleCase(parsed.topic) + ' — ' + a.angle, '   Why it may work: ' + a.why, '');
    }
    lines.push('Note: these are qualitative suggestions only. No view counts, search volumes or scores are shown, because none were measured — do not treat this list as performance data.');
    return lines.join('\n');
  }
  function tagsFromTopic(parsed) {
    var words = topicWords(parsed.topic);
    var fallbacks = {
      health: ['health', 'wellness', 'health-tips'],
      inside: ['human-body', 'body-facts', 'learn'],
      football: ['football', 'football-history', 'soccer']
    };
    var pool = words.concat(fallbacks[parsed.project] || ['creator', 'video']);
    var tags = [];
    pool.forEach(function (w) {
      var tag = String(w).toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (tag && tags.indexOf(tag) === -1) tags.push(tag);
    });
    while (tags.length < 5) tags.push('creator-utility-lab');
    return tags.slice(0, 5);
  }
  function genSeoTitles(parsed) {
    var t = titleCase(parsed.topic);
    var variants = [t + ': A Simple Guide', 'What to Know About ' + t, t + ' Explained in Plain Words', 'The Story of ' + t + ' — And Why It Matters', t + ': Questions, Answers and What Comes Next'];
    var lines = ['Title variants (each kept within the 100-character YouTube limit):', ''];
    variants.forEach(function (v, i) { var fixed = truncate100(v); lines.push((i + 1) + '. ' + fixed + ' (' + fixed.length + ' characters)'); });
    return lines.join('\n');
  }
  function genSeoDescription(parsed) {
    var tags = tagsFromTopic(parsed);
    return ['Description outline:',
      '1. Opening line: a one-sentence hook naming "' + parsed.topic + '".',
      '2. What this video covers: the main points, in the order they appear.',
      '3. Who it is for: who will find this useful, in plain words.',
      '4. Call to action: subscribe, and tell us in the comments what to cover next.', '',
      'Tags (5, derived from the topic words you gave): ' + tags.join(', '), '',
      'Note: write the description from the finished video, not from this outline — do not add facts, figures or claims that are not in the video.'].join('\n');
  }
  function genSeoChapters(parsed) {
    return ['Chapters outline (adjust the times to the finished edit):',
      '00:00 Introduction — what this video is about', '00:45 The main idea, in plain words', '02:00 The detail that matters most',
      '03:15 What to take away', '03:45 Closing and next video', '',
      'Thumbnail brief: one clear subject, large readable text of no more than five words, and a colour contrast that stays readable on a small phone screen. Thumbnail artwork itself is made only in the existing ChatGPT "Thumbnail Design" chat — never in a new chat.'].join('\n');
  }
  function genFacebookCaptions(parsed) {
    var tone = parsed.project === 'football' ? 'Storytelling tone: set the scene, then invite fans to remember it with you.'
      : parsed.project === 'inside' ? 'Curious, short-form tone: one surprising line, then the payoff.'
      : 'Warm, plain-language tone: useful first, friendly throughout.';
    var lines = ['Facebook captions for "' + parsed.topic + '" (' + projectLabel(parsed.project) + ')', 'Tone: ' + tone, ''];
    for (var i = 0; i < parsed.count; i++) {
      if (i % 2 === 0) {
        lines.push('Caption ' + (i + 1) + ' (question hook):', 'Have you ever wondered about ' + parsed.topic + '?',
          'Here is a simple look at it — what it is, why it matters, and what to take from it. Tell us in the comments: what would you like us to cover next?', '');
      } else {
        lines.push('Caption ' + (i + 1) + ' (straightforward):', 'Today we are looking at ' + parsed.topic + '.',
          'A clear, plain-language look at the subject — no jargon, no hype. Save this post for later, and share it with someone who would find it useful.', '');
      }
    }
    return lines.join('\n');
  }
  function genFacebookHashtags(parsed) {
    var words = topicWords(parsed.topic);
    var pageTag = parsed.project === 'health' ? 'TheHealthFiles' : parsed.project === 'inside' ? 'InsideYouDaily' : parsed.project === 'football' ? 'FootballWorld' : 'CreatorUtilityLab';
    var tags = words.slice(0, 4).map(function (w) { return '#' + w; });
    tags.push('#' + pageTag);
    return 'Hashtags: ' + tags.join(' ') + '\nTip: keep hashtags to a handful, and put them at the end of the caption.';
  }
  function genWpHeadings(parsed) {
    return ['Article headings outline for "' + parsed.topic + '":', '', 'H1: ' + titleCase(parsed.topic),
      'H2: What it is', 'H2: Why it matters', 'H2: What to know, in plain words', 'H2: Common questions', 'H2: What to do next', 'H2: Key takeaways'].join('\n');
  }
  function genWpBody(parsed) {
    return ['DRAFT ONLY — NOT PUBLISHED. This is a draft outline, not a published article.', '',
      'Introduction:', 'A short introduction to ' + parsed.topic + ', written for a general reader: what the subject is, and why it is worth a few minutes of their time. Keep it to two or three sentences.', '',
      'Sections (write each from a source you trust — do not invent citations or statistics):',
      '- What it is: the subject, explained simply.', '- Why it matters: the practical reason a reader should care.',
      '- What to know, in plain words: the main points, one at a time.', '- Common questions: the questions readers actually ask, answered briefly.',
      '- What to do next: one clear, doable next step for the reader.', '',
      'Key takeaways:', '- A one-line summary of the subject.', '- A one-line summary of why it matters.', '- The single next step for the reader.'].join('\n');
  }
  function genWpMeta(parsed) {
    var meta = truncate100('A plain-language look at ' + parsed.topic + ' — what it is, why it matters, and what to take from it.');
    if (meta.length > 160) meta = meta.slice(0, 157) + '...';
    return 'Meta description (' + meta.length + ' characters):\n' + meta + '\n\nCategories: use only categories from your existing WordPress list — none are invented here.';
  }
  function genCalendarPlan(parsed) {
    return 'Calendar plan: ' + parsed.count + ' days for "' + parsed.topic + '" (' + projectLabel(parsed.project) + '), starting ' + formatDate(parsed.startDate || todayISO()) + '.\nCadence follows the project\'s usual rhythm; each day pairs a format with one angle from the topic list.';
  }
  function genCalendarTable(parsed) {
    var project = PROJECTS[parsed.project] || PROJECTS.health;
    var angles = anglesFor(parsed.project);
    var start = parsed.startDate || todayISO();
    var lines = ['7-day content calendar — ' + projectLabel(parsed.project), '', 'Date | Day | Format | Focus'];
    for (var i = 0; i < parsed.count; i++) {
      var date = addDays(start, i);
      var d = new Date(date + 'T12:00:00');
      lines.push(date + ' | ' + DAYS[d.getDay()] + ' | ' + project.cadence[i % project.cadence.length] + ' | ' + titleCase(parsed.topic) + ' — ' + angles[i % angles.length].angle);
    }
    return lines.join('\n');
  }
  function genScriptHook(parsed) {
    return ['Script plan for "' + parsed.topic + '" (' + projectLabel(parsed.project) + ')', '',
      'Format: short-form video, about 60 seconds.',
      'Hook (first 3 seconds): say the most interesting thing about ' + parsed.topic + ' first — a question the viewer already has.',
      'Beats: 1) Hook, 2) The simple explanation, 3) The detail that surprises, 4) What it means in everyday terms, 5) Closing line.',
      'CTA: ask viewers to follow for the next one, and to comment with what they want explained next.'].join('\n');
  }
  function genScriptBody(parsed) {
    var angles = anglesFor(parsed.project);
    return ['Script outline:', '',
      '[0:00–0:03] HOOK: "' + titleCase(parsed.topic) + '" — open with the question your viewer is already asking.',
      '[0:03–0:20] BEAT 1 — The simple explanation: what it is, in plain words.',
      '[0:20–0:40] BEAT 2 — The interesting part: ' + angles[0].angle.toLowerCase() + '.',
      '[0:40–0:52] BEAT 3 — What it means: one everyday takeaway.',
      '[0:52–1:00] CTA: follow for the next one; comment with the next topic you want explained.', '',
      'Notes: keep sentences short, one idea per shot, and write the final wording from sources you trust. Nothing in this outline is a verified fact — it is a structure for your own script.'].join('\n');
  }
  function genThumbnailConcepts(parsed) {
    var t = titleCase(parsed.topic);
    var concepts = [
      { text: t, layout: 'One large subject on the right, short text on the left.', colour: 'Bold contrasting background, dark text band behind the words.' },
      { text: 'What Is ' + t + '?', layout: 'Centred subject, text across the top.', colour: 'Bright background with one strong accent colour.' },
      { text: t + ' Explained', layout: 'Subject left, two-line text right, face or object in focus.', colour: 'High-contrast colours that stay readable at phone size.' }];
    var lines = ['Thumbnail concepts for "' + parsed.topic + '" (' + projectLabel(parsed.project) + '):', ''];
    for (var i = 0; i < parsed.count; i++) {
      var c = concepts[i % concepts.length];
      lines.push('Concept ' + (i + 1) + ':', '  Text (keep to 2–5 words): ' + c.text, '  Layout: ' + c.layout, '  Colour: ' + c.colour, '');
    }
    lines.push('Artwork is made only in the existing ChatGPT "Thumbnail Design" chat — never in a new chat. If that limit is reached, publish with the platform\'s automatic thumbnail and add the custom one later.');
    return lines.join('\n');
  }
  function genCheckReport() {
    var tasks = getTasks();
    var byStatus = {};
    STATUSES.forEach(function (s) { byStatus[s] = 0; });
    tasks.forEach(function (t) { byStatus[t.status] = (byStatus[t.status] || 0) + 1; });
    var lines = ['Task status report (built from your recorded tasks only — no invented metrics):', '', 'Total tasks: ' + tasks.length];
    STATUSES.forEach(function (s) { lines.push('- ' + s + ': ' + byStatus[s]); });
    lines.push('');
    var failed = tasks.filter(function (t) { return t.status === 'failed'; });
    lines.push('Failed tasks (' + failed.length + '):');
    if (!failed.length) lines.push('- None.');
    failed.forEach(function (t) { lines.push('- "' + t.title + '" — ' + (t.error || 'no error recorded')); });
    lines.push('');
    var waiting = tasks.filter(function (t) { return t.status === 'waiting_for_integration'; });
    lines.push('Waiting for integration (' + waiting.length + '):');
    if (!waiting.length) lines.push('- None.');
    waiting.forEach(function (t) {
      var reasons = [];
      (t.subtasks || []).forEach(function (st) { if (st.status === 'waiting_for_integration' && st.result) reasons.push(st.result); });
      lines.push('- "' + t.title + '" — ' + (reasons.join(' ') || 'integration needed'));
    });
    lines.push('');
    var usage = getUsage();
    lines.push('Daily usage: ' + usage.count + ' of ' + usage.limit + ' executions used (' + usage.date + ').');
    return lines.join('\n');
  }
  function genGeneralPlan(parsed) {
    var lines = ['Plan for your command:', '', 'Command: "' + parsed.raw + '"', 'Detected intent: ' + parsed.intent,
      'Detected project: ' + projectLabel(parsed.project), 'Topic: ' + (parsed.topic || '(none given)')];
    if (!parsed.project) lines.push('', 'Next step: pick a project first (The Health Files / INSIDE YOU DAILY / Football World), then re-run the command — each project has its own rules, and the engine does not guess.');
    lines.push('', 'Suggested next step: run one of the specific commands — for example "research 5 topics about ' + (parsed.topic || 'your subject') + '", "write an SEO package for ' + (parsed.topic || 'your subject') + '", or "write 2 Facebook posts about ' + (parsed.topic || 'your subject') + '".');
    return lines.join('\n');
  }
  function genSafetyCheck(parsed) {
    if (parsed.project === 'health' || parsed.project === 'inside') {
      return 'Safety check: no citations or statistics were added to this output. Nothing here claims a study, a percentage or a medical fact — write the final wording from a source you trust.' + (parsed.project === 'inside' ? ' No diagnosis or treatment claim is made.' : '');
    }
    if (parsed.project === 'football') return 'Accuracy check: no scores, dates or quotes were invented. Only the topic text you gave was used — check every fact against a reliable source before publishing.';
    return 'Safety check: no project was selected, so no project-specific rules were applied. Pick a project before using this output.';
  }
  /* ---- Tasks ------------------------------------------------------------- */
  function getTasks() {
    var tasks = storeGet(KEYS.tasks, []);
    return Array.isArray(tasks) ? clone(tasks) : [];
  }
  function saveTasks(tasks) { storeSet(KEYS.tasks, tasks); }
  function getTask(id) {
    var found = null;
    getTasks().forEach(function (t) { if (t.id === id) found = t; });
    return found ? clone(found) : null;
  }
  function updateTask(task, force) {
    var tasks = getTasks();
    var done = false;
    for (var i = 0; i < tasks.length; i++) {
      if (tasks[i].id === task.id) {
        /* A task STOP already failed must never be resurrected: stopAll()
         * saved status 'failed' / error 'Stopped by user', but runTask()
         * still holds an in-memory copy saying 'running' and would write
         * it back over the stopped record at the next subtask boundary.
         * Skip every write to a stopped record unless the caller forces
         * it (retryTask, after Resume — the only path allowed to revive
         * a stopped task). */
        if (!force && tasks[i].status === 'failed' &&
          tasks[i].error === 'Stopped by user' &&
          !(task.status === 'failed' && task.error === 'Stopped by user')) {
          notify(tasks[i]);
          return clone(tasks[i]);
        }
        tasks[i] = clone(task); done = true; break;
      }
    }
    if (!done) tasks.push(clone(task));
    saveTasks(tasks);
    notify(task);
    return clone(task);
  }
  function setTaskStatus(task, status, note) {
    task.status = status;
    task.updatedAt = nowISO();
    task.history.push({ t: nowISO(), status: status, note: note || '' });
  }
  function intentLabel(intent) {
    var labels = {
      research_topics: 'Research topics', seo_package: 'SEO package',
      facebook_posts: 'Facebook posts', wordpress_article: 'WordPress article',
      content_calendar: 'Content calendar', check_tasks: 'Check tasks',
      script: 'Script', thumbnail_brief: 'Thumbnail brief', general: 'General task'
    };
    return labels[intent] || 'Task';
  }
  function createTask(command, opts) {
    var options = opts || {};
    var parsed = parseCommand(command);
    if (options.project && PROJECTS[options.project]) parsed.project = options.project;
    if (options.intent && INTENTS.indexOf(options.intent) !== -1) parsed.intent = options.intent;
    if (options.topic) parsed.topic = String(options.topic);
    if (options.count) parsed.count = Number(options.count) || parsed.count;
    if (options.startDate && isValidDate(options.startDate)) parsed.startDate = options.startDate;
    /* Duplicate prevention: same normalised command + project within 24h
     * returns the existing task flagged duplicate:true and does not re-run. */
    var normalised = normaliseCommand(command);
    var now = Date.now();
    var existing = null;
    getTasks().forEach(function (t) {
      if (existing) return;
      if (normaliseCommand(t.command) !== normalised) return;
      if ((t.project || null) !== (parsed.project || null)) return;
      var created = new Date(t.createdAt).getTime();
      if (!isNaN(created) && now - created < 24 * 60 * 60 * 1000) existing = t;
    });
    if (existing) {
      var dup = clone(existing);
      dup.duplicate = true;
      return dup;
    }
    var title = intentLabel(parsed.intent) + ': ' +
      (parsed.topic ? titleCase(parsed.topic) : cleanSpaces(command));
    if (title.length > 120) title = title.slice(0, 117) + '...';
    var task = {
      id: newId('task'),
      title: title,
      command: String(command || ''),
      project: parsed.project,
      intent: parsed.intent,
      topic: parsed.topic,
      count: parsed.count,
      /* Creator context, only when the caller explicitly included it
       * (hub checkbox). Stored on the task so the run is auditable;
       * never read from another project's context. */
      contextText: options.contextText ? String(options.contextText) : '',
      contextFields: Array.isArray(options.contextFields) ? options.contextFields.slice() : [],
      status: 'pending',
      createdAt: nowISO(),
      updatedAt: nowISO(),
      history: [{ t: nowISO(), status: 'pending', note: 'Task created.' }],
      subtasks: subtasksFor(parsed).map(function (s) { return { id: newId('sub'), title: s.title, kind: s.kind, status: 'pending', result: '', error: '' }; }),
      result: { type: parsed.intent, text: '', format: 'text' },
      error: '',
      retries: 0,
      runCount: 0
    };
    var tasks = getTasks();
    tasks.push(clone(task));
    saveTasks(tasks);
    addLog('task_created', task.title);
    notify(task);
    return clone(task);
  }
  function subtasksFor(parsed) {
    var T = function (title, kind) { return { title: title, kind: kind }; };
    switch (parsed.intent) {
      case 'research_topics': return [T('Plan the research', 'research_plan'), T('Generate topic ideas', 'research_topics'), T('Safety and accuracy check', 'safety_check')];
      case 'seo_package': return [T('Draft title variants', 'seo_titles'), T('Build description outline and tags', 'seo_description'), T('Outline chapters and thumbnail brief', 'seo_chapters')];
      case 'facebook_posts': return [T('Draft captions', 'facebook_captions'), T('Add hashtags', 'facebook_hashtags'), T('Publish to Facebook', 'publish_facebook')];
      case 'wordpress_article': return [T('Plan headings', 'wp_headings'), T('Draft article', 'wp_body'), T('Write meta description', 'wp_meta'), T('Publish to WordPress', 'publish_wordpress')];
      case 'content_calendar': return [T('Plan the calendar', 'calendar_plan'), T('Build the day-by-day table', 'calendar_table')];
      case 'script': return [T('Plan hook and beats', 'script_hook'), T('Draft the script outline', 'script_body'), T('Safety and accuracy check', 'safety_check')];
      case 'thumbnail_brief': return [T('Draft thumbnail concepts', 'thumbnail_concepts')];
      case 'check_tasks': return [T('Gather recorded tasks', 'check_gather'), T('Build the status report', 'check_report')];
      default: return [T('Plan next steps', 'general_plan')];
    }
  }

  /* ---- Subtask execution -------------------------------------------------- */
  function publishWaiting(task, parsed, channel) {
    var settings = getSettings();
    var publishingOn = parsed.project && settings.publishing && settings.publishing[parsed.project];
    var off = publishingOn ? '' : ' and publishing permission is OFF for this project';
    var reason, setup;
    if (channel === 'facebook') {
      var page = parsed.project && PROJECTS[parsed.project] && PROJECTS[parsed.project].facebookPage ? PROJECTS[parsed.project].facebookPage + ' Page' : 'the project\'s Facebook Page';
      reason = 'Facebook publishing needs a connected Facebook account and publishing permission for the ' + page + '. Facebook is currently not_configured' + off + '.';
      setup = 'Owner setup: connect Facebook in Connected Accounts (Meta developer app, pages_manage_posts permission), then enable publishing for this project in Settings. Until then this stays a draft.';
    } else {
      reason = 'WordPress publishing needs a connected WordPress site and publishing permission. WordPress is currently not_configured' + off + '.';
      setup = 'Owner setup: connect WordPress in Connected Accounts (Application Password or OAuth for thehealthfilesofficial.wordpress.com), then enable publishing for this project in Settings. Until then this stays a draft — not published.';
    }
    return { waiting: true, reason: reason, setup: setup };
  }
  /* Generative subtasks use real AI when it is configured, and fall back
   * to the template generator (honestly logged) when the AI call fails.
   * Template-only steps (rule checks, publishing waits, local reports,
   * date tables) never call the AI. executeSubtask may return a Promise:
   * runTask already awaits it inside its 30s per-subtask timeout. */
  function executeSubtask(task, parsed, subtask) {
    var prompt = aiPromptFor(subtask.kind, parsed);
    if (prompt && parsed.contextText) {
      /* Context reaches the AI prompt ONLY when the user ticked it for
       * this task's own project; template output never gets it, and the
       * included fields are listed on screen before sending. */
      prompt += '\n\nCreator context for this project only (included because the user ticked "include creator context"):\n' + parsed.contextText;
    }
    if (prompt) {
      var cfg = effectiveAiConfig();
      if (cfg.endpoint && cfg.model) {
        task.aiAttempted = true;
        return aiCall(prompt).then(function (text) {
          task.aiUsed = true;
          return text;
        }, function (err) {
          task.aiFallback = true;
          addLog('ai_fallback', subtask.title + ' — AI failed (' +
            (err && err.message ? err.message : String(err)) +
            '); used the template instead.');
          return templateSubtask(task, parsed, subtask);
        });
      }
    }
    return templateSubtask(task, parsed, subtask);
  }
  function templateSubtask(task, parsed, subtask) {
    switch (subtask.kind) {
      case 'research_plan': return 'Plan: research ' + parsed.count + ' topic ideas about "' + parsed.topic + '" for ' + projectLabel(parsed.project) + '. Angles come from the project\'s own templates; no live trend data is used, because no trend source is connected.';
      case 'research_topics': return genResearchTopics(parsed);
      case 'safety_check': return genSafetyCheck(parsed);
      case 'seo_titles': return genSeoTitles(parsed);
      case 'seo_description': return genSeoDescription(parsed);
      case 'seo_chapters': return genSeoChapters(parsed);
      case 'facebook_captions': return genFacebookCaptions(parsed);
      case 'facebook_hashtags': return genFacebookHashtags(parsed);
      case 'publish_facebook': return publishWaiting(task, parsed, 'facebook');
      case 'wp_headings': return genWpHeadings(parsed);
      case 'wp_body': return genWpBody(parsed);
      case 'wp_meta': return genWpMeta(parsed);
      case 'publish_wordpress': return publishWaiting(task, parsed, 'wordpress');
      case 'calendar_plan': return genCalendarPlan(parsed);
      case 'calendar_table': return genCalendarTable(parsed);
      case 'script_hook': return genScriptHook(parsed);
      case 'script_body': return genScriptBody(parsed);
      case 'thumbnail_concepts': return genThumbnailConcepts(parsed);
      case 'check_gather': return 'Gathered ' + getTasks().length + ' recorded task(s) from local storage.';
      case 'check_report': return genCheckReport();
      case 'general_plan': return genGeneralPlan(parsed);
      default: return 'No generator for this step.';
    }
  }
  /* Genuine 30s per-subtask timeout: the executor races a setTimeout, so a
   * subtask that never settles fails with a real timeout error. onTimeout,
   * when given, runs first — runTask passes abortAiCall so a timed-out AI
   * subtask also cancels its in-flight Worker fetch. */
  function withTimeout(promise, ms, label, onTimeout) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          if (typeof onTimeout === 'function') {
            try { onTimeout(); } catch (e) { /* abort is best-effort */ }
          }
          reject(new Error('Timed out after ' + (ms / 1000) +
            's: ' + label));
        }
      }, ms);
      promise.then(function (value) {
        if (!settled) { settled = true; clearTimeout(timer); resolve(value); }
      }, function (err) {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
      });
    });
  }
  function failTask(task, message) {
    task.error = message;
    setTaskStatus(task, 'failed', message);
    addLog('task_failed', task.title + ' — ' + message);
    updateTask(task);
    return clone(task);
  }

  function runTask(id) {
    var stored = getTask(id);
    if (!stored) return Promise.reject(new Error('Task not found: ' + id));
    /* A STOP is sticky until Resume: an explicit run must NOT silently
     * clear it. (The old code did storeSet(KEYS.stopped, false) here, so
     * a stopped task restarted behind the user's back.) Refuse to run and
     * return the stored task unchanged — the caller tells the user to
     * press Resume first. Starting a new task after Resume works
     * normally: Resume clears the flag, so no stale stop is inherited. */
    if (isStopped()) {
      addLog('run_refused_stopped', stored.title +
        ' — not run: the agent is stopped. Press Resume first.');
      return Promise.resolve(clone(stored));
    }
    var task = stored;
    resetDailyUsageIfNeeded();
    var usage = getUsage();
    if (usage.count >= usage.limit) {
      return Promise.resolve(failTask(task, 'Daily execution limit reached'));
    }
    incrementUsage();
    task.runCount = (task.runCount || 0) + 1;
    task.error = '';
    runningTaskId = task.id;
    setTaskStatus(task, 'planning', 'Task started.');
    updateTask(task);
    var parsed = parseCommand(task.command);
    parsed.project = task.project;
    if (task.topic) parsed.topic = task.topic;
    if (task.count) parsed.count = task.count;
    parsed.contextText = task.contextText || '';
    parsed.contextFields = task.contextFields || [];
    /* Blocked INSIDE YOU DAILY topic: fail with a clear error, no output. */
    var blocked = isBlockedTopic(parsed.project, parsed.topic);
    if (blocked) {
      runningTaskId = null;
      return Promise.resolve(failTask(task,
        'Blocked topic: "' + blocked + '" is on the INSIDE YOU DAILY ' +
        'blocklist (sexual-health topics are not covered). No output was ' +
        'generated. Pick a different topic.'));
    }
    setTaskStatus(task, 'running', 'Running subtasks.');
    updateTask(task);
    var chain = Promise.resolve();
    var sections = [];
    var waitingNotes = [];
    task.subtasks.forEach(function (subtask) {
      chain = chain.then(function () {
        /* STOP halts the queue and fails the running task. */
        var current = getTask(task.id);
        if (!current || current.status === 'failed') {
          throw new Error('Stopped by user');
        }
        if (isStopped()) throw new Error('Stopped by user');
        subtask.status = 'running';
        subtask.result = '';
        subtask.error = '';
        updateTask(task);
        var work;
        try {
          work = Promise.resolve().then(function () {
            return executeSubtask(task, parsed, subtask);
          });
        } catch (err) {
          work = Promise.reject(err);
        }
        return withTimeout(work, SUBTASK_TIMEOUT_MS, subtask.title, abortAiCall)
          .then(function (out) {
            if (out && typeof out === 'object' && out.waiting) {
              subtask.status = 'waiting_for_integration';
              subtask.result = out.reason + ' ' + out.setup;
              waitingNotes.push(subtask.title + ': ' + out.reason + ' ' + out.setup);
              sections.push('Waiting for integration — ' + subtask.title +
                ':\n' + out.reason + '\n' + out.setup);
            } else {
              subtask.status = 'completed';
              subtask.result = String(out || '');
              sections.push(subtask.result);
            }
            updateTask(task);
          })
          .catch(function (err) {
            subtask.status = 'failed';
            subtask.error = err && err.message ? err.message : String(err);
            updateTask(task);
            throw err;
          });
      });
    });
    return chain.then(function () {
      runningTaskId = null;
      /* A STOP that landed after the last subtask finished must still win:
       * never complete this task (and never save output for it) when
       * stopAll() already failed it. The updateTask() guard below is the
       * second line of defence; this check stops the completion itself. */
      var stoppedNow = getTask(task.id);
      if (stoppedNow && stoppedNow.status === 'failed' &&
        stoppedNow.error === 'Stopped by user') {
        return clone(stoppedNow);
      }
      if (isStopped()) {
        return failTask(task, 'Stopped by user');
      }
      /* Honest header: AI when any step used it (noting partial fallback),
       * template only when nothing did. */
      var header;
      if (task.aiUsed && task.aiFallback) header = aiHeader(parsed, true);
      else if (task.aiUsed) header = aiHeader(parsed, false);
      else if (task.aiAttempted) header = templateHeader(parsed) +
        '\nNote: the AI was configured but the call failed, so this output ' +
        'was generated from templates instead. Check the task log for the error.';
      else header = templateHeader(parsed);
      var text = header + '\n\n' + sections.join('\n\n');
      text = applyProjectSuffix(text, parsed.project);
      task.result = { type: parsed.intent, text: text, format: 'text' };
      if (waitingNotes.length) {
        setTaskStatus(task, 'waiting_for_integration',
          'Draft ready; publishing/integration step is waiting: ' +
          waitingNotes.join(' '));
        addLog('task_waiting', task.title + ' — waiting for integration');
      } else {
        setTaskStatus(task, 'completed', 'Task completed.');
        addLog('task_completed', task.title);
      }
      saveOutput(task.id, task.result);
      updateTask(task);
      return clone(task);
    }).catch(function (err) {
      runningTaskId = null;
      var message = err && err.message ? err.message : String(err);
      /* A STOP that already failed the task must not be overwritten. */
      var current = getTask(task.id);
      if (current && current.status === 'failed' &&
        current.error === 'Stopped by user') {
        return clone(current);
      }
      return failTask(task, message);
    });
  }

  function runQueue() {
    if (queueRunning) return Promise.resolve();
    queueRunning = true;
    var pending = getTasks().filter(function (t) {
      return t.status === 'pending' || t.status === 'retry_scheduled';
    }).sort(function (a, b) {
      return new Date(a.createdAt) - new Date(b.createdAt);
    });
    var chain = Promise.resolve();
    pending.forEach(function (t) {
      chain = chain.then(function () {
        if (isStopped()) return;
        return runTask(t.id).catch(function () { /* next task still runs */ });
      });
    });
    return chain.then(function () {
      queueRunning = false;
    }).catch(function () {
      queueRunning = false;
    });
  }

  function stopAll() {
    storeSet(KEYS.stopped, true);
    /* Cancel the in-flight Worker fetch as well: without this the AI call
     * keeps running after STOP and its .then resurrects the task. */
    abortAiCall();
    addLog('stopped', 'Queue stopped by user.');
    var tasks = getTasks();
    var changed = false;
    tasks.forEach(function (t) {
      if (t.status === 'running' || t.status === 'planning' ||
        t.id === runningTaskId) {
        t.error = 'Stopped by user';
        setTaskStatus(t, 'failed', 'Stopped by user');
        (t.subtasks || []).forEach(function (st) {
          if (st.status === 'running') {
            st.status = 'failed';
            st.error = 'Stopped by user';
          }
        });
        changed = true;
        notify(t);
      }
    });
    if (changed) saveTasks(tasks);
    runningTaskId = null;
    return true;
  }

  /* Resume after a STOP: clears the sticky stop flag only. Stopped tasks
   * stay failed — Resume never restarts them; pending tasks run again
   * from runQueue(), and a stopped task can be retried explicitly (which
   * needs Resume first). A stopped task therefore never restarts on its
   * own, including after a page refresh. */
  function resume() {
    storeSet(KEYS.stopped, false);
    addLog('resumed', 'Agent resumed by user.');
    return true;
  }

  function retryTask(id) {
    var task = getTask(id);
    if (!task) return Promise.reject(new Error('Task not found: ' + id));
    if (isStopped()) {
      return Promise.reject(new Error('Agent is stopped — press Resume first.'));
    }
    if ((task.retries || 0) >= MAX_RETRIES) {
      return Promise.reject(new Error('Maximum retries reached (2)'));
    }
    task.retries = (task.retries || 0) + 1;
    task.error = '';
    task.subtasks.forEach(function (st) {
      if (st.status === 'failed') {
        st.status = 'pending';
        st.error = '';
        st.result = '';
      }
    });
    setTaskStatus(task, 'retry_scheduled',
      'Retry ' + task.retries + ' of ' + MAX_RETRIES + ' scheduled.');
    /* Forced write: a stopped task's stored record is frozen by the
     * updateTask() guard, and a retry after Resume is the one path
     * allowed to revive it. */
    updateTask(task, true);
    addLog('task_retry', task.title + ' — retry ' + task.retries);
    return runTask(task.id);
  }

  function deleteTask(id) {
    var tasks = getTasks();
    var kept = tasks.filter(function (t) { return t.id !== id; });
    if (kept.length === tasks.length) return false;
    saveTasks(kept);
    var outputs = getOutputs().filter(function (o) { return o.taskId !== id; });
    storeSet(KEYS.outputs, outputs);
    addLog('task_deleted', id);
    return true;
  }
  function clearHistory() {
    saveTasks([]);
    storeSet(KEYS.outputs, []);
    storeSet(KEYS.logs, []);
    addLog('history_cleared', 'Task history cleared.');
  }

  /* ---- Outputs & export --------------------------------------------------- */
  function saveOutput(taskId, output) {
    var record;
    if (typeof output === 'string') {
      record = { type: 'general', text: output, format: 'text' };
    } else {
      record = {
        type: output.type || 'general',
        text: output.text || '',
        format: output.format || 'text'
      };
    }
    record.id = newId('out');
    record.taskId = taskId;
    record.createdAt = nowISO();
    var outputs = getOutputs();
    outputs.push(record);
    storeSet(KEYS.outputs, outputs);
    return clone(record);
  }
  function exportTask(id, format) {
    var task = getTask(id);
    if (!task) throw new Error('Task not found: ' + id);
    var fmt = format || 'txt';
    if (fmt === 'json') {
      return JSON.stringify(task, null, 2);
    }
    if (fmt === 'md') {
      return ['# ' + task.title, '', '- Command: ' + task.command, '- Project: ' + projectLabel(task.project), '- Intent: ' + task.intent, '- Status: ' + task.status, '- Created: ' + task.createdAt, '- Error: ' + (task.error || 'none'), '', '## Output', '', (task.result && task.result.text) || '(no output yet)'].join('\n');
    }
    /* txt */
    var out = task.title + '\n' +
      'Command: ' + task.command + '\n' +
      'Project: ' + projectLabel(task.project) + '\n' +
      'Intent: ' + task.intent + '\n' +
      'Status: ' + task.status + '\n' +
      'Created: ' + task.createdAt + '\n' +
      (task.error ? 'Error: ' + task.error + '\n' : '') + '\n' +
      ((task.result && task.result.text) || '(no output yet)');
    return out;
  }

  /* ---- init --------------------------------------------------------------- */
  function init() {
    if (initialised) return true;
    initialised = true;
    /* Ensure every storage key exists so other pages can rely on them. */
    if (storeGet(KEYS.tasks, null) === null) storeSet(KEYS.tasks, []);
    if (storeGet(KEYS.memory, null) === null) getMemory();
    if (storeGet(KEYS.settings, null) === null) storeSet(KEYS.settings, defaultSettings());
    if (storeGet(KEYS.schedules, null) === null) storeSet(KEYS.schedules, []);
    if (storeGet(KEYS.logs, null) === null) storeSet(KEYS.logs, []);
    if (storeGet(KEYS.connections, null) === null) {
      storeSet(KEYS.connections, defaultConnections());
    }
    if (storeGet(KEYS.outputs, null) === null) storeSet(KEYS.outputs, []);
    if (storeGet(KEYS.templates, null) === null) getTemplates();
    if (storeGet(KEYS.context, null) === null) storeSet(KEYS.context, {});
    resetDailyUsageIfNeeded();
    syncAiStatus();
    return true;
  }

  /* ---- Public API ---------------------------------------------------------- */
  global.CULAgent = {
    VERSION: VERSION,
    PROJECTS: PROJECTS,
    PROJECT_IDS: PROJECT_IDS,
    STATUSES: STATUSES,
    INTENTS: INTENTS,
    MAX_RETRIES: MAX_RETRIES,
    SUBTASK_TIMEOUT_MS: SUBTASK_TIMEOUT_MS,
    TEMPLATE_LABEL: TEMPLATE_LABEL,
    init: init,
    parseCommand: parseCommand,
    createTask: createTask,
    runTask: runTask,
    runQueue: runQueue,
    stopAll: stopAll,
    resume: resume,
    retryTask: retryTask,
    getTasks: getTasks,
    getTask: getTask,
    deleteTask: deleteTask,
    clearHistory: clearHistory,
    saveOutput: saveOutput,
    exportTask: exportTask,
    onChange: onChange,
    getUsage: getUsage,
    resetDailyUsageIfNeeded: resetDailyUsageIfNeeded,
    getSettings: getSettings,
    saveSettings: saveSettings,
    getLogs: getLogs,
    getOutputs: getOutputs,
    getMemory: getMemory,
    memoryEntryText: memoryEntryText,
    memoryEntryKind: memoryEntryKind,
    rememberOutput: rememberOutput,
    removeMemoryEntry: removeMemoryEntry,
    getTemplates: getTemplates,
    saveTemplate: saveTemplate,
    deleteTemplate: deleteTemplate,
    duplicateTemplate: duplicateTemplate,
    resetTemplates: resetTemplates,
    fillTemplate: fillTemplate,
    templateSlots: templateSlots,
    getContext: getContext,
    getAllContexts: getAllContexts,
    saveContext: saveContext,
    contextText: contextText,
    contextIncludedFields: contextIncludedFields,
    getSchedules: getSchedules,
    getConnections: getConnections,
    setConnection: setConnection,
    isStopped: isStopped,
    ai: ai,
    connections: getConnections()
  };
  /* Keep the exposed connections object in sync with stored state. */
  global.CULAgent.connections = getConnections();
  init();
})(typeof window !== 'undefined' ? window : globalThis);
