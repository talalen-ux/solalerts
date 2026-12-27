// Anime faces: one canvas atlas per character (eye layers, brows, mouths, blush) and the small shader that
// composites them on patches wrapped around the head. Expressions only change uniforms, so nothing is redrawn.
import * as THREE from 'three';

const COLS = 8, ROWS = 4;
export const EYE = { open: 0, half: 1, closed: 2, happy: 3, sad: 4, wide: 5, focus: 6 };
export const MOUTH = { smile: 0, flat: 1, grin: 2, laugh: 3, o: 4, frown: 5, cat: 6, talk: 7 };
const CELL = { iris: 0, shine: 1, brow: 2, blush: 3, nose: 4, white: 8, lash: 16, mouth: 24 };

/** Eye designs. w/h: size, slant: outer corner lift, lash: lid thickness, flicks: outer lashes, iris: iris scale. */
export const EYE_STYLES = {
  round: { w: 1.0, h: 1.06, slant: 0.0, lash: 1.0, flicks: 3, iris: 1.06, crease: true, brow: 0.8 },
  cat: { w: 1.05, h: 1.0, slant: 0.075, lash: 1.08, flicks: 2, iris: 1.02, crease: true, brow: 0.85 },
  calm: { w: 1.08, h: 0.88, slant: 0.045, lash: 1.1, flicks: 3, iris: 1.0, crease: true, brow: 0.8 },
  bright: { w: 1.02, h: 0.98, slant: 0.03, lash: 0.98, flicks: 1, iris: 1.0, crease: true, brow: 1.1 },
  soft: { w: 0.98, h: 0.86, slant: -0.01, lash: 0.85, flicks: 0, iris: 0.94, crease: true, brow: 1.3 },
  sharp: { w: 1.1, h: 0.72, slant: 0.1, lash: 1.05, flicks: 1, iris: 0.84, crease: true, brow: 1.45 },
};

const css = (c) => '#' + c.getHexString();
/** Mixes in display space, which keeps dark tones dark. */
const mix = (a, b, t) => { const x = a.clone().convertLinearToSRGB(), y = b.clone().convertLinearToSRGB(); return x.lerp(y, t).convertSRGBToLinear(); };
const BLACK = new THREE.Color('#120a1c'), WHITE = new THREE.Color('#ffffff');

/** Lid curves in cell units (-0.5..0.5, y down). open 0..1, tilt > 0 = angry, < 0 = worried. */
function lids(st, { open = 1, tilt = 0, low = 0 }) {
  const w = 0.35 * st.w, top = 0.34 * st.h * open, bot = 0.3 * st.h * (1 - low);
  const ix = -w * 0.92, iy = 0.06 + tilt * 0.05, ox = w, oy = 0.0 - st.slant - tilt * 0.03;
  return {
    i: [ix, iy], o: [ox, oy],
    u1: [ix + 0.045, iy - 0.05 - top * 1.16 + tilt * 0.22], u2: [ox - 0.1, oy - top * 1.22 - tilt * 0.08],
    l1: [ox - 0.02, oy + bot * 1.2], l2: [ix + 0.1, iy + bot * 1.02],
  };
}
const bez = (a, b, c, d, t) => {
  const s = 1 - t;
  return [0, 1].map((k) => s * s * s * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t * t * t * d[k]);
};

function drawWhite(g, st, e) {
  const L = lids(st, e);
  g.beginPath();
  g.moveTo(...L.i); g.bezierCurveTo(...L.u1, ...L.u2, ...L.o); g.bezierCurveTo(...L.l1, ...L.l2, ...L.i);
  const y0 = L.i[1] - 0.34 * st.h, gr = g.createLinearGradient(0, y0, 0, 0.3);
  gr.addColorStop(0, '#a9acd6'); gr.addColorStop(0.36, '#c9cdea'); gr.addColorStop(0.46, '#fbfbff'); gr.addColorStop(1, '#ffffff');
  g.fillStyle = gr; g.fill();
}

