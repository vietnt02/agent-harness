'use strict';
/**
 * plan-view-refresh.cjs: after a plan (an HTML file) is written, the Orca tab showing that very file is reloaded
 * by its page id; a tab showing another page is never touched; no tab, no Orca or a failing Orca leaves the
 * write alone (exit 0, no output); a markdown file is no plan. Orca is a fake script logging its calls; HOME is a
 * temp dir.
 */
require('./lib/isolated-temp.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'core', 'hooks', 'plan-view-refresh.cjs');
const HTML_PLAN = fs.readFileSync(path.join(__dirname, 'fixtures', 'view', 'staged.html'), 'utf8');

// A temp HOME with one plan, a page folder, and a fake orca that answers `tab list` with `tabs` and logs argv.
function setup(tabs, { fail = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pvr-'));
  const plan = path.join(home, '.claude', 'plans', '-x', '261218-demo.html');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, HTML_PLAN);
  const pages = path.join(home, 'pages');
  fs.mkdirSync(pages);
  const log = path.join(home, 'orca.log');
  const orca = path.join(home, 'fake-orca.cjs');
  fs.writeFileSync(orca, `const fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n');
${fail ? 'process.exit(3);' : ''}if(a[0]==='tab'&&a[1]==='list')process.stdout.write(JSON.stringify({ok:true,result:{tabs:${JSON.stringify(tabs(pages))}}}));`);
  const bin = path.join(home, 'orca-bin');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${orca}" "$@"\n`, { mode: 0o755 });
  return { home, plan, pages, log, bin };
}
function fire(env, input) {
  return spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8',
    env: { ...process.env, HOME: env.home, USERPROFILE: env.home, PLAN_VIEW_ORCA: env.bin } });
}
const calls = (env) => (fs.existsSync(env.log) ? fs.readFileSync(env.log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const url = (p) => pathToFileURL(p).href;

const arg = (argv, flag) => argv[argv.indexOf(flag) + 1];

test('an HTML plan: the tab showing that very file is reloaded by its page id, nothing is built; other tabs are left alone', { skip: process.platform === 'win32' }, () => {
  const env = setup((pages) => [
    // A web page whose path is the plan's: not the plan.
    { browserPageId: 'p-web', worktreeId: 'w1::/x', url: `https://example.com${pages}/../.claude/plans/-x/261218-demo.html` },
    { browserPageId: 'p-other', worktreeId: 'w1::/x', url: url(path.join(pages, '261218-demo.html')) },
    { browserPageId: 'p-plan', worktreeId: 'w1::/x', url: `${url(path.join(pages, '..', '.claude', 'plans', '-x', '261218-demo.html'))}#p3` },
  ]);
  const r = fire(env, { tool_name: 'Edit', tool_input: { file_path: env.plan } });
  assert.deepStrictEqual([r.status, r.stdout], [0, '']);
  const reloads = calls(env).filter((a) => a[0] === 'reload');
  assert.deepStrictEqual(reloads.map((a) => arg(a, '--page')), ['p-plan'], JSON.stringify(calls(env)));
  assert.strictEqual(arg(reloads[0], '--worktree'), 'id:w1::/x');
  assert.match(arg(reloads[0], '--expect-url'), /261218-demo\.html#p3$/, 'reloads only if the tab still shows the plan');
  assert.deepStrictEqual(calls(env).filter((a) => a[0] === 'goto'), [], 'no page is built or loaded');
  assert.deepStrictEqual(fs.readdirSync(env.pages), [], 'no file written beside the pages');
  // The kit is copied beside the plan as real files (Orca loads nothing from a parent folder or a symlink).
  const kit = path.join(path.dirname(env.plan), '.plan-kit');
  const src = path.join(__dirname, '..', 'core', 'scripts', 'plan-kit');
  for (const f of fs.readdirSync(src)) {
    assert.ok(!fs.lstatSync(path.join(kit, f)).isSymbolicLink(), `${f} is a real file`);
    assert.ok(fs.readFileSync(path.join(kit, f)).equals(fs.readFileSync(path.join(src, f))), `${f} equals the kit`);
  }
  // A symlink to the kit itself is replaced by a real file.
  fs.rmSync(path.join(kit, 'plan.js'));
  fs.symlinkSync(path.join(src, 'plan.js'), path.join(kit, 'plan.js'));
  fire(env, { tool_name: 'Write', tool_input: { file_path: env.plan } });
  assert.ok(!fs.lstatSync(path.join(kit, 'plan.js')).isSymbolicLink(), 'a symlink there is replaced');
  fs.writeFileSync(path.join(kit, 'plan.css'), 'stale');
  fire(env, { tool_name: 'Write', tool_input: { file_path: env.plan } });
  assert.ok(fs.readFileSync(path.join(kit, 'plan.css')).equals(fs.readFileSync(path.join(src, 'plan.css'))), 'a stale copy is brought equal');
  // A shell write naming the HTML plan reloads it too.
  fire(env, { tool_name: 'Bash', tool_input: { command: 'sed -i "" "s/x/y/" ~/.claude/plans/-x/261218-demo.html' } });
  assert.strictEqual(calls(env).filter((a) => a[0] === 'reload').length, 4);
});

test('a shell write naming the plan refreshes too; a command naming no plan calls nothing', { skip: process.platform === 'win32' }, () => {
  const env = setup(() => [{ browserPageId: 'p1', url: url(path.join(os.homedir(), 'none.html')) }]);
  fire(env, { tool_name: 'Bash', tool_input: { command: 'sed -i "" "s/x/y/" ~/.claude/plans/-x/261218-demo.html' } });
  assert.strictEqual(calls(env).filter((a) => a[0] === 'tab').length, 1, 'the plan named: its tabs are listed');
  const before = calls(env).length;
  const md = path.join(path.dirname(env.plan), '261218-old.md');
  fs.writeFileSync(md, '---\nstatus: draft\n---\n');
  fire(env, { tool_name: 'Bash', tool_input: { command: 'ls ~/.claude/plans' } });
  fire(env, { tool_name: 'Bash', tool_input: { command: 'cat ~/.claude/plans/-x/261218-demo.html' } });
  fire(env, { tool_name: 'Bash', tool_input: { command: 'sed -i "" "s/x/y/" ~/.claude/plans/-x/261218-old.md' } });
  fire(env, { tool_name: 'Edit', tool_input: { file_path: md } });
  fire(env, { tool_name: 'Edit', tool_input: { file_path: path.join(env.home, 'notes.md') } });
  assert.strictEqual(calls(env).length, before, 'no Orca call for writes that are not a plan');
});

test('no tab for the plan, a failing Orca, or no Orca at all: silent, exit 0', { skip: process.platform === 'win32' }, () => {
  const none = setup(() => []);
  let r = fire(none, { tool_name: 'Write', tool_input: { file_path: none.plan } });
  assert.deepStrictEqual([r.status, r.stdout, calls(none).filter((a) => a[0] === 'reload').length], [0, '', 0]);
  const broken = setup(() => [], { fail: true });
  r = fire(broken, { tool_name: 'Write', tool_input: { file_path: broken.plan } });
  assert.deepStrictEqual([r.status, r.stdout], [0, '']);
  r = fire({ ...broken, bin: path.join(broken.home, 'no-such-orca') }, { tool_name: 'Write', tool_input: { file_path: broken.plan } });
  assert.deepStrictEqual([r.status, r.stdout], [0, '']);
});

test('agy: a plan written with a file tool reaches the hook through the bridge; the bridge registers those tools', { skip: process.platform === 'win32' }, () => {
  const agy = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'settings', 'agy-hooks.shared.json'), 'utf8'))['claude-bridge'];
  const matcher = new RegExp(`^(?:${agy.PostToolUse[0].matcher})$`);
  for (const tool of ['write_to_file', 'replace_file_content', 'multi_replace_file_content', 'write_file', 'edit_file', 'run_command']) assert.ok(matcher.test(tool), tool);
  const env = setup((pages) => [{ browserPageId: 'p1', url: url(path.join(pages, '..', '.claude', 'plans', '-x', '261218-demo.html')) }]);
  const bridge = path.join(__dirname, '..', 'agy', 'claude-hook-bridge.cjs');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [bridge, 'PostToolUse'], {
    input: JSON.stringify({ conversationId: 'agy-pvr', toolCall: { name: 'replace_file_content', args: { TargetFile: env.plan } } }),
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, HOME: env.home, USERPROFILE: env.home, PLAN_VIEW_ORCA: env.bin } });
  const ms = Date.now() - t0;
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(calls(env).filter((a) => a[0] === 'reload').map((a) => arg(a, '--page')), ['p1']);
  // A file that is not a plan costs the bridge no Orca call.
  const before = calls(env).length;
  spawnSync(process.execPath, [bridge, 'PostToolUse'], {
    input: JSON.stringify({ conversationId: 'agy-pvr', toolCall: { name: 'write_to_file', args: { TargetFile: path.join(env.home, 'notes.md') } } }),
    encoding: 'utf8', timeout: 30000, env: { ...process.env, HOME: env.home, USERPROFILE: env.home, PLAN_VIEW_ORCA: env.bin } });
  assert.strictEqual(calls(env).length, before);
  assert.ok(ms < 10000, `bridge took ${ms} ms`);
});

