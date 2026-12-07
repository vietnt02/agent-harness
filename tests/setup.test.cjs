'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const child_process = require('node:child_process');

// Snapshot REAL_HOME before isolated-temp touches TMPDIR/TEMP/TMP.
const REAL_HOME = os.homedir();
const isWin = process.platform === 'win32';

require('./lib/isolated-temp.cjs');

const repoDir = path.resolve(__dirname, '..');
const setupScript = path.join(repoDir, 'claude', 'python', 'setup.sh');
const defaultRegKey = 'HKCU:\\Environment';

function getEnvPath() {
  for (const [k, v] of Object.entries(process.env)) {
    if (/^path$/i.test(k) && v) return v;
  }
  return '';
}

function findOnPath(names, envPath = getEnvPath()) {
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        const st = fs.statSync(candidate);
        if (!st.isFile()) continue;
        if (!isWin) fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch (err) {
        // fs.statSync / fs.accessSync throw ENOENT when absent, EACCES when non-executable, ENOTDIR when a path segment is not a directory.
        if (err && (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'ENOTDIR')) continue;
        throw err;
      }
    }
  }
  return null;
}

function probeUv() {
  const r = child_process.spawnSync('uv', ['--version'], { encoding: 'utf8' });
  if (r.error) {
    // Node child_process.spawnSync sets error.code === 'ENOENT' when executable is not found on PATH.
    if (r.error.code === 'ENOENT') return { available: false };
    throw r.error;
  }
  if (r.status !== 0) {
    throw new Error(`uv --version failed (exit ${r.status}): ${r.stderr || r.stdout}`);
  }
  return { available: true, version: (r.stdout || '').trim() };
}

function findShell() {
  if (!isWin) {
    const sh = findOnPath(['sh']);
    if (!sh) throw new Error('sh not found on PATH');
    return { sh, gitUsrBin: null };
  }
  const candidates = [
    'C:\\Program Files\\Git\\usr\\bin\\sh.exe',
    'C:\\Program Files\\Git\\bin\\sh.exe',
  ];
  const gitExe = findOnPath(['git.exe']);
  if (gitExe) {
    const gitRoot = path.resolve(path.dirname(gitExe), '..');
    candidates.unshift(path.join(gitRoot, 'usr', 'bin', 'sh.exe'));
  }
  for (const sh of candidates) {
    if (fs.existsSync(sh)) {
      const dir = path.dirname(sh);
      const usrBin = fs.existsSync(path.join(dir, 'cygpath.exe'))
        ? dir
        : path.resolve(dir, '..', 'usr', 'bin');
      return { sh, gitUsrBin: usrBin };
    }
  }
  const sh = findOnPath(['sh.exe']);
  if (!sh) throw new Error('Git Bash sh.exe not found on Windows');
  const dir = path.dirname(sh);
  const usrBin = fs.existsSync(path.join(dir, 'cygpath.exe'))
    ? dir
    : path.resolve(dir, '..', 'usr', 'bin');
  return { sh, gitUsrBin: usrBin };
}

function dirHasPython(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    // fs.readdirSync throws ENOENT when directory does not exist.
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
  return entries.some((name) => /^python3?(\.exe)?$/i.test(name));
}

function buildCleanPath(sharedDir) {
  if (!isWin) {
    const cleanBin = path.join(sharedDir, 'clean-bin');
    fs.mkdirSync(cleanBin, { recursive: true });
    const required = ['sh', 'uv', 'cat', 'dirname', 'readlink', 'uname', 'tr', 'sed', 'tail', 'mkdir', 'chmod', 'cp', 'rm'];
    const optional = ['timeout'];
    for (const tool of required) {
      const found = findOnPath([tool]);
      if (!found) throw new Error(`Required POSIX tool not found on PATH: ${tool}`);
      fs.symlinkSync(found, path.join(cleanBin, tool));
    }
    for (const tool of optional) {
      const found = findOnPath([tool]);
      if (found) fs.symlinkSync(found, path.join(cleanBin, tool));
    }
    return cleanBin;
  }

  const uvExe = findOnPath(['uv.exe']);
  if (!uvExe) throw new Error('uv.exe not found on PATH');
  let uvDir = path.dirname(uvExe);
  if (dirHasPython(uvDir)) {
    const uvOnly = path.join(sharedDir, 'uv-only-bin');
    fs.mkdirSync(uvOnly, { recursive: true });
    fs.copyFileSync(uvExe, path.join(uvOnly, 'uv.exe'));
    uvDir = uvOnly;
  }

  const { gitUsrBin } = findShell();
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const dirs = [
    uvDir,
    gitUsrBin,
    path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
    path.join(sysRoot, 'System32'),
    sysRoot,
  ].filter((d) => d && fs.existsSync(d));
  for (const d of dirs) {
    if (dirHasPython(d)) {
      throw new Error(`Unexpected python executable in clean Windows PATH dir: ${d}`);
    }
  }

  return dirs.join(path.delimiter);
}

