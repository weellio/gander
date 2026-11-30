// The 3D city's shared kit: materials, text plates, particles, pipe paths.
// Everything here is plain three.js with no page or Svelte knowledge.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export { THREE };
export const S = 0.01;            // tower-model units -> metres (a room is 3 m wide, 2 m tall)
export const DEPTH = 2.4;         // how deep a room is
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, rate, dt) => lerp(a, b, 1 - Math.exp(-rate * dt));

// ── materials ────────────────────────────────────────────────────────────────
const std = (o) => new THREE.MeshStandardMaterial(o);
export const MAT = {
  brass: std({ color: 0xc8963e, metalness: 0.92, roughness: 0.32 }),
  copper: std({ color: 0xb5623a, metalness: 0.88, roughness: 0.4 }),
  iron: std({ color: 0x3a3f46, metalness: 0.8, roughness: 0.55 }),
  darkIron: std({ color: 0x1d2024, metalness: 0.7, roughness: 0.6 }),
  wood: std({ color: 0x6b4426, metalness: 0.05, roughness: 0.82 }),
  woodDark: std({ color: 0x3c2616, metalness: 0.05, roughness: 0.9 }),
  tin: std({ color: 0x3f7570, metalness: 0.55, roughness: 0.6 }),
  rust: std({ color: 0xa5522a, metalness: 0.5, roughness: 0.7 }),
  brick: std({ color: 0x7a3f2c, metalness: 0.05, roughness: 0.95 }),
  white: std({ color: 0xd9d5ca, metalness: 0, roughness: 0.8 }),
  orange: std({ color: 0xf08a1d, metalness: 0, roughness: 0.6 }),
  leather: std({ color: 0x6a4024, metalness: 0.05, roughness: 0.8 }),
  fabric: std({ color: 0xb98a5e, metalness: 0, roughness: 0.9 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0xbfe6ff, metalness: 0, roughness: 0.08, transmission: 0, transparent: true, opacity: 0.3, depthWrite: false }),
  stone: std({ color: 0x4b4a4d, metalness: 0.05, roughness: 0.95 }),
};
// ── surfaces drawn in code: cobbles, corrugated tin, brick, planks ───────────
function canvasTex(size, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
export const TEX = {
  cobble: () => canvasTex(512, (g, n) => {
    g.fillStyle = '#2b2927'; g.fillRect(0, 0, n, n);
    const rows = 9, h = n / rows;
    for (let r = 0; r < rows; r++) {
      let x = -((r % 2) * 30) - rnd() * 20;
      while (x < n) {
        const w = 44 + rnd() * 34, v = 62 + rnd() * 40, warm = rnd() * 14;
        g.fillStyle = `rgb(${v + warm},${v + warm * 0.5},${v})`;
        g.beginPath(); g.roundRect(x + 3, r * h + 3, w - 6, h - 6, 12); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.07)'; g.beginPath(); g.roundRect(x + 6, r * h + 5, w - 14, h * 0.3, 8); g.fill();
        x += w;
      }
    }
  }, 70, 70),
  tin: (a, b) => canvasTex(256, (g, n) => {
    for (let x = 0; x < n; x += 32) { const gr = g.createLinearGradient(x, 0, x + 32, 0); gr.addColorStop(0, b); gr.addColorStop(0.5, a); gr.addColorStop(1, b); g.fillStyle = gr; g.fillRect(x, 0, 32, n); }
    for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(${40 + rnd() * 60},${20 + rnd() * 20},10,${0.06 + rnd() * 0.16})`; g.fillRect(rnd() * n, rnd() * n, 6 + rnd() * 30, 20 + rnd() * 90); }
  }, 1.4, 1),
  brick: () => canvasTex(256, (g, n) => {
    g.fillStyle = '#3a2620'; g.fillRect(0, 0, n, n);
    for (let r = 0; r < 8; r++) for (let c = -1; c < 4; c++) { const v = rnd() * 30; g.fillStyle = `rgb(${128 + v},${62 + v * 0.5},${44 + v * 0.3})`; g.fillRect(c * 64 + (r % 2) * 32 + 2, r * 32 + 2, 60, 28); }
  }, 2, 4),
  planks: () => canvasTex(256, (g, n) => {
    for (let r = 0; r < 4; r++) { const v = rnd() * 22; g.fillStyle = `rgb(${112 + v},${72 + v * 0.7},${42 + v * 0.4})`; g.fillRect(0, r * 64, n, 62); g.fillStyle = 'rgba(30,16,8,0.9)'; g.fillRect(0, r * 64 + 62, n, 2); for (let i = 0; i < 26; i++) { g.fillStyle = `rgba(40,22,10,${0.05 + rnd() * 0.1})`; g.fillRect(rnd() * n, r * 64 + rnd() * 60, 30 + rnd() * 90, 1.5); } }
  }, 2, 1),
};
export function dressMaterials() {
  if (MAT.rust.map) return;
  MAT.rust.map = TEX.tin('#c9673a', '#7f3a1c'); MAT.rust.color.set(0xffffff);
  MAT.tin.map = TEX.tin('#4f8a84', '#2c5450'); MAT.tin.color.set(0xffffff);
  MAT.brick.map = TEX.brick(); MAT.brick.color.set(0xffffff);
  MAT.wood.map = TEX.planks(); MAT.wood.color.set(0xffffff);
  for (const k of ['rust', 'tin', 'brick', 'wood']) MAT[k].needsUpdate = true;
}

// Relief without a second picture: the brightness of the paint is read as height (mortar and gaps are dark,
// so they sink) and the surface normal is tilted to match, so painted stones, planks and rivets catch the light.
const RELIEF = '{ vec3 rSx = dFdx(-vViewPosition), rSy = dFdy(-vViewPosition); vec3 rR1 = cross(rSy, normal), rR2 = cross(normal, rSx); float rDet = dot(rSx, rR1); float rBx = dFdx(HEIGHT) * reliefK, rBy = dFdy(HEIGHT) * reliefK; vec3 rG = sign(rDet) * (rBx * rR1 + rBy * rR2); normal = normalize(abs(rDet) * normal - rG); }';
// for a material with an ordinary (not projected) picture, such as the ground
export function reliefFromPaint(mat, k = 0.05) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.reliefK = { value: k };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float reliefK;')
      .replace('#include <map_fragment>', 'float paintH = 0.5;\n#ifdef USE_MAP\n{ vec4 pc = texture2D(map, vMapUv); diffuseColor *= pc; paintH = dot(pc.rgb, vec3(0.3, 0.59, 0.11)); }\n#endif')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + RELIEF.replace(/HEIGHT/g, 'paintH'));
  };
  mat.customProgramCacheKey = () => 'relief' + k;
  mat.needsUpdate = true;
}

// Paint a material from a flat swatch, projected from the three world axes. The parts are unit shapes
// scaled to size, so ordinary UVs would stretch the paint: this lays it at one size everywhere.
function triplanar(mat, perMetre) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.triScale = { value: perMetre };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTriP;\nvarying vec3 vTriN;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n{ vec4 tw = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\ntw = instanceMatrix * tw;\n#endif\ntw = modelMatrix * tw; vTriP = tw.xyz; vTriN = mat3(modelMatrix) * objectNormal; }');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTriP;\nvarying vec3 vTriN;\nuniform float triScale;')
      .replace('#include <map_fragment>', 'float triH = 0.5;\n#ifdef USE_MAP\n{ vec3 tb = pow(abs(normalize(vTriN)), vec3(8.0)); tb /= (tb.x + tb.y + tb.z);\nvec4 tcol = texture2D(map, vTriP.zy * triScale) * tb.x + texture2D(map, vTriP.xz * triScale) * tb.y + texture2D(map, vTriP.xy * triScale) * tb.z;\ndiffuseColor *= tcol; triH = dot(tcol.rgb, vec3(0.3, 0.59, 0.11)); }\n#endif')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + RELIEF.replace(/HEIGHT/g, 'triH'));
    sh.uniforms.reliefK = { value: mat.userData.relief === undefined ? 0.035 : mat.userData.relief };
    sh.fragmentShader = sh.fragmentShader.replace('uniform float triScale;', 'uniform float triScale;\nuniform float reliefK;');
  };
  mat.customProgramCacheKey = () => 'tri' + perMetre;
}
// sheet: the painted swatch sheet, three across and two down:
// timber, iron plate, brick / stone, corrugated tin, teal boards
// cut a swatch sheet (three across, two down) into six tiles
function swatches(sheet, maxAniso) {
  const cw = sheet.width / 3, ch = sheet.height / 2, inset = 0.07;
  return (cx, cy) => {
    const c = document.createElement('canvas'); c.width = c.height = 512;
    c.getContext('2d').drawImage(sheet, (cx + inset) * cw, (cy + inset) * ch, cw * (1 - 2 * inset), ch * (1 - 2 * inset), 0, 0, 512, 512);
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso;
    return t;
  };
}
const dress = (m, map, color, perMetre, extra) => { m.map = map; m.color.set(color); Object.assign(m, extra || {}); triplanar(m, perMetre); m.needsUpdate = true; };
let painted = false, metalled = false;
export function paintMaterials(sheet, maxAniso = 8) {
  if (painted || !sheet) return;
  painted = true;
  const cut = swatches(sheet, maxAniso);
  const timber = cut(0, 0), plate = cut(1, 0), brick = cut(2, 0), stone = cut(0, 1), tin = cut(1, 1), boards = cut(2, 1);
  dress(MAT.wood, timber, 0xffffff, 0.62);
  dress(MAT.woodDark, timber, 0x9a8672, 0.62);
  dress(MAT.iron, plate, 0xd5dae0, 0.8, { metalness: 0.45, roughness: 0.55 });
  if (!metalled) dress(MAT.darkIron, plate, 0x8a8f96, 0.8, { metalness: 0.45, roughness: 0.6 });
  dress(MAT.brick, brick, 0xffffff, 0.55);
  dress(MAT.stone, stone, 0xd8d4cf, 0.4);
  dress(MAT.rust, tin, 0xffffff, 0.5, { metalness: 0.25, roughness: 0.7 });
  dress(MAT.tin, boards, 0xffffff, 0.6, { metalness: 0.05, roughness: 0.8 });
}
// the metals sheet: hammered brass, aged copper, cast iron / leather, canvas, feathers
export function paintMetals(sheet, maxAniso = 8) {
  if (metalled || !sheet) return;
  metalled = true;
  const cut = swatches(sheet, maxAniso);
  const brass = cut(0, 0), copper = cut(1, 0), castIron = cut(2, 0), leather = cut(0, 1), canvas = cut(1, 1);
  MAT.brass.userData.relief = 0.006; MAT.copper.userData.relief = 0.008; MAT.darkIron.userData.relief = 0.012;
  dress(MAT.brass, brass, 0xfff2d8, 0.7, { metalness: 0.7, roughness: 0.38 });
  dress(MAT.copper, copper, 0xffe9dc, 0.7, { metalness: 0.65, roughness: 0.45 });
  dress(MAT.darkIron, castIron, 0xb9bcc2, 1.4, { metalness: 0.5, roughness: 0.6 });
  dress(MAT.leather, leather, 0xffffff, 1.4);
  dress(MAT.fabric, canvas, 0xffffff, 1.2);
}

// Stand a loaded model in place of parts built in code: nose along +X, feet on the ground,
// sized by its length (or its height).
export function fitModel(src, { length, height, yaw = 0 }) {
  const m = src.clone(true); m.rotation.y = yaw; m.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(m), size = bb.getSize(new THREE.Vector3()), c = bb.getCenter(new THREE.Vector3());
  const holder = new THREE.Group(); holder.add(m);
  m.position.set(-c.x, -bb.min.y, -c.z);
  const k = length ? length / size.x : height / size.y;
  holder.scale.setScalar(k);
  holder.userData.size = size.multiplyScalar(k);
  holder.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
  return holder;
}

export const glow = (hex, k = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), toneMapped: false });

// shared shapes
export const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(0.5, 20, 14),
  cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 18),
  cone: new THREE.ConeGeometry(0.5, 1, 16),
  torus: new THREE.TorusGeometry(0.5, 0.06, 10, 28),
  plane: new THREE.PlaneGeometry(1, 1),
};
export function mesh(geo, mat, sx = 1, sy = 1, sz = 1, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.scale.set(sx, sy, sz); m.position.set(x, y, z);
  return m;
}
export const box = (mat, w, h, d, x, y, z) => mesh(GEO.box, mat, w, h, d, x, y, z);
// a rod between two points
export function rod(mat, a, b, r = 0.04) {
  const d = new THREE.Vector3().subVectors(b, a), len = d.length();
  const m = mesh(GEO.cyl, mat, r * 2, len, r * 2);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return m;
}
export function shadows(obj, cast = true, receive = true) {
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = cast; o.receiveShadow = receive; } });
  return obj;
}

// ── text plates (always face the camera) ─────────────────────────────────────
// style: 'brass' (dark plate, gold rim), 'nixie' (glowing amber tube text), 'bare' (text only)
export function makeLabel(opts = {}) {
  const canvas = document.createElement('canvas');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, fog: opts.fog !== false });
  const sprite = new THREE.Sprite(mat);
  const st = { text: null, color: null, h: opts.h || 0.3, style: opts.style || 'brass', max: opts.max || 34, w: 0, ch: 0 };
  sprite.userData.minPx = opts.minPx || 0;      // never smaller than this many pixels tall on screen
  sprite.userData.base = [st.h, st.h];
  sprite.userData.set = (text, color) => {
    text = String(text == null ? '' : text);
    if (text.length > st.max) text = text.slice(0, st.max - 1) + '…';
    if (text === st.text && color === st.color) return;
    st.text = text; st.color = color;
    sprite.visible = !!text;
    if (!text) return;
    const px = 56, pad = st.style === 'bare' ? 8 : 26;
    const ctx = canvas.getContext('2d');
    const font = st.style === 'nixie' ? `600 ${px}px "JetBrains Mono", Consolas, monospace` : `700 ${px}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + pad * 2, h = px + pad * 1.3;
    if (w !== st.w || h !== st.ch) { tex.dispose(); st.w = w; st.ch = h; }   // a new size needs new storage on the card
    canvas.width = w; canvas.height = h;
    ctx.font = font; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    if (st.style !== 'bare') {
      const r = 18;
      ctx.beginPath(); ctx.moveTo(r, 3); ctx.arcTo(w - 3, 3, w - 3, h - 3, r); ctx.arcTo(w - 3, h - 3, 3, h - 3, r); ctx.arcTo(3, h - 3, 3, 3, r); ctx.arcTo(3, 3, w - 3, 3, r); ctx.closePath();
      ctx.fillStyle = st.style === 'nixie' ? 'rgba(10,8,6,0.82)' : 'rgba(22,15,9,0.92)'; ctx.fill();
      ctx.lineWidth = 5; ctx.strokeStyle = st.style === 'nixie' ? 'rgba(120,80,30,0.9)' : 'rgba(212,170,92,0.95)'; ctx.stroke();
    }
    const c = color || (st.style === 'nixie' ? '#ffb347' : '#f6e3b4');
    if (st.style !== 'brass') { ctx.shadowColor = c; ctx.shadowBlur = 18; }
    ctx.fillStyle = c; ctx.fillText(text, w / 2, h / 2 + 3);
    tex.needsUpdate = true;
    sprite.userData.base = [st.h * (w / h), st.h];
    sprite.scale.set(st.h * (w / h), st.h, 1);
  };
  if (opts.text) sprite.userData.set(opts.text, opts.color);
  return sprite;
}

// ── particles: one pool for soft smoke/steam, one for glowing sparks ─────────
const softDot = (() => {
  let t = null;
  return () => {
    if (t) return t;
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.4, 'rgba(255,255,255,0.55)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    t = new THREE.CanvasTexture(c);
    return t;
  };
})();

export function makeParticles(max, additive) {
  const pos = new Float32Array(max * 3), col = new Float32Array(max * 4), size = new Float32Array(max);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('pcolor', new THREE.BufferAttribute(col, 4));
  geo.setAttribute('psize', new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: softDot() }, scale: { value: 600 } },
    vertexShader: 'attribute vec4 pcolor; attribute float psize; varying vec4 vc; uniform float scale; void main(){ vc = pcolor; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = psize * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'uniform sampler2D map; varying vec4 vc; void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vc.rgb, vc.a * t.a); }',
    transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  const live = [];
  const tmp = new THREE.Color();
  return {
    points,
    setScale(px) { mat.uniforms.scale.value = px; },
    // o: { x,y,z, vx,vy,vz, life(s), size, grow, color, a, g (gravity), drag }
    emit(o) { if (live.length < max) live.push({ vx: 0, vy: 0, vz: 0, life: 2, size: 0.3, grow: 0, a: 0.5, g: 0, drag: 0, age: 0, color: '#ffffff', ...o }); },
    get count() { return live.length; },
    clear() { live.length = 0; geo.setDrawRange(0, 0); },
    update(dt) {
      let n = 0;
      for (let i = 0; i < live.length; i++) {
        const p = live[i];
        p.age += dt;
        if (p.age >= p.life) continue;
        p.vy -= p.g * dt;
        if (p.drag) { const k = Math.exp(-p.drag * dt); p.vx *= k; p.vy *= k; p.vz *= k; }
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        const t = p.age / p.life;
        pos[n * 3] = p.x; pos[n * 3 + 1] = p.y; pos[n * 3 + 2] = p.z;
        tmp.set(p.color);
        col[n * 4] = tmp.r; col[n * 4 + 1] = tmp.g; col[n * 4 + 2] = tmp.b;
        col[n * 4 + 3] = p.a * (additive ? 1 - t : Math.sin(Math.min(1, t * 6) * Math.PI / 2) * (1 - t));
        size[n] = p.size + p.grow * t;
        live[n++] = p;
      }
      live.length = n;
      geo.setDrawRange(0, n);
      geo.attributes.position.needsUpdate = true; geo.attributes.pcolor.needsUpdate = true; geo.attributes.psize.needsUpdate = true;
    },
  };
}

