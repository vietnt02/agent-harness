/**
 * tests/hooks.test.cjs - Test suite for Claude hooks and Antigravity bridge helpers.
 * Runs with `node --test "tests/*.test.cjs"`.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/isolated-temp.cjs');
const { htmlPlan } = require('./lib/html-plan.cjs');
const { spawnSync, execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOOKS_DIR = path.join(REPO_ROOT, 'core', 'hooks');
const SETTINGS_FILE = path.join(REPO_ROOT, 'settings', 'claude-settings.shared.json');

const platform = require('../core/hooks/lib/platform.cjs');
const mainCheckoutGuard = require('../core/hooks/main-checkout-guard.cjs');
const tierCGuard = require('../core/hooks/tier-c-guard.cjs');
const userIntent = require('../core/hooks/lib/user-intent.cjs');
const rulesBudget = require('../core/hooks/rules-budget.cjs');
const pushAfterPrGuard = require('../core/hooks/push-after-pr-guard.cjs');
const dispatchSplitGuard = require('../core/hooks/dispatch-split-guard.cjs');
const worktreeAfterRelease = require('../core/hooks/worktree-after-release.cjs');

// ---------------------------------------------------------------------------
// 2. lib/platform.cjs
// ---------------------------------------------------------------------------
// Orca is an Electron app: its data dir is Electron's appData + "orca" (app.getPath('appData'):
// %APPDATA% on Windows, ~/Library/Application Support on macOS, $XDG_CONFIG_HOME or ~/.config on Linux,
// https://www.electronjs.org/docs/latest/api/app#appgetpathname). Seen on machines: TEBO
// %APPDATA%\orca (agent-runtimes, mobile-ws-fallback-port.json), the Mac ~/Library/Application Support/orca.
test('platform.cjs: orcaDataDir is where Orca keeps its data on each OS', () => {
  assert.equal(platform.orcaDataDir('darwin', { HOME: '/Users/alice' }), '/Users/alice/Library/Application Support/orca');
  assert.equal(platform.orcaDataDir('win32', { APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' }), 'C:\\Users\\alice\\AppData\\Roaming\\orca');
  assert.equal(platform.orcaDataDir('win32', { USERPROFILE: 'C:\\Users\\alice' }), 'C:\\Users\\alice\\AppData\\Roaming\\orca', 'no APPDATA: its default');
  assert.equal(platform.orcaDataDir('linux', { XDG_CONFIG_HOME: '/home/alice/.config' }), '/home/alice/.config/orca');
  assert.equal(platform.orcaDataDir('linux', { HOME: '/home/alice' }), '/home/alice/.config/orca', 'no XDG_CONFIG_HOME: its default');
});

// samePath is how hooks tell one path from another (agy config link, the main checkout): Windows paths
// ignore case and slash style (NTFS default), POSIX paths do not.
test('platform.cjs: samePath matches a path the way the OS does', () => {
  assert.ok(platform.samePath('C:\\Users\\Foo\\Bar', 'c:/users/foo/bar', 'win32'));
  assert.ok(platform.samePath('C:\\Users\\Foo\\Bar\\', 'C:\\users\\foo\\bar', 'win32'), 'a trailing separator');
  assert.ok(!platform.samePath('C:\\Users\\Foo\\Bar', 'C:\\Users\\Foo\\Baz', 'win32'));
  assert.ok(platform.samePath('/Users/foo/bar/', '/Users/foo/bar', 'darwin'));
  assert.ok(!platform.samePath('/Users/foo/bar', '/Users/foo/baz', 'darwin'));
});

// ---------------------------------------------------------------------------
// 3. rules budget (CI) and push-after-pr-guard
// ---------------------------------------------------------------------------
test('rules-budget (tools): a tracked rule file or the total over budget fails CI; at the budget it passes', () => {
  const budget = require('../tools/rules-budget.cjs');
  assert.deepEqual(budget.overBudget(path.join(__dirname, '..', 'core')), [], 'this checkout fits');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-'));
  try {
    const rules = path.join(dir, 'rules', 'agent-harness');
    fs.mkdirSync(rules, { recursive: true });
    const cap = budget.BUDGETS['CLAUDE.md'];
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'ữ'.repeat(cap));
    assert.deepEqual(budget.overBudget(dir), [], 'at the budget, counted in characters, passes');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'ữ'.repeat(cap + 1));
    fs.writeFileSync(path.join(rules, 'new.md'), 'x'.repeat(budget.NEW_FILE_CHARS + 1));
    assert.deepEqual(budget.overBudget(dir).slice(0, 2), [`CLAUDE.md ${cap + 1}/${cap}`, `rules/agent-harness/new.md ${budget.NEW_FILE_CHARS + 1}/${budget.NEW_FILE_CHARS}`],
      'a new rule file gets the new-file budget');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'x'.repeat(cap));
    fs.writeFileSync(path.join(rules, 'new.md'), 'x'.repeat(budget.NEW_FILE_CHARS));
    for (const f of ['a.md', 'b.md']) fs.writeFileSync(path.join(rules, f), 'x'.repeat(budget.NEW_FILE_CHARS));
    assert.match(budget.overBudget(dir).join(' '), new RegExp(`^total \\d+/${budget.TOTAL_CHARS}$`), 'files each within budget can still pass the total');
    fs.mkdirSync(path.join(dir, 'rules', 'mine'));
    fs.writeFileSync(path.join(dir, 'rules', 'mine', 'identities.md'), 'x'.repeat(50000));
    fs.rmSync(path.join(rules, 'a.md'));
    fs.rmSync(path.join(rules, 'b.md'));
    fs.writeFileSync(path.join(rules, 'new.md'), 'x');
    assert.deepEqual(budget.overBudget(dir), [], 'a personal rules/mine file holds no budget');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('push-after-pr-guard: the hook reads the directory, remote and branch of each real push, past flags, quoting and wrappers', () => {
  const base = path.resolve('/r');
  // Each push the hook would check shows as one line naming what it would ask GitHub/GitLab about.
  const asked = (c) => pushAfterPrGuard.decide(c, base, {
    branches: (p) => (p.refspecs.length ? p.refspecs : ['(current)']),
    reviews: (dir, remote, branch) => { throw new Error(`${dir}|${branch}`); },
  }).blind;
  const at = (dir, remote, branch) => `"${branch}" (${remote || 'remote của nhánh'}): ${dir}|${branch}`;
  assert.deepEqual(asked('git push -o ci.skip origin feat'), [at(base, 'origin', 'feat')]);
  assert.deepEqual(asked('git push --push-option ci.skip up a:b'), [at(base, 'up', 'a:b')]);
  assert.deepEqual(asked('git -c core.sshCommand="ssh -i k" push origin feat'), [at(base, 'origin', 'feat')]);
  assert.deepEqual(asked('cd sub && git -C "a b" push'), [at(path.resolve(base, 'sub', 'a b'), null, '(current)')]);
  assert.deepEqual(asked('git push origin --delete old'), []);
  assert.deepEqual(asked('git push origin :old'), [], 'an empty source deletes');
  assert.deepEqual(asked('git push 2>&1 | tail -3'), [at(base, null, '(current)')], 'a bare push: the branch\'s own remote');
  assert.deepEqual(asked('git push origin feat > log 2>&1'), [at(base, 'origin', 'feat')]);
  assert.deepEqual(asked('git push --repo up'), [at(base, 'up', '(current)')]);
  assert.deepEqual(asked('git push --repo=up'), [at(base, 'up', '(current)')]);
  assert.deepEqual(asked('git status'), []);
  assert.deepEqual(asked('WT=/w/t\ncd $WT && git push -u origin feat'), [at(path.resolve('/w/t'), 'origin', 'feat')], 'a variable the command set');
  assert.deepEqual(asked('export WT=/w; D=${WT}/t; git -C "$D" push'), [at(path.resolve('/w/t'), null, '(current)')]);
  for (const unknown of ['cd $UNSET && git push', 'WT=$(pwd); cd $WT && git push', 'WT=/a; unset WT; git -C $WT push',
    'bash -c "cd $UNSET && git push"', 'cd $UNSET && bash -c "git push"'])
    assert.deepEqual(asked(unknown), [], `a directory that cannot be known here is skipped: ${unknown}`);
  for (const text of ["git commit -F - <<'EOF'\nthen git push origin merged\nEOF", 'echo "git push origin merged"',
    "node -e 'run(`git push origin merged`)'", '# git push origin merged'])
    assert.deepEqual(asked(text), [], `text is not a push: ${text}`);
  assert.deepEqual(asked('(cd sub && git push); git push'), [at(path.resolve(base, 'sub'), null, '(current)'), at(base, null, '(current)')], 'a cd inside (…) ends with it');
  assert.deepEqual(asked('/usr/bin/git push origin feat'), [at(base, 'origin', 'feat')]);
  for (const real of ['eval git push origin feat', 'sh -c "git fetch && git push origin feat"',
    'doas git push origin feat', 'stdbuf -oL git push origin feat', 'time -p git push origin feat'])
    assert.deepEqual(asked(real), [at(base, 'origin', 'feat')], `a real push: ${real}`);
  assert.deepEqual(asked("bash -c 'cd /x; git push origin feat'"), [at(path.resolve('/x'), 'origin', 'feat')]);
  assert.deepEqual(asked('env -C /x git push origin feat'), [at(path.resolve('/x'), 'origin', 'feat')]);
  assert.equal(pushAfterPrGuard.redact('https://x-access-token:SECRET@github.com/a/b.git'), 'https://***@github.com/a/b.git');
});

test('push-after-pr-guard: a push whose directory cannot be known or is not made yet says nothing', () => {
  const reviews = () => { throw new Error('must not be asked'); };
  const r = pushAfterPrGuard.decide('cd $UNSET && git push origin feat', '/r', { reviews, branches: (p) => p.refspecs });
  assert.deepEqual(r, { blind: [] });
  const gone = pushAfterPrGuard.decide('cd /no/such/dir/xyz && git push origin feat', '/r');
  assert.deepEqual(gone, { blind: [] }, 'a worktree the same command makes');
});

test('push-after-pr-guard: blocks a merged or closed branch, voices what it could not read', () => {
  const states = { merged: [{ id: '#1', state: 'MERGED' }], closed: [{ id: '!2', state: 'CLOSED' }],
    reopened: [{ id: '#3', state: 'MERGED' }, { id: '#4', state: 'OPEN' }], fresh: [] };
  const reviews = (dir, remote, branch) => {
    if (branch === 'broken') throw Object.assign(new Error('Command failed: gh pr list'), { stderr: 'warn\nHTTP 401: Bad credentials\n' });
    return states[branch];
  };
  const decide = (c) => pushAfterPrGuard.decide(c, '/r', { reviews, branches: (p) => p.refspecs });
  assert.match(decide('git push origin merged').block, /"merged" already had #1 MERGED/);
  assert.match(decide('git push origin closed').block, /!2 CLOSED/);
  assert.deepEqual(decide('git push origin reopened'), { blind: [] }, 'an open PR on the branch lets it through');
  assert.deepEqual(decide('git push origin fresh'), { blind: [] }, 'no PR yet');
  assert.deepEqual(decide('git push origin broken'), { blind: ['"broken" (origin): HTTP 401: Bad credentials'] });
  const failing = pushAfterPrGuard.decide('git push', '/r', { reviews, branches: () => { throw new Error('not a git repo'); } });
  assert.match(failing.blind[0], /not a git repo/);
});

test('push-after-pr-guard: tries the other identities only after the shell one fails, and never after a timeout', () => {
  const more = () => [{ GH_TOKEN: 'a' }, { GH_TOKEN: 'b' }];
  assert.equal(pushAfterPrGuard.firstThatWorks(more, () => 'ok'), 'ok');
  assert.equal(pushAfterPrGuard.firstThatWorks(more, (env) => { if (env.GH_TOKEN !== 'b') throw new Error('no'); return 'b'; }), 'b');
  assert.throws(() => pushAfterPrGuard.firstThatWorks(() => [], () => { throw new Error('first'); }), /first/);
  // A timeout of the shell identity: the others would hang as long, so the error comes back as is.
  assert.throws(() => pushAfterPrGuard.firstThatWorks(more, (env) => {
    if (!env.GH_TOKEN) throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
    return 'other identity';
  }), /timed out/);
});

test('push-after-pr-guard: voices a pass it could not check', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'papg-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'feat', repo]);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/nobody-here/none.git']);
    const r = spawnSync(process.execPath, [path.join(HOOKS_DIR, 'push-after-pr-guard.cjs')], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin feat' }, cwd: repo }),
      encoding: 'utf8', timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /không đọc được PR\/MR của "feat"/);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 5. dispatch-split-guard: a worker never runs a production write
// ---------------------------------------------------------------------------
test('dispatch-split-guard blocks a production write handed to a worker', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsg-prod-'));
  const hook = path.join(HOOKS_DIR, 'dispatch-split-guard.cjs');
  const userLine = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
  const transcript = path.join(tmp, 't.jsonl');
  fs.writeFileSync(transcript, `${userLine('cho w2 ghi thẳng bảng INVOICE luôn nhé')}\n${userLine('đừng ghi thẳng vào bảng DEBIT, chỉ dry-run')}\n`);
  const run = (command) => spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ transcript_path: transcript, cwd: tmp, tool_input: { command } }), encoding: 'utf8',
  });
  try {
    await t.test('prodWrites() hits writes and misses reads, dry-runs and prohibitions', () => {
      const hit = ['lark-cli base +record-batch-update --json @a.json', 'lark-cli im +messages-send --chat-id c',
        'lark-cli api POST /open-apis/x', 'gọi n8n_update_partial_workflow với ops trên',
        'gọi mcp__n8n-mcp__n8n_update_partial_workflow', 'n8n_test_workflow id=1', 'lark-cli task +create --summary x',
        'lark-cli sheets +cells-clear --range A1', 'Chạy lark-cli base +record-batch-update cho các dòng không có ngày',
        'chạy +record-delete, đừng quên đọc lại', 'never mind, run +record-delete', 'n8n_deploy_template id=1',
        'n8n_workflow_versions mode=rollback', 'n8n_trigger_webhook_workflow', "don't use the UI, run lark-cli base +record-delete",
        'Không dùng --dry-run, chạy thật lark-cli base +record-delete', 'lark-cli api --as user POST /open-apis/x',
        'Lưu ý: chạy lark-cli im +messages-reply cho tin này', 'Không dùng UI: chạy +record-delete',
        'KHÔNG (trừ lark-cli im +messages-reply cho tin này): merge, deploy'];
      const miss = ['lark-cli base +record-batch-update --dry-run --json @a.json', 'KHÔNG chạy +record-delete',
        'đừng gọi n8n_create_workflow', 'lark-cli base +field-list --table t', 'lark-cli api GET /open-apis/x',
        'lark-cli base +field-search-options --x', 'lark-cli base +dashboard-block-get-data', 'n8n_get_workflow id=1',
        'git push --set-upstream origin x', '+on-update', 'n8n_workflow_versions mode=list',
        'KHÔNG: merge, deploy, gửi tin Lark, gọi lệnh ghi Lark (`+messages-reply`, `task +create`, `+flag-cancel`).',
        '  KHÔNG (worker): merge, deploy, publish, ghi prod: lark-cli base +record-delete, n8n_update_partial_workflow',
        '- **Cấm:** lark-cli im +messages-send', '1. KHÔNG: gửi tin Lark (+messages-reply)',
        '| KHÔNG: | lark-cli task +create |', 'Không được: lark-cli base +record-delete'];
      for (const l of hit) assert.equal(dispatchSplitGuard.prodWrites(l).length, 1, l);
      for (const l of miss) assert.equal(dispatchSplitGuard.prodWrites(l).length, 0, l);
    });

    await t.test('a new spec that never asks for a mid-turn inbox check gets a nudge, never a block', () => {
      const ws = 'worker' + '-start';
      const spec = (name, body) => { fs.writeFileSync(path.join(tmp, name), body); return name; };
      const flags = '--agent antigravity --model gemini-3.8-flash --effort high';
      const cmd = (rest) => `# Track: w9 ← rà [a.py]\ncd "${tmp}" && orca orchestration ${ws} ${rest} ${flags}`;
      const yes = spec('yes.md', 'Rà a.py. Chạy `orca orchestration check --peek` trước mỗi commit.');
      const no = spec('no.md', 'Rà a.py, báo lại.');
      const neg = spec('neg.md', 'Rà a.py. Đừng chạy `orca orchestration check --peek`.');
      const block = (c, why) => {
        const r = run(c);
        assert.equal(r.status, 0, `${why}: ${r.stderr}`);
        assert.match(r.stdout, /additionalContext.*inbox mid-turn/, why);
      };
      const pass = (c, why) => {
        const r = run(c);
        assert.equal(r.status, 0, `${why}: ${r.stderr}`);
        assert.doesNotMatch(r.stdout, /inbox mid-turn/, why);
      };
      block(cmd(`--spec-file ${no}`), 'spec without it');
      block(cmd(`--spec-file ${neg}`), 'a negated mention');
      block(`# nhắc: check --peek\n${cmd(`--spec-file ${no}`)}`, 'a comment in the command is not the spec');
      block(`orca orchestration check --peek; ${cmd(`--spec-file ${no}`)}`, 'the coordinator checking is not the spec');
      block(`${cmd(`--spec-file ${yes}`)}; orca orchestration ${ws} --spec-file ${no} ${flags}`, 'each dispatch is judged');
      block(`orca orchestration task-create --spec 'Rà a.py'`, 'task-create brings a spec too');
      block(`# Track: w9 ← rà [a.py]\ncd "${tmp}" && D=$(orca orchestration ${ws} --spec-file ${no} ${flags} --json)`, 'a dispatch inside $(…)');
      block(`T=\`orca orchestration task-create --spec 'Rà a.py'\``, 'a task-create inside backticks');
      block(`git commit -m "don't"; T=\`orca orchestration task-create --spec 'Rà a.py'\``, 'a lone quote inside "…" hides nothing');
      block(`cat > /tmp/n <<'EOF'\nDon't push.\nEOF\nT=\`orca orchestration task-create --spec 'Rà a.py'\``, 'a quote in a heredoc body hides nothing');
      block(cmd(`--spec-file ${no} --task-title x`), '--task-title is not --task');
      pass(cmd(`--spec "Không push; chạy orca orchestration check --peek sau mỗi 10 lệnh"`), 'a `;` inside the inline spec');
      pass(cmd(`--spec "$(cat <<'EOF'\nRà a.py.\nChạy orca orchestration check --peek trước mỗi commit.\nEOF\n)"`), 'a heredoc spec');
      block(cmd(`--spec "$(cat <<'EOF'\nRà a.py.\nEOF\n)"`), 'a heredoc spec without it');
      pass(cmd('--spec "$SPEC"'), 'an inline spec in a variable is not judged');
      const two = (a, b) => `${cmd(`--spec "$(cat <<'EOF'\n${a}\nEOF\n)"`)}\norca orchestration ${ws} --spec "$(cat <<'EOF'\n${b}\nEOF\n)" ${flags}`;
      block(two('Chạy orca orchestration check --peek.', 'Rà b.py.'), 'each heredoc spec is read from its own body');
      pass(`cat > /tmp/x <<'EOF'\nnotes\nEOF\n${cmd(`--spec "$(cat <<'EOF'\nChạy orca orchestration check --peek.\nEOF\n)"`)}`, 'an earlier heredoc is not the spec');
      pass(cmd(`--spec-file ${yes}`), 'spec with it');
      pass(cmd(`--spec "Rà a.py; chạy orca orchestration check --unread --peek sau mỗi 10 lệnh"`), 'inline, other flags between');
      const codex = (f) => `cd "${tmp}" && orca orchestration ${ws} --spec-file ${no} ${f} --model m --effort high`;
      pass(codex('--agent codex'), 'a codex worker cannot run the Orca CLI');
      pass(codex('--agent=codex'), 'the `=` form');
      block(`${codex('--agent codex')}; orca orchestration ${ws} --spec-file ${no} ${flags}`, 'another agent beside it is judged');
      pass(cmd('--task task_1 --retry-of ctx_1'), 'a --task retry runs a Task already judged');
      pass(cmd('--spec-file "$F"'), 'a spec path in a variable is not judged');
      pass(cmd('--spec-file missing.md'), 'an unreadable spec is not judged');
      pass(`orca orchestration ${ws} --help`, 'help');
    });

    await t.test('the words of a dispatch inside a quoted string are not a dispatch', () => {
      const ws = 'worker' + '-start';
      for (const c of [`git commit -m "docs: mô tả \\\`orca orchestration ${ws}\\\` trong skill"`,
        `orca orchestration send --to w1 --message "ví dụ: D=\\$(orca orchestration ${ws} --spec-file a.md)"`,
        `gh pr create --body 'Docs: \`orca orchestration send\` rồi lark-cli base +record-update'`,
        `CMD='cd /x && orca orchestration ${ws} --spec-file a.md'; echo "$CMD"`,
        `python3 -c "print('cd /x && orca orchestration ${ws} --spec-file a.md')"`,
        `cat > /tmp/s.md <<'EOF'\norca orchestration ${ws} --spec-file a.md\nEOF`]) {
        const r = run(c);
        assert.equal(r.status, 0, `${c}: ${r.stderr}`);
      }
    });

    await t.test('send with an inline write is blocked', () => {
      const res = run('orca orchestration send --to dispatch:ctx_1 --subject s --body "chạy lark-cli base +record-batch-update --json @a.json"');
      assert.equal(res.status, 2);
      assert.match(res.stderr, /production write/);
    });

    await t.test('worker-start reading the write from --spec-file is blocked', () => {
      fs.writeFileSync(path.join(tmp, 'spec.md'), '# Việc\n\n1. lark-cli base +record-delete --record-id r1\n');
      const res = run('orca orchestration worker-start --spec-file spec.md --agent antigravity --model m --effort high');
      assert.equal(res.status, 2);
    });

    await t.test('reply approving a write is blocked', () => {
      const res = run('orca orchestration reply --id m1 --body "duyệt, chạy luôn lark-cli base +record-batch-update --json @a.json"');
      assert.equal(res.status, 2);
    });

    await t.test('a python heredoc taking a write line out of a message is code, not worker text', () => {
      const write = 'Lưu ý: chạy lark-cli im +messages-reply cho tin này';
      const fix = (file) => `python3 - "${file}" <<'EOF'\nimport sys\np=sys.argv[1]; s=open(p).read()\n` +
        `s=s.replace('${write}', 'chỉ sửa tài liệu, không chạy lệnh reply')\nopen(p,'w').write(s)\nEOF\n` +
        `orca orchestration reply --id m1 --body "$(cat ${file})"`;
      fs.writeFileSync(path.join(tmp, 'clean.md'), 'chỉ sửa tài liệu, không chạy lệnh reply\n');
      fs.writeFileSync(path.join(tmp, 'dirty.md'), `${write}\n`);
      const clean = run(fix('clean.md'));
      assert.equal(clean.status, 0, clean.stderr);
      assert.equal(run(fix('dirty.md')).status, 2, 'the file sent still holds the write');
      const written = run(`cat > fresh.md <<'EOF'\n${write}\nEOF\norca orchestration reply --id m1 --body "$(cat fresh.md)"`);
      assert.equal(written.status, 2, 'a message written by cat in the same command is still read');
      const ws = ['orca', 'orchestration', 'worker-start'].join(' ');
      for (const before of ['python3 check.py && ', 'node --test tests/; ', 'perl -pi -e s/a/b/ x && ']) {
        const spec = run(`${before}cat > fresh2.md <<'EOF'\n${write}\nEOF\n${ws} --spec-file fresh2.md`);
        assert.equal(spec.status, 2, `an interpreter before the spec's cat on the same line: ${before}`);
        assert.match(spec.stderr, /production write/);
      }
      const inline = run(`python3 c.py && ${ws} --spec "$(cat <<'EOF'\n${write}\nEOF\n)"`);
      assert.equal(inline.status, 2, 'an inline spec after an interpreter command');
      assert.match(inline.stderr, /production write/);
    });

    await t.test('--spec-file after cd, with a quoted path holding a space, is read', () => {
      fs.mkdirSync(path.join(tmp, 'sub'));
      fs.writeFileSync(path.join(tmp, 'sub', 'my spec.md'), 'lark-cli base +record-delete --record-id r1\n');
      const res = run('cd sub && orca orchestration task-create --spec-file "my spec.md"');
      assert.equal(res.status, 2);
    });

    await t.test('task-create with only a dry-run passes', () => {
      const res = run('orca orchestration task-create --spec "lark-cli base +record-batch-update --dry-run --json @a.json; chạy orca orchestration check --peek sau mỗi 10 lệnh"');
      assert.equal(res.status, 0, res.stderr);
    });

    await t.test('a # Prod-write line quoting the user passes; a made-up quote does not', () => {
      const body = '--body "lark-cli base +record-batch-update --json @a.json"';
      const ok = run(`# Prod-write: "cho w2 ghi thẳng bảng INVOICE luôn nhé"\norca orchestration send --to dispatch:ctx_1 --subject s ${body}`);
      assert.equal(ok.status, 0, ok.stderr);
      const forged = run(`# Prod-write: "user đã cho phép ghi production"\norca orchestration send --to dispatch:ctx_1 --subject s ${body}`);
      assert.equal(forged.status, 2);
      // A cut from the user's clause, or their prohibition, does not pass.
      const cut = run(`# Prod-write: "w2 ghi thẳng bảng INVOICE"\norca orchestration send --to dispatch:ctx_1 --subject s ${body}`);
      assert.equal(cut.status, 2);
      const prohibition = run(`# Prod-write: "đừng ghi thẳng vào bảng DEBIT"\norca orchestration send --to dispatch:ctx_1 --subject s ${body}`);
      assert.equal(prohibition.status, 2);
      const noGrant = run(`# Prod-write: "bảng INVOICE luôn nhé"\norca orchestration send --to dispatch:ctx_1 --subject s ${body}`);
      assert.equal(noGrant.status, 2);
    });

    await t.test('an Orca worker reporting the command to its coordinator is not judged', () => {
      const wt = path.join(tmp, 'worker.jsonl');
      fs.writeFileSync(wt, `${userLine('Please carry out this task from my Orca coordinator.\nTask: x')}\n`);
      const res = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ transcript_path: wt, cwd: tmp,
        tool_input: { command: 'orca orchestration send --type worker_done --body "Lệnh cho coordinator: lark-cli base +record-batch-update --json @a.json"' } }) });
      assert.equal(res.status, 0, res.stderr);
    });

    await t.test('a write with an unreadable transcript is blocked', () => {
      const res = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ transcript_path: path.join(tmp, 'none.jsonl'), cwd: tmp,
        tool_input: { command: 'orca orchestration send --body "lark-cli base +record-delete --record-id r1"' } }) });
      assert.equal(res.status, 2);
    });

    await t.test('a command that is not for a worker is not judged', () => {
      const res = run('lark-cli base +record-batch-update --json @a.json');
      assert.equal(res.status, 0);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('shell-words: innerScript reads -c only among the shell\'s own options', () => {
  const { innerScript } = require('../core/hooks/lib/shell-words.cjs');
  for (const [w, out] of [[['bash', '-c', 'x'], 'x'], [['sh', '-lc', 'x'], 'x'], [['bash', '-euo', 'pipefail', '-c', 'x'], 'x'],
    [['bash', '--norc', '-c', 'x'], 'x'], [['bash', '-o', 'pipefail', '-c', 'x'], 'x'], [['sh', 'script.sh', '-c', 'git push'], null],
    [['bash', './run.sh', '-c'], null], [['bash', 'x.sh'], null], [['eval', 'a', 'b'], 'a b'],
    [['bash', '--rcfile', 'f', '-c', 'x'], 'x'], [['bash', '--init-file', 'f', '-c', 'x'], 'x'], [['zsh', '--emulate', 'sh', '-c', 'x'], 'x'],
    [['bash', '--rcfile=f', '-c', 'x'], 'x'], [['bash', '-c', '--', 'x'], 'x'], [['bash', '-co', 'pipefail', 'x'], 'x'],
    [['bash', '-oc', 'pipefail', 'x'], 'x'], [['bash', '--', '-c', 'x'], null], [['bash', '-O', 'extglob', '-c', 'x'], 'x'],
    [['bash', '-c', 'x', 'sh', 'a'], 'x'], [['bash', '-c', '-e', 'x'], 'x'], [['sh', '-c', '-o', 'pipefail', 'x'], 'x'],
    [['bash', '-c', '-e', '--', 'x'], 'x'], [['bash', '-o', 'pipefail', '-oc', 'x'], null]])
    assert.equal(innerScript(w), out, JSON.stringify(w));
});

test('shell-words: a backslash in double quotes escapes only $ ` " \\', () => {
  const { commands } = require('../core/hooks/lib/shell-words.cjs');
  assert.deepEqual([...commands('echo "a\\b \\$x \\" \\\\"')[0]], ['echo', 'a\\b $x " \\']);
});

test('main-checkout-guard: only git that runs is a git write', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-echo-'));
  execFileSync('git', ['init', '-q', tmp]);
  const linked = path.join(tmp, 'linked');
  fs.writeFileSync(path.join(tmp, 'f'), 'x');
  execFileSync('git', ['-C', tmp, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
  execFileSync('git', ['-C', tmp, 'worktree', 'add', '-q', linked]);
  const writes = (command) => mainCheckoutGuard.writesMainCheckout(command, tmp);
  // Bash command strings use forward slashes: a shell reads `\` as an escape (Git Bash on Windows too).
  const L = linked.split(path.sep).join('/');
  const T = tmp.split(path.sep).join('/');
  const H = execFileSync('git', ['-C', tmp, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
  try {
    await t.test('git quoted as text, in a comment or a heredoc passes', () => {
      for (const c of [
        'echo "Worktree: \\`git fetch origin x && git checkout --detach abc\\`."',
        "{ echo '# Spec'; echo \"run: git fetch && git checkout x\"; } > /tmp/w1.md",
        'printf "%s\\n" "git -C repo reset --hard && git merge x" > /tmp/s.md',
        'echo hi \\&\\& git checkout x',
        "echo 'Run `git fetch` && git checkout x' > /tmp/spec.md",
        "echo 'see $(git rev-parse HEAD) && git merge x' > /tmp/spec.md",
        'if true; then :; else echo "a && git checkout x"; fi',
        'command echo "a && git checkout x"',
        '# git checkout main',
        "cat > /tmp/s.md <<'EOF'\ngit checkout main\nEOF",
        `cd "${L}" && git checkout -q HEAD`,
        `git -C "${L}" reset --hard`,
        'git fetch origin && git show origin/main:f',
        `WT="${L}"\ncd $WT && git commit -q --allow-empty -m x`,
        `export WT="${L}"; git -C "\${WT}" reset --hard`,
        `WT="${L}"; git -C "$WT" commit -m "$(date)"`,
      ]) assert.equal(writes(c), false, c);
    });
    await t.test('git that runs stays gated, whatever text surrounds it', () => {
      for (const c of [
        'echo start; git checkout main',
        'echo "a" && git merge feat',
        'echo "$(git checkout main)"',
        'echo "x" "$(git reset --hard)"',
        'echo "`true && git checkout main`"',
        'echo `git checkout main`',
        'echo "${x:-`git checkout main`}"',
        'git commit -m "echo x"',
        `grep "a;echo it's" f && git checkout main`,
        "echo $'it\\'s'; git checkout main",
        "# note; echo can't hurt\ngit checkout main",
        `ls "x|echo don't" ; git reset --hard`,
        'echo "a\\"b" && git checkout main',
        `cd "${L}" && cd .. && git stash`,
        `git -C "${L}" -C .. branch -D x`,
        'sudo git clean -fd',
        'echo "$(printf "%s" x; git checkout main)"',
        `echo "$(printf '"')" && git checkout main`,
        'out="$(git log -1 --format="%H" && git reset --hard)"',
        'bash -c "true; git checkout main"',
        'eval "true; git checkout main"',
        'sh -c "git checkout main"',
        ...['-u', '-m wip', '--keep-index', 'save wip', 'branch tmp', 'store abc'].map((a) => `git stash ${a}`),
        'git branch -f main HEAD~1',
        'git branch -Df x',
        'git update-ref refs/heads/main HEAD~1',
        'git tag -f v1',
        `git --work-tree . checkout main`,
        `cd "${L}" && git --work-tree="${T}" checkout main`,
        `cd "${L}" && GIT_WORK_TREE="${T}" git checkout main`,
        'xargs -J % git branch -D %',
        `cd "${L}" && env -C "${T}" git checkout main`,
        `(cd "${L}" && git status); git checkout main`,
        `x=$(cd "${L}"; pwd); git checkout main`,
        `cd "${L}" && pushd "${T}" && git checkout main`,
        `cd "${L}" && cd -- "${T}" && git checkout main`,
        `cd "${L}" && cd -P "${T}" && git checkout main`,
        `cd "${L}" && M="${T}"; cd $M && git checkout main`,
        `cd "${L}" && cd $UNSET && git checkout main`,
        `WT=$(pwd); cd "${L}" && cd $WT && git checkout main`,
        ...['if true; then WT=.; fi', '{ WT=.; }', 'unset WT', 'for WT in .; do :; done', 'read WT </dev/null', 'export WT=. OTHER']
          .map((rebind) => `WT="${L}"; ${rebind}; git -C "$WT" commit -m x`),
        `cd "${L}" && cd - && git checkout main`,
        `cd "${L}" && cd "${L}/not-made-yet" && git checkout main`,
        'cat <<EOF > /tmp/x && git checkout main\nbody\nEOF',
        'cat > /tmp/f <<EOF\n$(git checkout main)\nEOF',
      ]) assert.equal(writes(c), true, c);
    });
    await t.test('printed text after a substitution, or under a dashed heredoc tag, is not run', () => {
      for (const c of [
        'gh pr create --body "see $(date); git checkout main"',
        'echo "$(date) \\$(git checkout main)"',
        "cat <<'END-X'\ngit checkout main\nEND-X",
        "cat > /tmp/f <<'EOF'\n$(git checkout main)\nEOF",
        `(cd "${L}" && git checkout -q HEAD)`,
        `cd "${L}" && x=$(cd "${T}"; pwd) && git checkout -q HEAD`,
        `cd "${L}" && bash -c "git checkout -q HEAD"`,
        'ssh host "git checkout main"',
        `cd -- "${L}" && git checkout -q HEAD`,
        'git stash list',
        'git branch -a',
        'git tag -l',
      ]) assert.equal(writes(c), false, c);
    });
    await t.test('upkeep that starts no work in the checkout passes: pull, worktree add/move/remove, a safe branch delete', () => {
      for (const c of [
        'git pull --ff-only',
        'bash -lc \'git pull\'',
        'timeout 30 git pull',
        'git pull -q --ff-only origin',
        'git pull --rebase',
        'git pull --depth 1 origin',
        'git pull -X theirs origin',
        'git pull -s ours origin',
        'git pull -Xdiff-algorithm=patience',
        'git worktree add -q ../wt -b fix/x origin/main',
        'git worktree add -bfix/x ../wt origin/main',
        'git worktree add -Bx ../wt origin/main',
        'git worktree add -qBx ../wt origin/main',
        'git worktree remove ../wt',
        'git worktree move ../wt ../wt2',
        'git worktree prune',
        'git branch -d fix/x feat/y',
        'git branch --delete fix/x',
        'xargs -s 100 git branch -d',
      ]) assert.equal(writes(c), false, c);
      for (const c of [
        'git worktree remove --force ../wt',
        'git worktree remove --forc ../wt',
        'git worktree remove -ff ../wt',
        'git worktree move -f ../wt ../wt2',
        `git worktree add -B${H} ../wt origin/main`,
        `git worktree add -qB${H} ../wt origin/main`,
        'git worktree add -fq ../wt x',
        'git worktree add -fB x ../wt',
        'git branch -df x',
        'git branch -fd x',
        'git branch --force -d x',
        'git pull origin feat/x',
        'git pull origin main',
        'git pull --squash origin',
        'git pull --no-commit',
        'git pull --no-ff',
        'git pull --force origin main:main',
        'git pull origin +main:main',
        'git pull -f',
        'git worktree remove -f ../wt',
        'git worktree add --force ../wt main',
        'git branch -d -f x',
        'git branch --delete --force x',
      ]) assert.equal(writes(c), true, c);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worktree-after-release: reads the worktree from either worker-show shape, and says when it cannot', () => {
  const show = (result) => () => JSON.stringify({ ok: true, result });
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'war-')));
  try {
    execFileSync('git', ['init', '-q', path.join(tmp, 'main')]);
    execFileSync('git', ['-C', path.join(tmp, 'main'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    const wt = path.join(tmp, 'wt');
    execFileSync('git', ['-C', path.join(tmp, 'main'), 'worktree', 'add', '-q', wt]);
    assert.equal(worktreeAfterRelease.linkedWorktree('ctx_1', show({ workspace: `id::${wt}` })), wt);
    assert.equal(worktreeAfterRelease.linkedWorktree('ctx_1', show({ worker: { worktreeId: `id::${wt}` } })), wt);
    assert.equal(worktreeAfterRelease.linkedWorktree('ctx_1', show({ workspace: `id::${path.join(tmp, 'main')}` })), null);
    assert.throws(() => worktreeAfterRelease.linkedWorktree('ctx_1', show({ state: 'succeeded' })), /workspace/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worktree-after-release: a worker Orca released by itself is reminded when worker-show reports it', () => {
  const ids = worktreeAfterRelease.releasedIds;
  const show = 'orca orchestration worker-show --dispatch ctx_ab12 --json';
  // Both shapes as Orca printed them for a released worker (--json and plain).
  const json = '{"ok":true,"result":{"dispatchId":"ctx_ab12","state":"succeeded","terminalState":"released","workspace":"w::/x"}}';
  const plain = 'dispatchId=ctx_ab12 state=succeeded stage=settled terminalState=released workspace=w::/x';
  assert.deepEqual(ids(show, json), ['ctx_ab12']);
  assert.deepEqual(ids('orca orchestration worker-show --dispatch ctx_ab12', plain), ['ctx_ab12']);
  assert.deepEqual(ids('orca orchestration worker-release --dispatch ctx_ab12', ''), ['ctx_ab12']);
  assert.deepEqual(ids(show, json.replace('"released"', '"retained"')), [], 'still open: no reminder');
  assert.deepEqual(ids(`echo "${show}"`, json), [], 'text naming worker-show runs nothing');
  const other = '{"ok":true,"result":{"dispatchId":"ctx_cd34","state":"abandoned","terminalState":"retained","workspace":"w::/y"}}';
  assert.deepEqual(ids(`${show}; orca orchestration worker-show --dispatch ctx_cd34 --json`, `${json}\n${other}`), ['ctx_ab12'],
    'each dispatch by its own record');
  // `--full` prints the record over many lines (fields as Orca 1.4.263 printed them).
  const full = (terminalState) => JSON.stringify({ ok: true, result: {
    dispatch: { id: 'ctx_ab12', status: 'completed' },
    worker: { dispatchId: 'ctx_ab12', state: 'succeeded', worktreeId: 'w::/x' },
    projection: { liveness: { verdict: 'exited' }, resource: { state: terminalState, terminalState } },
  } }, null, 2);
  assert.deepEqual(ids(`${show} --full`, full('released')), ['ctx_ab12']);
  assert.deepEqual(ids(`${show} --full`, full('retained')), []);
});

test('worktree-after-release: a refused release keeps its worktree; dirty file names stay whole', () => {
  // Both texts as Orca printed them (plain and --json).
  const plain = 'error: dispatch_inactive: Dispatch ctx_0b4e4e10585e is ready; only a settled worker can release. Use worker-stop to cancel an active worker.';
  const json = '{"ok":false,"error":{"code":"dispatch_inactive","message":"Dispatch ctx_6ed1b7b55ec6 is start_unknown; only a settled worker can release."}}';
  assert.match(worktreeAfterRelease.refused('ctx_0b4e4e10585e', plain), /worker-stop --dispatch ctx_0b4e4e10585e/);
  assert.match(worktreeAfterRelease.refused('ctx_6ed1b7b55ec6', json), /start_unknown/);
  assert.match(worktreeAfterRelease.refused('ctx_1', '{"ok":false,"error":"Unknown flag --run"}'), /báo lỗi/);
  assert.equal(worktreeAfterRelease.refused('ctx_1', '{"ok":true,"result":{"state":"released"}}'), null);
  const two = '{"ok":true}\n{"ok":false,"error":{"message":"Dispatch ctx_b is running; only a settled worker can release."}}';
  assert.equal(worktreeAfterRelease.refused('ctx_a', two, false), null, 'one refusal does not hide the other release');
  assert.match(worktreeAfterRelease.refused('ctx_b', two, false), /running/);
  assert.match(worktreeAfterRelease.refused('ctx_a', 'error: unknown flag --x', false), /báo lỗi/, 'nothing released, several ids');
  const hook = path.join(HOOKS_DIR, 'worktree-after-release.cjs');
  const out = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({
    tool_name: 'Bash', tool_input: { command: 'orca orchestration worker-release --dispatch ctx_0b4e4e10585e' },
    tool_response: { stdout: plain, stderr: '' } }) }).stdout;
  assert.match(out, /worker-stop/);
  assert.doesNotMatch(out, /worktree rm/);
  for (const command of ['echo "orca orchestration worker-release --dispatch ctx_ab12"',
    "cat > spec.md <<'E'\norca orchestration worker-release --dispatch ctx_ab12\nE",
    "node -e \"run('orca orchestration worker-release --dispatch ctx_ab12')\""]) {
    const quiet = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({
      tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '' } }) }).stdout;
    assert.equal(quiet, '', command);
  }

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'war-')));
  try {
    const main = path.join(tmp, 'main');
    execFileSync('git', ['init', '-q', main]);
    fs.writeFileSync(path.join(main, 'automations.md'), 'a');
    execFileSync('git', ['-C', main, 'add', '-A']);
    execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']);
    const wt = path.join(tmp, 'wt');
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', wt]);
    fs.writeFileSync(path.join(wt, 'automations.md'), 'b');
    const show = () => JSON.stringify({ ok: true, result: { workspace: `id::${wt}` } });
    const list = (workers) => () => JSON.stringify({ ok: true, result: { workers } });
    const line = worktreeAfterRelease.describe('ctx_1', show, list([]));
    assert.match(line, /1 file chưa commit \(automations\.md\)/);
    // A later dispatch on the same worktree (a fix round) keeps it: running, or kept open for a next task.
    for (const other of [{ state: 'running', terminalState: 'active', liveness: 'unverifiable' },
      { state: 'succeeded', terminalState: 'retained', liveness: 'alive' }]) {
      const shared = worktreeAfterRelease.describe('ctx_1', show, list([{ dispatchId: 'ctx_2', workspace: `id::${wt}`, ...other }]));
      assert.match(shared, /ctx_2/);
      assert.doesNotMatch(shared, /worktree rm/);
    }
    // An exited agent, and a context-only dispatch (retained and unverifiable for good), use nothing.
    for (const old of [{ state: 'stopped', terminalState: 'retained', liveness: 'exited' },
      { state: 'succeeded', terminalState: 'retained', liveness: 'unverifiable' }]) {
      const stale = worktreeAfterRelease.describe('ctx_1', show, list([{ dispatchId: 'ctx_0', workspace: `id::${wt}`, ...old }]));
      assert.match(stale, /1 file chưa commit/, JSON.stringify(old));
    }
    const unread = worktreeAfterRelease.describe('ctx_1', show, () => 'garbage');
    assert.match(unread, /worker-list/);
    assert.doesNotMatch(unread, /worktree rm/, 'a worktree it could not check is never handed to rm');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});



test('worker-start-receipt: a codex worker whose AGENTS.md is longer than project_doc_max_bytes is named', () => {
  const { codexDocCap, codexDocLines } = require('../core/hooks/worker-start-receipt.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsr-codex-'));
  try {
    const cfg = path.join(tmp, 'config.toml');
    assert.equal(codexDocCap(path.join(tmp, 'missing.toml')), 32768, 'no config: the Codex default');
    fs.writeFileSync(cfg, 'model = "x"\nproject_doc_max_bytes = 65536\n[profiles.a]\nproject_doc_max_bytes = 10\n');
    assert.equal(codexDocCap(cfg), 65536, 'the top-level key, not a profile');
    fs.writeFileSync(cfg, '[profiles.a]\nproject_doc_max_bytes = 10\n');
    assert.equal(codexDocCap(cfg), 32768, 'only a profile sets it: the default');
    fs.writeFileSync(cfg, 'project_doc_max_bytes = 65_536\n');
    assert.equal(codexDocCap(cfg), 65536, 'a TOML integer with underscores');
    const long = path.join(tmp, 'long');
    const short = path.join(tmp, 'short');
    const over = path.join(tmp, 'over');
    for (const d of [long, short, over, path.join(tmp, 'none')]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(long, 'AGENTS.md'), 'x'.repeat(40000));
    fs.writeFileSync(path.join(short, 'AGENTS.md'), 'x'.repeat(1000));
    fs.writeFileSync(path.join(over, 'AGENTS.md'), 'x'.repeat(40000));
    fs.writeFileSync(path.join(over, 'AGENTS.override.md'), 'x'.repeat(100));
    const lines = codexDocLines([long, short, over, path.join(tmp, 'none')], 32768);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /32768 byte .*long[\\/]AGENTS\.md` \(40000 byte\)/);
    assert.deepEqual(codexDocLines([long], 65536), [], 'a cap above the file names nothing');
    assert.match(codexDocLines([short], 0)[0], /không nạp/, 'a cap of 0 loads nothing');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker-start-receipt: only a dispatch the command runs is read back', () => {
  const receipt = require('../core/hooks/worker-start-receipt.cjs');
  const ws = 'worker' + '-start';
  assert.equal(receipt.dispatches(`D=$(orca orchestration ${ws} --spec-file s.md --json)`), true);
  assert.equal(receipt.dispatches(`cd /x && orca orchestration ${ws} --spec-file s.md`), true);
  assert.equal(receipt.dispatches(`printf '%s' '{"command":"D=$(orca orchestration ${ws} --spec-file s.md)"}' | node h.cjs`), false);
  assert.equal(receipt.dispatches(`git commit -m "docs: \\\`orca orchestration ${ws}\\\`"`), false);
});

test('worker-start-receipt: selector_not_found names the wait for a worktree just made and the flags only new-* takes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsr-sel-'));
  try {
    const r = spawnSync(process.execPath, [path.join(HOOKS_DIR, 'worker-start-receipt.cjs')], {
      input: JSON.stringify({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', session_id: 'wsr-sel',
        tool_input: { command: 'orca orchestration worker-start --spec-file s.md --worktree path:/w/new --agent antigravity' },
        error: 'Error: selector_not_found: No workspace matches --worktree path:/w/new' }),
      encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, PATH: '' } });
    assert.match(r.stdout, /vừa `git worktree add`/);
    assert.match(r.stdout, /orca worktree ps --json/);
    assert.match(r.stdout, /`--name`, `--repo`, `--base-branch`, `--display-name`, `--comment`, `--setup` chỉ đi với `--worktree new-child\|new-top-level`/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('worker-start-receipt: a text receipt gives its dispatch; selector_not_found is named', () => {
  const { receipts } = require('../core/hooks/worker-start-receipt.cjs');
  const out = '== /tmp/w1.out\nWorker ctx_1ad8a46f5dff [ready] for task_566d5e54e91a\n== /tmp/w2.out\n' +
    'Worker ctx_aff668246327 [ready] for task_1\nWorker ctx_c7112062884c [ready] for task_2\n';
  assert.deepEqual(receipts(out).ids, ['ctx_1ad8a46f5dff', 'ctx_aff668246327', 'ctx_c7112062884c']);
  assert.deepEqual(receipts('Started. See Worker ctx_1ad8a46f5dff [ready]').ids, [], 'only a receipt line');
  const concise = 'dispatchId=ctx_f3333b084285 taskId=task_d3ffdbb94a2e runId=run_e33a605fccd8 runCreated=true state=ready agent=codex model=gpt-6.2-sol';
  assert.deepEqual(receipts(concise).ids, ['ctx_f3333b084285'], 'the one-line concise receipt');
  // Rows in the field order Orca 1.4.277 prints for `worker-list` and `worker-show`.
  const listed = 'dispatchId=ctx_9a1b2c3d4e5f taskId=task_9a1b2c3d4e5f state=succeeded liveness=exited terminal=term_1 terminalState=released workspace=w1 host=local\n' +
    'dispatchId=ctx_0f1e2d3c4b5a taskId=task_0f1e2d3c4b5a runId=run_0f1e2d3c4b5a state=running stage=working liveness=alive terminal=term_2 terminalState=open workspace=w2 waitingOnHuman=false';
  assert.deepEqual(receipts(`${concise}\n${listed}`).ids, ['ctx_f3333b084285'], 'rows of a chained worker-list or worker-show are not the new dispatch');
  assert.deepEqual(receipts('error: worktree busy, dispatchId=ctx_dd09aa11bb22 taskId=task_1 holds it').ids, [], 'an id an error names is not it');
  const err = '{"ok":false,"error":{"code":"selector_not_found","message":"No Orca workspace matched the worktree selector path:/x"}}';
  assert.deepEqual(receipts(err).errors, ['No Orca workspace matched the worktree selector path:/x'], 'the message alone, as the guide is searched');
  assert.deepEqual(receipts(err).codes, ['selector_not_found']);
  assert.deepEqual(receipts('error: selector_not_found').codes, ['selector_not_found']);
  assert.deepEqual(receipts('Error: selector_not_found: path:/x').codes, ['selector_not_found']);
  assert.deepEqual(receipts('Worker ctx_aa11 [ready] for task_1\nspec: if selector_not_found, read worktree ps').codes, [], 'a word in spec text');
});

test('worker-start-receipt: a send to a running worker says the receipt is only the mailbox; to a released one, stop the dispatch Orca reopened and start the task again with its model', () => {
  const receipt = require('../core/hooks/worker-start-receipt.cjs');
  const states = { ctx_a1: { state: 'running' }, ctx_b2: { state: 'succeeded', released: true, worktree: 'wt1::/w' }, ctx_b3: { state: 'succeeded', released: false }, ctx_b4: { state: 'stopped', released: true, exited: true }, ctx_b5: { state: 'succeeded', released: true }, ctx_c3: { state: 'ready' }, ctx_d4: { state: 'ready', exited: true }, ctx_e5: { state: 'ready', worktree: 'wt1::/w/My Repo/a::b' }, ctx_e6: { state: 'ready' } };
  const lines = (c, out = '') => receipt.sendLines(c, out, (d) => states[d], () => []);
  const stopped = (l) => /worker-stop --dispatch (ctx_[0-9a-f]+)/.exec(l)?.[1];
  const worktree = (l) => /--worktree '([^']*)'/.exec(l)?.[1];
  assert.match(lines('orca orchestration send --to dispatch:ctx_d4 --subject x')[0], /không tới/);
  assert.match(lines('orca orchestration send --to dispatch:ctx_a1 --subject x')[0], /check --peek.*worker-stop --dispatch ctx_a1/);
  assert.doesNotMatch(lines('orca orchestration send --to dispatch:ctx_a1 --subject x')[0], /Cần bạn/);
  assert.match(lines('orca orchestration send --to=dispatch:ctx_c3 --subject x')[0], /state=ready/);
  // Shapes of real replies (Orca 1.4.263 concise view; a `send --json` of 11/11), ids and paths replaced. The
  // addressed dispatch shows no released terminal (Orca handed it to a follow-up): the output tells.
  const concise = 'delivery=reopened followUpOf=ctx_b3 dispatchId=ctx_e5 taskId=task_1 runId=run_1 state=ready agent=antigravity terminal=term_1 workspace=wt1::/w/My Repo/a::b';
  const reopened = lines('orca orchestration send --to dispatch:ctx_b3 --subject x', concise);
  assert.equal(reopened.length, 1);
  assert.equal(stopped(reopened[0]), 'ctx_e5', 'stops the dispatch Orca reopened, not the one addressed');
  assert.equal(worktree(reopened[0]), 'path:/w/My Repo/a::b', 'the path after the first `::`, quoted');
  assert.match(reopened[0], /không kèm `--model`, `--effort`.*worker-start --spec-file.*`--model`/);
  assert.doesNotMatch(reopened[0], /theo dõi dispatch đó|không giao thêm worker/, 'never keeps the reopened dispatch, which runs without its model');
  const json = '{"ok":true,"result":{"delivery":"reopened","followUpOf":"ctx_b3","dispatchId":"ctx_e6","taskId":"task_2","state":"ready","workspace":"wt1::/w"}}';
  const fromJson = lines('orca orchestration send --to dispatch:ctx_b3 --subject x --json', json);
  assert.equal(stopped(fromJson[0]), 'ctx_e6');
  assert.equal(worktree(fromJson[0]), undefined, 'no worktree id read: no path guessed');
  assert.doesNotMatch(fromJson[0], /undefined/);
  // Output filtered away: the addressed worker's released terminal is the only sign.
  const filtered = lines('orca orchestration send --to dispatch:ctx_b2 --subject x > /dev/null')[0];
  assert.match(filtered, /không cho thấy `delivery=`.*`wt1::\/w`.*`dispatch\.followUpOf` = `ctx_b2`.*worker-stop --dispatch <id đó>/);
  assert.equal(worktree(filtered), 'path:/w');
  assert.doesNotMatch(lines('orca orchestration send --to dispatch:ctx_b5 --subject x')[0], /undefined/);
  assert.deepEqual(lines('orca orchestration send --to dispatch:ctx_b2 --subject x', 'delivery=follow_up followUpOf=ctx_b2 dispatchId=ctx_f7'), [], 'the output shows another delivery: nothing reopened');
  assert.deepEqual(lines('orca orchestration send --to dispatch:ctx_b2 --help'), [], 'help sends nothing');
  assert.equal(stopped(lines('orca orchestration send --to dispatch:ctx_b3 --subject x --body "đọc worker-start --help"', concise)[0]), 'ctx_e5', 'a `--help` inside the message never hides what Orca printed');
  assert.deepEqual(lines('orca orchestration send --to dispatch:ctx_b3 --subject x'), [], 'terminal still retained: not seen, silent');
  assert.deepEqual(lines('orca orchestration send --to dispatch:ctx_b4 --subject x'), [], 'other finished states: silent');
  assert.deepEqual(lines('orca orchestration send --to run:run_1 --subject x'), []);
  assert.deepEqual(lines('echo "orca orchestration send --to dispatch:ctx_a1"', concise), []);
  assert.deepEqual(receipt.sendLines('orca orchestration send --to dispatch:ctx_zz', '', () => { throw new Error('x'); }), []);
  // The real case: the addressed original finished; its follow-up took the terminal and released it, so the
  // original shows no release. `| tail -1` dropped `delivery=`; Orca's reopened dispatch runs on the worktree
  // in a new terminal. Ids from the run, paths shortened.
  const wt = 'repo1::/w/order';
  const orig = { ctx_f60e15000dd0: { state: 'succeeded', worktree: wt, terminal: 'term_7b4d' } };
  const rows = [
    { dispatchId: 'ctx_fccb20549c59', state: 'ready', terminal: 'term_b471', workspace: wt },
    { dispatchId: 'ctx_9999', state: 'ready', terminal: 'term_c0', workspace: 'repo1::/w/review' },
  ];
  const send = 'orca orchestration send --to dispatch:ctx_f60e15000dd0 --subject "Vòng sửa" --body "x" 2>&1 | tail -1';
  const next = "Next: Orca wakes you when workers report; end your turn when you're done.";
  const hit = receipt.sendLines(send, next, (d) => orig[d], () => rows);
  assert.equal(hit.length, 1, 'only the dispatch on the same worktree');
  assert.equal(stopped(hit[0]), 'ctx_fccb20549c59');
  assert.match(hit[0], /không có `delivery=`.*followUpOf.*worker-start --spec-file.*`--model`/);
  assert.equal(worktree(hit[0]), 'path:/w/order');
  const sameTerm = [{ dispatchId: 'ctx_a18cda8668db', state: 'ready', terminal: 'term_7b4d', workspace: wt }];
  assert.deepEqual(receipt.sendLines(send, next, (d) => orig[d], () => sameTerm), [], 'a follow-up on the same terminal: delivered, not reopened');
  assert.deepEqual(receipt.sendLines(send, 'delivery=follow_up followUpOf=ctx_f60e15000dd0 dispatchId=ctx_a18cda8668db', (d) => orig[d], () => rows), [], 'output shows the delivery: trusted');
  assert.deepEqual(receipt.sendLines(send, next, (d) => orig[d], () => { throw new Error('x'); }), [], 'worker-list unreadable: silent');
});


test('secret-file-guard: a print sent into a regular file prints nothing; a print to the terminal, stderr or tee still blocks', () => {
  const guard = require('../core/hooks/secret-file-guard.cjs');
  const E = '.e' + 'nv';
  const checker = guard.loadChecker();
  const run = (x) => guard.decide({ tool_name: 'Bash', tool_input: { command: x }, transcript_path: '/t' }, { checker, userTexts: () => [] });
  for (const c of [
    `grep -E "^(A|B)=" ${E} > out.txt`,
    `grep K ${E} >> "$R/.dev.vars"`,
    `rm -rf x; mkdir x; grep -E "^(A)=" "$W/../../a/${E}" > "$R/.dev.vars"; ls "$R"; cat "$R/f.ts"`,
    `grep K ${E} 1>/tmp/x`,
  ]) assert.equal(run(c), '', c);
  for (const c of [
    `grep K ${E}`,
    `cat ${E} | tee out`,
    `grep K ${E} > /dev/stdout`,
    `grep K ${E} >&2`,
    `grep K ${E} 2>/tmp/err`,
    `grep K ${E} > /dev/tty`,
  ]) assert.match(run(c), /would print a secret file/, c);
});

test('secret-file-guard: closed blocklist blocks printing secret files or loaded vars and passes other uses', () => {
  const guard = require('../core/hooks/secret-file-guard.cjs');
  const E = '.e' + 'nv';
  // The checker the hook loads in use (lib/secret-paths.cjs), not a stand-in.
  const checker = guard.loadChecker();
  const userTexts = () => ['cho đọc file env nhé', 'ok'];
  const run = (tool_name, x, opts = { checker, userTexts }) =>
    guard.decide(
      { tool_name, tool_input: tool_name === 'Bash' || tool_name === 'PowerShell' ? { command: x } : { file_path: x }, transcript_path: '/t' },
      opts,
    );

  const allowed = [
    `set -a && . ./${E} && set +a && python3 -I x.py`,
    `set -a && . ./${E} && set +a && python3 -I x.py | grep -v -i -e token -e secret | head -20`,
    `python3 -I x.py ./${E}`,
    `node --env-file=${E} app.js`,
    `cp ${E}.example ${E}`,
    `cat > spec.md <<EOF\nFile ${E}, \`${E}\` and ${E}.\nEOF`,
    `cat > spec.md <<'EOF'\nFile ${E} and server.pem in prose.\nEOF`,
    'ssh -i ~/.ssh/id_ed25519 host',
    'cat ~/.ssh/id_ed25519.pub',
    `source ${E} && psql -c "select 1"`,
    `source ${E} && env FOO=1 python3 x.py`,
    'env FOO=1 python3 x.py',
    `docker compose --env-file ${E} up -d`,
    `uv run --env-file ${E} python -c x`,
    `test -f ${E} && ls -la ${E}`,
    `grep -q DB_URL ${E}`, `grep -c KEY ${E}`, `grep --count K ${E}`, `grep -L K ${E}`,
    `grep -o "^[A-Z_][A-Z0-9_]*=" ${E} | tr -d =`, `grep -oE '^[A-Z_][A-Z0-9_]*=' ${E}`, `grep -o -e '^AWS_REGION=' ${E}`,
    `source ${E} && echo "region set: \${K:+yes}"`, `source ${E} && echo "len \${#K}"`,
    `grep ${E} .gitignore`,
    `sed -i 's/A=1/A=2/' ${E}`, `sed 's/\\${E}/x/' README.md`,
    `ps aux | awk '/\\${E}/{print $1}'`,
    `echo "A=1" >> ${E}`, `echo A=1 >${E}`, `echo "không đọc ${E}"`, `source ${E} && echo "done"`,
    `orca orchestration ask --question "chỉ sửa x.sql, không đọc ${E}"`,
    `cat ${E} # secret-ok: "cho đọc file env nhé"`,
    'ls -la',
    // A print that runs before the load cannot show the file's values, even after a `cd` to an unknown place.
    `D=/x/y; printf "%s\\n" $u; cd $D && set -a && . ./${E} && set +a && python3 -I x.py`,
    `printenv | wc -l; cd $D && . ./${E} && python3 x.py`,
    `echo "$K"; source ${E}; node app.js`,
    `cd $S; for u in a b; do curl -s -o p.html "https://x/$u"; printf "%s | n=%s\\n" "$u" $(grep -c X p.html); done; cat > $S/sp.py <<'EOF'\nprint(1)\nEOF\ncd $D && set -a && . ./${E} && set +a && python3 -I $S/sp.py`,
  ];
  for (const cmd of allowed) assert.equal(run('Bash', cmd), '', cmd);

  const blocked = [
    `cat ${E}`, `CAT ${E}`, `cat < ${E}`, `cat<${E}`, `<${E} cat`, `cat <> ${E}`,
    `head -n 5 ${E}`, `head < ${E}`, `tail ${E}`, `less ${E}`, `more ${E}`, `bat ${E}`,
    `grep KEY ${E}`, `grep -e KEY ${E}`, `grep -- -c ${E}`, `grep -e -c ${E}`, `grep KEY < ${E}`,
    `cut -d= -f2 ${E}`,
    `awk -F= '{print $2}' ${E}`,
    `sed -n '1,5p' ${E}`,
    `base64 ${E}`, `xxd ${E}`, `strings ${E}`,
    `source ${E}; echo $K`, `. ./${E} && printf '%s\\n' "$K"`,
    `source ${E}; echo "\${K:-none}"`, `source ${E}; echo "\${K:+$K}"`,
    `grep -o '^AWS_SECRET.*' ${E}`, `grep -o '^.*=' ${E}`, `grep '^AWS_REGION=' ${E}`,
    `source ${E}; env`, `source ${E}; printenv`, `source ${E}; set`,
    `source ${E}; export -p`, `source ${E}; declare -p`,
    `set -x; source ${E}`, `source ${E}; set -x`, `set -v; source ${E}`, `set -o xtrace; . ./${E}`,
    `cat > a.md <<EOF\n$(cat ${E})\nEOF`, `cat > a.md <<EOF\n\`cat ${E}\`\nEOF`, `bash <<'EOF'\ncat ${E}\nEOF`,
    `cat ${E} # secret-ok: "không ai nói câu này"`, `cat ${E} # secret-ok: "ok"`,
    'cat server.pem', 'cat ~/.ssh/id_ed25519', 'head credentials.json',
    // After the load, or in a loop around it (its next round runs after the load); trace in any order.
    `cd $D && . ./${E} && printf '%s' "$K"`, `cd $D && . ./${E} && env`,
    `for f in a b; do echo "$K"; . ./${E}; done`, `. ./${E}; set -x; curl -H "$K" https://x`,
  ];
  for (const cmd of blocked) assert.match(run('Bash', cmd), /secret-file-guard/, cmd);
  assert.match(run('Bash', `cat ${E}`), /set -a; \. \.\/\.env 2>\/dev\/null; set \+a;/);
  assert.match(run('Bash', `cat ${E}`), /grep -o '\^\[A-Z_\]\[A-Z0-9_\]\*=' <file>/);

  for (const ps of [`Get-Content ${E}`, `gc ${E}`, `TYPE ${E}`, `Select-String KEY ${E}`, `sls -Pattern KEY -Path ${E}`])
    assert.match(run('PowerShell', ps), /secret-file-guard/, ps);
  for (const ps of ['Get-ChildItem', `Get-ChildItem ${E}`])
    assert.equal(run('PowerShell', ps), '', ps);

  assert.match(run('Read', E), /secret-file-guard/);
  assert.match(run('Read', 'server.pem'), /secret-file-guard/);
  assert.match(run('Read', '~/.ssh/id_ed25519'), /secret-file-guard/);
  assert.equal(run('Read', '~/.ssh/id_ed25519.pub'), '');
  assert.match(run('Edit', E), /secret-file-guard/);
  assert.equal(run('Write', E), '');
  assert.equal(run('Write', 'server.pem'), '');
  assert.equal(run('Read', 'src/app.js'), '');

  // No checker, or one that throws: fail closed, even a non-printing command is denied, and the reason says why.
  for (const broken of [null, { checkPrivacy: () => { throw new Error('moved'); } }]) {
    assert.match(run('Bash', `source ${E}`, { checker: broken, userTexts }), /did not load or failed/);
    assert.equal(run('Bash', `cat ${E} # secret-ok: "cho đọc file env nhé"`, { checker: broken, userTexts }), '');
    assert.equal(run('Bash', 'ls -la', { checker: broken, userTexts }), '');
  }
  // The harness's own checker (lib/secret-paths.cjs), the same on every machine.
  const none = guard.loadChecker();
  assert.ok(none, 'the checker ships with the harness');
  assert.equal(guard.loadChecker(path.join(os.tmpdir(), `no-checker-${process.pid}.cjs`)), null, 'a missing checker fails closed');
  const noUser = () => [];
  for (const c of [`set -a; . ./${E}; set +a; python3 -I plan_check.py`, `source repos/x/${E} && psql -c 'select 1'`, `node --env-file=${E} app.js`])
    assert.equal(run('Bash', c, { checker: none, userTexts: noUser }), '', c);
  for (const c of [`cat ${E}`, `source ${E}; echo $TOKEN`, 'cat ~/.ssh/id_ed25519', `head -3 repos/x/${E}`])
    assert.match(run('Bash', c, { checker: none, userTexts: noUser }), /secret-file-guard: this Bash call would print/, c);
  assert.match(run('Read', E, { checker: none, userTexts: noUser }), /secret-file-guard/);
  assert.equal(run('Read', 'src/app.js', { checker: none, userTexts: noUser }), '');
  // A kit file that is there but broken still fails closed.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-broken-'));
  try {
    fs.writeFileSync(path.join(dir, 'privacy-checker.cjs'), 'throw new Error("moved")');
    assert.equal(guard.loadChecker(path.join(dir, 'privacy-checker.cjs')), null);
    // An answer picked in an ask approves a read; the question Claude wrote does not.
    const t = path.join(dir, 't.jsonl');
    const answered = 'Your questions have been answered: "Cho nạp file môi trường của repo_x và chạy 5 câu chỉ đọc?"="Cho phép đọc". You can now continue with these answers in mind.';
    fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'q1', content: answered }] } }) + '\n');
    assert.deepEqual(guard.askAnswers(t), ['Cho phép đọc']);
    // A tool output quoting such a line (a grep of a transcript) is no answer.
    fs.appendFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: `t.jsonl:3: ${answered.replace('Cho phép đọc', 'Cho in hết ra')}` }] } }) + '\n');
    assert.deepEqual(guard.askAnswers(t), ['Cho phép đọc']);
    const call = (cmd) => guard.decide({ tool_name: 'Bash', tool_input: { command: cmd }, transcript_path: t }, { checker });
    assert.equal(call(`cat ${E} # secret-ok: "Cho phép đọc"`), '');
    assert.match(call(`cat ${E} # secret-ok: "file môi trường của repo_x"`), /secret-file-guard/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // A command the checker cannot read stays denied, with its reason.
  const opaque = { checkPrivacy: () => ({ blocked: true, uninspectable: true, accesses: [], reason: 'eval of a variable' }) };
  assert.match(run('Bash', 'eval "$X"', { checker: opaque, userTexts }), /eval of a variable/);
});

test('secret-file-guard: grep of key names only, documents about secrets, and the Grep tool over a tree with a dotenv', () => {
  const guard = require('../core/hooks/secret-file-guard.cjs');
  const E = '.e' + 'nv';
  const checker = guard.loadChecker();
  const opts = { checker, userTexts: () => [] };
  const bash = (command) => guard.decide({ tool_name: 'Bash', tool_input: { command }, transcript_path: '/t' }, opts);
  assert.equal(bash(`grep -o -E "^N8N_[A-Z_]+" ${E}`), '', 'a key-name pattern stops at the = even without it');
  assert.match(bash(`grep -o "^N8N.*" ${E}`), /secret-file-guard/, '.* runs past the =');
  assert.match(bash(`grep "^N8N_" ${E}`), /secret-file-guard/, 'without -o the whole line prints');
  assert.equal(bash('grep -n link docs/credentials.md'), '', 'a document about credentials holds none');
  assert.match(bash('head credentials.json'), /secret-file-guard/);
  assert.equal(bash('grep -rn "login" lib/site-packages/botocore/credentials.py | head'), '', 'source code named credentials');
  assert.equal(bash('sed -n 1,40p src/auth/credentials.ts'), '', 'source code named credentials');
  for (const c of ['cat ~/.aws/credentials', `cat ${E}.ts`]) assert.match(bash(c), /secret-file-guard/, c);
  for (const c of [`grep -n K ${E} >/dev/null && echo y`, `grep -n K ${E} > /dev/null 2>&1`, `grep K ${E} &>/dev/null`]) assert.equal(bash(c), '', c);
  for (const c of [`grep -n K ${E} 2>/dev/null`, `grep -n K ${E} >/dev/null; cat ${E}`, `grep -n K ${E} 2> /dev/null`]) assert.match(bash(c), /secret-file-guard/, c);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfg-grep-'));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, E), 'N8N_KEY=x\n');
  fs.writeFileSync(path.join(dir, 'docs', 'a.md'), 'N8N\n');
  const grep = (input) => guard.decide({ tool_name: 'Grep', tool_input: { pattern: 'N8N', ...input }, transcript_path: '/t', cwd: dir }, opts);
  assert.match(grep({ path: dir, output_mode: 'content' }), /glob: "!\*\*\/\.env\*"/, 'content over a tree holding a dotenv');
  assert.match(grep({ output_mode: 'content' }), /secret-file-guard/, 'no path: the cwd');
  assert.equal(grep({ path: dir, output_mode: 'content', glob: `!**/${E}*` }), '', 'the dotenv left out');
  assert.equal(grep({ path: dir, output_mode: 'content', glob: '*.md' }), '', 'a glob naming other files');
  assert.equal(grep({ path: dir, output_mode: 'content', type: 'js' }), '', 'a type filter');
  assert.equal(grep({ path: dir }), '', 'file names only (the default mode)');
  assert.equal(grep({ path: path.join(dir, 'docs'), output_mode: 'content' }), '', 'a folder with no secret file');
  assert.match(grep({ path: path.join(dir, E), output_mode: 'content' }), /secret-file-guard/, 'the dotenv itself');
  // The harness checker, which a Windows path once slipped past.
  const own = guard.loadChecker();
  const grepOwn = (input) => guard.decide({ tool_name: 'Grep', tool_input: { pattern: 'N8N', ...input }, transcript_path: '/t', cwd: dir }, { checker: own, userTexts: () => [] });
  assert.match(grepOwn({ path: dir, output_mode: 'content' }), /secret-file-guard/, 'the harness checker finds the dotenv');
  fs.writeFileSync(path.join(dir, '.gitignore'), `${E}\n`);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.equal(grep({ path: dir, output_mode: 'content' }), '', 'a gitignored dotenv: ripgrep never reads it');
  assert.match(grep({ path: path.join(dir, E), output_mode: 'content' }), /secret-file-guard/, 'named, ripgrep searches it anyway');
  if (process.platform !== 'win32') {
    fs.mkdirSync(path.join(dir, 'w'));
    fs.symlinkSync(path.join(dir, E), path.join(dir, 'w', E));
    assert.equal(grep({ path: path.join(dir, 'w'), output_mode: 'content' }), '', 'a symlink: rg --no-follow skips it');
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const groups = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')).hooks.PreToolUse;
  const sfg = groups.find((g) => g.hooks.some((h) => /secret-file-guard/.test(h.command)));
  assert.ok(sfg.matcher.split('|').includes('Grep'), 'the hook is registered for Grep');
});

test('user-intent: userTexts skips entries no human typed (task notifications, other sessions, Orca messages)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'user-texts-'));
  const t = path.join(tmp, 't.jsonl');
  const line = (content, origin) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...(origin ? { origin } : {}) });
  try {
    const orca = '──── From: TERM_4041-AB (term_4041-ab) (worker_done) ────\nSubject: MR !578 reviewed';
    fs.writeFileSync(t, [line('câu của Viet'), line('gõ tay', { kind: 'human' }), line('Agent finished: chạy xong', { kind: 'task-notification' }),
      line([{ type: 'text', text: orca }])].join('\n'));
    assert.deepEqual(userIntent.userTexts(t), ['câu của Viet', 'gõ tay']);
    assert.equal(userIntent.promptText({ type: 'user', message: { content: orca } }), null, 'an Orca message is not the user\'s words');
    assert.equal(userIntent.promptText({ type: 'user', message: { content: 'ok' } }), 'ok');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test('main-checkout-guard: a repo in the session scratchpad is a fixture, made or not yet; other repos stay gated', () => {
  const root = fs.realpathSync(os.tmpdir());
  const base = path.join(root, `claude-${process.pid}`);
  const sp = path.join(base, 'proj', 'sess', 'scratchpad');
  const other = path.join(base, 'proj', 'sess', 'not-scratch');
  const S = sp.split(path.sep).join('/');
  try {
    for (const d of [path.join(sp, 'repo'), path.join(other, 'repo')]) {
      execFileSync('git', ['init', '-q', d]);
      execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    }
    const writes = (command, cwd = root) => mainCheckoutGuard.writesMainCheckout(command, cwd);
    for (const c of [
      `cd "${S}" && rm -rf g && mkdir g && cd g && git init -q && git -c user.name=t commit -qm i`,
      `S="${S}"; cd $S/new && git commit -qm i`,
      `git -C "${S}/repo" commit -qm x --allow-empty`,
    ]) assert.equal(writes(c), false, c);
    assert.equal(writes('git commit -qm x --allow-empty', path.join(sp, 'repo')), false, 'cwd in the scratchpad');
    for (const d of ['/tmp/claude-501/p/s/scratchpad/x', '/private/tmp/claude-501/p/s/scratchpad']) assert.ok(mainCheckoutGuard.inScratchpad(d), d);
    for (const d of ['/tmp/claude-501/p/scratchpad', '/tmp/claude-501/p/s/scratchpadX', '/tmp/x/claude-501/p/s/scratchpad', '/Users/u/claude-1/p/s/scratchpad'])
      assert.equal(mainCheckoutGuard.inScratchpad(d), false, d);
    for (const c of [
      `git -C "${other.split(path.sep).join('/')}/repo" commit -qm x`,
      `cd "${S}/../not-scratch/repo" && git reset --hard`,
      `cd "${S}" && cd "${root.split(path.sep).join('/')}/no-such-dir" && git checkout main`,
    ]) assert.equal(writes(c), true, c);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('main-checkout-guard: a repo in the Orca chat scratch dir (ORCA_CHAT_SCRATCH_DIR) is a fixture; a sibling chat dir is not', () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'orca-chat-'));
  const chat = path.join(root, 'chat-scratch', 'abc');
  const other = path.join(root, 'chat-scratch', 'abcd');
  const before = process.env.ORCA_CHAT_SCRATCH_DIR;
  try {
    for (const d of [path.join(chat, 'snap'), path.join(other, 'snap')]) {
      execFileSync('git', ['init', '-q', d]);
      execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    }
    process.env.ORCA_CHAT_SCRATCH_DIR = chat;
    const writes = (command) => mainCheckoutGuard.writesMainCheckout(command, root);
    assert.equal(writes(`cd "${path.join(chat, 'snap')}" && git checkout -q -- .`), false, 'a repo the chat session made');
    assert.equal(writes(`cd "${path.join(other, 'snap')}" && git checkout -q -- .`), true, 'another chat dir sharing the prefix');
    delete process.env.ORCA_CHAT_SCRATCH_DIR;
    assert.equal(writes(`cd "${path.join(chat, 'snap')}" && git checkout -q -- .`), true, 'no Orca chat: gated as before');
  } finally {
    if (before === undefined) delete process.env.ORCA_CHAT_SCRATCH_DIR; else process.env.ORCA_CHAT_SCRATCH_DIR = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Orca chat scratch dir: reached through a symlink it is still the scratch dir (main-checkout-guard); a change there gets no plan nudge (rules-budget)', () => {
  // Outside the temp dir, which noPlanNudge skips on its own.
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-orca-link-'));
  const real = path.join(root, 'real', 'chat');
  const link = path.join(root, 'link');
  try {
    fs.mkdirSync(real, { recursive: true });
    fs.symlinkSync(path.join(root, 'real'), link);
    const viaLink = path.join(link, 'chat');
    const r = spawnSync(process.execPath, ['-e', `
      const g = require(${JSON.stringify(path.join(HOOKS_DIR, 'main-checkout-guard.cjs'))});
      const rb = require(${JSON.stringify(path.join(HOOKS_DIR, 'rules-budget.cjs'))});
      const repo = process.argv[1];
      require('child_process').execFileSync('git', ['init', '-q', repo]);
      const f = require('path').join(repo, 'a.txt');
      require('fs').writeFileSync(f, 'x');
      console.log(JSON.stringify({ scratch: g.inScratchpad(repo), nudge: rb.noPlanNudge(f, 'orca-link-sess', '', '') }));
    `, path.join(real, 'snap')], { encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root, ORCA_CHAT_SCRATCH_DIR: viaLink } });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(out.scratch, true, 'the real path of a repo under a linked scratch dir');
    assert.equal(out.nudge, null, 'no plan nudge for a file in the scratch dir');
    const bare = spawnSync(process.execPath, ['-e', `
      const rb = require(${JSON.stringify(path.join(HOOKS_DIR, 'rules-budget.cjs'))});
      console.log(JSON.stringify(rb.noPlanNudge(require('path').join(process.argv[1], 'a.txt'), 'orca-link-sess-2', '', '')));
    `, path.join(real, 'snap')], { encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root, ORCA_CHAT_SCRATCH_DIR: '' } });
    assert.notEqual(JSON.parse(bare.stdout.trim().split('\n').pop()), null, 'the same file outside an Orca chat is nudged');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('main-checkout-guard: a dir mkdir makes, an absolute -C after an unknown cd, and Windows paths are judged where they lead', () => {
  const { fromMsys, inScratchpad, writesMainCheckout } = mainCheckoutGuard;
  assert.equal(fromMsys('/c/Users/TEBO/repo', 'win32'), 'C:/Users/TEBO/repo');
  assert.equal(fromMsys('/d', 'win32'), 'D:');
  assert.equal(fromMsys('/cx/repo', 'win32'), '/cx/repo', 'only a one-letter drive');
  assert.equal(fromMsys('/c/Users/x', 'darwin'), '/c/Users/x', 'not on macOS or Linux');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-made-')));
  const main = path.join(tmp, 'main');
  const wt = path.join(tmp, 'wt');
  const slash = (p) => p.split(path.sep).join('/');
  try {
    execFileSync('git', ['init', '-q', main]);
    execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--detach', wt]);
    const writes = (command, cwd = main) => writesMainCheckout(command, cwd);
    for (const c of [
      `mkdir -p "${slash(tmp)}/fresh/umb" && cd "${slash(tmp)}/fresh/umb" && git init -q && git commit -q --allow-empty -m u`,
      `cd "$NOT_SET" && git -C "${slash(wt)}" commit -qm x`,
      `git -C "${slash(path.relative(main, wt))}" checkout -q --detach HEAD`,
      'git worktree add .claude/worktrees/feat -b feat HEAD && cd .claude/worktrees/feat && git commit -qm x',
      'git worktree add .worktrees/feat -b feat2 HEAD && git -C .worktrees/feat commit -qm x',
    ]) assert.equal(writes(c), false, c);
    for (const c of [
      `cd "$NOT_SET" && git -C sub commit -qm x`,
      `mkdir -p "${slash(tmp)}/other" && cd "${slash(tmp)}/elsewhere" && git commit -qm x`,
      `mkdir -p newpkg && cd newpkg && git add . && git commit -qm x`,
      `git -C "${slash(main)}" commit -qm x`,
    ]) assert.equal(writes(c), true, c);
    if (process.platform === 'win32') {
      const msys = (p) => slash(p).replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`);
      assert.equal(writes(`cd ${msys(wt)} || exit 1; git add -A && git commit -qm x`), false, 'a Git Bash path to a linked worktree');
      assert.equal(writes(`cd ${msys(main)} && git commit -qm x`, wt), true, 'a Git Bash path to the main checkout');
      const sp = `${slash(os.tmpdir())}/claude/0f3a9c/sess-1/scratchpad`;
      assert.ok(inScratchpad(`${sp}/trial`), 'the Windows scratchpad layout');
      assert.ok(inScratchpad(msys(`${sp}/trial`).replace(/^\/([a-z])/, (m, d) => `${d.toUpperCase()}:`)));
      assert.equal(writes(`git clone -q "${slash(main)}" "${sp}/trial" && cd "${sp}/trial" && git -C "${sp}/trial" commit -qm x --allow-empty`), false);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('main-checkout-guard: a variable naming a linked worktree survives commands that cannot rebind it', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-vars-')));
  const main = path.join(tmp, 'main');
  const gate = path.join(tmp, 'gate');
  try {
    execFileSync('git', ['init', '-q', main]);
    execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--detach', gate]);
    const writes = (command) => mainCheckoutGuard.writesMainCheckout(command, main);
    const G = `G=${gate.split(path.sep).join('/')}`;
    for (const c of [
      `${G}; git -C $G status --short | head; git -C $G checkout -q --detach HEAD && git -C $G log -1`,
      `${G}; rm -f $G/build.log $G/test.log; git -C $G checkout -q --detach HEAD`,
      `${G}; echo $G && git -C "$G" checkout -q --detach HEAD`,
      `${G}\nif [ -d "$G" ]; then\n  git -C "$G" checkout -q --detach HEAD\nfi`,
      `${G}; for s in a b; do\n  git -C $G checkout -q --detach HEAD\ndone`,
      `${G}; { echo start; }; git -C $G checkout -q --detach HEAD`,
      `${G}; printf '%s\\n' start; git -C $G checkout -q --detach HEAD`,
      // A loop over literal worktree names: each word is judged.
      `W=${path.dirname(gate).split(path.sep).join('/')}; for w in gate; do git -C $W/$w fetch -q origin; git -C $W/$w checkout -q --detach HEAD; done`,
      `for d in ${gate.split(path.sep).join('/')} ${gate.split(path.sep).join('/')}; do git -C "$d" checkout -q --detach HEAD; done`,
      // The same loop reaching each worktree by `cd`, in a subshell or not, relative or absolute.
      `cd ${tmp.split(path.sep).join('/')} && for d in gate gate; do (cd $d && git checkout -q --detach HEAD); done`,
      `for d in ${gate.split(path.sep).join('/')} ${gate.split(path.sep).join('/')}; do (cd "$d" && git checkout -q --detach HEAD); done`,
      `for d in ${gate.split(path.sep).join('/')} ${gate.split(path.sep).join('/')}; do cd $d && git checkout -q --detach HEAD; done`,
    ]) assert.equal(writes(c), false, c);
    for (const c of [
      `${G}; unset G; git -C $G checkout -q --detach HEAD`,
      `${G}; read G; git -C $G checkout -q --detach HEAD`,
      `${G}; for G in a; do git -C $G checkout x; done`,
      `W=${tmp.split(path.sep).join('/')}; for w in gate main; do git -C $W/$w checkout -q --detach HEAD; done`,
      `cd ${tmp.split(path.sep).join('/')} && for d in gate main; do (cd $d && git checkout -q --detach HEAD); done`,
      `for d in $(ls); do (cd $d && git checkout x); done`,
      // An inner loop reusing the name does not stand in for the outer word the `cd` took.
      `for d in ${main.split(path.sep).join('/')}; do cd $d; for d in ${gate.split(path.sep).join('/')}; do git checkout -q --detach HEAD; done; done`,
      `for w in $(ls); do git -C $w checkout x; done`,
      'for w in *; do git -C $w checkout x; done',
      `${G}; declare G=.; git -C $G checkout x`,
      `${G}; source ./env.sh; git -C $G checkout x`,
      `${G}; { G=.; }; git -C $G checkout x`,
      `${G}; f() { G=.; }; f; git -C $G checkout x`,
      `${G}; printf -v G '%s' .; git -C $G checkout x`,
      'git checkout -b x',
      `git -C ${main.split(path.sep).join('/')} switch main`,
      `git worktree remove --force ${gate.split(path.sep).join('/')}`,
    ]) assert.equal(writes(c), true, c);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tier-c-guard: a production write runs alone, never after another step of the same call', () => {
  for (const c of [
    "ssh box1 'sudo app.enable-https lets-encrypt 2>&1 | tail -3' && cf tunnels config update abc --body x",
    'git fetch && gh pr merge 30 --squash',
    'a | tail; glab mr merge 5',
    'cf schema builds triggers update; cf builds triggers update x',
    'bash -c "x | tail && cf dns records create z"',
    'make build && wrangler deploy',
    'ls && cf --profile work dns records create x',
    'npm run build | tail -5 && npx wrangler deploy',
    'npm test && gh -R o/r pr merge 31',
    'npm run build && wrangler d1 migrations apply DB --remote',
    'gh pr merge 1 --squash; gh pr merge 2 --squash',
    '(a | tail) && cf tunnels config update x',
    '(cd app && npm run build | tail -3 && wrangler deploy)',
    'echo $(npm run build && wrangler deploy)',
    'npm run build && npx wrangler@latest deploy',
    'x && npm exec -- wrangler deploy',
    'x && pnpm --filter web exec wrangler deploy',
  ]) assert.ok(tierCGuard.chainedProdWrite(c), c);
  for (const c of [
    'ls && cf schema builds triggers update 2>&1 | grep body',
    'ls && cf --profile work schema builds triggers update',
    'cf tunnels config update abc --body x',
    'cd repo && gh pr merge 30',
    'X=1; cf dns records delete r',
    'cf tunnels config update a && cf tunnels list',
    'cf dns records list --name update',
    "ssh h 'a | tail'",
    'gh pr view 30 && gh pr checks 30',
    'echo "a | tail && cf tunnels config update x"',
    'GH_TOKEN=$(gh auth token --user u) gh pr merge 31 --squash',
    'export GH_TOKEN=$(gh auth token --user u); gh pr merge 31',
    'ls && cf --profile work dns records list --name update',
    'CLOUDFLARE_API_TOKEN=$(x) npx wrangler deploy',
    '(cd app && wrangler deploy)',
  ]) assert.equal(tierCGuard.chainedProdWrite(c), null, c);
  const r = spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], { encoding: 'utf8', input: JSON.stringify({
    tool_name: 'Bash', transcript_path: path.join(os.tmpdir(), 'no-such.jsonl'),
    tool_input: { command: 'ssh h "a | tail -3" && cf tunnels config update abc' } }) });
  assert.equal(r.status, 2, 'a chained write is blocked whatever the user said');
  assert.match(r.stderr, /run the write alone/);
});

