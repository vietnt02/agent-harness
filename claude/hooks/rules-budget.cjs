#!/usr/bin/env node
/**
 * rules-budget.cjs - the shape and size of a session note. The rule files' character budgets are
 * checked in CI on the tracked copy (tools/rules-budget.cjs), not here.
 * PreToolUse(Edit|Write|MultiEdit): a session note is capped per section and per line, and limited
 * to four `## ` sections (lib/session-note-cap.cjs): it is current state, rewritten, never a log
 * (rules/agent-harness/session-notes.md). A write past a cap runs and gets the cap back as context:
 * a nudge to rewrite, never a blocking error.
 * PostToolUse(Bash): a shell write (sed -i, heredoc) is not seen before it runs, so after a Bash
 * call a note of this session written in the last 10 minutes past a cap or with a section outside
 * the four is noted back as context, once per version of the file: a nudge, never a blocking error.
 * PreToolUse(Edit|Write|MultiEdit) on a plan (~/.claude/plans/<slug>/*.md): a heading or field of
 * ntv-autopilot templates/plan.md missing, or a pstack file its `Playbook:`/`Nguyên tắc:` names that
 * this session never read, is noted back as context (lib/artifact-lint.cjs): the gate comes after the
 * write, so a note lands in time; never a blocking error.
 * A plan of this session set to `status: approved` whose `approved:` quote is neither the user's answer
 * in an AskUserQuestion nor their message after an ask naming the plan is noted back once per approval
 * (Edit/Write before it runs, a shell write after the Bash call): only a yes to the final gate, or the user's own
 * words to run it, approve a plan (ntv-autopilot stages/plan.md § Approve); a reply to another point
 * of the same message is none.
 * PreToolUse(Edit|Write|MultiEdit) on a file in a git work tree, outside ~/.claude and temp dirs, while
 * no plan names this session: noted once a session (CLAUDE.md § Mutation gate: a change lives under a
 * plan; ntv-autopilot is the one entry point, and a missed load would lose the whole process).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { expandHome, samePath } = require('./lib/platform.cjs');

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const NOTES_DIR = path.join(CLAUDE_DIR, 'session-notes');
const { NOTE_SECTIONS, strayHeadings, overCaps, newOverCaps, bareDecisions } = require('./lib/session-note-cap.cjs');
const { lintPlan, methodNames, knownMethodNames, unreadMethod } = require('./lib/artifact-lint.cjs');
const METHOD_MAP = path.join(CLAUDE_DIR, 'skills', 'ntv-autopilot', 'method.md');
const { dispatchedWorker } = require('./lib/user-intent.cjs');
const PLANS_DIR = path.join(CLAUDE_DIR, 'plans');
const SECTIONS_TEXT = NOTE_SECTIONS.map((x) => `## ${x}`).join(', ');

// The longest a Bash call may run (10 min): a note written anywhere in it is still "just written".
const NOTE_FRESH_MS = 10 * 60 * 1000;

// True the first time this session is told about this version (mtime, or another mark) of a file; remembers it.
function firstTold(sessionId, file, mtime) {
  const seen = path.join(os.tmpdir(), 'claude-rules-budget', `${String(sessionId).replace(/[^\w-]/g, '_')}.json`);
  let told = {};
  try { told = JSON.parse(fs.readFileSync(seen, 'utf8')); } catch { /* first time */ }
  if (told[file] === mtime) return false;
  told[file] = mtime;
  try {
    fs.mkdirSync(path.dirname(seen), { recursive: true });
    // Temp file + rename: a hook on a parallel call never reads a half-written file.
    const tmp = `${seen}.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, JSON.stringify(told));
    fs.renameSync(tmp, seen);
  } catch { /* told again next time: still only a note */ }
  return true;
}

// This session's notes written in the last NOTE_FRESH_MS that pass a cap or hold a section outside
// NOTE_SECTIONS, as "name: <cap passed>" / "name: section ## X".
// Another session's note is its own business: it is reported in that session's Bash calls.
function longFreshNotes(sessionId, now = Date.now()) {
  if (!sessionId) return [];
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(NOTES_DIR); } catch { return out; }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(NOTES_DIR, d)).filter((f) => f.endsWith('.md')); } catch { continue; }
    for (const f of files) {
      const file = path.join(NOTES_DIR, d, f);
      let mtime = 0;
      try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
      if (now - mtime > NOTE_FRESH_MS) continue;
      const text = read(file);
      const head = (text.match(/^---\n[\s\S]*?\n---/) || [''])[0];
      if (!(head.match(/^session:.*$/m) || [''])[0].replace(/^session:/, '').split(/[,\s]+/).includes(sessionId)) continue;
      const over = overCaps(text);
      const stray = strayHeadings(text.slice(head.length));
      if (!over.length && !stray.length) continue;
      if (!firstTold(sessionId, file, mtime)) continue;
      out.push(over.length ? `${file}: ${over.map((v) => v.msg).join('; ')}` : `${file}: section ## ${stray.join(', ## ')}`);
    }
  }
  return out;
}

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
// The note itself (session-notes/<slug>/<name>.md), not a file kept in a note's `<name>-files/` folder.
const isNote = (f) => samePath(path.dirname(path.dirname(f)), NOTES_DIR) && f.endsWith('.md');

