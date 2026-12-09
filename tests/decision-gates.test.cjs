'use strict';
// The hooks that keep the user's say: answer before an ask, no ask on a turn that only answers, no new
// worker work after the user wrote without a new gate, a stop command that works on a paired Orca, a
// stall watch even when the receipt was filtered, and the plan and note fields a decision needs.
const test = require('node:test');
const assert = require('node:assert/strict');

const HOOKS = '../claude/hooks';
const ask = require(`${HOOKS}/ask-format-guard.cjs`);
const turn = require(`${HOOKS}/turn-guard.cjs`);
const receipt = require(`${HOOKS}/worker-start-receipt.cjs`);
const split = require(`${HOOKS}/dispatch-split-guard.cjs`);
const note = require(`${HOOKS}/lib/session-note-cap.cjs`);
const lint = require(`${HOOKS}/lib/artifact-lint.cjs`);

const user = (text, timestamp) => ({ type: 'user', timestamp, message: { content: text } });
const result = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
const said = (blocks) => ({ type: 'assistant', message: { id: 'm', content: blocks } });

test('ask-format-guard: an ask after an investigation with no `#` answer is caught; an answered turn or a turn with no tools is not', () => {
  const investigation = [
    user('sao task này vẫn ở todo nhỉ'),
    said([{ type: 'tool_use', id: 't1' }]), result('t1'),
    said([{ type: 'text', text: 'Đang lần theo logic bot…' }, { type: 'tool_use', id: 't2' }]), result('t2'),
    said([{ type: 'tool_use', id: 'ask' }]),
  ];
  assert.deepEqual(ask.turnShape(investigation), { ranTools: true, answered: false });
  const answered = [...investigation.slice(0, 5), said([{ type: 'text', text: '# Task kẹt ở "To do" vì cổng đọc trọn' }, { type: 'tool_use', id: 'ask' }])];
  assert.deepEqual(ask.turnShape(answered), { ranTools: true, answered: true });
  assert.deepEqual(ask.turnShape([user('ok'), said([{ type: 'tool_use', id: 'ask' }])]), { ranTools: false, answered: false });
});

test('turn-guard: Ngoài phạm vi goes into the block ask only inside an approved block', () => {
  assert.match(turn.reportNote(['Ngoài phạm vi'], true), /block's one ask/);
  const answering = turn.reportNote(['Ngoài phạm vi'], false);
  assert.doesNotMatch(answering, /block's one ask/);
  assert.match(answering, /adds no ask/);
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

test('session note: a decision line with no quoted reply is caught; one carrying the reply is not', () => {
  const text = '## Đang có hiệu lực\n\n- Viet chốt: bỏ file X\n- Viet chốt ("chốt" trả lời câu "bỏ file X không?"): bỏ\n- Giới hạn: chỉ đọc\n';
  assert.deepEqual(note.bareDecisions(text), ['- Viet chốt: bỏ file X']);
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
});

test('session note: "đồng ý" and "Việt" are caught as decision words', () => {
  const text = '## Đang có hiệu lực\n\n- Viet đồng ý dùng D1\n- Việt chốt bỏ log\n- user đồng ý bỏ log\n';
  assert.equal(note.bareDecisions(text).length, 3);
});

test('ask-format-guard: the answers to earlier asks are no tools run; a heading on a later line of a text counts', () => {
  const interview = [user('thiết kế giúp tôi'), said([{ type: 'tool_use', id: 'a1', name: 'AskUserQuestion' }]), result('a1'), said([{ type: 'tool_use', id: 'a2', name: 'AskUserQuestion' }])];
  assert.equal(ask.turnShape(interview).ranTools, false);
  const late = [user('x'), said([{ type: 'tool_use', id: 't1', name: 'Bash' }]), result('t1'), said([{ type: 'text', text: 'Đã kiểm.\n\n# Kết quả' }, { type: 'tool_use', id: 'q', name: 'AskUserQuestion' }])];
  assert.equal(ask.turnShape(late).answered, true);
});

test('worker-start-receipt: a paired server named inside a quoted message is no flag; state reads go to that server', () => {
  assert.equal(receipt.pairedEnv('orca orchestration send --to dispatch:ctx_ab12 --text "chạy worker-start --on tebo-vietnt nhé"'), undefined);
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

test('ask-format-guard: a turn that ran tools with no readable `#` answer is reminded once, never held', () => {
  const { spawnSync } = require('child_process');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afg-remind-'));
  const t = path.join(dir, 't.jsonl');
  const recs = [user('sao task này vẫn ở todo nhỉ'), said([{ type: 'tool_use', id: 't1', name: 'Bash' }]), result('t1'),
    said([{ type: 'thinking', thinking: 'narration rewritten' }]), said([{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion' }])];
  fs.writeFileSync(t, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const sid = `afg-remind-${process.pid}-${Date.now()}`;
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'claude', 'hooks', 'ask-format-guard.cjs')], {
    encoding: 'utf8', env: { ...process.env, ASK_GUARD_WAIT_MS: '0' }, input: JSON.stringify({ tool_name: 'AskUserQuestion', session_id: sid,
      transcript_path: t, tool_use_id: 'q1', tool_input: { questions: [{ question: 'Sửa cổng này không?', options: [{ label: 'Sửa', description: 'x'.repeat(130) }] }] } }) });
  try {
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /additionalContext/);
    assert.match(first.stdout, /narration/);
    assert.equal(run().stdout, '', 'said once');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ask-format-guard: an ask held for missing context still gets the # reminder when it is sent again', () => {
  const { spawnSync } = require('child_process');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afg-both-'));
  const t = path.join(dir, 't.jsonl');
  const recs = [user('x'), said([{ type: 'tool_use', id: 't1', name: 'Bash' }]), result('t1'),
    said([{ type: 'thinking', thinking: 'narration' }]), said([{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion' }])];
  fs.writeFileSync(t, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const sid = `afg-both-${process.pid}-${Date.now()}`;
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'claude', 'hooks', 'ask-format-guard.cjs')], {
    encoding: 'utf8', env: { ...process.env, ASK_GUARD_WAIT_MS: '0' }, input: JSON.stringify({ tool_name: 'AskUserQuestion', session_id: sid,
      transcript_path: t, tool_use_id: 'q1', tool_input: { questions: [{ question: 'Sửa không?', options: [{ label: 'Sửa', description: 'ngắn' }] }] } }) });
  try {
    const held = run();
    assert.equal(held.status, 2);
    assert.equal(held.stdout, '');
    const again = run();
    assert.equal(again.status, 0);
    assert.match(again.stdout, /additionalContext/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
