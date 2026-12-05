#!/usr/bin/env node
/**
 * artifact-lint.cjs - the CLI of claude/hooks/lib/artifact-lint.cjs: checks a plan or a worker spec for
 * the headings and labelled fields of the ntv-autopilot templates. The hooks run the same checks on a
 * plan write (rules-budget) and on a worker start (dispatch-split-guard).
 *
 *   node tools/artifact-lint.cjs plan <file>   prints what the plan lacks; exit 1 if anything
 *   node tools/artifact-lint.cjs spec <file>   the same for a worker spec
 */
'use strict';
const fs = require('fs');
const { lintPlan, lintSpec } = require('../claude/hooks/lib/artifact-lint.cjs');

const [kind, file] = process.argv.slice(2);
if (!['plan', 'spec'].includes(kind) || !file) {
  process.stderr.write('usage: node tools/artifact-lint.cjs plan|spec <file>\n');
  process.exit(2);
}
const text = fs.readFileSync(file, 'utf8');
const missing = kind === 'plan' ? lintPlan(text) : lintSpec(text);
if (missing.length) { process.stdout.write(`${file} lacks: ${missing.join(', ')}\n`); process.exit(1); }
