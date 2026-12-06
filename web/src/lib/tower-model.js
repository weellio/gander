// The Tower view's logic, with no drawing in it: which room goes where, what a
// room was doing at a given moment, how a whole day folds into a 15-second clip,
// what the sky looks like at an hour, which room the camera should cut to.
// Pure functions over the bridge's day log (bridge/daylog.js), so node --test can
// run them (test/tower-model.test.js).
//
// World units: x grows right, y grows DOWN, the ground is y = 0, so every room
// has a negative y. A room cell is U.w x U.h; a session's hall is two cells wide.

export const U = { w: 300, h: 200, hallW: 600, stilt: 150, gap: 170, annexGap: 46, roofH: 120, smallRoofH: 96, maxFloors: 8 };

export const ROOM_KINDS = ['workshop', 'library', 'lab', 'boiler', 'radio', 'drafting', 'clockworks', 'greenhouse'];
export const HALL_KINDS = ['control', 'common'];
export const WORKING = new Set(['thinking', 'coding', 'running', 'reading', 'testing', 'spawning', 'searching']);

export function hash(str) {
  let h = 2166136261;
  const s = String(str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Which room a sub-agent gets: its job picks the room when the job is clear from
// its type or name, otherwise its id does (stable, so a room never changes).
export function kindFor(room) {
  if (isBase(room)) return HALL_KINDS[hash(room.id) % HALL_KINDS.length];
  const r = `${room.role || ''} ${room.name || ''}`.toLowerCase();
  const pick = (a, b) => (hash(room.id) % 2 ? a : b);
  if (/explor|research|search|docs?\b|guide|digest|read/.test(r)) return pick('library', 'radio');
  if (/test|qa\b|verif|audit|secur|review/.test(r)) return pick('lab', 'clockworks');
  if (/plan|architect|design/.test(r)) return 'drafting';
  if (/build|deploy|ops\b|infra|release|ship/.test(r)) return 'boiler';
  return ROOM_KINDS[hash(room.id) % ROOM_KINDS.length];
}

function isBase(room) { return !!room.root || !room.parentId; }

// Group rooms by session: a root and everything spawned under it. A sub-agent
// whose session is not in the set still gets a group: the highest ancestor we do
// have becomes its base.
export function groupByRoot(rooms) {
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const groups = new Map();
  for (const r of rooms) {
    let p = r, guard = 0;
    while (p.parentId && byId.has(p.parentId) && !p.root && guard++ < 32) p = byId.get(p.parentId);
    if (!groups.has(p.id)) groups.set(p.id, { root: p, kids: [] });
    if (p !== r) groups.get(p.id).kids.push(r);
  }
  const out = [...groups.values()];
  for (const g of out) g.kids.sort((a, b) => (a.bornAt || 0) - (b.bornAt || 0) || (a.id < b.id ? -1 : 1));
  out.sort((a, b) => (a.root.bornAt || 0) - (b.root.bornAt || 0) || (a.root.id < b.root.id ? -1 : 1));
  return out;
}

// Every room's fixed place. A PROJECT is a tower: each of its sessions adds a hall
// (two cells wide), each sub-agent a room, two to a row. Rows go on in the order
// things were born, bottom to top, so a tower only ever grows upward and a room
// never moves once placed (a time-lapse shows the same rooms in the same spots).
// Sub-agent rows are nudged sideways so the pile looks hand-built. Past
// U.maxFloors + 1 rows the tower continues in a second stack beside the first.
//
// Before that, a tall tower folds like a Roman numeral. Floors whose work is all over are the ones: five of
// them become one V storey, ten an X, fifty an L, a hundred a C. Only as many are folded as it takes to get
// the tower back into one stack, oldest first, so the newest work keeps its own rooms. Folded storeys sit at
// the bottom, biggest first. A folded room keeps a cell (the storey's), marked `fold`. tower.rank says what
// the tower has become: 0 a tower, 1 a mansion (it holds an X), 2 an estate (an L or a C).
export const FOLDS = [['C', 100], ['L', 50], ['X', 10], ['V', 5]];
export function romanBlocks(n) {
  const out = [];
  for (const [sym, v] of FOLDS) while (n >= v) { out.push({ sym, rows: v }); n -= v; }
  return out;
}
export function layoutTowers(rooms, opts = {}) {
  const cells = new Map();
  const towers = [];
  const byProject = new Map();
  for (const g of groupByRoot(rooms)) {
    const key = g.root.project || g.root.id;
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push(g);
  }
  const perStack = U.maxFloors + 1;
  let x = 0;
  for (const groups of byProject.values()) {
    const first = groups[0].root;
    const tower = { id: first.id, project: first.project || '', name: first.name || '', x, w: U.hallW, stacks: [], ids: [], sessions: groups.length, blocks: [], folded: 0, rank: 0 };
    // everything in this project, in birth order, each tagged with its session's hall
    const all = [];
    for (const g of groups) { all.push({ r: g.root, home: g.root.id, hall: true }); for (const k of g.kids) all.push({ r: k, home: g.root.id, hall: false }); }
    all.sort((a, b) => (a.r.bornAt || 0) - (b.r.bornAt || 0) || (a.hall ? -1 : 1) || (a.r.id < b.r.id ? -1 : 1));
    const open = new Map();   // session -> its row that still has one free cell
    const rowList = [];       // row -> [{ it, col }]
    for (const it of all) {
      let row, col;
      const half = !it.hall && open.get(it.home);
      if (half) { row = half.row; col = 1 - half.col; open.delete(it.home); }
      else {
        row = rowList.length; rowList.push([]);
        col = it.hall ? 0 : hash(it.r.id) % 2;
        if (!it.hall) open.set(it.home, { row, col });
      }
      rowList[row].push({ it, col });
    }
    // the fold: the fewest fives of finished floors that bring the tower back into one stack
    const done = [];
    if (opts.fold !== false) rowList.forEach((row, i) => { if (row.every((e) => e.it.r.ended)) done.push(i); });
    let take = 0;
    if (rowList.length > perStack) {
      const most = Math.floor(done.length / 5) * 5;
      for (take = 5; take <= most; take += 5) if (romanBlocks(take).length + rowList.length - take <= perStack) break;
      if (take > most) take = most;
    }
    const gone = new Set(done.slice(0, take));
    // what stands in the stack, bottom to top: the folded storeys, then the floors still kept as rooms
    const units = [];
    { let k = 0; const ids = done.slice(0, take);
      for (const blk of romanBlocks(take)) { units.push({ block: blk, rows: ids.slice(k, k + blk.rows) }); k += blk.rows; } }
    rowList.forEach((row, i) => { if (!gone.has(i)) units.push({ row, i }); });
    const stackOf = (u) => {
      const k = Math.floor(u / perStack);
      while (tower.stacks.length <= k) {
        const n = tower.stacks.length;
        tower.stacks.push({ stack: n, x: x + n * (U.hallW + U.annexGap), base: -U.stilt - (n ? 26 + 30 * (n % 2) : 0), ids: [] });
      }
      return tower.stacks[k];
    };
    units.forEach((u, n) => {
      const st = stackOf(n), local = n % perStack, y = st.base - U.h * (local + 1);
      if (u.block) {
        const ids = [];
        for (const i of u.rows) for (const e of rowList[i]) {
          ids.push(e.it.r.id);
          cells.set(e.it.r.id, { id: e.it.r.id, tower: tower.id, home: e.it.home, stack: st.stack, floor: local, col: 0, hall: true, fold: u.block.sym, x: st.x, y, w: U.hallW, h: U.h, kind: kindFor(e.it.r) });
          st.ids.push(e.it.r.id);
        }
        tower.blocks.push({ sym: u.block.sym, rows: u.block.rows, ids, stack: st.stack, floor: local, x: st.x, y, w: U.hallW, h: U.h });
        return;
      }
      for (const { it, col } of u.row) {
        const jx = it.hall ? 0 : (hash(tower.id + ':' + u.i) % 37) - 18;
        cells.set(it.r.id, {
          id: it.r.id, tower: tower.id, home: it.home, stack: st.stack, floor: local, col, hall: it.hall,
          x: st.x + (it.hall ? 0 : col * U.w + jx), y, w: it.hall ? U.hallW : U.w, h: U.h, kind: kindFor(it.r),
        });
        st.ids.push(it.r.id);
      }
    });
    for (const it of all) tower.ids.push(it.r.id);
    tower.folded = take;
    tower.rank = tower.blocks.some((b) => b.sym === 'C' || b.sym === 'L') ? 2 : tower.blocks.some((b) => b.sym === 'X') ? 1 : 0;
    tower.w = U.hallW + (tower.stacks.length - 1) * (U.hallW + U.annexGap);
    towers.push(tower);
    x += tower.w + U.gap;
  }
  return { towers, cells, width: Math.max(0, x - U.gap) };
}

// Roofs and stilts for the rooms that are visible right now. Each column of each
// stack is capped at its own highest visible room (a hall fills both columns);
// when both columns end on the same row they share one wide roof.
export function skyline(layout, visible) {
  const roofs = [], stilts = [];
  const vis = visible instanceof Set ? visible : new Set(visible);
  for (const t of layout.towers) {
    for (const st of t.stacks) {
      const top = [null, null];
      for (const id of st.ids) {
        if (!vis.has(id)) continue;
        const c = layout.cells.get(id);
        for (const col of c.hall ? [0, 1] : [c.col]) {
          if (!top[col] || c.floor > top[col].floor) top[col] = { floor: c.floor, x: c.hall ? c.x + col * U.w : c.x, y: c.y };
        }
      }
      if (!top[0] && !top[1]) continue;
      stilts.push({ x: st.x, y: st.base, w: U.hallW, h: -st.base, tower: t.id, annex: st.stack > 0 });
      if (top[0] && top[1] && top[0].floor === top[1].floor) {
        roofs.push({ x: Math.min(top[0].x, top[1].x), y: top[0].y, w: U.w * 2, wide: true, variant: hash(t.id + ':r' + st.stack + ':' + top[0].floor) % 3, tower: t.id });
      } else {
        for (const c of top) if (c) roofs.push({ x: c.x, y: c.y, w: U.w, wide: false, variant: hash(t.id + ':s' + st.stack + ':' + c.floor + ':' + c.x) % 3, tower: t.id });
      }
    }
  }
  return { roofs, stilts };
}

// ── time ─────────────────────────────────────────────────────────────────────

// The state a room was in at wall-clock `at` (ms). Before its first recorded
// step it is "thinking" (a sub-agent starts working the moment it exists).
export function stateAt(room, at) {
  const t = (at - room.bornAt) / 1000;
  const s = room.s || [];
  let lo = 0, hi = s.length - 1, hit = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= t) { hit = m; lo = m + 1; } else hi = m - 1; }
  if (hit < 0) return { state: isBase(room) ? 'idle' : 'thinking', since: room.bornAt };
  return { state: s[hit][1], since: room.bornAt + s[hit][0] * 1000 };
}

