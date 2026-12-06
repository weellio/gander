'use strict';
// web/src/lib/tower-model.js — the Tower view's logic: where each room goes, what
// it was doing at a moment, how a day folds into a clip, where the camera looks.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

let M;
test.before(async () => { M = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'tower-model.js')).href); });

const T0 = new Date(2026, 10, 28, 9, 0, 0).getTime();
function room(id, o = {}) { return { id, bornAt: T0, s: [[0, 'thinking']], g: [], tools: 0, ...o }; }
function family(n, rootId = 'sess:a', project = 'web-shop') {
  const out = [room(rootId, { root: true, project, name: project })];
  for (let i = 0; i < n; i++) out.push(room(`${rootId}:k${i}`, { parentId: rootId, name: 'Kid ' + i, bornAt: T0 + (i + 1) * 1000 }));
  return out;
}
function overlaps(cells) {
  let bad = 0;
  for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
    const a = cells[i], b = cells[j];
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) bad++;
  }
  return bad;
}

test('layout: a project is a tower: a hall on stilts, sub-agents two to a row above it', () => {
  const lay = M.layoutTowers(family(5));
  assert.equal(lay.towers.length, 1);
  const hall = lay.cells.get('sess:a');
  assert.ok(hall.hall && hall.w === M.U.hallW && hall.floor === 0);
  assert.equal(hall.y + hall.h, -M.U.stilt, 'the hall stands on its stilts, above the ground line');
  const floors = [0, 1, 2, 3, 4].map((i) => lay.cells.get('sess:a:k' + i).floor);
  assert.deepEqual(floors, [1, 1, 2, 2, 3]);
  assert.equal(overlaps([...lay.cells.values()]), 0, 'no room sits on another');
  for (const c of lay.cells.values()) assert.ok(c.y + c.h <= 0, 'everything is above the ground');
});

test('layout: a room keeps its place when later rooms arrive (a time-lapse never reshuffles)', () => {
  const few = M.layoutTowers(family(3)), many = M.layoutTowers(family(9));
  for (const id of ['sess:a', 'sess:a:k0', 'sess:a:k1']) {
    const a = few.cells.get(id), b = many.cells.get(id);
    assert.deepEqual([a.x, a.y, a.floor], [b.x, b.y, b.floor], id);
  }
});

test('layout: a tower that outgrows its height continues in a second stack beside the first, without overlap', () => {
  const lay = M.layoutTowers(family(40));
  const t = lay.towers[0];
  assert.ok(t.stacks.length >= 2, 'an annex stack exists');
  assert.equal(overlaps([...lay.cells.values()]), 0);
  const top = Math.min(...[...lay.cells.values()].map((c) => c.y));
  assert.ok(-top <= M.U.h * (M.U.maxFloors + 2) + M.U.stilt + 80, 'the tower is capped in height, it grows sideways instead');
  assert.ok(t.w > M.U.hallW);
});

test('layout: towers stand side by side in the order their sessions began; a stray sub-agent still gets one', () => {
  const rooms = [...family(2, 'sess:b', 'docs').map((r) => ({ ...r, bornAt: r.bornAt + 60000 })), ...family(1, 'sess:a'), room('agent:lost', { parentId: 'sess:gone', name: 'Lost', bornAt: T0 + 30000 })];
  const lay = M.layoutTowers(rooms);
  assert.deepEqual(lay.towers.map((t) => t.id), ['sess:a', 'agent:lost', 'sess:b']);
  assert.ok(lay.towers[1].x >= lay.towers[0].x + lay.towers[0].w + M.U.gap - 1);
  assert.ok(lay.cells.get('agent:lost').hall, 'with no session in sight it is its own base');
});

