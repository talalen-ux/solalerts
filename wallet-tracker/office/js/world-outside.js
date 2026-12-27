// What you see through the windows: sky, clouds, floating islands, a toy skyline and an airship.
import * as THREE from 'three';
import { Kit, mat, seeded, canvasTexture } from './world-kit.js';

function sky() {
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `varying vec3 d;
      void main(){
        vec3 n = normalize(d); float h = n.y;
        vec3 low = vec3(1., .72, .90), mid = vec3(.36, .72, 1.), top = vec3(.36, .26, .95);
        vec3 c = mix(low, mid, smoothstep(-.12, .2, h)); c = mix(c, top, smoothstep(.18, .85, h));
        float s = dot(n, normalize(vec3(.42, .34, -.84)));
        c = mix(c, vec3(1., .97, .8), smoothstep(.988, .9895, s)); c += vec3(.5, .34, .2) * pow(max(s, 0.), 24.) * .5;
        gl_FragColor = vec4(pow(c, vec3(2.2)), 1.);
        #include <colorspace_fragment>
      }`,
  });
  const s = new THREE.Mesh(new THREE.SphereGeometry(230, 32, 20), m);
  s.renderOrder = -10; s.frustumCulled = false;
  return s;
}

function island(kit, x, y, z, s, seed) {
  const rnd = seeded(seed), base = mat(x, y, z, 0, rnd() * 6, 0, s), p = kit.pen(base);
  const rock = new THREE.ConeGeometry(4.5, 7.5, 11, 5).toNonIndexed(), a = rock.attributes.position;
  for (let i = 0; i < a.count; i++) {
    const X = a.getX(i), Y = a.getY(i), Z = a.getZ(i), k = 1 + .16 * Math.sin(X * 2.3 + Y * 1.7) * Math.cos(Z * 1.9 - Y);
    a.setXYZ(i, X * k, -Y, Z * k);
  }
  // The cone was turned upside down, so its triangles must be turned back.
  for (let i = 0; i < a.count; i += 3) { const v = [a.getX(i), a.getY(i), a.getZ(i)]; a.setXYZ(i, a.getX(i + 1), a.getY(i + 1), a.getZ(i + 1)); a.setXYZ(i + 1, ...v); }
  rock.computeVertexNormals();
  kit.add(rock, (_, Y) => (Y > 1.4 ? '#c98f72' : Y > -.8 ? '#a878a4' : '#8468b8'), mat(0, -4.3, 0), base);
  p.lathe([[0, .75], [3.6, .7], [4.9, .4], [5.35, -.1], [5.2, -.7], [4.6, -.9]].reverse(), (_, Y) => (Y > .3 ? '#7df07a' : '#46cf72'));
  for (let i = 0; i < 6; i++) {
    const t = rnd() * 6.28, r = 1.4 + rnd() * 2.4, X = Math.cos(t) * r, Z = Math.sin(t) * r, h = .8 + rnd() * .5;
    p.cyl(.14, .2, h, '#8a5638', X, .7 + h / 2, Z);
    const col = ['#ff8fd0', '#38c97a', '#ffb13d'][i % 3];
    p.ball(.85, col, X, 1.1 + h, Z); p.ball(.55, col, X + .5, .9 + h, Z + .2);
  }
  p.box(1.5, 1.3, 1.4, .15, '#fff3dc', 0, 1.3, 0); p.prism(0, 1.5, 1.1, 4, '#ff5d6e', 0, 2.45, 0, 0, Math.PI / 4);
  // Hanging rocks and a short waterfall.
  for (let i = 0; i < 5; i++) { const t = i * 1.26 + rnd(), h = 1.6 + rnd() * 2; p.prism(.9, .05, h, 6, i % 2 ? '#a878a4' : '#c98f72', Math.cos(t) * 3.3, -.8 - h / 2, Math.sin(t) * 3.3); }
  p.box(.9, 4.6, .2, .08, '#d3f7ff', 0, -1.7, 5.15); p.ball(.8, '#ffffff', 0, -4.1, 5.15, 0, 0, 0, 1, .6, .8);
}

