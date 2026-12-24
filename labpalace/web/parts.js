// Small pieces every page shares: the planets that stand for agents, the fork that stands for a decision, text, dates, and fetching.
import { html, useEffect, useLayoutEffect, useState } from './vendor/preact-htm.js';
import { onDay, write } from './dates.js';

export const AGENTS = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', script: 'Scripts' };

// Each agent has its own planet. The pattern says who it was without relying on colour: plain, banded, half in shadow, or only an outline.
const slab = (r, from, to) => { const [a, b] = [from, to].map((y) => Math.sqrt(Math.max(0, 1 - y * y)) * r); return `M${-a} ${from * r}H${a}A${r} ${r} 0 0 1 ${b} ${to * r}H${-b}A${r} ${r} 0 0 1 ${-a} ${from * r}Z`; };
export const globe = (agent, r) => ({
  claude: html`<circle class="globe" r=${r} />`,
  chatgpt: html`<circle class="globe faint" r=${r} /><path class="globe" d=${slab(r, -1, -0.36) + slab(r, -0.14, 0.24) + slab(r, 0.46, 1)} />`,
  gemini: html`<circle class="globe faint" r=${r} /><path class="globe" d="M0 ${-r}A${r} ${r} 0 0 0 0 ${r}A${r * 0.42} ${r} 0 0 0 0 ${-r}Z" />`,
}[agent] || html`<circle class="globe hollow" r=${r * 0.84} stroke-width=${r * 0.32} />`);

export const Mark = ({ agent, size = 14 }) => html`<svg class="mark ${agent}" width=${size} height=${size} viewBox="-8 -8 16 16" aria-hidden="true">${globe(agent, 7.5)}</svg>`;
export const By = ({ agent }) => html`<span class="by"><${Mark} agent=${agent} />${AGENTS[agent] || agent}</span>`;

// A decision is a change of course: a solid line for the way that was taken, dashed ones for those that were not.
export const Fork = ({ agent, others = 0, size = 40 }) => {
  const n = Math.min(others, 4), low = [[], [27], [21, 31], [18, 25, 32], [16, 22, 28, 34]][n];
  return html`<svg class="fork ${agent}" width=${size * 1.1} height=${size * 0.9} viewBox="0 0 44 36" aria-hidden="true">
    ${low.map((y) => html`<path class="left" d="M12 18C21 18 21 ${y} 31 ${y}H34" /><circle class="left" cx="37" cy=${y} r="1.8" />`)}
    <path class="taken" d="M1 18H12C21 18 21 7 31 7H34" /><circle class="turn-at" cx="12" cy="18" r="2.6" /><circle class="taken-to" cx="38" cy="7" r="4.6" /></svg>`;
};

