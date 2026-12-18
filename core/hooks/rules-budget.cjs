#!/usr/bin/env node
/**
 * rules-budget.cjs - the shape of a plan. The rule files' character budgets are checked in CI on the
 * tracked copy (tools/rules-budget.cjs), not here.
 * PreToolUse(Edit|Write|MultiEdit) on a plan (~/.claude/plans/<slug>/*.html): a heading or field of
 * ntv-autopilot templates/plan.html missing, or a pstack file its `Playbook:`/`Nguyên tắc:` names that
 * this session never read, is noted back as context (lib/artifact-lint.cjs): the gate comes after the
 * write, so a note lands in time; never a blocking error.
 * A plan of this session set to `status: approved` whose `approved:` quote is neither the user's message
 * after the gate of the plan (the closing text of a turn naming it, shown after the plan was last written) is noted back once per approval
 * (Edit/Write before it runs, a shell write after the Bash call): only the answer to its gate (the final
 * gate, or a question round answered with a run word) approves a plan (ntv-autopilot stages/plan.md § Approve); a reply to another point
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
const { isPlanName, planText } = require('./lib/plan-file.cjs');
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

const isPlan = (f) => samePath(path.dirname(path.dirname(f)), PLANS_DIR) && isPlanName(f);

// The note for a plan write: missing headings or fields, and method files never read; null when fine.
function planProblem(file, after, transcript, sessionId) {
  if (!isPlan(file)) return null;
  const missing = lintPlan(after);
  // Hooks find this session's plan by its `session:`; a draft is told the id it lacks.
  const front = (String(after).match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
  const named = (front.match(/^session:[ \t]*(.*)$/m) || [])[1]?.trim() || '';
  const draft = /^status:[ \t]*draft[ \t]*$/m.test(front);
  const known = knownMethodNames(METHOD_MAP);
  const unread = unreadMethod(methodNames(after).filter((n) => !known || known.has(n)), transcript);
  const parts = [];
  if (missing.length) parts.push(`lacks ${missing.join(', ')} (ntv-autopilot templates/plan.html)`);
  if (sessionId && draft && named !== sessionId) {
    parts.push(`says session: ${named || '(none)'}, but this session is ${sessionId} (\`$CLAUDE_CODE_SESSION_ID\`): write that id`);
  }
  if (unread.length) {
    parts.push(`names ${unread.join(', ')} in Playbook:/Nguyên tắc: without a Read of its file this session: ` +
      'read it (path in ntv-autopilot method.md) and check the choice against it, or drop the name');
  }
  return parts.length ? `plan ${path.basename(file)} ${parts.join('; ')}. Fix it before the final gate.` : null;
}

// True when the `approved:` quote is the user's answer to the gate of plan `planBase`: the closing text
// of a turn naming it, shown after the plan was last written (an ask box is no gate). With no quote:
// that gate was answered. Unreadable: true (fail-open).
function gateAnswered(transcript, planBase, quote) {
  return gateAnswer(transcript, planBase, quote).answered;
}

// gateAnswered, with the time of the answer that counts (`at`, ms; null when unknown).
function gateAnswer(transcript, planBase, quote) {
  let text;
  try { text = fs.readFileSync(transcript, 'utf8'); } catch { return { answered: true, at: null }; }
  let at = null;
  const norm = (x) => String(x).replace(/\s+/g, ' ').trim().toLowerCase();
  const q = quote ? norm(quote) : '';
  // The gate is the closing text of a turn that names the plan (stages/plan.md step 5), shown after the
  // plan was last written: `closing` is the latest assistant text since the last tool call, `gate`
  // whether the turn the user answers ended on one. A write to the plan spends the gate; one that does
  // not approve it (back to draft, an edit) also spends an answer already given, so a reopened plan
  // needs a new gate. Reading the plan spends nothing.
  let closing = '';
  let gate = false;
  let answered = false;
  const READS = /^\s*(?:\w+=\S*\s+)*(?:cat|head|tail|grep|rg|wc|ls|less|more|bat|nl|diff|sed\s+-n|Get-Content|gc|type)\b/;
  // What the write leaves, not what it replaces: an Edit's new text, a Write's content, a shell command
  // whose last status written is `approved` (`s/status: draft/status: approved/`).
  const setsApproved = (input) => {
    const out = [input.new_string, input.content, ...(input.edits || []).map((e) => e && e.new_string), planPart(input.command)]
      .filter((x) => typeof x === 'string').join('\n');
    return out.lastIndexOf('status: approved') > out.lastIndexOf('status: draft');
  };
  // The part of a shell command that writes the plan: the line naming it and the heredoc that line opens,
  // so another file's edit bundled into the same call (its text naming `status: draft`) is not read as the plan's.
  const planPart = (command) => {
    if (typeof command !== 'string') return command;
    const lines = command.split('\n');
    const at = lines.findIndex((l) => l.includes(planBase));
    if (at < 0) return command;
    const tag = (lines[at].match(/<<-?\s*['"]?(\w+)['"]?/) || [])[1];
    if (!tag) return lines[at];
    const end = lines.findIndex((l, i) => i > at && l.trim() === tag);
    return lines.slice(at, end < 0 ? lines.length : end + 1).join('\n');
  };
  // Bookkeeping on a plan already approved spends no answer: the `approved:` line (its time fixed), a
  // `→ đạt:`/`→ bạn ok:` mark on Done when (stages/plan.md step 3), or a turn writing `approved_followup:`
  // for actions the user approved by name (stages/report.md). An Edit counts when every line it changes is
  // one of those; a shell write when its plan part writes one of them and no `status: draft`.
  const BOOK = /^\s*approved(?:_followup)?:|→ (?:đạt|bạn ok):/;
  const bookkeeping = (input) => {
    const pairs = [[input.old_string, input.new_string], ...(input.edits || []).map((e) => [e && e.old_string, e && e.new_string])]
      .filter(([o, n]) => typeof o === 'string' && typeof n === 'string');
    if (pairs.length) {
      return pairs.every(([o, n]) => {
        const ol = o.split('\n'), nl = n.split('\n');
        const added = nl.filter((l) => !ol.includes(l));
        const gone = ol.filter((l) => !nl.includes(l));
        // A mark appended to a line: at its end (markdown) or before the cell's closing tags (an HTML plan's table).
        const unmarked = (x) => x.replace(/\s*→ (?:đạt|bạn ok):.*?(?=(?:<\/\w+>\s*)*$)/, '');
        return added.every((l) => BOOK.test(l)) && gone.every((l) => BOOK.test(l) || added.some((x) => x.startsWith(l) || unmarked(x) === l));
      });
    }
    const part = planPart(input.command);
    return typeof part === 'string' && !/status:\s*draft/.test(part) && part.split('\n').some((l) => BOOK.test(l) || /approved(?:_followup)?:/.test(l));
  };
  const writesPlan = (b) => {
    if (b?.type !== 'tool_use') return false;
    const input = b.input || {};
    if (b.name === 'Bash') return String(input.command || '').includes(planBase) && !READS.test(String(input.command || ''));
    return /^(?:Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name || '') && String(input.file_path || '').includes(planBase);
  };
  for (const line of text.split('\n')) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const content = rec?.message?.content;
    if (rec?.type === 'assistant') {
      const blocks = Array.isArray(content) ? content : [];
      const followup = blocks.some((b) => writesPlan(b) && /approved_followup:/.test(JSON.stringify(b.input || {})));
      for (const b of blocks) {
        if (b?.type === 'text') { closing = String(b.text || ''); continue; }
        if (b?.type !== 'tool_use') continue;
        closing = '';
        if (writesPlan(b)) {
          gate = false;
          if (!setsApproved(b.input || {}) && !followup && !(answered && bookkeeping(b.input || {}))) answered = false;
        }
      }
      continue;
    }
    if (rec?.type !== 'user') continue;
    const typed = typeof content === 'string' ? content
      : (Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text || '').join(' ') : '');
    if (!typed.trim()) continue;
    if (closing) gate = closing.includes(planBase);
    closing = '';
    if (gate && (!q || norm(typed).includes(q))) { answered = true; at = Date.parse(rec.timestamp || '') || null; }
  }
  return { answered, at: answered ? at : null };
}

// Minutes between the `approved:` line's time (`yyyy-mm-dd HH:MM UTC+7`) and the answer, or null.
const APPROVED_SKEW_MIN = 10;
function approvalSkew(after, at) {
  const m = /^approved:.*?(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC\+7/m.exec(String(after));
  if (!m || !at) return null;
  const written = Date.parse(`${m[1]}T${m[2]}:00+07:00`);
  return Number.isNaN(written) ? null : Math.round((written - at) / 60000);
}

const isDone = (text) => /^status:\s*done\s*$/m.test(String(text || '').split(/\n---\s*\n/)[0]);

// The reason to deny a write that sets a plan done while a claim is unchecked; null otherwise.
function doneProblem(file, before, after) {
  if (!isPlan(file) || !isDone(after) || isDone(before)) return null;
  const gap = doneGap(after);
  if (!gap.length) return null;
  return `rules-budget: plan ${path.basename(file)} cannot be done yet: ${gap.length} Done when / Rủi ro và cách chặn line(s) hold no result ` +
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
  const answer = gateAnswer(transcript, path.basename(file), quote);
  if (answer.answered) {
    const skew = approvalSkew(after, answer.at);
    if (skew === null || Math.abs(skew) <= APPROVED_SKEW_MIN) return null;
    const real = new Date(answer.at + 7 * 3600000).toISOString().replace('T', ' ').slice(0, 16);
    return `plan ${path.basename(file)}: the time on its approved: line is ${Math.abs(skew)} min off the user's answer ` +
      `(${real} UTC+7). Write that time. Git Bash on Windows ignores TZ=Asia/Ho_Chi_Minh and prints UTC: use TZ=UTC-7 date.`;
  }
  return `plan ${path.basename(file)} is set to status: approved, but no gate naming it (the closing text of a turn) ` +
    (quote ? `was answered with "${quote}" ` : 'was answered ') +
    'after the plan was last written. Only the user\'s answer to its gate (the final gate, or a question round answered with a run word) approves it (ntv-autopilot stages/plan.md § Approve; ' +
    'what the user\'s words approve: CLAUDE.md § Scope). Unless the user did approve it, put it back to status: draft and show the final gate.';
}

// This session's plans written in the last NOTE_FRESH_MS that are approved without their gate, each
// told once per version (a shell write: sed -i, python, heredoc).
function freshApprovals(sessionId, transcript, now = Date.now()) {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(PLANS_DIR); } catch { return out; }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(PLANS_DIR, d)).filter(isPlanName); } catch { continue; }
    for (const f of files) {
      const file = path.join(PLANS_DIR, d, f);
      let st, text;
      try { st = fs.statSync(file); text = planText(fs.readFileSync(file, 'utf8'), file); } catch { continue; }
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
    try { files = fs.readdirSync(path.join(PLANS_DIR, d.name)).filter(isPlanName); } catch (_) { continue; }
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
  const skip = [CLAUDE_DIR, process.env.CLAUDE_CONFIG_DIR, os.tmpdir(), process.env.ORCA_CHAT_SCRATCH_DIR].filter(Boolean);
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  if (skip.some((d) => inside(file, path.resolve(d)) || inside(real(file), real(d))) || !inWorkTree(file)) return null;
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
    // A plan is linted as the text every hook reads (lib/plan-file.cjs: an HTML plan converted); the write
    // itself is applied to the file as it is.
    const asPlan = (t) => (isPlan(file) ? planText(t, file) : t);
    const onDisk = read(file);
    const current = asPlan(onDisk);
    const after = asPlan(contentAfter(onDisk, tool, input));
    const deny = doneProblem(file, current, after);
    if (deny) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: deny } }));
      process.exit(0);
    }
    const notes = [planProblem(file, after, transcript, sid), approvalProblem(file, current, after, transcript, sid), noPlanNudge(file, sid, transcript, agentId)].filter(Boolean);
    if (notes.length) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `rules-budget: ${notes.join(' Also: ')}` },
      }));
    }
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
