#!/usr/bin/env node
'use strict';
/**
 * push-base-reminder.cjs - PreToolUse(Bash): a `git push` of a branch that does not contain its remote's
 * base (`<remote>/HEAD`, else `<remote>/main`, as of the last fetch) is held once (lib/block-once.cjs):
 * every push to a branch about to merge runs CI, so a branch merged with its base only at the gate pays
 * CI twice (ntv-autopilot stages/ship.md: fetch, merge the base, test, then push). The same push sent again passes: a
 * push is undone by another, so this only reminds. A tag push passes. Pushes are read with push-after-pr-guard's parser
 * (`git -C`, `cd`, `bash -c`); a push of the base itself, a delete, or a repo git cannot read passes.
 * Fails open on any error.
 */
const { execFileSync } = require('child_process');
const { findPushes, branchesOf } = require('./push-after-pr-guard.cjs');

const git = (args, dir) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim();

function baseOf(remote, dir) {
  try { return git(['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`], dir); } catch { /* not set */ }
  try { git(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/main`], dir); return `${remote}/main`; } catch { return ''; }
}

// "<branch> (<base>)" for the first push whose source lacks its base, or ''.
function behindBase(command, cwd) {
  for (const p of findPushes(command, cwd)) {
    if (!p.dir) continue;
    const remote = p.remote && !/[/:]/.test(p.remote) ? p.remote : 'origin';
    const base = baseOf(remote, p.dir);
    if (!base) continue;
    const baseBranch = base.slice(remote.length + 1);
    const branches = branchesOf(p);
    const sources = p.refspecs.length ? p.refspecs.map((r) => r.replace(/^\+/, '').split(':')[0] || 'HEAD') : ['HEAD'];
    for (let i = 0; i < branches.length; i++) {
      if (branches[i] === baseBranch || /^refs\/tags\//.test(p.refspecs[i] || '')) continue;
      // A tag pushed by name (`git push origin v1`) has nothing to merge.
      try { git(['show-ref', '--verify', '--quiet', `refs/tags/${branches[i]}`], p.dir); continue; } catch { /* not a tag */ }
      try {
        git(['merge-base', '--is-ancestor', base, sources[i] || 'HEAD'], p.dir);
      } catch (e) {
        if (e.status === 1) return `${branches[i]} (${base})`;
      }
    }
  }
  return '';
}

const note = (hit) =>
  `push-base-reminder: ${hit.replace(/ \(/, ' lacks its base (').replace(/\)$/, ', as of your last fetch)')}. Every push to a branch about to merge runs CI: ` +
  '`git fetch`, merge the base, run the tests, then push, so CI runs once on what merges (ntv-autopilot stages/ship.md). A push that ' +
  'must go now (a draft, an early CI read): send it again.';

module.exports = { behindBase };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(raw);
    if (data.tool_name !== 'Bash') process.exit(0);
    const command = String((data.tool_input || {}).command || '');
    if (!/\bpush\b/.test(command)) process.exit(0);
    const hit = behindBase(command, data.cwd || process.cwd());
    if (hit) {
      const { firstTime, again } = require('./lib/block-once.cjs');
      if (firstTime(data.session_id, 'push-base-reminder', command)) {
        process.stderr.write(`${note(hit)}${again(data.session_id)}\n`);
        process.exit(2);
      }
    }
  } catch (_) { /* fail open */ }
  process.exit(0);
});
