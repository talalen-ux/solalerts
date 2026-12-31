import { fetchJson, rpcHttp, log } from './util.js';

const DS_CHAIN = { solana: 'solana', ethereum: 'ethereum', base: 'base', bsc: 'bsc' };
const CG_ID = { SOL: 'solana', ETH: 'ethereum', BNB: 'binancecoin' };

/** USD prices of the native coins, refreshed in the background (never on the alert path). */
export const nativeUsd = { SOL: 0, ETH: 0, BNB: 0, USDC: 1, USDT: 1, DAI: 1, USD1: 1, USDbC: 1, BUSD: 1 };
/** { SOL, ETH, BNB } in USD: CoinGecko, then Coinbase for whatever is missing (CoinGecko often limits shared hosts). */
export async function nativePrices(get = fetchJson) {
  const out = {};
  const j = await get(`https://api.coingecko.com/api/v3/simple/price?ids=${Object.values(CG_ID).join(',')}&vs_currencies=usd`, { timeout: 5000 }).catch(() => null);
  await Promise.all(Object.entries(CG_ID).map(async ([sym, id]) => {
    const usd = j?.[id]?.usd || Number((await get(`https://api.coinbase.com/v2/prices/${sym}-USD/spot`, { timeout: 5000 }).catch(() => null))?.data?.amount);
    if (usd > 0) out[sym] = usd;
  }));
  return out;
}
export function startPriceFeed(everyMs = 60_000) {
  const tick = async () => {
    const now = await nativePrices();
    Object.assign(nativeUsd, now);
    if (Object.keys(now).length < 3) log(`[prices] no price for ${Object.keys(CG_ID).filter((s) => !now[s]).join(', ')} this minute`);
  };
  tick();
  setInterval(tick, everyMs).unref();
}

const CURVE_DEX = new Set(['pumpfun', 'meteoradbc', 'launchlab', 'moonshot', 'boopfun']);
const cache = new Map(); // `${chain}:${token}` -> { at, info }
const CACHE_MS = 20_000;

/** Best-effort token info: name, symbol, price, mcap, liquidity, pair age. */
export async function tokenInfo(chain, token, { solanaHttpUrl, evmMeta } = {}) {
  const key = `${chain}:${token}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.info;

  const ds = await fetchJson(`https://api.dexscreener.com/tokens/v1/${DS_CHAIN[chain]}/${token}`, { timeout: 2500 }).catch(() => null);
  const pairs = Array.isArray(ds) ? ds.filter((p) => p.baseToken?.address?.toLowerCase() === token.toLowerCase()) : [];
  // RPC metadata lookup (DAS getAsset costs Helius credits) only when DexScreener doesn't know the token.
  const fallback = pairs.length ? null : await metaFallback(chain, token, { solanaHttpUrl, evmMeta });
  let info = { name: fallback?.name, symbol: fallback?.symbol };
  if (pairs.length) {
    const p = pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
    info = {
      name: p.baseToken.name || info.name,
      symbol: p.baseToken.symbol || info.symbol,
      priceUsd: Number(p.priceUsd) || null,
      mcap: p.marketCap || p.fdv || null,
      liquidity: p.liquidity?.usd || null,
      pairCreatedAt: p.pairCreatedAt || null,
      dex: p.dexId,
      change1h: p.priceChange?.h1,
      vol1h: p.volume?.h1 ?? null,
      twitter: p.info?.socials?.find((s) => s.type === 'twitter')?.url,
      // Any X / Telegram / website listed. Known = DexScreener had a pair, so "no socials" is real.
      hasSocials: !!(p.info?.socials?.length || p.info?.websites?.length),
      known: true,
    };
  }
  // Still on a launchpad bonding curve (not graduated to a DEX pool yet). A pump.fun mint with no
  // DexScreener pair at all is also on the curve.
  info.onCurve = CURVE_DEX.has(info.dex) || (chain === 'solana' && !pairs.length && /pump$|bonk$/.test(token));
  cache.set(key, { at: Date.now(), info });
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return info;
}

async function metaFallback(chain, token, { solanaHttpUrl, evmMeta }) {
  try {
    if (chain === 'solana') {
      // DAS getAsset (Helius and most paid RPCs). Ignored if unsupported.
      const a = await rpcHttp(solanaHttpUrl, 'getAsset', { id: token }, 2500);
      const m = a?.content?.metadata;
      return m ? { name: m.name, symbol: m.symbol } : null;
    }
    if (evmMeta) {
      const [name, symbol] = await Promise.all([evmMeta.nameOf(token), evmMeta.symbolOf(token)]);
      return { name, symbol };
    }
  } catch {}
  return null;
}

