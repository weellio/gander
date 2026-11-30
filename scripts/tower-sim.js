#!/usr/bin/env node
// A pretend multi-agent run, to watch sub-agents in the Tower (or any view).
// Three sessions start, each spawns sub-agents (some spawn their own), they work with real-looking
// tool lines (so trains and steam signals fire), one errors, one asks for you, then they finish.
//
//   node scripts/tower-sim.js                 run for 4 minutes
//   node scripts/tower-sim.js --seconds 600   run longer
//   node scripts/tower-sim.js --clear         remove every pretend agent
const http = require('http');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const PORT = +arg('port', 3131), SECONDS = +arg('seconds', 240), CLEAR = process.argv.includes('--clear');

function ev(body) {
  return new Promise((done) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/event', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, timeout: 3000 }, (res) => { res.resume(); res.on('end', done); });
    req.on('error', done); req.on('timeout', () => { req.destroy(); done(); });
    req.end(data);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

const SESSIONS = [
  { id: 'sim-atlas', name: 'sim-atlas', kids: 6 },
  { id: 'sim-harbor', name: 'sim-harbor', kids: 4 },
  { id: 'sim-kiln', name: 'sim-kiln', kids: 2 },
];
const ROLES = ['Explore', 'general-purpose', 'Plan', 'security-auditor', 'code-reviewer', 'test-runner'];
// [state, log line]. The tool named first is what the Tower reads: lever, spyglass, web, tools, network.
const WORK = [
  ['reading', 'Read src/server.js'], ['reading', 'Read docs/ARCHITECTURE.md'], ['reading', 'Grep "upsert\(" in bridge/'], ['reading', 'Glob web/src/**/*.svelte'],
  ['coding', 'Edit web/src/lib/stores.js'], ['coding', 'Write test/route.test.js'], ['coding', 'Bash npm run build'], ['coding', 'Bash node scripts/migrate.js'],
  ['testing', 'Bash node --test test/'], ['testing', 'Bash npx playwright test'],
  ['thinking', 'planning the next change'], ['thinking', 'weighing two fixes'],
  ['reading', 'WebSearch three.js instancing limits'], ['reading', 'WebFetch https://example.com/docs'],
  ['coding', 'mcp__docs__query the release notes'], ['coding', 'mcp__tracker__list open issues'],
  ['coding', 'Bash curl -s https://example.com/health'], ['coding', 'Bash npm install'], ['coding', 'Bash git push origin main'],
];
const allIds = () => { const out = []; for (const s of SESSIONS) { out.push(s.id); for (let i = 0; i < s.kids; i++) { out.push(`${s.id}-w${i}`); out.push(`${s.id}-w${i}-a`); } } return out; };

async function clear() {
  for (const s of SESSIONS) await ev({ agentId: s.id, root: false });
  for (const id of allIds().reverse()) await ev({ agentId: id, remove: true, force: true });
  console.log('[sim] cleared');
}

async function main() {
  if (CLEAR) return clear();
  const live = new Map();               // id -> { parent, project }
  const spawn = async (id, parent, project, name) => { live.set(id, { parent, project }); await ev({ agentId: id, name, parentId: parent, project, state: 'spawning', log: 'starting up' }); };
  const finish = async (id) => { await ev({ agentId: id, state: 'done', log: 'task complete' }); live.delete(id); setTimeout(() => ev({ agentId: id, remove: true }), 6000); };

  console.log(`[sim] ${SESSIONS.length} sessions for ${SECONDS} s. Open the Tower view. Ctrl+C stops; --clear removes.`);
  for (const s of SESSIONS) { await ev({ agentId: s.id, name: s.name, root: true, project: s.name, sessionId: s.id + '-session', state: 'thinking', log: 'reading the request' }); await sleep(1500); }

  const end = Date.now() + SECONDS * 1000;
  let tick = 0, errored = false, asked = false;
  while (Date.now() < end) {
    tick++;
    const left = (end - Date.now()) / 1000, winding = left < 35;
    for (const s of SESSIONS) {
      const mine = [...live.keys()].filter((k) => live.get(k).project === s.name);
      // the session hands out work, one sub-agent every few beats, until its team is full
      const slot = [...Array(s.kids).keys()].map((i) => `${s.id}-w${i}`).find((id) => !live.has(id));
      if (!winding && slot && Math.random() < 0.3) { await ev({ agentId: s.id, state: 'spawning', log: 'Agent hand off a task' }); await spawn(slot, s.id, s.name, pick(ROLES)); continue; }
      // a busy sub-agent sometimes brings in a helper of its own
      const boss = pick(mine.filter((k) => /-w\d+$/.test(k) && !live.has(k + '-a')));
      if (!winding && boss && Math.random() < 0.08) { await ev({ agentId: boss, state: 'spawning', log: 'Agent split the search' }); await spawn(boss + '-a', boss, s.name, pick(ROLES)); continue; }
      if (!mine.length) { const [st, log] = pick(WORK); await ev({ agentId: s.id, state: st, log }); continue; }
      const id = pick(mine);
      if (winding || Math.random() < 0.07) { if (!live.has(id + '-a')) await finish(id); continue; }
      const [st, log] = pick(WORK);
      await ev({ agentId: id, state: st, log });
      if (Math.random() < 0.3) { const [st2, log2] = pick(WORK); await ev({ agentId: s.id, state: st2, log: log2 }); }
    }
    if (!errored && tick === 25) { errored = true; const id = pick([...live.keys()]); if (id) { await ev({ agentId: id, state: 'error', log: 'Bash node --test test/  (3 failing)' }); console.log('[sim] error in', id); } }
    if (!asked && tick === 45) { asked = true; await ev({ agentId: SESSIONS[1].id, state: 'awaiting', log: 'waiting for your answer', awaitMsg: 'Deploy to staging?' }); console.log('[sim] sim-harbor asks for you'); await sleep(12000); await ev({ agentId: SESSIONS[1].id, state: 'thinking', log: 'carrying on' }); }
    await sleep(900);
  }
  for (const id of [...live.keys()].sort((a, b) => b.length - a.length)) await finish(id);
  for (const s of SESSIONS) await ev({ agentId: s.id, state: 'done', log: 'all work merged' });
  console.log('[sim] finished. The three sessions stay as done towers. Remove them: node scripts/tower-sim.js --clear');
}
main();
