// The landscape. Time runs left to right, every project is a ridge of hills, and a palace stands wherever work was done.
// From far away a session is one window. Come closer and its walls open on the doors and pictures inside.
import { html, useLayoutEffect, useRef, useState } from './vendor/preact-htm.js';
import { Mark, arch, plain, useData, useSize } from './parts.js';
import { Battlement, Dome, Pavilion, Slit, Window } from './palace.js';
import { DoorSet, Frame } from './room.js';
import { HOUR, link, times } from './dates.js';

const clamp = (v, low, high) => Math.max(low, Math.min(high, v)), mix = (a, b, t) => a + (b - a) * t;
const soft = (v) => { const t = clamp(v, 0, 1); return t * t * (3 - 2 * t); };
const still = matchMedia('(prefers-reduced-motion: reduce)');
const NEAREST = 4 * 60, CLOSE = 90 / HOUR; // the closest you can zoom, in seconds across; and the scale, in pixels a second, at which projects gather on one level

/* ---------- Where things stand ---------- */

const unfold = (long) => soft((long - 70) / 460); // 0: still a window. 1: a hall you can look into

// Put sessions along one ridge. They stand where they happened; any that would overlap go on top as another storey.
function stack(items, u, tall) {
  const placed = [];
  for (const i of items) {
    const open = unfold(i.long), w = Math.max(u, i.long), small = w < u * 1.5, h = mix(u * 1.4, tall, open), held = i.s.room.decisions + i.s.room.runs;
    let x = i.x, floor = 0;
    for (let tries = 0; tries < 24; tries++) {
      let column = null, far = -Infinity;
      floor = 0;
      for (let n = Math.max(0, placed.length - 14); n < placed.length; n++) {
        const p = placed[n];
        if (Math.abs(p.x - x) >= (p.w + w) / 2 - 1) continue;
        if (small && p.small && p.x !== x) { column = p; break; }
        floor = Math.max(floor, p.floor + p.h); far = Math.max(far, p.x);
      }
      if (column) { x = column.x; continue; } // line up with the window below
      if (!small || floor < u * 6) break;
      x = far + u; floor = 0; // five storeys is enough: start another tower
    }
    placed.push({ ...i, x, w, h, floor, small, open, held, roof: mix(u * (held >= 4 ? 1.15 : held ? 0.85 : 0.3), 62, open) });
  }
  return placed;
}
// Then see which have something on top of them, and which have room for a wing.
const finish = (placed, u) => placed.map((p, n) => {
  let covered = false, free = p.small && p.floor < 1 && p.held > 1;
  for (let m = Math.max(0, n - 8); m < Math.min(placed.length, n + 20); m++) {
    const q = placed[m], away = Math.abs(q.x - p.x);
    if (m === n) continue;
    if (q.floor >= p.floor + p.h - 1 && away < (p.w + q.w) / 2 - 1) covered = true;
    if (away - q.w / 2 <= u * 2.1) free = false;
  }
  p.covered = covered; p.wings = free ? (p.held > 3 ? 2 : 1) : 0;
  return p;
});

// How far down each ridge has to be. A building may stand in front of the hills behind it, but not in front of another building.
function terrace(rows, u, width, first) {
  const step = 8, taken = new Float32Array(Math.ceil(width / step) + 2), at = [], cell = (x) => clamp(Math.floor(x / step), 0, taken.length - 1);
  rows.forEach((row, i) => {
    const spans = row.map((p) => [cell(p.x - p.w / 2 - u * (p.wings > 1 ? 1 : 0.2)), cell(p.x + p.w / 2 + u * (p.wings ? 1 : 0.2)), p.floor + p.h + p.roof * 0.7 + u * 0.5]);
    let y = i ? at[i - 1] + 21 : first; // room for its name
    for (const [l, r, tall] of spans) for (let c = l; c <= r; c++) y = Math.max(y, taken[c] + tall);
    for (const [l, r] of spans) taken.fill(y, l, r + 1);
    at.push(y);
  });
  return at;
}