test('plan paths in a command: ~, $HOME and absolute forms; only files under ~/.claude/plans/<slug>/', () => {
  const env = setup(() => []);
  const prev = process.env.HOME;
  process.env.HOME = env.home;
  process.env.USERPROFILE = env.home;
  try {
    delete require.cache[require.resolve(HOOK)];
    const { planPathsIn } = require(HOOK);
    assert.deepStrictEqual(planPathsIn(`cat > ~/.claude/plans/-x/261218-demo.html <<EOF`), [env.plan]);
    assert.deepStrictEqual(planPathsIn(`python3 x.py "$HOME/.claude/plans/-x/261218-demo.html"`), [env.plan]);
    assert.deepStrictEqual(planPathsIn(`cp a ${env.plan}`), [env.plan]);
    assert.deepStrictEqual(planPathsIn(`P=~/.claude/plans/-x/261218-demo.html; sed -i '' 's/^status: draft$/status: approved/' "$P"`), [env.plan], 'a path assigned to a variable');
    assert.deepStrictEqual(planPathsIn(`P=~/.claude/plans/-x/261218-demo.html; head -5 "$P"`), [], 'a variable only read');
    assert.deepStrictEqual(planPathsIn('cp a ~/.claude/plans/-x/missing.html'), [], 'a file that does not exist');
    assert.deepStrictEqual(planPathsIn('cat ~/.claude/plans/README.html'), [], 'not inside a slug folder');
    const md = path.join(path.dirname(env.plan), '261218-old.md');
    fs.writeFileSync(md, 'x');
    assert.deepStrictEqual(planPathsIn(`cp a ${md}`), [], 'a markdown file is no plan');
  } finally {
    process.env.HOME = prev;
    process.env.USERPROFILE = prev;
    delete require.cache[require.resolve(HOOK)];
  }
});

