'use strict';
// bridge/daylog.js — the day's building log behind the Tower view: one room per
// agent, state changes only, nothing that could not be posted in public.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpdir } = require('./_tmp.js');
const daylog = require('../bridge/daylog.js');

const T0 = new Date(2026, 10, 28, 9, 0, 0).getTime();
const DAY = daylog.dayKey(T0);

test('note(): a room is born once, and only a CHANGE of state adds a step', () => {
  const log = daylog.createLog('');
  const a = { id: 'sess:1', root: true, name: 'web-shop', project: 'web-shop', sessionId: '1', state: 'thinking' };
  log.note(a, T0);
  log.note(a, T0 + 1000, 'Read a.js');
  log.note({ ...a, state: 'coding' }, T0 + 5000, 'Edit a.js');
  log.note({ ...a, state: 'coding' }, T0 + 6000, 'Edit b.js');
  log.note({ ...a, state: 'idle' }, T0 + 9500);
  const d = log.get(DAY);
  assert.equal(d.rooms.length, 1);
  const r = d.rooms[0];
  assert.deepEqual(r.s, [[0, 'thinking'], [5, 'coding'], [9.5, 'idle']]);
  assert.equal(r.tools, 3);
  assert.equal(r.bornAt, T0);
  assert.ok(r.root && r.project === 'web-shop');
});

test('nothing private is kept: no address, no argument, no file name, no prompt; an outside call keeps its kind and the name of the tool or command word', () => {
  const log = daylog.createLog('');
  const a = { id: 'sess:1', root: true, project: 'p', state: 'running', goal: 'fix the SECRET thing', lastMessage: 'done with SECRET' };
  log.note(a, T0, 'Bash curl https://internal.example/SECRET?token=abc');
  log.note(a, T0 + 2000, 'WebFetch https://example.com/SECRET');
  log.note(a, T0 + 3000, 'mcp__github__get_issue SECRET');
  log.note(a, T0 + 4000, 'Read SECRET.env');
  const text = JSON.stringify(log.get(DAY));
  assert.ok(!/SECRET|example|internal|token|https?:/.test(text), text);
  assert.deepEqual(log.get(DAY).rooms[0].g, [[0, 'n', 'curl'], [2, 'w', 'WebFetch'], [3, 'm', 'github: get_issue']]);
});

test('a push is a ship, an error is an incident, and a burst counts once', () => {
  const log = daylog.createLog('');
  const a = { id: 'sess:1', root: true, state: 'running' };
  log.note(a, T0, 'Bash git push origin main');
  log.note(a, T0 + 1000, 'Bash git push origin main');
  log.note({ ...a, state: 'error' }, T0 + 2000);
  log.note({ ...a, state: 'coding' }, T0 + 60000);
  log.note({ ...a, state: 'error' }, T0 + 120000);
  const ev = log.get(DAY).events.map((e) => e[1]);
  assert.deepEqual(ev, ['ship', 'incident', 'incident']);
});

test('refineState(): a shell command is running, a search is searching, a test run is testing; other states pass through', () => {
  assert.equal(daylog.refineState('coding', 'Bash npm run build'), 'running');
  assert.equal(daylog.refineState('coding', 'Bash npm test -- cart'), 'testing');
  assert.equal(daylog.refineState('reading', 'Grep couponCode'), 'searching');
  assert.equal(daylog.refineState('reading', 'Read a.js'), 'reading');
  assert.equal(daylog.refineState('coding', 'Edit a.js'), 'coding');
  assert.equal(daylog.refineState('thinking', 'Bash ls'), 'thinking');
  assert.equal(daylog.refineState('awaiting', 'Bash ls'), 'awaiting');
  assert.equal(daylog.refineState('coding', ''), 'coding');
});

test('end(): a room that left the floor gets an end time; a later event brings it back', () => {
  const log = daylog.createLog('');
  log.note({ id: 'agent:k', parentId: 'sess:1', state: 'coding' }, T0);
  log.end('agent:k', T0 + 30000);
  assert.equal(log.get(DAY).rooms[0].endAt, T0 + 30000);
  log.note({ id: 'agent:k', parentId: 'sess:1', state: 'reading' }, T0 + 40000);
  assert.equal(log.get(DAY).rooms[0].endAt, undefined);
  log.end('nobody', T0);   // no throw
});

test('days roll over at local midnight, old days are dropped, remote agents are not logged', () => {
  const log = daylog.createLog('', { keepDays: 2 });
  for (let i = 0; i < 4; i++) log.note({ id: 'sess:' + i, root: true, state: 'coding' }, T0 + i * 86400000);
  const days = log.list();
  assert.equal(days.length, 2);
  assert.equal(days[0].day, daylog.dayKey(T0 + 3 * 86400000), 'newest first');
  assert.equal(days[0].sessions, 1);
  assert.equal(log.note({ id: 'r', remote: true, state: 'coding' }, T0), null);
});