// --- Windows Registry helpers (read and write error handling separated) ---

function readRegPath(keyPath) {
  const r = child_process.spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      [
        '$ErrorActionPreference = "Stop"',
        '$p = $env:TEST_REG_KEY',
        'if (-not (Test-Path -LiteralPath $p)) { Write-Output "MISSING_KEY"; exit 0 }',
        '$k = Get-Item -LiteralPath $p',
        '$names = @($k.GetValueNames())',
        'if ($names -notcontains "Path") { Write-Output "MISSING_VAL"; exit 0 }',
        '$val = [string]$k.GetValue("Path", "", "DoNotExpandEnvironmentNames")',
        '$kind = [string]$k.GetValueKind("Path")',
        'Write-Output ("OK|" + $kind + "|" + $val)',
      ].join('\n'),
    ],
    { encoding: 'utf8', env: { ...process.env, TEST_REG_KEY: keyPath } },
  );
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`readRegPath(${keyPath}) failed (exit ${r.status}): ${r.stderr || r.stdout}`);
  }
  const line = (r.stdout || '').trim();
  if (line === 'MISSING_KEY') return { keyExists: false, hasPath: false, kind: null, value: null };
  if (line === 'MISSING_VAL') return { keyExists: true, hasPath: false, kind: null, value: null };
  if (!line.startsWith('OK|')) {
    throw new Error(`Unexpected readRegPath output for ${keyPath}: ${line}`);
  }
  const rest = line.slice(3);
  const sep = rest.indexOf('|');
  return {
    keyExists: true,
    hasPath: true,
    kind: rest.slice(0, sep),
    value: rest.slice(sep + 1),
  };
}

function writeRegPath(keyPath, value, kind = 'ExpandString') {
  const r = child_process.spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      [
        '$ErrorActionPreference = "Stop"',
        '$p = $env:TEST_REG_KEY',
        'if (-not (Test-Path -LiteralPath $p)) { New-Item -Path $p -Force | Out-Null }',
        'New-ItemProperty -LiteralPath $p -Name Path -Value $env:TEST_REG_VAL -PropertyType $env:TEST_REG_KIND -Force | Out-Null',
      ].join('\n'),
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_REG_KEY: keyPath, TEST_REG_VAL: value, TEST_REG_KIND: kind },
    },
  );
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`writeRegPath(${keyPath}) failed (exit ${r.status}): ${r.stderr || r.stdout}`);
  }
}

function deleteRegKey(keyPath) {
  const r = child_process.spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      [
        '$ErrorActionPreference = "Stop"',
        '$p = $env:TEST_REG_KEY',
        'if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }',
      ].join('\n'),
    ],
    { encoding: 'utf8', env: { ...process.env, TEST_REG_KEY: keyPath } },
  );
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`deleteRegKey(${keyPath}) failed (exit ${r.status}): ${r.stderr || r.stdout}`);
  }
}

// --- Real user PATH / ~/.local/bin snapshot ---

function snapshotRealLocalBin() {
  const dir = path.join(REAL_HOME, '.local', 'bin');
  let entries;
  try {
    entries = fs.readdirSync(dir).sort();
  } catch (err) {
    // Node fs.readdirSync throws ENOENT when ~/.local/bin does not exist.
    if (err && err.code === 'ENOENT') return { exists: false, entries: [] };
    throw err;
  }
  const details = entries.map((name) => {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    const info = { name, isSymlink: st.isSymbolicLink(), size: st.size, mtimeMs: st.mtimeMs };
    if (name === 'python3' || name === 'python') {
      info.content = st.isSymbolicLink() ? fs.readlinkSync(full) : fs.readFileSync(full, 'utf8');
    }
    return info;
  });
  return { exists: true, entries: details };
}

