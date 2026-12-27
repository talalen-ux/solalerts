// The anime cast: createCharacter(look, opts) builds one jointed, cel-shaded, animated person.
//   geometry  characters-geo.js   (one skinned mesh + its outline)
//   faces     characters-face.js  (one atlas and one small mesh per character)
// Draw calls per character: body, outline, face, and glasses/visor lens if worn.
import * as THREE from 'three';
import { Builder, BONES, B, DIM, C, headShape, buildHead, buildHair, buildBody, buildAccessory } from './characters-geo.js';
import { createFace, faceAtlas, EYE, MOUTH } from './characters-face.js';

const V3 = THREE.Vector3, Q4 = THREE.Quaternion, { sin, cos, PI, min, max, abs } = Math, TAU = PI * 2;

/** The visitor. */
export const PLAYER_LOOK = { hair: 'tousled', hairColor: '#4a3ad6', hairTip: '#ff7ad9', eyes: '#12b5c9', outfit: '#8a4dff', accent: '#ffd84a', accessory: 'backpack', build: 'slim', skin: '#ffdcc4', eyeStyle: 'bright', mouth: 'smile' };

// What each hair style implies about the rest of the person. Any key can be overridden in `look`.
const CAST = {
  spiky: { pants: '#3b447a', skin: '#ffd9bf', eyeStyle: 'bright', mouth: 'grin', height: 0.99 },
  long: { pants: '#2c3270', skin: '#ffe9e0', eyeStyle: 'calm', mouth: 'flat', fem: true, height: 0.99 },
  mohawk: { pants: '#55283f', skin: '#e8b08a', eyeStyle: 'sharp', mouth: 'smile', jaw: 1.09, height: 1.03 },
  twintails: { pants: '#f1e8ff', skin: '#ffe0d0', eyeStyle: 'round', mouth: 'smile', fem: true, height: 0.955 },
  short: { pants: '#c8a872', skin: '#f3c39c', eyeStyle: 'soft', mouth: 'smile', jaw: 1.08, height: 1.03 },
  bob: { pants: '#43347a', skin: '#ffe2d2', eyeStyle: 'cat', mouth: 'cat', fem: true, height: 0.96 },
  ponytail: { pants: '#35508f', skin: '#f7cba8', eyeStyle: 'bright', mouth: 'smile', fem: true, height: 0.985 },
  slick: { pants: '#343946', skin: '#f2d6c6', eyeStyle: 'sharp', mouth: 'flat', jaw: 1.05, height: 1.03 },
  tousled: { pants: '#333a69', skin: '#ffdcc4', eyeStyle: 'bright', mouth: 'smile', height: 1 },
};

/* ------------------------------------------------------------------ shared materials */