// The whole picture for one view. The same view always gives the same picture; the scene then eases from one to the next.
// On a stage, behind an update, it is always one skyline, with windows as wide as `stage` says.
function compose(lanes, cam, width, height, sky, stage) {
  const px = width / (cam.b - cam.a), room = height - sky - 30, close = Boolean(stage) || px >= CLOSE;
  const seen = (items) => items.map((s) => ({ s, x: ((s.started + s.ended) / 2 - cam.a) * px, long: (s.ended - s.started) * px })).filter((i) => i.x + Math.max(60, i.long / 2) > -10 && i.x - Math.max(60, i.long / 2) < width + 10);
  const near = close ? [seen(lanes.flatMap((l) => l.items).sort((a, b) => a.started - b.started))] : lanes.map((l) => seen(l.items));
  const attempt = (n) => {
    const k = 0.94 ** n, u = Math.max(11, Math.min(stage || 52, width / 7) * k), rows = near.map((items) => finish(stack(items, u, Math.max(u * 1.4, Math.min(340, room * 0.84) * k)), u));
    const at = terrace(rows, u, width, close ? 21 : 78), total = at[at.length - 1]; // 78: the hills behind stay below the words in the sky
    return { u, rows, at, total, fits: total <= room || u <= 11 };
  };
  // Find the largest size at which everything fits.
  let best = attempt(0), low = 0, high = 30;
  while (!best.fits && high - low > 1) { const n = (low + high) >> 1, found = attempt(n); if (found.fits) high = n; else low = n; if (high - low <= 1) best = high === n ? found : attempt(high); }
  const { u, rows, at, total } = best, loose = close ? 1 : clamp(room / total, 0, 1.4), ground = height - (close ? 18 : 34), y = [];
  if (close) lanes.forEach((_, i) => { y[i] = ground + 4 - (lanes.length - 1 - i) * Math.min(20, 130 / lanes.length); });
  else lanes.forEach((_, i) => { y[i] = ground - (total - at[i]) * loose; });
  return { u, close, ground, y, rise: u * 0.62, items: rows.flatMap((row, i) => row.map((p) => ({ ...p, lane: close ? lanes.findIndex((l) => l.name === p.s.lane) : i }))) };
}

/* ---------- Moving about ---------- */

// Fly from one view to another: pull back, travel, come closer, at a speed that feels constant (van Wijk and Nuij, 2003).
function flight(from, to) {
  const w0 = from.b - from.a, w1 = to.b - to.a, u0 = (from.a + from.b) / 2, d = (to.a + to.b) / 2 - u0, rho = 1.3, r2 = rho * rho;
  if (Math.abs(d) < w0 * 1e-4) return { length: Math.abs(Math.log(w1 / w0)) / rho, at: (s) => [u0 + d * s, w0 * (w1 / w0) ** s] };
  const r = (w, sign) => { const b = (w1 * w1 - w0 * w0 + sign * r2 * r2 * d * d) / (2 * w * r2 * Math.abs(d)); return Math.log(Math.sqrt(b * b + 1) - b); }, r0 = r(w0, 1), length = (r(w1, -1) - r0) / rho;
  return { length, at: (s) => { const q = rho * s * length + r0; return [u0 + (Math.sign(d) * w0 / r2) * (Math.cosh(r0) * Math.tanh(q) - Math.sinh(r0)), (w0 * Math.cosh(r0)) / Math.cosh(q)]; } };
}

/* ---------- Hills and sky ---------- */

const wave = (x, seed) => Math.sin(x / 173 + seed * 5.1) * 0.9 + Math.sin(x / 71 + seed * 2.3) * 0.42 + Math.sin(x / 37 + seed * 9.7) * 0.12;
const chance = (n, seed) => { const v = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453; return v - Math.floor(v); };
const cypress = (x, y, h) => `M${x.toFixed(1)} ${y.toFixed(1)}c${-h * 0.24} ${-h * 0.2} ${-h * 0.13} ${-h * 0.76} 0 ${-h}c${h * 0.13} ${h * 0.24} ${h * 0.24} ${h * 0.8} 0 ${h}Z`;
// A ridge swells under each building on it. Worked out once for the whole width, then read off: 0 is the open slope, 1 the top.
function lift(row, width) {
  const step = 6, low = new Float32Array(Math.ceil(width / step) + 4).fill(1);
  for (const p of row) {
    const half = Math.max(0, p.w / 2 - 6), end = Math.min(low.length - 1, Math.ceil((p.x + half + 130) / step));
    for (let i = Math.max(0, Math.floor((p.x - half - 130) / step)); i <= end; i++) { const away = (Math.abs(i * step - p.x) - half) / 130; if (away < 1) low[i] *= away <= 0 ? 0 : (1 - Math.cos(Math.PI * away)) / 2; }
  }
  return (x) => { const at = clamp(x / step, 0, low.length - 1.01), i = Math.floor(at); return 1 - mix(low[i], low[i + 1], at - i); };
}
// Trees keep to their hill as it goes by.
function grove(width, f, drift, seed, tall) {
  let d = '';
  for (let n = Math.floor(drift / 128) - 1; n * 128 - drift < width + 40; n++) {
    if (chance(n, seed) < 0.42) continue;
    const x = n * 128 + chance(n, seed + 1) * 90 - drift;
    for (let j = 0; j <= chance(n, seed + 2) * 3; j++) d += cypress(x + j * tall * 0.34, f(x + j * tall * 0.34) + 4, tall * (0.62 + chance(n + j, seed + 3) * 0.5));
  }
  return d;
}
const trace = (width, height, f, step = 13) => { let d = `M-4 ${height}`; for (let x = -4; x <= width + step; x += step) d += `L${x} ${f(x).toFixed(1)}`; return `${d}V${height}Z`; };

