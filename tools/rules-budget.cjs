#!/usr/bin/env node
/**
 * rules-budget.cjs - the characters each always-loaded rule file of this harness may hold:
 * claude/CLAUDE.md and claude/rules/agent-harness/*.md, alone and together. Characters, not lines: a
 * line cap only made sentences denser; an ambiguous rule is reworded, never added to (ntv-kaizen).
 * CI checks the tracked copy (tests/hooks.test.cjs), so an over-budget file never merges. The
 * user's own ~/.claude/rules/mine/*.md hold no budget.
 * The files of the ntv-autopilot lifecycle skill are loaded one stage at a time, so each has its own
 * cap (SKILL_BUDGETS): set at its size when the framework landed, so a sentence added is one replaced.
 *
 *   node tools/rules-budget.cjs [<repo>/claude]   prints each file over budget, exits 1 if any
 */
'use strict';
const fs = require('fs');
const path = require('path');

const BUDGETS = {
  'CLAUDE.md': 8550,
  'rules/agent-harness/communication-style.md': 1850,
  'rules/agent-harness/session-notes.md': 900,
};
const NEW_FILE_CHARS = 2000;
const TOTAL_CHARS = 11300;
const RULES_DIR = 'rules/agent-harness';

// "<path> n/budget" for each rule file of `claudeDir` (a checkout's `claude/`) over its budget, and
// for the total; [] when all fit. Counted as the model reads them: UTF-8 text, string length.
function overBudget(claudeDir) {
  let rules = [];
  try { rules = fs.readdirSync(path.join(claudeDir, RULES_DIR)).filter((f) => f.endsWith('.md')).sort(); } catch (_) { /* none */ }
  const files = ['CLAUDE.md', ...rules.map((f) => `${RULES_DIR}/${f}`)].map((rel) => {
    let n = 0;
    try { n = fs.readFileSync(path.join(claudeDir, ...rel.split('/')), 'utf8').length; } catch (_) { /* missing */ }
    return { rel, n, budget: BUDGETS[rel] ?? NEW_FILE_CHARS };
  });
  const out = files.filter((x) => x.n > x.budget).map((x) => `${x.rel} ${x.n}/${x.budget}`);
  const total = files.reduce((n, x) => n + x.n, 0);
  if (total > TOTAL_CHARS) out.push(`total ${total}/${TOTAL_CHARS}`);
  return out;
}

const SKILL_DIR = 'skills/ntv-autopilot';
const SKILL_BUDGETS = {
  'SKILL.md': 4000,
  'stages/frame.md': 1800,
  'stages/design.md': 1700,
  'stages/plan.md': 10700,
  'stages/build.md': 22000,
  'stages/review.md': 5900,
  'stages/ship.md': 2300,
  'stages/report.md': 1600,
  'modes/unattended.md': 900,
  'lessons.md': 3800,
  'method.md': 20300,
  'templates/plan.md': 1100,
  'templates/spec.md': 1100,
  'templates/review-brief.md': 1100,
  'templates/report.md': 800,
  'adapters/orca.md': 5400,
  'adapters/antigravity.md': 5700,
  'adapters/pstack.md': 3300,
  'adapters/models/gemini-argon.md': 2200,
  'adapters/models/gemini-carbon.md': 1200,
  'adapters/models/gemini-hydrogen.md': 2000,
  'adapters/models/gemini-neon.md': 1900,
  'adapters/models/gpt-luna.md': 1900,
  'adapters/models/gpt-sol.md': 1900,
  'adapters/models/gpt-terra.md': 1900,
};
const NEW_SKILL_FILE_CHARS = 6000;

// "<path> n/budget" for each .md file of the lifecycle skill over its cap; [] when all fit.
function overSkillBudget(claudeDir) {
  const root = path.join(claudeDir, ...SKILL_DIR.split('/'));
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return []; }
    return ents.flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.md') ? [path.join(d, e.name)] : []));
  };
  return walk(root).map((f) => {
    const rel = path.relative(root, f).split(path.sep).join('/');
    return { rel, n: fs.readFileSync(f, 'utf8').length, budget: SKILL_BUDGETS[rel] ?? NEW_SKILL_FILE_CHARS };
  }).filter((x) => x.n > x.budget).map((x) => `${SKILL_DIR}/${x.rel} ${x.n}/${x.budget}`).sort();
}

module.exports = { overBudget, overSkillBudget, BUDGETS, NEW_FILE_CHARS, TOTAL_CHARS, SKILL_BUDGETS, NEW_SKILL_FILE_CHARS };
if (require.main !== module) return;
const claudeDir = process.argv[2] || path.join(__dirname, '..', 'claude');
const over = [...overBudget(claudeDir), ...overSkillBudget(claudeDir)];
if (over.length) { process.stdout.write(`over budget: ${over.join(', ')}\n`); process.exit(1); }
