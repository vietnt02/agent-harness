#!/usr/bin/env node
/**
 * claude-hook-bridge.cjs - runs the harness hooks on Antigravity (agy) as Claude Code runs them.
 *
 * Usage in ~/.gemini/config/hooks.json:
 *   node ~/.gemini/config/claude-hook-bridge.cjs <PreInvocation|PreToolUse|PostToolUse|Stop>
 *
 * One registry for both agents: the hooks of settings/claude-settings.shared.json, by event and tool
 * matcher. The bridge only translates: agy's tool call into Claude's tool name and input, agy's
 * transcript into a Claude-format copy, each hook's result (exit 2, permissionDecision, Stop's
 * decision: block, additionalContext) into agy's answer. No guard logic lives here.
 * - PreToolUse: every registry hook matching the tool; a block denies the call, context is said at the
 *   next PreInvocation. agy-only: the 24,000-byte cap of ~/.gemini/config/AGENTS.md, and the umbrella's
 *   sub-repo rules (the umbrella workspace's project hook `nap-context-repo-con`, whose AGENTS.md content is
 *   injected, since agy cannot run a Claude project hook).
 * - PostToolUse: the registry's PostToolUse (PostToolUseFailure on an error) hooks, with the command's
 *   output read from the transcript; a fixture replay's verdict is told on the next command.
 * - Stop (not a worker, which reports through worker_done): the registry's Stop hooks; a block sends the turn back once (continuationActive is
 *   stop_hook_active).
 * - PreInvocation: Agy's copies of the shared rules refreshed from their source, queued context, the secret-mention reminder on a new user message, the sub-repo
 *   reset after a compaction, and the Orca restart nudge once this session started a worker.
 * Fails open on any unexpected error.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const HOOKS_DIR = path.join(CLAUDE_DIR, 'hooks');
const AGY_AGENTS_MD = path.join(HOME, '.gemini', 'config', 'AGENTS.md');

let platformLib = null;
try {
  platformLib = require(path.join(HOOKS_DIR, 'lib', 'platform.cjs'));
} catch (_) {
  try {
    platformLib = require(path.join(__dirname, '..', 'core', 'hooks', 'lib', 'platform.cjs'));
  } catch (_) {
    platformLib = null;
  }
}

const expandHome = (p) => (platformLib ? platformLib.expandHome(p, HOME) : String(p || '').replace(/^~(?=[/\\]|$)/, HOME));
const samePath = (a, b) => (platformLib ? platformLib.samePath(a, b) : a === b);

const EVENT = process.argv[2] || process.env.ORCA_ANTIGRAVITY_EVENT || '';

const TOOL_MAP = {
  read_file: 'Read',
  view_file: 'Read',
  write_file: 'Write',
  write_to_file: 'Write',
  edit_file: 'Edit',
  replace_file_content: 'Edit',
  multi_replace_file_content: 'Edit',
  run_command: 'Bash',
  grep_search: 'Grep',
  find_by_name: 'Glob',
  ask_question: 'AskUserQuestion',
};

const WORKER_START = /(?:^|[;&|({\n]\s*|\b(?:then|do)\s+)(?:\w+=\S*\s+)*orca\s+orchestration\s+worker-start\b/;
const ORCA_SEND = /(?:^|[;&|({\n]\s*|\b(?:then|do)\s+)(?:\w+=\S*\s+)*orca\s+orchestration\s+send\b/;

// A Claude hook from this checkout (the bridge is linked from it), so bridge and hook always change
// together; the installed copy when this checkout lacks it.
const localHook = (rel) => {
  const local = path.join(__dirname, '..', 'core', 'hooks', rel);
  return fs.existsSync(local) ? local : path.join(HOOKS_DIR, rel);
};

function findUmbrellaNapHook(cwd) {
  let dir = path.resolve(cwd || process.cwd());
  while (true) {
    const candidate = path.join(dir, '.claude', 'hooks', 'nap-context-repo-con.cjs');
    if (fs.existsSync(candidate)) return { root: dir, hookPath: candidate };
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// The JSONL transcript of this conversation, preferring `transcript_full.jsonl` when present so
// long tool outputs and planner replies are not truncated. agy chat (Orca's agy runtime) passes
// `transcriptPath` as `<home>/conversations/<id>.db`, a SQLite file; its JSONL copy is under
// `<home>/brain/<id>/.system_generated/logs/`.
function transcriptFile(payload) {
  const tp = typeof payload.transcriptPath === 'string' ? payload.transcriptPath : '';
  try {
    if (tp.endsWith('.db')) {
      const id = String(payload.conversationId || path.basename(tp, '.db'));
      const logsDir = path.join(path.dirname(path.dirname(tp)), 'brain', id, '.system_generated', 'logs');
      const full = path.join(logsDir, 'transcript_full.jsonl');
      if (fs.existsSync(full)) return full;
      const jsonl = path.join(logsDir, 'transcript.jsonl');
      return fs.existsSync(jsonl) ? jsonl : tp;
    }
    if (tp && path.basename(tp) === 'transcript.jsonl') {
      const full = path.join(path.dirname(tp), 'transcript_full.jsonl');
      if (fs.existsSync(full)) return full;
    }
    return tp;
  } catch (_) {
    return tp;
  }
}

// Real agy CLI wraps USER_INPUT.content in `<USER_REQUEST>\n...\n</USER_REQUEST>` (often followed by
// `<ADDITIONAL_METADATA>`): unwrap it before passing to intent/gate/Orca-message filters.
function stripUserRequest(text) {
  const s = String(text || '');
  const m = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  return (m ? m[1] : s).trim();
}

function isJsonlTranscript(file) {
  return Boolean(file && !file.endsWith('.db') && fs.existsSync(file));
}

// An answered ask_question as Claude Code writes an answered AskUserQuestion
// (`User has answered your questions: "<question>"="<answer>", …`), which the hooks parse; agy writes
// one `A<n>: <answer>` line per question.
const TRANSCRIPT_GAP = { type: 'GAP' };
function askResult(questions, content) {
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const pairs = [...String(content).matchAll(/^A(\d+):[ \t]*(.*)$/gm)]
    .map((m) => `"${esc(questions[Number(m[1]) - 1]?.question || '')}"="${esc(m[2].trim())}"`);
  return `User has answered your questions: ${pairs.join(', ')}. You can now continue with the user's answers in mind.`;
}

// Convert agy JSONL records into Claude-format records, so the shared hooks read agy's session as a
// Claude transcript: the user's words, the replies, each tool call as `tool_use` and its result as
// `tool_result` (what was read, run or answered). agy writes a step's k tool calls on one
// PLANNER_RESPONSE, then their results as the next k GENERIC records, in call order. `thinking` is never copied.
function agyRecordsToClaudeObjects(records, cwd = process.cwd()) {
  const out = [];
  let pending = [];
  for (const r of records) {
    // Records left out between the head and the tail of a long transcript: no result pairs across it.
    if (r === TRANSCRIPT_GAP) { pending = []; continue; }
    if (r?.type === 'USER_INPUT' && typeof r.content === 'string') {
      pending = [];
      const rec = { type: 'user', message: { content: stripUserRequest(r.content) } };
      if (r.created_at || r.timestamp) rec.timestamp = r.created_at || r.timestamp;
      out.push(rec);
    } else if (r?.type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(r.tool_calls) ? r.tool_calls.filter((t) => t && typeof t.name === 'string') : [];
      const content = [];
      if (typeof r.content === 'string' && (r.content || !calls.length)) content.push({ type: 'text', text: r.content });
      pending = calls.map((t, i) => {
        const call = mapToolCall(t, cwd, false);
        const id = `agy_${r.step_index ?? out.length}_${i}`;
        content.push({ type: 'tool_use', id, name: call.claudeTool || call.agyTool, input: call.claudeTool ? call.input : call.args });
        return { id, questions: call.claudeTool === 'AskUserQuestion' ? call.input.questions : null };
      });
      if (content.length) out.push({ type: 'assistant', message: { content } });
    } else if (r?.type === 'GENERIC' && pending.length && typeof r.content === 'string') {
      const { id, questions } = pending.shift();
      const text = questions ? askResult(questions, r.content) : r.content;
      out.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
    }
  }
  return out;
}

function agyRecordsToClaudeLines(records, cwd) {
  return agyRecordsToClaudeObjects(records, cwd).map((o) => JSON.stringify(o));
}


function capBytesByLine(text, maxBytes = 24000) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const lines = text.split('\n');
  const kept = [];
  let bytes = 0;
  for (const l of lines) {
    const add = Buffer.byteLength(kept.length ? '\n' + l : l, 'utf8');
    if (bytes + add > maxBytes) break;
    kept.push(l);
    bytes += add;
  }
  if (!kept.length) {
    const sliced = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, '');
    return `${sliced}\n[truncated at 24,000 bytes]`;
  }
  return `${kept.join('\n')}\n[truncated at 24,000 bytes]`;
}

// The GENERIC record holding the result of `command`: the latest PLANNER_RESPONSE whose tool calls run
// it (at or before `stepIdx` when agy sends one), then the GENERIC record in that call's position after
// it. Its result written or not yet, never an older step's: that step's result is no answer for this run.
function stepResult(records, command, stepIdx) {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (r.type !== 'PLANNER_RESPONSE' || !Array.isArray(r.tool_calls)) continue;
    if (typeof stepIdx === 'number' && typeof r.step_index === 'number' && r.step_index > stepIdx) continue;
    const pos = r.tool_calls.findIndex((t) => t?.name === 'run_command' && String(normalizeArgs(t.args).CommandLine || '') === command);
    if (pos < 0) continue;
    let seen = 0;
    for (let j = i + 1; j < records.length; j++) {
      if (records[j].type === 'PLANNER_RESPONSE' || records[j].type === 'USER_INPUT') break;
      if (records[j].type !== 'GENERIC') continue;
      if (seen++ === pos) return typeof records[j].content === 'string' ? records[j].content : null;
    }
    return null;
  }
  return null;
}

// A command's output, read from agy's transcript (agy's PostToolUse payload carries none). agy may run
// the hook before it writes the result: read again for up to ~1 s.
function readStepOutput(payload, command) {
  try {
    const tf = transcriptFile(payload);
    if (isJsonlTranscript(tf)) {
      for (let attempt = 0; attempt < 6; attempt++) {
        if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        const content = stepResult(readJsonLines(tf, 2 * 1024 * 1024, false), command, payload.stepIdx);
        if (content !== null) {
          const marker = 'Command output:\n';
          const idx = content.indexOf(marker);
          return idx >= 0 ? content.slice(idx + marker.length) : content;
        }
      }
    }
  } catch (_) {}
  return String(payload.toolOutput || payload.output || '');
}

function readOrcaRuntimeId() {
  try {
    const out = process.env.ORCA_RESTART_STATUS
      ? fs.readFileSync(process.env.ORCA_RESTART_STATUS, 'utf8')
      : spawnSync('orca', ['status', '--json'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).stdout;
    return JSON.parse(out || '{}')?.result?.runtime?.runtimeId || null;
  } catch (_) {
    return null;
  }
}

function readJsonLines(file, maxBytes = 512 * 1024, fromStart = false) {
  try {
    if (!isJsonlTranscript(file)) return [];
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      if (size === 0) return [];
      const start = fromStart ? 0 : Math.max(0, size - maxBytes);
      const len = fromStart ? Math.min(size, maxBytes) : size - start;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      const lines = buf.toString('utf8').split('\n');
      if (!fromStart && start > 0) lines.shift();
      if (fromStart && len < size) lines.pop();
      const parsed = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          parsed.push(JSON.parse(line));
        } catch (_) {}
      }
      return parsed;
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return [];
  }
}


// A long Orca spec reaches agy as a pointer to the file Orca saved it in ("The full prompt was saved to
// …\orca-antigravity-prompts\prompt-<id>.md"), and newer Orca starts a worker with one line telling it
// to fetch its brief (`BRIEF_POINTER`, shared with the Claude hooks): in both the preamble is not in the
// first input, so the folder name and that line mark a dispatched worker too.
function briefPointer(text) {
  try {
    return require(localHook(path.join('lib', 'user-intent.cjs'))).BRIEF_POINTER.test(text);
  } catch (_) {
    return false;
  }
}

function hasWorkerPreamble(text) {
  return (
    text.includes('You are working inside Orca, a multi-agent IDE. You are a dispatched worker.') ||
    /orca-antigravity-prompts[\\/]+prompt-[\w-]+\.md/.test(text) ||
    briefPointer(text) ||
    (/\bScope:\s*\S/.test(text) && /\b(task_[0-9a-f]+|ctx_[0-9a-f]+|worker_done)\b/.test(text))
  );
}

function ancestorHasWorkerPreamble() {
  try {
    let procs;
    if (platformLib && typeof platformLib.listProcesses === 'function') {
      procs = platformLib.listProcesses();
    } else {
      const res = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', timeout: 3000 });
      procs = new Map();
      for (const line of (res.stdout || '').split('\n')) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s(.*)$/);
        if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] });
      }
    }
    let pid = process.ppid;
    for (let depth = 0; depth < 8 && pid > 1; depth++) {
      const p = procs.get(pid);
      if (!p) break;
      // Windows prints the program path in quotes: `"C:\…\agy.exe" --model … "<first prompt>"`.
      if (/(?:^|[/\\])agy(?:\.exe)?(?:["\s]|$)/i.test(p.args)) return hasWorkerPreamble(p.args);
      pid = p.ppid;
    }
  } catch (_) {}
  return false;
}

function isDispatchedWorker(payload) {
  const state = loadState(payload);
  if (state.mode === 'worker') return true;
  if (state.mode === 'direct') return false;
  const headRecords = readJsonLines(transcriptFile(payload), 64 * 1024, true);
  const firstUser = headRecords.find((r) => r.type === 'USER_INPUT' && typeof r.content === 'string');
  // A fixture replay (BRIDGE_FIXTURE) may itself run inside an agy worker: its conversations are told
  // by their own first input, never by the agy process above the replay.
  const worker = (firstUser && hasWorkerPreamble(firstUser.content)) || (!process.env.BRIDGE_FIXTURE && ancestorHasWorkerPreamble());
  if (worker) {
    saveState(payload, { ...state, mode: 'worker' });
    return true;
  }
  if (firstUser) {
    saveState(payload, { ...state, mode: 'direct' });
  }
  return false;
}

function getStateDir(payload) {
  const dir = payload.artifactDirectoryPath;
  const cid = payload.conversationId;
  // CLI: brain/<conversationId>. artifactDirectoryPath holds conversationId and exists.
  if (dir && cid && String(dir).includes(String(cid)) && fs.existsSync(dir)) {
    return path.join(dir, '.system_generated');
  }
  // Orca chat: transcriptPath is <acp home>/conversations/<cid>.db,
  // with per-conversation directory at <acp home>/brain/<cid>/.system_generated.
  const tp = typeof payload.transcriptPath === 'string' ? payload.transcriptPath : '';
  if (tp.endsWith('.db') && cid) {
    const brainDir = path.join(path.dirname(path.dirname(tp)), 'brain', String(cid), '.system_generated');
    if (fs.existsSync(brainDir)) return brainDir;
  }
  return os.tmpdir();
}

function getStateFile(payload) {
  const dir = getStateDir(payload);
  if (dir !== os.tmpdir()) {
    return path.join(dir, 'agy-hook-state.json');
  }
  const id = (payload.conversationId || 'default').replace(/[^A-Za-z0-9_-]/g, '_');
  return path.join(os.tmpdir(), `agy-hook-state-${id}.json`);
}

function loadState(payload) {
  try {
    const f = getStateFile(payload);
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {}
  return {};
}

function saveState(payload, state) {
  try {
    const f = getStateFile(payload);
    const parent = path.dirname(f);
    if (parent === os.tmpdir() && !fs.existsSync(parent)) return;
    fs.mkdirSync(parent, { recursive: true });
    const tmp = `${f}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, f);
  } catch (_) {}
}

function getEphemeralDir(payload) {
  const stateFile = getStateFile(payload);
  const safeCid = String(payload.conversationId || 'default').replace(/[^A-Za-z0-9_-]/g, '_');
  return path.join(path.dirname(stateFile), `agy-ephemeral-${safeCid}`);
}

function queueEphemeral(payload, text) {
  if (!text) return;
  try {
    const dir = getEphemeralDir(payload);
    const base = path.dirname(dir);
    if (base === os.tmpdir() && !fs.existsSync(base)) return;
    fs.mkdirSync(dir, { recursive: true });
    const name = `${String(Date.now()).padStart(15, '0')}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.txt`;
    const finalPath = path.join(dir, name);
    const tmpPath = `${finalPath}.tmp`;
    fs.writeFileSync(tmpPath, String(text), 'utf8');
    fs.renameSync(tmpPath, finalPath);
  } catch (_) {}
}

function drainEphemeral(payload, state) {
  const chunks = [];
  let stateModified = false;
  if (state && state.pendingEphemeral) {
    chunks.push(String(state.pendingEphemeral));
    delete state.pendingEphemeral;
    stateModified = true;
  }
  try {
    const dir = getEphemeralDir(payload);
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort();
      for (const f of files) {
        const full = path.join(dir, f);
        try {
          const content = fs.readFileSync(full, 'utf8');
          if (content) chunks.push(content);
        } catch (_) {}
        try { fs.rmSync(full, { force: true }); } catch (_) {}
      }
    }
  } catch (_) {}
  return { text: chunks.join('\n\n'), stateModified };
}


function handlePreInvocation(payload) {
  // Agy's copies of the shared rules follow their source in this checkout (install.cjs syncAgyRules).
  if (!process.env.BRIDGE_FIXTURE) {
    try { require(path.join(__dirname, '..', 'install.cjs')).syncAgyRules(path.join(__dirname, '..'), HOME); } catch (_) { /* fail open */ }
  }
  if (isDispatchedWorker(payload)) {
    // A worker gets only what its own tool calls queued (the heavy reminder, step 5c), none of the
    // session's workflow reminders.
    const state = loadState(payload);
    const { text, stateModified } = drainEphemeral(payload, state);
    if (stateModified) saveState(payload, state);
    if (text) {
      process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }));
    }
    return;
  }

  const state = loadState(payload);
  const injectSteps = [];
  let stateChanged = false;

  const tailRecords = readJsonLines(transcriptFile(payload), 128 * 1024, false);
  let lastCheckpointIdx = -1;
  let lastUser = null;
  for (let i = tailRecords.length - 1; i >= 0; i--) {
    const rec = tailRecords[i];
    if (lastCheckpointIdx === -1 && rec.type === 'CHECKPOINT' && typeof rec.step_index === 'number') {
      lastCheckpointIdx = rec.step_index;
    }
    if (!lastUser && rec.type === 'USER_INPUT') {
      lastUser = rec;
    }
    if (lastCheckpointIdx !== -1 && lastUser) break;
  }

  const isNewTurn = payload.invocationNum === 0 || Boolean(lastUser && lastUser.step_index !== state.lastUserStepIdx);

  // Clear sub-repo loaded set after compaction so sub-repo AGENTS.md is reminded again if needed
  if (typeof state.lastCheckpointIdx !== 'number') {
    state.lastCheckpointIdx = lastCheckpointIdx;
    stateChanged = true;
  } else if (lastCheckpointIdx > state.lastCheckpointIdx) {
    state.lastCheckpointIdx = lastCheckpointIdx;
    stateChanged = true;
    if (payload.conversationId) {
      const stateDir = getStateDir(payload);
      const napStateDir = process.env.NAP_CONTEXT_STATE_DIR ||
        path.join(stateDir !== os.tmpdir() ? stateDir : os.tmpdir(), 'claude-nap-context-repo-con');
      const safeKey = `${payload.conversationId}-main`.replace(/[^A-Za-z0-9_-]/g, '_');
      try {
        fs.rmSync(path.join(napStateDir, `${safeKey}.json`), { force: true });
      } catch (_) {}
    }
  }

  // Pending context from previous tool calls (worktree-after-release, worker-start, nap-context, dispatch-split, rules-budget)
  const drained = drainEphemeral(payload, state);
  if (drained.stateModified) stateChanged = true;
  if (drained.text) {
    injectSteps.push({ systemMessage: { systemMessage: drained.text } });
  }

  if (lastUser && lastUser.step_index !== state.lastUserStepIdx) {
    state.lastUserStepIdx = lastUser.step_index;
    stateChanged = true;

    try {
      const { containsSecretKeyword } = require(localHook(path.join('lib', 'secret-mentions.cjs')));
      if (containsSecretKeyword(stripUserRequest(lastUser.content))) {
        injectSteps.push({
          systemMessage: {
            systemMessage:
              'Security reminder: do not print raw credentials, API keys, tokens, JWTs, private keys, or secret values into the conversation. ' +
              'Use [redacted], variable names, counts, or high-level status.',
          },
        });
      }
    } catch (_) {}
  }

  // Orca restart nudge: record baseline runtimeId as soon as startedWorkers is set (even mid-turn),
  // then on any new turn check whether runtimeId changed and inject NOTE once.
  if (state.startedWorkers) {
    if (!state.orcaRuntimeId) {
      const now = readOrcaRuntimeId();
      if (now) {
        state.orcaRuntimeId = now;
        stateChanged = true;
      }
    } else if (isNewTurn) {
      const now = readOrcaRuntimeId();
      if (now && state.orcaRuntimeId !== now) {
        try {
          const { NOTE } = require(localHook('orca-restart-nudge.cjs'));
          if (NOTE) injectSteps.push({ systemMessage: { systemMessage: NOTE } });
        } catch (_) {}
        state.orcaRuntimeId = now;
        stateChanged = true;
      }
    }
  }

  if (stateChanged) {
    saveState(payload, state);
  }

  if (injectSteps.length > 0) {
    process.stdout.write(JSON.stringify({ injectSteps }));
  }
}