/** Current USD price for many tokens on one chain (DexScreener, 30 per request). */
export async function pricesFor(chain, tokens) {
  const out = new Map();
  for (let i = 0; i < tokens.length; i += 30) {
    const chunk = tokens.slice(i, i + 30);
    const pairs = await fetchJson(`https://api.dexscreener.com/tokens/v1/${DS_CHAIN[chain]}/${chunk.join(',')}`, { timeout: 8000 });
    const best = new Map(); // token(lower) -> pair with most liquidity
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const t = p.baseToken?.address?.toLowerCase();
      if (!t || !(Number(p.priceUsd) > 0)) continue;
      if (!best.has(t) || (p.liquidity?.usd || 0) > (best.get(t).liquidity?.usd || 0)) best.set(t, p);
    }
    for (const t of chunk) {
      const p = best.get(t.toLowerCase());
      if (p) out.set(t, Number(p.priceUsd));
    }
  }
  return out;
}

const supplyCache = new Map();
/** Total supply (UI units). pump.fun mints are always 1B; others cost one cheap RPC call, cached. */
export async function tokenSupply(chain, token, { solanaHttpUrl, evmMeta } = {}) {
  if (chain === 'solana' && token.endsWith('pump')) return 1e9;
  const key = `${chain}:${token}`;
  if (!supplyCache.has(key)) {
    const p = (async () => {
      if (chain === 'solana') {
        const r = await rpcHttp(solanaHttpUrl, 'getTokenSupply', [token], 2500);
        return Number(r?.value?.uiAmountString) || null;
      }
      return evmMeta ? await evmMeta.supplyOf(token) : null;
    })().catch(() => null);
    supplyCache.set(key, p);
    if (supplyCache.size > 5000) supplyCache.delete(supplyCache.keys().next().value);
  }
  return supplyCache.get(key);
}

/**
 * One DexScreener request per 30 tokens: price plus what follow-up replies need
 * (socials, curve/graduated, 5-minute buys/sells, 1h change). Map token -> snapshot.
 */
export async function marketFor(chain, tokens) {
  const out = new Map();
  for (let i = 0; i < tokens.length; i += 30) {
    const chunk = tokens.slice(i, i + 30);
    const pairs = await fetchJson(`https://api.dexscreener.com/tokens/v1/${DS_CHAIN[chain]}/${chunk.join(',')}`, { timeout: 8000 });
    const best = new Map();
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const t = p.baseToken?.address?.toLowerCase();
      if (!t || !(Number(p.priceUsd) > 0)) continue;
      if (!best.has(t) || (p.liquidity?.usd || 0) > (best.get(t).liquidity?.usd || 0)) best.set(t, p);
    }
    for (const t of chunk) {
      const p = best.get(t.toLowerCase());
      if (!p) continue;
      out.set(t, {
        price: Number(p.priceUsd),
        mcap: p.marketCap || p.fdv || null,
        liquidity: p.liquidity?.usd || null,
        dex: p.dexId,
        onCurve: CURVE_DEX.has(p.dexId),
        hasSocials: !!(p.info?.socials?.length || p.info?.websites?.length),
        twitter: p.info?.socials?.find((s) => s.type === 'twitter')?.url,
        buys5m: p.txns?.m5?.buys ?? null,
        sells5m: p.txns?.m5?.sells ?? null,
        change1h: p.priceChange?.h1 ?? null,
      });
    }
  }
  return out;
}

const copyCache = new Map();
/**
 * Copycat check: is there an older or much bigger token on the same chain with the same ticker?
 * (Copies of a running token pump briefly and die; 2026-12-17: the copy DMR and two copy GEORGEs.)
 * Returns { symbol, mcap, address } of the original, or null.
 */
export async function copycatOf(chain, token, symbol, { liquidity = 0, pairCreatedAt = 0, mcap = 0 } = {}) {
  if (!symbol || symbol.length < 2) return null;
  const key = `${chain}:${symbol.toLowerCase()}`;
  let hit = copyCache.get(key);
  if (!hit || Date.now() - hit.at > 10 * 60_000) {
    const j = await fetchJson(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(symbol)}`, { timeout: 2500 }).catch(() => null);
    hit = { at: Date.now(), pairs: (j?.pairs || []).filter((p) => p.chainId === DS_CHAIN[chain] && p.baseToken?.symbol?.toLowerCase() === symbol.toLowerCase()) };
    copyCache.set(key, hit);
    if (copyCache.size > 3000) copyCache.delete(copyCache.keys().next().value);
  }
  let orig = null;
  for (const p of hit.pairs) {
    if (p.baseToken.address.toLowerCase() === token.toLowerCase()) continue;
    // Only a token worth more than this one counts: a smaller same-ticker token is not the original
    // being copied (2026-12-18: $WALTER at $234K was flagged over a $91K one).
    const theirMc = p.marketCap || p.fdv || 0;
    if (mcap && !(theirMc > mcap)) continue;
    const bigger = (p.liquidity?.usd || 0) >= Math.max(20_000, 3 * liquidity);
    const older = pairCreatedAt && p.pairCreatedAt && pairCreatedAt - p.pairCreatedAt > 86400_000 && (p.liquidity?.usd || 0) >= 10_000;
    if ((bigger || older) && (!orig || (p.liquidity?.usd || 0) > (orig.liquidity?.usd || 0))) orig = p;
  }
  return orig && { symbol: orig.baseToken.symbol, mcap: orig.marketCap || orig.fdv || null, address: orig.baseToken.address };
}
