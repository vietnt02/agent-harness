#!/usr/bin/env node
/**
 * worker-stall.cjs - one line for one Orca worker, in the "<state> [context]" form watch.sh judges:
 *   done <state>     the worker's Task ended (succeeded, failed, stopped, cancelled, abandoned)
 *   running <why>    a file in its worktree changed within --idle-min minutes (the checkout of a new
 *                    worktree is no change: `new-worktree=<n>m` while it is younger), and no API error streak;
 *                    or an agy terminal worker's last conversation step is that recent (it plans and
 *                    reads before it edits); or `waiting-coordinator`: its last `orca orchestration ask` has no reply yet, for
 *                    at most --ask-max minutes (then `stale ask-unanswered>…`)
 *   stale <why>      nothing in its worktree changed for --idle-min minutes (nor, for an agy terminal
 *                    worker, its conversation DB), or the worker's messages
 *                    since the last run hold >= --api-errors 502/503/429-type errors; an idle line
 *                    adds `holding=<name> <n>m pid=<pid>`, the longest-running process in the
 *                    worktree other than the agent, its shell and the helpers it started with (MCP
 *                    servers): a command waiting on input
 * A worker whose last transcript message (a tool call, a reply) is that recent runs too (`running
 * said=<n>m`): one that only reads changes no file. A worker silent past --idle-min shows `stale`: a cue to
 * look (worker-read twice, a few minutes apart), never to stop or rerun it (ntv-autopilot stages/build.md § 3). An agy worker
 * run in a terminal has no Orca transcript: no error count and no ask wait then (an unanswered ask
 * past --idle-min shows `stale`), and the line adds `agy-step=<n>m`, the age of the last write to its
 * own conversation DB (the newest one naming its worktree), which counts like a changed file. Anything it cannot read exits 1 with
 * stderr, never a state line, so watch.sh counts it as an error instead of waiting on it.
 * It reads worker-show, file times in the worktree and worker-read from a cursor kept between runs
 * ($TMPDIR/claude-worker-stall/<dispatch>.json), so each run reads only the messages new since the
 * last one; user messages (the brief, the spec) never count. It never reads `orca orchestration
 * check`, so it takes no message from the coordinator's inbox.
 * With --model (and --effort), an agy worker's model banner in its terminal (`Gemini 4 Neon (High)`; Orca
 * records no model for agy) is compared once it shows: a different model prints
 * `model-mismatch want=<slug> <effort> got=<banner>`, outside every --ok/--wait list, so the watch ends (`--once`
 * at once, the loop after two such checks).
 * A match is remembered beside the cursor so the model is not compared again; no banner yet, or no terminal, judges nothing.
 * Whenever a worker has a terminal, its tail is also checked for agy interactive cards waiting on a keypress:
 * the CLI survey card ("How's the CLI experience…" with `[0] Skip`) prints `blocked-prompt survey`, and a model intro card
 * ("Introducing …") prints `blocked-prompt intro` — both outside every --ok/--wait list so the watch ends
 * (`--once` at once, the loop after two such checks), without sending keys.
 *
 * With --environment <server>, the worker runs on a paired Orca: every orca call reads that server, and
 * its worktree is on the other machine, so instead of file times the worker runs while its newest message
 * or its terminal tail changed within --idle-min (`running said=<n>m`, `running tail=<n>m`; the tail is
 * remembered beside the cursor), else `stale idle>`. A terminal that repaints (a spinner, a clock in a TUI)
 * keeps the tail changing, so a stuck worker with one still reads `running`; a chat worker's tail is its
 * transcript and holds still.
 *   node ~/.claude/scripts/worker-stall.cjs --dispatch <ctx_id> [--environment <server>] [--idle-min 10] [--api-errors 3] [--ask-max 60] [--model <slug> [--effort <e>]]
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DONE = new Set(['succeeded', 'failed', 'stopped', 'cancelled', 'canceled', 'abandoned', 'completed']);
const API_ERROR = /HTTP[ /0-9.]*\b(502|503|429)\b|\b(502|503|429)[ :-]*(Bad Gateway|Service Unavailable|Too Many Requests)|RESOURCE_EXHAUSTED|\bUNAVAILABLE\b|Bad Gateway|Service Unavailable|Too Many Requests/;
const MAX_PAGES = 40;
// What Orca prints for a sent ask, in the worker's tool output: `Question msg_<id> sent.`
const ASK_SENT = /\bQuestion msg_\w+ sent\b/;
// What Orca says when a dispatch has no structured transcript (an agy worker run in a terminal).
const NO_TRANSCRIPT = /transcript_required|provider_unsupported|session_not_reported/;
const AGY_CONVERSATIONS = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations');

function args(argv) {
  const out = { dispatch: '', idle: 10, errors: 3, askMax: 60, model: '', effort: '', env: '' };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i + 1];
    if (argv[i] === '--dispatch') { out.dispatch = v || ''; i++; } else if (argv[i] === '--idle-min') { out.idle = Number(v); i++; } else if (argv[i] === '--api-errors') { out.errors = Number(v); i++; } else if (argv[i] === '--ask-max') { out.askMax = Number(v); i++; } else if (argv[i] === '--model') { out.model = v || ''; i++; } else if (argv[i] === '--effort') { out.effort = v || ''; i++; } else if (argv[i] === '--environment') { if (!v || v.startsWith('-')) out.bad = argv[i]; else out.env = v; i++; } else if (argv[i] === '-h' || argv[i] === '--help') { out.help = true; } else { out.bad = argv[i]; }
  }
  return out;
}

// `--environment <server>` appended to every orca call when the worker runs on a paired Orca.
const WHERE = [];
const orca = (a) => JSON.parse(execFileSync('orca', [...a, ...WHERE], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }));

// The text of the blocks a worker message carries (its words, tool output), never a user message.
function workerText(m) {
  if (!m || m.role === 'user') return '';
  return (m.blocks || []).map((b) => [b.text, typeof b.output === 'string' ? b.output : ''].filter(Boolean).join('\n')).join('\n');
}

// New worker messages since the saved cursor, counted for API errors; the cursor is moved on. The
// state also keeps whether the worker is waiting on its ask: an ask sent, and no message from the
// coordinator's side (a user message) after it.
function newErrors(dispatch, read = (a) => orca(a), stateDir = path.join(os.tmpdir(), 'claude-worker-stall')) {
  const file = path.join(stateDir, `${dispatch.replace(/[^\w-]/g, '_')}.json`);
  let state = {};
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first run */ }
  let cursor = state.cursor;
  let count = 0;
  // Orca rejects a cursor (`source_changed`) once the transcript's source identity moves, which a
  // working worker does between pages too: the run then reads from the start again, once. From a
  // saved cursor it keeps what it counted and only moves the cursor to the end, counting nothing
  // more, so old history is not new errors; a first run counts again from zero. A second rejection
  // ends the run with what it counted: a busy worker must not turn the watch into an error.
  let counting = true;
  let reset = false;
  let waiting = state.waiting || false; // false, or the time the ask was first seen
  let last = Number(state.last) || 0; // the time of the worker's newest message
  for (let page = 0; page < MAX_PAGES; page++) {
    const a = ['orchestration', 'worker-read', '--dispatch', dispatch, '--source', 'transcript', '--limit', '50', '--json'];
    if (cursor) a.push('--cursor', cursor);
    let r;
    try { r = read(a).result || {}; } catch (e) {
      if (!cursor || !/source_changed/.test(`${e.stderr || ''}${e.message || ''}`)) throw e;
      if (reset) break;
      reset = true; counting = !state.cursor; if (counting) count = 0; cursor = undefined; page = -1; waiting = false;
      continue;
    }
    const t = r.transcript || {};
    const msgs = t.messages || [];
    if (counting) for (const m of msgs) if (API_ERROR.test(workerText(m))) count++;
    for (const m of msgs) {
      if (m && m.role !== 'user') last = Math.max(last, Number(m.timestamp) || Date.parse(m.timestamp) || 0);
      if (m && m.role === 'user') waiting = false;
      else if (ASK_SENT.test(workerText(m))) waiting = waiting || Number(m.timestamp) || Date.now();
    }
    const next = t.nextCursor || r.cursor;
    // `limited` stays true on the last page when Orca clipped oversized text: an empty page or a
    // cursor that did not move is the end.
    const moved = next && next !== cursor;
    if (next) cursor = next;
    if (!t.limited || !msgs.length || !moved) break;
  }
  writeAtomic(stateDir, file, JSON.stringify({ cursor, waiting, last }));
  return count;
}

