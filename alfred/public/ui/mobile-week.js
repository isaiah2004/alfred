// Week: trips, guests, birthdays and workouts, each with what it changed in the cart, in plain sentences.
import { el } from './api.js';
import { money, plural, words } from './format.js';
import { dateTile, div, hero, icon, pill, section, span, stats, tile } from './kit.js';
import { lineFor, trims } from './mobile-model.js';
import { page } from './mobile-tabs.js';
import { raceDay } from './mobile-today.js';

const DAY_MS = 86_400_000;
const CALENDAR_RULES = new Set(['away_pause_perishables', 'guests_scale_up']);
const at = (iso) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const show = (iso, options) => at(iso).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
const weekday = (iso) => show(iso, { weekday: 'short' });
const longDay = (iso) => show(iso, { weekday: 'short', day: 'numeric', month: 'short' });
const plusDays = (iso, n) => new Date(at(iso).getTime() + n * DAY_MS).toISOString().slice(0, 10);
const when = (n) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `${n} days`);
const kcal = (n) => Math.round(n).toLocaleString('en-IN');
// One bad entry is skipped, so it never breaks the page.
const valid = (iso) => typeof iso === 'string' && !Number.isNaN(Date.parse(iso));
const usable = (e) => valid(e?.start) && valid(e.end) && Number.isFinite(e.daysLeft);
const objects = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/** The Sunday session with every list present, or null: a partial payload never throws below. */
function normal(week) {
  if (!week || !valid(week.weekStart)) return null;
  const carts = objects(week.carts).map((c) => ({ ...c, lines: objects(c.lines) }));
  return { ...week, needs: objects(week.needs), adjustments: objects(week.adjustments), decisions: objects(week.decisions), carts };
}

