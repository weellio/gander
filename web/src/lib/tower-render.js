// Draws the Tower: a skyline of ramshackle cutaway houses, one tower per session,
// one room per agent, a goose in every room acting out what its agent is doing.
// The same code paints the live view, the poster and every frame of a time-lapse,
// so what you record is what you were watching.
//
//   const r = createTowerRenderer()
//   r.frame(ctx, W, H, scene, cam, timeMs)     paint one frame (ctx already scaled for the device)
//   r.signal(kind, roomId, timeMs)             an outside call: a light strand from the sky to the room
//   r.ship(towerId, timeMs)                    a git push: banner + fireworks
//
// scene: { rooms, layout, sky, hide, aliases, motion, signals, overlay, focusId,
//          caption: {tag, title, sub, color}, clock, endCard, watermark }
// Art comes from /art/tower_*.webp (scripts/art/); any piece that is missing is
// drawn as a plain stand-in, so the view never depends on the art being there.
import { ATLAS } from './tower-atlas.js';
import { STATE_COLORS, STATE_LABEL } from './states.js';
import { U, skyline, labelFor, hash, WORKING, SIGNALS, directorPick } from './tower-model.js';

const ART = { rooms: null, sprites: null, backdrop: null, logo: null };
let loading = null;
function image(url) { return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = url; }); }
export function loadTowerArt() {
  if (!loading) {
    loading = Promise.all([image('/art/tower_rooms.webp'), image('/art/tower_sprites.webp'), image('/art/tower_backdrop.webp'), image('/goose.png')])
      .then(([a, b, c, d]) => { ART.rooms = a; ART.sprites = b; ART.backdrop = c; ART.logo = d; return ART; });
  }
  return loading;
}

const FONT = 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif';
const POSE = { idle: 'idle', thinking: 'think', coding: 'type', reading: 'read', running: 'lever', searching: 'spyglass', spawning: 'tube', testing: 'test', error: 'panic', done: 'cheer', awaiting: 'idle' };
// where the feet are across each sprite (0 = left edge), and where in the room each state happens
const FEET = { idle: 0.5, walk: 0.5, type: 0.3, read: 0.5, think: 0.45, lever: 0.3, spyglass: 0.4, tube: 0.3, test: 0.5, panic: 0.5, cheer: 0.42, sleep: 0.5 };
const STATION = { idle: 0.5, thinking: 0.44, coding: 0.3, reading: 0.66, running: 0.2, searching: 0.7, spawning: 0.56, testing: 0.36, error: 0.5, done: 0.5, awaiting: 0.78 };
const ROOM_TINT = { workshop: '#6b4a2e', library: '#5a3a2a', lab: '#35505a', boiler: '#6a3f28', radio: '#3f4f52', drafting: '#4d5a4c', clockworks: '#5c4a2a', greenhouse: '#3f5a3c', control: '#4a4f52', common: '#5f4530' };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
function rgba(hex, a) {
  const h = (hex || '#888888').replace('#', '');
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
}
function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// ── camera helpers ───────────────────────────────────────────────────────────
export function boundsOf(layout, ids) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity;
  const set = ids ? (ids instanceof Set ? ids : new Set(ids)) : null;
  for (const c of layout.cells.values()) {
    if (set && !set.has(c.id)) continue;
    x0 = Math.min(x0, c.x); x1 = Math.max(x1, c.x + c.w); y0 = Math.min(y0, c.y);
  }
  if (!Number.isFinite(x0)) return { x: -300, y: -500, w: 600, h: 560 };
  return { x: x0 - 50, y: y0 - U.roofH - 70, w: x1 - x0 + 100, h: -(y0 - U.roofH - 70) + 40 };
}
export function fitCam(b, W, H, pad = {}) {
  const l = pad.l === undefined ? 36 : pad.l, r = pad.r === undefined ? 36 : pad.r, t = pad.t === undefined ? 56 : pad.t, bt = pad.b === undefined ? 96 : pad.b;
  const z = clamp(Math.min((W - l - r) / b.w, (H - t - bt) / b.h), 0.08, pad.maxZ || 1.5);
  // low towers do not float in the middle: the ground line stays near the bottom and the sky gets the room
  const y = Math.min(b.y + b.h / 2 + (bt - t) / (2 * z), -(H / 2 - bt) / z);
  return { x: b.x + b.w / 2 + (r - l) / (2 * z), y, z };
}
export function focusCam(cell, W, H, maxZ = 2.3) {
  const z = clamp(Math.min((W * (cell.hall ? 0.86 : 0.6)) / cell.w, (H * 0.5) / cell.h), 0.45, maxZ);
  return { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 + 26 / z, z };
}
export function roomAt(layout, cam, W, H, sx, sy, visible) {
  const wx = (sx - W / 2) / cam.z + cam.x, wy = (sy - H / 2) / cam.z + cam.y;
  for (const c of layout.cells.values()) {
    if (visible && !visible.has(c.id)) continue;
    if (wx >= c.x && wx <= c.x + c.w && wy >= c.y && wy <= c.y + c.h) return c.id;
  }
  return null;
}

