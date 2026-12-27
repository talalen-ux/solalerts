// Boots the office and ties the parts together: world, characters, HUD, controls and the feed.
import * as THREE from 'three';
import { DESKS, SEAT_Z, TRADERS, toWorld } from './layout.js';
import { createWorld } from './world.js';
import { createCharacter, PLAYER_LOOK } from './characters.js';
import { createHud } from './hud.js';
import { createControls } from './controls.js';
import { createFeed } from './feed.js';
import { createEffects, createDirector } from './effects.js';

const canvas = document.getElementById('game');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const indexOf = (who) => (typeof who === 'number' ? who : TRADERS.findIndex((t) => t.id === (who?.id ?? who)));
const money = (n) => `${n < 0 ? '-' : '+'}$${Math.abs(n) >= 10_000 ? `${(Math.abs(n) / 1000).toFixed(1)}K` : Math.round(Math.abs(n)).toLocaleString('en-US')}`;

let controls = null, feed = null;
const views = new Array(TRADERS.length).fill(null);

const hud = createHud(document.getElementById('hud'), {
  onTalk: (who) => { const i = who == null ? -1 : indexOf(who); controls?.talk(i < 0 ? controls.near : i); },
  onLeave: () => controls?.leave(),
  onJump: (who) => controls?.goTo(indexOf(who)),
  onSpeed: (n) => feed?.setSpeed(n),
  onPlay: () => controls?.begin(),
});

function fail(message, error) {
  console.warn(message, error);
  hud.loading(null);
  const p = document.createElement('p');
  p.setAttribute('role', 'alert'); p.textContent = message;
  p.style.cssText = 'position:fixed;left:50%;top:40%;transform:translate(-50%,-50%);z-index:99;max-width:80vw;margin:0;padding:16px 22px;border-radius:14px;background:#1a1446;color:#fff;font:600 17px system-ui,sans-serif;text-align:center';
  document.body.append(p);
}
const breathe = () => new Promise((r) => setTimeout(r, 0));    // lets the loading bar paint

