// An update to show in a meeting, made from what was recorded: a day or a week, one project at a time.
// The landscape stays behind it, and the sun crosses the sky as you go through.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from './vendor/preact-htm.js';
import { AGENTS, Mark, count, diverged, lowerWins, nice, num, plain, useData } from './parts.js';
import { Curves } from './chart.js';
import { DoorSet } from './room.js';
import { Scene } from './scene.js';
import { Choose, Ruler, Sentence, fit, ridges, useChoice, useSparks, within } from './timeline.js';
import { DAY, HOUR, asked, call, day, span, times, write } from './dates.js';

/* ---------- What to say ---------- */

const TRUST = { reported: 20, asked: 20, plan: 12 }; // logged on purpose comes before what was noticed in passing
const weight = (d) => (TRUST[d.origin] || 0) + (d.why ? 6 : 0) + 2 * Math.min((d.alternatives || []).length, 3) + (d.outcome ? 4 : 0);
const early = (a, b) => a.ts - b.ts, listed = (words) => new Intl.ListFormat('en-GB').format(words);

// What each project did in this time: its best result and what that was before, the choices that matter most, and what is still open.
function accounts(sittings, [a, b], metrics, out) {
  const wings = new Map();
  for (const s of sittings) {
    if (!wings.has(s.wing)) wings.set(s.wing, { name: s.wing, sittings: [], decisions: [], runs: [], earlier: [] });
    const w = wings.get(s.wing);
    if (s.ended > a && s.started < b) w.sittings.push(s);
    for (const d of s.decisions) if (d.ts >= a && d.ts < b && !out.includes(d.id)) w.decisions.push({ ...d, room: s.id, agent: s.agent, wing: s.wing });
    for (const r of s.runs) if (r.ts < b && !out.includes(r.id)) ((r.ended || r.ts) >= a ? w.runs : w.earlier).push({ ...r, agent: s.agent, wing: s.wing });
  }
  return [...wings.values()].filter((w) => w.sittings.length).map((w) => {
    const votes = {};
    w.runs.forEach((r) => { if (r.headline && r.status !== 'failed') votes[r.headline] = (votes[r.headline] || 0) + 1; });
    const metric = Object.keys(votes).sort((p, q) => votes[q] - votes[p] || (q === metrics[w.name]) - (p === metrics[w.name]))[0], low = lowerWins(metric);
    const order = (runs) => runs.filter((r) => r.status !== 'failed' && r.metrics && typeof r.metrics[metric] === 'number').sort((p, q) => (low ? 1 : -1) * (p.metrics[metric] - q.metrics[metric]));
    const scored = order(w.runs), earlier = order(w.earlier), before = earlier.length ? earlier[0].metrics[metric] : null, best = scored.length ? scored[0].metrics[metric] : null;
    return { ...w, metric, low, scored, before, best, better: best != null && (before == null || (low ? best < before : best > before)), failed: w.runs.filter((r) => r.status === 'failed' || (r.status === 'finished' && metric && diverged((r.metrics || {})[metric]))),
      choices: [...w.decisions].sort((p, q) => weight(q) - weight(p) || early(p, q)), work: w.runs.length + w.decisions.reduce((sum, d) => sum + (weight(d) > 12 ? 2 : 1), 0) };
  }).sort((p, q) => q.work - p.work);
}

// One stop after another. A project gets more than one when there are few of them and much was decided.
function stops(projects) {
  const main = projects.filter((p) => p.work), also = projects.filter((p) => !p.work), most = Math.max(1, Math.min(4, Math.floor(8 / main.length)));
  const pages = main.flatMap((p) => {
    const first = p.scored.length ? 2 : 3, cut = [p.choices.slice(0, first)];
    for (let i = first; i < p.choices.length && cut.length < most; i += 3) cut.push(p.choices.slice(i, i + 3));
    const more = p.choices.length - cut.flat().length;
    return cut.map((c, i) => ({ id: i ? `${p.name}~${i + 1}` : p.name, p, first: !i, choices: c.sort(early), more: i === cut.length - 1 ? more : 0 }));
  });
  const all = (key) => main.flatMap((p) => p[key]).sort(early), open = [
    ...all('runs').filter((r) => r.status === 'running').map((r) => ({ word: 'Running', r })), ...all('runs').filter((r) => r.status === 'unfinished').map((r) => ({ word: 'Not finished', r })),
    ...all('failed').map((r) => ({ word: r.status === 'failed' ? 'Failed' : 'Diverged', r })), ...all('decisions').filter((d) => /mixed|reversed/.test(d.outcome || '')).map((d) => ({ word: d.outcome === 'mixed' ? 'Mixed' : 'Reversed', d })),
  ];
  return [{ id: '', main }, ...pages, also.length && { id: '~also', also }, open.length && { id: '~open', open }].filter(Boolean);
}

