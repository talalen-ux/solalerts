// Furniture and toys. Every function draws into shared kits and returns nothing but colliders.
import * as THREE from 'three';
import { mat, roundRect } from './world-kit.js';
import { SEAT_Z } from './layout.js';

const WHITE = '#f7f5ff', DARK = '#2c2366', MID = '#4a3fb8', GOLD = '#ffd23f';

/** One desk with chair, monitors, keyboard, holo projector and a personal toy. */
export function desk(kits, base, trader, i) {
  const a = trader.look.accent, p = kits.solid.pen(base), f = kits.fine.pen(base), g = kits.glow.pen(base), h = kits.halo.pen(base);
  // Top: a chunky rounded slab with a coloured edge.
  p.slab(roundRect(2.3, .98, .3), .05, .02, WHITE, 0, .7, 0, -Math.PI / 2);
  p.slab(roundRect(2.36, 1.04, .32), .05, .02, a, 0, .625, 0, -Math.PI / 2);
  p.box(.2, .62, .78, .07, DARK, -.95, .31, .02); p.box(.2, .62, .78, .07, DARK, .95, .31, .02);
  p.box(1.86, .5, .1, .05, MID, 0, .36, .36);
  g.box(2.0, .035, .05, .015, a, 0, .055, .45);
  h.quad(3.6, 2.2, a, 0, .03, .75, -Math.PI / 2);
  // Keyboard, mouse, mat.
  f.box(.86, .012, .32, .005, MID, 0, .776, -.29);
  p.box(.5, .028, .17, .012, DARK, -.04, .795, -.29);
  for (let r = 0; r < 3; r++) for (let k = 0; k < 9; k++)
    f.geo(new THREE.BoxGeometry(.042, .014, .038), (r * 9 + k) % 7 === 3 ? a : WHITE, -.248 + k * .052, .815, -.342 + r * .05);
  f.ball(.045, WHITE, .32, .79, -.28, 0, 0, 0, .8, .55, 1.15);
  // Monitors turned to the trader, with a clear gap in the middle.
  for (const s of [-1, 1]) {
    const m = base.clone().multiply(monitorMatrix(s)), q = kits.solid.pen(m), gq = kits.glow.pen(m);
    q.box(.62, .4, .045, .02, DARK, 0, 0, -.03);
    q.box(.3, .2, .05, .02, a, 0, 0, -.06);
    gq.ring(.055, .013, '#ffffff', 0, 0, -.09);
    q.box(.07, .24, .05, .02, WHITE, 0, -.21, -.07);
    q.cyl(.13, .15, .025, WHITE, 0, -.292, -.05);
  }
  // Mug.
  p.cyl(.05, .043, .1, a, -.52, .82, -.3); p.ring(.032, .01, a, -.575, .82, -.3);
  // Chair.
  const c = kits.solid.pen(base.clone().multiply(mat(0, 0, SEAT_Z))), w = kits.fine.pen(base.clone().multiply(mat(0, 0, SEAT_Z)));
  c.box(.56, .12, .54, .05, a, 0, .4, 0); c.box(.6, .08, .58, .04, DARK, 0, .33, 0);
  c.box(.54, .66, .12, .055, DARK, 0, .82, -.31, -.1); c.box(.3, .56, .05, .02, a, 0, .82, -.25, -.1);
  c.cyl(.045, .045, .22, WHITE, 0, .2, 0);
  for (let k = 0; k < 5; k++) { const t = k * 1.2566; w.box(.3, .05, .07, .02, WHITE, Math.sin(t) * .15, .08, Math.cos(t) * .15, 0, t + Math.PI / 2); w.ball(.042, DARK, Math.sin(t) * .29, .042, Math.cos(t) * .29); }
  // Projector for the holo board.
  const j = kits.solid.pen(base.clone().multiply(mat(0, 0, BOARD_Z)));
  j.cyl(.26, .34, .16, DARK, 0, .08, 0); j.ring(.24, .035, a, 0, .17, 0, Math.PI / 2);
  kits.glow.pen(base).cyl(.16, .16, .02, a, 0, .175, BOARD_Z);
  toy(p, g, i, a);
}

export const BOARD_Z = -1.95;
export function monitorMatrix(s) { return mat(s * .68, 1.06, .1, -.06, Math.PI + s * .5, 0); }

