'use strict';
// bridge/floor.js: the floor at a glance for a phone, Telegram or a claude.ai tool.
const test = require('node:test');
const assert = require('node:assert');
const floor = require('../bridge/floor.js');

const NOW = 1_800_000_000_000;
const min = (n) => NOW - n * 60000;
const agents = () => [
  { id: 'sess:a1', sessionId: 'a1', root: true, project: 'shop', name: 'shop', state: 'coding', updatedAt: min(1), costUSD: 1.234, logLines: ['editing cart.js'] },
  { id: 'sess:b2', sessionId: 'b2', root: true, project: 'blog', name: 'blog', state: 'idle', updatedAt: min(25), costUSD: 0.5, lastMessage: 'Done. Tests pass.' },
  { id: 'sess:c3', sessionId: 'c3', root: true, project: 'api', name: 'api', state: 'idle', updatedAt: min(4), goal: 'add auth', lastMessage: 'Should I use JWT or sessions?' },
  { id: 'sess:d4', sessionId: 'd4', root: true, project: 'docs', name: 'docs', state: 'awaiting', updatedAt: min(2), awaitMsg: 'Allow rm -rf dist?' },
  { id: 'sess:e5', sessionId: 'e5', root: true, project: 'old', state: 'idle', updatedAt: min(300), closed: true },
  { id: 'sub:x', sessionId: 'a1', root: false, state: 'running', updatedAt: min(0) },
  { id: 'desk', root: true, desktop: true, name: 'Claude Desktop', state: 'idle', updatedAt: min(90) },
];
const stalled = (a) => a.sessionId === 'c3';

test('rows(): one per open root session, needs-you first, then idle longest-first, then busy', () => {
  const r = floor.rows(agents(), NOW, { isStalled: stalled });
  assert.deepEqual(r.map((x) => x.name), ['docs', 'api', 'Claude Desktop', 'blog', 'shop']);
  const blog = r.find((x) => x.name === 'blog');
  assert.equal(blog.idleFor, '25m');
  assert.equal(blog.idleMs, 25 * 60000);
  assert.equal(blog.last, 'Done. Tests pass.');
  assert.equal(blog.canPoke, true);
  const shop = r.find((x) => x.name === 'shop');
  assert.equal(shop.working, true);
  assert.equal(shop.idleFor, '');
  assert.equal(shop.costUSD, 1.23);
  assert.equal(shop.last, 'editing cart.js');
  assert.equal(r.find((x) => x.name === 'api').stalled, true);
  assert.equal(r.find((x) => x.name === 'Claude Desktop').canPoke, false, 'Desktop is view-only');
  assert.ok(!r.some((x) => x.name === 'old'), 'closed sessions are gone');
});

test('summary(): counts by what matters on the go', () => {
  const s = floor.summary(floor.rows(agents(), NOW, { isStalled: stalled }));
  assert.deepEqual(s, { total: 5, working: 1, idle: 2, waiting: 2, errors: 0, costUSD: 1.73 });
});

test('telegramText(): a header with the counts, one line per session, a nudge hint, under the Telegram cap', () => {
  const r = floor.rows(agents(), NOW, { isStalled: stalled });
  const t = floor.telegramText(r, { dashUrl: 'http://pc:3131/' });
  assert.match(t, /^🦆 <b>Gander floor<\/b> · 1 working · 2 idle · 2 need you · \$1\.73/);
  assert.match(t, /💤 <b>blog<\/b> — idle 25m · \$0\.50/);
  assert.match(t, /🔔 <b>docs<\/b> — waiting on you/);
  assert.match(t, /↳ Allow rm -rf dist\?/);
  assert.match(t, /\/poke project/);
  assert.match(t, /http:\/\/pc:3131\/$/);
  assert.ok(t.length < 4096);
  assert.equal(floor.telegramText([]), '🦆 <b>Gander floor</b> · nothing running');
  const many = floor.rows(Array.from({ length: 80 }, (_, i) => ({ id: 's' + i, sessionId: 's' + i, root: true, project: 'p' + i, state: 'idle', updatedAt: min(i), lastMessage: 'x'.repeat(150) })), NOW);
  assert.ok(floor.telegramText(many).length <= 4000, 'capped');
});

