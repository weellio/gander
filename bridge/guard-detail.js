'use strict';
// 🛡 What a held command would actually do. The guard says "this is risky"; this
// card says where it runs, which files or folders it deletes (and how many files
// are inside), where a push goes, what a publish sends out, and which outside
// addresses it contacts. Read-only and bounded: a capped folder walk, a read of
// .git/config, one `git status`. Deps are injectable so tests need no real disk.

const nodeFs = require('fs');
const nodePath = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const guard = require('./guard.js');

const DELETERS = new Set(['rm', 'del', 'erase', 'rd', 'rmdir', 'ri', 'remove-item', 'rimraf']);
const PS_VALUE = new Set(['-include', '-exclude', '-filter', '-erroraction', '-ea', '-credential', '-stream']);
const COUNT_CAP = 1000;

function defaultDeps() {
  return {
    fs: nodeFs,
    home: os.homedir(),
    win: process.platform === 'win32',
    gitStatus(cwd) {
      try { return execFileSync('git', ['status', '--porcelain'], { cwd, timeout: 2000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { return null; }
    },
  };
}

function resolvePath(p, cwd, d) {
  let s = String(p || '').trim();
  if (!s) return '';
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = nodePath.join(d.home, s.slice(1));
  if (d.win) {
    const m = /^\/(?:mnt\/|cygdrive\/)?([a-zA-Z])(\/.*)?$/.exec(s);   // Git Bash /c/x  WSL /mnt/c/x
    if (m) s = m[1].toUpperCase() + ':' + (m[2] || '/');
  }
  const abs = (d.win ? nodePath.win32 : nodePath).isAbsolute(s) || nodePath.isAbsolute(s);
  return abs || !cwd ? s : nodePath.join(cwd, s);
}

// Files inside a folder. Stops at COUNT_CAP files, 400 folders or 150 ms,
// whichever comes first; `more` says it stopped early, so the card shows "1,000+".
function countFiles(dir, d) {
  let n = 0, dirs = 0;
  const stack = [dir], t0 = Date.now();
  while (stack.length) {
    if (n >= COUNT_CAP || dirs >= 400 || Date.now() - t0 > 150) return { n, more: true };
    const cur = stack.pop();
    dirs++;
    let ents;
    try { ents = d.fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      if (e.isSymbolicLink && e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(nodePath.join(cur, e.name));
      else if (++n >= COUNT_CAP) return { n, more: true };
    }
  }
  return { n, more: false };
}

function describeTarget(raw, cwd, d) {
  if (/[*?]/.test(raw)) return `${resolvePath(raw, cwd, d)} (every match of the pattern)`;
  const p = resolvePath(raw, cwd, d);
  let st = null;
  try { st = d.fs.statSync(p); } catch (_) {}
  if (!st) return `${p} (not found)`;
  if (!st.isDirectory()) return `${p} (file)`;
  const { n, more } = countFiles(p, d);
  return `${p} (folder, ${n.toLocaleString('en-US')}${more ? '+' : ''} file${n === 1 && !more ? '' : 's'})`;
}

function deleteTargets(c) {
  const out = [];
  const ps = c.flavor === 'ps' || c.prog === 'remove-item' || c.prog === 'ri';
  for (let i = 0; i < c.args.length; i++) {
    const a = c.args[i];
    if (a === '--') continue;
    if (ps && /^-/.test(a)) { if (PS_VALUE.has(a.toLowerCase())) i++; continue; }
    if (/^-/.test(a)) continue;
    if (/^\/[a-z]$/i.test(a) && (c.prog === 'del' || c.prog === 'rd' || c.prog === 'rmdir' || c.prog === 'erase')) continue;   // cmd /s /q
    out.push(...a.split(',').map((x) => x.trim()).filter(Boolean));
  }
  return out;
}

// .git for a folder: the nearest parent holding one (a dir, or a worktree's "gitdir:" file)
function gitDirOf(cwd, d) {
  let dir = cwd;
  for (let i = 0; i < 40 && dir; i++) {
    const g = nodePath.join(dir, '.git');
    try {
      const st = d.fs.statSync(g);
      if (st.isDirectory()) return g;
      const m = /^gitdir:\s*(.+)$/m.exec(d.fs.readFileSync(g, 'utf8'));
      if (m) return nodePath.resolve(dir, m[1].trim());
    } catch (_) {}
    const up = nodePath.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}
function remoteUrl(gitDir, name, d) {
  let txt = '';
  for (const f of [nodePath.join(gitDir, 'config'), nodePath.join(gitDir, '..', '..', 'config')]) {
    try { txt = d.fs.readFileSync(f, 'utf8'); if (txt.includes('[remote')) break; } catch (_) {}
  }
  const re = new RegExp('\\[remote "' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"\\]([^[]*)');
  const m = re.exec(txt);
  const u = m && /^\s*url\s*=\s*(.+)$/m.exec(m[1]);
  return u ? u[1].trim() : '';
}
function currentBranch(gitDir, d) {
  try { const m = /^ref:\s*refs\/heads\/(.+)$/m.exec(d.fs.readFileSync(nodePath.join(gitDir, 'HEAD'), 'utf8')); return m ? m[1].trim() : ''; } catch (_) { return ''; }
}
// strip any password from a remote address before it is shown
const safeUrl = (u) => String(u).replace(/\/\/[^/@\s]*@/, '//');

function gitLines(c, cwd, d, lines) {
  const sub = c.args.findIndex((a) => !a.startsWith('-'));
  if (sub < 0) return;
  const verb = c.args[sub].toLowerCase();
  const rest = c.args.slice(sub + 1);
  const gd = cwd ? gitDirOf(cwd, d) : null;
  if (verb === 'push') {
    const pos = rest.filter((a) => !a.startsWith('-'));
    const remote = pos[0] || 'origin';
    const url = gd ? remoteUrl(gd, remote, d) : '';
    const branches = pos.slice(1).map((r) => r.replace(/^\+/, '').split(':').pop()).filter(Boolean);
    const br = branches.length ? branches.join(', ') : (gd ? currentBranch(gd, d) : '');
    const force = rest.some((a) => /^(-f|--force|--force-with-lease)(=|$)/.test(a) || /^\+/.test(a));
    lines.push({ label: force ? 'Overwrites' : 'Pushes to', text: `${remote}${url ? ' → ' + safeUrl(url) : ''}${br ? ', branch ' + br : ''}` });
    if (rest.some((a) => a === '--delete' || a === '-d' || /^:/.test(a))) lines.push({ label: 'Deletes', text: 'a branch on the remote' });
    return;
  }
  const discard = (verb === 'reset' && rest.includes('--hard')) || verb === 'clean' || verb === 'checkout' || verb === 'restore' || (verb === 'stash' && /^(drop|clear)$/.test(rest[0] || ''));
  if (!discard || !cwd || verb === 'stash') return;
  const st = d.gitStatus(cwd);
  if (st == null) return;
  const rows = st.split(/\r?\n/).filter(Boolean);
  const untracked = rows.filter((r) => r.startsWith('??')).length;
  const changed = rows.length - untracked;
  const n = verb === 'clean' ? untracked : changed;
  const what = verb === 'clean' ? 'untracked file' : 'changed file';
  lines.push({ label: 'Would lose', text: n ? `${n} ${what}${n === 1 ? '' : 's'}: ${rows.filter((r) => (verb === 'clean') === r.startsWith('??')).slice(0, 4).map((r) => r.slice(3)).join(', ')}${n > 4 ? '…' : ''}` : `no ${what}s right now` });
}

function publishLine(c, cwd, d, lines) {
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(c.prog)) return;
  const nf = c.args.filter((a) => !a.startsWith('-')).map((a) => a.toLowerCase());
  if (!(nf[0] === 'publish' || nf[0] === 'unpublish' || (nf[0] === 'npm' && nf[1] === 'publish'))) return;
  let pkg = null;
  try { pkg = JSON.parse(d.fs.readFileSync(nodePath.join(cwd || '.', 'package.json'), 'utf8')); } catch (_) {}
  const id = pkg && pkg.name ? `${pkg.name}@${pkg.version || '?'}` : 'the package in this folder';
  lines.push({ label: nf[0] === 'unpublish' ? 'Removes' : 'Publishes', text: `${id} on the public registry${pkg && pkg.private ? ' (package.json says private)' : ''}` });
}

function killLine(c, lines) {
  const names = [];
  for (let i = 0; i < c.args.length; i++) {
    if (/^[/-]im$/i.test(c.args[i]) || /^-(n|na|nam|name|processname)$/i.test(c.args[i])) { if (c.args[i + 1]) names.push(c.args[i + 1]); i++; }
  }
  if (c.prog === 'pkill' || c.prog === 'killall') names.push(...c.args.filter((a) => !a.startsWith('-')));
  if (names.length) lines.push({ label: 'Closes', text: `every running ${names.join(', ')} process` });
}

function hostsOf(cmd) {
  const s = String(cmd || '');
  const hosts = new Set();
  for (const m of s.matchAll(/\b(?:https?|ftp|ssh|git):\/\/(?:[^\s/@'"`]*@)?([a-z0-9.-]+\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})/gi)) hosts.add(m[1].toLowerCase());
  for (const m of s.matchAll(/(?:^|[\s'"])[\w.-]+@([a-z0-9.-]+\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3}):?/gi)) hosts.add(m[1].toLowerCase());
  return [...hosts].filter((h) => !/^(localhost|127\.0\.0\.1)$/.test(h)).slice(0, 6);
}

// { tool, command, cwd } -> { lines: [{ label, text }] }
function describe(input, deps) {
  const d = { ...defaultDeps(), ...(deps || {}) };
  const { tool, command, cwd } = input || {};
  const lines = [];
  if (cwd) lines.push({ label: 'Runs in', text: String(cwd) });
  const shell = String(tool || '').toLowerCase() === 'powershell' ? 'ps' : 'bash';
  const seen = new Set();
  for (const c of guard.commands(command, shell)) {
    try {
      if (DELETERS.has(c.prog)) {
        for (const t of deleteTargets(c).slice(0, 6)) {
          const txt = describeTarget(t, cwd, d);
          if (!seen.has(txt)) { seen.add(txt); lines.push({ label: 'Deletes', text: txt }); }
        }
      } else if (c.prog === 'git') gitLines(c, cwd, d, lines);
      else if (c.prog === 'taskkill' || c.prog === 'stop-process' || c.prog === 'spps' || c.prog === 'pkill' || c.prog === 'killall') killLine(c, lines);
      else publishLine(c, cwd, d, lines);
    } catch (_) { /* a detail line is a nicety; never break the guard */ }
  }
  const hosts = hostsOf(command);
  if (hosts.length) lines.push({ label: 'Contacts', text: hosts.join(', ') });
  return { lines: lines.slice(0, 10) };
}

module.exports = { describe, hostsOf, resolvePath, COUNT_CAP };
