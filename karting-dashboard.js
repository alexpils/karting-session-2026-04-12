'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Configuration: everything that is not in the CSV files
// ─────────────────────────────────────────────────────────────────────────────
const CONFIG = {
  trackKm: 0.720,
  sessions: [
    { id: 'Training', file: './chrono1.csv' },
    { id: 'Qualifying', file: './chrono2.csv' },
    { id: 'Race', file: './race.csv' },
  ],
  drivers: {
    K01: 'Nino', K02: 'Bernhard', K03: 'Marcus', K04: 'Friedrich', K05: 'Peter',
    K06: 'Gerald', K07: 'Stefan', K08: 'Alex', K09: 'Robert', K10: 'Daniel',
  },
  yellowFlags: { Race: [14] },
  // Race lap 1 is timed from each kart's own pass of the line, so karts further back on the grid
  // start their clock later. Every grid slot behind pole adds this much to the real race time.
  // The grid is the qualifying order. 1.38 s per slot puts Stefan and Alex level at the flag.
  gridDelayPerSlot: 1.38,
  // Official finishing order, left to right on the race timesheet.
  raceFinishOrder: ['K07', 'K08', 'K06', 'K02', 'K05', 'K01', 'K10', 'K04', 'K09', 'K03'],
  lapAxisMax: 76,               // lap charts cap the y axis here; slower laps run off the top
  defaultHighlight: 'K08',
  defaultCompare: 'K07',
};

// ─────────────────────────────────────────────────────────────────────────────
// Small helpers
// ─────────────────────────────────────────────────────────────────────────────
const NS = 'http://www.w3.org/2000/svg';
const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}
function sv(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}

