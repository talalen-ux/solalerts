// Procedural geometry for the anime cast. Every solid part is a loft written into one skinned buffer, so a whole
// character is a single mesh (plus its outline). Lengths are metres in the bind pose: standing, arms hanging, facing +z.
import * as THREE from 'three';

const V3 = THREE.Vector3;
export const BONES = ['hips', 'spine', 'chest', 'neck', 'head',
  'armL', 'foreL', 'handL', 'fingL', 'tipL', 'armR', 'foreR', 'handR', 'fingR', 'tipR',
  'legL', 'shinL', 'footL', 'legR', 'shinR', 'footR',
  'hairL1', 'hairL2', 'hairR1', 'hairR2', 'hairB1', 'hairB2', 'clothL', 'clothR'];
export const B = Object.fromEntries(BONES.map((n, i) => [n, i]));

export const DIM = { hip: 0.84, knee: 0.46, ankle: 0.1, legX: 0.078, spine: 0.95, chest: 1.08, neck: 1.285, head: 1.345, shoulder: 1.2, elbow: 0.955, wrist: 0.725, chin: 1.318, headH: 0.335 };

export const C = (h) => new THREE.Color(h);
export const mixC = (a, b, t) => a.clone().lerp(b, t);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const smooth = (x, a, b) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Smooth interpolation through [x, y] knots (Catmull-Rom tangents, uneven spacing). */
export function prof(x, K) {
  if (x <= K[0][0]) return K[0][1];
  const n = K.length - 1; if (x >= K[n][0]) return K[n][1];
  let i = 0; while (x > K[i + 1][0]) i++;
  const [x0, y0] = K[i], [x1, y1] = K[i + 1], h = x1 - x0, t = (x - x0) / h;
  const m = (j) => (j <= 0 || j >= n ? (K[Math.min(n, j + 1)][1] - K[Math.max(0, j - 1)][1]) / (K[Math.min(n, j + 1)][0] - K[Math.max(0, j - 1)][0]) : (K[j + 1][1] - K[j - 1][1]) / (K[j + 1][0] - K[j - 1][0]));
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m(i) + (3 * t2 - 2 * t3) * y1 + (t3 - t2) * h * m(i + 1);
}

const spow = (v, e) => Math.sign(v) * Math.pow(Math.abs(v), e);

export class Builder {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.si = []; this.sw = []; this.fx = []; this.ow = []; this.idx = []; }
  vert(p, col, w, fx, ow) {
    this.pos.push(p.x, p.y, p.z); this.nor.push(0, 0, 0); this.col.push(col.r, col.g, col.b);
    const W = typeof w === 'function' ? w(p) : [[w, 1]], s = W.reduce((a, q) => a + q[1], 0) || 1;
    for (let k = 0; k < 4; k++) { this.si.push(W[k] ? W[k][0] : 0); this.sw.push(W[k] ? W[k][1] / s : 0); }
    this.fx.push(fx[0], fx[1], fx[2]); this.ow.push(ow);
    return this.pos.length / 3 - 1;
  }
  /**
   * rings: arrays of equal length of {p, col?, fx?, ow?}. loop: rings are closed, wrap: last ring joins the first,
   * capA/capB: close the ends. shade: (p, n) => n to bend the shading normals.
   */
  grid(rings, { col = C('#fff'), w = 0, fx = [0, 0, 0], ow = 1, loop = true, wrap = false, capA = true, capB = true, shade = null, flip = null } = {}) {
    const v0 = this.pos.length / 3, i0 = this.idx.length, n = rings[0].length, m = rings.length;
    const pick = (q, k, d) => (q[k] === undefined ? d : q[k]);
    for (const r of rings) for (const q of r) this.vert(q.p, pick(q, 'col', col), pick(q, 'w', w), pick(q, 'fx', fx), pick(q, 'ow', ow));
    const at = (j, i) => v0 + (j % m) * n + (i % n);
    for (let j = 0; j < (wrap ? m : m - 1); j++) for (let i = 0; i < (loop ? n : n - 1); i++) {
      const a = at(j, i), b = at(j, i + 1), c = at(j + 1, i + 1), d = at(j + 1, i);
      this.idx.push(a, b, c, a, c, d);
    }
    if (loop && !wrap) for (const [on, j] of [[capA, 0], [capB, m - 1]]) {
      if (!on) continue;
      const c = new V3(); rings[j].forEach((q) => c.add(q.p)); c.divideScalar(n);
      const q = rings[j][0], k = this.vert(c, pick(q, 'col', col), pick(q, 'w', w), pick(q, 'fx', fx), pick(q, 'ow', ow));
      for (let i = 0; i < n; i++) j ? this.idx.push(at(j, i), at(j, i + 1), k) : this.idx.push(at(j, i + 1), at(j, i), k);
    }
    // outward winding from the signed volume, then smooth normals
    const P = this.pos, X = this.idx, a = new V3(), b = new V3(), c = new V3(), o = new V3(P[v0 * 3], P[v0 * 3 + 1], P[v0 * 3 + 2]);
    const get = (t, i) => t.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).sub(o);
    let vol = 0;
    for (let i = i0; i < X.length; i += 3) vol += get(a, X[i]).dot(get(b, X[i + 1]).cross(get(c, X[i + 2])));
    if (flip === null ? vol < 0 : flip) for (let i = i0; i < X.length; i += 3) { const t = X[i]; X[i] = X[i + 1]; X[i + 1] = t; }
    for (let i = i0; i < X.length; i += 3) {
      get(a, X[i]); get(b, X[i + 1]); get(c, X[i + 2]); b.sub(a); c.sub(a); b.cross(c);
      for (let k = 0; k < 3; k++) { const q = X[i + k] * 3; this.nor[q] += b.x; this.nor[q + 1] += b.y; this.nor[q + 2] += b.z; }
    }
    // vertices sharing a position (hard colour bands) share their normal
    const same = new Map();
    for (let q = v0; q < P.length / 3; q++) {
      const key = `${Math.round(P[q * 3] * 2e4)},${Math.round(P[q * 3 + 1] * 2e4)},${Math.round(P[q * 3 + 2] * 2e4)}`, s = same.get(key);
      if (s) { s[0].x += this.nor[q * 3]; s[0].y += this.nor[q * 3 + 1]; s[0].z += this.nor[q * 3 + 2]; s.push(q); } else same.set(key, [new V3(this.nor[q * 3], this.nor[q * 3 + 1], this.nor[q * 3 + 2]), q]);
    }
    for (const [nn, ...qs] of same.values()) {
      nn.normalize(); get(a, qs[0]).add(o);
      const s = shade ? shade(a, nn.clone()) : nn;
      for (const q of qs) { this.nor[q * 3] = s.x; this.nor[q * 3 + 1] = s.y; this.nor[q * 3 + 2] = s.z; }
    }
    return this;
  }
  /** Horizontal-ish rings: {y, rx, rz, x?, z?, p?, col?, w?, ow?, tilt?}. arc: [a0, a1] leaves the ring open. */
  loft(rows, o = {}) {
    const n = o.n || 14, arc = o.arc, e = o.xf;
    const rings = rows.map((r) => Array.from({ length: n }, (_, i) => {
      const a = arc ? arc[0] + (arc[1] - arc[0]) * i / (n - 1) : i / n * Math.PI * 2, k = 2 / (r.p || o.p || 2);
      const s = spow(Math.sin(a), k), c = spow(Math.cos(a), k);
      const p = new V3((r.x || 0) + r.rx * s, r.y + (r.tilt || 0) * c, (r.z || 0) + r.rz * c);
      if (e) p.applyMatrix4(e);
      const q = { p }; if (r.col) q.col = r.col; if (r.w !== undefined) q.w = r.w; if (r.ow !== undefined) q.ow = r.ow;
      return q;
    }));
    return this.grid(rings, { ...o, loop: !arc });
  }
  ball(c, r, o = {}) {
    const m = o.m || 7, R = Array.isArray(r) ? r : [r, r, r];
    const rows = Array.from({ length: m }, (_, j) => { const a = Math.PI * (0.06 + 0.88 * j / (m - 1)); return { y: -Math.cos(a) * R[1], rx: Math.sin(a) * R[0], rz: Math.sin(a) * R[2] }; });
    const xf = new THREE.Matrix4().compose(new V3(...c), new THREE.Quaternion().setFromEuler(new THREE.Euler(...(o.rot || [0, 0, 0]))), new V3(1, 1, 1));
    return this.loft(rows, { n: 10, ...o, xf });
  }
  box(c, s, o = {}) {
    const [x, y, z] = s.map((v) => v / 2), k = o.round === undefined ? 0.82 : o.round;
    const xf = new THREE.Matrix4().compose(new V3(...c), new THREE.Quaternion().setFromEuler(new THREE.Euler(...(o.rot || [0, 0, 0]))), new V3(1, 1, 1));
    return this.loft([{ y: -y, rx: x * k, rz: z * k }, { y: -y * 0.8, rx: x, rz: z }, { y: y * 0.8, rx: x, rz: z }, { y, rx: x * k, rz: z * k }], { n: 12, p: 6, ...o, xf });
  }
  /** Tube along points. r: number or t => [width, thickness]; up: reference normal. */
  tube(pts, r, o = {}) {
    const cur = new THREE.CatmullRomCurve3(pts.map((p) => new V3(...p)), !!o.wrap, 'centripetal'), seg = o.seg || 12, n = o.n || 7;
    const ref = new V3(...(o.up || [0, 0, 1])), rings = [];
    for (let j = 0; j < (o.wrap ? seg : seg + 1); j++) {
      const t = j / seg, c = cur.getPoint(t), T = cur.getTangent(t), S = new V3().crossVectors(T, ref);
      if (S.lengthSq() < 1e-6) S.set(1, 0, 0); S.normalize(); const N = new V3().crossVectors(S, T).normalize();
      const [a, b] = typeof r === 'function' ? r(t) : [r, r];
      rings.push(Array.from({ length: n }, (_, i) => { const q = i / n * Math.PI * 2; const v = { p: c.clone().addScaledVector(S, Math.cos(q) * a).addScaledVector(N, Math.sin(q) * b) }; if (o.colT) v.col = o.colT(t); return v; }));
    }
    return this.grid(rings, o);
  }
  build() {
    const g = new THREE.BufferGeometry(), f = (a, n) => new THREE.Float32BufferAttribute(a, n);
    g.setAttribute('position', f(this.pos, 3)); g.setAttribute('normal', f(this.nor, 3)); g.setAttribute('color', f(this.col, 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4)); g.setAttribute('skinWeight', f(this.sw, 4));
    g.setAttribute('aFx', f(this.fx, 3)); g.setAttribute('aOw', f(this.ow, 1)); g.setIndex(this.idx);
    return g;
  }
}

