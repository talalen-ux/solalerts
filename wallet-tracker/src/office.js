import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { createDesk } from '../office/js/desk.js';
import { TRADERS } from '../office/js/layout.js';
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
const MAX_BUFFER = 1_000_000; // a viewer this far behind is dropped

const digest = (s) => createHash('sha256').update(String(s)).digest();

/**
 * The alert office: a read-only web page where eight PAPER traders react to the alerts the bot posts.
 * Pretend money only: nothing here can trade. Returns null without a key, so it is never open by accident.
 * Traders' names never leave this file: a person becomes a stable "Smart wallet N", and only
 * DATA_DIR/office.json (never served) knows who is who.
 */
export function createOffice({ dataDir, getMarket, port = 8080, key, webDir, pollMs = 20_000, heartbeatMs = 25_000, maxClients = 50, now = Date.now }) {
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
  const desk = createDesk({ traders: TRADERS, saved: saved?.desk, now });

  // --- saving: async, one write at a time, at most one per second
  let saveTimer = null;
  let writing = Promise.resolve();
  function write() {
    clearTimeout(saveTimer);
    saveTimer = null;
    writing = writing.then(async () => {
      mkdirSync(dataDir, { recursive: true });
      await writeFile(file + '.tmp', JSON.stringify({ people: [...numbers], desk: desk.serialize() }), { mode: 0o600 });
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
  desk.on((e) => broadcast('trade', e));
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
        desk.alert({
          id: `${at.toString(36)}-${++seq}`, token, symbol, chain: 'solana', at, price, mcap, people,
          who: `Smart wallet ${numbers.get(who)}`,
          link: `https://dexscreener.com/solana/${encodeURIComponent(token)}`,
        });
        broadcast('snapshot', desk.snapshot());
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
      const tokens = desk.held();
      if (!tokens.length) return;
      const market = await getMarket('solana', tokens);
      const prices = new Map();
      for (const [token, m] of market) {
        // A drained pool still quotes a price nobody can get: treat it as no price.
        if (m?.liquidity > 0 && m.liquidity < 20_000 && m.mcap > m.liquidity * 200) continue;
        prices.set(token, m?.price);
      }
      desk.prices(prices);
      broadcast('snapshot', desk.snapshot());
      save();
    } catch (e) {
      // A failed lookup is not a missing price: the desk simply waits for the next one.
      log(`[office] prices: ${String(e?.message).slice(0, 60)}`);
    } finally {
      busy = false;
    }
  }
  const poller = setInterval(poll, pollMs);
  poller.unref?.();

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
    if (url.pathname === '/api/state') return reply(res, 200, JSON.stringify(desk.snapshot()), { 'content-type': TYPES['.json'] });
    if (url.pathname !== '/api/stream') return reply(res, 404, 'Not found');
    if (clients.size >= maxClients) return reply(res, 503, 'Office is full', { 'retry-after': '30' });
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    if (req.method === 'HEAD') return res.end();
    clients.add(res);
    res.on('close', () => clients.delete(res));
    res.write(`retry: 5000\n\n${frame('snapshot', desk.snapshot())}`);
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
    ready,
    get port() { return server.address()?.port ?? null; },
    async close() {
      clearInterval(poller);
      clearInterval(beat);
      for (const res of clients) res.destroy();
      server.close();
      server.closeAllConnections();
      await write();
    },
  };
}
