import { RpcSocket, LruSet, limiter, rpcHttp, sleep, log } from './util.js';

const WSOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const USD1 = 'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB';
// Tokens a buyer pays *with*. Receiving these is never treated as a buy.
const QUOTES = new Map([
  [WSOL, 'SOL'],
  [USDC, 'USDC'],
  [USDT, 'USDT'],
  [USD1, 'USD1'],
]);

const SUB_BATCH = Number(process.env.SOLANA_SUB_BATCH || 5);
const SUB_GAP_MS = Number(process.env.SOLANA_SUB_GAP_MS || 600);

const keyOf = (k) => (typeof k === 'string' ? k : k.pubkey);

/**
 * Work out what `wallet` traded in a parsed transaction (jsonParsed / getTransaction shape).
 * Returns { side: 'buy' | 'sell', token, amount, spent, soldPct? } or null.
 * `spent` is the quote side: what was paid for a buy, or received for a sell.
 * Token arriving or leaving with nothing paid/received (transfers, airdrops) gives null.
 */
export function parseSolanaTrade(tx, wallet, { minQuoteSol = 0.001 } = {}) {
  const meta = tx?.meta;
  if (!meta || meta.err) return null;
  const msg = tx.transaction.message;
  const keys = msg.accountKeys.map(keyOf);
  // Non-jsonParsed v0/v1 transactions keep looked-up keys in meta.loadedAddresses.
  if (meta.loadedAddresses && keys.length < meta.preBalances.length) {
    keys.push(...meta.loadedAddresses.writable, ...meta.loadedAddresses.readonly);
  }

  // Native SOL change (fee added back when the wallet paid it).
  const idx = keys.indexOf(wallet);
  let solDelta = 0;
  if (idx >= 0) {
    solDelta = (meta.postBalances[idx] - meta.preBalances[idx]) / 1e9;
    if (idx === 0) solDelta += meta.fee / 1e9;
  }

  // Token changes for accounts owned by the wallet.
  const deltas = new Map(); // mint -> { delta, pre }
  const add = (b, sign) => {
    if (b.owner !== wallet) return;
    const amt = Number(b.uiTokenAmount.uiAmountString ?? b.uiTokenAmount.uiAmount ?? 0);
    const d = deltas.get(b.mint) || { delta: 0, pre: 0 };
    d.delta += sign * amt;
    if (sign < 0) d.pre += amt;
    deltas.set(b.mint, d);
  };
  for (const b of meta.preTokenBalances || []) add(b, -1);
  for (const b of meta.postTokenBalances || []) add(b, +1);

  // Quote-side flow: + = wallet received, - = wallet paid. A stablecoin move wins
  // over SOL (the SOL change is then just fees/rent).
  let quote = null;
  for (const [mint, sym] of QUOTES) {
    const d = deltas.get(mint)?.delta || 0;
    if (mint !== WSOL && d !== 0) {
      quote = { amount: d, symbol: sym };
      break;
    }
  }
  if (!quote) {
    const sol = solDelta + (deltas.get(WSOL)?.delta || 0);
    if (Math.abs(sol) >= minQuoteSol) quote = { amount: sol, symbol: 'SOL' };
  }
  if (!quote) return null;

  // Largest non-quote token gained (buy) or lost (sell).
  let gained = null;
  let lost = null;
  for (const [mint, d] of deltas) {
    if (QUOTES.has(mint)) continue;
    if (d.delta > 0 && (!gained || d.delta > gained.d.delta)) gained = { mint, d };
    if (d.delta < 0 && (!lost || d.delta < lost.d.delta)) lost = { mint, d };
  }

  if (gained && quote.amount < 0) {
    return { side: 'buy', chain: 'solana', wallet, token: gained.mint, amount: gained.d.delta, spent: { amount: -quote.amount, symbol: quote.symbol } };
  }
  if (lost && !gained && quote.amount > 0) {
    const sold = -lost.d.delta;
    const soldPct = lost.d.pre > 0 ? Math.min(100, (sold / lost.d.pre) * 100) : null;
    return { side: 'sell', chain: 'solana', wallet, token: lost.mint, amount: sold, soldPct, spent: { amount: quote.amount, symbol: quote.symbol } };
  }
  return null;
}

/** Buy-only view of parseSolanaTrade (kept for callers/tests that want just buys). */
export function parseSolanaBuy(tx, wallet, opts) {
  const t = parseSolanaTrade(tx, wallet, opts);
  return t?.side === 'buy' ? t : null;
}