/** A tapered stroke along a bezier. thick(t) grows away from (0, cy); grow < 0 goes towards it. tail: extra end point. */
function ribbon(g, P, thick, { cy = 0.03, inner = 0.25, tail = null, n = 28 } = {}) {
  const a = [], b = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n, p = bez(...P, t), q = bez(...P, Math.min(1, t + 0.01)), r = bez(...P, Math.max(0, t - 0.01));
    let nx = -(q[1] - r[1]), ny = q[0] - r[0]; const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    if (nx * p[0] + ny * (p[1] - cy) < 0) { nx = -nx; ny = -ny; }
    const w = thick(t);
    a.push([p[0] - nx * w * inner, p[1] - ny * w * inner]); b.push([p[0] + nx * w, p[1] + ny * w]);
  }
  g.beginPath(); a.forEach((p, k) => (k ? g.lineTo(...p) : g.moveTo(...p)));
  if (tail) { const e = a[n], h = b[n]; g.quadraticCurveTo((e[0] + tail[0]) / 2, (e[1] + tail[1]) / 2 + 0.012, ...tail); g.quadraticCurveTo((h[0] + tail[0]) / 2, (h[1] + tail[1]) / 2 + 0.004, ...h); }
  b.reverse().forEach((p) => g.lineTo(...p)); g.closePath(); g.fill();
}

/** A lash: curved triangle with its base on (x, y), pointing to (x + dx, y + dy). */
function flick(g, x, y, dx, dy, w) {
  const l = Math.hypot(dx, dy), nx = -dy / l * w, ny = dx / l * w;
  g.beginPath(); g.moveTo(x - nx, y - ny); g.quadraticCurveTo(x + dx * 0.6 - nx * 0.2, y + dy * 0.35 - ny * 0.2, x + dx, y + dy);
  g.quadraticCurveTo(x + dx * 0.6 + nx * 1.2, y + dy * 0.35 + ny * 1.2, x + nx, y + ny); g.closePath(); g.fill();
}

function drawLash(g, st, name, e, ink, skinLine) {
  g.fillStyle = css(ink); g.lineCap = 'round';
  const w = 0.35 * st.w;
  if (name === 'closed' || name === 'happy') {
    const up = name === 'happy';
    const P = up ? [[-w * 0.95, 0.15], [-w * 0.6, -0.16], [w * 0.55, -0.18], [w, 0.1 - st.slant]]
      : [[-w * 0.95, 0.1], [-w * 0.5, 0.27], [w * 0.5, 0.26], [w, 0.08 - st.slant * 0.5]];
    const o = P[3];
    ribbon(g, P, (t) => (0.02 + 0.052 * Math.sin(Math.PI * Math.min(1, t * 0.72 + 0.16))) * st.lash, { cy: up ? 0.3 : -0.2, inner: 0.4, tail: [o[0] + 0.075, o[1] + (up ? 0.035 : -0.02)] });
    if (st.flicks > 1 && !up) { const p = bez(...P, 0.84); flick(g, p[0], p[1] + 0.02, 0.07, 0.075, 0.018); const q = bez(...P, 0.7); flick(g, q[0], q[1] + 0.02, 0.045, 0.085, 0.017); }
    if (!up) { g.globalAlpha = 0.5; g.strokeStyle = css(skinLine); g.lineWidth = 0.013; g.beginPath(); g.moveTo(-w * 0.7, -0.03); g.quadraticCurveTo(0, 0.07, w * 0.75, -0.04 - st.slant); g.stroke(); g.globalAlpha = 1; }
    return;
  }
  const L = lids(st, e), U = [L.i, L.u1, L.u2, L.o], th = (t) => (0.018 + 0.085 * Math.pow(Math.sin(Math.PI * Math.min(0.8, 0.08 + t * 0.66)), 1.3)) * st.lash;
  ribbon(g, U, th, { tail: [L.o[0] + 0.05 + 0.012 * st.flicks, L.o[1] - 0.02 - st.slant * 0.4] });
  if (st.flicks > 1) { const p = bez(...U, 0.87); flick(g, p[0] + 0.03, p[1] - 0.045, 0.075, -0.06, 0.028); }
  if (st.flicks > 2) { const p = bez(...U, 0.73); flick(g, p[0] + 0.02, p[1] - 0.06, 0.055, -0.07, 0.026); }
  // lower lid: strong at the outer corner, fading towards the nose
  const D = [L.o, L.l1, L.l2, L.i];
  ribbon(g, D, (t) => (t < 0.72 ? 0.026 * Math.pow(Math.sin(Math.PI * (0.25 + 0.75 * t / 0.72)), 0.9) : 0), { inner: 0.2 });
  if (st.flicks > 1) { const p = bez(...D, 0.2); flick(g, p[0], p[1], 0.05, 0.035, 0.012); }
  if (st.crease) {
    g.globalAlpha = 0.75; g.strokeStyle = css(skinLine); g.lineWidth = 0.014; g.beginPath();
    for (let k = 0; k <= 12; k++) { const p = bez(...U, 0.22 + k / 12 * 0.5); g[k ? 'lineTo' : 'moveTo'](p[0] + 0.005, p[1] - th(0.5) - 0.036); }
    g.stroke(); g.globalAlpha = 1;
  }
}

