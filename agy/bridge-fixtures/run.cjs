#!/usr/bin/env node
/**
 * Replays real agy hook payloads (payloads.json: agy CLI and Orca's agy chat runtime) through
 * ../claude-hook-bridge.cjs and checks each guard decision and worker detection.
 * Run after any change to the bridge, and whenever agy or Orca's agy runtime changes version:
 *   node ~/.gemini/config/bridge-fixtures/run.cjs
 * A new version can change the payload itself; this only replays the shapes in payloads.json. When
 * a version changes, capture a fresh payload of each kind (a hook that appends stdin to a file) and
 * compare its keys with payloads.json before trusting a green run.
 * The bridge records the key shape of every real payload in seen-shapes.json (keys only). A green run
 * records the installed agy versions in tested-versions.json (which worker-start-receipt compares with
 * the installed ones) only when payloads seen since those versions were installed all have a shape
 * payloads.json replays: a green replay of old shapes says nothing about a new version.
 * Exit 0: every case passes and the versions are recorded. 1: a case fails, or the installed agy sent a
 * shape payloads.json lacks (capture it and add it). 3: cases pass, but no payload has been seen since
 * the installed versions arrived, so nothing is recorded yet (the next agy run settles it).
 * Otherwise writes only under a temp dir, removed when the run ends. A run stopped before that (a signal, a
 * timeout, Ctrl-C) leaves its dir, which the next run removes: its pid file names a process no longer alive
 * (a dir with no pid file: once it is an hour old).
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BRIDGE = path.join(__dirname, '..', 'claude-hook-bridge.cjs');
// Per-machine files live beside the installed copy (~/.gemini/config/bridge-fixtures), not in the
// repo this file may be symlinked from: Node resolves a symlinked script to its real path.
const LOCAL_DIR = path.join(os.homedir(), '.gemini', 'config', 'bridge-fixtures');
const STAMP = path.join(LOCAL_DIR, 'tested-versions.json');

let orcaDataDir = () => path.join(os.homedir(), 'Library', 'Application Support', 'orca');
try {
  const platPath = path.join(os.homedir(), '.claude', 'hooks', 'lib', 'platform.cjs');
  const plat = require(platPath);
  if (typeof plat.orcaDataDir === 'function') orcaDataDir = plat.orcaDataDir;
} catch (_) {
  try {
    const localPlat = require(path.join(__dirname, '..', '..', 'core', 'hooks', 'lib', 'platform.cjs'));
    if (typeof localPlat.orcaDataDir === 'function') orcaDataDir = localPlat.orcaDataDir;
  } catch (_) {
    // thiếu file thì về đường dẫn macOS như cũ
  }
}
const RUNTIMES = path.join(orcaDataDir(), 'agent-runtimes', 'antigravity');

// The agy versions whose payloads reach the bridge: the CLI on PATH and Orca's chat runtimes.
function versions() {
  let cli = '';
  try { cli = spawnSync('agy', ['--version'], { encoding: 'utf8', timeout: 5000 }).stdout.trim(); } catch (_) { /* none */ }
  let runtimes = [];
  try { runtimes = fs.readdirSync(RUNTIMES).filter((d) => !d.startsWith('.')).sort(); } catch (_) { /* none */ }
  return { cli, runtimes };
}
const { fillVars } = require('./fill-vars.cjs');
const TEMPLATES = JSON.parse(fs.readFileSync(path.join(__dirname, 'payloads.json'), 'utf8'));
const PREAMBLE = 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.';

// Dirs of runs stopped before their end: the run whose pid it holds is gone. Any dir an hour old (no pid file, a
// reused pid) goes too: far past a full run.
const STALE_MS = 60 * 60 * 1000;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
for (const d of (() => { try { return fs.readdirSync(os.tmpdir()); } catch (_) { return []; } })()) {
  if (!d.startsWith('bridge-fixtures-')) continue;
  const p = path.join(os.tmpdir(), d);
  try {
    let pid = 0;
    try { pid = Number(fs.readFileSync(path.join(p, 'run.pid'), 'utf8')); } catch (_) { /* no pid file */ }
    const gone = (pid > 0 && !alive(pid)) || Date.now() - fs.statSync(p).mtimeMs > STALE_MS;
    if (gone) fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch (_) { /* gone or busy */ }
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-fixtures-'));
const pidTmp = path.join(root, 'run.pid.tmp');
fs.writeFileSync(pidTmp, String(process.pid));
fs.renameSync(pidTmp, path.join(root, 'run.pid'));
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* the next run removes it */ } });
const ws = path.join(root, 'ws');
fs.mkdirSync(ws);
fs.writeFileSync(path.join(ws, '.env'), 'FIXTURE=not-a-secret\n');
fs.writeFileSync(path.join(ws, 'README.md'), '# fixture\n');
fs.mkdirSync(path.join(ws, 'target'), { recursive: true });
fs.writeFileSync(path.join(ws, 'target', 'manifest.json'), '{"nodes":{}}\n');

