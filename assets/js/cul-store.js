/* ============================================================================
 * Creator Utility Lab — cul-store.js
 * Shared browser-storage library for the Multi-Channel Creator Workspace
 * (Phase 2, Feature #10) and any future feature page that needs to persist
 * user data on a $0 static site. Plain JavaScript, no dependencies, no
 * network calls, no analytics, no login, no API keys.
 *
 * STORAGE MODEL
 * - Primary store: IndexedDB (one database, one object store, one record
 *   per section). Chosen because localStorage caps at ~5 MiB, which is too
 *   small for scripts/transcripts and research libraries.
 * - Fallback: localStorage (one key per section) when IndexedDB is missing,
 *   blocked (some private-browsing modes) or throws on open.
 * - Last resort: an in-memory map, so the API never throws and the page
 *   keeps working (degraded) for the session; the page warns the user that
 *   nothing will survive a reload in that case.
 * - Browser storage is EVICTABLE (see phase2-zero-cost-verification.md
 *   §1.7: LRU eviction under storage pressure; Safari deletes script data
 *   after 7 days without interaction; private-mode data dies with the
 *   session). Treat storage as a cache, never the only copy: every page
 *   built on this library must offer JSON export / import (backup &
 *   restore) and say so on screen.
 *
 * KEY REGISTRY — every key this library touches (all prefixed `cul_`):
 *   IndexedDB: database `cul_workspace_db` (version 1), object store
 *     `cul_workspace`, record keys are the section names below.
 *   localStorage keys (also the fallback keys):
 *     cul_ws_channels      — Channels section (array of channel objects)
 *     cul_ws_calendar      — Content calendar slots (array)
 *     cul_ws_projects      — Production projects (array)
 *     cul_ws_research      — Research library items (array)
 *     cul_ws_competitors   — Competitor lists (array)
 *     cul_ws_scripts       — Scripts & transcripts (array)
 *     cul_ws_thumbnails    — Thumbnail asset records (array; see note)
 *     cul_ws_publishing    — Publishing records (array)
 *     cul_ws_settings      — Workspace settings object (active tab, month)
 *   New Prompt 2 (Phase 1) keys — localStorage only, never IndexedDB:
 *     cul_content_items    — Unified content-item records (§4a + amendments:
 *                            description, tags, time); see addContentItem
 *     cul_handoff          — Latest cross-tool handoff object (§4b); see
 *                            setHandoff / getHandoff / clearHandoff
 *   Thumbnail note: records store the local FILE NAME + notes only, by
 *   default. Image bytes are NEVER uploaded or stored, except a small
 *   data-URL preview (<= 200 KB) the user explicitly opts into per asset.
 *
 * API (all async methods return Promises; the sync helpers are pure):
 *   CULStore.SECTIONS        — section definitions (key, lsKey, label,
 *                              columns, required fields, enums)
 *   CULStore.BACKENDS        — 'indexeddb' | 'localstorage' | 'memory'
 *   CULStore.init()          — open IndexedDB (or fall back); resolves to
 *                              the backend in use: 'indexeddb' |
 *                              'localstorage' | 'memory'
 *   CULStore.getBackend()    — backend chosen by the last init() call
 *                              ('unknown' before init)
 *   CULStore.isIndexedDBAvailable() — boolean feature check (no side fx)
 *   CULStore.getSection(name)            — Promise<array> (copy, [] if none)
 *   CULStore.saveSection(name, rows)     — Promise<void>; validates rows
 *   CULStore.addItem(name, item)         — Promise<item> (id + createdAt
 *                                          stamped on)
 *   CULStore.updateItem(name, id, patch) — Promise<item|null>
 *   CULStore.deleteItem(name, id)        — Promise<boolean>
 *   CULStore.clearSection(name)          — Promise<void>
 *   CULStore.getAll()        — Promise<object> {sectionName: rows, ...,
 *                              contentItems: [...]} (Prompt 4: the backup
 *                              covers cul_content_items too)
 *   CULStore.saveAll(data)   — Promise<void>; validates every section
 *                              (and normalises contentItems when present)
 *   CULStore.exportJSON()    — Promise<string> pretty JSON of all data
 *                              plus {app, version, exportedAt}
 *   CULStore.importJSON(text) — Promise<{ok, data, errors}>; parses and
 *                              VALIDATES (unknown sections dropped,
 *                              invalid rows dropped and listed). Does NOT
 *                              write anything — the caller saves after the
 *                              user confirms the overwrite.
 *   CULStore.validateItem(name, item) — string[] of problems (empty = ok)
 *   CULStore.validateBackup(data)     — {data, errors} cleaned copy
 *   CULStore.exportCSV(name, rows)    — string (UTF-8 BOM + header + rows,
 *                              RFC 4180; the BOM is what lets Excel on
 *                              Windows read non-ASCII channel names
 *                              correctly — final completion, §M item 10.
 *                              parseCSV strips it on re-import.)
 *   CULStore.toCSV(rows, columns)     — string; columns = [{key, label}]
 *                              (raw builder, no BOM — exportCSV adds it)
 *   CULStore.parseCSV(text)           — array of objects (first row =
 *                              header; quoted fields, embedded commas and
 *                              newlines handled)
 *   CULStore.csvEscape(value)         — string, quoted when needed
 *   CULStore.mean(numbers) / CULStore.median(numbers) — number|null
 *                              (non-finite values ignored)
 *   CULStore.newId(prefix)            — 'ch_' + base36 time + random
 *   CULStore.todayISO()               — 'YYYY-MM-DD' in local time
 *   CULStore.addDays(iso, n)          — 'YYYY-MM-DD' or '' if invalid
 *   CULStore.daysUntil(iso)           — whole days from today (neg = past)
 *   CULStore.isValidDate(iso)         — strict YYYY-MM-DD check
 *   CULStore.formatDate(iso)          — '12 Dec 2026' or the input back
 *   CULStore.monthKey(iso)            — 'YYYY-MM'
 *   CULStore.storageEstimate()        — Promise<{quota, usage, percent,
 *                              persistent}|null> via
 *                              navigator.storage.estimate(); null when
 *                              unsupported
 *   CULStore.requestPersistence()     — Promise<boolean> via
 *                              navigator.storage.persist(); false when
 *                              unsupported/declined
 *   CULStore.wordCount(text)          — number of whitespace-separated
 *                              words (scripts/transcripts)
 *   CULStore.VERSION                  — backup-format version (1)
 *   CULStore.addContentItem(item)    — sync; validates/normalises into the
 *                              §4a content-item model (+ description, tags,
 *                              time), dedups by title (case-insensitive,
 *                              trimmed) + date, returns the stored item or
 *                              null on bad input (never throws)
 *   CULStore.getContentItems()       — sync; array ([] if absent/corrupt)
 *   CULStore.updateContentItem(id, patch) — sync; merged item or null
 *   CULStore.getContentItemByScriptDraftId(id) — sync; item or null
 *     (Prompt 3: one content item per script draft — re-sends update it)
 *   CULStore.getContentItemBySourceRef(ref) — sync; item or null
 *     (Prompt 4 F6: one content item per source reference, e.g. a
 *     Shorts Planner segment id — re-sends update it, never duplicate)
 *   CULStore.deleteContentItem(id) — sync; boolean (Prompt 3)
 *   CULStore.setHandoff(kind, payload, sourceLabel, target[, source])
 *                              — sync; writes the §4b cul_handoff object,
 *                              returns it or null (never throws)
 *   CULStore.getHandoff()            — sync; handoff object or null
 *   CULStore.clearHandoff()          — sync; removes the cul_handoff key
 *   CULStore.HANDOFF_KINDS           — supported handoff kinds (§4b plus
 *                              'keywords-to-script'); unknown kinds are
 *                              still stored (with a warning)
 *
 * ERROR POLICY: storage failures never throw out of the public async API
 * (except importJSON on malformed JSON, which rejects with a plain Error
 * so the caller can show the message). A failed write falls back to the
 * next backend and the page is told via CULStore.getBackend().
 * ========================================================================== */
