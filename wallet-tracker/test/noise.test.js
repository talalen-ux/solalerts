import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noiseRules, muteReason } from '../src/noise.js';

const r = noiseRules({});
const buy = { side: 'buy', spentUsd: 200, repeat: { n: 1, firstUsd: 200 }, weak: false, people: 1, tier: null, mcap: 30_000 };

test('first buys alert; small, repeat, weak-solo and large-cap buys are muted', () => {
  assert.equal(muteReason(buy, r), null);
  assert.equal(muteReason({ ...buy, spentUsd: 20 }, r), 'small');
  assert.equal(muteReason({ ...buy, repeat: { n: 3, firstUsd: 200 } }, r), 'repeat-buy');
  assert.equal(muteReason({ ...buy, repeat: { n: 2, firstUsd: 200 }, spentUsd: 500 }, r), null); // a real add
  assert.equal(muteReason({ ...buy, weak: true }, r), 'weak-wallet');
  assert.equal(muteReason({ ...buy, weak: true, people: 3 }, r), null);
  assert.equal(muteReason({ ...buy, mcap: 5e6 }, r), 'large-cap');
});

test('tiered buys always alert', () => {
  assert.equal(muteReason({ ...buy, repeat: { n: 4, firstUsd: 200 }, mcap: 5e6, tier: { level: 'A' } }, r), null);
});

test('sells: only big exits alert', () => {
  const sell = { side: 'sell', spentUsd: 300, soldPct: 100, weak: false };
  assert.equal(muteReason(sell, r), null);
  assert.equal(muteReason({ ...sell, soldPct: 20 }, r), 'partial-sell');
  assert.equal(muteReason({ ...sell, weak: true }, r), 'weak-wallet');
  assert.equal(muteReason({ ...sell, soldPct: null, spentUsd: 100 }, r), 'partial-sell');
});

test('env overrides', () => {
  const off = noiseRules({ MIN_BUY_USD: '0', MAX_MCAP_USD: '0' });
  assert.equal(off.minUsd, 0);
  assert.equal(muteReason({ ...buy, spentUsd: 5, mcap: 9e9 }, off), null);
});
