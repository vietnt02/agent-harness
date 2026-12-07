#!/usr/bin/env node
'use strict';
/**
 * heavy.cjs - run a heavy command (a build, a full test suite, a dependency install) in one of N
 * slots shared by every agent on this machine, so parallel workers take turns instead of piling
 * their builds into memory at once. Turns go in order of arrival: a waiting command holds a ticket in
 * the slot dir, and a free slot goes to the worktree whose ticket is oldest, so a late arrival never
 * overtakes one that has waited. A slot, not a load threshold: a wait on "load below X" can stall
 * a lane for hours, a slot frees the moment its command ends. A dev server takes no slot: it runs for
 * the whole task and would hold one until it stops.
 *
 *   node ~/.claude/scripts/heavy.cjs -- <command> [args...]
 *   node ~/.claude/scripts/heavy.cjs -- sh -c '<command> && <command>'   (a compound command, env vars)
 *
 * A slot belongs to a worktree (the git top level of the cwd, else the cwd): a second heavy command
 * from the same worktree joins the slot its first one holds, so a worker's own install and build
 * never wait on each other. A slot is free again when its last holder exits; a holder whose process died
 * (killed, crashed) is dropped at the next look, and so is its ticket. The command's exit code comes back unchanged (127
 * when it cannot start); a signal sent to this wrapper goes on to the command.
 * On Windows a command that exists only as a .cmd or .bat (npm, pnpm, yarn) runs through cmd.exe,
 * so `-- npm ci` works there as it does elsewhere.
 * The slot dir sits in the machine's temp dir (`/tmp/agent-harness-<uid>` on macOS and Linux, the
 * user's temp dir on Windows), which every agent's sandbox can write (Codex's workspace-write
 * sandbox denies `~/.cache`), so every agent shares the same slots.
 * A slot only orders work and never stops it: with no usable slot dir (a sandbox that denies it), or after waiting HEAVY_MAX_WAIT seconds (a holder stuck, a test that hangs), the
 * command runs without a slot, with a warning naming who holds them. While it waits, a line every
 * HEAVY_NOTE_EVERY seconds says so, so a waiting command is not taken for a hung one.
 *
 * Each run appends one line to HEAVY_LOG: when it arrived, its worktree, the command's program (and
 * the subcommand words of a known build tool, never an argument, which can hold a token), how long it
 * waited, how many slots were busy, whether it ran without a slot and why (max-wait, no-dir,
 * killed-waiting), memory pressure on arrival, at start and at end (macOS), free RAM % on arrival and at
 * start, swap in use (macOS), how long it ran, its exit code. A log that cannot be written goes into the
 * slot dir instead (`heavy-log.jsonl`), else is skipped; past HEAVY_LOG_MAX_BYTES it turns over to <log>.1.
 * The default number of slots follows the machine: 8 GB of RAM kept for the system, Orca and agent
 * sessions, 4 GB for each heavy command (16 GB: 2 slots, 32 GB: 6), at least 1.
 *
 * Env: HEAVY_SLOTS (default from RAM, above), HEAVY_SLOTS_DIR (default <temp>/agent-harness-<uid>/heavy-slots),
 *      HEAVY_POLL_MS (default 2000), HEAVY_MAX_WAIT (seconds, default 1200),
 *      HEAVY_NOTE_EVERY (seconds, default 60),
 *      HEAVY_LOG (default ~/.cache/agent-harness/heavy-log.jsonl), HEAVY_LOG_MAX_BYTES (default 5242880).
 * State: <dir>/slot-<i>.json = { key, root, holders: [{ pid, since }] }; <dir>/wait-<pid>.json = { pid,
 * key, since, seen }, a waiting command's ticket, rewritten at each look; <dir>/.lock, a short mutex.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const cmd = sep >= 0 ? argv.slice(sep + 1) : argv;
if (!cmd.length) {
  process.stderr.write('usage: node heavy.cjs -- <command> [args...]\n');
  process.exit(2);
}

const ramSlots = () => Math.max(1, Math.floor((Math.round(os.totalmem() / 2 ** 30) - 8) / 4));
const SLOTS = Math.max(1, parseInt(process.env.HEAVY_SLOTS || '', 10) || ramSlots());
const uid = () => { try { return os.userInfo().uid; } catch (_) { return -1; } };
const TMP_BASE = process.platform === 'win32' ? os.tmpdir() : '/tmp';
const DIR = process.env.HEAVY_SLOTS_DIR
  || path.join(TMP_BASE, uid() >= 0 ? `agent-harness-${uid()}` : 'agent-harness', 'heavy-slots');
const POLL_MS = Math.max(10, parseInt(process.env.HEAVY_POLL_MS || '', 10) || 2000);
const MAX_WAIT_MS = Math.max(1, Number(process.env.HEAVY_MAX_WAIT) || 1200) * 1000;
const NOTE_MS = Math.max(1, Number(process.env.HEAVY_NOTE_EVERY) || 60) * 1000;
const LOG = process.env.HEAVY_LOG || path.join(os.homedir(), '.cache', 'agent-harness', 'heavy-log.jsonl');
const LOG_MAX = Math.max(1, Number(process.env.HEAVY_LOG_MAX_BYTES) || 5 * 1024 * 1024);
const LOCK = path.join(DIR, '.lock');
const TICKET = path.join(DIR, `wait-${process.pid}.json`);
const TICKET_STALE_MS = Math.max(60000, 10 * POLL_MS);
const LOCK_STALE_MS = 30000;

function topLevel(cwd) {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.toString().trim() || cwd;
  } catch (_) {
    return cwd;
  }
}
const ROOT = path.resolve(topLevel(process.cwd()));
const KEY = crypto.createHash('sha1')
  .update(process.platform === 'win32' ? ROOT.toLowerCase() : ROOT).digest('hex').slice(0, 16);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Runs fn while holding <dir>/.lock; a lock older than LOCK_STALE_MS belonged to a process that died
// inside this short section, and is taken over.
async function locked(fn) {
  for (;;) {
    try {
      fs.mkdirSync(LOCK);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const judged = fs.statSync(LOCK, { bigint: true });
        if (Date.now() - Number(judged.mtimeMs) > LOCK_STALE_MS) {
          // Renamed away, not removed in place: another process may have taken the stale lock over and made a
          // fresh one meanwhile; a renamed lock that is not the one judged stale goes back.
          const away = `${LOCK}.stale-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
          fs.renameSync(LOCK, away);
          const moved = fs.statSync(away, { bigint: true });
          if (moved.ino === judged.ino && moved.birthtimeNs === judged.birthtimeNs) fs.rmdirSync(away);
          else fs.renameSync(away, LOCK);
        }
      } catch (_) { /* released or taken over meanwhile */ }
      await sleep(20);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmdirSync(LOCK); } catch (_) { /* already gone */ }
  }
}

