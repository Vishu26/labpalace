import { html, render, useEffect, useMemo, useState } from './vendor/preact-htm.js';
import { AGENTS, By, Decision, Mark, When, count, diverged, lowerWins, nice, num, plain, saveOutcome, span, useData, when } from './parts.js';
import { Curves, Paths } from './chart.js';
import { Palace } from './palace.js';
import { Corridor, Room, RunCard } from './room.js';
import { Timeline } from './timeline.js';
import { Present } from './present.js';

const wingUrl = (name) => `/wing/${encodeURIComponent(name)}`;
const total = (wings, key) => wings.reduce((sum, w) => sum + w.rooms.reduce((s, r) => s + (key ? r[key] : 1), 0), 0);

function Projects({ version }) {
  const data = useData('/api/palace', version);
  if (!data) return null;
  if (!data.wings.length) return html`<main class="page empty"><h1>Your palace has no rooms yet</h1><p>Work with Claude, ChatGPT or Gemini as you normally do. Each session becomes a window here, with its decisions and experiments inside.</p>
    <p>To see what a full one looks like, run <code>labpalace demo</code>.</p></main>`;
  const rooms = data.wings.flatMap((w) => w.rooms), by = Object.keys(AGENTS).map((a) => [a, rooms.filter((r) => r.agent === a)]).filter(([, r]) => r.length);
  return html`<a class="skip" href="#latest">Skip the windows</a><header class="sky"><div class="page intro"><h1>Every window is a session</h1><p>The stronger its colour, the more was decided there. A balcony means experiments were run.</p>
      <ul class="who">${by.map(([a, r]) => html`<li><${Mark} agent=${a} size="24" /><span><b>${AGENTS[a]}</b>${count(r.length, 'session')}, ${count(r.reduce((s, x) => s + x.decisions, 0), 'decision')}</span></li>`)}</ul></div>
      <${Palace} wings=${data.wings} /></header>
    <main class="page halves" id="latest" tabindex="-1">
      <section><h2>Latest decisions</h2>${data.decisions.length ? data.decisions.slice(0, 6).map((d) => html`<${Decision} key=${d.id} d=${d} />`) : html`<p class="none">None yet. Agents log them as they choose, once connected with <code>labpalace connect</code>.</p>`}
        ${total(data.wings, 'decisions') > 6 && html`<a class="more" href="/decisions">See all ${total(data.wings, 'decisions').toLocaleString()} decisions</a>`}</section>
      <section><h2>Latest experiments</h2>${data.runs.length ? data.runs.slice(0, 5).map((r) => html`<${RunCard} key=${r.id} r=${r} />`) : html`<${NoRuns} />`}
        ${total(data.wings, 'runs') > 5 && html`<a class="more" href="/experiments">See all ${total(data.wings, 'runs').toLocaleString()} experiments</a>`}</section></main>`;
}

const NoRuns = () => html`<div class="none"><p>None yet. Training and evaluation commands your agents run are picked up from their output. To log from your own code:</p>
  <pre>import labpalace as lab

run = lab.init("baseline", config={"lr": 3e-4})
run.log({"loss": loss, "val_acc": acc})
run.finish("Beats the old model by 2 points")</pre></div>`;

