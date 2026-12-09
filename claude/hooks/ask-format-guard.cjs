#!/usr/bin/env node
/**
 * ask-format-guard.cjs - PreToolUse(AskUserQuestion): a question longer than one line of its own
 * text (two or more sentences, or a line break: a list, a draft) is held once (communication-style.md
 * § Format: an ask's question is one line standing alone; its context, list and drafts go in the
 * options' descriptions). Orca shows at most 4 lines of a question (2 when the chat pane is short)
 * and scrolls the rest inside the box, while each option's description shows in full.
 * A sentence ends at `.`, `?`, `!` or `;` before a space or the end; a colon does not count, so a
 * label ("Plan <path>: …?") stays one point. Quoted text on the question's one line and a roman-numeral label ("II. …")
 * are no sentence of the ask, nor is a ';' inside a parenthesised aside with no sentence of its own;
 * an aside that runs sentences is context, and counts. Said once per question text
 * (lib/block-once.cjs): the same ask sent again passes. Also held once: an ask with no text of the
 * reply between it and the last tool result or user message (a first ask with only thinking before
 * it, an ask sent again after a hook held it), unless its options' descriptions already carry the
 * context: the user decides from what the screen shows, never from thinking, which Orca folds into
 * "Thought for Ns". Text written right before a tool call can itself be kept by the server as
 * narration (Orca reads no narration marker and folds it too), so no way of writing it is sure to
 * show; an option's description always shows in full. The hold asks for one step: copy the context
 * into the first option's description and send the ask again: the resend passes, its options changed or not
 * (said once per question text). Reminded once, never held: an ask in a turn that ran tools since the
 * user's message (an investigation) while no text of that turn opens with a `#` heading
 * (communication-style.md § Format: the answer comes before its ask). Known limit: the server can store
 * text written before a tool call as a narration thinking block, rewritten and without its `#`, and the
 * hook cannot tell whether Orca folded it, so a hold here only made the same ask be sent again; the
 * reminder reaches the model after the ask is shown and serves the next one. Fails open on any error.
 */
'use strict';

const SENTENCE_END = /[.?!;](?=\s|$)/g;
const ROMAN_LABEL = /^\s*[IVX]+\.\s+/gm;

// The ask's own text: quoted drafts and fenced code blocks left out.
const ownText = (t) => t
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/"[^"]*"/g, ' ')
  .replace(/“[^”]*”/g, ' ');
// What is counted: the own text without roman-numeral labels and asides that hold no `.?!` sentence end.
const counted = (own) => own.replace(/\([^()]*\)/g, (m) => (/[.?!](?=\s|\))/.test(m) ? m : ' ')).replace(ROMAN_LABEL, '');

// The questions of an AskUserQuestion input longer than one line: a line break, or two or more sentences.
function runOnQuestions(input) {
  const qs = Array.isArray(input?.questions) ? input.questions : [];
  return qs
    .map((q) => String(q?.question || ''))
    .filter((t) => /\n/.test(t.trim()) || (counted(ownText(t)).match(SENTENCE_END) || []).length >= 2);
}

const NOTE =
  'ask-format-guard: a question holds more than one line (several sentences, a list or a draft). Orca shows ' +
  'at most 4 lines of it (2 in a short chat pane) and the rest scrolls inside the box. Keep the question to one ' +
  'line that names what it decides (communication-style.md § Format); put the context, the list and any draft ' +
  'in the options\' descriptions, which the box shows in full, then send the ask again.';

// Whether the reply holds text of its own after the last tool result or user message, before the ask
// `askId`: thinking and other tool calls of the same reply are skipped, and so are the results of those
// calls (Claude Code runs a call of the reply before the next one streams in: text, Edit, its result,
// the ask); true when the tail cannot tell. Thinking is never text here, narration included: the server
// may store text written before a tool call as a thinking block whose signature marks it narration, and
// Orca folds that block like any thinking.
function hasContext(records, askId) {
  const replyOf = new Map();
  for (const r of records) {
    if (r?.type !== 'assistant' || !Array.isArray(r?.message?.content)) continue;
    for (const b of r.message.content) if (b?.type === 'tool_use' && b.id) replyOf.set(b.id, r.message.id);
  }
  const reply = askId ? replyOf.get(askId) : undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    const content = r?.message?.content;
    if (r?.type === 'assistant' && Array.isArray(content)) {
      for (let j = content.length - 1; j >= 0; j--) {
        const b = content[j];
        if (b?.type === 'text' && String(b.text || '').trim()) return true;
      }
    } else if (r?.type === 'user' && !r.isMeta) {
      if (typeof content === 'string') return false;
      if (!Array.isArray(content)) continue;
      const sibling = (b) => b?.type === 'tool_result' && reply !== undefined && replyOf.get(b.tool_use_id) === reply;
      if (content.some((b) => (b?.type === 'tool_result' && !sibling(b)) || (b?.type === 'text' && String(b.text || '').trim()))) return false;
    }
  }
  return true;
}

function tailRecords(file, bytes = 256 * 1024) {
  const fs = require('fs');
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } finally {
    fs.closeSync(fd);
  }
}

