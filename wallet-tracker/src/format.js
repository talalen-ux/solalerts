const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export function usd(n) {
  if (n == null || !isFinite(n)) return null;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(n < 10 ? 2 : 0)}`;
}

function amt(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n >= 1 ? n.toFixed(2) : n.toPrecision(3);
}

function age(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}

// Market-cap titles on buy alerts (lowest band that fits wins).
const MC_BANDS = [
  { max: 20_000, label: 'SUB $20K' },
  { max: 50_000, label: 'SUB $50K' },
  { max: 100_000, label: 'SUB $100K' },
];

const CHAIN_LABEL = { solana: 'SOL', ethereum: 'ETH', base: 'BASE', bsc: 'BSC' };
const GMGN = { solana: 'sol', ethereum: 'eth', base: 'base', bsc: 'bsc' };
const EXPLORER = {
  solana: (s) => `https://solscan.io/tx/${s}`,
  ethereum: (s) => `https://etherscan.io/tx/${s}`,
  base: (s) => `https://basescan.org/tx/${s}`,
  bsc: (s) => `https://bscscan.com/tx/${s}`,
};
const WALLET = {
  solana: (a) => `https://gmgn.ai/sol/address/${a}`,
  ethereum: (a) => `https://gmgn.ai/eth/address/${a}`,
  base: (a) => `https://gmgn.ai/base/address/${a}`,
  bsc: (a) => `https://gmgn.ai/bsc/address/${a}`,
};

/** Build the Telegram (HTML) message for one buy or sell. */
export function formatBuy(buy, info, { spentUsd, buyers = [], nth, record, pnl, tier, safety, runner, scout, copycat, top = new Set(), weak = new Set(), personKey = (n) => n.trim().toLowerCase() }) {
  const sym = info.symbol ? `$${esc(info.symbol)}` : 'Unknown';
  const sell = buy.side === 'sell';
  const mins = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)}m`);
  const key = personKey;
  // Weak-record mark, left off pump.fun tokens (user's call, 2026-12-25). Weak wallets still never trigger a tier.
  const markWeak = !(buy.chain === 'solana' && buy.token.endsWith('pump'));
  const tag = (n) => `${esc(n)}${top.has(key(n)) ? ' ⭐' : markWeak && weak.has(key(n)) ? ' ⚠️' : ''}`;

  // Line 1: who did what, dollars first ("kenzo pf ⭐ bought $500 $WALTER"), so the
  // notification preview says it all.
  const pctSold = sell && buy.soldPct != null ? (buy.soldPct >= 99.5 ? 100 : Math.round(buy.soldPct)) : null;
  const stable = /^(USDC|USDT|USD1|USDS|DAI|PYUSD)$/i.test(buy.spent.symbol || '');
  const native = `${amt(buy.spent.amount)} ${esc(buy.spent.symbol)}`;
  const money = spentUsd ? usd(spentUsd) : native;
  const paid = spentUsd && !stable ? ` (${native})` : '';
  const who = `<a href="${WALLET[buy.chain](buy.wallet)}">${tag(buy.name)}</a>`;
  let action = sell
    ? `${who} sold${pctSold != null ? ` ${pctSold}% of` : ''} <b>${sym}</b> for <b>${money}</b>${paid}`
    : `${who} ${nth > 1 ? 'added' : 'bought'} <b>${money} ${sym}</b>${paid}`;
  if (pnl) {
    const sign = pnl.pnlUsd >= 0 ? '+' : '-';
    action += ` · ${pnl.pnlUsd >= 0 ? '📈' : '📉'} ${sign}${usd(Math.abs(pnl.pnlUsd))} (${sign}${Math.abs(pnl.pnlPct).toFixed(0)}%)`;
  }
  const lines = [action];

  // Line 2: kind of alert, market-cap title, chain and market, all on one line (one emoji per alert).
  const kind = sell
    ? '🔴 <b>SELL</b>'
    : tier?.curve
      ? `🎓 <b>CURVE · ${tier.count} IN</b>`
      : tier
      ? `${tier.level === 'S' ? '🚨' : '⚡'} <b>${tier.level}-TIER · ${tier.count} IN</b>`
      : buyers.length >= 2
        ? `<b>${buyers.length} IN</b>`
        : scout
          ? '<b>SCOUT</b>'
          : '<b>BUY</b>';
  const band = !sell && info.mcap > 0 ? MC_BANDS.find((b) => info.mcap < b.max) : null;
  const head = [
    kind,
    band?.label,
    buy.chain !== 'solana' && CHAIN_LABEL[buy.chain],
    info.mcap && `MC ${info.mcapEstimated ? '~' : ''}${usd(info.mcap)}`,
    info.liquidity && `Liq ${usd(info.liquidity)}`,
    info.pairCreatedAt && age(Date.now() - info.pairCreatedAt),
    info.change1h != null && `1h ${info.change1h > 0 ? '+' : ''}${Math.round(info.change1h)}%`,
  ].filter(Boolean);
  lines.push(head.join(' · '));
  if (safety && !sell) lines.push(esc(safety));
  if (copycat && !sell) lines.push(`⚠️ Copycat? A bigger $${esc(copycat.symbol)} exists${copycat.mcap ? ` (MC ${usd(copycat.mcap)})` : ''}`);

  // Who else is in (and how long before this buy the first one bought), plus the runner score, on one line.
  const others = sell ? [] : buyers.filter((n) => key(n) !== key(buy.name));
  const ctx = [];
  if (others.length) {
    const firstIn = tier && tier.firstName && key(tier.firstName) !== key(buy.name);
    const first = !firstIn ? '' : others.length === 1 ? `, in ${mins(tier.fastMs)} before` : ` (${esc(tier.firstName)} first, ${mins(tier.fastMs)} before)`;
    ctx.push(`With ${others.map(tag).join(', ')}${first}`);
  }
  if (runner && !sell) ctx.push(`Runner ${runner.score}/4`);
  if (ctx.length) lines.push(ctx.join(' · '));
  if (record) lines.push(esc(record));

  lines.push(alertLinks(buy, info));
  lines.push(`<code>${buy.token}</code>`);
  return lines.join('\n');
}

/**
 * Links line in the alert text (alerts carry no buttons): Dawn, GMGN, chart, X, Tx.
 * X is the project's account when DexScreener knows it, otherwise a live X search for the contract.
 */
export function alertLinks(buy, info = {}) {
  const t = buy.token;
  const a = (url, label) => `<a href="${esc(url)}">${label}</a>`;
  const hasX = /^https:\/\//.test(info.twitter || '');
  return (
    [
      buy.chain === 'solana' && a(`https://t.me/DawnTradeBot?start=${t}`, 'Dawn'),
      a(`https://gmgn.ai/${GMGN[buy.chain]}/token/${t}`, 'GMGN'),
      a(`https://dexscreener.com/${buy.chain}/${t}`, 'Chart'),
      a(hasX ? info.twitter : `https://x.com/search?q=${t}&f=live`, hasX ? 'X' : 'X search'),
      buy.sig && a(EXPLORER[buy.chain](buy.sig), 'Tx'),
    ]
      .filter(Boolean)
      .join(' · ')
  );
}

