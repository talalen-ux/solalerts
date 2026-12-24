import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plainTransfers, isPlainTransferLogs } from '../src/links.js';
import { isPlainTransferLogs as fromSolana } from '../src/solana.js';
import { createLinkWatch, usedBefore, isLinkedName, formatRundown } from '../src/linkwatch.js';

const A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // tracked
const B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'; // new wallet
const SYS = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const CB = 'ComputeBudget111111111111111111111111111111';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const tx = (keys, instructions, meta = {}) => ({
  blockTime: 1_700_000_000,
  meta: { err: null, fee: 5000, preBalances: [], postBalances: [], preTokenBalances: [], postTokenBalances: [], ...meta },
  transaction: { message: { accountKeys: keys.map((pubkey) => ({ pubkey })), instructions } },
});

test('plainTransfers: pure SOL transfer out', () => {
  const t = tx([A, B, SYS, CB], [
    { programId: CB, parsed: undefined, data: 'x' },
    { programId: SYS, parsed: { type: 'transfer', info: { source: A, destination: B, lamports: 12e9 } } },
  ]);
  assert.deepEqual(plainTransfers(t, A), [{ dir: 'out', counterparty: B, amount: 12, symbol: 'SOL' }]);
  assert.deepEqual(plainTransfers(t, B), [{ dir: 'in', counterparty: A, amount: 12, symbol: 'SOL' }]);
});

test('plainTransfers: USDC transferChecked out', () => {
  const srcAta = 'SrcAta1111111111111111111111111111111111111';
  const dstAta = 'DstAta1111111111111111111111111111111111111';
  const bal = (accountIndex, owner, amt) => ({ accountIndex, owner, mint: USDC, uiTokenAmount: { uiAmountString: String(amt) } });
  const t = tx(
    [A, srcAta, dstAta, USDC, TOKEN],
    [
      {
        programId: TOKEN,
        parsed: {
          type: 'transferChecked',
          info: { source: srcAta, destination: dstAta, mint: USDC, authority: A, tokenAmount: { uiAmountString: '250' } },
        },
      },
    ],
    { preTokenBalances: [bal(1, A, 1000), bal(2, B, 0)], postTokenBalances: [bal(1, A, 750), bal(2, B, 250)] }
  );
  assert.deepEqual(plainTransfers(t, A), [{ dir: 'out', counterparty: B, amount: 250, symbol: 'USDC' }]);
});

test('plainTransfers: memecoin bag moved (plain transfer) only reported with tokens: true', () => {
  const MEME = 'Meme111111111111111111111111111111111111pump';
  const srcAta = 'SrcAta1111111111111111111111111111111111111';
  const dstAta = 'DstAta1111111111111111111111111111111111111';
  const bal = (accountIndex, owner, amt) => ({ accountIndex, owner, mint: MEME, uiTokenAmount: { uiAmountString: String(amt) } });
  const t = tx(
    [A, srcAta, dstAta, MEME, TOKEN],
    [{ programId: TOKEN, parsed: { type: 'transfer', info: { source: srcAta, destination: dstAta, authority: A, amount: '5000000000000' } } }],
    { preTokenBalances: [bal(1, A, 9_000_000), bal(2, B, 0)], postTokenBalances: [bal(1, A, 4_000_000), bal(2, B, 5_000_000)] }
  );
  assert.deepEqual(plainTransfers(t, A), []); // the live link watcher keeps SOL/USDC/USDT only
  assert.deepEqual(plainTransfers(t, A, { tokens: true }), [{ dir: 'out', counterparty: B, amount: 5_000_000, symbol: 'TOKEN', mint: MEME }]);
  assert.deepEqual(plainTransfers(t, B, { tokens: true }), [{ dir: 'in', counterparty: A, amount: 5_000_000, symbol: 'TOKEN', mint: MEME }]);
});

test('plainTransfers: swap-like tx with an unknown program gives []', () => {
  const DEX = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
  const t = tx([A, B, SYS, DEX], [
    { programId: SYS, parsed: { type: 'transfer', info: { source: A, destination: B, lamports: 1e9 } } }, // bot fee
    { programId: DEX, data: 'swap' },
  ]);
  assert.deepEqual(plainTransfers(t, A), []);
  assert.deepEqual(plainTransfers({ ...t, meta: { ...t.meta, err: { x: 1 } } }, A), []);
});

