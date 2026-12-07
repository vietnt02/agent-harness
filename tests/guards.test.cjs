'use strict';

// The guards and the agy status line run on machines without AgentKit: their decisions on the calls of
// guard-cases.cjs (AgentKit's answers), and no file of the repo loading AgentKit's libraries.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/isolated-temp.cjs');
const { execFileSync, spawnSync } = require('child_process');

const repo = path.join(__dirname, '..');
const lib = (name) => require(path.join(repo, 'claude', 'hooks', 'lib', name));
const cases = require('./guard-cases.cjs');

test('secret-paths: secret files and the commands naming them, as AgentKit decides', () => {
  const { checkPrivacy } = lib('secret-paths.cjs');
  for (const [toolName, toolInput, want] of cases.privacy) {
    const got = checkPrivacy({ toolName, toolInput }).blocked ? 'block' : 'allow';
    assert.equal(got, want, `${toolName} ${JSON.stringify(toolInput)}`);
  }
});

test('secret-paths: a command it cannot read is blocked as unreadable', () => {
  const { checkPrivacy } = lib('secret-paths.cjs');
  const deep = Array.from({ length: 10 }).reduce((s) => `bash -c ${JSON.stringify(s)}`, 'ls');
  assert.equal(checkPrivacy({ toolName: 'Bash', toolInput: { command: deep } }).uninspectable, true);
  assert.equal(checkPrivacy({ toolName: 'PowerShell', toolInput: { command: 'pwsh -EncodedCommand !!' } }).uninspectable, true);
  const enc = Buffer.from('Get-Content .env', 'utf16le').toString('base64');
  assert.equal(checkPrivacy({ toolName: 'PowerShell', toolInput: { command: `powershell -enc ${enc}` } }).blocked, true, 'an encoded command is decoded');
});

