'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'main-checkout-guard.cjs');

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-test-'));
  const bare = path.join(root, 'remote.git');
  const main = path.join(root, 'repo');
  const wt = path.join(root, 'wt');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: path.join(root, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const g = (args, cwd) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout;
  };
  fs.mkdirSync(bare);
  g(['init', '--bare', '-b', 'main'], bare);
  g(['clone', bare, main], root);
  fs.writeFileSync(path.join(main, 'a.txt'), '1\n');
  g(['add', '.'], main);
  g(['commit', '-m', 'init'], main);
  g(['push', '-u', 'origin', 'main'], main);
  g(['worktree', 'add', wt, '-b', 'feat/wt', 'origin/main'], main);
  return { root, main, wt, tmp: path.join(root, 'tmp'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function runHook(command, cwd, sessionId, tmpDir, extraEnv = {}) {
  fs.mkdirSync(tmpDir, { recursive: true });
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: sessionId }),
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tmpDir, TEMP: tmpDir, TMP: tmpDir, ...extraEnv },
  });
}

test('main-checkout-guard blocks writes in main checkout (checkout, switch, branch create, commit, merge, reset) and allows in worktree', () => {
  const { main, wt, tmp, cleanup } = makeRepo();
  try {
    const blocked = [
      'git checkout feat/wt',
      'git checkout -b feat/new',
      'git switch -c feat/new',
      'git branch feat/new',
      'git commit -m "wip"',
      'git merge feat/wt',
      'git reset --hard HEAD',
    ];
    for (let i = 0; i < blocked.length; i++) {
      const sid = `mcg-b-${Date.now()}-${i}`;
      const r = runHook(blocked[i], main, sid, tmp);
      assert.equal(r.status, 2, `expected block for "${blocked[i]}" in main checkout`);
      // Second identical call (same repo + subcommand) passes via block-once.
      assert.equal(runHook(blocked[i], main, sid, tmp).status, 0, `expected second call to pass for "${blocked[i]}"`);
      // Same command in linked worktree always passes.
      assert.equal(runHook(blocked[i], wt, `mcg-wt-${i}`, tmp).status, 0, `expected allow in linked worktree for "${blocked[i]}"`);
    }
    // core.hooksPath bypass is always blocked, even in linked worktree.
    assert.equal(runHook('git -c core.hooksPath=/dev/null commit -m x', wt, 'mcg-hp', tmp).status, 2);
  } finally {
    cleanup();
  }
});

test('main-checkout-guard allows upkeep in main checkout (worktree add/remove/prune, branch -d/-D, fetch, pull --ff-only)', () => {
  const { main, tmp, cleanup } = makeRepo();
  try {
    const allowed = [
      'git worktree add ../wt2 -b feat/wt2 origin/main',
      'git worktree remove ../wt',
      'git worktree remove --force ../wt',
      'git worktree prune',
      'git branch -d feat/wt',
      'git branch -D unpushed-local',
      'git branch --list',
      'git branch -a',
      'git fetch origin',
      'git pull --ff-only',
      'git pull --ff-only origin main',
      'git pull origin main',
    ];
    for (const cmd of allowed) {
      const r = runHook(cmd, main, `mcg-up-${Date.now()}`, tmp);
      assert.equal(r.status, 0, `expected upkeep allow for "${cmd}", got stderr: ${r.stderr}`);
    }
  } finally {
    cleanup();
  }
});

test('main-checkout-guard blocks only when it knows the target is the main checkout', () => {
  const { main: mainDir, wt: wtDir, tmp, cleanup } = makeRepo();
  // Bash drops an unquoted `\`, so a Windows path goes into a command with `/`.
  const [main, wt] = [mainDir, wtDir].map((p) => p.split(path.sep).join('/'));
  try {
    const passes = [
      `cd ${wt}; cd not/there/yet; cd ${wt}; git commit -m x`,
      'W=$(mktemp -d)/w; git worktree add -b feat/a "$W" origin/main; cd "$W"; git commit -m x',
      'S=$(mktemp -d); git worktree add --detach $S/w origin/main; git -C $S/w merge feat/wt',
      'W="$ORCA_CHAT_SCRATCH_DIR/w"; git worktree add -b feat/b "$W" origin/main; cd "$W"; git commit -m x',
      'git update-ref -d refs/remotes/pr/1',
      'cd "$(mktemp -d)"; bash -c "git init -q; git commit -m x"',
    ];
    passes.forEach((cmd, i) => {
      const r = runHook(cmd, main, `mcg-unk-${Date.now()}-${i}`, tmp);
      assert.equal(r.status, 0, `expected allow for "${cmd}", got stderr: ${r.stderr}`);
    });
    const blocked = [
      `cd ${wt}; cd ${main}; git commit -m x`,
      `cd not/there/yet; cd ${main}; git commit -m x`,
      `cd "$(mktemp -d)"; bash -c 'cd ${main}; git commit -m x'`,
      `git -C ${main} commit -m x`,
      'cd "$HOME/repo"; git commit -m x',
      'R="$HOME/repo"; git -C "$R" commit -m x',
      'git update-ref refs/heads/main HEAD~1',
      'git update-ref -d refs/heads/feat/wt',
      'git update-ref --stdin',
    ];
    blocked.forEach((cmd, i) => {
      assert.equal(runHook(cmd, cmd.includes('$HOME') ? wt : main, `mcg-kn-${Date.now()}-${i}`, tmp, { HOME: path.dirname(mainDir), USERPROFILE: path.dirname(mainDir) }).status, 2, `expected block for "${cmd}"`);
    });
  } finally {
    cleanup();
  }
});

test('main-checkout-guard review fixes: blocks git.exe writes and allows git branch -qd / -qD', () => {
  const { main, tmp, cleanup } = makeRepo();
  try {
    assert.equal(runHook('git.exe checkout -b feat/win', main, `mcg-exe-${Date.now()}`, tmp).status, 2);
    assert.equal(runHook('git branch -qd feat/old', main, `mcg-qd-${Date.now()}`, tmp).status, 0);
    assert.equal(runHook('git branch -qD feat/old', main, `mcg-qD-${Date.now()}`, tmp).status, 0);
  } finally {
    cleanup();
  }
});
