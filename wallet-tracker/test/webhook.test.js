import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createWebhook } from '../src/webhook.js';

test('signed delivery verifies on the receiver; unsigned config refuses to send', async () => {
  const secret = 'test-secret';
  const got = new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const ts = req.headers['x-tracker-timestamp'];
        const want = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
        const ok = timingSafeEqual(Buffer.from(want), Buffer.from(req.headers['x-tracker-signature']));
        res.end('ok');
        srv.close();
        resolve({ ok, event: JSON.parse(body) });
      });
    }).listen(0, () => {
      const wh = createWebhook({ urls: `http://127.0.0.1:${srv.address().port}/hook`, secret });
      wh.send({ type: 'trade', side: 'buy', token: 'X' });
    });
  });
  const r = await got;
  assert.ok(r.ok);
  assert.equal(r.event.token, 'X');
  assert.equal(createWebhook({ urls: 'http://x', secret: '' }).enabled, false);
});
