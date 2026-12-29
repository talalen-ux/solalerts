import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExport } from '../src/export.js';
import { createOffice } from '../src/office.js';

const KEY = 'a-long-enough-data-key';
function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'export-'));
  writeFileSync(join(dataDir, 'calls.json'), '[{"token":"A"}]');
  writeFileSync(join(dataDir, 'links.json'), '"private"');
  return { dataDir, data: createExport({ dataDir, key: KEY, reports: { top: (q) => `top ${q.get('hours')}` } }) };
}
const get = (port, path, key = KEY, method = 'GET') => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: key ? { authorization: `Bearer ${key}` } : {} });

test('records are off without a proper key', () => {
  assert.equal(createExport({ dataDir: '.', key: '' }), null);
  assert.equal(createExport({ dataDir: '.', key: 'short' }), null);
});

test('records need the key in the header and only serve the known names', async (t) => {
  const server = setup().data.listen(0);
  t.after(() => server.close());
  await once(server, 'listening');
  const { port } = server.address();
  assert.equal((await get(port, '/data/calls', null)).status, 401);
  assert.equal((await get(port, '/data/calls', 'wrong')).status, 401);
  assert.equal((await get(port, `/data/calls?key=${KEY}`, null)).status, 401);
  assert.deepEqual(await (await get(port, '/data/calls')).json(), [{ token: 'A' }]);
  assert.equal(await (await get(port, '/data/top?hours=24')).text(), 'top 24');
  assert.equal((await get(port, '/data/buys')).status, 404); // not written yet
  for (const p of ['/data/links', '/data/..%2fcalls', '/data/constructor', '/data/', '/']) assert.equal((await get(port, p)).status, 404, p);
  assert.equal((await get(port, '/data/calls', KEY, 'POST')).status, 405);
});

test('the alert office hosts the records too, and its game key does not open them', async (t) => {
  const { dataDir, data } = setup();
  const office = createOffice({ dataDir, webDir: dataDir, port: 0, key: 'the-key-for-the-game', data, perps: null, getMarket: async () => new Map() });
  await office.ready;
  t.after(() => office.close());
  assert.equal((await get(office.port, '/data/calls')).status, 200);
  assert.equal((await get(office.port, '/data/calls', 'the-key-for-the-game')).status, 401);
});
