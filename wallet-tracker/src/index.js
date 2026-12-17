import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadWallets, parseExtraWallets } from './wallets.js';
import { startSolana } from './solana.js';
import { startEvm, CHAINS } from './evm.js';
import { createTelegram } from './telegram.js';
import { tokenInfo, nativeUsd, startPriceFeed, pricesFor, tokenSupply } from './enrich.js';
import { createStats } from './stats.js';
import { createWebhook } from './webhook.js';
import { startFirstAlerts } from './firstalert.js';
import { createLinkWatch } from './linkwatch.js';
import { formatBuy, formatCompact, alertButtons } from './format.js';
import { createCalls } from './calls.js';
import { createPeople } from './people.js';
import { tokenSafety, safetyLine } from './safety.js';
import { computeTier, parseNames, distinctPeople } from './tier.js';
import { noiseRules, muteReason } from './noise.js';
import { withTimeout, log, rpcUsage } from './util.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));
const env = process.env;

const DRY = env.DRY_RUN === '1';
if (!DRY && (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID)) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (or DRY_RUN=1 to print alerts).');
  process.exit(1);
}

const NOISE = noiseRules(env);
const muted = new Map(); // reason -> count, logged hourly
const CLUSTER_MS = Number(env.CLUSTER_WINDOW_HOURS || 6) * 3600_000;
const ENRICH_MS = Number(env.ENRICH_TIMEOUT_MS || 900);
const ALERT_SELLS = env.ALERT_SELLS !== '0';
// Alert tiers (see src/tier.js). Defaults come from research/report-2026-12-16*.md; override in Railway.
const TIER_FAST_MS = Number(env.TIER_FAST_MINUTES || 10) * 60_000;
const personKey = createPeople(env.PEOPLE);
const toPeople = (set) => new Set([...set].map(personKey));
const BUNDLE_MS = Number(env.BUNDLE_SECONDS ?? 20) * 1000;
const SAFETY = env.SAFETY_CHECK !== '0';
// Solo buys of tokens with no X / Telegram / website won 7% of the time (13 of 190, 2026-12-17 pooled scans):
// 'compact' posts them as one short line, 'mute' drops them, 'full' alerts as normal.
const SOLO_NO_SOCIALS = ['compact', 'mute', 'full'].includes(env.SOLO_NO_SOCIALS) ? env.SOLO_NO_SOCIALS : 'compact';
const CURVE_TIER = env.CURVE_TIER !== '0';
const TOP_WALLETS = parseNames(env.TOP_WALLETS ?? 'Tomj pf,coyote pf,kenzo pf,CGJ PF,solofnf pf,Corey PF,The caller #1,Xet FOMO');
const WEAK_WALLETS = parseNames(env.WEAK_WALLETS ?? 'Vee alt fomo,Moneyman PF,Venom PF,adam sol,Rookiexbt,Cortez PF,lyxe pf,Xander #1,0xsneaky fomo sol,Jacksondegen,wuzie');

const TOP_PEOPLE = toPeople(TOP_WALLETS);
const WEAK_PEOPLE = toPeople(WEAK_WALLETS);

const wallets = loadWallets(resolve(root, env.WALLETS_FILE || 'wallets.csv'));
// Private wallets kept only in Railway (EXTRA_WALLETS="address=Name; address=Name"), never in the repo.
const extra = parseExtraWallets(env.EXTRA_WALLETS);
for (const [a, n] of extra.solana) wallets.solana.set(a, n);
for (const [a, n] of extra.evm) wallets.evm.set(a, n);
if (extra.solana.size + extra.evm.size) console.log(`[wallets] +${extra.solana.size} Solana, +${extra.evm.size} EVM from EXTRA_WALLETS`);
const tg = createTelegram({ token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID, dryRun: DRY });
startPriceFeed();