test('layout: sessions of the same project share one tower, each hall on top of what was there', () => {
  const later = (rs, ms) => rs.map((r) => ({ ...r, bornAt: r.bornAt + ms }));
  const rooms = [...family(2, 'sess:a'), ...later(family(1, 'sess:b'), 600000), ...later(family(0, 'sess:c', 'docs'), 900000)];
  const lay = M.layoutTowers(rooms);
  assert.deepEqual(lay.towers.map((t) => [t.id, t.sessions]), [['sess:a', 2], ['sess:c', 1]]);
  const a = lay.cells.get('sess:a'), b = lay.cells.get('sess:b'), kb = lay.cells.get('sess:b:k0');
  assert.deepEqual([a.floor, b.floor, kb.floor], [0, 2, 3], 'hall, a row of two, the second hall, its sub-agent');
  assert.ok(b.hall && b.tower === 'sess:a' && b.home === 'sess:b');
  assert.equal(kb.home, 'sess:b', 'a room knows its own session');
  assert.equal(overlaps([...lay.cells.values()]), 0);
  // a sub-agent born after the second session began goes on top: nothing is ever slid in underneath
  const more = M.layoutTowers([...rooms, room('sess:a:late', { parentId: 'sess:a', bornAt: T0 + 700000 })]);
  assert.equal(more.cells.get('sess:a:late').floor, 4);
  assert.deepEqual([more.cells.get('sess:b').floor, more.cells.get('sess:b:k0').floor], [2, 3]);
});

test('skyline: one wide roof when the top floor is full, two small ones when it is not', () => {
  const full = M.layoutTowers(family(2));
  let sk = M.skyline(full, new Set(full.cells.keys()));
  assert.equal(sk.roofs.length, 1);
  assert.ok(sk.roofs[0].wide);
  const odd = M.layoutTowers(family(3));
  sk = M.skyline(odd, new Set(odd.cells.keys()));
  assert.equal(sk.roofs.length, 2);
  assert.ok(sk.roofs.every((r) => !r.wide));
  // only the hall visible yet: the roof sits on the hall
  sk = M.skyline(odd, new Set(['sess:a']));
  assert.equal(sk.roofs.length, 1);
  assert.equal(sk.roofs[0].y, odd.cells.get('sess:a').y);
  assert.equal(sk.stilts.length, 1);
});

test('stateAt + snapshotAt: a room shows the state it was in at that moment, and only once it exists', () => {
  const r = room('sess:a', { root: true, s: [[0, 'thinking'], [10, 'coding'], [60, 'testing'], [90, 'idle']], endAt: T0 + 120000 });
  assert.equal(M.stateAt(r, T0 + 5000).state, 'thinking');
  assert.equal(M.stateAt(r, T0 + 10000).state, 'coding');
  assert.equal(M.stateAt(r, T0 + 75000).state, 'testing');
  const kid = room('k', { parentId: 'sess:a', bornAt: T0 + 30000, s: [[2, 'reading']], endAt: T0 + 50000 });
  const day = { rooms: [r, kid] };
  assert.deepEqual(M.snapshotAt(day, T0 + 1000).map((x) => x.id), ['sess:a']);
  assert.equal(M.snapshotAt(day, T0 + 31000)[1].state, 'thinking', 'before its first step a sub-agent is already at work');
  assert.equal(M.snapshotAt(day, T0 + 40000)[1].state, 'reading');
  const late = M.snapshotAt(day, T0 + 130000);
  assert.ok(late[1].ended && late[1].state === 'done');
  assert.ok(late[0].ended && late[0].state === 'idle', 'a closed session rests, it is not "done"');
});

test('liveRooms: the live agent wins over the log, a logged room with no agent has left, an unlogged agent still shows', () => {
  const day = { rooms: [room('sess:a', { root: true, project: 'p' }), room('agent:gone', { parentId: 'sess:a', name: 'Gone' })] };
  const agents = [{ id: 'sess:a', root: true, project: 'p', state: 'coding', logLines: ['Edit a.js'], ctxPct: 0.4 }, { id: 'agent:new', parentId: 'sess:a', name: 'New', state: 'awaiting', awaitMsg: 'ok?' }];
  const rooms = M.liveRooms(day, agents, T0 + 5000);
  const by = Object.fromEntries(rooms.map((r) => [r.id, r]));
  assert.equal(by['sess:a'].state, 'coding');
  assert.equal(by['sess:a'].line, 'Edit a.js');
  assert.equal(M.liveRooms(day, [{ id: 'sess:a', root: true, state: 'coding', logLines: ['Bash npm run build'] }], T0)[0].state, 'running', 'the newest log line refines the state');
  assert.equal(by['sess:a'].ctxPct, 0.4);
  assert.ok(by['agent:gone'].ended && by['agent:gone'].state === 'done');
  assert.ok(by['agent:new'].live && by['agent:new'].needsYou);
});

