import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSolanaTrade } from '../src/solana.js';

const VENOM = '8bWe7V8J5fyizory2irysXCSaDUg6ytcWwpvpe8iY1Yt'; // Venom PF
const MISSOR = '7YH3iKAfg5Ua4YE6UvaNwFtBugTcnRDDSAFAsmjiws18'; // A / Missor 2
const EVER = 'EEShV7J8psSovPyGH4eEcq2Hf2oYYhHCCwfLLatwETCH';
const DMR = '63hc4n3M1wjJCie9Ri1t78971Ky51uH3MBkr1dYBpump';
const load = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url)));
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);

test('v1 Jupiter USDC -> EVER buy', () => {
  const t = parseSolanaTrade(load('venom_ever_buy'), VENOM);
  assert.equal(t.side, 'buy');
  assert.equal(t.token, EVER);
  near(t.amount, 13468056, 1);
  assert.equal(t.spent.symbol, 'USDC');
  near(t.spent.amount, 232.7, 1);
});

test('EVER sold for USDC (full exit)', () => {
  const t = parseSolanaTrade(load('venom_ever_sell'), VENOM);
  assert.equal(t.side, 'sell');
  assert.equal(t.token, EVER);
  assert.equal(t.spent.symbol, 'USDC');
  near(t.spent.amount, 181.8, 0.1);
  near(t.soldPct, 100, 0.01);
});

test('DMR buy with USDC', () => {
  const t = parseSolanaTrade(load('missor_dmr_buy'), MISSOR);
  assert.equal(t.side, 'buy');
  assert.equal(t.token, DMR);
  near(t.amount, 5945977.56, 1);
  assert.equal(t.spent.symbol, 'USDC');
});

test('DMR sell', () => {
  const t = parseSolanaTrade(load('missor_dmr_sell'), MISSOR);
  assert.equal(t.side, 'sell');
  assert.equal(t.token, DMR);
  console.log('   DMR sell:', t.amount, '->', t.spent, 'sold%', t.soldPct);
});