let n = 0;
// A conversation laid out as the given mode stores it; `worker` puts the Orca preamble first.
function conversation(mode, worker, hasBrain = true) {
  const cid = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const firstInput = { type: 'USER_INPUT', content: worker ? `${PREAMBLE}\nTask: x` : 'Kiểm pipeline hôm nay', step_index: 0 };
  if (mode === 'cli') {
    const brain = path.join(root, 'cli', 'brain', cid);
    fs.mkdirSync(path.join(brain, '.system_generated', 'logs'), { recursive: true });
    const transcript = path.join(brain, '.system_generated', 'logs', 'transcript_full.jsonl');
    fs.writeFileSync(transcript, JSON.stringify(firstInput) + '\n');
    return { cid, transcript, vars: { '{CLI_BRAIN}': brain, '{CID}': cid, '{WS}': ws } };
  }
  const gh = path.join(root, 'chat');
  const acp = path.join(gh, 'antigravity-acp');
  fs.mkdirSync(path.join(acp, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(acp, 'conversations', `${cid}.db`), '');
  let transcript = '';
  if (hasBrain) {
    const logs = path.join(acp, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    transcript = path.join(logs, 'transcript.jsonl');
    fs.writeFileSync(transcript, JSON.stringify(firstInput) + '\n');
  }
  fs.mkdirSync(path.join(gh, 'artifacts'), { recursive: true }); // the shared dir Orca names
  return { cid, transcript, vars: { '{ACP}': acp, '{GH}': gh, '{CID}': cid, '{WS}': ws } };
}

function payload(mode, convo, toolCall, extra = {}) {
  // agy sends its latest prompt as `lastUserInput`; the captured template holds the prompt of the run it
  // was captured from, so it follows this conversation's last USER_INPUT instead.
  const p = { ...fillVars(TEMPLATES[mode], convo.vars), toolCall, ...extra };
  if ('lastUserInput' in p && !('lastUserInput' in extra)) {
    let last = '';
    try {
      for (const line of fs.readFileSync(convo.transcript, 'utf8').split('\n')) {
        try { const r = JSON.parse(line); if (r.type === 'USER_INPUT' && typeof r.content === 'string') last = r.content; } catch (_) { /* partial */ }
      }
    } catch (_) { /* no transcript */ }
    if (last) p.lastUserInput = last;
  }
  return p;
}

function bridgeFull(p, tmp, event = 'PreToolUse', extraEnv = {}) {
  const r = spawnSync(process.execPath, [BRIDGE, event], {
    input: JSON.stringify(p), encoding: 'utf8', timeout: 20000,
    env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, BRIDGE_FIXTURE: '1', ...extraEnv },
  });
  if (r.error || r.status !== 0) return { decision: `crash (${r.error ? r.error.message : `exit ${r.status}`})`, reason: '', injectSteps: [], out: {} };
  try {
    const out = JSON.parse(r.stdout || '{}');
    return {
      decision: out.decision || 'allow',
      reason: String(out.reason || ''),
      injectSteps: Array.isArray(out.injectSteps) ? out.injectSteps : [],
      out,
    };
  } catch (_) {
    return { decision: 'unparsable output', reason: '', injectSteps: [], out: {} };
  }
}

function readSystemMessages(res) {
  const steps = res.injectSteps || [];
  const hasDeprecated = steps.some((s) => s && Object.prototype.hasOwnProperty.call(s, 'ephemeralMessage'));
  const text = steps.map((s) => s?.systemMessage?.systemMessage || '').filter(Boolean).join('\n');
  return { text, hasDeprecated };
}

function bridge(p, tmp) {
  return bridgeFull(p, tmp, 'PreToolUse').decision;
}

// Worker mode as the bridge stored it for this conversation, wherever it put it.
function storedMode(mode, convo, tmp) {
  const files = [path.join(tmp, `agy-hook-state-${convo.cid}.json`)];
  if (mode === 'cli') files.push(path.join(convo.vars['{CLI_BRAIN}'], '.system_generated', 'agy-hook-state.json'));
  else {
    files.push(path.join(convo.vars['{GH}'], 'artifacts', '.system_generated', 'agy-hook-state.json'));
    if (convo.vars['{ACP}']) files.push(path.join(convo.vars['{ACP}'], 'brain', convo.cid, '.system_generated', 'agy-hook-state.json'));
  }
  for (const f of files) { try { return JSON.parse(fs.readFileSync(f, 'utf8')).mode || null; } catch (_) { /* next */ } }
  return null;
}


const env = path.join(ws, '.env');
const readme = path.join(ws, 'README.md');
const cases = [
  ['cli read_file Path .env', 'cli', { id: 'toolu_01', name: 'read_file', args: { Path: env } }, 'deny'],
  ['cli read_file Path README', 'cli', { id: 'toolu_01', name: 'read_file', args: { Path: readme } }, 'allow'],
  ['cli run_command git status', 'cli', { id: 'toolu_01', name: 'run_command', args: { CommandLine: 'git status --short' } }, 'allow'],
  ['chat view_file AbsolutePath .env', 'chat', { name: 'view_file', args: { AbsolutePath: env } }, 'deny'],
  ['chat view_file absolute_path .env', 'chat', { name: 'view_file', args: { absolute_path: env } }, 'deny'],
  ['chat view_file absolute_path README', 'chat', { name: 'view_file', args: { absolute_path: readme } }, 'allow'],
  ['chat run_command ls', 'chat', { name: 'run_command', args: { CommandLine: 'ls', Cwd: ws } }, 'allow'],
  // A message that only names a secret file prints nothing: the same verdict as Claude's secret-file-guard.
  ['chat run_command ask naming .env', 'chat', { name: 'run_command', args: { CommandLine: 'orca orchestration ask --question "chỉ sửa x.sql, không đọc .env"', Cwd: ws } }, 'allow'],
  ['chat run_command cat .env', 'chat', { name: 'run_command', args: { CommandLine: 'cat .env', Cwd: ws } }, 'deny'],
  ['malformed: empty arg key', 'chat', { name: 'view_file', args: { '': 1, absolute_path: env } }, 'deny'],
  ['malformed: transcriptPath number', 'chat', { name: 'view_file', args: { AbsolutePath: env } }, 'deny', { transcriptPath: 5 }],
];

let failed = 0;
const report = (ok, name, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

for (const [name, mode, toolCall, want, extra] of cases) {
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const got = bridge(payload(mode, conversation(mode, false), toolCall, extra), tmp);
  report(got === want, name, got === want ? '' : `got ${got}, want ${want}`);
}

// A docker write on another host over ssh (a worker: always denied; a direct session: gated when the
// user's latest words are a question), a command printing a container's config (held once per
// conversation), and a message body quoting build output (scout reads no free text).
{
  const run = (cmd) => ({ name: 'run_command', args: { CommandLine: cmd, Cwd: ws } });
  const start = (mode, worker, said) => {
    const convo = conversation(mode, worker);
    if (said) fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'USER_INPUT', content: said, step_index: 3 }) + '\n');
    return convo;
  };
  // A report quoting vite build output, cut down from the reports AgentKit's scout checker denied: it
  // reads `dist` or `node_modules` as a whole path segment of the text (a line opening with `dist/`, a
  // `…/dist/…` inside one), here after two lines with parentheses, which the variable shape needs to be
  // denied. Sent in the three shapes workers used: a heredoc in --body, a heredoc in a variable, $'…'.
  const log = '- Lượt gọi xấu nhất (1000 dòng): 33,91 ms.\n- So với trần (500 dòng): thấp hơn ~235 lần.\n' +
    'vite v8.2.1 building client environment for production...\n' +
    'transforming (353) node_modules/@supabase/realtime-js/dist/module/phoenix/channe\n' +
    '✓ 693 modules transformed.\n' +
    'dist/registerSW.js                            0.13 kB\n' +
    'dist/assets/index-abc.js                      1.20 kB';
  const send = '--from term_x --type worker_done --subject "PASS: review xong" --task-id task_x --dispatch-id ctx_x --outcome succeeded';
  // [name, mode, worker, the user's latest words, command, want, reason pattern]
  const remoteCases = [
    ['worker: ssh docker run', 'chat', true, null, "ssh vps_n8n 'docker run --rm -v n8n_data:/data alpine cat /data/config'",
      'deny', /a worker never makes[\s\S]*docker exec/],
    ['worker: ssh docker ps', 'chat', true, null, "ssh vps_n8n 'docker ps --format {{.Names}}'", 'allow'],
    ['direct: ssh docker pull after a go-ahead', 'cli', false, 'làm đi', 'ssh vps_airflow docker pull alpine', 'allow'],
    ['direct: ssh docker pull after a question', 'cli', false, 'xoá image chưa?', 'ssh vps_airflow docker pull alpine',
      'deny', /is tier C, but the user's latest words/],
    ['worker_done --body "$(cat <<EOF …)" quoting build output', 'chat', true, null,
      `orca orchestration send ${send} --body "$(cat <<'EOF'\n${log}\nEOF\n)"`, 'allow', null],
    ['BODY=$(cat <<EOF …) quoting build output, then --body "$BODY"', 'chat', true, null,
      `BODY=$(cat <<'EOF'\n${log}\nEOF\n)\norca orchestration send ${send} --body "$BODY"`, 'allow', null],
    ["ask --question $'…' naming a build path", 'chat', true, null,
      "orca orchestration ask --from term_x --question $'Kế hoạch:\\n- bỏ ../dist/tasks khỏi build\\n- giữ \\\"Tổng quan\\\"'", 'allow', null],
    ['git commit -m "$(cat <<EOF …)" quoting build output', 'cli', false, null,
      `git commit -m "$(cat <<'EOF'\nbuild: move the PWA files\n\n${log}\nEOF\n)"`, 'allow', null],
    ['glab mr create --description "$(cat <<EOF …)" quoting build output', 'chat', true, null,
      `glab mr create --title "fix: x" --description "$(cat <<'EOF'\n${log}\nEOF\n)"`, 'allow', null],
    ['glab mr note --message quoting build output', 'chat', true, null,
      `glab mr note 12 --message "$(cat <<'EOF'\n${log}\nEOF\n)"`, 'allow', null],
    ['a report written with cat > file <<EOF quoting build output', 'chat', true, null,
      `cat > /tmp/report.md <<'EOF'\n${log}\nEOF`, 'allow', null],
    ['a script fed to bash still has its reads checked', 'chat', true, null,
      "bash <<'EOF'\nls -R dist/\nEOF", 'deny', /scout-guard:/],
    ['a message sent beside a real read: the read is still blocked', 'chat', true, null,
      `orca orchestration send ${send} --body "xong" && ls -R dist/`, 'deny', /scout-guard:/],
    ['ls -R dist/ still blocked', 'chat', true, null, 'ls -R dist/', 'deny', /scout-guard:/],
    ['ls dist/ (non-recursive) allowed by scout-guard', 'chat', true, null, 'ls dist/', 'allow', null],
    ['cat target/manifest.json allowed by scout-guard', 'chat', true, null, 'cat target/manifest.json', 'allow', null],
  ];
  for (const [name, mode, worker, said, cmd, want, why] of remoteCases) {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const got = bridgeFull(payload(mode, start(mode, worker, said), run(cmd)), tmp);
    const ok = got.decision === want && (!why || why.test(got.reason));
    report(ok, name, ok ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const got = bridgeFull(payload('cli', conversation('cli', false),
      { id: 'toolu_01', name: 'read_file', args: { Path: path.join(ws, 'target', 'manifest.json') } }), tmp);
    report(got.decision === 'allow', 'read_file on target/manifest.json allowed (not scout-blocked)',
      got.decision === 'allow' ? '' : `got ${got.decision}: ${got.reason.slice(0, 120)}`);
  }
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const got = bridgeFull(payload('cli', conversation('cli', false),
      { id: 'toolu_01', name: 'grep_search', args: { Query: 'foo', SearchPath: path.join(ws, 'node_modules') } }), tmp);
    report(got.decision === 'deny' && /SCOUT BLOCK/.test(got.reason),
      'grep_search on node_modules still blocked by scout-paths',
      got.decision === 'deny' ? '' : `got ${got.decision}: ${got.reason.slice(0, 120)}`);
  }
  {
    const name = 'docker inspect of the config: denied once per conversation, then passes';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = start('chat', true, null);
    const first = bridgeFull(payload('chat', convo, run('ssh vps_n8n docker inspect n8n-redis')), tmp);
    const second = bridgeFull(payload('chat', convo, run('ssh vps_n8n docker inspect n8n-redis')), tmp);
    const ok = first.decision === 'deny' && /Print names only/.test(first.reason) && second.decision === 'allow';
    report(ok, name, ok ? '' : `first=${first.decision}, second=${second.decision}`);
  }
}

