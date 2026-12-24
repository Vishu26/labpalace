// The front page: the whole history as orbits you can zoom into by date, and the same stretch of time in words below it.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from './vendor/preact-htm.js';
import { AGENTS, Decision, Mark, bestOf, choice, choose, count, diverged, nice, num, plain, saveOutcome, useData } from './parts.js';
import { Spark, useWidth } from './chart.js';
import { NEAREST, Space } from './space.js';
import { DAY, HOUR, SHORTCUTS, asked, call, day, link, onDay, ruler, times, write } from './dates.js';

const MOST = 10; // orbits; past that, the quietest projects share one

// Every project with its sessions and its best result, the most recent first.
export function projects(sittings, metrics) {
  const wings = new Map();
  for (const s of sittings) wings.set(s.wing, [...(wings.get(s.wing) || []), s]);
  return [...wings].map(([name, items]) => { const runs = items.flatMap((i) => i.runs.map((r) => ({ ...r, agent: i.agent }))); return { name, items, runs, metric: metrics[name], best: bestOf(runs, metrics[name]), last: Math.max(...items.map((i) => i.ended)) }; }).sort((x, y) => y.last - x.last);
}

// One orbit for each.
export function orbits(sittings, hidden, metrics) {
  const lanes = projects(sittings.filter((s) => !hidden.includes(s.wing)), metrics), rest = lanes.length > MOST ? lanes.splice(MOST - 1) : [];
  if (rest.length) lanes.push({ name: count(rest.length, 'more project'), many: true, items: rest.flatMap((l) => l.items).sort((x, y) => x.started - y.started) });
  return lanes;
}

// Remembered in this browser: projects kept off the page, and single things kept out of an update.
export function useChoice(name) {
  const [value, set] = useState(() => choice(name) || []);
  return [value, (next) => { set(next); choose(name, next); }];
}

export const within = (items, a, b) => items.filter((s) => s.ended > a && s.started < b);
// Zooming to a day goes to the part of it when something happened.
export function fit([a, b], items) {
  const there = b - a < 26 * HOUR && b - a > 22 * HOUR ? within(items, a, b) : [];
  if (!there.length) return { a, b };
  const from = Math.max(a - 6 * HOUR, Math.min(...there.map((s) => s.started))), to = Math.min(b + 6 * HOUR, Math.max(...there.map((s) => s.ended))), pad = Math.max((to - from) * 0.13, (NEAREST - to + from) / 2);
  return { a: from - pad, b: to + pad };
}

let known = {}; // small curves already fetched, by experiment
function useSparks(ids, version) {
  const found = useData(ids.length ? `/api/sparks?ids=${ids.slice(0, 80).join(',')}` : null, version);
  if (found) known = { ...known, ...found };
  return known;
}

function Ruler({ cam, width, X, items, calm, onLight = () => {} }) {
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
  const marks = useMemo(() => items.map((s) => { const tall = 4 + Math.min(18, (s.decisions.length + s.runs.length) * 2.4); return html`<rect class=${s.agent} x=${X(s.started)} y=${18 - tall / 2} width=${Math.max(3, X(s.ended) - X(s.started))} height=${tall} rx="1.5" />`; }), [items, whole, width]);
  return html`<div class="strip" ref=${box}>${width > 0 && html`<svg class="whole" width=${width} height="36" aria-hidden="true" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}>
    ${marks}<path class="veil" d="M0 0H${l}V36H0ZM${r} 0H${width}V36H${r}Z" /><rect class="pane" x=${Math.min(l, (l + r) / 2 - 7) + 0.5} y="0.5" width=${Math.max(13, r - l - 1)} height="35" rx="6" />${r - l > 40 && html`<path class="grip" d="M${l + 6.5} 12v12M${r - 6.5} 12v12" />`}</svg>`}</div>`;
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

// How much was done, and by whom.
const Sums = ({ items }) => {
  const by = Object.keys(AGENTS).map((a) => [a, items.filter((s) => s.agent === a).length]).filter(([, n]) => n), decisions = items.reduce((n, s) => n + s.decisions.length, 0), runs = items.reduce((n, s) => n + s.runs.length, 0);
  if (!items.length) return html`<span>Nothing was recorded then.</span>`;
  return html`<span>${count(items.length, 'session')}, ${count(decisions, 'decision')}, ${count(runs, 'experiment')}</span>${by.map(([a, n]) => html`<span class="by"><${Mark} agent=${a} />${AGENTS[a]} <b>${n}</b></span>`)}`;
};

