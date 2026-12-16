#!/usr/bin/env node
/**
 * answer-first.cjs - PreToolUse(*): handle a message the user sent mid-turn that has had
 * no reply text yet. The harness records it as a `queued_command` attachment with
 * `origin.kind: "human"`; any assistant text block after it counts as the reply.
 * Never blocks; what it says comes back as additionalContext, so the reply can still put it right:
 * - A question or a request for an answer with no reply text yet (CLAUDE.md § Scope: a question approves
 *   nothing; § Mutation gate: a change waits for an approved plan, reads aside;
 *   under this session's approved plan it is answered and the run goes on, halting only when it disputes
 *   what the plan decided or asks to stop, ntv-autopilot stages/plan.md § Run): answer it now in
 *   one line, and again where communication-style.md § Format
 *   puts the answer: the turn's last text, after the last tool call. A chat client may fold the line written now, before more
 *   tool calls, out of sight, so that line alone reads as ignored.
 * - Anything else (an instruction, a notice): the first tool call after it gets the message back so
 *   it is acted on and acknowledged.
 * Fails open whenever the transcript cannot be read.
 */
const fs = require('fs');
const { isQuestion, promptText } = require('./lib/user-intent.cjs');
const { approvedPlan } = require('./lib/approved-plan.cjs');

const TAIL_BYTES = 512 * 1024;

function tailLines(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // first line may be cut
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}

const blocks = (rec) => (rec.type === 'assistant' && rec.message?.content) || [];
const hasText = (rec) => blocks(rec).some((b) => b.type === 'text' && b.text.trim());
const hasToolUse = (rec) => blocks(rec).some((b) => b.type === 'tool_use');

const isTurnStart = (rec) => promptText(rec) !== null;

// The latest mid-turn human message with no reply text yet, as { prompt, calls }, or null.
// `calls` counts tool_use records after it; the call being checked is already one of them.
function pendingMessage(lines) {
  let calls = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    let rec;
    try { rec = JSON.parse(lines[i]); } catch { continue; }
    if (hasText(rec) || isTurnStart(rec)) return null;
    if (hasToolUse(rec)) calls++;
    const a = rec.type === 'attachment' && rec.attachment;
    if (a && a.type === 'queued_command' && a.origin?.kind === 'human') {
      return { prompt: String(a.prompt || ''), calls };
    }
  }
  return null;
}

let raw = '';
process.stdin.on('data', (c) => (raw += c));

process.stdin.on('end', () => {
  try {
    const { transcript_path: transcript, agent_id: agentId, session_id: sessionId, cwd } = JSON.parse(raw);
    if (!transcript || agentId) process.exit(0);
    const notes = [];
    const pending = pendingMessage(tailLines(transcript));
    if (pending && (isQuestion(pending.prompt) || pending.calls <= 1)) {
      const quote = pending.prompt.replace(/\s+/g, ' ').slice(0, 200);
      notes.push(isQuestion(pending.prompt)
        ? `answer-first: the user asked mid-turn ("${quote}") and no reply text followed. ` +
          'Answer it now in one line, and again in the turn\'s last text, after your last tool call ' +
          '(communication-style.md). The first line may be folded out of sight. ' +
          (approvedPlan(sessionId, cwd, transcript)
            ? 'This session runs an approved plan: answer, then go on with it; halt after the step under way only if ' +
              'the message disputes what the plan decided or asks to stop (ntv-autopilot stages/plan.md § Run).'
            : 'A question approves nothing (CLAUDE.md § Scope): answer it first; reads that answer it are free, and a change still waits for an approved plan or the yes to a light step (CLAUDE.md § Mutation gate).')
        : `answer-first: the user wrote mid-turn ("${quote}"). Not a question, so work goes on: ` +
          'follow it if it is an instruction, and acknowledge it in your next text.');
    }
    if (notes.length) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: notes.join(' ') } }));
    }
  } catch (_) { /* fail-open: no transcript, unreadable record */ }
  process.exit(0);
});