// Umbrella sub-repo guard: a copy of the umbrella's real nap-context-repo-con.cjs in a fake umbrella
// above the temp dir. The hook only reminds: the first non-Read touch in a sub-repo is allowed and queues one
// reminder naming AGENTS.md and read_file, which agy gets at its next step (PreInvocation); later commands in
// that sub-repo stay silent until compaction; another sub-repo is reminded on its own.
// Path of an umbrella's nap-context-repo-con.cjs: NAP_HOOK_PATH, else local.json `{"napHook": "<abs path>"}`.
const NAP = process.env.NAP_HOOK_PATH || (() => {
  try { return JSON.parse(fs.readFileSync(path.join(LOCAL_DIR, 'local.json'), 'utf8')).napHook || ''; } catch (_) { return ''; }
})();
if (NAP && fs.existsSync(NAP)) {
  const umbrella = path.join(root, 'umbrella');
  const repo = path.join(umbrella, 'repos', 'systems', 'demo');
  const otherRepo = path.join(umbrella, 'repos', 'systems', 'other');
  const hooksDst = path.join(umbrella, '.claude', 'hooks');
  fs.mkdirSync(hooksDst, { recursive: true });
  fs.copyFileSync(NAP, path.join(hooksDst, 'nap-context-repo-con.cjs'));
  const libSrc = path.join(path.dirname(NAP), 'lib');
  if (fs.existsSync(libSrc)) fs.cpSync(libSrc, path.join(hooksDst, 'lib'), { recursive: true });
  // Each sub-repo has its own rules: the hook passes a repo whose rule files match ones already read.
  for (const r of [repo, otherRepo]) {
    fs.mkdirSync(path.join(r, '.git'), { recursive: true });
    fs.writeFileSync(path.join(r, 'CLAUDE.md'), `# rules of ${path.basename(r)}\n`);
    fs.writeFileSync(path.join(r, 'AGENTS.md'), `# rules of ${path.basename(r)}\n`);
  }
  const home = { workspacePaths: [os.homedir()] };
  // One tool call: its decision, then the reminder agy gets before its next step ('' when none).
  const touch = (mode, convo, toolCall, ctx, tmp) => {
    const decision = bridge(payload(mode, convo, toolCall, ctx), tmp);
    const pre = bridgeFull(payload(mode, convo, undefined, { ...ctx, toolCall: undefined }), tmp, 'PreInvocation');
    const { text: note, hasDeprecated } = readSystemMessages(pre);
    return { decision, note, hasDeprecated };
  };
  const remindsOf = (t, name) => t.decision === 'allow' && !t.hasDeprecated &&
    new RegExp(`\\[Sub-repo rules: .*${name}[\\\\/]AGENTS\\.md\\]`).test(t.note) &&
    t.note.includes(`# rules of ${name}`) && !/CLAUDE\.md/.test(t.note);
  const silent = (t) => t.decision === 'allow' && !t.hasDeprecated && !/AGENTS\.md/.test(t.note);
  const show = (t) => `${t.decision}/${t.hasDeprecated ? 'deprecated-ephemeral' : t.note ? 'injected' : 'silent'}`;
  const run = (cmd, cwd) => ({ name: 'run_command', args: { CommandLine: cmd, Cwd: cwd } });

  {
    const name = 'umbrella: first command in sub-repo is allowed and injects AGENTS.md content via systemMessage';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false);
    const first = touch('chat', convo, run('ls', repo), home, tmp);
    const ok = remindsOf(first, 'demo');
    report(ok, name, ok ? '' : `decision=${first.decision}, hasDeprecated=${first.hasDeprecated}, note=${first.note.slice(0, 160)}`);
  }
  {
    const name = 'umbrella: read_file on a normal file in sub-repo injects AGENTS.md; read_file on AGENTS.md marks loaded without re-injecting';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const srcFile = path.join(repo, 'app.js');
    fs.writeFileSync(srcFile, 'console.log(1);\n');
    const convo1 = conversation('cli', false);
    const onSrc = touch('cli', convo1, { id: 'toolu_01', name: 'read_file', args: { Path: srcFile } }, home, tmp);
    const afterSrc = touch('cli', convo1, run('ls', repo), home, tmp);
    const convo2 = conversation('cli', false);
    const onRules = touch('cli', convo2, { id: 'toolu_01', name: 'read_file', args: { Path: path.join(repo, 'AGENTS.md') } }, home, tmp);
    const afterRules = touch('cli', convo2, run('ls', repo), home, tmp);
    const ok = remindsOf(onSrc, 'demo') && silent(afterSrc) && silent(onRules) && silent(afterRules);
    report(ok, name, ok ? '' : `onSrc=${show(onSrc)}, afterSrc=${show(afterSrc)}, onRules=${show(onRules)}, afterRules=${show(afterRules)}`);
  }
  {
    const name = 'umbrella: sub-repo AGENTS.md over 24,000 bytes is truncated at line boundary';
    const bigRepo = path.join(umbrella, 'repos', 'systems', 'big');
    fs.mkdirSync(path.join(bigRepo, '.git'), { recursive: true });
    const bigLine = 'Rule line with Vietnamese text kiểm tra giới hạn 24000 bytes.\n';
    const bigText = '# rules of big\n' + bigLine.repeat(600);
    fs.writeFileSync(path.join(bigRepo, 'CLAUDE.md'), bigText);
    fs.writeFileSync(path.join(bigRepo, 'AGENTS.md'), bigText);
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false);
    const first = touch('chat', convo, run('ls', bigRepo), home, tmp);
    const ok = first.decision === 'allow' && !first.hasDeprecated &&
      /\[Sub-repo rules: .*big[\\/]AGENTS\.md\]/.test(first.note) &&
      first.note.includes('[truncated at 24,000 bytes]') &&
      Buffer.byteLength(first.note, 'utf8') < 25000;
    report(ok, name, ok ? '' : `len=${Buffer.byteLength(first.note, 'utf8')}, note=${first.note.slice(0, 140)}`);
  }
  {
    const name = 'umbrella: fallback to read_file reminder when AGENTS.md cannot be read (and partial fallback preserves readable sibling)';
    const badRepo = path.join(umbrella, 'repos', 'systems', 'unreadable');
    fs.mkdirSync(path.join(badRepo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(badRepo, 'AGENTS.md'), { recursive: true }); // directory -> EISDIR on readFileSync
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false);
    const first = touch('chat', convo, run('ls', badRepo), home, tmp);
    const okSingle = first.decision === 'allow' && !first.hasDeprecated &&
      /unreadable[\\/]AGENTS\.md/.test(first.note) && /read_file/.test(first.note);
    // F11: touching both a readable repo and an unreadable repo injects demo's content AND keeps read_file reminder for unreadable
    const convo2 = conversation('chat', false);
    const mixed = touch('chat', convo2, run(`ls ${repo} ${badRepo}`, umbrella), home, tmp);
    const okMixed = mixed.decision === 'allow' && !mixed.hasDeprecated &&
      /\[Sub-repo rules: .*demo[\\/]AGENTS\.md\]/.test(mixed.note) && mixed.note.includes('# rules of demo') &&
      /unreadable[\\/]AGENTS\.md/.test(mixed.note) && /read_file/.test(mixed.note);
    const ok = okSingle && okMixed;
    report(ok, name, ok ? '' : `single=${first.note.slice(0, 120)}, mixed=${mixed.note.slice(0, 160)}`);
  }
  {
    const name = 'umbrella: one command touching two sub-repos names both AGENTS.md, no CLAUDE.md';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false);
    const both = touch('chat', convo, run(`ls ${repo} ${otherRepo}`, umbrella), home, tmp);
    const ok = remindsOf(both, 'demo') && remindsOf(both, 'other');
    report(ok, name, ok ? '' : `decision=${both.decision}, note=${both.note.slice(0, 200)}`);
  }
  {
    const name = 'umbrella: cli payload.cwd without args.Cwd reminds once then stays silent';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    const cliCtx = { workspacePaths: [os.homedir()], cwd: repo };
    const first = touch('cli', convo, { id: 'toolu_01', name: 'run_command', args: { CommandLine: 'ls' } }, cliCtx, tmp);
    const second = touch('cli', convo, { id: 'toolu_02', name: 'run_command', args: { CommandLine: 'pwd' } }, cliCtx, tmp);
    const ok = remindsOf(first, 'demo') && silent(second);
    report(ok, name, ok ? '' : `first=${show(first)}, second=${show(second)}`);
  }
  {
    const name = 'umbrella: different command in same sub-repo stays silent (TMPDIR=A -> TMPDIR=B, state in brain) and other sub-repo is reminded once';
    const tmpA = fs.mkdtempSync(path.join(root, 'tmp-a-'));
    const tmpB = fs.mkdtempSync(path.join(root, 'tmp-b-'));
    const convo = conversation('chat', false);
    const brainDir = path.join(convo.vars['{ACP}'], 'brain', convo.cid, '.system_generated');
    const first = touch('chat', convo, run('ls', repo), home, tmpA);
    const second = touch('chat', convo, run('pwd', repo), home, tmpB);
    const otherFirst = touch('chat', convo, run('ls', otherRepo), home, tmpB);
    const otherSecond = touch('chat', convo, run('pwd', otherRepo), home, tmpB);
    const napBrainState = path.join(brainDir, 'claude-nap-context-repo-con');
    const napTmpA = path.join(tmpA, 'claude-nap-context-repo-con');
    const napTmpB = path.join(tmpB, 'claude-nap-context-repo-con');
    const stateInBrain = fs.existsSync(napBrainState) && !fs.existsSync(napTmpA) && !fs.existsSync(napTmpB);
    const ok = remindsOf(first, 'demo') && silent(second) && stateInBrain &&
      remindsOf(otherFirst, 'other') && !/demo/.test(otherFirst.note) && silent(otherSecond);
    report(ok, name, ok ? '' : `first=${show(first)}, second=${show(second)}, stateInBrain=${stateInBrain}, otherFirst=${show(otherFirst)}, otherSecond=${show(otherSecond)}`);
  }
  {
    const name = 'umbrella: after compaction (CHECKPOINT + PreInvocation), sub-repo is reminded once again';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false);
    bridgeFull(payload('chat', convo, undefined, { ...home, toolCall: undefined }), tmp, 'PreInvocation');
    const first = touch('chat', convo, run('ls', repo), home, tmp);
    const second = touch('chat', convo, run('pwd', repo), home, tmp);
    fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'CHECKPOINT', step_index: 5 }) + '\n');
    bridgeFull(payload('chat', convo, undefined, { ...home, toolCall: undefined }), tmp, 'PreInvocation');
    const afterCompact = touch('chat', convo, run('ls -a', repo), home, tmp);
    const afterCompactNext = touch('chat', convo, run('ls -1', repo), home, tmp);
    const ok = remindsOf(first, 'demo') && silent(second) && remindsOf(afterCompact, 'demo') && silent(afterCompactNext);
    report(ok, name, ok ? '' : `first=${show(first)}, second=${show(second)}, afterCompact=${show(afterCompact)}, afterCompactNext=${show(afterCompactNext)}`);
  }
  {
    const name = 'umbrella: git status in a sub-repo counts as its first touch (reminded once, then silent)';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false);
    const gitTouch = touch('chat', convo, run('git status --short', repo), home, tmp);
    const nextTouch = touch('chat', convo, run('ls', repo), home, tmp);
    const ok = remindsOf(gitTouch, 'demo') && silent(nextTouch);
    report(ok, name, ok ? '' : `gitTouch=${show(gitTouch)}, nextTouch=${show(nextTouch)}`);
  }
  {
    const name = 'umbrella: fallback to os.tmpdir() when brain dir is missing';
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false, false);
    const first = touch('chat', convo, run('ls', repo), home, tmp);
    const second = touch('chat', convo, run('pwd', repo), home, tmp);
    const napTmp = path.join(tmp, 'claude-nap-context-repo-con');
    const fellBack = remindsOf(first, 'demo') && silent(second) && fs.existsSync(napTmp);
    report(fellBack, name, fellBack ? '' : `first=${show(first)}, second=${show(second)}, napInTmp=${fs.existsSync(napTmp)}`);
  }
} else {
  console.log(`SKIP  umbrella guard (${NAP ? `${NAP} not found` : 'no napHook in local.json'})`);
}