const valid = a => a.filter(v => v != null && !Number.isNaN(v));
const sum = a => valid(a).reduce((s, v) => s + v, 0);
const mean = a => { const v = valid(a); return v.length ? sum(v) / v.length : null; };
function quantile(a, p) {
  const v = valid(a).sort((x, y) => x - y);
  if (!v.length) return null;
  const i = (v.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return v[lo] + (v[hi] - v[lo]) * (i - lo);
}
function std(a) { // sample standard deviation
  const v = valid(a); if (v.length < 2) return null;
  const m = mean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
}

const f2 = v => v == null ? '—' : v.toFixed(2);
const secs = v => v == null ? '—' : `${v.toFixed(2)} s`;
const kmh = v => v == null ? '—' : `${(CONFIG.trackKm / (v / 3600)).toFixed(1)} km/h`;
function clock(v) {
  if (v == null) return '—';
  const m = Math.floor(v / 60), s = v - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}
const signed = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(d)}`;
const name = k => CONFIG.drivers[k] || k;

const lin = (d0, d1, r0, r1) => v => r0 + (v - d0) * (r1 - r0) / (d1 - d0);
function niceStep(range, count) {
  const raw = range / Math.max(1, count), mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}
function ticks(lo, hi, count = 5) {
  const step = niceStep(hi - lo, count), out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Data
// ─────────────────────────────────────────────────────────────────────────────
function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const karts = lines[0].split(';').slice(1).map(s => s.trim());
  const times = Object.fromEntries(karts.map(k => [k, []]));
  const laps = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(';');
    laps.push(Number(cells[0]));
    karts.forEach((k, i) => {
      const raw = (cells[i + 1] || '').trim();
      times[k].push(raw === '' ? null : Number(raw.replace(',', '.')));
    });
  }
  return { laps, karts, times };
}

function kartStats(times, { skipFirstLap = false } = {}) {
  const all = times.map((t, i) => ({ lap: i + 1, t })).filter(x => x.t != null);
  const running = skipFirstLap ? all.filter(x => x.lap > 1) : all;
  const best = all.reduce((b, x) => (!b || x.t < b.t ? x : b), null);
  const slowest = all.reduce((b, x) => (!b || x.t > b.t ? x : b), null);
  const v = running.map(x => x.t);
  return {
    count: all.length,
    total: sum(all.map(x => x.t)),
    best: best?.t ?? null, bestLap: best?.lap ?? null,
    slowest: slowest?.t ?? null, slowestLap: slowest?.lap ?? null,
    median: quantile(all.map(x => x.t), 0.5),
    // consistency figures use the running laps only (race: lap 1 is a standing start)
    runValues: v, runMedian: quantile(v, 0.5), q1: quantile(v, 0.25), q3: quantile(v, 0.75), std: std(v),
  };
}

let D; // computed data model

function buildModel(raw) {
  const sessions = {};
  for (const { id } of CONFIG.sessions) {
    const parsed = raw[id];
    sessions[id] = {
      ...parsed,
      stats: Object.fromEntries(parsed.karts.map(k => [k, kartStats(parsed.times[k], { skipFirstLap: id === 'Race' })])),
    };
  }
  const karts = sessions.Race.karts;

  // Starting grid = qualifying order by best lap; each slot behind pole starts the clock later.
  const Q = sessions.Qualifying;
  const grid = [...karts].sort((a, b) => Q.stats[a].best - Q.stats[b].best);
  const gridPos = Object.fromEntries(grid.map((k, i) => [k, i + 1]));
  const delay = Object.fromEntries(grid.map((k, i) => [k, i * CONFIG.gridDelayPerSlot]));

  // Race classification: the official finishing order if given, else most laps then lowest race time.
  // Race time = sum of lap times + start delay for the grid slot.
  const R = sessions.Race;
  const maxLaps = Math.max(...karts.map(k => R.stats[k].count));
  const official = CONFIG.raceFinishOrder || [];
  const classification = karts
    .map(k => ({ k, laps: R.stats[k].count, lapSum: R.stats[k].total, delay: delay[k], total: R.stats[k].total + delay[k] }))
    .sort((a, b) => {
      const ia = official.indexOf(a.k), ib = official.indexOf(b.k);
      if (ia >= 0 && ib >= 0) return ia - ib;
      return b.laps - a.laps || a.total - b.total;
    });
  const winner = classification[0];
  classification.forEach((r, i) => {
    r.pos = i + 1;
    r.lapsDown = maxLaps - r.laps;
    r.gap = r.lapsDown ? null : Math.round((r.total - winner.total) * 100) / 100;
  });

  // Best-lap rank within each session
  const rank = {};
  for (const { id } of CONFIG.sessions) {
    const order = karts.filter(k => sessions[id].stats[k].best != null)
      .sort((a, b) => sessions[id].stats[a].best - sessions[id].stats[b].best);
    rank[id] = Object.fromEntries(order.map((k, i) => [k, i + 1]));
  }

  // Lap-time range across the day (for the shared lap-chart axis)
  const allTimes = Object.values(sessions).flatMap(s => karts.flatMap(k => valid(s.times[k])));
  return { sessions, karts, classification, winner, maxLaps, rank, gridPos, delay, lapAxisMin: Math.floor(Math.min(...allTimes)) };
}

// Real race-time gap after each lap, including the start delay of each driver's grid slot.
function headToHead(a, b) {
  const ta = D.sessions.Race.times[a], tb = D.sessions.Race.times[b];
  const out = [];
  let ca = D.delay[a], cb = D.delay[b];
  for (let i = 0; i < ta.length; i++) {
    if (ta[i] == null || tb[i] == null) break;
    ca += ta[i]; cb += tb[i];
    out.push({ lap: i + 1, a: ta[i], b: tb[i], gap: cb - ca }); // gap > 0: driver a is ahead
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// State
// ─────────────────────────────────────────────────────────────────────────────
const state = {
  hl: CONFIG.defaultHighlight,
  cmp: CONFIG.defaultCompare,
  pace: 'best',
  view: {},                          // chart id -> 'chart' | 'table'
  sort: { key: 'pos', dir: 1 },
};
const role = k => (k === state.hl ? 'hl' : k === state.cmp ? 'cmp' : 'ctx');
const drawOrder = karts => [...karts].sort((a, b) => ({ ctx: 0, cmp: 1, hl: 2 }[role(a)] - { ctx: 0, cmp: 1, hl: 2 }[role(b)]));

// ─────────────────────────────────────────────────────────────────────────────
// Tooltip
// ─────────────────────────────────────────────────────────────────────────────
const tip = $('#tip');
function showTip(at, title, rows) {
  tip.replaceChildren();
  if (title) tip.append(el('div', { class: 'tip-title' }, title));
  for (const r of rows) {
    const row = el('div', { class: 'tip-row' + (r.em ? ' em' : '') });
    row.append(el('span', { class: `key ${r.cls || 'none'}` }), el('span', { class: 'tip-val' }, r.value), el('span', { class: 'tip-lbl' }, r.label || ''));
    tip.append(row);
  }
  tip.hidden = false;
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let x = at.x + pad, y = at.y + pad;
  if (x + w > innerWidth - 8) x = at.x - pad - w;
  if (y + h > innerHeight - 8) y = Math.max(8, at.y - pad - h);
  tip.style.left = `${x}px`; tip.style.top = `${y}px`;
}
const hideTip = () => { tip.hidden = true; };
const centerOf = node => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };

// Per-mark hover/focus: the hit area is larger than the painted mark.
function bindMark(hit, marks, content) {
  hit.setAttribute('tabindex', '0');
  const on = at => { marks.forEach(m => m.classList.add('lift')); const c = content(); showTip(at, c.title, c.rows); };
  const off = () => { marks.forEach(m => m.classList.remove('lift')); hideTip(); };
  hit.addEventListener('pointermove', e => on({ x: e.clientX, y: e.clientY }));
  hit.addEventListener('pointerleave', off);
  hit.addEventListener('focus', () => on(centerOf(hit)));
  hit.addEventListener('blur', off);
}

// Crosshair for line charts: snaps to the nearest x position, one readout for every series.
function bindCrosshair(svg, { xs, top, bottom, left, right, content }) {
  const layer = sv('g');
  const hair = sv('line', { class: 'crosshair', y1: top, y2: bottom, visibility: 'hidden' });
  const dots = sv('g', { 'pointer-events': 'none' });
  const hit = sv('rect', { class: 'hit', x: left, y: top, width: right - left, height: bottom - top, tabindex: '0' });
  layer.append(hair, dots, hit);
  svg.append(layer);
  let idx = null;
  const show = (i, at) => {
    idx = i;
    hair.setAttribute('x1', xs[i]); hair.setAttribute('x2', xs[i]); hair.setAttribute('visibility', 'visible');
    const c = content(i);
    dots.replaceChildren(...(c.dots || []).map(d => sv('circle', { cx: xs[i], cy: d.y, r: 4, class: `f-${d.cls} ring` })));
    showTip(at, c.title, c.rows);
  };
  const nearest = clientX => {
    const r = svg.getBoundingClientRect();
    const x = (clientX - r.left) * (svg.viewBox.baseVal.width / r.width);
    let best = 0;
    xs.forEach((v, i) => { if (Math.abs(v - x) < Math.abs(xs[best] - x)) best = i; });
    return best;
  };
  const hide = () => { idx = null; hair.setAttribute('visibility', 'hidden'); dots.replaceChildren(); hideTip(); };
  hit.addEventListener('pointermove', e => show(nearest(e.clientX), { x: e.clientX, y: e.clientY }));
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('blur', hide);
  const keyAt = i => { const r = svg.getBoundingClientRect(); return { x: r.left + xs[i] * r.width / svg.viewBox.baseVal.width, y: r.top + top * r.height / svg.viewBox.baseVal.height }; };
  hit.addEventListener('focus', () => show(idx ?? xs.length - 1, keyAt(idx ?? xs.length - 1)));
  hit.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const i = Math.max(0, Math.min(xs.length - 1, (idx ?? 0) + (e.key === 'ArrowRight' ? 1 : -1)));
    show(i, keyAt(i));
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared chart pieces
// ─────────────────────────────────────────────────────────────────────────────
function svgRoot(width, height, label) {
  return sv('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': label });
}
function yGrid(svg, tvals, y, left, right, fmt) {
  for (const t of tvals) {
    svg.append(sv('line', { class: 'gridline', x1: left, x2: right, y1: Math.round(y(t)) + 0.5, y2: Math.round(y(t)) + 0.5 }));
    svg.append(sv('text', { class: 'tick', x: left - 8, y: y(t) + 4, 'text-anchor': 'end' }, fmt(t)));
  }
}
function linePath(points) { // points: [{x, y} | null]
  let d = '', pen = false;
  for (const p of points) {
    if (!p) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    pen = true;
  }
  return d;
}
function hBarPath(x0, y, x1, h, r = 4) { // square at the baseline, rounded at the data end
  const w = x1 - x0; if (w <= 0.5) return '';
  r = Math.min(r, w, h / 2);
  return `M${x0},${y}H${x1 - r}A${r},${r} 0 0 1 ${x1},${y + r}V${y + h - r}A${r},${r} 0 0 1 ${x1 - r},${y + h}H${x0}Z`;
}
// Right-edge labels for the highlighted lines; pushed apart with leader lines if they collide.
function endLabels(svg, items, x) {
  items.sort((a, b) => a.y - b.y);
  for (let i = 1; i < items.length; i++) {
    if (items[i].y - items[i - 1].y < 15) {
      const mid = (items[i].y + items[i - 1].y) / 2;
      items[i - 1].ly = mid - 8; items[i].ly = mid + 8;
    }
  }
  for (const it of items) {
    const ly = it.ly ?? it.y;
    if (ly !== it.y) svg.append(sv('line', { class: 'leader', x1: it.x0 + 6, y1: it.y, x2: x - 4, y2: ly }));
    const t = sv('text', { class: 'lbl strong', x, y: ly + 4 }, it.text);
    if (it.sub) t.append(sv('tspan', { class: 'lbl2', dx: 6 }, it.sub));
    svg.append(t);
  }
}
function flagMarkers(svg, sessionId, x, top, bottom) {
  for (const lap of CONFIG.yellowFlags[sessionId] || []) {
    svg.append(sv('line', { class: 'axisline', x1: Math.round(x(lap)) + 0.5, x2: Math.round(x(lap)) + 0.5, y1: top, y2: bottom }));
    svg.append(sv('text', { class: 'tick', x: x(lap) + 4, y: top + 10 }, 'Yellow flag'));
  }
}

const emphasisLegend = (shape = 'line') => {
  const items = [{ cls: 'hl', label: name(state.hl) }];
  if (state.cmp) items.push({ cls: 'cmp', label: name(state.cmp) });
  items.push({ cls: 'ctx', label: 'Other drivers' });
  return items.map(i => ({ ...i, shape }));
};

// ─────────────────────────────────────────────────────────────────────────────
// Charts
// ─────────────────────────────────────────────────────────────────────────────
const CHARTS = {};
const gapText = r => (r.lapsDown ? `${r.lapsDown} lap${r.lapsDown > 1 ? 's' : ''} down` : r.pos === 1 ? 'winner' : r.gap === 0 ? 'dead heat' : `+${r.gap.toFixed(2)} s`);
const delayNote = () => `Race time = lap times + ${CONFIG.gridDelayPerSlot.toFixed(2)} s for every grid slot behind pole, because lap 1 is timed from each kart’s own pass of the line. Grid = qualifying order.`;

// 1 ─ Race result: ranked bars, gap to the winner
CHARTS['race-result'] = {
  section: 'Race',
  title: () => 'Race result',
  sub: () => `Official finishing order, gap to the winner after ${D.maxLaps} laps`,
  note: delayNote,
  legend: () => emphasisLegend('rect'),
  render(width) {
    const rows = D.classification;
    const rowH = 30, barH = 16, m = { t: 4, r: 72, b: 28, l: 112 };
    const H = m.t + rows.length * rowH + m.b;
    const maxGap = Math.max(...rows.map(r => r.gap ?? 0));
    const xMax = ticks(0, maxGap, 4).at(-1) < maxGap ? maxGap : ticks(0, maxGap, 4).at(-1);
    const x = lin(0, xMax, m.l, width - m.r);
    const svg = svgRoot(width, H, `Race result. Winner ${name(D.winner.k)}.`);
    for (const t of ticks(0, xMax, 4)) {
      svg.append(sv('line', { class: t === 0 ? 'axisline' : 'gridline', x1: Math.round(x(t)) + 0.5, x2: Math.round(x(t)) + 0.5, y1: m.t, y2: H - m.b }));
      svg.append(sv('text', { class: 'tick', x: x(t), y: H - m.b + 18, 'text-anchor': 'middle' }, t === 0 ? '0' : `+${t} s`));
    }
    rows.forEach((r, i) => {
      const y0 = m.t + i * rowH, y = y0 + (rowH - barH) / 2, cls = role(r.k);
      if (cls !== 'ctx') svg.append(sv('rect', { class: 'row-wash', x: 0, y: y0 + 1, width, height: rowH - 2, rx: 6 }));
      svg.append(sv('text', { class: 'lbl2', x: 8, y: y + barH / 2 + 4 }, String(r.pos)));
      svg.append(sv('text', { class: 'lbl' + (cls !== 'ctx' ? ' strong' : ''), x: m.l - 10, y: y + barH / 2 + 4, 'text-anchor': 'end' }, name(r.k)));
      const marks = [];
      let labelX = x(0) + 8, label;
      if (r.lapsDown) label = gapText(r);
      else if (r.pos === 1) label = `Winner · ${clock(r.total)}`;
      else if (r.gap === 0) label = 'Dead heat';
      else {
        const bar = sv('path', { class: `mark f-${cls}`, d: hBarPath(x(0), y, x(r.gap), barH) });
        svg.append(bar); marks.push(bar);
        labelX = x(r.gap) + 6; label = `+${r.gap.toFixed(2)} s`;
      }
      svg.append(sv('text', { class: 'lbl2', x: labelX, y: y + barH / 2 + 4 }, label));
      const hit = sv('rect', { class: 'hit', x: 0, y: y0, width, height: rowH });
      svg.append(hit);
      const s = D.sessions.Race.stats[r.k];
      bindMark(hit, marks, () => ({
        title: `P${r.pos} · ${name(r.k)} (${r.k})`,
        rows: [
          { value: clock(r.total), label: 'total race time' },
          { value: gapText(r), label: 'gap to winner' },
          { value: `P${D.gridPos[r.k]}`, label: `grid · start delay ${r.delay.toFixed(2)} s` },
          { value: secs(s.best), label: `best lap (lap ${s.bestLap}) · ${kmh(s.best)}` },
        ],
      }));
    });
    return svg;
  },
  table: () => ({
    cols: [
      { label: 'Pos', num: true, get: r => r.pos },
      { label: 'Driver', get: r => `${name(r.k)} (${r.k})` },
      { label: 'Laps', num: true, get: r => r.laps },
      { label: 'Total time', num: true, get: r => clock(r.total) },
      { label: 'Gap', num: true, get: r => (r.pos === 1 ? '—' : gapText(r)) },
      { label: 'Grid', num: true, get: r => `P${D.gridPos[r.k]}` },
    ],
    rows: D.classification, key: r => r.k,
  }),
};

// 2 ─ Head-to-head gap through the race
CHARTS['battle'] = {
  section: 'Race',
  title: () => state.cmp ? `${name(state.hl)} vs ${name(state.cmp)}` : 'Head to head',
  sub: () => 'Gap in total race time after each lap',
  legend: () => state.cmp ? [
    { cls: 'hl', label: `${name(state.hl)} ahead`, shape: 'rect' },
    { cls: 'cmp', label: `${name(state.cmp)} ahead`, shape: 'rect' },
  ] : [],
  note: () => (state.cmp ? delayNote() : ''),
  render(width) {
    if (!state.cmp) return el('p', { class: 'empty' }, 'Pick a driver under “Compare with” to see the gap lap by lap.');
    const pts = headToHead(state.hl, state.cmp);
    const H = 300, m = { t: 20, r: 112, b: 30, l: 52 };
    const maxAbs = Math.max(0.5, ...pts.map(p => Math.abs(p.gap)));
    const tv = ticks(-maxAbs, maxAbs, 6);
    const lim = Math.max(Math.abs(tv[0]), Math.abs(tv.at(-1)), maxAbs * 1.25); // headroom for the zone labels
    const x = lin(1, pts.length, m.l, width - m.r), y = lin(-lim, lim, H - m.b, m.t);
    const svg = svgRoot(width, H, `Gap between ${name(state.hl)} and ${name(state.cmp)} per lap.`);
    yGrid(svg, tv.filter(t => t !== 0), y, m.l, width - m.r, t => `${signed(t, 1)} s`);
    svg.append(sv('line', { class: 'axisline', x1: m.l, x2: width - m.r, y1: Math.round(y(0)) + 0.5, y2: Math.round(y(0)) + 0.5 }));
    svg.append(sv('text', { class: 'tick', x: m.l - 8, y: y(0) + 4, 'text-anchor': 'end' }, '0'));
    const xStep = width < 560 ? 2 : 1;
    pts.forEach(p => { if ((p.lap - 1) % xStep === 0 || p.lap === pts.length) svg.append(sv('text', { class: 'tick', x: x(p.lap), y: H - m.b + 18, 'text-anchor': 'middle' }, String(p.lap))); });
    svg.append(sv('text', { class: 'tick', x: m.l - 8, y: H - m.b + 18, 'text-anchor': 'end' }, 'Lap'));
    flagMarkers(svg, 'Race', x, m.t, H - m.b);

    // Washes on each side of zero, split where the line crosses it
    const z = y(0);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], xa = x(a.lap), xb = x(b.lap);
      const side = g => (g >= 0 ? 'wash-hl' : 'wash-cmp');
      if ((a.gap >= 0) !== (b.gap >= 0)) {
        const xm = xa + (xb - xa) * Math.abs(a.gap) / (Math.abs(a.gap) + Math.abs(b.gap));
        svg.append(sv('polygon', { class: side(a.gap), points: `${xa},${z} ${xa},${y(a.gap)} ${xm},${z}` }));
        svg.append(sv('polygon', { class: side(b.gap), points: `${xm},${z} ${xb},${y(b.gap)} ${xb},${z}` }));
      } else {
        svg.append(sv('polygon', { class: side(a.gap), points: `${xa},${z} ${xa},${y(a.gap)} ${xb},${y(b.gap)} ${xb},${z}` }));
      }
    }
    svg.append(sv('path', { class: 'line ink', d: linePath(pts.map(p => ({ x: x(p.lap), y: y(p.gap) }))) }));
    const leader = g => (g > 0.005 ? 'hl' : g < -0.005 ? 'cmp' : 'ctx');
    pts.forEach(p => svg.append(sv('circle', { class: `f-${leader(p.gap)} ring`, cx: x(p.lap), cy: y(p.gap), r: 4 })));

    svg.append(sv('text', { class: 'tick', x: m.l + 8, y: m.t + 12 }, `▲ ${name(state.hl)} ahead`));
    svg.append(sv('text', { class: 'tick', x: m.l + 8, y: H - m.b - 8 }, `▼ ${name(state.cmp)} ahead`));
    const last = pts.at(-1);
    const level = Math.abs(last.gap) < 0.005;
    endLabels(svg, [{ x0: x(last.lap), y: y(last.gap), text: level ? 'Dead heat' : name(last.gap > 0 ? state.hl : state.cmp), sub: level ? '0.00 s' : `+${Math.abs(last.gap).toFixed(2)} s` }], x(last.lap) + 10);

    bindCrosshair(svg, {
      xs: pts.map(p => x(p.lap)), top: m.t, bottom: H - m.b, left: m.l, right: width - m.r,
      content: i => {
        const p = pts[i], who = p.gap > 0 ? state.hl : state.cmp;
        const flag = (CONFIG.yellowFlags.Race || []).includes(p.lap) ? ' · yellow flag' : '';
        return {
          title: `After lap ${p.lap}${flag}`,
          rows: [
            Math.abs(p.gap) < 0.005 ? { value: '0.00 s', label: 'level', em: true } : { value: `${Math.abs(p.gap).toFixed(2)} s`, label: `${name(who)} ahead`, em: true },
            { cls: 'hl', value: secs(p.a), label: `${name(state.hl)} lap time` },
            { cls: 'cmp', value: secs(p.b), label: `${name(state.cmp)} lap time` },
          ],
          dots: [{ y: y(p.gap), cls: leader(p.gap) }],
        };
      },
    });
    return svg;
  },
  table: () => {
    if (!state.cmp) return { cols: [], rows: [] };
    return {
      cols: [
        { label: 'Lap', num: true, get: p => p.lap },
        { label: `${name(state.hl)} lap`, num: true, get: p => f2(p.a) },
        { label: `${name(state.cmp)} lap`, num: true, get: p => f2(p.b) },
        { label: 'Ahead', get: p => (Math.abs(p.gap) < 0.005 ? 'level' : p.gap > 0 ? name(state.hl) : name(state.cmp)) },
        { label: 'Gap', num: true, get: p => `${Math.abs(p.gap).toFixed(2)} s` },
      ],
      rows: headToHead(state.hl, state.cmp),
    };
  },
};

// 3 ─ Lap times per session (one factory, three charts)
function lapChart(sessionId, { full = false } = {}) {
  return {
    section: sessionId === 'Race' ? 'Race' : 'Training and qualifying',
    full,
    title: () => `${sessionId} lap times`,
    sub: () => `Every lap, all drivers · lower is faster`,
    legend: () => emphasisLegend('line'),
    note: () => `The y axis stops at ${CONFIG.lapAxisMax} s, so slow laps (starts, traffic, spins) leave the top of the chart. ▲ marks one for the selected drivers; hover or open the table for every value.`,
    render(width) {
      const S = D.sessions[sessionId], n = S.laps.length;
      const H = full ? 300 : 260, m = { t: 16, r: 124, b: 30, l: 44 };
      const yMin = D.lapAxisMin, yMax = CONFIG.lapAxisMax;
      const x = lin(1, n, m.l, width - m.r), y = lin(yMin, yMax, H - m.b, m.t);
      const svg = svgRoot(width, H, `${sessionId} lap times for all drivers.`);
      yGrid(svg, ticks(yMin, yMax, 6), y, m.l, width - m.r, t => `${t}`);
      svg.append(sv('line', { class: 'axisline', x1: m.l, x2: width - m.r, y1: H - m.b + 0.5, y2: H - m.b + 0.5 }));
      const xStep = width / n < 34 ? 2 : 1;
      S.laps.forEach(l => { if ((l - 1) % xStep === 0) svg.append(sv('text', { class: 'tick', x: x(l), y: H - m.b + 18, 'text-anchor': 'middle' }, String(l))); });
      svg.append(sv('text', { class: 'tick', x: m.l - 8, y: H - m.b + 18, 'text-anchor': 'end' }, 'Lap'));
      flagMarkers(svg, sessionId, x, m.t, H - m.b);

      const clipId = `clip-${sessionId}`;
      const defs = sv('defs'), clip = sv('clipPath', { id: clipId });
      clip.append(sv('rect', { x: m.l - 6, y: m.t, width: width - m.l - m.r + 12, height: H - m.b - m.t }));
      defs.append(clip); svg.append(defs);
      const plot = sv('g', { 'clip-path': `url(#${clipId})` });
      svg.append(plot);

      const labels = [];
      for (const k of drawOrder(S.karts)) {
        const cls = role(k), t = S.times[k];
        plot.append(sv('path', { class: `line s-${cls}${cls === 'ctx' ? ' ctx' : ''}`, d: linePath(t.map((v, i) => (v == null ? null : { x: x(i + 1), y: y(v) }))) }));
        if (cls === 'ctx') continue;
        t.forEach((v, i) => { if (v != null && v > yMax) svg.append(sv('path', { class: `f-${cls}`, d: `M${x(i + 1) - 4},${m.t + 7}L${x(i + 1) + 4},${m.t + 7}L${x(i + 1)},${m.t}Z` })); });
        const st = S.stats[k];
        if (st.best != null) svg.append(sv('circle', { class: `f-${cls} ring`, cx: x(st.bestLap), cy: y(st.best), r: 4 }));
        const lastI = t.map((v, i) => (v == null ? -1 : i)).filter(i => i >= 0).at(-1);
        labels.push({ x0: x(lastI + 1), y: y(Math.min(t[lastI], yMax)), text: name(k), sub: `best ${f2(st.best)}` });
      }
      endLabels(svg, labels, width - m.r + 10);

      bindCrosshair(svg, {
        xs: S.laps.map(l => x(l)), top: m.t, bottom: H - m.b, left: m.l, right: width - m.r,
        content: i => {
          const lap = S.laps[i];
          const order = S.karts.filter(k => S.times[k][i] != null).sort((a, b) => S.times[a][i] - S.times[b][i]);
          const flag = (CONFIG.yellowFlags[sessionId] || []).includes(lap) ? ' · yellow flag' : '';
          return {
            title: `${sessionId} · lap ${lap}${flag}`,
            rows: order.map(k => ({ cls: role(k), value: f2(S.times[k][i]), label: name(k), em: role(k) !== 'ctx' })),
            dots: order.filter(k => role(k) !== 'ctx' && S.times[k][i] <= yMax).map(k => ({ y: y(S.times[k][i]), cls: role(k) })),
          };
        },
      });
      return svg;
    },
    table: () => {
      const S = D.sessions[sessionId];
      return {
        cols: [{ label: 'Lap', num: true, get: l => l }, ...S.karts.map(k => ({ label: name(k), num: true, get: l => f2(S.times[k][l - 1]), role: k }))],
        rows: S.laps,
      };
    },
  };
}
CHARTS['race-laps'] = lapChart('Race', { full: true });
CHARTS['training-laps'] = lapChart('Training');
CHARTS['qualifying-laps'] = lapChart('Qualifying');

