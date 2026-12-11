<script>
  import DiffView from './DiffView.svelte';
  import { cacheView } from './cache-view.js';
  // "Needs you" triage rail — one ranked list of every session waiting on a human
  // (needs input / errored / finished), with the reason, how long it's waited, and
  // the answer keys right here so you never have to go find the terminal.
  let { agents = [], budget = null, escalations = [], plans = [], reviews = [], proposals = [], dangers = [], collisions = [], connector = null, onOpen, onFly, onConfig, onBoard } = $props();
  // 🛡 danger guard: a destructive command was held before it ran (or flagged)
  let guardNotes = $state({});   // id -> what the click did
  async function guardAct(id, what) {
    try {
      const r = await fetch('/api/guard/' + what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
      const j = await r.json().catch(() => ({}));
      if (what === 'allow') guardNotes[id] = j.resumed ? 'Allowed · the command is running now.' : j.nudged ? 'Allowed · the session was told to run it again.' : 'Allowed once: the session can run it on its next try.';
    } catch (_) {}
  }
  // ⚠ two sessions edited the same file
  async function collisionAck(key) {
    try { await fetch('/api/collisions/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) }); } catch (_) {}
  }
  // 🔌 the tunnel address changed after claude.ai last called: copy the new connector URL
  let connNote = $state('');
  async function copyConnector() {
    try {
      const m = await (await fetch('/api/mcp-config')).json();
      if (!m.remoteUrl) { connNote = 'The tunnel is not up yet. Try again in a moment.'; return; }
      await navigator.clipboard.writeText(m.remoteUrl + '/' + m.token);
      connNote = 'Copied. In claude.ai: Settings → Connectors → Gander → edit → paste.';
    } catch (_) { connNote = 'Could not copy. Settings → Claude connector has the address.'; }
  }
  const shortPath = (f) => { const p = String(f || '').replace(/\\/g, '/').split('/'); return p.slice(-3).join('/'); };
  // review-before-merge: a queue task's green branch waiting for your 👀
  let diffs = $state({});
  async function loadDiff(id) {
    try { const d = await (await fetch('/api/queue/diff?id=' + id)).json(); diffs = { ...diffs, [id]: d }; } catch (_) {}
  }
  async function reviewAct(id, action) {
    let note;
    if (action === 'request-changes') { note = window.prompt('What should change? (goes into the follow-up task, which starts from the kept branch)'); if (note === null) return; }
    try { await fetch('/api/queue/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, action, note }) }); } catch (_) {}
  }
  function agoText(ts) { if (!ts) return ''; const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? 'just now' : m < 60 ? m + 'm' : Math.round(m / 60) + 'h'; }
  function diffText(d) { return (d.log || '') + (d.stat ? '\n\n' + d.stat : '') + (d.patch ? '\n\n' + d.patch : '\n\n(no changes vs main)'); }
  let open = $state(false);
  let sentId = $state(null);

  // agent-raised escalations + plans (an agent asked for a human via the
  // coordination board) — the top of the rail, since a human was requested.
  async function boardAction(id, action) {
    try { await fetch('/api/board/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, id }) }); } catch (_) {}
  }
  function escAge(e) {
    if (!e.createdAt) return '';
    const s = Math.max(0, Math.round((Date.now() - e.createdAt) / 1000));
    if (s < 60) return s + 's'; if (s < 3600) return Math.round(s / 60) + 'm'; return Math.round(s / 3600) + 'h';
  }
  function runFor(a) {
    if (!a.runStartAt) return '';
    const m = Math.round((Date.now() - a.runStartAt) / 60000);
    return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm';
  }

  const sid = (a) => a.sessionId || String(a.id).replace(/^sess:/, '');
  // dispatch permission request → structured Allow/Deny (no window automation)
  async function perm(a, behavior) {
    if (!a.perm) return;
    try {
      await fetch('/api/permissions/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid(a), requestId: a.perm.requestId, behavior }) });
      sentId = a.id + ':' + behavior; setTimeout(() => { if (sentId === a.id + ':' + behavior) sentId = null; }, 1100);
    } catch (_) {}
  }
  async function key(a, keys, label) {
    try {
      await fetch('/api/sendkeys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: sid(a), keys }) });
      sentId = a.id + ':' + label; setTimeout(() => { if (sentId === a.id + ':' + label) sentId = null; }, 1100);
    } catch (_) {}
  }
  function openModal(a) { onOpen?.(a.id); open = false; }
  function find(a) { onFly?.(a); open = false; }

  function age(a) {
    if (!a.updatedAt) return '';
    const s = Math.max(0, Math.round((Date.now() - a.updatedAt) / 1000));
    if (s < 60) return s + 's';
    if (s < 3600) return Math.round(s / 60) + 'm';
    return Math.round(s / 3600) + 'h';
  }

  // awaiting (oldest first) → error → stalled → long-run → finished roots.
  const stateOf = (a) => (a.longRun ? 'longrun' : a.state === 'idle' && a.stalled ? 'stalled' : a.state);
  let items = $derived.by(() => {
    const rank = { awaiting: 0, error: 1, stalled: 2, longrun: 3, done: 4 };
    return agents
      .filter((a) => a.state === 'awaiting' || a.state === 'error' || (a.state === 'idle' && a.stalled) || a.longRun || (a.state === 'done' && a.root))
      .sort((x, y) => (rank[stateOf(x)] - rank[stateOf(y)]) || ((x.updatedAt || 0) - (y.updatedAt || 0)));
  });
  // usage pressure — not "an agent is waiting on you", but "work is about to
  // stop": the plan's rate-limit window, and sessions near auto-compact.
  let now = $state(Date.now());
  $effect(() => { const t = setInterval(() => (now = Date.now()), 30000); return () => clearInterval(t); });
  const LIMIT_NAMES = { five_hour: '5-hour limit', seven_day: 'weekly limit', weekly: 'weekly limit', opus_weekly: 'weekly Opus limit', monthly: 'monthly limit' };
  function limitName(t) { return LIMIT_NAMES[t] || (String(t || '').replace(/_/g, ' ').trim() || 'usage limit'); }
  function resetIn(sec) {
    const s = Math.max(0, Math.round((sec * 1000 - now) / 1000));
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }
  function ctxColor(p) { return p >= 0.95 ? '#EF4444' : '#F59E0B'; }
  const label = (a) => a.project || a.name || a.id;
  let limited = $derived(
    agents
      .filter((a) => a.limited && a.limited.resetsAt && a.limited.resetsAt * 1000 > now)
      .sort((x, y) => x.limited.resetsAt - y.limited.resetsAt)
  );
  let ctxFull = $derived(
    agents.filter((a) => typeof a.ctxPct === 'number' && a.ctxPct >= 0.85).sort((x, y) => y.ctxPct - x.ctxPct)
  );
  // parked sessions whose prompt cache is about to expire (a big re-cache is coming)
  let coldSoon = $derived(
    agents.map((a) => ({ a, v: cacheView(a.cache, now) })).filter((x) => x.v && x.v.soon && ['idle', 'done', 'awaiting'].includes(x.a.state)).sort((x, y) => x.v.mins - y.v.mins)
  );
  let count = $derived(coldSoon.length + items.length + escalations.length + plans.length + reviews.length + proposals.length + limited.length + ctxFull.length + dangers.length + collisions.length + (connector?.stale ? 1 : 0) + (budget?.overDaily ? 1 : 0));
  const KEYS = [['1', '1'], ['2', '2'], ['3', '3'], ['↑', '{UP}'], ['↓', '{DOWN}'], ['y', 'y'], ['n', 'n'], ['↵', '{ENTER}'], ['esc', '{ESC}']];
  function onKey(e) { if (e.key === 'Escape') open = false; }
</script>

<svelte:window onkeydown={onKey} />

<div class="nu-wrap">
  <button class="select bell" onclick={() => (open = !open)} title="What needs you">🔔{#if count}<span class="bellbadge" class:hot={items.some((a) => a.state === 'awaiting' || a.state === 'error')}>{count}</span>{/if}</button>
  {#if open}
    <div class="nu-backdrop" onclick={() => (open = false)} role="presentation"></div>
    <div class="nu-panel" role="menu">
      <div class="nu-h">Needs you{#if count}<span class="dim"> · {count}</span>{/if}</div>
      {#if !coldSoon.length && !items.length && !escalations.length && !plans.length && !reviews.length && !proposals.length && !limited.length && !ctxFull.length && !dangers.length && !collisions.length && !connector?.stale && !budget?.overDaily}
        <div class="nu-empty">All clear — nothing needs you. ✨</div>
      {:else}
        {#each limited as a (a.id)}
          <div class="nu-item limited">
            <span class="nu-ic">⛔</span>
            <div class="nu-body">
              <div class="nu-title">{label(a)} is rate limited</div>
              <div class="nu-sub">{limitName(a.limited.type)} · resets in {resetIn(a.limited.resetsAt)}</div>
            </div>
          </div>
        {/each}
        {#each coldSoon as x (x.a.id)}
          <div class="nu-item ctx">
            <span class="nu-ic">🧊</span>
            <div class="nu-body">
              <div class="nu-title">{label(x.a)} cache goes cold in {x.v.mins} min</div>
              <div class="nu-sub">{x.v.detail} Send a prompt or /compact before then.</div>
            </div>
          </div>
        {/each}
        {#each ctxFull as a (a.id)}
          <div class="nu-item ctx">
            <span class="nu-ic">🧠</span>
            <div class="nu-body">
              <div class="nu-title">{label(a)} context is {Math.round(a.ctxPct * 100)}% full</div>
              <div class="nu-sub">Claude will auto-compact soon — /compact at a natural break to keep more of the thread.</div>
              <div class="nu-bar"><div class="nu-fill" style="width:{Math.min(100, Math.round(a.ctxPct * 100))}%;background:{ctxColor(a.ctxPct)}"></div></div>
            </div>
          </div>
        {/each}
        {#each escalations as e (e.id)}
          <div class="nu-item escalation">
            <span class="nu-ic">🙋</span>
            <div class="nu-body">
              <div class="nu-title">{e.agent || 'an agent'} asked for you{#if e.project}<span class="nu-proj">{e.project}</span>{/if}{#if escAge(e)}<span class="nu-age">{escAge(e)}</span>{/if}</div>
              <div class="nu-sub">{e.text}</div>
            </div>
            <div class="nu-actcol">
              {#if onBoard}<button class="nu-act" onclick={() => { onBoard(e.project); open = false; }}>Board</button>{/if}
              <button class="nu-act ghost" onclick={() => boardAction(e.id, 'resolve')}>Resolve</button>
            </div>
          </div>
        {/each}
        {#each plans as pl (pl.id)}
          <div class="nu-item plan">
            <span class="nu-ic">📋</span>
            <div class="nu-body">
              <div class="nu-title">{pl.agent || 'an agent'} wants a go-ahead{#if pl.project}<span class="nu-proj">{pl.project}</span>{/if}{#if escAge(pl)}<span class="nu-age">{escAge(pl)}</span>{/if}</div>
              <div class="nu-sub">{pl.text}</div>
              <div class="nu-keys">
                <button class="kk allow" onclick={() => boardAction(pl.id, 'approve')}>✓ Approve</button>
                <button class="kk deny" onclick={() => boardAction(pl.id, 'veto')}>✕ Veto</button>
              </div>
            </div>
          </div>
        {/each}
        {#each dangers as dg (dg.id)}
          <div class="nu-item danger" class:flagonly={dg.action !== 'block'}>
            <span class="nu-ic">🛡</span>
            <div class="nu-body">
              <div class="nu-title">{dg.action === 'block' ? 'Blocked a risky command' : 'Risky command ran'}<span class="nu-proj">{dg.project}</span><span class="nu-age">{agoText(dg.at)}</span></div>
              <div class="nu-sub">{dg.label}</div>
              <div class="nu-sub mono">{dg.command}</div>
              {#if dg.detail && dg.detail.length}
                <dl class="gd">{#each dg.detail as ln, i (i)}<dt>{ln.label}</dt><dd class="mono">{ln.text}</dd>{/each}</dl>
              {/if}
              {#if dg.action === 'block'}
                <div class="nu-sub dim">{dg.allowed ? (guardNotes[dg.id] || (dg.resumed ? 'Allowed · the command ran.' : dg.nudged ? 'Allowed · the session was told to run it again.' : 'Allowed once: the session can run it on its next try.')) : (dg.holdUntil && dg.holdUntil > Date.now() ? 'Held: the command is waiting for your answer.' : 'Claude was told it was blocked and to wait or ask you.')}</div>
                <div class="nu-keys">
                  {#if !dg.allowed}<button class="kk allow" onclick={() => guardAct(dg.id, 'allow')}>✓ Allow once</button>{/if}
                  <button class="kk deny" onclick={() => guardAct(dg.id, 'dismiss')}>{dg.allowed ? 'Done' : '✕ Keep blocked'}</button>
                </div>
              {:else}
                <div class="nu-keys"><button class="kk" onclick={() => guardAct(dg.id, 'dismiss')}>Got it</button></div>
              {/if}
            </div>
          </div>
        {/each}
        {#if connector?.stale}
          <div class="nu-item collision">
            <span class="nu-ic">🔌</span>
            <div class="nu-body">
              <div class="nu-title">Connector address changed<span class="nu-age">{agoText(connector.urlChangedAt)}</span></div>
              <div class="nu-sub">claude.ai and Claude Duet still have the old address, so they cannot reach Gander.</div>
              {#if connNote}<div class="nu-sub dim">{connNote}</div>{/if}
              <div class="nu-keys"><button class="kk allow" onclick={copyConnector}>⧉ Copy new address</button></div>
            </div>
          </div>
        {/if}
        {#each collisions as co (co.key)}
          <div class="nu-item collision">
            <span class="nu-ic">⚠</span>
            <div class="nu-body">
              <div class="nu-title">{co.sessions.length} sessions edited the same file<span class="nu-age">{agoText(co.lastAt)}</span></div>
              <div class="nu-sub mono" title={co.file}>{shortPath(co.file)}</div>
              <div class="nu-sub">{co.sessions.map((s) => (s.name || s.project) + (s.project && s.name && s.name !== s.project ? ' (' + s.project + ')' : '') + (co.sessions.filter((o) => (o.name || o.project) === (s.name || s.project)).length > 1 ? ' #' + String(s.sessionId || '').slice(0, 4) : '')).join(' · ')}</div>
              <div class="nu-sub dim">One may have overwritten the other's change. Check the file before either commits.</div>
              <div class="nu-keys"><button class="kk" onclick={() => collisionAck(co.key)}>Got it</button></div>
            </div>
          </div>
        {/each}
        {#each proposals as pr (pr.id)}
          <div class="nu-item plan">
            <span class="nu-ic">⊕</span>
            <div class="nu-body">
              <div class="nu-title">{pr.source || 'Someone'} proposes a task<span class="nu-proj">{pr.project}</span><span class="nu-age">{agoText(pr.createdAt)}</span></div>
              <div class="nu-sub">{pr.prompt}</div>
              {#if pr.doneWhen}<div class="nu-sub dim">Done when: {pr.doneWhen}</div>{/if}
              <div class="nu-sub dim">It runs in a new Claude Code session in this project once you queue it.</div>
              <div class="nu-keys">
                <button class="kk allow" onclick={() => reviewAct(pr.id, 'accept')}>✓ Queue it</button>
                <button class="kk deny" onclick={() => reviewAct(pr.id, 'cancel')}>✕ Drop</button>
              </div>
            </div>
          </div>
        {/each}
        {#each reviews as rv (rv.id)}
          <div class="nu-item review">
            <span class="nu-ic">👀</span>
            <div class="nu-body">
              <div class="nu-title">task #{rv.id} is ready to merge<span class="nu-proj">{rv.project}</span>{#if rv.reviewAt}<span class="nu-age">{agoText(rv.reviewAt)}</span>{/if}</div>
              <div class="nu-sub">{rv.prompt}</div>
              <div class="nu-sub dim">⎇ {rv.branch}{#if rv.gate === 'passed'} · 🧪 tests passed{:else if rv.gate === 'skipped'} · 🧪 no tests found{/if}</div>
              {#if diffs[rv.id]}
                <details class="diff" open><summary>{diffs[rv.id].ahead || 0} commit(s){diffs[rv.id].truncated ? ' · patch truncated' : ''}</summary><pre>{diffText(diffs[rv.id])}</pre></details>
              {/if}
              <div class="nu-keys">
                <button class="kk" onclick={() => loadDiff(rv.id)}>{diffs[rv.id] ? '↻ diff' : '👁 View diff'}</button>
                <button class="kk allow" onclick={() => reviewAct(rv.id, 'approve')}>✓ Approve &amp; merge</button>
                <button class="kk deny" onclick={() => reviewAct(rv.id, 'request-changes')}>✎ Request changes</button>
              </div>
            </div>
          </div>
        {/each}
        {#if budget?.overDaily}
          <div class="nu-item budget">
            <span class="nu-ic">💸</span>
            <div class="nu-body"><div class="nu-title">Daily budget exceeded</div><div class="nu-sub">${budget.dailyCost?.toFixed(2)} / ${budget.daily}</div></div>
            <div class="nu-actcol"><button class="nu-act" onclick={() => { onConfig?.(); open = false; }}>Open</button></div>
          </div>
        {/if}
        {#each items as a (a.id)}
          <div class="nu-item {stateOf(a)}">
            <span class="nu-ic">{stateOf(a) === 'awaiting' ? '🔔' : stateOf(a) === 'error' ? '⚠️' : stateOf(a) === 'stalled' ? '💤' : stateOf(a) === 'longrun' ? '⏳' : '✅'}</span>
            <div class="nu-body">
              <div class="nu-title">{a.name || a.id}{#if a.project}<span class="nu-proj">{a.project}</span>{/if}{#if age(a)}<span class="nu-age">{age(a)}</span>{/if}</div>
              <div class="nu-sub">{stateOf(a) === 'awaiting' ? (a.awaitMsg || 'needs your input') : stateOf(a) === 'error' ? 'errored — take a look' : stateOf(a) === 'stalled' ? `went quiet mid-goal — its last message looks like a question${a.goal ? ' · “' + String(a.goal).slice(0, 60) + '”' : ''}` : stateOf(a) === 'longrun' ? `running ${runFor(a)} without a break — worth a glance it isn't redoing solved work${a.goal ? ' · “' + String(a.goal).slice(0, 50) + '”' : ''}` : 'finished — give it the next task?'}</div>
              {#if a.perm}
                <div class="nu-keys" title="Dispatch session — answers Claude directly over the bridge">
                  <button class="kk allow" class:sent={sentId === a.id + ':allow'} onclick={() => perm(a, 'allow')}>✓ Allow {a.perm.tool}</button>
                  <button class="kk deny" class:sent={sentId === a.id + ':deny'} onclick={() => perm(a, 'deny')}>✕ Deny</button>
                </div>
                <!-- what you are about to allow: a real before/after diff for Edit / Write -->
                {#if a.perm.input}<div class="nu-diff"><DiffView tool={a.perm.tool} input={a.perm.input} maxHeight={220} /></div>{/if}
              {:else if (a.state === 'awaiting' || stateOf(a) === 'stalled') && !a.dispatch}
                <div class="nu-keys" title="Types into the session's terminal — keep that window focused">
                  {#each KEYS as [lbl, k] (lbl)}<button class="kk" class:sent={sentId === a.id + ':' + lbl} onclick={() => key(a, k, lbl)}>{lbl}</button>{/each}
                </div>
              {/if}
            </div>
            <div class="nu-actcol">
              <button class="nu-act" onclick={() => openModal(a)}>Open</button>
              <button class="nu-act ghost" onclick={() => find(a)}>Find</button>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .nu-wrap { position: relative; }
  .bell { position: relative; }
  .bellbadge { position: absolute; top: -5px; right: -4px; background: var(--color-text-tertiary); color: #fff; font-size: 8px; font-weight: 700;
    min-width: 14px; height: 14px; line-height: 14px; text-align: center; border-radius: 7px; padding: 0 3px; }
  .bellbadge.hot { background: #EF4444; }
  .nu-backdrop { position: fixed; inset: 0; z-index: 90; }
  .nu-panel { position: absolute; top: calc(100% + 6px); right: 0; z-index: 95; width: 360px; max-height: 70vh; overflow: auto;
    background: var(--color-background-primary); color: var(--color-text-primary);
    border: 0.5px solid var(--color-border-secondary); border-radius: var(--border-radius-lg); box-shadow: 0 20px 60px rgba(0, 0, 0, 0.4); padding: 6px; }
  .nu-h { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); padding: 6px 8px 8px; }
  .nu-h .dim { text-transform: none; letter-spacing: 0; }
  .nu-empty { padding: 18px 12px; font-size: 12px; color: var(--color-text-tertiary); text-align: center; }
  .nu-item { display: flex; gap: 9px; padding: 9px; border-radius: var(--border-radius-md); align-items: flex-start; }
  .nu-item + .nu-item { border-top: 0.5px solid var(--color-border-tertiary); }
  .nu-item.awaiting { background: #F59E0B12; }
  .nu-item.error { background: #EF44440f; }
  .nu-item.stalled { background: #6366F10f; }
  .nu-item.escalation { background: #F59E0B18; }
  .nu-item.plan { background: #6366F114; }
  .nu-item.review { background: #F59E0B14; }
  .nu-item.danger { background: #EF444414; }
  .nu-diff { margin-top: 6px; min-width: 0; }
  .nu-item.danger.flagonly { background: #F59E0B14; }
  .nu-item.collision { background: #F59E0B14; }
  .nu-sub.mono { font-family: var(--font-mono); word-break: break-all; }
  .gd { display: grid; grid-template-columns: auto 1fr; gap: 1px 8px; margin: 4px 0 2px; font-size: 11px; }
  .gd dt { color: var(--color-text-secondary); font-weight: 600; white-space: nowrap; }
  .gd dd { margin: 0; word-break: break-all; }
  .gd dd.mono { font-family: var(--font-mono); }
  .nu-item.limited { background: #EF444414; }
  .nu-item.ctx { background: #F59E0B0f; }
  .nu-bar { height: 5px; margin-top: 6px; border-radius: 3px; background: var(--color-background-secondary); overflow: hidden; }
  .nu-fill { height: 100%; border-radius: 3px; transition: width 0.4s ease; }
  .nu-sub.dim { opacity: 0.7; font-size: 11px; }
  .diff { margin: 4px 0; }
  .diff summary { cursor: pointer; font-size: 11px; opacity: 0.8; }
  .diff pre { max-height: 260px; overflow: auto; font-size: 10.5px; line-height: 1.35; white-space: pre-wrap; word-break: break-word; margin: 4px 0 0; padding: 6px; background: #0000001a; border-radius: 6px; }
  .nu-item.longrun { background: #6366F10c; }
  .nu-ic { font-size: 14px; flex-shrink: 0; line-height: 1.4; }
  .nu-body { flex: 1 1 auto; min-width: 0; }
  .nu-title { font-size: 12.5px; font-weight: 600; display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
  .nu-proj { font-size: 10px; font-weight: 400; color: var(--color-text-tertiary); }
  .nu-age { font-size: 10px; font-weight: 400; color: var(--color-text-tertiary); margin-left: auto; }
  .nu-sub { font-size: 11px; color: var(--color-text-secondary); margin-top: 1px; line-height: 1.4; word-break: break-word; }
  .nu-keys { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 6px; }
  .kk { font-size: 11px; min-width: 22px; padding: 2px 5px; border-radius: 5px; cursor: pointer;
    border: 0.5px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-primary); font-family: var(--font-mono); }
  .kk:hover { border-color: var(--accent, #6366F1); }
  .kk.sent { background: var(--accent, #6366F1); color: #fff; }
  .kk.allow { border-color: #10B981; color: #10B981; font-weight: 600; }
  .kk.allow:hover { background: #10B981; color: #fff; }
  .kk.deny { border-color: #EF4444; color: #EF4444; font-weight: 600; }
  .kk.deny:hover { background: #EF4444; color: #fff; }
  .nu-actcol { display: flex; flex-direction: column; gap: 4px; flex-shrink: 0; }
  .nu-act { font-size: 11px; padding: 3px 9px; border-radius: 5px; cursor: pointer;
    border: 0.5px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-primary); }
  .nu-act.ghost { background: none; color: var(--color-text-tertiary); }
  .nu-act:hover { border-color: var(--accent, #6366F1); }
</style>