// ── director: cuts between the whole skyline, one tower, and one room ─────────
// opts: { close, wide } shot lengths in ms; maxZ caps how far a close-up goes in;
// towers: true favours whole-tower shots (a time-lapse is about towers going up).
// step() returns { cam, focusId, shot, room }.
export function createDirector(opts = {}) {
  const closeMs = opts.close || 6500, wideMs = opts.wide || 5200, maxZ = opts.maxZ || 2.3;
  const cycle = opts.towers ? ['tower', 'tower', 'close', 'tower', 'wide'] : ['close', 'close', 'tower', 'close', 'wide'];
  let shot = 'wide', until = 0, focusId = null, shots = 0;
  const recent = [];
  let urgentSeen = new Map();
  function step(rooms, layout, visible, W, H, now, time) {
    const byId = new Map(rooms.map((r) => [r.id, r]));
    // something needs you or just broke: cut to it at once (once per room per 40 s)
    const urgent = rooms.find((r) => !r.ended && (r.needsYou || r.state === 'awaiting' || r.state === 'error') && r.id !== focusId && (time - (urgentSeen.get(r.id) || -1e9)) > 40000);
    if (urgent && layout.cells.has(urgent.id)) { urgentSeen.set(urgent.id, time); shot = 'close'; focusId = urgent.id; until = time + closeMs * 1.3; recent.unshift(urgent.id); }
    if (time >= until || (focusId && !layout.cells.has(focusId))) {
      const pick = directorPick(rooms.filter((r) => layout.cells.has(r.id)), now, recent);
      shot = pick ? cycle[shots++ % cycle.length] : 'wide';
      focusId = shot === 'wide' ? null : pick.id;
      until = time + (shot === 'close' ? closeMs : wideMs);
      if (focusId) { recent.unshift(focusId); if (recent.length > 5) recent.length = 5; }
    }
    let cam;
    const cell = focusId && layout.cells.get(focusId);
    if (shot === 'close' && cell) cam = focusCam(cell, W, H, maxZ);
    else if (shot === 'tower' && cell) {
      const t = layout.towers.find((x) => x.id === cell.tower);
      cam = fitCam(boundsOf(layout, t.ids.filter((id) => visible.has(id))), W, H, { maxZ: 1.25 });
    } else {
      cam = fitCam(boundsOf(layout, visible), W, H);
      // a tall narrow frame cannot hold a skyline: fill the height and drift along it
      const b = boundsOf(layout, visible);
      const zh = clamp((H - 150) / b.h, 0.1, 1.1);
      if (zh > cam.z * 1.5) {
        const span = Math.max(0, b.w - W / zh);
        cam = { x: b.x + W / zh / 2 + span * (0.5 + 0.5 * Math.sin(time / 9000)), y: b.y + b.h / 2 + 30 / zh, z: zh };
      } else cam.x += Math.sin(time / 7000) * 14 / cam.z;
    }
    return { cam, focusId: shot === 'wide' ? null : focusId, shot, room: focusId ? byId.get(focusId) : null };
  }
  return { step, cut(id, time, ms) { shot = 'close'; focusId = id; until = time + (ms || closeMs * 2); }, wide(time, ms) { shot = 'wide'; focusId = null; until = time + (ms || wideMs); } };
}