// 4 ─ Pace across the day: slope chart Training → Qualifying → Race
CHARTS['pace'] = {
  section: 'Across the day',
  title: () => 'Pace through the day',
  sub: () => (state.pace === 'best' ? 'Best lap in each session' : 'Median lap in each session') + ' · lower is faster',
  tools: () => segmented('pace', [['best', 'Best lap'], ['median', 'Median lap']], state.pace, v => { state.pace = v; renderCard('pace'); }),
  legend: () => emphasisLegend('line'),
  value: (k, id) => D.sessions[id].stats[k][state.pace],
  render(width) {
    const ids = CONFIG.sessions.map(s => s.id);
    const H = 320, m = { t: 30, r: 132, b: 12, l: 44 };
    const vals = D.karts.flatMap(k => ids.map(id => this.value(k, id)));
    const tv = ticks(Math.floor(Math.min(...vals)), Math.ceil(Math.max(...vals)), 6);
    const lo = Math.min(tv[0], Math.floor(Math.min(...vals))), hi = Math.max(tv.at(-1), Math.ceil(Math.max(...vals)));
    const x = lin(0, ids.length - 1, m.l + 24, width - m.r), y = lin(lo, hi, H - m.b, m.t);
    const svg = svgRoot(width, H, 'Lap time per driver in Training, Qualifying and Race.');
    yGrid(svg, tv, y, m.l, width - m.r + 8, t => `${t}`);
    ids.forEach((id, i) => {
      svg.append(sv('line', { class: 'axisline', x1: Math.round(x(i)) + 0.5, x2: Math.round(x(i)) + 0.5, y1: m.t, y2: H - m.b }));
      svg.append(sv('text', { class: 'tick', x: x(i), y: m.t - 12, 'text-anchor': 'middle' }, id));
    });
    const labels = [];
    for (const k of drawOrder(D.karts)) {
      const cls = role(k), pts = ids.map((id, i) => ({ x: x(i), y: y(this.value(k, id)) }));
      svg.append(sv('path', { class: `line s-${cls}${cls === 'ctx' ? ' ctx' : ''}`, d: linePath(pts) }));
      if (cls === 'ctx') continue;
      pts.forEach(p => svg.append(sv('circle', { class: `f-${cls} ring`, cx: p.x, cy: p.y, r: 4 })));
      labels.push({ x0: pts.at(-1).x, y: pts.at(-1).y, text: name(k), sub: f2(this.value(k, 'Race')) });
    }
    endLabels(svg, labels, width - m.r + 14);
    bindCrosshair(svg, {
      xs: ids.map((_, i) => x(i)), top: m.t, bottom: H - m.b, left: m.l, right: width - m.r + 8,
      content: i => {
        const id = ids[i], order = [...D.karts].sort((a, b) => this.value(a, id) - this.value(b, id));
        return {
          title: `${id} · ${state.pace === 'best' ? 'best lap' : 'median lap'}`,
          rows: order.map(k => ({ cls: role(k), value: f2(this.value(k, id)), label: name(k), em: role(k) !== 'ctx' })),
          dots: order.filter(k => role(k) !== 'ctx').map(k => ({ y: y(this.value(k, id)), cls: role(k) })),
        };
      },
    });
    return svg;
  },
  table() {
    const ids = CONFIG.sessions.map(s => s.id);
    return {
      cols: [{ label: 'Driver', get: k => name(k) }, ...ids.map(id => ({ label: id, num: true, get: k => f2(this.value(k, id)) })),
        { label: 'Training → Race', num: true, get: k => `${signed(this.value(k, 'Race') - this.value(k, 'Training'))} s` }],
      rows: D.karts, key: k => k,
    };
  },
};

