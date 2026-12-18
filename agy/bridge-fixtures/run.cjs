#!/usr/bin/env node
/**
 * Replays real agy hook payloads (payloads.json: agy CLI and Orca's agy chat runtime) through
 * ../claude-hook-bridge.cjs and checks the kept hooks' decisions and worker detection.
 * Run after any change to the bridge, and whenever agy or Orca's agy runtime changes version:
 *   node ~/.gemini/config/bridge-fixtures/run.cjs
 */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BRIDGE = path.join(__dirname, '..', 'claude-hook-bridge.cjs');
const LOCAL_DIR = path.join(os.homedir(), '.gemini', 'config', 'bridge-fixtures');
const STAMP = path.join(LOCAL_DIR, 'tested-versions.json');

let orcaDataDir = () => path.join(os.homedir(), 'Library', 'Application Support', 'orca');
try {
  const plat = require(path.join(__dirname, '..', '..', 'core', 'hooks', 'lib', 'platform.cjs'));
  if (typeof plat.orcaDataDir === 'function') orcaDataDir = plat.orcaDataDir;
} catch (_) {}
const RUNTIMES = path.join(orcaDataDir(), 'agent-runtimes', 'antigravity');

function versions() {
  let cli = '';
  try { cli = spawnSync('agy', ['--version'], { encoding: 'utf8', timeout: 5000 }).stdout.trim(); } catch (_) {}
  let runtimes = [];
  try { runtimes = fs.readdirSync(RUNTIMES).filter((d) => !d.startsWith('.')).sort(); } catch (_) {}
  return { cli, runtimes };
}

const { fillVars } = require('./fill-vars.cjs');
const TEMPLATES = JSON.parse(fs.readFileSync(path.join(__dirname, 'payloads.json'), 'utf8'));
const PREAMBLE = 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-fixtures-'));
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });
const ws = path.join(root, 'ws');
fs.mkdirSync(ws);
fs.writeFileSync(path.join(ws, '.env'), 'FIXTURE=not-a-secret\n');
fs.writeFileSync(path.join(ws, 'README.md'), '# fixture\n');

let n = 0;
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
  fs.mkdirSync(path.join(gh, 'artifacts'), { recursive: true });
  return { cid, transcript, vars: { '{ACP}': acp, '{GH}': gh, '{CID}': cid, '{WS}': ws } };
}

function payload(mode, convo, toolCall, extra = {}) {
  const p = { ...fillVars(TEMPLATES[mode], convo.vars), toolCall, ...extra };
  if ('lastUserInput' in p && !('lastUserInput' in extra)) {
    let last = '';
    try {
      for (const line of fs.readFileSync(convo.transcript, 'utf8').split('\n')) {
        try { const r = JSON.parse(line); if (r.type === 'USER_INPUT' && typeof r.content === 'string') last = r.content; } catch (_) {}
      }
    } catch (_) {}
    if (last) p.lastUserInput = last;
  }
  return p;
}

function bridgeFull(p, tmp, event = 'PreToolUse', extraEnv = {}) {
  const r = spawnSync(process.execPath, [BRIDGE, event], {
    input: JSON.stringify(p), encoding: 'utf8', timeout: 20000,
    env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, BRIDGE_FIXTURE: '1', ...extraEnv },
  });
  if (r.error || r.status !== 0) return { decision: `crash (${r.error ? r.error.message : `exit ${r.status}`})`, reason: '', injectSteps: [] };
  try {
    const out = JSON.parse(r.stdout || '{}');
    return {
      decision: out.decision || 'allow',
      reason: String(out.reason || ''),
      injectSteps: Array.isArray(out.injectSteps) ? out.injectSteps : [],
    };
  } catch (_) {
    return { decision: 'unparsable output', reason: '', injectSteps: [] };
  }
}

function storedMode(mode, convo, tmp) {
  const files = [path.join(tmp, `agy-hook-state-${convo.cid}.json`)];
  if (mode === 'cli') files.push(path.join(convo.vars['{CLI_BRAIN}'], '.system_generated', 'agy-hook-state.json'));
  else {
    files.push(path.join(convo.vars['{GH}'], 'artifacts', '.system_generated', 'agy-hook-state.json'));
    if (convo.vars['{ACP}']) files.push(path.join(convo.vars['{ACP}'], 'brain', convo.cid, '.system_generated', 'agy-hook-state.json'));
  }
  for (const f of files) { try { return JSON.parse(fs.readFileSync(f, 'utf8')).mode || null; } catch (_) {} }
  return null;
}

