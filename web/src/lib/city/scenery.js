// What surrounds the city: layers of skyline at different distances that drift at
// different speeds (so depth shows even when the camera only turns), far airships,
// banks of mist, and the life on the plaza: steam carts on the ring road and
// wind-up robots that wander (one for each orphaned process).
import { THREE, MAT, GEO, mesh, box, glow, makeLabel, flywheel, shadows, clamp, fitModel, modelWheel } from './kit.js';

let seed = 11;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

function ringWall(tex, radius, height, y, opacity) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 72, 1, true),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity, side: THREE.BackSide, fog: false, depthWrite: false }));
  m.position.y = y;
  return m;
}
function softTex() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,0.9)'); r.addColorStop(0.5, 'rgba(255,255,255,0.35)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
function miniAirship() {
  const g = new THREE.Group();
  g.add(mesh(GEO.sphere, MAT.fabric, 5, 1.7, 1.7), box(MAT.wood, 1.5, 0.4, 0.5, 0, -1.1, 0), box(MAT.rust, 0.8, 1.3, 0.05, -2.3, 0, 0), mesh(GEO.sphere, glow('#ffd98a', 1.4), 0.2, 0.2, 0.2, 0.5, -1.35, 0));
  return g;
}

export function makeScenery() {
  const root = new THREE.Group();
  const layers = [];            // { mesh, speed, tone }
  const far = { mesh: null };
  const soft = softTex();
  // banks of mist between the layers
  const mist = [];
  for (let i = 0; i < 26; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: soft, transparent: true, opacity: 0.2 + rnd() * 0.2, depthWrite: false, fog: false }));
    const r = 60 + rnd() * 80, a = rnd() * 6.283;
    s.scale.set(50 + rnd() * 70, 14 + rnd() * 18, 1); s.userData = { r, a, y: 4 + rnd() * 26, sp: (rnd() - 0.5) * 0.02 };
    s.renderOrder = -2; root.add(s); mist.push(s);
  }
  // far airships crossing the sky
  const ships = [];
  for (let i = 0; i < 4; i++) { const s = miniAirship(); s.userData = { r: 48 + i * 17, a: i * 1.7, y: 26 + i * 6, sp: (i % 2 ? -1 : 1) * (0.022 + i * 0.006) }; s.scale.setScalar(0.9 + i * 0.25); root.add(s); ships.push(s); }
  const tmp = new THREE.Color(), dark = new THREE.Color();

  return {
    root,
    setBackdrop(tex) {
      if (far.mesh || !tex) return;
      const t = tex.clone(); t.needsUpdate = true; t.wrapS = THREE.MirroredRepeatWrapping; t.repeat.set(4, 1);
      far.mesh = ringWall(t, 215, 210, 62, 0.55); far.mesh.renderOrder = -6; root.add(far.mesh);
    },
    // the painted middle distance: the same row of buildings twice, at two distances, each drifting its own way
    setSkyline(tex) {
      if (layers.length || !tex) return;
      const ratio = tex.image.width / tex.image.height;
      for (const [radius, height, speed, tone, op, off] of [[150, 58, 0.006, 0.08, 0.8, 0], [104, 34, -0.011, 0.24, 0.96, 0.37]]) {
        const t = tex.clone(); t.needsUpdate = true; t.wrapS = THREE.MirroredRepeatWrapping;
        const reps = Math.max(2, Math.round((2 * Math.PI * radius) / (height * ratio) / 2) * 2);   // an even count: mirrored tiles meet cleanly
        t.repeat.set(reps, 1); t.offset.x = off;
        const m = ringWall(t, radius, height, height / 2 - 1.2, op);
        m.renderOrder = -4 + layers.length; root.add(m); layers.push({ mesh: m, speed, tone });
      }
    },
    // haze: the fog colour. night: 0..1
    update(dt, t, haze, night, motion) {
      dark.set(0x1b2027).lerp(tmp.set(0x05070c), night);
      for (const l of layers) { if (motion) l.mesh.rotation.y += dt * l.speed; l.mesh.material.color.set(0xffffff).lerp(haze, 0.3 + l.tone).lerp(dark, night * 0.75); }
      if (far.mesh) { if (motion) far.mesh.rotation.y += dt * 0.0025; far.mesh.material.color.setScalar(1 - night * 0.68); }
      for (const s of mist) { const u = s.userData; if (motion) u.a += dt * u.sp; s.position.set(Math.sin(u.a) * u.r, u.y, -Math.cos(u.a) * u.r); s.material.color.copy(haze).lerp(tmp.set(0xffffff), 0.35 * (1 - night)); }
      for (const s of ships) { const u = s.userData; if (motion) u.a += dt * u.sp; s.position.set(Math.sin(u.a) * u.r, u.y + Math.sin(t * 0.4 + u.r) * 0.6, -Math.cos(u.a) * u.r); s.rotation.y = -u.a + (u.sp > 0 ? 0 : Math.PI); }
    },
  };
}