/* ------------------------------------------------------------------ head */

const HW = [[0, 0.008], [0.025, 0.031], [0.07, 0.055], [0.14, 0.08], [0.22, 0.101], [0.32, 0.119], [0.44, 0.13], [0.58, 0.135], [0.74, 0.131], [0.85, 0.113], [0.93, 0.083], [0.98, 0.044], [1, 0.006]];
const HF = [[0, 0.092], [0.035, 0.103], [0.09, 0.105], [0.16, 0.105], [0.24, 0.111], [0.32, 0.112], [0.42, 0.109], [0.55, 0.119], [0.68, 0.124], [0.8, 0.114], [0.9, 0.086], [0.97, 0.045], [1, 0.004]];
const HB = [[0, 0.07], [0.05, 0.04], [0.12, -0.005], [0.2, -0.05], [0.3, -0.09], [0.42, -0.12], [0.55, -0.139], [0.7, -0.142], [0.82, -0.126], [0.92, -0.088], [0.98, -0.045], [1, -0.012]];

/** Head shape helper for one character: jaw widens the lower face, chin lengthens it. */
export function headShape({ jaw = 1 } = {}) {
  const wid = (v) => prof(v, HW) * (1 + (jaw - 1) * (1 - smooth(v, 0.3, 0.55)));
  const ring = (v) => { const f = prof(v, HF), b = prof(v, HB); return { w: wid(v), c: (f + b) / 2, d: (f - b) / 2 }; };
  const e = 2 / 2.25;
  const at = (az, v, out = 0) => {
    const r = ring(clamp(v, 0, 1)), a = az * Math.PI / 180;
    return new V3((r.w + out) * spow(Math.sin(a), e), DIM.chin + v * DIM.headH, r.c + (r.d + out) * spow(Math.cos(a), e));
  };
  /** Point on or over the skull; below the ears it drops straight down instead of following the jaw. */
  const hair = (az, v, out) => {
    const k = Math.max(v, 0.46), up = smooth(v, 0.7, 1), p = at(az, Math.min(k, 1), out * (1 - up * 0.75));
    p.y = DIM.chin + v * DIM.headH + out * up; return p;
  };
  const surfZ = (x, y) => {
    const r = ring(clamp((y - DIM.chin) / DIM.headH, 0, 1)), s = clamp(Math.pow(Math.min(1, Math.abs(x) / r.w), 1 / e), 0, 1);
    return r.c + r.d * Math.pow(Math.sqrt(1 - s * s), e);
  };
  return { at, hair, surfZ, y: (v) => DIM.chin + v * DIM.headH };
}

export function buildHead(b, H, skin) {
  const shadow = mixC(skin, C('#c4556a'), 0.32), nW = 26;
  const vs = [0, 0.02, 0.05, 0.1, 0.16, 0.23, 0.3, 0.37, 0.44, 0.52, 0.6, 0.68, 0.77, 0.86, 0.94, 1];
  const mid = new V3(0, H.y(0.5), -0.012);
  // face shading normals lean towards a ball, so toon shadows stay clean
  const shade = (p, n) => { const s = p.clone().sub(mid); s.y *= 0.4; s.normalize().lerp(new V3(0, 0.22, 1), 0.55).normalize(); return n.lerp(s, 0.92 * smooth(p.z, 0.02, 0.09)).normalize(); };
  b.grid(vs.map((v) => Array.from({ length: nW }, (_, i) => {
    const t = i / nW * Math.PI * 2, az = (t - 0.4 * Math.sin(t)) * 180 / Math.PI;
    const p = H.at(az, v); return { p, col: mixC(skin, shadow, smooth(v, 0.62, 0.74) * 0.75) };
  })), { w: B.head, shade });
  // nose: a small soft wedge
  const ny = H.y(0.3), nz = H.surfZ(0, ny);
  b.loft([{ y: ny - 0.008, rx: 0.006, rz: 0.004, z: nz }, { y: ny - 0.004, rx: 0.0085, rz: 0.0115, z: nz }, { y: ny + 0.004, rx: 0.0065, rz: 0.0105, z: nz }, { y: ny + 0.026, rx: 0.003, rz: 0.004, z: H.surfZ(0, ny + 0.026) }],
    { n: 8, col: skin, w: B.head, ow: 0, shade: (p, n) => n.lerp(new V3(p.x * 6, 0.25, 1).normalize(), 0.75).normalize() });
  for (const s of [1, -1]) {
    b.ball([s * 0.131, H.y(0.36), -0.016], [0.013, 0.033, 0.021], { col: skin, w: B.head, rot: [-0.15, s * 0.35, -s * 0.18], n: 8, m: 6 });
    b.ball([s * 0.14, H.y(0.365), -0.008], [0.006, 0.02, 0.011], { col: shadow, w: B.head, rot: [-0.15, s * 0.35, -s * 0.18], n: 6, m: 5, ow: 0 });
  }
  b.loft([{ y: 1.24, rx: 0.056, rz: 0.054, z: -0.012, w: B.chest }, { y: 1.29, rx: 0.045, rz: 0.046, z: -0.01, w: B.neck }, { y: 1.33, rx: 0.044, rz: 0.046, z: -0.008, w: B.neck }, { y: 1.385, rx: 0.047, rz: 0.05, z: -0.012, w: B.head }],
    { n: 12, col: mixC(skin, shadow, 0.75) });
}

/* ------------------------------------------------------------------ hair */

/** One volumetric lock: a flattened, tapered, curved chunk. pts: Vector3 path. W half width, T half thickness. */
export function lock(b, pts, W, T, { base, tip, w = B.head, seg = 7, n = 6, shape = null, side = null, ring = 1, blunt = 0, seed = 0, ow = 1 }) {
  const cur = new THREE.CatmullRomCurve3(pts, false, 'centripetal'), rings = [], mid = new V3(0, DIM.chin + DIM.headH * 0.58, -0.01);
  const wf = shape || ((t) => (0.7 + 0.3 * Math.sin(Math.min(1, t * 2.4) * Math.PI / 2)) * Math.pow(1 - Math.pow(t, 2.0), 1.05));
  for (let j = 0; j <= seg; j++) {
    const t = j / seg, c = cur.getPoint(t), X = cur.getTangent(t), o = mid.clone(); if (c.y < o.y) o.y = c.y;
    let N = side ? new V3(...side) : c.clone().sub(o); N.addScaledVector(X, -N.dot(X)); if (N.lengthSq() < 1e-8) N.set(0, 0, 1); N.normalize();
    const S = new V3().crossVectors(X, N).normalize(), k = Math.max(blunt * (j === seg ? 0.55 : 1), wf(t), 0.03), h = Math.max(0.05, Math.min(1, Math.pow(k, 0.7)));
    const col = mixC(base, tip, smooth(t, 0.1, 1)), v = (c.y - DIM.chin) / DIM.headH;
    rings.push(Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2 + (n % 2 ? 0 : 0); const q = Math.sin(a); return { p: c.clone().addScaledVector(S, Math.cos(a) * W * k).addScaledVector(N, (q > 0 ? q : q * 0.55) * T * h), col, fx: [ring, v, seed] }; }));
  }
  return b.grid(rings, { w, ow });
}

/** The scalp cap. low(az) = height fraction of the hairline. */
export function cap(b, H, low, col, { out = 0.012, n = 26, m = 7, ring = 1 } = {}) {
  const rings = [];
  for (let j = 0; j <= m; j++) rings.push(Array.from({ length: n }, (_, i) => {
    const az = i / n * 360, v = low(az > 180 ? 360 - az : az), t = 1 - Math.pow(1 - j / m, 1.5), y = v + (1 - v) * t;
    const p = H.hair(az, y, j ? out : 0.002); if (y < 0.46) p.lerp(H.at(az, Math.max(y, 0.1), out), 0.5 * smooth(y, 0.46, 0.16));
    return { p, fx: [ring, y, (i % 2) * 0.6] };
  }));
  b.grid(rings, { col, w: B.head });
}