// 5 ─ Race consistency: horizontal box plots of the running laps
CHARTS['consistency'] = {
  section: 'Across the day',
  title: () => 'Race consistency',
  sub: () => 'Spread of race laps 2–17, steadiest first',
  legend: () => emphasisLegend('rect'),
  note: () => 'Box: middle half of the laps, with the median as a gap. Whiskers reach the slowest and fastest laps within 1.5× the box width; dots beyond them are outlier laps. σ is the standard deviation.',
  rows: () => D.karts.filter(k => D.sessions.Race.stats[k].std != null).sort((a, b) => D.sessions.Race.stats[a].std - D.sessions.Race.stats[b].std),
  render(width) {
    const rows = this.rows(), R = D.sessions.Race.stats;
    const rowH = 28, bh = 14, m = { t: 4, r: 64, b: 28, l: 84 };
    const H = m.t + rows.length * rowH + m.b;
    const all = rows.flatMap(k => R[k].runValues);
    const lo = Math.floor(Math.min(...all)), hi = Math.ceil(Math.max(...all));
    const x = lin(lo, hi, m.l, width - m.r);
    const svg = svgRoot(width, H, 'Race lap time spread per driver.');
    for (const t of ticks(lo, hi, 7)) {
      svg.append(sv('line', { class: 'gridline', x1: Math.round(x(t)) + 0.5, x2: Math.round(x(t)) + 0.5, y1: m.t, y2: H - m.b }));
      svg.append(sv('text', { class: 'tick', x: x(t), y: H - m.b + 18, 'text-anchor': 'middle' }, `${t} s`));
    }
    rows.forEach((k, i) => {
      const s = R[k], cls = role(k), y0 = m.t + i * rowH, cy = y0 + rowH / 2;
      const iqr = s.q3 - s.q1;
      const inside = s.runValues.filter(v => v >= s.q1 - 1.5 * iqr && v <= s.q3 + 1.5 * iqr);
      const wLo = Math.min(...inside), wHi = Math.max(...inside);
      const outliers = s.runValues.filter(v => v < wLo || v > wHi);
      if (cls !== 'ctx') svg.append(sv('rect', { class: 'row-wash', x: 0, y: y0 + 1, width, height: rowH - 2, rx: 6 }));
      svg.append(sv('text', { class: 'lbl' + (cls !== 'ctx' ? ' strong' : ''), x: m.l - 10, y: cy + 4, 'text-anchor': 'end' }, name(k)));
      const g = sv('g', { class: 'mark' });
      g.append(sv('line', { class: `s-${cls}`, 'stroke-width': 1.5, x1: x(wLo), x2: x(wHi), y1: cy, y2: cy }));
      g.append(sv('rect', { class: `f-${cls}`, x: x(s.q1), y: cy - bh / 2, width: Math.max(2, x(s.q3) - x(s.q1)), height: bh, rx: 3 }));
      g.append(sv('line', { class: 'median', x1: x(s.runMedian), x2: x(s.runMedian), y1: cy - bh / 2, y2: cy + bh / 2 }));
      outliers.forEach(v => g.append(sv('circle', { class: `f-${cls} ring`, cx: x(v), cy, r: 4 })));
      svg.append(g);
      svg.append(sv('text', { class: 'lbl2', x: width - m.r + 12, y: cy + 4 }, `σ ${f2(s.std)}`));
      const hit = sv('rect', { class: 'hit', x: 0, y: y0, width, height: rowH });
      svg.append(hit);
      bindMark(hit, [g], () => ({
        title: `${name(k)} · race laps 2–${D.sessions.Race.laps.length}`,
        rows: [
          { value: secs(s.runMedian), label: 'median lap' },
          { value: `${f2(s.q1)}–${f2(s.q3)}`, label: 'middle half of laps' },
          { value: `${f2(s.std)} s`, label: 'standard deviation' },
          { value: secs(Math.min(...s.runValues)), label: 'fastest' },
          { value: secs(Math.max(...s.runValues)), label: 'slowest' },
        ],
      }));
    });
    return svg;
  },
  table() {
    const R = D.sessions.Race.stats;
    return {
      cols: [
        { label: 'Driver', get: k => name(k) },
        { label: 'σ', num: true, get: k => f2(R[k].std) },
        { label: 'Median', num: true, get: k => f2(R[k].runMedian) },
        { label: 'Lower quartile', num: true, get: k => f2(R[k].q1) },
        { label: 'Upper quartile', num: true, get: k => f2(R[k].q3) },
        { label: 'Fastest', num: true, get: k => f2(Math.min(...R[k].runValues)) },
        { label: 'Slowest', num: true, get: k => f2(Math.max(...R[k].runValues)) },
      ],
      rows: this.rows(), key: k => k,
    };
  },
};

