'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const INSTALL = path.join(REPO, 'install.cjs');

const KEPT_HOOKS = [
  'main-checkout-guard.cjs',
  'plan-run-answer.cjs',
  'plan-view-refresh.cjs',
  'push-after-pr-guard.cjs',
  'secret-guard.cjs',
  'session-end.cjs',
  'session-servers-guard.cjs',
  'subagent-background.cjs',
  'tier-c-guard.cjs',
];

const RETIRED_HOOKS = [
  'agent-background-guard.cjs',
  'watch-guard.cjs',
  'turn-guard.cjs',
  'rules-budget.cjs',
  'answer-first.cjs',
  'merge-test-strategy.cjs',
  'dispatch-split-guard.cjs',
  'worker-start-receipt.cjs',
  'scout-guard.cjs',
  'missing-tool-guard.cjs',
  'heavy-reminder.cjs',
  'push-base-reminder.cjs',
  'orca-restart-nudge.cjs',
  'worktree-after-release.cjs',
  'secret-file-guard.cjs',
  'lark-chat-secret-guard.cjs',
];

test('core/hooks ships exactly the 8 kept hooks, each opening with Mục đích / Giả định / Gỡ khi', () => {
  const actual = fs.readdirSync(path.join(REPO, 'core', 'hooks')).filter((f) => f.endsWith('.cjs')).sort();
  assert.deepEqual(actual, [...KEPT_HOOKS].sort());
  for (const name of KEPT_HOOKS) {
    const head = fs.readFileSync(path.join(REPO, 'core', 'hooks', name), 'utf8').split('\n').slice(0, 12).join('\n');
    assert.match(head, /Mục đích:/, `${name} missing Mục đích:`);
    assert.match(head, /Giả định:/, `${name} missing Giả định:`);
    assert.match(head, /Gỡ khi:/, `${name} missing Gỡ khi:`);
  }
});

