#!/usr/bin/env node
/**
 * fixture-replay.cjs - replays the agy bridge fixtures (`run.cjs`) apart from the hook that asked for it,
 * so a worker launch never waits on the whole run. worker-start-receipt starts it detached with
 * `node fixture-replay.cjs <runner> <result file> <versions JSON>`; it records `running` with its pid,
 * runs the runner to the end, then records the runner's exit, stdout and stderr in the result file, which
 * the hook reads on its next call (`agyVersionLines`, `pendingReplayLines`).
 */
const { spawnSync } = require('child_process');
const fs = require('fs');

// Ten minutes: far past a full run (13 s on the Mac); only a hung runner reaches it.
const LIMIT_MS = 10 * 60 * 1000;

function write(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function replay(runner, resultFile, versions, limitMs = LIMIT_MS) {
  const at = new Date().toISOString();
  write(resultFile, { state: 'running', pid: process.pid, versions, at });
  const r = spawnSync(process.execPath, [runner], { encoding: 'utf8', timeout: limitMs, maxBuffer: 16 * 1024 * 1024 });
  write(resultFile, { state: 'done', versions, at, status: r.status, signal: r.signal || null,
    stdout: String(r.stdout || ''), stderr: String(r.stderr || (r.error ? String(r.error) : '')), reported: false });
}

if (require.main === module) {
  const [runner, resultFile, versions] = process.argv.slice(2);
  try { replay(runner, resultFile, JSON.parse(versions)); } catch (_) { /* nothing to tell: the hook sees no result */ }
}

module.exports = { replay, LIMIT_MS };
