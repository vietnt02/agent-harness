'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'session-end.cjs');

function writePlan(home, slug, name, html) {
  const dir = path.join(home, '.claude', 'plans', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), html);
}

function runHook(payload, home) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
}

test('session-end reminds once when every plan of the session is done, and skips open/no-plan/stop_hook_active sessions', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'se-test-'));
  try {
    const tx = path.join(home, 'tx.jsonl');
    fs.writeFileSync(tx, '');

    // No plan -> silent exit 0.
    assert.equal(runHook({ hook_event_name: 'Stop', session_id: 's-empty', transcript_path: tx }, home).status, 0);

    // One done, one approved -> silent exit 0.
    writePlan(home, 'repo-a', 'p1.html', '<!--\n---\nstatus: done\nsession: s-mixed\n---\n-->\n<p>a</p>');
    writePlan(home, 'repo-b', 'p2.html', '<!--\n---\nstatus: approved\nsession: s-mixed\n---\n-->\n<p>b</p>');
    assert.equal(runHook({ hook_event_name: 'Stop', session_id: 's-mixed', transcript_path: tx }, home).status, 0);

    // Prefix collision: s-one must not match s-one-two.
    writePlan(home, 'repo-a', 'prefix.html', '<!--\n---\nstatus: approved\nsession: s-one-two\n---\n-->\n<p>c</p>');
    writePlan(home, 'repo-a', 'one.html', '<!--\n---\nstatus: done\nsession: s-one\n---\n-->\n<p>d</p>');

    // stop_hook_active: true -> silent exit 0 (and does not consume the mark).
    assert.equal(runHook({ hook_event_name: 'Stop', session_id: 's-one', stop_hook_active: true, transcript_path: tx }, home).status, 0);

    // First real Stop when all plans are done -> exit 2 with /ntv-kaizen reminder.
    const first = runHook({ hook_event_name: 'Stop', session_id: 's-one', transcript_path: tx }, home);
    assert.equal(first.status, 2);
    assert.match(first.stderr, /\/ntv-kaizen/);
    assert.match(first.stderr, /one\.html/);

    // Second Stop for the same session -> silent exit 0 (reminded once).
    const second = runHook({ hook_event_name: 'Stop', session_id: 's-one', transcript_path: tx }, home);
    assert.equal(second.status, 0);

    // Non-Stop event -> silent exit 0.
    writePlan(home, 'repo-a', 'ev.html', '<!--\n---\nstatus: done\nsession: s-ev\n---\n-->\n<p>e</p>');
    assert.equal(runHook({ hook_event_name: 'PreToolUse', session_id: 's-ev', transcript_path: tx }, home).status, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('session-end stays silent only when the kaizen already ran in the closing turn', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'se-kaizen-'));
  // Record shapes copied from Claude Code transcripts (2.1.x).
  const user = (text, extra = {}) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
  const typed = { type: 'user', message: { role: 'user', content: '<command-message>ntv-kaizen</command-message>\n<command-name>/ntv-kaizen</command-name>' } };
  const tool = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name, input }] } });
  const result = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Launching skill: ntv-kaizen' }] } };
  const body = user('Base directory for this skill: ntv-kaizen', { isMeta: true });
  const notice = user('<task-notification>\n<task-id>x</task-id>\n</task-notification>');
  const queued = { type: 'attachment', attachment: { type: 'queued_command', prompt: 'làm thêm X', commandMode: 'prompt', origin: { kind: 'human' } } };
  const typedLocal = (text) => ({ type: 'attachment', attachment: { type: 'queued_command', rowSource: 'local', prompt: [{ type: 'text', text }] } });
  const other = { type: 'user', message: { role: 'user', content: '<command-message>loop</command-message>\n<command-name>/loop</command-name>' } };
  const skill = tool('Skill', { skill: 'ntv-kaizen' });
  const cases = [
    ['agent loads the skill, then closes the plan', [user('merge rồi end phiên'), skill, result, body, notice, tool('Bash', { command: 'true' })], 0],
    ['user types the command', [user('xong'), typed, body], 0],
    ['skill ran in an earlier turn', [user('áp kaizen'), skill, result, body, user('làm tiếp việc khác')], 2],
    ['user writes again after the skill ran', [user('xong'), skill, result, body, queued, tool('Bash', { command: 'true' })], 2],
    ['user writes while the agent works, as Orca records it', [user('xong'), skill, result, body, typedLocal('làm thêm X'), tool('Bash', { command: 'true' })], 2],
    ['an Orca worker reports after the skill ran', [user('xong'), skill, result, body, typedLocal('──── From: worker_1 (abc) (worker_done) ────'), tool('Bash', { command: 'true' })], 0],
    ['another skill ran', [user('xong'), tool('Skill', { skill: 'ntv-test' })], 2],
    ['user types another command', [user('xong'), other], 2],
    ['only a subagent ran it', [user('xong'), { ...skill, isSidechain: true }], 2],
    ['only the name is mentioned', [user('tại sao hook nhắc ntv-kaizen'), tool('Bash', { command: 'grep ntv-kaizen x' })], 2],
    ['transcript cannot be read', null, 2],
  ];
  try {
    cases.forEach(([name, records, status], i) => {
      const id = `s-kz-${i}`;
      const tx = path.join(home, `${id}.jsonl`);
      if (records) fs.writeFileSync(tx, records.map((r) => JSON.stringify(r)).join('\n'));
      writePlan(home, 'repo-k', `${id}.html`, `<!--\n---\nstatus: done\nsession: ${id}\n---\n-->\n<p>k</p>`);
      assert.equal(runHook({ hook_event_name: 'Stop', session_id: id, transcript_path: tx }, home).status, status, name);
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
