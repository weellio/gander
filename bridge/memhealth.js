'use strict';
// 🩺 Memory health: is Claude's memory in shape to be used? Read-only checks of
// a memory folder (MEMORY.md index + one note per file), in the same shape as
// the bridge's doctor checks: { id, label, status: ok|warn|fail, detail, hint, fix? }.
//
// Grounded in how Claude Code loads memory: only the first 200 lines or 25 KB
// of MEMORY.md reach a session, so an index past that silently loses its tail;
// every byte of it is paid on every session; notes are read on demand.
//
// Two safe fixes, each backing the file up first: repair garbled text (UTF-8
// that was read as Windows-1252 and saved again: "â€”" for "—"), and point
// [[links]] at the note they clearly meant (hyphen vs underscore, a stray .md).

const fs = require('fs');
const path = require('path');
const os = require('os');

const CAP_LINES = 200;
const CAP_BYTES = 25 * 1024;
const BIG_NOTE = 40 * 1024;
const CLAUDE_MD_LINES = 200;

// ── garbled text ─────────────────────────────────────────────────────────────
// Windows-1252 characters for bytes 0x80-0x9F; 0xA0-0xFF map to the same code point.
const CP1252 = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };
const byteOf = (ch) => { const c = ch.codePointAt(0); if (c >= 0xA0 && c <= 0xFF) return c; if (CP1252[c] !== undefined) return CP1252[c]; if (c >= 0x80 && c <= 0x9F) return c; return -1; };
const CONT = '[\\u0080-\\u00BF\\u20AC\\u201A\\u0192\\u201E\\u2026\\u2020\\u2021\\u02C6\\u2030\\u0160\\u2039\\u0152\\u017D\\u2018\\u2019\\u201C\\u201D\\u2022\\u2013\\u2014\\u02DC\\u2122\\u0161\\u203A\\u0153\\u017E\\u0178]';
// a lead byte (Â-ô) then 1-3 continuation bytes, all shown as Windows-1252 characters
const GARBLED = new RegExp('[\\u00C2-\\u00F4]' + CONT + '{1,3}', 'g');
const utf8 = new TextDecoder('utf-8', { fatal: true });

function repairGarbled(text) {
  let n = 0;
  const out = String(text).replace(GARBLED, (run) => {
    // try the longest decodable prefix: 4, 3, then 2 characters
    for (let len = Math.min(4, run.length); len >= 2; len--) {
      const bytes = [...run.slice(0, len)].map(byteOf);
      if (bytes.some((b) => b < 0)) continue;
      try {
        const s = utf8.decode(Uint8Array.from(bytes));
        if ([...s].length === 1 && s.codePointAt(0) >= 0x80) { n++; return s + run.slice(len); }
      } catch (_) {}
    }
    return run;
  });
  return { text: out, fixed: n };
}
const countGarbled = (text) => repairGarbled(text).fixed;

// ── notes and links ──────────────────────────────────────────────────────────
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\.md$/, '').replace(/_/g, '-');
function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ''));
  if (!m) return {};
  const get = (k) => { const r = new RegExp('^' + k + ':\\s*(.+)$', 'm').exec(m[1]); return r ? r[1].trim() : ''; };
  return { name: get('name'), description: get('description') };
}
function readNotes(dir, d) {
  const notes = [];
  let files = [];
  try { files = d.fs.readdirSync(dir).filter((f) => /\.md$/i.test(f) && f.toLowerCase() !== 'memory.md'); } catch (_) { return notes; }
  for (const f of files) {
    const p = path.join(dir, f);
    let text = '', size = 0;
    try { text = d.fs.readFileSync(p, 'utf8'); size = d.fs.statSync(p).size; } catch (_) { continue; }
    notes.push({ file: f, path: p, text, size, ...frontmatter(text) });
  }
  return notes;
}
// which note a [[link]] meant, when exactly one note fits after normalising
// A link may use a note's name or its file name. A fix writes the name when it
// is a slug, else the file name (never a title with spaces).
const stem = (f) => String(f).replace(/\.md$/i, '');
const target = (n) => (/^[\w.-]+$/.test(n.name || '') ? n.name : stem(n.file));
function resolver(notes) {
  const byExact = new Set(notes.flatMap((n) => [n.name, stem(n.file)]).filter(Boolean));
  const byNorm = new Map();
  // key -> { note, to }: a link that matches a file name keeps the file-name form
  const put = (k, n, to) => { if (!k) return; const had = byNorm.get(k); if (had === undefined) byNorm.set(k, { n, to }); else if (had && had.n !== n) byNorm.set(k, null); };
  for (const n of notes) put(norm(n.file), n, stem(n.file));
  for (const n of notes) put(norm(n.name), n, target(n));
  return (link) => {
    if (byExact.has(link)) return { ok: true };
    const hit = byNorm.get(norm(link));
    return hit ? { ok: false, to: hit.to } : { ok: false, to: null };
  };
}