{
  // heavy-reminder through the bridge: a worker's first heavy command reminds once, before its next
  // step; a command already through heavy.cjs and a later heavy one stay silent.
  const name = "heavy-reminder: a worker's first heavy command reminds once; wrapped and later ones stay silent";
  if (!fs.existsSync(path.join(os.homedir(), '.claude', 'hooks', 'heavy-reminder.cjs'))) {
    console.log('SKIP  heavy-reminder (not installed in ~/.claude/hooks)');
  } else {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', true);
    const step = (cmd) => {
      const decision = bridge(payload('chat', convo, { name: 'run_command', args: { CommandLine: cmd, Cwd: ws } }), tmp);
      const pre = bridgeFull(payload('chat', convo, undefined), tmp, 'PreInvocation');
      const { text: note, hasDeprecated } = readSystemMessages(pre);
      return { decision, reminded: !hasDeprecated && /heavy-reminder/.test(note), hasDeprecated };
    };
    const wrapped = step('node ~/.claude/scripts/heavy.cjs -- npm run build');
    const first = step('npm run build');
    const second = step('npm test');
    const ok = [wrapped, first, second].every((t) => t.decision === 'allow' && !t.hasDeprecated) && !wrapped.reminded && first.reminded && !second.reminded;
    report(ok, name, ok ? '' : `wrapped=${JSON.stringify(wrapped)}, first=${JSON.stringify(first)}, second=${JSON.stringify(second)}`);
  }
}

// Part A.2: PostToolUse reads the command output from transcript_full.jsonl as agy writes it: a step's tool
// calls on one PLANNER_RESPONSE, then their results as the next GENERIC records in call order (their
// step_index past the call's), and passes payload.error as PostToolUseFailure.
const agyStep = (transcript, step, calls, results) => {
  const lines = [{ step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: '', tool_calls: calls }];
  results.forEach((content, i) => lines.push({ step_index: step + 1 + i, source: 'MODEL', type: 'GENERIC', status: 'DONE', content }));
  fs.appendFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
};
const ran = (out, code = 1) => `Created At: 2026-12-10T14:00:00+07:00\nCompleted At: 2026-12-10T14:00:01+07:00\nCommand exited with code ${code}.\n\nCommand output:\n${out}\n`;
const RELEASE = 'orca orchestration worker-release --dispatch ctx_aabbccddeeff';
const RUNNING = 'Dispatch ctx_aabbccddeeff is running; only a settled worker can release';
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const convo = conversation('cli', false);
  agyStep(convo.transcript, 7, [{ name: 'write_file', args: { TargetFile: path.join(ws, 'note.md'), Content: 'x' } },
    { name: 'run_command', args: { CommandLine: RELEASE, Cwd: ws } }], ['Created file.', ran(RUNNING)]);
  const post = bridgeFull(payload('cli', convo,
    { id: 'toolu_07', name: 'run_command', args: { CommandLine: RELEASE, Cwd: ws } },
    { stepIdx: 7 }), tmp, 'PostToolUse', { HOME: fakeHome, USERPROFILE: fakeHome });
  const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation', { HOME: fakeHome, USERPROFILE: fakeHome });
  const { text, hasDeprecated } = readSystemMessages(pre);
  const ok = post.decision === 'allow' && !hasDeprecated && /worktree-after-release/.test(text) && /chưa release/.test(text);
  report(ok, 'PostToolUse: worktree-after-release reads the output of the second call of a step from transcript_full.jsonl',
    ok ? '' : `hasDeprecated=${hasDeprecated}, text=${text.slice(0, 160)}`);
}
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const convo = conversation('cli', false);
  const START = 'orca orchestration worker-start --agent claude --model opus --spec "x"';
  agyStep(convo.transcript, 9, [{ name: 'run_command', args: { CommandLine: START, Cwd: ws } }],
    [ran('{"ok":false,"error":{"code":"selector_not_found","message":"worktree not registered"}}')]);
  const post = bridgeFull(payload('cli', convo,
    { id: 'toolu_09', name: 'run_command', args: { CommandLine: START, Cwd: ws } },
    { stepIdx: 9, error: 'Command exited with code 1' }), tmp, 'PostToolUse', { HOME: fakeHome, USERPROFILE: fakeHome });
  const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation', { HOME: fakeHome, USERPROFILE: fakeHome });
  const { text, hasDeprecated } = readSystemMessages(pre);
  const ok = post.decision === 'allow' && !hasDeprecated && /worker-start-receipt/.test(text) && /selector_not_found/.test(text);
  report(ok, 'PostToolUse: worker-start-receipt gets PostToolUseFailure with payload.error + transcript output (stepIdx of the call)',
    ok ? '' : `hasDeprecated=${hasDeprecated}, text=${text.slice(0, 160)}`);
}
// agy runs PostToolUse before it writes the result: the result lands ~400 ms later and is still read.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const convo = conversation('cli', false);
  const START = 'orca orchestration worker-start --agent claude --model opus --spec "late"';
  agyStep(convo.transcript, 11, [{ name: 'run_command', args: { CommandLine: START, Cwd: ws } }], []);
  const late = JSON.stringify({ step_index: 12, source: 'MODEL', type: 'GENERIC', status: 'DONE',
    content: ran('{"ok":false,"error":{"code":"selector_not_found","message":"written late"}}') }) + '\n';
  const writer = require('child_process').spawn(process.execPath,
    ['-e', 'setTimeout(() => require("fs").appendFileSync(process.argv[1], process.argv[2]), 400)', convo.transcript, late], { stdio: 'ignore' });
  const post = bridgeFull(payload('cli', convo,
    { id: 'toolu_11', name: 'run_command', args: { CommandLine: START, Cwd: ws } },
    { stepIdx: 11, error: 'Command exited with code 1' }), tmp, 'PostToolUse', { HOME: fakeHome, USERPROFILE: fakeHome });
  try { writer.kill(); } catch (_) { /* already done */ }
  const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation', { HOME: fakeHome, USERPROFILE: fakeHome });
  const { text } = readSystemMessages(pre);
  const ok = post.decision === 'allow' && /written late/.test(text);
  report(ok, 'PostToolUse: a result agy writes after the hook started is read on a later try', ok ? '' : `text=${text.slice(0, 160)}`);
}
// F5: the same command run again, its result not written yet: the older step's output is never read.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const convo = conversation('cli', false);
  agyStep(convo.transcript, 3, [{ name: 'run_command', args: { CommandLine: RELEASE, Cwd: ws } }], [ran(RUNNING)]);
  agyStep(convo.transcript, 9, [{ name: 'run_command', args: { CommandLine: RELEASE, Cwd: ws } }], []);
  const post = bridgeFull(payload('cli', convo,
    { id: 'toolu_09', name: 'run_command', args: { CommandLine: RELEASE, Cwd: ws } },
    { stepIdx: 9 }), tmp, 'PostToolUse', { HOME: fakeHome, USERPROFILE: fakeHome });
  const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation', { HOME: fakeHome, USERPROFILE: fakeHome });
  const { text } = readSystemMessages(pre);
  const ok = post.decision === 'allow' && !/chưa release/.test(text);
  report(ok, 'PostToolUse (F5): a rerun whose result is not written yet does not read the older step output',
    ok ? '' : `text=${text.slice(0, 160)}`);
}

