'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/isolated-temp.cjs');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'claude', 'scripts', 'paired-exec.cjs');

function makeFakeOrca(dir, scenario) {
  const fake = path.join(dir, 'fake-orca.cjs');
  const log = path.join(dir, 'calls.jsonl');
  const code = `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const stateFile = ${JSON.stringify(path.join(dir, 'state.json'))};
const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const scenario = ${JSON.stringify(scenario)};

if (args[0] === 'terminal' && args[1] === 'create') {
  const cmd = val('--command') || '';
  const m = /__PX_BEGIN_([a-zA-Z0-9]+)__/.exec(cmd);
  const nonce = m ? m[1] : 'missing';
  fs.writeFileSync(stateFile, JSON.stringify({ nonce, handle: 'term_fake_42' }));
  process.stdout.write(JSON.stringify({ ok: true, result: { terminal: { handle: 'term_fake_42' } } }));
  process.exit(0);
}

if (args[0] === 'terminal' && args[1] === 'read') {
  const { nonce, handle } = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const cursor = val('--cursor');
  let term;
  if (scenario === 'paged300') {
    const all = [
      '$ echo __PX_BEGIN_' + nonce + '__; seq 1 300; echo __PX_END_' + nonce + '__ $?',
      '__PX_BEGIN_' + nonce + '__',
      ...Array.from({ length: 300 }, (_, i) => String(i + 1)),
      '__PX_END_' + nonce + '__ 0',
    ];
    if (cursor === null) {
      term = { handle, status: 'running', tail: all.slice(-50), truncated: false, limited: true, oldestCursor: '0', nextCursor: String(all.length), latestCursor: String(all.length) };
    } else if (cursor === '0') {
      term = { handle, status: 'running', tail: all.slice(0, 100), truncated: false, limited: true, oldestCursor: '0', nextCursor: '100', latestCursor: String(all.length) };
    } else if (cursor === '100') {
      term = { handle, status: 'running', tail: all.slice(100, 200), truncated: false, limited: true, oldestCursor: '0', nextCursor: '200', latestCursor: String(all.length) };
    } else {
      term = { handle, status: 'running', tail: all.slice(200), truncated: false, limited: false, oldestCursor: '0', nextCursor: String(all.length), latestCursor: String(all.length) };
    }
  } else if (scenario === 'exit5') {
    term = { handle, status: 'running', tail: ['__PX_BEGIN_' + nonce + '__', 'err line', '__PX_END_' + nonce + '__ 5'], truncated: false, limited: false, oldestCursor: '0', nextCursor: '3', latestCursor: '3' };
  } else if (scenario === 'timeout') {
    term = { handle, status: 'running', tail: ['__PX_BEGIN_' + nonce + '__', 'still working'], truncated: false, limited: false, oldestCursor: '0', nextCursor: '2', latestCursor: '2' };
  } else if (scenario === 'noNewline') {
    term = { handle, status: 'running', tail: ['__PX_BEGIN_' + nonce + '__', 'x__PX_END_' + nonce + '__ 0'], truncated: false, limited: false, nextCursor: '2' };
  } else if (scenario === 'limitedNoCursor') {
    term = { handle, status: 'running', tail: ['299', '__PX_END_' + nonce + '__ 0'], truncated: false, limited: true, nextCursor: '301' };
  } else if (scenario === 'truncated') {
    term = { handle, status: 'running', tail: ['299', '300', '__PX_END_' + nonce + '__ 0'], truncated: true, limited: false, oldestCursor: '299', nextCursor: '302', latestCursor: '302' };
  }
  process.stdout.write(JSON.stringify({ ok: true, result: { terminal: term } }));
  process.exit(0);
}

if (args[0] === 'terminal' && args[1] === 'close') {
  process.stdout.write(JSON.stringify({ ok: true, result: { close: { handle: val('--terminal') } } }));
  process.exit(0);
}
process.exit(1);
`;
  fs.writeFileSync(fake, code);
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { fake, calls };
}