test('parseCommand(): /status, /poke, /help and nothing else', () => {
  assert.deepEqual(floor.parseCommand('/status'), { kind: 'status' });
  assert.deepEqual(floor.parseCommand('/floor'), { kind: 'status' });
  assert.deepEqual(floor.parseCommand('/s'), { kind: 'status' });
  assert.deepEqual(floor.parseCommand('/help'), { kind: 'help' });
  assert.deepEqual(floor.parseCommand('/poke blog'), { kind: 'poke', project: 'blog', message: '' });
  assert.deepEqual(floor.parseCommand('/poke blog finish the tests then push'), { kind: 'poke', project: 'blog', message: 'finish the tests then push' });
  assert.deepEqual(floor.parseCommand('/nudge api'), { kind: 'poke', project: 'api', message: '' });
  assert.deepEqual(floor.parseCommand('/poke'), { kind: 'poke', project: '', message: '' });
  assert.equal(floor.parseCommand('/task blog write a post'), null);
  assert.equal(floor.parseCommand('/stop'), null);
  assert.equal(floor.parseCommand('blog: hello'), null);
  assert.equal(floor.parseCommand('/statusline'), null);
  // bare words from a phone keyboard
  assert.deepEqual(floor.parseCommand('Poke'), { kind: 'poke', project: '', message: '' });
  assert.deepEqual(floor.parseCommand('poke blog'), { kind: 'poke', project: 'blog', message: '' });
  assert.deepEqual(floor.parseCommand('Status'), { kind: 'status' });
  assert.deepEqual(floor.parseCommand('help'), { kind: 'help' });
  assert.equal(floor.parseCommand('go ahead and fix it'), null, 'a plain message, not a poke');
  assert.equal(floor.parseCommand('status report is due'), null);
});

test('idleDue(): once per idle stretch, only pokeable idle sessions, resets when the session works again', () => {
  const seen = new Map();
  const r1 = floor.rows(agents(), NOW, { isStalled: stalled });
  const due = floor.idleDue(r1, 20, seen, NOW);
  assert.deepEqual(due.map((x) => x.name), ['blog'], 'api is 4m idle, docs is awaiting, Desktop cannot be poked');
  assert.deepEqual(floor.idleDue(r1, 20, seen, NOW), [], 'not twice for the same stretch');
  assert.deepEqual(floor.idleDue(r1, 0, seen, NOW), [], '0 = off');
  // blog works, then goes idle again much later
  const later = agents().map((a) => (a.sessionId === 'b2' ? { ...a, updatedAt: min(-60) } : a));
  const r2 = floor.rows(later, NOW + 90 * 60000, { isStalled: stalled });
  assert.deepEqual(floor.idleDue(r2, 20, seen, NOW + 90 * 60000).map((x) => x.name).sort(), ['api', 'blog']);
  // a session that left the floor is forgotten
  assert.ok(seen.has('b2'));
  floor.idleDue(floor.rows([], NOW), 20, seen, NOW);
  assert.equal(seen.size, 0);
});

test('idleAlertText() + findRow()', () => {
  const r = floor.rows(agents(), NOW, { isStalled: stalled });
  const blog = floor.findRow(r, 'BLOG');
  assert.equal(blog.sessionId, 'b2');
  assert.match(floor.idleAlertText(blog, { dashUrl: 'http://pc:3131/' }), /^💤 <b>Gander<\/b>\n<b>blog<\/b> has been idle 25m\.\nLast: Done\. Tests pass\.\n.*\/poke blog/);
  assert.equal(floor.findRow(r, 'shop').sessionId, 'a1', 'exact project name');
  assert.equal(floor.findRow(r, 'a1'), null, 'a session-id prefix needs 4+ characters');
  assert.equal(floor.findRow(r, 'ap').sessionId, 'c3', 'loose contains match');
  assert.equal(floor.findRow(r, 'desktop'), null, 'view-only sessions are never a poke target');
  assert.equal(floor.findRow(r, ''), null);
});