// ── the plaza: steam carts on the ring road, and stray robots ────────────────
function makeCart(i) {
  const g = new THREE.Group();
  g.add(box(MAT.wood, 1.5, 0.42, 0.8, 0, 0.55, 0), box(MAT.brass, 1.56, 0.06, 0.86, 0, 0.78, 0));
  const boiler = mesh(GEO.cyl, MAT.copper, 0.56, 0.9, 0.56, 0.35, 0.86, 0); boiler.rotation.z = Math.PI / 2; g.add(boiler);
  g.add(mesh(GEO.cyl, MAT.iron, 0.12, 0.7, 0.12, 0.62, 1.3, 0), box(MAT.leather, 0.5, 0.5, 0.7, -0.5, 1.0, 0), mesh(GEO.sphere, glow('#ffd98a', 1.6), 0.16, 0.16, 0.16, 0.86, 0.6, 0));
  const wheels = [];
  for (const [x, z] of [[0.5, 0.46], [0.5, -0.46], [-0.5, 0.46], [-0.5, -0.46]]) { const w = flywheel(0.26, MAT.iron); w.position.set(x, 0.3, z); g.add(w); wheels.push(w); }
  // two lanes: odd carts go one way on the inner lane, even carts the other way on the outer. One speed per lane and even
  // spacing, so no cart can meet or catch another.
  const lane = i % 2 ? -1 : 1;
  g.userData = { wheels, lane, a: Math.floor(i / 2) * 2.094 + (lane > 0 ? 0 : 1.05), sp: lane * 0.055, puff: 0 };
  return shadows(g, true, false);
}
function makeRobot(p, hide) {
  const g = new THREE.Group();
  g.add(box(MAT.brass, 0.5, 0.56, 0.4, 0, 0.62, 0), box(MAT.copper, 0.36, 0.3, 0.32, 0, 1.06, 0), mesh(GEO.cyl, MAT.iron, 0.03, 0.26, 0.03, 0, 1.34, 0));
  const lamp = glow('#F59E0B', 1.6);
  g.add(mesh(GEO.sphere, lamp, 0.1, 0.1, 0.1, 0, 1.5, 0), mesh(GEO.sphere, glow('#ffe9a8', 1.2), 0.07, 0.07, 0.07, 0.19, 1.08, 0.09), mesh(GEO.sphere, glow('#ffe9a8', 1.2), 0.07, 0.07, 0.07, 0.19, 1.08, -0.09));
  const key = flywheel(0.13, MAT.iron); key.position.set(-0.3, 0.7, 0); key.rotation.y = Math.PI / 2; g.add(key);
  const legs = [];
  for (const z of [0.12, -0.12]) { const l = new THREE.Group(); l.position.set(0, 0.36, z); l.add(box(MAT.iron, 0.09, 0.36, 0.09, 0, -0.18, 0), box(MAT.iron, 0.2, 0.05, 0.12, 0.05, -0.36, 0)); g.add(l); legs.push(l); }
  const name = hide ? 'orphan' : String(p.name || 'process').replace(/\.exe$/i, '') + (p.ports && p.ports.length ? ' :' + p.ports[0] : '');
  const plate = makeLabel({ h: 0.2, style: 'brass', max: 22, minPx: 12 }); plate.userData.set(name, '#fbbf24'); plate.position.set(0, 1.85, 0); g.add(plate);
  g.userData = { proc: p, lamp, key, legs, tx: 0, tz: 0, wait: 0, ph: (p.pid || 0) % 7 };
  return shadows(g, true, false);
}

