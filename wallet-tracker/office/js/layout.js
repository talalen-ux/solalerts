// Shared floor plan. Units are metres, Y is up, the room is centred on 0,0. The entrance is at +z.
export const ROOM = { w: 26, d: 40, h: 7 };
export const PLAYER = { x: 0, z: 16.5, radius: 0.4, speed: 5 };

/**
 * Twelve desks, six on each side of a centre aisle, turned towards the aisle and the entrance.
 * The last four, nearest the big screen, are the Hyperliquid pit.
 * Desk-local frame: desk centre at 0,0,0; the trader sits at local z = -0.85 facing local +z;
 * a visitor stands at local z = +1.7 looking at them. ry is the rotation about Y.
 */
export const DESKS = [
  { x: -7, z: 12.2, ry: 0.95 }, { x: 7, z: 12.2, ry: -0.95 },
  { x: -7, z: 7.2, ry: 0.95 }, { x: 7, z: 7.2, ry: -0.95 },
  { x: -7, z: 2.2, ry: 0.95 }, { x: 7, z: 2.2, ry: -0.95 },
  { x: -7, z: -2.8, ry: 0.95 }, { x: 7, z: -2.8, ry: -0.95 },
  { x: -7, z: -7.8, ry: 0.95 }, { x: 7, z: -7.8, ry: -0.95 },
  { x: -7, z: -12.8, ry: 0.95 }, { x: 7, z: -12.8, ry: -0.95 },
];
export const SEAT_Z = -0.85;
export const VISIT_Z = 1.7;

/** Desk-local point -> world {x, z}. */
export function toWorld(desk, lx, lz) {
  const c = Math.cos(desk.ry), s = Math.sin(desk.ry);
  return { x: desk.x + lx * c + lz * s, z: desk.z - lx * s + lz * c };
}

const HOUR = 3600_000;
/**
 * The cast. style decides how each one trades (js/desk.js; js/perps.js for venue 'hl'); look feeds js/characters.js.
 * Everyone trades pretend money.
 */
