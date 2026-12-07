/* ============================================================================
 * Creator Utility Lab — cul-keywords.js
 * Keyword Intelligence & Research Lab engine.
 * Plain JavaScript, no dependencies, no network calls (no fetch / XHR /
 * WebSocket — the site CSP sets connect-src 'none' and there is no Worker).
 * Exposes window.CULKeywords. Works in a browser and in jsdom, with
 * localStorage and without it (in-memory fallback).
 *
 * HONESTY RULES (never break these):
 * - No fake search volumes, no invented difficulty, no mock results.
 * - search_volume is null unless imported from a real source (Keyword
 *   Planner export, Trends export, Studio export, Search Console export).
 *   Otherwise it is null and volume_source is 'Not available'.
 * - Every generated suggestion is labelled "Generated variation — not
 *   verified search demand". Template output is never presented as
 *   verified demand, a live trend, or a measured score.
 * - Opportunity scores are a transparent weighted mean of AVAILABLE
 *   imported / stated factors only. Fewer than 3 available factors means
 *   {status: 'Insufficient Data', score: null} — never a number.
 * - Google Trends interest is relative search interest 0-100, never
 *   absolute volume. Outlier ratios describe the past; they do not
 *   predict future views.
 *
 * STORAGE KEYS (all cul_kw_ prefixed, localStorage, in-memory fallback):
 *   cul_kw_projects, cul_kw_history, cul_kw_settings, cul_kw_collections.
 * Collections (cul_kw_collections) store keyword strings + provenance refs
 * {keyword, sourceRunId, source, addedAt, note} — never full 12-col rows.
 * Full rows stay in cul_kw_history / cul_kw_current_rows and are
 * re-resolved by keyword string when a collection is exported.
 * Every keyword row carries source + last_updated. last_updated is set by
 * the caller (opts.last_updated) or stamped with today's date when the
 * caller does not supply one. Scoring is pure/deterministic: no Date.now
 * inside scoreKeyword.
 *
 * REUSES (never reimplemented here when CULStore is present):
 *   CULStore.parseCSV, CULStore.toCSV, CULStore.csvEscape,
 *   CULStore.median, CULStore.mean, CULStore.newId, CULStore.wordCount.
 *   Fallbacks for all of them are included so the engine also runs
 *   standalone (e.g. in the node test harness without cul-store.js).
 * Project rules follow cul-agent.js: per-project settings are never
 * cross-applied; INSIDE YOU DAILY blocklist topics are refused, never
 * generated; health outputs carry the medical disclaimer; football
 * outputs carry the "verify facts before publishing" checklist.
 * ========================================================================== */
