// The front page: the whole history as a landscape you can zoom into by date, and the same stretch of time in words below it.
import { html, useEffect, useMemo, useRef, useState } from './vendor/preact-htm.js';
import { AGENTS, Decision, Mark, count, nice, num, plain, saveOutcome, useData, useSize } from './parts.js';
import { Spark, useWidth } from './chart.js';
import { Scene } from './scene.js';
import { DAY, HOUR, SHORTCUTS, asked, call, day, link, onDay, ruler, times, write } from './dates.js';

const LEDGE = 12; // the most ridges to draw; past that, the quietest projects share one

// One ridge per project, the most recent in front.
export function ridges(sittings, hidden) {
  const wings = new Map();
  for (const s of sittings) if (!hidden.includes(s.wing)) {
    s.room = { id: s.id, agent: s.agent, title: s.title, started: s.started, live: s.live, decisions: s.decisions.length, runs: s.runs.length };
    wings.set(s.wing, [...(wings.get(s.wing) || []), s]);
  }
  const lanes = [...wings].map(([name, items]) => ({ name, items, last: Math.max(...items.map((i) => i.ended)) })).sort((a, b) => a.last - b.last), rest = lanes.splice(0, lanes.length > LEDGE ? lanes.length - LEDGE + 1 : 0);
  if (rest.length) lanes.unshift({ name: count(rest.length, 'more project'), many: true, items: rest.flatMap((l) => l.items).sort((a, b) => a.started - b.started) });
  lanes.forEach((l) => l.items.forEach((i) => { i.lane = l.name; }));
  return lanes;
}

// Remembered in this browser: projects kept off the page, and single things kept out of an update.
const KEEP = 'labpalace';
export function useChoice(name) {
  const read = () => { try { return JSON.parse(localStorage.getItem(KEEP) || '{}')[name] || []; } catch { return []; } }, [value, set] = useState(read);
  return [value, (next) => { set(next); try { localStorage.setItem(KEEP, JSON.stringify({ ...JSON.parse(localStorage.getItem(KEEP) || '{}'), [name]: next })); } catch { /* private window: it lasts until the page closes */ } }];
}

export const within = (items, a, b) => items.filter((s) => s.ended > a && s.started < b);
// Zooming to a day goes to the part of it when something happened.
export function fit([a, b], items) {
  const there = b - a < 26 * HOUR && b - a > 22 * HOUR ? within(items, a, b) : [];
  if (!there.length) return { a, b };
  const from = Math.max(a - 6 * HOUR, Math.min(...there.map((s) => s.started))), to = Math.min(b + 6 * HOUR, Math.max(...there.map((s) => s.ended))), pad = Math.max((to - from) * 0.13, 12 * 60);
  return { a: from - pad, b: to + pad };
}

let known = {}; // small curves already fetched, by experiment
export function useSparks(ids, version) {
  const found = useData(ids.length ? `/api/sparks?ids=${ids.slice(0, 80).join(',')}` : null, version);
  if (found) known = { ...known, ...found };
  return known;
}

export function Ruler({ cam, width, X, items, calm, onLight = () => {} }) {
  const { fine, coarse } = ruler(cam.a, cam.b, width, calm);
  const cell = (c, row) => {
    const l = Math.max(0, X(c.a)), r = Math.min(width, X(c.b)), full = X(c.b) - X(c.a), fits = row || (/hour|minute/.test(c.unit) ? X(c.a) > -4 : r - l > Math.min(full, c.unit === 'day' ? 30 : 84) - 2), words = !fits ? [] : c.unit === 'day' && !row && r - l < full * 0.8 ? ['', write('day', c.a)] : c.name(c, r - l), there = c.unit === 'day' || row ? within(items, c.a, c.b) : [], [y] = call(c.a, c.b);
    return r - l > 1 && html`<a key=${c.unit + c.a} href=${link(c.a, c.b)} class="by-${c.unit} ${c.unit === 'day' && !row && !there.length ? 'bare' : ''}" style=${{ left: `${l}px`, width: `${r - l}px` }} aria-label="Zoom in to ${y}${there.length ? `, ${count(there.length, 'session')}` : ''}"
      onPointerEnter=${() => onLight([c.a, c.b])} onPointerLeave=${() => onLight(null)} onFocus=${() => onLight([c.a, c.b])} onBlur=${() => onLight(null)}>${X(c.a) >= 0 && html`<i />`}<span>${words.map((w, i) => (words.length > 1 && !i ? w && html`<small>${w}</small>` : html`<b>${w}</b>`))}</span>
      ${c.unit === 'day' && !row && there.length > 0 && html`<em>${[...new Set(there.map((s) => s.agent))].map((a) => html`<u class=${a} />`)}</em>`}</a>`;
  };
  return html`<nav class="ruler" aria-label="Dates. Choose one to zoom in."><div>${fine.map((c) => cell(c))}</div>${coarse.length > 0 && html`<div class="coarse">${coarse.map((c) => cell(c, 1))}</div>`}</nav>`;
}

