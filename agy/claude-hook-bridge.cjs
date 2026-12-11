#!/usr/bin/env node
/**
 * claude-hook-bridge.cjs - Unified safety & quality hook bridge for Antigravity (agy).
 *
 * Usage in ~/.gemini/config/hooks.json:
 *   node ~/.gemini/config/claude-hook-bridge.cjs <PreInvocation|PreToolUse|PostToolUse|Stop>
 *
 * Behavior (Unified Mode):
 * - PreInvocation:
 *   - No longer injects ~/.claude/CLAUDE.md, every .md under ~/.claude/rules/, or session-notes.cjs
 *     (core instructions live in ~/.gemini/config/AGENTS.md).
 *   - Resets sub-repo context state on compaction (`nap-context-repo-con`).
 *   - Surfaces pending post-tool context (`worktree-after-release`, `worker-start-receipt`,
 *     `nap-context-repo-con`, `dispatch-split-guard`, `rules-budget`), `lib/secret-mentions`
 *     reminders, and `orca-restart-nudge` via `systemMessage`.
 * - PreToolUse:
 *   - Both Direct & Worker:
 *     1. `secret-file-guard` with `lib/secret-paths` (.env, credentials, private keys across read_file/write_file/edit_file/run_command)
 *     1b. `secret-file-guard` `inspectionLeak` (`docker inspect` of the config, `ps -o args`, `/proc/<pid>/cmdline`:
 *        a secret passed as a flag or env value; held once per conversation)
 *     2. `scout-guard` for Bash (only recursive scans of heavy directories; single-file reads pass) and
 *        `lib/scout-paths` for Grep/Glob (.ckignore heavy directories and broad globs)
 *     2b. `missing-tool-guard` (a command calling a common tool this machine lacks; the same command again passes)
 *     3. `push-after-pr-guard` (blocks git push onto a branch with a MERGED/CLOSED PR/MR)
 *     4. `lark-chat-secret-guard` (blocks raw Lark chat/mail reads once unless redirected or piped to redact-secrets)
 *     5. `tier-c-guard` chain check (a production write after another step in the same call)
 *     5b. `tier-c-guard` `remoteDockerWrite` (`ssh <host> … docker run|pull|compose up…`): a worker is always denied
 *     5c. `heavy-reminder` (one reminder per conversation to run heavy commands through heavy.cjs, delivered at next step)
 *   - Direct interactive session (non-Orca worker):
 *     6. `nap-context-repo-con` (supports Read too; injects sub-repo `AGENTS.md` content up to 24 KB via PreInvocation `systemMessage`, falling back to read_file reminder)
 *     6b. `push-base-reminder` (reminds once when pushing a branch behind its remote base)
 *     7. `tier-c-guard` (check 4: blocks Lark message send whose draft never appeared in visible text or approved plan; checks 1 & 3: blocks Airflow tier-C / remote docker write when latest user message is a question)
 *     7b. `merge-test-strategy` (blocks `gh pr merge` / `glab mr merge` once when an approved plan lists `## Test strategy`)
 *     8. `watch-guard` (blocks manual polling loops)
 *     9. `main-checkout-guard` (git writes into a main checkout: blocked once; `git -c core.hooksPath=...`: always)
 *    10. `dispatch-split-guard` (prodWrites, gateGap, unpinnedClaudeModel, claudeUnasked, missingEffort, plus advisory readsInbox/lintSpec/Track verdict; tracks `startedWorkers` for `orca-restart-nudge`)
 *    10b. `ask-format-guard` (blocks multi-line / multi-sentence `ask_question` once)
 *    11. `rules-budget` (enforces 24,000-byte cap on ~/.gemini/config/AGENTS.md across Write/Edit/Edits; session-note/plan checks via `rules-budget.cjs`)
 * - PostToolUse:
 *   - Reads real command output from transcript (`transcript_full.jsonl` preferred) + `payload.error` (`PostToolUseFailure`).
 *   - Captures `worktree-after-release` and `worker-start-receipt` (after `worker-start` and `send`) reminders.
 * - Stop:
 *   - Enforces `turn-guard`'s Stop checks (`isEnglishReply`, `reportGap`), respecting `payload.continuationActive`.
 *
 * Empty stdout on PreToolUse / Stop leaves the decision to other hooks (orca-status).
 * Fails open on any unexpected error.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const HOOKS_DIR = path.join(CLAUDE_DIR, 'hooks');
const AGY_AGENTS_MD = path.join(HOME, '.gemini', 'config', 'AGENTS.md');

let platformLib = null;
try {
  platformLib = require(path.join(HOOKS_DIR, 'lib', 'platform.cjs'));
} catch (_) {
  try {
    platformLib = require(path.join(__dirname, '..', 'claude', 'hooks', 'lib', 'platform.cjs'));
  } catch (_) {
    platformLib = null;
  }
}

const expandHome = (p) => (platformLib ? platformLib.expandHome(p, HOME) : String(p || '').replace(/^~(?=[/\\]|$)/, HOME));
const samePath = (a, b) => (platformLib ? platformLib.samePath(a, b) : a === b);
const toSlash = (p) => (platformLib ? platformLib.toSlash(p) : (typeof p === 'string' ? p.replace(/\\/g, '/') : ''));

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

const TIER_C = /\bairflow\s+dags\s+(pause|unpause|backfill)\b|\bairflow\s+dags\s+trigger\b[^;&|'"\n]*?\s(-c|--conf)(\s|=)/;
const WORKER_START = /(?:^|[;&|({\n]\s*|\b(?:then|do)\s+)(?:\w+=\S*\s+)*orca\s+orchestration\s+worker-start\b/;
const WORKER_START_HELP = /\bworker-start\b[^;&|\n]*\s(?:--help|-h)\b/;
// A coordinator's message to a worker: worker-start-receipt reads its output too (a released worker reopened).
const ORCA_SEND = /(?:^|[;&|({\n]\s*|\b(?:then|do)\s+)(?:\w+=\S*\s+)*orca\s+orchestration\s+send\b/;
const TO_WORKER = /(?:^|[;&|({\n]\s*|\b(?:then|do)\s+)(?:\w+=\S*\s+)*orca\s+orchestration\s+(?:worker-start|task-create|send|reply|dispatch)\b/;
const CLAUDE_ASKED = /(?<![\w./-])(?:claude|opus|sonnet|fable|haiku|kongming|subagents?)(?!\w|\.\w)/i;
const HARNESS_CWD = /[\\/]agent-harness(?:[\\/-]|$)/;
const HARNESS_CALL = /github\.com[/:]vietnt02\/agent-harness(?![\w-])|[\\/]agent-harness(?:[\\/-]|(?!\w|\.\w))/i;

const stripHeredocs = (s) =>
  String(s || '').replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '<<HEREDOC');
// A Claude hook from this checkout (the bridge is linked from it), so bridge and hook always change
// together; the installed copy when this checkout lacks it.
const localHook = (rel) => {
  const local = path.join(__dirname, '..', 'claude', 'hooks', rel);
  return fs.existsSync(local) ? local : path.join(HOOKS_DIR, rel);
};

// The command as scout-block should read it: the values of free-text flags of a command that sends
// text (an Orca message, a commit, a PR, MR or issue body) are dropped, since a build log quoted there
// reads no directory; so are heredoc bodies nothing runs (a report written with `cat > f <<EOF`), which
// shell-words drops. A command with neither stays as typed.
const TEXT_FLAGS = {
  orca: /^(--body|--subject|--message|--question|--text)$/,
  git: /^(-m|--message)$/,
  gh: /^(-b|--body|-t|--title|-c|--comment)$/,
  glab: /^(-d|--description|-m|--message|-t|--title)$/,
};
const sendsText = (w) =>
  (w[0] === 'orca' && w[1] === 'orchestration' && /^(send|reply|ask)$/.test(w[2] || '')) ||
  (w[0] === 'git' && w.includes('commit')) ||
  (w[0] === 'gh' && /^(pr|issue)$/.test(w[1] || '') && /^(create|comment|edit|review|close)$/.test(w[2] || '')) ||
  (w[0] === 'glab' && /^(mr|issue)$/.test(w[1] || '') && /^(create|note|update|close|reopen)$/.test(w[2] || ''));
// `--body x` (the value is the next word), `--body=x` or `-mx` (joined).
const textFlag = (flags, w) => flags.test(w);
const textJoined = (flags, w) => { const m = /^(--[\w-]+)=|^(-\w)./.exec(w); return Boolean(m && flags.test(m[1] || m[2])); };
function scoutCommand(command) {
  try {
    const { commands, program } = require(localHook(path.join('lib', 'shell-words.cjs')));
    const all = commands(command);
    if (!/<</.test(command) && !all.some((words) => sendsText(program(words)))) return command;
    const quote = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${String(w).replace(/'/g, "'\\''")}'`);
    return all.map((words) => {
      const w = program(words);
      const flags = sendsText(w) ? TEXT_FLAGS[w[0]] : null;
      if (!flags) return words.map(quote).join(' ');
      const kept = [];
      for (let i = 0; i < words.length; i++) {
        if (textFlag(flags, words[i])) i++;
        else if (!textJoined(flags, words[i])) kept.push(words[i]);
      }
      return kept.map(quote).join(' ');
    }).join('; ');
  } catch (_) {
    return command;
  }
}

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

// Convert agy JSONL records into Claude-format records so shared hook checkers (`shownToUser`,
// `prodWriteAllowed`, `gateGap`, `verdict`) read them directly without touching `thinking`.
function agyRecordsToClaudeObjects(records) {
  const out = [];
  for (const r of records) {
    if (r?.type === 'USER_INPUT' && typeof r.content === 'string') {
      const rec = { type: 'user', message: { content: stripUserRequest(r.content) } };
      if (r.created_at || r.timestamp) rec.timestamp = r.created_at || r.timestamp;
      out.push(rec);
    } else if (r?.type === 'PLANNER_RESPONSE' && typeof r.content === 'string') {
      out.push({ type: 'assistant', message: { content: [{ type: 'text', text: r.content }] } });
    }
  }
  return out;
}

function agyRecordsToClaudeLines(records) {
  return agyRecordsToClaudeObjects(records).map((o) => JSON.stringify(o));
}

function agyUserPrompts(records, payload) {
  let orcaMsg = /^─+ From: \S+ \(\S+\)/;
  try { orcaMsg = require(localHook(path.join('lib', 'user-intent.cjs'))).ORCA_MESSAGE || orcaMsg; } catch (_) {}
  const cleanPrompt = (raw) => {
    const t = stripUserRequest(raw).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (!t || /^<(command-|local-command|system-reminder|task-notification)/.test(t) || orcaMsg.test(t)) return null;
    return t.normalize('NFC').replace(/\r\n?/g, '\n');
  };
  const out = [];
  for (const r of records) {
    if (r?.type !== 'USER_INPUT' || typeof r.content !== 'string') continue;
    const t = cleanPrompt(r.content);
    if (t) out.push(t);
  }
  if (payload && typeof payload.lastUserInput === 'string' && payload.lastUserInput.trim()) {
    const fallback = cleanPrompt(payload.lastUserInput);
    if (fallback && (!out.length || !out.includes(fallback))) out.push(fallback);
  }
  return out;
}

function agyUserAskedSerial(records, isQuestion, payload) {
  const prompts = agyUserPrompts(records, payload).slice(-10).map((t) =>
    t.replace(/<pasted_content[^>]*>[\s\S]*?<\/pasted_content[^>]*>/g, ' ')
  );
  return prompts.some((t) => t.split(/[.!?;\n]+/).some((c) => {
    const clause = c.trim().toLowerCase();
    if (!/serial|tuần tự/.test(clause) || /serial\s+(number|no\b|port|key)/.test(clause)) return false;
    if (isQuestion(clause) || /(^|\s)sao(\s|$)|\s(thế|vậy)$/.test(clause) ||
      /(không|đừng|chứ)\s+(\S+\s+){0,3}(serial|tuần tự)/.test(clause)) return false;
    return /^(serial|tuần tự)$/.test(clause) || /(chạy|làm|giao|dispatch|để)\s+(\S+\s+){0,3}(serial|tuần tự)/.test(clause);
  }));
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

function readStepOutput(payload) {
  try {
    const tf = transcriptFile(payload);
    if (isJsonlTranscript(tf)) {
      const tail = readJsonLines(tf, 512 * 1024, false);
      let rec = null;
      if (typeof payload.stepIdx === 'number') {
        for (let i = tail.length - 1; i >= 0; i--) {
          if (tail[i].type === 'GENERIC' && tail[i].step_index === payload.stepIdx && typeof tail[i].content === 'string') {
            rec = tail[i];
            break;
          }
        }
      } else {
        for (let i = tail.length - 1; i >= 0; i--) {
          if (tail[i].type === 'GENERIC' && typeof tail[i].content === 'string' && tail[i].content.includes('Command exited')) {
            rec = tail[i];
            break;
          }
        }
      }
      if (rec) {
        const marker = 'Command output:\n';
        const idx = rec.content.indexOf(marker);
        return idx >= 0 ? rec.content.slice(idx + marker.length) : rec.content;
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

// Fast reader for tier-c-guard check 4 and automation detection: skips massive GENERIC tool-output
// lines before JSON.parse so large transcripts stay fast and low-memory.
function readChatRecords(file, maxBytes = 512 * 1024, fromStart = false) {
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
        if (!line.includes('"PLANNER_RESPONSE"') && !line.includes('"USER_INPUT"')) continue;
        try {
          const rec = JSON.parse(line);
          if (rec && (rec.type === 'PLANNER_RESPONSE' || rec.type === 'USER_INPUT')) parsed.push(rec);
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

function sessionApprovedPlans(sessionId, sessionCwd, cwd, transcript) {
  const { approvedPlans } = require(localHook(path.join('lib', 'approved-plan.cjs')));
  const a = approvedPlans(sessionId, sessionCwd, transcript);
  if (!cwd || samePath(cwd, sessionCwd)) return a;
  const b = approvedPlans(sessionId, cwd, transcript);
  return [...new Set([...a, ...b])];
}

// Mirrors `automationRun` in `claude/hooks/tier-c-guard.cjs`: an Orca automation has no human to
// show a draft to, so a session whose first USER_INPUT matches an Orca automation passes check 4.
function agyAutomationRun(tf) {
  let first = null;
  try {
    for (const rec of readChatRecords(tf, 512 * 1024, true)) {
      if (rec.type !== 'USER_INPUT' || typeof rec.content !== 'string') continue;
      const t = stripUserRequest(rec.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (t) { first = t; break; }
    }
  } catch (_) { return false; }
  if (!first) return false;
  try {
    const raw = process.env.TIER_C_AUTOMATIONS
      ? fs.readFileSync(process.env.TIER_C_AUTOMATIONS, 'utf8')
      : spawnSync('orca', ['automations', 'list', '--json'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).stdout;
    const out = JSON.parse(raw);
    const list = [out?.result?.automations, out?.result, out?.automations, out].find(Array.isArray) || [];
    const plain = (t) => String(t).normalize('NFC').replace(/^```.*$/gm, ' ').replace(/^[ \t]*>[ \t]?/gm, '')
      .replace(/[*_`~#]/g, '').replace(/\s+/g, ' ').trim();
    const lead = plain(first).slice(0, 120);
    return list.some((a) => a && a.prompt && lead && (plain(a.prompt).startsWith(lead) || lead.startsWith(plain(a.prompt).slice(0, 120))));
  } catch (_) {
    return true;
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
  const worker = (firstUser && hasWorkerPreamble(firstUser.content)) || ancestorHasWorkerPreamble();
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

function runClaudeHook(scriptName, claudePayload, timeoutMs = 8000) {
  try {
    const scriptPath = localHook(scriptName);
    if (!fs.existsSync(scriptPath)) return { status: 0, stdout: '', stderr: '' };
    const res = spawnSync(process.execPath, [scriptPath], {
      input: JSON.stringify(claudePayload),
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return {
      status: res.status ?? 0,
      stdout: (res.stdout || '').trim(),
      stderr: (res.stderr || '').trim(),
    };
  } catch (_) {
    return { status: 0, stdout: '', stderr: '' };
  }
}

function handlePreInvocation(payload) {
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

function handlePreToolUse(payload) {
  recordShape(payload);
  const toolCall = payload.toolCall || {};
  const agyTool = toolCall.name || '';
  const args = normalizeArgs(toolCall.args);
  const claudeTool = TOOL_MAP[agyTool] || agyTool;
  const cwd = args.Cwd || payload.cwd || (payload.workspacePaths && payload.workspacePaths[0]) || process.cwd();
  const sessionCwd = payload.cwd || (payload.workspacePaths && payload.workspacePaths[0]) || cwd;
  const filePath =
    args.Path ||
    args.AbsolutePath ||
    args.TargetFile ||
    args.SearchPath ||
    args.SearchDirectory ||
    '';
  const command = args.CommandLine || '';
  const worker = isDispatchedWorker(payload);
  // agy on Windows runs its commands in PowerShell, where `\` separates folders: the file guards read it so.
  const shellTool = claudeTool === 'Bash' && process.platform === 'win32' ? 'PowerShell' : claudeTool;

  // 1. Privacy check (.env / credentials / private keys): the same verdict as Claude's
  // secret-file-guard, which judges a call by what it prints, so text that only names a secret
  // file (an `orca orchestration ask` body) is no read. That guard missing: its checker alone.
  try {
    let reason = '';
    try {
      // From this checkout (the bridge is linked from it), so bridge and guard always change together.
      const local = path.join(__dirname, '..', 'claude', 'hooks', 'secret-file-guard.cjs');
      const { judge } = require(fs.existsSync(local) ? local : path.join(HOOKS_DIR, 'secret-file-guard.cjs'));
      // The guard's own wording names Claude's approval comment, which no agy worker can use: only its verdict is kept.
      const v = judge({ tool_name: shellTool, tool_input: { file_path: filePath, command }, cwd }, { userTexts: () => [] });
      if (v.deny) {
        const what = v.uninspectable ? v.reason || 'a command the guard cannot read' : v.paths.join(', ');
        reason = v.fallback
          ? `PRIVACY BLOCK: the privacy checker did not load, so every call naming a secret-looking path is denied (${what}).`
          : `PRIVACY BLOCK: this call would print a secret file (${what}).`;
      }
    } catch (_) {
      const { checkPrivacy } = require(localHook(path.join('lib', 'secret-paths.cjs')));
      const priv = checkPrivacy({ toolName: shellTool, toolInput: { file_path: filePath, command }, options: { cwd } });
      if (priv.blocked) reason = `PRIVACY BLOCK: ${priv.filePath} may contain secrets (API keys, passwords, tokens).`;
    }
    if (reason) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason:
            `${reason} ` +
            'Get approval before touching it: dispatched, ask the coordinator; direct, ask the person. ' +
            'Once approved, read it with a shell command. Otherwise continue without this file.',
        })
      );
      return;
    }
  } catch (_) {}

  // 1b. A command printing process command lines or a container's config, where a secret passed as
  // a flag or env value sits (secret-file-guard `inspectionLeak`): held once per conversation.
  if (claudeTool === 'Bash' && command && payload.conversationId) {
    try {
      const { inspectionLeak, inspectionNote } = require(localHook('secret-file-guard.cjs'));
      const hit = inspectionLeak(command, cwd);
      if (hit && require(localHook(path.join('lib', 'block-once.cjs'))).firstTime(payload.conversationId, 'secret-file-guard', command)) {
        process.stdout.write(JSON.stringify({
          decision: 'deny',
          reason: `${inspectionNote(hit)} Said once: if the command is right as it is, run it again unchanged and it passes.`,
        }));
        return;
      }
    } catch (_) {}
  }

  // 2. Scout guard: for Bash use `scout-guard.cjs` (only recursive scans of heavy folders; single-file
  // reads like `cat target/manifest.json` and non-recursive `ls dist/` pass); for Grep/Glob keep
  // `lib/scout-paths.cjs`. Single-file `Read` is never scout-blocked.
  if (claudeTool === 'Bash' && command) {
    try {
      const { blockedDirs, findScan } = require(localHook('scout-guard.cjs'));
      const cmd = scoutCommand(shellTool === 'PowerShell' ? command.replace(/\\/g, '/') : command);
      const hit = findScan(cmd, blockedDirs(path.join(CLAUDE_DIR, '.ckignore')), cwd);
      if (hit) {
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason:
              `scout-guard: \`${hit.cmd}\` walks the whole \`${hit.dir}\` folder (build output or dependencies), which floods ` +
              'the context. Name the file you need (`cat`, `cp`, `grep -n` on that file pass), or narrow the scan to a subfolder ' +
              `outside it. A folder you must scan: take it out with a \`!${hit.dir}\` line in ~/.claude/.ckignore.`,
          })
        );
        return;
      }
    } catch (_) {}
  } else if (claudeTool === 'Grep' || claudeTool === 'Glob') {
    try {
      const { checkScoutBlock } = require(localHook(path.join('lib', 'scout-paths.cjs')));
      const scout = checkScoutBlock({
        toolName: shellTool,
        toolInput: {
          file_path: filePath,
          path: filePath,
          pattern: args.Query || args.Pattern || '',
          command: '',
        },
        options: {
          claudeDir: CLAUDE_DIR,
          cwd,
          projectConfigDirName: '.claude',
          ckignorePath: path.join(CLAUDE_DIR, '.ckignore'),
          checkBroadPatterns: true,
        },
      });
      if (scout.blocked && !scout.isAllowedCommand) {
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason: `SCOUT BLOCK: Access to "${scout.path || scout.pattern || filePath}" is blocked by .ckignore (${scout.reason || 'ignored directory'}). Narrow your search path.`,
          })
        );
        return;
      }
    } catch (_) {}
  }

  // 2b. Missing-tool guard: a command calling a common tool this machine lacks, workers included.
  if (claudeTool === 'Bash' && command) {
    try {
      const { judge } = require(localHook('missing-tool-guard.cjs'));
      const reason = judge({ tool_name: shellTool, tool_input: { command }, session_id: payload.conversationId }, { harness: 'agy' });
      if (reason) {
        process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
        return;
      }
    } catch (_) {}
  }

  // 3. Push-after-PR guard
  if (claudeTool === 'Bash' && /\bgit\b[^\n]*\bpush\b/.test(command)) {
    const res = runClaudeHook(
      'push-after-pr-guard.cjs',
      {
        tool_name: 'Bash',
        tool_input: { command },
        cwd,
      },
      15000
    );
    if (res.status === 2) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason: res.stderr || 'push-after-pr-guard: branch already has a closed/merged PR/MR.',
        })
      );
      return;
    }
  }

  // 4. Lark chat/mail secret guard (both direct & worker): redirect raw reads to scratchpad + redact-secrets.
  if (claudeTool === 'Bash' && /\blark-cli\b/.test(command)) {
    const res = runClaudeHook('lark-chat-secret-guard.cjs', {
      tool_input: { command },
      session_id: payload.conversationId,
    });
    if (res.status === 2) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason: res.stderr || 'lark-chat-secret-guard: write chat/mail read to scratchpad and read through redact-secrets.cjs.',
        })
      );
      return;
    }
  }

  // 5. A production write after another step in the same call (tier-c-guard), for workers too.
  if (claudeTool === 'Bash') {
    try {
      const { chainedProdWrite } = require(localHook('tier-c-guard.cjs'));
      const chained = chainedProdWrite(command);
      if (chained) {
        process.stdout.write(JSON.stringify({
          decision: 'deny',
          reason: `tier-c-guard: \`${chained.slice(0, 120)}\` writes to production after another step in the same call. ` +
            'Run the earlier steps, read their output, then run the write alone in its own call.',
        }));
        return;
      }
    } catch (_) {}
  }

  // 5b. A docker write on another host over ssh (tier-c-guard `remoteDockerWrite`): a worker never
  // writes production; a direct session is gated in step 7.
  let remote = null;
  if (claudeTool === 'Bash' && command) {
    try { remote = require(localHook('tier-c-guard.cjs')).remoteDockerWrite(command, cwd); } catch (_) {}
  }
  if (remote && worker) {
    let readInstead = '';
    try { readInstead = require(localHook('tier-c-guard.cjs')).readHint(remote.hit); } catch (_) {}
    process.stdout.write(JSON.stringify({
      decision: 'deny',
      reason: `tier-c-guard: \`ssh ${remote.host} … ${remote.hit}\` changes ${remote.host}: a production write, which a worker ` +
        `never makes (its manifest); ask the coordinator.${readInstead}`,
    }));
    return;
  }

  // 5c. Heavy reminder (`heavy-reminder.cjs`): a build, a full test suite or a dependency install run
  // without ~/.claude/scripts/heavy.cjs gets one reminder per conversation before agy's next step,
  // workers included, since they run most builds.
  if (claudeTool === 'Bash' && command) {
    const res = runClaudeHook('heavy-reminder.cjs', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
      cwd,
      session_id: payload.conversationId,
    });
    try {
      const ctx = res.stdout && JSON.parse(res.stdout).hookSpecificOutput?.additionalContext;
      if (ctx) queueEphemeral(payload, ctx);
    } catch (_) { /* no reminder */ }
  }

  // 5d. Tier-C guard check 4 (both direct & worker): block Lark message send whose draft never
  // appeared in visible text (PLANNER_RESPONSE.content or USER_INPUT.content, never thinking),
  // an approved plan (under sessionCwd or cwd), or an Orca automation run. Fail-open when no JSONL
  // transcript exists yet (e.g. Orca chat `.db` without `transcript.jsonl`).
  if (claudeTool === 'Bash' && command && /\blark-cli\b/.test(command)) {
    try {
      const { larkSendText, shownToUser, matchesPlan } = require(localHook('tier-c-guard.cjs'));
      const larkText = larkSendText(command, cwd);
      if (larkText !== null) {
        const tf = transcriptFile(payload);
        if (isJsonlTranscript(tf)) {
          let shown = shownToUser(agyRecordsToClaudeObjects(readChatRecords(tf, 512 * 1024, false)), larkText);
          if (!shown) {
            const size = fs.statSync(tf).size;
            if (size > 512 * 1024) {
              shown = shownToUser(agyRecordsToClaudeObjects(readChatRecords(tf, size, true)), larkText);
            }
          }
          if (!shown) {
            shown = sessionApprovedPlans(payload.conversationId, sessionCwd, cwd).some((p) => matchesPlan(p, larkText));
          }
          if (!shown) {
            shown = agyAutomationRun(tf);
          }
          if (!shown) {
            process.stdout.write(
              JSON.stringify({
                decision: 'deny',
                reason:
                  'tier-c-guard: Lark message draft has never been shown to the user in visible text (AGENTS.md § 3). ' +
                  'Show the full draft in your reply and ask before sending.',
              })
            );
            return;
          }
        }
      }
    } catch (_) {}
  }

  if (worker) return;

  // 6. Umbrella sub-repo context guard (`nap-context-repo-con.cjs`), including `read_file`:
  // reading the sub-repo's own root AGENTS.md/CLAUDE.md marks it loaded (still runs behindNote);
  // touching any other file injects the sub-repo's AGENTS.md content (capped at 24,000 bytes) into
  // the next PreInvocation `systemMessage`, falling back per-repo to a `read_file` reminder on read error.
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

  // 6b. Push-base reminder (direct): remind once when pushing a branch that lacks its remote base.
  if (claudeTool === 'Bash' && /\bgit\b[^\n]*\bpush\b/.test(command)) {
    const res = runClaudeHook('push-base-reminder.cjs', {
      tool_name: 'Bash',
      tool_input: { command },
      cwd,
      session_id: payload.conversationId,
    });
    if (res.status === 2) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason: res.stderr || 'push-base-reminder: branch lacks its remote base.',
        })
      );
      return;
    }
  }

  // 7. Tier-C guard: a tier-C Airflow step, or a docker write on another host, when the latest user
  // message is a question.
  if (claudeTool === 'Bash' && (TIER_C.test(stripHeredocs(command)) || remote)) {
    try {
      const { isQuestion } = require(localHook(path.join('lib', 'user-intent.cjs')));
      const tail = readJsonLines(transcriptFile(payload), 128 * 1024, false);
      let lastUser = null;
      for (let i = tail.length - 1; i >= 0; i--) {
        if (tail[i].type === 'USER_INPUT' && typeof tail[i].content === 'string') {
          lastUser = tail[i];
          break;
        }
      }
      const lastText = lastUser ? stripUserRequest(lastUser.content) : '';
      if (lastText && isQuestion(lastText)) {
        const quote = lastText.replace(/\s+/g, ' ').slice(0, 160);
        const airflow = TIER_C.exec(stripHeredocs(command));
        const matched = airflow ? airflow[0] : `ssh ${remote.host} … ${remote.hit}`;
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason:
              `tier-c-guard: "${matched}" is tier C, but the user's latest words ("${quote}") are a question, ` +
              'not a go-ahead. Answer the question first, say in one line what you would run, and ask (AGENTS.md § 3).',
          })
        );
        return;
      }
    } catch (_) {}
  }

  // 7b. Merge test-strategy reminder: before `gh pr merge` / `glab mr merge`, block once if an
  // approved plan of this session (under sessionCwd or cwd) has a non-empty `## Test strategy` section.
  if (claudeTool === 'Bash' && /\bmerge\b/.test(command)) {
    const mergeCwds = samePath(cwd, sessionCwd) ? [sessionCwd] : [sessionCwd, cwd];
    for (const checkCwd of mergeCwds) {
      const res = runClaudeHook('merge-test-strategy.cjs', {
        tool_name: 'Bash',
        tool_input: { command },
        cwd: checkCwd,
        session_id: payload.conversationId,
        transcript_path: transcriptFile(payload),
      });
      if (res.status === 2) {
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason: res.stderr || 'merge-test-strategy: verify each Test strategy line before merging.',
          })
        );
        return;
      }
    }
  }

  // 8. Watch guard
  if (claudeTool === 'Bash') {
    // agy's run_command has no `run_in_background` flag: indefinite processes set `IsDaemon: true`,
    // while terminating background jobs (such as watch.sh) set a short `WaitMsBeforeAsync` (e.g. 500 ms;
    // synchronous/foreground calls use larger values such as 5000-10000 ms).
    const rawWait = args.WaitMsBeforeAsync;
    const waitMs =
      typeof rawWait === 'number'
        ? rawWait
        : typeof rawWait === 'string' && rawWait.trim() !== ''
        ? Number(rawWait)
        : NaN;
    const bg = Boolean(args.IsDaemon) || (Number.isFinite(waitMs) && waitMs >= 0 && waitMs <= 1000);
    const res = runClaudeHook('watch-guard.cjs', {
      tool_name: 'Bash',
      // agy has no Bash timeout: a background watcher runs until watch.sh exits on its own.
      tool_input: { command, run_in_background: bg, ...(bg ? { timeout: 7200000 } : {}) },
      cwd,
      session_id: payload.conversationId,
    });
    if (res.status === 2) {
      const reason = (res.stderr || 'watch-guard: polling loops must go through ~/.claude/scripts/watch.sh.')
        .replace(/\brun_in_background(?::\s*true)?\b/g, 'WaitMsBeforeAsync: 500 (background)');
      process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
      return;
    }
  }

  // 9. Main checkout guard (git writes into a main checkout: once; `git -c core.hooksPath=…`: always)
  if (claudeTool === 'Bash' && /\bgit\b/.test(command)) {
    const res = runClaudeHook('main-checkout-guard.cjs', {
      tool_name: 'Bash',
      tool_input: { command },
      cwd,
      session_id: payload.conversationId,
    });
    if (res.status === 2) {
      process.stdout.write(JSON.stringify({ decision: 'deny', reason: res.stderr || 'main-checkout-guard: git write into a main checkout.' }));
      return;
    }
  }

  // 10. Full dispatch-split-guard (when dispatching or messaging Orca workers).
  // Uses `workerStarts(command).cmd` + `inert(...)` (matching `dispatch-split-guard.cjs:66-70`) so
  // quoted text, commit messages and heredocs naming `orca orchestration send` in backticks are never hit.
  if (claudeTool === 'Bash' && command && /\borca\s+orchestration\s+(?:worker-start|task-create|send|reply|dispatch)\b/.test(command)) {
    const notes = [];
    const flushNotes = () => {
      if (notes.length) queueEphemeral(payload, `dispatch-split-guard: ${notes.join(' Also: ')}`);
    };
    try {
      const dsg = require(localHook('dispatch-split-guard.cjs'));
      const inert = (t) => t.replace(/\\[\s\S]|'[^']*'|"(?:[^"\\]|\\.)*"/g,
        (m) => (m[0] === '\\' ? '' : m[0] === "'" ? "''" : m.replace(/\\[\s\S]/g, '')));
      const starts = dsg.workerStarts(command);
      const cleanedCmd = starts.cmd || '';
      const isWorkerCmd = TO_WORKER.test(cleanedCmd) ||
        /`\s*(?:\w+=\S*\s+)*orca\s+orchestration\s+(?:worker-start|task-create|send|reply|dispatch)\b/.test(inert(cleanedCmd));
      if (!isWorkerCmd) {
        // Not a real dispatch command (e.g. git commit message or heredoc mentioning orca).
      } else {
        const { firstTime, again } = require(localHook(path.join('lib', 'block-once.cjs')));
        const { lintSpec } = require(localHook(path.join('lib', 'artifact-lint.cjs')));
        const { isQuestion } = require(localHook(path.join('lib', 'user-intent.cjs')));
        const sid = payload.conversationId;
        const once = (f) => { let v; return () => (v === undefined ? (v = f()) : v); };
        const agyTail = once(() => readJsonLines(transcriptFile(payload), 512 * 1024, false));
        const claudeLines = once(() => agyRecordsToClaudeLines(agyTail()));

        // 10a. Production writes handed to a worker (hard block)
        const text = dsg.workerText(command, cwd);
        const writes = dsg.prodWrites(text);
        if (writes.length && !dsg.prodWriteAllowed(command, claudeLines())) {
          process.stdout.write(JSON.stringify({
            decision: 'deny',
            reason:
              `dispatch-split-guard: this hands a worker a production write (\`${writes[0].slice(0, 160)}\`). ` +
              'A worker only scouts, builds the command and runs it with `--dry-run`, then reports the output; the coordinator ' +
              'runs it for real and reads it back (ntv-autopilot stages/build.md § 1). Mark each such line `--dry-run`, or say the ' +
              'worker must not run it. The user asked for this worker to write: add a `# Prod-write: "<their sentence>"` line.',
          }));
          return;
        }

        const onlyHelp = starts.segs.length > 0 && starts.segs.every((seg) => /\s(--help|-h)\b/.test(seg));
        const sends = ORCA_SEND.test(inert(cleanedCmd));

        // 10b. Stale approval gate (block-once, reading approved plans under sessionCwd or cwd)
        if ((starts.segs.length && !onlyHelp) || sends) {
          let gap = '';
          try { gap = dsg.gateGap(sessionApprovedPlans(sid, sessionCwd, cwd), claudeLines()); } catch (_) { gap = ''; }
          if (gap && firstTime(sid, 'dispatch-split-guard-gate', command)) {
            process.stdout.write(JSON.stringify({
              decision: 'deny',
              reason:
                `dispatch-split-guard: ${gap}. New work for a worker runs only after the user answers a run ` +
                'question ("Chạy … không?") naming it; a content answer, a pick or an agreed view is no run approval, and a ' +
                'message that adds work sends the plan back to `draft` (ntv-autopilot stages/plan.md § Run). Answer the user ' +
                `first, gather the change into the plan, ask the gate. Answering a worker's question needs no gate.${again(sid)}`,
            }));
            return;
          }
        }

        // 10c. Advisory spec checks (readsInbox & lintSpec)
        if (dsg.newSpecs(command, cwd).some((spec) => spec !== null && !dsg.readsInbox(spec))) {
          notes.push(
            'the spec never asks the worker to read its inbox mid-turn, so a correction may land only after its ' +
            'turn (ntv-autopilot stages/build.md § 2, ntv-autopilot adapters/orca.md). If you need to steer it, `send` the line: "chạy `orca orchestration check --peek` ' +
            'trước mỗi commit, trước lệnh dài và sau khoảng mỗi 10 lệnh; có tin mới của coordinator thì làm theo trước".'
          );
        }
        const gaps = [...new Set(dsg.newSpecs(command, cwd, true).filter((s) => s !== null).flatMap(lintSpec))];
        if (gaps.length) {
          notes.push(
            `the spec lacks ${gaps.join(', ')} (ntv-autopilot templates/spec.md, templates/review-brief.md for a ` +
            'reviewer): send the worker each field now; a field that does not apply says so ("không áp dụng").'
          );
        }

        if (starts.segs.length && !onlyHelp) {
          // 10d. Unpinned Claude model (block-once)
          const model = dsg.unpinnedClaudeModel(command, starts);
          if (model && firstTime(sid, 'dispatch-split-guard-model', command)) {
            process.stdout.write(JSON.stringify({
              decision: 'deny',
              reason:
                `dispatch-split-guard: a claude worker takes a bare alias (\`--model opus\`, sonnet, ` +
                `fable, haiku), not \`${model}\` (ntv-autopilot adapters/orca.md): an id outside Orca's catalog drops the worker's ` +
                `\`Approve for me\` mode.${again(sid)}`,
            }));
            return;
          }

          // 10e. Unasked Claude worker (block-once, reading recent agy USER_INPUT prompts + payload.lastUserInput fallback)
          const hasClaude = starts.segs.some((seg) => /--agent(?:\s+|=)['"]?claude\b/.test(seg) && !/\s--retry-of\b/.test(seg));
          if (hasClaude && !HARNESS_CWD.test(String(cwd || '')) && !HARNESS_CALL.test(String(text || ''))) {
            const asked = agyUserPrompts(agyTail(), payload).slice(-10).some((t) => CLAUDE_ASKED.test(t));
            if (!asked && firstTime(sid, 'dispatch-split-guard-claude', command)) {
              process.stdout.write(JSON.stringify({
                decision: 'deny',
                reason:
                  'dispatch-split-guard: Claude (worker, subagent, kongming) works only when the user asked for it in this block, or on harness text ' +
                  'Claude Code loads (rules, CLAUDE.md, skills, hook reminders; ntv-autopilot stages/build.md § 2, Chọn model): do it yourself, give it to the agent that section names ' +
                  `after reading its quota, or ask the user. Read-only scouting is \`ntv-scout\`.${again(sid)}`,
              }));
              return;
            }
          }

          // 10f. Missing --effort on antigravity worker (block-once)
          const hasEffort = (s) => /--effort[ =]['"]?[^\s'"]/.test(s);
          const missingEffort = starts.segs.some((seg) =>
            /--agent[ =]['"]?antigravity\b/.test(seg) && !/--terminal\b/.test(seg) &&
            !hasEffort(/\$\{?[@*]/.test(seg) ? cleanedCmd : seg)
          );
          if (missingEffort && firstTime(sid, 'dispatch-split-guard-effort', command)) {
            process.stdout.write(JSON.stringify({
              decision: 'deny',
              reason:
                'dispatch-split-guard: an antigravity worker needs a bare slug plus `--effort`, ' +
                'its `agy models` row minus the `-low|-medium|-high|-xhigh` suffix (ntv-autopilot adapters/orca.md); without it agy ' +
                `runs Medium. A model with one level gets exactly that level (\`agy models\`).${again(sid)}`,
            }));
            return;
          }

          // 10g. Advisory Track split verdict (skipped when all segments are --retry-of)
          if (!starts.segs.every((seg) => /\s--retry-of\b/.test(seg))) {
            const ctx = { serial: once(() => agyUserAskedSerial(agyTail(), isQuestion, payload)) };
            const problem = dsg.verdict(claudeLines(), { command }, ctx, { advisory: true });
            if (problem) notes.push(problem);
          }

          // Mark this session as having started workers (used by PreInvocation `orca-restart-nudge`)
          const st = loadState(payload);
          if (!st.startedWorkers) {
            st.startedWorkers = true;
            saveState(payload, st);
          }
        }
      }
    } catch (_) { /* fail-open */ }
    flushNotes();
  }

  // 10b. Ask format guard (`ask-format-guard.cjs`) on `ask_question`
  if (claudeTool === 'AskUserQuestion') {
    try {
      const { runOnQuestions } = require(localHook('ask-format-guard.cjs'));
      const rawQs = Array.isArray(args.Questions) ? args.Questions : Array.isArray(args.questions) ? args.questions : [];
      const normalized = { questions: rawQs.map((q) => ({ question: String(q?.question ?? q?.Question ?? '') })) };
      const runOn = runOnQuestions(normalized);
      if (runOn.length && require(localHook(path.join('lib', 'block-once.cjs'))).firstTime(payload.conversationId, 'ask-format-guard', runOn.join('\n'))) {
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason:
              'ask-format-guard: a question holds more than one line (several sentences, a list or a draft). Orca shows ' +
              'at most 4 lines of it (2 in a short chat pane) and the rest scrolls inside the box. Keep the question to one ' +
              'line that names what it decides (rules/communication-style.md § Format); put the context, the list and any draft in your reply, ' +
              'then send the ask again.' +
              (payload.conversationId ? ' Said once: the same ask sent again passes.' : ''),
          })
        );
        return;
      }
    } catch (_) {}
  }

  // 11. Rules budget guard (supports Write + Append, single Edit, and multi-edit `args.Edits` / `ReplacementChunks`)
  if ((claudeTool === 'Write' || claudeTool === 'Edit') && filePath) {
    const resolved = path.resolve(cwd, expandHome(filePath));
    const newContent = String(args.Content ?? args.CodeContent ?? '');
    const isAppend = claudeTool === 'Write' && Boolean(args.Append);
    const writeContent = isAppend && fs.existsSync(resolved) ? fs.readFileSync(resolved, 'utf8') + newContent : newContent;
    const targetText = String(args.Target ?? args.TargetContent ?? '');
    const replacementText = String(args.Replacement ?? args.ReplacementContent ?? '');
    const rawEdits = Array.isArray(args.Edits) ? args.Edits : Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : null;
    const normalizedEdits = rawEdits
      ? rawEdits.map((e) => {
          const ne = normalizeArgs(e);
          return {
            old_string: String(ne.Target ?? ne.TargetContent ?? ''),
            new_string: String(ne.Replacement ?? ne.ReplacementContent ?? ''),
            replace_all: agyTool === 'edit_file' ? true : Boolean(ne.AllowMultiple ?? args.AllowMultiple),
          };
        })
      : null;
    if (samePath(resolved, AGY_AGENTS_MD)) {
      let nextContent = '';
      if (claudeTool === 'Write') {
        nextContent = writeContent;
      } else if (fs.existsSync(resolved)) {
        let s = fs.readFileSync(resolved, 'utf8');
        if (normalizedEdits) {
          for (const e of normalizedEdits) {
            if (!e.old_string) continue;
            s = e.replace_all ? s.split(e.old_string).join(e.new_string) : s.replace(e.old_string, () => e.new_string);
          }
        } else if (targetText) {
          const replaceAll = agyTool === 'edit_file' || Boolean(args.AllowMultiple);
          s = replaceAll ? s.split(targetText).join(replacementText) : s.replace(targetText, () => replacementText);
        }
        nextContent = s;
      }
      if (Buffer.byteLength(nextContent, 'utf8') > 24000) {
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason: `rules-budget: ~/.gemini/config/AGENTS.md would exceed the 24,000-byte Antigravity limit (${Buffer.byteLength(nextContent, 'utf8')} bytes). Cut before you add.`,
          })
        );
        return;
      }
    } else {
      const hookTool = normalizedEdits ? 'MultiEdit' : claudeTool;
      const claudeInput =
        claudeTool === 'Write'
          ? { file_path: resolved, content: writeContent }
          : normalizedEdits
          ? { file_path: resolved, edits: normalizedEdits }
          : {
              file_path: resolved,
              old_string: targetText,
              new_string: replacementText,
              replace_all: agyTool === 'edit_file' || Boolean(args.AllowMultiple),
            };
      const res = runClaudeHook('rules-budget.cjs', {
        tool_name: hookTool,
        tool_input: claudeInput,
        cwd,
        session_id: payload.conversationId,
      });
      try {
        const ctx = res.stdout && JSON.parse(res.stdout).hookSpecificOutput?.additionalContext;
        if (ctx) queueEphemeral(payload, ctx);
      } catch (_) {}
    }
  }
}

