import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBuy, formatCompact } from '../src/format.js';
import { distinctPeople } from '../src/tier.js';

const buy = { side: 'buy', chain: 'solana', wallet: 'W', name: 'alice', token: 'Tpump', amount: 1000, spent: { amount: 1, symbol: 'SOL' }, sig: 's' };

test('curve tier header and X marker', () => {
  const tier = { level: 'S', curve: true, count: 2, fastMs: 50 * 60_000, firstName: 'bob', top: [] };
  const head = formatBuy(buy, { symbol: 'DMR', mcap: 11_700, twitter: 'https://x.com/dmr' }, { spentUsd: 200, buyers: ['bob', 'alice'], nth: 1, tier }).split('\n')[1];
  assert.match(head, /🎓 <b>CURVE · 2 IN<\/b>/);
  assert.match(head, /SUB \$20K/);
  assert.match(head, /📣 X/);
});

test('compact line for solo buys with no socials', () => {
  const t = formatCompact(buy, { symbol: 'NOPE', mcap: 9000 }, { spentUsd: 120, nth: 1 });
  assert.equal(t.split('\n').length, 3); // line, links, CA
  assert.match(t, /▫️ alice bought \$120 of <b>\$NOPE<\/b> · MC \$9\.0K · no socials/);
  assert.match(t, /<code>Tpump<\/code>/);
});

test('distinctPeople folds bundle wallets and drops weak ones', () => {
  const t0 = 1_000_000;
  const h = new Map([
    ['a', { name: 'A', first: t0 }],
    ['a2', { name: 'A2', first: t0 + 5_000 }], // 5s later: bundle
    ['w', { name: 'W', first: t0 + 60_000 }], // weak
    ['b', { name: 'B', first: t0 + 30 * 60_000 }],
  ]);
  const p = distinctPeople(h, { bundleMs: 20_000, weak: new Set(['w']) }).map(([k]) => k);
  assert.deepEqual(p, ['a', 'b']);
});
