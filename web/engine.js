(function (root) {
  'use strict';

  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const DEFAULT_RULES = [
    { weight: 'h', speed: 80, firstMinutes: 5, nextSeconds: 12.5 },
    { weight: '1', speed: 45, firstMinutes: 15, nextSeconds: 15 },
    { weight: '2', speed: 24, firstMinutes: 20, nextSeconds: 50 },
    { weight: '3', speed: 15, firstMinutes: 25, nextSeconds: 90 },
    { weight: '4', speed: 10, firstMinutes: 30, nextSeconds: 150 },
  ];

  const DAY_SCORES = {
    Monday: { 0.5: 100, 1: 80, 2: 60, 3: 40, 4: 20 },
    Tuesday: { 0.5: 80, 1: 100, 2: 70, 3: 45, 4: 20 },
    Wednesday: { 0.5: 45, 1: 80, 2: 100, 3: 100, 4: 60 },
    Thursday: { 0.5: 15, 1: 45, 2: 75, 3: 100, 4: 90 },
    Friday: { 0.5: 10, 1: 30, 2: 60, 3: 85, 4: 100 },
    Saturday: { 0.5: 10, 1: 30, 2: 60, 3: 85, 4: 100 },
  };

  const FIELDS = {
    copper: { label: 'Copperweight', required: true, aliases: ['copperweight', 'copperwt', 'copper'] },
    wo: { label: 'Work order (WO)', aliases: ['wo', 'workorder', 'workordernumber'] },
    tn: { label: 'Ticket / job number (TN)', aliases: ['tn', 'ticketnumber', 'jobnumber'] },
    cores: { label: 'Number of cores', aliases: ['cores', 'corecount', 'numberofcores'] },
    due: { label: 'Due date', aliases: ['duedate', 'due', 'requiredby', 'requireddate', 'shipdate', 'date'] },

    speed: { label: 'Speed (own speed for a job, if it differs)', aliases: ['speed', 'targetspeed', 'linespeed'] },
  };

  const URGENCY_STEPS = [
    { maxDays: -1, points: 100, label: (d) => `overdue ${-d}d` },
    { maxDays: 0, points: 80, label: () => 'due today' },
    { maxDays: 1, points: 50, label: () => 'due tomorrow' },
    { maxDays: 3, points: 25, label: (d) => `due in ${d}d` },
    { maxDays: 7, points: 10, label: (d) => `due in ${d}d` },
  ];
  const DUE_WEIGHTS = { off: 0, normal: 1, strong: 2 };

  const DUE_DELAY_MINUTES_PER_POINT_HOUR = 1;

  const AGING_POINTS_PER_DAY = 10;
  const AGING_POINTS_CAP = 100;

  const OVERDUE_TIER_POINTS = 1000;
  const LATE_POINTS_PER_DAY = 5;
  const LATE_POINTS_CAP = 50;

  const EXHAUSTIVE_BLOCK_LIMIT = 7;
  const HILL_CLIMB_MOVES = 3000;

  const NEAR_MISS_MINUTES = 10;
  const NEAR_MISS_FULL_SEARCHES = 4;

  const FIT_EPS = 1e-6;

  const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function parseNumber(value) {
    let text = String(value ?? '').trim();

    text = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, '') : text.replace(/,/g, '.');
    return text === '' ? NaN : Number(text);
  }

  function weightParts(value) {
    return String(value ?? '').toLowerCase().split('/').map((s) => s.trim()).filter(Boolean)
      .map((t) => (/^\d+(\.0+)?$/.test(t) ? String(Number(t)) : t));
  }

  function weightRank(weight) {
    if (weight === 'h') return 0.5;
    const n = Number(weight);
    return Number.isFinite(n) ? n : 0;
  }

  function heaviest(parts) {
    return [...parts].sort((a, b) => weightRank(b) - weightRank(a))[0] ?? '';
  }

  function dayRow(day, scores) {
    const base = DAY_SCORES[day] ?? DAY_SCORES.Monday;
    const edited = scores?.[day] ?? {};
    const row = {};
    for (const rank of Object.keys(base)) {
      const v = Number(edited[rank]);
      row[rank] = edited[rank] !== '' && edited[rank] != null && Number.isFinite(v) ? v : base[rank];
    }
    return row;
  }

  function dayScore(day, rank, scores) {
    const table = dayRow(day, scores);
    if (rank in table) return table[rank];

    const ranks = Object.keys(table).map(Number);
    const nearest = ranks.reduce((best, r) => (Math.abs(r - rank) < Math.abs(best - rank) ? r : best), ranks[0]);
    return table[nearest];
  }

  const MS_PER_DAY = 86400000;

  function dayNumber(year, month, day) {
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
    return d.getTime() / MS_PER_DAY;
  }

  const SLASHED_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/;

  function inferDateOrder(texts) {
    let dayFirst = 0;
    let monthFirst = 0;
    for (const text of texts) {
      const m = String(text ?? '').trim().match(SLASHED_DATE);
      if (!m) continue;
      if (+m[1] > 12) dayFirst++; else if (+m[2] > 12) monthFirst++;
    }
    if (dayFirst && monthFirst) return { order: 'mdy', conflict: true };
    if (dayFirst) return { order: 'dmy' };
    if (monthFirst) return { order: 'mdy' };
    return { order: 'mdy', guessed: true };
  }

  const isAmbiguousDate = (text) => {
    const m = String(text ?? '').trim().match(SLASHED_DATE);
    return Boolean(m) && +m[1] <= 12 && +m[2] <= 12 && +m[1] !== +m[2];
  };

  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function parseYearless(text, refDay) {
    const t = text.replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '').replace(/\./g, '').trim();
    let m = t.match(/^(\d{1,2})[\s-]+([a-z]{3,9})$/i);
    let day; let mon;
    if (m) { day = +m[1]; mon = m[2]; } else {
      m = t.match(/^([a-z]{3,9})[\s-]+(\d{1,2})$/i);
      if (!m) return undefined;
      mon = m[1]; day = +m[2];
    }
    const month = MONTHS.indexOf(mon.slice(0, 3).toLowerCase()) + 1;
    if (!month) return undefined;
    if (refDay == null) return null;
    const refYear = new Date(refDay * MS_PER_DAY).getUTCFullYear();
    let best = null;
    for (const y of [refYear - 1, refYear, refYear + 1]) {
      const d = dayNumber(y, month, day);
      if (d != null && (best == null || Math.abs(d - refDay) < Math.abs(best - refDay))) best = d;
    }
    return best;
  }

  function parseDueDate(value, order = 'mdy', refDay = null) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const yearless = parseYearless(text, refDay);
    if (yearless !== undefined) return yearless;
    let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return dayNumber(+m[1], +m[2], +m[3]);
    m = text.match(SLASHED_DATE);
    if (m) {
      const [a, b, y] = [+m[1], +m[2], +m[3]];
      if (a > 12) return dayNumber(y, b, a);
      if (b > 12) return dayNumber(y, a, b);
      return order === 'dmy' ? dayNumber(y, b, a) : dayNumber(y, a, b);
    }
    if (/^\d{4,5}(\.\d+)?$/.test(text)) {
      const serial = Math.floor(Number(text));
      return serial > 20000 && serial < 80000 ? serial - 25569 : null;
    }
    const parsed = Date.parse(`${text} UTC`);
    if (!Number.isFinite(parsed) || !/[a-z]/i.test(text)) return null;
    const day = Math.floor(parsed / MS_PER_DAY);

    return !/\d{4}/.test(text) && new Date(day * MS_PER_DAY).getUTCFullYear() === 2001 ? null : day;
  }

  const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const isWorkDay = (day) => { const w = (((day + 4) % 7) + 7) % 7; return w >= 1 && w <= 5; };

  function workDaysBetween(from, to) {
    if (to === from) return 0;
    const span = Math.abs(to - from);
    if (span > 370) return Math.round((to - from) * 5 / 7);
    let n = 0;
    if (to > from) {
      for (let d = from + 1; d <= to; d++) if (isWorkDay(d)) n++;
      return n;
    }
    for (let d = to; d < from; d++) if (isWorkDay(d)) n++;
    return -Math.max(1, n);
  }

  function formatDay(day) {
    return new Date(day * MS_PER_DAY).toLocaleDateString([], { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  }

  function urgencyFor(daysLeft, dueWeight) {
    const factor = DUE_WEIGHTS[dueWeight] ?? DUE_WEIGHTS.normal;
    if (daysLeft == null || !factor) return { points: 0, label: '' };
    const step = URGENCY_STEPS.find((s) => daysLeft <= s.maxDays);
    return step ? { points: step.points * factor, label: step.label(daysLeft) } : { points: 0, label: '' };
  }

  function parseSheet(matrix, rowOffset = 0) {
    const headerIndex = matrix.findIndex((row) => row.some((cell) => FIELDS.copper.aliases.includes(norm(cell))));
    if (headerIndex < 0) return null;

    const seen = new Map();
    const headers = matrix[headerIndex].map((cell, i) => {
      const name = String(cell ?? '').trim() || `Column ${i + 1}`;
      const count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      return count > 1 ? `${name} (${count})` : name;
    });

    const records = [];
    matrix.slice(headerIndex + 1).forEach((row, offset) => {
      if (!row.some((v) => String(v ?? '').trim() !== '')) return;
      const values = {};
      headers.forEach((h, i) => { values[h] = row[i] ?? ''; });
      records.push({ sheetRow: rowOffset + headerIndex + offset + 2, values });
    });

    return { headerRow: rowOffset + headerIndex + 1, headers, records };
  }

  function autoMap(headers) {
    const mapping = {};
    for (const [key, field] of Object.entries(FIELDS)) {

      const alias = field.aliases.find((a) => headers.some((h) => norm(h) === a));
      mapping[key] = alias ? headers.find((h) => norm(h) === alias) : '';
    }
    return mapping;
  }

  function jobKeyFor(wo, tn, sheetRow) {
    const parts = wo.split('-').filter(Boolean);
    const group = parts.length > 1 ? `${parts[0]}-${parts[1]}` : wo;
    if (group) return { group, job: `WO ${group}` };
    if (tn) return { group: '', job: `TN ${tn}` };
    return { group: '', job: `Row ${sheetRow}` };
  }

  function buildLines(records, mapping, options = {}) {
    const requested = options.dateOrder;
    const forced = requested === 'mdy' || requested === 'dmy';
    const inferred = forced
      ? { order: requested }
      : inferDateOrder(mapping.due ? records.map((r) => r.values[mapping.due]) : []);
    const refDay = options.today ? parseDueDate(options.today) : Math.floor(Date.now() / MS_PER_DAY);
    const dateUncertain = !forced && Boolean(inferred.guessed || inferred.conflict);

    const baseOf = ({ values }) => {
      const get = (key) => (mapping[key] ? String(values[mapping[key]] ?? '').trim() : '');
      return `${get('wo')}|${get('tn')}|${weightParts(get('copper')).join('/') || '?'}`;
    };
    const baseCounts = new Map();
    for (const record of records) {
      const base = baseOf(record);
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }

    const occurrences = new Map();
    const legacyClaimed = new Set();
    return records.map(({ sheetRow, values }, index) => {
      const get = (key) => (mapping[key] ? String(values[mapping[key]] ?? '').trim() : '');
      const parts = weightParts(get('copper'));
      const wo = get('wo');
      const tn = get('tn');
      const coresValue = parseNumber(get('cores'));
      const coresKnown = Number.isFinite(coresValue) && coresValue >= 1 && Number.isInteger(coresValue);
      const dueText = get('due');
      const dueDay = parseDueDate(dueText, inferred.order, refDay);
      const dueYearAssumed = dueDay != null && parseYearless(dueText, refDay) != null;
      const copper = parts.join('/') || '?';
      const heavy = heaviest(parts);
      const { group, job } = jobKeyFor(wo, tn, sheetRow);

      const plain = `${wo}|${tn}|${copper}`;
      const base = baseCounts.get(plain) > 1 ? `${plain}|${get('cores')}|${dueText}` : plain;
      const n = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, n);

      const legacyUid = base !== plain && !legacyClaimed.has(plain) ? (legacyClaimed.add(plain), `${plain}#1`) : null;

      return {
        index, sheetRow, values, uid: `${base}#${n}`, legacyUid,
        dueYearAssumed,
        oddWeight: parts.some((x) => x !== 'h' && !Number.isFinite(Number(x))),
        dueAmbiguous: dateUncertain && isAmbiguousDate(dueText), dueOrder: inferred.order, dueConflict: Boolean(inferred.conflict),
        copper, heavy, rank: weightRank(heavy), mixed: new Set(parts).size > 1,
        cores: coresKnown ? coresValue : 1, coresKnown,
        wo, woGroup: group, tn, job, dueText, dueDay,
        sheetSpeed: parseNumber(get('speed')),
      };
    });
  }

  function resolveRules(settings) {
    const lineLength = Math.max(0, Number(settings?.lineLength) || 0);
    const corePitch = Math.max(0, Number(settings?.corePitch) || 0);
    const out = [];
    const seen = new Set();
    for (const r of settings?.rules ?? []) {
      const weight = String(r.weight ?? '').trim().toLowerCase();
      if (!weight || seen.has(weight)) continue;
      seen.add(weight);
      const speed = Number(r.speed) || 0;
      out.push({
        weight,
        speed,
        firstMinutes: lineLength && speed ? lineLength / speed : Math.max(0, Number(r.firstMinutes) || 0),
        nextSeconds: corePitch && speed ? corePitch / speed * 60 : Math.max(0, Number(r.nextSeconds) || 0),
        derivedFirst: Boolean(lineLength && speed),
        derivedNext: Boolean(corePitch && speed),
      });
    }
    return out;
  }

  function ruleMap(settings) {
    return new Map(resolveRules(settings).map((r) => [r.weight, r]));
  }

  function dueInfo(jobDueDay, planDay, jobMinutes, capacityMinutes, dueWeight) {
    if (jobDueDay == null || planDay == null) {
      return { daysLeft: null, workDaysLeft: null, shiftsNeeded: 1, urgency: 0, urgencyLabel: '', dueLabel: '', dueKind: '' };
    }
    const daysLeft = jobDueDay - planDay;
    const workDaysLeft = workDaysBetween(planDay, jobDueDay);

    const shiftsNeeded = capacityMinutes > 0 ? Math.max(1, Math.ceil(jobMinutes / capacityMinutes)) : 1;
    const effective = workDaysLeft < 0 ? workDaysLeft : workDaysLeft - (shiftsNeeded - 1);
    const points = urgencyFor(effective, dueWeight).points;

    let dueLabel;
    if (daysLeft < 0) dueLabel = `Overdue ${-daysLeft}d`;
    else if (workDaysLeft === 0) dueLabel = 'Due today';
    else if (daysLeft === 1) dueLabel = 'Due tomorrow';
    else if (workDaysLeft <= 5) dueLabel = `Due ${WEEKDAY_SHORT[(((jobDueDay + 4) % 7) + 7) % 7]}`;
    else dueLabel = `Due in ${workDaysLeft} work days`;
    const tight = effective < workDaysLeft && workDaysLeft >= 0;
    const dueKind = effective < 0 && daysLeft < 0 ? 'overdue' : effective <= 0 ? 'today' : effective <= 3 ? 'soon' : '';
    const urgencyLabel = points ? `${dueLabel[0].toLowerCase()}${dueLabel.slice(1)}${tight ? `, needs ${shiftsNeeded} shifts` : ''}` : '';
    return { daysLeft, workDaysLeft, shiftsNeeded, urgency: points, urgencyLabel, dueLabel, dueKind: dueKind || (tight ? 'soon' : '') };
  }

  function lineTiming(line, rule) {
    if (!rule) return { speed: null, travel: 0, interval: 0, offSpeed: false };
    const sheet = line.sheetSpeed;
    const speed = Number.isFinite(sheet) && sheet > 0 ? sheet : rule.speed;
    const factor = rule.speed > 0 && speed > 0 ? rule.speed / speed : 1;
    return { speed, travel: rule.firstMinutes * factor, interval: rule.nextSeconds / 60 * factor, offSpeed: speed !== rule.speed };
  }

  function overdueBonus(due) {
    if (due.dueKind !== 'overdue' || !due.urgency) return 0;
    return OVERDUE_TIER_POINTS + Math.min(LATE_POINTS_CAP, Math.max(0, -due.workDaysLeft) * LATE_POINTS_PER_DAY);
  }

  function createContext(lines, settings, plan) {
    const rules = ruleMap(settings);
    const pins = new Set(plan.pins ?? []);
    const bottomImage = new Set(plan.bottomImage ?? []);

    const breakMinutes = Math.max(0, Number(settings.breakMinutes) || 0);
    const capacityMinutes = Math.max(0, (Number(settings.shiftHours) || 0) * 60 - breakMinutes);
    const lineMinutes = (line) => line.cores * lineTiming(line, rules.get(line.heavy)).interval;

    const jobDue = new Map();
    const jobMinutes = new Map();
    for (const line of lines) {
      if (line.dueDay != null) jobDue.set(line.job, Math.min(jobDue.get(line.job) ?? Infinity, line.dueDay));
      jobMinutes.set(line.job, (jobMinutes.get(line.job) ?? 0) + lineMinutes(line));
    }
    const planDay = parseDueDate(settings.planDate);
    const firstSeen = plan.firstSeen ?? {};

    const today = parseDueDate(plan.today);
    const waitedUntil = today != null && planDay != null ? Math.min(today, planDay) : planDay;
    const agingFor = (job) => {
      const seen = parseDueDate(firstSeen[job]);
      if (seen == null || waitedUntil == null || seen >= waitedUntil) return { waitingDays: 0, aging: 0 };
      const waitingDays = Math.max(0, workDaysBetween(seen, waitedUntil));
      return { waitingDays, aging: Math.min(AGING_POINTS_CAP, waitingDays * AGING_POINTS_PER_DAY) };
    };

    const items = lines.map((line) => {
      const rule = rules.get(line.heavy) ?? null;
      const day = dayScore(settings.day, line.rank, settings.dayScores);
      const jobDueDay = jobDue.get(line.job) ?? null;
      const due = dueInfo(jobDueDay, planDay, jobMinutes.get(line.job), capacityMinutes, settings.dueWeight);
      const { waitingDays, aging } = agingFor(line.job);
      const timing = lineTiming(line, rule);
      return {
        ...line,
        ...due,
        waitingDays,
        aging,
        rule,
        targetSpeed: timing.speed,
        travel: timing.travel,
        interval: timing.interval,
        offSpeed: timing.offSpeed,
        dayScore: day,
        jobDueDay,
        priority: day + due.urgency + aging + overdueBonus(due),
        baseMinutes: line.cores * timing.interval,
        block: `${line.heavy}|${timing.speed ?? ''}`,
        pinned: pins.has(line.job),
        bottomImage: line.mixed && bottomImage.has(line.uid),
      };
    });

    const running = String(settings.runningWeight ?? '').trim().toLowerCase();
    const runningRule = running ? rules.get(running) : null;
    const start = runningRule
      ? { heavy: running, rule: runningRule, targetSpeed: runningRule.speed,

          travel: settings.runOn ? runningRule.firstMinutes : 0,
          interval: settings.runOn ? runningRule.nextSeconds / 60 : 0, job: null, mixed: false, bottomImage: false, isMachineState: true }
      : null;

    const percent = (v, fallback) => Math.min(100, Math.max(0, v === '' || v == null || !Number.isFinite(Number(v)) ? fallback : Number(v))) / 100;
    return {
      settings,
      items,
      start,
      setupMinutes: Math.max(0, Number(settings.setupMinutes) || 0),

      imageChangeMinutes: Math.max(0, Number(settings.imageChangeMinutes ?? 10) || 0),
      breakMinutes,

      speedChangeMinutes: Math.max(0, Number(settings.speedChangeMinutes) || 0),

      clearDown: percent(settings.clearDownPercent, 100),
      clearUp: percent(settings.clearUpPercent, 50),
      capacityMinutes,
    };
  }

  function groupBy(items, keyOf) {
    const groups = new Map();
    for (const item of items) {
      const key = keyOf(item);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    return groups;
  }

  function rankJobs(ctx) {
    return [...groupBy(ctx.items, (i) => i.job).entries()].map(([key, all]) => {

      const ruled = all.filter((l) => l.rule);
      const lines = ruled.length ? ruled : all;
      let weighted = 0;
      let cores = 0;
      for (const l of lines) { weighted += l.priority * l.cores; cores += l.cores; }
      return {
        key, lines,
        pinned: lines[0].pinned,
        blocked: !ruled.length,
        held: all.length - ruled.length,
        score: cores ? weighted / cores : 0,
        maxPriority: Math.max(...lines.map((l) => l.priority)),
        minutes: lines.reduce((s, l) => s + l.baseMinutes, 0),
        firstIndex: lines[0].index,
        dueDay: lines[0].jobDueDay ?? Infinity,
      };
    }).sort((a, b) => (Number(b.pinned) - Number(a.pinned))
      || (b.score - a.score)
      || (b.maxPriority - a.maxPriority)
      || (a.minutes - b.minutes)
      || compareNumber(a.dueDay, b.dueDay)
      || compareText(a.key, b.key)
      || (a.firstIndex - b.firstIndex));
  }

  function changeover(ctx, prev, item) {
    const from = prev?.targetSpeed;
    const to = item.targetSpeed;
    if (from == null || to == null || from === to) return { wait: 0, clearWait: 0, direction: '' };
    const direction = to < from ? 'down' : 'up';
    const fraction = direction === 'down' ? ctx.clearDown : ctx.clearUp;
    const clearWait = (prev.travel ?? 0) * fraction;

    const setting = ctx.speedChangeMinutes;
    const wait = Math.max(0, clearWait + setting - (prev.interval ?? 0));
    return { wait, clearWait, setting, direction };
  }

  function transition(ctx, prev, item) {
    const jobStart = !prev || prev.job !== item.job;

    const imageChangeover = item.bottomImage && !prev?.bottomImage;
    const setup = jobStart ? ctx.setupMinutes : 0;
    const image = imageChangeover ? ctx.imageChangeMinutes : 0;
    const change = changeover(ctx, prev, item);
    const loading = item.cores * item.interval;
    return {
      jobStart, imageChangeover, setup, image,
      speedChange: change.wait, clearWait: change.clearWait, settingMinutes: change.setting, direction: change.direction,
      loading,

      total: setup + image + change.wait + loading,
    };
  }

  function sequenceMinutes(ctx, ordered, prev) {
    let loaderEnd = 0;
    let out = 0;
    for (const item of ordered) {
      const t = transition(ctx, prev, item);
      loaderEnd += t.total;
      out = Math.max(out, loaderEnd - item.interval + item.travel);
      prev = item;
    }
    return Math.max(loaderEnd, out);
  }

  function timeLines(ctx, ordered) {
    const lastIndexOfJob = new Map();
    ordered.forEach((item, i) => lastIndexOfJob.set(item.job, i));
    let loaderEnd = 0;
    return ordered.map((item, i) => {
      const prev = i ? ordered[i - 1] : ctx.start;
      const t = transition(ctx, prev, item);
      const start = loaderEnd + t.setup + t.image + t.speedChange;
      loaderEnd = start + t.loading;
      return {
        ...item,
        position: i + 1,
        jobStart: t.jobStart,
        jobEnd: lastIndexOfJob.get(item.job) === i,

        continuesJob: !t.jobStart && prev.heavy !== item.heavy,
        fromMachine: i === 0 && Boolean(ctx.start) && ctx.start.targetSpeed === item.targetSpeed,
        imageChangeover: t.imageChangeover,
        setupMinutes: t.setup,
        imageChangeMinutes: t.image,
        speedChangeMinutes: t.speedChange,
        clearWaitMinutes: t.clearWait,
        settingMinutes: t.settingMinutes,
        changeDirection: t.direction,
        minutes: t.total,
        startMinute: start,
        endMinute: loaderEnd,
        outMinute: loaderEnd - item.interval + item.travel,
      };
    });
  }

  const speedKey = (x) => (x.targetSpeed == null ? Infinity : x.targetSpeed);

  const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const compareNumber = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const byLine = (a, b) => compareText(a.copper, b.copper) || (a.baseMinutes - b.baseMinutes) || (a.index - b.index);

  function buildBlocks(items) {
    return [...groupBy(items, (i) => i.block).entries()].map(([key, lines]) => {
      const jobs = [...groupBy(lines, (l) => l.job).entries()].map(([job, jobLines]) => {
        const sorted = jobLines.sort(byLine);
        return {
          job,
          lines: sorted,

          clearLines: sorted.filter((l) => !l.bottomImage),
          imageLines: sorted.filter((l) => l.bottomImage),
          urgency: Math.max(...sorted.map((l) => l.urgency)),
          copper: sorted[0].copper,
          minutes: sorted.reduce((s, l) => s + l.baseMinutes, 0),
          firstIndex: Math.min(...sorted.map((l) => l.index)),
        };
      }).sort((a, b) => (b.urgency - a.urgency) || compareText(a.copper, b.copper)
        || (a.minutes - b.minutes) || compareText(a.job, b.job) || (a.firstIndex - b.firstIndex));
      return {
        key,
        jobs,
        jobKeys: new Set(jobs.map((j) => j.job)),
        targetSpeed: lines[0].targetSpeed,
        priority: Math.max(...lines.map((l) => l.priority)),
        urgency: Math.max(...lines.map((l) => l.urgency)),
        shortest: Math.min(...lines.map((l) => l.baseMinutes)),
        firstIndex: Math.min(...lines.map((l) => l.index)),
      };
    });
  }

  function preferenceOrder(blocks) {
    return [...blocks].sort((a, b) => (b.priority - a.priority)
      || (speedKey(a) - speedKey(b) || 0)
      || (a.shortest - b.shortest)
      || compareText(a.key, b.key)
      || (a.firstIndex - b.firstIndex));
  }

  function layout(order, prev) {
    const out = [];
    const last = () => (out.length ? out[out.length - 1] : prev);
    const place = (j) => {
      const imageNow = Boolean(last()?.bottomImage);
      out.push(...(imageNow ? [...j.imageLines, ...j.clearLines] : [...j.clearLines, ...j.imageLines]));
    };
    let leadJob = prev?.job ?? null;
    order.forEach((block, i) => {
      const next = order[i + 1];
      let jobs = block.jobs;
      const lead = jobs.find((j) => j.job === leadJob);
      if (lead) jobs = jobs.filter((j) => j !== lead);
      let tail = null;
      if (next) {
        tail = jobs.filter((j) => next.jobKeys.has(j.job)).sort((a, b) => compareText(a.job, b.job))[0] ?? null;
        if (tail) jobs = jobs.filter((j) => j !== tail);
      }
      if (lead) place(lead);
      const withImage = jobs.filter((j) => j.imageLines.length);
      const clearOnly = jobs.filter((j) => !j.imageLines.length);
      for (const j of last()?.bottomImage ? [...withImage, ...clearOnly] : [...clearOnly, ...withImage]) place(j);
      if (tail) place(tail);
      leadJob = out.length ? out[out.length - 1].job : leadJob;
    });
    return out;
  }

  function sequenceCost(ctx, ordered, prev) {
    let loaderEnd = 0;
    let out = 0;
    let delay = 0;
    const started = new Set();
    for (const item of ordered) {
      if (item.urgency && item.workDaysLeft != null && item.workDaysLeft <= 0 && !started.has(item.job)) {
        started.add(item.job);
        delay += item.urgency * (loaderEnd / 60) * DUE_DELAY_MINUTES_PER_POINT_HOUR;
      }
      loaderEnd += transition(ctx, prev, item).total;
      out = Math.max(out, loaderEnd - item.interval + item.travel);
      prev = item;
    }
    const minutes = Math.max(loaderEnd, out);
    return { minutes, cost: minutes + delay };
  }

  function forEachPermutation(items, visit) {
    const a = [...items];
    const c = new Array(a.length).fill(0);
    visit([...a]);
    let i = 0;
    while (i < a.length) {
      if (c[i] < i) {
        const k = i % 2 ? c[i] : 0;
        [a[k], a[i]] = [a[i], a[k]];
        visit([...a]);
        c[i] += 1;
        i = 0;
      } else {
        c[i] = 0;
        i += 1;
      }
    }
  }

  function searchOrder(ctx, items, prev, mode, budget = Infinity) {
    if (!items.length) return { ordered: [], minutes: 0, baselineMinutes: 0, keys: [] };
    const blocks = buildBlocks(items);
    const preferred = preferenceOrder(blocks);
    const baseline = layout(preferred, prev);
    const base = sequenceCost(ctx, baseline, prev);
    const fits = (m) => m <= budget + FIT_EPS;

    const better = (c, than) => (fits(c.minutes) !== fits(than.minutes) ? fits(c.minutes) : c.cost < than.cost - 1e-9);
    const result = (b) => ({ ordered: b.ordered, minutes: b.minutes, baselineMinutes: base.minutes, keys: b.order.map((x) => x.key) });
    let best = { order: preferred, ordered: baseline, minutes: base.minutes, cost: base.cost };
    if (mode === 'quick' || preferred.length < 2) return result(best);

    if (Array.isArray(mode)) {
      const byKey = new Map(blocks.map((b) => [b.key, b]));
      let order = mode.filter((k) => byKey.has(k)).map((k) => byKey.get(k));
      for (const block of preferred.filter((b) => !mode.includes(b.key))) {
        let pick = null;
        for (let at = 0; at <= order.length; at++) {
          const tryOrder = [...order.slice(0, at), block, ...order.slice(at)];
          const ordered = layout(tryOrder, prev);
          const c = sequenceCost(ctx, ordered, prev);
          if (!pick || better(c, pick)) pick = { order: tryOrder, ordered, minutes: c.minutes, cost: c.cost };
        }
        order = pick.order;
      }
      const ordered = layout(order, prev);
      const c = sequenceCost(ctx, ordered, prev);
      return result({ order, ordered, minutes: c.minutes, cost: c.cost });
    }

    const consider = (order) => {
      const ordered = layout(order, prev);
      const { minutes, cost } = sequenceCost(ctx, ordered, prev);
      if (better({ minutes, cost }, best)) {
        best = { order, ordered, minutes, cost };
        return true;
      }
      return false;
    };

    if (preferred.length <= EXHAUSTIVE_BLOCK_LIMIT) {
      forEachPermutation(preferred, consider);
    } else {

      let moves = 0;
      for (let round = 0, improved = true; improved && round < 50 && moves < HILL_CLIMB_MOVES; round++) {
        improved = false;
        const current = best.order;
        for (let from = 0; from < current.length && !improved; from++) {
          for (let to = 0; to < current.length && !improved && moves < HILL_CLIMB_MOVES; to++) {
            if (from === to) continue;
            moves += 1;
            const order = [...current];
            order.splice(to, 0, order.splice(from, 1)[0]);
            improved = consider(order);
          }
        }
      }
    }
    return result(best);
  }

  function arrange(ctx, items, mode = 'full') {
    const pinMode = mode && typeof mode === 'object' ? mode.pinned : mode;
    const restMode = mode && typeof mode === 'object' ? mode.rest : mode;
    const pinned = searchOrder(ctx, items.filter((i) => i.pinned), ctx.start, pinMode);
    const budget = ctx.capacityMinutes > 0 ? ctx.capacityMinutes - pinned.minutes : Infinity;
    const rest = searchOrder(ctx, items.filter((i) => !i.pinned), pinned.ordered.at(-1) ?? ctx.start, restMode, budget);
    const ordered = [...pinned.ordered, ...rest.ordered];
    return {
      ordered,
      minutes: sequenceMinutes(ctx, ordered, ctx.start),
      hint: { pinned: pinned.keys, rest: rest.keys },
      savedMinutes: (pinned.baselineMinutes - pinned.minutes) + (rest.baselineMinutes - rest.minutes),
    };
  }

  function applyPins(items) {
    return [...items.filter((i) => i.pinned), ...items.filter((i) => !i.pinned)];
  }

  function applyManualOrder(items, manualOrder) {
    const position = new Map(manualOrder.map((uid, i) => [uid, i]));
    const known = items.filter((i) => position.has(i.uid)).sort((a, b) => position.get(a.uid) - position.get(b.uid));
    return [...known, ...items.filter((i) => !position.has(i.uid))];
  }

  const isUrgent = (job) => job.lines.some((l) => l.dueKind === 'overdue' || l.dueKind === 'today');

  function selectJobs(ctx, ranked) {
    const { settings } = ctx;
    const eligible = ranked.filter((j) => !j.blocked);
    if (!settings.fillShift) {
      const limit = Math.floor(Number(settings.jobLimit));
      if (!(limit > 0)) return eligible;

      const pins = eligible.filter((j) => j.pinned);
      return [...pins, ...eligible.filter((j) => !j.pinned).slice(0, Math.max(0, limit - pins.length))];
    }
    const arrangeJobs = (jobs, mode) => arrange(ctx, jobs.flatMap((j) => j.lines), mode);

    const chosen = [];
    for (const job of eligible) {
      if (job.pinned || !chosen.length || arrangeJobs([...chosen, job], 'quick').minutes <= ctx.capacityMinutes + FIT_EPS

        || (isUrgent(job) && arrangeJobs([...chosen, job], 'full').minutes <= ctx.capacityMinutes + FIT_EPS)) chosen.push(job);
    }

    let current = arrangeJobs(chosen, 'full');

    while (chosen.length > 1 && current.minutes > ctx.capacityMinutes + FIT_EPS) {
      const drop = chosen.map((j, i) => i).reverse().find((i) => !chosen[i].pinned);
      if (drop === undefined || drop === 0) break;
      chosen.splice(drop, 1);
      current = arrangeJobs(chosen, current.hint);
    }

    const chosenSet = new Set(chosen);
    let fullSearchesLeft = NEAR_MISS_FULL_SEARCHES;
    const take = (job, trial) => { chosen.push(job); chosenSet.add(job); current = trial; };
    const backfill = () => {
      let added = false;
      const nearMisses = [];
      for (const job of eligible) {
        if (chosenSet.has(job)) continue;
        const trial = arrangeJobs([...chosen, job], current.hint);
        if (trial.minutes <= ctx.capacityMinutes + FIT_EPS) { take(job, trial); added = true; }
        else if (isUrgent(job) || trial.minutes <= ctx.capacityMinutes + NEAR_MISS_MINUTES) nearMisses.push({ job, over: trial.minutes - ctx.capacityMinutes, urgent: isUrgent(job) });
      }

      nearMisses.sort((a, b) => (Number(b.urgent) - Number(a.urgent)) || (a.over - b.over));
      const failed = new Map();
      for (const { job } of nearMisses) {
        if (fullSearchesLeft <= 0) break;
        const signature = [...new Set(job.lines.map((l) => l.block))].sort().join(',');
        if (failed.has(signature) && job.minutes >= failed.get(signature)) continue;
        fullSearchesLeft -= 1;
        const trial = arrangeJobs([...chosen, job], 'full');
        if (trial.minutes <= ctx.capacityMinutes + FIT_EPS) { take(job, trial); added = true; failed.clear(); }
        else failed.set(signature, Math.min(job.minutes, failed.get(signature) ?? Infinity));
      }
      return added;
    };
    if (backfill()) {
      const researched = arrangeJobs(chosen, 'full');
      if (researched.minutes < current.minutes - 1e-9) { current = researched; backfill(); }
    }
    chosen.fitted = current;
    return chosen;
  }

  function settingsChecks(settings) {
    const issues = [];
    const add = (level, text) => issues.push({ level, text });
    const given = (v) => v !== '' && v != null;
    const bad = (v) => given(v) && !Number.isFinite(Number(v));
    const shift = Number(settings.shiftHours);
    if (!given(settings.shiftHours) || !Number.isFinite(shift) || shift <= 0) add('error', 'Shift length must be above 0 hours: with no time there is nothing to plan.');
    else if (shift > 24) add('warning', `Shift length is ${shift} hours, which is more than a day.`);
    const brk = Number(settings.breakMinutes) || 0;
    if (settings.breakAfterHours !== '' && settings.breakAfterHours != null && !(Number(settings.breakAfterHours) > 0)) add('warning', 'Break starts after (h) is not above 0; the middle of the shift is used.');
    if (brk < 0) add('warning', 'Break minutes are below 0; 0 is used.');
    else if (Number.isFinite(shift) && shift > 0 && brk >= shift * 60) add('error', `The break (${brk} min) takes the whole ${shift}-hour shift, so no time is left to plan.`);
    if (settings.startTime && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(settings.startTime))) add('warning', `Start time "${settings.startTime}" is not a time like 07:00; clock times may be wrong.`);
    for (const [key, label] of [['setupMinutes', 'Setup'], ['speedChangeMinutes', 'Change speed setting'], ['imageChangeMinutes', 'Bottom image setup']]) {
      if (bad(settings[key])) add('warning', `${label} minutes "${settings[key]}" is not a number; 0 is used.`);
      else if (Number(settings[key]) < 0) add('warning', `${label} minutes are below 0; 0 is used.`);
    }
    for (const [key, label] of [['clearDownPercent', 'Slow down'], ['clearUpPercent', 'Speed up']]) {
      const v = Number(settings[key]);
      if (given(settings[key]) && Number.isFinite(v) && (v < 0 || v > 100)) add('warning', `${label} percentage is ${v}; it is kept between 0 and 100.`);
    }
    if (!settings.fillShift) {
      const limit = Number(settings.jobLimit);
      if (!given(settings.jobLimit) || !Number.isFinite(limit) || limit < 0) add('info', 'Job limit is empty or below 0, so every job is planned (no limit). Use 0 for no limit on purpose.');
      else if (!Number.isInteger(limit)) add('info', `Job limit ${limit} is rounded down to ${Math.floor(limit)}.`);
    }
    if (settings.planDate && parseDueDate(settings.planDate) == null) add('warning', `Production date "${settings.planDate}" is not a valid date; due dates and waiting days are not counted.`);
    else if (settings.planDate && (((parseDueDate(settings.planDate) + 4) % 7) + 7) % 7 === 0) add('info', `The production date is a Sunday, which has no day scores: the scores for ${settings.day} are used.`);
    const seen = new Set();
    for (const r of settings.rules ?? []) {
      const weight = String(r.weight ?? '').trim().toLowerCase();
      if (!weight) { if (given(r.speed) || given(r.firstMinutes) || given(r.nextSeconds)) add('warning', 'A weight rule has no weight name and is ignored.'); continue; }
      if (seen.has(weight)) { add('warning', `Weight "${weight}" has more than one rule; only the first is used.`); continue; }
      seen.add(weight);
      if (!(Number(r.speed) > 0)) add('warning', `Weight "${weight}" has no speed above 0; its speed is unknown, so a speed change to or from it cannot be told.`);
      if (Number(r.firstMinutes) < 0 || Number(r.nextSeconds) < 0) add('warning', `Weight "${weight}" has a negative time; 0 is used.`);
      else if (!(Number(r.nextSeconds) > 0) && !(Number(settings.corePitch) > 0 && Number(r.speed) > 0)) add('warning', `Weight "${weight}" has 0 seconds between cores, so its jobs would take no time.`);
    }
    if (!seen.size) add('error', 'There are no weight rules, so no job can be timed.');
    return issues;
  }

  function dataChecks(items, mapping) {
    const issues = [];
    const ambiguousDates = [];
    const yearless = [];
    const seenWo = new Set();
    if (items.length && !mapping.wo && !mapping.tn) {
      issues.push({ level: 'warning', text: 'No WO or TN column is mapped, so every row is its own job named after its sheet row. Pins and waiting time then follow the row number and move if the sheet is re-sorted. Map a column that is unique per job (a job or order number) as WO or TN to fix that.' });
    } else if (items.some((l) => !l.wo && !l.tn)) {
      issues.push({ level: 'info', text: 'Some rows have no WO or TN, so they are named after their sheet row. Their pins and waiting time follow the row number and move if the sheet is re-sorted. Fill in a job or order number for them to fix that.' });
    }
    if (items.length && !mapping.cores) {

      issues.push({ level: 'info', text: 'No Number of cores column is mapped, so each row is timed as one core.' });
    }
    for (const l of items) {
      const where = `Row ${l.sheetRow}`;
      if (l.copper === '?') issues.push({ level: 'error', text: `${where}: copperweight is empty. This line is left out of the plan until it is filled in.` });
      else if (!l.rule) issues.push({ level: 'error', text: `${where}: no core-weight rule for "${l.copper}" (needs a rule for "${l.heavy}"). This line is left out of the plan until the rule exists.` });
      if (mapping.cores && !l.coresKnown) issues.push({ level: 'warning', text: `${where}: number of cores is missing or invalid; assuming 1.` });
      if (l.oddWeight) issues.push({ level: 'warning', text: `${where}: copperweight "${l.copper}" has a part that is not a number or h; only the numeric parts are used.` });
      if (l.offSpeed) {
        issues.push({ level: 'info', text: `${where}: runs at ${l.targetSpeed} instead of the usual ${l.rule.speed} for "${l.heavy}", so it is its own speed block (the line has to clear before and after it).` });
      }
      if (mapping.due && l.dueText && l.dueDay == null) issues.push({ level: 'warning', text: `${where}: due date "${l.dueText}" is not a recognised date; ignored.` });
      if (l.dueAmbiguous) ambiguousDates.push(l);
      if (l.dueYearAssumed) yearless.push(l);
      if (l.wo) {
        if (seenWo.has(l.wo)) issues.push({ level: 'warning', text: `${where}: duplicate WO "${l.wo}".` });
        seenWo.add(l.wo);
      }
    }
    if (yearless.length) {
      issues.unshift({
        level: 'warning',
        text: `${yearless.length} due date${yearless.length === 1 ? '' : 's'} (e.g. "${yearless[0].dueText}" in row ${yearless[0].sheetRow}) show no year. The year closest to today is assumed. Format the column with a year to be certain.`,
      });
    }
    if (ambiguousDates.length) {
      const example = ambiguousDates[0];
      const conflict = example.dueConflict;
      issues.unshift({
        level: 'warning',
        text: `${ambiguousDates.length} due date${ambiguousDates.length === 1 ? '' : 's'} (e.g. "${example.dueText}" in row ${example.sheetRow}) could be read month-first or day-first. ${conflict ? 'The column mixes both styles. ' : 'No date in the column settles it. '}They are read month-first; set "Date order" in Day and shift if your workbook is day-first.`,
      });
    }
    return issues;
  }

  function weightMix(lines) {
    const mix = new Map();
    for (const l of lines) {
      const entry = mix.get(l.copper) ?? { copper: l.copper, rank: l.rank, lines: 0, cores: 0, coresKnown: false };
      entry.lines += 1;
      if (l.coresKnown) { entry.cores += l.cores; entry.coresKnown = true; }
      mix.set(l.copper, entry);
    }
    return [...mix.values()].sort((a, b) => a.rank - b.rank || compareText(a.copper, b.copper));
  }

  function countChanges(lines, valueOf) {
    let changes = 0;
    for (let i = 1; i < lines.length; i++) if (valueOf(lines[i]) !== valueOf(lines[i - 1])) changes++;
    return changes;
  }

  function runOnJob(ctx, ranked, selected, ordered) {
    if (!ctx.settings.fillShift || !ctx.settings.runOn || !ordered.length) return null;
    if (sequenceMinutes(ctx, ordered, ctx.start) > ctx.capacityMinutes + FIT_EPS) return null;
    const chosen = new Set(selected);
    const left = ranked.filter((j) => !j.blocked && !chosen.has(j));
    if (!left.length) return null;
    const lastBlock = ordered.at(-1).block;
    return left.find((j) => j.lines.some((l) => l.block === lastBlock)) ?? left[0];
  }

  function buildSchedule(allLines, settings, plan = {}, mapping = {}) {

    const doneSet = new Set(Object.keys(plan.done ?? {}));
    const lines = allLines.filter((l) => !doneSet.has(l.uid));
    const doneLines = allLines.filter((l) => doneSet.has(l.uid));

    const ctx = createContext(lines, settings, plan);
    const ranked = rankJobs(ctx);
    const selected = selectJobs(ctx, ranked);
    let arranged = arrange(ctx, selected.flatMap((j) => j.lines), 'full');

    if (selected.fitted && arranged.minutes > ctx.capacityMinutes + FIT_EPS && selected.fitted.minutes <= ctx.capacityMinutes + FIT_EPS) {
      arranged = { ...selected.fitted, savedMinutes: arranged.savedMinutes };
    }
    const manual = Boolean(plan.manualOrder?.length);
    let ordered = manual ? applyPins(applyManualOrder(arranged.ordered, plan.manualOrder)) : arranged.ordered;
    const extra = runOnJob(ctx, ranked, selected, ordered);
    if (extra) {
      const lastBlock = ordered.at(-1).block;
      const lines = [...extra.lines].sort((a, b) => Number(b.block === lastBlock) - Number(a.block === lastBlock) || byLine(a, b));
      ordered = [...ordered, ...lines.map((l) => ({ ...l, runOn: true }))];
    }
    const timed = timeLines(ctx, ordered);
    const jobOrder = [...new Set(timed.map((l) => l.job))];
    const planned = timed.length ? Math.max(...timed.map((l) => Math.max(l.endMinute, l.outMinute))) : 0;
    const base = extra ? timed.filter((l) => !l.runOn) : timed;
    const basePlanned = base.length ? Math.max(...base.map((l) => Math.max(l.endMinute, l.outMinute))) : 0;

    const scheduledSet = new Set(jobOrder);
    const urgent = ranked.filter((j) => j.lines[0].workDaysLeft != null && j.lines[0].workDaysLeft <= 0);
    const due = {
      planDay: parseDueDate(settings.planDate),
      overdueScheduled: urgent.filter((j) => scheduledSet.has(j.key) && j.lines[0].daysLeft < 0).length,
      dueTodayScheduled: urgent.filter((j) => scheduledSet.has(j.key) && j.lines[0].daysLeft >= 0).length,
      urgentLeftOut: urgent.filter((j) => !scheduledSet.has(j.key)).map((j) => j.key),
      jobsWithDates: ranked.filter((j) => j.lines[0].jobDueDay != null).length,
    };

    const oversize = ctx.capacityMinutes > 0
      ? ranked.filter((j) => !j.blocked && j.minutes > ctx.capacityMinutes + FIT_EPS && !scheduledSet.has(j.key)) : [];
    const checks = [...settingsChecks(settings), ...dataChecks(ctx.items, mapping)];
    for (const j of oversize) {
      checks.push({ level: isUrgent(j) ? 'error' : 'warning', text: `Job ${j.key} needs about ${Math.round(j.minutes)} min of loading, longer than the ${Math.round(ctx.capacityMinutes)}-minute shift${isUrgent(j) ? ' and is due' : ''}. It is only planned when it ranks first or is pinned; pin it to plan it on its own.` });
    }

    return {
      lines: timed,
      doneLines,
      jobOrder,
      checks,
      stats: {
        plannedMinutes: planned,
        capacityMinutes: ctx.capacityMinutes,
        breakMinutes: ctx.breakMinutes,
        overMinutes: basePlanned - ctx.capacityMinutes > FIT_EPS ? basePlanned - ctx.capacityMinutes : 0,
        runOnJob: extra ? extra.key : null,
        runOnMinutes: extra ? Math.max(0, planned - ctx.capacityMinutes) : 0,
        breakAtMinutes: breakAt(settings, ctx.capacityMinutes),
        doneLines: doneLines.length,
        scheduledJobs: jobOrder.length,
        totalJobs: ranked.length,
        blockedJobs: ranked.filter((j) => j.blocked).map((j) => j.key),
        oversizeJobs: oversize.map((j) => j.key),
        heldLines: ranked.filter((j) => !j.blocked).reduce((n, j) => n + j.held, 0),
        configChanges: countChanges(timed, (l) => l.copper),
        speedChanges: countChanges(timed, (l) => l.targetSpeed) + (timed[0]?.speedChangeMinutes ? 1 : 0),

        savedMinutes: manual ? 0 : Math.max(0, arranged.savedMinutes),
        weightMix: weightMix(timed),
        due,
      },
    };
  }

  function breakAt(settings, capacityMinutes) {
    const after = Number(settings.breakAfterHours);
    return settings.breakAfterHours !== '' && settings.breakAfterHours != null && Number.isFinite(after) && after > 0 ? Math.min(capacityMinutes, after * 60) : capacityMinutes / 2;
  }

  function withBreak(stats, minutes) {
    return stats && stats.breakMinutes > 0 && minutes > stats.breakAtMinutes ? minutes + stats.breakMinutes : minutes;
  }

  function formatClock(startTime, minutes) {
    const [h, m] = String(startTime || '00:00').split(':').map(Number);
    const total = Math.round((h || 0) * 60 + (m || 0) + minutes);
    const d = new Date(2000, 0, 1, 0, total);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function explain(line) {
    const parts = [`day score ${line.dayScore}`];
    if (line.urgency) parts.push(`${line.urgencyLabel} +${line.urgency}`);
    if (line.aging) parts.push(`waiting ${line.waitingDays} work day${line.waitingDays === 1 ? '' : 's'} +${line.aging}`);
    if (line.pinned) parts.push('pinned');
    if (line.fromMachine) parts.push('weight already on the machine');
    if (line.continuesJob) parts.push('job runs on through the weight change');
    if (line.imageChangeover) parts.push(line.imageChangeMinutes ? `+${Math.round(line.imageChangeMinutes)} min setting diverters (bottom image)` : 'bottom image starts');
    if (line.offSpeed) parts.push(`own speed ${line.targetSpeed}`);
    if (line.changeDirection) {
      const what = line.changeDirection === 'up' ? 'speeding up: last core out of the etcher' : 'slowing down: last core fully out';
      parts.push(`${Math.round(line.speedChangeMinutes)} min wait (${what}${line.settingMinutes ? `, ${Math.round(line.settingMinutes)} min to change the setting` : ''})`);
    }
    if (line.runOn) parts.push('runs on into the next shift');
    return parts.join(' · ');
  }

  function exportRows(result, headers, notes, startTime) {
    return result.lines.map((l) => {
      const row = { 'Order': l.position, 'Job': l.job };
      for (const h of headers) row[h] = l.values[h];
      Object.assign(row, {
        'Target speed': l.targetSpeed ?? '',
        'Loading minutes': Number(l.minutes.toFixed(2)),
        'Load first core': formatClock(startTime, withBreak(result.stats, l.startMinute)),
        'Load last core': formatClock(startTime, withBreak(result.stats, Math.max(l.startMinute, l.endMinute - l.interval))),
        'Last core out': formatClock(startTime, withBreak(result.stats, l.outMinute)),
        'Wait before (min)': Number(l.speedChangeMinutes.toFixed(2)),
        'Into next shift': l.runOn ? 'Yes' : '',
        'Bottom image': l.bottomImage ? 'Yes' : '',
        'Diverter setup (min)': l.imageChangeMinutes || '',
        'Days to due (job)': l.daysLeft ?? '',
        'Production days to due': l.workDaysLeft ?? '',
        'Waiting (work days)': l.waitingDays || '',
        'Job note': notes[l.job] ?? '',
        'Placement': explain(l),
        'Priority': l.priority,
      });
      return row;
    });
  }

  const clockMinutes = (startTime) => {
    const [h, m] = String(startTime || '00:00').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  const clockText = (minutes) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(Math.round(minutes % 60)).padStart(2, '0')}`;

  function plannedSnapshot(result, line, startTime, planDate) {
    const start = clockMinutes(startTime);
    const lastOn = Math.max(line.startMinute, line.endMinute - line.interval);
    return {
      planDate: planDate || '', job: line.job, copper: line.copper, cores: line.cores, position: line.position,
      plannedStart: Math.round(start + withBreak(result.stats, line.startMinute)),
      plannedLastOn: Math.round(start + withBreak(result.stats, lastOn)),
      plannedOut: Math.round(start + withBreak(result.stats, line.outMinute)),
      plannedMinutes: Number(line.minutes.toFixed(2)),
    };
  }

  function actualRows(actuals) {
    const stamp = (a) => `${a.doneDate || ''} ${String(a.doneClock ?? '').padStart(4, '0')}`;
    return Object.entries(actuals ?? {}).sort((x, y) => compareText(stamp(x[1]), stamp(y[1]))).map(([uid, a]) => {
      const sameDay = Boolean(a.planDate) && a.planDate === a.doneDate && Number.isFinite(a.doneClock);
      return {
        'Plan date': a.planDate || '',
        'Planned order': a.position ?? '',
        'Job': a.job ?? '',
        'Line ID': uid,
        'Copperweight': a.copper ?? '',
        'Cores': a.cores ?? '',
        'Planned loading min': a.plannedMinutes ?? '',
        'Planned first core on': Number.isFinite(a.plannedStart) ? clockText(a.plannedStart) : '',
        'Planned last core on': Number.isFinite(a.plannedLastOn) ? clockText(a.plannedLastOn) : '',
        'Planned last core out': Number.isFinite(a.plannedOut) ? clockText(a.plannedOut) : '',
        'Ticked done (date)': a.doneDate || '',
        'Ticked done (time)': Number.isFinite(a.doneClock) ? clockText(a.doneClock) : '',
        'Min after planned last core on': sameDay && Number.isFinite(a.plannedLastOn) ? a.doneClock - a.plannedLastOn : '',
        'Min after planned last core out': sameDay && Number.isFinite(a.plannedOut) ? a.doneClock - a.plannedOut : '',
      };
    });
  }

  root.EzdesEngine = {
    DAYS, DEFAULT_RULES, DEFAULT_DAY_SCORES: DAY_SCORES, FIELDS, DUE_WEIGHTS, AGING_POINTS_PER_DAY, AGING_POINTS_CAP,
    resolveRules,
    parseNumber, weightParts, weightRank, dayScore, parseDueDate, inferDateOrder, formatDay, urgencyFor, workDaysBetween,
    parseSheet, autoMap, buildLines, buildSchedule,
    formatClock, withBreak, explain, exportRows, plannedSnapshot, actualRows, settingsChecks,
  };
})(typeof window !== 'undefined' ? window : globalThis);
