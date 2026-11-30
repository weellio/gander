// The Works (one running engine per background process) and the three sky
// stations calls go out to: the airship (web), the clock tower (connected tools)
// and the semaphore tower (network).
import { fitModel, gear, gearTeeth, modelWheel } from './kit.js';

// the modelled engine body and wheel; until they load, engines are built from shapes
let ENGINE = null, WHEEL = null;
export function setWorksModels(engine, wheel) { ENGINE = engine; WHEEL = wheel; }
import { THREE, MAT, GEO, mesh, box, rod, glow, makeLabel, flywheel, shadows, clamp } from './kit.js';

const TONE = { close: '#10B981', work: '#22d3ee', dim: '#9aa3b2', warn: '#F59E0B' };
const fmtUp = (ms) => { if (ms == null) return ''; const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24); return d > 0 ? `${d}d ${h % 24}h` : h > 0 ? `${h}h ${m % 60}m` : `${m}m`; };

function makeEngine(p, tone, hide) {
  const g = new THREE.Group();
  const lampMat = glow(tone, 1.5);
  g.add(box(MAT.darkIron, 0.66, 0.16, 0.5, 0, 0.08, 0));
  const block = mesh(GEO.cyl, MAT.copper, 0.24, 0.34, 0.24, -0.12, 0.34, 0); block.rotation.z = Math.PI / 2; g.add(block);
  g.add(box(MAT.iron, 0.1, 0.3, 0.3, -0.3, 0.3, 0));
  const wheel = flywheel(0.2); wheel.position.set(0.2, 0.36, 0.14); g.add(wheel);
  const wheel2 = flywheel(0.13, MAT.copper); wheel2.position.set(0.2, 0.36, -0.2); g.add(wheel2);
  const axle = mesh(GEO.cyl, MAT.iron, 0.04, 0.4, 0.04, 0.2, 0.36, -0.03); axle.rotation.x = Math.PI / 2; g.add(axle);
  const piston = box(MAT.brass, 0.22, 0.04, 0.04, 0.08, 0.36, 0.14); g.add(piston);
  const stack = mesh(GEO.cyl, MAT.iron, 0.07, 0.34, 0.07, -0.2, 0.62, -0.12); g.add(stack);
  const lamp = mesh(GEO.sphere, lampMat, 0.09, 0.09, 0.09, -0.3, 0.52, 0.12); g.add(lamp);
  const name = hide ? 'process' : String(p.plugin || p.name || 'process').replace(/\.exe$/i, '');
  const port = p.ports && p.ports.length ? ' :' + p.ports[0] : '';
  const plate = makeLabel({ h: 0.13, style: 'brass', max: 20 }); plate.userData.set(name + port, port ? '#7dd3fc' : '#f6e3b4');
  plate.position.set(0, 0.84, 0.1); g.add(plate);
  const up = makeLabel({ h: 0.09, style: 'bare', max: 12 }); up.userData.set(fmtUp(p.uptimeMs), '#cdbf9c'); up.position.set(0, 0.7, 0.1); g.add(up);
  const speed = (p.ports && p.ports.length ? 6.5 : p.attribution === 'plugin' ? 2.2 : 4) * (0.85 + ((p.pid || 0) % 7) * 0.05);
  const u = g.userData = { proc: p, wheel, wheel2, piston, lampMat, speed, phase: ((p.pid || 0) % 628) / 100, puffAt: 0, tone };
  // the modelled engine: its body from the model, a real flywheel and a gear on the shaft, the lamp kept
  if (ENGINE) {
    for (const c of [...g.children]) if (!c.isSprite && c !== lamp) g.remove(c);
    const body = fitModel(ENGINE, { length: 0.78, yaw: Math.PI / 2 }); body.position.set(-0.06, 0, 0); g.add(body);
    const hy = body.userData.size.y;
    u.wheel = WHEEL ? modelWheel(WHEEL, 0.46) : flywheel(0.22); u.wheel.position.set(0.3, 0.25, 0.24); g.add(u.wheel);
    u.wheel2 = gear(0.14, MAT.copper, 0.05); u.wheel2.position.set(0.3, 0.25, -0.24); g.add(u.wheel2);
    const ax = mesh(GEO.cyl, MAT.darkIron, 0.04, 0.5, 0.04, 0.3, 0.25, 0); ax.rotation.x = Math.PI / 2; g.add(ax);
    u.piston = new THREE.Object3D();
    lamp.position.set(-0.2, hy + 0.08, 0.14);
    plate.position.y = hy + 0.36; up.position.y = hy + 0.22;
    u.puffY = hy;
  }
  return g;
}