async function boot() {
  hud.loading(5);
  await breathe();
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); } catch (e) { fail('This browser cannot show 3D graphics (WebGL is off).', e); return; }
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
  hud.loading(20); await breathe();
  const world = createWorld(scene);
  hud.loading(50); await breathe();

  const heads = [], tops = [];
  const crew = [];
  for (const [i, t] of TRADERS.entries()) {
    const ch = createCharacter(t.look, { seated: true }), p = toWorld(DESKS[i], 0, SEAT_Z);
    ch.group.position.set(p.x, 0, p.z); ch.group.rotation.y = DESKS[i].ry;
    scene.add(ch.group); crew.push(ch);
    heads.push(new THREE.Vector3(p.x, ch.headY ?? 1.25, p.z));
    tops.push((ch.topY ?? heads[i].y + 0.35) + 0.2);
    if (i % 2) { hud.loading(50 + i * 4); await breathe(); }
  }
  const me = createCharacter(PLAYER_LOOK);
  scene.add(me.group);

  const effects = createEffects(scene, { reduced });

  // ---- tap on a trader: nearest hit on a simple capsule (sphere pair), cheaper and kinder than exact triangles
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), centre = new THREE.Vector3();
  function pick(px, py) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((px - r.left) / r.width) * 2 - 1, -((py - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    let best = -1, bestD = Infinity;
    heads.forEach((h, i) => {
      for (const y of [h.y, h.y - 0.45]) {
        centre.set(h.x, y, h.z);
        const d = centre.distanceTo(camera.position);
        if (ray.ray.distanceToPoint(centre) < 0.42 + d * 0.012 && ray.ray.direction.dot(centre.clone().sub(camera.position)) > 0 && d < bestD) { best = i; bestD = d; }
      }
    });
    return best;
  }

  // ---- talk panel: keep the face in the part of the screen the panel leaves free
  function measurePanel() {
    const { right = 0, bottom = 0 } = hud.insets?.() || {};
    controls.talkOffset.x = Math.min(0.35, right / innerWidth / 2);
    controls.talkOffset.y = Math.min(0.35, bottom / innerHeight / 2);
  }

  const viewOf = (i) => views[i] || { ...TRADERS[i], cash: 0, equity: 0, pnl: 0, pnlPct: 0, wins: 0, losses: 0, rank: 0, mood: 'flat', open: [], recent: [], lastEvent: null };
  const greeted = new Array(TRADERS.length).fill(-1e9);
  let time = 0;
  function greet(i) { if (time - greeted[i] > 25) { greeted[i] = time; crew[i].setAction('wave'); } }
  controls = createControls({
    dom: canvas, colliders: world.colliders || [], reduced, pick,
    headY: (i) => heads[i].y,
    onNear: (i) => { hud.nearby(i < 0 ? null : viewOf(i)); if (i >= 0) greet(i); },
    onTalk: (i) => { hud.openTrader(viewOf(i)); measurePanel(); setTimeout(measurePanel, 450); greeted[i] = -1e9; greet(i); crew[i].say?.(TRADERS[i].bio); },
    onLeave: () => hud.closeTrader(),
    onScroll: (dir) => document.querySelector('#hud .card .scroll')?.scrollBy({ top: dir * 70, behavior: reduced ? 'auto' : 'smooth' }),
  });

  // ---- trades -> acting, floating text, coins
  const spot = new THREE.Vector3();
  const director = createDirector((i, s) => {
    crew[i].setAction(s.kind);
    const talking = controls.mode === 'talk';
    if (talking && controls.desk !== i) return;                     // nothing may float across the face you talk to
    spot.copy(heads[i]); spot.y = talking ? heads[i].y + 0.12 : tops[i];
    if (talking) { const p = toWorld(DESKS[i], 0.45, SEAT_Z); spot.x = p.x; spot.z = p.z; }
    const size = talking ? 0.42 : s.big ? 1.35 : 1;
    if (s.kind === 'buy') effects.text(spot, (s.label || `BUY ${s.symbol}`).slice(0, 16), '#8fe9ff', size * 0.8);
    else {
      effects.text(spot, s.wiped ? `LIQUIDATED ${money(s.usd)}` : money(s.usd), s.kind === 'win' ? '#7dff6b' : '#ff7b8f', size);
      if (s.kind === 'win') { spot.y -= 0.2; effects.burst(spot, s.big ? 30 : 14); }
    }
  });

  // ---- size and sharpness
  const cap = Math.min(devicePixelRatio || 1, 2);
  let ratio = cap;
  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setPixelRatio(ratio); renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.fov = w < h ? 64 : 50; camera.updateProjectionMatrix();
    // The start screen's text is on the left (wide) or fills the lower part (tall): the hero stands clear of it.
    controls.introOffset.x = w > h ? -0.22 : 0; controls.introOffset.y = w > h ? 0 : 0.2;
    if (controls.mode === 'talk') measurePanel();
  }
  canvas.style.width = '100%'; canvas.style.height = '100%'; canvas.style.display = 'block';
  addEventListener('resize', resize); resize();

  // Slow frames: draw fewer pixels. If that does not help, pixels are not the problem, so give them back and stop.
  const perf = { frames: 0, sum: 0, skip: 90, before: 0, done: false, avg: 0 };
  function watchSpeed(dt) {
    if (perf.done || dt > 0.25) return;
    if (perf.skip > 0) { perf.skip--; return; }
    perf.sum += dt;
    if (++perf.frames < 50) return;
    const avg = perf.avg = perf.sum / perf.frames; perf.sum = perf.frames = 0;
    if (perf.before && avg > perf.before * 0.92) { ratio = Math.min(cap, ratio + 0.25); perf.done = true; resize(); return; }
    perf.before = 0;
    if (avg > 1 / 45 && ratio > 0.75) { perf.before = avg; ratio = Math.max(0.75, ratio - 0.25); perf.skip = 20; resize(); }
  }

  // Outlines on far-away traders are under a pixel wide: skip them (about 9K triangles each).
  const lines = crew.map((ch) => ch.group.getObjectByName('outline'));

  // A replacement took the desk (or the replay jumped back): swap the character and everything with a name on it.
  const seated = new Array(TRADERS.length).fill(1);
  function reseat(i, t) {
    seated[i] = t.gen;
    Object.assign(TRADERS[i], { name: t.name, role: t.role, bio: t.bio, style: t.style, look: t.look });
    crew[i].dispose();
    const ch = crew[i] = createCharacter(t.look, { seated: true }), p = toWorld(DESKS[i], 0, SEAT_Z);
    ch.group.position.set(p.x, 0, p.z); ch.group.rotation.y = DESKS[i].ry;
    scene.add(ch.group);
    heads[i].y = ch.headY ?? 1.25; tops[i] = (ch.topY ?? heads[i].y + 0.35) + 0.2;
    lines[i] = ch.group.getObjectByName('outline'); watching[i] = false; greeted[i] = -1e9;
    world.reseat(i);
  }

  // ---- frame
  const look = new THREE.Vector3(), eye = new THREE.Vector3(), watching = new Array(TRADERS.length).fill(false);
  let raf = 0, last = 0, action = 'idle';
  function draw() {
    const c = controls.cam;
    lines.forEach((l, i) => { if (l) l.visible = Math.hypot(c.x - heads[i].x, c.z - heads[i].z) < 11; });
    camera.position.set(c.x, c.y, c.z); look.set(c.tx, c.ty, c.tz); camera.lookAt(look);
    if (Math.abs(c.ox) + Math.abs(c.oy) > 0.001) camera.setViewOffset(innerWidth, innerHeight, c.ox * innerWidth, c.oy * innerHeight, innerWidth, innerHeight);
    else if (camera.view?.enabled) camera.clearViewOffset();
    renderer.render(scene, camera);
  }
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const real = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    const dt = Math.max(0, Math.min(real, 0.1));
    time += dt;
    controls.update(dt);
    if (controls.action !== action || action !== 'idle') { action = controls.action; me.setAction(action, { rate: controls.stride }); }
    me.group.position.set(controls.x, controls.y, controls.z); me.group.rotation.y = controls.yaw;
    const cam = controls.cam;
    me.group.visible = Math.hypot(cam.x - controls.x, cam.y - controls.y - 1.2, cam.z - controls.z) > 0.95 && !controls.isTalkSettled();
    me.update(dt, time);
    crew.forEach((ch, i) => {
      const d = Math.hypot(controls.x - heads[i].x, controls.z - heads[i].z);
      const talking = controls.mode === 'talk' && controls.desk === i;
      const on = talking || (controls.mode === 'walk' && d < (watching[i] ? 5 : 4.4));
      if (on) ch.lookAt?.(talking ? eye.set(cam.x, cam.y, cam.z) : eye.set(controls.x, controls.y + 1.45, controls.z));
      else if (watching[i]) ch.lookAt?.(null);
      watching[i] = on;
      ch.update(dt, time);
    });
    director.update(dt); effects.update(dt); world.update(dt, time);
    draw();
    watchSpeed(real);
  }
  const play = () => { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } };
  const pause = () => { cancelAnimationFrame(raf); raf = 0; };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause(); else { director.clear(); effects.clear(); perf.skip = 60; perf.sum = perf.frames = 0; play(); }
  });

  // ---- feed
  let ready = false;
  feed = createFeed();
  const feeding = feed.start({
    onStatus: (s) => hud.setStatus(s),
    onEvent: (e) => { const i = indexOf(e.traderId); if (i < 0) return; if (e.type === 'buy' || e.type === 'sell') director.push(i, e); hud.event(e); },
    onRestart: () => { director.clear(); effects.clear(); },
    onSnapshot: (s) => {
      for (const t of s.traders) { const i = indexOf(t.id); if (i >= 0) { if (t.look && t.gen !== seated[i]) reseat(i, t); views[i] = t; world.setDesk(i, t); crew[i].setMood?.(t.mood); } }
      world.setFeed(s.alerts || []);
      hud.setSnapshot(s);
      ready = true;
    },
  }).catch((e) => fail('Could not load the alerts. Reload the page to try again.', e));

  hud.loading(88); await breathe();
  controls.update(0); me.update(0, 0);
  await Promise.race([feeding, new Promise((r) => setTimeout(r, 7000))]);
  try { await renderer.compileAsync(scene, camera); } catch { /* compiled on first draw instead */ }
  draw();
  hud.loading(100); await breathe(); hud.loading(null);
  if (hud.started !== false) controls.begin(); else me.setAction('wave');
  if (!document.hidden) play();

  window.__office = {
    player: controls,
    goTo: (i) => controls.goTo(i),
    talk: (i) => controls.talk(i),
    leave: () => controls.leave(),
    get state() { return { mode: controls.mode, desk: controls.desk, near: controls.near, hopping: controls.hopping, ready, status: feed.status, ratio, frameMs: perf.avg * 1000, waiting: director.waiting, triangles: renderer.info.render.triangles, calls: renderer.info.render.calls }; },
    camera, scene, renderer, feed, effects,
  };
}
boot().catch((e) => fail('The office could not open. Reload the page to try again.', e));
