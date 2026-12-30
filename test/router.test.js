'use strict';
// bridge/router.js: Talk to Gander — one message, split to the right windows.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('./_tmp.js');
const router = require('../bridge/router.js');

const rows = [
  { sessionId: 'aaa1', name: 'Claude_Dashboard', project: 'Claude_Dashboard', canPoke: true, state: 'coding', idleFor: '', goal: 'telegram numbers' },
  { sessionId: 'bbb2', name: 'darkweb · bbb2', project: 'darkweb', canPoke: true, state: 'idle', idleFor: '3h', resting: true, last: 'Top grossing simple games' },
  { sessionId: 'ccc3', name: 'darkweb · ccc3', project: 'darkweb', canPoke: true, state: 'idle', idleFor: '2d', resting: true, last: 'Service worker fix' },
  { sessionId: 'ddd4', name: 'plumetail', project: 'plumetail', canPoke: true, state: 'idle', idleFor: '1h', resting: true, last: 'M1 Cesium satellite tracker' },
  { sessionId: 'eee5', name: 'Claude Desktop', project: '', canPoke: false, state: 'idle' },
];
const projects = [{ name: 'plumetail', cwd: 'D:/src/plumetail' }, { name: 'crib', cwd: 'D:/src/darkweb/crib' }, { name: 'darkweb', cwd: 'D:/src/darkweb' }];

test('cards(): one per window that takes a message, keyed S1… with title and recent lines', () => {
  const cs = router.cards(rows, { recent: (r) => (r.sessionId === 'ddd4' ? [{ who: 'you', text: 'add orbits' }] : []), about: (r) => (r.project === 'plumetail' ? 'Plumetail: everything in Earth orbit on a 3D globe' : '') });
  assert.deepEqual(cs.map((c) => c.key), ['S1', 'S2', 'S3', 'S4']);
  assert.equal(cs[3].title, 'M1 Cesium satellite tracker');
  assert.equal(cs[3].recent[0].text, 'add orbits');
  const p = router.buildPrompt('the satellite tracker needs a moon layer', cs, projects);
  assert.match(p, /S4 · folder "plumetail" · about "Plumetail: everything in Earth orbit on a 3D globe" · conversation "M1 Cesium satellite tracker" · idle 1h/);
  assert.match(p, /you: add orbits/);
  assert.match(p, /Projects with no window open: crib\n/, 'only projects with no window are offered for a new session');
  assert.match(p, /Message:\nthe satellite tracker needs a moon layer$/);
});

test('toPlan(): keys to windows, new sessions only in known projects, two windows of one project become a question', () => {
  const cs = router.cards(rows);
  const items = router.toPlan({ items: [
    { target: 'S4', text: 'the satellite tracker needs a moon layer', why: 'satellite tracker' },
    { target: 'S2', text: 'the cribbage menu font is too small', why: 'cribbage lives in darkweb' },
    { target: 'new:crib', text: 'start a readme', why: 'no crib window' },
    { target: 'new:nowhere', text: 'x', why: '' },
    { target: 'unsure', choices: ['S1', 'S9'], text: 'fix the thing' },
    { target: 'S1', text: '   ' },
  ] }, cs, projects);
  assert.equal(items.length, 5, 'empty text is dropped');
  assert.deepEqual(items[0].target, { kind: 'session', sessionId: 'ddd4', name: 'plumetail', project: 'plumetail', title: 'M1 Cesium satellite tracker' });
  assert.equal(items[1].target, null, 'two darkweb windows: never guessed');
  assert.deepEqual(items[1].choices.map((c) => c.sessionId), ['bbb2', 'ccc3'], 'the model pick first');
  assert.deepEqual(items[2].target, { kind: 'new', project: 'crib', cwd: 'D:/src/darkweb/crib' });
  assert.equal(items[3].target, null, 'an unknown project is never started');
  assert.deepEqual(items[4].choices.map((c) => c.sessionId), ['aaa1'], 'unknown keys are dropped');
});

