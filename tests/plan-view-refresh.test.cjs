'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { planPathsIn, htmlTabsFor } = require('../core/hooks/plan-view-refresh.cjs');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'plan-view-refresh.cjs');

test('plan-view-refresh syncs .plan-kit, calls fake orca reload, and never deletes old plan files', () => {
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

    // .plan-kit copied beside plan.
    assert.equal(fs.existsSync(path.join(slugDir, '.plan-kit', 'plan.css')), true);
    assert.equal(fs.existsSync(path.join(slugDir, '.plan-kit', 'plan.js')), true);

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
