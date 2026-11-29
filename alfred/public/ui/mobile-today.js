// Today: the greeting, the navy hero with what Alfred needs, what is coming up and fresh finds.
import { el } from './api.js';
import { money, plural, storeName, words } from './format.js';
import { dateTile, div, hero, icon, pill, raised, ring, section, span, stats, tile } from './kit.js';
import { sum } from './mobile-kit.js';
import { lineFor, standing } from './mobile-model.js';
import { midweekCards } from './mobile-midweek.js';

const go = (hash) => () => { location.hash = hash; };
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const labelled = (node, text) => { node.setAttribute('aria-label', text); return node; };

/** What a pick is about, in words: "the gift for Meera's birthday", "rolled oats". */
function about(s, d) {
  const need = (s.needs ?? []).find((n) => n.id === d.needId);
  return need?.source === 'gift' ? `the gift for ${need.reason.split(' on ')[0]}` : words(d.topic);
}

function waiting(s, now) {
  if (now.blocked.length) {
    const named = now.blocked.slice(0, 2).map((d) => about(s, d)).join(' and ');
    return `I’m waiting for your pick on ${named}. Everything else is lined up, and nothing is ordered until you approve.`;
  }
  return `I’ve lined up ${plural(now.filled.flatMap((c) => c.lines).length, 'item')} for your week. Check my picks, then approve. Nothing is ordered until you do.`;
}

function weekHero(ctx) {
  const s = ctx.data.week;
  if (ctx.killed) {
    return hero(div('hero-top', div('', div('eyebrow', 'Alfred is off'), el('h2', {}, 'Alfred is resting')), ring(0, icon('power'))),
      el('p', {}, 'He won’t check prices or order anything until you turn him back on.'),
      div('actions', raised('resume', 'green', ctx.resume, icon('power'), 'Turn Alfred on')));
  }
  if (!s) {
    return hero(div('eyebrow', 'Alfred noticed · Sunday session'), el('h2', {}, 'Your week is on its way'),
      el('p', {}, 'I’m putting your Sunday session together. It shows up here when it’s ready.'));
  }
  const now = standing(s);
  const saved = `${Math.round(s.minutesSaved)} min`;
  if (now.finished) {
    const orders = s.results.filter((r) => r.status === 'submitted' || r.status === 'handed_off').length;
    return hero(
      div('hero-top', div('', div('eyebrow', 'Alfred finished · Sunday session'), el('h2', {}, now.title)), ring(1, icon('check'))),
      el('p', {}, `${plural(orders, 'order')} for ${money(sum(s.carts))}. That’s about ${saved} of shopping you didn’t have to do.`),
      stats([['bag', 'Orders', String(orders)], ['wallet', 'Spent', money(sum(s.carts))], ['clock', 'Saved', saved]]),
      div('actions', raised('did', 'white', go('activity'), icon('list'), 'See what Alfred did')));
  }
  const total = s.decisions.length || 1;
  const ready = (total - now.blocked.length) / total;
  return hero(
    div('hero-top', div('', div('eyebrow', 'Alfred noticed · Sunday session'), el('h2', {}, now.title)), ring(ready, `${Math.round(ready * 100)}%`, 'READY')),
    el('p', {}, waiting(s, now)),
    stats([['wallet', 'Total', money(sum(now.filled))], ['store', now.filled.length === 1 ? 'Store' : 'Stores', String(now.filled.length)], ['clock', 'Time saved', saved]]),
    div('actions', raised('review', 'green', go('session'), icon('list'), 'Review your week'),
      labelled(raised('did', 'glass', go('activity'), icon('spark')), 'What Alfred did')));
}

const when = (n) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `${n} days`);

function detail(e) {
  if (e.kind === 'occasion') return e.budget ? `Gift budget ${money(e.budget)}` : 'Gift to find';
  if (e.kind === 'guests') return e.guests ? `${plural(e.guests, 'guest')} coming` : 'Guests coming';
  const days = Math.round((Date.parse(e.end) - Date.parse(e.start)) / 86_400_000) + 1;
  return Number.isFinite(days) && days > 0 ? `Away ${plural(days, 'day')}` : 'Away';
}

// One bad entry is skipped, so it never leaves Today stuck on Loading.
const usable = (e) => typeof e?.start === 'string' && !Number.isNaN(Date.parse(e.start)) && Number.isFinite(e.daysLeft);

function comingUp(all) {
  const events = Array.isArray(all) ? all.filter(usable) : [];
  if (!events.length) return [];
  return [section('Coming up', '#week', 'Week'),
    div('soon', ...events.map((e) => {
      const tone = e.daysLeft <= 7 ? 'warn' : '';
      const card = el('a', { href: '#week', className: 'card upcoming' }, dateTile(e.start, tone),
        div('grow', pill(tone, when(e.daysLeft)), el('h3', {}, String(e.title ?? '')), span('sub', detail(e))));
      card.dataset.key = `soon ${e.id}`;
      return card;
    }))];
}

/** Wishlist items Alfred found at or under their target this week, one card each. Radar shows them too. */
export function findRows(s, wishlist) {
  if (!s) return [];
  const targets = new Map((Array.isArray(wishlist) ? wishlist.filter(Boolean) : []).map((w) => [`need_wish_${w.id}`, w.targetPrice]));
  const finds = (s.decisions ?? []).flatMap((d) => {
    const need = (s.needs ?? []).find((n) => n.id === d.needId);
    const o = (d.options ?? []).find((x) => x.id === d.chosenId);
    const target = targets.get(d.needId);
    return need?.source === 'wishlist' && o?.price !== undefined && !(o.price > target) ? [{ need, o, target }] : [];
  });
  return finds.map(({ need, o, target }) => div('card find', tile('tag'),
    div('grow', el('strong', {}, `${capital(need.item)} · ${storeName(o.storeId ?? '')}`),
      span('sub', target ? `${money(o.price)}, under your ${money(target)} target.` : `Found at ${money(o.price)}.`),
      lineFor(s, need.id) ? pill('ok', icon('check'), 'In your cart') : pill('warn', 'Left out to fit your budget')),
    el('b', { className: 'price num' }, money(o.price))));
}

function freshFinds(s, wishlist) {
  if (!s) return [];
  const rows = findRows(s, wishlist);
  return [section('Fresh finds', '#radar', 'Open radar'),
    rows.length ? div('stack', ...rows) : div('card empty', 'Nothing under your targets yet. I’ll tell you when a price drops.')];
}

export function todayView(ctx) {
  const now = new Date(ctx.sim ?? Date.now());
  const hour = now.getHours();
  const you = labelled(el('a', { href: '#you', className: 'tile green grain me' }, icon('sliders')), 'You');
  const top = el('header', { className: 'greet' },
    div('grow', span('sub', now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })),
      el('h1', {}, hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening')), you);
  return [top, weekHero(ctx), ...midweekCards(ctx),
    ...comingUp(ctx.upcoming?.events), ...freshFinds(ctx.data.week, ctx.upcoming?.wishlist)];
}