// The rooms standing at wall-clock `at`, each with its state then.
export function snapshotAt(day, at) {
  const out = [];
  for (const r of day.rooms || []) {
    if (r.bornAt > at) continue;
    const st = stateAt(r, at);
    const ended = !!(r.endAt && r.endAt <= at);
    out.push({ ...r, state: ended ? (isBase(r) ? 'idle' : 'done') : st.state, since: st.since, ended, age: at - r.bornAt });
  }
  return out;
}

// The live picture: today's log, with what the bridge says each agent is doing
// this second laid over it. A logged room with no live agent has left the floor.
export function liveRooms(day, agents, now) {
  const live = new Map((agents || []).map((a) => [String(a.id), a]));
  const seen = new Set();
  const out = [];
  for (const r of (day && day.rooms) || []) {
    if (r.bornAt > now) continue;
    const a = live.get(r.id);
    seen.add(r.id);
    if (a) out.push(fromAgent(a, r, now));
    else { const st = stateAt(r, r.endAt || r.lastAt || now); out.push({ ...r, state: isBase(r) ? 'idle' : 'done', since: st.since, ended: true, age: now - r.bornAt }); }
  }
  for (const a of agents || []) if (!seen.has(String(a.id))) out.push(fromAgent(a, null, now));
  return out;
}
function fromAgent(a, r, now) {
  const bornAt = (r && r.bornAt) || a.createdAt || now;
  return {
    id: String(a.id), parentId: a.parentId ? String(a.parentId) : (r && r.parentId), root: !!a.root || !!(r && r.root),
    name: a.name || (r && r.name) || '', role: a.role || (a.sub && a.sub.agentType) || (r && r.role) || '', project: a.project || (r && r.project) || '',
    sessionId: a.sessionId || (r && r.sessionId), bornAt, sig: a.sig || null, s: (r && r.s) || [], g: (r && r.g) || [], tools: (r && r.tools) || 0,
    state: refineState(a.state || 'idle', a.logLines && a.logLines[0]), since: a.updatedAt || now, ended: !!a.closed, live: true, age: now - bornAt,
    line: (a.logLines && a.logLines[0]) || '', ctxPct: a.ctxPct, stalled: !!a.stalled, retiring: !!a.retiring,
    needsYou: a.state === 'awaiting' || !!a.perm, awaitMsg: a.awaitMsg || (a.perm && a.perm.tool) || '', title: a.title || '', machine: a.machine || '',
  };
}