// ── the renderer ─────────────────────────────────────────────────────────────
export function createTowerRenderer() {
  const anim = new Map();     // room id -> { gx, dir, lum, seen, state, changed }
  let parts = [], strands = [], caps = [], banners = [], incidents = new Map();
  let last = 0, lastSmoke = 0, tinted = null, tintKey = '';
  const stars = Array.from({ length: 150 }, (_, i) => ({ x: (hash('sx' + i) % 10000) / 10000, y: (hash('sy' + i) % 10000) / 10000, r: 0.6 + (hash('sr' + i) % 100) / 80, p: (hash('sp' + i) % 628) / 100 }));

  // exterior pieces darken with the sky; a re-tinted copy of the sprite atlas is kept per sky step
  function spritesFor(sky, inside) {
    if (!ART.sprites || inside || sky.tintAlpha < 0.05) return ART.sprites;
    const key = sky.tint.replace(/[\d.]+\)$/, (a) => (Math.round(parseFloat(a) * 16) / 16) + ')');
    if (key !== tintKey || !tinted) {
      tinted = tinted || document.createElement('canvas');
      tinted.width = ART.sprites.width; tinted.height = ART.sprites.height;
      const c = tinted.getContext('2d');
      c.globalCompositeOperation = 'source-over'; c.clearRect(0, 0, tinted.width, tinted.height); c.drawImage(ART.sprites, 0, 0);
      c.globalCompositeOperation = 'source-atop'; c.fillStyle = key; c.fillRect(0, 0, tinted.width, tinted.height);
      tintKey = key;
    }
    return tinted;
  }
  // draw a sprite `h` world units tall with its foot point at (x, footY)
  function sprite(ctx, src, name, x, footY, h, o = {}) {
    const r = ATLAS.sprites && ATLAS.sprites[name];
    if (!r || !src) return false;
    const k = h / (o.ref || r[3]);
    const w = r[2] * k, hh = r[3] * k, ax = o.anchor === undefined ? 0.5 : o.anchor;
    ctx.save();
    ctx.translate(x, footY);
    if (o.flip) ctx.scale(-1, 1);
    if (o.rot) ctx.rotate(o.rot);
    if (o.alpha !== undefined) ctx.globalAlpha *= o.alpha;
    ctx.drawImage(src, r[0], r[1], r[2], r[3], -w * ax, -hh, w, hh);
    ctx.restore();
    return true;
  }
  function puff(x, y, o = {}) { if (parts.length < 500) parts.push({ x, y, vx: o.vx || 0, vy: o.vy === undefined ? -18 : o.vy, life: 0, max: o.max || 2600, size: o.size || 9, grow: o.grow === undefined ? 14 : o.grow, color: o.color || '#d9d2c4', a: o.a || 0.34, g: o.g || 0, kind: o.kind || 'puff' }); }
  function burst(x, y, n, colors, speed = 180) {
    for (let i = 0; i < n; i++) {
      const an = Math.random() * Math.PI * 2, sp = speed * (0.35 + Math.random() * 0.75);
      puff(x, y, { vx: Math.cos(an) * sp, vy: Math.sin(an) * sp - 40, max: 1100 + Math.random() * 700, size: 3 + Math.random() * 3, grow: 0, color: colors[i % colors.length], a: 1, g: 230, kind: 'spark' });
    }
  }

  function signal(kind, roomId, time) { if (strands.length < 40) strands.push({ kind, roomId, t0: time, dur: 2600, seed: Math.random() * 1000 }); }
  function ship(towerId, time) { banners.push({ tower: towerId, t0: time, dur: 6500 }); }

  // The far skyline, prepared once: softened and hazed so the towers in front stand
  // clear of it, and faded out at the top so the real sky (stars, sun, moon) shows.
  let hazed = null;
  function backdrop() {
    if (hazed || !ART.backdrop) return hazed;
    const bd = ART.backdrop, c = document.createElement('canvas');
    c.width = bd.width; c.height = bd.height;
    const x = c.getContext('2d');
    try { x.filter = 'blur(1.4px) saturate(0.7)'; } catch (_) {}
    x.drawImage(bd, 0, 0);
    try { x.filter = 'none'; } catch (_) {}
    const hz = x.createLinearGradient(0, 0, 0, bd.height * 0.84);
    hz.addColorStop(0, 'rgba(208,218,224,0.55)'); hz.addColorStop(0.8, 'rgba(208,218,224,0.34)'); hz.addColorStop(1, 'rgba(208,218,224,0)');
    x.fillStyle = hz; x.fillRect(0, 0, bd.width, bd.height * 0.84);
    x.globalCompositeOperation = 'destination-out';
    const fade = x.createLinearGradient(0, 0, 0, bd.height * 0.46);
    fade.addColorStop(0, 'rgba(0,0,0,1)'); fade.addColorStop(0.18, 'rgba(0,0,0,0.9)'); fade.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = fade; x.fillRect(0, 0, bd.width, bd.height * 0.46);
    hazed = c;
    return c;
  }

  function drawSky(ctx, W, H, scene, cam, time, gy) {
    const sky = scene.sky;
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, sky.top); g.addColorStop(0.78, sky.bottom); g.addColorStop(1, sky.bottom);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    if (sky.stars > 0.03) {
      ctx.fillStyle = '#fff';
      for (const s of stars) {
        const tw = scene.motion ? 0.55 + 0.45 * Math.sin(time / 900 + s.p) : 0.8;
        ctx.globalAlpha = sky.stars * tw * 0.9;
        ctx.fillRect(s.x * W, s.y * H * 0.72, s.r, s.r);
      }
      ctx.globalAlpha = 1;
    }
    // sun or moon
    const ox = W * (0.1 + 0.8 * clamp(sky.orb.x, 0, 1)), oy = H * (0.62 - 0.52 * sky.orb.y);
    const og = ctx.createRadialGradient(ox, oy, 2, ox, oy, sky.orb.moon ? 90 : 170);
    og.addColorStop(0, sky.orb.moon ? 'rgba(235,240,255,0.95)' : 'rgba(255,244,214,0.95)');
    og.addColorStop(sky.orb.moon ? 0.22 : 0.16, sky.orb.moon ? 'rgba(220,228,255,0.9)' : 'rgba(255,236,190,0.85)');
    og.addColorStop(sky.orb.moon ? 0.26 : 0.2, sky.orb.moon ? 'rgba(180,195,255,0.16)' : 'rgba(255,220,150,0.3)');
    og.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = og; ctx.fillRect(ox - 180, oy - 180, 360, 360);
    // the ground the towers stand on (the painting's own cobbles go over it)
    const gg = ctx.createLinearGradient(0, gy, 0, Math.max(gy + 1, H));
    gg.addColorStop(0, '#6a665e'); gg.addColorStop(0.12, '#4a4843'); gg.addColorStop(1, '#232323');
    ctx.fillStyle = gg; ctx.fillRect(0, gy, W, Math.max(0, H - gy));
    // the far skyline, moving a little with the camera
    const bd = backdrop();
    const horizon = 0.845;
    const py = H * 0.5 + (gy - H * 0.5) * 0.4 + H * 0.2;
    if (bd) {
      const sb = Math.max(W * 1.25 / bd.width, (H * 0.9) / bd.height) * (0.82 + 0.18 * clamp(cam.z, 0.2, 1.4));
      const bw = bd.width * sb, bh = bd.height * sb;
      let bx = (W - bw) / 2 - (cam.x - scene.layout.width / 2) * cam.z * 0.08;
      bx = clamp(bx, W - bw, 0);
      const by = Math.min(py, gy) - bh * horizon;
      ctx.drawImage(bd, bx, by, bw, bh);
    }
    // the foreground falls into shade
    const fd = ctx.createLinearGradient(0, gy + 30, 0, Math.max(gy + 31, H));
    fd.addColorStop(0, 'rgba(12,12,16,0)'); fd.addColorStop(1, 'rgba(12,12,16,0.6)');
    ctx.fillStyle = fd; ctx.fillRect(0, gy + 30, W, Math.max(0, H - gy - 30));
    if (sky.tintAlpha > 0.01) { ctx.fillStyle = sky.tint; ctx.fillRect(0, 0, W, H); }
  }

  function standIn(ctx, c) {   // a plain room when the art is not there
    ctx.fillStyle = ROOM_TINT[c.kind] || '#4a3a2c'; ctx.fillRect(c.x, c.y, c.w, c.h);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    for (let i = 0; i < c.w; i += 24) ctx.fillRect(c.x + i, c.y, 2, c.h * 0.86);
    ctx.fillStyle = '#7a4f2b'; ctx.fillRect(c.x, c.y + c.h * 0.86, c.w, c.h * 0.14);
    ctx.fillStyle = '#ffd27a'; ctx.beginPath(); ctx.arc(c.x + c.w / 2, c.y + 26, 9, 0, 7); ctx.fill();
    ctx.strokeStyle = '#2a1b10'; ctx.lineWidth = 6; ctx.strokeRect(c.x + 3, c.y + 3, c.w - 6, c.h - 6);
  }

  function frame(ctx, W, H, scene, cam, time) {
    const dt = clamp(time - last, 0, 120); last = time;
    const z = cam.z, sky = scene.sky, motion = scene.motion !== false;
    const night = clamp(sky.tintAlpha / 0.55, 0, 1);
    const layout = scene.layout;
    const rooms = scene.rooms.filter((r) => layout.cells.has(r.id));
    const visible = new Set(rooms.map((r) => r.id));
    const byId = new Map(rooms.map((r) => [r.id, r]));
    const gy = (0 - cam.y) * z + H / 2;
    const sx = (wx) => (wx - cam.x) * z + W / 2, sy = (wy) => (wy - cam.y) * z + H / 2;

    ctx.save();
    if (scene.overlay) ctx.clearRect(0, 0, W, H); else drawSky(ctx, W, H, scene, cam, time, gy);

    // per-room animation state, and the things that happen on a change
    for (const r of rooms) {
      const c = layout.cells.get(r.id);
      let a = anim.get(r.id);
      const station = c.x + c.w * (c.hall ? 0.18 + 0.64 * (STATION[r.state] ?? 0.5) : (STATION[r.state] ?? 0.5));
      if (!a) {
        // in a time-lapse every room that turns up is new; live, only one born a moment ago is
        const fresh = scene.lapse ? true : (r.age !== undefined && r.age < 4000 && anim.size > 0);
        a = { gx: station, dir: 1, lum: 0, seen: fresh ? time : time - 5000, state: r.state, changed: time - 5000 };
        anim.set(r.id, a);
        if (r.state === 'error' && !r.ended && !incidents.has(c.tower)) incidents.set(c.tower, { t0: time, room: r.id });
        if (fresh && motion) {
          const hall = layout.cells.get(c.home);   // its own session's hall
          if (hall && hall.id !== c.id) caps.push({ x0: hall.x + hall.w / 2, y0: hall.y + hall.h / 2, x1: c.x + c.w / 2, y1: c.y + c.h / 2, t0: time, dur: 900, color: '#ffd27a' });
          for (let i = 0; i < 10; i++) puff(c.x + Math.random() * c.w, c.y + c.h - 4, { vx: (Math.random() - 0.5) * 60, vy: -10 - Math.random() * 20, max: 1200, size: 8, color: '#cbb89a', a: 0.4 });
        }
      }
      if (a.state !== r.state) {
        if (motion) {
          if (r.state === 'done') {
            burst(c.x + c.w / 2, c.y + c.h * 0.35, 26, ['#10B981', '#F59E0B', '#6366F1', '#EC4899', '#fde68a'], 150);
            const hall = layout.cells.get(c.home);
            if (hall && hall.id !== c.id) caps.push({ x0: c.x + c.w / 2, y0: c.y + c.h / 2, x1: hall.x + hall.w / 2, y1: hall.y + hall.h / 2, t0: time, dur: 1100, color: '#86efac' });
          } else if (r.state === 'error') burst(c.x + c.w / 2, c.y + c.h * 0.4, 18, ['#EF4444', '#fca5a5', '#f97316'], 170);
        }
        if (r.state === 'error' && !incidents.has(c.tower)) incidents.set(c.tower, { t0: time, room: r.id });
        a.state = r.state; a.changed = time;
      }
      // goose walks to where its state happens
      const sp = 190 * dt / 1000;
      if (!motion || Math.abs(station - a.gx) > c.w * 0.9) a.gx = station;
      else if (Math.abs(station - a.gx) > 1) { a.dir = station > a.gx ? 1 : -1; a.gx += clamp(station - a.gx, -sp, sp); a.walking = true; } else a.walking = false;
      // how lit the room is
      const working = WORKING.has(r.state) || r.state === 'awaiting' || r.state === 'error' || r.needsYou;
      const target = r.ended ? 0.1 : working ? 1 : r.state === 'done' ? (time - a.changed < 9000 ? 0.9 : 0.16) : r.stalled ? 0.3 : 0.52;
      a.lum = motion ? a.lum + (target - a.lum) * clamp(dt / 500, 0, 1) : target;
    }
    for (const id of anim.keys()) if (!visible.has(id)) anim.delete(id);
    // an incident ends when nothing in that tower is in error any more
    for (const [tid, inc] of incidents) {
      const still = rooms.some((r) => layout.cells.get(r.id).tower === tid && r.state === 'error' && !r.ended);
      if (!still && !inc.end) inc.end = time;
      if (inc.end && time - inc.end > 6000) incidents.delete(tid);
    }

    ctx.translate(W / 2 - cam.x * z, H / 2 - cam.y * z);
    ctx.scale(z, z);
    const sprOut = spritesFor(sky, false);
    const sk = skyline(layout, visible);
    const woodA = `rgb(${Math.round(70 - 34 * night)},${Math.round(48 - 22 * night)},${Math.round(32 - 6 * night)})`;
    const woodB = `rgb(${Math.round(44 - 20 * night)},${Math.round(30 - 12 * night)},${Math.round(22 - 2 * night)})`;

    // stilts
    for (const s of sk.stilts) {
      const sr = ATLAS.sprites && ATLAS.sprites.part_stilts;
      if (sr && sprOut) {   // the timber platform, side by side under the whole width
        const n = Math.max(1, Math.round(s.w / 300)), w = s.w / n;
        for (let i = 0; i < n; i++) ctx.drawImage(sprOut, sr[0], sr[1], sr[2], sr[3], s.x + i * w - 3, s.y - 8, w + 6, s.h + 12);
        continue;
      }
      ctx.fillStyle = woodB;
      const n = Math.max(2, Math.round(s.w / 120));
      for (let i = 0; i <= n; i++) ctx.fillRect(s.x + 14 + (s.w - 40) * (i / n), s.y, 12, s.h);
      ctx.strokeStyle = woodB; ctx.lineWidth = 5; ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const xa = s.x + 20 + (s.w - 40) * (i / n), xb = s.x + 20 + (s.w - 40) * ((i + 1) / n);
        ctx.moveTo(xa, s.y + 6); ctx.lineTo(xb, s.y + s.h); ctx.moveTo(xb, s.y + 6); ctx.lineTo(xa, s.y + s.h);
      }
      ctx.stroke();
      ctx.fillStyle = woodA; ctx.fillRect(s.x - 12, s.y - 2, s.w + 24, 12);
    }

    // a shadow where each tower meets the ground, and a street lamp beside it
    for (const t of layout.towers) {
      if (!visible.has(t.id)) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.beginPath(); ctx.ellipse(t.x + t.w / 2, 6, t.w * 0.56, 15, 0, 0, 7); ctx.fill();
      sprite(ctx, sprOut, 'part_lamp', t.x - 76, 8, 200);
    }

    // rooms, lowest floor first
    const order = rooms.slice().sort((p, q) => layout.cells.get(p.id).floor - layout.cells.get(q.id).floor);
    const zoomText = z;
    for (const r of order) {
      const c = layout.cells.get(r.id), a = anim.get(r.id);
      const born = motion ? ease((time - a.seen) / 1300) : 1;
      ctx.save();
      if (born < 1) { ctx.globalAlpha = born; ctx.translate(0, -(1 - born) * 46); }
      const rect = (c.hall ? ATLAS.halls : ATLAS.rooms)[c.kind];
      if (rect && ART.rooms) ctx.drawImage(ART.rooms, rect[0] + 2, rect[1] + 2, rect[2] - 4, rect[3] - 4, c.x, c.y, c.w, c.h);
      else standIn(ctx, c);

      // the goose
      const gone = r.ended || (r.state === 'done' && time - a.changed > 9000 && !c.hall);
      if (!gone) {
        const footY = c.y + c.h * 0.925, gh = c.h * 0.6;
        const ref = ATLAS.sprites && ATLAS.sprites.goose_idle ? ATLAS.sprites.goose_idle[3] : 190;
        const asleep = r.stalled || (r.state === 'idle' && time - a.changed > 90000);
        let pose = a.walking ? 'walk' : asleep ? 'sleep' : (POSE[r.state] || 'idle');
        const bob = motion ? (a.walking ? Math.abs(Math.sin(time / 90)) * 5 : Math.sin(time / 520 + (hash(r.id) % 10)) * 1.6) : 0;
        const flip = a.walking && a.dir < 0;
        const ok = sprite(ctx, ART.sprites, 'goose_' + pose, a.gx, footY - bob, gh, { ref, anchor: FEET[pose], flip });
        if (!ok) {   // stand-in goose
          ctx.fillStyle = '#f4efe6'; ctx.beginPath(); ctx.ellipse(a.gx, footY - gh * 0.3, gh * 0.24, gh * 0.3, 0, 0, 7); ctx.fill();
          ctx.beginPath(); ctx.arc(a.gx + gh * 0.12, footY - gh * 0.72, gh * 0.13, 0, 7); ctx.fill();
          ctx.fillStyle = '#f59e0b'; ctx.fillRect(a.gx + gh * 0.2, footY - gh * 0.74, gh * 0.16, gh * 0.06);
        }
        // a bubble for the states that want a person
        if (r.needsYou || r.state === 'awaiting' || r.state === 'error') {
          const col = r.state === 'error' ? '#EF4444' : '#F59E0B';
          const by = footY - gh - 20 - (motion ? Math.abs(Math.sin(time / 300)) * 5 : 0);
          ctx.fillStyle = col; ctx.beginPath(); ctx.arc(a.gx, by, 13, 0, 7); ctx.fill();
          ctx.beginPath(); ctx.moveTo(a.gx - 5, by + 10); ctx.lineTo(a.gx, by + 20); ctx.lineTo(a.gx + 5, by + 10); ctx.fill();
          ctx.fillStyle = '#fff'; ctx.font = `800 18px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('!', a.gx, by + 1);
        } else if (asleep && motion) {
          ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.font = `700 15px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
          const k = (time / 1400) % 1;
          ctx.globalAlpha *= 1 - k; ctx.fillText('z', a.gx + 26 + k * 10, footY - gh * 0.7 - k * 26); ctx.globalAlpha /= Math.max(0.001, 1 - k);
        }
      }
      // lights: an unlit room goes dark blue, and darker still at night
      const dark = (1 - a.lum) * (0.5 + 0.34 * night);
      if (dark > 0.01) { ctx.fillStyle = `rgba(8,11,30,${dark.toFixed(3)})`; ctx.fillRect(c.x, c.y, c.w, c.h); }
      if (!r.ended && (r.state === 'error' || r.needsYou || r.state === 'awaiting')) {
        const col = r.state === 'error' ? '#EF4444' : '#F59E0B';
        const p = motion ? 0.1 + 0.12 * (0.5 + 0.5 * Math.sin(time / 260)) : 0.16;
        ctx.fillStyle = rgba(col, p); ctx.fillRect(c.x, c.y, c.w, c.h);
        ctx.strokeStyle = rgba(col, 0.9); ctx.lineWidth = 5; ctx.strokeRect(c.x + 2.5, c.y + 2.5, c.w - 5, c.h - 5);
      }
      if (scene.focusId === r.id) { ctx.strokeStyle = 'rgba(255,236,170,0.95)'; ctx.lineWidth = 3 / Math.max(0.5, z) + 2; ctx.strokeRect(c.x + 1, c.y + 1, c.w - 2, c.h - 2); }

      // the brass plate: name + a lamp in the state colour + the state in words
      if (zoomText > 0.34 && !gone) {
        const fs = c.hall ? 15 : 13;
        const name = labelFor(r, scene.hide, scene.aliases);
        const st = STATE_LABEL[r.state] || r.state;
        ctx.font = `600 ${fs}px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        const showState = zoomText > 0.6;
        let text = name.length > (c.hall ? 34 : 18) ? name.slice(0, c.hall ? 33 : 17) + '…' : name;
        const tw = ctx.measureText(text).width, sw = showState ? ctx.measureText(' · ' + st).width : 0;
        const pw = tw + sw + 32, ph = fs + 10, px = c.x + 8, py = c.y + 8;
        ctx.fillStyle = 'rgba(24,15,9,0.82)'; rr(ctx, px, py, pw, ph, 5); ctx.fill();
        ctx.strokeStyle = 'rgba(201,163,90,0.75)'; ctx.lineWidth = 1; ctx.stroke();
        const col = STATE_COLORS[r.state] || '#888';
        ctx.fillStyle = col; ctx.beginPath(); ctx.arc(px + 12, py + ph / 2, 4.5, 0, 7); ctx.fill();
        ctx.fillStyle = '#f3deb0'; ctx.fillText(text, px + 23, py + ph / 2 + 0.5);
        if (showState) { ctx.fillStyle = 'rgba(243,222,176,0.72)'; ctx.fillText(' · ' + st, px + 23 + tw, py + ph / 2 + 0.5); }
      }
      // how full the session's context is: a brass gauge down the hall's left wall
      if (c.hall && typeof r.ctxPct === 'number' && !r.ended && z > 0.3) {
        const gx = c.x - 15, gy2 = c.y + 24, gh2 = c.h - 48, f = clamp(r.ctxPct, 0, 1);
        ctx.fillStyle = 'rgba(20,14,10,0.85)'; rr(ctx, gx, gy2, 10, gh2, 5); ctx.fill();
        ctx.fillStyle = f > 0.85 ? '#EF4444' : f > 0.65 ? '#F59E0B' : '#38bdf8';
        rr(ctx, gx + 2, gy2 + 2 + (gh2 - 4) * (1 - f), 6, (gh2 - 4) * f, 3); ctx.fill();
        ctx.strokeStyle = 'rgba(201,163,90,0.9)'; ctx.lineWidth = 1.5; rr(ctx, gx, gy2, 10, gh2, 5); ctx.stroke();
        if (z > 0.75) { ctx.fillStyle = '#f3deb0'; ctx.font = `600 10px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(Math.round(f * 100) + '%', gx + 5, gy2 + gh2 + 3); }
      }
      ctx.restore();

      // steam from a working room's side pipe
      if (motion && !r.ended && (r.state === 'running' || r.state === 'testing' || r.state === 'coding') && time - lastSmoke > 0 && Math.random() < dt / (r.state === 'coding' ? 900 : 380)) {
        const left = c.hall || c.col === 0;
        puff(left ? c.x - 4 : c.x + c.w + 4, c.y + 34, { vx: (left ? -1 : 1) * (6 + Math.random() * 10), vy: -22 - Math.random() * 14 });
      }
    }

    // roofs and what stands on them
    for (const rf of sk.roofs) {
      const over = rf.wide ? 44 : 26;
      const name = rf.wide ? ['roof_gable', 'roof_flat', 'roof_barrel'][rf.variant] : ['part_roof_gable', 'part_roof_tank', 'part_roof_dome'][rf.variant];
      const r = ATLAS.sprites && ATLAS.sprites[name];
      const w = rf.w + over * 2;
      if (r && sprOut) {
        const h = w * (r[3] / r[2]);
        ctx.drawImage(sprOut, r[0], r[1], r[2], r[3], rf.x - over, rf.y - h + 5, w, h);
      } else {
        ctx.fillStyle = woodB; ctx.beginPath(); ctx.moveTo(rf.x - over, rf.y + 2); ctx.lineTo(rf.x + rf.w / 2, rf.y - (rf.wide ? 86 : 62)); ctx.lineTo(rf.x + rf.w + over, rf.y + 2); ctx.closePath(); ctx.fill();
        ctx.fillStyle = woodA; ctx.fillRect(rf.x - over, rf.y - 6, w, 8);
      }
    }
    // a flag on every finished room, an aerial on every searching one
    for (const r of rooms) {
      const c = layout.cells.get(r.id), a = anim.get(r.id);
      if (c.hall) continue;
      const out = c.col === 0 ? c.x - 2 : c.x + c.w + 2;
      if (r.state === 'done' || (r.ended && !r.root)) sprite(ctx, sprOut, 'part_flag', out, c.y + 64, 54, { flip: c.col === 0, anchor: 0.1, alpha: 0.95 });
      if (r.state === 'searching' && !r.ended && motion) {
        ctx.strokeStyle = rgba('#38bdf8', 0.7); ctx.lineWidth = 2.5;
        for (let i = 0; i < 3; i++) { const k = ((time / 900) + i / 3) % 1; ctx.globalAlpha = 1 - k; ctx.beginPath(); ctx.arc(out, c.y + 30, 8 + k * 34, c.col === 0 ? Math.PI * 0.75 : -Math.PI * 0.25, c.col === 0 ? Math.PI * 1.25 : Math.PI * 0.25); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      void a;
    }

    // the name board under each hall
    if (z > 0.13) {
      for (const t of layout.towers) {
        if (!visible.has(t.id)) continue;
        const hall = layout.cells.get(t.id), r = byId.get(t.id);
        const text = labelFor(r, scene.hide, scene.aliases);
        const fs = clamp(13 / z, 24, 64);   // never smaller than about 13 px on screen
        ctx.font = `700 ${fs}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const label = text.length > 26 ? text.slice(0, 25) + '…' : text;
        const tw = Math.min(hall.w + 60, ctx.measureText(label).width + 36), bh = fs + 14, bx = hall.x + hall.w / 2 - tw / 2, by = hall.y + hall.h + (U.stilt - bh) / 2;
        ctx.fillStyle = 'rgba(26,17,10,0.94)'; rr(ctx, bx, by, tw, bh, 6); ctx.fill();
        ctx.strokeStyle = '#c9a35a'; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = '#f6e3b4'; ctx.fillText(label, hall.x + hall.w / 2, by + bh / 2 + 1, hall.w + 30);
      }
    }

    // warm light spilling out of every lit room; it carries the whole picture at night
    ctx.globalCompositeOperation = 'lighter';
    for (const r of rooms) {
      const c = layout.cells.get(r.id), a = anim.get(r.id);
      if (a.lum < 0.3 || scene.overlay) continue;   // on a see-through page the glow would veil whatever is behind
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2, rad = c.w * 0.85;
      const col = r.state === 'error' ? '#ff5a4a' : (r.needsYou || r.state === 'awaiting') ? '#ffb020' : '#ffb766';
      const g = ctx.createRadialGradient(cx, cy, c.h * 0.2, cx, cy, rad);
      g.addColorStop(0, rgba(col, (0.05 + 0.2 * night) * a.lum)); g.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = g; ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
    }
    if (night > 0.15 && !scene.overlay && ATLAS.sprites && ATLAS.sprites.part_lamp) {   // the street lamps come on
      for (const t of layout.towers) {
        if (!visible.has(t.id)) continue;
        const lx = t.x - 58, ly = -150;
        const g = ctx.createRadialGradient(lx, ly, 4, lx, ly, 150);
        g.addColorStop(0, `rgba(255,196,110,${(0.55 * night).toFixed(3)})`); g.addColorStop(1, 'rgba(255,196,110,0)');
        ctx.fillStyle = g; ctx.fillRect(lx - 150, ly - 150, 300, 300);
      }
    }
    ctx.globalCompositeOperation = 'source-over';

    // parcels in the pipes: hall -> new room, finished room -> hall
    caps = caps.filter((p) => time - p.t0 < p.dur);
    for (const p of caps) {
      const k = ease((time - p.t0) / p.dur);
      const x = p.x0 + (p.x1 - p.x0) * k, y = p.y0 + (p.y1 - p.y0) * k - Math.sin(k * Math.PI) * 40;
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(x, y, 1, x, y, 26); g.addColorStop(0, rgba(p.color, 0.95)); g.addColorStop(1, rgba(p.color, 0));
      ctx.fillStyle = g; ctx.fillRect(x - 26, y - 26, 52, 52);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#fff7df'; ctx.beginPath(); ctx.arc(x, y, 4.5, 0, 7); ctx.fill();
    }

    // steam, sparks, confetti
    const keep = [];
    for (const p of parts) {
      p.life += dt; if (p.life >= p.max) continue;
      p.vy += p.g * dt / 1000; p.x += p.vx * dt / 1000; p.y += p.vy * dt / 1000;
      const k = p.life / p.max;
      if (p.kind === 'spark') { ctx.globalAlpha = 1 - k * k; ctx.fillStyle = p.color; ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size); }
      else { ctx.globalAlpha = p.a * (1 - k) * (1 - 0.5 * night); ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.size + p.grow * k, 0, 7); ctx.fill(); }
      keep.push(p);
    }
    ctx.globalAlpha = 1; parts = keep;

    // SHIPPED: a banner across the hall and fireworks over the tower
    banners = banners.filter((b) => time - b.t0 < b.dur && visible.has(b.tower));
    for (const b of banners) {
      const hall = layout.cells.get(b.tower); if (!hall) continue;
      const k = (time - b.t0) / b.dur, open = ease(k * 6), close = 1 - ease((k - 0.88) * 9);
      const w = (hall.w + 40) * open * close, h = 54, x = hall.x + hall.w / 2 - w / 2, y = hall.y - 28;   // across the hall's top beam, clear of the goose
      if (w > 8) {
        ctx.fillStyle = '#b3261e'; rr(ctx, x, y, w, h, 6); ctx.fill();
        ctx.strokeStyle = '#f6d98a'; ctx.lineWidth = 3; ctx.stroke();
        if (open > 0.9) { ctx.fillStyle = '#fff3cf'; ctx.font = `800 34px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('SHIPPED!', hall.x + hall.w / 2, y + h / 2 + 2); }
      }
      if (motion && !b.fired) b.fired = 0;
      if (motion && b.fired < 5 && k > b.fired * 0.13) {
        const tw = layout.towers.find((t) => t.id === b.tower);
        const top = Math.min(...tw.ids.filter((id) => visible.has(id)).map((id) => layout.cells.get(id).y));
        burst(hall.x + hall.w * (0.15 + 0.7 * Math.random()), top - 150 - Math.random() * 130, 44, ['#fde68a', '#f472b6', '#60a5fa', '#34d399', '#fb923c'], 260);
        b.fired++;
      }
    }
    // INCIDENT: a red plate and a running clock over the tower until the error clears
    for (const [tid, inc] of incidents) {
      const tw = layout.towers.find((t) => t.id === tid); if (!tw || !visible.has(tid)) continue;
      const hall = layout.cells.get(tid);
      const top = Math.min(...tw.ids.filter((id) => visible.has(id)).map((id) => layout.cells.get(id).y));
      const secs = Math.floor(((inc.end || time) - inc.t0) / 1000);
      const text = inc.end ? `RESOLVED IN ${fmtClock(secs)}` : `INCIDENT ${fmtClock(secs)}`;
      ctx.font = `800 22px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(text).width + 34, x = hall.x + hall.w / 2 - w / 2, y = top - U.roofH - 64;
      ctx.fillStyle = inc.end ? '#0f7a55' : (motion && Math.floor(time / 500) % 2 ? '#7f1d1d' : '#b91c1c'); rr(ctx, x, y, w, 40, 6); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fillText(text, hall.x + hall.w / 2, y + 21);
    }
    ctx.restore();

    // ── screen space ─────────────────────────────────────────────────────────
    if (scene.signals !== false) drawSignals(ctx, W, H, scene, time, layout, sx, sy, motion, sprOut);
    if (!scene.overlay) {   // ground haze + a soft vignette
      const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.45, W / 2, H / 2, Math.max(W, H) * 0.78);
      v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, `rgba(4,6,16,${0.3 + 0.22 * night})`);
      ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
    }
    if (scene.clock) drawClock(ctx, W, scene);
    if (scene.caption) drawCaption(ctx, W, H, scene.caption, motion, time);
    if (scene.watermark) drawMark(ctx, W, H);
    if (scene.endCard) drawEndCard(ctx, W, H, scene.endCard);
  }

  function drawSignals(ctx, W, H, scene, time, layout, sx, sy, motion, sprOut) {
    const nodes = { w: { x: W * 0.2, y: Math.max(98, H * 0.15) }, m: { x: W * 0.52, y: Math.max(84, H * 0.11) }, n: { x: W * 0.82, y: Math.max(102, H * 0.16) } };
    strands = strands.filter((s) => time - s.t0 < s.dur + 500);
    const hot = { w: 0, m: 0, n: 0 };
    for (const s of strands) hot[s.kind] = Math.max(hot[s.kind], 1 - (time - s.t0) / (s.dur + 500));
    // the sky stations: where outside calls come from
    for (const k of Object.keys(nodes)) {
      const n = nodes[k], sig = SIGNALS[k], bobY = motion ? Math.sin(time / 1700 + k.charCodeAt(0)) * 5 : 0;
      n.y += bobY;
      const al = 0.3 + 0.7 * hot[k];
      if (k === 'w' && sprite(ctx, sprOut, 'part_airship', n.x, n.y + 26, 58, { alpha: 0.55 + 0.45 * hot[k] })) { /* the airship carries the web */ }
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(n.x, n.y, 1, n.x, n.y, 30 + 26 * hot[k]);
      g.addColorStop(0, rgba(sig.color, 0.85 * al)); g.addColorStop(0.3, rgba(sig.color, 0.3 * al)); g.addColorStop(1, rgba(sig.color, 0));
      ctx.fillStyle = g; ctx.fillRect(n.x - 60, n.y - 60, 120, 120);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = `rgba(255,255,255,${0.45 + 0.5 * hot[k]})`; ctx.font = `600 11px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(sig.label.toUpperCase(), n.x, n.y + 30);
    }
    // the strands
    ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
    for (const s of strands) {
      const c = layout.cells.get(s.roomId); if (!c) continue;
      const n = nodes[s.kind], col = SIGNALS[s.kind].color;
      const x1 = sx(c.x + c.w / 2), y1 = sy(c.y + c.h * 0.4);
      const k = (time - s.t0) / s.dur, head = motion ? ease(k * 1.5) : 1, fade = k < 0.7 ? 1 : clamp(1 - (k - 0.7) / 0.5, 0, 1);
      for (let f = 0; f < 5; f++) {
        const off = (f - 2) * 26 + Math.sin(s.seed + f * 1.7 + (motion ? time / 600 : 0)) * 18;
        const c1x = n.x + off * 1.4, c1y = n.y + (y1 - n.y) * 0.35, c2x = x1 - off, c2y = n.y + (y1 - n.y) * 0.72;
        ctx.beginPath(); ctx.moveTo(n.x, n.y);
        const N = 26, upto = Math.max(1, Math.round(N * head));
        let px = n.x, py = n.y;
        for (let i = 1; i <= upto; i++) {
          const t = i / N, u = 1 - t;
          px = u * u * u * n.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x1;
          py = u * u * u * n.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y1;
          ctx.lineTo(px, py);
        }
        ctx.strokeStyle = rgba(col, (f === 2 ? 0.5 : 0.2) * fade); ctx.lineWidth = f === 2 ? 2.6 : 1.3; ctx.stroke();
        if (f === 2 && head < 1) { const g = ctx.createRadialGradient(px, py, 0, px, py, 16); g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(0.3, rgba(col, 0.7)); g.addColorStop(1, rgba(col, 0)); ctx.fillStyle = g; ctx.fillRect(px - 16, py - 16, 32, 32); }
      }
      if (head >= 1 && k < 1.1) { const rk = clamp((k - 0.66) / 0.4, 0, 1); ctx.strokeStyle = rgba(col, 0.8 * (1 - rk)); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x1, y1, 6 + rk * 46, 0, 7); ctx.stroke(); }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawClock(ctx, W, scene) {
    const text = scene.clock;
    ctx.font = `700 ${Math.round(clamp(W / 46, 15, 30))}px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const fs = parseInt(ctx.font.match(/(\d+)px/)[1], 10);
    const w = ctx.measureText(text).width + fs * 1.4, h = fs * 1.9, x = fs, y = fs;
    ctx.fillStyle = 'rgba(10,12,24,0.62)'; rr(ctx, x, y, w, h, h / 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(text, x + fs * 0.7, y + h / 2 + 1);
  }

  function drawCaption(ctx, W, H, cap, motion, time) {
    const big = clamp(W / 38, 15, 34) * (cap.scale || 1), small = big * 0.62, pad = big * 0.8;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.font = `700 ${big}px ${FONT}`;
    const title = fit(ctx, cap.title || '', W * 0.8);
    const tw = ctx.measureText(title).width;
    ctx.font = `500 ${small}px ${FONT}`;
    const sub = fit(ctx, cap.sub || '', W * 0.8);
    const sw = ctx.measureText(sub).width;
    ctx.font = `800 ${small * 0.86}px ${FONT}`;
    const tagW = cap.tag ? ctx.measureText(cap.tag).width + small * 2.1 : 0;
    const w = Math.max(tw, sw + small * 1.2, tagW) + pad * 2, h = big + small + pad * 1.9 + (cap.tag ? small * 1.5 : 0);
    const x = pad, y = H - h - pad;
    ctx.fillStyle = 'rgba(10,12,24,0.74)'; rr(ctx, x, y, w, h, 12); ctx.fill();
    ctx.fillStyle = cap.color || '#F59E0B'; rr(ctx, x, y, 6, h, 3); ctx.fill();
    let ty = y + pad;
    if (cap.tag) {
      const on = !motion || Math.floor(time / 600) % 2 === 0;
      ctx.fillStyle = on ? '#ef4444' : 'rgba(239,68,68,0.35)'; ctx.beginPath(); ctx.arc(x + pad + small * 0.4, ty + small * 0.36, small * 0.34, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.86)'; ctx.font = `800 ${small * 0.86}px ${FONT}`; ctx.fillText(cap.tag, x + pad + small * 1.1, ty + small * 0.68);
      ty += small * 1.5;
    }
    ctx.fillStyle = '#fff'; ctx.font = `700 ${big}px ${FONT}`; ctx.fillText(title, x + pad, ty + big * 0.82);
    ctx.fillStyle = cap.color || '#F59E0B'; ctx.beginPath(); ctx.arc(x + pad + small * 0.36, ty + big + small * 0.82, small * 0.3, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.86)'; ctx.font = `500 ${small}px ${FONT}`; ctx.fillText(sub, x + pad + small * 1.0, ty + big + small * 1.12);
  }
  function fit(ctx, text, max) { let t = String(text); if (ctx.measureText(t).width <= max) return t; while (t.length > 4 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1); return t + '…'; }

  function drawMark(ctx, W, H) {
    const s = clamp(W / 52, 13, 24), pad = s * 0.9;
    ctx.font = `700 ${s}px ${FONT}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const tw = ctx.measureText('gander').width, ih = s * 1.5;
    const w = tw + ih + s * 1.3, h = ih + s * 0.5, x = W - w - pad, y = H - h - pad;
    ctx.fillStyle = 'rgba(10,12,24,0.6)'; rr(ctx, x, y, w, h, h / 2); ctx.fill();
    if (ART.logo) ctx.drawImage(ART.logo, x + s * 0.4, y + (h - ih) / 2, ih, ih);
    ctx.fillStyle = '#fff'; ctx.fillText('gander', x + w - s * 0.6, y + h / 2 + 1);
  }

  function drawEndCard(ctx, W, H, card) {
    const a = clamp(card.alpha, 0, 1);
    ctx.save(); ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(6,8,20,0.82)'; ctx.fillRect(0, 0, W, H);
    const u = Math.min(W, H) / 20, cx = W / 2;
    let y = H * (H > W ? 0.2 : 0.14);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f6d98a'; ctx.font = `600 ${u * 0.72}px ${FONT}`; ctx.fillText(card.kicker || '', cx, y); y += u * 1.5;
    ctx.fillStyle = '#fff'; ctx.font = `800 ${u * 1.5}px ${FONT}`; ctx.fillText(card.title || '', cx, y, W * 0.9); y += u * 2.2;
    const stats = card.stats || [];
    const cols = H > W ? 2 : Math.min(stats.length, 3), rows = Math.ceil(stats.length / cols);
    const cw = Math.min(W * 0.86 / cols, u * 7.2), ch = u * 3.5, gx = cx - (cw * cols) / 2;
    stats.forEach((s, i) => {
      const x = gx + (i % cols) * cw + cw / 2, yy = y + Math.floor(i / cols) * ch;
      ctx.fillStyle = '#fff'; ctx.font = `800 ${u * 1.7}px ${FONT}`; ctx.fillText(String(s[0]), x, yy + u * 0.9, cw * 0.92);
      ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.font = `500 ${u * 0.58}px ${FONT}`; ctx.fillText(s[1], x, yy + u * 2.25, cw * 0.92);
    });
    y += rows * ch + u * 1.1;
    const ih = u * 1.8;
    if (ART.logo) ctx.drawImage(ART.logo, cx - ih / 2, y - ih * 0.2, ih, ih);
    ctx.fillStyle = '#fff'; ctx.font = `700 ${u * 0.8}px ${FONT}`; ctx.fillText('made with Gander', cx, y + ih * 1.25);
    ctx.fillStyle = 'rgba(255,255,255,0.62)'; ctx.font = `500 ${u * 0.55}px ${FONT}`; ctx.fillText('github.com/weellio/gander', cx, y + ih * 1.25 + u * 0.95);
    ctx.restore();
  }

  return { frame, signal, ship, reset() { anim.clear(); parts = []; strands = []; caps = []; banners = []; incidents = new Map(); last = 0; } };
}

function fmtClock(s) { return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
