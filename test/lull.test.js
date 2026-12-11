'use strict';
const test = require('node:test');
const assert = require('node:assert');
const lull = require('../bridge/lull.js');

const C = lull.normalize({});

test('defaults: on, 60 s quiet, 10 min max', () => {
  assert.deepStrictEqual(C, { enabled: true, seconds: 60, maxMinutes: 10 });
  assert.strictEqual(lull.normalize({ lullEnabled: false }).enabled, false);
  assert.strictEqual(lull.normalize({ lullSeconds: 1 }).seconds, 15);
  assert.strictEqual(lull.normalize({ lullMaxMinutes: 999 }).maxMinutes, 60);
});

test('urgent alerts never wait', () => {
  const l = lull.create();
  lull.note(l, 1000);
  for (const k of ['awaiting', 'permission', 'danger', 'runaway', 'error', 'collision']) assert.strictEqual(lull.shouldHold(l, k, C, 2000), false, k);
});

test('low-priority alerts wait while you type, then arrive together', () => {
  const l = lull.create();
  assert.strictEqual(lull.shouldHold(l, 'done', C, 5000), false, 'nobody typing: send at once');
  lull.note(l, 10000);
  assert.strictEqual(lull.shouldHold(l, 'done', C, 20000), true);
  lull.hold(l, { channel: 'desktop', title: 'Gander — ready', message: 'a' }, 20000);
  lull.hold(l, { channel: 'desktop', title: 'Gander — plan limit', message: 'b' }, 30000);
  assert.deepStrictEqual(lull.due(l, C, 60000), [], 'still inside the quiet window');
  const out = lull.due(l, C, 70000);
  assert.strictEqual(out.length, 2);
  assert.deepStrictEqual(lull.due(l, C, 80000), []);
  const one = lull.combineDesktop(out);
  assert.match(one.title, /2 updates/);
  assert.match(one.message, /ready: a · plan limit: b/);
});

test('a held alert never waits past the max, even if you keep typing', () => {
  const l = lull.create();
  lull.note(l, 0);
  lull.hold(l, { channel: 'chat', text: 'x' }, 1000);
  lull.note(l, 10 * 60000);
  assert.deepStrictEqual(lull.due(l, C, 10 * 60000), []);
  assert.strictEqual(lull.due(l, C, 10 * 60000 + 1000).length, 1);
});

test('turning it off releases everything held', () => {
  const l = lull.create();
  lull.note(l, 0);
  lull.hold(l, { channel: 'chat', text: 'x' }, 100);
  assert.strictEqual(lull.due(l, { ...C, enabled: false }, 200).length, 1);
});
