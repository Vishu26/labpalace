// The timeline, drawn as space. Time runs from left to right, every project is an orbit, and each session is a planet on it:
// a moon for each experiment, a ring where something was decided. Come closer and a session opens into its flight path.
import { html, useLayoutEffect, useRef, useState } from './vendor/preact-htm.js';
import { Fork, count, diverged, globe, lowerWins, nice, num, others, plain, useData, useSize } from './parts.js';
import { Spark } from './chart.js';
import { HOUR, link, ruler, times } from './dates.js';

const clamp = (v, low, high) => Math.max(low, Math.min(high, v)), mix = (a, b, t) => a + (b - a) * t;
const soft = (v) => { const t = clamp(v, 0, 1); return t * t * (3 - 2 * t); };
const still = matchMedia('(prefers-reduced-motion: reduce)');
export const NEAREST = 4 * 60; // the closest you can zoom, in seconds across
const LARGEST = 24, SMALLEST = 4.4; // a planet, in pixels from its middle to its edge
const MOST = 40; // steps from the largest size to the smallest
const CARD = 160, NOTE = 208; // how wide an experiment and a decision are on a flight path

/* ---------- Where things are ---------- */

const work = (s) => s.decisions.length + s.runs.length;
const radius = (s, u) => u * (0.42 + 0.58 * Math.min(1, Math.sqrt(work(s) / 9))); // the more was done, the larger
const reach = (s, r) => (r < 5.5 ? r + 1 : r * (s.runs.length ? 1.95 : s.decisions.length ? 1.62 : 1.2)); // with its moons and rings

// What there is room for inside a session that has opened: the heights of its rows.
// `less` says how much to leave out: first what was asked, then what was turned down, then the curves, and at last all but the path.
function plan(s, less) {
  const rows = { over: less < 2, curves: less < 3 };
  let y = 42;
  if (less < 1) { rows.asked = y; y += 40; }
  if (s.runs.length && less < 4) { rows.runs = y + 3; y += rows.curves ? 107 : 63; }
  rows.path = y + 14; y += 28;
  if (s.decisions.length && less < 4) { rows.choices = y + 3; y += rows.over ? 76 : 45; }
  return { rows, tall: y + 8 };
}

// Put sessions along one orbit. They are where they happened; any that would touch another move off the line, just far enough.
function place(items, u, less) {
  const placed = [];
  for (const { s, x, long } of items) {
    const r = radius(s, u), o = reach(s, r), w = 2 * o + Math.max(0, long - o), open = soft((w - 210) / 120), inside = open ? plan(s, less) : null, h = inside ? mix(2 * o, inside.tall, open) : 2 * o, near = [];
    for (let i = placed.length - 1; i >= 0; i--) {
      const p = placed[i];
      if (p.edge + 8 < x - w / 2) break; // nothing before this one reaches as far
      const round = !open && !p.open && w <= 2 * o + 1 && p.w <= 2 * p.o + 1, far = round ? p.o + o + 2 : (p.w + w) / 2 + 8, dx = Math.abs(p.x - x);
      if (dx < far) near.push([p.y, round ? Math.sqrt(far * far - dx * dx) : (p.h + h) / 2 + 8]);
    }
    const y = near.length ? [0, ...near.flatMap(([at, away]) => [at - away, at + away])].sort((a, b) => Math.abs(a) - Math.abs(b)).find((t) => near.every(([at, away]) => Math.abs(t - at) >= away - 0.01)) ?? 0 : 0;
    placed.push({ s, x, y, w, h, r, o, open, rows: inside && inside.rows, edge: Math.max(x + w / 2, placed.length ? placed[placed.length - 1].edge : -Infinity) });
  }
  return placed;
}