export function makePlaza() {
  const root = new THREE.Group();
  const road = new THREE.Mesh(new THREE.RingGeometry(1, 2, 96), new THREE.MeshStandardMaterial({ color: 0x2c2a29, roughness: 0.7, metalness: 0.2, transparent: true, opacity: 0.55 }));
  road.rotation.x = -Math.PI / 2; road.position.y = 0.012; road.receiveShadow = true; root.add(road);
  const carts = [], robots = new Map();
  let R = 20, key = '', models = null, fits = null;
  // a real model in place of the parts built in code (the name plate and the lamp stay)
  const skin = (g, src, fit, keep) => {
    if (!src || g.userData.model) return;
    for (const c of [...g.children]) if (!keep || !keep(c)) g.remove(c);
    const m = fitModel(src, fit); g.add(m); g.userData.model = m;
    const part = (n) => m.children[0].getObjectByName(n), u = g.userData;
    u.wheels = []; u.axles = ['wheelFL', 'wheelFR', 'wheelRL', 'wheelRR'].map(part).filter(Boolean);
    u.wheelR = u.axles.length ? (u.axles[0].position.y + m.children[0].position.y) * m.scale.x : 0.28;
    // The wheels cut out of the body carry scraps of the frame. Hide them and hang a clean round wheel on each axle.
    if (models.wheel && u.axles.length) u.axles = u.axles.map((old) => {
      const r = (old.position.y + m.children[0].position.y) * m.scale.x, w = modelWheel(models.wheel, r * 2);
      w.scale.setScalar(1 / m.scale.x); w.position.copy(old.position); w.rotation.y = Math.PI / 2; w.userData.spin = 'z';
      old.visible = false; old.parent.add(w); w.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      return w;
    });
    u.legs = part('legL') && part('legR') ? [part('legL'), part('legR')] : null;
    u.arms = part('armL') && part('armR') ? [part('armL'), part('armR')] : null;
    u.headP = part('head') || null; u.key = new THREE.Object3D();
  };
  const dress = () => {
    if (!models) return;
    for (const c of carts) skin(c, models.cart, fits.cart);
    for (const r of robots.values()) { skin(r, models.robot, fits.robot, (c) => c.isSprite); const pl = r.children.find((c) => c.isSprite); if (pl && r.userData.model) pl.position.y = r.userData.model.userData.size.y + 0.4; }
  };
  return {
    root,
    get robots() { return [...robots.values()]; },
    setModels(m, f) { models = m; fits = f; dress(); },
    layout(radius) { R = radius; const a = Math.max(3, R - 7.2), b = Math.max(4.6, R - 4.6); road.geometry.dispose(); road.geometry = new THREE.RingGeometry(a, b, 96); },
    // orphans: the processes nobody owns. busy: how many agents are working (more carts on a busy day).
    update(dt, t, orphans, busy, hide, smoke, motion) {
      const want = clamp(2 + busy, 2, 6);
      while (carts.length < want) { const c = makeCart(carts.length); root.add(c); carts.push(c); }
      carts.forEach((c, i) => { c.visible = i < want; });
      dress();
      const k = (hide ? 'h' : 'n') + orphans.map((p) => p.pid).join(',');
      if (k !== key) {
        key = k;
        const keep = new Set(orphans.map((p) => p.pid));
        for (const [pid, r] of robots) if (!keep.has(pid) || r.userData.hide !== hide) { root.remove(r); robots.delete(pid); }
        for (const p of orphans) if (!robots.has(p.pid)) { const r = makeRobot(p, hide); r.userData.hide = hide; const a = rnd() * 6.283, d = 2 + rnd() * Math.max(2, R - 10); r.position.set(Math.sin(a) * d, 0, -Math.cos(a) * d); r.userData.tx = r.position.x; r.userData.tz = r.position.z; root.add(r); robots.set(p.pid, r); }
      }
      if (!motion) return;
      const rr = Math.max(3.8, R - 5.9);
      for (const c of carts) {
        if (!c.visible) continue;
        const u = c.userData; u.a += dt * u.sp * (20 / rr);
        const lr = rr + u.lane * 0.68;
        c.position.set(Math.sin(u.a) * lr, 0, -Math.cos(u.a) * lr);
        c.rotation.y = -u.a + (u.sp > 0 ? 0 : Math.PI);
        for (const w of u.wheels) w.rotation.z -= dt * Math.abs(u.sp) * rr * 3.4;
        if (u.model) { u.model.position.y = Math.abs(Math.sin(t * 11 + u.a)) * 0.012; for (const w of u.axles) w.rotation[w.userData.spin || 'x'] += dt * (Math.abs(u.sp) * 20) / u.wheelR; }
        u.puff -= dt;
        if (u.puff <= 0) { u.puff = 0.35; smoke.emit({ x: c.position.x, y: 1.7, z: c.position.z, vy: 0.7, life: 2.2, size: 0.16, grow: 0.7, a: 0.4, color: '#e8e2d6' }); }
      }
      for (const r of robots.values()) {
        const u = r.userData, dx = u.tx - r.position.x, dz = u.tz - r.position.z, d = Math.hypot(dx, dz);
        u.lamp.color.set('#F59E0B').multiplyScalar(1 + 0.9 * Math.max(0, Math.sin(t * 4 + u.ph)));
        if (d < 0.15) {
          u.wait -= dt;
          if (u.legs) for (const l of u.legs) l.rotation.z *= 0.8;
          if (u.arms) for (const l of u.arms) l.rotation.z *= 0.85;
          if (u.headP) u.headP.rotation.y = Math.sin(t * 0.7 + u.ph) * 0.7;          // it looks about while it waits
          if (u.model) u.model.position.y *= 0.8;
          if (u.wait <= 0) { const a = rnd() * 6.283, dd = 2 + rnd() * Math.max(2, R - 10); u.tx = Math.sin(a) * dd; u.tz = -Math.cos(a) * dd; u.wait = 1 + rnd() * 4; }
        } else {
          const sp = 0.9 * dt;
          r.position.x += (dx / d) * Math.min(sp, d); r.position.z += (dz / d) * Math.min(sp, d);
          r.rotation.y = Math.atan2(-dz, dx);
          if (u.legs) { u.legs[0].rotation.z = Math.sin(t * 7 + u.ph) * 0.5; u.legs[1].rotation.z = -Math.sin(t * 7 + u.ph) * 0.5; u.key.rotation.x += dt * 4; }
          if (u.arms) { u.arms[0].rotation.z = -Math.sin(t * 7 + u.ph) * 0.45; u.arms[1].rotation.z = Math.sin(t * 7 + u.ph) * 0.45; }
          if (u.headP) u.headP.rotation.y *= 0.9;
          if (u.model) { u.model.rotation.z = Math.sin(t * 7 + u.ph) * 0.035; u.model.position.y = Math.abs(Math.sin(t * 7 + u.ph)) * 0.03; }   // a wind-up waddle
        }
      }
    },
  };
}