// A project opens with its own corridor: a bay per session, the doors it chose and its best experiment, first to last.
function Wing({ name, version, bump }) {
  const palace = useData('/api/palace', version), decisions = useData('/api/decisions', version), found = useData(`/api/runs?wing=${encodeURIComponent(name)}`, version), [all, setAll] = useState(false);
  const bays = useMemo(() => {
    const wing = palace && decisions && found && palace.wings && palace.wings.find((w) => w.name === name), sign = found && lowerWins(found.headline) ? -1 : 1;
    const worth = (r) => (r.status !== 'failed' && r.metrics && typeof r.metrics[found.headline] === 'number' ? sign * r.metrics[found.headline] : -Infinity); // a loss that became "nan" is never the best
    return wing ? wing.rooms.map((room) => {
      const runs = found.runs.filter((r) => r.room === room.id), best = runs.length && runs.reduce((m, r) => (worth(r) > worth(m) ? r : m));
      const things = [...decisions.filter((d) => d.room === room.id).map((d) => ({ d, ts: d.ts })), ...(best ? [{ r: best, ts: best.ts, of: worth(best) > -Infinity ? runs.length : 1 }] : [])].sort((a, b) => a.ts - b.ts);
      return { title: room.title, href: `/room/${encodeURIComponent(room.id)}`, agent: room.agent, when: when(room.started), things };
    }).filter((b) => b.things.length) : [];
  }, [palace, decisions, found]);
  if (!palace || !decisions || !found) return null;
  const wing = (palace.wings || []).find((w) => w.name === name), rooms = wing ? [...wing.rooms].reverse() : [], mine = decisions.filter((d) => d.wing === name), most = 8;
  return html`<header class="hall"><div class="page"><h1>${name}</h1><p class="meta"><span>${count(rooms.length, 'session')}</span><span>${count(mine.length, 'decision')}</span><span>${count(found.runs.length, 'experiment')}</span></p></div>
      ${bays.length > 0 && html`<${Corridor} bays=${bays} latest />`}</header>
    <main class="page"><section><h2>Sessions</h2><ul class="rooms">${rooms.slice(0, all ? undefined : most).map((r) => html`<li key=${r.id}><a href="/room/${encodeURIComponent(r.id)}"><${Mark} agent=${r.agent} size="26" /><b>${plain(r.title)}</b><span>${count(r.decisions, 'decision')}, ${count(r.runs, 'experiment')}</span><time>${r.live ? 'in use now' : when(r.started)}</time></a></li>`)}</ul>
        ${rooms.length > most && !all && html`<button type="button" class="more" onClick=${() => setAll(true)}>Show all ${rooms.length} sessions</button>`}</section>
      ${found.runs.length > 0 && html`<section><h2>Experiments</h2><${Compare} data=${found} version=${version} /></section>`}
      ${mine.length > 0 && html`<section><h2>Decisions</h2><div class="list">${mine.map((d) => html`<${Decision} key=${d.id} d=${d} place="agent" onOutcome=${(id, o) => saveOutcome(id, o).then(bump)} />`)}</div></section>`}</main>`;
}

