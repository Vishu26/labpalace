// The calendar: the dates written along the timeline, what to call a stretch of time, and the links that lead to one.
export const HOUR = 3600, DAY = 24 * HOUR;
const at = (y, m = 0, d = 1, h = 0, min = 0) => new Date(y, m, d, h, min).getTime() / 1000;
const read = (t) => { const d = new Date(t * 1000); return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), (d.getDay() + 6) % 7]; }; // the last one counts from Monday
const two = (n) => String(n).padStart(2, '0'), now = () => Date.now() / 1000;

const clock12 = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hour12;
const F = Object.fromEntries(Object.entries({
  year: { year: 'numeric' }, month: { month: 'long' }, mon: { month: 'short' }, letter: { month: 'narrow' }, monthYear: { month: 'long', year: 'numeric' }, day: { day: 'numeric' }, weekday: { weekday: 'long' }, wd: { weekday: 'short' },
  date: { weekday: 'long', month: 'long', day: 'numeric' }, dateYear: { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }, days: { month: 'long', day: 'numeric' }, daysYear: { month: 'long', day: 'numeric', year: 'numeric' },
  short: { month: 'short', day: 'numeric' }, shortYear: { month: 'short', day: 'numeric', year: 'numeric' }, hour: clock12 ? { hour: 'numeric' } : { hour: '2-digit', minute: '2-digit' }, time: { hour: 'numeric', minute: '2-digit' }, moment: { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
}).map(([name, options]) => [name, new Intl.DateTimeFormat([], options)]));
export const write = (how, t) => F[how].format(t * 1000);
export const span = (how, a, b) => F[how].formatRange(a * 1000, b * 1000);

// From years down to minutes: how long one is, how wide it must be drawn before its name fits, and where the one around a moment starts and ends.
const unit = (name, about, wide, start, next) => ({ name, about, wide, around: (t) => { const p = read(t), a = start(...p); return [a, Math.max(next(...p), a + 60)]; } });
const hours = (n, wide) => unit('hour', n * HOUR, wide, (y, m, d, h) => at(y, m, d, h - (h % n)), (y, m, d, h) => at(y, m, d, h - (h % n) + n));
const minutes = (n) => unit('minute', n * 60, 66, (y, m, d, h, min) => at(y, m, d, h, min - (min % n)), (y, m, d, h, min) => at(y, m, d, h, min - (min % n) + n));
const YEAR = unit('year', 365 * DAY, 120, (y) => at(y), (y) => at(y + 1)), MONTH = unit('month', 30 * DAY, 26, (y, m) => at(y, m), (y, m) => at(y, m + 1));
const DATE = unit('day', DAY, 36, (y, m, d) => at(y, m, d), (y, m, d) => at(y, m, d + 1)), WEEK = unit('week', 7 * DAY, 92, (y, m, d, h, min, w) => at(y, m, d - w), (y, m, d, h, min, w) => at(y, m, d - w + 7));
const UNITS = [minutes(1), minutes(5), minutes(15), hours(1, 58), hours(6, 58), DATE, WEEK, MONTH, YEAR];
export const day = (t) => DATE.around(t), week = (t) => WEEK.around(t);
// From when until when, in hours and minutes. The dates are added only when it took longer than a day.
export const times = (a, b) => (day(a)[0] === day(b)[0] ? span('time', a, b) : b - a < DAY ? `${write('time', a)}\u2009–\u2009${write('time', b)}` : span('moment', a, b));

// A date in a link: /?on=2026-11-01, /?on=2026-11 or /?on=this-week, and /?from=…&to=… for anything else.
const stamp = (t) => { const [y, m, d, h, min] = read(t); return `${y}-${two(m + 1)}-${two(d)}${h || min ? `T${two(h)}:${two(min)}` : ''}`; };
const unstamp = (text) => { const n = (text || '').split(/\D/).map(Number); return n.length > 2 && n.every(Number.isFinite) ? at(n[0], n[1] - 1, n[2], n[3] || 0, n[4] || 0) : null; };
export const link = (a, b, page = '/') => {
  const [y, m, d] = read(a), on = b === at(y, m, d + 1) && a === at(y, m, d) ? stamp(a) : b === at(y, m + 1) && a === at(y, m) ? `${y}-${two(m + 1)}` : b === at(y + 1) && a === at(y) ? y : null;
  return page + (on ? `?on=${on}` : `?from=${stamp(a)}&to=${stamp(b)}`);
};
export const onDay = (t) => link(...day(t));

const NAMED = {
  today: () => day(now()), yesterday: () => day(day(now())[0] - 1), 'this-week': () => week(now()), 'last-week': () => week(week(now())[0] - 1),
};
export const SHORTCUTS = [['this-week', 'This week'], ['last-week', 'Last week'], ['yesterday', 'Yesterday'], ['today', 'Today']];

// Which stretch of time an address asks for. Nothing means all of it.
export function asked(query) {
  const on = query.get('on') || '', n = on.split('-').map(Number), from = unstamp(query.get('from')), to = unstamp(query.get('to'));
  if (NAMED[on]) return NAMED[on]();
  if (on && n.every(Number.isFinite)) return n.length > 2 ? day(at(n[0], n[1] - 1, n[2], 12)) : n.length > 1 ? [at(n[0], n[1] - 1), at(n[0], n[1])] : [at(n[0]), at(n[0] + 1)];
  return from && to > from ? [from, to] : null;
}

// What to call a stretch of time: a name to put in large type, and the exact dates when the name alone does not say.
export function call(a, b) {
  const same = (pair) => Math.abs(pair[0] - a) < 60 && Math.abs(pair[1] - b) < 60, [y, m] = read(a), old = y !== read(now())[0], last = b - 1;
  for (const [key, name] of SHORTCUTS) if (same(NAMED[key]())) return [name, key.endsWith('week') ? span('days', a, last) : write('date', a)];
  if (same(day(a))) return [write(old ? 'dateYear' : 'date', a)];
  if (same([at(y, m), at(y, m + 1)])) return [write('monthYear', a)];
  if (same([at(y), at(y + 1)])) return [write('year', a)];
  if (day(a)[0] === day(last)[0]) return [write(old ? 'dateYear' : 'date', a), span('time', a, b)];
  if (b - a > 75 * DAY || (b - a > 45 * DAY && read(a)[1] !== read(last)[1])) return [span('monthYear', a, last)];
  return [span(old ? 'daysYear' : 'days', a, last)];
}

// The two rows of the ruler: the smallest unit whose names fit, and the one that says where those belong.
const NAME = {
  year: (a) => [write('year', a)], month: (a, b, wide) => [write(wide > 130 ? 'month' : wide > 46 ? 'mon' : 'letter', a)], week: (a, b) => [span('short', a, b - 1)],
  day: (a, b, wide) => (wide > 58 ? [write(wide > 140 ? 'weekday' : 'wd', a), write('day', a)] : ['', write('day', a)]), hour: (a) => [write('hour', a)], minute: (a) => [write('time', a)],
};
const ABOVE = { year: null, month: [YEAR, 'year'], week: [MONTH, 'monthYear', 'mon'], day: [MONTH, 'monthYear', 'mon'], hour: [DATE, 'dateYear', 'date', 'short'], minute: [DATE, 'dateYear', 'date', 'short'] }; // longest name first
const cells = (u, a, b, name) => {
  const out = [];
  for (let t = a; t < b && out.length < 400;) { const [from, to] = u.around(t + 1); out.push({ a: from, b: to, unit: u.name, name }); t = to; }
  return out;
};
export function ruler(a, b, width, calm) { // calm: days rather than hours, once there is more than one
  const px = width / (b - a), u = UNITS.find((x) => x.about * px >= x.wide && !(calm && x.about < DAY && b - a > 1.5 * DAY)) || YEAR, above = ABOVE[u.name];
  return { fine: cells(u, a, b, (c) => NAME[u.name](c.a, c.b, (c.b - c.a) * px)), coarse: above ? cells(above[0], a, b, (c, room) => above.slice(1).map((how) => write(how, c.a)).filter((text) => text.length * 8.4 + 18 < room).slice(0, 1)) : [] };
}