// All of it in one strip. Drag the window to move, or its edges to zoom.
function Whole({ cam, whole, items, hands }) {
  const box = useRef(), width = useWidth(box), X = (t) => 10 + ((t - whole.a) / (whole.b - whole.a)) * (width - 20), l = Math.max(0, X(cam.a)), r = Math.min(width, X(cam.b)), hold = useRef();
  const down = (e) => { const x = e.clientX - e.currentTarget.getBoundingClientRect().left, edge = Math.abs(x - l) < 10 ? 'l' : Math.abs(x - r) < 10 ? 'r' : x > l && x < r ? 'm' : 'j'; e.currentTarget.setPointerCapture(e.pointerId); hold.current = { edge, x, a: cam.a, b: cam.b }; hands.current.hold(true); if (edge === 'j') { move(e); hold.current.edge = 'm'; } }, up = () => { if (hold.current) { hold.current = null; hands.current.hold(false); } };
  const move = (e) => {
    const h = hold.current, x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    if (!h) return;
    const by = ((x - h.x) / (width - 20)) * (whole.b - whole.a), half = (cam.b - cam.a) / 2, t = whole.a + ((x - 10) / (width - 20)) * (whole.b - whole.a);
    if (h.edge === 'j') { h.a = t - half; h.b = t + half; h.x = x; return hands.current.set(h.a, h.b); }
    hands.current.set(h.edge === 'r' ? h.a : Math.min(h.a + by, h.edge === 'l' ? h.b - 300 : Infinity), h.edge === 'l' ? h.b : Math.max(h.b + by, h.edge === 'r' ? h.a + 300 : -Infinity));
  };
  const marks = useMemo(() => items.map((s) => { const tall = 7 + Math.min(18, (s.room.decisions + s.room.runs) * 3); return html`<rect class=${s.agent} x=${X(s.started)} y=${32 - tall} width=${Math.max(2.5, X(s.ended) - X(s.started))} height=${tall} rx="1" />`; }), [items, whole, width]);
  return html`<div class="strip" ref=${box}>${width > 0 && html`<svg class="whole" width=${width} height="38" aria-hidden="true" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}>
    ${marks}<path class="veil" d="M0 0H${l}V38H0ZM${r} 0H${width}V38H${r}Z" /><rect class="pane" x=${Math.min(l, (l + r) / 2 - 7) + 1} y="1" width=${Math.max(12, r - l - 2)} height="36" rx="5" />${r - l > 40 && html`<path class="grip" d="M${l + 7} 13v12M${r - 7} 13v12" />`}</svg>`}</div>`;
}

// Which projects to show. The same choice holds for updates, so what is hidden here stays out of a meeting.
export function Choose({ wings, hidden, onHide, children }) {
  const ref = useRef(), left = wings.filter((w) => !hidden.includes(w)).length;
  useEffect(() => { // on the whole window, because Safari does not focus what you click
    const box = ref.current, away = (e) => { if (!box.contains(e.target)) box.open = false; };
    const escape = (e) => { if (e.key !== 'Escape' || !box.open) return; e.stopPropagation(); box.open = false; if (box.contains(document.activeElement)) box.querySelector('summary').focus(); };
    addEventListener('pointerdown', away); addEventListener('keydown', escape, true);
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', escape, true); };
  }, []);
  return html`<details class="choose" ref=${ref}>
    <summary>${left === wings.length ? 'Projects' : `${left} of ${wings.length} projects`}</summary>
    <div>${wings.map((w) => html`<label key=${w}><input type="checkbox" checked=${!hidden.includes(w)} onChange=${(e) => onHide(e.target.checked ? hidden.filter((h) => h !== w) : [...hidden, w])} />${w}</label>`)}${children}</div></details>`;
}

