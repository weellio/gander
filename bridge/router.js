'use strict';
// Talk to Gander: one message about any of your projects, sent to the right
// windows. "The satellite tracker needs a moon layer, and the cribbage menu
// font is too small" -> plumetail gets the first half, darkweb the second.
//
// A small model reads the message against what each open session is about
// (folder, Claude's title for the conversation, goal, last few messages) and
// splits it. Its answer is only a plan: the person sees it and sends it. Two
// windows on one project are never guessed between: the plan asks.
//
// Pure functions + one CLI call (injectable for tests). Nothing here sends.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// ── what each session is about ───────────────────────────────────────────────
const PROJECTS_DIR = process.env.GANDER_TRANSCRIPTS_DIR || path.join(os.homedir(), '.claude', 'projects');
const tpCache = new Map();   // sessionId -> transcript path
function findTranscript(sessionId, hint) {
  if (hint && fs.existsSync(hint)) return hint;
  const sid = String(sessionId || '');
  if (!/^[\w-]+$/.test(sid)) return '';
  const known = tpCache.get(sid);
  if (known && fs.existsSync(known)) return known;
  try {
    for (const d of fs.readdirSync(PROJECTS_DIR)) {
      const p = path.join(PROJECTS_DIR, d, sid + '.jsonl');
      if (fs.existsSync(p)) { tpCache.set(sid, p); return p; }
    }
  } catch (_) {}
  return '';
}

// The text of one transcript line, if it is something a person or Claude said.
function lineText(o) {
  if (!o || (o.type !== 'user' && o.type !== 'assistant') || o.isMeta || o.isSidechain) return null;
  const m = o.message || {};
  let t = '';
  if (typeof m.content === 'string') t = m.content;
  else if (Array.isArray(m.content)) t = m.content.filter((c) => c && c.type === 'text').map((c) => c.text).join(' ');
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').replace(/<cross-session-message[^>]*>|<\/cross-session-message>/g, ' ').trim();
  if (!t || /^<(command-|local-command|bash-|task-notification)/.test(t) || /^\[Request interrupted/.test(t)) return null;
  return { who: o.type === 'user' ? 'you' : 'claude', text: t };
}

// The last `n` things said in a session, read from the end of its transcript.
function recentMessages(file, n = 3, maxBytes = 262144) {
  if (!file) return [];
  let buf = '';
  try {
    const st = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    const len = Math.min(st.size, maxBytes);
    const b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, st.size - len);
    fs.closeSync(fd);
    buf = b.toString('utf8');
  } catch (_) { return []; }
  const out = [];
  const lines = buf.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch (_) { continue; }   // the first line is usually cut
    const t = lineText(o);
    if (t) out.unshift({ who: t.who, text: clip(t.text, 240) });
  }
  return out;
}

