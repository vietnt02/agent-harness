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
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const get = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const dispatch = get('--dispatch');
if (!dispatch || !/^ctx_[0-9a-zA-Z_-]+$/.test(dispatch)) {
  process.stderr.write('watch-worker: --dispatch <ctx_…> is required\n');
  process.exit(5);
}
const pass = ['--model', '--effort', '--environment'].flatMap((f) => (get(f) ? [f, get(f)] : []));
const check = ['node', '~/.claude/scripts/worker-stall.cjs', '--dispatch', dispatch, ...pass].join(' ');
const watch = path.join(__dirname, 'watch.sh');
const base = ['--check', check, '--ok', 'done', '--wait', 'running'];
const run = (extra) => spawnSync('bash', [watch, ...extra, ...base], { stdio: 'inherit' }).status;

const once = run(['--once']);
if (once !== 0) process.exit(once === null ? 2 : once);
const loop = run(['--deadline', get('--deadline') || '2h30m', '--every', '120', '--checkpoint', '3000',
  '--why-wait', 'worker đang làm, coordinator không làm thay']);
process.exit(loop === null ? 2 : loop);
