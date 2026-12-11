'use strict';

// missing-tool-guard: a command calling a common tool the machine lacks is blocked before it can return a
// misleading empty result; a command that only names the tool, or has another way, passes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/isolated-temp.cjs');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'claude', 'hooks', 'missing-tool-guard.cjs');
const { findMissing, fromPowerShell } = require(HOOK);
const none = () => false;

test('missing-tool-guard: the program of each simple command is what counts', () => {
  const cases = [
    // The command agy ran on the Mac (2026-12-11): the missing rg came back as "no match".
    ['rg -i "wifi|wi-fi" knowledge/ docs/ README.md 2>/dev/null || true', 'rg'],
    ['cd repo && rg wifi', 'rg'],
    ['cat a.md | rg wifi', 'rg'],
    ['n=$(rg -c wifi a.md)', 'rg'],
    ['FOO=1 sudo rg wifi', 'rg'],
    ['git ls-files | xargs -I{} rg wifi {}', 'rg'],
    ['find . -name "*.md" -exec rg wifi {} \;', 'rg'],
    ["bash -c 'rg wifi'", 'rg'],
    ['timeout 5 ls', 'timeout'],
    ['rg wifi || echo none', 'rg'],
    ['rg wifi; grep wifi a.md', 'rg'],
    ['grep "rg wifi" a.md', null],
    ['git commit -m "use rg && jq"', null],
    ["cat > a.txt <<'EOF'\nrg wifi\nEOF", null],
    ['ssh host "rg wifi"', null],
    ["ssh host bash -s <<'EOF'\ndocker ps\nEOF", null],
    ['wsl docker ps', null],
    ['./bin/rg wifi', null],
    ['rg wifi || grep -rn wifi .', null],
    ['command -v rg', null],
    ['if command -v rg >/dev/null; then rg wifi; else grep wifi; fi', null],
    ['uv --version', null],
    ['brew install ripgrep && rg wifi', null],
    ['export PATH="$HOME/x:$PATH"; rg wifi', null],
    ['for t in rg fd jq; do command -v $t; done', null],
  ];
  for (const [command, want] of cases) assert.equal(findMissing(command, none), want, command);
  assert.equal(findMissing('rg wifi | jq .', (name) => name === 'rg'), 'jq', 'a tool that is there passes');
});

test('missing-tool-guard: PowerShell commands are read as PowerShell', () => {
  const cases = [
    ['rg wifi docs\\ 2>$null', 'rg'],
    ['$hits = rg wifi', 'rg'],
    ['Get-ChildItem | ForEach-Object { rg wifi $_ }', 'rg'],
    ['if (Get-Command rg -ErrorAction SilentlyContinue) { rg wifi }', null],
    ['Select-String -Pattern "rg wifi" a.md', null],
    ["$s = @'\nrg wifi\n'@", null],
    ['git commit -m "use `"rg && jq`""', null],
    ['$t = "rg"; Get-Command $t', null],
  ];
  for (const [command, want] of cases) assert.equal(findMissing(fromPowerShell(command), none), want, command);
});

test('missing-tool-guard: the hook holds a call once, and knows a tool Claude\'s Bash defines itself', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-tool-'));
  try {
    fs.mkdirSync(path.join(tmp, '.claude', 'shell-snapshots'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.claude', 'shell-snapshots', 'snapshot-bash-1.sh'), 'if true; then\n  function ag {\n  command x\n  }\nfi\n');
    fs.mkdirSync(path.join(tmp, 'bin'));
    fs.writeFileSync(path.join(tmp, 'bin', process.platform === 'win32' ? 'duckdb.exe' : 'duckdb'), '');
    const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'), TMPDIR: tmp, TEMP: tmp, TMP: tmp };
    for (const k of Object.keys(env)) if (/^path$/i.test(k)) delete env[k];
    env.PATH = path.join(tmp, 'bin');
    const run = (tool_name, command) => spawnSync(process.execPath, [HOOK], { encoding: 'utf8', env,
      input: JSON.stringify({ session_id: 's', tool_name, tool_input: { command } }) });
    const first = run('Bash', 'gtimeout 5 ls || true');
    assert.equal(first.status, 2);
    assert.match(first.stderr, /`gtimeout` is not installed/);
    assert.equal(run('Bash', 'gtimeout 5 ls || true').status, 0, 'the same command again passes');
    assert.equal(run('Bash', 'duckdb a.db').status, 0, 'a tool on PATH');
    assert.equal(run('Bash', 'ag wifi').status, 0, 'a function of Claude\'s Bash');
    assert.equal(run('PowerShell', 'ag wifi').status, 2, 'PowerShell has no such function');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
