import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inr, inrPer } from '../src/core/util.ts';

test('reason text shows unit prices to the paisa and budgets with separators', () => {
  assert.equal(inrPer(7.583333333333333, 'pc'), '₹7.58/pc');
  assert.equal(inrPer(2.211, 'g'), '₹2.21/g');
  assert.equal(inrPer(1245.5, 'kg'), '₹1,246/kg');
  assert.equal(inr(3000), '₹3,000');
});