/** A keepsake per trader, kept low so it never hides a face. */
function toy(p, g, i, a) {
  const x = .98, y = .775, z = -.25;
  switch (i) {
    case 0: p.cyl(.075, .075, .035, GOLD, x, y + .09, z, 1.3); p.cyl(.06, .06, .04, WHITE, x, y + .091, z + .004, 1.3); p.box(.03, .04, .03, .01, DARK, x, y + .18, z); p.box(.012, .05, .01, .004, '#ff5d3b', x, y + .1, z + .03); break;
    case 1: p.cyl(.07, .085, .04, '#3c4bff', x, y + .02, z); p.ball(.08, '#dff8ff', x, y + .1, z); p.prism(0, .045, .1, 6, '#7ad7ff', x, y + .22, z); break;
    case 2: p.box(.1, .1, .1, .02, '#ff3d6e', x, y + .05, z, 0, .4); p.box(.1, .1, .1, .02, WHITE, x - .02, y + .15, z, 0, .9); for (const s of [-1, 1]) p.ball(.013, DARK, x - .02 + s * .02, y + .2, z + s * .02); break;
    case 3: p.cyl(.06, .045, .08, WHITE, x, y + .04, z); p.cyl(.008, .008, .12, '#2fae66', x, y + .13, z); for (let k = 0; k < 6; k++) p.ball(.032, '#ff8fd0', x + Math.cos(k * 1.047) * .04, y + .2, z + Math.sin(k * 1.047) * .04); p.ball(.028, GOLD, x, y + .21, z); break;
    case 4: p.slab(shieldShape(), .02, .008, '#2fae66', x, y + .1, z, -.15); p.slab(shieldShape(.6), .01, .004, WHITE, x, y + .1, z + .034, -.15); break;
    case 5: for (let k = 0; k < 4; k++) p.box(.055, .05 * (k + 1), .1, .01, ['#7b3ff2', '#15b8a6', '#c9ff4d', '#ff7a1a'][k], x - .09 + k * .06, y + .025 * (k + 1), z); break;
    case 6: p.cyl(.05, .07, .03, DARK, x, y + .015, z); p.ball(.085, '#fff0c2', x, y + .12, z); for (const [u, v] of [[.05, .03], [-.03, .05], [.01, -.03]]) p.ball(.022, '#e8c98a', x + u * .9, y + .12 + v, z + .068); break;
    default: p.box(.13, .11, .11, .02, '#8c97ab', x, y + .1, z); p.box(.09, .05, .07, .015, '#8c97ab', x, y + .025, z); g.box(.08, .025, .01, .004, a, x, y + .11, z + .058); p.cyl(.006, .006, .06, DARK, x, y + .18, z); g.ball(.016, '#ff2e2e', x, y + .215, z);
  }
}
function shieldShape(k = 1) {
  const s = new THREE.Shape();
  s.moveTo(0, .09 * k); s.quadraticCurveTo(.04 * k, .07 * k, .075 * k, .07 * k); s.quadraticCurveTo(.08 * k, -.04 * k, 0, -.09 * k); s.quadraticCurveTo(-.08 * k, -.04 * k, -.075 * k, .07 * k); s.quadraticCurveTo(-.04 * k, .07 * k, 0, .09 * k);
  return s;
}

export function plant(kits, x, z, s = 1, pot = '#ff7eb6', turn = 0) {
  const p = kits.solid.pen(mat(x, 0, z, 0, turn, 0, s));
  p.lathe([[0, 0], [.27, 0], [.31, .06], [.38, .5], [.42, .53], [.42, .62], [.35, .62], [.33, .54], [0, .54]], pot);
  p.cyl(.33, .33, .02, '#6b4636', 0, .55, 0);
  const greens = ['#2fc46f', '#49e07f', '#21a869'];
  for (let k = 0; k < 11; k++) {
    const t = k * 2.4, lean = .25 + (k % 4) * .2, L = 1.15 - (k % 4) * .13;
    // Each leaf is a flattened ball that leans outwards from the pot.
    const m = mat(0, .55, 0, 0, t, 0).multiply(mat(0, 0, 0, lean)).multiply(mat(0, L / 2, 0, 0, 0, 0, .17, L / 2, .045));
    kits.solid.add(new THREE.SphereGeometry(1, 8, 6), greens[k % 3], m, mat(x, 0, z, 0, turn, 0, s));
  }
}

export function beanbag(kits, x, z, color, turn = 0) {
  kits.solid.pen(mat(x, 0, z, 0, turn, 0)).lathe([[0, 0], [.55, 0], [.72, .12], [.74, .3], [.6, .5], [.38, .68], [.2, .86], [.08, .94], [0, .94]], color, 0, 0, 0, -.12, 0, 0, 1, .95, 1.08);
  kits.solid.pen(mat(x, 0, z, 0, turn, 0)).ball(.1, WHITE, 0, .9, -.1);
}

