'use strict';
// Gander task queue — queue goals per project; the bridge starts the next one
// the moment a slot frees. Turns Gander from "watch the agents" into "feed the
// agents": dump five tasks in, walk away, get pinged as they land.
//
// Scheduling rules (deliberately conservative):
//   - at most `maxSlots` queue-started sessions run at once (default 2)
//   - never two queue tasks in the SAME project at once (repo conflicts)
//   - never start a queue task in a project that already has a busy session
//     (yours or another task's) — it would fight over the working tree
//
// Runner: Gander Dispatch when it's enabled (precise completion via the turn
// result; the hosted session is stopped once its task finishes), otherwise the
// classic terminal launch (completion inferred from the session registry: the
// launched session's root tile going idle/closed marks the task done).
//
// The engine is dependency-injected (deps.now/agents/dispatch/start) so the
// scheduling logic is unit-testable without spawning anything.

const fs = require('fs');
const path = require('path');

const QUEUE_FILE = process.env.AOC_QUEUE_FILE || path.join(__dirname, 'aoc-queue.json');
const WORKING = new Set(['thinking', 'coding', 'running', 'reading', 'testing', 'spawning', 'searching', 'awaiting']);
const START_GRACE_MS = 5 * 60 * 1000;    // terminal launch: no session appeared in time -> failed
const MIN_RUN_MS = 20 * 1000;            // ignore idle tiles in the first moments after launch

let items = [];                          // [{ id, cwd, project, prompt, status, createdAt, startedAt, doneAt, sessionId, runner, error, wtPath, branch, merge, afterId, gate, gateCmd, testOut }]
let seq = 1;
let cfgState = { enabled: true, maxSlots: 2, worktrees: false, testGate: true, review: false };