// The transcript can lag behind the ask: until the ask's own record shows, read it again every POLL_MS,
// for up to WAIT_MS; never shown, the tail cannot tell, so the ask passes. Unset, empty or not a number
// keeps the default; 0 is a value (no wait).
const envMs = (v, fallback, min) =>
  (v === undefined || String(v).trim() === '' || !Number.isFinite(Number(v)) ? fallback : Math.max(min, Number(v)));
const WAIT_MS = envMs(process.env.ASK_GUARD_WAIT_MS, 1000, 0);
const POLL_MS = envMs(process.env.ASK_GUARD_POLL_MS, 100, 10);
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const holdsCall = (records, id) => records.some((r) => r?.type === 'assistant' && Array.isArray(r?.message?.content) &&
  r.message.content.some((b) => b?.type === 'tool_use' && b.id === id));
// The tail once the ask's own record shows; null when it never shows within WAIT_MS (cannot tell).
function settledRecords(file, askId) {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const records = tailRecords(file);
    if (!askId || holdsCall(records, askId)) return records;
    if (Date.now() >= until) return null;
    sleepMs(POLL_MS);
  }
}

const NO_CONTEXT =
  'ask-format-guard: no visible text stands between the last tool result (or the user\'s message) and this ' +
  'ask: thinking is folded in Orca ("Thought for Ns"), and so is text the server kept as narration, so the user ' +
  'may see nothing to decide from. One step: copy what decides it (the proposal, the draft of a send, each ' +
  'choice\'s consequence, two lines or more) into the first option\'s description, which the box always shows in ' +
  'full, keep the question to one line, and send this ask again; never a note about this hold in its place.';

// Descriptions long enough to carry the context (about two lines in the box): an ask whose every question
// has such an option needs no text above it.
const CONTEXT_CHARS = 120;
function describedAsk(input) {
  const qs = Array.isArray(input?.questions) ? input.questions : [];
  return qs.length > 0 && qs.every((q) => (Array.isArray(q?.options) ? q.options : [])
    .some((o) => String(o?.description || '').trim().length >= CONTEXT_CHARS));
}

// Since the user's last own message: did the turn run tools, and did any of its text open with a `#`
// heading (the answer, communication-style.md § Format)? Tool results and meta records are not the
// user's message.
function turnShape(records) {
  let ranTools = false;
  let answered = false;
  const asks = new Set();
  for (const r of records) {
    if (r?.type !== 'assistant' || !Array.isArray(r?.message?.content)) continue;
    for (const b of r.message.content) if (b?.type === 'tool_use' && b.name === 'AskUserQuestion' && b.id) asks.add(b.id);
  }
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    const content = r?.message?.content;
    if (r?.type === 'assistant' && Array.isArray(content)) {
      if (content.some((b) => b?.type === 'text' && /^\s*#{1,6}\s/m.test(String(b.text || '')))) answered = true;
    } else if (r?.type === 'user' && !r.isMeta) {
      if (typeof content === 'string') break;
      if (!Array.isArray(content)) continue;
      if (content.some((b) => b?.type === 'text' && String(b.text || '').trim())) break;
      if (content.some((b) => b?.type === 'tool_result' && !asks.has(b.tool_use_id))) ranTools = true;
    }
  }
  return { ranTools, answered };
}

const NO_ANSWER =
  'ask-format-guard: this turn ran tools since the user\'s message, and no text of it the hook can read opens ' +
  'with a `#` heading (text before a tool call may be stored as narration, so this can be a miss). If the user ' +
  'has not seen the answer (what you found, its cause, the evidence) before this ask, give it next, and put what ' +
  'decides the ask in its options\' descriptions (communication-style.md § Format).';

module.exports = { runOnQuestions, hasContext, envMs, describedAsk, turnShape };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw);
    if (input.tool_name !== 'AskUserQuestion') process.exit(0);
    const { firstTime } = require('./lib/block-once.cjs');
    const runOn = runOnQuestions(input.tool_input);
    if (runOn.length && firstTime(input.session_id, 'ask-format-guard', runOn.join('\n'))) {
      process.stderr.write(`${NOTE}${input.session_id ? ' Said once: the same ask sent again passes.' : ''}\n`);
      process.exit(2);
    }
    const qText = (input.tool_input?.questions || []).map((q) => String(q?.question || '')).join('\n');
    const records = input.transcript_path ? settledRecords(input.transcript_path, input.tool_use_id) : null;
    let remind = '';
    if (records) {
      const shape = turnShape(records);
      if (shape.ranTools && !shape.answered && firstTime(input.session_id, 'ask-format-guard-answer', qText)) remind = NO_ANSWER;
    }
    if (records && !describedAsk(input.tool_input) && !hasContext(records, input.tool_use_id) &&
      firstTime(input.session_id, 'ask-format-guard-context', (input.tool_input?.questions || []).map((q) => String(q?.question || '')).join('\n'))) {
      process.stderr.write(`${NO_CONTEXT}${input.session_id ? ' Said once: the same ask sent again passes.' : ''}\n`);
      process.exit(2);
    }
    if (remind) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: remind } }));
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
