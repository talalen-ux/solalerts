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

const keyOf = (k) => (typeof k === 'string' ? k : k.pubkey);

/**
 * Work out what `wallet` bought in a parsed transaction (jsonParsed / getTransaction shape).
 * Returns null if it isn't a buy (no non-quote token gained, or nothing was paid).
 */
export function parseSolanaBuy(tx, wallet, { minSpendSol = 0.001 } = {}) {
  const meta = tx?.meta;
  if (!meta || meta.err) return null;
  const msg = tx.transaction.message;
  const keys = msg.accountKeys.map(keyOf);
  // v0 transactions not in jsonParsed form keep looked-up keys in meta.loadedAddresses.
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
  const deltas = new Map(); // mint -> { delta, decimals }
  const add = (b, sign) => {
    if (b.owner !== wallet) return;
    const amt = Number(b.uiTokenAmount.uiAmountString ?? b.uiTokenAmount.uiAmount ?? 0);
    const d = deltas.get(b.mint) || { delta: 0, decimals: b.uiTokenAmount.decimals };
    d.delta += sign * amt;
    deltas.set(b.mint, d);
  };
  for (const b of meta.preTokenBalances || []) add(b, -1);
  for (const b of meta.postTokenBalances || []) add(b, +1);

  // Largest non-quote token gained = the token bought.
  let bought = null;
  for (const [mint, d] of deltas) {
    if (QUOTES.has(mint) || d.delta <= 0) continue;
    if (!bought || d.delta > bought.amount) bought = { mint, amount: d.delta, decimals: d.decimals };
  }
  if (!bought) return null;

  // What was paid: SOL (native + wrapped) or a stablecoin.
  const solSpent = -(solDelta + (deltas.get(WSOL)?.delta || 0));
  let spent = null;
  if (solSpent >= minSpendSol) spent = { amount: solSpent, symbol: 'SOL' };
  // A stablecoin outflow wins over SOL (the SOL change is then just fees/rent).
  for (const [mint, sym] of QUOTES) {
    const d = deltas.get(mint)?.delta || 0;
    if (mint !== WSOL && d < 0) {
      spent = { amount: -d, symbol: sym };
      break;
    }
  }
  if (!spent) return null; // token arrived without payment: transfer / airdrop

  return { chain: 'solana', wallet, token: bought.mint, amount: bought.amount, spent };
}

/**
 * Streams Solana buys for the given wallets.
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
      const buy = parseSolanaBuy(tx, w);
      if (buy && seen.add(`${sig}:${w}`)) onBuy({ ...buy, sig, name: wallets.get(w), detectedAt: Date.now() });
    }
  };

  const fetchTx = async (sig, wallet) => {
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        const tx = await rpcHttp(httpUrl, 'getTransaction', [
          sig,
          { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 },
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
            maxSupportedTransactionVersion: 0,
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
      // Subscribe in parallel; providers handle hundreds of subs on one socket.
      await Promise.all(
        addrs.map(async (a) => {
          const id = await s.request('logsSubscribe', [{ mentions: [a] }, { commitment: 'confirmed' }]);
          subToWallet.set(id, a);
        })
      );
      log(`[solana] watching ${addrs.length} wallets`);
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
