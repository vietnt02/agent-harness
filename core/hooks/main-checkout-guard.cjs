#!/usr/bin/env node
/**
 * main-checkout-guard.cjs - PreToolUse(Bash): git that writes into the user's main checkout
 * (merge, reset, checkout, switch, commit, …; in cwd, after `cd`, or under `-C`) is blocked
 * once with a reminder: new work goes in its own worktree from `origin/<base>` (CLAUDE.md §
 * Mutation gate), and reading the latest code needs only `git fetch` + `git show origin/<b>:<path>`.
 * Upkeep that starts no work there passes: `pull` of the branch's own upstream, `worktree
 * add/move/remove/prune`, `branch -d`, `branch -D` of a branch whose tip a remote-tracking ref holds,
 * setting or unsetting a branch's upstream, `worktree add -B` of a branch that is new or already inside
 * its start point, `worktree remove --force` of a worktree with nothing to lose (no changed tracked
 * file, only symlinks untracked, its HEAD on a remote-tracking ref). Forms that merge,
 * reset or drop work stay gated: `pull` with a refspec, `--squash`, `--no-commit`, `--no-ff` or
 * `--force`; any other `-f`/`--force`, `-B`, `-D`; removing a detached worktree whose commits no ref
 * holds. A repo with no commit yet passes: it has no `origin/<base>` to branch from. A `cd` into the path an earlier `worktree add` of the same command makes is a linked worktree.
 * A `for X in <literal words>` loop gives X each of its words in turn: a git write under `$X` is judged
 * once per word.
 * Said once per repo and git subcommand in a session (lib/block-once.cjs). In a repo with no remote,
 * `merge --ff-only <branch>` passes (no PR exists to land a branch through) and the reminder names the
 * local base branch instead of `origin/<base>`. A linked worktree and a repo in the
 * session scratchpad pass. `git -c core.hooksPath=…` turns the repo's checks off and is always
 * blocked (CLAUDE.md § Irreversible actions: never bypass a check). Subagents are skipped.
 * Scope: the slips of an agent that follows its rules, on the commands agents really write; shell
 * tricks that hide a git write are out of scope. Fails open.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { expandHome, toSlash } = require('./lib/platform.cjs');
const { commands, program, innerScript, assignments, expandVars } = require('./lib/shell-words.cjs');

const GIT_WRITE = new Set(['merge', 'rebase', 'reset', 'checkout', 'switch', 'commit', 'cherry-pick', 'revert', 'am', 'clean', 'restore', 'update-ref']);
const STASH_READ = new Set(['list', 'show', 'create']);
// `worktree add -B` resets an existing branch; `--force`/`-f` drops a dirty worktree or a lock. A short
// cluster may carry them anywhere but after `-b` (whose value follows: `-bfix/x`); git takes `--fo…`.
const WORKTREE_FORCED = /^(-[ac-zAC-Z]*[fB]|--fo)/;
const WORKTREE_FORCE = /^(-[ac-zAC-Z]*f|--fo)/;
// `worktree add` options whose value is the next word.
const ADD_VALUE = new Set(['-b', '--reason']);
// `pull` that does more than bring the branch up to its upstream: a merge of another branch, a
// staged or forced result.
const PULL_MORE = /^(--(squash|no-commit|no-ff|fo)|-(?![Xsjo])[a-zA-Z]*f[a-zA-Z]*$)/;
// `pull` options whose value is the next word (`--depth 1`, `-X theirs`), never an operand.
const PULL_VALUE = new Set(['-s', '-X', '-j', '-o', '--strategy', '--strategy-option', '--jobs', '--depth', '--deepen',
  '--shallow-since', '--shallow-exclude', '--upload-pack', '--server-option', '--negotiation-tip', '--recurse-submodules']);
// Global options that take the next word as their value.
const GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
// Builtins that can set or unset a shell variable (`printf` only with `-v`). A command with no
// program is shell syntax: a bare keyword (`then`, `do`, `}`) rebinds nothing, but one holding an
// assignment (`{ X=…; }`, a function body) does. Any other command (`rm`, `git`, `head`) runs in
// its own process and leaves the shell's variables as they were.
const REBINDS = new Set(['unset', 'read', 'readarray', 'mapfile', 'export', 'declare', 'local', 'typeset',
  'readonly', 'source', '.', 'eval', 'getopts', 'let']);
const rebinds = (raw, words) => words.length === 0
  ? raw.some((w) => /^[A-Za-z_]\w*\+?=/.test(w))
  : REBINDS.has(words[0]) || (words[0] === 'printf' && words[1] === '-v');
// A command's words without its redirections (`>/dev/null`, `2>&1`, `> file`): never git's own arguments.
function dropRedirects(words) {
  const out = [];
  for (let k = 0; k < words.length; k++) {
    if (/^(\d*(>>?|<)|&>>?)$/.test(words[k])) k++;
    else if (!/^(\d*[<>]|&>)/.test(words[k])) out.push(words[k]);
  }
  return out;
}
const unquote = (s) => s.replace(/^(["'])(.*)\1$/, '$2');
// Git Bash writes a Windows drive as `/c/…`; Node reads that as `C:\\c\\…`. On Windows it is `C:/…`.
const fromMsys = (p, platform = process.platform) =>
  (platform === 'win32' ? p.replace(/^\/([a-zA-Z])(?=\/|$)/, (m, d) => `${d.toUpperCase()}:`) : p);
const resolveDir = (p, base) => path.resolve(base || path.sep, fromMsys(expandHome(unquote(p))));
const absolute = (p) => path.isAbsolute(fromMsys(expandHome(unquote(p))));

// True for a path inside a Claude Code session scratchpad (`<tmp>/claude-<uid>/<project>/<session>/
// scratchpad`; on Windows `<tmp>/claude/<hash>/<session>/scratchpad`), made or not yet: a repo there is a
// fixture of the session, never the user's checkout. A session in an Orca chat has its own scratch dir
// (`ORCA_CHAT_SCRATCH_DIR`), which counts the same.
const TMP_ROOTS = [...new Set(['/tmp', '/private/tmp', os.tmpdir()].flatMap((r) => {
  try { return [r, fs.realpathSync(r)]; } catch { return [r]; }
}).map(toSlash))];
const inScratchpad = (dir) => {
  const fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  const d = fold(toSlash(dir));
  const env = process.env.ORCA_CHAT_SCRATCH_DIR;
  const chats = env ? [path.resolve(env), (() => { try { return fs.realpathSync(env); } catch { return ''; } })()]
    .filter(Boolean).map((c) => fold(toSlash(c)).replace(/\/+$/, '')) : [];
  if (chats.some((c) => d === c || d.startsWith(`${c}/`))) return true;
  return TMP_ROOTS.map(fold).some((r) => d.startsWith(`${r}/`) && /^\/claude(-\d+)?\/[^/]+\/[^/]+\/scratchpad(\/|$)/.test(d.slice(r.length)));
};

// True when the directory is a repo's main checkout, not a linked worktree.
function isMainCheckout(dir) {
  try {
    const [gitDir, common] = execFileSync(
      'git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
      { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim().split('\n');
    return Boolean(gitDir) && gitDir === common;
  } catch {
    return false;
  }
}

// Where a git command that writes into a checkout runs: `{ dirs }` (its `-C` paths, applied in
// order), `{ dirs: null }` when a global option or variable points it elsewhere (`--git-dir`,
// `--work-tree`, `GIT_DIR=`), or null when it is no write. `words` are one simple command from
// shell-words, so text inside quotes, comments and heredoc bodies are never read as commands.
function gitWrite(raw, all) {
  if (all[0] !== 'git') return null;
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
  // `worktree add`: the path it makes, and the branch a `-B` resets with its start point.
  if (sub === 'worktree' && args[0] === 'add' && !args.some((a) => WORKTREE_FORCE.test(a))) {
    let resets = null;
    const ops = [];
    for (let k = 1; k < args.length; k++) {
      const a = args[k];
      const b = /^-[ac-zAC-Z]*B(.*)$/.exec(a);
      if (b) { resets = b[1] || args[++k] || ''; continue; }
      if (ADD_VALUE.has(a) || /^-[ac-zAC-Z]*b$/.test(a)) { k++; continue; }
      if (!a.startsWith('-')) ops.push(a);
    }
    return { dirs, sub, adds: ops[0] || null, resets, start: ops[1] || 'HEAD' };
  }
  // `branch -D <b>…`: upkeep when a remote-tracking ref holds each tip (read where it runs).
  if (sub === 'branch' && args.includes('-D') && args.every((a) => !a.startsWith('-') || ['-D', '-q', '--quiet'].includes(a))) {
    return { dirs, sub, deletes: operands };
  }
  // `worktree remove`: one `--force` drops a dirty worktree (judged where it runs), two drop a locked one.
  if (sub === 'worktree' && args[0] === 'remove' && args.filter((a) => WORKTREE_FORCED.test(a)).length < 2 && !args.includes('-ff')) {
    return operands[1] ? { dirs, sub, removes: operands[1], forced: args.some((a) => WORKTREE_FORCED.test(a)) } : null;
  }
  // `git pull <remote> <branch>`: upkeep when that is the branch's own upstream (read where it runs).
  if (sub === 'pull' && operands.length === 2 && !operands.some((a) => /[:+]/.test(a)) && !args.some((a) => PULL_MORE.test(a))) {
    return { dirs, sub, pulls: `${operands[0]}/${operands[1]}` };
  }
  // `merge --ff-only <branch>` moves the branch forward and drops nothing.
  const ffOnly = sub === 'merge' && args.includes('--ff-only') && operands.length > 0 && !args.some((a) => /^--(squash|no-commit|no-ff)/.test(a));
  const write = GIT_WRITE.has(sub) ||
    (sub === 'pull' && (operands.length > 1 || operands.some((a) => /[:+]/.test(a)) || args.some((a) => PULL_MORE.test(a)))) ||
    (sub === 'stash' && !STASH_READ.has(args[0])) ||
    // `branch -d` deletes only a merged branch: upkeep. `-D`, `-f`, a move or copy can lose work.
    (sub === 'branch' && args.some((a) => /^-[a-zA-Z]*[DmMfcC]/.test(a) || /^--(move|force|copy|edit-description)\b/.test(a))) ||
    (sub === 'worktree' && args.some((a) => WORKTREE_FORCED.test(a))) ||
    (sub === 'tag' && args.some((a) => /^-[a-zA-Z]*[df]/.test(a) || a === '--delete' || a === '--force'));
  return write ? { dirs, sub, ffOnly } : null;
}

// The directory a `cd`/`pushd` leads to from `base`, or null when it cannot be known here (a
// variable the command did not set to a literal, `-`, a stack entry, a directory that does not
// exist yet).
function cdTarget(words, base, vars = {}, made = new Set()) {
  if (base === null) return null;
  const args = words.slice(1).filter((a, k, all) => !(/^-[LPe@]+$/.test(a) && all.slice(0, k).every((b) => b.startsWith('-'))));
  const raw = args[0] === '--' ? args[1] : args[0];
  const target = raw && expandVars(raw, vars);
  if (words[0] === 'popd' || !target || target === '-' || /^[+-]\d+$/.test(target)) return null;
  const dir = resolveDir(target, base);
  return fs.existsSync(dir) || inScratchpad(dir) || made.has(dir) ? dir : null;
}

// The first git write in the command that may target a main checkout, as `{ dir, sub }` (`dir` null when it
// cannot be known), or null when none does. Its directory: the `-C` paths,
// from the one the `cd`s before it lead to in its own shell (a `cd` inside `(…)` or `$(…)` ends
// there), else the hook's cwd; a directory that cannot be known counts as a main checkout. The
// script of `bash -c`/`eval` is read the same way.
// The names a command's text expands (`$X`, `${X}`).
const varNames = (text) => [...text.matchAll(/\$\{?(\w+)/g)].map((m) => m[1]);

function mainCheckoutWrite(command, cwd) {
  const cds = [];
  const sets = [];
  const made = new Set(); // paths a `worktree add` or `mkdir` earlier in the command makes
  const mkdirs = new Set(); // those `mkdir` makes: plain dirs, part of whatever repo holds them
  const inScope = (scope, of) => scope === of || scope.startsWith(`${of}.`);
  // The dir a command in `scope` stands in, each `cd` before it taken in turn; `each` gives one word of
  // every `for` loop a `cd` stood inside, so a `cd $d` in a loop is judged once per word like `git -C $d`.
  const dirIn = (scope, each = {}) => {
    let dir = cwd;
    for (const cd of cds) {
      if (!inScope(scope, cd.scope)) continue;
      const vars = { ...cd.vars };
      // Only the loop the `cd` stood in (the same word list), never an inner one reusing its name.
      for (const [k, list] of Object.entries(cd.loops)) if (each[k] && each[k].list === list) vars[k] = each[k].word;
      dir = cdTarget(cd.words, cd.chdir === undefined ? dir : cdTarget(['cd', cd.chdir], dir, vars, made), vars, made);
    }
    return dir;
  };
  // The literal variables a command in `scope` sees; a value that cannot be known unsets its name.
  // A command that can rebind a name (`rebinds`: `unset`, `read`, `for`, `{ X=…; }`, a function)
  // forgets them all for its own shell. A command inside `$(…)` or `(…)` cannot rebind the outer
  // shell's names.
  const varsIn = (scope) => {
    const vars = {};
    for (const v of sets) {
      if (v.forget) { if (inScope(scope, v.scope)) for (const k of Object.keys(vars)) delete vars[k]; continue; }
      if (inScope(scope, v.scope)) { if (v.value === null) delete vars[v.name]; else vars[v.name] = v.value; }
      if (inScope(scope, v.scope) && v.values) vars[v.name] = v.values;
    }
    const here = dirIn(scope);
    if (here !== null && !Object.hasOwn(vars, 'PWD')) vars.PWD = here;
    return vars;
  };
  const mains = new Map();
  // A dir `mkdir` makes in this command is judged by its nearest existing ancestor: a new subdir of a main
  // checkout is that checkout. A path `worktree add` makes is a linked worktree, wherever it sits.
  const existing = (dir) => {
    let d = dir;
    while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
    return d;
  };
  const isMain = (dir) => {
    if (dir === null) return true;
    if (!mains.has(dir)) mains.set(dir, !inScratchpad(dir) && isMainCheckout(mkdirs.has(dir) ? existing(dir) : dir) && !unborn(mkdirs.has(dir) ? existing(dir) : dir));
    return mains.get(dir);
  };
  // One variable map per word of each `for` loop seen (`vars[X]` an array): [vars] when none.
  const variants = (vars) => {
    const k = Object.keys(vars).find((n) => Array.isArray(vars[n]));
    return k ? vars[k].flatMap((v) => variants({ ...vars, [k]: v })) : [vars];
  };
  const scalars = (vars) => Object.fromEntries(Object.entries(vars).filter(([, v]) => !Array.isArray(v)));
  // `$(pwd)` is `$PWD` written another way.
  for (const raw of commands(command.replace(/\$\(pwd\)/g, '$${PWD}'))) {
    const words = program(raw);
    const loopVars = varsIn(raw.scope);
    const vars = scalars(loopVars);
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
        if (to !== null && (here !== null || absolute(to))) { made.add(resolveDir(to, here)); mkdirs.add(resolveDir(to, here)); }
      }
      continue;
    }
    if (['cd', 'pushd', 'popd'].includes(words[0])) {
      const loops = Object.fromEntries(Object.entries(loopVars).filter(([, v]) => Array.isArray(v)));
      cds.push({ scope: raw.scope, words, chdir: words.chdir, vars, loops, names: varNames(raw.join(' ')) });
      continue;
    }
    // `for X in …` and `select X in …` rebind only X.
    if (['for', 'select'].includes(words[0]) && /^[A-Za-z_]\w*$/.test(words[1] || '')) {
      const values = words[0] === 'for' && words[2] === 'in' && words.length > 3 ? words.slice(3).map((w) => expandVars(w, vars)) : [];
      const literal = values.length && values.every((v) => v !== null && !/[*?[]/.test(v));
      sets.push({ scope: raw.scope, name: words[1], value: null, values: literal ? values : undefined });
    }
    else if (rebinds(raw, words)) sets.push({ forget: true, scope: raw.scope });
    const script = innerScript(words);
    if (script !== null) {
      const inner = here === null ? (/\bgit\b/.test(script) ? { dir: null, sub: null } : null) : mainCheckoutWrite(script, here);
      if (inner) return inner;
    }
    const git = gitWrite(raw, words);
    if (!git) continue;
    // Only the loop variables this git command names vary; any other loop is no concern of it.
    // A `cd` before it in its shell counts as part of it: the loop variable a `cd $d` names varies too.
    const named = new Set([varNames(raw.join(' ')), ...cds.filter((cd) => inScope(raw.scope, cd.scope)).map((cd) => cd.names)].flat());
    const own = Object.fromEntries(Object.entries(loopVars).filter(([k, v]) => !Array.isArray(v) || named.has(k)));
    const looped = Object.values(own).some(Array.isArray);
    for (const each of variants(own)) {
      const loopWords = Object.fromEntries(Object.keys(own).filter((k) => Array.isArray(own[k])).map((k) => [k, { list: own[k], word: each[k] }]));
      let at = looped ? dirIn(raw.scope, loopWords) : here;
      if (looped && words.chdir !== undefined) at = cdTarget(['cd', words.chdir], at, each, made);
      const dir = gitWrites(git, at, each, looped);
      if (dir !== false) return { dir, sub: git.sub || null };
    }
  }
  return null;

  // The directory (null: unknown) when the git write `git`, run from `here` with `vars`, may target a main
  // checkout; false when it does not. Under a loop word, a directory that does not exist is unknown.
  function gitWrites(git, here, vars, looped) {
    // An absolute `-C` path is known wherever the command stood; a relative one only from a known dir.
    const dir = git.dirs && git.dirs.reduce((d, c) => {
      const to = expandVars(c, vars);
      const next = to === null || (d === null && !absolute(to)) ? null : resolveDir(to, d);
      return next !== null && looped && !fs.existsSync(next) && !inScratchpad(next) && !made.has(next) ? null : next;
    }, here);
    if (git.adds !== undefined) {
      const to = dir !== null && git.adds && expandVars(git.adds, vars);
      if (to) made.add(resolveDir(to, dir));
      if (git.resets !== null && isMain(dir) && resetDrops(dir, expandVars(git.resets, vars), expandVars(git.start, vars))) return dir;
      return false;
    }
    if (git.deletes) {
      if (isMain(dir) && git.deletes.some((b) => !onRemote(dir, expandVars(b, vars)))) return dir;
      return false;
    }
    if (git.removes && git.forced) {
      const named = expandVars(git.removes, vars);
      return isMain(dir) && (dir === null || named === null || losesWork(worktreeAt(dir, named))) ? dir : false;
    }
    if (git.removes) {
      if (dir !== null && isMain(dir) && dropsCommits(worktreeAt(dir, expandVars(git.removes, vars) || git.removes))) return dir;
      return false;
    }
    if (git.pulls) {
      if (isMain(git.dirs ? dir : null) && (dir === null || upstreamOf(dir) !== git.pulls)) return git.dirs ? dir : null;
      return false;
    }
    // A repo with no remote has no PR to land a branch through: `merge --ff-only` of a reviewed branch is upkeep.
    if (git.ffOnly && git.dirs && dir !== null && noRemote(dir)) return false;
    return isMain(git.dirs ? dir : null) ? (git.dirs ? dir : null) : false;
  }
}

const writesMainCheckout = (command, cwd) => mainCheckoutWrite(command, cwd) !== null;

// True when the repo at `dir` has no remote (`git remote` prints nothing). Unknown: false.
function noRemote(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'remote'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() === '';
  } catch (_) { return false; }
}

// The top of the repo holding `dir`, or `dir` itself when git cannot say.
function repoTop(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || dir;
  } catch (_) { return dir; }
}

// The branch `origin/HEAD` would be in a repo with no remote: the one checked out at its top, else `main`.
function localBase(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'symbolic-ref', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || 'main';
  } catch (_) { return 'main'; }
}

// True when the repo at `dir` holds no commit yet (just `git init`).
function unborn(dir) {
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
  try { git(['rev-parse', '-q', '--verify', 'HEAD']); return false; } catch (_) { /* no commit on HEAD */ }
  try { return git(['for-each-ref', '--count=1', '--format=%(refname)']).trim() === ''; } catch (_) { return false; }
}

