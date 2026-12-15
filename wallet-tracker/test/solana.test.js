import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSolanaBuy } from '../src/solana.js';

const W = '8bWe7V8J5fyizory2irysXCSaDUg6ytcWwpvpe8iY1Yt'; // Venom PF
const EVER = 'EEShV7J8psSovPyGH4eEcq2Hf2oYYhHCCwfLLatwETCH';
const load = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url)));

test('v1 Jupiter USDC -> EVER buy is detected', () => {
  const b = parseSolanaBuy(load('venom_ever_buy'), W);
  assert.equal(b.token, EVER);
  assert.equal(Math.round(b.amount), 13468056);
  assert.equal(b.spent.symbol, 'USDC');
  assert.ok(b.spent.amount > 230 && b.spent.amount < 235);
});

test('selling EVER for USDC is not a buy', () => {
  assert.equal(parseSolanaBuy(load('venom_ever_sell'), W), null);
});
