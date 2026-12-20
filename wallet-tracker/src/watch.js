import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './util.js';

/**
 * Read-only watch list for scout finds. A watched wallet's trades are recorded in the stats (hit rate,
 * peaks, realized PnL) but never alert. After `days` the wallet is dropped and its record is reported,
 * so a human can decide whether to track it for real.
 */
export function createWatch({ dataDir, days = 7, max = 30 }) {
  const file = join(dataDir, 'watch.json');
  let list = {}; // address -> { name, since, note }
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  const save = () => {
    try { mkdirSync(dataDir, { recursive: true }); writeFileSync(file, JSON.stringify(list, null, 2)); } catch (e) { log(`[watch] ${e.message}`); }
  };
  return {
    has: (a) => !!list[a],
    get: (a) => list[a],
    entries: () => Object.entries(list),
    get size() { return Object.keys(list).length; },
    /** Adds wallets not watched yet, up to `max` in total. Returns the ones added as [address, name]. */
    add(wallets, note = '') {
      const added = [];
      for (const a of wallets) {
        if (list[a] || Object.keys(list).length >= max) continue;
        list[a] = { name: `👀 ${a.slice(0, 6)}`, since: Date.now(), note };
        added.push([a, list[a].name]);
      }
      if (added.length) save();
      return added;
    },
    /** Removes and returns wallets watched for `days` or more, as [address, entry]. */
    expire(now = Date.now()) {
      const out = Object.entries(list).filter(([, w]) => now - w.since >= days * 86400_000);
      for (const [a] of out) delete list[a];
      if (out.length) save();
      return out;
    },
  };
}