// The whole picture for one view. The same view always gives the same picture; the scene then eases from one to the next.
function compose(lanes, cam, width, height, narrow) {
  // Orbits are seen from the side, so they bend a little, above a lit horizon. Close by, any orbit looks straight, and the horizon has sunk.
  const px = width / (cam.b - cam.a), close = soft((px * HOUR - 14) / 50), dip = Math.min(30, width * 0.028) * (1 - close), top = 34 - 12 * close, room = height - top - dip - 40 + 18 * close, name = narrow ? 24 : 0, one = room / Math.max(1, lanes.length), line = clamp((one - name - 4) / 2, 10, 16), gap = clamp(one - name - 2 * line, 4, 10); // `line` and `gap`: how much height an orbit takes even when little is on it
  const seen = lanes.map((l) => l.items.map((s) => ({ s, x: ((s.started + s.ended) / 2 - cam.a) * px, long: (s.ended - s.started) * px })).filter((i) => i.x + Math.max(60, i.long / 2) > -10 && i.x - Math.max(60, i.long / 2) < width + 10));
  // First everything gets smaller. When that is not enough, busy days are pressed together, and in the end the orbits as well.
  const attempt = (n) => {
    const u = Math.max(SMALLEST, LARGEST * 0.94 ** n), pressed = clamp((n - 28) / 6, 0, 1), last = clamp((n - 34) / 6, 0, 1), half = mix(line, 10, last), bare = narrow ? 24 : 18, rows = [], sizes = [];
    let total = 0;
    for (const items of seen) {
      const row = place(items, u, [4, 8, 12, 18].filter((t) => n >= t).length).map((p) => ({ ...p, y: p.y * (1 - 0.6 * pressed - 0.4 * last) }));
      const own = row.length ? [Math.max(half, ...row.map((p) => p.h / 2 - p.y)) + name, Math.max(half, ...row.map((p) => p.h / 2 + p.y)), mix(gap, 4, last)] : [bare / 2 + name / 2, bare / 2, 0];
      rows.push(row); sizes.push(own); total += own[0] + own[1] + own[2];
      if (total > room && n < MOST) return null;
    }
    return { u, rows, sizes, total };
  };
  // Find the largest size at which everything fits.
  let best = attempt(0);
  if (!best) {
    for (let low = 0, high = MOST; high - low > 1;) { const n = (low + high) >> 1, found = attempt(n); if (found) { best = found; high = n; } else low = n; }
    best = best || attempt(MOST);
  }
  // Share out what is left: first to the orbits with nothing on them, up to a comfortable distance, then to all.
  const empty = best.sizes.filter(([, , c]) => !c).length, spare = Math.max(0, room - best.total), ease = empty ? Math.min(22, spare / empty) : 0, each = Math.min(90, (spare - ease * empty) / Math.max(1, lanes.length));
  let y = top + Math.max(0, spare - ease * empty - each * lanes.length) / 2;
  const at = best.sizes.map(([up, down, gap]) => { const extra = each + (gap ? 0 : ease); y += up + extra / 2; const here = y; y += down + extra / 2 + gap; return here; });
  return { u: best.u, dip, sink: 30 * close, narrow, y: at, tops: best.sizes.map(([up], i) => at[i] - up), items: best.rows.flatMap((row, i) => row.map((p) => ({ ...p, lane: i }))) };
}

/* ---------- Moving about ---------- */

// Fly from one view to another: pull back, travel, come closer, at a speed that feels constant (van Wijk and Nuij, 2003).
function flight(from, to) {
  const w0 = from.b - from.a, w1 = to.b - to.a, u0 = (from.a + from.b) / 2, d = (to.a + to.b) / 2 - u0, rho = 1.3, r2 = rho * rho;
  if (Math.abs(d) < w0 * 1e-4) return { length: Math.abs(Math.log(w1 / w0)) / rho, at: (s) => [u0 + d * s, w0 * (w1 / w0) ** s] };
  const r = (w, sign) => { const b = (w1 * w1 - w0 * w0 + sign * r2 * r2 * d * d) / (2 * w * r2 * Math.abs(d)); return Math.log(Math.sqrt(b * b + 1) - b); }, r0 = r(w0, 1), length = (r(w1, -1) - r0) / rho;
  return { length, at: (s) => { const q = rho * s * length + r0; return [u0 + (Math.sign(d) * w0 / r2) * (Math.cosh(r0) * Math.tanh(q) - Math.sinh(r0)), (w0 * Math.cosh(r0)) / Math.cosh(q)]; } };
}

