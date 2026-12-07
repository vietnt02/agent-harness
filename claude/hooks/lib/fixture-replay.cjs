#!/usr/bin/env node
/**
 * fixture-replay.cjs - replays the agy bridge fixtures (`run.cjs`) apart from the hook that asked for it,
 * so a worker launch never waits on the whole run. worker-start-receipt claims the lock (`claim`), then
 * starts this file detached with `node fixture-replay.cjs <runner> <result file> <lock file> <meta JSON>`;
 * it runs the runner to the end, records its exit, stdout and stderr in the result file, which the hook
 * reads on a later call (`pendingReplayLines`), and frees the lock.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');

// Ten minutes: far past a full run (13-17 s measured); only a hung runner reaches it.
const LIMIT_MS = 10 * 60 * 1000;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Whole-file write: temp then rename. Windows refuses a rename over a file another process has open
// (EPERM/EBUSY/EACCES: every Bash hook reads the result file), so the rename is tried again for up to 2 s.
function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 100 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch (_) { /* gone */ } throw e; }
      pause(20);
    }
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// The lock is a file only one process can create (`wx`). One whose replay died, or that outlived the
// replay's own limit, is taken over. Returns a function that records the replay's pid, or null when a
// replay is already going.
function claim(lockFile, now = Date.now()) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeSync(fd, JSON.stringify({ at: now }));
      fs.closeSync(fd);
      return (pid) => { try { fs.writeFileSync(lockFile, JSON.stringify({ at: now, pid })); } catch (_) { /* replay frees it */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') return null;
      let held = {};
      try { held = JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch (_) { /* half written: judge by age */ }
      const age = now - Number(held.at || 0);
      const stale = age > LIMIT_MS + 60000 || (held.pid ? !alive(held.pid) : age > 30000);
      if (!stale) return null;
      try { fs.rmSync(lockFile, { force: true }); } catch (_) { return null; }
    }
  }
  return null;
}

// The lock is freed before the verdict is written: whoever sees the verdict can start the next replay.
function replay(runner, resultFile, lockFile, meta, limitMs = LIMIT_MS) {
  const at = new Date().toISOString();
  let r;
  try {
    r = spawnSync(process.execPath, [runner], { encoding: 'utf8', timeout: limitMs, maxBuffer: 16 * 1024 * 1024 });
  } finally {
    try { fs.rmSync(lockFile, { force: true }); } catch (_) { /* a later claim takes it over */ }
  }
  writeJson(resultFile, { ...meta, state: 'done', at, status: r.status, signal: r.signal || null,
    stdout: String(r.stdout || ''), stderr: String(r.stderr || (r.error ? String(r.error) : '')), reported: false });
}

if (require.main === module) {
  const [runner, resultFile, lockFile, meta] = process.argv.slice(2);
  try { replay(runner, resultFile, lockFile, JSON.parse(meta)); } catch (_) { /* nothing to tell: no result, the lock is freed */ }
}

module.exports = { replay, claim, writeJson, alive, LIMIT_MS };
