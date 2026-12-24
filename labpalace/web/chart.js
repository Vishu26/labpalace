// Charts. Colour always means the agent, here as everywhere else on the site; runs are told apart by name, on hover and in the table.
import { html, useRef, useState } from './vendor/preact-htm.js';
import { AGENTS, Mark, bestOf, lowerWins, nice, num, useSize, when } from './parts.js';
import { write } from './dates.js';

export function useWidth(ref) {
  const [width, set] = useState(0);
  useSize(ref, set, (e) => e.clientWidth);
  return width;
}

const line = (points, x, y) => points.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');

function ticks(low, high, about) {
  const rough = (high - low) / about || 1, power = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough);
  const out = [];
  for (let v = Math.ceil(low / step) * step; v <= high + step * 1e-6; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

// Round numbers along an axis, all written the same way: 0.5, 1, 1.5.
const mark = (v) => (v && Math.abs(v) < 0.001 ? Number(v.toPrecision(3)).toExponential() : v.toLocaleString(undefined, { maximumFractionDigits: 6 }));

// Room on the left for the numbers there.
const margin = (levels, type) => Math.max(type * 3.2, Math.max(...levels.map((v) => mark(v).length)) * type * 0.62 + 14);

export const Spark = ({ points, agent, width = 120, height = 56 }) => {
  if (!points || points.length < 2) return null;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]), [a, b, c, d] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const x = (v) => 4 + ((v - a) / (b - a || 1)) * (width - 12), y = (v) => height - 6 - ((v - c) / (d - c || 1)) * (height - 12), end = points[points.length - 1];
  return html`<svg class="spark ${agent}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><path d=${line(points, x, y)} /><circle cx=${x(end[0])} cy=${y(end[1])} r="3.5" /></svg>`;
};

// One metric, many runs. `lit` is the run being looked at, shared with the table beside it.
export function Curves({ series, metric, lit, onLight, best, height = 340, type = 13 }) {
  const ref = useRef(), width = useWidth(ref), [at, setAt] = useState(null);
  const finished = series.filter((s) => !s.failed), wide = width > 560, named = wide && series.length > 1, clip = `plot-${metric.replace(/\W/g, '-')}`;
  const all = (finished.length ? finished : series).flatMap((s) => s.points); // a run that blew up must not flatten the rest
  if (!all.length) return html`<div ref=${ref} />`; // keeps its place, and its width, for when numbers arrive
  const [a, b, c, d] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))];
  const pad = (d - c) * 0.05 || 0.5, levels = ticks(c - pad, d + pad, 5), top = 14, bottom = type * 2.4, left = margin(levels, type), right = named ? 172 : 16, x = (v) => left + ((v - a) / (b - a || 1)) * (width - left - right), y = (v) => height - bottom - ((v - c + pad) / (d - c + 2 * pad)) * (height - top - bottom);
  const marked = series.find((s) => s.id === (lit || best)), end = marked && marked.points[marked.points.length - 1];

  const move = (e) => {
    const box = ref.current.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top, value = a + ((px - left) / (width - left - right)) * (b - a);
    const rows = series.map((s) => ({ ...s, point: s.points.reduce((m, p) => (Math.abs(p[0] - value) < Math.abs(m[0] - value) ? p : m)) }));
    const near = rows.reduce((m, r) => (Math.abs(y(r.point[1]) - py) < Math.abs(y(m.point[1]) - py) ? r : m));
    onLight && onLight(near.id);
    const others = rows.filter((r) => r !== near && r.point[0] === near.point[0]).sort((p, q) => (lowerWins(metric) ? 1 : -1) * (p.point[1] - q.point[1]));
    setAt({ step: near.point[0], rows: [near, ...others.slice(0, 6)], more: others.length - 6 });
  };
  return html`<div class="chart" style=${{ minHeight: `${height}px` }} ref=${ref} onPointerMove=${move} onPointerLeave=${() => { setAt(null); onLight && onLight(null); }}>
    ${width > 0 && html`<svg width=${width} height=${height} style=${{ '--type': `${type}px` }} role="img" aria-label="${nice(metric)} by step for ${series.length} experiments. The table below has the same numbers.">
      ${levels.map((v) => html`<g class="grid"><path d="M${left} ${y(v)}H${width - right}" /><text x=${left - 8} y=${y(v) + type * 0.33} text-anchor="end">${mark(v)}</text></g>`)}
      <clipPath id=${clip}><rect x=${left} y=${top} width=${width - left - right + 1} height=${height - top - bottom} /></clipPath><text class="tick" x=${left - 8} y=${height - 9} text-anchor="end">step</text>
      ${ticks(a, b, wide ? 7 : 4).map((v) => html`<text class="tick" x=${x(v)} y=${height - 9} text-anchor="middle">${mark(v)}</text>`)}
      ${at && html`<path class="cross" d="M${x(at.step)} ${top}V${height - bottom}" />`}
      <g clip-path="url(#${clip})">${[...series].sort((p, q) => (p === marked) - (q === marked)).map((s) => html`<path key=${s.id} class="curve ${s.agent} ${s === marked ? 'lit' : marked && series.length > 1 ? 'quiet' : ''}" d=${line(s.points, x, y)} />`)}</g>
      ${end && !marked.failed && html`<circle class="end ${marked.agent}" cx=${x(end[0])} cy=${y(end[1])} r="5" />`}
      ${end && named && html`<text class="label" x=${x(end[0]) + 11} y=${Math.max(top + 12, y(end[1]) - 2)}>${marked.name.length > 24 ? marked.name.slice(0, 23) + '…' : marked.name}<tspan x=${x(end[0]) + 11} dy="16">${num(end[1])}${!lit && best && series.length > 1 ? ', the best' : ''}</tspan></text>`}
    </svg>`}
    ${at && html`<div class="tip ${x(at.step) > width / 2 ? 'before' : ''}" style=${{ left: `${x(at.step)}px`, top: `${top}px` }}><span>Step ${num(at.step)}</span>
      ${at.rows.map((r, i) => html`<span class=${i ? '' : 'near'}><${Mark} agent=${r.agent} size="13" /><b>${num(r.point[1])}</b> ${r.name}</span>`)}${at.more > 0 && html`<span>and ${at.more} more</span>`}</div>`}
  </div>`;
}

