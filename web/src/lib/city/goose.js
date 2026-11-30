// A goose built from simple shapes and moved by maths, not by frames: every pose
// is a set of joint targets that the rig eases toward, so any change of state
// flows into the next one. About 0.95 m tall, standing at its feet, facing +X.
import { THREE, MAT, GEO, mesh, box, glow, damp, clamp, fitModel } from './kit.js';

// the modelled goose (legs, neck and head are separate parts). Until it has loaded, geese are built from shapes.
let MODEL = null;
export function setGooseModel(src) { MODEL = src; }

const POSE_OF = { idle: 'idle', thinking: 'think', coding: 'type', reading: 'read', running: 'lever', searching: 'spyglass', spawning: 'tube', testing: 'test', error: 'panic', done: 'cheer', awaiting: 'wait', sleep: 'sleep', walk: 'walk' };
// which way the goose turns for a pose: 0 = along the room, 1 = toward the viewer
const FACE_OUT = { panic: 1, cheer: 1, wait: 0.8, sleep: 0.5, think: 0.35 };

// joint targets for a pose at time t (seconds). Angles in radians.
function targets(pose, t, seed) {
  const s = Math.sin, p = { lean: 0, y: 0, neck: 0, head: 0, headYaw: 0, wl: 0, wr: 0, wlf: 0, wrf: 0, ll: 0, lr: 0, squat: 0, tail: s(t * 2.1 + seed) * 0.08 };
  const breathe = s(t * 1.6 + seed) * 0.012;
  p.y = breathe;
  switch (pose) {
    case 'walk': { const w = t * 9; p.ll = s(w) * 0.7; p.lr = -s(w) * 0.7; p.y = Math.abs(s(w)) * 0.035; p.neck = s(w * 2) * 0.06; p.head = -s(w * 2) * 0.08; p.wl = 0.05; p.wr = 0.05; p.tail = s(w) * 0.2; break; }
    case 'type': { const w = t * 15; p.lean = 0.2; p.neck = 0.25; p.head = 0.3 + s(t * 2.3) * 0.05; p.wlf = 1.05 + s(w) * 0.22; p.wrf = 1.05 - s(w) * 0.22; p.wl = 0.25; p.wr = 0.25; break; }
    case 'read': { p.neck = 0.3; p.head = 0.45 + s(t * 0.9) * 0.05; p.headYaw = s(t * 0.7) * 0.18; p.wlf = 0.9; p.wrf = 0.9; p.wl = 0.3; p.wr = 0.3; break; }
    case 'think': { p.neck = -0.12; p.head = -0.2 + s(t * 0.8) * 0.06; p.headYaw = s(t * 0.5) * 0.3; p.wrf = 1.3; p.wr = 0.5; p.ll = s(t * 5) > 0.9 ? 0.2 : 0; break; }
    case 'lever': { const k = (s(t * 3.2) + 1) / 2; p.lean = 0.12 + k * 0.3; p.wlf = 1.5 - k * 0.9; p.wrf = 1.5 - k * 0.9; p.wl = 0.2; p.wr = 0.2; p.neck = 0.1 + k * 0.15; p.squat = k * 0.05; break; }
    case 'spyglass': { p.neck = -0.25; p.head = -0.15; p.headYaw = s(t * 0.9) * 0.55; p.wrf = 1.55; p.wr = 0.35; p.wlf = 1.2; p.wl = 0.3; break; }
    case 'tube': { p.lean = 0.16; p.neck = 0.15; p.head = -0.25 + s(t * 7) * 0.07; p.wlf = 1.2; p.wl = 0.4; break; }
    case 'test': { p.neck = -0.1; p.head = -0.2; p.wrf = 2.1 + s(t * 11) * 0.12; p.wr = 0.3; p.wlf = 0.8; p.wl = 0.3; break; }
    case 'panic': { const w = t * 22; p.wl = 1.5 + s(w) * 0.6; p.wr = 1.5 - s(w) * 0.6; p.y = Math.abs(s(t * 9)) * 0.14; p.head = -0.4; p.headYaw = s(t * 13) * 0.5; p.ll = s(t * 18) * 0.5; p.lr = -s(t * 18) * 0.5; break; }
    case 'cheer': { p.wr = 2.3 + s(t * 6) * 0.25; p.wl = 0.6 + s(t * 6) * 0.15; p.y = Math.max(0, s(t * 6)) * 0.1; p.head = -0.3; break; }
    case 'wait': { p.headYaw = s(t * 1.3) * 0.45; p.head = -0.1; p.wl = 0.9 + s(t * 5) * 0.5; p.ll = s(t * 4) > 0.6 ? 0.25 : 0; break; }
    case 'ride': { p.headYaw = s(t * 0.9 + seed) * 0.5; p.wl = 0.1; p.wr = 0.1; break; }
    case 'slide': { p.wlf = 1.5; p.wrf = 1.5; p.wl = 0.5; p.wr = 0.5; p.squat = 0.08; p.ll = 0.5; p.lr = 0.5; p.head = -0.3; break; }
    case 'sleep': { p.squat = 0.2; p.lean = 0.1; p.neck = 0.9; p.head = 0.9; p.y = -0.02 + s(t * 1.1 + seed) * 0.014; p.tail = 0; break; }
    default: { p.headYaw = s(t * 0.6 + seed) * 0.35; p.head = s(t * 0.43 + seed) * 0.08; p.wl = 0.04; p.wr = 0.04; }
  }
  return p;
}