test('route(): the model call is injected; errors and empty plans come back in plain words', async () => {
  let seen = '';
  const call = async (prompt, opts) => { seen = prompt; assert.equal(opts.model, 'sonnet'); return { answer: { items: [{ target: 'S4', text: 'add a moon layer' }] } }; };
  const r = await router.route('tell the satellite one to add a moon layer', { rows, projects, call, model: 'sonnet' });
  assert.equal(r.ok, true);
  assert.equal(r.items[0].target.name, 'plumetail');
  assert.deepEqual(r.sessions.map((s) => s.n), [1, 2, 3, 4]);
  assert.match(seen, /tell the satellite one to add a moon layer/);
  assert.match((await router.route('  ', { rows, projects, call })).error, /what you want done/);
  assert.match((await router.route('hi', { rows, projects, call: async () => ({ error: 'the model took too long' }) })).error, /too long/);
  assert.match((await router.route('hi', { rows, projects, call: async () => ({ answer: { items: [] } }) })).error, /could not tell/);
});

test('recentMessages(): the last things said, skipping tool output, reminders and commands', () => {
  const dir = tmpdir('gander-router-');
  const f = path.join(dir, 't.jsonl');
  const L = (o) => JSON.stringify(o);
  fs.writeFileSync(f, [
    '{"partial line cut by the tail read',
    L({ type: 'user', message: { role: 'user', content: 'first ask' } }),
    L({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'first answer' }] } }),
    L({ type: 'user', message: { content: [{ type: 'tool_result', content: 'big output' }] } }),
    L({ type: 'user', message: { content: '<command-name>/clear</command-name>' } }),
    L({ type: 'user', isMeta: true, message: { content: 'meta' } }),
    L({ type: 'user', message: { content: 'make the menu bigger <system-reminder>secret context</system-reminder>' } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done, menu is 20% bigger.' }] } }),
  ].join('\n'));
  const m = router.recentMessages(f, 3);
  assert.deepEqual(m, [
    { who: 'claude', text: 'first answer' },
    { who: 'you', text: 'make the menu bigger' },
    { who: 'claude', text: 'Done, menu is 20% bigger.' },
  ]);
  assert.deepEqual(router.recentMessages('', 3), []);
  assert.deepEqual(router.recentMessages(path.join(dir, 'missing.jsonl'), 3), []);
});

test('planText(): a short read-back for Telegram and voice', () => {
  const cs = router.cards(rows);
  const items = router.toPlan({ items: [{ target: 'S4', text: 'moon <layer>' }, { target: 'S2', text: 'font' }, { target: 'new:crib', text: 'readme' }] }, cs, projects);
  assert.equal(router.planText(items, { html: true }), '<b>plumetail</b> ← moon &lt;layer&gt;\n❓ which window? ← font\nnew session in <b>crib</b> ← readme');
});

test('aboutFolder(): README heading (markdown or HTML) and first sentence; a folder of projects lists its subfolders', () => {
  const dir = tmpdir('gander-about-');
  const a = path.join(dir, 'a'); fs.mkdirSync(a);
  fs.writeFileSync(path.join(a, 'README.md'), '# Plumetail\n\n![badge](x.svg)\n\nRocket launches and everything in Earth orbit on a live 3D globe.\n');
  assert.equal(router.aboutFolder(a), 'Plumetail: Rocket launches and everything in Earth orbit on a live 3D globe.');
  const b = path.join(dir, 'b'); fs.mkdirSync(b);
  fs.writeFileSync(path.join(b, 'README.md'), '<h1 align="center">Gander: a dashboard for Claude Code agents</h1>\n<p>more</p>');
  assert.equal(router.aboutFolder(b), 'Gander: a dashboard for Claude Code agents');
  const c = path.join(dir, 'c'); fs.mkdirSync(c);
  for (const d of ['crib', 'haul', 'node_modules', '.git']) fs.mkdirSync(path.join(c, d));
  assert.equal(router.aboutFolder(c), 'folders: crib, haul');
  assert.equal(router.aboutFolder(''), '');
});
