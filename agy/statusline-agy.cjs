#!/usr/bin/env node
'use strict';


/**
 * statusline-agy.cjs - the Antigravity (agy) status line, installed at `~/.gemini/config/statusline-agy.cjs`
 * and named by `statusLine` in `~/.gemini/antigravity-cli/settings.json`. Self-contained: Node's own
 * modules only, so it runs the same on every machine. Orca reads agy as ready only with 1-3 status lines,
 * none holding `──`, `esc to cancel`, `for shortcuts` or `<model> · low|medium|high`.
 *
 * Reads Antigravity's `types.StatusLineData` JSON from stdin and prints up to 3 ANSI lines:
 *   1. Workspace & VCS: directory, git branch/status/diff-vs-base (or VCS fallback), permission, sandbox, vim mode
 *   2. Model & Context: model + effort + cycle_mode, context bar + % + (tokens/window), prompt cache hit %, cost, unmerged +/-
 *   3. Runtime & Quota: tool approval alert, subagents, background tasks, queued inputs, artifacts, quota buckets
 */

const { stdin, env } = require('process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Colors: on unless NO_COLOR is set (agy shows the output in its own terminal).
const RESET = '\x1b[0m';
const CODES = { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', magenta: '\x1b[35m', cyan: '\x1b[36m', dim: '\x1b[2m', brightYellow: '\x1b[93m' };
const colorOn = () => !env.NO_COLOR;
const paint = (code) => (text) => (colorOn() ? `${code}${text}${RESET}` : String(text));
const resolveColor = (name) => paint(CODES[name]);
const green = paint(CODES.green);
const yellow = paint(CODES.yellow);
const red = paint(CODES.red);
const dim = paint(CODES.dim);

// A bar of `width` cells, filled by `percent`, green / yellow from 70 / red from 85.
function coloredBar(percent, width = 12) {
  const p = Math.max(0, Math.min(100, percent));
  const filled = Math.round((p / 100) * width);
  const full = '\u25b0'.repeat(filled);
  const empty = '\u25b1'.repeat(width - filled);
  if (!colorOn()) return full + empty;
  const code = p >= 85 ? CODES.red : p >= 70 ? CODES.yellow : CODES.green;
  return `${code}${full}${CODES.dim}${empty}${RESET}`;
}

// "45m", "3h20m", "2d4h".
function formatCountdown(msLeft) {
  if (msLeft <= 0) return '';
  const mins = Math.floor(msLeft / 60000);
  if (mins < 60) return `${mins}m`;
  if (mins < 1440) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h${m}m` : `${h}h`;
  }
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  return h > 0 ? `${d}d${h}h` : `${d}d`;
}

const QUOTA_WARN_USED = 85;
const FLASH_WARN_TOKENS = 150000;

const cyan = resolveColor('cyan');
const blue = resolveColor('blue');
const magenta = resolveColor('magenta');
const brightYellow = resolveColor('brightYellow');

// ============================================================================
// UTILITIES
// ============================================================================

function expandHome(filePath) {
  const homeDir = os.homedir();
  return filePath.startsWith(homeDir) ? filePath.replace(homeDir, '~') : filePath;
}

async function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stdin.setEncoding('utf8');
    const parsedTimeout = Number.parseInt(env.STATUSLINE_STDIN_TIMEOUT_MS || '', 10);
    const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 0;
    let timer = null;
    const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const armTimer = () => {
      if (!timeoutMs) return;
      clearTimer();
      timer = setTimeout(() => reject(new Error(`stdin timeout after ${timeoutMs}ms`)), timeoutMs);
    };
    armTimer();
    stdin.on('data', chunk => { chunks.push(chunk); armTimer(); });
    stdin.on('end', () => { clearTimer(); resolve(chunks.join('')); });
    stdin.on('error', err => { clearTimer(); reject(err); });
  });
}

// "980", "12k", "142k", "1.0M"
function formatTokens(n) {
  if (!(n > 0)) return '0';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function getGitStatus(cwd) {
  const out = git(cwd, ['status', '--porcelain=v2', '--branch']);
  if (out == null) return null;
  const info = { branch: '', unstaged: 0, staged: 0, ahead: 0, behind: 0 };
  let oid = '';
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.oid ')) oid = line.slice(13, 20);
    else if (line.startsWith('# branch.head ')) info.branch = line.slice(14);
    else if (line.startsWith('# branch.ab ')) {
      const [, a, b] = line.match(/\+(\d+) -(\d+)/) || [];
      info.ahead = Number(a) || 0;
      info.behind = Number(b) || 0;
    } else if (line[0] === '1' || line[0] === '2') {
      if (line[2] !== '.') info.staged++;
      if (line[3] !== '.') info.unstaged++;
    } else if (line[0] === 'u' || line[0] === '?') info.unstaged++;
  }
  if (info.branch === '(detached)') info.branch = oid;
  return info;
}

function getUnmergedLines(cwd) {
  const base = git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
    || ['origin/main', 'origin/master'].find(ref => git(cwd, ['rev-parse', '--verify', '--quiet', ref]));
  let from = 'HEAD';
  if (base) {
    const merged = git(cwd, ['merge-tree', '--write-tree', base, 'HEAD']);
    const contained = merged && merged === git(cwd, ['rev-parse', `${base}^{tree}`]);
    if (!contained) from = git(cwd, ['merge-base', base, 'HEAD']) || 'HEAD';
  }
  const stat = git(cwd, ['diff', '--shortstat', from]) || '';
  return {
    added: Number(stat.match(/(\d+) insertion/)?.[1]) || 0,
    removed: Number(stat.match(/(\d+) deletion/)?.[1]) || 0
  };
}

// ============================================================================
// SECTIONS
// ============================================================================

function contextColor(percent, tokens, size, exceeds200k) {
  if (percent >= 85 || (size > 0 && size <= 300000 && exceeds200k)) return red;
  if (percent >= 70 || (size > 0 && size <= 300000 && tokens >= FLASH_WARN_TOKENS)) return yellow;
  return green;
}

function measureContext(data) {
  const cw = data.context_window || {};
  const usage = cw.current_usage || {};
  const size = cw.context_window_size || 0;
  const currentTokens = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  const totalTokens = (cw.total_input_tokens ?? 0) + (cw.total_output_tokens ?? 0);
  const tokens = currentTokens > 0 ? currentTokens : totalTokens;
  let percent = 0;
  if (typeof cw.used_percentage === 'number' && cw.used_percentage >= 0) {
    percent = Math.round(cw.used_percentage);
  } else if (size > 0 && tokens > 0) {
    percent = Math.min(100, Math.round((tokens / size) * 100));
  }
  const remaining = cw.remaining_percentage ?? Math.max(0, 100 - percent);
  return {
    percent,
    remaining,
    tokens,
    size,
    usage,
    exceeds200k: Boolean(data.exceeds_200k_tokens)
  };
}

function renderDirectory(data) {
  return `📁 ${blue(expandHome(data.workspace?.current_dir || data.cwd || 'unknown'))}`;
}

function renderGit(gitInfo, vcs) {
  if (gitInfo?.branch) {
    let part = `🌿 ${magenta(gitInfo.branch)}`;
    const indicators = [];
    if (gitInfo.unstaged > 0) indicators.push(`${gitInfo.unstaged}`);
    if (gitInfo.staged > 0) indicators.push(`+${gitInfo.staged}`);
    if (gitInfo.ahead > 0) indicators.push(`${gitInfo.ahead}↑`);
    if (gitInfo.behind > 0) indicators.push(`${gitInfo.behind}↓`);
    if (indicators.length > 0) part += ` ${yellow(`(${indicators.join(', ')})`)}`;
    return part;
  }
  const fallbackBranch = vcs?.branch || vcs?.client;
  if (fallbackBranch) {
    let part = `🌿 ${magenta(fallbackBranch)}`;
    if (vcs?.dirty) part += ` ${yellow('(dirty)')}`;
    return part;
  }
  return null;
}

function readToolPermission() {
  try {
    const settingsPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return settings.toolPermission || 'request-review';
  } catch {
    return 'request-review';
  }
}

function renderPermission(data) {
  const base = readToolPermission();
  const cycle = data.cycle_mode || 'default';

  // 'plan' and 'bestn' override execution behavior regardless of toolPermission
  if (cycle === 'plan') return `📋 ${yellow('plan (read-only)')}`;
  if (cycle === 'bestn') return `🔀 ${magenta('best-of-n')}`;
  if (cycle === 'auto') return `⚡ ${green('auto')}`;

  if (base === 'always-proceed') {
    const sub = cycle !== 'default' ? ` ${dim(`(${cycle})`)}` : '';
    return `🔓 ${green('always-proceed')}${sub}`;
  }
  if (base === 'strict') {
    return `🔒 ${red('strict')}`;
  }
  if (base === 'proceed-in-sandbox') {
    const sub = cycle !== 'default' ? ` ${dim(`(${cycle})`)}` : '';
    return `📦 ${yellow('proceed-in-sandbox')}${sub}`;
  }
  // base === 'request-review': 'accept-edits' upgrades file edits to auto-approve
  if (cycle === 'accept-edits') {
    return `✏️ ${magenta('accept-edits')}`;
  }
  return `🛡 ${yellow(base)}`;
}

function renderSandbox(sandbox) {
  if (!sandbox?.enabled) return null;
  return sandbox.allow_network ? `🌐 ${yellow('sandbox(net)')}` : `🔒 ${yellow('sandbox')}`;
}

function renderVim(vim) {
  if (!vim?.mode) return null;
  return `⌨️ ${dim(`vim:${vim.mode}`)}`;
}

function renderModel(data) {
  const display = data.model?.display_name || data.model?.id || 'Antigravity';
  const effort = data.model?.effort || data.effort?.level || '';
  const hasEffortInName = effort && display.toLowerCase().includes(`(${effort.toLowerCase()})`);
  const name = hasEffortInName || !effort ? display : `${display} (${effort})`;
  return `🤖 ${cyan(name)}`;
}

function renderContext(ctx) {
  if (ctx.percent <= 0 && ctx.tokens <= 0) return null;
  const color = contextColor(ctx.percent, ctx.tokens, ctx.size, ctx.exceeds200k);
  const ratio = ctx.size > 0
    ? ` ${dim(`(${formatTokens(ctx.tokens)}/${formatTokens(ctx.size)})`)}`
    : (ctx.tokens > 0 ? ` ${dim(`(${formatTokens(ctx.tokens)})`)}` : '');
  return `${coloredBar(ctx.percent, 12)} ${color(`${ctx.percent}%`)}${ratio}`;
}

function renderCache(data) {
  const cu = data.context_window?.current_usage;
  const cached = cu?.cache_read_input_tokens || 0;
  const totalIn = (cu?.input_tokens || 0) + cached;
  if (cached > 0 && totalIn > 0) {
    return `🔥 ${green(`cache ${Math.round((cached / totalIn) * 100)}% hit`)}`;
  }
  return null;
}

function renderCost(cost) {
  if (!cost || !(cost.total_usd > 0)) return null;
  const prefix = cost.estimated ? '~' : '';
  const sub = cost.subagent_usd > 0 ? ` (sub $${cost.subagent_usd.toFixed(2)})` : '';
  return `💰 ${dim(`${prefix}$${cost.total_usd.toFixed(2)}${sub}`)}`;
}

function renderChanges({ added, removed }) {
  if (added <= 0 && removed <= 0) return null;
  return `📝 ${brightYellow(`+${added} -${removed}`)}`;
}

function renderRuntimeActivity(data) {
  const parts = [];
  if (data.tool_confirmation_pending) {
    parts.push(`⚠️ ${red('WAIT APPROVAL')}`);
  }
  if (Array.isArray(data.subagents) && data.subagents.length > 0) {
    const total = data.subagents.length;
    const active = data.subagents.filter(s => s && s.status && !['idle', 'done', 'completed', 'stopped'].includes(s.status.toLowerCase())).length;
    parts.push(`👥 ${active > 0 ? yellow(`${active}/${total} sub`) : dim(`${total} sub`)}`);
  }
  if (typeof data.task_count === 'number' && data.task_count > 0) {
    parts.push(`⚙️ ${yellow(`${data.task_count} task${data.task_count > 1 ? 's' : ''}`)}`);
  }
  if (typeof data.pending_input_count === 'number' && data.pending_input_count > 0) {
    parts.push(`📨 ${cyan(`${data.pending_input_count} queued`)}`);
  }
  if (typeof data.artifact_count === 'number' && data.artifact_count > 0) {
    parts.push(`📄 ${dim(`${data.artifact_count} art`)}`);
  }
  return parts.length > 0 ? parts.join('  ') : null;
}

function quotaSortRank(key) {
  const group = key.startsWith('gemini-') ? 0 : key.startsWith('3p-') ? 1 : 2;
  const period = key.endsWith('-1h') || key.endsWith('-hourly') ? 0
    : key.endsWith('-5h') ? 1
    : key.endsWith('-daily') ? 2
    : key.endsWith('-weekly') ? 3
    : 4;
  return group * 10 + period;
}

function formatQuotaLabel(key) {
  const labelMap = {
    'gemini-hourly': '1h',
    'gemini-5h': '5h',
    'gemini-daily': 'day',
    'gemini-weekly': 'wk',
    '3p-hourly': 'claude-1h',
    '3p-5h': 'claude-5h',
    '3p-daily': 'claude-day',
    '3p-weekly': 'claude-wk'
  };
  if (labelMap[key]) return labelMap[key];
  return key
    .replace(/^gemini-/, '')
    .replace(/^3p-/, 'claude-')
    .replace(/-weekly$/, '-wk')
    .replace(/-daily$/, '-day')
    .replace(/-hourly$/, '-1h');
}

function renderQuota(agyQuota, now) {
  if (!agyQuota || typeof agyQuota !== 'object') return null;
  const entries = Object.entries(agyQuota)
    .filter(([, b]) => b && !b.disabled && (typeof b.remaining_fraction === 'number' || typeof b.remaining_amount === 'number'))
    .sort(([a], [b]) => quotaSortRank(a) - quotaSortRank(b) || a.localeCompare(b));
  if (entries.length === 0) return null;
  let warn = false;
  const text = entries.map(([key, b]) => {
    const label = formatQuotaLabel(key);
    let metric = '';
    if (typeof b.remaining_fraction === 'number') {
      const left = Math.max(0, Math.min(100, Math.round(b.remaining_fraction * 100)));
      if (100 - left >= QUOTA_WARN_USED) warn = true;
      metric = `${left}% left`;
    } else if (typeof b.remaining_amount === 'number') {
      metric = `${b.remaining_amount} left`;
    }
    const msLeft = typeof b.reset_in_seconds === 'number'
      ? b.reset_in_seconds * 1000
      : (b.reset_time ? Date.parse(b.reset_time) - now : 0);
    const countdown = msLeft > 0 ? formatCountdown(msLeft) : '';
    return `${label} ${metric}${countdown ? ` (${countdown})` : ''}`;
  }).join(' · ');
  return `⌛ ${(warn ? red : green)(text)}`;
}

function layoutLines(...groups) {
  return groups.map(parts => parts.filter(Boolean).join('  ')).filter(Boolean);
}

// ============================================================================
// MAIN
// ============================================================================

async function main() {
  try {
    const input = await readStdin();
    if (!input.trim()) { console.error('No input provided'); process.exit(1); }

    const data = JSON.parse(input);
    const now = Date.now();
    const gitCwd = data.workspace?.current_dir || data.cwd || process.cwd();
    const context = measureContext(data);

    const gitInfo = getGitStatus(gitCwd);
    const unmerged = gitInfo ? getUnmergedLines(gitCwd) : { added: 0, removed: 0 };

    const lines = layoutLines(
      [
        renderDirectory(data),
        renderGit(gitInfo, data.vcs),
        renderPermission(data),
        renderSandbox(data.sandbox),
        renderVim(data.vim)
      ],
      [
        renderModel(data),
        renderContext(context),
        renderCache(data),
        renderCost(data.cost),
        renderChanges(unmerged)
      ],
      [
        renderRuntimeActivity(data),
        renderQuota(data.quota, now)
      ]
    );

    for (const line of lines) console.log(line);
  } catch {
    console.log('📁 ' + (process.cwd() || 'unknown'));
  }
}

main().catch(() => { console.log('📁 error'); process.exit(1); });
