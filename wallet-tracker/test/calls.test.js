import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCalls } from '../src/calls.js';

test('replies once per milestone under the original alert', async () => {
  let price = 1;
  const sent = [];
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getPrices: async (_, ts) => new Map(ts.map((t) => [t, price])), reply: (t, id) => sent.push([t, id]) });
  c.record({ chain: 'solana', token: 'T', symbol: 'MOON', price: 1, mcap: 5500, who: 'eve', msgId: 42 });
  c.record({ chain: 'solana', token: 'T', symbol: 'MOON', price: 3, mcap: 16500, who: 'other', msgId: 43 }); // not a new call
  price = 1.5; await c.poll();
  assert.equal(sent.length, 0);
  price = 2.2; await c.poll();
  price = 2.5; await c.poll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1], 42);
  assert.match(sent[0][0], /MOON 2\.2x/);
  price = 12; await c.poll(); // jumps past 5x straight to 10x: one reply, for 10x
  assert.equal(sent.length, 2);
  assert.match(sent[1][0], /🌕.*12x.*MC \$5\.5K → \$66\.0K/s);
  assert.match(c.summary(24), /peak <b>12x<\/b>/);
});
