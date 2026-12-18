import test from 'node:test';
import assert from 'node:assert/strict';
import { copycatOf } from '../src/enrich.js';

test('copycat: only a same-ticker token worth more than this one is flagged', async () => {
  const realFetch = globalThis.fetch;
  const pair = (symbol, address, mc, liq, ageDays) => ({
    chainId: 'solana', baseToken: { address, symbol }, marketCap: mc, liquidity: { usd: liq }, pairCreatedAt: Date.now() - ageDays * 86400_000,
  });
  const book = {
    WALTER: [pair('WALTER', 'MINE', 233_600, 44_900, 0), pair('WALTER', 'SMALL', 91_200, 30_000, 3)],
    GEORGE: [pair('GEORGE', 'MINE', 233_600, 44_900, 0), pair('GEORGE', 'BIG', 2_000_000, 300_000, 3)],
  };
  globalThis.fetch = async (url) => ({ ok: true, json: async () => ({ pairs: book[new URL(url).searchParams.get('q')] || [] }) });
  try {
    const me = { liquidity: 44_900, pairCreatedAt: Date.now() - 3600_000, mcap: 233_600 };
    // 2026-12-18 false alarm: a smaller, older $WALTER is not the original.
    assert.equal(await copycatOf('solana', 'MINE', 'WALTER', me), null);
    assert.equal((await copycatOf('solana', 'MINE', 'GEORGE', me))?.address, 'BIG');
  } finally {
    globalThis.fetch = realFetch;
  }
});