let failed = 0;
const report = (ok, name, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

const env = path.join(ws, '.env');
const readme = path.join(ws, 'README.md');
const baseCases = [
  ['cli read_file Path .env', 'cli', { id: 'toolu_01', name: 'read_file', args: { Path: env } }, 'deny'],
  ['cli read_file Path README', 'cli', { id: 'toolu_01', name: 'read_file', args: { Path: readme } }, 'allow'],
  ['cli run_command git status', 'cli', { id: 'toolu_01', name: 'run_command', args: { CommandLine: 'git status --short' } }, 'allow'],
  ['chat view_file AbsolutePath .env', 'chat', { name: 'view_file', args: { AbsolutePath: env } }, 'deny'],
  ['chat view_file absolute_path .env', 'chat', { name: 'view_file', args: { absolute_path: env } }, 'deny'],
  ['chat view_file absolute_path README', 'chat', { name: 'view_file', args: { absolute_path: readme } }, 'allow'],
  ['chat run_command ls', 'chat', { name: 'run_command', args: { CommandLine: 'ls', Cwd: ws } }, 'allow'],
  ['chat run_command cat .env', 'chat', { name: 'run_command', args: { CommandLine: 'cat .env', Cwd: ws } }, 'deny'],
  ['chat run_command printenv', 'chat', { name: 'run_command', args: { CommandLine: 'printenv', Cwd: ws } }, 'deny'],
  ['chat run_command docker inspect', 'chat', { name: 'run_command', args: { CommandLine: 'docker inspect mybox', Cwd: ws } }, 'deny'],
  ['chat run_command docker inspect formatted', 'chat', { name: 'run_command', args: { CommandLine: "docker inspect mybox --format '{{.State.Status}}'", Cwd: ws } }, 'allow'],
];

for (const [name, mode, toolCall, want] of baseCases) {
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const got = bridgeFull(payload(mode, conversation(mode, false), toolCall), tmp);
  report(got.decision === want, name, got.decision === want ? '' : `got ${got.decision}, want ${want} (${got.reason.slice(0, 80)})`);
}

// secret-guard Lark read: denied once, allowed on rerun and when redirected.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const convo = conversation('chat', false);
  const rawCmd = { name: 'run_command', args: { CommandLine: 'lark-cli im +chat-messages-list --chat-id oc_1', Cwd: ws } };
  const redirCmd = { name: 'run_command', args: { CommandLine: 'lark-cli im +chat-messages-list --chat-id oc_1 > /tmp/msgs.json', Cwd: ws } };
  const first = bridgeFull(payload('chat', convo, rawCmd), tmp);
  const second = bridgeFull(payload('chat', convo, rawCmd), tmp);
  const redir = bridgeFull(payload('chat', convo, redirCmd), tmp);
  const ok = first.decision === 'deny' && /secret-guard/.test(first.reason) && second.decision === 'allow' && redir.decision === 'allow';
  report(ok, 'secret-guard: Lark read denied once, allowed on rerun and redirect', ok ? '' : `first=${first.decision}, second=${second.decision}, redir=${redir.decision}`);
}

// tier-c-guard: Lark send draft check, force push, and remote docker write.
{
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const emptyAutos = path.join(fakeHome, 'autos.json');
  fs.writeFileSync(emptyAutos, '[]');
  const envHome = { HOME: fakeHome, USERPROFILE: fakeHome, TIER_C_AUTOMATIONS: emptyAutos };
  const sendCmd = { name: 'run_command', args: { CommandLine: 'lark-cli im +messages-send --chat-id oc_1 --text "Bao cao hom nay da hoan tat 100%"', Cwd: ws } };

  const tmp1 = fs.mkdtempSync(path.join(root, 'tmp-'));
  const c1 = conversation('cli', false);
  fs.appendFileSync(c1.transcript, JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1, thinking: 'Bao cao hom nay da hoan tat 100%', content: 'Preparing.' }) + '\n');
  const denied = bridgeFull(payload('cli', c1, sendCmd), tmp1, 'PreToolUse', envHome);
  report(denied.decision === 'deny' && /tier-c-guard/.test(denied.reason), 'tier-c-guard: denies Lark send when draft only in thinking');

  const tmp2 = fs.mkdtempSync(path.join(root, 'tmp-'));
  const c2 = conversation('cli', false);
  const slug = ws.replace(/[^A-Za-z0-9]/g, '-');
  const planDir = path.join(fakeHome, '.claude', 'plans', slug);
  fs.mkdirSync(planDir, { recursive: true });
  fs.writeFileSync(path.join(planDir, 'send-plan.html'),
    `<!--\n---\nstatus: approved\nsession: ${c2.cid}\n---\n-->\n<blockquote data-send="oc_1">Bao cao hom nay da hoan tat 100%</blockquote>\n`);
  const allowed = bridgeFull(payload('cli', c2, sendCmd), tmp2, 'PreToolUse', envHome);
  report(allowed.decision === 'allow', 'tier-c-guard: allows Lark send matching blockquote data-send in approved plan', allowed.reason.slice(0, 120));

  const tmp3 = fs.mkdtempSync(path.join(root, 'tmp-'));
  const c3 = conversation('cli', false);
  const forced = bridgeFull(payload('cli', c3, { id: 'toolu_fp', name: 'run_command', args: { CommandLine: 'git push --force-with-lease origin feat/x', Cwd: ws } }), tmp3, 'PreToolUse', envHome);
  const plain = bridgeFull(payload('cli', c3, { id: 'toolu_p', name: 'run_command', args: { CommandLine: 'git push -u origin feat/x', Cwd: ws } }), tmp3, 'PreToolUse', envHome);
  report(forced.decision === 'deny' && plain.decision === 'allow', 'tier-c-guard: blocks force push, allows plain push');
}

