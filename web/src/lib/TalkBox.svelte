<script>
  // 🗣 Talk to Gander: one message about any of your projects. The bridge works
  // out which open session each part belongs to (POST /api/route); you check the
  // plan, fix a window or a word, and Send all (POST /api/route/send).
  // Voice reaches it too: a `gander-talk` window event with { text, plan?, results? }.
  import { onMount, onDestroy, tick } from 'svelte';
  import MicButton from './MicButton.svelte';

  let open = $state(false);
  let text = $state('');
  let phase = $state('idle');      // idle | planning | plan | sending | sent
  let err = $state('');
  let items = $state([]);          // [{ id, text, why, target, choices, pick, result }]
  let sessions = $state([]);
  let projects = $state([]);
  let ms = $state(0);
  let box = $state(null);
  let reqNo = 0;
  let voiceLine = $state(null);    // { text, mode }: what voice last asked, shown in the panel

  const SKIP = 'skip';
  const pickOf = (t) => (!t ? '' : t.kind === 'new' ? 'n:' + (t.cwd || '') : 's:' + (t.sessionId || ''));
  const shortName = (s) => String(s || '').trim();

  // The picker for one card: likely choices first (when unsure), every open
  // session, a new session in each project, and Skip.
  function optionsFor(it) {
    const choiceIds = new Set((it.target ? [] : it.choices || []).map((c) => c.sessionId));
    const likely = (it.target ? [] : it.choices || []).map((c) => {
      const s = sessions.find((x) => x.sessionId === c.sessionId);
      return { value: 's:' + c.sessionId, label: `${s && s.n ? s.n + ') ' : ''}${shortName(c.name || (s && s.name))}${c.title || (s && s.title) ? ' — ' + (c.title || s.title) : ''}` };
    });
    const openList = sessions.filter((s) => !choiceIds.has(s.sessionId)).map((s) => ({ value: 's:' + s.sessionId, label: `${s.n ? s.n + ') ' : ''}${shortName(s.name || s.project)}${s.title ? ' — ' + s.title : ''}` }));
    if (it.target && it.target.kind === 'session' && !sessions.some((s) => s.sessionId === it.target.sessionId)) {
      openList.unshift({ value: 's:' + it.target.sessionId, label: `${shortName(it.target.name || it.target.project)}${it.target.title ? ' — ' + it.target.title : ''}` });
    }
    const fresh = projects.map((p) => ({ value: 'n:' + p.cwd, label: `New session in ${p.name}` }));
    if (it.target && it.target.kind === 'new' && !projects.some((p) => p.cwd === it.target.cwd)) {
      fresh.unshift({ value: 'n:' + it.target.cwd, label: `New session in ${it.target.project || it.target.cwd}` });
    }
    return { likely, open: openList, fresh };
  }

  function labelFor(it) {
    if (it.pick === SKIP) return 'Skipped';
    const { likely, open, fresh } = optionsFor(it);
    const o = [...likely, ...open, ...fresh].find((x) => x.value === it.pick);
    return o ? o.label.replace(/^\d+\)\s*/, '').split(' — ')[0] : '';
  }

  function applyPlan(plan) {
    sessions = plan.sessions || [];
    projects = (plan.projects || []).filter((p) => p && p.cwd);
    ms = plan.ms || 0;
    items = (plan.items || []).map((it, i) => ({
      id: it.id || 'i' + (i + 1), text: it.text || '', why: it.why || '', target: it.target || null,
      choices: it.choices || [], pick: pickOf(it.target), result: null,
    }));
    err = items.length ? '' : 'Gander found nothing to send in that message.';
    phase = items.length ? 'plan' : 'idle';
  }

  async function planIt() {
    const t = text.trim();
    if (!t || phase === 'planning' || phase === 'sending') return;
    const my = ++reqNo;
    phase = 'planning'; err = ''; items = [];
    try {
      const r = await fetch('/api/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t }) });
      const j = await r.json().catch(() => null);
      if (my !== reqNo) return;
      if (!r.ok || !j || j.error || !j.ok) { phase = 'idle'; err = `Could not plan that: ${(j && j.error) || 'the bridge answered ' + r.status}.`; return; }
      applyPlan(j);
    } catch (_) {
      if (my !== reqNo) return;
      phase = 'idle'; err = 'Could not reach Gander. Check that the bridge is running.';
    }
  }

  const active = $derived(items.filter((it) => it.pick !== SKIP));
  const missing = $derived(active.filter((it) => !it.pick || !it.text.trim()).length);
  const canSend = $derived(phase === 'plan' && active.length > 0 && missing === 0);
  const blockMsg = $derived(!active.length ? 'Every part is skipped.' : missing ? `Pick a window for ${missing === 1 ? 'one part' : missing + ' parts'}.` : '');

  const done = () => { voiceLine = null; try { window.dispatchEvent(new CustomEvent('gander-talk-done')); } catch (_) {} };
  async function sendAll() {
    if (!canSend) return;
    done();
    const sendList = active.map((it) => (it.pick.startsWith('n:') ? { cwd: it.pick.slice(2), text: it.text.trim() } : { sessionId: it.pick.slice(2), text: it.text.trim() }));
    const order = active.map((it) => it.id);
    phase = 'sending'; err = '';
    try {
      const r = await fetch('/api/route/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: sendList }) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || j.error || !Array.isArray(j.results)) { phase = 'plan'; err = `Could not send: ${(j && j.error) || 'the bridge answered ' + r.status}.`; return; }
      showResults(order, j.results);
    } catch (_) { phase = 'plan'; err = 'Could not reach Gander. Nothing was sent.'; }
  }

  function showResults(order, results) {
    items = items.map((it) => {
      if (it.pick === SKIP) return { ...it, result: { kind: 'skip', msg: 'Skipped' } };
      const k = order.indexOf(it.id);
      return { ...it, result: describe(k >= 0 ? results[k] : null) };
    });
    phase = 'sent';
  }

  function describe(r) {
    if (!r) return { kind: 'err', msg: '✗ No answer for this part.' };
    if (r.error) return { kind: 'err', msg: '✗ ' + r.error };
    if (r.via === 'started') return { kind: 'ok', msg: '🚀 Started' };
    if (r.via !== 'queued' && r.instant) return { kind: 'ok', msg: '✅ Sent' };
    return { kind: 'queued', msg: '→ Queued: it gets it the next time that session finishes a step' };
  }

  function reset() {
    reqNo++; done();
    text = ''; items = []; err = ''; phase = 'idle'; ms = 0;
    tick().then(() => box && box.focus());
  }
  function cancel() { reset(); }

  function onBoxKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); planIt(); }
  }
  function toggle() {
    open = !open;
    if (open) tick().then(() => { if (box && (phase === 'idle')) box.focus(); });
  }
  function onWinKey(e) { if (open && e.key === 'Escape') { open = false; } }

  // Voice (and anything else) asks: { text, plan?, results? }
  function onTalk(e) {
    const d = (e && e.detail) || {};
    open = true;
    if (d.plan) {
      reqNo++;
      text = d.text || text;
      applyPlan(d.plan);
      if (Array.isArray(d.results) && phase === 'plan') {
        const order = items.filter((it) => it.pick !== SKIP).map((it) => it.id);
        showResults(order, d.results);
      }
      return;
    }
    if (d.text) { text = String(d.text); planIt(); }
    else tick().then(() => box && box.focus());
  }
  const onTalkSay = (e) => { const d = (e && e.detail) || {}; voiceLine = d.text ? { text: String(d.text), mode: d.mode || '' } : null; };
  onMount(() => { window.addEventListener('gander-talk', onTalk); window.addEventListener('gander-talk-say', onTalkSay); });
  onDestroy(() => { if (typeof window !== 'undefined') { window.removeEventListener('gander-talk', onTalk); window.removeEventListener('gander-talk-say', onTalkSay); } });
