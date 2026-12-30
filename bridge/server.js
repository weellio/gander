#!/usr/bin/env node
// Agent Ops Center — minimal bridge server (zero dependencies).
//
// Serves the dashboard and exposes a tiny event API so an orchestrator
// (Claude Code, a script, or a human) can push agent lifecycle events that
// the dashboard renders live. The stream-json auto-parser (parser.js) will
// later POST to the same /api/event endpoint; for now events are pushed by hand.
//
//   node bridge/server.js --port 3131
//
// API:
//   GET  /api/state           -> { agents: [...] }   (dashboard polls this)
//   POST /api/event           -> upsert/remove an agent, body is JSON:
//        { agentId, name?, shirt?, state?, detail?, parentId?, log?, remove? }
//   POST /api/reset           -> clear the registry
//
// Static files are served from ../dashboard.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const readline = require('readline');
const { createParser } = require('./parser.js');
const https = require('https');
const license = require('./license.js');
const projects = require('./projects.js');
const git = require('./git.js');
const peers = require('./peers');
const router = require('./router');   // Talk to Gander: one message, split to the right windows        // Claude Code session registry + cross-session inbox delivery
const floor = require('./floor');        // the floor at a glance: rows, Telegram text, /status + /poke, idle alerts
const teams = require('./teams');        // Agent Teams files (~/.claude/teams + ~/.claude/tasks), experimental
const codex = require('./codex');        // OpenAI Codex (CLI + Desktop) sessions, read from $CODEX_HOME
const subagents = require('./subagents'); // sub-agent names + spend, read from ~/.claude/projects/**/subagents
const version = require('./version');    // is the CLI Gander launches out of date?
const sessionmeta = require('./sessionmeta'); // title / mode / artifacts / files, from the transcript
const usage = require('./usage.js');
const github = require('./github.js');
const configmgr = require('./configmgr.js');
const history = require('./history.js');
const routines = require('./routines.js');
const projKeyOf = projects.keyOf;   // module ref (snapshot() has a local `projects` that shadows it)
const health = require('./health.js');
const setupcheck = require('./setupcheck.js');
const gpu = require('./gpu.js');
const collisions = require('./collisions.js');
const quiet = require('./quiet.js');
const lull = require('./lull.js');
const planshare = require('./planshare.js');
const memhealth = require('./memhealth.js');
const guardDetail = require('./guard-detail.js');
const away = require('./away.js');
const ctxbreak = require('./ctxbreak.js');
const guard = require('./guard.js');
const permlearn = require('./permlearn.js');
const transcript = require('./transcript.js');
const search = require('./search.js');
const dispatch = require('./dispatch.js');
const queue = require('./queue.js');
const board = require('./board.js');
const digest = require('./digest.js');
const replay = require('./replay.js');
const fleet = require('./fleet.js');
const cacheMath = require('./cache.js'); // prompt-cache prices, cold-cache state, cost to wake
const mod = require('./mod.js');       // gander-feed mod (Claude Code 2.1.287+ in-process hooks): exact per-session telemetry
const terminal = require('./terminal.js'); // how a terminal window is opened per platform (pure; the quoting is tested)
const datasets = require('./datasets.js'); // row-shaped datasets: /api/datasets, the MCP connector's tools, the dashboard data pack
const autostart = require('./autostart.js'); // keep the bridge running: a 5-minute OS keeper that runs launch.js
const sources = require('./sources.js');   // external sources: every API / site / feed a project talks to, from its own files
const sourcesStore = sources.createStore(process.env.AOC_SOURCES_FILE || path.join(__dirname, 'aoc-sources.json'));
function sourceProjects() { return sources.pickProjects(projects.discover(), os.homedir()); }
const mcp = require('./mcp.js');       // Gander as a connector: read-only MCP server at /mcp (claude.ai, Desktop, Claude Code)
const tunnel = require('./tunnel.js'); // cloudflared quick tunnel: a public https door for claude.ai's connector
const desktop = require('./desktop.js');
const patterns = require('./patterns.js');
const lessons = require('./lessons.js');
const forensics = require('./forensics.js');
const procsMod = require('./procs.js');
const STARTED = Date.now();
let eventsReceived = 0;

const argPort = (() => {
  const i = process.argv.indexOf('--port');
  if (i !== -1) return parseInt(process.argv[i + 1], 10) || 3131;
  return parseInt(process.env.AOC_PORT, 10) || 3131;   // documented env knob (launch.js also passes it as --port)
})();

const DASHBOARD_DIR = path.join(__dirname, '..', 'dashboard');
const DIST_DIR = path.join(DASHBOARD_DIR, 'dist');
// Serve the built Svelte app from dashboard/dist when present; otherwise fall
// back to the legacy static dashboard. Lets the migration land incrementally.
function webRoot() {
  try { return fs.existsSync(path.join(DIST_DIR, 'index.html')) ? DIST_DIR : DASHBOARD_DIR; } catch (_) { return DASHBOARD_DIR; }
}

// ── In-memory agent registry ────────────────────────────────────────────────
/** @type {Map<string, object>} */
const agents = new Map();
const VALID_STATES = ['idle', 'thinking', 'coding', 'spawning', 'reading', 'error', 'testing', 'done', 'awaiting'];

// Hurricane-style naming: nameless "general-purpose" workers get a friendly name,
// cycling A→Z (Andy, Bo, Cleo … Xander, Yogesh, Zephyr) then wrapping around.
const HNAMES = [
  ['Andy', 'Amara', 'Aaron'], ['Bo', 'Bianca', 'Ben'], ['Cleo', 'Cody', 'Cara'],
  ['Dana', 'Dmitri', 'Dee'], ['Eve', 'Eli', 'Esme'], ['Fay', 'Felix', 'Fern'],
  ['Gina', 'Gus', 'Greta'], ['Hank', 'Hana', 'Hugo'], ['Iris', 'Ivan', 'Ines'],
  ['Joe', 'Jada', 'Jonah'], ['Kit', 'Kira', 'Karl'], ['Leon', 'Lila', 'Larry'],
  ['Mae', 'Milo', 'Mara'], ['Nina', 'Ned', 'Noor'], ['Omar', 'Olive', 'Otis'],
  ['Pia', 'Pete', 'Priya'], ['Quinn', 'Quincy', 'Qadir'], ['Rosa', 'Ray', 'Remy'],
  ['Sue', 'Sami', 'Sage'], ['Tom', 'Tara', 'Theo'], ['Uma', 'Uri', 'Una'],
  ['Vera', 'Vince', 'Vida'], ['Wendy', 'Walt', 'Wren'], ['Xander', 'Xia', 'Xavi'],
  ['Yogesh', 'Yara', 'Yusuf'], ['Zephyr', 'Zoe', 'Zane'],
];
let hurricaneIdx = 0;
function isGeneric(name) { return !name || /^(general[-\s]?purpose|subagent|sub-|agent-)/i.test(String(name)); }
function nextHurricane() { const list = HNAMES[hurricaneIdx % 26]; hurricaneIdx++; return list[Math.floor(Math.random() * list.length)]; }

// Rolling activity feed (newest-first ring buffer) for the event ticker / error spotlight.
const feed = [];
function pushFeed(e) {
  feed.unshift(e); if (feed.length > 300) feed.length = 300;
  // The feed keeps 300 entries, and a busy night pushes the early ones out before
  // anyone is back to read them. The away summary only needs the turning points,
  // so those go to a longer log of their own.
  // (guard + collision lines have their own counters on the card; as "failed" they were counted twice)
  if (e && e.agentId !== 'guard' && e.agentId !== 'collision' && (e.error || e.state === 'done' || e.state === 'error' || e.state === 'awaiting' || e.state === 'idle')) {
    awayLog.unshift(e); if (awayLog.length > 2000) awayLog.length = 2000;
  }
}
const awayLog = [];

// Persist the registry so a bridge restart doesn't lose the picture. Entries
// older than 12h are dropped on load (stale sessions from long-gone runs).
const REG_FILE = process.env.AOC_REGISTRY_FILE || path.join(__dirname, 'aoc-registry.json');   // tests point this at a scratch file so their agents never reach the real floor
// inbox tokens the hooks reported, kept so a restart can still reach resting windows (beside the registry, so tests stay in their scratch dir)
peers.persistTo(process.env.AOC_INBOX_FILE || path.join(path.dirname(REG_FILE), 'aoc-inbox.json'));
let saveTimer = null;
function saveRegistry() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(REG_FILE, JSON.stringify(Array.from(agents.values()))); } catch (_) {}
  }, 500);
}
(function loadRegistry() {
  try {
    const arr = JSON.parse(fs.readFileSync(REG_FILE, 'utf8'));
    const cutoff = Date.now() - 12 * 3600 * 1000;
    for (const a of arr) if ((a.updatedAt || 0) >= cutoff) agents.set(String(a.id), a);
  } catch (_) {}
})();

// 🏙 The day's building log: one ROOM per agent seen today, with only its state
// changes (no prompts, commands or file names). The Tower view and its time-lapse
// are drawn from it. Tests get an in-memory log unless they name a file.
const daylog = require('./daylog.js');
const dayLog = daylog.createLog(process.env.AOC_DAYLOG_FILE || (process.env.AOC_CONFIG_FILE ? '' : path.join(__dirname, 'aoc-daylog.json')));
for (const a of agents.values()) { try { dayLog.note(a, Date.now()); } catch (_) {} }
process.on('exit', () => { try { dayLog.flush(); } catch (_) {} });   // a restart must not lose the last few seconds
const backfillTried = new Set();
// Sessions that worked on `day` before this bridge was watching them: rebuild
// their rooms from the transcripts, once each (replay.build is a file parse, no model call).
async function towerBackfill(day) {
  const h = await history.list({});
  const list = Array.isArray(h) ? h : (h && (h.sessions || h.items)) || [];
  const start = new Date(day + 'T00:00:00').getTime(), end = start + 86400000;
  let added = 0, built = 0;
  for (const s of list) {
    const last = Date.parse(s.lastActive || '') || 0;
    const first = Date.parse(s.startedAt || '') || last;
    if (!s.sessionId || last < start || first >= end) continue;
    const id = 'sess:' + s.sessionId;
    if (backfillTried.has(day + id) || !dayLog.needs(day, id)) continue;
    backfillTried.add(day + id);
    if (++built > 16) break;
    try { added += dayLog.backfill(day, daylog.fromReplay(await replay.build(s.sessionId), day)); } catch (_) {}
  }
  if (added) dayLog.flush();   // a rebuild is slow to redo: write it down at once
  return added;
}

// Per-project mute list (the per-project "opt-in" control): hook events from a
// muted project are dropped. Persisted so the choice survives bridge restarts.
const MUTE_FILE = path.join(__dirname, 'aoc-mutes.json');
let muted = new Set();
try { muted = new Set(JSON.parse(fs.readFileSync(MUTE_FILE, 'utf8'))); } catch (_) {}
function saveMutes() { try { fs.writeFileSync(MUTE_FILE, JSON.stringify([...muted])); } catch (_) {} }

// Derive a friendly project name from a session's working directory.
function projectFromCwd(cwd) {
  if (!cwd) return 'unknown';
  const parts = String(cwd).split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : 'unknown';
}

// ── Operator command queue ───────────────────────────────────────────────────
// The dashboard queues commands for a running session; they're delivered through
// the Claude Code hook RETURN CHANNEL: a 'message' is injected when the agent's
// Stop hook fires (decision:block), a 'stop' denies the next tool (PreToolUse).
const commands = new Map(); // sessionId -> [{ id, type, text, ts }]
let cmdSeq = 1;
function queueCommand(sessionId, type, text) {
  if (!sessionId) return { error: 'sessionId required' };
  if (!['message', 'stop'].includes(type)) return { error: 'type must be message|stop' };
  const q = commands.get(sessionId) || [];
  const cmd = { id: cmdSeq++, type, text: String(text || ''), ts: Date.now() };
  q.push(cmd);
  commands.set(sessionId, q);
  return { ok: true, queued: cmd };
}
function takeCommand(sessionId, predicate) {
  const q = commands.get(sessionId);
  if (!q || !q.length) return null;
  const i = q.findIndex(predicate);
  if (i === -1) return null;
  const [cmd] = q.splice(i, 1);
  if (!q.length) commands.delete(sessionId);
  return cmd;
}

// ── Telegram alerts (optional) ───────────────────────────────────────────────
// When a session enters the "awaiting" state (Claude needs your input), ping
// Telegram so you can reply from the dashboard while away. Configure via env
// AOC_TG_TOKEN / AOC_TG_CHAT / AOC_DASH_URL, or bridge/aoc-config.json:
//   { "telegramToken": "...", "telegramChatId": "...", "dashboardUrl": "https://..." }
const CFG_FILE = process.env.AOC_CONFIG_FILE || path.join(__dirname, 'aoc-config.json');   // tests point this at a scratch file so they never flip the real settings
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch (_) {}
// Live-updatable Telegram config (settable from the dashboard via /api/telegram-config).
const tg = {
  token: process.env.AOC_TG_TOKEN || cfg.telegramToken || '',
  chat: process.env.AOC_TG_CHAT || cfg.telegramChatId || '',
  dash: process.env.AOC_DASH_URL || cfg.dashboardUrl || `http://localhost:${argPort}/`,
};
function saveConfig() { try { fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2)); } catch (_) {} }

// ── Gander as a connector: datasets + a read-only MCP endpoint ──
datasets.init({
  usage, subagents, forensics, digest, history, queue, projects,
  sources: () => sourcesStore.view(sourceProjects()),
  getAgents: () => Array.from(agents.values()),
  priceFor: (m) => usage.rateFor(m, cfg.pricing || {}),
  feeds: (sid) => mod.forSession(sid),
  needsYou: () => needsYouRows(),
  planShare: () => planshare.report(planShare),
  wake: async () => {
    const u = await usage.summaryAsync();
    const now = Date.now();
    const open = new Map();
    for (const a of agents.values()) { if (a.root && !a.closed) { const sid = sidOf(a); if (sid) open.set(sid, { id: a.id, name: a.name || a.project || '', state: a.state }); } }
    return cacheMath.wakeList(u.bySession, { now, days: 2, perPct: planUsdPerPct(u, now), open });
  },
});
// Everything waiting on a person, one row each, oldest first: the 🔔 rail as data
// (for the connector, so claude.ai or Claude Duet can say what needs you).
function needsYouRows(now = Date.now()) {
  const rows = [];
  const add = (kind, o) => rows.push({ kind, project: o.project || '', name: o.name || '', sessionId: o.sessionId || '', text: String(o.text || '').slice(0, 300), detail: String(o.detail || '').slice(0, 600), since: o.since || null });
  let perms = [];
  try { perms = dispatch.pendingList().concat(hookPermPendingList()); } catch (_) {}
  const permBySid = new Map();
  for (const pm of perms) if (pm.sessionId && !permBySid.has(pm.sessionId)) permBySid.set(pm.sessionId, pm);
  for (const a of agents.values()) {
    if (!a.root || a.closed || a.retiring) continue;
    const sid = sidOf(a) || '';
    const pm = permBySid.get(sid);
    const base = { project: a.project, name: a.name, sessionId: sid };
    if (pm) add('permission', { ...base, text: `wants to run ${pm.tool || 'a tool'}`, detail: pm.detail || '', since: pm.ts || a.updatedAt });
    else if (a.state === 'awaiting') add('question', { ...base, text: a.awaitMsg || 'is waiting for your answer', since: a.updatedAt });
    else if (a.state === 'error') add('error', { ...base, text: a.log || 'hit an error', since: a.updatedAt });
  }
  for (const g of guardLog) {
    if (g.action === 'flag' || g.allowed || guardDismissed.has(g.id) || now - g.at > 6 * 3600e3) continue;
    add('held-command', { project: g.project, sessionId: g.sessionId, text: g.label, detail: [g.command].concat((g.detail || []).map((l) => `${l.label}: ${l.text}`)).join(' | '), since: g.at });
  }
  try { for (const x of queue.list().items || []) if (x.status === 'proposed') add('proposed-task', { project: x.project, text: `${x.source || 'someone'} proposes a task; accept or drop it in the Gander rail`, detail: x.prompt, since: x.createdAt }); } catch (_) {}
  try { for (const x of queue.list().items || []) if (x.status === 'review') add('review', { project: x.project, text: 'finished a queued task and waits for your review', detail: x.prompt, since: x.reviewAt || x.doneAt }); } catch (_) {}
  try { for (const e of board.pendingPlans()) add('plan', { project: e.project, name: e.agent, text: 'wants a go-ahead on a plan', detail: e.text, since: e.createdAt }); } catch (_) {}
  try { for (const e of board.openEscalations()) add('escalation', { project: e.project, name: e.agent, text: 'needs a human', detail: e.text, since: e.createdAt }); } catch (_) {}
  try { for (const c of collisionTracker.active(now)) if (!collisionDismissed.has(c.key)) add('collision', { project: (c.sessions[0] || {}).project, text: `${c.sessions.length} sessions edited the same file`, detail: c.file, since: c.lastAt }); } catch (_) {}
  try { const h = connectorHealth(now); if (h.status === 'stale') add('connector', { text: 'the connector address changed; claude.ai still has the old one', detail: `${h.url}/mcp`, since: h.urlChangedAt }); } catch (_) {}
  return rows.sort((x, y) => (x.since || 0) - (y.since || 0));
}
// Two tools on top of the datasets: `gander_floor` (the snapshot with idle times)
// and `gander_poke` — the one tool that ACTS: it sends a message into a session,
// so "my api session has been idle an hour, tell it to continue" works from the
// Claude app on a phone. Same token gate as every other remote call.
const floorTools = [
  {
    name: 'gander_queue_task',
    description: 'Queue a coding task for Claude Code on this computer: a goal for one of the user\'s projects. Gander starts it in a fresh Claude Code session when a slot is free. Depending on the user\'s setting, the task either waits for the user to accept it in the Gander dashboard first (the default) or starts on its own; the answer says which. Use it when the user, or something you noticed for them (a bug report in an email, a failing check), needs code work. Write the goal as a full instruction a developer could act on alone: what is wrong, where, and what done looks like. Call without arguments to list the projects. Check progress with gander_queue. This tool cannot approve risky commands or skip any of the user\'s checks.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'project name (folder name) or full path; omit to list the projects' }, goal: { type: 'string', description: 'the task, written as a complete instruction (max 4000 characters)' }, doneWhen: { type: 'string', description: 'optional: how to tell it is done, e.g. "npm test passes"' } }, additionalProperties: false },
    run: async (args) => connectorQueue(args || {}),
  },
  {
    name: 'gander_floor',
    description: 'The floor right now: every open session with state, how long it has been idle, what it last said, spend, and whether it can be poked. Sorted: needs-you first, then idle (longest first), then busy. Use this to answer "what are my agents doing / is anything stuck?".',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => { const rows = floorRows(); return { summary: floor.summary(rows), rows }; },
  },
  {
    name: 'gander_poke',
    description: 'Send a message into a session on the floor (wake an idle one, answer a question, redirect it). Name the session by project or tile name (or a session id); omit message to send the default "continue with the current task". Returns how it was delivered.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'project / tile name, or session id' }, message: { type: 'string', description: 'what to say; default = continue the current task' } }, required: ['project'], additionalProperties: false },
    run: async (args) => {
      const row = floor.findRow(floorRows(), args && args.project);
      if (!row) return { error: `No session called "${args && args.project}". On the floor: ${floorRows().filter((r) => r.canPoke).map((r) => r.name).join(', ') || 'nothing'}` };
      const r = await pokeSession(row.sessionId, (args && args.message) || floor.DEFAULT_POKE, 'connector');
      return { ...r, session: row.name, sessionId: row.sessionId };
    },
  },
];
const mcpRpc = mcp.createRpc(datasets.tools().concat(floorTools));
// Remote callers need the token, and only while the connector is switched on;
// loopback callers (Claude Code / Desktop on this machine) always may.
// ⊕ Tasks from claude.ai / Claude Duet (gander_queue_task). cfg.mcpQueue:
// 'off' (default) | 'ask' (lands as 'proposed': you accept it in the 🔔 rail) |
// 'run' (queued like one you typed). Only known projects; 10 an hour at most.
const connectorQueued = [];   // timestamps, for the hourly cap
const mcpQueueMode = () => (['off', 'ask', 'run'].includes(cfg.mcpQueue) ? cfg.mcpQueue : 'off');
function connectorProjects() {
  return projects.discover().filter((p) => p.name !== 'Global (user)' && p.path && fs.existsSync(p.path)).map((p) => ({ name: path.basename(p.path), path: p.path }));
}
async function connectorQueue(args) {
  const mode = mcpQueueMode();
  if (mode === 'off') return { error: 'Queuing tasks from claude.ai is switched off on this computer. The user can turn it on in Gander: Settings → App configuration → Claude connector → Tasks from claude.ai and Claude Duet.' };
  const list = connectorProjects();
  const want = String(args.project || '').trim();
  if (!want) return { projects: list.map((p) => p.name), mode: mode === 'ask' ? 'tasks wait for the user to accept them' : 'tasks start when a slot is free' };
  const low = want.toLowerCase().replace(/[\\/]+$/, '');
  const hits = list.filter((p) => p.name.toLowerCase() === low || p.path.toLowerCase().replace(/[\\/]+$/, '') === low);
  if (hits.length !== 1) return { error: hits.length ? `"${want}" matches more than one project: ${hits.map((p) => p.path).join(', ')}. Use the full path.` : `No project called "${want}". Projects: ${list.map((p) => p.name).join(', ') || 'none'}` };
  const goal = String(args.goal || '').trim();
  if (goal.length < 12) return { error: 'Write the goal as a full instruction (at least a sentence).' };
  const now = Date.now();
  while (connectorQueued.length && now - connectorQueued[0] > 3600e3) connectorQueued.shift();
  if (connectorQueued.length >= 10) return { error: 'Ten tasks came from claude.ai in the last hour. Try again later, or ask the user to queue it in Gander.' };
  if (!isAllowedCwd(hits[0].path)) return { error: 'That folder is not a known project.' };
  const r = queue.add({ cwd: hits[0].path, prompt: goal, doneWhen: args.doneWhen, source: 'claude.ai', proposed: mode === 'ask' });
  if (!r.ok) return { error: r.error || 'could not queue it' };
  connectorQueued.push(now);
  const it = r.item;
  console.log(`[queue] +#${it.id} from claude.ai (${it.project}, ${it.status}) ${it.prompt.slice(0, 60)}`);
  pushFeed({ ts: now, agentId: 'queue', agent: 'task queue', project: it.project, sessionId: '', state: 'idle', log: `⊕ claude.ai ${mode === 'ask' ? 'proposed' : 'queued'} #${it.id}: ${it.prompt.slice(0, 100)}`, error: false });
  if (mode === 'ask') {
    osNotify('Gander — a task needs your OK', `${it.project}: ${it.prompt.slice(0, 120)}`, 'awaiting');
    sendTelegram(`🔔 <b>${it.project}</b>: claude.ai proposes a task\n${it.prompt.replace(/[<&>]/g, '').slice(0, 400)}\nAccept or drop it in the Gander 🔔 rail.`);
  } else setTimeout(queueTick, 400);
  return { ok: true, id: it.id, project: it.project, status: it.status, next: mode === 'ask' ? 'Waiting for the user to accept it in the Gander dashboard. Tell them it is there.' : 'Queued. It starts when a slot is free; check gander_queue for progress.' };
}
// 🩺 Dr. Goose's checkup (memhealth.js + doctorChecks)
const BACKUP_ROOT = process.env.AOC_BACKUP_DIR || path.join(__dirname, 'aoc-backups');
const checkupEvery = () => (['off', 'daily', 'weekly'].includes(cfg.checkupEvery) ? cfg.checkupEvery : 'daily');
const MEMORY_HOME = () => process.env.GANDER_MEMORY_HOME || os.homedir();
const memoryFolderList = () => memhealth.memoryFolders({ home: MEMORY_HOME(), projectPaths: projectPathsForMemory() });
function projectPathsForMemory() { try { return projects.discover().map((p) => p.path).filter(Boolean); } catch (_) { return []; } }
const shortFolder = (f) => { const p = String(f).replace(/\\/g, '/').split('/'); const i = p.indexOf('.claude'); return i > 0 ? p[i - 1] + (p[i + 1] === 'projects' ? ' (' + p[i + 2] + ')' : '') : p.slice(-2).join('/'); };
async function buildCheckup() {
  const groups = [];
  const doctor = await doctorChecks().catch(() => []);
  groups.push({ title: 'Gander', checks: doctor });
  for (const f of memoryFolderList()) {
    const checks = memhealth.checkFolder(f);
    if (checks.length) groups.push({ title: 'Memory · ' + shortFolder(f), folder: f, checks });
  }
  const cm = memhealth.checkClaudeMd(path.join(MEMORY_HOME(), '.claude', 'CLAUDE.md'));
  if (cm) groups.push({ title: 'Instructions', checks: [cm] });
  const all = groups.flatMap((g) => g.checks);
  const count = (s) => all.filter((c) => c.status === s).length;
  return { groups, summary: { ok: count('ok'), warn: count('warn'), fail: count('fail'), off: count('off'), total: all.length }, every: checkupEvery(), generatedAt: Date.now() };
}
// 🔌 Connector health: when claude.ai (or Duet) last reached us, and through which address.
function noteConnectorCall(entry) {
  if (!entry || !/^ok/.test(String(entry.result || ''))) return;
  const prev = cfg.mcpLastCall || {};
  cfg.mcpLastCall = { at: entry.at, url: cfg.mcpLastUrl || '', rpc: entry.rpc || prev.rpc || '' };
  if (!prev.at || entry.at - prev.at > 60000 || prev.url !== cfg.mcpLastUrl) saveConfig();
}
function connectorHealth(now = Date.now()) {
  const lc = cfg.mcpLastCall || null;
  const url = (tunnel.status().url || '');
  if (!cfg.mcpEnabled) return { status: 'off', lastCallAt: lc ? lc.at : null, urlChangedAt: cfg.mcpUrlChangedAt || null };
  if (!lc || !lc.at) return { status: 'never', lastCallAt: null, urlChangedAt: cfg.mcpUrlChangedAt || null, url };
  const stale = !!(lc.url && url && lc.url !== url);
  return { status: stale ? 'stale' : 'ok', lastCallAt: lc.at, lastRpc: lc.rpc || '', urlChangedAt: cfg.mcpUrlChangedAt || null, url, oldUrl: stale ? lc.url : '' };
}
const mcpHandle = mcp.mount({ onCall: noteConnectorCall, rpc: mcpRpc, getToken: () => (cfg.mcpEnabled && cfg.mcpToken ? String(cfg.mcpToken) : ''), readBody: (req) => readBody(req), sendJson: (res, code, obj) => sendJson(res, code, obj) });
// The tunnel came up (or came back) with an address: remember it and tell the
// person when it changed, since claude.ai keeps the old one until re-pasted.
function onTunnelUrl(u) {
  if (!u || u === cfg.mcpLastUrl) return;
  const first = !cfg.mcpLastUrl;
  cfg.mcpLastUrl = u; if (!first) cfg.mcpUrlChangedAt = Date.now(); saveConfig();
  const msg = first ? `🔌 Gander connector is reachable at ${u}/mcp` : `🔌 Gander connector address changed: ${u}/mcp — paste the new one into claude.ai`;
  try { pushFeed({ ts: Date.now(), agentId: 'connector', agent: 'connector', project: '', sessionId: '', state: 'idle', log: msg, error: false }); } catch (_) {}
  if (!first) { try { osNotify('Gander — connector address changed', `${u}/mcp · update the custom connector in claude.ai`); } catch (_) {} }
  console.log('[mcp] ' + msg);
}
// Everything the Connect button does, in order: switch on, mint a token, get
// cloudflared (download it if missing), start the tunnel, keep it alive.
function mcpConnect(cb) {
  cfg.mcpEnabled = true; if (!cfg.mcpToken) cfg.mcpToken = mcp.newToken(); cfg.mcpTunnel = true; saveConfig();
  const namedT = cfg.cfTunnelToken && cfg.cfHostname ? { token: cfg.cfTunnelToken, hostname: cfg.cfHostname } : null;
  tunnel.connect(argPort, { onUrl: onTunnelUrl, named: namedT }, (err, st) => cb(err ? (err.message || String(err)) : '', st));
}
function mcpConfigView() {
  const t = tunnel.status();
  const base = t.url || '';
  return {
    enabled: !!cfg.mcpEnabled,
    tokenSet: !!cfg.mcpToken,
    token: cfg.mcpEnabled ? String(cfg.mcpToken || '') : '',
    localUrl: `http://localhost:${argPort}/mcp`,
    remoteUrl: base ? `${base}/mcp` : '',
    tunnel: t,
    autoTunnel: !!cfg.mcpTunnel,
    stable: { hostname: cfg.cfHostname || '', tokenSet: !!cfg.cfTunnelToken },   // Cloudflare named tunnel = a fixed address; the token is never echoed
    recent: mcp.recent(),
    health: connectorHealth(),
    queueMode: mcpQueueMode(),
    installHint: tunnel.installHint(),
    tools: mcpRpc.list.length,
    datasets: datasets.catalog().length,
  };
}

// Wake parked/idle sessions so queued replies deliver. The bridge runs the nudge
// script itself (it's a local process with desktop access) — no external Windows
// scheduled task or cron entry needed. Windows uses the hidden VBS launcher (no
// console flash); macOS/Linux uses the shell twin.
const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts');
function runNudgeSweep() {
  if (process.env.GANDER_NO_NUDGE) return;   // tests: never type into a real window
  try {
    if (process.platform === 'win32') {
      spawnSafe('wscript.exe', [path.join(SCRIPTS_DIR, 'nudge-idle-hidden.vbs'), '-OnlyPending'], { windowsHide: true });
    } else {
      spawnSafe('bash', [path.join(SCRIPTS_DIR, 'nudge-idle.sh'), '--only-pending'], {});
    }
  } catch (_) {}
}
// Fired right after a reply is queued (when "Wake on send" is on).
function maybeNudge() { if (cfg.nudgeOnSend) runNudgeSweep(); }
// Periodic sweep — interval in minutes (cfg.nudgeInterval; 0 = off). Reschedulable.
let nudgeTimer = null;
function rescheduleNudge() {
  if (nudgeTimer) { clearInterval(nudgeTimer); nudgeTimer = null; }
  const mins = Number(cfg.nudgeInterval) || 0;
  if (mins > 0) nudgeTimer = setInterval(runNudgeSweep, Math.max(1, mins) * 60000);
}

// ── auto-retire ("clock out") — prune stale tiles so the floor reflects reality.
// Only idle/done ever retire; active states never do. Tunable via aoc-config.json.
const RETIRE = {
  done: (cfg.retireDoneSec || 180) * 1000,            // finished sub-agents: 3 min
  closed: (cfg.retireClosedSec || 60) * 1000,         // SessionEnd (truly closed): 1 min
  idle: (cfg.retireIdleSec || 1500) * 1000,           // idle session (resting): 25 min
  staleActive: (cfg.retireStaleActiveSec || 1800) * 1000, // orphaned "active" tile (no terminal event): 30 min
  grace: 6000,                                         // animation window before deletion
  enabled: cfg.autoRetire !== false,
};
function retireSweep() {
  if (!RETIRE.enabled) return;
  const now = Date.now();
  let changed = false;
  for (const [id, a] of agents) {
    // active tiles get a long stale leash (catches orphans whose Stop never fired);
    // idle/done retire on their normal timers.
    const ttl = a.state === 'done' ? RETIRE.done
      : a.state === 'idle' ? (a.closed ? RETIRE.closed : RETIRE.idle)
      : RETIRE.staleActive;
    if (!a.retiring) {
      if (now - (a.updatedAt || 0) > ttl) { a.retiring = true; a.retireAt = now; changed = true; }
    } else if (now - (a.retireAt || now) > RETIRE.grace) {
      agents.delete(id); changed = true;
      try { dayLog.end(id, now); } catch (_) {}
    }
  }
  if (changed) saveRegistry();
}

// ── cost budget alerts — warn (Telegram + dashboard) when spend crosses a cap. ──
const budget = { daily: Number(cfg.dailyBudget) || 0, session: Number(cfg.sessionBudget) || 0, enforce: !!cfg.budgetEnforce };
let budgetState = { dailyCost: 0, daily: budget.daily, session: budget.session, enforce: budget.enforce, overDaily: false, generatedAt: 0 };
const budgetAlerted = { day: '', sessions: new Set() };
const budgetStages = new Map();   // sessionId -> circuit-breaker stage reached (1=steered, 2=warned)
function dayKey() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
async function checkBudget() {
  try {
    const u = await usage.summaryAsync();
    const tk = dayKey();
    const day = (u.byDay || []).find((x) => x.date === tk);
    const dailyCost = day ? day.costUSD : 0;
    const overDaily = budget.daily > 0 && dailyCost >= budget.daily;
    budgetState = { dailyCost, daily: budget.daily, session: budget.session, enforce: budget.enforce, overDaily, generatedAt: Date.now() };
    if (overDaily && budgetAlerted.day !== tk) {
      budgetAlerted.day = tk;
      const act = budget.enforce ? ' — stopping active sessions' : '';
      sendTelegram(`💸 <b>Gander budget</b>\nToday's spend $${dailyCost.toFixed(2)} crossed your $${budget.daily} cap${act}.`);
      pushFeed({ ts: Date.now(), agentId: 'budget', agent: 'budget', project: '', state: 'error', log: `Daily spend $${dailyCost.toFixed(2)} over $${budget.daily} cap${act}`, error: true });
      if (budget.enforce) {
        for (const a of agents.values()) {
          if (a.root && !a.closed && a.state !== 'idle' && a.state !== 'done') {
            const s2 = sidOf(a); if (s2) queueCommand(s2, 'stop', `Daily budget cap ($${budget.daily}) reached — stopping.`);
          }
        }
        maybeNudge();
      }
    }
    if (budget.session > 0 && u.bySession) {
      // Circuit breaker (Munder-Difflin-inspired): steer → constrain → stop.
      // A session stopped mid-thought wastes more money than one steered to land,
      // so at 70% we ask it to wrap up, at 90% we warn hard, and only at the cap
      // do we stop (when Enforce is on). Each stage fires once per session.
      for (const [sid, s] of Object.entries(u.bySession)) {
        const pct = s.costUSD / budget.session;
        const stage = pct >= 1 ? 3 : pct >= 0.9 ? 2 : pct >= 0.7 ? 1 : 0;
        const prev = budgetStages.get(sid) || 0;
        if (stage > prev && stage < 3) {
          budgetStages.set(sid, stage);
          const ag0 = agents.get('sess:' + sid);
          if (ag0 && !ag0.closed) {
            const nm = ag0.project || sid.slice(0, 8);
            if (stage === 1) {
              queueCommand(sid, 'message', `[Gander budget] This session is at $${s.costUSD.toFixed(2)} of its $${budget.session} cap (70%). Start landing the work: finish the current piece, commit what's done, and avoid opening new fronts.`);
              pushFeed({ ts: Date.now(), agentId: 'budget', agent: 'budget', project: nm, state: 'thinking', log: `${nm} at 70% of session budget — steered to wrap up`, error: false });
            } else {
              queueCommand(sid, 'message', `[Gander budget] $${s.costUSD.toFixed(2)} of $${budget.session} (90%). Wrap up NOW — commit immediately; the session ${budget.enforce ? 'will be stopped' : 'is flagged'} at the cap.`);
              pushFeed({ ts: Date.now(), agentId: 'budget', agent: 'budget', project: nm, state: 'error', log: `${nm} at 90% of session budget — final warning sent`, error: false });
              sendTelegram(`⚠️ <b>Gander budget</b>\n${nm} at 90% of its $${budget.session} session cap.`);
            }
            maybeNudge();
          }
        }
        if (s.costUSD >= budget.session && !budgetAlerted.sessions.has(sid)) {
          budgetAlerted.sessions.add(sid);
          const ag = agents.get('sess:' + sid);
          const name = ag ? ag.project : sid.slice(0, 8);
          if (budget.enforce) {
            queueCommand(sid, 'stop', `Session budget cap ($${budget.session}) reached — stopping.`);
            pushFeed({ ts: Date.now(), agentId: 'budget', agent: 'budget', project: ag ? ag.project : '', state: 'error', log: `${name} hit $${s.costUSD.toFixed(2)} (cap $${budget.session}) — stopped`, error: true });
            sendTelegram(`🛑 <b>Gander</b>\nStopped ${name}: $${s.costUSD.toFixed(2)} hit the $${budget.session} cap.`);
            maybeNudge();
          } else {
            sendTelegram(`💸 <b>Gander</b>\nSession ${name} hit $${s.costUSD.toFixed(2)} (cap $${budget.session}).`);
          }
        }
      }
    }
  } catch (_) {}
}

// ── live burn-rate ($/min) — flag agents that are spending money fast. ──────────
// The budget alerts above are about TOTAL spend. This samples each live session's
// cost over time so a stuck/looping agent shows a red "runaway" highlight on its
// tile in real time. Threshold is $/min; demo/manual agents can set it directly.
let BURN_ALERT = Number(cfg.burnAlert) > 0 ? Number(cfg.burnAlert) : 5.0; // $/min (sustained)
// Plan limits as reported by the status line (five-hour + weekly, 0-100).
// Null until a status line renders; never invented.
let planLimits = null;
let planAlerted = false;
function checkPlanLimit() {
  const pct = planLimits && planLimits.fiveHour && planLimits.fiveHour.pct;
  const limit = cfg.usageAlertPct === undefined ? 90 : Number(cfg.usageAlertPct) || 0;
  if (!limit || typeof pct !== 'number') return;
  if (pct >= limit && !planAlerted) {
    planAlerted = true;
    const resets = planLimits.fiveHour.resetsAt ? ' · resets ' + new Date(planLimits.fiveHour.resetsAt * 1000).toLocaleTimeString() : '';
    pushFeed({ ts: Date.now(), agentId: 'plan', agent: 'plan limit', project: '', sessionId: '', state: 'error', log: `⚡ 5-hour limit ${pct}% used${resets}`, error: false });
    osNotify('Gander — plan limit', `${pct}% of your 5-hour window used${resets}`);
    fireAmbient('limit', { project: '', name: 'plan limit', reason: `5-hour window ${pct}% used` });
  } else if (pct < limit - 5) { planAlerted = false; }
}

const costSamples = new Map();   // sessionId -> { cost, ts, ema, streak }

// ── cold cache ───────────────────────────────────────────────────────────────
// A session idle past its prompt cache's lifetime pays to re-cache the whole
// conversation on its next prompt. The tile counts down to that moment, the
// feed says so once, and (if switched on) Gander compacts the session first.
let planRate = null;             // last good USD per percent of the 5-hour window
// The 5-hour plan percent: the status line's figure, else any session's live mod feed.
function planPctNow(now) {
  if (planLimits && planLimits.fiveHour && now - planLimits.at < 15 * 60e3) return { pct: planLimits.fiveHour.pct, resetsAt: planLimits.fiveHour.resetsAt };
  for (const a of agents.values()) {
    if (!a.root) continue;
    const f = mod.forSession(sidOf(a), now);
    const r = f && f.live && (f.rateLimits || []).find((x) => x.kind === 'five_hour');
    if (r) return { pct: r.percentUsed, resetsAt: r.resetsAt };
  }
  return { pct: null, resetsAt: 0 };
}
// 🧮 Who used the window (planshare.js): kept on disk so a restart keeps the window's history.
const PLANSHARE_FILE = path.join(__dirname, 'aoc-planshare.json');
const planShare = planshare.create();
try { const j = JSON.parse(fs.readFileSync(PLANSHARE_FILE, 'utf8')); if (Array.isArray(j.samples)) planShare.samples = j.samples; if (Array.isArray(j.rates)) planShare.rates = j.rates; } catch (_) {}
function samplePlanShare(u, now) {
  const { pct, resetsAt } = planPctNow(now);
  const spend = u && u.totals && Number(u.totals.costUSD);
  if (pct == null || !Number.isFinite(spend)) return;
  if (planshare.feed(planShare, { t: now, pct: Number(pct), resetsAt: cacheMath.toMs(resetsAt), spend })) {
    try { fs.writeFileSync(PLANSHARE_FILE, JSON.stringify(planShare)); } catch (_) {}
  }
}
function planUsdPerPct(u, now) {
  const { pct, resetsAt } = planPctNow(now);
  const v = cacheMath.usdPerPct({ pct, resetsAt, spend: u && u.spend, window5hUSD: u && u.window5h && u.window5h.costUSD, now });
  if (v) planRate = v;
  return planRate;
}
const coldCfg = () => ({
  minK: cfg.coldMinK === undefined ? 100 : Number(cfg.coldMinK) || 0,
  compact: !!cfg.coldCompact,
  compactK: cfg.coldCompactK === undefined ? 200 : Number(cfg.coldCompactK) || 0,
});
const wakePriceText = (c) => (c.wakePct != null ? `about ${c.wakePct}% of the 5-hour window` : `about $${c.wakeUSD.toFixed(2)} at API rates`);
const coldSeen = new Map();      // sessionId -> { warnedFor, compactedFor } (the lastTs each fired for)
function coldCheck(a, sid, tc, view, now) {
  if (a.closed) return;
  let r = coldSeen.get(sid);
  if (!r) { r = {}; coldSeen.set(sid, r); }
  const cc = coldCfg();
  // Two safe ways in: a session the bridge hosts takes the command on its own
  // input, and a window Gander opened itself takes keys by its captured pid.
  // Never a title match: that could land "/compact" in an editor.
  const hosted = dispatch.isHosted(sid);
  const win = !hosted && process.platform === 'win32' && a.cwd ? sessionWindows.get(projKeyOf(a.cwd)) : null;
  const who = a.name || a.project || sid.slice(0, 8);
  if (cacheMath.shouldCompact({ enabled: cc.compact, minTokens: cc.compactK * 1000, state: a.state, cache: tc, hasWindow: hosted || !!win, doneFor: r.compactedFor, now })) {
    r.compactedFor = tc.lastTs; r.warnedFor = tc.lastTs;
    if (hosted) {
      const out = dispatch.send(sid, '/compact');
      pushFeed({ ts: now, agentId: a.id, agent: who, project: a.project, sessionId: sid, state: a.state, error: false,
        log: out && out.ok ? `🗜 compacted before the cache went cold (${Math.round(tc.ctxTokens / 1000)}k tokens of context)` : `🧊 could not send /compact before the cache goes cold` });
      return;
    }
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'sendkeys.ps1'), '-Keys', '/compact{ENTER}', '-WinPid', String(win.pid)],
      { timeout: 9000, windowsHide: true }, (err, stdout) => {
        const sent = !err && !/not activatable|no open window/i.test(String(stdout || ''));
        pushFeed({ ts: Date.now(), agentId: a.id, agent: who, project: a.project, sessionId: sid, state: a.state, error: false,
          log: sent ? `🗜 compacted before the cache went cold (${Math.round(tc.ctxTokens / 1000)}k tokens of context)` : `🧊 could not reach the window to compact before the cache goes cold` });
      });
    return;
  }
  if (cacheMath.shouldWarn({ minTokens: cc.minK * 1000, cache: tc, warnedFor: r.warnedFor, now })) {
    r.warnedFor = tc.lastTs;
    const mins = Math.max(1, Math.round((tc.coldAt - now) / 60000));
    pushFeed({ ts: now, agentId: a.id, agent: who, project: a.project, sessionId: sid, state: a.state, error: false,
      log: `🧊 cache goes cold in ${mins} min. After that the next prompt re-caches ${Math.round(tc.wakeTokens / 1000)}k tokens: ${wakePriceText(view)}` });
  }
}
function sidOf(a) { return a.sessionId || (String(a.id).startsWith('sess:') ? String(a.id).slice(5) : null); }
async function sampleBurn() {
  try {
    const u = await usage.summaryAsync();
    if (!u || !u.bySession) return;
    try { queue.setCosts(u.bySession); } catch (_) {}   // 💲 cost per queue task
    const now = Date.now();
    const perPct = planUsdPerPct(u, now);
    try { samplePlanShare(u, now); } catch (_) {}
    for (const a of agents.values()) {
      if (a.costManual) continue;                       // explicit override (e.g. demo) wins
      // Cost is tracked per SESSION (one transcript). A sub-agent's sessionId is its
      // parent's, so attributing the session total to each sub-agent shows the same
      // number on all of them — only the root session should carry the cost.
      if (!a.root) { if (a.costUSD != null || a.burnRate) { a.costUSD = null; a.burnRate = 0; a.burnStreak = 0; } continue; }
      const sid = sidOf(a);
      if (!sid) continue;
      // A live gander-feed mod reports the engine's own cost and context fill;
      // while it is fresh those replace the transcript estimate for this session.
      const feed = mod.forSession(sid);
      const exact = feed && feed.live ? feed : null;
      let s = u.bySession[sid];
      if (!s && !exact) continue;
      if (exact) s = Object.assign({}, s || {}, exact.costUsd !== null ? { costUSD: exact.costUsd } : {}, exact.ctxPct !== null ? { ctxPct: exact.ctxPct } : {});
      if (typeof s.costUSD !== 'number') continue;
      a.costUSD = s.costUSD;
      a.costExact = exact ? true : undefined;
      // Prompt cache: when it goes cold (a time, so the page counts down itself)
      // and what the next prompt costs once it has.
      const tc = u.bySession[sid] && u.bySession[sid].cache;
      if (tc) {
        a.cache = { ttl: tc.ttl, coldAt: tc.coldAt, wakeTokens: tc.wakeTokens, wakeUSD: Math.round(tc.wakeUSD * 100) / 100, wakePct: cacheMath.planPct(tc.wakeUSD, perPct), big: coldCfg().minK > 0 && tc.wakeTokens >= coldCfg().minK * 1000 };
        try { coldCheck(a, sid, tc, a.cache, now); } catch (_) {}
      } else if (a.cache) { a.cache = undefined; }
      let rec = costSamples.get(sid);
      if (!rec) { costSamples.set(sid, { cost: s.costUSD, ts: now, ema: 0, streak: 0 }); a.burnRate = 0; a.burnStreak = 0; continue; }
      // The usage summary is cached (60s TTL) while we sample every 30s, so equal
      // snapshots carry no new info — measure the rate over the REAL window since the
      // cost last changed (not the sample gap), then smooth it (EMA) so one big turn
      // doesn't spike a believable number into the hundreds.
      if (s.costUSD > rec.cost + 1e-9) {
        const mins = (now - rec.ts) / 60000;
        const inst = mins > 0.08 ? (s.costUSD - rec.cost) / mins : 0;   // ignore <5s windows
        rec.ema = rec.ema > 0 ? rec.ema * 0.6 + inst * 0.4 : inst;
        rec.cost = s.costUSD; rec.ts = now;
        rec.streak = rec.ema >= BURN_ALERT ? rec.streak + 1 : 0;
      } else if ((now - rec.ts) / 60000 > 1.5) {        // spend stalled → decay toward 0, clear the flag
        rec.ema *= 0.5; rec.streak = 0;
      }
      a.burnRate = Math.round(rec.ema * 100) / 100;
      a.burnStreak = rec.streak;

      // Context pressure. Claude auto-compacts near the limit, which silently drops
      // the older thread, so crossing the line is worth one nudge — not a stream of
      // them, hence the latch that only re-arms once it drops back under.
      if (typeof s.ctxPct === 'number') {
        a.ctxPct = s.ctxPct;
        const limit = cfg.ctxAlertPct === undefined ? 0.85 : Number(cfg.ctxAlertPct) || 0;
        if (limit > 0 && s.ctxPct >= limit) {
          if (!rec.ctxAlerted) {
            rec.ctxAlerted = true;
            const pctTxt = Math.round(s.ctxPct * 100) + '%';
            pushFeed({ ts: now, agentId: a.id, agent: a.name || a.project, project: a.project, sessionId: sid, state: a.state, log: `🧠 context ${pctTxt} full — /compact at a natural break`, error: false });
            osNotify('Gander — context nearly full', `${a.project}: ${pctTxt} of the window used`);
            fireAmbient('limit', { project: a.project, name: a.name, reason: `context ${pctTxt} full` });
          }
        } else if (s.ctxPct < limit - 0.05) { rec.ctxAlerted = false; }   // hysteresis
      }
    }
  } catch (_) {}
}

const LICENSE_KEY = process.env.AOC_LICENSE || cfg.license || '';
let licenseState = { licensed: true, mode: 'pending' };
const alertedAt = new Map();        // sessionId -> ts (throttle)
// telegram message_id -> sessionId (for reply routing). Saved, so replying to an
// alert from before a bridge restart still reaches that session, not the last one.
const TG_ROUTES_FILE = process.env.AOC_TG_ROUTES_FILE || path.join(path.dirname(REG_FILE), 'aoc-tgroutes.json');
let tgRoutesTimer = null;
class RouteMap extends Map {
  set(k, v) {
    super.set(k, v);
    while (this.size > 1000) super.delete(this.keys().next().value);
    clearTimeout(tgRoutesTimer);
    tgRoutesTimer = setTimeout(() => { try { fs.writeFileSync(TG_ROUTES_FILE, JSON.stringify([...this])); } catch (_) {} }, 500);
    if (tgRoutesTimer.unref) tgRoutesTimer.unref();
    return this;
  }
}
const alertMsgMap = new RouteMap();
try { for (const [k, v] of JSON.parse(fs.readFileSync(TG_ROUTES_FILE, 'utf8')) || []) Map.prototype.set.call(alertMsgMap, Number(k), String(v)); } catch (_) {}
let lastAwaitingSession = null;
let lastActiveSession = null;
const awaitTimers = new Map();       // rootKey -> delayed-nudge timeout (Telegram after 30s unanswered)

// ── Slack (outbound) ─────────────────────────────────────────────────────────
// Mirror every ALERT to a Slack incoming webhook when configured — some people
// prefer Slack to Telegram. Outbound only for now: inbound Slack control needs
// Socket Mode (a websocket client) or a public endpoint; Telegram stays the
// two-way channel. Set { "slackWebhook": "https://hooks.slack.com/services/…" }
// in aoc-config.json, or Settings → App configuration.
const slk = { url: process.env.AOC_SLACK_WEBHOOK || cfg.slackWebhook || '', lastChannel: '' };
function sendSlack(text) {
  if (!slk.url) {
    // no webhook — fall back to the bot token (Socket Mode setups often skip
    // the webhook entirely): post to the configured channel, else wherever
    // the user last talked to the bot from
    const ch = cfg.slackChannel || slk.lastChannel;
    if (cfg.slackBotToken && ch) sendSlackChannel(ch, text);
    return;
  }
  let u; try { u = new URL(slk.url); } catch (_) { return; }
  const plain = String(text).replace(/<\/?b>/g, '*').replace(/<[^>]+>/g, '');
  const payload = JSON.stringify({ text: plain });
  const req = https.request({ host: u.host, path: u.pathname + u.search, method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }, timeout: 4000 }, (res) => res.resume());
  req.on('error', (e) => console.error('[slack]', e.message));
  req.on('timeout', () => req.destroy());
  req.end(payload);
}

// Alert markers → mirrored to Slack. Conversational Telegram replies (queue
// confirmations, "no active session…") stay in the Telegram chat only.
const ALERTY = /^[🔔⚠✅🛑💸⏱🛡💤🌐]/u;
// 🌙 Quiet hours. Every outbound alert passes one of these gates; held ones are
// counted so the "while you were away" card can say so. Conversational replies
// (a Telegram answer to a command YOU just sent) are never held: they are not
// alerts, and they don't start with an alert marker.
const quietHeld = [];   // [{ at, channel, kind }]
function quietCfg() { return quiet.normalize(cfg.quietHours || {}); }
function quietAllows(channel, kind) {
  let ok = true;
  try { ok = quiet.shouldDeliver(channel, kind, quietCfg(), new Date()); } catch (_) { ok = true; }
  if (!ok) { quietHeld.push({ at: Date.now(), channel, kind }); if (quietHeld.length > 2000) quietHeld.splice(0, quietHeld.length - 2000); }
  return ok;
}
// 🤫 Quiet moment (lull.js): low-priority alerts wait while you are typing prompts.
const lullState = lull.create();
const lullCfg = () => lull.normalize(cfg);
function lullHolds(item) {
  const now = Date.now();
  if (!lull.shouldHold(lullState, item.kind, lullCfg(), now)) return false;
  lull.hold(lullState, item, now);
  return true;
}
function lullFlush() {
  const items = lull.due(lullState, lullCfg(), Date.now());
  if (!items.length) return;
  const desk = items.filter((x) => x.channel === 'desktop');
  if (desk.length) { const c = lull.combineDesktop(desk); osNotify(c.title, c.message, 'done', { bypassLull: true }); }
  for (const x of items) if (x.channel === 'chat') sendTelegram(x.text, x.cb, { bypassLull: true });
  console.log(`[lull] delivered ${items.length} held alert(s)`);
}
setInterval(lullFlush, 5000);
function alertKind(text) {
  const t = String(text || '');
  if (t.startsWith('💸')) return 'runaway';
  if (t.startsWith('🛡')) return 'danger';
  if (t.startsWith('⏱')) return 'limit';
  if (t.startsWith('✅')) return 'done';
  if (t.startsWith('💤')) return 'idle';
  if (t.startsWith('🌐')) return 'source';
  if (t.startsWith('🔔')) return /wants to run|permission/i.test(t) ? 'permission' : 'awaiting';
  if (t.startsWith('⚠')) return /same file|collision/i.test(t) ? 'collision' : 'error';
  return 'error';
}
// Receipts. A reaction lands on YOUR message the instant the bridge sees it (👀), then
// 👍 when something was done with it or 🤷 when nothing could be (unknown project, closed
// session); 😴 marks a message that arrived while the bridge was down. The last 50 inbound
// messages and what happened to them are kept for Settings → Telegram → received from you.
const BRIDGE_STARTED = Date.now();
const TG_LOG_FILE = process.env.AOC_TG_LOG_FILE || path.join(__dirname, 'aoc-telegram-log.json');
let tgLog = []; try { tgLog = JSON.parse(fs.readFileSync(TG_LOG_FILE, 'utf8')).slice(-50); } catch (_) {}
const tgHealth = { pollingSince: 0, lastPollAt: 0, lastOkAt: 0, lastError: '', conflict: false, lastInboundAt: 0 };
function tgNote(m, outcome) {
  if (!m) return;
  const plain = String(outcome || '').replace(/<[^>]+>/g, '').slice(0, 160);
  const cur = tgLog.find((x) => x.messageId === m.message_id);
  if (cur) cur.outcome = plain; else tgLog.push({ messageId: m.message_id, at: Date.now(), sentAt: m.date ? m.date * 1000 : Date.now(), text: String(m.text || '').slice(0, 200), outcome: plain });
  if (tgLog.length > 50) tgLog = tgLog.slice(-50);
  try { fs.writeFileSync(TG_LOG_FILE, JSON.stringify(tgLog)); } catch (_) {}
}
function tgReact(messageId, emoji) {
  if (!tg.token || !tg.chat || !messageId) return;
  const data = JSON.stringify({ chat_id: tg.chat, message_id: messageId, reaction: [{ type: 'emoji', emoji }] });
  const req = https.request({ host: 'api.telegram.org', path: `/bot${cfg.telegramReplyToken || tg.token}/setMessageReaction`, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, timeout: 8000 }, (res) => res.resume());
  req.on('error', () => {}); req.on('timeout', () => req.destroy());
  req.end(data);
}
const sendTelegramRaw = (text, cb) => sendTelegram(text, cb);
function sendTelegram(text, cb, opts) {
  const alerty = ALERTY.test(String(text));
  if (alerty && !(opts && opts.bypassLull) && lullHolds({ channel: 'chat', kind: alertKind(text), text, cb })) return;
  if (alerty && quietAllows('slack', alertKind(text))) sendSlack(text);   // fires even with no Telegram configured
  if (!tg.token || !tg.chat) { if (cb) cb(null); return; }
  if (alerty && !quietAllows('telegram', alertKind(text))) { if (cb) cb(null); return; }
  const payload = JSON.stringify({ chat_id: tg.chat, text, parse_mode: 'HTML', disable_web_page_preview: true });
  const req = https.request({
    host: 'api.telegram.org', path: `/bot${tg.token}/sendMessage`, method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }, timeout: 4000,
  }, (res) => {
    let b = ''; res.on('data', (d) => (b += d));
    res.on('end', () => { if (cb) { try { const j = JSON.parse(b); cb(j.ok ? j.result.message_id : null); } catch (_) { cb(null); } } });
  });
  req.on('error', (e) => { console.error('[telegram]', e.message); if (cb) cb(null); });
  req.on('timeout', () => { req.destroy(); if (cb) cb(null); });
  req.end(payload);
}

function maybeAlert(root) {
  const sid = root.sessionId || root.id;
  const now = Date.now();
  if (alertedAt.get(sid) && now - alertedAt.get(sid) < 60000) return; // throttle 60s/session
  alertedAt.set(sid, now);
  lastAwaitingSession = sid;
  const proj = root.project || 'a session';
  console.log(`[alert] ${proj} awaiting input`);
  sendTelegram(
    `🔔 <b>Gander</b>\n<b>${proj}</b> needs your input.\nReply to this message to answer.${(l => l ? '\nOr open: ' + l : '')(remoteLink())}`,
    (mid) => { if (mid) alertMsgMap.set(mid, sid); }
  );
}

function sessionByProject(name) {
  const row = floor.findRow(floorRows(), name, { exact: true });
  return row ? row.sessionId : null;
}

// Inbound Telegram replies -> operator commands (two-way control).
// Needs a bot WITHOUT a webhook (getUpdates 409s otherwise) — set telegramReplyToken
// in aoc-config.json to a dedicated bot if your main bot has a webhook.
// Resolve a project name (as the user would type it) to a cwd: live agents
// first, then the projects registry. Case-insensitive on the folder basename.
function cwdByProjectName(name) {
  const n = String(name || '').toLowerCase();
  if (!n) return null;
  for (const a of agents.values()) if (a.cwd && String(a.project || '').toLowerCase() === n) return a.cwd;
  try {
    const pc = projects.getConfig();
    for (const k of (pc.known || []).concat(pc.roots || [])) {
      if (path.basename(String(k)).toLowerCase() === n) return String(k);
    }
  } catch (_) {}
  return null;
}
function knownProjectNames(limit) {
  const names = new Set();
  for (const a of agents.values()) if (a.project) names.add(a.project);
  try { const pc = projects.getConfig(); for (const k of (pc.known || []).concat(pc.roots || [])) names.add(path.basename(String(k))); } catch (_) {}
  return [...names].slice(0, limit || 20);
}

// ── Talk to Gander ───────────────────────────────────────────────────────────
// Every project folder Gander knows, with its path: open sessions first, then
// the projects registry. A plan may start a new session only in one of these.
function knownProjectList() {
  const out = [], seen = new Set();
  const add = (name, cwd) => { const k = String(name || '').toLowerCase(); if (!k || !cwd || seen.has(k)) return; seen.add(k); out.push({ name: String(name), cwd: String(cwd) }); };
  for (const a of agents.values()) if (a.root && a.cwd) add(a.project || path.basename(a.cwd), a.cwd);
  try { for (const p of peers.openSessions()) if (p.cwd) add(path.basename(p.cwd), p.cwd); } catch (_) {}
  // the registry also lists every subfolder it ever saw (composition, shots, node_modules…):
  // keep real projects only — a folder right under a root, or one with .git or a CLAUDE.md
  try {
    const pc = projects.getConfig();
    const roots = (pc.roots || []).map((r) => path.resolve(String(r)).toLowerCase());
    const JUNK = /[\\/](node_modules|\.claude|\.git|scratchpad|dist|build|out|venv|__pycache__|\.cache)([\\/]|$)/i;
    for (const k of pc.known || []) {
      const p = path.resolve(String(k));
      if (JUNK.test(p) || roots.includes(p.toLowerCase())) continue;
      const real = roots.includes(path.dirname(p).toLowerCase()) || fs.existsSync(path.join(p, '.git')) || fs.existsSync(path.join(p, 'CLAUDE.md'));
      if (real && fs.existsSync(p)) add(path.basename(p), p);
    }
  } catch (_) {}
  return out.slice(0, 200);
}
function agentTranscript(sid) { const a = agents.get('sess:' + sid); return a && a.transcriptPath ? a.transcriptPath : ''; }
async function routeMessage(text) {
  const rows = floor.numbered(floorRows());
  return router.route(text, {
    rows, projects: knownProjectList(),
    recent: (r) => router.recentMessages(router.findTranscript(r.sessionId, agentTranscript(r.sessionId)), 3),
    title: (r) => { const p = peers.bySession(r.sessionId); return (p && p.name) || (r.resting ? r.last : ''); },
    about: (r) => { const a = agents.get('sess:' + r.sessionId); const p = peers.bySession(r.sessionId); return router.aboutFolder((a && a.cwd) || (p && p.cwd) || ''); },
    cli: claudeCliRaw(), model: cfg.routerModel || 'haiku',
  });
}
// Start a new session with a goal, the way ＋ New task does (Dispatch when on, else a window).
function startTask(cwd, prompt) {
  const launchPrompt = String(prompt || '').trim() ? prompt + boardBrief(cwd) : prompt;
  if (cfg.dispatch && String(prompt || '').trim()) {
    const r = dispatch.start({ cwd, prompt: launchPrompt, permMode: cfg.launchPermMode || '', cli: claudeCliRaw(), extraFlags: cfg.launchFlags });
    return r.error ? r : { ...r, dispatched: true };
  }
  const r = launchSession(cwd, undefined, launchPrompt, false);
  if (r.ok) captureWin(cwd);
  return r;
}
// Send a confirmed plan: each part to its window, or a new session in a known project.
async function sendPlan(items, from) {
  const open = floorRows();
  const known = knownProjectList();
  const results = [];
  for (const it of (Array.isArray(items) ? items : []).slice(0, 12)) {
    const text = String(it && it.text || '').trim();
    if (!text) { results.push({ error: 'empty message' }); continue; }
    if (it.sessionId) {
      const row = open.find((r) => r.sessionId === it.sessionId && r.canPoke);
      if (!row) { results.push({ error: 'that window is closed', name: String(it.sessionId).slice(0, 8) }); continue; }
      const d = await pokeSession(row.sessionId, text, from || 'talk', { wake: !!cfg.nudgeOnSend });
      results.push(d.error ? { error: d.error, name: row.name } : { ok: true, name: row.name, via: d.via, instant: !!d.instant });
    } else if (it.cwd) {
      const p = known.find((k) => path.resolve(k.cwd).toLowerCase() === path.resolve(String(it.cwd)).toLowerCase());
      if (!p || !fs.existsSync(p.cwd)) { results.push({ error: 'not a known project folder', name: path.basename(String(it.cwd)) }); continue; }
      const r = startTask(p.cwd, text);
      results.push(r.error ? { error: r.error, name: p.name } : { ok: true, name: p.name, via: 'started', instant: false });
    } else results.push({ error: 'no window picked' });
  }
  return results;
}

// A Talk plan waiting on your yes in Telegram: { items, at }.
let tgPlan = null;
const TG_PLAN_MS = 15 * 60000;
function tgPlanText(items) {
  const lines = ['🗣 <b>Plan</b>', router.planText(items, { html: true })];
  const open = items.find((it) => !it.target);
  if (open) {
    const list = numberedFloor().filter((r) => r.canPoke);
    const pool = open.choices && open.choices.length ? open.choices : list;
    const choice = pool.map((c) => { const n = list.findIndex((r) => r.sessionId === c.sessionId) + 1; return n ? `${n}) ${c.name}${c.title ? ' — ' + String(c.title).slice(0, 40) : ''}` : ''; }).filter(Boolean);
    lines.push('', `Which window for “${String(open.text).slice(0, 60).replace(/</g, '&lt;')}”? Send its number:`, ...choice);
  } else lines.push('', 'Reply <code>yes</code> to send, or <code>no</code> to drop it.');
  return lines.join('\n');
}

// The numbers the phone last saw ("/status" or an "Open now" list) and the session
// picked by number. "2: text" means session 2 of the list you are looking at.
let tgNumbers = [];
let tgTarget = null;                     // { sid, at }: where plain messages go after "2" or "2: …"
const TG_TARGET_MS = 2 * 3600000;
function numberedFloor() {
  const list = floor.numbered(floorRows());
  tgNumbers = list.filter((r) => r.canPoke).map((r) => r.sessionId);
  return list;
}
function openList() {
  const list = numberedFloor().filter((r) => r.canPoke);
  return list.length ? list.map((r, i) => `${i + 1}) ${r.name}`).join('  ') : 'nothing';
}

function handleTgMessage(m) {
  if (!m || !m.text || String(m.chat.id) !== String(tg.chat)) return;
  const text = m.text.trim();
  // every answer is also the recorded outcome of this inbound message (Settings → Telegram → received from you)
  const sendTelegram = (t, cb) => { tgNote(m, t); tgReact(m.message_id, /^(No |Nothing |That session|Unknown |Could not|Failed|No live)/.test(String(t).replace(/<[^>]+>/g, '')) ? '🤷' : '👍'); sendTelegramRaw(t, cb); };
  if (/^\/?ping\s*$/i.test(text)) {
    const live = floorRows();
    const last = tgLog.length > 1 ? tgLog[tgLog.length - 2].at : 0;
    sendTelegram(`🦆 Gander here.\nPolling ${tgHealth.conflict ? '⚠ conflicted: another program reads this bot' : 'ok'} · ${live.length} session${live.length === 1 ? '' : 's'} on the floor · bridge up ${floor.ago(Date.now() - BRIDGE_STARTED)}${last ? ` · your previous message ${floor.ago(Date.now() - last)} ago` : ''}.`);
    return;
  }
  // /status, /poke <project> [message], /help — the floor at a glance and the
  // one-word way to make an idle session go (bridge/floor.js owns the grammar)
  const fc = floor.parseCommand(text);
  if (fc && fc.kind === 'status') { sendTelegram(floor.telegramText(numberedFloor(), { dashUrl: remoteLink(), numbers: true })); return; }
  if (fc && fc.kind === 'help') { sendTelegram(floor.HELP); return; }
  if (fc && fc.kind === 'poke') {
    const rows = floorRows();
    const row = fc.project ? floor.findRow(rows, fc.project) : (rows.find((r) => r.canPoke && !r.working) || null);
    if (!row) { sendTelegram(fc.project ? `No session called “${fc.project}”.\nOn the floor: ${rows.filter((r) => r.canPoke).map((r) => r.name).join(', ') || 'nothing'}` : 'Nothing idle to poke.'); return; }
    pokeSession(row.sessionId, fc.message || floor.DEFAULT_POKE, 'telegram').then((r) => {
      sendTelegram(r.ok ? `👉 Poked <b>${row.name}</b>${r.via === 'queued' ? ' — message queued, waking its window' : r.instant ? ' — delivered' : ''}.` : `Could not poke <b>${row.name}</b>: ${r.error || 'unknown error'}`, (mid) => { if (mid) alertMsgMap.set(mid, row.sessionId); });
    });
    return;
  }
  // /task <project> <goal> — queue new work from the phone; the bridge starts it
  // the moment a slot frees, exactly like the 📋 panel
  const taskCmd = text.match(/^\/task\s+(\S+)\s+([\s\S]+)$/i);
  if (taskCmd) {
    const cwd = cwdByProjectName(taskCmd[1]);
    if (!cwd) { sendTelegram(`Unknown project “${taskCmd[1]}”.\nKnown: ${knownProjectNames(15).join(', ')}`); return; }
    const r = queueChain(cwd, taskCmd[2]);
    sendTelegram(r.ok ? `📋 Queued <b>#${r.ids.join(', #')}</b> for <b>${r.item.project}</b>${r.ids.length > 1 ? ' (chained)' : ''}:\n${String(taskCmd[2]).slice(0, 200)}` : `Failed to queue: ${r.error}`);
    if (r.ok) setTimeout(queueTick, 400);
    return;
  }
  if (/^\/queue\b/i.test(text)) {
    const q = queue.list();
    const lines = (q.items || []).filter((i) => i.status === 'queued' || i.status === 'running').slice(0, 10)
      .map((i) => `${i.status === 'running' ? '▶' : '⏳'} #${i.id} <b>${i.project}</b>: ${i.prompt.slice(0, 60)}`);
    sendTelegram(lines.length ? lines.join('\n') : 'Queue is empty.');
    return;
  }
  // floorRows() includes every window Claude Code still has open, not just the
  // tiles: a session that went quiet hours ago is still one message away.
  const reply = m.reply_to_message;
  const replyId = reply && reply.message_id;
  // a Talk plan waiting on you: yes / no / the number of a window
  if (tgPlan && Date.now() - tgPlan.at < TG_PLAN_MS && !(replyId && alertMsgMap.has(replyId))) {
    const plan = tgPlan;
    const unresolved = plan.items.find((it) => !it.target);
    const n = /^#?(\d{1,2})$/.exec(text);
    if (/^(y|yes|yep|send|send it|ok|okay|go|👍)\.?$/i.test(text)) {
      if (unresolved) { sendTelegram(tgPlanText(plan.items)); return; }
      tgPlan = null;
      sendPlan(plan.items.map((it) => (it.target.kind === 'new' ? { cwd: it.target.cwd, text: it.text } : { sessionId: it.target.sessionId, text: it.text })), 'telegram').then((res) => {
        sendTelegram(res.map((x) => (x.error ? `❌ ${x.name || 'part'}: ${x.error}` : x.via === 'started' ? `🚀 Started <b>${x.name}</b>` : x.instant ? `✅ Sent to <b>${x.name}</b>` : `→ Queued for <b>${x.name}</b>`)).join('\n'));
      });
      return;
    }
    if (/^(n|no|nope|cancel|drop|stop)\.?$/i.test(text)) { tgPlan = null; sendTelegram('Dropped. Nothing was sent.'); return; }
    if (n && unresolved) {
      const row = numberedFloor().filter((r) => r.canPoke)[Number(n[1]) - 1];
      if (!row) { sendTelegram(`No session ${n[1]} is open.\n` + tgPlanText(plan.items)); return; }
      unresolved.target = { kind: 'session', sessionId: row.sessionId, name: row.name, project: row.project };
      plan.at = Date.now();
      sendTelegram(tgPlanText(plan.items));
      return;
    }
    tgPlan = null;   // anything else is a new message
  }
  const live = floorRows();
  const target = tgTarget && Date.now() - tgTarget.at < TG_TARGET_MS ? tgTarget.sid : '';
  const r = floor.route(text, {
    rows: live,
    numbers: tgNumbers.length ? tgNumbers : floor.numbered(live).filter((x) => x.canPoke).map((x) => x.sessionId),
    replySessionId: replyId && alertMsgMap.has(replyId) ? alertMsgMap.get(replyId) : '',
    replyText: reply ? (reply.text || reply.caption || '') : '',
    recent: [target, lastAwaitingSession, lastActiveSession],
  });
  if (r.closed) {
    const was = agents.get('sess:' + r.closed);
    sendTelegram(`That session (<b>${was && was.project ? was.project : String(r.closed).slice(0, 8)}</b>) is closed, so nothing was sent.\nOpen now: ${openList()}\nSend <code>1: your message</code>.`);
    return;
  }
  if (r.badNumber) { sendTelegram(`No session ${r.badNumber} is open.\nOpen now: ${openList()}\nSend <code>1: your message</code>.`); return; }
  // no project, no number, no reply, no window picked: let Talk to Gander work out where it goes
  const talk = cfg.routerTelegram !== false && r.type === 'message' && (!r.row || (r.why === 'recent' && r.row.sessionId !== target));
  if (talk) {
    sendTelegramRaw('🗣 Working out which window that is for…');
    routeMessage(r.payload).then((plan) => {
      if (plan.error) { sendTelegram(`Could not work out where that goes: ${plan.error}\nOpen now: ${openList()}\nSend <code>1: your message</code>.`); return; }
      tgPlan = { items: plan.items, at: Date.now() };
      sendTelegram(tgPlanText(plan.items));
    });
    return;
  }
  if (!r.row) { sendTelegram(`No open session to send to.\nOpen now: ${openList()}\nSend <code>1: your message</code>.`); return; }
  const row = r.row, sid = row.sessionId;
  const label = `<b>${row.name}</b>`;
  const keep = (mid) => { if (mid) alertMsgMap.set(mid, sid); };   // reply to the receipt to keep talking to the same session
  if (r.why === 'number') tgTarget = { sid, at: Date.now() };       // plain messages after "2" or "2: …" go to session 2
  if (r.pick) { const t = String(row.last || '').slice(0, 60).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); sendTelegram(`👉 Talking to ${label}${t ? ` (${t})` : ''}. Your next messages go there.`, keep); return; }
  if (r.type === 'stop') { queueCommand(sid, 'stop', ''); sendTelegram(`→ STOP queued for ${label}`, keep); return; }
  pokeSession(sid, r.payload, 'telegram', { wake: !!cfg.nudgeOnSend }).then((d) => {
    if (d.error) { sendTelegram(`Could not send to ${label}: ${d.error}`, keep); return; }
    sendTelegram(d.instant
      ? `✅ Sent to ${label}. It is reading it now.`
      : `→ Queued for ${label}. It gets it the next time that session finishes a step${d.woke ? ' (waking its window)' : ''}.`, keep);
  });
}

let tgPollStarted = false;
function startTelegramPolling() {
  if (!tg.token || !tg.chat || tgPollStarted) return;
  tgPollStarted = true;
  let offset = 0, warned = false;
  const poll = () => {
    const token = cfg.telegramReplyToken || tg.token;
    const req = https.request(
      { host: 'api.telegram.org', path: `/bot${token}/getUpdates?timeout=30&offset=${offset}`, method: 'GET', timeout: 40000 },
      (res) => {
        let b = ''; res.on('data', (d) => (b += d));
        res.on('end', () => {
          try {
            const j = JSON.parse(b);
            tgHealth.lastPollAt = Date.now();
            if (!j.ok) {
              tgHealth.lastError = String(j.description || res.statusCode || 'error');
              tgHealth.conflict = /conflict/i.test(tgHealth.lastError);
              if (tgHealth.conflict && Date.now() - (tgHealth.conflictWarnedAt || 0) > 600000) { tgHealth.conflictWarnedAt = Date.now(); console.error('[telegram] another program is polling this bot (409 Conflict): messages may go to it instead of Gander. Give one of them its own bot (@BotFather) — Gander takes a second token as "telegramReplyToken".'); }
              if (/webhook/i.test(tgHealth.lastError) && !warned) { warned = true; console.error('[telegram] reply polling blocked: this bot has a webhook. Set "telegramReplyToken" in aoc-config.json to a dedicated bot to enable Telegram replies.'); }
            } else {
              tgHealth.lastOkAt = Date.now(); tgHealth.lastError = ''; tgHealth.conflict = false;
              const stale = [];
              for (const u of j.result) {
                offset = u.update_id + 1;
                const m = u.message;
                if (!m || !m.text || String(m.chat.id) !== String(tg.chat)) continue;
                tgHealth.lastInboundAt = Date.now();
                // sent while the bridge was down (older than 10 min at the moment we first see it): report, never replay
                if (m.date && Date.now() - m.date * 1000 > 600000) { stale.push(m); tgReact(m.message_id, '😴'); tgNote(m, 'arrived while Gander was offline — not acted on'); continue; }
                tgReact(m.message_id, '👀');
                try { handleTgMessage(m); } catch (e) { tgNote(m, 'error: ' + e.message); }
              }
              if (stale.length) sendTelegramRaw(`😴 <b>Gander</b> was offline when ${stale.length === 1 ? 'this arrived' : 'these arrived'}; nothing was done with ${stale.length === 1 ? 'it' : 'them'}:\n` + stale.slice(-8).map((m) => `• ${new Date(m.date * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} “${String(m.text).slice(0, 60)}”`).join('\n') + '\nResend anything you still want.');
            }
          } catch (_) {}
          setTimeout(poll, 800);
        });
      }
    );
    req.on('error', (e) => { tgHealth.lastPollAt = Date.now(); tgHealth.lastError = e.code || e.message; setTimeout(poll, 3000); });
    req.on('timeout', () => { req.destroy(); setTimeout(poll, 500); });
    req.end();
  };
  poll();
  tgHealth.pollingSince = Date.now();
  console.log('[telegram] reply polling started');
}

// ── Slack (inbound) — Socket Mode ────────────────────────────────────────────
// With an app-level token (xapp-…, scope connections:write) and a bot token
// (xoxb-…, scopes chat:write + the message events you subscribe to), Slack
// becomes a full two-way channel like Telegram: /task, /queue, /stop, and
// "project: message" routing. Zero dependencies — bridge/slack.js speaks
// Socket Mode over a hand-rolled TLS websocket.
const slackMod = require('./slack.js');
let slackSock = null;
function sendSlackChannel(channel, text) {
  const token = cfg.slackBotToken || '';
  if (!token || !channel) return;
  const plain = String(text).replace(/<\/?b>/g, '*').replace(/<[^>]+>/g, '');
  slackMod.api(token, 'chat.postMessage', { channel, text: plain }, (e) => { if (e) console.error('[slack] postMessage:', e.message); });
}
function handleSlackInput(text, channel) {
  const t = String(text || '').replace(/^\s*<@[A-Z0-9]+>\s*/i, '').trim();   // strip a leading @bot mention
  if (!t) return;
  if (channel) { slk.lastChannel = channel; }
  const reply = (msg) => sendSlackChannel(channel, msg);
  const taskCmd = t.match(/^\/task\s+(\S+)\s+([\s\S]+)$/i);
  if (taskCmd) {
    const cwd = cwdByProjectName(taskCmd[1]);
    if (!cwd) { reply(`Unknown project “${taskCmd[1]}”. Known: ${knownProjectNames(15).join(', ')}`); return; }
    const r = queueChain(cwd, taskCmd[2]);
    reply(r.ok ? `📋 Queued *#${r.ids.join(', #')}* for *${r.item.project}*${r.ids.length > 1 ? ' (chained)' : ''}: ${String(taskCmd[2]).slice(0, 200)}` : `Failed to queue: ${r.error}`);
    if (r.ok) setTimeout(queueTick, 400);
    return;
  }
  if (/^\/queue\b/i.test(t)) {
    const q = queue.list();
    const lines = (q.items || []).filter((i) => i.status === 'queued' || i.status === 'running').slice(0, 10)
      .map((i) => `${i.status === 'running' ? '▶' : '⏳'} #${i.id} *${i.project}*: ${i.prompt.slice(0, 60)}`);
    reply(lines.length ? lines.join('\n') : 'Queue is empty.');
    return;
  }
  let sessionId = null, type = 'message', payload = t;
  if (/^\/stop\b/i.test(t)) { type = 'stop'; payload = ''; }
  const tagged = t.match(/^@?([\w.-]+)\s*:\s*([\s\S]+)$/);
  if (tagged) { const s = sessionByProject(tagged[1]); if (s) { sessionId = s; payload = tagged[2]; } }
  if (!sessionId) sessionId = lastAwaitingSession || lastActiveSession;
  if (!sessionId) { reply('No active session to send to. Use “project: your message”.'); return; }
  const row = floorRows().find((x) => x.sessionId === sessionId);
  const name = row ? row.name : sessionId.slice(0, 8);
  if (type === 'stop') { queueCommand(sessionId, 'stop', ''); reply(`→ STOP queued for *${name}*`); return; }
  pokeSession(sessionId, payload, 'slack', { wake: !!cfg.nudgeOnSend }).then((d) => {
    reply(d.error ? `Could not send to *${name}*: ${d.error}` : d.instant ? `✅ Sent to *${name}*. It is reading it now.` : `→ Queued for *${name}*. It gets it the next time that session finishes a step.`);
  });
}
function startSlackSocket() {
  if (slackSock) { slackSock.stop(); slackSock = null; }
  if (!cfg.slackAppToken || !cfg.slackBotToken) return;
  slackSock = slackMod.startSocket({
    appToken: cfg.slackAppToken,
    log: (m) => console.log('[slack]', m),
    onEvent: (kind, p) => {
      try {
        if (kind === 'slash') handleSlackInput(`${p.command || ''} ${p.text || ''}`.trim(), p.channel_id);
        else handleSlackInput(p.text, p.channel);
      } catch (e) { console.error('[slack] handler:', e.message); }
    },
  });
  console.log('[slack] Socket Mode starting');
}

function upsert(ev) {
  const id = String(ev.agentId);
  if (!id || id === 'undefined') return { error: 'agentId required' };

  if (ev.remove) {
    const cur = agents.get(id);
    // Keep session roots; just return them to idle. `force` is for callers that
    // created the root themselves (the demo/b-roll scripts): without it their
    // -Clear could never remove its own fake orchestrator, which then sat on
    // the floor until the idle clock-out ~25 minutes later.
    if (cur && cur.root && !ev.force) {
      cur.state = 'idle'; cur.updatedAt = Date.now();
      saveRegistry();
      return { ok: true, kept: id };
    }
    agents.delete(id);
    try { dayLog.end(id); } catch (_) {}
    saveRegistry();
    return { ok: true, removed: id };
  }

  const existing = agents.get(id) || { id, logLines: [], createdAt: Date.now() };
  if (ev.name !== undefined) {
    if (isGeneric(ev.name)) {
      if (!existing.name) existing.name = nextHurricane();   // friendly name for a nameless worker
      if (!existing.role) existing.role = String(ev.name);   // keep the real type for reference
    } else {
      existing.name = ev.name;
    }
  }
  if (ev.shirt !== undefined) existing.shirt = ev.shirt;
  if (ev.color !== undefined) existing.color = ev.color;   // agent's defined front-matter color
  if (ev.model !== undefined) existing.model = ev.model;   // agent's defined model
  if (ev.tool !== undefined) existing.tool = ev.tool;      // runtime marker for non-Claude agents ('codex')
  if (ev.codex !== undefined) existing.codex = ev.codex;   // Codex session facts (tokens, turns, originator…)
  if (ev.sub !== undefined) existing.sub = ev.sub;         // sub-agent facts (type, tokens, duration, tool uses)
  if (ev.transcriptPath !== undefined) existing.transcriptPath = ev.transcriptPath;
  if (ev.awaitMsg !== undefined) existing.awaitMsg = ev.awaitMsg;   // why it's waiting on you
  if (ev.goal !== undefined && ev.goal) existing.goal = ev.goal;    // current task (last substantive prompt)
  if (ev.parentId !== undefined) existing.parentId = String(ev.parentId);
  if (ev.project !== undefined) existing.project = ev.project;
  if (ev.sessionId !== undefined) existing.sessionId = ev.sessionId;
  if (ev.cwd !== undefined) existing.cwd = ev.cwd;
  if (ev.root !== undefined) existing.root = ev.root;
  if (ev.lastMessage !== undefined && ev.lastMessage) existing.lastMessage = ev.lastMessage;
  if (ev.detail !== undefined) existing.detail = ev.detail;
  if (ev.costUSD !== undefined) { existing.costUSD = Number(ev.costUSD) || 0; existing.costManual = true; }
  if (ev.burnRate !== undefined) { existing.burnRate = Number(ev.burnRate) || 0; existing.costManual = true; }
  if (ev.runaway !== undefined) existing.runawayManual = !!ev.runaway;
  if (ev.dispatch !== undefined) existing.dispatch = !!ev.dispatch;   // bridge-hosted session
  if (ev.desktop !== undefined) existing.desktop = !!ev.desktop;      // Claude Desktop watcher tile (view-only)
  if (ev.state !== undefined) {
    if (!VALID_STATES.includes(ev.state)) return { error: `invalid state: ${ev.state}` };
    // continuous-run tracking (B6b): an interactive session goes idle between
    // turns, so runStartAt keeps resetting and never nudges; an autonomous grind
    // stays active and its run clock keeps ticking — that's the one we flag.
    const active = ev.state !== 'idle' && ev.state !== 'done';
    if (active && !existing.runStartAt) existing.runStartAt = Date.now();
    else if (!active) existing.runStartAt = 0;
    existing.state = ev.state;
  }
  if (!existing.state) existing.state = 'idle';
  if (ev.log) {
    existing.logLines.unshift(String(ev.log));
    if (existing.logLines.length > 8) existing.logLines.pop();
  }
  existing.closed = !!ev.closed;                      // SessionEnd marks a truly-closed session
  existing.retiring = false; existing.retireAt = 0;   // any event = activity → cancel clock-out
  existing.updatedAt = Date.now();
  agents.set(id, existing);
  // an outside call, judged from the full command: the Tower's strands and SHIPPED banner read this
  if (ev.sig && ev.sig.k) existing.sig = { k: ev.sig.k, ship: !!ev.sig.ship, at: existing.updatedAt };
  try { dayLog.note(existing, existing.updatedAt, ev.log, ev.sig); } catch (_) {}
  if (ev.state !== undefined || ev.log) {
    pushFeed({ ts: Date.now(), agentId: id, agent: existing.name || id, project: existing.project || '', sessionId: existing.sessionId || '', state: existing.state, log: ev.log ? String(ev.log) : '', error: existing.state === 'error' });
  }
  saveRegistry();
  return { ok: true, agent: existing };
}

// ── Project inspection (.claude contents) + skill copy ───────────────────────
function listDir(p) { try { return fs.readdirSync(p, { withFileTypes: true }); } catch (_) { return []; } }
function inspectProject(cwd) {
  const out = { skills: [], agents: [], hooks: [] };
  if (!cwd) return out;
  const cd = path.join(cwd, '.claude');
  for (const d of listDir(path.join(cd, 'skills'))) if (d.isDirectory()) out.skills.push(d.name);
  for (const f of listDir(path.join(cd, 'commands'))) if (f.isFile() && f.name.endsWith('.md')) out.skills.push(f.name.replace(/\.md$/, ''));
  for (const f of listDir(path.join(cd, 'agents'))) if (f.isFile() && f.name.endsWith('.md')) out.agents.push(f.name.replace(/\.md$/, ''));
  try { const s = JSON.parse(fs.readFileSync(path.join(cd, 'settings.json'), 'utf8')); if (s.hooks) out.hooks = Object.keys(s.hooks); } catch (_) {}
  return out;
}
function copySkill(fromCwd, toCwd, skill) {
  if (!fromCwd || !toCwd || !skill) return { error: 'fromCwd, toCwd, skill required' };
  if (/[\\/]/.test(skill) || skill.includes('..')) return { error: 'invalid skill name' };
  const src = path.join(fromCwd, '.claude', 'skills', skill);
  const dst = path.join(toCwd, '.claude', 'skills', skill);
  if (!fs.existsSync(src)) return { error: 'source skill not found' };
  try { fs.cpSync(src, dst, { recursive: true }); return { ok: true, copied: skill, to: dst }; }
  catch (e) { return { error: e.message }; }
}

// Open a path in the OS file manager or in VS Code (local bridge → real action).
// Spawn a detached process, swallowing the async 'error' event so a missing
// binary can't crash the bridge.
function spawnSafe(cmd, args, opts, onError) {
  try {
    const c = spawn(cmd, args, Object.assign({ detached: true, stdio: 'ignore', windowsHide: true }, opts || {}));
    c.on('error', (e) => { if (onError) onError(e); });
    c.unref();
    return c;
  } catch (e) { if (onError) onError(e); return null; }
}

// Locate VS Code's executable (PATH `code` is often unavailable to a hook-spawned bridge).
function findVSCode() {
  const env = process.env;
  const cands = process.platform === 'win32' ? [
    path.join(env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
    'C:\\Program Files\\Microsoft VS Code\\Code.exe',
    'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe',
    path.join(env.ProgramFiles || '', 'Microsoft VS Code', 'Code.exe'),
  ] : [];
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch (_) {} }
  return null;
}

// The `code` CLI (not Code.exe) reliably opens a single FILE in the running instance.
function findVSCodeCli() {
  const env = process.env;
  const cands = process.platform === 'win32' ? [
    path.join(env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
    'C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd',
    path.join(env.ProgramFiles || '', 'Microsoft VS Code', 'bin', 'code.cmd'),
  ] : [];
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch (_) {} }
  return null;
}

function openPath(p, target) {
  try {
    const win = process.platform === 'win32';
    const norm = win ? path.normalize(p) : p;
    if (target === 'editor') {
      // user override (aoc-config.json editorCmd or set from the Config panel) — e.g. a full
      // path to Code.exe / code.cmd, or another editor command like "codium" / "subl".
      const custom = cfg && cfg.editorCmd ? String(cfg.editorCmd).trim() : '';
      if (custom) { spawnSafe(`"${custom}" "${norm}"`, [], { shell: true, windowsHide: true }); return; }
      if (win) {
        const cli = findVSCodeCli();
        if (cli) { spawnSafe(`"${cli}" "${norm}"`, [], { shell: true, windowsHide: true }); return; }  // opens files + folders in the running instance
        const exe = findVSCode();
        if (exe) { spawnSafe(exe, [norm]); return; }
        spawnSafe('code.cmd', [norm], { shell: true }, () => spawnSafe('explorer.exe', [norm]));
        return;
      }
      if (process.platform === 'darwin') { spawnSafe('open', ['-a', 'Visual Studio Code', norm], {}, () => spawnSafe('code', [norm], { shell: true })); return; }
      spawnSafe('code', [norm], { shell: true });
      return;
    }
    if (win) spawnSafe('explorer.exe', [norm]);
    else if (process.platform === 'darwin') spawnSafe('open', [norm]);
    else spawnSafe('xdg-open', [norm]);
  } catch (_) {}
}

// ── Claude memory: CLAUDE.md + .claude/memory/*.md fact files ────────────────
// scope 'global' = ~/.claude · scope 'project' = a project's cwd. Writes are
// constrained to .md files inside the chosen root (no path traversal).
function memCtx(body) {
  const home = os.homedir();
  const scope = body && body.scope === 'project' && body.cwd ? 'project' : 'global';
  const root = scope === 'project' ? path.resolve(String(body.cwd)) : home;
  const memoryDir = path.join(scope === 'project' ? root : home, '.claude', 'memory');
  return { scope, root, memoryDir, home };
}
function readTextSafe(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } }
function claudeMdFor(scope, root, home) {
  if (scope === 'global') return path.join(home, '.claude', 'CLAUDE.md');
  const a = path.join(root, 'CLAUDE.md'), b = path.join(root, '.claude', 'CLAUDE.md');
  if (fs.existsSync(a)) return a;
  if (fs.existsSync(b)) return b;
  return a;   // default to project-root CLAUDE.md when neither exists yet
}
function factMeta(content) {
  const out = { name: '', description: '', type: '' };
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(content || '');
  if (m) {
    const fm = m[1];
    let x;
    if ((x = /(?:^|\n)name:\s*(.+)/.exec(fm))) out.name = x[1].trim();
    if ((x = /(?:^|\n)description:\s*(.+)/.exec(fm))) out.description = x[1].trim();
    if ((x = /(?:^|\n)\s*type:\s*(.+)/.exec(fm))) out.type = x[1].trim();
  }
  return out;
}
function memPathAllowed(target, scope, root, home) {
  const okRoot = path.resolve(scope === 'global' ? home : root);
  return path.resolve(target).startsWith(okRoot) && /\.md$/i.test(target);
}

// ── CLAUDE.md dead-weight audit ──────────────────────────────────────────────
// Flag lines that reference a file/command/tool which never shows up in the
// project's actual transcript activity — likely window real-estate spent for
// nothing. Conservative: never flags guardrails or pure prose (unmeasurable).
function projTranscriptDir(cwd) {
  const root = path.join(os.homedir(), '.claude', 'projects');
  const target = String(cwd).toLowerCase();
  // Claude Code encodes the cwd as a dir name, replacing path separators AND other
  // punctuation (incl. underscores) with '-'. Try a few encodings before scanning.
  for (const g of [String(cwd).replace(/[\\/:]/g, '-'), String(cwd).replace(/[^a-zA-Z0-9]/g, '-')]) {
    const p = path.join(root, g);
    if (fs.existsSync(p)) return p;
  }
  try {
    for (const d of fs.readdirSync(root)) {                              // fallback: match by recorded cwd
      const dir = path.join(root, d);
      let files; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch (_) { continue; }
      for (const f of files.slice(0, 3)) {
        let head; try { head = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').slice(0, 40); } catch (_) { continue; }
        for (const ln of head) {
          if (ln.indexOf('"cwd"') < 0) continue;
          let o; try { o = JSON.parse(ln); } catch (_) { continue; }
          if (o && o.cwd && String(o.cwd).toLowerCase() === target) return dir;
        }
      }
    }
  } catch (_) {}
  return null;
}
function activityCorpus(dir) {
  let corpus = '', files = 0, list;
  try { list = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch (_) { return { corpus: '', files: 0 }; }
  for (const f of list) {
    files++;
    let lines; try { lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n'); } catch (_) { continue; }
    for (const ln of lines) {
      if (!ln || ln.indexOf('tool_use') < 0) continue;
      let o; try { o = JSON.parse(ln); } catch (_) { continue; }
      const blocks = o && o.message && Array.isArray(o.message.content) ? o.message.content : [];
      for (const b of blocks) {
        if (!b || b.type !== 'tool_use') continue;
        corpus += ' ' + (b.name || '');
        const inp = b.input || {};
        for (const k of ['command', 'file_path', 'path', 'notebook_path', 'pattern', 'url', 'query', 'old_string', 'new_string', 'prompt']) {
          if (inp[k]) corpus += ' ' + String(inp[k]).slice(0, 2000);
        }
      }
      if (corpus.length > 4e6) return { corpus: corpus.toLowerCase(), files };
    }
  }
  return { corpus: corpus.toLowerCase(), files };
}
// Index the project's files (repo-relative paths + basenames, lowercased) so the audit
// can tell a *dead* reference (a file that doesn't exist) from one that's merely unused
// this session. This is the compact-proof signal: transcript activity gets wiped by
// /compact, but the files on disk don't. Bounded walk; skips heavy / ignored dirs.
function projectFileIndex(root) {
  const set = new Set();
  const SKIP = new Set(['node_modules', '.git', '.gander', 'dist', 'build', 'out', '.next', '.svelte-kit', 'coverage', 'vendor', '__pycache__', '.venv', 'target']);
  let count = 0;
  const walk = (dir, rel, depth) => {
    if (depth > 6 || count > 8000) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (count > 8000) return;
      if (e.isDirectory()) {
        if (SKIP.has(e.name) || (e.name.startsWith('.') && e.name !== '.claude')) continue;
        walk(path.join(dir, e.name), rel ? rel + '/' + e.name : e.name, depth + 1);
      } else if (e.isFile()) {
        count++;
        const relPath = (rel ? rel + '/' + e.name : e.name).toLowerCase();
        set.add(relPath);
        set.add(e.name.toLowerCase());
      }
    }
  };
  walk(root, '', 0);
  return set;
}
// Flag a CLAUDE.md line ONLY when it points at a file that doesn't exist in the project
// (and wasn't used in recent activity, and isn't a guardrail). Bare commands / prose are
// never cut. `fileset` is the on-disk index; `corpus` is recent transcript activity.
function auditClaudeMd(text, fileset, projectRoot) {
  const GUARD = /\b(never|don'?t|do ?not|must|avoid|always|only|ensure|require|forbid|prefer|should|need to)\b/i;
  const FILEISH = /\.(?:js|ts|tsx|jsx|mjs|cjs|md|json|py|sh|ps1|bat|cmd|svelte|vue|css|scss|html|yml|yaml|toml|go|rs|java|rb|php|sql|c|cpp|h|hpp|txt|cfg|ini|xml)\b/i;
  // Tokens that look like a `.js` file but are really a runtime/library name in prose.
  const DENY = new Set(['node.js', 'next.js', 'nuxt.js', 'vue.js', 'three.js', 'd3.js', 'express.js', 'react.js', 'ember.js', 'backbone.js', 'jquery.js', 'angular.js', 'p5.js']);
  const hasIndex = !!(fileset && fileset.size);
  const norm = (r) => r.toLowerCase().replace(/^[.~]?[\\/]/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  // H4: distinguish "this exact path exists" from "only the basename exists elsewhere"
  // (the file moved / the doc's path is stale). exact = keep; moved = amber review.
  const existsExact = (r) => {
    const lr = norm(r);
    if (projectRoot && lr) { try { if (fs.existsSync(path.join(projectRoot, lr))) return true; } catch (_) {} }
    return hasIndex && fileset.has(lr);
  };
  const basenameElsewhere = (r) => {
    if (!hasIndex) return null;
    const base = norm(r).split('/').pop();
    if (!base || base.length < 4 || !fileset.has(base)) return null;
    for (const f of fileset) if (f.includes('/') && f.split('/').pop() === base) return f;   // suggest a real path
    return base;
  };

  // H1: pasted live secrets — a security flag, not just dead weight.
  const SECRET_RES = [
    [/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/, 'a JWT / API token'],
    [/\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, 'a Telegram bot token'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
    [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'a GitHub token'],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'a Slack token'],
    [/\bsk-[A-Za-z0-9]{20,}\b/, 'an API secret key'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/\bftp[.:@][^\s]*\s*[\/|]\s*\S+\s*[\/|]\s*\S{6,}/i, 'FTP credentials'],
  ];
  const SECRET_KV = /(?:api[_-]?key|secret|password|passwd|pwd|anon[_-]?key|service[_-]?role|access[_-]?key|client[_-]?secret|auth[_-]?token|bearer)["'`]?\s*[:=]\s*["'`]?([^\s"'`]{12,})/i;
  const PLACEHOLDER = /^(your|my|the|<|\{|\$|x{3,}|example|changeme|placeholder|todo|none|null|test|abc|123|\.\.\.|\*{3,})/i;
  const secretIn = (line) => {
    for (const [re, label] of SECRET_RES) if (re.test(line)) return label;
    const m = SECRET_KV.exec(line);
    if (m) { const v = m[1]; if (!PLACEHOLDER.test(v) && v.length >= 16 && /[A-Za-z]/.test(v) && /\d/.test(v)) return 'a credential'; }
    return null;
  };

  // H2: generic boilerplate present verbatim in most projects — no project-specific value.
  const BOILERPLATE = new Set([
    'this file provides guidance to claude code (claude.ai/code) when working with code in this repository.',
    'this file provides guidance to claude code when working with code in this repository.',
  ]);
  // H3: date-stamped change/status markers — strong staleness signal, worth re-confirming.
  const DATED = /\b(added|updated|fixed|resolved|spec'?(?:ed|c?d)|decided|implemented|scaffolded|as of|last updated)\b[^.]{0,40}?\b20\d\d(?:[-/]\d{1,2}){0,2}\b/i;
  const DATE_PAREN = /\(\s*20\d\d-\d{1,2}-\d{1,2}\s*\)/;

  // Amber "review" lens: unchecked to-dos + anything under a "planning / open questions" heading.
  const STALE_HEAD = /^#{1,6}\s*(open questions?|decisions? needed|to ?-?do|wip|work in progress|draft|roadmap|future(\s+work)?|someday|ideas|brainstorm|backlog|scratch|notes? to self)\b/i;
  const UNCHECKED = /^[-*]\s*\[ \]\s/;
  const lines = String(text).split('\n');
  const out = [];
  let cutTokens = 0, staleSection = false;
  lines.forEach((raw, i) => {
    const t = raw.trim();
    const tokens = Math.round((raw.length + 1) / 4);
    const isHeader = /^#{1,6}\s/.test(t);
    if (isHeader) staleSection = STALE_HEAD.test(t);    // entering / leaving a planning section
    let status = 'keep', reason = '';
    if (!t) status = 'blank';
    else if (BOILERPLATE.has(t.toLowerCase().replace(/\s+/g, ' '))) { status = 'cut'; reason = 'generic boilerplate — identical across projects, no project value'; cutTokens += tokens; }
    else if (isHeader || /^[-=*_]{3,}$/.test(t)) status = 'structural';
    else {
      const refs = [];
      let m;
      const bt = /`([^`]+)`/g; while ((m = bt.exec(t))) refs.push(m[1]);
      const pathRe = /(?:\.{0,2}[\\/]|~[\\/])?[\w.-]+[\\/][\w./\\-]+|\b[\w-]+\.(?:js|ts|tsx|jsx|md|json|py|sh|ps1|svelte|css|html|yml|yaml|toml|go|rs|java|rb|php|sql)\b/g;
      while ((m = pathRe.exec(t))) refs.push(m[0]);
      // strip trailing sentence punctuation the path regex may have grabbed ("src/app.js." → "src/app.js")
      const fileRefs = refs.map((r) => r.replace(/[.,;:!?)\]}>'"`]+$/, '')).filter((r) => FILEISH.test(r) && !DENY.has(r.toLowerCase()));
      if (!refs.length) { status = 'prose'; reason = 'no concrete reference to measure'; }
      else if (!fileRefs.length) {
        if (GUARD.test(t)) { status = 'guard'; reason = 'guardrail / constraint — kept'; }
        else { status = 'prose'; reason = 'no file reference to measure'; }
      } else {
        const hasSep = (r) => /[\\/]/.test(r);
        // bare-name refs match by basename (lenient); path refs must hit the exact path.
        let used = null, moved = null;
        for (const r of fileRefs) {
          if (existsExact(r) || (!hasSep(r) && hasIndex && fileset.has(norm(r).split('/').pop()))) { used = r; break; }
          if (!moved && hasSep(r) && basenameElsewhere(r)) moved = r;
        }
        if (used) { status = 'used'; reason = `\`${used}\` exists in the project`; }
        else if (moved) { status = 'review'; reason = `\`${moved}\` not found — but \`${basenameElsewhere(moved)}\` exists; path may have moved`; }
        else if (GUARD.test(t)) { status = 'guard'; reason = 'guardrail / constraint — kept even if unused'; }
        else if (hasIndex) { status = 'cut'; reason = `\`${fileRefs[0]}\` — no such file in the project`; cutTokens += tokens; }
        else { status = 'prose'; reason = 'could not index the project to verify'; }
      }
    }
    // Amber overlay (H3 + planning) — never overrides a confirmed 'cut' or a real 'used' file.
    if (UNCHECKED.test(t)) { status = 'review'; reason = 'unchecked to-do — likely unfinished or stale'; }
    else if (staleSection && (status === 'prose' || status === 'structural')) {
      status = 'review';
      reason = isHeader ? 'a “planning / open questions” heading — review whether the section is still needed' : 'under a planning / open-questions heading — review';
    } else if ((status === 'prose' || status === 'structural' || status === 'guard') && (DATED.test(t) || DATE_PAREN.test(t))) {
      status = 'review'; reason = 'dated note — re-confirm it still matches the current code';
    }
    // H1 secrets override everything (security takes precedence over any other verdict).
    const secret = secretIn(raw);
    if (secret) { status = 'secret'; reason = `looks like ${secret} — remove it from CLAUDE.md AND rotate the key`; }
    out.push({ n: i + 1, text: raw, tokens, status, reason });
  });
  return { lines: out, cutTokens };
}
// Claude Code loads CLAUDE.md by walking UP the tree, so a session in a subdir
// (e.g. <repo>/bridge) still uses <repo>/CLAUDE.md. Resolve the nearest one.
function nearestClaudeMd(cwd, home) {
  let dir = path.resolve(cwd);
  const homeR = path.resolve(home);
  for (let i = 0; i < 15; i++) {
    if (path.resolve(dir) === homeR) break;   // ~/.claude global is audited separately, not as a project file
    const a = path.join(dir, 'CLAUDE.md'), b = path.join(dir, '.claude', 'CLAUDE.md');
    if (fs.existsSync(a)) return a;
    if (fs.existsSync(b)) return b;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
// Green side of the audit: things the project clearly uses but CLAUDE.md doesn't mention.
// Deterministic — driven by what's on disk (package.json scripts/deps, key config files,
// a tests dir), NOT by transcript activity. Advisory only — not auto-applied.
function suggestAdditions(projectRoot, text) {
  const out = [];
  const lc = String(text).toLowerCase();
  const mentioned = (s) => lc.includes(String(s).toLowerCase());
  const add = (t, reason) => { if (out.length < 12 && !out.some((o) => o.text === t)) out.push({ text: t, reason }); };
  const exists = (rel) => { try { return fs.existsSync(path.join(projectRoot, rel)); } catch (_) { return false; } };

  // 1) package.json — undocumented scripts + notable frameworks/runtimes
  const KNOWN = { svelte: 'Svelte', '@sveltejs/kit': 'SvelteKit', react: 'React', vue: 'Vue', next: 'Next.js',
    nuxt: 'Nuxt', '@angular/core': 'Angular', express: 'Express', fastify: 'Fastify', koa: 'Koa', vite: 'Vite',
    typescript: 'TypeScript', tailwindcss: 'Tailwind CSS', vitest: 'Vitest', jest: 'Jest', mocha: 'Mocha',
    electron: 'Electron', prisma: 'Prisma', drizzle: 'Drizzle', webpack: 'webpack', rollup: 'Rollup' };
  const frameworks = new Set();
  for (const d of ['', 'web', 'bridge', 'app', 'client', 'server', 'frontend', 'backend']) {
    let pkg; try { pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, d, 'package.json'), 'utf8')); } catch (_) { continue; }
    if (pkg.scripts) for (const name of Object.keys(pkg.scripts)) {
      if (/^(pre|post)/.test(name)) continue;
      const cmd = `npm run ${name}`;
      if (!mentioned(cmd) && !mentioned(`run ${name}`)) add(d ? `${cmd}   (in ${d}/)` : cmd, `package.json defines the "${name}" script — document how to run it`);
    }
    for (const k of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) if (KNOWN[k]) frameworks.add(KNOWN[k]);
  }
  for (const fw of frameworks) if (!mentioned(fw)) add(`note the stack: ${fw}`, 'a key dependency — name it so Claude knows the conventions');

  // 2) key config / infra files that exist but aren't documented
  for (const [f, why] of [
    ['Dockerfile', 'containerized — document how to build/run the image'],
    ['docker-compose.yml', 'document the compose services'],
    ['Makefile', 'document the make targets'],
    ['.env.example', 'document the required environment variables'],
    ['.github/workflows', 'CI is configured here — note what it runs'],
    ['prisma/schema.prisma', 'the database schema lives here'],
    ['pyproject.toml', 'Python project config — note setup/run'],
    ['requirements.txt', 'document the Python dependencies / setup'],
    ['go.mod', 'Go module — note build/run'],
    ['Cargo.toml', 'Rust crate — note build/run'],
  ]) {
    const base = f.split('/').pop().toLowerCase();
    if (exists(f) && !mentioned(base) && !mentioned(f)) add(f, why);
  }

  // 3) tests exist but testing isn't mentioned anywhere
  if ((exists('test') || exists('tests') || exists('__tests__')) && !/\btest(s|ing)?\b/.test(lc)) add('how to run the tests', "a tests directory exists but CLAUDE.md doesn't mention testing");

  return out.slice(0, 12);
}
// Shared audit pass — used by both the report (/api/claudemd-audit) and apply
// (/api/claudemd-apply), so the server writes exactly what it measured (never client text).
function runClaudeMdAudit(rawCwd) {
  const cwd = path.resolve(String(rawCwd));
  const cmPath = nearestClaudeMd(cwd, os.homedir());
  if (!cmPath) return { exists: false, path: claudeMdFor('project', cwd, os.homedir()) };
  const text = readTextSafe(cmPath) || '';
  const cmDir = path.dirname(cmPath);
  const projectRoot = path.basename(cmDir).toLowerCase() === '.claude' ? path.dirname(cmDir) : cmDir;
  const fileset = projectFileIndex(projectRoot);
  const { lines, cutTokens } = auditClaudeMd(text, fileset, projectRoot);
  const additions = suggestAdditions(projectRoot, text);
  return {
    exists: true, path: cmPath, text, lines, cutTokens, additions,
    totalTokens: Math.round((text.length + 1) / 4), windowMax: 200000,
    measured: fileset.size > 0, indexed: fileset.size,
  };
}

// ── Config suggestions from telemetry ────────────────────────────────────────
// Mine recent session transcripts for repeated work and propose config that would
// remove the repetition: a PostToolUse hook for a command run after every edit, a
// /command (skill) or routine for a prompt you keep re-typing. Deterministic counts.
function recentTranscripts(limit) {
  const root = path.join(os.homedir(), '.claude', 'projects');
  const files = [];
  let dirs; try { dirs = fs.readdirSync(root); } catch (_) { return []; }
  for (const d of dirs) {
    let names; try { names = fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.jsonl')); } catch (_) { continue; }
    for (const f of names) { const p = path.join(root, d, f); try { files.push({ p, mtime: fs.statSync(p).mtimeMs }); } catch (_) {} }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, limit);
}
function buildSuggestions() {
  const files = recentTranscripts(14);
  const cmdMap = new Map();     // command -> { count, sessions:Set, projects:Set }
  const promptMap = new Map();  // normalized prompt -> { count, sessions:Set, sample }
  const FILLER = /^(yes|no|ok(ay)?|sure|go( ahead)?|continue|proceed|thanks?|do it|done|yep|yup|nice|cool|good|great|perfect|got it|makes sense|sounds good|please|next|stop|wait|hmm|k)\b[\s.!?]*$/i;
  for (const f of files) {
    let lines; try { lines = fs.readFileSync(f.p, 'utf8').split('\n'); } catch (_) { continue; }
    let proj = '';
    for (const ln of lines) {
      if (!ln) continue;
      let o; try { o = JSON.parse(ln); } catch (_) { continue; }
      if (!proj && o.cwd) proj = path.basename(String(o.cwd));
      const msg = o.message;
      if (!msg) continue;
      if (o.type === 'user' && typeof msg.content === 'string') {
        const t = msg.content.trim();
        if (t.length >= 15 && t.length <= 400 && t[0] !== '<' && t[0] !== '[' && !t.startsWith('/') && !FILLER.test(t)) {
          const key = t.toLowerCase().replace(/\s+/g, ' ').slice(0, 200);
          const e = promptMap.get(key) || { count: 0, sessions: new Set(), sample: t.replace(/\s+/g, ' ').slice(0, 150) };
          e.count++; e.sessions.add(f.p); promptMap.set(key, e);
        }
      }
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      for (const b of blocks) {
        if (b && b.type === 'tool_use' && b.name === 'Bash' && b.input && b.input.command) {
          const cmd = String(b.input.command).replace(/\s+/g, ' ').trim();
          if (cmd.length < 3 || cmd.length > 120) continue;
          const e = cmdMap.get(cmd) || { count: 0, sessions: new Set(), projects: new Set() };
          e.count++; e.sessions.add(f.p); if (proj) e.projects.add(proj); cmdMap.set(cmd, e);
        }
      }
    }
  }
  const out = [];
  const BUILDY = /\b(npm|pnpm|yarn|bun)\b.*\b(build|test|lint|format|typecheck|check)\b|node --(test|check)|py_compile|--check\b|jest|vitest|pytest|eslint|prettier|\btsc\b|go (build|test|vet)|cargo (build|test|check)|\bmake\b/i;
  for (const [cmd, e] of [...cmdMap.entries()].filter(([, e]) => e.count >= 4).sort((a, b) => b[1].count - a[1].count).slice(0, 8)) {
    const buildy = BUILDY.test(cmd);
    out.push({
      kind: buildy ? 'hook' : 'command',
      title: buildy ? `Automate \`${cmd}\`` : `Frequent command: \`${cmd}\``,
      detail: buildy
        ? `Ran ${e.count}× across ${e.sessions.size} session(s). A PostToolUse hook can run it automatically after every edit.`
        : `Ran ${e.count}× across ${e.sessions.size} session(s). Consider a hook, a shell alias, or documenting it in CLAUDE.md.`,
      evidence: `${e.count}×${e.projects.size ? ' · ' + [...e.projects].slice(0, 3).join(', ') : ''}`,
      snippet: buildy ? JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: cmd }] }] } }, null, 2) : null,
    });
  }
  for (const [, e] of [...promptMap.entries()].filter(([, e]) => e.count >= 2).sort((a, b) => b[1].count - a[1].count).slice(0, 6)) {
    out.push({
      kind: 'skill',
      title: 'Repeated prompt → make it a /command or routine',
      detail: `You've sent this ${e.count}×: “${e.sample}”. Turn it into a reusable skill (/command) or a scheduled routine.`,
      evidence: `${e.count}×`,
      snippet: null,
    });
  }
  return { suggestions: out, scanned: files.length };
}

// Prompt habits + skill usage share one transcript scan (patterns.js). The scan
// is incremental — per-file results persist in bridge/aoc-patterns.json and only
// changed transcripts are re-parsed — so a warm scan is ms-fast. The short TTL
// just coalesces concurrent requests (Tune + Skills opening together); the boot
// warm-up below means even the first click after a restart hits a hydrated cache.
const PATTERNS_TTL = 30 * 1000;
let patternsCache = { at: 0, days: 0, promise: null };
setTimeout(() => { patternsScan(30).then((d) => console.log(`[patterns] cache warm: ${d.totals.files} files, ${d.totals.parsed} parsed, ${d.totals.scanMs}ms`)).catch(() => {}); }, 3000);
// Skill name -> when its newest copy's file last changed. skillsIndex() walks every
// project folder on this thread, so the Skills panel's own /api/skills call fills
// this map and the usage route reuses it for a minute instead of walking again.
let skillEdits = { at: 0, map: null };
function rememberSkillEdits(idx) {
  const map = new Map();
  for (const s of (idx && idx.skills) || []) if (s.editedAt > (map.get(s.name) || 0)) map.set(s.name, s.editedAt);
  skillEdits = { at: Date.now(), map };
  return map;
}
function skillEditDates() {
  if (skillEdits.map && Date.now() - skillEdits.at < 60e3) return skillEdits.map;
  try { return rememberSkillEdits(projects.skillsIndex()); } catch (_) { return new Map(); }
}
function patternsScan(days) {
  const now = Date.now();
  if (patternsCache.promise && patternsCache.days === days && now - patternsCache.at < PATTERNS_TTL) return patternsCache.promise;
  const p = patterns.scan({ days }).catch((e) => { if (patternsCache.promise === p) patternsCache = { at: 0, days: 0, promise: null }; throw e; });
  patternsCache = { at: now, days, promise: p };
  return p;
}

// GPU: which processes we lowered (so "restore" touches exactly those), the
// configured runtime addresses, and a background sample every 20s so the
// panel's history is there when you open it and tiles know the local models.
// The setup scan walks every project's .claude folder: measured at 1.3 s to
// find the projects plus 3.7 s to lint them, all synchronous file reads. Run on
// the bridge's thread, that froze every dashboard and dropped hook POSTs for
// five seconds each time Health opened. It runs in a worker thread now, and the
// result is kept for two minutes.
let setupCache = { at: 0, promise: null };
function setupScan() {
  if (setupCache.promise && Date.now() - setupCache.at < 120000) return setupCache.promise;
  const { Worker } = require('worker_threads');
  const p = new Promise((resolve) => {
    const w = new Worker(`
      const { parentPort } = require('worker_threads');
      const projects = require(${JSON.stringify(path.join(__dirname, 'projects.js'))});
      const setupcheck = require(${JSON.stringify(path.join(__dirname, 'setupcheck.js'))});
      try {
        const dirs = projects.discover().map((p) => p.path).filter(Boolean).slice(0, 40);
        parentPort.postMessage(setupcheck.scan({ projectDirs: dirs }));
      } catch (e) { parentPort.postMessage({ error: String(e && e.message || e) }); }
    `, { eval: true });
    const t = setTimeout(() => { w.terminate(); resolve({ error: 'setup scan timed out' }); }, 60000);
    w.once('message', (m) => { clearTimeout(t); resolve(m); w.terminate(); });
    w.once('error', (e) => { clearTimeout(t); resolve({ error: String(e && e.message || e) }); });
  });
  setupCache = { at: Date.now(), promise: p };
  return p;
}
// projects.discover() is ~1.3 s of synchronous disk walking; Health only needs a count.
let projectsCountCache = { at: 0, n: 0 };
function projectsCount() {
  if (Date.now() - projectsCountCache.at > 60000) projectsCountCache = { at: Date.now(), n: projects.discover().length };
  return projectsCountCache.n;
}

// 🛡 Danger guard. PreToolUse sees every shell command before it runs. Sessions
// often run in bypass mode, so nothing else stands between a destructive command
// and the disk. A held command is DENIED (honoured in every permission mode) with
// a reason telling Claude to wait; "Allow once" in the rail lets exactly that
// command through on its next try.
const guardLog = [];                // everything the guard flagged or held, newest first
const guardPasses = new Map();      // sessionId + command -> expiry (Allow once)
const guardDismissed = new Set();
const guardMode = () => (['off', 'flag', 'critical', 'all'].includes(cfg.guardMode) ? cfg.guardMode : 'critical');
const guardHow = () => (cfg.guardHow === 'ask' ? 'ask' : 'deny');
// How long a blocked command is HELD (the PreToolUse hook parked) while the person decides in
// the rail. 0 = the old behaviour: deny at once, Allow once arms the next try. Must stay under
// the PreToolUse hook timeout the installer writes (590 s).
const guardHoldMs = () => Math.max(0, Math.min(540, Number(cfg.guardHoldSeconds === undefined ? 120 : cfg.guardHoldSeconds) || 0)) * 1000;
const guardWaiters = new Map();     // guard entry id -> [{ res, timer }] parked emitters
function guardResolve(id, answer) {
  const list = guardWaiters.get(id) || [];
  guardWaiters.delete(id);
  for (const w of list) { clearTimeout(w.timer); try { sendJson(w.res, 200, { answered: true, ...answer }); } catch (_) {} }
  return list.length > 0;
}
// The person allowed a command after the hold had already expired (the session got a deny and
// is waiting or asking). Tell the session itself to run it again, so nobody has to type that.
async function guardNudge(g) {
  const text = `Gander: the user clicked "Allow once" for the command you were told was held:
${g.command}
Run it again now, exactly as before; it will go through this time.`;
  try {
    if (g.sessionId && cfg.inboxDeliver !== false && peers.canDeliver(g.sessionId)) {
      const d = await peers.deliver(g.sessionId, text, { fromName: 'gander' });
      if (d.ok) return 'inbox';
    }
  } catch (_) {}
  const r = queueCommand(g.sessionId, 'message', text);
  if (!r.error) { try { maybeNudge(); } catch (_) {} return 'queued'; }
  return '';
}
const guardExtra = () => (Array.isArray(cfg.guardExtra) ? cfg.guardExtra : []);
function guardCheck(body, project) {
  const ti = body.tool_input || {};
  let c = null;
  try { c = guard.classify(body.tool_name, ti, { extra: guardExtra() }); } catch (_) { return null; }
  if (!c) return null;
  const act = guard.policy(c, guardMode());
  if (act === 'allow') return null;
  const cmd = String(ti.command || '').slice(0, 600);
  const passKey = body.session_id + '\n' + cmd;
  const pass = guardPasses.get(passKey);
  if (pass && pass > Date.now()) {          // "Allow once": consumed by this run
    guardPasses.delete(passKey);
    const prior = guardLog.find((g) => g.passKey === passKey && g.allowed);
    if (prior) prior.ranAt = Date.now();
    console.log('[guard] allowed once: ' + cmd.slice(0, 100));
    return null;
  }
  const hold = act === 'block';
  const how = hold ? guardHow() : 'flag';
  const entry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: Date.now(), project, sessionId: body.session_id,
    command: cmd.slice(0, 300), label: c.label, level: c.level, rule: c.rule, action: hold ? (how === 'ask' ? 'ask' : 'block') : 'flag', passKey,
  };
  // what it would touch: folder, deleted paths + file counts, push target, publish, outside hosts
  if (hold) { try { entry.detail = guardDetail.describe({ tool: body.tool_name, command: ti.command, cwd: body.cwd }).lines; } catch (_) {} }
  guardLog.unshift(entry); if (guardLog.length > 300) guardLog.length = 300;
  pushFeed({ ts: entry.at, agentId: 'guard', agent: 'danger guard', project, sessionId: body.session_id, state: hold ? 'error' : 'idle', log: (hold ? '🛡 held: ' : '🛡 flagged: ') + entry.command.slice(0, 120), error: hold });
  if (hold) {
    osNotify('Gander — blocked a risky command', project + ': ' + c.label, 'danger');
    const det = (entry.detail || []).filter((l) => l.label !== 'Runs in').map((l) => `${l.label}: ${String(l.text).replace(/[<&>]/g, '')}`).join('\n');
    sendTelegram(`🛡 <b>${project}</b>: held a risky command\n${c.label}\n<code>${entry.command.replace(/[<&>]/g, '').slice(0, 300)}</code>${det ? '\n' + det.slice(0, 600) : ''}\nAllow once in the Gander rail if you meant it.`);
  }
  console.log(`[guard] ${entry.action} (${c.level}/${c.rule}) ${project}: ${cmd.slice(0, 100)}`);
  if (!hold) return null;
  if (how !== 'ask' && guardHoldMs() > 0) entry.holdUntil = Date.now() + guardHoldMs();   // the emitter parks until Allow / Keep blocked / the hold runs out
  const text = `Gander's danger guard held this command (${c.label}). Do not work around it: no other spelling, no wrapper script, no splitting it up. Tell the user exactly what you were about to run and why, then wait. If they click "Allow once" in the Gander dashboard, you may run exactly this command again.`;
  if (how === 'ask') return { kind: 'pretool-ask', text };
  if (entry.holdUntil) return { kind: 'pretool-hold', guardId: entry.id, holdMs: guardHoldMs(), text };
  return { kind: 'pretool-deny', text };
}

// ✅ "Stop asking me". A PermissionRequest followed by the tool actually running
// means it was allowed; PermissionDenied (or a Deny in the rail) means it was not.
// After enough allows and no denies, the Safety panel offers an allow-rule.
const permLedger = permlearn.createLedger({ file: path.join(__dirname, 'aoc-permlearn.json') });
const permAsked = new Map();        // session + tool + input -> { rule, example, project, at }
const permAskKey = (sid, tool, input) => sid + '\n' + tool + '\n' + JSON.stringify(input || {}).slice(0, 2000);
const globalSettingsPath = () => process.env.GANDER_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
function existingAllow() {
  try { const j = JSON.parse(fs.readFileSync(globalSettingsPath(), 'utf8')); return (j && j.permissions && Array.isArray(j.permissions.allow)) ? j.permissions.allow : []; } catch (_) { return []; }
}
function notePermission(body, project) {
  const ev = body.hook_event_name, sid = body.session_id;
  if (!sid || !body.tool_name) return;
  const k = permAskKey(sid, body.tool_name, body.tool_input);
  if (ev === 'PermissionRequest') {
    let rule = null; try { rule = permlearn.ruleFor(body.tool_name, body.tool_input || {}); } catch (_) {}
    if (!rule) return;
    const ti = body.tool_input || {};
    permAsked.set(k, { rule, example: String(ti.command || ti.url || body.tool_name).slice(0, 140), project, at: Date.now(), tool: body.tool_name });
    if (permAsked.size > 500) permAsked.delete(permAsked.keys().next().value);
  } else if (ev === 'PostToolUse' || ev === 'PostToolUseFailure' || ev === 'PermissionDenied') {
    const a = permAsked.get(k);
    if (!a) return;
    permAsked.delete(k);
    if (Date.now() - a.at > 30 * 60 * 1000) return;
    try { permLedger.record({ kind: ev === 'PermissionDenied' ? 'denied' : 'allowed', rule: a.rule, tool: a.tool, example: a.example, at: Date.now(), project: a.project }); } catch (_) {}
  }
}

// ⚠ Same-file collisions: two sessions editing one file overwrite each other.
const collisionTracker = collisions.createTracker({ windowMs: 15 * 60 * 1000 });
const collisionLog = [];            // every collision seen, for the away summary
const collisionDismissed = new Set();
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
function noteEdit(body, project) {
  if (body.hook_event_name !== 'PostToolUse' || !EDIT_TOOLS.has(body.tool_name) || !body.session_id) return;
  const ti = body.tool_input || {};
  let file = ti.file_path || ti.notebook_path;
  if (!file || typeof file !== 'string') return;
  if (!path.isAbsolute(file) && body.cwd) file = path.join(body.cwd, file);
  const root = agents.get('sess:' + body.session_id);
  const hit = collisionTracker.record({ file, sessionId: body.session_id, project, name: (root && root.name) || project, tool: body.tool_name, at: Date.now() });
  if (!hit) return;
  collisionLog.unshift(hit); if (collisionLog.length > 500) collisionLog.length = 500;
  const names = hit.sessions.map((x) => x.name || x.project);
  const who = new Set(names).size < names.length ? `${names.length} ${names[0]} sessions` : names.join(' and ');
  const short = String(hit.file).replace(/\\/g, '/').split('/').slice(-2).join('/');
  pushFeed({ ts: Date.now(), agentId: 'collision', agent: 'collision', project, sessionId: body.session_id, state: 'error', log: `⚠ ${who} both edited ${short} within 15 min`, error: true });
  osNotify('Gander — same file, two sessions', `${who} both edited ${short}`, 'collision');
  sendTelegram(`⚠ <b>Two sessions edited the same file</b>\n${who}\n<code>${String(hit.file).slice(-160)}</code>\nOne may have overwritten the other. Check before committing.`);
  console.log(`[collision] ${hit.file} <- ${hit.sessions.map((x) => x.sessionId.slice(0, 8)).join(', ')}`);
}

// ⑂ Fork lineage. --fork-session gives the branch a brand-new session id that
// nothing announces, so the bridge remembers the fork it launched and links the
// next session to start in that folder within 3 minutes.
const FORKS_FILE = path.join(__dirname, 'aoc-forks.json');
let forks = []; try { forks = JSON.parse(fs.readFileSync(FORKS_FILE, 'utf8')) || []; } catch (_) { forks = []; }
const forksPending = [];   // [{ parent, cwdKey, at }]
function noteForkLaunch(parent, cwd) { forksPending.push({ parent, cwdKey: projKeyOf(cwd), at: Date.now() }); }
function linkFork(body) {
  if (body.hook_event_name !== 'SessionStart' || !body.session_id || !body.cwd) return;
  const key = projKeyOf(body.cwd), now = Date.now();
  const i = forksPending.findIndex((f) => f.cwdKey === key && now - f.at < 3 * 60 * 1000 && f.parent !== body.session_id);
  if (i < 0) return;
  const f = forksPending.splice(i, 1)[0];
  if (forks.some((x) => x.child === body.session_id)) return;
  forks.push({ child: body.session_id, parent: f.parent, at: now });
  if (forks.length > 2000) forks = forks.slice(-2000);
  try { fs.writeFileSync(FORKS_FILE, JSON.stringify(forks)); } catch (_) {}
  console.log('[fork] ' + body.session_id.slice(0, 8) + ' forked from ' + f.parent.slice(0, 8));
}

// For the rail's diff preview: the parts of an Edit / Write / MultiEdit /
// NotebookEdit request a human needs to see, size-capped (this rides every
// /api/state poll while the prompt is open). A Write over an existing file also
// says how long that file is now, so "replaces a 400-line file" is visible.
const PREVIEW_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const previewCache = new Map();   // requestKey -> input (the file stat happens once per prompt)
function previewInput(tool, input, cwd) {
  if (!PREVIEW_TOOLS.has(tool) || !input || typeof input !== 'object') return undefined;
  const key = tool + '\n' + JSON.stringify(input).slice(0, 400);
  if (previewCache.has(key)) return previewCache.get(key);
  const cap = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
  const out = { file_path: cap(input.file_path || input.notebook_path, 500) };
  if (tool === 'Edit') { out.old_string = cap(input.old_string, 20000); out.new_string = cap(input.new_string, 20000); out.replace_all = !!input.replace_all; }
  if (tool === 'MultiEdit') out.edits = (Array.isArray(input.edits) ? input.edits : []).slice(0, 20).map((e) => ({ old_string: cap(e && e.old_string, 8000), new_string: cap(e && e.new_string, 8000) }));
  if (tool === 'NotebookEdit') out.new_source = cap(input.new_source, 20000);
  if (tool === 'Write') {
    out.content = cap(input.content, 30000);
    try {
      let f = out.file_path;
      if (f && !path.isAbsolute(f) && cwd) f = path.join(cwd, f);
      const st = f && fs.statSync(f);
      if (st && st.isFile() && st.size < 4 * 1024 * 1024) out.__existingLines = fs.readFileSync(f, 'utf8').split(/\r?\n/).length;
    } catch (_) { /* new file */ }
  }
  previewCache.set(key, out);
  if (previewCache.size > 100) previewCache.delete(previewCache.keys().next().value);
  return out;
}

let gpuLowered = [];
const gameNamesCfg = () => (Array.isArray(cfg.gameNames) ? cfg.gameNames : String(cfg.gameNames || '').split(/[,\n]/)).map((x) => String(x).trim()).filter(Boolean);
const gpuOpts = () => ({ ollamaUrl: cfg.ollamaUrl || '', lmstudioUrl: cfg.lmstudioUrl || '', gameNames: gameNamesCfg() });
// No background GPU sampling: nvidia-smi holds the graphics driver ~150-190 ms
// per call, and a background poll made games on the same card stutter on a
// beat. Only the installed-model list is kept fresh (plain HTTP to Ollama), so
// tiles can still be marked as running on a local model.
setTimeout(() => { gpu.refreshInstalled(gpuOpts()).catch(() => {}); }, 5000);
setInterval(() => { gpu.refreshInstalled(gpuOpts()).catch(() => {}); }, 60000);

// Improvement trend + lessons (lessons.js). Same shape as the patterns cache: the
// scan is incremental and yields while it reads, the TTL only coalesces requests.
// Warmed at boot so the first open of the panel is not a cold 10s read.
const LESSONS_TTL = 30 * 1000;
let lessonsCache = { at: 0, key: '', promise: null };
setTimeout(() => { lessonsScan().then((d) => console.log(`[lessons] cache warm: ${d.totals.files} files, ${d.totals.parsed} parsed, ${d.totals.scanMs}ms`)).catch(() => {}); }, 8000);
function lessonsScan(days, fresh) {
  const now = Date.now();
  const minCount = Number(cfg.lessonMinCount) >= 2 ? Number(cfg.lessonMinCount) : 3;
  const key = (days || 60) + ':' + minCount;
  if (!fresh && lessonsCache.promise && lessonsCache.key === key && now - lessonsCache.at < LESSONS_TTL) return lessonsCache.promise;
  const p = lessons.scan({ days: days || 60, minCount }).catch((e) => { if (lessonsCache.promise === p) lessonsCache = { at: 0, key: '', promise: null }; throw e; });
  lessonsCache = { at: now, key, promise: p };
  return p;
}

// Launch a Claude Code session in a new terminal at cwd (optionally resuming one).
// Flags appended to `claude` for ▶ Start / ＋ New task, from the Config panel.
// permMode: '' (ask, default) | 'acceptEdits' | 'plan' | 'bypass' (skip all prompts).
function buildLaunchFlags() {
  const parts = [];
  if (cfg.launchPermMode === 'bypass') parts.push('--dangerously-skip-permissions');
  else if (cfg.launchPermMode === 'acceptEdits') parts.push('--permission-mode acceptEdits');
  else if (cfg.launchPermMode === 'plan') parts.push('--permission-mode plan');
  const extra = cfg.launchFlags ? String(cfg.launchFlags).replace(/[\r\n]+/g, ' ').trim() : '';
  if (extra) parts.push(extra);
  return parts.join(' ');
}

// ── routines / briefings ─────────────────────────────────────────────────────
// %TEMP% hygiene. The hooks leave one tiny gander-cpid-<session> marker per session and
// older test suites left mkdtemp folders behind; neither is needed after a day.
// Kept: gander-launch-<port>.lock (the launcher's), gander-drops (image drops).
function tempSweep() {
  try {
    const dir = os.tmpdir(), now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith('gander-') || name.startsWith('gander-launch-') || name === 'gander-drops') continue;
      const p = path.join(dir, name);
      let st; try { st = fs.statSync(p); } catch (_) { continue; }
      const age = now - st.mtimeMs;
      if (name.startsWith('gander-cpid-') ? age > 7 * 86400e3 : age > 86400e3) {
        try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {}
      }
    }
  } catch (_) {}
}

function claudeCliRaw() { return (cfg.claudeCmd && String(cfg.claudeCmd).trim()) || 'claude'; }
const REPO_ROOT = path.join(__dirname, '..');
// The launched CLI's version, cached 5 min: the mod's version gate reads it on every Settings open.
let modVerCache = { at: 0, v: '' };
function modCliVersion(force) {
  if (!force && modVerCache.v && Date.now() - modVerCache.at < 300000) return Promise.resolve(modVerCache.v);
  return new Promise((r) => version.currentVersion(claudeCliRaw(), (_e, v) => { modVerCache = { at: Date.now(), v: v || '' }; r(v || ''); }));
}
let lastHookAt = 0;   // when the last Claude Code hook event arrived (doctor: "are events flowing?")

// ── claude.exe ↔ session linking ──────────────────────────────────────────────
// Every hook event carries the emitter's parent pid (hooks run under their
// session's claude.exe, directly or via one shell hop). Walking that chain
// ONCE per session tells us which claude.exe belongs to which session — so
// the server room can label "claude.exe 8900" with the session's project and
// goal, the way the user's window title bars do. Persisted (with the pid's
// start snapshot implicitly guarded: entries drop when the pid stops being a
// live claude.exe) so parked sessions stay labeled across bridge restarts.
const CLAUDEPIDS_FILE = path.join(__dirname, 'aoc-claudepids.json');
const sessClaude = new Map();   // sessionId -> { claudePid, project, cwd, goal, at }
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(CLAUDEPIDS_FILE, 'utf8')))) sessClaude.set(k, v); } catch (_) {}
function saveClaudePids() { try { fs.writeFileSync(CLAUDEPIDS_FILE, JSON.stringify(Object.fromEntries(sessClaude), null, 1)); } catch (_) {} }
// ── Permission prompts via hook (any session, not just Dispatch) ─────────────
// Claude Code's PermissionRequest hook parks emit.js until we hand it a
// decision. The bridge registers the request, the rail shows Allow/Deny, and
// the emitter long-polls /api/hook-permission/wait for the verdict. Unanswered
// requests expire (Claude then shows its own prompt) — never a dead button.
const hookPerms = new Map();          // requestId -> { sessionId, project, cwd, requestId, tool, detail, input, ts, answer }
const hookPermWaiters = new Map();    // requestId -> [{ res, timer }]
const HOOK_PERM_TTL = 600e3;
function hookPermRegister(body) {
  const requestId = String(body.tool_use_id || (body.session_id + ':' + Date.now()));
  const tool = String(body.tool_name || 'tool');
  const inp = body.tool_input || {};
  const detail = typeof inp === 'object' ? (inp.command || inp.file_path || inp.description || JSON.stringify(inp).slice(0, 200)) : String(inp).slice(0, 200);
  hookPerms.set(requestId, { sessionId: body.session_id, project: projectFromCwd(body.cwd), cwd: body.cwd, requestId, tool, detail: String(detail).slice(0, 300), input: inp, ts: Date.now(), answer: null, classifier: body.classifier_verdict || null });
  return requestId;
}
function hookPermPendingList() {
  const now = Date.now(), out = [];
  for (const [id, p] of hookPerms) {
    if (now - p.ts > HOOK_PERM_TTL) { hookPerms.delete(id); continue; }
    if (!p.answer) out.push({ sessionId: p.sessionId, project: p.project, cwd: p.cwd, requestId: p.requestId, tool: p.tool, detail: p.detail, input: p.input, suggestions: [], ts: p.ts, viaHook: true });
  }
  return out.sort((a, b) => a.ts - b.ts);
}
function hookPermAnswer(requestId, behavior, message) {
  const p = hookPerms.get(String(requestId));
  if (!p) return { error: 'no such pending permission (already answered or expired?)' };
  p.answer = { behavior: behavior === 'allow' ? 'allow' : 'deny', message: message || '' };
  for (const w of hookPermWaiters.get(p.requestId) || []) { clearTimeout(w.timer); try { sendJson(w.res, 200, { answered: true, ...p.answer }); } catch (_) {} }
  hookPermWaiters.delete(p.requestId);
  const a = agents.get('sess:' + p.sessionId);
  if (a && a.state === 'awaiting') { a.state = 'thinking'; a.awaitMsg = undefined; a.updatedAt = Date.now(); }   // Claude resumes the moment it has a decision
  console.log(`[perm] ${p.answer.behavior} ${p.tool} for ${p.project} (via hook)`);
  return { ok: true, behavior: p.answer.behavior };
}

function linkClaudePid(sessionId, claudePid, cwd) {
  if (!sessionId || !claudePid || sessClaude.has(sessionId)) return;
  sessClaude.set(sessionId, { claudePid: Number(claudePid), project: projectFromCwd(cwd), cwd: cwd || '', at: Date.now() });
  saveClaudePids();
  console.log(`[link] session ${String(sessionId).slice(0, 8)}… ↔ claude.exe ${claudePid} (${projectFromCwd(cwd)})`);
}
// Map for decoration; entries whose pid is no longer a live claude.exe are
// dropped here (scan-verified — also our PID-reuse guard).
function claudeSessionMap() {
  const by = new Map();
  // claude.exe itself is never a scan ROW — it's referenced by its children's
  // claudePid. An entry is stale (dead session / reused pid) when nothing has
  // referenced it for a while; a 1h grace covers sidecar-less sessions.
  const referenced = new Set((procsCache.list || []).map((x) => x.claudePid).filter(Boolean));
  const liveGoal = new Map();
  for (const a of agents.values()) if (a.sessionId && (a.goal || a.name)) liveGoal.set(a.sessionId, a.goal || a.name);
  let dropped = false;
  for (const [sid, v] of sessClaude) {
    if (procsCache.list && procsCache.list.length && !referenced.has(v.claudePid) && Date.now() - (v.at || 0) > 3600e3) { sessClaude.delete(sid); dropped = true; continue; }
    if (referenced.has(v.claudePid)) v.at = Date.now();   // still alive — refresh the lease
    by.set(v.claudePid, { project: v.project, goal: liveGoal.get(sid) || v.goal || '' });
  }
  if (dropped) saveClaudePids();
  return by;
}

// ── Gander Doctor ────────────────────────────────────────────────────────────
// Live connectivity checks for the Health panel — the things that fail
// SILENTLY: a session not reporting in, a dead chat token, a vanished project
// root, claude not on PATH. Each check: { id, label, status, detail, hint? }
// with status ok | warn | fail | off.
function doctorChecks() {
  const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ status: 'warn', detail: 'check timed out' }), ms))]);
  const checks = [];

  // claude CLI resolvable, and is it the current build?
  checks.push(withTimeout(new Promise((resolve) => {
    version.check(claudeCliRaw(), (_e, v) => {
      if (!v || !v.current) resolve({ status: 'fail', detail: '"' + claudeCliRaw() + '" not runnable', hint: 'Install Claude Code or set the path under Settings → Claude command.' });
      else if (v.behind) resolve({ status: 'warn', detail: v.current + ' installed · ' + v.latest + ' available', hint: 'A stale CLI silently misses newer hook events. Settings → New session options → Update Claude.' });
      else resolve({ status: 'ok', detail: v.latest ? v.current + ' · up to date' : v.current });
    });
  }), 12000).then((r) => ({ id: 'cli', label: 'claude CLI', ...r })));

  // events flowing?
  checks.push(Promise.resolve().then(() => {
    const liveAgents = Array.from(agents.values()).filter((a) => !a.closed).length;
    if (!lastHookAt) {
      return { id: 'events', label: 'Hook events', status: liveAgents ? 'ok' : 'warn', detail: liveAgents ? `no events since boot, but ${liveAgents} agent(s) restored` : 'no hook events since the bridge started', hint: liveAgents ? undefined : 'Open any Claude Code session — its hooks should report here within seconds. If not: node install.js, then /hooks.' };
    }
    const ageMin = Math.round((Date.now() - lastHookAt) / 60000);
    return { id: 'events', label: 'Hook events', status: 'ok', detail: ageMin < 1 ? 'flowing (last <1m ago)' : `last event ${ageMin}m ago` };
  }));

  // project roots still on disk?
  checks.push(Promise.resolve().then(() => {
    const roots = (projects.getConfig().roots || []);
    const dead = roots.filter((r) => { try { return !fs.existsSync(r); } catch (_) { return true; } });
    if (!roots.length) return { id: 'roots', label: 'Project roots', status: 'ok', detail: 'none configured (auto-discovery only)' };
    if (dead.length) return { id: 'roots', label: 'Project roots', status: 'warn', detail: `${dead.length} of ${roots.length} missing on disk: ${dead.join(', ').slice(0, 120)}`, hint: 'Remove dead roots under Manage → Projects.' };
    return { id: 'roots', label: 'Project roots', status: 'ok', detail: `${roots.length} configured, all present` };
  }));

  // dispatch (info)
  checks.push(Promise.resolve({ id: 'dispatch', label: 'Gander Dispatch', status: cfg.dispatch ? 'ok' : 'off', detail: cfg.dispatch ? 'on — queue/replies run bridge-hosted' : 'off — queue tasks open terminal windows', hint: cfg.dispatch ? undefined : 'Optional. Settings → Gander Dispatch for instant replies + real permission buttons.' }));

  // telegram token valid?
  checks.push(withTimeout(new Promise((resolve) => {
    if (!tg.token || !tg.chat) return resolve({ status: 'off', detail: 'not configured' });
    const req = https.request({ host: 'api.telegram.org', path: `/bot${tg.token}/getMe`, method: 'GET', timeout: 5000 }, (res2) => {
      let b = ''; res2.on('data', (d) => (b += d));
      res2.on('end', () => {
        try { const j = JSON.parse(b); resolve(j.ok ? { status: 'ok', detail: '@' + (j.result.username || 'bot') } : { status: 'fail', detail: j.description || 'token rejected', hint: 'Re-check the bot token under Settings → Telegram.' }); }
        catch (_) { resolve({ status: 'warn', detail: 'unexpected reply from Telegram' }); }
      });
    });
    req.on('error', (e) => resolve({ status: 'warn', detail: 'unreachable: ' + e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 'warn', detail: 'Telegram API timeout' }); });
    req.end();
  }), 6000).then((r) => ({ id: 'telegram', label: 'Telegram', ...r })));

  // slack tokens valid?
  checks.push(withTimeout(new Promise((resolve) => {
    if (!cfg.slackBotToken && !slk.url) return resolve({ status: 'off', detail: 'not configured' });
    if (!cfg.slackBotToken) return resolve({ status: 'ok', detail: 'webhook only (outbound alerts)' });
    slackMod.api(cfg.slackBotToken, 'auth.test', {}, (err, j) => {
      if (err) return resolve({ status: 'fail', detail: 'bot token rejected: ' + err.message, hint: 'Re-check the xoxb- token under Settings → Slack.' });
      resolve({ status: 'ok', detail: `bot ${j.user || ''} in ${j.team || 'workspace'}${slackSock ? ' · Socket Mode on' : ''}` });
    });
  }), 6000).then((r) => ({ id: 'slack', label: 'Slack', ...r })));

  return Promise.all(checks);
}
function onBriefing(b) {
  pushFeed({ ts: Date.now(), agentId: 'routine', agent: b.name, project: b.project || '', sessionId: '', state: b.ok ? 'done' : 'error', log: b.ok ? `briefing ready (${Math.round(b.ms / 1000)}s)` : ('briefing failed: ' + b.error), error: !b.ok });
  const r = routines.listRoutines().find((x) => x.id === b.routineId);
  if (r && r.notify) sendTelegram(`📋 <b>${b.name}</b> ${b.ok ? 'ready' : 'failed'}\n${String(b.ok ? b.output : b.error).slice(0, 700)}`);
}
function runRoutineOpts() { return { cli: claudeCliRaw(), onDone: onBriefing }; }

// The (brief) window title we set at launch, before Claude renames the terminal to
// "Claude Code". capture-window.ps1 finds the window by this so we can target by PID.
function launchTitle(cwd) { return 'Gander: ' + (path.basename(cwd || '') || 'Claude'); }

// cwd-keyed map of captured session window PIDs (so quick-keys / nudge can target the
// window even after Claude renames its title). Windows only.
const sessionWindows = new Map();
function captureWin(cwd) {
  if (process.platform !== 'win32' || !cwd) return;
  const title = launchTitle(cwd);
  try {
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'capture-window.ps1'), '-Title', title, '-TimeoutMs', '6000'],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        const pid = parseInt(String(stdout || '').trim(), 10);
        if (pid > 0) { sessionWindows.set(projKeyOf(cwd), { pid, ts: Date.now() }); console.log(`[capture] window pid ${pid} for ${title}`); }
      });
  } catch (_) {}
}

function launchSession(cwd, resume, prompt, fork) {
  if (resume && !/^[\w-]+$/.test(resume)) return { error: 'bad session id' };
  // cwd is interpolated into the shell command lines below (inside single quotes on
  // macOS/Linux, and the window title on Windows). Reject break-out chars — real
  // directory paths never contain them — so a crafted path can't inject a command.
  if (cwd && /["'`$\r\n]/.test(String(cwd))) return { error: 'unsupported characters in path' };
  // optional initial task: it rides inside double quotes in the launched command, so
  // neutralize quote break-out ("), cmd %var% expansion, and bash $()/backtick command
  // substitution; then cap length. (A launch "seed task" rarely needs those chars.)
  const task = prompt ? String(prompt).replace(/["'`$%\r\n]+/g, ' ').trim().slice(0, 1500) : '';
  // the launcher uses `claude` on PATH by default; let users point at a full path
  // (aoc-config.json claudeCmd or the Config panel) if `claude` isn't on PATH.
  const rawCli = (cfg.claudeCmd && String(cfg.claudeCmd).trim()) || 'claude';
  const cli = (/\s/.test(rawCli) && !/^["']/.test(rawCli)) ? `"${rawCli}"` : rawCli;
  const flags = buildLaunchFlags();
  const base = flags ? `${cli} ${flags}` : cli;
  // ⑂ fork: Claude Code's own --fork-session resumes the conversation under a NEW session id,
  // so the original stays exactly as it was and the two can go different ways
  const inner = resume ? `${base} --resume ${resume}${fork ? ' --fork-session' : ''}` : (task ? `${base} "${task}"` : base);
  // The bridge is usually started by a Claude session, so it carries CLAUDECODE /
  // CLAUDE_CODE_* — a child terminal would inherit them and Claude refuses to launch
  // ("cannot be launched inside another Claude Code session"). Strip them so the new
  // session starts as an independent top-level session.
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLAUDE_?CODE/i.test(k)) delete env[k];
  try {
    const spec = terminal.launchSpec({ cwd, inner, title: launchTitle(cwd) });
    if (spec.error) { console.log('[launch] ' + spec.error); return { error: spec.error }; }
    const child = spawn(spec.cmd, spec.args, { cwd, shell: spec.shell, detached: true, stdio: 'ignore', env });
    child.on('error', (e) => console.log('[launch] failed: ' + e.message));
    child.unref();
    return { ok: true };
  } catch (e) { return { error: e.message }; }
}

function execGit(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: 60000, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code || 1) : 0, out: ((stdout || '') + (stderr || '')).trim() });
    });
  });
}

// Safe-ish source-control helpers, invoked explicitly from the dashboard.
async function gitAction(cwd, action, message, arg) {
  if (action === 'pull') { const r = await execGit(cwd, ['pull']); return { ok: r.code === 0, output: r.out }; }
  if (action === 'fetch') { const r = await execGit(cwd, ['fetch', '--all', '--prune']); return { ok: r.code === 0, output: r.out }; }
  if (action === 'commit-push') {
    const msg = (message && String(message).trim()) || 'Update from Gander';
    let out = '';
    let r = await execGit(cwd, ['add', '-A']); out += r.out;
    r = await execGit(cwd, ['commit', '-m', msg]); out += (out ? '\n' : '') + r.out;
    if (r.code !== 0) { return { ok: false, output: out }; } // e.g. nothing to commit
    r = await execGit(cwd, ['push']); out += '\n' + r.out;
    return { ok: r.code === 0, output: out.trim() };
  }
  if (action === 'diff') {
    const stat = await execGit(cwd, ['diff', '--stat']);
    const full = await execGit(cwd, ['diff']);
    return { ok: true, stat: stat.out, diff: full.out.slice(0, 20000) || '(no unstaged changes)' };
  }
  if (action === 'branches') {
    const cur = await execGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const all = await execGit(cwd, ['branch', '--format=%(refname:short)']);
    return { ok: true, current: (cur.out || '').trim(), branches: all.out ? all.out.split('\n').map((s) => s.trim()).filter(Boolean) : [] };
  }
  if (action === 'checkout' || action === 'newbranch') {
    const br = String(arg || '').trim();
    if (!br || !/^[\w./-]+$/.test(br)) return { error: 'invalid branch name' };
    const r = await execGit(cwd, action === 'newbranch' ? ['checkout', '-b', br] : ['checkout', br]);
    return { ok: r.code === 0, output: r.out };
  }
  return { error: 'unknown action' };
}

// ── Ambient alerts ───────────────────────────────────────────────────────────
// Fire a webhook (POST JSON) and/or a shell command on key state changes, so a smart
// light / script can signal "needs you", "error", etc. from across the room. Per-event,
// operator-configured in Settings; best-effort and non-blocking (never affects hooks).
const AMBIENT_EVENTS = ['awaiting', 'error', 'runaway', 'done', 'clear', 'limit'];
const AMBIENT_COLORS = { awaiting: 'amber', error: 'red', runaway: 'red', done: 'green', clear: 'off', limit: 'orange' };
const AMBIENT_EFFECTS = { awaiting: 'pulse', error: 'blink', runaway: 'strobe', done: 'pulse', clear: 'solid', limit: 'breathe' };
function pickAmbient(a) { const o = {}; for (const k of AMBIENT_EVENTS) { const r = a[k] || {}; o[k] = { webhook: r.webhook || '', command: r.command || '', color: r.color || '', effect: r.effect || '' }; } return o; }
// Bridge-native OS toast — zero-dep, cross-platform. Fires even with no browser open,
// so a terminal user (e.g. living in `claude agents`) still gets pinged when they walk
// away. Strings are sanitised before they reach the shell.
function osNotify(title, message, kind, opts) {
  const k = kind || (/runaway/i.test(title) ? 'runaway' : /permission/i.test(title) ? 'permission' : /error/i.test(title) ? 'error'
    : /needs you|quiet mid-goal|needs a human/i.test(title) ? 'awaiting' : /same file|collision/i.test(title) ? 'collision' : /blocked|risky/i.test(title) ? 'danger'
    : /limit|context/i.test(title) ? 'limit' : 'done');
  if (!quietAllows('desktop', k)) return;
  if (!(opts && opts.bypassLull) && lullHolds({ channel: 'desktop', kind: k, title, message })) return;
  try {
    const clean = (s, n) => String(s == null ? '' : s).replace(/["'`$%\r\n]/g, ' ').slice(0, n);
    const t = clean(title, 70) || 'Gander', m = clean(message, 180);
    if (process.platform === 'darwin') spawnSafe('osascript', ['-e', `display notification "${m}" with title "${t}"`], { windowsHide: true });
    else if (process.platform === 'win32') spawnSafe('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      `Add-Type -AssemblyName System.Windows.Forms;$n=New-Object System.Windows.Forms.NotifyIcon;$n.Icon=[System.Drawing.SystemIcons]::Information;$n.Visible=$true;$n.ShowBalloonTip(6000,'${t}','${m}',[System.Windows.Forms.ToolTipIcon]::Info);Start-Sleep -Seconds 6;$n.Dispose()`], { windowsHide: true });
    else spawnSafe('notify-send', [t, m], { windowsHide: true });
  } catch (_) {}
}

function fireAmbient(event, ctx) {
  try {
    // OS toast first — independent of the light/webhook config, only the "needs attention" events.
    if (cfg.osNotify && (event === 'awaiting' || event === 'error' || event === 'runaway')) {
      const p = (ctx && ctx.project) ? ctx.project + ': ' : '';
      if (event === 'awaiting') osNotify('Gander — needs you', p + ((ctx && (ctx.awaitMsg || ctx.reason)) || 'a session is waiting for your input'));
      else if (event === 'error') osNotify('Gander — error', p + ((ctx && ctx.name) || 'an agent') + ' hit an error');
      else osNotify('Gander — runaway cost', p + ((ctx && ctx.name) || 'a session') + ' is burning money fast');
    }
    const a = cfg.ambient;
    if (!a || a.enabled === false) return;
    // the light goes dark during quiet hours, but turning it OFF ('clear') is always fine
    if (event !== 'clear' && !quietAllows('ambient', event)) return;
    const rule = a[event] || {};
    const lifxOn = !!(a.lifx && a.lifx.enabled && a.lifx.token);
    if (!rule.webhook && !rule.command && !lifxOn) return;   // nothing wired for this scenario
    const payload = {
      event, color: rule.color || AMBIENT_COLORS[event] || 'white', effect: rule.effect || AMBIENT_EFFECTS[event] || 'solid',
      project: (ctx && ctx.project) || '', agent: (ctx && ctx.name) || '',
      reason: (ctx && (ctx.awaitMsg || ctx.reason)) || '', state: (ctx && ctx.state) || '', at: Date.now(),
    };
    if (rule.webhook) {
      try {
        const data = JSON.stringify(payload);
        const lib = String(rule.webhook).startsWith('https:') ? require('https') : require('http');
        const rq = lib.request(rule.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, timeout: 5000 }, (r) => r.resume());
        rq.on('error', () => {}); rq.on('timeout', () => rq.destroy());
        rq.end(data);
      } catch (_) {}
    }
    if (rule.command) {
      // operator-set command (set only via the dashboard, behind the Origin guard) — run as-is.
      spawnSafe(String(rule.command), [], { shell: true, windowsHide: true, env: { ...process.env, AOC_EVENT: payload.event, AOC_COLOR: payload.color, AOC_EFFECT: payload.effect, AOC_PROJECT: payload.project, AOC_AGENT: payload.agent, AOC_REASON: payload.reason } });
    }
    if (lifxOn) driveLifx(payload.color, payload.effect);
    console.log(`[ambient] ${event} (${payload.color}/${payload.effect})${payload.project ? ' · ' + payload.project : ''}`);
  } catch (_) {}
}

// ── LIFX cloud (built-in smart-light action, no hub) ─────────────────────────
// Token from cloud.lifx.com → Settings → Generate New Token. Each scenario's
// colour + effect maps onto LIFX state / pulse / breathe calls.
function lifxColor(c) {
  c = String(c || '').toLowerCase().trim();
  if (c === 'off') return 'off';
  const m = { amber: '#F59E0B', limegreen: '#10B981', off: 'off' };
  return m[c] || c || 'white';   // hex (#rrggbb) or a LIFX-known name passes straight through
}
function lifxRequest(method, suffix, token, body, cb) {
  try {
    const data = body ? JSON.stringify(body) : '';
    const rq = require('https').request('https://api.lifx.com/v1/lights/' + suffix, {
      method, timeout: 6000,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { if (cb) { let j; try { j = JSON.parse(b || '{}'); } catch (_) { j = {}; } cb(r.statusCode, j); } }); });
    rq.on('error', () => cb && cb(0, { error: 'request failed' }));
    rq.on('timeout', () => { rq.destroy(); cb && cb(0, { error: 'timeout' }); });
    if (data) rq.write(data); rq.end();
  } catch (_) { if (cb) cb(0, { error: 'bad request' }); }
}
function driveLifx(color, effect) {
  const L = cfg.ambient && cfg.ambient.lifx;
  if (!L || !L.enabled || !L.token) return;
  const sel = encodeURIComponent(L.selector || 'all');
  const col = lifxColor(color);
  if (col === 'off') return lifxRequest('PUT', sel + '/state', L.token, { power: 'off', fast: true });
  const e = String(effect || 'solid');
  if (e === 'blink' || e === 'strobe') return lifxRequest('POST', sel + '/effects/pulse', L.token, { color: col, period: e === 'strobe' ? 0.3 : 0.9, cycles: e === 'strobe' ? 8 : 4, power_on: true });
  if (e === 'pulse' || e === 'breathe' || e === 'rainbow') return lifxRequest('POST', sel + '/effects/breathe', L.token, { color: col, from_color: e === 'rainbow' ? 'blue' : undefined, period: e === 'breathe' ? 3 : 1.6, cycles: e === 'breathe' ? 3 : 4, peak: 0.6, power_on: true });
  return lifxRequest('PUT', sel + '/state', L.token, { power: 'on', color: col, brightness: 1.0, fast: true });   // solid
}

// ── Gander Dispatch (bridge-hosted sessions) ────────────────────────────────
// Toggle: cfg.dispatch (Settings → App configuration → Gander Dispatch). When ON,
// ▶ Start / ＋ New task with a goal run the session INSIDE the bridge over
// bidirectional stream-json — replies are instant and permission prompts become
// dashboard Allow/Deny buttons. When OFF, everything uses the classic terminal
// launch + window-automation path, unchanged.
const permTimers = new Map();   // sessionId:requestId -> delayed Telegram nudge
function permKey(sess, perm) { return (sess.sessionId || sess.key) + ':' + perm.requestId; }
dispatch.init({
  onEvent: (ev) => { const r = upsert(ev); if (r && !r.error && ev.state) console.log(`[dispatch] ${ev.agentId} -> ${ev.state}${ev.log ? '  «' + ev.log + '»' : ''}`); },
  onPermission: (sess, perm) => {
    const ctx = { project: sess.project, name: sess.project, awaitMsg: `needs permission: ${perm.tool} ${perm.detail}`, state: 'awaiting' };
    fireAmbient('awaiting', ctx);
    // Telegram only if still unanswered after 20s (you may be right there clicking Allow).
    const k = permKey(sess, perm);
    permTimers.set(k, setTimeout(() => {
      permTimers.delete(k);
      const still = dispatch.pendingList().some((p) => p.requestId === perm.requestId);
      if (!still) return;
      lastAwaitingSession = sess.sessionId;
      sendTelegram(`🔐 <b>Gander</b>\n<b>${sess.project}</b> wants to use <b>${perm.tool}</b>\n<code>${String(perm.detail).slice(0, 180)}</code>${(l => l ? '\nAllow/Deny: ' + l : '\nAllow/Deny on the phone console or the dashboard.')(remoteLink())}`,
        (mid) => { if (mid && sess.sessionId) alertMsgMap.set(mid, sess.sessionId); });
    }, 20000));
  },
  onPermissionResolved: (sess, perm) => {
    const k = permKey(sess, perm);
    if (permTimers.has(k)) { clearTimeout(permTimers.get(k)); permTimers.delete(k); }
    if (!sess.pending.size) fireAmbient('clear', { project: sess.project, name: sess.project });
  },
  onRateLimit: () => {},   // surfaced via snapshot() → /api/state
  onExit: () => {},
  log: (...a) => console.log(...a),
});

// Pre-trust a folder in ~/.claude.json so a queue-launched session doesn't sit
// on Claude Code's "do you trust this folder?" prompt forever. Worktree dirs
// are freshly created every time, so without this every ⎇ worktree task
// stalls at the trust dialog (headless dispatch AND terminal launches alike).
function preTrustFolder(dir) {
  try {
    const file = path.join(os.homedir(), '.claude.json');
    if (!dir || !fs.existsSync(file)) return;
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    j.projects = j.projects || {};
    const key = String(dir).replace(/\\/g, '/');
    const cur = j.projects[key] || {};
    if (cur.hasTrustDialogAccepted && cur.hasCompletedProjectOnboarding) return;
    j.projects[key] = { allowedTools: [], ...cur, hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
    fs.writeFileSync(file, JSON.stringify(j, null, 2));
    console.log(`[queue] pre-trusted ${key} for Claude Code`);
  } catch (e) { console.error('[queue] pre-trust failed:', e.message); }
}

// Test gate for ⎇ worktree tasks: before the bridge merges a task branch, run
// the project's tests INSIDE the worktree. Detection: package.json "test"
// script (unless it's npm's placeholder) → `npm test`; else a test/ dir →
// `node --test`; else the gate skips. Override per project with
// { "testCmds": { "<project>": "cmd" } } or globally with { "testCmd": "cmd" }.
function detectTestCmd(dir) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const t = pj.scripts && pj.scripts.test;
    if (t && !/no test specified/i.test(t)) return 'npm test';
  } catch (_) {}
  try { if (fs.statSync(path.join(dir, 'test')).isDirectory()) return 'node --test'; } catch (_) {}
  return null;
}
function runTestGate(it, cb) {
  const dir = it.wtPath || it.cwd;
  const cmd = (cfg.testCmds && cfg.testCmds[it.project]) || cfg.testCmd || detectTestCmd(dir);
  if (!cmd || !fs.existsSync(dir)) return cb({ skipped: true });
  console.log(`[queue] #${it.id} test gate: ${cmd} (${dir})`);
  require('child_process').exec(cmd, { cwd: dir, timeout: 5 * 60 * 1000, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
    if (!err) { console.log(`[queue] #${it.id} test gate passed`); return cb({ passed: true, cmd }); }
    console.log(`[queue] #${it.id} test gate FAILED`);
    cb({ failed: true, cmd, output: (String(stdout || '') + '\n' + String(stderr || '')).slice(-4000) });
  });
}

// Queue a prompt, splitting "… then: …" into a dependency chain — each part
// starts only after the previous one lands. Shared by the panel, Telegram,
// and Slack.
// The board is a capability, not a reflex — an agent uses it only if told to.
// For work Gander itself launches (queue tasks, candidates, dispatched sessions)
// we append a short briefing so the swarm actually coordinates. Opt-out via
// cfg.boardInject=false. Zero always-on cost: it rides only launched prompts,
// never every turn (that's what the optional CLAUDE.md snippet is for).
function boardCli() { return `node "${path.join(__dirname, '..', 'scripts', 'board.js').replace(/\\/g, '/')}"`; }

// The optional CLAUDE.md snippet — for INTERACTIVE sessions (which Gander
// doesn't launch, so it can't brief them). Marker-fenced so it's idempotent
// and cleanly removable. This is the only surface that costs always-on tokens,
// which is why it's opt-in and off by default.
const BOARD_MD_START = '<!-- gander:coordination-board -->';
const BOARD_MD_END = '<!-- /gander:coordination-board -->';
function boardSnippet() {
  const cli = boardCli();
  return `${BOARD_MD_START}\n## Coordination board (Gander)\n`
    + `A shared, per-project board lets the agents on a project build on each other's work. Use \`<project>\` = this project's folder name.\n`
    + `- Read first: \`${cli} gems --project <project>\` (durable findings) then \`${cli} read --project <project>\`.\n`
    + `- Post reusable findings: \`${cli} find --project <project> --agent <name> --text "…"\` (\`--refs N,M\` links what it builds on).\n`
    + `- Escalate for a human decision: \`${cli} escalate --project <project> --text "…"\`.\n`
    + `Keep it terse — save real re-derivation, not chatter.\n${BOARD_MD_END}`;
}
function globalClaudeMdPath() { return path.join(os.homedir(), '.claude', 'CLAUDE.md'); }
function boardSnippetPresent() { try { return fs.readFileSync(globalClaudeMdPath(), 'utf8').includes(BOARD_MD_START); } catch (_) { return false; } }
function writeBoardSnippet(add) {
  const p = globalClaudeMdPath();
  let cur = ''; try { cur = fs.readFileSync(p, 'utf8'); } catch (_) {}
  // strip any existing block first (idempotent)
  const stripped = cur.replace(new RegExp(`\\n?${BOARD_MD_START}[\\s\\S]*?${BOARD_MD_END}\\n?`, 'g'), '').trimEnd();
  const next = add ? (stripped ? stripped + '\n\n' : '') + boardSnippet() + '\n' : stripped + '\n';
  try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, next); } catch (e) { console.error('[board] CLAUDE.md write failed:', e.message); return boardSnippetPresent(); }
  console.log(`[board] ${add ? 'added' : 'removed'} board guidance in ${p}`);
  return add;
}
function boardBrief(cwd) {
  if (cfg.boardInject === false) return '';
  const proj = projectFromCwd(cwd);
  const cli = boardCli();
  return `\n\n--- Coordination board (shared with other agents on "${proj}") ---\n`
    + `Before you start, read what others already found: ${cli} gems --project ${proj} (durable findings) and ${cli} read --project ${proj}.\n`
    + `When you learn something the next agent would otherwise re-derive, post it: ${cli} find --project ${proj} --agent <your-name> --text "…" (add --refs N,M to link what it builds on).\n`
    + `If something needs a human decision (risky/destructive/ambiguous), escalate: ${cli} escalate --project ${proj} --text "…".\n`
    + `Keep it terse — a note that saves real re-derivation, not chatter.`;
}

// KC2: a queue task can carry a definition of done — success stated up front,
// so the session knows when to stop (the antidote to re-solving a solved
// problem). It rides the prompt; with the test gate on, tests are the check.
function withDoneWhen(it) {
  let p = it.prompt;
  if (it.doneWhen) p += `\n\nDefinition of done (stop when this is true; don't over-work): ${it.doneWhen}`;
  p += boardBrief(it.wtPath || it.cwd);
  return p;
}
function queueChain(cwd, prompt, doneWhen) {
  const parts = String(prompt).split(/\s*\bthen:\s*/i).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { error: 'empty prompt' };
  let prev = null, first = null;
  const ids = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    // the definition of done rides the FINAL part (the deliverable of the chain)
    const r = queue.add({ cwd, prompt: p, afterId: prev, doneWhen: i === parts.length - 1 ? doneWhen : undefined });
    if (!r.ok) return first ? { ok: true, item: first, ids, error: r.error } : r;
    ids.push(r.item.id);
    prev = r.item.id;
    first = first || r.item;
  }
  return { ok: true, item: first, ids };
}

// ── Task queue scheduler ────────────────────────────────────────────────────
// Every 10s: settle finished queue tasks, then start the next queued goal if a
// slot is free (see bridge/queue.js for the rules). Uses dispatch when it's on,
// the classic terminal launch when it's off.
// ── OpenAI Codex sessions on the floor ──────────────────────────────────────
// bridge/codex.js tails $CODEX_HOME rollouts; here we turn them into agent
// upserts, but only when something CHANGED (state/log/cost) so the activity
// feed doesn't fill with 3-second heartbeats. Pricing comes from cfg.pricing
// (case-insensitive substring keys, USD per million tokens) — an unpriced model
// is $0, Gander's rule for non-Claude models.
function codexPriceFor(model) {
  const m = String(model || '').toLowerCase();
  if (!m || !cfg.pricing || typeof cfg.pricing !== 'object') return null;
  for (const [k, v] of Object.entries(cfg.pricing)) if (k && m.includes(String(k).toLowerCase()) && v && typeof v === 'object') return { input: Number(v.input) || 0, output: Number(v.output) || 0, cacheRead: v.cacheRead !== undefined ? Number(v.cacheRead) : undefined };
  return null;
}
const codexSig = new Map();   // agentId -> last state|log|cost signature
function codexTick() {
  if (cfg.codex === false) return;
  let r;
  try { r = codex.tick({ priceFor: codexPriceFor, liveWindowMs: (Number(cfg.retireIdleSec) || 1500) * 1000 * 1.2, idleAfterMs: 90e3 }); } catch (e) { return; }
  for (const ev of r.events) {
    const sig = `${ev.state}|${ev.log}|${(ev.costUSD || 0).toFixed(4)}|${ev.codex.tokens.total}`;
    const prev = codexSig.get(ev.agentId);
    if (prev === sig) continue;
    const first = !codexSig.has(ev.agentId);
    codexSig.set(ev.agentId, sig);
    const stateChanged = !prev || prev.split('|')[0] !== ev.state;
    const logChanged = !prev || prev.split('|')[1] !== ev.log;
    const e = { ...ev };
    if (!stateChanged) delete e.state;               // quiet update: cost/tokens only
    if (!logChanged) delete e.log;
    if (first) e.log = e.log || `codex session · ${ev.codex.originator || 'codex'}`;
    const res = upsert(e);
    if (res && res.error) console.log(`[codex] upsert ${ev.agentId}: ${res.error}`);
  }
}
setInterval(codexTick, 3000);
setTimeout(codexTick, 1500);

function queueTick() {
  try {
    queue.tick({
      now: () => Date.now(),
      agents: () => Array.from(agents.values()),
      dispatchEnabled: () => !!cfg.dispatch,
      dispatchGet: (sid) => { const s = dispatch.get(sid); return s ? { busy: s.busy, lastResult: s.lastResult, exited: s.exited } : null; },
      dispatchList: () => dispatch.list(),
      startDispatch: (it) => dispatch.start({ cwd: it.wtPath || it.cwd, prompt: withDoneWhen(it), permMode: cfg.launchPermMode || '', cli: claudeCliRaw(), extraFlags: cfg.launchFlags }),
      startTerminal: (it) => { const c = it.wtPath || it.cwd; const r = launchSession(c, null, withDoneWhen(it)); if (r.ok) captureWin(c); return r; },
      // worktree isolation (queue setting): per-task worktree + branch; only the
      // bridge merges back (bridge/git.js)
      wt: {
        start: (it) => { const r = git.worktreeStart(it.cwd, it.id); if (r && r.ok) preTrustFolder(r.wtPath); return r; },
        finish: (it, opts) => git.worktreeFinish(it.cwd, it.wtPath, it.branch, `#${it.id} ${String(it.prompt).slice(0, 60)}`, opts),
        snapshot: (it) => git.worktreeSnapshot(it.wtPath, `#${it.id} ${String(it.prompt).slice(0, 60)}`),
      },
      // review-before-merge: a green branch waits for your 👀 in the rail
      onReview: (it) => {
        pushFeed({ ts: Date.now(), agentId: 'queue', agent: 'queue', project: it.project, sessionId: it.sessionId || '', state: 'awaiting', log: `ready for review: ${String(it.prompt).slice(0, 70)} (${it.branch})`, error: false });
        fireAmbient('awaiting', { project: it.project, name: 'queue task', reason: 'ready for review: ' + String(it.prompt).slice(0, 100) });
        osNotify('Gander — ready for review', `${it.project}: ${String(it.prompt).slice(0, 80)} — approve or request changes in the rail`);
        sendTelegram(`👀 <b>Gander queue</b>
Ready for review in <b>${it.project}</b>: ${String(it.prompt).slice(0, 140)}
⎇ ${it.branch}${it.gate === 'passed' ? ' · 🧪 tests passed' : ''}
Approve or request changes in the dashboard rail.`);
      },
      gate: runTestGate,
      // KC4: hold new queue starts while the plan window is rejected/exhausted
      paused: () => { const rl = dispatch.rateLimit(); return !!(rl && /reject|exhaust/i.test(String(rl.status || ''))); },
      stopDispatch: (sid) => dispatch.stop(sid),
      onDone: (it) => {
        const ok = it.status === 'done';
        const mergeNote = it.merge && it.merge !== 'merged' && it.merge !== 'no changes' ? ` · ${it.merge}` : (it.merge === 'merged' ? ' · merged ✓' : '');
        pushFeed({ ts: Date.now(), agentId: 'queue', agent: 'queue', project: it.project, sessionId: it.sessionId || '', state: ok ? 'done' : 'error', log: `task ${ok ? 'finished' : 'failed'}: ${it.prompt.slice(0, 70)}${it.error ? ' — ' + it.error : ''}${mergeNote}`, error: !ok });
        fireAmbient(ok ? 'done' : 'error', { project: it.project, name: 'queue task', reason: it.prompt.slice(0, 120) });
        if (!ok) sendTelegram(`⚠️ <b>Gander queue</b>\nTask failed in <b>${it.project}</b>: ${String(it.prompt).slice(0, 140)}\n${it.error || ''}${mergeNote}`);
        else if (cfg.queueTelegram) sendTelegram(`✅ <b>Gander queue</b>\nFinished in <b>${it.project}</b>: ${String(it.prompt).slice(0, 140)}${mergeNote}`);
        console.log(`[queue] #${it.id} ${it.status} (${it.project})${mergeNote}`);
      },
    });
  } catch (e) { console.error('[queue] tick error:', e.message); }
}

// ── background process scan — shared by /api/processes and the floor's robots ──
// One PowerShell snapshot, attributed by bridge/procs.js, cached briefly.
// snapshot() kicks a lazy refresh when the cache is >30s old, so the robots stay
// current while the dashboard is open and nothing scans when it isn't.
const procsCache = { at: 0, list: [], inflight: null };
let procsFails = 0;
function refreshProcs(cb) {
  // The scan shells out to PowerShell and takes ~9s on a busy machine, so a 4s
  // TTL meant respawning it almost continuously — load that made it slower still.
  if (Date.now() - procsCache.at < 15000) { if (cb) cb(procsCache.list); return; }
  if (procsCache.inflight) { if (cb) procsCache.inflight.push(cb); return; }
  procsCache.inflight = cb ? [cb] : [];
  execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'list-procs.ps1')],
    { timeout: 30000, windowsHide: true, maxBuffer: 12e6 }, (err, stdout) => {
      // A timed-out or unparseable scan must NOT read as "no processes" — that
      // silently empties the server room. Keep the last good list and say so.
      let data = null;
      try { data = JSON.parse(String(stdout || '')); } catch (_) {}
      if (err || !data || !Array.isArray(data.procs)) {
        procsFails++;
        if (procsFails === 1 || procsFails % 10 === 0) console.log(`[procs] scan failed (${err ? err.message.slice(0, 60) : 'unparseable output'}) — keeping the last ${procsCache.list.length} process(es)`);
        procsCache.at = Date.now() - 10000;            // retry sooner than a full TTL
        const cbs0 = procsCache.inflight || []; procsCache.inflight = null;
        for (const f of cbs0) { try { f(procsCache.list); } catch (_) {} }
        return;
      }
      procsFails = 0;
      const all = data.procs;
      // each Gander-launched session's window pid → its descendant pids
      const children = new Map();
      for (const p of all) { if (!children.has(p.ppid)) children.set(p.ppid, []); children.get(p.ppid).push(p.pid); }
      const descendants = (root) => {
        const set = new Set(); const stack = [root];
        while (stack.length) { const x = stack.pop(); for (const ch of (children.get(x) || [])) { if (!set.has(ch)) { set.add(ch); stack.push(ch); } } }
        return set;
      };
      const sess = [];
      for (const a of agents.values()) {
        if (!a.root || !a.cwd) continue;
        const w = sessionWindows.get(projKeyOf(a.cwd));
        if (w) sess.push({ sid: a.sessionId || String(a.id).replace(/^sess:/, ''), project: a.project, set: descendants(w.pid) });
      }
      const knownProjects = [];
      const seenCwd = new Set();
      for (const a of agents.values()) if (a.cwd) { const c = String(a.cwd).toLowerCase(); if (!seenCwd.has(c)) { seenCwd.add(c); knownProjects.push({ cwd: c, project: a.project, sid: a.sessionId || String(a.id).replace(/^sess:/, '') }); } }
      // registry projects too — so a parked session's window title still names its
      // folder. The home dir is Global, not a project — never a match target.
      try {
        const home = String(os.homedir()).toLowerCase();
        const pc = projects.getConfig();
        for (const k of (pc.known || []).concat(pc.roots || [])) {
          const c = String(k).toLowerCase();
          if (c === home || seenCwd.has(c)) continue;
          seenCwd.add(c); knownProjects.push({ cwd: c, project: path.basename(String(k)), sid: null });
        }
      } catch (_) {}
      procsCache.list = procsMod.attribute(all, process.pid, sess, knownProjects);
      procsCache.at = Date.now();
      const cbs = procsCache.inflight || []; procsCache.inflight = null;
      for (const f of cbs) { try { f(procsCache.list); } catch (_) {} }
    });
}

// Stalled mid-goal: a session with a stated goal whose turn ended (Stop → idle)
// on a message that reads like a question — it's waiting on an answer, not done.
// Deterministic heuristic: last message asks something + idle ≥ stallMinutes.
let STALL_MS = Math.max(0, (cfg.stallMinutes === undefined ? 3 : Number(cfg.stallMinutes) || 0) * 60000);
const ASKY = /\?\s*["')\]]*\s*$|\b(should i|shall i|want me to|would you like( me)? to|do you want( me)? to|let me know (if|when|which|what|how)|say (go|the word)|which (option|approach|one|direction)|awaiting your|your call|before i (proceed|continue|start)|ready when you are|waiting (on|for) (you|your))\b/i;
function isStalled(a, now) {
  if (!STALL_MS || !a.root || a.closed || a.desktop || a.remote) return false;
  if (a.state !== 'idle' || !a.goal || !a.lastMessage) return false;
  if (now - (a.updatedAt || 0) < STALL_MS) return false;
  return ASKY.test(String(a.lastMessage).slice(-400));
}

// The floor at a glance (bridge/floor.js): what the phone page, /status and the
// connector's gander_floor all read.
// Daily reachability sweep of the external sources (opt-in from the 🌐 Sources
// panel): a host that answered last time and does not now gets one Telegram line.
setInterval(async () => {
  if (!cfg.sourcesDailyCheck) return;
  try {
    const v = sourcesStore.view(sourceProjects());
    if (v.lastCheckAt && Date.now() - v.lastCheckAt < 23 * 3600000) return;
    const before = { ...sourcesStore.checks() };
    const hosts = sources.checkable(v.rows);
    if (!hosts.length) return;
    const after = await sourcesStore.check(hosts);
    const down = Object.values(after).filter((c) => !c.ok && before[c.host] && before[c.host].ok);
    if (down.length) sendTelegram('🌐 <b>Gander</b>\n' + down.map((c) => { const row = v.rows.find((r) => r.host === c.host); return `<b>${c.host}</b> is not answering (${c.error || c.status}) · used by ${row ? row.projects.map((p) => p.name).join(', ') : '?'}`; }).join('\n'));
  } catch (_) {}
}, 15 * 60000).unref();

// Every session you can reach: the tiles on the floor, plus the windows Claude
// Code still has open whose tile retired after a long idle ("resting"). An open
// window is always worth a message — the inbox wakes it.
function floorRows(opts = {}) {
  const now = Date.now();
  const live = floor.rows(Array.from(agents.values()), now, { isStalled });
  if (opts.resting === false) return live;
  let reg = [];
  try { reg = peers.openSessions(); } catch (_) {}
  return floor.merge(live, floor.resting(reg, live, now, { muted }));
}

// Send text into a session from afar and make sure it gets there: a hosted
// (Dispatch) session over stdin, a terminal / VS Code session straight into its
// inbox, anything else through the queued channel PLUS a wake sweep — the point
// of a poke is an idle window, and an idle window never fires the Stop hook that
// would otherwise collect the message.
async function pokeSession(sessionId, text, from, opts = {}) {
  const sid = String(sessionId || '');
  if (!/^[\w-]+$/.test(sid)) return { error: 'bad session id' };
  const msg = String(text || '').trim() || floor.DEFAULT_POKE;
  const k = 'sess:' + sid;
  if (awaitTimers.has(k)) { clearTimeout(awaitTimers.get(k)); awaitTimers.delete(k); }
  if (dispatch.isHosted(sid)) { const r = dispatch.send(sid, msg); if (r.ok) console.log(`[poke←${from}] ${sid} via dispatch`); return r.ok ? { ...r, instant: true, via: 'dispatch' } : r; }
  if (cfg.inboxDeliver !== false && peers.canDeliver(sid)) {
    const d = await peers.deliver(sid, msg, { fromName: 'gander' });
    if (d.ok) { console.log(`[poke←${from}] ${sid} via inbox`); return { ok: true, instant: true, via: 'inbox' }; }
  }
  const r = queueCommand(sid, 'message', msg);
  if (r.error) return r;
  const wake = opts.wake !== false;   // a poke always wakes; a reply follows "Wake on send"
  console.log(`[poke←${from}] ${sid} queued${wake ? ' + wake sweep' : ''}`);
  if (wake) runNudgeSweep();
  return { ok: true, instant: false, via: 'queued', woke: wake };
}

// 💤 Idle alerts: a Telegram/Slack ping when a session has sat idle for
// cfg.idleAlertMinutes (0 = off), once per idle stretch, reply-routable so the
// answer goes to that session. Quiet hours apply (kind 'idle').
const idleSeen = new Map();
setInterval(() => {
  try {
    const minutes = Number(cfg.idleAlertMinutes) || 0;
    if (!minutes) { if (idleSeen.size) idleSeen.clear(); return; }
    for (const r of floor.idleDue(floorRows({ resting: false }), minutes, idleSeen)) {
      console.log(`[idle] ${r.name} idle ${r.idleFor}`);
      sendTelegram(floor.idleAlertText(r, { dashUrl: remoteLink() }), (mid) => { if (mid) alertMsgMap.set(mid, r.sessionId); });
    }
  } catch (_) {}
}, 60000).unref();

function snapshot() {
  const list = Array.from(agents.values());
  const now = Date.now();
  const localNames = gpu.installedNames();
  for (const a of list) {
    a.localModel = a.model && gpu.isLocalModel(a.model, localNames) ? true : undefined;
    const active = a.state !== 'idle' && a.state !== 'done';
    a.runaway = active && (a.runawayManual || ((Number(a.burnRate) || 0) >= BURN_ALERT && (a.burnStreak || 0) >= 2));
    if (a.runaway && !a._wasRunaway) fireAmbient('runaway', a);     // burn-rate flipped to runaway
    a._wasRunaway = a.runaway;
    if (a.root && a.cwd) { const w = sessionWindows.get(projKeyOf(a.cwd)); a.winPid = w ? w.pid : undefined; }
    a.stalled = isStalled(a, now) || undefined;
    if (a.stalled && !a._stalledFed) {          // announce once per stall (feed + desktop toast, no Telegram — it's a heuristic)
      a._stalledFed = true;
      pushFeed({ ts: now, agentId: a.id, agent: a.name || a.id, project: a.project || '', sessionId: a.sessionId || '', state: 'idle', log: `went quiet mid-goal: ${String(a.goal).slice(0, 70)}`, error: false });
      osNotify('Gander — went quiet mid-goal', `${a.project || 'a session'} stopped on a question — it may be waiting on you`);
    }
    if (!a.stalled && a.state !== 'idle') a._stalledFed = false;
    // B6b long-run nudge: a session grinding autonomously past the threshold —
    // the persistence guard ("you may already be done; verify before continuing").
    // Opt-in: cfg.longRunMinutes (0 = off).
    const lrm = Number(cfg.longRunMinutes) || 0;
    a.longRun = (lrm > 0 && a.root && a.runStartAt && (now - a.runStartAt) > lrm * 60000) || undefined;
  }
  const byProject = {};
  for (const a of list) {
    const pj = a.project || 'unknown';
    if (!byProject[pj]) byProject[pj] = { project: pj, total: 0, sessions: new Set(), states: {} };
    byProject[pj].total++;
    if (a.sessionId) byProject[pj].sessions.add(a.sessionId);
    byProject[pj].states[a.state] = (byProject[pj].states[a.state] || 0) + 1;
  }
  const projects = Object.values(byProject).map((p) => ({
    project: p.project, total: p.total, sessions: p.sessions.size, states: p.states, muted: muted.has(p.project),
  }));
  const pending = {};
  for (const [sid, q] of commands) if (q.length) pending[sid] = q.length;
  // decorate hosted agents with their first pending permission so tiles/modal can Allow/Deny
  const perms = dispatch.pendingList().concat(hookPermPendingList());
  let regBySid = new Map();
  try { for (const p of peers.readRegistry()) regBySid.set(p.sessionId, p); } catch (_) {}
  for (const a of list) {
    if (!a.root || !a.sessionId) continue;
    if (a.transcriptPath) { try { Object.assign(a, sessionmeta.forTile(a.transcriptPath)); } catch (_) {} }
    const reg = regBySid.get(a.sessionId);
    if (reg) {
      a.peerName = reg.name || undefined;                       // the name other sessions use to message it
      if (reg.pid && !sessClaude.has(a.sessionId)) { try { linkClaudePid(a.sessionId, reg.pid, reg.cwd || a.cwd); } catch (_) {} }   // registry = exact claude.exe pid
    }
    a.inbox = peers.canDeliver(a.sessionId) || undefined;      // replies can go straight into its inbox
    const mine = perms.filter((p) => p.sessionId === a.sessionId);
    a.perm = mine.length ? { requestId: mine[0].requestId, tool: mine[0].tool, detail: mine[0].detail, hasSuggestions: !!(mine[0].suggestions || []).length, ts: mine[0].ts, input: previewInput(mine[0].tool, mine[0].input, a.cwd) } : undefined;
    a.permCount = mine.length || undefined;
    if (dispatch.isHosted(a.sessionId)) a.dispatch = true;
    a.feed = mod.forSession(a.sessionId) || undefined;        // exact telemetry from the gander-feed mod, when one is live
  }
  // fleet: merge remote peers' agents AFTER local decoration (their sessionIds
  // never match local windows/dispatch, and they arrive pre-tagged machine/remote)
  const remote = fleet.agents();
  const all = remote.length ? list.concat(remote) : list;
  if (remote.length) {
    for (const a of remote) {
      const pj = a.project || 'unknown';
      const hit = projects.find((p) => p.project === pj);
      if (hit) { hit.total++; if (a.sessionId) hit.sessions++; hit.states[a.state] = (hit.states[a.state] || 0) + 1; }
      else projects.push({ project: pj, total: 1, sessions: a.sessionId ? 1 : 0, states: { [a.state]: 1 }, muted: false });
    }
  }
  // floor robots: serve the cached process list; refresh lazily in the background
  if (process.platform === 'win32' && Date.now() - procsCache.at > 30000 && !procsCache.inflight) refreshProcs();
  // queue counts for the floor's Ticket Bot station
  let _qq = 0, _qr = 0;
  try { for (const it of queue.list().items) { if (it.status === 'queued') _qq++; else if (it.status === 'running') _qr++; } } catch (_) {}
  return {
    agents: all, projects, muted: [...muted], pending, budget: budgetState,
    queue: { queued: _qq, running: _qr },
    board: board.summary(),
    escalations: board.openEscalations(),
    collisions: collisionTracker.active(Date.now()).filter((c) => !collisionDismissed.has(c.key)),
    connector: (() => { try { const h = connectorHealth(); return h.status === 'stale' ? { stale: true, urlChangedAt: h.urlChangedAt, lastCallAt: h.lastCallAt } : null; } catch (_) { return null; } })(),
    // only HELD commands need you; a flagged one already ran, so it lives in the Safety panel and the feed
    dangers: guardLog.filter((g) => g.action !== 'flag' && !guardDismissed.has(g.id) && Date.now() - g.at < 6 * 3600e3).slice(0, 20).map(({ passKey, ...g }) => g),
    plans: board.pendingPlans(),
    teams: (() => { try { return teams.readTeams(); } catch (_) { return []; } })(),
    planLimits,
   // Agent Teams on the floor (empty unless Claude wrote team files)
    proposals: (() => { try { return (queue.list().items || []).filter((x) => x.status === 'proposed').map((x) => ({ id: x.id, project: x.project, prompt: x.prompt, doneWhen: x.doneWhen || '', source: x.source || '', createdAt: x.createdAt })); } catch (_) { return []; } })(),
    reviews: (() => { try { return (queue.list().items || []).filter((x) => x.status === 'review').map((x) => ({ id: x.id, project: x.project, cwd: x.cwd, prompt: x.prompt, branch: x.branch, gate: x.gate, reviewAt: x.reviewAt })); } catch (_) { return []; } })(),
    boardPosts: board.recent(Date.now() - 20000),   // last 20s — the floor animates a goose pinning a note
    procs: procsMod.decorate(procsMod.compact(procsCache.list), claudeSessionMap()),
    fleet: fleet.status(),
    dispatch: { enabled: !!cfg.dispatch, sessions: dispatch.list().length, permissions: perms.length, rateLimit: dispatch.rateLimit() },
    build: distBuild(),   // long-open tabs watch this and reload themselves when the dashboard is rebuilt
  };
}

// Identity of the SERVED dashboard bundle — a hash of dist/index.html (its
// hashed asset names change every build). A dashboard tab left open for days
// keeps running old code no matter what the service worker does; comparing
// this id on every poll lets the app reload itself the moment the bundle on
// disk is newer than the one it's running.
let _distBuild = { id: null, at: 0 };
function distBuild() {
  // re-hash at most every 30s: `npm run build` without a bridge restart still
  // propagates to open tabs within a poll or two
  if (_distBuild.id && Date.now() - _distBuild.at < 30000) return _distBuild.id;
  try {
    const html = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'dist', 'index.html'));
    _distBuild = { id: require('crypto').createHash('sha1').update(html).digest('hex').slice(0, 12), at: Date.now() };
  } catch (_) { _distBuild = { id: 'unknown', at: Date.now() }; }
  return _distBuild.id;
}

// ── Claude Code hook payload → registry events ───────────────────────────────
// Maps the raw JSON a Claude Code hook POSTs to /api/hook into agent updates,
// so the dashboard is driven automatically by real tool activity (no piping).
function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

function toolDetail(p) {
  const i = p.tool_input || {};
  if (i.file_path) return ' ' + String(i.file_path).split(/[\\/]/).pop();
  if (i.command) return ' ' + String(i.command).slice(0, 40);
  if (i.pattern) return ' /' + i.pattern + '/';
  if (i.description) return ' ' + String(i.description).slice(0, 40);
  return '';
}

function toolState(name, input) {
  if (!name) return 'thinking';
  if (/^(Read|Glob|LS|NotebookRead)$/.test(name)) return 'reading';
  if (/^(Grep|WebSearch|WebFetch)$/.test(name)) return 'reading';
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) return 'coding';
  if (name === 'Bash') {
    const c = ((input && input.command) || '').toLowerCase();
    return /\b(test|jest|pytest|vitest|mocha|go test|cargo test)\b/.test(c) ? 'testing' : 'coding';
  }
  if (name === 'Task') return 'spawning';
  if (/^mcp__/.test(name)) return 'reading';
  return 'thinking';
}

// A sub-agent's REAL task name ("Write teams.js unit tests") plus its own spend.
// Claude Code writes agent-<id>.meta.json next to the parent transcript at spawn,
// so this needs no correlation guessing even when a batch is spawned at once.
// Before that file lands, fall back to the generic type; the next event retries.
function subInfo(p) {
  try {
    const d = subagents.describe(p.agent_id, p.transcript_path, (m) => usage.rateFor(m, cfg.pricing || {}));
    if (!d || !d.name) return {};
    return {
      name: d.name,
      sub: { agentType: d.agentType, background: d.background, tokens: d.tokens, model: d.model, durationMs: d.durationMs, toolUses: d.toolUses },
      costUSD: d.costUSD || undefined,
    };
  } catch (_) { return {}; }
}

function mapHookToEvents(p) {
  const project = projectFromCwd(p.cwd);
  const sessionId = p.session_id || 'unknown';
  const rootId = 'sess:' + sessionId;              // each session is its own root node
  const sub = p.agent_id && p.agent_id !== p.session_id;
  const subId = 'agent:' + p.agent_id;
  const base = { project, sessionId, cwd: p.cwd, transcriptPath: p.transcript_path };
  switch (p.hook_event_name) {
    case 'SessionStart':
      return [{ ...base, agentId: rootId, name: project, root: true, state: 'thinking', log: 'session started · ' + project }];
    // Agent Teams: the payloads carry little beyond session/cwd today, so pick
    // up any task/teammate fields opportunistically and keep the line useful.
    case 'TaskCreated': {
      const what = String(p.task_subject || p.subject || (p.task && (p.task.subject || p.task.description)) || p.description || '').slice(0, 100);
      return [{ ...base, agentId: rootId, name: project, root: true, log: `📝 team task created${what ? ': ' + what : ''}` }];
    }
    case 'TaskCompleted': {
      const what = String(p.task_subject || p.subject || (p.task && (p.task.subject || p.task.description)) || p.description || '').slice(0, 100);
      return [{ ...base, agentId: rootId, name: project, root: true, log: `✅ team task completed${what ? ': ' + what : ''}` }];
    }
    case 'TeammateIdle': {
      const who = String(p.teammate_name || p.teammate || p.agent_name || '').slice(0, 60);
      return [{ ...base, agentId: rootId, name: project, root: true, state: 'idle', log: `💤 teammate idle${who ? ': ' + who : ''}` }];
    }
    case 'PermissionRequest': {
      // parked for the rail (see hookPermRegister); tile goes awaiting even if the bridge never saw this session before
      const what = String((p.tool_input && (p.tool_input.command || p.tool_input.file_path || p.tool_input.description)) || '').slice(0, 100);
      return [{ ...base, agentId: rootId, name: project, root: true, state: 'awaiting', log: `permission: ${p.tool_name || 'tool'}${what ? ' — ' + what : ''}` }];
    }
    case 'UserPromptSubmit': {
      // A substantive prompt becomes the session's current goal (used by the
      // stalled-mid-goal check). "yes"/"go" continues the previous goal.
      const pr = String(p.prompt || '').trim();
      const goal = pr.length >= 8 && !pr.startsWith('<') && patterns.classifyPrompt(pr) !== 'approval' ? pr.replace(/\s+/g, ' ').slice(0, 200) : undefined;
      return [{ ...base, agentId: rootId, name: project, root: true, state: 'thinking', goal, log: (p.prompt || 'new prompt').slice(0, 60) }];
    }
    case 'PostToolUse': {
      const id = sub ? subId : rootId;
      const out = [];
      // sub-agents carry their latest narration live (emit.js tails the sub-agent transcript)
      if (sub) out.push({ ...base, agentId: id, parentId: rootId, name: p.agent_type || ('sub-' + String(p.agent_id).slice(0, 6)), lastMessage: p._lastMessage, ...projects.agentMeta(p.cwd, p.agent_type), ...subInfo(p) });
      else out.push({ ...base, agentId: id, root: true, name: project });
      out.push({ ...base, agentId: id, state: toolState(p.tool_name, p.tool_input), log: (p.tool_name || 'tool') + toolDetail(p), sig: daylog.signalOf(p.tool_name, p.tool_input) });
      return out;
    }
    case 'PostToolUseFailure': {
      const id = sub ? subId : rootId;
      const out = [];
      if (sub) out.push({ ...base, agentId: id, parentId: rootId, name: p.agent_type || ('sub-' + String(p.agent_id).slice(0, 6)), ...projects.agentMeta(p.cwd, p.agent_type), ...subInfo(p) });
      else out.push({ ...base, agentId: id, root: true, name: project });
      out.push({ ...base, agentId: id, state: 'error', log: (p.tool_name || 'tool') + ' failed' });
      return out;
    }
    // ── newer Claude Code events ──────────────────────────────────────────
    case 'PreCompact':
      return [{ ...base, agentId: rootId, root: true, log: 'compacting context…' + (p.reason ? ' (' + String(p.reason).slice(0, 40) + ')' : '') }];
    case 'PostCompact': {
      const saved = Number(p.tokensSaved || p.tokens_saved || 0);
      return [{ ...base, agentId: rootId, root: true, log: 'context compacted' + (saved ? ' · freed ~' + Math.round(saved / 1000) + 'k tokens' : '') }];
    }
    case 'PermissionDenied': {
      const what = String(p.tool_name || p.tool || '').slice(0, 40);
      const why = String(p.reason || p.message || '').slice(0, 80);
      return [{ ...base, agentId: sub ? subId : rootId, root: !sub, log: `⛔ denied: ${what}${why ? ' — ' + why : ''}` }];
    }
    case 'StopFailure': {
      const err = String(p.error || p.lastError || p.message || 'the turn ended with an error').slice(0, 120);
      return [{ ...base, agentId: rootId, root: true, state: 'error', log: 'turn failed: ' + err }];
    }
    case 'Elicitation': {
      const who = String(p.server || p.mcp_server || 'an MCP server').slice(0, 40);
      const ask = String(p.prompt || p.message || p.question || '').slice(0, 100);
      return [{ ...base, agentId: rootId, root: true, state: 'awaiting', awaitMsg: `${who} is asking: ${ask || 'needs your input'}`, log: `${who} needs input` }];
    }
    case 'ElicitationResult':
      return [{ ...base, agentId: rootId, root: true, state: 'thinking', log: 'answered the MCP prompt' }];
    case 'WorktreeCreate':
      return [{ ...base, agentId: rootId, root: true, log: '⎇ worktree created' + (p.branch ? ' · ' + String(p.branch).slice(0, 50) : '') }];
    case 'WorktreeRemove':
      return [{ ...base, agentId: rootId, root: true, log: '⎇ worktree removed' + (p.branch ? ' · ' + String(p.branch).slice(0, 50) : '') }];
    case 'PreModelSwitch':
      return [{ ...base, agentId: rootId, root: true, log: 'switching model → ' + String(p.toModel || p.to_model || p.newModel || '?').slice(0, 40) }];
    case 'PostModelSwitch': {
      const to = String(p.toModel || p.to_model || p.newModel || p.model || '').slice(0, 60);
      return [{ ...base, agentId: rootId, root: true, model: to || undefined, log: 'model is now ' + (to || 'changed') }];
    }
    case 'CwdChanged': {
      const to = String(p.newCwd || p.new_cwd || p.to || p.cwd || '');
      if (!to) return [];
      return [{ ...base, agentId: rootId, root: true, cwd: to, name: projectFromCwd(to), log: 'moved to ' + projectFromCwd(to) }];
    }
    case 'DirectoryAdded':
      return [{ ...base, agentId: rootId, root: true, log: '+ dir ' + String(p.directory || p.path || '').split(/[\/]/).pop().slice(0, 40) }];
    case 'ConfigChange':
      return [{ ...base, agentId: rootId, root: true, log: 'config changed' + (p.filePath ? ' · ' + String(p.filePath).split(/[\/]/).pop().slice(0, 40) : '') }];

    case 'SubagentStart':
      return [{ ...base, agentId: subId, parentId: rootId, name: p.agent_type || 'subagent', state: 'spawning', log: 'subagent started', ...projects.agentMeta(p.cwd, p.agent_type), ...subInfo(p) }];
    case 'SubagentStop':
      // The SubagentStop payload carries the sub-agent's own final text + its agent_id,
      // so this is correctly attributed even across a parallel swarm (verified empirically).
      return [{ ...base, agentId: subId, state: 'done', log: 'subagent finished', lastMessage: p.last_assistant_message, ...subInfo(p) }];
    case 'Notification': {
      // Prefer the structured notification_type (permission_prompt · idle_prompt ·
      // auth_success · elicitation_dialog/complete) over grepping the message text.
      const ntype = String(p.notification_type || p.type || '').toLowerCase();
      const msg = String(p.message || '').trim();
      if (ntype === 'auth_success' || ntype === 'elicitation_complete' || ntype === 'elicitation_response' || (!ntype && /auth|success|login/.test(msg.toLowerCase()))) return [];   // not an input request
      const reason = msg || (
        ntype === 'permission_prompt' ? 'Claude needs your permission to use a tool'
          : ntype === 'elicitation_dialog' ? 'An MCP tool is asking for input'
            : 'Claude is waiting for your input');
      return [{ ...base, agentId: rootId, root: true, name: project, state: 'awaiting', log: reason.slice(0, 80), awaitMsg: reason.slice(0, 200) }];
    }
    case 'Stop':
      return [{ ...base, agentId: rootId, root: true, name: project, state: 'idle', log: 'turn complete', lastMessage: p._lastMessage }];
    case 'SessionEnd':
      return [{ ...base, agentId: rootId, root: true, name: project, state: 'idle', closed: true, log: 'session ended' }];
    default:
      return [];
  }
}

// ── HTTP helpers ────────────────────────────────────────────────────────────
// C1: operator-set command strings (editor / claude CLI / launch flags) get
// interpolated into shell:true command lines, so reject shell metacharacters that
// could break out and execute. Apostrophes and parens are allowed (real Windows
// paths: "C:\Users\O'Brien", "Program Files (x86)").
const SHELL_META = /["`$&|;<>^%\r\n]/;
function badCliString(v) { return SHELL_META.test(String(v == null ? '' : v)); }

// C3: confine cwd-taking endpoints to directories the user actually manages —
// configured project roots (and anything under them), known session cwds, live
// agent cwds, or ~/.claude (global). Blocks a crafted cwd from rooting a write or
// read elsewhere on disk. The literal 'global' maps to the user home.
function isAllowedCwd(cwd) {
  if (!cwd) return false;
  if (cwd === 'global') return true;
  let k; try { k = projects.keyOf(cwd); } catch (_) { return false; }
  if (k === projects.keyOf(os.homedir())) return true;
  const under = (base) => {
    let b; try { b = projects.keyOf(base); } catch (_) { return false; }
    return !!b && (k === b || k.startsWith(b + path.sep));
  };
  const pc = projects.getConfig();
  if ((pc.roots || []).some(under)) return true;
  if ((pc.known || []).some(under)) return true;
  for (const a of agents.values()) if (a && a.cwd && under(a.cwd)) return true;
  return false;
}
function assertCwd(res, cwd) {
  if (isAllowedCwd(cwd)) return true;
  sendJson(res, 403, { error: "that folder isn't a known project — add it under Manage → Projects first" });
  return false;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.json': 'application/json', '.glb': 'model/gltf-binary',
};

// Repo art assets (sprite sheets for the floor's sprite mode) — read-only,
// images only, path-confined to the assets/ folder. Served under /art/ because
// /assets/ belongs to the built dashboard bundle.
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
function serveAsset(req, res) {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/art\//, '');
  const ext = path.extname(rel).toLowerCase();
  if (!/^[\w.-]+$/.test(rel) || !['.png', '.jpg', '.jpeg', '.webp', '.gif', '.glb'].includes(ext)) { res.writeHead(404); res.end(); return; }
  const fp = path.join(ASSETS_DIR, rel);
  fs.readFile(fp, (err, buf) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'max-age=3600' });
    res.end(buf);
  });
}

function serveStatic(req, res) {
  if (req.url.startsWith('/art/')) return serveAsset(req, res);
  const base = webRoot();
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/') rel = '/index.html';
  const filePath = path.join(base, path.normalize(rel));
  // prevent path traversal outside the web root
  if (!filePath.startsWith(base)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const headers = { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' };
    // index.html points at content-hashed bundles, so it must never be cached or a new
    // build won't load. The hashed assets themselves are safe to cache forever.
    if (/(^|[\\/])index\.html$/.test(filePath)) headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
    else if (/[\\/]assets[\\/]/.test(filePath)) headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    res.writeHead(200, headers);
    res.end(data);
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { resolve(null); }
    });
  });
}
// Larger-limit reader for image uploads (base64 data URLs are big).
function readBodyLarge(req, maxBytes = 14e6) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > maxBytes) { try { req.destroy(); } catch (_) {} resolve(null); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

// ── Server ──────────────────────────────────────────────────────────────────
// A single throwing route must never take the whole bridge down (a dead bridge
// is why "everything stops working"). Keep the long-lived local server alive and
// log the fault instead of exiting on an unhandled error from any one request.
process.on('uncaughtException', (e) => console.error('[bridge] uncaught:', e && e.stack || e));
process.on('unhandledRejection', (e) => console.error('[bridge] unhandled rejection:', e && e.stack || e));

// Where the phone console can actually be reached. Settings shows this so no one
// has to go hunting for a LAN IP — and says plainly when remote access is off,
// which is the usual reason a phone sits there failing to connect.
function phoneAccess() {
  const urls = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const ni of ifaces[name] || []) {
        // IPv4 only: a link-local IPv6 URL is not something anyone types into a phone
        if (ni.internal || !(ni.family === 'IPv4' || ni.family === 4)) continue;
        urls.push('http://' + ni.address + ':' + argPort + '/phone');
      }
    }
  } catch (_) {}
  let tunnelUrl = '';
  try { const t = tunnel.status(); if (t && t.url) tunnelUrl = t.url.replace(/\/$/, '') + '/phone'; } catch (_) {}
  return { remote: !!ALLOW_REMOTE, tokenSet: !!ACCESS_TOKEN, urls: urls.slice(0, 6), port: argPort, viaTunnel: !!cfg.phoneViaTunnel, tunnelUrl, tokenNeedsRestart: !!(cfg.accessToken && !ACCESS_TOKEN) };
}

// The link Telegram / Slack messages carry. A localhost address is useless on a
// phone, so: your own URL if you set one (and it is not localhost), else the phone
// console through the connector tunnel with the token, else the LAN phone page with
// the token when remote access is on, else no link at all (better than a dead one).
function remoteLink() {
  const own = String(cfg.dashboardUrl || process.env.AOC_DASH_URL || '').trim();
  if (own && !/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(own)) return own;
  const pa = phoneAccess();
  if (pa.viaTunnel && pa.tunnelUrl && ACCESS_TOKEN) return pa.tunnelUrl + '?token=' + ACCESS_TOKEN;
  if (ALLOW_REMOTE && ACCESS_TOKEN && pa.urls[0]) return pa.urls[0] + '?token=' + ACCESS_TOKEN;
  return '';
}

// What the phone console needs, and nothing else: what the tunnel may carry when
// `phoneViaTunnel` is on (the full dashboard, hooks and config stay loopback-only).
const PHONE_PATHS = new Set(['/phone', '/phone.html', '/api/phone', '/api/floor', '/api/poke', '/api/permissions/answer', '/api/queue/action', '/api/resume-reply', '/manifest.webmanifest']);

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {

  // The MCP connector has its own gate (Origin + token, see mcp.js) so a tunnel
  // can reach it while the rest of the bridge stays loopback-only.
  if (url === '/mcp' || url.startsWith('/mcp/')) { if (await mcpHandle(req, res, url)) return; }

  // Localhost-only guard (unless remote access is explicitly enabled): reject a
  // non-loopback Host header (defeats DNS-rebinding) and any cross-origin request
  // (defeats a malicious web page CSRFing the bridge). No Origin = server-side hook
  // POSTs, which are allowed.
  // A call through the connector tunnel (or any reverse proxy) lands on loopback
  // wearing proxy headers: treat it as remote, never as the frictionless local case.
  const proxied = !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);
  // Opt-in: the phone console through the same tunnel, token required, these paths only.
  const phonePath = PHONE_PATHS.has(url) || /^\/(favicon|icon|gander)\.png$/.test(url);
  const phoneViaTunnel = proxied && phonePath && !!cfg.phoneViaTunnel && !!ACCESS_TOKEN;
  if (!ALLOW_REMOTE && !phoneViaTunnel) {
    const host = String(req.headers.host || '');
    if (!/^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?$/i.test(host)) { res.writeHead(403); res.end('forbidden'); return; }
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?$/i.test(origin)) { res.writeHead(403); res.end('forbidden'); return; }
  }

  // Remote access token: with remote access enabled AND a token configured
  // (cfg.accessToken / AOC_TOKEN), every non-loopback request must present it —
  // `X-Gander-Token` header, `?token=` on first load (sets a cookie), or the
  // cookie itself. Loopback stays frictionless so local hooks/dashboard never
  // need it. See docs/REMOTE.md for the phone/Tailscale recipe.
  if ((ALLOW_REMOTE || phoneViaTunnel) && ACCESS_TOKEN) {
    const ra = String(req.socket.remoteAddress || '');
    const loopback = !proxied && (ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1');
    if (!loopback) {
      const u = new URL(req.url, 'http://x');
      const presented = [u.searchParams.get('token') || '', String(req.headers['x-gander-token'] || ''), (/(?:^|;\s*)aoc_token=([^;]+)/.exec(String(req.headers.cookie || '')) || [])[1] || ''];
      const ok = presented.some((t) => t && tokenEq(decodeURIComponent(t), ACCESS_TOKEN));
      if (!ok) { res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('Gander: access token required (open with ?token=... once, or send X-Gander-Token)'); return; }
      if (u.searchParams.get('token')) res.setHeader('Set-Cookie', 'aoc_token=' + encodeURIComponent(u.searchParams.get('token')) + '; Path=/; HttpOnly; SameSite=Lax');
    }
  }

  if (req.method === 'OPTIONS') { sendJson(res, 204, {}); return; }

  if (url === '/api/state' && req.method === 'GET') {
    return sendJson(res, 200, snapshot());
  }

  if (url === '/api/feed' && req.method === 'GET') {
    return sendJson(res, 200, { events: feed.slice(0, 200) });
  }

  if (url === '/api/search' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await search.search(body && body.q, body || {}));
  }

  if (url === '/api/budget' && req.method === 'GET') {
    return sendJson(res, 200, budgetState);
  }
  if (url === '/api/budget' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    if (body.daily !== undefined) { budget.daily = Number(body.daily) || 0; cfg.dailyBudget = budget.daily; }
    if (body.session !== undefined) { budget.session = Number(body.session) || 0; cfg.sessionBudget = budget.session; }
    if (body.enforce !== undefined) { budget.enforce = !!body.enforce; cfg.budgetEnforce = budget.enforce; }
    saveConfig();
    await checkBudget();
    return sendJson(res, 200, budgetState);
  }

  if (url === '/api/license' && req.method === 'GET') {
    return sendJson(res, 200, licenseState);
  }

  if (url === '/api/event' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    const result = upsert(body);
    const code = result.error ? 400 : 200;
    if (!result.error) {
      console.log(`[event] ${body.agentId} -> ${body.state || '(meta)'}${body.log ? '  «' + body.log + '»' : ''}`);
    }
    return sendJson(res, code, result);
  }

  if (url === '/api/hook' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    eventsReceived++;
    lastHookAt = Date.now();
    if (body._claudePid && body.session_id) { try { linkClaudePid(body.session_id, body._claudePid, body.cwd); } catch (_) {} }
    if (body._msgSocket && body.session_id) peers.learn(body.session_id, body._msgSocket, body._msgToken);
    let permPending = null;   // PermissionRequest parked for the rail; the emitter waits on /api/hook-permission/wait
    if (body.hook_event_name === 'PermissionRequest' && body.session_id) {
      const rid = hookPermRegister(body);
      permPending = { requestId: rid, awaitMsg: `wants to run ${body.tool_name || 'a tool'}${body.tool_input && body.tool_input.command ? ': ' + String(body.tool_input.command).slice(0, 80) : ''}` };
      const pj = projectFromCwd(body.cwd);
      osNotify('Gander — permission needed', `${pj}: ${body.tool_name || 'a tool'} — Allow / Deny in the rail`);
      sendTelegram(`🔔 <b>${pj}</b> wants to run <b>${body.tool_name || 'a tool'}</b>:
${String((body.tool_input && (body.tool_input.command || body.tool_input.file_path)) || '').slice(0, 300)}
Allow / Deny it in the dashboard rail.`);
    }
    const project = projectFromCwd(body.cwd);
    // you typed a prompt: low-priority alerts wait for a quiet moment (Gander's own nudges and system notes don't count)
    if (body.hook_event_name === 'UserPromptSubmit' && !/^\s*(<|Gander[:\s])/.test(String(body.prompt || ''))) lull.note(lullState, Date.now());
    try { noteEdit(body, project); } catch (e) { console.error('[collision]', e && e.message); }
    try { linkFork(body); } catch (_) {}
    try { notePermission(body, project); } catch (_) {}
    // the guard runs BEFORE the muted check: hiding a project from the floor must not switch off its safety net
    const guardDeliver = body.hook_event_name === 'PreToolUse' && body.session_id ? guardCheck(body, project) : null;
    if (body.session_id) lastActiveSession = body.session_id;
    if (body.cwd) projects.noteKnown(body.cwd);   // auto-import the project
    if (muted.has(project)) return sendJson(res, 200, { ok: true, muted: project, applied: 0, ...(guardDeliver ? { deliver: guardDeliver } : {}) });
    const rootKey = 'sess:' + (body.session_id || 'unknown');
    const prevState = agents.get(rootKey) && agents.get(rootKey).state;
    const evs = mapHookToEvents(body);
    const prevById = new Map();   // capture state BEFORE upsert, for transition detection (ambient)
    for (const ev of evs) if (ev && ev.agentId && !prevById.has(ev.agentId)) prevById.set(ev.agentId, agents.get(ev.agentId)?.state);
    for (const ev of evs) upsert(ev);
    if (permPending && agents.get(rootKey)) agents.get(rootKey).awaitMsg = permPending.awaitMsg;
    const rootNow = agents.get(rootKey);
    if (rootNow) {
      if (rootNow.state === 'awaiting' && prevState !== 'awaiting') {
        fireAmbient('awaiting', rootNow);   // signal the light immediately
        // entered "awaiting": nudge Telegram only if still unanswered after 30s
        clearTimeout(awaitTimers.get(rootKey));
        awaitTimers.set(rootKey, setTimeout(() => {
          const r = agents.get(rootKey);
          if (r && r.state === 'awaiting') maybeAlert(r);
          awaitTimers.delete(rootKey);
        }, 30000));
      } else if (rootNow.state !== 'awaiting' && awaitTimers.has(rootKey)) {
        clearTimeout(awaitTimers.get(rootKey)); awaitTimers.delete(rootKey);
        fireAmbient('clear', rootNow);      // handled → light off / all-clear
      }
    }
    // ambient: any agent newly in error (once per agent); a root turn finishing
    const erroredNow = new Set();
    for (const ev of evs) {
      const now = agents.get(ev.agentId);
      if (now && now.state === 'error' && prevById.get(ev.agentId) !== 'error') erroredNow.add(ev.agentId);
    }
    for (const id of erroredNow) fireAmbient('error', agents.get(id));
    if (body.hook_event_name === 'Stop') fireAmbient('done', rootNow || { project });
    if (evs.length) console.log(`[hook] ${body.hook_event_name} (${project}) -> ${evs.map(e => e.agentId + ':' + (e.state || '')).join(', ')}`);

    // Deliver any queued operator command through the hook return channel.
    let deliver = guardDeliver;   // a held risky command wins over everything else
    const sid = body.session_id;
    if (sid) {
      if (body.hook_event_name === 'Stop') {
        const c = takeCommand(sid, (x) => x.type === 'message');
        if (c) deliver = { kind: 'stop-block', text: c.text };
      } else if (body.hook_event_name === 'PreToolUse' && !deliver) {
        const c = takeCommand(sid, (x) => x.type === 'stop');
        if (c) deliver = { kind: 'pretool-deny', text: c.text || 'The operator requested STOP. Stop running tools, end your turn, and wait for further instructions.' };
      }
    }
    if (deliver) console.log(`[deliver] ${sid} <- ${deliver.kind}`);
    return sendJson(res, 200, { ok: true, applied: evs.length, deliver, ...(permPending ? { pending: true, requestId: permPending.requestId } : {}),
      ...(deliver && deliver.kind === 'pretool-hold' ? { guardPending: { id: deliver.guardId, holdMs: deliver.holdMs, text: deliver.text } } : {}) });
  }

  if (url === '/api/mute' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.project) return sendJson(res, 400, { error: 'project required' });
    const unmute = body.muted === false;
    if (unmute) muted.delete(body.project); else muted.add(body.project);
    saveMutes();
    // When muting, drop that project's existing tiles so it leaves the grid immediately.
    if (!unmute) { for (const [k, a] of agents) if ((a.project || 'unknown') === body.project) agents.delete(k); saveRegistry(); }
    console.log(`[mute] ${body.project} -> ${unmute ? 'unmuted' : 'muted'}`);
    return sendJson(res, 200, { ok: true, muted: [...muted] });
  }

  // The nudge calls this once it has CONFIRMED the right window: hand it the real queued
  // message (and remove it from the queue so the Stop-hook channel won't deliver it twice).
  if (url === '/api/wake-deliver' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.sessionId) return sendJson(res, 400, { error: 'sessionId required' });
    const c = takeCommand(body.sessionId, (x) => x.type === 'message');
    return sendJson(res, 200, { text: c ? c.text : '' });
  }

  if (url === '/api/command' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    // Remote (fleet) agent: forward to the owning peer's bridge. The dashboard
    // sends the tile's id as agentId for remote tiles; a bare sessionId that
    // only exists in a peer snapshot routes too.
    const fleetKey = String(body.agentId || '');
    const remoteBySid = body.sessionId && !dispatch.isHosted(body.sessionId)
      && !Array.from(agents.values()).some((a) => a.sessionId === body.sessionId)
      && fleet.agents().some((a) => a.sessionId === body.sessionId);
    if (fleetKey.startsWith('fleet:') || remoteBySid) {
      const r = await fleet.forwardCommand(fleetKey.startsWith('fleet:') ? fleetKey : body.sessionId, { type: body.type || 'message', text: body.text });
      if (r.ok) console.log(`[command→fleet] ${fleetKey || body.sessionId}`);
      return sendJson(res, r.error ? 400 : 200, r);
    }
    // Bridge-hosted (dispatched) session: deliver over its stdin RIGHT NOW — no
    // queueing, no waiting for the next hook check-in, no window automation.
    if (body.sessionId && dispatch.isHosted(body.sessionId)) {
      const type = body.type || 'message';
      const r = type === 'stop' ? dispatch.interrupt(body.sessionId) : dispatch.send(body.sessionId, body.text);
      if (r.ok) console.log(`[command→dispatch] ${body.sessionId} <- ${type}`);
      return sendJson(res, r.error ? 400 : 200, r.ok ? { ...r, instant: true } : r);
    }
    // Terminal / VS Code session with a known inbox: deliver straight into the
    // session's cross-session inbox (the same channel `claude` uses between
    // sessions) — instant, no window automation. Anything else falls back to
    // the queued channel (Stop-hook pickup + wake nudge).
    if ((body.type || 'message') === 'message' && body.sessionId && cfg.inboxDeliver !== false && peers.canDeliver(body.sessionId)) {
      const d = await peers.deliver(body.sessionId, body.text, { fromName: 'gander' });
      if (d.ok) {
        console.log(`[command→inbox] ${body.sessionId} <- ${String(body.text || '').slice(0, 60)}`);
        const k = 'sess:' + body.sessionId;
        if (awaitTimers.has(k)) { clearTimeout(awaitTimers.get(k)); awaitTimers.delete(k); }
        return sendJson(res, 200, { ok: true, instant: true, via: 'inbox' });
      }
      console.log(`[command→inbox] ${body.sessionId} failed: ${d.error} — queuing instead`);
    }
    const r = queueCommand(body.sessionId, body.type || 'message', body.text);
    if (!r.error) {
      console.log(`[command] ${body.sessionId} <- ${body.type || 'message'}: ${String(body.text || '').slice(0, 60)}`);
      const k = 'sess:' + body.sessionId;                 // you replied → cancel the pending Telegram nudge
      if (awaitTimers.has(k)) { clearTimeout(awaitTimers.get(k)); awaitTimers.delete(k); }
      maybeNudge();                                        // wake a parked session right away
    }
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // Reply to a PARKED/idle session by resuming it headlessly: `claude -p --resume <id> "msg"`
  // appends a real turn to the same conversation with no terminal window. Uses the user's own
  // claude login (plan quota — Gander injects NO API key), same as typing it in the terminal.
  // Refuses if the session is actively working (use the queued channel then).
  if (url === '/api/resume-reply' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.sessionId || !body.text) return sendJson(res, 400, { error: 'sessionId and text required' });
    if (!/^[\w-]+$/.test(String(body.sessionId))) return sendJson(res, 400, { error: 'bad session id' });
    const root = agents.get('sess:' + body.sessionId) || Array.from(agents.values()).find((a) => a.sessionId === body.sessionId);
    const WORKING = new Set(['thinking', 'coding', 'running', 'reading', 'testing', 'spawning', 'searching']);
    if (root && WORKING.has(root.state)) return sendJson(res, 200, { ok: false, busy: true, error: 'session is busy — queued instead' });
    let cwd = body.cwd || (root && root.cwd);
    if (!cwd) { try { const t = await transcript.read(body.sessionId); cwd = t && t.cwd; } catch (_) {} }
    if (!cwd || !fs.existsSync(cwd)) return sendJson(res, 200, { ok: false, error: 'could not find the session working directory' });
    if (!assertCwd(res, cwd)) return;
    // Dispatch mode: resume the parked session INTO the bridge instead of a one-shot
    // headless turn — it stays hosted (instant follow-ups, permission buttons) until
    // it goes quiet. The message travels over stdin, so no shell-line sanitising.
    if (cfg.dispatch && !dispatch.isHosted(body.sessionId)) {
      const rd = dispatch.start({ cwd, prompt: String(body.text), resume: body.sessionId, permMode: cfg.launchPermMode || '', cli: claudeCliRaw(), extraFlags: cfg.launchFlags });
      if (rd.ok) { console.log(`[resume→dispatch] ${body.sessionId}`); return sendJson(res, 200, { ok: true, delivered: 'dispatch' }); }
      // fall through to the classic one-shot resume if dispatch couldn't start
    }
    if (dispatch.isHosted(body.sessionId)) return sendJson(res, 200, dispatch.send(body.sessionId, body.text));
    const text = String(body.text).replace(/["`$%\r\n]+/g, ' ').trim().slice(0, 4000);   // rides in "..." on the shell line
    if (!text) return sendJson(res, 400, { error: 'empty message' });
    const cli = (cfg.claudeCmd && String(cfg.claudeCmd).trim()) || 'claude';
    const cliQ = (/\s/.test(cli) && !/^["']/.test(cli)) ? `"${cli}"` : cli;
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^CLAUDE_?CODE/i.test(k)) delete env[k];   // start as an independent top-level session
    try {
      spawn(`${cliQ} -p --resume ${body.sessionId} "${text}"`, { cwd, shell: true, detached: true, stdio: 'ignore', env }).unref();
      console.log(`[resume-reply] ${body.sessionId} <- ${text.slice(0, 50)}`);
      return sendJson(res, 200, { ok: true, delivered: 'resume' });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (url === '/api/inspect' && req.method === 'GET') {
    const u = new URL(req.url, 'http://localhost');
    const sidParam = u.searchParams.get('session') || '';
    const rootId = sidParam.startsWith('sess:') ? sidParam : 'sess:' + sidParam;
    const root = agents.get(rootId) || agents.get(sidParam);
    const cwd = (root && root.cwd) || u.searchParams.get('cwd') || '';
    if (cwd && !isAllowedCwd(cwd)) return sendJson(res, 403, { error: 'cwd not in an allowed project' });
    const subagents = Array.from(agents.values())
      .filter((a) => root && a.parentId === root.id)
      .map((a) => ({ id: a.id, name: a.name, state: a.state }));
    return sendJson(res, 200, { cwd, subagents, ...inspectProject(cwd) });
  }

  if (url === '/api/copy-skill' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    const r = copySkill(body.fromCwd, body.toCwd, body.skill);
    if (!r.error) console.log(`[copy-skill] ${body.skill}: ${body.fromCwd} -> ${body.toCwd}`);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  if (url === '/api/projects' && req.method === 'GET') {
    const list = projects.discover();
    const byPath = new Map(list.map((p) => [projects.keyOf(p.path), p]));
    for (const a of agents.values()) {
      if (!a.root || !a.cwd) continue;
      const rp = projects.keyOf(a.cwd);
      if (byPath.has(rp)) byPath.get(rp).running = true;
      else { const pr = projects.project(a.cwd); pr.running = true; pr.sources = ['session']; byPath.set(rp, pr); list.push(pr); }
    }
    // belt and braces: never ship two entries with the same path (the dashboard keys lists on it)
    const uniq = []; const seenK = new Set();
    for (const p of list) { const k = projects.keyOf(p.path); if (seenK.has(k)) continue; seenK.add(k); uniq.push(p); }
    return sendJson(res, 200, { roots: projects.getConfig().roots, projects: uniq, muted: [...muted] });
  }

  // ＋ New project (from the New-task dialog): make the folder, git init, README, register it.
  if (url === '/api/projects/parents' && req.method === 'GET') {
    return sendJson(res, 200, { parents: projects.parentFolders().slice(0, 12) });
  }
  if (url === '/api/projects/create' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    const runGit = (argv, cwd) => { try { const r = require('child_process').spawnSync(argv[0], argv.slice(1), { cwd, windowsHide: true, stdio: 'ignore', timeout: 20000 }); return r.status === 0; } catch (_) { return false; } };
    const r = projects.createProject({ parent: body.parent, name: body.name, git: body.git !== false, readme: body.readme !== false }, runGit);
    if (r.error) return sendJson(res, 400, r);
    console.log(`[projects] created ${r.cwd}${r.git ? ' (git init)' : ''}`);
    return sendJson(res, 200, r);
  }
  if (url === '/api/projects/roots' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.path) return sendJson(res, 400, { error: 'path required' });
    const c = body.action === 'remove' ? projects.removeRoot(body.path) : projects.addRoot(body.path);
    return sendJson(res, 200, { ok: true, roots: c.roots });
  }

  if (url === '/api/pick-folder' && req.method === 'POST') {
    if (process.platform !== 'win32') return sendJson(res, 200, { cancelled: true, error: 'native picker is Windows-only — type a path instead' });
    const ps = "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='Select a folder that holds Claude projects'; $d.ShowNewFolderButton=$false; if($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){ [Console]::Out.Write($d.SelectedPath) }";
    let out = '';
    let done = false;
    const finish = (obj) => { if (done) return; done = true; sendJson(res, 200, obj); };
    try {
      const child = spawn('powershell', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: false });
      child.stdout.on('data', (c) => (out += c));
      child.on('error', () => finish({ cancelled: true, error: 'picker failed' }));
      child.on('close', () => {
        const p = out.trim();
        if (!p) return finish({ cancelled: true });
        projects.addRoot(p);
        console.log(`[projects] added root via picker: ${p}`);
        finish({ ok: true, path: p, roots: projects.getConfig().roots });
      });
    } catch (_) { finish({ cancelled: true, error: 'picker failed' }); }
    return;
  }

  if (url === '/api/git-status' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await git.statusMany((body && body.paths) || []));
  }

  if (url === '/api/git-action' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd || !body.action) return sendJson(res, 400, { error: 'cwd and action required' });
    if (!fs.existsSync(body.cwd)) return sendJson(res, 400, { error: 'path not found' });
    const r = await gitAction(body.cwd, body.action, body.message, body.arg);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  if (url === '/api/launch' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (!fs.existsSync(body.cwd)) return sendJson(res, 400, { error: 'path not found' });
    // Gander Dispatch: when enabled (and not overridden per-launch with mode:"terminal"),
    // a launch WITH a goal runs inside the bridge — no terminal window, instant replies,
    // dashboard-native permission prompts. A goal-less launch always opens a terminal
    // (an interactive session with nobody typing into it has nothing to do headless).
    // a fork is an interactive branch you work in yourself, so it always opens a terminal
    const wantDispatch = !!cfg.dispatch && body.mode !== 'terminal' && !body.fork && String(body.prompt || '').trim();
    // a ＋ New task launch WITH a goal gets the board briefing too (not a bare
    // interactive start, which has no prompt to append to)
    const launchPrompt = String(body.prompt || '').trim() ? body.prompt + boardBrief(body.cwd) : body.prompt;
    if (wantDispatch) {
      if (!assertCwd(res, body.cwd)) return;
      const r = dispatch.start({ cwd: body.cwd, prompt: launchPrompt, resume: body.resume, permMode: cfg.launchPermMode || '', cli: claudeCliRaw(), extraFlags: cfg.launchFlags });
      return sendJson(res, r.error ? 400 : 200, r.error ? r : { ...r, dispatched: true });
    }
    if (body.fork && !body.resume) return sendJson(res, 400, { error: 'fork needs a session to fork from' });
    const r = launchSession(body.cwd, body.resume, launchPrompt, !!body.fork);
    if (r.ok && body.fork) noteForkLaunch(body.resume, body.cwd);
    if (r.ok) captureWin(body.cwd);   // remember the window's PID so quick-keys/nudge can reach it
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // ── Gander Dispatch: config toggle + permission surface ────────────────────
  if (url === '/api/dispatch-config' && req.method === 'GET') {
    return sendJson(res, 200, { enabled: !!cfg.dispatch, sessions: dispatch.list(), rateLimit: dispatch.rateLimit(), inboxDeliver: cfg.inboxDeliver !== false, inboxes: peers.readRegistry().filter((p) => peers.canDeliver(p.sessionId)).length });
  }
  if (url === '/api/dispatch-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (body && body.enabled !== undefined) { cfg.dispatch = !!body.enabled; saveConfig(); console.log(`[dispatch] ${cfg.dispatch ? 'enabled' : 'disabled — falling back to terminal launch + window automation'}`); }
    if (body && body.inboxDeliver !== undefined) { cfg.inboxDeliver = !!body.inboxDeliver; saveConfig(); console.log(`[inbox] delivery ${cfg.inboxDeliver ? 'on' : 'off — replies queue for the next turn'}`); }
    return sendJson(res, 200, { ok: true, enabled: !!cfg.dispatch, inboxDeliver: cfg.inboxDeliver !== false });
  }
  // Everything the transcript already knew about a session: real title, permission
  // mode, artifacts it published, files it touched.
  if (url === '/api/session-meta' && req.method === 'GET') {
    const mu = new URL(req.url, 'http://localhost');
    const sid = String(mu.searchParams.get('session') || '');
    const a = agents.get('sess:' + sid) || Array.from(agents.values()).find((x) => x.sessionId === sid);
    if (!a || !a.transcriptPath) return sendJson(res, 404, { error: 'unknown session' });
    const m = await sessionmeta.readFull(a.transcriptPath);   // complete, but yields while it reads
    return sendJson(res, m ? 200 : 404, m || { error: 'no transcript' });
  }
  // ── datasets: row-shaped JSON (or CSV) over what the bridge computes; the dashboard data pack ──
  // ── 🌐 external sources: what every project talks to ──
  // 🏙 The Tower: one day's rooms for the tower view and its time-lapse.
  // ?day=YYYY-MM-DD (default today) · ?backfill=1 rebuilds earlier sessions from transcripts first.
  if (url === '/api/tower' && req.method === 'GET') {
    const tu = new URL(req.url, 'http://localhost');
    const today = daylog.dayKey(Date.now());
    const asked = tu.searchParams.get('day') || '';
    const day = /^\d{4}-\d\d-\d\d$/.test(asked) ? asked : today;
    let added = 0;
    if (tu.searchParams.get('backfill') === '1' && !process.env.GANDER_NO_BACKFILL) { try { added = await towerBackfill(day); } catch (_) {} }
    return sendJson(res, 200, { ok: true, today, now: Date.now(), added, days: dayLog.list(), ...dayLog.get(day) });
  }

  if (url === '/api/sources' && req.method === 'GET') {
    const list = sourceProjects();
    sourcesStore.refresh(list, 7 * 86400000);   // never-scanned projects scan now; week-old scans refresh; the rest is served from the registry
    return sendJson(res, 200, { ...sourcesStore.view(list), dailyCheck: !!cfg.sourcesDailyCheck, generatedAt: Date.now() });
  }
  if (url === '/api/sources.md' && req.method === 'GET') {
    const v = sourcesStore.view(sourceProjects());
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
    const mu = new URL(req.url, 'http://localhost');
    return res.end(sources.toMarkdown(v.rows, v.projects, { at: Date.now(), mentions: mu.searchParams.get('mentions') === '1', project: mu.searchParams.get('project') || '' }));
  }
  if (url === '/api/sources/rescan' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    const list = sourceProjects();
    const want = body.path ? path.resolve(String(body.path)).toLowerCase() : '';
    const pick = want ? list.filter((p) => path.resolve(p.path).toLowerCase() === want) : list;
    if (want && !pick.length) return sendJson(res, 404, { error: 'unknown project' });
    sourcesStore.forget(list);
    return sendJson(res, 200, { ok: true, ...sourcesStore.rescan(pick) });
  }
  if (url === '/api/sources/check' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    const v = sourcesStore.view(sourceProjects());
    const hosts = body.host ? [String(body.host).toLowerCase()] : sources.checkable(v.rows);
    const r = await sourcesStore.check(hosts);
    return sendJson(res, 200, { ok: true, checked: Object.keys(r).length, results: r });
  }
  if (url === '/api/sources/own' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    if (!body.host) return sendJson(res, 400, { error: 'host required' });
    return sendJson(res, 200, { ok: true, own: sourcesStore.setOwn(body.host, body.own !== false) });
  }
  if (url === '/api/sources/daily' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    cfg.sourcesDailyCheck = !!body.enabled; saveConfig();
    return sendJson(res, 200, { ok: true, enabled: cfg.sourcesDailyCheck });
  }
  if (url === '/api/datasets' && req.method === 'GET') {
    return sendJson(res, 200, { datasets: datasets.catalog(), mcp: mcpConfigView() });
  }
  if (url === '/api/datasets-pack' && req.method === 'GET') {
    const out = { generatedAt: new Date().toISOString(), machine: os.hostname(), datasets: {} };
    for (const d of datasets.catalog()) { try { out.datasets[d.id] = await datasets.get(d.id, {}); } catch (e) { out.datasets[d.id] = { id: d.id, error: String(e.message || e) }; } }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="gander-datasets.json"' });
    return res.end(JSON.stringify(out));
  }
  if (url.startsWith('/api/datasets/') && req.method === 'GET') {
    const du = new URL(req.url, 'http://localhost');
    const id = url.slice('/api/datasets/'.length).replace(/\.(json|csv)$/, '');
    const format = du.searchParams.get('format') || (url.endsWith('.csv') ? 'csv' : 'json');
    const params = {}; for (const [k, v] of du.searchParams) if (k !== 'format') params[k] = v;
    try {
      const r = await datasets.get(id, params);
      if (format === 'csv') { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="gander-${id}.csv"` }); return res.end(datasets.toCsv(r)); }
      return sendJson(res, 200, r);
    } catch (e) { return sendJson(res, /unknown dataset/.test(String(e.message)) ? 404 : 500, { error: String(e.message || e) }); }
  }
  // ── connector settings: the token, the tunnel ──
  if (url === '/api/mcp-config' && req.method === 'GET') {
    return sendJson(res, 200, mcpConfigView());
  }
  if (url === '/api/mcp-config' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    if (body.enabled !== undefined) { cfg.mcpEnabled = !!body.enabled; if (cfg.mcpEnabled && !cfg.mcpToken) cfg.mcpToken = mcp.newToken(); saveConfig(); }
    if (body.regenerate) { cfg.mcpToken = mcp.newToken(); saveConfig(); }
    if (body.queueMode !== undefined && ['off', 'ask', 'run'].includes(body.queueMode)) { cfg.mcpQueue = body.queueMode; saveConfig(); }
    if (body.cfHostname !== undefined || body.cfTunnelToken !== undefined || body.clearStable) {   // stable address: save, then reconnect on the named tunnel
      if (body.cfHostname !== undefined) cfg.cfHostname = String(body.cfHostname || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (body.cfTunnelToken !== undefined && String(body.cfTunnelToken).trim()) cfg.cfTunnelToken = String(body.cfTunnelToken).trim();
      if (body.clearStable) { delete cfg.cfTunnelToken; delete cfg.cfHostname; }
      saveConfig();
      if (cfg.mcpEnabled) { const err = await new Promise((r) => mcpConnect((e) => r(e))); if (err) return sendJson(res, 502, { ...mcpConfigView(), error: `Could not open the tunnel: ${err}` }); }
    }
    if (body.connect || body.tunnel === 'start') {
      const err = await new Promise((r) => mcpConnect((e) => r(e)));
      if (err) return sendJson(res, 502, { ...mcpConfigView(), error: `Could not open the tunnel: ${err}` });
    }
    if (body.disconnect || body.tunnel === 'stop') { cfg.mcpTunnel = false; saveConfig(); await new Promise((r) => tunnel.stop(() => r())); }
    const v = mcpConfigView();
    console.log(`[mcp] connector ${v.enabled ? 'on' : 'off'}${v.remoteUrl ? ' · ' + v.remoteUrl : ''}`);
    return sendJson(res, 200, v);
  }
  // ── gander-feed mod: in-process Claude Code hooks (2.1.287+) posting exact telemetry ──
  // POST /api/mod            one event from the mod (hello / measure / step / turn / spawn / bye)
  // GET  /api/mod/band       what the one-line band above the prompt draws
  // GET  /api/mod/status     version gate + install state, for the Settings panel
  // POST /api/mod/install    one-click install (refused on a CLI older than the gate)
  if (url === '/api/mod' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    const r = mod.ingest(body);
    if (r.error) return sendJson(res, 400, r);
    const a = agents.get('sess:' + String(body.session_id));
    if (a && r.summary.live) {                                 // zero-latency: no need to wait for the 30 s sampler
      if (r.summary.costUsd !== null && !a.costManual) a.costUSD = r.summary.costUsd;
      if (r.summary.ctxPct !== null) a.ctxPct = r.summary.ctxPct;
      a.costExact = true;
      a.updatedAt = Date.now();
    }
    return sendJson(res, 200, { ok: true });
  }
  if (url === '/api/mod/band' && req.method === 'GET') {
    const bu = new URL(req.url, 'http://localhost');
    const sid = bu.searchParams.get('session_id') || '';
    const perms = dispatch.pendingList().concat(hookPermPendingList());
    let needsYou = 0;
    for (const a of agents.values()) {
      if (!a.root) continue;
      if (a.state === 'awaiting' || a.state === 'error' || perms.some((p) => p.sessionId === a.sessionId)) needsYou++;
    }
    return sendJson(res, 200, mod.band({ sid, needsYou, url: `http://localhost:${argPort}/` }));
  }
  if (url === '/api/mod/status' && req.method === 'GET') {
    const current = await modCliVersion(false);
    return sendJson(res, 200, mod.status({ current, root: REPO_ROOT }));
  }
  if (url === '/api/mod/install' && req.method === 'POST') {
    const current = await modCliVersion(true);
    const r = await new Promise((r2) => mod.install({ cli: claudeCliRaw(), root: REPO_ROOT, current }, (_e, v) => r2(v)));
    console.log('[mod] install -> ' + (r.ok ? 'ok' : (r.gated ? 'gated: ' + r.error : 'failed')));
    return sendJson(res, r.ok ? 200 : (r.gated ? 409 : 500), r);
  }
  // Is the CLI Gander launches behind the published one? Drives the Update button.
  if (url === '/api/claude-version' && req.method === 'GET') {
    const info = await new Promise((r) => version.check(claudeCliRaw(), (_e, v) => r(v)));
    return sendJson(res, 200, info);
  }
  // Runs the CLI's own updater (`claude update`). Slow, so the UI shows progress.
  if (url === '/api/claude-update' && req.method === 'POST') {
    const r0 = await new Promise((r) => version.update(claudeCliRaw(), (_e, v) => r(v)));
    console.log('[update] claude update -> ' + (r0.ok ? 'ok' : 'failed'));
    return sendJson(res, r0.ok ? 200 : 500, r0);
  }
  // Every sub-agent this machine has run: real task name, tokens, cost, duration.
  // Read from ~/.claude/projects/**/subagents, so it covers finished ones too.
  if (url === '/api/subagents' && req.method === 'GET') {
    const su2 = new URL(req.url, 'http://localhost');
    const days = su2.searchParams.get('days');
    try {
      const rdays = days === 'all' ? 0 : Math.max(0, Math.min(365, Number(days) || 14));
      const priceFor = (m) => usage.rateFor(m, cfg.pricing || {});
      const out = subagents.roster({ days: rdays, limit: Math.max(1, Math.min(2000, Number(su2.searchParams.get('limit')) || 400)), priceFor });
      try { out.scorecard = subagents.scorecard({ days: rdays, priceFor }); } catch (e) { out.scorecard = []; }
      return sendJson(res, 200, out);
    } catch (e) { return sendJson(res, 500, { error: String(e.message || e) }); }
  }
  // OpenAI Codex sessions: history, tokens/cost, goals, queued follow-ups (read from $CODEX_HOME)
  if (url === '/api/codex' && req.method === 'GET') {
    const cu = new URL(req.url, 'http://localhost');
    try { return sendJson(res, 200, codex.summary({ priceFor: codexPriceFor, days: Math.max(1, Math.min(90, Number(cu.searchParams.get('days')) || 7)) })); }
    catch (e) { return sendJson(res, 500, { error: String(e.message || e) }); }
  }
  // Agent Teams (experimental): whatever Claude wrote under ~/.claude/teams + ~/.claude/tasks
  if (url === '/api/teams' && req.method === 'GET') {
    return sendJson(res, 200, { teams: teams.readTeams(0) });
  }
  // Claude Code's own session registry (~/.claude/sessions) + which inboxes Gander can write to
  if (url === '/api/peers' && req.method === 'GET') {
    const list = peers.readRegistry(0).map((p) => ({ ...p, socket: undefined, inbox: peers.canDeliver(p.sessionId) }));
    return sendJson(res, 200, { peers: list, inboxDeliver: cfg.inboxDeliver !== false });
  }
  if (url === '/api/permissions' && req.method === 'GET') {
    return sendJson(res, 200, { pending: dispatch.pendingList().concat(hookPermPendingList()) });
  }
  // emit.js parks here (long-poll, ~25s per call, re-called until Claude's hook timeout)
  if (url === '/api/hook-permission/wait' && req.method === 'GET') {
    const wu = new URL(req.url, 'http://localhost');
    const rid = String(wu.searchParams.get('requestId') || '');
    const p = hookPerms.get(rid);
    if (!p) return sendJson(res, 200, { gone: true });
    if (p.answer) return sendJson(res, 200, { answered: true, ...p.answer });
    const timer = setTimeout(() => {
      const arr = hookPermWaiters.get(rid) || [];
      hookPermWaiters.set(rid, arr.filter((w) => w.res !== res));
      try { sendJson(res, 200, { pending: true }); } catch (_) {}
    }, 25000);
    (hookPermWaiters.get(rid) || hookPermWaiters.set(rid, []).get(rid)).push({ res, timer });
    return;
  }
  // Board adoption config: the inject toggle + the optional CLAUDE.md snippet
  // (for interactive sessions, which Gander doesn't launch and so can't brief).
  if (url === '/api/board-config' && req.method === 'GET') {
    return sendJson(res, 200, { inject: cfg.boardInject !== false, claudeMd: boardSnippetPresent() });
  }
  if (url === '/api/board-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'body required' });
    if (body.inject !== undefined) { cfg.boardInject = !!body.inject; saveConfig(); }
    let claudeMd;
    if (body.claudeMd === true) claudeMd = writeBoardSnippet(true);
    else if (body.claudeMd === false) claudeMd = writeBoardSnippet(false);
    else claudeMd = boardSnippetPresent();
    return sendJson(res, 200, { ok: true, inject: cfg.boardInject !== false, claudeMd });
  }

  // ── Status line ───────────────────────────────────────────────────────────────
  // Gander's signals for the Claude Code status bar (scripts/gander-statusline.js).
  // Called often, so: in-memory only, no scans, no transcript reads.
  // The status line is the ONLY place Claude Code exposes the real plan-limit
  // percentages — they are not on disk and there is no CLI for them. Our status
  // line POSTs them here on every render so the dashboard can show them too.
  if (url === '/api/statusline' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'POST') {
      const b = await readBody(req);
      const rl = b && b.rateLimits;
      if (rl && typeof rl === 'object') {
        const pick = (o) => (o && typeof o === 'object' ? { pct: Number(o.used_percentage) || 0, resetsAt: Number(o.resets_at) || 0 } : null);
        planLimits = { fiveHour: pick(rl.five_hour), sevenDay: pick(rl.seven_day), at: Date.now(), sessionId: b.sessionId || '' };
        checkPlanLimit();
      }
    }
    const su = new URL(req.url, 'http://localhost');
    const proj = projectFromCwd(su.searchParams.get('cwd') || '');
    let needsYou = 0;
    for (const a of agents.values()) if (a.state === 'awaiting' || a.state === 'error' || (a.state === 'idle' && a.stalled)) needsYou++;
    const esc = board.openEscalations().length, plans = board.pendingPlans().length;
    const bs = board.summary().find((x) => x.project === proj);
    let queued = 0, running = 0, review = 0, paused = false;
    try { const q = queue.list(); paused = !!q.paused; for (const it of q.items) { if (it.status === 'queued') queued++; else if (it.status === 'running') running++; else if (it.status === 'review') review++; } } catch (_) {}
    return sendJson(res, 200, { needsYou: needsYou + esc + plans + review, queued, running, review, paused, escalations: esc, gems: bs ? bs.gems : 0 });
  }

  // ── Phone console ────────────────────────────────────────────────────────────
  // Everything dashboard/phone.html needs, in one small payload. /api/state is
  // the wrong shape for a phone: it carries every agent with its log ring and
  // runs to tens of KB, which is a lot to pull down every few seconds over a
  // patchy connection for three numbers and two buttons.
  //
  // needsYou is computed with the SAME predicate as /api/statusline on purpose —
  // a phone that says 3 while the status line says 5 is worse than no phone.
  if (url === '/api/phone' && req.method === 'GET') {
    const now = Date.now();

    const permissions = dispatch.pendingList().concat(hookPermPendingList()).slice(0, 20).map((p) => ({
      sessionId: p.sessionId || '', requestId: p.requestId, project: p.project || '',
      tool: p.tool || '', detail: String(p.detail || '').slice(0, 400),
    }));

    let queued = 0, running = 0, review = 0, paused = false;
    const reviews = [];
    try {
      const q = queue.list();
      paused = !!q.paused;
      for (const it of q.items) {
        if (it.status === 'queued') queued++;
        else if (it.status === 'running') running++;
        else if (it.status === 'review') {
          review++;
          if (reviews.length < 20) reviews.push({ id: it.id, project: it.project || '', prompt: String(it.prompt || '').slice(0, 400), branch: it.branch || '' });
        }
      }
    } catch (_) {}

    // isStalled() rather than the cached a.stalled: that flag is only refreshed
    // by snapshot(), so a phone used while no dashboard tab is open would read a
    // stale one — exactly the case this page exists for.
    const attention = [];
    for (const a of agents.values()) {
      const stalled = a.state === 'idle' && isStalled(a, now);
      if (a.state !== 'awaiting' && a.state !== 'error' && !stalled) continue;
      attention.push({
        agentId: a.id, name: a.name || '', project: a.project || '', state: a.state,
        stalled: !!stalled, sessionId: a.sessionId || '',
        log: String(a.awaitMsg || (a.logLines && a.logLines[0]) || a.goal || a.detail || '').slice(0, 300),
      });
    }

    const esc2 = board.openEscalations().length, plans2 = board.pendingPlans().length;
    const floorList = floorRows();
    return sendJson(res, 200, {
      floor: floorList.slice(0, 40), floorSummary: floor.summary(floorList),
      needsYou: attention.length + esc2 + plans2 + review,
      queued, running, review, paused, escalations: esc2, plans: plans2,
      permissions, reviews, attention: attention.slice(0, 30),
      plan: planLimits && (planLimits.fiveHour || planLimits.sevenDay)
        ? { fiveHour: planLimits.fiveHour, sevenDay: planLimits.sevenDay } : null,
      at: now,
    });
  }

  // The floor at a glance, and a poke: what the phone page's Floor section and
  // the Telegram /status + /poke commands use.
  // Talk to Gander: plan where a message goes (no sending), then send a confirmed plan
  if (url === '/api/route' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    const plan = await routeMessage(body.text);
    return sendJson(res, plan.error ? 400 : 200, plan);
  }
  if (url === '/api/route/send' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !Array.isArray(body.items) || !body.items.length) return sendJson(res, 400, { error: 'items required' });
    const results = await sendPlan(body.items, 'talk');
    return sendJson(res, 200, { ok: results.some((x) => x.ok), results });
  }

  if (url === '/api/floor' && req.method === 'GET') {
    const rows = floorRows();
    return sendJson(res, 200, { summary: floor.summary(rows), rows, at: Date.now() });
  }
  if (url === '/api/poke' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    let sid = String(body.sessionId || '');
    if (!sid && body.project) { const row = floor.findRow(floorRows(), body.project); if (!row) return sendJson(res, 404, { error: `no session called "${body.project}"` }); sid = row.sessionId; }
    if (!sid) return sendJson(res, 400, { error: 'sessionId or project required' });
    const r = await pokeSession(sid, body.text, 'phone');
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // Convenience: /phone → the phone console, so it can be typed on a keypad.
  if (url === '/phone' && req.method === 'GET') {
    const q = req.url.indexOf('?') >= 0 ? req.url.slice(req.url.indexOf('?')) : '';
    res.writeHead(302, { Location: '/phone.html' + q });
    res.end();
    return;
  }

  // ── Coordination board ───────────────────────────────────────────────────────
  // A per-project shared store agents post to (notes, findings, escalations) so a
  // swarm builds on each other's work instead of re-deriving it. Human-visible by
  // default: read/inject/pin/clear from the Board panel; escalations ping you.
  if (url === '/api/board' && req.method === 'GET') {
    const bu = new URL(req.url, 'http://localhost');
    const project = bu.searchParams.get('project') || '';
    if (!project) return sendJson(res, 200, { summary: board.summary(), types: board.TYPES });
    if (bu.searchParams.get('view') === 'lineage') return sendJson(res, 200, { project, lineage: board.lineage(project) });
    if (bu.searchParams.get('view') === 'gems') return sendJson(res, 200, { project, gems: board.gems(project) });
    return sendJson(res, 200, {
      project,
      entries: board.list(project, { type: bu.searchParams.get('type') || undefined, limit: Number(bu.searchParams.get('limit')) || 100, includeResolved: bu.searchParams.get('all') === '1' }),
      claims: board.activeClaims(project),
      types: board.TYPES,
    });
  }
  if (url === '/api/board' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.project || !body.text) return sendJson(res, 400, { error: 'project and text required' });
    const r = board.add(body);
    if (r.ok) {
      console.log(`[board] +#${r.entry.id} ${r.entry.type} (${r.entry.project})${r.entry.agent ? ' by ' + r.entry.agent : ''}: ${r.entry.text.slice(0, 60)}`);
      // an escalation is the agent-push half of oversight — surface it loudly
      if (r.entry.type === 'escalation') {
        pushFeed({ ts: Date.now(), agentId: 'board', agent: r.entry.agent || 'agent', project: r.entry.project, sessionId: '', state: 'awaiting', log: `🙋 escalation: ${r.entry.text.slice(0, 140)}`, error: false });
        sendTelegram(`🔔 <b>${r.entry.project}</b> — an agent asked for a human:\n${r.entry.text.slice(0, 500)}`);
        osNotify('Gander — an agent needs a human', `${r.entry.project}: ${r.entry.text.slice(0, 120)}`);
      }
    }
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if (url === '/api/board/action' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.action) return sendJson(res, 400, { error: 'action required' });
    const r = body.action === 'clear' ? board.clear(body.project) : board.action(body.id, body.action, { agent: body.agent });
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // ── Task queue ──────────────────────────────────────────────────────────────
  if (url === '/api/queue' && req.method === 'GET') {
    return sendJson(res, 200, queue.list());
  }
  if (url === '/api/queue' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd || !body.prompt) return sendJson(res, 400, { error: 'cwd and prompt required' });
    if (!fs.existsSync(body.cwd)) return sendJson(res, 400, { error: 'path not found' });
    if (!assertCwd(res, body.cwd)) return;
    // KC3: N competing candidates — fan the goal into N isolated worktree
    // attempts (each keeps its branch; the winner is picked by you after the gate)
    const nCand = Math.max(0, Math.min(6, Number(body.candidates) || 0));
    let r;
    if (nCand >= 2) {
      const gid = 'g' + Date.now().toString(36);
      const ids = []; let first = null;
      for (let k = 1; k <= nCand; k++) {
        const p = `${String(body.prompt).trim()}\n\n(Candidate ${k} of ${nCand} — try a distinct approach from the others; your branch is kept for comparison.)`;
        const a = queue.add({ cwd: body.cwd, prompt: p, doneWhen: body.doneWhen, group: gid, candK: k, candN: nCand });
        if (a.ok) { ids.push(a.item.id); first = first || a.item; }
      }
      r = first ? { ok: true, item: first, ids, candidates: nCand } : { error: 'could not queue candidates' };
    } else {
      r = queueChain(body.cwd, body.prompt, body.doneWhen);
    }
    if (r.ok) { console.log(`[queue] +#${r.ids.join(',#')} (${r.item.project})${r.candidates ? ' ×' + r.candidates + ' candidates' : ''} ${r.item.prompt.slice(0, 60)}`); setTimeout(queueTick, 400); }
    return sendJson(res, r.error && !r.ok ? 400 : 200, r);
  }
  if (url === '/api/queue/action' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.action) return sendJson(res, 400, { error: 'action required' });
    const r = queue.action(body.id, body.action, { note: body.note });
    if (r.ok && (body.action === 'retry' || body.action === 'approve' || body.action === 'request-changes' || body.action === 'accept')) setTimeout(queueTick, 400);
    return sendJson(res, r.error ? 400 : 200, r);
  }
  // review-before-merge: what a held branch would land (commits · stat · patch)
  if (url === '/api/queue/diff' && req.method === 'GET') {
    const du = new URL(req.url, 'http://localhost');
    const it = (queue.list().items || []).find((x) => String(x.id) === String(du.searchParams.get('id')));
    if (!it) return sendJson(res, 404, { error: 'no such task' });
    if (!it.branch) return sendJson(res, 400, { error: 'task has no branch (worktree mode was off)' });
    if (it.status === 'review' && it.wtPath) { try { git.worktreeSnapshot(it.wtPath, `#${it.id}`); } catch (_) {} }
    return sendJson(res, 200, { id: it.id, status: it.status, ...git.worktreeDiff(it.cwd, it.branch) });
  }
  if (url === '/api/queue-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (body && body.telegramOnDone !== undefined) { cfg.queueTelegram = !!body.telegramOnDone; saveConfig(); }
    return sendJson(res, 200, { ...queue.setConfig(body || {}), telegramOnDone: !!cfg.queueTelegram });
  }

  if (url === '/api/permissions/answer' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.sessionId || !body.requestId) return sendJson(res, 400, { error: 'sessionId and requestId required' });
    try {   // ✅ learn from the answer (Dispatch prompts never pass through the PermissionRequest hook)
      const pend = dispatch.pendingList().concat(hookPermPendingList()).find((x) => String(x.requestId) === String(body.requestId));
      const rule = pend && permlearn.ruleFor(pend.tool, pend.input || {});
      if (rule) permLedger.record({ kind: body.behavior === 'allow' ? 'allowed' : 'denied', rule, tool: pend.tool, example: String((pend.input && (pend.input.command || pend.input.url)) || pend.tool).slice(0, 140), at: Date.now(), project: pend.project || '' });
    } catch (_) {}
    let r = dispatch.answerPermission(body.sessionId, body.requestId, { behavior: body.behavior, applySuggestions: !!body.applySuggestions, message: body.message });
    if (r.error && hookPerms.has(String(body.requestId))) r = hookPermAnswer(body.requestId, body.behavior, body.message);   // a hook-parked prompt, not a Dispatch one
    if (r.ok) console.log(`[permission] ${body.sessionId} ${r.behavior} ${body.requestId}`);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // Type a task into an ALREADY-OPEN window for this project instead of starting a new
  // session. Reuses the hardened nudge targeting (-Match): types only into the uniquely
  // matched window, never a guessed/foreground one.
  if (url === '/api/send-to-window' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd || !body.text) return sendJson(res, 400, { error: 'cwd and text required' });
    if (!assertCwd(res, body.cwd)) return;
    if (process.platform !== 'win32') return sendJson(res, 200, { ok: false, found: false, error: 'send-to-window is Windows-only for now' });
    // Don't type into a session that's actively WORKING (it would interrupt mid-turn).
    // idle / done / awaiting / clocked-out (not tracked) are fine — that's the use case.
    const WORKING = new Set(['thinking', 'coding', 'running', 'reading', 'testing', 'spawning', 'searching']);
    for (const a of agents.values()) {
      if (a && a.root && !a.closed && a.cwd && projKeyOf(a.cwd) === projKeyOf(body.cwd) && WORKING.has(a.state)) {
        return sendJson(res, 200, { ok: true, found: false, busy: true, error: 'a session for this project is busy right now — reply to its tile instead, or wait until it goes idle' });
      }
    }
    const project = projectFromCwd(body.cwd);
    const text = String(body.text).replace(/["`\r\n]/g, ' ').slice(0, 1500);   // arg-safe; SendKeys metachars escaped in the script
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'nudge-idle.ps1'), '-Match', project, '-Text', text];
    execFile('powershell', args, { timeout: 12000, windowsHide: true }, (err, stdout) => {
      const found = /delivering to/i.test(String(stdout || ''));
      sendJson(res, 200, { ok: true, found, project });
    });
    return;
  }

  if (url === '/api/usage' && req.method === 'GET') {
    return sendJson(res, 200, await usage.summaryAsync());
  }

  // Ship digest — deterministic "what got done" from transcripts + git (no model calls)
  if (url === '/api/digest' && req.method === 'GET') {
    const u2 = new URL(req.url, 'http://localhost');
    const days = Number(u2.searchParams.get('days')) || 7;
    try {
      const d = await digest.build({ days }, { projectPaths: () => projects.discover().map((p) => p.path) });
      return sendJson(res, 200, { ...d, markdown: digest.toMarkdown(d) });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  // Cost to wake: every recent session's prompt cache, dearest wake first, plus
  // what cold wakes cost over the last week. Read-only, from the usage summary.
  if (url === '/api/wake' && req.method === 'GET') {
    try {
      const u = await usage.summaryAsync();
      const now = Date.now();
      const perPct = planUsdPerPct(u, now);
      const open = new Map();
      for (const a of agents.values()) { if (a.root && !a.closed) { const sid = sidOf(a); if (sid) open.set(sid, { id: a.id, name: a.name || a.project || '', state: a.state }); } }
      return sendJson(res, 200, {
        sessions: cacheMath.wakeList(u.bySession, { now, days: 7, perPct, open }),
        week: cacheMath.wakeTotals(u.byDay, 7, perPct),
        planPriced: !!perPct, minK: coldCfg().minK, generatedAt: now,
        planShare: planshare.report(planShare),
      });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (url === '/api/suggestions' && req.method === 'GET') {
    return sendJson(res, 200, buildSuggestions());
  }

  // Prompt habits ("turn tax") + skill usage — one cached transcript scan feeds both.
  if ((url.startsWith('/api/patterns') || url.startsWith('/api/skill-usage')) && req.method === 'GET') {
    const days = Math.max(1, Math.min(90, parseInt((req.url.split('days=')[1] || ''), 10) || 30));
    try {
      const d = await patternsScan(days);
      if (url.startsWith('/api/skill-usage')) {
        // Cost per run, and the same split at the date the skill's file last
        // changed (newest copy of that name), so every edit shows if it helped.
        const editedAt = skillEditDates();
        const out = {};
        for (const [name, u] of Object.entries(d.skillUsage || {})) {
          const { runs, ...rest } = u;
          out[name] = { ...rest, sinceEdit: patterns.splitAtEdit(runs, editedAt.get(name)) };
        }
        return sendJson(res, 200, { skillUsage: out, generatedAt: d.generatedAt, days: d.days, idleMinutes: patterns.IDLE_MS / 60000 });
      }
      const { skillUsage, ...rest } = d;
      return sendJson(res, 200, rest);
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  // Spend forensics (deterministic): SF3 waste scan (re-read churn + dead MCP)
  // + SF1 productive-vs-abandoned spend (session cost joined with git commits).
  if (url === '/api/forensics' && req.method === 'GET') {
    const days = Math.max(1, Math.min(90, parseInt((req.url.split('days=')[1] || ''), 10) || 30));
    try {
      const s = await usage.summaryAsync();
      const byProject = s.byProject || [];
      const projectPaths = byProject.map((p) => p.path).filter(Boolean);
      // commit times per project (basename-keyed, matching bySession.project)
      const commitsByProject = {};
      await Promise.all(byProject.map(async (p) => {
        if (!p.path) return;
        commitsByProject[p.project] = await forensics.commitTimes(p.path, days).catch(() => []);
      }));
      // only sessions active within the window (commits are fetched for the same
      // window, so older sessions can't be fairly judged productive/abandoned)
      const sinceMs = Date.now() - days * 86400e3;
      const sessions = Object.values(s.bySession || {}).filter((x) => {
        const la = typeof x.lastActive === 'number' ? x.lastActive : Date.parse(x.lastActive);
        return la && la >= sinceMs;
      });
      const productivity = forensics.computeProductivity(sessions, commitsByProject);   // default 90-min window
      const windowCost = sessions.reduce((sum, x) => sum + (Number(x.costUSD) || 0), 0);
      const waste = await forensics.scanWaste({ days, projectPaths, totalCostUSD: windowCost });
      // SF4: join the scan's per-session tool mix with per-session cost, classify
      const costBySession = s.bySession || {};
      const sessionsWithCost = (waste._perSession || []).map((ps) => ({ ...ps, costUSD: (costBySession[ps.session] || {}).costUSD || 0 }));
      const taskTypes = forensics.computeTaskTypes(sessionsWithCost);
      delete waste._perSession;   // don't ship the raw per-session detail to the client
      return sendJson(res, 200, { days, waste, productivity, taskTypes, generatedAt: Date.now() });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (url === '/api/history' && req.method === 'GET') {
    const h = await history.list({});
    // ⑂ lineage: which sessions are forks, and how many branches each has
    const list = Array.isArray(h) ? h : (h && (h.sessions || h.items)) || [];
    for (const s of list) {
      const f = forks.find((x) => x.child === s.sessionId);
      if (f) s.forkOf = f.parent;
      const n = forks.filter((x) => x.parent === s.sessionId).length;
      if (n) s.forkCount = n;
    }
    return sendJson(res, 200, h);
  }

  if (url === '/api/transcript' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await transcript.read(body && body.sessionId));
  }

  // Session replay — the transcript rebuilt as a timeline (states, tools,
  // cumulative tokens/cost) for the ⏪ scrubber. Pure reads, no model calls.
  // 🎬 the same replay as a self-contained, auto-playing page — screen-record it,
  // or capture it at 1920x1080 for a launch video. Opens from the ⏪ panel.
  if (url === '/api/replay/clip' && req.method === 'GET') {
    const cu = new URL(req.url, 'http://localhost');
    const sid = String(cu.searchParams.get('session') || '');
    if (!/^[\w-]{6,80}$/.test(sid)) return sendJson(res, 400, { error: 'session required' });
    try {
      const rp = await replay.build(sid);
      const a = agents.get('sess:' + sid) || Array.from(agents.values()).find((x) => x.sessionId === sid);
      const html = require('./replayclip.js').renderClip(rp, {
        title: (a && (a.title || a.goal)) || undefined, project: (a && a.project) || (rp && rp.project) || undefined,
        model: (a && a.model) || undefined, seconds: Number(cu.searchParams.get('seconds')) || 30,
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    } catch (e) { sendJson(res, 500, { error: String(e && e.message || e) }); }
    return;
  }
  if (url === '/api/replay' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await replay.build(body && body.sessionId));
  }

  // ── 🛡 Safety: danger guard + "stop asking me" ───────────────────────────────
  // The parked emitter long-polls here (each call ~25 s) until Allow once / Keep blocked.
  if (url === '/api/guard/wait' && req.method === 'GET') {
    const gu = new URL(req.url, 'http://localhost');
    const gid = String(gu.searchParams.get('id') || '');
    const g = guardLog.find((x) => x.id === gid);
    if (!g) return sendJson(res, 200, { gone: true });
    if (g.allowed) return sendJson(res, 200, { answered: true, allow: true });
    if (g.kept) return sendJson(res, 200, { answered: true, allow: false });
    const timer = setTimeout(() => {
      guardWaiters.set(gid, (guardWaiters.get(gid) || []).filter((w) => w.res !== res));
      try { sendJson(res, 200, { pending: true }); } catch (_) {}
    }, 25000);
    (guardWaiters.get(gid) || guardWaiters.set(gid, []).get(gid)).push({ res, timer });
    return;
  }
  if (url === '/api/guard/allow' && req.method === 'POST') {
    const body = await readBody(req);
    const g = body && guardLog.find((x) => x.id === body.id);
    if (!g) return sendJson(res, 404, { error: 'no such entry' });
    guardPasses.set(g.passKey, Date.now() + 15 * 60 * 1000);   // the next try within 15 min goes through
    g.allowed = true; g.allowedAt = Date.now();
    // Still parked: the command runs right now. Otherwise the session already got a deny:
    // tell it to run the command again, so the person never has to.
    const resumed = guardResolve(g.id, { allow: true });
    if (resumed) guardPasses.delete(g.passKey);   // it ran on the spot: no free pass left lying around for 15 min
    let nudged = '';
    if (!resumed && g.action === 'block') { nudged = await guardNudge(g); g.nudged = nudged || undefined; }
    g.resumed = resumed || undefined;
    console.log('[guard] allow once granted: ' + g.command.slice(0, 100) + (resumed ? ' (resumed)' : nudged ? ' (session told to retry via ' + nudged + ')' : ''));
    return sendJson(res, 200, { ok: true, resumed, nudged });
  }
  if (url === '/api/guard/dismiss' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.id) return sendJson(res, 400, { error: 'id required' });
    const gk = guardLog.find((x) => x.id === String(body.id));
    if (gk && !gk.allowed) { gk.kept = true; guardResolve(gk.id, { allow: false }); }   // "Keep blocked" while parked: the deny goes out now
    guardDismissed.add(String(body.id));
    return sendJson(res, 200, { ok: true });
  }
  if (url === '/api/safety' && req.method === 'GET') {
    const minAllows = Number(cfg.allowSuggestMin) >= 2 ? Number(cfg.allowSuggestMin) : 5;
    const allowList = existingAllow();
    let suggestions = [];
    try { suggestions = permLedger.suggestions({ minAllows, existing: allowList }); } catch (_) {}
    return sendJson(res, 200, {
      guard: { mode: guardMode(), how: guardHow(), holdSeconds: guardHoldMs() / 1000, extra: guardExtra(), rules: guard.RULES, recent: guardLog.slice(0, 50).map(({ passKey, ...g }) => g) },
      suggestions, minAllows, allowList,
    });
  }
  if (url === '/api/safety/config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || typeof body !== 'object') return sendJson(res, 400, { error: 'invalid JSON' });
    if (body.mode !== undefined) { if (!['off', 'flag', 'critical', 'all'].includes(body.mode)) return sendJson(res, 400, { error: 'unknown mode' }); cfg.guardMode = body.mode; }
    if (body.how !== undefined) cfg.guardHow = body.how === 'ask' ? 'ask' : 'deny';
    if (body.holdSeconds !== undefined) cfg.guardHoldSeconds = Math.max(0, Math.min(540, Number(body.holdSeconds) || 0));
    if (body.extra !== undefined) cfg.guardExtra = (Array.isArray(body.extra) ? body.extra : []).map((x) => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 50);
    if (body.allowSuggestMin !== undefined) cfg.allowSuggestMin = Math.max(2, Math.min(100, Number(body.allowSuggestMin) || 5));
    saveConfig();
    console.log('[guard] mode ' + guardMode() + ' / ' + guardHow() + ' · ' + guardExtra().length + ' extra');
    return sendJson(res, 200, { ok: true, mode: guardMode(), how: guardHow(), holdSeconds: guardHoldMs() / 1000, extra: guardExtra() });
  }
  if (url === '/api/safety/apply' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.rule) return sendJson(res, 400, { error: 'rule required' });
    // only a rule the ledger actually suggested may be written — the endpoint is not a general settings editor
    const minAllows = Number(cfg.allowSuggestMin) >= 2 ? Number(cfg.allowSuggestMin) : 5;
    const ok = permLedger.suggestions({ minAllows, existing: existingAllow() }).some((x) => x.rule === body.rule);
    if (!ok) return sendJson(res, 400, { error: 'not a current suggestion' });
    const file = globalSettingsPath();
    const r = permlearn.applyRule(file, body.rule);
    if (r.error) return sendJson(res, 400, r);
    console.log('[permlearn] added ' + body.rule + ' to ' + file);
    return sendJson(res, 200, { ...r, file });
  }
  if (url === '/api/safety/forget' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.rule) return sendJson(res, 400, { error: 'rule required' });
    permLedger.forget(String(body.rule));
    return sendJson(res, 200, { ok: true });
  }

  // ── 📄 runbook: a finished session as hand-off steps (what worked, what changed, how it was verified)
  if (url === '/api/runbook' && req.method === 'GET') {
    const ru = new URL(req.url, 'http://localhost');
    const sid = String(ru.searchParams.get('session') || '');
    if (!/^[\w-]{6,80}$/.test(sid)) return sendJson(res, 400, { error: 'session required' });
    const a = agents.get('sess:' + sid) || Array.from(agents.values()).find((x) => x.sessionId === sid && x.root);
    let file = a && a.transcriptPath;
    if (!file) {   // a session that has clocked out: find its transcript on disk
      const root = path.join(os.homedir(), '.claude', 'projects');
      try { for (const d of fs.readdirSync(root)) { const f = path.join(root, d, sid + '.jsonl'); if (fs.existsSync(f)) { file = f; break; } } } catch (_) {}
    }
    if (!file) return sendJson(res, 404, { error: 'no transcript for that session' });
    try {
      let title;
      try { title = (sessionmeta.read(file) || {}).title || undefined; } catch (_) {}
      const rb = await require('./runbook.js').build(file, { title });
      const md = ru.searchParams.get('format') === 'md';
      res.writeHead(200, md
        ? { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'inline; filename="runbook.md"', 'Cache-Control': 'no-store' }
        : { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(md ? require('./runbook.js').toMarkdown(rb) : require('./runbook.js').toHtml(rb));
    } catch (e) { sendJson(res, 500, { error: String(e && e.message || e) }); }
    return;
  }

  // ── 🧠 what is filling a session's context window ──────────────────────────
  if (url === '/api/context-breakdown' && req.method === 'GET') {
    const cu = new URL(req.url, 'http://localhost');
    const sid = String(cu.searchParams.get('session') || '');
    const a = agents.get('sess:' + sid) || Array.from(agents.values()).find((x) => x.sessionId === sid && x.root);
    if (!a || !a.transcriptPath) return sendJson(res, 404, { error: 'no transcript for this session yet' });
    try {
      // a full read is fast (it skips to the last compaction) and yields while it reads;
      // cap the wait so a pathological file can never hold the request open
      await Promise.race([ctxbreak.readFull(a.transcriptPath), new Promise((r) => setTimeout(r, 8000))]);
      return sendJson(res, 200, ctxbreak.breakdown(a.transcriptPath, { model: a.model }));
    } catch (e) { return sendJson(res, 500, { error: String(e && e.message || e) }); }
  }

  // ── 📝 prompt templates (＋ New task) — stored here so every browser sees the same ones
  if (url === '/api/templates' && req.method === 'GET') {
    return sendJson(res, 200, { templates: Array.isArray(cfg.promptTemplates) ? cfg.promptTemplates : [] });
  }
  if (url === '/api/templates' && req.method === 'POST') {
    const body = await readBody(req);
    const name = String((body && body.name) || '').trim().slice(0, 60), text = String((body && body.text) || '').trim().slice(0, 4000);
    if (!name || !text) return sendJson(res, 400, { error: 'name and text required' });
    const list = Array.isArray(cfg.promptTemplates) ? cfg.promptTemplates : [];
    const existing = list.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (existing) existing.text = text;   // same name: update it
    else { if (list.length >= 100) return sendJson(res, 400, { error: 'template limit reached (100)' }); list.push({ id: Date.now().toString(36), name, text }); }
    cfg.promptTemplates = list; saveConfig();
    return sendJson(res, 200, { ok: true, templates: list });
  }
  if (url === '/api/templates/delete' && req.method === 'POST') {
    const body = await readBody(req);
    cfg.promptTemplates = (Array.isArray(cfg.promptTemplates) ? cfg.promptTemplates : []).filter((t) => t.id !== (body && body.id));
    saveConfig();
    return sendJson(res, 200, { ok: true, templates: cfg.promptTemplates });
  }

  // ── ⚠ collisions · 🌙 while you were away ───────────────────────────────────
  if (url === '/api/collisions/dismiss' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.key) return sendJson(res, 400, { error: 'key required' });
    collisionDismissed.add(String(body.key));
    return sendJson(res, 200, { ok: true });
  }
  if (url === '/api/away' && req.method === 'GET') {
    const au = new URL(req.url, 'http://localhost');
    const since = Number(au.searchParams.get('since')) || Date.now() - 8 * 3600e3;
    const now = Date.now();
    const sum = away.summarize({
      since, now, feed: awayLog, agents: Array.from(agents.values()), queue: queue.list(),
      collisions: collisionLog, dangers: typeof guardLog !== 'undefined' ? guardLog : [],
    });
    sum.held = quietHeld.filter((h) => h.at >= since).length;
    return sendJson(res, 200, sum);
  }

  // ── GPU + local models (🎮 panel) ───────────────────────────────────────────
  if (url === '/api/gpu' && req.method === 'GET') {
    const gu = new URL(req.url, 'http://localhost');
    try { return sendJson(res, 200, { ...(await gpu.snapshot(gpuOpts(), { panel: gu.searchParams.get('panel') === '1' })), lowered: gpuLowered.slice() }); }
    catch (e) { return sendJson(res, 500, { error: String(e && e.message || e) }); }
  }
  if (url === '/api/gpu/unload' && req.method === 'POST') {
    const body = await readBody(req);
    if (body && body.all) return sendJson(res, 200, { ok: true, results: await gpu.unloadAll(gpuOpts()) });
    const r = await gpu.unloadOllama(body && body.model, gpuOpts());
    if (r.ok) console.log('[gpu] unloaded ' + r.model);
    return sendJson(res, r.error ? 400 : 200, r);
  }
  // "Free the GPU": unload every local model AND drop Claude-started heavy work
  // (renders, encodes, Python jobs) to Idle priority. Nothing is stopped; restore
  // puts exactly the processes we lowered back to Normal.
  if (url === '/api/gpu/free' && req.method === 'POST') {
    const body = await readBody(req);
    const restore = body && body.mode === 'restore';
    if (process.platform !== 'win32') {
      if (restore) return sendJson(res, 200, { ok: true, unloaded: [], lowered: [], note: 'priority lowering is Windows-only for now' });
      return sendJson(res, 200, { ok: true, unloaded: await gpu.unloadAll(gpuOpts()), lowered: [], note: 'priority lowering is Windows-only for now' });
    }
    const unloaded = restore ? [] : await gpu.unloadAll(gpuOpts());
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'gpu-game-mode.ps1'), '-Mode', restore ? 'restore' : 'lower'];
    if (restore) args.push('-Pids', gpuLowered.map((x) => x.pid).join(','));
    execFile('powershell', args, { timeout: 30000, windowsHide: true }, (err, stdout) => {
      let changed = [];
      try { const j = JSON.parse(String(stdout || '').trim() || '[]'); changed = Array.isArray(j) ? j : [j]; } catch (_) {}
      if (restore) gpuLowered = [];
      else for (const c of changed) if (!gpuLowered.some((x) => x.pid === c.pid)) gpuLowered.push(c);
      console.log(`[gpu] ${restore ? 'restored' : 'freed'}: ${unloaded.length} model(s) unloaded, ${changed.length} process(es) ${restore ? 'back to Normal' : 'set to Idle'}`);
      sendJson(res, 200, { ok: true, unloaded, changed, lowered: gpuLowered.slice(), error: err && !changed.length ? String(err.message || err).slice(0, 200) : undefined });
    });
    return;
  }

  // ── Improvement: are the agents getting better? (📈 panel) ──────────────────
  if (url === '/api/lessons' && req.method === 'GET') {
    const lu = new URL(req.url, 'http://localhost');
    try { return sendJson(res, 200, await lessonsScan(Number(lu.searchParams.get('days')) || 60)); }
    catch (e) { return sendJson(res, 500, { error: String(e && e.message || e) }); }
  }
  if (url.startsWith('/api/lessons/') && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || typeof body !== 'object') return sendJson(res, 400, { error: 'invalid JSON' });
    const act = url.slice('/api/lessons/'.length);
    let r;
    if (act === 'promote') {
      if (body.target === 'project' && !assertCwd(res, body.cwd)) return;
      r = lessons.promote(body);
    } else if (act === 'retire') r = lessons.retire(body);
    else if (act === 'dismiss') r = lessons.dismiss(body);
    else return sendJson(res, 404, { error: 'unknown action' });
    if (r && r.ok) { lessonsCache = { at: 0, key: '', promise: null }; console.log(`[lessons] ${act} ${body.sig || body.id || ''}`.slice(0, 160)); }
    return sendJson(res, r && r.error ? 400 : 200, r);
  }

  if (url === '/api/health' && req.method === 'GET') {
    let version = 'dev';
    try { version = require('../package.json').version || 'dev'; } catch (_) {}
    const sessions = new Set(Array.from(agents.values()).map((a) => a.sessionId).filter(Boolean)).size;
    const bridge = {
      uptimeMs: Date.now() - STARTED,
      port: argPort,
      eventsReceived,
      sessions,
      projectsKnown: projectsCount(),
      version,
    };
    const hu = new URL(req.url, 'http://localhost');
    // Your Claude Code setup, not Gander's: agent frontmatter, .mcp.json, and
    // above all whether each hook command resolves to something runnable. Hooks
    // fail SILENTLY — a missing binary means the event just never happens, with
    // no error in any log — so nothing else would ever tell you.
    // Only the Health panel asks for it (?setup=1): every page load also hits
    // /api/health, and the scan is seconds of file reads.
    const [doctor, setup] = await Promise.all([
      doctorChecks().catch(() => []),
      hu.searchParams.get('setup') === '1' ? setupScan() : Promise.resolve(null),
    ]);
    return sendJson(res, 200, { bridge, doctor, setup, ...health.report() });
  }

  // 🩺 Dr. Goose's checkup: Gander's own doctor checks + memory health + CLAUDE.md length.
  // Pops up on the dashboard once per checkupEvery (daily by default); fixes back files up first.
  if (url === '/api/checkup' && req.method === 'GET') {
    try { return sendJson(res, 200, await buildCheckup()); } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }
  if (url === '/api/checkup/due' && req.method === 'GET') {
    const every = checkupEvery();
    const period = every === 'weekly' ? 7 * 86400e3 : every === 'daily' ? 86400e3 : 0;
    return sendJson(res, 200, { every, due: !!period && Date.now() - (Number(cfg.checkupLastAt) || 0) > period, lastAt: Number(cfg.checkupLastAt) || null });
  }
  if (url === '/api/checkup/seen' && req.method === 'POST') { cfg.checkupLastAt = Date.now(); saveConfig(); return sendJson(res, 200, { ok: true }); }
  if (url === '/api/checkup/fix' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    const folders = memoryFolderList();
    const folder = folders.find((f) => f.toLowerCase() === String(body.folder || '').toLowerCase());
    if (!folder) return sendJson(res, 400, { error: 'not a memory folder Gander knows' });
    if (!['repair-garbled', 'fix-wikilinks'].includes(body.fix)) return sendJson(res, 400, { error: 'unknown fix' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(BACKUP_ROOT, 'memory', stamp + '-' + body.fix);
    try {
      const r = memhealth.applyFix(folder, body.fix, { backupDir });
      console.log(`[checkup] ${body.fix} in ${folder}: ${r.fixed} fixed in ${r.files.length} file(s), backup ${backupDir}`);
      return sendJson(res, 200, { ...r, checkup: await buildCheckup() });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }
  if (url === '/api/editor' && req.method === 'GET') {
    return sendJson(res, 200, { cmd: cfg.editorCmd || '' });
  }
  if (url === '/api/editor' && req.method === 'POST') {
    const body = await readBody(req);
    const val = body && body.cmd ? String(body.cmd).trim() : '';
    if (badCliString(val)) return sendJson(res, 400, { error: 'editor command can\'t contain shell metacharacters (" ` $ & | ; < > ^ %)' });
    cfg.editorCmd = val;
    saveConfig();
    return sendJson(res, 200, { ok: true, cmd: cfg.editorCmd });
  }

  if (url === '/api/claude-config' && req.method === 'GET') {
    return sendJson(res, 200, { cmd: cfg.claudeCmd || '', permMode: cfg.launchPermMode || '', flags: cfg.launchFlags || '' });
  }
  if (url === '/api/claude-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (body && body.cmd !== undefined) {
      const v = String(body.cmd).trim();
      if (badCliString(v)) return sendJson(res, 400, { error: 'claude command can\'t contain shell metacharacters' });
      cfg.claudeCmd = v;
    }
    if (body && body.permMode !== undefined) cfg.launchPermMode = ['acceptEdits', 'plan', 'bypass'].includes(body.permMode) ? body.permMode : '';
    if (body && body.flags !== undefined) {
      const v = String(body.flags).replace(/[\r\n]+/g, ' ').trim();
      if (badCliString(v)) return sendJson(res, 400, { error: 'launch flags can\'t contain shell metacharacters' });
      cfg.launchFlags = v;
    }
    saveConfig();
    return sendJson(res, 200, { ok: true, cmd: cfg.claudeCmd || '', permMode: cfg.launchPermMode || '', flags: cfg.launchFlags || '' });
  }

  // ── Every remaining config knob, from the UI (Settings → App configuration → Advanced) ──
  // Secrets are never echoed back — only { set, hint }. Changes apply live where the
  // bridge reads cfg at use time; allowRemote / accessToken / license bind at startup,
  // so those report restartNeeded and the drawer offers a one-click restart.
  const secretView = (v) => ({ set: !!v, hint: v ? '····' + String(v).slice(-4) : '' });
  const appConfigView = (restartNeeded) => ({
    stallMinutes: cfg.stallMinutes === undefined ? 3 : Number(cfg.stallMinutes) || 0,
    burnAlert: Number(cfg.burnAlert) > 0 ? Number(cfg.burnAlert) : 5.0,
    longRunMinutes: Number(cfg.longRunMinutes) || 0,
    ctxAlertPct: cfg.ctxAlertPct === undefined ? 0.85 : Number(cfg.ctxAlertPct) || 0,
    coldMinK: coldCfg().minK, coldCompact: coldCfg().compact, coldCompactK: coldCfg().compactK,
    checkupEvery: checkupEvery(),
    routerModel: cfg.routerModel || 'haiku', routerTelegram: cfg.routerTelegram !== false,
    lullEnabled: lullCfg().enabled, lullSeconds: lullCfg().seconds, lullMaxMinutes: lullCfg().maxMinutes, lullHeld: lullState.held.length,
    usageAlertPct: cfg.usageAlertPct === undefined ? 90 : Number(cfg.usageAlertPct) || 0,
    lessonMinCount: Number(cfg.lessonMinCount) >= 2 ? Number(cfg.lessonMinCount) : 3,
    ollamaUrl: String(cfg.ollamaUrl || ''), lmstudioUrl: String(cfg.lmstudioUrl || ''), gameNames: gameNamesCfg().join(', '),
    quietHours: quiet.normalize(cfg.quietHours || {}),
    autoRetire: cfg.autoRetire !== false,
    retireDoneSec: Number(cfg.retireDoneSec) || 180, retireClosedSec: Number(cfg.retireClosedSec) || 60,
    retireIdleSec: Number(cfg.retireIdleSec) || 1500, retireStaleActiveSec: Number(cfg.retireStaleActiveSec) || 1800,
    testCmd: String(cfg.testCmd || ''), testCmds: (cfg.testCmds && typeof cfg.testCmds === 'object') ? cfg.testCmds : {},
    codex: cfg.codex !== false,
    telegramReplyToken: secretView(cfg.telegramReplyToken), license: secretView(cfg.license),
    allowRemote: !!cfg.allowRemote, accessToken: secretView(cfg.accessToken),
    fleetIntervalMs: Number(cfg.fleet && cfg.fleet.intervalMs) || 5000,
    phone: phoneAccess(), phoneViaTunnel: !!cfg.phoneViaTunnel,
    restartNeeded: !!restartNeeded,
  });
  if (url === '/api/app-config' && req.method === 'GET') return sendJson(res, 200, appConfigView(false));
  // The phone link WITH the token, for the copy button in Settings (loopback only:
  // a remote caller already holds the token, and the tunnel never carries this path).
  if (url === '/api/phone-link' && req.method === 'GET') {
    const ra = String(req.socket.remoteAddress || '');
    if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || !(ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1')) return sendJson(res, 403, { error: 'local only' });
    const pa = phoneAccess();
    const base = String((req.headers['x-gander-base'] || '')) || pa.tunnelUrl || pa.urls[0] || '';
    if (!base) return sendJson(res, 200, { url: '', reason: pa.viaTunnel ? 'the connector tunnel is not running' : 'no address: turn on remote access or the tunnel' });
    return sendJson(res, 200, { url: base + (ACCESS_TOKEN ? '?token=' + encodeURIComponent(ACCESS_TOKEN) : ''), tokenSet: !!ACCESS_TOKEN });
  }
  if (url === '/api/app-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || typeof body !== 'object') return sendJson(res, 400, { error: 'invalid JSON' });
    let restartNeeded = false;
    const num = (v, min, max, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt; };
    if (body.stallMinutes !== undefined) { cfg.stallMinutes = num(body.stallMinutes, 0, 1440, 3); STALL_MS = cfg.stallMinutes * 60000; }
    if (body.burnAlert !== undefined) { cfg.burnAlert = num(body.burnAlert, 0, 10000, 5); BURN_ALERT = cfg.burnAlert > 0 ? cfg.burnAlert : 5.0; }
    if (body.longRunMinutes !== undefined) cfg.longRunMinutes = num(body.longRunMinutes, 0, 100000, 0);
    if (body.ctxAlertPct !== undefined) cfg.ctxAlertPct = num(body.ctxAlertPct, 0, 1, 0.85);
    if (body.coldMinK !== undefined) cfg.coldMinK = num(body.coldMinK, 0, 2000, 100);
    if (body.coldCompact !== undefined) cfg.coldCompact = !!body.coldCompact;
    if (body.coldCompactK !== undefined) cfg.coldCompactK = num(body.coldCompactK, 20, 2000, 200);
    if (body.checkupEvery !== undefined && ['off', 'daily', 'weekly'].includes(body.checkupEvery)) cfg.checkupEvery = body.checkupEvery;
    if (body.routerModel !== undefined && ['haiku', 'sonnet'].includes(body.routerModel)) cfg.routerModel = body.routerModel;
    if (body.routerTelegram !== undefined) cfg.routerTelegram = !!body.routerTelegram;
    if (body.lullEnabled !== undefined) cfg.lullEnabled = !!body.lullEnabled;
    if (body.lullSeconds !== undefined) cfg.lullSeconds = num(body.lullSeconds, 15, 600, 60);
    if (body.lullMaxMinutes !== undefined) cfg.lullMaxMinutes = num(body.lullMaxMinutes, 1, 60, 10);
    if (body.usageAlertPct !== undefined) cfg.usageAlertPct = num(body.usageAlertPct, 0, 100, 90);
    if (body.lessonMinCount !== undefined) cfg.lessonMinCount = num(body.lessonMinCount, 2, 50, 3);
    if (body.quietHours !== undefined && body.quietHours && typeof body.quietHours === 'object') cfg.quietHours = quiet.normalize(body.quietHours);
    if (body.gameNames !== undefined) cfg.gameNames = String(body.gameNames || '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 50).map((x) => x.slice(0, 80));
    for (const k of ['ollamaUrl', 'lmstudioUrl']) {
      if (body[k] === undefined) continue;
      const v = String(body[k] || '').trim().slice(0, 200);
      if (v && !/^https?:\/\/[\w.\-[\]:]+(:\d+)?\/?$/i.test(v)) return sendJson(res, 400, { error: k + ' must look like http://host:port' });
      cfg[k] = v.replace(/\/+$/, '');
    }
    if (body.autoRetire !== undefined) { cfg.autoRetire = !!body.autoRetire; RETIRE.enabled = cfg.autoRetire; }
    for (const [k, rk, d] of [['retireDoneSec', 'done', 180], ['retireClosedSec', 'closed', 60], ['retireIdleSec', 'idle', 1500], ['retireStaleActiveSec', 'staleActive', 1800]]) {
      if (body[k] !== undefined) { cfg[k] = num(body[k], 10, 864000, d); RETIRE[rk] = cfg[k] * 1000; }
    }
    if (body.testCmd !== undefined) { const v = String(body.testCmd || '').trim(); if (v && badCliString(v)) return sendJson(res, 400, { error: 'test command contains shell metacharacters' }); cfg.testCmd = v; }
    if (body.testCmds !== undefined && body.testCmds && typeof body.testCmds === 'object') {
      const m = {};
      for (const [proj, cmd] of Object.entries(body.testCmds)) { const pk = String(proj || '').trim(), cv = String(cmd || '').trim(); if (!pk || !cv) continue; if (badCliString(cv)) return sendJson(res, 400, { error: `test command for ${pk} contains shell metacharacters` }); m[pk] = cv; }
      cfg.testCmds = m;
    }
    if (body.codex !== undefined) { cfg.codex = !!body.codex; if (!cfg.codex) codexSig.clear(); }
    if (body.telegramReplyToken !== undefined) cfg.telegramReplyToken = String(body.telegramReplyToken || '').trim();
    if (body.license !== undefined) { cfg.license = String(body.license || '').trim(); restartNeeded = true; }
    if (body.allowRemote !== undefined && !!body.allowRemote !== !!cfg.allowRemote) { cfg.allowRemote = !!body.allowRemote; restartNeeded = true; }
    if (body.accessToken !== undefined) { const v = String(body.accessToken || '').trim(); if (v !== String(cfg.accessToken || '')) { cfg.accessToken = v; restartNeeded = true; } }
    if (body.phoneViaTunnel !== undefined) cfg.phoneViaTunnel = !!body.phoneViaTunnel;
    if (body.fleetIntervalMs !== undefined) {
      cfg.fleet = { ...(cfg.fleet || {}), peers: (cfg.fleet && cfg.fleet.peers) || [], intervalMs: num(body.fleetIntervalMs, 1000, 3600000, 5000) };
      try { fleet.configure(cfg.fleet); if (cfg.fleet.peers.length) fleet.start(); } catch (_) {}
    }
    saveConfig();
    console.log(`[app-config] saved${restartNeeded ? ' (restart needed)' : ''}`);
    return sendJson(res, 200, { ok: true, ...appConfigView(restartNeeded) });
  }
  // One-click bridge restart from the drawer: hand off to a detached helper that
  // re-launches via bridge/launch.js once this process has let go of the port.
  // ── keep the bridge running (OS keeper every 5 minutes) ──
  if (url === '/api/autostart' && req.method === 'GET') return sendJson(res, 200, autostart.status({ port: argPort }));
  if (url === '/api/autostart' && req.method === 'POST') {
    const body = (await readBody(req)) || {};
    if (process.env.GANDER_NO_AUTOSTART) return sendJson(res, 200, { ok: true, enabled: !!body.enabled, skipped: 'tests' });
    const r = body.enabled ? autostart.enable({ port: argPort }) : autostart.disable({ port: argPort });
    return sendJson(res, r.ok ? 200 : 500, r);
  }
  if (url === '/api/restart-bridge' && req.method === 'POST') {
    sendJson(res, 200, { ok: true });
    try {
      const launcher = path.join(__dirname, 'launch.js');
      const code = `setTimeout(() => { require('child_process').spawn(process.execPath, [${JSON.stringify(launcher)}], { detached: true, stdio: 'ignore', env: process.env }).unref(); }, 1500);`;
      spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore', env: { ...process.env, AOC_PORT: String(argPort), GANDER_NO_OPEN: '1' } }).unref();
      console.log('[restart] handing off to launch.js — bye');
      setTimeout(() => process.exit(0), 400);
    } catch (e) { console.log('[restart] failed: ' + e.message); }
    return;
  }
  // Model pricing (USD per million tokens) — keys match model ids as case-insensitive
  // substrings; used for non-Claude backends (Codex/gpt-*, DeepSeek, local models…).
  // Claude models are priced at list rates built in; an override here wins.
  if (url === '/api/pricing-config' && req.method === 'GET') {
    const rows = Object.entries((cfg.pricing && typeof cfg.pricing === 'object') ? cfg.pricing : {}).map(([model, v]) => ({ model, input: Number(v && v.input) || 0, output: Number(v && v.output) || 0, cacheRead: v && v.cacheRead !== undefined ? Number(v.cacheRead) : null, cacheWrite: v && v.cacheWrite !== undefined ? Number(v.cacheWrite) : null }));
    // models seen recently that have NO price yet (so the form can suggest them)
    const seen = new Set();
    try { for (const a of agents.values()) if (a.model && a.model !== 'inherit') seen.add(String(a.model)); } catch (_) {}
    try { for (const s2 of codex.summary({ days: 30, extras: false }).sessions) if (s2.model) seen.add(String(s2.model)); } catch (_) {}
    const unpriced = [...seen].filter((m) => !rows.some((r) => m.toLowerCase().includes(r.model.toLowerCase())) && !/claude|opus|sonnet|haiku|fable/i.test(m));
    return sendJson(res, 200, { rows, unpriced });
  }
  if (url === '/api/pricing-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !Array.isArray(body.rows)) return sendJson(res, 400, { error: 'rows array required' });
    const next = {};
    for (const r of body.rows) {
      const key = String((r && r.model) || '').trim().toLowerCase();
      if (!key) continue;
      const v = { input: Math.max(0, Number(r.input) || 0), output: Math.max(0, Number(r.output) || 0) };
      if (r.cacheRead !== undefined && r.cacheRead !== null && r.cacheRead !== '') v.cacheRead = Math.max(0, Number(r.cacheRead) || 0);
      if (r.cacheWrite !== undefined && r.cacheWrite !== null && r.cacheWrite !== '') v.cacheWrite = Math.max(0, Number(r.cacheWrite) || 0);
      next[key] = v;
    }
    cfg.pricing = next; saveConfig();
    codexSig.clear();   // re-emit Codex tiles with the new prices on the next tick
    console.log(`[pricing] ${Object.keys(next).length} model price override(s) saved`);
    return sendJson(res, 200, { ok: true, rows: Object.entries(next).map(([model, v]) => ({ model, ...v })) });
  }
  if (url === '/api/os-notify-config' && req.method === 'GET') {
    return sendJson(res, 200, { enabled: !!cfg.osNotify });
  }
  if (url === '/api/os-notify-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (body && body.test) { osNotify('Gander — test', 'Desktop alerts are working. You\'ll get one when an agent needs you.'); return sendJson(res, 200, { ok: true, tested: true }); }
    if (body && body.enabled !== undefined) { cfg.osNotify = !!body.enabled; saveConfig(); }
    return sendJson(res, 200, { ok: true, enabled: !!cfg.osNotify });
  }

  if (url === '/api/nudge-config' && req.method === 'GET') {
    return sendJson(res, 200, { onSend: !!cfg.nudgeOnSend, interval: Number(cfg.nudgeInterval) || 0 });
  }
  if (url === '/api/nudge-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (body) {
      if (body.onSend !== undefined) cfg.nudgeOnSend = !!body.onSend;
      if (body.interval !== undefined) { cfg.nudgeInterval = Math.max(0, Math.min(1440, Number(body.interval) || 0)); rescheduleNudge(); }
      saveConfig();
    }
    return sendJson(res, 200, { ok: true, onSend: !!cfg.nudgeOnSend, interval: Number(cfg.nudgeInterval) || 0 });
  }

  if (url === '/api/ambient-config' && req.method === 'GET') {
    const a = cfg.ambient || {};
    const lx = a.lifx || {};
    return sendJson(res, 200, {
      enabled: !!a.enabled, events: AMBIENT_EVENTS, colors: AMBIENT_COLORS, ...pickAmbient(a),
      lifx: { enabled: !!lx.enabled, hasToken: !!lx.token, selector: lx.selector || 'all' },
    });
  }
  if (url === '/api/ambient-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    if (body.test === 'lifx') {   // validate token + list bulbs + a quick green pulse so you see it
      const lx = cfg.ambient && cfg.ambient.lifx;
      const token = (body.lifx && body.lifx.token) || (lx && lx.token);
      const sel = encodeURIComponent((body.lifx && body.lifx.selector) || (lx && lx.selector) || 'all');
      if (!token) return sendJson(res, 200, { ok: false, error: 'no LIFX token set' });
      return lifxRequest('GET', sel, token, null, (code, data) => {
        if (code === 200 && Array.isArray(data)) {
          lifxRequest('POST', sel + '/effects/pulse', token, { color: 'green', period: 0.6, cycles: 3, power_on: true });
          return sendJson(res, 200, { ok: true, count: data.length, lights: data.map((d) => d.label) });
        }
        return sendJson(res, 200, { ok: false, error: (data && data.error) || ('LIFX HTTP ' + code) });
      });
    }
    if (body.test) {
      const ctx = { project: 'Test', name: 'ambient test', reason: 'manual test', state: body.test };
      if (body.rule && (body.rule.webhook || body.rule.command)) {   // fire the (possibly-unsaved) form rule
        const saved = cfg.ambient; cfg.ambient = { enabled: true, lifx: saved && saved.lifx, [body.test]: body.rule };
        fireAmbient(body.test, ctx); cfg.ambient = saved;
      } else fireAmbient(body.test, ctx);
      return sendJson(res, 200, { ok: true, tested: body.test });
    }
    cfg.ambient = cfg.ambient || {};
    if (body.enabled !== undefined) cfg.ambient.enabled = !!body.enabled;
    for (const k of AMBIENT_EVENTS) {
      if (body[k] !== undefined) {
        const r = body[k] || {};
        cfg.ambient[k] = { webhook: String(r.webhook || '').trim(), command: String(r.command || '').trim(), color: String(r.color || '').trim(), effect: String(r.effect || '').trim() };
      }
    }
    if (body.lifx !== undefined) {
      cfg.ambient.lifx = cfg.ambient.lifx || {};
      const L = body.lifx || {};
      if (L.enabled !== undefined) cfg.ambient.lifx.enabled = !!L.enabled;
      if (L.selector !== undefined) cfg.ambient.lifx.selector = String(L.selector || '').trim() || 'all';
      if (L.token !== undefined && String(L.token).trim()) cfg.ambient.lifx.token = String(L.token).trim();   // only overwrite when a new token is typed
    }
    saveConfig();
    const lx = cfg.ambient.lifx || {};
    return sendJson(res, 200, { ok: true, enabled: !!cfg.ambient.enabled, ...pickAmbient(cfg.ambient), lifx: { enabled: !!lx.enabled, hasToken: !!lx.token, selector: lx.selector || 'all' } });
  }

  // ── Fleet (multi-machine) config ────────────────────────────────────────────
  if (url === '/api/fleet-config' && req.method === 'GET') {
    const f = cfg.fleet || { peers: [], intervalMs: 5000 };
    // never ship tokens to the browser — just whether one is set
    return sendJson(res, 200, {
      intervalMs: f.intervalMs || 5000,
      peers: (f.peers || []).map((p) => ({ name: p.name, url: p.url, hasToken: !!p.token })),
      status: fleet.status(),
    });
  }
  if (url === '/api/fleet-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !Array.isArray(body.peers)) return sendJson(res, 400, { error: 'peers array required' });
    // keep an existing peer's saved token when the form sends none (token field left blank)
    const prev = new Map(((cfg.fleet && cfg.fleet.peers) || []).map((p) => [String(p.url || '').replace(/\/+$/, ''), p.token]));
    for (const p of body.peers) if (p && !p.token) { const t = prev.get(String(p.url || '').replace(/\/+$/, '')); if (t) p.token = t; }
    // a form save without intervalMs keeps a hand-edited value instead of resetting it
    const norm = fleet.configure({ peers: body.peers, intervalMs: body.intervalMs !== undefined ? body.intervalMs : (cfg.fleet && cfg.fleet.intervalMs) });
    cfg.fleet = norm;
    saveConfig();
    if (norm.peers.length) fleet.start(); else fleet.stop();
    console.log(`[fleet] ${norm.peers.length} peer(s) configured`);
    return sendJson(res, 200, { ok: true, intervalMs: norm.intervalMs, peers: norm.peers.map((p) => ({ name: p.name, url: p.url, hasToken: !!p.token })) });
  }

  if (url === '/api/slack-config' && req.method === 'GET') {
    return sendJson(res, 200, {
      configured: !!slk.url, url: slk.url ? slk.url.slice(0, 40) + '…' : '',
      hasAppToken: !!cfg.slackAppToken, hasBotToken: !!cfg.slackBotToken,
      channel: cfg.slackChannel || '', inbound: !!slackSock,
    });
  }
  if (url === '/api/slack-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'body required' });
    let tokensChanged = false;
    if (body.url !== undefined) { cfg.slackWebhook = String(body.url).trim(); slk.url = cfg.slackWebhook; }
    if (body.appToken !== undefined) { cfg.slackAppToken = String(body.appToken).trim(); tokensChanged = true; }
    if (body.botToken !== undefined) { cfg.slackBotToken = String(body.botToken).trim(); tokensChanged = true; }
    if (body.channel !== undefined) { cfg.slackChannel = String(body.channel).trim(); }
    saveConfig();
    if (tokensChanged) startSlackSocket();   // (re)connect Socket Mode with the new tokens — or stop if cleared
    if (body.test) sendSlack('🔔 *Gander* — Slack alerts are wired up. You will get: needs-you, errors, runaway cost, budget warnings, and task done/failed.');
    return sendJson(res, 200, { ok: true, configured: !!slk.url, hasAppToken: !!cfg.slackAppToken, hasBotToken: !!cfg.slackBotToken, inbound: !!slackSock });
  }

  if (url === '/api/telegram-config' && req.method === 'GET') {
    return sendJson(res, 200, { configured: !!(tg.token && tg.chat), hasToken: !!tg.token, chatId: tg.chat, dashboardUrl: cfg.dashboardUrl || '', link: remoteLink(), idleAlertMinutes: Number(cfg.idleAlertMinutes) || 0, health: { ...tgHealth, polling: tgPollStarted, bridgeStarted: BRIDGE_STARTED, now: Date.now() }, inbox: tgLog.slice(-12).reverse() });
  }

  if (url === '/api/telegram-config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    if (body.token !== undefined) { cfg.telegramToken = String(body.token).trim(); tg.token = cfg.telegramToken; }
    if (body.chatId !== undefined) { cfg.telegramChatId = String(body.chatId).trim(); tg.chat = cfg.telegramChatId; }
    if (body.dashboardUrl !== undefined) { cfg.dashboardUrl = String(body.dashboardUrl).trim(); tg.dash = cfg.dashboardUrl || tg.dash; }
    if (body.idleAlertMinutes !== undefined) { cfg.idleAlertMinutes = Math.max(0, Math.min(1440, Number(body.idleAlertMinutes) || 0)); idleSeen.clear(); }
    saveConfig();
    startTelegramPolling();
    if (body.test && tg.token && tg.chat) {
      return sendTelegram('✅ Gander: Telegram is connected.', (mid) =>
        sendJson(res, 200, { ok: true, configured: true, test: mid ? 'sent' : 'failed (check token/chat id)' }));
    }
    return sendJson(res, 200, { ok: true, configured: !!(tg.token && tg.chat) });
  }

  if (url === '/api/github' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (body.kind === 'createPr') return sendJson(res, 200, await github.createPr(body.cwd, body));
    if (!github[body.kind]) return sendJson(res, 400, { error: 'kind must be info|prs|issues|createPr' });
    return sendJson(res, 200, await github[body.kind](body.cwd));
  }

  if (url === '/api/config-read' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (!assertCwd(res, body.cwd)) return;
    return sendJson(res, 200, configmgr.read(body.cwd));
  }

  if (url === '/api/config' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (!assertCwd(res, body.cwd)) return;
    let r;
    if (body.action === 'addMcp') r = configmgr.addMcp(body.cwd, body.server || body);
    else r = configmgr.del(body.cwd, body.action === 'delHook' ? 'hook' : 'mcp', body.name);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  if (url === '/api/component-diff' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    if (!assertCwd(res, body.fromCwd)) return;
    if (!assertCwd(res, body.toCwd)) return;
    return sendJson(res, 200, projects.diffComponent(body.type, body.name, body.fromCwd, body.toCwd));
  }

  if (url === '/api/component-read' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (!assertCwd(res, body.cwd)) return;
    const r = projects.readComponent(body.type, body.name, body.cwd);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  if (url === '/api/component-write' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd || !body.path) return sendJson(res, 400, { error: 'cwd and path required' });
    if (!assertCwd(res, body.cwd)) return;
    const r = projects.writeComponent(body.cwd, body.path, body.content);
    if (!r.error) console.log(`[edit] ${body.path}`);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  if (url === '/api/routines' && req.method === 'GET') {
    return sendJson(res, 200, { routines: routines.listRoutines(), briefings: routines.listBriefings(60) });
  }
  if (url === '/api/routines' && req.method === 'POST') {
    const body = await readBody(req);
    const r = routines.upsertRoutine(body || {});
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if (url === '/api/routines/delete' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, routines.deleteRoutine(body && body.id));
  }
  if (url === '/api/routines/run' && req.method === 'POST') {
    const body = await readBody(req);
    const r = routines.runRoutine(body && body.id, runRoutineOpts());
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if (url === '/api/briefings' && req.method === 'GET') {
    return sendJson(res, 200, { briefings: routines.listBriefings(80) });
  }
  if (url === '/api/briefings/delete' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.id) return sendJson(res, 400, { error: 'id required' });
    return sendJson(res, 200, routines.deleteBriefing(body.id));
  }
  if (url === '/api/briefings/clear' && req.method === 'POST') {
    return sendJson(res, 200, routines.clearBriefings());
  }

  if (url === '/api/sendkeys' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.sessionId || !body.keys) return sendJson(res, 400, { error: 'sessionId and keys required' });
    // type a keystroke into the session's window (to answer interactive prompts).
    const root = agents.get('sess:' + body.sessionId) || Array.from(agents.values()).find((a) => a.sessionId === body.sessionId);
    const match = (root && root.project) || String(body.sessionId);
    const keys = String(body.keys).slice(0, 40);
    // Prefer the PID captured at launch (survives Claude renaming the title); fall back
    // to matching the window by project name (works for VS Code-hosted sessions).
    const win = root && root.cwd ? sessionWindows.get(projKeyOf(root.cwd)) : null;
    const cmd = process.platform === 'win32' ? 'powershell' : 'bash';
    const args = process.platform === 'win32'
      ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'sendkeys.ps1'), '-Match', match, '-Keys', keys, ...(win ? ['-WinPid', String(win.pid)] : [])]
      : [path.join(SCRIPTS_DIR, 'sendkeys.sh'), '--match', match, '--keys', keys];
    execFile(cmd, args, { timeout: 9000, windowsHide: true }, (err, stdout) => {
      const out = String(stdout || '');
      const found = !/no open window|no window matched|install xdotool/i.test(out);
      sendJson(res, 200, { ok: true, found, match });
    });
    return;
  }

  // Bring a background PROCESS's window forward (server-room robots / Processes
  // panel). Many are windowless (pythonw, bun sidecars) — so we try, in order:
  // the process itself, its session's captured window, its owning claude.exe.
  if (url === '/api/focus-pid' && req.method === 'POST') {
    if (process.platform !== 'win32') return sendJson(res, 200, { ok: false, output: 'window focus is Windows-only for now' });
    const body = await readBody(req);
    const pid = Number(body && body.pid);
    if (!Number.isInteger(pid) || pid <= 4) return sendJson(res, 400, { error: 'invalid pid' });
    const proc = procsCache.list.find((x) => x.pid === pid);
    const cands = [pid];
    if (proc && proc.sessionId) {
      const ag = [...agents.values()].find((a) => a.sessionId === proc.sessionId && a.cwd);
      const w = ag && sessionWindows.get(projKeyOf(ag.cwd));
      if (w) cands.push(w.pid);
    }
    if (proc && proc.claudePid) cands.push(proc.claudePid);
    // VS Code ancestors, deepest-last: the last one is the MAIN process that owns the window
    if (proc && Array.isArray(proc.codePids)) for (const cp of [...proc.codePids].reverse()) cands.push(cp);
    const match = (proc && proc.project) || '';           // last resort: window title contains the project folder
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'focus-window.ps1'), '-Pids', cands.join(','), ...(match ? ['-Match', match] : [])],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        const out = String(stdout || '').trim();
        const ok = /raised window/i.test(out);
        console.log(`[focus-pid] ${cands.join(',')} -> ${ok ? 'ok' : 'no window'}`);
        sendJson(res, 200, { ok, output: out });
      });
    return;
  }

  if (url === '/api/focus-window' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.sessionId) return sendJson(res, 400, { error: 'sessionId required' });
    if (process.platform !== 'win32') return sendJson(res, 200, { ok: false, found: false, error: 'bringing a session window to the front is Windows-only for now' });
    // Raise the running session's terminal — different from "Open in VS Code" (which
    // opens the project folder): this jumps to the live window captured at launch.
    const root = agents.get('sess:' + body.sessionId) || Array.from(agents.values()).find((a) => a.sessionId === body.sessionId);
    const match = (root && root.project) || String(body.sessionId);
    const win = root && root.cwd ? sessionWindows.get(projKeyOf(root.cwd)) : null;
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'focus-window.ps1'), '-Match', match, ...(win ? ['-WinPid', String(win.pid)] : [])];
    execFile('powershell', args, { timeout: 8000, windowsHide: true }, (err, stdout) => {
      const found = !/no window for/i.test(String(stdout || ''));
      sendJson(res, 200, { ok: true, found, hadPid: !!win });
    });
    return;
  }

  if (url === '/api/processes' && req.method === 'GET') {
    if (process.platform !== 'win32') return sendJson(res, 200, { processes: [], note: 'process inspection is Windows-only for now' });
    refreshProcs((list) => sendJson(res, 200, { processes: list, generatedAt: new Date(procsCache.at).toISOString() }));
    return;
  }

  if (url === '/api/kill-process' && req.method === 'POST') {
    const body = await readBody(req);
    const pid = Number(body && body.pid);
    if (!Number.isInteger(pid) || pid <= 4) return sendJson(res, 400, { error: 'invalid pid' });
    if (pid === process.pid) return sendJson(res, 400, { error: "refusing to kill Gander's own bridge process" });
    // After any kill, bust the process cache and rescan immediately — otherwise
    // the floor's robots keep standing for up to a minute and the kill LOOKS
    // like it failed even when it succeeded.
    const afterKill = () => { procsCache.at = 0; try { refreshProcs(); } catch (_) {} };
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
        const out = (String(stdout || '') + String(stderr || '')).trim();
        const ok = /SUCCESS/i.test(out) || (!err && !/not found|no running/i.test(out));
        console.log(`[kill] pid ${pid} -> ${ok ? 'ok' : 'fail'}`);
        afterKill();
        sendJson(res, 200, { ok, output: out });
      });
    } else {
      execFile('kill', ['-TERM', String(pid)], { timeout: 8000 }, (err, stdout, stderr) => {
        afterKill();
        sendJson(res, 200, { ok: !err, output: (String(stdout || '') + String(stderr || '')).trim() });
      });
    }
    return;
  }

  if (url === '/api/memory-read' && req.method === 'POST') {
    const body = await readBody(req);
    const { scope, root, memoryDir, home } = memCtx(body);
    if (scope === 'project' && !assertCwd(res, root)) return;
    if (scope === 'project' && !fs.existsSync(root)) return sendJson(res, 400, { error: 'project path not found' });
    const cmPath = claudeMdFor(scope, root, home);
    const claudeMd = { path: cmPath, exists: fs.existsSync(cmPath), content: readTextSafe(cmPath) || '' };
    const indexPath = path.join(memoryDir, 'MEMORY.md');
    const index = { path: indexPath, exists: fs.existsSync(indexPath), content: readTextSafe(indexPath) || '' };
    const facts = [];
    try {
      for (const f of fs.readdirSync(memoryDir)) {
        if (!/\.md$/i.test(f) || f.toLowerCase() === 'memory.md') continue;
        const fp = path.join(memoryDir, f);
        const content = readTextSafe(fp) || '';
        facts.push({ file: f, path: fp, content, ...factMeta(content) });
      }
    } catch (_) {}
    facts.sort((a, b) => (a.name || a.file).localeCompare(b.name || b.file));
    return sendJson(res, 200, { ok: true, scope, root, memoryDir, claudeMd, index, facts });
  }

  if (url === '/api/memory-write' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || typeof body.content !== 'string') return sendJson(res, 400, { error: 'content required' });
    if (body.content.length > 2e6) return sendJson(res, 400, { error: 'content too large' });
    const { scope, root, memoryDir, home } = memCtx(body);
    if (scope === 'project' && !assertCwd(res, root)) return;
    let target;
    if (body.target === 'claudemd') target = claudeMdFor(scope, root, home);
    else if (body.target === 'index') target = path.join(memoryDir, 'MEMORY.md');
    else if (body.target === 'fact') {
      const file = String(body.file || '').replace(/[\\/]/g, '').trim();
      if (!/^[\w.-]+\.md$/i.test(file)) return sendJson(res, 400, { error: 'bad fact filename' });
      target = path.join(memoryDir, file);
    } else return sendJson(res, 400, { error: 'bad target' });
    if (!memPathAllowed(target, scope, root, home)) return sendJson(res, 400, { error: 'path not allowed' });
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body.content);
      console.log(`[memory] wrote ${target}`);
      return sendJson(res, 200, { ok: true, path: target });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (url === '/api/claudemd-audit' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (!assertCwd(res, body.cwd)) return;
    const r = runClaudeMdAudit(body.cwd);
    const { text, ...rest } = r;        // don't echo the full file back; the lines carry it
    return sendJson(res, 200, { ok: true, ...rest });
  }

  // Apply the audit: write the trimmed CLAUDE.md (flagged lines removed) back to disk,
  // backing up the original to CLAUDE.md.bak first. The server recomputes the trim itself
  // (never trusts client-supplied content), so it only ever writes the audited result.
  if (url === '/api/claudemd-apply' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (!assertCwd(res, body.cwd)) return;
    const r = runClaudeMdAudit(body.cwd);
    if (!r.exists) return sendJson(res, 400, { error: 'no CLAUDE.md to apply' });
    // Only lines the server itself currently flags as 'cut' are removable — so the client
    // can never delete a non-flagged line. If the client sent a selection, honour it
    // (matching line number AND text); otherwise remove all flagged lines.
    const removable = (s) => s === 'cut' || s === 'review' || s === 'secret';
    const flagged = new Map(r.lines.filter((l) => removable(l.status)).map((l) => [l.n, l.text]));
    let removeNs;
    if (Array.isArray(body.cuts)) {
      removeNs = new Set(body.cuts
        .filter((c) => c && flagged.has(c.n) && flagged.get(c.n) === c.text)
        .map((c) => c.n));
    } else {
      // default (no explicit selection): remove confident cuts + secrets, not amber review lines
      removeNs = new Set(r.lines.filter((l) => l.status === 'cut' || l.status === 'secret').map((l) => l.n));
    }
    if (!removeNs.size) return sendJson(res, 200, { ok: true, applied: 0, path: r.path, note: 'nothing to remove — file unchanged' });
    const removedTokens = r.lines.filter((l) => removeNs.has(l.n)).reduce((s, l) => s + (l.tokens || 0), 0);
    const trimmed = r.lines.filter((l) => !removeNs.has(l.n)).map((l) => l.text).join('\n');
    try {
      const bak = r.path + '.bak';
      fs.copyFileSync(r.path, bak);
      fs.writeFileSync(r.path, trimmed);
      console.log(`[claudemd] applied audit: -${removeNs.size} line(s), ~${removedTokens} tok · ${r.path} (backup ${bak})`);
      return sendJson(res, 200, { ok: true, applied: removeNs.size, cutTokens: removedTokens, path: r.path, backup: bak });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (url === '/api/memory-delete' && req.method === 'POST') {
    const body = await readBody(req);
    const { scope, root, memoryDir, home } = memCtx(body);
    if (scope === 'project' && !assertCwd(res, root)) return;
    const file = String((body && body.file) || '').replace(/[\\/]/g, '').trim();
    if (!/^[\w.-]+\.md$/i.test(file) || file.toLowerCase() === 'memory.md') return sendJson(res, 400, { error: 'bad fact filename' });
    const target = path.join(memoryDir, file);
    if (!memPathAllowed(target, scope, root, home)) return sendJson(res, 400, { error: 'path not allowed' });
    try { if (fs.existsSync(target)) fs.rmSync(target); console.log(`[memory] deleted ${target}`); return sendJson(res, 200, { ok: true }); }
    catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (url === '/api/drop-image' && req.method === 'POST') {
    const body = await readBodyLarge(req);
    if (!body || !body.dataUrl || !body.sessionId) return sendJson(res, 400, { error: 'sessionId and dataUrl required' });
    const m = /^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/.exec(String(body.dataUrl));
    if (!m) return sendJson(res, 400, { error: 'not a base64 image data URL' });
    const ext = ({ 'jpeg': 'jpg', 'svg+xml': 'svg' }[m[1].toLowerCase()] || m[1].toLowerCase()).replace(/[^a-z0-9]/g, '') || 'png';
    let buf; try { buf = Buffer.from(m[2], 'base64'); } catch (_) { return sendJson(res, 400, { error: 'bad base64' }); }
    if (buf.length > 16e6) return sendJson(res, 400, { error: 'image too large' });
    if (body.cwd && !assertCwd(res, body.cwd)) return;
    const cwd = body.cwd && fs.existsSync(body.cwd) ? body.cwd : null;
    const dir = cwd ? path.join(cwd, '.gander', 'drops') : path.join(os.tmpdir(), 'gander-drops');
    if (cwd) { const safeRoot = path.resolve(path.join(cwd, '.gander')); if (!path.resolve(dir).startsWith(safeRoot)) return sendJson(res, 400, { error: 'bad path' }); }
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (cwd) { const gi = path.join(cwd, '.gander', '.gitignore'); if (!fs.existsSync(gi)) { try { fs.writeFileSync(gi, '*\n'); } catch (_) {} } }   // keep drops out of git
      const safe = String(body.name || 'image').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40) || 'image';
      const file = path.join(dir, `${Date.now()}-${safe}.${ext}`);
      fs.writeFileSync(file, buf);
      const q = String(body.text || '').trim();
      const instr = `${q ? q + '\n\n' : ''}[Image attached via Gander] Open and look at this image with your Read tool:\n${file}`;
      queueCommand(body.sessionId, 'message', instr);
      maybeNudge();
      return sendJson(res, 200, { ok: true, path: file });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (url === '/api/component-generate' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.type || !body.prompt) return sendJson(res, 400, { error: 'type and prompt required' });
    // hand the request to a LIVE Claude session (no nested `claude -p`): queue an
    // instruction to use the component-builder skill, then nudge it awake.
    const roots = Array.from(agents.values()).filter((a) => a.root && !a.closed);
    const tcwds = (Array.isArray(body.targets) ? body.targets : []).filter((t) => t && t !== 'global').map((x) => String(x).toLowerCase());
    let sess = roots.find((a) => a.cwd && tcwds.includes(String(a.cwd).toLowerCase()));
    if (!sess) sess = roots.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (!sess) return sendJson(res, 200, { error: 'No running Claude session to hand off to — open one and try again.' });
    const sid = sess.sessionId || String(sess.id).replace(/^sess:/, '');
    const tg = (Array.isArray(body.targets) && body.targets.length ? body.targets : ['global']).map((t) => (t === 'global' ? 'global (~/.claude)' : t)).join(', ');
    const text = `Use the component-builder skill to create a ${body.type} from this request: "${String(body.prompt).replace(/"/g, "'").slice(0, 600)}". Deploy it to: ${tg}. Prefer the Gander bridge (POST http://localhost:3131/api/component-new) so it is validated, then tell me where it landed.`;
    queueCommand(sid, 'message', text);
    maybeNudge();
    return sendJson(res, 200, { ok: true, session: sess.project || sid.slice(0, 8), sid });
  }

  if (url === '/api/component-new' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.type || !body.name) return sendJson(res, 400, { error: 'type and name required' });
    const targets = Array.isArray(body.targets) && body.targets.length ? body.targets : [body.cwd];
    const results = [];
    for (const t of targets) {
      const dir = (t === 'global' || !t) ? os.homedir() : t;
      if (!isAllowedCwd(dir)) { results.push({ target: t === 'global' ? 'global' : dir, error: "not a known project — add it under Manage → Projects first" }); continue; }
      const r = projects.newComponent({
        type: body.type, dir, overwrite: !!body.overwrite,
        name: body.name, description: body.description, model: body.model,
        color: body.color, tools: body.tools, argumentHint: body.argumentHint, body: body.body,
      });
      results.push({ target: t === 'global' ? 'global' : dir, ...r });
      if (r.ok) console.log(`[new ${body.type}] ${r.path}`);
    }
    return sendJson(res, 200, { results });
  }

  if (url === '/api/copy-component' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJson(res, 400, { error: 'invalid JSON' });
    if (!assertCwd(res, body.fromCwd)) return;
    if (!assertCwd(res, body.toCwd)) return;
    const r = projects.copyComponent(body.type, body.name, body.fromCwd, body.toCwd, body.overwrite === true);
    if (!r.error) console.log(`[copy] ${body.type} ${body.name}: ${body.fromCwd} -> ${body.toCwd}`);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  if (url === '/api/skills' && req.method === 'GET') {
    const idx = projects.skillsIndex();
    rememberSkillEdits(idx);
    return sendJson(res, 200, idx);
  }

  // Move a component (copy to target, then remove the original). Used for "→ Global".
  if (url === '/api/component-move' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.name) return sendJson(res, 400, { error: 'name required' });
    if (!assertCwd(res, body.fromCwd)) return;
    if (!assertCwd(res, body.toCwd)) return;
    const type = body.type || 'skill';
    const cp = projects.copyComponent(type, body.name, body.fromCwd, body.toCwd, body.overwrite === true);
    if (cp.error) return sendJson(res, 400, cp);
    if (cp.exists) return sendJson(res, 200, cp);   // target exists -> needs overwrite confirm; don't remove the source yet
    const rm = projects.removeComponent(type, body.name, body.fromCwd);
    console.log(`[move] ${type} ${body.name}: ${body.fromCwd} -> ${body.toCwd}${rm.error ? ' (copied, remove failed: ' + rm.error + ')' : ''}`);
    return sendJson(res, 200, { ok: true, moved: !rm.error, removed: rm, note: rm.error ? 'copied to target, but could not remove the original: ' + rm.error : undefined });
  }

  if (url === '/api/open' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.cwd) return sendJson(res, 400, { error: 'cwd required' });
    if (!fs.existsSync(body.cwd)) return sendJson(res, 400, { error: 'path not found' });
    openPath(body.cwd, body.target);
    console.log(`[open] ${body.target || 'folder'}: ${body.cwd}`);
    return sendJson(res, 200, { ok: true });
  }

  if (url === '/api/reset' && req.method === 'POST') {
    agents.clear();
    saveRegistry();
    console.log('[reset] registry cleared');
    return sendJson(res, 200, { ok: true });
  }

  return serveStatic(req, res);
  } catch (e) {
    console.error('[bridge] route error on', url, '—', e && e.stack || e);
    try { if (!res.headersSent) sendJson(res, 500, { error: 'internal error' }); } catch (_) {}
  }
});

// Security: bind to loopback only by default so the bridge (which can spawn
// processes, write hooks/MCP config, and kill PIDs) isn't exposed to the LAN.
// Opt into LAN access with AOC_ALLOW_REMOTE=1 / { "allowRemote": true } — trusted
// networks only. The in-handler guard below additionally blocks DNS-rebinding/CSRF.
const ALLOW_REMOTE = !!(process.env.AOC_ALLOW_REMOTE || cfg.allowRemote);
const BIND_HOST = ALLOW_REMOTE ? '0.0.0.0' : '127.0.0.1';
// Shared secret for non-loopback requests when remote access is on (see the
// token guard in the request handler + docs/REMOTE.md). Constant-time compare.
const ACCESS_TOKEN = String(process.env.AOC_TOKEN || cfg.accessToken || '').trim();
function tokenEq(a, b) {
  try {
    const crypto = require('crypto');
    const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  } catch (_) { return false; }
}
if (ALLOW_REMOTE && !ACCESS_TOKEN) console.log('⚠ remote access is enabled with NO access token — anyone on the network can drive this bridge. Set "accessToken" in bridge/aoc-config.json (or AOC_TOKEN). See docs/REMOTE.md.');

// Another bridge already owns the port: this one has no job, so it must QUIT.
// Without this, the uncaughtException guard above (there to keep a LIVE bridge
// up through a bad request) swallowed EADDRINUSE and the duplicate lived on
// forever — still running its boot timers, transcript scans and state writes.
// Six sessions opening at once left nine of these running for two days.
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.log(`[bridge] port ${argPort} is already in use — another Gander bridge is running; exiting`);
    process.exit(0);
  }
  console.error('[bridge] server error:', e && e.stack || e);
});

server.listen(argPort, BIND_HOST, () => {
  console.log(`Gander bridge listening on http://localhost:${argPort}${ALLOW_REMOTE ? '  (⚠ remote access enabled — trusted networks only)' : ''}`);
  console.log(`Dashboard:  http://localhost:${argPort}/`);
  console.log(`Push event: POST http://localhost:${argPort}/api/event`);
  startIngest();
  startTelegramPolling();
  startSlackSocket();   // Slack inbound (Socket Mode) — no-op without both slack tokens
  setInterval(retireSweep, 12000);
  setInterval(checkBudget, 180000); setTimeout(checkBudget, 8000);
  setInterval(sampleBurn, 30000); setTimeout(sampleBurn, 6000);
  setInterval(() => mod.sweep(), 3600000);   // forget gander-feed records of sessions that ended a day ago
  setTimeout(tempSweep, 20000); setInterval(tempSweep, 6 * 3600000);   // %TEMP% hygiene: stale gander-* scratch + session markers
  if (cfg.mcpEnabled && cfg.mcpTunnel) {       // the connector was connected last time: come back up without being asked
    setTimeout(() => mcpConnect((err, st) => { if (err) console.log('[mcp] tunnel did not come back: ' + err); else if (st.url) console.log('[mcp] tunnel back at ' + st.url); }), 3000);
  }
  rescheduleNudge();   // periodic idle-session nudge (cfg.nudgeInterval minutes; 0 = off)
  setInterval(() => routines.tick(runRoutineOpts()), 30000);   // run scheduled routines (HH:MM)
  setInterval(queueTick, 10000); setTimeout(queueTick, 5000);  // task-queue scheduler
  // fleet hub: poll configured peer bridges and merge their agents onto this floor
  if (cfg.fleet && Array.isArray(cfg.fleet.peers) && cfg.fleet.peers.length) { fleet.configure(cfg.fleet); fleet.start(); console.log(`[fleet] polling ${cfg.fleet.peers.length} peer(s)`); }
  // Claude Desktop watcher: auto-activates when the app is installed (cfg.desktopWatch=false to disable)
  if (cfg.desktopWatch !== false) desktop.start({ onEvent: (ev) => upsert(ev), log: (...a) => console.log(...a) });
  license.verify(LICENSE_KEY, cfg.gumroadProduct).then((s) => { licenseState = s; console.log(`[license] ${s.mode}`); });
});

// ── Optional inline ingest ───────────────────────────────────────────────────
// Feed Claude Code stream-json straight into the registry (no HTTP round-trip),
// so a single process both serves the dashboard AND ingests live events:
//   node bridge/server.js --run "claude -p '...' --output-format stream-json --verbose"
//   claude ... --output-format stream-json --verbose | node bridge/server.js --stdin
function startIngest() {
  const runIdx = process.argv.indexOf('--run');
  const useStdin = process.argv.includes('--stdin');
  if (runIdx === -1 && !useStdin) return;

  const parser = createParser();
  const feed = (line) => {
    let events = [];
    try { events = parser.parse(line); } catch (e) { console.error('[ingest] parse error:', e.message); }
    for (const ev of events) {
      const r = upsert(ev);
      if (!r.error) console.log(`[ingest] ${ev.agentId} -> ${ev.state || '(meta)'}`);
    }
  };

  let source;
  if (runIdx !== -1) {
    const cmd = process.argv[runIdx + 1];
    if (!cmd) { console.error('[ingest] --run needs a command string'); return; }
    console.log(`[ingest] spawning: ${cmd}`);
    const child = spawn(cmd, { shell: true, env: { ...process.env, CLAUDECODE: '' } });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('exit', (code) => console.log(`[ingest] child exited (code ${code})`));
    source = child.stdout;
  } else {
    console.log('[ingest] reading stream-json from stdin');
    source = process.stdin;
  }

  readline.createInterface({ input: source }).on('line', feed);
}
