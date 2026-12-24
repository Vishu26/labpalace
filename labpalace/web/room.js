// One session: the story in words, and an outline of what was asked, decided and tried to find your way in it.
import { html, useEffect, useMemo, useState } from './vendor/preact-htm.js';
import { By, Decision, Fork, Prose, When, count, diverged, nice, num, plain, saveOutcome, span, useData } from './parts.js';
import { Spark } from './chart.js';
import { Status } from './timeline.js';

// Split the session at each prompt, and put every decision and experiment where it happened.
function tell({ events, decisions, runs }) {
  const turns = [], start = (prompt) => turns.push({ prompt, items: [], acts: [], things: [] });
  const waiting = [...decisions.map((d) => ({ d, ts: d.ts, event: d.event })), ...runs.map((r) => ({ r, ts: r.ts, event: r.event }))];
  const known = new Set(events.map((e) => e.id)), byEvent = new Map();
  waiting.filter((w) => known.has(w.event)).forEach((w) => byEvent.set(w.event, [...(byEvent.get(w.event) || []), w]));
  const loose = waiting.filter((w) => !known.has(w.event)).sort((a, b) => a.ts - b.ts); // from a helper, or logged by a script
  const place = (w) => { const turn = turns[turns.length - 1]; turn.items.push(w); turn.things.push(w); };
  for (const e of events) {
    while (loose.length && turns.length && loose[0].ts <= e.ts) place(loose.shift());
    if (e.kind === 'prompt') { start(e); continue; }
    if (!turns.length) start(null);
    const turn = turns[turns.length - 1], last = turn.items[turn.items.length - 1];
    if (e.kind === 'act') {
      turn.acts.push(e);
      if (e.verb !== 'log') last && last.acts ? last.acts.push(e) : turn.items.push({ acts: [e] });
    } else turn.items.push({ [e.kind]: e });
    (byEvent.get(e.id) || []).forEach(place);
  }
  if (loose.length && !turns.length) start(null);
  loose.forEach(place);
  turns.forEach((t) => { const said = t.items.filter((i) => i.say); if (said.length) said[said.length - 1].final = true; });
  return turns;
}

const DID = { read: (n) => `read ${count(n, 'file')}`, search: (n) => (n === 1 ? 'searched once' : `searched ${n} times`), edit: (n) => `made ${count(n, 'edit')}`, run: (n) => `ran ${count(n, 'command')}`, web: (n) => `looked up ${count(n, 'page')}`,
  agent: (n) => `sent off ${count(n, 'helper')}`, ask: (n) => `asked you ${count(n, 'question')}`, plan: (n) => `wrote ${count(n, 'plan')}`, tool: (n) => `used ${count(n, 'other tool')}` };

const wanted = () => decodeURIComponent(location.hash.slice(1)); // the moment a link points at

function Drawer({ act, helper }) {
  const [open, setOpen] = useState(act.id === wanted()), full = useData(open ? `/api/event/${encodeURIComponent(act.id)}` : null);
  return html`<li id=${act.id}><button type="button" aria-expanded=${open} class=${act.ok === 0 ? 'failed' : ''} onClick=${() => setOpen(!open)}>
      <i>${{ read: 'Read', search: 'Searched', edit: 'Edited', run: 'Ran', web: 'Looked up', agent: 'Helper', ask: 'Asked', plan: 'Plan' }[act.verb] || 'Used'}</i><span>${act.title}</span><small>${act.ok === 0 ? 'failed' : ''} ${act.seconds >= 1 ? span(act.seconds) : ''}</small></button>
    ${helper && html`<a class="helper" href="/room/${encodeURIComponent(helper.id)}">Open what the helper did</a>`}
    ${open && full && html`<div class="drawer">${full.input && html`<pre aria-label="Sent">${full.input}</pre>`}${full.output && html`<pre aria-label="Came back" class="out">${full.output}</pre>`}${!full.input && !full.output && html`<p>Nothing was recorded for this step.</p>`}</div>`}</li>`;
}

function Acts({ acts, helpers }) {
  const [open, setOpen] = useState(acts.some((a) => a.id === wanted())), tally = new Map();
  acts.forEach((a) => tally.set(DID[a.verb] ? a.verb : 'tool', (tally.get(DID[a.verb] ? a.verb : 'tool') || 0) + 1));
  const words = [...tally].map(([verb, n]) => DID[verb](n)).join(', '), failed = acts.filter((a) => a.ok === 0).length;
  return html`<div class="acts"><button type="button" aria-expanded=${open} onClick=${() => setOpen(!open)}>${words[0].toUpperCase() + words.slice(1)}${failed ? `, ${failed} failed` : ''}</button>
    ${open && html`<ul>${acts.map((a) => html`<${Drawer} key=${a.id} act=${a} helper=${a.verb === 'agent' && helpers.find((h) => h.title === a.title)} />`)}</ul>`}</div>`;
}

const score = (r) => (r.status !== 'failed' && r.headline && r.metrics ? r.metrics[r.headline] : null);
const Score = ({ r }) => { const v = score(r); return v == null ? null : diverged(v) ? html`<span class="score">diverged</span>` : html`<span class="score"><b>${num(v)}</b> ${nice(r.headline)}</span>`; };

const RunCard = ({ r }) => html`<article class="card run" id=${r.id}><header><h3><a href="/run/${r.id}">${r.name}</a></h3><${Status} is=${r.status} /></header>
  ${r.spark && html`<a class="curve-of" href="/run/${r.id}" tabindex="-1" aria-hidden="true"><${Spark} points=${r.spark} agent=${r.agent || 'script'} width="220" height="56" /></a>`}
  <p><${Score} r=${r} /></p>${r.conclusion && html`<p class="why">${plain(r.conclusion)}</p>`}</article>`;