let shared = null;
function materials() {
  if (shared) return shared;
  // three cel steps; the shadows lean violet instead of grey
  const steps = [[112, 98, 168], [112, 98, 168], [112, 98, 168], [150, 134, 196], [255, 255, 255], [255, 255, 255], [255, 255, 255], [255, 255, 255]];
  const ramp = new THREE.DataTexture(new Uint8Array(steps.flatMap((s) => [...s, 255])), steps.length, 1, THREE.RGBAFormat);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter; ramp.needsUpdate = true;
  const body = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: ramp, side: THREE.FrontSide });
  body.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aFx; varying vec3 vFx;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFx = aFx;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFx;')
      .replace('#include <gradientmap_pars_fragment>', THREE.ShaderChunk.gradientmap_pars_fragment.replace(/vec3\(\s*texture2D\(\s*gradientMap,\s*coord\s*\)\.r\s*\)/, 'texture2D( gradientMap, coord ).rgb'))
      .replace('#include <opaque_fragment>', /* glsl */`
        vec3 vd = normalize(vViewPosition);
        float facing = clamp(dot(normal, vd), 0.0, 1.0);
        // the bright band anime hair wears around the crown
        float zig = abs(fract(vFx.z * 3.0 + vFx.y * 0.0) - 0.5) * 0.05;
        float band = smoothstep(0.034, 0.026, abs(vFx.y - 0.845 + zig)) + 0.7 * smoothstep(0.012, 0.007, abs(vFx.y - 0.775 + zig));
        float shine = band * step(0.9, vFx.x) * smoothstep(0.35, 0.5, facing);
        outgoingLight = mix(outgoingLight, outgoingLight * 1.25 + vec3(0.17, 0.17, 0.2), shine * 0.75);
        // rim light, stronger towards the top
        float rim = smoothstep(0.66, 0.74, 1.0 - facing) * (0.35 + 0.65 * clamp(normal.y * 0.6 + 0.5, 0.0, 1.0));
        outgoingLight += rim * (diffuseColor.rgb * 0.45 + vec3(0.10, 0.11, 0.16));
        outgoingLight = max(outgoingLight, diffuseColor.rgb * vec3(0.24, 0.22, 0.32));
        #include <opaque_fragment>`);
  };
  const line = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
  line.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aOw;').replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
      float od = length((modelViewMatrix * vec4(position, 1.0)).xyz);
      transformed += normal * aOw * clamp(od * 0.0014, 0.0023, 0.0085);`);
    // coloured line art: a deep version of the local colour
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = diffuseColor.rgb * diffuseColor.rgb * 0.16 + vec3(0.012, 0.006, 0.026);');
  };
  const glass = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  shared = { body, line, glass };
  return shared;
}

/* ------------------------------------------------------------------ small helpers */

const ease = (t) => { t = min(1, max(0, t)); return t * t * (3 - 2 * t); };
const env = (t, dur, a = 0.18, b = 0.3) => ease(t / a) * ease((dur - t) / b);
const noise = (t, s) => sin(t * 1.0 + s) * 0.5 + sin(t * 2.3 + s * 1.7) * 0.3 + sin(t * 3.7 + s * 2.9) * 0.2;
const L1 = DIM.shoulder - DIM.elbow, L2 = DIM.elbow - DIM.wrist, TH = DIM.hip - DIM.knee, SH = DIM.knee - DIM.ankle;
const HB = { hips: [0, DIM.hip, 0], spine: [0, DIM.spine, 0], chest: [0, DIM.chest, 0], neck: [0, DIM.neck, -0.008], head: [0, DIM.head, -0.006] };
const HEAD = 1.15; // heads are drawn larger than life
const DUR = { buy: 2.1, win: 2.9, lose: 3.0, wave: 2.3 };
const LOCO = { walk: 1, run: 1 };

const tM = new THREE.Matrix4(), tQ = new Q4(), tQ2 = new Q4(), tE = new THREE.Euler();
const a1 = new V3(), a2 = new V3(), a3 = new V3(), a4 = new V3(), a5 = new V3(), a6 = new V3();

export function createCharacter(look, { seated = false, scale = 1 } = {}) {
  const cfg = { ...(CAST[look.hair] || CAST.short), ...look }, mats = materials();
  const group = new THREE.Group(), rig = new THREE.Group(); group.add(rig);
  const size = scale * cfg.height; group.scale.setScalar(scale);
  // body height varies a little per person, but seated people all share the same chair and desk
  const tall = seated ? 1 + (cfg.height - 1) * 0.35 : cfg.height; rig.scale.setScalar(tall);

  /* ---- geometry */
  const b = new Builder(), H = headShape({ jaw: cfg.jaw || 1 }), skin = C(cfg.skin);
  buildHead(b, H, skin);
  const hair = buildHair(b, H, cfg);
  const { sx } = buildBody(b, cfg, skin, !!cfg.fem);
  const lens = buildAccessory(b, H, cfg, hair);
  const geo = b.build();

  // the outline shares every buffer but skips the parts that never need one
  const lineGeo = new THREE.BufferGeometry(); for (const k in geo.attributes) lineGeo.setAttribute(k, geo.attributes[k]);
  { const X = b.idx, keep = []; for (let i = 0; i < X.length; i += 3) if (b.ow[X[i]] || b.ow[X[i + 1]] || b.ow[X[i + 2]]) keep.push(X[i], X[i + 1], X[i + 2]); lineGeo.setIndex(keep); }

  /* ---- skeleton */
  const pony = cfg.hair === 'ponytail';
  const at = { ...HB,
    hairL1: [0.16, H.y(0.77), -0.05], hairL2: [0.28, 1.3, -0.05], hairR1: [-0.16, H.y(0.77), -0.05], hairR2: [-0.28, 1.3, -0.05],
    hairB1: pony ? [0, H.y(0.88), -0.15] : [0, 1.36, -0.12], hairB2: pony ? [0, 1.31, -0.3] : [0, 1.12, -0.14],
    clothL: [0.052, 1.25, 0.112], clothR: [0.052, 1.25, 0.112] };
  const parent = { spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck', hairL1: 'head', hairL2: 'hairL1', hairR1: 'head', hairR2: 'hairR1', hairB1: 'head', hairB2: 'hairB1', clothL: 'chest', clothR: 'chest' };
  const lx = DIM.legX * (cfg.build === 'broad' ? 1.1 : 1);
  for (const [n, s] of [['L', 1], ['R', -1]]) {
    Object.assign(at, { ['arm' + n]: [s * sx, DIM.shoulder, 0], ['fore' + n]: [s * sx, DIM.elbow, 0], ['hand' + n]: [s * sx, DIM.wrist, 0], ['fing' + n]: [s * sx, DIM.wrist - 0.07, 0], ['tip' + n]: [s * sx, DIM.wrist - 0.1, 0], ['leg' + n]: [s * lx, DIM.hip, 0], ['shin' + n]: [s * lx, DIM.knee, 0], ['foot' + n]: [s * lx, DIM.ankle, 0] });
    Object.assign(parent, { ['arm' + n]: 'chest', ['fore' + n]: 'arm' + n, ['hand' + n]: 'fore' + n, ['fing' + n]: 'hand' + n, ['tip' + n]: 'fing' + n, ['leg' + n]: 'hips', ['shin' + n]: 'leg' + n, ['foot' + n]: 'shin' + n });
  }
  const bones = BONES.map((n) => { const o = new THREE.Bone(); o.name = n; return o; }), bone = Object.fromEntries(BONES.map((n, i) => [n, bones[i]]));
  const inv = BONES.map((n) => new THREE.Matrix4().makeTranslation(-at[n][0], -at[n][1], -at[n][2]));
  for (const n of BONES) {
    const p = parent[n]; (p ? bone[p] : rig).add(bone[n]);
    bone[n].position.set(...at[n].map((v, i) => v - (p ? at[p][i] : 0)));
  }
  bone.head.scale.setScalar(HEAD);
  const skel = new THREE.Skeleton(bones, inv), I = new THREE.Matrix4(), sphere = () => new THREE.Sphere(new V3(0, 0.95, 0), 1.25);
  const body = new THREE.SkinnedMesh(geo, mats.body), line = new THREE.SkinnedMesh(lineGeo, mats.line);
  for (const m of [body, line]) { rig.add(m); m.bind(skel, I); m.boundingSphere = sphere(); }
  body.castShadow = !seated; // seated people are mostly hidden by desk and chair, so skip their shadow pass
  body.name = 'body'; line.name = 'outline'; line.raycast = () => {};

  /* ---- face, placed in head-bone space */
  const headOff = new V3(-HB.head[0], -HB.head[1], -HB.head[2]);
  const est = cfg.eyeStyle, big = { round: 1.08, cat: 1.03, calm: 1.0, bright: 1.0, soft: 0.97, sharp: 1.0 }[est] || 1;
  const face = createFace(faceAtlas({ eyes: cfg.eyes, hairColor: cfg.hairColor, skin: cfg.skin, eyeStyle: est }), {
    surfZ: H.surfZ, eyeX: 0.061, eyeY: H.y(0.395), eyeSize: 0.122 * big, browY: H.y(est === 'sharp' ? 0.55 : 0.59), mouthY: H.y(0.155), noseY: H.y(0.265), blush: cfg.fem ? 0.95 : 0.5 });
  face.mesh.position.copy(headOff); bone.head.add(face.mesh);

  /* ---- glass */
  if (lens.length) {
    const P = [], K = [], X = [], add = (p, r, g, bl, a) => { P.push(p[0], p[1], p[2]); K.push(r, g, bl, a); return P.length / 3 - 1; };
    for (const l of lens) {
      if (l.strip) {
        const c = C(cfg.accent), c2 = c.clone().lerp(C('#ffffff'), 0.55), n = l.strip[0].length;
        l.strip.forEach((row, j) => row.forEach((p, i) => { const q = j === 2 ? c2 : c; add(p, q.r, q.g, q.b, j === 2 ? 0.5 : 0.2); }));
        for (let j = 0; j < 2; j++) for (let i = 0; i < n - 1; i++) { const a = j * n + i; X.push(a, a + 1, a + n + 1, a, a + n + 1, a + n); }
      } else {
        // clear glass with one diagonal glint
        const c = l.reduce((s, p) => s.map((v, i) => v + p[i] / l.length), [0, 0, 0]), pt = (x, y) => [c[0] + x, c[1] + y, c[2] + 0.002 - (Math.abs(c[0] + x) - Math.abs(c[0])) * 0.22];
        const k0 = add(c, 0.8, 0.95, 1, 0.07); const r = l.map((p) => add(p, 0.8, 0.95, 1, 0.1)); r.forEach((v, i) => X.push(k0, v, r[(i + 1) % r.length]));
        for (const [x, w] of [[-0.03, 0.013], [-0.011, 0.005]]) { const q = [pt(x, -0.012), pt(x + w, -0.012), pt(x + w + 0.017, 0.028), pt(x + 0.017, 0.028)].map((p) => add(p, 1, 1, 1, 0.42)); X.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(K, 4)); g.setIndex(X);
    const m = new THREE.Mesh(g, mats.glass); m.position.copy(headOff); m.renderOrder = 2; m.name = 'lens'; m.raycast = () => {}; bone.head.add(m);
  }

  /* ---- pose: every action fills this, then it is blended and written to the bones */
  const ANIM = BONES.slice(0, B.hairL1), pose = ANIM.map(() => new Q4()), snap = ANIM.map(() => new Q4()), out = ANIM.map(() => new Q4());
  const hipT = new V3(0, DIM.hip, 0), hipS = hipT.clone(), hipO = hipT.clone();
  const setE = (n, x, y = 0, z = 0) => pose[B[n]].setFromEuler(tE.set(x, y, z, 'YXZ'));
  const chestM = new THREE.Matrix4(), chestInv = new THREE.Matrix4(), one = new V3(1, 1, 1);
  const seatHip = 0.575 / tall;

  function solveChest() {
    chestM.compose(hipT, pose[B.hips], one);
    for (const n of ['spine', 'chest']) chestM.multiply(tM.compose(bone[n].position, pose[B[n]], one));
    chestInv.copy(chestM).invert();
  }
  /** Two-bone arm. x is outward for both sides. space 'c' chest, 'g' rig. F fingers, P palm normal, curl 0..1. */
  function arm(n, x, y, z, { space = 'c', pole = [0.5, -1, -0.35], F = [0, -1, 0], P = [-1, 0, 0], curl = 0.25 } = {}) {
    const s = n === 'L' ? 1 : -1, S = a1.set(s * sx, DIM.shoulder - DIM.chest, 0), T = a2.set(s * x, y, z);
    const dF = a5.set(s * F[0], F[1], F[2]).normalize(), dP = a6.set(s * P[0], P[1], P[2]);
    if (space === 'g') { T.divideScalar(tall).applyMatrix4(chestInv); dF.transformDirection(chestInv); dP.transformDirection(chestInv); }
    const d = T.sub(S); let L = d.length(); d.divideScalar(L || 1); L = min(L1 + L2 - 0.004, max(0.14, L));
    const ca = (L1 * L1 + L * L - L2 * L2) / (2 * L1 * L), sa = Math.sqrt(max(0, 1 - ca * ca));
    const pl = a3.set(s * pole[0], pole[1], pole[2]); pl.addScaledVector(d, -pl.dot(d)).normalize();
    const up = a4.copy(d).multiplyScalar(ca).addScaledVector(pl, sa), th = PI - Math.acos(max(-1, min(1, (L1 * L1 + L2 * L2 - L * L) / (2 * L1 * L2))));
    const Y = up.negate(), Z = pl.negate(); Z.addScaledVector(Y, -Z.dot(Y)).normalize(); const X = a1.crossVectors(Y, Z);
    const qa = pose[B['arm' + n]].setFromRotationMatrix(tM.makeBasis(X, Y, Z)), qf = pose[B['fore' + n]].setFromAxisAngle(a2.set(1, 0, 0), -th);
    // hand
    const hy = a2.copy(dF).negate(); dP.addScaledVector(dF, -dP.dot(dF)).normalize(); const hx = a3.copy(dP).multiplyScalar(-s), hz = a4.crossVectors(hx, hy);
    pose[B['hand' + n]].copy(tQ.copy(qa).multiply(qf).invert()).multiply(tQ2.setFromRotationMatrix(tM.makeBasis(hx, hy, hz)));
    fingers(n, curl, curl);
  }
  function fingers(n, p, q) { const s = n === 'L' ? 1 : -1; setE('fing' + n, 0, 0, -s * p * 1.5); setE('tip' + n, 0, 0, -s * q * 1.7); }
  /** Swinging arm for walking: a = swing angle, bend = elbow flex. */
  function swing(n, a, bend, o, curl) {
    const ex = sx + sin(o) * L1, ey = DIM.shoulder - DIM.chest - cos(a) * L1, ez = sin(a) * L1, g = a + bend;
    arm(n, ex + 0.012 - bend * 0.03, ey - cos(g) * L2, ez + sin(g) * L2, { pole: [0.35, -0.3, -1], F: [-0.05 * bend, -cos(g), sin(g)], P: [-1, 0, 0], curl });
  }
  const legA = { L: [0, 0, 0, 0], R: [0, 0, 0, 0] };
  /** f forward swing, o outward, k knee flex, p toe-down pitch */
  function leg(n, f, o, k, p = 0) {
    const s = n === 'L' ? 1 : -1; legA[n] = [f, o, k, p];
    setE('leg' + n, -f, s * o * 0.8, s * o); setE('shin' + n, k); setE('foot' + n, f - k + p, 0, -s * o * 0.6);
  }
  /** Puts the lowest foot on the floor. */
  function ground(extra = 0) {
    let low = -9;
    for (const n of ['L', 'R']) { const [f, , k, p] = legA[n]; low = max(low, TH * cos(f) + SH * cos(k - f) + DIM.ankle * cos(p) + (p > 0 ? 0.13 * sin(p) : -0.07 * sin(p))); }
    hipT.y = low + extra;
  }
  const spine = (x, y = 0, z = 0) => { setE('spine', x * 0.45, y * 0.45, z * 0.45); setE('chest', x * 0.55, y * 0.55, z * 0.55); };
  const headR = (x, y = 0, z = 0) => { setE('neck', x * 0.4, y * 0.4, z * 0.4); setE('head', x * 0.6, y * 0.6, z * 0.6); };
  function sitLegs(t, k = 0) {
    hipT.set(0, seatHip, 0); setE('hips', 0);
    leg('L', 1.27, 0.13 + k * 0.02, 1.36 + sin(t * 0.4) * 0.04, 0.0); leg('R', 1.27, 0.13, 1.12 - 0.02 * sin(t * 0.3), 0.0);
  }
  function standLegs(t, w = 1) { hipT.set(sin(t * 0.7) * 0.008 * w, 0, 0); setE('hips', 0, 0.06, sin(t * 0.7) * 0.012 * w); leg('L', 0.03, 0.05, 0.05); leg('R', -0.05, 0.09, 0.03); ground(); }

  const look3 = { on: false, p: new V3(), yaw: 0, pitch: 0, gx: 0, gy: 0 };
  const rest = { eye: EYE.open, mouth: MOUTH[cfg.mouth] ?? MOUTH.smile, lift: 0, ang: 0 };
  const ex = { eye: rest.eye, mouth: rest.mouth, lift: 0, ang: 0, iris: 1, blush: cfg.fem ? 0.95 : 0.5 };
  const seed = [...(look.hairColor || 'x') + look.hair].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 997, 7) / 10;
  let mood = 'flat', rate = 1, phase = seed;

  const ACT = {
    type(t) {
      const br = sin(t * 1.7 + seed) * 0.012, g = noise(t * 0.45, seed);
      sitLegs(t); spine(0.13 + br, g * 0.05, g * 0.02); solveChest();
      headR(0.07 + noise(t * 0.8, seed + 4) * 0.035, g * 0.3, noise(t * 0.35, seed + 9) * 0.05);
      const burst = 0.55 + 0.45 * ease(noise(t * 0.9, seed + 2) * 2 + 0.6);
      for (const [n, s] of [['L', 1], ['R', -1]]) {
        const k = t * 15 + (s > 0 ? 0 : 1.9) + seed, h = max(0, sin(k)) * 0.011 * burst, dr = noise(t * 1.1, s * 5 + seed) * 0.022;
        arm(n, 0.112 + dr * s, 0.834 + h, 0.44 + dr * 0.5, { space: 'g', pole: [0.75, -1, -0.45], F: [-0.2, -0.16 - h * 6, 1], P: [0.08, -1, -0.1] });
        const c = 0.17 + max(0, sin(k * 1.31)) * 0.13 * burst; fingers(n, c, 0.16 + max(0, sin(k * 0.77 + 1)) * 0.14 * burst);
      }
    },
    idle(t) {
      const br = sin(t * 1.6 + seed) * 0.014;
      if (sitting()) {
        sitLegs(t); spine(0.05 + br, noise(t * 0.3, seed) * 0.04); solveChest(); headR(0.02, noise(t * 0.4, seed) * 0.12, noise(t * 0.25, seed + 3) * 0.05);
        arm('L', 0.045, 0.82, 0.42, { space: 'g', pole: [1, -0.7, -0.3], F: [-0.85, -0.05, 0.4], P: [0, -1, 0], curl: 0.12 }); arm('R', 0.06, 0.845, 0.44, { space: 'g', pole: [1, -0.7, -0.3], F: [-0.9, -0.1, 0.35], P: [0, -1, 0], curl: 0.16 });
      } else {
        standLegs(t); spine(br * 0.8 - 0.02, noise(t * 0.4, seed) * 0.04, -sin(t * 0.7) * 0.012); headR(0.01 - br, noise(t * 0.45, seed) * 0.1, noise(t * 0.3, seed + 3) * 0.045);
        for (const n of ['L', 'R']) arm(n, sx + 0.04, -0.322 + br * 0.4, 0.035 + br, { F: [0.03, -1, 0.14], P: [-1, 0, -0.25], curl: 0.3, pole: [0.45, -0.2, -1] });
      }
    },
    walk(t) {
      const p = phase; hipT.set(sin(p) * 0.012, 0, 0); setE('hips', 0.02, sin(p) * 0.12, cos(p) * 0.035);
      for (const [n, q] of [['L', p], ['R', p + PI]]) { const f = 0.03 + 0.5 * sin(q), k = 0.12 + 0.95 * Math.pow(max(0, cos(q + 0.35)), 1.4); leg(n, f, 0.02, k, 0.5 * Math.pow(max(0, -sin(q - 0.35)), 2) - 0.28 * Math.pow(max(0, sin(q + 0.1)), 3)); }
      ground(); spine(0.05, -sin(p) * 0.2, 0); headR(-0.03 + cos(p * 2) * 0.012, sin(p) * 0.08);
      swing('L', -0.5 * sin(p), 0.28 + 0.18 * max(0, -sin(p)), 0.14, 0.38); swing('R', 0.5 * sin(p), 0.28 + 0.18 * max(0, sin(p)), 0.14, 0.38);
    },
    run(t) {
      const p = phase; hipT.set(sin(p) * 0.01, 0, 0); setE('hips', 0.1, sin(p) * 0.2, cos(p) * 0.045);
      for (const [n, q] of [['L', p], ['R', p + PI]]) { const f = 0.24 + 0.86 * sin(q), k = 0.32 + 1.5 * Math.pow(max(0, cos(q + 0.45)), 1.3); leg(n, f, 0.0, k, 0.75 * Math.pow(max(0, -sin(q - 0.3)), 1.5)); }
      ground(0.055 * Math.pow(abs(sin(p + 0.35)), 1.3)); spine(0.2, -sin(p) * 0.36); headR(-0.2 + cos(p * 2) * 0.02, sin(p) * 0.14);
      swing('L', -0.15 - 0.8 * sin(p), 1.65, 0.16, 0.85); swing('R', -0.15 + 0.8 * sin(p), 1.65, 0.16, 0.85);
      ex.lift = 0.002;
    },
    buy(t) {
      const u = t < 0.32 ? ease(t / 0.32) : 0.5 + 0.5 * cos(ease(((t - 0.32) % 0.56) / 0.56) * TAU), k = 1 - u;
      if (sitting()) sitLegs(t); else { standLegs(t, 0); leg('L', 0.12, 0.1, 0.25 * k + 0.05); leg('R', 0.0, 0.12, 0.2 * k + 0.05); ground(); }
      spine(-0.03 + k * 0.2, -0.16 * u + 0.12 * k, 0); solveChest(); headR(-0.1 + 0.16 * k, 0.1 * k, -0.06);
      arm('R', 0.255 - 0.02 * k, 0.46 - 0.37 * k, 0.17 + 0.07 * k, { pole: [0.9, -0.5, -0.5], F: [-0.12, 1, -0.05 + 0.2 * k], P: [-0.3, 0, -1], curl: 1 });
      if (sitting()) arm('L', 0.17, 0.83, 0.42, { space: 'g', pole: [0.9, -0.7, -0.4], F: [-0.3, -0.1, 1], P: [-0.5, -1, 0], curl: 0.9 });
      else arm('L', 0.24, -0.07, 0.17, { pole: [0.8, -0.4, -1], F: [-0.35, 0.35, 1], P: [-1, 0, 0], curl: 1 });
      ex.eye = t < 0.5 ? EYE.wide : EYE.happy; ex.mouth = MOUTH.laugh; ex.lift = 0.007;
    },
    win(t) {
      const q = t * TAU * 1.25, j = abs(sin(q / 1)), sw = sin(q);
      if (sitting()) { sitLegs(t); hipT.y += 0.022 * j; } else { hipT.set(0, 0, 0); setE('hips', 0); const c = 1 - j; leg('L', 0.35 * c, 0.1, 0.75 * c + 0.12 * j, 0.55 * j); leg('R', 0.35 * c + 0.1 * j, 0.1, 0.75 * c + 0.5 * j, 0.6 * j); ground(0.17 * j * env(t, DUR.win)); }
      spine(-0.1, sw * 0.08, sw * 0.05); headR(-0.14, 0, sw * 0.08);
      for (const n of ['L', 'R']) arm(n, 0.3 + 0.03 * sw * (n === 'L' ? 1 : -1), 0.5 + 0.04 * j, 0.06, { pole: [1, -0.1, 0.35], F: [0.22, 1, 0.05], P: [0, 0, 1], curl: 0.02 });
      ex.eye = (t % 1.45) < 1.0 ? EYE.happy : EYE.wide; ex.mouth = MOUTH.laugh; ex.lift = 0.008; ex.blush = 1.25; ex.iris = 1.05;
    },
    lose(t) {
      const sigh = sin(t * 2.2) * 0.02, sh = noise(t * 2.2, 1) * 0.07;
      if (sitting()) {
        sitLegs(t); spine(0.3 + sigh, 0, 0); headR(0.26, sh, 0.05);
        for (const n of ['L', 'R']) arm(n, 0.185, 0.35, 0.2, { pole: [0.55, -1, 0.3], F: [-0.3, 1, -0.3], P: [-1, -0.2, -0.3], curl: 0.22 });
      } else {
        standLegs(t, 0); leg('L', 0.16, 0.05, 0.3); leg('R', 0.12, 0.08, 0.28); ground(); spine(0.42 + sigh, 0, 0); headR(0.42, sh, 0.05);
        for (const n of ['L', 'R']) arm(n, sx + 0.0, -0.28, 0.17 + sigh, { pole: [0.3, 0, -1], F: [-0.05, -1, 0.35], P: [-1, 0, 0], curl: 0.14 });
      }
      ex.eye = t % 2.2 > 1.75 ? EYE.closed : EYE.sad; ex.mouth = t < 0.7 ? MOUTH.o : MOUTH.frown; ex.lift = 0.004; ex.ang = -0.3; ex.iris = 0.92;
    },
    wave(t) {
      const w = sin(t * TAU * 1.9) * env(t, DUR.wave, 0.35, 0.4);
      if (sitting()) { sitLegs(t); spine(0.0, -0.05, 0.05); solveChest(); arm('L', 0.12, 0.83, 0.42, { space: 'g', pole: [0.9, -0.7, -0.4], F: [-0.5, -0.1, 1], P: [0, -1, 0], curl: 0.15 }); } else { standLegs(t); spine(-0.03, 0, 0.05); arm('L', sx + 0.04, -0.322, 0.035, { F: [0.03, -1, 0.14], P: [-1, 0, -0.25], curl: 0.3, pole: [0.45, -0.2, -1] }); }
      headR(-0.03, 0, -0.1 + w * 0.02);
      arm('R', 0.335 + w * 0.05, 0.32, 0.13, { pole: [0.7, -1, -0.1], F: [0.12 + w * 0.42, 1, 0], P: [0, 0, 1], curl: 0.03 });
      ex.eye = t > 0.45 && t < 1.5 ? EYE.happy : EYE.open; ex.mouth = MOUTH.laugh; ex.lift = 0.005;
    },
  };

  /* ---- state */
  let base = seated ? 'type' : 'idle', cur = base, curT = 0, blend = 1, blendD = 0.25, clock = seed, began = false;
  let blinkAt = 1 + (seed % 3), talkT = 0, gazeT = 0, gx = 0, gy = 0;
  const sitting = () => seated && !LOCO[cur];
  function go(name, d) {
    ANIM.forEach((_, i) => snap[i].copy(out[i])); hipS.copy(hipO);
    cur = name; curT = 0; blend = began ? 0 : 1; blendD = d;
  }

  /* ---- loose hair and cloth: a damped point at the end of each bone */
  const chains = [];
  const chain = (n, tip, stiff, gravity) => { const o = bone[n], r = new V3(tip[0] - at[n][0], tip[1] - at[n][1], tip[2] - at[n][2]); chains.push({ o, r, len: r.length(), dir: r.clone().normalize(), p: new V3(), v: new V3(), stiff, gravity, live: false }); };
  if (cfg.hair === 'twintails') for (const [n, s] of [['L', 1], ['R', -1]]) { chain(`hair${n}1`, at[`hair${n}2`], 90, 0.5); chain(`hair${n}2`, [s * 0.27, 0.98, -0.04], 55, 0.9); }
  if (pony) { chain('hairB1', at.hairB2, 90, 0.5); chain('hairB2', [0, 1.0, -0.24], 55, 0.9); }
  if (cfg.hair === 'long') { chain('hairB1', at.hairB2, 140, 0.8); chain('hairB2', [0, 0.88, -0.14], 100, 1.0); }
  if (cfg.accessory === 'scarf') { chain('clothL', [0.075, 0.93, 0.15], 80, 0.9); chain('clothR', [0.03, 1.02, 0.15], 80, 0.9); }
  function springs(dt) {
    const h = min(dt, 0.034);
    for (const c of chains) {
      c.o.quaternion.identity(); c.o.updateWorldMatrix(false, false);
      const O = a1.setFromMatrixPosition(c.o.matrixWorld), R = a2.copy(c.r).applyMatrix4(c.o.matrixWorld), L = a3.copy(R).sub(O).length();
      R.y -= c.gravity * 0.03;
      if (!c.live || c.p.distanceToSquared(R) > 1) { c.p.copy(R); c.v.set(0, 0, 0); c.live = true; }
      if (h > 0) {
        c.v.addScaledVector(a4.copy(R).sub(c.p), c.stiff * h).multiplyScalar(Math.exp(-7 * h));
        c.p.addScaledVector(c.v, h);
      }
      const d = a4.copy(c.p).sub(O).normalize(), r = a5.copy(R).sub(O).normalize(), an = d.angleTo(r); if (an > 0.75) d.lerp(r, 1 - 0.75 / an).normalize();
      c.p.copy(O).addScaledVector(d, L);
      tM.copy(c.o.matrixWorld).invert(); d.transformDirection(tM);
      c.o.quaternion.setFromUnitVectors(c.dir, d); c.o.updateWorldMatrix(false, false);
    }
  }

  function express(dt, t) {
    let eye = ex.eye, mouth = ex.mouth, lift = ex.lift, ang = ex.ang;
    if (!DUR[cur]) {
      if (mood === 'down') { lift += 0.002; ang -= 0.2; if (talkT <= 0) mouth = MOUTH.frown; }
      if (mood === 'up' && mouth === MOUTH.flat) mouth = MOUTH.smile;
      if (est === 'sharp') ang += 0.14;
    }
    if (talkT > 0) { talkT -= dt; const k = Math.floor(t * 9 + sin(t * 5)) % 5; mouth = [MOUTH.talk, MOUTH.smile, MOUTH.o, MOUTH.talk, MOUTH.laugh][k]; lift += 0.003 * sin(t * 4); }
    blinkAt -= dt;
    if (eye === EYE.open || eye === EYE.wide || eye === EYE.focus || eye === EYE.sad) {
      if (blinkAt < 0.16) eye = blinkAt > 0.115 || blinkAt < 0.04 ? EYE.half : EYE.closed;
    }
    if (blinkAt < 0) blinkAt = (cfg.hair === 'long' ? 5 : 2.2) + 3 * abs(noise(t * 7, seed)) - (abs(sin(t * 13)) > 0.93 ? 2 : 0);
    face.eye(eye); face.mouth(mouth); face.iris(ex.iris); face.blush(ex.blush);
    face.brow(lift + (eye === EYE.closed || eye === EYE.half ? -0.0025 : 0), -ang, 0);
    gazeT -= dt; if (gazeT < 0) { gazeT = 0.6 + 1.8 * abs(noise(t * 5, seed + 1)); gx = noise(t * 3, seed + 8) * (cur === 'type' ? 0.075 : 0.035); gy = cur === 'type' ? -0.03 + noise(t * 4, seed) * 0.03 : noise(t * 4, seed) * 0.015; }
    const q = 1 - Math.exp(-22 * dt); look3.gx += ((look3.on ? look3.ex : gx) - look3.gx) * q; look3.gy += ((look3.on ? look3.ey : gy) - look3.gy) * q;
    face.gaze(look3.gx, look3.gy);
  }

  function aim(dt) {
    let yaw = 0, pitch = 0; look3.ex = 0; look3.ey = 0;
    if (look3.on) {
      bone.chest.updateWorldMatrix(true, false); tM.copy(bone.chest.matrixWorld).invert();
      const d = a1.copy(look3.p).applyMatrix4(tM); d.y -= DIM.chin + 0.14 - DIM.chest;
      const wy = Math.atan2(d.x, d.z), wp = Math.atan2(d.y, Math.hypot(d.x, d.z));
      if (abs(wy) < 2.2) {
        yaw = max(-1.05, min(1.05, wy * 0.88)); pitch = max(-0.5, min(0.5, wp));
        // the eyes get there first and the head follows
        look3.ex = max(-0.1, min(0.1, (wy - look3.yaw) * 0.22)); look3.ey = max(-0.07, min(0.07, (wp - look3.pitch) * 0.2));
      }
    }
    const k = 1 - Math.exp(-7 * dt); look3.yaw += (yaw - look3.yaw) * k; look3.pitch += (pitch - look3.pitch) * k;
    const on = look3.on || abs(look3.yaw) > 0.004 || abs(look3.pitch) > 0.004;
    look3.w = (look3.w || 0) + ((look3.on ? 1 : 0) - (look3.w || 0)) * k;
    if (!on) return;
    // with a target, the action's own head turn is damped so the look stays on it
    const f = cur === 'lose' ? 0.25 : 1;
    for (const [n, w] of [['neck', 0.4], ['head', 0.6]]) { const q = bone[n].quaternion; tQ2.copy(q); q.slerp(tQ.identity(), look3.w * 0.6 * f); tQ.setFromEuler(tE.set(-look3.pitch * w * f, look3.yaw * w * f, 0, 'YXZ')); q.premultiply(tQ); }
  }

  const api = {
    group,
    /** Face height above the feet, in the group's parent space: use it for cameras and labels. */
    headY: 0, topY: 0,
    setAction(name, opts = {}) {
      if (opts.rate) rate = opts.rate;
      if (!ACT[name]) return;
      if (DUR[name]) { go(name, 0.14); return; }
      if (base === name && (cur === name || DUR[cur])) return;
      base = name;
      if (LOCO[name] || !DUR[cur]) go(name, LOCO[name] ? 0.16 : 0.28);
    },
    get action() { return cur; },
    /** Resting expression: 'up' | 'down' | 'flat'. */
    setMood(m) { mood = m || 'flat'; },
    /** Moves the mouth as if talking. Takes seconds or a text. 0 stops. */
    say(x = 2) { talkT = typeof x === 'number' ? x : min(8, 0.6 + String(x).length * 0.055); },
    lookAt(p) { look3.on = !!p; if (p) look3.p.copy(p); },
    update(dt, t) {
      dt = min(max(dt || 0, 0), 0.1); clock += dt; curT += dt; phase += dt * rate * (cur === 'run' ? 17 : 10.5);
      if (DUR[cur] && curT >= DUR[cur]) go(base, 0.35);
      Object.assign(ex, { eye: rest.eye, mouth: rest.mouth, lift: 0, ang: 0, iris: 1, blush: cfg.fem ? 0.95 : 0.5 });
      ACT[cur](DUR[cur] ? curT : clock);
      blend = min(1, blend + dt / blendD); const e = ease(blend);
      ANIM.forEach((n, i) => { out[i].copy(pose[i]); if (e < 1) { out[i].slerpQuaternions(snap[i], pose[i], e); } bones[i].quaternion.copy(out[i]); });
      hipO.copy(hipT); if (e < 1) hipO.lerpVectors(hipS, hipT, e); bone.hips.position.copy(hipO); began = true;
      aim(dt); express(dt, clock);
      if (chains.length) { bone.head.updateWorldMatrix(true, false); springs(dt); }
    },
    dispose() { geo.dispose(); lineGeo.dispose(); face.dispose(); skel.dispose(); bone.head.children.forEach((o) => o.name === 'lens' && o.geometry.dispose()); group.removeFromParent(); },
  };
  api.update(0, 0);
  const lift = (sitting() ? seatHip - DIM.hip : 0);
  api.headY = (DIM.head + (H.y(0.38) - DIM.head) * HEAD + lift) * tall * scale; api.topY = (DIM.head + (H.y(1.12) - DIM.head) * HEAD + lift) * tall * scale; api.height = size;
  return api;
}
