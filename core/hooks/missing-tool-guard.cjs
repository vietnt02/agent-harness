#!/usr/bin/env node
'use strict';
/**
 * missing-tool-guard.cjs - PreToolUse(Bash|PowerShell). Blocks a command that calls a common tool this
 * machine lacks. Such a command fails anyway, and `2>/dev/null` or `|| true` turns that failure into an
 * empty result the agent reads as "nothing found". The same command run again passes (block-once).
 * What counts is the program of each simple command (lib/shell-words.cjs): text in quotes, a heredoc for
 * another program and a command sent to another machine are none. Passes: a tool tried with a fallback
 * (`rg x || grep x`; `|| true` is no fallback), a command that asks whether the tool is there
 * (`command -v rg`), and one that installs something or changes where programs are found.
 * Claude's Bash gets some tools as shell functions (`rg`), read from its shell snapshot.
 * agy reaches it through agy/claude-hook-bridge.cjs, dispatched workers included. Fails open.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { commands, program, innerScript } = require('./lib/shell-words.cjs');
const { firstTime } = require('./lib/block-once.cjs');

const TOOLS = new Set([
  'rg', 'ag', 'fd', 'tree',
  'jq', 'yq', 'sqlite3', 'psql', 'duckdb',
  'bc', 'gsed',
  'wget', 'zip', 'unzip',
  'pdftotext', 'pandoc', 'magick', 'ffmpeg',
  'timeout', 'gtimeout', 'watch',
  'uv', 'docker', 'aws',
]);
const KEYWORD = /^(?:then|do|else|elif|if|while|until|\{|\}|!|time)$/;
const LOOKUP = /^(?:which|type|hash|whereis|where(?:\.exe)?|get-command|gcm)$/i;
const INSTALLER = /^(?:brew|apt|apt-get|winget|scoop|choco|pip3?|npm|cargo|go|pacman|dnf|yum)$/;
// After `||`: what reports or hides the failure instead of doing the work another way.
const NO_FALLBACK = /^(?:true|false|:|echo|printf|exit|return|continue|break)$/;
// A heredoc fed to a shell that runs elsewhere: its body calls no tool of this machine.
const REMOTE_HEREDOC = /^([^\n]*\b(?:ssh|wsl|docker|podman|kubectl)\b[^\n]*?)<<-?[ \t]*(['"]?)([\w.-]+)\2([^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\n|$)/gm;

// PowerShell text as the POSIX word reader can read it.
const fromPowerShell = (command) => command
  .replace(/@(['"])[ \t]*\r?\n[\s\S]*?\n\1@/g, "''") // here-strings
  .replace(/`\r?\n/g, ' ').replace(/`["']?/g, '') // line joins and escapes (an escaped quote ends no string)
  .replace(/\\/g, '/')
  .replace(/[{}]/g, ' ; ') // script blocks
  .replace(/(^|[\s;(])\$[\w:]+[ \t]*\+?=[ \t]*(?!["'\s])/g, '$1'); // `$x = <command>`, not `$x = "text"`

const bare = (word) => String(word).replace(/\.exe$/i, '');

// The listed tools one simple command runs, by name alone (a path, `./rg`, is no PATH lookup).
function toolsOf(words) {
  // lib/shell-words reads `timeout` as a wrapper and drops it; here it is a tool too.
  const marked = words.map((w) => (bare(w) === 'timeout' ? '\0timeout' : w));
  const ran = [];
  if (program(marked)[0] === '\0timeout') ran.push('timeout');
  const p = program(words);
  if (p.length && words.includes(p[0]) && !/^(?:--?version|-V|-v)$/.test(p[1] || '')) ran.push(bare(p[0]));
  words.forEach((w, i) => { if (/^-(?:exec|execdir|ok)$/.test(w) && words[i + 1]) ran.push(bare(words[i + 1])); });
  return ran.filter((name) => TOOLS.has(name));
}

// The first listed tool a command runs that `isThere(name)` says is missing, or null.
function findMissing(command, isThere, depth = 0) {
  const all = commands(command.replace(REMOTE_HEREDOC, '$1$4'));
  const asked = new Set();
  for (const words of all) {
    const w = words.slice(words.findIndex((x) => !KEYWORD.test(x)));
    if ((w[0] === 'command' && /^-[vV]$/.test(w[1] || '')) || LOOKUP.test(w[0] || '')) w.slice(1).forEach((x) => asked.add(bare(x)));
    if (w[0] === 'source' || w[0] === '.') return null;
    if (w.some((x) => /^PATH=/.test(x))) return null;
    const p = program(words);
    if (INSTALLER.test(p[0] || '') && p.some((x) => /^(?:install|add|-S)$/.test(x))) return null;
  }
  for (let k = 0; k < all.length; k++) {
    const words = all[k];
    const tool = toolsOf(words).find((name) => !asked.has(name) && !isThere(name));
    if (tool) {
      const next = words.or ? all.slice(k + 1).find((x) => x.scope === words.scope) : null;
      const other = next ? program(next)[0] : '';
      if (!other || NO_FALLBACK.test(other)) return tool;
    }
    const inner = depth < 2 ? innerScript(program(words)) : null;
    const deeper = inner ? findMissing(inner, isThere, depth + 1) : null;
    if (deeper && !asked.has(deeper)) return deeper;
  }
  return null;
}

// Folders a shell may search beyond this process's PATH: the usual install folders, and on Windows the
// Unix tools Git Bash adds. Looking in too many costs nothing but a block not made.
function searchDirs(shell) {
  const home = os.homedir();
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
    ...['.local', '.cargo'].map((d) => path.join(home, d, 'bin')), path.join(home, 'bin')];
  if (process.platform === 'win32' && shell === 'Bash') {
    for (const d of dirs) {
      const git = path.dirname(d);
      if (fs.existsSync(path.join(git, 'usr', 'bin', 'bash.exe'))) extra.push(path.join(git, 'usr', 'bin'), path.join(git, 'mingw64', 'bin'));
    }
  }
  return [...dirs, ...extra];
}

function onPath(name, shell) {
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat', '.com', '.ps1'] : [''];
  return searchDirs(shell).some((d) => exts.some((e) => {
    try { return fs.statSync(path.join(d, name + e)).isFile(); } catch (_) { return false; }
  }));
}

// True when Claude's Bash defines `name` itself: its newest shell snapshot holds a function or alias.
function inSnapshot(name) {
  const roots = [...new Set([process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude')].filter(Boolean))];
  let newest = null;
  for (const root of roots) {
    const dir = path.join(root, 'shell-snapshots');
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.startsWith('snapshot-')); } catch (_) { /* none */ }
    for (const f of files) {
      try {
        const file = path.join(dir, f);
        const at = fs.statSync(file).mtimeMs;
        if (!newest || at > newest.at) newest = { file, at };
      } catch (_) { /* gone */ }
    }
  }
  if (!newest) return false;
  return new RegExp(`^\\s*(?:function\\s+${name}\\b|${name}\\s*\\(\\)|alias\\s+(?:--\\s+)?${name}=)`, 'm').test(fs.readFileSync(newest.file, 'utf8'));
}

