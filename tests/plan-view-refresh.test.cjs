'use strict';
/**
 * plan-view-refresh.cjs: after a plan is written, the Orca tab showing that plan's page gets the rebuilt page
 * by its page id; a tab showing another page is never touched; no tab, no Orca or a failing Orca leaves the
 * write alone (exit 0, no output). Orca is a fake script logging its calls; HOME is a temp dir.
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
const PLAN = fs.readFileSync(path.join(__dirname, 'fixtures', 'view', 'numbered.md'), 'utf8');
const HTML_PLAN = fs.readFileSync(path.join(__dirname, 'fixtures', 'view', 'staged.html'), 'utf8');

// A temp HOME with one plan, a page folder, and a fake orca that answers `tab list` with `tabs` and logs argv.
function setup(tabs, { fail = false, html = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pvr-'));
  const plan = path.join(home, '.claude', 'plans', '-x', `261218-demo.${html ? 'html' : 'md'}`);
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, html ? HTML_PLAN : PLAN);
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

test('the tab showing this plan gets the rebuilt page by its page id; web pages and other plans are left alone', { skip: process.platform === 'win32' }, () => {
  const env = setup((pages) => {
    // A web page of the same name, listed first, whose path is a folder the hook could write to.
    const web = { browserPageId: 'p-web', worktreeId: 'w1::/x', url: `https://example.com${pages}/plan-261218-demo-0000.html` };
    // A page of another plan with the same basename (another folder): its meta names that plan.
    const twinPage = path.join(pages, 'twin', 'plan-261218-demo-1111.html');
    fs.mkdirSync(path.dirname(twinPage));
    fs.writeFileSync(twinPage, '<!doctype html><meta name="plan-source" content="/elsewhere/261218-demo.md">');
    return [web,
      { browserPageId: 'p-twin', worktreeId: 'w1::/x', url: url(twinPage) },
      { browserPageId: 'p-plan', worktreeId: 'w1::/x', url: url(path.join(pages, 'plan-261218-demo-0000.html')) },
      { browserPageId: 'p-other', worktreeId: 'w1::/x', url: url(path.join(pages, 'plan-261218-other-0000.html')) }];
  });
  const r = fire(env, { tool_name: 'Edit', tool_input: { file_path: env.plan } });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
  const gotos = calls(env).filter((a) => a[0] === 'goto');
  assert.deepStrictEqual(gotos.map((a) => arg(a, '--page')), ['p-plan'], JSON.stringify(calls(env)));
  assert.strictEqual(arg(gotos[0], '--worktree'), 'id:w1::/x');
  assert.strictEqual(arg(gotos[0], '--expect-url'), url(path.join(env.pages, 'plan-261218-demo-0000.html')), 'loads only if the tab still shows that page');
  const page = decodeURIComponent(new URL(arg(gotos[0], '--url')).pathname);
  assert.match(page, /\/pages\/plan-261218-demo-[0-9a-f]{4}\.html$/, 'rebuilt into the folder the tab reads from');
  assert.ok(fs.existsSync(page));
  assert.ok(fs.readFileSync(page, 'utf8').includes(`<meta name="plan-source" content="${env.plan}">`));
  assert.deepStrictEqual(fs.readdirSync(env.pages).filter((f) => f.endsWith('.tmp')), [], 'no torn snapshot left');
});

test('an HTML plan: the tab showing that very file is reloaded by its page id, nothing is built; other tabs are left alone', { skip: process.platform === 'win32' }, () => {
  const env = setup((pages) => [
    // A web page whose path is the plan's: not the plan.
    { browserPageId: 'p-web', worktreeId: 'w1::/x', url: `https://example.com${pages}/../.claude/plans/-x/261218-demo.html` },
    { browserPageId: 'p-other', worktreeId: 'w1::/x', url: url(path.join(pages, '261218-demo.html')) },
    { browserPageId: 'p-plan', worktreeId: 'w1::/x', url: `${url(path.join(pages, '..', '.claude', 'plans', '-x', '261218-demo.html'))}#p3` },
  ], { html: true });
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
  const env = setup((pages) => [{ browserPageId: 'p1', url: url(path.join(pages, 'plan-261218-demo-0000.html')) }]);
  fire(env, { tool_name: 'Bash', tool_input: { command: 'sed -i "" "s/x/y/" ~/.claude/plans/-x/261218-demo.md' } });
  assert.strictEqual(calls(env).filter((a) => a[0] === 'goto').length, 1);
  const before = calls(env).length;
  fire(env, { tool_name: 'Bash', tool_input: { command: 'ls ~/.claude/plans' } });
  fire(env, { tool_name: 'Bash', tool_input: { command: 'cat ~/.claude/plans/-x/261218-demo.md' } });
  fire(env, { tool_name: 'Bash', tool_input: { command: 'node ~/.claude/scripts/view.cjs plan ~/.claude/plans/-x/261218-demo.md' } });
  fire(env, { tool_name: 'Edit', tool_input: { file_path: path.join(env.home, 'notes.md') } });
  assert.strictEqual(calls(env).length, before, 'no Orca call for writes that are not a plan');
});

test('no tab for the plan, a failing Orca, or no Orca at all: silent, exit 0', { skip: process.platform === 'win32' }, () => {
  const none = setup(() => []);
  let r = fire(none, { tool_name: 'Write', tool_input: { file_path: none.plan } });
  assert.deepStrictEqual([r.status, r.stdout, calls(none).filter((a) => a[0] === 'goto').length], [0, '', 0]);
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
  const env = setup((pages) => [{ browserPageId: 'p1', url: url(path.join(pages, 'plan-261218-demo-0000.html')) }]);
  const bridge = path.join(__dirname, '..', 'agy', 'claude-hook-bridge.cjs');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [bridge, 'PostToolUse'], {
    input: JSON.stringify({ conversationId: 'agy-pvr', toolCall: { name: 'replace_file_content', args: { TargetFile: env.plan } } }),
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, HOME: env.home, USERPROFILE: env.home, PLAN_VIEW_ORCA: env.bin } });
  const ms = Date.now() - t0;
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(calls(env).filter((a) => a[0] === 'goto').map((a) => arg(a, '--page')), ['p1']);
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
    const { planPathsIn, tabsFor } = require(HOOK);
    assert.deepStrictEqual(planPathsIn(`cat > ~/.claude/plans/-x/261218-demo.md <<EOF`), [env.plan]);
    assert.deepStrictEqual(planPathsIn(`python3 x.py "$HOME/.claude/plans/-x/261218-demo.md"`), [env.plan]);
    assert.deepStrictEqual(planPathsIn(`cp a ${env.plan}`), [env.plan]);
    assert.deepStrictEqual(planPathsIn(`P=~/.claude/plans/-x/261218-demo.md; sed -i '' 's/^status: draft$/status: approved/' "$P"`), [env.plan], 'a path assigned to a variable');
    assert.deepStrictEqual(planPathsIn(`P=~/.claude/plans/-x/261218-demo.md; head -5 "$P"`), [], 'a variable only read');
    assert.deepStrictEqual(planPathsIn('cp a ~/.claude/plans/-x/missing.md'), [], 'a file that does not exist');
    assert.deepStrictEqual(planPathsIn('cat ~/.claude/plans/README.md'), [], 'not inside a slug folder');
    const tabs = [{ url: 'file:///a/plan-261218-demo-1a2b.html' }, { url: 'file:///a/plan-261218-demo-x-1a2b.html' }, { url: 'file:///a/plan-261218-demo.html' }];
    assert.deepStrictEqual(tabsFor(tabs, env.plan).map((t) => t.url), ['file:///a/plan-261218-demo-1a2b.html']);
  } finally {
    process.env.HOME = prev;
    process.env.USERPROFILE = prev;
    delete require.cache[require.resolve(HOOK)];
  }
});
