// The facade. Every wing is a project, every window a session. Nothing here is decoration only:
// a wing is as tall as the work done in it, and windows fill from the ground up as sessions happen.
import { html, useLayoutEffect, useRef, useState } from './vendor/preact-htm.js';
import { AGENTS, arch, count, plain, useSize, when } from './parts.js';

const WALL = 2.1; // height of the arcade that joins the wings, in window widths

// Biggest wing near the middle, the rest falling away to either side, so it always composes as one building.
// Odd ranks go left: that puts the tallest tower right of centre, under open sky and clear of the page title.
const arrange = (wings) => [...wings].sort((a, b) => b.rooms.length - a.rooms.length || a.name.localeCompare(b.name))
  .reduce((row, wing, rank) => (rank % 2 ? [{ ...wing, rank }, ...row] : [...row, { ...wing, rank }]), []);

// Find the largest window size at which everything fits; past the smallest, let the page scroll sideways instead.
function plan(wings, width, height) {
  const row = arrange(wings), narrow = width < 700;
  for (let u = narrow ? 40 : 52; ; u -= 2) {
    const last = u <= (narrow ? 34 : 24), cell = u * 1.38, door = u * 1.5, sky = u * 2.6 + (narrow ? 10 : 46), most = Math.max(1, Math.floor((height - sky - door) / cell));
    const gap = row.length > 9 ? u * 0.42 : u * 0.8;
    const towers = row.map((wing) => {
      const n = wing.rooms.length, cols = Math.max(1, Math.round(Math.sqrt(n * 0.8)), Math.ceil(n / most));
      return { ...wing, cols, rows: Math.ceil(n / cols), w: cols * u + u * (cols > 1 ? 0.8 : 0.95) };
    });
    const total = towers.reduce((sum, t) => sum + t.w + gap, -gap);
    if (total <= width - 48 || last) {
      const full = Math.max(width, total + 48);
      let x = (full - total) / 2;
      towers.forEach((t) => { t.x = x; t.h = t.rows * cell + door + u * 0.3; x += t.w + gap; });
      return { u, cell, door, towers, width: full, crowded: towers.some((t) => t.w + gap < 112) };
    }
  }
}

const dome = (cx, y, w, h) => `M${cx - w * 0.44} ${y}C${cx - w * 0.66} ${y - h * 0.4} ${cx - w * 0.3} ${y - h * 0.68} ${cx} ${y - h}C${cx + w * 0.3} ${y - h * 0.68} ${cx + w * 0.66} ${y - h * 0.4} ${cx + w * 0.44} ${y}Z`;
const lee = (cx, y, w, h) => `M${cx + w * 0.44} ${y}C${cx + w * 0.66} ${y - h * 0.4} ${cx + w * 0.3} ${y - h * 0.68} ${cx} ${y - h}C${cx + w * 0.26} ${y - h * 0.6} ${cx + w * 0.4} ${y - h * 0.34} ${cx + w * 0.14} ${y}Z`;

export const Dome = ({ cx, y, w, h }) => html`<g>
  <path class="stone" d=${dome(cx, y, w, h)} /><path class="shade" d=${lee(cx, y, w, h)} />
  <path class="gilt" d="M${cx} ${y - h + 2}V${y - h * 1.34}" /><circle class="bead" cx=${cx} cy=${y - h * 1.1} r=${Math.max(1.6, w * 0.035)} /></g>`;

// A small open pavilion, the kind that lines the roofs of Rajput palaces.
export const Pavilion = ({ cx, y, w }) => {
  const h = w * 0.62, post = Math.max(1.6, w * 0.08);
  return html`<g><path class="hollow" d="M${cx - w * 0.36} ${y}V${y - h}H${cx + w * 0.36}V${y}Z" />
    ${[-0.38, -0.04, 0.3].map((at) => html`<rect class="stone" x=${cx + w * at} y=${y - h} width=${post} height=${h} />`)}
    <path class="stone" d="M${cx - w * 0.56} ${y - h + 1}L${cx - w * 0.44} ${y - h - w * 0.12}H${cx + w * 0.44}L${cx + w * 0.56} ${y - h + 1}Z" />
    <${Dome} cx=${cx} y=${y - h - w * 0.11} w=${w * 0.72} h=${w * 0.5} /></g>`;
};

