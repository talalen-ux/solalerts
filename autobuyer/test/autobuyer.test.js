import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, verify } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { decide } from '../src/filters.js';
import { exitAction, createBook, newPosition } from '../src/positions.js';
import { paperExecutor } from '../src/execute.js';
import { b58encode, b58decode, loadKeypair, signTx } from '../src/solana.js';

const cfg = loadConfig({});
const alert = (o = {}) => ({ type: 'alert', chain: 'solana', token: 'T', symbol: 'ABC', tier: 'CURVE', people: 2, mcap: 12_000, hasSocials: true, at: Date.now(), ...o });

test('filters: buys only the strong signals', () => {
  assert.equal(decide(alert(), cfg).buy, true);
  assert.equal(decide(alert({ tier: null, people: 3 }), cfg).buy, true); // 3IN
  assert.equal(decide(alert({ tier: 'S' }), cfg).buy, true);
  assert.equal(decide(alert({ tier: null, people: 1 }), cfg).why, 'signal-too-weak');
  assert.equal(decide(alert({ tier: 'A' }), cfg).why, 'signal-too-weak');
  assert.equal(decide(alert({ mcap: 45_000 }), cfg).why, 'mcap-too-high');
  assert.equal(decide(alert({ copycat: true }), cfg).why, 'copycat');
  assert.equal(decide(alert({ safety: 'danger' }), cfg).why, 'safety-danger');
  assert.equal(decide(alert({ weak: true }), cfg).why, 'weak-wallet');
  assert.equal(decide(alert({ at: Date.now() - 120_000 }), cfg).why, 'stale');
  assert.equal(decide(alert(), cfg, { holding: () => true }).why, 'already-bought');
  assert.equal(decide(alert(), cfg, { openCount: 5 }).why, 'max-open');
  assert.equal(decide(alert(), cfg, { paused: true }).why, 'paused');
  assert.equal(decide(alert({ chain: 'base' }), cfg).why, 'chain');
});

test('exits: stop, TP1, TP2, trailing, time stop', () => {
  const now = Date.now();
  const pos = { entryPrice: 1, peak: 1, openedAt: now, tp1: false, tp2: false };
  assert.equal(exitAction(pos, 1.5, now, cfg), null);
  assert.match(exitAction(pos, 0.59, now, cfg).reason, /stop/);
  assert.deepEqual(exitAction(pos, 2.1, now, cfg), { pct: 50, reason: 'TP1 2.1x', mark: 'tp1' });
  assert.match(exitAction(pos, 1.1, now + 25 * 3600_000, cfg).reason, /time stop/);
  const after = { ...pos, tp1: true, peak: 4 };
  assert.equal(exitAction(after, 3, now, cfg), null); // 25% below a 4x peak: hold
  assert.match(exitAction(after, 2.3, now, cfg).reason, /trailing stop/); // 42% below peak
  assert.equal(exitAction({ ...after, peak: 5.2 }, 5.1, now, cfg).reason, 'TP2 5.1x');
});

test('paper book: PnL across a TP1 and a trailing exit', async () => {
  const book = createBook(mkdtempSync(join(tmpdir(), 'ab-')));
  const ex = paperExecutor({ ...cfg, paperSlippage: 0 });
  const b = await ex.buy('T', 0.2, 1);
  book.add(newPosition({ token: 'T', symbol: 'ABC', costSol: 0.2, entryPrice: b.entryPrice }));
  assert.equal(book.has('T'), true);
  const pos = book.open[0];
  let s = await ex.sell(pos, 50, 2); // half at 2x -> 0.2 SOL out for 0.1 cost
  assert.ok(Math.abs(book.sold('T', 50, s.solOut, 'TP1') - 0.1) < 1e-9);
  s = await ex.sell(pos, 100, 3); // rest at 3x -> 0.3 out for 0.1 cost
  book.sold('T', 100, s.solOut, 'trail');
  assert.equal(book.open.length, 0);
  assert.ok(Math.abs(book.closed[0].pnlSol - 0.3) < 1e-9);
  assert.ok(Math.abs(book.dayPnl() - 0.3) < 1e-9);
  assert.equal(book.has('T'), true); // never re-bought
});

test('signing: a Jupiter-style v0 transaction gets a valid fee-payer signature', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const secret = b58encode(Buffer.concat([seed, pub]));
  assert.deepEqual(b58decode(secret), Buffer.concat([seed, pub]));
  const kp = loadKeypair(secret);
  // [1 sig slot][64 zero bytes][v0 msg: 0x80, header 1/0/1, 2 keys (payer, other), blockhash, 0 ix, 0 lookups]
  const msg = Buffer.concat([Buffer.from([0x80, 1, 0, 1, 2]), pub, Buffer.alloc(32, 7), Buffer.alloc(32, 9), Buffer.from([0, 0])]);
  const tx = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), msg]);
  const signed = Buffer.from(signTx(tx.toString('base64'), kp), 'base64');
  assert.ok(verify(null, msg, publicKey, signed.subarray(1, 65)));
  // A transaction paid by someone else is refused.
  const other = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), Buffer.from([0x80, 1, 0, 1, 2]), Buffer.alloc(32, 1), Buffer.alloc(32, 7), Buffer.alloc(32, 9), Buffer.from([0, 0])]);
  assert.throws(() => signTx(other.toString('base64'), kp), /not our wallet/);
});