// A state file written whole (temp + rename): a reader never sees half of it, even with two watches on one dispatch.
function writeAtomic(dir, file, text) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (_) { /* judged again next run */ }
}

// How long after a worktree's birth its checkout may still be writing files.
const CHECKOUT_MS = 60 * 1000;

// The newest file time under `dir` (no .git, node_modules), stopping early once one is recent.
function changedSince(dir, sinceMs) {
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { if (fs.statSync(p).mtimeMs >= sinceMs) return path.relative(dir, p); } catch (_) { /* gone */ } }
    }
  }
  return null;
}

// Last write (ms) to the newest agy conversation DB whose trajectory metadata names `workspace`, or
// null. The DB runs in WAL mode, so a -wal file with content holds the latest steps; an empty one is
// what any reader's open leaves behind once agy has closed the DB, so it says nothing. A path continued
// by another path character (`<workspace>-2`) is another worktree. A DB last written before the
// worktree was created cannot be its worker's, so the newest-first scan stops there and costs only
// the conversations since then.
function agyLastStep(workspace, dir = AGY_CONVERSATIONS) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { return null; }
  const mtime = (p, emptyCounts = true) => { try { const st = fs.statSync(p); return emptyCounts || st.size > 0 ? st.mtimeMs : 0; } catch (_) { return 0; } };
  let born = 0;
  try { born = fs.statSync(workspace).birthtimeMs || 0; } catch (_) { /* no birth time: scan all */ }
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.db')); } catch (_) { return null; }
  const dbs = files.map((f) => path.join(dir, f)).map((p) => ({ p, m: Math.max(mtime(p), mtime(`${p}-wal`, false)) })).sort((a, b) => b.m - a.m);
  const needle = Buffer.from(workspace);
  const names = (buf) => {
    for (let i = buf.indexOf(needle); i >= 0; i = buf.indexOf(needle, i + 1)) {
      if (!/[\w./-]/.test(String.fromCharCode(buf[i + needle.length] ?? 0))) return true;
    }
    return false;
  };
  for (const { p, m } of dbs) {
    if (m < born) break;
    let db;
    try {
      db = new DatabaseSync(p, { readOnly: true });
      if (db.prepare('SELECT data FROM trajectory_metadata_blob').all().some((r) => r.data && names(Buffer.from(r.data)))) return m;
    } catch (_) { /* locked or another schema: not this worker's */ } finally { try { db?.close(); } catch (_) { /* closed */ } }
  }
  return null;
}

