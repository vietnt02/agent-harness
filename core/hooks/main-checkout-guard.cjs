#!/usr/bin/env node
/**
 * Mục đích: Chặn git ghi đè vào checkout chính của repo (`checkout`, `switch`, tạo nhánh bằng `branch <tên>`, `commit`, `merge`, `reset`, `rebase`, ...) và chặn `git -c core.hooksPath=...`. Cho qua việc dọn worktree/nhánh (`worktree add|remove|prune|move`, `branch -d|-D`, `fetch`, `pull --ff-only`, `pull` từ upstream).
 * Giả định: Checkout chính là nơi `git-dir === git-common-dir`; worktree phụ, scratchpad và repo chưa có commit không phải nơi giữ việc dở của user. Thư mục không đọc ra được từ lệnh (biến lấy từ `$(…)` hay hook không biết, `cd -`, `cd` tới chỗ chưa có, `--git-dir`) thì cho qua: chỉ chặn khi biết chắc.
 * Gỡ khi: Agent chạy trong sandbox tách hẳn checkout chính hoặc quy trình không còn dùng worktree.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { expandHome, toSlash } = require('./lib/platform.cjs');
const { commands, program, innerScript, assignments, expandVars } = require('./lib/shell-words.cjs');

const GIT_WRITE = new Set(['merge', 'rebase', 'reset', 'checkout', 'switch', 'commit', 'cherry-pick', 'revert', 'am', 'clean', 'restore', 'update-ref']);
const STASH_READ = new Set(['list', 'show', 'create']);
const PULL_BAD_FLAGS = /^(--(squash|no-commit|no-ff|force)|-(?![Xsjo])[a-zA-Z]*f[a-zA-Z]*$)/;
const PULL_VALUE = new Set(['-s', '-X', '-j', '-o', '--strategy', '--strategy-option', '--jobs', '--depth', '--deepen',
  '--shallow-since', '--shallow-exclude', '--upload-pack', '--server-option', '--negotiation-tip', '--recurse-submodules']);
const GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
const BRANCH_READ_FLAGS = new Set(['-a', '--all', '-r', '--remotes', '-l', '--list', '-v', '-vv', '--verbose', '--show-current',
  '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format', '-q', '--quiet', '--column', '--no-column', '--abbrev', '--no-abbrev', '--color', '--no-color']);
const BRANCH_VALUE_FLAGS = new Set(['--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format', '--abbrev', '--color']);
const BRANCH_UPKEEP_FLAGS = new Set(['-d', '-D', '--delete', '-u', '--set-upstream-to', '--unset-upstream', '-q', '--quiet', '-r', '--remotes', '--track', '--no-track']);

function dropRedirects(words) {
  const out = [];
  for (let k = 0; k < words.length; k++) {
    if (/^(\d*(>>?|<)|&>>?)$/.test(words[k])) k++;
    else if (!/^(\d*[<>]|&>)/.test(words[k])) out.push(words[k]);
  }
  return out;
}

const unquote = (s) => s.replace(/^(["'])(.*)\1$/, '$2');
const fromMsys = (p, platform = process.platform) =>
  (platform === 'win32' ? p.replace(/^\/([a-zA-Z])(?=\/|$)/, (_, d) => `${d.toUpperCase()}:`) : p);
const resolveDir = (p, base) => path.resolve(base || path.sep, fromMsys(expandHome(unquote(p))));
const absolute = (p) => path.isAbsolute(fromMsys(expandHome(unquote(p))));

const TMP_ROOTS = [...new Set(['/tmp', '/private/tmp', os.tmpdir()].flatMap((r) => {
  try { return [r, fs.realpathSync(r)]; } catch { return [r]; }
}).map(toSlash))];

function inScratchpad(dir) {
  const fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  const d = fold(toSlash(dir));
  const env = process.env.ORCA_CHAT_SCRATCH_DIR;
  const chats = env ? [path.resolve(env), (() => { try { return fs.realpathSync(env); } catch { return ''; } })()]
    .filter(Boolean).map((c) => fold(toSlash(c)).replace(/\/+$/, '')) : [];
  if (chats.some((c) => d === c || d.startsWith(`${c}/`))) return true;
  return TMP_ROOTS.map(fold).some((r) => d.startsWith(`${r}/`) && /^\/claude(-\d+)?\/[^/]+\/[^/]+\/scratchpad(\/|$)/.test(d.slice(r.length)));
}

function isMainCheckout(dir) {
  try {
    const [gitDir, common] = execFileSync(
      'git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
      { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim().split('\n');
    return Boolean(gitDir) && gitDir === common;
  } catch { return false; }
}

function noRemote(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'remote'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() === '';
  } catch { return false; }
}

function repoTop(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || dir;
  } catch { return dir; }
}

function localBase(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'symbolic-ref', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || 'main';
  } catch { return 'main'; }
}

function unborn(dir) {
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
  try { git(['rev-parse', '-q', '--verify', 'HEAD']); return false; } catch {}
  try { return git(['for-each-ref', '--count=1', '--format=%(refname)']).trim() === ''; } catch { return false; }
}

const baseExe = (s) => path.posix.basename(String(s || '').replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase();

function isBranchWrite(args) {
  if (args.length === 0) return false;
  // Deletion (-d, -D, -qd, -qD, --delete) and upstream upkeep always pass.
  const flags = [];
  for (const a of args) {
    if (a === '--') break;
    if (a.startsWith('-')) flags.push(a);
  }
  if (flags.some((a) => (/^-[a-zA-Z]*[dD][a-zA-Z]*$/.test(a) && !/[mMcC]/.test(a)) || a === '--delete' || /^--(?:set-upstream-to|unset-upstream)/.test(a) || a === '-u')) {
    return false;
  }
  // Force/move/copy flags (-m, -M, -c, -C, -f, --move, --copy, --force) block.
  if (args.some((a) => /^-[a-zA-Z]*[mMfcC]/.test(a) || /^--(move|force|copy)\b/.test(a))) {
    return true;
  }
  // Any non-flag positional operand without a read-only flag like --list/--contains/--merged means branch creation.
  let hasListOrQuery = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { pos.push(...args.slice(i + 1)); break; }
    if (BRANCH_VALUE_FLAGS.has(a)) { hasListOrQuery = true; i++; continue; }
    if (a.includes('=') && BRANCH_VALUE_FLAGS.has(a.slice(0, a.indexOf('=')))) { hasListOrQuery = true; continue; }
    if (BRANCH_READ_FLAGS.has(a) || BRANCH_UPKEEP_FLAGS.has(a)) {
      if (a === '-l' || a === '--list' || a === '--show-current') hasListOrQuery = true;
      continue;
    }
    if (a.startsWith('-')) continue;
    pos.push(a);
  }
  return !hasListOrQuery && pos.length > 0;
}

function gitWrite(raw, all) {
  if (baseExe(all[0]) !== 'git') return null;
  const words = dropRedirects(all);
  let dirs = raw.some((w) => /^GIT_(DIR|WORK_TREE|COMMON_DIR)=/.test(w)) ? null : [];
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    if (w === '-C' && dirs) dirs.push(words[i + 1] || '.');
    if (/^--(git-dir|work-tree)(=|$)/.test(w)) dirs = null;
    i += GLOBAL_VALUE.has(w) ? 2 : 1;
  }
  const sub = words[i];
  const args = words.slice(i + 1);
  const operands = args.filter((a, k) => !a.startsWith('-') && !(sub === 'pull' && PULL_VALUE.has(args[k - 1])));

  // Upkeep: fetch, worktree add/remove/prune/move/list always pass.
  if (sub === 'fetch') return null;
  if (sub === 'worktree') {
    const op = args[0] || '';
    if (op === 'add') {
      // Track the new worktree path so a subsequent `cd <wt> && git commit` in the same command passes.
      const ADD_VALUE = new Set(['-b', '-B', '--reason']);
      const ops = [];
      for (let k = 1; k < args.length; k++) {
        const a = args[k];
        if (ADD_VALUE.has(a) || /^-[ac-zAC-Z]*[bB]$/.test(a)) { k++; continue; }
        if (!a.startsWith('-')) ops.push(a);
      }
      return { dirs, sub, adds: ops[0] || null };
    }
    if (['remove', 'prune', 'move', 'list', 'lock', 'unlock'].includes(op)) return null;
    return null;
  }
  if (sub === 'pull') {
    const bad = args.some((a) => PULL_BAD_FLAGS.test(a)) || operands.some((a) => /[:+]/.test(a));
    if (args.includes('--ff-only') && !bad) return null;
    if (!bad && operands.length <= 2) return null;
    return { dirs, sub, ffOnly: false };
  }
  if (sub === 'branch') {
    return isBranchWrite(args) ? { dirs, sub, ffOnly: false } : null;
  }
  const ffOnly = sub === 'merge' && args.includes('--ff-only') && operands.length > 0 &&
    !args.some((a) => /^--(squash|no-commit|no-ff)/.test(a));
  // A remote-tracking ref is a copy `git fetch` rebuilds: no branch and no file changes.
  if (sub === 'update-ref' && operands.length && operands[0].startsWith('refs/remotes/')) return null;
  const write = GIT_WRITE.has(sub) ||
    (sub === 'stash' && !STASH_READ.has(args[0])) ||
    (sub === 'tag' && args.some((a) => /^-[a-zA-Z]*[df]/.test(a) || a === '--delete' || a === '--force'));
  return write ? { dirs, sub, ffOnly } : null;
}

function cdTarget(words, base, vars = {}, made = new Set()) {
  const args = words.slice(1).filter((a, k, all) => !(/^-[LPe@]+$/.test(a) && all.slice(0, k).every((b) => b.startsWith('-'))));
  const raw = args[0] === '--' ? args[1] : args[0];
  const target = raw && expandVars(raw, vars);
  if (words[0] === 'popd' || !target || target === '-' || /^[+-]\d+$/.test(target)) return null;
  // An absolute path sets the directory again after a `cd` that could not be read.
  if (base === null && !absolute(target)) return null;
  const dir = resolveDir(target, base);
  return fs.existsSync(dir) || inScratchpad(dir) || made.has(dir) ? dir : null;
}

function mainCheckoutWrite(command, cwd) {
  const cds = [];
  const sets = [];
  const made = new Set();
  const mkdirs = new Set();
  const inScope = (scope, of) => scope === of || scope.startsWith(`${of}.`);
  const dirIn = (scope) => {
    let dir = cwd;
    for (const cd of cds) {
      if (!inScope(scope, cd.scope)) continue;
      dir = cdTarget(cd.words, cd.chdir === undefined ? dir : cdTarget(['cd', cd.chdir], dir, cd.vars, made), cd.vars, made);
    }
    return dir;
  };
  const varsIn = (scope) => {
    const vars = { HOME: os.homedir() };
    for (const v of sets) {
      if (!inScope(scope, v.scope)) continue;
      if (v.value === null) delete vars[v.name]; else vars[v.name] = v.value;
    }
    const here = dirIn(scope);
    if (here !== null && !Object.hasOwn(vars, 'PWD')) vars.PWD = here;
    return vars;
  };
  const existing = (dir) => {
    let d = dir;
    while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
    return d;
  };
  const mains = new Map();
  const isMain = (dir) => {
    if (dir === null) return false;
    if (!mains.has(dir)) {
      const check = mkdirs.has(dir) ? existing(dir) : dir;
      mains.set(dir, !inScratchpad(dir) && !made.has(dir) && isMainCheckout(check) && !unborn(check));
    }
    return mains.get(dir);
  };

  for (const raw of commands(String(command || '').replace(/\$\(pwd\)/g, '$${PWD}'))) {
    const words = program(raw);
    const vars = varsIn(raw.scope);
    const set = assignments(raw);
    if (set) {
      for (const [name, value] of set) sets.push({ scope: raw.scope, name, value: expandVars(value, vars) });
      continue;
    }
    let here = dirIn(raw.scope);
    if (words.chdir !== undefined) here = cdTarget(['cd', words.chdir], here, vars, made);
    if (words[0] === 'mkdir') {
      for (const a of words.slice(1).filter((w) => !w.startsWith('-'))) {
        const to = expandVars(a, vars);
        if (to !== null && (here !== null || absolute(to))) mkdirs.add(resolveDir(to, here));
      }
      continue;
    }
    if (['cd', 'pushd', 'popd'].includes(words[0])) {
      cds.push({ scope: raw.scope, words, chdir: words.chdir, vars });
      continue;
    }
    const script = innerScript(words);
    if (script !== null) {
      const inner = mainCheckoutWrite(script, here);
      if (inner) return inner;
    }
    const git = gitWrite(raw, words);
    if (!git) continue;
    const dir = git.dirs && git.dirs.reduce((d, c) => {
      const to = expandVars(c, vars);
      return to === null || (d === null && !absolute(to)) ? null : resolveDir(to, d);
    }, here);
    if (git.adds !== undefined) {
      const to = dir !== null && git.adds && expandVars(git.adds, vars);
      if (to) made.add(resolveDir(to, dir));
      continue;
    }
    if (git.ffOnly && git.dirs && dir !== null && noRemote(dir)) continue;
    const target = git.dirs ? dir : null;
    if (isMain(target)) return { dir: target, sub: git.sub || null };
  }
  return null;
}

const writesMainCheckout = (command, cwd) => mainCheckoutWrite(command, cwd) !== null;

function hooksOff(command) {
  return commands(command).map(program).some((w) => {
    const script = innerScript(w);
    if (script !== null) return hooksOff(script);
    return baseExe(w[0]) === 'git' && w.some((a, k) => /^core\.hookspath=/i.test(a) && w[k - 1] === '-c');
  });
}

module.exports = { fromMsys, resolveDir, inScratchpad, isMainCheckout, writesMainCheckout, mainCheckoutWrite, noRemote, hooksOff };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { agent_id: agentId, tool_input: input, cwd, session_id: sessionId } = JSON.parse(raw);
    const command = String(input?.command || '');
    if (agentId) process.exit(0);
    if (hooksOff(command)) {
      process.stderr.write('main-checkout-guard: `git -c core.hooksPath=…` turns the repo\'s checks off; run without it.\n');
      process.exit(2);
    }
    const hit = mainCheckoutWrite(command, cwd || process.cwd());
    if (!hit) process.exit(0);
    const { firstTimeFor, againFor } = require('./lib/block-once.cjs');
    let at = hit.dir;
    while (at !== null && !fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
    const repo = at === null ? null : repoTop(at);
    if (!firstTimeFor(sessionId, 'main-checkout-guard', `${repo || '?'}\0${hit.sub || '?'}`)) process.exit(0);
    const local = repo !== null && noRemote(repo);
    const where = local
      ? `worktree from \`${localBase(repo)}\` (no remote: \`git worktree add <path> -b <branch> ${localBase(repo)}\`, then \`git merge --ff-only <branch>\`). `
      : 'worktree from `origin/<base>`; to read latest code: `git fetch`, then `git show origin/<b>:<path>`. ';
    process.stderr.write(
      'main-checkout-guard: this git command writes into the user\'s main checkout. New work goes in its own ' + where +
        'Upkeep passes: `git worktree add|remove|prune`, `git branch -d|-D`, `git fetch`, `git pull --ff-only`.' +
        againFor(sessionId, `\`git ${hit.sub || '…'}\` in this repo`) + '\n'
    );
    process.exit(2);
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