// clusters: from procgroups.buildClusters(). art: { tex, rect:[x,y,w,h], sheetW, sheetH } for the painted works front, or null.
export function makeWorks() {
  const root = new THREE.Group();
  const yard = new THREE.Group(); root.add(yard);
  let key = '', engines = [], width = 8, facade = null;
  const STACKS = [[0.49, 0.89], [0.585, 0.99], [0.703, 0.93]];   // chimney tops on the painting (x from left, y from ground)
  const FW = 7.8, HALL_H = 0.5;                 // how wide the painted front is, and how far up it the walls of the hall go
  let fh = 5;
  // The hall behind the painted front, so the Works has a body when seen from above or from the side.
  const hall = new THREE.Group(); root.add(hall);
  let hallHit = null;                         // the whole building answers a click: it opens Processes
  const ridge = new THREE.CylinderGeometry(0.5, 0.5, 1, 3).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2);   // a ridge roof: 1 long, 0.75 tall, 0.866 deep
  const winMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffc66b').multiplyScalar(1.4), toneMapped: false });
  function buildHall() {
    hall.traverse((m) => { if (m.isMesh && m.geometry !== GEO.box && m.geometry !== GEO.cyl && m.geometry !== ridge) m.geometry.dispose(); }); hall.clear();
    const W = FW * 0.9, H = fh * HALL_H, D = 4.4, z0 = -1.58, zc = z0 - D / 2, n = 3, rd = D / n;
    hall.add(box(MAT.stone, W + 1.2, 0.12, D + 0.9, 0, 0.06, zc));
    hall.add(box(MAT.brick, W, H, D, 0, 0.12 + H / 2, zc));
    hall.add(box(MAT.tin, W + 0.24, 0.14, D + 0.24, 0, 0.12 + H, zc));
    for (let i = 0; i < n; i++) hall.add(mesh(ridge, MAT.rust, W + 0.3, 1.0 / 0.75, rd / 0.866, 0, 0.19 + H + 1 / 3, z0 - rd * (i + 0.5)));
    // lit windows down both sides and along the back
    for (const sx of [-1, 1]) for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) hall.add(box(winMat, 0.06, 0.6, 0.5, sx * (W / 2 + 0.02), 0.9 + j * Math.max(0.9, H - 1.7), z0 - 0.6 - i * ((D - 1.2) / 3)));
    for (let i = 0; i < 7; i++) hall.add(box(winMat, 0.5, 0.6, 0.06, -W / 2 + 0.6 + i * ((W - 1.2) / 6), 0.12 + H * 0.55, z0 - D - 0.02));
    // the three chimneys of the painting, standing for real behind it
    for (const [fx, fy] of STACKS) { const top = fh * fy - 0.05, x = (fx - 0.5) * FW; hall.add(mesh(GEO.cyl, MAT.brick, 0.46, top, 0.46, x, top / 2, z0 - 0.4), mesh(GEO.cyl, MAT.iron, 0.56, 0.16, 0.56, x, top - 0.12, z0 - 0.4)); }
    // a copper tank on the roof, on iron legs, with its pipe down the side wall
    const tx = -W * 0.28, tz = zc - 0.7, ty = 0.12 + H + 1.0;
    hall.add(mesh(GEO.cyl, MAT.copper, 1.3, 1.3, 1.3, tx, ty + 1.25, tz), mesh(GEO.cyl, MAT.brass, 1.36, 0.08, 1.36, tx, ty + 0.75, tz), mesh(GEO.cyl, MAT.brass, 1.36, 0.08, 1.36, tx, ty + 1.75, tz));
    for (const [dx, dz] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]]) hall.add(box(MAT.iron, 0.09, 1.3, 0.09, tx + dx, ty, tz + dz));
    hall.add(mesh(GEO.cyl, MAT.copper, 0.14, H + 0.9, 0.14, -W / 2 - 0.14, (H + 0.9) / 2, zc - 0.7));
    shadows(hall);
    hallHit = box(new THREE.MeshBasicMaterial({ visible: false }), W + 0.4, H + 1.6, D + 1.4, 0, (H + 1.6) / 2, zc + 0.5); hall.add(hallHit);
  }
  buildHall();

  function setArt(art) {
    if (facade || !art || !art.tex) return;
    const t = art.tex.clone(); t.needsUpdate = true;
    t.repeat.set(art.rect[2] / art.sheetW, art.rect[3] / art.sheetH);
    t.offset.set(art.rect[0] / art.sheetW, 1 - (art.rect[1] + art.rect[3]) / art.sheetH);
    fh = FW * art.rect[3] / art.rect[2];
    const m = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.55, transparent: true, alphaTest: 0.4, roughness: 0.9 });
    facade = mesh(GEO.plane, m, FW, fh, 1, 0, fh / 2, -1.5);
    facade.receiveShadow = true;
    root.add(facade);
    buildHall();
  }

  function rebuild(clusters, hide) {
    yard.clear(); engines = [];
    const CX = 1.2, CZ = 1.25, ES = 1.4;
    let x = 0;
    const groups = [];
    for (const c of clusters) {
      const n = c.bots.length, cols = clamp(Math.ceil(Math.sqrt(n)), 1, 4), rows = Math.ceil(n / cols);
      const w = cols * CX + 0.3;
      groups.push({ c, cols, rows, w, x0: x });
      x += w + 0.25;
    }
    width = Math.max(FW, x - 0.25);
    const off = -(x - 0.25) / 2;
    const slab = box(MAT.stone, width + 0.8, 0.12, 7.2, 0, 0.06, 1.6); slab.receiveShadow = true; yard.add(slab);
    for (const g of groups) {
      const col = TONE[g.c.tone] || TONE.dim, depth = g.rows * CZ + 0.2, cx = off + g.x0 + g.w / 2;
      const pad = box(MAT.darkIron, g.w, 0.08, depth, cx, 0.16, -0.5 + depth / 2); pad.receiveShadow = true; yard.add(pad);
      // a glowing rail along the front edge in the group's colour, and its sign
      yard.add(box(glow(col, 1.2), g.w - 0.1, 0.03, 0.03, cx, 0.22, -0.5 + depth + 0.02));
      const title = hide ? (g.c.claudePid ? 'session' : g.c.key.startsWith('proj:') ? 'project' : g.c.title) : g.c.title;
      const sign = makeLabel({ h: 0.28, style: 'brass', max: 26 }); sign.userData.set(title, col); sign.position.set(cx, 2.0, -0.5 + depth / 2); yard.add(sign);
      const verdict = makeLabel({ h: 0.16, style: 'bare', max: 44 }); verdict.userData.set(hide ? String(g.c.verdict).replace(/:.*/, '') : g.c.verdict, col); verdict.position.set(cx, 1.74, -0.5 + depth / 2); yard.add(verdict);
      g.c.bots.forEach((p, i) => {
        const e = makeEngine(p, col, hide);
        e.position.set(off + g.x0 + 0.15 + (i % g.cols) * CX + CX / 2, 0.2, -0.5 + Math.floor(i / g.cols) * CZ + 0.6); e.scale.setScalar(ES);
        e.userData.cluster = g.c;
        yard.add(e); engines.push(e);
      });
    }
    // one sign for the whole place, readable from across the city
    const n = clusters.reduce((a, c) => a + c.bots.length, 0);
    const big = makeLabel({ h: 0.5, style: 'nixie', max: 30, minPx: 16, fog: false }); big.userData.set('THE WORKS  ' + n + (n === 1 ? ' engine' : ' engines'), '#ffcf7a');
    big.position.set(0, fh + 1.3, -1.4); yard.add(big);
    shadows(yard);
  }

  return {
    root,
    get width() { return width; },
    get engines() { return engines; },
    get hallHit() { return hallHit; },
    reskin() { key = ''; },
    setArt,
    // where shell-command pulses arrive (root-local)
    inlet() { return new THREE.Vector3(width / 2 - 0.2, 0.5, -1.2); },
    update(clusters, hide, time, dt, smoke, motion) {
      const k = (hide ? 'h' : 'n') + clusters.map((c) => c.key + ':' + c.tone + ':' + c.bots.map((b) => b.pid).join(',')).join('|');
      if (k !== key) { key = k; rebuild(clusters, hide); }
      if (!motion) return;
      const wp = new THREE.Vector3();
      for (const e of engines) {
        const u = e.userData, a = time * u.speed + u.phase;
        u.wheel.rotation.z = -a; u.wheel2.rotation.z = a * 1.6;
        u.piston.position.x = 0.02 + Math.cos(a) * 0.09;
        u.lampMat.color.set(u.tone).multiplyScalar(1.1 + 0.6 * Math.max(0, Math.sin(a * 0.5)));
        if (time > u.puffAt) {
          u.puffAt = time + 0.5 + Math.random() * 1.6;
          e.localToWorld(wp.set(-0.2, u.puffY || 0.82, -0.12));
          smoke.emit({ x: wp.x, y: wp.y, z: wp.z, vx: 0.08, vy: 0.5, life: 1.6, size: 0.1, grow: 0.34, a: 0.3, color: '#e6dfd2' });
        }
      }
      // the big stacks on the works itself: busier with more processes
      if (facade && Math.random() < dt * (2.5 + Math.min(engines.length, 30) * 0.22)) {
        const s = STACKS[(Math.random() * 3) | 0];
        root.localToWorld(wp.set(-FW / 2 + FW * s[0], fh * s[1], -1.45));
        smoke.emit({ x: wp.x + (Math.random() - 0.5) * 0.08, y: wp.y, z: wp.z, vx: 0.18 + Math.random() * 0.16, vy: 0.7 + Math.random() * 0.4, life: 5.5, size: 0.3, grow: 1.5, a: 0.5, color: '#d8d2c6', drag: 0.12 });
      }
    },
  };
}