// Written to a temp file then renamed, so a writer killed mid-write never leaves a half file that
// would drop every live holder in it.
function write(file, slot) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(slot));
  fs.renameSync(tmp, file);
}
function drop(file) {
  try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
}

// The slots in use, each with its live holders; a slot left with none is removed. Call inside `locked`.
function inUse() {
  const out = [];
  for (const name of fs.readdirSync(DIR)) {
    const m = /^slot-(\d+)\.json$/.exec(name);
    if (!m) continue;
    const file = path.join(DIR, name);
    let slot = null;
    try { slot = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* half-written: treat as free */ }
    const before = slot && Array.isArray(slot.holders) ? slot.holders : [];
    const holders = before.filter((h) => h && Number.isInteger(h.pid) && alive(h.pid));
    if (!holders.length) {
      drop(file);
      continue;
    }
    if (holders.length !== before.length) write(file, { ...slot, holders });
    out.push({ index: Number(m[1]), file, slot: { ...slot, holders } });
  }
  return out;
}

// The live tickets of waiting commands, oldest first; a dead waiter's ticket is removed. Call inside `locked`.
function tickets() {
  const out = [];
  for (const name of fs.readdirSync(DIR)) {
    if (!/^wait-\d+\.json$/.test(name)) continue;
    const file = path.join(DIR, name);
    let t = null;
    try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* half-written: its writer rewrites it */ }
    if (!t || !Number.isInteger(t.pid)) continue;
    // A waiter rewrites its ticket at each look: one unseen for TICKET_STALE_MS belongs to a process that
    // died (its pid perhaps reused by another), and holds no place.
    if (t.pid !== process.pid && (!alive(t.pid) || Date.now() - (t.seen || t.since) > TICKET_STALE_MS)) drop(file);
    else out.push(t);
  }
  return out.sort((a, b) => a.since - b.since || a.pid - b.pid);
}