/* ---------- How it looks ---------- */

const Leave = ({ id, what, onOut }) => html`<button type="button" class="leave" aria-label="Leave out ${what}" onClick=${() => onOut(id)}>Leave out</button>`;
const change = (p) => (p.before == null ? '' : p.better ? `was ${num(p.before)} before` : `the best is still ${num(p.before)}`);

function Opening({ stop, name, exact, items, at }) {
  const rows = stop.main.slice(0, 8), more = stop.main.length - rows.length;
  return html`<header><h1>${name}</h1><p class="when">${exact && html`<strong>${exact}</strong>`}<span><${Sentence} items=${items} /></span></p></header>
    <div class="body"><ul class="agenda">${rows.map((p) => html`<li key=${p.name}><a href=${at(p.name)}><b>${p.name}</b>
      <span>${p.best != null && html`<strong>${num(p.best)}</strong> ${nice(p.metric)}${p.before != null && html`<small>${change(p)}</small>`}`}</span><span>${p.choices.length > 0 && plain(p.choices[0].chosen)}</span></a></li>`)}</ul>
    ${more > 0 && html`<p class="when">and ${count(more, 'more project')}</p>`}</div>`;
}

// Numbers in a column, all to the same number of decimals.
const evenly = (values) => { const texts = values.map(num), most = Math.max(...texts.map((t) => (t.split('.')[1] || '').length)); return (v) => (texts.some((t) => /[e,]/.test(t)) ? num(v) : v.toFixed(most)); };

// The best result in large figures, and one dot for each experiment on the same scale, better to the right. A single experiment shows how it got there.
function Result({ p, version, onOut, tall, onGrow }) {
  const { metric, scored, before } = p, rows = scored.slice(0, p.failed.length ? 5 : 6), lost = p.failed.slice(0, 2), more = p.runs.length - rows.length - lost.length, one = rows.length === 1 && !lost.length;
  const curves = useData(one ? `/api/curves?key=${encodeURIComponent(metric)}&ids=${rows[0].id}` : null, version), curve = one && curves && curves[rows[0].id];
  useLayoutEffect(() => { if (curve) onGrow(); }, [Boolean(curve)]);
  const values = [...rows.map((r) => r.metrics[metric]), ...(before != null ? [before] : [])], from = Math.min(...values), to = Math.max(...values), x = (v) => `${to > from ? 5 + 90 * (p.low ? to - v : v - from) / (to - from) : 50}%`, text = evenly(rows.map((r) => r.metrics[metric]));
  return html`<figure class="result"><figcaption><b>${num(p.best)}</b><span>${nice(metric)}${p.low ? ', lower is better' : ''}${before != null && html`<br /><strong class=${one ? '' : 'dashed'}>${change(p)}</strong>`}</span></figcaption>
    ${one && curve && curve.length > 1 ? html`<div class="curve-of"><${Curves} metric=${metric} height=${Math.round(Math.max(110, Math.min(240, tall * 0.21)))} series=${[{ id: rows[0].id, name: rows[0].name, agent: rows[0].agent, points: curve }]} /></div>`
    : html`<ul class="dots" style=${before != null && { '--before': x(before) }}>${rows.map((r, i) => html`<li key=${r.id} class="${r.agent} ${i ? '' : 'best'}"><a href="/run/${r.id}">${r.name}</a><i class=${before != null ? 'marked' : ''}><u style=${{ left: x(r.metrics[metric]) }} /></i><b>${text(r.metrics[metric])}</b><${Leave} id=${r.id} what=${r.name} onOut=${onOut} /></li>`)}
      ${lost.map((r) => html`<li key=${r.id} class="lost"><a href="/run/${r.id}">${r.name}</a><i /><b>${r.status === 'failed' ? 'failed' : 'diverged'}</b><${Leave} id=${r.id} what=${r.name} onOut=${onOut} /></li>`)}</ul>`}
    ${more > 0 && html`<p>and ${count(more, 'more experiment')}</p>`}${scored[0].conclusion && html`<p>${plain(scored[0].conclusion)}</p>`}</figure>`;
}

