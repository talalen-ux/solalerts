import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursArg } from '../src/hours.js';

test('hoursArg reads the ways people type a window', () => {
  for (const s of ['7d', '7 d', '7 days', '7 Days', '7day', '1 week', 'week', '1w']) assert.equal(hoursArg(s), 168, s);
  assert.equal(hoursArg('24h'), 24);
  assert.equal(hoursArg('12 hours'), 12);
  assert.equal(hoursArg('48'), 48);
  assert.equal(hoursArg('30d'), 720);
  assert.equal(hoursArg('90 days'), 720);
  assert.equal(hoursArg(''), 24);
  assert.equal(hoursArg('banana'), 24);
  assert.equal(hoursArg('', 168), 168);
  for (const s of ['all', 'all time', 'alltime']) assert.equal(hoursArg(s), 720, s);
});
