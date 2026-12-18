'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'secret-guard.cjs');

function runHook(payload, tmpDir) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tmpDir, TEMP: tmpDir, TMP: tmpDir },
  });
}

test('secret-guard is self-contained (no secret-paths.cjs / AgentKit)', () => {
  const src = fs.readFileSync(HOOK, 'utf8');
  assert.doesNotMatch(src, /require\([^)]*secret-paths/);
  assert.doesNotMatch(src, /require\([^)]*(agentkit|privacy-block)/i);
});

test('secret-guard blocks Read/Edit/Grep(content) on secret files, allows Write and safe files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-test-'));
  try {
    for (const f of ['.env', '.env.local', 'prod.env', 'credentials.json', 'credentials-aws.json', 'server.pem', 'id_rsa', 'id_ed25519', 'id_ed25519_work']) {
      assert.equal(runHook({ tool_name: 'Read', tool_input: { file_path: `/fake/${f}` } }, tmp).status, 2, `should block Read ${f}`);
      assert.equal(runHook({ tool_name: 'Edit', tool_input: { file_path: `/fake/${f}` } }, tmp).status, 2, `should block Edit ${f}`);
      assert.equal(runHook({ tool_name: 'Grep', tool_input: { path: `/fake/${f}`, output_mode: 'content', pattern: 'a' } }, tmp).status, 2, `should block Grep ${f}`);
    }
    for (const f of ['id_rsa.pub', 'id_ed25519.pub', '.env.example', '.env.sample', '.env.template', 'credentials.md', 'app.js']) {
      assert.equal(runHook({ tool_name: 'Read', tool_input: { file_path: `/fake/${f}` } }, tmp).status, 0, `should allow Read ${f}`);
    }
    assert.equal(runHook({ tool_name: 'Write', tool_input: { file_path: '/fake/.env', content: 'A=1' } }, tmp).status, 0);
    assert.equal(runHook({ tool_name: 'Grep', tool_input: { path: '/fake/.env', output_mode: 'files_with_matches', pattern: 'A' } }, tmp).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-guard blocks shell printers, bare printenv/env, unfiltered docker inspect; allows safe usages', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-test-'));
  try {
    const mustBlock = [
      'cat .env',
      'less .env.production',
      'head -n 5 prod.env',
      'tail credentials-prod.json',
      'bat server.pem',
      "sed -n '1,10p' id_rsa",
      "awk '{print}' id_ed25519",
      "grep 'TOKEN' .env",
      'cat < .env',
      'printenv',
      'env',
      'docker inspect mycontainer',
      "docker inspect mycontainer --format '{{json .Config.Env}}'",
      "docker inspect mycontainer --format '{{json .}}'",
      'ssh vps_demo docker inspect redis-box',
    ];
    for (const cmd of mustBlock) {
      const r = runHook({ tool_name: 'Bash', tool_input: { command: cmd } }, tmp);
      assert.equal(r.status, 2, `expected block for "${cmd}", got exit ${r.status}`);
    }

    const mustAllow = [
      'source .env',
      '. ./.env',
      'node --env-file=.env app.js',
      'test -f .env',
      "grep -q '^API_KEY=' .env",
      "grep -c '^API_KEY=' .env",
      "grep -l 'API_KEY' .env",
      "grep -o '^[A-Z_]*=' .env",
      'echo ${API_KEY:+x}',
      "sed -i 's/a/b/' .env",
      'cat .env > /dev/null',
      'cat id_ed25519.pub',
      'cat .env.example',
      'printenv HOME',
      'env FOO=bar node app.js',
      "docker inspect mycontainer --format '{{.State.Status}}'",
      "docker inspect mycontainer --format '{{range .Config.Env}}{{println (index (split . \"=\") 0)}}{{end}}'",
      'docker inspect mycontainer | sha256sum',
    ];
    for (const cmd of mustAllow) {
      const r = runHook({ tool_name: 'Bash', tool_input: { command: cmd } }, tmp);
      assert.equal(r.status, 0, `expected allow for "${cmd}", got stderr: ${r.stderr}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-guard holds raw Lark chat/mail reads once (block-once), allows redirect, redact-secrets, --help', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-lark-'));
  try {
    const sid = `lark-sess-${Date.now()}`;
    const rawCmd = 'lark-cli im +chat-messages-list --chat-id oc_1';
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: rawCmd }, session_id: sid }, tmp).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: rawCmd }, session_id: sid }, tmp).status, 0);

    const mailCmd = 'lark-cli mail +messages --limit 5';
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: mailCmd }, session_id: `${sid}-m` }, tmp).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: `${mailCmd} > /tmp/out.json` }, session_id: `${sid}-r` }, tmp).status, 0);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: `${rawCmd} | node redact-secrets.cjs` }, session_id: `${sid}-p` }, tmp).status, 0);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'lark-cli im +chat-messages-list --help' }, session_id: `${sid}-h` }, tmp).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-guard allows explicit # secret-ok quote matching user prompt in transcript', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-ok-'));
  try {
    const tx = path.join(tmp, 'tx.jsonl');
    fs.writeFileSync(tx, JSON.stringify({ type: 'user', message: { content: 'in cho xem biến môi trường file .env giúp' } }) + '\n');
    const okCmd = 'cat .env # secret-ok: "in cho xem biến môi trường"';
    const badCmd = 'cat .env # secret-ok: "lời bịa không có trong transcript"';
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: okCmd }, transcript_path: tx }, tmp).status, 0);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: badCmd }, transcript_path: tx }, tmp).status, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('secret-guard review fixes: .exe suffixes, key-only grep/awk, and Grep glob targeting secret files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-rev-'));
  try {
    // Key-only listing patterns allowed.
    for (const cmd of [
      "grep -o '^[^=]*=' .env",
      "awk -F= '{print $1}' .env",
      "awk -F = '{print $1}' .env",
    ]) {
      assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: cmd } }, tmp).status, 0, `expected allow for "${cmd}"`);
    }
    // Non-key-only variants still blocked.
    for (const cmd of [
      "grep -o '^[^=]*=.*' .env",
      "awk -F= '{print $0}' .env",
      "awk -F= '{print $2}' .env",
      "awk -F: '{print $1}' .env",
    ]) {
      assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: cmd } }, tmp).status, 2, `expected block for "${cmd}"`);
    }
    // Windows .exe suffixes blocked like bare names.
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'docker.exe inspect box' } }, tmp).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'lark-cli.exe im +chat-messages-list --chat-id oc_1' }, session_id: `sec-exe-lark-${Date.now()}` }, tmp).status, 2);
    // Grep with output_mode: content and glob targeting secret file blocked.
    for (const glob of ['.env', '**/.env', '.env.*', '*.env', '*.pem', 'credentials*.json', 'id_rsa*', '{.env,README.md}']) {
      assert.equal(runHook({ tool_name: 'Grep', tool_input: { path: tmp, glob, output_mode: 'content', pattern: '.' } }, tmp).status, 2, `should block Grep glob=${glob}`);
    }
    for (const glob of ['!.env', '*.js', '*.json', '*.env.example', 'id_rsa.pub']) {
      assert.equal(runHook({ tool_name: 'Grep', tool_input: { path: tmp, glob, output_mode: 'content', pattern: '.' } }, tmp).status, 0, `should allow Grep glob=${glob}`);
    }
    assert.equal(runHook({ tool_name: 'Grep', tool_input: { path: tmp, glob: '.env', output_mode: 'files_with_matches', pattern: '.' } }, tmp).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
