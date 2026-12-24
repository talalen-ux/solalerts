import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { log, rpcHttp, sleep } from './util.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const LINKED = / \(linked\??\)$/;

function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}
const fmtAmount = (n, sym) => (sym === 'SOL' ? `${Number(n).toFixed(n >= 100 ? 0 : 1)} SOL` : `$${Math.round(n).toLocaleString('en-US')} ${sym}`);

/** Is this the name of a linked wallet, e.g. "kenzo pf (linked)"? */
export const isLinkedName = (name) => LINKED.test(String(name || ''));

const usdSigned = (v) => `${v < 0 ? '-' : '+'}$${Math.abs(v) >= 1000 ? `${(Math.abs(v) / 1000).toFixed(1)}K` : Math.abs(v).toFixed(0)}`;
const mult = (x) => `${x >= 10 ? Math.round(x) : x.toFixed(1)}x`;

/** The linked-wallet rundown (HTML). rows: stats.windowStats(); counts: links.counts(). */
export function formatRundown(rows, { days = 2, counts = {}, limit = 12 } = {}) {
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const n = sum('n'), hits = sum('hits'), big = sum('big'), closed = sum('closed');
  const out = [`<b>Linked wallets, last ${days} days</b>`];
  if (!n && !closed) out.push('No trades.');
  else {
    out.push([`${n} buys`, n ? `${hits} hit 2x (${Math.round((hits / n) * 100)}%)` : null, big ? `${big} hit 10x` : null, closed ? `${usdSigned(sum('pnl'))} realized` : null].filter(Boolean).join(' · '), '');
    for (const r of rows.slice(0, limit)) {
      const best = r.best && r.best.peak >= 1.5 ? `best ${mult(r.best.peak)} ${r.best.symbol ? `$${esc(r.best.symbol)}` : `${r.best.token.slice(0, 6)}…`}` : null;
      out.push(`<b>${esc(r.name.replace(LINKED, ''))}</b>: ` + [`${r.hits}/${r.n} hit 2x`, best, r.closed ? `${usdSigned(r.pnl)} (${r.wins}/${r.closed} sold in profit)` : null].filter(Boolean).join(' · '));
    }
    if (rows.length > limit) out.push(`and ${rows.length - limit} more`);
    const top = new Map(); // one line per token, best peak
    for (const r of rows) if (r.best?.peak >= 2 && !(top.get(r.best.token)?.peak >= r.best.peak)) top.set(r.best.token, r.best);
    const picks = [...top.values()].sort((a, b) => b.peak - a.peak).slice(0, 3);
    if (picks.length) out.push('', 'Top tokens:', ...picks.map((t) => `${mult(t.peak)} ${t.symbol ? `$${esc(t.symbol)} ` : ''}<code>${t.token}</code>`));
  }
  out.push('', `Following ${counts.confirmed || 0} linked wallets · ${counts.added || 0} new · ${counts.rejected || 0} rejected`);
  return out.join('\n');
}

/**
 * Was `addr` already in use before the payment `sig` (made at `paidAt` ms)? Activity in the last
 * `graceMs` before it is ignored: people often send a small test first. One RPC call.
 * Throws when the RPC fails.
 */
export async function usedBefore(rpcUrl, { addr, sig, paidAt }, { graceMs = DAY } = {}) {
  const limit = 1000;
  const list = await rpcHttp(rpcUrl, 'getSignaturesForAddress', [addr, { limit, ...(sig ? { before: sig } : {}) }], 10_000);
  if (!Array.isArray(list)) throw new Error('no signature list');
  // A full page means a very busy wallet, not a new one.
  return list.length >= limit || list.some((s) => s.blockTime && s.blockTime * 1000 < paidAt - graceMs);
}

/**
 * Follows people who move to a new wallet. A tracked wallet that sends money straight to an
 * untracked wallet makes that wallet a candidate ('watching'): it is watched silently. Its
 * first buy confirms the link ('confirmed'): one Telegram message, and from then on it alerts
 * as "<parent> (linked)". Candidates with no buy within watchDays are dropped.
 * Two rules keep out other people's wallets (giveaways, payments):
 *  - `wasUsed(link)` true: the wallet had its own history before the payment, so it isn't new.
 *  - a parent that paid more than `maxPayees` wallets in 30 days, or is in `skipParents`.
 * Rejected links are kept as 'dropped' so they never come back.
 * State: DATA_DIR/links.json.
 */
