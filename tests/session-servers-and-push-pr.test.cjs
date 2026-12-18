'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { oldestBashTask } = require('../core/hooks/session-servers-guard.cjs');
const { decide, findPushes, redact } = require('../core/hooks/push-after-pr-guard.cjs');

const SESSIONS_HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'session-servers-guard.cjs');

test('session-servers-guard oldestBashTask finds oldest running background shell-snapshots child under nearest claude ancestor', () => {
  const rows = [
    { pid: '10', ppid: '1', start: 100, args: '/usr/local/bin/claude' },
    { pid: '20', ppid: '10', start: 200, args: 'zsh -c source ~/.claude/shell-snapshots/snap.sh && npm test' }, // own chain
    { pid: '30', ppid: '20', start: 250, args: 'node hook.cjs' }, // self
    { pid: '40', ppid: '10', start: 180, args: 'zsh -c source ~/.claude/shell-snapshots/bg1.sh && sleep 5' }, // sibling older
    { pid: '50', ppid: '10', start: 220, args: 'zsh -c source ~/.claude/shell-snapshots/bg2.sh && sleep 5' }, // sibling newer
    { pid: '60', ppid: '1', start: 50, args: 'zsh -c source ~/.claude/shell-snapshots/other.sh' }, // unrelated parent
  ];
  assert.equal(oldestBashTask(rows, '30'), 180);
  assert.equal(oldestBashTask(rows.filter((r) => r.pid !== '40' && r.pid !== '50'), '30'), null);
  assert.equal(oldestBashTask([{ pid: '30', ppid: '1', start: 10, args: 'node hook.cjs' }], '30'), null);
});

test('session-servers-guard exits 0 cleanly without session_id', () => {
  const r = spawnSync(process.execPath, [SESSIONS_HOOK], { input: '{}', encoding: 'utf8' });
  assert.equal(r.status, 0);
});

// The hook does nothing on Windows (no process environment to read), and the fake lsof/ps are POSIX scripts.
test('session-servers-guard escapes regex metacharacters in session_id', { skip: process.platform === 'win32' }, () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssg-re-'));
  try {
    const sid = 'a+b(c[';
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'lsof'), '#!/bin/sh\nprintf "p999\\ncnode\\nn127.0.0.1:3000\\n"\n');
    fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh
case "$*" in
  *eww*) printf "node server.js CLAUDE_CODE_SESSION_ID=${sid}\\n" ;;
  *ppid=*) printf "1\\n" ;;
  *lstart=*) printf "Wed Nov 18 16:14:03 2026\\n" ;;
  *) exit 1 ;;
esac
`);
    fs.chmodSync(path.join(bin, 'lsof'), 0o755);
    fs.chmodSync(path.join(bin, 'ps'), 0o755);
    const r = spawnSync(process.execPath, [SESSIONS_HOOK], {
      input: JSON.stringify({ session_id: sid }),
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root, TEMP: root, TMP: root },
    });
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout || '{}');
    assert.equal(out.decision, 'block', `expected block for session_id with regex chars, got stdout=${r.stdout}`);
    assert.match(out.reason, /999/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('push-after-pr-guard blocks push to MERGED or CLOSED PR branch, allows OPEN/none, and voices unreadable state', () => {
  const branches = () => ['feat/done'];
  const merged = decide('git push origin feat/done', '/fake/repo', {
    branches,
    reviews: () => [{ id: '#12', state: 'MERGED' }],
  });
  assert.match(merged.block || '', /#12 MERGED/);

  const closed = decide('git push origin feat/done', '/fake/repo', {
    branches,
    reviews: () => [{ id: '#13', state: 'CLOSED' }],
  });
  assert.match(closed.block || '', /#13 CLOSED/);

  const open = decide('git push origin feat/done', '/fake/repo', {
    branches,
    reviews: () => [{ id: '#14', state: 'OPEN' }],
  });
  assert.equal(open.block, undefined);
  assert.deepEqual(open.blind, []);

  const none = decide('git push origin feat/new', '/fake/repo', {
    branches: () => ['feat/new'],
    reviews: () => [],
  });
  assert.equal(none.block, undefined);

  const blind = decide('git push origin feat/x', '/fake/repo', {
    branches: () => ['feat/x'],
    reviews: () => { throw new Error('auth failed'); },
  });
  assert.equal(blind.block, undefined);
  assert.equal(blind.blind.length, 1);
  assert.match(blind.blind[0], /auth failed/);
});

test('push-after-pr-guard skips delete/tag pushes and redacts URL credentials', () => {
  assert.deepEqual(findPushes('git push origin --delete feat/old', '/fake/repo'), []);
  assert.deepEqual(findPushes('git push origin :feat/old', '/fake/repo'), []);
  assert.deepEqual(findPushes('git push origin --tags', '/fake/repo'), []);
  assert.equal(findPushes('git.exe push origin feat/win', '/fake/repo').length, 1);
  assert.equal(redact('https://user:supersecret@github.com/o/r.git'), 'https://***@github.com/o/r.git');
});