test('isPlainTransferLogs pre-filter', () => {
  assert.equal(fromSolana, isPlainTransferLogs);
  const sol = [`Program ${CB} invoke [1]`, `Program ${CB} success`, `Program ${SYS} invoke [1]`, `Program ${SYS} success`];
  assert.equal(isPlainTransferLogs(sol), true);
  const usdc = [
    'Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL invoke [1]',
    `Program ${TOKEN} invoke [2]`,
    `Program ${SYS} invoke [2]`,
    `Program ${TOKEN} invoke [1]`,
    'Program log: Instruction: TransferChecked',
    `Program ${TOKEN} success`,
  ];
  assert.equal(isPlainTransferLogs(usdc), true);
  // Swap: an unknown program at the top level, or CPI'd into from an allowed one.
  assert.equal(isPlainTransferLogs([...sol, 'Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]']), false);
  assert.equal(isPlainTransferLogs([`Program ${SYS} invoke [1]`, 'Program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA invoke [2]']), false);
  // Compute budget / memo only: nothing moved.
  assert.equal(isPlainTransferLogs([`Program ${CB} invoke [1]`]), false);
  assert.equal(isPlainTransferLogs([]), false);
  assert.equal(isPlainTransferLogs(undefined), false);
});

function harness(opts = {}) {
  const dir = opts.dir || mkdtempSync(join(tmpdir(), 'links-'));
  const posts = [];
  const live = new Map();
  const removed = [];
  let t = opts.start ?? Date.UTC(2026, 11, 17, 12);
  const lw = createLinkWatch({
    dataDir: dir,
    post: (m) => posts.push(m),
    addWallet: (a, n) => live.set(a, n),
    removeWallet: (a) => (live.delete(a), removed.push(a)),
    isTracked: (a) => a === A,
    now: () => t,
    ...opts.extra,
  });
  return { dir, lw, posts, live, removed, advance: (ms) => (t += ms), get now() { return t; } };
}

test('linkwatch: watching -> confirmed on first buy, persisted, rate-limited per parent', () => {
  const h = harness();
  const link = (to, amount = 12) => h.lw.onLink({ from: A, name: 'kenzo <pf>', to, amount, symbol: 'SOL', sig: 's' + to, at: h.now - 3 * 3600_000 });

  assert.equal(link(B), true);
  assert.equal(h.lw.status(B), 'watching');
  assert.equal(h.live.get(B), 'kenzo <pf> (linked?)');
  assert.equal(link(B), false, 'same candidate twice');
  assert.equal(h.lw.onLink({ from: A, name: 'x', to: A, amount: 5, symbol: 'SOL', sig: 'z' }), false, 'already tracked');

  // Sells while watching are swallowed silently.
  assert.equal(h.lw.onTrade({ wallet: B, side: 'sell', token: 'T' }), true);
  assert.equal(h.posts.length, 0);
  // First buy confirms.
  assert.equal(h.lw.onTrade({ wallet: B, side: 'buy', token: 'T' }, { symbol: 'PEPE' }), true);
  assert.equal(h.lw.status(B), 'confirmed');
  assert.equal(h.live.get(B), 'kenzo <pf> (linked)');
  assert.equal(h.posts.length, 1);
  assert.match(h.posts[0], /New linked wallet/);
  assert.match(h.posts[0], /<b>kenzo &lt;pf&gt;<\/b> sent 12\.0 SOL to <code>B+<\/code> 3h ago, and it just bought \$PEPE/);
  assert.match(h.posts[0], /Now tracking it as "kenzo &lt;pf&gt; \(linked\)"/);
  // Confirmed wallets are no longer consumed: they go through the normal alert path.
  assert.equal(h.lw.onTrade({ wallet: B, side: 'buy', token: 'U' }), false);

  // A second and third link from the same parent within the hour are batched.
  const C = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  const D = 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
  link(C);
  link(D, 2);
  h.lw.onTrade({ wallet: C, side: 'buy', token: 'T2' }, { symbol: 'AAA' });
  h.lw.onTrade({ wallet: D, side: 'buy', token: 'T3' }, { symbol: 'BBB' });
  assert.equal(h.posts.length, 1, 'held back by the hourly limit');
  h.lw.flush();
  assert.equal(h.posts.length, 2);
  assert.match(h.posts[1], /2 new linked wallets/);
  assert.match(h.posts[1], /\$AAA[\s\S]*\$BBB/);

  // A confirmed linked wallet funding another wallet is attributed to the original person.
  const E = 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE';
  h.lw.onLink({ from: B, name: 'kenzo <pf> (linked)', to: E, amount: 1, symbol: 'SOL', sig: 'e' });
  assert.equal(h.lw.get(E).parentName, 'kenzo <pf>');
  assert.equal(h.lw.get(E).parent, A);
  // An unconfirmed candidate never spawns candidates.
  assert.equal(h.lw.onLink({ from: E, name: 'kenzo <pf> (linked?)', to: 'F'.repeat(44), amount: 1, symbol: 'SOL', sig: 'f' }), false);

  // Restart: state reloads, wallets are re-added with the right names.
  const saved = JSON.parse(readFileSync(join(h.dir, 'links.json'), 'utf8')).links;
  assert.equal(saved.find((l) => l.addr === B).status, 'confirmed');
  assert.equal(saved.find((l) => l.addr === B).amountSol, 12);
  const h2 = harness({ dir: h.dir, start: h.now });
  h2.lw.start({ intervalMs: 0 });
  assert.equal(h2.live.get(B), 'kenzo <pf> (linked)');
  assert.equal(h2.live.get(E), 'kenzo <pf> (linked?)');
  assert.match(h2.lw.summary(), /3 confirmed, 1 being watched/);
});