function drawIris(g, st, col) {
  const rx = 0.238 * st.iris, ry = 0.305 * Math.min(1, 0.55 + st.h * 0.45) * st.iris;
  const el = (x, y, a, b) => { g.beginPath(); g.ellipse(x, y, a, b, 0, 0, 7); };
  const hsl = {}; col.getHSL(hsl);
  const dark = mix(col, BLACK, 0.7), deep = mix(col, BLACK, 0.82);
  const lite = new THREE.Color().setHSL((hsl.h + 0.985) % 1, Math.min(1, hsl.s * 1.0), Math.min(0.82, hsl.l + 0.2));
  el(0, 0, rx, ry); g.fillStyle = css(deep); g.fill();
  g.save(); el(0, 0, rx * 0.9, ry * 0.92); g.clip();
  const gr = g.createLinearGradient(0, -ry, 0, ry);
  gr.addColorStop(0, css(dark)); gr.addColorStop(0.36, css(mix(col, BLACK, 0.3))); gr.addColorStop(0.62, css(col)); gr.addColorStop(1, css(lite));
  g.fillStyle = gr; g.fillRect(-0.5, -0.5, 1, 1);
  // light pool at the bottom of the iris
  g.globalAlpha = 0.85; el(0, ry * 0.78, rx * 0.72, ry * 0.42); g.fillStyle = css(lite); g.fill();
  g.globalAlpha = 0.55; el(0, ry * 0.92, rx * 0.5, ry * 0.3); g.fillStyle = css(mix(lite, WHITE, 0.6)); g.fill();
  // fine rays
  g.globalAlpha = 0.28; g.strokeStyle = css(lite); g.lineWidth = 0.007;
  for (let k = 0; k < 15; k++) { const a = Math.PI * (0.05 + 0.9 * k / 14); g.beginPath(); g.moveTo(Math.cos(a) * rx * 0.5, Math.sin(a) * ry * 0.5); g.lineTo(Math.cos(a) * rx * 0.86, Math.sin(a) * ry * 0.86); g.stroke(); }
  g.globalAlpha = 1; g.restore();
  el(0, -ry * 0.02, rx * 0.43, ry * 0.45); g.fillStyle = css(mix(col, BLACK, 0.9)); g.fill();
}

function drawShine(g, st) {
  const k = st.iris, e = (x, y, a, b, r = 0) => { g.beginPath(); g.ellipse(x * k, y * k, a * k, b * k, r, 0, 7); g.fill(); };
  g.fillStyle = '#ffffff';
  e(-0.088, -0.108 * st.h, 0.078, 0.092 * st.h, -0.25);
  e(0.104, 0.125 * st.h, 0.04, 0.046 * st.h);
  g.globalAlpha = 0.6; e(0.12, -0.06 * st.h, 0.02, 0.026 * st.h); g.globalAlpha = 1;
}