export const Battlement = ({ x, y, w, u }) => {
  const n = Math.max(3, Math.round(w / (u * 0.3))), s = w / n;
  return html`<path class="stone" d=${Array.from({ length: n }, (_, i) => `M${x + i * s + s * 0.12} ${y + 1}V${y - s * 0.42}Q${x + i * s + s / 2} ${y - s * 1.15} ${x + (i + 1) * s - s * 0.12} ${y - s * 0.42}V${y + 1}Z`).join('')} />`;
};

function Roof({ t, y, u }) {
  const cx = t.x + t.w / 2, eave = html`<path class="stone" d="M${t.x - u * 0.22} ${y + 2}L${t.x - u * 0.06} ${y - u * 0.2}H${t.x + t.w + u * 0.06}L${t.x + t.w + u * 0.22} ${y + 2}Z" /><path class="shade" d="M${t.x - u * 0.2} ${y + 2}h${t.w + u * 0.4}v${u * 0.08}h${-t.w - u * 0.4}Z" />`;
  const top = y - u * 0.18;
  if (t.rank === 0) return html`${eave}<rect class="stone" x=${cx - u * 0.72} y=${top - u * 0.34} width=${u * 1.44} height=${u * 0.36} />
    <${Dome} cx=${cx} y=${top - u * 0.32} w=${u * 1.62} h=${u * 1.42} />${t.cols > 1 && [t.x + u * 0.3, t.x + t.w - u * 0.3].map((at) => html`<${Pavilion} cx=${at} y=${top} w=${u * 0.62} />`)}`;
  if (t.rank < 3) return html`${eave}<${Pavilion} cx=${cx} y=${top} w=${u * 1.02} />${t.cols > 1 && [t.x + u * 0.16, t.x + t.w - u * 0.16].map((at) => html`<${Dome} cx=${at} y=${top + 1} w=${u * 0.34} h=${u * 0.36} />`)}`;
  if (t.rank < 5) return html`${eave}<path class="stone" d="M${t.x} ${top + 1}Q${cx} ${top - u * 1.15} ${t.x + t.w} ${top + 1}Z" /><path class="shade" d="M${cx + t.w * 0.08} ${top - u * 0.55}Q${t.x + t.w * 0.86} ${top - u * 0.42} ${t.x + t.w} ${top + 1}H${cx + t.w * 0.2}Z" />
    ${[-0.22, 0, 0.22].map((at) => html`<path class="gilt" d="M${cx + t.w * at} ${top - u * (at ? 0.44 : 0.52)}v${-u * 0.26}" />`)}`;
  if (t.rank % 4 < 2) return html`${eave}<${Dome} cx=${cx} y=${top + 1} w=${Math.min(t.w * 0.8, u * 0.95)} h=${u * 0.72} />`;
  return html`<${Battlement} x=${t.x} y=${y} w=${t.w} u=${u} />`;
}

const lamp = (room) => (room.live || room.decisions + room.runs >= 4 ? 'bright' : room.decisions + room.runs ? 'lit' : 'dim');
const about = (room) => (room.about ??= `${plain(room.title)}. ${AGENTS[room.agent]}, ${when(room.started)}. ${count(room.decisions, 'decision')}, ${count(room.runs, 'experiment')}.`);

// A window too small for detail: only its shape and its light.
export const Slit = ({ room, x, y, u, href, onPoint }) => {
  const point = () => onPoint({ room, x: x + u / 2, y });
  return html`<a href=${href} class="window ${room.agent} ${lamp(room)} ${room.live ? 'live' : ''}" aria-label=${about(room)} onPointerEnter=${point} onFocus=${point} onPointerLeave=${() => onPoint(null)} onBlur=${() => onPoint(null)}><path class="glass" d=${arch(room.agent, x + u * 0.24, y + u * 0.3, u * 0.52, u * 0.8)} /></a>`;
};

