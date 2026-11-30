// Talk to Alfred: a spoken or typed line becomes one of the taps the pages already make.
// Each action is sent to the dashboard's own routes, with the page's token, so the guard, approvals,
// caps and mandate rules gate it exactly as they gate a tap. Voice grants nothing a tap can't do.
import type { Bus } from '../core/bus.ts';

export type Intent =
  | { kind: 'review' | 'approve' | 'plan' | 'summary' | 'yes' | 'no' | 'help' }
  | { kind: 'pick' | 'choose'; n: number }
  | { kind: 'deal'; approve: boolean }
  | { kind: 'card'; act: 'remind' | 'skip'; ref: string }
  | { kind: 'power'; on: boolean };
export interface Reply { said: string; did?: string; needs?: string }
export type Call = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<{ status: number; body: any }>;

const WORDS: Record<string, number> = { one: 1, first: 1, two: 2, second: 2, to: 2, too: 2, three: 3, third: 3, four: 4, fourth: 4, for: 4, five: 5, fifth: 5 };
const num = (s: string) => (/^\d+$/.test(s) ? Number(s) : WORDS[s]);
const NUM = '(\\d+|one|first|two|second|to|too|three|third|four|fourth|for|five|fifth)';

export const HELP = 'You can say: review my week, approve all, pick option 2, approve the deal, skip the deal, plan the anniversary, choose plan 1, remind me about card 1, not for me card 2, switch Alfred off, switch Alfred on, or what did you do this week.';