export const HAIR = {};
const rnd = (i) => { const s = Math.sin(i * 127.1 + 11.7) * 43758.5; return s - Math.floor(s); };
const tone = (c) => { const h = {}; c.getHSL(h); const dark = h.l < 0.3; return {
  base: mixC(c, C(h.l > 0.75 ? '#7f8fd8' : '#2a1052'), h.l > 0.75 ? 0.28 : 0.24), mid: c,
  tip: mixC(c, C('#ffffff'), dark ? 0.12 : 0.24) }; };

/** Bangs: each entry [azRoot, azTip, vTip, halfWidth, lift?]. */
function bangs(b, H, k, list, o = {}) {
  list.forEach(([a0, a1, v1, W, lift = 0.026], i) => {
    const m = (t) => a0 + (a1 - a0) * t;
    lock(b, [H.hair(a0 * 0.8, 0.985, 0.004), H.hair(m(0.1), 0.9, lift * 0.85), H.hair(m(0.45), 0.9 - (0.9 - v1) * 0.45, lift), H.hair(m(0.85), 0.9 - (0.9 - v1) * 0.8, lift * 0.85), H.hair(a1, v1 - 0.02, lift * 0.45)],
      W * 1.26, 0.016, { base: k.mid, tip: k.tip, seed: rnd(i + 3), ow: 0.75, seg: 8, ...o });
  });
}
/** Long side lock hanging in front of the ear. */
const sideLock = (b, H, k, s, { az = 68, v = 0.1, W = 0.024, out = 0.02, w, tipIn = 0.0 } = {}) =>
  lock(b, [H.hair(s * (az - 22), 0.93, 0.01), H.hair(s * (az - 6), 0.76, out + 0.006), H.hair(s * az, 0.5, out), H.hair(s * (az - 2), (v + 0.5) / 2, out), H.hair(s * (az - 6), v, out - 0.012 - tipIn)], W, 0.013, { base: k.mid, tip: k.tip, w, seed: 0.4 });
/** Spike thrown out of the skull: root at az, v; dir pushes the tip. */
function spike(b, H, k, az, v, len, dir, W, bend = 0.4, seed = 0, T = 0.028) {
  len *= 0.8 + 0.22 * seed;
  const r = H.hair(az, v, -0.006), n = r.clone().sub(new V3(0, H.y(0.55), -0.01)).normalize(), d = new V3(...dir).normalize();
  const p1 = r.clone().addScaledVector(n, len * 0.4).addScaledVector(d, len * 0.12), p2 = p1.clone().addScaledVector(n, len * 0.22 * (1 - bend)).addScaledVector(d, len * 0.45);
  lock(b, [r, p1, p2], W * 1.45, T * 1.35, { base: k.base, tip: k.tip, seg: 5, seed, shape: (t) => Math.pow(1 - t, 0.92) * (1 + 0.3 * t) });
}
/** Tuft lying on the skull with a lifted tip; layers of these make short hair. */
function tuft(b, H, k, az, v, len, W, lift, turn = 0, seed = 0, base = 0.02) {
  lock(b, [H.hair(az, v + len * 0.42, 0.004), H.hair(az + turn * 0.25, v + len * 0.14, base), H.hair(az + turn * 0.65, v - len * 0.25, base + lift * 0.35), H.hair(az + turn, v - len * 0.58, base + lift)], W, 0.024, { base: k.base, tip: k.tip, seg: 4, n: 5, seed, ow: 0.85, shape: (t) => Math.pow(1 - Math.pow(t, 1.7), 0.95) });
}
const backW = (p) => { const y = p.y, a = smooth(y, 1.42, 1.26), c = smooth(y, 1.2, 1.02); return [[B.head, 1 - a], [B.hairB1, a * (1 - c)], [B.hairB2, a * c]]; };

HAIR.spiky = (b, H, k) => {
  cap(b, H, (a) => (a < 60 ? 0.74 : a < 90 ? 0.74 - (a - 60) / 30 * 0.26 : a < 120 ? 0.48 - (a - 90) / 30 * 0.26 : 0.16), k.base);
  bangs(b, H, k, [[-52, -66, 0.4, 0.027], [-30, -40, 0.47, 0.031, 0.032], [-8, -19, 0.43, 0.033, 0.036], [12, 7, 0.52, 0.029, 0.036], [30, 31, 0.45, 0.031, 0.032], [52, 60, 0.4, 0.027]]);
  for (const s of [1, -1]) { sideLock(b, H, k, s, { az: 78, v: 0.24, W: 0.021 }); }
  const S = [];
  for (const s of [1, -1]) S.push([s * 28, 0.93, 0.17, [s * 0.5, 0.9, 0.35], 0.042], [s * 62, 0.88, 0.18, [s * 1.1, 0.7, 0], 0.044], [s * 85, 0.72, 0.16, [s * 1.2, 0.28, -0.25], 0.042], [s * 108, 0.9, 0.19, [s * 0.8, 0.8, -0.6], 0.046], [s * 118, 0.6, 0.16, [s * 1, 0, -0.7], 0.044], [s * 140, 0.76, 0.18, [s * 0.6, 0.4, -1], 0.046], [s * 128, 0.36, 0.13, [s * 0.7, -0.6, -0.7], 0.04], [s * 158, 0.5, 0.15, [s * 0.3, -0.2, -1], 0.044], [s * 162, 0.26, 0.13, [s * 0.25, -1, -0.5], 0.04]);
  S.push([0, 0.95, 0.19, [0.15, 1, 0.25], 0.044], [180, 0.93, 0.2, [-0.1, 0.9, -0.6], 0.046], [180, 0.68, 0.18, [0, 0.25, -1], 0.046]);
  S.forEach(([a, v, l, d, W], i) => spike(b, H, k, a, v, l, d, W, 0.4, rnd(i)));
};

HAIR.tousled = (b, H, k) => {
  cap(b, H, (a) => (a < 60 ? 0.76 : a < 90 ? 0.76 - (a - 60) / 30 * 0.28 : a < 120 ? 0.48 - (a - 90) / 30 * 0.28 : 0.14), k.base);
  bangs(b, H, k, [[-46, -62, 0.42, 0.028], [-22, -40, 0.47, 0.033, 0.034], [0, -18, 0.46, 0.035, 0.038], [18, 10, 0.52, 0.029, 0.036], [36, 34, 0.46, 0.032, 0.034], [56, 60, 0.4, 0.027]]);
  for (const s of [1, -1]) sideLock(b, H, k, s, { az: 78, v: 0.22, W: 0.023 });
  let i = 0;
  for (const [v, azs, l, W, up] of [[0.42, [104, 130, 156, 182, 208, 234, 258], 0.4, 0.05, 0.03], [0.6, [92, 118, 146, 172, 198, 226, 250, 270], 0.38, 0.054, 0.045], [0.78, [76, 104, 134, 164, 194, 224, 254, 284], 0.4, 0.058, 0.045], [0.9, [70, 112, 158, 204, 248, 290], 0.36, 0.06, 0.03]])
    for (const a of azs) tuft(b, H, k, a, v, l, W, up + rnd(i) * 0.026, (rnd(i + 40) - 0.4) * 34, rnd(i++));
  lock(b, [H.hair(10, 0.99, -0.004), new V3(-0.02, H.y(1.12), 0.0), new V3(0.012, H.y(1.24), 0.03), new V3(0.07, H.y(1.22), 0.06), new V3(0.095, H.y(1.13), 0.07)], 0.016, 0.009, { base: k.mid, tip: k.tip, n: 5, ow: 0.8, shape: (t) => Math.pow(1 - t, 0.55) });
};

HAIR.long = (b, H, k) => {
  cap(b, H, (a) => (a < 62 ? 0.74 : a < 92 ? 0.74 - (a - 62) / 30 * 0.3 : a < 120 ? 0.44 - (a - 92) / 28 * 0.3 : 0.12), k.base, { out: 0.016 });
  bangs(b, H, k, [[-58, -60, 0.45, 0.024], [-38, -42, 0.49, 0.026], [-20, -24, 0.51, 0.025, 0.028], [-4, -7, 0.49, 0.025, 0.03], [12, 11, 0.52, 0.024, 0.028], [28, 28, 0.49, 0.026], [46, 45, 0.5, 0.025], [62, 62, 0.45, 0.023]]);
  for (const s of [1, -1]) {
    sideLock(b, H, k, s, { az: 76, v: -0.16, W: 0.027, out: 0.02 });
    lock(b, [H.hair(s * 70, 0.94, 0.008), H.hair(s * 82, 0.8, 0.022), H.hair(s * 88, 0.6, 0.028), H.hair(s * 92, 0.2, 0.024), H.hair(s * 96, -0.3, 0.018), H.hair(s * 104, -0.75, 0.014)], 0.034, 0.018, { base: k.base, tip: k.tip, w: backW, seg: 12, seed: 0.2 });
  }
  [[108, -1.1, 0.046], [130, -1.32, 0.05], [152, -1.2, 0.05], [172, -1.42, 0.05], [192, -1.3, 0.05], [212, -1.24, 0.05], [232, -1.34, 0.05], [252, -1.1, 0.046]].forEach(([a, v, W], i) => {
    const o = i % 2 ? 0.026 : 0.036;
    lock(b, [H.hair(a, 0.96, 0.006), H.hair(a, 0.82, o * 0.85), H.hair(a, 0.62, o + 0.002), H.hair(a, 0.32, o + 0.004), H.hair(a, -0.2, o + 0.002), H.hair(a, -0.75, o + 0.008), H.hair(a, v, o - 0.012)], W, 0.022, { base: k.base, tip: k.tip, w: backW, seg: 12, seed: rnd(i), shape: (t) => (0.75 + 0.25 * Math.sin(Math.min(1, t * 2) * 1.57)) * Math.pow(1 - Math.pow(t, 4), 0.8) });
  });
};