/** "milk, spinach and curd", or "milk, spinach, curd and 2 more". */
function list(names) {
  const shown = names.slice(0, 3);
  if (names.length > 3) return `${shown.join(', ')} and ${names.length - 3} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] ?? '';
}

/** The plain name of what a need buys, even when a rule took it out of the list. */
const itemOf = (s, needId) => words(s.needs.find((n) => n.id === needId)?.item ?? String(needId ?? '').replace(/^need_[a-z]+_/, ''));
const names = (s, adjustments) => [...new Set(adjustments.map((a) => itemOf(s, a.needId)))];

const done = (text) => ({ text, done: true });
const later = (text) => ({ text, done: false });
const LATER = later('This is after the week I’m shopping for, so I’ll plan around it next Sunday.');
// The same tests as the calendar rules: a trip counts when it overlaps the week, guests when they arrive in it.
const overlaps = (e, s) => e.start <= plusDays(s.weekStart, 6) && e.end >= s.weekStart;
const startsIn = (e, s) => s.weekStart <= e.start && e.start <= plusDays(s.weekStart, 6);
/** Items a spending cap took out and no pick brought back. */
const cutIds = (s) => new Set(trims(s).map((a) => a.needId));

function trip(e, s) {
  if (!s || !overlaps(e, s)) return [LATER];
  // The rule names each trip it counted as "title (start through end)", so a cut is credited only to those dates.
  const cuts = s.adjustments.filter((a) => a.rule === 'away_pause_perishables' && a.reason?.includes(`${e.title} (${e.start} through ${e.end})`));
  const place = /^(.+?) trip$/i.exec(e.title)?.[1];
  const away = `You’re ${place ? `in ${place}` : 'away'} ${weekday(e.start)} to ${weekday(e.end)}`;
  if (!cuts.length) return [done(`${away}. Nothing fresh in your cart needed cutting.`)];
  const gone = names(s, cuts.filter((a) => a.after === 0));
  const less = names(s, cuts.filter((a) => a.after !== 0));
  return [done(`${away}, so I ${[gone.length && `skipped ${list(gone)}`, less.length && `bought less ${list(less)}`].filter(Boolean).join(' and ')}.`)];
}

function guests(e, s) {
  if (!s || !startsIn(e, s)) return [LATER];
  const cut = cutIds(s); // the budget trim runs after scaling, so a trimmed item was not bought
  const more = names(s, s.adjustments.filter((a) => a.rule === 'guests_scale_up' && !cut.has(a.needId)));
  const who = e.guests ? `${plural(e.guests, 'guest')} ${e.guests === 1 ? 'is' : 'are'} coming on ${weekday(e.start)}` : `Guests are coming on ${weekday(e.start)}`;
  return [done(more.length ? `${who}, so I bought extra ${list(more)}.` : `${who}. Your usual cart already covers them.`)];
}

function gift(e, s) {
  const name = e.person ?? 'them';
  const under = e.budget ? ` under ${money(e.budget)}` : '';
  if (!e.person) return [later('I don’t know who this is for yet, so I haven’t looked for a gift.')];
  const need = s?.needs.find((n) => n.id === `need_gift_${e.personId}_${e.start}`);
  if (!need) return [later(`I’ll look for a gift for ${name}${under} closer to the day.`)];
  const d = s.decisions.find((x) => x.needId === need.id);
  const line = lineFor(s, need.id);
  if (d?.status === 'pending' && d.chosenId === undefined && d.options?.length) {
    return [done(`I found ${plural(d.options.length, 'gift')} for ${name}${under}. Your pick is waiting in the Sunday session.`)];
  }
  if (line) return [done(`I put ${line.name} in your cart for ${money(line.unitPrice * line.qty)}, within ${name}’s budget.`)];
  if (s.adjustments.some((a) => a.needId === need.id && a.rule === 'budget_trim')) return [done('I left the gift out to fit your weekly budget.')];
  return [later(`I couldn’t find a gift for ${name}${under} yet. I’ll keep looking.`)];
}

/** What last week's workouts changed: protein, energy and caffeine. */
function workouts(s) {
  if (!s) return [];
  const by = (rule) => s.adjustments.find((a) => a.rule === rule);
  const out = [];
  const load = by('training_load_protein');
  if (load?.after) {
    const minutes = /^(\d+) exercise minutes/.exec(String(load.reason ?? ''))?.[1];
    out.push(done(`You trained ${minutes ? `${minutes} minutes` : 'hard'} in the last 7 days, so I raised your protein to ${load.after} g a day.`));
  }
  const energy = by('active_kcal_topup');
  if (energy?.after > energy?.before) out.push(done(`You were active, so I planned food for ${kcal(energy.after)} kcal a day, up from ${kcal(energy.before)}.`));
  const sleep = by('short_sleep_less_caffeine');
  if (sleep) {
    const hours = /([\d.]+) h/.exec(String(sleep.reason ?? ''))?.[1];
    out.push(done(`You slept ${hours ? `about ${hours}` : 'under 6.5'} hours a night, so I’m keeping caffeine out of your cart.`));
  }
  if (by('fitness_data_insufficient')) out.push(later('I didn’t get enough workout data this week, so your food goals stay the same.'));
  return out;
}

/** A race this week: the carb loading the race rule added, if a spending cap kept it. */
function race(e, s) {
  if (!s || !startsIn(e, s)) return [LATER];
  const load = s.adjustments.filter((a) => a.rule === 'race_carb_load' && !cutIds(s).has(a.needId));
  return load.length ? [done(`I added ${list(names(s, load))} for your carb loading before the race.`)] : [];
}

const LINES = { away: trip, guests, occasion: gift, race };

function detail(e) {
  if (e.kind === 'race') return `${longDay(e.start)} · Race day${e.carbLoadFrom ? ` · ${raceDay(e).replace('Carb', 'carb')}` : ''}`;
  if (e.kind === 'away') return `${longDay(e.start)} to ${longDay(e.end)}`;
  if (e.kind === 'guests') return `${e.guests ? `${plural(e.guests, 'guest')} · ` : ''}${longDay(e.start)}`;
  return `${longDay(e.start)} · ${e.budget ? `Gift budget ${money(e.budget)}` : 'Gift to find'}`;
}

function card(key, lead, title, sub, badge, lines) {
  const node = div('card plan', div('plan-top', lead, div('grow', el('h3', {}, title), span('sub', sub)), badge),
    el('ul', { className: 'effects' }, ...lines.map((l) => el('li', {},
      l.done ? span('box grain', icon('check')) : span('box later', icon('clock')), span('', l.text)))));
  node.dataset.key = key;
  return node;
}

/** One month as a grid, with the days that have plans marked; close ones are peach. */
function month(first, events, today) {
  const start = at(first);
  const length = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  const days = Array.from({ length }, (_, i) => {
    const iso = plusDays(first, i);
    const on = events.filter((e) => e.start <= iso && iso <= e.end);
    const close = on.length && iso >= today && (at(iso) - at(today)) / DAY_MS <= 7;
    const cell = span(`day${close ? ' close' : on.length ? ' on' : ''}${iso === today ? ' today' : ''}`, String(i + 1),
      on.length ? span(`dot ${on.some((e) => e.kind === 'occasion') ? 'occasion' : ''}`) : null);
    if (i === 0) cell.style.gridColumnStart = String(((start.getUTCDay() + 6) % 7) + 1);
    return cell;
  });
  return [el('h3', {}, show(first, { month: 'long', year: 'numeric' })),
    div('days', ...['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => span('wd', d)), ...days)];
}

/** Every month the plans touch, from the first plan's month to the month the last one ends in. */
function calendar(events, today) {
  const last = events.reduce((m, e) => (e.end > m ? e.end : m), events[0].end).slice(0, 7);
  const months = [];
  for (let m = `${events[0].start.slice(0, 7)}-01`; m.slice(0, 7) <= last && months.length < 3; m = `${plusDays(m, 32).slice(0, 7)}-01`) months.push(m);
  const key = (kind, text) => span('', span(`dot ${kind}`), text);
  return div('card month', ...months.flatMap((m) => month(m, events, today)),
    div('legend', key('occasion', 'Birthdays'), key('', 'Trips, guests and races')));
}

export function weekView(ctx) {
  const s = normal(ctx.data?.week);
  const today = new Date(ctx.sim ?? Date.now()).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const events = (Array.isArray(ctx.upcoming?.events) ? ctx.upcoming.events : []).filter(usable);
  const fitness = workouts(s);
  const cut = s ? cutIds(s) : new Set();
  // Items the calendar rules changed and the budget kept, plus gifts actually in a cart.
  const changed = s ? new Set([...s.adjustments.filter((a) => CALENDAR_RULES.has(a.rule) && !cut.has(a.needId)).map((a) => a.needId),
    ...s.needs.filter((n) => n.source === 'gift' && lineFor(s, n.id)).map((n) => n.id)]).size : 0;
  const budget = events.reduce((t, e) => t + (e.kind === 'occasion' ? e.budget ?? 0 : 0), 0);
  const next = events[0];
  const cards = events.map((e) => {
    const tone = e.daysLeft <= 7 ? 'warn' : '';
    return card(`plan ${e.id}`, dateTile(e.start, tone), String(e.title ?? ''), detail(e), pill(tone, e.kind === 'race' && icon('medal'), when(e.daysLeft)), (Object.hasOwn(LINES, e.kind) ? LINES[e.kind](e, s) : []));
  });
  if (fitness.length) cards.push(card('plan workouts', tile('fitness', 'green'), 'Your workouts', 'Last 7 days, from your fitness app', pill('info', 'This week'), fitness));
  return page('Plan ahead', 'Week', 'Trips, guests, birthdays and workouts, and how each one changed your cart.',
    hero(div('eyebrow', 'Next 30 days'),
      stats([['calendar', 'Plans', String(events.length)], ['gift', 'Gift budget', money(budget)], ['bag', 'Changed', plural(changed, 'item')]]),
      el('p', {}, next ? `Next up: ${next.title ?? 'a plan'}, ${longDay(next.start)}.` : 'Nothing on your calendar yet. I’ll shop around your plans as they come up.')),
    events.length ? calendar(events, today) : null,
    section(events.length ? `${plural(events.length, 'plan')} ahead` : 'Your week'),
    cards.length ? div('stack', ...cards) : div('card empty', 'Nothing planned in the next 30 days. Add plans to your calendar and I’ll shop around them.'),
  ).filter(Boolean);
}