// ── sky stations ─────────────────────────────────────────────────────────────
export const STATION_COLOR = { w: '#38bdf8', m: '#c084fc', n: '#fbbf24' };
const STATION_NAME = { w: 'WEB', m: 'TOOLS', n: 'NETWORK' };

function lattice(h, r0, r1, mat) {
  const g = new THREE.Group();
  const P = (k, y, r) => new THREE.Vector3(Math.cos(k * 2.094) * r, y, Math.sin(k * 2.094) * r);
  for (let k = 0; k < 3; k++) g.add(rod(mat, P(k, 0, r0), P(k, h, r1), 0.05));
  const steps = Math.max(2, Math.round(h / 1.4));
  for (let i = 0; i < steps; i++) {
    const y0 = (h * i) / steps, y1 = (h * (i + 1)) / steps, ra = r0 + (r1 - r0) * (i / steps), rb = r0 + (r1 - r0) * ((i + 1) / steps);
    for (let k = 0; k < 3; k++) { g.add(rod(mat, P(k, y0, ra), P(k + 1, y1, rb), 0.025)); g.add(rod(mat, P(k, y1, rb), P(k + 1, y1, rb), 0.025)); }
  }
  return g;
}

export function makeStation(kind) {
  const root = new THREE.Group();
  const col = STATION_COLOR[kind], gm = glow(col, 1);
  const label = makeLabel({ h: 0.42, style: 'nixie', max: 18, fog: false, minPx: 16 });
  const u = { kind, hot: 0, gm, spin: [], rings: [], count: -1 };
  let H = 7;                      // height of the part packets fly up to
  if (kind === 'w') {
    // a mooring mast with the airship riding above it
    H = 6.5;
    root.add(lattice(H, 0.5, 0.12, MAT.iron));
    const ship = new THREE.Group(); ship.position.y = H + 1.3; root.add(ship); u.ship = ship;
    const env = mesh(GEO.sphere, MAT.fabric, 4.4, 1.5, 1.5); ship.add(env);
    for (const x of [-1.1, 0, 1.1]) { const r = mesh(GEO.torus, MAT.brass, 1.5 * Math.sqrt(1 - (x / 2.25) ** 2), 1.5 * Math.sqrt(1 - (x / 2.25) ** 2), 1.2, x, 0, 0); r.rotation.y = Math.PI / 2; ship.add(r); }
    for (const [x, c] of [[-0.55, 0x8b5e3c], [0.55, 0x4f7f7a], [1.5, 0xa5522a], [-1.5, 0x4f7f7a]]) { const p = mesh(GEO.sphere, new THREE.MeshStandardMaterial({ color: c, roughness: 0.9 }), 0.9, 1.46 * Math.sqrt(1 - (x / 2.3) ** 2), 1.46 * Math.sqrt(1 - (x / 2.3) ** 2), x, 0, 0); ship.add(p); }
    ship.add(box(MAT.wood, 1.3, 0.34, 0.5, 0, -1.02, 0), box(MAT.brass, 1.36, 0.05, 0.56, 0, -0.84, 0));
    for (const x of [-0.5, 0.5]) for (const z of [0.2, -0.2]) ship.add(rod(MAT.woodDark, new THREE.Vector3(x, -0.85, z), new THREE.Vector3(x * 1.3, -0.5, z * 1.6), 0.015));
    for (const [y, rz] of [[0.5, 0], [-0.5, 0]]) { const f = box(MAT.rust, 0.7, 0.5, 0.04, -2.05, y, 0); f.rotation.z = rz; ship.add(f); }
    ship.add(box(MAT.rust, 0.7, 0.04, 1.0, -2.05, 0, 0));
    for (const z of [0.45, -0.45]) { const pr = flywheel(0.26, MAT.brass); pr.position.set(-0.75, -1.0, z); pr.rotation.y = Math.PI / 2; ship.add(pr); u.spin.push([pr, 'x', 14]); }
    const lamp = mesh(GEO.sphere, gm, 0.22, 0.22, 0.22, 0.2, -1.28, 0); ship.add(lamp);
    label.position.set(0, H + 3.0, 0);
  } else if (kind === 'm') {
    // the clock tower: the town clock, gears turning on its flanks, a whistle that blows when a tool is called
    H = 8;
    root.add(lattice(H - 2.3, 0.95, 0.55, MAT.iron));
    root.add(box(MAT.brick, 1.5, 2.0, 1.5, 0, H - 1.25, 0), box(MAT.brass, 1.72, 0.12, 1.72, 0, H - 2.28, 0), box(MAT.brass, 1.72, 0.12, 1.72, 0, H - 0.22, 0));
    root.add(mesh(GEO.cone, MAT.rust, 2.3, 1.4, 2.3, 0, H + 0.52, 0), mesh(GEO.sphere, MAT.brass, 0.22, 0.22, 0.22, 0, H + 1.26, 0));
    const fc = document.createElement('canvas'); fc.width = fc.height = 256;
    { const g = fc.getContext('2d'); g.fillStyle = '#fff0cc'; g.beginPath(); g.arc(128, 128, 126, 0, 6.3); g.fill(); g.strokeStyle = '#3a2a1a'; g.lineWidth = 9; g.beginPath(); g.arc(128, 128, 118, 0, 6.3); g.stroke();
      for (let i = 0; i < 12; i++) { const a = (i * Math.PI) / 6; g.lineWidth = i % 3 ? 5 : 11; g.beginPath(); g.moveTo(128 + Math.sin(a) * 92, 128 - Math.cos(a) * 92); g.lineTo(128 + Math.sin(a) * 110, 128 - Math.cos(a) * 110); g.stroke(); } }
    const ft = new THREE.CanvasTexture(fc); ft.colorSpace = THREE.SRGBColorSpace;
    const faceMat = new THREE.MeshBasicMaterial({ map: ft, color: new THREE.Color(1.15, 1.1, 1.0), toneMapped: false }), faceGeo = new THREE.CircleGeometry(0.62, 40);
    u.hands = [];
    for (let k = 0; k < 4; k++) {
      const side = new THREE.Group(); side.position.y = H - 1.25; side.rotation.y = (k * Math.PI) / 2; root.add(side);
      const face = new THREE.Mesh(faceGeo, faceMat); face.position.z = 0.77; side.add(face);
      side.add(mesh(GEO.torus, MAT.brass, 1.32, 1.32, 1.2, 0, 0, 0.77));
      const hh = new THREE.Group(), mh = new THREE.Group(); hh.position.z = mh.position.z = 0.79; side.add(hh, mh);
      hh.add(box(MAT.darkIron, 0.07, 0.34, 0.02, 0, 0.15, 0)); mh.add(box(MAT.darkIron, 0.045, 0.52, 0.02, 0, 0.24, 0.012));
      u.hands.push([hh, mh]);
    }
    // a train of three meshing gears under the clock, each turning against its neighbour
    { let x = -0.72, prev = 0, dir = 1; for (const r of [0.5, 0.3, 0.4]) { if (prev) x += (prev + r) * 0.9; const gw = gear(r, r === 0.3 ? MAT.copper : MAT.brass, 0.09); gw.position.set(x, H - 2.75, 0.42); root.add(gw); u.spin.push([gw, 'z', dir * 0.9 * (gearTeeth(0.5) / gearTeeth(r))]); prev = r; dir = -dir; } }
    root.add(mesh(GEO.cyl, MAT.brass, 0.12, 0.5, 0.12, 0.62, H + 0.1, 0.62), mesh(GEO.sphere, gm, 0.2, 0.2, 0.2, 0, H - 2.5, 0.86));
    u.vent = new THREE.Vector3(0.62, H + 0.45, 0.62);
    label.position.set(0, H + 2.0, 0);
  } else {
    // the semaphore tower: wooden arms on a mast that swing to a new sign when a call goes out
    H = 7;
    root.add(lattice(H, 0.8, 0.24, MAT.iron));
    root.add(box(MAT.wood, 1.1, 0.1, 1.1, 0, H, 0), mesh(GEO.cyl, MAT.darkIron, 0.12, 2.9, 0.12, 0, H + 1.45, 0));
    for (const [x, z] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) root.add(box(MAT.brass, 0.04, 0.5, 0.04, x, H + 0.3, z));
    root.add(mesh(GEO.sphere, gm, 0.24, 0.24, 0.24, 0, H + 3.0, 0));
    u.arms = [];
    for (const [y, side, a0] of [[H + 2.5, 1, 0.6], [H + 2.5, -1, -0.3], [H + 1.6, 1, -0.8]]) {
      const piv = new THREE.Group(); piv.position.set(0, y, 0.12); piv.rotation.z = a0;
      piv.add(box(MAT.wood, 1.3, 0.13, 0.05, side * 0.65, 0, 0), box(MAT.rust, 0.36, 0.34, 0.06, side * 1.2, 0, 0), box(MAT.white, 0.1, 0.34, 0.07, side * 1.2, 0, 0), mesh(GEO.sphere, MAT.brass, 0.16, 0.16, 0.12, 0, 0, 0));
      root.add(piv); u.arms.push({ piv, goal: a0 });
    }
    u.nextSign = 0;
    label.position.set(0, H + 3.7, 0);
  }
  root.add(label);
  shadows(root, true, false);
  const tmp = new THREE.Color(), vp = new THREE.Vector3();
  if (kind === 'w') u.vent = new THREE.Vector3(-0.75, H + 0.25, 0);
  return {
    root, kind, height: H,
    pulse() { u.hot = 1; u.nextSign = 0; },
    setCount(n) { if (n !== u.count) { u.count = n; label.userData.set(STATION_NAME[kind] + (n ? '  ' + n : ''), col); } },
    update(time, dt, motion, smoke) {
      u.hot = Math.max(0, u.hot - dt * 0.45);
      gm.color.copy(tmp.set(col)).multiplyScalar(0.9 + u.hot * 2.6 + 0.2 * Math.sin(time * 2));
      if (u.hands) { const d = new Date(), m = d.getMinutes() + d.getSeconds() / 60, h = (d.getHours() % 12) + m / 60; for (const [hh, mh] of u.hands) { hh.rotation.z = -(h / 12) * Math.PI * 2; mh.rotation.z = -(m / 60) * Math.PI * 2; } }
      if (!motion) return;
      for (const [o, ax, sp] of u.spin) o.rotation[ax] += dt * sp * (1 + u.hot * 2);
      if (u.ship) { u.ship.position.y = H + 1.3 + Math.sin(time * 0.7) * 0.14; u.ship.rotation.z = Math.sin(time * 0.5) * 0.03; u.ship.rotation.y = Math.sin(time * 0.23) * 0.12; }
      if (u.arms) {
        if (time > u.nextSign) { u.nextSign = time + (u.hot > 0.1 ? 0.7 : 5 + Math.random() * 6); for (const a of u.arms) a.goal = (((Math.random() * 8) | 0) - 4) * (Math.PI / 4); }
        for (const a of u.arms) a.piv.rotation.z += (a.goal - a.piv.rotation.z) * (1 - Math.exp(-7 * dt));
      }
      // a call that lands here shows as a burst of steam in the station's colour
      if (u.vent && smoke && u.hot > 0.5 && Math.random() < dt * 34) {
        root.localToWorld(vp.copy(u.vent));
        smoke.emit({ x: vp.x, y: vp.y, z: vp.z, vx: (Math.random() - 0.5) * 0.5, vy: 1.3 + Math.random() * 0.8, vz: (Math.random() - 0.5) * 0.5, life: 2.6, size: 0.2, grow: 1.1, a: 0.55, color: col, drag: 0.5 });
      }
    },
  };
}


