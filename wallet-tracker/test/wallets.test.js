import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExtraWallets } from '../src/wallets.js';

test('parseExtraWallets reads address=Name pairs for both chains', () => {
  const w = parseExtraWallets('So11111111111111111111111111111111111111112=Alpha one;\n0xAbCdEf0123456789abcdef0123456789ABCDEF01 = Beta (linked); junk; =x');
  assert.equal(w.solana.get('So11111111111111111111111111111111111111112'), 'Alpha one');
  assert.equal(w.evm.get('0xabcdef0123456789abcdef0123456789abcdef01'), 'Beta (linked)');
  assert.equal(w.solana.size + w.evm.size, 2);
  assert.equal(parseExtraWallets(undefined).solana.size, 0);
});