HAIR.mohawk = (b, H, k) => {
  const buzz = mixC(k.base, C('#241433'), 0.72);
  cap(b, H, (a) => (a < 62 ? 0.75 : a < 88 ? 0.75 - (a - 62) / 26 * 0.33 : a < 120 ? 0.42 - (a - 88) / 32 * 0.2 : 0.2), buzz, { out: 0.004, ring: 0 });
  for (const s of [1, -1]) for (let i = 0; i < 2; i++) lock(b, [H.hair(s * (66 + i * 6), 0.72 - i * 0.12, 0.006), H.hair(s * (92 + i * 4), 0.68 - i * 0.12, 0.007), H.hair(s * (124), 0.6 - i * 0.12, 0.006)], 0.0055, 0.004, { base: k.mid, tip: k.mid, ring: 0, seg: 4, n: 4 });
  // crest, front to back, three plates wide
  const crest = [[0.8, 1, 0.15, 0.55], [0.9, 1, 0.19, 0.32], [0.98, 1, 0.215, 0.05], [0.98, -1, 0.22, -0.25], [0.9, -1, 0.21, -0.55], [0.78, -1, 0.19, -0.85], [0.62, -1, 0.165, -1.1], [0.44, -1, 0.135, -1.3], [0.28, -1, 0.1, -1.5]];
  crest.forEach(([v, f, len, lean], i) => {
    const r = H.hair(f > 0 ? 0 : 180, v, -0.008), n = r.clone().sub(new V3(0, H.y(0.5), -0.01)).normalize();
    const up = new V3(0, 1, lean * 0.7).normalize();
    for (const s of [0, 1, -1]) {
      const L = len * (s ? 0.66 : 1), x = s * 0.03, q = r.clone(); q.x += x; if (s) q.y -= 0.006;
      const p1 = q.clone().addScaledVector(n, L * 0.45), p2 = p1.clone().addScaledVector(up, L * 0.36).addScaledVector(n, L * 0.16); p1.x += x * 0.7; p2.x += x * 1.1; p2.z -= 0.022;
      lock(b, [q, p1, p2], s ? 0.052 : 0.062, s ? 0.026 : 0.036, { base: k.base, tip: k.tip, seg: 5, side: [s || 0.001, 0, 0], ring: 0.6, seed: rnd(i * 3 + s), shape: (t) => Math.pow(1 - t, 0.85) * (1 + 0.35 * t) });
    }
  });
  bangs(b, H, k, [[-4, -34, 0.47, 0.026, 0.05], [2, -14, 0.53, 0.026, 0.056], [8, 6, 0.6, 0.022, 0.05]]);
};

HAIR.twintails = (b, H, k) => {
  cap(b, H, (a) => (a < 62 ? 0.74 : a < 92 ? 0.74 - (a - 62) / 30 * 0.3 : a < 120 ? 0.44 - (a - 92) / 28 * 0.28 : 0.16), k.base, { out: 0.018 });
  bangs(b, H, k, [[-52, -64, 0.42, 0.026], [-34, -44, 0.48, 0.028], [-16, -26, 0.5, 0.028, 0.03], [-2, -7, 0.47, 0.026, 0.034], [14, 13, 0.52, 0.026, 0.03], [32, 34, 0.49, 0.028], [50, 58, 0.43, 0.026]]);
  for (const s of [1, -1]) {
    sideLock(b, H, k, s, { az: 72, v: 0.02, W: 0.022, out: 0.02 });
    // back of the head combed towards each tail
    for (const [a, v] of [[172, 0.24], [150, 0.2], [128, 0.24], [168, 0.5], [146, 0.48], [122, 0.5], [165, 0.8], [130, 0.84]]) lock(b, [H.hair(s * a, v, 0.008), H.hair(s * ((a + 108) / 2 + 4), (v + 0.74) / 2, 0.022), H.hair(s * 106, 0.74, 0.022)], 0.032, 0.011, { base: k.base, tip: k.mid, seg: 4, seed: rnd(a), shape: (t) => 0.7 + 0.3 * Math.sin(t * 3.1) });
    const root = H.hair(s * 106, 0.76, 0.03), J1 = B[s > 0 ? 'hairL1' : 'hairR1'], J2 = B[s > 0 ? 'hairL2' : 'hairR2'];
    const w = (p) => { const c = smooth(p.y, 1.4, 1.2); return [[J1, 1 - c], [J2, c]]; };
    const T = (ox, oz, W, end, o2, sd) => lock(b, [root, root.clone().add(new V3(s * (0.055 + ox), 0.035, oz * 0.5 - 0.005)), new V3(root.x + s * (0.115 + ox * 1.6), 1.42, root.z + oz), new V3(root.x + s * (0.125 + ox * 1.8), 1.22, root.z + oz * 1.3), new V3(root.x + s * (0.085 + ox * 1.2 + o2), end, root.z + oz + 0.01)], W, W * 0.62, { base: k.mid, tip: k.tip, w, seg: 9, ring: 0.5, seed: sd, shape: (t) => (0.42 + 0.58 * Math.sin(Math.min(1, t * 1.9) * 1.57)) * Math.pow(1 - Math.pow(t, 2.6), 0.9) });
    T(0, 0, 0.056, 0.96, 0, 0.1); T(0.012, 0.032, 0.042, 1.03, 0.045, 0.7); T(-0.004, -0.036, 0.044, 1.0, 0.03, 0.4); T(-0.02, 0.014, 0.038, 1.06, -0.05, 0.9);
    k.ties.push({ p: root.clone().add(new V3(s * 0.02, 0.012, -0.002)), s, w: J1 });
  }
};

HAIR.short = (b, H, k) => {
  cap(b, H, (a) => (a < 60 ? 0.77 : a < 84 ? 0.77 - (a - 60) / 24 * 0.33 : a < 120 ? 0.44 - (a - 84) / 36 * 0.22 : 0.2), k.base);
  bangs(b, H, k, [[-50, -62, 0.55, 0.026], [-34, -50, 0.58, 0.03, 0.03], [-14, -34, 0.57, 0.034, 0.036], [8, -12, 0.58, 0.034, 0.04], [26, 12, 0.61, 0.03, 0.038], [42, 36, 0.62, 0.028, 0.03], [56, 60, 0.55, 0.025]]);
  for (const s of [1, -1]) sideLock(b, H, k, s, { az: 82, v: 0.33, W: 0.02, out: 0.012 });
  let i = 0;
  for (const [v, azs, l, W, up] of [[0.36, [118, 146, 172, 198, 226, 248], 0.32, 0.046, 0.012], [0.5, [98, 126, 154, 182, 210, 238, 262], 0.36, 0.052, 0.02], [0.7, [80, 108, 138, 168, 198, 228, 256, 280], 0.38, 0.056, 0.028], [0.88, [34, 78, 122, 170, 214, 262, 306], 0.36, 0.056, 0.03]])
    for (const a of azs) tuft(b, H, k, a, v, l, W, up + rnd(i) * 0.014, -10 - rnd(i + 40) * 14, rnd(i++));
};

HAIR.bob = (b, H, k) => {
  cap(b, H, (a) => (a < 62 ? 0.74 : a < 92 ? 0.74 - (a - 62) / 30 * 0.3 : a < 120 ? 0.44 - (a - 92) / 28 * 0.26 : 0.18), k.base, { out: 0.02 });
  bangs(b, H, k, [[-54, -56, 0.44, 0.027], [-36, -38, 0.48, 0.029], [-17, -20, 0.5, 0.029, 0.032], [2, -1, 0.49, 0.028, 0.034], [20, 19, 0.51, 0.029, 0.032], [38, 38, 0.48, 0.029], [55, 57, 0.44, 0.027]], { shape: (t) => (0.7 + 0.3 * Math.min(1, t * 2)) * Math.pow(1 - Math.pow(t, 5), 0.8) });
  const S = (a, v, W, o) => lock(b, [H.hair(a, 0.96, 0.006), H.hair(a, 0.74, o), H.hair(a, 0.42, o + 0.018), H.hair(a, 0.18, o + 0.016), H.hair(a * 0.985, v, o - 0.024)], W, 0.024, { base: k.base, tip: k.tip, seg: 8, seed: rnd(a + 400), shape: (t) => (0.72 + 0.28 * Math.sin(Math.min(1, t * 1.6) * 1.57)) * Math.pow(1 - Math.pow(t, 4.5), 0.75) });
  for (const s of [1, -1]) { sideLock(b, H, k, s, { az: 73, v: 0.03, W: 0.03, out: 0.03, tipIn: 0.02 }); S(s * 92, 0.02, 0.042, 0.03); S(s * 114, 0.0, 0.046, 0.034); S(s * 136, -0.04, 0.046, 0.03); S(s * 158, -0.02, 0.046, 0.035); }
  S(180, -0.06, 0.048, 0.03);
};

