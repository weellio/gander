<script>
  // Skills index — every skill across all projects (+ global ~/.claude) in one table,
  // with its one-line summary. Copy a skill to another project, or move a useful one to
  // Global so it's available everywhere (and drop redundant per-project duplicates).
  let { open = $bindable(false) } = $props();
  let _w = false;
  $effect(() => { if (open && !_w) load(); _w = open; });

  let loading = $state(false);
  let data = $state(null);
  let flash = $state('');
  let filter = $state('');
  let copyTarget = $state({});

  async function jget(u) { try { return await (await fetch(u)).json(); } catch (_) { return null; } }
  async function jpost(u, b) { try { return await (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json(); } catch (_) { return { error: 'request failed' }; } }

  let usage = $state(null);   // skill name -> { count, lastUsed } from the last 30 days of transcripts
  async function load() {
    loading = true;
    // Render the table as soon as the skills list is back; the usage column
    // fills in when its (incrementally cached) transcript scan returns.
    const dp = jget('/api/skills');
    jget('/api/skill-usage').then((u) => { usage = u && u.skillUsage ? u.skillUsage : null; if (u && u.idleMinutes) idleMin = u.idleMinutes; });
    data = (await dp) || { skills: [], projects: [] };
    loading = false;
  }
  function ago(ts) {
    const d = Math.round((Date.now() - ts) / 86400e3);
    return d <= 0 ? 'today' : d === 1 ? '1d ago' : d + 'd ago';
  }
  function usedLabel(name) {
    if (!usage) return '';
    const u = usage[name];
    return u ? `${u.count}× · ${ago(u.lastUsed)}` : 'never';
  }
  // Cost per run (median) and the same numbers split at the skill's last edit.
  let sortBy = $state('listed');
  const money = (n) => (n == null ? '' : n > 0 && n < 0.01 ? '<$0.01' : '$' + n.toFixed(2));
  const mins = (m) => (m < 1 ? '<1 min' : Math.round(m) + ' min');
  function perRun(name) { const u = usage && usage[name]; return u && u.perRun ? u.perRun : null; }
  function runTitle(r) {
    return `Median of ${r.runs} run${r.runs === 1 ? '' : 's'} in 30 days: ${money(r.usd)}, ${mins(r.minutes)} active, ${r.actions} actions. Total ${money(r.totalUsd)}. A run lasts until your next prompt. Gaps over ${idleMin} min are not counted. Sub-agents are included.`;
  }
  let idleMin = $state(5);
  function since(name) {
    const u = usage && usage[name];
    const se = u && u.sinceEdit;
    if (!se) return null;
    const date = new Date(se.editedAt).toLocaleDateString();
    if (se.before && se.after) {
      const pct = se.before.usd > 0 ? Math.round(((se.after.usd - se.before.usd) / se.before.usd) * 100) : 0;
      return { kind: 'both', pct, b: se.before, a: se.after,
        title: `File changed ${date}. Before: ${se.before.runs} runs, ${money(se.before.usd)}, ${mins(se.before.minutes)}, ${se.before.actions} actions per run. After: ${se.after.runs} runs, ${money(se.after.usd)}, ${mins(se.after.minutes)}, ${se.after.actions} actions per run.` };
    }
    if (se.before) return { kind: 'none-since', title: `File changed ${date}. No runs since, so there is nothing to compare yet.`, ago: ago(se.editedAt) };
    return { kind: 'none-before', title: `File changed ${date}. No runs before that in the last 30 days, so there is nothing to compare.` };
  }
  const keyOf = (s) => s.projectPath + '::' + s.name;
  let globalProj = $derived(data && data.projects ? data.projects.find((p) => p.global) : null);
  let rows = $derived.by(() => {
    if (!data) return [];
    const q = filter.trim().toLowerCase();
    // defensive dedupe: a duplicate {#each} key crashes the whole render
    // (svelte each_key_duplicate), so never trust the list to be unique
    const seen = new Set();
    const list = data.skills.filter((s) => {
      const k = keyOf(s);
      if (seen.has(k)) return false;
      seen.add(k);
      return !q || s.name.toLowerCase().includes(q) || (s.project || '').toLowerCase().includes(q) || (s.summary || '').toLowerCase().includes(q);
    });
    if (sortBy === 'cost') return [...list].sort((a, b) => ((perRun(b.name) || {}).usd || -1) - ((perRun(a.name) || {}).usd || -1));
    if (sortBy === 'total') return [...list].sort((a, b) => ((perRun(b.name) || {}).totalUsd || -1) - ((perRun(a.name) || {}).totalUsd || -1));
    if (sortBy === 'used') return [...list].sort((a, b) => ((usage && usage[b.name] || {}).count || 0) - ((usage && usage[a.name] || {}).count || 0));
    return list;
  });

  async function copyTo(s) {
    const to = copyTarget[keyOf(s)];
    if (!to) { flash = 'Pick a target project first.'; return; }
    if (to === s.projectPath) { flash = 'That is the same project.'; return; }
    await doCopy(s, to, false);
  }
  async function doCopy(s, toCwd, overwrite) {
    flash = `Copying ${s.name}…`;
    const r = await jpost('/api/copy-component', { type: 'skill', name: s.name, fromCwd: s.projectPath, toCwd, overwrite });
    if (r && r.exists && !overwrite) {
      if (confirm(`"${s.name}" already exists in the target project. Overwrite it?`)) return doCopy(s, toCwd, true);
      flash = 'Cancelled.'; return;
    }
    if (r && (r.ok || r.copied)) { flash = `✓ Copied ${s.name}`; load(); } else flash = `✗ ${(r && r.error) || 'copy failed'}`;
  }
  async function moveToGlobal(s) {
    if (!globalProj) { flash = '✗ No Global (~/.claude) target found.'; return; }
    if (s.global) { flash = 'Already global.'; return; }
    if (!confirm(`Move "${s.name}" to Global (~/.claude)?\n\nIt will be copied there and REMOVED from ${s.project}.`)) return;
    flash = `Moving ${s.name} → Global…`;
    let r = await jpost('/api/component-move', { type: 'skill', name: s.name, fromCwd: s.projectPath, toCwd: globalProj.path });
    if (r && r.exists) {
      if (!confirm(`"${s.name}" already exists in Global. Overwrite it (then remove from ${s.project})?`)) { flash = 'Cancelled.'; return; }
      r = await jpost('/api/component-move', { type: 'skill', name: s.name, fromCwd: s.projectPath, toCwd: globalProj.path, overwrite: true });
    }
    if (r && r.ok) { flash = `✓ Moved ${s.name} → Global${r.note ? ' — ' + r.note : ''}`; load(); } else flash = `✗ ${(r && r.error) || 'move failed'}`;
  }
  function closePanel() { open = false; }
  function onKey(e) { if (e.key === 'Escape') closePanel(); }
</script>

<svelte:window onkeydown={onKey} />

{#if open}
  <div class="ov" onclick={closePanel} role="presentation"></div>
  <aside class="drawer" role="dialog" aria-label="Skills across all projects">
    <div class="hd">
      <strong>Skills <span class="dim">· all projects{#if data}, {data.skills.length}{/if}</span></strong>
      <div class="hdr">
        <button class="select" onclick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        <button class="x" onclick={closePanel} aria-label="Close">✕</button>
      </div>
    </div>
    <div class="intro">Every skill across your projects and global <code>~/.claude</code>, with what it does. <b>Copy</b> one to another project, or move a broadly-useful one <b>→ Global</b> so it applies everywhere. (A skill that's both global <i>and</i> copied into a project is redundant.)</div>
    <div class="tools">
      <input class="filter" placeholder="filter by skill / project / summary…" bind:value={filter} />
      <label class="sortl">Sort
        <select class="psel" bind:value={sortBy} aria-label="Sort skills">
          <option value="listed">As listed</option>
          <option value="cost">Cost per run</option>
          <option value="total">Total cost</option>
          <option value="used">Most used</option>
        </select>
      </label>
    </div>
    <div class="body">
      {#if loading && !data}
        <div class="muted">Reading skills…</div>
      {:else if !rows.length}
        <div class="muted">{data && data.skills.length ? 'No match for that filter.' : 'No skills found in any project yet.'}</div>
      {:else}
        <table class="tbl">
          <thead><tr><th>Skill</th><th>Project</th><th>Summary</th><th title="Invocations in the last 30 days of transcripts (Skill tool calls + /commands), matched by name">Used·30d</th><th title="Median cost, active time and actions per run, last 30 days">Per run</th><th title="The same numbers before and after the skill's file last changed">Since edit</th><th class="ah">Actions</th></tr></thead>
          <tbody>
            {#each rows as s (keyOf(s))}
              {@const r = perRun(s.name)}
              {@const e = since(s.name)}
              <tr>
                <td class="nm">{s.name}{#if s.global}<span class="gtag">global</span>{/if}</td>
                <td class="pj">{s.project}</td>
                <td class="sm" title={s.summary}>{s.summary || '—'}</td>
                <td class="us" class:never={usedLabel(s.name) === 'never'}>{usedLabel(s.name) || '…'}</td>
                <td class="us run" title={r ? runTitle(r) : ''}>{#if r}<b>{money(r.usd)}</b><span class="sub">{mins(r.minutes)} · {r.actions} actions</span>{:else}{usage ? '—' : '…'}{/if}</td>
                <td class="us run" title={e ? e.title : 'No runs to compare in the last 30 days.'}>
                  {#if e && e.kind === 'both'}
                    <b>{money(e.b.usd)} → {money(e.a.usd)}</b>
                    <span class="chg" class:good={e.pct < 0} class:bad={e.pct > 0}>{e.pct > 0 ? '+' : ''}{e.pct}%</span>
                    <span class="sub">{mins(e.b.minutes)} → {mins(e.a.minutes)} · {e.a.runs} since</span>
                  {:else if e && e.kind === 'none-since'}<span class="sub">changed {e.ago} · no runs since</span>
                  {:else}—{/if}
                </td>
                <td class="act">
                  <select class="psel" bind:value={copyTarget[keyOf(s)]} title="copy to project">
                    <option value="">copy to…</option>
                    {#each data.projects.filter((p) => p.path !== s.projectPath) as p (p.path)}<option value={p.path}>{p.name}</option>{/each}
                  </select>
                  <button class="mini" onclick={() => copyTo(s)} title="Copy this skill to the selected project (keeps the original)">Copy</button>
                  {#if !s.global}<button class="mini gl" onclick={() => moveToGlobal(s)} title="Move to ~/.claude so every project gets it (copies there, then removes it from this project)">→ Global</button>{/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>
    {#if flash}<div class="flash" class:err={flash[0] === '✗'}>{flash}</div>{/if}
    <div class="foot"><b>Copy</b> leaves the original in place. <b>→ Global</b> copies the skill to <code>~/.claude</code> then removes it from the source project. Both ask before overwriting an existing skill of the same name. <b>Per run</b> is the median cost, active time and actions of one run, sub-agents included. <b>Since edit</b> compares runs before and after the skill's file last changed, so you can see if an edit made it cheaper. <b>Used·30d</b> counts real invocations from your transcripts (matched by skill name) — a <span style="color:#F59E0B">never</span>-used skill still costs context every session; consider deleting it, and consider promoting a heavily-used project skill → Global.</div>
  </aside>
{/if}

<style>
  .drawer { --drawer-w: 960px; }
  .tools { display: flex; gap: 8px; align-items: center; margin: 0 14px 8px; }
  .tools .filter { margin: 0; flex: 1 1 auto; }
  .sortl { font-size: 10px; color: var(--color-text-tertiary); display: flex; gap: 5px; align-items: center; white-space: nowrap; }
  .run b { color: var(--color-text-primary); font-weight: 600; }
  .run .sub { display: block; font-size: 9.5px; color: var(--color-text-tertiary); margin-top: 2px; }
  .chg { margin-left: 4px; font-size: 9.5px; padding: 0 4px; border-radius: 4px; color: var(--color-text-secondary); }
  .chg.good { color: #10B981; background: #10B9811a; }
  .chg.bad { color: #F59E0B; background: #F59E0B1a; }
  .dim { color: var(--color-text-tertiary); font-weight: 400; }
  .hdr { display: flex; align-items: center; gap: 8px; }
  .intro { font-size: 11px; color: var(--color-text-secondary); line-height: 1.5; padding: 10px 14px 6px; }
  .intro code { font-family: var(--font-mono); font-size: 10px; }
  .filter { margin: 0 14px 8px; padding: 5px 9px; font-size: 12px; border-radius: 6px;
    border: 0.5px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-primary); }
  .body { flex: 1 1 auto; overflow: auto; padding: 0 8px 4px; }
  .muted { font-size: 11px; color: var(--color-text-tertiary); padding: 16px 14px; }
  .tbl { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  .tbl th { position: sticky; top: 0; text-align: left; font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.05em;
    color: var(--color-text-tertiary); font-weight: 600; padding: 6px; background: var(--color-background-primary); border-bottom: 0.5px solid var(--color-border-tertiary); }
  .tbl td { padding: 6px; border-bottom: 0.5px solid var(--color-border-tertiary); vertical-align: top; }
  .nm { font-weight: 600; color: var(--color-text-primary); white-space: nowrap; }
  .gtag { font-size: 8px; margin-left: 5px; padding: 1px 5px; border-radius: 999px; background: #10B9811f; color: #10B981; text-transform: uppercase; letter-spacing: .04em; vertical-align: middle; }
  .pj { color: var(--color-text-secondary); white-space: nowrap; }
  .sm { color: var(--color-text-secondary); line-height: 1.4; min-width: 170px; }
  .us { font-family: var(--font-mono); font-size: 10px; white-space: nowrap; color: var(--color-text-secondary); }
  .us.never { color: #F59E0B; }
  .ah { width: 1%; }
  .act { white-space: nowrap; display: flex; gap: 4px; align-items: center; }
  .psel { font-size: 10px; max-width: 110px; padding: 2px 4px; border-radius: 5px; border: 0.5px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-primary); }
  .mini { font-size: 10px; padding: 2px 7px; border-radius: 5px; cursor: pointer; border: 0.5px solid var(--color-border-secondary); background: var(--color-background-primary); color: var(--color-text-secondary); white-space: nowrap; }
  .mini:hover { border-color: var(--accent, #6366F1); }
  .mini.gl { color: #10B981; border-color: #10B98155; }
  .mini.gl:hover { background: #10B9811a; }
  .flash { font-size: 11px; padding: 8px 14px; color: #10B981; border-top: 0.5px solid var(--color-border-tertiary); }
  .flash.err { color: #EF4444; }
  .foot { font-size: 10px; color: var(--color-text-tertiary); line-height: 1.5; padding: 9px 14px; border-top: 0.5px solid var(--color-border-tertiary); }
  .foot code { font-family: var(--font-mono); font-size: 9.5px; }
</style>
