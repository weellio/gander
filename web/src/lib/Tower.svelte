<script>
  // 🏙 The Tower, in 3D: a machine city. Every project is a tower of open rooms,
  // every agent a goose at work in one, every background process a running engine
  // in the Works, every call that leaves the machine a canister in a copper
  // pipe. Nothing here needs a click to be seen. The day can be exported as a
  // short time-lapse or a poster.
  import { onMount } from 'svelte';
  import { STATE_COLORS, STATE_LABEL } from './states.js';
  import { cacheView, wakePrice } from './cache-view.js';
  import { towerDirector, towerSignals, towerMotion, towerHide, towerSky, towerShow, towerProcs, towerFold } from './stores.js';
  import { layoutTowers, liveRooms, snapshotAt, makeWarp, dayStats, sampleDay, skyAt, SKY_PRESETS, aliasMap, labelFor, signalKind, signalSummary, SIGNALS, isShip, fmtDur } from './tower-model.js';
  import { loadCityArt, drawOverlay } from './city/art.js';
  import ProcsStrip from './ProcsStrip.svelte';
  import { buildClusters } from './procgroups.js';
  import AgentModal from './AgentModal.svelte';

  let { agents = [], kiosk = false, overlay = false, procs = [], onopen = null } = $props();
  // the Works: one running engine per background process, beside the towers
  let worksOn = $derived($towerProcs && procs.length > 0);
  let worksOpen = $state(false);
  $effect(() => { if (!worksOn) worksOpen = false; });

  let wrap = $state(), canvas = $state();
  let day = $state({ day: '', rooms: [], events: [] });
  let days = $state([]);
  let selectedId = $state(null);
  let msg = $state('');
  let fishbowl = $state(false);
  let chromeHidden = $state(false);
  let counts = $state({ towers: 0, rooms: 0, working: 0 });
  // the 'no towers yet' card: closed stays closed for the rest of the day
  const dayKey = new Date().toDateString();
  let emptyOff = $state((() => { try { return localStorage.getItem('aoc-tower-empty-off') === dayKey; } catch (_) { return false; } })());
  function closeEmpty() { emptyOff = true; try { localStorage.setItem('aoc-tower-empty-off', dayKey); } catch (_) {} }
  let cap = $state(null);            // what the camera is on, in words
  let pointing = $state(false);
  let ready = $state(false);
  let failed = $state('');

  let city = null, createCity = null, art = null;
  let rooms = [], layout = layoutTowers([]), layoutKey = '', aliases = new Map();
  let roomsAt = 0, capAt = 0;
  const lastLine = new Map();
  const lastSig = new Map();
  let raf = 0, lastDraw = 0, W = 0, H = 0;

  async function loadDay(backfill) {
    try {
      const j = await (await fetch('/api/tower' + (backfill ? '?backfill=1' : ''), { cache: 'no-store' })).json();
      if (j && j.ok) { day = { day: j.day, rooms: j.rooms || [], events: j.events || [] }; days = j.days || []; roomsAt = 0; }
    } catch (_) { /* keep the last picture */ }
  }

  function refreshRooms(now) {
    let list = liveRooms(day, agents, now);
    if ($towerShow === 'live') {
      // only towers with someone still on the floor
      const liveRoots = new Set();
      const byId = new Map(list.map((r) => [r.id, r]));
      const top = (r) => { let p = r, g = 0; while (p.parentId && byId.has(p.parentId) && !p.root && g++ < 32) p = byId.get(p.parentId); return p; };
      for (const r of list) if (r.live && !r.ended) liveRoots.add(top(r).id);
      list = list.filter((r) => liveRoots.has(top(r).id));
    }
    rooms = list;
    const key = ($towerFold ? 'f' : '') + list.map((r) => r.id + (r.parentId || '') + (r.ended ? 'e' : '')).join('|');
    if (key !== layoutKey) { layoutKey = key; layout = layoutTowers(list, { fold: $towerFold }); aliases = aliasMap(list); }
    counts = { towers: layout.towers.length, rooms: list.length, working: list.filter((r) => r.live && !r.ended && r.state !== 'idle' && r.state !== 'done').length };
    roomsAt = now;
    if (city) city.setData({
      rooms, layout, aliases, clusters: worksOn ? buildClusters(procs) : [], sky: skyAt(hourNow(now)), hide: $towerHide, motion: $towerMotion, clock: now,
      counts: { w: signalSummary(rooms, 'w').total, m: signalSummary(rooms, 'm').total, n: signalSummary(rooms, 'n').total },
    });
  }

  function hourNow(at) {
    if ($towerSky !== 'auto' && SKY_PRESETS[$towerSky] !== undefined) return SKY_PRESETS[$towerSky];
    const d = new Date(at); return d.getHours() + d.getMinutes() / 60;
  }

  function captionOf(r, list, lay, al, hide) {
    if (!r) return null;
    const cell = lay.cells.get(r.id), root = list.find((x) => x.id === (cell && cell.tower));
    const proj = root ? labelFor(root, hide, al) : '';
    const name = labelFor(r, hide, al);
    const title = r.id === (root && root.id) ? proj : `${proj} · ${name}`;
    const what = r.needsYou ? (r.awaitMsg ? 'Needs you: ' + r.awaitMsg : 'Needs you') : (STATE_LABEL[r.state] || r.state);
    const detail = !hide && r.line && !r.needsYou ? ' · ' + String(r.line).slice(0, 70) : '';
    // the boiler by a hall shows the prompt cache; the caption says it in words
    const cv = cacheView(r.cache, Date.now());
    if (cv && (cv.cold || cv.soon)) return { title, sub: what + ' · ' + cv.text.toLowerCase() + ' (' + wakePrice(r.cache) + ' to wake)', color: r.needsYou ? '#F59E0B' : STATE_COLORS[r.state] || '#888' };
    return { title, sub: what + detail, color: r.needsYou ? '#F59E0B' : STATE_COLORS[r.state] || '#888' };
  }

  function tick(ts) {
    raf = requestAnimationFrame(tick);
    if (!canvas || !city || document.hidden || exBusy) return;
    if (!$towerMotion && ts - lastDraw < 500) return;     // motion off: a calm two frames a second
    lastDraw = ts;
    const now = Date.now();
    if (now - roomsAt > 700) refreshRooms(now);
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    if (!cw || !ch) return;
    W = cw; H = ch;

    // calls that left the machine, and pushes
    for (const r of rooms) {
      if (!r.live) continue;
      const sigAt = r.sig && r.sig.at, seenSig = lastSig.get(r.id);
      if (sigAt) lastSig.set(r.id, sigAt);
      if (sigAt && seenSig !== undefined && seenSig !== sigAt) {
        if ($towerSignals) city.signal(r.sig.k, r.id);
        const cell = layout.cells.get(r.id);
        if (r.sig.ship && cell) city.ship(cell.tower);
      }
      // a bridge that does not say (older, or the demo): read it from the log line
      const prev = lastLine.get(r.id);
      if (!r.sig && r.line && prev !== undefined && prev !== r.line) {
        const k = signalKind(r.line);
        if (k && $towerSignals) city.signal(k, r.id);
        const cell = layout.cells.get(r.id);
        if (isShip(r.line) && cell) city.ship(cell.tower);
      }
      lastLine.set(r.id, r.line || '');
    }

    city.setMode($towerDirector || kiosk || fishbowl ? 'director' : 'fit');
    try { city.frame(ts, W, H); } catch (e) { failed = 'The 3D view stopped: ' + (e && e.message || e); cancelAnimationFrame(raf); return; }
    if (ts - capAt > 250) {
      capAt = ts;
      const fid = city.focusId, r = fid && rooms.find((x) => x.id === fid);
      cap = r ? captionOf(r, rooms, layout, aliases, $towerHide) : null;
    }
  }

  // ── pointer: drag turns and tilts the view, shift-drag or the right button slides the town, the wheel moves in and out.
  // A click from far off flies to that tower; a click on a room up close opens it. ──
  let down = null, hoverAt = 0;
  function at(e) { const rect = canvas.getBoundingClientRect(); return [e.clientX - rect.left, e.clientY - rect.top]; }
  function onDown(e) { down = { x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, moved: false, slide: e.shiftKey || e.button === 2 }; try { canvas.setPointerCapture(e.pointerId); } catch (_) {} }
  function onWheel(e) { if (!city) return; e.preventDefault(); const [x, y] = at(e); city.zoom(e.deltaY, x, y, W, H); }
  function onMove(e) {
    if (fishbowl || kiosk) { chromeHidden = false; clearTimeout(hideTimer); hideTimer = setTimeout(() => (chromeHidden = true), 2600); }
    if (city && down) {
      if (Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > 5) down.moved = true;
      if (down.moved) { (down.slide ? city.drag : city.turn)(e.clientX - down.px, e.clientY - down.py); pointing = false; }
      down.px = e.clientX; down.py = e.clientY;
      return;
    }
    if (!city || e.timeStamp - hoverAt < 90) return;
    hoverAt = e.timeStamp;
    const [x, y] = at(e);
    pointing = !!city.pick(x, y, W, H);
  }
  let hideTimer = 0;
  function onUp(e) {
    const d = down; down = null;
    if (!d || !city || d.moved) return;
    const [x, y] = at(e), hit = city.pick(x, y, W, H);
    sigSel = null;
    if (!hit) return;
    if (hit.panel) { if (onopen) onopen(hit.panel); }
    else if (hit.station) openSignal(hit.station, x, y);
    else if (hit.proc) { if (!overlay) worksOpen = true; city.focusWorks(); }
    else if (hit.tower && (!hit.room || city.far)) { selectedId = null; city.focusTower(hit.tower); }
    else if (hit.room) {
      const r = rooms.find((q) => q.id === hit.room);
      city.focusRoom(hit.room);
      if (r && r.live && !overlay) selectedId = hit.room;
    }
  }
  function fitAll() { if (city) city.fit(); }

  // the sky stations (Web, Tools, Network): click one for who called out today
  let sigSel = $state(null);
  const SIG_WHAT = { w: 'Web searches and page fetches.', m: 'Calls to connected tools, such as an MCP server.', n: 'Shell commands that reach the network: git push, gh, npm install, curl.' };
  function rootOf(r) { const byId = new Map(rooms.map((x) => [x.id, x])); let p = r, g = 0; while (p && p.parentId && byId.has(p.parentId) && !p.root && g++ < 32) p = byId.get(p.parentId); return p; }
  function openSignal(kind, x, y) {
    const sum = signalSummary(rooms, kind);
    const rows = sum.by.slice(0, 8).map((b) => {
      const r = rooms.find((q) => q.id === b.id), root = r && rootOf(r);
      const name = r ? labelFor(r, $towerHide, aliases) : '', proj = root && root !== r ? labelFor(root, $towerHide, aliases) : '';
      return { ...b, name, proj, live: !!(r && r.live && !r.ended) };
    });
    sigSel = { kind, sum, rows, more: Math.max(0, sum.by.length - rows.length), left: Math.min(Math.max(12, x - 150), Math.max(12, W - 312)), top: Math.min(y + 24, Math.max(60, H - 300)) };
  }
  function goRoom(id) {
    const r = rooms.find((q) => q.id === id);
    if (city) city.focusRoom(id);
    sigSel = null;
    if (r && r.live) selectedId = id;
  }
  const clockOf = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');

  let msgTimer = 0;
  function say(t) { msg = t; clearTimeout(msgTimer); msgTimer = setTimeout(() => (msg = ''), 6000); }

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

  // a second city on its own canvas, for pictures and video at an exact size
  function stageCity(w, h) {
    const gl = document.createElement('canvas'); gl.width = w; gl.height = h;
    const c = createCity(gl, {});
    c.setArt(art || {});
    return { gl, c };
  }

  async function poster() {
    if (!createCity) return;
    const now = Date.now(), w = 1920, h = 1080;
    const list = liveRooms(day, agents, now);
    if (!list.length) { say('Nothing on the skyline yet. Start a session, or try the time-lapse with the sample day.'); return; }
    const lay = layoutTowers(list, { fold: $towerFold }), st = dayStats({ rooms: list, events: day.events });
    const { gl, c } = stageCity(w, h);
    c.setMode('fit');
    c.setData({ rooms: list, layout: lay, aliases: aliasMap(list), clusters: worksOn ? buildClusters(procs) : [], sky: skyAt(hourNow(now)), hide: exHide, motion: true, clock: now, counts: {} });
    for (let i = 0; i < 26; i++) c.frame(1000 + i * 100, w, h, 1);    // let the smoke rise and the geese reach their work
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const ctx = out.getContext('2d');
    ctx.drawImage(gl, 0, 0, w, h);
    drawOverlay(ctx, w, h, { logo: art && art.logo, caption: { title: niceDay(day.day || new Date().toISOString().slice(0, 10)), sub: `${st.sessions} sessions · ${st.agents} sub-agents · ${st.tools.toLocaleString()} tool calls · ${fmtDur(st.activeMs)} of agent work`, color: '#F59E0B' } });
    out.toBlob((b) => { c.dispose(); if (b) { download(`gander-tower-${day.day || 'today'}.png`, b); say('Poster saved to your downloads.'); } }, 'image/png');
  }

  async function dayFor(key) {
    if (key === 'sample') return sampleDay(Date.now(), 11);
    const q = key === 'today' ? '?backfill=1' : `?day=${encodeURIComponent(key)}&backfill=1`;
    const j = await (await fetch('/api/tower' + q, { cache: 'no-store' })).json();
    return { day: j.day, rooms: j.rooms || [], events: j.events || [] };
  }

  async function record() {
    if (exBusy || !createCity) return;
    exBusy = true; exCancel = false; exProgress = 0; exNote = '';
    if (exUrl) { URL.revokeObjectURL(exUrl); exUrl = ''; }
    let stage = null;
    try {
      exNote = 'Reading the day…';
      const d = await dayFor(exDay);
      if (!d.rooms.length) { exNote = 'No agents were seen that day. Pick another day, or try the sample day.'; exBusy = false; return; }
      if (typeof MediaRecorder === 'undefined') { exNote = 'This browser cannot record video. Open Gander in Chrome, Edge or Firefox.'; exBusy = false; return; }
      const [w, h] = SHAPES[exShape];
      const c = document.createElement('canvas'); c.width = w; c.height = h; c.className = 'stagecanvas';
      exStage.replaceChildren(c);
      const ctx = c.getContext('2d');
      stage = stageCity(w, h);
      const E = stage.c;
      E.setMode('director');
      const mime = ['video/mp4;codecs=avc1.640028', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const stream = c.captureStream(30);
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 10_000_000 } : undefined);
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const done = new Promise((res) => (rec.onstop = res));

      const lay = layoutTowers(d.rooms), al = aliasMap(d.rooms), warp = makeWarp(d), st = dayStats(d);
      const total = exSecs * 1000, tailMs = 3400, speed = Math.max(1, (warp.end - warp.start) / total);
      const sig = [];
      for (const r of d.rooms) for (const g of r.g || []) sig.push([r.bornAt + g[0] * 1000, g[1], r.id]);
      sig.sort((p, q) => p[0] - q[0]);
      let si = 0, ei = 0, prevWall = warp.start - 1, fitted = false;
      const tally = { w: 0, m: 0, n: 0 };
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
          const wd = new Date(wall);
          // only the rooms that exist at this moment are laid out, so the towers grow as the day goes
          E.setData({ rooms: list, layout: layoutSubset(lay, vis), aliases: al, clusters: [], sky: skyAt(wd.getHours() + wd.getMinutes() / 60), hide: exHide, motion: true, lapse: true, clock: wall, counts: tally });
          let fired = 0;
          while (si < sig.length && sig[si][0] <= wall) { tally[sig[si][1]]++; if (sig[si][0] > prevWall && fired++ < 3 && vis.has(sig[si][2])) E.signal(sig[si][1], sig[si][2]); si++; }
          while (ei < evs.length && evs[ei][0] <= wall) { const cell = lay.cells.get(evs[ei][2]); if (cell && vis.has(cell.tower)) E.ship(cell.tower); ei++; }
          prevWall = wall;
          if (f >= 1 && !fitted) { fitted = true; E.setMode('fit'); }
          E.frame(1000 + t, w, h, 1);
          ctx.drawImage(stage.gl, 0, 0, w, h);
          const fid = f < 1 ? E.focusId : null, fr = fid && list.find((x) => x.id === fid);
          const cp = fr ? captionOf(fr, list, lay, al, exHide) : null;
          drawOverlay(ctx, w, h, {
            logo: art && art.logo, caption: cp ? { title: cp.title, sub: STATE_LABEL[fr.state] || fr.state, color: cp.color } : null,
            clock: wd.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '  ·  ' + list.length + (list.length === 1 ? ' room' : ' rooms'),
            endCard: t > total ? { alpha: (t - total) / 700, kicker: d.sample ? 'A sample day' : niceDay(d.day), title: 'A day on the floor', stats: statLines(st) } : null,
          });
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
    if (stage) stage.c.dispose();
    exBusy = false; exProgress = 0;
  }
  // the day's full layout, cut down to the rooms that exist so far (a room never moves once placed)
  function layoutSubset(lay, vis) {
    const cells = new Map();
    for (const [id, c] of lay.cells) if (vis.has(id)) cells.set(id, c);
    return { cells, towers: lay.towers.filter((t) => vis.has(t.id)).map((t) => ({ ...t, ids: t.ids.filter((id) => vis.has(id)) })) };
  }
  function closeExport() { exCancel = true; exportOpen = false; }

  onMount(() => {
    let dead = false;
    loadDay(false).then(() => loadDay(true));   // what is known now, then whatever the transcripts add
    // the 3D engine is a big download, so it is fetched only when this view opens
    Promise.all([import('./city/city.js'), loadCityArt()]).then(([mod, a]) => {
      if (dead) return;
      createCity = mod.createCity; art = a;
      try { city = createCity(canvas, { overlay }); city.setArt(a); ready = true; roomsAt = 0; window.__towerCity = city; }
      catch (e) { failed = 'This browser could not start the 3D view (WebGL is off or blocked).'; }
    }).catch(() => { failed = 'The 3D view could not be loaded.'; });
    // inside the dashboard the tower takes whatever is left of the window
    const host = !kiosk && wrap && wrap.parentElement && wrap.parentElement.classList.contains('office-wrap') ? wrap.parentElement : null;
    const fitH = () => { if (host && !document.fullscreenElement) host.style.height = Math.max(380, window.innerHeight - (host.getBoundingClientRect().top + window.scrollY) - 14) + 'px'; };
    fitH(); const fitTimer = setInterval(fitH, 1200); window.addEventListener('resize', fitH);
    const poll = setInterval(() => loadDay(false), 15000);
    raf = requestAnimationFrame(tick);
    document.addEventListener('fullscreenchange', onFsChange);
    if (kiosk) hideTimer = setTimeout(() => (chromeHidden = true), 2600);
    return () => { dead = true; clearInterval(fitTimer); window.removeEventListener('resize', fitH); if (host) host.style.height = ''; cancelAnimationFrame(raf); clearInterval(poll); clearTimeout(hideTimer); document.removeEventListener('fullscreenchange', onFsChange); if (exUrl) URL.revokeObjectURL(exUrl); if (city) city.dispose(); };
  });
  // a new agent list or a changed switch is a reason to look again right away
  $effect(() => { void agents; void procs; void $towerShow; void $towerFold; void $towerHide; void $towerProcs; void $towerSky; void $towerMotion; roomsAt = 0; });