function handlePostToolUse(payload) {
  if (isDispatchedWorker(payload)) {
    process.stdout.write('{}\n');
    return;
  }
  const toolCall = payload.toolCall || {};
  const args = normalizeArgs(toolCall.args);
  const command = String(args.CommandLine || '');
  const errText = payload.error ? String(payload.error) : '';
  let cachedStepOutput;
  const getStepOutput = () => (cachedStepOutput === undefined ? (cachedStepOutput = readStepOutput(payload)) : cachedStepOutput);

  if (toolCall.name === 'run_command') {
    // A release, or a worker-show of a worker Orca released by itself: the hook reads the output.
    if (/\borca\s+orchestration\s+worker-(release|show)\b/.test(command)) {
      const stepOutput = getStepOutput();
      const res = runClaudeHook(
        'worktree-after-release.cjs',
        {
          tool_name: 'Bash',
          tool_input: { command },
          tool_response: { stdout: stepOutput, stderr: errText },
        },
        10000
      );
      if (res.stdout) {
        try {
          const parsed = JSON.parse(res.stdout);
          const ctx = parsed?.hookSpecificOutput?.additionalContext;
          if (ctx) queueEphemeral(payload, ctx);
        } catch (_) {}
      }
    }

    if ((WORKER_START.test(command) && !WORKER_START_HELP.test(command)) || ORCA_SEND.test(command)) {
      const stepOutput = getStepOutput();
      for (const hookName of ['worker-start-receipt.cjs']) {
        const hookPayload = errText
          ? {
              hook_event_name: 'PostToolUseFailure',
              session_id: payload.conversationId,
              tool_name: 'Bash',
              tool_input: { command },
              error: errText + (stepOutput ? `\n${stepOutput}` : ''),
              tool_response: { stdout: stepOutput, stderr: errText },
            }
          : {
              hook_event_name: 'PostToolUse',
              session_id: payload.conversationId,
              tool_name: 'Bash',
              tool_input: { command },
              tool_response: { stdout: stepOutput, stderr: '' },
            };
        const res = runClaudeHook(hookName, hookPayload, 12000);
        if (res.stdout) {
          try {
            const parsed = JSON.parse(res.stdout);
            const ctx = parsed?.hookSpecificOutput?.additionalContext;
            if (ctx) queueEphemeral(payload, ctx);
          } catch (_) {}
        }
      }
    } else {
      // A fixture replay this session launched may have ended: its verdict is told on whatever command comes
      // next (after a worker-start or send, worker-start-receipt above reads it). Only a finished verdict not
      // yet told loads the hook.
      try {
        const result = path.join(os.homedir(), '.gemini', 'config', 'bridge-fixtures', 'last-run.json');
        const r = JSON.parse(fs.readFileSync(result, 'utf8'));
        if (r.state === 'done' && !r.reported) {
          const lines = require(localHook('worker-start-receipt.cjs')).pendingReplayLines(result, payload.conversationId);
          if (lines.length) queueEphemeral(payload, 'worker-start-receipt (fixture agy):\n' + lines.map((l) => `- ${l}`).join('\n'));
        }
      } catch (_) { /* no verdict */ }
    }
  }

  process.stdout.write('{}\n');
}