test('scout-paths: heavy folders and broad globs, as AgentKit decides', () => {
  const { checkScoutBlock } = lib('scout-paths.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-'));
  try {
    for (const [toolName, toolInput, want, ckignore] of cases.scout) {
      const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
      if (ckignore) fs.writeFileSync(path.join(dir, '.ckignore'), ckignore);
      const r = checkScoutBlock({ toolName, toolInput, options: { claudeDir: dir, cwd: tmp, projectConfigDirName: '.claude' } });
      assert.equal(r.blocked && !r.isAllowedCommand ? 'block' : 'allow', want, `${toolName} ${JSON.stringify(toolInput)}${ckignore ? ' (ckignore)' : ''}`);
    }
    // A repo's own .ckignore adds to the machine's.
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    fs.mkdirSync(path.join(proj, '.claude'));
    fs.writeFileSync(path.join(proj, '.claude', '.ckignore'), 'generated\n');
    const r = checkScoutBlock({ toolName: 'Bash', toolInput: { command: 'ls generated' }, options: { claudeDir: path.join(tmp, 'none'), cwd: proj, projectConfigDirName: '.claude' } });
    assert.equal(r.blocked, true);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('secret-file-guard: a Windows path to a dotenv is read as one', () => {
  const guard = require(path.join(repo, 'claude', 'hooks', 'secret-file-guard.cjs'));
  const judge = (tool_name, command) => guard.judge({ tool_name, tool_input: { command }, cwd: os.tmpdir() }, { userTexts: () => [] }).deny;
  assert.equal(judge('PowerShell', 'Get-Content .\\.env.local'), true);
  assert.equal(judge('PowerShell', 'Get-Content apps\\web\\.env.production'), true);
  assert.equal(judge('Bash', 'type .\\.env.production'), true);
  assert.equal(judge('Bash', 'grep -n "\\.env" src/a.ts'), false, 'an escaped dot in a pattern is no path');
});

test('kit-parity: differing decisions and changed kit code are reported; no kit is no problem', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-parity-'));
  const run = (...args) => spawnSync(process.execPath, [path.join(repo, 'tools', 'kit-parity.cjs'), ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  try {
    let r = run();
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /không có AgentKit/);
    const kitLib = path.join(home, '.claude', 'hooks', 'lib');
    fs.mkdirSync(kitLib, { recursive: true });
    // A stand-in kit that blocks nothing: every call the harness blocks differs.
    fs.writeFileSync(path.join(kitLib, 'privacy-checker.cjs'), 'module.exports = { checkPrivacy: () => ({ blocked: false }) };');
    fs.writeFileSync(path.join(kitLib, 'scout-checker.cjs'), 'module.exports = { checkScoutBlock: () => ({ blocked: false }) };');
    fs.writeFileSync(path.join(kitLib, 'secret-keywords.cjs'), 'module.exports = { containsSecretKeyword: () => false };');
    assert.equal(run('--accept').status, 0);
    r = run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /LỆCH privacy Read \{"file_path":".env"\}: kit=allow harness=block/);
    assert.doesNotMatch(r.stdout, /ĐỔI/);
    fs.appendFileSync(path.join(kitLib, 'scout-checker.cjs'), '\n// new rule\n');
    r = run();
    assert.match(r.stdout, /ĐỔI lib\/scout-checker.cjs/);
    assert.match(r.stdout, /\+\/\/ new rule/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('secret-mentions: a message talking about a secret', () => {
  const { containsSecretKeyword } = lib('secret-mentions.cjs');
  for (const [text, want] of cases.keywords) assert.equal(containsSecretKeyword(text), want, JSON.stringify(text));
});

test('no file of the repo loads AgentKit libraries', () => {
  const files = execFileSync('git', ['ls-files', '*.cjs'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean)
    .filter((f) => f !== 'tools/kit-parity.cjs');
  const kit = /require\([^)]*(privacy-checker|scout-checker|secret-keywords|command-wrappers|ck-config-utils|colors|statusline-string-utils)\.cjs/;
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(repo, f), 'utf8'), kit, f);
});

test('statusline-agy: 1-3 lines Orca reads as ready, effort said once, Node modules only', () => {
  const script = path.join(repo, 'agy', 'statusline-agy.cjs');
  const run = (input) => spawnSync(process.execPath, [script], { input, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  // agy's `types.StatusLineData`: every key below is a json tag in agy 1.5.25's own binary (read on TEBO
  // 2026-12-07: display_name, effort, current_dir, context_window_size, current_usage, input_tokens,
  // remaining_fraction, reset_in_seconds, tool_confirmation_pending). The model name has the form agy prints
  // in its banner ("Gemini 4 Hydrogen (High)", a real worker's banner in nudges.test.cjs). Assumed (giả
  // định): the nesting the script reads, and the quota bucket name `gemini-5h`; no stdin capture yet.
  const payload = {
    model: { display_name: 'Gemini 4 Neon (High)', effort: 'high' },
    workspace: { current_dir: os.tmpdir() },
    context_window: { context_window_size: 1000000, current_usage: { input_tokens: 120000 } },
    quota: { 'gemini-5h': { remaining_fraction: 0.78, reset_in_seconds: 7200 } },
    tool_confirmation_pending: true,
  };
  for (const p of [payload, { ...payload, model: { display_name: 'Gemini 4 Neon', effort: 'high' } }, { workspace: { current_dir: os.tmpdir() } }]) {
    const lines = run(JSON.stringify(p)).stdout.split('\n').filter(Boolean);
    assert.ok(lines.length >= 1 && lines.length <= 3, lines.join(' | '));
    for (const l of lines) {
      assert.doesNotMatch(l, /──|esc to cancel|for shortcuts/);
      assert.doesNotMatch(l, /\S · (low|medium|high|xhigh)\b/i, l);
    }
  }
  const first = run(JSON.stringify(payload)).stdout;
  assert.match(first, /Gemini 4 Neon \(High\)/);
  assert.doesNotMatch(first, /\(High\) \(high\)/i, 'effort already in the name is not repeated');
  assert.match(run(JSON.stringify({ ...payload, model: { display_name: 'Gemini 4 Neon', effort: 'high' } })).stdout, /Gemini 4 Neon \(high\)/);
  assert.match(run('not json').stdout, /^📁 /, 'unreadable input: the fallback line');
  const src = fs.readFileSync(script, 'utf8');
  const required = [...src.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  for (const r of required) assert.ok(require('module').builtinModules.includes(r.replace(/^node:/, '')), r);
});