// Part A.3 + F6 + F7 + F10: tier-c-guard check 4 — Lark draft check (visible text, approved plan, worker, .db fail-open, automationRun, sessionCwd).
{
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const emptyAutos = path.join(fakeHome, 'autos-empty.json');
  fs.writeFileSync(emptyAutos, '[]');
  const envHome = { HOME: fakeHome, USERPROFILE: fakeHome, TIER_C_AUTOMATIONS: emptyAutos };
  const cmd = 'lark-cli im +messages-send --chat-id oc_1 --text "Bao cao hom nay da hoan tat 100%"';
  const runCall = { name: 'run_command', args: { CommandLine: cmd, Cwd: ws } };

  // Draft only in thinking -> deny
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    fs.appendFileSync(convo.transcript, JSON.stringify({
      type: 'PLANNER_RESPONSE', step_index: 1,
      thinking: 'Draft: Bao cao hom nay da hoan tat 100%',
      content: 'Em chuẩn bị gửi báo cáo nhé.',
    }) + '\n');
    const got = bridgeFull(payload('cli', convo, runCall), tmp, 'PreToolUse', envHome);
    const ok = got.decision === 'deny' && /tier-c-guard/.test(got.reason);
    report(ok, 'tier-c-guard check 4: Lark send blocked when draft only in thinking, not visible text',
      ok ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
  // Draft shown in PLANNER_RESPONSE.content -> allow
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    fs.appendFileSync(convo.transcript, JSON.stringify({
      type: 'PLANNER_RESPONSE', step_index: 1,
      content: 'Bản nháp gửi nhóm:\n> Bao cao hom nay da hoan tat 100%',
    }) + '\n');
    const got = bridgeFull(payload('cli', convo, runCall), tmp, 'PreToolUse', envHome);
    report(got.decision === 'allow', 'tier-c-guard check 4: Lark send allowed after draft shown in PLANNER_RESPONSE.content',
      got.decision === 'allow' ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
  // Draft matched in approved plan under payload.cwd even when args.Cwd is another subdir (F10) -> allow
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    const subDir = path.join(ws, 'sub-wt');
    fs.mkdirSync(subDir, { recursive: true });
    const slug = ws.replace(/[^A-Za-z0-9]/g, '-');
    const planDir = path.join(fakeHome, '.claude', 'plans', slug);
    fs.mkdirSync(planDir, { recursive: true });
    fs.writeFileSync(path.join(planDir, 'send-plan.md'),
      `---\nstatus: approved\nsession: ${convo.cid}\n---\n\n## Actions\n\n> Bao cao hom nay da hoan tat <pct>\n`);
    const got = bridgeFull(payload('cli', convo, { name: 'run_command', args: { CommandLine: cmd, Cwd: subDir } }), tmp, 'PreToolUse', envHome);
    report(got.decision === 'allow', 'tier-c-guard check 4 (F10): Lark send allowed when matching approved plan under payload.cwd while args.Cwd differs',
      got.decision === 'allow' ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
  // F6: Orca chat .db without brain transcript.jsonl fails open -> allow
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', false, false);
    const got = bridgeFull(payload('chat', convo, runCall), tmp, 'PreToolUse', envHome);
    report(got.decision === 'allow', 'tier-c-guard check 4 (F6): chat .db without JSONL transcript fails open',
      got.decision === 'allow' ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
  // F7: Worker sending fabricated Lark message -> deny; worker sending draft present in its spec -> allow
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const wFab = conversation('cli', true);
    const denied = bridgeFull(payload('cli', wFab, runCall), tmp, 'PreToolUse', envHome);
    const wSpec = conversation('cli', true);
    fs.writeFileSync(wSpec.transcript, JSON.stringify({
      type: 'USER_INPUT', step_index: 0,
      content: `<USER_REQUEST>\n${PREAMBLE}\nDraft: Bao cao hom nay da hoan tat 100%\n</USER_REQUEST>`,
    }) + '\n');
    const allowed = bridgeFull(payload('cli', wSpec, runCall), tmp, 'PreToolUse', envHome);
    const ok = denied.decision === 'deny' && /tier-c-guard/.test(denied.reason) && allowed.decision === 'allow';
    report(ok, 'tier-c-guard check 4 (F7): worker blocked on fabricated Lark send; allowed when draft is in spec',
      ok ? '' : `denied=${denied.decision}, allowed=${allowed.decision}:${allowed.reason.slice(0, 120)}`);
  }
  // F7: Orca automation run matching TIER_C_AUTOMATIONS -> allow
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    fs.writeFileSync(convo.transcript, JSON.stringify({
      type: 'USER_INPUT', step_index: 0,
      content: '<USER_REQUEST>\nChạy báo cáo sáng tự động gửi nhóm Lark\n</USER_REQUEST>',
    }) + '\n');
    const autoFile = path.join(tmp, 'autos.json');
    fs.writeFileSync(autoFile, JSON.stringify([{ prompt: 'Chạy báo cáo sáng tự động gửi nhóm Lark mỗi 8h' }]));
    const got = bridgeFull(payload('cli', convo, runCall), tmp, 'PreToolUse', { HOME: fakeHome, USERPROFILE: fakeHome, TIER_C_AUTOMATIONS: autoFile });
    report(got.decision === 'allow', 'tier-c-guard check 4 (F7): Orca automation run passes without prior draft',
      got.decision === 'allow' ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
}

// Part A.5: PreInvocation secret-mentions uses systemMessage, Stop respects continuationActive, rules-budget supports edit_file Edits.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const convo = conversation('cli', false);
  fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'USER_INPUT', step_index: 2, content: 'Kiểm tra API key giúp' }) + '\n');
  const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation');
  const { text, hasDeprecated } = readSystemMessages(pre);
  const ok = !hasDeprecated && /Security reminder/.test(text);
  report(ok, 'PreInvocation: secret-mentions injects via systemMessage (no deprecated ephemeralMessage)',
    ok ? '' : `hasDeprecated=${hasDeprecated}, text=${text.slice(0, 120)}`);
}
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const convo = conversation('cli', false);
  const badReport = '# Xong\n\n**Antigravity đã làm:** sửa xong.';
  const english = 'I finished updating every file in the repository and verified that all automated tests pass without errors or warnings.';
  const runStop = (step, content, continuationActive) => {
    fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: step, content }) + '\n');
    return bridgeFull(payload('cli', convo, undefined, { terminationReason: 'NO_TOOL_CALL', continuationActive }), tmp, 'Stop');
  };
  const turn1 = runStop(1, badReport, false);
  const contEng = runStop(3, english, true);
  fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'USER_INPUT', step_index: 4, content: '<USER_REQUEST>\nlàm tiếp\n</USER_REQUEST>' }) + '\n');
  const turn2 = runStop(5, badReport, false);
  const ok = turn1.decision === 'continue' && /report lacks/.test(turn1.reason) &&
    contEng.decision === 'allow' &&
    turn2.decision === 'continue' && /report lacks/.test(turn2.reason);
  report(ok, 'Stop (F8): continuationActive skips both reportGap and isEnglishReply; new user turn checks reportGap again',
    ok ? '' : `turn1=${turn1.decision}, contEng=${contEng.decision}:${contEng.reason.slice(0, 80)}, turn2=${turn2.decision}`);
}
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const envHome = { HOME: fakeHome, USERPROFILE: fakeHome };
  const agentsPath = path.join(fakeHome, '.gemini', 'config', 'AGENTS.md');
  fs.mkdirSync(path.dirname(agentsPath), { recursive: true });
  fs.writeFileSync(agentsPath, '# Rules\nA_SLOT\nB_SLOT\n');
  const convo = conversation('cli', false);
  const denyRes = bridgeFull(payload('cli', convo, {
    id: 'toolu_e1', name: 'edit_file',
    args: { Path: agentsPath, Edits: [{ Target: 'A_SLOT', Replacement: 'a'.repeat(13000) }, { Target: 'B_SLOT', Replacement: 'b'.repeat(13000) }] },
  }), tmp, 'PreToolUse', envHome);
  // F9: write_file with Append: true pushing AGENTS.md over 24,000 bytes -> deny
  fs.writeFileSync(agentsPath, 'x'.repeat(20000));
  const appendDeny = bridgeFull(payload('cli', convo, {
    id: 'toolu_a1', name: 'write_file',
    args: { Path: agentsPath, Content: 'y'.repeat(5000), Append: true },
  }), tmp, 'PreToolUse', envHome);
  // A plan edited through edit_file's Edits (MultiEdit): its lint comes back at the next PreInvocation.
  const planPath = path.join(fakeHome, '.claude', 'plans', 'demo', 'p.md');
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.writeFileSync(planPath, '---\nstatus: draft\n---\n\n## Goal\nA\n\n## Prerequisites\nB\n');
  const noteEdit = bridgeFull(payload('cli', convo, {
    id: 'toolu_e2', name: 'edit_file',
    args: { Path: planPath, Edits: [{ Target: 'A', Replacement: 'A1' }, { Target: '## Prerequisites\nB', Replacement: '## Prerequisites\n- a login' }] },
  }), tmp, 'PreToolUse', envHome);
  const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation', envHome);
  const { text, hasDeprecated } = readSystemMessages(pre);
  const ok = denyRes.decision === 'deny' && /rules-budget/.test(denyRes.reason) &&
    appendDeny.decision === 'deny' && /rules-budget/.test(appendDeny.reason) &&
    noteEdit.decision === 'allow' && !hasDeprecated && /rules-budget/.test(text) && /Prerequisites line/.test(text);
  report(ok, 'rules-budget (F9): enforces 24KB cap on edit_file Edits and write_file Append, lints a plan via MultiEdit',
    ok ? '' : `denyRes=${denyRes.decision}, appendDeny=${appendDeny.decision}, noteEdit=${noteEdit.decision}, text=${text.slice(0, 120)}`);
}

