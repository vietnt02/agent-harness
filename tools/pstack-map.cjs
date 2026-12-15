#!/usr/bin/env node
/**
 * pstack-map.cjs - keeps core/skills/ntv-autopilot/method.md in step with the pstack plugin: lists
 * every playbook or skill the plugin has and method.md does not (a pstack update added it), and every
 * row method.md has that the plugin lacks (removed or renamed), and installed files other than the
 * ones method.md pins a digest of. Run in each Claude Code config after installing or updating
 * (ntv-autopilot adapters/pstack.md).
 *
 *   node tools/pstack-map.cjs [<plugin root>]   default: the install of this config; exit 1 on drift
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const METHOD = path.join(__dirname, '..', 'core', 'skills', 'ntv-autopilot', 'method.md');

// The names method.md has a row for: every backticked name in the first cell of a table row (a row may
// group several: `a`, `b`).
function mapNames(text) {
  const names = [];
  for (const m of String(text).matchAll(/^\|([^|\n]*)\|/gm)) for (const n of m[1].matchAll(/`([a-z0-9-]+)`/g)) names.push(n[1]);
  return new Set(names);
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

// What the OS or Claude Code adds inside an install, not pstack's: Claude Code's markers (`.in_use/<pid>`
// while a session runs, `.orphaned_at`, `.gcs-sha`, …) and the OS's files all start with a dot, and
// pstack's only dot entry is `.claude-plugin`.
const notPstack = (name) => (name.startsWith('.') && name !== '.claude-plugin') || name === 'Thumbs.db' || name === 'desktop.ini';

// A digest of every file of the plugin (skills, playbooks, their scripts, docs/harness/claude-code.md,
// agents, manifests), by path, CRLF read as LF so a Windows checkout matches a macOS one. pstack does
// not bump its version on every change, so the version is no key for "what method.md was reviewed against".
function contentDigest(root) {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (notPstack(e.name)) continue;
      if (e.isDirectory()) walk(p);
      else files.push(path.relative(root, p).split(path.sep).join('/'));
    }
  };
  walk(root);
  const h = crypto.createHash('sha256');
  for (const f of files.sort()) h.update(`${f}\0${fs.readFileSync(path.join(root, f), 'latin1').replace(/\r\n/g, '\n')}\0`, 'latin1');
  return h.digest('hex').slice(0, 12);
}

// The installed plugin against the digest method.md pins (`content \`<12 hex>\``); null when they match.
function contentGap(root, methodText = fs.readFileSync(METHOD, 'utf8')) {
  const pin = (String(methodText).match(/content `([0-9a-f]{12})`/) || [])[1];
  const have = contentDigest(root);
  if (have === pin) return null;
  return `installed pstack text ${have} (${path.basename(root)}), method.md pins ${pin || 'none'}: see adapters/pstack.md, Cập nhật`;
}

module.exports = { mapNames, pluginNames, drift, contentDigest, contentGap };
if (require.main === module) {
  // Only the config this shell runs (CLAUDE_CONFIG_DIR, else ~/.claude): no fallback to another config's install.
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const root = process.argv[2] || require('../core/scripts/pstack-path.cjs').pstackRoot([home]);
  if (!root) { process.stderr.write(`pstack-map: no pstack@cursor-plugins in ${home} (pass a root, or install it there)\n`); process.exit(1); }
  const { unmapped, gone } = drift(root);
  const gap = contentGap(root);
  if (gap) process.stdout.write(`${gap}\n`);
  if (unmapped.length) process.stdout.write(`in pstack, no row in method.md: ${unmapped.join(', ')}\n`);
  if (gone.length) process.stdout.write(`row in method.md, not in pstack: ${gone.join(', ')}\n`);
  process.exit(gap || unmapped.length || gone.length ? 1 : 0);
}
