import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { daysLeft, parsePantry, pantryNeeds } from '../src/domain/pantry.ts';
import type { PantryItem } from '../src/domain/schemas.ts';

const PERISHABLE = new Set(['toned_milk', 'curd', 'paneer', 'banana', 'tomato', 'spinach', 'whole_wheat_bread']);
const isPerishable = (id: string): boolean => PERISHABLE.has(id);

const sample = (): PantryItem[] =>
  parsePantry(JSON.parse(readFileSync(new URL('../data/week/pantry.json', import.meta.url), 'utf8')));

const item = (over: Partial<PantryItem>): PantryItem => ({
  ingredientId: 'rice',
  qty: 0,
  unit: 'g',
  dailyUse: 1,
  coverDays: 7,
  ...over,
});

test('the shipped pantry sample yields nine restock needs, most urgent first', () => {
  const needs = pantryNeeds(sample(), isPerishable);
  assert.equal(needs.length, 9);
  assert.equal(needs[0].item, 'rolled_oats');
  assert.equal(needs[0].reason, 'runs out in 1.33 days; restocking to cover 7 days');
});

test('stock equal to the cover window yields no need', () => {
  assert.deepEqual(pantryNeeds([item({ qty: 7, dailyUse: 1 })], isPerishable), []);
});

test('an item with zero daily use yields no need and never runs out', () => {
  const unused = item({ qty: 500, dailyUse: 0 });
  assert.deepEqual(pantryNeeds([unused], isPerishable), []);
  assert.equal(daysLeft(unused), Infinity);
});

test('a fractional shortfall is rounded up to a whole unit', () => {
  const [need] = pantryNeeds([item({ ingredientId: 'eggs', qty: 6.5, unit: 'pc', dailyUse: 1 })], isPerishable);
  assert.equal(need.qty, 1);
  assert.equal(need.unit, 'pc');
});

test('the perishable flag comes from the lookup', () => {
  const pantry = [item({ ingredientId: 'curd', qty: 1, unit: 'g', dailyUse: 10 })];
  assert.equal(pantryNeeds(pantry, (id) => id === 'curd')[0].perishable, true);
  assert.equal(pantryNeeds(pantry, () => false)[0].perishable, false);
});

test('a negative quantity or an unknown unit makes the pantry parse throw', () => {
  const row = { ingredientId: 'rice', qty: 100, unit: 'g', dailyUse: 5, coverDays: 7 };
  assert.throws(() => parsePantry([{ ...row, qty: -1 }]), /qty/);
  assert.throws(() => parsePantry([{ ...row, unit: 'cup' }]), /unit/);
});

test('pantryNeeds leaves its input unchanged', () => {
  const pantry = sample();
  const before = JSON.stringify(pantry);
  pantryNeeds(pantry, isPerishable);
  assert.equal(JSON.stringify(pantry), before);
});