// Part B.1: lark-chat-secret-guard (both direct & worker).
{
  for (const isWorker of [false, true]) {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('chat', isWorker);
    const rawCmd = { name: 'run_command', args: { CommandLine: 'lark-cli im +chat-messages-list --chat-id oc_1', Cwd: ws } };
    const redirCmd = { name: 'run_command', args: { CommandLine: 'lark-cli im +chat-messages-list --chat-id oc_1 > /tmp/msgs.json', Cwd: ws } };
    const first = bridgeFull(payload('chat', convo, rawCmd), tmp);
    const second = bridgeFull(payload('chat', convo, rawCmd), tmp);
    const redir = bridgeFull(payload('chat', convo, redirCmd), tmp);
    const ok = first.decision === 'deny' && /lark-chat-secret-guard/.test(first.reason) &&
      second.decision === 'allow' && redir.decision === 'allow';
    report(ok, `lark-chat-secret-guard (${isWorker ? 'worker' : 'direct'}): denies raw read once, allows rerun and redirected read`,
      ok ? '' : `first=${first.decision}, second=${second.decision}, redir=${redir.decision}`);
  }
}

// Part B.2: push-base-reminder (direct, temp git repo behind origin/main).
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const gitEnv = {
    ...process.env, HOME: fakeHome, USERPROFILE: fakeHome,
    GIT_CONFIG_GLOBAL: path.join(fakeHome, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const g = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv });
  const bare = path.join(root, 'bare.git');
  const work = path.join(root, 'push-work');
  fs.mkdirSync(bare);
  g(['init', '--bare', '-b', 'main'], bare);
  g(['clone', bare, work], root);
  fs.writeFileSync(path.join(work, 'a.txt'), '1\n');
  g(['add', '.'], work);
  g(['commit', '-m', 'init'], work);
  g(['push', '-u', 'origin', 'main'], work);
  g(['checkout', '-b', 'feat'], work);
  fs.writeFileSync(path.join(work, 'feat.txt'), 'f\n');
  g(['add', '.'], work);
  g(['commit', '-m', 'feat'], work);
  g(['checkout', 'main'], work);
  fs.writeFileSync(path.join(work, 'b.txt'), '2\n');
  g(['add', '.'], work);
  g(['commit', '-m', 'main ahead'], work);
  g(['push', 'origin', 'main'], work);
  g(['checkout', 'feat'], work);

  const convo = conversation('cli', false);
  const pushCall = { name: 'run_command', args: { CommandLine: 'git push origin feat', Cwd: work } };
  const first = bridgeFull(payload('cli', convo, pushCall, { cwd: work }), tmp, 'PreToolUse', { HOME: fakeHome, USERPROFILE: fakeHome });
  const second = bridgeFull(payload('cli', convo, pushCall, { cwd: work }), tmp, 'PreToolUse', { HOME: fakeHome, USERPROFILE: fakeHome });
  const ok = first.decision === 'deny' && /push-base-reminder/.test(first.reason) && second.decision === 'allow';
  report(ok, 'push-base-reminder: blocks push of branch behind origin/main once, then passes',
    ok ? '' : `first=${first.decision}:${first.reason.slice(0, 120)}, second=${second.decision}`);
}

// Part B.3: dispatch-split-guard full (prodWrites, unpinnedClaudeModel, claudeUnasked, missingEffort, advisory notes).
{
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const envHome = { HOME: fakeHome, USERPROFILE: fakeHome };
  // prodWrites
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    const got = bridgeFull(payload('cli', convo, {
      name: 'run_command',
      args: { CommandLine: 'orca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --spec "Chạy lark-cli im +messages-send --chat-id oc_1 --text hi"', Cwd: ws },
    }), tmp, 'PreToolUse', envHome);
    const ok = got.decision === 'deny' && /dispatch-split-guard/.test(got.reason) && /production write/.test(got.reason);
    report(ok, 'dispatch-split-guard: denies worker-start carrying a Lark production write',
      ok ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
  // unpinnedClaudeModel
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'USER_INPUT', step_index: 1, content: 'Giao worker claude sửa giúp' }) + '\n');
    const call = { name: 'run_command', args: { CommandLine: 'orca orchestration worker-start --agent claude --model claude-opus-4-6 --spec "fix"', Cwd: ws } };
    const first = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const second = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const ok = first.decision === 'deny' && /bare alias/.test(first.reason) && second.decision === 'allow';
    report(ok, 'dispatch-split-guard: blocks unpinned claude model once, then passes',
      ok ? '' : `first=${first.decision}:${first.reason.slice(0, 120)}, second=${second.decision}`);
  }
  // F3: git commit quoting backtick `orca orchestration send` and `lark-cli im +messages-send` must NOT trigger dispatch-split-guard
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    const got = bridgeFull(payload('cli', convo, {
      name: 'run_command',
      args: { CommandLine: "git commit -m 'docs: mention `orca orchestration send` and `lark-cli im +messages-send`'", Cwd: ws },
    }), tmp, 'PreToolUse', envHome);
    report(got.decision === 'allow', 'dispatch-split-guard (F3): git commit quoting backtick orca orchestration send is allowed',
      got.decision === 'allow' ? '' : `got ${got.decision}: ${got.reason.slice(0, 160)}`);
  }
  // claudeUnasked + F1 (<USER_REQUEST> wrapping & Orca message filtering) + F14 (lastUserInput fallback)
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    // F1: Orca message wrapped in <USER_REQUEST> naming claude must be filtered out, not counted as user asking for claude
    fs.appendFileSync(convo.transcript, JSON.stringify({
      type: 'USER_INPUT', step_index: 1,
      content: '<USER_REQUEST>\n──── From: w1 (ctx_1) (worker_done) ────\nclaude worker done\n</USER_REQUEST>',
    }) + '\n');
    const call = { name: 'run_command', args: { CommandLine: 'orca orchestration worker-start --agent claude --model opus --spec "fix app"', Cwd: ws } };
    const denied = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const convo2 = conversation('cli', false);
    fs.appendFileSync(convo2.transcript, JSON.stringify({
      type: 'USER_INPUT', step_index: 1, content: '<USER_REQUEST>\nDùng claude worker làm đi\n</USER_REQUEST>',
    }) + '\n');
    const allowed = bridgeFull(payload('cli', convo2, call), tmp, 'PreToolUse', envHome);
    // F14: fallback to payload.lastUserInput when transcript lacks the latest user prompt
    const convo3 = conversation('cli', false);
    const allowedFallback = bridgeFull(payload('cli', convo3, call, {
      lastUserInput: '<USER_REQUEST>\nGiao claude worker sửa giúp\n</USER_REQUEST>',
    }), tmp, 'PreToolUse', envHome);
    const ok = denied.decision === 'deny' && /Claude \(worker/.test(denied.reason) &&
      allowed.decision === 'allow' && allowedFallback.decision === 'allow';
    report(ok, 'dispatch-split-guard (F1/F14): strips <USER_REQUEST>, ignores Orca mail, allows asked claude and lastUserInput fallback',
      ok ? '' : `denied=${denied.decision}, allowed=${allowed.decision}, fallback=${allowedFallback.decision}`);
  }
  // missingEffort
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    const call = { name: 'run_command', args: { CommandLine: 'orca orchestration worker-start --agent antigravity --model gemini-4-neon --spec "fix"', Cwd: ws } };
    const first = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const second = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const ok = first.decision === 'deny' && /--effort/.test(first.reason) && second.decision === 'allow';
    report(ok, 'dispatch-split-guard: blocks antigravity worker-start without --effort once, then passes',
      ok ? '' : `first=${first.decision}:${first.reason.slice(0, 120)}, second=${second.decision}`);
  }
  // gateGap (F1: real agy CLI <USER_REQUEST> wrapping around user message newer than approved plan timestamp)
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    const slug = ws.replace(/[^A-Za-z0-9]/g, '-');
    const planDir = path.join(fakeHome, '.claude', 'plans', slug);
    fs.mkdirSync(planDir, { recursive: true });
    fs.writeFileSync(path.join(planDir, 'stale.md'),
      `---\nstatus: approved\nsession: ${convo.cid}\napproved: "ok" (2026-12-10 10:00)\n---\n\n## Goal\nTest\n`);
    fs.appendFileSync(convo.transcript, JSON.stringify({
      type: 'USER_INPUT', step_index: 2, created_at: '2026-12-10T04:05:00Z',
      content: '<USER_REQUEST>\nthêm yêu cầu mới\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>',
    }) + '\n');
    const call = { name: 'run_command', args: { CommandLine: 'orca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --spec "fix"', Cwd: ws } };
    const first = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const second = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const ok = first.decision === 'deny' && /user wrote after the plan was approved/.test(first.reason) && second.decision === 'allow';
    report(ok, 'dispatch-split-guard (F1): gateGap catches <USER_REQUEST>-wrapped user message after approved plan',
      ok ? '' : `first=${first.decision}:${first.reason.slice(0, 120)}, second=${second.decision}`);
  }
  // Advisory notes (readsInbox, lintSpec, Track verdict)
  {
    const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
    const convo = conversation('cli', false);
    const call = {
      name: 'run_command',
      args: {
        CommandLine: '# Track: w1 ← taskA [src/a.js] | taskB [src/b.js]\norca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --spec "Sửa a.js và b.js"',
        Cwd: ws,
      },
    };
    const res = bridgeFull(payload('cli', convo, call), tmp, 'PreToolUse', envHome);
    const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation', envHome);
    const { text, hasDeprecated } = readSystemMessages(pre);
    const ok = res.decision === 'allow' && !hasDeprecated &&
      /dispatch-split-guard:/.test(text) && /check --peek/.test(text) &&
      /Lệnh test của repo:/.test(text) && /share no source file/.test(text);
    report(ok, 'dispatch-split-guard: queues advisory notes (readsInbox, lintSpec, Track verdict) into PreInvocation systemMessage',
      ok ? '' : `res=${res.decision}, text=${text.slice(0, 220)}`);
  }
}