const Prompt = ({ e }) => {
  const [open, setOpen] = useState(false), short = e.text.replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/\*{2,}/g, ''), long = short.length > 420;
  return html`<div class="asked" id=${e.id}><p>${open ? e.text : long ? short.slice(0, 380).trimEnd() + '…' : short}</p>${long && html`<button type="button" class="more" onClick=${() => setOpen(!open)}>${open ? 'Show less' : 'Show all of it'}</button>`}</div>`;
};

// What to draw for one prompt. Experiments that follow one another stand side by side, as a sweep should.
const shown = (items, everything) => items.filter((i) => everything || i.d || i.r || i.final).reduce((out, i) => {
  const last = out[out.length - 1];
  if (!i.r) out.push(i); else if (last && last.runs) last.runs.push(i.r); else out.push({ runs: [i.r] });
  return out;
}, []);

// What was asked, and under it what was decided and tried, in order.
const Outline = ({ turns, agent }) => html`<nav class="outline" aria-label="In this session"><h2>In this session</h2><ol>${turns.map((t, i) => html`<li key=${i}><a class="ask" href="#turn-${i}">${t.prompt ? plain(t.prompt.text).slice(0, 160) : 'Before the first prompt'}</a>
  ${t.things.length > 0 && html`<ol>${t.things.map(({ d, r }) => (d ? html`<li><a href="#${d.id}"><${Fork} agent=${agent} others=${(d.alternatives || []).length} size="24" /><span>${plain(d.chosen)}</span></a></li>`
    : html`<li><a href="#${r.id}"><i class="dot-of ${agent}" /><span>${r.name}</span>${score(r) != null && html`<b>${diverged(score(r)) ? '' : num(score(r))}</b>`}</a></li>`))}</ol>`}</li>`)}</ol></nav>`;

export function Room({ id, version, bump }) {
  const data = useData(`/api/room/${encodeURIComponent(id)}`, version), turns = useMemo(() => data && data.events && tell(data), [data]);
  const [choice, setChoice] = useState(null);
  const eventful = data && data.decisions && data.decisions.length + data.runs.length > 0;
  const buried = useMemo(() => turns && turns.some((t) => t.items.some((i) => (i.say && !i.final && i.say.id === wanted()) || (i.acts && i.acts.some((a) => a.id === wanted())))), [turns, location.hash]);
  const everything = choice ?? (!eventful || buried);
  useEffect(() => { // open at the thing that was clicked, unless someone is coming back to where they were
    const target = turns && location.hash && !history.state && document.getElementById(wanted());
    if (!target) return;
    location.replace(location.hash); // a real jump, so the browser marks the spot (see :target in the styles)
    target.scrollIntoView({ block: 'center' });
  }, [turns && turns.length, id]);
  if (!data) return null;
  if (data.error) return html`<main class="page"><header class="head"><h1>This session is not here</h1><p>It may not have been read yet. Go back to <a href="/">the timeline</a>.</p></header></main>`;
  const { room, helpers } = data, outcome = (d, value) => saveOutcome(d, value).then(bump), steps = data.events.filter((e) => e.kind === 'act').length;
  return html`<main class="page session ${room.agent}"><header class="head"><h1>${plain(room.title)}</h1>
      <p class="meta"><a href="/wing/${encodeURIComponent(room.wing)}">${room.wing}</a><${By} agent=${room.agent} />${room.model && html`<span>${room.model}</span>`}<${When} ts=${room.started} /><span>${span(room.ended - room.started)}</span>${steps > 0 && html`<span>${count(steps, 'tool call')}</span>`}${room.tokens_out && html`<span>${room.tokens_out.toLocaleString()} tokens written</span>`}</p></header>
    <${Outline} turns=${turns} agent=${room.agent} />
    <div class="story"><div class="switch" role="group" aria-label="How much to show"><button type="button" aria-pressed=${!everything} onClick=${() => setChoice(false)}>Key moments</button><button type="button" aria-pressed=${everything} onClick=${() => setChoice(true)}>Everything</button></div>
      ${turns.map((t, i) => html`<section class="turn" id="turn-${i}">${t.prompt && html`<${Prompt} e=${t.prompt} />`}
        <ol>${shown(t.items, everything).map((item) => {
    if (item.d) return html`<li key=${item.d.id}><${Decision} d=${{ ...item.d, agent: room.agent }} place=${false} onOutcome=${outcome} /></li>`;
    if (item.runs) return html`<li class="runs" key=${item.runs[0].id}>${item.runs.map((r) => html`<${RunCard} key=${r.id} r=${{ ...r, agent: room.agent }} />`)}</li>`;
    if (item.say) return html`<li class="said" id=${item.say.id} key=${item.say.id}><${Prose} text=${item.say.text} /></li>`;
    if (item.think) return html`<li class="thought" key=${item.think.id}><details><summary>Thinking</summary><${Prose} text=${item.think.text} /></details></li>`;
    if (item.acts) return html`<li class="did" key=${item.acts[0].id}><${Acts} acts=${item.acts} helpers=${helpers} /></li>`;
    return null;
  })}</ol></section>`)}
      <nav class="next" aria-label="Other sessions in this project">${data.before && html`<a href="/room/${encodeURIComponent(data.before.id)}"><small>Earlier</small>${plain(data.before.title)}</a>`}${data.after && html`<a class="later" href="/room/${encodeURIComponent(data.after.id)}"><small>Later</small>${plain(data.after.title)}</a>`}</nav></div></main>`;
}