test('install.cjs --dry-run --home <tmp> succeeds and registers no retired hooks', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inst-dry-'));
  try {
    const r = spawnSync(process.execPath, [INSTALL, '--dry-run', '--home', home], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    assert.equal(r.status, 0, `install --dry-run failed: ${r.stderr}\n${r.stdout}`);
    // Dry run must not write settings.json.
    assert.equal(fs.existsSync(path.join(home, '.claude', 'settings.json')), false);

    const shared = fs.readFileSync(path.join(REPO, 'settings', 'claude-settings.shared.json'), 'utf8');
    for (const h of KEPT_HOOKS) assert.match(shared, new RegExp(h.replace('.', '\\.')), `missing ${h} in shared settings`);
    for (const h of RETIRED_HOOKS) assert.doesNotMatch(shared, new RegExp(h.replace('.', '\\.')), `retired ${h} still in shared settings`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('install.cjs --home <tmp> unregisters retired hooks, prunes dead symlinks, and keeps unrelated user hooks', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inst-real-'));
  try {
    const claudeDir = path.join(home, '.claude');
    const hooksDir = path.join(claudeDir, 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    // Seed a dead symlink pointing into repo and a retired hook file copy.
    const deadLink = path.join(hooksDir, 'watch-guard.cjs');
    fs.symlinkSync(path.join(REPO, 'core', 'hooks', 'watch-guard.cjs'), deadLink);
    const liveRetired = path.join(hooksDir, 'turn-guard.cjs');
    fs.writeFileSync(liveRetired, '// old copy\n');
    const userHook = path.join(hooksDir, 'my-custom.cjs');
    fs.writeFileSync(userHook, '// user hook\n');

    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: `"node" "${deadLink}"` }] },
          { matcher: 'Bash', hooks: [{ type: 'command', command: `"node" "${userHook}"` }] },
        ],
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: `"node" "${liveRetired}"` }] },
        ],
      },
    }, null, 2));

    const r = spawnSync(process.execPath, [INSTALL, '--home', home], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    assert.equal(r.status, 0, `install failed: ${r.stderr}\n${r.stdout}`);

    // Dead symlink removed.
    assert.equal(fs.existsSync(deadLink), false);
    assert.throws(() => fs.lstatSync(deadLink));

    const installed = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
    assert.deepEqual(require('../tools/check-claude-profile.cjs').differences(installed), []);
    const rawSettings = JSON.stringify(installed.hooks);
    for (const h of RETIRED_HOOKS) {
      assert.doesNotMatch(rawSettings, new RegExp(h.replace('.', '\\.')), `retired ${h} should be unregistered`);
    }
    for (const h of KEPT_HOOKS) {
      assert.match(rawSettings, new RegExp(h.replace('.', '\\.')), `kept ${h} should be registered`);
    }
    // Empty event array removed after unregistering retired hook.
    assert.equal(installed.hooks.UserPromptSubmit, undefined);
    // Unrelated user hook preserved.
    assert.match(rawSettings, /my-custom\.cjs/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('install.cjs --home <dir with spaces> removes retired and dead hooks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inst-space-'));
  const home = path.join(root, 'Some User');
  try {
    const claudeDir = path.join(home, '.claude');
    const hooksDir = path.join(claudeDir, 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    const deadLink = path.join(hooksDir, 'watch-guard.cjs');
    fs.symlinkSync(path.join(REPO, 'core', 'hooks', 'watch-guard.cjs'), deadLink);
    const liveRetired = path.join(hooksDir, 'turn-guard.cjs');
    fs.writeFileSync(liveRetired, '// old copy\n');

    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: `"node" "${deadLink}"` }] },
          { matcher: 'Bash', hooks: [{ type: 'command', command: `"node" "${liveRetired}"` }] },
        ],
      },
    }, null, 2));

    const r = spawnSync(process.execPath, [INSTALL, '--home', home], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    assert.equal(r.status, 0, `install failed: ${r.stderr}\n${r.stdout}`);
    const installed = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
    assert.deepEqual(require('../tools/check-claude-profile.cjs').differences(installed), []);
    const rawSettings = JSON.stringify(installed.hooks);
    assert.doesNotMatch(rawSettings, /watch-guard\.cjs/, 'watch-guard should be removed even when $HOME has spaces');
    assert.doesNotMatch(rawSettings, /turn-guard\.cjs/, 'turn-guard should be removed even when $HOME has spaces');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('install.cjs adds the harness env keys, keeps the user\'s env and other settings, and a second run changes nothing', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'inst-env-'));
  try {
    const settingsPath = path.join(home, '.claude', 'settings.json');
    const install = () => {
      const r = spawnSync(process.execPath, [INSTALL, '--home', home], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home, USERPROFILE: home },
      });
      assert.equal(r.status, 0, `install failed: ${r.stderr}\n${r.stdout}`);
      return fs.readFileSync(settingsPath, 'utf8');
    };
    install();
    // Hooks and autoMode are already in place: env alone must be enough to write the file.
    const seeded = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    seeded.env = { MY_OWN: 'x', CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS: '99000' };
    seeded.claudeMdExcludes = ['/a/*.md'];
    fs.writeFileSync(settingsPath, JSON.stringify(seeded, null, 2) + '\n');

    const first = install();
    const got = JSON.parse(first);
    assert.deepEqual(got.env, { MY_OWN: 'x', CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS: '30000' });
    assert.deepEqual(got.claudeMdExcludes, ['/a/*.md']);
    assert.equal(install(), first);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('profile check reports missing registrations and Auto Mode drift without exposing settings', () => {
  const { differences } = require('../tools/check-claude-profile.cjs');
  const settings = structuredClone(require('../settings/claude-settings.shared.json'));
  assert.deepEqual(differences(settings), []);
  const group = settings.hooks.PreToolUse.find(g => g.matcher === 'Agent|Task');
  group.hooks[0] = { type: 'command', command: 'node', args: ['C:\\User Dir\\hooks\\subagent-background.cjs'] };
  assert.deepEqual(differences(settings), []);
  group.matcher = 'Other';
  settings.autoMode.allow.push('private local note');
  assert.deepEqual(differences(settings), ['PreToolUse Agent|Task subagent-background.cjs', 'autoMode']);
});