test('ago(): the phone scale', () => {
  assert.equal(floor.ago(10 * 1000), 'now');
  assert.equal(floor.ago(7 * 60000), '7m');
  assert.equal(floor.ago(130 * 60000), '2h 10m');
  assert.equal(floor.ago(50 * 3600000), '2d 2h');
  assert.equal(floor.ago(-5), '');
});

// ── windows Claude Code still has open whose tile retired (B left VS Code open, came back from the phone)
const registry = () => [
  { sessionId: 'b2', cwd: 'D:\\src\\blog', status: 'idle', updatedAt: min(25), name: 'Blog post' },          // on the floor already
  { sessionId: 'r1aa', cwd: 'D:\\src\\darkweb', status: 'idle', updatedAt: min(300), name: 'Top grossing simple games' },
  { sessionId: 'r2bb', cwd: 'D:\\src\\darkweb', status: 'idle', updatedAt: min(40), name: 'Service worker fix' },
  { sessionId: 'r3cc', cwd: 'D:\\src\\plumetail', status: 'busy', updatedAt: min(0), name: 'Satellite tracker' },
  { sessionId: 'r4dd', cwd: 'D:\\src\\secret', status: 'idle', updatedAt: min(10), name: 'muted one' },
];

test('resting(): open windows without a tile become pokeable rows; the floor and muted projects are skipped', () => {
  const live = floor.rows(agents(), NOW, { isStalled: stalled });
  const rest = floor.resting(registry(), live, NOW, { muted: new Set(['secret']) });
  assert.deepEqual(rest.map((x) => x.sessionId), ['r1aa', 'r2bb', 'r3cc']);
  const old = rest[0];
  assert.equal(old.project, 'darkweb');
  assert.equal(old.state, 'idle');
  assert.equal(old.idleFor, '5h');
  assert.equal(old.canPoke, true);
  assert.equal(old.resting, true);
  assert.equal(old.last, 'Top grossing simple games');
  assert.equal(rest[2].working, true, 'Claude says it is busy');
});

test('merge(): one ordered list; two windows on one project get the start of their id', () => {
  const live = floor.rows(agents(), NOW, { isStalled: stalled });
  const all = floor.merge(live, floor.resting(registry(), live, NOW));
  const names = all.map((x) => x.name);
  assert.ok(names.includes('darkweb · r1aa') && names.includes('darkweb · r2bb'), names.join(','));
  assert.ok(names.indexOf('docs') < names.indexOf('darkweb · r1aa'), 'needs-you stays first');
});

test('findRow(): two windows on one project → the one used most recently; exact mode never guesses', () => {
  const live = floor.rows(agents(), NOW, { isStalled: stalled });
  const all = floor.merge(live, floor.resting(registry(), live, NOW));
  assert.equal(floor.findRow(all, 'darkweb').sessionId, 'r2bb');
  assert.equal(floor.findRow(all, 'r1aa').sessionId, 'r1aa');
  assert.equal(floor.findRow(all, 'plume').sessionId, 'r3cc');
  assert.equal(floor.findRow(all, 'plume', { exact: true }), null);
});