test('a tile restored from the registry keeps its real birth time when that was today', () => {
  const log = daylog.createLog('');
  log.note({ id: 'sess:1', root: true, state: 'coding', createdAt: T0 - 3600000 }, T0);
  const r = log.get(DAY).rooms[0];
  assert.equal(r.bornAt, T0 - 3600000);
  assert.deepEqual(r.s, [[3600, 'coding']]);
  const y = daylog.createLog('');
  y.note({ id: 'sess:2', root: true, state: 'coding', createdAt: T0 - 3 * 86400000 }, T0);
  assert.equal(y.get(DAY).rooms[0].bornAt, T0, 'born on an earlier day: the room starts when today first saw it');
});

test('long sessions are thinned, never cut off: the newest steps always survive', () => {
  const log = daylog.createLog('');
  const states = ['coding', 'reading'];
  for (let i = 0; i < 2000; i++) log.note({ id: 'sess:1', root: true, state: states[i % 2] }, T0 + i * 1000);
  const s = log.get(DAY).rooms[0].s;
  assert.ok(s.length <= daylog.MAX_STEPS);
  assert.equal(s[s.length - 1][0], 1999);
  assert.equal(s[0][0], 0);
});

test('it survives a restart: what was written is read back', async () => {
  const file = path.join(tmpdir('gander-daylog-'), 'log.json');
  const a = daylog.createLog(file, { saveMs: 0 });
  a.note({ id: 'sess:1', root: true, project: 'p', state: 'coding' }, T0);
  a.flush();
  assert.ok(fs.existsSync(file));
  const b = daylog.createLog(file);
  assert.equal(b.get(DAY).rooms[0].project, 'p');
  // a room an older build wrote with a text birth time is dropped on load, the good one stays
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j.days[DAY].rooms['sess:bad'] = { id: 'sess:bad', bornAt: '2026-11-28T13:00:00.000Z', s: [[null, 'thinking']] };
  fs.writeFileSync(file, JSON.stringify(j));
  assert.deepEqual(daylog.createLog(file).get(DAY).rooms.map((r) => r.id), ['sess:1']);
  fs.writeFileSync(file, 'not json');
  assert.deepEqual(daylog.createLog(file).list(), [], 'a broken file starts a fresh log');
});

// replay.build stamps its events with the transcript's ISO strings (one numeric, one broken, on purpose)
const iso = (ms) => new Date(ms).toISOString();
const REPLAY = {
  ok: true, sessionId: 'abc123', project: 'web-shop',
  events: [
    { ts: iso(T0), kind: 'prompt', state: 'thinking', label: 'do the thing' },
    { ts: iso(T0 + 5000), kind: 'tool', state: 'reading', label: 'Read src/a.js' },
    { ts: iso(T0 + 9000), kind: 'tool', state: 'spawning', label: 'Task: explore the cart' },
    { ts: iso(T0 + 200000), kind: 'tool', state: 'coding', label: 'Edit src/a.js' },
    { ts: T0 + 210000, kind: 'tool', state: 'searching', label: 'WebFetch https://example.com' },
    { ts: 'not a time', kind: 'tool', state: 'coding', label: 'Edit broken.js' },
    { ts: iso(T0 + 86400000 + 5), kind: 'tool', state: 'coding', label: 'Edit tomorrow.js' },
  ],
};

test('fromReplay(): a transcript becomes a hall plus an estimated room per launched sub-agent', () => {
  const rooms = daylog.fromReplay(REPLAY, DAY);
  assert.equal(rooms.length, 2);
  const [root, kid] = rooms;
  assert.equal(root.id, 'sess:abc123');
  assert.ok(root.root && root.est);
  assert.equal(root.bornAt, T0, 'times are epoch milliseconds, whatever the transcript used');
  assert.ok(rooms.every((r) => typeof r.bornAt === 'number' && r.s.every((x) => Number.isFinite(x[0]))));
  assert.deepEqual(root.s.slice(0, 5).map((x) => x[1]), ['thinking', 'reading', 'spawning', 'coding', 'searching']);
  assert.deepEqual(root.g, [[210, 'w', 'WebFetch']]);
  assert.equal(root.tools, 4, "tomorrow's event is not today's");
  assert.equal(kid.parentId, 'sess:abc123');
  assert.equal(kid.bornAt, T0 + 9000);
  assert.equal(kid.endAt - kid.bornAt, 191000, 'it lasts until the session moves on');
  assert.equal(kid.s[kid.s.length - 1][1], 'done');
  assert.ok(!JSON.stringify(rooms).includes('src/a.js'), 'file names stay out');
  assert.deepEqual(daylog.fromReplay({ ok: false }, DAY), []);
  assert.deepEqual(daylog.fromReplay(REPLAY, '2020-01-01'), []);
});