/**
 * Streams Solana buys and sells for the given wallets.
 *
 * Mode "logs" (works with any RPC): one logsSubscribe per wallet on a single socket,
 * then a getTransaction per hit (retried until the RPC has it).
 * Mode "helius" (fastest, Helius Atlas/enhanced WS): a single transactionSubscribe
 * covering every wallet; the full transaction is pushed so there is no extra fetch.
 */
export function startSolana({ wallets, wsUrl, httpUrl, mode, onBuy, concurrency = 16 }) {
  const seen = new LruSet();
  const limit = limiter(concurrency);
  const addrs = [...wallets.keys()];

  const handleTx = (sig, tx, hint) => {
    const candidates = hint ? [hint] : addrs;
    // With transactionSubscribe we don't know which wallet matched; check those present.
    const keys = hint ? null : new Set(tx.transaction.message.accountKeys.map(keyOf));
    for (const w of candidates) {
      if (keys && !keys.has(w)) continue;
      const buy = parseSolanaTrade(tx, w);
      if (buy && seen.add(`${sig}:${w}`)) onBuy({ ...buy, sig, name: wallets.get(w), detectedAt: Date.now() });
    }
  };

  const fetchTx = async (sig, wallet) => {
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        const tx = await rpcHttp(httpUrl, 'getTransaction', [
          sig,
          { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 1 },
        ]);
        if (tx) return handleTx(sig, tx, wallet);
      } catch (e) {
        if (attempt === 11) log(`[solana] getTransaction ${sig.slice(0, 8)} failed: ${e.message}`);
      }
      await sleep(attempt < 4 ? 150 : 500);
    }
  };

  if (mode === 'helius') {
    const sock = new RpcSocket(wsUrl, {
      name: 'solana/helius',
      onOpen: async (s) => {
        await s.request('transactionSubscribe', [
          { accountInclude: addrs, failed: false, vote: false },
          {
            commitment: 'processed',
            encoding: 'jsonParsed',
            transactionDetails: 'full',
            maxSupportedTransactionVersion: 1,
          },
        ]);
        log(`[solana/helius] watching ${addrs.length} wallets`);
      },
    });
    sock.on('notification', (p) => {
      const r = p?.result;
      if (!r?.transaction || !seen.add(r.signature)) return;
      try {
        handleTx(r.signature, r.transaction);
      } catch (e) {
        log(`[solana] parse error ${r.signature}: ${e.message}`);
      }
    });
    return sock;
  }

  const subToWallet = new Map();
  const sock = new RpcSocket(wsUrl, {
    name: 'solana',
    onOpen: async (s) => {
      subToWallet.clear();
      const ws = s.ws; // stop this loop if the socket reconnects underneath us
      // Paced (free RPC plans allow ~10 req/s); failures are retried, never fatal.
      let todo = addrs;
      for (let round = 0; todo.length && round < 20; round++) {
        const failed = [];
        let lastErr;
        for (let i = 0; i < todo.length; i += SUB_BATCH) {
          if (s.ws !== ws) return;
          await Promise.all(
            todo.slice(i, i + SUB_BATCH).map(async (a) => {
              try {
                const id = await s.request('logsSubscribe', [{ mentions: [a] }, { commitment: 'confirmed' }]);
                if (s.ws === ws) subToWallet.set(id, a);
              } catch (e) {
                failed.push(a);
                lastErr = e.message;
              }
            })
          );
          await sleep(SUB_GAP_MS);
        }
        if (failed.length) log(`[solana] ${failed.length} subscriptions failed (${lastErr}), retrying`);
        todo = failed;
        if (todo.length) await sleep(2000);
      }
      if (s.ws === ws) log(`[solana] watching ${subToWallet.size}/${addrs.length} wallets`);
    },
  });
  sock.on('notification', (p, method) => {
    if (method !== 'logsNotification') return;
    const v = p.result.value;
    const wallet = subToWallet.get(p.subscription);
    if (!wallet || v.err || !seen.add(`${v.signature}#${wallet}`)) return;
    // Cheap pre-filter: skip txs with no token program activity at all.
    if (!v.logs.some((l) => l.includes('Tokenkeg') || l.includes('TokenzQd'))) return;
    limit(() => fetchTx(v.signature, wallet));
  });
  return sock;
}