// Tool args arrive as PascalCase (`AbsolutePath`) or snake_case (`absolute_path`), varying by call:
// give every snake_case key its PascalCase twin so each guard reads one spelling.
function normalizeArgs(args) {
  const out = { ...(args || {}) };
  for (const [k, v] of Object.entries(args || {})) {
    if (!k) continue;
    if (!k.includes('_') && k[0] === k[0].toUpperCase()) continue;
    const pascal = k.split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
    if (pascal && !(pascal in out)) out[pascal] = v;
  }
  return out;
}

// The key set of a hook payload (top level, then toolCall's own keys), the part a new agy version can
// change under the guards. Same function in bridge-fixtures/run.cjs, which compares what was seen.
function payloadShape(payload) {
  const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().join(',') : '');
  return `${keys(payload)}|${keys(payload && payload.toolCall)}`;
}

// Records each payload shape this machine's agy sends (keys only, never values) with when it was last
// seen, so run.cjs can tell whether the installed agy still sends the shapes the fixtures replay.
// Written only for a new shape or one last seen over five minutes ago. Fixture runs (BRIDGE_FIXTURE) skip it.
const SHAPES_FILE = path.join(os.homedir(), '.gemini', 'config', 'bridge-fixtures', 'seen-shapes.json');
function recordShape(payload) {
  if (process.env.BRIDGE_FIXTURE) return;
  try {
    const shape = payloadShape(payload);
    let seen = {};
    try { seen = JSON.parse(fs.readFileSync(SHAPES_FILE, 'utf8')); } catch (_) { /* first one */ }
    const now = Date.now();
    if (seen[shape] && now - seen[shape] < 5 * 60 * 1000) return;
    seen[shape] = now;
    fs.mkdirSync(path.dirname(SHAPES_FILE), { recursive: true });
    // Written whole (temp + rename): a parallel bridge reading a half-written file would start from {}
    // and drop a shape run.cjs must see.
    const tmp = `${SHAPES_FILE}.${process.pid}.${now}`;
    fs.writeFileSync(tmp, JSON.stringify(seen, null, 2) + '\n');
    fs.renameSync(tmp, SHAPES_FILE);
  } catch (_) { /* a record lost costs one later check, never a guard */ }
}


