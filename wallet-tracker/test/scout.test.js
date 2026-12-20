import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBuy, profile, rejectReason, rank, sameOwnerPairs } from '../src/scout.js';

const M = 'MintAAApump', W = 'Wallet1';
const tx = ({ signer = W, pre = 0, post = 0, solPre = 10e9, solPost = 9e9, mint = M, slot = 5, t = 100 }) => ({
  slot, blockTime: t,
  transaction: { message: { accountKeys: [signer, 'Other'] } },
  meta: {
    err: null, preBalances: [solPre, 0], postBalances: [solPost, 0],
    preTokenBalances: pre ? [{ mint, owner: signer, uiTokenAmount: { uiAmount: pre } }] : [],
    postTokenBalances: post ? [{ mint, owner: signer, uiTokenAmount: { uiAmount: post } }] : [],
  },
});

test('scout: parseBuy reads the signer, tokens and SOL spent', () => {
  assert.deepEqual(parseBuy(tx({ post: 1000 }), M), { w: W, tokens: 1000, sol: 1, slot: 5, at: 100000 });
  assert.equal(parseBuy(tx({ pre: 1000, post: 0, solPost: 11e9 }), M), null); // a sell
  assert.equal(parseBuy(tx({ post: 1000, mint: 'Other' }), M), null);
});

test('scout: profile counts tokens, profit and activity', () => {
  const txs = [
    tx({ post: 100, mint: 'A', t: 1 }), tx({ pre: 100, mint: 'A', solPre: 9e9, solPost: 12e9, t: 3601 }),
    tx({ post: 100, mint: 'B', solPre: 12e9, solPost: 11e9, t: 7201 }),
  ];
  const sigs = [{ blockTime: 1 }, { blockTime: 3601 }, { blockTime: 7201 }];
  const p = profile(W, txs, sigs);
  assert.equal(p.tokens, 2);
  assert.equal(p.netSol, 1);
  assert.equal(p.winRate, 50);
  assert.equal(p.txPerHour, 1.5);
});

test('scout: bots and losers are rejected', () => {
  assert.equal(rejectReason({ txPerHour: 500, tokensPerDay: 10, swaps: 10, netSol: 5 }), 'bot (busy)');
  assert.equal(rejectReason({ txPerHour: 5, tokensPerDay: 300, swaps: 10, netSol: 5 }), 'bot (buys everything)');
  assert.equal(rejectReason({ txPerHour: 5, tokensPerDay: 10, swaps: 10, netSol: -2 }), 'not profitable');
  assert.equal(rejectReason({ txPerHour: 5, tokensPerDay: 10, swaps: 10, netSol: 3 }), null);
});

test('scout: rank puts multi-runner wallets first, skips tracked and old hits', () => {
  const now = 10 * 86400_000;
  const mem = {
    a: [{ mint: 'x', at: now, mcUsd: 20000 }],
    b: [{ mint: 'x', at: now, mcUsd: 50000 }, { mint: 'y', at: now, mcUsd: 40000 }],
    c: [{ mint: 'x', at: now - 8 * 86400_000, mcUsd: 1000 }],
    d: [{ mint: 'x', at: now, mcUsd: 1000 }],
  };
  const r = rank(mem, { tracked: new Set(['d']), now });
  assert.deepEqual(r.map((x) => x.w), ['b', 'a']);
});

test('scout: same-block buys on one runner flag a possible single owner', () => {
  const c = [{ w: 'a', hits: [{ mint: 'x', slot: 10 }] }, { w: 'b', hits: [{ mint: 'x', slot: 11 }] }, { w: 'c', hits: [{ mint: 'x', slot: 40 }] }];
  assert.deepEqual(sameOwnerPairs(c), [['a', 'b']]);
});