test('linkwatch: expiry after LINK_WATCH_DAYS and watch cap', () => {
  const h = harness({ extra: { watchDays: 7, maxWatch: 3 } });
  const addr = (i) => String(i).repeat(44).slice(0, 44);
  for (let i = 1; i <= 4; i++) {
    h.lw.onLink({ from: A, name: 'coyote', to: addr(i), amount: 1, symbol: 'SOL', sig: 's' + i, at: h.now + i });
  }
  // Cap 3: the oldest (1) was dropped.
  assert.deepEqual(h.removed, [addr(1)]);
  assert.equal(h.lw.status(addr(1)), null);
  assert.equal(h.lw.size, 3);

  // 2 buys and is confirmed; the rest expire after 7 days.
  h.lw.onTrade({ wallet: addr(2), side: 'buy', token: 'T' }, { symbol: 'X' });
  h.advance(6 * 86400_000);
  h.lw.expire();
  assert.equal(h.lw.size, 3);
  h.advance(2 * 86400_000);
  h.lw.expire();
  assert.deepEqual(h.removed, [addr(1), addr(3), addr(4)]);
  assert.equal(h.lw.status(addr(2)), 'confirmed');
  assert.equal(h.lw.size, 1);
  // An expired address can be picked up again if it is funded again.
  assert.equal(h.lw.onLink({ from: A, name: 'coyote', to: addr(3), amount: 1, symbol: 'SOL', sig: 'again' }), true);
});

test('daily sweep flags linked wallets that are hitting, using their own buys', () => {
  let t = 1_000_000_000_000;
  const C = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  const lw = createLinkWatch({ dataDir: mkdtempSync(join(tmpdir(), 'lw-')), post: () => {}, addWallet: () => {}, removeWallet: () => {}, now: () => t });
  lw.onLink({ from: A, name: 'zinc', to: B, amount: 2, symbol: 'SOL', at: t });
  lw.onLink({ from: A, name: 'zinc', to: C, amount: 2, symbol: 'SOL', at: t });
  lw.onTrade({ wallet: B, side: 'buy', token: 'X0' });
  lw.onTrade({ wallet: C, side: 'buy', token: 'Y0' });
  for (const k of ['X1', 'X2', 'X3']) lw.noteBuy({ wallet: B, side: 'buy', token: k });
  for (const k of ['Y1', 'Y2', 'Y3']) lw.noteBuy({ wallet: C, side: 'buy', token: k });
  lw.noteBuy({ wallet: B, side: 'sell', token: 'X9' }); // sells don't count
  const peaks = { X1: 3, X2: 2.5, X3: 1.1, Y1: 1, Y2: 1.2, Y3: 1.5 };
  const text = lw.sweep({ peakFor: (name, token) => (name === 'zinc (linked)' ? peaks[token] : null) });
  assert.match(text, /1 of 2 active linked wallets are hitting/);
  assert.match(text, /2\/3 buys hit 2x · best 3\.0x/);
  assert.match(text, new RegExp(B));
  assert.doesNotMatch(text, new RegExp(C));
  peaks.Y3 = 12; // one 10x is enough on its own
  assert.match(lw.sweep({ peakFor: (n, k) => peaks[k] }), new RegExp(C));
  t += 8 * 86400_000; // buys older than 7 days drop out
  assert.equal(lw.sweep({ peakFor: (n, k) => peaks[k] }), null);
});

