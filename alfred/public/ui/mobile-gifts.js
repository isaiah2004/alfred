// Gifts: birthdays and occasions coming up, their budgets, and the gifts Alfred found for each.
import { el } from './api.js';
import { money, plural, storeName } from './format.js';
import { dateTile, div, hero, icon, pill, raised, section, span, stats, tile } from './kit.js';
import { resultFor, standing } from './mobile-model.js';

const go = (hash) => () => { location.hash = hash; };
const when = (n) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `${n} days`);

/** Every gift decision in the Sunday session and the recent top-ups, with where it stands. */
function picks(ctx) {
  const sessions = [ctx.data.week, ...(ctx.data.recentMidweek ?? [])].filter(Boolean);
  return sessions.flatMap((s) => s.decisions.flatMap((d) => {
    const need = s.needs.find((n) => n.id === d.needId);
    if (need?.source !== 'gift' || d.kind !== 'taste') return [];
    const o = d.options.find((x) => x.id === d.chosenId);
    const cart = s.carts.find((c) => c.lines.some((l) => l.needId === need.id));
    const r = cart && resultFor(s, cart.storeId);
    const open = standing(s).open;
    let state = ['info', 'My suggestion', 'Check my pick before you approve.'];
    if (!o) state = ['warn', 'Waiting for your pick', `I found ${plural(d.options.length, 'option')} within ${money(need.maxPrice ?? 0)}. Pick one and I’ll order it.`];
    else if (r?.status === 'submitted') state = ['ok', 'Ordered', `Ordered at ${storeName(cart.storeId)}. It arrives before the day.`];
    else if (r?.status === 'handed_off') state = ['warn', 'Ready to pay', `It’s in your ${storeName(cart.storeId)} cart. Pay there to place it.`];
    else if (!cart) state = ['warn', 'Left out', 'I left it out to fit your budget. Pick again if you still want it.'];
    else if (d.status === 'answered') state = ['ok', 'You picked this', open ? 'It’s ordered when you approve your week.' : 'Saved with your week.'];
    return [{ s, d, need, o, state, needsYou: open && (!o || d.status !== 'answered') }];
  }));
}

/** "Meera's birthday" from the need's reason, which reads "Meera's birthday on Wed 9 Dec; budget ₹3,000". */
const occasionOf = (need) => need.reason.split(' on ')[0];

function pickCard({ need, o, d, state: [tone, label, line] }) {
  return div('card gift', div('row', tile('gift', o ? 'green' : ''),
    div('grow', el('strong', {}, o?.label ?? 'Pick a gift'), el('small', {}, `For ${occasionOf(need)} · ${plural(d.options.length, 'option')} in budget`)),
    div('end', o?.price !== undefined && el('b', { className: 'price num' }, money(o.price)), pill(tone, tone === 'ok' && icon('check'), label))),
  el('p', { className: 'sub' }, line));
}

function occasionCard(e, found) {
  const tone = e.daysLeft <= 7 ? 'warn' : '';
  const pick = found.find((p) => p.need.id === `need_gift_${e.personId}_${e.start.slice(0, 10)}`);
  const note = pick ? pick.state[1] : 'I’ll look for gifts in your Sunday session';
  return div('card row occasion', dateTile(e.start, tone),
    div('grow', el('strong', {}, String(e.title ?? '')), el('small', {}, e.budget ? `Gift budget ${money(e.budget)} · ${note}` : note)),
    pill(tone, when(e.daysLeft)));
}

function summary(occasions, found) {
  const waiting = found.filter((p) => p.needsYou).length;
  const budget = occasions.reduce((t, e) => t + (e.budget ?? 0), 0);
  const title = waiting ? `${plural(waiting, 'gift')} ${waiting === 1 ? 'needs' : 'need'} you` : found.length ? 'Your gifts are sorted' : 'No gifts to buy yet';
  return hero(div('eyebrow', 'Alfred noticed · Gifts'), el('h2', {}, title),
    el('p', {}, waiting ? 'I found options within each budget. You choose; I never pick a gift for you.' : 'I watch the calendar and find gifts that arrive in time, within budget.'),
    stats([['cake', 'Occasions', String(occasions.length)], ['wallet', 'Budget', money(budget)], ['gift', 'Picked', `${found.filter((p) => p.o).length} of ${found.length}`]]),
    waiting > 0 && div('actions', raised('pick gift', 'green', go('session'), icon('gift'), 'Pick a gift')));
}

export function giftsView(ctx) {
  const back = el('a', { href: '#today', className: 'back' }, icon('back'));
  back.setAttribute('aria-label', 'Back to Home');
  back.dataset.key = 'back';
  const occasions = (Array.isArray(ctx.upcoming?.events) ? ctx.upcoming.events : [])
    .filter((e) => e?.kind === 'occasion' && typeof e.start === 'string' && Number.isFinite(e.daysLeft));
  const found = picks(ctx);
  return [div('head', back, div('', span('sub', 'For the people you love'), el('h2', {}, 'Gifts'))),
    summary(occasions, found),
    section('Coming up'),
    occasions.length ? div('stack', ...occasions.map((e) => occasionCard(e, found))) : div('card empty', 'No birthdays or occasions in the next 30 days.'),
    section('Gift picks', found.some((p) => p.needsYou) && '#session', 'Review'),
    found.length ? div('stack', ...found.map(pickCard)) : div('card empty', 'No gift picks yet. When a birthday is close, I find options and ask you here.')];
}