// Runs side by side: their curves, how settings led to results, and every number in a table.
function Compare({ data, version }) {
  const runs = data.runs, names = useMemo(() => [...new Set(runs.flatMap((r) => Object.keys(r.metrics || {})))], [runs]);
  const [metric, setMetric] = useState(null), [lit, setLit] = useState(null), [sort, setSort] = useState(null);
  const key = names.includes(metric) ? metric : names.includes(data.headline) ? data.headline : names[0], low = lowerWins(key);
  const drawn = runs.filter((r) => r.curves.includes(key)), series = useData(drawn.length ? `/api/curves?key=${encodeURIComponent(key)}&ids=${drawn.map((r) => r.id).join(',')}` : null, version);
  // Like wandb, only show the settings that differ between runs.
  const settings = useMemo(() => {
    const all = new Map();
    runs.forEach((r) => Object.entries(r.config || {}).forEach(([k, v]) => typeof v !== 'object' && all.set(k, [...(all.get(k) || []), String(v)])));
    return [...all].filter(([, v]) => new Set(v).size > 1).sort((a, b) => b[1].length - a[1].length).map(([k]) => k);
  }, [runs]);
  const value = (r, k) => (k === 'name' ? r.name : k === 'when' ? r.ts : k in (r.metrics || {}) && names.includes(k) ? r.metrics[k] : (r.config || {})[k]);
  const order = sort || { key, up: low }, shown = [...runs].sort((a, b) => {
    const [x, y] = [a, b].map((r) => value(r, order.key)).map((v) => (diverged(v) ? null : v)); // what has no value comes last either way
    return x == null ? 1 : y == null ? -1 : (order.up ? 1 : -1) * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)));
  });
  const scored = runs.filter((r) => typeof (r.metrics || {})[key] === 'number' && r.status !== 'failed'), best = scored.length ? scored.reduce((m, r) => ((low ? r.metrics[key] < m.metrics[key] : r.metrics[key] > m.metrics[key]) ? r : m)) : null;
  const paths = scored.filter((r) => settings.slice(0, 5).filter((k) => (r.config || {})[k] != null).length >= 2), axes = settings.filter((k) => paths.filter((r) => (r.config || {})[k] != null).length >= paths.length * 0.6 && new Set(paths.map((r) => String((r.config || {})[k]))).size > 1).slice(0, 5);
  const Head = ({ k, text, right }) => html`<th scope="col" class=${right ? 'n' : ''} aria-sort=${order.key === k ? (order.up ? 'ascending' : 'descending') : 'none'}><button type="button" onClick=${() => setSort({ key: k, up: order.key === k ? !order.up : k === 'name' || lowerWins(k) })}>${text}</button></th>`;
  if (!key) return html`<ul class="rooms">${runs.map((r) => html`<li><a href="/run/${r.id}"><${Mark} agent=${r.agent || 'script'} /><b>${r.name}</b><span>${r.status}</span><time>${when(r.ts)}</time></a></li>`)}</ul>`;
  const others = names.filter((n) => n !== key).slice(0, 3), columns = settings.slice(0, 6);
  return html`<div class="compare"><div class="bar"><label>Metric <select id="metric" value=${key} onChange=${(e) => { setMetric(e.target.value); setSort(null); }}>${names.map((n) => html`<option value=${n}>${nice(n)}</option>`)}</select></label>
      ${best && html`<p>Best so far: <a href="/run/${best.id}">${best.name}</a> at <b>${num(best.metrics[key])}</b>. ${low ? 'Lower' : 'Higher'} is better.</p>`}</div>
    ${series && drawn.length > 0 && html`<${Curves} metric=${key} lit=${lit} onLight=${setLit} best=${best && best.id} series=${drawn.map((r) => ({ id: r.id, name: r.name, agent: r.agent || 'script', failed: r.status === 'failed', points: series[r.id] || [] })).filter((s) => s.points.length)} />`}
    ${paths.length > 3 && axes.length > 1 && html`<h3>Which settings led there</h3><p class="none">Each line is one experiment. The best quarter is drawn strongest.</p><${Paths} runs=${paths} keys=${axes} metric=${key} lit=${lit} onLight=${setLit} />`}
    <div class="scroll"><table><thead><tr><${Head} k="name" text="Experiment" /><${Head} k=${key} text=${nice(key)} right />${others.map((k) => html`<${Head} k=${k} text=${nice(k)} right />`)}${columns.map((k) => html`<${Head} k=${k} text=${nice(k)} />`)}<${Head} k="when" text="When" /></tr></thead>
      <tbody>${shown.map((r) => html`<tr key=${r.id} class=${lit === r.id ? 'lit' : ''} onPointerEnter=${() => setLit(r.id)} onPointerLeave=${() => setLit(null)}>
        <th scope="row"><a href="/run/${r.id}"><${Mark} agent=${r.agent || 'script'} />${r.name}</a>${r.status !== 'finished' && html` <span class="status ${r.status}">${r.status}</span>`}</th>
        <td class="n">${num((r.metrics || {})[key])}${best && r.id === best.id && html`<em>best</em>`}</td>${others.map((k) => html`<td class="n">${num((r.metrics || {})[k])}</td>`)}${columns.map((k) => html`<td>${num((r.config || {})[k])}</td>`)}<td class="when">${when(r.ts)}</td></tr>`)}</tbody></table></div></div>`;
}

function Experiments({ query, version, go }) {
  const all = useData('/api/runs', version);
  if (!all) return null;
  const name = query.get('wing') || (all.wings[0] || {}).name;
  return html`<header class="hall"><div class="page"><h1>Experiments</h1>${all.wings.length > 0 && html`<nav class="tabs scroll" aria-label="Wings">${all.wings.map((w) => html`<a href="/experiments?wing=${encodeURIComponent(w.name)}" aria-current=${w.name === name ? 'page' : null}>${w.name} <span>${w.runs}</span></a>`)}</nav>`}</div></header>
    <main class="page">${all.wings.length ? html`<${WingRuns} key=${name} name=${name} version=${version} />` : html`<${NoRuns} />`}</main>`;
}
const WingRuns = ({ name, version }) => { const data = useData(`/api/runs?wing=${encodeURIComponent(name)}`, version); return data && html`<${Compare} data=${data} version=${version} />`; };