// How settings lead to a result: one line per run, crossing every setting that varied and ending at the metric.
export function Paths({ runs, keys, metric, lit, onLight }) {
  const ref = useRef(), width = useWidth(ref), height = 280, top = 40, bottom = 22, axes = [...keys, metric];
  const read = (run, key) => (key === metric ? run.metrics?.[metric] : run.config?.[key]);
  const scales = axes.map((key) => {
    const values = runs.map((r) => read(r, key)).filter((v) => v != null), numeric = values.every((v) => typeof v === 'number');
    if (!numeric) {
      const names = [...new Set(values.map(String))].sort();
      return { at: (v) => (names.length > 1 ? names.indexOf(String(v)) / (names.length - 1) : 0.5), marks: names.length <= 9 ? names.map((n) => [n, n]) : [] };
    }
    const low = Math.min(...values), high = Math.max(...values), log = low > 0 && high / low >= 20, f = log ? Math.log : (v) => v;
    const at = (v) => (high > low ? (f(v) - f(low)) / (f(high) - f(low)) : 0.5), few = [...new Set(values)];
    const flip = key === metric && lowerWins(metric); // better is always up
    return { at: flip ? (v) => 1 - at(v) : at, marks: (few.length <= 6 && key !== metric ? few : [low, high]).map((v) => [v, num(v)]) };
  });
  const strong = new Set([...runs].sort((p, q) => (lowerWins(metric) ? 1 : -1) * (p.metrics[metric] - q.metrics[metric])).slice(0, Math.ceil(runs.length / 4)).map((r) => r.id));
  const left = 40, right = 64, x = (i) => left + (i / (axes.length - 1)) * (width - left - right), y = (i, v) => height - bottom - scales[i].at(v) * (height - top - bottom);
  const path = (run) => axes.map((key, i) => [x(i), read(run, key) == null ? null : y(i, read(run, key))]).filter((p) => p[1] != null)
    .map((p, i, all) => (i ? `C${(all[i - 1][0] + p[0]) / 2} ${all[i - 1][1]} ${(all[i - 1][0] + p[0]) / 2} ${p[1]} ${p[0]} ${p[1]}` : `M${p[0]} ${p[1]}`)).join('');
  return html`<div class="chart scroll" ref=${ref}>${width > 0 && html`<svg width=${width} height=${height} role="img" aria-label="Settings against ${nice(metric)}. The table below has the same values.">
    ${[...runs].sort((p, q) => strong.has(p.id) - strong.has(q.id)).map((r) => html`<path key=${r.id} class="curve ${r.agent} ${lit === r.id ? 'lit' : lit || !strong.has(r.id) ? 'quiet' : ''}" d=${path(r)} />`)}
    ${runs.map((r) => html`<path class="reach" d=${path(r)} onPointerEnter=${() => onLight(r.id)} onPointerLeave=${() => onLight(null)} />`)}
    ${axes.map((key, i) => html`<g class="axis"><path d="M${x(i)} ${top}V${height - bottom}" /><text class="label" x=${x(i)} y=${18} text-anchor=${i === 0 ? 'start' : i === axes.length - 1 ? 'end' : 'middle'} dx=${i === 0 ? -left + 4 : i === axes.length - 1 ? right - 4 : 0}>${nice(key)}</text>
      ${scales[i].marks.map(([v, text]) => html`<text class="tick" x=${x(i) + 7} y=${y(i, v) + 4}>${text}</text>`)}</g>`)}
  </svg>`}</div>`;
}