// Wallet hit-rate tracking. Mount a Railway volume at /data and set DATA_DIR=/data to keep
// the history across deploys; otherwise it starts over on every deploy.
const stats = createStats({
  dataDir: resolve(root, env.DATA_DIR || 'data'),
  getPrices: pricesFor,
  post: (t) => tg.post(t),
  hitMultiple: Number(env.HIT_MULTIPLE || 2),
  reportHourUtc: Number(env.REPORT_HOUR_UTC || 0),
});
stats.start();

// Call tracker: replies "🚀 5x since the call" under the original alert (MILESTONES, CALL_TRACK_HOURS).
const calls = createCalls({
  dataDir: resolve(root, env.DATA_DIR || 'data'),
  getPrices: pricesFor,
  reply: (text, msgId) => tg.post(text, { replyTo: msgId }),
  milestones: String(env.MILESTONES || '2,5,10,25,50,100').split(',').map(Number).filter((x) => x > 1),
  trackHours: Number(env.CALL_TRACK_HOURS || 72),
});
if (env.MILESTONES !== '0') calls.start();

// Optional machine feed for a trading agent (see README "Agent webhook").
const webhook = createWebhook({ urls: env.AGENT_WEBHOOK_URL, secret: env.AGENT_WEBHOOK_SECRET });

// First-alert button: reply to repeat alerts in the alerts channel(s) with the first alert's
// market cap and a link to it. Off unless FIRST_ALERT_CHAT_IDS is set (see README).
const firstAlerts = DRY
  ? null
  : startFirstAlerts({
      tg,
      chatIds: env.FIRST_ALERT_CHAT_IDS,
      sourceBots: env.FIRST_ALERT_SOURCE_BOTS,
      markFirst: env.FIRST_ALERT_MARK_FIRST === '1',
      dataDir: resolve(root, env.DATA_DIR || 'data'),
    });

// Channel commands. "/first <address or $SYMBOL>" = first alert of a token (when the
// first-alert feature is on; in a watched alerts chat that module answers /first itself).
const HELP = [
  '<b>Commands</b>',
  '/top: wallets ranked by PnL (realized + open positions)',
  '/calls [24h|7d]: our calls ranked by peak x since the alert',
  '/mooners [24h|7d]: biggest runners our wallets bought',
  '/stats: hit-rate leaderboard (buys reaching 2x in 24h)',
  '/stats &lt;wallet&gt;: one wallet in detail',
  '/first &lt;address or $SYMBOL&gt;: first alert of a token',
  '/links: wallets our wallets funded that started trading',
].join('\n');
tg.onCommand(async (cmd, arg, m) => {
  try {
    if (cmd === 'first' && firstAlerts && !firstAlerts.watches(m.chat)) return firstAlerts.answer(arg, m.chat.id, m.message_id);
    if (cmd === 'top' || cmd === 'top_performers' || cmd === 'topperformers') return tg.post(await stats.topPerformers());
    if (cmd === 'mooners') {
      const w = /^(\d+)\s*([hd])?$/i.exec(arg || '');
      const hours = w ? Number(w[1]) * (w[2]?.toLowerCase() === 'd' ? 24 : 1) : 24;
      return tg.post(stats.mooners(Math.min(hours, 30 * 24)));
    }
    if (cmd === 'calls') {
      const w = /^(\d+)\s*([hd])?$/i.exec(arg || '');
      const hours = w ? Number(w[1]) * (w[2]?.toLowerCase() === 'd' ? 24 : 1) : 24;
      return tg.post(calls.summary(Math.min(hours, 30 * 24)));
    }
    if (cmd === 'stats') return tg.post(arg ? stats.walletCard(arg) : stats.leaderboard() || 'Not enough data yet: wallets need 3 buys followed for 24h. Try /top.');
    if (cmd === 'links') return tg.post(links ? links.summary() : 'Linked-wallet tracking is off (LINK_WATCH=0).');
    if (cmd === 'help' || cmd === 'start') return tg.post(HELP);
  } catch (e) {
    log(`[command] /${cmd}: ${e.message}`);
  }
});

// token -> Map(personKey -> { name, at }) ; used for "N wallets in" clusters.
const holders = new Map();
// `${wallet}:${token}` -> count of buys seen this session.
const buyCount = new Map();

