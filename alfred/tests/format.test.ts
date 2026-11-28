import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inr, inrExact, inrPer } from '../src/core/util.ts';

test('reason text shows prices to the paisa and budgets with separators', () => {
  assert.equal(inrPer(7.583333333333333, 'pc'), '₹7.58/pc');
  assert.equal(inrPer(2.211, 'g'), '₹2.21/g');
  assert.equal(inrPer(1245.5, 'kg'), '₹1,245.50/kg');
  assert.equal(inrPer(245, 'kg'), '₹245/kg');
  assert.equal(inr(3000), '₹3,000');
  // Never rounded to the rupee, so a price over a target never reads as equal to it.
  assert.deepEqual([inrExact(1000.4), inrExact(1000), inrExact(45.5), inrExact(99.996), inrExact(100.5)],
    ['₹1,000.40', '₹1,000', '₹45.50', '₹100', '₹100.50']);
});
