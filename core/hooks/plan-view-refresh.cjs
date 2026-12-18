#!/usr/bin/env node
'use strict';
/**
 * plan-view-refresh.cjs - PostToolUse(Edit|Write|MultiEdit|Bash): after a plan is written, the Orca browser tab
 * showing it is brought up to date, by the tab's page id, so the page the user reads beside the chat is never
 * older than the plan, approval included:
 * - an HTML plan (~/.claude/plans/<slug>/*.html) is its own page: its kit copy beside it (`.plan-kit/`,
 *   lib/plan-file.cjs ensureKit) is brought equal to core/scripts/plan-kit, then the tab showing that very file
 *   is reloaded, nothing is built (the page keeps the part open, the scroll and the answers itself: plan.js);
 * - a markdown plan (*.md, the older form): its page is rebuilt (core/scripts/view.cjs) and loaded into the tab
 *   showing that plan's page.
 * No tab showing the plan: nothing to do (the agent opens one at the gate). No Orca, a failed call or anything
 * else: stays silent and never blocks the write.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { isPlanName, isHtml, ensureKit } = require('./lib/plan-file.cjs');

const PLANS_DIR = path.join(os.homedir(), '.claude', 'plans');
const VIEW = path.join(__dirname, '..', 'scripts', 'view.cjs');
const ORCA = process.env.PLAN_VIEW_ORCA || 'orca';
// The hook's own time, under the 30 s settings timeout: each call gets what is left, at most 5 s.
const BUDGET_MS = 20000;
const CALL_MS = 5000;
// A shell command that only reads (or renders a page itself) writes no plan: nothing to refresh.
const READS = /^\s*(?:\w+=\S*\s+)*(?:cat|head|tail|grep|rg|wc|ls|less|more|bat|nl|diff|sed\s+-n|stat|file|open)\b|view\.cjs\s+plan\b/;
const WRITES = /[^>&2]>{1,2}\s*[^&\s]|\btee\b|\bsed\s+-i|\b(?:cp|mv|python3?|perl|ruby)\b|\bnode\s+-e/;
const readOnly = (c) => READS.test(c) && !WRITES.test(` ${c}`);

const isPlan = (f) => path.resolve(path.dirname(path.dirname(f))) === path.resolve(PLANS_DIR) && isPlanName(f);

// The plan files a shell command names (`~/.claude/plans/…/x.md`, `$HOME/…`, absolute), existing ones only;
// none for a command that only reads.
function planPathsIn(command) {
  const out = new Set();
  if (readOnly(String(command || ''))) return [];
  for (const m of String(command || '').matchAll(/(?:~|\$HOME|\$\{HOME\}|[A-Za-z]:)?[^\s'"`;|&<>]*[\\/]\.claude[\\/]plans[\\/][^\s'"`;|&<>]+?\.(?:md|html)(?![\w.])/g)) {
    // `P=~/.claude/plans/…` assigns the path to a variable: the path starts after `P=`.
    const p = m[0].replace(/^\w+=/, '').replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/])/, os.homedir());
    if (isPlan(p) && fs.existsSync(p)) out.add(path.resolve(p));
  }
  return [...out];
}

const localPath = (u) => decodeURIComponent(new URL(u).pathname).replace(/^\/([A-Za-z]:)/, '$1');

// The open tabs showing a page of this plan: a local file (`file:` only, never a web page of the same name)
// named `plan-<basename>-<hash4>.html` whose `plan-source` meta names this very plan (two plans may share a
// basename in different folders).
function tabsFor(tabs, file) {
  const base = path.basename(file, '.md');
  const re = new RegExp(`/plan-${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9a-f]{4}\\.html$`);
  return (tabs || []).filter((t) => {
    try {
      const u = new URL(t.url);
      if (u.protocol !== 'file:' || !re.test(decodeURIComponent(u.pathname))) return false;
      let head = '';
      try { head = fs.readFileSync(localPath(t.url), 'utf8').slice(0, 2000); } catch { /* page gone: its name decides */ }
      const m = head.match(/<meta name="plan-source" content="([^"]*)">/);
      return !m || m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>') === path.resolve(file);
    } catch { return false; }
  });
}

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

// An HTML plan: reload each tab showing it, only if the tab still shows it (`--expect-url`).
// A markdown plan: rebuild into the folder the tab already reads from, then load the new page into that tab,
// only if the tab still shows the page it showed when listed (the user may have moved it meanwhile).
function refresh(file) {
  const list = JSON.parse(run(ORCA, ['tab', 'list', '--worktree', 'all', '--json']));
  const all = ((list || {}).result || {}).tabs;
  if (isHtml(file)) {
    const tabs = htmlTabsFor(all, file);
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
  const tabs = tabsFor(all, file);
  for (const t of tabs) {
    try {
      const page = run(process.execPath, [VIEW, 'plan', file, '--out-dir', path.dirname(localPath(t.url))]).split(/\r?\n/)[1];
      if (!page || page === t.url) continue;
      const where = t.worktreeId ? ['--worktree', `id:${t.worktreeId}`] : [];
      run(ORCA, ['goto', ...where, '--page', t.browserPageId, '--expect-url', t.url, '--url', page]);
    } catch (e) {
      if (e && e.message === 'out of time') throw e;
      /* this tab failed: the next one still gets its page */
    }
  }
  return tabs.length;
}

module.exports = { planPathsIn, tabsFor, htmlTabsFor, isPlan };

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
        if (isHtml(f)) { try { ensureKit(f); } catch (_) { /* the page still reads, unstyled */ } }
        refresh(f);
      }
    } catch (_) { /* fail open: the page stays as it was */ }
    process.exit(0);
  });
}
