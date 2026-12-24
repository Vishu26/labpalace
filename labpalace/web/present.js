// An update to show in a meeting, made from what was recorded: a day or a week, one project at a time.
// It reads like a report: key figures and a summary first, then results and decisions with their reasons, then what is still open.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from './vendor/preact-htm.js';
import { AGENTS, Mark, Theme, count, diverged, formal, lowerWins, num, others, plain, useData } from './parts.js';
import { Curves, useWidth } from './chart.js';
import { Choose, fit, useChoice, within } from './timeline.js';
import { DAY, HOUR, asked, call, day, link, ruler, span, times, week, write } from './dates.js';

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

// What to call the update, with its dates in full: on a slide, "this week" would not say which.
function heading([a, b]) {
  const on = link(a, b), whole = (w) => Math.abs(w[0] - a) < 60 && Math.abs(w[1] - b) < 60;
  return /on=\d+-\d+-\d+$/.test(on) ? ['Daily update', write('dateYear', a)] : /on=\d+-\d+$/.test(on) ? ['Monthly update', write('monthYear', a)] : [whole(week(a)) ? 'Weekly update' : 'Progress update', span('daysYear', a, b - 1)];
}

const Leave = ({ id, what, onOut }) => html`<button type="button" class="leave" aria-label="Leave out ${what}" onClick=${() => onOut(id)}>Leave out</button>`;
const change = (p) => (p.before == null ? '' : p.better ? `${p.low ? 'Down' : 'Up'} from ${num(p.before)}` : `Best remains ${num(p.before)}`);

function Opening({ stop, title, dates, items, at }) {
  const rows = stop.main.slice(0, 8), more = stop.main.length - rows.length, sum = (key) => stop.main.reduce((n, p) => n + p[key].length, 0);
  return html`<header><h1>${title}</h1><p class="meta">${dates}</p></header>
    <div class="body"><dl class="figures">${[['Projects', new Set(items.map((s) => s.wing)).size], ['Sessions', items.length], ['Experiments', sum('runs')], ['Decisions', sum('decisions')]].map(([name, n]) => html`<div><dt>${name}</dt><dd>${n.toLocaleString()}</dd></div>`)}</dl>
      <table class="report summary"><thead><tr><th scope="col">Project</th><th scope="col">Best result</th><th scope="col">Change</th><th scope="col">Main decision</th></tr></thead><tbody>${rows.map((p) => html`<tr key=${p.name}><th scope="row"><a href=${at(p.name)}>${p.name}</a></th>
        <td>${p.best != null ? html`<b>${num(p.best)}</b> ${formal(p.metric)}` : html`<span class="nil">None measured</span>`}</td><td class=${p.better && p.before != null ? 'better' : 'nil'}>${p.best != null && (change(p) || 'First result')}</td><td>${p.choices.length > 0 ? plain(p.choices[0].chosen) : html`<span class="nil">None</span>`}</td></tr>`)}</tbody></table>
      ${more > 0 && html`<p class="rest">and ${count(more, 'more project')}</p>`}</div>`;
}

// Numbers in a column, all to the same number of decimals.
const evenly = (values) => { const texts = values.map(num), most = Math.max(...texts.map((t) => (t.split('.')[1] || '').length)); return (v) => (texts.some((t) => /[e,]/.test(t)) ? num(v) : v.toFixed(most)); };

