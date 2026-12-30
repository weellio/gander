'use strict';
// bridge/peers.js — Claude Code's session registry + cross-session inbox delivery.
const os = require('node:os');
const { tmpdir } = require('./_tmp.js');   // scratch folders that remove themselves at exit
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const dir = tmpdir('gander-peers-');
process.env.GANDER_SESSIONS_DIR = dir;

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const peers = require('../bridge/peers');

const pipeName = () => (process.platform === 'win32' ? '\\\\.\\pipe\\gander-test-' + process.pid + '-' + Date.now() : path.join(dir, 'inbox-' + Date.now() + '.sock'));

describe('peers', () => {
  test('reads the registry (one <pid>.json per running session) and ignores junk', () => {
    fs.writeFileSync(path.join(dir, '4242.json'), JSON.stringify({ pid: 4242, sessionId: 'S-1', cwd: 'C:\\p\\alpha', name: 'alpha-9f', kind: 'interactive', entrypoint: 'claude-vscode', messagingSocketPath: '\\\\.\\pipe\\LOCAL\\cc-msg-abc' }));
    fs.writeFileSync(path.join(dir, '4242.deadbeef.key'), '{"peerToken":"x"}');
    fs.writeFileSync(path.join(dir, 'notes.json'), '{"sessionId":"nope"}');
    fs.writeFileSync(path.join(dir, '99.json'), 'not json');
    const list = peers.readRegistry(0);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'alpha-9f');
    assert.equal(list[0].pid, 4242);
    assert.equal(peers.bySession('S-1').cwd, 'C:\\p\\alpha');
    assert.equal(peers.byName('alpha-9f').sessionId, 'S-1');
    assert.equal(peers.bySession('missing'), null);
  });

  test('envelope matches the captured wire format', () => {
    const e = peers.envelope('hello\nworld', 'gander');
    assert.equal(e.msgV, 1);
    assert.equal(e.type, 'user');
    assert.equal(e.priority, 'next');
    assert.equal(e.from, 'gander');
    assert.match(e.msg_id, /^[0-9a-f-]{36}$/);
    assert.equal(e.message.role, 'user');
    assert.equal(e.message.content, '<cross-session-message from="gander" from-name="gander">\nhello\nworld\n</cross-session-message>');
  });

  test('canDeliver needs a socket, and on Windows the session\'s own token', () => {
    assert.equal(peers.canDeliver('S-unknown'), false);
    peers.learn('S-2', '\\\\.\\pipe\\LOCAL\\cc-msg-s2', '');
    assert.equal(peers.canDeliver('S-2'), process.platform !== 'win32');
    peers.learn('S-2', '\\\\.\\pipe\\LOCAL\\cc-msg-s2', 'tok-2');
    assert.equal(peers.canDeliver('S-2'), true);
    // a later hook without the token must not erase the one we have
    peers.learn('S-2', '\\\\.\\pipe\\LOCAL\\cc-msg-s2', '');
    assert.equal(peers.sessionTokens.get('S-2').token, 'tok-2');
  });

  test('deliver: auth line first, then one JSON envelope line, resolves ok', async () => {
    const sock = pipeName();
    let got = '';
    const srv = net.createServer((c) => { c.on('data', (d) => (got += d)); });
    await new Promise((r) => srv.listen(sock, r));
    try {
      peers.learn('S-3', sock, 'tok-3');
      const r = await peers.deliver('S-3', 'reply from the rail', { fromName: 'gander' });
      assert.equal(r.ok, true);
      const lines = got.trim().split('\n');
      assert.equal(lines.length, 2);
      assert.deepEqual(JSON.parse(lines[0]), { type: 'auth', token: 'tok-3' });
      const env = JSON.parse(lines[1]);
      assert.equal(env.type, 'user');
      assert.match(env.message.content, /reply from the rail/);
    } finally { srv.close(); }
  });

  test('deliver: unreachable inbox → error (caller falls back to the queued channel)', async () => {
    peers.learn('S-4', pipeName(), 'tok-4');
    const r = await peers.deliver('S-4', 'x', { timeoutMs: 1500 });
    assert.ok(r.error);
  });

  test('deliver: unknown session → error', async () => {
    const r = await peers.deliver('S-none', 'x');
    assert.match(r.error, /no inbox/);
  });

  test('openSessions: interactive sessions whose process is alive (a crash leaves its file behind)', () => {
    fs.writeFileSync(path.join(dir, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: 'S-open', cwd: 'C:\\p\\beta', kind: 'interactive', status: 'idle', updatedAt: 123 }));
    fs.writeFileSync(path.join(dir, '99999996.json'), JSON.stringify({ pid: 99999996, sessionId: 'S-crashed', cwd: 'C:\\p\\gamma', kind: 'interactive' }));
    fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ pid: process.pid, sessionId: 'S-sdk', cwd: 'C:\\p\\delta', kind: 'sdk' }));
    peers.readRegistry(0);
    const ids = peers.openSessions().map((p) => p.sessionId);
    assert.ok(ids.includes('S-open'), ids.join(','));
    assert.ok(!ids.includes('S-crashed') && !ids.includes('S-sdk'), ids.join(','));
    const open = peers.openSessions().find((p) => p.sessionId === 'S-open');
    assert.equal(open.status, 'idle');
    assert.equal(open.updatedAt, 123);
  });

  test('a token is dropped once the session reopens on a new socket', () => {
    fs.writeFileSync(path.join(dir, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: 'S-re', kind: 'interactive', messagingSocketPath: 'sock-old' }));
    peers.readRegistry(0);
    peers.learn('S-re', 'sock-old', 'tok-old');
    assert.equal(peers.canDeliver('S-re'), true);
    fs.writeFileSync(path.join(dir, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: 'S-re', kind: 'interactive', messagingSocketPath: 'sock-new' }));
    peers.readRegistry(0);
    assert.equal(peers.canDeliver('S-re'), process.platform !== 'win32', 'the old token belongs to the closed process');
    peers.learn('S-re', 'sock-new', '');
    assert.equal(peers.sessionTokens.get('S-re').token, '', 'a new socket never inherits the old token');
  });

  test('tokens survive a bridge restart through the store, trimmed to open sessions', () => {
    const store = path.join(dir, 'inbox-store.json');
    fs.writeFileSync(path.join(dir, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: 'S-keep', kind: 'interactive', messagingSocketPath: 'sock-k' }));
    peers.readRegistry(0);
    peers.persistTo(store);
    peers.learn('S-keep', 'sock-k', 'tok-k');
    const saved = JSON.parse(fs.readFileSync(store, 'utf8'));
    assert.equal(saved['S-keep'].token, 'tok-k');
    assert.equal(saved['S-2'], undefined, 'S-2 is not open, so it is not kept');
    peers.sessionTokens.clear();
    peers.persistTo(store);
    assert.equal(peers.sessionTokens.get('S-keep').token, 'tok-k');
    assert.equal(peers.canDeliver('S-keep'), true);
    peers.persistTo('');
  });
});
