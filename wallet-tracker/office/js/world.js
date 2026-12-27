// The trading floor: room, light, desks, props, holo boards and the big wall screen.
import * as THREE from 'three';
import { ROOM, DESKS, TRADERS, SEAT_Z, toWorld } from './layout.js';
import { Kit, mat, roundRect, toonRamp, outlineOf, canvasTexture } from './world-kit.js';
import { createOutside } from './world-outside.js';
import * as P from './world-props.js';
import * as D from './world-draw.js';

const HW = ROOM.w / 2, HD = ROOM.d / 2, H = ROOM.h;
const WALL = '#dcd8ff', TRIM = '#ffffff', LOW = '#6b52e8', DARK = '#2c2366';
const OUT = HD - 15; // the props below are placed for a 30 m room; this moves them out to the ends of a longer one
const SCREEN = { w: 14, h: 5.25, y: 3.72, z: -HD + .3 };

export function createWorld(scene) {
  const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const root = new THREE.Group();
  root.name = 'world';
  scene.add(root);
  scene.background = new THREE.Color('#8fc4ff');
  scene.fog = new THREE.Fog('#bccdff', 32, 165);

  const ramp = toonRamp();
  const toon = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: ramp });
  lights(root);
  const outside = createOutside(toon);
  root.add(outside.group);

  // solid: props with shadow and outline. fine: small bits with neither. shell: walls. floor: rugs. glow: unlit strips. halo: soft light pools.
  const kits = { solid: new Kit(), fine: new Kit(), shell: new Kit(), floor: new Kit(), glow: new Kit(), halo: new Kit({ uv: true }), glass: new Kit({ uv: true }) };
  shell(kits);
  const colliders = [];
  DESKS.forEach((d, i) => {
    const base = mat(d.x, 0, d.z, 0, d.ry, 0);
    P.desk(kits, base, TRADERS[i], i);
    colliders.push({ x: d.x, z: d.z, hw: 1.2, hd: .54, ry: d.ry });
    colliders.push({ ...toWorld(d, 0, SEAT_Z), r: .5 }, { ...toWorld(d, 0, P.BOARD_Z), r: .36 });
    // Ring lamp over the desk.
    const k = kits.fine.pen(), g = kits.glow.pen(), a = TRADERS[i].look.accent;
    g.ring(1.0, .055, a, d.x, 5.35, d.z, Math.PI / 2);
    k.ring(1.0, .07, '#ffffff', d.x, 5.45, d.z, Math.PI / 2);
    for (let q = 0; q < 3; q++) k.cyl(.012, .012, 1.6, '#ffffff', d.x + Math.cos(q * 2.09) * 1, 6.2, d.z + Math.sin(q * 2.09) * 1);
  });
  props(kits, colliders);

  const floorTex = canvasTexture(1664, (ROOM.d + 2) * 64);
  D.drawFloor(floorTex, ROOM.d + 2);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.w, ROOM.d + 2), new THREE.MeshToonMaterial({ map: floorTex.texture, gradientMap: ramp }));
  floor.rotation.x = -Math.PI / 2; floor.position.z = 1; floor.receiveShadow = true;
  root.add(floor);

  const solid = kits.solid.mesh(toon, { cast: true, receive: true });
  root.add(solid, outlineOf(solid), kits.fine.mesh(toon, { receive: true }));
  root.add(kits.shell.mesh(toon, { receive: true }), kits.floor.mesh(toon, { receive: true }));
  root.add(kits.glow.mesh(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: false })));
  root.add(kits.halo.mesh(new THREE.MeshBasicMaterial({ vertexColors: true, map: softDot(), transparent: true, opacity: .5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false })));
  root.add(kits.glass.mesh(new THREE.MeshBasicMaterial({ vertexColors: true, map: streaks(), transparent: true, opacity: .5, depthWrite: false, fog: false, side: THREE.DoubleSide })));
  const globe = new THREE.Mesh(new THREE.SphereGeometry(1.16, 28, 18), glassBall());
  globe.position.set(-10.3, 2.68, -12.2 - OUT);
  root.add(globe);

  // ---- screens
  const boards = TRADERS.map((t, i) => holoBoard(root, DESKS[i], t));
  const monitors = monitorAtlas(root);
  const drawPlates = plates(root);
  sign(root);
  const wall = wallScreen(root);
  const crown = makeCrown(toon);
  crown.visible = false;
  root.add(crown);
  const spark = sparkles();
  root.add(spark);

  const views = new Array(TRADERS.length).fill(null);
  let alerts = [], wallKey = '', tickerKey = '', wallDirty = true, tickerDirty = true, leader = -1;
  let wait = 0, turn = 0, wallWait = 0;
  const redrawAll = () => { boards.forEach(b => { b.dirty = true; }); monitors.dirty.fill(true); wallDirty = tickerDirty = true; };
  // Web fonts arrive late; draw once with a fallback, then again when they are ready.
  document.fonts?.load(D.font(40), 'ABC123$').then(redrawAll, () => {});

  function drawBoard(i) { D.drawBoard(boards[i].tex, TRADERS[i], views[i]); boards[i].tex.texture.needsUpdate = true; boards[i].dirty = false; }
  function drawWall() { D.drawWall(wall.main, alerts, views); wall.main.texture.needsUpdate = true; wallDirty = false; }
  function drawTicker() { D.drawTicker(wall.ticker, alerts); wall.ticker.texture.needsUpdate = true; tickerDirty = false; }
  boards.forEach((_, i) => { drawBoard(i); monitors.draw(i, null); });
  drawWall(); drawTicker();

  return {
    colliders,

    /** Somebody new has the desk: TRADERS[i] has changed. */
    reseat(i) { drawPlates(); boards[i].dirty = monitors.dirty[i] = wallDirty = true; },

    setDesk(i, view) {
      if (!view || !boards[i]) return;
      views[i] = view;
      const b = boards[i], k = D.boardKey(view), m = D.monitorKey(view);
      if (k !== b.key) { b.key = k; b.dirty = true; }
      if (m !== monitors.keys[i]) { monitors.keys[i] = m; monitors.dirty[i] = true; }
      if (+view.rank === 1) leader = i; else if (leader === i) leader = -1;
      const w = D.wallKey(alerts, views);
      if (w !== wallKey) { wallKey = w; wallDirty = true; }
    },

    setFeed(list) {
      alerts = D.newestFirst(list);
      const w = D.wallKey(alerts, views), t = alerts.slice(0, 8).map(a => a.id).join('|');
      if (w !== wallKey) { wallKey = w; wallDirty = true; }
      if (t !== tickerKey) { tickerKey = t; tickerDirty = true; }
    },

    update(dt, t) {
      // At most one canvas upload per tick, so a busy market never costs a frame.
      wait -= dt; wallWait -= dt;
      if (wait <= 0) {
        if (wallDirty && wallWait <= 0) { drawWall(); wallWait = .6; wait = .06; }
        else if (tickerDirty) { drawTicker(); wait = .06; }
        else for (let n = 0; n < boards.length; n++) {
          turn = (turn + 1) % boards.length;
          if (boards[turn].dirty) { drawBoard(turn); wait = .06; break; }
          if (monitors.dirty[turn]) { monitors.draw(turn, views[turn]); wait = .06; break; }
        }
      }
      crown.visible = leader >= 0;
      if (leader >= 0) {
        const g = boards[leader].group.position;
        crown.position.set(g.x, 3.78 + (still ? 0 : Math.sin(t * 2) * .05), g.z);
        crown.rotation.y = still ? 0 : t * .9;
      }
      if (still) return;
      wall.ticker.texture.offset.x = (t * .022) % 1;
      for (let i = 0; i < boards.length; i++) boards[i].group.position.y = 2.78 + Math.sin(t * 1.1 + i * 1.7) * .035;
      spark.rotation.y = t * .012; spark.position.y = Math.sin(t * .3) * .25;
      outside.update(t);
    },
  };

  // ------------------------------------------------------------ builders that need the canvases
  function holoBoard(parent, d, trader) {
    const tex = canvasTexture(896, 480), group = new THREE.Group(), p = toWorld(d, 0, P.BOARD_Z);
    group.position.set(p.x, 2.78, p.z); group.rotation.set(.06, d.ry, 0, 'YXZ');
    const geo = new THREE.PlaneGeometry(2.6, 2.6 * 480 / 896);
    const front = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex.texture, transparent: true, toneMapped: false, fog: false }));
    front.renderOrder = 3;
    const back = new THREE.Mesh(new THREE.ShapeGeometry(roundRect(2.52, 1.32, .13)), new THREE.MeshBasicMaterial({ color: '#33268c', fog: false }));
    back.rotation.y = Math.PI; back.position.z = -.02;
    // Light cone from the projector to the board.
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(.95, .16, 1.85, 24, 1, true), beamMaterial(trader.look.accent));
    beam.position.y = -1.62; beam.scale.z = .2; beam.renderOrder = 2;
    group.add(front, back, beam);
    parent.add(group);
    return { tex, group, dirty: false, key: '' };
  }

  function monitorAtlas(parent) {
    // One cell per desk, in 2 columns; each cell holds the left and right screen of one desk.
    const W = 256, HH = 160, TH = Math.ceil(DESKS.length / 2) * HH, tex = canvasTexture(1024, TH), kit = new Kit({ uv: true });
    const cell = i => [(i % 2) * 512, Math.floor(i / 2) * HH];
    DESKS.forEach((d, i) => {
      const base = mat(d.x, 0, d.z, 0, d.ry, 0);
      for (const s of [-1, 1]) {
        const g = new THREE.PlaneGeometry(.575, .355), uv = g.attributes.uv, [cx, cy] = cell(i), x0 = cx + (s > 0 ? 0 : W);
        for (let k = 0; k < 4; k++) uv.setXY(k, (x0 + 2 + uv.getX(k) * (W - 4)) / 1024, 1 - (cy + 2 + (1 - uv.getY(k)) * (HH - 4)) / TH);
        kit.add(g, '#ffffff', mat(0, 0, -.004), P.monitorMatrix(s), base);
      }
    });
    parent.add(kit.mesh(new THREE.MeshBasicMaterial({ map: tex.texture, toneMapped: false })));
    const dirty = new Array(DESKS.length).fill(false);
    return {
      dirty, keys: new Array(DESKS.length).fill(''),
      draw(i, v) { const [x, y] = cell(i); D.drawMonitors(tex.ctx, x, y, W, HH, i, TRADERS[i], v); tex.texture.needsUpdate = true; dirty[i] = false; },
    };
  }

  function plates(parent) {
    const rows = Math.ceil(DESKS.length / 2), tex = canvasTexture(1024, rows * 144), kit = new Kit({ uv: true });
    const draw = () => { TRADERS.forEach((t, i) => D.drawPlate(tex.ctx, (i % 2) * 512, Math.floor(i / 2) * 144, 512, 144, t)); tex.texture.needsUpdate = true; };
    draw(); document.fonts?.load(D.font(40), 'ABC123$').then(draw, () => {});
    DESKS.forEach((d, i) => {
      const g = new THREE.PlaneGeometry(1.46, .41), uv = g.attributes.uv;
      for (let k = 0; k < 4; k++) uv.setXY(k, (i % 2 + uv.getX(k)) / 2, 1 - (Math.floor(i / 2) + 1 - uv.getY(k)) / rows);
      kit.add(g, '#ffffff', mat(0, .36, .415), mat(d.x, 0, d.z, 0, d.ry, 0));
    });
    parent.add(kit.mesh(new THREE.MeshBasicMaterial({ map: tex.texture, vertexColors: true, toneMapped: false })));
    return draw;
  }

  function sign(parent) {
    const tex = canvasTexture(1024, 256), draw = () => { D.drawSign(tex); tex.texture.needsUpdate = true; };
    draw(); document.fonts?.load(D.font(40), 'ABC123$').then(draw, () => {});
    // One-sided and turned inwards, like the entrance wall itself.
    const m = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5), new THREE.MeshBasicMaterial({ map: tex.texture, transparent: true, toneMapped: false, fog: false }));
    m.position.set(0, 5.85, HD - .06); m.rotation.y = Math.PI;
    parent.add(m);
  }

  function wallScreen(parent) {
    const main = canvasTexture(2048, 768), ticker = canvasTexture(2048, 96, { repeat: true });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, SCREEN.h), new THREE.MeshBasicMaterial({ map: main.texture, toneMapped: false, fog: false }));
    m.position.set(0, SCREEN.y, SCREEN.z);
    const s = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, .5), new THREE.MeshBasicMaterial({ map: ticker.texture, toneMapped: false, fog: false }));
    ticker.texture.repeat.x = SCREEN.w / (.5 * 2048 / 96);
    s.position.set(0, .74, SCREEN.z);
    parent.add(m, s);
    return { main, ticker };
  }
}

