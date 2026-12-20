import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWatch } from '../src/watch.js';

test('watch: adds up to max, survives a restart, expires after the week', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-'));
  const w = createWatch({ dataDir: dir, days: 7, max: 2 });
  assert.deepEqual(w.add(['AAAAAAAAA', 'BBBBBBBBB', 'CCCCCCCCC'], '$X').map(([a]) => a), ['AAAAAAAAA', 'BBBBBBBBB']);
  assert.equal(w.add(['AAAAAAAAA']).length, 0);
  const again = createWatch({ dataDir: dir, days: 7, max: 2 });
  assert.equal(again.size, 2);
  assert.equal(again.get('AAAAAAAAA').name, '👀 AAAAAA');
  assert.equal(again.expire(Date.now() + 6 * 86400_000).length, 0);
  assert.equal(again.expire(Date.now() + 7 * 86400_000 + 1000).length, 2);
  assert.equal(again.size, 0);
});