// True when `worktree remove --force` of the worktree at `dir` loses work: a changed tracked file, an
// untracked file that is no symlink (a setup script links `.env` and the like), or a HEAD no
// remote-tracking ref holds. Unknown: true.
function losesWork(dir) {
  if (!dir) return true;
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
  try {
    const left = git(['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
    if (left.some((e) => !e.startsWith('?? ') || !fs.lstatSync(path.join(dir, e.slice(3))).isSymbolicLink())) return true;
    return git(['for-each-ref', '--contains', 'HEAD', '--count=1', '--format=%(refname)', 'refs/remotes']).trim() === '';
  } catch (_) { return true; }
}

// True when removing the worktree at `dir` loses commits: its HEAD is detached and no ref (branch, tag,
// remote-tracking) holds it, so they go with the worktree's own reflog. Unknown (no such worktree): false.
function dropsCommits(dir) {
  if (!dir) return false;
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
  try { git(['symbolic-ref', '-q', 'HEAD']); return false; } catch (_) { /* detached, or no repo */ }
  try { return git(['for-each-ref', '--contains', 'HEAD', '--count=1', '--format=%(refname)']).trim() === ''; } catch (_) { return false; }
}

// True when `worktree add -B <b> … <start>` in `dir` resets a local branch `b` that holds commits
// `start` lacks. A branch that does not exist yet loses nothing; unknown: true.
function resetDrops(dir, b, start) {
  if (!dir || !b || !start) return true;
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
  try { git(['rev-parse', '-q', '--verify', `refs/heads/${b}`]); } catch (_) { return false; }
  try { git(['merge-base', '--is-ancestor', `refs/heads/${b}`, start]); return false; } catch (_) { return true; }
}

// True when the tip of the local branch `b` in `dir` is on a remote-tracking ref (pushed), so
// `branch -D` loses nothing. No such branch, or unknown: false.
function onRemote(dir, b) {
  if (!dir || !b) return false;
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
  let tip;
  try { tip = git(['rev-parse', '-q', '--verify', `refs/heads/${b}`]).trim(); } catch (_) { return false; }
  try { return git(['for-each-ref', '--contains', tip, '--count=1', '--format=%(refname)', 'refs/remotes']).trim() !== ''; } catch (_) { return false; }
}

// The worktree `git -C <base> worktree remove <operand>` removes: the path, else the one worktree whose
// path ends in `/<operand>` (git takes a unique ending: `remove lone` for `../ws/lone`). None: null.
function worktreeAt(base, operand) {
  const resolved = resolveDir(operand, base);
  if (fs.existsSync(resolved)) return resolved;
  const tail = `/${toSlash(operand).replace(/^\.\//, '').replace(/\/+$/, '')}`;
  try {
    const list = execFileSync('git', ['-C', base, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    const hits = list.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).filter((p) => toSlash(p).endsWith(tail));
    return hits.length === 1 ? hits[0] : null;
  } catch (_) { return null; }
}

// The upstream (`origin/main`) of the branch checked out at `dir`, or null.
function upstreamOf(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim();
  } catch (_) { return null; }
}

// True when a git that runs takes `-c core.hooksPath=…` (a commit message naming it is text).
function hooksOff(command) {
  return commands(command).map(program).some((w) => {
    const script = innerScript(w);
    if (script !== null) return hooksOff(script);
    return w[0] === 'git' && w.some((a, k) => /^core\.hookspath=/i.test(a) && w[k - 1] === '-c');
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
      process.stderr.write('main-checkout-guard: `git -c core.hooksPath=…` turns the repo\'s checks off; ' +
        'run the git command without it (CLAUDE.md § Irreversible actions: never bypass a check).\n');
      process.exit(2);
    }
    const hit = mainCheckoutWrite(command, cwd || process.cwd());
    if (!hit) process.exit(0);
    const { firstTimeFor, againFor } = require('./lib/block-once.cjs');
    // Said once per repo and git subcommand in a session: a second commit with another message is the same slip.
    // A dir the command itself makes (`mkdir x && git -C x …`) is judged by its nearest existing ancestor.
    let at = hit.dir;
    while (at !== null && !fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
    const repo = at === null ? null : repoTop(at);
    if (!firstTimeFor(sessionId, 'main-checkout-guard', `${repo || '?'}\0${hit.sub || '?'}`)) process.exit(0);
    const local = repo !== null && noRemote(repo);
    const where = local
      ? `worktree from \`${localBase(repo)}\` (this repo has no remote: \`git worktree add <path> -b <branch> ${localBase(repo)}\`, ` +
        'then bring the reviewed branch in with `git merge --ff-only <branch>`, which passes). '
      : 'worktree from `origin/<base>`; to read the latest code: `git fetch`, then `git show origin/<b>:<path>`. ';
    process.stderr.write(
      'main-checkout-guard: this git command writes into the user\'s main checkout. New work goes in its own ' + where +
        'Upkeep passes unforced: `git pull` of the upstream, `git worktree add/move/remove/prune`, `git branch -d`, ' +
        '`git branch -D` of a pushed branch, `git worktree add -B` of a branch with nothing beyond its start point, ' +
        '`git worktree remove --force` of a worktree whose HEAD is pushed and that holds no unsaved file.' +
        againFor(sessionId, `\`git ${hit.sub || '…'}\` in this repo`) + '\n'
    );
    process.exit(2);
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