const Choices = ({ list, more, onOut }) => html`<ol class="choices ${list.length < 3 ? 'few' : ''}">${list.map((d) => html`<li key=${d.id}><${DoorSet} d=${d} agent=${d.agent} />
    <div>${d.question && html`<p class="question">${d.question}</p>`}<h2><a href="/room/${encodeURIComponent(d.room)}#${d.id}">${plain(d.chosen)}</a></h2>${(d.alternatives || []).length > 0 && html`<p class="over">over ${d.alternatives.map((a, i) => html`${i > 0 && ', '}<s>${plain(a)}</s>`)}</p>`}</div>
    ${d.why && html`<p class="why">${plain(d.why)}</p>`}<${Leave} id=${d.id} what=${plain(d.chosen)} onOut=${onOut} /></li>`)}
  ${more > 0 && html`<li class="rest">and ${count(more, 'more decision')}</li>`}</ol>`;

const Shown = ({ runs }) => html`<ol class="shown">${runs.map((r) => html`<li key=${r.id}><h2><a href="/run/${r.id}">${r.name}</a></h2>${r.hypothesis && html`<p class="question">Expected: ${plain(r.hypothesis)}</p>`}${r.conclusion && html`<p>${plain(r.conclusion)}</p>`}</li>`)}</ol>`;

function Project({ stop: { p, first, choices, more }, range, version, onOut, ...room }) {
  const agents = Object.keys(AGENTS).filter((a) => p.sittings.some((s) => s.agent === a)), short = range[1] - range[0] < 26 * HOUR, from = Math.max(range[0], p.sittings[0].started), to = Math.min(range[1], Math.max(...p.sittings.map((s) => s.ended)));
  const days = [...new Set(p.sittings.map((s) => day(Math.max(s.started, range[0]))[0]))], when = short ? times(from, to) : range[1] - range[0] < 8 * DAY ? listed(days.map((d) => write('weekday', d))) : days.length > 1 ? span('days', from, to) : write('days', from);
  const result = first && p.scored.length > 0, told = p.runs.filter((r) => r.conclusion && r.status !== 'failed').slice(0, 3);
  return html`<header><h1>${p.name}</h1><p class="when">${agents.map((a) => html`<span class="agent"><${Mark} agent=${a} size="19" />${AGENTS[a]}</span>`)}<span>${when}</span></p></header>
    <div class="body ${result ? 'halved' : ''}">${result && html`<${Result} p=${p} version=${version} onOut=${onOut} ...${room} />`}
      ${choices.length > 0 ? html`<${Choices} list=${choices} more=${more} onOut=${onOut} />` : told.length > 0 && html`<${Shown} runs=${told} />`}</div>`;
}

const Also = ({ stop }) => html`<header><h1>Also worked on</h1></header><div class="body"><ul class="agenda">${stop.also.slice(0, 8).map((p) => html`<li key=${p.name}><a href="/wing/${encodeURIComponent(p.name)}"><b>${p.name}</b><span>${count(p.sittings.length, 'session')}</span><span>${listed([...new Set(p.sittings.map((s) => AGENTS[s.agent] || s.agent))])}</span></a></li>`)}</ul></div>`;

const Open = ({ stop, onOut }) => html`<header><h1>Still open</h1></header><div class="body"><ul class="pending">${stop.open.slice(0, 7).map(({ word, r, d }) => { const v = r && !/Failed|Diverged/.test(word) && r.metrics && r.metrics[r.headline]; return html`<li key=${(r || d).id}><em>${word}</em>
    <div><h2><a href=${r ? `/run/${r.id}` : `/room/${encodeURIComponent(d.room)}#${d.id}`}>${r ? r.name : plain(d.chosen)}</a></h2><p>${(r || d).wing}</p></div>
    <p class="why">${v != null && v !== false && html`<b>${num(v)}</b> ${nice(r.headline)}${word === 'Running' ? ' so far' : ''}`}${r ? r.conclusion && plain(r.conclusion) : d.outcome_note && plain(d.outcome_note)}</p><${Leave} id=${(r || d).id} what=${r ? r.name : plain(d.chosen)} onOut=${onOut} /></li>`; })}</ul>
  ${stop.open.length > 7 && html`<p class="when">and ${stop.open.length - 7} more</p>`}</div>`;

