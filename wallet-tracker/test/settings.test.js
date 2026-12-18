import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSettings } from '../src/settings.js';

test('settings: default until set, then kept across restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-'));
  const a = createSettings(dir, { sells: false });
  assert.equal(a.get('sells'), false);
  a.set('sells', true);
  assert.equal(createSettings(dir, { sells: false }).get('sells'), true);
});