function drawBrow(g, st, ink) {
  g.fillStyle = css(ink);
  ribbon(g, [[-0.34, 0.09], [-0.12, -0.06], [0.16, -0.1], [0.38, 0.05]], (t) => 0.1 * st.brow * Math.pow(Math.sin(Math.PI * (0.2 + 0.76 * t)), 0.8), { cy: 0.4 });
}

function drawMouth(g, name, line, st) {
  const L = css(line); g.strokeStyle = L; g.fillStyle = L; g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = 0.038;
  const stroke = (...p) => { g.beginPath(); g.moveTo(p[0], p[1]); g.bezierCurveTo(...p.slice(2)); g.stroke(); };
  const cavity = (path, tongueY, teeth) => {
    g.save(); g.beginPath(); path(); g.closePath(); g.fillStyle = '#8e2340'; g.fill(); g.clip();
    g.fillStyle = '#ff7d8c'; g.beginPath(); g.ellipse(0, tongueY, 0.2, 0.14, 0, 0, 7); g.fill();
    if (teeth) { g.fillStyle = '#ffffff'; g.beginPath(); g.rect(-0.5, -0.5, 1, teeth + 0.5); g.fill(); }
    g.restore(); g.lineWidth = 0.028; g.beginPath(); path(); g.closePath(); g.stroke();
  };
  if (name === 'smile') { stroke(-0.17, -0.03, -0.08, 0.065, 0.08, 0.065, 0.17, -0.03); }
  if (name === 'flat') { stroke(-0.12, 0.012, -0.04, -0.004, 0.04, -0.004, 0.12, 0.012); }
  if (name === 'grin') cavity(() => { g.moveTo(-0.24, -0.075); g.quadraticCurveTo(0, 0.0, 0.24, -0.075); g.quadraticCurveTo(0.17, 0.15, 0, 0.155); g.quadraticCurveTo(-0.17, 0.15, -0.24, -0.075); }, 0.4, 0.05);
  if (name === 'laugh') cavity(() => { g.moveTo(-0.25, -0.13); g.quadraticCurveTo(0, -0.075, 0.25, -0.13); g.bezierCurveTo(0.23, 0.13, 0.11, 0.26, 0, 0.26); g.bezierCurveTo(-0.11, 0.26, -0.23, 0.13, -0.25, -0.13); }, 0.24, -0.04);
  if (name === 'o') cavity(() => { g.ellipse(0, 0.02, 0.085, 0.115, 0, 0, 7); }, 0.16, 0);
  if (name === 'frown') { stroke(-0.16, 0.06, -0.07, -0.035, 0.07, -0.035, 0.16, 0.06); }
  if (name === 'cat') { stroke(-0.2, -0.045, -0.19, 0.06, -0.03, 0.075, 0, -0.012); stroke(0, -0.012, 0.03, 0.075, 0.19, 0.06, 0.2, -0.045); }
  if (name === 'talk') cavity(() => { g.moveTo(-0.15, -0.045); g.quadraticCurveTo(0, -0.02, 0.15, -0.045); g.bezierCurveTo(0.13, 0.09, 0.06, 0.13, 0, 0.13); g.bezierCurveTo(-0.06, 0.13, -0.13, 0.09, -0.15, -0.045); }, 0.15, 0);
}