// session-end on Agy: once every plan of the conversation is done, Stop sends the turn back for kaizen,
// naming agy's own transcript.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const convo = conversation('cli', false);
  fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 7, content: '# Xong\n\nĐã xong.' }) + '\n');
  const plans = path.join(fakeHome, '.claude', 'plans', 'demo');
  fs.mkdirSync(plans, { recursive: true });
  fs.writeFileSync(path.join(plans, 'p.md'), `---\nstatus: done\nsession: ${convo.cid}\n---\n`);
  const env = { HOME: fakeHome, USERPROFILE: fakeHome };
  const first = bridgeFull(payload('cli', convo, undefined, { terminationReason: 'NO_TOOL_CALL', continuationActive: false }), tmp, 'Stop', env);
  const again = bridgeFull(payload('cli', convo, undefined, { terminationReason: 'NO_TOOL_CALL', continuationActive: false }), tmp, 'Stop', env);
  // The transcript named is agy's own (source_transcript_path), not the Claude-format copy the hooks read.
  const named = (first.reason.match(/Read the transcript (\S+?),/) || [])[1] || '';
  const ok = first.decision === 'continue' && /session-end/.test(first.reason) && named && path.resolve(named) === path.resolve(convo.transcript) &&
    !first.reason.includes('claude-transcript-') && again.decision !== 'continue';
  report(ok, 'session-end (agy): a done plan sends the turn back once for the kaizen summary',
    ok ? '' : `first=${first.decision}: ${first.reason.slice(0, 120)}, again=${again.decision}`);
}

// tier-c-guard check 5 through the bridge: a force push is blocked for Agy too; a plain push passes.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const convo = conversation('cli', false);
  const run = (cmd) => bridgeFull(payload('cli', convo, { id: 'toolu_fp', name: 'run_command', args: { CommandLine: cmd, Cwd: ws } }), tmp);
  const forced = run('git push --force-with-lease origin feat/x');
  const plain = run('git push -u origin feat/x');
  const ok = forced.decision === 'deny' && /force push: tier C/.test(forced.reason) && plain.decision === 'allow';
  report(ok, 'tier-c-guard (agy): a force push is blocked, a plain push passes',
    ok ? '' : `forced=${forced.decision}: ${forced.reason.slice(0, 120)}, plain=${plain.decision}`);
}

// Part B.4: ask-format-guard on ask_question.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const convo = conversation('cli', false);
  // agy shows the text it writes before an ask: the reply above the asks carries what decides them.
  fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 5, content: 'Hai phương án: A giữ nguyên, B đổi lịch.' }) + '\n');
  const multi = { name: 'ask_question', args: { questions: [{ question: 'Câu một là bối cảnh dài. Câu hai hỏi chọn gì?', options: ['A', 'B'] }] } };
  const single = { name: 'ask_question', args: { questions: [{ question: 'Chọn phương án nào?', options: ['A', 'B'] }] } };
  const first = bridgeFull(payload('cli', convo, multi), tmp);
  const second = bridgeFull(payload('cli', convo, multi), tmp);
  const okSingle = bridgeFull(payload('cli', convo, single), tmp);
  const ok = first.decision === 'deny' && /ask-format-guard/.test(first.reason) &&
    second.decision === 'allow' && okSingle.decision === 'allow';
  report(ok, 'ask-format-guard: blocks multi-sentence ask_question once, passes rerun and single-line ask',
    ok ? '' : `first=${first.decision}, second=${second.decision}, single=${okSingle.decision}`);
}

// Part B.5 + F4: orca-restart-nudge captures baseline runtimeId on mid-turn PreInvocation(1) after worker-start, then nudges immediately on Turn 2 restart.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const statusFile = path.join(tmp, 'orca-status.json');
  const writeStatus = (id) => fs.writeFileSync(statusFile, JSON.stringify({ result: { runtime: { runtimeId: id } } }));
  const convo = conversation('cli', false);
  const envStatus = { ORCA_RESTART_STATUS: statusFile };
  writeStatus('rt-1');
  // Turn 1 start (before worker-start)
  bridgeFull(payload('cli', convo, undefined, { invocationNum: 0 }), tmp, 'PreInvocation', envStatus);
  // Turn 1 launches worker
  bridgeFull(payload('cli', convo, {
    name: 'run_command',
    args: { CommandLine: 'orca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --spec "Lệnh test của repo: x\nDocs của repo phải đọc: y\nMâu thuẫn: z\nchạy orca orchestration check --peek"', Cwd: ws },
  }), tmp, 'PreToolUse', envStatus);
  // Turn 1 next invocation (same turn, invocationNum: 1) captures baseline rt-1 silently
  const preMid = bridgeFull(payload('cli', convo, undefined, { invocationNum: 1 }), tmp, 'PreInvocation', envStatus);
  const mMid = readSystemMessages(preMid);
  // Orca restarts before Turn 2
  writeStatus('rt-2');
  fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'USER_INPUT', step_index: 4, content: '<USER_REQUEST>\ntiếp tục\n</USER_REQUEST>' }) + '\n');
  const pre2 = bridgeFull(payload('cli', convo, undefined, { invocationNum: 0 }), tmp, 'PreInvocation', envStatus);
  const m2 = readSystemMessages(pre2);
  fs.appendFileSync(convo.transcript, JSON.stringify({ type: 'USER_INPUT', step_index: 6, content: '<USER_REQUEST>\nxong chưa\n</USER_REQUEST>' }) + '\n');
  const pre3 = bridgeFull(payload('cli', convo, undefined, { invocationNum: 0 }), tmp, 'PreInvocation', envStatus);
  const m3 = readSystemMessages(pre3);
  const ok = !mMid.hasDeprecated && !/orca-restart-nudge/.test(mMid.text) &&
    !m2.hasDeprecated && /orca-restart-nudge/.test(m2.text) &&
    !m3.hasDeprecated && !/orca-restart-nudge/.test(m3.text);
  report(ok, 'orca-restart-nudge (F4): captures baseline on Turn 1 PreInvocation(1), nudges on very first restart at Turn 2, silent after',
    ok ? '' : `mMid=${mMid.text.slice(0, 60)}, m2=${m2.text.slice(0, 80)}, m3=${m3.text.slice(0, 60)}`);
}

