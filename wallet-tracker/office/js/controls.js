// Player movement, collisions, follow/talk camera and every kind of input. No THREE import, so node can test it.
import { ROOM, PLAYER, DESKS, SEAT_Z, VISIT_Z, toWorld } from './layout.js';

export const RUN = 1.65;          // shift multiplier
const ACCEL = 11;                 // 1/s, how fast velocity reaches the wanted velocity
const STOP = 14;                  // 1/s, a little snappier when letting go
const TURN = 13;                  // 1/s
const CAM_DIST = 5.4, CAM_PITCH = 0.3, FOCUS_Y = 1.35;
const WALL = 0.55;                // camera stays this far from walls
const NEAR_IN = 2.5, NEAR_OUT = 3.0;
const TAU = Math.PI * 2;

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const angleTo = (from, to) => { let d = (to - from) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
const ease = (k) => k * k * (3 - 2 * k);

/** Pushes a circle out of the walls and all colliders. Changes p in place and returns the contact normals. */
export function resolve(p, r, colliders, room = ROOM) {
  const normals = [];
  const lx = room.w / 2 - r, lz = room.d / 2 - r;
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    const push = (nx, nz, depth) => { p.x += nx * depth; p.z += nz * depth; normals.push([nx, nz]); if (depth > 1e-5) moved = true; };
    for (const c of colliders) {
      let dx = p.x - c.x, dz = p.z - c.z;
      if (c.r != null) {
        const min = c.r + r, d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2);
        if (d > 1e-6) push(dx / d, dz / d, min - d); else push(0, 1, min);
        continue;
      }
      const cos = Math.cos(c.ry || 0), sin = Math.sin(c.ry || 0);
      const x = dx * cos - dz * sin, z = dx * sin + dz * cos;      // world -> box space
      const ex = x - clamp(x, -c.hw, c.hw), ez = z - clamp(z, -c.hd, c.hd);
      const d2 = ex * ex + ez * ez;
      if (d2 >= r * r) continue;
      let nx, nz, depth;
      if (d2 > 1e-12) { const d = Math.sqrt(d2); nx = ex / d; nz = ez / d; depth = r - d; }
      else {                                                       // centre is inside the box: leave by the nearest side
        const px = c.hw - Math.abs(x), pz = c.hd - Math.abs(z);
        if (px < pz) { nx = x < 0 ? -1 : 1; nz = 0; depth = px + r; } else { nx = 0; nz = z < 0 ? -1 : 1; depth = pz + r; }
      }
      push(nx * cos + nz * sin, -nx * sin + nz * cos, depth);
    }
    if (p.x > lx) push(-1, 0, p.x - lx); else if (p.x < -lx) push(1, 0, -lx - p.x);
    if (p.z > lz) push(0, -1, p.z - lz); else if (p.z < -lz) push(0, 1, -lz - p.z);
    if (!moved) break;
  }
  return normals;
}

/** Moves the body {x,z,vx,vz} towards velocity (wx,wz). Exact in dt, so 30 and 144 fps walk the same path. */
export function stepBody(b, wx, wz, dt, colliders, r = PLAYER.radius, room = ROOM) {
  const n = Math.max(1, Math.ceil(dt * Math.max(Math.hypot(b.vx, b.vz), Math.hypot(wx, wz)) / (r * 0.4)));
  const h = dt / n, k = wx || wz ? ACCEL : STOP, e = Math.exp(-k * h), f = (1 - e) / k;
  for (let i = 0; i < n; i++) {
    b.x += wx * h + (b.vx - wx) * f; b.z += wz * h + (b.vz - wz) * f;
    b.vx = wx + (b.vx - wx) * e; b.vz = wz + (b.vz - wz) * e;
    for (const [nx, nz] of resolve(b, r, colliders, room)) {
      const into = b.vx * nx + b.vz * nz;
      if (into < 0) { b.vx -= into * nx; b.vz -= into * nz; }      // keep the sideways part: slide
    }
  }
  if (!wx && !wz && Math.hypot(b.vx, b.vz) < 0.02) b.vx = b.vz = 0;
}

/** Follows a target that moved p0 -> p1 during dt. Exact, so uneven frames do not make the picture shake. */
export function follow(c, p0, p1, k, dt) {
  if (dt <= 0) return c;
  const lag = (p1 - p0) / dt / k;
  return p1 - lag + (c - p0 + lag) * Math.exp(-k * dt);
}

