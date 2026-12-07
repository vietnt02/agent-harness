'use strict';
// ntv-test § 3 names scripts/mutate.py as the mutation route for Python: it must run on every OS the
// harness installs on (it once stopped on Windows at POSIX-only signals before any mutant ran).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PY = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import pytest'], { encoding: 'utf8' }).status === 0);
const SCRIPT = path.join(__dirname, '..', 'claude', 'skills', 'ntv-test', 'scripts', 'mutate.py');

test('mutate.py: runs mutants on a small module and reports them', { skip: !PY && 'no python with pytest' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-'));
  try {
    const copy = path.join(dir, 'copy');
    fs.mkdirSync(path.join(copy, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(copy, 'm.py'), 'def f(a, b):\n    if a > b:\n        return a - b\n    return 0\n');
    fs.writeFileSync(path.join(copy, 'tests', 'test_m.py'), 'from m import f\n\ndef test_f():\n    assert f(3, 1) == 2\n    assert f(1, 3) == 0\n');
    const out = path.join(dir, 'out.json');
    const r = spawnSync(PY, ['-I', SCRIPT, copy, out, '--module', 'm.py', '--tests', 'tests/test_m.py', '--confirm-tests', 'tests/', '--python', PY], { encoding: 'utf8', timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.ok(res.mutants.length > 0);
    assert.ok(res.mutants.every((m) => m.result === 'killed'), JSON.stringify(res.mutants));
    // A red suite on the copy (a dependency it lacks) stops before any mutant, naming the dependency.
    fs.writeFileSync(path.join(copy, 'tests', 'test_dep.py'), 'import not_installed_dep\n');
    const red = spawnSync(PY, ['-I', SCRIPT, copy, out, '--module', 'm.py', '--tests', 'tests/test_m.py', '--confirm-tests', 'tests/', '--python', PY], { encoding: 'utf8', timeout: 120000 });
    assert.notEqual(red.status, 0);
    assert.match(red.stderr, /dependencies/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The copy and runs of the cases below: a module with Vietnamese text (read as UTF-8 whatever the
// locale), a repo with a symlink (`AGENTS.md` -> `CLAUDE.md`, which tar cannot make on Windows).
const runPy = (args, opts = {}) => spawnSync(PY, ['-I', SCRIPT, ...args, '--python', PY], { encoding: 'utf8', timeout: 180000, ...opts });
function smallCopy(dir, { body, tests } = {}) {
  const copy = path.join(dir, 'copy');
  fs.mkdirSync(path.join(copy, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(copy, 'm.py'), body || '"""Gửi lại thông báo khi số tiền vượt hạn mức."""\n\ndef f(a, b):\n    if a > b:\n        return a - b  # chênh lệch\n    return 0\n');
  for (const [name, text] of Object.entries(tests || { 'test_m.py': 'from m import f\n\ndef test_f():\n    assert f(3, 1) == 2\n    assert f(1, 3) == 0\n' }))
    fs.writeFileSync(path.join(copy, 'tests', name), text);
  return copy;
}
const strip = (mutants) => mutants.map(({ secs, ...m }) => m);

test('mutate.py: a module with Vietnamese text, values with a CRLF tail, and parallel lanes give the same results', { skip: !PY && 'no python with pytest' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-utf8-'));
  try {
    const copy = smallCopy(dir);
    const before = fs.readFileSync(path.join(copy, 'm.py'));
    const out1 = path.join(dir, 'one.json');
    const out2 = path.join(dir, 'two.json');
    const r1 = runPy([copy, out1, '--module', 'm.py\r', '--tests', 'tests/test_m.py\r', '--jobs', '1'], { env: { ...process.env, PYTHONUTF8: '0', LC_ALL: 'C' } });
    assert.equal(r1.status, 0, r1.stderr);
    const r2 = runPy([copy, out2, '--module', 'm.py', '--tests', 'tests/test_m.py', '--jobs', '3']);
    assert.equal(r2.status, 0, r2.stderr);
    const [a, b] = [out1, out2].map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).mutants);
    assert.ok(a.length > 0 && a.every((m) => m.result === 'killed'), JSON.stringify(a));
    assert.deepEqual(strip(b), strip(a));
    assert.ok(before.equals(fs.readFileSync(path.join(copy, 'm.py'))), 'the module is restored byte for byte');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('mutate-lane')), [], 'lane copies are removed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mutate.py: --archive makes the copy, a symlink it cannot make becomes a copy of its target', { skip: !PY && 'no python with pytest' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-archive-'));
  try {
    const repo = smallCopy(dir);
    fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# luật\n');
    const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.symlinks=true', ...args], { encoding: 'utf8' });
    git('init', '-q');
    // A symlink blob in the tree, made the same way on every OS (no symlink on disk needed).
    const blob = spawnSync('git', ['-C', repo, 'hash-object', '-w', '--stdin'], { input: 'CLAUDE.md', encoding: 'utf8' }).stdout.trim();
    git('update-index', '--add', '--cacheinfo', `120000,${blob},AGENTS.md`);
    git('add', 'm.py', 'CLAUDE.md', 'tests');
    assert.equal(git('commit', '-qm', 'x').status, 0);
    const copy = path.join(dir, 'made');
    const r = runPy([copy, path.join(dir, 'o.json'), '--archive', repo, 'HEAD', '--module', 'm.py', '--tests', 'tests/test_m.py']);
    assert.equal(r.status, 0, r.stderr);
    // git may turn line ends to CRLF on checkout (core.autocrlf): the link holds what its target holds.
    assert.equal(fs.readFileSync(path.join(copy, 'AGENTS.md'), 'utf8'), fs.readFileSync(path.join(copy, 'CLAUDE.md'), 'utf8'));
    assert.match(fs.readFileSync(path.join(copy, 'AGENTS.md'), 'utf8'), /^# luật\r?\n$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mutate.py: a run past --mem-mb, a confirm run that times out, and a stopped run are never results', { skip: !PY && 'no python with pytest' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-unmeasured-'));
  try {
    // Memory: a test that holds 400 MB stops the baseline with --mem-mb 100, naming the cap.
    const hog = smallCopy(path.join(dir, 'hog'), { tests: { 'test_m.py': 'import time\nfrom m import f\n\ndef test_f():\n    x = bytearray(400 * 1024 * 1024)\n    time.sleep(3)\n    assert f(3, 1) == 2\n' } });
    const mem = runPy([hog, path.join(dir, 'h.json'), '--module', 'm.py', '--tests', 'tests/test_m.py', '--mem-mb', '100']);
    assert.notEqual(mem.status, 0);
    assert.match(mem.stderr, /--mem-mb 100/);
    // Timeout: a survivor whose confirm run hangs is unconfirmed, not survived.
    const slow = smallCopy(path.join(dir, 'slow'), {
      body: 'def f(x):\n    return x\n',
      tests: { 'test_a.py': 'from m import f\n\ndef test_a():\n    f(1)\n', 'test_b.py': 'import time\nfrom m import f\n\ndef test_b():\n    if f(5) != 5:\n        time.sleep(60)\n' },
    });
    const out = path.join(dir, 's.json');
    const r = runPy([slow, out, '--module', 'm.py', '--tests', 'tests/test_a.py', '--confirm-tests', 'tests/', '--timeout', '8']);
    assert.equal(r.status, 0, r.stderr);
    const ms = JSON.parse(fs.readFileSync(out, 'utf8')).mutants;
    assert.ok(ms.length > 0 && ms.every((m) => m.result === 'unconfirmed' && m.confirm === 'timeout'), JSON.stringify(ms));
    assert.match(r.stdout, /not measured \(timeout\)/);
    // A run stopped mid-mutant left the original beside a mutated module: the next run restores it.
    const copy = smallCopy(path.join(dir, 'stopped'));
    const original = fs.readFileSync(path.join(copy, 'm.py'));
    fs.writeFileSync(path.join(copy, 'm.py.mutate-orig'), original);
    fs.writeFileSync(path.join(copy, 'm.py'), 'def f(a, b):\n    return None\n');
    const again = runPy([copy, path.join(dir, 'a.json'), '--module', 'm.py', '--tests', 'tests/test_m.py']);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stderr, /restored m\.py/);
    assert.ok(original.equals(fs.readFileSync(path.join(copy, 'm.py'))));
    assert.equal(fs.existsSync(path.join(copy, 'm.py.mutate-orig')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mutate.py: a confirming suite slower than --timeout still runs; one past --confirm-timeout stops, naming it', { skip: !PY && 'no python with pytest' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-confirm-'));
  try {
    // The confirming set is the whole suite, slower than the narrow --tests the cap was set for.
    const tests = { 'test_a.py': 'from m import f\n\ndef test_a():\n    f(1)\n', 'test_slow.py': 'import time\nfrom m import f\n\ndef test_slow():\n    time.sleep(4)\n    assert f(5) == 5\n' };
    const copy = smallCopy(path.join(dir, 'ok'), { body: 'def f(x):\n    return x\n', tests });
    const out = path.join(dir, 'o.json');
    const r = runPy([copy, out, '--module', 'm.py', '--tests', 'tests/test_a.py', '--confirm-tests', 'tests/', '--timeout', '2']);
    assert.equal(r.status, 0, r.stderr);
    const ms = JSON.parse(fs.readFileSync(out, 'utf8')).mutants;
    assert.ok(ms.length > 0 && ms.every((m) => m.result === 'killed_elsewhere'), JSON.stringify(ms));
    // A suite that hangs on the unmutated module still stops, at its own cap.
    const hang = smallCopy(path.join(dir, 'hang'), { body: 'def f(x):\n    return x\n', tests: { ...tests, 'test_slow.py': 'import time\n\ndef test_slow():\n    time.sleep(60)\n' } });
    const h = runPy([hang, path.join(dir, 'h.json'), '--module', 'm.py', '--tests', 'tests/test_a.py', '--confirm-tests', 'tests/', '--timeout', '2', '--confirm-timeout', '3']);
    assert.notEqual(h.status, 0);
    assert.match(h.stderr, /raise --confirm-timeout/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mutate.py: lanes that import the first copy fall back to one at a time; a BOM module runs', { skip: !PY && 'no python with pytest' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-lanes-'));
  try {
    // Like an editable install: the tests import the module from the first copy's absolute path.
    const copy = path.join(dir, 'copy');
    smallCopy(dir, { tests: { 'test_m.py': `import sys\nsys.path.insert(0, ${JSON.stringify(copy)})\nfrom m import f\n\ndef test_f():\n    assert f(3, 1) == 2\n    assert f(1, 3) == 0\n` } });
    const [o1, o3] = [path.join(dir, 'one.json'), path.join(dir, 'three.json')];
    assert.equal(runPy([copy, o1, '--module', 'm.py', '--tests', 'tests/test_m.py']).status, 0);
    const r3 = runPy([copy, o3, '--module', 'm.py', '--tests', 'tests/test_m.py', '--jobs', '3']);
    assert.equal(r3.status, 0, r3.stderr);
    assert.match(r3.stderr, /running one at a time/);
    const [a, b] = [o1, o3].map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).mutants);
    assert.deepEqual(strip(b), strip(a));
    const bom = smallCopy(path.join(dir, 'bom'));
    const text = fs.readFileSync(path.join(bom, 'm.py'));
    fs.writeFileSync(path.join(bom, 'm.py'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), text]));
    const before = fs.readFileSync(path.join(bom, 'm.py'));
    const r = runPy([bom, path.join(dir, 'b.json'), '--module', 'm.py', '--tests', 'tests/test_m.py']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(before.equals(fs.readFileSync(path.join(bom, 'm.py'))), 'the BOM comes back');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mutate.py: no mutant equal to the original; --tables adds mapping and string mutants', { skip: !PY && 'no python with pytest' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-tables-'));
  try {
    const body = 'E = {1: ("Conflict", "order_locked"), 2: ("Gone", "x")}\n\ndef h(s):\n    return s == "ok"\n\ndef f():\n    return None\n';
    const tests = { 'test_m.py': 'from m import E, h, f\n\ndef test_m():\n    assert E[1] == ("Conflict", "order_locked")\n    assert h("ok") and not h("no")\n    assert f() is None\n' };
    const kinds = (extra) => {
      const copy = smallCopy(path.join(dir, `run${extra.length}`), { body, tests });
      const out = path.join(dir, `out${extra.length}.json`);
      const r = runPy([copy, out, '--module', 'm.py', '--tests', 'tests/test_m.py', ...extra]);
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(fs.readFileSync(out, 'utf8')).mutants;
    };
    const plain = kinds([]);
    assert.ok(!plain.some((m) => m.code.startsWith('return None')), '`return None` -> `return None` is no mutant');
    assert.ok(!plain.some((m) => m.kind === 'dict_value' || m.kind === 'str_change'), 'tables only with the flag');
    const tables = kinds(['--tables']).map((m) => m.kind);
    assert.ok(tables.includes('dict_value') && tables.includes('str_change'), JSON.stringify(tables));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
