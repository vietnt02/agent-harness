#!/usr/bin/env node
'use strict';
/**
 * scout-guard.cjs - PreToolUse(Bash|PowerShell), in place of AgentKit's scout-block (turned off with
 * `ak config prefs set hooks.scout-block false`). A scan that walks a whole build or dependency folder
 * (`grep -r x node_modules/`, `rg x dist`, `find target`, `ls -R .venv`, `tree build`,
 * `Get-ChildItem -Recurse node_modules`) floods the context, so it is held; a command naming one file
 * in such a folder (`cp target/manifest.json x`, `cat node_modules/x/package.json`, `grep -n y dist/a.js`
 * without `-r`) passes: the kit hook held both, and a file a repo's own steps use (dbt's
 * `target/manifest.json`) could not be read.
 * The folders are the bare names of ~/.claude/.ckignore (one per line; `!name` takes one out), or the
 * kit's defaults when the file is missing. Commands are read with lib/shell-words.cjs, so a name in a
 * quoted string is text. Only paths the command names count: a scan of `.` from a folder that holds one
 * passes (a known limit). Fails open on unreadable input.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { commands, program, innerScript } = require('./lib/shell-words.cjs');

const DEFAULTS = ['node_modules', 'dist', 'build', '.next', '.nuxt', '.venv', 'venv', 'vendor', 'target', 'coverage'];

function blockedDirs(file = path.join(os.homedir(), '.claude', '.ckignore')) {
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch { return new Set(DEFAULTS); }
  const names = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const out = new Set(names.filter((n) => !n.startsWith('!') && !/[/*]/.test(n)));
  for (const n of names) if (n.startsWith('!')) out.delete(n.slice(1));
  return out.size || names.length ? out : new Set(DEFAULTS);
}

const lower = (w) => String(w || '').toLowerCase();
const shortFlags = (args) => args.filter((a) => /^-[A-Za-z]+$/.test(a)).map((a) => a.slice(1)).join('');

// The path operands of a scan command, or null when the command scans nothing (`grep` without `-r`).
function scannedPaths(words) {
  const w = program(words);
  if (!w.length) return null;
  const name = lower(path.basename(w[0]));
  const args = w.slice(1);
  const positional = args.filter((a) => !a.startsWith('-'));
  if (/^[ef]?grep$/.test(name)) {
    const recursive = /[rR]/.test(shortFlags(args)) || args.some((a) => /^--(recursive|dereference-recursive)$/.test(a));
    if (!recursive) return null;
    const hasPattern = args.some((a) => a === '-e' || a === '-f' || /^--(regexp|file)(=|$)/.test(a));
    return hasPattern ? positional : positional.slice(1);
  }
  if (name === 'rg' || name === 'ag' || name === 'ack') return positional.slice(1);
  if (name === 'fd') return positional.slice(1);
  if (name === 'find') {
    const out = [];
    for (const a of args) { if (/^[-(!]/.test(a)) break; out.push(a); }
    return out;
  }
  if (name === 'tree' || name === 'du') return positional;
  if (name === 'ls') return /R/.test(shortFlags(args)) || args.includes('--recursive') ? positional : null;
  if (/^(get-childitem|gci|dir|ls)$/.test(name)) {
    if (!args.some((a) => /^-recurse$/i.test(a))) return null;
    return args.filter((a, i) => !a.startsWith('-') && !/^-(filter|include|exclude|depth)$/i.test(args[i - 1] || ''));
  }
  return null;
}

// The first folder name of `dirs` that a scanned path walks into, or ''.
function intoBlocked(p, dirs) {
  const segs = String(p).replace(/^['"]|['"]$/g, '').replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  for (const s of segs) if (dirs.has(s)) return s;
  return '';
}

function findScan(command, dirs, depth = 0) {
  for (const words of commands(command)) {
    const paths = scannedPaths(words);
    if (paths) for (const p of paths) { const d = intoBlocked(p, dirs); if (d) return { dir: d, cmd: program(words).join(' ') }; }
    const inner = depth < 2 ? innerScript(words) : null;
    if (inner) { const hit = findScan(inner, dirs, depth + 1); if (hit) return hit; }
  }
  return null;
}

const note = (hit) =>
  `scout-guard: \`${hit.cmd}\` walks the whole \`${hit.dir}\` folder (build output or dependencies), which floods ` +
  'the context. Name the file you need (`cat`, `cp`, `grep -n` on that file pass), or narrow the scan to a subfolder ' +
  'outside it. A folder you must scan: take it out with a `!' + hit.dir + '` line in ~/.claude/.ckignore.';

module.exports = { blockedDirs, scannedPaths, findScan };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(raw);
    if (data.tool_name !== 'Bash' && data.tool_name !== 'PowerShell') process.exit(0);
    const hit = findScan(String((data.tool_input || {}).command || ''), blockedDirs());
    if (hit) {
      process.stderr.write(`${note(hit)}\n`);
      process.exit(2);
    }
  } catch (_) { /* fail open */ }
  process.exit(0);
});