export const TRADERS = [
  { id: 'kaze', name: 'Kaze', role: 'The Sprinter', style: 'scalp', tweak: { minMcap: 50_000, goal: 4, stop: 0.6, hold: 3 * HOUR }, bio: 'Takes 3x and leaves. Never stays longer than 3 hours.', look: { hair: 'spiky', hairColor: '#29d3ff', eyes: '#1677ff', outfit: '#ff5d3b', accent: '#ffe14d', accessory: 'headphones', build: 'slim' } },
  { id: 'yuki', name: 'Yuki', role: 'The Ice Queen', style: 'patient', tweak: { minMcap: 50_000, goal: 2, stop: 0.6, hold: 3 * HOUR }, bio: 'Waits for 9x. Never blinks, but gives a coin only 3 hours.', look: { hair: 'long', hairColor: '#e9f1ff', eyes: '#7a5cff', outfit: '#3c4bff', accent: '#9ff0ff', accessory: 'scarf', build: 'slim' } },
  { id: 'ryu', name: 'Ryu', role: 'The Gambler', style: 'degen', tweak: { minMcap: 50_000, maxMcap: null, goal: 2, stop: 0.6, hold: 3 * HOUR }, bio: 'The biggest bets on the floor. Sells half at 5x and rides the rest to 19x.', look: { hair: 'mohawk', hairColor: '#ff3d6e', eyes: '#ffb400', outfit: '#1f1b3a', accent: '#ff3d6e', accessory: 'shades', build: 'broad' } },
  { id: 'hana', name: 'Hana', role: 'The Follower', style: 'cluster', tweak: { minMcap: 50_000, goal: 4, stop: 0.6, hold: 3 * HOUR }, bio: 'Buys only when a second wallet is in. Sells half at 5x, the rest at 13x.', look: { hair: 'twintails', hairColor: '#ff8fd0', eyes: '#19c98b', outfit: '#ffd23f', accent: '#ff5fa8', accessory: 'bow', build: 'slim' } },
  { id: 'taro', name: 'Taro', role: 'The Guard', style: 'safe', tweak: { minMcap: 50_000, goal: 4, stop: 0.6, hold: 3 * HOUR }, bio: 'Small bets. Takes 2.6x, cuts a loser fast.', look: { hair: 'short', hairColor: '#4b2e1e', eyes: '#2f8f4e', outfit: '#2fae66', accent: '#ffffff', accessory: 'glasses', build: 'broad' } },
  { id: 'mika', name: 'Mika', role: 'The Laddersmith', style: 'ladder', tweak: { minMcap: 50_000, goal: 4, stop: 0.6, hold: 3 * HOUR }, bio: 'Sells a third at 5x, a third at 13x, rides the rest.', look: { hair: 'bob', hairColor: '#7b3ff2', eyes: '#ff7a1a', outfit: '#15b8a6', accent: '#c9ff4d', accessory: 'catears', build: 'slim' } },
  { id: 'sora', name: 'Sora', role: 'The Moonchaser', style: 'moon', tweak: { minMcap: 50_000, goal: 2, stop: 0.6, hold: 3 * HOUR }, bio: 'Takes the cost out at 5x, then holds for 39x.', look: { hair: 'ponytail', hairColor: '#ff9a2e', eyes: '#3a6bff', outfit: '#ffffff', accent: '#ff9a2e', accessory: 'goggles', build: 'slim' } },
  { id: 'jin', name: 'Jin', role: 'The Machine', style: 'every', tweak: { minMcap: 50_000, goal: 4, stop: 0.6, hold: 3 * HOUR }, bio: 'Buys every alert over $50K, same size, no feelings.', look: { hair: 'slick', hairColor: '#23262f', eyes: '#ff2e2e', outfit: '#6f7a8c', accent: '#35f0c0', accessory: 'visor', build: 'broad' } },
  { id: 'rei', name: 'Rei', role: 'The Breakout', style: 'breakout', venue: 'hl', bio: 'Hyperliquid, 3x. Goes long at the top of the range, short at the bottom, and lets it run.', look: { hair: 'long', hairColor: '#2a2d52', hairTip: '#35e4ff', eyes: '#14b8e6', outfit: '#1fa2ff', accent: '#ffffff', accessory: 'headphones', top: 'bomber', build: 'slim' } },
  { id: 'kuro', name: 'Kuro', role: 'The Trend Reader', style: 'trend', venue: 'hl', bio: 'Hyperliquid, 3x. Reads the trend at five speeds and stays on its side for weeks.', look: { hair: 'spiky', hairColor: '#3b3358', eyes: '#b14dff', outfit: '#8a3ffc', accent: '#d9b8ff', accessory: 'glasses', top: 'varsity', build: 'slim' } },
  { id: 'akira', name: 'Akira', role: 'The Wave Rider', style: 'momentum', tweak: { lev: 5 }, venue: 'hl', bio: 'Hyperliquid, 5x, the highest on the floor. Rides big moves up or down until they fade.', look: { hair: 'mohawk', hairColor: '#ffcf24', eyes: '#ff3b30', outfit: '#d9203f', accent: '#ffe14d', accessory: 'shades', build: 'broad' } },
  { id: 'nami', name: 'Nami', role: 'The Hedger', style: 'pair', venue: 'hl', bio: 'Hyperliquid, 2x. Long the strongest coin, short the weakest, checked every 3 days.', look: { hair: 'bob', hairColor: '#12b89c', eyes: '#0a7cff', outfit: '#eef4ff', accent: '#5ff0cf', accessory: 'scarf', top: 'coat', build: 'slim' } },
];
export const COIN_TRADERS = TRADERS.filter((t) => !t.venue);       // react to the Solana alerts
export const PERP_TRADERS = TRADERS.filter((t) => t.venue === 'hl'); // the Hyperliquid pit