export function Window({ room, x, y, u, onPoint, href = `/room/${encodeURIComponent(room.id)}`, plainly }) {
  const w = u * 0.56, h = u * 0.86, left = x + (u - w) / 2, top = y + u * 0.2;
  const point = (e) => onPoint({ room, x: left + w / 2, y: top, w });
  return html`<a href=${href} class="window ${room.agent} ${lamp(room)} ${room.live ? 'live' : ''}" aria-label=${about(room)}
      onPointerEnter=${point} onFocus=${point} onPointerLeave=${() => onPoint(null)} onBlur=${() => onPoint(null)}>
    <rect class="reach" x=${x} y=${y} width=${u} height=${u * 1.38} />
    <path class="surround" d=${arch(room.agent, left - u * 0.075, top - u * 0.075, w + u * 0.15, h + u * 0.09)} />
    <path class="glass" d=${arch(room.agent, left, top, w, h)} />
    ${room.agent !== 'script' && !plainly && html`<path class="reveal" d="M${left + 0.5} ${top + h}V${top + w * 0.62}" /><path class="bars" d="M${left + w / 2} ${top + w * 0.1}V${top + h}M${left} ${top + h * 0.6}H${left + w}" />`}
    ${room.runs > 0 ? html`<g><rect class="stone" x=${left - u * 0.11} y=${top + h - u * 0.15} width=${w + u * 0.22} height=${u * 0.2} rx="1" />
        <path class="rail" d=${Array.from({ length: 5 }, (_, i) => `M${left - u * 0.03 + (i * (w + u * 0.06)) / 4} ${top + h - u * 0.1}v${u * 0.1}`).join('')} />
        <rect class="shade" x=${left - u * 0.07} y=${top + h + u * 0.05} width=${w + u * 0.14} height=${u * 0.06} /></g>`
      : html`<rect class="sill" x=${left - u * 0.1} y=${top + h} width=${w + u * 0.2} height=${u * 0.07} />`}
  </a>`;
}

function Tower({ t, p, ground, onPoint }) {
  const { u, cell, door } = p, top = ground - t.h, cx = t.x + t.w / 2, inset = (t.w - t.cols * u) / 2, blind = t.cols * t.rows - t.rooms.length;
  const spot = (i) => ({ x: t.x + inset + (i % t.cols) * u, y: ground - door - (Math.floor(i / t.cols) + 1) * cell });
  return html`<g>
    <path class="cast" d="M${t.x + t.w} ${Math.max(top + u, ground - u * WALL)}l${u * 0.5} ${u * 0.5}V${ground}h${-u * 0.5}Z" />
    <${Roof} t=${t} y=${top} u=${u} />
    <rect class="stone" x=${t.x} y=${top} width=${t.w} height=${t.h} />
    <rect class="shade" x=${t.x + t.w - u * 0.24} y=${top} width=${u * 0.24} height=${t.h} />
    ${Array.from({ length: t.rows }, (_, i) => html`<rect class="ledge" x=${t.x - 2} y=${ground - door - i * cell - 1} width=${t.w + 4} height="2.5" />`)}
    ${Array.from({ length: blind }, (_, i) => { const at = spot(t.rooms.length + i); return html`<path class="blind" d=${arch('claude', at.x + u * 0.22, at.y + u * 0.2, u * 0.56, u * 0.86)} />`; })}
    ${t.rooms.map((room, i) => html`<${Window} key=${room.id} room=${room} ...${spot(i)} u=${u} onPoint=${onPoint} />`)}
    <path class="surround" d=${arch('chatgpt', cx - u * 0.42, ground - u * 1.2, u * 0.84, u * 1.2)} /><path class="doorway" d=${arch('chatgpt', cx - u * 0.31, ground - u * 1.06, u * 0.62, u * 1.06)} />
  </g>`;
}