test('tier-c-guard: PowerShell $env: assignment and Set-Location before a prod write pass; chained writes still block', () => {
  for (const c of [
    '$env:GH_TOKEN = gh auth token --user u; gh pr merge 31 --merge --delete-branch',
    '$env:GH_TOKEN = $(gh auth token --user u); gh pr merge 31',
    '$env:GH_TOKEN = (gh auth token --user u); gh pr merge 31',
    "$env:GH_TOKEN='tok'; gh pr merge 31",
    "$env:GH_TOKEN = 'tok'; $env:LARKSUITE_CLI_PROFILE = 'p'; gh pr merge 31",
    'Set-Location repo; $env:GH_TOKEN = gh auth token --user u; gh pr merge 31',
    '$env:GH_TOKEN=gh auth token --user u; gh pr merge 31',
    '$env:GH_TOKEN=(gh auth token --user u); gh pr merge 31',
    '$env:GH_TOKEN = (gh auth token --user u).Trim(); gh pr merge 31',
  ]) assert.equal(tierCGuard.chainedProdWrite(c), null, c);
  for (const c of [
    'ls; $env:GH_TOKEN = gh auth token --user u; gh pr merge 31',
    '$env:GH_TOKEN = gh auth token --user u; ls; gh pr merge 31',
    '(ls); gh pr merge 31',
    '$env:X = gh pr merge 1; gh pr merge 2',
    '$env:X = (gh pr merge 1); gh pr merge 2',
    '$env:X = $(gh pr merge 1); gh pr merge 2',
    '$env:X=gh pr merge 1; gh pr merge 2',
    '$env:X=(gh pr merge 1); gh pr merge 2',
    '$env:X=(gh auth token).Trim(); ls; gh pr merge 2',
    'gh pr merge 1; $env:GH_TOKEN = gh auth token --user u; gh pr merge 2',
  ]) assert.ok(tierCGuard.chainedProdWrite(c), c);
});