/* ---------- Drawing ---------- */

// The same stars every time, in three depths. They repeat, so there is always sky to move into.
const TILE = 1400, STARS = [[260, 1, 0.05], [90, 1.5, 0.1], [22, 2.2, 0.17]].map(([n, size, speed], depth) => {
  const chance = (i, k) => { const v = Math.sin(i * 127.1 + (depth * 7 + k) * 311.7) * 43758.5453; return v - Math.floor(v); };
  return { size, speed, d: Array.from({ length: n }, (_, i) => `M${(chance(i, 1) * TILE).toFixed(1)} ${(chance(i, 2) * 900).toFixed(1)}h0`).join('') };
});
const Stars = ({ width, height, drift }) => html`<svg class="stars" width=${width} height=${height} aria-hidden="true">${STARS.map(({ d, size, speed }) => { const from = -(((drift * speed) % TILE) + TILE) % TILE; return html`<g transform="translate(${from.toFixed(1)} 0)" stroke-width=${size}>${Array.from({ length: Math.ceil((width - from) / TILE) }, (_, i) => html`<path d=${d} transform="translate(${i * TILE} 0)" />`)}</g>`; })}</svg>`;

const chanceOf = (text) => { let h = 7; for (const c of text) h = (h * 31 + c.charCodeAt(0)) | 0; return ((h >>> 0) % 360); };
const Planet = ({ s, r, fade = 1 }) => {
  const small = r < 5.5, rings = small ? 0 : Math.min(3, s.decisions.length), moons = small ? 0 : Math.min(12, s.runs.length), dot = Math.max(2.4, r * 0.24), half = (i, side) => { const x = r * (1.38 + i * 0.17), y = x * 0.3; return `M${-x} 0A${x} ${y} 0 0 ${side} ${x} 0`; };
  const [c, d] = [Math.cos(-0.9) * r, Math.sin(-0.9) * r];
  return html`<g>${s.live && html`<circle class="signal" r=${r} />`}
    ${rings > 0 && html`<path class="ring" opacity=${fade} transform="rotate(-18)" d=${Array.from({ length: rings }, (_, i) => half(i, 1)).join('')} />`}
    ${globe(s.agent, r)}${!small && s.agent !== 'script' && html`<path class="dusk" d="M${c} ${d}A${r} ${r} 0 0 1 ${-c} ${-d}A${r * 1.3} ${r * 1.3} 0 0 0 ${c} ${d}Z" />`}
    ${rings > 0 && html`<path class="ring" opacity=${fade} transform="rotate(-18)" d=${Array.from({ length: rings }, (_, i) => half(i, 0)).join('')} />`}
    ${moons > 0 && html`<circle class="moons" opacity=${fade} r=${r * 1.95 - dot / 2} pathLength=${moons} stroke-dasharray="0 1" stroke-width=${dot} transform="rotate(${chanceOf(s.id)})" />`}</g>`;
};

// Give each thing its own room, as near as possible to the moment it happened (isotonic regression, by pooling neighbours).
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

const score = (r) => (r.headline && r.metrics ? r.metrics[r.headline] : null);
const worse = (r) => { const v = r.status === 'failed' ? null : score(r); return typeof v === 'number' ? (lowerWins(r.headline) ? v : -v) : Infinity; }; // for sorting: the best first

