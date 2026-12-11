'use strict';
// gander_queue_task on a real bridge: off by default, "ask" parks a proposed task
// for the rail, "run" queues it, accept/cancel work, and nothing outside the
// known projects can be queued. The queue is switched off so nothing launches.
const { test, describe, before, after } = require('node:test');
const { tmpdir } = require('./_tmp.js');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function call(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let out = ''; res.on('data', (d) => (out += d));
      res.on('end', () => resolve({ status: res.statusCode, text: out, json: (() => { try { return JSON.parse(out); } catch (_) { return null; } })() }));
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
async function waitUp(port, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if ((await call(port, 'GET', '/api/state')).status === 200) return; } catch (_) {} await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('bridge did not come up');
}
let n = 10;
async function tool(port, name, args) {
  const r = await call(port, 'POST', '/mcp', { jsonrpc: '2.0', id: n++, method: 'tools/call', params: { name, arguments: args } }, { accept: 'application/json, text/event-stream' });
  assert.equal(r.status, 200, r.text);
  return JSON.parse(r.json.result.content[0].text);
}

describe('gander_queue_task: tasks from claude.ai and Claude Duet', () => {
  let child, port, dir, proj;
  before(async () => {
    port = await freePort(); dir = tmpdir('gander-mcpq-');
    proj = path.join(dir, 'shopfront'); fs.mkdirSync(proj);
    fs.writeFileSync(path.join(dir, 'aoc-projects.json'), JSON.stringify({ roots: [], known: [proj] }));
    fs.writeFileSync(path.join(dir, 'q.json'), JSON.stringify({ seq: 1, cfg: { enabled: false, maxSlots: 1 }, items: [] }));
    child = spawn(process.execPath, [path.join(__dirname, '..', 'bridge', 'server.js'), '--port', String(port)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, AOC_QUEUE_FILE: path.join(dir, 'q.json'), GANDER_NO_OPEN: '1', GANDER_SETTINGS: path.join(dir, 'settings.json'), AOC_CONFIG_FILE: path.join(dir, 'aoc-config.json'), AOC_PROJECTS_FILE: path.join(dir, 'aoc-projects.json') },
    });
    child.stdout.resume(); child.stderr.resume();
    await waitUp(port);
  });
  after(() => { try { child.kill(); } catch (_) {} });

  test('off by default: the tool says how to turn it on and queues nothing', async () => {
    assert.equal((await call(port, 'GET', '/api/mcp-config')).json.queueMode, 'off');
    const r = await tool(port, 'gander_queue_task', { project: 'shopfront', goal: 'Fix the checkout total rounding bug in cart.js' });
    assert.match(r.error, /switched off/);
    assert.equal((await call(port, 'GET', '/api/queue')).json.items.length, 0);
  });

  test('ask: lists projects, refuses unknown ones, parks a proposed task for the rail', async () => {
    const set = await call(port, 'POST', '/api/mcp-config', { queueMode: 'ask' });
    assert.equal(set.json.queueMode, 'ask');
    const listed = await tool(port, 'gander_queue_task', {});
    assert.ok(listed.projects.includes('shopfront'), JSON.stringify(listed));
    assert.match((await tool(port, 'gander_queue_task', { project: 'nope-not-here', goal: 'Fix the checkout total rounding bug' })).error, /No project called/);
    assert.match((await tool(port, 'gander_queue_task', { project: 'shopfront', goal: 'fix it' })).error, /full instruction/);

    const r = await tool(port, 'gander_queue_task', { project: 'shopfront', goal: 'Fix the checkout total rounding bug in cart.js', doneWhen: 'npm test passes' });
    assert.equal(r.ok, true); assert.equal(r.status, 'proposed');
    const st = (await call(port, 'GET', '/api/state')).json;
    assert.equal(st.proposals.length, 1);
    assert.equal(st.proposals[0].source, 'claude.ai');
    assert.equal(st.proposals[0].doneWhen, 'npm test passes');
    const ny = (await call(port, 'GET', '/api/datasets/needs_you')).json.rows;
    assert.ok(ny.some((x) => x.kind === 'proposed-task' && x.project === 'shopfront'), JSON.stringify(ny));

    // the rail's Queue it
    const acc = await call(port, 'POST', '/api/queue/action', { id: r.id, action: 'accept' });
    assert.equal(acc.json.item.status, 'queued');
    assert.equal((await call(port, 'GET', '/api/state')).json.proposals.length, 0);
    // and Drop on a second one
    const r2 = await tool(port, 'gander_queue_task', { project: 'shopfront', goal: 'Add a test for the empty-cart total' });
    assert.equal((await call(port, 'POST', '/api/queue/action', { id: r2.id, action: 'cancel' })).json.item.status, 'cancelled');
  });

  test('run: queued straight away, tagged as from claude.ai in the queue dataset', async () => {
    await call(port, 'POST', '/api/mcp-config', { queueMode: 'run' });
    const r = await tool(port, 'gander_queue_task', { project: proj, goal: 'Update the README install steps for Node 24' });
    assert.equal(r.status, 'queued');
    const rows = (await call(port, 'GET', '/api/datasets/queue')).json.rows;
    assert.equal(rows.find((x) => x.id === r.id).source, 'claude.ai');
    await call(port, 'POST', '/api/mcp-config', { queueMode: 'off' });
  });
});
