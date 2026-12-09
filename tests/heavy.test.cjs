'use strict';
/**
 * heavy.cjs: heavy commands from different worktrees take turns in N shared slots, in order of arrival; commands from one
 * worktree share its slot; a slot whose holder died is taken back; the command's exit code comes back
 * unchanged, and a stopped wrapper stops its command and frees the slot. Every run uses a temp slot
 * dir and a temp log, never the machine's real ones.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/isolated-temp.cjs');
const { spawn } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'claude', 'scripts', 'heavy.cjs');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A child that records its start and end (ms) in <log>/<name>.json after holding for `ms`.
const hold = (log, name, ms) => [process.execPath, '-e',
  `const fs=require('fs');const s=Date.now();setTimeout(function(){fs.writeFileSync(${JSON.stringify(path.join(log, `${name}.json`))},JSON.stringify({s:s,e:Date.now()}))},${ms})`];
// A child that writes its pid to <file>, then waits long enough to be killed.
const linger = (file) => [process.execPath, '-e',
  `require('fs').writeFileSync(${JSON.stringify(file)},String(process.pid));setTimeout(function(){},60000)`];

function run(cwd, slotsDir, slots, cmd, env = {}) {
  return spawn(process.execPath, [SCRIPT, '--', ...cmd], {
    cwd,
    env: { ...process.env, HEAVY_SLOTS_DIR: slotsDir, HEAVY_SLOTS: String(slots), HEAVY_POLL_MS: '50', ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}
const stderrOf = (child) => {
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  return () => err;
};
const done = (child) => new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
const span = (log, name) => JSON.parse(fs.readFileSync(path.join(log, `${name}.json`), 'utf8'));
const overlap = (a, b) => a.s < b.e && b.s < a.e;
const slotFiles = (dir) => fs.readdirSync(dir).filter((f) => f.startsWith('slot-'));
async function waitFor(file, ms = 10000) {
  const end = Date.now() + ms;
  while (!fs.existsSync(file)) {
    if (Date.now() > end) throw new Error(`${file} never appeared`);
    await sleep(25);
  }
  return Number(fs.readFileSync(file, 'utf8'));
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

test('one slot: commands from two worktrees run one after the other', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const a = run(tmp('heavy-wt-a-'), slots, 1, hold(log, 'a', 400));
  const b = run(tmp('heavy-wt-b-'), slots, 1, hold(log, 'b', 400));
  const [ra, rb] = await Promise.all([done(a), done(b)]);
  assert.deepEqual([ra.code, rb.code], [0, 0]);
  assert.equal(overlap(span(log, 'a'), span(log, 'b')), false);
  assert.deepEqual(slotFiles(slots), []);
});

test('two slots: commands from two worktrees run together', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const a = run(tmp('heavy-wt-a-'), slots, 2, hold(log, 'a', 1500));
  const b = run(tmp('heavy-wt-b-'), slots, 2, hold(log, 'b', 1500));
  await Promise.all([done(a), done(b)]);
  assert.equal(overlap(span(log, 'a'), span(log, 'b')), true);
  assert.deepEqual(slotFiles(slots), []);
});

test('two slots: a third worktree waits until one of them ends', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const a = run(tmp('heavy-wt-a-'), slots, 2, hold(log, 'a', 1500));
  const b = run(tmp('heavy-wt-b-'), slots, 2, hold(log, 'b', 1500));
  await sleep(500);
  const c = run(tmp('heavy-wt-c-'), slots, 2, hold(log, 'c', 50));
  await Promise.all([done(a), done(b), done(c)]);
  const [sa, sb, sc] = ['a', 'b', 'c'].map((n) => span(log, n));
  assert.ok(sc.s >= Math.min(sa.e, sb.e), 'a third command ran while both slots were held');
  assert.deepEqual(slotFiles(slots), []);
});

test('one worktree shares its slot: its second heavy command does not wait', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const wt = tmp('heavy-wt-');
  const a = run(wt, slots, 1, hold(log, 'a', 1500));
  const b = run(wt, slots, 1, hold(log, 'b', 1500));
  await Promise.all([done(a), done(b)]);
  assert.equal(overlap(span(log, 'a'), span(log, 'b')), true);
  assert.deepEqual(slotFiles(slots), []);
});

test('a slot whose holder was killed is taken back', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const pidFile = path.join(log, 'child.pid');
  const a = run(tmp('heavy-wt-a-'), slots, 1, linger(pidFile));
  const childPid = await waitFor(pidFile);
  // 'exit', not 'close': the command still holds the killed wrapper's stderr pipe until it is killed too.
  const aExit = new Promise((resolve) => a.on('exit', resolve));
  a.kill('SIGKILL');
  await aExit;
  // On Windows the command dies with its wrapper (libuv's job object); elsewhere it outlives it.
  try { process.kill(childPid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  assert.equal(slotFiles(slots).length, 1, 'the killed wrapper left its slot behind');
  const t0 = Date.now();
  const r = await done(run(tmp('heavy-wt-b-'), slots, 1, hold(log, 'b', 50)));
  assert.equal(r.code, 0);
  assert.ok(Date.now() - t0 < 5000, 'the dead holder kept the slot');
  assert.deepEqual(slotFiles(slots), []);
});

test('a fresh lock is waited for; one left by a dead process is taken over', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const lock = path.join(slots, '.lock');
  fs.mkdirSync(lock);
  const a = run(tmp('heavy-wt-'), slots, 1, hold(log, 'a', 50));
  await sleep(600);
  assert.equal(fs.existsSync(path.join(log, 'a.json')), false, 'it ran while another process held the lock');
  fs.rmdirSync(lock);
  assert.equal((await done(a)).code, 0);
  fs.mkdirSync(lock);
  const old = (Date.now() - 60000) / 1000;
  fs.utimesSync(lock, old, old);
  const t0 = Date.now();
  assert.equal((await done(run(tmp('heavy-wt-'), slots, 1, hold(log, 'b', 50)))).code, 0);
  assert.ok(Date.now() - t0 < 5000, 'a stale lock was waited on');
});

test("the command's exit code comes back and its slot is freed", { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const r = await done(run(tmp('heavy-wt-'), slots, 1, [process.execPath, '-e', 'process.exit(3)']));
  assert.equal(r.code, 3);
  assert.deepEqual(slotFiles(slots), []);
});

test('no usable slot dir: the command still runs, without a slot', { timeout: 20000 }, async () => {
  const file = path.join(tmp('heavy-ro-'), 'not-a-dir');
  fs.writeFileSync(file, '');
  const child = spawn(process.execPath, [SCRIPT, '--', process.execPath, '-e', 'process.exit(4)'], {
    cwd: tmp('heavy-wt-'),
    env: { ...process.env, HEAVY_SLOTS_DIR: path.join(file, 'slots'), HEAVY_SLOTS: '1', HEAVY_POLL_MS: '50' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const r = await done(child);
  assert.equal(r.code, 4);
  assert.match(err, /running without a slot/);
});

test('a waiter gives up after HEAVY_MAX_WAIT and runs without a slot', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const a = run(tmp('heavy-wt-a-'), slots, 1, hold(log, 'a', 4000));
  await sleep(500);
  const b = run(tmp('heavy-wt-b-'), slots, 1, hold(log, 'b', 50), { HEAVY_MAX_WAIT: '1' });
  const err = stderrOf(b);
  const rb = await done(b);
  await done(a);
  assert.equal(rb.code, 0);
  assert.ok(span(log, 'b').s < span(log, 'a').e, 'it kept waiting past HEAVY_MAX_WAIT');
  assert.match(err(), /running without a slot/);
  assert.deepEqual(slotFiles(slots), []);
});

test('a waiter says it is still waiting every HEAVY_NOTE_EVERY seconds, naming the holder', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const holder = tmp('heavy-wt-holder-');
  const a = run(holder, slots, 1, hold(log, 'a', 2600));
  await sleep(300);
  const b = run(tmp('heavy-wt-b-'), slots, 1, hold(log, 'b', 50), { HEAVY_NOTE_EVERY: '1' });
  const err = stderrOf(b);
  await Promise.all([done(a), done(b)]);
  const notes = err().split('\n').filter((l) => /still waiting/.test(l));
  assert.ok(notes.length >= 1, `no "still waiting" line in:\n${err()}`);
  assert.ok(notes.every((l) => l.includes(path.basename(holder))), 'a note does not name the holder');
});

test('npm runs through it as named, on every platform', { timeout: 60000 }, async () => {
  const slots = tmp('heavy-slots-');
  const child = spawn(process.execPath, [SCRIPT, '--', 'npm', '--version'], {
    cwd: tmp('heavy-wt-'),
    env: { ...process.env, HEAVY_SLOTS_DIR: slots, HEAVY_SLOTS: '1', HEAVY_POLL_MS: '50' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const r = await done(child);
  assert.equal(r.code, 0, `npm --version exited ${r.code}`);
  assert.match(out.trim(), /^\d+\.\d+\.\d+/);
  assert.deepEqual(slotFiles(slots), []);
});


test('a free slot goes to the oldest waiter, never to a later arrival', { timeout: 30000 }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const a = run(tmp('heavy-wt-a-'), slots, 1, hold(log, 'a', 1500));
  await sleep(300);
  // b polls slowly, c fast: without a queue c would take the slot a frees.
  const b = run(tmp('heavy-wt-b-'), slots, 1, hold(log, 'b', 300), { HEAVY_POLL_MS: '700' });
  const errB = stderrOf(b);
  const end = Date.now() + 10000;
  while (!/waiting for a slot/.test(errB())) {
    if (Date.now() > end) throw new Error('b never waited');
    await sleep(20);
  }
  const c = run(tmp('heavy-wt-c-'), slots, 1, hold(log, 'c', 300), { HEAVY_POLL_MS: '10' });
  const codes = (await Promise.all([done(a), done(b), done(c)])).map((r) => r.code);
  assert.deepEqual(codes, [0, 0, 0]);
  assert.ok(span(log, 'b').s < span(log, 'c').s, 'the later arrival ran first');
  assert.ok(span(log, 'a').e <= span(log, 'b').s, 'b ran while a held the only slot');
  assert.deepEqual(fs.readdirSync(slots).filter((f) => f.startsWith('wait-')), []);
});

test('the ticket of a waiter that died blocks no one', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const dead = spawn(process.execPath, ['-e', '0']);
  await done(dead);
  fs.writeFileSync(path.join(slots, `wait-${dead.pid}.json`), JSON.stringify({ pid: dead.pid, key: 'gone', since: 1 }));
  const t = Date.now();
  const r = await done(run(tmp('heavy-wt-'), slots, 1, [process.execPath, '-e', '0']));
  assert.equal(r.code, 0);
  assert.ok(Date.now() - t < 5000, 'waited behind a dead ticket');
  assert.deepEqual(fs.readdirSync(slots).filter((f) => f.startsWith('wait-')), []);
});

test('a ticket not rewritten for a minute (a live pid that is no waiter) holds no place', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  fs.writeFileSync(path.join(slots, `wait-${process.pid}.json`), JSON.stringify({ pid: process.pid, key: 'reused', since: 1, seen: 1 }));
  const t = Date.now();
  const r = await done(run(tmp('heavy-wt-'), slots, 1, [process.execPath, '-e', '0']));
  assert.equal(r.code, 0);
  assert.ok(Date.now() - t < 5000, 'waited behind a stale ticket');
});

test('with no HEAVY_SLOTS the slot count follows the machine RAM: 8 GB kept, 4 GB a slot, at least 1', { timeout: 60000 }, async () => {
  // The machine's RAM as heavy.cjs reads it (os.totalmem), set by a preload so each size is fixed.
  const preload = path.join(tmp('heavy-ram-'), 'ram.cjs');
  fs.writeFileSync(preload, "require('os').totalmem = () => Number(process.env.FAKE_RAM_GB) * 2 ** 30;\n");
  // Every slot held by this live test process: the waiter's own note names the count ("n/n held").
  // 14 GB tells an 8 GB reserve from a 6 GB one, 15 GB from a 7 GB one (both give 2 there).
  for (const [gb, slots] of [[16, 2], [32, 6], [8, 1], [14, 1], [15, 1]]) {
    const dir = tmp('heavy-slots-');
    for (let i = 0; i < slots; i += 1) {
      fs.writeFileSync(path.join(dir, `slot-${i}.json`), JSON.stringify({ key: `other-${i}`, root: `/other-${i}`, holders: [{ pid: process.pid, since: Date.now() }] }));
    }
    const env = { ...process.env, HEAVY_SLOTS_DIR: dir, HEAVY_POLL_MS: '50', HEAVY_MAX_WAIT: '1', FAKE_RAM_GB: String(gb), NODE_OPTIONS: `--require ${JSON.stringify(preload)}` };
    delete env.HEAVY_SLOTS;
    const child = spawn(process.execPath, [SCRIPT, '--', process.execPath, '-e', '0'], { cwd: tmp('heavy-wt-'), env, stdio: ['ignore', 'ignore', 'pipe'] });
    const err = stderrOf(child);
    const r = await done(child);
    assert.equal(r.code, 0);
    assert.match(err(), new RegExp(`\\(${slots}/${slots} held`), `${gb} GB`);
  }
});
test('a missing command fails with 127 and frees its slot', { timeout: 20000 }, async () => {
  const slots = tmp('heavy-slots-');
  const r = await done(run(tmp('heavy-wt-'), slots, 1, ['heavy-no-such-command-x']));
  assert.equal(r.code, 127);
  assert.deepEqual(slotFiles(slots), []);
});

test('a stopped wrapper stops its command and frees the slot', { timeout: 20000, skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const slots = tmp('heavy-slots-');
  const log = tmp('heavy-log-');
  const pidFile = path.join(log, 'child.pid');
  const a = run(tmp('heavy-wt-'), slots, 1, linger(pidFile));
  const childPid = await waitFor(pidFile);
  const aDone = done(a);
  a.kill('SIGTERM');
  const r = await aDone;
  assert.equal(r.code, 128 + os.constants.signals.SIGTERM);
  await sleep(100);
  assert.equal(alive(childPid), false, 'the command outlived its wrapper');
  assert.deepEqual(slotFiles(slots), []);
});

test('a heavy run writes no log: nothing under the home folder, nothing beside the slots', { timeout: 20000 }, async () => {
  const home = tmp('heavy-home-');
  const slots = tmp('heavy-slots-');
  const env = { ...process.env, HOME: home, USERPROFILE: home, HEAVY_SLOTS_DIR: slots, HEAVY_SLOTS: '1', HEAVY_POLL_MS: '50' };
  delete env.HEAVY_LOG;
  const r = await done(spawn(process.execPath, [SCRIPT, '--', process.execPath, '-e', '0'], { cwd: tmp('heavy-wt-'), env, stdio: 'ignore' }));
  assert.equal(r.code, 0);
  assert.deepEqual(fs.readdirSync(home), []);
  assert.deepEqual(fs.readdirSync(slots).filter((f) => f.includes('log')), []);
});