function snapshotRealUserTarget() {
  return isWin ? readRegPath(defaultRegKey) : snapshotRealLocalBin();
}

// --- Test fixture helpers ---

function normPath(p) {
  if (isWin) return path.resolve(p).toLowerCase().replace(/[\\]+$/, '');
  return fs.realpathSync(p);
}

function createFakePython(dir) {
  const fakeBin = path.join(dir, 'fake-bin');
  const fakePrefix = path.join(dir, 'fake-py-prefix');
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(fakePrefix, { recursive: true });
  const fakePy = path.join(fakeBin, 'python3');
  const qPrefix = fakePrefix.replace(/'/g, "'\\''");
  const qPy = fakePy.replace(/'/g, "'\\''");
  // Write LF-only script so Git Bash sh executes it on Windows without CR errors.
  const body = `#!/bin/sh\nprintf '%s\\n' '${qPrefix}'\nprintf '%s 3.11.9\\n' '${qPy}'\n`;
  fs.writeFileSync(fakePy, body, { encoding: 'utf8', mode: 0o755 });
  return { fakeBin, fakePrefix, fakePy };
}

function buildEnv({ home, venv, pathValue, regKey, uvCacheDir, uvPythonDir }) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^path$/i.test(k)) continue;
    if (k === 'CLAUDE_PYTHON_VENV' || k === 'CLAUDE_PYTHON_PATH_KEY') continue;
    env[k] = v;
  }
  env.PATH = pathValue;
  env.HOME = home;
  if (isWin) env.USERPROFILE = home;
  env.CLAUDE_PYTHON_VENV = venv;
  env.UV_CACHE_DIR = uvCacheDir;
  env.UV_PYTHON_INSTALL_DIR = uvPythonDir;
  if (regKey) env.CLAUDE_PYTHON_PATH_KEY = regKey;
  return env;
}