// ---------------------------------------------------------------- light
function lights(root) {
  root.add(new THREE.HemisphereLight('#f4f2ff', '#a98cf5', 1.9));
  // Sun from above the entrance: it falls on faces, because every trader looks that way.
  const sun = new THREE.DirectionalLight('#fff1d6', 2.0);
  sun.position.set(4.6, 22, 19.5); sun.target.position.set(0, 0, -1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14.5, right: 14.5, top: 20, bottom: -18, near: 2, far: 56 });
  sun.shadow.bias = -.0012; sun.shadow.normalBias = .05; sun.shadow.radius = 3;
  // Cool rim from behind.
  const rim = new THREE.DirectionalLight('#8ab4ff', .9);
  rim.position.set(-4, 8, -14);
  root.add(sun, sun.target, rim);
}

// ---------------------------------------------------------------- walls, windows, ceiling
function shell(kits) {
  const s = kits.shell.pen(), g = kits.glow.pen(), solid = kits.solid.pen(), glass = kits.glass.pen();
  const T = .35;
  /** A wall with rounded window holes, built in its own flat frame and then placed by m. */
  const wall = (w, holes, m, colorFn) => {
    const shape = new THREE.Shape(); shape.moveTo(-w / 2, 0); shape.lineTo(w / 2, 0); shape.lineTo(w / 2, H); shape.lineTo(-w / 2, H); shape.closePath();
    for (const [x, y, ww, hh] of holes) shape.holes.push(roundRect(ww, hh, .7, x, y, THREE.Path));
    kits.shell.add(new THREE.ExtrudeGeometry(shape, { depth: T, bevelEnabled: false, curveSegments: 8 }), colorFn, mat(0, 0, -T), m);
    for (const [x, y, ww, hh] of holes) {
      const ring = roundRect(ww + .3, hh + .3, .8, x, y); ring.holes.push(roundRect(ww - .08, hh - .08, .68, x, y, THREE.Path));
      kits.shell.add(new THREE.ExtrudeGeometry(ring, { depth: .14, bevelEnabled: true, bevelSize: .04, bevelThickness: .04, bevelSegments: 2, curveSegments: 8 }), TRIM, m);
      const p = kits.shell.pen(m);
      p.box(.12, hh, .12, .04, TRIM, x, y, -.05); p.box(ww, .12, .12, .04, TRIM, x, y + hh * .22, -.05);
      kits.glass.pen(m).quad(ww, hh, '#ffffff', x, y, -.12);
    }
  };
  const paint = WALL;
  const sideHoles = [-16, -9.6, -3.2, 3.2, 9.6, 16].map(x => [x, 3.45, 4.9, 4.7]);
  wall(ROOM.d, sideHoles, mat(-HW, 0, 0, 0, Math.PI / 2, 0), paint);
  wall(ROOM.d, sideHoles, mat(HW, 0, 0, 0, -Math.PI / 2, 0), paint);
  wall(ROOM.w, [[-10.25, 3.45, 4.6, 4.7], [10.25, 3.45, 4.6, 4.7]], mat(0, 0, -HD), paint);
  // Entrance wall is one-sided, so a camera standing outside still sees in.
  const f = new THREE.Shape(); f.moveTo(-HW, 0); f.lineTo(HW, 0); f.lineTo(HW, H); f.lineTo(-HW, H); f.closePath();
  const front = [[0, 2.45, 5.2, 4.9], [-8, 3.45, 7, 4.7], [8, 3.45, 7, 4.7]];
  for (const [x, y, w, h] of front) f.holes.push(roundRect(w, h, .7, x, y, THREE.Path));
  s.flat(f, paint, 0, 0, HD, 0, Math.PI, 0);
  for (const [x, y, w, h] of front) { const r = roundRect(w + .4, h + .4, .85, x, y); r.holes.push(roundRect(w, h, .7, x, y, THREE.Path)); s.flat(r, x ? TRIM : '#ffd23f', 0, 0, HD - .02, 0, Math.PI, 0); }

  // Skirting and light strips on three walls.
  for (const sx of [-1, 1]) {
    s.box(.18, .85, ROOM.d, .06, LOW, sx * (HW - .06), .42, 0);
    g.box(.05, .07, ROOM.d - .2, .02, sx < 0 ? '#35e4ff' : '#ff5fd0', sx * (HW - .17), .9, 0);
    g.box(.08, .1, ROOM.d - .2, .03, sx < 0 ? '#ff5fd0' : '#35e4ff', sx * (HW - .1), 6.35, 0);
    s.box(5.6, .85, .18, .06, LOW, sx * 10.2, .42, -HD + .06); g.box(5.4, .07, .05, .02, '#ffd23f', sx * 10.2, .9, -HD + .17);
  }
  for (const sx of [-1, 1]) { s.quad(10.2, .85, LOW, sx * 7.9, .42, HD - .03, 0, Math.PI); g.quad(10.2, .07, '#ffd23f', sx * 7.9, .9, HD - .04, 0, Math.PI); }
  // Wall screen frame.
  solid.box(SCREEN.w + .5, 6.45, .24, .1, DARK, 0, 3.42, -HD + .12);
  for (const sx of [-1, 1]) g.box(.09, 6.1, .09, .03, '#35e4ff', sx * (SCREEN.w / 2 + .14), 3.42, -HD + .28);
  g.box(SCREEN.w + .2, .09, .09, .03, '#ff5fd0', 0, 6.47, -HD + .28); g.box(SCREEN.w + .2, .07, .09, .03, '#ffd23f', 0, 1.04, -HD + .28);

  // Ceiling: two solid wings and an open skylight over the aisle.
  for (const sx of [-1, 1]) {
    s.box(9.1, .3, ROOM.d, .08, '#c3b8ff', sx * 8.5, H + .1, 0);
    s.box(.5, .55, ROOM.d, .15, TRIM, sx * 3.85, H - .02, 0);
    g.box(.1, .06, ROOM.d - .4, .02, '#fff6d6', sx * 3.85, H - .31, 0);
    for (let z = -18; z <= 18; z += 6) s.box(9, .22, .3, .08, '#ddd6ff', sx * 8.4, H - .1, z);
  }
  for (let z = -HD; z <= HD; z += 5) s.box(7.6, .28, .28, .1, TRIM, 0, H + .06, z);
  glass.quad(7.2, ROOM.d, '#ffffff', 0, H + .05, 0, Math.PI / 2);
  // Glow lines beside the aisle.
  for (const sx of [-1, 1]) { g.box(.07, .03, ROOM.d - 3, .012, '#7dfcff', sx * 2.62, .012, 1.2); kits.halo.pen().quad(1.6, ROOM.d, '#5fdcff', sx * 2.62, .02, 1.2, -Math.PI / 2); }
  // Low stage under the screen.
  solid.box(12, .24, 1.3, .1, '#5a4fd0', 0, .1, -HD + 1); g.box(11.6, .04, .04, .015, '#ff5fd0', 0, .16, -HD + 1.67);
}

