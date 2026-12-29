'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'subagent-background.cjs');
const run = (input, entry = 'cli') => spawnSync(process.execPath, [HOOK], {
  input: typeof input === 'string' ? input : JSON.stringify(input),
  encoding: 'utf8',
  env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: entry },
});
const call = (tool_input, tool_name = 'Agent', extra = {}, entry) => run({ tool_name, tool_input, session_id: 's', ...extra }, entry);

test('subagent-background sends a foreground subagent to the background and keeps the rest of the call', () => {
  const input = { subagent_type: 'general-purpose', description: 'd', prompt: 'p "quoted"\nđủ dấu', model: 'sonnet', run_in_background: false };
  for (const tool of ['Agent', 'Task']) {
    const r = call(input, tool, {}, tool === 'Agent' ? 'orca' : 'cli');
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    assert.equal(out.hookEventName, 'PreToolUse');
    assert.deepEqual(out.updatedInput, { ...input, run_in_background: true });
    assert.match(out.additionalContext, /background/);
    assert.equal(out.permissionDecision, undefined, 'other checks still judge the call');
  }
});

test('subagent-background leaves every other call alone', () => {
  const quiet = [
    call({ subagent_type: 'general-purpose', prompt: 'p' }),
    call({ subagent_type: 'general-purpose', prompt: 'p', run_in_background: true }),
    call({ subagent_type: 'web-fetch', prompt: 'p', run_in_background: false }),
    call({ command: 'sleep 1', run_in_background: false }, 'Bash'),
    run('not json'),
    run({}),
  ];
  for (const r of quiet) {
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

test('subagent-background leaves calls alone where no user is waiting to write: inside a subagent, or a headless run', () => {
  const input = { subagent_type: 'general-purpose', prompt: 'p', run_in_background: false };
  for (const r of [call(input, 'Agent', { agent_id: 'a1' }), call(input, 'Agent', {}, 'sdk-cli'), call(input, 'Agent', {}, 'sdk-py')]) {
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

test('subagent-background is registered for the subagent tools', () => {
  const settings = require('../settings/claude-settings.shared.json');
  const group = settings.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command.includes('subagent-background.cjs')));
  assert.equal(group?.matcher, 'Agent|Task');
});