test('paired-exec: collects 300 lines across 3 limited pages, propagates exit code, handles timeout and truncation', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'px-test-'));
  try {
    // 1. 300 lines across 3 limited pages, default --shell git-bash
    const d1 = path.join(tmp, 's1');
    fs.mkdirSync(d1);
    const o1 = makeFakeOrca(d1, 'paged300');
    const r1 = spawnSync(process.execPath, [SCRIPT, '--environment', 'tebo', '--worktree', 'path:C:/w', '--command', 'seq 1 300', '--title', 'PX'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_BIN: o1.fake },
    });
    assert.equal(r1.status, 0, r1.stderr);
    const lines = r1.stdout.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.equal(lines.length, 300);
    assert.deepEqual(lines.slice(0, 3), ['1', '2', '3']);
    assert.deepEqual(lines.slice(-3), ['298', '299', '300']);
    const c1 = o1.calls();
    assert.ok(c1[0].includes('--shell') && c1[0][c1[0].indexOf('--shell') + 1] === 'git-bash', 'defaults to --shell git-bash');
    assert.ok(c1.some((a) => a[0] === 'terminal' && a[1] === 'close'), 'closes terminal after END');

    // 2. Non-zero exit code (5) and --shell default omits --shell
    const d2 = path.join(tmp, 's2');
    fs.mkdirSync(d2);
    const o2 = makeFakeOrca(d2, 'exit5');
    const r2 = spawnSync(process.execPath, [SCRIPT, '--environment', 'mac', '--worktree', 'active', '--command', 'exit 5', '--shell', 'default'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_BIN: o2.fake },
    });
    assert.equal(r2.status, 5, r2.stderr);
    assert.equal(r2.stdout, 'err line\n');
    assert.ok(!o2.calls()[0].includes('--shell'), '--shell default omits --shell');

    // 3. Timeout without END -> exit 124, handle on stderr, no terminal close
    const d3 = path.join(tmp, 's3');
    fs.mkdirSync(d3);
    const o3 = makeFakeOrca(d3, 'timeout');
    const r3 = spawnSync(process.execPath, [SCRIPT, '--environment', 'tebo', '--worktree', 'active', '--command', 'sleep 99', '--timeout', '1'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_BIN: o3.fake },
    });
    assert.equal(r3.status, 124, r3.stderr);
    assert.match(r3.stderr, /term_fake_42/);
    assert.ok(!o3.calls().some((a) => a[0] === 'terminal' && a[1] === 'close'), 'does not close terminal on timeout');

    // 4. Truncated output -> prints remaining lines, warns on stderr, exits 3
    const d4 = path.join(tmp, 's4');
    fs.mkdirSync(d4);
    const o4 = makeFakeOrca(d4, 'truncated');
    const r4 = spawnSync(process.execPath, [SCRIPT, '--environment', 'tebo', '--worktree', 'active', '--command', 'seq 1 300'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_BIN: o4.fake },
    });
    assert.equal(r4.status, 3, r4.stderr);
    assert.equal(r4.stdout, '299\n300\n');
    assert.match(r4.stderr, /output cũ đã mất/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('paired-exec: marker after output with no final newline; limited page with no cursor counts as lost output', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'px-test-'));
  try {
    const run = (scenario) => {
      const d = path.join(tmp, scenario);
      fs.mkdirSync(d);
      const o = makeFakeOrca(d, scenario);
      return spawnSync(process.execPath, [SCRIPT, '--environment', 'e', '--worktree', 'active', '--command', "printf 'x'"], {
        encoding: 'utf8', env: { ...process.env, ORCA_BIN: o.fake },
      });
    };
    const a = run('noNewline');
    assert.equal(a.status, 0, a.stderr);
    assert.equal(a.stdout, 'x\n');
    const b = run('limitedNoCursor');
    assert.equal(b.status, 3, b.stderr);
    assert.match(b.stderr, /output cũ đã mất/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('paired-exec: the wrapped command reaches the END marker in a real shell after exit, a trailing comment or quotes', (t) => {
  if (spawnSync('bash', ['-c', 'true']).status !== 0) return t.skip('no bash');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'px-test-'));
  try {
    const cases = [['exit 5', 5, ''], ['echo hi # note', 0, 'hi'], ["echo 'a b'; echo it\\'s", 0, "a b\nit's"]];
    for (const [command, code, out] of cases) {
      const d = fs.mkdtempSync(path.join(tmp, 'c-'));
      const o = makeFakeOrca(d, 'timeout');
      spawnSync(process.execPath, [SCRIPT, '--environment', 'e', '--worktree', 'active', '--command', command, '--timeout', '1'], {
        encoding: 'utf8', env: { ...process.env, ORCA_BIN: o.fake },
      });
      const create = o.calls().find((x) => x[1] === 'create');
      const wrapped = create[create.indexOf('--command') + 1];
      const r = spawnSync('bash', ['-c', wrapped], { encoding: 'utf8' });
      const lines = r.stdout.trimEnd().split('\n');
      assert.match(lines[lines.length - 1], new RegExp(`__PX_END_[a-f0-9]+__ ${code}$`), command);
      assert.equal(lines.slice(1, -1).join('\n'), out, command);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