export function createOutside(toon) {
  const group = new THREE.Group(), rnd = seeded(42);
  group.add(sky());

  // Skyline: towers share one window texture; rounded caps go with the plain shapes.
  const win = canvasTexture(256, 256, { repeat: true, aniso: 4 });
  win.ctx.fillStyle = '#e9e6ff'; win.ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    win.ctx.fillStyle = ['#fffbe0', '#a9b2f7', '#bfe8ff', '#a2aaf2'][(i * 3 + j * 5 + ((i * j) % 3)) % 4];
    win.ctx.beginPath(); win.ctx.roundRect(i * 64 + 12, j * 64 + 10, 40, 42, 9); win.ctx.fill();
  }
  const towers = new Kit({ uv: true }), plain = new Kit({ coarse: true }), pp = plain.pen();
  const tints = ['#8f7bff', '#5fb4ff', '#ff93cf', '#6fe0e6', '#ffc27a', '#a88cff', '#7da2ff'];
  for (let i = 0; i < 74; i++) {
    const a = i / 74 * Math.PI * 2 + rnd() * .06, r = 62 + (i % 3) * 24 + rnd() * 10;
    const w = 7 + rnd() * 6, top = -4 + rnd() * 17 + (i % 3) * 5, h = top + 42;
    const x = Math.sin(a) * r, z = Math.cos(a) * r, col = tints[Math.floor(rnd() * tints.length)];
    const g = new THREE.BoxGeometry(w, h, w), uv = g.attributes.uv, n = g.attributes.normal;
    for (let k = 0; k < uv.count; k++) {
      if (Math.abs(n.getY(k)) > .5) uv.setXY(k, .02, .02);
      else uv.setXY(k, uv.getX(k) * Math.round(w / 6), uv.getY(k) * Math.round(h / 6));
    }
    towers.add(g, col, mat(x, top - h / 2, z, 0, a, 0));
    const kind = i % 4;
    if (kind === 0) pp.ball(w * .5, '#fff1fb', x, top, z, 0, 0, 0, 1, .8, 1);
    else if (kind === 1) pp.prism(0, w * .72, w * .9, 4, '#ff7eb6', x, top + w * .45, z, 0, a + Math.PI / 4);
    else if (kind === 2) { pp.box(w * .65, 3, w * .65, .5, col, x, top + 1.5, z, 0, a); pp.cyl(.12, .3, 6, '#fff', x, top + 6, z); pp.ball(.6, '#ffe14d', x, top + 9, z); }
    else pp.box(w * 1.12, 1.3, w * 1.12, .4, '#fff1fb', x, top + .4, z, 0, a);
  }
  group.add(towers.mesh(new THREE.MeshToonMaterial({ vertexColors: true, map: win.texture, gradientMap: toon.gradientMap })));
  group.add(plain.mesh(toon));

  const clouds = new Kit();
  for (let i = 0; i < 30; i++) {
    const a = i / 30 * 6.283 + rnd() * .15, r = 48 + rnd() * 62, y = i % 5 === 0 ? 48 + rnd() * 20 : -9 + rnd() * 32, s = 2 + rnd() * 2.6;
    const n = 4 + (i % 3);
    for (let k = 0; k < n; k++) {
      const u = (k - (n - 1) / 2) * s * .95, q = s * (1 - Math.abs(k - (n - 1) / 2) / n);
      clouds.add(new THREE.SphereGeometry(q, 11, 7), '#ffffff', mat(Math.sin(a) * r + Math.cos(a) * u, y + q * .3, Math.cos(a) * r - Math.sin(a) * u, 0, a, 0, 1, .72, .8));
    }
  }
  // A few clouds straight above the skylight.
  for (const [x, y, z] of [[-6, 34, -16], [9, 38, -30], [2, 36, 4], [-11, 40, -44]])
    for (let k = -2; k < 3; k++) clouds.add(new THREE.SphereGeometry(2.6 - Math.abs(k) * .6, 12, 8), '#ffffff', mat(x + k * 2.3, y, z + k, 0, 0, 0, 1, .6, 1));
  const cloudMat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toon.gradientMap, emissive: '#8f8cff', emissiveIntensity: .35 });
  const cloudMesh = clouds.mesh(cloudMat);
  cloudMesh.matrixAutoUpdate = true;
  group.add(cloudMesh);

  const isl = [new Kit({ coarse: true }), new Kit({ coarse: true })];
  [[-25, 5, -48, 1.05], [27, 7, -52, 1.2], [-42, 5, -14, 1.2], [44, 6, 4, 1.25], [-40, 7, 14, 1], [40, 9, -22, .9], [-20, 8, 52, 1.2], [24, 4, 50, 1.1]]
    .forEach(([x, y, z, s], i) => island(isl[i % 2], x, y, z, s, 11 + i));
  const islands = isl.map(k => { const m = k.mesh(toon); m.matrixAutoUpdate = true; group.add(m); return m; });

  const ship = new Kit(), s = ship.pen();
  s.ball(3, (x, y) => (Math.abs(y) < .7 ? '#ffe14d' : '#ff5d8f'), 0, 0, 0, 0, 0, 0, 1.9, 1, 1);
  s.box(2.6, .9, 1.1, .2, '#5a4fd0', 0, -3.4, 0);
  for (const r of [0, 1.57, 3.14, 4.71]) s.box(1.6, 1.8, .2, .08, '#35e4ff', -5, Math.cos(r) * 1.5, Math.sin(r) * 1.5, r);
  const airship = ship.mesh(toon);
  airship.matrixAutoUpdate = true;
  group.add(airship);

  return {
    group,
    update(t) {
      cloudMesh.rotation.y = t * .004;
      islands[0].position.y = Math.sin(t * .5) * .5; islands[1].position.y = Math.sin(t * .42 + 2) * .6;
      const a = t * .03 + 2.75;
      airship.position.set(Math.sin(a) * 47, 11 + Math.sin(t * .4), Math.cos(a) * 47);
      airship.rotation.y = a;
    },
  };
}
