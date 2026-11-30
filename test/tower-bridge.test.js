'use strict';
// 🏙 The Tower on a real bridge: hook events become rooms in the day log, and
// /api/tower hands the day back with nothing private in it.
const { test, describe, before, after } = require('node:test');
const { tmpdir } = require('./_tmp.js');
const assert = require('node:assert');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function call(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
      let out = '';
      res.on('data', (d) => (out += d));
      res.on('end', () => { let json = null; try { json = JSON.parse(out || 'null'); } catch (_) {} resolve({ status: res.statusCode, json, text: out }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
async function waitUp(port, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await call(port, 'GET', '/api/state'); if (r.status === 200) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('bridge did not come up');
}

describe('the tower day log on a real bridge', () => {
  let child, port, out = '';
  const ev = (body) => call(port, 'POST', '/api/event', body);
  before(async () => {
    port = await freePort();
    const dir = tmpdir('gander-tower-');
    child = spawn(process.execPath, [path.join(__dirname, '..', 'bridge', 'server.js'), '--port', String(port)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, AOC_QUEUE_FILE: path.join(dir, 'q.json'), AOC_REGISTRY_FILE: path.join(dir, 'reg.json'), GANDER_NO_OPEN: '1', GANDER_NO_NUDGE: '1', GANDER_NO_AUTOSTART: '1', GANDER_NO_BACKFILL: '1',
        GANDER_SETTINGS: path.join(dir, 'settings.json'), AOC_CONFIG_FILE: path.join(dir, 'aoc-config.json'), AOC_PROJECTS_FILE: path.join(dir, 'aoc-projects.json'),
        AOC_SOURCES_FILE: path.join(dir, 'sources.json'), AOC_TG_LOG_FILE: path.join(dir, 'tg.json'), AOC_DAYLOG_FILE: path.join(dir, 'daylog.json') },
    });
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    await waitUp(port);
  });
  after(() => { try { child.kill(); } catch (_) {} });

  test('a fresh bridge with its own registry file starts with an empty skyline', async () => {
    const r = await call(port, 'GET', '/api/tower');
    assert.equal(r.status, 200, out);
    assert.ok(r.json.ok);
    assert.match(r.json.day, /^\d{4}-\d\d-\d\d$/);
    assert.equal(r.json.day, r.json.today);
    assert.deepEqual(r.json.rooms, [], 'the scratch registry keeps the real floor out of test bridges');
  });

  test('events become rooms: a hall for the session, a room for the sub-agent, steps on each change', async () => {
    await ev({ agentId: 'sess:t1', name: 'web-shop', project: 'web-shop', sessionId: 't1', root: true, state: 'thinking' });
    await ev({ agentId: 'sess:t1', state: 'reading', log: 'Read src/SECRETFILE.js' });
    await ev({ agentId: 'sess:t1', state: 'spawning', log: 'Task explore' });
    await ev({ agentId: 'agent:k1', name: 'Explore', parentId: 'sess:t1', project: 'web-shop', sessionId: 't1', state: 'thinking' });
    await ev({ agentId: 'agent:k1', state: 'reading', log: 'WebFetch https://example.com/SECRETPATH' });
    await ev({ agentId: 'sess:t1', state: 'coding', log: 'Bash git push origin main' });
    await ev({ agentId: 'agent:k1', state: 'done' });
    const d = (await call(port, 'GET', '/api/tower')).json;
    const root = d.rooms.find((r) => r.id === 'sess:t1'), kid = d.rooms.find((r) => r.id === 'agent:k1');
    assert.ok(root && kid, JSON.stringify(d.rooms));
    assert.ok(root.root && root.project === 'web-shop');
    assert.deepEqual(root.s.map((x) => x[1]), ['thinking', 'reading', 'spawning', 'running'], 'a shell command reads as running');
    assert.equal(kid.parentId, 'sess:t1');
    assert.equal(kid.name, 'Explore');
    assert.deepEqual(kid.s.map((x) => x[1]), ['thinking', 'searching', 'done'], 'a web fetch reads as searching');
    assert.deepEqual(kid.g.map((x) => x[1]), ['w']);
    assert.deepEqual(root.g.map((x) => x[1]), ['n']);
    assert.equal(root.tools, 3);
    assert.ok(d.events.some((e) => e[1] === 'ship' && e[2] === 'sess:t1'));
    assert.ok(d.days.some((x) => x.day === d.day && x.rooms >= 2 && x.sessions >= 1));
  });

  test('what comes back is safe to post: no argument, path or URL from the log lines (a bare command word such as "git push" is kept as the call name)', async () => {
    const text = (await call(port, 'GET', '/api/tower')).text;
    assert.ok(!/SECRET|example\.com|origin|https?:|src\//.test(text), text.slice(0, 400));
  });

  test('a removed sub-agent gets an end time; the session stays', async () => {
    await ev({ agentId: 'agent:k1', remove: true });
    const d = (await call(port, 'GET', '/api/tower')).json;
    assert.ok(d.rooms.find((r) => r.id === 'agent:k1').endAt > 0);
    assert.equal(d.rooms.find((r) => r.id === 'sess:t1').endAt, undefined);
  });

  test('another day is empty, a nonsense day falls back to today, backfill can be switched off', async () => {
    assert.deepEqual((await call(port, 'GET', '/api/tower?day=2001-01-01')).json.rooms, []);
    const bad = (await call(port, 'GET', '/api/tower?day=../../etc')).json;
    assert.equal(bad.day, bad.today);
    const bf = (await call(port, 'GET', '/api/tower?backfill=1')).json;
    assert.equal(bf.added, 0);
    assert.ok(bf.rooms.length >= 2);
  });
});