// 6 ─ All numbers in one sortable table
CHARTS['results'] = {
  section: 'All numbers',
  full: true,
  tableOnly: true,
  title: () => 'Results',
  sub: () => 'Click a column to sort · small numbers are the best-lap rank in that session',
  render: null,
  table() {
    const R = D.sessions.Race.stats, T = D.sessions.Training.stats, Q = D.sessions.Qualifying.stats;
    const byK = Object.fromEntries(D.classification.map(r => [r.k, r]));
    const rows = D.karts.map(k => ({
      k, pos: byK[k].pos, grid: D.gridPos[k], total: byK[k].lapsDown ? Infinity : byK[k].total, gap: byK[k].gap,
      lapsDown: byK[k].lapsDown, rBest: R[k].best, rMed: R[k].runMedian, rStd: R[k].std, qBest: Q[k].best, tBest: T[k].best,
    }));
    const cols = [
      { key: 'pos', label: 'Pos', num: true, get: r => r.pos },
      { key: 'grid', label: 'Grid', num: true, get: r => `P${r.grid}` },
      { key: 'name', label: 'Driver', get: r => `${name(r.k)} (${r.k})`, sortVal: r => name(r.k) },
      { key: 'total', label: 'Race time', num: true, get: r => clock(byK[r.k].total) + (r.lapsDown ? ` (${r.lapsDown} lap down)` : '') },
      { key: 'gap', label: 'Gap', num: true, get: r => (r.pos === 1 || r.lapsDown ? '—' : r.gap === 0 ? 'dead heat' : `+${r.gap.toFixed(2)}`), sortVal: r => (r.lapsDown ? Infinity : r.gap) },
      { key: 'rBest', label: 'Race best', num: true, get: r => f2(r.rBest), rank: r => D.rank.Race[r.k] },
      { key: 'rMed', label: 'Race median', num: true, get: r => f2(r.rMed) },
      { key: 'rStd', label: 'Race σ', num: true, get: r => f2(r.rStd) },
      { key: 'qBest', label: 'Qualifying best', num: true, get: r => f2(r.qBest), rank: r => D.rank.Qualifying[r.k] },
      { key: 'tBest', label: 'Training best', num: true, get: r => f2(r.tBest), rank: r => D.rank.Training[r.k] },
    ];
    const col = cols.find(c => c.key === state.sort.key) || cols[0];
    const sv_ = col.sortVal || (r => r[col.key]);
    rows.sort((a, b) => (sv_(a) > sv_(b) ? 1 : sv_(a) < sv_(b) ? -1 : 0) * state.sort.dir);
    return { cols, rows, key: r => r.k, sortable: true };
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Rendering
// ─────────────────────────────────────────────────────────────────────────────
function segmented(id, options, current, onPick) {
  const wrap = el('div', { class: 'seg', role: 'group' });
  for (const [value, label] of options) {
    const b = el('button', { type: 'button', 'aria-pressed': String(value === current) }, label);
    b.addEventListener('click', () => onPick(value));
    wrap.append(b);
  }
  return wrap;
}

function renderLegend(items) {
  const box = el('div', { class: 'legend' });
  for (const it of items) {
    const item = el('span', { class: 'item' });
    item.append(el('span', { class: `key ${it.cls}${it.shape === 'rect' ? ' rect' : ''}` }), document.createTextNode(it.label));
    box.append(item);
  }
  return box;
}

function renderTable(spec, id) {
  const wrap = el('div', { class: 'table-wrap' });
  if (!spec.cols.length) return wrap;
  const table = el('table');
  const thead = el('thead'), hr = el('tr');
  for (const c of spec.cols) {
    const th = el('th', { class: (c.num ? 'num' : '') + (spec.sortable ? ' sortable' : ''), scope: 'col' }, c.label);
    if (spec.sortable) {
      if (state.sort.key === c.key) th.setAttribute('aria-sort', state.sort.dir > 0 ? 'ascending' : 'descending');
      th.tabIndex = 0;
      const sort = () => { state.sort = { key: c.key, dir: state.sort.key === c.key ? -state.sort.dir : 1 }; renderCard(id); };
      th.addEventListener('click', sort);
      th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sort(); } });
    }
    if (c.role) th.classList.add(`${role(c.role)}-col`);
    hr.append(th);
  }
  thead.append(hr); table.append(thead);
  const tbody = el('tbody');
  for (const r of spec.rows) {
    const tr = el('tr');
    const k = spec.key ? spec.key(r) : null;
    if (k && role(k) !== 'ctx') tr.className = `${role(k)}-row`;
    for (const c of spec.cols) {
      const td = el('td', { class: c.num ? 'num' : '' }, String(c.get(r)));
      if (c.rank) { const rk = c.rank(r); if (rk) td.append(el('span', { class: 'rank' }, `P${rk}`)); }
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody); wrap.append(table);
  return wrap;
}