// How the sky looks at an hour of the day: how much of each painted sky to show over the sunset that is always there.
const skies = (hour) => ({ night: 1 - soft((hour - 4.6) / 1.6) + soft((hour - 19.6) / 1.8), dawn: soft((hour - 4.8) / 1.4) * (1 - soft((hour - 8) / 2.2)), noon: soft((hour - 7.6) / 2.6) * (1 - soft((hour - 15.6) / 2.6)) });
const put = ([x, y]) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;

// `arc` is where the sun goes: from how far across to how far across, how high it climbs, and where it rises.
function Sky({ hour, near, width, horizon, arc: [from, to, crown, rise] }) {
  const orbit = (part) => [width * mix(from, to, part), rise - Math.sin(Math.PI * part) * (rise - crown)];
  const s = skies(hour), rest = [width * 0.77, horizon - 40], sun = orbit(clamp((hour - 6) / 12, -0.4, 1.4));
  return html`<div class="skies" aria-hidden="true" style=${{ height: `${Math.round(horizon + 24)}px` }}><i class="dusk" /><i class="night" style=${{ opacity: s.night * near }} /><i class="dawn" style=${{ opacity: s.dawn * near }} /><i class="noon" style=${{ opacity: s.noon * near }} />
    <b class="sun" style=${{ transform: put(rest.map((v, i) => mix(v, sun[i], near))) }} /><b class="moon" style=${{ transform: put(orbit(((hour + 6) % 24) / 12)), opacity: near * soft(s.night * 2) }} /></div>`;
}

/* ---------- Buildings ---------- */

const Tower = ({ p, u, onPoint, href }) => {
  if (u < 17) { // a wall, a roof and a window are all there is room for
    const { w, h, held } = p, eave = p.covered ? `H${w}` : `H-1V${-h - 1}H${w * 0.2}${held ? `Q${-w * 0.02} ${-h - u * 0.5} ${w / 2} ${-h - u * (held >= 4 ? 0.95 : 0.62)}Q${w * 1.02} ${-h - u * 0.5} ${w * 0.8} ${-h - 1}` : ''}H${w + 1}V${-h}H${w}`;
    return html`<g><path class="stone" d=${`M0 ${p.floor < 1 ? 7 : 0.5}V${-h}${eave}V${p.floor < 1 ? 7 : 0.5}Z`} /><path class="shade" d=${`M${w - 1.6} ${-h}h1.6v${h + (p.floor < 1 ? 7 : 0.5)}h-1.6Z`} /><${Slit} room=${p.s.room} x=${(w - u) / 2} y=${-h} u=${u} href=${href} onPoint=${onPoint} /></g>`;
  }
  const { w, h, s } = p, top = -h, side = (w - u) / 2, wide = p.held >= 4, tall = u * 0.82, wings = [w - 1, -u * 0.78].slice(0, p.wings);
  return html`<g>
    ${p.floor < 1 && html`<path class="tree" d=${cypress(-u * (p.wings > 1 ? 1.06 : 0.3), 6, u * (0.86 + (p.held % 3) * 0.12)) + (p.wings ? cypress(w + u * 1.08, 6, u * 0.74) : '')} />`}
    ${wings.map((x) => html`<g><${Dome} cx=${x + u * 0.4} y=${-tall + 1} w=${u * 0.42} h=${u * 0.34} /><rect class="stone" x=${x} y=${-tall} width=${u * 0.79} height=${tall + 8} /><rect class="shade" x=${x + u * 0.68} y=${-tall} width=${u * 0.11} height=${tall + 8} />
      <path class="stone" d="M${x - u * 0.05} ${-tall + 1}h${u * 0.89}v${-u * 0.07}h${-u * 0.89}Z" /><path class="blind" d=${arch('claude', x + u * 0.13, -u * 0.58, u * 0.22, u * 0.46) + arch('claude', x + u * 0.43, -u * 0.58, u * 0.22, u * 0.46)} /></g>`)}
    ${!p.covered && html`<g><path class="stone" d="M${-u * 0.13} ${top + 1}L${-u * 0.03} ${top - u * 0.13}H${w + u * 0.03}L${w + u * 0.13} ${top + 1}Z" />
      ${wide ? html`<${Dome} cx=${w / 2} y=${top - u * 0.1} w=${u * 0.98} h=${u * 0.82} />` : p.held ? html`<${Pavilion} cx=${w / 2} y=${top - u * 0.1} w=${u * 0.6} />` : html`<${Battlement} x=${0} y=${top - u * 0.1} w=${w} u=${u * 0.8} />`}</g>`}
    <rect class="stone" y=${top} width=${w} height=${h + (p.floor < 1 ? 8 : 0.5)} /><rect class="shade" x=${w - u * 0.13} y=${top} width=${u * 0.13} height=${h + (p.floor < 1 ? 8 : 0.5)} />
    <rect class="ledge" x="-1" y=${-1.5} width=${w + 2} height="2" />
    <${Window} room=${s.room} x=${side} y=${top - u * 0.02} u=${u} onPoint=${onPoint} href=${href} plainly=${u < 24} /></g>`;
};

