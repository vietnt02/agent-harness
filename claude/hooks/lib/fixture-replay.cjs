#!/usr/bin/env node
/**
 * fixture-replay.cjs - replays the agy bridge fixtures (`run.cjs`) apart from the hook that asked for it,
 * so a worker launch never waits on the whole run. worker-start-receipt claims the lock (`claim`), then
 * starts this file detached with `node fixture-replay.cjs <runner> <result file> <lock dir> <meta JSON>`;
 * it runs the runner to the end, records its exit, stdout and stderr in the result file, which the hook
 * reads on a later call (`pendingReplayLines`), and frees the lock.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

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

// The lock is a directory: creating it is atomic, so of two launches at once one gets it. The replay's pid
// goes into a file inside it, written after; until then the lock is judged by the directory's age. A lock
// whose replay died, or that outlived the replay's own limit, is taken over by renaming it away (atomic:
// of two that judge it stale, one rename wins) and creating it again. Returns a function that records the
// replay's pid, or null when a replay is already going.
function claim(lockDir, now = Date.now()) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(lockDir);
      return (pid) => { try { fs.writeFileSync(path.join(lockDir, 'pid'), String(pid)); } catch (_) { /* judged by age */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') return null;
      let judged;
      try { judged = fs.statSync(lockDir, { bigint: true }); } catch (_) { continue; /* freed meanwhile: try again */ }
      const age = now - Number(judged.mtimeMs);
      let pid = 0;
      try { pid = Number(fs.readFileSync(path.join(lockDir, 'pid'), 'utf8')); } catch (_) { /* not written yet */ }
      const stale = age > LIMIT_MS + 60000 || (pid > 0 ? !alive(pid) : age > 30000);
      if (!stale) return null;
      const away = `${lockDir}.stale-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
      try { fs.renameSync(lockDir, away); } catch (_) { return null; /* another launch took it over */ }
      // Between judging and renaming, another launch may have taken the stale lock over and made a fresh one:
      // what was renamed is then that fresh lock, so it goes back and this launch stands down.
      let moved = null;
      try { moved = fs.statSync(away, { bigint: true }); } catch (_) { /* gone */ }
      if (moved && (moved.ino !== judged.ino || moved.birthtimeNs !== judged.birthtimeNs)) {
        try { fs.renameSync(away, lockDir); } catch (_) { /* a third launch holds it now: both are fresh locks */ }
        return null;
      }
      try { fs.rmSync(away, { recursive: true, force: true }); } catch (_) { /* a leftover, harmless */ }
    }
  }
  return null;
}

// Frees the lock only if it is still this replay's: an overdue lock (a machine asleep mid-replay) may have
// been taken over by another replay, whose lock stays.
function release(lockDir, owner = process.pid) {
  let pid = 0;
  try { pid = Number(fs.readFileSync(path.join(lockDir, 'pid'), 'utf8')); } catch (_) { /* not written: ours, if any */ }
  if (pid > 0 && pid !== owner) return;
  try { fs.rmSync(lockDir, { recursive: true, force: true }); } catch (_) { /* a later claim takes it over */ }
}

// The lock is freed before the verdict is written: whoever sees the verdict can start the next replay.
function replay(runner, resultFile, lockDir, meta, limitMs = LIMIT_MS) {
  const at = new Date().toISOString();
  let r;
  try {
    r = spawnSync(process.execPath, [runner], { encoding: 'utf8', timeout: limitMs, maxBuffer: 16 * 1024 * 1024 });
  } finally {
    release(lockDir);
  }
  writeJson(resultFile, { ...meta, state: 'done', at, status: r.status, signal: r.signal || null,
    stdout: String(r.stdout || ''), stderr: String(r.stderr || (r.error ? String(r.error) : '')), reported: false });
}

if (require.main === module) {
  const [runner, resultFile, lockFile, meta] = process.argv.slice(2);
  try { replay(runner, resultFile, lockFile, JSON.parse(meta)); } catch (_) { /* nothing to tell: no result, the lock is freed */ }
}

module.exports = { replay, claim, release, writeJson, alive, LIMIT_MS };