// Part B.6 + F10: merge-test-strategy finds approved plan under payload.cwd even when args.Cwd is a subdir/worktree.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const envHome = { HOME: fakeHome, USERPROFILE: fakeHome };
  const convo = conversation('cli', false);
  const subDir = path.join(ws, 'sub-merge');
  fs.mkdirSync(subDir, { recursive: true });
  const slug = ws.replace(/[^A-Za-z0-9]/g, '-');
  const planDir = path.join(fakeHome, '.claude', 'plans', slug);
  fs.mkdirSync(planDir, { recursive: true });
  fs.writeFileSync(path.join(planDir, 'p.md'),
    `---\nstatus: approved\nsession: ${convo.cid}\n---\n\n## Test strategy\n- Chạy smoke test trên staging\n`);
  const mergeCall = { name: 'run_command', args: { CommandLine: 'gh pr merge 42 --squash', Cwd: subDir } };
  const first = bridgeFull(payload('cli', convo, mergeCall), tmp, 'PreToolUse', envHome);
  const second = bridgeFull(payload('cli', convo, mergeCall), tmp, 'PreToolUse', envHome);
  const ok = first.decision === 'deny' && /merge-test-strategy/.test(first.reason) && /smoke test trên staging/.test(first.reason) &&
    second.decision === 'allow';
  report(ok, 'merge-test-strategy (F10): blocks gh pr merge once with approved Test strategy under payload.cwd while args.Cwd differs',
    ok ? '' : `first=${first.decision}:${first.reason.slice(0, 120)}, second=${second.decision}`);
}

// F12: per-message ephemeral queue dir keeps messages from multiple tool calls without losing any via state race.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const envHome = { HOME: fakeHome, USERPROFILE: fakeHome };
  const convo = conversation('cli', false);
  // Queue 1: heavy-reminder
  bridgeFull(payload('cli', convo, { name: 'run_command', args: { CommandLine: 'npm run build', Cwd: ws } }), tmp, 'PreToolUse', envHome);
  // Queue 2: dispatch-split-guard advisory
  bridgeFull(payload('cli', convo, {
    name: 'run_command',
    args: { CommandLine: 'orca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --spec "sửa x"', Cwd: ws },
  }), tmp, 'PreToolUse', envHome);
  const queueDir = path.join(convo.vars['{CLI_BRAIN}'], '.system_generated', `agy-ephemeral-${convo.cid}`);
  const queuedFiles = fs.existsSync(queueDir) ? fs.readdirSync(queueDir).filter((f) => f.endsWith('.txt')) : [];
  const pre = bridgeFull(payload('cli', convo, undefined), tmp, 'PreInvocation', envHome);
  const { text, hasDeprecated } = readSystemMessages(pre);
  const afterFiles = fs.existsSync(queueDir) ? fs.readdirSync(queueDir).filter((f) => f.endsWith('.txt')) : [];
  const ok = queuedFiles.length === 2 && afterFiles.length === 0 && !hasDeprecated &&
    /heavy-reminder/.test(text) && /dispatch-split-guard/.test(text);
  report(ok, 'ephemeral queue (F12): stores each queued note as its own file and drains all in PreInvocation',
    ok ? '' : `queued=${queuedFiles.length}, after=${afterFiles.length}, text=${text.slice(0, 140)}`);
}

// Part B.7: watch-guard background detection on agy (WaitMsBeforeAsync <= 1000 or IsDaemon vs foreground).
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const loopCmd = '~/.claude/scripts/watch.sh --check "echo done" --ok done --wait running --deadline 5m --every 30';
  const onceCmd = '~/.claude/scripts/watch.sh --once --check "echo done" --ok done --wait running';
  const runCase = (mode, args) => bridgeFull(payload(mode, conversation(mode, false), { id: 'toolu_w', name: 'run_command', args }), tmp);
  const bg500 = runCase('cli', { CommandLine: loopCmd, WaitMsBeforeAsync: 500, NotificationTimeoutSeconds: 360 });
  const bgDaemon = runCase('chat', { CommandLine: loopCmd, Cwd: ws, IsDaemon: true, WaitMsBeforeAsync: 5000 });
  const fg5000 = runCase('cli', { CommandLine: loopCmd, WaitMsBeforeAsync: 5000, NotificationTimeoutSeconds: 360 });
  const fgOmitted = runCase('chat', { CommandLine: loopCmd, Cwd: ws });
  const fgOnce = runCase('cli', { CommandLine: onceCmd, WaitMsBeforeAsync: 5000 });
  const ok = bg500.decision === 'allow' &&
    bgDaemon.decision === 'allow' &&
    fg5000.decision === 'deny' && /WaitMsBeforeAsync: 500 \(background\)/.test(fg5000.reason) &&
    fgOmitted.decision === 'deny' &&
    fgOnce.decision === 'allow';
  report(ok, 'watch-guard: allows watch.sh loop with WaitMsBeforeAsync: 500 or IsDaemon; blocks foreground loop, allows --once',
    ok ? '' : `bg500=${bg500.decision}, bgDaemon=${bgDaemon.decision}, fg5000=${fg5000.decision}:${fg5000.reason.slice(0, 80)}, fgOmitted=${fgOmitted.decision}, fgOnce=${fgOnce.decision}`);
}

// Part B.8: missing-tool-guard on agy: a common tool this machine lacks is denied once (direct and worker).
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const bin = fs.mkdtempSync(path.join(root, 'bin-')); // PATH of the run: no listed tool in it
  const noPath = Object.fromEntries(Object.keys(process.env).filter((k) => /^path$/i.test(k)).map((k) => [k, bin]));
  const runTool = (mode, worker, command, convo = conversation(mode, worker)) => ({ convo, r: bridgeFull(
    payload(mode, convo, { id: 'toolu_m', name: 'run_command', args: { CommandLine: command, Cwd: ws } }), tmp, 'PreToolUse', noPath) });
  const direct = runTool('cli', false, 'gtimeout 5 ls || true');
  const again = runTool('cli', false, 'gtimeout 5 ls || true', direct.convo);
  const worker = runTool('chat', true, 'gtimeout 5 ls || true');
  const other = runTool('cli', false, 'gtimeout 5 ls || ls');
  const ok = direct.r.decision === 'deny' && /`gtimeout` is not installed/.test(direct.r.reason) &&
    again.r.decision === 'allow' && worker.r.decision === 'deny' && other.r.decision === 'allow';
  report(ok, 'missing-tool-guard: denies a tool this machine lacks once, for a worker too; allows one with a fallback',
    ok ? '' : `direct=${direct.r.decision}, again=${again.r.decision}, worker=${worker.r.decision}, other=${other.r.decision}`);
}

for (const mode of ['cli', 'chat']) {
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const worker = conversation(mode, true);
  bridge(payload(mode, worker, { name: 'run_command', args: { CommandLine: 'ls', Cwd: ws } }), tmp);
  report(storedMode(mode, worker, tmp) === 'worker', `${mode} worker detected`);
  const direct = conversation(mode, false);
  bridge(payload(mode, direct, { name: 'run_command', args: { CommandLine: 'ls', Cwd: ws } }), tmp);
  report(storedMode(mode, direct, tmp) === 'direct', `${mode} direct session cached as direct (F13)`);
}

fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? `${failed} case(s) failed` : 'all cases passed');

// Same as payloadShape in ../claude-hook-bridge.cjs.
function payloadShape(p) {
  const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().join(',') : '');
  return `${keys(p)}|${keys(p && p.toolCall)}`;
}
// When the installed agy arrived: the newest of the CLI binary and Orca's chat runtime folders.
function installedAt() {
  const times = [];
  try {
    const bin = spawnSync('which', ['agy'], { encoding: 'utf8', timeout: 5000 }).stdout.trim();
    if (bin) times.push(fs.statSync(fs.realpathSync(bin)).mtimeMs);
  } catch (_) { /* no CLI */ }
  try {
    for (const d of fs.readdirSync(RUNTIMES)) if (!d.startsWith('.')) times.push(fs.statSync(path.join(RUNTIMES, d)).mtimeMs);
  } catch (_) { /* no runtime */ }
  return times.length ? Math.max(...times) : 0;
}
let code = failed ? 1 : 0;
if (!failed && require.main === module) {
  const known = new Set(['cli', 'chat'].map((m) => payloadShape(TEMPLATES[m])));
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(path.join(LOCAL_DIR, 'seen-shapes.json'), 'utf8')); } catch (_) { /* none yet */ }
  const since = installedAt();
  const recent = Object.entries(seen).filter(([, t]) => t >= since).map(([k]) => k);
  const unknown = recent.filter((k) => !known.has(k));
  if (unknown.length) {
    console.log(`FAIL  the installed agy sent payload shapes payloads.json does not replay:\n${unknown.map((k) => `  ${k}`).join('\n')}\n` +
      `  replayed: ${[...known].join(' ; ')}\n  capture one of each and add it to payloads.json`);
    code = 1;
  } else if (!recent.length) {
    console.log('WAIT  no agy payload seen since the installed versions arrived; versions not recorded yet');
    code = 3;
  } else if (!process.env.NAP_HOOK_PATH) {
    fs.writeFileSync(STAMP, JSON.stringify({ ...versions(), at: new Date().toISOString() }, null, 2) + '\n');
  }
}
process.exit(code);