// ── pipe paths: a list of points you can walk along at constant speed ────────
export function makePath(points) {
  const pts = points.map((p) => (p.isVector3 ? p : new THREE.Vector3(p[0], p[1], p[2])));
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const total = lens[lens.length - 1] || 0.001;
  return {
    pts, total,
    at(t, out) {
      const d = clamp(t, 0, 1) * total;
      let i = 1;
      while (i < lens.length - 1 && lens[i] < d) i++;
      const k = (d - lens[i - 1]) / Math.max(1e-6, lens[i] - lens[i - 1]);
      return out.lerpVectors(pts[i - 1], pts[i], k);
    },
  };
}

// a steam pipe: copper, with a brass flange on every length and a smooth elbow at every turn
export function pipeRun(points, r = 0.07, mat = MAT.copper) {
  const g = new THREE.Group();
  const pts = points.map((p) => (p.isVector3 ? p : new THREE.Vector3(p[0], p[1], p[2])));
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (a.distanceTo(b) < 0.01) continue;
    g.add(rod(mat, a, b, r));
    const d = new THREE.Vector3().subVectors(b, a).normalize(), mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    g.add(rod(MAT.brass, mid.clone().addScaledVector(d, -r * 0.5), mid.clone().addScaledVector(d, r * 0.5), r * 1.7));
    const el = mesh(GEO.sphere, mat, r * 2.4, r * 2.4, r * 2.4); el.position.copy(b); g.add(el);
  }
  return g;
}

