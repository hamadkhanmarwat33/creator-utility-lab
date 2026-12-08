/* ============================================================================
 * Creator Utility Lab — cul-p3.js
 * Shared Prompt 3 (Phase 2) helpers. Plain JavaScript, no dependencies,
 * no network calls except the single Workers AI call in aiCall() — which
 * POSTs only to the configured Workers AI endpoint (default
 * https://creator-lab-ai.hamadkhanmarwat33.workers.dev, the same endpoint
 * the agent and the clustering page already use).
 *
 * What lives here:
 *   CULP3.aiConfig()      — endpoint + model resolution (saved settings >
 *                           saved workers.endpoint > deployed default)
 *   CULP3.aiCall(prompt, opts) — one Workers AI call; returns
 *                           {ok, text, provenance, error}. provenance is
 *                           'ai' (real Worker text), 'template' (the
 *                           caller fell back to a local template — the
 *                           caller must label it so), or 'error'. The
 *                           last outcome is recorded in localStorage key
 *                           cul_ai_status so any page can show whether
 *                           AI is available, whether the last request
 *                           succeeded, and whether a fallback was used —
 *                           without inventing token counts or quotas.
 *                           Every SUCCESSFUL call also increments the
 *                           shared browser counter in cul_agent_usage
 *                           (same {date, count} shape the AI Agent
 *                           engine uses, local-time date) — see
 *                           recordAiUsage(). A failed call never
 *                           increments it. Choosing a manual/local
 *                           suggestion is NOT an AI outcome and must
 *                           never write cul_ai_status (Prompt 4 F1:
 *                           a manual click after a successful AI call
 *                           used to overwrite 'ok' with 'fallback',
 *                           so the Dashboard kept showing a stale
 *                           failure).
 *   CULP3.getAiStatus()   — the recorded last AI outcome (or null)
 *   CULP3.aiStatusHTML()  — honest status line for any page
 *   CULP3.recordAiUsage() — increment today's successful-AI-call count
 *   CULP3.localKeywordSuggestions(topic, niche) — rich local keyword
 *                           variations (Prompt 4 F3): word variants,
 *                           long-tail phrases, questions, intent
 *                           variations, niche angles. Locally generated
 *                           only — never AI, never verified search data.
 *   CULP3.aiKeywordIdeas(seed, mode, opts) — AI-first Keyword Lab
 *                           generation (8 Dec 2026 owner quality rule:
 *                           no fake template generators). One aiCall
 *                           with a mode-appropriate prompt; the reply
 *                           is parsed defensively into clean, deduped
 *                           idea strings. Resolves {ok, ideas,
 *                           provenance:'ai'} or {ok:false, error,
 *                           provenance:'error'} — the caller then
 *                           shows its labelled template fallback.
 *                           Respects the shared 50/day browser cap:
 *                           at the cap no call is made and the result
 *                           carries capped:true.
 *   CULP3.keywordIdeasPrompt(seed, mode, opts) /
 *   CULP3.parseKeywordIdeas(text, cap) — the prompt builder and the
 *                           defensive parser, exported for tests.
 *   CULP3.aiSeoPackage(primary, keywords) — AI-first SEO package
 *                           (title options + description + 5 tags)
 *                           in the same shape the template builder
 *                           returns; same cap/fallback contract.
 *   CULP3.seoPackagePrompt(primary, keywords) /
 *   CULP3.parseSeoPackage(text, primary, keywords) — exported for tests.
 *   CULP3.getNiches()/saveNiche()/deleteNiche() — user-defined niches
 *                           (localStorage key cul_niches; see below).
 *                           A niche is {id, name, description,
 *                           promptContext, collections, createdAt,
 *                           updatedAt}.
 *   CULP3.isValidTime(v)  — strict HH:MM 24-hour check
 *   CULP3.wordCount(text) — whitespace word count
 *   CULP3.escHtml(s)      — same escaping as common.js esc() (kept here
 *                           so pages that do not load common.js still work)
 *
 * NICHES (Prompt 3 §8): a niche is {id, name, description,
 * promptContext, collections (array of keyword-collection ids),
 * createdAt, updatedAt}. Niches are
 * the user's own labels — Health, Education, Technology, Sports and the
 * like are examples only, never fixed categories. Nothing about a niche
 * is fetched or verified anywhere: comparisons built on niches use only
 * the user's own saved data, labelled with their source and scope.
 *
 * No secrets, no credentials, no invented numbers. Nothing here writes
 * to any key another feature owns.
 * ========================================================================== */