// What happened in a session, in the order and at the moments it did: prompts above, then experiments, the path itself, and decisions below it.
function Flight({ p, width, y, X, sparks, onPoint, version }) {
  const { s, rows } = p, l = Math.max(p.x - p.w / 2, -40), r = Math.min(p.x + p.w / 2, width + 40), top = y - p.h / 2, wide = r - l, data = useData(p.w > 320 ? `/api/room/${encodeURIComponent(s.id)}` : null, version);
  const low = p.x - p.w / 2 + 12, high = p.x + p.w / 2 - 12, at = (t) => X(clamp(t, s.started, s.ended)), path = rows.path;
  const runs = [...s.runs].map((run) => ({ run, id: run.id, at: at((run.ts + Math.min(run.ended || run.ts, s.ended)) / 2), w: CARD })).sort((a, b) => a.at - b.at), choices = [...s.decisions].map((d) => ({ d, id: d.id, at: at(d.ts), w: NOTE })).sort((a, b) => a.at - b.at);
  const own = (list, worth, wide) => { // as many as there is room for, the most telling first; the others stay a mark on the path
    const most = Math.floor((high - low) / wide), some = new Set([...list].sort(worth).slice(0, most)), kept = list.filter((t) => some.has(t)), spots = hang(kept, low, high);
    return list.map((t) => ({ ...t, x: some.has(t) ? spots[kept.indexOf(t)] : t.at, told: some.has(t) }));
  };
  const tried = own(runs, (a, b) => worse(a.run) - worse(b.run), CARD), chosen = own(choices, (a, b) => Boolean(b.d.why) - Boolean(a.d.why), NOTE);
  const during = data && data.events ? data.events.filter((e) => e.ts >= s.started - 1 && e.ts <= s.ended + 1) : [], prompts = rows.asked ? during.filter((e) => e.kind === 'prompt').map((e) => ({ e, x: at(e.ts) })) : [];
  const ticks = { well: '', badly: '' };
  let last = -Infinity;
  for (const e of during) if (e.kind === 'act') { const x = at(e.ts) - l; if (x - last < 2.5 || x < 0 || x > wide) continue; last = x; ticks[e.ok === 0 ? 'badly' : 'well'] += `M${x.toFixed(1)} ${path - 4}v8`; }
  const seen = (t) => t.x > -140 && t.x < width + 140, link = (from, y0, to, y1) => `M${from - l} ${y0}C${from - l} ${(y0 + y1) / 2} ${to - l} ${(y0 + y1) / 2} ${to - l} ${y1}`, under = rows.runs + (rows.curves ? 98 : 50);
  const show = (t, body, from, tall) => { const on = () => onPoint({ ...body, x: t.x, y: top + from, low: top + from + tall }), off = () => onPoint(null); return { onPointerEnter: on, onFocus: on, onPointerLeave: off, onBlur: off }; }, edge = Math.max(l, 0) - l;
  return html`<div class="flight ${s.agent}" style=${{ left: `${l}px`, top: `${top}px`, width: `${wide}px`, height: `${p.h}px`, opacity: soft((p.open - 0.35) / 0.65) }}>
    <svg width=${wide} height=${Math.max(1, p.h)} aria-hidden="true">
      <path class="asks" d=${prompts.map(({ x }) => `M${x - l} ${rows.asked + 2}V${path}`).join('')} />
      ${rows.runs && html`<path class="lead" d=${tried.filter((t) => t.told && seen(t)).map((t) => link(t.x, under, t.at, path)).join('')} />`}${rows.choices && html`<path class="lead" d=${chosen.filter((t) => t.told && seen(t)).map((t) => link(t.at, path, t.x - NOTE / 2 + 13, rows.choices + 14)).join('')} />`}
      <path class="track" d="M${at(s.started) - l} ${path}H${at(s.ended) - l}" /><path class="ticks" d=${ticks.well} /><path class="ticks badly" d=${ticks.badly} />
      ${tried.filter((t) => t.at > -20 && t.at < width + 20).map((t) => html`<circle key=${t.id} class="tried" cx=${t.at - l} cy=${path} r="5" />`)}
      ${chosen.filter((t) => t.at > -20 && t.at < width + 20).map((t) => html`<path key=${t.id} class="chosen" d="M${t.at - l} ${path - 6.5}l6.5 6.5l-6.5 6.5l-6.5 -6.5Z" />`)}</svg>
    <a class="plate" href="/room/${encodeURIComponent(s.id)}" style=${{ left: `${edge}px`, width: `${Math.min(r, width) - Math.max(l, 0)}px` }}><b>${plain(s.title)}</b>${p.w > 420 && html`<time>${times(s.started, s.ended)}</time>`}</a>
    ${prompts.map(({ e, x }, i) => { const room = (i + 1 < prompts.length ? prompts[i + 1].x : r) - Math.max(x, 0) - 18; return room > 80 && html`<p key=${e.id} class="ask" style=${{ left: `${Math.max(x, 0) - l + 9}px`, top: `${rows.asked}px`, width: `${Math.min(room, 440)}px` }}>${plain(e.text)}</p>`; })}
    ${tried.filter(seen).map((t) => (rows.runs && t.told ? html`<a key=${t.id} class="tried-card" href="/run/${t.id}" style=${{ left: `${t.x - l - CARD / 2 + 6}px`, top: `${rows.runs}px`, width: `${CARD - 12}px` }} ...${(t.run.conclusion || t.run.name.length > 16) && show(t, { run: t.run }, rows.runs, under - rows.runs)}><span>${t.run.name}</span>${rows.curves && html`<${Spark} points=${sparks[t.id]} agent=${s.agent} width="136" height="34" />`}
        <small>${score(t.run) != null && t.run.status !== 'failed' && !diverged(score(t.run)) ? html`<b>${num(score(t.run))}</b> ${nice(t.run.headline)}` : html`<b>${t.run.status === 'finished' ? (score(t.run) != null ? 'diverged' : 'done') : t.run.status}</b>`}</small></a>`
    : html`<a key=${t.id} class="dot" href="/run/${t.id}" aria-label=${t.run.name} style=${{ left: `${t.at - l}px`, top: `${path}px` }} ...${show({ x: t.at }, { run: t.run }, path - 12, 24)} />`))}
    ${chosen.filter(seen).map((t) => (rows.choices && t.told ? html`<a key=${t.id} class="chosen-note" href="/room/${encodeURIComponent(s.id)}#${t.id}" style=${{ left: `${t.x - l - NOTE / 2 + 6}px`, top: `${rows.choices}px`, width: `${NOTE - 12}px` }} ...${show(t, { d: t.d }, rows.choices, rows.over ? 74 : 40)}><${Fork} agent=${s.agent} others=${(t.d.alternatives || []).length} size="34" />
        <span><b>${plain(t.d.chosen)}</b>${rows.over && t.d.alternatives && t.d.alternatives.length > 0 && html`<small>not ${others(t.d.alternatives)}</small>`}</span></a>`
    : html`<a key=${t.id} class="dot" href="/room/${encodeURIComponent(s.id)}#${t.id}" aria-label=${plain(t.d.chosen)} style=${{ left: `${t.at - l}px`, top: `${path}px` }} ...${show({ x: t.at }, { d: t.d }, path - 12, 24)} />`))}</div>`;
}