// Hills, far towers and trees: quieter the further away they are.
function Distance({ width, ground, u }) {
  const at = (i, k) => (((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1) + 1) % 1;
  const hills = (y, tall, k) => `M0 ${ground}V${y}${Array.from({ length: Math.ceil(width / 240) }, (_, i) => `q120 ${-tall * (0.5 + at(i, k))} 240 ${(at(i, k + 1) - 0.5) * tall * 0.5}`).join('')}V${ground}Z`;
  const far = Array.from({ length: Math.ceil(width / 170) }, (_, i) => ({ x: i * 170 + at(i, 5) * 110, w: 16 + at(i, 6) * 20, h: 70 + at(i, 7) * 84 }));
  const trees = Array.from({ length: Math.ceil(width / 128) }, (_, i) => ({ x: i * 128 + at(i, 9) * 90, h: u * (2.3 + at(i, 8) * 1.3) }));
  return html`<g aria-hidden="true">
    <path class="hill far" d=${hills(ground - u * 3.1, u * 2.3, 1)} />
    <path class="hill mid" d=${far.map((f) => `M${f.x} ${ground}V${ground - u * 1.2 - f.h}H${f.x + f.w}V${ground}Z${dome(f.x + f.w / 2, ground - u * 1.2 - f.h + 1, f.w * 1.05, f.w * 0.95)}`).join('')} />
    <path class="hill near" d=${hills(ground - u * 1.7, u * 1.5, 3)} />
    <path class="tree" d=${trees.map((t) => `M${t.x} ${ground}C${t.x - u * 0.44} ${ground - t.h * 0.3} ${t.x - u * 0.2} ${ground - t.h * 0.8} ${t.x} ${ground - t.h}C${t.x + u * 0.2} ${ground - t.h * 0.8} ${t.x + u * 0.44} ${ground - t.h * 0.3} ${t.x} ${ground}Z`).join('')} />
  </g>`;
}

export function Palace({ wings }) {
  const holder = useRef(), [size, setSize] = useState(null), [point, setPoint] = useState(null);
  useSize(holder, setSize);
  const label = 58, p = size && plan(wings, size[0], size[1] - label), ground = size && size[1] - label;
  const tall = p && p.towers.find((t) => t.rank === 0);
  useLayoutEffect(() => { if (p) holder.current.scrollLeft = tall.x + tall.w / 2 - size[0] / 2; }, [p && p.width, size && size[0]]);
  const arches = p && Math.ceil(p.width / (p.u * 0.92));
  return html`<div class="facade" ref=${holder}>${p && html`
    <svg width=${p.width} height=${size[1]} role="group" aria-label="Your palace: ${count(wings.length, 'wing')}">
      <circle class="sun" cx=${Math.max(p.u * 1.2, p.towers[0].x * 0.52)} cy=${ground - p.u * 3.3} r=${p.u * 1.6} />
      <${Distance} width=${p.width} ground=${ground} u=${p.u} />
      <rect class="wall" x="0" y=${ground - p.u * WALL} width=${p.width} height=${p.u * WALL} />
      <${Battlement} x=${0} y=${ground - p.u * WALL} w=${p.width} u=${p.u} />
      <path class="niches" d=${Array.from({ length: arches }, (_, i) => arch('claude', i * p.u * 0.92 + p.u * 0.17, ground - p.u * 1.5, p.u * 0.58, p.u * 1.5)).join('')} />
      ${p.towers.map((t) => html`<${Tower} key=${t.name} t=${t} p=${p} ground=${ground} onPoint=${setPoint} />`)}
      <rect class="terrace" x="0" y=${ground} width=${p.width} height=${label + 2} /><rect class="step" x="0" y=${ground} width=${p.width} height="5" />
      ${p.towers.map((t, i) => { const low = p.crowded && i % 2, name = t.name.length > 20 ? t.name.slice(0, 19) + '…' : t.name; return html`<a href="/wing/${encodeURIComponent(t.name)}" class="name">
        ${low && html`<path d="M${t.x + t.w / 2} ${ground + 8}V${ground + 30}" />`}<text x=${t.x + t.w / 2} y=${ground + (low ? 45 : 25)}>${name}</text></a>`; })}
    </svg>
    ${point && html`<div class="tip" style=${{ left: `${Math.max(130, Math.min(p.width - 130, point.x))}px`, top: `${point.y - 10}px` }}>
      <strong>${plain(point.room.title)}</strong><span>${AGENTS[point.room.agent]}, ${when(point.room.started)}</span>
      <span>${count(point.room.decisions, 'decision')}, ${count(point.room.runs, 'experiment')}</span></div>`}`}</div>`;
}