const gate = (x, y, w, h, r) => { const c = Math.min(r, w / 2, h * 0.7); return `M${x} ${y + h}V${y + c}A${c} ${c} 0 0 1 ${x + c} ${y}H${x + w - c}A${c} ${c} 0 0 1 ${x + w} ${y + c}V${y + h}Z`; };

// The measures of a hall: how thick its walls are, and the opening you look through. It never draws far outside the picture.
function inside(p, u, width) {
  const left = Math.max(p.x - p.w / 2, -90), right = Math.min(p.x + p.w / 2, width + 90), side = mix(u * 0.22, 13, p.open), lintel = mix(u * 0.24, p.h > 210 ? 48 : 34, p.open), foot = mix(u * 0.3, 9, p.open);
  return { left, right, l: left + side, r: right - side, top: lintel, floor: foot };
}
const Hall = ({ p, u, width, base, onPoint, href }) => {
  const { left, right, l, r, top, floor } = inside(p, u, width), y = base - p.h, w = right - left, mouth = gate(l, y + top, r - l, p.h - top - floor, 34), big = Math.min(u * 1.5, p.h * 0.34), ends = [p.x - p.w / 2 + big * 0.7, p.x + p.w / 2 - big * 0.7];
  return html`<g>${!p.covered && html`<g><${Battlement} x=${left} y=${y} w=${w} u=${40} /><${Dome} cx=${p.x} y=${y - 1} w=${big * 0.92} h=${big * 0.8} />${p.w > big * 5 && ends.map((x) => html`<${Pavilion} cx=${x} y=${y} w=${big * 0.62} />`)}</g>`}
    <rect class="stone" x=${left} y=${y} width=${w} height=${p.h + 8} /><rect class="shade" x=${right - 7} y=${y} width="7" height=${p.h + 8} />
    <path class="hollow deep" d=${mouth} /><path class="glass ${p.s.agent}" d=${mouth} style=${{ opacity: 1 - soft((p.w - u * 1.5) / 90) }} />
    ${p.w < 190 && html`<a href=${href} class="window ${p.s.agent}" aria-label=${`Zoom in to ${plain(p.s.title)}`} onPointerEnter=${(e) => onPoint({ room: p.s.room, x: p.x, y })} onPointerLeave=${() => onPoint(null)}><rect class="reach" x=${left} y=${y} width=${w} height=${p.h} /></a>`}</g>`;
};

// Give each thing its own room on the wall, as near as possible to the moment it happened (isotonic regression, by pooling neighbours).
function hang(things, low, high) {
  let sum = 0;
  const off = things.map((t) => { sum += t.w; return sum - t.w / 2; }), pools = [];
  if (sum > high - low) return null;
  things.forEach((t, i) => {
    pools.push([t.at - off[i], 1]);
    for (let a, b; pools.length > 1 && (a = pools[pools.length - 2])[0] > (b = pools[pools.length - 1])[0]; pools.pop()) { a[0] = (a[0] * a[1] + b[0] * b[1]) / (a[1] + b[1]); a[1] += b[1]; }
  });
  return pools.flatMap(([v, n]) => Array(n).fill(clamp(v, low, high - sum))).map((v, i) => v + off[i]);
}

const TILE = { read: 'look', search: 'look', web: 'look', edit: 'change', plan: 'change', run: 'work', agent: 'work' };