/* ---------- Showing it ---------- */

export function Present({ query, version, go }) {
  const data = useData('/api/timeline', version), [hidden, setHidden] = useChoice('hidden'), [out, setOut] = useChoice('out'), [size, setSize] = useState([innerWidth, innerHeight]), [idle, setIdle] = useState(false), talk = useRef(), keys = useRef(), menu = useRef(false), last = useRef(0);
  const here = new URLSearchParams(query); here.delete('at');
  const address = String(here), told = data && data.sittings ? data.sittings.filter((s) => !hidden.includes(s.wing)) : [], range = useMemo(() => asked(here) || [told.length ? told[0].started : 0, Date.now() / 1000 + 60], [address, data]);
  const items = useMemo(() => within(told, ...range), [data, hidden, range]), lanes = useMemo(() => { const found = ridges(items, []); return [...Array.from({ length: Math.max(0, 4 - found.length) }, (_, i) => ({ name: `hill ${i}`, items: [] })), ...found]; }, [items]); // never fewer than four hills
  const all = useMemo(() => (items.length ? stops(accounts(told, range, data.metrics, out)) : []), [items, out]), wings = useMemo(() => (data && data.sittings ? [...new Set(within(data.sittings, ...range).map((s) => s.wing))].sort((a, b) => a.localeCompare(b)) : []), [data, range]);
  const wanted = all.findIndex((s) => s.id === (query.get('at') || '')), at = wanted < 0 ? Math.min(last.current, Math.max(0, all.length - 1)) : wanted, stop = all[at], sparks = useSparks(useMemo(() => items.slice(-30).flatMap((s) => s.runs.map((r) => r.id)), [items]), version);
  last.current = at;
  const place = (id) => { const q = new URLSearchParams(address); if (id) q.set('at', id); return `/present${String(q) && `?${q}`}`; }, back = `/${address && `?${address}`}`, turn = (to) => { const next = all[Math.max(0, Math.min(all.length - 1, to))]; if (next && next !== stop) go(place(next.id), true); };
  // The camera goes to where the project was worked on, but never so close that the rest of the time is out of sight.
  const view = useMemo(() => {
    const full = fit(range, items), wide = full.b - full.a, own = stop && stop.p ? stop.p.sittings : null;
    if (!own) return { a: full.a - wide * 0.04, b: full.b + wide * 0.04 };
    const from = Math.max(full.a, Math.min(...own.map((s) => s.started))), to = Math.min(full.b, Math.max(...own.map((s) => s.ended))), width = Math.min(wide * 1.08, Math.max((to - from) * 1.9, wide * 0.42));
    return { a: (from + to - width) / 2, b: (from + to + width) / 2 };
  }, [stop && stop.p && stop.p.name, items, range]);
  const lit = stop && (stop.p ? (s) => s.wing === stop.p.name : stop.also ? (s) => stop.also.some((p) => p.name === s.wing) : null), full = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen && document.documentElement.requestFullscreen());

  useEffect(() => {
    let timer;
    const press = (e) => keys.current(e), resize = () => setSize([innerWidth, innerHeight]), wake = () => { setIdle(false); clearTimeout(timer); timer = setTimeout(() => setIdle(true), 3500); };
    wake(); addEventListener('keydown', press); addEventListener('resize', resize); addEventListener('pointermove', wake); addEventListener('focusin', wake); document.fonts.ready.then(resize);
    return () => { clearTimeout(timer); removeEventListener('keydown', press); removeEventListener('resize', resize); removeEventListener('pointermove', wake); removeEventListener('focusin', wake); if (document.fullscreenElement) document.exitFullscreen(); };
  }, []);
  keys.current = (e) => {
    const on = e.target.closest ? e.target.closest('a, button, summary, input') : null;
    if (e.metaKey || e.ctrlKey || e.altKey || (on && (e.key === ' ' || e.key === 'Enter'))) return; // the thing in focus gets those
    const act = { ArrowRight: () => turn(at + 1), ArrowDown: () => turn(at + 1), PageDown: () => turn(at + 1), ' ': () => turn(at + (e.shiftKey ? -1 : 1)), Enter: () => turn(at + 1), ArrowLeft: () => turn(at - 1), ArrowUp: () => turn(at - 1), PageUp: () => turn(at - 1), Backspace: () => turn(at - 1), Home: () => turn(0), End: () => turn(all.length), f: full, F: full, Escape: () => go(back) }[e.key];
    if (act) { e.preventDefault(); act(); }
  };
  // The type is as large as the room allows: larger when there is little to say, smaller before anything runs into the hills or a heading is cut short.
  useLayoutEffect(() => {
    const el = talk.current && talk.current.querySelector('.body'), whole = () => [...el.querySelectorAll('h2 a')].every((a) => a.scrollHeight <= a.clientHeight + 2);
    if (el) for (let k = stop.p && !stop.p.best && stop.choices.length < 3 ? 1.5 : 1.2; k > (size[0] < 760 ? 1 : 0.6); k -= 0.05) { el.style.fontSize = `${k}em`; if (el.scrollHeight <= el.clientHeight + 1 && (k < 0.92 || whole())) break; }
  });
  if (!data) return null;
  const click = (e) => {
    if (e.detail && document.activeElement) document.activeElement.blur(); // or Space would press the same button again, instead of going on
    if (!menu.current && !e.target.closest('a, button, label, details') && !String(getSelection())) turn(at + 1);
  };
  const sky = Math.round(size[1] * 0.72), names = call(...range), shared = { version, tall: size[1], onGrow: () => setSize([innerWidth, innerHeight]), onOut: (id) => setOut([...out, id]) }, left = out.filter((id) => told.some((s) => s.decisions.some((d) => d.id === id) || s.runs.some((r) => r.id === id)));
  return html`<div class="show ${idle ? 'idle' : ''}" onPointerDown=${() => { menu.current = Boolean(document.querySelector('.choose[open]')); }} onClick=${click}>
    <${Scene} lanes=${lanes} view=${view} whole=${{ a: range[0], b: range[1] }} sky=${sky} hour=${all.length > 1 ? 6.9 + (11 * at) / (all.length - 1) : 12} lit=${lit} stage=${Math.max(40, Math.min(96, size[1] * 0.082))} sparks=${sparks} version=${version}>${(f) => html`<div class="dates" inert><${Ruler} ...${f} items=${items} calm /></div>`}<//>
    <main class="talk" ref=${talk} key=${stop ? stop.id : 'none'} aria-live="polite">${!stop ? html`<header><h1>Nothing to show</h1><p class="when">${wings.length ? 'Every project from this time is hidden. Choose one under Projects.' : `Nothing was recorded ${names[0].toLowerCase() === names[0] ? '' : 'for '}${names.join(', ')}.`}</p></header>`
    : stop.main ? html`<${Opening} stop=${stop} name=${names[0]} exact=${names[1]} items=${items} at=${place} />` : stop.p ? html`<${Project} stop=${stop} range=${range} ...${shared} />` : stop.also ? html`<${Also} stop=${stop} />` : html`<${Open} stop=${stop} ...${shared} />`}</main>
    <nav class="hands" aria-label="Presentation">${all.length > 1 && html`<button type="button" aria-label="Back" disabled=${!at} onClick=${() => turn(at - 1)}><svg width="18" height="18"><path d="M11 4L6 9l5 5" /></svg></button><span>${at + 1} of ${all.length}</span><button type="button" aria-label="Next" disabled=${at === all.length - 1} onClick=${() => turn(at + 1)}><svg width="18" height="18"><path d="M7 4l5 5-5 5" /></svg></button>`}
      ${(wings.length > 1 || left.length > 0) && html`<${Choose} wings=${wings} hidden=${hidden} onHide=${setHidden}>${left.length > 0 && html`<button type="button" class="more" onClick=${() => setOut(out.filter((id) => !left.includes(id)))}>Put back ${count(left.length, 'thing')} left out</button>`}<//>`}
      ${document.fullscreenEnabled && html`<button type="button" class="word" onClick=${full}>Full screen</button>`}<a class="word" href=${back}>End</a></nav></div>`;
}
