<script>
  // 🩺 Dr. Goose's checkup: now and then (daily by default) a goose in a
  // monocle pops up with what is healthy and what needs a look: Gander's own
  // checks, Claude's memory folders and CLAUDE.md. Two memory problems have a
  // one-click fix; the bridge backs the files up first.
  let { open = $bindable(false), onHealth } = $props();

  let data = $state(null);
  let shown = $state(false);
  let loading = $state(false);
  let busy = $state('');
  let note = $state('');
  let every = $state('daily');
  let showOk = $state(true);

  async function load() {
    loading = true;
    try { const j = await (await fetch('/api/checkup')).json(); if (j && !j.error) { data = j; every = j.every || every; } } catch (_) {}
    loading = false;
  }
  async function visit() {
    note = '';
    shown = true;
    await load();
    try { fetch('/api/checkup/seen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (_) {}
  }
  async function checkDue() {
    if (shown || document.hidden) return;
    try { const j = await (await fetch('/api/checkup/due')).json(); if (j) every = j.every || every; if (j && j.due) visit(); } catch (_) {}
  }

  // the first look waits a little so the floor loads first; then once an hour
  $effect(() => {
    const t0 = setTimeout(checkDue, 8000);
    const t = setInterval(checkDue, 60 * 60 * 1000);
    return () => { clearTimeout(t0); clearInterval(t); };
  });
  // opened on demand (command palette, Health panel)
  $effect(() => { if (open) { open = false; visit(); } });

  async function fix(group, c) {
    busy = group.folder + c.fix; note = '';
    try {
      const j = await (await fetch('/api/checkup/fix', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: group.folder, fix: c.fix }) })).json();
      if (j.error) note = 'Could not fix: ' + j.error;
      else {
        note = `Fixed ${j.fixed} in ${j.files ? j.files.length : 0} file${j.files && j.files.length === 1 ? '' : 's'}.` + (j.backupDir ? ' The old files are in ' + j.backupDir : '');
        if (j.checkup) data = j.checkup;
      }
    } catch (e) { note = 'Could not fix: ' + e.message; }
    busy = '';
  }
  async function setEvery(v) {
    every = v;
    try { await fetch('/api/app-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checkupEvery: v }) }); } catch (_) {}
  }

  const bad = $derived(data ? data.groups.flatMap((g) => g.checks.filter((c) => c.status === 'warn' || c.status === 'fail').map((c) => ({ c, g }))) : []);
  const good = $derived(data ? data.groups.flatMap((g) => g.checks.filter((c) => c.status === 'ok').map((c) => ({ c, g }))) : []);
  const verdict = $derived(!data ? 'Let me have a look…'
    : bad.some((x) => x.c.status === 'fail') ? 'Something needs you today.'
    : bad.length ? `Healthy, with ${bad.length} thing${bad.length === 1 ? '' : 's'} to look at.`
    : 'A clean bill of health!');
  function onKey(e) { if (e.key === 'Escape' && shown) shown = false; }
</script>

<svelte:window onkeydown={onKey} />

{#if shown}
  <div class="doc" role="dialog" aria-label="Dr. Goose's checkup">
    <div class="hd">
      <img class="goose" src="/art/doctor_goose.png" alt="Dr. Goose, a goose with a monocle and a stethoscope" width="96" height="122" />
      <div class="say">
        <div class="ttl">🩺 Dr. Goose's checkup</div>
        <div class="bubble">{verdict}</div>
        {#if data}
          <div class="sum"><span class="ok">✓ {data.summary.ok} healthy</span>{#if data.summary.warn}<span class="warn">⚠ {data.summary.warn} to look at</span>{/if}{#if data.summary.fail}<span class="fail">✗ {data.summary.fail} not working</span>{/if}</div>
        {/if}
      </div>
      <button class="x" onclick={() => (shown = false)} aria-label="Close the checkup">✕</button>
    </div>

    <div class="body">
      {#if loading && !data}<div class="dim">Listening to the heartbeat…</div>{/if}
      {#if bad.length}
        <div class="sec">To look at</div>
        {#each bad as { c, g } (g.title + c.id)}
          <div class="row {c.status}">
            <span class="ic" aria-hidden="true">{c.status === 'fail' ? '✗' : '⚠'}</span>
            <div class="txt">
              <div><b>{c.label}</b> <span class="grp">{g.title}</span></div>
              <div class="det">{c.detail}</div>
              {#if c.hint}<div class="hint">{c.hint}</div>{/if}
            </div>
            {#if c.fix && g.folder}
              <button class="fixb" disabled={!!busy} onclick={() => fix(g, c)}>{busy === g.folder + c.fix ? 'Fixing…' : c.fix === 'repair-garbled' ? 'Repair' : 'Fix links'}</button>
            {/if}
          </div>
        {/each}
      {/if}
      {#if note}<div class="note" role="status">{note}</div>{/if}
      {#if good.length}
        <button class="sec tog" onclick={() => (showOk = !showOk)} aria-expanded={showOk}>{showOk ? '▾' : '▸'} Healthy ({good.length})</button>
        {#if showOk}
          {#each good as { c, g } (g.title + c.id)}
            <div class="row okrow"><span class="ic" aria-hidden="true">✓</span><div class="txt oneline" title={c.detail}><b>{c.label}</b> <span class="det">· {c.detail}</span></div></div>
          {/each}
        {/if}
      {/if}
    </div>

    <div class="ft">
      <label class="every">Visits
        <select value={every} onchange={(e) => setEvery(e.currentTarget.value)}>
          <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="off">Only when I ask</option>
        </select>
      </label>
      <span class="sp"></span>
      <button class="mini" onclick={() => { shown = false; onHealth?.(); }}>Health panel</button>
      <button class="thanks" onclick={() => (shown = false)}>Thanks, Doc</button>
    </div>
  </div>
{/if}

<style>
  .doc { position: fixed; right: 16px; bottom: 16px; z-index: 120; width: min(420px, calc(100vw - 32px)); max-height: min(78vh, 680px);
    display: flex; flex-direction: column; background: var(--color-background-primary); color: var(--color-text-primary);
    border: 1px solid var(--color-border-secondary); border-top: 3px solid #2f9e74; box-shadow: 0 14px 40px rgba(0, 0, 0, 0.35);
    clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 14px 100%, 0 calc(100% - 14px)); animation: docfade 0.25s ease-out; }
  @media (prefers-reduced-motion: no-preference) { .doc { animation: dochop 0.5s cubic-bezier(.3,1.5,.5,1); } .goose { animation: docbob 3s ease-in-out infinite; } }
  @keyframes docfade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes dochop { 0% { opacity: 0; transform: translateY(40px); } 60% { opacity: 1; transform: translateY(-6px); } 100% { transform: none; } }
  @keyframes docbob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
  .hd { display: flex; gap: 10px; padding: 10px 12px 6px; align-items: flex-end; }
  .goose { width: 96px; height: 122px; flex: none; object-fit: contain; margin-bottom: -6px; filter: drop-shadow(0 3px 4px rgba(0, 0, 0, 0.3)); }
  .say { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; padding-bottom: 6px; }
  .ttl { font-size: 13px; font-weight: 700; letter-spacing: 0.02em; }
  .bubble { position: relative; font-size: 14px; font-weight: 600; padding: 7px 10px; background: var(--color-background-secondary);
    border: 1px solid var(--color-border-secondary); }
  .bubble::before { content: ''; position: absolute; left: -7px; bottom: 8px; border: 6px solid transparent; border-right-color: var(--color-border-secondary); border-left: 0; }
  .sum { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; font-weight: 600; }
  .ok, .okrow .ic { color: #2f9e74; }
  .warn, .row.warn .ic { color: #d98a1c; }
  .fail, .row.fail .ic { color: #d6453d; }
  .x { align-self: flex-start; background: none; border: 0; cursor: pointer; color: var(--color-text-tertiary); font-size: 15px; }
  .body { overflow-y: auto; padding: 4px 12px 8px; display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--color-border-tertiary, var(--color-border-secondary)); }
  .sec { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--color-text-secondary); margin-top: 8px; text-align: left; }
  .tog { background: none; border: 0; padding: 0; cursor: pointer; }
  .row { display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; font-size: 12px; line-height: 1.4; border-left: 3px solid transparent; }
  .row.warn { border-left-color: #d98a1c; background: color-mix(in srgb, #d98a1c 8%, transparent); }
  .row.fail { border-left-color: #d6453d; background: color-mix(in srgb, #d6453d 8%, transparent); }
  .okrow { padding: 3px 8px; }
  .ic { flex: none; width: 14px; font-weight: 700; }
  .txt { flex: 1; min-width: 0; }
  .grp { font-size: 10px; color: var(--color-text-tertiary); margin-left: 4px; }
  .det { color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .oneline { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hint { color: var(--color-text-primary); margin-top: 2px; }
  .fixb { flex: none; font-size: 11px; font-weight: 600; padding: 4px 10px; cursor: pointer; border: 1px solid #2f9e74; background: #2f9e74; color: #fff; }
  .fixb:disabled { opacity: 0.6; cursor: default; }
  .note { font-size: 12px; padding: 6px 8px; border-left: 3px solid #2f9e74; background: color-mix(in srgb, #2f9e74 10%, transparent); overflow-wrap: anywhere; }
  .dim { font-size: 12px; color: var(--color-text-tertiary); padding: 8px 0; }
  .ft { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-top: 1px solid var(--color-border-tertiary, var(--color-border-secondary)); font-size: 12px; }
  .every { display: flex; align-items: center; gap: 6px; color: var(--color-text-secondary); }
  .every select { font-size: 12px; background: var(--color-background-secondary); color: var(--color-text-primary); border: 1px solid var(--color-border-secondary); padding: 2px 4px; }
  .sp { flex: 1; }
  .mini { font-size: 11px; padding: 4px 10px; cursor: pointer; border: 1px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-secondary); }
  .thanks { font-size: 12px; font-weight: 700; padding: 5px 14px; cursor: pointer; border: 1px solid #2f9e74; background: #2f9e74; color: #fff; }
</style>