function contentAfter(current, tool, input) {
  if (tool === 'Write') return input.content || '';
  let s = current;
  for (const e of tool === 'MultiEdit' ? input.edits || [] : [input]) {
    if (typeof e.old_string !== 'string') continue;
    const next = e.new_string || '';
    s = e.replace_all ? s.split(e.old_string).join(next) : s.replace(e.old_string, () => next);
  }
  return s;
}

function problem(file, current, after) {
  const name = path.basename(file);
  if (isNote(file)) {
    const over = newOverCaps(current, after);
    if (over.length) {
      return `session note ${name}: ${over.map((v) => v.msg).join('; ')}. ` +
        'It is current state, not a log: an approval of the open block or the whole session is shortened, never dropped; a closed block\'s lines leave with it.';
    }
    const before = new Set(bareDecisions(current || ''));
    const bare = bareDecisions(after).filter((l) => !before.has(l));
    if (bare.length) {
      return `session note ${name}: "${bare[0].slice(0, 80)}" records a decision with no quoted reply. A decision line ` +
        'carries the question you asked and the user\'s reply in quotes (rules/agent-harness/session-notes.md); without them it ' +
        'is an opinion, written as one or left out.';
    }
    const stray = strayHeadings(after.replace(/^---\n[\s\S]*?\n---/, ''));
    return stray.length
      ? `session note ${name} would hold section "## ${stray.join('", "## ')}"; a note holds only ${SECTIONS_TEXT} ` +
        '(rules/agent-harness/session-notes.md). Rewrite it into those: an older note renames "## Trạng thái resume" to ' +
        '"## Resume" and folds its other sections into the first three.'
      : null;
  }
  return null;
}

const isPlan = (f) => samePath(path.dirname(path.dirname(f)), PLANS_DIR) && f.endsWith('.md');

// The note for a plan write: missing headings or fields, and method files never read; null when fine.
function planProblem(file, after, transcript) {
  if (!isPlan(file)) return null;
  const missing = lintPlan(after);
  const known = knownMethodNames(METHOD_MAP);
  const unread = unreadMethod(methodNames(after).filter((n) => !known || known.has(n)), transcript);
  const parts = [];
  if (missing.length) parts.push(`lacks ${missing.join(', ')} (ntv-autopilot templates/plan.md)`);
  if (unread.length) {
    parts.push(`names ${unread.join(', ')} in Playbook:/Nguyên tắc: without a Read of its file this session: ` +
      'read it (path in ntv-autopilot method.md) and check the choice against it, or drop the name');
  }
  return parts.length ? `plan ${path.basename(file)} ${parts.join('; ')}. Fix it before the final gate.` : null;
}