// The process that has run longest with its working directory in `workspace`, other than the agent,
// its shell and what the agent starts itself (its MCP servers: children of the agent, not of a shell),
// as ` holding=<name> <minutes>m pid=<pid>`, or '' (none, or lsof/ps unavailable). A command waiting
// on input that never comes (`npm exec` asking to install) shows here.
const NOT_HOLDING = /^-?(zsh|bash|sh|dash|fish|login|claude|agy|antigravity|codex|gemini|orca-provider-exec)$/;
function processes(dir) {
  const own = typeof process.getuid === 'function' ? ['-u', String(process.getuid())] : [];
  const out = execFileSync('lsof', ['-w', '-a', ...own, '-d', 'cwd', '-Fpn'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
  // lsof prints real paths (`/private/tmp`, not `/tmp`).
  let real = dir;
  try { real = fs.realpathSync(dir); } catch (_) { /* as given */ }
  const inside = (p) => [dir, real].some((d) => p === d || p.startsWith(`${d}/`));
  const pids = [];
  let pid = null;
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = line.slice(1);
    else if (line[0] === 'n' && pid && inside(line.slice(1))) pids.push(pid);
  }
  if (!pids.length) return [];
  const ps = execFileSync('ps', ['-o', 'pid=,ppid=,etime=,args=', '-p', pids.join(',')], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
  return ps.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: m[1], ppid: m[2], etime: m[3], args: m[4] }));
}
// `[[dd-]hh:]mm:ss` → seconds, minutes.
function secondsOf(etime) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime || '');
  return m ? Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3]) * 60 + Number(m[4]) : 0;
}
const minutesOf = (etime) => Math.floor(secondsOf(etime) / 60);
// The agent's own helpers (MCP servers, Orca's provider bridge) start with it, in its first second on
// the Claude agents measured. A command it runs comes after a model reply, and Codex and agy run it as
// `bash -lc '<cmd>'`, which bash replaces by the command: the agent's child too, told apart only by
// its later start.
const STARTED_WITH_S = 10;
function heldBy(workspace, list = processes) {
  let rows = [];
  try { rows = list(workspace); } catch (_) { return ''; }
  const name = (w) => path.basename(String(w || ''));
  const own = (r) => { const [a, b] = r.args.split(/\s+/); return NOT_HOLDING.test(name(a)) || (name(a) === 'node' && NOT_HOLDING.test(name(b))); };
  const shell = (r) => /^-?(zsh|bash|sh|dash|fish|login)$/.test(name(r.args.split(/\s+/)[0]));
  const agents = new Map(rows.filter((r) => own(r) && !shell(r)).map((r) => [r.pid, secondsOf(r.etime)]));
  const helper = (r) => !!r.ppid && agents.has(r.ppid) && agents.get(r.ppid) - secondsOf(r.etime) <= STARTED_WITH_S;
  const held = rows
    .filter((r) => !own(r) && !helper(r))
    .sort((x, y) => secondsOf(y.etime) - secondsOf(x.etime))[0];
  return held ? ` holding=${name(held.args.split(/\s+/)[0])} ${minutesOf(held.etime)}m pid=${held.pid}` : '';
}