test('prune: what nothing changed in for 30 days goes, once a day; a live plan keeps its files, the kit and top-level files stay', () => {
  const { prune, PRUNE_DAYS } = require(HOOK);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-'));
  const DAY = 24 * 3600 * 1000;
  const now = Date.now();
  const put = (rel, ageDays, body = 'x') => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
    const t = new Date(now - ageDays * DAY);
    fs.utimesSync(f, t, t);
    return f;
  };
  const age = (rel, ageDays) => { const t = new Date(now - ageDays * DAY); fs.utimesSync(path.join(root, rel), t, t); };
  try {
    put('a/old.html', PRUNE_DAYS + 1);
    put('a/old.files/f.jpg', PRUNE_DAYS + 5);
    put('a/live.html', PRUNE_DAYS - 5);
    put('a/live.files/f.jpg', PRUNE_DAYS + 5);
    put('a/old-spec/w1.md', PRUNE_DAYS + 2);
    put('a/busy/w1.md', PRUNE_DAYS + 2);
    put('a/busy/w2.md', 1);
    put('a/.plan-kit/plan.js', PRUNE_DAYS + 9);
    put('b/gone.html', PRUNE_DAYS + 3);
    put('b/.plan-kit/plan.js', PRUNE_DAYS + 9);
    put('top-level.md', PRUNE_DAYS + 40);
    fs.mkdirSync(path.join(root, 'c'));
    for (const d of ['a/old.files', 'a/live.files', 'a/old-spec', 'a/busy', 'a/.plan-kit', 'b/.plan-kit', 'a', 'b']) age(d, PRUNE_DAYS + 9);
    const gone = prune(root, now).map((p) => path.relative(root, p).split(path.sep).join('/')).sort();
    assert.deepStrictEqual(gone, ['a/old-spec', 'a/old.files', 'a/old.html', 'b', 'b/gone.html'].sort());
    const left = (d) => fs.readdirSync(path.join(root, d)).sort();
    assert.deepStrictEqual(left('a'), ['.plan-kit', 'busy', 'live.files', 'live.html']);
    assert.ok(fs.existsSync(path.join(root, 'top-level.md')), 'a file directly in the plans folder is never touched');
    assert.ok(fs.existsSync(path.join(root, 'c')), 'a folder found empty (another session just made it) stays');
    // Once a day: a second write the same day scans nothing; the next day it does.
    put('a/later.html', PRUNE_DAYS + 1);
    assert.deepStrictEqual(prune(root, now), []);
    assert.ok(fs.existsSync(path.join(root, 'a', 'later.html')));
    assert.deepStrictEqual(prune(root, now + DAY).map((p) => path.relative(root, p).split(path.sep).join('/')), ['a/later.html']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a plan write prunes the plan folders through the hook', { skip: process.platform === 'win32' }, () => {
  const env = setup(() => []);
  const plansRoot = path.join(env.home, '.claude', 'plans');
  const old = path.join(plansRoot, '-y', '261101-old.html');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, 'x');
  const t = new Date(Date.now() - 40 * 24 * 3600 * 1000);
  fs.utimesSync(old, t, t);
  fire(env, { tool_name: 'Write', tool_input: { file_path: env.plan } });
  assert.ok(!fs.existsSync(old), 'the old plan is gone');
  assert.ok(fs.existsSync(env.plan), 'the plan just written stays');
  assert.ok(fs.existsSync(path.join(plansRoot, '.pruned')));
});