test('LINK_DROP drops existing linked wallets of a parent, but new links of that parent are still found', () => {
  let t = Date.parse('2026-12-20T00:00:00Z');
  const dir = mkdtempSync(join(tmpdir(), 'lw-'));
  const C = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  const D = 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
  const mk = (added) => createLinkWatch({ dataDir: dir, post: () => {}, addWallet: (a, n) => added.push([a, n]), removeWallet: () => {}, now: () => t, dropParents: ['Weak One'], dropBefore: Date.parse('2026-12-22T20:00:00Z') });
  const a = mk([]);
  a.onLink({ from: A, name: 'Weak One', to: B, amount: 1, symbol: 'SOL', at: t });
  a.onLink({ from: A, name: 'Good One', to: C, amount: 1, symbol: 'SOL', at: t });
  a.onTrade({ wallet: B, side: 'buy', token: 'X' });
  a.onTrade({ wallet: C, side: 'buy', token: 'Y' });
  // Restart after the cutoff: B (Weak One's old link) is dropped, C stays.
  t = Date.parse('2026-12-23T00:00:00Z');
  const added = [];
  const b = mk(added);
  b.start({ intervalMs: 0 });
  assert.deepEqual(added.map((x) => x[0]), [C]);
  assert.equal(b.status(B), 'dropped');
  assert.equal(b.onLink({ from: A, name: 'Weak One', to: B, amount: 1, symbol: 'SOL', at: t }), false); // same wallet never comes back
  assert.equal(b.onLink({ from: A, name: 'Weak One', to: D, amount: 1, symbol: 'SOL', at: t }), true); // a new wallet of that person is found
  assert.match(b.summary(), /1 confirmed, 1 being watched/);
});

import { createStats } from '../src/stats.js';
const C2 = 'C'.repeat(44);
const pay = (h, to, extra = {}) => h.lw.onLink({ from: A, name: 'Payer', to, amount: 100, symbol: 'USDC', sig: 's' + to, at: h.now, ...extra });

test('a wallet already in use before the payment is rejected for good, a new one stays linked', async () => {
  const seen = [];
  const h = harness({ extra: { checkGapMs: 0, wasUsed: async (l) => (seen.push(l), l.addr === B) } });
  pay(h, B);
  await h.lw.recheck();
  pay(h, C2);
  await h.lw.recheck();
  assert.deepEqual(seen.map((l) => [l.addr, l.sig]), [[B, 's' + B], [C2, 's' + C2]], 'each wallet checked once');
  assert.equal(h.lw.status(B), 'dropped');
  assert.equal(h.live.has(B), false);
  assert.equal(pay(h, B), false, 'never comes back');
  assert.equal(h.lw.status(C2), 'watching');
  assert.match(h.lw.summary(), /1 rejected/);
});

test('recheck covers saved links from before the rule, and retries after an RPC failure', async () => {
  const old = harness();
  pay(old, B);
  old.lw.onTrade({ wallet: B, side: 'buy', token: 'T' });
  let fail = true;
  const h = harness({ dir: old.dir, start: old.now, extra: { checkGapMs: 0, wasUsed: async () => { if (fail) throw new Error('429'); return true; } } });
  h.lw.start({ intervalMs: 0 });
  await h.lw.recheck();
  assert.equal(h.lw.status(B), 'confirmed', 'a failed check changes nothing');
  fail = false;
  await h.lw.recheck();
  assert.equal(h.lw.status(B), 'dropped');
  assert.equal(h.live.has(B), false);
});

