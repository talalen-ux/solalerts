/**
 * One key per person, so several wallets of the same trader count once in clusters and tiers.
 * "Alice PF", "alice 1", "Bob FOMO SOL (linked)", "Carl alt fomo 2" -> "alice", "bob", "carl".
 * Trailing labels that describe the wallet, not the person, are dropped. PEOPLE="wallet name=person, ..." overrides.
 */
const WALLET_WORDS = new Set(['pf', 'fomo', 'sol', 'solana', 'alt', 'new', 'old', 'eth', 'evm', 'base', 'bsc', 'main', 'wallet', 'axiom', 'gmgn', 'bullx', 'photon']);

export function createPeople(aliasText = '') {
  const aliases = new Map();
  for (const part of String(aliasText).split(/[,;\n]/)) {
    const [from, to] = part.split('=').map((x) => x?.trim().toLowerCase());
    if (from && to) aliases.set(from, to);
  }
  const cache = new Map();
  return function personKey(name) {
    const raw = String(name || '').trim().toLowerCase();
    if (cache.has(raw)) return cache.get(raw);
    let k = raw.replace(/\s*\([^)]*\)\s*$/g, '').replace(/\s*\([^)]*\)\s*$/g, '').trim();
    if (aliases.has(raw)) k = aliases.get(raw);
    else if (aliases.has(k)) k = aliases.get(k);
    else {
      const words = k.split(/\s+/);
      while (words.length > 1 && (WALLET_WORDS.has(words.at(-1)) || /^#?\d{1,2}$/.test(words.at(-1)))) words.pop();
      k = words.join(' ').replace(/\s*#\d+$/, '') || k;
    }
    if (cache.size > 10_000) cache.clear();
    cache.set(raw, k);
    return k;
  };
}