/** Draws the whole atlas for one character. */
export function faceAtlas({ eyes, hairColor, skin, eyeStyle, cell = 192 }) {
  const cv = document.createElement('canvas'); cv.width = COLS * cell; cv.height = ROWS * cell;
  const g = cv.getContext('2d'), st = EYE_STYLES[eyeStyle] || EYE_STYLES.bright;
  const col = new THREE.Color(eyes), hair = new THREE.Color(hairColor), sk = new THREE.Color(skin);
  const ink = mix(mix(hair, BLACK, 0.5), BLACK, 0.62), line = mix(sk, new THREE.Color('#5a1226'), 0.78);
  const at = (i, fn) => {
    g.save(); const x = (i % COLS) * cell, y = Math.floor(i / COLS) * cell;
    g.beginPath(); g.rect(x + 1, y + 1, cell - 2, cell - 2); g.clip();
    g.translate(x + cell / 2, y + cell / 2); g.scale(cell, cell); fn(); g.restore();
  };
  const states = { open: {}, half: { open: 0.42, low: 0.08 }, closed: null, happy: null, sad: { open: 0.82, tilt: -0.55, low: 0.1 }, wide: { open: 1.12, low: -0.05 }, focus: { open: 0.8, tilt: 0.35, low: 0.14 } };
  for (const [name, e] of Object.entries(states)) {
    if (e) at(CELL.white + EYE[name], () => drawWhite(g, st, e));
    at(CELL.lash + EYE[name], () => drawLash(g, st, name, e, ink, line));
  }
  at(CELL.iris, () => drawIris(g, st, col));
  at(CELL.shine, () => drawShine(g, st));
  at(CELL.brow, () => drawBrow(g, st, mix(hair, BLACK, hair.getHSL({}).l > 0.75 ? 0.45 : 0.5)));
  at(CELL.blush, () => { const r = g.createRadialGradient(0, 0, 0, 0, 0, 0.46); r.addColorStop(0, 'rgba(255,92,110,.5)'); r.addColorStop(0.5, 'rgba(255,92,110,.26)'); r.addColorStop(1, 'rgba(255,92,110,0)'); g.fillStyle = r; g.fillRect(-0.5, -0.5, 1, 1); });
  at(CELL.nose, () => { g.fillStyle = css(mix(sk, new THREE.Color('#b2405a'), 0.5)); g.beginPath(); g.moveTo(-0.13, 0.1); g.quadraticCurveTo(0.02, 0.22, 0.17, 0.08); g.quadraticCurveTo(0.02, 0.15, -0.13, 0.1); g.fill(); });
  for (const [name, i] of Object.entries(MOUTH)) at(CELL.mouth + i, () => drawMouth(g, name, line, st));
  const tex = new THREE.CanvasTexture(cv);
  tex.premultiplyAlpha = true; tex.colorSpace = THREE.NoColorSpace; tex.anisotropy = 4;
  return tex;
}

