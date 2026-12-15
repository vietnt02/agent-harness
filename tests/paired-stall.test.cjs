'use strict';
// A worker on a paired Orca: worker-stall reads that server and judges by messages and terminal tail,
// the receipt prints the watch with --environment, and "chạy" counts as a go-ahead word.
require('./lib/isolated-temp.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stall = require('../core/scripts/worker-stall.cjs');
const receipt = require('../core/hooks/worker-start-receipt.cjs');
const { isApproval, isQuestion } = require('../core/hooks/lib/user-intent.cjs');

test('worker-stall: --environment is read as the paired server', () => {
  assert.equal(stall.args(['--dispatch', 'ctx_a1', '--environment', 'tebo-vietnt']).env, 'tebo-vietnt');
  assert.equal(stall.args(['--dispatch', 'ctx_a1', '--environment', 'tebo-vietnt']).bad, undefined);
});

test('worker-stall: a paired-server worker runs while its tail changes, and is stale once tail and messages stand still', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-remote-'));
  const o = { dispatch: 'ctx_r1', idle: 2, errors: 3, askMax: 60, env: 'tebo-vietnt' };
  const base = { stateDir, waitingAsk: () => false, lastMessage: () => 0, seen: 0 };
  const t0 = Date.parse('2026-12-09T06:00:00Z');
  assert.match(stall.remoteStatus(o, 'running', 'sleep 900', { ...base, now: t0 }), /^running tail=0m/);
  assert.match(stall.remoteStatus(o, 'running', 'sleep 900', { ...base, now: t0 + 60000 }), /^running tail=1m/);
  assert.match(stall.remoteStatus(o, 'running', 'sleep 900', { ...base, now: t0 + 3 * 60000 }), /^stale idle>2m/);
  assert.match(stall.remoteStatus(o, 'running', 'sleep 900\nok', { ...base, now: t0 + 4 * 60000 }), /^running tail=0m/);
  assert.match(stall.remoteStatus(o, 'running', '', { ...base, lastMessage: () => t0 + 9 * 60000, now: t0 + 10 * 60000 }), /^running said=1m/);
});

test('worker-stall: status of a paired-server worker never looks for its worktree on this disk', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-remote2-'));
  const deps = { stateDir, show: () => ({ state: 'running', workspace: 'id::C:/Users/x/wt', terminal: '' }), newErrors: () => 0, waitingAsk: () => false, lastMessage: () => 0, now: Date.now() };
  assert.match(stall.status({ dispatch: 'ctx_r2', idle: 10, errors: 3, askMax: 60, env: 'tebo-vietnt' }, deps), /^running|^stale/);
  assert.throws(() => stall.status({ dispatch: 'ctx_r3', idle: 10, errors: 3, askMax: 60, env: '' }, deps), /no worktree on disk/);
});

test('worker-start-receipt: the stall watch of a worker started with --on reads that server', () => {
  const [line] = receipt.watchLines(['ctx_a1'], [' --environment tebo-vietnt']);
  assert.match(line, /worker-stall\.cjs --dispatch ctx_a1 --environment tebo-vietnt/);
});

test('user-intent: a bare "chạy" is a go-ahead word; a question with it is still a question', () => {
  assert.ok(isApproval('chạy'));
  assert.ok(isApproval('ok chạy'));
  assert.ok(isQuestion('job chạy lúc nào?'));
});

test('user-intent: "chạy" inside a request is no go-ahead', () => {
  assert.ok(!isApproval('cho tôi câu lệnh để tôi chạy, đừng để placeholder như thế'));
  assert.ok(isApproval('chạy đi'));
});

test('worker-stall: a tail first seen after the messages went quiet is dated by the last message, so stale comes after --idle-min, not twice that', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-remote3-'));
  const o = { dispatch: 'ctx_r4', idle: 2, errors: 3, askMax: 60, env: 'tebo-vietnt' };
  const t0 = Date.parse('2026-12-09T06:00:00Z');
  const deps = (now) => ({ stateDir, waitingAsk: () => false, lastMessage: () => t0, now, seen: 0 });
  assert.match(stall.remoteStatus(o, 'running', 'sleep 300', deps(t0 + 60000)), /^running said=1m/);
  assert.match(stall.remoteStatus(o, 'running', 'sleep 300', deps(t0 + 2.5 * 60000)), /^stale idle>2m/);
});

test('worker-stall: --environment with no value is a usage error', () => {
  assert.equal(stall.args(['--dispatch', 'ctx_a1', '--environment']).bad, '--environment');
  assert.equal(stall.args(['--dispatch', 'ctx_a1', '--environment', '--idle-min']).bad, '--environment');
});

test('user-intent: a report or a correction opening with "chạy" approves nothing', () => {
  for (const t of ['chạy nhầm repo rồi', 'chạy sai rồi, dừng lại', 'chạy job hôm qua bị lỗi', 'chạy thử thì thấy lỗi X']) assert.ok(!isApproval(t), t);
  for (const t of ['chạy', 'Chạy.', 'chạy plan', 'ok chạy', 'chạy luôn']) assert.ok(isApproval(t), t);
});

test('user-intent: a numbered answer approves only when every item says yes; a bare "không" for an item is an answer, not a question', () => {
  const { isApproval: ok, isQuestion: asks } = require('../core/hooks/lib/user-intent.cjs');
  assert.equal(ok('1 đồng ý, 2 ok'), true);
  assert.equal(ok('1. đồng ý\n2. chạy đi'), true);
  assert.equal(ok('1 đồng ý, 2 không'), false, 'one item refused: ask again, never run it');
  assert.equal(asks('1 đồng ý, 2 không'), false);
  assert.equal(asks('2: không'), false);
  assert.equal(asks('làm được không'), true, 'a question still asks');
  for (const x of ['1. đồng ý, 2. không', '1. đồng ý\n2. không', '1: đồng ý, 2: không', '1. đồng ý. 2. không', '1. đồng ý\n2. chọn A']) {
    assert.equal(ok(x), false, `${x}: one item not a yes`);
    assert.equal(asks(x), false, `${x}: an answer, not a question`);
  }
  assert.equal(ok('1. ok\n2. chạy'), true);
});
