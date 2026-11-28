import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedActions, fallbackAction, signalNeed, type Signal } from '../src/domain/checkin.ts';

// Monday 09:00 IST; the next Sunday session is 2026-12-06T03:30Z, six days away.
const NOW = '2026-11-30T03:30:00Z';
const deal = (id: string, endsAt: string): Signal =>
  ({ id, kind: 'deal_hit', at: NOW, urgent: true, data: { productId: 'D1', storeId: 'dealsmart', price: 2999, endsAt, wishId: 'shoes', query: 'running shoes' } });
const signal = (id: string, kind: Signal['kind'], data: unknown = {}): Signal => ({ id, kind, at: NOW, urgent: false, data });

test('wait_loses_value allows mid-week only for a deal ending before Sunday 09:00 IST', () => {
  assert.deepEqual(allowedActions(deal('a', '2026-12-06T03:29:59Z'), NOW), ['midweek', 'queue', 'note']);
  assert.deepEqual(allowedActions(deal('a', '2026-12-06T03:30:00Z'), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(deal('a', new Date(Date.parse(NOW) - 1000).toISOString()), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'deal_hit', { productId: 'D1', storeId: 'dealsmart', price: 1 }), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'deal_hit', { productId: 'D1' }), NOW), ['queue', 'note']);
});

test('wait_loses_value allows mid-week only when an item runs out before the days to Sunday', () => {
  assert.deepEqual(allowedActions(signal('a', 'runs_out_before_sunday', { ingredientId: 'milk', daysLeft: 5.9 }), NOW), ['midweek', 'queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'runs_out_before_sunday', { ingredientId: 'milk', daysLeft: 6 }), NOW), ['queue', 'note']);
  assert.deepEqual(allowedActions(signal('a', 'workload_spike'), NOW), ['queue', 'note']);
});

test('the keyless fallback buys mid-week if allowed, queues plan changes and notes the rest', () => {
  assert.equal(fallbackAction(deal('a', '2026-12-02T12:00:00Z'), ['midweek', 'queue', 'note']), 'midweek');
  assert.equal(fallbackAction(signal('a', 'calendar_changed'), ['queue', 'note']), 'queue');
  assert.equal(fallbackAction(signal('a', 'workload_spike'), ['queue', 'note']), 'queue');
  assert.equal(fallbackAction(deal('a', '2026-12-09T12:00:00Z'), ['queue', 'note']), 'note');
});

test('signalNeed turns a deal into its wishlist need and a run-out into one pack', () => {
  const d = signalNeed(deal('a', '2026-12-02T12:00:00Z'))!;
  assert.deepEqual([d.storeId, d.need.id, d.need.source, d.need.item, d.need.maxPrice], ['dealsmart', 'need_wish_shoes', 'wishlist', 'running shoes', 2999]);
  const r = signalNeed(signal('b', 'runs_out_before_sunday', { ingredientId: 'milk', daysLeft: 2 }))!;
  assert.deepEqual([r.storeId, r.need.id, r.need.qty], ['instamart', 'need_mid_milk', 1]);
  assert.equal(signalNeed(signal('c', 'calendar_changed', { added: [], removed: [], changed: [] })), undefined);
});