// The names of the projects, each at the start of its orbit, with its best result so far: under the name, or next to it when the orbits are close together.
const Lanes = ({ f }) => html`<div class="lanes ${f.narrow ? 'over' : ''}">${f.lanes.map((l) => {
  const top = f.narrow ? l.top + f.sag(40) : l.y + f.sag(0), busy = f.lanes.filter((x) => x.busy), tight = busy.some((x, i) => i && x.y - busy[i - 1].y < 44), best = l.best && !f.narrow && l.busy && num(l.best.metrics[l.metric]), style = { transform: `translateY(${top.toFixed(1)}px)` };
  return l.many ? html`<span key=${l.name} class="lane" style=${style}><b>${l.name}</b></span>`
    : html`<a key=${l.name} class="lane ${l.busy ? '' : 'bare'} ${tight ? 'tight' : ''}" href="/wing/${encodeURIComponent(l.name)}" style=${style}><b>${l.name}</b>${best && html`<small title="Best ${nice(l.metric)}"><strong>${best}</strong>${!tight && ` ${nice(l.metric)}`}</small>`}</a>`;
})}</div>`;

// Titles of sessions, where there is room for one: under its planet, over it, or beside it along the orbit. Never as near to another planet, or it would seem to belong to that one.
function Titles({ items, lanes, narrow, sag, width, height, now }) {
  const taken = [...items.map((p) => ({ l: p.x - p.w / 2 - 3, r: p.x + p.w / 2 + 3, t: p.cy - p.h / 2 - 1, b: p.cy + p.h / 2 + 1 })), { l: now - 20, r: now + 20, t: 0, b: 22 }, ...(narrow ? lanes.map((l) => ({ l: 0, r: 24 + l.name.length * 7.8, t: l.top + sag(40) - 2, b: l.top + sag(40) + 22 })) : [])], free = (b) => b.l > 4 && b.r < width - 4 && b.b < height - 6 && !taken.some((t) => b.l < t.r && b.r > t.l && b.t < t.b && b.b > t.t);
  return html`<div class="titles">${items.filter((p) => p.open < 0.4 && p.r > 5.5).sort((a, b) => b.r - a.r || b.s.started - a.s.started).map((p) => {
    const text = plain(p.s.title), wide = Math.min(200, text.length * 6.9 + 8), low = p.cy + p.h / 2 + 2, high = p.cy - p.h / 2 - 20, right = p.x + p.w / 2 + 4, left = p.x - p.w / 2 - 4 - wide, falls = p.x > width / 2, AWAY = 14; // `falls`: from here on the orbit goes down, so words to the right of the planet go over the line
    const spots = [[p.x - wide / 2, low, 0, AWAY], [p.x - wide / 2, high, AWAY, 0], falls ? [right, p.cy - 20, 6, 0] : [right, p.cy + 2, 0, 6], falls ? [left, p.cy + 2, 0, 6] : [left, p.cy - 20, 6, 0]], clear = spots.filter(([l]) => l > now || l + wide < now);
    for (const [l, t, over, under] of [...clear, ...spots]) { // rather not across the line for "Now"
      const box = { l, r: l + wide, t: t - over, b: t + 18 + under };
      if (free(box)) { taken.push({ ...box, t, b: t + 18 }); return html`<span key=${p.s.key} style=${{ left: `${l + wide / 2}px`, top: `${t}px`, maxWidth: `${wide + 8}px` }}>${text}</span>`; }
    }
    return null;
  })}</div>`;
}

