#!/usr/bin/env node
/**
 * rules-budget.cjs - the characters each always-loaded rule file of this harness may hold:
 * core/CLAUDE.md and core/rules/agent-harness/*.md, alone and together. Characters, not lines: a
 * line cap only made sentences denser; an ambiguous rule is reworded, never added to (ntv-kaizen).
 * CI checks the tracked copy (tests/hooks.test.cjs), so an over-budget file never merges. The
 * user's own ~/.claude/rules/mine/*.md hold no budget.
 * The files of the ntv-autopilot lifecycle skill are loaded one stage at a time, so each has its own
 * cap (SKILL_BUDGETS): set at its size when the framework landed, so a sentence added is one replaced.
 *
 *   node tools/rules-budget.cjs [<repo>/core]   prints each file over budget, exits 1 if any
 */
'use strict';
const fs = require('fs');
const path = require('path');

const BUDGETS = {
  'CLAUDE.md': 8615,
  'rules/agent-harness/communication-style.md': 1901,
  'rules/agent-harness/purpose-and-numbers.md': 1715,
};
const NEW_FILE_CHARS = 2000;
const TOTAL_CHARS = 12220;
const RULES_DIR = 'rules/agent-harness';

// "<path> n/budget" for each rule file of `claudeDir` (a checkout's `core/`) over its budget, and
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
  'SKILL.md': 4703,
  'stages/frame.md': 1510,
  'stages/design.md': 1413,
  'stages/plan.md': 12733,
  'stages/build.md': 12730,
  'stages/review.md': 4675,
  'stages/ship.md': 2530,
  'stages/report.md': 1482,
  'modes/unattended.md': 850,
  'lessons.md': 3577,
  'method.md': 5310,
  'templates/plan.md': 2175,
  'templates/spec.md': 2810,
  'templates/review-brief.md': 1100,
  'templates/report.md': 860,
  'adapters/orca.md': 5400,
  'adapters/antigravity.md': 2490,
  'adapters/pstack.md': 3660,
  'adapters/models/gemini-argon.md': 2100,
  'adapters/models/gemini-carbon.md': 1680,
  'adapters/models/gemini-hydrogen.md': 2890,
  'adapters/models/gemini-neon.md': 1770,
  'adapters/models/gpt-luna.md': 1840,
  'adapters/models/gpt-sol.md': 1850,
  'adapters/models/gpt-terra.md': 1900,
  'stages/build-self.md': 3710,
  'templates/plan.html': 6663,
};
const NEW_SKILL_FILE_CHARS = 6000;

// "<path> n/budget" for each .md or .html file of the lifecycle skill (an agent reads both) over its cap; [] when all fit.
function overSkillBudget(claudeDir) {
  const root = path.join(claudeDir, ...SKILL_DIR.split('/'));
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return []; }
    return ents.flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(?:md|html)$/.test(e.name) ? [path.join(d, e.name)] : []));
  };
  return walk(root).map((f) => {
    const rel = path.relative(root, f).split(path.sep).join('/');
    return { rel, n: fs.readFileSync(f, 'utf8').length, budget: SKILL_BUDGETS[rel] ?? NEW_SKILL_FILE_CHARS };
  }).filter((x) => x.n > x.budget).map((x) => `${SKILL_DIR}/${x.rel} ${x.n}/${x.budget}`).sort();
}

module.exports = { overBudget, overSkillBudget, BUDGETS, NEW_FILE_CHARS, TOTAL_CHARS, SKILL_BUDGETS, NEW_SKILL_FILE_CHARS };
if (require.main !== module) return;
const claudeDir = process.argv[2] || path.join(__dirname, '..', 'core');
const over = [...overBudget(claudeDir), ...overSkillBudget(claudeDir)];
if (over.length) { process.stdout.write(`over budget: ${over.join(', ')}\n`); process.exit(1); }