HAIR.ponytail = (b, H, k) => {
  cap(b, H, (a) => (a < 60 ? 0.76 : a < 88 ? 0.76 - (a - 60) / 28 * 0.3 : a < 120 ? 0.46 - (a - 88) / 32 * 0.28 : 0.18), k.base, { out: 0.018 });
  bangs(b, H, k, [[-50, -66, 0.36, 0.026], [-30, -46, 0.45, 0.031, 0.032], [-8, -26, 0.5, 0.032, 0.038], [12, 22, 0.55, 0.029, 0.038], [32, 44, 0.47, 0.031, 0.032], [52, 66, 0.36, 0.026]]);
  for (const s of [1, -1]) {
    sideLock(b, H, k, s, { az: 76, v: 0.08, W: 0.02, out: 0.018 });
    for (const [a, v] of [[170, 0.22], [146, 0.2], [122, 0.26], [100, 0.46], [92, 0.66], [168, 0.5], [130, 0.52]]) lock(b, [H.hair(s * a, v, 0.006), H.hair(s * (a + 180) / 2, (v + 0.86) / 2 + 0.02, 0.022), H.hair(s * 176, 0.86, 0.022)], 0.034, 0.012, { base: k.base, tip: k.mid, seg: 5, seed: rnd(a), shape: (t) => 0.75 + 0.25 * Math.sin(t * 3.1) });
  }
  const root = H.hair(180, 0.87, 0.03), w = (p) => { const c = smooth(p.y, 1.42, 1.2); return [[B.hairB1, 1 - c], [B.hairB2, c]]; };
  const T = (x, dz, W, end, xe, sd) => lock(b, [root, root.clone().add(new V3(x * 0.6, 0.055, -0.06 + dz * 0.4)), new V3(x * 1.5, 1.5, root.z - 0.135 + dz), new V3(x * 2, 1.28, root.z - 0.13 + dz), new V3(x * 2 + xe, end, root.z - 0.075 + dz)], W, W * 0.7, { base: k.mid, tip: k.tip, w, seg: 9, ring: 0.5, seed: sd, shape: (t) => (0.42 + 0.58 * Math.sin(Math.min(1, t * 1.9) * 1.57)) * Math.pow(1 - Math.pow(t, 2.6), 0.9) });
  T(0, 0, 0.06, 0.98, 0.015, 0.1); T(0.026, 0.014, 0.046, 1.08, 0.04, 0.6); T(-0.026, 0.01, 0.046, 1.04, -0.045, 0.3); T(0, -0.03, 0.044, 1.1, -0.01, 0.8);
  k.ties.push({ p: root.clone().add(new V3(0, 0.018, -0.02)), s: 0, w: B.hairB1 });
};

HAIR.slick = (b, H, k) => {
  cap(b, H, (a) => (a < 50 ? 0.79 : a < 86 ? 0.79 - (a - 50) / 36 * 0.36 : a < 120 ? 0.43 - (a - 86) / 34 * 0.21 : 0.22), k.base, { out: 0.007 });
  // combed back from the hairline
  [-50, -34, -18, -4, 10, 25, 40, 54].forEach((a, i) => {
    const s = a / 60, lift = 0.05 - Math.abs(s) * 0.018, x = Math.sin(a * Math.PI / 180);
    lock(b, [H.hair(a, 0.775 - Math.abs(s) * 0.05 - (i % 2) * 0.035, 0.001), H.hair(a * 1.06, 0.89, lift * 0.85), new V3(x * 0.115, H.y(1.0) + lift * (0.95 - Math.abs(s) * 0.5) - Math.abs(s) * 0.035, 0.0), new V3(x * 0.125, H.y(0.93) + 0.012 - Math.abs(s) * 0.03, -0.105), new V3(x * 0.08, H.y(0.66), -0.172)], 0.029, 0.017, { base: k.mid, tip: k.base, seg: 9, seed: rnd(i), shape: (t) => (0.08 + 1.05 * Math.sin(Math.min(1.7, t * 5))) * Math.pow(1 - Math.pow(t, 5), 0.7) });
  });
  for (const s of [1, -1]) for (const [a, v] of [[76, 0.6], [94, 0.56], [116, 0.44], [142, 0.36], [166, 0.32]]) lock(b, [H.hair(s * a, v + 0.26, 0.004), H.hair(s * (a + 12), v + 0.08, 0.014), H.hair(s * (a + 22), v - 0.13, 0.008)], 0.036, 0.011, { base: k.mid, tip: k.base, seg: 4, seed: rnd(a) });
  bangs(b, H, k, [[14, 32, 0.47, 0.012, 0.04], [18, 42, 0.56, 0.01, 0.036]]);
};

export function buildHair(b, H, look) {
  const c = C(look.hairColor), k = { ...tone(c), ties: [] };
  if (look.hairTip) k.tip = C(look.hairTip);
  (HAIR[look.hair] || HAIR.short)(b, H, k);
  return k;
}

/* ------------------------------------------------------------------ body and clothes */

const TOPS = { spiky: 'hoodie', long: 'coat', mohawk: 'bomber', twintails: 'hoodie', short: 'varsity', bob: 'hoodie', ponytail: 'bomber', slick: 'tech', tousled: 'hoodie' };

