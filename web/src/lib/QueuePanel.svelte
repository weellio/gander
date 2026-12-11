<script>
  // Task queue — dump goals per project; the bridge starts the next one when a
  // slot frees (never two in one project, never on top of a busy session).
  import MicButton from './MicButton.svelte';
  let { open = $bindable(false) } = $props();
  let q = $state({ enabled: true, maxSlots: 2, items: [] });
  let projects = $state([]);
  let cwd = $state('');
  let goal = $state('');
  let doneWhen = $state('');   // KC2: definition of done
  let candN = $state(1);        // KC3: competing candidates
  let flash = $state('');
  let tgOnDone = $state(false);
  let dispatchOn = $state(false);

  async function post(path, body) {
    try { return await (await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json(); }
    catch (_) { return null; }
  }
  async function load() {
    try { q = await (await fetch('/api/queue')).json(); } catch (_) {}
    try { dispatchOn = !!(await (await fetch('/api/dispatch-config')).json()).enabled; } catch (_) {}
  }
  async function loadProjects() {
    try {
      const d = await (await fetch('/api/projects')).json();
      projects = (d.projects || []).filter((p) => p.sources?.[0] !== 'global');
      if (!cwd && projects.length) {
        const saved = localStorage.getItem('aoc-project');
        const m = saved && projects.find((p) => p.name === saved);
        cwd = (m && m.path) || projects[0].path;
      }
    } catch (_) {}
  }
  $effect(() => {
    if (!open) return;
    load(); loadProjects();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  });

  function note(t) { flash = t; setTimeout(() => (flash = ''), 2200); }
  async function add() {
    if (!cwd || !goal.trim()) { note('⚠ pick a project and type a goal'); return; }
    const r = await post('/api/queue', { cwd, prompt: goal.trim(), doneWhen: doneWhen.trim() || undefined, candidates: candN > 1 ? candN : undefined });
    if (r && r.ok) { note(candN > 1 ? '✓ queued ' + candN + ' candidates' : '✓ queued #' + r.item.id); goal = ''; doneWhen = ''; candN = 1; load(); }
    else note('✗ ' + ((r && r.error) || 'failed'));
  }
  let diffs = $state({});
  async function showDiff(id) { try { const d = await (await fetch('/api/queue/diff?id=' + id)).json(); diffs = { ...diffs, [id]: d }; } catch (_) {} }
  function diffText(d) { return (d.log || '') + (d.stat ? '\n\n' + d.stat : '') + (d.patch ? '\n\n' + d.patch : '\n\n(no changes vs main)'); }
  async function act(id, action) {
    let note;
    if (action === 'request-changes') { note = window.prompt('What should change? (goes into the follow-up task, which starts from the kept branch)'); if (note === null) return; }
    const r = await post('/api/queue/action', { id, action, note });
    if (r && r.ok) load(); else note('✗ ' + ((r && r.error) || 'failed'));
  }
  async function saveCfg() {
    const r = await post('/api/queue-config', { enabled: q.enabled, maxSlots: Number(q.maxSlots) || 2, telegramOnDone: tgOnDone, worktrees: !!q.worktrees, testGate: !!q.testGate, review: !!q.review });
    if (r) { q.enabled = r.enabled; q.maxSlots = r.maxSlots; q.worktrees = !!r.worktrees; q.testGate = !!r.testGate; q.review = !!r.review; tgOnDone = !!r.telegramOnDone; note('✓ saved'); }
  }
  function age(ts) { if (!ts) return ''; const s = Math.max(0, Math.round((Date.now() - ts) / 1000)); if (s < 60) return s + 's'; if (s < 3600) return Math.round(s / 60) + 'm'; return Math.round(s / 3600) + 'h'; }
  const ICON = { queued: '⏳', running: '▶', gating: '🧪', review: '👀', done: '✅', failed: '⚠️', cancelled: '✕' };
  let counts = $derived.by(() => { const c = { queued: 0, running: 0 }; for (const it of q.items || []) if (c[it.status] !== undefined) c[it.status]++; return c; });
  function onGoalKey(e) { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(); } }
</script>