function runSetup({ sh, args = [], env }) {
  const r = child_process.spawnSync(sh, [setupScript, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  if (r.error) throw r.error;
  return r;
}

function assertPythonPointsToVenv(exePath, expectedVenv) {
  const r = child_process.spawnSync(exePath, ['-c', 'import sys; print(sys.prefix)'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `${exePath} failed: ${r.stderr}`);
  const actual = (r.stdout || '').trim();
  assert.equal(normPath(actual), normPath(expectedVenv), `sys.prefix mismatch for ${exePath}`);
}

// --- Shared setup for the file ---

const uvStatus = probeUv();
const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-setup-shared-'));
const uvCacheDir = path.join(sharedDir, 'uv-cache');
const uvPythonDir = path.join(sharedDir, 'uv-python');
let cleanPath = null;
let shPath = null;

if (uvStatus.available) {
  shPath = findShell().sh;
  cleanPath = buildCleanPath(sharedDir);
}

test.after(() => {
  fs.rmSync(sharedDir, { recursive: true, force: true });
});

function withCaseSandbox(fn) {
  return async (t) => {
    if (!uvStatus.available) {
      t.skip('uv không có trên PATH');
      return;
    }
    const beforeReal = snapshotRealUserTarget();
    const caseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-setup-case-'));
    const home = path.join(caseDir, 'home');
    const venv = path.join(caseDir, 'venv');
    fs.mkdirSync(home, { recursive: true });
    const regKey = isWin ? `HKCU:\\Software\\agent-harness-test-${process.pid}` : null;
    if (isWin) deleteRegKey(regKey);
    try {
      await fn({ t, caseDir, home, venv, regKey });
      assert.deepEqual(
        snapshotRealUserTarget(),
        beforeReal,
        isWin ? 'HKCU:\\Environment Path thật bị thay đổi' : '~/.local/bin thật bị thay đổi',
      );
    } finally {
      if (isWin) deleteRegKey(regKey);
      fs.rmSync(caseDir, { recursive: true, force: true });
    }
  };
}

test('(a) PATH không có Python nào -> thay (wrapper / Path trong khoá thử)', withCaseSandbox(({ home, venv, regKey }) => {
  const res = runSetup({
    sh: shPath,
    env: buildEnv({ home, venv, pathValue: cleanPath, regKey, uvCacheDir, uvPythonDir }),
  });

  assert.equal(res.status, 0, `setup.sh failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  assert.match(res.stdout, /claude-python OK:/);
  assert.doesNotMatch(res.stdout, /Giữ Python đang có/);

  if (isWin) {
    const scriptsDir = path.join(venv, 'Scripts');
    const py3 = path.join(scriptsDir, 'python3.exe');
    assert.ok(fs.existsSync(py3), 'python3.exe must be created in venv\\Scripts');
    assertPythonPointsToVenv(py3, venv);

    const reg = readRegPath(regKey);
    assert.equal(reg.keyExists, true, 'test registry key must be created');
    assert.equal(reg.hasPath, true, 'Path value must be written to test registry key');
    const firstEntry = reg.value.split(';')[0];
    assert.equal(normPath(firstEntry), normPath(scriptsDir));
  } else {
    const binDir = path.join(home, '.local', 'bin');
    assertPythonPointsToVenv(path.join(binDir, 'python3'), venv);
    assertPythonPointsToVenv(path.join(binDir, 'python'), venv);
  }
}));

test('(b) PATH có python3 giả khác venv -> giữ, không thêm lệnh python nào, in "Giữ Python đang có", không ghi', withCaseSandbox(({ caseDir, home, venv, regKey }) => {
  const { fakeBin } = createFakePython(caseDir);
  const pathValue = [fakeBin, cleanPath].join(path.delimiter);

  const res = runSetup({
    sh: shPath,
    env: buildEnv({ home, venv, pathValue, regKey, uvCacheDir, uvPythonDir }),
  });

  assert.equal(res.status, 0, `setup.sh failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  assert.match(res.stdout, /Giữ Python đang có/);
  assert.match(res.stdout, /claude-python OK:/);
  // Keeping the machine's Python (conda, Homebrew…) adds no command at all: uv puts no python3.12 on the PATH dir.
  const userBin = path.join(home, '.local', 'bin');
  const added = fs.existsSync(userBin) ? fs.readdirSync(userBin).filter((f) => /^python/i.test(f)) : [];
  assert.deepEqual(added, [], 'no python command may be added when keeping existing Python');

  if (isWin) {
    const reg = readRegPath(regKey);
    assert.equal(reg.keyExists, false, 'test registry key must not be created when keeping existing Python');
    assert.equal(fs.existsSync(path.join(venv, 'Scripts', 'python3.exe')), false, 'python3.exe must not be created when keeping existing Python');
  } else {
    const binDir = path.join(home, '.local', 'bin');
    assert.equal(fs.existsSync(path.join(binDir, 'python3')), false, 'python3 wrapper must not be created');
    assert.equal(fs.existsSync(path.join(binDir, 'python')), false, 'python wrapper must not be created');
  }
}));

test('(c)+(d) --take-over rồi chạy lại', withCaseSandbox(async ({ t, caseDir, home, venv, regKey }) => {
  const { fakeBin } = createFakePython(caseDir);
  const pathBeforeTakeOver = [fakeBin, cleanPath].join(path.delimiter);
  const seededPath = '%USERPROFILE%\\existing-tool';
  if (isWin) writeRegPath(regKey, seededPath, 'ExpandString');

  let regAfterC = null;
  let wrapperContentsAfterC = null;
  let pathAfterTakeOver = null;

  await t.test('(c) PATH có python3 giả khác venv với --take-over -> thay', () => {
    const first = runSetup({
      sh: shPath,
      args: ['--take-over'],
      env: buildEnv({ home, venv, pathValue: pathBeforeTakeOver, regKey, uvCacheDir, uvPythonDir }),
    });

    assert.equal(first.status, 0, `setup.sh --take-over failed:\nSTDOUT:\n${first.stdout}\nSTDERR:\n${first.stderr}`);
    assert.match(first.stdout, /claude-python OK:/);
    assert.doesNotMatch(first.stdout, /Giữ Python đang có/);

    if (isWin) {
      const scriptsDir = path.join(venv, 'Scripts');
      const py3 = path.join(scriptsDir, 'python3.exe');
      assert.ok(fs.existsSync(py3), 'python3.exe must exist after --take-over');
      assertPythonPointsToVenv(py3, venv);

      regAfterC = readRegPath(regKey);
      assert.equal(regAfterC.hasPath, true);
      assert.equal(regAfterC.kind, 'ExpandString', 'Path kind must stay ExpandString');
      const parts = regAfterC.value.split(';');
      assert.equal(normPath(parts[0]), normPath(scriptsDir));
      assert.equal(parts[1], seededPath, 'existing unexpanded %VAR% entry must be preserved');
      pathAfterTakeOver = [parts[0], fakeBin, cleanPath].join(path.delimiter);
    } else {
      const binDir = path.join(home, '.local', 'bin');
      assertPythonPointsToVenv(path.join(binDir, 'python3'), venv);
      assertPythonPointsToVenv(path.join(binDir, 'python'), venv);
      wrapperContentsAfterC = {
        python3: fs.readFileSync(path.join(binDir, 'python3'), 'utf8'),
        python: fs.readFileSync(path.join(binDir, 'python'), 'utf8'),
      };
      pathAfterTakeOver = [binDir, fakeBin, cleanPath].join(path.delimiter);
    }
  });

  await t.test('(d) chạy lại sau (c) -> không hỏi, kết quả như cũ, giữ package người dùng tự thêm', () => {
    // A package the user added to the shared venv (an installed distribution uv did not put there).
    const venvPy = isWin ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python3');
    const pl = child_process.spawnSync(venvPy, ['-c', 'import sysconfig; print(sysconfig.get_paths()["purelib"])'], { encoding: 'utf8' });
    assert.equal(pl.status, 0, `venv python failed: ${pl.error || pl.stderr}`);
    const purelib = pl.stdout.trim();
    assert.ok(purelib, 'venv purelib');
    const info = path.join(purelib, 'user_added_pkg-0.1.dist-info');
    fs.mkdirSync(info, { recursive: true });
    fs.writeFileSync(path.join(purelib, 'user_added_pkg.py'), 'X = 1\n');
    fs.writeFileSync(path.join(info, 'METADATA'), 'Metadata-Version: 2.1\nName: user-added-pkg\nVersion: 0.1\n');
    fs.writeFileSync(path.join(info, 'INSTALLER'), 'pip\n');
    fs.writeFileSync(path.join(info, 'RECORD'), 'user_added_pkg.py,,\nuser_added_pkg-0.1.dist-info/METADATA,,\nuser_added_pkg-0.1.dist-info/INSTALLER,,\nuser_added_pkg-0.1.dist-info/RECORD,,\n');
    const second = runSetup({
      sh: shPath,
      env: buildEnv({ home, venv, pathValue: pathAfterTakeOver, regKey, uvCacheDir, uvPythonDir }),
    });

    assert.equal(second.status, 0, `second setup.sh failed:\nSTDOUT:\n${second.stdout}\nSTDERR:\n${second.stderr}`);
    assert.match(second.stdout, /claude-python OK:/);
    assert.doesNotMatch(second.stdout, /Máy đã có Python/);
    assert.doesNotMatch(second.stdout, /Giữ Python đang có/);
    assert.equal(child_process.spawnSync(venvPy, ['-c', 'import user_added_pkg'], { encoding: 'utf8' }).status, 0,
      'a package the user added to the shared venv survives a rerun');

    if (isWin) {
      assert.doesNotMatch(second.stdout, /old user PATH/);
      assert.deepEqual(readRegPath(regKey), regAfterC, 'registry Path must remain unchanged on idempotent re-run');
    } else {
      const binDir = path.join(home, '.local', 'bin');
      assert.deepEqual(
        {
          python3: fs.readFileSync(path.join(binDir, 'python3'), 'utf8'),
          python: fs.readFileSync(path.join(binDir, 'python'), 'utf8'),
        },
        wrapperContentsAfterC,
      );
      assertPythonPointsToVenv(path.join(binDir, 'python3'), venv);
      assertPythonPointsToVenv(path.join(binDir, 'python'), venv);
    }
  });
}));
