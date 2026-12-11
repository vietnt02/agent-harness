#!/usr/bin/env node
/**
 * ask-format-guard.cjs - PreToolUse(AskUserQuestion). A turn ends in text and the user approves in words;
 * an ask box only picks between options shown in an earlier turn (communication-style.md § Format).
 * - Held once: a question longer than one line of its own text (two or more sentences, or a line break:
 *   a list, a draft). Orca shows at most 4 lines of a question (2 in a short pane). A sentence ends at
 *   `.`, `?`, `!` or `;` before a space or the end; a colon does not count, so a label stays one point.
 *   Quoted text on the question's one line and a roman-numeral label are no sentence of the ask, nor is a
 *   ';' inside a parenthesised aside with no sentence of its own.
 * - Held once: an ask naming a plan file: a plan's final gate is the turn's closing text, approved in the
 *   user's words (ntv-autopilot stages/plan.md step 5).
 * - Reminded once a session, never held: the first ask that passes.
 * Said once per question text (lib/block-once.cjs): the same ask sent again passes. Fails open on any error.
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
  'at most 4 lines of it (2 in a short chat pane). Keep the question to one line that names what it decides; ' +
  'the context, the list and any draft go in the text of your reply (communication-style.md § Format).';

const PLAN_GATE =
  'ask-format-guard: this ask names a plan file. A plan\'s final gate is the closing text of the turn (the plan\'s ' +
  'path, actions, tier C steps, prerequisites, defaults, what is not done), and the user runs it in words ' +
  '(ntv-autopilot stages/plan.md step 5): end the turn with that text instead of this ask.';

const REMINDER =
  'ask-format-guard: an ask box only picks between options already shown in an earlier turn; a topic\'s first turn, a ' +
  'plan\'s gate, a draft to send and a command the user must copy end the turn as text (communication-style.md § Format).';

// Read on the JSON text of the input, where a Windows `\` is written `\\`.
const PLAN_PATH = /[\\/]+\.claude[\\/]+plans[\\/]+[^\s"'`]+?\.md|\b\d{6}-[\w-]+\.md\b/;

module.exports = { runOnQuestions, PLAN_PATH };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw);
    if (input.tool_name !== 'AskUserQuestion') process.exit(0);
    const { firstTime } = require('./lib/block-once.cjs');
    const once = input.session_id ? ' Said once: the same ask sent again passes.' : '';
    const runOn = runOnQuestions(input.tool_input);
    if (runOn.length && firstTime(input.session_id, 'ask-format-guard', runOn.join('\n'))) {
      process.stderr.write(`${NOTE}${once}\n`);
      process.exit(2);
    }
    const all = JSON.stringify(input.tool_input || {});
    if (PLAN_PATH.test(all) && firstTime(input.session_id, 'ask-format-guard-plan', all)) {
      process.stderr.write(`${PLAN_GATE}${once}\n`);
      process.exit(2);
    }
    if (firstTime(input.session_id, 'ask-format-guard-reminder', 'once')) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: REMINDER } }));
    }
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
