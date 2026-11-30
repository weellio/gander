// The Tower view in 3D: a machine city in the round. The towers stand in a ring
// that faces inward, and the camera pivots from the middle, so whatever it looks
// at is large. Every project is a tower of open rooms, every agent a goose at
// work in one, every background process a running engine in the Works, and every
// call that leaves the machine a canister in a copper pipe and a train to a sky
// station and back. Geese travel: a new sub-agent rides the elevator up from the
// hall that sent it, and slides down the pole when it checks out.
//
//   const city = createCity(canvas, { overlay })
//   city.setArt({ rooms, sprites, backdrop })
//   city.setData({ rooms, layout, clusters, sky, hide, aliases, motion, counts, clock })
//   city.signal(kind, roomId) / city.ship(towerId)
//   city.frame(timeMs, W, H)        // the clock is handed in: live view and time-lapse use the same code
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { loadCityModels, MODEL_FIT } from './models.js';
import { THREE, S, DEPTH, MAT, GEO, TEX, dressMaterials, paintMaterials, paintMetals, mesh, box, rod, glow, makeLabel, makeParticles, makePath, pipeRun, beam, fuse, flywheel, gear, gearTeeth, reliefFromPaint, fitModel, modelWheel, shadows, clamp, lerp, damp } from './kit.js';
import { makeGoose, setGooseModel } from './goose.js';
import { makeWorks, makeStation, makeTrain, setWorksModels, STATION_COLOR } from './works.js';
import { makeScenery, makePlaza } from './scenery.js';
import { ATLAS } from '../tower-atlas.js';
import { U, labelFor, hotScore } from '../tower-model.js';
import { STATE_COLORS, STATE_LABEL } from '../states.js';

const ZP = -DEPTH / 2 - 0.55;                 // the pipe lane behind a tower (tower-local z)
const GAP = 2.6;                              // between neighbours on the ring
const BACK = 10, LIFT = 2;                    // each rear row stands this much further out and higher
const RAILY = 3.2, MAINY = RAILY - 0.62;      // the viaduct's deck, and the steam main slung under it
// where in a room each kind of work happens (fraction of its width), and which way the goose faces there
const SPOT = { idle: [0.5, 0], thinking: [0.5, 0], coding: [0.3, 1], reading: [0.6, 1], running: [0.2, -1], searching: [0.72, 1], spawning: [0.8, 1], testing: [0.54, 1], error: [0.5, 0], done: [0.5, 0], awaiting: [0.84, 0] };
const WORKING = new Set(['thinking', 'coding', 'running', 'reading', 'testing', 'spawning', 'searching']);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const dirOf = (a) => V(Math.sin(a), 0, -Math.cos(a));