function Run({ id, version, bump }) {
  const data = useData(`/api/run/${encodeURIComponent(id)}`, version);
  if (!data) return null;
  if (data.error) return html`<main class="page"><h1>This experiment is not here</h1><p>Go back to <a href="/experiments">all experiments</a>.</p></main>`;
  const { run: r, curves } = data, agent = r.agent || 'script', keys = Object.keys(curves).sort((a, b) => /^train|loss/.test(a) - /^train|loss/.test(b)), alone = Object.entries(r.metrics || {}).filter(([k]) => !curves[k]);
  return html`<header class="hall"><div class="page"><h1>${r.name}</h1><p class="meta"><a href=${wingUrl(r.wing)}>${r.wing}</a><${By} agent=${agent} /><${When} ts=${r.ts} />${r.ended && html`<span>${span(r.ended - r.ts)}</span>`}<span class="status ${r.status}">${r.status}</span>
      ${r.room_title && html`<a href="/room/${encodeURIComponent(r.room)}#${r.id}">Go to the session</a>`}</p></div></header>
    <main class="page">
      ${(r.hypothesis || r.conclusion) && html`<dl class="claim">${r.hypothesis && html`<div><dt>Expected</dt><dd>${r.hypothesis}</dd></div>`}${r.conclusion && html`<div><dt>Showed</dt><dd>${r.conclusion}</dd></div>`}</dl>`}
      ${keys.length > 0 && html`<div class="plots">${keys.map((k) => html`<figure key=${k}><figcaption>${nice(k)} <b>${num(curves[k][curves[k].length - 1][1])}</b></figcaption><${Curves} metric=${k} height=${260} series=${[{ id: r.id, name: r.name, agent, points: curves[k] }]} /></figure>`)}</div>`}
      <div class="halves"><section><h2>Settings</h2>${r.config && Object.keys(r.config).length ? html`<table class="pairs"><tbody>${Object.entries(r.config).map(([k, v]) => html`<tr><th scope="row">${nice(k)}</th><td>${typeof v === 'object' ? JSON.stringify(v) : num(v)}</td></tr>`)}</tbody></table>` : html`<p class="none">None were recorded.</p>`}
          ${r.command && html`<h2>Command</h2><pre>${r.command}</pre>`}${r.git && html`<p class="meta"><span>Commit ${r.git}</span></p>`}</section>
        <section>${alone.length > 0 && html`<h2>Results</h2><table class="pairs"><tbody>${alone.map(([k, v]) => html`<tr><th scope="row">${nice(k)}</th><td>${num(v)}</td></tr>`)}</tbody></table>`}
          <h2>Decisions that rest on this</h2>${data.decisions.length ? data.decisions.map((d) => html`<${Decision} key=${d.id} d=${d} onOutcome=${(i, o) => saveOutcome(i, o).then(bump)} />`) : html`<p class="none">None yet.</p>`}</section></div></main>`;
}

