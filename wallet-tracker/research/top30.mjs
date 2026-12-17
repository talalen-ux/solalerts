// Top people to watch: combines trader quality (realized results) with winner finding
// (being early in tokens that ran 3x+), across every cached analysis run.
// Usage: node research/top30.mjs   (reads research/cache, writes research/top30-<date>.md)
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWallets } from '../src/wallets.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, 'cache');
const N = Number(process.env.TOP || 30);
const EARLY_MS = 60 * 60_000;
const read = (f) => JSON.parse(readFileSync(join(CACHE, f), 'utf8'));
const files = readdirSync(CACHE);

// Names: tracked list first (what the bot shows), then the full uploaded list.
const nameOf = new Map(loadWallets(join(HERE, '..', 'wallets.csv')).solana);
const full = join(HERE, 'all_wallets_2026-12-16.csv');
if (existsSync(full)) for (const [a, n] of loadWallets(full).solana) if (!nameOf.has(a)) nameOf.set(a, n);
// Person = name without "#n" / "(linked)" / wallet-type suffixes, so one person's wallets count once.
const personOf = (name) => {
  const s = name.toLowerCase().replace(/\(.*?\)/g, '').replace(/#\d+/g, '').replace(/\b(pf|fomo|alt|sol|new|side|main|\d+)\b/g, '').replace(/\s+/g, ' ').trim();
  return s || name.toLowerCase();
};

// ---- merge trades from every run (dedupe by signature + wallet) ----
const seen = new Set();
const trades = [];
for (const f of files.filter((f) => f.startsWith('trades-'))) {
  for (const t of read(f)) {
    const k = `${t.sig}:${t.addr}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const name = nameOf.get(t.addr) || t.name;
    trades.push({ ...t, name, person: personOf(name) });
  }
}
trades.sort((a, b) => a.at - b.at);

// ---- token outcomes: newest run wins (it has the most price history) ----
const cls = new Map();
for (const f of files.filter((f) => f.startsWith('summary-')).sort()) {
  for (const r of read(f).rows || []) cls.set(r.token, { cls: r.cls, peak: r.peak, symbol: r.symbol });
}

// ---- per person ----
const P = new Map();
const get = (t) => {
  let p = P.get(t.person);
  if (!p) P.set(t.person, (p = { person: t.person, names: new Set(), addrs: new Set(), pos: new Map(), earlyWin: [], earlyFlop: 0, firstIn: 0, buys: 0 }));
  p.names.add(t.name);
  p.addrs.add(t.addr);
  return p;
};
const firstBuyAt = new Map();
const personFirst = new Map(); // token -> Map(person -> first buy at)
for (const t of trades) {
  const p = get(t);
  const k = p.pos.get(t.token) || { cost: 0, bought: 0, proceeds: 0, sold: 0 };
  if (t.side === 'buy') {
    p.buys++;
    k.cost += t.usd;
    k.bought += t.amount;
    if (!firstBuyAt.has(t.token)) firstBuyAt.set(t.token, t.at);
    const m = personFirst.get(t.token) || new Map();
    if (!m.has(t.person)) m.set(t.person, t.at);
    personFirst.set(t.token, m);
  } else if (k.bought > 0) {
    const q = Math.min(t.amount, k.bought - k.sold);
    if (q > 0) { k.sold += q; k.proceeds += t.usd * (q / t.amount); }
  }
  p.pos.set(t.token, k);
}
for (const [tok, m] of personFirst) {
  const o = cls.get(tok);
  if (!o || o.cls === 'mid') continue;
  const t0 = firstBuyAt.get(tok);
  const order = [...m].sort((a, b) => a[1] - b[1]);
  order.forEach(([person, at], i) => {
    if (at - t0 > EARLY_MS) return;
    const p = P.get(person);
    if (o.cls === 'win') { p.earlyWin.push({ symbol: o.symbol, peak: o.peak, first: i === 0 }); if (i === 0) p.firstIn++; }
    else p.earlyFlop++;
  });
}

const wilson = (k, n, z = 1.64) => { if (!n) return 0; const q = k / n; return (q + z * z / (2 * n) - z * Math.sqrt((q * (1 - q) + z * z / (4 * n)) / n)) / (1 + z * z / n); };
const rows = [];
for (const p of P.values()) {
  let closed = 0, wins = 0, realized = 0, gross = 0, loss = 0;
  for (const k of p.pos.values()) {
    if (!(k.bought > 0) || !(k.sold > 0)) continue;
    const costSold = k.cost * (k.sold / k.bought);
    const pnl = k.proceeds - costSold;
    realized += pnl;
    pnl > 0 ? (gross += pnl) : (loss -= pnl);
    if (k.sold >= 0.9 * k.bought) { closed++; if (k.proceeds > costSold) wins++; }
  }
  const pf = loss > 0 ? gross / loss : gross > 0 ? 5 : 0;
  const fw = p.earlyWin.length, ff = p.earlyFlop;
  const finder = wilson(fw, fw + ff) * Math.log2(1 + fw);
  const trader = closed >= 3 ? wilson(wins, closed) * Math.min(pf, 4) / 4 : 0;
  const bad = realized < -1000 && pf < 0.7;
  const score = finder + trader + (realized > 500 ? 0.25 : 0) - (bad ? 1 : 0);
  rows.push({ ...p, closed, wins, realized, pf, fw, ff, finder, trader, score, bad });
}
rows.sort((a, b) => b.score - a.score);
const top = rows.filter((r) => !r.bad && r.score > 0).slice(0, N);

const f$ = (v) => `${v < 0 ? '-' : '+'}$${Math.abs(v) >= 1000 ? (Math.abs(v) / 1000).toFixed(1) + 'K' : Math.abs(v).toFixed(0)}`;
const day = new Date().toISOString().slice(0, 10);
const runs = files.filter((f) => f.startsWith('summary-')).map((f) => f.replace(/^summary-|\.json$/g, '')).join(', ');
const L = [`# Top ${N} people to watch: ${day}`, ''];
L.push(`From every analysis run so far (${runs}): ${trades.length} Solana swaps, ${P.size} people. A person = one name with its #1/#2/pf/fomo/alt wallets grouped.`, '');
L.push('**Score = winner finding + trading quality.**', '- *Winner finding*: tokens where this person bought within 60 min of the first tracked buy and the token then ran **3x+** (winner) vs never passed 1.2x (flop), Wilson-weighted and rewarding volume.', '- *Trading quality*: closed-trade win rate (Wilson) × profit factor, once they have 3+ closed trades. +0.25 for realized PnL over $500.', '- People with realized losses over $1K and profit factor under 0.7 are excluded.', '');
L.push('| # | Person | Wallets | Early in winners | Early-pick hit rate | First tracked buyer on | Closed W/L | Realized PnL | Profit factor | Why |', '|---|---|---|---|---|---|---|---|---|---|');
top.forEach((r, i) => {
  const wins = r.earlyWin.sort((a, b) => b.peak - a.peak).slice(0, 4).map((w) => `${w.symbol} ${w.peak >= 10 ? w.peak.toFixed(0) : w.peak.toFixed(1)}x`).join(', ');
  const why = [
    r.fw >= 3 && 'repeat winner finder',
    r.firstIn >= 2 && 'often first in',
    r.closed >= 5 && r.wins / r.closed >= 0.6 && 'consistent closer',
    r.realized > 1000 && 'big realized profit',
    r.pf >= 3 && r.closed >= 3 && 'tiny losses vs gains',
    r.closed < 3 && r.fw < 2 && 'small sample',
  ].filter(Boolean).join('; ');
  L.push(`| ${i + 1} | **${[...r.names][0]}** | ${r.addrs.size}${r.names.size > 1 ? ` (${[...r.names].slice(1).join(', ')})` : ''} | ${r.fw}${wins ? `: ${wins}` : ''} | ${r.fw + r.ff ? `${r.fw}/${r.fw + r.ff} (${Math.round((r.fw / (r.fw + r.ff)) * 100)}%)` : '-'} | ${r.firstIn} | ${r.closed ? `${r.wins}/${r.closed - r.wins}` : '-'} | ${f$(r.realized)} | ${r.closed >= 3 ? r.pf.toFixed(2) : '-'} | ${why || '-'} |`);
});
L.push('', '**Caveats:** only a few days of data; peaks come from 15-minute closes; wallet-to-person grouping is by name, so different people with similar names may be merged, and a person using unnamed wallets is split. Treat everyone with fewer than 5 closed trades or 3 winner picks as "promising", not proven.');
L.push('', `Excluded for heavy losses: ${rows.filter((r) => r.bad).map((r) => `${[...r.names][0]} (${f$(r.realized)})`).join(', ') || 'none'}.`);
const out = join(CACHE, `top30-${day}.md`); // cache/ is git-ignored: the list names traders
writeFileSync(out, L.join('\n') + '\n');
writeFileSync(join(CACHE, `top30-${day}.json`), JSON.stringify(top.map((r) => ({ person: r.person, names: [...r.names], addrs: [...r.addrs], score: r.score, fw: r.fw, ff: r.ff, closed: r.closed, wins: r.wins, realized: r.realized, pf: r.pf }))));
console.error('wrote', out);
