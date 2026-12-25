'use strict';
// Dr. Goose's checkup on a real bridge: the checkup lists memory folders, a fix
// backs files up first, and folders Gander does not know are refused.
const { test, describe, before, after } = require('node:test');
const { tmpdir } = require('./_tmp.js');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
function call(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
      let out = ''; res.on('data', (d) => (out += d));
      res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(out); } catch (_) { return null; } })() }));
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
async function waitUp(port, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if ((await call(port, 'GET', '/api/state')).status === 200) return; } catch (_) {} await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('bridge did not come up');
}

describe('Dr. Goose checkup routes', () => {
  let child, port, dir, mem, backups;
  before(async () => {
    port = await freePort(); dir = tmpdir('gander-checkup-');
    mem = path.join(dir, 'home', '.claude', 'projects', 'demo', 'memory');
    fs.mkdirSync(mem, { recursive: true });
    fs.writeFileSync(path.join(mem, 'MEMORY.md'), '- [A](a_note.md)\n- [B](b.md)\n');
    fs.writeFileSync(path.join(mem, 'a_note.md'), '---\nname: a_note\ndescription: a\n---\n');
    fs.writeFileSync(path.join(mem, 'b.md'), '---\nname: b\ndescription: b\n---\nsee [[a-note]]\n');
    backups = path.join(dir, 'backups');
    fs.writeFileSync(path.join(dir, 'aoc-projects.json'), JSON.stringify({ roots: [], known: [] }));
    child = spawn(process.execPath, [path.join(__dirname, '..', 'bridge', 'server.js'), '--port', String(port)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GANDER_NO_OPEN: '1', GANDER_MEMORY_HOME: path.join(dir, 'home'), AOC_BACKUP_DIR: backups, GANDER_SETTINGS: path.join(dir, 'settings.json'), AOC_CONFIG_FILE: path.join(dir, 'aoc-config.json'), AOC_PROJECTS_FILE: path.join(dir, 'aoc-projects.json'), AOC_QUEUE_FILE: path.join(dir, 'q.json') },
    });
    child.stdout.resume(); child.stderr.resume();
    await waitUp(port);
  });
  after(() => { try { child.kill(); } catch (_) {} });

  test('the checkup has the Gander group and the memory folder, with a summary', async () => {
    const r = await call(port, 'GET', '/api/checkup');
    assert.equal(r.status, 200);
    assert.equal(r.json.groups[0].title, 'Gander');
    const g = r.json.groups.find((x) => x.folder && x.folder.toLowerCase() === mem.toLowerCase());
    assert.ok(g, 'memory folder listed');
    const wl = g.checks.find((c) => c.id === 'mem-wikilinks');
    assert.equal(wl.fix, 'fix-wikilinks');
    assert.equal(r.json.summary.total, r.json.groups.reduce((s, x) => s + x.checks.length, 0));
  });

  test('due is true until seen, then false; off turns it off', async () => {
    assert.equal((await call(port, 'GET', '/api/checkup/due')).json.due, true);
    await call(port, 'POST', '/api/checkup/seen', {});
    assert.equal((await call(port, 'GET', '/api/checkup/due')).json.due, false);
    await call(port, 'POST', '/api/app-config', { checkupEvery: 'off' });
    const d = (await call(port, 'GET', '/api/checkup/due')).json;
    assert.equal(d.every, 'off'); assert.equal(d.due, false);
  });

  test('fix refuses unknown folders and unknown fixes', async () => {
    assert.equal((await call(port, 'POST', '/api/checkup/fix', { folder: dir, fix: 'fix-wikilinks' })).status, 400);
    assert.equal((await call(port, 'POST', '/api/checkup/fix', { folder: mem, fix: 'rm-rf' })).status, 400);
    assert.match(fs.readFileSync(path.join(mem, 'b.md'), 'utf8'), /\[\[a-note\]\]/, 'nothing changed');
  });

  test('fix links rewrites the note, keeps a backup, and returns a fresh checkup', async () => {
    const r = await call(port, 'POST', '/api/checkup/fix', { folder: mem, fix: 'fix-wikilinks' });
    assert.equal(r.status, 200);
    assert.equal(r.json.fixed, 1);
    assert.match(fs.readFileSync(path.join(mem, 'b.md'), 'utf8'), /\[\[a_note\]\]/);
    assert.ok(r.json.backupDir.startsWith(backups));
    assert.match(fs.readFileSync(path.join(r.json.backupDir, 'b.md'), 'utf8'), /\[\[a-note\]\]/);
    const g = r.json.checkup.groups.find((x) => x.folder && x.folder.toLowerCase() === mem.toLowerCase());
    assert.equal(g.checks.find((c) => c.id === 'mem-wikilinks').status, 'ok');
  });
});