/** Alert crate: an original prop, a fat toy chest with a glowing bolt and coins spilling out. */
export function crate(kits, x, z, s, turn, color, { open = false } = {}) {
  const b = mat(x, 0, z, 0, turn, 0, s), p = kits.solid.pen(b), f = kits.fine.pen(b), g = kits.glow.pen(b);
  p.box(1.5, .82, 1.05, .12, color, 0, .47, 0);
  for (const sx of [-1, 1]) { p.box(.2, .9, 1.13, .07, GOLD, sx * .62, .47, 0); f.ball(.07, WHITE, sx * .62, .7, .57); f.ball(.07, WHITE, sx * .62, .25, .57); }
  const lid = b.clone().multiply(mat(0, .92, -.5, open ? -.85 : 0)), l = kits.solid.pen(lid);
  l.box(1.56, .34, 1.12, .15, color, 0, .15, .5); for (const sx of [-1, 1]) l.box(.22, .4, 1.18, .08, GOLD, sx * .62, .15, .5);
  g.box(1.06, .05, .04, .02, '#7dfcff', 0, .9, .53);
  p.prism(.27, .27, .08, 6, DARK, 0, .56, .54, Math.PI / 2);
  const bolt = new THREE.Shape();
  bolt.moveTo(.03, .19); bolt.lineTo(-.12, -.03); bolt.lineTo(-.01, -.03); bolt.lineTo(-.04, -.19); bolt.lineTo(.12, .05); bolt.lineTo(.01, .05); bolt.closePath();
  g.slab(bolt, .03, 0, GOLD, 0, .56, .58);
  if (open) {
    g.box(1.1, .06, .8, .03, '#fff2a8', 0, .88, 0);
    for (let k = 0; k < 14; k++) f.cyl(.13, .13, .04, k % 3 ? GOLD : '#ffb13d', -.4 + (k * .37) % .82, .95 + (k % 4) * .05, -.28 + (k * .23) % .55, .3 + k, 0, k * .7);
    kits.halo.pen(b).quad(2.6, 2.6, '#ffd96b', 0, 1.35, .1);
  }
}

/** Giant capsule machine, back left. Returns nothing; its glass globe is added by the caller. */
export function capsuleMachine(kits, x, z, turn) {
  const b = mat(x, 0, z, 0, turn, 0), p = kits.solid.pen(b), g = kits.glow.pen(b);
  p.lathe([[0, 0], [1.05, 0], [1.1, .15], [.85, .3], [.8, 1.25], [1, 1.45], [1, 1.6], [0, 1.6]], '#ff4f8b');
  p.lathe([[.86, 0], [.95, .05], [.86, .1]], GOLD, 0, .5, 0);
  p.box(.62, .5, .2, .08, WHITE, 0, .95, .78); p.cyl(.16, .16, .1, GOLD, 0, 1.0, .92, Math.PI / 2); p.box(.3, .07, .06, .02, DARK, 0, 1.0, .99);
  p.box(.44, .22, .2, .06, DARK, 0, .5, .82);
  const cols = ['#35e4ff', '#ffe14d', '#ff5d3b', '#7b5cff', '#4dffa0', '#ff8fd0', '#ffffff'];
  for (let k = 0; k < 40; k++) { const t = k * 2.4, r = .92 * Math.sqrt((k % 13 + .5) / 13), y = 1.85 + Math.floor(k / 13) * .3; kits.fine.pen(b).ball(.19, cols[k % 7], Math.cos(t) * r, y + (k % 3) * .06, Math.sin(t) * r); }
  p.lathe([[.55, 0], [.62, .06], [.45, .3], [.14, .38], [0, .38]], '#ff4f8b', 0, 3.72, 0); p.ball(.14, GOLD, 0, 4.18, 0);
  g.ring(1.02, .04, '#ffe14d', 0, 1.62, 0, Math.PI / 2);
}

/** Toy rocket on a launch pad, back right. */
export function rocket(kits, x, z) {
  const b = mat(x, 0, z, 0, -.5, 0), p = kits.solid.pen(b), g = kits.glow.pen(b);
  p.cyl(1.25, 1.4, .3, DARK, 0, .15, 0); g.ring(1.27, .045, '#35e4ff', 0, .3, 0, Math.PI / 2);
  p.lathe([[0, .75], [.38, .75], [.62, 1.2], [.72, 1.9], [.66, 2.7], [.46, 3.3], [.2, 3.75], [0, 3.95]], (_, y) => (y > 2.95 ? '#ff5d3b' : y < 1.0 ? '#ff5d3b' : WHITE));
  p.cyl(.3, .44, .35, DARK, 0, .62, 0);
  p.ring(.27, .07, GOLD, 0, 2.3, .66, -.06); g.cyl(.24, .24, .05, '#6fe9ff', 0, 2.3, .66, Math.PI / 2);
  const fin = new THREE.Shape(); fin.moveTo(0, 1.0); fin.quadraticCurveTo(.6, .7, .62, -.25); fin.quadraticCurveTo(.3, .1, 0, .1);
  for (let k = 0; k < 3; k++) kits.solid.pen(b.clone().multiply(mat(0, 0, 0, 0, k * 2.094 + .5, 0))).slab(fin, .08, .03, '#7b5cff', .52, .72, -.04);
  g.lathe([[0, .3], [.2, .36], [.26, .5], [.2, .6], [0, .6]], '#ffb13d');
}