// ── the checks for one memory folder ─────────────────────────────────────────
function checkFolder(dir, deps) {
  const d = { fs, ...(deps || {}) };
  const out = [];
  const idxPath = path.join(dir, 'MEMORY.md');
  let idx = null;
  try { idx = d.fs.readFileSync(idxPath, 'utf8'); } catch (_) {}
  const notes = readNotes(dir, d);
  if (idx == null && !notes.length) return out;

  if (idx != null) {
    const bytes = Buffer.byteLength(idx, 'utf8');
    const lines = idx.split(/\r?\n/);
    // the first line Claude Code no longer loads, and the headings after it
    let acc = 0, cut = -1;
    for (let i = 0; i < lines.length; i++) { acc += Buffer.byteLength(lines[i], 'utf8') + 1; if (i >= CAP_LINES || acc > CAP_BYTES) { cut = i; break; } }
    const pct = Math.round(Math.max(bytes / CAP_BYTES, lines.length / CAP_LINES) * 100);
    const lost = cut >= 0 ? lines.slice(cut).filter((l) => /^#{1,3}\s/.test(l)).map((l) => l.replace(/^#+\s*/, '')) : [];
    out.push({
      id: 'mem-index-size', label: 'Memory index size',
      status: cut >= 0 ? 'fail' : pct >= 85 ? 'warn' : 'ok',
      detail: `${(bytes / 1024).toFixed(1)} KB, ${lines.length} lines: ${pct}% of what a session loads (25 KB or 200 lines)` + (cut >= 0 ? `. Not loaded from line ${cut + 1}${lost.length ? ': ' + lost.slice(0, 4).join(', ') : ''}` : ''),
      hint: cut >= 0 || pct >= 85 ? 'Shorten index lines: move details into the notes they point to, and keep one line per note.' : undefined,
      bytes, lines: lines.length, pct,
    });
    const garbledIdx = countGarbled(idx);
    const garbledNotes = notes.reduce((s, n) => s + countGarbled(n.text), 0);
    const g = garbledIdx + garbledNotes;
    out.push({
      id: 'mem-garbled', label: 'Garbled characters',
      status: g ? 'warn' : 'ok',
      detail: g ? `${g} garbled (like "â€”" for "—"): ${garbledIdx} in the index, ${garbledNotes} in notes` : 'none',
      hint: g ? 'Repair rewrites them as the characters they were. The files are backed up first.' : undefined,
      fix: g ? 'repair-garbled' : undefined,
    });
    const links = [...idx.matchAll(/\]\(([^)\s]+\.md)\)/g)].map((m) => m[1]);
    const missing = [...new Set(links.filter((l) => { try { return !d.fs.existsSync(path.join(dir, l)); } catch (_) { return true; } }))];
    const linked = new Set(links.map((l) => path.basename(l).toLowerCase()));
    const orphans = notes.filter((n) => !linked.has(n.file.toLowerCase())).map((n) => n.file);
    out.push({
      id: 'mem-index-links', label: 'Index matches the notes',
      status: missing.length || orphans.length ? 'warn' : 'ok',
      detail: missing.length || orphans.length
        ? [missing.length ? `${missing.length} link(s) to missing notes: ${missing.slice(0, 4).join(', ')}` : '', orphans.length ? `${orphans.length} note(s) not in the index: ${orphans.slice(0, 4).join(', ')}` : ''].filter(Boolean).join('; ')
        : `${links.length} links, ${notes.length} notes, all matched`,
      hint: orphans.length ? 'A note that is not in the index is only found by searching. Add a line for it, or delete it.' : undefined,
    });
  }

  const resolve = resolver(notes);
  let total = 0, broken = 0, fixable = 0;
  const examples = [];
  for (const n of notes) for (const m of n.text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    total++;
    const r = resolve(m[1].trim());
    if (r.ok) continue;
    broken++;
    if (r.to) fixable++;
    if (examples.length < 4) examples.push(m[1].trim() + (r.to ? ' → ' + r.to : ''));
  }
  if (total) out.push({
    id: 'mem-wikilinks', label: 'Links between notes',
    status: broken ? 'warn' : 'ok',
    detail: broken ? `${broken} of ${total} [[links]] point at no note (${fixable} have an obvious match): ${examples.join(', ')}` : `${total} links, all point at a note`,
    hint: fixable ? 'Fix links points each one at the note it clearly meant (hyphen vs underscore). The rest are left alone.' : undefined,
    fix: fixable ? 'fix-wikilinks' : undefined,
  });

  const big = notes.filter((n) => n.size > BIG_NOTE).sort((a, b) => b.size - a.size);
  out.push({
    id: 'mem-big-notes', label: 'Note sizes',
    status: big.length ? 'warn' : 'ok',
    detail: big.length ? `${big.length} note(s) over 40 KB, costly each time one is read: ${big.slice(0, 3).map((n) => `${n.file} (${Math.round(n.size / 1024)} KB, about ${Math.round(n.size / 4000)}k tokens)`).join(', ')}` : `${notes.length} notes, none over 40 KB`,
    hint: big.length ? 'Split a big note into a short summary note plus detail notes it links to.' : undefined,
  });

  const bare = notes.filter((n) => !n.name || !n.description).map((n) => n.file);
  out.push({
    id: 'mem-frontmatter', label: 'Every note has a name and description',
    status: bare.length ? 'warn' : 'ok',
    detail: bare.length ? `${bare.length} without: ${bare.slice(0, 4).join(', ')}` : `all ${notes.length}`,
    hint: bare.length ? 'The description is how a session decides whether a note is relevant.' : undefined,
  });
  return out.map((c) => ({ ...c, folder: dir }));
}