// What a folder is, in one line: its README's (or CLAUDE.md's) first heading and
// first sentence. A folder name like "Claude_Dashboard" says nothing; "Gander:
// a live dashboard for Claude Code agents" does. Cached 10 min per folder.
const aboutCache = new Map();
function aboutFolder(cwd) {
  if (!cwd) return '';
  const hit = aboutCache.get(cwd);
  if (hit && Date.now() - hit.at < 600000) return hit.text;
  let text = '';
  for (const f of ['README.md', 'readme.md', 'CLAUDE.md']) {
    let raw = '';
    try { const fd = fs.openSync(path.join(cwd, f), 'r'); const b = Buffer.alloc(4096); const n = fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd); raw = b.slice(0, n).toString('utf8'); } catch (_) { continue; }
    const html = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(raw);
    const lines = raw.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/).map((l) => l.trim());
    const h = html ? html[1].replace(/<[^>]+>/g, '').trim() : (lines.find((l) => /^#\s+\S/.test(l)) || '').replace(/^#\s+/, '').replace(/[*_`]/g, '');
    if (html && h) { text = clip(h, 160); break; }
    const para = lines.find((l) => l && !/^(#|!\[|\[!|<|>|```|---|\||-\s*\[)/.test(l) && l.length > 20) || '';
    text = clip([h && !/^claude\.md$/i.test(h) ? h : '', para.replace(/[*_`]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')].filter(Boolean).join(': '), 160);
    if (text) break;
  }
  if (!text) {   // no README: a folder of projects says what it is by its subfolders
    try {
      const subs = fs.readdirSync(cwd, { withFileTypes: true }).filter((d) => d.isDirectory() && !/^(\.|node_modules$|dist$|build$|out$|venv$|__pycache__$)/.test(d.name)).map((d) => d.name);
      if (subs.length) text = clip('folders: ' + subs.slice(0, 30).join(', '), 240);
    } catch (_) {}
  }
  aboutCache.set(cwd, { at: Date.now(), text });
  return text;
}

// One card per open session: S1, S2 … in the floor's numbered order.
function cards(rows, opts = {}) {
  const recent = opts.recent || (() => []);
  const title = opts.title || ((r) => (r.resting ? r.last : ''));
  const about = opts.about || (() => '');
  return rows.filter((r) => r.canPoke).map((r, i) => ({
    key: 'S' + (i + 1), n: i + 1, sessionId: r.sessionId, name: r.name, project: r.project,
    title: title(r) || '', about: about(r) || '', goal: r.goal || '', state: r.state, idleFor: r.idleFor || '',
    recent: recent(r) || [],
  }));
}

// ── the model's job ──────────────────────────────────────────────────────────
const SYSTEM = [
  'You route one message from a person to the coding sessions it is meant for.',
  'Each session is a Claude Code window working in one project folder.',
  'Split the message into parts, one per session it is for. Most messages have one part.',
  'Each part\'s text is the person\'s own words for that part, copied exactly. Only drop words that just say where it goes, like "tell plumetail", "for the satellite one", "and also". Never add, reword or summarise.',
  'target is only the key, like "S2", of the session whose folder, about line, conversation, goal or recent messages match that part.',
  'Prefer an open session whose folder covers the topic, even when a closed project has a closer name. Only if no open session fits but a project in the "no window open" list does, target is "new:" plus that project name.',
  'If two or more sessions fit about equally, or you are not sure, target is "unsure" and choices lists the keys that could fit (empty if none).',
  'why: at most 12 words.',
  'Answer only with the structured output.',
].join(' ');

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          choices: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
          why: { type: 'string' },
        },
        required: ['target', 'text'],
      },
    },
  },
  required: ['items'],
};

function buildPrompt(text, cs, projects) {
  const lines = ['Open sessions:'];
  for (const c of cs) {
    const bits = [`${c.key} · folder "${c.project}"`];
    if (c.about) bits.push(`about "${clip(c.about, 240)}"`);
    if (c.title) bits.push(`conversation "${clip(c.title, 80)}"`);
    if (c.goal) bits.push(`goal "${clip(c.goal, 120)}"`);
    bits.push(c.state === 'idle' ? `idle ${c.idleFor}` : c.state);
    lines.push(bits.join(' · '));
    for (const m of c.recent) lines.push(`   ${m.who}: ${clip(m.text, 200)}`);
  }
  if (!cs.length) lines.push('(none)');
  const openSet = new Set(cs.map((c) => c.project.toLowerCase()));
  const closed = (projects || []).filter((p) => !openSet.has(String(p.name).toLowerCase())).slice(0, 150);
  lines.push('', 'Projects with no window open: ' + (closed.map((p) => p.name).join(', ') || '(none)'));
  lines.push('', 'Message:', String(text).trim());
  return lines.join('\n');
}

// The model's answer -> a plan the page can show. Never trusts a key it did not
// get; turns a pick between two windows of one project into a question.
function toPlan(answer, cs, projects) {
  const raw = answer && Array.isArray(answer.items) ? answer.items : [];
  const byKey = new Map(cs.map((c) => [c.key.toLowerCase(), c]));
  const keyOf = (v) => { const m = /\bS(\d{1,3})\b/i.exec(String(v || '')); return m ? byKey.get('s' + m[1]) : null; };   // "S4", "S4 plumetail", "S4 · folder …"
  const proj = (name) => (projects || []).find((p) => String(p.name).toLowerCase() === String(name || '').trim().toLowerCase()) || null;
  const pub = (c) => ({ sessionId: c.sessionId, name: c.name, project: c.project, title: c.title || '' });
  const items = [];
  raw.forEach((it, i) => {
    const text = String(it && it.text || '').trim();
    if (!text) return;
    const tgt = String(it.target || '').trim();
    const item = { id: 'i' + (i + 1), text, why: clip(it.why || '', 120), target: null, choices: [] };
    const c = /^new:/i.test(tgt) ? null : keyOf(tgt);
    if (c) {
      const twins = cs.filter((x) => x.project === c.project);
      if (twins.length > 1) {                      // two windows on one project: ask, the model's pick first
        item.choices = [c, ...twins.filter((x) => x !== c)].map(pub);
        item.why = item.why || `${twins.length} ${c.project} windows are open`;
      } else item.target = { kind: 'session', ...pub(c) };
    } else if (/^new:/i.test(tgt)) {
      const p = proj(tgt.slice(4));
      if (p) item.target = { kind: 'new', project: p.name, cwd: p.cwd };
    }
    if (!item.target && !item.choices.length) {
      item.choices = [...new Set((Array.isArray(it.choices) ? it.choices : []).map(keyOf).filter(Boolean))].map(pub);
    }
    items.push(item);
  });
  return items;
}

// ── the model call: your Claude plan through the CLI, no tools, no settings ──
// No hooks fire (no setting sources), nothing is saved as a session, and it
// runs in the temp folder so no CLAUDE.md rides along.
function callModel(prompt, opts = {}) {
  return new Promise((resolve) => {
    const args = ['-p', '--model', opts.model || 'haiku', '--tools', '', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config',
      '--system-prompt', SYSTEM, '--output-format', 'json', '--json-schema', JSON.stringify(SCHEMA)];
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^CLAUDE_?CODE/i.test(k)) delete env[k];
    let child;
    try { child = spawn(opts.cli || 'claude', args, { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { return resolve({ error: 'could not start claude: ' + e.message }); }
    let out = '', err = '', done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} finish({ error: 'the model took too long (over ' + Math.round((opts.timeoutMs || 90000) / 1000) + ' s)' }); }, opts.timeoutMs || 60000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    child.on('error', (e) => finish({ error: 'claude error: ' + e.message }));
    child.on('close', (code) => {
      let j = null; try { j = JSON.parse(out); } catch (_) {}
      if (!j) return finish({ error: clip(err || out || ('exit ' + code), 300) || 'no answer from claude' });
      if (j.is_error) return finish({ error: clip(j.result || j.subtype || 'the model returned an error', 300) });
      let s = j.structured_output;
      if (!s) { try { s = JSON.parse(j.result); } catch (_) {} }
      if (!s) return finish({ error: 'the model did not return a plan' });
      finish({ answer: s, costUSD: j.total_cost_usd || 0, modelMs: j.duration_ms || 0, apiMs: j.duration_api_ms || 0, turns: j.num_turns || 0 });
    });
    child.stdin.end(prompt);
  });
}

// The whole job: message + floor rows + known projects -> plan.
async function route(text, ctx = {}) {
  const t0 = Date.now();
  const msg = String(text || '').trim();
  if (!msg) return { error: 'Type or say what you want done first.' };
  if (msg.length > 4000) return { error: 'That message is too long (over 4,000 characters).' };
  const cs = cards(ctx.rows || [], { recent: ctx.recent, title: ctx.title, about: ctx.about });
  const projects = ctx.projects || [];
  if (!cs.length && !projects.length) return { error: 'No open sessions and no known projects.' };
  const call = ctx.call || callModel;
  const r = await call(buildPrompt(msg, cs, projects), { cli: ctx.cli, model: ctx.model, timeoutMs: ctx.timeoutMs });
  if (r.error) return { error: r.error };
  const items = toPlan(r.answer, cs, projects);
  if (!items.length) return { error: 'Gander could not tell what that was for. Name the project, or pick a window.' };
  return {
    ok: true, ms: Date.now() - t0, modelMs: r.modelMs || 0, apiMs: r.apiMs || 0, turns: r.turns || 0, model: ctx.model || 'haiku', items,
    sessions: cs.map((c) => ({ n: c.n, sessionId: c.sessionId, name: c.name, project: c.project, title: c.title, state: c.state, idleFor: c.idleFor })),
    projects,
  };
}

// Short read-back of a plan for Telegram and voice.
function planText(items, opts = {}) {
  const esc = opts.html ? (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : (s) => String(s);
  const b = (s) => (opts.html ? `<b>${esc(s)}</b>` : esc(s));
  return items.map((it) => {
    const where = it.target ? (it.target.kind === 'new' ? `new session in ${b(it.target.project)}` : b(it.target.name)) : '❓ which window?';
    return `${where} ← ${esc(clip(it.text, 160))}`;
  }).join('\n');
}

module.exports = { route, toPlan, buildPrompt, cards, aboutFolder, recentMessages, lineText, findTranscript, callModel, planText, SYSTEM, SCHEMA };