// The best result in large figures, and one dot for each experiment on the same scale, better to the right. A single experiment shows how it got there.
function Result({ p, version, onOut, tall, onGrow }) {
  const { metric, scored, before } = p, rows = scored.slice(0, p.failed.length ? 5 : 6), lost = p.failed.slice(0, 2), more = p.runs.length - rows.length - lost.length, one = rows.length === 1 && !lost.length;
  const curves = useData(one ? `/api/curves?key=${encodeURIComponent(metric)}&ids=${rows[0].id}` : null, version), curve = one && curves && curves[rows[0].id];
  useLayoutEffect(() => { if (curve) onGrow(); }, [Boolean(curve)]);
  const values = [...rows.map((r) => r.metrics[metric]), ...(before != null ? [before] : [])], from = Math.min(...values), to = Math.max(...values), x = (v) => `${to > from ? 5 + 90 * (p.low ? to - v : v - from) / (to - from) : 50}%`, text = evenly(rows.map((r) => r.metrics[metric]));
  return html`<section class="result"><h2>Results</h2><p class="key-result"><strong>${num(p.best)}</strong><span><b>${formal(metric)}</b>${before != null && html`<br />${change(p)}`}${p.low && html`<small>Lower is better</small>`}</span></p>
    ${one && curve && curve.length > 1 ? html`<div class="curve-of"><${Curves} metric=${metric} height=${Math.round(Math.max(110, Math.min(300, tall * 0.25)))} type=${Math.round(Math.max(13, Math.min(innerWidth * 0.0105, tall * 0.0185)))} series=${[{ id: rows[0].id, name: rows[0].name, agent: rows[0].agent, points: curve }]} /></div>`
    : html`<ul class="dots" style=${before != null && { '--before': x(before) }}>${rows.map((r, i) => html`<li key=${r.id} class="${r.agent} ${i ? '' : 'best'}"><a href="/run/${r.id}">${r.name}</a><i class=${before != null ? 'marked' : ''}><u style=${{ left: x(r.metrics[metric]) }} /></i><b>${text(r.metrics[metric])}</b><${Leave} id=${r.id} what=${r.name} onOut=${onOut} /></li>`)}
      ${lost.map((r) => html`<li key=${r.id} class="lost"><a href="/run/${r.id}">${r.name}</a><i /><b>${r.status === 'failed' ? 'failed' : 'diverged'}</b><${Leave} id=${r.id} what=${r.name} onOut=${onOut} /></li>`)}</ul>`}
    ${(more > 0 || (before != null && !one)) && html`<p class="rest">${before != null && !one && html`<i class="dashed" />Previous best, ${num(before)}`}${more > 0 && html`<span>and ${count(more, 'more experiment')}</span>`}</p>`}${scored[0].conclusion && html`<p class="finding">${plain(scored[0].conclusion)}</p>`}</section>`;
}

const Choices = ({ list, more, onOut }) => html`<section class="choices"><h2>Decisions</h2><ol>${list.map((d) => html`<li key=${d.id}>${d.question && html`<p class="question">${d.question}</p>`}<h3><a href="/room/${encodeURIComponent(d.room)}#${d.id}">${plain(d.chosen)}</a></h3>
    <dl>${d.why && html`<div><dt>Reason</dt><dd>${plain(d.why)}</dd></div>`}${(d.alternatives || []).length > 0 && html`<div><dt>Alternatives</dt><dd>${others(d.alternatives)}</dd></div>`}</dl><${Leave} id=${d.id} what=${plain(d.chosen)} onOut=${onOut} /></li>`)}</ol>${more > 0 && html`<p class="rest">and ${count(more, 'more decision')}</p>`}</section>`;

const Findings = ({ runs }) => html`<section class="choices"><h2>Findings</h2><ol>${runs.map((r) => html`<li key=${r.id}>${r.hypothesis && html`<p class="question">Expected: ${plain(r.hypothesis)}</p>`}<h3><a href="/run/${r.id}">${r.name}</a></h3><p>${plain(r.conclusion)}</p></li>`)}</ol></section>`;

function Project({ stop: { p, first, choices, more }, range, version, onOut, ...room }) {
  const agents = Object.keys(AGENTS).filter((a) => p.sittings.some((s) => s.agent === a)), short = range[1] - range[0] < 26 * HOUR, from = Math.max(range[0], p.sittings[0].started), to = Math.min(range[1], Math.max(...p.sittings.map((s) => s.ended)));
  const days = [...new Set(p.sittings.map((s) => day(Math.max(s.started, range[0]))[0]))], row = days.length > 2 && Math.round((days[days.length - 1] - days[0]) / DAY) === days.length - 1, when = short ? times(from, to) : range[1] - range[0] < 8 * DAY ? (row ? [days[0], days[days.length - 1]].map((d) => write('weekday', d)).join('\u2009–\u2009') : listed(days.map((d) => write('weekday', d)))) : days.length > 1 ? span('days', from, to) : write('days', from);
  const result = first && p.scored.length > 0, told = p.runs.filter((r) => r.conclusion && r.status !== 'failed').slice(0, 3);
  return html`<header><h1>${p.name}${!first && html` <small>continued</small>`}</h1><p class="meta">${agents.map((a) => html`<span class="by"><${Mark} agent=${a} size="16" />${AGENTS[a]}</span>`)}<span>${when}</span></p></header>
    <div class="body ${result ? 'halved' : ''}">${result && html`<${Result} p=${p} version=${version} onOut=${onOut} ...${room} />`}
      ${choices.length > 0 ? html`<${Choices} list=${choices} more=${more} onOut=${onOut} />` : told.length > 0 && html`<${Findings} runs=${told} />`}</div>`;
}

