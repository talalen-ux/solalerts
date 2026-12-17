import { readFileSync } from 'node:fs';

/** Minimal RFC-4180 CSV line parser (handles quoted fields and "" escapes). */
function parseLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') out.push(cur), (cur = '');
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * Load wallets from the exported CSV (Address,Name,Type,Status,...).
 * Returns { solana: Map<address, name>, evm: Map<lowercaseAddress, name> }.
 */
export function loadWallets(path) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const header = parseLine(lines.shift()).map((h) => h.trim().toLowerCase());
  const col = (n) => header.indexOf(n);
  const [iAddr, iName, iType, iStatus] = ['address', 'name', 'type', 'status'].map(col);
  if (iAddr < 0 || iName < 0) throw new Error(`${path}: needs Address and Name columns`);

  const solana = new Map();
  const evm = new Map();
  for (const line of lines) {
    const f = parseLine(line);
    const addr = f[iAddr]?.trim();
    if (!addr) continue;
    if (iStatus >= 0 && f[iStatus] && f[iStatus].trim().toLowerCase() !== 'active') continue;
    const name = (f[iName] || '').trim() || addr.slice(0, 6);
    const type = (iType >= 0 ? f[iType] : '').trim().toLowerCase();
    if (type === 'evm' || /^0x[0-9a-fA-F]{40}$/.test(addr)) evm.set(addr.toLowerCase(), name);
    else if (type === 'solana' || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) solana.set(addr, name);
  }
  return { solana, evm };
}

/**
 * Extra wallets from an env variable, so private additions stay out of the repo.
 * Format: "address=Name; address=Name" (separators: ; or newline). Returns the same shape as loadWallets.
 */
export function parseExtraWallets(text) {
  const solana = new Map();
  const evm = new Map();
  for (const part of String(text || '').split(/[;\n]/)) {
    const m = part.trim().match(/^([0-9A-Za-z]+)\s*[=:]\s*(.*)$/);
    if (!m) continue;
    const [, addr, raw] = m;
    const name = raw.trim() || addr.slice(0, 6);
    if (/^0x[0-9a-fA-F]{40}$/.test(addr)) evm.set(addr.toLowerCase(), name);
    else if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) solana.set(addr, name);
  }
  return { solana, evm };
}