export const Sentence = ({ items }) => {
  const by = Object.keys(AGENTS).map((a) => [a, items.filter((s) => s.agent === a).length]).filter(([, n]) => n), said = ([a, n], i) => (a === 'script' ? `${count(n, 'script')} run by hand` : html`${i ? n : count(n, 'session')} with <span class="agent"><${Mark} agent=${a} size="19" />${AGENTS[a]}</span>`), decisions = items.reduce((n, s) => n + s.room.decisions, 0), runs = items.reduce((n, s) => n + s.room.runs, 0);
  if (!items.length) return html`Nothing was recorded then.`;
  return html`${by.map((b, i) => html`${i ? (i === by.length - 1 ? ' and ' : ', ') : ''}${said(b, i)}`)}. ${[decisions && count(decisions, 'decision'), runs && count(runs, 'experiment')].filter(Boolean).join(' and ')}${decisions + runs ? '.' : ''}`;
};

// The names of projects, and of sessions where there is room under them.
function Names({ lanes, items, ridges: hills, base, u, near, width }) {
  const taken = [], free = (b) => !taken.some((t) => b.l < t.r && b.r > t.l && b.t < t.b && b.b > t.t), narrow = width < 700;
  const seen = lanes.map((l, i) => ({ l, top: hills[i](60) + 6, busy: items.some((p) => p.lane === i) })).filter((n) => n.busy); // a ridge with nothing on it in this time is only a hill
  items.forEach((p) => { const wing = p.wings ? u * 1.2 : 0; taken.push({ l: p.x - p.w / 2 - 4 - (p.wings > 1 ? wing : 0), r: p.x + p.w / 2 + 4 + wing, t: base(p) - p.h - p.roof - 4, b: base(p) + 4 }); });
  let below = -Infinity;
  const labels = near > 0.5 ? [] : seen.filter((n) => { // each stays clear of the name above it, and to the right of any building in its way
    const top = Math.max(n.top, below), wide = n.l.name.length * 8.6;
    if (top - n.top > 18) return false;
    n.top = top;
    for (n.x = 18; n.x < width * 0.6; ) { const b = { l: n.x - 4, r: n.x + wide, t: top - 1, b: top + 20 }, hit = taken.find((t) => b.l < t.r && b.r > t.l && b.t < t.b && b.b > t.t); if (!hit) { taken.push(b); below = top + 21; return true; } n.x = hit.r + 10; }
    return false;
  });
  const titled = [...items].filter((p) => (near > 0.5 ? p.w < 130 : p.floor < 1) && u > 19).sort((a, b) => b.held - a.held).map((p) => {
    const text = plain(p.s.title), wide = Math.min(narrow ? 130 : 190, text.length * 7.3 + 6), at = near > 0.5 ? { t: base(p) - p.h - p.roof - 24, b: base(p) - p.h - p.roof - 4 } : { t: base(p) + 8, b: base(p) + 27 }, box = { ...at, l: p.x - wide / 2, r: p.x + wide / 2 };
    if (box.l < 4 || box.r > width - 4 || !free(box)) return null;
    taken.push(box);
    return html`<span key=${p.s.key} class="title" style=${{ left: `${p.x}px`, top: `${box.t}px`, maxWidth: `${wide + 8}px` }}>${text}</span>`;
  });
  return html`<div class="names">${titled}${labels.map(({ l, top, x }) => (l.many ? html`<span key=${l.name} class="ridge-name" style=${{ left: `${x}px`, top: `${top}px`, opacity: 1 - near }}>${l.name}</span>`
    : html`<a key=${l.name} class="ridge-name" href="/wing/${encodeURIComponent(l.name)}" style=${{ left: `${x}px`, top: `${top}px`, opacity: 1 - near }}>${l.name}</a>`))}</div>`;
}

// What stands in the sky. The landscape starts below it, however many lines it takes.
function Head({ onSize, children }) {
  const ref = useRef();
  useSize(ref, onSize, (e) => e.offsetTop + e.offsetHeight + (e.offsetWidth < 760 ? 84 : 34));
  return html`<div class="head" ref=${ref}>${children}</div>`;
}

function Tip({ at, width }) {
  const body = at.d ? html`<strong>${plain(at.d.chosen)}</strong>${at.d.question && html`<span>${at.d.question}</span>`}${at.d.why && html`<p>${plain(at.d.why)}</p>`}`
    : at.run ? html`<strong>${at.run.name}</strong>${at.run.headline && html`<span>${nice(at.run.headline)} ${num((at.run.metrics || {})[at.run.headline])}</span>`}${at.run.conclusion && html`<p>${at.run.conclusion}</p>`}`
      : html`<strong>${plain(at.room.title)}</strong><span>${AGENTS[at.room.agent] || at.room.agent}, ${write('short', at.room.started)}, ${write('time', at.room.started)}</span><span>${count(at.room.decisions, 'decision')}, ${count(at.room.runs, 'experiment')}</span>`;
  return html`<div class="tip" style=${{ left: `${Math.max(150, Math.min(width - 150, at.x))}px`, top: `${Math.max(96, at.y - 8)}px` }}>${body}</div>`;
}