// The answers in an AskUserQuestion result (`"<question>"="<answer>"`), never the question text.
const askAnswers = (content) => {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  return [...text.matchAll(/"=\\?"((?:[^"\\]|\\.)*)\\?"/g)].map((m) => m[1]);
};

// True when the `approved:` quote is the user's answer to an AskUserQuestion naming `planBase`, or their
// message after one; or, for the design gate (stages/design.md: asked before the plan file exists, so it
// cannot name it), exactly the answer to the last ask answered before the write. With no quote: an ask
// naming the plan was answered. Unreadable: true (fail-open).
function gateAnswered(transcript, planBase, quote) {
  let text;
  try { text = fs.readFileSync(transcript, 'utf8'); } catch { return true; }
  const norm = (x) => String(x).replace(/\s+/g, ' ').trim().toLowerCase();
  const q = quote ? norm(quote) : '';
  const asks = new Set();
  const anyAsk = new Set();
  let lastAnswers = [];
  for (const line of text.split('\n')) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const content = rec?.message?.content;
    if (rec?.type === 'user' && typeof content === 'string') {
      if (asks.size && (!q || norm(content).includes(q))) return true;
      continue;
    }
    for (const b of Array.isArray(content) ? content : []) {
      if (b?.type === 'tool_use' && b.name === 'AskUserQuestion') {
        anyAsk.add(b.id);
        if (JSON.stringify(b.input || {}).includes(planBase)) asks.add(b.id);
      }
      if (b?.type === 'tool_result' && anyAsk.has(b.tool_use_id)) {
        lastAnswers = askAnswers(b.content).map(norm);
        if (asks.has(b.tool_use_id) && (!q || lastAnswers.some((x) => x.includes(q)))) return true;
      }
      if (rec?.type === 'user' && b?.type === 'text' && asks.size && (!q || norm(b.text).includes(q))) return true;
    }
  }
  return !!q && lastAnswers.includes(q);
}

const isApproved = (text) => /^status:\s*approved\s*$/m.test(String(text || '').split(/\n---\s*\n/)[0]);

// The note for a plan this session approved without its gate; null otherwise.
// Each approval (its `approved:` line) is judged once a session, whichever write set it: later progress
// edits to the plan are not judged again, nor read through the transcript again.
function approvalProblem(file, before, after, transcript, sessionId) {
  if (!isPlan(file) || !transcript || !isApproved(after) || isApproved(before)) return null;
  const quote = (/^approved:\s*"([^"]*)"/m.exec(after) || [])[1];
  const mark = (/^approved:.*$/m.exec(after) || ['(no approved line)'])[0];
  if (sessionId && !firstTold(sessionId, `approve:${path.resolve(file)}`, mark)) return null;
  if (gateAnswered(transcript, path.basename(file), quote)) return null;
  return `plan ${path.basename(file)} is set to status: approved, but no AskUserQuestion naming it ` +
    (quote ? `was answered with "${quote}" ` : 'was answered ') +
    'before. Only a yes to its final gate, or the user\'s own words to run this plan, approve it (ntv-autopilot stages/plan.md § Approve); ' +
    'a reply to another point of a message is none. Unless the user did approve it, put it back to status: draft and ask the final gate.';
}

// This session's plans written in the last NOTE_FRESH_MS that are approved without their gate, each
// told once per version (a shell write: sed -i, python, heredoc).
function freshApprovals(sessionId, transcript, now = Date.now()) {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(PLANS_DIR); } catch { return out; }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(PLANS_DIR, d)).filter((f) => f.endsWith('.md')); } catch { continue; }
    for (const f of files) {
      const file = path.join(PLANS_DIR, d, f);
      let st, text;
      try { st = fs.statSync(file); text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      if (now - st.mtimeMs > NOTE_FRESH_MS || !text.slice(0, 600).includes(sessionId)) continue;
      const why = approvalProblem(file, '', text, transcript, sessionId);
      if (why) out.push(why);
    }
  }
  return out;
}