export function createLinkWatch({
  dataDir,
  post,
  addWallet,
  removeWallet,
  isTracked = () => false,
  watchDays = 7,
  maxWatch = 150,
  rateMs = HOUR,
  now = () => Date.now(),
  dropParents = [], // parent names whose existing linked wallets are dropped (new ones are still found)
  wasUsed = null, // async ({ addr, sig, paidAt }) => boolean; throws when unknown (retried hourly)
  checkGapMs = 1500, // pause between history checks (free RPC)
  maxPayees = 0, // 0 = no limit
  skipParents = [], // parent names that never spawn links
  dropBefore = 0, // ...only links first funded before this time, so later links of the same person still count
}) {
  const dropped = new Set(dropParents.map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  const isDropped = (name) => dropped.has(String(name || '').replace(LINKED, '').trim().toLowerCase());
  const file = join(dataDir, 'links.json');
  const skipped = new Set(skipParents.map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  const isSkipped = (name) => skipped.has(String(name || '').replace(LINKED, '').trim().toLowerCase());
  let links = [];
  let lastRundown = 0;
  let payees = {}; // parent address -> { paid wallet: time }
  try {
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      links = saved.links || [];
      payees = saved.payees || {};
      lastRundown = saved.lastRundown || 0;
    }
  } catch (e) {
    log(`[links] could not read ${file}: ${e.message} (starting fresh)`);
  }
  const byAddr = new Map(links.map((l) => [l.addr, l]));

  const save = () => {
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file + '.tmp', JSON.stringify({ links, payees, lastRundown }, null, 1));
      renameSync(file + '.tmp', file);
    } catch (e) {
      log(`[links] save failed: ${e.message}`);
    }
  };

  const watchName = (l) => `${l.parentName} (linked?)`;
  const linkedName = (l) => `${l.parentName} (linked)`;

  // A linked wallet that is also on the tracked list stays watched under its own name.
  const unwatch = (addr) => {
    if (!isTracked(addr)) removeWallet(addr);
  };

  /** Not this person's wallet: stop watching it for good. */
  const reject = (l, why) => {
    l.status = 'dropped';
    l.dropReason = why;
    l.droppedAt = now();
    unwatch(l.addr);
    log(`[links] rejected ${l.addr} (${l.parentName}): ${why}`);
  };

  const recordPayee = (parent, addr, at) => {
    (payees[parent] ||= {})[addr] ??= at;
  };
  const payeeCount = (parent) => {
    const p = payees[parent] || {};
    for (const [a, at] of Object.entries(p)) if (at < now() - 30 * DAY) delete p[a];
    return Object.keys(p).length;
  };
  const paysMany = (parent) => maxPayees > 0 && payeeCount(parent) > maxPayees;

  /** Drops every live link of a parent that pays many wallets. */
  function rejectParent(parent, why) {
    for (const l of links) if (l.parent === parent && l.status !== 'dropped') reject(l, why);
  }

  let checking = null;
  /** Runs the history check on links that haven't had it. Failures stay unchecked and are retried. */
  function recheck() {
    if (!wasUsed) return Promise.resolve();
    checking ||= (async () => {
      for (const l of [...links]) {
        if (l.checked || l.status === 'dropped' || !byAddr.has(l.addr)) continue;
        try {
          const used = await wasUsed({ addr: l.addr, sig: l.sig, paidAt: l.firstFunded });
          l.checked = true;
          if (used && byAddr.has(l.addr)) reject(l, 'already in use before the payment');
          save();
        } catch (e) {
          log(`[links] history check of ${l.addr} failed: ${e.message} (will retry)`);
        }
        if (checkGapMs) await sleep(checkGapMs);
      }
    })().finally(() => (checking = null));
    return checking;
  }

  const drop = (l, why) => {
    links = links.filter((x) => x !== l);
    byAddr.delete(l.addr);
    unwatch(l.addr);
    log(`[links] stopped watching ${l.addr} (${l.parentName}): ${why}`);
  };

  function expire() {
    const cutoff = now() - watchDays * DAY;
    let changed = false;
    for (const l of [...links]) {
      if (l.status === 'watching' && l.firstFunded < cutoff) {
        drop(l, `no buy within ${watchDays}d`);
        changed = true;
      }
    }
    if (changed) save();
  }

  function enforceCap() {
    const watching = links.filter((l) => l.status === 'watching').sort((a, b) => a.firstFunded - b.firstFunded);
    for (let i = 0; i < watching.length - maxWatch; i++) drop(watching[i], `watch cap ${maxWatch}`);
  }

  // ---- Telegram: at most one message per parent per rateMs; extras are batched. ----
  const lastPost = new Map(); // parent -> time of last message
  const queued = new Map(); // parent -> [{ link, symbol }]
  const timers = new Map();

  const line = (l, symbol) =>
    `<b>${esc(l.parentName)}</b> sent ${fmtAmount(l.amount, l.symbol)} to <code>${l.addr}</code> ${ago(l.confirmedAt - l.firstFunded)} ago, and it just bought ${symbol ? `$${esc(symbol)}` : 'a token'}.`;

  function send(parent) {
    const items = queued.get(parent) || [];
    queued.delete(parent);
    timers.delete(parent);
    if (!items.length) return;
    lastPost.set(parent, now());
    if (items.length === 1) {
      const { link: l, symbol } = items[0];
      post(
        `🔗 <b>New linked wallet</b>\n<b>${esc(l.parentName)}</b> sent ${fmtAmount(l.amount, l.symbol)} to <code>${l.addr}</code> ${ago(l.confirmedAt - l.firstFunded)} ago, ` +
          `and it just bought ${symbol ? `$${esc(symbol)}` : 'a token'}.\nNow tracking it as "${esc(linkedName(l))}"`
      );
    } else {
      post(
        `🔗 <b>${items.length} new linked wallets</b> of <b>${esc(items[0].link.parentName)}</b>\n` +
          items.map(({ link, symbol }) => `• ${line(link, symbol)}`).join('\n') +
          `\nNow tracking them as "${esc(linkedName(items[0].link))}"`
      );
    }
  }

  function announce(l, symbol) {
    const parent = l.parent;
    if (!queued.has(parent)) queued.set(parent, []);
    queued.get(parent).push({ link: l, symbol });
    if (timers.has(parent)) return;
    const wait = (lastPost.get(parent) ?? -Infinity) + rateMs - now();
    if (wait <= 0) return send(parent);
    const t = setTimeout(() => send(parent), wait);
    t.unref?.();
    timers.set(parent, t);
  }

  return {
    /** Re-add saved candidates/links to the live watch set (call once the stream is up). */
    start({ intervalMs = HOUR } = {}) {
      let n = 0;
      for (const l of links) if (l.status !== 'dropped' && isDropped(l.parentName) && (l.firstFunded || 0) < dropBefore) (l.status = 'dropped'), n++;
      if (n) (save(), log(`[links] dropped ${n} linked wallets (LINK_DROP)`));
      expire();
      for (const l of links) recordPayee(l.parent, l.addr, l.firstFunded || now());
      for (const p of new Set(links.map((l) => l.parent))) if (paysMany(p)) rejectParent(p, 'parent pays many wallets');
      for (const l of links) if (l.status !== 'dropped' && isSkipped(l.parentName)) reject(l, 'parent pays many wallets');
      save();
      for (const l of links) if (l.status !== 'dropped' && !isTracked(l.addr)) addWallet(l.addr, l.status === 'confirmed' ? linkedName(l) : watchName(l));
      const c = links.filter((l) => l.status === 'confirmed').length;
      const w = links.filter((l) => l.status === 'watching').length;
      log(`[links] watching ${w} candidate wallets, ${c} confirmed links`);
      recheck();
      if (intervalMs) setInterval(() => (expire(), recheck()), intervalMs).unref();
    },

    /** From startSolana's onLink: a tracked wallet sent money to `to`. */
    onLink({ from, name, to, amount, symbol, sig, at }) {
      if (byAddr.has(to) || isTracked(to)) return false;
      const parentLink = byAddr.get(from);
      if (parentLink?.status === 'watching') return false; // don't chain unconfirmed candidates
      // A confirmed linked wallet funding another: attribute to the original person.
      const parentName = parentLink ? parentLink.parentName : String(name || from.slice(0, 6)).replace(LINKED, '');
      const parent = parentLink ? parentLink.parent : from;
      if (isSkipped(parentName)) return false;
      recordPayee(parent, to, at || now());
      if (paysMany(parent)) {
        rejectParent(parent, 'parent pays many wallets');
        save();
        return false;
      }
      const l = {
        addr: to,
        parent,
        parentName,
        firstFunded: at || now(),
        amountSol: symbol === 'SOL' ? amount : null,
        amount,
        symbol,
        sig,
        status: 'watching',
      };
      links.push(l);
      byAddr.set(to, l);
      addWallet(to, watchName(l));
      log(`[links] ${parentName} sent ${fmtAmount(amount, symbol)} to ${to}: watching`);
      enforceCap();
      save();
      recheck();
      return true;
    },

    /** A buy by a confirmed linked wallet: remembered (last 7 days, max 100) for the daily sweep. */
    noteBuy(trade) {
      const l = byAddr.get(trade.wallet);
      if (!l || l.status !== 'confirmed' || trade.side !== 'buy') return;
      const t = now();
      l.buys = (l.buys || []).filter((b) => t - b.at < 7 * DAY && b.token !== trade.token);
      l.buys.push({ token: trade.token, at: t });
      if (l.buys.length > 100) l.buys = l.buys.slice(-100);
      save();
    },

    /**
     * Daily sweep: score each confirmed linked wallet on its own buys of the last `days` days.
     * `peakFor(name, token)` gives the peak multiple after that buy (from the buy log).
     * Flags wallets worth moving onto the tracked list. Returns HTML, or null if none qualify.
     */
    sweep({ peakFor, days = 7, minBuys = 3, minHitRate = 0.5, bigX = 10 } = {}) {
      const since = now() - days * DAY;
      const rows = [];
      for (const l of links) {
        if (l.status !== 'confirmed') continue;
        const buys = (l.buys || []).filter((b) => b.at >= since);
        if (!buys.length) continue;
        const peaks = buys.map((b) => Number(peakFor(linkedName(l), b.token)) || 1);
        const hits = peaks.filter((x) => x >= 2).length;
        const best = Math.max(...peaks);
        const good = (buys.length >= minBuys && hits / buys.length >= minHitRate) || best >= bigX;
        rows.push({ l, n: buys.length, hits, best, good });
      }
      const flagged = rows.filter((r) => r.good).sort((a, b) => b.best - a.best || b.hits / b.n - a.hits / a.n);
      if (!flagged.length) return null;
      const fx = (x) => (x >= 10 ? `${Math.round(x)}x` : `${x.toFixed(1)}x`);
      const lines = [
        `🔗 <b>Linked-wallet sweep</b>: ${flagged.length} of ${rows.length} active linked wallets are hitting (last ${days}d)`,
        'Worth adding to the tracked list by name. Ask Claude to add them.',
        '',
        ...flagged.slice(0, 15).map(
          (r) =>
            `• <b>${esc(r.l.parentName)}</b> → <a href="https://gmgn.ai/sol/address/${r.l.addr}">${r.l.addr.slice(0, 4)}…${r.l.addr.slice(-4)}</a>: ` +
            `${r.hits}/${r.n} buys hit 2x · best ${fx(r.best)}\n  <code>${r.l.addr}</code>`
        ),
      ];
      return lines.join('\n');
    },

    /** Linked wallets followed now, and those added or rejected since `since`. */
    counts(since) {
      return {
        confirmed: links.filter((l) => l.status === 'confirmed').length,
        added: links.filter((l) => l.status === 'confirmed' && l.confirmedAt >= since).length,
        rejected: links.filter((l) => l.droppedAt >= since).length,
      };
    },
    /** Rundown timing survives restarts. An hour of slack keeps it at the same time of day. */
    rundownDue: (days) => now() - lastRundown >= days * DAY - HOUR,
    rundownSent() {
      lastRundown = now();
      save();
    },

    status: (addr) => byAddr.get(addr)?.status ?? null,
    get: (addr) => byAddr.get(addr) || null,

    /**
     * A trade by a wallet we track through a link. Returns true when it was consumed here
     * (watching candidates: buys confirm the link, everything else is silent).
     */
    onTrade(trade, { symbol } = {}) {
      const l = byAddr.get(trade.wallet);
      if (!l || l.status !== 'watching') return false;
      if (trade.side !== 'buy') return true;
      l.status = 'confirmed';
      l.confirmedAt = now();
      l.token = trade.token;
      l.tokenSymbol = symbol || null;
      addWallet(l.addr, linkedName(l)); // rename: from now on it alerts normally
      save();
      log(`[links] confirmed ${l.addr} as ${linkedName(l)} (bought ${symbol || trade.token})`);
      announce(l, symbol);
      return true;
    },

    /** HTML for the /links command. */
    summary() {
      const confirmed = links.filter((l) => l.status === 'confirmed').sort((a, b) => b.confirmedAt - a.confirmedAt);
      const watching = links.filter((l) => l.status === 'watching').length;
      const rejected = links.filter((l) => l.dropReason).length;
      const head = `🔗 <b>Linked wallets</b>: ${confirmed.length} confirmed, ${watching} being watched${rejected ? `, ${rejected} rejected as someone else's` : ''}`;
      if (!confirmed.length) return `${head}\nNo confirmed links yet (a funded wallet must buy a token to confirm).`;
      const rows = confirmed.slice(0, 30).map(
        (l) =>
          `• <b>${esc(l.parentName)}</b> → <a href="https://gmgn.ai/sol/address/${l.addr}">${l.addr.slice(0, 4)}…${l.addr.slice(-4)}</a> ` +
          `(${fmtAmount(l.amount, l.symbol)}, first buy ${l.tokenSymbol ? `$${esc(l.tokenSymbol)}` : 'token'} ${ago(now() - l.confirmedAt)} ago)`
      );
      if (confirmed.length > 30) rows.push(`… and ${confirmed.length - 30} more`);
      return [head, ...rows].join('\n');
    },

    expire,
    recheck,
    /** Send any batched messages now (tests / shutdown). */
    flush() {
      for (const [p, t] of timers) clearTimeout(t);
      for (const p of [...queued.keys()]) send(p);
    },
    get size() {
      return links.length;
    },
  };
}