// Joins this worktree's slot, or takes a free one when this worktree is among the oldest waiters for
// the slots that are free; else leaves a ticket and returns the roots of the busy slots. `others`: the
// slots other worktrees held at that moment. `since`: when this command arrived.
function take(since) {
  const slots = inUse();
  const me = { pid: process.pid, since: Date.now() };
  const own = slots.find((s) => s.slot.key === KEY);
  const others = slots.filter((s) => s.slot.key !== KEY).length;
  if (own) {
    write(own.file, { ...own.slot, holders: [...own.slot.holders, me] });
    drop(TICKET);
    return { file: own.file, others };
  }
  write(TICKET, { pid: process.pid, key: KEY, since, seen: Date.now() });
  const held = new Set(slots.map((s) => s.slot.key));
  const queue = [...new Set(tickets().map((t) => t.key).filter((k) => !held.has(k)))];
  if (slots.length >= SLOTS || queue.indexOf(KEY) >= SLOTS - slots.length) {
    return { busy: slots.map((s) => s.slot.root), others, ahead: Math.max(0, queue.indexOf(KEY)) };
  }
  drop(TICKET);
  const used = new Set(slots.map((s) => s.index));
  let index = 0;
  while (used.has(index)) index += 1;
  const file = path.join(DIR, `slot-${index}.json`);
  write(file, { key: KEY, root: ROOT, holders: [me] });
  return { file, others };
}

// Programs whose next words are subcommands or script names (`npm run build`, `cargo test`); any other
// program logs its name alone, since its next word can be a password, a token or a client name.
const SUBCOMMANDS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx', 'uv', 'cargo', 'go', 'make',
  'mvn', 'gradle', 'gradlew', 'dotnet', 'poetry', 'pip', 'pip3', 'deno', 'turbo', 'nx', 'next', 'vitest',
  'jest', 'playwright', 'tsc']);
// The program and, for those above, up to two subcommand words: lowercase letters, `:`, `_` or `-`
// only, so a word with a digit, a dot, a capital or `=` (most secrets) ends it. `python -m <module>` too.
function commandName(words) {
  const program = path.basename(String(words[0] || '')).replace(/\.(?:exe|cmd|bat)$/i, '');
  const out = [program];
  const plain = (w) => /^[a-z][a-z:_-]{0,30}$/.test(w);
  if (/^python3?$/.test(program) && words[1] === '-m' && plain(words[2] || '')) return `${program} -m ${words[2]}`;
  if (!SUBCOMMANDS.has(program)) return program;
  for (const w of words.slice(1, 3)) {
    if (!plain(w)) break;
    out.push(w);
  }
  return out.join(' ');
}
function pressure() {
  if (process.platform !== 'darwin') return null;
  try {
    const n = Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    return Number.isFinite(n) ? n : null;
  } catch (_) { return null; }
}
function swapUsedMb() {
  if (process.platform !== 'darwin') return null;
  try {
    const m = /used\s*=\s*([\d.]+)M/.exec(execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }));
    return m ? Math.round(Number(m[1])) : null;
  } catch (_) { return null; }
}
const freePct = () => Math.round((os.freemem() / os.totalmem()) * 1000) / 10;
function logRun(entry) {
  for (const log of [LOG, path.join(DIR, 'heavy-log.jsonl')]) {
    try {
      fs.mkdirSync(path.dirname(log), { recursive: true });
      try { if (fs.statSync(log).size > LOG_MAX) fs.renameSync(log, `${log}.1`); } catch (_) { /* no log yet */ }
      fs.appendFileSync(log, `${JSON.stringify(entry)}\n`);
      return;
    } catch (_) { /* a log never changes the command's outcome */ }
  }
}

function give(file) {
  let slot;
  try { slot = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return; }
  const holders = (slot.holders || []).filter((h) => h && h.pid !== process.pid && alive(h.pid));
  if (holders.length) write(file, { ...slot, holders });
  else drop(file);
}

let child = null;

