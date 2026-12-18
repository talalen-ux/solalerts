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
    now += 60_000;
    await s.sample(); // a peak counts once two samples in a row reach it
    // A and C already hit 2x; B undecided until 24h.
    assert.equal(s.lineFor('kenzo pf', 2), '2/2 buys hit 2x (100%) · median peak 3.0x');

    now += 24 * 3600_000;
    prices = new Map([['A', 2], ['C', 0.8]]); // B no longer priced = dead
    await s.sample();
    assert.equal(s.lineFor('kenzo pf'), '2/3 buys hit 2x (67%) · median peak 2.5x');
    assert.equal(s.lineFor('nobody'), null);
    assert.match(s.leaderboard(), /kenzo pf<\/b>: 2\/3 hit 2x \(67%\)/);

    // Reload from disk.
    assert.equal(mk().lineFor('kenzo pf'), '2/3 buys hit 2x (67%) · median peak 2.5x');
  } finally {
    Date.now = realNow;
  }
});

test('realized PnL from buy and sell, leaderboard ranking, wallet card', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stats-'));
  const s = createStats({ dataDir: dir, getPrices: async () => new Map(), post: () => {} });
  const t = (name, token, amount) => ({ name, chain: 'solana', token, amount });
  s.recordBuy(t('missor', 'DMR', 5_945_977), 0.000334, 1988.5);
  const half = s.recordSell(t('missor', 'DMR', 2_972_988), 1238);
  assert.ok(Math.abs(half.pnlUsd - (1238 - 994.25)) < 0.5);
  const rest = s.recordSell(t('missor', 'DMR', 2_972_989), 1238);
  assert.ok(rest.pnlPct > 24 && rest.pnlPct < 25);
  assert.equal(s.recordSell(t('missor', 'DMR', 1), 5), null); // closed: nothing left
  assert.equal(s.recordSell(t('ghost', 'X', 10), 50), null); // never saw the buy
  for (const tok of ['A', 'B', 'C']) {
    s.recordBuy(t('wins', tok, 10), 1, 100);
    s.recordSell(t('wins', tok, 10), 150);
  }
  assert.match(s.lineFor('wins'), /3\/3 trades in profit, \+\$150/);
  assert.match(s.walletCard('miss'), /Closed trades: 1\/1 in profit, realized \+\$488/);
});

test('one glitched price never becomes a peak', async () => {
  let prices = new Map([['G', 1.2]]);
  const s = createStats({ dataDir: mkdtempSync(join(tmpdir(), 'stats-')), getPrices: async () => prices, post: () => {} });
  s.recordBuy({ name: 'zinc', chain: 'solana', token: 'G' }, 1);
  const realNow = Date.now;
  try {
    let t = realNow();
    for (const p of [1.2, 16267, 1.1]) {
      prices = new Map([['G', p]]);
      Date.now = () => t;
      await s.sample();
      t += 60_000;
    }
  } finally {
    Date.now = realNow;
  }
  assert.doesNotMatch(s.mooners(24), /16267/);
});

test('/top ranks by realized + open PnL; /mooners lists runners by first entry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stats-'));
  const prices = new Map([['OPEN', 3]]);
  const s = createStats({ dataDir: dir, getPrices: async () => prices, post: () => {} });
  const t = (name, token, amount) => ({ name, chain: 'solana', token, amount });
  // rookie: closed +50 and open position 100 tokens @1 now worth 3 (+200)
  s.recordBuy(t('Rookie', 'A', 10), 10, 100, 'AAA');
  s.recordSell(t('Rookie', 'A', 10), 150);
  s.recordBuy(t('Rookie', 'OPEN', 100), 1, 100, 'OPN');
  // loser: two closed losses
  for (const tok of ['B', 'C']) {
    s.recordBuy(t('Loser', tok, 10), 10, 100, tok);
    s.recordSell(t('Loser', tok, 10), 40);
  }
  const top = await s.topPerformers();
  assert.ok(top.indexOf('Rookie') < top.indexOf('Loser'));
  assert.match(top, /Rookie<\/b> \+\$250 \(\+125%\)/);
  assert.match(top, /best 3\.0x \$OPN/);
  const realNow = Date.now;
  try {
    await s.sample();
    Date.now = () => realNow() + 60_000;
    await s.sample(); // OPEN priced at 3x entry on two samples
  } finally {
    Date.now = realNow;
  }
  s.recordBuy(t('Kenzo', 'OPEN', 5), 2, 10, 'OPN'); // later buyer
  const m = s.mooners(24);
  assert.match(m, /\$OPN<\/b> peak <b>3\.0x<\/b> · first: Rookie/);
  assert.match(m, /\+1 more wallet/);
});
