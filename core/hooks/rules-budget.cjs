#!/usr/bin/env node
/**
 * rules-budget.cjs - the shape of a plan. The rule files' character budgets are checked in CI on the
 * tracked copy (tools/rules-budget.cjs), not here.
 * PreToolUse(Edit|Write|MultiEdit) on a plan (~/.claude/plans/<slug>/*.md): a heading or field of
 * ntv-autopilot templates/plan.md missing, or a pstack file its `Playbook:`/`Nguyên tắc:` names that
 * this session never read, is noted back as context (lib/artifact-lint.cjs): the gate comes after the
 * write, so a note lands in time; never a blocking error.
 * A plan of this session set to `status: approved` whose `approved:` quote is neither the user's message
 * after a gate naming the plan (the closing text of a turn, or an ask) nor their answer in that ask is noted back once per approval
 * (Edit/Write before it runs, a shell write after the Bash call): only a yes to the final gate, or the user's own
 * words to run it, approve a plan (ntv-autopilot stages/plan.md § Approve); a reply to another point
 * of the same message is none.
 * PreToolUse(Edit|Write|MultiEdit) setting a plan to `status: done` while a `## Done when` line holds no
 * result (`→ đạt: <evidence>` or `→ bạn ok: "<words>"`) is denied: a plan is done only when every claim is
 * checked (ntv-autopilot stages/report.md); the session-end kaizen reminder fires on `done`.
 * PreToolUse(Edit|Write|MultiEdit) on a file in a git work tree, outside ~/.claude and temp dirs, while
 * no plan names this session: noted once a session (CLAUDE.md § Mutation gate: a change lives under a
 * plan; ntv-autopilot is the one entry point, and a missed load would lose the whole process).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { expandHome, samePath } = require('./lib/platform.cjs');

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const { lintPlan, methodNames, knownMethodNames, unreadMethod, doneGap } = require('./lib/artifact-lint.cjs');
const METHOD_MAP = path.join(CLAUDE_DIR, 'skills', 'ntv-autopilot', 'method.md');
const { dispatchedWorker } = require('./lib/user-intent.cjs');
const PLANS_DIR = path.join(CLAUDE_DIR, 'plans');

// The longest a Bash call may run (10 min): a plan written anywhere in it is still "just written".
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

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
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
      // The final gate is the closing text of a turn naming the plan (stages/plan.md step 5).
      if (rec?.type === 'assistant' && b?.type === 'text' && String(b.text || '').includes(planBase)) asks.add(`text:${planBase}`);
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

const isDone = (text) => /^status:\s*done\s*$/m.test(String(text || '').split(/\n---\s*\n/)[0]);

// The reason to deny a write that sets a plan done while a claim is unchecked; null otherwise.
function doneProblem(file, before, after) {
  if (!isPlan(file) || !isDone(after) || isDone(before)) return null;
  const gap = doneGap(after);
  if (!gap.length) return null;
  return `rules-budget: plan ${path.basename(file)} cannot be done yet: ${gap.length} Done when line(s) hold no result ` +
    `("${gap[0]}"${gap.length > 1 ? ', …' : ''}). Check each at its layer and append \`→ đạt: <evidence>\`; a line only the user ` +
    'can check: ask them in the report and append `→ bạn ok: "<their words>"` once they answer (ntv-autopilot stages/report.md).';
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
  return `plan ${path.basename(file)} is set to status: approved, but no gate naming it (a closing text or an ask) ` +
    (quote ? `was answered with "${quote}" ` : 'was answered ') +
    'before. Only a yes to its final gate, or the user\'s own words to run this plan, approve it (ntv-autopilot stages/plan.md § Approve); ' +
    'a reply to another point of a message is none. Unless the user did approve it, put it back to status: draft and show the final gate.';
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
  if (!sessionId || agentId || isPlan(file) || alreadyTold(sessionId, '<no plan>')) return null;
  const skip = [CLAUDE_DIR, process.env.CLAUDE_CONFIG_DIR, os.tmpdir()].filter(Boolean);
  if (skip.some((d) => inside(file, path.resolve(d))) || !inWorkTree(file)) return null;
  if ((transcript && dispatchedWorker(transcript)) || sessionHasPlan(sessionId)) return null;
  if (!firstTold(sessionId, '<no plan>', 'once')) return null;
  return 'this is a change to a repo and no plan names this session (CLAUDE.md § Mutation gate: a change lives under a plan ' +
    'the user approved). Load ntv-autopilot and write the plan (stages/plan.md) before the next change, unless the user ' +
    'approved this change in words that name it. Said once a session.';
}

module.exports = { isPlan, planProblem, doneProblem, noPlanNudge, gateAnswered, approvalProblem };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { tool_name: tool, tool_input: input = {}, hook_event_name: event, session_id: sid, transcript_path: transcript, agent_id: agentId } = JSON.parse(raw);
    if (event === 'PostToolUse' && tool === 'Bash') {
      const sessionId = JSON.parse(raw).session_id;
      const msgs = [];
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
    const deny = doneProblem(file, current, after);
    if (deny) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: deny } }));
      process.exit(0);
    }
    const notes = [planProblem(file, after, transcript), approvalProblem(file, current, after, transcript, sid), noPlanNudge(file, sid, transcript, agentId)].filter(Boolean);
    if (notes.length) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `rules-budget: ${notes.join(' Also: ')}` },
      }));
    }
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