// What the thing you point at is: over it, or under it where there is no room above.
function Tip({ at, width }) {
  const ref = useRef(), [tall, setTall] = useState(0);
  useLayoutEffect(() => setTall(ref.current.offsetHeight), [at]);
  const v = at.run && at.run.headline && (at.run.metrics || {})[at.run.headline], body = at.d ? html`${at.d.question && html`<span>${at.d.question}</span>`}<strong>${plain(at.d.chosen)}</strong>${at.d.why && html`<p>${plain(at.d.why)}</p>`}`
    : at.run ? html`<strong>${at.run.name}</strong>${v != null && html`<span>${nice(at.run.headline)} ${num(v)}</span>`}${at.run.conclusion && html`<p>${plain(at.run.conclusion)}</p>`}`
      : html`<strong>${plain(at.room.title)}</strong><span class="by"><${Mark} agent=${at.room.agent} />${AGENTS[at.room.agent] || at.room.agent}, ${write('short', at.room.started)}, ${write('time', at.room.started)}</span><span>${count(at.room.decisions.length, 'decision')}, ${count(at.room.runs.length, 'experiment')}</span>`;
  return html`<div class="tip" ref=${ref} style=${{ left: `${Math.max(154, Math.min(width - 154, at.x))}px`, top: `${at.y - tall > 12 ? at.y - tall - 8 : at.low + 8}px` }}>${body}</div>`;
}

const Legend = () => html`<ul class="legend" aria-label="How to read the timeline">${[['session', 0, 0], ['decision made', 1, 0], ['experiment run', 0, 1]].map(([text, ring, moon]) => html`<li><svg width="22" height="18" viewBox="-11 -9 22 18" aria-hidden="true">${ring > 0 && html`<path class="ring" transform="rotate(-18)" d="M-9.5 0A9.5 3 0 0 1 9.5 0" />`}<circle class="body" r="5" />${ring > 0 && html`<path class="ring" transform="rotate(-18)" d="M-9.5 0A9.5 3 0 0 0 9.5 0" />`}${moon > 0 && html`<circle class="moon" cx="8" cy="-4.6" r="1.9" />`}</svg>${text}</li>`)}</ul>`;

/* ---------- The same time, in words ---------- */

const STATUS = { running: 'Running', failed: 'Failed', unfinished: 'Not finished', finished: 'Finished' };
export const Status = ({ is, all }) => (all || is !== 'finished') && html`<span class="status ${is}">${STATUS[is] || is}</span>`;

// Experiments as a list: what it was, how it went, and what came out.
const Tries = ({ runs, sparks, agent }) => html`<ul class="tries">${runs.map((r) => { const v = r.status !== 'failed' && r.headline && r.metrics ? r.metrics[r.headline] : null; return html`<li key=${r.id}><a href="/run/${r.id}"><b>${r.name}</b>
  <i>${sparks[r.id] && html`<${Spark} points=${sparks[r.id]} agent=${r.agent || agent} width="96" height="26" />`}</i><span>${v != null && !diverged(v) ? html`<strong>${num(v)}</strong> ${nice(r.headline)}` : v != null ? 'diverged' : ''}</span><${Status} is=${r.status} /></a></li>`; })}</ul>`;

