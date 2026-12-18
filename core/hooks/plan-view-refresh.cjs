#!/usr/bin/env node
'use strict';
/**
 * plan-view-refresh.cjs - PostToolUse(Edit|Write|MultiEdit|Bash): after a plan is written, the Orca browser tab
 * showing it is brought up to date, by the tab's page id, so the page the user reads beside the chat is never
 * older than the plan, approval included:
 * - the plan (~/.claude/plans/<slug>/*.html) is its own page: its kit copy beside it (`.plan-kit/`,
 *   lib/plan-file.cjs ensureKit) is brought equal to core/scripts/plan-kit, then the tab showing that very file
 *   is reloaded, nothing is built (the page keeps the part open, the scroll and the answers itself: plan.js);
 * No tab showing the plan: nothing to do (the agent opens one at the gate). No Orca, a failed call or anything
 * else: stays silent and never blocks the write.
 * A plan write also prunes the plan folders, at most once a day (a mark file holds the day): in each
 * ~/.claude/plans/<slug>/, an entry nothing in which changed for PRUNE_DAYS is deleted, whatever its status (a plan
 * holds its session's approval only, so an old one guards nothing); a plan's `<name>.files/` goes with its plan,
 * `.plan-kit/` stays, a folder left with nothing else goes. Files directly in ~/.claude/plans are never touched.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { isPlanName, ensureKit } = require('./lib/plan-file.cjs');

const PLANS_DIR = path.join(os.homedir(), '.claude', 'plans');
const ORCA = process.env.PLAN_VIEW_ORCA || 'orca';
// The hook's own time, under the 30 s settings timeout: each call gets what is left, at most 5 s.
const BUDGET_MS = 20000;
const CALL_MS = 5000;
// A shell command that only reads (or renders a page itself) writes no plan: nothing to refresh.
const READS = /^\s*(?:\w+=\S*\s+)*(?:cat|head|tail|grep|rg|wc|ls|less|more|bat|nl|diff|sed\s+-n|stat|file|open)\b/;
const WRITES = /[^>&2]>{1,2}\s*[^&\s]|\btee\b|\bsed\s+-i|\b(?:cp|mv|python3?|perl|ruby)\b|\bnode\s+-e/;
const readOnly = (c) => READS.test(c) && !WRITES.test(` ${c}`);
const PRUNE_DAYS = 30;
const DAY_MS = 24 * 3600 * 1000;
const MARK = '.pruned';

const isPlan = (f) => path.resolve(path.dirname(path.dirname(f))) === path.resolve(PLANS_DIR) && isPlanName(f);

// The plan files a shell command names (`~/.claude/plans/…/x.html`, `$HOME/…`, absolute), existing ones only;
// none for a command that only reads.
function planPathsIn(command) {
  const out = new Set();
  if (readOnly(String(command || ''))) return [];
  for (const m of String(command || '').matchAll(/(?:~|\$HOME|\$\{HOME\}|[A-Za-z]:)?[^\s'"`;|&<>]*[\\/]\.claude[\\/]plans[\\/][^\s'"`;|&<>]+?\.html(?![\w.])/gi)) {
    // `P=~/.claude/plans/…` assigns the path to a variable: the path starts after `P=`.
    const p = m[0].replace(/^\w+=/, '').replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/])/, os.homedir());
    if (isPlan(p) && fs.existsSync(p)) out.add(path.resolve(p));
  }
  return [...out];
}

const localPath = (u) => decodeURIComponent(new URL(u).pathname).replace(/^\/([A-Za-z]:)/, '$1');

const started = Date.now();
// Each call gets what is left of the budget (5 s at most); none left: throws, and the hook stops.
function run(cmd, args) {
  const left = Math.min(CALL_MS, BUDGET_MS - (Date.now() - started));
  if (left < 500) throw new Error('out of time');
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: left, stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' });
}

// The open tabs showing this HTML plan itself: a `file:` URL whose path is the plan's (any query or hash).
function htmlTabsFor(tabs, file) {
  const want = path.resolve(file);
  return (tabs || []).filter((t) => {
    try {
      const u = new URL(t.url);
      return u.protocol === 'file:' && path.resolve(localPath(t.url)) === want;
    } catch { return false; }
  });
}

// Reload each tab showing the plan, only if the tab still shows it (`--expect-url`).
function refresh(file) {
  const list = JSON.parse(run(ORCA, ['tab', 'list', '--worktree', 'all', '--json']));
  const tabs = htmlTabsFor(((list || {}).result || {}).tabs, file);
  for (const t of tabs) {
    try {
      const where = t.worktreeId ? ['--worktree', `id:${t.worktreeId}`] : [];
      run(ORCA, ['reload', ...where, '--page', t.browserPageId, '--expect-url', t.url]);
    } catch (e) {
      if (e && e.message === 'out of time') throw e;
      /* this tab failed: the next one still gets reloaded */
    }
  }
  return tabs.length;
}

