import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPeople } from '../src/people.js';
import { computeTier } from '../src/tier.js';

test('one person key per trader across wallet labels', () => {
  const k = createPeople('zed new=zed, Trader_x PF=trader y');
  assert.equal(k('Alice PF'), 'alice');
  assert.equal(k('alice 1'), 'alice');
  assert.equal(k('alice 2'), 'alice');
  assert.equal(k('Bob FOMO SOL (linked)'), 'bob');
  assert.equal(k('Carl alt fomo 2'), 'carl');
  assert.equal(k('The trader #1'), 'the trader');
  assert.equal(k('Dan100x #2'), 'dan100x');
  assert.equal(k('maybe xy 1 (some circle)'), 'maybe xy');
  assert.equal(k('eve'), 'eve');
  assert.equal(k('PF'), 'pf');
  assert.equal(k('zed new'), 'zed');
  assert.equal(k('Trader_x PF'), 'trader y');
});

test('a 2nd wallet within the bundle window does not make a tier', () => {
  const t0 = 1_000_000;
  const h = new Map([['a', { name: 'A', first: t0 }], ['b', { name: 'B', first: t0 + 6000 }]]);
  assert.equal(computeTier(h, 'b', t0 + 6000, { bundleMs: 20_000 }), null);
  const h2 = new Map([['a', { name: 'A', first: t0 }], ['b', { name: 'B', first: t0 + 5 * 60_000 }]]);
  assert.equal(computeTier(h2, 'b', t0 + 5 * 60_000, { bundleMs: 20_000 })?.level, 'A');
});
