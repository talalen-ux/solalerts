import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { appendFile, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { createDesk } from '../office/js/desk.js';
import { BAR, COIN_LIST, createPerps, rankAll, SLOW } from '../office/js/perps.js';
import { namesOf, recruit, review, trainCoins, trainPerps } from '../office/js/careers.js';
import { COIN_TRADERS, PERP_TRADERS } from '../office/js/layout.js';
import { log } from './util.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
const HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
const CSP = (scripts) => [
  "default-src 'none'", `script-src 'self' https://cdn.jsdelivr.net ${scripts}`.trim(), "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:", "connect-src 'self' https://cdn.jsdelivr.net", "worker-src 'self' blob:",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
const TAPE_DAYS = 28;
const TRAIN_EVERY = 7 * 86400_000;
const MAX_BUFFER = 1_000_000; // a viewer this far behind is dropped

const digest = (s) => createHash('sha256').update(String(s)).digest();

/** Hyperliquid's public price data. Read only: no account, no key, nothing private is sent. */
export function hyperliquid({ fetcher = fetch, url = 'https://api.hyperliquid.xyz/info' } = {}) {
  async function ask(body) {
    const res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Hyperliquid answered ${res.status}`);
    return res.json();
  }
  return {
    /** Bars that have closed by `to`: 5-minute ones, or 4-hour ones with slow. At most 5000 a call. */
    async bars(coin, from, to, slow = false) {
      const list = await ask({ type: 'candleSnapshot', req: { coin, interval: slow ? '4h' : '5m', startTime: from, endTime: to } });
      return list.filter((x) => x.t + (slow ? SLOW : BAR) <= to).map((x) => ({ t: x.t, o: +x.o, h: +x.h, l: +x.l, c: +x.c }));
    },
    funding: async (coin, from) => (await ask({ type: 'fundingHistory', coin, startTime: from })).map((x) => ({ t: x.time, rate: +x.fundingRate })),
    async mids() { const m = await ask({ type: 'allMids' }); return Object.fromEntries(COIN_LIST.map((c) => [c, +m[c]])); },
  };
}

/**
 * The alert office: a read-only web page where eight PAPER traders react to the alerts the bot posts,
 * and four more trade Hyperliquid perpetuals on leverage, also on paper.
 * Pretend money only: nothing here can trade. Returns null without a key, so it is never open by accident.
 * Traders' names never leave this file: a person becomes a stable "Smart wallet N", and only
 * DATA_DIR/office.json (never served) knows who is who.
 */
export function createOffice({ dataDir, getMarket, port = 8080, key, webDir, pollMs = 20_000, heartbeatMs = 25_000, maxClients = 50, now = Date.now, perps = hyperliquid(), data = null }) {
  key = String(key || '').trim();
  if (!key) return null;
  if (key.length < 16) log('[office] OFFICE_KEY is short: use 16 characters or more');
  const keyHash = digest(key);
  const file = join(dataDir, 'office.json');

  // Never log what is in the file, or a parse error's message (it quotes the file): it holds names.
  let saved = null;
  try {
    if (existsSync(file)) saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    log('[office] office.json is unreadable: starting over, the old file is kept as office.json.bad');
    try { renameSync(file, file + '.bad'); } catch { /* nothing more to do */ }
  }
  const numbers = new Map(Array.isArray(saved?.people) ? saved.people.filter((e) => Array.isArray(e) && Number.isInteger(e[1])) : []);
  let nextNumber = Math.max(0, ...numbers.values()) + 1;
  let seq = 0;
  const desk = createDesk({ traders: COIN_TRADERS, saved: saved?.desk, now });
  const pit = createPerps({ traders: PERP_TRADERS, saved: saved?.pit });
  const opened = now();
  let trainedAt = saved?.trainedAt > 0 ? saved.trainedAt : 0;
  const snapshot = () => { const s = desk.snapshot(); return { ...s, traders: rankAll([...s.traders, ...pit.traders()]) }; };

  // --- saving: async, one write at a time, at most one per second
  let saveTimer = null;
  let writing = Promise.resolve();
  function write() {
    clearTimeout(saveTimer);
    saveTimer = null;
    writing = writing.then(async () => {
      mkdirSync(dataDir, { recursive: true });
      await writeFile(file + '.tmp', JSON.stringify({ people: [...numbers], desk: desk.serialize(), pit: pit.serialize(), trainedAt }), { mode: 0o600 });
      await rename(file + '.tmp', file);
    }).catch((e) => log(`[office] save failed: ${e.code || 'error'}`));
    return writing;
  }
  function save() {
    saveTimer ??= setTimeout(write, 1000);
    saveTimer.unref?.();
  }

  // --- live viewers
  const clients = new Set();
  function send(res, chunk) {
    if (res.writableLength > MAX_BUFFER) return void res.destroy();
    res.write(chunk);
  }
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const broadcast = (event, data) => {
    if (!clients.size) return;
    const chunk = frame(event, data);
    for (const res of clients) send(res, chunk);
  };
  // --- the full record: every trade ever made (trades.jsonl), and the alerts and prices seen lately (tape.jsonl),
  //     which is what replacements are tested on
  const book = join(dataDir, 'trades.jsonl'), reel = join(dataDir, 'tape.jsonl');
  const lines = (path) => { try { return readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }); } catch { return []; } };
  let appending = Promise.resolve();
  const append = (path, row) => {
    appending = appending.then(() => { mkdirSync(dataDir, { recursive: true }); return appendFile(path, JSON.stringify(row) + '\n', { mode: 0o600 }); })
      .catch((e) => log(`[office] record failed: ${e.code || 'error'}`));
  };
  let tape = lines(reel), pruned = 0;
  function pruneTape() {
    if (now() - pruned < 86400_000) return;
    pruned = now();
    const keep = tape.filter((e) => e.t > now() - TAPE_DAYS * 86400_000);
    if (keep.length === tape.length) return;
    tape = keep;
    appending = appending.then(async () => { await writeFile(reel + '.tmp', keep.map((e) => JSON.stringify(e) + '\n').join(''), { mode: 0o600 }); await rename(reel + '.tmp', reel); })
      .catch((e) => log(`[office] record failed: ${e.code || 'error'}`));
  }
  const toTape = (row) => { tape.push(row); append(reel, row); };
  // Each coin is followed for two days after its last alert, held or not: a replacement may hold longer than anyone here did.
  const watched = new Map(), noted = new Map();
  for (const e of tape) if (e.alert) watched.set(e.alert.token, e.t);
  /** A price goes on the tape when it moved 4%, once in half an hour otherwise, and when it disappears. */
  function note(token, price) {
    const at = now(), p = price > 0 ? price : null, last = noted.get(token);
    if (last && (p === null ? last.p === null : last.p !== null && Math.abs(p / last.p - 1) < 0.04 && at - last.at < 1800_000)) return;
    noted.set(token, { p, at });
    toTape({ t: at, token, price: p });
  }
  for (const m of [desk, pit]) m.on((e) => { append(book, e); broadcast('trade', e); });
  const beat = setInterval(() => { for (const res of clients) send(res, ': ping\n\n'); }, heartbeatMs);
  beat.unref?.();

  /** Tell the office about a posted alert. Returns at once and never throws. */
  function alert(a) {
    const at = now();
    setImmediate(() => {
      try {
        const { token, symbol, price, mcap, person, people } = a || {};
        if (typeof token !== 'string' || !token) return;
        const who = String(person || '');
        if (!numbers.has(who)) numbers.set(who, nextNumber++);
        const entry = {
          id: `${at.toString(36)}-${++seq}`, token, symbol, chain: 'solana', at, price, mcap, people,
          who: `Smart wallet ${numbers.get(who)}`,
          link: `https://dexscreener.com/solana/${encodeURIComponent(token)}`,
        };
        if (desk.alert(entry)) { toTape({ t: at, alert: entry }); watched.set(token, at); note(token, price); }
        broadcast('snapshot', snapshot());
        save();
      } catch {
        log('[office] could not take an alert');
      }
    });
  }

  // --- prices, only while something is held
  let busy = false;
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      for (const [k, t] of watched) if (now() - t > 2 * 86400_000) { watched.delete(k); noted.delete(k); }
      pruneTape();
      const tokens = [...new Set([...desk.held(), ...watched.keys()])];
      if (!tokens.length) return;
      const market = await getMarket('solana', tokens);
      const prices = new Map();
      for (const [token, m] of market) {
        // A drained pool still quotes a price nobody can get: treat it as no price.
        if (m?.liquidity > 0 && m.liquidity < 20_000 && m.mcap > m.liquidity * 200) continue;
        prices.set(token, m?.price);
      }
      for (const k of watched.keys()) note(k, prices.get(k));
      desk.prices(prices);
      broadcast('snapshot', snapshot());
      save();
      hire();
    } catch (e) {
      // A failed lookup is not a missing price: the desk simply waits for the next one.
      log(`[office] prices: ${String(e?.message).slice(0, 60)}`);
    } finally {
      busy = false;
    }
  }
  const poller = setInterval(poll, pollMs);
  poller.unref?.();

  // --- the Hyperliquid pit: each closed 5-minute bar once, funding once an hour, prices in between
  let pitBusy = false, pitWait = 0, fails = 0, hour = 0;
  async function pollPit() {
    if (pitBusy || now() < pitWait) return;
    pitBusy = true;
    try {
      const to = now(), day = to - 25 * 3600_000;
      // 4-hour bars first in line but acted on last, so a decision fills at the newest price.
      const slowDue = COIN_LIST.filter((c) => to >= (pit.lastSlow(c) || -Infinity) + SLOW + 3000), slow = {};
      for (const c of slowDue) slow[c] = await perps.bars(c, (pit.lastSlow(c) || to - 420 * SLOW), to, true);
      // Three seconds' grace, so the exchange has finished the bar.
      const due = COIN_LIST.filter((c) => to >= (pit.lastBar(c) || -Infinity) + 2 * BAR + 3000);
      if (due.length) {
        const map = {};
        // After a restart anything still open is followed through the gap (up to 4 days).
        const since = Math.max(to - 4 * 86400_000, (pit.lastDone() || to) - 4 * BAR);
        for (const c of due) map[c] = await perps.bars(c, pit.lastBar(c) ? pit.lastBar(c) + 1 : since, to);
        pit.bars(map);
      }
      if (slowDue.length) pit.slow(slow, { from: opened - SLOW });
      if (Math.floor(to / 3600_000) !== hour && to % 3600_000 > 30_000) {
        for (const c of COIN_LIST) for (const f of await perps.funding(c, hour ? to - 2 * 3600_000 : day)) pit.funding(c, f.rate, f.t);
        hour = Math.floor(to / 3600_000);
      }
      if (pit.traders().some((t) => t.open.length)) pit.marks(await perps.mids());
      if (fails) log('[office] Hyperliquid prices are back');
      fails = 0;
      broadcast('snapshot', snapshot());
      save();
      hire();
      train();
    } catch (e) {
      if (!fails++) log(`[office] Hyperliquid: ${String(e?.message).slice(0, 60)}`);
      pitWait = now() + Math.min(300_000, 15_000 * 2 ** Math.min(fails, 5));
    } finally {
      pitBusy = false;
    }
  }
  const pitPoller = perps ? setInterval(pollPit, pollMs) : null;
  pitPoller?.unref?.();
  if (perps) setImmediate(pollPit);

  // --- somebody is out of money: read every trade they made, test replacements, hire the best one
  let hiring = null, hireWait = 0;
  function hire() {
    if (hiring || now() < hireWait || !(desk.broke().length || pit.broke().length)) return hiring;
    return hiring = (async () => {
      for (const m of [desk, pit]) for (const t of m.broke()) {
        await appending;
        const report = review(lines(book).filter((e) => e.traderId === t.id && e.gen === t.gen), { name: t.name, since: t.since, until: t.out });
        let data = tape;
        if (m === pit) {
          data = {};
          for (const c of COIN_LIST) data[c] = await perps.bars(c, now() - 5000 * SLOW, now(), true);
        }
        const work = recruit({ trader: t, report, data: m === desk ? [...tape] : data, taken: namesOf(snapshot().traders) });
        let step = work.next();
        while (!step.done) { await new Promise((r) => setImmediate(r)); step = work.next(); } // alerts keep flowing meanwhile
        m.replace(t.id, t.gen, step.value, now());
        log(`[office] ${t.name} went broke after ${report.trades} trades, ${step.value.name} takes the desk`);
        broadcast('snapshot', snapshot());
        save();
      }
    })().catch((e) => { hireWait = now() + 300_000; log(`[office] hiring: ${String(e?.message).slice(0, 60)}`); }).finally(() => { hiring = null; });
  }

  // --- training: once a week, on the full price history. trainedAt is saved, so restarts don't repeat it.
  let training = null, trainWait = 0;
  function train() {
    if (training || hiring || now() < Math.max(trainWait, trainedAt + TRAIN_EVERY)) return training;
    return training = (async () => {
      const data = {};
      if (perps) for (const c of COIN_LIST) data[c] = await perps.bars(c, now() - 5000 * SLOW, now(), true);
      let changed = 0, total = 0;
      for (const [m, work] of [[desk, trainCoins(desk.seats(), [...tape])], ...(perps ? [[pit, trainPerps(pit.seats(), data)]] : [])]) {
        let step = work.next();
        while (!step.done) { await new Promise((r) => setImmediate(r)); step = work.next(); }
        for (const l of step.value) { total++; changed += m.learn(l.id, l.gen, l, now()); }
      }
      trainedAt = now();
      log(`[office] training done: ${changed} of ${total} traders changed their rules`);
      broadcast('snapshot', snapshot());
      save();
    })().catch((e) => { trainWait = now() + 3600_000; log(`[office] training: ${String(e?.message).slice(0, 60)}`); }).finally(() => { training = null; });
  }

  // --- web server
  const reply = (res, status, body = '', headers = {}) => {
    res.writeHead(status, { ...HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers, 'content-length': Buffer.byteLength(body) });
    res.end(res.req.method === 'HEAD' ? undefined : body);
  };

  function allowed(req, url) {
    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
    const given = bearer ?? url.searchParams.get('key');
    return given != null && timingSafeEqual(digest(given), keyHash);
  }

  function api(req, res, url) {
    if (!allowed(req, url)) return reply(res, 401, 'Key needed');
    if (url.pathname === '/api/state') return reply(res, 200, JSON.stringify(snapshot()), { 'content-type': TYPES['.json'] });
    if (url.pathname !== '/api/stream') return reply(res, 404, 'Not found');
    if (clients.size >= maxClients) return reply(res, 503, 'Office is full', { 'retry-after': '30' });
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    if (req.method === 'HEAD') return res.end();
    clients.add(res);
    res.on('close', () => clients.delete(res));
    res.write(`retry: 5000\n\n${frame('snapshot', snapshot())}`);
  }

  async function page(req, res, url) {
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { return reply(res, 400, 'Bad request'); }
    if (path.endsWith('/')) path += 'index.html';
    const parts = path.split('/').slice(1);
    const type = TYPES[extname(path).toLowerCase()];
    // No dot files, no "..", nothing odd; then the real path must still be inside the folder (links included).
    if (!type || !parts.every((p) => /^[\w-][\w.-]*$/.test(p))) return reply(res, 404, 'Not found');
    let body, tag;
    try {
      const root = await realpath(webDir);
      const real = await realpath(join(root, ...parts));
      const info = await stat(real);
      if (!real.startsWith(root + sep) || !info.isFile()) return reply(res, 404, 'Not found');
      tag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
      body = await readFile(real);
    } catch {
      return reply(res, 404, 'Not found');
    }
    const headers = { ...HEADERS, 'content-type': type, 'cache-control': 'no-cache', etag: tag };
    if (type === TYPES['.html']) {
      // Inline scripts of our own page (the import map) are allowed by hash, nothing else inline runs.
      const hashes = [...body.toString().matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => `'sha256-${digest(m[1]).toString('base64')}'`);
      headers['content-security-policy'] = CSP(hashes.join(' '));
    }
    if (req.headers['if-none-match'] === tag) return res.writeHead(304, headers).end();
    res.writeHead(200, { ...headers, 'content-length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = createServer((req, res) => {
    res.on('error', () => {});
    (async () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'Read only', { allow: 'GET, HEAD' });
      if (!/^\/(?!\/)/.test(req.url)) return reply(res, 400, 'Bad request');
      let url;
      try { url = new URL(req.url, 'http://office'); } catch { return reply(res, 400, 'Bad request'); }
      if (data && url.pathname.startsWith('/data/')) return data.handle(req, res, url);
      return url.pathname.startsWith('/api/') ? api(req, res, url) : page(req, res, url);
    })().catch(() => {
      log('[office] request failed');
      if (res.headersSent) res.destroy();
      else reply(res, 500, 'Error');
    });
  });
  server.maxConnections = 300;
  const ready = new Promise((done) => {
    server.once('listening', () => { log(`[office] open on port ${server.address().port}`); done(true); });
    server.on('error', (e) => { log(`[office] web server: ${e.code || 'error'}`); done(false); });
  });
  try { server.listen(Number(port)); } catch { log('[office] bad port: the page is off'); }

  return {
    alert,
    poll,
    pollPit,
    hire,
    train,
    ready,
    get port() { return server.address()?.port ?? null; },
    async close() {
      clearInterval(poller);
      clearInterval(pitPoller);
      clearInterval(beat);
      for (const res of clients) res.destroy();
      server.close();
      server.closeAllConnections();
      await hiring;
      await training;
      await write();
      await appending;
    },
  };
}
