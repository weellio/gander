'use strict';
// Dr. Goose's memory checks (bridge/memhealth.js) on throwaway memory folders.
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpdir } = require('./_tmp.js');
const mh = require('../bridge/memhealth.js');

const note = (name, desc, body = '') => `---\nname: ${name}\ndescription: ${desc}\n---\n\n${body}\n`;
// "—" saved as UTF-8, read back as Windows-1252, saved again
const garble = (s) => Buffer.from(s, 'utf8').toString('latin1').replace(/\u0080|\u0094/g, (c) => ({ '\u0080': '€', '\u0094': '”' })[c]);
const byId = (checks) => Object.fromEntries(checks.map((c) => [c.id, c]));

function folder(files) {
  const dir = tmpdir('gander-mem-');
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  return dir;
}

describe('memhealth', () => {
  test('repairGarbled turns mojibake back into the characters it was', () => {
    const bad = garble('a — b → c');
    assert.notEqual(bad, 'a — b → c');
    const r = mh.repairGarbled(bad);
    assert.equal(r.text, 'a — b → c');
    assert.equal(r.fixed, 2);
    assert.equal(mh.repairGarbled('café — plain').fixed, 0, 'real accents are left alone');
  });

  test('a healthy folder is all ok', () => {
    const dir = folder({
      'MEMORY.md': '# Index\n- [A](a.md) — first\n- [B](b.md) — second\n',
      'a.md': note('a', 'first note', 'see [[b]]'),
      'b.md': note('b', 'second note', 'see [[a]]'),
    });
    const c = byId(mh.checkFolder(dir));
    for (const id of ['mem-index-size', 'mem-garbled', 'mem-index-links', 'mem-wikilinks', 'mem-big-notes', 'mem-frontmatter']) assert.equal(c[id].status, 'ok', id + ': ' + c[id].detail);
    assert.equal(c['mem-index-size'].folder, dir);
  });

  test('an index past 200 lines fails and names the headings that are lost', () => {
    const lines = ['# Index'];
    for (let i = 0; i < 205; i++) lines.push(`- line ${i}`);
    lines.push('## Lost section');
    const c = byId(mh.checkFolder(folder({ 'MEMORY.md': lines.join('\n') })));
    assert.equal(c['mem-index-size'].status, 'fail');
    assert.match(c['mem-index-size'].detail, /Lost section/);
  });

  test('missing notes, orphans, bare notes and big notes are flagged', () => {
    const dir = folder({
      'MEMORY.md': '- [A](a.md)\n- [Gone](gone.md)\n',
      'a.md': note('a', 'x'),
      'orphan.md': 'no frontmatter here',
      'huge.md': note('huge', 'big', 'x'.repeat(50 * 1024)),
    });
    const c = byId(mh.checkFolder(dir));
    assert.equal(c['mem-index-links'].status, 'warn');
    assert.match(c['mem-index-links'].detail, /gone\.md/);
    assert.match(c['mem-index-links'].detail, /orphan\.md/);
    assert.match(c['mem-frontmatter'].detail, /orphan\.md/);
    assert.match(c['mem-big-notes'].detail, /huge\.md/);
  });

  test('fix-wikilinks points links at the note they meant, backs up, and skips ones with no match', () => {
    const dir = folder({
      'MEMORY.md': '- [A](feedback_four_questions.md)\n- [B](b.md)\n',
      'feedback_four_questions.md': note('four-q', 'questions'),
      'b.md': note('b', 'b', 'see [[feedback-four-questions]] and [[feedback_four_questions]] and [[nothing-here]]'),
    });
    const before = byId(mh.checkFolder(dir))['mem-wikilinks'];
    assert.equal(before.status, 'warn');
    assert.equal(before.fix, 'fix-wikilinks');
    const backupDir = path.join(dir, '..', path.basename(dir) + '-bak');
    const r = mh.applyFix(dir, 'fix-wikilinks', { backupDir });
    assert.equal(r.fixed, 1);
    assert.deepEqual(r.files, ['b.md']);
    const text = fs.readFileSync(path.join(dir, 'b.md'), 'utf8');
    assert.match(text, /\[\[feedback_four_questions\]\] and \[\[feedback_four_questions\]\] and \[\[nothing-here\]\]/);
    assert.match(fs.readFileSync(path.join(backupDir, 'b.md'), 'utf8'), /\[\[feedback-four-questions\]\]/, 'the old file is in the backup');
    fs.rmSync(backupDir, { recursive: true, force: true });
  });

  test('repair-garbled rewrites the index and keeps a backup', () => {
    const dir = folder({ 'MEMORY.md': garble('- [A](a.md) — first\n'), 'a.md': note('a', 'x') });
    assert.equal(byId(mh.checkFolder(dir))['mem-garbled'].fix, 'repair-garbled');
    const backupDir = path.join(dir, 'bak');
    const r = mh.applyFix(dir, 'repair-garbled', { backupDir });
    assert.equal(r.fixed, 1);
    assert.equal(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8'), '- [A](a.md) — first\n');
    assert.ok(fs.existsSync(path.join(backupDir, 'MEMORY.md')));
  });

  test('applyFix refuses to run without a backup folder', () => {
    assert.throws(() => mh.applyFix(folder({ 'a.md': 'x' }), 'repair-garbled', {}), /backupDir/);
  });

  test('memoryFolders finds settings, per-project and project folders that hold notes', () => {
    const home = tmpdir('gander-home-');
    const custom = path.join(home, 'custom-mem'); fs.mkdirSync(custom); fs.writeFileSync(path.join(custom, 'MEMORY.md'), '# i');
    fs.mkdirSync(path.join(home, '.claude', 'projects', 'p1', 'memory'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'projects', 'p1', 'memory', 'x.md'), 'x');
    fs.mkdirSync(path.join(home, '.claude', 'projects', 'empty', 'memory'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: custom }));
    const proj = path.join(home, 'proj'); fs.mkdirSync(path.join(proj, '.claude', 'memory'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'memory', 'MEMORY.md'), '# p');
    const got = mh.memoryFolders({ home, projectPaths: [proj] }).map((p) => p.toLowerCase());
    assert.equal(got.length, 3);
    assert.ok(got.includes(custom.toLowerCase()));
    assert.ok(!got.some((p) => p.includes('empty')), 'folders with no notes are skipped');
  });

  test('checkClaudeMd warns past 200 lines and returns null when there is no file', () => {
    const dir = tmpdir('gander-cmd-');
    assert.equal(mh.checkClaudeMd(path.join(dir, 'nope.md')), null);
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'x\n'.repeat(250));
    assert.equal(mh.checkClaudeMd(path.join(dir, 'CLAUDE.md')).status, 'warn');
  });
});