test('makeWarp: quiet stretches shrink, busy ones keep their length, and it runs both ways', () => {
  const day = { rooms: [room('sess:a', { root: true, s: [[0, 'coding'], [20, 'reading'], [3 * 3600, 'coding'], [3 * 3600 + 30, 'idle']] })] };
  const w = M.makeWarp(day, { maxGapMs: 40000, tailMs: 0 });
  assert.equal(w.total, 20000 + 40000 + 30000, 'the three-hour lunch counts for 40 seconds');
  assert.equal(w.toWall(0), T0);
  assert.equal(w.toWall(1), T0 + (3 * 3600 + 30) * 1000);
  const mid = w.toWall(0.5);
  assert.ok(Math.abs(w.toFrac(mid) - 0.5) < 0.01);
  let prev = 0;
  for (let f = 0; f <= 1.0001; f += 0.05) { const at = w.toWall(f); assert.ok(at >= prev, 'time never runs backwards'); prev = at; }
  assert.equal(M.makeWarp({ rooms: [] }).total, 0);
});

test('dayStats: the numbers on the end card', () => {
  const day = {
    rooms: [
      room('sess:a', { root: true, project: 'web-shop', tools: 30, s: [[0, 'coding'], [600, 'idle']], endAt: T0 + 700000 }),
      room('k1', { parentId: 'sess:a', project: 'web-shop', tools: 5, bornAt: T0 + 1000, s: [[0, 'reading'], [120, 'done']], endAt: T0 + 121000 }),
      room('sess:b', { root: true, project: 'docs', tools: 2, bornAt: T0 + 2000, s: [[0, 'idle']] }),
    ],
    events: [[T0 + 5, 'ship', 'sess:a'], [T0 + 9, 'incident', 'sess:a'], [T0 + 99, 'ship', 'sess:b']],
  };
  const st = M.dayStats(day);
  assert.deepEqual([st.sessions, st.agents, st.tools, st.ships, st.incidents, st.projects], [2, 1, 37, 2, 1, 2]);
  assert.equal(st.activeMs, 600000 + 120000);
  assert.equal(st.topProject, 'web-shop');
  assert.equal(st.tallest, 1);
  assert.ok(st.peak >= 2);
});

test('signals: only calls that leave the machine count, and a push is a ship', () => {
  assert.equal(M.signalKind('WebFetch https://example.com'), 'w');
  assert.equal(M.signalKind('mcp__github__list_issues'), 'm');
  assert.equal(M.signalKind('Bash gh pr list'), 'n');
  assert.equal(M.signalKind('Bash npm install'), 'n');
  assert.equal(M.signalKind('Bash npm test'), '');
  assert.equal(M.signalKind('Read src/a.js'), '');
  assert.ok(M.isShip('Bash git push origin main'));
  assert.ok(!M.isShip('Bash git status'));
});

test('director: needs-you first, then an error, then the newest room; recent picks step aside', () => {
  const now = T0 + 600000;
  const rooms = [
    { id: 'old', state: 'coding', since: now - 120000, age: 300000 },
    { id: 'new', state: 'reading', since: now - 2000, age: 3000 },
    { id: 'err', state: 'error', since: now - 20000, age: 200000 },
    { id: 'ask', state: 'awaiting', needsYou: true, since: now - 90000, age: 400000 },
    { id: 'gone', state: 'done', ended: true, since: now - 900000, age: 990000 },
  ];
  assert.equal(M.directorPick(rooms, now).id, 'ask');
  assert.equal(M.directorPick(rooms.filter((r) => r.id !== 'ask'), now).id, 'err');
  assert.equal(M.directorPick(rooms.filter((r) => !['ask', 'err'].includes(r.id)), now).id, 'new');
  assert.equal(M.directorPick(rooms.filter((r) => !['ask', 'err'].includes(r.id)), now, ['new']).id, 'old', 'just shown: look elsewhere');
  assert.equal(M.directorPick(rooms, now, ['ask']).id, 'ask', 'needs-you is never skipped');
  assert.equal(M.directorPick([rooms[4]], now), null, 'nothing alive, nothing to cut to');
});

test('sky: night is dark with stars, noon is clear, and the hours blend', () => {
  const night = M.skyAt(23), noon = M.skyAt(12.5), dusk = M.skyAt(18.5);
  assert.ok(night.stars > 0.8 && night.tintAlpha > 0.4 && night.orb.moon);
  assert.ok(noon.stars === 0 && noon.tintAlpha < 0.02 && !noon.orb.moon);
  assert.ok(dusk.tintAlpha > noon.tintAlpha && dusk.tintAlpha < night.tintAlpha);
  assert.equal(M.skyAt(24).top, M.skyAt(0).top);
  assert.match(M.skyAt(7.3).top, /^rgb\(\d+,\d+,\d+\)$/);
});

