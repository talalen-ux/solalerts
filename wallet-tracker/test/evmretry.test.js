import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPair } from '../src/evm.js';
import { nativePrices } from '../src/enrich.js';

test('a trade the node does not have yet is asked for again', async () => {
  let n = 0;
  const request = async (method) => (method === 'eth_getTransactionReceipt' && ++n < 3 ? null : { method });
  const [tx, receipt] = await fetchPair(request, '0x1', 1);
  assert.ok(tx && receipt);
  assert.equal(n, 3);
  assert.equal(await fetchPair(async () => null, '0x1', 1), null);
  let calls = 0;
  const flaky = async () => { if (++calls < 3) throw new Error('timed out'); return {}; };
  assert.ok(await fetchPair(flaky, '0x1', 1));
});

test('coin prices fall back to a second source', async () => {
  const get = async (url) => {
    if (url.includes('coingecko')) throw new Error('HTTP 429');
    return { data: { amount: url.includes('SOL') ? '58.5' : url.includes('BNB') ? '700' : '3000' } };
  };
  assert.deepEqual(await nativePrices(get), { SOL: 58.5, ETH: 3000, BNB: 700 });
  assert.deepEqual(await nativePrices(async () => { throw new Error('down'); }), {});
  assert.deepEqual(await nativePrices(async () => ({ solana: { usd: 60 }, ethereum: { usd: 1 }, binancecoin: { usd: 2 } })), { SOL: 60, ETH: 1, BNB: 2 });
});