function Sitting({ s, sparks, onOutcome }) {
  const [all, setAll] = useState(false), some = all ? s.decisions : s.decisions.slice(0, 4), runs = all ? s.runs : s.runs.slice(0, 6), more = s.decisions.length - some.length + s.runs.length - runs.length;
  return html`<article class="card sitting" id=${`s-${s.key}`}><header><h3><a href="/room/${encodeURIComponent(s.id)}">${plain(s.title)}</a></h3><p class="meta"><a href="/wing/${encodeURIComponent(s.wing)}">${s.wing}</a><span class="by"><${Mark} agent=${s.agent} />${AGENTS[s.agent] || s.agent}</span><time>${s.live ? html`<span class="status running">In use now</span>` : times(s.started, s.ended)}</time></p></header>
    ${some.map((d) => html`<${Decision} key=${d.id} d=${{ ...d, agent: s.agent, room: s.id }} place="day" onOutcome=${onOutcome} />`)}
    ${runs.length > 0 && html`<${Tries} runs=${runs} sparks=${sparks} agent=${s.agent} />`}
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
  return html`${days.slice(0, most).map(([d, list]) => html`<section class="one-day" key=${d}><h2><a href=${onDay(d + HOUR)}><b>${write('days', d)}</b><span>${write('weekday', d)}</span></a></h2><div>${list.map((s) => html`<${Sitting} key=${s.key} s=${s} sparks=${sparks} onOutcome=${(id, o) => saveOutcome(id, o).then(bump)} />`)}</div></section>`)}
    ${days.length > most && html`<button type="button" class="more" onClick=${() => setMost(most + 12)}>Show earlier days</button>`}`;
}

/* ---------- The page ---------- */

export function Timeline({ query, version, bump, go }) {
  const data = useData('/api/timeline', version), [hidden, setHidden] = useChoice('hidden'), hands = useRef(), [tip, setTip] = useState(null), [beam, setBeam] = useState(null);
  const lanes = useMemo(() => (data && data.sittings ? orbits(data.sittings, hidden, data.metrics) : []), [data, hidden]), items = useMemo(() => lanes.flatMap((l) => l.items).sort((a, b) => a.started - b.started), [lanes]);
  const address = String(query), range = useMemo(() => asked(query), [address]), now = Date.now() / 1000;
  const whole = useMemo(() => { const from = items.length ? items[0].started : now - DAY, to = Math.max(now, ...items.map((s) => s.ended)), short = Math.max(0, 8 * HOUR - (to - from)); return { a: from - short, b: to }; }, [items]);
  const view = useMemo(() => (range ? fit(range, items) : (width) => { const [l, r] = width > 760 ? [48, 48] : [26, 26], px = (width - l - r) / (whole.b - whole.a); return { a: whole.a - l / px, b: whole.b + r / px }; }), [address, items, whole]);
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
  const above = (f) => {
    const moving = f && f.moving, [name, exact] = moving && (!range || !on) ? call(f.cam.a, f.cam.b) : range ? call(...range) : call(whole.a, whole.b), there = moving ? within(items, f.cam.a, f.cam.b) : shown;
    return html`<header class="page front"><div class="title"><h1>${name}${exact && html` <span>${exact}</span>`}</h1>${shown.length > 0 && html`<a class="button present" href=${`/present${address && `?${address}`}`}><svg width="10" height="12" aria-hidden="true"><path d="M0 0v12l10-6Z" /></svg>Present</a>`}</div>
      <p class="meta sum"><${Sums} items=${there} /></p>
      <div class="reins"><nav class="switch" aria-label="Jump to"><a href="/" aria-current=${range ? null : 'true'}>All time</a>${SHORTCUTS.map(([k, text]) => html`<a href="/?on=${k}" aria-current=${on === k ? 'true' : null}>${text}</a>`)}</nav>
        ${wings.length > 1 && html`<${Choose} wings=${wings} hidden=${hidden} onHide=${setHidden} />`}
        <div class="zoom"><button type="button" class="icon" aria-label="Zoom out" onClick=${() => hands.current.zoom(2)}><svg width="16" height="16"><path d="M3 8h10" /></svg></button><button type="button" class="icon" aria-label="Zoom in" onClick=${() => hands.current.zoom(0.5)}><svg width="16" height="16"><path d="M3 8h10M8 3v10" /></svg></button></div></div></header>`;
  };
  return html`<a class="skip" href="#diary">Skip the timeline</a><div class="time">
    <${Space} lanes=${lanes} view=${view} whole=${whole} sparks=${sparks} hands=${hands} onRest=${rest} onPoint=${setTip} version=${version} above=${above}>${(f) => {
    const from = beam && Math.max(0, f.X(beam[0]));
    return html`<${Lanes} f=${f} /><div class="over-sky">${beam && html`<i class="beam" style=${{ left: `${from}px`, width: `${Math.min(f.width, f.X(beam[1])) - from}px` }} />`}<${Titles} ...${f} now=${f.X(Date.now() / 1000)} />${tip && !f.moving && html`<${Tip} at=${tip} width=${f.width} />`}</div>
      <${Legend} /><div class="dates"><${Ruler} ...${f} items=${items} onLight=${setBeam} /><${Whole} cam=${f.cam} whole=${whole} items=${items} hands=${hands} /></div>`;
  }}<//></div>
    <main class="page diary" id="diary" tabindex="-1"><${Diary} items=${shown} range=${range} all=${items} sparks=${sparks} bump=${bump} /></main>`;
}
