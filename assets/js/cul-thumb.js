/* Creator Utility Lab — shared thumbnail image (Prompt 2, §4c).
 * One upload drives all three thumbnail checks + the Experiment Lab.
 * Key: cul_thumb_current (localStorage, single JSON object).
 * The FULL-resolution image is NEVER stored: only a downscaled JPEG
 * copy (max 640 px on the long edge, quality 0.82) plus a 160x90
 * preview, and the whole object must serialise to <= 200 KB.
 * Stepwise downscale on overflow: 640/0.82 -> 480/0.75 -> 320/0.70;
 * if still over, dataUrl is null and metadata only is kept.
 * Quota failure on setItem is caught: the copy is kept in memory for
 * this visit, a toast is shown, and the caller's own upload flow is
 * never broken. All public methods resolve / return synchronously
 * where possible and never throw for corrupt storage.
 */
(function (global) {
  'use strict';
  var KEY = 'cul_thumb_current';
  var MAX_BYTES = 200 * 1024;
  var STEPS = [
    { max: 640, quality: 0.82 },
    { max: 480, quality: 0.75 },
    { max: 320, quality: 0.70 }
  ];
  var memory = null; // in-memory copy when localStorage is unavailable/full

  function toast(msg) {
    try {
      if (typeof global.showToast === 'function') global.showToast(msg);
    } catch (e) { /* toast is best-effort only */ }
  }

  function storeGet() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
    } catch (e) { return null; } // corrupt JSON -> null, never throws
  }

  function storeSet(obj) {
    // Returns 'local' | 'memory'. Never throws.
    try {
      if (!global.localStorage) throw new Error('no localStorage');
      global.localStorage.setItem(KEY, JSON.stringify(obj));
      memory = obj;
      return 'local';
    } catch (e) {
      memory = obj; // keep an in-memory copy for this visit
      toast('could not save the shared image — browser storage full');
      return 'memory';
    }
  }

  function scaledDims(w, h, maxEdge) {
    var longEdge = Math.max(w, h);
    if (longEdge <= maxEdge) return { w: w, h: h };
    var s = maxEdge / longEdge;
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
  }

  function canvasDataUrl(img, w, h, maxEdge, quality) {
    var d = scaledDims(w, h, maxEdge);
    var cv = global.document.createElement('canvas');
    cv.width = d.w; cv.height = d.h;
    var ctx = cv.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, d.w, d.h);
    try { return cv.toDataURL('image/jpeg', quality); } catch (e) { return null; }
  }

  function thumbDataUrl(img, w, h) {
    try {
      var cv = global.document.createElement('canvas');
      cv.width = 160; cv.height = 90;
      var ctx = cv.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, 160, 90);
      return cv.toDataURL('image/jpeg', 0.6);
    } catch (e) { return null; }
  }

  function baseObject(meta) {
    return {
      name: String(meta.name || 'thumbnail'),
      type: String(meta.type || 'image/jpeg'),
      size: Number(meta.size) || 0,
      width: Number(meta.width) || 0,
      height: Number(meta.height) || 0,
      dataUrl: null,
      thumbUrl: null,
      textHeightPx: (meta.textHeightPx != null && isFinite(meta.textHeightPx))
        ? Number(meta.textHeightPx) : null,
      updatedAt: new Date().toISOString(),
      source: String(meta.source || '')
    };
  }

  // Pick the first downscale step whose data URL keeps the whole object
  // <= MAX_BYTES; if none fits, return the object with dataUrl null
  // (metadata only). `makeDataUrl(step)` produces the JPEG data URL for
  // a step, or null when no canvas is available. Exposed as _fitToCap
  // for testing; the stepwise logic lives here, not in the pages.
  function fitToCap(meta, makeDataUrl, makeThumbUrl) {
    var obj = baseObject(meta);
    for (var i = 0; i < STEPS.length; i++) {
      var dataUrl = null;
      try { dataUrl = makeDataUrl(STEPS[i]); } catch (e) { dataUrl = null; }
      if (!dataUrl) break; // canvas unavailable: metadata only
      obj.dataUrl = dataUrl;
      obj.thumbUrl = null;
      try { obj.thumbUrl = makeThumbUrl ? makeThumbUrl() : null; } catch (e) { obj.thumbUrl = null; }
      var size = 0;
      try { size = JSON.stringify(obj).length; } catch (e) { size = MAX_BYTES + 1; }
      if (size <= MAX_BYTES) return obj;
      // Too big: drop the thumb first (it is redundant with dataUrl),
      // then try the next, smaller step.
      obj.thumbUrl = null;
      try { size = JSON.stringify(obj).length; } catch (e) { size = MAX_BYTES + 1; }
      if (size <= MAX_BYTES) return obj;
    }
    obj.dataUrl = null;
    obj.thumbUrl = null;
    return obj;
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new global.Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('could not read image')); };
      img.src = src;
    });
  }

  function saveFromImage(img, meta) {
    var obj = fitToCap(meta, function (step) {
      return canvasDataUrl(img, meta.width, meta.height, step.max, step.quality);
    }, function () { return thumbDataUrl(img, meta.width, meta.height); });
    var where = storeSet(obj);
    return { ok: true, stored: where, metadataOnly: obj.dataUrl === null, current: obj };
  }

  function setCurrent(file, opts) {
    opts = opts || {};
    if (!file) return Promise.resolve({ ok: false, stored: null, metadataOnly: false, current: getCurrent() });
    var source = opts.source || '';
    var textHeightPx = opts.textHeightPx != null ? opts.textHeightPx : null;
    var url = null;
    try { url = global.URL.createObjectURL(file); } catch (e) { url = null; }
    if (!url) {
      // No object URL available: store metadata only, never fail the caller.
      var metaOnly = baseObject({
        name: file.name, type: file.type, size: file.size,
        width: 0, height: 0, textHeightPx: textHeightPx, source: source
      });
      return Promise.resolve({ ok: true, stored: storeSet(metaOnly), metadataOnly: true, current: metaOnly });
    }
    return loadImage(url).then(function (img) {
      var meta = {
        name: file.name, type: file.type, size: file.size,
        width: img.naturalWidth || img.width, height: img.naturalHeight || img.height,
        textHeightPx: textHeightPx, source: source
      };
      try { global.URL.revokeObjectURL(url); } catch (e) {}
      return saveFromImage(img, meta);
    }).catch(function () {
      try { global.URL.revokeObjectURL(url); } catch (e) {}
      // Image unreadable: keep metadata only so the tool still works.
      var meta2 = baseObject({
        name: file.name, type: file.type, size: file.size,
        width: 0, height: 0, textHeightPx: textHeightPx, source: source
      });
      return { ok: true, stored: storeSet(meta2), metadataOnly: true, current: meta2 };
    });
  }

  // Set the shared image from an already-loaded image element or a data
  // URL (used by the Experiment Lab, whose concepts may be canvas-drawn
  // and have no File object). `meta` carries name/type/size/width/height.
  function setCurrentFromImage(imgOrDataUrl, meta, opts) {
    opts = opts || {};
    meta = meta || {};
    if (opts.textHeightPx != null) meta.textHeightPx = opts.textHeightPx;
    if (opts.source) meta.source = opts.source;
    if (typeof imgOrDataUrl === 'string') {
      return loadImage(imgOrDataUrl).then(function (img) {
        if (!meta.width) meta.width = img.naturalWidth || img.width;
        if (!meta.height) meta.height = img.naturalHeight || img.height;
        return saveFromImage(img, meta);
      }).catch(function () {
        var m = baseObject(meta);
        return { ok: true, stored: storeSet(m), metadataOnly: true, current: m };
      });
    }
    if (imgOrDataUrl && imgOrDataUrl.naturalWidth) {
      if (!meta.width) meta.width = imgOrDataUrl.naturalWidth;
      if (!meta.height) meta.height = imgOrDataUrl.naturalHeight;
      return Promise.resolve(saveFromImage(imgOrDataUrl, meta));
    }
    return Promise.resolve({ ok: false, stored: null, metadataOnly: false, current: getCurrent() });
  }

  function setCurrentFromDataUrl(dataUrl, meta, opts) {
    return setCurrentFromImage(dataUrl, meta, opts);
  }

  function getCurrent() {
    var stored = storeGet();
    if (stored) return stored;
    return memory; // in-memory copy kept after a quota failure
  }

  function clearCurrent() {
    memory = null;
    try { if (global.localStorage) global.localStorage.removeItem(KEY); } catch (e) {}
  }

  // Patch the stored textHeightPx (Readability Checker) without
  // re-uploading the image. No-op when nothing is shared.
  function setTextHeight(px) {
    var cur = getCurrent();
    if (!cur) return false;
    cur.textHeightPx = (px != null && isFinite(px) && px > 0) ? Number(px) : null;
    cur.updatedAt = new Date().toISOString();
    storeSet(cur);
    return true;
  }

  // Human-readable label for the shared-image offer on the tool pages.
  function offerLabel(cur) {
    if (!cur) return '';
    return 'Use the image from ' + (cur.source || 'another thumbnail tool') +
      ' (' + cur.name + ', ' + cur.width + '×' + cur.height + ')';
  }

  global.CULThumb = {
    KEY: KEY,
    MAX_BYTES: MAX_BYTES,
    STEPS: STEPS,
    setCurrent: setCurrent,
    setCurrentFromImage: setCurrentFromImage,
    setCurrentFromDataUrl: setCurrentFromDataUrl,
    getCurrent: getCurrent,
    clearCurrent: clearCurrent,
    setTextHeight: setTextHeight,
    offerLabel: offerLabel,
    _fitToCap: fitToCap,
    _baseObject: baseObject
  };
})(typeof window !== 'undefined' ? window : globalThis);
