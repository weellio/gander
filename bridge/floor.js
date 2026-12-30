'use strict';
// The floor at a glance, away from the desk: one row per open session with how
// long it has been idle and what it last said, shaped for a phone page, one
// Telegram message, or a claude.ai tool. Pure functions over the bridge's agent
// map; nothing here talks to anything.
//
// The question these answer is always the same: "is anything sitting there
// doing nothing, and what do I say to make it go?"

const WORKING = new Set(['thinking', 'coding', 'running', 'reading', 'testing', 'spawning', 'searching']);
const EMOJI = { awaiting: '🔔', error: '❗', idle: '💤', done: '✅', thinking: '💭', coding: '⌨️', running: '▶', reading: '📖', testing: '🧪', spawning: '🐣', searching: '🔎' };

const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// "3m", "2h 10m", "1d 4h" — the same scale the phone page uses.
function ago(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.round(ms / 60000);
  if (m < 1) return 'now';
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  return Math.floor(h / 24) + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : '');
}

// One row per root session that is still on the floor (closed/retiring ones are
// gone). `isStalled(a, now)` is the bridge's own predicate, passed in.
function rows(agents, now = Date.now(), opts = {}) {
  const isStalled = typeof opts.isStalled === 'function' ? opts.isStalled : () => false;
  const out = [];
  for (const a of agents) {
    if (!a || !a.root || a.closed || a.retiring) continue;
    const state = a.state || 'idle';
    const working = WORKING.has(state);
    const sinceMs = Math.max(0, now - (a.updatedAt || now));
    const stalled = state === 'idle' && !!isStalled(a, now);
    const needsYou = state === 'awaiting' || state === 'error' || stalled;
    const subs = Number(a.children || a.subagents || 0) || 0;
    out.push({
      sessionId: a.sessionId || String(a.id || '').replace(/^sess:/, ''),
      project: a.project || '', name: a.name || a.project || 'session',
      state, working, needsYou, stalled,
      idleMs: working ? 0 : sinceMs, idleFor: working ? '' : ago(sinceMs), sinceMs,
      costUSD: a.costUSD == null ? null : Math.round(Number(a.costUSD) * 100) / 100, costExact: !!a.costExact,
      ctxPct: a.ctxPct == null ? null : Math.round(Number(a.ctxPct) * 100),
      goal: clip(a.goal, 160),
      last: clip(a.awaitMsg || a.lastMessage || (a.logLines && a.logLines[0]) || a.detail || '', 160),
      canPoke: !!(a.sessionId) && !a.desktop && !a.remote,
      machine: a.remote ? String(a.machine || a.peer || 'remote') : '',
      desktop: !!a.desktop, subagents: subs,
      updatedAt: a.updatedAt || 0,
    });
  }
  return order(out);
}

// what needs you first, then the idle ones longest-idle first, then the busy ones
function order(list) {
  const rank = (r) => (r.needsYou ? 0 : r.working ? 2 : 1);
  return list.sort((x, y) => rank(x) - rank(y) || (rank(x) === 1 ? y.idleMs - x.idleMs : y.updatedAt - x.updatedAt));
}

const baseName = (cwd) => { const p = String(cwd || '').split(/[\\/]/).filter(Boolean); return p.length ? p[p.length - 1] : 'unknown'; };

// Sessions Claude Code still has open that have no tile: the tile retired after a
// long idle (or the bridge restarted), but the window is right there and its
// inbox still takes a message. `registry` is peers.openSessions(); `live` is rows().
function resting(registry, live, now = Date.now(), opts = {}) {
  const have = new Set((live || []).map((r) => r.sessionId));
  const muted = opts.muted || new Set();
  const out = [];
  for (const p of registry || []) {
    if (!p || !p.sessionId || have.has(p.sessionId)) continue;
    const project = baseName(p.cwd);
    if (muted.has(project)) continue;
    const upd = Number(p.updatedAt) || Number(p.startedAt) || now;
    const working = p.status === 'busy';
    const sinceMs = Math.max(0, now - upd);
    out.push({
      sessionId: p.sessionId, project, name: project,
      state: working ? 'thinking' : 'idle', working, needsYou: false, stalled: false,
      idleMs: working ? 0 : sinceMs, idleFor: working ? '' : ago(sinceMs), sinceMs,
      costUSD: null, costExact: false, ctxPct: null, goal: '',
      last: clip(p.name, 160),               // Claude's own title for the conversation
      canPoke: true, machine: '', desktop: false, subagents: 0,
      updatedAt: upd, resting: true,
    });
  }
  return out;
}

// The floor plus the resting sessions, in floor order. Two sessions in one
// folder get the start of their id on the name so a person can tell them apart.
function merge(live, rest) {
  const all = order([...(live || []), ...(rest || [])]);
  const count = new Map();
  for (const r of all) count.set(r.name.toLowerCase(), (count.get(r.name.toLowerCase()) || 0) + 1);
  for (const r of all) if (count.get(r.name.toLowerCase()) > 1) r.name = `${r.name} · ${r.sessionId.slice(0, 4)}`;
  return all;
}