/** Tap-to-trade buttons (no longer sent with alerts; kept for reference and tests). */
export function alertButtons(buy, info = {}) {
  const t = buy.token;
  const row1 = [
    buy.chain === 'solana' && { text: '🌅 Dawn', url: `https://t.me/DawnTradeBot?start=${t}` },
    { text: '🦎 GMGN', url: `https://gmgn.ai/${GMGN[buy.chain]}/token/${t}` },
    { text: '📊 Chart', url: `https://dexscreener.com/${buy.chain}/${t}` },
  ].filter(Boolean);
  // X: the project's account when DexScreener knows it, otherwise a live X search for the contract.
  // 📋 CA copies the contract address to the clipboard (Telegram copy_text button).
  const row2 = [
    { text: '𝕏', url: /^https:\/\//.test(info.twitter || '') ? info.twitter : `https://x.com/search?q=${t}&f=live` },
    { text: '📋 CA', copy_text: { text: t } },
    buy.sig && { text: '🧾 Tx', url: EXPLORER[buy.chain](buy.sig) },
  ].filter(Boolean);
  return { inline_keyboard: [row1, row2] };
}

/** One quiet line for low-signal buys (solo buy, token with no socials), plus the links line. */
export function formatCompact(buy, info, { spentUsd, nth, scout }) {
  const sym = info.symbol ? `$${esc(info.symbol)}` : 'Unknown';
  const money = spentUsd ? usd(spentUsd) : `${amt(buy.spent.amount)} ${esc(buy.spent.symbol)}`;
  const mc = info.mcap ? ` · MC ${info.mcapEstimated ? '~' : ''}${usd(info.mcap)}` : '';
  return `<a href="${WALLET[buy.chain](buy.wallet)}">${esc(buy.name)}</a> ${nth > 1 ? 'added' : 'bought'} ${money} of <b>${sym}</b>${mc} · no socials\n${alertLinks(buy, info)}\n<code>${buy.token}</code>`;
}
