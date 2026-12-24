// One session. The corridor is the whole session at a glance: a bay per prompt, a door per decision, a frame per
// experiment, a floor tile per tool call. Below it is the same story in words.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from './vendor/preact-htm.js';
import { By, Decision, Mark, Prose, When, arch, count, nice, num, plain, saveOutcome, span, useData } from './parts.js';
import { Spark } from './chart.js';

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

export const DoorSet = ({ d, agent, k = 1 }) => {
  const shut = Math.min((d.alternatives || []).length, 4), width = 92 + shut * 40;
  return html`<svg class=${agent} width=${width * k} height=${156 * k} viewBox="0 0 ${width} 156" aria-hidden="true">
    <path class="spill" d="M16 130H68L92 156H4Z" />
    <path class="surround" d=${arch('claude', 8, 6, 68, 124)} /><path class="open" d=${arch('claude', 15, 14, 54, 116)} />
    <path class="leaf" d="M69 42L52 50V136L69 130Z" /><circle class="knob" cx="56" cy="94" r="2" />
    ${Array.from({ length: shut }, (_, i) => html`<g><path class="jamb" d=${arch('claude', 90 + i * 40, 46, 30, 84)} /><path class="panel" d="M${105 + i * 40} 52V130" /><circle class="knob" cx=${100 + i * 40} cy="96" r="1.6" /></g>`)}</svg>`;
};

export const Frame = ({ r, agent }) => html`<div class="picture ${agent}"><${Spark} points=${r.spark} agent=${agent} width="118" height="62" />
  ${r.status !== 'failed' && r.headline && r.metrics && r.metrics[r.headline] != null ? html`<b>${num(r.metrics[r.headline])}</b><span>${nice(r.headline)}</span>` : html`<b>${r.status === 'finished' ? 'No numbers' : r.status[0].toUpperCase() + r.status.slice(1)}</b>`}</div>`;

// Tool calls are the floor: one tile each, in order, smaller when there are many.
const TILE = { read: 'look', search: 'look', web: 'look', edit: 'change', plan: 'change', run: 'work', agent: 'work' };
const Floor = ({ acts }) => {
  const step = [14, 12, 10, 8, 6].find((s) => Math.ceil(acts.length / Math.floor(46 / s)) * s <= 460) || 5, rows = Math.floor(46 / step), side = step - Math.max(1, Math.round(step / 6)), tiles = {};
  acts.forEach((a, i) => { const kind = a.ok === 0 ? 'failed' : TILE[a.verb] || 'other'; (tiles[kind] ||= []).push(`M${Math.floor(i / rows) * step + 1} ${(i % rows) * step + 1}h${side}v${side}h-${side}Z`); });
  return html`<svg width=${Math.ceil(acts.length / rows) * step + 2} height=${rows * step + 2} role="img" aria-label=${count(acts.length, 'tool call')}>${Object.entries(tiles).map(([kind, d]) => html`<path class=${kind} d=${d.join('')} />`)}</svg>`;
};