// a box-section beam between two points, w wide and h tall
export function beam(mat, a, b, w, h) {
  const m = mesh(GEO.box, mat, w, h, a.distanceTo(b));
  m.position.addVectors(a, b).multiplyScalar(0.5); m.lookAt(b);
  return m;
}

// melt a group of still meshes into one mesh per material (hundreds of parts, a handful of draws)
export function fuse(group) {
  group.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(group.matrixWorld).invert(), by = new Map();
  group.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    if (!by.has(o.material)) by.set(o.material, []);
    by.get(o.material).push(g);
  });
  group.clear();
  for (const [mat, list] of by) {
    const merged = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (merged) { const m = new THREE.Mesh(merged, mat); m.userData.own = true; group.add(m); }
  }
  return group;
}

// a spoked flywheel, lying in the XY plane, radius r
export function flywheel(r = 0.3, mat = MAT.brass) {
  const g = new THREE.Group();
  g.add(mesh(GEO.torus, mat, r * 2, r * 2, r * 2.4));
  for (let i = 0; i < 3; i++) { const s = box(mat, r * 1.9, r * 0.12, r * 0.12, 0, 0, 0); s.rotation.z = (i * Math.PI) / 3; g.add(s); }
  const hub = mesh(GEO.cyl, MAT.iron, r * 0.36, r * 0.3, r * 0.36); hub.rotation.x = Math.PI / 2; g.add(hub);
  return g;
}

