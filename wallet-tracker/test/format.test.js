import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBuy } from '../src/format.js';

const buy = { side: 'buy', chain: 'solana', wallet: 'W', name: 'siris', token: 'T', amount: 1000, spent: { amount: 1, symbol: 'SOL' }, sig: 's' };
const head = (mcap, b = buy) => formatBuy(b, { symbol: 'X', mcap }, { spentUsd: 50, buyers: ['siris'], nth: 1 }).split('\n')[0];

test('market-cap titles on buys', () => {
  assert.match(head(12_000), /SUB \$20K/);
  assert.match(head(35_000), /SUB \$50K/);
  assert.match(head(99_000), /SUB \$100K/);
  assert.doesNotMatch(head(250_000), /SUB/);
  assert.doesNotMatch(head(null), /SUB/);
});

test('no market-cap title on sells', () => {
  assert.doesNotMatch(head(12_000, { ...buy, side: 'sell', soldPct: 50 }), /SUB/);
});