function Decisions({ query, version, bump, go }) {
  const all = useData('/api/decisions', version), [most, setMost] = useState(60), [words, setWords] = useState('');
  if (!all) return null;
  const get = (k) => query.get(k) || '', set = (k, v) => { const q = new URLSearchParams(query); v ? q.set(k, v) : q.delete(k); go(`/decisions${String(q) && '?' + q}`, true); };
  const wings = [...new Set(all.map((d) => d.wing))].sort((a, b) => a.localeCompare(b)), who = (d) => d.agent || 'script', find = words.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((d) => (!get('wing') || d.wing === get('wing')) && (!get('by') || who(d) === get('by')) && (!get('from') || (get('from') === 'noticed') === (d.origin === 'noticed'))
    && find.every((w) => `${d.question} ${d.chosen} ${d.why} ${(d.alternatives || []).join(' ')}`.toLowerCase().includes(w)));
  return html`<header class="hall"><div class="page"><h1>Decisions</h1><p>What was chosen, what was turned down, and why.</p></div></header>
    <main class="page"><div class="bar filters"><label>Project <select id="wing" value=${get('wing')} onChange=${(e) => set('wing', e.target.value)}><option value="">All</option>${wings.map((w) => html`<option>${w}</option>`)}</select></label>
        <label>Agent <select id="by" value=${get('by')} onChange=${(e) => set('by', e.target.value)}><option value="">All</option>${Object.entries(AGENTS).map(([k, n]) => html`<option value=${k}>${n}</option>`)}</select></label>
        <label>Kind <select id="from" value=${get('from')} onChange=${(e) => set('from', e.target.value)}><option value="">All</option><option value="logged">Logged on purpose</option><option value="noticed">Noticed in what was said</option></select></label>
        <label>Containing <input id="words" type="search" value=${words} onInput=${(e) => setWords(e.target.value)} /></label><p>${count(shown.length, 'decision')}</p></div>
      ${shown.length ? html`<div class="list">${shown.slice(0, most).map((d) => html`<${Decision} key=${d.id} d=${d} onOutcome=${(id, o) => saveOutcome(id, o).then(bump)} />`)}</div>` : html`<p class="none">${all.length ? 'Nothing matches. Try removing a filter.' : html`No decisions yet. Connect an agent with <code>labpalace connect</code> and they will appear as they are made.`}</p>`}
      ${shown.length > most && html`<button type="button" class="more" onClick=${() => setMost(most + 100)}>Show more</button>`}</main>`;
}