// Where a planet leads and what it is called. Kept, because every frame of a flight asks for it again.
const known = new WeakMap();
function sign(s) {
  if (!known.has(s)) { const pad = Math.max((s.ended - s.started) * 0.16, 240); known.set(s, { href: link(s.started - pad, s.ended + pad), 'aria-label': `${plain(s.title)}. ${count(s.decisions.length, 'decision')}, ${count(s.runs.length, 'experiment')}. Zoom in.` }); }
  return known.get(s);
}

/* ---------- The view ---------- */

export function Space({ lanes, view, whole, sparks = {}, hands, onRest, onPoint, version, above, children }) {
  const box = useRef(), [size, setSize] = useState(null), [, draw] = useState(0), s = useRef({ cam: null, heights: new Map(), items: new Map(), drift: 0, points: new Map() }).current;
  s.props = { lanes, view, whole, onRest, size };

  // One step of the animation: move the camera, then let everything glide to where that view wants it.
  const step = (time) => {
    const { lanes, size, onRest } = s.props, dt = Math.min(60, time - s.last);
    s.last = time;
    if (s.fly) {
      const part = Math.min(1, (time - s.fly.began) / s.fly.lasts), [middle, wide] = s.fly.at(part < 0.5 ? 4 * part ** 3 : 1 - (2 - 2 * part) ** 3 / 2), before = s.cam;
      s.cam = part === 1 ? s.fly.to : { a: middle - wide / 2, b: middle + wide / 2 };
      s.drift += ((s.cam.a + s.cam.b - before.a - before.b) / 2 / (s.cam.b - s.cam.a)) * size[0] * 0.6;
      if (part === 1) s.fly = null;
    } else if (s.glide) { pan(s.glide * dt); s.glide = Math.abs(s.glide) < 0.03 ? 0 : s.glide * Math.exp(-dt / 260); }
    const k = s.fresh || still.matches ? 1 : 1 - Math.exp(-dt / 95), to = compose(lanes, s.cam, ...size);
    let calm = true;
    const ease = (from, goal) => { const v = from == null ? goal : from + (goal - from) * k; if (Math.abs(goal - v) < 0.25) return goal; calm = false; return v; };
    s.u = ease(s.u, to.u); s.dip = ease(s.dip, to.dip); s.sink = ease(s.sink, to.sink);
    const y = to.y.map((v, i) => ease(s.heights.get(lanes[i].name), v)); s.heights = new Map(lanes.map((l, i) => [l.name, y[i]]));
    const kept = new Map();
    s.picture = { ...to, y, lanes, items: to.items.map((p) => {
      const was = s.items.get(p.s.key) || {}, now = { y: ease(was.y, p.y), h: ease(was.h, p.h) };
      kept.set(p.s.key, now);
      return { ...p, ...now, r: radius(p.s, s.u) };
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
  const pan = (dx) => { const { a, b } = s.cam, by = (dx / s.props.size[0]) * (b - a), to = limit(a - by, b - by); s.drift += ((to.a - a) / (b - a)) * s.props.size[0]; if (Math.abs(to.a - a) < (b - a) * 1e-6) s.glide = 0; s.cam = to; s.touched = true; s.fly = null; go(); };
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

  useSize(box, setSize, (e) => [e.clientWidth, e.clientHeight, e.offsetWidth > e.parentElement.offsetWidth - 60]); // the last one: the names have no column of their own, and lie over the sky
  useLayoutEffect(() => () => clearTimeout(s.later), []);
  useLayoutEffect(() => { // a new address, new sessions or a new size of window
    if (!size) return;
    const to = typeof view === 'function' ? view(size[0]) : view, echo = s.told && Math.abs(to.a - s.told.a) + Math.abs(to.b - s.told.b) < 180; // the address repeating what this scene just told it
    s.told = null;
    if (!s.cam) { s.cam = to; s.fresh = true; go(); step(performance.now()); } else if (Math.abs(to.a - s.cam.a) + Math.abs(to.b - s.cam.b) > (s.cam.b - s.cam.a) * 0.004 && !s.held && !echo) fly(to); else go();
  }, [size && size[0], size && size[1], view, lanes]);
  useLayoutEffect(() => {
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

  const drawn = s.picture && size, [width, height] = size || [0, 0], px = drawn ? width / (s.cam.b - s.cam.a) : 0, X = (t) => (t - s.cam.a) * px, dip = s.dip, sag = (x) => dip * ((2 * x) / width - 1) ** 2;
  const twice = (e) => { const x = e.clientX - box.current.getBoundingClientRect().left, t = s.cam.a + (x / width) * (s.cam.b - s.cam.a), half = (s.cam.b - s.cam.a) / 6; fly(limit(t - half, t + half), true); };
  const f = drawn && { cam: s.cam, X, width, height, sag, lanes: s.picture.lanes.map((l, i) => ({ ...l, y: s.picture.y[i], top: s.picture.tops[i], busy: s.picture.items.some((p) => p.lane === i) })), narrow: s.picture.narrow, items: s.picture.items.map((p) => ({ ...p, cy: s.picture.y[p.lane] + p.y + (p.open ? sag(clamp(p.x, 0, width)) : sag(p.x)) })), moving: Boolean(s.fly || s.held || s.glide || s.touched) };
  const now = drawn && X(Date.now() / 1000), grid = drawn && ruler(s.cam.a, s.cam.b, width), point = onPoint || (() => {}), shown = (p) => p.x + p.w / 2 > 0 && p.x - p.w / 2 < width;
  return html`${above(f)}<div class="space"><div class="sky" ref=${box} style=${{ '--orbits': lanes.length }} onDblClick=${twice} onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up} onDragStart=${(e) => e.preventDefault()}>
    ${drawn && html`<${Stars} width=${width} height=${height} drift=${s.drift} /><i class="limb" style=${{ transform: `translateY(${s.sink.toFixed(1)}px)` }} /><svg class="chart-of" width=${width} height=${height} role="group" aria-label="The timeline">
      <path class="grid" d=${grid.fine.filter((c) => X(c.a) > 0).map((c) => `M${X(c.a).toFixed(1)} 0V${height}`).join('')} /><path class="grid strong" d=${grid.coarse.filter((c) => X(c.a) > 0).map((c) => `M${X(c.a).toFixed(1)} 0V${height}`).join('')} />
      ${f.lanes.map((l) => html`<path key=${l.name} class="orbit ${l.busy ? '' : 'bare'}" d="M0 ${(l.y + dip).toFixed(1)}Q${width / 2} ${(l.y - dip).toFixed(1)} ${width} ${(l.y + dip).toFixed(1)}" />`)}
      ${now > 0 && now < width && html`<g class="now"><path d="M${now.toFixed(1)} 22V${height}" /><text x=${now.toFixed(1)} y="15" text-anchor=${now > width - 24 ? 'end' : 'middle'}>Now</text></g>`}
      ${f.items.map((p) => { const { s: one, w, h, o, open } = p, left = p.x - w / 2, round = w <= 2 * o + 2, r = mix(p.r, 8, open), x = mix(left + o, Math.max(left, 0) + 22, open), y = mix(p.cy, p.cy - h / 2 + 23, open), at = () => point({ room: one, x: p.x, y: p.cy - h / 2, low: p.cy + h / 2 });
    const reached = open < 0.5 && shown(p) && html`<a ...${sign(one)} onPointerEnter=${at} onFocus=${at} onPointerLeave=${() => point(null)} onBlur=${() => point(null)}><rect class="reach" x=${round ? -w / 2 : left} y=${round ? -h / 2 : p.cy - h / 2} width=${w} height=${h} rx=${Math.min(w, h) / 2} /></a>`; // inside what moves when it is round, so that only one thing changes
    return html`<g key=${one.key} class="planet ${one.agent}">${!round && shown(p) && html`<rect class="hull" opacity=${soft((w - 2 * o) / 50)} x=${Math.max(left, -40)} y=${p.cy - h / 2 + mix(4, 0, open)} width=${Math.min(p.x + w / 2, width + 40) - Math.max(left, -40)} height=${Math.max(0, h - mix(8, 0, open))} rx=${mix(Math.max(0, h / 2 - 4), 12, open)} />`}
        ${w > 2 * o + 24 && open < 0.4 && html`<g opacity=${1 - open / 0.4}><path class="track" d="M${left + 2 * o} ${p.cy}H${p.x + w / 2 - 14}" />${[...one.runs, ...one.decisions].map((t) => { const tx = clamp(X(t.ts), left + 2 * o + 4, p.x + w / 2 - 14); return html`<circle class=${t.chosen ? 'chosen' : 'tried'} cx=${tx} cy=${p.cy} r="3.5" />`; })}</g>`}
        <g transform="translate(${x.toFixed(2)} ${y.toFixed(2)})"><${Planet} s=${one} r=${r} fade=${1 - open} />${round && reached}</g>${!round && reached}</g>`; })}
    </svg>
    ${f.items.filter((p) => p.open > 0.35 && shown(p)).map((p) => html`<${Flight} key=${p.s.key} p=${p} y=${p.cy} width=${width} X=${X} sparks=${sparks} version=${version} onPoint=${point} />`)}`}</div>
    ${drawn && children(f)}</div>`;
}
