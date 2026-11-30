import test from 'node:test';
import assert from 'node:assert/strict';
import { planOccasion, type PlanWriter } from '../src/proc/occasionport.ts';

const body = { kind: 'anniversary', daysUntil: 12, budget: 3000, profile: { name: 'Kavya', likes: ['jasmine flowers'], dislikes: [], diet: 'vegetarian', notes: '' } };
const plan = (theme: string) => ({ theme, reason: 'She likes it.', split: { flowers: 1000, gift: 1500 }, items: [{ category: 'flowers', term: 'jasmine' }] });
const signal = new AbortController().signal;

function ledger() {
  const costs: number[] = [];
  return { costs, add: (_: string, usd: number) => void costs.push(usd) };
}

test('the planner refuses a run with no token budget or too small a one, before any call', async () => {
  let calls = 0;
  const writer: PlanWriter = async () => { calls++; return { output: {}, costUsd: 0, model: 'm', tokens: 0 }; };
  for (const tokens of [undefined, 100]) {
    await assert.rejects(planOccasion(writer, ledger().add, 'r1', tokens, body, signal, () => {}), { code: 'BUDGET_TOKENS' });
  }
  assert.equal(calls, 0);
});

test('a failed planner call is still costed, and its reservation stops a second call', async () => {
  const l = ledger();
  const writer: PlanWriter = Object.assign(async () => { throw new Error('schema mismatch'); }, { usdPerToken: 1e-6 });
  const r = await planOccasion(writer, l.add, 'r2', 1500, body, signal, () => {});
  assert.equal(r.source, 'keyless');
  assert.ok(l.costs[0]! > 0, 'the failed call recorded no cost');
  await assert.rejects(planOccasion(writer, l.add, 'r2', 1500, body, signal, () => {}), { code: 'BUDGET_TOKENS' });
});

test('valid plans come back typed; a split over the budget falls back to keyless', async () => {
  const reply = (output: unknown): PlanWriter => async () => ({ output, costUsd: 0.001, model: 'm', tokens: 500 });
  const ok = await planOccasion(reply({ plans: [plan('Kerala dinner'), plan('Jasmine and books')] }), ledger().add, 'r3', 4000, body, signal, () => {});
  assert.deepEqual([ok.source, ok.plans?.length], ['model', 2]);
  const over = { plans: [plan('a'), { ...plan('b'), split: { gift: 5000 } }] };
  assert.equal((await planOccasion(reply(over), ledger().add, 'r4', 4000, body, signal, () => {})).source, 'keyless');
  assert.equal((await planOccasion(undefined, ledger().add, 'r5', undefined, body, signal, () => {})).why, 'no_model');
});

test('the model answers with a list split, which becomes the record split; an unknown category still falls back', async () => {
  const reply = (output: unknown): PlanWriter => async () => ({ output, costUsd: 0.001, model: 'm', tokens: 500 });
  const wire = (theme: string, split: unknown) => ({ ...plan(theme), split });
  const listed = [{ category: 'flowers', amount: 1000 }, { category: 'gift', amount: 1500 }];
  const ok = await planOccasion(reply({ plans: [wire('Kerala dinner', listed), wire('Jasmine and books', listed)] }), ledger().add, 'r6', 4000, body, signal, () => {});
  assert.equal(ok.source, 'model');
  assert.deepEqual((ok.plans?.[0] as { split: unknown }).split, { flowers: 1000, gift: 1500 });
  const odd = { plans: [wire('a', listed), wire('b', [{ category: 'Kavya', amount: 3500 }])] };
  const bad = await planOccasion(reply(odd), ledger().add, 'r7', 4000, body, signal, () => {});
  assert.deepEqual([bad.source, bad.why], ['keyless', 'invalid_output']);
  // Duplicates are summed, and the sum is held to the budget.
  const twice = [{ category: 'flowers', amount: 3000 }, { category: 'flowers', amount: 3000 }];
  const over = await planOccasion(reply({ plans: [wire('a', listed), wire('b', twice)] }), ledger().add, 'r8', 4000, body, signal, () => {});
  assert.deepEqual([over.source, over.why], ['keyless', 'invalid_output']);
});

test('a long or punctuated term is normalised to what a store takes; one with no letters still falls back', async () => {
  const reply = (output: unknown): PlanWriter => async () => ({ output, costUsd: 0.001, model: 'm', tokens: 500 });
  const listed = [{ category: 'dinner_ingredients', amount: 2000 }];
  const withTerm = (term: string) => ({ theme: 'A Kerala dinner at home for the two of you', reason: 'She loves it.', split: listed, items: [{ category: 'dinner_ingredients', term }] });
  const long = await planOccasion(reply({ plans: [withTerm('Kerala-style vegetarian dinner ingredients'), withTerm('jasmine')] }), ledger().add, 'r9', 4000, body, signal, () => {});
  assert.equal(long.source, 'model');
  const p = long.plans![0] as { theme: string; items: Array<{ term: string }> };
  assert.equal(p.items[0]!.term, 'kerala style vegetarian dinner');
  assert.ok(p.theme.length <= 40 && !p.theme.endsWith(' '));
  const symbols = await planOccasion(reply({ plans: [withTerm('$$$ 123 !!!'), withTerm('jasmine')] }), ledger().add, 'r10', 4000, body, signal, () => {});
  assert.deepEqual([symbols.source, symbols.why], ['keyless', 'invalid_output']);
});