// A day folded for a time-lapse. Quiet stretches (nobody changing state) are cut
// down to maxGapMs each, so 8 hours with a lunch break is all action. toWall(f)
// maps clip progress 0..1 to a wall-clock moment; toFrac is the inverse.
export function makeWarp(day, opts = {}) {
  const maxGap = opts.maxGapMs || 40000;
  let ts = [];
  for (const r of day.rooms || []) {
    ts.push(r.bornAt);
    for (const s of r.s || []) ts.push(r.bornAt + s[0] * 1000);
    if (r.endAt) ts.push(r.endAt);
  }
  ts = ts.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  if (!ts.length) { const n = Date.now(); return { start: n, end: n, total: 0, toWall: () => n, toFrac: () => 0 }; }
  const wall = [ts[0]], story = [0];
  for (let i = 1; i < ts.length; i++) {
    const gap = ts[i] - wall[wall.length - 1];
    if (gap <= 0) continue;
    wall.push(ts[i]); story.push(story[story.length - 1] + Math.min(gap, maxGap));
  }
  const tail = opts.tailMs === undefined ? 4000 : opts.tailMs;
  const total = story[story.length - 1] + tail;
  const start = wall[0], end = wall[wall.length - 1] + tail;
  function toWall(f) {
    const st = Math.max(0, Math.min(1, f)) * total;
    let lo = 0, hi = story.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (story[m] <= st) lo = m; else hi = m - 1; }
    return Math.min(end, wall[lo] + (st - story[lo]));
  }
  function toFrac(w) {
    if (w <= start) return 0; if (w >= end) return 1;
    let lo = 0, hi = wall.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (wall[m] <= w) lo = m; else hi = m - 1; }
    const cap = lo + 1 < story.length ? story[lo + 1] - story[lo] : tail;
    return total ? (story[lo] + Math.min(w - wall[lo], cap)) / total : 0;
  }
  return { start, end, total, toWall, toFrac };
}

