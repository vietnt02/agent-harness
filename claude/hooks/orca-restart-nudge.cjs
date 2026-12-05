#!/usr/bin/env node
/**
 * orca-restart-nudge.cjs - UserPromptSubmit: when Orca's runtime restarted since this session's last
 * prompt (its `runtimeId` in `orca status --json` changed) and the session has started workers
 * (`orca orchestration worker-start` in its transcript), say once: a worker that was waiting on a
 * background command or a message is never told, and the coordinator's own `watch.sh` loops died
 * with the old runtime (ntv-autopilot adapters/orca.md, Khi có sự cố). Never blocks; the note comes back as
 * additionalContext. State: one small file per session under ~/.cache/agent-harness/orca-restart/.
 * A session that never started a worker costs no `orca` call. Fails open on any error.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const STATE_DIR = process.env.ORCA_RESTART_STATE_DIR || path.join(os.homedir(), '.cache', 'agent-harness', 'orca-restart');
const NOTE =
  'orca-restart-nudge: Orca restarted since your last turn, and this session runs workers. A worker that was ' +
  'waiting on a background command or on a message is not told: `orca orchestration worker-list --run <your run> --json`, then ' +
  '`orca orchestration send` to each worker not yet `worker_done` ("Orca vừa khởi động lại: kiểm lệnh nền của ' +
  'bạn rồi làm tiếp"). Your own `watch.sh` loops died with the old runtime: start them again.';

// The runtime id Orca reports now, or null. Tests hand it in a file (ORCA_RESTART_STATUS), so they
// never ask the machine's Orca.
function runtimeId() {
  const out = process.env.ORCA_RESTART_STATUS ? fs.readFileSync(process.env.ORCA_RESTART_STATUS, 'utf8')
    : execFileSync('orca', ['status', '--json'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out)?.result?.runtime?.runtimeId || null;
}

// Whether the transcript holds a `worker-start` this session ran (a Bash tool call naming it).
function startedWorkers(transcript) {
  const text = fs.readFileSync(transcript, 'utf8');
  // The command runs `orca orchestration worker-start` (first, or after `&&`, `;`, `|`, a newline, env assignments),
  // not a command that only names it (`grep "orchestration worker-start" …`).
  return /"command":"(?:(?:[^"\\]|\\.)*?(?:&&|;|\|\||\\n|\()\s*)?(?:[A-Z_][A-Z0-9_]*=\S*\s+)*orca\s+orchestration\s+worker-start\b/.test(text);
}

function nudge(input) {
  const sid = String(input.session_id || '').replace(/[^\w-]/g, '');
  if (!sid || !input.transcript_path) return null;
  const file = path.join(STATE_DIR, `${sid}.json`);
  let state = {};
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first prompt */ }
  if (!state.workers) {
    if (!startedWorkers(input.transcript_path)) return null;
    state.workers = true;
  }
  const now = runtimeId();
  if (!now) return null;
  const restarted = Boolean(state.runtimeId) && state.runtimeId !== now;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...state, runtimeId: now }));
  return restarted ? NOTE : null;
}

module.exports = { nudge, startedWorkers, NOTE };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const note = nudge(JSON.parse(raw));
    if (note) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: note } }));
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
