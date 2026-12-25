'use strict';
// test/patterns.test.js — tests for bridge/patterns.js (prompt-habit buckets +
// skill usage). Fixture transcripts are written to a temp dir passed via
// opts.root; never touches the real ~/.claude.

const { test, describe, before, after } = require('node:test');
const { tmpdir } = require('./_tmp.js');   // scratch folders that remove themselves at exit
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const patterns = require('../bridge/patterns.js');

// ---------------------------------------------------------------------------
// classifyPrompt — bucket rules (samples straight from real sessions)
// ---------------------------------------------------------------------------
describe('classifyPrompt', () => {
  test('approval-only turns', () => {
    for (const t of ['yes', 'yes.', 'Yup', 'go', 'go for it', 'do it all.', 'sure', 'ok', 'proceed', 'keep going', 'all of the above', 'build both', 'make it so', '2']) {
      assert.equal(patterns.classifyPrompt(t), 'approval', `"${t}" should be approval`);
    }
  });
  test('keep-alive pokes', () => {
    for (const t of ['still going?', 'did you fall asleep?', 'you there?', 'everything running smoothly?', 'why are you not using multiple agents?', "it's idle, not running,..."]) {
      assert.equal(patterns.classifyPrompt(t), 'keepalive', `"${t}" should be keepalive`);
    }
  });
  test('correction turns', () => {
    for (const t of ["i don't see the change", 'no worky', "i refreshed and opened another browser and still don't see the additions.", "that wasn't run against the stop slop. i can see several emdashes."]) {
      const k = patterns.classifyPrompt(t);
      assert.ok(k === 'correction' || k === 'slop', `"${t}" should be correction-ish, got ${k}`);
    }
  });
  test('pasted errors', () => {
    assert.equal(patterns.classifyPrompt('mazegen.js:13 Uncaught ReferenceError: root is not defined'), 'errpaste');
    assert.equal(patterns.classifyPrompt('PS D:\\Files\\sourcecode\\SEO> run_web.bat : The term is not recognized'), 'errpaste');
    assert.equal(patterns.classifyPrompt('index.html:1 Failed to load resource: net::ERR_FAILED'), 'errpaste');
  });
  test('pasted transcripts (long + timestamped)', () => {
    const long = 'anything useful here? ' + '[0:00] intro stuff [0:05] more stuff [0:12] and more '.repeat(30);
    assert.equal(patterns.classifyPrompt(long), 'paste');
  });
  test('docs / github asks', () => {
    assert.equal(patterns.classifyPrompt('did you update the readme and help modals? and upload to github'), 'docs');
    assert.equal(patterns.classifyPrompt('has it been pushed to github?'), 'docs');
    assert.equal(patterns.classifyPrompt('can you update the FAQ as to why we didn\'t integrate these'), 'docs');
  });
  test('slop + restart asks', () => {
    assert.equal(patterns.classifyPrompt('run your replies through stop slop skill'), 'slop');
    assert.equal(patterns.classifyPrompt('restart the server so i can see the new updates'), 'restart');
  });
  test('normal work prompts are unclassified', () => {
    for (const t of ['make the side bars grow and shrink.', 'level 14 doesn\'t seem right, add a hint button', 'add a suprise me button in the sandbox']) {
      assert.equal(patterns.classifyPrompt(t), null, `"${t}" should be null`);
    }
  });
  test('a long goal prompt starting with yes is not approval', () => {
    assert.equal(patterns.classifyPrompt('yes lets run some tests and find a solution that will make this a useful addition'), null);
  });
});

// ---------------------------------------------------------------------------
// userText / isInjected — typed-by-a-human filtering
// ---------------------------------------------------------------------------
describe('typed-prompt filtering', () => {
  test('userText reads string and block content, ignores tool_result blocks', () => {
    assert.equal(patterns.userText({ content: ' hi ' }), 'hi');
    assert.equal(patterns.userText({ content: [{ type: 'text', text: 'a' }, { type: 'tool_result', content: 'noise' }] }), 'a');
    assert.equal(patterns.userText({ content: [{ type: 'tool_result', content: 'noise' }] }), '');
  });
  test('isInjected drops harness messages', () => {
    for (const t of ['<task-notification> x', '<system-reminder>y', 'This session is being continued from a previous conversation', '[Request interrupted by user]']) {
      assert.ok(patterns.isInjected(t), t);
    }
    assert.ok(!patterns.isInjected('normal prompt'));
  });
});

