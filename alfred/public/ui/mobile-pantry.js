// Pantry: what is at home, when each item runs out, and what Alfred restocks this week and why.
import { api, el } from './api.js';
import { day, plural } from './format.js';
import { div, hero, icon, pill, section, span, stats, tile } from './kit.js';
import { lineFor } from './mobile-model.js';

const DAY_MS = 86_400_000;
const IST_MS = 19_800_000;
const SOON_DAYS = 3;
let cache = null;
let nextAt = 0;
let backoff = 5_000;
let pending = null;

/** Draws `build(household)` now from the last copy (null until one arrives), and again in place when a fresh copy lands. */
export function withHousehold(build) {
  const box = div('household');
  const fill = () => box.replaceChildren(...build(cache, !pending && !cache));
  if (!pending && Date.now() >= nextAt) {
    // Fresh once a minute; after a failure, wait 5 s, then twice as long each time, up to a minute.
    pending = api.household().then((h) => { cache = h; backoff = 5_000; nextAt = Date.now() + 60_000; },
      () => { nextAt = Date.now() + backoff; backoff = Math.min(backoff * 2, 60_000); }).finally(() => { pending = null; });
  }
  fill();
  pending?.then(() => box.isConnected && fill());
  return box;
}

export const homeLink = () => el('a', { href: '#today', className: 'homelink' }, icon('back'), 'Home');
export const header = (kicker, title, line) => el('header', { className: 'page' }, span('sub', kicker), el('h1', {}, title), el('p', { className: 'lede' }, line));
export const today = (ctx) => new Date(new Date(ctx.sim ?? Date.now()).getTime() + IST_MS).toISOString().slice(0, 10);
export const empty = (text) => div('card empty', text);

const daysUntil = (iso, from) => Math.round((Date.parse(iso) - Date.parse(from)) / DAY_MS);
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

/** "Runs out Thursday", in words a person would use. */
function runsOut(item, from) {
  if (!item.runsOut) return 'You’re not using this up';
  const n = daysUntil(item.runsOut, from);
  if (n < 0 || item.qty === 0) return 'Already out';
  if (n > 30) return 'Lasts over a month';
  return `Runs out ${n === 0 ? 'today' : n === 1 ? 'tomorrow' : n < 7 ? weekday(item.runsOut) : `on ${day(item.runsOut)}`}`;
}

const amount = (qty, unit) => (unit === 'pc' ? `${qty} left` : qty >= 1000 ? `${qty / 1000} ${unit === 'g' ? 'kg' : 'L'} left` : `${qty} ${unit} left`);

/** Why a pantry item is in this week's cart, or why it is not. */
function restock(s, need, item, from) {
  const line = lineFor(s, need.id);
  const why = item ? runsOut(item, from) : 'Running low';
  const notes = s.adjustments.filter((a) => a.needId === need.id).map((a) => ({ away_pause_perishables: ' Less than usual while you’re away.', guests_scale_up: ' A little extra for your guests.' })[a.rule] ?? '');
  const text = line ? `${why}, so I added ${line.qty} × ${line.name}.${notes.join('')}` : `${why}.`;
  const waiting = s.decisions.some((d) => d.needId === need.id && d.status === 'pending');
  const trimmed = s.adjustments.some((a) => a.needId === need.id && a.rule === 'budget_trim');
  const tag = line ? pill('ok', icon('check'), 'In your cart') : waiting ? pill('pick', 'Waiting for your pick') : pill('warn', trimmed ? 'Left out to fit your budget' : 'Not found this week');
  return div('card find', tile('bag'), div('grow', el('strong', {}, item?.name ?? 'An item at home'), span('sub', text), tag));
}

function restocks(ctx, byId, from) {
  const s = ctx.data.week;
  if (!s) return [empty('Your Sunday session isn’t ready yet. What I restock shows up here when it is.')];
  const needs = s.needs.filter((n) => n.source === 'pantry');
  if (!needs.length) return [empty('Nothing needs restocking this week. Your kitchen lasts until next Sunday.')];
  return needs.map((n) => restock(s, n, byId.get(n.item), from));
}

function body(ctx, h, failed) {
  if (!h) return [empty(failed ? 'I can’t reach your pantry right now. I’ll try again in a minute.' : 'Checking your kitchen…')];
  if (!h.pantry.length) return [empty('Your pantry list is empty. Once it syncs, I’ll show what’s at home here.')];
  const from = today(ctx);
  const soon = h.pantry.filter((p) => p.runsOut && daysUntil(p.runsOut, from) <= SOON_DAYS);
  const restocking = (ctx.data.week?.needs ?? []).filter((n) => n.source === 'pantry').length;
  const named = soon.slice(0, 2).map((p) => p.name).join(' and ');
  return [
    hero(div('eyebrow', 'Alfred noticed · Pantry'), el('h2', {}, soon.length ? `${named}${soon.length > 2 ? ' and more' : ''} run${soon.length === 1 ? 's' : ''} out soon` : 'Your kitchen is stocked'),
      el('p', {}, restocking ? `I’m restocking ${plural(restocking, 'thing')} this week. Nothing is ordered until you approve.` : 'Nothing needs restocking yet. I check every day.'),
      stats([['bag', 'At home', String(h.pantry.length)], ['clock', 'Run out soon', String(soon.length)], ['store', 'Restocking', String(restocking)]])),
    section('Restocking this week', ctx.data.week && '#session', 'Review'),
    div('stack', ...restocks(ctx, new Map(h.pantry.map((p) => [p.id, p])), from)),
    section('At home'),
    div('card shelf', el('ul', {}, ...h.pantry.map((p) => el('li', {},
      div('grow', el('strong', {}, p.name), span('sub', `${runsOut(p, from)} · ${amount(p.qty, p.unit)}`)),
      soon.includes(p) && pill('warn', 'Soon'))))),
  ];
}

export const pantryView = (ctx) => [homeLink(), header('At home', 'Pantry', 'What’s in your kitchen, and when each thing runs out.'), withHousehold((h, failed) => body(ctx, h, failed))];