function handleStop(payload) {
  if (isDispatchedWorker(payload)) return;
  if (payload.continuationActive === true) return;
  if (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL') return;

  const tail = readJsonLines(transcriptFile(payload), 256 * 1024, false);
  let lastPlanner = null;
  let lastUserStepIdx = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    if (tail[i].type === 'USER_INPUT') {
      if (typeof tail[i].step_index === 'number') lastUserStepIdx = tail[i].step_index;
      break;
    }
    if (!lastPlanner && tail[i].type === 'PLANNER_RESPONSE' && typeof tail[i].content === 'string' && tail[i].content.trim()) {
      lastPlanner = tail[i];
    }
  }
  if (!lastPlanner) return;

  const state = loadState(payload);
  if (state.lastTurnGuardStepIdx === lastPlanner.step_index) return;

  const reply = lastPlanner.content.replace(/^Restate:[\s\S]*?^Scope:.*$/gm, ' ');
  const notes = [];

  try {
    const { isEnglishReply, reportGap } = require(localHook('turn-guard.cjs'));
    if (isEnglishReply(reply)) {
      notes.push(
        'the reply you just ended the turn with is in English. Send it again in Vietnamese, labels included (rules/communication-style.md § Language); technical terms and code stay as they are.'
      );
    }
    const nudgedThisUserTurn = lastUserStepIdx >= 0 && state.lastReportNudgedUserIdx === lastUserStepIdx;
    const gap = nudgedThisUserTurn ? [] : reportGap(reply);
    if (gap.length) {
      if (lastUserStepIdx >= 0) state.lastReportNudgedUserIdx = lastUserStepIdx;
      notes.push(
        `the report lacks ${gap.map((f) => `\`${f}:\``).join(' and ')}: add \`Ngoài phạm vi:\` (each known defect in another repo or needing someone else\'s call, which wins, one line each, asked in the block\'s last question; one in the repo or system the block changes is fixed now; ` +
          'or "không" if none) and `CHƯA kiểm:` (each claim not checked, or "không").'
      );
    }
  } catch (_) {}

  if (notes.length > 0) {
    state.lastTurnGuardStepIdx = lastPlanner.step_index;
    saveState(payload, state);
    process.stdout.write(
      JSON.stringify({
        decision: 'continue',
        reason: `turn-guard: ${notes.join(' Also: ')}`,
      })
    );
  }
}

let rawInput = '';
process.stdin.on('data', (chunk) => {
  rawInput += chunk;
});
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(rawInput || '{}');
    switch (EVENT) {
      case 'PreInvocation':
        handlePreInvocation(payload);
        break;
      case 'PreToolUse':
        handlePreToolUse(payload);
        break;
      case 'PostToolUse':
        handlePostToolUse(payload);
        break;
      case 'Stop':
        handleStop(payload);
        break;
      default:
        break;
    }
  } catch (_) {
    // fail-open
  }
});