export function buildBody(b, look, skin, fem) {
  const broad = look.build === 'broad', k = broad ? 1.13 : fem ? 0.93 : 1, sx = broad ? 0.176 : fem ? 0.141 : 0.155;
  const A = C(look.outfit), X = C(look.accent), top = look.top || TOPS[look.hair] || 'hoodie', lum = A.getHSL({}).l;
  const D = mixC(A, C('#1a1038'), 0.42), INK = C('#262238'), WHITE = C('#f7f5ff');
  const pants = C(look.pants || { hoodie: '#2d3154', coat: '#262b52', bomber: lum > 0.6 ? '#3b4a78' : '#3a3550', varsity: '#3d4763', tech: '#2b303d' }[top]);
  const inner = C(look.inner || (lum > 0.6 ? '#2e3a66' : '#f4f1ff'));
  const spineW = (p) => { const y = p.y, a = smooth(y, 0.88, 1.0), c = smooth(y, 1.0, 1.14); return [[B.hips, 1 - a], [B.spine, a * (1 - c)], [B.chest, a * c]]; };
  const puff = top === 'hoodie' ? 1.07 : 1;

  // ---- legs
  const pD = mixC(pants, C('#120a24'), 0.35);
  b.loft([{ y: 0.765, rx: 0.08, rz: 0.07 }, { y: 0.8, rx: 0.135 * k, rz: 0.095 }, { y: 0.87, rx: 0.14 * k, rz: 0.1 }, { y: 0.93, rx: 0.125 * k, rz: 0.09 }], { n: 14, p: 2.3, col: pants, w: B.hips });
  for (const s of [1, -1]) {
    const L = B[s > 0 ? 'legL' : 'legR'], S = B[s > 0 ? 'shinL' : 'shinR'], F = B[s > 0 ? 'footL' : 'footR'], x = s * DIM.legX * (broad ? 1.1 : 1);
    const w = (p) => { const h = smooth(p.y, 0.8, 0.88), n = smooth(p.y, 0.52, 0.4); return h > 0 ? [[L, 1 - h * 0.6], [B.hips, h * 0.6]] : [[L, 1 - n], [S, n]]; };
    const R = (y, r, o = {}) => ({ y, rx: r * k, rz: r * k * 1.05, x, ...o });
    const cuff = top === 'hoodie' || top === 'bomber';
    b.loft([R(0.88, 0.05), R(0.86, 0.074), R(0.8, 0.084), R(0.7, 0.079), R(0.58, 0.068), R(0.5, 0.0615), R(0.46, 0.061, { z: 0.005 }), R(0.41, 0.058), R(0.33, 0.0615, { z: -0.004 }), R(0.22, 0.056), R(0.168, 0.053), R(0.16, 0.046, { col: cuff ? pD : pants }), R(0.115, 0.045, { col: cuff ? pD : pants })], { n: 10, col: pants, w });
    if (top === 'hoodie' || top === 'tech') b.tube([[x + s * 0.084 * k, 0.8, 0], [x + s * 0.0795 * k, 0.7, 0], [x + s * 0.0645 * k, 0.54, 0], [x + s * 0.0605 * k, 0.44, 0], [x + s * 0.0615 * k, 0.33, 0], [x + s * 0.0555 * k, 0.2, 0]], () => [0.011, 0.004], { col: X, w, ow: 0.4, n: 4, seg: 8, up: [1, 0, 0] });
    // sneakers: chunky sole, upper, toe cap, tongue
    const shoe = look.shoe ? C(look.shoe) : top === 'coat' || top === 'tech' ? C('#2b2740') : X.getHSL({}).l > 0.93 ? C('#e8443c') : X, sole = WHITE;
    const f = { n: 14, p: 2.6, w: F };
    b.loft([{ y: 0, rx: 0.044, rz: 0.115, x, z: 0.036 }, { y: 0.008, rx: 0.051, rz: 0.126, x, z: 0.036 }, { y: 0.036, rx: 0.052, rz: 0.127, x, z: 0.036 }, { y: 0.041, rx: 0.045, rz: 0.12, x, z: 0.036 }], { ...f, col: sole });
    b.loft([{ y: 0.036, rx: 0.046, rz: 0.118, x, z: 0.035 }, { y: 0.06, rx: 0.046, rz: 0.114, x, z: 0.031 }, { y: 0.082, rx: 0.044, rz: 0.092, x, z: 0.012, tilt: -0.012 }, { y: 0.112, rx: 0.044, rz: 0.062, x, z: -0.012, tilt: -0.012 }, { y: 0.142, rx: 0.046, rz: 0.052, x, z: -0.014 }], { ...f, col: shoe });
    b.box([x, 0.083, 0.076], [0.045, 0.012, 0.07], { rot: [0.52, 0, 0], col: sole, w: F, ow: 0.5 });
  }

  // ---- torso
  const hem = top === 'coat' ? 0.69 : top === 'hoodie' ? 0.79 : 0.82;
  const T = (y, rx, rz, z = 0, o = {}) => ({ y, rx: rx * k * o_(y), rz: rz * k * o_(y), z, ...o }); function o_(y) { return y < 1.2 ? puff : 1; }
  const chestR = fem ? 0.139 : 0.15;
  const shell = (grow) => [T(0.95, 0.118 + grow, 0.092 + grow), T(1.02, (fem ? 0.112 : 0.126) + grow, 0.092 + grow), T(1.09, chestR - 0.008 + grow, 0.1 + grow, 0.004), T(1.15, chestR + grow, 0.101 + grow, 0.004), T(1.2, chestR - 0.004 + grow, 0.09 + grow, 0), T(1.236, 0.122 + grow, 0.076 + grow, -0.004), T(1.266, 0.084 + grow * 0.7, 0.062 + grow * 0.7, -0.008), T(1.285, 0.058, 0.055, -0.01)];
  if (top === 'hoodie') {
    const rib = mixC(A, C('#1a1038'), 0.25);
    b.loft([T(hem, 0.118, 0.1, 0, { col: rib }), T(hem + 0.004, 0.128, 0.11, 0, { col: rib }), T(hem + 0.045, 0.128, 0.11, 0, { col: rib }), T(hem + 0.046, 0.128, 0.11), T(hem + 0.075, 0.143, 0.122), ...shell(0.014)], { n: 18, p: 2.3, col: A, w: spineW });
    // chest band
    b.loft([T(1.075, chestR + 0.0085, 0.1155, 0.004), T(1.08, chestR + 0.0115, 0.1185, 0.004), T(1.115, chestR + 0.0145, 0.1195, 0.004), T(1.12, chestR + 0.0115, 0.1165, 0.004)], { n: 18, p: 2.3, col: X, w: spineW, ow: 0.5, capA: false, capB: false });
    // kangaroo pocket
    b.loft([T(0.878, 0.092, 0.05, 0.079), T(0.885, 0.1, 0.054, 0.079), T(0.945, 0.088, 0.05, 0.071), T(0.985, 0.064, 0.044, 0.068), T(0.99, 0.058, 0.04, 0.066)], { n: 14, p: 2.8, col: mixC(A, C('#1a1038'), 0.12), w: spineW });
    // hood lying on the back, and its collar
    b.tube([[0, 1.232, 0.104 * k], [0.062, 1.262, 0.082 * k], [0.1, 1.296, 0.01], [0.082, 1.312, -0.076], [0, 1.316, -0.112], [-0.082, 1.312, -0.076], [-0.1, 1.296, 0.01], [-0.062, 1.262, 0.082 * k]], (t) => { const q = 0.5 - 0.5 * Math.cos(t * 6.283); return [0.021 + q * 0.011, 0.019 + q * 0.014]; }, { wrap: true, seg: 20, n: 7, col: A, w: B.chest, up: [0, 1, 0.3] });
    b.ball([0, 1.235, -0.125], [0.1, 0.085, 0.052], { col: A, w: B.chest, rot: [0.25, 0, 0], n: 12 });
    b.ball([0, 1.285, -0.095], [0.066, 0.02, 0.04], { col: D, w: B.chest, rot: [0.5, 0, 0], ow: 0 });
    for (const s of [1, -1]) {
      b.tube([[s * 0.03, 1.238, 0.112 * k], [s * 0.036, 1.19, 0.128 * k], [s * 0.034, 1.13, 0.133 * k]], 0.0045, { col: X.getHSL({}).l > 0.9 ? WHITE : WHITE, w: B.chest, n: 5, seg: 5, ow: 0.6 });
      b.ball([s * 0.034, 1.122, 0.133 * k], [0.007, 0.012, 0.007], { col: X, w: B.chest, n: 6, m: 5, ow: 0.6 });
    }
  } else {
    // inner shirt, then an open jacket shell around it
    b.loft([T(0.84, 0.118, 0.094), ...shell(0.002)], { n: 16, p: 2.3, col: top === 'coat' ? mixC(A, C('#0d0a30'), 0.5) : top === 'tech' ? INK : inner, w: spineW });
    if (top === 'bomber' || top === 'varsity') b.loft([T(1.262, 0.077, 0.068, -0.006), T(1.27, 0.073, 0.066, -0.006), T(1.285, 0.06, 0.06, -0.008), T(1.29, 0.054, 0.054, -0.008)], { n: 14, col: mixC(inner, C('#1a1038'), 0.18), w: B.chest });
    const gap = top === 'coat' ? 0.13 : top === 'tech' ? 0.1 : 0.4, off = top === 'tech' ? -0.32 : 0, arc = [gap + off, Math.PI * 2 - gap + off];
    const legW = (p) => { const q = smooth(p.y, 0.87, 0.76) * smooth(p.z, -0.1, -0.01); if (q <= 0) return spineW(p); const l = smooth(p.x, -0.05, 0.05); return [[B.hips, 1 - q], [B.legL, q * l], [B.legR, q * (1 - l)]]; };
    const g = 0.015, rib = top === 'coat' ? A : top === 'tech' ? D : X;
    const low = top === 'coat'
      ? [T(hem, 0.176, 0.15, 0, { col: X }), T(hem + 0.022, 0.172, 0.146, 0, { col: X }), T(hem + 0.022, 0.172, 0.146), T(0.765, 0.163, 0.138), T(0.86, 0.141, 0.116)]
      : [T(hem, 0.12, 0.1, 0, { col: rib }), T(hem + 0.045, 0.124, 0.104, 0, { col: rib }), T(hem + 0.046, 0.124, 0.104), T(hem + 0.07, 0.142, 0.118)];
    const rows = [...low, ...shell(g).slice(0, 7)];
    b.loft(rows, { n: 20, p: 2.3, arc, col: A, w: legW, flip: false });
    b.loft(rows.map((r) => ({ ...r, rx: r.rx - 0.004, rz: r.rz - 0.004, col: D })), { n: 20, p: 2.3, arc, w: legW, flip: true, ow: 0 });
    // front edges
    const edge = (a) => rows.map((r) => { const e = 2 / 2.3; return [r.rx * spow(Math.sin(a), e), r.y, r.z + r.rz * spow(Math.cos(a), e) + 0.001]; });
    const eCol = top === 'varsity' ? WHITE : X;
    for (const a of [arc[0], arc[1]]) b.tube(edge(a), () => [0.0075, 0.005], { col: top === 'tech' && a === arc[1] ? D : eCol, w: legW, n: 5, seg: 14, ow: 0.6 });
    // collar
    const up = top === 'tech' ? 0.07 : top === 'coat' ? 0.05 : 0.036, c0 = 1.258;
    const cR = [{ y: c0, rx: 0.103 * (0.5 + 0.5 * k), rz: 0.088, z: -0.008 }, { y: c0 + up * 0.55, rx: 0.094 * (0.5 + 0.5 * k), rz: 0.086, z: -0.006, tilt: -up * 0.2 }, { y: c0 + up, rx: 0.092 * (0.5 + 0.5 * k), rz: 0.086, z: -0.008, tilt: -up * 0.45 }];
    const cA = [Math.max(gap, 0.3) + off, Math.PI * 2 - Math.max(gap, 0.3) + off], cc = top === 'bomber' ? X : top === 'varsity' ? WHITE : A;
    b.loft(cR, { n: 18, arc: cA, col: cc, w: B.chest, flip: false }); b.loft(cR.map((r) => ({ ...r, rx: r.rx - 0.007, rz: r.rz - 0.007 })), { n: 18, arc: cA, col: D, w: B.chest, flip: true, ow: 0 });
    if (top === 'coat') { for (const s of [1, -1]) for (let i = 0; i < 3; i++) b.ball([s * 0.045, 1.08 - i * 0.07, 0.115 + i * -0.002], [0.0095, 0.0095, 0.005], { col: X, w: spineW, n: 8, m: 5, ow: 0.5 }); b.loft([T(0.945, 0.136, 0.112), T(0.95, 0.14, 0.115), T(0.985, 0.138, 0.114), T(0.99, 0.134, 0.111)], { n: 18, p: 2.3, col: D, w: spineW, capA: false, capB: false }); b.box([0, 0.968, 0.118], [0.045, 0.045, 0.012], { col: X, w: spineW, ow: 0.6 }); }
    if (top === 'varsity') { b.box([0.088 * k, 1.13, 0.108 * k], [0.055, 0.06, 0.008], { col: WHITE, w: B.chest, rot: [0.02, 0.5, 0], ow: 0.5 }); b.box([0.0895 * k, 1.13, 0.111 * k], [0.032, 0.036, 0.008], { col: C('#ffcf3a'), w: B.chest, rot: [0.02, 0.5, 0.785], ow: 0 }); }
    if (top === 'tech') { b.box([0.085 * k, 1.13, 0.109 * k], [0.06, 0.012, 0.007], { col: X, w: B.chest, rot: [0, 0.5, 0], ow: 0.3 }); b.box([0.085 * k, 1.108, 0.109 * k], [0.04, 0.007, 0.007], { col: X, w: B.chest, rot: [0, 0.5, 0], ow: 0.3 }); b.loft([T(0.89, 0.137, 0.115), T(0.892, 0.145, 0.121), T(0.918, 0.145, 0.121), T(0.92, 0.137, 0.115)], { n: 18, p: 2.3, col: INK, w: spineW, capA: false, capB: false }); }
    if (top === 'bomber') for (const s of [1, -1]) b.box([s * 0.105 * k, 0.94, 0.101 * k], [0.05, 0.008, 0.008], { col: X, w: spineW, rot: [0, s * 0.62, s * 0.9], ow: 0.4 });
  }

  // ---- arms and hands
  for (const s of [1, -1]) {
    const n = s > 0 ? 'L' : 'R', U = B['arm' + n], F = B['fore' + n], Hd = B['hand' + n], G = B['fing' + n], Tp = B['tip' + n], x = s * sx, y0 = DIM.shoulder;
    const w = (p) => { const e = smooth(p.y, DIM.elbow + 0.05, DIM.elbow - 0.05); return [[U, 1 - e], [F, e]]; };
    const slv = top === 'varsity' ? WHITE : A, r = (top === 'hoodie' ? 1.08 : 1) * (broad ? 1.13 : fem ? 0.92 : 1), cuff = top === 'hoodie' ? mixC(A, C('#1a1038'), 0.25) : top === 'coat' ? X : top === 'tech' ? D : X;
    const R = (y, q, c) => ({ y, rx: q * r, rz: q * r * 1.02, x, col: c || slv });
    const st = top === 'coat' || top === 'varsity' ? null : X;
    b.loft([R(y0 + 0.036, 0.022), R(y0 + 0.027, 0.037), R(y0 + 0.004, 0.0485), R(y0 - 0.04, 0.05), R(1.115, 0.049), R(1.115, 0.0495, st), R(1.085, 0.0485, st), R(1.085, 0.048), R(1.0, 0.046), R(DIM.elbow, 0.046), R(0.91, 0.046), R(0.84, 0.048), R(0.8, 0.047), R(0.782, 0.042), R(0.78, 0.037, cuff), R(0.742, 0.036, cuff), R(0.738, 0.03, cuff)], { n: 11, w });
    // hand: palm, four fingers in two joints, thumb. Palm faces the body, thumb forward.
    const hk = broad ? 1.1 : fem ? 0.94 : 1, wy = DIM.wrist, gloves = top === 'tech' ? INK : skin;
    b.loft([{ y: wy + 0.03, rx: 0.019, rz: 0.022 }, { y: wy, rx: 0.019, rz: 0.024 }, { y: wy - 0.03, rx: 0.018, rz: 0.035 }, { y: wy - 0.066, rx: 0.016, rz: 0.037 }, { y: wy - 0.078, rx: 0.012, rz: 0.032 }].map((q) => ({ ...q, rx: q.rx * hk, rz: q.rz * hk, x })), { n: 10, p: 2.6, col: gloves, w: Hd });
    for (let i = 0; i < 4; i++) {
      const z = (0.027 - i * 0.018) * hk, L = [0.058, 0.064, 0.06, 0.048][i] * hk, y = wy - 0.07 * hk, fw = (p) => { const e = smooth(p.y, y - L * 0.42, y - L * 0.58); return [[G, 1 - e], [Tp, e]]; };
      b.loft([{ y: y + 0.008, rx: 0.0085, rz: 0.0088 }, { y: y - L * 0.3, rx: 0.009, rz: 0.009 }, { y: y - L * 0.5, rx: 0.0088, rz: 0.0088 }, { y: y - L * 0.8, rx: 0.0078, rz: 0.0078 }, { y: y - L, rx: 0.0042, rz: 0.0042 }].map((q) => ({ ...q, x, z: z * (1 + (y - q.y) * 1.2) })), { n: 6, col: gloves, w: fw, ow: 0.75 });
    }
    b.tube([[x - s * 0.004, wy - 0.012, 0.018 * hk], [x - s * 0.012, wy - 0.036, 0.044 * hk], [x - s * 0.017, wy - 0.066, 0.052 * hk], [x - s * 0.018, wy - 0.084, 0.05 * hk]], (t) => [0.0115 - t * 0.005, 0.0115 - t * 0.005], { col: gloves, w: Hd, n: 6, seg: 4, up: [1, 0, 0], ow: 0.75 });
  }
  return { sx, top };
}