const KIND = { decision: 'Decision', run: 'Experiment', prompt: 'You asked', say: 'Agent said' };
function Search({ query, version }) {
  const q = query.get('q') || '', hits = useData(q ? `/api/search?q=${encodeURIComponent(q)}` : null, version);
  const marked = (h) => (/^[dr]/.test(h.ref) && !h.ref.includes(':') ? h.text.replace(/\n/g, ' · ') : h.text).split(/(\x02[^\x03]*\x03)/).map((p) => (p[0] === '\x02' ? html`<mark>${p.slice(1, -1)}</mark>` : p));
  return html`<header class="hall"><div class="page"><h1>${q ? `Results for “${q}”` : 'Search'}</h1></div></header><main class="page">
    ${hits && (hits.length ? html`<ul class="hits">${hits.map((h) => html`<li key=${h.ref}><a href=${h.kind === 'run' && !h.ref.includes(':') ? `/run/${h.ref}` : `/room/${encodeURIComponent(h.room)}#${h.ref}`}><span class="kind">${h.kind === 'run' && h.ref.includes(':') ? 'Command' : KIND[h.kind] || 'Step'}</span><span>${marked(h)}</span></a>
      <p class="meta">${h.wing && html`<a href=${wingUrl(h.wing)}>${h.wing}</a>`}${h.agent && html`<${By} agent=${h.agent} />`}<span>${h.title}</span></p></li>`)}</ul>` : html`<p class="none">Nothing in the palace matches that. Try fewer or shorter words.</p>`)}
    ${!q && html`<p>Type in the search box above to look through every prompt, decision, experiment and command.</p>`}</main>`;
}

// Back, Forward and reload return to where you were. The browser tries that before the page has its content, so do it here.
history.scrollRestoration = 'manual';
let saving;
const savePlace = () => { clearTimeout(saving); history.replaceState({ y: scrollY }, ''); };
const returnTo = (y, until = Date.now() + 2000) => { scrollTo(0, y); if (Math.abs(scrollY - y) > 1 && Date.now() < until) requestAnimationFrame(() => returnTo(y, until)); };
if (history.state) returnTo(history.state.y);

function App() {
  const [url, setUrl] = useState(new URL(location.href)), [version, setVersion] = useState(0), [stopped, setStopped] = useState(false), sample = useData('/api/palace', stopped);
  const go = (to, replace) => { savePlace(); history[replace ? 'replaceState' : 'pushState'](null, '', to); setUrl(new URL(location.href)); if (!replace && !to.includes('#')) scrollTo(0, 0); }, bump = () => setVersion((v) => v + 1);
  useEffect(() => {
    const click = (e) => {
      const link = e.target.closest && e.target.closest('a[href]'), href = link && link.getAttribute('href');
      if (!href || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || !/^[/]/.test(href)) return;
      e.preventDefault();
      go(href);
    };
    const moved = () => { clearTimeout(saving); saving = setTimeout(savePlace, 200); };
    const back = () => { clearTimeout(saving); setUrl(new URL(location.href)); if (history.state) returnTo(history.state.y); else if (!location.hash) scrollTo(0, 0); }, keys = (e) => { if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName))) { e.preventDefault(); const box = document.getElementById('search'); if (box) box.focus(); } };
    // Listen for changes only while someone is looking: a browser allows six open connections here, across all its tabs.
    let news, retry, missed = false;
    const listen = () => {
      clearTimeout(retry);
      if (news) news.close();
      if (document.hidden) { missed = true; return; }
      news = new EventSource('/api/live');
      news.onmessage = bump;
      news.onopen = () => { setStopped(false); if (missed) bump(); missed = false; };
      news.onerror = () => { missed = true; setStopped(true); if (news.readyState === EventSource.CLOSED) retry = setTimeout(listen, 3000); };
    };
    listen();
    document.addEventListener('visibilitychange', listen); document.addEventListener('click', click); addEventListener('popstate', back); addEventListener('keydown', keys); addEventListener('scroll', moved, { passive: true });
    return () => { clearTimeout(retry); news.close(); document.removeEventListener('visibilitychange', listen); document.removeEventListener('click', click); removeEventListener('popstate', back); removeEventListener('keydown', keys); removeEventListener('scroll', moved); };
  }, []);
  const [, page, ...rest] = url.pathname.split('/'), id = decodeURIComponent(rest.join('/')), shared = { version, bump, go, query: url.searchParams };
  const title = { projects: 'Projects', experiments: 'Experiments', decisions: 'Decisions', search: 'Search', present: 'Update', wing: id }[page];
  useEffect(() => { document.title = title ? `${title} · LabPalace` : 'LabPalace'; }, [title]);
  const here = (name) => (page === name ? 'page' : null);
  if (page === 'present') return html`<${Present} ...${shared} />`;
  return html`<p class="sample" role="status" hidden=${!stopped}>LabPalace has stopped. Start it again with <code>labpalace</code> and this page carries on.</p>
    <p class="sample" hidden=${stopped || !(sample && sample.sample)}>Sample data, to show what a palace looks like. Run <code>labpalace</code> to open your own.</p>
    <nav class="top"><a class="logo" href="/">LabPalace</a><a href="/" aria-current=${here('')}>Timeline</a><a href="/projects" aria-current=${here('projects')}>Projects</a><a href="/experiments" aria-current=${here('experiments')}>Experiments</a><a href="/decisions" aria-current=${here('decisions')}>Decisions</a>
      <form role="search" onSubmit=${(e) => { e.preventDefault(); go(`/search?q=${encodeURIComponent(e.target.q.value)}`); }}><input id="search" name="q" type="search" placeholder="Search everything" aria-label="Search everything" value=${page === 'search' ? url.searchParams.get('q') : ''} /></form></nav>
    <div class="view">${page === 'room' ? html`<${Room} key=${id} id=${id} ...${shared} />` : page === 'wing' ? html`<${Wing} key=${id} name=${id} ...${shared} />` : page === 'run' ? html`<${Run} key=${id} id=${id} ...${shared} />`
    : page === 'experiments' ? html`<${Experiments} ...${shared} />` : page === 'decisions' ? html`<${Decisions} ...${shared} />` : page === 'search' ? html`<${Search} ...${shared} />` : page === 'projects' ? html`<${Projects} ...${shared} />` : html`<${Timeline} ...${shared} />`}</div>`;
}

render(html`<${App} />`, document.body);