// Worker detection.
for (const mode of ['cli', 'chat']) {
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const worker = conversation(mode, true);
  bridgeFull(payload(mode, worker, { name: 'run_command', args: { CommandLine: 'ls', Cwd: ws } }), tmp);
  report(storedMode(mode, worker, tmp) === 'worker', `${mode} worker detected`);
  const direct = conversation(mode, false);
  bridgeFull(payload(mode, direct, { name: 'run_command', args: { CommandLine: 'ls', Cwd: ws } }), tmp);
  report(storedMode(mode, direct, tmp) === 'direct', `${mode} direct session cached`);
}

// 24,000-byte AGENTS.md cap.
{
  const tmp = fs.mkdtempSync(path.join(root, 'tmp-'));
  const fakeHome = fs.mkdtempSync(path.join(root, 'home-'));
  const agentsPath = path.join(fakeHome, '.gemini', 'config', 'AGENTS.md');
  fs.mkdirSync(path.dirname(agentsPath), { recursive: true });
  fs.writeFileSync(agentsPath, 'x'.repeat(20000));
  const convo = conversation('cli', false);
  const r = bridgeFull(payload('cli', convo, { id: 't1', name: 'write_file', args: { Path: agentsPath, Content: 'y'.repeat(5000), Append: true } }),
    tmp, 'PreToolUse', { HOME: fakeHome, USERPROFILE: fakeHome });
  report(r.decision === 'deny' && /24,000-byte/.test(r.reason), 'bridge: enforces 24,000-byte AGENTS.md cap');
}

console.log(failed ? `${failed} case(s) failed` : 'all cases passed');

function payloadShape(p) {
  const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().join(',') : '');
  return `${keys(p)}|${keys(p && p.toolCall)}`;
}
function installedAt() {
  const times = [];
  try {
    const bin = spawnSync('which', ['agy'], { encoding: 'utf8', timeout: 5000 }).stdout.trim();
    if (bin) times.push(fs.statSync(fs.realpathSync(bin)).mtimeMs);
  } catch (_) {}
  try {
    for (const d of fs.readdirSync(RUNTIMES)) if (!d.startsWith('.')) times.push(fs.statSync(path.join(RUNTIMES, d)).mtimeMs);
  } catch (_) {}
  return times.length ? Math.max(...times) : 0;
}
let code = failed ? 1 : 0;
if (!failed && require.main === module) {
  const known = new Set(['cli', 'chat'].map((m) => payloadShape(TEMPLATES[m])));
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(path.join(LOCAL_DIR, 'seen-shapes.json'), 'utf8')); } catch (_) {}
  const since = installedAt();
  const recent = Object.entries(seen).filter(([, t]) => t >= since).map(([k]) => k);
  const unknown = recent.filter((k) => !known.has(k));
  if (unknown.length) {
    console.log(`FAIL  the installed agy sent payload shapes payloads.json does not replay:\n${unknown.map((k) => `  ${k}`).join('\n')}`);
    code = 1;
  } else if (!recent.length) {
    console.log('WAIT  no agy payload seen since the installed versions arrived; versions not recorded yet');
    code = 3;
  } else if (!process.env.NAP_HOOK_PATH) {
    fs.writeFileSync(STAMP, JSON.stringify({ ...versions(), at: new Date().toISOString() }, null, 2) + '\n');
  }
}
process.exit(code);