(function (global) {
  'use strict';

  var VERSION = 1;
  var DB_NAME = 'cul_workspace_db';
  var DB_VERSION = 1;
  var STORE_NAME = 'cul_workspace';
  var LS_PREFIX = 'cul_';

  /* ---- Section definitions: the single source of truth for the registry.
   * columns: [{key, label}] used for CSV export (in this order).
   * required: fields that must be non-empty. enums: allowed values. ---- */
  var SECTIONS = {
    channels: {
      label: 'Channels', lsKey: 'cul_ws_channels',
      columns: [
        { key: 'name', label: 'Name' }, { key: 'handle', label: 'Handle' },
        { key: 'niche', label: 'Niche' }, { key: 'subs', label: 'Subscribers' },
        { key: 'notes', label: 'Notes' }
      ],
      required: ['name'], enums: {}, numbers: ['subs']
    },
    calendar: {
      label: 'Content calendar', lsKey: 'cul_ws_calendar',
      columns: [
        { key: 'date', label: 'Date' }, { key: 'title', label: 'Title' },
        { key: 'channel', label: 'Channel' }, { key: 'status', label: 'Status' },
        { key: 'notes', label: 'Notes' }
      ],
      required: ['date', 'title'],
      enums: { status: ['idea', 'planned', 'filmed', 'edited', 'scheduled', 'published'] },
      dates: ['date']
    },
    projects: {
      label: 'Production projects', lsKey: 'cul_ws_projects',
      columns: [
        { key: 'title', label: 'Title' }, { key: 'stage', label: 'Stage' },
        { key: 'due', label: 'Due date' }, { key: 'channel', label: 'Channel' },
        { key: 'notes', label: 'Notes' }
      ],
      required: ['title'],
      enums: { stage: ['idea', 'script', 'filmed', 'edited', 'published'] },
      dates: ['due']
    },
    research: {
      label: 'Research library', lsKey: 'cul_ws_research',
      columns: [
        { key: 'title', label: 'Title' }, { key: 'url', label: 'URL' },
        { key: 'type', label: 'Type' }, { key: 'folder', label: 'Folder' },
        { key: 'notes', label: 'Notes' }
      ],
      required: ['title'],
      enums: { type: ['video', 'article', 'tool', 'other'] },
      urls: ['url']
    },
    competitors: {
      label: 'Competitor lists', lsKey: 'cul_ws_competitors',
      columns: [
        { key: 'name', label: 'Name' }, { key: 'handle', label: 'Handle' },
        { key: 'niche', label: 'Niche' }, { key: 'notes', label: 'Notes' }
      ],
      required: ['name'], enums: {}
    },
    scripts: {
      label: 'Scripts & transcripts', lsKey: 'cul_ws_scripts',
      columns: [
        { key: 'title', label: 'Title' }, { key: 'project', label: 'Project' },
        { key: 'kind', label: 'Kind' }, { key: 'words', label: 'Words' },
        { key: 'notes', label: 'Notes' }
      ],
      required: ['title', 'text'],
      enums: { kind: ['script', 'transcript', 'notes'] }
    },
    thumbnails: {
      label: 'Thumbnail assets', lsKey: 'cul_ws_thumbnails',
      columns: [
        { key: 'name', label: 'File name' }, { key: 'size', label: 'Size (bytes)' },
        { key: 'project', label: 'Project' }, { key: 'notes', label: 'Notes' }
      ],
      required: ['name'], enums: {}, numbers: ['size']
    },
    publishing: {
      label: 'Publishing records', lsKey: 'cul_ws_publishing',
      columns: [
        { key: 'title', label: 'Video title' }, { key: 'channel', label: 'Channel' },
        { key: 'date', label: 'Publish date' }, { key: 'url', label: 'URL' },
        { key: 'status', label: 'Status' }, { key: 'notes', label: 'Notes' }
      ],
      required: ['title'],
      enums: { status: ['draft', 'scheduled', 'published'] },
      dates: ['date'], urls: ['url']
    }
  };
  var SECTION_NAMES = Object.keys(SECTIONS);
  var SETTINGS_KEY = 'cul_ws_settings';

  /* ---- Prompt 2 (§4a/§4b): content items + handoff (localStorage only) --
   * These two keys are deliberately NOT IndexedDB-backed: they are small,
   * cross-page handoff records, and every other Prompt 2 page reads them
   * synchronously from localStorage with the same in-memory fallback used
   * elsewhere in this file. Nothing here changes any existing key/shape. */
  var CONTENT_ITEMS_KEY = 'cul_content_items';
  var HANDOFF_KEY = 'cul_handoff';
  var HANDOFF_KINDS = [
    'keywords-to-planner', 'keywords-to-calendar', 'keywords-to-script',
    'chapters-to-script', 'chapters-to-formatter', 'clips-to-script',
    'outlier-to-radar', 'agent-to-workspace', 'transcript-to-description'
  ];
  var CONTENT_ITEM_STATUSES = ['idea', 'planned', 'scripted', 'filmed', 'edited', 'scheduled', 'published'];
  var CONTENT_ITEM_KINDS = ['video', 'short', 'post', 'article', 'script'];

  function asString(v, fallback) {
    if (v === undefined || v === null) return fallback;
    return String(v);
  }
  function asStringArray(v) {
    if (!Array.isArray(v)) return [];
    var out = [];
    v.forEach(function (x) {
      if (x === undefined || x === null) return;
      var s = String(x).trim();
      if (s) out.push(s);
    });
    return out;
  }
  function asTime(v) {
    if (typeof v !== 'string') return null;
    var t = v.trim();
    if (!t) return null;
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : null;
  }
  /* localStorage read/write for the Prompt 2 keys with the in-memory
   * fallback (memoryStore, keyed by the localStorage key — same map the
   * section fallback uses). Corrupt JSON falls back to the default and
   * never throws. */
  /* Prompt 4 (mid-session quota gap): memoryStore holds exactly the keys
   * whose last write localStorage failed to take (see lsRawSet / lsSet),
   * so it is consulted FIRST — localStorage still returns the OLD value
   * for such a key, and consulting it first would silently drop the
   * newest write. A successful write clears the fallback entry (see
   * lsSet), so normal operation never touches memoryStore. */
  function lsRawGet(key) {
    if (Object.prototype.hasOwnProperty.call(memoryStore, key)) {
      return { found: true, value: memoryStore[key] };
    }
    if (lsAvailable()) {
      try {
        var raw = global.localStorage.getItem(key);
        if (raw === null) return { found: false, value: null };
        return { found: true, value: JSON.parse(raw) };
      } catch (e) { return { found: true, value: null, corrupt: true }; }
    }
    return { found: false, value: null };
  }
  function lsRawSet(key, value) {
    if (lsAvailable()) {
      try { lsSet(key, value); return; }
      catch (e) { /* fall through to the in-memory copy */ }
    }
    memoryStore[key] = value;
  }
  function lsRawRemove(key) {
    if (lsAvailable()) {
      try { global.localStorage.removeItem(key); } catch (e) { /* ignore */ }
    }
    if (Object.prototype.hasOwnProperty.call(memoryStore, key)) delete memoryStore[key];
  }
  /* Normalise a raw object into the §4a content-item model (+ the three
   * amended fields: description, tags, time). Returns null when the input
   * has no usable title. `now` is the ISO timestamp to stamp with. */
  function normalizeContentItem(item, now) {
    if (!isPlainObject(item)) return null;
    var title = asString(item.title, '').trim();
    if (!title) return null;
    var date = null;
    if (item.date !== undefined && item.date !== null && String(item.date).trim() !== '') {
      date = isValidDate(String(item.date).trim()) ? String(item.date).trim() : null;
    }
    var status = asString(item.status, 'idea').trim();
    if (CONTENT_ITEM_STATUSES.indexOf(status) === -1) status = 'idea';
    var kind = asString(item.kind, 'video').trim();
    if (CONTENT_ITEM_KINDS.indexOf(kind) === -1) kind = 'video';
    return {
      id: (typeof item.id === 'string' && item.id.trim() !== '')
        ? item.id.trim()
        : 'ci_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      title: title,
      date: date,
      channel: asString(item.channel, '').trim(),
      status: status,
      kind: kind,
      project: asString(item.project, '').trim(),
      keywords: asStringArray(item.keywords),
      scriptDraftId: (typeof item.scriptDraftId === 'string' && item.scriptDraftId.trim() !== '')
        ? item.scriptDraftId.trim() : null,
      /* Prompt 4 F6: sourceRef is an optional caller-supplied stable
       * reference (e.g. 'shorts-planner:seg_abc') for idempotent
       * re-sends from tools that have no script draft — addContentItem
       * dedups on it first, exactly like scriptDraftId. It is carried
       * verbatim, never displayed as a title, and never used to merge
       * two genuinely different items (different refs stay separate). */
      sourceRef: (typeof item.sourceRef === 'string' && item.sourceRef.trim() !== '')
        ? item.sourceRef.trim().slice(0, 200) : null,
      thumbnailRef: (typeof item.thumbnailRef === 'string' && item.thumbnailRef.trim() !== '')
        ? item.thumbnailRef.trim() : null,
      source: asString(item.source, 'manual').trim() || 'manual',
      sourceDate: (typeof item.sourceDate === 'string' && isValidDate(item.sourceDate.trim()))
        ? item.sourceDate.trim() : todayISO(),
      notes: asString(item.notes, ''),
      description: asString(item.description, ''),
      tags: asStringArray(item.tags),
      time: asTime(item.time),
      createdAt: (typeof item.createdAt === 'string' && item.createdAt.trim() !== '') ? item.createdAt : now,
      updatedAt: (typeof item.updatedAt === 'string' && item.updatedAt.trim() !== '') ? item.updatedAt : now
    };
  }
  function readContentItems() {
    try {
      var res = lsRawGet(CONTENT_ITEMS_KEY);
      return Array.isArray(res.value) ? res.value.slice() : [];
    } catch (e) { return []; }
  }
  function writeContentItems(list) {
    try { lsRawSet(CONTENT_ITEMS_KEY, list); } catch (e) { /* never throw */ }
  }
  function addContentItem(item) {
    try {
      var now = new Date().toISOString();
      var normalized = normalizeContentItem(item, now);
      if (!normalized) {
        if (typeof console !== 'undefined' && console.warn) console.warn('CULStore.addContentItem: item needs a non-empty title — ignored.');
        return null;
      }
      var list = readContentItems();
      var dedupKey = normalized.title.toLowerCase();
      var existingIdx = -1;
      /* Prompt 3 (Q2 — idempotency): one content item per script draft.
       * A re-send of the same draft (e.g. first undated, then dated, or a
       * double-click / retry / refresh) updates the SAME item in place
       * instead of creating a second row. This check runs before the
       * title+date check, so changing the date never duplicates the item.
       * Intentional duplication is still possible: the Workspace
       * content-items list has a "Duplicate" button that copies an item
       * with a fresh id and NO scriptDraftId, so the copy is a genuinely
       * new item. */
      if (normalized.scriptDraftId) {
        list.forEach(function (r, i) {
          if (r && r.scriptDraftId === normalized.scriptDraftId) existingIdx = i;
        });
      }
      /* Prompt 4 F6: same idea, for senders that carry no script draft
       * (the Shorts Planner sends by segment id). A re-send of the same
       * segment updates the same item — sending twice is one item. */
      if (existingIdx === -1 && normalized.sourceRef) {
        list.forEach(function (r, i) {
          if (r && r.sourceRef === normalized.sourceRef) existingIdx = i;
        });
      }
      if (existingIdx === -1) {
        list.forEach(function (r, i) {
          if (r && typeof r.title === 'string' && r.title.trim().toLowerCase() === dedupKey && (r.date || null) === (normalized.date || null)) existingIdx = i;
        });
      }
      if (existingIdx !== -1) {
        /* Dedup (§4a): same title (case-insensitive, trimmed) + same date
         * → update the existing item instead of duplicating. Only fields
         * present on the caller's object are merged in, so a partial
         * re-add cannot blank out fields the caller did not send; id and
         * createdAt are always preserved. */
        var existing = list[existingIdx];
        var merged = {};
        Object.keys(existing).forEach(function (k) { merged[k] = existing[k]; });
        Object.keys(item).forEach(function (k) {
          if (k === 'id' || k === 'createdAt' || k === 'updatedAt') return;
          if (k in normalized) merged[k] = normalized[k];
        });
        merged.updatedAt = now;
        list[existingIdx] = merged;
        writeContentItems(list);
        return merged;
      }
      normalized.createdAt = now;
      normalized.updatedAt = now;
      list.push(normalized);
      writeContentItems(list);
      return normalized;
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('CULStore.addContentItem failed: ' + (e && e.message));
      return null;
    }
  }
  function getContentItems() {
    try { return readContentItems(); }
    catch (e) { return []; }
  }
  function updateContentItem(id, patch) {
    try {
      if (typeof id !== 'string' || !id) return null;
      if (!isPlainObject(patch)) return null;
      var list = readContentItems();
      var idx = -1;
      list.forEach(function (r, i) { if (r && r.id === id) idx = i; });
      if (idx === -1) return null;
      var candidate = {};
      Object.keys(list[idx]).forEach(function (k) { candidate[k] = list[idx][k]; });
      Object.keys(patch).forEach(function (k) { candidate[k] = patch[k]; });
      var now = new Date().toISOString();
      var normalized = normalizeContentItem(candidate, list[idx].createdAt || now);
      if (!normalized) return null;
      normalized.id = list[idx].id;
      normalized.createdAt = list[idx].createdAt || now;
      normalized.updatedAt = now;
      list[idx] = normalized;
      writeContentItems(list);
      return normalized;
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('CULStore.updateContentItem failed: ' + (e && e.message));
      return null;
    }
  }
  function getContentItemByScriptDraftId(scriptDraftId) {
    try {
      if (typeof scriptDraftId !== 'string' || !scriptDraftId) return null;
      var list = readContentItems();
      var found = null;
      list.forEach(function (r) { if (r && r.scriptDraftId === scriptDraftId) found = r; });
      return found;
    } catch (e) { return null; }
  }
  function getContentItemBySourceRef(sourceRef) {
    try {
      if (typeof sourceRef !== 'string' || !sourceRef) return null;
      var list = readContentItems();
      var found = null;
      list.forEach(function (r) { if (r && r.sourceRef === sourceRef) found = r; });
      return found;
    } catch (e) { return null; }
  }
  function deleteContentItem(id) {
    try {
      if (typeof id !== 'string' || !id) return false;
      var list = readContentItems();
      var kept = list.filter(function (r) { return !(r && r.id === id); });
      if (kept.length === list.length) return false;
      writeContentItems(kept);
      return true;
    } catch (e) { return false; }
  }
  /* Handoff (§4b). `source` is an optional 5th argument (a page path);
   * when omitted it is derived from location.pathname when available. */
  function setHandoff(kind, payload, sourceLabel, target, source) {
    try {
      if (typeof kind !== 'string' || !kind.trim()) {
        if (typeof console !== 'undefined' && console.warn) console.warn('CULStore.setHandoff: a non-empty kind is required — handoff not stored.');
        return null;
      }
      if (HANDOFF_KINDS.indexOf(kind) === -1) {
        if (typeof console !== 'undefined' && console.warn) console.warn('CULStore.setHandoff: unknown handoff kind "' + kind + '" — storing it anyway (forward-compatible).');
      }
      var derivedSource = '';
      if (typeof source === 'string' && source.trim() !== '') derivedSource = source.trim();
      else {
        try {
          if (global.location && global.location.pathname) derivedSource = String(global.location.pathname);
        } catch (e) { derivedSource = ''; }
      }
      var handoff = {
        kind: kind,
        payload: isPlainObject(payload) ? payload : {},
        source: derivedSource,
        sourceLabel: asString(sourceLabel, ''),
        sourceDate: todayISO(),
        createdAt: new Date().toISOString(),
        target: asString(target, '')
      };
      lsRawSet(HANDOFF_KEY, handoff);
      return handoff;
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('CULStore.setHandoff failed: ' + (e && e.message));
      return null;
    }
  }
  function getHandoff() {
    try {
      var res = lsRawGet(HANDOFF_KEY);
      return isPlainObject(res.value) ? res.value : null;
    } catch (e) { return null; }
  }
  function clearHandoff() {
    try { lsRawRemove(HANDOFF_KEY); } catch (e) { /* never throw */ }
  }

  /* ---- Backend state --------------------------------------------------- */
  var backend = 'unknown';           /* 'indexeddb' | 'localstorage' | 'memory' */
  var dbPromise = null;              /* in-flight / resolved IDB open */
  var memoryStore = {};              /* last-resort in-memory copy */
  var lsUsable = null;               /* cached localStorage probe result */

  function isIndexedDBAvailable() {
    try { return !!(global.indexedDB && global.IDBKeyRange); } catch (e) { return false; }
  }
  function lsAvailable() {
    if (lsUsable !== null) return lsUsable;
    try {
      var k = '__cul_probe__';
      global.localStorage.setItem(k, '1');
      global.localStorage.removeItem(k);
      lsUsable = true;
    } catch (e) { lsUsable = false; }
    return lsUsable;
  }

  /* Open IndexedDB once; resolve null (not throw) when unavailable so the
   * caller can fall back. A fresh open is retried after a failure only if
   * init() is called again. */
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      if (!isIndexedDBAvailable()) { resolve(null); return; }
      var req;
      try { req = global.indexedDB.open(DB_NAME, DB_VERSION); }
      catch (e) { resolve(null); return; }
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, 3000);
      req.onupgradeneeded = function () {
        try { if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME); } catch (e) { /* fall through */ }
      };
      req.onsuccess = function () { if (!done) { done = true; clearTimeout(timer); resolve(req.result); } };
      req.onerror = function () { if (!done) { done = true; clearTimeout(timer); resolve(null); } };
      req.onblocked = function () { if (!done) { done = true; clearTimeout(timer); resolve(null); } };
    });
    return dbPromise;
  }

  function idbGet(db, key) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(STORE_NAME, 'readonly');
        var req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = function () { resolve(req.result === undefined ? null : req.result); };
        req.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
  }
  function idbPut(db, key, value) {
    return new Promise(function (resolve, reject) {
      try {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        var req = tx.objectStore(STORE_NAME).put(value, key);
        req.onsuccess = function () { resolve(); };
        req.onerror = function () { reject(new Error('IndexedDB write failed')); };
        tx.onerror = function () { reject(new Error('IndexedDB write failed')); };
      } catch (e) { reject(e); }
    });
  }

  function lsGet(key) {
    /* Same quota-gap coherence as lsRawGet: a key whose last write failed
     * lives in memoryStore, and localStorage still holds the old value. */
    if (Object.prototype.hasOwnProperty.call(memoryStore, key)) return memoryStore[key];
    try {
      var raw = global.localStorage.getItem(key);
      return raw === null ? null : JSON.parse(raw);
    } catch (e) { return null; }
  }
  function lsSet(key, value) {
    global.localStorage.setItem(key, JSON.stringify(value));
    /* The write landed: localStorage is authoritative again, so drop any
     * fallback copy of this key (otherwise a later read would prefer the
     * stale in-memory value over the fresh stored one). */
    if (Object.prototype.hasOwnProperty.call(memoryStore, key)) delete memoryStore[key];
  }

  /* ---- Validation ------------------------------------------------------- */
  function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isValidURL(s) {
    if (!s) return true; /* empty is allowed; required-ness is separate */
    try { var u = new URL(String(s)); return u.protocol === 'http:' || u.protocol === 'https:'; }
    catch (e) { return false; }
  }
  function validateItem(name, item) {
    var def = SECTIONS[name];
    var errors = [];
    if (!def) return ['Unknown section: ' + name];
    if (!isPlainObject(item)) return ['Item must be an object'];
    (def.required || []).forEach(function (f) {
      if (item[f] === undefined || item[f] === null || String(item[f]).trim() === '') errors.push('Missing required field: ' + f);
    });
    Object.keys(def.enums || {}).forEach(function (f) {
      if (item[f] !== undefined && item[f] !== '' && def.enums[f].indexOf(item[f]) === -1) {
        errors.push('Invalid ' + f + ': ' + item[f] + ' (allowed: ' + def.enums[f].join(', ') + ')');
      }
    });
    (def.numbers || []).forEach(function (f) {
      if (item[f] !== undefined && item[f] !== '' && item[f] !== null) {
        var n = Number(item[f]);
        if (!isFinite(n) || n < 0) errors.push('Invalid ' + f + ': must be a number of 0 or more');
      }
    });
    (def.dates || []).forEach(function (f) {
      if (item[f] !== undefined && item[f] !== '' && item[f] !== null && !isValidDate(item[f])) {
        errors.push('Invalid ' + f + ': use YYYY-MM-DD');
      }
    });
    (def.urls || []).forEach(function (f) {
      if (item[f] && !isValidURL(item[f])) errors.push('Invalid ' + f + ': must start with http:// or https://');
    });
    /* Thumbnails: a stored preview must be a small data URL, never a remote URL. */
    if (name === 'thumbnails' && item.preview) {
      if (typeof item.preview !== 'string' || item.preview.indexOf('data:image/') !== 0) errors.push('Thumbnail preview must be a data:image/... URL');
      else if (item.preview.length > 270000) errors.push('Thumbnail preview is too large (over ~200 KB) — store the file name only');
    }
    if (name === 'scripts' && item.text !== undefined && typeof item.text !== 'string') errors.push('Script text must be text');
    return errors;
  }
  /* Clean a whole backup object: keep valid rows, drop the rest, list why. */
  function validateBackup(data) {
    var errors = [];
    var clean = {};
    if (!isPlainObject(data)) return { data: null, errors: ['Backup must be a JSON object'] };
    if (data.app && data.app !== 'creator-utility-lab-workspace') errors.push('Backup is not a Creator Utility Lab workspace file (app field differs)');
    SECTION_NAMES.forEach(function (name) {
      var rows = data[name];
      clean[name] = [];
      if (rows === undefined) return; /* missing section = empty, not an error */
      if (!Array.isArray(rows)) { errors.push('Section "' + name + '" is not a list — skipped'); return; }
      rows.forEach(function (row, i) {
        var problems = validateItem(name, row);
        if (problems.length) errors.push('Section "' + name + '" row ' + (i + 1) + ': ' + problems.join('; '));
        else clean[name].push(row);
      });
    });
    Object.keys(data).forEach(function (k) {
      if (k !== 'app' && k !== 'version' && k !== 'exportedAt' && k !== 'contentItems' && SECTION_NAMES.indexOf(k) === -1) {
        errors.push('Unknown section "' + k + '" ignored');
      }
    });
    /* Prompt 4: content items are NOT a SECTIONS entry (they live on the
     * sync localStorage path, not the async section path), but they ARE
     * part of the workspace backup. Normalise each row with the same
     * model the live store uses; keep valid rows, drop the rest with an
     * error — the same keep-valid/drop-invalid contract as the sections. */
    if (data.contentItems !== undefined) {
      clean.contentItems = [];
      if (!Array.isArray(data.contentItems)) { errors.push('Section "contentItems" is not a list — skipped'); }
      else data.contentItems.forEach(function (row, i) {
        var item = normalizeContentItem(row, new Date().toISOString());
        if (!item) errors.push('Section "contentItems" row ' + (i + 1) + ': item needs a non-empty title');
        else clean.contentItems.push(item);
      });
    }
    return { data: clean, errors: errors };
  }

  /* ---- Core read/write (backend-agnostic) ------------------------------- */
  function readRaw(name) {
    var def = SECTIONS[name];
    if (!def) return Promise.resolve(null);
    if (backend === 'indexeddb') {
      return openDB().then(function (db) {
        if (!db) return lsAvailable() ? lsGet(def.lsKey) : (memoryStore[def.lsKey] || null);
        return idbGet(db, name);
      });
    }
    if (backend === 'localstorage') return Promise.resolve(lsAvailable() ? lsGet(def.lsKey) : (memoryStore[def.lsKey] || null));
    return Promise.resolve(memoryStore[def.lsKey] || null);
  }
  function writeRaw(name, value) {
    var def = SECTIONS[name];
    if (!def) return Promise.resolve();
    if (backend === 'indexeddb') {
      return openDB().then(function (db) {
        if (!db) { backend = lsAvailable() ? 'localstorage' : 'memory'; return writeRaw(name, value); }
        return idbPut(db, name, value).catch(function () {
          /* Quota/full or blocked write: keep the data in localStorage so
           * the session is not lost, and remember the downgrade. */
          backend = lsAvailable() ? 'localstorage' : 'memory';
          return writeRaw(name, value);
        });
      });
    }
    if (backend === 'localstorage') {
      try { lsSet(def.lsKey, value); } catch (e) { backend = 'memory'; memoryStore[def.lsKey] = value; }
      return Promise.resolve();
    }
    memoryStore[def.lsKey] = value;
    return Promise.resolve();
  }

  /* ---- Public API -------------------------------------------------------- */
  function init() {
    return openDB().then(function (db) {
      if (db) { backend = 'indexeddb'; return backend; }
      backend = lsAvailable() ? 'localstorage' : 'memory';
      return backend;
    });
  }
  function getBackend() { return backend; }

  function getSection(name) {
    if (!SECTIONS[name]) return Promise.reject(new Error('Unknown section: ' + name));
    return readRaw(name).then(function (v) {
      return Array.isArray(v) ? v.slice() : [];
    });
  }
  function saveSection(name, rows) {
    if (!SECTIONS[name]) return Promise.reject(new Error('Unknown section: ' + name));
    if (!Array.isArray(rows)) return Promise.reject(new Error('Rows must be an array'));
    return writeRaw(name, rows.slice());
  }
  function addItem(name, item) {
    if (!SECTIONS[name]) return Promise.reject(new Error('Unknown section: ' + name));
    var stamped = {};
    Object.keys(item || {}).forEach(function (k) { stamped[k] = item[k]; });
    if (!stamped.id) stamped.id = newId(name.slice(0, 2));
    stamped.createdAt = stamped.createdAt || new Date().toISOString();
    var problems = validateItem(name, stamped);
    if (problems.length) return Promise.reject(new Error(problems.join('; ')));
    return getSection(name).then(function (rows) {
      rows.push(stamped);
      return saveSection(name, rows).then(function () { return stamped; });
    });
  }
  function updateItem(name, id, patch) {
    return getSection(name).then(function (rows) {
      var idx = -1;
      rows.forEach(function (r, i) { if (r.id === id) idx = i; });
      if (idx === -1) return null;
      var next = {};
      Object.keys(rows[idx]).forEach(function (k) { next[k] = rows[idx][k]; });
      Object.keys(patch || {}).forEach(function (k) { next[k] = patch[k]; });
      next.updatedAt = new Date().toISOString();
      var problems = validateItem(name, next);
      if (problems.length) throw new Error(problems.join('; '));
      rows[idx] = next;
      return saveSection(name, rows).then(function () { return next; });
    });
  }
  function deleteItem(name, id) {
    return getSection(name).then(function (rows) {
      var kept = rows.filter(function (r) { return r.id !== id; });
      if (kept.length === rows.length) return false;
      return saveSection(name, kept).then(function () { return true; });
    });
  }
  function clearSection(name) { return saveSection(name, []); }

  function getAll() {
    var out = {};
    var chain = Promise.resolve();
    SECTION_NAMES.forEach(function (name) {
      chain = chain.then(function () { return getSection(name).then(function (rows) { out[name] = rows; }); });
    });
    return chain.then(function () {
      /* Prompt 4: the backup covers content items too (same sync store
       * the Content items tab reads). */
      out.contentItems = readContentItems();
      return out;
    });
  }
  function saveAll(data) {
    if (!isPlainObject(data)) return Promise.reject(new Error('Data must be an object'));
    var chain = Promise.resolve();
    SECTION_NAMES.forEach(function (name) {
      chain = chain.then(function () {
        if (data[name] !== undefined) return saveSection(name, data[name]);
      });
    });
    chain = chain.then(function () {
      /* Prompt 4: restore content items wholesale (same replace semantics
       * as the sections, so restoring twice never duplicates). Absent
       * means "leave the current items alone", exactly like a section. */
      if (data.contentItems !== undefined) {
        if (!Array.isArray(data.contentItems)) throw new Error('Rows must be an array');
        writeContentItems(data.contentItems.slice());
      }
    });
    return chain;
  }
  function exportJSON() {
    return getAll().then(function (all) {
      all.app = 'creator-utility-lab-workspace';
      all.version = VERSION;
      all.exportedAt = new Date().toISOString();
      return JSON.stringify(all, null, 2);
    });
  }
  /* Parses + validates only. Never writes. Caller saves after user confirms. */
  function importJSON(text) {
    return new Promise(function (resolve, reject) {
      var parsed;
      try { parsed = JSON.parse(text); }
      catch (e) { reject(new Error('Not valid JSON: ' + e.message)); return; }
      var result = validateBackup(parsed);
      if (!result.data) { reject(new Error(result.errors.join('; '))); return; }
      resolve({ ok: result.errors.length === 0, data: result.data, errors: result.errors });
    });
  }

  /* ---- CSV helpers (RFC 4180: quote when a field holds , " or newline) --- */
  /* CSV formula-injection defence (OWASP): a field starting with =, +, -,
   * @, a tab or a carriage return — or whitespace followed by one of those —
   * would run as a formula when the CSV is opened in Excel/Sheets. Prefixing
   * a single quote forces spreadsheet apps to treat it as text (the quote is
   * a text marker, not shown as part of the value). Numeric values pass
   * through unchanged: a negative number is data, not a formula. */
  function csvEscape(value) {
    if (typeof value === 'number' && isFinite(value)) return String(value);
    var s = value === undefined || value === null ? '' : String(value);
    if (/^[ \t\r]*[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function toCSV(rows, columns) {
    var lines = [columns.map(function (c) { return csvEscape(c.label); }).join(',')];
    (rows || []).forEach(function (row) {
      lines.push(columns.map(function (c) {
        var v = row[c.key];
        if (c.key === 'words' && v === undefined && typeof row.text === 'string') v = wordCount(row.text);
        return csvEscape(v);
      }).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }
  function exportCSV(name, rows) {
    var def = SECTIONS[name];
    if (!def) throw new Error('Unknown section: ' + name);
    /* Final completion (§M item 10): UTF-8 BOM, like every other CSV
     * download on the site. This was the one CSV export without it —
     * LibreOffice read its UTF-8 fine, but Excel on Windows may
     * misrender non-ASCII channel names without a BOM. The BOM is
     * prepended here (not in toCSV, which stays a raw builder) so all
     * Workspace section downloads (channels, thumbnails, …) get it.
     * Formula-injection defence is untouched (csvEscape) and the
     * site's own parser strips the BOM on re-import (headers are
     * trimmed, and String.trim removes U+FEFF). */
    return '\uFEFF' + toCSV(rows || [], def.columns);
  }
  /* Minimal CSV parser: header row -> object keys; handles quoted fields,
   * embedded commas, doubled quotes and newlines inside quotes. */
  function parseCSV(text) {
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
      headers.forEach(function (h, j) { obj[h] = rows[i][j] === undefined ? '' : rows[i][j]; });
      out.push(obj);
    }
    return out;
  }

  /* ---- Numbers ------------------------------------------------------------ */
  function finiteNumbers(values) {
    return (values || []).map(Number).filter(function (n) { return isFinite(n); });
  }
  function mean(values) {
    var nums = finiteNumbers(values);
    if (!nums.length) return null;
    return nums.reduce(function (a, b) { return a + b; }, 0) / nums.length;
  }
  function median(values) {
    var nums = finiteNumbers(values).sort(function (a, b) { return a - b; });
    if (!nums.length) return null;
    var mid = Math.floor(nums.length / 2);
    return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  }

  /* ---- Dates (local time; strict YYYY-MM-DD) ------------------------------ */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isValidDate(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    var d = new Date(iso + 'T12:00:00');
    return !isNaN(d) && d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) === iso;
  }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function addDays(iso, n) {
    if (!isValidDate(iso)) return '';
    var d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() + Number(n));
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function daysUntil(iso) {
    if (!isValidDate(iso)) return null;
    var today = new Date(todayISO() + 'T12:00:00');
    var target = new Date(iso + 'T12:00:00');
    return Math.round((target - today) / 86400000);
  }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function formatDate(iso) {
    if (!isValidDate(iso)) return iso || '';
    var d = new Date(iso + 'T12:00:00');
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }
  function monthKey(iso) { return isValidDate(iso) ? iso.slice(0, 7) : ''; }

  /* ---- Misc helpers -------------------------------------------------------- */
  function newId(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function wordCount(text) {
    if (!text) return 0;
    var words = String(text).trim().split(/\s+/).filter(function (w) { return w.length > 0; });
    return String(text).trim() === '' ? 0 : words.length;
  }
  function storageEstimate() {
    if (!global.navigator || !global.navigator.storage || typeof global.navigator.storage.estimate !== 'function') {
      return Promise.resolve(null);
    }
    return global.navigator.storage.estimate().then(function (e) {
      var quota = e.quota || 0, usage = e.usage || 0;
      return {
        quota: quota, usage: usage,
        percent: quota > 0 ? Math.round((usage / quota) * 1000) / 10 : 0,
        persistent: !!e.persistent
      };
    }).catch(function () { return null; });
  }
  function requestPersistence() {
    if (!global.navigator || !global.navigator.storage || typeof global.navigator.storage.persist !== 'function') {
      return Promise.resolve(false);
    }
    return global.navigator.storage.persist().then(function (v) { return !!v; }).catch(function () { return false; });
  }
  function getSettings() {
    if (backend === 'localstorage' && lsAvailable()) return lsGet(SETTINGS_KEY) || {};
    return memoryStore[SETTINGS_KEY] || {};
  }
  function saveSettings(obj) {
    if (backend === 'localstorage' && lsAvailable()) { try { lsSet(SETTINGS_KEY, obj); } catch (e) { memoryStore[SETTINGS_KEY] = obj; } }
    else memoryStore[SETTINGS_KEY] = obj;
  }

  global.CULStore = {
    VERSION: VERSION, DB_NAME: DB_NAME, DB_VERSION: DB_VERSION,
    STORE_NAME: STORE_NAME, LS_PREFIX: LS_PREFIX, SETTINGS_KEY: SETTINGS_KEY,
    SECTIONS: SECTIONS, SECTION_NAMES: SECTION_NAMES,
    init: init, getBackend: getBackend,
    isIndexedDBAvailable: isIndexedDBAvailable,
    getSection: getSection, saveSection: saveSection,
    addItem: addItem, updateItem: updateItem, deleteItem: deleteItem,
    clearSection: clearSection, getAll: getAll, saveAll: saveAll,
    exportJSON: exportJSON, importJSON: importJSON,
    validateItem: validateItem, validateBackup: validateBackup,
    exportCSV: exportCSV, toCSV: toCSV, parseCSV: parseCSV, csvEscape: csvEscape,
    mean: mean, median: median,
    newId: newId, todayISO: todayISO, addDays: addDays,
    daysUntil: daysUntil, isValidDate: isValidDate,
    formatDate: formatDate, monthKey: monthKey,
    storageEstimate: storageEstimate, requestPersistence: requestPersistence,
    wordCount: wordCount,
    getSettings: getSettings, saveSettings: saveSettings,
    CONTENT_ITEMS_KEY: CONTENT_ITEMS_KEY, HANDOFF_KEY: HANDOFF_KEY,
    HANDOFF_KINDS: HANDOFF_KINDS,
    addContentItem: addContentItem, getContentItems: getContentItems,
    updateContentItem: updateContentItem,
    getContentItemByScriptDraftId: getContentItemByScriptDraftId,
    getContentItemBySourceRef: getContentItemBySourceRef,
    deleteContentItem: deleteContentItem,
    setHandoff: setHandoff, getHandoff: getHandoff, clearHandoff: clearHandoff
  };
})(typeof window !== 'undefined' ? window : globalThis);