/** Closest desk to the point, with hysteresis so the prompt does not flicker. -1 = none. */
export function nearestDesk(x, z, current = -1) {
  let best = -1, bestD = Infinity;
  DESKS.forEach((d, i) => {
    const p = toWorld(d, 0, 0.9), dist = Math.hypot(x - p.x, z - p.z) - (i === current ? 0.3 : 0);
    if (dist < bestD && dist < (i === current ? NEAR_OUT - 0.3 : NEAR_IN)) { best = i; bestD = dist; }
  });
  return best;
}

/** How far the camera may sit behind the focus point along (dx,dy,dz) before it meets a wall. */
export function cameraRoom(fx, fy, fz, dx, dy, dz, want, room = ROOM) {
  let t = want;
  const lim = (o, d, max) => { if (d > 1e-6) t = Math.min(t, (max - o) / d); else if (d < -1e-6) t = Math.min(t, (-max - o) / d); };
  lim(fx, dx, room.w / 2 - WALL); lim(fz, dz, room.d / 2 - WALL);
  if (dy > 1e-6) t = Math.min(t, (room.h - WALL - fy) / dy);
  return Math.max(0.3, t);
}

export const isTyping = (el) => !!(el && el.closest && el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));

const DIRS = { ArrowUp: 'f', KeyW: 'f', ArrowDown: 'b', KeyS: 'b', ArrowLeft: 'l', KeyA: 'l', ArrowRight: 'r', KeyD: 'r' };

/**
 * cb: onNear(i|-1), onTalk(i), onLeave(), onScroll(dir) (talk panel), pick(clientX, clientY) -> desk index or -1
 * Starts in mode 'intro' (start screen, no walking) until begin() is called.
 * Returns the state main.js draws from; call update(dt) once per frame.
 */