// Light or dark, as the computer is set, until someone picks the other one here.
const KEEP = 'labpalace', choices = () => { try { return JSON.parse(localStorage.getItem(KEEP) || '{}'); } catch { return {}; } };
export const choice = (name) => choices()[name];
export const choose = (name, value) => { try { localStorage.setItem(KEEP, JSON.stringify({ ...choices(), [name]: value })); } catch { /* private window: it lasts until the page closes */ } };
export function Theme() {
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', root = document.documentElement, [now, set] = useState(root.dataset.theme || system), next = now === 'dark' ? 'light' : 'dark';
  const turn = () => { if (next === system) delete root.dataset.theme; else root.dataset.theme = next; choose('theme', next === system ? undefined : next); set(next); };
  return html`<button type="button" class="icon theme" aria-label="Switch to ${next} colours" title="Switch to ${next} colours" onClick=${turn}><svg width="16" height="16" viewBox="0 0 16 16">${now === 'dark'
    ? html`<path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z" />` : html`<circle cx="8" cy="8" r="3" /><path d="M8 1v1.4M8 13.6V15M1 8h1.4M13.6 8H15M3 3l1 1M12 12l1 1M13 3l-1 1M4 12l-1 1" />`}</svg></button>`;
}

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
// Names of metrics as people write them: "val_miou" is "val mIoU", and "Validation mIoU" in a report.
const CASED = { miou: 'mIoU', iou: 'IoU', cmap: 'cmAP' }, LETTERS = /\b(rmse|mae|mse|s?mape|wape|f1|auc|auroc|auprc|bleu|rouge|wer|cer|fid|psnr|ssim|nll|ece|mrr|ndcg|r2)\b/gi, WHOLE = { val: 'validation', acc: 'accuracy', avg: 'average' };
export const nice = (key) => String(key).replace(/_/g, ' ').replace(LETTERS, (w) => w.toUpperCase()).replace(/\b(m?iou|cmap)\b/gi, (w) => CASED[w.toLowerCase()]);
export const formal = (key) => { const text = nice(key).replace(/\b(val|acc|avg)\b/g, (w) => WHOLE[w]); return /^[a-z]+\b/.test(text) ? text[0].toUpperCase() + text.slice(1) : text; };
export const diverged = (v) => /^[+-]?(nan|inf(inity)?)$/i.test(v); // such a result is stored as a word, as JSON has no number for it
export const lowerWins = (key) => /loss|err|rmse|mae|mse|mape|wape|nll|perplex|ppl|\bwer\b|\bcer\b|fid|latency|brier|ece|failed/i.test(key || '');
// The best experiment by a metric. One that failed, or whose result became "nan", is never the best.
export const bestOf = (runs, metric) => {
  const scored = runs.filter((r) => r.status !== 'failed' && r.metrics && typeof r.metrics[metric] === 'number'), low = lowerWins(metric);
  return scored.length ? scored.reduce((m, r) => ((low ? r.metrics[metric] < m.metrics[metric] : r.metrics[metric] > m.metrics[metric]) ? r : m)) : null;
};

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

export const others = (list) => { const all = (list || []).map(plain); return all.join(all.some((o) => /\s/.test(o)) ? '; ' : ', '); }; // phrases may have commas of their own

// `place` says how much of where it happened to show: true, 'agent' (on the project's page), 'day' (under its session and date) or false (in the session itself).
export const Decision = ({ d, place = true, onOutcome }) => {
  const over = d.alternatives || [], agent = d.agent || (d.decider === 'you' ? 'script' : d.decider);
  return html`<article class="decision ${d.outcome || ''}" id=${d.id}>
    <${Fork} agent=${agent} others=${over.length} />
    <div class="said-so">
      ${d.question && html`<p class="question">${d.question}</p>`}
      <h3>${place && d.room ? html`<a href="/room/${encodeURIComponent(d.room)}#${d.id}">${inline(d.chosen)}</a>` : inline(d.chosen)}</h3>
      ${d.why && html`<p class="why">${inline(d.why)}</p>`}
      ${over.length > 0 && html`<p class="over"><span>Instead of</span> ${others(over)}</p>`}
      ${d.outcome_note && html`<p class="note">${d.outcome_note}</p>`}
    </div>
    <p class="meta">${place === true && html`<a href="/wing/${encodeURIComponent(d.wing)}">${d.wing}</a>`}${(place === true || place === 'agent') && html`<${By} agent=${agent} />`}${place === 'day' ? html`<time>${write('time', d.ts)}</time>` : html`<${When} ts=${d.ts} />`}${ORIGIN[d.origin] && html`<span>${ORIGIN[d.origin]}</span>`}
      ${onOutcome && html`<label class="outcome"><span>Outcome</span><select id="outcome-${d.id}" value=${d.outcome || ''} onChange=${(e) => onOutcome(d.id, e.target.value)}>
        <option value="">No outcome yet</option><option value="held">Held up</option><option value="mixed">Mixed</option><option value="reversed">Reversed</option></select></label>`}</p></article>`;
};

export const saveOutcome = (id, outcome) => fetch('/api/outcome', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, outcome }) });
