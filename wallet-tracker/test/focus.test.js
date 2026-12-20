import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusCheck } from '../src/focus.js';

test('focus: evening launch with a description passes', () => {
  assert.equal(focusCheck({ launchAt: '2026-12-19T20:10:00Z', description: 'a coin' }).pass, true);
});
test('focus: daytime launch is held back', () => {
  assert.deepEqual(focusCheck({ launchAt: '2026-12-19T11:47:33Z', description: 'x' }), { pass: false, reason: 'focus-hour' });
});
test('focus: empty description is held back, unknown is not', () => {
  assert.equal(focusCheck({ launchAt: '2026-12-19T19:00:00Z', description: '' }).reason, 'focus-no-description');
  assert.equal(focusCheck({ launchAt: '2026-12-19T19:00:00Z', description: null }).pass, true);
  assert.equal(focusCheck({ launchAt: null, description: undefined }).pass, true);
});
test('focus: 23:59 passes, 00:00 does not', () => {
  assert.equal(focusCheck({ launchAt: '2026-12-19T23:59:00Z', description: 'x' }).pass, true);
  assert.equal(focusCheck({ launchAt: '2026-12-20T00:00:00Z', description: 'x' }).pass, false);
});