export function createControls({ dom, colliders = [], reduced = false, headY = () => 1.25, onNear, onTalk, onLeave, onScroll, pick }) {
  const c = {
    x: PLAYER.x, z: PLAYER.z, y: 0, vx: 0, vz: 0, yaw: 0.25, action: 'idle', stride: 1,
    mode: 'intro', desk: -1, near: -1, camYaw: Math.PI, hopping: false,
    cam: { x: 0, y: 3, z: 14, tx: 0, ty: FOCUS_Y, tz: 0, ox: 0, oy: 0 },
    introOffset: { x: 0, y: 0 },
    talkOffset: { x: 0, y: 0 },    // share of the screen the face moves so the panel does not cover it
  };
  const held = new Map();          // physical key -> direction
  let shift = false, stick = null, orbit = null, camPitch = CAM_PITCH, dist = CAM_DIST, lastDrag = -1e9;
  let focusX = c.x, focusZ = c.z, hop = null, glide = null, changedAt = -1e9, clock = 0, placed = true, turnTo = null;
  const ms = () => performance.now();
  const listeners = [];
  const on = (el, type, fn, opt) => { el.addEventListener(type, fn, opt); listeners.push(() => el.removeEventListener(type, fn, opt)); };

  // ---- modes
  const startGlide = (dur) => { glide = { from: { ...c.cam }, t: 0, dur: reduced ? 0.001 : dur }; };
  const release = () => { held.clear(); shift = false; endStick(); orbit = null; };
  function visit(i) { return { ...toWorld(DESKS[i], 0, VISIT_Z), yaw: DESKS[i].ry + Math.PI }; }
  function place(i) {
    const v = visit(i);
    c.x = focusX = v.x; c.z = focusZ = v.z; c.y = 0; c.vx = c.vz = 0; c.yaw = v.yaw; camPitch = CAM_PITCH;
    c.camYaw = v.yaw + (DESKS[i].x < 0 ? -0.4 : 0.4);     // from the side, so your own back does not hide the trader
  }
  function setNear(i) { if (i !== c.near) { c.near = i; onNear?.(i); } }

  c.begin = () => {
    if (c.mode !== 'intro') return;
    c.mode = 'walk'; startGlide(1.1); turnTo = Math.PI;
  };
  c.talk = (i = c.near) => {
    if (!DESKS[i] || (c.mode === 'talk' && c.desk === i)) return false;
    if (hop) { hop = null; c.hopping = false; c.y = 0; place(i); }
    turnTo = null; c.mode = 'talk'; c.desk = i; changedAt = ms(); placed = false;
    c.vx = c.vz = 0; release(); setNear(-1); startGlide(0.85);
    onTalk?.(i);
    return true;
  };
  c.leave = () => {
    if (c.mode !== 'talk') return false;
    if (!placed) { place(c.desk); placed = true; }
    c.mode = 'walk'; c.desk = -1; changedAt = ms(); release(); startGlide(0.65);
    onLeave?.();
    setNear(nearestDesk(c.x, c.z, -1));
    return true;
  };
  /** Jump to a trader. From a conversation it goes straight into the next one. */
  c.goTo = (i) => {
    if (!DESKS[i]) return false;
    if (c.mode === 'talk') return c.talk(i);
    c.begin(); turnTo = null; release(); setNear(-1);
    const from = { x: c.x, z: c.z, y: c.y };
    startGlide(0.8); place(i);
    if (!reduced) {
      const d = Math.hypot(c.x - from.x, c.z - from.z);
      if (d > 0.5) { hop = { from, to: { x: c.x, z: c.z, yaw: c.yaw }, t: 0, dur: clamp(0.35 + d * 0.03, 0.45, 0.85), h: clamp(d * 0.28, 0.8, 3) }; c.hopping = true; c.x = from.x; c.z = from.z; c.y = from.y; }
    }
    return true;
  };
  // The page may also listen for the same key: ignore a second toggle straight after the first.
  c.interact = () => { if (ms() - changedAt < 250) return; if (c.mode === 'talk') c.leave(); else if (c.near >= 0) c.talk(c.near); };

  // ---- keyboard
  on(window, 'keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || isTyping(e.target)) return;
    shift = e.shiftKey;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const dir = DIRS[e.code];
    if (dir) {
      const arrow = e.code.startsWith('Arrow');
      if (arrow) e.preventDefault();
      if (c.mode === 'talk') {                    // up/down read the card, left/right next trader, WASD walks away
        if (ms() - changedAt < 450) return;
        if (arrow && (dir === 'f' || dir === 'b')) { onScroll?.(dir === 'b' ? 1 : -1); return; }
        if (e.repeat) return;
        if (arrow) { c.talk((c.desk + (dir === 'r' ? 1 : DESKS.length - 1)) % DESKS.length); return; }
        c.leave();
      }
      if (e.repeat || c.mode !== 'walk') return;
      held.set(e.code, dir);
      return;
    }
    if (e.code === 'Space' && (e.target === document.body || e.target === dom)) { e.preventDefault(); return; }
    if (e.repeat) return;
    if (e.code === 'Escape') { c.leave(); return; }
    const button = e.target?.closest?.('button, a, [role="button"], summary');
    if (e.code === 'KeyE' || ((e.code === 'Enter' || e.code === 'NumpadEnter') && !button)) { c.interact(); return; }
    // The number row in order: 1-9, 0, then the two keys after it.
    const n = /^(?:Digit|Numpad)(\d)$/.exec(e.code), i = n ? (+n[1] + 9) % 10 : { Minus: 10, Equal: 11 }[e.code];
    if (i < DESKS.length && !e.ctrlKey && !e.metaKey) c.goTo(i);
  });
  on(window, 'keyup', (e) => {
    shift = e.shiftKey; held.delete(e.code);
    if (e.key === 'Meta' || e.key === 'Alt') held.clear();          // macOS never sends keyup for keys held with Cmd
  });
  on(window, 'blur', release);
  on(document, 'visibilitychange', () => { if (document.hidden) release(); });
  on(document, 'focusin', (e) => { if (isTyping(e.target)) release(); });

  // ---- touch stick, drag to look, tap to talk
  const R = 52;
  const base = document.createElement('div'), knob = document.createElement('div');
  base.className = 'stick'; base.setAttribute('aria-hidden', 'true');
  base.style.cssText = `position:fixed;left:0;top:0;width:${R * 2}px;height:${R * 2}px;margin:-${R}px 0 0 -${R}px;border-radius:50%;box-sizing:border-box;pointer-events:none;z-index:1;display:none;background:rgba(20,24,80,.28);border:3px solid rgba(255,255,255,.55);transition:opacity .2s`;
  knob.style.cssText = 'position:absolute;left:50%;top:50%;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;background:#ffe14d;border:3px solid #fff;box-sizing:border-box;box-shadow:0 3px 10px rgba(10,10,50,.4)';
  base.append(knob); document.body.append(base); listeners.push(() => base.remove());
  let touch = matchMedia('(pointer: coarse)').matches;
  const rest = () => ({ x: 24 + R, y: innerHeight - 96 - R });
  function drawStick() {
    base.style.display = touch && c.mode === 'walk' ? 'block' : 'none';
    const o = stick || rest();
    base.style.transform = `translate(${o.x}px,${o.y}px)`; base.style.opacity = stick ? '1' : '.55';
    knob.style.transform = stick ? `translate(${stick.dx * R}px,${stick.dy * R}px)` : 'none';
  }
  function endStick() { stick = null; drawStick(); }
  dom.style.touchAction = 'none';
  on(window, 'resize', drawStick);
  on(dom, 'contextmenu', (e) => e.preventDefault());
  on(dom, 'pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    if (isTyping(document.activeElement)) document.activeElement.blur();
    if (e.pointerType === 'touch' && !touch) { touch = true; drawStick(); }
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, at: ms(), drag: false, dx: 0, dy: 0 };
    if (e.pointerType === 'touch' && c.mode === 'walk' && !stick && e.clientX < innerWidth * 0.5 && e.clientY > innerHeight * 0.4) { stick = p; drawStick(); }
    else if (!orbit) orbit = p; else return;
    try { dom.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  });
  on(dom, 'pointermove', (e) => {
    if (stick?.id === e.pointerId) {
      let dx = (e.clientX - stick.x) / R, dy = (e.clientY - stick.y) / R;
      const m = Math.hypot(dx, dy);
      if (m > 0.15) stick.drag = true;
      if (m > 1) { dx /= m; dy /= m; }
      stick.dx = dx; stick.dy = dy; drawStick();
    } else if (orbit?.id === e.pointerId) {
      if (Math.hypot(e.clientX - orbit.sx, e.clientY - orbit.sy) > 8) orbit.drag = true;
      if (orbit.drag && c.mode === 'walk') {
        c.camYaw -= (e.clientX - orbit.x) * 0.006;
        camPitch = clamp(camPitch + (e.clientY - orbit.y) * 0.004, 0.08, 0.85); lastDrag = clock;
      }
      orbit.x = e.clientX; orbit.y = e.clientY;
    }
  });
  const up = (e) => {
    const p = stick?.id === e.pointerId ? stick : orbit?.id === e.pointerId ? orbit : null;
    if (!p) return;
    if (p === stick) endStick(); else orbit = null;
    if (e.type === 'pointerup' && !p.drag && ms() - p.at < 450 && c.mode === 'walk' && !hop) {
      const i = pick ? pick(e.clientX, e.clientY) : -1;
      if (i >= 0) { if (i === c.near) c.talk(i); else c.goTo(i); }
    }
  };
  on(dom, 'pointerup', up); on(dom, 'pointercancel', up); on(dom, 'lostpointercapture', up);
  drawStick();

  // ---- per frame
  function wish() {
    let f = 0, r = 0, m = 1;
    const dirs = new Set(held.values());
    if (dirs.has('f')) f++; if (dirs.has('b')) f--; if (dirs.has('r')) r++; if (dirs.has('l')) r--;
    if (!f && !r && stick) {
      const len = Math.hypot(stick.dx, stick.dy);
      if (len > 0.14) { f = -stick.dy; r = stick.dx; m = clamp((len - 0.14) / 0.7, 0.25, 1); }
    }
    const len = Math.hypot(f, r);
    if (!len) return [0, 0];
    const v = PLAYER.speed * m * (shift ? RUN : 1) / len, s = Math.sin(c.camYaw), k = Math.cos(c.camYaw);
    return [(s * f - k * r) * v, (k * f + s * r) * v];
  }

  function followPose() {
    // Back against a wall there is less room, so the camera also climbs: the player never fills the screen.
    const sx = -Math.sin(c.camYaw), sz = -Math.cos(c.camYaw);
    const flat = cameraRoom(focusX, FOCUS_Y, focusZ, sx, 0, sz, CAM_DIST);
    const pitch = Math.max(camPitch, camPitch + (1 - flat / CAM_DIST) * Math.max(0, 0.55 - camPitch)), cp = Math.cos(pitch);
    const dx = sx * cp, dy = Math.sin(pitch), dz = sz * cp;
    const d = Math.min(dist, cameraRoom(focusX, FOCUS_Y, focusZ, dx, dy, dz, CAM_DIST));
    dist = d;
    return { x: focusX + dx * d, y: FOCUS_Y + dy * d, z: focusZ + dz * d, tx: focusX, ty: FOCUS_Y + 0.15, tz: focusZ, ox: 0, oy: 0 };
  }
  function introPose() {
    const tall = innerHeight > innerWidth ? 0.9 : 0;
    return { x: PLAYER.x + 0.35, y: 1.5, z: PLAYER.z + 2.75 + tall, tx: PLAYER.x, ty: 1.12, tz: PLAYER.z, ox: c.introOffset.x, oy: c.introOffset.y };
  }
  function talkPose() {
    const d = DESKS[c.desk], y = headY(c.desk), tall = innerHeight > innerWidth ? 0.35 : 0;
    const p = toWorld(d, 0.22, SEAT_Z + 1.75 + tall), l = toWorld(d, 0, SEAT_Z);
    return { x: p.x, y: y + 0.12, z: p.z, tx: l.x, ty: y - 0.06, tz: l.z, ox: c.talkOffset.x, oy: c.talkOffset.y * 0.8 };
  }

  c.update = (dt) => {
    clock += dt;
    if (hop) {
      hop.t = Math.min(1, hop.t + dt / hop.dur);
      const k = ease(hop.t);
      c.x = hop.from.x + (hop.to.x - hop.from.x) * k; c.z = hop.from.z + (hop.to.z - hop.from.z) * k;
      c.y = Math.sin(Math.PI * hop.t) * hop.h;
      c.yaw = hop.t < 0.7 ? Math.atan2(hop.to.x - hop.from.x, hop.to.z - hop.from.z) : c.yaw + angleTo(c.yaw, hop.to.yaw) * (1 - Math.exp(-TURN * dt));
      c.action = 'run'; c.stride = 1;
      if (hop.t >= 1) { c.yaw = hop.to.yaw; c.y = 0; hop = null; c.hopping = false; }
    } else if (c.mode === 'walk') {
      const [wx, wz] = wish(), x0 = c.x, z0 = c.z;
      stepBody(c, wx, wz, dt, colliders);
      if (wx || wz) turnTo = null;
      else if (turnTo != null) c.yaw += angleTo(c.yaw, turnTo) * (1 - Math.exp(-7 * dt));
      if (wx || wz) c.yaw += angleTo(c.yaw, Math.atan2(wx, wz)) * (1 - Math.exp(-TURN * dt));
      focusX = follow(focusX, x0, c.x, 10, dt); focusZ = follow(focusZ, z0, c.z, 10, dt);
      // Sideways walking slowly swings the camera round; straight ahead and straight back leave it alone.
      if ((wx || wz) && !orbit?.drag && clock - lastDrag > 1.2) c.camYaw += Math.sin(angleTo(c.camYaw, Math.atan2(wx, wz))) * 0.45 * dt;
      const v = Math.hypot(c.vx, c.vz);
      c.action = v < 0.35 ? 'idle' : v > (c.action === 'run' ? 2.6 : 3.2) ? 'run' : 'walk';
      c.stride = c.action === 'run' ? clamp(v / 5.2, 0.6, 1.5) : clamp(v / 2.1, 0.5, 1.5);   // feet keep up with the floor
      setNear(nearestDesk(c.x, c.z, c.near));
    } else c.action = 'idle';

    if (c.mode === 'walk') dist += (CAM_DIST - dist) * (1 - Math.exp(-3 * dt));
    const to = c.mode === 'talk' ? talkPose() : c.mode === 'intro' ? introPose() : followPose();
    if (glide) {
      glide.t = Math.min(1, glide.t + dt / glide.dur);
      const k = ease(glide.t);
      for (const key in to) c.cam[key] = glide.from[key] + (to[key] - glide.from[key]) * k;
      // The player is out of the picture by now: stand them in the visitor's spot for when the talk ends.
      if (c.mode === 'talk' && !placed && glide.t > 0.6) { place(c.desk); placed = true; }
      if (glide.t >= 1) glide = null;
    } else Object.assign(c.cam, to);
    base.style.display = touch && c.mode === 'walk' ? 'block' : 'none';
  };
  c.isTalkSettled = () => c.mode === 'talk' && !glide;
  c.release = release;
  c.dispose = () => { listeners.forEach((f) => f()); };
  return c;
}
