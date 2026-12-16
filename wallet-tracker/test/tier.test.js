import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTier, parseNames } from '../src/tier.js';

const M = 60_000;
const h = (...rows) => new Map(rows.map(([k, mins]) => [k, { name: k, first: mins * M }]));
const opts = { top: parseNames('Tomj pf'), weak: parseNames('Venom PF') };

test('2nd wallet within 10 minutes is A-tier', () => {
  const t = computeTier(h(['siris', 0], ['cora 1', 4]), 'cora 1', 4 * M, opts);
  assert.equal(t.level, 'A');
  assert.equal(t.count, 2);
  assert.equal(t.firstName, 'siris');
  assert.equal(t.fastMs, 4 * M);
});

test('2nd wallet within 10 minutes with a top wallet is S-tier', () => {
  const t = computeTier(h(['tomj pf', 0], ['siris', 3]), 'siris', 3 * M, opts);
  assert.equal(t.level, 'S');
  assert.deepEqual(t.top, ['tomj pf']);
});

test('slow 2nd wallet is no tier; a 3rd wallet makes it A (S if within 1h)', () => {
  assert.equal(computeTier(h(['siris', 0], ['cora 1', 45]), 'cora 1', 45 * M, opts), null);
  assert.equal(computeTier(h(['siris', 0], ['cora 1', 45], ['wuzie', 50]), 'wuzie', 50 * M, opts).level, 'S');
  assert.equal(computeTier(h(['siris', 0], ['cora 1', 45], ['wuzie', 200]), 'wuzie', 200 * M, opts).level, 'A');
});

test('weak wallets never trigger or count', () => {
  assert.equal(computeTier(h(['siris', 0], ['venom pf', 2]), 'venom pf', 2 * M, opts), null);
  assert.equal(computeTier(h(['venom pf', 0], ['siris', 2]), 'siris', 2 * M, opts), null);
});

test('the first wallet buying again is not a new signal', () => {
  assert.equal(computeTier(h(['siris', 0], ['cora 1', 2]), 'siris', 2 * M, opts), null);
});