function trackCluster(buy) {
  const now = Date.now();
  let m = holders.get(buy.token);
  if (!m) holders.set(buy.token, (m = new Map()));
  // The same person often has a SOL and an EVM wallet with one label; count them once.
  // A linked wallet ("kenzo pf (linked)") is the same person too.
  const key = personKey(buy.name);
  const prev = m.get(key);
  m.set(key, { name: buy.name, at: now, first: prev?.first ?? now });
  for (const [k, v] of m) if (now - v.at > CLUSTER_MS) m.delete(k);
  return { names: [...m.values()].map((v) => v.name), holders: m, joined: !prev, tier: prev ? null : computeTier(m, key, now, { fastMs: TIER_FAST_MS, bundleMs: BUNDLE_MS, top: TOP_PEOPLE, weak: WEAK_PEOPLE }) };
}
setInterval(() => {
  const now = Date.now();
  for (const [t, m] of holders) {
    for (const [k, v] of m) if (now - v.at > CLUSTER_MS) m.delete(k);
    if (!m.size) holders.delete(t);
  }
}, 600_000).unref();

const solanaHttpUrl =
  env.SOLANA_RPC_URL || (env.HELIUS_API_KEY && `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`);

async function onBuy(buy) {
  const spentUsd = nativeUsd[buy.spent.symbol] ? buy.spent.amount * nativeUsd[buy.spent.symbol] : null;

  let nth = 0;
  let buyers = [];
  let tier = null;
  let repeat = null;
  let cluster = null;
  const person = personKey(buy.name);
  if (buy.side === 'buy') {
    // Per person + token: repeat buys within REPEAT_MUTE_HOURS are adds, not new calls.
    const k = `${person}:${buy.token}`;
    const prev = buyCount.get(k);
    const fresh = !prev || Date.now() - prev.at > NOISE.repeatHours * 3600_000;
    repeat = fresh ? { n: 1, firstUsd: spentUsd, at: Date.now() } : { ...prev, n: prev.n + 1 };
    buyCount.set(k, repeat);
    if (buyCount.size > 100_000) buyCount.delete(buyCount.keys().next().value);
    nth = repeat.n;
    cluster = trackCluster(buy);
    ({ names: buyers, tier } = cluster);
  }

  // Stats before this trade is counted (a wallet's record shouldn't include the call itself).
  const record = buy.side === 'buy' ? stats.lineFor(buy.name) : null;
  const pnl = buy.side === 'sell' ? stats.recordSell(buy, spentUsd) : null;

  // The agent feed goes out first, before any network enrichment.
  if (webhook.enabled) {
    webhook.send({
      type: 'trade',
      side: buy.side,
      chain: buy.chain,
      token: buy.token,
      wallet: buy.wallet,
      walletName: buy.name,
      tokenAmount: buy.amount,
      quote: { amount: buy.spent.amount, symbol: buy.spent.symbol, usd: spentUsd },
      soldPct: buy.soldPct ?? null,
      realizedPnl: pnl,
      buyNumber: nth || null,
      tier: tier && { level: tier.level, wallets: tier.count, secsAfterFirstWallet: Math.round(tier.fastMs / 1000), firstWallet: tier.firstName, topWallets: tier.top },
      clusterWallets: buyers, // tracked people who bought this token within CLUSTER_WINDOW_HOURS
      walletStats: stats.statsFor(buy.name),
      tx: buy.sig,
      detectedAt: buy.detectedAt,
    });
  }

  // Enrichment is capped so a slow API can never hold an alert back.
  const meta = { solanaHttpUrl, evmMeta: buy.meta };
  const weak = WEAK_PEOPLE.has(person);
  const ctx = { side: buy.side, spentUsd, repeat, soldPct: buy.soldPct, weak, people: buyers.length, tier };
  let why = buy.side === 'sell' && !ALERT_SELLS ? 'sells-off' : muteReason(ctx, NOISE);
  const execPrice = spentUsd && buy.amount > 0 ? spentUsd / buy.amount : null;
  if (why) {
    // Muted: keep the bookkeeping (positions, hit rate) without spending API calls on enrichment.
    if (buy.side === 'buy' && execPrice) stats.recordBuy(buy, execPrice, spentUsd);
    muted.set(why, (muted.get(why) || 0) + 1);
    return;
  }
  // Safety check runs alongside the market lookup (rugcheck ~0.4s; cached 15 min per token).
  const safetyP = SAFETY && buy.side === 'buy' ? withTimeout(tokenSafety(buy.chain, buy.token), ENRICH_MS + 600) : null;
  const info = { ...((await withTimeout(tokenInfo(buy.chain, buy.token, meta), ENRICH_MS)) || {}) };
  // Brand-new pairs often have no price/mcap on DexScreener yet: derive them from this trade.
  if (!info.mcap && execPrice) {
    const supply = await withTimeout(tokenSupply(buy.chain, buy.token, meta), 800);
    if (supply > 0) {
      info.mcap = execPrice * supply;
      info.mcapEstimated = true;
    }
    info.priceUsd ||= execPrice;
  }
  if (buy.side === 'buy') {
    // Entry = the wallet's own execution price when we know the USD paid; else the market price.
    const entry = spentUsd && buy.amount > 0 ? spentUsd / buy.amount : info.priceUsd;
    stats.recordBuy(buy, entry, spentUsd, info.symbol);
  }
  // Curve tier: a 2nd different person buying while the token is still on the launch curve
  // (2026-12-17 pooled scans: 12 winners vs 1 flop, the strongest pattern found).
  if (CURVE_TIER && cluster?.joined && info.onCurve && !WEAK_PEOPLE.has(person)) {
    const people = distinctPeople(cluster.holders, { bundleMs: BUNDLE_MS, weak: WEAK_PEOPLE });
    if (people.length >= 2 && people.some(([k]) => k === person) && people[0][0] !== person) {
      const [, first] = people[0];
      tier = {
        level: 'S',
        curve: true,
        count: people.length,
        fastMs: cluster.holders.get(person).first - first.first,
        firstName: first.name,
        top: people.filter(([k]) => TOP_PEOPLE.has(k)).map(([, v]) => v.name),
      };
    }
  }
  why = muteReason({ ...ctx, tier, mcap: info.mcap }, NOISE);
  if (why) {
    muted.set(why, (muted.get(why) || 0) + 1);
    return;
  }
  // Solo buy, token with no socials at all: the weakest pattern. Short line or muted (SOLO_NO_SOCIALS).
  if (buy.side === 'buy' && !tier && buyers.length < 2 && info.known && !info.hasSocials && SOLO_NO_SOCIALS !== 'full') {
    muted.set('solo-no-socials', (muted.get('solo-no-socials') || 0) + 1);
    if (SOLO_NO_SOCIALS === 'compact') tg.post(formatCompact(buy, info, { spentUsd, nth }));
    return;
  }
  const safety = safetyP ? safetyLine(await safetyP) : null;
  // Not awaited: the send queue paces posts, and detection must never wait on it.
  tg.post(
    formatBuy(buy, info, { spentUsd, buyers, nth, record, pnl, tier, safety, top: TOP_PEOPLE, weak: WEAK_PEOPLE, personKey }),
    { replyMarkup: alertButtons(buy, info) }
  ).then((msgId) => {
    if (buy.side === 'buy' && msgId) {
      calls.record({ chain: buy.chain, token: buy.token, symbol: info.symbol, price: info.priceUsd || execPrice, mcap: info.mcap, who: buy.name, msgId, tier: tier?.level });
    }
  });
  log(
    `[${buy.side}${tier ? ` ${tier.level}-tier` : ''}] ${buy.chain} ${buy.name} ${info.symbol || buy.token} ${buy.spent.amount.toFixed(3)} ${buy.spent.symbol} ` +
      `(+${Date.now() - buy.detectedAt}ms enrich)`
  );
}

