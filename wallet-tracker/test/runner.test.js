import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runnerScore } from '../src/runner.js';

const now = Date.parse('2026-12-21T20:00:00Z');
const min = (m) => now - m * 60_000;

test('runner score: fast, heavy volume, few insiders scores 4/4', () => {
  const r = runnerScore({ mcap: 80_000, launchAt: min(9), vol1h: 180_000, dump: { warn: false, insiderPct: 2 }, now });
  assert.equal(r.score, 4);
  assert.equal(r.line, '🚀 Runner score 4/4 · ⚡ $50K+ in 9m · 1h vol $180K · few insiders');
});

test('runner score: under an hour old counts once; ISO launch time works', () => {
  const r = runnerScore({ mcap: 120_000, launchAt: new Date(min(40)).toISOString(), vol1h: 20_000, dump: null, now });
  assert.equal(r.score, 1);
  assert.deepEqual(r.parts, ['$50K+ in 40m']);
});

test('runner score: crowded holders take a point off, never below 0', () => {
  assert.equal(runnerScore({ mcap: 60_000, launchAt: min(30), vol1h: 90_000, dump: { warn: true, insiderPct: 20 }, now }).score, 1);
  const r = runnerScore({ mcap: 60_000, launchAt: min(600), vol1h: 1_000, dump: { warn: false, insiderPct: 18 }, now });
  assert.equal(r.score, 0);
  assert.match(r.line, /^▫️ Runner score 0\/4 · crowded holders$/);
});

test('runner score: not given under $50K or with no market cap', () => {
  assert.equal(runnerScore({ mcap: 30_000, launchAt: min(5), vol1h: 200_000, now }), null);
  assert.equal(runnerScore({ launchAt: min(5), now }), null);
});

test('runner score: old token with nothing going for it', () => {
  const r = runnerScore({ mcap: 2_000_000, launchAt: min(3000), vol1h: 10_000, dump: { warn: false, insiderPct: null }, now });
  assert.equal(r.score, 0);
  assert.equal(r.line, '▫️ Runner score 0/4 · no runner signs yet');
});
