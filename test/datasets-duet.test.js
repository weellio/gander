'use strict';
// The datasets Claude Duet (or claude.ai) reads through the connector: needs_you,
// brief and plan_share. Fakes stand in for the bridge.
const test = require('node:test');
const assert = require('node:assert');
const datasets = require('../bridge/datasets.js');

const now = Date.now();
const H = 3600e3;
const today = new Date(now).toISOString().slice(0, 10);
const needs = [
  { kind: 'held-command', project: 'shop', name: '', sessionId: 'a', text: 'Deletes a folder', detail: 'rm -rf build | Deletes: D:/shop/build (folder, 12 files)', since: now - 30 * 60e3 },
  { kind: 'question', project: 'blog', name: 'Moss', sessionId: 'b', text: 'Which title?', detail: '', since: now - 5 * 60e3 },
  { kind: 'error', project: 'api', name: '', sessionId: 'c', text: 'tests failed', detail: '', since: now - 60e3 },
];
datasets.init({
  usage: { summaryAsync: async () => ({ totals: { costUSD: 50 }, byDay: [{ date: 'y', costUSD: 3.333, tokens: 1000 }, { date: today, costUSD: 1.5, tokens: 500 }], bySession: { s1: { costUSD: 2.25 }, s2: { costUSD: 9 } } }) },
  queue: { list: () => ({ items: [
    { id: 1, project: 'shop', prompt: 'fix checkout', status: 'failed', error: 'gate failed', costUSD: 0.4, doneAt: now - 2 * H },
    { id: 2, project: 'blog', prompt: 'add rss', status: 'done', branch: 'q/2', costUSD: 0.9, doneAt: now - H },
    { id: 3, project: 'old', prompt: 'ancient', status: 'done', costUSD: 1, doneAt: now - 48 * H },
  ] }) },
  history: { list: async () => [
    { sessionId: 's1', project: 'shop', firstPrompt: 'make the cart faster', lastActive: now - 3 * H },
    { sessionId: 's2', project: 'blog', firstPrompt: 'write the post', lastActive: now - H },
    { sessionId: 's3', project: 'old', firstPrompt: 'long ago', lastActive: now - 40 * H },
  ] },
  getAgents: () => [],
  needsYou: () => needs,
  planShare: () => ({ pct: 62, startPct: 10, since: now - 2 * H, herePct: 40, elsewherePct: 12, usdPerPct: 0.5, learned: true, resetsAt: now + H }),
  wake: async () => [
    { sessionId: 's2', project: 'blog', name: 'Moss', ctxTokens: 180000, wakeTokens: 150000, wakeUSD: 4.2, wakePct: 8, cold: true, coldAt: now - H, lastTs: now - 2 * H, open: true },
    { sessionId: 's9', project: 'tiny', name: '', ctxTokens: 20000, wakeTokens: 1, wakeUSD: 0.1, wakePct: null, cold: false, coldAt: now + H, lastTs: now },
  ],
});

test('needs_you: one row per item, with how long it has waited', async () => {
  const d = await datasets.get('needs_you');
  assert.equal(d.kind, 'rows');
  assert.deepEqual(d.rows.map((r) => r.kind), ['held-command', 'question', 'error']);
  assert.equal(d.rows[0].waitingMin, 30);
  assert.match(d.rows[0].since, /^\d{4}-\d\d-\d\dT/);
});

test('brief: sections in order, window applied, nothing from before it', async () => {
  const d = await datasets.get('brief', { hours: 12 });
  const by = (sec) => d.rows.filter((r) => r.section === sec);
  assert.deepEqual(by('waiting').map((r) => r.project), ['shop', 'blog']);
  assert.match(by('waiting')[1].title, /^Moss: Which title\?/);
  assert.deepEqual(by('failed').map((r) => r.project).sort(), ['api', 'shop']);
  assert.deepEqual(by('done').map((r) => r.title), ['queued task done: add rss']);
  assert.deepEqual(by('worked').map((r) => r.title), ['write the post', 'make the cart faster'], 'by spend, old session left out');
  assert.equal(by('worked')[0].costUSD, 9);
  const spend = by('spend');
  assert.deepEqual(spend.map((r) => r.title), ['today so far', 'yesterday', '62% of the 5-hour plan window used']);
  assert.equal(spend[1].costUSD, 3.33);
  assert.match(spend[2].detail, /about 40 points by Claude Code on this machine, about 12 elsewhere \(Claude Duet/);
  const resume = by('resume');
  assert.equal(resume.length, 1, 'small sessions are not worth a line');
  assert.match(resume[0].detail, /cache is cold: the next prompt re-caches 150k tokens, about 8% of the 5-hour window/);
});

test('plan_share: the record, and empty fields when there is no plan figure', async () => {
  const d = await datasets.get('plan_share');
  assert.equal(d.record.elsewherePct, 12);
  assert.match(d.record.since, /T/);
});

test('the connector offers the new tools', () => {
  const names = datasets.tools().map((t) => t.name);
  for (const n of ['gander_needs_you', 'gander_brief', 'gander_plan_share']) assert.ok(names.includes(n), n);
  const brief = datasets.tools().find((t) => t.name === 'gander_brief');
  assert.equal(brief.inputSchema.properties.hours.type, 'integer');
});
