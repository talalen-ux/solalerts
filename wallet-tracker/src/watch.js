import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { rpcHttp, limiter, log, sleep } from './util.js';

/**
 * Read-only watch list for scout finds, on the free RPC only (no Helius credits): every `pollHours` each
 * watched wallet's new transactions are read and its trades tallied per token (SOL in, SOL out). Nothing
 * alerts. After `days` the wallet is dropped and its week is reported, so a human can decide whether to
 * track it for real. The free RPC keeps ~30h of history, so polling every 6h never misses a trade.
 */
const WSOL = 'So11111111111111111111111111111111111111112';

/** One transaction's effect on wallet `w`: [{ mint, tokens, sol }] for each token it bought or sold. */
export function tradesIn(tx, w) {
  if (!tx?.meta || tx.meta.err) return [];
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey))
    .concat(tx.meta.loadedAddresses?.writable || [], tx.meta.loadedAddresses?.readonly || []);
  const i = keys.indexOf(w);
  if (i < 0) return [];
  const bal = (list, wsol) => {
    const o = new Map();
    for (const b of list || []) if (b.owner === w && (b.mint === WSOL) === wsol) o.set(b.mint, (o.get(b.mint) || 0) + Number(b.uiTokenAmount?.uiAmount || 0));
    return o;
  };
  const pre = bal(tx.meta.preTokenBalances, false), post = bal(tx.meta.postTokenBalances, false);
  const mints = [...new Set([...pre.keys(), ...post.keys()])].filter((m) => (post.get(m) || 0) !== (pre.get(m) || 0));
  if (!mints.length) return [];
  const wsol = (bal(tx.meta.postTokenBalances, true).get(WSOL) || 0) - (bal(tx.meta.preTokenBalances, true).get(WSOL) || 0);
  const sol = (tx.meta.postBalances[i] - tx.meta.preBalances[i]) / 1e9 + wsol;
  return mints.map((m) => ({ mint: m, tokens: (post.get(m) || 0) - (pre.get(m) || 0), sol: sol / mints.length }));
}

/** Week summary from the per-token tally. */
export function summarize(w) {
  const toks = Object.values(w.tokens || {}).filter((t) => t.in > 0);
  const closed = toks.filter((t) => t.out > 0);
  const net = toks.reduce((s, t) => s + t.out - t.in, 0);
  const days = Math.max(1, (Date.now() - w.since) / 86400_000);
  return {
    tokens: toks.length,
    perDay: Math.round(toks.length / days),
    sold: closed.length,
    wins: closed.filter((t) => t.out > t.in).length,
    big: toks.filter((t) => t.out >= t.in * 3).length,
    netSol: Math.round(net * 100) / 100,
    spentSol: Math.round(toks.reduce((s, t) => s + t.in, 0) * 100) / 100,
  };
}

export function createWatch({ dataDir, rpcUrl, days = 7, max = 30, pollHours = 6 }) {
  const file = join(dataDir, 'watch.json');
  let list = {}; // address -> { name, since, note, lastSig, tokens: { mint: { in, out } } }
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  const save = () => {
    try { mkdirSync(dataDir, { recursive: true }); writeFileSync(file, JSON.stringify(list)); } catch (e) { log(`[watch] ${e.message}`); }
  };
  const limit = limiter(4);
  const rpc = (method, params) => limit(async () => {
    for (let i = 0; i < 4; i++) {
      try { return await rpcHttp(rpcUrl, method, params, 15_000); } catch { await sleep(800 * (i + 1)); }
    }
    return null;
  });

  /** Reads each watched wallet's transactions since the last poll and tallies its trades. */
  async function poll() {
    for (const [a, w] of Object.entries(list)) {
      const sigs = [];
      let before;
      for (let p = 0; p < 5; p++) {
        const page = await rpc('getSignaturesForAddress', [a, { limit: 1000, ...(before ? { before } : {}), ...(w.lastSig ? { until: w.lastSig } : {}) }]);
        if (!page?.length) break;
        sigs.push(...page);
        before = page[page.length - 1].signature;
        if (page.length < 1000) break;
      }
      if (!sigs.length) continue;
      // Wallets busier than ~5,000 tx in 6h are bots; the scout drops those, so a cap is fine here.
      const txs = await Promise.all(sigs.filter((s) => !s.err).slice(0, 600).map((s) => rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1 }])));
      w.tokens ||= {};
      for (const tx of txs) {
        for (const t of tradesIn(tx, a)) {
          const k = (w.tokens[t.mint] ||= { in: 0, out: 0 });
          if (t.tokens > 0 && t.sol < 0) k.in += -t.sol;
          else if (t.tokens < 0 && t.sol > 0) k.out += t.sol;
        }
      }
      w.lastSig = sigs[0].signature;
      w.polledAt = Date.now();
    }
    save();
  }

  let timer = null;
  return {
    has: (a) => !!list[a],
    get: (a) => list[a],
    entries: () => Object.entries(list),
    summarize,
    poll,
    get size() { return Object.keys(list).length; },
    /** Adds wallets not watched yet, up to `max` in total. Returns the addresses added. */
    add(wallets, note = '') {
      const added = [];
      for (const a of wallets) {
        if (list[a] || Object.keys(list).length >= max) continue;
        list[a] = { since: Date.now(), note, tokens: {} };
        added.push(a);
      }
      if (added.length) save();
      return added;
    },
    /** Removes and returns wallets watched for `days` or more, as [address, entry]. */
    expire(now = Date.now()) {
      const out = Object.entries(list).filter(([, w]) => now - w.since >= days * 86400_000);
      for (const [a] of out) delete list[a];
      if (out.length) save();
      return out;
    },
    start(onExpire) {
      const tick = async () => {
        try {
          if (Object.keys(list).length) await poll();
          const done = Object.keys(list).length ? this.expire() : [];
          if (done.length) onExpire(done);
        } catch (e) {
          log(`[watch] ${e.message}`);
        }
      };
      timer = setInterval(tick, pollHours * 3600_000);
      timer.unref?.();
      setTimeout(tick, 60_000).unref?.();
    },
  };
}
