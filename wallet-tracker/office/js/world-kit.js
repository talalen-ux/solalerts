// Small geometry toolkit for the world: collects coloured shapes and merges them so a whole
// room of props costs one draw call per material.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const _c = new THREE.Color();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();

/** Position + rotation (+ scale) as a matrix. */
export function mat(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    _q.setFromEuler(_e.set(rx, ry, rz)).clone(),
    new THREE.Vector3(sx, sy, sz),
  );
}

/** Repeatable random numbers, so the skyline looks the same on every visit. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rounded rectangle outline, centred on cx, cy. */
export function roundRect(w, h, r, cx = 0, cy = 0, Type = THREE.Shape) {
  const s = new Type();
  const x = cx - w / 2, y = cy - h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** Collects geometry for one material. */
export class Kit {
  /** coarse: for far-away things that need fewer sides. */
  constructor({ uv = false, coarse = false } = {}) { this.uv = uv; this.coarse = coarse; this.list = []; }

  /** Takes ownership of geo. color may be a colour or a function (x, y, z) -> colour in local space. */
  add(geo, color, ...matrices) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && !(this.uv && name === 'uv')) g.deleteAttribute(name);
    }
    g.clearGroups();
    const pos = g.attributes.position, n = pos.count;
    const col = new Float32Array(n * 3);
    const fn = typeof color === 'function' ? color : null;
    if (!fn) _c.set(color);
    for (let i = 0; i < n; i++) {
      if (fn) _c.set(fn(pos.getX(i), pos.getY(i), pos.getZ(i)));
      col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    for (const m of matrices) if (m) g.applyMatrix4(m);
    this.list.push(g);
    return g;
  }

  mesh(material, { cast = false, receive = false } = {}) {
    const g = mergeGeometries(this.list, false);
    for (const x of this.list) x.dispose();
    this.list = [];
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.castShadow = cast; m.receiveShadow = receive;
    m.matrixAutoUpdate = false;
    return m;
  }

  /** Drawing helpers bound to a parent matrix. Trailing args are x, y, z, rx, ry, rz. */
  pen(base = null) {
    const kit = this;
    // Small shapes get fewer sides: nobody can count them.
    const sides = r => (kit.coarse ? 9 : r < 0.03 ? 6 : r < 0.09 ? 8 : r < 0.3 ? 12 : r < 0.7 ? 20 : 30);
    return {
      box: (w, h, d, r, color, ...t) => kit.add(new RoundedBoxGeometry(w, h, d, r > 0.11 && !kit.coarse ? 2 : 1, Math.min(r, w / 2.01, h / 2.01, d / 2.01)), color, mat(...t), base),
      cyl: (top, bottom, h, color, ...t) => kit.add(new THREE.CylinderGeometry(top, bottom, h, sides(Math.max(top, bottom))), color, mat(...t), base),
      prism: (top, bottom, h, sides, color, ...t) => kit.add(new THREE.CylinderGeometry(top, bottom, h, sides), color, mat(...t), base),
      ball: (r, color, ...t) => kit.add(new THREE.SphereGeometry(r, sides(r), Math.ceil(sides(r) * 0.6)), color, mat(...t), base),
      ring: (r, tube, color, ...t) => kit.add(new THREE.TorusGeometry(r, tube, 6, Math.round(sides(r) * 1.2)), color, mat(...t), base),
      lathe: (pts, color, ...t) => kit.add(new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1])), kit.coarse ? 14 : 20), color, mat(...t), base),
      quad: (w, h, color, ...t) => kit.add(new THREE.PlaneGeometry(w, h), color, mat(...t), base),
      slab: (shape, depth, bevel, color, ...t) => kit.add(new THREE.ExtrudeGeometry(shape, {
        depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 5,
      }), color, mat(...t), base),
      flat: (shape, color, ...t) => kit.add(new THREE.ShapeGeometry(shape, 6), color, mat(...t), base),
      geo: (g, color, ...t) => kit.add(g, color, mat(...t), base),
    };
  }
}

/** Banded shading ramp shared by every toon surface in the room. */
export function toonRamp(levels = [150, 205, 255]) {
  const t = new THREE.DataTexture(new Uint8Array(levels.flatMap(v => [v, v, v, 255])), levels.length, 1, THREE.RGBAFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

/** Dark cartoon outline: the same geometry pushed outwards and drawn inside out. */
export function outlineOf(mesh, width = 0.012, color = '#1d1440') {
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', `vec3 transformed = position + normal * ${width.toFixed(4)};`);
  };
  // Average the normals at each corner first, or the outline tears open along hard edges.
  const pos = mesh.geometry.attributes.position, nor = mesh.geometry.attributes.normal, sums = new Map(), keys = [];
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`;
    let v = sums.get(k);
    if (!v) sums.set(k, v = new THREE.Vector3());
    v.x += nor.getX(i); v.y += nor.getY(i); v.z += nor.getZ(i);
    keys.push(v);
  }
  for (const v of sums.values()) v.normalize();
  const n = new Float32Array(pos.count * 3);
  keys.forEach((v, i) => v.toArray(n, i * 3));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', pos.clone()); g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  const o = new THREE.Mesh(mergeVertices(g, 1e-3), m);
  o.matrixAutoUpdate = false;
  return o;
}

export function canvasTexture(w, h, { repeat = false, aniso = 8 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = aniso;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return { canvas, ctx: canvas.getContext('2d'), texture, w, h };
}