test('tier-c-guard: an Orca message is not the user\'s words; a trigger on the schedule config and a merge are not tier C', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tierc-'));
  const t = path.join(tmp, 't.jsonl');
  const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
  const orca = '──── From: TERM_4041-AB (term_4041-ab) (worker_done) ────\nSubject: MR !578 reviewed: 0 blocking findings, ready to merge?';
  const run = (command, lines) => {
    fs.writeFileSync(t, lines.join('\n') + '\n');
    return spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], { encoding: 'utf8', input: JSON.stringify({
      tool_name: 'Bash', session_id: 'tierc-test', cwd: tmp, transcript_path: t, tool_input: { command } }) });
  };
  try {
    const trigger = "ssh vps 'docker exec sched airflow dags trigger ing_shopify_orders'";
    assert.equal(run(trigger, [user('sao chưa chạy?')]).status, 0, 'the schedule config is not tier C');
    const conf = "ssh vps 'docker exec sched airflow dags trigger ing_x --conf \"{\\\"a\\\":1}\"'";
    assert.equal(run(conf, [user('ok'), user([{ type: 'text', text: orca }])]).status, 0, 'the latest words are Viet\'s "ok", not the worker\'s');
    const asked = run(conf, [user('sao chưa chạy?')]);
    assert.equal(asked.status, 2);
    assert.match(asked.stderr, /question/);
    assert.equal(run("ssh vps 'airflow dags unpause mdl_x'", [user('bật lại thì sao?')]).status, 2);
    assert.equal(run('gh pr merge 31 --squash', [user('merge chưa?')]).status, 0, 'a merge is judged by its deploy, not here');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tier-c-guard: a Lark send whose text the user never saw as text is blocked; one shown in a reply or typed by the user passes', () => {
  const { larkSendText } = tierCGuard;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tierc-lark-'));
  const t = path.join(tmp, 't.jsonl');
  const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
  const said = (blocks) => JSON.stringify({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: blocks } });
  const draft = 'Chào chị, chị cấp lại quyền cho bot trên bảng số liệu giúp em nhé.\nEm cảm ơn chị.';
  const autos = path.join(tmp, 'automations.json');
  const afkPrompt = 'Đọc AGENTS.md của afk-agent trước và xử lý các ứng viên tin nhắn khi Việt vắng mặt.';
  fs.writeFileSync(autos, JSON.stringify({ result: [{ name: 'AFK Agent', prompt: afkPrompt }] }));
  const run = (command, lines) => {
    fs.writeFileSync(t, lines.join('\n') + '\n');
    return spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], { encoding: 'utf8', env: { ...process.env, TIER_C_AUTOMATIONS: autos }, input: JSON.stringify({
      tool_name: 'Bash', session_id: 'tierc-lark', cwd: tmp, transcript_path: t, tool_input: { command } }) });
  };
  const forms = [
    `lark-cli im +messages-reply --message-id om_1 --text "${draft}"`,
    `lark-cli im +messages-send --as user --chat-id oc_1 --markdown "$(cat <<'EOF'\n${draft}\nEOF\n)"`,
    `lark-cli im +messages-reply --message-id om_1 --markdown - <<'EOF'\n${draft}\nEOF`,
    `MSG='${draft}'; lark-cli im +messages-send --chat-id oc_1 --text "$MSG"`,
    `lark-cli im +messages-send --chat-id oc_1 --content '${JSON.stringify({ text: draft })}'`,
  ];
  try {
    for (const c of forms) assert.equal(larkSendText(c, tmp).replace(/\s+/g, ' '), draft.replace(/\s+/g, ' '), c);
    assert.equal(larkSendText('lark-cli im +chat-messages-list --chat-id oc_1', tmp), null, 'a read sends nothing');
    assert.equal(larkSendText('lark-cli im +messages-send --chat-id oc_1 --text "$(python3 x.py)"', tmp), null, 'text it cannot read passes');
    const thinking = [user('ok nhắn lại giúp tôi'), said([{ type: 'thinking', thinking: draft, signature: 'x' }, { type: 'text', text: 'Bản nháp ở ngay trên.' }])];
    const asked = [user('ok nhắn lại giúp tôi'), said([{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: draft }] } }])];
    const shown = [user('ok nhắn lại giúp tôi'), said([{ type: 'text', text: `Bản nháp:\n\n> ${draft.replace('\n', '\n> ')}\n\nGửi nhé?` }]), user('gửi đi')];
    const typed = [user(`nhắn giúp: ${draft}`)];
    for (const c of forms) {
      for (const [lines, want, why] of [[thinking, 2, 'only in thinking'], [asked, 2, 'only in an ask box'], [shown, 0, 'shown as text, quoted'], [typed, 0, 'typed by the user']]) {
        const r = run(c, lines);
        assert.equal(r.status, want, `${why}: ${c.slice(0, 60)}`);
        if (want === 2) assert.match(r.stderr, /never appeared to the user/);
      }
    }
    assert.equal(run(forms[2], [user(afkPrompt), said([{ type: 'thinking', thinking: draft, signature: 'x' }])]).status, 0, 'an automation run has no one to show a draft to');
    fs.writeFileSync(autos, JSON.stringify({ result: [{ name: 'AFK Agent', prompt: afkPrompt }, { name: 'Nhắc', prompt: '/nhac-viec chạy lượt sáng' }] }));
    const slash = user('<command-message>nhac-viec</command-message>\n<command-name>/nhac-viec</command-name>\n<command-args>chạy lượt sáng</command-args>');
    assert.equal(run(forms[2], [slash, said([{ type: 'thinking', thinking: draft, signature: 'x' }])]).status, 0, 'an automation whose prompt is a slash command');
    const card = JSON.stringify({ config: { wide_screen_mode: true }, header: { template: 'blue', title: { tag: 'plain_text', content: 'Nhắc quyền' } },
      elements: [{ tag: 'markdown', content: draft }] });
    const shownCard = [user('gửi thẻ'), said([{ type: 'text', text: `Thẻ sẽ gửi:\n\nNhắc quyền\n\n${draft}` }])];
    assert.equal(run(`lark-cli im +messages-send --chat-id oc_1 --msg-type interactive --content '${card}'`, shownCard).status, 0, 'a card is compared by its words, not its layout');
    assert.equal(run(`lark-cli im +messages-send --chat-id oc_1 --text "${draft}" --dry-run`, thinking).status, 0, 'a dry run sends nothing');
    fs.writeFileSync(autos, 'not json');
    assert.equal(run(forms[0], thinking).status, 0, 'an Orca that cannot answer fails open');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tier-c-guard: a Lark send matching an approved plan passage (with <…> placeholders) passes; other text or a draft plan is blocked', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tierc-lark-plan-'));
  const t = path.join(tmp, 't.jsonl');
  const home = path.join(tmp, 'home');
  const plans = path.join(home, '.claude', 'plans', tmp.replace(/[^A-Za-z0-9]/g, '-'));
  const autos = path.join(tmp, 'automations.json');
  fs.mkdirSync(plans, { recursive: true });
  fs.writeFileSync(autos, JSON.stringify({ result: [] }));
  const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
  const said = (blocks) => JSON.stringify({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: blocks } });
  const run = (text, sessionId = 'tierc-lark-plan') => {
    fs.writeFileSync(t, [user('làm theo plan'), said([{ type: 'text', text: 'Đang làm bước gửi tin.' }])].join('\n') + '\n');
    return spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, TIER_C_AUTOMATIONS: autos },
      input: JSON.stringify({
        tool_name: 'Bash',
        session_id: sessionId,
        cwd: tmp,
        transcript_path: t,
        tool_input: { command: `lark-cli im +messages-send --chat-id oc_1 --text "${text}"` },
      }),
    });
  };
  try {
    const planFile = path.join(plans, 'p.html');
    fs.writeFileSync(planFile, htmlPlan([
      '---',
      'status: approved',
      'session: tierc-lark-plan',
      '---',
      '',
      '- Push `<branch>`',
      '## Gửi tin',
      '> Dạ em gửi chị **bảng** lúc `<giờ>` ạ',
      '>',
      '> Dạ em gửi <người> bảng số liệu cập nhật lúc <giờ> ạ',
      '>',
      '> Dạ em gửi chị bảng số liệu của <người>',
      '> Em cảm ơn chị nhiều ạ',
      '>',
      '> Gửi: <nội dung> ạ',
      '>',
      '> <người> gửi <việc>',
      '>',
      '> Dạ <người>',
      '> Cảm ơn',
      '>',
      '> Nội dung:',
      '> <nội dung>',
      '',
    ].join('\n')));
    assert.equal(run('Dạ em gửi chị bảng lúc 10:30 ạ').status, 0, 'message matching approved plan template passes');
    assert.equal(run('Dạ em gửi chị Lan bảng số liệu cập nhật lúc 10:30 ạ').status, 0, 'multi-placeholder template with enough fixed text passes');
    assert.equal(run('Dạ em gửi chị bảng số liệu của chị Lan\nEm cảm ơn chị nhiều ạ').status, 0, 'multi-line template matching every line passes');
    const other = run('Em báo nghỉ hôm nay ạ');
    assert.equal(other.status, 2, 'unrelated message is blocked even when ending with the same word or when plan has bare placeholder');
    assert.match(other.stderr, /never appeared to the user/);
    assert.equal(run('Dạ em gửi chị bảng lúc 10:30 nhé').status, 2, 'changed tail outside placeholder is blocked');
    assert.equal(run('Dạ em gửi chị bảng lúc  ạ').status, 2, 'empty placeholder does not match');
    assert.equal(run('Dạ em gửi chị bảng lúc 10:30 và em xin phép gửi thêm toàn bộ thông tin nội bộ khác ạ').status, 2, 'placeholder exceeding half the message is blocked');
    assert.equal(run('Gửi: em báo nghỉ hôm nay và xoá dữ liệu ạ').status, 2, 'loose template Gửi: <nội dung> ạ blocks unrelated text');
    assert.equal(run('Em gửi chị bảng lương mật của công ty ạ').status, 2, 'loose template <người> gửi <việc> blocks unrelated text');
    assert.equal(run('Dạ em báo nghỉ hôm nay ạ').status, 2, 'loose multi-line template Dạ <người> / Cảm ơn blocks single-line unrelated text');
    assert.equal(run('Dạ em báo nghỉ hôm nay\nCảm ơn').status, 2, 'loose multi-line template Dạ <người> / Cảm ơn blocks short-fixed unrelated text');
    assert.equal(run('Dạ em gửi chị bảng số liệu của chị Lan').status, 2, 'dropping following line of multi-line plan block is blocked');
    assert.equal(run('Dạ em gửi chị bảng số liệu của chị Lan\nEm thêm dòng ngoài plan\nEm cảm ơn chị nhiều ạ').status, 2, 'placeholder matching across newline is blocked');
    assert.equal(run('Dạ em gửi chị bảng lúc 10:30 ạ', 'other-session').status, 2, 'approved plan of another session does not pass');
    // Drafts written as the HTML plan writes them: each <blockquote> is its own passage, even with no line between.
    fs.writeFileSync(planFile, '<!--\n---\nstatus: approved\nsession: tierc-lark-plan\n---\n-->\n<h2>Gửi tin</h2>' +
      '<blockquote><p>Dạ em gửi &lt;người&gt; bảng số liệu cập nhật lúc &lt;giờ&gt; ạ</p></blockquote>' +
      '<blockquote><p>Dạ em gửi chị bảng số liệu của &lt;người&gt;</p><p>Em cảm ơn chị nhiều ạ</p></blockquote>');
    assert.equal(run('Dạ em gửi chị Lan bảng số liệu cập nhật lúc 10:30 ạ').status, 0, 'the first of two adjacent blockquotes passes alone');
    assert.equal(run('Dạ em gửi chị bảng số liệu của chị Lan\nEm cảm ơn chị nhiều ạ').status, 0, 'the second blockquote passes alone');
    fs.writeFileSync(planFile, htmlPlan('---\nstatus: draft\nsession: tierc-lark-plan\n---\n\n## Gửi tin\n> Dạ em gửi chị bảng lúc <giờ> ạ\n'));
    const draft = run('Dạ em gửi chị bảng lúc 10:30 ạ');
    assert.equal(draft.status, 2, 'draft plan is blocked');
    assert.match(draft.stderr, /never appeared to the user/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-file-guard: a dotenv the shell loads with its stderr kept is said once; a parser or dropped stderr passes', () => {
  const { shellDotenv } = require('../core/hooks/secret-file-guard.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfg-dotenv-'));
  try {
    fs.writeFileSync(path.join(tmp, '.env'), 'FAKE_VALUE=abc$MADEUPTAIL\n');
    fs.writeFileSync(path.join(tmp, 'dryrun.sh'), 'set -u\nset -a\n. "$WT/.env"\nset +a\npython3 x.py\n');
    for (const c of ['set -u; set -a; . ./.env; set +a; python3 x.py', 'source .env && make run', 'bash dryrun.sh --check'])
      assert.ok(shellDotenv(c, tmp), c);
    for (const c of ['set -a; . ./.env 2>/dev/null; set +a; python3 x.py', 'source .env >/dev/null 2>&1', '. ./.env.example',
      '. ./.env > /dev/null 2>&1', '{ set -a; . ./.env; set +a; } 2>/dev/null; python3 x.py',
      'node --env-file=.env x.js', 'python3 x.py ./.env', 'echo ". ./.env"', 'grep -o \'^[A-Z_][A-Z0-9_]*=\' .env'])
      assert.equal(shellDotenv(c, tmp), null, c);
    const hook = (command) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'secret-file-guard.cjs')], { encoding: 'utf8',
      input: JSON.stringify({ tool_name: 'Bash', session_id: `sfg-dotenv-${process.pid}`, cwd: tmp, tool_input: { command } }) });
    const first = hook('set -u; set -a; . ./.env; set +a; python3 x.py');
    assert.equal(first.status, 2);
    assert.match(first.stderr, /read the dotenv as code/);
    assert.equal(hook('set -u; set -a; . ./.env; set +a; python3 x.py').status, 0, 'said once');
    assert.equal(hook('set -a; . ./.env 2>/dev/null; set +a; python3 x.py').status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-file-guard: loading a dotenv then echoing an exit code or an unrelated variable passes; echoing one of its keys does not', () => {
  const { printedSecrets } = require('../core/hooks/secret-file-guard.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfg-'));
  fs.writeFileSync(path.join(tmp, '.env'), 'API_KEY=x\nexport DB_URL=y\n');
  const isSecret = (f) => path.basename(f) === '.env';
  const leak = (c) => printedSecrets(c, isSecret, tmp);
  try {
    for (const c of [
      'set -a && . ./.env && set +a && python3 -I x.py > out.txt 2>&1; echo exit=$?; tail -3 out.txt; wc -l < log.jsonl',
      'set -a; . ./.env; set +a; python3 x.py; echo "rows=$N $1"',
    ]) assert.deepEqual(leak(c), [], c);
    for (const c of ['set -a; . ./.env; echo $API_KEY', 'set -a; . ./.env; printf "%s" "${DB_URL}"', 'set -a; . ./.env; env', 'set -x; . ./.env', 'tail -3 .env'])
      assert.deepEqual(leak(c), c.startsWith('tail') ? ['.env'] : ['./.env'], c);
    assert.deepEqual(printedSecrets('. ./.env; echo $ANY', isSecret, path.join(tmp, 'missing')), ['./.env'], 'an unreadable file counts every variable');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('watch-guard: the hook holds a background loop or sleep inside bash -c, sh -c or eval, and a foreground remote loop over a list not written out or that sleeps', () => {
  // [command, run_in_background, held]: each run once in a new session, so a hold is the first one (block-once).
  // Cases nudges.test.cjs already runs through the hook (three listed reads, a $(…) list, a sleep after the
  // call, six items, a local loop over $(cat hosts)) are not repeated here. The hook's block-once memory goes
  // to a temp dir of this test's own, never the one live sessions share.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-shape-'));
  const cases = [
    ["nohup bash -c 'while true; do sleep 5; done' &", true, true],
    ["sh -c 'sleep 600; gh pr checks 1'", true, true],
    ["bash -c 'until curl -sf x; do sleep 2; done'", false, true],
    ["eval 'while true; do sleep 1; done'", false, true],
    ["ssh h 'while true; do docker exec c check; done'", true, true],
    ['while true; do gh api x; done', false, true],
    // A remote loop in the foreground: held when its list is not written out, or when it sleeps.
    ['for h in $HOSTS; do ssh $h x; done', false, true],
    ['for a in "$@"; do gh api x/$a; done', false, true],
    ['for f in *.json; do gh api x; done', false, true],
    ['for n in {1..9}; do gh api x; done', false, true],
    ['for n; do ssh h x; done', false, true],
    ['for ((i=0;i<3;i++)); do ssh h x; done', false, true],
    ['for n in 1 2 3; do sleep 5; glab api x/$n; done', false, true],
    ['for a in $(ls); do for b in 1 2; do ssh h x; done; done', false, true],
    ['for a in 1 2; do for b in $(ls); do ssh h x; done; done', false, true],
    ['while read h; do ssh $h uptime; done<hosts', false, true],
    ['for h in $(cat hosts); do ssh $h uptime; done>out.txt', false, true],
    // Passed: a script for another machine is one remote call; a call before or after a loop runs once;
    // listed items (quoted too); a glued `done>file` closes its loop; a loop that only walks a list.
    ["ssh host 'for f in *; do cat $f; done'", false, false],
    ["bash -c 'for h in a b; do ssh $h x; done'", false, false],
    ['ssh h cat log > f; for x in a b; do grep $x f; done', false, false],
    ['for x in a b; do grep $x f; done; glab api y', false, false],
    ['for x in a; do for y in b; do echo; done; ssh h z; done', false, false],
    ['for n in "a b" c; do ssh h x; done', false, false],
    ['for a in $(ls); do echo $a; done>out; for n in 1 2; do ssh h x; done', false, false],
    ['for n in 1 2 3; do echo $n; done; sleep 1; glab api y', false, false],
    ['while IFS= read -r f; do ln -s "$f" x; done < list', true, false],
  ];
  try {
    cases.forEach(([command, bg, held], i) => {
      const r = spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], {
        input: JSON.stringify({ session_id: `wg-shape-${i}`, cwd: tmp, tool_name: 'Bash',
          tool_input: bg ? { command, run_in_background: true } : { command } }),
        encoding: 'utf8', env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
      assert.equal(r.status, held ? 2 : 0, `${held ? 'held' : 'passed'}${bg ? ' (background)' : ''}: ${command}\n${r.stderr}`);
    });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('secret-file-guard: a relative dotenv loaded after a `cd` counts every variable an echo names', () => {
  const { printedSecrets } = require('../core/hooks/secret-file-guard.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfg-cd-'));
  for (const [d, key] of [['a', 'A_KEY'], ['b', 'B_TOKEN']]) {
    fs.mkdirSync(path.join(tmp, d));
    fs.writeFileSync(path.join(tmp, d, '.env'), `${key}=x\n`);
  }
  const isSecret = (f) => path.basename(f) === '.env';
  const leak = (c) => printedSecrets(c, isSecret, path.join(tmp, 'a'));
  try {
    assert.deepEqual(leak('cd ../b && source .env && echo $B_TOKEN'), ['.env']);
    assert.deepEqual(leak('env -C ../b true; source .env; echo $B_TOKEN'), ['.env']);
    assert.deepEqual(leak('cd ../b && set -a && . ./.env && set +a && python3 x.py; echo exit=$?'), [], 'no variable named');
    assert.deepEqual(leak('source .env && echo $B_TOKEN'), [], 'the cwd file does not set it');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-file-guard: a dotenv loaded with `set -a` then used by curl inside `$(…)` passes, after a literal `cd` too', () => {
  const { printedSecrets } = require('../core/hooks/secret-file-guard.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfg-subst-'));
  fs.mkdirSync(path.join(tmp, 'app'));
  fs.writeFileSync(path.join(tmp, 'app', '.env'), 'SUPABASE_URL=x\nSERVICE_KEY=y\n');
  fs.writeFileSync(path.join(tmp, '.env'), 'DATABASE_URL=z\n');
  const isSecret = (f) => path.basename(f) === '.env';
  const leak = (c) => printedSecrets(c, isSecret, tmp);
  const load = 'cd app && set -a; . ./.env; set +a; ';
  const root = 'set -a; . ./.env; set +a; echo "db=$DATABASE_URL"';
  try {
    for (const c of [
      load + 'H=(-H "apikey: $SERVICE_KEY"); U=$SUPABASE_URL\nfor e in a@example.com; do\n  echo "=== $e"\n' +
        '  id=$(curl -s "${H[@]}" "$U/rest/v1/rpc/find" -d "{\\"p\\":\\"$e\\"}" | tr -d \'"\')\n  echo "user_id: $id"\n' +
        '  echo "orders: $(curl -s "${H[@]}" "$U/rest/v1/orders?email=eq.$e" | python3 -c "import json,sys;print(json.load(sys.stdin))")"\ndone',
      load + 'echo "n: `curl -s $SUPABASE_URL`"',
      load + 'echo "n: $(curl -s "$(date)" -H "k: $SERVICE_KEY")"',
      `cd "${path.join(tmp, 'app').replace(/\\/g, '/')}" && set -a; . ./.env; set +a; echo "x $e"`,
      'cd app; cd ..; cd app && . ./.env; echo "$OTHER"',
    ]) assert.deepEqual(leak(c), [], c);
    for (const c of [
      load + 'echo "$SERVICE_KEY"',
      load + 'U=$SUPABASE_URL; echo "$U"',
      load + 'echo "$(echo $SERVICE_KEY)"',
      'cd "$D" && . ./.env; echo "$e"',
      'cd - && . ./.env; echo "$e"',
      'env -C /x true; cd app && . ./.env; echo "$e"',
      load + 'echo "v: $(echo "$v" | sed \'s/ (.*//\') k=$SERVICE_KEY"',
      load + 'echo "$(( $SERVICE_KEY + 1 ))"',
      '(cd app && npm ci); ' + root,
      'D=$(cd app && pwd); ' + root,
      'pushd app >/dev/null; npm run build; popd >/dev/null; ' + root,
      'cd app && (set -a; . ./.env; set +a; echo "k=$SERVICE_KEY")',
    ]) assert.deepEqual(leak(c), ['./.env'], c);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('user-intent: every Orca message header is not the user\'s words, whatever its priority or type', () => {
  for (const text of [
    '──── From: TERM_4041-AB (term_4041-ab) (worker_done) ────\nSubject: x',
    '──── From: TERM_4041-AB (term_4041-ab) [HIGH] (escalation) ────\nCó pause DAG không?',
    '──── From: TERM_4041-AB (term_4041-ab) ────\nxin chỉ thị',
  ]) assert.equal(userIntent.promptText({ type: 'user', message: { content: text } }), null, text);
  assert.equal(userIntent.promptText({ type: 'user', message: { content: 'From: Viet, ok làm đi' } }), 'From: Viet, ok làm đi');
});

test('dispatch-split-guard: the model and the effort reminders are each said once for the same command', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsg-keys-'));
  const t = path.join(tmp, 't.jsonl');
  // The user asks for the Claude worker, so only the model and effort reminders are in play here.
  fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: 'giao worker, một con Claude opus' } }) + '\n');
  const session = `dsg-keys-${process.pid}-${Date.now()}`;
  const spec = '--spec "Rà; chạy orca orchestration check --peek sau mỗi 10 lệnh"';
  const both = `orca orchestration worker-start ${spec} --agent antigravity --model gemini-3.8-flash` +
    ` ; orca orchestration worker-start ${spec} --agent claude --model claude-opus-5-5`;
  const run = () => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'dispatch-split-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: session, transcript_path: t, cwd: tmp, tool_input: { command: both } }) });
  try {
    const first = run();
    assert.equal(first.status, 2);
    assert.match(first.stderr, /bare alias/);
    const second = run();
    assert.equal(second.status, 2, 'the effort reminder still comes once');
    assert.match(second.stderr, /--effort/);
    assert.equal(run().status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-file-guard: a variable set from a dotenv key carries it', () => {
  const { printedSecrets } = require('../core/hooks/secret-file-guard.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfg-alias-'));
  fs.writeFileSync(path.join(tmp, '.env'), 'A_KEY=x\n');
  const leak = (c) => printedSecrets(c, (f) => path.basename(f) === '.env', tmp);
  try {
    assert.deepEqual(leak('source .env; X=$A_KEY; echo $X'), ['.env']);
    assert.deepEqual(leak('source .env; export Y="${A_KEY}"; Z=$Y; printf "%s" "$Z"'), ['.env']);
    assert.deepEqual(leak('source .env; N=3; echo $N'), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('main-checkout-guard: upkeep after a merge passes; a branch or reset that drops unpushed commits stays gated', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-upkeep-')));
  const main = path.join(tmp, 'main');
  const bare = path.join(tmp, 'remote.git');
  const P = (p) => p.split(path.sep).join('/');
  const git = (...a) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  try {
    execFileSync('git', ['init', '-q', main]);
    execFileSync('git', ['init', '-q', '--bare', bare]);
    git('commit', '-qm', 'base', '--allow-empty');
    git('remote', 'add', 'origin', bare);
    git('push', '-q', 'origin', 'HEAD:refs/heads/main');
    for (const b of ['done', 'pr', 'ahead']) git('branch', b);
    git('push', '-q', 'origin', 'done', 'pr', 'ahead');
    git('checkout', '-q', 'done'); git('commit', '-qm', 'merged work', '--allow-empty'); git('push', '-q', 'origin', 'done');
    git('checkout', '-q', 'ahead'); git('commit', '-qm', 'only local', '--allow-empty');
    git('checkout', '-q', '-b', 'local'); git('commit', '-qm', 'never pushed', '--allow-empty');
    git('checkout', '-q', 'pr');
    git('fetch', '-q', 'origin');
    const writes = (c) => mainCheckoutGuard.writesMainCheckout(c, main);
    const M = P(main);
    const W = P(path.join(tmp, 'wt-new'));
    for (const c of [
      `W=${W}; M=${M}; git -C $M worktree add -q --detach $W HEAD && cd $W && git merge --no-ff --no-commit origin/main`,
      `git -C ${M} worktree add -q -b revert/x ${W} origin/main && cd ${W} && git revert --no-edit HEAD`,
      'git worktree add -q -b feat/x ../wt-rel origin/main && cd ../wt-rel && git commit -qam m',
      `git -C ${M} fetch -q --prune origin && git -C ${M} branch -D done`,
      'git branch -D done pr',
      'git branch -D done >/dev/null',
      'git branch -D done pr 2>&1 | tail -1',
      'git branch -D done > /dev/null 2>&1',
      `cd ${M} && git worktree remove ../gone && git branch -D done >/dev/null && git worktree add -q -b c ${W} origin/main`,
      'git branch --unset-upstream',
      'git branch -u origin/pr pr',
      `git worktree add -q -B pr ${W} origin/pr`,
      `git worktree add -q -B brand-new ${W} origin/main`,
      `git worktree add --orphan -b fresh ${W} && cd ${W} && git commit -qm y --allow-empty`,
    ]) assert.equal(writes(c), false, c);
    for (const c of [
      `git worktree add -q ${W} && cd ${M} && git merge origin/main`,
      `cd ${P(path.join(tmp, 'nowhere'))} && git merge origin/main`,
      'git branch -D local',
      'git branch -D local >/dev/null',
      'git branch -D done local 2>&1 | tail -1',
      'git commit -qm x > /dev/null',
      'git branch -D done local',
      'git branch -D missing',
      'git worktree add -B ahead ../wt origin/ahead',
      'git worktree add -fB pr ../wt origin/pr',
    ]) assert.equal(writes(c), true, c);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('main-checkout-guard: $PWD, a forced worktree removal with nothing to lose, and a repo with no commit', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-force-')));
  const main = path.join(tmp, 'main');
  const bare = path.join(tmp, 'remote.git');
  const id = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...id, ...a], { encoding: 'utf8' });
  const P = (p) => p.split(path.sep).join('/');
  try {
    execFileSync('git', ['init', '-q', main]);
    const writes = (c, cwd = main) => mainCheckoutGuard.writesMainCheckout(c, cwd);
    assert.equal(writes('git add -A && git commit -qm "first"'), false, 'no commit yet');
    fs.writeFileSync(path.join(main, 'a'), '1\n');
    git(main, 'add', 'a'); git(main, 'commit', '-qm', 'base');
    assert.equal(writes('git add -A && git commit -qm "second"'), true, 'a repo with a commit');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    git(main, 'remote', 'add', 'origin', bare);
    git(main, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    git(main, 'fetch', '-q', 'origin');
    const wt = {};
    for (const n of ['clean', 'linked', 'dirty', 'extra', 'ahead']) {
      wt[n] = path.join(tmp, 'wts', n);
      git(main, 'worktree', 'add', '-q', '-b', n, wt[n], 'origin/main');
    }
    fs.writeFileSync(path.join(wt.dirty, 'a'), '2\n');
    fs.writeFileSync(path.join(wt.extra, 'new.txt'), 'x\n');
    git(wt.ahead, 'commit', '-qm', 'never pushed', '--allow-empty');
    assert.equal(writes('WT=$PWD/wts/clean; git -C $WT checkout -q --detach HEAD', tmp), false, '$PWD of the session');
    assert.equal(writes(`cd ${P(tmp)}; WT=$PWD/wts/clean; git -C $WT checkout -q --detach HEAD`), false, '$PWD after a cd');
    assert.equal(writes('WT=$PWD/main; git -C $WT checkout -q --detach HEAD', tmp), true, '$PWD leading to the main checkout');
    assert.equal(writes('git -C $PWD checkout x'), true, '$PWD itself');
    assert.equal(writes('WT=$(pwd)/wts/clean; git -C "$WT" checkout -q --detach HEAD', tmp), false, '$(pwd)');
    assert.equal(writes('git -C "$(pwd)" checkout x'), true, '$(pwd) itself');
    assert.equal(writes('git worktree remove --force ../wts/clean'), false, 'nothing to lose');
    assert.equal(writes('for w in clean; do git worktree remove --force ../wts/$w 2>&1 | tail -1; done'), false, 'in a loop');
    assert.equal(writes('for w in clean dirty; do git worktree remove --force ../wts/$w; done'), true, 'one of the loop is dirty');
    assert.equal(writes('git worktree remove --force ../wts/dirty'), true, 'a changed tracked file');
    assert.equal(writes('git worktree remove -f ../wts/extra'), true, 'an untracked file');
    assert.equal(writes('git worktree remove --force ../wts/ahead'), true, 'a commit never pushed');
    assert.equal(writes('git worktree remove --force $W'), true, 'an unknown path');
    assert.equal(writes('git worktree remove -f -f ../wts/clean'), true, 'a locked worktree');
    let links = true;
    try { fs.symlinkSync(path.join(main, 'a'), path.join(wt.linked, '.settings')); } catch { links = false; }
    if (links) assert.equal(writes('git worktree remove --force ../wts/linked'), false, 'only a symlink untracked');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('main-checkout-guard: core.hooksPath counts only when git runs with it', () => {
  const { hooksOff } = mainCheckoutGuard;
  for (const c of ['git -c core.hooksPath=/dev/null commit -m x', 'git -C r -c core.hookspath=x push', 'bash -c "git -c core.hooksPath=x commit"'])
    assert.equal(hooksOff(c), true, c);
  for (const c of ['git commit -m "never run git -c core.hooksPath=/dev/null"', 'echo git -c core.hooksPath=x', 'git -c user.name=x commit'])
    assert.equal(hooksOff(c), false, c);
});

test('watch-guard: a background sleep is held only as the first work or inside a loop; a pipe after watch.sh is held and named', () => {
  const W = '~/.claude/scripts/watch.sh --check "node x" --ok done --wait running';
  // The hook's block-once memory goes to a temp dir of this test's own, never the one live sessions share.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-sleep-'));
  const run = (command, i) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], {
    input: JSON.stringify({ session_id: `wg-sleep-${i}`, cwd: tmp, tool_name: 'Bash',
      tool_input: { command, run_in_background: true, timeout: 3300000 } }),
    encoding: 'utf8', env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
  const passed = ['S=1; export P=x; pg_ctl start >/dev/null; sleep 2; pg_isready; sh build.sh',
    'make build; sleep 3; curl -s localhost:8080', 'python3 mutate.py',
    'echo "$(date)"; make build; sleep 3; curl -s localhost:8080', // a $(…) of a setup command is setup, the build is work
    `set -o pipefail; ${W} 2>&1 | tail -5`, `${W} > /tmp/l 2>&1`, `${W} || echo failed`, 'other/watch.sh --check x | tail'];
  const held = ['sleep 600; orca orchestration worker-show --dispatch x', 'cd /tmp && sleep 300 && gh run view 1',
    '(sleep 600; gh run view 1)', 'for i in 1 2; do make; sleep 5; done',
    'export GH_TOKEN=$(gh auth token --user u); sleep 600; gh pr checks 78', 'cd "$(git rev-parse --show-toplevel)" && sleep 600 && gh run view 1',
    'echo "waiting for CI"; sleep 900; gh run view 123', 'mkdir -p /tmp/x; now=$(date +%s); echo "chờ 60 s"; sleep 60; python3 run.py'];
  try {
    passed.forEach((t, i) => assert.equal(run(t, `p${i}`).status, 0, t));
    held.forEach((t, i) => assert.equal(run(t, `h${i}`).status, 2, t));
    for (const [t, i] of [[`${W} 2>&1 | tail -5`, 'w1'], [`${W} | grep WATCH`, 'w2']]) {
      const r = run(t, i);
      assert.equal(r.status, 2, t);
      assert.match(r.stderr, /pipe after watch\.sh/, t);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('shell-words: `2>&1`, `>&2` and `&>file` stay inside their command', () => {
  const { commands, pipedInto } = require('../core/hooks/lib/shell-words.cjs');
  const all = commands('a --x 2>&1 | tail -5');
  assert.deepEqual(all.map((w) => [...w]), [['a', '--x', '2>&1'], ['tail', '-5']]);
  assert.equal(pipedInto(all, 0).length, 1);
  assert.deepEqual(commands('echo x >&2; b &> out.log').map((w) => [...w]), [['echo', 'x', '>&2'], ['b', '&>', 'out.log']]);
  assert.deepEqual(commands('a & b').map((w) => [...w]), [['a'], ['b']], 'a lone & still ends a command');
});

test('watch-guard: a piped watch.sh whose first report outlives the timeout gets both reminders in its one hold', () => {
  const s = `wg-both-${process.pid}-${Date.now()}`;
  const run = (input) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: s, cwd: os.tmpdir(), tool_input: input }) });
  const w = { command: '~/.claude/scripts/watch.sh --check "x" --ok done --wait running --checkpoint 3600 2>&1 | tail -5', run_in_background: true };
  const first = run(w);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /pipe after watch\.sh/);
  assert.match(first.stderr, /first reports after 3600 s/);
  assert.equal(run(w).status, 0, 'said once');
});

test('watch-guard: a watch.sh path inside a quoted string is text; a real run is still read', () => {
  const { watchRuns } = require('../core/hooks/watch-guard.cjs');
  const W = '~/.claude/scripts/watch.sh';
  for (const t of [`node t.cjs "set -o pipefail; ${W} --check y --ok done"`,
    `orca orchestration worker-start --agent codex --spec "Chạy xong; ${W} --check x --ok done"`,
    `t "echo == pipe; ${W} --check x | tail -5"`, `bash -n ${W}`, `grep -n die ${W}`, `sed -n 1,9p ${W}`])
    assert.deepEqual(watchRuns(t, os.tmpdir()), [], t);
  assert.deepEqual(watchRuns(`${W} --check "x --once" --ok done`, os.tmpdir()), ['--check "" --ok done'], 'a quoted --once is no --once');
  assert.deepEqual(watchRuns(`timeout 900 ${W} --check x --ok done --checkpoint 1200 --deadline 1h30m 2>&1 | tail -5`, os.tmpdir()),
    ['--check x --ok done --checkpoint 1200 --deadline 1h30m 2>&1'], 'arguments read through a wrapper, up to the pipe');
  assert.deepEqual(watchRuns(`${W} --check x \\\n  --once`, os.tmpdir()), ['--check x --once'], 'a continued line keeps its --once');
  assert.deepEqual(watchRuns(`X=$(${W} --once --check x --ok done)`, os.tmpdir()), ['--once --check x --ok done'], 'a run inside $(…)');
  for (const t of [`${W} --once --check x --ok done`, `cd /tmp && ${W} --check x --ok done`, `bash ${W} --check x --ok done`,
    `"$HOME/.claude/scripts/watch.sh" --check x --ok done`, `nohup ${W} --check x --ok done > /tmp/l 2>&1`, `${W} --check x 2>&1 | tail -5`])
    assert.equal(watchRuns(t, os.tmpdir()).length, 1, t);
  const s = `wg-quoted-${process.pid}-${Date.now()}`;
  const run = (input) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: s, cwd: os.tmpdir(), tool_input: input }) });
  assert.equal(run({ command: `node t.cjs "set -o pipefail; ${W} --check y --ok done"` }).status, 0, 'text in quotes runs nothing');
  assert.equal(run({ command: `${W} --check y --ok done --wait running` }).status, 2, 'the loop in the foreground is still held');
  const poll = run({ command: `until ${W} --once --check x --ok done; do sleep 30; done` });
  assert.equal(poll.status, 2, 'a poll loop around watch.sh --once is reminded');
  assert.match(poll.stderr, /poll has no deadline/);
});

test('watch-guard: a Monitor (Bash-matcher input with timeout_ms) runs in the background with a deadline; the same loop in Bash is still reminded', () => {
  const s = `wg-monitor-${process.pid}-${Date.now()}`;
  const run = (input) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: s, cwd: os.tmpdir(), tool_input: input }) });
  const loop = 'f=run.log; until [ -f "$f" ]; do sleep 2; done; tail -n +1 -f "$f" | grep -E --line-buffered "exit|DONE|rror"';
  assert.equal(run({ command: loop, description: 'run log', timeout_ms: 1800000 }).status, 0, 'Monitor: a wait-then-tail passes');
  assert.equal(run({ command: 'while true; do gh api repos/o/r/pulls/1/comments; sleep 30; done', description: 'pr', timeout_ms: 600000 }).status, 0,
    'Monitor: a remote poll is its event stream');
  const watcher = '~/.claude/scripts/watch.sh --checkpoint 3000 --check "gh pr checks 1" --ok done';
  const fits = watcher.replace('3000', '1200');
  assert.equal(run({ command: fits, description: 'pr', timeout_ms: 1800000 }).status, 0, 'Monitor: its timeout_ms is the limit');
  const short = run({ command: fits + ' --wait running', description: 'pr', timeout_ms: 600000 });
  assert.equal(short.status, 2);
  assert.match(short.stderr, /timeout_ms: 1500000/, 'Monitor advice names timeout_ms');
  assert.match(run({ command: watcher, description: 'pr', timeout_ms: 3600000 }).stderr, /A Monitor stops by 1800000 ms/, 'past the Monitor cap');
  const fg = run({ command: loop });
  assert.equal(fg.status, 2, 'Bash: the same loop in the foreground is reminded');
  assert.match(fg.stderr, /poll has no deadline/);
});