function summary(list) {
  const s = { total: list.length, working: 0, idle: 0, waiting: 0, errors: 0, costUSD: 0 };
  for (const r of list) {
    if (r.state === 'error') s.errors++;
    else if (r.state === 'awaiting' || r.stalled) s.waiting++;
    else if (r.working) s.working++;
    else s.idle++;
    s.costUSD += Number(r.costUSD) || 0;
  }
  s.costUSD = Math.round(s.costUSD * 100) / 100;
  return s;
}

// The /status message. Telegram HTML; capped under its 4096-character limit.
function telegramText(list, opts = {}) {
  const s = summary(list);
  const head = list.length
    ? `🦆 <b>Gander floor</b> · ${s.working} working · ${s.idle} idle · ${s.waiting + s.errors} need you${s.costUSD ? ` · $${s.costUSD.toFixed(2)}` : ''}`
    : '🦆 <b>Gander floor</b> · nothing running';
  const lines = [head];
  let n = 0;
  for (const r of list) {
    const em = EMOJI[r.state] || '•';
    const num = opts.numbers && r.canPoke ? `<b>${++n})</b> ` : '';
    const what = r.working ? r.state : r.state === 'awaiting' ? 'waiting on you' : r.state === 'error' ? 'error' : r.stalled ? `asked you something · idle ${r.idleFor}` : `idle ${r.idleFor}`;
    const cost = r.costUSD != null ? ` · $${r.costUSD.toFixed(2)}` : '';
    const mach = r.machine ? ` · 🖥 ${esc(r.machine)}` : '';
    lines.push(`${num}${em} <b>${esc(r.name)}</b> — ${esc(what)}${cost}${mach}`);
    if (r.last) lines.push(`   ↳ ${esc(clip(r.last, 110))}`);
  }
  if (opts.numbers && n) lines.push('', 'Send <code>1: your message</code> to that session, or just <code>1</code> to talk to it.');
  else if (list.some((r) => !r.working && r.canPoke)) lines.push('', 'Nudge one: <code>/poke project</code> or <code>project: your message</code>');
  if (opts.dashUrl) lines.push(esc(opts.dashUrl));
  let text = lines.join('\n');
  if (text.length > 3900) text = text.slice(0, 3880) + '\n…';
  return text;
}

// The order the phone numbers sessions in: by name, so "2" stays the same session
// while sessions go busy and idle. Sessions that cannot take a message go last, unnumbered.
function numbered(list) {
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.sessionId.localeCompare(b.sessionId);
  return [...list.filter((r) => r.canPoke).sort(byName), ...list.filter((r) => !r.canPoke)];
}

// The chat commands this module owns. Everything else (replies, /task, /queue,
// /stop) stays with the bridge's handler.
// Slash forms always; the bare words `status`, `floor`, `help`, `poke`, `nudge` too
// (a phone keyboard capitalises them, and nobody sends a session the single word
// "status"). `/go` keeps its slash: "go ahead and fix it" is a message, not a poke.
function parseCommand(text) {
  const t = String(text || '').trim();
  if (/^\/(status|floor|snap|s|list|sessions)\b/i.test(t) || /^(status|floor|list|sessions)\s*$/i.test(t)) return { kind: 'status' };
  if (/^\/(help|start)\b/i.test(t) || /^help\s*$/i.test(t)) return { kind: 'help' };
  const m = /^(?:\/(?:poke|nudge|go)|poke|nudge)(?:\s+(\S+)(?:\s+([\s\S]+))?)?\s*$/i.exec(t);
  if (m) return { kind: 'poke', project: m[1] || '', message: (m[2] || '').trim() };
  return null;
}

const DEFAULT_POKE = 'Continue with the current task. If it is finished, say what is left to do and what you need from me.';

const HELP = [
  '🦆 <b>Gander</b> from your phone',
  '<code>/status</code> — every open session, numbered: state, idle time, last line',
  '<code>2: your message</code> — send text to session 2 on that list (just <code>2</code> to keep talking to it)',
  '<code>/poke project</code> — wake an idle session (add your own words after the name)',
  '<code>project: your message</code> — send text to that session',
  '<code>/task project goal</code> — queue new work',
  '<code>/queue</code> — what is queued or running',
  '<code>/stop</code> — stop the session you last replied to',
  '<code>/ping</code> — is Gander listening? (every message you send gets 👀 the moment it lands, then 👍 done or 🤷 could not)',
  'Reply to any alert to answer that session. Every window you left open counts, even hours later.',
  'Any other message: Gander works out which window it is for, shows the plan, and sends on your <code>yes</code>.',
].join('\n');

