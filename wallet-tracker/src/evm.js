import { RpcSocket, LruSet, limiter, log, sleep } from './util.js';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** Per-chain settings. `quotes`: tokens a buyer pays with -> [symbol, decimals]. */
export const CHAINS = {
  ethereum: {
    native: 'ETH',
    explorer: 'https://etherscan.io',
    quotes: {
      '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': ['ETH', 18], // WETH
      '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': ['USDC', 6],
      '0xdac17f958d2ee523a2206206994597c13d831ec7': ['USDT', 6],
      '0x6b175474e89094c44da98b954eedeac495271d0f': ['DAI', 18],
      '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d': ['USD1', 18],
    },
  },
  base: {
    native: 'ETH',
    explorer: 'https://basescan.org',
    quotes: {
      '0x4200000000000000000000000000000000000006': ['ETH', 18], // WETH
      '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': ['USDC', 6],
      '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca': ['USDbC', 6],
      '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': ['USDT', 6],
    },
  },
  bsc: {
    native: 'BNB',
    explorer: 'https://bscscan.com',
    quotes: {
      '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': ['BNB', 18], // WBNB
      '0x55d398326f99059ff775485246999027b3197955': ['USDT', 18],
      '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': ['USDC', 18],
      '0xe9e7cea3dedca5984780bafc599bd69add087d56': ['BUSD', 18],
      '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d': ['USD1', 18],
    },
  },
};

const pad = (a) => '0x' + a.slice(2).padStart(64, '0');
const unpad = (t) => '0x' + t.slice(26).toLowerCase();
const toNum = (raw, dec) => Number(raw) / 10 ** dec;

const WITHDRAWAL = '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65'; // WETH Withdrawal(src, wad)
const WRAPPED = { ethereum: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', base: '0x4200000000000000000000000000000000000006', bsc: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c' };

/**
 * Decide what `wallet` traded in a mined tx. `tx`/`receipt` are the raw RPC objects.
 * `decimalsOf(token)` resolves a token's decimals (async, cached by caller).
 * Returns { side: 'buy' | 'sell', token, amount, spent, soldPct? } or null; `spent` is the
 * quote side (paid for a buy, received for a sell).
 */
export async function parseEvmTrade(chain, tx, receipt, wallet, decimalsOf, balanceBefore) {
  if (receipt.status !== '0x1') return null;
  const cfg = CHAINS[chain];
  const fromWallet = tx.from.toLowerCase() === wallet;
  const net = new Map(); // token -> BigInt net change for wallet
  let unwrapped = 0n; // WETH unwrapped in the tx (native paid out by a router on sells)
  for (const l of receipt.logs) {
    if (l.topics[0] === WITHDRAWAL && l.address.toLowerCase() === WRAPPED[chain]) unwrapped += BigInt(l.data.slice(0, 66));
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3 || l.data === '0x') continue;
    const from = unpad(l.topics[1]);
    const to = unpad(l.topics[2]);
    if (from !== wallet && to !== wallet) continue;
    const token = l.address.toLowerCase();
    const v = BigInt(l.data.slice(0, 66));
    net.set(token, (net.get(token) || 0n) + (to === wallet ? v : 0n) - (from === wallet ? v : 0n));
  }

  let gained = null;
  let lost = null;
  for (const [t, d] of net) {
    if (cfg.quotes[t]) continue;
    if (d > 0n && (!gained || d > net.get(gained))) gained = t;
    if (d < 0n && (!lost || d < net.get(lost))) lost = t;
  }

  // Quote token movements for the wallet (sign: + received, - paid).
  let quote = null;
  for (const [t, d] of net) {
    if (!cfg.quotes[t] || d === 0n) continue;
    const [sym, dec] = cfg.quotes[t];
    quote = { amount: (d > 0n ? 1 : -1) * toNum(d > 0n ? d : -d, dec), symbol: sym };
    break;
  }

  if (gained) {
    // Paid with: native value, else a quote token, else any other token (token->token).
    let spent = null;
    const value = fromWallet ? BigInt(tx.value) : 0n;
    if (value > 0n) spent = { amount: toNum(value, 18), symbol: cfg.native };
    else if (quote && quote.amount < 0) spent = { amount: -quote.amount, symbol: quote.symbol };
    else if (lost) spent = { amount: toNum(-net.get(lost), await decimalsOf(lost)), symbol: null, token: lost };
    if (!spent) return null; // tokens arrived with nothing paid: transfer / airdrop
    return { side: 'buy', chain, wallet, token: gained, amount: toNum(net.get(gained), await decimalsOf(gained)), spent };
  }

  if (lost) {
    // Received: a quote token, else native unwrapped by the router (only when the wallet sent the tx).
    let spent = null;
    if (quote && quote.amount > 0) spent = quote;
    else if (fromWallet && unwrapped > 0n) spent = { amount: toNum(unwrapped, 18), symbol: cfg.native };
    if (!spent) return null; // tokens left with nothing back: transfer out
    const dec = await decimalsOf(lost);
    const sold = toNum(-net.get(lost), dec);
    let soldPct = null;
    if (balanceBefore) {
      const pre = await balanceBefore(lost).catch(() => null);
      if (pre) soldPct = Math.min(100, (sold / toNum(pre, dec)) * 100);
    }
    return { side: 'sell', chain, wallet, token: lost, amount: sold, soldPct, spent };
  }
  return null;
}