function projectFromCwd(cwd) {
  const parts = String(cwd || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : 'unknown';
}
function keyOf(p) { return path.resolve(String(p || '')).toLowerCase(); }

// ── persistence ──────────────────────────────────────────────────────────────
function save() {
  try { fs.writeFileSync(QUEUE_FILE, JSON.stringify({ seq, cfg: cfgState, items }, null, 2)); } catch (_) {}
}
function load() {
  try {
    const j = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
    items = Array.isArray(j.items) ? j.items : [];
    seq = Number(j.seq) || (items.reduce((m, i) => Math.max(m, i.id), 0) + 1);
    if (j.cfg) cfgState = { enabled: j.cfg.enabled !== false, maxSlots: Math.max(1, Math.min(8, Number(j.cfg.maxSlots) || 2)), worktrees: !!j.cfg.worktrees, testGate: j.cfg.testGate !== false, review: !!j.cfg.review };
    // a bridge restart orphans anything that was mid-flight — requeue it
    // ('gating' items keep their status: tick restarts the test run, since the
    // started flag lives only in memory)
    for (const it of items) if (it.status === 'running') { it.status = 'queued'; it.startedAt = null; it.sessionId = null; it.runner = null; }
  } catch (_) {}
}
load();

// ── public API ───────────────────────────────────────────────────────────────
// source: who asked ('claude.ai' for the connector). proposed: true parks it as
// 'proposed' until a person accepts it in the rail; nothing starts it before that.
function add({ cwd, prompt, afterId, doneWhen, source, proposed }) {
  if (!cwd || !String(prompt || '').trim()) return { error: 'cwd and prompt required' };
  const it = {
    id: seq++, cwd: String(cwd), project: projectFromCwd(cwd), prompt: String(prompt).trim().slice(0, 4000),
    status: proposed ? 'proposed' : 'queued', createdAt: Date.now(), startedAt: null, doneAt: null, sessionId: null, runner: null, error: null,
  };
  if (source) it.source = String(source).slice(0, 40);
  if (afterId) it.afterId = Number(afterId);   // chain: don't start until #afterId lands
  if (doneWhen && String(doneWhen).trim()) it.doneWhen = String(doneWhen).trim().slice(0, 500);   // KC2: preregistered success
  if (arguments[0].group) { it.group = String(arguments[0].group); it.candK = Number(arguments[0].candK) || 1; it.candN = Number(arguments[0].candN) || 1; it.candidate = true; }   // KC3: one of N competing attempts
  items.push(it);
  save();
  return { ok: true, item: it };
}

function action(id, what, extra) {
  const it = items.find((x) => x.id === Number(id));
  if (what === 'clear-done') { items = items.filter((x) => x.status === 'queued' || x.status === 'running' || x.status === 'proposed'); save(); return { ok: true }; }
  if (!it) return { error: 'no such task' };
  if (what === 'cancel') {
    if (it.status === 'running') return { error: 'already running — stop its session from the tile instead' };
    if (it.status === 'queued' || it.status === 'proposed') { it.status = 'cancelled'; it.doneAt = Date.now(); save(); }
    return { ok: true, item: it };
  }
  if (what === 'accept') {
    if (it.status !== 'proposed') return { error: 'task is not waiting for your OK' };
    it.status = 'queued'; it.acceptedAt = Date.now(); save();
    return { ok: true, item: it };
  }
  if (what === 'approve' || what === 'request-changes') {
    // review-before-merge decision; the next tick lands it (merge) or keeps the
    // branch + queues a follow-up carrying your note
    if (it.status !== 'review') return { error: 'task is not waiting for review' };
    it.reviewDecision = what === 'approve' ? 'approve' : 'changes';
    it.reviewNote = String((extra && extra.note) || '').trim().slice(0, 2000);
    save(); return { ok: true, item: it };
  }
  if (what === 'retry') {
    if (it.status === 'running' || it.status === 'queued' || it.status === 'gating' || it.status === 'review' || it.status === 'proposed') return { error: 'task is not finished' };
    // the failed attempt's spend is real money — keep it, or a task that took three
    // tries would show only the cost of the last one
    it.priorCostUSD = (Number(it.priorCostUSD) || 0) + (Number(it.costUSD) || 0);
    it.costUSD = 0; it.attempts = (Number(it.attempts) || 1) + 1;
    it.status = 'queued'; it.startedAt = null; it.doneAt = null; it.sessionId = null; it.runner = null; it.error = null;
    it.gate = null; it.gateCmd = null; it.testOut = null; it.wtPath = null; it.branch = null; it.merge = null;
    save(); return { ok: true, item: it };
  }
  if (what === 'retry-context') {
    // re-queue as a NEW task with the failure baked into the prompt, so the
    // second attempt starts knowing what sank the first one
    if (it.status === 'running' || it.status === 'queued' || it.status === 'gating' || it.status === 'review') return { error: 'task is not finished' };
    const ctx = [
      it.error ? `It failed with: ${it.error}` : null,
      it.testOut ? `Test output (tail):\n${it.testOut.slice(-1500)}` : null,
      it.merge && /CONFLICT|kept/i.test(it.merge) ? `Merge status: ${it.merge}` : null,
    ].filter(Boolean).join('\n\n');
    const r = add({ cwd: it.cwd, prompt: `${it.prompt}\n\n(Retry — a previous attempt did not land.${ctx ? '\n' + ctx : ''}\nFix the cause this time.)` });
    if (r.ok) {
      r.item.retryOf = it.id;
      r.item.attempts = (Number(it.attempts) || 1) + 1;
      r.item.priorCostUSD = (Number(it.priorCostUSD) || 0) + (Number(it.costUSD) || 0);
      save();
    }
    return r;
  }
  if (what === 'remove') { items = items.filter((x) => x !== it || x.status === 'running' || x.status === 'review'); save(); return { ok: true }; }
  return { error: 'unknown action' };
}

let lastPaused = false;   // set by tick — plan rate-limited, holding new starts
function list() { return { enabled: cfgState.enabled, maxSlots: cfgState.maxSlots, worktrees: cfgState.worktrees, testGate: cfgState.testGate, review: cfgState.review, paused: lastPaused, items: items.slice().sort((a, b) => b.id - a.id) }; }
// Per-task cost. The bridge's usage sampler (every 30 s) knows what each session
// has spent; a task's session is its spend. Stamped while it runs and kept after
// it finishes. costUSD = this attempt; priorCostUSD = earlier attempts.
function setCosts(bySession) {
  if (!bySession) return 0;
  let changed = 0;
  for (const it of items) {
    if (!it.sessionId) continue;
    const s = bySession[it.sessionId];
    if (!s || !(s.costUSD >= 0)) continue;
    const c = Math.round(s.costUSD * 10000) / 10000;
    if (c !== it.costUSD) { it.costUSD = c; changed++; }
  }
  if (changed) save();
  return changed;
}
function setConfig(c) {
  if (c && c.enabled !== undefined) cfgState.enabled = !!c.enabled;
  if (c && c.maxSlots !== undefined) cfgState.maxSlots = Math.max(1, Math.min(8, Number(c.maxSlots) || 2));
  if (c && c.worktrees !== undefined) cfgState.worktrees = !!c.worktrees;
  if (c && c.testGate !== undefined) cfgState.testGate = !!c.testGate;
  if (c && c.review !== undefined) cfgState.review = !!c.review;
  save();
  return { ok: true, enabled: cfgState.enabled, maxSlots: cfgState.maxSlots, worktrees: cfgState.worktrees, testGate: cfgState.testGate, review: cfgState.review };
}

// ── the scheduler ────────────────────────────────────────────────────────────
// deps = {
//   now: () => ms,
//   agents: () => [{root, cwd, state, sessionId, closed, createdAt, updatedAt}],  // live registry
//   dispatchEnabled: () => bool,
//   dispatchGet: (sessionId) => { busy, lastResult, exited } | null,
//   dispatchList: () => [{ key, sessionId }],
//   startDispatch: (item) => { ok, key } | { error },
//   startTerminal: (item) => { ok } | { error },
//   onDone: (item) => {},      // notify (feed/ambient/telegram)
//   stopDispatch: (sessionId) => {},
// }
function tick(deps) {
  if (!cfgState.enabled) return { started: 0, finished: 0 };
  const now = deps.now();
  let started = 0, finished = 0;
  // worktree tasks: on any completion, the BRIDGE merges the task branch back
  // into the main tree (single-committer) and records the human-readable result
  const finishWt = (it, opts) => {
    // KC3 candidates NEVER auto-merge — each competing attempt keeps its branch
    // so you can compare the ones whose tests passed and merge the winner.
    const o = it.candidate ? { ...opts, noMerge: true } : opts;
    if (it.wtPath && deps.wt) { try { it.merge = deps.wt.finish(it, o); } catch (e) { it.merge = 'merge error: ' + (e.message || e); } }
  };
  // Settle a task. A SUCCESSFUL worktree task first passes through the test
  // gate ('gating'): the bridge runs the project's tests inside the worktree
  // before merging — green merges, red keeps the branch. Failed tasks skip the
  // gate (their leftovers still merge so no work is ever lost).
  // Review-before-merge (queue setting): a green worktree branch is HELD —
  // snapshot its leftovers into a commit, park it as 'review', and let the rail
  // show the diff with Approve / Request changes. Candidates are never held
  // (they keep their branches regardless).
  const holdForReview = (it) => {
    if (!(cfgState.review && it.wtPath && !it.candidate)) return false;
    it.status = 'review'; it.error = null; it.reviewAt = deps.now(); it.reviewDecision = null; it.reviewNote = null;
    try { if (deps.wt && deps.wt.snapshot) deps.wt.snapshot(it); } catch (_) {}
    save();
    try { if (deps.onReview) deps.onReview(it); } catch (_) {}
    return true;
  };
  const settle = (it, ok, errMsg) => {
    if (ok && it.wtPath && cfgState.testGate && deps.gate) { it.status = 'gating'; it.error = null; return; }
    if (ok && holdForReview(it)) return;
    it.status = ok ? 'done' : 'failed';
    it.error = ok ? null : errMsg;
    it.doneAt = now; finished++;
    finishWt(it);
    try { deps.onDone(it); } catch (_) {}
  };

  // 1) settle running items
  for (const it of items) {
    if (it.status !== 'running') continue;
    if (it.runner === 'dispatch') {
      // resolve the session id once dispatch has seen system/init
      if (!it.sessionId && it.key) {
        const d = (deps.dispatchList() || []).find((s) => s.key === it.key);
        if (d && d.sessionId) it.sessionId = d.sessionId;
      }
      const s = it.sessionId ? deps.dispatchGet(it.sessionId) : (it.key ? { stillStarting: true } : null);
      if (s && s.lastResult && !s.busy) {
        try { deps.stopDispatch(it.sessionId); } catch (_) {}
        settle(it, !!s.lastResult.ok, 'turn ended with an error');
      } else if (!s || s.exited) {
        // process died (or never registered) without a result
        if (!s && it.startedAt && now - it.startedAt > START_GRACE_MS) settle(it, false, 'dispatch session ended without a result');
        else if (s && s.exited && !s.lastResult) settle(it, false, 'dispatch session exited early');
      }
    } else {
      // terminal runner: watch the registry for the session this launch produced
      // (a worktree task's session reports the WORKTREE path as its cwd)
      const runKey = keyOf(it.wtPath || it.cwd);
      const mine = (deps.agents() || []).filter((a) => a.root && a.cwd && keyOf(a.cwd) === runKey && (a.createdAt || 0) >= (it.startedAt || 0) - 15000);
      if (!mine.length) {
        if (now - (it.startedAt || now) > START_GRACE_MS) settle(it, false, 'no session appeared (is claude on PATH? trust prompt?)');
      } else {
        const active = mine.some((a) => WORKING.has(a.state));
        const settled = now - (it.startedAt || now) > MIN_RUN_MS && !active;
        if (settled) {
          const anyError = mine.some((a) => a.state === 'error');
          it.sessionId = it.sessionId || (mine[0] && mine[0].sessionId) || null;
          settle(it, !anyError, 'session ended in error state');
        }
      }
    }
  }

  // 1c) review decisions made in the rail / queue panel (queue.action)
  for (const it of items) {
    if (it.status !== 'review' || !it.reviewDecision) continue;
    if (it.reviewDecision === 'approve') {
      it.status = 'done'; it.error = null; it.doneAt = now; finished++;
      finishWt(it);
    } else {
      it.status = 'failed'; it.error = 'changes requested' + (it.reviewNote ? ': ' + it.reviewNote : ''); it.doneAt = now; finished++;
      finishWt(it, { noMerge: true });
      it.merge = `branch ${it.branch} kept for the follow-up`;
      // the follow-up starts from the kept branch and carries your note
      const fu = add({ cwd: it.cwd, prompt: `${it.prompt}

(Review feedback on the previous attempt — its branch ${it.branch} is kept. First run:  git merge ${it.branch}  to bring that work in, then address this feedback:
${it.reviewNote || '(no note given — ask on the board if unclear)'})`, doneWhen: it.doneWhen });
      if (fu.ok) it.followUpId = fu.item.id;
    }
    save();
    try { deps.onDone(it); } catch (_) {}
  }

  // 1b) start test gates for freshly-settled items (also re-fires after a
  // bridge restart, since _gateStarted lives only in memory)
  for (const it of items) {
    if (it.status !== 'gating' || it._gateStarted || !deps.gate) continue;
    it._gateStarted = true;
    try {
      deps.gate(it, (g) => {
        g = g || { skipped: true };
        it.gateCmd = g.cmd || null;
        if (g.failed) {
          it.gate = 'failed';
          it.status = 'failed';
          it.error = 'tests failed in the worktree' + (g.cmd ? ` (${g.cmd})` : '');
          it.testOut = String(g.output || '').slice(-3000);
          it.doneAt = deps.now();
          finishWt(it, { noMerge: true });   // keep the branch — nothing broken lands
        } else {
          it.gate = g.skipped ? 'skipped' : 'passed';
          if (holdForReview(it)) return;
          it.status = 'done'; it.error = null; it.doneAt = deps.now();
          finishWt(it);
        }
        save();
        try { deps.onDone(it); } catch (_) {}
      });
    } catch (e) {
      // a broken gate never blocks the merge
      it.gate = 'skipped'; it.status = 'done'; it.doneAt = now; finished++;
      finishWt(it);
      try { deps.onDone(it); } catch (_) {}
    }
  }

  // 2) fill free slots — but hold if the plan is rate-limited (KC4 adaptive
  // scheduling): don't start new work into a rejected window, just wait it out.
  // Running tasks still settle above; this only gates NEW starts.
  const paused = deps.paused ? !!deps.paused() : false;
  lastPaused = paused;
  const running = items.filter((it) => it.status === 'running');
  let free = paused ? 0 : cfgState.maxSlots - running.length;
  if (free <= 0) return { started, finished, paused };
  const busyProjects = new Set(running.map((it) => keyOf(it.cwd)));
  // any busy session in a project blocks queue starts there (don't fight a human's session)
  for (const a of (deps.agents() || [])) {
    if (a.root && a.cwd && WORKING.has(a.state) && !a.closed) busyProjects.add(keyOf(a.cwd));
  }
  for (const it of items) {
    if (free <= 0) break;
    if (it.status !== 'queued') continue;
    // chained task: wait for its dependency to land; a dead dependency fails it
    if (it.afterId) {
      const dep = items.find((x) => x.id === it.afterId);
      if (dep && (dep.status === 'queued' || dep.status === 'running' || dep.status === 'gating' || dep.status === 'review')) continue;
      if (dep && dep.status !== 'done') {
        it.status = 'failed'; it.error = `dependency #${dep.id} ${dep.status}`; it.doneAt = now; finished++;
        try { deps.onDone(it); } catch (_) {}
        continue;
      }
    }
    const k = keyOf(it.cwd);
    // worktree mode: each task gets its own tree, so the one-per-project rule
    // (and the don't-fight-a-human rule) don't apply — the trees can't collide.
    let usedWt = false;
    if ((cfgState.worktrees || it.candidate) && deps.wt) {   // candidates always run isolated
      const w = deps.wt.start(it);
      if (w && w.ok) { it.wtPath = w.wtPath; it.branch = w.branch; usedWt = true; }
      else { it.merge = null; it.wtNote = (w && w.error) || 'worktree unavailable'; }   // not a repo etc. → shared-tree rules below
    }
    if (!usedWt && busyProjects.has(k)) continue;
    const useDispatch = deps.dispatchEnabled();
    const r = useDispatch ? deps.startDispatch(it) : deps.startTerminal(it);
    if (r && r.ok) {
      it.status = 'running'; it.startedAt = now; it.runner = useDispatch ? 'dispatch' : 'terminal';
      if (useDispatch && r.key) it.key = r.key;
      if (!usedWt) busyProjects.add(k);
      free--; started++;
    } else {
      it.status = 'failed'; it.error = (r && r.error) || 'could not start'; it.doneAt = now;
      finishWt(it);   // clean up the worktree we just created
      try { deps.onDone(it); } catch (_) {}
    }
  }
  if (started || finished) save();
  return { started, finished };
}

module.exports = { add, action, list, setConfig, setCosts, tick, _test: { load, save, items: () => items, reset: () => { items = []; seq = 1; cfgState = { enabled: true, maxSlots: 2, worktrees: false, testGate: true, review: false }; } } };