// The umbrella's sub-repo rules for agy (step taken from the umbrella workspace's project hook).
function napContext(payload, call) {
  const { claudeTool, args, cwd } = call;
  const filePath = String(args.Path || args.AbsolutePath || args.TargetFile || args.SearchPath || args.SearchDirectory || '');
  const command = String((call.input && call.input.command) || '');
  const expandedFile = filePath ? expandHome(filePath) : '';
  if (payload.conversationId && `${cwd}\n${expandedFile}\n${command}\n${args.Query || ''}\n${args.Pattern || ''}`.includes('repos')) {
    const nap = (expandedFile && path.isAbsolute(expandedFile) && findUmbrellaNapHook(path.dirname(expandedFile))) ||
      findUmbrellaNapHook(cwd);
    if (nap) {
      try {
        process.env.CLAUDE_PROJECT_DIR = nap.root;
        const stateDir = getStateDir(payload);
        if (stateDir !== os.tmpdir() && !process.env.NAP_CONTEXT_STATE_DIR) {
          process.env.NAP_CONTEXT_STATE_DIR = path.join(stateDir, 'claude-nap-context-repo-con');
        }
        const { handle: napHandle, repoOf } = require(nap.hookPath);
        let napTool = claudeTool === 'Bash' ? 'Bash' : 'Grep';
        let napInput = {
          command,
          path: expandedFile,
          pattern: args.Query || args.Pattern || '',
        };
        if (claudeTool === 'Read' && expandedFile) {
          const absFile = path.resolve(cwd, expandedFile);
          const subRepo = typeof repoOf === 'function' ? repoOf(absFile, cwd) : null;
          const isRulesFile = Boolean(
            subRepo &&
              (samePath(absFile, path.join(nap.root, subRepo, 'AGENTS.md')) ||
                samePath(absFile, path.join(nap.root, subRepo, 'CLAUDE.md')))
          );
          if (isRulesFile) {
            napTool = 'Read';
            napInput = { file_path: expandedFile };
          } else {
            napTool = 'Grep';
            napInput = { path: expandedFile };
          }
        }
        const out = napHandle({
          session_id: payload.conversationId,
          hook_event_name: 'PreToolUse',
          tool_name: napTool,
          cwd,
          tool_input: napInput,
        });
        // agy loads AGENTS.md, not CLAUDE.md, and reads files with read_file.
        const toAgy = (text) => String(text || '')
          .replace(/([^\s,`]+[/\\])CLAUDE\.md\b/g, (_, dir) =>
            fs.existsSync(`${dir}AGENTS.md`) ? `${dir}AGENTS.md` : `${dir}CLAUDE.md`)
          .replace(/\bRead\b/g, 'Dùng tool read_file đọc');
        if (out?.hookSpecificOutput?.permissionDecision === 'deny') {
          process.stdout.write(
            JSON.stringify({
              decision: 'deny',
              reason: toAgy(out.hookSpecificOutput.permissionDecisionReason),
            })
          );
          return;
        }
        if (out?.hookSpecificOutput?.additionalContext) {
          const rawLines = String(out.hookSpecificOutput.additionalContext).split('\n');
          const parts = [];
          for (const line of rawLines) {
            const m = /^Lệnh này chạm .+: Read (.+?) để nạp luật/.exec(line);
            if (!m) {
              if (line.trim()) parts.push(line);
              continue;
            }
            const rawPaths = m[1].split(/,\s*/).map((p) => p.trim()).filter(Boolean);
            const blocks = [];
            for (const p of rawPaths) {
              const agentsSibling = path.join(path.dirname(p), 'AGENTS.md');
              const target = path.basename(p) === 'CLAUDE.md' && fs.existsSync(agentsSibling) ? agentsSibling : p;
              try {
                const content = fs.readFileSync(target, 'utf8');
                blocks.push(`[Sub-repo rules: ${target}]\n${capBytesByLine(content, 24000)}`);
              } catch (_) {
                blocks.push(`Dùng tool read_file đọc ${target} để nạp luật của repo trước khi sửa gì trong đó.`);
              }
            }
            if (blocks.length) parts.push(blocks.join('\n\n'));
            else parts.push(toAgy(line));
          }
          if (parts.length) queueEphemeral(payload, parts.join('\n\n'));
        }
      } catch (_) {}
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The registry: which Claude hook runs on which event and tool. One source for both agents:
// settings/claude-settings.shared.json, which the installer merges into ~/.claude/settings.json.
// The bridge runs exactly those hooks, as Claude Code calls them, on agy's events.
const REGISTRY_FILE = path.join(__dirname, '..', 'settings', 'claude-settings.shared.json');

function registry() {
  try { return JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8')).hooks || {}; } catch (_) { return {}; }
}

const scriptOf = (command) => (String(command || '').match(/hooks[\\/]([\w.-]+\.cjs)/) || [])[1] || '';
const matcherHits = (matcher, tool) => !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(tool);

// The hooks of `event` for a call of `claudeTool` (none: every hook of the event), each with the tool
// name it is given. A shell command matches a hook registered for Bash or PowerShell; on Windows agy
// runs PowerShell, so a hook registered for it reads the command as PowerShell.
function hooksFor(event, claudeTool) {
  const out = [];
  const seen = new Set();
  for (const group of registry()[event] || []) {
    let tool = claudeTool;
    if (claudeTool === 'Bash') {
      if (process.platform === 'win32' && matcherHits(group.matcher, 'PowerShell')) tool = 'PowerShell';
      else if (!matcherHits(group.matcher, 'Bash')) continue;
    } else if (claudeTool && !matcherHits(group.matcher, claudeTool)) {
      continue;
    }
    for (const h of group.hooks || []) {
      const script = scriptOf(h.command);
      if (!script || seen.has(script)) continue;
      seen.add(script);
      // Under agy's own cap for the bridge (hooks.json: 30 s, Stop 10 s), so a hook that hangs is cut and
      // fails open before agy kills the bridge with every other hook's answer.
      out.push({ script, tool, timeoutMs: Math.min((h.timeout || 10) * 1000, event === 'Stop' ? 8000 : 25000) });
    }
  }
  return out;
}

function runHook(script, input, timeoutMs) {
  return new Promise((resolve) => {
    const file = localHook(script);
    if (!fs.existsSync(file)) return resolve(null);
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HARNESS_AGENT: 'agy' } });
    } catch (_) {
      return resolve(null);
    }
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ script, code, out: out.trim(), err: err.trim() }); });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

// What a hook's output means, read the way Claude Code reads it: exit 2 blocks with stderr; a JSON
// `permissionDecision` of deny or ask blocks (agy has no ask); a Stop hook's `decision: block` sends the
// turn back; `additionalContext`, `systemMessage` or plain stdout is context for the model.
function verdictOf(r) {
  if (!r) return {};
  let j = null;
  try { j = r.out.startsWith('{') ? JSON.parse(r.out) : null; } catch (_) { j = null; }
  const hso = (j && j.hookSpecificOutput) || {};
  if (r.code === 2) return { block: r.err || r.out || `${r.script} blocked this call.` };
  if (hso.permissionDecision === 'deny' || hso.permissionDecision === 'ask') {
    return { block: hso.permissionDecisionReason || hso.additionalContext || `${r.script} blocked this call.` };
  }
  if (j && j.decision === 'block') return { block: j.reason || `${r.script} sent the turn back.` };
  const context = hso.additionalContext || (j && j.systemMessage) || (!j && r.out) || '';
  return context ? { context: String(context) } : {};
}

async function runEvent(event, claudeTool, input) {
  const list = hooksFor(event, claudeTool);
  const results = await Promise.all(list.map((h) => runHook(h.script, { ...input, tool_name: h.tool || input.tool_name }, h.timeoutMs)));
  const blocks = [];
  const contexts = [];
  for (const r of results) {
    const v = verdictOf(r);
    if (v.block) blocks.push(v.block);
    else if (v.context) contexts.push(v.context);
  }
  return { blocks, contexts };
}

const sessionCwd = (payload) => payload.cwd || (payload.workspacePaths && payload.workspacePaths[0]) || process.cwd();

// A Claude-format copy of this conversation for the hooks: the user's messages and the model's visible
// replies (agyRecordsToClaudeObjects), from the head (worker preamble, first request) and the tail.
// Kept under a folder named like Claude's project folder (the session cwd's slug), which approved-plan.cjs
// reads to find this session's plans. No JSONL transcript: agy's `lastUserInput` alone.
function claudeTranscript(payload) {
  try {
    const tf = transcriptFile(payload);
    const jsonl = isJsonlTranscript(tf);
    const last = typeof payload.lastUserInput === 'string' && payload.lastUserInput.trim()
      ? [{ type: 'USER_INPUT', content: payload.lastUserInput }] : [];
    if (!jsonl && !last.length) return '';
    // In file order: the whole file up to 2 MB; past that its head (first request, worker preamble) and
    // its last 512 KB.
    let records = [];
    if (jsonl) {
      const size = fs.statSync(tf).size;
      records = size <= 2 * 1024 * 1024
        ? readJsonLines(tf, size + 1, true)
        : [...readJsonLines(tf, 64 * 1024, true), TRANSCRIPT_GAP, ...readJsonLines(tf, 512 * 1024, false)];
    }
    // agy may hand the latest prompt only in `lastUserInput`, before the transcript holds it.
    const said = new Set(records.filter((r) => r.type === 'USER_INPUT').map((r) => stripUserRequest(r.content)));
    for (const r of last) if (!said.has(stripUserRequest(r.content))) records.push(r);
    const base = getStateDir(payload);
    if (base !== os.tmpdir() && !fs.existsSync(base)) return '';
    const id = String(payload.conversationId || 'default').replace(/[^A-Za-z0-9_-]/g, '_');
    const dir = path.join(base, `claude-transcript-${id}`, sessionCwd(payload).replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    // Written whole (temp, rename): two tool calls at once, or a hook reading it, never see half a file.
    const file = path.join(dir, 'transcript.jsonl');
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, agyRecordsToClaudeLines(records, sessionCwd(payload)).join('\n') + '\n');
    // Windows refuses a rename over a file another hook holds open (EPERM, EBUSY): retried briefly; the
    // temp file never stays.
    for (let i = 0; i < 5; i++) {
      try { fs.renameSync(tmp, file); return file; } catch (_) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
    }
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    return fs.existsSync(file) ? file : '';
  } catch (_) {}
  return '';
}

function hookBase(payload, event, cwd) {
  return {
    hook_event_name: event,
    session_id: payload.conversationId || '',
    transcript_path: claudeTranscript(payload),
    cwd: cwd || sessionCwd(payload),
    permission_mode: 'default',
  };
}

// agy's tool call as Claude Code's: the tool name and the input its hooks read.
function claudeCall(payload) {
  return mapToolCall(payload.toolCall || {}, sessionCwd(payload), true);
}

// One agy tool call (`{ name, args }`) as Claude's tool name and input, for a call being made (`live`)
// and for one read back from agy's transcript. Only a live append reads the file it writes to.
function mapToolCall(toolCall, defaultCwd, live) {
  const agyTool = toolCall.name || '';
  const args = normalizeArgs(toolCall.args);
  let claudeTool = TOOL_MAP[agyTool] || '';
  const cwd = args.Cwd || defaultCwd;
  // A transcript may keep a path inside its own quotes (`"\"/Users/…/SKILL.md\""`).
  const rawPath = String(args.Path || args.AbsolutePath || args.TargetFile || args.SearchPath || args.SearchDirectory || '').replace(/^"([\s\S]*)"$/, '$1');
  const filePath = rawPath ? path.resolve(cwd, expandHome(String(rawPath))) : '';
  let input = {};
  if (claudeTool === 'Bash') {
    // agy has no run_in_background: a daemon, or a short WaitMsBeforeAsync (watch.sh at 500 ms), runs in
    // the background; it has no Bash timeout either, so a background call runs until it exits.
    // Only a number, or a numeric string, counts (null, '' or false never become 0).
    const raw = args.WaitMsBeforeAsync;
    const wait = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    const bg = Boolean(args.IsDaemon) || (Number.isFinite(wait) && wait >= 0 && wait <= 1000);
    // Always set, as Claude's Bash sets it: watch-guard reads a call with no flag as a possible Monitor.
    input = { command: String(args.CommandLine || ''), run_in_background: bg, ...(bg ? { timeout: 7200000 } : {}) };
  } else if (claudeTool === 'Read') {
    input = { file_path: filePath };
  } else if (claudeTool === 'Grep' || claudeTool === 'Glob') {
    // agy's grep_search prints the matching lines: Claude's Grep in output_mode content.
    input = { pattern: String(args.Query || args.Pattern || ''), path: filePath, ...(claudeTool === 'Grep' ? { output_mode: 'content' } : {}) };
    // grep_search's Includes narrow the files it reads, as Grep's glob does.
    const includes = Array.isArray(args.Includes) ? args.Includes.filter((x) => typeof x === 'string' && x) : [];
    if (claudeTool === 'Grep' && includes.length) input.glob = includes.join(',');
  } else if (claudeTool === 'Write') {
    const content = String(args.Content ?? args.CodeContent ?? '');
    const append = live && Boolean(args.Append) && filePath && fs.existsSync(filePath);
    input = { file_path: filePath, content: append ? fs.readFileSync(filePath, 'utf8') + content : content };
  } else if (claudeTool === 'Edit') {
    const replaceAll = agyTool === 'edit_file' || Boolean(args.AllowMultiple);
    const rawEdits = Array.isArray(args.Edits) ? args.Edits : Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : null;
    if (rawEdits) {
      claudeTool = 'MultiEdit';
      input = {
        file_path: filePath,
        edits: rawEdits.map((e) => {
          const ne = normalizeArgs(e);
          return {
            old_string: String(ne.Target ?? ne.TargetContent ?? ''),
            new_string: String(ne.Replacement ?? ne.ReplacementContent ?? ''),
            replace_all: agyTool === 'edit_file' ? true : Boolean(ne.AllowMultiple ?? args.AllowMultiple),
          };
        }),
      };
    } else {
      input = {
        file_path: filePath,
        old_string: String(args.Target ?? args.TargetContent ?? ''),
        new_string: String(args.Replacement ?? args.ReplacementContent ?? ''),
        replace_all: replaceAll,
      };
    }
  } else if (claudeTool === 'AskUserQuestion') {
    const raw = Array.isArray(args.Questions) ? args.Questions : Array.isArray(args.questions) ? args.questions : [];
    input = {
      questions: raw.map((q) => ({
        question: String(q?.question ?? q?.Question ?? ''),
        options: (Array.isArray(q?.options ?? q?.Options) ? (q.options ?? q.Options) : []).map((o) => ({
          label: String(o?.label ?? o?.Label ?? o ?? ''),
          description: String(o?.description ?? o?.Description ?? ''),
        })),
      })),
    };
  }
  return { agyTool, claudeTool, args, cwd, filePath, input };
}

// The text a write would leave in a file, for the AGENTS.md byte cap.
function textAfter(call) {
  const { claudeTool, input, filePath } = call;
  if (claudeTool === 'Write') return input.content;
  let s = '';
  try { s = fs.readFileSync(filePath, 'utf8'); } catch (_) { return ''; }
  const edits = claudeTool === 'MultiEdit' ? input.edits : [input];
  for (const e of edits) {
    if (!e.old_string) continue;
    s = e.replace_all ? s.split(e.old_string).join(e.new_string) : s.replace(e.old_string, () => e.new_string);
  }
  return s;
}

const write = (obj) => process.stdout.write(JSON.stringify(obj));

async function handlePreToolUse(payload) {
  recordShape(payload);
  const call = claudeCall(payload);
  if (!call.claudeTool) return;

  // agy loads ~/.gemini/config/AGENTS.md whole only under 24,000 bytes.
  if ((call.claudeTool === 'Write' || call.claudeTool === 'Edit' || call.claudeTool === 'MultiEdit') &&
    call.filePath && samePath(call.filePath, AGY_AGENTS_MD)) {
    const bytes = Buffer.byteLength(textAfter(call), 'utf8');
    if (bytes > 24000) {
      write({ decision: 'deny', reason: `rules-budget: ~/.gemini/config/AGENTS.md would exceed the 24,000-byte agy limit (${bytes} bytes). Cut before you add.` });
      return;
    }
  }

  // agy's grep_search and find_by_name walk dependency and build folders Claude's Grep skips: the
  // .ckignore folders are held here (lib/scout-paths).
  if (call.claudeTool === 'Grep' || call.claudeTool === 'Glob') {
    try {
      const { checkScoutBlock } = require(localHook(path.join('lib', 'scout-paths.cjs')));
      const scout = checkScoutBlock({
        toolName: call.claudeTool,
        toolInput: { file_path: call.filePath, path: call.filePath, pattern: call.input.pattern, command: '' },
        options: { claudeDir: CLAUDE_DIR, cwd: call.cwd, projectConfigDirName: '.claude', ckignorePath: path.join(CLAUDE_DIR, '.ckignore'), checkBroadPatterns: true },
      });
      if (scout.blocked && !scout.isAllowedCommand) {
        write({ decision: 'deny', reason: `SCOUT BLOCK: Access to "${scout.path || scout.pattern || call.filePath}" is blocked by .ckignore (${scout.reason || 'ignored directory'}). Narrow your search path.` });
        return;
      }
    } catch (_) {}
  }
  // The Orca restart nudge (PreInvocation) starts watching once this session starts a worker.
  if (call.claudeTool === 'Bash' && WORKER_START.test(call.input.command)) {
    const state = loadState(payload);
    if (!state.startedWorkers) saveState(payload, { ...state, startedWorkers: true });
  }

  const base = hookBase(payload, 'PreToolUse', call.cwd);
  const { blocks, contexts } = await runEvent('PreToolUse', call.claudeTool, { ...base, tool_name: call.claudeTool, tool_input: call.input });
  for (const c of contexts) queueEphemeral(payload, c);
  if (blocks.length) {
    // A hook names Claude's background flag; agy's is WaitMsBeforeAsync.
    write({ decision: 'deny', reason: blocks.join('\n\n').replace(/\brun_in_background(?::\s*true)?\b/g, 'WaitMsBeforeAsync: 500 (background)') });
    return;
  }
  // The umbrella's sub-repo rules: a project hook of the umbrella workspace, which agy cannot run as Claude does.
  if (!isDispatchedWorker(payload)) napContext(payload, call);
}

async function handlePostToolUse(payload) {
  const call = claudeCall(payload);
  const errText = payload.error ? String(payload.error) : '';
  if (call.claudeTool) {
    const stdout = call.claudeTool === 'Bash' ? readStepOutput(payload, call.input.command) : String(payload.toolOutput || payload.output || '');
    const event = errText ? 'PostToolUseFailure' : 'PostToolUse';
    const input = {
      ...hookBase(payload, event, call.cwd),
      tool_name: call.claudeTool,
      tool_input: call.input,
      tool_response: { stdout, stderr: errText },
    };
    if (errText) input.error = errText + (stdout ? `\n${stdout}` : '');
    const { contexts } = await runEvent(event, call.claudeTool, input);
    for (const c of contexts) queueEphemeral(payload, c);
  }
  // A fixture replay this session launched may have ended: its verdict is told on the next command.
  if (call.claudeTool === 'Bash' && !(WORKER_START.test(call.input.command) || ORCA_SEND.test(call.input.command))) {
    try {
      const result = path.join(os.homedir(), '.gemini', 'config', 'bridge-fixtures', 'last-run.json');
      const r = JSON.parse(fs.readFileSync(result, 'utf8'));
      if (r.state === 'done' && !r.reported) {
        const lines = require(localHook('worker-start-receipt.cjs')).pendingReplayLines(result, payload.conversationId);
        if (lines.length) queueEphemeral(payload, 'worker-start-receipt (fixture agy):\n' + lines.map((l) => `- ${l}`).join('\n'));
      }
    } catch (_) { /* no verdict */ }
  }
  process.stdout.write('{}\n');
}

async function handleStop(payload) {
  // A worker reports to its coordinator through worker_done, never to the user: no report check.
  if (isDispatchedWorker(payload)) return;
  if (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL') return;
  // The reply the turn ended with: the last visible answer after the last user message.
  const tail = readJsonLines(transcriptFile(payload), 256 * 1024, false);
  let reply = '';
  for (let i = tail.length - 1; i >= 0; i--) {
    if (tail[i].type === 'USER_INPUT') break;
    if (tail[i].type === 'PLANNER_RESPONSE' && typeof tail[i].content === 'string' && tail[i].content.trim()) { reply = tail[i].content; break; }
  }
  // An agy runtime that sends no continuationActive: a turn is sent back at most once per user message,
  // or a reply that still misses a field would be sent back on every turn end.
  let userIdx = -1;
  for (let i = tail.length - 1; i >= 0; i--) if (tail[i].type === 'USER_INPUT') { userIdx = typeof tail[i].step_index === 'number' ? tail[i].step_index : -1; break; }
  const state = loadState(payload);
  const again = typeof payload.continuationActive !== 'boolean' && userIdx >= 0 && state.lastStopBlockUserIdx === userIdx;
  // source_transcript_path: agy's own transcript, which session-end names for the kaizen summary.
  const input = { ...hookBase(payload, 'Stop'), stop_hook_active: payload.continuationActive === true || again, last_assistant_message: reply, source_transcript_path: transcriptFile(payload) };
  const { blocks } = await runEvent('Stop', '', input);
  if (blocks.length) {
    if (userIdx >= 0) saveState(payload, { ...state, lastStopBlockUserIdx: userIdx });
    write({ decision: 'continue', reason: blocks.join(' Also: ') });
  }
}

// Required by a test: the transcript translation and the step reader, no stdin read.
module.exports = { agyRecordsToClaudeObjects, stepResult, TRANSCRIPT_GAP };
if (require.main !== module) return;

let rawInput = '';
process.stdin.on('data', (chunk) => { rawInput += chunk; });
process.stdin.on('end', async () => {
  try {
    const payload = JSON.parse(rawInput || '{}');
    if (EVENT === 'PreInvocation') handlePreInvocation(payload);
    else if (EVENT === 'PreToolUse') await handlePreToolUse(payload);
    else if (EVENT === 'PostToolUse') await handlePostToolUse(payload);
    else if (EVENT === 'Stop') await handleStop(payload);
  } catch (_) {
    // fail open
  }
});
