// Paid data calls (Treg market prices, Keenable recipe pages) in plain words: what came back and what it cost.
// Pure, no DOM. Read from the runner's tool_call and tool_result trace events.
import { usd } from './format.js';

const REFUSED = /^(POLICY_DENIED|CAP_EXCEEDED|NEEDS_APPROVAL)$/;

/** A Treg tool (`treg.*`) or the Keenable recipe read (`recipe.fetch`). */
export const isPaid = (tool) => typeof tool === 'string' && (tool.startsWith('treg.') || tool === 'recipe.fetch');
const isTreg = (tool) => String(tool).startsWith('treg.');

/** What a paid call came back with: ok, sample data, saved copy, no market check, refused, stopped or not read. */
export function paidOutcome(d) {
  const r = d?.result ?? {};
  if (d?.ok !== true) return d?.error?.code === 'ABORTED' ? 'stopped' : REFUSED.test(d?.error?.code ?? '') ? 'refused' : isTreg(d?.tool) ? 'no market check' : 'not read';
  if (!isTreg(d.tool)) return r.source === 'keenable' ? 'ok' : r.source === 'saved_copy' ? 'saved copy' : 'not read';
  if (!r.market || r.source === 'none') return 'no market check';
  return r.source === 'live' ? 'ok' : r.sample ? 'sample data' : 'saved copy';
}

/** What a paid call cost, as the gateway reported it: nothing when it failed before it was sent. */
export const callCost = (d) => (d?.ok === true && Number.isFinite(d.result?.costUsd) && d.result.costUsd > 0 ? d.result.costUsd : 0);

/** A paid call's tool_result as one row; `call` is its tool_call data, for the product it priced. */
export function paidSentence(d, call) {
  const outcome = paidOutcome(d);
  const tail = `: ${outcome}, cost ${usd(callCost(d))}.`;
  const state = /^(ok|sample data|saved copy)$/.test(outcome) ? 'done' : 'bad';
  if (!isTreg(d.tool)) return { text: `${state === 'done' ? 'I read' : 'I couldn’t read'} the recipe linked in your calendar through Keenable${tail}`, state };
  const what = typeof call?.args?.query === 'string' ? call.args.query.slice(0, 60) : 'a deal';
  return { text: `${state === 'done' ? 'I checked' : 'I couldn’t check'} online prices for ${what} through Treg${tail}`, state };
}

/** A tool call as a short name: "Instamart search", "Treg price check", "Keenable recipe read". */
export function callName(tool, stores = {}) {
  if (isTreg(tool)) return 'Treg price check';
  if (tool === 'recipe.fetch') return 'Keenable recipe read';
  const [store, what = ''] = String(tool).split('.');
  return `${stores[store] ?? store} ${what.replaceAll('_', ' ')}`.trim();
}

/** Events kept on screen past the client's window: every paid call and the verdict it led to. */
export const keepsPaid = (e) => (/^trace\.tool_(call|result)$/.test(e?.type) && isPaid(e.data?.tool))
  || (e?.type === 'trace.step' && /^(deal_vs_market|market_unchecked|injection_refused)$/.test(e.data?.title));