</script>

<svelte:window onkeydown={onWinKey} />

<div class="tb-wrap">
  <button class="select talk" class:on={open} onclick={toggle} aria-expanded={open} aria-haspopup="dialog" title="Talk to Gander: one message, any project">🗣 Talk</button>
  {#if open}
    <div class="tb-backdrop" onclick={() => (open = false)} role="presentation"></div>
    <div class="tb-panel" role="dialog" aria-label="Talk to Gander">
      <div class="tb-hd">
        <strong>🗣 Talk to Gander</strong>
        <button class="tb-x" onclick={() => (open = false)} aria-label="Close">✕</button>
      </div>
      {#if voiceLine}
        <div class="tb-voice" class:waiting={/^route-/.test(voiceLine.mode)} role="status">
          <span aria-hidden="true">🎙</span>
          <span>{voiceLine.text}{#if voiceLine.mode === 'route-confirm'}{' '}<b>Say yes or no.</b>{:else if voiceLine.mode === 'route-pick'}{' '}<b>Say its name, or first or second.</b>{/if}</span>
        </div>
      {/if}

      {#if phase === 'idle' || phase === 'planning'}
        <div class="tb-ask">
          <div class="tb-lblrow">
            <label class="tb-lbl" for="tb-text">Your message</label>
            <MicButton onappend={(t) => (text = (text ? text.trim() + ' ' : '') + t)} />
          </div>
          <textarea id="tb-text" bind:this={box} bind:value={text} rows="3" disabled={phase === 'planning'}
            placeholder="Say what you want done, for any project. Gander finds the right window." onkeydown={onBoxKey}></textarea>
          <div class="tb-row">
            {#if phase === 'planning'}
              <span class="tb-wait" role="status"><span class="tb-spin" aria-hidden="true"></span>Reading your sessions…</span>
            {:else}
              <span class="tb-hint">Enter to plan · Shift+Enter for a new line</span>
            {/if}
            <button class="tb-go" onclick={planIt} disabled={!text.trim() || phase === 'planning'}>{phase === 'planning' ? 'Planning…' : 'Plan it'}</button>
          </div>
        </div>
      {:else}
        <div class="tb-said" title={text}><span class="tb-lbl">You said</span> <span class="tb-saidtxt">{text}</span></div>
        <div class="tb-meta">{items.length} part{items.length === 1 ? '' : 's'}{ms ? ` · planned in ${(ms / 1000).toFixed(1)} s` : ''}</div>
        <ol class="tb-cards">
          {#each items as it, idx (it.id)}
            {@const opts = optionsFor(it)}
            {@const unsure = !it.pick}
            <li class="tb-card" class:unsure class:skip={it.pick === SKIP} class:ok={it.result && it.result.kind === 'ok'} class:queued={it.result && it.result.kind === 'queued'} class:bad={it.result && it.result.kind === 'err'}>
              <div class="tb-cardhd">
                <span class="tb-num" aria-hidden="true">{idx + 1}</span>
                <label class="tb-sr" for={'tb-pick-' + it.id}>Window for part {idx + 1}</label>
                <select id={'tb-pick-' + it.id} class="select tb-pick" bind:value={it.pick} disabled={phase !== 'plan'}>
                  {#if unsure}<option value="" disabled>Pick a window…</option>{/if}
                  {#if opts.likely.length}
                    <optgroup label="Likely">{#each opts.likely as o (o.value)}<option value={o.value}>{o.label}</option>{/each}</optgroup>
                  {/if}
                  {#if opts.open.length}
                    <optgroup label="Open windows">{#each opts.open as o (o.value)}<option value={o.value}>{o.label}</option>{/each}</optgroup>
                  {/if}
                  {#if opts.fresh.length}
                    <optgroup label="Start a new session">{#each opts.fresh as o (o.value)}<option value={o.value}>{o.label}</option>{/each}</optgroup>
                  {/if}
                  <option value={SKIP}>Skip this part</option>
                </select>
              </div>
              {#if unsure && phase === 'plan'}<div class="tb-flag">⚠ Which window?</div>{/if}
              <label class="tb-sr" for={'tb-text-' + it.id}>Text for part {idx + 1}</label>
              <textarea id={'tb-text-' + it.id} class="tb-part" rows="2" bind:value={it.text} disabled={phase !== 'plan' || it.pick === SKIP}></textarea>
              {#if it.why}<div class="tb-why">{it.why}</div>{/if}
              {#if it.result}<div class="tb-res" role="status">{it.result.msg}{#if it.result.kind !== 'skip' && labelFor(it)}{' '}<span class="tb-to">· {labelFor(it)}</span>{/if}</div>{/if}
            </li>
          {/each}
        </ol>
      {/if}

      {#if err}<div class="tb-err" role="alert">{err}</div>{/if}

      {#if phase === 'plan' || phase === 'sending'}
        <div class="tb-ft">
          <span class="tb-hint" aria-live="polite">{blockMsg}</span>
          <button class="tb-go ghost" onclick={cancel} disabled={phase === 'sending'}>Cancel</button>
          <button class="tb-go" onclick={sendAll} disabled={!canSend}>{phase === 'sending' ? 'Sending…' : 'Send all'}</button>
        </div>
      {:else if phase === 'sent'}
        <div class="tb-ft">
          <span class="tb-hint" role="status">{items.filter((x) => x.result && x.result.kind !== 'err' && x.result.kind !== 'skip').length} of {items.length} sent</span>
          <button class="tb-go" onclick={reset}>New message</button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .tb-wrap { position: relative; --talk: #0d9488; --talk-soft: color-mix(in srgb, #0d9488 14%, transparent); --warn: #d97706; }
  .talk.on { border-color: var(--talk); box-shadow: 0 0 0 2px var(--talk-soft); }
  .talk:focus-visible { box-shadow: 0 0 0 2px color-mix(in srgb, #0d9488 45%, transparent); }
  .tb-backdrop { position: fixed; inset: 0; z-index: 90; }
  .tb-panel { position: absolute; top: calc(100% + 8px); right: 0; z-index: 96; width: min(540px, calc(100vw - 24px)); max-height: 80vh; overflow: auto;
    display: flex; flex-direction: column; text-align: left;
    background: var(--color-background-primary); color: var(--color-text-primary);
    border: 0.5px solid var(--color-border-secondary); border-radius: var(--border-radius-lg);
    box-shadow: 0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 20px 60px rgba(0, 0, 0, 0.35); }
  .tb-hd { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; padding: 11px 14px;
    border-bottom: 0.5px solid var(--color-border-tertiary); font-size: 13px;
    background: linear-gradient(180deg, color-mix(in srgb, #0d9488 9%, var(--color-background-primary)), var(--color-background-primary)); }
  .tb-x { background: none; border: none; cursor: pointer; font-size: 14px; color: var(--color-text-tertiary); padding: 2px 4px; border-radius: 6px; }
  .tb-x:hover { color: var(--color-text-primary); background: var(--color-background-secondary); }
  .tb-ask { padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
  .tb-lblrow { display: flex; align-items: center; justify-content: space-between; }
  .tb-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-tertiary); }
  textarea { font: 13px/1.45 var(--font-sans); padding: 8px 10px; border-radius: var(--border-radius-md); width: 100%; box-sizing: border-box; resize: vertical;
    border: 0.5px solid var(--color-border-secondary); background: var(--color-background-secondary); color: var(--color-text-primary); }
  textarea:focus { outline: none; border-color: var(--talk); box-shadow: 0 0 0 2px var(--talk-soft); }
  textarea:disabled { opacity: 0.7; }
  .tb-row, .tb-ft { display: flex; align-items: center; gap: 8px; }
  .tb-row > :first-child, .tb-ft > :first-child { margin-right: auto; }
  .tb-ft { padding: 10px 14px; border-top: 0.5px solid var(--color-border-tertiary); position: sticky; bottom: 0; background: var(--color-background-primary); }
  .tb-hint { font-size: 11px; color: var(--color-text-tertiary); }
  .tb-wait { font-size: 12px; color: var(--color-text-secondary); display: inline-flex; align-items: center; gap: 7px; }
  .tb-spin { width: 11px; height: 11px; border-radius: 50%; border: 2px solid var(--talk-soft); border-top-color: var(--talk); }
  @media (prefers-reduced-motion: no-preference) { .tb-spin { animation: tbspin 0.8s linear infinite; } }
  @keyframes tbspin { to { transform: rotate(360deg); } }
  .tb-go { font: 600 12.5px/1.2 var(--font-sans); padding: 7px 16px; border-radius: var(--border-radius-md); cursor: pointer; border: none; white-space: nowrap;
    background: linear-gradient(180deg, #14a89b, #0d9488); color: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.18); }
  .tb-go:hover:not(:disabled) { background: linear-gradient(180deg, #17b8aa, #0f9f92); }
  .tb-go:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--color-background-primary), 0 0 0 4px #0d9488; }
  .tb-go:disabled { opacity: 0.45; cursor: default; }
  .tb-go.ghost { background: transparent; border: 0.5px solid var(--color-border-secondary); color: var(--color-text-secondary); font-weight: 500; box-shadow: none; }
  .tb-go.ghost:hover:not(:disabled) { border-color: var(--talk); color: var(--color-text-primary); }
  .tb-said { padding: 10px 14px 0; font-size: 12px; color: var(--color-text-secondary); display: flex; gap: 8px; align-items: baseline; min-width: 0; }
  .tb-said .tb-lbl { flex: 0 0 auto; white-space: nowrap; }
  .tb-saidtxt { min-width: 0; line-height: 1.4; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
  .tb-meta { padding: 2px 14px 0; font-size: 11px; color: var(--color-text-tertiary); }
  .tb-cards { list-style: none; margin: 0; padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 8px; }
  .tb-card { position: relative; padding: 10px 10px 9px 12px; border-radius: var(--border-radius-md); display: flex; flex-direction: column; gap: 6px;
    border: 0.5px solid var(--color-border-tertiary); background: var(--color-background-primary);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06), 0 4px 14px rgba(0, 0, 0, 0.05); border-left: 3px solid var(--talk); }
  .tb-card.unsure { border-left-color: var(--warn); background: color-mix(in srgb, #f59e0b 9%, var(--color-background-primary)); }
  .tb-card.skip { border-left-color: var(--color-border-secondary); opacity: 0.6; }
  .tb-card.ok { border-left-color: #10b981; }
  .tb-card.queued { border-left-color: #0ea5e9; }
  .tb-card.bad { border-left-color: #ef4444; background: color-mix(in srgb, #ef4444 7%, var(--color-background-primary)); }
  .tb-cardhd { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .tb-num { flex: 0 0 auto; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 700;
    background: var(--talk-soft); color: color-mix(in srgb, #0d9488 70%, var(--color-text-primary)); }
  .unsure .tb-num { background: color-mix(in srgb, #f59e0b 20%, transparent); color: color-mix(in srgb, #d97706 75%, var(--color-text-primary)); }
  .tb-pick { flex: 1 1 auto; min-width: 0; max-width: 100%; text-overflow: ellipsis; }
  .tb-pick:disabled { opacity: 0.8; cursor: default; }
  .tb-flag { font-size: 11.5px; font-weight: 600; color: color-mix(in srgb, #d97706 75%, var(--color-text-primary)); }
  .tb-part { font-size: 12.5px; padding: 6px 8px; }
  .tb-why { font-size: 11px; color: var(--color-text-tertiary); line-height: 1.35; }
  .tb-res { font-size: 12px; font-weight: 600; color: var(--color-text-primary); }
  .ok .tb-res { color: color-mix(in srgb, #059669 80%, var(--color-text-primary)); }
  .queued .tb-res { color: color-mix(in srgb, #0284c7 80%, var(--color-text-primary)); }
  .bad .tb-res { color: color-mix(in srgb, #dc2626 80%, var(--color-text-primary)); }
  .tb-to { font-weight: 400; color: var(--color-text-tertiary); }
  .tb-err { margin: 0 14px 10px; padding: 8px 10px; border-radius: var(--border-radius-md); font-size: 12px; color: color-mix(in srgb, #dc2626 75%, var(--color-text-primary));
    background: color-mix(in srgb, #ef4444 10%, transparent); border: 0.5px solid color-mix(in srgb, #ef4444 35%, transparent); }
  .tb-voice { display: flex; gap: 8px; align-items: baseline; margin: 10px 14px 0; padding: 8px 10px; border-radius: var(--border-radius-md); font-size: 12px; line-height: 1.4;
    background: var(--talk-soft); border: 0.5px solid color-mix(in srgb, #0d9488 35%, transparent); color: var(--color-text-primary); }
  .tb-voice.waiting { border-color: #0d9488; }
  .tb-voice b { font-weight: 600; }
  .tb-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