// Idle alerts: which rows have been idle at least `minutes` and were not yet
// announced for THIS idle stretch. `seen` is a Map(sessionId -> updatedAt) the
// caller keeps; a session that works again and goes idle later alerts again.
function idleDue(list, minutes, seen, now = Date.now()) {
  const min = Number(minutes) || 0;
  if (min <= 0) return [];
  const due = [];
  const live = new Set();
  for (const r of list) {
    live.add(r.sessionId);
    if (r.working || !r.canPoke || r.state === 'awaiting' || r.state === 'error' || r.desktop) continue;
    if (r.idleMs < min * 60000) continue;
    if (seen.get(r.sessionId) === r.updatedAt) continue;
    seen.set(r.sessionId, r.updatedAt);
    due.push(r);
  }
  for (const k of [...seen.keys()]) if (!live.has(k)) seen.delete(k);
  return due;
}

function idleAlertText(r, opts = {}) {
  const lines = [`💤 <b>Gander</b>\n<b>${esc(r.name)}</b> has been idle ${r.idleFor}.`];
  if (r.last) lines.push(`Last: ${esc(clip(r.last, 200))}`);
  lines.push(`Reply to this message to give it work, or <code>/poke ${esc(r.project || r.name)}</code>.`);
  if (opts.dashUrl) lines.push(esc(opts.dashUrl));
  return lines.join('\n');
}

// Find a session by the name a person types: project folder name, tile name,
// or a session id prefix; case-insensitive, then a loose contains match.
// Two windows on one project: the one used most recently wins.
function findRow(list, query, opts = {}) {
  const q = String(query || '').trim().toLowerCase().replace(/^@/, '');
  if (!q) return null;
  const pool = list.filter((r) => r.canPoke);
  const newest = (xs) => xs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
  return newest(pool.filter((r) => r.project.toLowerCase() === q || r.name.toLowerCase() === q))
    || (q.length >= 4 ? newest(pool.filter((r) => r.sessionId.toLowerCase().startsWith(q))) : null)
    || (opts.exact ? null : newest(pool.filter((r) => r.project.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))))
    || null;
}

// A reply to a Gander message the bridge no longer has on file (sent before a
// restart): the open session whose project that message names, if just one does.
function namedIn(list, text) {
  const t = String(text || '').replace(/<[^>]+>/g, ' ').toLowerCase();
  if (!t) return null;
  const re = (s) => new RegExp('(^|[^\\w-])' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^\\w-]|$)');
  const hits = list.filter((r) => r.canPoke && r.project && re(r.project.toLowerCase()).test(t));
  const projects = new Set(hits.map((r) => r.project.toLowerCase()));
  if (projects.size !== 1) return null;
  return hits.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
}

// Where a message from the phone goes, in this order: the session the replied-to
// Gander message was about; "project: text"; a reply to an older Gander message
// that names one open project; the session that last asked or worked.
// Returns { row, type, payload, why } — or row null, with `closed` set when the
// replied-to session has really gone.
function route(text, ctx = {}) {
  const open = (ctx.rows || []).filter((r) => r.canPoke);
  let type = 'message', payload = String(text || '').trim();
  if (/^\/stop\b/i.test(payload)) { type = 'stop'; payload = ''; }
  const byId = (sid) => open.find((r) => r.sessionId === sid) || null;
  // "2: text" or a bare "2" picks session 2 from the numbered list. Not in a reply
  // to a session's alert: there "2" is the answer to its question.
  const num = !ctx.replySessionId && Array.isArray(ctx.numbers) ? payload.match(/^#?(\d{1,2})\s*(?::\s*([\s\S]*))?$/) : null;
  if (num) {
    const n = Number(num[1]);
    const row = byId(ctx.numbers[n - 1]);
    if (!row) return { row: null, badNumber: n, type, payload };
    const rest = String(num[2] || '').trim();
    if (/^\/stop\b/i.test(rest)) return { row, type: 'stop', payload: '', why: 'number' };
    return { row, type: 'message', payload: rest, why: 'number', pick: !rest };
  }
  if (ctx.replySessionId) {
    const row = byId(ctx.replySessionId);
    return row ? { row, type, payload, why: 'reply' } : { row: null, closed: ctx.replySessionId, type, payload };
  }
  const tagged = payload.match(/^@?([\w.-]+)\s*:\s*([\s\S]+)$/);
  if (tagged) { const row = findRow(open, tagged[1], { exact: true }); if (row) return { row, type, payload: type === 'stop' ? '' : tagged[2].trim(), why: 'named' }; }
  if (ctx.replyText) { const row = namedIn(open, ctx.replyText); if (row) return { row, type, payload, why: 'reply-text' }; }
  for (const sid of ctx.recent || []) { const row = byId(sid); if (row) return { row, type, payload, why: 'recent' }; }
  return { row: null, type, payload };
}

module.exports = { rows, resting, merge, order, numbered, summary, telegramText, parseCommand, idleDue, idleAlertText, findRow, namedIn, route, ago, HELP, DEFAULT_POKE, WORKING, EMOJI };