const VERT = /* glsl */`
attribute float aType; attribute float aCell; attribute float aMir; attribute vec2 aCtr;
uniform vec3 uBrow; // lift, angle, squeeze
varying vec2 vL; varying float vType; varying float vCell; varying float vMir;
#include <common>
#include <fog_pars_vertex>
void main() {
  vec3 p = position; vL = uv; vType = aType; vCell = aCell; vMir = aMir;
  if (aType > 2.5) {
    float a = uBrow.y * aMir; vec2 d = p.xy - aCtr;
    p.xy = aCtr + mat2(cos(a), sin(a), -sin(a), cos(a)) * d + vec2(-uBrow.z * aMir, uBrow.x);
  }
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const FRAG = /* glsl */`
uniform sampler2D map; uniform vec2 uEye; uniform float uMouth; uniform vec2 uGaze; uniform float uIris; uniform float uBlush; uniform float uLight;
varying vec2 vL; varying float vType; varying float vCell; varying float vMir;
#include <common>
#include <fog_pars_fragment>
vec4 cell(float i, vec2 l) {
  l = clamp(l, 0.012, 0.988);
  vec4 c = texture2D(map, vec2((mod(i, 8.0) + l.x) / 8.0, 1.0 - (floor(i / 8.0) + 1.0 - l.y) / 4.0));
  c.rgb /= max(c.a, 0.001);
  c.rgb = mix(c.rgb / 12.92, pow((c.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, c.rgb));
  return c;
}
vec4 over(vec4 b, vec4 t) { float a = t.a + b.a * (1.0 - t.a); return vec4((t.rgb * t.a + b.rgb * b.a * (1.0 - t.a)) / max(a, 0.001), a); }
void main() {
  vec4 c; vec2 m = vec2(vMir > 0.0 ? vL.x : 1.0 - vL.x, vL.y);
  if (vType < 0.5) { c = cell(vCell, vL); if (vCell > 2.5 && vCell < 3.5) c.a *= uBlush; }
  else if (vType < 1.5) {
    vec4 w = cell(uEye.x, m);
    vec2 q = (vL - 0.5 - uGaze) / uIris + 0.5;
    vec4 i = cell(0.0, q); 
    // the lid casts a soft shadow on the top of the iris
    i.a *= w.a; c = over(w, i);
    vec4 s = cell(1.0, vL - uGaze * 0.55); s.a *= w.a; c = over(c, s);
    if (uEye.x < 0.0) c = vec4(0.0);
    c = over(c, cell(uEye.y, m));
  } else if (vType < 2.5) c = cell(uMouth, vL);
  else c = cell(vCell, m);
  if (c.a < 0.004) discard;
  gl_FragColor = vec4(c.rgb * uLight, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * c.a, c.a);
}`;

/**
 * Builds the face mesh. surfZ(x, y) gives the head surface height; patches are laid on it.
 * Returns { mesh, set({eye, mouth, gaze, brow, blush, iris}) }.
 */
export function createFace(atlas, { surfZ, eyeX, eyeY, eyeSize, browY, mouthY, noseY, blush = 0.8 }) {
  const P = [], UV = [], T = [], C = [], M = [], Q = [], I = [];
  const patch = (type, cell, cx, cy, w, h, mir, lift, nx = 6, ny = 6) => {
    const base = P.length / 3;
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const x = cx + (i / nx - 0.5) * w, y = cy + (j / ny - 0.5) * h;
      P.push(x, y, surfZ(x, y) + lift); UV.push(i / nx, j / ny); T.push(type); C.push(cell); M.push(mir); Q.push(cx, cy);
      if (i < nx && j < ny) { const a = base + j * (nx + 1) + i, b = a + nx + 1; I.push(a, a + 1, b + 1, a, b + 1, b); }
    }
  };
  for (const s of [1, -1]) patch(0, CELL.blush, s * (eyeX + 0.014), eyeY - eyeSize * 0.6, 0.06, 0.036, s, 0.005, 6, 4);
  patch(0, CELL.nose, 0, noseY, 0.03, 0.03, 1, 0.0125, 2, 2);
  patch(2, 0, 0, mouthY, 0.098, 0.098, 1, 0.0032);
  for (const s of [1, -1]) patch(1, 0, s * eyeX, eyeY, eyeSize, eyeSize, s, 0.0026, 8, 8);
  for (const s of [1, -1]) patch(3, CELL.brow, s * (eyeX + 0.001), browY, eyeSize * 0.84, eyeSize * 0.5, s, 0.004, 8, 2);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  geo.setAttribute('aType', new THREE.Float32BufferAttribute(T, 1)); geo.setAttribute('aCell', new THREE.Float32BufferAttribute(C, 1));
  geo.setAttribute('aMir', new THREE.Float32BufferAttribute(M, 1)); geo.setAttribute('aCtr', new THREE.Float32BufferAttribute(Q, 2));
  geo.setIndex(I);
  const u = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uEye: { value: new THREE.Vector2(CELL.white, CELL.lash) }, uMouth: { value: CELL.mouth }, uGaze: { value: new THREE.Vector2() },
    uBrow: { value: new THREE.Vector3() }, uIris: { value: 1 }, uBlush: { value: blush }, uLight: { value: 1 },
  }]);
  u.map = { value: atlas };
  const mat = new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERT, fragmentShader: FRAG, transparent: true, premultipliedAlpha: true, depthWrite: false, fog: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  const mesh = new THREE.Mesh(geo, mat); mesh.name = 'face'; mesh.renderOrder = 1;
  return {
    mesh,
    eye(i) { u.uEye.value.set(i === EYE.closed || i === EYE.happy ? -1 : CELL.white + i, CELL.lash + i); },
    mouth(i) { u.uMouth.value = CELL.mouth + i; },
    gaze(x, y) { u.uGaze.value.set(x, y); },
    brow(lift, angle, squeeze) { u.uBrow.value.set(lift, angle, squeeze); },
    iris(k) { u.uIris.value = k; },
    blush(k) { u.uBlush.value = k; },
    dispose() { geo.dispose(); mat.dispose(); atlas.dispose(); },
  };
}
