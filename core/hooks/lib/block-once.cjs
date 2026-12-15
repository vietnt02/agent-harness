'use strict';
/**
 * block-once.cjs - a nudge before a command runs. PreToolUse context reaches the model only after the
 * command ran, so a reminder that must land first is a block; but it is said once: the same command
 * run again within TTL_MS passes; a hook that knows what the reminder is about keys it (`firstTimeFor`), said
 * once per key in the session. For process only: what reaches others or cannot be undone keeps a
 * hard block. One file per session and hook, written whole (temp + rename), since hooks on one call run
 * in parallel.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TTL_MS = 10 * 60 * 1000;
const DIR = path.join(os.tmpdir(), 'claude-block-once');
const safe = (s) => String(s).replace(/[^\w-]/g, '_');

// True the first time this session runs `command` under `hook` (block it with the reminder); false
// when it ran within TTL_MS already (let it through). No session id: always true, as before.
function firstTime(sessionId, hook, command, now = Date.now()) {
  return remember(sessionId, hook, `c:${hash(String(command).trim())}`, now, TTL_MS);
}

// True the first time this session meets `key` under `hook`; false ever after in the session. For a hook
// that knows what the reminder is about (a PR, a repo): a rerun that only changed other words of the
// command, or split it as another hook asked, is the same slip and passes.
function firstTimeFor(sessionId, hook, key, now = Date.now()) {
  return remember(sessionId, hook, `k:${hash(String(key))}`, now, Infinity);
}

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

// Records `key` as seen now; true when it was not seen within `ttl`. Entries of a command expire after
// TTL_MS; entries of a key stay for the session.
function remember(sessionId, hook, key, now, ttl) {
  if (!sessionId) return true;
  const file = path.join(DIR, `${safe(sessionId)}.${safe(hook)}.json`);
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first time */ }
  const was = seen[key];
  seen[key] = now;
  for (const [k, t] of Object.entries(seen)) if (!k.startsWith('k:') && now - t > TTL_MS) delete seen[k];
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(seen));
    fs.renameSync(tmp, file);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left */ }
  }
  return !(was && now - was <= ttl);
}

// The line that tells the model a rerun passes; empty when there is no session to remember it by.
const again = (sessionId) => (sessionId ? ' Said once: if the command is right as it is, run it again unchanged and it passes.' : '');

// The line for a reminder keyed by `firstTimeFor`: said once for `what` in this session.
const againFor = (sessionId, what) => (sessionId ? ` Said once for ${what} in this session: if the command is right, run it again and it passes.` : '');

module.exports = { firstTime, firstTimeFor, again, againFor, TTL_MS };