// ---------------------------------------------------------------------------
// scan — end-to-end over a fixture transcript tree
// ---------------------------------------------------------------------------
describe('scan', () => {
  let root;
  before(() => {
    root = tmpdir('gander-patterns-');
    const dir = path.join(root, 'd--proj-alpha');
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    const L = (o) => JSON.stringify(o);
    const lines = [
      L({ type: 'user', cwd: 'D:/proj/alpha', timestamp: now, message: { role: 'user', content: 'build me a parser for the config' } }),
      L({ type: 'user', timestamp: now, message: { role: 'user', content: 'yes' } }),
      L({ type: 'user', timestamp: now, message: { role: 'user', content: 'still going?' } }),
      L({ type: 'user', timestamp: now, message: { role: 'user', content: "i don't see the change" } }),
      L({ type: 'user', timestamp: now, message: { role: 'user', content: '<task-notification> agent done </task-notification>' } }),
      L({ type: 'user', timestamp: now, isMeta: true, message: { role: 'user', content: 'meta noise' } }),
      L({ type: 'user', timestamp: now, message: { role: 'user', content: '<command-name>/stop-slop</command-name> <command-args>x</command-args>' } }),
      L({ type: 'assistant', timestamp: now, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'make-game' } }] } }),
      L({ type: 'assistant', timestamp: now, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }),
    ];
    fs.writeFileSync(path.join(dir, 'sess1.jsonl'), lines.join('\n') + '\n');
  });
  after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });

  test('counts typed prompts only and buckets them', async () => {
    const r = await patterns.scan({ days: 30, root, cachePath: path.join(root, 'cache0.json') });
    assert.equal(r.totals.prompts, 4, 'typed prompts: goal + yes + poke + correction');
    const by = Object.fromEntries(r.buckets.map((b) => [b.key, b.count]));
    assert.equal(by.approval, 1);
    assert.equal(by.keepalive, 1);
    assert.equal(by.correction, 1);
  });
  test('skill usage counts Skill tool calls and /commands, with lastUsed', async () => {
    const r = await patterns.scan({ days: 30, root, cachePath: path.join(root, 'cache0.json') });
    assert.equal(r.skillUsage['make-game'].count, 1);
    assert.equal(r.skillUsage['stop-slop'].count, 1);
    assert.ok(r.skillUsage['make-game'].lastUsed > 0);
    assert.ok(!r.skillUsage['ls'], 'plain Bash tool calls are not skills');
  });
  test('buckets carry pct + samples; suggestions stay quiet on tiny data', async () => {
    const r = await patterns.scan({ days: 30, root, cachePath: path.join(root, 'cache0.json') });
    const ap = r.buckets.find((b) => b.key === 'approval');
    assert.equal(ap.pct, 25);
    assert.equal(ap.samples.length, 1);
    assert.ok(Array.isArray(r.suggestions));
  });
  test('incremental cache: unchanged files are not re-parsed; changed files are', async () => {
    const cachePath = path.join(root, 'cache.json');
    const a = await patterns.scan({ days: 30, root, cachePath });
    assert.equal(a.totals.parsed, 1, 'cold scan parses the file');
    const b = await patterns.scan({ days: 30, root, cachePath });
    assert.equal(b.totals.parsed, 0, 'warm scan re-parses nothing');
    assert.equal(b.totals.prompts, a.totals.prompts, 'cached counts identical');
    assert.deepEqual(b.buckets, a.buckets, 'cached buckets identical');
    // append a prompt -> that file (and only that file) re-parses, counts update
    const p = path.join(root, 'd--proj-alpha', 'sess1.jsonl');
    fs.appendFileSync(p, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'go' } }) + '\n');
    const c = await patterns.scan({ days: 30, root, cachePath });
    assert.equal(c.totals.parsed, 1, 'only the changed file re-parses');
    assert.equal(c.totals.prompts, a.totals.prompts + 1);
    assert.equal(c.buckets.find((x) => x.key === 'approval').count, 2, 'new "go" lands in approval');
  });
  test('cache survives a fresh process (reads back from disk)', async () => {
    const cachePath = path.join(root, 'cache2.json');
    await patterns.scan({ days: 30, root, cachePath });
    assert.ok(fs.existsSync(cachePath), 'cache file written');
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.equal(raw.v, 2);
    assert.ok(Object.keys(raw.files).length >= 1, 'per-file entries persisted');
  });
  test('ignores files older than the window', async () => {
    const cachePath = path.join(root, 'cache0.json');
    const beforeCount = (await patterns.scan({ days: 30, root, cachePath })).totals.prompts;
    const old = path.join(root, 'd--proj-old');
    fs.mkdirSync(old, { recursive: true });
    const p = path.join(old, 'old.jsonl');
    fs.writeFileSync(p, JSON.stringify({ type: 'user', message: { role: 'user', content: 'yes' } }) + '\n');
    const past = new Date(Date.now() - 90 * 86400e3);
    fs.utimesSync(p, past, past);
    const r = await patterns.scan({ days: 30, root, cachePath });
    assert.equal(r.totals.prompts, beforeCount, 'old transcript must not be scanned');
  });
});

