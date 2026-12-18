#!/usr/bin/env node
'use strict';
/**
 * Mục đích: Đồng bộ `.plan-kit/` cạnh file plan HTML vừa ghi và tải lại tab Orca đang mở đúng file đó; không xoá plan cũ.
 * Giả định: Plan nằm ở `~/.claude/plans/<slug>/*.html`; trình duyệt Orca chỉ tải asset trong cùng thư mục (không qua symlink).
 * Gỡ khi: Orca tự theo dõi thay đổi file HTML trên đĩa và tải lại tab plan, hoặc bỏ cơ chế `.plan-kit/`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { isPlanName, ensureKit, shellWrites } = require('./lib/plan-file.cjs');
const { samePath } = require('./lib/platform.cjs');

const PLANS_DIR = path.join(os.homedir(), '.claude', 'plans');
const ORCA = process.env.PLAN_VIEW_ORCA || 'orca';
const BUDGET_MS = 20000;
const CALL_MS = 5000;
const READS = /^\s*(?:\w+=\S*\s+)*(?:cat|head|tail|grep|rg|wc|ls|less|more|bat|nl|diff|sed\s+-n|stat|file|open)\b/;
const readOnly = (c) => READS.test(c) && !shellWrites(c);

function isPlan(f, plansDir = PLANS_DIR, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return samePath(p.dirname(p.dirname(f)), plansDir, platform) && isPlanName(f);
}

function planPathsIn(command) {
  const out = new Set();
  if (readOnly(String(command || ''))) return [];
  for (const m of String(command || '').matchAll(/(?:~|\$HOME|\$\{HOME\}|[A-Za-z]:)?[^\s'"`;|&<>]*[\\/]\.claude[\\/]plans[\\/][^\s'"`;|&<>]+?\.html(?![\w.])/gi)) {
    const p = m[0].replace(/^\w+=/, '').replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/])/, os.homedir());
    if (isPlan(p) && fs.existsSync(p)) out.add(path.resolve(p));
  }
  return [...out];
}

const localPath = (u) => decodeURIComponent(new URL(u).pathname).replace(/^\/([A-Za-z]:)/, '$1');

const started = Date.now();
function run(cmd, args) {
  const left = Math.min(CALL_MS, BUDGET_MS - (Date.now() - started));
  if (left < 500) throw new Error('out of time');
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: left, stdio: ['ignore', 'pipe', 'ignore'] });
}

function htmlTabsFor(tabs, file, platform = process.platform) {
  return (tabs || []).filter((t) => {
    try {
      const u = new URL(t.url);
      return u.protocol === 'file:' && samePath(localPath(t.url), file, platform);
    } catch { return false; }
  });
}

function refresh(file) {
  const list = JSON.parse(run(ORCA, ['tab', 'list', '--worktree', 'all', '--json']));
  const tabs = htmlTabsFor(((list || {}).result || {}).tabs, file);
  for (const t of tabs) {
    try {
      const where = t.worktreeId ? ['--worktree', `id:${t.worktreeId}`] : [];
      run(ORCA, ['reload', ...where, '--page', t.browserPageId, '--expect-url', t.url]);
    } catch (e) {
      if (e && e.message === 'out of time') throw e;
    }
  }
  return tabs.length;
}

module.exports = { planPathsIn, htmlTabsFor, isPlan };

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
        try { ensureKit(f); } catch (_) {}
        try { refresh(f); } catch (_) {}
      }
    } catch (_) { /* fail open */ }
    process.exit(0);
  });
}