// ── the train: a small engine and one wagon, +X forward ─────────────────────
// It carries what a room sends out to the world, along the viaduct to a station and back.
export function makeTrain() {
  const root = new THREE.Group(), b = new THREE.Group(); root.add(b); b.scale.setScalar(1.55);
  const lamp = glow('#ffd98a', 1.7), cargo = glow('#ffd98a', 1.5), wheels = [];
  const lie = (m) => { m.rotation.z = Math.PI / 2; return m; };
  b.add(box(MAT.darkIron, 1.5, 0.1, 0.54, 0, 0.3, 0));
  b.add(lie(mesh(GEO.cyl, MAT.copper, 0.5, 0.92, 0.5, 0.2, 0.62, 0)));
  for (const x of [-0.14, 0.2, 0.56]) b.add(lie(mesh(GEO.cyl, MAT.brass, 0.535, 0.05, 0.535, x, 0.62, 0)));
  b.add(mesh(GEO.cyl, MAT.darkIron, 0.16, 0.36, 0.16, 0.46, 1.02, 0), mesh(GEO.cyl, MAT.brass, 0.25, 0.07, 0.25, 0.46, 1.22, 0), mesh(GEO.sphere, MAT.brass, 0.22, 0.22, 0.22, 0.08, 0.88, 0));
  b.add(box(MAT.rust, 0.52, 0.66, 0.56, -0.5, 0.66, 0), box(MAT.brass, 0.66, 0.05, 0.66, -0.5, 1.01, 0), box(lamp, 0.03, 0.2, 0.3, -0.235, 0.78, 0));
  b.add(mesh(GEO.sphere, lamp, 0.17, 0.17, 0.17, 0.7, 0.66, 0), box(MAT.darkIron, 0.1, 0.2, 0.5, 0.8, 0.26, 0));
  b.add(box(MAT.darkIron, 0.24, 0.04, 0.05, -0.86, 0.32, 0), box(MAT.darkIron, 0.92, 0.08, 0.5, -1.42, 0.3, 0), box(MAT.wood, 0.84, 0.26, 0.48, -1.42, 0.46, 0), box(cargo, 0.5, 0.26, 0.32, -1.42, 0.7, 0));
  for (const x of [-0.48, 0.02, 0.5, -1.7, -1.14]) for (const z of [0.29, -0.29]) { const w = flywheel(0.17, MAT.brass); w.position.set(x, 0.17, z); b.add(w); wheels.push(w); }
  shadows(root, true, false);
  const self = {
    root, busy: false, vent: new THREE.Vector3(0.46 * 1.55, 1.3 * 1.55, 0),
    setColor(c) { cargo.color.set(c).multiplyScalar(1.9); },
    spin(d) { for (const w of wheels) w.rotation.z -= d; if (self.axles) for (const w of self.axles) w.rotation.z -= d * w.userData.k; if (self.model) self.model.position.y = self.lift + Math.abs(Math.sin(performance.now() * 0.02)) * 0.01; },
    // a real model in place of the parts above; a lantern in the load's colour rides on the tender
    // The body has no wheels of its own: ten modelled wheels are hung under it, each on its own axle, so they turn.
    skin(src, fit, wheelSrc) {
      if (self.model || !src) return;
      const m = fitModel(src, fit); self.model = m;
      self.lift = wheelSrc ? 0.2 : 0; m.position.y = self.lift;
      b.visible = false; root.add(m);
      const sz = m.userData.size;
      self.axles = [];
      if (wheelSrc) for (const [fx, d] of fit.wheels || []) for (const z of [fit.gauge || 0.36, -(fit.gauge || 0.36)]) {
        const w = modelWheel(wheelSrc, d); w.position.set(fx * sz.x, d / 2, z); w.userData.k = 0.52 / d; root.add(w); self.axles.push(w);
      }
      const lantern = mesh(GEO.sphere, cargo, 0.16, 0.16, 0.16, -sz.x * 0.44, sz.y * 0.62 + self.lift, 0); root.add(lantern);
      self.vent.set(sz.x * (fit.vent ? fit.vent[0] : 0.3), sz.y * (fit.vent ? fit.vent[1] : 1.0) + self.lift, 0);
      shadows(root, true, false);
    },
  };
  return self;
}
