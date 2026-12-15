import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStats } from '../src/stats.js';

test('hit rate: peaks, 24h close, first-buy-only, persistence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stats-'));
  let now = Date.UTC(2026, 11, 15, 12);
  const realNow = Date.now;
  Date.now = () => now;
  try {
    let prices = new Map();
    const mk = () => createStats({ dataDir: dir, getPrices: async () => prices, post: () => {} });
    const s = mk();
    const buy = (name, token) => ({ name, chain: 'solana', token });
    // kenzo: 3 buys -> A goes 3x, B dies, C goes 2.5x then fades. Re-buy of A ignored.
    s.recordBuy(buy('kenzo pf', 'A'), 1);
    s.recordBuy(buy('kenzo pf', 'B'), 1);
    s.recordBuy(buy('kenzo pf', 'C'), 1);
    s.recordBuy(buy('Kenzo PF', 'A'), 5); // same person, same token: not counted again
    assert.equal(s.size, 3);

    now += 10 * 60_000;
    prices = new Map([['A', 3], ['B', 0.5], ['C', 2.5]]);
    await s.sample();
    // A and C already hit 2x; B undecided until 24h.
    assert.equal(s.lineFor('kenzo pf', 2), '2/2 buys hit 2x (100%) · median peak 3.0x');

    now += 24 * 3600_000;
    prices = new Map([['A', 2], ['C', 0.8]]); // B no longer priced = dead
    await s.sample();
    assert.equal(s.lineFor('kenzo pf'), '2/3 buys hit 2x (67%) · median peak 2.5x');
    assert.equal(s.lineFor('nobody'), null);
    assert.match(s.leaderboard(), /kenzo pf: 2\/3 hit 2x \(67%\)/);

    // Reload from disk.
    assert.equal(mk().lineFor('kenzo pf'), '2/3 buys hit 2x (67%) · median peak 2.5x');
  } finally {
    Date.now = realNow;
  }
});