test('Claude unasked: a Claude subagent or worker is reminded once unless the user asked for one or the work is the harness', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-unasked-'));
  const t = path.join(tmp, 't.jsonl');
  const say = (text) => fs.appendFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n');
  const agent = (s, input, cwd = tmp) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'agent-background-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Agent', session_id: s, cwd, transcript_path: t, tool_input: input }) });
  const worker = (s, command, cwd = tmp) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'dispatch-split-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: s, cwd, transcript_path: t, tool_input: { command } }) });
  try {
    say('review MR !773 giúp tôi nhé, theo CLAUDE.md và ~/.claude/rules');
    const s1 = `cu-${process.pid}-${Date.now()}`;
    const opus = { subagent_type: 'general-purpose', model: 'opus', description: 'review', prompt: 'review !773' };
    const first = agent(s1, opus);
    assert.equal(first.status, 2);
    assert.match(first.stderr, /only when the user asked/);
    assert.equal(agent(s1, opus).status, 0, 'said once');
    assert.equal(agent(s1, { subagent_type: 'ntv-scout', description: 'rà', prompt: 'x' }).status, 0, 'ntv-scout stays');
    assert.equal(agent(s1, { subagent_type: 'web-fetch', description: 'f', prompt: 'x' }).status, 0, 'a tool stand-in');
    assert.equal(agent(`${s1}-h`, opus, '/Users/x/Workspace/Projects/agent-harness-wt-k').status, 0, 'the harness itself');
    const start = 'orca orchestration worker-start --agent claude --model opus --spec "Lệnh test của repo: x\nDocs của repo phải đọc: x\nMâu thuẫn: x\norca orchestration check --peek"';
    const w = worker(`${s1}-w`, start);
    assert.equal(w.status, 2);
    assert.match(w.stderr, /only when the user asked/);
    assert.notEqual(worker(`${s1}-g`, start.replace('--agent claude --model opus', '--agent antigravity --model gemini-4-neon --effort high')).stderr.match(/only when the user asked/), true);
    say('giao việc phản biện này cho Opus.');
    assert.equal(agent(`${s1}-2`, opus).status, 0, 'the user asked for one');
    assert.doesNotMatch(worker(`${s1}-w2`, start).stderr, /only when the user asked/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('Claude unasked: a call from another cwd passes when its text targets agent-harness, and still reminds on other repos', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-unasked-call-'));
  const t = path.join(tmp, 't.jsonl');
  const umbrella = '/Users/x/Workspace/Org/Umbrella';
  const winUmbrella = 'C:\\Users\\x\\org\\umbrella-workspace';
  fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: 'review PR này giúp tôi' } }) + '\n');
  const agent = (s, input, cwd = umbrella) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'agent-background-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Agent', session_id: s, cwd, transcript_path: t, tool_input: input }) });
  const worker = (s, command, cwd = umbrella) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'dispatch-split-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: s, cwd, transcript_path: t, tool_input: { command } }) });
  const base = { subagent_type: 'general-purpose', model: 'opus', description: 'review' };
  const s = `cuc-${process.pid}-${Date.now()}`;
  const specFields = 'Lệnh test của repo: x\nDocs của repo phải đọc: x\nMâu thuẫn: x\norca orchestration check --peek';
  try {
    assert.equal(agent(`${s}-wt`, { ...base, prompt: 'Review /Users/x/Workspace/Projects/agent-harness-worktrees/fix-a' }).status, 0,
      'worktree path in prompt');
    assert.equal(agent(`${s}-url`, { ...base, prompt: 'Review https://github.com/vietnt02/agent-harness/pull/12' }).status, 0,
      'GitHub repo URL in prompt');
    assert.equal(agent(`${s}-slug`, { ...base, prompt: 'review vietnt02/agent-harness#136' }).status, 0,
      'owner/repo shorthand in prompt');
    assert.equal(agent(`${s}-win`, { ...base, prompt: 'Check C:\\Users\\v\\agent-harness\\core\\hooks' }, winUmbrella).status, 0,
      'Windows path in prompt from Windows umbrella cwd');
    assert.equal(agent(`${s}-desc`, { ...base, description: 'review /Users/x/agent-harness', prompt: 'check diff' }).status, 0,
      'harness path in description');

    const otherRepo = agent(`${s}-other`, { ...base, prompt: 'Review https://github.com/acme/other-repo and repos/team/service-a' });
    assert.equal(otherRepo.status, 2, 'other repo still reminds');
    assert.match(otherRepo.stderr, /only when the user asked/);

    for (const [tag, prompt] of [
      ['midword', 'check my-agent-harnessx'],
      ['suffix', 'check /tmp/agent-harnessx/a'],
      ['docfile', 'read docs/agent-harness.md'],
    ]) {
      const res = agent(`${s}-${tag}`, { ...base, prompt });
      assert.equal(res.status, 2, `${tag} must not count as harness`);
      assert.match(res.stderr, /only when the user asked/);
    }

    const wtStart = `orca orchestration worker-start --agent claude --model opus --worktree path:/x/agent-harness-worktrees/w --spec "${specFields}"`;
    assert.equal(worker(`${s}-wwt`, wtStart).status, 0, 'worker-start with harness worktree path');

    const harnessSpec = path.join(tmp, 'harness-spec.md');
    fs.writeFileSync(harnessSpec, `Review https://github.com/vietnt02/agent-harness/pull/12\n${specFields}\n`);
    assert.equal(worker(`${s}-wspec-h`, `orca orchestration worker-start --agent claude --model opus --spec-file "${harnessSpec}"`).status, 0,
      'worker-start with --spec-file mentioning harness URL');

    const otherSpec = path.join(tmp, 'other-spec.md');
    fs.writeFileSync(otherSpec, `Review https://github.com/acme/other-repo\n${specFields}\n`);
    const wOther = worker(`${s}-wspec-o`, `orca orchestration worker-start --agent claude --model opus --spec-file "${otherSpec}"`);
    assert.equal(wOther.status, 2, 'worker-start with --spec-file for another repo still reminds');
    assert.match(wOther.stderr, /only when the user asked/);

    const wMissing = worker(`${s}-wspec-m`, `orca orchestration worker-start --agent claude --model opus --spec-file "${path.join(tmp, 'missing.md')}"`);
    assert.equal(wMissing.status, 2, 'unreadable --spec-file fails open and still reminds when command has no harness target');
    assert.match(wMissing.stderr, /only when the user asked/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('watch-guard: a Monitor reaches the hook as a Bash call (command and description only): the reminder tells it to run again, and the rerun passes', () => {
  const s = `wg-mon-${process.pid}-${Date.now()}`;
  const run = (command) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: s, cwd: os.tmpdir(), tool_use_id: 'toolu_x', tool_input: { command, description: 'd' } }) });
  const loop = 'until [ -f run.log ]; do sleep 2; done; tail -f run.log | grep --line-buffered DONE';
  const first = run(loop);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /^watch-guard: a Monitor call .* Otherwise: a foreground `while\/until/);
  assert.equal(run(loop).status, 0, 'run again unchanged, it passes');
  const remote = 'for f in $(ls); do ssh host cat $f; done';
  assert.match(run(remote).stderr, /^watch-guard: a Monitor call .* remote calls one after another/, 'the remote-loop reminder too');
  assert.equal(run(remote).status, 0);
  const W = '~/.claude/scripts/watch.sh --check "gh pr checks 1" --ok done --wait running';
  const fgWatch = run(W);
  assert.equal(fgWatch.status, 2);
  assert.match(fgWatch.stderr, /^watch-guard: a Monitor call .* never in the foreground/, 'a Monitor running watch.sh');
  assert.equal(run(W).status, 0, 'and its rerun passes, no longer a hard block');
  const bgRun = spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: `${s}-bg`, cwd: os.tmpdir(), tool_input: { command: loop, run_in_background: true } }) });
  assert.equal(bgRun.status, 2, 'the background reminder still fires');
  assert.doesNotMatch(bgRun.stderr, /Monitor call/, 'a background reminder has no Monitor note');
  const sure = { command: W, description: 'd', timeout: 600000 };
  const bash = () => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: `${s}-t`, cwd: os.tmpdir(), tool_input: sure }) });
  assert.equal(bash().status, 2, 'a call with timeout is surely Bash: a hard block');
  assert.equal(bash().status, 2, 'its rerun is still blocked');
});

test('watch-guard: no timeout advice when the call already has the longest timeout', () => {
  const s = `wg-max-${process.pid}-${Date.now()}`;
  const run = (input) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], { encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', session_id: s, cwd: os.tmpdir(), tool_input: input }) });
  const w = '~/.claude/scripts/watch.sh --check "x" --ok done --wait running --checkpoint 7200';
  assert.equal(run({ command: w, run_in_background: true, timeout: 7200000 }).status, 0);
});

test('watch-guard via agy bridge: short WaitMsBeforeAsync runs watch.sh in background; large/omitted still blocks foreground loop', () => {
  const bridge = path.resolve(__dirname, '..', 'agy', 'claude-hook-bridge.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-agy-'));
  const loopCmd = '~/.claude/scripts/watch.sh --check "echo done" --ok done --wait running --deadline 5m --every 30';
  const onceCmd = '~/.claude/scripts/watch.sh --once --check "echo done" --ok done --wait running';
  const call = (cid, args) => {
    const r = spawnSync(process.execPath, [bridge, 'PreToolUse'], {
      input: JSON.stringify({
        conversationId: cid,
        cwd: tmp,
        toolCall: { id: 'toolu_1', name: 'run_command', args },
      }),
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, BRIDGE_FIXTURE: '1' },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout || '{}');
  };
  try {
    // Background via WaitMsBeforeAsync: 500 (with NotificationTimeoutSeconds, no IsDaemon) passes.
    assert.equal(call('agy-bg-500', { CommandLine: loopCmd, WaitMsBeforeAsync: 500, NotificationTimeoutSeconds: 360 }).decision, undefined);
    // snake_case wait_ms_before_async: 500 and WaitMsBeforeAsync: 1000 also count as background.
    assert.equal(call('agy-bg-snake', { CommandLine: loopCmd, wait_ms_before_async: 500 }).decision, undefined);
    assert.equal(call('agy-bg-1000', { CommandLine: loopCmd, WaitMsBeforeAsync: 1000 }).decision, undefined);
    // IsDaemon: true keeps working even with a larger WaitMsBeforeAsync.
    assert.equal(call('agy-bg-daemon', { CommandLine: loopCmd, IsDaemon: true, WaitMsBeforeAsync: 5000 }).decision, undefined);
    // Foreground (large WaitMsBeforeAsync, even with NotificationTimeoutSeconds) hard-blocks the loop and rerun.
    const fgLarge = call('agy-fg-5000', { CommandLine: loopCmd, WaitMsBeforeAsync: 5000, NotificationTimeoutSeconds: 360 });
    assert.equal(fgLarge.decision, 'deny');
    assert.match(fgLarge.reason, /WaitMsBeforeAsync: 500 \(background\)/);
    assert.equal(call('agy-fg-5000', { CommandLine: loopCmd, WaitMsBeforeAsync: 5000 }).decision, 'deny', 'rerun stays blocked');
    // Omitted, null, empty, false or negative WaitMsBeforeAsync stays foreground (never coerced to 0).
    for (const [k, badArgs] of [
      ['omitted', { CommandLine: loopCmd }],
      ['null', { CommandLine: loopCmd, WaitMsBeforeAsync: null }],
      ['empty', { CommandLine: loopCmd, WaitMsBeforeAsync: '' }],
      ['false', { CommandLine: loopCmd, WaitMsBeforeAsync: false }],
      ['neg', { CommandLine: loopCmd, WaitMsBeforeAsync: -1 }],
    ]) {
      assert.equal(call(`agy-fg-${k}`, badArgs).decision, 'deny', `${k} must stay foreground`);
    }
    // Foreground --once still passes with large WaitMsBeforeAsync.
    assert.equal(call('agy-fg-once', { CommandLine: onceCmd, WaitMsBeforeAsync: 5000 }).decision, undefined);
    // Background manual poll loop with WaitMsBeforeAsync: 500 still gets the watch.sh reminder once.
    const manualLoop = call('agy-bg-poll', { CommandLine: 'while true; do gh pr checks 1; sleep 30; done', WaitMsBeforeAsync: 500 });
    assert.equal(manualLoop.decision, 'deny');
    assert.match(manualLoop.reason, /background loops go through ~\/\.claude\/scripts\/watch\.sh/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('push-after-pr-guard: a remote through an SSH alias of github.com is GitHub; one of gitlab.com is not', () => {
  const { isGitHub, sshHostname } = pushAfterPrGuard;
  const hosts = { 'github-work': 'github.com', 'gitlab-work': 'gitlab.com' };
  const resolve = (h) => hosts[h] || h;
  for (const url of ['git@github-work:o/r.git', 'ssh://git@github-work/o/r.git', 'git@github.com:o/r.git', 'https://github.com/o/r.git']) {
    assert.equal(isGitHub(url, resolve), true, url);
  }
  for (const url of ['git@gitlab-work:g/r.git', 'git@gitlab.com:g/r.git', 'https://gitlab.com/g/r.git', 'https://github-work.example/o/r.git']) {
    assert.equal(isGitHub(url, resolve), false, url);
  }
  // `ssh -G` reads the alias from a config file, with no connection.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'papg-ssh-'));
  try {
    const cfg = path.join(dir, 'config');
    fs.writeFileSync(cfg, 'Host github-work\n  HostName github.com\nHost gitlab-work\n  HostName gitlab.com\n');
    let ssh = true;
    try { execFileSync('ssh', ['-V'], { stdio: 'ignore' }); } catch (_) { ssh = false; }
    if (ssh) {
      assert.equal(sshHostname('github-work', cfg), 'github.com');
      assert.equal(sshHostname('gitlab-work', cfg), 'gitlab.com');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('push-after-pr-guard: a bare push goes to the branch push remote, then remote.pushDefault, then its remote', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'papg-remote-'));
  const git = (...a) => execFileSync('git', ['-C', tmp, ...a], { encoding: 'utf8' });
  // The remote it picks is the one whose URL it reads: a remote that does not exist names itself in the error.
  // The hook's 12 s deadline starts when its module loads (one hook call = one process): load a fresh copy.
  const modPath = require.resolve('../core/hooks/push-after-pr-guard.cjs');
  const fresh = () => { delete require.cache[modPath]; return require(modPath); };
  const picked = () => { try { fresh().reviewsFor(tmp, null, 'feat', { glab: () => [], gh: () => [] }); return 'ok'; } catch (e) { return String(e.message); } };
  try {
    execFileSync('git', ['init', '-q', tmp]);
    git('config', 'branch.feat.remote', 'by-branch');
    assert.match(picked(), /by-branch/);
    git('config', 'remote.pushDefault', 'by-default');
    assert.match(picked(), /by-default/);
    git('config', 'branch.feat.pushRemote', 'by-push-remote');
    assert.match(picked(), /by-push-remote/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('main-checkout-guard: removing a detached worktree is flagged only when no ref holds its commits', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-rm-'));
  const git = (...a) => execFileSync('git', ['-C', tmp, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  try {
    execFileSync('git', ['init', '-q', tmp]);
    git('commit', '-qm', 'x', '--allow-empty');
    const lone = path.join(tmp, 'lone');
    const atMain = path.join(tmp, 'at-main');
    const onBranch = path.join(tmp, 'on-branch');
    git('worktree', 'add', '-q', '--detach', lone);
    execFileSync('git', ['-C', lone, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'only here', '--allow-empty']);
    git('worktree', 'add', '-q', '--detach', atMain);
    git('worktree', 'add', '-q', '-b', 'side', onBranch);
    const writes = (c) => mainCheckoutGuard.writesMainCheckout(c, tmp);
    const P = (p) => p.split(path.sep).join('/');
    assert.equal(writes(`git worktree remove "${P(lone)}"`), true, 'its commit goes with it');
    assert.equal(writes('git worktree remove lone'), true, 'a path relative to the checkout');
    assert.equal(writes(`git worktree remove "${P(atMain)}"`), false, 'a branch holds its commit');
    assert.equal(writes(`git worktree remove "${P(onBranch)}"`), false, 'on a branch');
    assert.equal(writes(`git -C "${P(onBranch)}" worktree remove "${P(lone)}"`), false, 'run from a linked worktree');
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-ws-'));
    try {
      const away = path.join(ws, 'away');
      git('worktree', 'add', '-q', '--detach', away);
      execFileSync('git', ['-C', away, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'only here', '--allow-empty']);
      assert.equal(writes('git worktree remove away'), true, 'a worktree outside the checkout, named by its ending');
      assert.equal(writes(`git worktree remove ${path.basename(ws)}/away/`), true, 'a longer ending');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
    // `git pull <remote> <branch>` of the branch's own upstream is upkeep; another branch is a merge.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'mcg-bare-'));
    try {
      execFileSync('git', ['init', '-q', '--bare', bare]);
      const head = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
      git('remote', 'add', 'origin', bare);
      git('push', '-q', '-u', 'origin', head);
      assert.equal(writes(`git pull origin ${head}`), false, 'its own upstream');
      assert.equal(writes(`git pull --rebase origin ${head}`), false, 'its own upstream, rebased');
      assert.equal(writes('git pull origin other'), true, 'another branch');
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('session-servers-guard: a listener newer than a running background Bash call of this session waits', () => {
  const { oldestBashTask } = require('../core/hooks/session-servers-guard.cjs');
  const snap = '/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval';
  const rows = [
    { pid: '1', ppid: '0', start: 0, args: '/sbin/launchd' },
    { pid: '10', ppid: '1', start: 100, args: '/Users/u/.local/bin/claude --output-format stream-json' },
    { pid: '20', ppid: '10', start: 900, args: '/bin/sh -c node /Users/u/.claude/hooks/session-servers-guard.cjs' },
    { pid: '21', ppid: '20', start: 900, args: 'node /Users/u/.claude/hooks/session-servers-guard.cjs' },
    { pid: '30', ppid: '10', start: 110, args: 'node /Users/u/.ccs/mcp/server.cjs' },
  ];
  assert.equal(oldestBashTask(rows, '21'), null, 'no background call: every listener is checked');
  const tasks = [
    { pid: '40', ppid: '10', start: 500, args: `${snap} 'node scripts/acceptance.mjs warm'` },
    { pid: '41', ppid: '40', start: 500, args: 'node scripts/acceptance.mjs warm' },
    { pid: '42', ppid: '10', start: 300, args: `${snap} 'gh run watch 1'` },
  ];
  assert.equal(oldestBashTask([...rows, ...tasks], '21'), 300, 'oldest running call: listeners started since then wait');
  const otherSession = [{ pid: '60', ppid: '1', start: 50, args: '/Users/u/.local/bin/claude' }, { pid: '61', ppid: '60', start: 60, args: `${snap} 'sleep 9'` }];
  assert.equal(oldestBashTask([...rows, ...otherSession], '21'), null, "another session's call does not count");
  // The hook run from inside a Bash call: its own shell is not a background call.
  const inside = [...rows.slice(0, 2), { pid: '70', ppid: '10', start: 800, args: `${snap} 'node hook.cjs'` }, { pid: '71', ppid: '70', start: 800, args: 'node hook.cjs' }];
  assert.equal(oldestBashTask(inside, '71'), null, 'own chain ignored');
});

test('tier-c-guard: wrangler --local writes local state only, so it may follow another step (kaizen fixture)', () => {
  assert.ok(tierCGuard.chainedProdWrite('npm run build && npx wrangler kv key delete k --env=production'));
  assert.ok(tierCGuard.chainedProdWrite('npm run build && npx wrangler kv key delete k --env=production --remote'));
  assert.equal(tierCGuard.chainedProdWrite('npm run build && npx wrangler kv key delete k --env=production --local --persist-to=.wrangler/state'), null);
  assert.equal(tierCGuard.chainedProdWrite('ls && npx wrangler d1 execute DB --persist-to .wrangler/state --command "select 1"'), null);
  // A dry run or a help page writes nothing.
  for (const c of [
    "a && cf --profile p dns records edit X --zone z --body '{\"ttl\":60}' --dry-run",
    'cf cli search "create kv" | head -4; cf kv namespaces create --help 2>&1 | grep -A6 "^Options"',
    'npm ci; npm test; npx wrangler deploy --dry-run --outdir /tmp/x',
    'ls && gh pr merge --help',
  ]) assert.equal(tierCGuard.chainedProdWrite(c), null, c);
  for (const c of [
    "a && cf --profile p dns records edit X --zone z --body '{\"ttl\":60}'",
    'npm ci; npx wrangler deploy',
  ]) assert.ok(tierCGuard.chainedProdWrite(c), c);
});

test('tier-c-guard: a docker write over ssh is a production write; a subagent and a worker never make one (kaizen fixtures)', () => {
  const hit = (c) => tierCGuard.remoteDockerWrite(c, os.tmpdir());
  for (const c of [
    "ssh vps_n8n 'docker run --rm -v x:/d alpine cat /d/acme.json'",
    'ssh vps_airflow docker pull alpine',
    "ssh -o ConnectTimeout=10 vps 'cd /srv/n8n && docker compose restart n8n'",
    "ssh vps 'sudo docker rmi alpine:latest'",
    "ssh vps \"bash -c 'docker -H unix:///run/d.sock container stop n8n'\"",
    "S=/tmp/k; cat > $S/r.sh <<'EOF'\ndocker compose -f /srv/x.yml up -d\nEOF\nssh vps 'bash -s' < $S/r.sh",
    "ssh vps bash -s <<'EOF'\ndocker restart n8n\nEOF",
    // Review round: a quoted path, tee, a mktemp file, a local script that ssh-es, removals and prunes.
    "cat > \"/tmp/k/q.sh\" <<'EOF'\ndocker restart x\nEOF\nssh vps 'bash -s' < \"/tmp/k/q.sh\"",
    "tee /tmp/k/y.sh >/dev/null <<'EOF'\ndocker restart x\nEOF\nssh vps bash -s < /tmp/k/y.sh",
    "T=$(mktemp); cat > $T <<'EOF'\ndocker restart x\nEOF\nssh vps bash -s < $T",
    "cat > /tmp/k/l.sh <<'EOF'\nssh vps docker restart x\nEOF\nbash /tmp/k/l.sh",
    'ssh vps docker volume rm n8n_data',
    'ssh vps docker system prune -af',
    'ssh vps docker image prune -a -f',
  ]) assert.ok(hit(c), c);
  const piped = fs.mkdtempSync(path.join(os.tmpdir(), 'tierc-pipe-'));
  try {
    fs.writeFileSync(path.join(piped, 'x.sh'), 'docker restart n8n\n');
    // Quoted as typed in bash: an unquoted Windows path loses its backslashes to the shell.
    assert.ok(hit(`cat '${path.join(piped, 'x.sh')}' | ssh vps bash -s`), 'a script piped into ssh');
    assert.equal(hit(`cat '${path.join(piped, 'x.sh')}' | wc -l; ssh vps uptime`), null, 'a cat piped elsewhere');
  } finally { fs.rmSync(piped, { recursive: true, force: true }); }
  assert.match(tierCGuard.readHint('docker run'), /docker exec/);
  assert.equal(tierCGuard.readHint('docker restart'), '', 'the read hint only where a container was started to read');
  for (const c of [
    'ssh vps docker volume ls',
    'ssh vps docker system df',
    "ssh vps_n8n 'docker ps --format {{.Names}}'",
    "ssh vps_n8n 'docker exec n8n_new_setup-postgres-1 psql -c \"select 1\"'",
    "ssh vps 'docker inspect x --format {{.State.Status}}'",
    'docker run --rm alpine true',
    "cat > /tmp/notes.md <<'EOF'\nssh vps docker pull alpine\nEOF",
  ]) assert.equal(hit(c), null, c);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tierc-remote-'));
  const t = path.join(tmp, 't.jsonl');
  const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
  const command = "ssh vps_n8n 'docker run --rm -v traefik:/d alpine cat /d/acme.json'";
  const run = (lines, extra = {}, home) => {
    fs.writeFileSync(t, lines.join('\n') + '\n');
    return spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], {
      encoding: 'utf8',
      env: home ? { ...process.env, HOME: home, USERPROFILE: home } : process.env,
      input: JSON.stringify({ tool_name: 'Bash', session_id: 'tierc-remote', cwd: tmp, transcript_path: t, tool_input: { command }, ...extra }),
    });
  };
  try {
    const sub = run([user('đọc cấu hình vps_n8n')], { agent_id: 'a1' });
    assert.equal(sub.status, 2, 'a subagent only reads');
    assert.match(sub.stderr, /subagent/);
    assert.match(sub.stderr, /docker exec/);
    const worker = run([user('You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nTask: đọc cấu hình')]);
    assert.equal(worker.status, 2, 'a worker never writes production');
    assert.match(worker.stderr, /worker/);
    const wrapped = run([user('Please carry out this task from my Orca coordinator.\n\n<pasted_content id="d4a5">\n' +
      'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nTask: đọc cấu hình\n</pasted_content>')]);
    assert.equal(wrapped.status, 2, 'the preamble inside a pasted block (Claude workers) is still a worker');
    const brief = run([user('You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by ' +
      'running `orca orchestration brief --dispatch ctx_9cd36a147272`, then follow it.')]);
    assert.equal(brief.status, 2, 'a worker Orca starts with a brief line never writes production');
    assert.match(brief.stderr, /worker/);
    assert.equal(run([user('làm đi')]).status, 0, 'the main session after an instruction goes on');
    assert.equal(run([user('xoá image chưa?')]).status, 2, 'after a question it is asked');
    const home = path.join(tmp, 'home');
    const plans = path.join(home, '.claude', 'plans', tmp.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(plans, { recursive: true });
    fs.writeFileSync(path.join(plans, 'p.html'), htmlPlan('---\nstatus: approved\nsession: tierc-remote\n---\n'));
    assert.equal(run([user('xoá image chưa?')], {}, home).status, 0, 'an approved plan of this session covers it');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-file-guard: a command printing a container config or process command lines is held once (kaizen fixtures)', () => {
  const { inspectionLeak } = require('../core/hooks/secret-file-guard.cjs');
  for (const c of [
    "docker inspect x --format '{{json .Config.Cmd}}'",
    'docker inspect x',
    "S=/tmp/k; cat > $S/n8.sh <<'EOF'\necho \"## redis\"; docker inspect n8n_new_setup-redis-1 --format '{{.Config.Image}} {{json .Config.Cmd}}' </dev/null | mask\nEOF\nssh -o ConnectTimeout=10 vps_n8n 'bash -s' < $S/n8.sh 2>&1 | head -120",
    "ssh vps 'docker container inspect r'",
    'ps -eo pid,args',
    'cat /proc/1/cmdline',
    "tr '\\0' ' ' < /proc/42/environ",
    "docker inspect x --format '{{json .Config}}'",
    "docker inspect -f '{{.}}' x",
    "docker inspect -f '{{range .Config.Env}}{{.}} {{end}}' x",
    "docker image inspect -f '{{range .ContainerConfig.Env}}{{.}} {{end}}' x",
    "docker inspect -f '{{range .RepoTags}}{{.}}{{end}} {{json .}}' x",
    "docker inspect x | jq '.[0].Config.Cmd'",
  ]) assert.ok(inspectionLeak(c, os.tmpdir()), c);
  for (const c of [
    "docker inspect -f '{{json .Config.Labels}}' traefik",
    "docker image inspect -f '{{range .RepoTags}}{{.}} {{end}}' \"$id\"",
    "ssh vps 'bash -s' <<'EOF'\ntags=$(docker image inspect -f '{{range .RepoTags}}{{.}} {{end}}' \"$id\")\nEOF",
    "docker inspect -f '{{range .Mounts}}{{json .}}{{end}}' x",
    // The three forms the note itself names: flag names, env keys, a hash.
    "docker inspect r --format '{{json .Config.Cmd}}' | jq -c 'map(if startswith(\"-\") then . else \"<val>\" end)'",
    "docker inspect r --format '{{range .Config.Env}}{{println (index (split . \"=\") 0)}}{{end}}'",
    'docker inspect r | sha256sum | cut -c1-12',
    'ps -eo pid,args | wc -l',
    "docker inspect x --format '{{.State.Status}}'",
    "docker ps --format '{{.Names}}'",
    'ps -o pid= -p 1',
    'ps aux',
    "cat > /tmp/notes.md <<'EOF'\ndocker inspect x\nEOF",
  ]) assert.equal(inspectionLeak(c, os.tmpdir()), null, c);
  const session = `sfg-inspect-${process.pid}-${Date.now()}`;
  const run = () => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'secret-file-guard.cjs')], {
    encoding: 'utf8', input: JSON.stringify({ tool_name: 'Bash', session_id: session, cwd: os.tmpdir(), tool_input: { command: 'docker inspect n8n-redis' } }),
  });
  const first = run();
  assert.equal(first.status, 2);
  assert.match(first.stderr, /names only/);
  assert.equal(run().status, 0, 'said once: the same command run again passes');
});

test('lark-chat-secret-guard: a chat or mail read printed straight to the conversation is caught; to a file or through redact-secrets it passes', () => {
  const { exposedRead } = require('../core/hooks/lark-chat-secret-guard.cjs');
  for (const c of [
    'lark-cli --profile p im +chat-messages-list --chat-id oc_1 --concise',
    'lark-cli im +threads-messages-list --thread t | sed -n 1,50p',
    'lark-cli --profile p im +messages-mget --ids a,b | cut -c1-300',
    'lark-cli mail +message --message-id abc',
    'lark-cli mail +messages --message-ids a,b',
    'lark-cli mail +thread --thread-id t',
    'lark-cli mail +triage --query x',
    'lark-cli mail user_mailbox.messages get --params x',
    'lark-cli im messages list --params x',
    'lark-cli im +chat-messages-list --chat-id oc_1 2>&1',
    'lark-cli im +chat-messages-list --chat-id oc_1 2>&1 | head -50',
    'lark-cli im +messages-search --query token 2>/dev/null | jq .',
    'lark-cli im +messages-search --query token >&2',
  ]) assert.ok(exposedRead(c), c);
  for (const c of [
    'lark-cli --profile p im +chat-messages-list --chat-id oc_1 > /tmp/s/msgs.json',
    'lark-cli im +chat-messages-list --chat-id oc_1 2>&1 > /tmp/s/m.json',
    'lark-cli im +chat-messages-list --chat-id oc_1 | node ~/.claude/scripts/redact-secrets.cjs | head',
    'lark-cli im +messages-send --chat-id oc_1 --text hi',
    'lark-cli mail +rule-list',
    'lark-cli im +chat-messages-list --help',
    'lark-cli im +chat-messages-list --chat-id oc_1 | jq .data > /tmp/x.json',
    'lark-cli im +chat-messages-list --chat-id oc_1 &> /tmp/x.json',
    'lark-cli base +record-list --table t',
    "echo 'lark-cli im +chat-messages-list' > /tmp/spec.md",
  ]) assert.equal(exposedRead(c), null, c);
});

test('redact-secrets: credential values become [redacted], their labels and ordinary text stay', () => {
  const { redact } = require('../core/scripts/redact-secrets.cjs');
  const gh = 'github_pat_' + 'A1b2'.repeat(8);
  const dump = `{"text":"token đây ${gh} nhé"}\nPBI_TOKEN=${'x9'.repeat(12)}\nMật khẩu tạm: Abc@12345\npassword là hunter2\nHọp lúc 9h nhé`;
  const out = redact(dump);
  assert.ok(!out.includes(gh), 'GitHub token');
  assert.ok(!out.includes('x9x9'), 'KEY= value');
  assert.ok(!out.includes('Abc@12345') && !out.includes('hunter2'), 'passwords');
  assert.match(out, /PBI_TOKEN=\[redacted\]/);
  assert.match(out, /Mật khẩu tạm: \[redacted\]/);
  assert.ok(out.includes('Họp lúc 9h nhé'), 'ordinary text');
  assert.equal(redact(out), out, 'idempotent');
  const json = redact('{"password":"hunter2","content":"DB_PASSWORD=\\"Abc123!\\" api_key=zz12 postgres://u:S3cret@h Bearer abcdefghijklmnop"}');
  for (const v of ['hunter2', 'Abc123!', 'zz12', 'S3cret', 'abcdefghijklmnop']) assert.ok(!json.includes(v), v);
  for (const t of ['Mật khẩu là gì vậy?', 'MONKEY: banana', 'primary key: user_id', 'Pass: 3/4 tests', 'mk: sẽ gửi sau', '"secret": null']) assert.equal(redact(t), t, t);
  const nested = redact('{"content":"{\\"text\\":\\"DB_PASSWORD=\\\\\\"Abc123!\\\\\\" appSecret=Zx81kLmQ accessToken: abc123def\\"}"}');
  for (const v of ['Abc123!', 'Zx81kLmQ', 'abc123def']) assert.ok(!nested.includes(v), v);
});

test('bridge fixtures: a Windows path goes into a payload template as a value, never as JSON text', () => {
  const { fillVars } = require('../agy/bridge-fixtures/fill-vars.cjs');
  const vars = { '{ACP}': 'C:\\Users\\me\\AppData\\Roaming\\orca\\antigravity-chat', '{CID}': 'c1' };
  const tpl = { transcriptPath: '{ACP}\\brain\\{CID}\\t.jsonl', list: ['{CID}', 3], nested: { '{CID}': null } };
  assert.deepEqual(fillVars(tpl, vars), {
    transcriptPath: 'C:\\Users\\me\\AppData\\Roaming\\orca\\antigravity-chat\\brain\\c1\\t.jsonl', list: ['c1', 3], nested: { c1: null },
  });
});

test('user-intent isApproval: approval read clause by clause; a stop, a negated work verb or a reported mistake cancels it', () => {
  const { isApproval } = require('../core/hooks/lib/user-intent.cjs');
  for (const t of ['ok merge đi', 'chạy', 'ok chạy', 'Chạy.', '1 2 3', 'ok xử luôn', 'tôi chờ được, cứ làm đi', 'đồng ý checklist mới, cập nhật plan rồi chạy',
    'ok ,tiếp tục nhé, giữ đúng scope tránh tự quyết thêm nhiều điểm mà tôi không nắm được nhé',
    'https://gitlab.com/team/x/-/merge_requests/1 merge & deploy giúp tôi nhé']) assert.equal(isApproval(t), true, t);
  for (const t of ['chạy nhầm repo rồi, đừng merge', 'chạy nhầm repo rồi', 'chạy sai rồi, dừng lại', 'ok nhưng đừng merge', 'chạy job hôm qua bị lỗi',
    'chưa làm gì cả, cứ tổng hợp lại đã', 'đã đồng ý hay không đâu???????', 'cho tôi câu lệnh để tôi chạy, đừng để placeholder như thế',
    'chưa rõ thì phải hỏi tôi confirm, chưa gì đã merge rồi']) assert.equal(isApproval(t), false, t);
  // "chạy" alone approves only as the first clause; a report ending in it does not.
  for (const t of ['job đỏ, tôi sửa tay rồi chạy', 'hôm qua tôi tải về rồi chạy', 'tôi đã build và chạy']) assert.equal(isApproval(t), false, t);
  // A stop or drop word, a negation two words from the verb, or a failure reported cancels an "ok".
  for (const t of ['ok dừng lại', 'ok huỷ đi', 'ok khoan đã', 'ok để sau', 'ok thôi khỏi merge', 'ok bỏ đi, tôi cũng chưa thấy nó cần thiết',
    'ok nhưng đừng tự ý merge', 'ok, không cần phải merge', 'merge bị conflict rồi', 'triển khai bị lỗi rồi']) assert.equal(isApproval(t), false, t);
  for (const t of ['oke làm đi', 'ok sửa sai đi', 'readonly không cần hỏi, chạy đi', 'A, làm đi, đừng có dừng lại đợi tôi',
    'merge đi, rồi chạy merged, tôi sẽ gửi lỗi nếu có']) assert.equal(isApproval(t), true, t);
  // A question with no "?" and a negated fix stay no approval.
  for (const t of ['thế chốt cái nào đây', 'ok, đừng sửa prod']) assert.equal(isApproval(t), false, t);
});

test('tier-c-guard: right after an interrupt, a correction that names an approval word still stops a tier-C step', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tierc-int-'));
  const t = path.join(tmp, 't.jsonl');
  const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
  const said = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'đang chạy' }] } });
  const run = (prompt) => {
    fs.writeFileSync(t, [user('làm việc X'), said, user('[Request interrupted by user]'), user(prompt)].join('\n') + '\n');
    return spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], { encoding: 'utf8', input: JSON.stringify({
      tool_name: 'Bash', session_id: 'tierc-int', cwd: tmp, transcript_path: t, tool_input: { command: "ssh vps 'airflow dags unpause mdl_x'" } }) });
  };
  try {
    assert.equal(run('chạy nhầm repo rồi, đừng merge').status, 2);
    assert.equal(run('ok unpause đi').status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tier-c-guard: right after an interrupt a tier-C step is asked again, under an approved plan too', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tierc-intplan-'));
  const sid = `tcg-int-${process.pid}-${Date.now()}`;
  const proj = path.join(home, '.claude', 'projects', 'slug');
  fs.mkdirSync(proj, { recursive: true });
  const t = path.join(proj, `${sid}.jsonl`);
  const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
  const said = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'đang chạy' }] } });
  const plans = path.join(home, '.claude', 'plans', 'slug');
  fs.mkdirSync(plans, { recursive: true });
  fs.writeFileSync(path.join(plans, 'p.html'), htmlPlan(`---\nstatus: approved\nsession: ${sid}\n---\n\n## Actions\n1. unpause mdl_x\n`));
  const run = (lines) => {
    fs.writeFileSync(t, lines.join('\n') + '\n');
    return spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], { encoding: 'utf8',
      input: JSON.stringify({ tool_name: 'Bash', session_id: sid, cwd: home, transcript_path: t, tool_input: { command: "ssh vps 'airflow dags unpause mdl_x'" } }),
      env: { ...process.env, HOME: home, USERPROFILE: home } });
  };
  try {
    assert.equal(run([user('chạy'), said]).status, 0, 'the approved plan covers it');
    assert.equal(run([user('chạy'), said, user('[Request interrupted by user]'), user('đổi tên file thôi')]).status, 2, 'after an interrupt it is asked again');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('merge-test-strategy: blocks gh/glab merge once with approved Test strategy, passes on rerun, no-plan, non-merge, or --help', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mts-home-'));
  const work = path.join(home, 'repo');
  const sid = `mts-${process.pid}-${Date.now()}`;
  const slug = work.replace(/[^A-Za-z0-9]/g, '-');
  const plansDir = path.join(home, '.claude', 'plans', slug);
  const hookPath = path.join(HOOKS_DIR, 'merge-test-strategy.cjs');
  const run = (command, sessionId = sid) => spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify({ tool_name: 'Bash', session_id: sessionId, cwd: work, tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  try {
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(plansDir, { recursive: true });
    // No plan yet -> passes.
    assert.equal(run('glab mr merge 1 --yes').status, 0);

    // Approved plan with >15 Test strategy lines.
    const lines = Array.from({ length: 18 }, (_, i) => `- check ${i + 1}`);
    fs.writeFileSync(path.join(plansDir, 'p.html'), htmlPlan(`---\nstatus: approved\nsession: ${sid}\n---\n\n## Goal\ng\n\n## Test strategy\n${lines.join('\n')}\n\n## Done when\nd\n`));

    const first = run('glab mr merge 1 --yes');
    assert.equal(first.status, 2, first.stderr);
    assert.match(first.stderr, /merge-test-strategy: plan đã duyệt của phiên ghi Test strategy \(mẫu 3 phần: Rủi ro và cách chặn\) dưới đây/);
    assert.ok(first.stderr.includes('- check 15'));
    assert.ok(!first.stderr.includes('- check 16'), 'caps section lines at 15');
    assert.match(first.stderr, /Said once for `glab mr merge 1 --yes`/);

    const second = run('glab mr merge 1 --yes');
    assert.equal(second.status, 0, second.stderr);

    // The same merge split out of a longer command (as tier-c-guard asks), or with other reads around it,
    // is the same merge: said once. Another PR is a new reminder.
    const R = 'R=o/r; gh pr view 49 -R $R --json state && gh pr merge 49 -R $R --merge';
    assert.equal(run(R).status, 2);
    assert.equal(run('gh pr merge 49 -R $R --merge').status, 0, 'split out: passes');
    assert.equal(run('gh pr checks 49 -R $R; gh pr merge 49 -R $R --merge && gh pr view 49 -R $R').status, 0, 'other reads around it: passes');
    assert.equal(run('gh pr merge 49 --squash --delete-branch -R $R').status, 0, 'its own flags changed: the same PR, passes');
    assert.equal(run('gh pr merge -m 51 -R $R').status, 2, 'gh -m is --merge, no value: PR 51 is told');
    assert.equal(run('gh pr merge -s -d 51 -R $R').status, 0, 'the same PR 51 with other flags passes');
    assert.equal(run('glab mr merge -m "msg" 7 --yes').status, 2);
    assert.equal(run('glab mr merge 7 -s --squash-message x').status, 0, 'glab -m takes a value: the MR is still 7');
    assert.equal(run('gh pr merge 50 -R $R --merge').status, 2, 'another PR: told');

    const ghToken = run('GH_TOKEN=$(gh auth token --user x) gh pr merge 1');
    assert.equal(ghToken.status, 2, ghToken.stderr);
    assert.equal(run('GH_TOKEN=$(gh auth token --user x) gh pr merge 1').status, 0);

    assert.equal(run('gh pr view 1').status, 0);
    assert.equal(run('gh pr merge --help').status, 0);

    // Empty Test strategy section -> passes.
    const emptySid = `${sid}-empty`;
    fs.writeFileSync(path.join(plansDir, 'empty.html'), htmlPlan(`---\nstatus: approved\nsession: ${emptySid}\n---\n\n## Test strategy\n\n## Done when\nd\n`));
    assert.equal(run('glab mr merge 1 --yes', emptySid).status, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test('session-end: once every plan of the session is done, the turn is sent back once for the kaizen summary', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'se-'));
  const tmp = path.join(home, 'tmp');
  fs.mkdirSync(tmp);
  const plans = path.join(home, '.claude', 'plans', 'slug');
  fs.mkdirSync(plans, { recursive: true });
  const sid = `se-${process.pid}-${Date.now()}`;
  const plan = (name, status, extra = '') => fs.writeFileSync(path.join(plans, name), htmlPlan(`---\nstatus: ${status}\nsession: ${sid}\ncwd: ${home}\n---\n\n# x\n${extra}`));
  const stop = (extra = {}) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'session-end.cjs')], {
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, cwd: home, transcript_path: '/p/claude.jsonl', ...extra }),
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
  try {
    assert.equal(stop().status, 0, 'no plan: nothing to sum up');
    plan('a.html', 'approved');
    assert.equal(stop().status, 0, 'a plan still running');
    plan('a.html', 'done');
    const first = stop({ source_transcript_path: '/agy/transcript_full.jsonl' });
    assert.equal(first.status, 2);
    assert.match(first.stderr, /session-end: Every plan of this session is now `status: done` \(a\.html\)/);
    assert.match(first.stderr, /\/agy\/transcript_full\.jsonl/, 'Agy\'s own transcript, passed by its bridge');
    assert.equal(stop().status, 0, 'once per plan set');
    // A reboot empties the temp dir; the session resumes and its plans are still done: not told again.
    for (const f of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, f), { recursive: true, force: true });
    assert.equal(stop().status, 0, 'the mark outlives the temp dir');
    plan('b.html', 'approved');
    assert.equal(stop().status, 0, 'a new plan open');
    plan('b.html', 'done');
    const again = stop();
    assert.equal(again.status, 2, 'a new plan set closing reminds again');
    assert.match(again.stderr, /\/p\/claude\.jsonl/);
    plan('c.html', 'done');
    assert.equal(stop({ stop_hook_active: true }).status, 0, 'a turn already sent back passes');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('session-end: a turn that summed up the kaizen after its plans went done is not told again; dirty repos still are', () => {
  const se = require('../core/hooks/session-end.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'se-sum-'));
  const a = (content) => JSON.stringify({ type: 'assistant', message: { content } });
  const tool = (name, input) => ({ type: 'tool_use', name, input });
  const done = tool('Bash', { command: "sed -i 's/^status: approved$/status: done/' /h/.claude/plans/w/p.md" });
  const t = (...lines) => { const f = path.join(dir, `${Math.random()}.jsonl`); fs.writeFileSync(f, lines.join('\n') + '\n'); return f; };
  try {
    assert.equal(se.summedUp(t(a([done]), a([tool('Write', { file_path: '/Users/u/Desktop/kaizen-261218-x.md', content: 'x' })])), ['p.md']), true, 'a kaizen file written after done');
    assert.equal(se.summedUp(t(a([done]), a([tool('Skill', { skill: 'ntv-kaizen' })])), ['p.md']), true, 'the kaizen skill loaded after done');
    assert.equal(se.summedUp(t(a([tool('Skill', { skill: 'ntv-kaizen' })]), a([done])), ['p.md']), false, 'loaded before the plan closed');
    assert.equal(se.summedUp(t(a([done])), ['p.md']), false, 'nothing summed up');
    assert.equal(se.summedUp(path.join(dir, 'missing.jsonl'), ['p.md']), false, 'unreadable: told as before');
    assert.equal(se.summedUp(t(a([done]), a([tool('Read', { file_path: '/Users/u/.gemini/config/skills/ntv-kaizen/SKILL.md' })])), ['p.md']), true, 'Agy loads the skill by reading it');
    assert.equal(se.summedUp(t(a([done]), a([tool('Skill', { skill: 'ntv-kaizen' })]), a([done])), ['p.md']), false, 'a plan closed again after the summary: told again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('session-end Stop: a summed-up turn passes when its repos are clean and names only the dirty repos otherwise; the Claude-shaped transcript is read', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'se-cli-'));
  const tmp = path.join(home, 'tmp');
  fs.mkdirSync(tmp);
  const plans = path.join(home, '.claude', 'plans', 'slug');
  fs.mkdirSync(plans, { recursive: true });
  const repo = path.join(home, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  const a = (content) => JSON.stringify({ type: 'assistant', message: { content } });
  const claudeT = path.join(home, 'claude.jsonl');
  const agyT = path.join(home, 'agy.jsonl');
  fs.writeFileSync(agyT, JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [] }) + '\n');
  try {
    for (const [n, dirty] of [[1, false], [2, true]]) {
      const sid = `secli-${n}-${process.pid}`;
      fs.writeFileSync(path.join(plans, `p${n}.html`), htmlPlan(`---\nstatus: done\nsession: ${sid}\ncwd: ${repo}\n---\n\n# x\n`));
      fs.writeFileSync(claudeT, [a([{ type: 'tool_use', name: 'Bash', input: { command: `sed -i 's/approved/done/' p${n}.html # status: done` } }]),
        a([{ type: 'tool_use', name: 'Write', input: { file_path: '/Users/u/Desktop/kaizen-261218-x.md', content: 'x' } }])].join('\n') + '\n');
      if (dirty) fs.writeFileSync(path.join(repo, 'left.txt'), 'x');
      const r = spawnSync(process.execPath, [path.join(HOOKS_DIR, 'session-end.cjs')], {
        input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, cwd: repo, transcript_path: claudeT, source_transcript_path: agyT }),
        encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
      if (!dirty) assert.equal(r.status, 0, r.stderr);
      else {
        assert.equal(r.status, 2);
        assert.match(r.stderr, /left\.txt/);
        assert.doesNotMatch(r.stderr, /sum up this session's kaizen/);
      }
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('session-end: the repos a done plan names that hold uncommitted files are listed; a clean one is not', () => {
  const se = require('../core/hooks/session-end.cjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'se-dirty-'));
  const dirty = path.join(home, 'dirty');
  const clean = path.join(home, 'clean');
  try {
    for (const r of [dirty, clean]) {
      execFileSync('git', ['init', '-q', r]);
      execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init', '--allow-empty']);
    }
    fs.writeFileSync(path.join(dirty, 'scratch-dump.ndjson'), '{}\n');
    const text = `---\nstatus: done\ncwd: ${clean}\n---\n\n## Files and repos\n\n- \`${dirty}\` (repo): a.js\n\n## Done when\n`;
    const dirs = se.planDirs(text);
    assert.deepEqual(dirs.map((d) => path.resolve(d)).sort(), [clean, dirty].map((d) => path.resolve(d)).sort());
    const out = se.dirtyRepos(dirs).join('\n');
    assert.match(out, /còn file chưa commit:/);
    assert.ok(out.includes('scratch-dump.ndjson'), out);
    assert.doesNotMatch(out, new RegExp(path.basename(clean) + '[^\\n]*còn file'));
    assert.match(se.reminder([{ file: 'p.md' }], '', [out]), /Ngoài phạm vi:/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('session-end: after a compaction or resume, the session\'s open plans are named to read again', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'se-start-'));
  const plans = path.join(home, '.claude', 'plans', 'slug');
  fs.mkdirSync(plans, { recursive: true });
  const sid = `ses-${process.pid}-${Date.now()}`;
  fs.writeFileSync(path.join(plans, 'open.html'), htmlPlan(`---\nstatus: approved\nsession: ${sid}\n---\n`));
  fs.writeFileSync(path.join(plans, 'old.html'), htmlPlan(`---\nstatus: done\nsession: ${sid}\n---\n`));
  const start = () => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'session-end.cjs')], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: sid }),
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  try {
    const r = start();
    assert.equal(r.status, 0);
    assert.match(r.stdout, /open\.html/);
    assert.doesNotMatch(r.stdout, /old\.html/, 'a done plan is not named');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('plan lint: Prerequisites and Done when lines carry their fields; done needs a result on every Done when line', () => {
  const lint = require('../core/hooks/lib/artifact-lint.cjs');
  const rb = require('../core/hooks/rules-budget.cjs');
  const head = '---\nstatus: approved\nsession: s\n---\n';
  const plan = (done, pre) => `${head}## Done when\n${done}\n## Prerequisites\n${pre}\n`;
  const okDone = '- a · tầng: trang · ai kiểm: Claude (ảnh) → đạt: ảnh 1\n- b · tầng: số · ai kiểm: bạn (xem link)\n  → bạn ok: "ok"';
  const okPre = '- login · kiểm: whoami → ok · sẵn: có';
  assert.deepEqual(lint.lintPlan(plan(okDone, okPre)).filter((x) => /line/.test(x)), [], 'every field present, a wrapped line included');
  assert.ok(lint.lintPlan(plan('- a · ai kiểm: Claude', okPre)).some((x) => /tầng: ai kiểm: on 1 Done when line/.test(x)));
  assert.ok(lint.lintPlan(plan(okDone, '- login · kiểm: whoami')).some((x) => /kiểm: → sẵn: on 1 Prerequisites line/.test(x)));
  // A check named without its result is a point still unchecked (ntv-autopilot stages/plan.md step 5).
  assert.ok(lint.lintPlan(plan(okDone, '- login · kiểm: whoami · sẵn: có')).some((x) => /kiểm: → sẵn: on 1 Prerequisites line/.test(x)));
  assert.deepEqual(lint.doneGap(plan(okDone, okPre)), []);
  assert.equal(lint.doneGap(plan('- b · tầng: số · ai kiểm: bạn (xem)', okPre)).length, 1);
  const file = path.join(os.homedir(), '.claude', 'plans', 'slug', 'p.html');
  const open = plan('- b · tầng: số · ai kiểm: bạn (xem)', okPre);
  assert.match(rb.doneProblem(file, open, open.replace('status: approved', 'status: done')), /cannot be done yet/);
  assert.equal(rb.doneProblem(file, plan(okDone, okPre), plan(okDone, okPre).replace('status: approved', 'status: done')), null);
  assert.equal(rb.doneProblem(file, open.replace('status: approved', 'status: done'), open.replace('status: approved', 'status: done')), null, 'already done: not judged again');
});

test('rules-budget gateAnswered: a plan approved in words after a closing text naming it counts; one never shown does not', () => {
  const rb = require('../core/hooks/rules-budget.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
  const t = path.join(dir, 't.jsonl');
  const rec = (type, content) => JSON.stringify({ type, message: { content } });
  try {
    fs.writeFileSync(t, [rec('user', 'làm đi'), rec('assistant', [{ type: 'text', text: '# Plan\n\nPlan: ~/.claude/plans/x/261212-a.html. Gõ "chạy".' }]), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), true);
    assert.equal(rb.gateAnswered(t, '261212-b.md', 'chạy'), false, 'a gate naming another plan');
    fs.writeFileSync(t, [rec('user', 'chạy'), rec('assistant', [{ type: 'text', text: 'Plan 261212-a.html đã viết.' }])].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'words before the gate approve nothing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rules-budget gateAnswered: only the closing text of a turn, sent after the plan was last written, is its gate', () => {
  const rb = require('../core/hooks/rules-budget.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate2-'));
  const t = path.join(dir, 't.jsonl');
  const rec = (type, content) => JSON.stringify({ type, message: { content } });
  const text = (x) => rec('assistant', [{ type: 'text', text: x }]);
  const write = rec('assistant', [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: '/h/.claude/plans/x/261212-a.html', content: 'status: draft' } }]);
  const done = rec('user', [{ type: 'tool_result', tool_use_id: 'w1', content: 'ok' }]);
  try {
    fs.writeFileSync(t, [rec('user', 'làm đi'), text('Đang viết 261212-a.html.'), write, done, text('# Xong phần đọc'), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'a text mid-turn naming the plan is no gate');
    fs.writeFileSync(t, [rec('user', 'làm đi'), text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'đổi mục 2'), write, done, text('Đã sửa mục 2.'), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'a gate shown before the plan changed again is spent');
    fs.writeFileSync(t, [rec('user', 'làm đi'), write, done, text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), true);
    fs.writeFileSync(t, [rec('user', 'làm đi'), text('Gate: 261212-a.html. Gõ "chạy".'), write, done, rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'a write after the gate spends it, with no text after the write');
    const edit = (id, x) => rec('assistant', [{ type: 'tool_use', id, name: 'Edit', input: { file_path: '/h/.claude/plans/x/261212-a.html', new_string: x } }]);
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'chạy'), edit('e1', 'status: approved'),
      edit('e2', 'status: draft'), text('Đã sửa mục 2.'), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'a plan sent back to draft needs a new gate');
    const read = rec('assistant', [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/h/.claude/plans/x/261212-a.html' } }]);
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'mục 2 là gì?'), read, text('Mục 2 là bước merge. Plan 261212-a.html: chạy không?'), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), true, 'reading the plan spends no gate');
    const realEdit = (id, from, to) => rec('assistant', [{ type: 'tool_use', id, name: 'Edit', input: { file_path: '/h/.claude/plans/x/261212-a.html', old_string: from, new_string: to } }]);
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'chạy'), realEdit('e1', 'status: draft', 'status: approved'),
      realEdit('e2', 'status: approved', 'status: draft'), text('Đã sửa mục 2.'), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'an Edit from approved back to draft spends the answer');
    const sedBack = rec('assistant', [{ type: 'tool_use', id: 's1', name: 'Bash', input: { command: "sed -i '' 's/status: approved/status: draft/' ~/.claude/plans/x/261212-a.html" } }]);
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'chạy'), sedBack, text('Về draft.'), rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'a shell edit back to draft spends the answer');
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'chạy'), read].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), true, 'reading the plan after the answer keeps it');
    const cat = rec('assistant', [{ type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'cat ~/.claude/plans/x/261212-a.html' } }]);
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'chạy'), cat].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), true, 'a shell read keeps it');
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'đổi mục 2'), write, done, rec('user', 'chạy')].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), false, 'a gate the user answered with a change, then a write: spent');
    // One shell call that approves the plan, then edits another file whose new text holds `status: draft`.
    const bundled = rec('assistant', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command:
      "f=~/.claude/plans/x/261212-a.html; python3 - \"$f\" <<'EOF'\nt=open(p).read().replace('status: draft', 'status: approved')\nEOF\n" +
      "head -3 $f; python3 - <<'EOF'\nedit('stages/plan.md', 'back to `status: draft`, the gate shown again')\nEOF" } }]);
    fs.writeFileSync(t, [text('Gate: 261212-a.html. Gõ "chạy".'), rec('user', 'chạy'), bundled].join('\n') + '\n');
    assert.equal(rb.gateAnswered(t, '261212-a.html', 'chạy'), true, 'only the part of a shell call that writes the plan counts');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker-start-receipt followUpsIn: a follow-up dispatch a send starts gets its watch; ids of other output lines do not', () => {
  const r = require('../core/hooks/worker-start-receipt.cjs');
  assert.deepEqual(r.followUpsIn('ok delivery=queued dispatchId=ctx_aa11 taskId=t', ['ctx_bb22']), ['ctx_aa11']);
  assert.deepEqual(r.followUpsIn('ok delivery=queued dispatchId=ctx_bb22', ['ctx_bb22']), [], 'the addressed worker itself');
  assert.deepEqual(r.followUpsIn('delivery=reopened dispatchId=ctx_cc33', []), [], 'a reopened one is told to stop, not watched');
  assert.deepEqual(r.followUpsIn('ok delivery=queued\nctx_dd44 running dispatchId=ctx_dd44', []), [], 'a worker-list chained after the send');
  assert.match(r.watchLines(['ctx_aa11'], ' --environment mac')[0], /--dispatch ctx_aa11 --environment mac/);
});

