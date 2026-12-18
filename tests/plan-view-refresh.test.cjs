'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { planPathsIn, htmlTabsFor, isPlan } = require('../core/hooks/plan-view-refresh.cjs');
const { ensureKit } = require('../core/hooks/lib/plan-file.cjs');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'plan-view-refresh.cjs');

// The fake `orca` is a POSIX script; on Windows the real `orca.exe` is found on PATH, the URL matching is tested below.
test('plan-view-refresh syncs .plan-kit, calls fake orca reload, and never deletes old plan files', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pvr-test-'));
  try {
    const home = path.join(root, 'home');
    const slugDir = path.join(home, '.claude', 'plans', 'fake-repo');
    fs.mkdirSync(slugDir, { recursive: true });
    const planFile = path.join(slugDir, 'current.html');
    const oldPlanFile = path.join(slugDir, 'ancient.html');
    fs.writeFileSync(planFile, '<!--\n---\nstatus: draft\n---\n-->\n<p>new</p>');
    fs.writeFileSync(oldPlanFile, '<!--\n---\nstatus: done\n---\n-->\n<p>old</p>');
    // Backdate old plan 90 days ago.
    const oldTime = new Date(Date.now() - 90 * 24 * 3600 * 1000);
    fs.utimesSync(oldPlanFile, oldTime, oldTime);

    const logFile = path.join(root, 'orca.log');
    const fakeOrca = path.join(root, 'fake-orca.js');
    const tabUrl = pathToFileURL(planFile).href;
    fs.writeFileSync(fakeOrca, `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
if (args[0] === 'tab' && args[1] === 'list') {
  console.log(JSON.stringify({ result: { tabs: [{ browserPageId: 'p1', worktreeId: 'wt1', url: ${JSON.stringify(tabUrl)} }] } }));
}
`);
    fs.chmodSync(fakeOrca, 0o755);

    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: planFile } }),
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, PLAN_VIEW_ORCA: fakeOrca },
    });
    assert.equal(r.status, 0);

    // .plan-kit copied beside plan with exact source contents, and 2nd ensureKit rewrites nothing.
    const kitDir = path.resolve(__dirname, '..', 'core', 'scripts', 'plan-kit');
    for (const name of ['plan.css', 'plan.js']) {
      const got = fs.readFileSync(path.join(slugDir, '.plan-kit', name));
      const want = fs.readFileSync(path.join(kitDir, name));
      assert.equal(got.equals(want), true, `.plan-kit/${name} content does not match source`);
    }
    assert.deepEqual(ensureKit(planFile), [], '2nd ensureKit call should not rewrite unchanged files');

    // Reload invoked for matching tab.
    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.some((c) => c[0] === 'reload' && c.includes('p1')), true);

    // Old 90-day plan MUST still exist (prune removed).
    assert.equal(fs.existsSync(oldPlanFile), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('plan-view-refresh htmlTabsFor matches exact file URL only, planPathsIn skips reads', () => {
  const file = path.resolve('/fake/home/.claude/plans/demo/p.html');
  const url = pathToFileURL(file).href;
  const tabs = [
    { browserPageId: '1', url },
    { browserPageId: '2', url: `${url}?tab=2#top` },
    { browserPageId: '3', url: 'https://example.com/p.html' },
    { browserPageId: '4', url: `${url}.bak` },
  ];
  assert.deepEqual(htmlTabsFor(tabs, file).map((t) => t.browserPageId), ['1', '2']);
  assert.deepEqual(planPathsIn(`cat ${file}`), []);
  assert.deepEqual(planPathsIn(`ls ${file}`), []);
});

test('plan-view-refresh matches Windows drive letter case-insensitively and avoids shell: true', () => {
  const src = fs.readFileSync(HOOK, 'utf8');
  assert.doesNotMatch(src, /shell\s*:\s*process\.platform\s*===\s*'win32'/);
  assert.equal(
    isPlan('c:\\Users\\Viet\\.claude\\plans\\demo\\p.html', 'C:\\Users\\Viet\\.claude\\plans', 'win32'),
    true
  );
  const tabs = [{ browserPageId: 'w1', url: 'file:///c:/Users/Viet/.claude/plans/demo/p.html' }];
  assert.deepEqual(
    htmlTabsFor(tabs, 'C:\\Users\\Viet\\.claude\\plans\\demo\\p.html', 'win32').map((t) => t.browserPageId),
    ['w1']
  );
});