// The time of the worker's newest message the last newErrors run saw (ms), or 0.
function lastMessage(dispatch, stateDir = path.join(os.tmpdir(), 'claude-worker-stall')) {
  try { return Number(JSON.parse(fs.readFileSync(path.join(stateDir, `${dispatch.replace(/[^\w-]/g, '_')}.json`), 'utf8')).last) || 0; } catch (_) { return 0; }
}

// Since when the last newErrors run saw the worker waiting on its ask (ms), or false.
function waitingAsk(dispatch, stateDir = path.join(os.tmpdir(), 'claude-worker-stall')) {
  try { return Number(JSON.parse(fs.readFileSync(path.join(stateDir, `${dispatch.replace(/[^\w-]/g, '_')}.json`), 'utf8')).waiting) || false; } catch (_) { return false; }
}

// The agy model banner in a terminal's text, as { slug, effort } (`Gemini 4 Neon (High)` -> gemini-4-neon, high).
const BANNER = /\bGemini\s+(\d+(?:\.\d+)?)\s+([A-Za-z]+)\s*\(([A-Za-z]+)\)/i;
function bannerOf(text) {
  const m = BANNER.exec(String(text || ''));
  return m ? { slug: `gemini-${m[1]}-${m[2].toLowerCase()}`, effort: m[3].toLowerCase(), text: m[0] } : null;
}