{#if open}
  <div class="ov" onclick={() => (open = false)} role="presentation"></div>
  <aside class="drawer" role="dialog" aria-label="Task queue">
    <div class="hd"><strong>📋 Task queue</strong>
      <span class="hdsub">{counts.running} running · {counts.queued} queued</span>
      <button class="x" onclick={() => (open = false)} aria-label="Close">✕</button>
    </div>

    <div class="body">
      <div class="explainer">
        <span class="ex-ic">ℹ️</span>
        <div>Runs goals as <b>separate, unattended sessions</b> — each auto-starts when a slot frees, so you can line up work and walk away. This is <b>not</b> tied to chatting with Claude in a window; add work here explicitly (below, the <b>＋ New task</b> button, or <code>/task</code> from Telegram / Slack).</div>
      </div>
      <div class="addbox">
        <div class="lblrow"><span class="lbl">Add a task</span><MicButton onappend={(t) => (goal = (goal ? goal.trim() + ' ' : '') + t)} /></div>
        <textarea rows="2" bind:value={goal} placeholder="what should Claude do? (Ctrl+Enter adds · 'then:' chains follow-up tasks)" onkeydown={onGoalKey}></textarea>
        <input class="in dod" bind:value={doneWhen} placeholder="✓ definition of done (optional) — what 'finished' means, so it stops when true" />
        <label class="candrow" title="Fan this goal into N parallel attempts in separate worktrees; each keeps its branch and runs the test gate, so you pick the winner. For hard goals.">⊘ candidates <input class="in num" type="number" min="1" max="6" bind:value={candN} /> {#if candN > 1}<span class="canddim">— {candN} isolated attempts, you pick the winner</span>{/if}</label>
        <div class="addrow">
          <select class="in" bind:value={cwd}>
            {#each projects as p (p.path)}<option value={p.path}>{p.name}</option>{/each}
          </select>
          <button class="go" onclick={add}>＋ Queue</button>
        </div>
        <div class="hint">{dispatchOn ? '⚡ Runs via Gander Dispatch — instant permission buttons, precise completion.' : 'Dispatch is OFF — tasks open terminal windows; completion is inferred from the session going idle. Turn on Settings → Gander Dispatch for the smoothest queue.'}</div>
      </div>

      <div class="cfgrow">
        <label class="cb"><input type="checkbox" bind:checked={q.enabled} onchange={saveCfg} /> Queue enabled</label>
        <label class="cb">slots <input class="in num" type="number" min="1" max="8" bind:value={q.maxSlots} onchange={saveCfg} /></label>
        <label class="cb"><input type="checkbox" bind:checked={tgOnDone} onchange={saveCfg} /> Telegram on done</label>
        <label class="cb" title="Each task runs in its own git worktree + branch, so several tasks can run in the SAME project in parallel without fighting over the tree. The bridge merges each task's branch back when its session finishes (conflicts keep the branch for manual merge). Non-repo projects fall back to the classic one-per-project rule."><input type="checkbox" bind:checked={q.worktrees} onchange={saveCfg} /> ⎇ Worktree isolation</label>
        <label class="cb" title="Before merging a worktree task's branch, run the project's tests INSIDE the worktree (auto-detected: npm test / node --test; override with testCmds in aoc-config.json). Green merges as usual; red keeps the branch unmerged and marks the task failed with the test output attached."><input type="checkbox" bind:checked={q.testGate} onchange={saveCfg} /> 🧪 Test gate</label>
        <label class="cb" title="Hold every green worktree branch for YOUR review instead of auto-merging: the task shows here and in the 🔔 rail with the diff, ✓ Approve & merge, or ✎ Request changes (keeps the branch and queues a follow-up that starts from it, carrying your note)."><input type="checkbox" bind:checked={q.review} onchange={saveCfg} /> 👀 Review before merge</label>
        {#if (q.items || []).some((i) => i.status === 'done' || i.status === 'failed' || i.status === 'cancelled')}
          <button class="mini" onclick={() => act(0, 'clear-done')}>clear finished</button>
        {/if}
      </div>
      {#if q.worktrees}
        <div class="hint">⎇ Parallel mode: tasks in the same project each get their own worktree + branch (<code>gander/task-N</code>); the bridge merges back on completion — conflicts keep the branch for you to merge manually.</div>
      {/if}
      {#if q.paused}
        <div class="paused">⏸ Holding — your plan is rate-limited. Queued tasks wait and auto-resume when the window clears (running tasks finish normally).</div>
      {/if}

      {#if !(q.items || []).length}
        <div class="empty">Nothing queued. Add a goal above — the bridge starts it as soon as a slot is free, and lines the rest up behind it (one at a time per project).</div>
      {:else}
        {#each q.items as it (it.id)}
          <div class="item {it.status}">
            <span class="ic">{ICON[it.status] || '•'}</span>
            <div class="ibody">
              <div class="itop"><b>#{it.id}</b> <span class="proj">{it.project}</span> <span class="st">{it.status === 'gating' ? 'testing before merge' : it.status === 'review' ? 'awaiting your review' : it.status === 'proposed' ? 'waiting for your OK' : it.status}{it.source ? ' · from ' + it.source : ''}{it.runner === 'terminal' ? ' · terminal' : ''}</span>
                {#if (it.costUSD || 0) + (it.priorCostUSD || 0) > 0}<span class="cost" title={'This attempt $' + (it.costUSD || 0).toFixed(2) + ((it.priorCostUSD || 0) > 0 ? ' + earlier attempts $' + it.priorCostUSD.toFixed(2) : '') + ' (estimated from tokens at list prices)'}>💲{((it.costUSD || 0) + (it.priorCostUSD || 0)).toFixed(2)}</span>{/if}{#if (it.attempts || 1) > 1}<span class="chain" title={it.retryOf ? 'retry of task #' + it.retryOf : 'retried'}>⟳ attempt {it.attempts}</span>{/if}
                {#if it.afterId}<span class="chain" title="starts only after that task lands">⛓ after #{it.afterId}</span>{/if}{#if it.candidate}<span class="chain" title="one of {it.candN} competing attempts — branch kept for you to compare">⊘ cand {it.candK}/{it.candN}</span>{/if}
                <span class="when">{it.status === 'running' ? age(it.startedAt) + ' in' : it.doneAt ? age(it.doneAt) + ' ago' : age(it.createdAt) + ' waiting'}</span>
              </div>
              <div class="prompt">{it.prompt}</div>
              {#if it.doneWhen}<div class="dodrow">✓ done when: {it.doneWhen}</div>{/if}
              {#if it.branch}<div class="merge" class:kept={it.merge && it.merge !== 'merged' && it.merge !== 'no changes'}>⎇ {it.merge || it.branch}{#if it.gate === 'passed'} · 🧪 tests passed{/if}</div>{/if}
              {#if it.error}<div class="err">{it.error}</div>{/if}
              {#if it.testOut}<details class="tout"><summary>test output</summary><pre>{it.testOut}</pre></details>{/if}
              {#if it.followUpId}<div class="dodrow">↪ follow-up queued as #{it.followUpId}</div>{/if}
              {#if diffs[it.id]}<details class="tout" open><summary>diff · {diffs[it.id].ahead || 0} commit(s){diffs[it.id].truncated ? ' · truncated' : ''}</summary><pre>{diffText(diffs[it.id])}</pre></details>{/if}
            </div>
            <div class="acts">
              {#if it.status === 'queued'}<button class="mini" onclick={() => act(it.id, 'cancel')}>cancel</button>{/if}
              {#if it.status === 'review'}<button class="mini" onclick={() => showDiff(it.id)}>👁 diff</button><button class="mini ok" onclick={() => act(it.id, 'approve')}>✓ approve &amp; merge</button><button class="mini" onclick={() => act(it.id, 'request-changes')}>✎ changes</button>{/if}
              {#if it.status === 'failed' || it.status === 'cancelled'}<button class="mini" onclick={() => act(it.id, 'retry')}>retry</button>{/if}
              {#if it.status === 'failed'}<button class="mini" title="re-queue as a new task with the failure details baked into the prompt, so the next attempt starts knowing what went wrong" onclick={() => act(it.id, 'retry-context')}>⟳ retry+ctx</button>{/if}
              {#if it.status !== 'running' && it.status !== 'gating' && it.status !== 'review'}<button class="mini ghost" onclick={() => act(it.id, 'remove')}>✕</button>{/if}
            </div>
          </div>
        {/each}
      {/if}
    </div>

    {#if flash}<div class="statusbar">{flash}</div>{/if}
  </aside>
{/if}

<style>
  .drawer { --drawer-w: 430px; }
  .hdsub { font-size: 10px; color: var(--color-text-tertiary); margin-left: 8px; flex: 1; }
  .explainer { display: flex; gap: 9px; align-items: flex-start; padding: 10px 11px; border-radius: 8px;
    background: color-mix(in srgb, var(--accent, #6366F1) 8%, transparent); border: 0.5px solid color-mix(in srgb, var(--accent, #6366F1) 25%, transparent);
    font-size: 11.5px; line-height: 1.5; color: var(--color-text-secondary); }
  .explainer .ex-ic { flex-shrink: 0; font-size: 13px; line-height: 1.4; }
  .explainer b { color: var(--color-text-primary); font-weight: 600; }
  .explainer code { font-size: 10.5px; }
  .body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 10px 14px; display: flex; flex-direction: column; gap: 10px; }
  .addbox { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 0.5px solid var(--color-border-tertiary); border-radius: 8px; background: var(--color-background-secondary); }
  .lblrow { display: flex; align-items: center; justify-content: space-between; }
  .lbl { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); }
  textarea { font-size: 12px; padding: 7px 8px; border-radius: 6px; font-family: inherit; resize: vertical; line-height: 1.4;
    border: 0.5px solid var(--color-border-tertiary); background: var(--color-background-primary); color: var(--color-text-primary); }
  .addrow { display: flex; gap: 6px; }
  .in { font-size: 11px; padding: 5px 7px; border-radius: 6px; border: 0.5px solid var(--color-border-tertiary);
    background: var(--color-background-primary); color: var(--color-text-primary); flex: 1 1 auto; min-width: 0; }
  .in.num { width: 46px; flex: 0 0 auto; text-align: center; }
  .go { font-size: 12px; font-weight: 600; padding: 5px 14px; border-radius: 6px; cursor: pointer; border: none; background: var(--accent, #6366F1); color: #fff; flex-shrink: 0; }
  .hint { font-size: 10px; color: var(--color-text-tertiary); line-height: 1.4; }
  .cfgrow { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 11px; }
  .in.dod { width: 100%; }
  .dodrow { font-size: 10.5px; color: #0f9e6e; margin-top: 3px; }
  .candrow { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--color-text-secondary); }
  .canddim { color: var(--color-text-tertiary); font-size: 10px; }
  .paused { font-size: 11px; color: #C9820A; background: #C9820A18; border: 0.5px solid #C9820A44; border-radius: 8px; padding: 8px 10px; line-height: 1.5; }
  .merge { font-size: 10px; font-family: var(--font-mono); color: #10B981; margin-top: 2px; }
  .merge.kept { color: #F59E0B; }
  .chain { font-size: 10px; color: var(--color-text-tertiary); }
  .tout { margin-top: 3px; }
  .tout summary { font-size: 10px; color: var(--color-text-tertiary); cursor: pointer; }
  .tout pre { font-size: 9.5px; font-family: var(--font-mono); max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word;
    background: var(--color-background-secondary); border: 0.5px solid var(--color-border-tertiary); border-radius: 6px; padding: 6px; margin: 4px 0 0; }
  .item.gating { border-color: #A855F766; background: #A855F70d; }
  .item.review { border-color: #F59E0B66; background: #F59E0B0d; }
  .mini.ok { border-color: #22C55E88; }
  .cb { display: flex; align-items: center; gap: 5px; color: var(--color-text-secondary); cursor: pointer; }
  .mini { font-size: 10px; padding: 2px 8px; border-radius: 5px; cursor: pointer; border: 0.5px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-secondary); }
  .mini:hover { border-color: var(--accent, #6366F1); color: var(--color-text-primary); }
  .mini.ghost { border: none; background: none; }
  .empty { font-size: 12px; color: var(--color-text-tertiary); padding: 18px 6px; line-height: 1.5; }
  .item { display: flex; gap: 8px; padding: 8px 9px; border-radius: 8px; border: 0.5px solid var(--color-border-tertiary); align-items: flex-start; }
  .item.running { border-color: var(--accent, #6366F1); background: color-mix(in srgb, var(--accent, #6366F1) 7%, transparent); }
  .item.failed { border-color: #EF444466; background: #EF44440d; }
  .item.done { opacity: 0.75; }
  .item.cancelled { opacity: 0.55; }
  .ic { flex-shrink: 0; font-size: 13px; line-height: 1.4; }
  .ibody { flex: 1 1 auto; min-width: 0; }
  .itop { display: flex; align-items: baseline; gap: 7px; font-size: 11px; flex-wrap: wrap; }
  .proj { color: var(--color-text-secondary); }
  .st { color: var(--color-text-tertiary); }
  .when { margin-left: auto; color: var(--color-text-tertiary); font-size: 10px; }
  .cost { font-size: 10px; font-family: var(--font-mono); color: var(--color-text-secondary); margin-left: 6px; }
  .prompt { font-size: 11.5px; line-height: 1.45; margin-top: 2px; word-break: break-word; }
  .err { font-size: 10px; color: #EF4444; margin-top: 2px; }
  .acts { display: flex; flex-direction: column; gap: 3px; flex-shrink: 0; }
  .statusbar { border-top: 0.5px solid var(--color-border-tertiary); padding: 8px 14px; font-size: 11px; color: var(--color-text-secondary); background: var(--color-background-secondary); }
</style>