test('a parent that pays many wallets loses its links; a tracked wallet is never unwatched', () => {
  const addr = (i) => String(i).repeat(44).slice(0, 44);
  const h = harness({ extra: { maxPayees: 3, isTracked: (a) => a === addr(2) && h.tracked } });
  for (const i of [1, 2, 3]) assert.equal(pay(h, addr(i)), true);
  h.tracked = true; // wallet 2 was added to the tracked list meanwhile
  assert.equal(pay(h, addr(4)), false);
  assert.deepEqual([1, 2, 3].map((i) => h.lw.status(addr(i))), ['dropped', 'dropped', 'dropped']);
  assert.deepEqual(h.removed, [addr(1), addr(3)]);
  assert.equal(h.lw.onLink({ from: C2, name: 'Other', to: addr(5), amount: 1, symbol: 'SOL', at: h.now }), true, 'other people unaffected');
});

test('LINK_SKIP parents never spawn links and their saved ones are dropped', () => {
  const old = harness();
  pay(old, B);
  const h = harness({ dir: old.dir, start: old.now, extra: { skipParents: ['payer'] } });
  h.lw.start({ intervalMs: 0 });
  assert.equal(h.lw.status(B), 'dropped');
  assert.equal(h.live.size, 0);
  assert.equal(pay(h, C2), false);
});

test('usedBefore: a test payment just before is fine, older history or a full page is not', async () => {
  const real = globalThis.fetch;
  const paidAt = 1_800_000_000_000;
  const ask = (result) => {
    globalThis.fetch = async (u, o) => (assert.equal(JSON.parse(o.body).params[1].before, 'S'), { json: async () => ({ result }) });
    return usedBefore('http://x', { addr: B, sig: 'S', paidAt });
  };
  const at = (h) => ({ blockTime: paidAt / 1000 - h * 3600 });
  try {
    assert.equal(await ask([]), false);
    assert.equal(await ask([at(0.1)]), false);
    assert.equal(await ask([at(0.1), at(30)]), true);
    assert.equal(await ask(Array(1000).fill(at(1))), true);
    await assert.rejects(ask(null));
  } finally {
    globalThis.fetch = real;
  }
});

test('linked rundown: only linked wallets, only the window, with totals and top tokens', () => {
  const st = createStats({ dataDir: mkdtempSync(join(tmpdir(), 'st-')), getPrices: async () => new Map(), post: () => {} });
  const buy = (name, token, entry = 1e-5) => st.recordBuy({ name, chain: 'solana', token, amount: 1e7 }, entry, 100, token);
  buy('zinc (linked)', 'AAA');
  buy('zinc (linked)', 'BBB');
  buy('zinc (linked)', 'GLITCH', 1e-12);
  buy('zinc', 'MAIN');
  st.recordSell({ name: 'zinc (linked)', chain: 'solana', token: 'AAA', amount: 1e7 }, 350);
  const rows = st.windowStats(isLinkedName, Date.now() - 1000);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].n, rows[0].closed, rows[0].wins, rows[0].pnl], [2, 1, 1, 250]);
  assert.equal(st.windowStats(isLinkedName, Date.now() + 1000).length, 0);

  Object.assign(rows[0], { hits: 1, big: 1, best: { token: 'AAA', symbol: 'A&B', peak: 12.3 } });
  const text = formatRundown(rows, { counts: { confirmed: 5, added: 1, rejected: 3 } });
  assert.match(text, /2 buys · 1 hit 2x \(50%\) · 1 hit 10x · \+\$250 realized/);
  assert.match(text, /<b>zinc<\/b>: 1\/2 hit 2x · best 12x \$A&amp;B · \+\$250 \(1\/1 sold in profit\)/);
  assert.match(text, /12x \$A&amp;B <code>AAA<\/code>/);
  assert.match(text, /Following 5 linked wallets · 1 new · 3 rejected/);
  assert.match(formatRundown([]), /No trades/);
});

test('rundown timing: due every 2 days, remembered across restarts', () => {
  const h = harness();
  assert.equal(h.lw.rundownDue(2), true);
  h.lw.rundownSent();
  h.advance(24 * 3600_000);
  assert.equal(harness({ dir: h.dir, start: h.now }).lw.rundownDue(2), false);
  h.advance(24 * 3600_000 - 60_000);
  assert.equal(harness({ dir: h.dir, start: h.now }).lw.rundownDue(2), true);
});
