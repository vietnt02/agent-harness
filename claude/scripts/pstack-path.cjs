#!/usr/bin/env node
/**
 * pstack-path.cjs - prints the install folder of the pstack plugin (`pstack@cursor-plugins`), the
 * root the paths in ntv-autopilot method.md are relative to. Claude Code installs a plugin under
 * <config>/plugins/cache/<marketplace>/<plugin>/<version>/ and records it in
 * <config>/plugins/installed_plugins.json; the version folder changes on every update, so skills
 * name paths inside the plugin and this script finds the root. Exits 1 when no install is found.
 *
 *   node ~/.claude/scripts/pstack-path.cjs   → /…/plugins/cache/cursor-plugins/pstack/<version>
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// The first `installPath` under a key or object naming pstack@cursor-plugins in installed_plugins.json.
function fromRecord(json) {
  const stack = [['', json]];
  while (stack.length) {
    const [key, v] = stack.pop();
    if (!v || typeof v !== 'object') continue;
    if (typeof v.installPath === 'string' && /pstack@cursor-plugins|cursor-plugins[\\/]pstack/.test(`${key} ${v.installPath}`)) return v.installPath;
    for (const [k, x] of Object.entries(v)) stack.push([k === String(Number(k)) ? key : k, x]);
  }
  return null;
}

function pstackRoot(homes = [process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude')]) {
  for (const home of homes.filter(Boolean)) {
    try {
      const p = fromRecord(JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'installed_plugins.json'), 'utf8')));
      if (p && fs.existsSync(path.join(p, 'skills'))) return p;
    } catch (_) { /* no record here */ }
    const cache = path.join(home, 'plugins', 'cache', 'cursor-plugins', 'pstack');
    let versions = [];
    try { versions = fs.readdirSync(cache).filter((v) => fs.existsSync(path.join(cache, v, 'skills'))); } catch (_) { /* none */ }
    if (versions.length) {
      versions.sort((a, b) => fs.statSync(path.join(cache, b)).mtimeMs - fs.statSync(path.join(cache, a)).mtimeMs);
      return path.join(cache, versions[0]);
    }
  }
  return null;
}

module.exports = { pstackRoot, fromRecord };
if (require.main === module) {
  const root = pstackRoot();
  if (!root) { process.stderr.write('pstack-path: pstack@cursor-plugins is not installed: claude plugin marketplace add cursor/plugins, then claude plugin install pstack@cursor-plugins (ntv-autopilot adapters/pstack.md)\n'); process.exit(1); }
  process.stdout.write(`${root}\n`);
}
