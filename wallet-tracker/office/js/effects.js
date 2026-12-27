// Floating money text and coin bursts. Everything is pooled: nothing is created while the game runs.
import * as THREE from 'three';

export function createEffects(scene, { reduced = false } = {}) {
  // ---- floating text
  const W = 512, H = 128;
  const texts = Array.from({ length: 12 }, () => {
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, depthTest: false, toneMapped: false, fog: false }));
    sprite.visible = false; sprite.renderOrder = 20; scene.add(sprite);
    return { canvas, g: canvas.getContext('2d'), map, sprite, t: 0, life: 0, x: 0, y: 0, z: 0, size: 1 };
  });
  function text(pos, str, color, size = 1) {
    const s = texts.find((q) => !q.life) || texts.reduce((a, b) => (a.t / a.life > b.t / b.life ? a : b));
    const { g } = s;
    g.clearRect(0, 0, W, H);
    let px = 104;
    const font = () => { g.font = `italic 1000 ${px}px "Sofia Sans Extra Condensed", "Arial Narrow", system-ui, sans-serif`; };
    font();
    const w = g.measureText(str).width;
    if (w > W - 40) { px = Math.floor(px * (W - 40) / w); font(); }
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.lineWidth = 18; g.strokeStyle = '#1a1446'; g.strokeText(str, W / 2, H / 2 + 4);
    g.fillStyle = color; g.fillText(str, W / 2, H / 2);
    s.map.needsUpdate = true;
    Object.assign(s, { t: 0, life: 1.9, x: pos.x, y: pos.y, z: pos.z, size });
    s.sprite.visible = true;
  }

  // ---- coins
  const N = 144;
  const geo = new THREE.CylinderGeometry(0.075, 0.075, 0.022, 14); geo.rotateX(Math.PI / 2);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: '#ffc928', emissive: '#b86a00', emissiveIntensity: 0.55, metalness: 0.3, roughness: 0.35 }), N);
  mesh.frustumCulled = false; mesh.visible = false; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(mesh);
  const coins = Array.from({ length: N }, () => ({ life: 0, t: 0 }));
  const dummy = new THREE.Object3D();
  dummy.scale.setScalar(0); dummy.updateMatrix();
  for (let i = 0; i < N; i++) mesh.setMatrixAt(i, dummy.matrix);
  let next = 0, live = 0;
  function burst(pos, count = 18) {
    if (reduced) return;
    for (let i = 0; i < count; i++) {
      const c = coins[next]; next = (next + 1) % N;
      const a = Math.random() * Math.PI * 2, v = 0.7 + Math.random() * 1.5;
      Object.assign(c, { t: 0, life: 1.3 + Math.random() * 0.5, x: pos.x, y: pos.y, z: pos.z, vx: Math.cos(a) * v, vy: 3 + Math.random() * 2.2, vz: Math.sin(a) * v, r: Math.random() * 6, s: 6 + Math.random() * 10 });
    }
  }

  function update(dt) {
    for (const s of texts) {
      if (!s.life) continue;
      s.t += dt;
      if (s.t >= s.life) { s.life = 0; s.sprite.visible = false; continue; }
      const k = s.t / s.life, pop = reduced ? 1 : k < 0.1 ? 0.5 + k * 6 : Math.max(1, 1.1 - (k - 0.1));
      s.sprite.position.set(s.x, s.y + (reduced ? 0 : 1 - (1 - k) ** 3) * 0.75, s.z);
      s.sprite.scale.set(1.9 * s.size * pop, 0.475 * s.size * pop, 1);
      s.sprite.material.opacity = k > 0.7 ? (1 - k) / 0.3 : 1;
    }
    const before = live; live = 0;
    for (let i = 0; i < N; i++) {
      const c = coins[i];
      if (!c.life) continue;
      c.t += dt;
      if (c.t >= c.life) { c.life = 0; dummy.scale.setScalar(0); } else {
        live++;
        c.vy -= 9.8 * dt; c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt;
        if (c.y < 0.08 && c.vy < 0) { c.y = 0.08; c.vy *= -0.42; c.vx *= 0.6; c.vz *= 0.6; }
        dummy.position.set(c.x, c.y, c.z); dummy.rotation.set(c.r + c.t * c.s, c.r * 2 + c.t * 3, 0);
        dummy.scale.setScalar(Math.min(1, (c.life - c.t) * 4));
      }
      dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.visible = live > 0;
    if (live || before) mesh.instanceMatrix.needsUpdate = true;
  }
  function clear() {
    for (const s of texts) { s.life = 0; s.sprite.visible = false; }
    for (const c of coins) if (c.life) c.t = c.life;
  }
  return { text, burst, update, clear };
}

/**
 * Turns the stream of trades into a show a person can follow: trades of one trader that arrive close together
 * are added up, each trader acts at most every `each` seconds and the whole room at most every `all` seconds.
 * show(i, { kind:'buy'|'win'|'lose', usd, symbol, big })
 */
export function createDirector(show, { each = 2.2, all = 0.35, stale = 6 } = {}) {
  const box = new Map(), ready = new Map();
  let t = 0, free = 0;
  return {
    push(i, e) {
      const b = box.get(i) || { at: t, pnl: 0, sells: 0, buys: 0, usd: 0, symbol: '', label: '', wiped: false };
      if (e.type === 'sell') { b.sells++; b.pnl += e.pnl || 0; } else { b.buys++; b.usd += e.usd || 0; }
      if (e.type === 'sell' || !b.sells) { b.symbol = e.symbol || ''; b.label = e.perp ? `${e.side > 0 ? 'LONG' : 'SHORT'} ${e.symbol} ${e.lev}x` : ''; }
      if (e.wiped) b.wiped = true;
      box.set(i, b);
    },
    update(dt) {
      t += dt;
      for (const [i, b] of box) if (t - b.at > stale) box.delete(i);
      if (t < free || !box.size) return;
      let pick = -1, best = -Infinity;
      for (const [i, b] of box) {
        if ((ready.get(i) ?? 0) > t) continue;
        const weight = (b.sells ? 1000 + Math.abs(b.pnl) : 0) + (t - b.at) * 100;    // results before buys, then the oldest
        if (weight > best) { best = weight; pick = i; }
      }
      if (pick < 0) return;
      const b = box.get(pick); box.delete(pick);
      ready.set(pick, t + each); free = t + all;
      show(pick, b.sells ? { kind: b.pnl >= 0 ? 'win' : 'lose', usd: b.pnl, symbol: b.symbol, big: b.pnl >= 200, wiped: b.wiped } : { kind: 'buy', usd: b.usd, symbol: b.symbol, label: b.label, big: false });
    },
    clear() { box.clear(); },
    get waiting() { return box.size; },
  };
}