function renderCard(id) {
  const def = CHARTS[id], card = document.getElementById(`card-${id}`);
  if (!card) return;
  hideTip();
  $('.card-title', card).textContent = def.title();
  $('.sub', card).textContent = def.sub();
  const tools = $('.card-tools', card);
  tools.replaceChildren();
  if (def.tools) tools.append(def.tools());
  const view = def.tableOnly ? 'table' : (state.view[id] || 'chart');
  if (!def.tableOnly) {
    tools.append(segmented(id, [['chart', 'Chart'], ['table', 'Table']], view, v => { state.view[id] = v; renderCard(id); }));
  }
  const legendSlot = $('.legend-slot', card);
  legendSlot.replaceChildren();
  if (view === 'chart' && def.legend) legendSlot.append(renderLegend(def.legend()));
  const body = $('.chart', card);
  body.replaceChildren();
  if (view === 'chart') body.append(def.render(Math.max(280, Math.floor(body.clientWidth))));
  else body.append(renderTable(def.table(), id));
  $('.note', card).textContent = view === 'chart' && def.note ? def.note() : '';
}

function renderAll() { Object.keys(CHARTS).forEach(renderCard); }

// ─────────────────────────────────────────────────────────────────────────────
// Page scaffold: headline numbers, filters, cards
// ─────────────────────────────────────────────────────────────────────────────
function tile({ label, value, detail, hero = false }) {
  const t = el('div', { class: 'tile' + (hero ? ' hero' : '') });
  t.append(el('div', { class: 'label' }, label), el('div', { class: 'value' }, value));
  const d = el('div', { class: 'detail' });
  for (const part of detail) d.append(typeof part === 'string' ? document.createTextNode(part) : part);
  t.append(d);
  return t;
}
const who = text => el('span', { class: 'who' }, text);

