// Where the numbers come from: the live server when there is one, otherwise a replay of real past alerts.
// The replay runs the same paper-trading desk (desk.js) in the browser, on compressed time. No trading code here.
import { createDesk } from './desk.js';
import { createPerps, rankAll, COIN_LIST, BAR, SLOW } from './perps.js';
import { namesOf, recruitNow, review } from './careers.js';
import { COIN_TRADERS, PERP_TRADERS } from './layout.js';

export const BASE_SPEED = 120;       // replay seconds per real second at speed 1
const BEAT = 2 * 60_000;             // held coins get their last known price again this often (replay time)
const SNAP_MS = 400;                 // at most this often to the page
const KEY = 'officeKey';

/** perps.json -> closed 5-minute bars and hourly funding, each at the moment it became known. */
function perpEvents(perps) {
  const out = [];
  if (!perps?.coins) return out;
  for (const coin of COIN_LIST) for (const [t, o, h, l, c] of perps.coins[coin]?.slow || []) out.push({ t: t + SLOW, slow: { [coin]: [{ t, o, h, l, c }] } });
  const n = Math.max(...COIN_LIST.map((c) => perps.coins[c]?.bars.length || 0));
  for (let i = 0; i < n; i++) {
    const t = perps.from + i * BAR, bars = {};
    for (const coin of COIN_LIST) { const b = perps.coins[coin]?.bars[i]; if (b) bars[coin] = [{ t, o: b[0], h: b[1], l: b[2], c: b[3] }]; }
    out.push({ t: t + BAR, bars });
  }
  for (const coin of COIN_LIST) for (const [t, rate] of perps.coins[coin]?.funding || []) out.push({ t, coin, rate });
  return out;
}

/** Turns the demo files into one list ordered by time: real alerts and real price points, nothing in between is made up. */
export function buildTimeline(demo, perps = null) {
  const out = perpEvents(perps);
  for (const { path, ...alert } of demo.alerts || []) {
    if (!alert.token || !Number.isFinite(alert.at)) continue;
    if (alert.price > 0) out.push({ t: alert.at, token: alert.token, price: alert.price });
    out.push({ t: alert.at, alert });
    for (const [min, x] of path || []) if (min > 0 && x > 0 && alert.price > 0) out.push({ t: alert.at + min * 60_000, token: alert.token, price: alert.price * x });
  }
  return out.map((e, i) => [e, i]).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]).map(([e]) => e);
}