// The reason to block this call, or '' to let it run.
function judge(data, { harness = 'claude' } = {}) {
  const shell = data.tool_name;
  if (shell !== 'Bash' && shell !== 'PowerShell') return '';
  const command = String((data.tool_input || {}).command || '');
  if (![...TOOLS].some((name) => command.includes(name))) return '';
  if (shell === 'PowerShell' && /\$env:path\s*\+?=/i.test(command)) return '';
  const isThere = (name) => onPath(name, shell) ||
    (harness === 'claude' && shell === 'Bash' && inSnapshot(name)) ||
    (shell === 'PowerShell' && process.platform === 'win32' && name === 'wget'); // an alias of Invoke-WebRequest
  const tool = findMissing(shell === 'PowerShell' ? fromPowerShell(command) : command, isThere);
  if (!tool || !firstTime(data.session_id, 'missing-tool-guard', command)) return '';
  return `missing-tool-guard: \`${tool}\` is not installed on this machine, so this command did not run: use another tool. ` +
    `If \`${tool}\` is in fact there, run the same command again unchanged and it passes.`;
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    let reason = '';
    // The agy bridge runs this hook with HARNESS_AGENT=agy: Claude's shell snapshots are not agy's shell.
    try { reason = judge(JSON.parse(raw || '{}'), { harness: process.env.HARNESS_AGENT || 'claude' }); } catch (_) { /* fail open */ }
    if (reason) {
      process.stderr.write(reason + '\n');
      process.exitCode = 2;
    }
  });
}
module.exports = { findMissing, fromPowerShell, judge, TOOLS };
