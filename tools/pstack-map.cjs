#!/usr/bin/env node
/**
 * pstack-map.cjs - keeps claude/skills/ntv-autopilot/method.md in step with the pstack plugin: lists
 * every playbook or skill the plugin has and method.md does not (a pstack update added it), and every
 * row method.md has that the plugin lacks (removed or renamed). Run after `claude plugin update`; a
 * kaizen session gives each new file its row and status.
 *
 *   node tools/pstack-map.cjs [<plugin root>]   default: claude/scripts/pstack-path.cjs; exit 1 on drift
 */
'use strict';
const fs = require('fs');
const path = require('path');

const METHOD = path.join(__dirname, '..', 'claude', 'skills', 'ntv-autopilot', 'method.md');

// The names method.md has a row for: the backticked first cell of each table row.
function mapNames(text) {
  return new Set([...String(text).matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]));
}

// The playbooks and skills a plugin root holds.
function pluginNames(root) {
  const skills = fs.readdirSync(path.join(root, 'skills')).filter((d) => fs.existsSync(path.join(root, 'skills', d, 'SKILL.md')));
  let playbooks = [];
  try { playbooks = fs.readdirSync(path.join(root, 'skills', 'poteto-mode', 'playbooks')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)); } catch (_) { /* none */ }
  return new Set([...skills, ...playbooks]);
}

function drift(root, methodText = fs.readFileSync(METHOD, 'utf8')) {
  const have = mapNames(methodText);
  const plugin = pluginNames(root);
  return {
    unmapped: [...plugin].filter((n) => !have.has(n)).sort(),
    gone: [...have].filter((n) => !plugin.has(n)).sort(),
  };
}

module.exports = { mapNames, pluginNames, drift };
if (require.main === module) {
  const root = process.argv[2] || require('../claude/scripts/pstack-path.cjs').pstackRoot();
  if (!root) { process.stderr.write('pstack-map: no plugin root (pass one, or install pstack@cursor-plugins)\n'); process.exit(1); }
  const { unmapped, gone } = drift(root);
  if (unmapped.length) process.stdout.write(`in pstack, no row in method.md: ${unmapped.join(', ')}\n`);
  if (gone.length) process.stdout.write(`row in method.md, not in pstack: ${gone.join(', ')}\n`);
  process.exit(unmapped.length || gone.length ? 1 : 0);
}
