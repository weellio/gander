<script>
  let { open = $bindable(false), onCheckup } = $props();
  let _w = false;
  $effect(() => { if (open && !_w) load(); _w = open; });

  let loading = $state(false);
  let data = $state(null);

  async function load() {
    loading = true;
    try {
      const r = await fetch('/api/health?setup=1');
      data = await r.json();
    } catch (_) {
      data = null;
    }
    loading = false;
  }

  function closePanel() { open = false; }
  function onKey(e) { if (e.key === 'Escape') closePanel(); }

  // Setup check: a clean install has hundreds of passing checks, and a wall of
  // ticks hides the one thing that is actually broken. Show the problems; keep
  // the rest one click away.
  let setupAll = $state(false);
  const setupGroups = $derived((data && data.setup && data.setup.groups) || []);
  const setupBad = $derived(
    setupGroups.flatMap((g) => (g.checks || [])
      .filter((c) => c.status === 'warn' || c.status === 'fail')
      .map((c) => ({ ...c, group: g.label })))
  );
  function icon(s) { return s === 'ok' ? '✓' : s === 'off' ? '·' : s === 'warn' ? '⚠' : '✗'; }

  function fmtUptime(ms) {
    if (ms == null || isNaN(ms)) return '—';
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${sec}s`;
    return `${sec}s`;
  }

  const EVENTS = [
    'SessionStart',
    'UserPromptSubmit',
    'PostToolUse',
    'PostToolUseFailure',
    'SubagentStart',
    'SubagentStop',
    'Stop',
    'SessionEnd',
    'Notification',
  ];
</script>

<svelte:window onkeydown={onKey} />

<!-- trigger provided by App's Manage menu (bind:open) -->

{#if open}
  <div class="ov" onclick={closePanel} role="presentation"></div>
  <aside class="drawer" role="dialog" aria-label="Gander health status">
    <div class="hd">
      <strong>Gander Health</strong>
      <div class="hdr">
        {#if onCheckup}<button class="select" onclick={onCheckup}>🩺 Dr. Goose</button>{/if}
        <button class="select" onclick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        <button class="x" onclick={closePanel} aria-label="Close">✕</button>
      </div>
    </div>

    <div class="body">
      {#if loading && !data}
        <div class="muted">Checking…</div>
      {:else if !data}
        <div class="muted">Could not reach bridge — is <code>node bridge/server.js</code> running?</div>
      {:else}
        <!-- ── Doctor: live connectivity checks ── -->
        {#if data.doctor?.length}
          <div class="section">
            <div class="lbl">Doctor — live checks</div>
            {#each data.doctor as c (c.id)}
              <div class="doc">
                <span class="docic {c.status}">{c.status === 'ok' ? '✓' : c.status === 'off' ? '·' : c.status === 'warn' ? '⚠' : '✗'}</span>
                <div class="docbody">
                  <span class="field">{c.label}</span>
                  <span class="docdet">{c.detail}</span>
                  {#if c.hint && c.status !== 'ok'}<div class="dochint">{c.hint}</div>{/if}
                </div>
              </div>
            {/each}
          </div>
        {/if}

        <!-- ── Setup check: the user's own Claude Code components ── -->
        {#if data.setup?.groups?.length}
          <div class="section">
            <div class="lbl">
              Your Claude Code setup —
              <span class="score" class:bad={data.setup.score?.pct < 100}>
                {data.setup.score?.passed}/{data.setup.score?.total} ok
              </span>
              {#if setupBad.length}
                <button class="linky" onclick={() => (setupAll = !setupAll)}>{setupAll ? 'problems only' : 'show all'}</button>
              {/if}
            </div>

            {#if !setupBad.length}
              <div class="doc">
                <span class="docic ok">✓</span>
                <div class="docbody"><span class="docdet">Agents, commands, skills, MCP servers and hook commands all check out.</span></div>
              </div>
            {/if}

            {#if setupBad.length && !setupAll}
              {#each setupBad as c (c.id)}
                <div class="doc">
                  <span class="docic {c.status}">{icon(c.status)}</span>
                  <div class="docbody">
                    <span class="field">{c.label}</span>
                    <span class="docdet">{c.detail}</span>
                    {#if c.hint}<div class="dochint">{c.hint}</div>{/if}
                  </div>
                </div>
              {/each}
            {/if}

            {#if setupAll}
              {#each setupGroups as g (g.id)}
                <div class="subgrp"><span class="docic {g.status}">{icon(g.status)}</span> {g.label}</div>
                {#each g.checks as c (c.id)}
                  <div class="doc indent">
                    <span class="docic {c.status}">{icon(c.status)}</span>
                    <div class="docbody">
                      <span class="field">{c.label}</span>
                      <span class="docdet">{c.detail}</span>
                      {#if c.hint && c.status !== 'ok'}<div class="dochint">{c.hint}</div>{/if}
                    </div>
                  </div>
                {/each}
              {/each}
            {/if}
          </div>
        {:else if data.setup?.error}
          <div class="section">
            <div class="lbl">Your Claude Code setup</div>
            <div class="doc"><span class="docic warn">⚠</span><div class="docbody"><span class="docdet">could not scan: {data.setup.error}</span></div></div>
          </div>
        {/if}

        <!-- ── Bridge ── -->
        <div class="section">
          <div class="lbl">Bridge</div>
          <div class="row">
            <span class="dot" class:green={true}></span>
            <span class="field">Bridge online</span>
          </div>
          <div class="kv">
            <div class="kv-row"><span class="k">Port</span><span class="v mono">{data.bridge?.port ?? '—'}</span></div>
            <div class="kv-row"><span class="k">Uptime</span><span class="v mono">{fmtUptime(data.bridge?.uptimeMs)}</span></div>
            <div class="kv-row"><span class="k">Events received</span><span class="v mono">{data.bridge?.eventsReceived ?? '—'}</span></div>
            <div class="kv-row"><span class="k">Sessions tracked</span><span class="v mono">{data.bridge?.sessions ?? '—'}</span></div>
            <div class="kv-row"><span class="k">Projects known</span><span class="v mono">{data.bridge?.projectsKnown ?? '—'}</span></div>
            <div class="kv-row"><span class="k">Version</span><span class="v mono">{data.bridge?.version ?? '—'}</span></div>
          </div>
        </div>

        <!-- ── Hooks ── -->
        <div class="section">
          <div class="lbl">Hooks</div>
          <div class="row">
            {#if data.hooks?.installed}
              <span class="dot green"></span>
              <span class="field">Hooks installed ✓</span>
            {:else}
              <span class="dot red"></span>
              <span class="field">Hooks not installed ✗</span>
            {/if}
          </div>

          <div class="checklist">
            {#each (data.hooks?.events ?? EVENTS.map((e) => ({ event: e, wired: false }))) as ev (ev.event)}
              <div class="check-row">
                <span class="check-dot" class:wired={ev.wired} class:missing={!ev.wired}>{ev.wired ? '✓' : '✗'}</span>
                <span class="check-label" class:dim={!ev.wired}>{ev.event}</span>
              </div>
            {/each}
          </div>

          {#if data.hooks?.settingsPath}
            <div class="path mono muted">{data.hooks.settingsPath}</div>
          {/if}

          {#if !data.hooks?.installed}
            <div class="hint">
              Run <code>node install.js</code> then <code>/hooks</code> (or restart) to wire Gander.
            </div>
          {/if}
        </div>

        <!-- ── Environment ── -->
        <div class="section">
          <div class="lbl">Environment</div>
          <div class="kv">
            <div class="kv-row"><span class="k">Node</span><span class="v mono">{data.env?.node ?? '—'}</span></div>
            <div class="kv-row"><span class="k">Platform</span><span class="v mono">{data.env?.platform ?? '—'}</span></div>
            <div class="kv-row">
              <span class="k">Plugin</span>
              <span class="v mono" class:green-text={data.plugin} class:dim={!data.plugin}>
                {data.plugin ? 'installed ✓' : 'not detected'}
              </span>
            </div>
          </div>
        </div>
      {/if}
    </div>
  </aside>
{/if}

<style>
  .drawer { --drawer-w: 360px; }   /* shell (.ov/.drawer/.hd/.x) is shared in app.css */
  .hdr { display: flex; align-items: center; gap: 8px; }
  .body { flex: 1 1 auto; overflow: auto; padding: 0; display: flex; flex-direction: column; }
  .muted { font-size: 11px; color: var(--color-text-tertiary); padding: 16px 14px; }
  .mono { font-family: var(--font-mono); }

  .section { padding: 12px 14px; border-bottom: 0.5px solid var(--color-border-tertiary); display: flex; flex-direction: column; gap: 8px; }
  .lbl { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); }

  .row { display: flex; align-items: center; gap: 7px; }
  .field { font-size: 12px; font-weight: 500; color: var(--color-text-primary); }

  .dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: #9CA3AF; }
  .dot.green { background: #10B981; }
  .dot.red { background: #EF4444; }

  .kv { display: flex; flex-direction: column; gap: 3px; }
  .kv-row { display: flex; align-items: baseline; gap: 6px; }
  .k { font-size: 10px; color: var(--color-text-tertiary); width: 120px; flex-shrink: 0; }
  .v { font-size: 11px; color: var(--color-text-primary); }
  .green-text { color: #10B981; }
  .dim { color: var(--color-text-tertiary); }

  .checklist { display: flex; flex-direction: column; gap: 3px; }
  .check-row { display: flex; align-items: center; gap: 7px; }
  .check-dot { font-size: 11px; font-family: var(--font-mono); width: 14px; flex-shrink: 0; }
  .check-dot.wired { color: #10B981; }
  .check-dot.missing { color: #9CA3AF; }
  .check-label { font-size: 11px; color: var(--color-text-primary); }
  .check-label.dim { color: var(--color-text-tertiary); }

  .path { font-size: 10px; color: var(--color-text-tertiary); word-break: break-all; }

  .doc { display: flex; gap: 8px; align-items: flex-start; }
  .docic { font-size: 11px; font-family: var(--font-mono); width: 14px; flex-shrink: 0; line-height: 1.5; }
  .docic.ok { color: #10B981; }
  .docic.warn { color: #F59E0B; }
  .docic.fail { color: #EF4444; }
  .docic.off { color: var(--color-text-tertiary); }
  .score { color: #10B981; font-weight: 600; text-transform: none; letter-spacing: 0; }
  .score.bad { color: #F59E0B; }
  .linky { background: none; border: 0; padding: 0 0 0 6px; cursor: pointer; font: inherit;
    color: var(--color-text-secondary); text-decoration: underline; text-transform: none; letter-spacing: 0; }
  .subgrp { display: flex; gap: 4px; align-items: center; margin: 8px 0 2px;
    font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); }
  .doc.indent { padding-left: 14px; }
  .docbody { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .docdet { font-size: 10.5px; color: var(--color-text-tertiary); word-break: break-word; }
  .dochint { font-size: 10px; color: var(--color-text-secondary); background: var(--color-background-secondary);
    border: 0.5px solid var(--color-border-tertiary); border-radius: 5px; padding: 4px 7px; margin-top: 3px; }

  .hint {
    font-size: 11px; color: var(--color-text-secondary);
    padding: 8px 10px; background: var(--color-background-secondary);
    border: 0.5px solid var(--color-border-tertiary); border-radius: var(--border-radius-md);
  }
  .hint code { font-family: var(--font-mono); font-size: 10px; }
</style>