// The numbers on the end card and the poster.
export function dayStats(day) {
  const rooms = day.rooms || [];
  const roots = rooms.filter(isBase), subs = rooms.filter((r) => !isBase(r));
  let tools = 0, activeMs = 0, first = Infinity, last = 0;
  const byProject = new Map();
  for (const r of rooms) {
    tools += r.tools || 0;
    first = Math.min(first, r.bornAt);
    const s = r.s || [];
    const endT = ((r.endAt || r.lastAt || r.bornAt) - r.bornAt) / 1000;
    last = Math.max(last, r.endAt || r.lastAt || r.bornAt);
    let ms = 0;
    for (let i = 0; i < s.length; i++) {
      if (!WORKING.has(s[i][1])) continue;
      const until = i + 1 < s.length ? s[i + 1][0] : Math.max(s[i][0], endT);
      ms += Math.max(0, Math.min(until - s[i][0], 1800)) * 1000;   // a step with no follow-up counts for at most 30 min
    }
    activeMs += ms;
    const p = r.project || 'unknown';
    byProject.set(p, (byProject.get(p) || 0) + ms + 1);
  }
  const ev = day.events || [];
  // most rooms standing at once
  const marks = [];
  for (const r of rooms) { marks.push([r.bornAt, 1]); marks.push([r.endAt || r.lastAt || r.bornAt, -1]); }
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, peak = 0;
  for (const m of marks) { cur += m[1]; peak = Math.max(peak, cur); }
  const top = [...byProject.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    sessions: roots.length, agents: subs.length, rooms: rooms.length, tools, activeMs,
    ships: ev.filter((e) => e[1] === 'ship').length, incidents: ev.filter((e) => e[1] === 'incident').length,
    projects: byProject.size, topProject: top ? top[0] : '', peak,
    firstAt: Number.isFinite(first) ? first : 0, lastAt: last,
    tallest: Math.max(0, ...groupByRoot(rooms).map((g) => g.kids.length)),
  };
}