// What is in a hall: doors and pictures at their moments, a pillar at each prompt, a floor tile for each tool call.
function Contents({ p, u, width, base, X, sparks, onPoint, version, stage }) {
  const { l, r, top, floor } = inside(p, u, width), { s } = p, roomy = p.h > 190, y = base - p.h + top, tall = p.h - top - floor, data = useData(p.w > 320 && !stage ? `/api/room/${encodeURIComponent(s.id)}` : null, version);
  const low = p.x - p.w / 2 + 22, high = p.x + p.w / 2 - 22, band = roomy ? 26 : 12, ground = base - floor - band;
  const things = [...s.decisions.map((d) => ({ d, id: d.id, at: X(d.ts) })), ...s.runs.map((run) => ({ run, id: run.id, at: X((run.ts + Math.min(run.ended || run.ts, s.ended)) / 2) }))].sort((a, b) => a.at - b.at);
  const asked = roomy && data && data.events ? data.events.filter((e) => e.kind === 'prompt' && e.ts >= s.started - 1 && e.ts <= s.ended + 1).map((e) => ({ asked: e, id: e.id, at: X(e.ts), w: 34 })) : [];
  const size = (t, k) => (t.d ? Math.max(k > 0.5 ? 140 : 0, (92 + 40 * Math.min((t.d.alternatives || []).length, 4)) * k + 12) : 148 * k * 1.1 + 12);
  let spots = null, k = 0, all = things;
  for (const [scale, extra] of roomy ? [[p.h > 300 ? 0.8 : 0.62, asked], [0.62, asked], [0.62, []], [0.36, []], [0.2, []]] : [[0.36, []], [0.2, []]]) {
    all = [...things.map((t) => ({ ...t, w: size(t, scale) })), ...extra].sort((a, b) => a.at - b.at); k = scale; spots = hang(all, low, high);
    if (spots) break;
  }
  const fade = soft((p.w - 110) / 130), rows = [], tiles = {};
  if (!fade) return null;
  if (data && data.events) for (const e of data.events) if (e.kind === 'act' && e.ts >= s.started - 1 && e.ts <= s.ended + 1) {
    const x = X(e.ts), row = [0, 1, 2].find((n) => !(rows[n] > x - 7));
    if (x < Math.max(l, -10) || x > Math.min(r, width + 10) - 6 || row == null) continue;
    rows[row] = x; (tiles[e.ok === 0 ? 'failed' : TILE[e.verb] || 'other'] ||= []).push(`M${x.toFixed(1)} ${band - 9 - row * 7}h6v6h-6Z`);
  }
  const visible = spots ? all.map((t, i) => ({ ...t, x: spots[i] })).filter((t) => t.x > -200 && t.x < width + 200) : [], pillars = visible.filter((t) => t.asked);
  const name = (t, text) => (k > 0.5 ? html`<span style=${{ width: `${Math.round(Math.min(t.w - 10, 190))}px` }}>${text}</span>` : html`<span class="unseen">${text}</span>`);
  return html`<div class="inside ${s.agent}" style=${{ opacity: fade }}>
    <i class="floorboards" style=${{ left: `${l}px`, top: `${ground}px`, width: `${r - l}px`, height: `${band}px` }} />
    ${roomy && html`<svg class="tiles" style=${{ top: `${ground}px` }} width=${width} height=${band} aria-hidden="true">${Object.entries(tiles).map(([kind, d]) => html`<path class=${kind} d=${d.join('')} />`)}</svg>`}
    ${pillars.map((t, i) => { const next = pillars[i + 1], wide = (next ? next.x : r) - t.x - 34; return html`<div key=${t.id} class="pillar ${t.x - l < 46 ? 'first' : ''}" style=${{ left: `${t.x}px`, top: `${y}px`, height: `${tall - band}px` }}>${wide > 90 && html`<p style=${{ width: `${Math.min(wide, 420)}px` }}>${plain(t.asked.text)}</p>`}</div>`; })}
    ${visible.map((t) => (t.asked ? null : t.d
    ? html`<a key=${t.id} class="spot" href="/room/${encodeURIComponent(s.id)}#${t.id}" style=${{ left: `${t.x}px`, top: `${ground}px` }} onPointerEnter=${() => onPoint({ d: t.d, x: t.x, y: ground - 100 * k * 1.6 })} onPointerLeave=${() => onPoint(null)}>${name(t, plain(t.d.chosen))}<${DoorSet} d=${t.d} agent=${s.agent} k=${k} /></a>`
    : html`<a key=${t.id} class="spot hung-up" href="/run/${t.id}" style=${{ left: `${t.x}px`, top: `${ground - (roomy ? 26 : 8)}px`, '--k': k }} onPointerEnter=${() => onPoint({ run: t.run, agent: s.agent, x: t.x, y: ground - 30 - 160 * k })} onPointerLeave=${() => onPoint(null)}>${name(t, t.run.name)}<${Frame} r=${{ ...t.run, spark: sparks[t.id] }} agent=${s.agent} /></a>`))}
    ${p.w > 130 && !stage && html`<a class="lintel" href="/room/${encodeURIComponent(s.id)}" style=${{ left: `${Math.max(l, 14)}px`, top: `${base - p.h}px`, width: `${Math.min(r, width - 14) - Math.max(l, 14)}px`, height: `${top}px` }}><b>${plain(s.title)}</b>${p.w > 420 && html`<span><${Mark} agent=${s.agent} size="16" />${s.wing}</span><time>${times(s.started, s.ended)}</time>`}</a>`}</div>`;
}

/* ---------- The scene ---------- */