(function (global) {
  'use strict';

  var VERSION = 1;

  var KEYS = {
    projects: 'cul_kw_projects',
    history: 'cul_kw_history',
    settings: 'cul_kw_settings',
    collections: 'cul_kw_collections',
    currentRows: 'cul_kw_current_rows'
  };

  var GENERATED_NOTE = 'Generated variation — not verified search demand';
  var TEMPLATE_LABEL = 'Generated variation — not verified search demand. ' +
    'These are template variations of your seed keyword, not measured ' +
    'search demand. No search volume, difficulty or ranking prediction ' +
    'is shown, because none was measured.';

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

  var CANNIBALISATION_WARNING = 'Cannibalisation risk: Do not target ' +
    'identical intent with two videos/pages.';

  /* INSIDE YOU DAILY blocklist (sexual-health terms). A seed / keyword
   * matching any entry is refused with a refusal object — never generated.
   * Matching is word-boundary based, so "sex" does not match inside
   * another word. Multi-word phrase "pregnancy sex" is checked first. */
  var BLOCKLIST = ['pregnancy sex', 'sex', 'sexual', 'erectile', 'libido',
    'porn', 'orgasm', 'penis', 'vagina', 'masturbation', 'std', 'sti',
    'contraception'];

  var REAL_VOLUME_SOURCES = ['keyword planner', 'google trends',
    'trends export', 'studio export', 'youtube studio', 'search console'];

  var PLATFORMS = ['youtube', 'shorts', 'google'];
  var TYPES = ['broad', 'exact', 'long-tail', 'question', 'problem',
    'comparison', 'how-to', 'related'];
  var INTENTS = ['informational', 'commercial', 'navigational',
    'transactional', 'educational'];
  var SOURCES = ['Generated', 'Imported', 'Pasted', 'API'];
  var COMPETITIONS = ['Low', 'Medium', 'High'];

  var STOPWORDS = ['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on',
    'for', 'with', 'about', 'how', 'why', 'what', 'when', 'where', 'who',
    'which', 'is', 'are', 'was', 'were', 'can', 'could', 'should', 'do',
    'does', 'did', 'by', 'at', 'from', 'into', 'over', 'after', 'before',
    'my', 'your', 'our', 'their', 'this', 'that', 'these', 'those', 'it',
    'its', 'be', 'been', 'being', 'as', 'vs', 'versus', 'best', 'top',
    'guide', 'guides', 'tips', 'tip', 'review', 'reviews', 'explained',
    'basics', 'beginner', 'beginners', 'step', 'simple', 'easy',
    'complete', 'ultimate', 'free', 'get', 'gets', 'make', 'makes'];
  var QUESTION_WORDS = ['what', 'why', 'how', 'when', 'where', 'who',
    'which', 'is', 'are', 'can', 'could', 'should', 'does', 'do'];

  /* Intent factor weights are STATED weights, not measured facts. They
   * are documented in the methodology string returned by scoreKeyword. */
  var INTENT_FACTORS = {
    informational: 80, educational: 80, commercial: 70,
    transactional: 60, navigational: 40
  };
  var SCORE_WEIGHTS = {
    interest: 0.30, competition: 0.25, momentum: 0.20,
    intent: 0.15, relevance: 0.10
  };

  /* ---- Storage: localStorage with in-memory fallback ------------------- */
  var memoryStore = {};
  var lsUsable = null;

  function lsAvailable() {
    if (lsUsable !== null) return lsUsable;
    try {
      var k = '__cul_kw_probe__';
      global.localStorage.setItem(k, '1');
      global.localStorage.removeItem(k);
      lsUsable = true;
    } catch (e) { lsUsable = false; }
    return lsUsable;
  }
  function getBackend() { return lsAvailable() ? 'localstorage' : 'memory'; }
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
  function storeRemove(key) {
    try { if (lsAvailable()) global.localStorage.removeItem(key); } catch (e) {}
    delete memoryStore[key];
  }

  /* ---- CULStore reuse, with standalone fallbacks ------------------------ */
  var S = (global.CULStore && typeof global.CULStore === 'object')
    ? global.CULStore : null;

  /* CSV formula-injection defence (OWASP): a field starting with =, +, -,
   * @, a tab or a carriage return — or whitespace followed by one of those —
   * would run as a formula when the CSV is opened in Excel/Sheets. Prefixing
   * a single quote forces spreadsheet apps to treat it as text (the quote is
   * a text marker, not shown as part of the value). Numeric values pass
   * through unchanged: a negative number is data, not a formula. */
  function csvEscape(value) {
    if (S && S.csvEscape) return S.csvEscape(value);
    if (typeof value === 'number' && isFinite(value)) return String(value);
    var s = value === undefined || value === null ? '' : String(value);
    if (/^[ \t\r]*[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  /* Minimal RFC 4180 CSV parser (header row -> object keys). Used only
   * when CULStore.parseCSV is not available. */
  function parseCSVFallback(text) {
    var rows = [];
    var row = [], field = '', inQuotes = false;
    var i, ch;
    var src = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    function endField() { row.push(field); field = ''; }
    function endRow() { endField(); rows.push(row); row = []; }
    for (i = 0; i < src.length; i++) {
      ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
        } else { field += ch; }
      } else if (ch === '"') {
        if (field === '') inQuotes = true; else field += ch;
      } else if (ch === ',') { endField(); }
      else if (ch === '\n') { endRow(); }
      else { field += ch; }
    }
    if (field !== '' || row.length) endRow();
    var out = [];
    if (!rows.length) return out;
    var headers = rows[0].map(function (h) { return h.trim(); });
    for (i = 1; i < rows.length; i++) {
      if (rows[i].length === 1 && rows[i][0].trim() === '') continue;
      var obj = {};
      headers.forEach(function (h, j) {
        obj[h] = rows[i][j] === undefined ? '' : rows[i][j];
      });
      out.push(obj);
    }
    return out;
  }
  function parseCSV(text) {
    if (S && S.parseCSV) return S.parseCSV(text);
    return parseCSVFallback(text);
  }
  function median(values) {
    if (S && S.median) return S.median(values);
    var nums = (values || []).map(Number).filter(function (n) { return isFinite(n); })
      .sort(function (a, b) { return a - b; });
    if (!nums.length) return null;
    var mid = Math.floor(nums.length / 2);
    return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  }
  function mean(values) {
    if (S && S.mean) return S.mean(values);
    var nums = (values || []).map(Number).filter(function (n) { return isFinite(n); });
    if (!nums.length) return null;
    return nums.reduce(function (a, b) { return a + b; }, 0) / nums.length;
  }
  function newId(prefix) {
    if (S && S.newId) return S.newId(prefix);
    return (prefix || 'id') + '_' + Date.now().toString(36) +
      Math.random().toString(36).slice(2, 8);
  }
  function wordCount(text) {
    if (S && S.wordCount) return S.wordCount(text);
    if (!text) return 0;
    var t = String(text).trim();
    return t === '' ? 0 : t.split(/\s+/).length;
  }
  function todayISO() {
    if (S && S.todayISO) return S.todayISO();
    var d = new Date();
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function isValidDate(iso) {
    if (S && S.isValidDate) return S.isValidDate(iso);
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    var d = new Date(iso + 'T12:00:00');
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return !isNaN(d) && d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' +
      pad(d.getDate()) === iso;
  }

  /* ---- Small helpers ----------------------------------------------------- */
  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  function clone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }
  function cleanSpaces(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }
  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
  function round1(n) { return Math.round(n * 10) / 10; }
  function isFiniteNum(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function titleCase(s) {
    return String(s || '').replace(/\w\S*/g, function (w) {
      return w.charAt(0).toUpperCase() + w.slice(1);
    });
  }
  function slugify(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project';
  }
  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function parseNumber(raw) {
    if (raw === null || raw === undefined) return null;
    var s = String(raw).trim().replace(/,/g, '').replace(/_/g, '');
    if (s === '') return null;
    var mult = 1, last = s.slice(-1).toLowerCase();
    if (last === 'k') { mult = 1000; s = s.slice(0, -1); }
    else if (last === 'm') { mult = 1000000; s = s.slice(0, -1); }
    else if (last === 'b') { mult = 1000000000; s = s.slice(0, -1); }
    if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
    var v = parseFloat(s) * mult;
    return isFinite(v) ? v : NaN;
  }
  function parseDuration(raw) {
    if (raw === null || raw === undefined) return null;
    var s = String(raw).trim();
    if (s === '') return null;
    if (/^\d+:\d{2}(:\d{2})?$/.test(s)) {
      var parts = s.split(':').map(Number);
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    var v = parseNumber(s);
    if (typeof v === 'number' && isFinite(v)) return v;
    return NaN;
  }
  function significantWords(text) {
    var words = String(text || '').toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/);
    var out = [];
    words.forEach(function (w) {
      if (!w) return;
      if (/^\d+$/.test(w)) return; /* years / bare numbers are not stems */
      if (STOPWORDS.indexOf(w) !== -1) return;
      if (out.indexOf(w) === -1) out.push(w);
    });
    return out;
  }
  function stemOf(keyword) {
    return significantWords(keyword).slice(0, 2).join(' ');
  }

  /* ---- Projects (defaults; per-project settings never cross-applied) ---- */
  function defaultProjects() {
    return [
      {
        id: 'health-files',
        name: 'The Health Files',
        description: 'Evidence-based health education for English-speaking audiences. Medically responsible: no invented citations or statistics.',
        language: 'en', country: 'US', platform: 'youtube',
        disclaimer: HEALTH_DISCLAIMER,
        rules: [
          'Reputable sources only.',
          'No invented citations or statistics.',
          'A medical disclaimer goes on every health output.'
        ],
        settings: { defaultIntent: 'informational', shorts: false }
      },
      {
        id: 'inside-you-daily',
        name: 'INSIDE YOU DAILY',
        description: 'Human-body facts, educational Shorts. Sexual-health topics are refused, never generated.',
        language: 'en', country: 'US', platform: 'shorts',
        blocklist: BLOCKLIST.slice(),
        rules: [
          'Human-body facts, educational Shorts.',
          'Blocked topics (sexual health) are refused with an explanation.',
          'No diagnosis or treatment claims.',
          'Shorts length: titles kept to 60 characters or fewer, descriptions kept short.'
        ],
        settings: { defaultIntent: 'educational', shorts: true, maxTitleChars: 60 }
      },
      {
        id: 'football-world',
        name: 'Football World',
        description: 'Football facts and documentaries: players, teams, matches, history. Verified facts only.',
        language: 'en', country: 'US', platform: 'youtube',
        checklist: FOOTBALL_CHECKLIST,
        rules: [
          'Verified facts only.',
          'No fabricated stats, scores, dates or quotes.',
          'Every output carries a "verify facts before publishing" checklist.'
        ],
        settings: { defaultIntent: 'informational', shorts: false }
      }
    ];
  }
  function getDefaultProjects() { return defaultProjects(); }
  function getProjects() {
    var saved = storeGet(KEYS.projects, null);
    if (Array.isArray(saved) && saved.length) return clone(saved);
    var defaults = defaultProjects();
    storeSet(KEYS.projects, defaults);
    return clone(defaults);
  }
  function saveProjects(projects) {
    storeSet(KEYS.projects, clone(projects || []));
    return clone(projects || []);
  }
  function getProject(id) {
    var found = null;
    getProjects().forEach(function (p) { if (p.id === id) found = p; });
    return found ? clone(found) : null;
  }
  function createProject(input) {
    var data = isPlainObject(input) ? input : {};
    if (!data.name || !String(data.name).trim()) {
      return { ok: false, error: 'A project needs a name.' };
    }
    var projects = getProjects();
    var id = data.id ? slugify(data.id) : slugify(data.name);
    if (getProject(id)) id = id + '-' + newId('p').slice(-4);
    var project = {
      id: id,
      name: String(data.name).trim(),
      description: data.description ? String(data.description) : '',
      language: data.language || 'en',
      country: data.country || 'US',
      platform: PLATFORMS.indexOf(data.platform) !== -1 ? data.platform : 'youtube',
      rules: Array.isArray(data.rules) ? data.rules.slice() : [],
      settings: isPlainObject(data.settings) ? clone(data.settings) : {}
    };
    if (data.disclaimer) project.disclaimer = String(data.disclaimer);
    if (data.checklist) project.checklist = String(data.checklist);
    if (Array.isArray(data.blocklist)) project.blocklist = data.blocklist.slice();
    projects.push(project);
    saveProjects(projects);
    return { ok: true, project: clone(project) };
  }
  function updateProject(id, patch) {
    var projects = getProjects();
    var idx = -1;
    projects.forEach(function (p, i) { if (p.id === id) idx = i; });
    if (idx === -1) return { ok: false, error: 'Unknown project: ' + id };
    var next = clone(projects[idx]);
    Object.keys(patch || {}).forEach(function (k) {
      if (k !== 'id') next[k] = patch[k];
    });
    projects[idx] = next;
    saveProjects(projects);
    return { ok: true, project: clone(next) };
  }
  function deleteProject(id) {
    var isDefault = defaultProjects().some(function (p) { return p.id === id; });
    if (isDefault) {
      return { ok: false, error: 'The three default projects cannot be deleted.' };
    }
    var projects = getProjects();
    var kept = projects.filter(function (p) { return p.id !== id; });
    if (kept.length === projects.length) {
      return { ok: false, error: 'Unknown project: ' + id };
    }
    saveProjects(kept);
    return { ok: true, deleted: id };
  }

  /* ---- Settings ---------------------------------------------------------- */
  function defaultSettings() {
    return {
      activeProject: 'health-files',
      defaultPlatform: 'youtube',
      defaultCountry: 'US',
      defaultLanguage: 'en'
    };
  }
  function getSettings() {
    var saved = storeGet(KEYS.settings, null);
    var base = defaultSettings();
    if (saved && typeof saved === 'object') {
      Object.keys(base).forEach(function (k) {
        if (saved[k] !== undefined) base[k] = saved[k];
      });
    }
    return base;
  }
  function saveSettings(patch) {
    var next = getSettings();
    Object.keys(patch || {}).forEach(function (k) { next[k] = patch[k]; });
    storeSet(KEYS.settings, next);
    return clone(next);
  }

  /* Canonical active-project field (verified 6 Dec 2026, Prompt 2 W-D).
   * The engine's defaultSettings()/getSettings() only ever merge the base
   * keys {activeProject, defaultPlatform, defaultCountry, defaultLanguage},
   * so `activeProject` is the CANONICAL field for the engine. Several
   * Keyword Lab pages read/write a second field, `project`, straight from
   * raw localStorage — getSettings() drops it, so the engine never sees
   * it. Neither field is renamed here: this helper reads the raw stored
   * settings and prefers activeProject, falling back to the pages' legacy
   * `project` field, then to the engine default. Use it whenever a new
   * feature (e.g. a collection default) needs "the active project". */
  function getActiveProject() {
    var raw = storeGet(KEYS.settings, null);
    if (raw && typeof raw === 'object') {
      if (raw.activeProject && String(raw.activeProject).trim()) {
        return String(raw.activeProject).trim();
      }
      if (raw.project && String(raw.project).trim()) {
        return String(raw.project).trim();
      }
    }
    return defaultSettings().activeProject;
  }

  /* ---- Dedup -------------------------------------------------------------- */
  /* Dedup rows by lower-cased keyword (first occurrence wins). Used by
   * generation (expandSeed) and by the volume importer, and exported so a
   * caller can dedup rows merged across generators — the YouTube and
   * Shorts generators share the same template-expansion core, so the same
   * keyword strings come out of both for one seed; merging the two lists
   * without this step would double-count them. */
  function dedupRows(rows) {
    var seen = {};
    var out = [];
    var removed = 0;
    (rows || []).forEach(function (row) {
      if (!row || !row.keyword) { removed++; return; }
      var key = String(row.keyword).toLowerCase().trim();
      if (!key || seen[key]) { removed++; return; }
      seen[key] = true;
      out.push(row);
    });
    return { rows: out, removed: removed };
  }

  /* ---- Blocklist ---------------------------------------------------------- */
  function findBlockedTerm(text) {
    var lower = ' ' + String(text || '').toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ') + ' ';
    var norm = lower.replace(/\s+/g, ' ');
    for (var i = 0; i < BLOCKLIST.length; i++) {
      var term = BLOCKLIST[i];
      if (term.indexOf(' ') !== -1) {
        if (norm.indexOf(' ' + term + ' ') !== -1) return term;
      } else {
        var re = new RegExp('\\b' + escapeRegExp(term) + '\\b');
        if (re.test(norm)) return term;
      }
    }
    return false;
  }
  function isBlockedForProject(projectId, text) {
    if (projectId !== 'inside-you-daily') return false;
    return findBlockedTerm(text);
  }
  function refusalObject(projectId, term, text) {
    return {
      ok: false,
      blocked: true,
      project: projectId,
      term: term,
      input: String(text || ''),
      reason: '"' + term + '" is on the INSIDE YOU DAILY blocklist ' +
        '(sexual-health topics are not covered).',
      message: 'Refused: this topic is on the INSIDE YOU DAILY blocklist ' +
        '(sexual-health topics are not covered). No output was generated. ' +
        'Pick a different topic.',
      rows: []
    };
  }

  /* ---- Row factory -------------------------------------------------------- */
  function createRow(keyword, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var kw = cleanSpaces(keyword);
    var type = TYPES.indexOf(o.type) !== -1 ? o.type : detectType(kw);
    var intent = INTENTS.indexOf(o.intent) !== -1 ? o.intent
      : classifyIntent(kw);
    var platform = PLATFORMS.indexOf(o.platform) !== -1 ? o.platform
      : 'youtube';
    var source = SOURCES.indexOf(o.source) !== -1 ? o.source : 'Generated';
    var factors = { interest: null, competition: null, momentum: null,
      intent: null, relevance: null };
    if (isPlainObject(o.factors)) {
      Object.keys(factors).forEach(function (k) {
        if (isFiniteNum(o.factors[k])) factors[k] = o.factors[k];
      });
    }
    var competition = null;
    if (o.competition !== undefined && o.competition !== null &&
        o.competition !== '') {
      var c = String(o.competition);
      competition = c.charAt(0).toUpperCase() + c.slice(1).toLowerCase();
      if (COMPETITIONS.indexOf(competition) === -1) competition = null;
    }
    return {
      id: o.id || newId('kw'),
      keyword: kw,
      platform: platform,
      country: o.country || 'US',
      language: o.language || 'en',
      type: type,
      intent: intent,
      source: source,
      search_volume: isFiniteNum(o.search_volume) ? o.search_volume : null,
      volume_source: o.volume_source || 'Not available',
      trend_index: isFiniteNum(o.trend_index) ? o.trend_index : null,
      competition: competition,
      competition_score: isFiniteNum(o.competition_score)
        ? o.competition_score : null,
      opportunity_score: isFiniteNum(o.opportunity_score)
        ? o.opportunity_score : null,
      opportunity_band: o.opportunity_band || null,
      factors: factors,
      trendSeries: Array.isArray(o.trendSeries) ? clone(o.trendSeries) : null,
      project: o.project || null,
      createdAt: o.createdAt || new Date().toISOString(),
      last_updated: o.last_updated || o.lastUpdated || todayISO()
    };
  }

  function validateRow(row) {
    var errors = [];
    if (!isPlainObject(row)) return ['Row must be an object'];
    if (!row.keyword || !String(row.keyword).trim()) {
      errors.push('Missing keyword');
    }
    if (row.platform && PLATFORMS.indexOf(row.platform) === -1) {
      errors.push('Invalid platform: ' + row.platform);
    }
    if (row.type && TYPES.indexOf(row.type) === -1) {
      errors.push('Invalid type: ' + row.type);
    }
    if (row.intent && INTENTS.indexOf(row.intent) === -1) {
      errors.push('Invalid intent: ' + row.intent);
    }
    if (row.source && SOURCES.indexOf(row.source) === -1) {
      errors.push('Invalid source: ' + row.source);
    }
    if (row.search_volume !== null && row.search_volume !== undefined &&
        (!isFiniteNum(row.search_volume) || row.search_volume < 0)) {
      errors.push('Invalid search_volume: must be a number of 0 or more');
    }
    if (row.trend_index !== null && row.trend_index !== undefined &&
        (!isFiniteNum(row.trend_index) || row.trend_index < 0 ||
         row.trend_index > 100)) {
      errors.push('Invalid trend_index: must be 0-100');
    }
    if (row.competition && COMPETITIONS.indexOf(row.competition) === -1) {
      errors.push('Invalid competition: ' + row.competition);
    }
    if (row.competition_score !== null && row.competition_score !== undefined &&
        (!isFiniteNum(row.competition_score) ||
         row.competition_score < 0 || row.competition_score > 100)) {
      errors.push('Invalid competition_score: must be 0-100');
    }
    return errors;
  }

  /* ---- Intent / type classification (rule-based, deterministic) ---------- */
  function classifyIntent(keyword) {
    var k = ' ' + String(keyword || '').toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ') + ' ';
    if (/\bhow to\b/.test(k)) return 'educational';
    if (/^\s*(what|why|how|when|where|who|which|is|are|can|could|should|does|do)\b/.test(String(keyword || '').toLowerCase().trim()) ||
        /\?$/.test(String(keyword || '').trim())) {
      return 'informational';
    }
    if (/\b(buy|order|purchase|download|subscribe|sign up|signup|checkout|book)\b/.test(k)) {
      return 'transactional';
    }
    if (/\b(best|review|reviews|vs|versus|compare|comparison|price|pricing|cheapest|deal|deals|discount|top)\b/.test(k)) {
      return 'commercial';
    }
    if (/\b(official|login|website|channel|homepage|site)\b/.test(k)) {
      return 'navigational';
    }
    return 'informational';
  }
  function detectType(keyword) {
    var raw = String(keyword || '').trim();
    var k = ' ' + raw.toLowerCase().replace(/[^a-z0-9\s]/g, ' ') + ' ';
    if (/^".*"$/.test(raw)) return 'exact';
    if (/^\s*how to\b/.test(raw.toLowerCase())) return 'how-to';
    if (/^\s*(what|why|how|when|where|who|which|is|are|can|could|should|does|do)\b/.test(raw.toLowerCase()) ||
        /\?$/.test(raw)) {
      return 'question';
    }
    if (/\b(vs|versus|compared|comparison)\b/.test(k)) return 'comparison';
    if (/\b(mistake|mistakes|problem|problems|fix|fixes|error|avoid|troubleshoot|side effect)\b/.test(k)) {
      return 'problem';
    }
    if (wordCount(raw) >= 5) return 'long-tail';
    return 'broad';
  }

  /* ---- Seed expansion ------------------------------------------------------ */
  var TYPE_ALIASES = {
    'exact-match': 'exact', 'exactmatch': 'exact', 'longtail': 'long-tail',
    'long tail': 'long-tail', 'howto': 'how-to', 'how to': 'how-to',
    'problem-based': 'problem', 'question-based': 'question'
  };
  function normaliseTypes(types) {
    if (!Array.isArray(types) || !types.length) return TYPES.slice();
    var out = [];
    types.forEach(function (t) {
      var key = String(t || '').toLowerCase().trim();
      if (TYPE_ALIASES[key]) key = TYPE_ALIASES[key];
      if (TYPES.indexOf(key) !== -1 && out.indexOf(key) === -1) out.push(key);
    });
    return out.length ? out : TYPES.slice();
  }
  function expandSeed(seed, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var clean = cleanSpaces(seed);
    if (!clean) {
      return { ok: false, error: 'Empty seed — give a seed keyword first. ' +
        'No rows were generated.', code: 'empty_seed', rows: [] };
    }
    var projectId = o.project || o.projectId || null;
    var blocked = projectId ? isBlockedForProject(projectId, clean) : false;
    if (blocked) return refusalObject(projectId, blocked, clean);
    var settings = getSettings();
    var platform = PLATFORMS.indexOf(o.platform) !== -1 ? o.platform
      : (projectId && getProject(projectId) ? getProject(projectId).platform
        : settings.defaultPlatform || 'youtube');
    var country = o.country || settings.defaultCountry || 'US';
    var language = o.language || settings.defaultLanguage || 'en';
    var wanted = normaliseTypes(o.types);
    var s = clean;
    var sLow = s.toLowerCase();

    var buckets = {
      broad: [s, s + ' guide', s + ' tips', s + ' explained', s + ' 2026',
        s + ' for beginners', 'best ' + s, s + ' basics', s + ' review'],
      exact: ['"' + s + '"'],
      'long-tail': [
        s + ' for beginners step by step',
        s + ' explained for beginners',
        s + ' step by step guide for beginners',
        s + ' tips and mistakes to avoid',
        s + ' explained in simple words 2026',
        s + ' for adults and seniors',
        'best ' + s + ' guide for beginners 2026',
        s + ' what you need to know'],
      question: ['what is ' + s, 'what are ' + s, 'why ' + s + ' matter',
        'how does ' + s + ' work', 'when to use ' + s,
        'where to find ' + s, 'is ' + s + ' good for you',
        'can ' + s + ' help you'],
      problem: [s + ' mistakes to avoid', 'common ' + s + ' mistakes',
        s + ' problems', s + ' problems and fixes', s + ' mistakes'],
      comparison: [s + ' vs supplements', s + ' vs sunlight',
        s + ' vs food sources', 'supplements vs ' + s,
        s + ' compared with food sources'],
      'how-to': ['how to ' + s, 'how to get ' + s,
        'how to use ' + s + ' safely', 'how to improve ' + s],
      related: [s + ' for beginners', s + ' for adults', s + ' for women',
        s + ' for men', s + ' for seniors', s + ' for athletes',
        s + ' at home', s + ' daily', s + ' for kids', s + ' for health']
    };
    /* Comparison partners are generic variation words, not claims about
     * the seed. If the seed is not a nutrient-style topic the "vs"
     * variants are still only generated word combinations, labelled as
     * unverified variations like every other row here. */
    void sLow;

    var seen = {};
    var rows = [];
    wanted.forEach(function (type) {
      (buckets[type] || []).forEach(function (kw) {
        var key = kw.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        if (rows.length >= 120) return;
        rows.push(createRow(kw, {
          platform: platform, country: country, language: language,
          type: type, intent: classifyIntent(kw), source: 'Generated',
          search_volume: null, volume_source: 'Not available',
          project: projectId,
          last_updated: o.last_updated || o.lastUpdated
        }));
      });
    });
    var out = {
      ok: true,
      seed: s,
      project: projectId,
      rows: dedupRows(rows).rows,
      count: rows.length,
      note: GENERATED_NOTE,
      generatedNote: TEMPLATE_LABEL
    };
    out.count = out.rows.length;
    if (projectId === 'health-files') out.disclaimer = HEALTH_DISCLAIMER;
    if (projectId === 'football-world') out.checklist = FOOTBALL_CHECKLIST;
    return out;
  }

  /* ---- Scoring (transparent model; pure — no Date.now) -------------------- */
  function scoreKeyword(row, ctx) {
    var c = isPlainObject(ctx) ? ctx : {};
    var r = isPlainObject(row) ? row : {};
    var keyword = String(r.keyword || '');
    var factors = { interest: null, competition: null, momentum: null,
      intent: null, relevance: null };

    if (isFiniteNum(r.trend_index) && r.trend_index >= 0 &&
        r.trend_index <= 100) {
      factors.interest = round1(r.trend_index);
    } else if (isFiniteNum(c.trendIndex) && c.trendIndex >= 0 &&
        c.trendIndex <= 100) {
      factors.interest = round1(c.trendIndex);
    }
    if (isFiniteNum(r.competition_score) && r.competition_score >= 0 &&
        r.competition_score <= 100) {
      /* Higher competition_score means a more competitive keyword, so
       * the opportunity factor is inverted: low competition scores high. */
      factors.competition = round1(100 - r.competition_score);
    }
    var series = c.trendSeries || c.trend_series || r.trendSeries ||
      r.trend_series || null;
    if (Array.isArray(series) && series.length >= 2) {
      var first = null, last = null;
      series.forEach(function (p) {
        var v = isPlainObject(p) ? p.interest : p;
        if (isFiniteNum(v)) {
          if (first === null) first = v;
          last = v;
        }
      });
      if (first !== null && last !== null) {
        /* Momentum maps the change in relative interest across the
         * imported series onto 0-100, centred at 50 (no change). */
        factors.momentum = round1(clamp(50 + (last - first), 0, 100));
      }
    }
    var intent = INTENTS.indexOf(r.intent) !== -1 ? r.intent
      : classifyIntent(keyword);
    factors.intent = INTENT_FACTORS[intent];
    var seedText = c.seed || c.projectTopic || c.topic || '';
    var seedWords = significantWords(seedText);
    if (seedWords.length) {
      var kwWords = significantWords(keyword);
      var overlap = 0;
      seedWords.forEach(function (w) {
        if (kwWords.indexOf(w) !== -1) overlap++;
      });
      factors.relevance = round1((overlap / seedWords.length) * 100);
    }

    var available = Object.keys(factors).filter(function (k) {
      return factors[k] !== null;
    });
    var methodology = 'Opportunity score = weighted mean of the AVAILABLE ' +
      'factors only (weights renormalised over the factors present). ' +
      'Weights: interest 0.30, competition 0.25, momentum 0.20, intent ' +
      '0.15, relevance 0.10. Interest comes from the imported trend_index ' +
      '(relative interest 0-100, not volume) when present. Competition is ' +
      '100 minus the imported competition_score, so a less competitive ' +
      'keyword scores higher. Momentum comes from the change in an ' +
      'imported trend series (last minus first interest, centred at 50). ' +
      'Intent is a STATED weight, not a measured fact: ' +
      'informational/educational 80, commercial 70, transactional 60, ' +
      'navigational 40. Relevance is the share of the seed/project-topic ' +
      'words that also appear in the keyword (0-100). Search volume is ' +
      'never a factor, and no volume is ever invented: a keyword with no ' +
      'imported data cannot score. Bands: 80+ High opportunity, 60-79 ' +
      'Moderate, 40-59 Low, below 40 Weak.';
    var base = {
      keyword: keyword,
      factors: factors,
      availableFactors: available,
      methodology: methodology
    };
    if (available.length < 3) {
      base.status = 'Insufficient Data';
      base.score = null;
      base.opportunity_score = null;
      base.band = 'Insufficient Data';
      base.reason = 'Only ' + available.length + ' of 5 factors are ' +
        'available (' + (available.join(', ') || 'none') + '). At least 3 ' +
        'are needed for a score. Import real data (trend index, ' +
        'competition score, or a trend series) to score this keyword.';
      return base;
    }
    var weightSum = 0, weighted = 0;
    available.forEach(function (k) {
      weightSum += SCORE_WEIGHTS[k];
      weighted += SCORE_WEIGHTS[k] * factors[k];
    });
    var score = round1(weighted / weightSum);
    var band = score >= 80 ? 'High opportunity'
      : score >= 60 ? 'Moderate'
      : score >= 40 ? 'Low' : 'Weak';
    base.status = 'Scored';
    base.score = score;
    base.opportunity_score = score;
    base.band = band;
    return base;
  }
  function scoreRows(rows, ctx) {
    return (rows || []).map(function (row) {
      var scored = scoreKeyword(row, ctx);
      var next = clone(row);
      next.factors = scored.factors;
      next.opportunity_score = scored.score;
      next.opportunity_band = scored.band;
      next.scoreMethodology = scored.methodology;
      return next;
    });
  }

  /* ---- Clustering ---------------------------------------------------------- */
  var ANGLE_BY_INTENT = {
    informational: 'Explain it simply — answer the question people already ask.',
    educational: 'Teach it step by step, one idea at a time.',
    commercial: 'Compare options honestly — what to check before choosing.',
    navigational: 'Point viewers to the right place, fast.',
    transactional: 'Show exactly what to do next, with no extra steps.'
  };
  var FORMATS_BY_INTENT = {
    informational: ['Long-form explainer', 'Shorts version'],
    educational: ['How-to tutorial', 'Shorts version'],
    commercial: ['Comparison video', 'Review video'],
    navigational: ['Short guide', 'Shorts version'],
    transactional: ['Step-by-step walkthrough', 'Shorts version']
  };
  function clusterKeywords(rows) {
    var groups = {};
    var order = [];
    (rows || []).forEach(function (row) {
      if (!row || !row.keyword) return;
      var intent = INTENTS.indexOf(row.intent) !== -1 ? row.intent
        : classifyIntent(row.keyword);
      var stem = stemOf(row.keyword) || String(row.keyword).toLowerCase();
      var key = intent + '|' + stem;
      if (!groups[key]) {
        groups[key] = {
          id: newId('cl'),
          label: titleCase(stem) + ' — ' + intent,
          stem: stem,
          intent: intent,
          keywords: [],
          rowIds: [],
          count: 0,
          suggestedAngle: ANGLE_BY_INTENT[intent] || ANGLE_BY_INTENT.informational,
          formats: (FORMATS_BY_INTENT[intent] || FORMATS_BY_INTENT.informational).slice(),
          warning: null
        };
        order.push(key);
      }
      var g = groups[key];
      if (g.keywords.indexOf(row.keyword) === -1) g.keywords.push(row.keyword);
      if (row.id) g.rowIds.push(row.id);
      g.count = g.keywords.length;
    });
    var clusters = order.map(function (k) { return groups[k]; });
    /* Cannibalisation check: two clusters with the same intent whose
     * stems share the first significant word are near-duplicates — they
     * would compete for the same audience with the same intent. */
    for (var i = 0; i < clusters.length; i++) {
      for (var j = i + 1; j < clusters.length; j++) {
        var a = clusters[i], b = clusters[j];
        if (a.intent !== b.intent) continue;
        var aw = a.stem.split(' ')[0], bw = b.stem.split(' ')[0];
        if (aw && aw === bw && a.stem !== b.stem) {
          a.warning = CANNIBALISATION_WARNING;
          b.warning = CANNIBALISATION_WARNING;
        }
      }
    }
    clusters.sort(function (x, y) {
      return y.count - x.count || (x.label < y.label ? -1 : 1);
    });
    return clusters;
  }

  /* ---- SEO package --------------------------------------------------------- */
  function tagify(keyword) {
    var t = String(keyword || '').toLowerCase()
      .replace(/["']/g, '').replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (t.length > 30) t = t.slice(0, 30).replace(/-+$/g, '');
    return t;
  }
  function truncateTitle(s, limit) {
    s = cleanSpaces(s);
    if (s.length <= limit) return s;
    return s.slice(0, limit - 3).trim() + '...';
  }
  function buildSEOPackage(primary, rows, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var primaryStr = cleanSpaces(
      typeof primary === 'string' ? primary : (primary && primary.keyword) || '');
    if (!primaryStr) {
      return { ok: false, error: 'A primary keyword is needed for an SEO package.' };
    }
    var projectId = o.project || o.projectId ||
      (isPlainObject(primary) && primary.project) || null;
    var project = projectId ? getProject(projectId) : null;
    var blocked = projectId ? isBlockedForProject(projectId, primaryStr) : false;
    if (blocked) return refusalObject(projectId, blocked, primaryStr);
    var platform = PLATFORMS.indexOf(o.platform) !== -1 ? o.platform
      : (project ? project.platform : 'youtube');
    var isShorts = projectId === 'inside-you-daily' || platform === 'shorts';
    var titleLimit = isShorts ? 60 : 100;
    var descLimit = isShorts ? 1000 : 5000;
    var format = isShorts ? 'Shorts' : 'Long-form';

    var allRows = Array.isArray(rows) ? rows.slice() : [];
    var blockedRemoved = 0;
    var usable = allRows.filter(function (r) {
      if (!r || !r.keyword) return false;
      if (projectId && isBlockedForProject(projectId, r.keyword)) {
        blockedRemoved++;
        return false;
      }
      return cleanSpaces(r.keyword).toLowerCase() !== primaryStr.toLowerCase();
    });
    usable.sort(function (a, b) {
      var av = isFiniteNum(a.opportunity_score) ? a.opportunity_score : -1;
      var bv = isFiniteNum(b.opportunity_score) ? b.opportunity_score : -1;
      return bv - av || (String(a.keyword) < String(b.keyword) ? -1 : 1);
    });
    var secondary = usable.slice(0, 5).map(function (r) { return r.keyword; });
    var supporting = usable.slice(5, 15).map(function (r) { return r.keyword; });

    var primaryTitle = titleCase(primaryStr.replace(/^"+|"+$/g, ''));
    var candidates = [
      primaryTitle + ': A Simple Guide',
      'What to Know About ' + primaryTitle,
      primaryTitle + ' Explained in Plain Words',
      primaryTitle + ' — What You Need to Know',
      'The Simple Guide to ' + primaryTitle
    ];
    var titles = [];
    candidates.forEach(function (c) {
      if (titles.length >= 3) return;
      var t = truncateTitle(c, titleLimit);
      if (titles.indexOf(t) === -1) titles.push(t);
    });

    var tags = [];
    [primaryStr].concat(usable.map(function (r) { return r.keyword; }))
      .forEach(function (kw) {
        if (tags.length >= 15) return;
        var t = tagify(kw);
        if (!t || tags.indexOf(t) !== -1) return;
        /* A tag must share at least one significant word with the
         * primary keyword, or be the primary keyword itself — no
         * stuffing with unrelated tags. */
        var shared = significantWords(kw).some(function (w) {
          return significantWords(primaryStr).indexOf(w) !== -1;
        });
        if (kw !== primaryStr && !shared) return;
        tags.push(t);
      });
    while (tags.join(', ').length > 500 && tags.length > 1) tags.pop();
    var tagsTotalChars = tags.join(', ').length;

    var intent = classifyIntent(primaryStr);
    var angle = ANGLE_BY_INTENT[intent] || ANGLE_BY_INTENT.informational;
    var thumbWords = significantWords(primaryStr).slice(0, 5);
    var thumbText = titleCase(thumbWords.join(' ')) || primaryTitle;
    if (wordCount(thumbText) > 5) {
      thumbText = titleCase(significantWords(primaryStr).slice(0, 3).join(' '));
    }
    var thumbnailConcept = {
      text: thumbText,
      layout: 'One clear subject, large readable text of no more than five words.',
      colour: 'Bold contrasting background, dark text band behind the words so it stays readable at phone size.',
      summary: 'Thumbnail text: "' + thumbText + '". ' +
        'One dominant relevant subject, large bold readable typography.'
    };

    var hashtags = tags.slice(0, 5).map(function (t) {
      return '#' + t.replace(/-/g, '');
    }).join(' ');
    var chapters = isShorts
      ? 'Chapters:\n00:00 Hook — the one thing to remember\n00:20 The simple explanation\n00:45 What it means for you'
      : 'Chapters:\n00:00 Introduction — what this video is about\n' +
        '00:45 The main idea, in plain words\n02:00 The detail that matters most\n' +
        '03:15 What to take away\n03:45 Closing and next video';
    var descParts = [
      'In this video: ' + primaryStr + ' — what it is, why it matters, and what to take from it.',
      '',
      'This video looks at ' + primaryStr + ' in plain words. ' +
        'It covers the main points in the order they appear, for viewers who want a clear, honest overview — nothing here claims a study, a percentage or a fact that is not in the video itself.',
      '',
      chapters,
      '',
      'Links:',
      '[Add your links here — no links are invented by this tool.]',
      '',
      hashtags
    ];
    var description = descParts.join('\n');
    if (projectId === 'health-files') {
      description += '\n\n' + HEALTH_DISCLAIMER;
    }
    if (projectId === 'football-world') {
      description += '\n\n' + FOOTBALL_CHECKLIST;
    }
    if (description.length > descLimit) {
      description = description.slice(0, descLimit - 3).trim() + '...';
    }

    var relatedOpportunities = usable
      .filter(function (r) { return isFiniteNum(r.opportunity_score); })
      .sort(function (a, b) { return b.opportunity_score - a.opportunity_score; })
      .slice(0, 5)
      .map(function (r) {
        return {
          keyword: r.keyword,
          opportunity_score: r.opportunity_score,
          band: r.opportunity_band || null,
          intent: r.intent || classifyIntent(r.keyword)
        };
      });

    var pkg = {
      ok: true,
      primary: primaryStr,
      secondary: secondary,
      supporting: supporting,
      titles: titles,
      titleLimit: titleLimit,
      description: description,
      descriptionLimit: descLimit,
      tags: tags,
      tagsTotalChars: tagsTotalChars,
      intent: intent,
      angle: angle,
      thumbnailConcept: thumbnailConcept,
      relatedOpportunities: relatedOpportunities,
      project: projectId,
      platform: platform,
      format: format,
      note: GENERATED_NOTE,
      generatedNote: TEMPLATE_LABEL,
      blockedRemoved: blockedRemoved
    };
    if (projectId === 'health-files') pkg.disclaimer = HEALTH_DISCLAIMER;
    if (projectId === 'football-world') pkg.checklist = FOOTBALL_CHECKLIST;
    if (isShorts) {
      pkg.shortsNote = 'Shorts length: keep the video under 60 seconds. ' +
        'Titles are kept to 60 characters or fewer and the description short.';
    }
    return pkg;
  }

  /* ---- CSV imports ---------------------------------------------------------- */
  function normaliseHeader(h) {
    return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }
  function mapRowKeys(obj, mapping) {
    var out = {};
    Object.keys(obj || {}).forEach(function (rawKey) {
      var norm = normaliseHeader(rawKey);
      var canon = mapping[norm];
      if (canon) out[canon] = obj[rawKey];
    });
    return out;
  }
  function isRealVolumeSource(source) {
    var s = String(source || '').toLowerCase();
    if (!s.trim()) return false;
    return REAL_VOLUME_SOURCES.some(function (needle) {
      return s.indexOf(needle) !== -1;
    });
  }
  var KEYWORD_HEADER_MAP = {
    keyword: 'keyword', term: 'keyword', query: 'keyword',
    searchvolume: 'search_volume', volume: 'search_volume',
    monthlysearches: 'search_volume', monthlysearchvolume: 'search_volume',
    volumesource: 'volume_source', sourceofvolume: 'volume_source',
    trendindex: 'trend_index', trend: 'trend_index',
    competition: 'competition', competitionscore: 'competition_score',
    intent: 'intent', source: 'source', country: 'country',
    language: 'language', platform: 'platform'
  };
  function parseKeywordCSV(text, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var parsed = parseCSV(text);
    var rows = [], errors = [];
    parsed.forEach(function (rawObj, i) {
      var rowNo = i + 2; /* header is row 1 */
      var f = mapRowKeys(rawObj, KEYWORD_HEADER_MAP);
      var keyword = cleanSpaces(f.keyword);
      if (!keyword) {
        errors.push({ row: rowNo, reason: 'Missing keyword.' });
        return;
      }
      var volume = null;
      if (f.search_volume !== undefined && String(f.search_volume).trim() !== '') {
        var v = parseNumber(f.search_volume);
        if (typeof v !== 'number' || !isFinite(v) || v < 0) {
          errors.push({ row: rowNo, reason: 'search_volume must be a number, 0 or more.' });
          return;
        }
        volume = Math.round(v);
      }
      var volumeSource = cleanSpaces(f.volume_source);
      if (volume !== null && !isRealVolumeSource(volumeSource)) {
        /* A volume without a named real source is not trusted: drop the
         * number rather than presenting it as measured demand. */
        volume = null;
        volumeSource = 'Not available';
      }
      if (volume === null) volumeSource = volumeSource && isRealVolumeSource(volumeSource)
        ? volumeSource : 'Not available';
      var trendIndex = null;
      if (f.trend_index !== undefined && String(f.trend_index).trim() !== '') {
        var t = parseNumber(f.trend_index);
        if (typeof t !== 'number' || !isFinite(t) || t < 0 || t > 100) {
          errors.push({ row: rowNo, reason: 'trend_index must be a number from 0 to 100.' });
          return;
        }
        trendIndex = t;
      }
      var competition = null, competitionScore = null;
      if (f.competition !== undefined && String(f.competition).trim() !== '') {
        var cRaw = String(f.competition).trim();
        var cNum = parseNumber(cRaw);
        if (typeof cNum === 'number' && isFinite(cNum) && cNum >= 0 && cNum <= 100) {
          competitionScore = cNum;
          competition = cNum <= 33 ? 'Low' : cNum <= 66 ? 'Medium' : 'High';
        } else {
          var cBand = cRaw.charAt(0).toUpperCase() + cRaw.slice(1).toLowerCase();
          if (COMPETITIONS.indexOf(cBand) === -1) {
            errors.push({ row: rowNo, reason: 'competition must be Low, Medium or High (or a score 0-100).' });
            return;
          }
          competition = cBand;
        }
      }
      if (f.competition_score !== undefined && String(f.competition_score).trim() !== '') {
        var cs = parseNumber(f.competition_score);
        if (typeof cs !== 'number' || !isFinite(cs) || cs < 0 || cs > 100) {
          errors.push({ row: rowNo, reason: 'competition_score must be a number from 0 to 100.' });
          return;
        }
        competitionScore = cs;
        if (!competition) {
          competition = cs <= 33 ? 'Low' : cs <= 66 ? 'Medium' : 'High';
        }
      }
      var intent = INTENTS.indexOf(String(f.intent || '').toLowerCase()) !== -1
        ? String(f.intent).toLowerCase() : classifyIntent(keyword);
      var platform = PLATFORMS.indexOf(String(f.platform || '').toLowerCase()) !== -1
        ? String(f.platform).toLowerCase() : 'youtube';
      var source = SOURCES.indexOf(f.source) !== -1 ? f.source : 'Imported';
      rows.push(createRow(keyword, {
        platform: platform,
        country: cleanSpaces(f.country) || o.country || 'US',
        language: cleanSpaces(f.language) || o.language || 'en',
        type: detectType(keyword),
        intent: intent,
        source: source,
        search_volume: volume,
        volume_source: volumeSource,
        trend_index: trendIndex,
        competition: competition,
        competition_score: competitionScore,
        project: o.project || o.projectId || null,
        last_updated: o.last_updated || o.lastUpdated
      }));
    });
    return {
      ok: true, rows: rows, errors: errors,
      imported: rows.length, skipped: errors.length,
      totalRows: parsed.length
    };
  }

  /* ---- Standardised volume importer (Prompt 2, §B.2.6) ------------------ */
  /* ONE shared importer for every volume-bearing import on the site.
   * The old per-page importers are gone: they trusted a pasted volume
   * number with a made-up source label ("Imported") and treated a keyword
   * CSV as views. This importer is the only place a volume number may
   * enter a row, and it enforces three gates:
   *   1. A NAMED source is required (opts.source, e.g. "Keyword Planner").
   *   2. An import DATE is required (opts.importDate, YYYY-MM-DD).
   *   3. Every row must carry its own search_volume number. A missing
   *      volume is NEVER defaulted to a number — the row is rejected
   *      with an error and the volume stays null ("—" / "Not available").
   * Accepted rows carry the provenance label on volume_source:
   *   "Source: <named source>, imported <date>"
   * so every score, table and export that uses the row shows where its
   * volume came from. parseKeywordCSV above is UNCHANGED (the harness
   * asserts its lenient behaviour: untrusted volumes nulled, bad rows
   * listed); importVolume is the strict gate on top of it.
   *
   * Plain keyword paste (one keyword per line, no volume column) is NOT
   * a volume import and never goes through this function — see
   * importPastedKeywords / importKeywordText below. Pasted rows keep
   * search_volume null and source "Pasted". */
  function splitCSVLine(line, delim) {
    var out = [], cur = '', inQ = false;
    var s = String(line === undefined || line === null ? '' : line);
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (inQ) {
        if (c === '"') {
          if (s[i + 1] === '"') { cur += '"'; i++; } else { inQ = false; }
        } else { cur += c; }
      } else if (c === '"') {
        if (cur === '') inQ = true; else cur += c;
      } else if (c === delim) { out.push(cur); cur = ''; }
      else { cur += c; }
    }
    out.push(cur);
    return out.map(function (f) { return String(f).trim(); });
  }
  function detectLineDelim(line) {
    if (String(line).indexOf('\t') >= 0) return '\t';
    if (String(line).indexOf(';') >= 0) return ';';
    return ',';
  }
  function splitCSVRows(text) {
    var rows = [];
    String(text || '').split(/\r\n|\r|\n/).forEach(function (raw) {
      if (!String(raw).trim()) return;
      rows.push(splitCSVLine(raw, detectLineDelim(raw)));
    });
    return rows;
  }
  function importVolume(text, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var source = cleanSpaces(o.source);
    var importDate = cleanSpaces(o.importDate || o.date || '');
    var provenance = source && importDate
      ? 'Source: ' + source + ', imported ' + importDate : '';
    function fail(reason) {
      return { ok: false, rows: [], errors: [{ row: 0, reason: reason }],
        imported: 0, skipped: 0, totalRows: 0,
        source: source || null, importDate: importDate || null,
        provenance: provenance || null, removedDuplicates: 0 };
    }
    if (!source) {
      return fail('A named volume source is required — e.g. "Keyword ' +
        'Planner", "Search Console", "YouTube Studio". The import was ' +
        'rejected; no rows were added and no volume was invented.');
    }
    if (!isValidDate(importDate)) {
      return fail('A valid import date (YYYY-MM-DD) is required. The ' +
        'import was rejected; no rows were added.');
    }
    var rawRows = splitCSVRows(text);
    if (!rawRows.length) return fail('No rows found — paste or upload a volume CSV first.');
    /* Header mode: first row names a keyword column. Positional mode:
     * [keyword, platform, country, language, search_volume,
     *  volume_source, trend_index, competition, intent]. */
    var firstNorm = rawRows[0].map(function (c) { return normaliseHeader(c); });
    var hasKeywordHeader = firstNorm.indexOf('keyword') !== -1;
    var colIndex = null;
    var dataRows = rawRows;
    if (hasKeywordHeader) {
      colIndex = {};
      firstNorm.forEach(function (norm, j) {
        var canon = KEYWORD_HEADER_MAP[norm];
        if (canon && colIndex[canon] === undefined) colIndex[canon] = j;
      });
      if (colIndex.search_volume === undefined) {
        return fail('No search_volume column found. This importer only ' +
          'accepts files with a volume column — a volume is never ' +
          'invented for a keyword that has none. Plain keyword lists ' +
          '(no volume column) use the paste box instead.');
      }
      dataRows = rawRows.slice(1);
    } else if (!rawRows.some(function (r) { return r.length >= 5; })) {
      return fail('No search_volume column found. This importer only ' +
        'accepts files with a volume column — a volume is never invented ' +
        'for a keyword that has none. Plain keyword lists (no volume ' +
        'column) use the paste box instead.');
    }
    function field(row, canon, pos) {
      if (colIndex) {
        var j = colIndex[canon];
        return j === undefined ? undefined : row[j];
      }
      return row[pos];
    }
    var POS = { keyword: 0, platform: 1, country: 2, language: 3,
      search_volume: 4, volume_source: 5, trend_index: 6, competition: 7,
      intent: 8 };
    var rows = [], errors = [];
    var projectId = o.project || o.projectId || null;
    dataRows.forEach(function (row, i) {
      var rowNo = (hasKeywordHeader ? i + 2 : i + 1);
      var keyword = cleanSpaces(field(row, 'keyword', POS.keyword));
      if (!keyword) {
        errors.push({ row: rowNo, reason: 'Missing keyword.' });
        return;
      }
      if (projectId && isBlockedForProject(projectId, keyword)) {
        errors.push({ row: rowNo, reason: 'Refused by the INSIDE YOU DAILY blocklist.' });
        return;
      }
      var volRaw = field(row, 'search_volume', POS.search_volume);
      if (volRaw === undefined || String(volRaw).trim() === '') {
        errors.push({ row: rowNo, reason: 'Missing search volume — no ' +
          'volume is invented for "' + keyword + '". Add the volume ' +
          'from your named source, or paste the keyword without a ' +
          'volume column instead.' });
        return;
      }
      var vol = parseNumber(volRaw);
      if (typeof vol !== 'number' || !isFinite(vol) || vol < 0) {
        errors.push({ row: rowNo, reason: 'search_volume must be a number, 0 or more.' });
        return;
      }
      var trendIndex = null;
      var trRaw = field(row, 'trend_index', POS.trend_index);
      if (trRaw !== undefined && String(trRaw).trim() !== '') {
        var t = parseNumber(trRaw);
        if (typeof t !== 'number' || !isFinite(t) || t < 0 || t > 100) {
          errors.push({ row: rowNo, reason: 'trend_index must be a number from 0 to 100.' });
          return;
        }
        trendIndex = t;
      }
      var competition = null, competitionScore = null;
      var cRaw = field(row, 'competition', POS.competition);
      if (cRaw !== undefined && String(cRaw).trim() !== '') {
        var cStr = String(cRaw).trim();
        var cNum = parseNumber(cStr);
        if (typeof cNum === 'number' && isFinite(cNum) && cNum >= 0 && cNum <= 100) {
          competitionScore = cNum;
          competition = cNum <= 33 ? 'Low' : cNum <= 66 ? 'Medium' : 'High';
        } else {
          var cBand = cStr.charAt(0).toUpperCase() + cStr.slice(1).toLowerCase();
          if (COMPETITIONS.indexOf(cBand) === -1) {
            errors.push({ row: rowNo, reason: 'competition must be Low, Medium or High (or a score 0-100).' });
            return;
          }
          competition = cBand;
        }
      }
      var csRaw = field(row, 'competition_score', POS.competition_score);
      if (csRaw !== undefined && String(csRaw).trim() !== '') {
        var cs = parseNumber(csRaw);
        if (typeof cs !== 'number' || !isFinite(cs) || cs < 0 || cs > 100) {
          errors.push({ row: rowNo, reason: 'competition_score must be a number from 0 to 100.' });
          return;
        }
        competitionScore = cs;
        if (!competition) {
          competition = cs <= 33 ? 'Low' : cs <= 66 ? 'Medium' : 'High';
        }
      }
      var intentRaw = cleanSpaces(field(row, 'intent', POS.intent));
      var intent = INTENTS.indexOf(String(intentRaw || '').toLowerCase()) !== -1
        ? String(intentRaw).toLowerCase() : classifyIntent(keyword);
      var platformRaw = cleanSpaces(field(row, 'platform', POS.platform));
      var platform = PLATFORMS.indexOf(String(platformRaw || '').toLowerCase()) !== -1
        ? String(platformRaw).toLowerCase()
        : (PLATFORMS.indexOf(o.platform) !== -1 ? o.platform : 'youtube');
      rows.push(createRow(keyword, {
        platform: platform,
        country: cleanSpaces(field(row, 'country', POS.country)) || o.country || 'US',
        language: cleanSpaces(field(row, 'language', POS.language)) || o.language || 'en',
        type: detectType(keyword),
        intent: intent,
        source: 'Imported',
        search_volume: Math.round(vol),
        volume_source: provenance,
        trend_index: trendIndex,
        competition: competition,
        competition_score: competitionScore,
        project: projectId,
        last_updated: importDate
      }));
    });
    var deduped = dedupRows(rows);
    return {
      ok: deduped.rows.length > 0,
      rows: deduped.rows,
      errors: errors,
      imported: deduped.rows.length,
      skipped: errors.length + deduped.removed,
      totalRows: dataRows.length,
      source: source,
      importDate: importDate,
      provenance: provenance,
      removedDuplicates: deduped.removed
    };
  }

  /* Plain keyword paste — NOT a volume import. One keyword per line (or
   * the first column of each pasted row). Every row gets search_volume
   * null and source "Pasted": no volume is claimed, so no source/date is
   * needed. This is the path the Discovery paste box has always offered
   * (and the one the export harness pastes bare keywords through). */
  function importPastedKeywords(text, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var projectId = o.project || o.projectId || null;
    var rawRows = splitCSVRows(text);
    var rows = [], errors = [];
    var seen = {};
    rawRows.forEach(function (row, i) {
      var firstNorm = normaliseHeader(row[0]);
      if (i === 0 && firstNorm === 'keyword') return; /* header row */
      var keyword = cleanSpaces(row[0]);
      if (!keyword) {
        errors.push({ row: i + 1, reason: 'Missing keyword.' });
        return;
      }
      if (projectId && isBlockedForProject(projectId, keyword)) {
        errors.push({ row: i + 1, reason: 'Refused by the INSIDE YOU DAILY blocklist.' });
        return;
      }
      var key = keyword.toLowerCase();
      if (seen[key]) return; /* duplicate inside this paste: skip silently */
      seen[key] = true;
      rows.push(createRow(keyword, {
        platform: PLATFORMS.indexOf(o.platform) !== -1 ? o.platform : 'youtube',
        country: o.country || 'US',
        language: o.language || 'en',
        type: detectType(keyword),
        intent: classifyIntent(keyword),
        source: 'Pasted',
        search_volume: null,
        volume_source: 'Not available',
        project: projectId
      }));
    });
    return {
      ok: rows.length > 0,
      rows: rows,
      errors: errors,
      imported: rows.length,
      skipped: errors.length,
      totalRows: rawRows.length,
      source: null,
      importDate: null,
      provenance: null,
      removedDuplicates: 0
    };
  }

  /* The single per-page import entry point. Routes volume-shaped input
   * (a header row with a search_volume column, or positional rows whose
   * 5th field is a number) to the strict importVolume above, and plain
   * keyword paste to importPastedKeywords. Pages call this and nothing
   * else — there is no second importer anywhere on the site. */
  function importKeywordText(text, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var rawRows = splitCSVRows(text);
    if (!rawRows.length) {
      return { ok: false, rows: [], errors: [{ row: 0, reason: 'Nothing to import — paste some rows first.' }],
        imported: 0, skipped: 0, totalRows: 0,
        source: null, importDate: null, provenance: null, removedDuplicates: 0 };
    }
    var firstNorm = rawRows[0].map(function (c) { return normaliseHeader(c); });
    var isVolume = false;
    if (firstNorm.indexOf('keyword') !== -1) {
      isVolume = firstNorm.some(function (n) {
        return KEYWORD_HEADER_MAP[n] === 'search_volume';
      });
    } else {
      isVolume = rawRows.some(function (r) {
        if (r.length < 5) return false;
        var v = parseNumber(r[4]);
        return typeof v === 'number' && isFinite(v) && v >= 0;
      });
    }
    if (isVolume) return importVolume(text, o);
    return importPastedKeywords(text, o);
  }

  var TRENDS_HEADER_MAP = {
    date: 'date', week: 'date', day: 'date',
    interest: 'interest', searchinterest: 'interest',
    relativeinterest: 'interest', value: 'interest'
  };
  function parseTrendsCSV(text) {
    var parsed = parseCSV(text);
    var series = [], errors = [];
    parsed.forEach(function (rawObj, i) {
      var rowNo = i + 2;
      var f = mapRowKeys(rawObj, TRENDS_HEADER_MAP);
      var date = cleanSpaces(f.date);
      if (!date || !isValidDate(date)) {
        errors.push({ row: rowNo, reason: 'Date must be a real date in YYYY-MM-DD format.' });
        return;
      }
      if (f.interest === undefined || String(f.interest).trim() === '') {
        errors.push({ row: rowNo, reason: 'Missing interest value (0-100).' });
        return;
      }
      var v = parseNumber(f.interest);
      if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > 100) {
        errors.push({ row: rowNo, reason: 'Interest must be a number from 0 to 100.' });
        return;
      }
      series.push({ date: date, interest: v });
    });
    series.sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });
    var interests = series.map(function (p) { return p.interest; });
    return {
      ok: true,
      series: series,
      dateRange: series.length
        ? { start: series[0].date, end: series[series.length - 1].date }
        : null,
      source: 'Google Trends export (user CSV)',
      note: 'relative search interest 0–100, not absolute volume',
      summary: series.length ? {
        count: series.length,
        min: Math.min.apply(null, interests),
        max: Math.max.apply(null, interests),
        mean: round1(mean(interests)),
        latest: series[series.length - 1].interest
      } : null,
      errors: errors,
      imported: series.length,
      skipped: errors.length
    };
  }

  var VIDEO_HEADER_MAP = {
    title: 'title', videotitle: 'title',
    views: 'views', viewcount: 'views',
    subs: 'subs', subscribers: 'subs', subscribercount: 'subs',
    date: 'date', publishdate: 'date', published: 'date',
    publishdate2: 'date', duration: 'duration', durationseconds: 'duration',
    likes: 'likes', likecount: 'likes',
    comments: 'comments', commentcount: 'comments'
  };
  function outlierBand(r) {
    if (r === null || !isFinite(r)) return '—';
    if (r < 0.5) return 'Well below typical';
    if (r < 1.5) return 'Typical range';
    if (r <= 2) return 'Above typical';
    return 'Well above typical';
  }
  function parseVideoCSV(text) {
    var parsed = parseCSV(text);
    var videos = [], errors = [];
    parsed.forEach(function (rawObj, i) {
      var rowNo = i + 2;
      var f = mapRowKeys(rawObj, VIDEO_HEADER_MAP);
      var title = cleanSpaces(f.title);
      if (!title) {
        errors.push({ row: rowNo, reason: 'Missing video title.' });
        return;
      }
      if (f.views === undefined || String(f.views).trim() === '') {
        errors.push({ row: rowNo, reason: 'Views must be a number, 0 or more.' });
        return;
      }
      var views = parseNumber(f.views);
      if (typeof views !== 'number' || !isFinite(views) || views < 0) {
        errors.push({ row: rowNo, reason: 'Views must be a number, 0 or more.' });
        return;
      }
      var dateStr = cleanSpaces(f.date);
      if (dateStr && !isValidDate(dateStr)) {
        errors.push({ row: rowNo, reason: 'Publish date must be a real date in YYYY-MM-DD format.' });
        return;
      }
      var duration = null;
      if (f.duration !== undefined && String(f.duration).trim() !== '') {
        duration = parseDuration(f.duration);
        if (typeof duration !== 'number' || !isFinite(duration) || duration < 0) {
          errors.push({ row: rowNo, reason: 'Duration must be seconds (or mm:ss).' });
          return;
        }
        duration = Math.round(duration);
      }
      function optNum(field, label) {
        if (field === undefined || String(field).trim() === '') return null;
        var n = parseNumber(field);
        if (typeof n !== 'number' || !isFinite(n) || n < 0) {
          errors.push({ row: rowNo, reason: label + ' must be a number, 0 or more.' });
          return NaN;
        }
        return Math.round(n);
      }
      var subs = optNum(f.subs, 'Subscribers');
      if (typeof subs === 'number' && isNaN(subs)) return;
      var likes = optNum(f.likes, 'Likes');
      if (typeof likes === 'number' && isNaN(likes)) return;
      var comments = optNum(f.comments, 'Comments');
      if (typeof comments === 'number' && isNaN(comments)) return;
      videos.push({
        id: newId('v'),
        title: title,
        views: Math.round(views),
        subs: subs,
        date: dateStr,
        duration: duration,
        likes: likes,
        comments: comments,
        viewsPerSub: (subs !== null && subs > 0)
          ? round1(Math.round(views) / subs * 100) / 100 : null,
        source: 'Imported',
        last_updated: todayISO()
      });
    });
    var dated = videos.filter(function (v) { return v.date; });
    var pool, note;
    if (dated.length) {
      pool = dated.slice().sort(function (a, b) {
        return b.date.localeCompare(a.date);
      }).slice(0, 10);
      note = dated.length >= 10
        ? 'Last 10 uploads by publish date.'
        : 'Only ' + dated.length + ' dated video' +
          (dated.length === 1 ? '' : 's') +
          ' imported — baseline uses all of them.';
    } else if (videos.length) {
      pool = videos.slice(-10);
      note = 'No publish dates supplied — baseline uses the last 10 rows in pasted order.';
    } else {
      pool = [];
      note = 'No videos imported.';
    }
    var poolViews = pool.map(function (v) { return v.views; });
    var med = median(poolViews);
    var avg = mean(poolViews);
    var baseline = {
      median: med, mean: avg === null ? null : round1(avg),
      n: pool.length, note: note,
      pool: pool.map(function (v) { return v.title; })
    };
    videos.forEach(function (v) {
      v.ratio = (med !== null && med > 0) ? round1(v.views / med * 100) / 100 : null;
      v.outlierRatio = v.ratio;
      v.band = outlierBand(v.ratio);
    });
    var outliers = videos.filter(function (v) {
      return v.ratio !== null && v.ratio >= 2;
    }).sort(function (a, b) { return b.ratio - a.ratio; });
    return {
      ok: true, videos: videos, baseline: baseline, outliers: outliers,
      errors: errors, imported: videos.length, skipped: errors.length
    };
  }

  /* ---- Filter / sort / paginate -------------------------------------------- */
  function effectiveCompetitionScore(row) {
    if (isFiniteNum(row.competition_score)) return row.competition_score;
    if (row.competition === 'Low') return 20;
    if (row.competition === 'Medium') return 55;
    if (row.competition === 'High') return 85;
    return null;
  }
  function trendDirectionOf(row) {
    if (row.trendDirection) return String(row.trendDirection).toLowerCase();
    if (row.trend_direction) return String(row.trend_direction).toLowerCase();
    var m = null;
    if (row.factors && isFiniteNum(row.factors.momentum)) m = row.factors.momentum;
    else if (isFiniteNum(row.momentum)) m = row.momentum;
    if (m === null) return null;
    return m >= 55 ? 'rising' : m <= 45 ? 'falling' : 'flat';
  }
  function isAllValue(v) {
    if (v === undefined || v === null || v === '') return true;
    var s = String(v).toLowerCase().trim();
    return s === 'all' || s === 'any';
  }
  function filterRows(rows, filters) {
    var f = isPlainObject(filters) ? filters : {};
    return (rows || []).filter(function (row) {
      if (!row) return false;
      if (f.text && String(row.keyword || '').toLowerCase().indexOf(String(f.text).toLowerCase()) < 0) return false;
      if (!isAllValue(f.type) && row.type !== f.type) return false;
      if (!isAllValue(f.source) && row.source !== f.source) return false;
      if (isFiniteNum(f.minWords) && wordCount(row.keyword) < f.minWords) return false;
      if (isFiniteNum(f.maxWords) && f.maxWords > 0 && wordCount(row.keyword) > f.maxWords) return false;
      if (f.minInterest !== undefined && f.minInterest !== null) {
        if (!isFiniteNum(row.trend_index) || row.trend_index < f.minInterest) return false;
      }
      if (f.maxCompetition !== undefined && f.maxCompetition !== null) {
        if (typeof f.maxCompetition === 'string') {
          var order = { Low: 1, Medium: 2, High: 3 };
          var maxRank = order[f.maxCompetition] ||
            order[String(f.maxCompetition).charAt(0).toUpperCase() +
              String(f.maxCompetition).slice(1).toLowerCase()];
          var rank = order[row.competition];
          if (!rank || rank > maxRank) return false;
        } else {
          var eff = effectiveCompetitionScore(row);
          if (eff === null || eff > f.maxCompetition) return false;
        }
      }
      if (!isAllValue(f.trend)) {
        if (trendDirectionOf(row) !== String(f.trend).toLowerCase()) return false;
      }
      if (!isAllValue(f.country) && String(row.country || '').toLowerCase() !== String(f.country).toLowerCase()) return false;
      if (!isAllValue(f.language) && String(row.language || '').toLowerCase() !== String(f.language).toLowerCase()) return false;
      if (!isAllValue(f.intent) && row.intent !== f.intent) return false;
      if (f.minLen !== undefined && f.minLen !== null &&
          String(row.keyword || '').length < f.minLen) return false;
      if (f.maxLen !== undefined && f.maxLen !== null &&
          String(row.keyword || '').length > f.maxLen) return false;
      if (f.questionOnly && row.type !== 'question') return false;
      if (!isAllValue(f.contentType)) {
        var ct = String(f.contentType).toLowerCase();
        if (PLATFORMS.indexOf(ct) !== -1) {
          if (row.platform !== ct) return false;
        } else if (row.type !== ct && String(row.contentType || '').toLowerCase() !== ct) {
          return false;
        }
      }
      if (f.minOpportunity !== undefined && f.minOpportunity !== null) {
        if (!isFiniteNum(row.opportunity_score) ||
            row.opportunity_score < f.minOpportunity) return false;
      }
      return true;
    });
  }
  function compareValues(a, b) {
    if (a === null || a === undefined) return 1;
    if (b === null || b === undefined) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b));
  }
  function sortRows(rows, keys) {
    var list = (rows || []).slice();
    var sortKeys;
    if (typeof keys === 'string') {
      if (keys === 'default' || keys === '' || keys === 'alpha') sortKeys = [{ key: 'keyword', dir: 'asc' }];
      else if (keys === 'opportunity') sortKeys = [{ key: 'opportunity_score', dir: 'desc' }];
      else if (keys === 'type') sortKeys = [{ key: 'type', dir: 'asc' }];
      else sortKeys = [{ key: keys, dir: 'asc' }];
    } else {
      sortKeys = Array.isArray(keys) && keys.length
        ? keys : [{ key: 'keyword', dir: 'asc' }];
    }
    list.sort(function (a, b) {
      for (var i = 0; i < sortKeys.length; i++) {
        var k = sortKeys[i];
        var dir = (k.dir || 'asc').toLowerCase() === 'desc' ? -1 : 1;
        var cmp = compareValues(a[k.key], b[k.key]);
        if (cmp !== 0) return cmp * dir;
      }
      return 0;
    });
    return list;
  }
  function paginate(rows, page, perPage) {
    var list = Array.isArray(rows) ? rows : [];
    var pp = Math.max(1, Math.floor(perPage) || 25);
    var totalPages = Math.max(1, Math.ceil(list.length / pp));
    var p = clamp(Math.floor(page) || 1, 1, totalPages);
    var start = (p - 1) * pp;
    var pageRows = list.slice(start, start + pp);
    return {
      rows: pageRows,
      pageRows: pageRows,
      page: p,
      perPage: pp,
      total: list.length,
      totalRows: list.length,
      totalPages: totalPages,
      pages: totalPages,
      hasNext: p < totalPages,
      hasPrev: p > 1
    };
  }

  /* ---- Exports -------------------------------------------------------------- */
  var CSV_COLUMNS = ['keyword', 'platform', 'country', 'language',
    'search_volume', 'volume_source', 'trend_index', 'competition',
    'opportunity_score', 'intent', 'source', 'last_updated'];
  function exportCSV(rows) {
    var header = CSV_COLUMNS.join(',');
    var lines = [header];
    (rows || []).forEach(function (row) {
      lines.push(CSV_COLUMNS.map(function (key) {
        var v = row ? row[key] : undefined;
        if (v === null || v === undefined) return '';
        return csvEscape(v);
      }).join(','));
    });
    /* UTF-8 BOM: Excel on Windows otherwise misreads non-ASCII keywords.
     * Parsers trim it (String.trim removes U+FEFF; CULStore.parseCSV and
     * parseKeywordCSV both handle BOM'd input), and JSON exports never
     * get one — JSON.parse would reject it. */
    return '\uFEFF' + lines.join('\n');
  }
  function exportJSON(data) {
    var obj = {
      app: 'creator-utility-lab-keywords',
      version: VERSION,
      exportedAt: new Date().toISOString(),
      projects: getProjects(),
      settings: getSettings(),
      history: getHistory(),
      rows: []
    };
    if (Array.isArray(data)) {
      obj.rows = clone(data);
    } else if (isPlainObject(data)) {
      Object.keys(data).forEach(function (k) { obj[k] = clone(data[k]); });
      if (obj.app !== 'creator-utility-lab-keywords') {
        obj.app = 'creator-utility-lab-keywords';
      }
    }
    return JSON.stringify(obj, null, 2);
  }
  function importJSON(text) {
    var parsed;
    try { parsed = JSON.parse(text); }
    catch (e) {
      return { ok: false, data: null, errors: ['Not valid JSON: ' + e.message] };
    }
    if (!isPlainObject(parsed)) {
      return { ok: false, data: null, errors: ['Backup must be a JSON object'] };
    }
    var errors = [];
    if (parsed.app && parsed.app !== 'creator-utility-lab-keywords') {
      errors.push('Backup is not a Creator Utility Lab keywords file (app field differs)');
    }
    var clean = { projects: [], rows: [], history: [], settings: getSettings() };
    if (parsed.projects !== undefined) {
      if (!Array.isArray(parsed.projects)) {
        errors.push('Section "projects" is not a list — skipped');
      } else {
        parsed.projects.forEach(function (p, i) {
          if (!isPlainObject(p) || !p.id || !p.name) {
            errors.push('Project row ' + (i + 1) + ': missing id or name — skipped');
          } else clean.projects.push(clone(p));
        });
      }
    }
    if (parsed.rows !== undefined) {
      if (!Array.isArray(parsed.rows)) {
        errors.push('Section "rows" is not a list — skipped');
      } else {
        parsed.rows.forEach(function (r, i) {
          var problems = validateRow(r);
          if (problems.length) {
            errors.push('Row ' + (i + 1) + ': ' + problems.join('; '));
          } else clean.rows.push(clone(r));
        });
      }
    }
    if (parsed.history !== undefined) {
      if (!Array.isArray(parsed.history)) {
        errors.push('Section "history" is not a list — skipped');
      } else {
        parsed.history.forEach(function (run, i) {
          if (!isPlainObject(run) || !run.id || !run.projectId) {
            errors.push('History run ' + (i + 1) + ': missing id or projectId — skipped');
          } else clean.history.push(clone(run));
        });
      }
    }
    if (parsed.settings !== undefined && isPlainObject(parsed.settings)) {
      clean.settings = clone(parsed.settings);
    }
    Object.keys(parsed).forEach(function (k) {
      if (['app', 'version', 'exportedAt', 'projects', 'rows', 'history',
        'settings'].indexOf(k) === -1) {
        errors.push('Unknown section "' + k + '" ignored');
      }
    });
    return { ok: errors.length === 0, data: clean, errors: errors };
  }

  /* ---- PDF report data (structured object for the print-to-PDF route) ----- */
  function buildPDFReportData(project) {
    var projectObj = null, rows = [], trends = null, competitors = [];
    if (typeof project === 'string') {
      projectObj = getProject(project);
      getHistory(project).forEach(function (run) {
        if (Array.isArray(run.rows)) rows = rows.concat(run.rows);
      });
    } else if (isPlainObject(project)) {
      projectObj = project;
      if (Array.isArray(project.rows)) rows = project.rows.slice();
      if (project.trends) trends = project.trends;
      if (project.trendSeries) trends = { series: project.trendSeries };
      if (Array.isArray(project.competitors)) competitors = project.competitors;
    }
    if (!projectObj) {
      projectObj = { id: 'unknown', name: 'Unknown project' };
    }
    var byIntent = {}, byType = {}, byPlatform = {};
    var scored = 0, high = 0, moderate = 0, generated = 0, imported = 0;
    var sourcesUsed = [];
    rows.forEach(function (r) {
      byIntent[r.intent || 'unknown'] = (byIntent[r.intent || 'unknown'] || 0) + 1;
      byType[r.type || 'unknown'] = (byType[r.type || 'unknown'] || 0) + 1;
      byPlatform[r.platform || 'unknown'] = (byPlatform[r.platform || 'unknown'] || 0) + 1;
      if (isFiniteNum(r.opportunity_score)) {
        scored++;
        if (r.opportunity_score >= 80) high++;
        else if (r.opportunity_score >= 60) moderate++;
      }
      if (r.source === 'Generated') generated++;
      if (r.source === 'Imported') imported++;
      if (r.volume_source && sourcesUsed.indexOf(r.volume_source) === -1) {
        sourcesUsed.push(r.volume_source);
      }
    });
    var ranked = sortRows(rows, [
      { key: 'opportunity_score', dir: 'desc' },
      { key: 'keyword', dir: 'asc' }
    ]);
    var mainKeywords = ranked.slice(0, 10).map(function (r) {
      return {
        keyword: r.keyword, platform: r.platform, intent: r.intent,
        type: r.type, opportunity_score: r.opportunity_score,
        opportunity_band: r.opportunity_band,
        volume_source: r.volume_source, trend_index: r.trend_index,
        source: r.source
      };
    });
    var opportunities = ranked
      .filter(function (r) {
        return isFiniteNum(r.opportunity_score) && r.opportunity_score >= 60;
      })
      .slice(0, 10)
      .map(function (r) {
        return {
          keyword: r.keyword, opportunity_score: r.opportunity_score,
          band: r.opportunity_band, intent: r.intent
        };
      });
    var clusters = clusterKeywords(rows);
    var trendsOut;
    if (trends && Array.isArray(trends.series) && trends.series.length) {
      var s = trends.series;
      trendsOut = {
        note: 'relative search interest 0–100, not absolute volume',
        source: trends.source || 'Google Trends export (user CSV)',
        seriesCount: s.length,
        dateRange: { start: s[0].date, end: s[s.length - 1].date },
        latestInterest: s[s.length - 1].interest,
        meanInterest: round1(mean(s.map(function (p) { return p.interest; })))
      };
    } else {
      trendsOut = {
        note: 'No Trends data imported yet — import a Google Trends CSV to add a trend series. Interest is relative (0–100), never absolute volume.',
        source: null, seriesCount: 0, dateRange: null,
        latestInterest: null, meanInterest: null
      };
    }
    return {
      ok: true,
      title: 'Keyword Research Report — ' + (projectObj.name || projectObj.id),
      project: { id: projectObj.id, name: projectObj.name || projectObj.id },
      generatedAt: todayISO(),
      note: GENERATED_NOTE,
      overview: {
        projectName: projectObj.name || projectObj.id,
        totalKeywords: rows.length,
        byIntent: byIntent, byType: byType, byPlatform: byPlatform,
        scoredCount: scored,
        highOpportunityCount: high,
        moderateOpportunityCount: moderate,
        generatedCount: generated,
        importedCount: imported,
        sourcesUsed: sourcesUsed
      },
      mainKeywords: mainKeywords,
      related: clusters.map(function (c) {
        return {
          label: c.label, intent: c.intent, count: c.count,
          keywords: c.keywords, warning: c.warning,
          suggestedAngle: c.suggestedAngle
        };
      }),
      trends: trendsOut,
      competitors: competitors,
      opportunities: opportunities,
      sources: sourcesUsed.length ? sourcesUsed : ['Not available — no imported volume source yet'],
      limitations: [
        'Generated variations are template combinations of your seed keyword, not verified search demand. No search volume is shown unless it was imported from a named real source.',
        'Opportunity scores are a transparent weighted mean of available imported/stated factors only. A keyword with fewer than 3 available factors is reported as Insufficient Data, never given a number.',
        'Google Trends interest is relative search interest (0–100), not absolute search volume.',
        'Outlier ratios describe past video performance only. They do not predict future views.',
        'No difficulty score, ranking prediction or virality prediction is made anywhere in this report.',
        'Keyword data lives in this browser only (localStorage keys cul_kw_*). Export JSON/CSV for a durable copy.'
      ]
    };
  }

  /* ---- History -------------------------------------------------------------- */
  function getHistoryRaw() {
    var saved = storeGet(KEYS.history, null);
    return Array.isArray(saved) ? saved : [];
  }
  function saveRun(projectId, seed, rows, meta) {
    var history = getHistoryRaw();
    /* Pre-existing defect, fixed 6 Dec 2026 (Prompt 2 W-D): every
     * Keyword Lab page calls saveRun(runObject) — the whole run as the
     * first argument — while this function expected
     * (projectId, seed, rows, meta). The object landed in `projectId`,
     * seed/rows stayed empty, and History showed blank runs with no
     * keywords. Accepting the object form here fixes all pages at once;
     * the (projectId, seed, rows, meta) form still works unchanged. */
    var run;
    if (isPlainObject(projectId)) {
      var src = projectId;
      var srcRows = Array.isArray(src.rows) ? src.rows : [];
      run = clone(src);
      run.id = src.id || newId('run');
      run.projectId = src.projectId || src.project || null;
      run.seed = cleanSpaces(src.seed);
      run.rowCount = srcRows.length;
      run.rows = clone(srcRows);
      run.meta = isPlainObject(src.meta) ? clone(src.meta) : {};
      run.createdAt = src.createdAt || new Date().toISOString();
      run.savedAt = src.savedAt || new Date().toISOString();
    } else {
      run = {
        id: newId('run'),
        projectId: projectId || null,
        seed: cleanSpaces(seed),
        rowCount: Array.isArray(rows) ? rows.length : 0,
        rows: Array.isArray(rows) ? clone(rows) : [],
        meta: isPlainObject(meta) ? clone(meta) : {},
        createdAt: new Date().toISOString(),
        savedAt: new Date().toISOString()
      };
    }
    history.push(run);
    if (history.length > 100) history = history.slice(history.length - 100);
    storeSet(KEYS.history, history);
    return clone(run);
  }
  function getHistory(projectId) {
    var history = getHistoryRaw().slice().reverse();
    if (!projectId) return clone(history);
    return clone(history.filter(function (r) { return r.projectId === projectId; }));
  }
  function deleteRun(id) {
    var history = getHistoryRaw();
    var kept = history.filter(function (r) { return r.id !== id; });
    if (kept.length === history.length) return false;
    storeSet(KEYS.history, kept);
    return true;
  }
  function clearHistory(projectId) {
    if (!projectId) {
      storeSet(KEYS.history, []);
      return true;
    }
    var kept = getHistoryRaw().filter(function (r) { return r.projectId !== projectId; });
    storeSet(KEYS.history, kept);
    return true;
  }

  /* ---- Saved collections (Prompt 2, plan §4d) --------------------------- */
  /* Storage key cul_kw_collections. A collection stores keyword STRINGS
   * + provenance refs — never full 12-col rows (rows stay in
   * cul_kw_history / cul_kw_current_rows; export re-resolves by keyword
   * string). This key is deliberately separate from cul_kw_projects,
   * which already holds two record shapes — no third shape is added
   * there. Dedup within a collection is by lower-cased keyword. */
  function normaliseCollection(c) {
    if (!isPlainObject(c)) return null;
    var keywords = [];
    (Array.isArray(c.keywords) ? c.keywords : []).forEach(function (e) {
      var kw = null;
      if (typeof e === 'string') kw = cleanSpaces(e);
      else if (isPlainObject(e)) kw = cleanSpaces(e.keyword);
      if (!kw) return;
      keywords.push({
        keyword: kw,
        sourceRunId: (isPlainObject(e) && e.sourceRunId) ? String(e.sourceRunId) : null,
        source: (isPlainObject(e) && e.source) ? String(e.source) : 'typed in',
        addedAt: (isPlainObject(e) && e.addedAt) ? String(e.addedAt) : new Date().toISOString(),
        note: (isPlainObject(e) && e.note) ? String(e.note) : ''
      });
    });
    /* Normalising also dedups (first occurrence wins). */
    var deduped = dedupRows(keywords.map(function (e) {
      return { keyword: e.keyword };
    }));
    var byKey = {};
    keywords.forEach(function (e) { byKey[e.keyword.toLowerCase()] = e; });
    keywords = deduped.rows.map(function (r) { return byKey[r.keyword.toLowerCase()]; });
    return {
      id: c.id ? String(c.id) : newId('col'),
      name: cleanSpaces(c.name),
      project: c.project ? String(c.project) : '',
      notes: c.notes ? String(c.notes) : '',
      keywords: keywords,
      createdAt: c.createdAt ? String(c.createdAt) : new Date().toISOString(),
      updatedAt: c.updatedAt ? String(c.updatedAt) : new Date().toISOString()
    };
  }
  function getCollections() {
    var saved = storeGet(KEYS.collections, null);
    if (!Array.isArray(saved)) return [];
    var out = [];
    saved.forEach(function (c) {
      var n = normaliseCollection(c);
      if (n && n.name) out.push(n);
    });
    return out;
  }
  function saveCollections(list) {
    var clean = [];
    (Array.isArray(list) ? list : []).forEach(function (c) {
      var n = normaliseCollection(c);
      if (n && n.name) clean.push(n);
    });
    storeSet(KEYS.collections, clean);
    return clone(clean);
  }
  function getCollection(id) {
    var found = null;
    getCollections().forEach(function (c) { if (c.id === id) found = c; });
    return found ? clone(found) : null;
  }
  function createCollection(name, project) {
    var cleanName = cleanSpaces(name);
    if (!cleanName) {
      return { ok: false, error: 'A collection needs a name.' };
    }
    var list = getCollections();
    var dup = list.some(function (c) {
      return c.name.toLowerCase() === cleanName.toLowerCase();
    });
    if (dup) {
      return { ok: false, error: 'A collection named "' + cleanName + '" already exists.' };
    }
    var now = new Date().toISOString();
    var col = {
      id: newId('col'),
      name: cleanName,
      project: project ? String(project) : getActiveProject(),
      notes: '',
      keywords: [],
      createdAt: now,
      updatedAt: now
    };
    list.push(col);
    saveCollections(list);
    return { ok: true, collection: clone(col) };
  }
  function saveCollection(collection) {
    var n = normaliseCollection(collection);
    if (!n) return { ok: false, error: 'Not a collection.' };
    if (!n.name) return { ok: false, error: 'A collection needs a name.' };
    var list = getCollections();
    var dup = list.some(function (c) {
      return c.id !== n.id && c.name.toLowerCase() === n.name.toLowerCase();
    });
    if (dup) {
      return { ok: false, error: 'Another collection is already named "' + n.name + '".' };
    }
    var idx = -1;
    list.forEach(function (c, i) { if (c.id === n.id) idx = i; });
    n.updatedAt = new Date().toISOString();
    if (idx === -1) list.push(n);
    else list[idx] = n;
    saveCollections(list);
    return { ok: true, collection: clone(n) };
  }
  function deleteCollection(id) {
    var list = getCollections();
    var kept = list.filter(function (c) { return c.id !== id; });
    if (kept.length === list.length) {
      return { ok: false, error: 'Unknown collection.' };
    }
    saveCollections(kept);
    return { ok: true, deleted: id };
  }
  function addToCollection(keyword, collectionId, provenance) {
    var kw = cleanSpaces(keyword);
    if (!kw) return { ok: false, error: 'Nothing to add — the keyword is empty.' };
    var col = getCollection(collectionId);
    if (!col) return { ok: false, error: 'Unknown collection — pick a collection first.' };
    var key = kw.toLowerCase();
    var exists = col.keywords.some(function (e) {
      return String(e.keyword).toLowerCase() === key;
    });
    if (exists) {
      return { ok: true, added: false, duplicate: true, collection: clone(col) };
    }
    var prov = isPlainObject(provenance) ? provenance : {};
    col.keywords.push({
      keyword: kw,
      sourceRunId: prov.sourceRunId ? String(prov.sourceRunId) : null,
      source: prov.source ? String(prov.source) : 'typed in',
      addedAt: new Date().toISOString(),
      note: prov.note ? String(prov.note) : ''
    });
    var saved = saveCollection(col);
    if (!saved.ok) return saved;
    return { ok: true, added: true, duplicate: false, collection: saved.collection };
  }
  function addKeywordsToCollection(keywords, collectionId, provenance) {
    var added = 0, duplicates = 0;
    var errors = [];
    var col = null;
    (Array.isArray(keywords) ? keywords : []).forEach(function (kw) {
      var k = typeof kw === 'string' ? kw : (kw && kw.keyword);
      var res = addToCollection(k, collectionId, provenance);
      if (!res.ok) { errors.push(res.error || 'Could not add "' + k + '".'); return; }
      if (res.added) added++;
      else if (res.duplicate) duplicates++;
      col = res.collection;
    });
    if (!col) col = getCollection(collectionId);
    return { ok: errors.length === 0, added: added, duplicates: duplicates,
      errors: errors, collection: col ? clone(col) : null };
  }
  function removeFromCollection(collectionId, keyword) {
    var col = getCollection(collectionId);
    if (!col) return { ok: false, error: 'Unknown collection.' };
    var key = cleanSpaces(keyword).toLowerCase();
    var before = col.keywords.length;
    col.keywords = col.keywords.filter(function (e) {
      return String(e.keyword).toLowerCase() !== key;
    });
    if (col.keywords.length === before) {
      return { ok: false, error: 'That keyword is not in this collection.' };
    }
    var saved = saveCollection(col);
    if (!saved.ok) return saved;
    return { ok: true, removed: true, collection: saved.collection };
  }
  /* Re-resolve a collection's keyword strings to full rows from history
   * + the current rows. Matched keywords return their stored row (with
   * its real volume_source, if any). Unmatched keywords get a fresh row
   * with empty volume fields — exported as empty cells, and shown as
   * "Insufficient Data" wherever opportunity is displayed, never with
   * an invented number. */
  function resolveCollectionRows(collection) {
    var col = isPlainObject(collection) ? collection : getCollection(collection);
    if (!col) return { ok: false, error: 'Unknown collection.', rows: [], matched: 0, unmatched: [] };
    var byKey = {};
    function indexRows(rows) {
      (Array.isArray(rows) ? rows : []).forEach(function (r) {
        if (!r || !r.keyword) return;
        var key = String(r.keyword).toLowerCase().trim();
        if (key && !byKey[key]) byKey[key] = clone(r);
      });
    }
    getHistoryRaw().forEach(function (run) { indexRows(run.rows); });
    var current = storeGet(KEYS.currentRows, null);
    if (Array.isArray(current)) indexRows(current);
    var rows = [], unmatched = [];
    (col.keywords || []).forEach(function (e) {
      var key = String(e.keyword).toLowerCase().trim();
      if (byKey[key]) rows.push(byKey[key]);
      else {
        unmatched.push(e.keyword);
        rows.push(createRow(e.keyword, {
          source: 'Collection',
          search_volume: null,
          volume_source: 'Not available',
          project: col.project || null
        }));
      }
    });
    return { ok: true, rows: rows, matched: rows.length - unmatched.length,
      unmatched: unmatched, collection: clone(col) };
  }
  function exportCollection(collectionId) {
    var resolved = resolveCollectionRows(collectionId);
    if (!resolved.ok) return resolved;
    return {
      ok: true,
      name: resolved.collection.name,
      csv: exportCSV(resolved.rows),
      rows: resolved.rows,
      matched: resolved.matched,
      unmatched: resolved.unmatched,
      collection: resolved.collection
    };
  }

  /* ---- Keyword-to-content handoffs (Prompt 2, plan §4b) ------------------ */
  /* Handoff kinds: 'keywords-to-planner' | 'keywords-to-calendar' |
   * 'keywords-to-script'. The payload carries the ACTUAL rows being
   * handed off (≤50 — full runs stay in cul_kw_history, referenced by
   * runId) plus the keyword strings. Pages pass the rows on screen:
   * generator pages have no per-row tick boxes, so they hand off all
   * currently filtered rows; the Export Center hands off the ticked rows
   * when any are ticked, otherwise all rows in the run; History hands
   * off the viewed run's rows. That choice is documented on each page
   * next to its handoff buttons. Storage + navigation use W-F's
   * CULStore.setHandoff when present (same §4b object, same
   * 'cul_handoff' key); a direct-localStorage fallback keeps the call
   * working if cul-store.js failed to load. */
  var HANDOFF_KINDS_KW = ['keywords-to-planner', 'keywords-to-calendar', 'keywords-to-script'];
  function buildKeywordHandoff(rows, opts) {
    var o = isPlainObject(opts) ? opts : {};
    var list = (Array.isArray(rows) ? rows : []).slice(0, 50);
    var keywords = [];
    list.forEach(function (r) {
      var kw = r ? cleanSpaces(typeof r === 'string' ? r : r.keyword) : '';
      if (kw && keywords.indexOf(kw) === -1) keywords.push(kw);
    });
    return {
      keywords: keywords,
      seed: o.seed ? String(o.seed) : '',
      runId: o.runId ? String(o.runId) : null,
      project: o.project ? String(o.project) : getActiveProject(),
      rows: clone(list)
    };
  }
  function sendKeywordHandoff(kind, target, rows, opts) {
    var o = isPlainObject(opts) ? opts : {};
    if (HANDOFF_KINDS_KW.indexOf(kind) === -1) {
      return { ok: false, error: 'Unknown handoff kind: ' + kind };
    }
    if (!target || !String(target).trim()) {
      return { ok: false, error: 'No handoff destination given.' };
    }
    var payload = buildKeywordHandoff(rows, o);
    if (!payload.keywords.length) {
      return { ok: false, error: 'Nothing to send — generate or load keywords first.' };
    }
    var label = 'Keyword Lab run "' + (payload.seed || 'current research') + '"';
    if (o.sourceLabel) label = String(o.sourceLabel);
    var handoff = null;
    var store = (global.CULStore && typeof global.CULStore === 'object')
      ? global.CULStore : null;
    if (store && typeof store.setHandoff === 'function') {
      try { handoff = store.setHandoff(kind, payload, label, String(target)); } catch (e) { handoff = null; }
    }
    if (!handoff) {
      /* Direct fallback: same §4b object shape, same key. */
      handoff = {
        kind: kind,
        payload: payload,
        source: '',
        sourceLabel: label,
        sourceDate: todayISO(),
        createdAt: new Date().toISOString(),
        target: String(target)
      };
      try {
        if (typeof global.location !== 'undefined' && global.location.pathname) {
          handoff.source = String(global.location.pathname);
        }
      } catch (e) { /* source stays '' */ }
      storeSet('cul_handoff', handoff);
    }
    if (o.navigate !== false) {
      try {
        if (typeof global.location !== 'undefined') {
          global.location.href = String(target) + '?handoff=1';
        }
      } catch (e) { /* navigation is best-effort in non-browser contexts */ }
    }
    return { ok: true, handoff: handoff, sent: payload.keywords.length };
  }

  /* ---- Public API ------------------------------------------------------------ */
  global.CULKeywords = {
    VERSION: VERSION,
    KEYS: KEYS,
    GENERATED_NOTE: GENERATED_NOTE,
    TEMPLATE_LABEL: TEMPLATE_LABEL,
    HEALTH_DISCLAIMER: HEALTH_DISCLAIMER,
    FOOTBALL_CHECKLIST: FOOTBALL_CHECKLIST,
    BLOCKLIST: BLOCKLIST.slice(),
    REAL_VOLUME_SOURCES: REAL_VOLUME_SOURCES.slice(),
    CANNIBALISATION_WARNING: CANNIBALISATION_WARNING,
    getBackend: getBackend,
    getProjects: getProjects,
    getDefaultProjects: getDefaultProjects,
    getProject: getProject,
    createProject: createProject,
    updateProject: updateProject,
    deleteProject: deleteProject,
    getSettings: getSettings,
    saveSettings: saveSettings,
    getActiveProject: getActiveProject,
    dedupRows: dedupRows,
    findBlockedTerm: findBlockedTerm,
    isBlockedForProject: isBlockedForProject,
    createRow: createRow,
    makeRow: createRow,
    validateRow: validateRow,
    classifyIntent: classifyIntent,
    detectType: detectType,
    expandSeed: expandSeed,
    scoreKeyword: scoreKeyword,
    scoreRows: scoreRows,
    clusterKeywords: clusterKeywords,
    buildSEOPackage: buildSEOPackage,
    parseKeywordCSV: parseKeywordCSV,
    importVolume: importVolume,
    importPastedKeywords: importPastedKeywords,
    importKeywordText: importKeywordText,
    parseTrendsCSV: parseTrendsCSV,
    parseVideoCSV: parseVideoCSV,
    filterRows: filterRows,
    sortRows: sortRows,
    paginate: paginate,
    exportCSV: exportCSV,
    exportJSON: exportJSON,
    importJSON: importJSON,
    buildPDFReportData: buildPDFReportData,
    saveRun: saveRun,
    getHistory: getHistory,
    deleteRun: deleteRun,
    clearHistory: clearHistory,
    getCollections: getCollections,
    createCollection: createCollection,
    getCollection: getCollection,
    saveCollection: saveCollection,
    deleteCollection: deleteCollection,
    addToCollection: addToCollection,
    addKeywordsToCollection: addKeywordsToCollection,
    removeFromCollection: removeFromCollection,
    resolveCollectionRows: resolveCollectionRows,
    exportCollection: exportCollection,
    buildKeywordHandoff: buildKeywordHandoff,
    sendKeywordHandoff: sendKeywordHandoff
  };
})(typeof window !== 'undefined' ? window : globalThis);