const started = [];

// Linked wallets (src/linkwatch.js): a tracked Solana wallet that sends SOL/USDC/USDT to a new
// wallet gets that wallet watched silently; its first buy confirms the link and it alerts from then on.
const LINK_WATCH = env.LINK_WATCH !== '0';
let sol = null;
const links = LINK_WATCH
  ? createLinkWatch({
      dataDir: resolve(root, env.DATA_DIR || 'data'),
      post: (t) => tg.post(t),
      addWallet: (a, name) => sol?.addWallet(a, name),
      removeWallet: (a) => sol?.removeWallet(a),
      isTracked: (a) => wallets.solana.has(a) || wallets.evm.has(a.toLowerCase()),
      watchDays: Number(env.LINK_WATCH_DAYS || 7),
      maxWatch: Number(env.LINK_MAX_WATCH || 150),
    })
  : null;

// Trades from candidate (unconfirmed) linked wallets never alert: a buy confirms the link.
async function onSolanaTrade(trade) {
  if (links?.status(trade.wallet) === 'watching') {
    if (trade.side !== 'buy') return;
    const info = await withTimeout(tokenInfo(trade.chain, trade.token, { solanaHttpUrl }), ENRICH_MS);
    links.onTrade(trade, { symbol: info?.symbol });
    return;
  }
  return onBuy(trade);
}

