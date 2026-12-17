import { createPrivateKey, createPublicKey, sign as edSign } from 'node:crypto';

// ---------- base58 ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58decode(s) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error('bad base58');
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== '1') break;
    bytes.unshift(0);
  }
  return Buffer.from(bytes);
}
export function b58encode(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0'));
  let out = '';
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of buf) {
    if (b !== 0) break;
    out = '1' + out;
  }
  return out;
}

// ---------- keys and signing (ed25519 from node:crypto, no web3.js needed) ----------
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
export function loadKeypair(secretB58) {
  const raw = b58decode(secretB58.trim());
  if (raw.length !== 64) throw new Error('PRIVATE_KEY must be a base58 64-byte secret key');
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, raw.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (!pub.equals(raw.subarray(32))) throw new Error('PRIVATE_KEY public half does not match');
  return { key, publicKey: b58encode(pub) };
}

function shortvec(buf, off) {
  let len = 0;
  let size = 0;
  for (;;) {
    const b = buf[off + size];
    len |= (b & 0x7f) << (7 * size);
    size++;
    if (!(b & 0x80)) break;
  }
  return [len, size];
}

/**
 * Sign a serialized (legacy or v0) transaction from Jupiter as its fee payer.
 * Refuses if the first signer is not our wallet.
 */
export function signTx(b64, kp) {
  const tx = Buffer.from(b64, 'base64');
  const [nSig, sz] = shortvec(tx, 0);
  const msgOff = sz + 64 * nSig;
  const msg = tx.subarray(msgOff);
  let o = msg[0] & 0x80 ? 1 : 0; // v0 messages start with a version byte
  o += 3; // header
  const [, ksz] = shortvec(msg, o);
  const payer = b58encode(msg.subarray(o + ksz, o + ksz + 32));
  if (payer !== kp.publicKey) throw new Error(`transaction fee payer ${payer} is not our wallet`);
  edSign(null, msg, kp.key).copy(tx, sz);
  return tx.toString('base64');
}

// ---------- RPC ----------
export async function rpc(url, method, params) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