export function Corridor({ bays, latest }) {
  const ref = useRef();
  useLayoutEffect(() => { if (latest) ref.current.scrollLeft = ref.current.scrollWidth; }, [latest, bays.length]);
  return html`<div class="corridor scroll" ref=${ref} tabindex="0" role="group" aria-label=${latest ? 'The project so far, first session to last' : 'The session at a glance'}>
    ${bays.map((b) => html`<div class="bay ${b.agent}"><a class="caption" href=${b.href}>${b.when && html`<span class="by"><${Mark} agent=${b.agent} size="15" />${b.when}</span>`}<span>${plain(b.title)}</span></a>
      <div class="scene">${b.things.map(({ d, r, of }) => d
    ? html`<a class="thing" href=${latest ? `${b.href}#${d.id}` : `#${d.id}`}><span>${plain(d.chosen)}</span><${DoorSet} d=${d} agent=${b.agent} /></a>`
    : html`<a class="thing" href=${latest ? `/run/${r.id}` : `#${r.id}`}><span>${of > 1 ? `Best of ${of}: ` : ''}${r.name}</span><${Frame} r=${r} agent=${b.agent} /></a>`)}</div>
      <div class="floor">${b.acts && b.acts.length > 0 && html`<${Floor} acts=${b.acts} />`}</div></div>`)}</div>`;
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

export const RunCard = ({ r, place = true }) => html`<article class="run" id=${r.id}>
  <a class="hung ${r.agent || 'script'}" href="/run/${r.id}" aria-label=${r.name}>${r.spark ? html`<${Spark} points=${r.spark} agent=${r.agent || 'script'} width="150" height="74" />` : html`<b>${r.headline && r.metrics ? num(r.metrics[r.headline]) : r.status}</b>`}</a>
  <div><h3><a href="/run/${r.id}">${r.name}</a></h3>
    ${r.headline && r.metrics && html`<p class="score"><b>${num(r.metrics[r.headline])}</b> ${nice(r.headline)}</p>`}
    ${r.conclusion && html`<p class="why">${r.conclusion}</p>`}
    <p class="meta">${place && html`<a href="/wing/${encodeURIComponent(r.wing)}">${r.wing}</a><${By} agent=${r.agent || 'script'} />`}<${When} ts=${r.ts} />${r.status !== 'finished' && html`<span class="status ${r.status}">${r.status}</span>`}</p></div></article>`;

const Prompt = ({ e }) => {
  const [open, setOpen] = useState(false), short = e.text.replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/\*{2,}/g, ''), long = short.length > 420;
  return html`<div class="asked" id=${e.id}><p>${open ? e.text : long ? short.slice(0, 380).trimEnd() + '…' : short}</p>${long && html`<button type="button" class="quiet" onClick=${() => setOpen(!open)}>${open ? 'Show less' : 'Show all of it'}</button>`}</div>`;
};

// What to draw for one prompt. Experiments that follow one another hang side by side, as a sweep should.
const shown = (items, everything) => items.filter((i) => everything || i.d || i.r || i.final).reduce((out, i) => {
  const last = out[out.length - 1];
  if (!i.r) out.push(i); else if (last && last.runs) last.runs.push(i.r); else out.push({ runs: [i.r] });
  return out;
}, []);

export function Room({ id, version, bump }) {
  const data = useData(`/api/room/${encodeURIComponent(id)}`, version), turns = useMemo(() => data && data.events && tell(data), [data]);
  const [choice, setChoice] = useState(null);
  const eventful = data && data.decisions && data.decisions.length + data.runs.length > 0;
  const buried = useMemo(() => turns && turns.some((t) => t.items.some((i) => (i.say && !i.final && i.say.id === wanted()) || (i.acts && i.acts.some((a) => a.id === wanted())))), [turns, location.hash]);
  const everything = choice ?? (!eventful || buried);
  useEffect(() => { // open at the door that was clicked, unless someone is coming back to where they were
    const target = turns && location.hash && !history.state && document.getElementById(wanted());
    if (!target) return;
    location.replace(location.hash); // a real jump, so the browser marks the spot (see :target in the styles)
    target.scrollIntoView({ block: 'center' });
  }, [turns && turns.length, id]);
  if (!data) return null;
  if (data.error) return html`<div class="page"><h1>This room is not here</h1><p>It may not have been read yet. Go back to <a href="/">the palace</a>.</p></div>`;
  const { room, helpers } = data, outcome = (d, value) => saveOutcome(d, value).then(bump);
  return html`<header class="hall"><div class="page"><h1>${plain(room.title)}</h1>
      <p class="meta"><a href="/wing/${encodeURIComponent(room.wing)}">${room.wing}</a><${By} agent=${room.agent} />${room.model && html`<span>${room.model}</span>`}<${When} ts=${room.started} />
        <span>${span(room.ended - room.started)}</span>${room.tokens_out && html`<span>${room.tokens_out.toLocaleString()} tokens written</span>`}</p></div>
      ${turns.length > 0 && html`<${Corridor} bays=${turns.map((t, i) => ({ title: t.prompt ? t.prompt.text : 'Before the first prompt', href: `#turn-${i}`, agent: room.agent, things: t.things, acts: t.acts }))} />
        <div class="ground">${turns.some((t) => t.acts.length > 0) && html`<p class="page legend"><span>Each floor tile is a tool call:</span><span class="look">looked something up</span><span class="work">ran a command</span><span class="change">changed a file</span><span class="failed">failed</span></p>`}</div>`}</header>
    <main class="page story ${room.agent}">
      <div class="bar"><div class="switch" role="group" aria-label="How much to show"><button type="button" aria-pressed=${!everything} onClick=${() => setChoice(false)}>Key moments</button><button type="button" aria-pressed=${everything} onClick=${() => setChoice(true)}>Everything</button></div></div>
      ${turns.map((t, i) => html`<section class="turn" id="turn-${i}">${t.prompt && html`<${Prompt} e=${t.prompt} />`}
        <ol>${shown(t.items, everything).map((item) => {
    if (item.d) return html`<li class="door" key=${item.d.id}><${Decision} d=${{ ...item.d, agent: room.agent }} place=${false} onOutcome=${outcome} /></li>`;
    if (item.runs) return html`<li class="framed ${item.runs.length > 1 ? 'many' : ''}" key=${item.runs[0].id}>${item.runs.map((r) => html`<${RunCard} key=${r.id} r=${{ ...r, agent: room.agent }} place=${false} />`)}</li>`;
    if (item.say) return html`<li class="said" id=${item.say.id} key=${item.say.id}><${Prose} text=${item.say.text} /></li>`;
    if (item.think) return html`<li class="thought" key=${item.think.id}><details><summary>Thinking</summary><${Prose} text=${item.think.text} /></details></li>`;
    if (item.acts) return html`<li class="did" key=${item.acts[0].id}><${Acts} acts=${item.acts} helpers=${helpers} /></li>`;
    return null;
  })}</ol></section>`)}
      <nav class="next" aria-label="Rooms in this wing">${data.before && html`<a href="/room/${encodeURIComponent(data.before.id)}">Earlier: ${plain(data.before.title)}</a>`}${data.after && html`<a href="/room/${encodeURIComponent(data.after.id)}">Later: ${plain(data.after.title)}</a>`}</nav>
    </main>`;
}
