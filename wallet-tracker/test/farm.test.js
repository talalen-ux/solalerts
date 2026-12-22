import test from 'node:test';
import assert from 'node:assert/strict';
import { farmHit } from '../src/safety.js';

const DEV = '8ZN71XTdVo8yRovnGLmNgW3Tgniw6A4J3JGLvPD686FP';
const SELLER = 'Cu1cXMvtXdEafDoPjtvjxgvyXHAK7Yh8AFvuKUVDy6yG';

test('farmHit: a token-factory wallet in the holder list (even at 0%) or as creator flags the token', () => {
  assert.equal(farmHit({ creator: 'X', topHolders: [{ owner: 'A', pct: 30 }, { owner: SELLER, pct: 0 }] }), true);
  assert.equal(farmHit({ creator: DEV, topHolders: [] }), true);
  assert.equal(farmHit({ creator: 'X', topHolders: [{ owner: 'A', pct: 30 }] }), false);
  assert.equal(farmHit(null), false);
  assert.equal(farmHit({ creator: DEV }, new Set()), false);
});