/** Deterministic replay. advance(to) plays everything up to that moment; reset(to) starts over silently at it. */
export function createReplay(demo, { traders = COIN_TRADERS, make = createDesk, perps = null } = {}) {
  const all = buildTimeline(demo, perps);
  const from = Number.isFinite(demo.from) ? demo.from : all[0]?.t ?? 0;
  // Ten weeks of older 4-hour bars fill the charts first, so the pit can judge from the first minute.
  const older = all.filter((e) => e.slow && e.t <= from), line = all.filter((e) => e.t > from || !(e.bars || e.slow || e.coin));
  const to = Math.max(from + 60_000, Number.isFinite(demo.to) ? demo.to : line.at(-1)?.t ?? 0);
  let trades, desk, pit, clock, next, beat, last, quiet, listener = null;

  function begin() {
    clock = from; next = 0; beat = from + BEAT; last = new Map(); quiet = false;
    desk = make({ traders, now: () => clock });
    desk.on((e) => { if (!quiet) listener?.(e); });
    pit = perps ? createPerps({ traders: PERP_TRADERS }) : null;
    pit?.on((e) => { if (!quiet) listener?.(e); });
    trades = new Map();
    for (const m of [desk, pit]) m?.on((e) => { if (e.type === 'sell') { const k = `${e.traderId}:${e.gen}`; if (!trades.has(k)) trades.set(k, []); trades.get(k).push(e); } });
    pit?.slow(group(older), { from: from - SLOW });
  }
  /** Someone is out of money: review the trades, test replacements on what has happened so far, and hire. */
  function hire(m, past) {
    for (const t of m?.broke?.() || []) {
      const report = review(trades.get(`${t.id}:${t.gen}`) || [], { name: t.name, since: t.since, until: t.out });
      m.replace(t.id, t.gen, recruitNow({ trader: t, report, data: past(), taken: namesOf(api.snapshot().traders) }), clock);
    }
  }
  const group = (events) => {
    const out = Object.fromEntries(COIN_LIST.map((c) => [c, []]));
    for (const e of events) for (const c of COIN_LIST) if (e.slow?.[c]) out[c].push(...e.slow[c]);
    return out;
  };
  const barsSoFar = () => group(all.filter((e) => e.t <= clock));
  const tapeSoFar = () => all.filter((e) => !e.bars && !e.slow && !e.coin && e.t <= clock);
  const price = () => {
    const map = {};
    for (const token of desk.held()) if (last.has(token)) map[token] = last.get(token);
    desk.prices(map, clock);
  };
  function advance(until) {
    until = Math.min(until, to);
    while (true) {
      const t = Math.min(next < line.length ? line[next].t : Infinity, beat);
      if (t > until) break;
      clock = t;
      let changed = false;
      const slow = [];
      while (next < line.length && line[next].t === t) {
        const e = line[next++];
        if (e.bars) pit?.bars(e.bars);
        else if (e.slow) slow.push(e);
        else if (e.coin) pit?.funding(e.coin, e.rate, e.t);
        else if (e.alert) { if (changed) { price(); changed = false; } desk.alert(e.alert); } else { last.set(e.token, e.price); changed = true; }
      }
      if (slow.length) pit?.slow(group(slow));   // after the 5-minute bars of the same moment
      if (t >= beat) { beat = t + BEAT; changed = true; }
      if (changed) price();
      hire(desk, tapeSoFar); hire(pit, barsSoFar);
    }
    clock = Math.max(clock, until);
  }
  const api = {
    from, to, advance,
    get clock() { return clock; },
    get done() { return clock >= to; },
    snapshot() { const s = desk.snapshot(); return pit ? { ...s, traders: rankAll([...s.traders, ...pit.traders()]) } : s; },
    onEvent(fn) { listener = fn; },
    reset(at = from) { begin(); quiet = true; advance(at); quiet = false; },
    /** Plays the whole thing once, silently, and picks a moment with open positions and plenty about to happen. */
    lively(ahead = 3 * 3600_000) {
      const events = [], open = [], keep = listener;
      begin();
      listener = (e) => (e.type === 'buy' || e.type === 'sell') && !e.perp && events.push({ t: e.at, w: e.type === 'buy' ? 0.3 : e.pnl > 30 ? 3 : 1 });
      const step = 30 * 60_000, a = from + (to - from) * 0.2, b = from + (to - from) * 0.75;
      for (let t = from; t <= to; t += step) { advance(t); open.push({ t, n: desk.snapshot().traders.reduce((s, x) => s + (!x.venue && x.open.length > 0), 0) }); }
      listener = keep;
      let best = a, score = -1;
      for (const o of open) {
        if (o.t < a || o.t > b) continue;
        const s = events.reduce((n, e) => n + (e.t > o.t && e.t <= o.t + ahead ? e.w : 0), 0) * Math.min(1, o.n / 6);
        if (s > score) { score = s; best = o.t; }
      }
      const first = events.find((e) => e.t > best);
      // About four real seconds of calm, then the first trade.
      return first ? Math.max(best, first.t - 4000 * BASE_SPEED) : best;
    },
  };
  begin();
  return api;
}

export const backoff = (n, rnd = Math.random) => Math.min(30_000, 1000 * 2 ** Math.min(n, 5)) * (0.75 + rnd() * 0.5);

function readKey() {
  let key = '';
  try {
    key = new URLSearchParams(location.hash.slice(1)).get('key') || '';
    if (key) localStorage.setItem(KEY, key); else key = localStorage.getItem(KEY) || '';
  } catch { /* storage may be blocked */ }
  return key;
}

const isSnapshot = (s) => !!s && Array.isArray(s.traders) && s.traders.length > 0;