export function Scene({ lanes, view, whole, sky, hour, lit, stage, sparks = {}, hands, onRest, onPoint, version, children }) {
  const box = useRef(), [size, setSize] = useState(null), [, draw] = useState(0), s = useRef({ cam: null, heights: new Map(), items: new Map(), u: 30, near: 0, drift: 0, points: new Map() }).current;
  s.props = { lanes, view, whole, sky, stage, onRest, size };

  // One step of the animation: move the camera, then let everything glide to where that view wants it.
  const step = (time) => {
    const { lanes, sky, stage, size, onRest } = s.props, dt = Math.min(60, time - s.last);
    s.last = time;
    if (s.fly) {
      const part = Math.min(1, (time - s.fly.began) / s.fly.lasts), [middle, wide] = s.fly.at(part < 0.5 ? 4 * part ** 3 : 1 - (2 - 2 * part) ** 3 / 2), before = s.cam;
      s.cam = part === 1 ? s.fly.to : { a: middle - wide / 2, b: middle + wide / 2 };
      s.drift += ((s.cam.a + s.cam.b - before.a - before.b) / 2 / (s.cam.b - s.cam.a)) * size[0] * 0.2;
      if (part === 1) s.fly = null;
    } else if (s.glide) { pan(s.glide * dt); s.glide = Math.abs(s.glide) < 0.03 ? 0 : s.glide * Math.exp(-dt / 260); }
    const k = s.fresh || still.matches ? 1 : 1 - Math.exp(-dt / 95), to = compose(lanes, s.cam, size[0], size[1], sky, stage);
    let calm = true;
    const ease = (from, goal) => { const v = from == null ? goal : from + (goal - from) * k; if (Math.abs(goal - v) < 0.25) return goal; calm = false; return v; };
    s.u = ease(s.u, to.u); s.near = ease(s.near * 100, to.close * 100) / 100; s.y = to.y.map((y, i) => ease(s.heights.get(lanes[i].name), y)); s.heights = new Map(lanes.map((l, i) => [l.name, s.y[i]]));
    const kept = new Map();
    s.picture = { ...to, lanes, items: to.items.map((p) => {
      const old = s.items.get(p.s.key) || {}, true_x = ((p.s.started + p.s.ended) / 2 - s.cam.a) * (size[0] / (s.cam.b - s.cam.a)), now = { dx: ease(old.dx, p.x - true_x), floor: ease(old.floor, p.floor), h: ease(old.h, p.h) };
      kept.set(p.s.key, now);
      return { ...p, x: true_x + now.dx, floor: now.floor, h: now.h, w: p.small ? Math.max(s.u, p.long) : p.w };
    }) };
    s.items = kept; s.fresh = false;
    draw((n) => n + 1);
    if (s.fly || s.glide || !calm) return requestAnimationFrame(step);
    s.going = false;
    if (s.touched && !s.held) { clearTimeout(s.later); s.later = setTimeout(() => { if (s.going || s.held) return; s.touched = false; if (onRest) { s.told = s.cam; onRest(s.cam); } draw((n) => n + 1); }, 140); }
  };
  const go = () => { if (!s.going) { s.going = true; s.last = performance.now(); requestAnimationFrame(step); } };
  const limit = (a, b) => { // a little past either end, and never pushed back from where you already are
    const { whole } = s.props, most = (whole.b - whole.a) * 1.02, wide = clamp(b - a, NEAREST, most), spare = 0.2 * wide * (1 - wide / most), here = (s.cam.a + s.cam.b) / 2;
    const middle = clamp((a + b) / 2, Math.min(whole.a - spare, here), Math.max(whole.b + spare, here));
    return { a: middle - wide / 2, b: middle + wide / 2 };
  };
  const pan = (dx) => { const { a, b } = s.cam, by = (dx / s.props.size[0]) * (b - a), to = limit(a - by, b - by); s.drift -= ((to.a - a) / (b - a)) * s.props.size[0]; if (Math.abs(to.a - a) < (b - a) * 1e-6) s.glide = 0; s.cam = to; s.touched = true; s.fly = null; go(); };
  const zoom = (factor, x) => { const { a, b } = s.cam, at = x / s.props.size[0], t = a + at * (b - a), wide = clamp((b - a) * factor, NEAREST, (s.props.whole.b - s.props.whole.a) * 1.02); s.cam = limit(t - at * wide, t + (1 - at) * wide); s.touched = true; s.fly = null; s.glide = 0; go(); };
  const fly = (to, touched) => {
    const way = flight(s.cam, to);
    s.glide = 0; s.touched = touched;
    if (still.matches) s.cam = to; else s.fly = { ...way, to, began: performance.now(), lasts: clamp(way.length * 330, 380, 1250) };
    go();
  };
  if (hands) hands.current = {
    zoom: (factor) => { const { a, b } = s.cam, wide = (b - a) * factor, c = (a + b) / 2, all = s.props.lanes.flatMap((l) => l.items), inView = (m) => all.some((i) => i.ended > m - wide / 2 && i.started < m + wide / 2);
      const near = factor < 1 && !inView(c) && all.length ? all.map((i) => (i.started + i.ended) / 2).reduce((m, t) => (Math.abs(t - c) < Math.abs(m - c) ? t : m)) : c; // never zoom in on nothing
      fly(limit(near - wide / 2, near + wide / 2), true); },
    pan: (part) => { const { a, b } = s.cam, by = (b - a) * part; fly(limit(a + by, b + by), true); },
    set: (a, b) => { s.cam = limit(a, b); s.touched = true; s.fly = null; go(); },
    hold: (on) => { s.held = on; go(); },
  };

  useSize(box, setSize);
  useLayoutEffect(() => () => clearTimeout(s.later), []);
  useLayoutEffect(() => { // a new address, new sessions or a new size of window
    if (!size) return;
    const to = typeof view === 'function' ? view(size[0]) : view, echo = s.told && Math.abs(to.a - s.told.a) + Math.abs(to.b - s.told.b) < 180; // the address repeating what this scene just told it
    s.told = null;
    if (!s.cam) { s.cam = to; s.fresh = true; go(); step(performance.now()); } else if (Math.abs(to.a - s.cam.a) + Math.abs(to.b - s.cam.b) > (s.cam.b - s.cam.a) * 0.004 && !s.held && !echo) fly(to); else go();
  }, [size && size[0], size && size[1], view, lanes, sky, stage]);
  useLayoutEffect(() => {
    if (!onRest) return;
    const el = box.current, place = (e) => e.clientX - el.getBoundingClientRect().left;
    const wheel = (e) => { // pinch, or hold Command or Ctrl, to zoom; sideways to move; straight up and down still scrolls the page
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(Math.exp(clamp(e.deltaY, -60, 60) * (e.deltaMode ? 0.05 : 0.011)), place(e)); }
      else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { e.preventDefault(); s.glide = 0; pan(-e.deltaX); }
    };
    let last = 1; // Safari reports a pinch in its own way
    const pinch = (e) => { e.preventDefault(); if (e.type === 'gesturechange') zoom(last / e.scale, place(e)); last = e.type === 'gesturestart' ? 1 : e.scale; };
    const click = (e) => { if (s.dragged) { e.preventDefault(); e.stopPropagation(); s.dragged = false; } };
    el.addEventListener('wheel', wheel, { passive: false }); el.addEventListener('gesturestart', pinch); el.addEventListener('gesturechange', pinch); el.addEventListener('click', click, true);
    return () => { el.removeEventListener('wheel', wheel); el.removeEventListener('gesturestart', pinch); el.removeEventListener('gesturechange', pinch); el.removeEventListener('click', click, true); };
  }, []);

  const down = (e) => { if (e.button) return; s.points.set(e.pointerId, e.clientX); s.dragged = false; s.began = e.clientX; s.glide = 0; s.moves = []; };
  const move = (e) => {
    const old = s.points.get(e.pointerId);
    if (old == null) return;
    if (!s.held && Math.abs(e.clientX - s.began) < 5 && s.points.size < 2) return;
    if (!s.held) { s.held = s.dragged = true; box.current.setPointerCapture(e.pointerId); onPoint && onPoint(null); }
    const others = [...s.points].filter(([id]) => id !== e.pointerId).map(([, x]) => x), left = box.current.getBoundingClientRect().left;
    if (others.length) { const far = Math.max(24, Math.abs(others[0] - old)), now = Math.max(24, Math.abs(others[0] - e.clientX)); zoom(far / now, (others[0] + e.clientX) / 2 - left); }
    pan((e.clientX - old) / s.points.size);
    s.points.set(e.pointerId, e.clientX); s.moves = [...s.moves.slice(-5), [performance.now(), e.clientX]];
  };
  const up = (e) => {
    if (!s.points.delete(e.pointerId) || !s.held) return;
    if (!s.points.size) {
      const [first, last] = [s.moves[0], s.moves[s.moves.length - 1]], fresh = last && performance.now() - last[0] < 60 && last[0] > first[0];
      s.held = false; s.touched = true; s.glide = fresh && !still.matches ? clamp((last[1] - first[1]) / (last[0] - first[0]), -3, 3) : 0; go();
    }
  };

  const drawn = s.picture && size, [width, height] = size || [0, 0], px = drawn ? width / (s.cam.b - s.cam.a) : 0, X = (t) => (t - s.cam.a) * px, now = drawn && new Date(((s.cam.a + s.cam.b) / 2) * 1000);
  const time = hour ?? (drawn ? now.getHours() + now.getMinutes() / 60 : 18), near = hour == null ? soft((px * HOUR - 14) / 60) : 1, dark = drawn ? clamp(skies(time).night, 0, 1) * near : 0;
  const shown = drawn ? s.picture.lanes : [], last = shown.length - 1;
  const ridges = shown.map((lane, i) => {
    const hill = lift(s.picture.close ? [] : s.picture.items.filter((p) => p.lane === i), width), away = 1 - s.near;
    return (x) => { const b = hill(x) * away; return s.y[i] - s.picture.rise * b - wave(x + s.drift, i + 1) * mix(7, 12, s.near) * (1 - b * 0.92) * (i === last ? 1 - s.near : 1); };
  });
  const base = (p) => mix(ridges[p.lane](p.x), s.picture.ground, s.near) - p.floor, horizon = drawn ? s.y[0] - s.picture.rise : 0;
  const arc = stage ? [0.04, 0.96, sky + 14, horizon - 34] : width > 760 ? [0.45, 0.96, 128, horizon + 30] : [0.2, 0.96, sky + 16, horizon + 30];
  const lead = (p) => { const wide = Math.max(p.s.ended - p.s.started, 600), pad = Math.max(wide * 0.16, 240); return link(p.s.started - pad, p.s.ended + pad); };
  const twice = (e) => { const x = e.clientX - box.current.getBoundingClientRect().left, t = s.cam.a + (x / width) * (s.cam.b - s.cam.a), half = (s.cam.b - s.cam.a) / 6; fly(limit(t - half, t + half), true); };
  return html`<div class="vista" ref=${box} inert=${Boolean(stage)} style=${{ '--night': `${Math.round(dark * 100)}%` }} onDblClick=${onRest && twice} onPointerDown=${onRest && down} onPointerMove=${onRest && move} onPointerUp=${onRest && up} onPointerCancel=${onRest && up} onDragStart=${(e) => e.preventDefault()}>
    ${drawn && html`<div class="clip"><${Sky} hour=${time} near=${near} width=${width} horizon=${horizon} arc=${arc} />
    <svg class="land" width=${width} height=${height} role="group" aria-label="The timeline"><linearGradient id="wall" x1="0" x2="0" y1="0" y2="1"><stop class="wall-top" /><stop class="wall-foot" offset="1" /></linearGradient>
      <path class="range far" d=${trace(width, height, (x) => horizon - 34 - wave((x + s.drift * 0.08) * 0.8, 21) * 26)} /><path class="range" d=${trace(width, height, (x) => horizon - 12 - wave((x + s.drift * 0.18) * 1.1, 34) * 17)} />
      ${shown.map((lane, i) => html`<g key=${lane.name} style=${{ '--depth': `${Math.round((last ? i / last : 1) * 100)}%` }}><linearGradient id="hill-${i}" x1="0" x2="0" y1="0" y2="1"><stop class="ridge" /><stop class="mist" offset="1" /></linearGradient><path class="slope" fill="url(#hill-${i})" d=${trace(width, Math.min(height, s.y[i] + 260), ridges[i])} />
        ${(s.y[i + 1] ?? height) - s.y[i] > 44 && html`<path class="fold" d=${trace(width, Math.min(height, s.y[i] + 260), (x) => s.y[i] + ((s.y[i + 1] ?? height) - s.y[i]) * 0.5 - wave(x * 0.8 + s.drift * 0.8, i + 40) * 10)} />`}<path class="trees" d=${grove(width, ridges[i], s.drift, i + 7, mix(s.u * 0.62, 30, s.near))} /></g>`)}
      ${s.picture.items.map((p) => { const y = base(p), away = lit && !lit(p.s); return html`<g key=${p.s.key} class="building ${away ? 'away' : ''}" style=${{ '--depth': `${Math.round((last ? p.lane / last : 1) * 100 * (1 - s.near) + 100 * s.near)}%` }}>${p.small
    ? html`<g transform="translate(${(p.x - p.w / 2).toFixed(2)} ${y.toFixed(2)})"><g class="rise"><${Tower} p=${p} u=${s.u} href=${lead(p)} onPoint=${(at) => onPoint && onPoint(at && { ...at, x: p.x, y: y - p.h - p.roof })} /></g></g>`
    : html`<${Hall} p=${p} u=${s.u} width=${width} base=${y} href=${lead(p)} onPoint=${onPoint || (() => {})} />`}</g>`; })}
    </svg>
    ${s.picture.items.filter((p) => !p.small && (!lit || lit(p.s))).map((p) => html`<${Contents} key=${p.s.key} stage=${stage} p=${p} u=${s.u} width=${width} base=${base(p)} X=${X} sparks=${sparks} version=${version} onPoint=${onPoint || (() => {})} />`)}</div>
    ${children && children({ cam: s.cam, lanes: shown, X, width, height, ridges, items: s.picture.items, base, u: s.u, near: s.near, moving: Boolean(s.fly || s.held || s.glide || s.touched), y: s.y })}`}</div>`;
}
