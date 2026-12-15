#!/usr/bin/env node
'use strict';
/**
 * merge-test-strategy.cjs - PreToolUse(Bash): before `gh pr merge` or `glab mr merge`, when the
 * session has an approved plan with a non-empty `## Test strategy` section, block once per merge in
 * the session (lib/block-once.cjs `firstTimeFor`, keyed by the tool, repo and PR/MR it merges) to remind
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

// Options whose value is the next word, never the PR operand, per tool (`-m` is `--merge` for gh,
// `--message` for glab; read from each `--help`).
const MERGE_VALUE = {
  gh: new Set(['-R', '--repo', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit']),
  glab: new Set(['-R', '--repo', '-m', '--message', '--squash-message', '--sha']),
};

// What a merge is about: its tool, repo (`-R`/`--repo`, else the directory) and PR/MR (number, URL or
// branch; none: the current branch). Flags such as `--squash` or `--delete-branch` do not change it.
function mergeTarget(words, cwd) {
  let repo = '';
  let target = '';
  const args = words.slice(words.indexOf('merge') + 1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = /^(--repo)=(.*)$/.exec(a);
    if (eq) { repo = eq[2]; continue; }
    if ((MERGE_VALUE[words[0]] || MERGE_VALUE.gh).has(a)) { if (a === '-R' || a === '--repo') repo = args[i + 1] || ''; i++; continue; }
    if (!a.startsWith('-') && !target) target = a;
  }
  return `${words[0]}\0${repo || cwd || ''}\0${target || '(current branch)'}`;
}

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

module.exports = { hasMerge, mergeWords, mergeTarget, testStrategyLines };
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
  // Said once per PR/MR: splitting the merge out of a longer command, as tier-c-guard asks, changing the
  // reads around it or its own flags is the same merge.
  if (firstTimeFor(data.session_id, 'merge-test-strategy', mergeTarget(merge, data.cwd))) {
    const shown = lines.slice(0, MAX_LINES);
    process.stderr.write(`${HEADER}\n${shown.join('\n')}${againFor(data.session_id, `\`${merge.join(' ')}\``)}\n`);
    process.exit(2);
  }
} catch (_) { /* fail open */ }
process.exit(0);