</script>

<div class="tower" class:overlay class:kiosk={kiosk || fishbowl} bind:this={wrap}>
  <canvas bind:this={canvas} oncontextmenu={(e) => e.preventDefault()} onwheel={onWheel} onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointerleave={() => (pointing = false)} class:point={pointing}
    aria-label="Tower view: {counts.towers} towers, {counts.rooms} rooms, {counts.working} working"></canvas>
  {#if failed}<div class="boot">{failed}</div>{:else if !ready}<div class="boot">Raising the city…</div>{/if}
  {#if cap && !exportOpen}
    <div class="cap" style="--c:{cap.color}"><span class="capbar"></span><div><div class="captitle">{cap.title}</div><div class="capsub">{cap.sub}</div></div></div>
  {/if}

  {#if worksOpen}
    <div class="works" role="dialog" aria-label="The Works: background processes">
      <div class="workshd"><b>🏭 The Works</b><span class="sigtot">{procs.length} background process{procs.length === 1 ? '' : 'es'}. Green is safe to close, amber needs a look first.</span>
        <button class="x" onclick={() => (worksOpen = false)} aria-label="Close">✕</button></div>
      <div class="worksbody"><ProcsStrip {procs} /></div>
    </div>
  {/if}

  {#if sigSel}
    <div class="sigpop" style="left:{sigSel.left}px;top:{sigSel.top}px" role="dialog" aria-label="{SIGNALS[sigSel.kind].label} calls today">
      <div class="sighd"><span class="sigdot" style="background:{SIGNALS[sigSel.kind].color}"></span><b>{SIGNALS[sigSel.kind].label}</b>
        <span class="sigtot">{sigSel.sum.total} call{sigSel.sum.total === 1 ? '' : 's'} today{sigSel.sum.last ? ' · last ' + clockOf(sigSel.sum.last) : ''}</span>
        <button class="x" onclick={() => (sigSel = null)} aria-label="Close">✕</button></div>
      <div class="sigwhat">{SIG_WHAT[sigSel.kind]}</div>
      {#if sigSel.sum.names.length}
        <div class="sigcalls top">{#each sigSel.sum.names.slice(0, 8) as c (c.name)}<span class="sigcall">{c.name}{#if c.count > 1}<b> ×{c.count}</b>{/if}</span>{/each}</div>
      {/if}
      {#if !sigSel.rows.length}
        <div class="signone">No calls of this kind yet today. A train runs here when one happens.</div>
      {:else}
        {#each sigSel.rows as row (row.id)}
          <button class="sigrow" onclick={() => goRoom(row.id)} title="Go to this room">
            <span class="signame">{row.name}{#if row.proj}<span class="sigproj"> · {row.proj}</span>{/if}</span>
            {#if row.live}<span class="siglive">live</span>{/if}
            <span class="sigcount">{row.count}</span>
          </button>
          {#if row.names && row.names.length}
            <div class="sigcalls">{#each row.names.slice(0, 6) as c (c.name)}<span class="sigcall">{c.name}{#if c.count > 1}<b> ×{c.count}</b>{/if}</span>{/each}{#if row.names.length > 6}<span class="sigcall">+{row.names.length - 6} more</span>{/if}</div>
          {/if}
        {/each}
        {#if sigSel.more}<div class="signone">and {sigSel.more} more room{sigSel.more === 1 ? '' : 's'}</div>{/if}
      {/if}
    </div>
  {/if}

  {#if !overlay}
    <div class="bar" class:hidden={chromeHidden}>
      <label class="chip" title="The camera stands in the middle of the ring and turns to the skyline, the Works and whoever is busy. Drag to look around, scroll to walk closer; it comes back after 25 seconds."><input type="checkbox" bind:checked={$towerDirector} /> 🎬 Director</label>
      <label class="chip" title="A steam train runs along the viaduct to a station and back each time an agent calls outside: the web (airship), a connected tool (clock tower), the network (semaphore tower)."><input type="checkbox" bind:checked={$towerSignals} /> ✨ Signals</label>
      <label class="chip" title="Walking geese, engines, steam, sparks and camera moves. Off draws a still picture twice a second."><input type="checkbox" bind:checked={$towerMotion} /> ▶ Motion</label>
      <label class="chip" title="A project with more floors than one tower holds becomes a great house at the back of the town: its finished floors are the stone building, and the floors still in use stand on top. Switch off to see every room."><input type="checkbox" bind:checked={$towerFold} /> 🏛 Great house</label>
      <label class="chip" title="Replace project and agent names with Project A, Workshop, Library… for when someone else can see the screen."><input type="checkbox" bind:checked={$towerHide} /> 🙈 Hide names</label>
      <select class="chip sel" bind:value={$towerSky} title="The sky follows your clock, or stays where you put it.">
        <option value="auto">Sky: your clock</option><option value="dawn">Sky: dawn</option><option value="day">Sky: day</option><option value="dusk">Sky: dusk</option><option value="night">Sky: night</option>
      </select>
      <select class="chip sel" bind:value={$towerShow} title="Today keeps every tower built since midnight, dark once its session ends. Live shows only sessions still open.">
        <option value="today">Show: all of today</option><option value="live">Show: live only</option>
      </select>
      <label class="chip" title="The Works: one running engine beside the towers for each background process your sessions left running (dev servers, watchers, plugin runtimes). Click an engine for the list with Kill."><input type="checkbox" bind:checked={$towerProcs} /> 🏭 Works{procs.length ? ' ' + procs.length : ''}</label>
      <button class="chip btn" onclick={fitAll} title="Back to the whole town">⤢ Fit</button>
      <span class="sep"></span>
      <button class="chip btn hot" onclick={() => { exportOpen = true; exNote = ''; }} title="Record the day as a short video you can post">🎞 Time-lapse</button>
      <button class="chip btn" onclick={poster} title="Save the skyline as a picture">📸 Poster</button>
      <button class="chip btn" onclick={toggleFishbowl} title="Full screen, no controls, the director running. Good for a second monitor.">{fishbowl ? '✕ Leave fishbowl' : '⛶ Fishbowl'}</button>
      <button class="chip btn" onclick={copyOverlayLink} title="Copy a link that shows only the tower on a see-through background, for a stream overlay in OBS">📡 Stream overlay</button>
    </div>
    {#if !overlay && !fishbowl && !kiosk}
      <div class="howto">Drag: turn · Shift+drag: slide · Wheel: zoom · Click a tower: fly in · Click a landmark: open its panel · Fit: whole town</div>
    {/if}
    {#if !counts.rooms && !emptyOff}
      <div class="empty">
        <button class="emptyx" onclick={closeEmpty} aria-label="Close this message" title="Close">✕</button>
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
  canvas.point { cursor: pointer; }
  .boot { position: absolute; inset: 0; display: grid; place-items: center; color: #f1ead8; font-size: 15px; pointer-events: none; }
  .cap { position: absolute; z-index: 2; left: 18px; bottom: 16px; max-width: min(720px, 80%); display: flex; gap: 12px; align-items: stretch; pointer-events: none;
    padding: 10px 16px 10px 10px; border-radius: 12px; background: rgba(12, 10, 8, 0.62); backdrop-filter: blur(6px); color: #fff; }
  .capbar { width: 6px; border-radius: 3px; background: var(--c); flex: none; }
  .captitle { font-size: 19px; font-weight: 800; line-height: 1.2; }
  .capsub { font-size: 13.5px; opacity: 0.88; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 660px; }
  .works { position: absolute; z-index: 6; left: 12px; right: 12px; bottom: 12px; max-height: 52%; display: flex; flex-direction: column;
    background: var(--color-background-primary, #15182b); color: var(--color-text-primary, #f1ead8); border: 1px solid rgba(201, 163, 90, 0.6); border-radius: 12px; box-shadow: 0 14px 40px rgba(0, 0, 0, 0.5); }
  .workshd { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid rgba(201, 163, 90, 0.3); font-size: 13px; }
  .worksbody { overflow: auto; padding: 0 12px 12px; }
  .sigpop { position: absolute; z-index: 6; width: 300px; max-height: 320px; overflow: auto; background: rgba(21, 24, 43, 0.96); color: #f1ead8;
    border: 1px solid rgba(201, 163, 90, 0.55); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; font-size: 12px; box-shadow: 0 14px 40px rgba(0, 0, 0, 0.45); }
  .sighd { display: flex; align-items: center; gap: 7px; font-size: 13px; }
  .sigdot { width: 9px; height: 9px; border-radius: 50%; flex: none; }
  .sigtot { flex: 1; font-size: 11px; opacity: 0.75; }
  .sigwhat, .signone { font-size: 11px; line-height: 1.45; opacity: 0.75; }
  .sigrow { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; font: inherit; color: inherit; cursor: pointer;
    background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(201, 163, 90, 0.25); border-radius: 8px; padding: 5px 8px; }
  .sigcalls { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 6px 10px; }
  .sigcalls.top { margin: 6px 0; }
  .sigcall { font-size: 10.5px; padding: 1px 6px; border-radius: 9px; background: rgba(201, 163, 90, 0.16); border: 1px solid rgba(201, 163, 90, 0.35); white-space: nowrap; }
  .sigcall b { font-weight: 600; opacity: 0.8; }
  .sigrow:hover { background: rgba(201, 163, 90, 0.18); }
  .signame { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sigproj { opacity: 0.6; }
  .siglive { font-size: 10px; color: #34d399; }
  .sigcount { font-variant-numeric: tabular-nums; font-weight: 700; }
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
  .emptyx { position: absolute; top: 4px; right: 6px; width: 28px; height: 28px; border: 0; border-radius: 8px; background: transparent; color: #f4ecd8; font-size: 15px; cursor: pointer; }
  .emptyx:hover { background: rgba(255, 255, 255, 0.14); }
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
  .howto { position: absolute; left: 10px; bottom: 8px; font-size: 11px; color: #e9d6ae; background: rgba(20, 16, 12, 0.6); padding: 3px 8px; border-radius: 6px; pointer-events: none; }
</style>