// a real gear: teeth, lightening holes and a hub, lying in the XY plane. The tooth count follows the radius,
// so any two gears made here mesh, and a pair turns at speeds in the ratio of their teeth.
const gearGeo = new Map();
export const gearTeeth = (r) => Math.max(7, Math.round(r * 36));
export function gear(r = 0.3, mat = MAT.brass, thick = 0.07) {
  const n = gearTeeth(r), key = r.toFixed(3) + ':' + thick;
  if (!gearGeo.has(key)) {
    const s = new THREE.Shape(), ri = r * 0.83, step = (Math.PI * 2) / n;
    for (let i = 0; i < n; i++) {
      for (const [rad, f] of [[ri, 0], [ri, 0.2], [r, 0.32], [r, 0.62], [ri, 0.74]]) {
        const a = (i + f) * step, x = Math.cos(a) * rad, y = Math.sin(a) * rad;
        if (i === 0 && f === 0) s.moveTo(x, y); else s.lineTo(x, y);
      }
    }
    s.closePath();
    const holes = r > 0.24 ? 5 : 3, h0 = r * 0.3, h1 = r * 0.62;
    for (let i = 0; i < holes; i++) {
      const a0 = (i / holes) * Math.PI * 2 + 0.2, a1 = ((i + 1) / holes) * Math.PI * 2 - 0.2, h = new THREE.Path();
      h.absarc(0, 0, h1, a0, a1, false); h.absarc(0, 0, h0, a1, a0, true); h.closePath(); s.holes.push(h);
    }
    const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelThickness: thick * 0.2, bevelSize: r * 0.02, bevelSegments: 1, curveSegments: 8 });
    g.translate(0, 0, -thick / 2);
    gearGeo.set(key, g);
  }
  const g = new THREE.Group();
  g.add(new THREE.Mesh(gearGeo.get(key), mat));
  const hub = mesh(GEO.cyl, MAT.copper, r * 0.42, thick * 2.1, r * 0.42); hub.rotation.x = Math.PI / 2; g.add(hub);
  const pin = mesh(GEO.cyl, MAT.darkIron, r * 0.16, thick * 2.6, r * 0.16); pin.rotation.x = Math.PI / 2; g.add(pin);
  return g;
}

// a modelled wheel on its own axle: it lies in the XY plane like the wheels built in code, d across, and
// turns about Z. Turn the group it returns, not the model inside it.
export function modelWheel(src, d) {
  const spinner = new THREE.Group(), h = fitModel(src, { height: d, yaw: Math.PI / 2 });
  h.position.y = -d / 2; spinner.add(h);
  return spinner;
}