// A plan file (any status) under ~/.claude/plans that names this session.
function sessionHasPlan(sessionId) {
  let dirs = [];
  try { dirs = fs.readdirSync(PLANS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return false; }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(PLANS_DIR, d.name)).filter((f) => f.endsWith('.md')); } catch (_) { continue; }
    for (const f of files) {
      try { if (fs.readFileSync(path.join(PLANS_DIR, d.name, f), 'utf8').slice(0, 800).includes(sessionId)) return true; } catch (_) { /* skip */ }
    }
  }
  return false;
}

const inside = (f, dir) => { const r = path.relative(dir, f); return !!dir && !r.startsWith('..') && !path.isAbsolute(r); };
function inWorkTree(f) {
  for (let d = path.dirname(f); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

// True when this session was already told `key` (firstTold's memory), without recording anything.
function alreadyTold(sessionId, key) {
  const seen = path.join(os.tmpdir(), 'claude-rules-budget', `${String(sessionId).replace(/[^\w-]/g, '_')}.json`);
  try { return JSON.parse(fs.readFileSync(seen, 'utf8'))[key] === 'once'; } catch { return false; }
}

// Once a session: the first change to a repo with no plan naming the session; null otherwise. Never
// for a subagent or an Orca worker: they follow their brief or spec, and ntv-autopilot is not theirs.
function noPlanNudge(file, sessionId, transcript, agentId) {
  if (!sessionId || agentId || isPlan(file) || isNote(file) || alreadyTold(sessionId, '<no plan>')) return null;
  const skip = [CLAUDE_DIR, process.env.CLAUDE_CONFIG_DIR, os.tmpdir()].filter(Boolean);
  if (skip.some((d) => inside(file, path.resolve(d))) || !inWorkTree(file)) return null;
  if ((transcript && dispatchedWorker(transcript)) || sessionHasPlan(sessionId)) return null;
  if (!firstTold(sessionId, '<no plan>', 'once')) return null;
  return 'this is a change to a repo and no plan names this session (CLAUDE.md § Mutation gate: a change lives under a plan ' +
    'the user approved). Load ntv-autopilot and write the plan (stages/plan.md) before the next change, unless the user ' +
    'approved this change in words that name it. Said once a session.';
}

module.exports = { problem, isNote, isPlan, planProblem, noPlanNudge, gateAnswered, approvalProblem };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { tool_name: tool, tool_input: input = {}, hook_event_name: event, session_id: sid, transcript_path: transcript, agent_id: agentId } = JSON.parse(raw);
    if (event === 'PostToolUse' && tool === 'Bash') {
      const sessionId = JSON.parse(raw).session_id;
      const notes = longFreshNotes(sessionId);
      const msgs = [];
      if (notes.length) {
        msgs.push(`session note over a cap or outside its sections (${notes.join(' | ')}). It is current state, ` +
          `read again before acting: rewrite it into ${SECTIONS_TEXT}; an approval of the open block or the whole session is shortened, never dropped, a closed block's lines leave with it; ` +
          'how-tos go into their knowledge/skill file.');
      }
      if (sessionId && transcript) msgs.push(...freshApprovals(sessionId, transcript));
      if (msgs.length) {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `rules-budget: ${msgs.join(' Also: ')}` },
        }));
      }
      process.exit(0);
    }
    if (!['Edit', 'Write', 'MultiEdit'].includes(tool) || !input.file_path) process.exit(0);
    const file = path.resolve(expandHome(input.file_path));
    const current = read(file);
    const after = contentAfter(current, tool, input);
    const why = problem(file, current, after);
    const notes = [why && `${why} Rewrite the note within the cap.`, planProblem(file, after, transcript), approvalProblem(file, current, after, transcript, sid), noPlanNudge(file, sid, transcript, agentId)].filter(Boolean);
    if (notes.length) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `rules-budget: ${notes.join(' Also: ')}` },
      }));
    }
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