test('backfill(): fills a missing session, never replaces a live room, and puts earlier hours in front of it', () => {
  const log = daylog.createLog('');
  assert.ok(log.needs(DAY, 'sess:abc123'));
  assert.equal(log.backfill(DAY, daylog.fromReplay(REPLAY, DAY)), 2);
  assert.ok(!log.needs(DAY, 'sess:abc123'), 'a rebuilt room needs no second rebuild');
  assert.equal(log.backfill(DAY, daylog.fromReplay(REPLAY, DAY)), 0);

  // the bridge started watching this session 100 s in: the transcript supplies the first 100 s
  const live = daylog.createLog('');
  live.note({ id: 'sess:abc123', root: true, project: 'web-shop', state: 'coding' }, T0 + 100000, 'Edit x');
  live.note({ id: 'agent:real', parentId: 'sess:abc123', state: 'reading' }, T0 + 150000);
  assert.ok(live.needs(DAY, 'sess:abc123'));
  live.backfill(DAY, daylog.fromReplay(REPLAY, DAY));
  const d = live.get(DAY);
  const root = d.rooms.find((r) => r.id === 'sess:abc123');
  assert.equal(root.bornAt, T0);
  assert.ok(!root.est && root.merged);
  assert.deepEqual(root.s.map((x) => x[1]), ['thinking', 'reading', 'spawning', 'coding']);
  assert.equal(root.s[3][0], 100, 'the live step moved to its true offset');
  assert.ok(d.rooms.some((r) => r.id === 'sess:abc123:kid0'), 'the sub-agent launched before the bridge was watching is added');
  assert.ok(d.rooms.some((r) => r.id === 'agent:real'));
  assert.ok(!live.needs(DAY, 'sess:abc123'));
});

test('signalOf(): an outside call is judged from the whole command, and only the answer is kept', () => {
  assert.deepEqual(daylog.signalOf('Bash', { command: 'cd "D:/some/long/path/to/a/project" && curl -s http://localhost:3131/' }), { k: 'n', ship: false, n: 'curl' });
  assert.deepEqual(daylog.signalOf('Bash', { command: 'cd /repo && git add -A && git commit -m x && git push origin main' }), { k: 'n', ship: true, n: 'git push' });
  assert.deepEqual(daylog.signalOf('PowerShell', { command: 'cd D:\\repo; npm install' }), { k: 'n', ship: false, n: 'npm install' });
  assert.deepEqual(daylog.signalOf('WebFetch', { url: 'https://example.com' }), { k: 'w', ship: false, n: 'WebFetch' });
  assert.deepEqual(daylog.signalOf('mcp__github__list_issues', {}), { k: 'm', ship: false, n: 'github: list_issues' });
  assert.equal(daylog.signalOf('Bash', { command: 'cd /repo && git status' }), null);
  assert.equal(daylog.signalOf('Read', { file_path: 'curl.md' }), null);
});

test('note(): a signal from the bridge is logged even when the short log line hides it', () => {
  const log = daylog.createLog('');
  const a = { id: 'sess:9', root: true, name: 'p', project: 'p', sessionId: '9', state: 'coding' };
  log.note(a, T0);
  log.note(a, T0 + 2000, 'Bash cd "D:/some/long/path/to/a/proj', { k: 'n', ship: true });
  log.note(a, T0 + 4000, 'Bash cd "D:/some/long/path/to/a/proj');
  const d = log.get(DAY);
  const r = d.rooms.find((x) => x.id === 'sess:9');
  assert.deepEqual(r.g, [[2, 'n']]);
  assert.equal(d.events.filter((e) => e[1] === 'ship').length, 1);
  assert.equal(JSON.stringify(d).includes('long/path'), false, 'the command itself is never stored');
});

test('signalName(): a call keeps its tool or command word, never the address or the arguments', () => {
  assert.equal(daylog.signalName('WebFetch https://example.com/secret?token=abc'), 'WebFetch');
  assert.equal(daylog.signalName('WebSearch how to x'), 'WebSearch');
  assert.equal(daylog.signalName('mcp__claude_ai_docs__query the release notes'), 'docs: query');
  assert.equal(daylog.signalName('Bash cd /repo && git  push origin main'), 'git push');
  assert.equal(daylog.signalName('Bash curl -s https://example.com/private'), 'curl');
  assert.equal(daylog.signalName('Read a.js'), '');
});