test('route(): reply to an alert, "project: text", an old alert by its text, then the last session', () => {
  const live = floor.rows(agents(), NOW, { isStalled: stalled });
  const rows = floor.merge(live, floor.resting(registry(), live, NOW));
  // a reply to a Gander alert for a window whose tile retired hours ago still lands
  let r = floor.route('also add a dark mode', { rows, replySessionId: 'r1aa' });
  assert.equal(r.row.sessionId, 'r1aa'); assert.equal(r.payload, 'also add a dark mode'); assert.equal(r.why, 'reply');
  // the window was really closed: say so
  r = floor.route('hello', { rows, replySessionId: 'gone1' });
  assert.equal(r.row, null); assert.equal(r.closed, 'gone1');
  // "project: text" picks the newest window of that project and strips the tag
  r = floor.route('darkweb: check the build', { rows });
  assert.equal(r.row.sessionId, 'r2bb'); assert.equal(r.payload, 'check the build');
  // "Note: ..." is not a project, so it is the message itself
  r = floor.route('Note: buy milk', { rows, recent: ['b2'] });
  assert.equal(r.row.sessionId, 'b2'); assert.equal(r.payload, 'Note: buy milk');
  // a reply to an alert sent before a restart: the project it names
  r = floor.route('keep going', { rows, replyText: '💤 Gander\nplumetail has been idle 3h.' });
  assert.equal(r.row.sessionId, 'r3cc'); assert.equal(r.why, 'reply-text');
  // naming two projects is not a match; falls through to the recent session
  r = floor.route('keep going', { rows, replyText: 'blog and plumetail', recent: ['gone', 'c3'] });
  assert.equal(r.row.sessionId, 'c3'); assert.equal(r.why, 'recent');
  // /stop
  r = floor.route('/stop', { rows, replySessionId: 'r2bb' });
  assert.equal(r.type, 'stop'); assert.equal(r.payload, '');
  // nothing to go on
  assert.equal(floor.route('hi', { rows, recent: [] }).row, null);
});

test('numbers: /status numbers open sessions by name; "2: text" and a bare "2" pick from that list', () => {
  const live = floor.rows(agents(), NOW, { isStalled: stalled });
  const list = floor.numbered(floor.merge(live, floor.resting(registry(), live, NOW, { muted: new Set(['secret']) })));
  const pokeable = list.filter((r) => r.canPoke);
  assert.deepEqual(pokeable.map((r) => r.name), ['api', 'blog', 'darkweb · r1aa', 'darkweb · r2bb', 'docs', 'plumetail', 'shop']);
  assert.equal(list[list.length - 1].name, 'Claude Desktop', 'cannot take a message: last, no number');
  const t = floor.telegramText(list, { numbers: true });
  assert.match(t, /<b>1\)<\/b> 💭 <b>api<\/b>|<b>1\)<\/b> 💤 <b>api<\/b>/);
  assert.match(t, /<b>6\)<\/b> 💭 <b>plumetail<\/b>/);
  assert.match(t, /Send <code>1: your message<\/code>/);
  assert.ok(!/\d\)<\/b> 💤 <b>Claude Desktop/.test(t));
  const numbers = pokeable.map((r) => r.sessionId);
  let r = floor.route('6: restart the server', { rows: list, numbers });
  assert.equal(r.row.project, 'plumetail'); assert.equal(r.payload, 'restart the server'); assert.equal(r.why, 'number');
  r = floor.route('3', { rows: list, numbers });
  assert.equal(r.row.sessionId, 'r1aa'); assert.equal(r.pick, true);
  r = floor.route('#4: /stop', { rows: list, numbers });
  assert.equal(r.row.sessionId, 'r2bb'); assert.equal(r.type, 'stop');
  r = floor.route('9: hello', { rows: list, numbers });
  assert.equal(r.row, null); assert.equal(r.badNumber, 9);
  // "12 eggs" is a message, not a pick
  r = floor.route('12 eggs please', { rows: list, numbers, recent: ['b2'] });
  assert.equal(r.row.sessionId, 'b2'); assert.equal(r.payload, '12 eggs please');
  // a reply to a session's own alert: "2" answers its question
  r = floor.route('2', { rows: list, numbers, replySessionId: 'c3' });
  assert.equal(r.row.sessionId, 'c3'); assert.equal(r.payload, '2'); assert.equal(r.why, 'reply');
  assert.deepEqual(floor.parseCommand('/list'), { kind: 'status' });
  assert.deepEqual(floor.parseCommand('Sessions'), { kind: 'status' });
});
