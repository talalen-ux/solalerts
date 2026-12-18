import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Small on/off switches changed from the channel (e.g. /sells on), kept in DATA_DIR/settings.json
 * so they survive restarts. `defaults` applies until a switch has been set once.
 */
export function createSettings(dataDir, defaults = {}) {
  const file = join(dataDir, 'settings.json');
  let saved = {};
  try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  const values = { ...defaults, ...saved };
  return {
    get: (key) => values[key],
    set(key, value) {
      values[key] = value;
      saved[key] = value;
      try {
        mkdirSync(dataDir, { recursive: true });
        writeFileSync(file, JSON.stringify(saved, null, 2));
      } catch { /* kept in memory only */ }
    },
  };
}