/** The deterministic keyless parser: a fixed list of phrasings, nothing else. */
export function parse(text: string): Intent {
  const t = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  let m: RegExpExecArray | null;
  if (/^(yes|yeah|yep|confirm|do it|go ahead)( please)?$/.test(t)) return { kind: 'yes' };
  if (/^(no|nope|cancel|stop|never mind)$/.test(t)) return { kind: 'no' };
  if ((m = new RegExp(`\\b(?:pick|choose|take) option ${NUM}\\b`).exec(t)) || (m = new RegExp(`\\boption ${NUM}\\b`).exec(t))) return { kind: 'pick', n: num(m[1]!)! };
  if ((m = new RegExp(`\\b(?:choose|pick|go with) plan ${NUM}\\b`).exec(t))) return { kind: 'choose', n: num(m[1]!)! };
  if (/\bplan (?:the |my |our )?(?:anniversary|birthday|occasion)\b/.test(t)) return { kind: 'plan' };
  if (/\b(?:skip|ignore|pass on) (?:the |that )?(?:pending )?deal\b/.test(t)) return { kind: 'deal', approve: false };
  if (/\b(?:approve|buy|take) (?:the |that )?(?:pending )?deal\b/.test(t)) return { kind: 'deal', approve: true };
  if (/\bapprove (?:all|everything|the week|my week)\b/.test(t)) return { kind: 'approve' };
  if ((m = /\bnot for me\b(?: (?:on |about )?(?:the )?(?:card )?(.+))?/.exec(t))) return { kind: 'card', act: 'skip', ref: (m[1] ?? '').replace(/^card /, '') };
  if ((m = /\bremind me\b(?: (?:about |of |on )?(?:the )?(?:card )?(.+))?/.exec(t))) return { kind: 'card', act: 'remind', ref: (m[1] ?? '').replace(/^card /, '') };
  if (/\b(?:switch|turn) (?:alfred |him |yourself )?off\b|\b(?:switch|turn) off\b|\bstop everything\b/.test(t)) return { kind: 'power', on: false };
  if (/\b(?:switch|turn) (?:alfred |him |yourself )?on\b|\b(?:switch|turn) on\b|\bresume\b/.test(t)) return { kind: 'power', on: true };
  if (/\bwhat did you do\b|\bwhat have you done\b|\bsummary\b/.test(t)) return { kind: 'summary' };
  if (/\breview\b.*\bweek\b|\bmy week\b|\bwhat s in my cart\b/.test(t)) return { kind: 'review' };
  return { kind: 'help' };
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const total = (s: any) => (s?.carts ?? []).reduce((a: number, c: any) => a + (c.total ?? 0), 0);
const open = (s: any) => s && ['ready', 'approved', 'needs_reapproval', 'partial'].includes(s.status) ? s : undefined;
const choices = (s: any) => (s?.decisions ?? []).filter((d: any) => d.kind === 'taste' && d.status === 'pending');
const waiting = (s: any) => choices(s)[0];
const topic = (d: any) => String(d.topic ?? '').replace(/_/g, ' ');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const CONFIRM_MS = 60_000;

/** One voice session per dashboard: a spend or a switch-off waits here for "yes", for a minute at most. */
export function createVoice(o: { call: Call; bus: Bus; now?: () => number }) {
  const now = o.now ?? Date.now;
  let pending: { what: string; run: () => Promise<Reply>; until: number } | undefined;
  const failed = (r: { status: number; body: any }, what: string): Reply | undefined =>
    r.status >= 400 ? { said: `I couldn’t ${what}: ${String(r.body?.error ?? `error ${r.status}`)}.` } : undefined;
  const ask = (what: string, run: () => Promise<Reply>, said: string): Reply => {
    pending = { what, run, until: now() + CONFIRM_MS };
    return { said: `${said} Say yes to confirm.`, needs: 'yes' };
  };

  async function act(i: Intent): Promise<Reply> {
    if (i.kind === 'yes') {
      const p = pending; pending = undefined;
      if (!p || p.until < now()) return { said: 'There’s nothing waiting for a yes.' };
      return p.run();
    }
    pending = undefined; // any other line cancels a question left open
    if (i.kind === 'no') return { said: 'Okay, I won’t.' };
    if (i.kind === 'help') return { said: HELP };
    if (i.kind === 'power') {
      if (i.on) { const r = await o.call('POST', '/api/kill/clear'); return failed(r, 'switch on') ?? { said: 'I’m back on.', did: 'switched Alfred on' }; }
      return ask('off', async () => { const r = await o.call('POST', '/api/kill'); return failed(r, 'switch off') ?? { said: 'I’m off. I won’t order anything until you switch me back on.', did: 'switched Alfred off' }; }, 'Switch me off?');
    }
    if (i.kind === 'summary') {
      const [st, se] = await Promise.all([o.call('GET', '/api/status'), o.call('GET', '/api/session')]);
      const runs = (st.body?.runs ?? []).length; const week = se.body?.week ?? se.body?.session;
      const placed = (week?.results ?? []).filter((r: any) => r.status === 'submitted').length;
      const saved = se.body?.timeSaved?.minutes;
      return { said: `This week I ran ${plural(runs, 'job')}${st.body?.weekSpend ? ` and you spent ${rupees(st.body.weekSpend)}` : ''}. ${week ? `Your week’s carts are ${week.status}${placed ? `, with ${plural(placed, 'order')} placed` : ''}.` : 'No week is planned yet.'}${typeof saved === 'number' ? ` That saved you about ${plural(Math.round(saved), 'minute')}.` : ''}${st.body?.killAll ? ' I’m switched off right now.' : ''}` };
    }
    if (i.kind === 'review' || i.kind === 'approve' || i.kind === 'pick' || i.kind === 'deal') {
      const se = (await o.call('GET', '/api/session')).body ?? {};
      if (i.kind === 'deal') {
        const deal = (se.midweek ?? [])[0];
        if (!deal) return { said: 'There’s no deal waiting for you.' };
        if (!i.approve) return { said: 'There’s no skip button for a deal yet. If you don’t approve it, it expires on its own and nothing is bought.' };
        return ask('deal', async () => { const r = await o.call('POST', `/api/session/${encodeURIComponent(deal.id)}/approve`, { comboHash: deal.comboHash }); return failed(r, 'approve the deal') ?? { said: `Done. ${String(r.body?.session?.status ?? 'sent')}.`, did: `approved the deal for ${rupees(total(deal))}` }; }, `Approve the deal for ${rupees(total(deal))}?`);
      }
      const week = open(se.week ?? se.session);
      if (!week) return { said: 'There’s no week waiting for you to approve.' };
      const d = waiting(week);
      if (i.kind === 'review') {
        const stores = week.carts.filter((c: any) => c.lines.length).length;
        return { said: `Your week is ${rupees(total(week))} across ${plural(stores, 'store')}.${d ? ` ${choices(week).length === 1 ? 'One choice is open' : `${choices(week).length} choices are open, one at a time. First`}, ${topic(d)}: ${d.options.map((x: any, k: number) => `option ${k + 1}, ${x.label}`).join('; ')}.` : ' Nothing needs a choice. Say approve all to order.'}` };
      }
      if (i.kind === 'pick') {
        if (!d) return { said: 'There’s no choice waiting.' };
        const opt = d.options[i.n - 1];
        if (!opt) return { said: `There are only ${plural(d.options.length, 'option')} for ${topic(d)}.` };
        const r = await o.call('POST', `/api/session/${encodeURIComponent(week.id)}/pick`, { decisionId: d.id, optionId: opt.id });
        const fresh = (await o.call('GET', '/api/session')).body ?? {}; const next = choices(fresh.week ?? fresh.session).length;
        return failed(r, 'pick that') ?? { said: `Picked ${opt.label} for ${topic(d)}.${next ? ` ${plural(next, 'choice')} left. Say review my week for the next one.` : ' That’s every choice. Say approve all to order.'}`, did: `picked option ${i.n}` };
      }
      return ask('approve', async () => { const r = await o.call('POST', `/api/session/${encodeURIComponent(week.id)}/approve`, { comboHash: week.comboHash }); if (r.status >= 400 && /needs your pick/.test(String(r.body?.error))) return { said: `I couldn’t approve yet: ${plural(choices(week).length, 'choice')} still need your pick. Say review my week to hear the next one.` };
        return failed(r, 'approve') ?? { said: `Done. Your week is ${String(r.body?.session?.status ?? 'sent')}.`, did: `approved the week for ${rupees(total(week))}` }; }, `Approve your week for ${rupees(total(week))}?`);
    }
    if (i.kind === 'plan' || i.kind === 'choose') {
      const occ = (await o.call('GET', '/api/occasion')).body?.occasion;
      if (!occ) return { said: 'There’s no occasion coming up.' };
      if (i.kind === 'plan') return ask('plan', async () => { const r = await o.call('POST', '/api/occasion/plan'); return failed(r, 'plan it') ?? { said: 'I’m planning it now. Ask me to review in a moment.', did: 'started the occasion plan' }; }, 'Planning uses a paid model call.');
      if (i.kind !== 'choose') return { said: HELP };
      const plan = occ.plans?.[i.n - 1];
      if (!plan) return { said: occ.plans?.length ? `There are only ${plural(occ.plans.length, 'plan')}.` : 'There are no plans yet. Say plan the anniversary first.' };
      const r = await o.call('POST', '/api/occasion/choose', { plan: i.n - 1 });
      return failed(r, 'choose that plan') ?? { said: `Going with plan ${i.n}, ${String(plan.theme ?? '')}. I’ll put its cart up for your approval.`, did: `chose plan ${i.n}` };
    }
    if (i.kind !== 'card') return { said: HELP };
    // Front page cards: by number, or by a word of the title.
    const cards: any[] = (await o.call('GET', '/api/frontpage')).body?.cards ?? [];
    const n = num(i.ref.split(' ')[0] ?? '');
    const card = n ? cards[n - 1] : cards.find((c) => i.ref && i.ref.split(' ').some((w: string) => w.length > 2 && c.title.toLowerCase().includes(w)));
    if (!card) return { said: cards.length ? `Which card? Say a number from 1 to ${cards.length}, or a word from its title.` : 'There are no cards on your front page.' };
    const r = await o.call('POST', `/api/frontpage/${i.act}`, { key: card.key });
    return failed(r, 'mark that card') ?? { said: i.act === 'remind' ? `I’ll remind you about ${card.title}.` : `Okay, ${card.title} is gone.`, did: `${i.act === 'remind' ? 'reminded' : 'hid'} ${card.title}` };
  }

  return async (text: string): Promise<Reply> => {
    const intent = parse(text);
    const reply = await act(intent);
    o.bus.publish('voice_command', { intent: intent.kind, ...(reply.did && { did: reply.did }), ...(reply.needs && { needs: reply.needs }) });
    return reply;
  };
}