// agy CLI interactive prompt cards at the tail of a terminal waiting on a keypress.
// Only the last TAIL_LINES non-empty lines are checked so dismissed cards or docs above do not match.
const TAIL_LINES = 25;
const SURVEY_PROMPT = /How['’]s the CLI experience/;
const SURVEY_CHOICES = /\[0\]\s*Skip/;
const INTRO_PROMPT = /^[\s\u2500-\u257f|✨✦★]*Introducing\b/;
function blockedPrompt(text) {
  const tail = String(text || '').split('\n').filter((l) => l.trim()).slice(-TAIL_LINES);
  if (tail.some((l) => SURVEY_PROMPT.test(l)) && tail.some((l) => SURVEY_CHOICES.test(l))) return 'survey';
  if (tail.some((l) => INTRO_PROMPT.test(l))) return 'intro';
  return '';
}

// Read the worker's terminal output; returns '' when Orca cannot read it (`orca terminal read` exits
// non-zero when the terminal handle is closed/released or temporarily unreachable).
function readTerm(terminal, deps = {}) {
  if (!terminal) return '';
  try {
    return String((deps.readTerminal || ((h) => execFileSync('orca', ['terminal', 'read', '--terminal', h, ...WHERE],
      { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] })))(terminal) || '');
  } catch (_) { return ''; }
}

// The mismatch line, or '' when the banner matches, has not shown, or cannot be read. A match is saved.
function modelCheck(o, terminal, state, deps = {}, stateDir = path.join(os.tmpdir(), 'claude-worker-stall')) {
  if (!o.model || !terminal) return '';
  const file = path.join(stateDir, `${o.dispatch.replace(/[^\w-]/g, '_')}.model`);
  if (fs.existsSync(file)) return '';
  const text = readTerm(terminal, deps);
  if (!text) return '';
  // The last banner: the agent's own output may quote a model name above it.
  const all = text.match(new RegExp(BANNER.source, 'gi')) || [];
  const b = bannerOf(all[all.length - 1]);
  if (!b) return '';
  const suffix = /-(low|medium|high|xhigh)$/i.exec(o.model);
  const want = o.model.toLowerCase().replace(/-(low|medium|high|xhigh)$/, '');
  const effort = (o.effort || (suffix ? suffix[1] : '')).toLowerCase();
  if (b.slug !== want || (effort && b.effort !== effort)) {
    return `model-mismatch want=${want}${effort ? ` ${effort}` : ''} got="${b.text}" state=${state}`;
  }
  // Cache write errors (EACCES/ENOSPC from fs.mkdirSync/writeFileSync) are handled separately from
  // terminal reads; skipping the cache just re-reads on the next poll.
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(file, b.text);
  } catch (_) { /* not saved: read again next run */ }
  return '';
}

function status(o, deps = {}) {
  const show = deps.show || ((d) => orca(['orchestration', 'worker-show', '--dispatch', d, '--json']).result || {});
  const r = show(o.dispatch);
  const state = r.state || 'unknown';
  if (DONE.has(state)) return `done ${state}`;
  const termText = r.terminal ? readTerm(r.terminal, deps) : '';
  const blocked = blockedPrompt(termText);
  if (blocked) return `blocked-prompt ${blocked} state=${state}`;
  const mismatch = modelCheck(o, r.terminal, state, { ...deps, readTerminal: () => termText }, deps.stateDir);
  if (mismatch) return mismatch;
  let errors = 0;
  let terminal = false;
  try { errors = (deps.newErrors || newErrors)(o.dispatch); } catch (e) {
    if (!NO_TRANSCRIPT.test(`${e.stderr || ''}${e.message || ''}`)) throw e;
    terminal = true;
  }
  if (errors >= o.errors) return `stale api-errors=${errors} state=${state}`;
  if (o.env && o.env !== 'local') return remoteStatus(o, state, termText, deps);
  const workspace = String(r.workspace || '').split('::').pop();
  if (!workspace || !fs.existsSync(workspace)) throw new Error(`no worktree on disk for ${o.dispatch} (state=${state})`);
  const now = deps.now || Date.now();
  let step = '';
  let last = null;
  if (terminal) {
    last = (deps.agyLastStep || agyLastStep)(workspace);
    step = last ? ` agy-step=${Math.max(0, Math.floor((now - last) / 60000))}m` : ' agy-step=none';
  }
  const since = (deps.waitingAsk || waitingAsk)(o.dispatch);
  if (since) {
    const mins = Math.floor(((deps.now || Date.now()) - since) / 60000);
    const max = o.askMax || 60;
    return mins >= max ? `stale ask-unanswered>${max}m state=${state}` : `running waiting-coordinator ${mins}m state=${state}`;
  }
  const cutoff = now - o.idle * 60000;
  // The checkout writes every file of a new worktree at its birth: those times are no worker's edit,
  // so only files written after CHECKOUT_MS past it count; a worktree younger than --idle-min runs.
  let born = 0;
  try { born = fs.statSync(workspace).birthtimeMs || 0; } catch (_) { /* no birth time: every file counts */ }
  const recent = changedSince(workspace, born ? Math.max(cutoff, born + CHECKOUT_MS) : cutoff);
  if (recent) return `running changed=${recent}${step} state=${state}`;
  const said = terminal ? 0 : (deps.lastMessage || lastMessage)(o.dispatch);
  if (said >= cutoff) return `running said=${Math.max(0, Math.floor((now - said) / 60000))}m${step} state=${state}`;
  if (born >= cutoff) return `running new-worktree=${Math.max(0, Math.floor((now - born) / 60000))}m${step} state=${state}`;
  if (last && last >= cutoff) return `running${step} state=${state}`;
  return `stale idle>${o.idle}m${step}${(deps.heldBy || heldBy)(workspace)} state=${state}`;
}