test('hide names: projects become letters in first-seen order, rooms are named by what they are', () => {
  const rooms = [...family(1, 'sess:a'), ...family(1, 'sess:b').map((r) => ({ ...r, project: 'secret-client', bornAt: r.bornAt + 9000 }))];
  const al = M.aliasMap(rooms);
  assert.equal(M.labelFor(rooms[0], true, al), 'Project A');
  assert.equal(M.labelFor(rooms[2], true, al), 'Project B');
  const kid = M.labelFor(rooms[1], true, al);
  assert.ok(M.ROOM_KINDS.map((k) => k[0].toUpperCase() + k.slice(1)).includes(kid), kid);
  assert.ok(!/secret|Kid/.test(M.labelFor(rooms[3], true, al)));
  assert.equal(M.labelFor(rooms[2], false, al), 'secret-client');
  assert.equal(M.labelFor(rooms[1], false, al), 'Kid 0');
});

test('kindFor: the job picks the room when it is clear, and a room never changes', () => {
  assert.ok(['library', 'radio'].includes(M.kindFor(room('x1', { parentId: 'p', role: 'Explore' }))));
  assert.ok(['lab', 'clockworks'].includes(M.kindFor(room('x2', { parentId: 'p', role: 'security-auditor' }))));
  assert.equal(M.kindFor(room('x3', { parentId: 'p', role: 'Plan' })), 'drafting');
  assert.ok(M.HALL_KINDS.includes(M.kindFor(room('sess:z', { root: true }))));
  assert.equal(M.kindFor(room('same', { parentId: 'p' })), M.kindFor(room('same', { parentId: 'p' })));
});

test('sampleDay: a believable made-up day that every other function accepts', () => {
  const d = M.sampleDay(new Date(2026, 10, 28, 18, 0, 0).getTime(), 11);
  assert.ok(d.sample && d.rooms.length > 12);
  assert.deepEqual(d, M.sampleDay(new Date(2026, 10, 28, 18, 0, 0).getTime(), 11), 'same seed, same day');
  const lay = M.layoutTowers(d.rooms);
  assert.equal(lay.towers.length, 5);
  assert.equal(overlaps([...lay.cells.values()]), 0);
  for (const r of d.rooms) for (let i = 1; i < r.s.length; i++) assert.ok(r.s[i][0] >= r.s[i - 1][0], 'steps are in time order');
  const w = M.makeWarp(d);
  assert.ok(M.snapshotAt(d, w.toWall(0.5)).length < d.rooms.length);
  assert.equal(M.snapshotAt(d, w.toWall(1)).length, d.rooms.length);
  assert.ok(M.dayStats(d).ships >= 1);
});

test('signalSummary(): who called outside, busiest room first, with the last moment', () => {
  const rooms = [
    { id: 'a', bornAt: T0, g: [[10, 'w'], [20, 'w'], [30, 'n']] },
    { id: 'b', bornAt: T0 + 60000, g: [[5, 'w']] },
    { id: 'c', bornAt: T0, g: [] },
    { id: 'd', bornAt: T0 },
  ];
  const w = M.signalSummary(rooms, 'w');
  assert.equal(w.total, 3);
  assert.deepEqual(w.by.map((b) => [b.id, b.count]), [['a', 2], ['b', 1]]);
  assert.equal(w.last, T0 + 65000);
  assert.equal(M.signalSummary(rooms, 'n').total, 1);
  const m = M.signalSummary(rooms, 'm');
  assert.equal(m.total, 0);
  assert.deepEqual(m.by, []);
});

test('signalKind() and isShip(): a network command is seen after a cd or inside a chain', () => {
  assert.equal(M.signalKind('Bash cd /repo && curl -s http://localhost:3131/'), 'n');
  assert.equal(M.signalKind('Bash cd web; npm install'), 'n');
  assert.equal(M.signalKind('Bash (gh pr list)'), 'n');
  assert.equal(M.signalKind('Bash cd /repo && git status'), '');
  assert.equal(M.signalKind('Bash ls highlight'), '');
  assert.equal(M.signalKind('Read curl.md'), '');
  assert.equal(M.isShip('Bash cd /repo && git add -A && git push origin main'), true);
  assert.equal(M.isShip('Bash git push'), true);
  assert.equal(M.isShip('Bash echo done'), false);
});

