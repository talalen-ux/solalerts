import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from './util.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();
const FILES = ['calls', 'buys', 'signs'];

/**
 * Read-only copy of the bot's own records, so the results can be analysed without pasting them out of Telegram.
 * It holds wallet names, so it needs its own key (DATA_KEY), sent only as "Authorization: Bearer ...", never in the
 * address. It can't change anything, and only the names below can be asked for:
 *   /data/calls, /data/buys, /data/signs (the saved files) · /data/top?hours=24, /data/test (the posts, as text)
 */
export function createExport({ dataDir, key, reports = {} }) {
  if (String(key || '').length < 16) {
    if (key) log('[data] off: DATA_KEY needs 16 characters or more');
    return null;
  }
  const want = digest(key);

  async function handle(req, res, url) {
    const send = (status, body, type = 'text/plain') => {
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(body) });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Read only');
    const given = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
    if (given == null || !timingSafeEqual(digest(given), want)) return send(401, 'Key needed');
    const name = url.pathname.slice('/data/'.length);
    if (Object.hasOwn(reports, name)) return send(200, String(await reports[name](url.searchParams)));
    if (!FILES.includes(name)) return send(404, 'Not found');
    try {
      return send(200, await readFile(join(dataDir, `${name}.json`), 'utf8'), 'application/json');
    } catch {
      return send(404, 'No data yet');
    }
  }

  return {
    handle,
    /** Its own small server, for when the alert office (which can host it) is off. */
    listen(port) {
      const server = createServer((req, res) => {
        res.on('error', () => {});
        let url;
        try { url = new URL(req.url, 'http://data'); } catch { url = null; }
        if (!url?.pathname.startsWith('/data/')) return res.writeHead(404).end();
        handle(req, res, url).catch(() => (res.headersSent ? res.destroy() : res.writeHead(500).end()));
      });
      server.maxConnections = 50;
      server.on('error', (e) => log(`[data] web server: ${e.code || 'error'}`));
      server.listen(Number(port), () => log(`[data] read-only records on port ${server.address().port}`));
      return server;
    },
  };
}
