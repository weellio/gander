'use strict';
// Claude Code's local session registry + cross-session inbox.
//
// Every running Claude Code session writes ~/.claude/sessions/<pid>.json
// ({ pid, sessionId, cwd, name, messagingSocketPath, kind, entrypoint, ... })
// and removes it on exit. That's how `/list-agents` finds peers, and it gives
// Gander two things for free: the NAME other sessions use to address a tile
// (e.g. "claude-dashboard-55"), and a direct INBOX to deliver a reply into a
// terminal/VS Code session — no window automation, no waiting for the Stop hook.
//
// Wire format (captured empirically against CLI 2.1.26x on Windows):
//   line 1 (auth, required on Windows): {"type":"auth","token":"<that session's CLAUDE_CODE_MESSAGING_TOKEN>"}
//   line 2: {"msgV":1,"msg_id":"<uuid>","type":"user","message":{"role":"user","content":"<cross-session-message from=\"...\" from-name=\"...\">\n<text>\n</cross-session-message>"},"priority":"next","from":"..."}
// The receiver drains its inbox at its next tool round; there is no ack on the wire.
// The token is per-session and only the session's own environment has it —
// Gander learns it from hooks/emit.js, which inherits the env (see sessionTokens).

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');

const REG_DIR = process.env.GANDER_SESSIONS_DIR || path.join(os.homedir(), '.claude', 'sessions');

// sessionId -> { socket, token } as reported by hooks (the session's own env)
const sessionTokens = new Map();
function learn(sessionId, socket, token) {
  if (!sessionId || !socket) return;
  const prev = sessionTokens.get(sessionId);
  if (prev && prev.socket === socket && (prev.token === token || !token)) return;
  const keep = prev && prev.socket === socket ? prev.token : '';   // a new socket is a new process: the old token is dead
  sessionTokens.set(sessionId, { socket, token: token || keep || '', at: Date.now() });
  saveStore();
}

// The tokens live only in each session's environment, and an idle window fires
// no hooks, so a bridge restart would leave every resting session unreachable
// until you touched it. Keep what the hooks reported in a local file (gitignored,
// beside the bridge's other state), trimmed to sessions Claude Code still has open.
let storeFile = '';
function persistTo(file) {
  storeFile = file || '';
  if (!storeFile) return;
  try {
    const j = JSON.parse(fs.readFileSync(storeFile, 'utf8')) || {};
    for (const [sid, v] of Object.entries(j)) if (v && v.socket && !sessionTokens.has(sid)) sessionTokens.set(sid, { socket: String(v.socket), token: String(v.token || ''), at: Number(v.at) || 0 });
  } catch (_) {}
}
function saveStore() {
  if (!storeFile) return;
  const open = new Set(readRegistry(0).map((p) => p.sessionId));
  const out = {};
  for (const [sid, v] of sessionTokens) if (open.has(sid)) out[sid] = v;
  try { fs.writeFileSync(storeFile, JSON.stringify(out)); } catch (_) {}
}
// The token Gander holds for a session, if it still belongs to the open process.
function tokenFor(sessionId) {
  const t = sessionTokens.get(sessionId);
  if (!t) return null;
  const reg = bySession(sessionId);
  if (reg && reg.socket && t.socket && reg.socket !== t.socket) return null;   // the session was reopened since
  return t;
}

let cache = { at: 0, list: [] };
function readRegistry(maxAgeMs = 3000) {
  if (Date.now() - cache.at < maxAgeMs) return cache.list;
  const out = [];
  try {
    for (const f of fs.readdirSync(REG_DIR)) {
      if (!/^\d+\.json$/.test(f)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(REG_DIR, f), 'utf8'));
        if (!j || !j.sessionId) continue;
        out.push({ pid: j.pid, sessionId: j.sessionId, cwd: j.cwd || '', name: j.name || '', kind: j.kind || '', entrypoint: j.entrypoint || '', socket: j.messagingSocketPath || '', startedAt: j.startedAt || 0, version: j.version || '', status: j.status || '', updatedAt: j.updatedAt || 0 });
      } catch (_) {}
    }
  } catch (_) {}
  cache = { at: Date.now(), list: out };
  return out;
}
function bySession(sessionId) { return readRegistry().find((p) => p.sessionId === sessionId) || null; }
function byName(name) { return readRegistry().find((p) => p.name === name) || null; }

// A registry file outlives a crash, so check the process is really there.
function pidAlive(pid) {
  const n = Number(pid);
  if (!n) return true;
  try { process.kill(n, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// The interactive sessions Claude Code has open right now (terminal, VS Code).
function openSessions() {
  return readRegistry().filter((p) => (!p.kind || p.kind === 'interactive') && pidAlive(p.pid));
}

// Can Gander deliver into this session's inbox right now?
function canDeliver(sessionId) {
  const t = tokenFor(sessionId);
  const reg = bySession(sessionId);
  return !!((t && t.socket && (t.token || process.platform !== 'win32')) || (reg && reg.socket && process.platform !== 'win32'));
}

function envelope(text, fromName) {
  const from = fromName || 'gander';
  return {
    msgV: 1, msg_id: crypto.randomUUID(), type: 'user',
    message: { role: 'user', content: `<cross-session-message from="${from}" from-name="${from}">\n${String(text)}\n</cross-session-message>` },
    priority: 'next', from,
  };
}

// Deliver a message into a session's inbox. Resolves { ok } or { error }.
function deliver(sessionId, text, opts = {}) {
  return new Promise((resolve) => {
    const t = tokenFor(sessionId) || {};
    const reg = bySession(sessionId);
    const socket = t.socket || (reg && reg.socket);
    if (!socket) return resolve({ error: 'no inbox socket known for this session' });
    if (process.platform === 'win32' && !t.token) return resolve({ error: 'no inbox token for this session yet (it reports one on its next hook event)' });
    let done = false;
    const finish = (r) => { if (!done) { done = true; try { s.destroy(); } catch (_) {} resolve(r); } };
    const s = net.connect(socket);
    const timer = setTimeout(() => finish({ error: 'inbox did not accept the message (timeout)' }), opts.timeoutMs || 4000);
    s.on('connect', () => {
      try {
        if (t.token) s.write(JSON.stringify({ type: 'auth', token: t.token }) + '\n');
        s.write(JSON.stringify(envelope(text, opts.fromName)) + '\n', () => {
          // no ack on the wire: a clean write after auth is delivery
          setTimeout(() => { clearTimeout(timer); s.end(); finish({ ok: true, socket }); }, 150);
        });
      } catch (e) { clearTimeout(timer); finish({ error: e.message }); }
    });
    s.on('error', (e) => { clearTimeout(timer); finish({ error: 'inbox unreachable: ' + e.message }); });
  });
}

module.exports = { readRegistry, bySession, byName, openSessions, pidAlive, learn, persistTo, canDeliver, deliver, envelope, sessionTokens, REG_DIR };
