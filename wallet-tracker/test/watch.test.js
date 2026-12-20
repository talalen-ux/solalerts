import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWatch, tradesIn, summarize } from '../src/watch.js';

test('watch: adds up to max, survives a restart, expires after the week', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-'));
  const w = createWatch({ dataDir: dir, rpcUrl: 'http://x', days: 7, max: 2 });
  assert.deepEqual(w.add(['AAAAAAAAA', 'BBBBBBBBB', 'CCCCCCCCC'], '$X'), ['AAAAAAAAA', 'BBBBBBBBB']);
  assert.equal(w.add(['AAAAAAAAA']).length, 0);
  const again = createWatch({ dataDir: dir, rpcUrl: 'http://x', days: 7, max: 2 });
  assert.equal(again.size, 2);
  assert.equal(again.get('AAAAAAAAA').note, '$X');
  assert.equal(again.expire(Date.now() + 6 * 86400_000).length, 0);
  assert.equal(again.expire(Date.now() + 7 * 86400_000 + 1000).length, 2);
  assert.equal(again.size, 0);
});

test('watch: tallies buys and sells per token, WSOL included', () => {
  const W = 'Wal';
  const tx = (preTok, postTok, solPre, solPost, wsolPre = 0, wsolPost = 0) => ({
    transaction: { message: { accountKeys: [W] } },
    meta: {
      err: null, preBalances: [solPre * 1e9], postBalances: [solPost * 1e9],
      preTokenBalances: [{ mint: 'T', owner: W, uiTokenAmount: { uiAmount: preTok } }, { mint: 'So11111111111111111111111111111111111111112', owner: W, uiTokenAmount: { uiAmount: wsolPre } }],
      postTokenBalances: [{ mint: 'T', owner: W, uiTokenAmount: { uiAmount: postTok } }, { mint: 'So11111111111111111111111111111111111111112', owner: W, uiTokenAmount: { uiAmount: wsolPost } }],
    },
  });
  assert.deepEqual(tradesIn(tx(0, 100, 10, 8), W), [{ mint: 'T', tokens: 100, sol: -2 }]);
  assert.deepEqual(tradesIn(tx(100, 0, 8, 8, 0, 6), W), [{ mint: 'T', tokens: -100, sol: 6 }]);
  const s = summarize({ since: Date.now() - 86400_000, tokens: { T: { in: 2, out: 6 }, U: { in: 1, out: 0 } } });
  assert.equal(s.tokens, 2);
  assert.equal(s.wins, 1);
  assert.equal(s.big, 1);
  assert.equal(s.netSol, 3);
});