/** createFeed().start({ onSnapshot, onEvent, onStatus, onProgress }) */
export function createFeed({ base = '', demoUrl = 'demo.json', perpsUrl = 'perps.json' } = {}) {
  let cb = {}, mode = null, speed = 1, stopped = false, status = { mode: 'replay', clock: Date.now(), speed: 1 };
  let replay = null, startAt = 0, timer = 0, lastTick = 0, lastSnap = 0;
  let es = null, retry = 0, retryTimer = 0, seenAt = 0, watchdog = 0, joining = false;
  const key = typeof location === 'undefined' ? '' : readKey();
  const url = (p) => `${base}api/${p}${key ? `?key=${encodeURIComponent(key)}` : ''}`;
  const say = (extra) => { status = { ...status, ...extra }; cb.onStatus?.(status); };
  const hidden = () => typeof document !== 'undefined' && document.hidden;

  // ---- live
  let refused = false;               // the server said the key is wrong: asking again is pointless
  async function getState() {
    if (!key) return null;           // the live server always wants a key; without one this is the public replay
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 6000);
    try {
      const res = await fetch(url('state'), { signal: stop.signal, cache: 'no-store', headers: { accept: 'application/json' } });
      refused = res.status === 401 || res.status === 403;
      if (!res.ok || !/json/.test(res.headers.get('content-type') || '')) return null;
      const body = await res.json(), s = body?.snapshot ?? body;
      return isSnapshot(s) ? s : null;
    } catch { return null; } finally { clearTimeout(t); }
  }
  function snap(s) { seenAt = Date.now(); say({ mode: 'live', clock: s.at || seenAt, speed: 1, connected: true }); cb.onSnapshot?.(s); }
  function message(ev) {
    seenAt = Date.now();
    let d; try { d = JSON.parse(ev.data); } catch { return; }
    if (isSnapshot(d)) snap(d);
    else if (isSnapshot(d?.snapshot)) snap(d.snapshot);
    else {
      const e = d?.event && typeof d.event === 'object' ? d.event : d;
      if (['buy', 'sell', 'broke', 'hire', 'learn'].includes(e?.type)) { if (!hidden()) cb.onEvent?.(e); }
    }
  }
  function stream() {
    es?.close();
    const mine = es = new EventSource(url('stream'));
    for (const type of ['message', 'snapshot', 'state', 'event', 'trade', 'buy', 'sell']) mine.addEventListener(type, message);
    mine.onopen = () => { if (es === mine) { retry = 0; seenAt = Date.now(); say({ connected: true }); } };
    mine.onerror = () => { if (es === mine) lost(); };
  }
  // A dropped stream stays "live" (reconnecting): old replay trades must never pass for live ones.
  function lost() {
    es?.close(); es = null; clearTimeout(retryTimer);
    if (stopped) return;
    say({ connected: false });
    retryTimer = setTimeout(join, backoff(retry++));
  }
  async function join() {
    if (joining || stopped) return;
    joining = true; clearTimeout(retryTimer);
    const s = await getState();
    joining = false;
    if (stopped) return;
    if (!s) { lost(); return; }
    snap(s); if (!es) stream();
  }

  // ---- replay
  function sendReplay(force) {
    const now = performance.now();
    if (!force && now - lastSnap < SNAP_MS) return;
    lastSnap = now;
    say({ mode: 'replay', clock: replay.clock, speed });
    cb.onSnapshot?.(replay.snapshot());
  }
  function tick() {
    const now = performance.now(), dt = now - lastTick;
    lastTick = now;
    if (hidden()) { lastTick = now - dt; return; }                // made up in one silent step on return
    const silent = dt > 2000;
    if (silent) replay.onEvent(null);
    replay.advance(replay.clock + dt * BASE_SPEED * speed);
    if (silent) replay.onEvent((e) => cb.onEvent?.(e));
    if (replay.done) { replay.reset(startAt); cb.onRestart?.(); sendReplay(true); } else sendReplay(silent);
  }
  async function startReplay() {
    const [demo, perps] = await Promise.all([demoUrl, perpsUrl].map(async (u) => {
      const res = await fetch(u);
      if (!res.ok) throw new Error(`Could not load the replay (${res.status})`);
      return res.json();
    }));
    replay = createReplay(demo, { perps });
    if (stopped) return;
    startAt = replay.lively();
    replay.reset(startAt);
    replay.onEvent((e) => cb.onEvent?.(e));
    mode = 'replay'; lastTick = performance.now(); sendReplay(true);
    timer = setInterval(tick, 100);
  }

  /** A key but no answer: maybe the bot is restarting. Keep looking while the replay runs, then switch over. */
  function lookForLive(n = 0) {
    if (refused || stopped) return;
    retryTimer = setTimeout(async () => {
      const s = hidden() ? null : await getState();
      if (stopped) return;
      if (s) goLive(s); else lookForLive(Math.min(n + 1, 3));
    }, 30_000 * 2 ** n);
  }
  function goLive(s) {
    if (mode === 'replay') { clearInterval(timer); cb.onRestart?.(); }
    mode = 'live'; snap(s); stream();
    clearInterval(watchdog);
    watchdog = setInterval(() => { if (!hidden() && es && Date.now() - seenAt > 90_000) join(); }, 15_000);
  }

  function onVisible() {
    if (hidden() || stopped) return;
    if (mode === 'live') { retry = 0; join(); } else if (mode === 'replay') tick();
  }

  return {
    get status() { return status; },
    async start(callbacks) {
      cb = callbacks || {};
      const s = await getState();
      if (stopped) return;
      if (s) goLive(s);
      else { await startReplay(); if (key) lookForLive(); }
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('online', onVisible);
    },
    setSpeed(n) {
      if (mode !== 'replay' || ![1, 2, 4].includes(n)) return;
      tick(); speed = n; sendReplay(true);
    },
    stop() {
      stopped = true; clearInterval(timer); clearInterval(watchdog); clearTimeout(retryTimer); es?.close();
      document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', onVisible);
    },
  };
}
