'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const CORE = path.resolve(__dirname, '..', 'core');
const SERVER = path.join(CORE, 'scripts', 'plan-server.cjs');
const HOOK = path.join(CORE, 'hooks', 'plan-run-answer.cjs');
const SESSION = '11111111-2222-3333-4444-555555555555';
const page = (status) => `<!--\n---\nstatus: ${status}\nsession: ${SESSION}\n---\n-->\n<!doctype html><p>plan</p>`;

function call(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => {
      let t = '';
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve({ status: res.statusCode, text: t }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const firstLine = (child) => new Promise((resolve, reject) => {
  let t = '';
  child.stdout.on('data', (c) => { t += c; if (t.includes('\n')) resolve(t.split('\n')[0].trim()); });
  child.on('exit', () => reject(new Error(`exited: ${t}`)));
});
const ended = (child) => new Promise((resolve) => { let t = ''; child.stdout.on('data', (c) => (t += c)); child.on('exit', () => resolve(t)); });

// A home with one plan of this session, a server on it, and helpers that act as the page does.
async function withPlan(fn, { args = [], status = 'draft' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-server-')));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'proj');
  const dir = path.join(home, '.claude', 'plans', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  const tmp = path.join(root, 'tmp');
  for (const d of [dir, cwd, tmp, path.join(dir, 'p.files')]) fs.mkdirSync(d, { recursive: true });
  const plan = path.join(dir, 'p.html');
  fs.writeFileSync(plan, page(status));
  fs.writeFileSync(path.join(dir, 'other.html'), 'secret');
  fs.writeFileSync(path.join(dir, 'p.files', 'a.svg'), '<svg/>');
  const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
  const kids = [];
  const run = (...a) => { const c = spawn(process.execPath, [SERVER, ...a], { env }); kids.push(c); return c; };
  const server = run('serve', plan, ...args);
  try {
    const url = await firstLine(server);
    const base = url.slice(0, url.lastIndexOf('/'));
    const origin = new URL(url).origin;
    const send = async (o, headers = {}) => call(`${base}/send`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ version: JSON.parse((await call(`${base}/state`)).text).version, ...o }),
    });
    const ask = (question, session = SESSION) => {
      const input = { questions: [{ question, header: 'Plan', options: [{ label: 'Chạy' }, { label: 'Chưa' }], multiSelect: false }] };
      const r = spawnSync(process.execPath, [HOOK], { env, cwd, encoding: 'utf8', input: JSON.stringify({ tool_name: 'AskUserQuestion', tool_input: input, session_id: session, cwd }) });
      assert.equal(r.status, 0);
      return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
    };
    await fn({ plan, url, base, origin, send, ask, run, server });
  } finally {
    for (const k of kids) k.kill();
    await new Promise((r) => setTimeout(r, 50));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('serves only the plan, its kit and its own assets, and only to a request that knows the key', () => withPlan(async ({ url, base, origin }) => {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{16}\/p\.html$/);
  assert.equal((await call(url)).status, 200);
  assert.equal((await call(`${base}/.plan-kit/plan.js`)).status, 200);
  assert.equal((await call(`${base}/p.files/a.svg`)).status, 200);
  for (const bad of [`${base}/other.html`, `${base}/p.files/..%2Fother.html`, `${base}/.plan-kit/..%2Fplan-server.cjs`, `${origin}/p.html`]) {
    assert.equal((await call(bad)).status, 404, bad);
  }
  assert.equal((await call(url, { headers: { host: 'evil.test' } })).status, 404);
}));

test('an answer sent from the page ends the waiting command with the text', () => withPlan(async ({ plan, send, run }) => {
  const out = ended(run('wait', plan));
  assert.equal((await send({ text: '1. thứ Hai 8:00\nÝ khác: đổi giờ' })).status, 200);
  const text = await out;
  assert.match(text, /TRẢ LỜI \(từ 127\.0\.0\.1/);
  assert.match(text, /1\. thứ Hai 8:00\nÝ khác: đổi giờ/);
  assert.doesNotMatch(text, /AskUserQuestion/);
}));

test('refuses another site, a plan version the user has not seen, and an approval of an approved plan', async () => {
  await withPlan(async ({ send, ask }) => {
    assert.equal((await send({ text: 'x' }, { origin: 'http://evil.test' })).status, 404);
    assert.equal((await send({ text: 'x' }, { 'content-type': 'text/plain' })).status, 404);
    assert.equal((await send({ run: true, version: 1 })).status, 409);
    assert.equal(ask('Chạy plan p.html?'), null);
  });
  await withPlan(async ({ send }) => assert.equal((await send({ run: true })).status, 409), { status: 'approved' });
});

test('a machine not named in --allow reads the page but answers nothing', () => withPlan(async ({ url, send, ask }) => {
  assert.equal((await call(url)).status, 200);
  assert.equal((await send({ text: 'x', run: true })).status, 403);
  assert.equal(ask('Chạy plan p.html?'), null);
}, { args: ['--allow', '203.0.113.9'] }));

test('the Run switch answers "Chạy plan …?" once, for this session and the version the user saw', () => withPlan(async ({ plan, send, ask, run }) => {
  assert.equal(ask('Chạy plan p.html?'), null, 'no click: the question goes to the user');
  const out = ended(run('wait', plan));
  assert.equal((await send({ run: true })).status, 200);
  assert.match(await out, /BẬT CÔNG TẮC CHẠY[\s\S]*Chạy plan p\.html\?/);
  assert.equal(ask('Xoá hết nhé?'), null);
  assert.equal(ask('Chạy plan other.html?'), null);
  assert.equal(ask('Chạy plan p.html?', 'another-session'), null);
  const got = ask('Chạy plan p.html?');
  assert.equal(got.permissionDecision, 'allow');
  assert.deepEqual(got.updatedInput.answers, { 'Chạy plan p.html?': 'Chạy' });
  assert.equal(got.updatedInput.questions.length, 1);
  assert.equal(ask('Chạy plan p.html?'), null, 'one click approves once');

  assert.equal((await send({ run: true })).status, 200);
  fs.appendFileSync(plan, '<p>thêm một bước</p>');
  assert.equal(ask('Chạy plan p.html?'), null, 'the plan changed after the click');
}));

test('serving the same plan again gives the same link', () => withPlan(async ({ plan, url, server, run }) => {
  const gone = new Promise((r) => server.on('exit', r));
  server.kill();
  await gone;
  assert.equal(await firstLine(run('serve', plan)), url);
}));