// ── signals: calls that leave the machine ────────────────────────────────────
export const SIGNALS = {
  w: { label: 'Web', color: '#38bdf8' },
  m: { label: 'Tools', color: '#c084fc' },
  n: { label: 'Network', color: '#fbbf24' },
};
// Who called outside, for one kind ('w' web, 'm' tools, 'n' network): a total, the last
// moment, one row per room, busiest first, and what was called by name (the tool, or the command word).
// The log holds no addresses and no arguments.
export function signalSummary(rooms, kind) {
  const by = [], all = new Map();
  let total = 0, last = 0;
  const ranked = (m) => [...m].map(([name, count]) => ({ name, count })).sort((x, y) => y.count - x.count || (x.name < y.name ? -1 : 1));
  for (const r of rooms || []) {
    let n = 0, at = 0;
    const names = new Map();
    for (const g of r.g || []) if (g[1] === kind) {
      n++; at = Math.max(at, r.bornAt + g[0] * 1000);
      if (g[2]) { names.set(g[2], (names.get(g[2]) || 0) + 1); all.set(g[2], (all.get(g[2]) || 0) + 1); }
    }
    if (!n) continue;
    total += n; last = Math.max(last, at);
    by.push({ id: r.id, count: n, last: at, names: ranked(names) });
  }
  by.sort((a, b) => b.count - a.count || b.last - a.last);
  return { kind, total, last, by, names: ranked(all) };
}
export function signalKind(line) {
  const s = String(line || '');
  if (/^(WebFetch|WebSearch)\b/i.test(s)) return 'w';
  if (/^mcp__/i.test(s)) return 'm';
  if (/^(Bash|PowerShell)\s/i.test(s) && /(?:^|[\s;&|(])(curl|wget|gh|git\s+(push|pull|fetch|clone)|npm\s+(i|install|ci|publish)|pip3?\s+install|npx)\s/i.test(s.replace(/^\S+/, '') + ' ')) return 'n';
  return '';
}
export function isShip(line) { return /^(Bash|PowerShell)\s(?:[\s\S]*[\s;&|(])?git\s+push\b/i.test(String(line || '')); }

// The bridge files every tool under coding, reading or testing. The Tower tells two
// more apart, from the tool named at the start of the log line: a shell command is
// "running" (a goose on the lever) and a search is "searching" (a goose with a spyglass).
export function refineState(state, line) {
  if (state !== 'coding' && state !== 'reading' && state !== 'testing') return state;
  const s = String(line || '');
  if (/^Bash\b/i.test(s)) return /\b(test|pytest|jest|vitest|mocha|playwright|cargo test|go test)\b/i.test(s) ? 'testing' : 'running';
  if (/^(Grep|Glob|WebSearch|WebFetch|ToolSearch)\b/i.test(s) || /^mcp__\S*(search|query|find|list)/i.test(s)) return 'searching';
  return state;
}

// ── director: where the camera should look ───────────────────────────────────
// Higher is more worth watching. Needs-you beats everything; then a fresh error,
// a room that just appeared, a room that just changed what it is doing.
export function hotScore(room, now) {
  if (room.ended && !room.needsYou) return 0;
  let s = 0;
  const since = now - (room.since || 0), age = room.age === undefined ? now - (room.bornAt || 0) : room.age;
  if (room.needsYou || room.state === 'awaiting') s = 100;
  else if (room.state === 'error') s = 90;
  else if (WORKING.has(room.state)) s = 30;
  else if (room.state === 'done' && since < 8000) s = 45;
  if (age < 12000) s += 40;
  if (since < 6000 && s) s += 15;
  if (room.root && s) s += 3;
  return s;
}
// Pick the next room to show, skipping the ones shown most recently unless
// something urgent (score >= 90) is going on.
export function directorPick(rooms, now, recent = []) {
  let best = null, bestScore = 0;
  for (const r of rooms) {
    let sc = hotScore(r, now);
    if (!sc) continue;
    const i = recent.indexOf(r.id);
    if (i >= 0 && sc < 90) sc = Math.max(1, sc - (60 - i * 10));   // just shown: look elsewhere, unless it is all there is
    if (sc > bestScore) { best = r; bestScore = sc; }
  }
  return best ? { id: best.id, score: bestScore } : null;
}

// ── sky ──────────────────────────────────────────────────────────────────────
const SKY = [   // hour, top, bottom, star alpha, tint over the art (rgb, alpha), sun/moon height 0..1
  [0, '#070b1f', '#1b2247', 1, [18, 26, 74, 0.56], 0.75],
  [5, '#0d1230', '#34305c', 0.8, [24, 30, 80, 0.5], 0.3],
  [6.5, '#3b3a6e', '#f0a273', 0.15, [120, 80, 110, 0.26], 0.08],
  [8.5, '#6aa6c9', '#f3dcc0', 0, [255, 236, 200, 0.06], 0.4],
  [12.5, '#5c9fca', '#d7ecef', 0, [255, 255, 255, 0], 0.9],
  [16.5, '#5a93bd', '#f1dcb9', 0, [255, 226, 180, 0.08], 0.42],
  [18.5, '#3d3f7a', '#f08f5c', 0.1, [150, 70, 80, 0.26], 0.07],
  [20, '#141a40', '#4d3a66', 0.7, [30, 30, 86, 0.46], 0.3],
  [24, '#070b1f', '#1b2247', 1, [18, 26, 74, 0.56], 0.75],
];
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a, b, t) => a + (b - a) * t;
const rgb = (c) => `rgb(${c.map((v) => Math.round(v)).join(',')})`;
export const SKY_PRESETS = { dawn: 6.6, day: 12.5, dusk: 18.6, night: 22 };
export function skyAt(hour) {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < SKY.length - 2 && SKY[i + 1][0] <= h) i++;
  const a = SKY[i], b = SKY[i + 1];
  const t = (h - a[0]) / Math.max(0.001, b[0] - a[0]);
  const top = hex(a[1]).map((v, k) => mix(v, hex(b[1])[k], t));
  const bottom = hex(a[2]).map((v, k) => mix(v, hex(b[2])[k], t));
  const tint = a[4].map((v, k) => mix(v, b[4][k], t));
  const night = h < 6 || h >= 19;
  return {
    hour: h, top: rgb(top), bottom: rgb(bottom), stars: mix(a[3], b[3], t),
    tint: `rgba(${Math.round(tint[0])},${Math.round(tint[1])},${Math.round(tint[2])},${tint[3].toFixed(3)})`, tintAlpha: tint[3],
    orb: { moon: night, x: night ? ((h + 5) % 24) / 11 : (h - 6) / 13, y: mix(a[5], b[5], t) },
    dark: mix(a[4][3], b[4][3], t) > 0.3,
  };
}