// A worker on a paired Orca: no file times to read, so its newest message and its terminal tail decide.
function remoteStatus(o, state, termText, deps = {}) {
  const now = deps.now || Date.now();
  const cutoff = now - o.idle * 60000;
  const since = (deps.waitingAsk || waitingAsk)(o.dispatch);
  if (since) {
    const mins = Math.floor((now - since) / 60000);
    const max = o.askMax || 60;
    return mins >= max ? `stale ask-unanswered>${max}m state=${state}` : `running waiting-coordinator ${mins}m state=${state}`;
  }
  const said = (deps.lastMessage || lastMessage)(o.dispatch);
  // The tail is remembered on every run, so it counts from when it last changed, not from when the
  // messages went quiet; a tail first seen is dated by the newest message (it may be as old as that).
  const stateDir = deps.stateDir || path.join(os.tmpdir(), 'claude-worker-stall');
  const file = path.join(stateDir, `${o.dispatch.replace(/[^\w-]/g, '_')}.tail`);
  const tail = String(termText || '').split('\n').filter((l) => l.trim()).slice(-TAIL_LINES).join('\n');
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first run */ }
  let at = Number(seen.at) || 0;
  if (tail && tail !== seen.tail) {
    at = seen.tail === undefined ? (said || now) : now;
    writeAtomic(stateDir, file, JSON.stringify({ tail, at }));
  }
  if (said >= cutoff) return `running said=${Math.max(0, Math.floor((now - said) / 60000))}m state=${state}`;
  if (at >= cutoff) return `running tail=${Math.max(0, Math.floor((now - at) / 60000))}m state=${state}`;
  return `stale idle>${o.idle}m state=${state}`;
}

module.exports = { args, status, remoteStatus, bannerOf, blockedPrompt, modelCheck, newErrors, waitingAsk, lastMessage, workerText, changedSince, agyLastStep, heldBy, minutesOf, API_ERROR, ASK_SENT };
if (require.main !== module) return;

const o = args(process.argv.slice(2));
if (o.help) { process.stdout.write(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(0); }
if (o.bad || !o.dispatch || !(o.idle > 0) || !(o.errors > 0) || !(o.askMax > 0)) {
  process.stderr.write('usage: worker-stall.cjs --dispatch <ctx_id> [--environment <server>] [--idle-min <minutes > 0>] [--api-errors <n > 0>] [--ask-max <minutes > 0>] [--model <slug> [--effort <e>]]\n');
  process.exit(2);
}
if (o.env && o.env !== 'local') WHERE.push('--environment', o.env);
try {
  process.stdout.write(`${status(o)}\n`);
} catch (e) {
  const why = String(e.stderr || '').split('\n').find((l) => l.trim()) || String(e.message).split('\n')[0];
  process.stderr.write(`worker-stall: ${why}\n`);
  process.exit(1);
}
