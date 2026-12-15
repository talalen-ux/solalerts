import { RpcSocket, LruSet, limiter, log } from './util.js';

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

/**
 * Decide what `wallet` bought in a mined tx. `tx`/`receipt` are the raw RPC objects.
 * `decimalsOf(token)` resolves a token's decimals (async, cached by caller).
 */
export async function parseEvmBuy(chain, tx, receipt, wallet, decimalsOf) {
  if (receipt.status !== '0x1') return null;
  const cfg = CHAINS[chain];
  const net = new Map(); // token -> BigInt net change for wallet
  for (const l of receipt.logs) {
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3 || l.data === '0x') continue;
    const from = unpad(l.topics[1]);
    const to = unpad(l.topics[2]);
    if (from !== wallet && to !== wallet) continue;
    const token = l.address.toLowerCase();
    const v = BigInt(l.data.slice(0, 66));
    net.set(token, (net.get(token) || 0n) + (to === wallet ? v : 0n) - (from === wallet ? v : 0n));
  }

  // Bought = largest non-quote gain (by raw units, decimals resolved after).
  let token = null;
  for (const [t, d] of net) if (!cfg.quotes[t] && d > 0n && (!token || d > net.get(token))) token = t;
  if (!token) return null;

  // Paid with: native value sent by the wallet, else a quote token, else any other token.
  let spent = null;
  const value = tx.from.toLowerCase() === wallet ? BigInt(tx.value) : 0n;
  if (value > 0n) spent = { amount: toNum(value, 18), symbol: cfg.native };
  else {
    for (const [t, d] of net) {
      if (d >= 0n) continue;
      if (cfg.quotes[t]) {
        const [sym, dec] = cfg.quotes[t];
        spent = { amount: toNum(-d, dec), symbol: sym };
        break;
      }
      spent ||= { amount: toNum(-d, await decimalsOf(t)), symbol: null, token: t };
    }
  }
  if (!spent) return null; // tokens arrived with nothing paid: transfer / airdrop

  return { chain, wallet, token, amount: toNum(net.get(token), await decimalsOf(token)), spent };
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

/**
 * Streams buys on one EVM chain: a single eth_subscribe("logs") for ERC-20 Transfer
 * events *to* any tracked wallet (one topic filter covers all of them), then one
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
      await s.request('eth_subscribe', ['logs', { topics: [TRANSFER, null, addrs.map(pad)] }]);
      log(`[${chain}] watching ${addrs.length} wallets`);
    },
  });

  const call = (to, data) => sock.request('eth_call', [{ to, data }, 'latest']);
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

  const handle = async (hash, hinted) => {
    const [tx, receipt] = await Promise.all([
      sock.request('eth_getTransactionByHash', [hash]),
      sock.request('eth_getTransactionReceipt', [hash]),
    ]);
    if (!tx || !receipt) return;
    for (const w of hinted) {
      const buy = await parseEvmBuy(chain, tx, receipt, w, decimalsOf);
      if (!buy) continue;
      if (buy.spent.token) buy.spent.symbol = (await symbolOf(buy.spent.token)) || 'tokens';
      onBuy({ ...buy, sig: hash, name: wallets.get(w), detectedAt: Date.now(), meta: { symbolOf, nameOf } });
    }
  };

  // Several Transfer logs of one tx arrive together; batch them per tx hash.
  const batch = new Map();
  sock.on('notification', (p) => {
    const l = p?.result;
    if (!l?.transactionHash || l.removed) return;
    const w = unpad(l.topics[2]);
    if (!wallets.has(w) || !seen.add(`${l.transactionHash}:${w}`)) return;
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