const Also = ({ stop }) => html`<header><h1>Other activity</h1></header><div class="body"><table class="report"><thead><tr><th scope="col">Project</th><th scope="col">Sessions</th><th scope="col">Agent</th></tr></thead><tbody>${stop.also.slice(0, 8).map((p) => html`<tr key=${p.name}><th scope="row"><a href="/wing/${encodeURIComponent(p.name)}">${p.name}</a></th><td>${p.sittings.length}</td><td>${listed([...new Set(p.sittings.map((s) => AGENTS[s.agent] || s.agent))])}</td></tr>`)}</tbody></table></div>`;

const Open = ({ stop, onOut }) => { const noted = stop.open.some(({ r, d }) => (r ? r.conclusion || (r.status !== 'failed' && r.headline) : d.outcome_note)); return html`<header><h1>Open items</h1></header><div class="body"><table class="report pending"><thead><tr><th scope="col">Status</th><th scope="col">Item</th><th scope="col">Project</th>${noted && html`<th scope="col">Note</th>`}</tr></thead><tbody>${stop.open.slice(0, 7).map(({ word, r, d }) => { const v = r && !/Failed|Diverged/.test(word) && r.metrics && r.metrics[r.headline]; return html`<tr key=${(r || d).id}><td><span class="status ${word.toLowerCase()}">${word}</span></td>
    <th scope="row"><a href=${r ? `/run/${r.id}` : `/room/${encodeURIComponent(d.room)}#${d.id}`}>${r ? r.name : plain(d.chosen)}</a></th><td>${(r || d).wing}</td>
    <td class="why">${v != null && v !== false && html`<b>${num(v)}</b> ${formal(r.headline)}${word === 'Running' ? ' so far' : ''}${r.conclusion ? '. ' : ''}`}${r ? r.conclusion && plain(r.conclusion) : d.outcome_note && plain(d.outcome_note)}<${Leave} id=${(r || d).id} what=${r ? r.name : plain(d.chosen)} onOut=${onOut} /></td></tr>`; })}</tbody></table>
  ${stop.open.length > 7 && html`<p class="rest">and ${stop.open.length - 7} more</p>`}</div>`; };

// When it happened: every session of this time on one line, with those being talked about in colour.
function Moments({ items, range, lit }) {
  const ref = useRef(), width = useWidth(ref), [a, b] = range, X = (t) => 8 + ((t - a) / (b - a)) * (width - 16), room = (c) => X(Math.min(c.b, b)) - X(Math.max(c.a, a));
  return html`<div class="moments" ref=${ref} aria-hidden="true">${width > 120 && html`<svg width=${width} height="40"><path class="line" d="M0 11H${width}" />
    ${ruler(a, b, width, true).fine.filter((c) => c.a >= a || !/hour|minute/.test(c.unit)).map((c) => { const at = Math.max(X(c.a), 8), words = c.name(c, c.unit === 'day' ? Math.min(room(c), 100) : room(c)).filter(Boolean).join(' '); return html`<g><path class="tick" d="M${at} 7v8" />${words.length * 7.2 < room(c) + 4 && html`<text x=${at} y="33" text-anchor=${at < 10 ? 'start' : 'middle'} dx=${at < 10 ? -8 : 0}>${words}</text>`}</g>`; })}
    ${[...items].sort((p, q) => lit(p) - lit(q)).map((s) => html`<circle key=${s.key} class="${s.agent} ${lit(s) ? 'lit' : ''}" cx=${X(Math.max(a, Math.min(b, (s.started + s.ended) / 2)))} cy="11" r=${lit(s) ? 5 : 3.5} />`)}</svg>`}</div>`;
}

/* ---------- Showing it ---------- */