/* ------------------------------------------------------------------ accessories */

export function buildAccessory(b, H, look, k) {
  const X = C(look.accent), INK = C('#2a2540'), lens = [], w = B.head, a = look.accessory;
  const bow = (c, s, col, bone, rot = 0, tails = true) => {
    const R = (x, y) => [c[0] + (x * Math.cos(rot) - y * Math.sin(rot)) * s, c[1] + (x * Math.sin(rot) + y * Math.cos(rot)) * s, c[2]];
    const d2 = mixC(col, C('#5b0f4a'), 0.25);
    for (const q of [1, -1]) {
      b.tube([R(q * 0.05, 0), R(q * 0.45, 0.2), R(q * 0.9, 0.36), R(q * 1.05, 0.08), R(q * 0.9, -0.24), R(q * 0.45, -0.12)], (t) => [s * 0.17, s * (0.12 + 0.1 * Math.sin(t * 3.14))], { wrap: true, col, w: bone, seg: 12, n: 6, up: [0, 0, 1] });
      b.ball(R(q * 0.62, 0.06), [s * 0.34, s * 0.2, s * 0.08], { col: d2, w: bone, rot: [0, 0, rot + q * 0.12], ow: 0, n: 8, m: 5 });
      if (tails) b.tube([R(q * 0.05, -0.05), R(q * 0.28, -0.4), R(q * 0.42, -0.85)], (t) => [s * (0.1 + 0.1 * t), s * 0.05], { col, w: bone, seg: 5, n: 6, up: [0, 0, 1] });
    }
    b.ball([c[0], c[1], c[2] + s * 0.06], [s * 0.19, s * 0.21, s * 0.17], { col: mixC(col, C('#ffffff'), 0.15), w: bone, rot: [0, 0, rot], n: 8 });
  };
  for (const t of k.ties) {
    if (t.s) { b.ball([t.p.x, t.p.y, t.p.z], [0.036, 0.034, 0.04], { col: X, w: B.head }); bow([t.p.x, t.p.y + 0.006, t.p.z + 0.044], 0.055, X, B.head, -t.s * 0.45, false); }
    else b.ball([t.p.x, t.p.y, t.p.z], [0.034, 0.027, 0.034], { col: X, w: B.head });
  }
  if (a === 'bow') { const p = H.hair(18, 0.96, 0.04); bow([0.03, p.y + 0.012, 0.0], 0.115, X, w, -0.12, false); }
  if (a === 'headphones') {
    const y = H.y(0.42), pts = []; for (let i = 0; i <= 10; i++) { const t = Math.PI * i / 10; pts.push([Math.cos(t) * 0.178, y + 0.02 + Math.sin(t) * 0.236, -0.02]); }
    b.tube(pts, () => [0.017, 0.0095], { col: X, w, seg: 18, n: 8, up: [0, 0, 1] });
    b.tube(pts.slice(3, 8).map(([x, q, z]) => [x * 0.97, q - 0.01, z]), () => [0.015, 0.012], { col: INK, w, seg: 8, n: 8, up: [0, 0, 1] });
    for (const s of [1, -1]) {
      const R = (x, r, c) => ({ y: x, rx: r, rz: r * 1.12, col: c }), xf = new THREE.Matrix4().makeRotationZ(-s * Math.PI / 2).setPosition(s * 0.13, y, -0.02);
      b.loft([R(0.0, 0.038, INK), R(0.006, 0.052, INK), R(0.028, 0.054, INK), R(0.03, 0.05, X), R(0.05, 0.05, X), R(0.06, 0.04, X), R(0.06, 0.028, C('#ffffff')), R(0.064, 0.024, C('#ffffff'))], { n: 16, w, xf });
    }
    b.tube([[0.165, y - 0.04, 0.0], [0.17, y - 0.085, 0.05], [0.13, y - 0.11, 0.108], [0.085, y - 0.108, 0.136]], 0.0045, { col: INK, w, n: 5, seg: 8, ow: 0.6 });
    b.ball([0.078, y - 0.107, 0.138], [0.014, 0.0095, 0.0095], { col: X, w, n: 8, m: 5 });
  }
  if (a === 'scarf') {
    const D = mixC(X, C('#2a4bd0'), 0.35);
    for (const [y, r, q] of [[1.272, 0.112, 0.036], [1.312, 0.098, 0.031]]) b.tube(Array.from({ length: 8 }, (_, i) => { const t = i / 8 * 6.283; return [Math.sin(t) * r, y + Math.cos(t) * -0.012 + (i % 2) * 0.004, -0.004 + Math.cos(t) * r * 0.95]; }), () => [q, q * 0.8], { wrap: true, seg: 20, n: 8, col: y > 1.3 ? X : mixC(X, D, 0.35), w: B.chest, up: [0, 1, 0] });
    b.ball([0.055, 1.262, 0.112], [0.036, 0.032, 0.026], { col: X, w: B.chest });
    [['clothL', 0.075, 0.93, X], ['clothR', 0.03, 1.02, mixC(X, D, 0.25)]].forEach(([bn, x, end, col], i) => {
      const L = 1.255 - end, pts = [[0.052, 1.255, 0.118], [0.05 + (x - 0.05) * 0.5, 1.255 - L * 0.4, 0.148], [x, 1.255 - L * 0.75, 0.152], [x + 0.006, end, 0.15]];
      b.tube(pts, (t) => [0.03 + t * 0.012, 0.011], { w: B[bn], seg: 9, n: 8, up: [0, 0, 1], colT: (t) => (t > 0.72 && t < 0.86 ? D : col) });
    });
  }
  if (a === 'shades' || a === 'goggles') {
    // worn pushed up on the forehead so the eyes stay readable
    const go = a === 'goggles', y = H.y(go ? 0.79 : 0.76), sc = go ? 1 : 0.92, tilt = go ? -0.5 : -0.42, frame = go ? INK : C('#17131f'), o = go ? 0.052 : 0.03;
    for (const s of [1, -1]) {
      const c = H.hair(s * 27, go ? 0.8 : 0.755, o), xf = new THREE.Matrix4().compose(c, new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt + Math.PI / 2, 0, -s * 0.42, 'YXZ')).premultiply(new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), 0)), new V3(1, 1, 1));
      const g = C(look.lens || (go ? '#38c6ff' : '#5b3bff')), h = mixC(g, C('#ffffff'), 0.65), rw = go ? 0.05 : 0.049, rh = go ? 0.041 : 0.032;
      b.loft([{ y: -0.012, rx: rw, rz: rh, col: go ? X : frame }, { y: go ? 0.014 : 0.004, rx: rw, rz: rh, col: go ? X : frame }, { y: go ? 0.018 : 0.006, rx: rw * 0.84, rz: rh * 0.82, col: frame }, { y: go ? 0.018 : 0.006, rx: rw * 0.84, rz: rh * 0.82, col: mixC(g, C('#120a30'), 0.25) }, { y: go ? 0.024 : 0.009, rx: rw * 0.5, rz: rh * 0.45, col: h, z: -0.006 }], { n: 16, p: go ? 2.4 : 2.8, w, xf });
    }
    b.tube([[-0.02, y + 0.004, H.hair(0, go ? 0.8 : 0.755, o).z + 0.004], [0.02, y + 0.004, H.hair(0, go ? 0.8 : 0.755, o).z + 0.004]], 0.007, { col: frame, w, seg: 3, n: 6 });
    if (go) { const pts = []; for (let i = 0; i <= 12; i++) { const az = 38 + 284 * i / 12; const p = H.hair(az, 0.76 - 0.02 * Math.cos(az * Math.PI / 180), 0.034); pts.push([p.x, p.y, p.z]); } b.tube(pts, () => [0.007, 0.016], { col: INK, w, seg: 20, n: 6, up: [0, 1, 0] }); }
    else for (const s of [1, -1]) { const p = H.hair(s * 50, 0.755, 0.024), q = H.hair(s * 88, 0.62, 0.012), r = H.hair(s * 104, 0.48, 0.008); b.tube([[p.x, p.y, p.z], [q.x, q.y, q.z], [r.x, r.y, r.z]], 0.005, { col: frame, w, seg: 6, n: 6 }); }
  }
  if (a === 'glasses') {
    const F = C(look.frame || '#2b2438'), y = H.y(0.405);
    for (const s of [1, -1]) {
      const cx = s * 0.057, loop = []; for (let i = 0; i < 12; i++) { const t = i / 12 * 6.283, x = cx + spow(Math.cos(t), 0.72) * 0.047, q = y + spow(Math.sin(t), 0.72) * 0.036; loop.push([x, q, H.surfZ(cx, y) + 0.02 - Math.abs(x) * 0.22 + 0.012]); }
      b.tube(loop, 0.0042, { wrap: true, seg: 24, n: 5, col: F, w, ow: 0.35 });
      lens.push(loop);
      const e = H.at(s * 88, 0.42, 0.006); b.tube([[s * 0.103, y + 0.012, H.surfZ(0.057, y) + 0.009], [s * 0.128, y + 0.012, 0.05], [e.x, y + 0.006, e.z - 0.01]], 0.0042, { col: F, w, seg: 5, n: 5, ow: 0.5 });
    }
    const z = H.surfZ(0.057, y) + 0.031; b.tube([[-0.0125, y + 0.008, z], [0, y + 0.0125, z + 0.003], [0.0125, y + 0.008, z]], 0.0038, { col: F, w, seg: 4, n: 5, ow: 0.35 });
  }
  if (a === 'visor') {
    const y = H.y(0.43), ring = (yy, o) => Array.from({ length: 13 }, (_, i) => { const az = -80 + 160 * i / 12, p = H.at(az, 0.46, o); return [p.x, yy, p.z]; });
    for (const dy of [0.042, -0.04]) b.tube(ring(y + dy + (dy < 0 ? 0 : 0), 0.026), () => [0.0048, 0.0055], { col: dy > 0 ? INK : X, w, seg: 18, n: 5, up: [0, 1, 0], ow: 0.5 });
    lens.push({ strip: [ring(y - 0.04, 0.026), ring(y, 0.031), ring(y + 0.042, 0.026)] });
    for (const s of [1, -1]) { const p = H.at(s * 84, 0.45, 0.02); b.box([p.x, y, p.z - 0.012], [0.026, 0.096, 0.062], { col: INK, w, rot: [0, s * 0.12, 0] }); b.box([p.x + s * 0.013, y, p.z - 0.012], [0.006, 0.05, 0.012], { col: X, w, ow: 0 }); }
  }
  if (a === 'catears') {
    const hc = k.mid, pts = []; for (let i = 0; i <= 10; i++) { const p = H.hair(i <= 5 ? 90 : -90, 0.6 + 0.4 * Math.sin(Math.PI * i / 10), 0.034); pts.push([Math.cos(Math.PI * i / 10) * 0.168, H.y(0.62) + Math.sin(Math.PI * i / 10) * 0.158, 0.012]); }
    b.tube(pts, () => [0.0105, 0.006], { col: X, w, seg: 16, n: 6, up: [0, 0, 1] });
    for (const s of [1, -1]) {
      const c = new V3(s * 0.098, H.y(1.0) - 0.012, 0.012), xf = new THREE.Matrix4().compose(c, new THREE.Quaternion().setFromEuler(new THREE.Euler(0.05, -s * -0.25, -s * 0.36)), new V3(1, 1, 1));
      b.loft([{ y: -0.02, rx: 0.052, rz: 0.022 }, { y: 0.01, rx: 0.053, rz: 0.024 }, { y: 0.05, rx: 0.039, rz: 0.019, z: -0.002 }, { y: 0.09, rx: 0.02, rz: 0.012, z: -0.004 }, { y: 0.115, rx: 0.004, rz: 0.004, z: -0.004 }], { n: 10, col: hc, w, xf });
      b.loft([{ y: 0.002, rx: 0.033, rz: 0.008, z: 0.018 }, { y: 0.02, rx: 0.033, rz: 0.008, z: 0.0175 }, { y: 0.05, rx: 0.023, rz: 0.007, z: 0.013 }, { y: 0.086, rx: 0.005, rz: 0.004, z: 0.006 }], { n: 8, col: C('#ffb3d4'), w, xf, ow: 0 });
    }
  }
  if (a === 'backpack') {
    const Q = C(look.pack || '#ff7a3d'), D = mixC(Q, C('#2a1040'), 0.4), z = -0.175;
    b.loft([{ y: 0.9, rx: 0.1, rz: 0.045 }, { y: 0.915, rx: 0.118, rz: 0.062 }, { y: 1.12, rx: 0.12, rz: 0.066 }, { y: 1.2, rx: 0.105, rz: 0.058 }, { y: 1.228, rx: 0.075, rz: 0.038 }], { n: 16, p: 3.2, col: Q, w: B.chest, xf: new THREE.Matrix4().makeTranslation(0, 0, z) });
    b.loft([{ y: 0.93, rx: 0.075, rz: 0.03 }, { y: 0.94, rx: 0.085, rz: 0.036 }, { y: 1.03, rx: 0.085, rz: 0.036 }, { y: 1.045, rx: 0.076, rz: 0.03 }], { n: 14, p: 3.2, col: D, w: B.chest, xf: new THREE.Matrix4().makeTranslation(0, 0, z - 0.05) });
    b.box([0, 1.05, z - 0.084], [0.05, 0.016, 0.01], { col: X, w: B.chest, ow: 0.5 }); b.box([0, 1.14, z - 0.067], [0.16, 0.012, 0.01], { col: X, w: B.chest, ow: 0.4 });
    for (const s of [1, -1]) b.tube([[s * 0.085, 1.2, -0.13], [s * 0.096, 1.27, -0.03], [s * 0.098, 1.225, 0.082], [s * 0.11, 1.1, 0.122], [s * 0.135, 0.98, 0.09], [s * 0.145, 0.93, -0.06], [s * 0.11, 0.93, -0.14]], () => [0.016, 0.006], { col: D, w: (p) => [[p.y < 1.0 ? B.spine : B.chest, 1]], seg: 16, n: 6, up: [s, 0.2, 0] });
  }
  return lens;
}
