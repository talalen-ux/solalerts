import { test } from 'node:test';
import assert from 'node:assert/strict';
import { associatedTokenAccount, b58decode, b58encode, holderStats, dumpRisk } from '../src/devcheck.js';

test('associated token account matches a real on-chain account', () => {
  // Token-2022 pump.fun mint, holder and ATA taken from a rugcheck report.
  assert.equal(
    associatedTokenAccount('95Kxj5UkAcRAXsF9S4vCdMYKJaTWNAtakP9DEw4bCWaS', '9hPvbbQCeiYQuubqjaGUhu8QJZ8Bt9kGomaBukRvpump', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),
    '5u2nbSzCaaUV6PppfXDRPjjbtBPqF87xGjqSGKkWYWF3',
  );
});

test('base58 round trip keeps leading zeros', () => {
  const s = '11So11111111111111111111111111111111111111112'.slice(1);
  assert.equal(b58encode(b58decode(s)), s);
});

const DEV = '95Kxj5UkAcRAXsF9S4vCdMYKJaTWNAtakP9DEw4bCWaS'; // a real wallet address (on the curve)
const report = {
  creator: DEV,
  detectedAt: new Date().toISOString(),
  creatorBalance: 0,
  token: { supply: 1_000_000_000_000_000, decimals: 6 },
  markets: [{ pubkey: 'CURVE', marketType: 'pump_fun' }],
  knownAccounts: { CURVE: { type: 'AMM' } },
  topHolders: [
    { owner: 'CURVE', address: 'x', pct: 60 },
    { owner: 'A', address: 'a', pct: 10, insider: true },
    { owner: 'B', address: 'b', pct: 8, insider: true },
    { owner: 'C', address: 'c', pct: 5 },
  ],
};

test('holder stats leave the curve out and add up insiders', () => {
  const h = holderStats(report);
  assert.equal(h.top10Pct, 23);
  assert.equal(h.insiderPct, 18);
  assert.equal(h.devPct, 0);
});

test('dump risk: dev sold everything is a warning', () => {
  const r = dumpRisk(holderStats(report), { peak: 40_000_000, txs: 2 });
  assert.equal(r.warn, true);
  assert.match(r.line, /^⚠️ Dev sold 100% of his 4%/);
  assert.match(r.line, /Insiders hold 18%/);
});

test('dump risk: dev still holding and spread-out holders is calm', () => {
  const h = { ...holderStats({ ...report, creatorBalance: 20_000_000 * 1e6, topHolders: [{ owner: 'C', address: 'c', pct: 5 }] }) };
  const r = dumpRisk(h, { peak: 20_000_000, txs: 1 });
  assert.equal(r.warn, false);
  assert.equal(r.line, '👤 Dev holds 2%, not sold · Top 10 hold 5%');
});

test("dump risk: dev who never bought", () => {
  const r = dumpRisk(holderStats({ ...report, topHolders: [] }), { peak: 0, txs: 0 });
  assert.equal(r.line, "👤 Dev didn't buy");
});

test('a program account named as creator is ignored, and old tokens never say "didn\'t buy"', () => {
  const pda = holderStats({ ...report, creator: '5u2nbSzCaaUV6PppfXDRPjjbtBPqF87xGjqSGKkWYWF3' });
  assert.equal(pda.creator, null);
  assert.equal(pda.devPct, null);
  const old = holderStats({ ...report, topHolders: [], detectedAt: '2026-02-13T02:50:10Z' });
  assert.equal(dumpRisk(old, { peak: 0, txs: 0 }).line, '👤 Dev holds 0%');
});

test('clean spread: spread-out holders, dev out, no insiders, no whale', () => {
  const holders = Array.from({ length: 10 }, (_, i) => ({ owner: `H${i}`, address: `h${i}`, pct: 2.5 }));
  const r = dumpRisk(holderStats({ ...report, topHolders: holders }), { peak: 0, txs: 0 });
  assert.equal(r.clean, true);
  assert.match(r.line, /^✅ Clean spread · .*Top 10 hold 25%/);
});

test('not a clean spread: one whale, or insiders, or top 10 too high', () => {
  const whale = [{ owner: 'W', address: 'w', pct: 12 }, ...Array.from({ length: 5 }, (_, i) => ({ owner: `H${i}`, address: `h${i}`, pct: 2 }))];
  assert.equal(dumpRisk(holderStats({ ...report, topHolders: whale }), { peak: 0, txs: 0 }).clean, false);
  assert.equal(dumpRisk(holderStats(report), { peak: 0, txs: 0 }).clean, false); // insiders 18%
  const heavy = Array.from({ length: 10 }, (_, i) => ({ owner: `H${i}`, address: `h${i}`, pct: 3.5 }));
  const r = dumpRisk(holderStats({ ...report, topHolders: heavy }), { peak: 0, txs: 0 });
  assert.equal(r.clean, false);
  assert.match(r.line, /^👤 /);
});
