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