// ── privacy: a clip you can post ─────────────────────────────────────────────
// Names become "Project A", "Project B"… in first-seen order, rooms are named by
// what they are. The same input always gets the same letter.
export function aliasMap(rooms) {
  const map = new Map();
  for (const g of groupByRoot(rooms)) {
    const p = g.root.project || g.root.id;
    if (!map.has(p)) { const n = map.size; map.set(p, 'Project ' + (n < 26 ? String.fromCharCode(65 + n) : n + 1)); }
  }
  return map;
}
export function labelFor(room, hide, aliases) {
  if (!hide) return isBase(room) ? (room.project || room.name || 'session') : (room.name || room.role || 'sub-agent');
  if (isBase(room)) return (aliases && aliases.get(room.project || room.id)) || 'Project';
  const k = kindFor(room);
  return k.charAt(0).toUpperCase() + k.slice(1);
}

// ── a made-up day, for the demo and for trying the time-lapse with no history ──
export function sampleDay(endAt = Date.now(), seed = 7) {
  let a = seed >>> 0;
  const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const d0 = new Date(endAt); d0.setHours(8, 40, 0, 0);
  let start = d0.getTime();
  if (start > endAt - 3600000) start = endAt - 9 * 3600000;
  const span = Math.max(3600000, endAt - start);
  const names = ['checkout-flow', 'data-pipeline', 'ios-client', 'help-center', 'billing-api', 'design-system'];
  const roles = ['Explore', 'general-purpose', 'Plan', 'test-runner', 'code-reviewer', 'security-auditor', 'general-purpose', 'Explore'];
  const who = ['Arlene', 'Bret', 'Cindy', 'Dorian', 'Emily', 'Franklin', 'Gert', 'Harold', 'Idalia', 'Jose', 'Katia', 'Lee', 'Margot', 'Nigel', 'Ophelia', 'Philippe'];
  const work = ['coding', 'reading', 'testing', 'searching', 'running', 'thinking', 'coding', 'coding'];
  const rooms = [], events = [];
  const steps = (lenS, sub) => {
    const s = [[0, 'thinking']];
    let t = 4 + rnd() * 10;
    while (t < lenS - 6) { s.push([Math.round(t * 10) / 10, work[Math.floor(rnd() * work.length)]]); t += 8 + rnd() * (sub ? 40 : 90); }
    s.push([Math.round(lenS * 10) / 10, sub ? 'done' : 'idle']);
    return s;
  };
  const n = 5;
  for (let i = 0; i < n; i++) {
    const born = start + span * (i / n) * 0.8 + rnd() * span * 0.05;
    const len = Math.min(endAt - born, span * (0.25 + rnd() * 0.3));
    const id = 'sess:sample' + i;
    const root = { id, root: true, name: names[i], project: names[i], sessionId: 'sample' + i, bornAt: Math.round(born), s: steps(len / 1000, false), g: [], tools: 40 + Math.floor(rnd() * 160) };
    if (i < n - 1 || rnd() < 0.5) root.endAt = Math.round(born + len);
    rooms.push(root);
    const kids = 2 + Math.floor(rnd() * (i === 2 ? 16 : 7));
    for (let k = 0; k < kids; k++) {
      const kb = born + len * (0.05 + 0.85 * (k / kids)) + rnd() * 20000;
      const kl = Math.min(len * 0.3, 60000 + rnd() * 420000);
      const kid = { id: `${id}:a${k}`, parentId: id, name: who[Math.floor(rnd() * who.length)], role: roles[Math.floor(rnd() * roles.length)], project: names[i], sessionId: 'sample' + i, bornAt: Math.round(kb), endAt: Math.round(kb + kl), s: steps(kl / 1000, true), g: [], tools: 6 + Math.floor(rnd() * 40) };
      for (let q = 0; q < 3; q++) if (rnd() < 0.6) kid.g.push([Math.round(rnd() * kl / 100) / 10, 'wmn'[Math.floor(rnd() * 3)]]);
      kid.g.sort((p, q) => p[0] - q[0]);
      rooms.push(kid);
    }
    if (rnd() < 0.8) events.push([Math.round(born + len * 0.95), 'ship', id]);
    if (i === 1) { const at = Math.round(born + len * 0.4); events.push([at, 'incident', id]); root.s.push([Math.round((at - born) / 100) / 10, 'error'], [Math.round((at - born) / 100) / 10 + 50, 'coding']); root.s.sort((p, q) => p[0] - q[0]); }
  }
  rooms.sort((p, q) => p.bornAt - q.bornAt);
  events.sort((p, q) => p[0] - q[0]);
  const d = new Date(endAt);
  return { day: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, rooms, events, sample: true };
}

export function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
