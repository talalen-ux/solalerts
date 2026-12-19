import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare } from '../research/sleuth.mjs';

// Signature lists newest-first, like getSignaturesForAddress.
const list = (pts, tag) => pts.map(([slot, sig]) => ({ slot, blockTime: 1_700_000_000 + Math.floor(slot * 0.4), signature: sig || `${tag}${slot}` })).reverse();

test('bundle wallets acting in the same blocks are the same operator', () => {
  const slots = Array.from({ length: 60 }, (_, i) => 1000 + i * 500);
  const a = list(slots.map((s) => [s]), 'a');
  const b = list(slots.map((s) => [s + 1]), 'b');
  const c = compare(a, b);
  assert.equal(c.verdict, 'SAME OPERATOR');
  assert.ok(c.lift > 20);
});

test('wallets with unrelated timing are unrelated, one shared tx is only weak', () => {
  const a = list(Array.from({ length: 60 }, (_, i) => [1000 + i * 500]), 'a');
  const b = list(Array.from({ length: 60 }, (_, i) => [1250 + i * 500]), 'b');
  assert.equal(compare(a, b).verdict, 'unrelated');
  b[10].signature = a[10].signature = 'SHARED';
  b[10].slot = a[10].slot;
  assert.match(compare(a, b).verdict, /^weak/);
});

test('no time overlap is reported, not guessed', () => {
  const a = list(Array.from({ length: 10 }, (_, i) => [1000 + i]), 'a');
  const b = list(Array.from({ length: 10 }, (_, i) => [900_000 + i]), 'b');
  assert.equal(compare(a, b).overlap, false);
});