async function main() {
  let got = null;
  const t0 = Date.now();
  let noted = 0;
  let reason = null;
  let others = null;
  const arrive = { pressure: pressure(), freePct: freePct() };
  let started = null;
  let finish = null;
  // A signal before the command starts (a waiter whose tool call timed out) still leaves a log line.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      if (child) {
        try { child.kill(sig); } catch (_) { /* already gone */ }
      } else if (finish) {
        finish(128 + (os.constants.signals[sig] || 1));
      } else {
        reason = reason || 'killed-waiting';
        drop(TICKET);
        logRun({ at: new Date(t0).toISOString(), root: ROOT, cmd: commandName(cmd), waitedMs: Date.now() - t0, slotsBusy: others,
          slots: SLOTS, slot: false, reason, pressureArrive: arrive.pressure, freePctArrive: arrive.freePct, exit: 128 + (os.constants.signals[sig] || 1) });
        process.exit(128 + (os.constants.signals[sig] || 1));
      }
    });
  }
  try {
    fs.mkdirSync(DIR, { recursive: true });
    for (;;) {
      got = await locked(() => take(t0));
      others = got.others;
      if (got.file) break;
      const waited = Date.now() - t0;
      const held = `${got.busy.length}/${SLOTS} held${got.busy.length ? ` by: ${got.busy.join(', ')}` : ''}${got.ahead ? `; ${got.ahead} waiting ahead` : ''}`;
      if (waited >= MAX_WAIT_MS) {
        drop(TICKET);
        process.stderr.write(`heavy: waited ${Math.round(waited / 1000)}s for a slot (${held}); running without a slot\n`);
        got = null;
        reason = 'max-wait';
        break;
      }
      if (!noted) {
        process.stderr.write(`heavy: waiting for a slot (${held})\n`);
        noted = Date.now();
      } else if (Date.now() - noted >= NOTE_MS) {
        process.stderr.write(`heavy: still waiting for a slot after ${Math.round(waited / 1000)}s (${held})\n`);
        noted = Date.now();
      }
      await sleep(POLL_MS);
    }
  } catch (e) {
    drop(TICKET);
    process.stderr.write(`heavy: no usable slot dir ${DIR} (${e.code || e.message}); running without a slot\n`);
    got = null;
    reason = 'no-dir';
  }
  const waitedMs = Date.now() - t0;
  started = { pressure: pressure(), freePct: freePct(), swapMb: swapUsedMb() };
  const ran = Date.now();
  let finished = false;
  finish = async (code) => {
    if (finished) return;
    finished = true;
    if (got && got.file) {
      try { await locked(() => give(got.file)); } catch (_) { /* the next look drops a dead holder */ }
    }
    logRun({
      at: new Date(t0).toISOString(), root: ROOT, cmd: commandName(cmd), waitedMs, slotsBusy: others, slots: SLOTS,
      slot: Boolean(got && got.file), reason,
      pressureArrive: arrive.pressure, pressureStart: started.pressure, pressureEnd: pressure(),
      freePctArrive: arrive.freePct, freePct: started.freePct, swapMb: started.swapMb, durationMs: Date.now() - ran, exit: code,
    });
    process.exit(code);
  };
  const start = (shim) => {
    const viaCmd = Boolean(shim);
    try {
      child = viaCmd ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine([shim, ...cmd.slice(1)])}"`],
        { stdio: 'inherit', windowsVerbatimArguments: true }) : spawn(cmd[0], cmd.slice(1), { stdio: 'inherit' });
    } catch (e) {
      const found = viaCmd ? null : cmdShim(e);
      if (found) return start(found);
      process.stderr.write(`heavy: cannot start ${cmd[0]}: ${e.message}\n`);
      return finish(127);
    }
    child.on('error', (e) => {
      const found = viaCmd ? null : cmdShim(e);
      if (found) return start(found);
      process.stderr.write(`heavy: cannot start ${cmd[0]}: ${e.message}\n`);
      return finish(127);
    });
    child.on('exit', (code, signal) => {
      // cmd.exe answers a name it cannot find with 9009: the same "cannot start" as 127 elsewhere.
      if (viaCmd && code === 9009) return finish(127);
      return finish(code === null ? 128 + (os.constants.signals[signal] || 1) : code);
    });
    return undefined;
  };
  start(null);
}

// Windows starts only .exe files directly: a command that failed to start and exists as a .cmd or .bat
// (npm is npm.cmd) is retried through cmd.exe with that file's path; one that exists nowhere is not, so it
// still ends as 127.
function cmdShim(e) {
  if (process.platform !== 'win32' || (e.code !== 'ENOENT' && e.code !== 'EINVAL')) return null;
  const name = cmd[0];
  const isShim = (f) => /\.(?:cmd|bat)$/i.test(f) && fs.existsSync(f);
  if (/[\\/]/.test(name)) return isShim(name) ? name : null;
  const names = /\.(?:cmd|bat)$/i.test(name) ? [name] : [`${name}.cmd`, `${name}.bat`];
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const n of names) if (isShim(path.join(dir, n))) return path.join(dir, n);
  }
  return null;
}
// One cmd.exe command line; an argument holding spaces or cmd metacharacters is quoted.
function cmdLine(words) {
  return words.map((w) => (/^[\w.,:=@%+\/\\-]+$/.test(w) ? w : `"${String(w).replace(/"/g, '""')}"`)).join(' ');
}

main().catch((e) => {
  process.stderr.write(`heavy: ${e.message}\n`);
  process.exit(1);
});