test('signalSummary(): names what was called, per room and overall; old entries without a name still count', () => {
  const rooms = [
    { id: 'a', bornAt: 1000, g: [[1, 'm', 'docs: query'], [2, 'm', 'docs: query'], [3, 'm', 'tracker: list'], [4, 'w', 'WebFetch'], [5, 'm']] },
    { id: 'b', bornAt: 1000, g: [[1, 'm', 'tracker: list']] },
  ];
  const s = M.signalSummary(rooms, 'm');
  assert.equal(s.total, 5);
  assert.deepEqual(s.by[0].names, [{ name: 'docs: query', count: 2 }, { name: 'tracker: list', count: 1 }]);
  assert.deepEqual(s.names, [{ name: 'docs: query', count: 2 }, { name: 'tracker: list', count: 2 }]);
});

// ── the fold: a tall tower folds its finished floors like a Roman numeral ──────
function sessions(n, endedN, project = 'big') {
  const out = [];
  for (let i = 0; i < n; i++) out.push(room('sess:' + project + i, { root: true, project, name: project, bornAt: T0 + i * 1000, ended: i < endedN }));
  return out;
}

test('fold: romanBlocks spells a count of floors in C, L, X and V', () => {
  assert.deepEqual(M.romanBlocks(5).map((b) => b.sym), ['V']);
  assert.deepEqual(M.romanBlocks(45).map((b) => b.sym).join(''), 'XXXXV');
  assert.deepEqual(M.romanBlocks(165).map((b) => b.sym).join(''), 'CLXV');
  assert.deepEqual(M.romanBlocks(4), []);
});

test('fold: a tower that fits one stack is left alone, finished or not', () => {
  const lay = M.layoutTowers(sessions(9, 9));
  assert.equal(lay.towers[0].folded, 0);
  assert.equal(lay.towers[0].blocks.length, 0);
  assert.equal(lay.towers[0].rank, 0);
});

test('fold: only as many fives as it takes to get back into one stack, oldest first', () => {
  const rooms = sessions(12, 11);
  const t = M.layoutTowers(rooms).towers[0];
  assert.equal(t.folded, 5);                                   // V + 7 floors = 8, fits
  assert.deepEqual(t.blocks.map((b) => b.sym), ['V']);
  assert.equal(t.stacks.length, 1);
  assert.equal(t.rank, 0);
  const lay = M.layoutTowers(rooms);
  assert.equal(lay.cells.get('sess:big0').fold, 'V');           // the oldest five are in the storey
  assert.equal(lay.cells.get('sess:big4').fold, 'V');
  assert.equal(lay.cells.get('sess:big5').fold, undefined);     // the sixth keeps its own room
  assert.equal(lay.cells.get('sess:big11').fold, undefined);    // and so does the one still at work
  assert.equal(lay.cells.get('sess:big0').floor, 0);            // the storey is at the bottom
  assert.equal(lay.cells.get('sess:big5').floor, 1);
});

test('fold: ten finished floors make an X and a mansion, fifty an L and an estate', () => {
  const m = M.layoutTowers(sessions(21, 20)).towers[0];
  assert.ok(m.blocks.some((b) => b.sym === 'X'));
  assert.equal(m.rank, 1);
  assert.equal(m.stacks.length, 1);
  const e = M.layoutTowers(sessions(52, 51)).towers[0];
  assert.deepEqual(e.blocks.map((b) => b.sym), ['L']);
  assert.equal(e.rank, 2);
  assert.equal(e.stacks.length, 1);
  assert.equal(e.ids.length, 52);                               // every room is still counted
});

test('fold: floors with someone still at work are never folded, and fold:false leaves all as rooms', () => {
  const live = M.layoutTowers(sessions(30, 0)).towers[0];
  assert.equal(live.folded, 0);
  assert.ok(live.stacks.length > 1);                            // it still spills into a second stack
  const off = M.layoutTowers(sessions(30, 30), { fold: false }).towers[0];
  assert.equal(off.folded, 0);
  const lay = M.layoutTowers(sessions(30, 30));
  assert.equal(overlaps([...new Map([...lay.cells.values()].map((c) => [c.x + ':' + c.y, c])).values()]), 0);   // storeys and rooms never share a place
});