function checkClaudeMd(file, deps) {
  const d = { fs, ...(deps || {}) };
  let text = null;
  try { text = d.fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
  const lines = text.split(/\r?\n/).length;
  const kb = Buffer.byteLength(text, 'utf8') / 1024;
  return {
    id: 'claude-md-size', label: 'CLAUDE.md length', folder: path.dirname(file),
    status: lines > CLAUDE_MD_LINES ? 'warn' : 'ok',
    detail: `${lines} lines, ${kb.toFixed(1)} KB, loaded into every session (${file})`,
    hint: lines > CLAUDE_MD_LINES ? 'Longer instruction files are followed less closely. The CLAUDE.md audit finds lines nobody uses.' : undefined,
  };
}

// Where memory lives: the folder settings name (autoMemoryDirectory), Claude
// Code's per-project folders under ~/.claude/projects, ~/.claude/memory, and
// each known project's .claude/memory. Only folders that hold notes.
function memoryFolders({ home = os.homedir(), projectPaths = [], settingsFiles = [] } = {}, deps) {
  const d = { fs, ...(deps || {}) };
  const out = new Map();
  const add = (p) => {
    if (!p) return;
    let r; try { r = path.resolve(String(p)); } catch (_) { return; }
    const k = r.toLowerCase();
    if (out.has(k)) return;
    try { if (!d.fs.statSync(r).isDirectory()) return; if (!d.fs.readdirSync(r).some((f) => /\.md$/i.test(f))) return; } catch (_) { return; }
    out.set(k, r);
  };
  for (const f of [path.join(home, '.claude', 'settings.json'), ...settingsFiles]) {
    try { const j = JSON.parse(d.fs.readFileSync(f, 'utf8')); if (j && j.autoMemoryDirectory) add(String(j.autoMemoryDirectory).replace(/^~(?=[\\/])/, home)); } catch (_) {}
  }
  try { for (const p of d.fs.readdirSync(path.join(home, '.claude', 'projects'))) add(path.join(home, '.claude', 'projects', p, 'memory')); } catch (_) {}
  add(path.join(home, '.claude', 'memory'));
  for (const p of projectPaths) add(path.join(p, '.claude', 'memory'));
  return [...out.values()];
}

// ── fixes (each file is copied to backupDir before it is rewritten) ─────────
function backup(file, backupDir, d) {
  d.fs.mkdirSync(backupDir, { recursive: true });
  d.fs.copyFileSync(file, path.join(backupDir, path.basename(file)));
}
function applyFix(dir, fix, { backupDir, deps } = {}) {
  const d = { fs, ...(deps || {}) };
  if (!backupDir) throw new Error('backupDir required');
  const files = [];
  const all = [path.join(dir, 'MEMORY.md'), ...readNotes(dir, d).map((n) => n.path)].filter((p) => { try { return d.fs.existsSync(p); } catch (_) { return false; } });
  if (fix === 'repair-garbled') {
    let n = 0;
    for (const p of all) {
      const text = d.fs.readFileSync(p, 'utf8');
      const r = repairGarbled(text);
      if (!r.fixed) continue;
      backup(p, backupDir, d); d.fs.writeFileSync(p, r.text, 'utf8');
      n += r.fixed; files.push(path.basename(p));
    }
    return { ok: true, fixed: n, files, backupDir };
  }
  if (fix === 'fix-wikilinks') {
    const notes = readNotes(dir, d);
    const resolve = resolver(notes);
    let n = 0;
    for (const note of notes) {
      let changed = 0;
      const text = note.text.replace(/\[\[([^\]\n]+)\]\]/g, (whole, inner) => {
        const r = resolve(inner.trim());
        if (r.ok || !r.to) return whole;
        changed++; return '[[' + r.to + ']]';
      });
      if (!changed) continue;
      backup(note.path, backupDir, d); d.fs.writeFileSync(note.path, text, 'utf8');
      n += changed; files.push(note.file);
    }
    return { ok: true, fixed: n, files, backupDir };
  }
  return { error: 'unknown fix' };
}

module.exports = { checkFolder, checkClaudeMd, memoryFolders, applyFix, repairGarbled, countGarbled, CAP_BYTES, CAP_LINES };
