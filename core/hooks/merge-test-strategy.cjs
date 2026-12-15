#!/usr/bin/env node
'use strict';
/**
 * merge-test-strategy.cjs - PreToolUse(Bash): before `gh pr merge` or `glab mr merge`, when the
 * session has an approved plan with a non-empty `## Test strategy` section, block once per merge in
 * the session (lib/block-once.cjs `firstTimeFor`, keyed by the merge command's own words) to remind
 * the agent to match each line with observed evidence or mark it CHƯA kiểm in the merge question.
 * Fails open on any error.
 */
const fs = require('fs');
const { approvedPlans } = require('./lib/approved-plan.cjs');
const { firstTimeFor, againFor } = require('./lib/block-once.cjs');
const { commands, program, innerScript } = require('./lib/shell-words.cjs');
const { isMergeCommand } = require('./tier-c-guard.cjs');

const MAX_LINES = 15;
const HEADER = 'merge-test-strategy: plan đã duyệt của phiên ghi Test strategy dưới đây. ' +
  'Trước khi merge, đối chiếu từng dòng với bằng chứng đã có (output, link); ' +
  'dòng chưa có bằng chứng thì chạy kiểm, hoặc nêu nó là CHƯA kiểm trong câu hỏi merge gửi user.';

// The words of the first merge command in `raw` (`gh pr merge 49 -R o/r --merge`), or null: what the
// reminder is about, whatever else the command does around it.
function mergeWords(raw) {
  for (const words of commands(raw)) {
    const w = program(words);
    if (isMergeCommand(w)) return w;
    const inner = innerScript(w);
    const found = inner !== null && mergeWords(inner);
    if (found) return found;
  }
  return null;
}
const hasMerge = (raw) => mergeWords(raw) !== null;

function testStrategyLines(plans) {
  const out = [];
  for (const text of plans) {
    const body = String(text || '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
    const lines = body.split('\n');
    const start = lines.findIndex((l) => /^##[ \t]+Test strategy[ \t]*$/.test(l));
    if (start < 0) continue;
    const end = lines.findIndex((l, i) => i > start && /^##[ \t]+/.test(l));
    for (const l of lines.slice(start + 1, end < 0 ? lines.length : end)) {
      if (l.trim()) out.push(l);
    }
  }
  return out;
}

module.exports = { hasMerge, mergeWords, testStrategyLines };
if (require.main !== module) return;

try {
  const data = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  if (data.tool_name !== 'Bash') process.exit(0);
  const command = String((data.tool_input || {}).command || '');
  const merge = mergeWords(command);
  if (!merge) process.exit(0);
  const plans = approvedPlans(data.session_id, data.cwd, data.transcript_path);
  const lines = testStrategyLines(plans);
  if (!lines.length) process.exit(0);
  // Said once per merge (its own words, in its repo): splitting it out of a longer command, as
  // tier-c-guard asks, or changing the reads around it is the same merge.
  if (firstTimeFor(data.session_id, 'merge-test-strategy', `${data.cwd || ''}\0${merge.join(' ')}`)) {
    const shown = lines.slice(0, MAX_LINES);
    process.stderr.write(`${HEADER}\n${shown.join('\n')}${againFor(data.session_id, `\`${merge.join(' ')}\``)}\n`);
    process.exit(2);
  }
} catch (_) { /* fail open */ }
process.exit(0);