function headline() {
  const S = D.sessions, karts = D.karts, c = D.classification;
  const second = c[1];
  const pole = karts.reduce((b, k) => (S.Qualifying.stats[k].best < S.Qualifying.stats[b].best ? k : b));
  let fastest = null;
  for (const { id } of CONFIG.sessions) for (const k of karts) {
    const s = S[id].stats[k];
    if (s.best != null && (!fastest || s.best < fastest.t)) fastest = { k, id, t: s.best, lap: s.bestLap };
  }
  const steadiest = CHARTS.consistency.rows()[0];
  const avgBest = id => mean(karts.map(k => S[id].stats[k].best));
  const gain = avgBest('Race') - avgBest('Training');

  const improved = karts.map(k => ({ k, d: S.Race.stats[k].best - S.Training.stats[k].best })).sort((a, b) => a.d - b.d)[0];
  let closest = null;
  for (let i = 2; i < c.length; i++) { // the fight for the win is in the hero tile
    if (c[i].lapsDown || c[i - 1].lapsDown) continue;
    const d = c[i].total - c[i - 1].total;
    if (!closest || d < closest.d) closest = { a: c[i - 1], b: c[i], d };
  }
  let odd = null;
  for (const { id } of CONFIG.sessions) for (const k of karts) {
    const s = S[id].stats[k];
    S[id].times[k].forEach((t, i) => {
      if (t == null || (id === 'Race' && i === 0)) return;
      const over = t - s.median;
      if (!odd || over > odd.over) odd = { k, id, lap: i + 1, t, over };
    });
  }

  const frag = document.createDocumentFragment();
  frag.append(el('h2', {}, 'The day in numbers'));
  const row1 = el('div', { class: 'tiles' });
  row1.append(
    tile({ hero: true, label: `Race winner · ${name(D.winner.k)} (${D.winner.k})`, value: clock(D.winner.total),
      detail: second.gap === 0
        ? [`${D.maxLaps} laps · `, who(`dead heat with ${name(second.k)}`), ' · classified first on the timesheet']
        : [`${D.maxLaps} laps · `, who(`${second.gap.toFixed(2)} s`), ` ahead of ${name(second.k)}`] }),
    tile({ label: 'Pole position', value: secs(S.Qualifying.stats[pole].best), detail: [who(name(pole)), ` · Qualifying lap ${S.Qualifying.stats[pole].bestLap}`] }),
    tile({ label: 'Fastest lap of the day', value: secs(fastest.t), detail: [who(name(fastest.k)), ` · ${fastest.id} lap ${fastest.lap}`] }),
    tile({ label: 'Field got faster', value: `${signed(gain)} s`, detail: [`Average best lap, Training ${f2(avgBest('Training'))} → Race ${f2(avgBest('Race'))}`] }),
    tile({ label: 'Steadiest in the race', value: `σ ${f2(D.sessions.Race.stats[steadiest].std)} s`, detail: [who(name(steadiest)), ' · laps 2–17'] }),
  );
  frag.append(row1);
  const row2 = el('div', { class: 'tiles three', style: 'margin-top:16px' });
  row2.append(
    tile({ label: 'Most improved', value: `${signed(improved.d)} s`, detail: [who(name(improved.k)), ` · best lap ${f2(S.Training.stats[improved.k].best)} → ${f2(S.Race.stats[improved.k].best)}`] }),
    tile({ label: 'Closest fight behind the leaders', value: `${closest.d.toFixed(2)} s`, detail: [who(name(closest.a.k)), ` P${closest.a.pos} vs `, who(name(closest.b.k)), ` P${closest.b.pos} after ${D.maxLaps} laps`] }),
    tile({ label: 'Slowest lap of the day', value: secs(odd.t), detail: [who(name(odd.k)), ` · ${odd.id} lap ${odd.lap}, ${odd.over.toFixed(1)} s slower than a typical lap`] }),
  );
  frag.append(row2);
  return frag;
}

