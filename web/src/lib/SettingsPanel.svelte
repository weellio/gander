<script>
  let { open = $bindable(false), scope = 'project', projectCwd = '' } = $props();   // 'app' = global settings · 'project' = this project's config (projectCwd preselects it)
  let _wasOpen = false;
  $effect(() => { if (open && !_wasOpen) openPanel(); _wasOpen = open; });
  let projects = $state([]);
  let cwd = $state('');
  let cfg = $state(null);   // { ok, settingsRaw, hooks, mcp, hasSettings, hasMcp }
  let loading = $state(false);
  let rawOpen = $state(false);
  let status = $state('');

  async function post(path, body) {
    try {
      return await (await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    } catch (_) { return null; }
  }

  async function loadProjects() {
    try { const r = await fetch('/api/projects'); const d = await r.json(); projects = d.projects || []; } catch (_) {}
  }

  async function loadConfig() {
    if (!cwd) { cfg = null; return; }
    loading = true; status = '';
    const r = await post('/api/config-read', { cwd });
    cfg = r && r.ok ? r : null;
    loading = false;
  }

  function openPanel() { open = true; cfg = null; cwd = (scope === 'project' && projectCwd) ? projectCwd : ''; rawOpen = false; status = ''; loadProjects(); loadTg(); loadBudget(); loadEditor(); loadClaude(); loadNudge(); loadAmbient(); loadOsNotify(); loadDispatch(); loadFleet(); loadPricing(); loadAdvanced(); loadClaudeVersion(); loadMod(); loadMcp(); if (cwd) loadConfig(); }

  // ── Fleet (multi-machine): peer bridges polled by this hub ──
  let flOpen = $state(false); let flPeers = $state([]); let flStatus = $state(''); let flHealth = $state([]);
  async function loadFleet() {
    try { const j = await (await fetch('/api/fleet-config')).json(); flPeers = (j.peers || []).map((p) => ({ ...p, token: '' })); flHealth = j.status || []; } catch (_) {}
  }
  function flAdd() { flPeers = [...flPeers, { name: '', url: '', token: '', hasToken: false }]; }
  function flRemove(i) { flPeers = flPeers.filter((_, x) => x !== i); }
  async function saveFleet() {
    flStatus = 'Saving…';
    const peers = flPeers.filter((p) => p.url.trim()).map((p) => ({ name: p.name.trim(), url: p.url.trim(), token: p.token.trim() || undefined }));
    const r = await post('/api/fleet-config', { peers });
    if (r && r.ok) { flStatus = '✓ Saved — polling ' + r.peers.length + ' peer(s)'; loadFleet(); } else flStatus = 'Error: ' + ((r && r.error) || 'failed');
    setTimeout(() => (flStatus = ''), 2500);
  }
  function flOnline(p) { const h = flHealth.find((x) => x.url === p.url); return h ? (h.online ? '🟢' : '🔴') : ''; }

  // ── Gander Dispatch (bridge-hosted sessions) ──
  let dpOpen = $state(false); let dpOn = $state(false); let dpStatus = $state(''); let dpSessions = $state(0);
  let ibOn = $state(true), ibCount = $state(0), ibStatus = $state('');   // ↯ inbox delivery (replies straight into a session's cross-session inbox)
  async function loadDispatch() { try { const j = await (await fetch('/api/dispatch-config')).json(); dpOn = !!j.enabled; dpSessions = (j.sessions || []).length; ibOn = j.inboxDeliver !== false; ibCount = Number(j.inboxes) || 0; } catch (_) {} }
  async function saveInbox() { ibStatus = 'Saving…'; const r = await post('/api/dispatch-config', { inboxDeliver: ibOn }); ibStatus = r && r.ok ? (ibOn ? '✓ Replies go straight into session inboxes' : '✓ Off — replies queue for the next turn') : 'Error'; setTimeout(() => (ibStatus = ''), 2200); }
  async function saveDispatch() { dpStatus = 'Saving…'; const r = await post('/api/dispatch-config', { enabled: dpOn }); dpStatus = r && r.ok ? (dpOn ? '✓ Dispatch ON' : '✓ Dispatch off — classic terminal launch') : 'Error'; setTimeout(() => (dpStatus = ''), 2200); }

  // ── cost budget (global) ──
  let bud = $state(null); let budDaily = $state(''); let budSession = $state(''); let budStatus = $state(''); let budOpen = $state(false); let budEnforce = $state(false);
  async function loadBudget() { try { const r = await fetch('/api/budget'); bud = await r.json(); budDaily = bud.daily ? String(bud.daily) : ''; budSession = bud.session ? String(bud.session) : ''; budEnforce = !!bud.enforce; } catch (_) {} }
  async function saveBudget() { budStatus = 'Saving…'; const r = await post('/api/budget', { daily: Number(budDaily) || 0, session: Number(budSession) || 0, enforce: budEnforce }); if (r) { bud = r; budStatus = '✓ Saved'; } else budStatus = 'Error'; }

  // ── editor command (for "Open in VS Code") ──
  let edOpen = $state(false); let edCmd = $state(''); let edStatus = $state('');
  async function loadEditor() { try { const r = await fetch('/api/editor'); const j = await r.json(); edCmd = (j && j.cmd) || ''; } catch (_) {} }
  async function saveEditor() { edStatus = 'Saving…'; const r = await post('/api/editor', { cmd: edCmd }); edStatus = r && r.ok ? '✓ Saved' : 'Error'; }

  // ── new-session options (▶ Start / ＋ New task: claude path, permission mode, flags) ──
  let clOpen = $state(false); let clCmd = $state(''); let clPerm = $state(''); let clFlags = $state(''); let clStatus = $state('');
  async function loadClaude() { try { const r = await fetch('/api/claude-config'); const j = await r.json(); clCmd = (j && j.cmd) || ''; clPerm = (j && j.permMode) || ''; clFlags = (j && j.flags) || ''; } catch (_) {} }
  async function saveClaude() { clStatus = 'Saving…'; const r = await post('/api/claude-config', { cmd: clCmd, permMode: clPerm, flags: clFlags }); clStatus = r && r.ok ? '✓ Saved' : 'Error'; }

  // ── Claude CLI version — the binary the path above launches (a stale CLI silently misses newer hook events) ──
  let cv = $state(null);   // { cmd, current, latest, behind, checkedAt } · null = lookup failed, render nothing rather than a false warning
  let cvBusy = $state(false); let cvStatus = $state(''); let cvOut = $state('');
  async function loadClaudeVersion(manual) {
    if (manual) { cvBusy = true; cvStatus = 'Checking…'; cvOut = ''; }
    try { const j = await (await fetch('/api/claude-version')).json(); cv = j && !j.error ? j : null; } catch (_) { cv = null; }
    if (manual) { cvBusy = false; cvStatus = ''; }
  }
  function cvTrim(s) {   // CLI failures put the useful part on the last lines — keep it to one readable sentence
    const t = String(s || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(-3).join(' · ');
    return t.length > 180 ? t.slice(0, 180) + '…' : t || 'update failed';
  }
  async function updateClaude() {
    cvBusy = true; cvOut = ''; cvStatus = 'Updating… this can take a minute';
    const r = await post('/api/claude-update', {});
    cvOut = (r && r.output) || '';
    if (r && r.ok) { await loadClaudeVersion(); cvStatus = '✓ Updated'; }
    else cvStatus = '✗ ' + cvTrim(r && (r.error || r.output));
    cvBusy = false;
  }

  // ── gander-feed mod: in-process Claude Code hooks (2.1.287+) that post exact cost / context / rate limits.
  //    Gated by the CLI version the bridge launches; an older CLI or another provider keeps the hook path. ──
  let md = $state(null); let mdBusy = $state(false); let mdStatus = $state(''); let mdOut = $state('');
  async function loadMod(manual) {
    if (manual) { mdBusy = true; mdStatus = 'Checking…'; mdOut = ''; }
    try { const j = await (await fetch('/api/mod/status')).json(); md = j && !j.error ? j : null; } catch (_) { md = null; }
    if (manual) { mdBusy = false; mdStatus = ''; }
  }
  async function installMod() {
    mdBusy = true; mdOut = ''; mdStatus = 'Installing… registers this checkout as a marketplace, then installs gander-feed at user scope';
    const r = await post('/api/mod/install', {});
    mdOut = (r && r.output) || '';
    if (r && r.ok) { await loadMod(); mdStatus = '✓ Installed. Open terminal sessions: /reload-plugins. New sessions load it on start.'; }
    else mdStatus = '✗ ' + ((r && r.error) || 'install failed');
    mdBusy = false;
  }

  // ── Claude connector: the bridge as an MCP server (/mcp; reads + one poke tool) for claude.ai, Claude Desktop and Claude Code,
  //    plus the dashboard data pack a person attaches to a Claude Dashboard. ──
  let mcOpen = $state(false); let mc = $state(null); let mcStatus = $state(''); let mcBusy = $state(false); let mcShowTok = $state(false);
  async function loadMcp() { try { const j = await (await fetch('/api/mcp-config')).json(); mc = j && !j.error ? j : null; if (mc && mc.stable && mc.stable.hostname && !cfHost) cfHost = mc.stable.hostname; } catch (_) { mc = null; } }
  async function saveMcp(patch, label) {
    mcBusy = true; mcStatus = label || 'Saving…';
    const r = await post('/api/mcp-config', patch);
    if (r && !r.error) { mc = r; mcStatus = '✓'; } else mcStatus = '✗ ' + ((r && r.error) || 'failed');
    mcBusy = false; setTimeout(() => { if (mcStatus === '✓') mcStatus = ''; }, 2000);
  }
  let cfHost = $state(''); let cfTok = $state('');
  async function saveStable() { const patch = { cfHostname: cfHost }; if (cfTok.trim()) patch.cfTunnelToken = cfTok.trim(); await saveMcp(patch, 'Switching to the fixed address… (reconnects the tunnel)'); cfTok = ''; }
  async function clearStable() { await saveMcp({ clearStable: true }, 'Back to a quick tunnel…'); cfHost = ''; cfTok = ''; }
  async function copyText(t) { try { await navigator.clipboard.writeText(t); mcStatus = '✓ copied'; setTimeout(() => (mcStatus = ''), 1500); } catch (_) { mcStatus = 'select and copy by hand'; } }

  // ── idle-session nudge (the bridge runs it itself — no external task needed) ──
  let nzOpen = $state(false); let nzOn = $state(false); let nzInterval = $state(0); let nzStatus = $state('');
  async function loadNudge() { try { const r = await fetch('/api/nudge-config'); const j = await r.json(); nzOn = !!j.onSend; nzInterval = Number(j.interval) || 0; } catch (_) {} }
  async function saveNudge() { nzStatus = 'Saving…'; const r = await post('/api/nudge-config', { onSend: nzOn, interval: Number(nzInterval) || 0 }); nzStatus = r && r.ok ? '✓ Saved' : 'Error'; }

  // ── Desktop alerts (bridge-native OS toast — no browser needed) ──
  let osNotify = $state(false); let osStatus = $state('');
  async function loadOsNotify() { try { osNotify = !!(await (await fetch('/api/os-notify-config')).json()).enabled; } catch (_) {} }
  async function saveOsNotify() { osStatus = 'Saving…'; const r = await post('/api/os-notify-config', { enabled: osNotify }); osStatus = r && r.ok ? '✓ saved' : 'error'; setTimeout(() => (osStatus = ''), 1500); }
  // ── Model pricing (USD per million tokens; keys match model ids as substrings) ──
  let prOpen = $state(false); let prRows = $state([]); let prUnpriced = $state([]); let prStatus = $state('');
  async function loadPricing() { try { const j = await (await fetch('/api/pricing-config')).json(); prRows = (j.rows || []).map((r) => ({ model: r.model, input: r.input, output: r.output, cacheRead: r.cacheRead ?? '' })); prUnpriced = j.unpriced || []; } catch (_) {} }
  function addPriceRow(model = '') { prRows = [...prRows, { model, input: '', output: '', cacheRead: '' }]; prOpen = true; }
  function delPriceRow(i) { prRows = prRows.filter((_, k) => k !== i); }
  async function savePricing() { prStatus = 'Saving…'; const r = await post('/api/pricing-config', { rows: prRows }); if (r && r.ok) { prStatus = '✓ saved — tiles and the Cost panel re-price on the next refresh'; await loadPricing(); } else prStatus = '✗ ' + ((r && r.error) || 'error'); setTimeout(() => (prStatus = ''), 3500); }
  async function testOsNotify() { osStatus = 'sending…'; await post('/api/os-notify-config', { test: true }); osStatus = '⚡ sent — check your tray'; setTimeout(() => (osStatus = ''), 2800); }

  // ── Advanced (every remaining bridge/aoc-config.json knob — thresholds, tile retirement, test gate, integrations, remote access) ──
  let advOpen = $state(false); let advStatus = $state(''); let advRestart = $state(false); let advRestarting = $state(false);
  let adv = $state({ stallMinutes: 0, burnAlert: 0, longRunMinutes: 0, autoRetire: true, retireDoneSec: 0, retireClosedSec: 0, retireIdleSec: 0, retireStaleActiveSec: 0, testCmd: '', codex: false, allowRemote: false, fleetIntervalMs: 0, lessonMinCount: 3, ollamaUrl: '', lmstudioUrl: '', gameNames: '' });
  // 🌙 quiet hours: held alerts, critical kinds still get through
  const agoShort = (ts) => { if (!ts) return '?'; const m = Math.max(0, Math.round((Date.now() - ts) / 60000)); return m < 60 ? m + ' min' : m < 2880 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days'; };
  let quiet = $state({ enabled: false, start: '23:00', end: '08:00', critical: ['runaway', 'danger'] });
  const QUIET_KINDS = [['runaway', '💸 Runaway cost'], ['danger', '🛡 Blocked risky command'], ['error', '⚠ Errors'], ['permission', '🔔 Permission prompts'], ['awaiting', '🔔 A session needs you'], ['collision', '⚠ File collisions'], ['done', '✅ Finished tasks'], ['limit', '⏱ Plan limits']];
  function toggleCritical(k) { quiet.critical = quiet.critical.includes(k) ? quiet.critical.filter((x) => x !== k) : [...quiet.critical, k]; }
  let advCtxPctUI = $state(85);   // shown as a percent, stored 0..1
  let advTestRows = $state([]);   // per-project test-command overrides: [{ project, cmd }]
  // secrets are never echoed by the bridge: we get { set, hint } and send a plain string only when the user types one ("" = clear)
  let advTgTok = $state({ set: false, hint: '' }), advLic = $state({ set: false, hint: '' }), advAcc = $state({ set: false, hint: '' });
  let advTgTokIn = $state(''), advLicIn = $state(''), advAccIn = $state('');
  let advClear = $state({ telegramReplyToken: false, license: false, accessToken: false });
  let advPhone = $state({ remote: false, tokenSet: false, urls: [], port: 0, viaTunnel: false, tunnelUrl: '' });
  let advPhoneTunnel = $state(false); let phoneLinkStatus = $state('');
  let autoOn = $state(false); let autoBusy = $state(false); let autoMsg = $state('');
  async function loadAutostart() { try { const j = await (await fetch('/api/autostart')).json(); autoOn = !!j.enabled; autoMsg = j.enabled ? `On · ${j.how}.` : `Off · without it the bridge only starts when a Claude session starts, and stays down after a reboot, logoff or crash until then.`; } catch (_) {} }
  async function toggleAutostart(e) {
    autoBusy = true;
    const want = e.target.checked;
    const r = await post('/api/autostart', { enabled: want });
    autoBusy = false;
    if (r && r.ok) { autoOn = !!r.enabled; autoMsg = want ? `On · ${r.how}. The bridge now comes back by itself within a minute or two, and starts at logon.` : 'Off.'; }
    else { autoOn = !want; autoMsg = '✗ ' + ((r && r.error) || 'could not change it'); }
  }
  async function copyPhoneLink(base) {
    phoneLinkStatus = '…';
    try {
      const j = await (await fetch('/api/phone-link', { headers: base ? { 'X-Gander-Base': base } : {} })).json();
      if (!j.url) { phoneLinkStatus = j.reason || 'no link'; return; }
      await navigator.clipboard.writeText(j.url);
      phoneLinkStatus = '✓ copied with the token — paste it into the phone browser once, then bookmark';
    } catch (_) { phoneLinkStatus = 'copy failed'; }
    setTimeout(() => (phoneLinkStatus = ''), 6000);
  }
  let phoneCopied = $state('');
  async function copyPhone(u) {
    try { await navigator.clipboard.writeText(u); phoneCopied = u; setTimeout(() => (phoneCopied = ''), 1600); } catch (_) {}
  }
  function applyAdvanced(j) {
    adv = {
      stallMinutes: Number(j.stallMinutes) || 0, burnAlert: Number(j.burnAlert) || 0, longRunMinutes: Number(j.longRunMinutes) || 0,
      autoRetire: j.autoRetire !== false, retireDoneSec: Number(j.retireDoneSec) || 0, retireClosedSec: Number(j.retireClosedSec) || 0,
      retireIdleSec: Number(j.retireIdleSec) || 0, retireStaleActiveSec: Number(j.retireStaleActiveSec) || 0,
      testCmd: j.testCmd || '', codex: !!j.codex, allowRemote: !!j.allowRemote, fleetIntervalMs: Number(j.fleetIntervalMs) || 0,
      ctxAlertPct: j.ctxAlertPct === undefined ? 0.85 : Number(j.ctxAlertPct) || 0,
      usageAlertPct: j.usageAlertPct === undefined ? 90 : Number(j.usageAlertPct) || 0,
      coldMinK: j.coldMinK === undefined ? 100 : Number(j.coldMinK) || 0, coldCompact: !!j.coldCompact, coldCompactK: Number(j.coldCompactK) || 200,
      checkupEvery: j.checkupEvery || 'daily',
      routerModel: j.routerModel || 'haiku', routerTelegram: j.routerTelegram !== false,
      lullEnabled: j.lullEnabled !== false, lullSeconds: Number(j.lullSeconds) || 60, lullMaxMinutes: Number(j.lullMaxMinutes) || 10, lullHeld: Number(j.lullHeld) || 0,
      lessonMinCount: Number(j.lessonMinCount) || 3,
      ollamaUrl: j.ollamaUrl || '', lmstudioUrl: j.lmstudioUrl || '', gameNames: j.gameNames || '',
    };
    advCtxPctUI = Math.round((adv.ctxAlertPct || 0) * 100);
    advTestRows = Object.entries(j.testCmds || {}).map(([project, cmd]) => ({ project, cmd }));
    advTgTok = j.telegramReplyToken || { set: false, hint: '' }; advLic = j.license || { set: false, hint: '' }; advAcc = j.accessToken || { set: false, hint: '' };
    advTgTokIn = ''; advLicIn = ''; advAccIn = ''; advClear = { telegramReplyToken: false, license: false, accessToken: false };
    advPhone = j.phone || { remote: false, tokenSet: false, urls: [], port: 0, viaTunnel: false, tunnelUrl: '' };
    advPhoneTunnel = !!j.phoneViaTunnel;
    if (j.quietHours) quiet = { enabled: !!j.quietHours.enabled, start: j.quietHours.start || '23:00', end: j.quietHours.end || '08:00', critical: Array.isArray(j.quietHours.critical) ? j.quietHours.critical : ['runaway', 'danger'] };
    advRestart = !!j.restartNeeded;
  }
  async function loadAdvanced() { loadAutostart(); try { const j = await (await fetch('/api/app-config')).json(); if (j && !j.error) applyAdvanced(j); } catch (_) {} }
  function advAddTest() { advTestRows = [...advTestRows, { project: '', cmd: '' }]; }
  function advDelTest(i) { advTestRows = advTestRows.filter((_, k) => k !== i); }
  async function saveAdvanced() {
    advStatus = 'Saving…';
    const testCmds = {};
    for (const r of advTestRows) { const p = String(r.project || '').trim(); if (p) testCmds[p] = String(r.cmd || '').trim(); }
    const body = {
      stallMinutes: Number(adv.stallMinutes) || 0, burnAlert: Number(adv.burnAlert) || 0, longRunMinutes: Number(adv.longRunMinutes) || 0,
      autoRetire: !!adv.autoRetire, retireDoneSec: Number(adv.retireDoneSec) || 0, retireClosedSec: Number(adv.retireClosedSec) || 0,
      retireIdleSec: Number(adv.retireIdleSec) || 0, retireStaleActiveSec: Number(adv.retireStaleActiveSec) || 0,
      testCmd: String(adv.testCmd || '').trim(), testCmds, codex: !!adv.codex, allowRemote: !!adv.allowRemote, fleetIntervalMs: Number(adv.fleetIntervalMs) || 0,
      ctxAlertPct: (Number(advCtxPctUI) || 0) / 100,
      usageAlertPct: Number(adv.usageAlertPct) || 0,
      coldMinK: Number(adv.coldMinK) || 0, coldCompact: !!adv.coldCompact, coldCompactK: Number(adv.coldCompactK) || 200,
      checkupEvery: adv.checkupEvery || 'daily',
      routerModel: adv.routerModel || 'haiku', routerTelegram: !!adv.routerTelegram,
      lullEnabled: !!adv.lullEnabled, lullSeconds: Number(adv.lullSeconds) || 60, lullMaxMinutes: Number(adv.lullMaxMinutes) || 10,
      lessonMinCount: Math.max(2, Number(adv.lessonMinCount) || 3),
      ollamaUrl: String(adv.ollamaUrl || '').trim(), lmstudioUrl: String(adv.lmstudioUrl || '').trim(), gameNames: String(adv.gameNames || ''),
      quietHours: { enabled: !!quiet.enabled, start: quiet.start, end: quiet.end, critical: quiet.critical },
      phoneViaTunnel: !!advPhoneTunnel,
    };
    // secrets: typed value → send it · "clear" pressed → send "" · otherwise omit (bridge keeps the stored one)
    if (advTgTokIn.trim()) body.telegramReplyToken = advTgTokIn.trim(); else if (advClear.telegramReplyToken) body.telegramReplyToken = '';
    if (advLicIn.trim()) body.license = advLicIn.trim(); else if (advClear.license) body.license = '';
    if (advAccIn.trim()) body.accessToken = advAccIn.trim(); else if (advClear.accessToken) body.accessToken = '';
    const r = await post('/api/app-config', body);
    if (r && r.ok) { applyAdvanced(r); advStatus = '✓ saved'; } else advStatus = '✗ ' + ((r && r.error) || 'error');
    setTimeout(() => (advStatus = ''), 3000);
  }
  async function restartBridge() {
    advRestarting = true; advStatus = 'restarting… the page reloads when it\'s back';
    await post('/api/restart-bridge', {});
    // poll until the bridge answers again, then reload the tab
    const t0 = Date.now();
    const tick = async () => {
      if (Date.now() - t0 > 60000) { advStatus = '✗ the bridge did not come back within 60s — start it by hand'; advRestarting = false; return; }
      try { const r = await fetch('/api/app-config', { cache: 'no-store' }); if (r.ok) { location.reload(); return; } } catch (_) {}
      setTimeout(tick, 1000);
    };
    setTimeout(tick, 1500);
  }

  // ── Ambient alerts (webhook / command on state changes — drive a smart light, etc.) ──
  let ambOpen = $state(false); let ambStatus = $state('');
  // [event, label, default colour, default effect, what it means]
  const AMB_EVENTS = [
    ['awaiting', 'Needs your input', 'amber', 'pulse', 'a session is waiting on you (plan/permission/question)'],
    ['error', 'Errored', 'red', 'blink', 'a tool failed / a session hit an error'],
    ['runaway', 'Runaway cost', 'red', 'strobe', 'a session is burning money fast (stuck/looping)'],
    ['done', 'Task done', 'limegreen', 'pulse', 'a session finished a turn'],
    ['limit', 'Usage pressure', 'orange', 'breathe', 'context nearly full, or the session is rate limited'],
    ['clear', 'All clear', 'off', 'solid', 'you handled the thing — back to calm / light off'],
  ];
  const AMB_EFFECTS = ['solid', 'blink', 'pulse', 'breathe', 'strobe', 'rainbow'];
  function cssColor(c) {
    const m = { amber: '#F59E0B', off: '#2a2a2a', red: '#EF4444', green: '#10B981', limegreen: '#10B981', blue: '#3B82F6', purple: '#8B5CF6', cyan: '#06B6D4', pink: '#EC4899', white: '#ffffff', orange: '#F97316', yellow: '#EAB308' };
    c = String(c || '').toLowerCase().trim();
    return m[c] || c || '#888';
  }
  let amb = $state({ enabled: false, awaiting: {}, error: {}, runaway: {}, done: {}, clear: {} });
  let lifx = $state({ enabled: false, hasToken: false, selector: 'all' }); let lifxToken = $state(''); let lifxStatus = $state('');
  async function loadAmbient() {
    try { const j = await (await fetch('/api/ambient-config')).json();
      amb = { enabled: !!j.enabled, awaiting: j.awaiting || {}, error: j.error || {}, runaway: j.runaway || {}, done: j.done || {}, clear: j.clear || {} };
      lifx = j.lifx || { enabled: false, hasToken: false, selector: 'all' }; lifxToken = '';
    } catch (_) {}
  }
  async function saveAmbient() {
    ambStatus = 'Saving…';
    const body = { enabled: amb.enabled, lifx: { enabled: lifx.enabled, selector: lifx.selector, token: lifxToken || undefined } };
    for (const [k] of AMB_EVENTS) body[k] = amb[k];
    const r = await post('/api/ambient-config', body);
    if (r && r.ok) { ambStatus = '✓ Saved'; if (r.lifx) lifx = r.lifx; lifxToken = ''; } else ambStatus = 'Error';
    setTimeout(() => (ambStatus = ''), 1800);
  }
  async function testAmbient(ev) { await post('/api/ambient-config', { test: ev, rule: amb[ev] }); ambStatus = '⚡ fired ' + ev; setTimeout(() => (ambStatus = ''), 1500); }
  async function testLifx() {
    lifxStatus = 'Testing…';
    const r = await post('/api/ambient-config', { test: 'lifx', lifx: { token: lifxToken || undefined, selector: lifx.selector } });
    lifxStatus = r && r.ok ? `✓ ${r.count} bulb${r.count === 1 ? '' : 's'}${r.lights && r.lights.length ? ': ' + r.lights.join(', ') : ''} — pulsed green` : '✗ ' + ((r && r.error) || 'failed');
  }

  function closePanel() { open = false; }

  // ── Telegram (global bridge config) ──
  let tgCfg = $state(null); let tgToken = $state(''); let tgChat = $state(''); let tgStatus = $state(''); let tgOpen = $state(false); let tgIdle = $state(0); let tgLink = $state('');
  let tgTimer; $effect(() => { if (tgOpen) { loadTg(); tgTimer = setInterval(loadTg, 10000); } else clearInterval(tgTimer); return () => clearInterval(tgTimer); });
  async function loadTg() { try { const r = await fetch('/api/telegram-config'); tgCfg = await r.json(); tgChat = (tgCfg && tgCfg.chatId) || ''; tgIdle = Number(tgCfg && tgCfg.idleAlertMinutes) || 0; tgLink = (tgCfg && tgCfg.dashboardUrl) || ''; } catch (_) {} }
  function tgAgo(ts, now) { if (!ts) return 'never'; const m = Math.round(((now || Date.now()) - ts) / 60000); if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; const h = Math.round(m / 60); if (h < 48) return h + ' h ago'; return Math.round(h / 24) + ' d ago'; }
  async function saveTg(test) {
    tgStatus = 'Saving…';
    const body = { chatId: tgChat, test, idleAlertMinutes: Math.max(0, Number(tgIdle) || 0), dashboardUrl: tgLink.trim() };
    if (tgToken.trim()) body.token = tgToken.trim();
    const r = await post('/api/telegram-config', body);
    if (r && r.ok) { tgStatus = test ? (r.test === 'sent' ? '✓ Test message sent — check Telegram!' : 'Saved, but test failed — check token & chat id.') : '✓ Saved.'; tgToken = ''; loadTg(); }
    else tgStatus = 'Error: ' + ((r && r.error) || 'failed');
  }

  // ── Slack (outbound webhook + Socket Mode inbound) ──
  let slkCfg = $state(null); let slkUrl = $state(''); let slkStatus = $state(''); let slkOpen = $state(false);

  // ── Coordination board adoption ──
  let bdCfg = $state(null); let bdOpen = $state(false); let bdStatus = $state('');
  async function loadBoard() { try { bdCfg = await (await fetch('/api/board-config')).json(); } catch (_) {} }
  async function saveBoard(patch) {
    bdStatus = 'Saving…';
    const r = await post('/api/board-config', patch);
    if (r && r.ok) { bdCfg = { inject: r.inject, claudeMd: r.claudeMd }; bdStatus = '✓ Saved.'; setTimeout(() => (bdStatus = ''), 1600); }
    else bdStatus = 'Error';
  }
  let slkApp = $state(''); let slkBot = $state(''); let slkChan = $state('');
  async function loadSlk() { try { const r = await fetch('/api/slack-config'); slkCfg = await r.json(); } catch (_) {} }
  async function saveSlk(test) {
    slkStatus = 'Saving…';
    const body = { test };
    if (slkUrl.trim() !== '') body.url = slkUrl.trim();
    if (slkApp.trim() !== '') body.appToken = slkApp.trim();
    if (slkBot.trim() !== '') body.botToken = slkBot.trim();
    if (slkChan.trim() !== '') body.channel = slkChan.trim();
    const r = await post('/api/slack-config', body);
    if (r && r.ok) { slkStatus = test ? '✓ Test sent — check the Slack channel.' : '✓ Saved.'; slkUrl = ''; slkApp = ''; slkBot = ''; loadSlk(); }
    else slkStatus = 'Error: ' + ((r && r.error) || 'failed');
  }

  // ── Add MCP server to the selected project ──
  // Curated presets so users don't have to memorise package names. Placeholders
  // (in <…>) and env keys are filled in by the user before adding.
  const MCP_PRESETS = [
    { label: 'Filesystem — expose local files', name: 'filesystem', command: 'npx', args: '-y @modelcontextprotocol/server-filesystem C:/path/to/folder', note: 'Replace the path with a folder to expose.' },
    { label: 'GitHub', name: 'github', command: 'npx', args: '-y @modelcontextprotocol/server-github', env: 'GITHUB_PERSONAL_ACCESS_TOKEN=ghp_xxx', note: 'Create a token at github.com → Settings → Developer settings.' },
    { label: 'Supabase', name: 'supabase', command: 'npx', args: '-y @supabase/mcp-server-supabase@latest --read-only --project-ref=<project-ref>', env: 'SUPABASE_ACCESS_TOKEN=sbp_xxx', note: 'Token: Supabase → Account → Access Tokens. project-ref: Project Settings → General.' },
    { label: 'PostgreSQL', name: 'postgres', command: 'npx', args: '-y @modelcontextprotocol/server-postgres postgresql://user:pass@localhost:5432/db', note: 'Replace the connection string.' },
    { label: 'SQLite', name: 'sqlite', command: 'npx', args: '-y @modelcontextprotocol/server-sqlite --db-path C:/path/to.db', note: 'Replace the database path.' },
    { label: 'Brave Search', name: 'brave-search', command: 'npx', args: '-y @modelcontextprotocol/server-brave-search', env: 'BRAVE_API_KEY=xxx', note: 'Free key at brave.com/search/api.' },
    { label: 'Playwright — drive a browser', name: 'playwright', command: 'npx', args: '@playwright/mcp@latest' },
    { label: 'Puppeteer — drive a browser', name: 'puppeteer', command: 'npx', args: '-y @modelcontextprotocol/server-puppeteer' },
    { label: 'Memory — knowledge graph', name: 'memory', command: 'npx', args: '-y @modelcontextprotocol/server-memory' },
    { label: 'Sequential thinking', name: 'sequential-thinking', command: 'npx', args: '-y @modelcontextprotocol/server-sequential-thinking' },
    { label: 'Slack', name: 'slack', command: 'npx', args: '-y @modelcontextprotocol/server-slack', env: 'SLACK_BOT_TOKEN=xoxb-xxx, SLACK_TEAM_ID=Txxx', note: 'From your Slack app config.' },
    { label: 'Fetch — web page → markdown', name: 'fetch', command: 'uvx', args: 'mcp-server-fetch', note: 'Requires uv/uvx (Python).' },
  ];
  let mcpNew = $state({ name: '', command: '', args: '' });
  let mcpEnv = $state(''); let mcpNote = $state('');
  function applyPreset(e) {
    const i = e.target.value; e.target.value = '';
    if (i === '') return;
    const p = MCP_PRESETS[+i];
    mcpNew = { name: p.name, command: p.command, args: p.args };
    mcpEnv = p.env || ''; mcpNote = p.note || '';
  }
  async function addMcp() {
    if (!cwd || !mcpNew.name.trim() || !mcpNew.command.trim()) return;
    status = '';
    const env = {};
    for (const pair of (mcpEnv || '').split(',')) { const k = pair.indexOf('='); if (k > 0) env[pair.slice(0, k).trim()] = pair.slice(k + 1).trim(); }
    const server = { name: mcpNew.name.trim(), command: mcpNew.command.trim(), args: mcpNew.args.trim() };
    if (Object.keys(env).length) server.env = env;
    const r = await post('/api/config', { cwd, action: 'addMcp', server });
    if (r && r.ok) { status = `Added MCP server "${mcpNew.name.trim()}".`; mcpNew = { name: '', command: '', args: '' }; mcpEnv = ''; mcpNote = ''; await loadConfig(); }
    else status = 'Error: ' + ((r && r.error) || 'failed');
  }

  async function onProjectChange(e) {
    cwd = e.target.value;
    await loadConfig();
  }

  async function delHook(event) {
    if (!confirm(`Delete hook event "${event}"? This cannot be undone.`)) return;
    status = '';
    const r = await post('/api/config', { cwd, action: 'delHook', name: event });
    if (r && r.ok) { status = `Deleted hook "${event}".`; await loadConfig(); }
    else { status = 'Error: ' + ((r && r.error) || 'failed'); }
  }

  async function delMcp(name) {
    if (!confirm(`Remove MCP server "${name}"? This cannot be undone.`)) return;
    status = '';
    const r = await post('/api/config', { cwd, action: 'delMcp', name });
    if (r && r.ok) { status = `Removed MCP server "${name}".`; await loadConfig(); }
    else { status = 'Error: ' + ((r && r.error) || 'failed'); }
  }
</script>

<!-- trigger provided by App's Manage menu (bind:open) -->

{#if open}
  <div class="ov" onclick={closePanel} role="presentation"></div>
  <aside class="drawer" role="dialog" aria-label={scope === 'app' ? 'Settings' : 'Project config'}>
    <div class="hd"><strong>{scope === 'app' ? 'Settings' : 'Project Config'}</strong><button class="x" onclick={closePanel} aria-label="Close">✕</button></div>

    {#if scope === 'app'}
    <div class="appscroll">
    <div class="tg">
      <button class="collapser" onclick={() => (dpOpen = !dpOpen)}>
        <span class="caret">{dpOpen ? '▾' : '▸'}</span> ⚡ Gander Dispatch
        <span class="tg-state">· {dpOn ? `ON${dpSessions ? ` · ${dpSessions} hosted` : ''}` : 'off (terminal launch)'}</span>
      </button>
      {#if dpOpen}
        <div class="tg-form">
          <label class="cbrow"><input type="checkbox" bind:checked={dpOn} onchange={saveDispatch} /> <b>Host sessions in the bridge</b> <span class="dim">(no terminal window)</span></label>
          {#if dpStatus}<div class="tg-status">{dpStatus}</div>{/if}
          <div class="tg-hint">When ON, <b>▶ Start</b> / <b>＋ New task</b> with a goal (and <b>⤳ Resume</b> replies) run the session <b>inside the bridge</b> over stream-json instead of opening a terminal: replies deliver <b>instantly</b> (no window-typing), <b>permission prompts become Allow / Deny buttons</b> right on the dashboard and in the 🔔 rail, and it works with the dashboard on your phone. Runs on your own <code>claude</code> login — plan quota, no API key.</div>
          <div class="tg-hint">When OFF (or per-launch via “terminal instead” in ＋ New task), everything uses the classic method: a real terminal window + quick-keys/nudge window automation — nothing is removed. Goal-less ▶ Start always opens a terminal either way (an interactive session needs a keyboard). Hosted sessions still write normal transcripts, so History/Resume/cost all keep working.</div>
          <label class="cbrow" style="margin-top:8px"><input type="checkbox" bind:checked={ibOn} onchange={saveInbox} /> <b>↯ Deliver replies into the session's inbox</b> <span class="dim">(terminal / VS Code sessions · {ibCount} live now)</span></label>
          {#if ibStatus}<div class="tg-status">{ibStatus}</div>{/if}
          <div class="tg-hint">Every Claude Code session has a private cross-session inbox (what <code>/list-agents</code> + SendMessage use). Gander's hooks report it, so a reply from a tile, the 🔔 rail or Telegram is written <b>straight into that inbox</b> and picked up at the session's next turn — no window typing, no waiting for a Stop hook. Tiles show ↯ when it's live. Off = the classic queued channel.</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (flOpen = !flOpen)}>
        <span class="caret">{flOpen ? '▾' : '▸'}</span> 🖥 Fleet — other machines
        {#if flPeers.length}<span class="tg-state">· {flPeers.length} peer{flPeers.length === 1 ? '' : 's'}</span>{/if}
      </button>
      {#if flOpen}
        <div class="tg-form">
          <div class="tg-hint">Watch Claude Code agents running on <b>other machines</b> on this floor. On each peer machine: run Gander, set an <code>accessToken</code> + <code>allowRemote</code> in its <code>bridge/aoc-config.json</code> (see <b>docs/REMOTE.md</b> — Tailscale recommended), then add it here. Remote tiles get a 🖥 machine badge; replies/stops are forwarded to the owning bridge.</div>
          {#each flPeers as p, i (i)}
            <div class="amb-fields">
              <span title="online?">{flOnline(p)}</span>
              <input class="in clr" placeholder="name (laptop)" bind:value={p.name} />
              <input class="in grow" placeholder="http://100.x.y.z:3131" bind:value={p.url} />
              <input class="in clr" type="password" placeholder={p.hasToken ? 'token saved' : 'token'} bind:value={p.token} autocomplete="off" />
              <button class="mini" onclick={() => flRemove(i)}>✕</button>
            </div>
          {/each}
          <div class="tg-btns"><button class="select" onclick={flAdd}>＋ Add peer</button><button class="select" onclick={saveFleet}>Save</button></div>
          {#if flStatus}<div class="tg-status">{flStatus}</div>{/if}
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (tgOpen = !tgOpen)}>
        <span class="caret">{tgOpen ? '▾' : '▸'}</span> Telegram alerts
        {#if tgCfg}<span class="tg-state">{tgCfg.configured ? '· connected' : '· not set up'}</span>{/if}
      </button>
      {#if tgOpen}
        <div class="tg-form">
          <input class="in" placeholder={tgCfg && tgCfg.hasToken ? 'bot token (blank = keep current)' : 'bot token (from @BotFather)'} bind:value={tgToken} />
          <input class="in" placeholder="chat id (your numeric id)" bind:value={tgChat} />
          <label class="cbrow">💤 Ping me when a session sits idle for <input class="in num wide-num" type="number" min="0" max="1440" step="5" bind:value={tgIdle} /> min (0 = off)</label>
          <input class="in" placeholder="link in messages (blank = automatic: the phone page through the connector tunnel)" bind:value={tgLink} />
          {#if tgCfg && tgCfg.health}
            {@const h = tgCfg.health}
            {#if h.conflict}
              <div class="tg-hint tg-warn">⚠ Another program is reading this bot's messages (Telegram 409 conflict). Your messages may be going to it instead of Gander. Give one of them its own bot from @BotFather.</div>
            {:else if h.lastError}
              <div class="tg-hint tg-warn">⚠ Telegram polling error: <code>{h.lastError}</code></div>
            {:else if h.polling}
              <div class="tg-hint">Listening ✓ · last check {tgAgo(h.lastOkAt || h.lastPollAt, h.now)} · last message from you {h.lastInboundAt ? tgAgo(h.lastInboundAt, h.now) : 'none since the bridge started ' + tgAgo(h.bridgeStarted, h.now)}. Every message you send gets 👀 the moment it lands, then 👍 (done) or 🤷 (could not); 😴 means it arrived while the bridge was off and was not acted on. Send <code>ping</code> any time.</div>
            {/if}
            {#if tgCfg.inbox && tgCfg.inbox.length}
              <div class="tg-inbox">
                <div class="tg-inbox-h">Received from you</div>
                {#each tgCfg.inbox as m (m.messageId)}
                  <div class="tg-row"><span class="tg-when">{tgAgo(m.sentAt || m.at, h.now)}</span><span class="tg-text" title={m.text}>{m.text}</span><span class="tg-out" title={m.outcome}>{m.outcome}</span></div>
                {/each}
              </div>
            {/if}
          {/if}
          {#if tgCfg && tgCfg.link}
            <div class="tg-hint">Messages link to <code>{tgCfg.link.replace(/token=[^&]+/, 'token=…')}</code></div>
          {:else if tgCfg && tgCfg.configured}
            <div class="tg-hint">Messages carry no link yet. Set one above, or tick <b>Reachable through the connector tunnel</b> under Advanced → 📱 Phone console (needs the access token).</div>
          {/if}
          <div class="tg-btns">
            <button class="select" onclick={() => saveTg(false)}>Save</button>
            <button class="select" onclick={() => saveTg(true)}>Save &amp; Test</button>
          </div>
          {#if tgStatus}<div class="tg-status">{tgStatus}</div>{/if}
          <div class="tg-hint">Make a bot with @BotFather; get your chat id from @userinfobot. Applies live — no restart.</div>
          <div class="tg-hint">From the chat: <code>/status</code> shows every session with its idle time and last line · <code>/poke project</code> wakes an idle one (add your own words after the name) · <code>project: your message</code> sends text to it · <code>/task project goal</code> queues work · <code>/queue</code> · <code>/stop</code> · <code>/help</code>. The idle ping is once per idle stretch, obeys quiet hours, and you can reply to it directly.</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => { slkOpen = !slkOpen; if (slkOpen) loadSlk(); }}>
        <span class="caret">{slkOpen ? '▾' : '▸'}</span> Slack
        {#if slkCfg}<span class="tg-state">{slkCfg.inbound ? '· two-way' : slkCfg.configured ? '· alerts only' : '· not set up'}</span>{/if}
      </button>
      {#if slkOpen}
        <div class="tg-form">
          <input class="in" placeholder={slkCfg && slkCfg.configured ? 'webhook URL (blank = keep current)' : 'incoming webhook URL (hooks.slack.com/services/…)'} bind:value={slkUrl} />
          <input class="in" placeholder={slkCfg && slkCfg.hasAppToken ? 'app token xapp-… (blank = keep current)' : 'app-level token (xapp-…) — enables inbound'} bind:value={slkApp} />
          <input class="in" placeholder={slkCfg && slkCfg.hasBotToken ? 'bot token xoxb-… (blank = keep current)' : 'bot token (xoxb-…) — lets Gander reply'} bind:value={slkBot} />
          <input class="in" placeholder={slkCfg && slkCfg.channel ? `alert channel (${slkCfg.channel})` : 'alert channel id (optional, e.g. C0123…)'} bind:value={slkChan} />
          <div class="tg-btns">
            <button class="select" onclick={() => saveSlk(false)}>Save</button>
            <button class="select" onclick={() => saveSlk(true)}>Save &amp; Test</button>
          </div>
          {#if slkStatus}<div class="tg-status">{slkStatus}</div>{/if}
          <div class="tg-hint">Webhook alone = <b>outbound alerts</b> (needs-you, errors, runaway cost, budget warnings, task done/failed) mirrored to a channel — make one at api.slack.com/apps → Incoming Webhooks. Add an <b>app-level token</b> (Basic Information → App-Level Tokens, scope <code>connections:write</code>, with Socket Mode ON) plus a <b>bot token</b> (OAuth scope <code>chat:write</code>, subscribe to <code>message.im</code> / <code>message.channels</code>) and Slack becomes <b>two-way like Telegram</b>: DM the bot <code>/task &lt;project&gt; &lt;goal&gt;</code>, <code>/queue</code>, <code>/stop</code>, or <code>project: your message</code>. With both tokens the webhook is optional — alerts post to the alert channel (or wherever you last messaged the bot).</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => { bdOpen = !bdOpen; if (bdOpen) loadBoard(); }}>
        <span class="caret">{bdOpen ? '▾' : '▸'}</span> 🪧 Coordination board
        {#if bdCfg}<span class="tg-state">{bdCfg.inject ? '· briefing on' : '· briefing off'}</span>{/if}
      </button>
      {#if bdOpen}
        <div class="tg-form">
          <label class="cbrow"><input type="checkbox" checked={bdCfg?.inject} onchange={(e) => saveBoard({ inject: e.currentTarget.checked })} /> Tell queued / dispatched agents about the board</label>
          <div class="tg-hint">When Gander launches work (task queue, ⊘ candidates, ＋ New task, dispatched replies), it appends a short briefing so the agent reads the board first and posts what it learns. <b>Zero always-on cost</b> — it rides only launched prompts, never every turn.</div>
          <label class="cbrow"><input type="checkbox" checked={bdCfg?.claudeMd} onchange={(e) => saveBoard({ claudeMd: e.currentTarget.checked })} /> Add board guidance to my global CLAUDE.md</label>
          <div class="tg-hint">For your <b>interactive</b> sessions (which Gander doesn't launch, so it can't brief them). This is the one option that costs a little context <b>every session</b>, so it's off by default. Non-destructive — it adds a fenced block and removes cleanly.</div>
          {#if bdStatus}<div class="tg-status">{bdStatus}</div>{/if}
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (budOpen = !budOpen)}>
        <span class="caret">{budOpen ? '▾' : '▸'}</span> Cost budget
        {#if bud && bud.daily}<span class="tg-state">· ${bud.dailyCost?.toFixed?.(2) ?? '0'} / ${bud.daily} today</span>{/if}
      </button>
      {#if budOpen}
        <div class="tg-form">
          <input class="in" placeholder="daily cap (USD, 0 = off)" bind:value={budDaily} />
          <input class="in" placeholder="per-session cap (USD, 0 = off)" bind:value={budSession} />
          <label class="cbrow"><input type="checkbox" bind:checked={budEnforce} /> Enforce — <b>stop</b> a session that crosses the cap <span class="dim">(not just alert)</span></label>
          <div class="tg-btns"><button class="select" onclick={saveBudget}>Save</button></div>
          {#if budStatus}<div class="tg-status">{budStatus}</div>{/if}
          <div class="tg-hint">Session caps de-escalate in stages (a circuit breaker): at <b>70%</b> the session is steered to wrap up and commit, at <b>90%</b> it gets a final warning (+ Telegram/Slack ping), and only at the cap is it <b>Stopped</b> (with Enforce on) — a session steered to land wastes less than one killed mid-thought. Crossing the daily cap stops every active session. Spend is estimated from transcripts.</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (edOpen = !edOpen)}>
        <span class="caret">{edOpen ? '▾' : '▸'}</span> Open-in-editor command
        {#if edCmd}<span class="tg-state">· custom</span>{/if}
      </button>
      {#if edOpen}
        <div class="tg-form">
          <input class="in" placeholder="blank = auto-detect VS Code" bind:value={edCmd} />
          <div class="tg-btns"><button class="select" onclick={saveEditor}>Save</button></div>
          {#if edStatus}<div class="tg-status">{edStatus}</div>{/if}
          <div class="tg-hint">Set this only if “Open in VS Code” fails — a full path (e.g. C:\Users\you\AppData\Local\Programs\Microsoft VS Code\bin\code.cmd) or another editor command like codium / subl. Receives the file/folder as its argument.</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (clOpen = !clOpen)}>
        <span class="caret">{clOpen ? '▾' : '▸'}</span> New session options
        {#if clPerm === 'bypass'}<span class="tg-state">· skip prompts</span>{:else if clCmd || clPerm || clFlags}<span class="tg-state">· custom</span>{/if}
        {#if cv && cv.behind === true}<span class="pr-warn">update available</span>{/if}
      </button>
      {#if clOpen}
        <div class="tg-form">
          <select class="in" bind:value={clPerm}>
            <option value="">Permission prompts: Ask (Claude's default)</option>
            <option value="acceptEdits">Permissions: auto-accept edits</option>
            <option value="plan">Permissions: plan only (read-only)</option>
            <option value="bypass">Permissions: skip ALL prompts</option>
          </select>
          <input class="in" placeholder="extra flags, e.g. --model sonnet" bind:value={clFlags} />
          <input class="in" placeholder="claude path (blank = 'claude' on PATH)" bind:value={clCmd} />
          {#if cv}
            <div class="cv-line" class:cv-behind={cv.behind === true}>
              <span class="cv-ver">
                {#if !cv.current}Claude CLI version unknown
                {:else if cv.behind === true}Claude CLI {cv.current} · {cv.latest} available
                {:else if cv.latest}Claude CLI {cv.current} · up to date
                {:else}Claude CLI {cv.current}{/if}
              </span>
              <button class="mini" title="check again" aria-label="Re-check Claude CLI version" onclick={() => loadClaudeVersion(true)} disabled={cvBusy}>⟳</button>
              {#if cv.behind === true}<button class="mini cv-up" onclick={updateClaude} disabled={cvBusy}>Update Claude</button>{/if}
            </div>
            {#if cvStatus}<div class="tg-status">{cvStatus}</div>{/if}
            {#if cvOut}<details class="cv-out"><summary>update output</summary><pre class="raw mono">{cvOut}</pre></details>{/if}
          {/if}
          {#if md}
            <div class="cv-line" class:cv-behind={md.supported && !md.installed} class:cv-ok={md.installed}>
              <span class="cv-ver">
                {#if md.installed}Terminal mod gander-feed · installed{#if md.live} · feeding {md.live} session{md.live === 1 ? '' : 's'}{/if}
                {:else if md.supported}Terminal mod gander-feed · available (Claude Code {md.ccVersion})
                {:else if md.ccVersion}Terminal mod gander-feed · needs Claude Code {md.minVersion}+ (you run {md.ccVersion}) · estimates stay on
                {:else}Terminal mod gander-feed · no Claude Code CLI found · hooks and estimates stay on{/if}
              </span>
              <button class="mini" title="check again" aria-label="Re-check the mod" onclick={() => loadMod(true)} disabled={mdBusy}>⟳</button>
              {#if md.supported && !md.installed}<button class="mini cv-up" onclick={installMod} disabled={mdBusy}>Install mod</button>{/if}
            </div>
            {#if mdStatus}<div class="tg-status">{mdStatus}</div>{/if}
            {#if mdOut}<details class="cv-out"><summary>install output</summary><pre class="raw mono">{mdOut}</pre></details>{/if}
            <div class="tg-hint">The mod runs <b>inside</b> Claude Code (terminal and desktop app; the VS Code extension does not load mods yet) and posts the engine's own cost, context fill and plan-window figures, so a session's tile says <b>exact</b> instead of estimated, and a one-line Gander band appears above the prompt. Without it, on an older CLI, or on other providers (Codex, Desktop), everything keeps working from hooks and transcripts. Manual install in any terminal session: <code>{md.installLine}</code></div>
          {/if}
          <div class="tg-btns"><button class="select" onclick={saveClaude}>Save</button></div>
          {#if clStatus}<div class="tg-status">{clStatus}</div>{/if}
          <div class="tg-hint">Applies to ▶ Start and ＋ New task. <b>Skip ALL prompts</b> launches with <code>--dangerously-skip-permissions</code> — Claude won't ask before edits/commands, so only use it on projects you trust. The one-time <b>“trust this folder”</b> prompt has no bypass flag, but Claude remembers it per folder after you accept once. Set the path if Start says “'claude' is not recognized” (<code>where claude</code> / <code>which claude</code>).</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (nzOpen = !nzOpen)}>
        <span class="caret">{nzOpen ? '▾' : '▸'}</span> Wake idle sessions
        {#if nzOn || nzInterval > 0}<span class="tg-state">· {nzInterval > 0 ? `every ${nzInterval}m` : 'on send'}</span>{/if}
      </button>
      {#if nzOpen}
        <div class="tg-form">
          <label class="cbrow"><input type="checkbox" bind:checked={nzOn} /> Wake on send <span class="dim">— the moment I reply</span></label>
          <label class="cbrow">Also nudge every <input class="in num" type="number" min="0" max="1440" bind:value={nzInterval} /> minutes <span class="dim">(0 = off)</span></label>
          <div class="tg-btns"><button class="select" onclick={saveNudge}>Save</button></div>
          {#if nzStatus}<div class="tg-status">{nzStatus}</div>{/if}
          <div class="tg-hint">The bridge runs the nudge itself — <b>no Windows scheduled task or cron needed</b>. It finds each idle session's window (VS Code or terminal) by PID and types a wake so queued replies deliver. Keep the Claude terminal focused in each window. If you set up the old "Gander Nudge" task, you can delete it now.</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <label class="cbrow"><input type="checkbox" bind:checked={osNotify} onchange={saveOsNotify} /> <b>Desktop alerts</b> — toast when an agent needs you <span class="dim">(no browser tab needed)</span></label>
      <div class="amb-fields"><button class="mini" onclick={testOsNotify}>Test toast</button>{#if osStatus}<span class="tg-status">{osStatus}</span>{/if}</div>
      <div class="tg-hint">The bridge pops a native OS notification on needs-you / error / runaway, even with the dashboard closed — handy if you live in the terminal (e.g. <code>claude agents</code>). Works alongside the light/Telegram alerts below.</div>
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (prOpen = !prOpen)} aria-expanded={prOpen}><b>💲 Model pricing</b> <span class="dim">· Codex / gpt-* / local</span>{#if prUnpriced.length}<span class="pr-warn">{prUnpriced.length} unpriced</span>{/if}</button>
      {#if prOpen}
        <div class="tg-form">
          {#if prUnpriced.length}
            <div class="tg-hint">Seen recently but not priced (counted as $0): {#each prUnpriced as m}<button class="mini" onclick={() => addPriceRow(m)}>+ {m}</button> {/each}</div>
          {/if}
          <div class="pr-head"><span>model (substring match)</span><span>input $/M</span><span>output $/M</span><span>cache read $/M</span><span></span></div>
          {#each prRows as r, i}
            <div class="pr-row">
              <input class="in" placeholder="gpt-6" bind:value={r.model} />
              <input class="in num" type="number" min="0" step="0.01" placeholder="2.00" bind:value={r.input} />
              <input class="in num" type="number" min="0" step="0.01" placeholder="8.00" bind:value={r.output} />
              <input class="in num" type="number" min="0" step="0.01" placeholder="auto (10% of input)" bind:value={r.cacheRead} />
              <button class="mini" title="remove" onclick={() => delPriceRow(i)}>✕</button>
            </div>
          {/each}
          <div class="tg-btns"><button class="mini" onclick={() => addPriceRow('')}>+ add model</button><button class="select" onclick={savePricing}>Save</button></div>
          {#if prStatus}<div class="tg-status">{prStatus}</div>{/if}
          <div class="tg-hint">USD per <b>million</b> tokens, from the provider's price list. The model column matches model ids as a case-insensitive <b>substring</b> (<code>gpt-6</code> covers <code>gpt-6-astra</code>). Claude models are priced at list rates automatically; an entry here overrides that. Unpriced non-Claude models are shown as $0, never guessed. Saved to <code>bridge/aoc-config.json → pricing</code>.</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (ambOpen = !ambOpen)}>
        <span class="caret">{ambOpen ? '▾' : '▸'}</span> Ambient alerts — smart light / webhook
        {#if amb.enabled}<span class="tg-state">· on</span>{/if}
      </button>
      {#if ambOpen}
        <div class="tg-form">
          <label class="cbrow"><input type="checkbox" bind:checked={amb.enabled} /> Enabled</label>
          <div class="tg-hint">On each scenario Gander POSTs JSON <code>&#123;event, color, effect, project, reason&#125;</code> to your <b>webhook</b> and/or runs your <b>command</b> (same values as <code>$AOC_EVENT</code> / <code>$AOC_COLOR</code> / <code>$AOC_EFFECT</code> / …). Point it at Home Assistant, IFTTT, a LIFX/Govee call, or a script to flash a light across the room. Pick <b>any colour</b> (name or <code>#hex</code>) and a <b>pattern</b> — the swatch previews exactly what each scenario will look like. Leave a row's webhook + command blank to ignore that scenario.</div>
          <div class="amb-list">
            {#each AMB_EVENTS as [key, label, dcolor, deffect, meaning] (key)}
              <div class="amb-row">
                <div class="amb-top">
                  <span class="swatch eff-{amb[key].effect || deffect}" style="--c:{cssColor(amb[key].color || dcolor)}"></span>
                  <span class="amb-label">{label} <span class="amb-mean">— {meaning}</span></span>
                  <button class="mini" onclick={() => testAmbient(key)}>⚡ Test</button>
                </div>
                <div class="amb-fields">
                  <input class="in clr" placeholder="{dcolor}" bind:value={amb[key].color} title="colour name or #hex (or 'rainbow' effect for disco)" />
                  <select class="in eff" bind:value={amb[key].effect}>
                    <option value="">{deffect} ·default</option>
                    {#each AMB_EFFECTS as e (e)}<option value={e}>{e}</option>{/each}
                  </select>
                  <input class="in grow" placeholder="webhook URL (POST)" bind:value={amb[key].webhook} />
                </div>
                <input class="in wide" placeholder="…or a shell command (e.g. curl -s -X PUT …)" bind:value={amb[key].command} />
              </div>
            {/each}
          </div>

          <div class="lifx-box">
            <label class="cbrow"><input type="checkbox" bind:checked={lifx.enabled} /> <span class="swatch eff-pulse" style="--c:#10B981"></span> <b>LIFX bulb</b> — built-in, no hub {#if lifx.hasToken}<span class="dim">· token saved</span>{/if}</label>
            <div class="amb-fields">
              <input class="in grow" type="password" placeholder={lifx.hasToken ? 'token saved — leave blank to keep' : 'LIFX personal access token'} bind:value={lifxToken} autocomplete="off" />
              <input class="in clr" placeholder="all" bind:value={lifx.selector} title="selector: all · label:Office · group:Studio · id:abc" />
              <button class="mini" onclick={testLifx}>Test bulb</button>
            </div>
            {#if lifxStatus}<div class="tg-status">{lifxStatus}</div>{/if}
            <div class="tg-hint">Token: <code>cloud.lifx.com</code> → Settings → <b>Generate New Token</b>. When enabled, each scenario's colour + pattern above drives the bulb directly (blink/strobe → pulse, pulse/breathe/rainbow → breathe, "off" → power off). No bridge/hub needed; Wi-Fi only.</div>
          </div>

          <div class="tg-btns"><button class="select" onclick={saveAmbient}>Save</button></div>
          {#if ambStatus}<div class="tg-status">{ambStatus}</div>{/if}
          <div class="tg-hint">No light yet? The webhook + command fire regardless, so you can wire those now and add a bulb later.</div>
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (mcOpen = !mcOpen)} aria-expanded={mcOpen}>
        <span class="caret">{mcOpen ? '▾' : '▸'}</span> 🔌 Claude connector
        {#if mc?.enabled}<span class="tg-state">· on{#if mc.tunnel?.url} · tunnel up{/if}</span>{:else}<span class="dim">· query Gander from claude.ai, Desktop, Claude Code</span>{/if}
      </button>
      {#if mcOpen}
        <div class="tg-form">
          {#if mc}
            {#if !mc.tunnel?.url}
              <div class="cv-line">
                <span class="cv-ver">
                  {#if mc.tunnel?.installing}Downloading cloudflared (about 40 MB, once)…
                  {:else if mc.tunnel?.running}Opening the tunnel…
                  {:else if mc.tunnel?.error || mc.tunnel?.installError}Last try: {mc.tunnel.error || mc.tunnel.installError}
                  {:else}Not connected to claude.ai yet{/if}
                </span>
                <button class="select" onclick={() => saveMcp({ connect: true }, 'Connecting… gets cloudflared if needed, opens a free tunnel, keeps it alive (up to a minute the first time)')} disabled={mcBusy || mc.tunnel?.running || mc.tunnel?.installing}>🔌 Connect to claude.ai</button>
              </div>
            {:else}
              <div class="cv-line cv-ok"><span class="cv-ver">Connected · in claude.ai: Settings → Connectors → <i>Add custom connector</i> → paste the URL below → Authentication: <b>No sign-in</b> → Add</span><button class="mini" onclick={() => saveMcp({ disconnect: true }, 'Disconnecting…')} disabled={mcBusy}>Disconnect</button></div>
              <div class="cv-line"><span class="cv-ver mono" title="The connector URL with your token in it: no header needed">URL · {mc.remoteUrl}/{mcShowTok ? mc.token : '•'.repeat(12)}</span><button class="mini" onclick={() => copyText(mc.remoteUrl + '/' + mc.token)} title="copy the URL to paste into claude.ai">⧉</button></div>
              <div class="cv-line">
                <span class="cv-ver mono" title="Prefer a header? Request headers → X-Gander-Token (or Authorization) = this token, with the plain URL">token · {mcShowTok ? mc.token : '•'.repeat(12)}</span>
                <button class="mini" onclick={() => (mcShowTok = !mcShowTok)} title={mcShowTok ? 'hide' : 'show'}>{mcShowTok ? '🙈' : '👁'}</button>
                <button class="mini" onclick={() => copyText(mc.token)} title="copy token">⧉</button>
                <button class="mini" onclick={() => saveMcp({ regenerate: true }, 'New token…')} disabled={mcBusy} title="Mint a new token; the old one stops working">↻</button>
              </div>
              <div class="cv-line"><span class="cv-ver mono" title="The plain URL, for the header route">plain URL · {mc.remoteUrl}</span><button class="mini" onclick={() => copyText(mc.remoteUrl)} title="copy plain URL">⧉</button></div>
            {/if}
            {#if mc.enabled}
              <label class="cbrow">Tasks from claude.ai and Claude Duet:
                <select class="in" value={mc.queueMode || 'off'} onchange={(e) => saveMcp({ queueMode: e.currentTarget.value }, 'Saving…')} disabled={mcBusy}>
                  <option value="off">Off</option>
                  <option value="ask">Ask me first in the 🔔 rail</option>
                  <option value="run">Queue them straight away</option>
                </select>
              </label>
              <div class="tg-hint">With this on, claude.ai and Duet can send a coding task for one of your projects (tool <code>gander_queue_task</code>). It runs in a new Claude Code session, like a task you queue yourself. "Ask me first" puts each one in the 🔔 rail with <b>Queue it</b> and <b>Drop</b>. They can never allow a held risky command. At most 10 tasks an hour.</div>
            {/if}
            {#if mc.health && mc.enabled}
              <div class="tg-status" class:adv-danger={mc.health.status === 'stale'}>
                {#if mc.health.status === 'never'}claude.ai has not called this connector yet.
                {:else if mc.health.status === 'stale'}The address changed {agoShort(mc.health.urlChangedAt)} ago, after claude.ai last called ({agoShort(mc.health.lastCallAt)} ago). Copy the URL above into claude.ai → Settings → Connectors.
                {:else}Last call from claude.ai: {agoShort(mc.health.lastCallAt)} ago{mc.health.lastRpc ? ' (' + mc.health.lastRpc + ')' : ''}.{/if}
              </div>
            {/if}
            {#if mcStatus}<div class="tg-status">{mcStatus}</div>{/if}
            <details class="cv-out"><summary>{mc.stable?.tokenSet ? `Fixed address: ${mc.stable.hostname} (Cloudflare named tunnel)` : 'Fixed address (optional): stop re-pasting after restarts'}</summary>
              <div class="tg-hint">A quick tunnel gets a new hostname on every start. A <b>Cloudflare named tunnel</b> is free and keeps one hostname forever; it needs a domain whose DNS is on Cloudflare. One time, about 3 minutes: Cloudflare dashboard → Zero Trust → Networks → Tunnels → <i>Create a tunnel</i> → Cloudflared → name it <code>gander</code> → copy the token from the install command (the long string after <code>--token</code>) → <i>Public hostname</i>: subdomain <code>gander</code>, service <code>HTTP</code> → <code>localhost:3131</code> → Save. Then paste both here; the connector URL in claude.ai becomes <code>https://gander.yourdomain.com/mcp/…</code> and never changes again.</div>
              <input class="in" placeholder="hostname, e.g. gander.yourdomain.com" bind:value={cfHost} />
              <input class="in" type="password" placeholder={mc.stable?.tokenSet ? 'tunnel token (saved; paste to replace)' : 'tunnel token from the Cloudflare install command'} bind:value={cfTok} />
              <div class="tg-btns"><button class="select" onclick={saveStable} disabled={mcBusy || !cfHost.trim() || (!cfTok.trim() && !mc.stable?.tokenSet)}>Use fixed address</button>{#if mc.stable?.tokenSet}<button class="mini" onclick={clearStable} disabled={mcBusy}>Back to quick tunnel</button>{/if}</div>
            </details>
            {#if mc.recent?.length}
              <details class="cv-out"><summary>last {mc.recent.length} call{mc.recent.length === 1 ? '' : 's'} from outside (what claude.ai sent)</summary>
                <pre class="raw mono">{mc.recent.map((r) => `${new Date(r.at).toLocaleTimeString()}  ${r.method} ${r.path}${r.rpc ? ' ' + r.rpc : ''}  auth=${r.auth || (r.xToken ? 'x-gander-token' : 'none')}  → ${r.result}${r.status ? ' / ' + r.status : ''}`).join(String.fromCharCode(10))}</pre>
              </details>
              <button class="mini" onclick={() => loadMcp()} title="refresh">⟳ refresh calls</button>
            {/if}
            <div class="tg-hint">
              <b>{mc.tools} tools</b> over {mc.datasets} datasets: sessions on the floor, spend by day / project / model, sub-agent scorecards, the queue, forensics — plus <code>gander_floor</code> (every session with its idle time) and <code>gander_poke</code>, the one tool that acts: it sends a message into a session, so from the Claude app on your phone you can ask what is idle and tell it to carry on. Once added, ask claude.ai for "a dashboard of my Claude Code spend by project this month" and the <b>Claude Dashboard</b> runs live queries on Gander, each chart citing its query.<br>
              <b>Claude Code on this machine</b> needs no tunnel: <code>claude mcp add --transport http gander {mc.localUrl}</code>.<br>
              The tunnel is a free cloudflared <i>quick tunnel</i> (no account; the bridge downloads cloudflared itself and restarts the tunnel whenever it or the bridge comes back). Its hostname changes on every start: Gander then posts the new address to the feed and a desktop alert so you can re-paste it. Everything behind it reads, except gander_poke, which only ever sends text into one of your own sessions.
            </div>
            <div class="tg-hint">
              <b>No connector? Attach a file instead.</b> <a href="/api/datasets-pack" download>⬇ Dashboard data pack (JSON)</a> holds every dataset as rows; or one at a time as CSV:
              <a href="/api/datasets/cost_by_day.csv" download>spend by day</a> · <a href="/api/datasets/cost_by_project.csv" download>by project</a> · <a href="/api/datasets/cost_by_model.csv" download>by model</a> · <a href="/api/datasets/sessions.csv" download>sessions</a> · <a href="/api/datasets/scorecards.csv" download>scorecards</a> · <a href="/api/datasets/queue.csv" download>queue</a> · <a href="/api/datasets/spend_by_activity.csv" download>by activity</a>. Drop one into claude.ai and ask for a dashboard; numbers are as of the download.
            </div>
          {:else}
            <div class="tg-hint">Connector status unavailable — is the bridge running the current code? (restart it)</div>
          {/if}
        </div>
      {/if}
    </div>

    <div class="tg">
      <button class="collapser" onclick={() => (advOpen = !advOpen)} aria-expanded={advOpen}>
        <span class="caret">{advOpen ? '▾' : '▸'}</span> 🛠 Advanced
        <span class="dim">· thresholds, tiles, test gate, remote</span>
        {#if advRestart}<span class="pr-warn">restart needed</span>{/if}
      </button>
      {#if advOpen}
        <div class="tg-form">
          <div class="tg-hint">Everything else the bridge reads from <code>bridge/aoc-config.json</code> — no need to edit the file by hand.</div>

          <div class="adv-group">Alerts &amp; thresholds</div>
          <label class="cbrow">Stalled-session threshold <input class="in num" type="number" min="0" max="1440" bind:value={adv.stallMinutes} /> minutes <span class="dim">(0 = off)</span></label>
          <label class="cbrow">Runaway burn <input class="in num" type="number" min="0" step="0.01" bind:value={adv.burnAlert} /> $/min</label>
          <label class="cbrow">Long-run nudge <input class="in num" type="number" min="0" max="1440" bind:value={adv.longRunMinutes} /> minutes <span class="dim">(0 = off)</span></label>
          <label class="cbrow">Context alert at <input class="in num" type="number" min="0" max="100" bind:value={advCtxPctUI} onchange={() => (adv.ctxAlertPct = (Number(advCtxPctUI) || 0) / 100)} /> % full <span class="dim">(0 = off)</span></label>
          <label class="cbrow">Plan-limit alert at <input class="in num" type="number" min="0" max="100" bind:value={adv.usageAlertPct} /> % of the 5-hour window <span class="dim">(needs the status line installed)</span></label>
          <label class="cbrow">Cold-cache mark when a wake re-caches <input class="in num" type="number" min="0" max="2000" bind:value={adv.coldMinK} /> thousand tokens or more <span class="dim">(0 = off)</span></label>
          <label class="cbrow"><input type="checkbox" bind:checked={adv.coldCompact} /> Compact a parked session before its cache goes cold, when its chat is over <input class="in num" type="number" min="20" max="2000" bind:value={adv.coldCompactK} /> thousand tokens</label>
          <div class="tg-hint">Gander types <code>/compact</code> about 10 minutes before the cache expires. A compact drops detail from the chat. It works only on Windows, for sessions started from Gander in their own window.</div>
          <label class="cbrow">Suggest a rule after <input class="in num" type="number" min="2" max="50" bind:value={adv.lessonMinCount} /> repeats of the same error <span class="dim">(📈 Improvement panel; also needs 2+ sessions)</span></label>
          <label class="cbrow">Ollama address <input class="in grow" type="text" placeholder="http://127.0.0.1:11434 (default)" bind:value={adv.ollamaUrl} /></label>
          <label class="cbrow">LM Studio address <input class="in grow" type="text" placeholder="http://127.0.0.1:1234 (default)" bind:value={adv.lmstudioUrl} /></label>
          <div class="tg-hint">For the 🎮 GPU panel. Leave blank unless the runtime is on another port or machine.</div>
          <label class="cbrow">Also treat as games <input class="in grow" type="text" placeholder="e.g. MyGame.exe, OtherGame.exe" bind:value={adv.gameNames} /></label>
          <div class="tg-hint">While a game runs, Gander stops reading the graphics driver so it can't cause stutter. Unreal Engine games (Fortnite, Valorant…) and most big titles are recognised automatically — add any it misses here.</div>

          <div class="adv-group">Tiles</div>
          <label class="cbrow"><input type="checkbox" bind:checked={adv.autoRetire} /> Auto clock-out <span class="dim">— retire tiles on their own after the timers below</span></label>
          <label class="cbrow">Finished sub-agents <input class="in num" type="number" min="0" bind:value={adv.retireDoneSec} /> seconds</label>
          <label class="cbrow">Closed sessions <input class="in num" type="number" min="0" bind:value={adv.retireClosedSec} /> seconds</label>
          <label class="cbrow">Idle sessions <input class="in num" type="number" min="0" bind:value={adv.retireIdleSec} /> seconds</label>
          <label class="cbrow">Orphaned active tiles <input class="in num" type="number" min="0" bind:value={adv.retireStaleActiveSec} /> seconds</label>

          <div class="adv-group">Queue test gate</div>
          <input class="in" placeholder="auto-detect (npm test / node --test)" bind:value={adv.testCmd} title="global test command the queue runs before marking a task done" />
          {#if advTestRows.length}
            <div class="adv-head"><span>project</span><span>command</span><span></span></div>
            {#each advTestRows as r, i}
              <div class="adv-row">
                <input class="in" placeholder="project name or path" bind:value={r.project} />
                <input class="in" placeholder="pytest -q" bind:value={r.cmd} />
                <button class="mini" title="remove" onclick={() => advDelTest(i)}>✕</button>
              </div>
            {/each}
          {/if}
          <div class="tg-btns"><button class="mini" onclick={advAddTest}>+ per-project override</button></div>

          <div class="adv-group">Integrations</div>
          <label class="cbrow"><input type="checkbox" bind:checked={adv.codex} /> Show Codex sessions</label>
          <div class="amb-fields">
            <input class="in grow" type="password" autocomplete="off" placeholder={advTgTok.set && !advClear.telegramReplyToken ? 'set ····' + advTgTok.hint + ' — leave blank to keep' : 'Telegram reply bot token'} bind:value={advTgTokIn} />
            {#if advTgTok.set && !advClear.telegramReplyToken}<button class="mini" onclick={() => (advClear.telegramReplyToken = true)}>clear</button>{/if}
          </div>
          {#if advClear.telegramReplyToken}<div class="tg-status">Telegram token will be cleared on Save</div>{/if}
          <div class="amb-fields">
            <input class="in grow" type="password" autocomplete="off" placeholder={advLic.set && !advClear.license ? 'set ····' + advLic.hint + ' — leave blank to keep' : 'Licence key'} bind:value={advLicIn} />
            {#if advLic.set && !advClear.license}<button class="mini" onclick={() => (advClear.license = true)}>clear</button>{/if}
          </div>
          {#if advClear.license}<div class="tg-status">Licence key will be cleared on Save</div>{/if}

          <div class="adv-group">🌙 Quiet hours</div>
          <label class="cbrow"><input type="checkbox" bind:checked={quiet.enabled} /> Hold alerts from <input class="in num wide-num" type="time" bind:value={quiet.start} /> to <input class="in num wide-num" type="time" bind:value={quiet.end} /></label>
          <div class="tg-hint">Telegram, Slack, desktop pop-ups and the ambient light stay quiet in that window (it can run past midnight). Everything still lands in the 🔔 rail, and the "while you were away" card sums it up when you're back. Always let these through:</div>
          <div class="quietkinds">{#each QUIET_KINDS as [k, label] (k)}<label class="cbrow"><input type="checkbox" checked={quiet.critical.includes(k)} onchange={() => toggleCritical(k)} /> {label}</label>{/each}</div>

          <div class="adv-group">🤫 Wait for a quiet moment</div>
          <label class="cbrow"><input type="checkbox" bind:checked={adv.lullEnabled} /> Hold low-priority alerts while I'm typing prompts</label>
          <label class="cbrow">Send them after <input class="in num" type="number" min="15" max="600" bind:value={adv.lullSeconds} /> seconds with no new prompt</label>
          <label class="cbrow">Never hold one longer than <input class="in num" type="number" min="1" max="60" bind:value={adv.lullMaxMinutes} /> minutes</label>
          <div class="tg-hint">Low priority: a session finished, went idle, context or plan nearly full. Held ones arrive together as one pop-up. Questions, permissions, held commands, runaway cost, errors and same-file edits always arrive at once.{#if adv.lullHeld} Holding {adv.lullHeld} now.{/if}</div>

          <div class="adv-group">🩺 Dr. Goose's checkup</div>
          <label class="cbrow">Pop up with a checkup <select class="in" bind:value={adv.checkupEvery}><option value="daily">once a day</option><option value="weekly">once a week</option><option value="off">only when I ask</option></select></label>
          <div class="tg-hint">Checks Gander, Claude's memory folders and your CLAUDE.md. Open it any time from the command palette (Ctrl+K) or the Health panel.</div>

          <div class="adv-group">🗣 Talk to Gander</div>
          <label class="cbrow">Model that works out where a message goes <select class="in" bind:value={adv.routerModel}><option value="haiku">Haiku (fast)</option><option value="sonnet">Sonnet (slower, sharper)</option></select></label>
          <label class="cbrow"><input type="checkbox" bind:checked={adv.routerTelegram} /> Telegram messages with no project, number or reply go through Talk to Gander</label>
          <div class="tg-hint">Runs on your Claude plan. You always see the plan and confirm before anything is sent.</div>

          <div class="adv-group">Remote access</div>
          <label class="cbrow"><input type="checkbox" bind:checked={adv.allowRemote} /> Allow remote</label>
          <div class="tg-hint adv-danger">binds to all interfaces — set an access token first</div>
          <div class="amb-fields">
            <input class="in grow" type="password" autocomplete="off" placeholder={advAcc.set && !advClear.accessToken ? 'set ····' + advAcc.hint + ' — leave blank to keep' : 'Access token'} bind:value={advAccIn} />
            {#if advAcc.set && !advClear.accessToken}<button class="mini" onclick={() => (advClear.accessToken = true)}>clear</button>{/if}
          </div>
          {#if advClear.accessToken}<div class="tg-status">Access token will be cleared on Save</div>{/if}

          <div class="adv-group">📱 Phone console</div>
          <div class="tg-hint">A thumb-sized page: every session with how long it has been idle and a <b>Nudge</b> button, permission prompts with Allow / Deny, held branches, and a reply box for a session that stopped on a question. Open it here to try it, or on a phone using one of the addresses below.</div>
          <div class="tg-btns"><button class="select" onclick={() => window.open('/phone.html', '_blank', 'noopener')}>Open phone console</button></div>
          <label class="cbrow"><input type="checkbox" bind:checked={advPhoneTunnel} /> Reachable through the 🔌 connector tunnel (phone page only; needs the access token)</label>
          {#if advPhoneTunnel}
            {#if !advPhone.tokenSet}
              <div class="tg-hint adv-danger">Set an <b>access token</b> above and restart the bridge first — the tunnel is the public internet, and the token is the only lock.</div>
            {:else if advPhone.tunnelUrl}
              <div class="amb-fields">
                <input class="in grow" type="text" readonly value={advPhone.tunnelUrl} />
                <button class="mini" onclick={() => copyPhoneLink(advPhone.tunnelUrl)}>copy link</button>
              </div>
              <div class="tg-hint">Save, then open the copied link (it carries the token) on the phone once and add it to the home screen. The address changes whenever the quick tunnel restarts; <b>Fixed address</b> in the connector block stops that. Only <code>/phone</code> and the handful of calls it makes pass through — the dashboard, hooks and config stay local.</div>
            {:else}
              <div class="tg-hint">The connector tunnel is not running: switch on <b>🔌 Claude connector → Connect to claude.ai</b> below, then come back for the link.</div>
            {/if}
            {#if phoneLinkStatus}<div class="tg-status">{phoneLinkStatus}</div>{/if}
          {/if}
          {#if !advPhone.remote}
            <div class="tg-hint adv-danger">Remote access is off, so only this machine can reach it. Tick <b>Allow remote</b> above (set an access token first) and restart the bridge.</div>
          {:else if !advPhone.tokenSet}
            <div class="tg-hint adv-danger">Remote access is on with <b>no access token</b> — anyone on this network can drive the bridge. Set one above.</div>
          {:else if advPhone.urls.length}
            <div class="tg-hint">Open one of these on the phone, adding <code>?token=…</code> once. The bridge then sets a cookie and you can bookmark it.</div>
            {#each advPhone.urls as u}
              <div class="amb-fields">
                <input class="in grow" type="text" readonly value={u} />
                <button class="mini" onclick={() => copyPhone(u)}>{phoneCopied === u ? 'copied' : 'copy'}</button>
                <button class="mini" onclick={() => copyPhoneLink(u)}>+ token</button>
              </div>
            {/each}
            {#if phoneLinkStatus && !advPhoneTunnel}<div class="tg-status">{phoneLinkStatus}</div>{/if}
          {:else}
            <div class="tg-hint">No LAN address found — the machine may be on VPN only. Tailscale works well here; see <b>docs/REMOTE.md</b>.</div>
          {/if}

          <label class="cbrow">Fleet poll interval <input class="in num wide-num" type="number" min="0" step="100" bind:value={adv.fleetIntervalMs} /> ms</label>

          <div class="tg-btns"><button class="select" onclick={saveAdvanced} disabled={advRestarting}>Save</button></div>
          {#if advStatus}<div class="tg-status">{advStatus}</div>{/if}
          {#if advRestart}
            <div class="adv-restart">
              <span>Takes effect after a bridge restart</span>
              <button class="mini" onclick={restartBridge} disabled={advRestarting}>{advRestarting ? 'restarting…' : 'Restart bridge now'}</button>
            </div>
          {/if}
          <div class="adv-group">🔁 Keep the bridge running</div>
          <label class="cbrow"><input type="checkbox" checked={autoOn} onchange={toggleAutostart} disabled={autoBusy} /> Start the bridge at logon and bring it back if it stops (a small keeper checks every minute)</label>
          <div class="tg-hint">{autoMsg}</div>
          <div class="tg-hint">Remote access, the access token and the licence key need a bridge restart; everything else applies immediately. Secrets are stored in <code>bridge/aoc-config.json</code> and never shown back — only their last 4 characters.</div>
        </div>
      {/if}
    </div>
    </div>
    {/if}

    {#if scope === 'project'}
    <div class="picker">
      <div class="lbl">Project</div>
      <select class="select wide" value={cwd} onchange={onProjectChange}>
        <option value="">choose a project…</option>
        {#each projects as p (p.path)}<option value={p.path}>{p.name}</option>{/each}
      </select>
    </div>

    <div class="body">
      {#if !cwd}
        <div class="empty">Select a project above to view its settings.</div>
      {:else if loading}
        <div class="empty">Loading…</div>
      {:else if !cfg}
        <div class="empty">Could not read config for this project.</div>
      {:else}

        <!-- ── Hooks ── -->
        <div class="section">
          <div class="sec-hd">Hooks</div>
          {#if cfg.hooks.length === 0}
            <div class="empty-sm">No hooks defined in .claude/settings.json{cfg.hasSettings ? '' : ' (file not found)'}.</div>
          {:else}
            {#each cfg.hooks as h (h.event)}
              <div class="row-item">
                <div class="row-main">
                  <span class="tag">{h.event}</span>
                  <span class="count">{h.count} group{h.count !== 1 ? 's' : ''}</span>
                  <button class="del" onclick={() => delHook(h.event)} aria-label="Delete hook {h.event}">✕</button>
                </div>
                {#if h.commands.length}
                  <div class="cmds">
                    {#each h.commands as cmd (cmd)}
                      <div class="cmd mono">{cmd}</div>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          {/if}
        </div>

        <!-- ── MCP Servers ── -->
        <div class="section">
          <div class="sec-hd">MCP Servers</div>
          {#if cfg.mcp.length === 0}
            <div class="empty-sm">No MCP servers defined in .mcp.json{cfg.hasMcp ? '' : ' (file not found)'}.</div>
          {:else}
            {#each cfg.mcp as srv (srv.name)}
              <div class="row-item">
                <div class="row-main">
                  <span class="tag">{srv.name}</span>
                  <button class="del" onclick={() => delMcp(srv.name)} aria-label="Remove MCP server {srv.name}">✕</button>
                </div>
                <div class="srv-detail">
                  <span class="mono cmd-sm">{srv.command}{srv.args.length ? ' ' + srv.args.join(' ') : ''}</span>
                  {#if srv.envKeys.length}
                    <div class="chips">
                      {#each srv.envKeys as k (k)}<span class="chip">{k}</span>{/each}
                    </div>
                  {/if}
                </div>
              </div>
            {/each}
          {/if}
          <div class="mcp-add">
            <select class="in" onchange={applyPreset}>
              <option value="">＋ add from a preset…</option>
              {#each MCP_PRESETS as p, i (p.name)}<option value={i}>{p.label}</option>{/each}
            </select>
            <input class="in" placeholder="name (e.g. supabase)" bind:value={mcpNew.name} />
            <input class="in" placeholder="command (e.g. npx)" bind:value={mcpNew.command} />
            <input class="in" placeholder="args (e.g. -y @supabase/mcp-server-supabase@latest)" bind:value={mcpNew.args} />
            <input class="in" placeholder="env (optional, KEY=value, KEY2=value)" bind:value={mcpEnv} />
            {#if mcpNote}<div class="tg-hint">💡 {mcpNote}</div>{/if}
            <button class="select" onclick={addMcp} disabled={!mcpNew.name.trim() || !mcpNew.command.trim()}>+ Add MCP server</button>
          </div>
        </div>

        <!-- ── Raw settings.json ── -->
        {#if cfg.hasSettings}
          <div class="section">
            <button class="collapser" onclick={() => (rawOpen = !rawOpen)}>
              <span class="caret">{rawOpen ? '▾' : '▸'}</span> Raw settings.json
            </button>
            {#if rawOpen}
              <pre class="raw mono">{cfg.settingsRaw}</pre>
            {/if}
          </div>
        {/if}

      {/if}
    </div>
    {/if}

    {#if status}
      <div class="statusbar">{status}</div>
    {/if}
  </aside>
{/if}

<style>
  .drawer { --drawer-w: 400px; }   /* shell (.ov/.drawer/.hd/.x) is shared in app.css — right-anchored like the others */
  .picker { padding: 10px 14px; border-bottom: 0.5px solid var(--color-border-tertiary); display: flex; flex-direction: column; gap: 5px; }
  .lbl { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); }
  .wide { width: 100%; }
  .body { flex: 1 1 auto; overflow: auto; padding: 4px 0; }
  /* app-settings sections scroll within the drawer (min-height:0 lets a flex child overflow) */
  .appscroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-bottom: 12px; }
  .empty { padding: 20px 16px; font-size: 12px; color: var(--color-text-tertiary); }
  .empty-sm { padding: 6px 0; font-size: 11px; color: var(--color-text-tertiary); }
  .section { padding: 10px 14px; border-bottom: 0.5px solid var(--color-border-tertiary); }
  .sec-hd { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); margin-bottom: 6px; }
  .row-item { display: flex; flex-direction: column; gap: 3px; margin-bottom: 8px; }
  .row-item:last-child { margin-bottom: 0; }
  .row-main { display: flex; align-items: center; gap: 7px; }
  .tag { font-size: 11px; font-weight: 500; color: var(--color-text-primary); flex: 1 1 auto; }
  .count { font-size: 10px; color: var(--color-text-tertiary); }
  .del { font-size: 10px; padding: 1px 6px; border-radius: 6px; cursor: pointer; border: 0.5px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-secondary); flex-shrink: 0; }
  .del:hover { color: #EF4444; border-color: #EF4444; }
  .cmds { display: flex; flex-direction: column; gap: 2px; padding-left: 4px; }
  .cmd { font-size: 10px; color: var(--color-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .srv-detail { display: flex; flex-direction: column; gap: 3px; padding-left: 4px; }
  .cmd-sm { font-size: 10px; color: var(--color-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .chips { display: flex; flex-wrap: wrap; gap: 3px; }
  .chip { font-size: 9px; padding: 1px 6px; border-radius: 99px; border: 0.5px solid var(--color-border-tertiary); background: var(--color-background-secondary); color: var(--color-text-tertiary); }
  .mono { font-family: var(--font-mono); }
  .collapser { display: flex; align-items: center; gap: 7px; width: 100%; background: none; border: none; cursor: pointer;
    font-size: 12.5px; font-weight: 600; color: var(--color-text-primary); padding: 4px 2px; text-align: left; border-radius: 6px; }
  .collapser:hover { background: var(--color-background-secondary); }
  .caret { color: var(--accent, #6366F1); font-size: 11px; width: 12px; flex-shrink: 0; }
  .raw { margin-top: 8px; font-size: 10px; color: var(--color-text-secondary); background: var(--color-background-secondary); border: 0.5px solid var(--color-border-tertiary); border-radius: var(--border-radius-md); padding: 8px 10px; overflow: auto; max-height: 300px; white-space: pre; }
  .statusbar { border-top: 0.5px solid var(--color-border-tertiary); padding: 8px 14px; font-size: 11px; color: var(--color-text-secondary); background: var(--color-background-secondary); }
  .tg { padding: 8px 14px; border-bottom: 0.5px solid var(--color-border-tertiary); }
  .tg-state { font-size: 10px; color: var(--color-text-tertiary); }
  .tg-form, .mcp-add { display: flex; flex-direction: column; gap: 5px; margin-top: 7px; }
  .mcp-add { margin-top: 9px; padding-top: 8px; border-top: 0.5px dashed var(--color-border-tertiary); }
  .in { font-size: 11px; padding: 5px 7px; border-radius: var(--border-radius-md); border: 0.5px solid var(--color-border-tertiary);
    background: var(--color-background-secondary); color: var(--color-text-primary); box-sizing: border-box; width: 100%; }
  .tg-btns { display: flex; gap: 6px; }
  .quietkinds { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 10px; }
  .tg-status { font-size: 11px; color: var(--color-text-secondary); }
  .tg-hint { font-size: 10px; color: var(--color-text-tertiary); line-height: 1.4; }
  .tg-warn { color: #EF4444; }
  .tg-inbox { margin-top: 6px; border: 0.5px solid var(--color-border-tertiary); border-radius: 6px; padding: 6px 8px; display: flex; flex-direction: column; gap: 3px; }
  .tg-inbox-h { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); }
  .tg-row { display: grid; grid-template-columns: 70px 1fr 1fr; gap: 8px; font-size: 10.5px; align-items: baseline; }
  .tg-when { color: var(--color-text-tertiary); white-space: nowrap; }
  .tg-text { color: var(--color-text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tg-out { color: var(--color-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cbrow { display: flex; align-items: center; gap: 7px; font-size: 11px; color: var(--color-text-secondary); cursor: pointer; }
  .in.num { width: 56px; flex: 0 0 auto; text-align: center; }

  /* Ambient alerts — per-scenario rows + live preview swatches (the visual legend) */
  .amb-list { display: flex; flex-direction: column; gap: 9px; margin: 8px 0 4px; }
  .amb-row { display: flex; flex-direction: column; gap: 5px; padding: 8px 9px; border: 0.5px solid var(--color-border-tertiary); border-radius: 8px; background: var(--color-background-secondary); }
  .amb-top { display: flex; align-items: center; gap: 9px; }
  .amb-label { font-size: 12px; font-weight: 600; flex: 1 1 auto; min-width: 0; }
  .amb-mean { font-size: 10px; font-weight: 400; color: var(--color-text-tertiary); }
  .amb-fields { display: flex; gap: 6px; }
  .pr-head, .pr-row { display: grid; grid-template-columns: 1.6fr 1fr 1fr 1.2fr auto; gap: 6px; align-items: center; }
  .pr-head { font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-tertiary); margin-top: 4px; }
  .pr-row .in { min-width: 0; }
  .pr-warn { margin-left: 8px; font-size: 10px; color: #B45309; background: #F59E0B1f; border: 0.5px solid #F59E0B66; border-radius: 99px; padding: 1px 7px; }
  .in.clr { width: 84px; flex: 0 0 auto; }
  .in.eff { width: 104px; flex: 0 0 auto; }
  .in.grow { flex: 1 1 auto; min-width: 0; }
  .mini { font-size: 10px; padding: 2px 8px; border-radius: 5px; cursor: pointer; flex: 0 0 auto;
    border: 0.5px solid var(--color-border-secondary); background: var(--color-background-primary); color: var(--color-text-secondary); }
  .mini:hover { border-color: var(--accent, #6366F1); color: var(--color-text-primary); }
  .swatch { width: 16px; height: 16px; border-radius: 50%; flex: 0 0 auto; background: var(--c, #888); box-shadow: 0 0 7px var(--c, #888); }
  .eff-blink { animation: amb-blink 1s steps(1, end) infinite; }
  .eff-strobe { animation: amb-blink 0.24s steps(1, end) infinite; }
  .eff-pulse { animation: amb-pulse 1.7s ease-in-out infinite; }
  .eff-breathe { animation: amb-pulse 3.2s ease-in-out infinite; }
  .eff-rainbow { animation: amb-rainbow 2.2s linear infinite; background: #ff0040; box-shadow: 0 0 7px #ff0040; }
  @keyframes amb-blink { 0%, 50% { opacity: 1; } 51%, 100% { opacity: 0.1; } }
  @keyframes amb-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.22; } }
  @keyframes amb-rainbow { to { filter: hue-rotate(360deg); } }
  /* Claude CLI version line — sits under the claude-path field it describes */
  .cv-line { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--color-text-tertiary); padding: 2px 0; }
  .cv-ver { flex: 1 1 auto; min-width: 0; }
  .cv-line.cv-behind { color: var(--hm-warn, #f59e0b); background: color-mix(in srgb, var(--hm-warn, #f59e0b) 13%, transparent);
    border: 0.5px solid color-mix(in srgb, var(--hm-warn, #f59e0b) 45%, transparent); border-radius: 8px; padding: 5px 8px; }
  .cv-line.cv-behind .cv-ver { font-weight: 600; }
  .cv-up { border-color: color-mix(in srgb, var(--hm-warn, #f59e0b) 60%, transparent); color: var(--color-text-primary); }
  .cv-up:hover { border-color: var(--hm-warn, #f59e0b); }
  .cv-line button:disabled { opacity: 0.5; cursor: default; }
  .cv-out { font-size: 10px; color: var(--color-text-tertiary); }
  .cv-out summary { cursor: pointer; }
  .cv-out .raw { margin-top: 4px; max-height: 180px; white-space: pre-wrap; }
  .cv-line.cv-ok { color: var(--hm-ok, #22c55e); }
  /* Advanced — grouped bridge knobs */
  .adv-group { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); margin-top: 8px; padding-top: 6px; border-top: 0.5px dashed var(--color-border-tertiary); }
  .adv-head, .adv-row { display: grid; grid-template-columns: 1fr 1.4fr auto; gap: 6px; align-items: center; }
  .adv-head { font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-tertiary); margin-top: 2px; }
  .adv-row .in { min-width: 0; }
  .in.num.wide-num { width: 76px; }
  .adv-danger { color: #EF4444; }
  .adv-restart { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; padding: 7px 9px; font-size: 11px; color: #B45309; background: #F59E0B1f; border: 0.5px solid #F59E0B66; border-radius: 8px; }
  .lifx-box { margin: 8px 0 4px; padding: 9px 10px; border: 0.5px solid #10B98155; border-radius: 8px; background: #10B9810f; display: flex; flex-direction: column; gap: 6px; }
</style>
