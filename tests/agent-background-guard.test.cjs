'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'agent-background-guard.cjs');

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abg-test-'));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function writeTx(file, prompts) {
  fs.writeFileSync(file, prompts.map((content) => JSON.stringify({ type: 'user', message: { content } })).join('\n') + '\n');
}

function runHook(payload, tmpDir) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tmpDir, TEMP: tmpDir, TMP: tmpDir },
  });
}

test('agent-background-guard no longer blocks run_in_background: false', () => {
  withTmp((dir) => {
    const tx = path.join(dir, 'tx.jsonl');
    writeTx(tx, ['dùng claude làm việc này']);
    const r = runHook({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'general-purpose', prompt: 'fix app', run_in_background: false },
      transcript_path: tx,
      cwd: '/fake/app',
      session_id: 'abg-bg',
    }, dir);
    assert.equal(r.status, 0);

    const scout = runHook({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'ntv-scout', prompt: 'find files', run_in_background: false },
      transcript_path: tx,
      cwd: '/fake/app',
      session_id: 'abg-scout',
    }, dir);
    assert.equal(scout.status, 0);
  });
});

test('agent-background-guard blocks unasked Claude subagent (Agent|Task), allows exempt/asked/harness', () => {
  withTmp((dir) => {
    const tx = path.join(dir, 'tx.jsonl');
    writeTx(tx, ['sửa bug giúp tôi']);
    const sid = `abg-sub-${Date.now()}`;
    assert.equal(runHook({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'general-purpose', prompt: 'fix app' },
      transcript_path: tx, cwd: '/fake/app', session_id: sid,
    }, dir).status, 2);
    // Rerun same input passes once via block-once.
    assert.equal(runHook({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'general-purpose', prompt: 'fix app' },
      transcript_path: tx, cwd: '/fake/app', session_id: sid,
    }, dir).status, 0);

    // Exempt subagent types pass.
    for (const type of ['ntv-scout', 'web-fetch', 'claude-code-guide', 'statusline-setup']) {
      assert.equal(runHook({
        tool_name: 'Agent',
        tool_input: { subagent_type: type, prompt: 'read' },
        transcript_path: tx, cwd: '/fake/app', session_id: `${sid}-${type}`,
      }, dir).status, 0);
    }

    // Harness exception passes.
    assert.equal(runHook({
      tool_name: 'Task',
      tool_input: { subagent_type: 'general-purpose', prompt: 'review rules' },
      transcript_path: tx, cwd: '/fake/agent-harness', session_id: `${sid}-h`,
    }, dir).status, 0);

    // User asked for Claude passes.
    const txAsked = path.join(dir, 'tx-asked.jsonl');
    writeTx(txAsked, ['giao subagent claude review đi']);
    assert.equal(runHook({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'general-purpose', prompt: 'review' },
      transcript_path: txAsked, cwd: '/fake/app', session_id: `${sid}-a`,
    }, dir).status, 0);
  });
});

test('agent-background-guard blocks unasked Claude Orca worker-start, allows non-Claude and harness', () => {
  withTmp((dir) => {
    const tx = path.join(dir, 'tx.jsonl');
    writeTx(tx, ['làm tính năng mới đi']);
    const sid = `abg-wk-${Date.now()}`;
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'orca orchestration worker-start --agent claude --spec "fix app"' },
      transcript_path: tx, cwd: '/fake/app', session_id: sid,
    }, dir).status, 2);

    // Non-Claude worker passes.
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'orca orchestration worker-start --agent antigravity --model gemini-helium --effort high --spec "fix app"' },
      transcript_path: tx, cwd: '/fake/app', session_id: `${sid}-agy`,
    }, dir).status, 0);

    // Mention inside commit message does not trigger.
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'git commit -m "docs: orca orchestration worker-start --agent claude"' },
      transcript_path: tx, cwd: '/fake/app', session_id: `${sid}-msg`,
    }, dir).status, 0);

    // Harness exception passes.
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'orca orchestration worker-start --agent claude --spec "update harness"' },
      transcript_path: tx, cwd: '/fake/agent-harness', session_id: `${sid}-h`,
    }, dir).status, 0);

    // User asked for Claude passes.
    const txAsked = path.join(dir, 'tx-asked.jsonl');
    writeTx(txAsked, ['giao worker opus làm đi']);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'orca orchestration worker-start --agent claude --spec "fix app"' },
      transcript_path: txAsked, cwd: '/fake/app', session_id: `${sid}-a`,
    }, dir).status, 0);

    // Windows orca.exe suffix is blocked like orca.
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'orca.exe orchestration worker-start --agent claude --spec hi' },
      transcript_path: tx, cwd: '/fake/app', session_id: `${sid}-exe`,
    }, dir).status, 2);
  });
});