/** Coffee corner along the right wall near the entrance. */
export function coffee(kits, x, z) {
  const b = mat(x, 0, z, 0, -Math.PI / 2, 0), p = kits.solid.pen(b), g = kits.glow.pen(b);
  p.box(4, .95, .8, .1, '#ff9a4d', 0, .5, 0); p.box(4.2, .1, 1, .045, WHITE, 0, 1.02, 0);
  for (let k = -4; k < 5; k++) p.box(.1, .74, .05, .02, '#ffb97d', k * .42, .5, .41);
  g.box(3.8, .04, .04, .015, '#fff2a8', 0, .93, .44);
  p.box(.8, .72, .55, .1, '#e8394f', -.9, 1.45, -.08); p.box(.6, .24, .3, .04, DARK, -.9, 1.36, .16); p.box(.86, .1, .6, .04, WHITE, -.9, 1.84, -.08);
  p.cyl(.035, .035, .1, WHITE, -1.02, 1.42, .2); p.cyl(.035, .035, .1, WHITE, -.78, 1.42, .2); g.ball(.03, '#4dffa0', -.65, 1.66, .2);
  const cols = ['#35e4ff', GOLD, '#ff5fa8', '#7b5cff', '#4dffa0'];
  for (let k = 0; k < 5; k++) { p.cyl(.065, .055, .13, cols[k], .1 + k * .19, 1.14, .1); p.ring(.04, .012, cols[k], .1 + k * .19, 1.14, .175, 0, Math.PI / 2); }
  p.cyl(.24, .16, .06, WHITE, 1.5, 1.1, 0); for (let k = 0; k < 6; k++) p.ring(.07, .042, k % 2 ? '#ff8fd0' : '#c98146', 1.5 + Math.cos(k * 1.05) * .1, 1.17 + (k % 3) * .035, Math.sin(k * 1.05) * .1, Math.PI / 2);
  // Neon cup on a hanging sign.
  p.box(1.5, .95, .1, .05, DARK, 1.05, 2.35, -.3); for (const sx of [.5, 1.6]) p.cyl(.02, .02, 1.0, WHITE, sx, 1.45, -.3);
  g.box(.42, .34, .03, .012, '#ffb97d', 1.0, 2.24, -.24); g.ring(.1, .028, '#ffb97d', 1.25, 2.26, -.23); g.box(.6, .04, .03, .01, '#35e4ff', 1.03, 2.03, -.24);
  for (const sx of [.88, 1.0, 1.12]) g.box(.035, .16, .03, .012, '#ffffff', sx, 2.56, -.24, 0, 0, .25);
  for (const sx of [-1.2, 0, 1.2]) { p.cyl(.24, .24, .1, '#7b5cff', sx, .72, 1); p.cyl(.04, .04, .66, WHITE, sx, .36, 1); p.cyl(.2, .24, .05, WHITE, sx, .03, 1); }
}

export function lounge(kits, x, z) {
  const p = kits.solid.pen(mat(x, 0, z)), g = kits.glow.pen(mat(x, 0, z));
  kits.floor.pen(mat(x, .012, z)).cyl(2.35, 2.35, .012, '#ffd9f0'); kits.floor.pen(mat(x, .02, z)).cyl(2.05, 2.05, .012, '#ff9bd2'); kits.floor.pen(mat(x, .028, z)).cyl(1.4, 1.4, .012, '#ffd9f0');
  p.cyl(.55, .5, .08, WHITE, 0, .42, 0); p.cyl(.09, .2, .4, GOLD, 0, .2, 0); g.ring(.55, .02, '#ff5fa8', 0, .42, 0, Math.PI / 2);
  p.cyl(.06, .05, .12, '#35e4ff', .2, .52, .1); p.box(.34, .03, .24, .012, '#7b5cff', -.15, .475, -.05, 0, .4); p.box(.3, .03, .22, .012, '#4dffa0', -.13, .505, -.05, 0, .1);
}