// ---------------------------------------------------------------------------
// skill runs — cost, active time and actions per run; split at the last edit
// ---------------------------------------------------------------------------
describe('skill runs', () => {
  let root, r;
  const T0 = Date.now() - 2 * 3600e3;
  const at = (min) => new Date(T0 + min * 60e3).toISOString();
  // 1M input tokens on Opus 5.5 = $4; 1M output = $20
  const usageLine = (min, id, tools, extra) => JSON.stringify({ type: 'assistant', timestamp: at(min), requestId: id, ...(extra || {}),
    message: { id, role: 'assistant', model: 'claude-opus-5-5', usage: { input_tokens: 1000000, output_tokens: 0 },
      content: tools.map((name, i) => ({ type: 'tool_use', id: `${id}-t${i}`, name, input: name === 'Skill' ? { skill: 'ship-it' } : {} })) } });
  before(async () => {
    root = tmpdir('gander-skillruns-');
    const dir = path.join(root, 'd--proj-beta');
    fs.mkdirSync(path.join(dir, 'sess2', 'subagents'), { recursive: true });
    const L = (o) => JSON.stringify(o);
    const lines = [
      L({ type: 'user', cwd: 'D:/proj/beta', timestamp: at(0), message: { role: 'user', content: 'ship this' } }),
      usageLine(1, 'r1', ['Skill']),                         // run 1 starts here; the Skill call itself is not an action
      usageLine(2, 'r2', ['Bash', 'Read']),
      usageLine(2, 'r2', ['Bash', 'Read']),                  // streamed copy of the same request: counted once
      L({ type: 'user', timestamp: at(3), toolUseResult: { agentId: 'abc123', status: 'completed' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r2-t0', content: 'ok' }] } }),
      usageLine(40, 'r3', ['Edit']),                         // 37-minute idle gap: not counted as active time
      L({ type: 'user', timestamp: at(41), message: { role: 'user', content: '<task-notification> agent done </task-notification>' } }),
      L({ type: 'user', timestamp: at(42), message: { role: 'user', content: 'thanks, now the readme' } }),   // typed prompt ends run 1
      usageLine(43, 'r4', ['Bash']),                         // not in any run
      L({ type: 'user', timestamp: at(50), message: { role: 'user', content: '<command-name>/ship-it</command-name>' } }),   // run 2
      usageLine(51, 'r5', ['Bash']),
      usageLine(53, 'r6', []),
    ];
    fs.writeFileSync(path.join(dir, 'sess2.jsonl'), lines.join('\n') + '\n');
    // the sub-agent: one request ($4) with two tool calls
    fs.writeFileSync(path.join(dir, 'sess2', 'subagents', 'agent-abc123.jsonl'),
      JSON.stringify({ type: 'assistant', timestamp: at(2), requestId: 's1', message: { id: 's1', model: 'claude-opus-5-5', usage: { input_tokens: 1000000, output_tokens: 0 }, content: [{ type: 'tool_use', id: 'a1', name: 'Grep', input: {} }, { type: 'tool_use', id: 'a2', name: 'Read', input: {} }] } }) + '\n');
    r = await patterns.scan({ days: 30, root, cachePath: path.join(root, 'cache.json') });
  });
  after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });

  test('a run lasts until the next typed prompt, and a /command starts one too', () => {
    const runs = r.skillUsage['ship-it'].runs;
    assert.equal(runs.length, 2);
    assert.equal(r.skillUsage['ship-it'].count, 2);
  });
  test('run 1: cost includes its sub-agent, streamed copies count once', () => {
    const [one] = r.skillUsage['ship-it'].runs;
    // r2 + r3 = $8 on the main thread, + $4 in the sub-agent. r1 (the request that
    // called the skill) answers the prompt before it; r4 comes after the next prompt.
    assert.equal(one.usd, 12);
  });
  test('run 1: actions skip the Skill call and include sub-agent tool calls', () => {
    const [one] = r.skillUsage['ship-it'].runs;
    assert.equal(one.a, 2 + 1 + 2);   // Bash+Read, Edit, then Grep+Read in the sub-agent
  });
  test('run 1: idle gaps over 5 minutes are not active time', () => {
    const [one] = r.skillUsage['ship-it'].runs;
    // 1→2 (1 min) + 2→3 (1 min) + 3→40 idle + 40→41 (1 min) = 3 minutes
    assert.equal(one.ms, 3 * 60e3);
  });
  test('perRun gives medians and a total', () => {
    const pr = r.skillUsage['ship-it'].perRun;
    assert.equal(pr.runs, 2);
    assert.equal(pr.totalUsd, 12 + 8);
    assert.equal(pr.usd, 10);           // median of 12 and 8
    assert.equal(pr.minutes, 3);        // both runs: 3 active minutes
  });
  test('splitAtEdit compares runs before and after the file changed', () => {
    const runs = r.skillUsage['ship-it'].runs;
    const se = patterns.splitAtEdit(runs, T0 + 45 * 60e3);
    assert.equal(se.before.runs, 1);
    assert.equal(se.before.usd, 12);
    assert.equal(se.after.runs, 1);
    assert.equal(se.after.usd, 8);
    assert.equal(patterns.splitAtEdit(runs, 0), null, 'no edit date, no split');
    assert.equal(patterns.splitAtEdit(runs, Date.now() + 1000).after, null, 'edited after every run: nothing since');
  });
  test('runStats is null for no runs', () => {
    assert.equal(patterns.runStats([]), null);
  });
});
