'use strict';
// The hooks that keep the user's say: answer before an ask, no ask on a turn that only answers, no new
// worker work after the user wrote without a new gate, a stop command that works on a paired Orca, a
// stall watch even when the receipt was filtered, and the plan and note fields a decision needs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { htmlPlan } = require('./lib/html-plan.cjs');

const HOOKS = '../core/hooks';
const turn = require(`${HOOKS}/turn-guard.cjs`);
const receipt = require(`${HOOKS}/worker-start-receipt.cjs`);
const split = require(`${HOOKS}/dispatch-split-guard.cjs`);
const lint = require(`${HOOKS}/lib/artifact-lint.cjs`);

const user = (text, timestamp) => ({ type: 'user', timestamp, message: { content: text } });
const result = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
const said = (blocks) => ({ type: 'assistant', message: { id: 'm', content: blocks } });

test('turn-guard: Ngoài phạm vi of a final report goes into its closing questions', () => {
  assert.match(turn.reportNote(['Ngoài phạm vi']), /report's closing questions/);
});

test('worker-start-receipt: a worker on a paired Orca is stopped by closing its terminal there', () => {
  assert.equal(receipt.pairedEnv('orca orchestration send --on tebo-vietnt --to dispatch:ctx_ab12 --text x'), 'tebo-vietnt');
  assert.equal(receipt.pairedEnv('orca orchestration send --to dispatch:ctx_ab12 --text x'), undefined);
  const show = () => ({ state: 'running', worktree: 'r::/p' });
  const [paired] = receipt.sendLines('orca orchestration send --on tebo-vietnt --to dispatch:ctx_ab12 --text x', 'ok', show, () => []);
  assert.match(paired, /orca terminal close --environment tebo-vietnt --terminal/);
  assert.doesNotMatch(paired, /worker-stop --dispatch ctx_ab12/);
  const [local] = receipt.sendLines('orca orchestration send --to dispatch:ctx_ab12 --text x', 'ok', show, () => []);
  assert.match(local, /worker-stop --dispatch ctx_ab12/);
});

test('dispatch-split-guard: new worker work waits for a gate when the user wrote after the plan was approved', () => {
  const plan = '---\nstatus: approved\napproved: "chạy" 2026-12-08 11:52 UTC+7\n---\n';
  const line = (r) => JSON.stringify(r);
  assert.equal(split.gateGap([], [line(user('x', '2026-12-10T00:00:00Z'))]), '');
  assert.match(split.gateGap([plan], [line(user('tạm thời sửa cho tôi thành …', '2026-12-08T09:19:00Z'))]), /wrote after/);
  assert.match(split.gateGap([plan], [line(user('[Request interrupted by user]', '2026-12-08T09:20:00Z'))]), /wrote after/);
  assert.equal(split.gateGap([plan], [line(user('chạy', '2026-12-08T04:52:00Z')), line(result('t1'))]), '');
  assert.equal(split.gateGap([plan], [line(user('<task-notification>done</task-notification>', '2026-12-08T09:30:00Z')), line(user('chạy', '2026-12-08T04:52:00Z'))].reverse()), '');
  assert.equal(split.gateGap(['---\nstatus: approved\napproved: "x" 2026-12-09 UTC+7\n---'], [line(user('x', '2026-12-10T00:00:00Z'))]), '');
});

test('plan lint: Hợp đồng đầu ra is a required heading', () => {
  assert.ok(lint.lintPlan('## Goal\n').includes('## Hợp đồng đầu ra'));
  assert.ok(!lint.lintPlan('## Goal\n## Hợp đồng đầu ra\nkhông đổi hợp đồng\n').includes('## Hợp đồng đầu ra'));
});

test('dispatch-split-guard: a worker message, a compact summary or the approval minute itself is no user writing after approval', () => {
  const plan = '---\nstatus: approved\napproved: "chạy" 2026-12-08 11:52 UTC+7\n---\n';
  const line = (r) => JSON.stringify(r);
  const worker = line(user('──── From: DISPATCH:CTX_A1 (dispatch:ctx_a1) (worker_done) ────', '2026-12-08T09:00:00Z'));
  const compact = line({ ...user('This session is being continued from a previous conversation', '2026-12-08T09:01:00Z'), isCompactSummary: true });
  const local = line(user('<local-command-stdout>Compacted</local-command-stdout>', '2026-12-08T09:02:00Z'));
  assert.equal(split.gateGap([plan], [line(user('chạy', '2026-12-08T04:52:00Z')), worker, compact, local]), '');
  assert.equal(split.gateGap([plan], [line(user('tôi confirm được rồi', '2026-12-08T04:52:40Z'))]), '', 'same minute as the approval');
  const twice = '---\nstatus: approved\napproved: "a" 2026-12-08 11:52 UTC+7; khối 2: "b" 2026-12-08 16:00 UTC+7\n---\n';
  assert.equal(split.gateGap([twice], [line(user('x', '2026-12-08T08:30:00Z'))]), '', 'the later approval on the line counts');
  const followup = '---\nstatus: approved\napproved: "a" 2026-12-08 11:52 UTC+7\napproved_followup: "đăng luôn" 2026-12-08 23:25 UTC+7\n---\n';
  assert.equal(split.gateGap([followup], [line(user('ok đăng luôn', '2026-12-08T16:25:00Z'))]), '', 'an approved_followup: line is an approval too');
});

test('worker-start-receipt: a paired server named inside a quoted message is no flag; state reads go to that server', () => {
  assert.equal(receipt.pairedEnv('orca orchestration send --to dispatch:ctx_ab12 --text "chạy worker-start --on tebo-vietnt nhé"'), undefined);
  // A spec written inline names the flags as text: its heredoc body is no flag either.
  const spec = "cat > spec.md <<'EOF'\nchạy với --on mac và --environment v\nEOF\norca orchestration worker-start --spec-file spec.md --agent antigravity";
  assert.equal(receipt.pairedEnv(spec), undefined);
  assert.equal(receipt.pairedEnv(`${spec} --on mac`), 'mac');
  assert.equal(receipt.pairedEnv(`${spec} --on "tebo-vietnt"`), 'tebo-vietnt', 'a quoted value of the real flag is its value');
  assert.equal(receipt.pairedEnv('orca orchestration worker-start --spec-file s.md # --environment v'), undefined, 'a comment is no flag');
  const seen = [];
  receipt.sendLines('orca orchestration send --on tebo-vietnt --to dispatch:ctx_ab12 --text x', 'ok', (d, env) => { seen.push(env); return { state: 'running', worktree: 'r::/p' }; }, () => []);
  assert.deepEqual(seen, ['tebo-vietnt']);
});

test('worker-start-receipt: commands printed for a paired-server worker carry --environment and --on', () => {
  const [line] = receipt.sendLines('orca orchestration send --on tebo-vietnt --to dispatch:ctx_ab12 --text x', 'ok', () => ({ state: 'running', worktree: 'r::/p' }), () => []);
  assert.match(line, /worker-read --environment tebo-vietnt --dispatch ctx_ab12/);
  assert.match(line, /--on tebo-vietnt/);
  const [released] = receipt.sendLines('orca orchestration send --on tebo-vietnt --to dispatch:ctx_ab12 --text x', '', () => ({ state: 'succeeded', released: true, worktree: 'r::/p' }), () => []);
  assert.match(released, /worker-list --environment tebo-vietnt --json/);
  assert.match(released, /worker-show --environment tebo-vietnt --dispatch <id>/);
});


test('dispatch-split-guard: a read-only worker the user asked for starts with no new run question', () => {
  assert.equal(typeof split.readOnlySpec, 'function');
  // The Scope line of a critique spec the user asked for ("phản biện với gemini đi").
  assert.equal(split.readOnlySpec('# w2\nScope: chỉ đọc; ghi đúng một file báo cáo trên. KHÔNG: sửa repo, tạo ảnh/clip, đăng, gửi tin.\n'), true);
  assert.equal(split.readOnlySpec('Scope:\n  repo · wt · src/ · được: rà, đối chiếu thiết kế\n  KHÔNG (worker): merge, deploy\n'), true);
  assert.equal(split.readOnlySpec('Scope:\n  repo · wt · src/ · được: rà, đối chiếu thiết kế, edit, commit, push nhánh, mở PR\n'), false);
  assert.equal(split.readOnlySpec('Không có dòng phạm vi nào.'), false, 'no Scope: is not read-only');
  assert.equal(split.readOnlySpec(null), false);
});

test('turn-guard: the report fields are checked only on the turn that closes a plan, once per close', () => {
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-home-'));
  const cwd = '/tmp/tg-proj';
  const sid = 'sess-tg-1';
  const run = (reply) => spawnSync(process.execPath, [path.join(__dirname, '..', 'core', 'hooks', 'turn-guard.cjs')], {
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, cwd, last_assistant_message: reply }),
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: path.join(home, 'tmp'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp') } });
  try {
    fs.mkdirSync(path.join(home, 'tmp'));
    const reply = '# Xong\n\n**Đã làm:** sửa a.py, test xanh.';
    assert.equal(run(reply).status, 0, 'a turn that answers or reports progress is not sent back');
    const dir = path.join(home, '.claude', 'plans', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '261215-x.html'), htmlPlan(`---\nstatus: done\nsession: ${sid}\n---\n# x\n`));
    const closing = run(reply);
    assert.equal(closing.status, 2);
    assert.match(closing.stderr, /report lacks `Ngoài phạm vi:` and `CHƯA kiểm:`/);
    assert.equal(run(reply).status, 0, 'the same close is judged once');
    fs.writeFileSync(path.join(dir, '261215-y.html'), htmlPlan(`---\nstatus: done\nsession: ${sid}\n---\n# y\n`));
    assert.equal(run('Hook này đọc nhãn `**Đã làm:**` ở đầu dòng.').status, 0, 'a cited label is no report');
    assert.equal(run(reply).status, 2, 'the close is still judged on the real report');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('dispatch-split-guard: a dispatch is read-only only when every worker it starts is, a codex worker included', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-'));
  try {
    fs.writeFileSync(path.join(dir, 'ro.md'), 'Scope: chỉ đọc. KHÔNG: sửa repo.\n');
    fs.writeFileSync(path.join(dir, 'rw.md'), 'Scope:\n  repo · wt · src/ · được: edit, commit, push nhánh\n');
    const start = (agent, spec) => `orca orchestration worker-start --agent ${agent} --spec-file ${spec}`;
    assert.equal(split.readOnlyDispatch(start('codex', 'ro.md'), dir), true, 'a read-only codex reviewer');
    assert.equal(split.readOnlyDispatch(start('antigravity', 'ro.md'), dir), true);
    assert.equal(split.readOnlyDispatch(`${start('antigravity', 'ro.md')} && ${start('codex', 'rw.md')}`, dir), false, 'a writing codex worker beside it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