if (wallets.solana.size && solanaHttpUrl) {
  const mode = env.SOLANA_STREAM === 'helius' ? 'helius' : 'logs';
  const wsUrl =
    env.SOLANA_WS_URL ||
    (mode === 'helius'
      ? `wss://atlas-mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`
      : `wss://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`);
  sol = startSolana({
    wallets: wallets.solana,
    wsUrl,
    httpUrl: solanaHttpUrl,
    mode,
    onBuy: onSolanaTrade,
    onLink: links ? (l) => links.onLink(l) : null,
    // Only original and confirmed wallets spawn candidates (not unconfirmed candidates).
    isLinkSource: (a) => links?.status(a) !== 'watching',
    linkMinSol: Number(env.LINK_MIN_SOL || 0.5),
    linkMinUsd: Number(env.LINK_MIN_USD || 25),
  });
  started.push(`Solana (${wallets.solana.size})`);
  if (links) {
    links.start();
    started.push(`Linked-wallet watch (${links.size})`);
  }
} else if (wallets.solana.size) {
  log('[solana] skipped: set HELIUS_API_KEY or SOLANA_RPC_URL + SOLANA_WS_URL');
}

for (const chain of Object.keys(CHAINS)) {
  const wsUrl = env[`${chain.toUpperCase()}_WS_URL`];
  if (!wsUrl || !wallets.evm.size) continue;
  startEvm({ chain, wsUrl, wallets: wallets.evm, onBuy });
  started.push(`${chain} (${wallets.evm.size})`);
}

if (firstAlerts) started.push('First-alert button');
if (!started.length) {
  console.error('No chains configured. See .env.example.');
  process.exit(1);
}
log(`tracking: ${started.join(', ')}`);
if (!DRY) await tg.check(); // logs exactly what's wrong with the token / chat / admin rights
if (env.STARTUP_MESSAGE !== '0') tg.post(`✅ Wallet tracker online\n${started.join('\n')}`);

// Hourly line: how many trades were muted and why (MIN_BUY_USD, REPEAT_MUTE_HOURS, SELL_MIN_PCT, ...).
setInterval(() => {
  if (muted.size) log(`[noise] muted in the last hour: ${[...muted].map(([k, n]) => `${k}=${n}`).join(', ')}`);
  muted.clear();
}, 3600_000).unref();

// Daily usage line so RPC credit burn is visible in the logs (getTransaction ~1 credit, getAsset ~10).
setInterval(() => {
  log(`[usage] Solana RPC calls in the last 24h: ${[...rpcUsage].map(([m, n]) => `${m}=${n}`).join(', ') || 'none'}`);
  rpcUsage.clear();
}, 24 * 3600_000).unref();

process.on('unhandledRejection', (e) => log('[unhandled]', e?.message || e));