export function makeGoose(seed = 0) {
  const root = new THREE.Group();          // at the feet
  const hips = new THREE.Group(); hips.position.y = 0.4; root.add(hips);
  const body = new THREE.Group(); hips.add(body);
  body.add(mesh(GEO.sphere, MAT.white, 0.62, 0.42, 0.42, 0, 0.06, 0));
  const tail = mesh(GEO.cone, MAT.white, 0.2, 0.26, 0.24, -0.34, 0.12, 0); tail.rotation.z = Math.PI / 2 + 0.5; body.add(tail);
  // apron
  const apron = mesh(GEO.sphere, MAT.leather, 0.5, 0.36, 0.445, 0.07, -0.01, 0); body.add(apron);
  // neck -> head
  const neck = new THREE.Group(); neck.position.set(0.24, 0.16, 0); body.add(neck);
  const n1 = mesh(GEO.cyl, MAT.white, 0.13, 0.34, 0.13, 0.03, 0.15, 0); n1.rotation.z = -0.18; neck.add(n1);
  const head = new THREE.Group(); head.position.set(0.06, 0.34, 0); neck.add(head);
  head.add(mesh(GEO.sphere, MAT.white, 0.2, 0.18, 0.18, 0.02, 0, 0));
  const beak = mesh(GEO.cone, MAT.orange, 0.09, 0.2, 0.11, 0.17, -0.02, 0); beak.rotation.z = -Math.PI / 2; head.add(beak);
  const eyeM = new THREE.MeshBasicMaterial({ color: 0x15110d });
  head.add(mesh(GEO.sphere, eyeM, 0.03, 0.03, 0.03, 0.07, 0.03, 0.08), mesh(GEO.sphere, eyeM, 0.03, 0.03, 0.03, 0.07, 0.03, -0.08));
  // goggles pushed up on the head
  for (const z of [0.05, -0.05]) { const g = mesh(GEO.torus, MAT.brass, 0.085, 0.085, 0.12, 0.03, 0.09, z); g.rotation.x = Math.PI / 2 - 0.25; head.add(g); }
  head.add(box(MAT.leather, 0.14, 0.02, 0.2, -0.02, 0.07, 0));
  // wings (pivot at the shoulder)
  const wing = (z) => { const g = new THREE.Group(); g.position.set(0.1, 0.12, z); const w = mesh(GEO.sphere, MAT.white, 0.4, 0.2, 0.07, -0.13, -0.05, 0); g.add(w); body.add(g); return g; };
  const wl = wing(0.2), wr = wing(-0.2);
  // legs (pivot at the hip)
  const leg = (z) => { const g = new THREE.Group(); g.position.set(0, -0.08, z); g.add(mesh(GEO.cyl, MAT.orange, 0.035, 0.32, 0.035, 0, -0.16, 0)); g.add(box(MAT.orange, 0.13, 0.02, 0.1, 0.03, -0.32, 0)); hips.add(g); return g; };
  const ll = leg(0.09), lr = leg(-0.09);

  // things it can hold, shown only for the pose that uses them
  const props = {};
  props.spyglass = new THREE.Group();
  { const a = mesh(GEO.cyl, MAT.brass, 0.05, 0.3, 0.05); a.rotation.z = Math.PI / 2; a.position.x = 0.15; const b = mesh(GEO.cyl, MAT.copper, 0.07, 0.12, 0.07); b.rotation.z = Math.PI / 2; b.position.x = 0.34; props.spyglass.add(a, b); props.spyglass.position.set(0.12, 0.02, 0.09); head.add(props.spyglass); }
  props.book = new THREE.Group();
  { props.book.add(box(MAT.leather, 0.02, 0.2, 0.3, 0, 0, 0), box(MAT.white, 0.015, 0.18, 0.13, 0.012, 0, 0.075), box(MAT.white, 0.015, 0.18, 0.13, 0.012, 0, -0.075)); props.book.position.set(0.36, 0.2, 0); props.book.rotation.z = 0.5; body.add(props.book); }
  props.tube = new THREE.Group();
  { const liquid = glow(0x57e389, 1.6); props.tube.add(mesh(GEO.cyl, MAT.glass, 0.045, 0.2, 0.045, 0, 0.1, 0), mesh(GEO.cyl, liquid, 0.035, 0.11, 0.035, 0, 0.06, 0)); props.tube.position.set(-0.3, -0.06, 0); wr.add(props.tube); }
  props.flag = new THREE.Group();
  { props.flag.add(mesh(GEO.cyl, MAT.woodDark, 0.02, 0.5, 0.02, 0, 0.25, 0), box(glow(0x34d399, 1.3), 0.24, 0.15, 0.01, 0.12, 0.42, 0)); props.flag.position.set(-0.3, -0.05, 0); wr.add(props.flag); }
  props.cap = mesh(GEO.cone, glow(0x6d7fd6, 0.7), 0.2, 0.24, 0.2, -0.02, 0.17, 0); props.cap.rotation.z = 0.5; head.add(props.cap);
  for (const k of Object.keys(props)) props[k].visible = false;
  const SHOW = { spyglass: 'spyglass', read: 'book', test: 'tube', cheer: 'flag', sleep: 'cap' };

  // The modelled goose takes over the joints: legs swing at the hip, the neck bends at its base, the head nods
  // and turns on the neck, and the body leans from the hips. The parts built above are hidden, and the things
  // it holds move out to stand beside the new body.
  let rig = null;
  if (MODEL) {
    const holder = fitModel(MODEL, { height: 0.98, yaw: 0 }), m = holder.children[0], k = holder.scale.x;
    const P = {}; for (const n of ['legL', 'legR', 'neck', 'head', 'body']) P[n] = m.getObjectByName(n);
    if (P.legL && P.legR && P.neck && P.head && P.body) {
      P.neck.attach(P.head);
      const torso = new THREE.Group(); torso.position.set(P.legL.position.x, P.legL.position.y, (P.legL.position.z + P.legR.position.z) / 2); m.add(torso);
      torso.attach(P.body); torso.attach(P.neck);
      const legH = (P.legL.position.y + m.position.y) * k;
      hips.visible = false; root.add(holder);
      const move = (o, x, y, z, rz = 0) => { root.add(o); o.position.set(x, y, z); o.rotation.set(0, 0, rz); };
      move(props.spyglass, 0.3, 0.84, 0.1); move(props.book, 0.4, 0.5, 0, 0.5); move(props.tube, 0.34, 0.5, -0.18); move(props.flag, 0.02, 0.56, -0.24); props.cap.scale.setScalar(0.0001);            // the modelled goose keeps its goggles on; no nightcap
      rig = { apply(c) {
        const sq = Math.min(Math.max(0, c.squat), legH * 0.55);          // it sits: the feet stay in view, the belly clear of the floor
        holder.position.y = c.y - sq;
        P.legL.scale.y = P.legR.scale.y = 1 - sq / legH;
        torso.rotation.z = -c.lean * (1 - sq / legH);                    // no forward lean while sitting, or the breast dips into the floor
        torso.rotation.x = clamp((c.wl - c.wr) * 0.12, -0.16, 0.16);          // a flap shows as a shimmy
        P.neck.rotation.z = clamp(-c.neck * 0.6, -0.38, 0.22);
        P.head.rotation.z = clamp(-c.head * 0.6 + c.neck * 0.2, -0.38, 0.28); P.head.rotation.y = clamp(c.headYaw, -0.5, 0.5);
        P.legL.rotation.z = c.ll; P.legR.rotation.z = c.lr;
      } };
    }
  }

  const cur = targets('idle', 0, seed);
  const st = { pose: 'idle', x: 0, face: 1, out: 0, t: seed * 7, walking: false };
  root.traverse((o) => { if (o.isMesh) o.castShadow = true; });

  return {
    root,
    get walking() { return st.walking; },
    // state: the room's state. targetX: where in the room that work happens (metres, room-local).
    update(dt, state, targetX, motion = true, face = 0) {
      st.t += dt;
      let pose = POSE_OF[state] || 'idle';
      const dx = targetX - st.x;
      st.walking = Math.abs(dx) > 0.06;
      if (st.walking && pose !== 'sleep') {
        const step = Math.sign(dx) * Math.min(Math.abs(dx), (motion ? 1.25 : 99) * dt);
        st.x += step; st.face = Math.sign(dx) || st.face; pose = 'walk';
      } else { if (face) st.face = face; if (pose === 'idle' && st.idleFor > 40) pose = 'sleep'; }
      st.idleFor = state === 'idle' ? (st.idleFor || 0) + dt : 0;
      if (pose !== st.pose) { st.pose = pose; for (const k of Object.keys(props)) props[k].visible = SHOW[pose] === k; }
      const tg = targets(pose, motion ? st.t : 0, seed);
      const r = motion ? 9 : 99;
      for (const k of Object.keys(tg)) cur[k] = damp(cur[k], tg[k], r, dt);
      st.out = damp(st.out, pose === 'walk' ? 0 : (FACE_OUT[pose] || 0), 5, dt);
      root.position.x = st.x;
      // yaw: along the room (left or right), turned toward the viewer by `out`
      const along = st.face > 0 ? 0 : Math.PI;
      root.rotation.y = damp(root.rotation.y, along + (st.face > 0 ? -1 : 1) * st.out * (Math.PI / 2), 8, dt);
      hips.position.y = 0.4 + cur.y - cur.squat;
      body.rotation.z = -cur.lean;
      neck.rotation.z = -cur.neck;
      head.rotation.z = -cur.head + cur.neck * 0.6; head.rotation.y = cur.headYaw;
      wl.rotation.x = -cur.wl; wl.rotation.z = -cur.wlf;
      wr.rotation.x = cur.wr; wr.rotation.z = -cur.wrf;
      ll.rotation.z = cur.ll; lr.rotation.z = cur.lr;
      tail.rotation.y = cur.tail;
      if (rig) rig.apply(cur);
    },
    place(x) { st.x = x; root.position.x = x; },
    // for a goose that something else is moving (a traveller): only the joints are animated here
    animate(dt, pose, motion = true) {
      st.t += dt;
      const tg = targets(pose, motion ? st.t : 0, seed);
      for (const k of Object.keys(tg)) cur[k] = damp(cur[k], tg[k], 10, dt);
      hips.position.y = 0.4 + cur.y - cur.squat;
      body.rotation.z = -cur.lean; neck.rotation.z = -cur.neck;
      head.rotation.z = -cur.head + cur.neck * 0.6; head.rotation.y = cur.headYaw;
      wl.rotation.x = -cur.wl; wl.rotation.z = -cur.wlf; wr.rotation.x = cur.wr; wr.rotation.z = -cur.wrf;
      ll.rotation.z = cur.ll; lr.rotation.z = cur.lr; tail.rotation.y = cur.tail;
      if (rig) rig.apply(cur);
    },
    // where its head is in the room (for bubbles and sparks)
    headLocal(out) { return out.set(st.x + 0.3 * st.face, 0.95, 0); },
  };
}
