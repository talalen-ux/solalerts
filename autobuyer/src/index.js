import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { loadConfig } from './config.js';
import { decide } from './filters.js';
import { createBook, exitAction, newPosition } from './positions.js';
import { paperExecutor, liveExecutor } from './execute.js';
import { createTelegram } from './telegram.js';

const cfg = loadConfig();
const log = (...a) => console.log(new Date().toISOString(), ...a);
if (!cfg.secret) {
  console.error('Set AGENT_WEBHOOK_SECRET (the same value as on the wallet tracker).');
  process.exit(1);
}
const exec = cfg.live ? liveExecutor(cfg) : paperExecutor(cfg);
const book = createBook(cfg.dataDir);
const tg = createTelegram(cfg, log);
let paused = false;
const skipped = new Map(); // reason -> count, logged hourly

const fmtSol = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(3)} SOL`;
const usd = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${Math.round(n)}`);
const tag = cfg.live ? '' : '📝 PAPER · ';

// ---------- prices (DexScreener, one request per 30 tokens) ----------
async function prices(tokens) {
  const out = new Map();
  for (let i = 0; i < tokens.length; i += 30) {
    const chunk = tokens.slice(i, i + 30);
    try {
      const pairs = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(',')}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
      for (const p of Array.isArray(pairs) ? pairs : []) {
        const t = p.baseToken?.address;
        const v = Number(p.priceUsd);
        if (!t || !(v > 0)) continue;
        const liq = p.liquidity?.usd || 0;
        if (!out.has(t) || liq > out.get(t).liq) out.set(t, { price: v, liq });
      }
    } catch (e) {
      log(`[prices] ${e.message}`);
    }
  }
  return new Map([...out].map(([t, v]) => [t, v.price]));
}

// ---------- buying ----------
const busy = new Set();
async function onAlert(a) {
  const d = decide(a, cfg, {
    holding: (t) => book.has(t) || busy.has(t),
    openCount: book.open.length + busy.size,
    paused: paused || book.dayPnl() <= -cfg.dailyLossSol,
  });
  if (!d.buy) {
    skipped.set(d.why, (skipped.get(d.why) || 0) + 1);
    return;
  }
  busy.add(a.token);
  try {
    const fresh = (await prices([a.token])).get(a.token) || a.priceUsd;
    const r = await exec.buy(a.token, cfg.buySol, fresh);
    if (!r.ok) {
      log(`[buy] ${a.symbol} failed: ${r.error}`);
      tg.post(`⚠️ ${tag}Buy failed: $${a.symbol || '?'}: ${r.error}`);
      return;
    }
    book.add(newPosition({ token: a.token, symbol: a.symbol, costSol: cfg.buySol, entryPrice: r.entryPrice, tokensRaw: r.tokensRaw, sig: r.sig, alert: a }));
    log(`[buy] ${a.symbol} ${cfg.buySol} SOL @ ${r.entryPrice} (${a.tier || `${a.people} in`})`);
    tg.post(
      `🟢 ${tag}<b>BOUGHT $${a.symbol || '?'}</b> · ${cfg.buySol} SOL\n` +
        `${a.tier ? `${a.tier === 'CURVE' ? '🎓 Curve' : `${a.tier}-tier`} · ` : ''}${a.people} in · MC ${usd(a.mcap)} · after ${a.walletName}\n` +
        `<code>${a.token}</code>${r.sig ? `\n<a href="https://solscan.io/tx/${r.sig}">Tx</a>` : ''}`
    );
  } finally {
    busy.delete(a.token);
  }
}

// ---------- selling ----------
const selling = new Set();
async function sell(pos, pct, reason, price, mark) {
  if (selling.has(pos.token)) return;
  selling.add(pos.token);
  try {
    const r = await exec.sell(pos, pct, price);
    if (!r.ok) {
      log(`[sell] ${pos.symbol} ${reason} failed: ${r.error}`);
      tg.post(`⚠️ ${tag}Sell failed: $${pos.symbol || '?'} (${reason}): ${r.error}`);
      return;
    }
    if (mark) pos[mark] = true; // only once the sale went through, so a failed TP is retried
    const pnl = book.sold(pos.token, pct, r.solOut, reason);
    const closed = !book.open.some((p) => p.token === pos.token);
    log(`[sell] ${pos.symbol} ${pct}% ${reason}: ${r.solOut.toFixed(3)} SOL (${fmtSol(pnl)})`);
    tg.post(
      `${pnl >= 0 ? '💰' : '🔻'} ${tag}<b>SOLD ${pct >= 100 ? 'ALL' : `${pct}%`} $${pos.symbol || '?'}</b> · ${reason}\n` +
        `${r.solOut.toFixed(3)} SOL out · ${fmtSol(pnl)}${closed ? ` · trade total ${fmtSol(pos.realizedSol - pos.costSol)}` : ''}` +
        `${r.sig ? `\n<a href="https://solscan.io/tx/${r.sig}">Tx</a>` : ''}`
    );
  } finally {
    selling.delete(pos.token);
  }
}

async function tick() {
  const open = book.open;
  if (!open.length) return;
  const px = await prices(open.map((p) => p.token));
  const now = Date.now();
  for (const pos of open) {
    const price = px.get(pos.token);
    if (!(price > 0)) {
      // No price for a long time on a curve token usually means it died: let the time stop handle it.
      if (now - pos.openedAt > cfg.timeStopHours * 3600_000) await sell(pos, 100, 'time stop (no price)', null);
      continue;
    }
    if (price > pos.peak) pos.peak = price;
    pos.lastPrice = price;
    const act = exitAction(pos, price, now, cfg);
    if (!act) continue;
    await sell(pos, act.pct, act.reason, price, act.mark);
  }
  book.save();
}
setInterval(() => tick().catch((e) => log(`[tick] ${e.message}`)), cfg.pollMs).unref?.();