/* ---------- The same time, in words ---------- */

function Sitting({ s, sparks, onOutcome }) {
  const [all, setAll] = useState(false), some = all ? s.decisions : s.decisions.slice(0, 4), runs = all ? s.runs : s.runs.slice(0, 6), more = s.decisions.length - some.length + s.runs.length - runs.length;
  return html`<article class="sitting ${s.agent}" id=${`s-${s.key}`}><${Mark} agent=${s.agent} size="26" />
    <h3><a href="/room/${encodeURIComponent(s.id)}">${plain(s.title)}</a></h3><p class="meta"><a href="/wing/${encodeURIComponent(s.wing)}">${s.wing}</a><span>${AGENTS[s.agent] || s.agent}</span><time>${s.live ? 'in use now' : times(s.started, s.ended)}</time></p>
    ${runs.length > 0 && html`<ul class="wall-of">${runs.map((r) => { const v = r.status !== 'failed' && r.headline && r.metrics ? r.metrics[r.headline] : null; return html`<li key=${r.id}><a href="/run/${r.id}" class=${s.agent}><i><${Spark} points=${sparks[r.id]} agent=${s.agent} width="150" height="62" /></i>${v != null ? html`<b>${num(v)}</b> <span>${nice(r.headline)}</span>` : html`<b>${r.status[0].toUpperCase() + r.status.slice(1)}</b>`}<em>${r.name}</em></a></li>`; })}</ul>`}
    ${some.map((d) => html`<${Decision} key=${d.id} d=${{ ...d, agent: s.agent, room: s.id }} place="day" onOutcome=${onOutcome} />`)}
    ${more > 0 && html`<button type="button" class="more" onClick=${() => setAll(true)}>Show ${more} more</button>`}</article>`;
}

function Diary({ items, range, all, sparks, bump }) {
  const [most, setMost] = useState(8), days = useMemo(() => {
    const out = new Map();
    [...items].sort((a, b) => b.started - a.started).forEach((s) => { const [d] = day(s.started); out.set(d, [...(out.get(d) || []), s]); });
    return [...out];
  }, [items]);
  useEffect(() => setMost(8), [range && range.join()]);
  if (!days.length) {
    const middle = range ? (range[0] + range[1]) / 2 : 0, next = all.length && all.reduce((m, s) => (Math.abs(s.started - middle) < Math.abs(m.started - middle) ? s : m));
    return html`<p class="none">Nothing was recorded then.${next && html` The nearest day with work is <a href=${onDay(next.started)}>${write('date', next.started)}</a>.`}</p>`;
  }
  return html`${days.slice(0, most).map(([d, list]) => html`<section class="one-day" key=${d}><h2><a href=${onDay(d + HOUR)}><b>${write('day', d)}</b><span>${write('weekday', d)}<br />${write('month', d)}</span></a></h2><div>${list.map((s) => html`<${Sitting} key=${s.key} s=${s} sparks=${sparks} onOutcome=${(id, o) => saveOutcome(id, o).then(bump)} />`)}</div></section>`)}
    ${days.length > most && html`<button type="button" class="more" onClick=${() => setMost(most + 12)}>Show earlier days</button>`}`;
}

/* ---------- The page ---------- */