function filters() {
  const bar = el('div', { class: 'filters', role: 'group', 'aria-label': 'Driver selection' });
  const mk = (label, keyCls, id, allowNone) => {
    const lab = el('label');
    lab.append(el('span', { class: `key ${keyCls}` }), document.createTextNode(label));
    const sel = el('select', { id });
    if (allowNone) sel.append(el('option', { value: '' }, 'Nobody'));
    for (const k of D.karts) sel.append(el('option', { value: k }, `${name(k)} (${k})`));
    lab.append(sel);
    return { lab, sel };
  };
  const a = mk('Highlight', 'hl', 'f-hl', false), b = mk('Compare with', 'cmp', 'f-cmp', true);
  a.sel.value = state.hl; b.sel.value = state.cmp || '';
  a.sel.addEventListener('change', () => { state.hl = a.sel.value; if (state.cmp === state.hl) { state.cmp = null; b.sel.value = ''; } renderAll(); });
  b.sel.addEventListener('change', () => { state.cmp = b.sel.value && b.sel.value !== state.hl ? b.sel.value : null; b.sel.value = state.cmp || ''; renderAll(); });
  bar.append(a.lab, b.lab);
  return bar;
}

function cardShell(id) {
  const def = CHARTS[id];
  const card = el('section', { class: 'card' + (def.full ? ' full' : ''), id: `card-${id}` });
  const head = el('div', { class: 'card-head' });
  const titles = el('div');
  titles.append(el('h3', { class: 'card-title' }), el('p', { class: 'sub' }));
  head.append(titles, el('div', { class: 'card-tools' }));
  card.append(head, el('div', { class: 'legend-slot' }), el('div', { class: 'chart' }), el('p', { class: 'note' }));
  return card;
}

function scaffold() {
  const app = $('#app');
  app.replaceChildren(filters(), headline());
  let grid = null, section = null;
  for (const id of Object.keys(CHARTS)) {
    const def = CHARTS[id];
    if (def.section !== section) {
      section = def.section;
      app.append(el('h2', {}, section));
      grid = el('div', { class: 'grid' });
      app.append(grid);
    }
    grid.append(cardShell(id));
  }
  renderAll();
  let lastW = innerWidth, raf = 0;
  addEventListener('resize', () => {
    if (innerWidth === lastW) return;
    lastW = innerWidth; cancelAnimationFrame(raf); raf = requestAnimationFrame(renderAll);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Theme switch (Auto follows the operating system)
// ─────────────────────────────────────────────────────────────────────────────
function initTheme() {
  const buttons = [...document.querySelectorAll('#theme button')];
  const current = () => document.documentElement.dataset.theme || 'auto';
  const sync = () => buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeValue === current())));
  buttons.forEach(b => b.addEventListener('click', () => {
    const v = b.dataset.themeValue;
    if (v === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v;
    try { localStorage.setItem('karting-theme', v); } catch (e) { /* private mode */ }
    sync();
  }));
  sync();
}

// ─────────────────────────────────────────────────────────────────────────────
// Boot
// ─────────────────────────────────────────────────────────────────────────────
(async function boot() {
  initTheme();
  try {
    const raw = {};
    await Promise.all(CONFIG.sessions.map(async s => {
      const res = await fetch(s.file);
      if (!res.ok) throw new Error(`${s.file}: HTTP ${res.status}`);
      raw[s.id] = parseCsv(await res.text());
    }));
    D = buildModel(raw);
    scaffold();
  } catch (err) {
    const box = $('#app');
    box.replaceChildren(
      el('p', { class: 'empty' }, `Could not load the lap times (${err.message}).`),
      el('p', { class: 'empty', style: 'padding-top:0' }, 'The page reads chrono1.csv, chrono2.csv and race.csv next to it, so it has to be served over HTTP, for example with “python -m http.server” in this folder, not opened as a file.'),
    );
  }
})();
