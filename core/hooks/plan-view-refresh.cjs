#!/usr/bin/env node
'use strict';
/**
 * plan-view-refresh.cjs - PostToolUse(Edit|Write|MultiEdit|Bash): after a plan (~/.claude/plans/<slug>/*.md)
 * is written, rebuild its page (core/scripts/view.cjs) and load it into the Orca browser tab already showing
 * that plan's page, by the tab's page id, so the page the user reads beside the chat is never older than the
 * plan, approval included. No tab showing the plan: nothing to do (the agent opens one at the gate). No
 * Orca, a failed call or anything else: stays silent and never blocks the write.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PLANS_DIR = path.join(os.homedir(), '.claude', 'plans');
const VIEW = path.join(__dirname, '..', 'scripts', 'view.cjs');
const ORCA = process.env.PLAN_VIEW_ORCA || 'orca';

const isPlan = (f) => path.resolve(path.dirname(path.dirname(f))) === path.resolve(PLANS_DIR) && f.endsWith('.md');

// The plan files a shell command names (`~/.claude/plans/…/x.md`, `$HOME/…`, absolute), existing ones only.
function planPathsIn(command) {
  const out = new Set();
  for (const m of String(command || '').matchAll(/(?:~|\$HOME|\$\{HOME\}|[A-Za-z]:)?[^\s'"`;|&<>]*[\\/]\.claude[\\/]plans[\\/][^\s'"`;|&<>]+?\.md/g)) {
    const p = m[0].replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/])/, os.homedir());
    if (isPlan(p) && fs.existsSync(p)) out.add(path.resolve(p));
  }
  return [...out];
}

// The open tabs showing a page of this plan: view.cjs names them `plan-<basename>-<hash4>.html`.
function tabsFor(tabs, file) {
  const base = path.basename(file, '.md');
  const re = new RegExp(`/plan-${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9a-f]{4}\\.html$`);
  return (tabs || []).filter((t) => {
    try { return t.url && re.test(decodeURIComponent(new URL(t.url).pathname)); } catch { return false; }
  });
}

const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' });

// Rebuild into the folder the tab already reads from, then load the new page into that tab.
function refresh(file) {
  const list = JSON.parse(run(ORCA, ['tab', 'list', '--worktree', 'all', '--json']));
  const tabs = tabsFor(((list || {}).result || {}).tabs, file);
  for (const t of tabs) {
    const dir = path.dirname(decodeURIComponent(new URL(t.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));
    const page = run(process.execPath, [VIEW, 'plan', file, '--out-dir', dir]).split(/\r?\n/)[1];
    if (!page || page === t.url) continue;
    const where = t.worktreeId ? ['--worktree', `id:${t.worktreeId}`] : [];
    run(ORCA, ['goto', ...where, '--page', t.browserPageId, '--url', page]);
  }
  return tabs.length;
}

module.exports = { planPathsIn, tabsFor, isPlan };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      const { tool_name: tool, tool_input: input = {} } = JSON.parse(raw || '{}');
      const files = tool === 'Bash' ? planPathsIn(input.command)
        : ['Edit', 'Write', 'MultiEdit'].includes(tool) && input.file_path && isPlan(path.resolve(input.file_path.replace(/^~(?=[\\/])/, os.homedir())))
          ? [path.resolve(input.file_path.replace(/^~(?=[\\/])/, os.homedir()))] : [];
      for (const f of files) refresh(f);
    } catch (_) { /* fail open: the page stays as it was */ }
    process.exit(0);
  });
}
