// Small pieces every page shares: window shapes, the door strip, text, dates, and fetching.
import { html, useEffect, useLayoutEffect, useState } from './vendor/preact-htm.js';
import { onDay, write } from './dates.js';

export const AGENTS = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', script: 'Scripts' };

// Each agent has its own window. The shape says who it was without relying on colour.
export const ARCH = {
  claude: (x, y, w, h) => `M${x} ${y + h}V${y + w / 2}A${w / 2} ${w / 2} 0 0 1 ${x + w} ${y + w / 2}V${y + h}Z`,
  chatgpt: (x, y, w, h) => `M${x} ${y + h}V${y + w * 0.6}C${x} ${y + w * 0.26} ${x + w * 0.4} ${y + w * 0.24} ${x + w / 2} ${y - w * 0.1}C${x + w * 0.6} ${y + w * 0.24} ${x + w} ${y + w * 0.26} ${x + w} ${y + w * 0.6}V${y + h}Z`,
  gemini: (x, y, w, h) => `M${x} ${y + h}V${y + w * 0.3}L${x + w * 0.3} ${y}H${x + w * 0.7}L${x + w} ${y + w * 0.3}V${y + h}Z`,
  script: (x, y, w, h) => `M${x} ${y + h / 2}a${w / 2} ${w / 2} 0 1 0 ${w} 0a${w / 2} ${w / 2} 0 1 0 ${-w} 0Z`,
};
export const arch = (agent, ...box) => (ARCH[agent] || ARCH.script)(...box);

export const Mark = ({ agent, size = 18 }) => html`
  <svg class="mark ${agent}" width=${size * 0.72} height=${size} viewBox="0 -1 13 19" aria-hidden="true"><path d=${arch(agent, 0.5, 1, 12, 16)} /></svg>`;

export const By = ({ agent }) => html`<span class="by"><${Mark} agent=${agent} size="15" />${AGENTS[agent] || agent}</span>`;

// The motif of the whole site: the door that was taken stands open, the ones turned down stay shut.
export const Doors = ({ agent, shut = 0, size = 40 }) => {
  const n = Math.min(shut, 4), w = 22, step = 17;
  return html`<svg class="doors ${agent}" width=${((w + 4 + n * step) * size) / 40} height=${size} viewBox="0 -2 ${w + 4 + n * step} 40" aria-hidden="true">
    ${Array.from({ length: n }, (_, i) => html`<path class="shut" d=${arch('claude', w + 5 + i * step, 11, 13, 26)} />`)}
    <path class="frame" d=${arch('claude', 1, 1, w, 36)} /><path class="open" d=${arch('claude', 4, 4.5, w - 6, 32.5)} />
    <path class="leaf" d="M${w - 2} 13L${w - 7.5} 16.5V38L${w - 2} 37Z" /></svg>`;
};

const kept = new Map(); // recent answers, so going back to a page shows it at once

export function useData(path, version) {
  const [state, set] = useState({ path: null, data: null });
  useEffect(() => {
    let current = true;
    if (path) fetch(path).then((r) => r.json()).then((data) => {
      kept.delete(path); kept.set(path, data);
      if (kept.size > 12) kept.delete(kept.keys().next().value);
      if (current) set({ path, data });
    }).catch(() => {}); // the strip at the top says when LabPalace has stopped
    return () => { current = false; };
  }, [path, version]);
  return state.path === path ? state.data : kept.get(path) || null; // keep showing old data while the same page refreshes, never another page's
}

const bounds = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };

// Measures an element at once and again whenever its size changes, and tells what is new.
export function useSize(ref, tell, measure = bounds) {
  useLayoutEffect(() => {
    let last, frame;
    const look = () => { const now = ref.current && measure(ref.current); if (now != null && String(now) !== last) { last = String(now); tell(now); } };
    const watch = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(look); }); // in the next frame: browsers complain when a page changes while they are measuring it
    look();
    if (ref.current) watch.observe(ref.current);
    return () => { watch.disconnect(); cancelAnimationFrame(frame); };
  }, []);
}

