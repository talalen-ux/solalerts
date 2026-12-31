import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './util.js';

/**
 * What the bot remembers about recent buys, kept across restarts (DATA_DIR/memory.json): who is in each token
 * ("2 IN", tiers) and each person's earlier buys (repeat buys stay muted). Without it every deploy forgot both.
 * holders: token -> Map(person -> { name, at, first }) · buyCount: `${person}:${token}` -> { n, firstUsd, at }
 */
export function createMemory({ dataDir, holders, buyCount, holdMs, repeatMs, saveMs = 10_000, now = Date.now }) {
  const file = join(dataDir, 'memory.json');
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    for (const [token, people] of saved.holders || []) {
      const m = new Map(people.filter(([, v]) => now() - v.at <= holdMs));
      if (m.size) holders.set(token, m);
    }
    for (const [k, v] of saved.buyCount || []) if (now() - v.at <= repeatMs) buyCount.set(k, v);
    log(`[memory] restored ${holders.size} tokens and ${buyCount.size} earlier buys`);
  } catch (e) {
    if (e.code !== 'ENOENT') log(`[memory] could not read ${file}: ${e.message}`);
  }

  let last = '';
  function save() {
    const text = JSON.stringify({
      holders: [...holders].map(([t, m]) => [t, [...m].filter(([, v]) => now() - v.at <= holdMs)]).filter(([, m]) => m.length),
      buyCount: [...buyCount].filter(([, v]) => now() - v.at <= repeatMs),
    });
    if (text === last) return;
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file + '.tmp', text);
      renameSync(file + '.tmp', file);
      last = text;
    } catch (e) {
      log(`[memory] save failed: ${e.message}`);
    }
  }
  const timer = setInterval(save, saveMs);
  timer.unref?.();
  return { save, stop: () => clearInterval(timer) };
}