/** Decode an ABI `string` (or legacy bytes32) return value. */
export function decodeString(hex) {
  if (!hex || hex === '0x') return null;
  const b = Buffer.from(hex.slice(2), 'hex');
  if (b.length === 32) return b.toString('utf8').replace(/\0+$/, '') || null;
  if (b.length < 64) return null;
  const off = Number(BigInt('0x' + b.subarray(0, 32).toString('hex')));
  const len = Number(BigInt('0x' + b.subarray(off, off + 32).toString('hex')));
  return b.subarray(off + 32, off + 32 + len).toString('utf8') || null;
}

/** A transaction and its receipt. The node can announce a trade a moment before it can serve it: ask again, don't drop it. */
export async function fetchPair(request, hash, waitMs = 400) {
  for (let i = 0; i < 5; i++) {
    if (i) await sleep(waitMs * i);
    try {
      const pair = await Promise.all([request('eth_getTransactionByHash', [hash]), request('eth_getTransactionReceipt', [hash])]);
      if (pair[0] && pair[1]) return pair;
    } catch (e) {
      if (i === 4) throw e;
    }
  }
  return null;
}

/**
 * Streams buys and sells on one EVM chain: two eth_subscribe("logs") filters for ERC-20
 * Transfer events to / from any tracked wallet (one topic filter each covers all of them), then one
 * tx + receipt fetch per hit over the same socket.
 */
export function startEvm({ chain, wsUrl, wallets, onBuy, concurrency = 8 }) {
  const seen = new LruSet();
  const limit = limiter(concurrency);
  const decimals = new Map();
  const addrs = [...wallets.keys()];
  const sock = new RpcSocket(wsUrl, {
    name: chain,
    onOpen: async (s) => {
      const padded = addrs.map(pad);
      await s.request('eth_subscribe', ['logs', { topics: [TRANSFER, null, padded] }]); // tokens in (buys)
      await s.request('eth_subscribe', ['logs', { topics: [TRANSFER, padded] }]); // tokens out (sells)
      log(`[${chain}] watching ${addrs.length} wallets`);
    },
  });

  const call = (to, data, block = 'latest') => sock.request('eth_call', [{ to, data }, block]);
  const decimalsOf = async (t) => {
    if (!decimals.has(t)) {
      decimals.set(
        t,
        call(t, '0x313ce567').then((r) => Number(BigInt(r)), () => 18)
      );
    }
    return decimals.get(t);
  };
  const symbolOf = (t) => call(t, '0x95d89b41').then(decodeString, () => null);
  const nameOf = (t) => call(t, '0x06fdde03').then(decodeString, () => null);
  const supplyOf = async (t) => {
    const [raw, dec] = await Promise.all([call(t, '0x18160ddd').then(BigInt), decimalsOf(t)]);
    return toNum(raw, dec);
  };

  const handle = async (hash, hinted) => {
    const pair = await fetchPair((m, p) => sock.request(m, p), hash);
    if (!pair) return log(`[${chain}] ${hash.slice(0, 10)}: the node never returned this trade`);
    const [tx, receipt] = pair;
    for (const w of hinted) {
      // Balance at the previous block, for "sold N%" on sells.
      const before = (t) =>
        call(t, '0x70a08231' + w.slice(2).padStart(64, '0'), '0x' + (BigInt(receipt.blockNumber) - 1n).toString(16)).then(BigInt);
      const buy = await parseEvmTrade(chain, tx, receipt, w, decimalsOf, before);
      if (!buy) continue;
      if (buy.spent.token) buy.spent.symbol = (await symbolOf(buy.spent.token)) || 'tokens';
      onBuy({ ...buy, sig: hash, name: wallets.get(w), detectedAt: Date.now(), meta: { symbolOf, nameOf, supplyOf } });
    }
  };

  // Several Transfer logs of one tx arrive together; batch them per tx hash.
  const batch = new Map();
  sock.on('notification', (p) => {
    const l = p?.result;
    if (!l?.transactionHash || l.removed) return;
    const w = [unpad(l.topics[2] || '0x'), unpad(l.topics[1] || '0x')].find((a) => wallets.has(a));
    if (!w || !seen.add(`${l.transactionHash}:${w}`)) return;
    let set = batch.get(l.transactionHash);
    if (!set) {
      batch.set(l.transactionHash, (set = new Set()));
      setImmediate(() => {
        batch.delete(l.transactionHash);
        limit(() => handle(l.transactionHash, set)).catch((e) =>
          log(`[${chain}] ${l.transactionHash.slice(0, 10)} failed: ${e.message}`)
        );
      });
    }
    set.add(w);
  });
  return sock;
}