// The newest change under `p`: its own mtime, or for a folder the newest of everything in it.
function newest(p) {
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  let t = st.mtimeMs;
  for (const e of fs.readdirSync(p)) { try { t = Math.max(t, newest(path.join(p, e))); } catch { /* gone meanwhile */ } }
  return t;
}
const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

// Deletes what nothing changed in for PRUNE_DAYS under each slug folder of `root`; once a day by the mark file.
// Returns the paths deleted.
function prune(root = PLANS_DIR, now = Date.now()) {
  const mark = path.join(root, MARK);
  try { if (fs.readFileSync(mark, 'utf8').trim() === localDay(now)) return []; } catch { /* no mark yet */ }
  const gone = [];
  const cutoff = now - PRUNE_DAYS * DAY_MS;
  let slugs = [];
  try { slugs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')); } catch { return gone; }
  for (const slug of slugs) {
    const dir = path.join(root, slug.name);
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch { continue; }
    // Every age is read before anything goes, so the order of the listing never changes what stays.
    const live = new Set(entries.filter((name) => { try { return newest(path.join(dir, name)) >= cutoff; } catch { return true; } }));
    let removed = 0;
    for (const name of entries) {
      if (name === '.plan-kit' || live.has(name)) continue;
      // A plan's files folder lives while its plan does; with the plan gone, it goes by its own age.
      const own = name.endsWith('.files') ? `${name.slice(0, -'.files'.length)}.html` : null;
      if (own && live.has(own)) continue;
      try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); gone.push(path.join(dir, name)); removed++; } catch { /* left for the next day */ }
    }
    // A folder this pass emptied goes; one found empty (just made by another session) stays.
    try { if (removed && fs.readdirSync(dir).every((n) => n === '.plan-kit')) { fs.rmSync(dir, { recursive: true, force: true }); gone.push(dir); } } catch { /* stays */ }
  }
  try { fs.writeFileSync(mark, `${localDay(now)}\n`); } catch { /* tried again on the next write */ }
  return gone;
}

module.exports = { planPathsIn, htmlTabsFor, isPlan, prune, PRUNE_DAYS };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      const { tool_name: tool, tool_input: input = {} } = JSON.parse(raw || '{}');
      const files = tool === 'Bash' ? planPathsIn(input.command)
        : ['Edit', 'Write', 'MultiEdit'].includes(tool) && input.file_path && isPlan(path.resolve(input.file_path.replace(/^~(?=[\\/])/, os.homedir())))
          ? [path.resolve(input.file_path.replace(/^~(?=[\\/])/, os.homedir()))] : [];
      for (const f of files) {
        // The kit first, with no Orca: a tab opened later finds it too.
        try { ensureKit(f); } catch (_) { /* the page still reads, unstyled */ }
        try { refresh(f); } catch (_) { /* the page stays as it was */ }
      }
      if (files.length) prune();
    } catch (_) { /* fail open: the write is never blocked */ }
    process.exit(0);
  });
}