(function (global) {
  'use strict';

  var AI_ENDPOINT_DEFAULT = 'https://creator-lab-ai.hamadkhanmarwat33.workers.dev';
  var AI_MODEL_DEFAULT = '@cf/google/gemma-4-26b-a4b-it';
  var AI_STATUS_KEY = 'cul_ai_status';
  var AI_USAGE_KEY = 'cul_agent_usage'; /* shared with the AI Agent engine */
  var NICHES_KEY = 'cul_niches';
  var MAX_PROMPT_CHARS = 3800;

  function escHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function readJSON(key, fallback) {
    try {
      var v = JSON.parse(global.localStorage.getItem(key) || 'null');
      return v === null || v === undefined ? fallback : v;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { global.localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { return false; }
  }

  /* ---- Workers AI (same contract as cul-agent.js / clustering) ---- */
  function aiConfig() {
    var endpoint = AI_ENDPOINT_DEFAULT, model = AI_MODEL_DEFAULT;
    try {
      var s = JSON.parse(global.localStorage.getItem('cul_agent_settings') || '{}');
      if (s.aiEndpoint) endpoint = s.aiEndpoint;
      else if (s.workers && s.workers.endpoint) endpoint = s.workers.endpoint;
      if (s.aiModel) model = s.aiModel;
      else if (s.workers && s.workers.model) model = s.workers.model;
    } catch (e) { /* defaults stand */ }
    return { endpoint: endpoint, model: model };
  }
  function recordAiStatus(outcome, detail) {
    var status = {
      lastCheck: new Date().toISOString(),
      lastOutcome: outcome, /* 'ok' | 'failed' | 'fallback' | 'unavailable' */
      lastDetail: detail || '',
      endpoint: aiConfig().endpoint
    };
    writeJSON(AI_STATUS_KEY, status);
    return status;
  }
  function getAiStatus() {
    var s = readJSON(AI_STATUS_KEY, null);
    if (!s || typeof s !== 'object') return null;
    return s;
  }
  /* Prompt 4 F1: count successful Workers AI calls in the SAME record
   * the AI Agent engine uses (cul_agent_usage, {date, count}, local-time
   * date), so the Dashboard "AI calls in this browser today: X of 50"
   * line reflects AI calls from the planning engine, clustering and
   * intelligence pages too — not just agent executions. Before this fix
   * only cul-agent.js ever incremented it, so a real AI call left the
   * counter at 0. Failed calls never increment: nothing was consumed.
   * The count is a shared browser budget: the Agent's daily-limit check
   * reads this same record, so heavy AI use anywhere in the Lab counts
   * toward the same daily limit the Agent settings page shows. */
  function todayISO() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function recordAiUsage() {
    try {
      var rec = readJSON(AI_USAGE_KEY, null);
      if (!rec || typeof rec !== 'object' || rec.date !== todayISO()) {
        rec = { date: todayISO(), count: 0 };
      }
      rec.count = (typeof rec.count === 'number' && isFinite(rec.count) ? rec.count : 0) + 1;
      writeJSON(AI_USAGE_KEY, rec);
      return rec.count;
    } catch (e) { return 0; }
  }
  function getAiUsageToday() {
    var rec = readJSON(AI_USAGE_KEY, null);
    if (!rec || typeof rec !== 'object' || rec.date !== todayISO()) return 0;
    return (typeof rec.count === 'number' && isFinite(rec.count)) ? rec.count : 0;
  }
  /* One Workers AI call. opts: {maxTokens}. Resolves to
   * {ok:true, text, provenance:'ai'} on real AI text, or
   * {ok:false, error, provenance:'error'} on any failure. The caller
   * decides the fallback and labels it — this function never invents
   * text and never presents a fallback as AI output. */
  function aiCall(prompt, opts) {
    opts = opts || {};
    var cfg = aiConfig();
    if (typeof global.fetch !== 'function') {
      recordAiStatus('unavailable', 'This browser has no fetch, so the Worker cannot be reached.');
      return Promise.resolve({ ok: false, error: 'This browser has no fetch, so the Worker cannot be reached.', provenance: 'error' });
    }
    var body = {
      model: cfg.model,
      messages: [{ role: 'user', content: String(prompt || '').slice(0, MAX_PROMPT_CHARS) }]
    };
    if (opts.maxTokens) body.maxTokens = opts.maxTokens;
    return global.fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (data && typeof data === 'object' && data.ok === false) {
          throw new Error('Worker error' + (data.code ? ' ' + data.code : '') + ': ' + (data.error || 'Workers AI request failed'));
        }
        if (!res.ok) throw new Error('AI engine request failed: HTTP ' + res.status);
        var text = null;
        if (data && typeof data === 'object') {
          if (typeof data.response === 'string') text = data.response;
          else if (typeof data.result === 'string') text = data.result;
          else if (typeof data.text === 'string') text = data.text;
          else if (data.choices && data.choices[0] && data.choices[0].message && typeof data.choices[0].message.content === 'string') text = data.choices[0].message.content;
          else if (typeof data.output === 'string') text = data.output;
        }
        if (typeof text !== 'string' || !text.trim()) throw new Error('The AI answer could not be read — no usable text was returned.');
        recordAiStatus('ok', 'Last AI request succeeded.');
        recordAiUsage();
        return { ok: true, text: text, provenance: 'ai' };
      });
    }).catch(function (err) {
      var msg = (err && err.message) ? err.message : 'Workers AI request failed';
      recordAiStatus('failed', msg);
      return { ok: false, error: msg, provenance: 'error' };
    });
  }
  /* Honest one-line AI status for any page. Never claims a quota, a
   * token count, or "unlimited" anything — only what was last observed
   * in this browser, or that nothing has been observed yet. */
  function aiStatusHTML() {
    var st = getAiStatus();
    var cfg = aiConfig();
    if (!st) {
      return '<p class="hint">AI status: not checked yet in this browser. AI runs through the Workers AI Worker (' + escHtml(cfg.endpoint) + '). Press an AI button on this page to check it — the result is shown here, and a failure falls back to a manual workflow that is labelled as manual, never as AI output.</p>';
    }
    var when = st.lastCheck ? String(st.lastCheck).slice(0, 19).replace('T', ' ') : '';
    if (st.lastOutcome === 'ok') {
      return '<p class="hint">AI status: <strong>available</strong> — last request succeeded (' + escHtml(when) + '). Endpoint: ' + escHtml(cfg.endpoint) + '. No token counts or remaining quota are shown because the Worker does not report them; the free allocation is 10,000 Neurons/day, reset 00:00 UTC.</p>';
    }
    if (st.lastOutcome === 'fallback') {
      return '<p class="hint">AI status: <strong>fallback in use</strong> — the last AI request failed (' + escHtml(when) + '), so this page used its labelled manual/template fallback. ' + escHtml(st.lastDetail || '') + '</p>';
    }
    return '<p class="hint">AI status: <strong>unavailable / last request failed</strong> (' + escHtml(when) + '). ' + escHtml(st.lastDetail || 'The Workers AI Worker could not be reached.') + ' Manual workflows on this page still work — they are labelled manual, never as AI output.</p>';
  }

  /* ---- Local keyword suggestions (Prompt 4 F3) -----------------------
   * Rich, honest, locally generated keyword variations for a topic —
   * used when the user picks "Use local suggestions instead" instead of
   * the AI. These are WORD variations only: topic-word variants,
   * long-tail phrases (4+ words), questions (what/how/why/best…),
   * intent variations (informational / tutorial / comparison /
   * problem-solving), singular/plural and word-order variants, and
   * niche-derived angles. They are labelled manual everywhere they are
   * shown, they are never presented as AI output, and they carry NO
   * search volume, difficulty or ranking — no such data exists locally,
   * and none is invented. Callers must keep the "locally generated"
   * label and the "not verified search data" note next to the list. */
  var KW_STOP = { a: 1, an: 1, the: 1, and: 1, or: 1, of: 1, to: 1, in: 1, on: 1, for: 1, with: 1, by: 1, at: 1, is: 1, are: 1 };
  function kwWords(topic) {
    return String(topic || '').toLowerCase().replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(function (w) { return w.length > 0; });
  }
  function kwPlural(w) {
    if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + 'ies';
    if (/(s|x|z|ch|sh)$/.test(w)) return w + 'es';
    return w + 's';
  }
  function kwSingular(w) {
    if (/ies$/.test(w) && w.length > 3) return w.slice(0, -3) + 'y';
    if (/(ches|shes|xes|sses|zes)$/.test(w)) return w.slice(0, -2);
    if (/s$/.test(w) && w.length > 2 && !/ss$/.test(w)) return w.slice(0, -1);
    return w;
  }
  function localKeywordSuggestions(topic, niche) {
    var t = String(topic || '').trim().replace(/\s+/g, ' ');
    if (!t) return [];
    var lower = t.toLowerCase();
    var words = kwWords(t);
    var out = [];
    function add(s) {
      s = String(s || '').trim().replace(/\s+/g, ' ');
      if (!s) return;
      var key = s.toLowerCase();
      if (out.some(function (x) { return x.toLowerCase() === key; })) return;
      out.push(s);
    }
    var last = words[words.length - 1] || '';
    /* 1. The topic itself + word variants (singular/plural, word order). */
    add(t);
    if (words.length === 2 && words[0].length >= 3 && words[1].length >= 3) {
      /* Two-word fragment, reversed — the order viewers type varies
       * ("reflex training" / "training reflex"). Only for two real
       * words; longer topics are reordered by the phrasings below. */
      add(words[1] + ' ' + words[0]);
    }
    if (words.length >= 2) {
      add(kwSingular(last) === last ? words.slice(0, -1).join(' ') + ' ' + kwPlural(last) : words.slice(0, -1).join(' ') + ' ' + kwSingular(last));
    } else {
      add(kwPlural(lower));
      add(kwSingular(lower));
    }
    /* 2. Questions a viewer might ask. */
    add('what is ' + lower);
    add('how to ' + lower);
    add('why ' + lower + ' matters');
    add('what does ' + lower + ' do');
    add('how does ' + lower + ' work');
    add('when to ' + lower);
    /* 3. Intent variations: informational / tutorial / comparison /
     * problem-solving — worded so no comparator is invented. */
    add(lower + ' explained');
    add(lower + ' for beginners');
    add(lower + ' tutorial');
    add(lower + ' step by step');
    add('best ' + lower);
    add(lower + ' tips');
    add(lower + ' mistakes to avoid');
    add('common mistakes in ' + lower);
    add(lower + ' problems and solutions');
    add('how to fix ' + lower + ' problems');
    /* 4. Niche-derived angles (only when a niche is actually set).
     * These come before the long-tail list so the 30-item cap below
     * can never cut them off — the cap used to drop them silently. */
    var n = String(niche || '').trim().toLowerCase();
    if (n) {
      add(lower + ' for ' + n);
      add(n + ' ' + lower + ' guide');
      add('best ' + lower + ' for ' + n);
    }
    /* 5. Long-tail phrases (4+ words) — the form viewers type when they
     * already know roughly what they want. */
    add('how to start ' + lower + ' for beginners');
    add('best way to learn ' + lower + ' at home');
    add('what is ' + lower + ' and why it matters');
    add(lower + ' step by step guide for beginners');
    add('common mistakes in ' + lower + ' and how to avoid them');
    add(lower + ' for beginners explained simply');
    return out.slice(0, 30);
  }

  /* ---- User-defined niches (Prompt 3 §8) ---- */
  function getNiches() {
    var v = readJSON(NICHES_KEY, []);
    return Array.isArray(v) ? v : [];
  }
  function saveNiche(niche) {
    if (!niche || typeof niche !== 'object') return { ok: false, error: 'A niche needs a name.' };
    var name = String(niche.name || '').trim();
    if (!name) return { ok: false, error: 'A niche needs a name.' };
    if (name.length > 120) return { ok: false, error: 'Niche names are at most 120 characters.' };
    var list = getNiches();
    var now = new Date().toISOString();
    var existing = null;
    list.forEach(function (n) { if (n.id === niche.id) existing = n; });
    if (!existing) {
      var dup = null;
      list.forEach(function (n) { if (String(n.name || '').trim().toLowerCase() === name.toLowerCase()) dup = n; });
      if (dup) return { ok: false, error: 'A niche named "' + name + '" already exists — pick a different name.' };
    }
    var rec = {
      id: (typeof niche.id === 'string' && niche.id) ? niche.id : ('niche_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      name: name,
      description: String(niche.description || '').slice(0, 1000),
      promptContext: String(niche.promptContext || '').slice(0, 1000),
      collections: Array.isArray(niche.collections) ? niche.collections.filter(function (c) { return typeof c === 'string'; }) : [],
      createdAt: existing ? (existing.createdAt || now) : now,
      updatedAt: now
    };
    if (existing) {
      list = list.map(function (n) { return n.id === rec.id ? rec : n; });
    } else {
      list.push(rec);
    }
    if (!writeJSON(NICHES_KEY, list)) return { ok: false, error: 'Could not save — browser storage is full or unavailable.' };
    return { ok: true, niche: rec };
  }
  function deleteNiche(id) {
    var list = getNiches();
    var kept = list.filter(function (n) { return n.id !== id; });
    if (kept.length === list.length) return { ok: false, error: 'That niche does not exist.' };
    if (!writeJSON(NICHES_KEY, kept)) return { ok: false, error: 'Could not delete — browser storage is unavailable.' };
    return { ok: true };
  }

  /* ---- AI keyword ideas + SEO package (8 Dec 2026) --------------------
   * Owner quality rule: no fake template generators on this site.
   * Keyword Lab "Generate" and the SEO package builder try the real
   * Workers AI first through aiCall() above (same endpoint, same
   * status/usage recording, same provenance label as every other AI
   * feature); the old fixed-pattern templates remain ONLY as the
   * caller's clearly labelled fallback when AI is unavailable.
   * One AI call per user action — never per row. Prompts stay far
   * under the Worker's 4,000-char cap. The shared browser budget is
   * respected: at 50 successful AI calls today (the same record the
   * Dashboard shows as "X of 50") no further call is made and the
   * caller shows its labelled template fallback instead. */
  var AI_IDEAS_LABEL = 'AI-generated — Workers AI (Gemma)';
  var AI_DAILY_CAP = 50;
  function keywordIdeasPrompt(seed, mode, opts) {
    opts = opts || {};
    var s = String(seed || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    var audience = '';
    var country = String(opts.country || '').trim();
    var language = String(opts.language || '').trim();
    if (country || language) {
      audience = ' Audience: ' + [country, language].filter(Boolean).join(', ') + '.';
    }
    var ask;
    switch (mode) {
      case 'questions':
        ask = 'Give 16 real questions viewers ask about this exact topic, each written as a question a person would type or say. Cover different angles: how it works, mistakes, comparisons, costs, timing, and who it is for.';
        break;
      case 'longtail':
        ask = 'Give 16 long-tail keyword phrases (4 or more words each) that a viewer with a specific need would type into YouTube search about this exact topic. Each phrase must name a specific situation, audience or problem — no generic filler.';
        break;
      case 'shorts':
        ask = 'Give 16 YouTube Shorts title and hook ideas about this exact topic. Short, punchy, curiosity-driven, each under 8 words, each about a different specific angle of the topic.';
        break;
      case 'google':
        ask = 'Give 20 Google search phrases people type when researching this exact topic — informational intent: definitions, causes, symptoms or signs where relevant, comparisons, costs, and how-to questions. Specific to the topic, not generic.';
        break;
      case 'suggestions':
        ask = 'Give 20 search-suggestion style keyword phrases for this exact topic, the way autocomplete suggestions look: short, specific, varied — subtopics, audiences, problems and comparisons a real viewer would search.';
        break;
      default: /* discovery / youtube */
        ask = 'Give 24 YouTube keyword phrases and video title ideas about this exact topic. Mix search phrases viewers type with clickable titles. Cover different angles: beginner questions, common mistakes, comparisons, specific subtopics and real viewer problems.';
        break;
    }
    return 'You are helping a YouTube creator research video ideas.\n' +
      'Topic: "' + s + '".' + audience + '\n' + ask + '\n' +
      'Every idea must be specifically about this topic — do not use generic patterns like "how to X", "X benefits" or "X for beginners" unless the wording is genuinely specific to the topic. ' +
      'Do not invent search volumes, statistics, rankings or facts.\n' +
      'Reply with one idea per line only: no numbering, no bullets, no headings, no explanations.';
  }
  function cleanIdeaLine(line) {
    return String(line || '').trim()
      .replace(/^[-*•·>]+\s*/, '')
      .replace(/^\d+\s*[.)\]:-]\s*/, '')
      .replace(/\*\*/g, '')
      .replace(/^\*+|\*+$/g, '')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function parseKeywordIdeas(text, cap) {
    cap = (typeof cap === 'number' && cap > 0) ? cap : 30;
    var raw = String(text || '');
    var lines = null;
    /* JSON-ish reply: a JSON array of strings anywhere in the text. */
    var m = raw.match(/\[[\s\S]*\]/);
    if (m) {
      try {
        var parsed = JSON.parse(m[0]);
        if (Array.isArray(parsed) && parsed.length &&
            parsed.every(function (x) { return typeof x === 'string'; })) {
          lines = parsed;
        }
      } catch (e) { lines = null; }
    }
    if (!lines) lines = raw.split(/\r?\n/);
    var seen = {}, out = [];
    lines.forEach(function (line) {
      if (out.length >= cap) return;
      var s = cleanIdeaLine(line);
      if (!s || s.length < 3 || s.length > 90) return;
      if (/https?:\/\//i.test(s)) return;
      if (/:$/.test(s)) return; /* heading line, not an idea */
      if (!/[A-Za-z0-9]/.test(s)) return; /* punctuation-only garbage */
      if (/^(here are|here is|sure|certainly|of course)\b/i.test(s)) return;
      if (/^(ideas?|keywords?|titles?)\s*[:\-–—]/i.test(s)) return; /* heading, not an idea */
      if (/^(disclaimer|note|warning|please note)\b/i.test(s)) return; /* model asides, not ideas */
      var key = s.toLowerCase();
      if (seen[key]) return;
      seen[key] = 1;
      out.push(s);
    });
    return out;
  }
  function aiKeywordIdeas(seed, mode, opts) {
    var cleanSeed = String(seed || '').trim().replace(/\s+/g, ' ');
    if (!cleanSeed) {
      return Promise.resolve({ ok: false, ideas: [], provenance: 'error', error: 'Empty seed — give a seed keyword first.' });
    }
    if (getAiUsageToday() >= AI_DAILY_CAP) {
      var msg = 'Daily AI limit reached in this browser (' + AI_DAILY_CAP + ' AI calls today) — template ideas shown instead. The counter resets at midnight.';
      recordAiStatus('fallback', msg);
      return Promise.resolve({ ok: false, ideas: [], provenance: 'error', capped: true, error: msg });
    }
    return aiCall(keywordIdeasPrompt(cleanSeed, mode, opts), { maxTokens: 700 }).then(function (res) {
      if (!res.ok) return { ok: false, ideas: [], provenance: 'error', error: res.error };
      var ideas = parseKeywordIdeas(res.text, 30);
      if (ideas.length < 4) {
        return { ok: false, ideas: [], provenance: 'error', error: 'The AI answer could not be read as a list of ideas.' };
      }
      return { ok: true, ideas: ideas, provenance: 'ai' };
    });
  }
  function seoPackagePrompt(primary, keywords) {
    var p = String(primary || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    var rel = (Array.isArray(keywords) ? keywords : [])
      .map(function (k) { return String(k || '').trim(); })
      .filter(Boolean).slice(0, 10);
    return 'You are helping a YouTube creator package one video.\n' +
      'Primary keyword: "' + p + '"\n' +
      (rel.length ? 'Related keywords: ' + rel.join(', ') + '\n' : '') +
      '\nReply in exactly this format, nothing else:\n' +
      'TITLE: <one strong video title, under 100 characters, specific to this topic>\n' +
      'OPTION: <alternative title>\n' +
      'OPTION: <alternative title>\n' +
      'OPTION: <alternative title>\n' +
      'DESCRIPTION: <2-3 sentence video description, specific to this topic>\n' +
      'TAGS: <exactly 5 comma-separated tags>\n\n' +
      'Rules: be specific to this topic; do not invent statistics, view counts, citations or facts; ' +
      'no clickbait claims the video cannot support; do not use generic patterns like "What You Need to Know" or "Explained: Benefits, Mistakes & How to Start".';
  }
  function parseSeoPackage(text, primary, keywords) {
    var p = String(primary || '').trim();
    var title = '', options = [], description = '', tags = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var s = line.trim().replace(/\*\*/g, '');
      var m;
      if ((m = s.match(/^TITLE\s*:\s*(.+)$/i))) { if (!title) title = cleanIdeaLine(m[1]); }
      else if ((m = s.match(/^OPTION\s*:\s*(.+)$/i))) { var o = cleanIdeaLine(m[1]); if (o) options.push(o); }
      else if ((m = s.match(/^DESCRIPTION\s*:\s*(.+)$/i))) { description = (description ? description + ' ' : '') + m[1].trim(); }
      else if ((m = s.match(/^TAGS\s*:\s*(.+)$/i))) {
        tags = m[1].split(',').map(function (t) { return cleanIdeaLine(t); }).filter(Boolean);
      }
    });
    if (!title || title.length < 3) return null;
    var seenT = {}, titleOptions = [];
    [title].concat(options).forEach(function (t) {
      var key = t.toLowerCase();
      if (t && !seenT[key] && titleOptions.length < 4) { seenT[key] = 1; titleOptions.push(t.slice(0, 100)); }
    });
    var seenTag = {}, cleanTags = [];
    tags.forEach(function (t) {
      var key = t.toLowerCase();
      if (t && !seenTag[key] && cleanTags.length < 5) { seenTag[key] = 1; cleanTags.push(t); }
    });
    /* Exactly 5 tags: pad from the related keywords, then the primary —
     * the same contract the template builder keeps. */
    var pad = (Array.isArray(keywords) ? keywords : []).concat([p]);
    for (var i = 0; cleanTags.length < 5 && i < pad.length; i++) {
      var cand = String(pad[i] || '').trim();
      if (cand && !seenTag[cand.toLowerCase()]) { seenTag[cand.toLowerCase()] = 1; cleanTags.push(cand); }
    }
    while (cleanTags.length < 5) cleanTags.push(p);
    if (!description) description = 'In this video: ' + p + '.';
    return {
      title: title.slice(0, 100),
      titleOptions: titleOptions,
      description: description.slice(0, 1000),
      tags: cleanTags.slice(0, 5),
      methodology: 'AI-generated package (Workers AI Gemma) built from your primary keyword. No search volume was used — verify the title against real audience data before publishing.',
      status: AI_IDEAS_LABEL + ' — verify before publishing'
    };
  }
  function aiSeoPackage(primary, keywords) {
    var p = String(primary || '').trim().replace(/\s+/g, ' ');
    if (!p) {
      return Promise.resolve({ ok: false, pkg: null, provenance: 'error', error: 'A primary keyword is needed for an SEO package.' });
    }
    if (getAiUsageToday() >= AI_DAILY_CAP) {
      var msg = 'Daily AI limit reached in this browser (' + AI_DAILY_CAP + ' AI calls today) — template package shown instead. The counter resets at midnight.';
      recordAiStatus('fallback', msg);
      return Promise.resolve({ ok: false, pkg: null, provenance: 'error', capped: true, error: msg });
    }
    return aiCall(seoPackagePrompt(p, keywords), { maxTokens: 600 }).then(function (res) {
      if (!res.ok) return { ok: false, pkg: null, provenance: 'error', error: res.error };
      var pkg = parseSeoPackage(res.text, p, keywords);
      if (!pkg) return { ok: false, pkg: null, provenance: 'error', error: 'The AI answer could not be read as an SEO package.' };
      return { ok: true, pkg: pkg, provenance: 'ai' };
    });
  }

  /* ---- Small helpers ---- */
  function isValidTime(v) {
    return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.trim());
  }
  function wordCount(text) {
    if (!text) return 0;
    var t = String(text).trim();
    return t === '' ? 0 : t.split(/\s+/).filter(Boolean).length;
  }

  global.CULP3 = {
    AI_ENDPOINT_DEFAULT: AI_ENDPOINT_DEFAULT,
    AI_MODEL_DEFAULT: AI_MODEL_DEFAULT,
    AI_STATUS_KEY: AI_STATUS_KEY,
    NICHES_KEY: NICHES_KEY,
    aiConfig: aiConfig,
    aiCall: aiCall,
    getAiStatus: getAiStatus,
    aiStatusHTML: aiStatusHTML,
    recordAiStatus: recordAiStatus,
    recordAiUsage: recordAiUsage,
    getAiUsageToday: getAiUsageToday,
    localKeywordSuggestions: localKeywordSuggestions,
    AI_IDEAS_LABEL: AI_IDEAS_LABEL,
    AI_DAILY_CAP: AI_DAILY_CAP,
    keywordIdeasPrompt: keywordIdeasPrompt,
    parseKeywordIdeas: parseKeywordIdeas,
    aiKeywordIdeas: aiKeywordIdeas,
    seoPackagePrompt: seoPackagePrompt,
    parseSeoPackage: parseSeoPackage,
    aiSeoPackage: aiSeoPackage,
    getNiches: getNiches,
    saveNiche: saveNiche,
    deleteNiche: deleteNiche,
    isValidTime: isValidTime,
    wordCount: wordCount,
    escHtml: escHtml
  };
})(typeof window !== 'undefined' ? window : globalThis);