// ---------------------------------------------------------------- everything you can bump into
function props(kits, col) {
  const box = (x, z, hw, hd, ry = 0) => col.push({ x, z, hw, hd, ry }), dot = (x, z, r) => col.push({ x, z, r });
  box(0, -HD + 1, 6, .65);
  const B = -OUT, F = OUT;
  P.capsuleMachine(kits, -10.3, B - 12.2, .55); dot(-10.3, B - 12.2, 1.15);
  P.rocket(kits, 10.3, B - 12.2); dot(10.3, B - 12.2, 1.45);
  P.crate(kits, -6.9, B - 12.4, 1, .5, '#7b5cff', { open: true }); dot(-6.9, B - 12.4, .95);
  P.crate(kits, 6.9, B - 12.5, .95, -.5, '#19b8ff'); dot(6.9, B - 12.5, .9);
  P.crate(kits, 4.6, F + 13.3, .8, -2.7, '#ff5fa8'); dot(4.6, F + 13.3, .75);
  P.coffee(kits, 12.1, F + 11.8); box(12.1, F + 11.8, .5, 2.1); for (const z of [10.6, 11.8, 13]) dot(11.1, F + z, .26);
  P.lounge(kits, -9.2, F + 11.9); dot(-9.2, F + 11.9, .6);
  [[-10.9, 12.1, '#35c8ff', 1.4], [-9.1, 13.6, '#ffd23f', 3.1], [-7.6, 12.6, '#7b5cff', -2.1]].forEach(([x, z, c, t]) => { P.beanbag(kits, x, F + z, c, t); dot(x, F + z, .72); });
  const pots = ['#ff7eb6', '#35c8ff', '#ffd23f', '#7b5cff', '#ff8a4d'];
  [...[13, 6.4, 0, -6.4, -12.8].flatMap(z => [[-12.1, z, 1.2], [12.1, z, 1.2]]), [-3.5, F + 14.2, 1.1], [-12, F + 14.1, 1.2], [3.3, F + 14.3, .9]]
    .forEach(([x, z, s], i) => { P.plant(kits, x, z, s, pots[i % 5], i); dot(x, z, .45 * s); });
}

