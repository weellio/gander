'use strict';
// The day's building log: what the Tower view and its time-lapse are drawn from.
//
// Every agent the bridge sees becomes a ROOM for that calendar day: when it was
// born, who its parent is, and the moments its state changed. Nothing else is
// kept. No prompts, no commands, no file names: only a state word per change and,
// for calls that leave the machine, a one-letter kind ("w" web, "m" MCP tool,
// "n" network shell). That is what makes a time-lapse safe to post.
//
//   const log = createLog(file)
//   log.note(agent, now, line)   an agent was created or changed (call after upsert)
//   log.end(id, now)             its tile left the floor
//   log.get(day)                 { day, rooms: [...], events: [...] } for "YYYY-MM-DD"
//   log.list()                   [{ day, rooms, sessions }] newest first
//   log.backfill(day, replay)    add a session rebuilt from its transcript (see fromReplay)
//
// Times inside a room are seconds since the room was born, one decimal.
const fs = require('fs');

const KEEP_DAYS = 21;
const MAX_STEPS = 400;      // state changes kept per room; older ones are thinned, never the newest
const MAX_SIGNALS = 160;    // outside calls kept per room
const MAX_EVENTS = 400;     // ships + incidents kept per day

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// What kind of outside call a log line is, if any. The line itself is never stored.
function signalKind(line) {
  const s = String(line || '');
  if (/^(WebFetch|WebSearch)\b/i.test(s)) return 'w';
  if (/^mcp__/i.test(s)) return 'm';
  if (/^(Bash|PowerShell)\s/i.test(s) && /(?:^|[\s;&|(])(curl|wget|gh|git\s+(push|pull|fetch|clone)|npm\s+(i|install|ci|publish)|pip3?\s+install|npx)\s/i.test(s.replace(/^\S+/, '') + ' ')) return 'n';
  return '';
}
// A short name for an outside call: the tool, or the command word. Never the address, never the arguments.
//   WebFetch https://…            -> "WebFetch"
//   mcp__github__list_issues      -> "github: list_issues"
//   Bash cd repo && git push …    -> "git push"
function signalName(line) {
  const s = String(line || '');
  let m = /^(WebFetch|WebSearch)\b/i.exec(s);
  if (m) return /fetch/i.test(m[1]) ? 'WebFetch' : 'WebSearch';
  m = /^mcp__([A-Za-z0-9_-]+?)__([A-Za-z0-9_-]+)/.exec(s);
  if (m) return (m[1].replace(/^claude_ai_/i, '') + ': ' + m[2]).slice(0, 48);
  if (/^mcp__/i.test(s)) return s.split(/\s/)[0].slice(5, 53);
  m = /(?:^|[\s;&|(])(curl|wget|gh|git\s+(?:push|pull|fetch|clone)|npm\s+(?:i|install|ci|publish)|pip3?\s+install|npx)\s/i.exec(s.replace(/^\S+/, '') + ' ');
  return m ? m[1].replace(/\s+/g, ' ').toLowerCase() : '';
}
function isShip(line) { return /^(Bash|PowerShell)\s(?:[\s\S]*[\s;&|(])?git\s+push\b/i.test(String(line || '')); }

// The same two questions asked of a whole tool call. The log line is cut to about 40
// characters, so `cd repo && git push` would be missed there; the hook event still has
// the full command. Only the answer is kept ({ k, ship, n: a short name }), never the command.
function signalOf(tool, input) {
  const cmd = input && typeof input.command === 'string' ? input.command : '';
  const line = String(tool || '') + (cmd ? ' ' + cmd.slice(0, 4000) : '');
  const k = signalKind(line), ship = isShip(line);
  return k || ship ? { k: k || 'n', ship, n: signalName(line) } : null;
}

// The bridge files every tool under coding, reading or testing. The Tower tells two
// more apart, from the tool named at the start of the log line: a shell command is
// "running" (a goose on the lever) and a search is "searching" (a goose with a spyglass).
function refineState(state, line) {
  if (state !== 'coding' && state !== 'reading' && state !== 'testing') return state;
  const s = String(line || '');
  if (/^Bash\b/i.test(s)) return /\b(test|pytest|jest|vitest|mocha|playwright|cargo test|go test)\b/i.test(s) ? 'testing' : 'running';
  if (/^(Grep|Glob|WebSearch|WebFetch|ToolSearch)\b/i.test(s) || /^mcp__\S*(search|query|find|list)/i.test(s)) return 'searching';
  return state;
}

function thin(steps) {
  // keep the newest half untouched; drop every other step from the older half
  const half = Math.floor(steps.length / 2);
  const old = steps.slice(0, half).filter((_, i) => i % 2 === 0);
  return old.concat(steps.slice(half));
}

function createLog(file, opts = {}) {
  const keepDays = opts.keepDays || KEEP_DAYS;
  let data = { days: {} };
  if (file) {
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && j.days && typeof j.days === 'object') data = j; } catch (_) {}
    // a room without a numeric birth time cannot be placed or ordered: drop it (a transcript rebuild will redo it)
    for (const d of Object.values(data.days)) {
      if (!d || typeof d.rooms !== 'object' || !d.rooms) { continue; }
      if (!Array.isArray(d.events)) d.events = [];
      for (const [id, r] of Object.entries(d.rooms)) if (!r || typeof r.bornAt !== 'number' || !Array.isArray(r.s)) delete d.rooms[id];
    }
  }
  let timer = null;
  function save() {
    if (!file) return;
    clearTimeout(timer);
    timer = setTimeout(() => { try { fs.writeFileSync(file, JSON.stringify(data)); } catch (_) {} }, opts.saveMs === undefined ? 4000 : opts.saveMs);
    if (timer.unref) timer.unref();
  }
  function flush() { clearTimeout(timer); if (file) { try { fs.writeFileSync(file, JSON.stringify(data)); } catch (_) {} } }

  function dayOf(key, make) {
    let d = data.days[key];
    if (!d && make) {
      d = data.days[key] = { rooms: {}, events: [] };
      const keys = Object.keys(data.days).sort();
      while (keys.length > keepDays) delete data.days[keys.shift()];
    }
    return d;
  }

  function note(a, now, line, sig) {
    if (!a || !a.id || a.remote) return null;
    now = now || Date.now();
    const d = dayOf(dayKey(now), true);
    let r = d.rooms[a.id];
    if (!r) {
      // a tile restored from the registry was born before this bridge started: keep its real birth time
      const born = a.createdAt && a.createdAt < now && dayKey(a.createdAt) === dayKey(now) ? a.createdAt : now;
      r = d.rooms[a.id] = { id: String(a.id), bornAt: born, s: [], g: [], tools: 0 };
    }
    if (a.parentId) r.parentId = String(a.parentId);
    if (a.root) r.root = true;
    if (a.name) r.name = String(a.name).slice(0, 60);
    if (a.role || (a.sub && a.sub.agentType)) r.role = String(a.role || a.sub.agentType).slice(0, 40);
    if (a.project) r.project = String(a.project).slice(0, 60);
    if (a.sessionId) r.sessionId = String(a.sessionId);
    const t = Math.round((now - r.bornAt) / 100) / 10;
    const state = refineState(a.state || 'idle', line);
    const last = r.s[r.s.length - 1];
    if (!last || last[1] !== state) {
      r.s.push([t, state]);
      if (r.s.length > MAX_STEPS) r.s = thin(r.s);
      if (state === 'error') event('incident', now, r.id);
    }
    if (line) {
      r.tools = (r.tools || 0) + 1;
      const k = (sig && sig.k) || signalKind(line);
      if (k && r.g.length < MAX_SIGNALS) { const n = (sig && sig.n) || signalName(line); r.g.push(n ? [t, k, n] : [t, k]); }
      if ((sig && sig.ship) || isShip(line)) event('ship', now, r.id);
    }
    r.lastAt = now;
    delete r.endAt;
    save();
    return r;
  }

  function event(kind, now, id) {
    const d = dayOf(dayKey(now), true);
    const prev = d.events[d.events.length - 1];
    if (prev && prev[1] === kind && prev[2] === id && now - prev[0] < 30000) return;   // one per burst
    if (d.events.length < MAX_EVENTS) d.events.push([now, kind, id]);
  }

  function end(id, now) {
    now = now || Date.now();
    id = String(id);
    // the room may have been born yesterday (a session that crossed midnight keeps both)
    for (const key of [dayKey(now), dayKey(now - 86400000)]) {
      const d = dayOf(key, false);
      const r = d && d.rooms[id];
      if (r && !r.endAt) { r.endAt = now; save(); }
    }
  }

  function get(key) {
    key = key || dayKey(Date.now());
    const d = dayOf(key, false);
    const rooms = d ? Object.values(d.rooms).sort((a, b) => a.bornAt - b.bornAt) : [];
    return { day: key, rooms, events: d ? d.events.slice() : [] };
  }

  function list() {
    return Object.keys(data.days).sort().reverse().map((k) => {
      const rooms = Object.values(data.days[k].rooms);
      return { day: k, rooms: rooms.length, sessions: rooms.filter((r) => r.root).length };
    });
  }

  function has(key, id) { const d = dayOf(key, false); return !!(d && d.rooms[String(id)]); }
  // Would a transcript rebuild add anything for this room? Not when it is already
  // a rebuild, or a live room that has had its earlier hours merged in.
  function needs(key, id) { const d = dayOf(key, false); const r = d && d.rooms[String(id)]; return !r || (!r.est && !r.merged); }

  // Add rooms rebuilt from a transcript (fromReplay). A room the bridge saw live
  // is the true record and is never replaced; when the transcript shows the
  // session was already working earlier that day, those earlier steps are put in
  // front of the live ones. Estimated sub-agents are only added for the stretch
  // before the bridge was watching (after that the live rooms exist).
  function backfill(key, rooms) {
    const d = dayOf(key, true);
    let n = 0;
    const liveFrom = {};
    for (const r of rooms || []) {
      if (!r || !r.id) continue;
      const cur = d.rooms[r.id];
      if (!cur) {
        const lf = r.parentId && liveFrom[r.parentId];
        if (lf && r.bornAt >= lf) continue;
        d.rooms[r.id] = r; n++;
        continue;
      }
      if (cur.est || cur.merged) continue;
      liveFrom[r.id] = cur.bornAt;
      cur.merged = true;
      const shift = (cur.bornAt - r.bornAt) / 1000;
      if (shift > 60) {
        const mv = (x) => [Math.round((x[0] + shift) * 10) / 10, x[1]];
        cur.s = r.s.filter((x) => x[0] < shift).concat(cur.s.map(mv));
        cur.g = r.g.filter((x) => x[0] < shift).concat(cur.g.map(mv));
        if (cur.s.length > MAX_STEPS) cur.s = thin(cur.s);
        cur.bornAt = r.bornAt;
      }
      n++;
    }
    if (n) save();
    return n;
  }

  return { note, end, get, list, has, needs, backfill, flush, event };
}

// A session's transcript replay (replay.build) -> rooms for one day. Sub-agents
// are estimated: the transcript timeline marks when one was launched, not when it
// came back, so each gets the stretch until the session's next move (1 to 10 min).
// Rooms made here carry est: true.
function fromReplay(rp, key) {
  if (!rp || !rp.ok || !Array.isArray(rp.events) || !rp.sessionId) return [];
  // replay.build stamps events with the transcript's ISO strings; everything here is epoch ms
  const evs = rp.events.map((e) => (e ? { ...e, at: typeof e.ts === 'number' ? e.ts : Date.parse(e.ts) } : e))
    .filter((e) => e && Number.isFinite(e.at) && dayKey(e.at) === key);
  if (!evs.length) return [];
  const rootId = 'sess:' + rp.sessionId;
  const bornAt = evs[0].at;
  const root = { id: rootId, root: true, name: rp.project || 'session', project: rp.project || '', sessionId: rp.sessionId, bornAt, s: [], g: [], tools: 0, est: true };
  const rooms = [root];
  let kid = 0;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    const t = Math.round((e.at - bornAt) / 100) / 10;
    const state = e.kind === 'done' ? 'idle' : refineState(e.state || 'thinking', e.kind === 'tool' ? e.label : '');
    const last = root.s[root.s.length - 1];
    if (!last || last[1] !== state) root.s.push([t, state]);
    if (e.kind === 'tool') {
      root.tools++;
      const k = signalKind(e.label);
      if (k && root.g.length < MAX_SIGNALS) { const n = signalName(e.label); root.g.push(n ? [t, k, n] : [t, k]); }
      if (state === 'spawning') {
        const next = evs.slice(i + 1).find((x) => x.state !== 'spawning');
        const span = Math.max(60000, Math.min(600000, next ? next.at - e.at : 180000));
        const label = String(e.label || '').replace(/^(Task|Agent)\s*:?\s*/i, '').slice(0, 40);
        rooms.push({
          id: `${rootId}:kid${kid++}`, parentId: rootId, name: label || 'sub-agent', project: rp.project || '', sessionId: rp.sessionId,
          bornAt: e.at, endAt: e.at + span, s: [[0, 'thinking'], [Math.round(span / 300) / 10, 'coding'], [Math.round(span / 100) / 10, 'done']], g: [], tools: 0, est: true,
        });
      }
    }
  }
  if (root.s.length > MAX_STEPS) root.s = thin(thin(root.s));
  const lastTs = evs[evs.length - 1].at;
  root.lastAt = lastTs;
  if (Date.now() - lastTs > 30 * 60000) { root.endAt = lastTs; root.s.push([Math.round((lastTs - bornAt) / 100) / 10 + 1, 'idle']); }
  return rooms;
}

module.exports = { createLog, fromReplay, dayKey, signalKind, signalName, signalOf, isShip, refineState, MAX_STEPS };