const DAY = 86400;
export const when = (ts) => {
  if (!ts) return '';
  const date = new Date(ts * 1000), ago = Date.now() / 1000 - ts;
  if (ago < 90) return 'just now';
  if (ago < 3600) return `${Math.round(ago / 60)} min ago`;
  if (ago < DAY && date.getDate() === new Date().getDate()) return write('time', ts);
  return write(date.getFullYear() === new Date().getFullYear() ? 'short' : 'shortYear', ts);
};
export const span = (s) => (s == null ? '' : s < 1 ? 'under 1 s' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 2 * DAY ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / DAY)} days`);
export const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const num = (v) => {
  if (typeof v !== 'number') return String(v ?? '');
  if (Number.isInteger(v)) return v.toLocaleString();
  const a = Math.abs(v);
  return a >= 1000 ? Math.round(v).toLocaleString() : a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : String(a >= 0.0001 ? Number(v.toPrecision(3)) : Number(v.toPrecision(3)).toExponential());
};
export const nice = (key) => String(key).replace(/_/g, ' ');
export const diverged = (v) => /^[+-]?(nan|inf(inity)?)$/i.test(v); // such a result is stored as a word, as JSON has no number for it
export const lowerWins = (key) => /loss|err|rmse|mae|mse|mape|wape|nll|perplex|ppl|\bwer\b|\bcer\b|fid|latency|brier|ece|failed/i.test(key || '');

// Agents write in Markdown. Draw the common parts as elements; everything stays text, so nothing in a transcript can run.
export const inline = (text) => text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\))/).map((part) =>
  part[0] === '`' && part.length > 2 ? html`<code>${part.slice(1, -1)}</code>`
    : part.startsWith('**') && part.length > 4 ? html`<strong>${part.slice(2, -2)}</strong>`
      : /^\[.+\]\(.+\)$/.test(part) ? part.slice(1, part.indexOf('](')) : part);

// One line of plain words, for places too small for formatting.
export const plain = (text) => (text || '').replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/\*{2,}|`+|^#+\s+/gm, '').replace(/\s+/g, ' ').trim();

export const Prose = ({ text }) => {
  const blocks = [];
  (text || '').split(/(```[\s\S]*?(?:```|$))/).forEach((chunk) => {
    if (chunk.startsWith('```')) return blocks.push(html`<pre>${chunk.replace(/^```.*\n?/, '').replace(/\n?```$/, '')}</pre>`);
    chunk.split(/\n{2,}/).filter((p) => p.trim()).forEach((p) => {
      const lines = p.trim().split('\n');
      if (lines.every((l) => /^\s*([-*•]|\d+[.)])\s/.test(l))) blocks.push(html`<ul>${lines.map((l) => html`<li>${inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>`)}</ul>`);
      else if (lines.some((l) => /^\s*\|.*\|/.test(l))) blocks.push(html`<pre>${p.trim()}</pre>`);
      else blocks.push(html`<p>${lines.map((l, i) => html`${i > 0 && html`<br />`}${/^#+\s/.test(l) ? html`<strong>${inline(l.replace(/^#+\s+/, ''))}</strong>` : inline(l)}`)}</p>`);
    });
  });
  return html`<div class="prose">${blocks}</div>`;
};

// A date you can click, to see that day on the timeline.
export const When = ({ ts }) => ts && html`<a class="on" href=${onDay(ts)}><time>${when(ts)}</time></a>`;

// Where a decision came from, when the agent did not log it itself.
const ORIGIN = { asked: 'picked by you', plan: 'from a plan', noticed: 'noticed in what it said' };

// `place` says how much of where it happened to show: true, 'agent' (on the project's page), 'day' (under its session and date) or false (in the room itself).
export const Decision = ({ d, place = true, onOutcome }) => {
  const over = d.alternatives || [], agent = d.agent || (d.decider === 'you' ? 'script' : d.decider);
  return html`<article class="decision ${d.outcome || ''}" id=${d.id}>
    <${Doors} agent=${agent} shut=${over.length} />
    <div>
      ${d.question && html`<p class="question">${d.question}</p>`}
      <h3>${place && d.room ? html`<a href="/room/${encodeURIComponent(d.room)}#${d.id}">${inline(d.chosen)}</a>` : inline(d.chosen)}</h3>
      ${over.length > 0 && html`<p class="over"><span>over</span> ${over.map((a, i) => html`${i > 0 && ', '}<s>${plain(a)}</s>`)}</p>`}
      ${d.why && html`<p class="why">${inline(d.why)}</p>`}
      <p class="meta">${place === true && html`<a href="/wing/${encodeURIComponent(d.wing)}">${d.wing}</a>`}${(place === true || place === 'agent') && html`<${By} agent=${agent} />`}${place === 'day' ? html`<time>${write('time', d.ts)}</time>` : html`<${When} ts=${d.ts} />`}${ORIGIN[d.origin] && html`<span>${ORIGIN[d.origin]}</span>`}
        ${onOutcome && html`<label>Outcome <select id="outcome-${d.id}" value=${d.outcome || ''} onChange=${(e) => onOutcome(d.id, e.target.value)}>
          <option value="">Not known yet</option><option value="held">Held up</option><option value="mixed">Mixed</option><option value="reversed">Reversed</option></select></label>`}</p>
      ${d.outcome_note && html`<p class="note">${d.outcome_note}</p>`}
    </div></article>`;
};

export const saveOutcome = (id, outcome) => fetch('/api/outcome', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, outcome }) });