// ---------------------------------------------------------------- small textures and extras
function softDot() {
  const t = canvasTexture(128, 128), g = t.ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.5, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  t.ctx.fillStyle = g; t.ctx.fillRect(0, 0, 128, 128);
  return t.texture;
}
function streaks() {
  const t = canvasTexture(256, 256), c = t.ctx;
  c.fillStyle = 'rgba(190,225,255,.10)'; c.fillRect(0, 0, 256, 256);
  c.fillStyle = 'rgba(255,255,255,.34)';
  for (const [x, w] of [[30, 34], [78, 12], [170, 22]]) { c.beginPath(); c.moveTo(x, 256); c.lineTo(x + 90, 0); c.lineTo(x + 90 + w, 0); c.lineTo(x + w, 256); c.fill(); }
  return t.texture;
}
/** Clear in the middle, bright at the rim. */
function glassBall() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: 'varying vec3 n, v; void main(){ vec4 p = modelViewMatrix * vec4(position, 1.); n = normalMatrix * normal; v = -p.xyz; gl_Position = projectionMatrix * p; }',
    fragmentShader: `varying vec3 n, v; void main(){
      vec3 N = normalize(n); float f = 1. - max(dot(N, normalize(v)), 0.);
      float s = smoothstep(.955, .965, dot(N, normalize(vec3(-.45, .6, .65))));
      gl_FragColor = vec4(mix(vec3(.62, .88, 1.), vec3(1.), max(s, f)), .1 + .75 * smoothstep(.45, 1., f) + .8 * s);
    }`,
  });
}
function beamMaterial(color) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    uniforms: { c: { value: new THREE.Color(color) } },
    vertexShader: 'varying float v; void main(){ v = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform vec3 c; varying float v; void main(){ gl_FragColor = vec4(c, .20 * (1. - v) * (1. - v) + .03); }',
  });
}
function makeCrown(toon) {
  const k = new Kit(), p = k.pen();
  p.cyl(.2, .18, .09, '#ffc21f', 0, 0, 0);
  for (let i = 0; i < 5; i++) { const t = i * 1.2566; p.prism(0, .075, .19, 6, '#ffd23f', Math.sin(t) * .155, .12, Math.cos(t) * .155); p.ball(.034, ['#ff5fa8', '#35e4ff'][i % 2], Math.sin(t) * .155, .23, Math.cos(t) * .155); }
  const m = k.mesh(toon);
  m.matrixAutoUpdate = true;
  return m;
}
function sparkles() {
  const n = 90, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const t = i * 2.399, r = 11.5 * Math.sqrt((i + .5) / n); a[i * 3] = Math.cos(t) * r; a[i * 3 + 1] = 1 + (i * .737 % 1) * 5; a[i * 3 + 2] = Math.sin(t) * r; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ map: softDot(), color: '#fff4c4', size: .07, transparent: true, opacity: .75, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
}
