import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemory } from '../src/memory.js';

const HOUR = 3600_000;
const open = (dataDir, now) => {
  const holders = new Map(), buyCount = new Map();
  const m = createMemory({ dataDir, holders, buyCount, holdMs: 6 * HOUR, repeatMs: 6 * HOUR, now: () => now });
  m.stop();
  return { holders, buyCount, save: m.save };
};

test('who is in a token and repeat buys survive a restart, old ones expire', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-'));
  const a = open(dir, 0);
  a.holders.set('T', new Map([['amy', { name: 'Amy PF', at: 0, first: 0 }], ['bob', { name: 'Bob', at: 5 * HOUR, first: 4 * HOUR }]]));
  a.buyCount.set('amy:T', { n: 2, firstUsd: 100, at: 0 });
  a.save();
  const b = open(dir, HOUR);
  assert.deepEqual([...b.holders.get('T').keys()], ['amy', 'bob']);
  assert.equal(b.buyCount.get('amy:T').n, 2);
  const c = open(dir, 7 * HOUR);
  assert.deepEqual([...c.holders.get('T').keys()], ['bob']);
  assert.equal(c.buyCount.size, 0);
});

test('a missing or broken memory file starts empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-'));
  assert.equal(open(dir, 0).holders.size, 0);
  writeFileSync(join(dir, 'memory.json'), '{broken');
  assert.equal(open(dir, 0).holders.size, 0);
});