export function Present({ query, version, go }) {
  const data = useData('/api/timeline', version), [hidden, setHidden] = useChoice('hidden'), [out, setOut] = useChoice('out'), [size, setSize] = useState([innerWidth, innerHeight]), [idle, setIdle] = useState(false), talk = useRef(), keys = useRef(), menu = useRef(false), last = useRef(0);
  const here = new URLSearchParams(query); here.delete('at');
  const address = String(here), told = data && data.sittings ? data.sittings.filter((s) => !hidden.includes(s.wing)) : [], range = useMemo(() => asked(here) || [told.length ? told[0].started : 0, Date.now() / 1000 + 60], [address, data]);
  const items = useMemo(() => within(told, ...range), [data, hidden, range]), all = useMemo(() => (items.length ? stops(accounts(told, range, data.metrics, out)) : []), [items, out]), wings = useMemo(() => (data && data.sittings ? [...new Set(within(data.sittings, ...range).map((s) => s.wing))].sort((a, b) => a.localeCompare(b)) : []), [data, range]);
  const wanted = all.findIndex((s) => s.id === (query.get('at') || '')), at = wanted < 0 ? Math.min(last.current, Math.max(0, all.length - 1)) : wanted, stop = all[at];
  last.current = at;
  const place = (id) => { const q = new URLSearchParams(address); if (id) q.set('at', id); return `/present${String(q) && `?${q}`}`; }, back = `/${address && `?${address}`}`, turn = (to) => { const next = all[Math.max(0, Math.min(all.length - 1, to))]; if (next && next !== stop) go(place(next.id), true); };
  const lit = (s) => !stop || (stop.p ? s.wing === stop.p.name : stop.also ? stop.also.some((p) => p.name === s.wing) : stop.open ? stop.open.some(({ r, d }) => (r || d).wing === s.wing) : true), full = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen && document.documentElement.requestFullscreen());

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
  // The type is as large as the room allows: larger when there is little to say, smaller before anything is cut short.
  useLayoutEffect(() => {
    const el = talk.current && talk.current.querySelector('.body'), whole = () => [...el.querySelectorAll('h3 a, dd, .finding, .dots a')].every((a) => a.scrollHeight <= a.clientHeight + 2 && a.scrollWidth <= a.clientWidth + 1);
    if (el && stop) for (let k = stop.p ? 1.36 : 1.2; k > (size[0] < 760 ? 1 : 0.6); k -= 0.04) { el.style.fontSize = `${k}em`; if (el.scrollHeight <= el.clientHeight + 1 && (k < 0.96 || whole())) break; }
  });
  if (!data) return null;
  const click = (e) => {
    if (e.detail && document.activeElement) document.activeElement.blur(); // or Space would press the same button again, instead of going on
    if (!menu.current && !e.target.closest('a, button, label, details') && !String(getSelection())) turn(at + 1);
  };
  const names = call(...range), [title, dates] = heading(range), shared = { version, tall: size[1], onGrow: () => setSize([innerWidth, innerHeight]), onOut: (id) => setOut([...out, id]) }, left = out.filter((id) => told.some((s) => s.decisions.some((d) => d.id === id) || s.runs.some((r) => r.id === id))), { a, b } = fit(range, items);
  return html`<div class="show ${idle ? 'idle' : ''} ${stop && stop.main ? 'opening' : ''}" onPointerDown=${() => { menu.current = Boolean(document.querySelector('.choose[open]')); }} onClick=${click}>
    <main class="talk" ref=${talk} key=${stop ? stop.id : 'none'} aria-live="polite">${!stop ? html`<header><h1>Nothing to show</h1></header><div class="body"><p>${wings.length ? 'Every project from this time is hidden. Choose one under Projects.' : `Nothing was recorded ${names[0].toLowerCase() === names[0] ? '' : 'for '}${names.join(', ')}.`}</p></div>`
    : stop.main ? html`<${Opening} stop=${stop} title=${title} dates=${dates} items=${items} at=${place} />` : stop.p ? html`<${Project} stop=${stop} range=${range} ...${shared} />` : stop.also ? html`<${Also} stop=${stop} />` : html`<${Open} stop=${stop} ...${shared} />`}</main>
    <footer class="foot"><p class="deck">${stop && !stop.main && html`<b>${title}</b> ${dates}`}</p>${items.length > 0 && html`<${Moments} items=${items} range=${[a, b]} lit=${lit} />`}
      <nav class="hands" aria-label="Presentation"><div class="tools">${(wings.length > 1 || left.length > 0) && html`<${Choose} wings=${wings} hidden=${hidden} onHide=${setHidden}>${left.length > 0 && html`<button type="button" class="more" onClick=${() => setOut(out.filter((id) => !left.includes(id)))}>Put back ${count(left.length, 'thing')} left out</button>`}<//>`}
        <${Theme} />${document.fullscreenEnabled && html`<button type="button" class="word" onClick=${full}>Full screen</button>`}<a class="word" href=${back}>End</a></div>
        ${all.length > 1 && html`<button type="button" class="icon" aria-label="Back" disabled=${!at} onClick=${() => turn(at - 1)}><svg width="16" height="16"><path d="M10 3.5L5.5 8l4.5 4.5" /></svg></button><span>${at + 1} / ${all.length}</span><button type="button" class="icon" aria-label="Next" disabled=${at === all.length - 1} onClick=${() => turn(at + 1)}><svg width="16" height="16"><path d="M6 3.5L10.5 8L6 12.5" /></svg></button>`}</nav></footer></div>`;
}