test('session-end: an empty session id names no plan', () => {
  const se = require('../core/hooks/session-end.cjs');
  assert.deepEqual(se.sessionPlans(''), []);
});

test('tier-c-guard: a force push is blocked unless the user\'s latest words or an approved plan name it; a plain push passes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tcg-force-'));
  const sid = `tcg-force-${process.pid}-${Date.now()}`;
  const proj = path.join(home, '.claude', 'projects', 'slug');
  fs.mkdirSync(proj, { recursive: true });
  const transcript = path.join(proj, `${sid}.jsonl`);
  const say = (text) => fs.writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: text } }) + '\n');
  const plans = path.join(home, '.claude', 'plans', 'slug');
  fs.mkdirSync(plans, { recursive: true });
  const run = (command, extra = {}) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'tier-c-guard.cjs')], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, session_id: sid, cwd: home, transcript_path: transcript, ...extra }),
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  try {
    say('chạy');
    fs.writeFileSync(path.join(plans, 'p.html'), htmlPlan(`---\nstatus: approved\nsession: ${sid}\n---\n\n## Actions\n1. Push nhánh, mở PR\n`));
    for (const c of ['git push --force-with-lease origin feat/x', 'git push -f', 'git push origin +main', 'cd r && git push --force', 'bash -c "git push --force"']) {
      const r = run(c);
      assert.equal(r.status, 2, `${c} is blocked under a plan that does not name it`);
      assert.match(r.stderr, /force push: tier C/);
    }
    assert.equal(run('git push -u origin feat/x').status, 0, 'a plain push passes');
    assert.equal(run('git commit -m "git push --force"').status, 0, 'a quoted force push runs nothing');
    say('ok force push nhánh feat/x đi');
    assert.equal(run('git push --force-with-lease origin feat/x').status, 0, 'the user named it');
    say('force push được không?');
    assert.equal(run('git push --force-with-lease origin feat/x').status, 2, 'a question about it is no go-ahead');
    say('đừng force push nhé');
    assert.equal(run('git push --force-with-lease origin feat/x').status, 2, 'turning it down is no go-ahead');
    say('chạy');
    assert.equal(run('echo git push -f').status, 0, 'a word an echo prints runs nothing');
    assert.equal(run('git --git-dir /r/.git push --force').status, 2, 'a global flag with a value');
    say('chạy');
    fs.writeFileSync(path.join(plans, 'p.html'), htmlPlan(`---\nstatus: approved\nsession: ${sid}\n---\n\n## Actions\n1. Rebase rồi đẩy lại (tier C), force push: \`feat/x\`\n`));
    assert.equal(run('git push --force-with-lease origin feat/x').status, 0, 'an approved plan names it');
    fs.writeFileSync(path.join(plans, 'p.html'), htmlPlan(`---\nstatus: approved\nsession: ${sid}\n---\n\n## Method\nVấn đề: force push lọt qua hook.\n\n## Actions\n1. Hook chặn force push (\`--force-with-lease\`), test (tier A)\n`));
    assert.equal(run('git push --force-with-lease origin feat/x').status, 2, 'a plan that only talks about force pushes approves none');
    fs.writeFileSync(path.join(plans, 'p.html'), htmlPlan(`---\nstatus: approved\nsession: ${sid}\n---\n\n## Actions\n1. Rebase rồi đẩy lại (tier C), force push: \`feat/y\`\n`));
    assert.equal(run('git push --force-with-lease origin feat/x').status, 2, 'a plan naming another branch');
    assert.equal(run('git push --force-with-lease origin HEAD:refs/heads/feat/y').status, 0, 'its branch, as a refspec destination');
    assert.equal(run('git push --force', { agent_id: 'sub-1' }).status, 2, 'a subagent never force-pushes');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('tier-c-guard planNamesForce: the plan line names every branch rewritten, each standing alone', () => {
  const { forcePush, planNamesForce } = require('../core/hooks/tier-c-guard.cjs');
  const line = (b) => `## Actions\n1. Rebase rồi đẩy lại (tier C), force push: \`${b}\`\n`;
  const br = (c) => forcePush(c).branches;
  assert.deepEqual(br('git push --force-with-lease origin HEAD:refs/heads/feat/x'), ['feat/x']);
  assert.deepEqual(br('git push origin +feat/x'), ['feat/x']);
  assert.deepEqual(br('git push -f -o ci.skip origin feat/x'), ['feat/x'], 'a push option takes a value');
  assert.deepEqual(br('git push -f --repo=origin feat/x'), ['feat/x'], '--repo names the remote');
  assert.deepEqual(br('git push -f'), [], 'no refspec: nothing a plan can name');
  assert.equal(planNamesForce(line('feat/x'), br('git push -f origin feat/x')), true);
  assert.equal(planNamesForce('## Actions\n1. Đẩy lại, force push: feat/x.\n', ['feat/x']), true, 'a full stop may follow');
  assert.equal(planNamesForce('## Actions\n1. Rebase rồi force push feat/x (tier C)\n', ['feat/x']), false, 'prose without the label approves none');
  assert.equal(planNamesForce(line('feat/xy'), ['feat/x']), false);
  assert.equal(planNamesForce(line('bfeat/x'), ['feat/x']), false);
  assert.equal(planNamesForce(line('a/feat/x'), ['feat/x']), false, 'part of a longer path');
  assert.equal(planNamesForce(line('v1.2.3'), ['v1.2']), false, 'part of a longer name');
  assert.equal(planNamesForce(line('feat/x'), br('git push -f origin feat/x main')), false, 'every branch rewritten must be named');
  assert.equal(planNamesForce(line('feat/x'), br('git push -f')), false);
});

test('watch-guard: watch-worker.cjs runs in the background with a timeout past its 50-minute checkpoint', () => {
  const run = (input, s) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], {
    input: JSON.stringify({ tool_name: 'Bash', session_id: `wgw-${s}-${process.pid}`, tool_input: { command: 'node ~/.claude/scripts/watch-worker.cjs --dispatch ctx_aa11', ...input } }),
    encoding: 'utf8' });
  assert.equal(run({}, 'fg').status, 2, 'the foreground is refused');
  assert.equal(run({ run_in_background: true }, 'short').status, 2, 'the default 30-minute timeout stops it before it reports');
  assert.equal(run({ run_in_background: true, timeout: 3300000 }, 'ok').status, 0);
  const plain = (command, s) => spawnSync(process.execPath, [path.join(HOOKS_DIR, 'watch-guard.cjs')], {
    input: JSON.stringify({ tool_name: 'Bash', session_id: `wgw-${s}-${process.pid}`, tool_input: { command } }), encoding: 'utf8' }).status;
  assert.equal(plain('cat core/scripts/watch-worker.cjs', 'cat'), 0, 'a command that only names the file runs it not');
  assert.equal(plain('git commit -m "fix watch-worker.cjs"', 'commit'), 0);
  assert.equal(plain('node --check core/scripts/watch-worker.cjs', 'check'), 0);
  assert.equal(plain('node "C:/a b/watch-worker.cjs" --dispatch ctx_aa11', 'quoted'), 2, 'a quoted path with a space');
});
