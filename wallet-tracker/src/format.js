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
export function formatBuy(buy, info, { spentUsd, buyers, nth, record, pnl, tier, top = new Set(), weak = new Set() }) {
  const sym = info.symbol ? `$${esc(info.symbol)}` : 'Unknown';
  const name = info.name && info.name !== info.symbol ? ` (${esc(info.name)})` : '';
  const sell = buy.side === 'sell';
  const mins = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)}m`);
  const head = sell
    ? '🔴 <b>SELL</b>'
    : tier
      ? `${tier.level === 'S' ? '🚨' : '⚡'} <b>${tier.level}-TIER · ${tier.count} WALLETS IN</b>`
      : buyers.length >= 2
        ? `🔥 <b>${buyers.length} WALLETS IN</b>`
        : '🟢 <b>BUY</b>';
  const key = (n) => n.trim().toLowerCase();
  const tag = (n) => `${esc(n)}${top.has(key(n)) ? ' ⭐' : weak.has(key(n)) ? ' ⚠️' : ''}`;
  const quote = `${amt(buy.spent.amount)} ${esc(buy.spent.symbol)}${spentUsd ? ` (${usd(spentUsd)})` : ''}`;
  const pct = sell && buy.soldPct != null ? ` · sold ${buy.soldPct >= 99.5 ? '100' : buy.soldPct.toFixed(0)}%` : '';

  const lines = [
    `${head} · ${CHAIN_LABEL[buy.chain]} · ${sym}${name}`,
    `👤 <a href="${WALLET[buy.chain](buy.wallet)}">${tag(buy.name)}</a>${!sell && nth > 1 ? ` (buy #${nth})` : ''}${pct}`,
    sell ? `💰 ${amt(buy.amount)} ${sym} → ${quote}` : `💰 ${quote} → ${amt(buy.amount)} ${sym}`,
  ];
  const stats = [
    info.mcap && `MC ${info.mcapEstimated ? '~' : ''}${usd(info.mcap)}`,
    info.liquidity && `Liq ${usd(info.liquidity)}`,
    info.pairCreatedAt && `Age ${age(Date.now() - info.pairCreatedAt)}`,
    info.change1h != null && `1h ${info.change1h > 0 ? '+' : ''}${info.change1h}%`,
  ].filter(Boolean);
  if (stats.length) lines.push(`📊 ${stats.join(' · ')}`);
  if (tier) lines.push(`⏱ ${mins(tier.fastMs)} after ${esc(tier.firstName)} (first in)${tier.top.length ? ` · ⭐ ${tier.top.map(esc).join(', ')}` : ''}`);
  if (!sell && buyers.length >= 2) lines.push(`👥 ${buyers.map(tag).join(', ')}`);
  if (pnl) {
    const sign = pnl.pnlUsd >= 0 ? '+' : '-';
    lines.push(`${pnl.pnlUsd >= 0 ? '📈' : '📉'} PnL ${sign}${usd(Math.abs(pnl.pnlUsd))} (${sign}${Math.abs(pnl.pnlPct).toFixed(0)}%)`);
  }
  if (record) lines.push(`🎯 ${esc(buy.name)}: ${esc(record)}`);
  lines.push(`<code>${buy.token}</code>`);

  const links = [
    `<a href="https://dexscreener.com/${buy.chain}/${buy.token}">DS</a>`,
    `<a href="https://gmgn.ai/${GMGN[buy.chain]}/token/${buy.token}">GMGN</a>`,
    buy.chain === 'solana' && `<a href="https://axiom.trade/t/${buy.token}">Axiom</a>`,
    info.twitter && `<a href="${esc(info.twitter)}">X</a>`,
    `<a href="${EXPLORER[buy.chain](buy.sig)}">Tx</a>`,
  ].filter(Boolean);
  lines.push(links.join(' | '));
  return lines.join('\n');
}
