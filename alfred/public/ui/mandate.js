// The mandate card, on Home and at the Sunday review, phone and desktop alike: what Alfred may buy on his
// own, how much of its budget is used and left, and Sign or Revoke. The server decides; this only shows it.
import { el } from './api.js';
import { money } from './format.js';
import { raised } from './kit.js';
import { chip, div, span } from './mobile-kit.js';

const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '');
const until = (iso) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
const BY = { user: 'you', demo_standin: 'the demo stand-in (demo_standin)', kill_switch: 'the kill switch' };
/** What the default mandate covers, in words; the server's own terms once one is signed. */
const terms = (r) => `${list(r.categories)}. Your usual brands only, at most ${Math.round(r.maxDrift * 100)}% over the price you usually pay, up to ${money(r.perOrder)} an order.`;
const DEFAULT = { categories: ['dairy', 'eggs', 'bread', 'oats', 'fruit'], maxDrift: 0.1, perOrder: 600, budget: 1500 };

export function mandateCard(ctx) {
  const view = ctx.data?.mandate;
  if (!view) return [];
  const m = view.mandate;
  const live = view.active && m?.status === 'active';
  const sign = (label) => {
    const b = raised('mandate sign', 'green', ctx.signMandate, ctx.busy ? 'Working…' : ctx.killed ? 'Turn Alfred on to sign' : label);
    b.disabled = ctx.busy || ctx.killed;
    return b;
  };
  if (live) {
    const revoke = raised('mandate revoke', '', ctx.revokeMandate, 'Revoke');
    revoke.disabled = ctx.busy;
    return [div('card mandate',
      div('between', el('strong', {}, 'Auto-buy mandate'), chip('ok', 'Signed')),
      el('p', { className: 'said' }, `I buy these on my own, no tap: ${terms(m.rules)} Anything else asks you.`),
      div('between', span('sub', `${money(m.used)} of ${money(m.rules.budget)} used`), el('b', { className: 'num' }, `${money(m.left)} left`)),
      span('sub', `Until ${until(m.to)} · signed by ${BY[m.signedBy] ?? m.signedBy}`),
      revoke)];
  }
  const head = !m ? 'Auto-buy your staples this week?' : m.status === 'revoked' ? `Mandate revoked by ${BY[m.revokedBy] ?? m.revokedBy}` : 'Your mandate has ended';
  const said = !m ? `Sign once and I buy ${terms(DEFAULT)} Up to ${money(DEFAULT.budget)} over 7 days. Anything else still asks you.`
    : 'Nothing is bought on my own until you sign again. Turning Alfred back on does not restore it.';
  return [div('card mandate',
    div('between', el('strong', {}, head), chip(m ? 'warn' : '', m ? 'Sign again' : 'Not signed')),
    el('p', { className: 'said' }, said),
    sign(m ? 'Sign again for 7 days' : 'Sign mandate for 7 days'))];
}
