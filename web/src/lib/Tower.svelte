<script>
  // 🏙 The Tower: every session is a ramshackle tower, every agent a lit room with
  // a goose in it. A director cuts between the skyline and whoever is busy, light
  // strands come down from the sky when an agent calls outside, and the whole day
  // can be exported as a short time-lapse or a poster.
  import { onMount } from 'svelte';
  import { STATE_COLORS, STATE_LABEL } from './states.js';
  import { towerDirector, towerSignals, towerMotion, towerHide, towerSky, towerShow } from './stores.js';
  import { layoutTowers, liveRooms, snapshotAt, makeWarp, dayStats, sampleDay, skyAt, SKY_PRESETS, aliasMap, labelFor, signalKind, isShip, fmtDur } from './tower-model.js';
  import { createTowerRenderer, createDirector, loadTowerArt, boundsOf, fitCam, focusCam, roomAt } from './tower-render.js';
  import AgentModal from './AgentModal.svelte';

  let { agents = [], kiosk = false, overlay = false } = $props();

  let wrap = $state(), canvas = $state();
  let day = $state({ day: '', rooms: [], events: [] });
  let days = $state([]);
  let selectedId = $state(null);
  let msg = $state('');
  let fishbowl = $state(false);
  let chromeHidden = $state(false);
  let counts = $state({ towers: 0, rooms: 0, working: 0 });

  const renderer = createTowerRenderer();
  const director = createDirector();
  let cam = { x: 0, y: -260, z: 0.6 }, camInit = false;
  let manual = null, manualUntil = 0;      // a camera the person set by hand, and until when it holds
  let rooms = [], layout = layoutTowers([]), layoutKey = '', aliases = new Map(), visible = new Set();
  let roomsAt = 0, focusId = null, hoverId = null;
  const lastLine = new Map();
  let raf = 0, lastDraw = 0, W = 0, H = 0;

  function say(t) { msg = t; setTimeout(() => { if (msg === t) msg = ''; }, 3200); }

  async function loadDay(backfill) {
    try {
      const r = await fetch('/api/tower' + (backfill ? '?backfill=1' : ''), { cache: 'no-store' });
      const j = await r.json();
      if (j && j.ok) { day = { day: j.day, rooms: j.rooms || [], events: j.events || [] }; days = j.days || []; }
    } catch (_) { /* keep the last picture */ }
  }

  function refreshRooms(now) {
    let list = liveRooms(day, agents, now);
    if ($towerShow === 'live') {
      // only towers with someone still on the floor
      const liveRoots = new Set();
      const byId = new Map(list.map((r) => [r.id, r]));
      for (const r of list) {
        if (!r.live || r.ended) continue;
        let p = r, g = 0;
        while (p.parentId && byId.has(p.parentId) && !p.root && g++ < 32) p = byId.get(p.parentId);
        liveRoots.add(p.id);
      }
      list = list.filter((r) => { let p = r, g = 0; while (p.parentId && byId.has(p.parentId) && !p.root && g++ < 32) p = byId.get(p.parentId); return liveRoots.has(p.id); });
    }
    rooms = list;
    const key = list.map((r) => r.id + (r.parentId || '')).join('|');
    if (key !== layoutKey) { layoutKey = key; layout = layoutTowers(list); aliases = aliasMap(list); visible = new Set(list.map((r) => r.id)); }
    counts = { towers: layout.towers.length, rooms: list.length, working: list.filter((r) => r.live && !r.ended && r.state !== 'idle' && r.state !== 'done').length };
    roomsAt = now;
  }

  function hourNow(at) {
    if ($towerSky !== 'auto' && SKY_PRESETS[$towerSky] !== undefined) return SKY_PRESETS[$towerSky];
    const d = new Date(at); return d.getHours() + d.getMinutes() / 60;
  }

  function captionFor(r) {
    const big = kiosk || fishbowl || overlay;
    if (!r) {
      if (!counts.rooms || !big) return null;   // the header already counts the floor; a screen with no header gets it here
      return { scale: 0.8, tag: 'LIVE', title: counts.towers === 1 ? '1 tower on the skyline' : `${counts.towers} towers on the skyline`, sub: `${counts.working} working · ${counts.rooms} rooms today`, color: '#10B981' };
    }
    const cell = layout.cells.get(r.id), root = rooms.find((x) => x.id === (cell && cell.tower));
    const proj = root ? labelFor(root, $towerHide, aliases) : '';
    const name = labelFor(r, $towerHide, aliases);
    const title = r.id === (root && root.id) ? proj : `${proj} · ${name}`;
    const what = r.needsYou ? (r.awaitMsg ? 'Needs you: ' + r.awaitMsg : 'Needs you') : (STATE_LABEL[r.state] || r.state);
    const detail = !$towerHide && r.line && !r.needsYou ? ' · ' + String(r.line).slice(0, 70) : '';
    return { scale: big ? 0.8 : 0.56, tag: 'LIVE', title, sub: what + detail, color: STATE_COLORS[r.state] || '#888' };
  }

  function tick(ts) {
    raf = requestAnimationFrame(tick);
    if (!canvas || document.hidden) return;
    if (!$towerMotion && ts - lastDraw < 500) return;     // motion off: a calm two frames a second
    const dt = Math.min(100, ts - lastDraw); lastDraw = ts;
    const now = Date.now();
    if (now - roomsAt > 700) refreshRooms(now);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    if (cw !== W || ch !== H || canvas.width !== Math.round(cw * dpr)) { W = cw; H = ch; canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
    if (!W || !H) return;

    // outside calls and pushes, from each agent's newest log line
    for (const r of rooms) {
      if (!r.live || !r.line) continue;
      const prev = lastLine.get(r.id);
      if (prev !== undefined && prev !== r.line) {
        const k = signalKind(r.line);
        if (k && $towerSignals) renderer.signal(k, r.id, ts);
        const cell = layout.cells.get(r.id);
        if (isShip(r.line) && cell) renderer.ship(cell.tower, ts);
      }
      lastLine.set(r.id, r.line);
    }

    // camera: the person's own view holds for a while, then the director takes over again
    let target, shotRoom = null;
    focusId = null;
    const directing = ($towerDirector || kiosk || fishbowl) && ts > manualUntil;
    if (directing && rooms.length) {
      const s = director.step(rooms, layout, visible, W, H, now, ts);
      target = s.cam; focusId = s.focusId; shotRoom = s.room;
    } else if (manual && ts <= manualUntil) target = manual;
    else if (manual && !$towerDirector) target = manual;
    else target = fitCam(boundsOf(layout, visible), W, H, { t: kiosk ? 40 : 70 });
    if (!camInit) { cam = { ...target }; camInit = true; }
    const k = $towerMotion ? 1 - Math.exp(-dt / 260) : 1;
    cam.x += (target.x - cam.x) * k; cam.y += (target.y - cam.y) * k; cam.z += (target.z - cam.z) * k;

    const hovered = hoverId && rooms.find((r) => r.id === hoverId);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderer.frame(ctx, W, H, {
      rooms, layout, sky: skyAt(hourNow(now)), hide: $towerHide, aliases, motion: $towerMotion, signals: $towerSignals,
      overlay, focusId: focusId || hoverId, caption: captionFor(hovered || shotRoom), watermark: kiosk || fishbowl || overlay,
    }, cam, ts);
  }

  // ── hand camera ────────────────────────────────────────────────────────────
  let drag = null;
  function hold(ms = 25000) { manualUntil = performance.now() + ms; }
  function onWheel(e) {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect(), mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const base = manual && performance.now() <= manualUntil ? manual : cam;
    const z = Math.max(0.08, Math.min(3, base.z * Math.exp(-e.deltaY * 0.0014)));
    const wx = (mx - W / 2) / base.z + base.x, wy = (my - H / 2) / base.z + base.y;
    manual = { x: wx - (mx - W / 2) / z, y: wy - (my - H / 2) / z, z };
    hold();
  }
  function onDown(e) { drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, moved: false }; canvas.setPointerCapture(e.pointerId); }
  function onMove(e) {
    const rect = canvas.getBoundingClientRect();
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) { manual = { x: drag.cx - dx / cam.z, y: drag.cy - dy / cam.z, z: cam.z }; cam.x = manual.x; cam.y = manual.y; hold(); }
    } else hoverId = roomAt(layout, cam, W, H, e.clientX - rect.left, e.clientY - rect.top, visible);
    if (fishbowl || kiosk) { chromeHidden = false; clearTimeout(hideTimer); hideTimer = setTimeout(() => (chromeHidden = true), 2600); }
  }
  let hideTimer = 0;
  function onUp(e) {
    const d = drag; drag = null;
    if (d && !d.moved) {
      const rect = canvas.getBoundingClientRect();
      const id = roomAt(layout, cam, W, H, e.clientX - rect.left, e.clientY - rect.top, visible);
      const r = id && rooms.find((x) => x.id === id);
      if (r) {
        const cell = layout.cells.get(id);
        manual = focusCam(cell, W, H); hold(30000);
        if (r.live && !overlay) selectedId = id;
      }
    }
  }
  function fitAll() { manual = null; manualUntil = 0; }

  // ── fishbowl + stream overlay ──────────────────────────────────────────────
  async function toggleFishbowl() {
    fishbowl = !fishbowl;
    try { if (fishbowl) await wrap.requestFullscreen(); else if (document.fullscreenElement) await document.exitFullscreen(); } catch (_) {}
    chromeHidden = false; clearTimeout(hideTimer);
    if (fishbowl) hideTimer = setTimeout(() => (chromeHidden = true), 2600);
  }
  function onFsChange() { if (!document.fullscreenElement && fishbowl) { fishbowl = false; chromeHidden = false; } }
  async function copyOverlayLink() {
    const u = new URL(location.href); u.search = ''; u.hash = '';
    const token = new URLSearchParams(location.search).get('token');
    u.searchParams.set('view', 'tower'); u.searchParams.set('overlay', '1');
    if (token) u.searchParams.set('token', token);
    try { await navigator.clipboard.writeText(u.toString()); say('Overlay link copied. Add it in OBS as a Browser source: the background is see-through.'); }
    catch (_) { say(u.toString()); }
  }

  // ── poster + time-lapse ────────────────────────────────────────────────────
  let exportOpen = $state(false);
  let exDay = $state('today');
  let exShape = $state('tall');
  let exSecs = $state(15);
  let exHide = $state(true);
  let exBusy = $state(false);
  let exProgress = $state(0);
  let exUrl = $state('');
  let exName = $state('');
  let exNote = $state('');
  let exStage = $state();
  let exCancel = false;
  const SHAPES = { tall: [1080, 1920, 'Tall 9:16, for Shorts, Reels and TikTok'], square: [1080, 1080, 'Square 1:1, for a feed post'], wide: [1920, 1080, 'Wide 16:9, for YouTube and X'] };

  function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function statLines(st) {
    return [[st.sessions, st.sessions === 1 ? 'session' : 'sessions'], [st.agents, st.agents === 1 ? 'sub-agent' : 'sub-agents'], [st.tools.toLocaleString(), 'tool calls'],
      [hours(st.activeMs), 'of agent work'], [st.ships, st.ships === 1 ? 'push shipped' : 'pushes shipped'], [st.peak, 'rooms lit at once']];
  }
  function hours(ms) { const m = Math.round(ms / 60000); return m < 90 ? m + ' min' : (m / 60).toFixed(m < 600 ? 1 : 0) + ' h'; }
  function niceDay(key) { const d = new Date(key + 'T12:00:00'); return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }); }

  async function poster() {
    await loadTowerArt();
    const now = Date.now(), w = 1920, h = 1080;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const r = createTowerRenderer(), list = liveRooms(day, agents, now);
    if (!list.length) { say('Nothing on the skyline yet. Start a session, or try the time-lapse with the sample day.'); return; }
    const lay = layoutTowers(list), vis = new Set(list.map((x) => x.id)), st = dayStats({ rooms: list, events: day.events });
    const scene = { rooms: list, layout: lay, sky: skyAt(hourNow(now)), hide: exHide, aliases: aliasMap(list), motion: false, signals: false, watermark: true,
      caption: { title: niceDay(day.day || new Date().toISOString().slice(0, 10)), sub: `${st.sessions} sessions · ${st.agents} sub-agents · ${st.tools.toLocaleString()} tool calls · ${fmtDur(st.activeMs)} of agent work`, color: '#F59E0B' } };
    const cm = fitCam(boundsOf(lay, vis), w, h, { t: 70, b: 190, maxZ: 1.6 });
    const ctx = c.getContext('2d');
    r.frame(ctx, w, h, scene, cm, 1000); r.frame(ctx, w, h, scene, cm, 2000);
    c.toBlob((b) => { if (b) { download(`gander-tower-${day.day || 'today'}.png`, b); say('Poster saved to your downloads.'); } }, 'image/png');
  }

  async function dayFor(key) {
    if (key === 'sample') return sampleDay(Date.now(), 11);
    const q = key === 'today' ? '?backfill=1' : `?day=${encodeURIComponent(key)}&backfill=1`;
    const j = await (await fetch('/api/tower' + q, { cache: 'no-store' })).json();
    return { day: j.day, rooms: j.rooms || [], events: j.events || [] };
  }

  async function record() {
    if (exBusy) return;
    exBusy = true; exCancel = false; exProgress = 0; exNote = '';
    if (exUrl) { URL.revokeObjectURL(exUrl); exUrl = ''; }
    try {
      await loadTowerArt();
      exNote = 'Reading the day…';
      const d = await dayFor(exDay);
      if (!d.rooms.length) { exNote = 'No agents were seen that day. Pick another day, or try the sample day.'; exBusy = false; return; }
      if (typeof MediaRecorder === 'undefined') { exNote = 'This browser cannot record video. Open Gander in Chrome, Edge or Firefox.'; exBusy = false; return; }
      const [w, h] = SHAPES[exShape];
      const c = document.createElement('canvas'); c.width = w; c.height = h; c.className = 'stagecanvas';
      exStage.replaceChildren(c);
      const ctx = c.getContext('2d');
      const mime = ['video/mp4;codecs=avc1.640028', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const stream = c.captureStream(30);
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 10_000_000 } : undefined);
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const done = new Promise((res) => (rec.onstop = res));

      const R = createTowerRenderer(), D = createDirector({ close: 2300, wide: 2300, maxZ: 1.2, towers: true });
      const lay = layoutTowers(d.rooms), al = aliasMap(d.rooms), warp = makeWarp(d), st = dayStats(d);
      const total = exSecs * 1000, tailMs = 3400, speed = Math.max(1, (warp.end - warp.start) / total);
      const sig = [];
      for (const r of d.rooms) for (const g of r.g || []) sig.push([r.bornAt + g[0] * 1000, g[1], r.id]);
      sig.sort((p, q) => p[0] - q[0]);
      let si = 0, ei = 0, prevWall = warp.start - 1, cm = null;
      const evs = (d.events || []).filter((e) => e[1] === 'ship');
      exNote = '';
      rec.start(250);
      const t0 = performance.now();
      await new Promise((resolve) => {
        function step(ts) {
          const t = ts - t0;
          if (exCancel || t > total + tailMs) { resolve(); return; }
          const f = Math.min(1, t / total), wall = warp.toWall(f);
          const list = snapshotAt(d, wall).map((r) => ({ ...r, age: r.age / speed, since: wall - (wall - r.since) / speed }));
          const vis = new Set(list.map((r) => r.id));
          let fired = 0;
          while (si < sig.length && sig[si][0] <= wall) { if (sig[si][0] > prevWall && fired++ < 3 && vis.has(sig[si][2])) R.signal(sig[si][1], sig[si][2], t); si++; }
          while (ei < evs.length && evs[ei][0] <= wall) { const cell = lay.cells.get(evs[ei][2]); if (cell && vis.has(cell.tower)) R.ship(cell.tower, t); ei++; }
          prevWall = wall;
          const s = f >= 1 ? { cam: fitCam(boundsOf(lay, vis), w, h, { t: 90, b: 150 }), focusId: null, room: null } : D.step(list, lay, vis, w, h, wall, t);
          if (!cm) cm = { ...s.cam };
          const k = 1 - Math.exp(-33 / 300);
          cm.x += (s.cam.x - cm.x) * k; cm.y += (s.cam.y - cm.y) * k; cm.z += (s.cam.z - cm.z) * k;
          const wd = new Date(wall);
          let cap = null;
          if (s.room && f < 1) {
            const cell = lay.cells.get(s.room.id), root = d.rooms.find((x) => x.id === cell.tower);
            const proj = root ? labelFor(root, exHide, al) : '';
            cap = { title: s.room.id === cell.tower ? proj : `${proj} · ${labelFor(s.room, exHide, al)}`, sub: STATE_LABEL[s.room.state] || s.room.state, color: STATE_COLORS[s.room.state] || '#888' };
          }
          R.frame(ctx, w, h, {
            rooms: list, layout: lay, sky: skyAt(wd.getHours() + wd.getMinutes() / 60), hide: exHide, aliases: al, motion: true, signals: true, lapse: true,
            focusId: s.focusId, caption: cap, watermark: true,
            clock: wd.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '  ·  ' + list.length + (list.length === 1 ? ' room' : ' rooms'),
            endCard: t > total ? { alpha: (t - total) / 700, kicker: d.sample ? 'A sample day' : niceDay(d.day), title: 'A day on the floor', stats: statLines(st) } : null,
          }, cm, t);
          exProgress = Math.min(1, t / (total + tailMs));
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
      rec.stop(); await done;
      stream.getTracks().forEach((tr) => tr.stop());
      if (exCancel) { exNote = 'Stopped.'; exStage.replaceChildren(); }
      else {
        const type = (mime || 'video/webm').split(';')[0];
        const blob = new Blob(chunks, { type });
        exUrl = URL.createObjectURL(blob);
        exName = `gander-day-${d.sample ? 'sample' : d.day}-${exShape}.${type === 'video/mp4' ? 'mp4' : 'webm'}`;
        exNote = `${(blob.size / 1048576).toFixed(1)} MB · ${type === 'video/mp4' ? 'MP4' : 'WebM'} · ${w}×${h}`;
        exStage.replaceChildren();
      }
    } catch (e) { exNote = 'Recording failed: ' + (e && e.message || e); }
    exBusy = false; exProgress = 0;
  }
  function closeExport() { exCancel = true; exportOpen = false; }

  onMount(() => {
    loadTowerArt();
    loadDay(false).then(() => loadDay(true));   // what is known now, then whatever the transcripts add
    // inside the dashboard the tower takes whatever is left of the window, so its caption is never below the fold
    const host = !kiosk && wrap && wrap.parentElement && wrap.parentElement.classList.contains('office-wrap') ? wrap.parentElement : null;
    const fitH = () => { if (host && !document.fullscreenElement) host.style.height = Math.max(440, window.innerHeight - (host.getBoundingClientRect().top + window.scrollY) - 14) + 'px'; };
    fitH(); const fitTimer = setInterval(fitH, 1200); window.addEventListener('resize', fitH);
    const poll = setInterval(() => loadDay(false), 15000);
    raf = requestAnimationFrame(tick);
    document.addEventListener('fullscreenchange', onFsChange);
    if (kiosk) hideTimer = setTimeout(() => (chromeHidden = true), 2600);
    return () => { clearInterval(fitTimer); window.removeEventListener('resize', fitH); if (host) host.style.height = ''; cancelAnimationFrame(raf); clearInterval(poll); clearTimeout(hideTimer); document.removeEventListener('fullscreenchange', onFsChange); if (exUrl) URL.revokeObjectURL(exUrl); };
  });
  // a new agent list is a reason to look again right away
  $effect(() => { void agents; void $towerShow; roomsAt = 0; });
</script>

<div class="tower" class:overlay class:kiosk={kiosk || fishbowl} bind:this={wrap}>
  <canvas bind:this={canvas} onwheel={onWheel} onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointerleave={() => (hoverId = null)}
    aria-label="Tower view: {counts.towers} towers, {counts.rooms} rooms, {counts.working} working"></canvas>

  {#if !overlay}
    <div class="bar" class:hidden={chromeHidden}>
      <label class="chip" title="The camera cuts between the skyline and whoever is busy. Scroll or drag to take over; it comes back after 25 seconds."><input type="checkbox" bind:checked={$towerDirector} /> 🎬 Director</label>
      <label class="chip" title="A light strand from the sky to a room each time its agent calls outside: the web, a connected tool, the network."><input type="checkbox" bind:checked={$towerSignals} /> ✨ Signals</label>
      <label class="chip" title="Walking geese, steam, sparks and camera moves. Off draws a still picture twice a second."><input type="checkbox" bind:checked={$towerMotion} /> ▶ Motion</label>
      <label class="chip" title="Replace project and agent names with Project A, Workshop, Library… for when someone else can see the screen."><input type="checkbox" bind:checked={$towerHide} /> 🙈 Hide names</label>
      <select class="chip sel" bind:value={$towerSky} title="The sky follows your clock, or stays where you put it.">
        <option value="auto">Sky: your clock</option><option value="dawn">Sky: dawn</option><option value="day">Sky: day</option><option value="dusk">Sky: dusk</option><option value="night">Sky: night</option>
      </select>
      <select class="chip sel" bind:value={$towerShow} title="Today keeps every tower built since midnight, dark once its session ends. Live shows only sessions still open.">
        <option value="today">Show: all of today</option><option value="live">Show: live only</option>
      </select>
      <button class="chip btn" onclick={fitAll} title="Back to the whole skyline">⤢ Fit</button>
      <span class="sep"></span>
      <button class="chip btn hot" onclick={() => { exportOpen = true; exNote = ''; }} title="Record the day as a short video you can post">🎞 Time-lapse</button>
      <button class="chip btn" onclick={poster} title="Save the skyline as a picture">📸 Poster</button>
      <button class="chip btn" onclick={toggleFishbowl} title="Full screen, no controls, the director running. Good for a second monitor.">{fishbowl ? '✕ Leave fishbowl' : '⛶ Fishbowl'}</button>
      <button class="chip btn" onclick={copyOverlayLink} title="Copy a link that shows only the tower on a see-through background, for a stream overlay in OBS">📡 Stream overlay</button>
    </div>
    {#if !counts.rooms}
      <div class="empty">
        <strong>No towers yet today.</strong>
        <span>Each Claude Code session builds one. Start a session, or press 🎞 Time-lapse and pick the sample day to see how it looks.</span>
      </div>
    {/if}
  {/if}
  {#if msg}<div class="note">{msg}</div>{/if}

  {#if exportOpen}
    <div class="scrim" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) closeExport(); }}>
      <div class="dialog" role="dialog" aria-label="Time-lapse">
        <div class="dhead"><strong>🎞 Time-lapse of a day</strong><button class="x" onclick={closeExport} aria-label="Close">✕</button></div>
        <p class="dsub">The day's towers going up, quiet stretches cut out, ending on a card with the numbers. It records in real time: a 15-second clip takes about 18 seconds.</p>
        <div class="row">
          <label>Day
            <select bind:value={exDay} disabled={exBusy}>
              <option value="today">Today</option>
              {#each days.filter((x) => x.day !== day.day) as x (x.day)}<option value={x.day}>{niceDay(x.day)} ({x.rooms} rooms)</option>{/each}
              <option value="sample">A sample day (made up)</option>
            </select>
          </label>
          <label>Shape
            <select bind:value={exShape} disabled={exBusy}>
              {#each Object.entries(SHAPES) as [k, v] (k)}<option value={k}>{v[2]}</option>{/each}
            </select>
          </label>
          <label>Length
            <select bind:value={exSecs} disabled={exBusy}>
              <option value={10}>10 seconds</option><option value={15}>15 seconds</option><option value={30}>30 seconds</option>
            </select>
          </label>
        </div>
        <label class="cb"><input type="checkbox" bind:checked={exHide} disabled={exBusy} /> Hide project and agent names (shows Project A, Workshop, Library…)</label>
        <div class="stage" class:tall={exShape === 'tall'} bind:this={exStage}></div>
        {#if exUrl && !exBusy}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video class="result" class:tall={exShape === 'tall'} src={exUrl} controls autoplay loop muted playsinline></video>
        {/if}
        {#if exBusy}<div class="prog"><div style="width:{Math.round(exProgress * 100)}%"></div></div>{/if}
        {#if exNote}<div class="exnote">{exNote}</div>{/if}
        <div class="actions">
          {#if exBusy}
            <button class="chip btn" onclick={() => (exCancel = true)}>Stop</button>
          {:else}
            <button class="chip btn hot" onclick={record}>{exUrl ? '⏺ Record again' : '⏺ Record'}</button>
            {#if exUrl}<a class="chip btn hot" href={exUrl} download={exName}>⬇ Save video</a>{/if}
          {/if}
        </div>
      </div>
    </div>
  {/if}
</div>

{#if selectedId}
  <AgentModal id={selectedId} onClose={() => (selectedId = null)} />
{/if}

<style>
  .tower { position: relative; width: 100%; height: 100%; overflow: hidden; background: #0b1024; border-radius: inherit; }
  .tower.overlay { background: transparent; }
  .tower.kiosk { border-radius: 0; }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
  canvas:active { cursor: grabbing; }
  .bar { position: absolute; top: 10px; left: 10px; right: 10px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; z-index: 3; transition: opacity 0.4s; }
  .bar.hidden { opacity: 0; pointer-events: none; }
  .chip { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px; font-size: 12.5px; line-height: 1.2; color: #f4ecd8;
    background: rgba(14, 16, 30, 0.72); border: 1px solid rgba(201, 163, 90, 0.45); backdrop-filter: blur(6px); cursor: pointer; user-select: none; white-space: nowrap; text-decoration: none; }
  .chip:hover { border-color: rgba(246, 217, 138, 0.95); }
  .chip input { accent-color: #f59e0b; margin: 0; }
  .chip.sel { appearance: auto; padding: 4px 8px; }
  .chip.sel option { color: #111; background: #fff; }
  .chip.btn { font-family: inherit; }
  .chip.hot { background: rgba(180, 83, 9, 0.88); border-color: #fbbf24; color: #fff; font-weight: 600; }
  .sep { flex: 1 1 8px; }
  .empty { position: absolute; left: 50%; top: 46%; transform: translate(-50%, -50%); max-width: 430px; text-align: center; display: flex; flex-direction: column; gap: 6px;
    padding: 16px 20px; border-radius: 12px; background: rgba(14, 16, 30, 0.78); color: #f4ecd8; border: 1px solid rgba(201, 163, 90, 0.45); font-size: 13.5px; line-height: 1.5; z-index: 2; }
  .note { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 6; padding: 8px 14px; border-radius: 10px; background: rgba(14, 16, 30, 0.9); color: #fff; font-size: 13px; max-width: 80%; text-align: center; }
  .scrim { position: absolute; inset: 0; z-index: 8; background: rgba(4, 6, 16, 0.66); display: flex; align-items: center; justify-content: center; padding: 14px; }
  .dialog { width: min(680px, 100%); max-height: 100%; overflow: auto; background: #15182b; color: #f1ead8; border: 1px solid rgba(201, 163, 90, 0.55); border-radius: 14px; padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
  .dhead { display: flex; justify-content: space-between; align-items: center; font-size: 15px; }
  .x { background: none; border: 0; color: inherit; font-size: 16px; cursor: pointer; padding: 4px 8px; }
  .dsub { margin: 0; font-size: 13px; line-height: 1.5; color: rgba(241, 234, 216, 0.78); }
  .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
  .row label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: rgba(241, 234, 216, 0.7); }
  .row select { padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(201, 163, 90, 0.45); background: #0e1020; color: #f1ead8; font-size: 13px; }
  .cb { font-size: 13px; display: flex; gap: 8px; align-items: center; }
  .cb input { accent-color: #f59e0b; }
  .stage:empty { display: none; }
  .stage, .result { align-self: center; width: 100%; max-height: 46vh; display: flex; justify-content: center; }
  .stage :global(.stagecanvas) { max-width: 100%; max-height: 46vh; border-radius: 10px; }
  .result { border-radius: 10px; background: #000; object-fit: contain; }
  .result.tall, .stage.tall { max-height: 52vh; }
  .prog { height: 6px; border-radius: 3px; background: rgba(255, 255, 255, 0.14); overflow: hidden; }
  .prog div { height: 100%; background: #f59e0b; }
  .exnote { font-size: 12.5px; color: rgba(241, 234, 216, 0.8); }
  .actions { display: flex; gap: 8px; justify-content: flex-end; }
</style>