async function onExit(e) {
  if (!cfg.sellOnExit) return;
  const pos = book.open.find((p) => p.token === e.token);
  if (!pos) return;
  const price = (await prices([pos.token])).get(pos.token);
  await sell(pos, 100, `🚪 ${(e.sellers || []).slice(0, 3).join(', ')} sold`, price);
}

// ---------- webhook receiver (same signature scheme as the tracker sends) ----------
function verify(ts, sig, body) {
  if (!ts || Math.abs(Date.now() - Number(ts)) > 30_000) return false;
  const want = 'sha256=' + createHmac('sha256', cfg.secret).update(`${ts}.${body}`).digest('hex');
  return typeof sig === 'string' && sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ ok: true, mode: exec.mode, open: book.open.length, paused }));
  if (req.method !== 'POST' || req.url !== '/hook') return res.writeHead(404).end();
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 100_000) req.destroy();
  });
  req.on('end', () => {
    if (!verify(req.headers['x-tracker-timestamp'], req.headers['x-tracker-signature'], body)) return res.writeHead(401).end();
    res.writeHead(200).end('ok');
    let e;
    try {
      e = JSON.parse(body);
    } catch {
      return;
    }
    if (e.type === 'alert') onAlert(e).catch((err) => log(`[alert] ${err.message}`));
    else if (e.type === 'exit') onExit(e).catch((err) => log(`[exit] ${err.message}`));
  });
});
// '::' for Railway's private network (IPv6); fall back to IPv4 where IPv6 is unavailable.
const ready = () => log(`[autobuyer] ${exec.mode.toUpperCase()} mode, listening on :${cfg.port}/hook`);
server.once('listening', ready);
server.once('error', (e) => {
  if (e.code !== 'EAFNOSUPPORT') throw e;
  server.listen(cfg.port, '0.0.0.0');
});
server.listen(cfg.port, '::');

// ---------- Telegram controls ----------
function positionsText() {
  const open = book.open;
  if (!open.length) return `${tag}No open positions.`;
  return [`<b>${tag}Open positions</b>`]
    .concat(
      open.map((p) => {
        const x = p.lastPrice ? p.lastPrice / p.entryPrice : null;
        return `• $${p.symbol || '?'} ${x ? `${x.toFixed(2)}x` : '?'} · held ${Math.round(p.held * 100)}% · ${Math.round((Date.now() - p.openedAt) / 60000)}m${p.tp1 ? ' · TP1 ✓' : ''}`;
      })
    )
    .join('\n');
}
function pnlText() {
  const since = (h) => book.closed.filter((p) => Date.now() - p.closedAt < h * 3600_000);
  const sum = (l) => l.reduce((a, p) => a + p.pnlSol, 0);
  const line = (name, l) => `${name}: ${l.length} trades · ${l.filter((p) => p.pnlSol > 0).length} wins · ${fmtSol(sum(l))}`;
  return [`<b>${tag}PnL</b>`, line('24h', since(24)), line('7d', since(168)), line('All', book.closed), `Today realized: ${fmtSol(book.dayPnl())} (daily stop at -${cfg.dailyLossSol} SOL)`, `Open: ${book.open.length}/${cfg.maxOpen}${paused ? ' · ⏸ PAUSED' : ''}`].join('\n');
}
tg.onCommand(async (cmd) => {
  if (cmd === 'pause') return (paused = true), tg.post('⏸ Buying paused. Open positions are still managed. /resume to restart.');
  if (cmd === 'resume') return (paused = false), tg.post('▶️ Buying resumed.');
  if (cmd === 'positions') return tg.post(positionsText());
  if (cmd === 'pnl') return tg.post(pnlText());
  if (cmd === 'sellall') {
    for (const p of book.open) await sell(p, 100, 'manual /sellall', (await prices([p.token])).get(p.token));
    return tg.post('Sold everything.');
  }
  if (cmd === 'skipped') return tg.post(`Alerts not bought (since last hourly reset): ${[...skipped].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`);
  if (cmd === 'help' || cmd === 'start') return tg.post('/positions · /pnl · /pause · /resume · /sellall · /skipped');
});
setInterval(() => {
  if (skipped.size) log(`[skipped] ${[...skipped].map(([k, n]) => `${k}=${n}`).join(', ')}`);
  skipped.clear();
}, 3600_000).unref?.();
// Daily summary at 00:05 UTC.
setInterval(() => {
  const d = new Date();
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 5) tg.post(pnlText());
}, 60_000).unref?.();

if (exec.mode === 'live') {
  exec.balanceSol().then((b) => {
    log(`[autobuyer] LIVE wallet ${exec.publicKey} balance ${b.toFixed(3)} SOL`);
    tg.post(`🔴 <b>LIVE</b> auto-buyer started · wallet ${exec.publicKey.slice(0, 6)}… · ${b.toFixed(3)} SOL · ${cfg.buySol} SOL per buy, max ${cfg.maxOpen} open`);
  });
} else {
  tg.post(`📝 Auto-buyer started in <b>PAPER</b> mode (no real trades) · ${cfg.buySol} SOL per buy, max ${cfg.maxOpen} open · buys: ${cfg.tiers.join(', ')} under ${usd(cfg.maxEntryMc)}`);
}
