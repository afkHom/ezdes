(function (root) {
  'use strict';

  const KEY = 'ezdes:v3';
  const MAX_SAVED_ORDERS = 20;
  const SCHEMA_VERSION = 3;

  const blank = () => ({
    settings: null,
    presets: {},
    mappings: {},
    notes: {},
    pins: [],
    bottomImage: [],
    orders: {},
    firstSeen: {},
    planEnds: {},
    done: {},
    actuals: {},
    migratedLegacy: false,
    version: SCHEMA_VERSION,
  });

  function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function parse(text, fallback) {
    try { return text ? JSON.parse(text) : fallback; } catch { return fallback; }
  }

  function migrateLegacy(data) {
    let keys = [];
    try { keys = Object.keys(localStorage); } catch { return; }

    const legacyPresets = parse(read('ezdes-presets'), {});
    for (const [name, p] of Object.entries(legacyPresets)) {
      if (data.presets[name]) continue;
      data.presets[name] = {
        settings: {
          day: p.day,
          shiftHours: Number(p.shift) || 8,
          startTime: p.start || '07:00',
          setupMinutes: Number(p.setup) || 0,
          speedChangeMinutes: Number(p.speedChangeover ?? 10),
          rules: (p.rules || []).map((r) => ({
            weight: r.weight, speed: r.speed, firstMinutes: r.firstMinutes ?? 0, nextSeconds: r.intervalSeconds ?? 0,
          })),
        },
        mapping: { copper: p.mapping?.copper || '', wo: p.mapping?.wo || '', tn: p.mapping?.tn || '', cores: p.mapping?.cores || '', due: p.mapping?.due || '' },
      };
    }

    for (const key of keys.filter((k) => k.startsWith('ezdes-plan:'))) {
      const plan = parse(read(key), {});
      for (const [job, note] of Object.entries(plan.jobNotes || {})) if (!data.notes[job]) data.notes[job] = note;
      for (const job of Object.keys(plan.pinnedJobs || {})) if (!data.pins.includes(job)) data.pins.push(job);
    }
    data.migratedLegacy = true;
  }

  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  function sanitize(data) {
    for (const key of ['presets', 'mappings', 'notes', 'orders', 'firstSeen', 'planEnds', 'done', 'actuals']) {
      if (!isObject(data[key])) data[key] = {};
    }
    for (const key of ['pins', 'bottomImage']) {
      data[key] = Array.isArray(data[key]) ? data[key].filter((v) => typeof v === 'string') : [];
    }
    if (!isObject(data.settings)) data.settings = null;
    data.migratedLegacy = Boolean(data.migratedLegacy);
    data.version = SCHEMA_VERSION;
    return data;
  }

  function load() {
    const stored = parse(read(KEY), {});
    const data = sanitize({ ...blank(), ...(isObject(stored) ? stored : {}) });
    if (!data.migratedLegacy) {
      migrateLegacy(data);
      save(data);
    }
    return data;
  }

  function save(data) {
    const orderKeys = Object.keys(data.orders);
    if (orderKeys.length > MAX_SAVED_ORDERS) {
      for (const key of orderKeys.slice(0, orderKeys.length - MAX_SAVED_ORDERS)) delete data.orders[key];
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  }

  root.EzdesStore = { load, save, sanitize };
})(window);