export function createCity(canvas, opts = {}) {
  const overlay = !!opts.overlay;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: overlay, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.95;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  dressMaterials();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.3, 600);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  if (!overlay) scene.fog = new THREE.FogExp2(0x8fa3ad, 0.0034);

  let composer = null, bloom = null;
  if (!overlay) {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.6, 1.0);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
  }

  // ── light, sky, scenery ────────────────────────────────────────────────────
  const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x4a3b2c, 0.8); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0d6, 1.9);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  const skyCanvas = document.createElement('canvas'); skyCanvas.width = 4; skyCanvas.height = 256;
  const skyTex = new THREE.CanvasTexture(skyCanvas); skyTex.colorSpace = THREE.SRGBColorSpace;
  if (!overlay) scene.background = skyTex;
  const ground = mesh(GEO.plane, new THREE.MeshStandardMaterial({ color: 0xb9b2a8, map: TEX.cobble(), roughness: 0.78, metalness: 0.15 }), 600, 600, 1);
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; if (!overlay) scene.add(ground);
  const scenery = overlay ? null : makeScenery(); if (scenery) scene.add(scenery.root);
  const plaza = makePlaza(); scene.add(plaza.root);
  const roomLights = [];
  for (let i = 0; i < 8; i++) { const l = new THREE.PointLight(0xffc98a, 0, 6.5, 1.7); scene.add(l); roomLights.push(l); }

  const world = new THREE.Group(); scene.add(world);
  const ringG = new THREE.Group(); world.add(ringG);            // the mains and the stations' pipes
  const smoke = makeParticles(1600, false), sparks = makeParticles(1400, true);
  scene.add(smoke.points, sparks.points);
  const works = makeWorks();
  const stations = { w: makeStation('w'), m: makeStation('m'), n: makeStation('n') };
  for (const k of Object.keys(stations)) world.add(stations[k].root);
  const PKT_MAX = 600;
  const pktMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), PKT_MAX);
  pktMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); pktMesh.frustumCulled = false; pktMesh.count = 0;
  pktMesh.setColorAt(0, new THREE.Color(1, 1, 1));
  scene.add(pktMesh);
  const trains = []; for (let i = 0; i < 8; i++) { const tr = makeTrain(); tr.root.visible = false; scene.add(tr.root); trains.push(tr); }
  const tmpW = new THREE.Vector3();
  loadCityModels().then((m) => {
    models = m;
    setWorksModels(m.engine, m.wheel); works.reskin();
    for (const tr of trains) tr.skin(m.train, MODEL_FIT.train, m.wheel);
    plaza.setModels(m, MODEL_FIT);
    if (m.goose) { setGooseModel(m.goose); for (const v of views.values()) v.g.removeFromParent(); views.clear(); }
    layoutKey = ''; setData({});          // rooms are rebuilt with the modelled goose and furniture
  });
  const packets = [], travellers = [];
  const banners = new Map();

  const art = { rooms: null, sprites: null, backdrop: null, ground: null, skyline: null };
  let models = null;                         // the loaded 3D models, once they arrive
  const roomTex = new Map();
  const views = new Map();                   // room id -> view
  const slots = new Map();                   // tower id (or 'works') -> its place on the ring
  let data = { rooms: [], layout: { cells: new Map(), towers: [] }, clusters: [], sky: null, hide: false, aliases: null, motion: true, counts: {} };
  let layoutKey = '', known = null, R = 18, span = 1, full = false, mainY = 9, stationAng = {}, geoArc = null, railR = 23, leaks = [];
  let last = 0, now = 0, skyKey = '', nightK = 0;
  const haze = new THREE.Color(0x8fa3ad);

  function setArt(a) {
    for (const k of ['rooms', 'sprites', 'backdrop']) {
      if (!a[k] || art[k]) continue;
      const t = new THREE.Texture(a[k]); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; t.anisotropy = 8;
      art[k] = t;
    }
    if (art.sprites && ATLAS.sprites && ATLAS.sprites.works) works.setArt({ tex: art.sprites, rect: ATLAS.sprites.works, sheetW: art.sprites.image.width, sheetH: art.sprites.image.height });
    if (art.backdrop && scenery) scenery.setBackdrop(art.backdrop);
    const aniso = renderer.capabilities.getMaxAnisotropy();
    if (a.mats) paintMaterials(a.mats, aniso);
    if (a.metals) paintMetals(a.metals, aniso);
    if (a.ground && !art.ground) {
      const t = new THREE.Texture(a.ground); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(120, 120); t.anisotropy = aniso; t.needsUpdate = true;
      art.ground = t; ground.material.map = t; ground.material.color.set(0x8d97a2); ground.material.roughness = 0.82; ground.material.metalness = 0.02; reliefFromPaint(ground.material, 0.09);
    }
    if (a.skyline && !art.skyline && scenery) { const t = new THREE.Texture(a.skyline); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; art.skyline = t; scenery.setSkyline(t); }
    layoutKey = '';
  }
  function wallTexture(kind, hall) {
    if (!art.rooms) return null;
    const k = (hall ? 'h:' : 'r:') + kind;
    if (roomTex.has(k)) return roomTex.get(k);
    const rect = (hall ? ATLAS.halls : ATLAS.rooms)[kind]; if (!rect) return null;
    const t = art.rooms.clone(); t.needsUpdate = true;
    const iw = art.rooms.image.width, ih = art.rooms.image.height;
    t.repeat.set(rect[2] / iw, rect[3] / ih); t.offset.set(rect[0] / iw, 1 - (rect[1] + rect[3]) / ih);
    roomTex.set(k, t);
    return t;
  }

  // ── one room (tower-local: x across, y up, +z toward the middle of the ring) ──
  function makeRoomView(room, cell) {
    const w = cell.w * S, h = cell.h * S, g = new THREE.Group();
    const tex = wallTexture(cell.kind, cell.hall);
    const wallMat = new THREE.MeshStandardMaterial({ color: tex ? 0xffffff : 0x6b4a2e, map: tex, emissiveMap: tex, emissive: tex ? 0xffffff : 0x3a2412, emissiveIntensity: 0.1, roughness: 0.95 });
    g.add(mesh(GEO.plane, wallMat, w, h, 1, 0, h / 2, -DEPTH / 2 + 0.02));
    g.add(box(MAT.wood, w, 0.09, DEPTH, 0, 0.045, 0));
    g.add(box(MAT.woodDark, w + 0.16, 0.12, 0.14, 0, 0, DEPTH / 2));
    for (const sx of [-1, 1]) {
      const outer = cell.hall || (sx < 0 ? cell.col === 0 : cell.col !== 0);
      g.add(box(MAT.brass, 0.07, h, 0.07, sx * (w / 2 - 0.035), h / 2, DEPTH / 2 - 0.04));
      if (outer) { g.add(box(MAT.tin, 0.07, 0.72, DEPTH, sx * (w / 2 - 0.035), 0.45, 0)); g.add(box(MAT.glass, 0.03, h - 0.85, DEPTH - 0.1, sx * (w / 2 - 0.035), 0.82 + (h - 0.85) / 2, 0)); }
      g.add(box(MAT.woodDark, 0.09, h, 0.09, sx * (w / 2 - 0.045), h / 2, -DEPTH / 2 + 0.06));
    }
    const X = (f) => -w / 2 + w * f;
    const screenMat = glow('#10B981', 0.4);
    // each piece of furniture is a model when it has loaded, and the plain part built here until then
    const M = models || {}, place = (k, x, z, ry) => { const hh = fitModel(M[k], MODEL_FIT[k]); hh.position.set(x, 0.09, z); hh.rotation.y = ry; g.add(hh); return hh; };
    if (M.console) { const cx = X(0.3) + 0.72, hh = place('console', cx, 0.0, Math.PI + 0.93); g.add(mesh(GEO.sphere, screenMat, 0.09, 0.09, 0.09, cx, 0.09 + hh.userData.size.y + 0.08, 0.05)); }
    else { const cx = X(0.3) + 0.6;
      g.add(mesh(GEO.cyl, MAT.brass, 0.09, 0.62, 0.09, cx, 0.4, 0.15), mesh(GEO.cyl, MAT.iron, 0.34, 0.05, 0.34, cx, 0.11, 0.15), box(MAT.woodDark, 0.5, 0.04, 0.34, cx - 0.06, 0.72, 0.15));
      const head = new THREE.Group(); head.position.set(cx + 0.08, 0.96, 0.15); head.rotation.y = -0.9; head.rotation.x = -0.12;
      head.add(box(MAT.brass, 0.48, 0.36, 0.07, 0, 0, 0), box(MAT.darkIron, 0.42, 0.3, 0.02, 0, 0, 0.04), mesh(GEO.plane, screenMat, 0.38, 0.26, 1, 0, 0, 0.055)); g.add(head); }
    let lever;
    let leverAxis = 'z', leverK = 1;
    if (M.lever) { const hh = place('lever', X(0.2) - 0.6, 0.1, -Math.PI / 2); lever = hh.children[0].getObjectByName('arm') || new THREE.Object3D(); leverAxis = 'x'; leverK = -0.55; }
    else {
      g.add(box(MAT.iron, 0.2, 0.16, 0.26, X(0.2) - 0.5, 0.17, 0.15));
      lever = new THREE.Group(); lever.position.set(X(0.2) - 0.5, 0.25, 0.15);
      lever.add(mesh(GEO.cyl, MAT.brass, 0.045, 0.62, 0.045, 0, 0.31, 0), mesh(GEO.sphere, glow('#ef4444', 0.9), 0.11, 0.11, 0.11, 0, 0.64, 0)); g.add(lever);
    }
    const flaskMats = [];
    if (M.bench) place('bench', X(0.54) + 0.66, 0.0, -Math.PI / 2);
    else {
      g.add(box(MAT.woodDark, 0.66, 0.05, 0.36, X(0.54) + 0.62, 0.55, 0.15), box(MAT.iron, 0.04, 0.46, 0.04, X(0.54) + 0.34, 0.32, 0.15), box(MAT.iron, 0.04, 0.46, 0.04, X(0.54) + 0.9, 0.32, 0.15), box(MAT.brass, 0.6, 0.03, 0.03, X(0.54) + 0.62, 0.3, 0.3));
      for (let i = 0; i < 3; i++) { const m = glow('#57e389', 0.35); flaskMats.push(m); g.add(mesh(GEO.sphere, m, 0.13, 0.15, 0.13, X(0.54) + 0.44 + i * 0.18, 0.64, 0.15), mesh(GEO.cyl, MAT.glass, 0.05, 0.12, 0.05, X(0.54) + 0.44 + i * 0.18, 0.76, 0.15)); }
    }
    if (M.horn) place('horn', X(0.8) + 0.62, 0.1, -0.93);
    else { const horn = mesh(GEO.cone, MAT.brass, 0.3, 0.36, 0.3, X(0.8) + 0.5, 0.95, 0.15); horn.rotation.z = Math.PI / 2 + 0.2; g.add(horn, mesh(GEO.cyl, MAT.copper, 0.04, 0.9, 0.04, X(0.8) + 0.62, 0.5, 0.15)); }
    const rings = [];
    for (let i = 0; i < 3; i++) { const r = mesh(GEO.torus, new THREE.MeshBasicMaterial({ color: STATE_COLORS.spawning || '#f59e0b', transparent: true, opacity: 0, toneMapped: false }), 0.3, 0.3, 0.3, X(0.8) + 0.3, 0.98, 0.15); r.rotation.y = Math.PI / 2; g.add(r); rings.push(r); }
    const beaconMat = glow('#888888', 1);
    g.add(box(beaconMat, w - 0.5, 0.05, 0.05, 0.12, h - 0.07, DEPTH / 2 + 0.02));
    g.add(mesh(GEO.cyl, MAT.iron, 0.1, 0.06, 0.1, -w / 2 + 0.2, h - 0.12, DEPTH / 2 - 0.05), mesh(GEO.sphere, beaconMat, 0.15, 0.15, 0.15, -w / 2 + 0.2, h - 0.24, DEPTH / 2 - 0.05));
    const plate = makeLabel({ h: 0.22, style: 'brass', max: 30 }); plate.position.set(0, 0.2, DEPTH / 2 + 0.22); g.add(plate);
    const ticker = makeLabel({ h: 0.17, style: 'nixie', max: 30, minPx: 13 }); ticker.position.set(0.1, h - 0.24, DEPTH / 2 + 0.1); g.add(ticker);
    const bang = makeLabel({ h: 0.5, style: 'bare', max: 3 }); bang.position.set(0, h - 0.5, DEPTH / 2 - 0.2); bang.visible = false; g.add(bang);
    let fluid = null, fluidMat = null;
    if (cell.hall) {
      g.add(mesh(GEO.cyl, MAT.glass, 0.13, h - 0.5, 0.13, -w / 2 - 0.16, h / 2, DEPTH / 2 - 0.1), mesh(GEO.cyl, MAT.brass, 0.17, 0.08, 0.17, -w / 2 - 0.16, 0.24, DEPTH / 2 - 0.1), mesh(GEO.cyl, MAT.brass, 0.17, 0.08, 0.17, -w / 2 - 0.16, h - 0.24, DEPTH / 2 - 0.1));
      fluidMat = glow('#38bdf8', 1.2);
      fluid = mesh(GEO.cyl, fluidMat, 0.09, 1, 0.09, -w / 2 - 0.16, 0.3, DEPTH / 2 - 0.1); g.add(fluid);
    }
    const goose = makeGoose((room.id.length * 7 + room.id.charCodeAt(room.id.length - 1)) % 13);
    goose.root.position.set(0, 0.09, 0.5); goose.root.scale.setScalar(1.3); g.add(goose.root);
    goose.place(X(0.5));
    const hit = box(new THREE.MeshBasicMaterial({ visible: false }), w, h, DEPTH, 0, h / 2, 0); hit.userData.roomId = room.id; g.add(hit);
    shadows(g);
    return { id: room.id, g, w, h, cell, wallMat, screenMat, lever, leverAxis, leverK, flaskMats, rings, beaconMat, plate, ticker, bang, fluid, fluidMat, goose, hit, X, lit: 0, line: null, state: null, born: -1, fx: 0, flash: 0, away: false, gone: false };
  }

  // a point given in a room's own coordinates, in the world
  const wp = (v, x, y, z, out = V(0, 0, 0)) => v.g.localToWorld(out.set(x, y, z));
  // particles are born in room coordinates and fly in the world: turn the velocity with the tower
  const tq = new THREE.Quaternion(), tv = V(0, 0, 0);
  function emit(sys, v, o) {
    wp(v, o.x, o.y, o.z || 0, tv);
    const vel = V(o.vx || 0, o.vy || 0, o.vz || 0).applyQuaternion(v.g.parent.getWorldQuaternion(tq));
    sys.emit({ ...o, x: tv.x, y: tv.y, z: tv.z, vx: vel.x, vy: vel.y, vz: vel.z });
  }

  // ── the ring ───────────────────────────────────────────────────────────────
  function rebuild() {
    const { layout } = data;
    for (const s of slots.values()) world.remove(s.g);
    slots.clear(); ringG.traverse((m) => { if (m.isMesh && m.userData.own) m.geometry.dispose(); }); ringG.clear();
    for (let i = travellers.length - 1; i >= 0; i--) { travellers[i].goose.root.removeFromParent(); if (travellers[i].onDone) travellers[i].onDone(); }
    travellers.length = 0;
    const worksClusters = data.clusters.filter((c) => c.key !== 'orphan');
    const worksOn = worksClusters.length > 0;
    // who stands on the ring, in order: the Works, then each tower
    // Who stands where. The front ring holds the Works and every tower with someone still in it. A tower whose
    // work is over steps back onto a terrace behind, so a long day reads as a town and not as one long row.
    const rowOf = rowsFor(layout.towers);
    const items = [];
    if (worksOn) items.push({ id: 'works', w: works.width + 1.2, row: 0 });
    let top = 3;
    for (const t of layout.towers) { const row = rowOf.get(t.id) || 0; items.push({ id: t.id, w: t.w * S + 1.8, t, row }); for (const id of t.ids) { const c = layout.cells.get(id); if (c) top = Math.max(top, -c.y * S + (row ? LIFT : 0)); } }
    const front = items.filter((i) => !i.row), rear = items.filter((i) => i.row), gap = rear.length ? GAP + 1.6 : GAP;
    const total = front.reduce((a, i) => a + i.w + gap, 0) || 10;
    R = Math.max(15, total / (2 * Math.PI));
    full = total > 2 * Math.PI * R * 0.82;
    if (full) R = total / (2 * Math.PI);
    span = total / R;
    mainY = top + 2.6;
    railR = R + 4.8;
    plaza.layout(R);
    const bounds = [];                          // the gaps between front neighbours: a rear tower shows best through one
    { let acc = -total / 2; if (!full) bounds.push(acc / R);
      for (const it of front) { it.ang = (acc + (it.w + gap) / 2) / R; it.rad = R; it.lift = 0; acc += it.w + gap; bounds.push(acc / R); } }
    { const room = full ? 2 * Math.PI : Math.max(span, 1.3) + 0.5, q = rear.slice(); let row = 1;
      while (q.length) {
        const rad = R + BACK * row, line = []; let used = 0;
        while (q.length && (!line.length || (used + q[0].w + 1.4) / rad <= room)) { used += q[0].w + 1.4; line.push(q.shift()); }
        if (row === 1 && line.length <= bounds.length) line.forEach((it, j) => { it.ang = bounds[Math.min(bounds.length - 1, Math.floor(((j + 0.5) * bounds.length) / line.length))]; });
        else { const pad = Math.max(0, (room * rad - used) / line.length); let a = -(used + pad * line.length) / 2 + (row % 2 ? 0 : 1.2); for (const it of line) { it.ang = (a + (it.w + 1.4 + pad) / 2) / rad; a += it.w + 1.4 + pad; } }
        for (const it of line) { it.rad = rad; it.lift = LIFT * row; }
        row++;
      } }

    const stiltY = U.stilt * S;
    let lampN = 0;
    for (const it of items) {
      const ang = it.ang, lift = it.lift;
      const g = new THREE.Group(); g.position.copy(dirOf(ang).multiplyScalar(it.rad)).setY(lift); g.rotation.y = -ang; world.add(g);
      const slot = { g, ang, rad: it.rad, lift, w: it.w, top: 4, id: it.id, cage: null, cageY: 0, statics: [] };
      slots.set(it.id, slot);
      if (it.id === 'works') { g.add(works.root); works.root.position.set(0, 0, 0.9); slot.top = 7; slot.inlet = works.inlet().add(works.root.position); continue; }
      const t = it.t, tw = t.w * S, tcx = (t.x + t.w / 2) * S;
      slot.tcx = tcx; slot.tw = tw;
      const add = (o) => { g.add(o); slot.statics.push(o); return o; };
      if (lift) { add(box(MAT.stone, it.w + 1.7, lift, 6.6, 0, -lift / 2, 0.5)); add(box(MAT.brick, it.w + 1.7, 0.3, 0.3, 0, 0.15, 3.65)); }
      add(box(MAT.woodDark, tw + 0.3, 0.16, DEPTH + 0.3, 0, stiltY - 0.08, 0));
      const legs = Math.max(2, Math.round(tw / 3) + 1);
      for (let i = 0; i < legs; i++) {
        const lx = -tw / 2 + 0.12 + (tw - 0.24) * (i / (legs - 1));
        for (const z of [DEPTH / 2 - 0.1, -DEPTH / 2 + 0.1]) add(box(MAT.wood, 0.16, stiltY, 0.16, lx, stiltY / 2, z));
        if (i < legs - 1) { const nx = -tw / 2 + 0.12 + (tw - 0.24) * ((i + 1) / (legs - 1)); for (const z of [DEPTH / 2 - 0.1, -DEPTH / 2 + 0.1]) { add(rod(MAT.woodDark, V(lx, 0.1, z), V(nx, stiltY - 0.2, z), 0.04)); add(rod(MAT.woodDark, V(nx, 0.1, z), V(lx, stiltY - 0.2, z), 0.04)); } }
      }
      const tops = new Map(), floors = new Map();
      let ttop = stiltY;
      for (const id of t.ids) {
        const c = layout.cells.get(id); if (!c) continue;
        const k = c.stack || 0, e = tops.get(k) || { y: 0, a: Infinity, b: -Infinity }, cy = -c.y * S;
        if (cy >= e.y - 0.01) { if (cy > e.y + 0.01) { e.a = Infinity; e.b = -Infinity; } e.y = cy; e.a = Math.min(e.a, c.x * S - tcx); e.b = Math.max(e.b, (c.x + c.w) * S - tcx); }
        tops.set(k, e); ttop = Math.max(ttop, cy);
        const fy = -(c.y + c.h) * S; if (!floors.has(fy)) floors.set(fy, []); floors.get(fy).push(id);
      }
      slot.top = ttop + 1.6;
      for (const e of tops.values()) {
        const rw = e.b - e.a + 0.5, rc = (e.a + e.b) / 2, rh = 1.05;
        const shape = new THREE.Shape(); shape.moveTo(-rw / 2, 0); shape.lineTo(rw / 2, 0); shape.lineTo(rw * 0.22, rh); shape.lineTo(-rw * 0.22, rh); shape.closePath();
        const roof = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: DEPTH + 0.5, bevelEnabled: false }), MAT.rust);
        roof.position.set(rc, e.y + 0.02, -DEPTH / 2 - 0.25); add(roof);
        add(box(MAT.tin, rw + 0.1, 0.07, DEPTH + 0.6, rc, e.y + 0.04, 0));
        for (const dx of [-rw * 0.24, 0, rw * 0.24]) add(mesh(GEO.sphere, glow('#ffc66b', 1.5), 0.15, 0.19, 0.15, rc + dx, e.y - 0.13, DEPTH / 2 + 0.3));
        const ch = add(box(MAT.brick, 0.34, 1.3, 0.34, rc + rw * 0.3, e.y + 1.2, -0.5)); ch.userData.chimney = t.id;
        const vane = flywheel(0.26, MAT.brass); vane.position.set(rc - rw * 0.12, e.y + rh + 0.55, 0); vane.userData.spinY = 1.4; add(vane); add(mesh(GEO.cyl, MAT.iron, 0.03, 0.5, 0.03, rc - rw * 0.12, e.y + rh + 0.25, 0));
      }
      const root = data.rooms.find((r) => r.id === t.id);
      const board = makeLabel({ h: 0.62, style: 'brass', max: 26, minPx: 17 }); board.userData.set(root ? labelFor(root, data.hide, data.aliases) : t.name || '');
      board.position.set(0, stiltY * 0.5, DEPTH / 2 + 0.35); add(board);
      const lp = tw / 2 + 1.5;
      if (models && models.lamp) { const hh = fitModel(models.lamp, MODEL_FIT.lamp); hh.position.set(lp, 0, DEPTH / 2 + 1.4); add(hh); add(mesh(GEO.sphere, glow('#ffc66b', 1.7), 0.13, 0.16, 0.13, lp, hh.userData.size.y * (MODEL_FIT.lamp.flame || 0.86), DEPTH / 2 + 1.4)); }
      else { add(mesh(GEO.cyl, MAT.darkIron, 0.07, 2.1, 0.07, lp, 1.05, DEPTH / 2 + 1.4)); add(mesh(GEO.sphere, glow('#ffc66b', 1.5), 0.26, 0.3, 0.26, lp, 2.2, DEPTH / 2 + 1.4)); }
      if (lampN++ < 5) { const l = new THREE.PointLight(0xffc46b, 5, 7, 1.8); l.position.set(lp, 2.2, DEPTH / 2 + 1.5); l.userData.lamp = true; add(l); }
      // the drive shaft: a gear at every floor, turning as fast as that floor is working
      const sx2 = tw / 2 + 0.34;
      add(mesh(GEO.cyl, MAT.iron, 0.08, ttop - 0.2, 0.08, sx2, (ttop + 0.2) / 2, DEPTH / 2 - 0.3));
      for (const [fy, ids] of floors) {
        // a train of three meshing gears at every floor: brass on the shaft, copper idler, brass above
        let gy = fy + 0.72, prev = 0, dir = 1;
        for (const r of [0.34, 0.2, 0.27]) { if (prev) gy += (prev + r) * 0.9; const gw = gear(r, r === 0.2 ? MAT.copper : MAT.brass); gw.position.set(sx2 + (r === 0.2 ? 0.05 : 0), gy, DEPTH / 2 - 0.26); gw.userData.gear = { ids, k: dir * (gearTeeth(0.34) / gearTeeth(r)) }; add(gw); prev = r; dir = -dir; }
      }
      // the elevator: a rail up the left side with a cage that takes new arrivals to their floor
      const ex = -tw / 2 - 0.8, ez = DEPTH / 2 + 0.45;
      slot.ex = ex; slot.ez = ez;
      for (const dx of [-0.42, 0.42]) add(box(MAT.iron, 0.07, ttop + 0.6, 0.07, ex + dx, (ttop + 0.6) / 2, ez - 0.42));
      add(box(MAT.iron, 0.95, 0.1, 0.1, ex, ttop + 0.6, ez - 0.42));
      const pulley = models && models.wheel ? modelWheel(models.wheel, 0.46) : flywheel(0.2, MAT.brass); pulley.position.set(ex, ttop + 0.85, ez - 0.42); pulley.userData.pulley = true; add(pulley);
      const cage = new THREE.Group();
      cage.add(box(MAT.wood, 0.9, 0.07, 0.9, 0, 0, 0), box(MAT.brass, 0.9, 0.05, 0.9, 0, 1.55, 0));
      for (const [dx, dz] of [[-0.42, -0.42], [0.42, -0.42], [-0.42, 0.42], [0.42, 0.42]]) cage.add(box(MAT.brass, 0.04, 1.55, 0.04, dx, 0.78, dz));
      cage.add(mesh(GEO.sphere, glow('#ffd98a', 1.3), 0.12, 0.12, 0.12, 0, 1.45, 0));
      cage.position.set(ex, 0.05, ez); g.add(cage); slot.cage = cage; slot.cageY = 0.05; slot.cageGoal = 0.05; slot.cageTop = ttop + 0.6;
      slot.cable = add(box(MAT.darkIron, 0.03, 1, 0.03, ex, 0, ez));
      // the pole on the right: the way down when the work is done
      const px = tw / 2 + 1.0, pz = DEPTH / 2 + 0.45;
      slot.px = px; slot.pz = pz;
      add(mesh(GEO.cyl, MAT.brass, 0.06, ttop, 0.06, px, ttop / 2, pz)); add(mesh(GEO.sphere, MAT.brass, 0.18, 0.18, 0.18, px, ttop + 0.05, pz));
      for (const fy of floors.keys()) { add(box(MAT.wood, 0.75, 0.06, 0.7, px - 0.45, fy + 0.03, pz)); add(box(MAT.wood, 0.55, 0.06, 0.8, ex + 0.62, fy + 0.03, ez)); }
      // the riser at the back: every pipe from this tower goes up or down this one
      slot.rx = -tw / 2 - 0.3;
      slot.linkY = MAINY - lift; slot.linkZ = it.rad - railR;
      add(pipeRun([[slot.rx, Math.max(ttop - 0.3, slot.linkY + 0.5), ZP], [slot.rx, slot.linkY, ZP], [slot.rx, slot.linkY, slot.linkZ]], 0.085));
      shadows(g);
    }
    // The railway: an iron viaduct behind the front row. Trains on it carry what goes out to the world, and the
    // steam main slung under its deck carries shell work down to the Works.
    world.updateMatrixWorld(true);
    const pad = 7 / railR, aS = full ? -Math.PI : -span / 2 - pad, aE = full ? Math.PI : span / 2 + pad;
    const arc = (from, to, y, rad = railR, step = 0.1) => { const n = Math.max(2, Math.ceil(Math.abs(to - from) / step)), pts = []; for (let i = 0; i <= n; i++) pts.push(dirOf(from + (to - from) * (i / n)).multiplyScalar(rad).setY(y)); return pts; };
    geoArc = arc;
    const rail = new THREE.Group(), line = arc(aS, aE, RAILY, railR, 0.05);
    const out = (p, o, y) => V(p.x, 0, p.z).normalize().multiplyScalar(railR + o).setY(y);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      rail.add(beam(MAT.woodDark, out(a, 0, RAILY - 0.06), out(b, 0, RAILY - 0.06), 1.3, 0.1));
      for (const o of [-0.34, 0.34]) rail.add(beam(MAT.darkIron, out(a, o, RAILY + 0.03), out(b, o, RAILY + 0.03), 0.07, 0.08));
      for (const o of [-0.62, 0.62]) rail.add(beam(MAT.iron, out(a, o, RAILY - 0.3), out(b, o, RAILY - 0.3), 0.08, 0.38));
      rail.add(beam(MAT.wood, out(a, -0.52, RAILY + 0.005), out(a, 0.52, RAILY + 0.005), 0.2, 0.05));
      if (i % 3 === 1) {
        for (const o of [-1, 1]) rail.add(rod(MAT.iron, out(a, o * 0.6, RAILY - 0.48), out(a, o * 1.05, 0), 0.07));
        rail.add(rod(MAT.darkIron, out(a, -0.7, RAILY * 0.66), out(a, 0.98, 0.2), 0.035), rod(MAT.darkIron, out(a, 0.7, RAILY * 0.66), out(a, -0.98, 0.2), 0.035), rod(MAT.iron, out(a, -0.74, RAILY * 0.6), out(a, 0.74, RAILY * 0.6), 0.045));
      }
    }
    if (!full) for (const e of [line[0], line[line.length - 1]]) rail.add(box(MAT.rust, 0.5, 0.5, 0.5, e.x, RAILY + 0.3, e.z));
    const mainLine = arc(aS, aE, MAINY, railR, 0.05);
    rail.add(pipeRun(mainLine, 0.15));
    leaks = mainLine.filter((_, i) => i % 7 === 3);
    const ws = slots.get('works');
    if (ws) {
      const zl = R - railR;
      ws.feed = [V(ws.inlet.x, MAINY, zl), V(ws.inlet.x, ws.inlet.y, zl), ws.inlet.clone()].map((q) => ws.g.localToWorld(q));
      rail.add(pipeRun(ws.feed, 0.12));
    }
    fuse(rail); ringG.add(rail);
    stationAng = full ? { w: -2.09, m: 0, n: 2.09 } : { w: -span / 2 + span * 0.2, m: 0, n: -span / 2 + span * 0.82 };
    for (const k of Object.keys(stations)) {
      const st = stations[k], base = clamp(mainY - st.height - 1, 0, 3.5), a = stationAng[k], p = dirOf(a).multiplyScalar(railR + 2.6);
      st.root.position.set(p.x, base, p.z); st.root.rotation.y = -a;
      const pl = new THREE.Group(); pl.position.set(p.x, 0, p.z); pl.rotation.y = -a;
      if (base > 0.05) { for (const [dx, dz] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) pl.add(box(MAT.iron, 0.14, base, 0.14, dx, base / 2, dz)); for (let y = 1.2; y < base; y += 2.4) pl.add(box(MAT.darkIron, 1.2, 0.1, 1.2, 0, y, 0)); }
      // a platform beside the track, where the train stops
      pl.add(box(MAT.wood, 3.0, 0.1, 1.7, 0, RAILY - 0.05, 1.1), box(MAT.brass, 3.0, 0.05, 0.05, 0, RAILY + 0.75, 0.3));
      for (const dx of [-1.45, 0, 1.45]) pl.add(box(MAT.darkIron, 0.06, 0.75, 0.06, dx, RAILY + 0.37, 0.3));
      for (const dx of [-1.3, 1.3]) pl.add(box(MAT.iron, 0.1, RAILY, 0.1, dx, RAILY / 2, 1.7));
      fuse(pl); ringG.add(pl);
    }
    shadows(ringG);
    // rooms
    const seen = new Set();
    for (const r of data.rooms) {
      const cell = layout.cells.get(r.id); if (!cell) continue;
      const slot = slots.get(cell.tower); if (!slot) continue;
      seen.add(r.id);
      let v = views.get(r.id);
      if (v && (v.cell.w !== cell.w || v.cell.kind !== cell.kind || (!v.wallMat.map && art.rooms))) { v.g.removeFromParent(); views.delete(r.id); v = null; }
      const fresh = !v;
      if (!v) { v = makeRoomView(r, cell); views.set(r.id, v); }
      v.cell = cell; v.slot = slot;
      slot.g.add(v.g);
      v.g.position.set((cell.x + cell.w / 2) * S - slot.tcx, -(cell.y + cell.h) * S, 0);
      if (fresh && known && !known.has(r.id)) { v.born = now; arrive(r, v); }
    }
    for (const [id, v] of views) if (!seen.has(id)) { v.g.removeFromParent(); views.delete(id); }
    known = new Set(seen);
    world.updateMatrixWorld(true);
    const half = R + 16;
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 260 });
    sun.shadow.camera.updateProjectionMatrix();
  }

  // ── canisters in the pipes, trains on the viaduct ──────────────────────────────────────────
  const angOf = (p) => Math.atan2(p.x, -p.z);
  function ringLeg(fromWorld, toAng, y) {
    const a = angOf(fromWorld); let d = full ? wrap(toAng - a) : toAng - a;
    if (Math.abs(d) < 0.03) d = 0.03;
    return [fromWorld.clone().setY(y)].concat(geoArc(a, a + d, y));
  }
  // out of a room: along the back wall to the tower's riser, to the level of the viaduct, and across to it
  function pipeOut(v, k) {
    const sl = v.slot, ly = v.g.position.y + v.h * k, lx = v.g.position.x;
    return [V(lx, ly, 0), V(lx, ly, ZP), V(sl.rx, ly, ZP), V(sl.rx, sl.linkY, ZP), V(sl.rx, sl.linkY, sl.linkZ)].map((q) => sl.g.localToWorld(q));
  }
  function journey(v, kind) {
    const sl = v.slot; if (!stations[kind] || !sl || sl.linkY === undefined || !geoArc) return null;
    const pts = pipeOut(v, 0.5);
    return { pipe: makePath(pts), rail: makePath(ringLeg(pts[4], stationAng[kind], RAILY + 0.07)) };
  }
  function pathToWorks(v) {
    const sl = v.slot, ws = slots.get('works'); if (!sl || !ws || !ws.feed || sl.linkY === undefined || !geoArc) return null;
    const pts = pipeOut(v, 0.3);
    return makePath(pts.concat(ringLeg(pts[4], angOf(ws.feed[0]), MAINY), ws.feed));
  }
  function send(path, color, o = {}) {
    if (!path || packets.length > 90) { if (o.train) o.train.busy = false; return; }
    packets.push({ path, color: new THREE.Color(color), t: 0, dur: clamp(path.total / (o.speed || 12), 0.5, 5), back: !!o.back, size: o.size || 0.17, onEnd: o.onEnd });
  }
  // a train takes it along the viaduct. When every engine is out, the load goes by pipe instead.
  function runTrain(path, color, back, onEnd) {
    const tr = trains.find((x) => !x.busy);
    if (!tr) { send(path, color, { back, onEnd, speed: 11 }); return; }
    tr.busy = true; tr.setColor(color);
    packets.push({ path, color: new THREE.Color(color), t: 0, dur: clamp(path.total / 8, 1.6, 7), back: !!back, size: 0.17, train: tr, puff: 0, onEnd: () => { tr.busy = false; tr.root.visible = false; if (onEnd) onEnd(); } });
  }
  function signal(kind, roomId) {
    const v = views.get(roomId); if (!v) return;
    const j = journey(v, kind), col = STATION_COLOR[kind]; if (!j) return;
    send(j.pipe, col, { onEnd: () => runTrain(j.rail, col, false, () => { stations[kind].pulse(); runTrain(j.rail, col, true, () => send(j.pipe, col, { back: true, onEnd: () => { v.flash = 1; } })); }) });
  }
  function toWorks(v) {
    const path = pathToWorks(v); if (!path) return;
    send(path, '#ffb347', { speed: 14, size: 0.15, onEnd: () => { path.at(1, tmpW); for (let i = 0; i < 7; i++) smoke.emit({ x: tmpW.x, y: tmpW.y, z: tmpW.z, vx: (Math.random() - 0.5) * 0.7, vy: 0.6 + Math.random() * 0.7, vz: (Math.random() - 0.5) * 0.7, life: 1.5, size: 0.14, grow: 0.7, a: 0.45, color: '#f3ede2', drag: 0.6 }); } });
  }
  // which row each tower stands in: 0 is the front ring
  function rowsFor(towers) {
    const live = new Set(), m = new Map();
    for (const r of data.rooms) if (!r.ended) { const c = data.layout.cells.get(r.id); if (c) live.add(c.tower); }
    let frontN = 0;
    for (const t of towers) if (live.has(t.id)) { m.set(t.id, 0); frontN++; }
    for (let i = towers.length - 1; i >= 0; i--) if (!m.has(towers[i].id)) { m.set(towers[i].id, frontN < 3 ? 0 : 1); frontN++; }
    return m;
  }

  // ── geese on the move ──────────────────────────────────────────────────────
  // legs: [{ to: Vector3 (tower-local), mode: 'walk'|'lift'|'slide', vanish? }]. The goose rides with its tower.
  function travel(slot, from, legs, onDone, seedN = 3) {
    if (travellers.length > 24) { if (onDone) onDone(); return; }
    const goose = makeGoose(seedN);
    goose.root.scale.setScalar(1.3); goose.root.position.copy(from);
    slot.g.add(goose.root);
    travellers.push({ goose, slot, legs, i: 0, onDone });
  }
  function arrive(r, v) {
    const sl = v.slot; if (!sl || sl.ex === undefined) return;
    const fy = v.g.position.y + 0.09, p = r.parentId && views.get(r.parentId), same = !!(p && p.slot === sl);
    v.away = true; v.goose.root.visible = false;
    // from the hall that sent it, or in off the plaza
    const start = same ? V(p.g.position.x, p.g.position.y + 0.09, 0.5) : V(sl.ex - 2.6, 0.02, sl.ez + (sl.lift ? 0.9 : 2.6));
    const legs = [];
    if (same) legs.push({ to: V(-sl.tw / 2 + 0.3, start.y, 0.78), mode: 'walk' });
    legs.push({ to: V(sl.ex, start.y, sl.ez), mode: 'walk' }, { to: V(sl.ex, fy, sl.ez), mode: 'lift' }, { to: V(-sl.tw / 2 + 0.3, fy, 0.78), mode: 'walk' }, { to: V(v.g.position.x, fy, 0.5), mode: 'walk' });
    travel(sl, start, legs, () => { v.away = false; v.goose.place(0); }, r.id.length % 11);
    for (let i = 0; i < 22; i++) emit(sparks, v, { x: (Math.random() - 0.5) * v.w, y: Math.random() * v.h, z: DEPTH / 2, vx: (Math.random() - 0.5) * 1.5, vy: Math.random() * 1.6, vz: Math.random() * 1.2, life: 0.9, size: 0.09, color: '#ffd98a', a: 1, g: 2.4 });
  }
  function leave(v) {
    const sl = v.slot; if (!sl || v.gone || sl.px === undefined) return;
    v.gone = true;
    const fy = v.g.position.y + 0.09;
    travel(sl, V(v.g.position.x, fy, 0.5), [
      { to: V(sl.tw / 2 - 0.3, fy, 0.78), mode: 'walk' }, { to: V(sl.px - 0.35, fy, sl.pz), mode: 'walk' },
      { to: V(sl.px - 0.35, 0.02, sl.pz), mode: 'slide' }, { to: sl.lift ? V(sl.px + 3.4, 0.02, sl.pz + 1) : V(sl.px + 1.2, 0.02, sl.pz + 5.5), mode: 'walk', vanish: true },
    ], null, v.id.length % 11);
  }
  function banner(towerId, text, color, until) {
    const sl = slots.get(towerId); if (!sl) return;
    let b = banners.get(towerId);
    if (!b) { b = { label: makeLabel({ h: 0.6, style: 'nixie', max: 24, fog: false, minPx: 20 }) }; banners.set(towerId, b); }
    if (b.label.parent !== sl.g) sl.g.add(b.label);
    b.label.userData.set(text, color); b.label.position.set(0, sl.top + 1, DEPTH / 2); b.until = until;
  }
  function ship(towerId) {
    const sl = slots.get(towerId); if (!sl) return;
    const a = sl.g.localToWorld(V(0, sl.top, 0)), b = sl.g.localToWorld(V(0, sl.top + 6, 0));
    send(makePath([a, b]), '#34d399', { speed: 7, size: 0.3, onEnd: () => {
      const cols = ['#34d399', '#fbbf24', '#38bdf8', '#f472b6', '#ffffff'];
      for (let i = 0; i < 150; i++) { const an = Math.random() * 6.283, e = (Math.random() - 0.5) * 3.1, sp = 2 + Math.random() * 3.4; sparks.emit({ x: b.x, y: b.y, z: b.z, vx: Math.cos(an) * Math.cos(e) * sp, vy: Math.sin(e) * sp + 1, vz: Math.sin(an) * Math.cos(e) * sp, life: 1.5 + Math.random(), size: 0.13, color: cols[i % cols.length], a: 1, g: 1.6, drag: 0.8 }); }
    } });
    banner(towerId, 'SHIPPED', '#34d399', now + 9000);
  }

  // ── data in ────────────────────────────────────────────────────────────────
  function setData(d) {
    data = { ...data, ...d };
    const wc = data.clusters.filter((c) => c.key !== 'orphan');
    works.update(wc, data.hide, now / 1000, 0, smoke, false);
    const key = [...data.layout.cells.values()].map((c) => c.id + ':' + c.x + ':' + c.y).join('|') + '#' + wc.map((c) => c.bots.length).join(',') + (art.rooms ? 'a' : '') + (data.hide ? 'h' : '') + '@' + (() => { const m = rowsFor(data.layout.towers); return data.layout.towers.map((t) => m.get(t.id)).join(''); })();
    if (key !== layoutKey) { layoutKey = key; rebuild(); }
    for (const k of Object.keys(stations)) stations[k].setCount((data.counts && data.counts[k]) || 0);
  }

  // ── the camera: it stands near the middle and turns ────────────────────────
  // yaw: where it looks. back: how far behind the middle it stands. look: the height it looks at. eye: its own height.
  const cam = { yaw: 0, back: 6, look: 5, eye: 5, rad: 0, manualUntil: 0, mode: 'director', shot: null, shotAt: -1e9, n: 0, recent: [], focus: null, first: true, pan: 0, goal: null };
  const vfov = () => (camera.fov * Math.PI) / 360;
  const hfov = () => Math.atan(Math.tan(vfov()) * camera.aspect);
  // stand so that a thing w wide and h tall on the ring fills the view
  function frameGoal(ang, w, h, yMid, fill = 1, rad = R) {
    const dist = Math.max((w / 2) / Math.tan(hfov()), (h / 2) / Math.tan(vfov())) * fill;
    // for a rear row it walks up to the inside of the front ring and looks through, never into a tower
    return { yaw: ang, rad, back: clamp(dist - rad, rad > R + 1 ? -(R - 3.5) : -R * 0.55, R * 0.8), look: yMid, eye: clamp(yMid * 0.75, 2.2, 14) };
  }
  function panGoal() {
    const maxTop = Math.max(6, ...[...slots.values()].map((s) => s.top));
    const visW = Math.min(R * 1.5, 22), g = frameGoal(0, visW, maxTop + 2, (maxTop + 2) * 0.46, 1.02);
    { const d = R + g.back, half = d * Math.tan(vfov()); g.look = Math.min(g.look, half * 0.72); g.eye = clamp(g.look * 1.08, 2.4, 14); }
    // rear rows: stand higher than the front roofs and tip the view down, so the rows behind show over them
    { const front = [], rear = [];
      for (const sl of slots.values()) ((sl.rad || R) > R + 1 ? rear : front).push(sl.top);
      if (rear.length && front.length) {
        front.sort((x, y) => x - y);
        g.back = clamp(g.back + 4, -R * 0.55, R * 0.8);
        const d = R + g.back, e = clamp(front[front.length >> 1] + 7, 9, 18);       // well above a typical front roof
        const pitch = Math.max(0, Math.atan(e / d) - vfov() * 0.9);                 // the front feet sit at the bottom edge
        g.eye = e; g.look = e - Math.tan(pitch) * d;
      } }
    if (full) g.yaw = cam.pan; else { const edge = Math.max(0, span / 2 - Math.atan((visW / 2) / (R + g.back)) * 0.8); g.yaw = Math.sin(cam.pan) * edge; }
    return g;
  }
  function slotGoal(sl, fill = 1.12) { const lf = sl.lift || 0; return frameGoal(sl.ang, sl.w + 3.5, sl.top + lf + 1.5, lf + (sl.top + 1.5) * 0.47, fill, sl.rad || R); }
  function roomGoal(v) {
    const p = wp(v, 0, v.h * 0.5, 0), w = v.cell.hall ? 9 : 6.2, g = frameGoal(angOf(p), w, w * 0.62, p.y, 1.0, Math.hypot(p.x, p.z));
    g.eye = p.y + 0.7;
    return g;
  }
  function pickHot() {
    let best = null, bs = 0;
    for (const r of data.rooms) {
      if (!views.has(r.id)) continue;
      let sc = hotScore(r, data.clock || Date.now());
      const i = cam.recent.indexOf(r.id);
      if (i >= 0 && sc < 90) sc = Math.max(1, sc - (60 - i * 10));
      if (sc > bs) { bs = sc; best = r; }
    }
    return best;
  }
  function direct(time, dt) {
    const urgent = data.rooms.find((r) => views.has(r.id) && !r.ended && (r.needsYou || r.state === 'error'));
    const due = time - cam.shotAt > (cam.shot ? cam.shot.len : 0);
    if (urgent && (!cam.shot || cam.shot.id !== urgent.id) && time - cam.shotAt > 2500) { cam.shot = { kind: 'room', id: urgent.id, len: 11000 }; cam.shotAt = time; }
    else if (due) {
      const cycle = data.lapse ? ['pan', 'tower', 'pan', 'room'] : ['pan', 'room', 'tower', 'room', 'works', 'room'];
      let kind = cycle[cam.n++ % cycle.length];
      const hot = pickHot();
      if ((kind === 'room' || kind === 'tower') && !hot) kind = 'pan';
      if (kind === 'works' && !slots.has('works')) kind = 'pan';
      if (kind === 'room') { cam.shot = { kind, id: hot.id, len: 10000 }; cam.recent.unshift(hot.id); cam.recent.length = Math.min(cam.recent.length, 5); }
      else if (kind === 'tower') cam.shot = { kind, tower: data.layout.cells.get(hot.id).tower, len: 10000 };
      else if (kind === 'works') cam.shot = { kind, len: 9000 };
      else cam.shot = { kind: 'pan', len: 16000 };
      cam.shotAt = time;
    }
    const s = cam.shot, k = (time - cam.shotAt) / s.len, drift = (k - 0.5) * 0.1;
    cam.focus = s.kind === 'room' ? s.id : null;
    let g = null;
    if (s.kind === 'room' && views.has(s.id)) g = roomGoal(views.get(s.id));
    else if (s.kind === 'tower' && slots.has(s.tower)) g = slotGoal(slots.get(s.tower));
    else if (s.kind === 'works' && slots.has('works')) g = slotGoal(slots.get('works'), 0.9);
    if (g) { g.yaw += drift; return g; }
    cam.pan += dt * (full ? 0.07 : 0.16);
    return panGoal();
  }

  // ── a frame ────────────────────────────────────────────────────────────────
  const tmpV = V(0, 0, 0), tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = V(1, 1, 1), tmpC = new THREE.Color(), tmpC2 = new THREE.Color();
  let sizeKey = '';
  function frame(time, W, H, dprIn) {
    const dt = clamp((time - (last || time)) / 1000, 0, 0.1); last = time; now = time;
    const t = time / 1000, motion = data.motion !== false;
    const dpr = dprIn || Math.min(2, window.devicePixelRatio || 1);
    const sk = W + 'x' + H + '@' + dpr;
    if (sk !== sizeKey) {
      sizeKey = sk; renderer.setPixelRatio(dpr); renderer.setSize(W, H, false);
      if (composer) { composer.setPixelRatio(dpr); composer.setSize(W, H); }
      camera.aspect = W / H; camera.updateProjectionMatrix();
      smoke.setScale(H * dpr * 0.9); sparks.setScale(H * dpr * 0.9);
    }
    const sky = data.sky;
    if (sky && sky.top + sky.bottom !== skyKey) {
      skyKey = sky.top + sky.bottom;
      const g = skyCanvas.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256);
      gr.addColorStop(0, sky.top); gr.addColorStop(0.62, sky.bottom); gr.addColorStop(1, sky.bottom);
      g.fillStyle = gr; g.fillRect(0, 0, 4, 256); skyTex.needsUpdate = true;
      const night = nightK = clamp(sky.tintAlpha / 0.55, 0, 1);
      haze.set(sky.bottom).lerp(tmpC.set(0x7d8791), 0.45).multiplyScalar(lerp(0.9, 0.5, night));
      if (scene.fog) scene.fog.color.copy(haze);
      hemi.intensity = lerp(0.75, 0.2, night); hemi.color.set(sky.top).lerp(tmpC.set(0xffffff), 0.45);
      sun.intensity = lerp(1.9, 0.45, night); sun.color.set(night > 0.6 ? 0x9db4ff : sky.hour < 8 || sky.hour > 17 ? 0xffc48a : 0xfff2dc);
      scene.environmentIntensity = lerp(0.55, 0.2, night);
      if (bloom) bloom.strength = lerp(0.4, 0.85, night);
      const ox = clamp(sky.orb ? sky.orb.x : 0.5, 0.05, 0.95), ang = ox * Math.PI, elev = Math.max(0.25, Math.sin(ang));
      sun.position.set(-Math.cos(ang) * 50, 20 + elev * 40, 30); sun.target.position.set(0, 3, 0);
      world.traverse((o) => { if (o.isLight && o.userData.lamp) o.intensity = lerp(1.5, 9, night); });
    }
    if (scenery) scenery.update(dt, t, haze, nightK, motion);

    // rooms
    const lightsFor = [], busy = new Map(), tint = new Map();
    let working = 0;
    for (const r of data.rooms) {
      const v = views.get(r.id); if (!v) continue;
      const lit = !r.ended && r.state !== 'done';
      const isWork = lit && WORKING.has(r.state);
      if (isWork) { working++; busy.set(v.cell.tower, (busy.get(v.cell.tower) || 0) + 1); tint.set(v.cell.tower, STATE_COLORS[r.state] || '#ddd6ca'); }
      v.lit = damp(v.lit, lit ? (isWork ? 1 : 0.62) : 0.12, 4, dt);
      v.flash = Math.max(0, v.flash - dt * 2.2);
      v.wallMat.emissiveIntensity = v.lit * 0.82 + v.flash * 0.5;
      v.wallMat.color.setScalar(v.wallMat.map ? lerp(0.16, 1, clamp(v.lit * 1.3, 0, 1)) : 1);
      const col = r.needsYou ? '#f59e0b' : STATE_COLORS[r.state] || '#888888';
      const pulse = r.needsYou || r.state === 'error' ? 1.2 + Math.sin(t * 7) * 0.9 : isWork ? 1.5 + Math.sin(t * 3 + v.w) * 0.3 : lit ? 0.9 : 0.25;
      v.beaconMat.color.set(col).multiplyScalar(pulse);
      v.plate.userData.set(labelFor(r, data.hide, data.aliases), '#e9d6ae');
      v.plate.visible = lit && !r.root;
      const lineTxt = !lit ? '' : data.hide ? (STATE_LABEL[r.state] || r.state) : (r.needsYou ? 'NEEDS YOU' + (r.awaitMsg ? ' · ' + r.awaitMsg : '') : r.line || STATE_LABEL[r.state] || r.state);
      v.ticker.userData.set(/^\s*</.test(lineTxt) ? (STATE_LABEL[r.state] || r.state) : lineTxt, r.needsYou ? '#fbbf24' : r.state === 'error' ? '#f87171' : isWork ? '#ffcf7a' : '#b9a57c');
      v.bang.visible = !!(r.needsYou || (r.state === 'error' && lit));
      if (v.bang.visible) { v.bang.userData.set('!', r.needsYou ? '#fbbf24' : '#f87171'); v.bang.position.y = v.h - 0.55 + Math.sin(t * 4) * 0.08; }
      if (v.fluid) { const pct = clamp((r.ctxPct || 0) / 100, 0.02, 1), fh = (v.h - 0.6) * pct; v.fluid.scale.y = damp(v.fluid.scale.y, fh, 3, dt); v.fluid.position.y = 0.3 + v.fluid.scale.y / 2; v.fluidMat.color.set(pct > 0.85 ? '#f87171' : pct > 0.65 ? '#fbbf24' : '#38bdf8').multiplyScalar(1.3); }
      if (v.born >= 0) { const k = clamp((time - v.born) / 900, 0, 1), e = 1 - Math.pow(1 - k, 3); v.g.scale.set(1, Math.max(0.02, e), 1); if (k >= 1) v.born = -1; } else v.g.scale.y = 1;
      // checking out: the goose leaves by the pole the moment its work is over
      const wasLit = v.state !== null && v.state !== 'off';
      if (wasLit && !lit && motion && !v.away) leave(v);
      if (lit) v.gone = false;
      const sp = SPOT[r.state] || SPOT.idle;
      v.goose.root.visible = lit && !v.away;
      if (v.goose.root.visible) v.goose.update(dt, r.state, v.X(sp[0]), motion, sp[1]);
      const atWork = isWork && !v.away && !v.goose.walking;
      v.screenMat.color.set(r.state === 'coding' && atWork ? '#34d399' : '#10B981').multiplyScalar(r.state === 'coding' && atWork ? 1.4 + Math.sin(t * 23) * 0.5 : lit ? 0.5 : 0.12);
      v.lever.rotation[v.leverAxis] = damp(v.lever.rotation[v.leverAxis], v.leverK * (r.state === 'running' && atWork ? -0.2 - ((Math.sin(t * 3.2) + 1) / 2) * 0.9 : 0.35), 10, dt);
      v.flaskMats.forEach((m, i) => m.color.set(r.state === 'testing' && atWork ? (i === 1 ? '#fbbf24' : '#57e389') : '#57e389').multiplyScalar(r.state === 'testing' && atWork ? 1.2 + Math.sin(t * 6 + i * 2) * 0.7 : 0.3));
      v.rings.forEach((ring, i) => { const k = (t * 1.1 + i / 3) % 1, on = r.state === 'spawning' && atWork; ring.material.opacity = on ? (1 - k) * 0.9 : 0; const sc = 0.3 + k * 1.3; ring.scale.set(sc, sc, 0.3); ring.position.x = v.X(0.8) + 0.3 - k * 0.9; });
      if (motion && atWork) {
        v.fx -= dt;
        if (v.fx <= 0) {
          if (r.state === 'coding') { v.fx = 0.07; emit(sparks, v, { x: v.X(0.3) + 0.5, y: 0.75 + Math.random() * 0.2, z: 0.25, vx: -0.6 - Math.random(), vy: 0.6 + Math.random() * 1.2, vz: (Math.random() - 0.3) * 1.2, life: 0.55, size: 0.055, color: Math.random() < 0.5 ? '#6ee7b7' : '#fde68a', a: 1, g: 3 }); }
          else if (r.state === 'reading') { v.fx = 0.45; emit(sparks, v, { x: v.X(0.6) + 0.35, y: 1.0, z: 0.45, vx: (Math.random() - 0.5) * 0.3, vy: 0.5, vz: 0.1, life: 1.6, size: 0.1, color: '#fff7df', a: 0.8, g: -0.1 }); }
          else if (r.state === 'running') { v.fx = 0.16; emit(smoke, v, { x: v.X(0.2) - 0.5, y: 0.4, z: 0.3, vx: -0.3 - Math.random() * 0.3, vy: 0.7 + Math.random() * 0.4, vz: 0.2, life: 1.3, size: 0.12, grow: 0.5, a: 0.4, color: '#f1ece2' }); }
          else if (r.state === 'testing') { v.fx = 0.2; emit(sparks, v, { x: v.X(0.54) + 0.44 + ((Math.random() * 3) | 0) * 0.18, y: 0.82, z: 0.15, vy: 0.5 + Math.random() * 0.3, vx: (Math.random() - 0.5) * 0.1, life: 1.1, size: 0.07, color: '#86efac', a: 0.9, g: -0.2 }); }
          else if (r.state === 'thinking') { v.fx = 0.3; const hp = v.goose.headLocal(tmpV); emit(sparks, v, { x: hp.x + (Math.random() - 0.5) * 0.3, y: hp.y + 0.25, z: 0.5, vy: 0.35, life: 1.2, size: 0.09, color: '#c4b5fd', a: 0.9 }); }
          else if (r.state === 'searching') { v.fx = 0.12; const hp = v.goose.headLocal(tmpV); emit(sparks, v, { x: hp.x + 0.5, y: hp.y + 0.05, z: 0.5, vx: 2.2, vy: (Math.random() - 0.5) * 0.8, vz: (Math.random() - 0.5) * 0.8, life: 0.5, size: 0.06, color: '#7dd3fc', a: 0.9 }); }
          else v.fx = 0.2;
        }
      }
      if (motion && lit && r.state === 'error' && Math.random() < dt * 9) emit(smoke, v, { x: (Math.random() - 0.5) * v.w, y: v.h, z: DEPTH / 2, vy: 1.4, vx: (Math.random() - 0.5) * 0.6, life: 1.6, size: 0.14, grow: 0.9, a: 0.45, color: '#ffb4b4' });
      if (v.line !== null && r.line && r.line !== v.line && lit && /^(Bash|PowerShell)\b/.test(r.line)) toWorks(v);
      if (wasLit && v.state !== 'done' && r.state === 'done') { for (let i = 0; i < 40; i++) emit(sparks, v, { x: (Math.random() - 0.5) * v.w * 0.7, y: v.h * 0.7, z: DEPTH / 2, vx: (Math.random() - 0.5) * 2, vy: 1 + Math.random() * 2, vz: Math.random() * 1.6, life: 1.4, size: 0.1, color: ['#34d399', '#fbbf24', '#38bdf8', '#f472b6'][i % 4], a: 1, g: 3.2 }); }
      v.line = r.line || ''; v.state = lit ? r.state : 'off';
      if (isWork || r.needsYou) lightsFor.push([hotScore(r, data.clock || Date.now()), v]);
    }
    lightsFor.sort((a, b) => b[0] - a[0]);
    roomLights.forEach((l, i) => { const e = lightsFor[i]; if (e) { wp(e[1], 0, e[1].h - 0.3, 0.5, l.position); l.intensity = damp(l.intensity, 7, 4, dt); } else l.intensity = damp(l.intensity, 0, 4, dt); });

    // towers: gears, vanes, chimney smoke, the elevator cage
    for (const sl of slots.values()) {
      if (motion) for (const o of sl.statics) {
        if (o.userData.spinY) o.rotation.y += dt * o.userData.spinY;
        if (o.userData.gear) { let sp = 0; for (const id of o.userData.gear.ids) { const v = views.get(id); if (v && v.lit > 0.7) sp += 1; } o.userData.gear.v = damp(o.userData.gear.v || 0, sp ? 1.6 + sp * 1.4 : 0.12, 2, dt); o.rotation.z += dt * o.userData.gear.v * o.userData.gear.k; }
        if (o.userData.pulley) o.rotation.z += (sl.cageGoal - sl.cageY) * dt * 6;
        if (o.userData.chimney && Math.random() < dt * (busy.get(o.userData.chimney) || 0) * 2.4) { sl.g.localToWorld(tmpV.copy(o.position)); smoke.emit({ x: tmpV.x, y: tmpV.y + 0.7, z: tmpV.z, vx: 0.15 + Math.random() * 0.12, vy: 0.55 + Math.random() * 0.3, life: 4.6, size: 0.24, grow: 1.2, a: 0.42, color: '#' + tmpC.set('#d9d2c6').lerp(tmpC2.set(tint.get(o.userData.chimney) || '#d9d2c6'), 0.55).getHexString(), drag: 0.15 }); }
      }
      if (sl.cage) { sl.cageY = damp(sl.cageY, sl.cageGoal, 6, dt); sl.cage.position.y = sl.cageY; const len = Math.max(0.1, sl.cageTop - sl.cageY - 1.55); sl.cable.scale.y = len; sl.cable.position.y = sl.cageY + 1.55 + len / 2; }
    }
    // geese on the move
    for (let i = travellers.length - 1; i >= 0; i--) {
      const tr = travellers[i], leg = tr.legs[tr.i], g = tr.goose.root;
      const d = tmpV.subVectors(leg.to, g.position), len = d.length();
      const speed = leg.mode === 'lift' ? 2.6 : leg.mode === 'slide' ? 6.5 : 1.7;
      const step = (motion ? speed : 999) * dt;
      if (leg.mode === 'walk' && len > 0.02) g.rotation.y = damp(g.rotation.y, Math.atan2(-d.z, d.x), 12, dt);
      if (len <= step) { g.position.copy(leg.to); tr.i++; } else g.position.addScaledVector(d, step / len);
      if (leg.mode === 'lift') { tr.slot.cageGoal = g.position.y - 0.04; tr.slot.cageY = tr.slot.cageGoal; }
      if (leg.vanish) g.scale.setScalar(1.3 * clamp(len / 2.5, 0.05, 1));
      tr.goose.animate(dt, leg.mode === 'walk' ? 'walk' : leg.mode === 'lift' ? 'ride' : 'slide', motion);
      if (tr.i >= tr.legs.length) { g.removeFromParent(); travellers.splice(i, 1); if (tr.slot.cage) tr.slot.cageGoal = 0.05; if (tr.onDone) tr.onDone(); }
    }
    works.update(data.clusters.filter((c) => c.key !== 'orphan'), data.hide, t, dt, smoke, motion);
    const orphans = []; for (const c of data.clusters) if (c.key === 'orphan') orphans.push(...c.bots);
    plaza.update(dt, t, orphans, working, data.hide, smoke, motion);
    for (const k of Object.keys(stations)) stations[k].update(t, dt, motion, smoke);
    if (motion && leaks.length && Math.random() < dt * 1.3) { const q = leaks[(Math.random() * leaks.length) | 0]; for (let i = 0; i < 5; i++) smoke.emit({ x: q.x, y: q.y - 0.1, z: q.z, vx: (Math.random() - 0.5) * 0.5, vy: -0.1 + Math.random() * 0.5, vz: (Math.random() - 0.5) * 0.5, life: 1.3, size: 0.1, grow: 0.6, a: 0.36, color: '#f1ece2', drag: 0.7 }); }

    // incident clocks, shipped banners
    for (const tw of data.layout.towers) {
      const bad = data.rooms.find((r) => r.state === 'error' && !r.ended && data.layout.cells.get(r.id) && data.layout.cells.get(r.id).tower === tw.id);
      if (bad) { const sec = Math.max(0, Math.floor(((data.clock || Date.now()) - (bad.since || Date.now())) / 1000)); banner(tw.id, 'INCIDENT ' + Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'), '#f87171', time + 1500); }
      const b = banners.get(tw.id); if (b) b.label.visible = time < b.until;
    }

    // the camera
    if (time >= cam.manualUntil) {
      if (cam.mode === 'director') cam.goal = direct(time, dt);
      else if (cam.focus && views.has(cam.focus)) cam.goal = roomGoal(views.get(cam.focus));
      else if (cam.shot && cam.shot.kind === 'works' && slots.has('works') && time - cam.shotAt < cam.shot.len) cam.goal = slotGoal(slots.get('works'), 0.9);
      else { cam.pan += dt * (motion ? (full ? 0.05 : 0.11) : 0); cam.goal = panGoal(); }
      const rate = cam.first || !motion ? 99 : 1.6; cam.first = false;
      cam.yaw += wrap(cam.goal.yaw - cam.yaw) * (1 - Math.exp(-rate * dt));
      cam.back = damp(cam.back, cam.goal.back, rate, dt); cam.look = damp(cam.look, cam.goal.look, rate, dt); cam.eye = damp(cam.eye, cam.goal.eye, rate, dt); cam.rad = damp(cam.rad || R, cam.goal.rad || R, rate, dt);
    }
    const dv = dirOf(cam.yaw);
    camera.position.set(-dv.x * cam.back, cam.eye, -dv.z * cam.back);
    const lr = Math.max(cam.rad || R, 6);
    camera.lookAt(dv.x * lr, cam.look, dv.z * lr);

    // packets
    for (const tr of trains) if (tr.parked) tr.spin(dt * 5);
    let n = 0;
    for (let i = packets.length - 1; i >= 0; i--) {
      const p = packets[i];
      p.t += dt / p.dur;
      if (p.t >= 1) { packets.splice(i, 1); if (p.onEnd) p.onEnd(); continue; }
      if (p.train) {
        const e = p.t * p.t * (3 - 2 * p.t), tt = p.back ? 1 - e : e, tr = p.train;
        p.path.at(tt, tmpV); p.path.at(clamp(tt + (p.back ? -0.004 : 0.004), 0, 1), tmpW);
        tr.root.position.copy(tmpV); tr.root.visible = true;
        if (tmpW.distanceToSquared(tmpV) > 1e-7) tr.root.rotation.y = Math.atan2(-(tmpW.z - tmpV.z), tmpW.x - tmpV.x);
        tr.spin(dt * 16);
        p.puff -= dt;
        if (motion && p.puff <= 0) { p.puff = 0.08; tr.root.updateMatrixWorld(); tr.root.localToWorld(tmpW.copy(tr.vent)); smoke.emit({ x: tmpW.x, y: tmpW.y, z: tmpW.z, vx: (Math.random() - 0.5) * 0.3, vy: 0.9 + Math.random() * 0.4, vz: (Math.random() - 0.5) * 0.3, life: 2.6, size: 0.2, grow: 1.1, a: 0.5, color: '#efe9dd', drag: 0.5 }); }
        continue;
      }
      if (motion && Math.random() < dt * 9) { p.path.at(p.back ? 1 - p.t : p.t, tmpV); smoke.emit({ x: tmpV.x, y: tmpV.y, z: tmpV.z, vy: 0.3, life: 0.9, size: 0.07, grow: 0.35, a: 0.3, color: '#f3eee4' }); }
      for (let j = 0; j < 3 && n < PKT_MAX; j++) {
        const tt = p.t - j * (0.22 / p.path.total);
        if (tt < 0) break;
        p.path.at(p.back ? 1 - tt : tt, tmpV);
        const sc = p.size * (1 - j * 0.14) * clamp(camera.position.distanceTo(tmpV) / 16, 1, 4.5);
        pktMesh.setMatrixAt(n, tmpM.compose(tmpV, tmpQ, tmpS.setScalar(sc)));
        pktMesh.setColorAt(n, tmpC.copy(p.color).multiplyScalar(j === 0 ? 2.6 : 1.7 - j * 0.3));
        n++;
      }
    }
    pktMesh.count = n; pktMesh.instanceMatrix.needsUpdate = true; if (pktMesh.instanceColor) pktMesh.instanceColor.needsUpdate = true;
    // text that must stay readable holds a minimum size on screen
    { const pxPerUnit = H / (2 * Math.tan(vfov()));
      scene.traverseVisible((o) => { if (!o.isSprite || !o.userData.minPx) return; const b = o.userData.base, d = camera.position.distanceTo(o.getWorldPosition(tmpV)), k = Math.max(1, o.userData.minPx / ((b[1] * pxPerUnit) / d)); o.scale.set(b[0] * k, b[1] * k, 1); }); }
    smoke.update(motion ? dt : 0); sparks.update(motion ? dt : 0);
    if (composer) composer.render(); else renderer.render(scene, camera);
  }

  // ── what is under the pointer ──────────────────────────────────────────────
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function pick(x, y, W, H) {
    ndc.set((x / W) * 2 - 1, -(y / H) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = [];
    for (const v of views.values()) hits.push(v.hit);
    const h = ray.intersectObjects(hits, false)[0];
    const e = slots.has('works') ? ray.intersectObjects(works.engines, true)[0] : null;
    const rb = ray.intersectObjects(plaza.robots, true)[0];
    const owner = (o) => { while (o && !o.userData.proc) o = o.parent; return o; };
    if (rb && (!h || rb.distance < h.distance)) { const o = owner(rb.object); if (o) return { proc: o.userData.proc }; }
    if (e && (!h || e.distance < h.distance)) { const o = owner(e.object); if (o) return { proc: o.userData.proc, cluster: o.userData.cluster }; }
    if (h) return { room: h.object.userData.roomId };
    for (const k of Object.keys(stations)) if (ray.intersectObject(stations[k].root, true).length) return { station: k };
    return null;
  }

  return {
    setArt, setData, signal, ship, frame, pick,
    get focusId() { return cam.focus; },
    setMode(m) { cam.mode = m; },
    // by hand: drag turns the view and lifts or lowers where you stand (higher looks down over the front row), the wheel walks forward and back. It holds for 25 seconds.
    drag(dx, dy) { cam.manualUntil = now + 25000; cam.focus = null; cam.yaw -= dx * 0.0032; cam.look = clamp(cam.look + dy * 0.02, -6, mainY + 8); cam.eye = clamp(cam.eye + dy * 0.03, 1.5, 26); },
    zoom(delta) { cam.manualUntil = now + 25000; cam.back = clamp(cam.back + delta * 0.012, -(R - 3), R * 0.9); },
    fit() { cam.manualUntil = 0; cam.focus = null; cam.shot = { kind: 'pan', len: 16000 }; cam.shotAt = now; },
    focusRoom(id) { cam.focus = id; cam.manualUntil = 0; cam.shot = { kind: 'room', id, len: 30000 }; cam.shotAt = now; },
    focusWorks() { cam.manualUntil = 0; cam.focus = null; cam.shot = { kind: 'works', len: 30000 }; cam.shotAt = now; },
    snap() { cam.first = true; },
    reset() { packets.length = 0; for (const tr of trains) { tr.busy = false; tr.root.visible = false; } smoke.clear(); sparks.clear(); for (const b of banners.values()) b.until = 0; known = null; cam.first = true; cam.shot = null; cam.shotAt = -1e9; last = 0; },
    dispose() { renderer.dispose(); pmrem.dispose(); if (composer) composer.dispose(); },
    // for tests: what the engine holds right now
    debug() { return { rooms: [...views.values()].map((v) => ({ id: v.id, lit: +v.lit.toFixed(2), state: v.state, away: v.away })), packets: packets.length, travellers: travellers.length, smoke: smoke.count, sparks: sparks.count, engines: works.engines.length, robots: plaza.robots.length, slots: slots.size, rows: [...slots.values()].map((x) => Math.round((x.rad - R) / BACK)).join(''), trains: trains.filter((x) => x.busy).length, R: +R.toFixed(1), full, cam: { yaw: +cam.yaw.toFixed(2), back: +cam.back.toFixed(1) } }; },
    // for checks: stand a train side-on in front of the camera (its wheels turning), or take it away again
    parkTrain(on = true) {
      const tr = trains[trains.length - 1]; tr.busy = on; tr.root.visible = on; tr.parked = on;
      if (on) { const d = dirOf(cam.yaw), s = V(-d.z, 0, d.x); tr.root.position.copy(d.multiplyScalar(R - 7.5)).setY(0.02); tr.root.rotation.y = Math.atan2(-s.z, s.x); }
    },
    toWorksById(id) { const v = views.get(id); if (v) toWorks(v); },
    // for tests and the sample day: send a goose up to a room, or down from it
    arriveById(id) { const v = views.get(id), r = data.rooms.find((x) => x.id === id); if (v && r) arrive(r, v); },
    leaveById(id) { const v = views.get(id); if (v) { v.gone = false; leave(v); } },
  };
}
