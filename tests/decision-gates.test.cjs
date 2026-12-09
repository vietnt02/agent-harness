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
