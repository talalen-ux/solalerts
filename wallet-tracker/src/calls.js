import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './util.js';
import { usd } from './format.js';

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/**
 * Call tracker: the first alert of a token is its "call". Prices are polled (one DexScreener request
 * per 30 tokens) and when a call reaches a milestone (2x, 5x, 10x ...) the bot replies to its own
 * alert, so the channel shows its hits in the thread. /calls lists the best calls.
 * Persisted at DATA_DIR/calls.json.
 */
export function createCalls({ dataDir, getPrices, getMarket, reply, notify = () => {}, showExits = () => true, milestones = [2, 5, 10, 25, 50, 100], pollMs = 120_000, trackHours = 72 }) {
  const file = join(dataDir, 'calls.json');
  let calls = new Map(); // `${chain}:${token}` -> call
  try {
    if (existsSync(file)) for (const c of JSON.parse(readFileSync(file, 'utf8'))) {
      // Peaks saved from a glitched DexScreener price before the sanity check existed (e.g. $FUTA
      // "16267x" on 2026-12-18): no call has really done 1000x within the tracking window.
      if (c.peakX > 1000) c.peakX = Math.max(1, Math.min(c.lastX > 1000 ? 1 : c.lastX || 1, 1000));
      if (c.lastX > 1000) c.lastX = 1;
      calls.set(`${c.chain}:${c.token}`, c);
    }
  } catch (e) {
    log(`[calls] could not read ${file}: ${e.message}`);
  }
  let dirty = false;
  function save() {
    if (!dirty) return;
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file + '.tmp', JSON.stringify([...calls.values()]));
      renameSync(file + '.tmp', file);
      dirty = false;
    } catch (e) {
      log(`[calls] save failed: ${e.message}`);
    }
  }

  /** Record an alert. Only the first alert of a token (within trackHours) becomes the call. */
  function record({ chain, token, symbol, price, mcap, who, whoKey, msgId, tier, hasSocials, onCurve, spread, runner }) {
    if (!(price > 0)) return;
    const k = `${chain}:${token}`;
    const prev = calls.get(k);
    if (prev && Date.now() - prev.at < trackHours * 3600_000) return;
    calls.set(k, {
      chain, token, symbol, price0: price, mcap0: mcap || null, at: Date.now(), who, whoKey: whoKey || null, msgId, tier: tier || null,
      peakX: 1, lastX: 1, hit: 0, soc0: !!hasSocials, curve0: !!onCurve, spread0: spread || null, runner0: runner ?? null, f: {}, exits: [],
    });
    dirty = true;
  }

  /**
   * Reject prices that cannot be real: a market cap hundreds of times the pool's liquidity, or a
   * price that disagrees with DexScreener's own market cap for the same pair.
   */
  function plausible(c, snap, x) {
    if (!(x > 0) || !Number.isFinite(x)) return false;
    if (!snap || typeof snap !== 'object') return x < 1000;
    const mc = snap.mcap || (c.mcap0 ? c.mcap0 * x : null);
    if (mc && snap.liquidity > 0 && mc > snap.liquidity * 200) return false;
    if (c.mcap0 && snap.mcap) {
      const r = snap.mcap / c.mcap0 / x;
      if (r > 10 || r < 0.1) return false;
    }
    return true;
  }

  const fmtX = (x) => (x >= 10 ? `${Math.round(x)}x` : `${x.toFixed(1)}x`);
  const dur = (ms) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))}m` : ms < 86400_000 ? `${(ms / 3600_000).toFixed(1)}h` : `${(ms / 86400_000).toFixed(1)}d`);

  async function poll() {
    const now = Date.now();
    const live = [...calls.values()].filter((c) => now - c.at < trackHours * 3600_000);
    const byChain = new Map();
    for (const c of live) (byChain.get(c.chain) || byChain.set(c.chain, []).get(c.chain)).push(c);
    for (const [chain, list] of byChain) {
      let prices;
      try {
        prices = await (getMarket || getPrices)(chain, list.map((c) => c.token));
      } catch (e) {
        log(`[calls] prices ${chain}: ${e.message}`);
        continue;
      }
      for (const c of list) {
        const snap = prices.get(c.token);
        const p = typeof snap === 'number' ? snap : snap?.price;
        if (!(p > 0)) continue;
        const x = p / c.price0;
        if (!plausible(c, snap, x)) {
          log(`[calls] ignored glitched price for ${c.symbol || c.token}: ${x.toFixed(1)}x, ${JSON.stringify(snap)}`);
          continue;
        }
        const prevX = c.lastX;
        c.lastX = x;
        if (x > c.peakX) c.peakX = x;
        dirty = true;
        if (snap && typeof snap === 'object') followUps(c, snap, x, now);
        // A milestone must hold on two polls in a row, so one bad price can never post.
        const next = milestones.filter((m) => m > (c.hit || 0) && x >= m && prevX >= m);
        if (!next.length) continue;
        const m = next.at(-1);
        c.hit = m;
        const mcNow = (snap && typeof snap === 'object' && snap.mcap) || (c.mcap0 ? c.mcap0 * x : null);
        const text =
          `${m >= 10 ? '🌕' : '🚀'} <b>$${esc(c.symbol || '?')} ${fmtX(x)}</b> since the call` +
          `${c.mcap0 ? ` · MC ${usd(c.mcap0)} → ${usd(mcNow)}` : ''} · ${dur(now - c.at)}` +
          `${c.who ? `\nCalled by ${esc(c.who)}` : ''}`;
        reply(text, c.msgId);
      }
    }
    for (const [k, c] of calls) if (now - c.at > 30 * 86400_000) calls.delete(k), (dirty = true);
    save();
  }

  /**
   * One-time replies under a call when something that predicted winners happens after the alert:
   * socials appear, it graduates off the launch curve, or buying heats up early.
   */
  function followUps(c, m, x, now) {
    c.f ||= {};
    const sym = `$${esc(c.symbol || '?')}`;
    const mc = m.mcap ? ` · MC ${usd(m.mcap)}` : '';
    if (!c.soc0 && m.hasSocials && !c.f.soc) {
      c.f.soc = 1;
      reply(`📣 <b>${sym}</b> just added socials${m.twitter ? ` (<a href="${esc(m.twitter)}">X</a>)` : ''} · ${fmtX(x)} since the call${mc}`, c.msgId);
    }
    if (c.curve0 && m.dex && !m.onCurve && !c.f.grad) {
      c.f.grad = 1;
      reply(`🎓 <b>${sym}</b> graduated off the curve · ${fmtX(x)} since the call${mc}`, c.msgId);
    }
    if (!c.f.heat && now - c.at < 3 * 3600_000 && x >= 1.3 && m.buys5m >= 40 && m.buys5m >= 1.5 * (m.sells5m || 0)) {
      c.f.heat = 1;
      reply(`🔥 <b>${sym}</b> heating up: ${m.buys5m} buys vs ${m.sells5m} sells in 5m · ${fmtX(x)} since the call${mc}`, c.msgId);
    }
  }

  /** A tracked person sold most of a called token. Two different sellers = one "exits" reply. */
  function exit(chain, token, name, key) {
    const c = calls.get(`${chain}:${token}`);
    if (!c || Date.now() - c.at > trackHours * 3600_000) return;
    c.exits ||= [];
    c.f ||= {};
    if (c.exits.some((e) => e.key === key)) return;
    c.exits.push({ key, name });
    dirty = true;
    if (c.exits.length >= 2 && !c.f.exit) {
      c.f.exit = 1;
      notify({ type: 'exit', chain, token, symbol: c.symbol, sellers: c.exits.map((e) => e.name), xSinceCall: c.lastX });
      if (showExits()) reply(`🚪 <b>$${esc(c.symbol || '?')}</b>: ${c.exits.map((e) => esc(e.name)).join(', ')} sold · ${fmtX(c.lastX)} since the call`, c.msgId);
    }
  }

  /** Per first-caller: calls and 3x hits in the last `days` (who finds winners first). */
  function scoutStats(days = 14) {
    const since = Date.now() - days * 86400_000;
    const m = new Map();
    for (const c of calls.values()) {
      if (c.at < since || !c.whoKey) continue;
      const s = m.get(c.whoKey) || { name: c.who, n: 0, hit3: 0, best: 0 };
      s.n++;
      if (c.peakX >= 3) s.hit3++;
      s.best = Math.max(s.best, c.peakX);
      m.set(c.whoKey, s);
    }
    return m;
  }

  /** "/calls [24h|7d]": best calls by peak multiple. */
  function summary(hours = 24) {
    const since = Date.now() - hours * 3600_000;
    const list = [...calls.values()].filter((c) => c.at >= since).sort((a, b) => b.peakX - a.peakX);
    if (!list.length) return `No calls in the last ${hours}h yet.`;
    const hits = list.filter((c) => c.peakX >= 2).length;
    const lines = [`<b>📊 Calls, last ${hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours}h`}</b>`, `${list.length} calls · ${hits} hit 2x (${Math.round((hits / list.length) * 100)}%)`];
    // Hit rate per alert type, so the tiers can be judged on live results.
    const types = new Map();
    for (const c of list) {
      const t = c.tier === 'CURVE' ? '🎓 Curve' : c.tier === 'S' ? '🚨 S' : c.tier === 'A' ? '⚡ A' : c.tier === 'SCOUT' ? '🔭 Scout' : c.tier === 'QUIET' ? '▫️ No socials' : '🟢 Single';
      const v = types.get(t) || [0, 0];
      v[0]++;
      if (c.peakX >= 2) v[1]++;
      types.set(t, v);
    }
    lines.push([...types].map(([t, [n, h]]) => `${t} ${h}/${n}`).join(' · '));
    // Holder spread at alert time vs result: is "clean spread" worth anything live?
    const sp = (f) => { const l = list.filter(f); return l.length ? `${l.filter((c) => c.peakX >= 2).length}/${l.length}` : null; };
    const clean = sp((c) => c.spread0 === 'clean'), crowded = sp((c) => c.spread0 === 'warn'), mid = sp((c) => c.spread0 === 'mid');
    if (clean || crowded) lines.push(`Spread: ✅ clean ${clean || '0/0'} · 👤 mixed ${mid || '0/0'} · ⚠️ crowded ${crowded || '0/0'} hit 2x`);
    // Runner score at alert time vs result: does the score pick the runners live?
    const hi = sp((c) => c.runner0 >= 3), md = sp((c) => c.runner0 === 1 || c.runner0 === 2), lo = sp((c) => c.runner0 === 0);
    if (hi || md || lo) lines.push(`Runner score: 🚀 3-4 ${hi || '0/0'} · 1-2 ${md || '0/0'} · 0 ${lo || '0/0'} hit 2x`);
    lines.push('');
    for (const c of list.slice(0, 15)) {
      const link = c.chain === 'solana' ? `https://dexscreener.com/solana/${c.token}` : `https://dexscreener.com/${c.chain}/${c.token}`;
      lines.push(
        `${c.peakX >= 10 ? '🌕' : c.peakX >= 2 ? '🚀' : c.lastX < 0.5 ? '💀' : '▫️'} <a href="${link}">$${esc(c.symbol || '?')}</a> peak <b>${fmtX(c.peakX)}</b>, now ${fmtX(c.lastX)}` +
          `${c.mcap0 ? ` · from ${usd(c.mcap0)}` : ''}${c.tier ? ` · ${c.tier === 'CURVE' ? '🎓' : c.tier === 'SCOUT' ? '🔭' : `${c.tier}-tier`}` : ''}${c.who ? ` · ${esc(c.who)}` : ''}`
      );
    }
    return lines.join('\n');
  }

  /** /mooners: every call that ran at least `min` x since the call, biggest first. */
  function moonerList(hours, min) {
    const since = Date.now() - hours * 3600_000;
    const all = [...calls.values()].filter((c) => c.at >= since);
    return { all, list: all.filter((c) => c.peakX >= min).sort((a, b) => b.peakX - a.peakX) };
  }
  /** How many calls ran `min` x+ in the window (for the "Show N more" button). */
  const moonersCount = (hours = 168, min = 5) => moonerList(hours, min).list.length;

  /** /mooners: calls that ran at least `min` x since the call, biggest first; `offset` pages past the first `limit`. */
  function mooners(hours = 168, min = 5, limit = 25, offset = 0) {
    const span = hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours}h`;
    const { all, list } = moonerList(hours, min);
    if (!list.length) return `No call has run ${min}x+ in the last ${span} yet (${all.length} calls).`;
    const ago = (ms) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))}m` : ms < 86400_000 ? `${Math.round(ms / 3600_000)}h` : `${Math.round(ms / 86400_000)}d`);
    const page = list.slice(offset, offset + limit);
    const lines = offset
      ? [`<b>🌕 Mooners ${min}x+, last ${span}: #${offset + 1}–${offset + page.length} of ${list.length}</b>`, '']
      : [
          `<b>🌕 Mooners: calls that ran ${min}x+, last ${span}</b>`,
          `${list.length} of ${all.length} calls (${Math.round((list.length / all.length) * 100)}%) · peak measured from the call`,
          '',
        ];
    page.forEach((c, j) => {
      const i = offset + j;
      const link = `https://dexscreener.com/${c.chain}/${c.token}`;
      lines.push(
        `${i + 1}. ${c.peakX >= 10 ? '🌕' : '🚀'} <a href="${link}">$${esc(c.symbol || '?')}</a> <b>${fmtX(c.peakX)}</b>` +
          `${c.mcap0 ? ` · called at ${usd(c.mcap0)}` : ''} · now ${fmtX(c.lastX)}` +
          `${c.who ? ` · ${esc(c.who)}` : ''} · ${ago(Date.now() - c.at)} ago`
      );
    });
    if (list.length > offset + limit) lines.push(`…and ${list.length - offset - limit} more`);
    return lines.join('\n');
  }

  /**
   * "/topperformers [1d|7d|all]": every wallet ranked by how its calls did (calls it was first on).
   * Hit rate needs at least `minCalls` calls; big runners and many-calls-few-hits wallets listed apart.
   */
  function performers(hours = 24, minCalls = 3) {
    const since = Date.now() - hours * 3600_000;
    const span = hours >= 30 * 24 ? 'all time (30d kept)' : hours >= 48 ? `last ${Math.round(hours / 24)}d` : `last ${hours}h`;
    const by = new Map();
    for (const c of calls.values()) {
      if (c.at < since) continue;
      const k = c.who || '?';
      const s = by.get(k) || { who: k, n: 0, h2: 0, h10: 0, best: 1, bestSym: '' };
      s.n++;
      if (c.peakX >= 2) s.h2++;
      if (c.peakX >= 10) s.h10++;
      if (c.peakX > s.best) (s.best = c.peakX), (s.bestSym = c.symbol || '?');
      by.set(k, s);
    }
    const all = [...by.values()];
    if (!all.length) return `No calls in the ${span} yet.`;
    const total = all.reduce((a, s) => a + s.n, 0);
    const pct = (s) => Math.round((s.h2 / s.n) * 100);
    const row = (s, i) => `${i + 1}. ${esc(s.who)}: ${s.h2}/${s.n} hit 2x (${pct(s)}%)${s.h10 ? ` · ${s.h10}× 10x+` : ''} · best ${fmtX(s.best)} $${esc(s.bestSym)}`;
    const ranked = all.filter((s) => s.n >= minCalls).sort((a, b) => b.h2 / b.n - a.h2 / a.n || b.n - a.n).slice(0, 12);
    const runners = all.filter((s) => s.best >= 10).sort((a, b) => b.best - a.best).slice(0, 10);
    // Too few calls to rank and under 10x: they would show up nowhere.
    const few = all.filter((s) => s.n < minCalls && s.best >= 2 && s.best < 10).sort((a, b) => b.best - a.best);
    const noisy = all.filter((s) => s.n >= Math.max(minCalls, 5) && s.h2 / s.n <= 0.1).sort((a, b) => b.n - a.n).slice(0, 10);
    const lines = [`<b>🏆 Top performers, ${span}</b>`, `${total} calls from ${all.length} wallets · a call counts for the wallet that bought first`, ''];
    lines.push(`<b>Best hit rate</b> (${minCalls}+ calls)`, ...(ranked.length ? ranked.map(row) : ['none yet']), '');
    if (runners.length) lines.push('<b>🌕 Found 10x+ runners</b>', ...runners.map((s) => `${esc(s.who)}: ${fmtX(s.best)} $${esc(s.bestSym)}${s.h10 > 1 ? ` (+${s.h10 - 1} more 10x+)` : ''}`), '');
    if (few.length) lines.push(`<b>Hit 2x+ with under ${minCalls} calls</b>`, ...few.slice(0, 15).map((s) => `${esc(s.who)}: ${s.h2}/${s.n} hit 2x · best ${fmtX(s.best)} $${esc(s.bestSym)}`), ...(few.length > 15 ? [`and ${few.length - 15} more`] : []), '');
    if (noisy.length) lines.push('<b>💤 Many calls, few hits</b> (10% or less hit 2x)', ...noisy.map((s) => `${esc(s.who)}: ${s.h2}/${s.n} hit 2x · best ${fmtX(s.best)}`));
    return lines.join('\n').trim();
  }

  let timer = null;
  return {
    record,
    summary,
    performers,
    mooners,
    moonersCount,
    poll,
    exit,
    scoutStats,
    start() {
      timer = setInterval(() => poll().catch((e) => log(`[calls] ${e.message}`)), pollMs);
      timer.unref?.();
    },
    get size() {
      return calls.size;
    },
  };
}
