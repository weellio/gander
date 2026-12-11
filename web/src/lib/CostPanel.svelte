<script>
  // Token-usage & cost analytics panel. Self-contained: renders its own
  // "Usage" trigger button and a right-anchored drawer. Drop <CostPanel />
  // into the toolbar — no other wiring needed. GETs /api/usage on open.
  let { open = $bindable(false) } = $props();
  let _wasOpen = false;
  $effect(() => { if (open && !_wasOpen) openPanel(); _wasOpen = open; });
  let loading = $state(false);
  let data = $state(null);

  let forensics = $state(null);
  let codex = $state(null);       // OpenAI Codex sessions (CLI + Codex Desktop) — GET /api/codex
  let wake = $state(null);        // cost to wake each recent session — GET /api/wake
  let wakeAll = $state(false);
  let wakeNow = $state(Date.now());
  const wakeCost = (r) => (r.wakePct != null ? r.wakePct + '%' : '$' + (Number(r.wakeUSD) || 0).toFixed(2));
  const wakeState = (r) => (r.ttl !== '1h' || wakeNow >= r.coldAt ? 'cold' : 'warm ' + Math.max(1, Math.ceil((r.coldAt - wakeNow) / 60000)) + 'm');
  async function load() {
    loading = true;
    // spend forensics (deterministic): where tokens went + whether it shipped.
    // Fired in PARALLEL with usage — both are slow transcript/git passes, so
    // don't gate one behind the other.
    forensics = null;
    fetch('/api/forensics?days=14').then((r) => r.json()).then((f) => { if (!f.error) forensics = f; }).catch(() => {});
    wake = null; wakeNow = Date.now();
    fetch('/api/wake').then((r) => r.json()).then((w) => { if (w && !w.error) wake = w; }).catch(() => {});
    codex = null;
    fetch('/api/codex').then((r) => r.json()).then((c) => { if (c && !c.error) codex = c; }).catch(() => {});
    try {
      const r = await fetch('/api/usage');
      data = await r.json();
    } catch (_) {
      data = null;
    }
    loading = false;
  }
  function openPanel() {
    open = true;
    if (!data) load();
  }
  function closePanel() {
    open = false;
  }
  function onKey(e) {
    if (e.key === 'Escape') closePanel();
  }

  // --- formatters ---
  function money(n) {
    const v = Number(n) || 0;
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function rate(n) { return '$' + (Number(n) || 0).toFixed(2); }   // effective $ per million tokens
  function pct(x) { return Math.round((Number(x) || 0) * 100) + '%'; }
  function compact(n) {
    const v = Number(n) || 0;
    if (v >= 1e9) return (v / 1e9).toFixed(v >= 1e10 ? 0 : 1) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'K';
    return String(Math.round(v));
  }
  function shortDate(d) {
    // 'YYYY-MM-DD' -> 'M/D'
    const p = String(d || '').split('-');
    return p.length === 3 ? `${Number(p[1])}/${Number(p[2])}` : d;
  }
  function shortSession(id) {
    return String(id || '').slice(0, 8);
  }
  function trunc(str, n) { const t = String(str || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function ts(v) { return typeof v === 'number' ? v : (Date.parse(v) || 0); }

  // --- Codex ---
  const codexRecent = $derived(codex && codex.sessions ? [...codex.sessions].sort((a, b) => ts(b.lastAt) - ts(a.lastAt)).slice(0, 8) : []);
  // goals the Codex runtime parked for a reason (usage_limited / budget_limited / blocked …)
  const codexWarnGoals = $derived(codex && codex.goals ? codex.goals.filter((g) => g && !['completed', 'active'].includes(String(g.status || '').toLowerCase())) : []);
  const codexUnpriced = $derived(!!(codex && codex.totals && !Number(codex.totals.costToday) && Number(codex.totals.tokensToday) > 0));

  const maxDayCost = $derived(
    data && data.byDay && data.byDay.length
      ? Math.max(...data.byDay.map((d) => d.costUSD), 0.000001)
      : 1
  );
</script>

<svelte:window onkeydown={onKey} />

<!-- trigger provided by App's Manage menu (bind:open) -->

{#if open}
  <div class="ov" onclick={closePanel} role="presentation"></div>
  <aside class="drawer" role="dialog" aria-label="Token usage and cost">
    <div class="hd">
      <strong>Usage &amp; Cost</strong>
      <div class="hdr">
        <button class="select" onclick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        <button class="x" onclick={closePanel} aria-label="Close">✕</button>
      </div>
    </div>

    <div class="body">
      {#if !data && loading}
        <div class="muted">Loading usage…</div>
      {:else if !data}
        <div class="muted">No usage data.</div>
      {:else}
        <!-- Headline -->
        <div class="headline">
          <div class="big">{money(data.totals.costUSD)}</div>
          <div class="sub">{compact(data.totals.totalTokens)} tokens · {data.fileCount} sessions</div>
          <div class="meta">
            in {compact(data.totals.inputTokens)} · out {compact(data.totals.outputTokens)} ·
            cache-w {compact(data.totals.cacheWriteTokens)} · cache-r {compact(data.totals.cacheReadTokens)}
          </div>
        </div>

        <!-- 30-day chart -->
        <div class="section">
          <div class="lbl">Daily cost · last 30 days</div>
          <div class="chart">
            {#each data.byDay as d (d.date)}
              <div
                class="bar"
                style="height: {Math.max(2, (d.costUSD / maxDayCost) * 100)}%"
                title="{shortDate(d.date)} · {money(d.costUSD)} · {compact(d.tokens)} tok"
              ></div>
            {/each}
          </div>
          <div class="axis">
            <span>{shortDate(data.byDay[0] && data.byDay[0].date)}</span>
            <span>{shortDate(data.byDay[data.byDay.length - 1] && data.byDay[data.byDay.length - 1].date)}</span>
          </div>
        </div>

        <!-- Who used the 5-hour window: Claude Code here vs elsewhere (Duet, chat, other computers) -->
        {#if wake && wake.planShare}
          {@const ps = wake.planShare}
          <div class="section">
            <div class="lbl">Who used your 5-hour window <span class="muted">· {ps.pct}% used</span></div>
            <div class="shbar" role="img" aria-label="{ps.herePct} points by Claude Code here, {ps.elsewherePct} elsewhere, {ps.startPct} before Gander started counting">
              <span class="sh-before" style="width:{Math.min(100, ps.startPct)}%"></span>
              <span class="sh-here" style="width:{Math.min(100, ps.herePct)}%"></span>
              <span class="sh-else" style="width:{Math.min(100, ps.elsewherePct)}%"></span>
            </div>
            <div class="shkey">
              <span><i class="sh-here"></i>Claude Code on this computer: about {ps.herePct} points</span>
              <span><i class="sh-else"></i>Elsewhere: about {ps.elsewherePct} points (Claude Duet, claude.ai chat, other computers)</span>
              {#if ps.startPct}<span><i class="sh-before"></i>{ps.startPct} points before Gander started counting, at {new Date(ps.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>{/if}
            </div>
            {#if !ps.learned}<div class="muted">Still learning. Until then, a rise only counts as elsewhere when this computer spent nothing.</div>{/if}
          </div>
        {/if}

        <!-- Cost to wake -->
        {#if wake && wake.sessions && wake.sessions.length}
          <div class="section">
            <div class="lbl">Cost to wake <span class="muted">· {wake.planPriced ? 'share of your 5-hour window' : 'at API rates'}</span></div>
            <div class="muted">What the next prompt costs in each session. A warm session reads its chat from the cache. A cold one writes it all again.</div>
            <table>
              <thead><tr><th>Session</th><th class="num">Chat</th><th class="num">Cache</th><th class="num" title="What the next prompt costs once the cache is cold">Wake</th></tr></thead>
              <tbody>
                {#each (wakeAll ? wake.sessions : wake.sessions.slice(0, 6)) as r (r.sessionId)}
                  <tr>
                    <td class="name" title={r.sessionId}>{r.name || r.project}{#if r.open}<span class="psub">open · {r.state}</span>{/if}</td>
                    <td class="num mono">{compact(r.ctxTokens)}</td>
                    <td class="num mono">{wakeState(r) === 'cold' ? '🧊 cold' : '🔥 ' + wakeState(r).slice(5)}</td>
                    <td class="num mono">{wakeCost(r)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
            {#if wake.sessions.length > 6}<button class="linkbtn" onclick={() => (wakeAll = !wakeAll)}>{wakeAll ? 'Show fewer' : 'Show all ' + wake.sessions.length}</button>{/if}
            {#if wake.week && wake.week.count}
              <div class="muted">Last 7 days: <b>{wake.week.count}</b> prompt{wake.week.count === 1 ? '' : 's'} went to a cold session and re-cached {compact(wake.week.tokens)} tokens, about {wake.week.pct != null ? wake.week.pct + '% of a 5-hour window' : money(wake.week.costUSD)}.</div>
            {/if}
          </div>
        {/if}

        <!-- Per project -->
        <div class="section">
          <div class="lbl">By project</div>
          <table>
            <thead>
              <tr><th>Project</th><th class="num">Tokens</th><th class="num" title="Effective $ per million tokens — why two projects with different token counts can cost the same">$/M</th><th class="num">Cost</th></tr>
            </thead>
            <tbody>
              {#each data.byProject as p (p.path)}
                <tr>
                  <td class="name" title={p.path}>{p.project}{#if p.cacheHit != null}<span class="psub" title="Share of input-side tokens served from cache — high = cheap tokens">♻ {pct(p.cacheHit)} cache</span>{/if}</td>
                  <td class="num mono">{compact(p.tokens)}</td>
                  <td class="num mono" title="Effective $ per million tokens">{rate(p.effRate)}</td>
                  <td class="num mono">{money(p.costUSD)}</td>
                </tr>
              {/each}
              {#if !data.byProject.length}<tr><td colspan="4" class="muted">No projects.</td></tr>{/if}
            </tbody>
          </table>
        </div>

        <!-- Per model -->
        <div class="section">
          <div class="lbl">By model</div>
          <table>
            <tbody>
              {#each data.byModel as m (m.model)}
                <tr>
                  <td class="name mono" title={m.model}>{m.model}</td>
                  <td class="num mono">{compact(m.tokens)}</td>
                  <td class="num mono">{money(m.costUSD)}</td>
                </tr>
              {/each}
              {#if !data.byModel.length}<tr><td colspan="3" class="muted">No models.</td></tr>{/if}
            </tbody>
          </table>
        </div>

        <!-- Top sessions -->
        <div class="section">
          <div class="lbl">Top sessions</div>
          <table>
            <tbody>
              {#each data.topSessions as s (s.sessionId)}
                <tr>
                  <td class="name">
                    <span class="mono" title={s.sessionId}>{shortSession(s.sessionId)}</span>
                    <span class="dim"> · {s.project}</span>
                  </td>
                  <td class="num mono">{compact(s.tokens)}</td>
                  <td class="num mono">{money(s.costUSD)}</td>
                </tr>
              {/each}
              {#if !data.topSessions.length}<tr><td colspan="3" class="muted">No sessions.</td></tr>{/if}
            </tbody>
          </table>
        </div>

        <!-- Spend forensics -->
        {#if forensics}
          <div class="section">
            <div class="lbl">🔎 Spend forensics <span class="fdim">· last {forensics.days}d · where it went, and whether it shipped</span></div>

            {#if forensics.productivity.shippedPct != null}
              <div class="frow"><span class="fk">Shipped vs. exploratory</span><span class="fv mono">{forensics.productivity.shippedPct}% shipped</span></div>
              <div class="bar" title="{money(forensics.productivity.productiveCost)} landed a commit · {money(forensics.productivity.abandonedCost)} did not">
                <div class="bar-ship" style="width:{forensics.productivity.shippedPct}%"></div>
              </div>
              <div class="fsub">{money(forensics.productivity.productiveCost)} landed a commit within ~90 min · {money(forensics.productivity.abandonedCost)} was exploration or abandoned ({forensics.productivity.abandoned} sessions)</div>
              {#if forensics.productivity.abandonedTop?.length}
                <div class="fsub2">Priciest exploratory: {forensics.productivity.abandonedTop.slice(0, 3).map((a) => `${a.project} ${money(a.costUSD)}`).join(' · ')}</div>
              {/if}
            {/if}

            {#if forensics.taskTypes?.byType?.length}
              <div class="fhead">Spend by activity <span class="fdim">· what the tokens did</span></div>
              {#each forensics.taskTypes.byType as t (t.type)}
                <div class="frow"><span class="fk">{t.type} <span class="dim">· {t.label}</span></span><span class="fv mono">{money(t.costUSD)} <span class="dim">{t.pct}%</span></span></div>
              {/each}
            {/if}

            {#if forensics.waste.editQuality?.oneShotRate != null}
              <div class="fhead">Edit quality <span class="fdim">· did edits land first try?</span></div>
              <div class="frow"><span class="fk">One-shot rate</span><span class="fv mono">{forensics.waste.editQuality.oneShotRate}%</span></div>
              <div class="fsub">{forensics.waste.editQuality.oneShot} of {forensics.waste.editQuality.editedFiles} edited files stuck first try · {forensics.waste.editQuality.reworked} needed rework{#if forensics.waste.editQuality.costPerEdit} · {money(forensics.waste.editQuality.costPerEdit)}/edit avg{/if}</div>
              {#if forensics.waste.editQuality.reworkedTop?.length}
                <div class="fsub2">Most reworked: {forensics.waste.editQuality.reworkedTop.slice(0, 3).map((r) => `${r.file.split(/[\\/]/).pop()} ×${r.edits}`).join(' · ')}</div>
              {/if}
            {/if}

            {#if forensics.waste.reReads?.length}
              <div class="fhead">Re-read churn <span class="fdim">· same file read ≥3× in one session</span></div>
              {#each forensics.waste.reReads.slice(0, 5) as r (r.session + r.file)}
                <div class="frow"><span class="fk mono" title={r.file}>{r.file.split(/[\\/]/).pop()}<span class="dim"> · {r.project}</span></span><span class="fv mono warn">×{r.reads}</span></div>
              {/each}
              {#if forensics.waste.reReadTotal > 5}<div class="fsub2">+{forensics.waste.reReadTotal - 5} more re-read hotspots</div>{/if}
            {/if}

            {#if forensics.waste.deadMcp?.length}
              <div class="fhead">Unused MCP servers <span class="fdim">· declared, never called — context you pay for every turn</span></div>
              <div class="fchips">{#each forensics.waste.deadMcp as m (m)}<span class="fchip">{m}</span>{/each}</div>
            {/if}
          </div>
        {/if}

        <div class="genat">updated {data.generatedAt}</div>
      {/if}

      <!-- OpenAI Codex sessions (CLI + Codex Desktop) — read from $CODEX_HOME by the bridge -->
      {#if codex}
        <div class="section">
          <div class="lbl">Codex <span class="fdim">· OpenAI Codex CLI + Desktop{#if codex.queued} · {codex.queued} queued{/if}</span></div>
          {#if !codex.sessions || !codex.sessions.length}
            <div class="muted">No Codex sessions found (looks for $CODEX_HOME/sessions)</div>
          {:else}
            <div class="ctot">
              <span class="mono"><b>{codex.totals.today}</b> sessions today · <b>{compact(codex.totals.tokensToday)}</b> tokens today · <b>{money(codex.totals.costToday)}</b> today</span>
              <span class="dim mono">{codex.totals.sessions} total · {compact(codex.totals.tokens)} tok · {money(codex.totals.costUSD)}</span>
            </div>
            {#if codexUnpriced}
              <div class="fsub warntxt">Unpriced — add a <code>pricing</code> entry for gpt-6 in aoc-config.json to price this.</div>
            {/if}

            {#each codexWarnGoals as g, i (g.thread_id || i)}
              <div class="gwarn" title={g.thread_id || ''}>
                <span class="gst">{g.status}</span>
                <span class="gobj">{trunc(g.objective, 70) || g.thread_id}</span>
                {#if g.token_budget}<span class="mono dim" title="tokens used / budget">{compact(g.tokens_used)}/{compact(g.token_budget)}</span>{/if}
              </div>
            {/each}

            {#if codex.byProject && codex.byProject.length}
              <div class="fhead">By project</div>
              <table>
                <thead><tr><th>Project</th><th class="num">Sessions</th><th class="num">Tokens</th><th class="num">Cost</th></tr></thead>
                <tbody>
                  {#each codex.byProject as p (p.project)}
                    <tr>
                      <td class="name" title={p.project}>{p.project}</td>
                      <td class="num mono">{p.sessions}</td>
                      <td class="num mono">{compact(p.tokens)}</td>
                      <td class="num mono">{money(p.costUSD)}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}

            <div class="fhead">Recent sessions <span class="fdim">· last {codexRecent.length}</span></div>
            <table>
              <tbody>
                {#each codexRecent as s (s.id)}
                  <tr>
                    <td class="name" title={(s.title || s.id) + (s.model ? ' · ' + s.model : '') + (s.originator ? ' · ' + s.originator : '')}>
                      <span class="live" class:on={s.live} title={s.live ? 'live' : 'ended'}></span>{s.project || '—'}
                      <span class="psub">{trunc(s.title, 60) || shortSession(s.id)}</span>
                    </td>
                    <td class="num mono" title="turns">{s.turns ?? 0}↻</td>
                    <td class="num mono" title="total tokens">{compact(s.tokens && s.tokens.total)}</td>
                    <td class="num mono">{money(s.costUSD)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
        </div>
      {/if}
    </div>
  </aside>
{/if}

<style>
  .drawer { --drawer-w: 420px; }   /* shell (.ov/.drawer/.hd/.x) is shared in app.css */
  .fdim { font-weight: 400; text-transform: none; letter-spacing: 0; color: var(--color-text-tertiary); font-size: 10px; }
  .frow { display: flex; align-items: baseline; gap: 8px; padding: 3px 0; font-size: 12px; }
  .fk { flex: 1 1 auto; min-width: 0; color: var(--color-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fv { flex-shrink: 0; color: var(--color-text-primary); font-weight: 600; }
  .fv.warn { color: #C9820A; }
  .bar { height: 8px; border-radius: 5px; background: color-mix(in srgb, #C9820A 22%, transparent); overflow: hidden; margin: 4px 0; }
  .bar-ship { height: 100%; background: #0f9e6e; border-radius: 5px; }
  .fsub { font-size: 10.5px; color: var(--color-text-tertiary); line-height: 1.5; margin-top: 2px; }
  .fsub2 { font-size: 10px; color: var(--color-text-tertiary); margin-top: 3px; }
  .fhead { font-size: 11px; font-weight: 600; color: var(--color-text-secondary); margin-top: 12px; margin-bottom: 2px; }
  .fchips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 4px; }
  .fchip { font-size: 10.5px; font-family: var(--font-mono); padding: 2px 8px; border-radius: 999px; color: #C9820A;
    background: color-mix(in srgb, #C9820A 12%, transparent); border: 0.5px solid color-mix(in srgb, #C9820A 30%, transparent); }
  .hdr { display: flex; align-items: center; gap: 8px; }
  .body { flex: 1 1 auto; overflow: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 16px; }
  .linkbtn { align-self: flex-start; background: none; border: 0; padding: 0; font-size: 11px; color: var(--accent, #6366F1); cursor: pointer; }
  .muted { font-size: 11px; color: var(--color-text-tertiary); padding: 6px 0; }
  .mono { font-family: var(--font-mono); }

  .headline { display: flex; flex-direction: column; gap: 3px; padding: 6px 0 2px; }
  .big { font-size: 34px; font-weight: 600; color: var(--color-text-primary); font-family: var(--font-mono); line-height: 1.1; }
  .sub { font-size: 12px; color: var(--color-text-secondary); }
  .meta { font-size: 10px; color: var(--color-text-tertiary); font-family: var(--font-mono); }

  .section { display: flex; flex-direction: column; gap: 6px; }
  .lbl { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); }

  .chart {
    display: flex; align-items: flex-end; gap: 2px; height: 80px;
    padding: 6px 8px; border: 0.5px solid var(--color-border-tertiary);
    border-radius: var(--border-radius-md); background: var(--color-background-secondary);
  }
  .bar { flex: 1 1 0; min-width: 2px; background: var(--accent, #6366F1); border-radius: 2px 2px 0 0; opacity: 0.85; }
  .bar:hover { opacity: 1; }
  .axis { display: flex; justify-content: space-between; font-size: 9px; color: var(--color-text-tertiary); font-family: var(--font-mono); }

  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th { text-align: left; font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--color-text-tertiary); font-weight: 500; padding: 2px 4px; border-bottom: 0.5px solid var(--color-border-tertiary); }
  td { padding: 4px 4px; border-bottom: 0.5px solid var(--color-border-tertiary); color: var(--color-text-primary); vertical-align: top; }
  td.name { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .psub { display: block; font-size: 9px; color: var(--color-text-tertiary); font-weight: 400; margin-top: 1px; }
  .num { text-align: right; white-space: nowrap; }
  .dim { color: var(--color-text-tertiary); }

  .genat { font-size: 9px; color: var(--color-text-tertiary); font-family: var(--font-mono); text-align: right; }

  /* Codex */
  .ctot { display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: var(--color-text-primary); }
  .ctot .dim { font-size: 10px; }
  .warntxt { color: #C9820A; }
  .warntxt code { font-family: var(--font-mono); }
  .gwarn { display: flex; align-items: baseline; gap: 6px; font-size: 11px; padding: 3px 7px; border-radius: 6px; margin-top: 3px;
    background: color-mix(in srgb, #C9820A 10%, transparent); border: 0.5px solid color-mix(in srgb, #C9820A 30%, transparent); }
  .gst { font-family: var(--font-mono); font-size: 9.5px; font-weight: 600; color: #C9820A; text-transform: uppercase; flex-shrink: 0; }
  .gobj { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-text-secondary); }
  .live { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--color-border-secondary); margin-right: 5px; vertical-align: middle; }
  .live.on { background: #14B8A6; box-shadow: 0 0 6px #14B8A6; }
  .shbar { display: flex; height: 10px; margin: 6px 0 4px; background: repeating-linear-gradient(90deg, var(--color-border, #333) 0 1px, transparent 1px 10%); border: 1px solid var(--color-border, #333); }
  .shbar span { display: block; height: 100%; }
  .sh-before { background: #6b7280; }
  .sh-here { background: #38bdf8; }
  .sh-else { background: #f59e0b; }
  .shkey { display: flex; flex-direction: column; gap: 2px; font-size: 11px; }
  .shkey i { display: inline-block; width: 8px; height: 8px; margin-right: 6px; vertical-align: middle; }
</style>