// How far a project has come: a dot for each experiment on the day it ran, and a line for the best result so far.
export function Progress({ runs, metric, height = 260, bare, go }) {
  const ref = useRef(), width = useWidth(ref), [at, setAt] = useState(null), low = lowerWins(metric);
  const dots = runs.filter((r) => bestOf([r], metric)).sort((p, q) => p.ts - q.ts), values = dots.map((r) => r.metrics[metric]), end = Date.now() / 1000;
  if (!dots.length) return html`<div ref=${ref} />`;
  const a = dots[0].ts, c = Math.min(...values), d = Math.max(...values), pad = (d - c) * 0.08 || 0.5, levels = ticks(c - pad, d + pad, 4), [top, bottom, left, right] = bare ? [6, 6, 4, 4] : [12, 31, margin(levels, 13), 18];
  const x = (t) => left + ((t - a) / (end - a || 1)) * (width - left - right), y = (v) => height - bottom - ((v - c + pad) / (d - c + 2 * pad)) * (height - top - bottom);
  let best = null, path = '';
  const steps = new Set();
  dots.forEach((r) => { const v = r.metrics[metric]; if (best == null || (low ? v < best : v > best)) { path += best == null ? `M${x(r.ts)} ${y(v)}` : `H${x(r.ts)}V${y(v)}`; best = v; steps.add(r.id); } });
  const marks = Math.max(2, Math.floor((width - left - right) / 130)), move = (e) => { const box = ref.current.getBoundingClientRect(), far = (r) => Math.hypot(x(r.ts) - e.clientX + box.left, y(r.metrics[metric]) - e.clientY + box.top), near = dots.reduce((m, r) => (far(r) < far(m) ? r : m)); setAt(far(near) < 40 ? near : null); };
  return html`<div class="chart ${bare ? 'bare' : ''} ${at ? 'on-dot' : ''}" style=${{ minHeight: `${height}px` }} ref=${ref} onPointerMove=${bare ? null : move} onPointerLeave=${() => setAt(null)} onClick=${() => at && go && go(`/run/${at.id}`)}>${width > 0 && html`<svg width=${width} height=${height} role="img" aria-label="Best ${nice(metric)} so far: ${num(best)}, after ${dots.length} experiments">
      ${!bare && levels.map((v) => html`<g class="grid"><path d="M${left} ${y(v)}H${width - right}" /><text x=${left - 10} y=${y(v) + 4} text-anchor="end">${mark(v)}</text></g>`)}
      ${!bare && Array.from({ length: marks + 1 }, (_, i) => { const t = a + ((end - a) * i) / marks; return html`<text class="tick" x=${x(t)} y=${height - 8} text-anchor=${i ? (i === marks ? 'end' : 'middle') : 'start'}>${i === marks ? 'Today' : write('short', t)}</text>`; })}
      <path class="so-far" d=${`${path}H${width - right}`} />${dots.map((r) => html`<circle key=${r.id} class="try ${r.agent || 'script'} ${steps.has(r.id) ? 'step' : ''}" cx=${x(r.ts)} cy=${y(r.metrics[metric])} r=${bare ? 2.6 : at === r ? 6.5 : 4.5} />`)}</svg>`}
    ${at && html`<div class="tip ${x(at.ts) > width / 2 ? 'before' : ''}" style=${{ left: `${x(at.ts)}px`, top: `${Math.min(y(at.metrics[metric]), height - 90)}px` }}><strong>${at.name}</strong><span><b>${num(at.metrics[metric])}</b> ${nice(metric)}${steps.has(at.id) ? ', a new best' : ''}</span><span class="by"><${Mark} agent=${at.agent || 'script'} />${AGENTS[at.agent] || AGENTS.script}, ${when(at.ts)}</span></div>`}</div>`;
}
