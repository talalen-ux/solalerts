/**
 * Wallet-link detection: when a tracked wallet moves money straight to another wallet
 * (a plain SOL / USDC / USDT transfer, not a swap), that wallet may be the same person's
 * new wallet.
 */
const SYSTEM = '11111111111111111111111111111111';
const OK_PROGRAMS = new Set([
  SYSTEM,
  'ComputeBudget111111111111111111111111111111',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', // associated token account
]);
const STABLES = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT' };

const keyOf = (k) => (typeof k === 'string' ? k : k.pubkey);
/** UI-amount change of one token account in a transaction (null when unknown). */
function uiDelta(meta, keys, account) {
  const find = (list) => (list || []).find((b) => keys[b.accountIndex] === account);
  const post = find(meta.postTokenBalances), pre = find(meta.preTokenBalances);
  if (!post) return null;
  return Math.abs(Number(post.uiTokenAmount?.uiAmountString || 0) - Number(pre?.uiTokenAmount?.uiAmountString || 0));
}

/**
 * Plain transfers in a jsonParsed transaction that involve `wallet`.
 * Returns [{ dir: 'out'|'in', counterparty, amount, symbol }] or [] when the tx does anything
 * else (swaps, bots, program calls), so trading-bot fees and DEX routes are never mistaken
 * for a wallet move.
 * With { tokens: true }, transfers of any other token are returned too, as
 * { ..., symbol: 'TOKEN', mint } (a memecoin bag moved to another wallet).
 */
export function plainTransfers(tx, wallet, { tokens = false } = {}) {
  const meta = tx?.meta;
  if (!meta || meta.err) return [];
  const ix = tx.transaction.message.instructions || [];
  if (!ix.length || ix.some((i) => !OK_PROGRAMS.has(i.programId))) return [];
  const keys = tx.transaction.message.accountKeys.map(keyOf);
  const ownerOf = new Map(); // token account -> owner
  const mintOf = new Map(); // token account -> mint
  for (const b of [...(meta.preTokenBalances || []), ...(meta.postTokenBalances || [])]) {
    ownerOf.set(keys[b.accountIndex], b.owner);
    mintOf.set(keys[b.accountIndex], b.mint);
  }
  const out = [];
  for (const i of ix) {
    const p = i.parsed;
    if (!p || typeof p !== 'object') continue;
    if (i.programId === SYSTEM && p.type === 'transfer') {
      const { source, destination, lamports } = p.info;
      const amount = lamports / 1e9;
      if (source === wallet && destination !== wallet) out.push({ dir: 'out', counterparty: destination, amount, symbol: 'SOL' });
      else if (destination === wallet && source !== wallet) out.push({ dir: 'in', counterparty: source, amount, symbol: 'SOL' });
    } else if (p.type === 'transferChecked' || p.type === 'transfer') {
      const mint = p.info?.mint || mintOf.get(p.info?.source) || mintOf.get(p.info?.destination);
      const stable = STABLES[mint];
      if (!stable && !(tokens && mint)) continue;
      const from = p.info.authority || p.info.multisigAuthority || ownerOf.get(p.info.source);
      const to = ownerOf.get(p.info.destination);
      // A plain 'transfer' carries raw units only; the balance change gives the UI amount.
      const amount = Number(p.info.tokenAmount?.uiAmountString ?? p.info.tokenAmount?.uiAmount ?? uiDelta(meta, keys, p.info.destination) ?? 0);
      if (!to || !from) continue;
      const tag = stable ? { symbol: stable } : { symbol: 'TOKEN', mint };
      if (from === wallet && to !== wallet) out.push({ dir: 'out', counterparty: to, amount, ...tag });
      else if (to === wallet && from !== wallet) out.push({ dir: 'in', counterparty: from, amount, ...tag });
    }
  }
  return out;
}

const INVOKE = /^Program (\S+) invoke \[\d+\]$/;
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);

/**
 * Cheap pre-filter on logsNotification logs: true when every program invoked (at any depth)
 * is System / ComputeBudget / Memo / Token / Token-2022 / ATA, and at least one of them moves
 * value (System or a token program). Only these txs can be plain wallet-to-wallet transfers,
 * so only these are worth a getTransaction for link detection.
 */
export function isPlainTransferLogs(logs) {
  if (!Array.isArray(logs)) return false;
  let moves = false;
  let any = false;
  for (const l of logs) {
    const m = INVOKE.exec(l);
    if (!m) continue;
    any = true;
    if (!OK_PROGRAMS.has(m[1])) return false;
    if (m[1] === SYSTEM || TOKEN_PROGRAMS.has(m[1])) moves = true;
  }
  return any && moves;
}
