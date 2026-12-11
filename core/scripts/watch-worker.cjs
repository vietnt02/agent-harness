#!/usr/bin/env node
'use strict';
/**
 * watch-worker.cjs - the stall watch of one Orca worker, in one command run in the background:
 *   node ~/.claude/scripts/watch-worker.cjs --dispatch <ctx> [--model <slug>] [--effort <level>]
 *        [--environment <server>] [--deadline 2h30m]
 * It runs watch.sh on worker-stall.cjs: the --once check first, then, while the worker runs, the
 * loop (--every 120, --checkpoint 3000, the why-wait of a worker), so no flag is typed by hand. The
 * flags given are passed to worker-stall.cjs as is (a paired server's worker reads that server).
 * Exit code and output are watch.sh's. The coordinator stops it (TaskStop) once the worker's
 * worker_done arrives: its own exit after that wakes the session a second time for nothing.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// The bash an agent's Bash tool runs: on Windows Git Bash (CLAUDE_CODE_GIT_BASH_PATH, else the bash beside
// git), never the first `bash` on PATH, which can be WSL's launcher with no distribution (agy's PowerShell).
function gitBash() {
  if (process.platform !== 'win32') return 'bash';
  if (process.env.CLAUDE_CODE_GIT_BASH_PATH) return process.env.CLAUDE_CODE_GIT_BASH_PATH;
  const git = (spawnSync('where', ['git'], { encoding: 'utf8' }).stdout || '').split(/\r?\n/)[0].trim();
  for (const up of ['..', path.join('..', '..')]) {
    const b = git && path.join(path.dirname(git), up, 'bin', 'bash.exe');
    if (b && fs.existsSync(b)) return b;
  }
  return 'bash';
}

const args = process.argv.slice(2);
// A flag's value; another flag in its place is no value.
const get = (name) => { const i = args.indexOf(name); const v = i >= 0 ? args[i + 1] : undefined; return v && !v.startsWith('-') ? v : undefined; };
const dispatch = get('--dispatch');
if (!dispatch || !/^ctx_[0-9a-zA-Z_-]+$/.test(dispatch)) {
  process.stderr.write('watch-worker: --dispatch <ctx_…> is required\n');
  process.exit(5);
}
const pass = ['--model', '--effort', '--environment'].flatMap((f) => (get(f) ? [f, get(f)] : []));
const quote = (p) => `"${p.split(path.sep).join('/')}"`;
const check = ['node', quote(path.join(__dirname, 'worker-stall.cjs')), '--dispatch', dispatch, ...pass].join(' ');
const watch = path.join(__dirname, 'watch.sh');
const base = ['--check', check, '--ok', 'done', '--wait', 'running'];
const bash = gitBash();
const run = (extra, capture = false) => spawnSync(bash, [watch, ...extra, ...base], capture ? { encoding: 'utf8' } : { stdio: 'inherit' });

// The once check: a worker already done (`WATCH DONE`) or a refusal ends here; still running goes on to the loop.
const once = run(['--once'], true);
process.stdout.write(once.stdout || '');
process.stderr.write(once.stderr || '');
if (once.status !== 0 || /WATCH DONE/.test(once.stdout || '')) process.exit(once.status === null ? 2 : once.status);
const loop = run(['--deadline', get('--deadline') || '2h30m', '--every', '120', '--checkpoint', '3000',
  '--why-wait', 'worker đang làm, coordinator không làm thay']);
process.exit(loop.status === null ? 2 : loop.status);
