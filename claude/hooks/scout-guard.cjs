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
 * kit's defaults when the file is missing. A path that is one file (it exists as one, or ends in an
 * extension) passes for every command; `find -maxdepth 0|1` and option values (`tree -I node_modules`,
 * `grep --exclude-dir node_modules`) scan nothing. Commands are read with lib/shell-words.cjs, so a name in a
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

// Options that take the next word as their value, per command; a value is never a path to scan.
const VALUE_OPTS = {
  grep: /^(-[efmABCdD]|--(regexp|file|max-count|after-context|before-context|context|exclude-dir|exclude|include|exclude-from|label|binary-files|directories|devices|color|colour))$/,
  rg: /^(-[efgmtTABCjM]|--(regexp|file|glob|iglob|type|type-not|max-count|after-context|before-context|context|threads|max-depth|max-columns|max-filesize|type-add|ignore-file|sort|sortr|encoding|engine|pre|pre-glob|replace|path-separator))$/,
  tree: /^(-[ILPoH]|--(filelimit|charset|sort|timefmt|fromfile))$/,
  fd: /^(-[edEtSjxXcd]|--(extension|exclude|type|size|threads|exec|exec-batch|max-depth|min-depth|changed-within|changed-before|owner|color|search-path|base-directory))$/,
};
// The words that are operands: options, their values, and (for grep -e/-f, rg -e/-f) patterns left out.
function operands(args, valueOpt) {
  const out = [];
  let opts = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (opts && a === '--') { opts = false; continue; }
    if (opts && a.startsWith('-') && a !== '-') {
      if (valueOpt && valueOpt.test(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}
const hasPatternOpt = (args) => args.some((a) => a === '-e' || a === '-f' || /^--(regexp|file)(=|$)/.test(a) || /^-[a-zA-Z]*[ef]./.test(a));

// The path operands of a scan command, or null when the command scans nothing (`grep` without `-r`).
function scannedPaths(words) {
  const w = program(words);
  if (!w.length) return null;
  const name = lower(path.basename(w[0]));
  const args = w.slice(1);
  const shortFlags = args.filter((a) => /^-[A-Za-z]+$/.test(a)).map((a) => a.slice(1)).join('');
  if (/^[ef]?grep$/.test(name)) {
    const recursive = /[rR]/.test(shortFlags) || args.some((a) => /^--(recursive|dereference-recursive)$/.test(a));
    if (!recursive) return null;
    const ops = operands(args, VALUE_OPTS.grep);
    return hasPatternOpt(args) ? ops : ops.slice(1);
  }
  if (name === 'rg' || name === 'ag' || name === 'ack') {
    const ops = operands(args, VALUE_OPTS.rg);
    return hasPatternOpt(args) ? ops : ops.slice(1);
  }
  if (name === 'fd') return operands(args, VALUE_OPTS.fd).slice(1);
  if (name === 'find') {
    const md = args.indexOf('-maxdepth');
    if (md !== -1 && Number(args[md + 1]) <= 1) return null;
    const out = [];
    for (const a of args) { if (/^[-(!]/.test(a)) break; out.push(a); }
    return out;
  }
  if (name === 'tree') return operands(args, VALUE_OPTS.tree);
  if (name === 'ls') return /R/.test(shortFlags) || args.includes('--recursive') ? operands(args) : null;
  if (/^(get-childitem|gci|dir|ls)$/.test(name)) {
    if (!args.some((a) => /^-recurse$/i.test(a))) return null;
    return args.filter((a, i) => !a.startsWith('-') && !/^-(filter|include|exclude|depth|path|literalpath)$/i.test(args[i - 1] || '') ||
      /^-(path|literalpath)$/i.test(args[i - 1] || ''));
  }
  return null;
}

// The first folder name of `dirs` that a scanned path walks into, or '': a path that is one file (it
// exists as a file, or its last part has an extension) scans nothing but that file.
function intoBlocked(p, dirs, cwd) {
  const clean = String(p).replace(/^['"]|['"]$/g, '').replace(/\\/g, '/');
  const segs = clean.split('/').filter((s) => s && s !== '.');
  const last = segs[segs.length - 1] || '';
  try { if (fs.statSync(path.resolve(cwd || process.cwd(), clean)).isFile()) return ''; } catch {
    if (/^[^*?]+\.[A-Za-z0-9]{1,8}$/.test(last) && !dirs.has(last)) return '';
  }
  for (const s of segs) if (dirs.has(s)) return s;
  return '';
}

function findScan(command, dirs, cwd, depth = 0) {
  for (const words of commands(command)) {
    const paths = scannedPaths(words);
    if (paths) for (const p of paths) { const d = intoBlocked(p, dirs, cwd); if (d) return { dir: d, cmd: program(words).join(' ') }; }
    const inner = depth < 2 ? innerScript(words) : null;
    if (inner) { const hit = findScan(inner, dirs, cwd, depth + 1); if (hit) return hit; }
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
    let command = String((data.tool_input || {}).command || '');
    // PowerShell paths use `\`, which the POSIX word reader takes as an escape.
    if (data.tool_name === 'PowerShell') command = command.replace(/\\/g, '/');
    const hit = findScan(command, blockedDirs(), data.cwd);
    if (hit) {
      process.stderr.write(`${note(hit)}\n`);
      process.exit(2);
    }
  } catch (_) { /* fail open */ }
  process.exit(0);
});