export function Timeline({ query, version, bump, go }) {
  const data = useData('/api/timeline', version), [hidden, setHidden] = useChoice('hidden'), hands = useRef(), [tip, setTip] = useState(null), [beam, setBeam] = useState(null), [sky, setSky] = useState(180);
  const lanes = useMemo(() => (data && data.sittings ? ridges(data.sittings, hidden) : []), [data, hidden]), items = useMemo(() => lanes.flatMap((l) => l.items).sort((a, b) => a.started - b.started), [lanes]);
  const address = String(query), range = useMemo(() => asked(query), [address]), now = Date.now() / 1000;
  const whole = useMemo(() => { const from = items.length ? items[0].started : now - DAY, to = Math.max(now, ...items.map((s) => s.ended)), short = Math.max(0, 8 * HOUR - (to - from)); return { a: from - short, b: to }; }, [items]);
  const view = useMemo(() => (range ? fit(range, items) : (width) => { const [l, r] = width > 760 ? [176, 60] : [22, 22], px = (width - l - r) / (whole.b - whole.a); return { a: whole.a - l / px, b: whole.b + r / px }; }), [address, items, whole]);
  const shown = useMemo(() => (range ? within(items, ...range) : items), [items, address]), visible = useMemo(() => shown.slice(-30).flatMap((s) => s.runs.map((r) => r.id)), [shown]), sparks = useSparks(visible, version);
  const keys = useRef(); // the arrows, + and - work wherever you are on the page
  useEffect(() => { const press = (e) => keys.current && keys.current(e); addEventListener('keydown', press); return () => removeEventListener('keydown', press); }, []);
  const wings = useMemo(() => (data && data.sittings ? [...new Set(data.sittings.map((s) => s.wing))].sort((a, b) => a.localeCompare(b)) : []), [data]);
  if (!data) return null;
  if (!data.sittings.length) return html`<main class="page empty"><h1>Nothing on the timeline yet</h1><p>Work with Claude, ChatGPT or Gemini as you normally do. Each session gets a place here on the day it happened, with its decisions and experiments inside.</p><p>To see what a full one looks like, run <code>labpalace demo</code>.</p></main>`;

  const rest = (cam) => { const everything = cam.b - cam.a >= (whole.b - whole.a) * 0.985; go(everything ? '/' : link(Math.round(cam.a / 60) * 60, Math.round(cam.b / 60) * 60), true); };
  keys.current = (e) => {
    const act = { '+': () => hands.current.zoom(0.5), '=': () => hands.current.zoom(0.5), '-': () => hands.current.zoom(2), ArrowLeft: () => hands.current.pan(-0.3), ArrowRight: () => hands.current.pan(0.3), Escape: () => go('/'), 0: () => go('/') }[e.key];
    if (act && hands.current && !e.metaKey && !e.ctrlKey && !e.altKey && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); act(); }
  };
  const on = query.get('on');
  return html`<a class="skip" href="#diary">Skip the timeline</a><div class="time">
    <${Scene} lanes=${lanes} view=${view} whole=${whole} sky=${sky} sparks=${sparks} hands=${hands} onRest=${rest} onPoint=${setTip} version=${version}>${(f) => {
    const [name, exact] = f.moving && (!range || !on) ? call(f.cam.a, f.cam.b) : range ? call(...range) : call(whole.a, whole.b), there = f.moving ? within(items, f.cam.a, f.cam.b) : shown, from = beam && Math.max(0, f.X(beam[0]));
    return html`${beam && html`<i class="beam" style=${{ left: `${from}px`, width: `${Math.min(f.width, f.X(beam[1])) - from}px` }} />`}
      <${Names} ...${f} />${tip && !f.moving && html`<${Tip} at=${tip} width=${f.width} />`}
      <${Head} onSize=${setSky}><div><h1>${name}</h1>${shown.length > 0 && html`<a class="present" href=${`/present${address && `?${address}`}`}><svg width="13" height="14" aria-hidden="true"><path d="M1 1v12l11-6Z" /></svg>Present</a>`}</div>
        <p class="sum">${exact && html`<strong>${exact}</strong>`}<${Sentence} items=${there} /></p><//>
      <div class="dates"><${Ruler} ...${f} items=${items} onLight=${setBeam} />
        <div class="reins"><nav aria-label="Jump to"><a href="/" aria-current=${range ? null : 'true'}>All time</a>${SHORTCUTS.map(([k, text]) => html`<a href="/?on=${k}" aria-current=${on === k ? 'true' : null}>${text}</a>`)}</nav>
          <${Whole} cam=${f.cam} whole=${whole} items=${items} hands=${hands} />${wings.length > 1 && html`<${Choose} wings=${wings} hidden=${hidden} onHide=${setHidden} />`}
          <div class="zoom"><button type="button" aria-label="Zoom out" onClick=${() => hands.current.zoom(2)}><svg width="18" height="18"><path d="M3 9h12" /></svg></button><button type="button" aria-label="Zoom in" onClick=${() => hands.current.zoom(0.5)}><svg width="18" height="18"><path d="M3 9h12M9 3v12" /></svg></button></div></div></div>`;
  }}<//></div>
    <main class="page diary" id="diary" tabindex="-1"><${Diary} items=${shown} range=${range} all=${items} sparks=${sparks} bump=${bump} /></main>`;
}
