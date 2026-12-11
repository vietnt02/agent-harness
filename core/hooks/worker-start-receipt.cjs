#!/usr/bin/env node
/**
 * worker-start-receipt.cjs - PostToolUse / PostToolUseFailure (Bash): after `orca orchestration
 * worker-start`, read the new dispatch back from Orca (`worker-show`), whatever the command filtered
 * out of its own output. Registered on both events: a call that exits non-zero (`ok:false`, a
 * `jq -e` check) fires PostToolUseFailure, with the output in `error`.
 * - failed or a lastError: print it with the lines of ~/.claude/skills/ntv-autopilot/ that mention it, so
 *   the guide is read before any guess or `**Cần bạn:**` (ntv-autopilot adapters/orca.md, Khi có sự cố).
 * - otherwise: remind that a receipt is a claim; the worker's terminal shows whether it took the spec.
 * - no dispatch id, or Orca unreachable: say so, and how to read the run instead.
 * - an antigravity worker: every running Orca agy chat server (`agy_acp_server`) must find
 *   `$GEMINI_HOME/config` -> ~/.gemini/config, or it runs without the global AGENTS.md and skills.
 *   Orca picks GEMINI_HOME itself, so a new Orca version or account can move it silently.
 * - a codex worker: Codex loads at most `project_doc_max_bytes` (~/.codex/config.toml, default 32768)
 *   of the worktree's `AGENTS.md` and drops the rest; its own warning shows only in the worker's
 *   chat, so a longer file is named here with the setting to raise.
 * - an antigravity worker while agy's versions differ from the last green fixture run: the fixtures replay
 *   detached (lib/fixture-replay.cjs); a FAIL is told on the launching session's first command after the replay
 *   ends (an agy coordinator: through the bridge, on any run_command; any session once it has waited 30 minutes).
 * After `orca orchestration send --to dispatch:<ctx>` to a worker not yet finished: the receipt only
 * says the message reached the mailbox. Whether a chat worker mid-turn gets it at once depends on
 * the Orca version (knowledge/orca.md: since 1.4.249 a send interrupts the turn of an agy chat
 * worker; earlier it waited Queued for the next `check --peek`). The worker's chat pane shows which;
 * `worker-stall.cjs` reads an agy worker, whose transcript `worker-read --source transcript` cannot read.
 * A send that starts a follow-up dispatch of a finished worker gets that dispatch's stall watch, as a
 * worker-start does. A worker that does not act on an
 * urgent message is the coordinator's own `worker-stop` plus a new dispatch on the same worktree,
 * never an ask to the user. A send to a worker whose terminal is released does not fail: Orca reopens
 * it as a new dispatch on the same worktree (`delivery=reopened`, its id in `dispatchId=`) launched
 * without `--model` or `--effort`, so the reminder, read from the send's own output, says to stop that
 * dispatch and start the task again with its model (ntv-autopilot adapters/orca.md). Output with no delivery (filtered)
 * falls back to the addressed worker's state; a finished one whose terminal went to a follow-up shows no
 * release, so a dispatch now active on its worktree in another terminal (`worker-list`) is the reopened one.
 * The new dispatch is `.result.dispatchId` of the receipt: other ids in the output (a dispatch the
 * error names, `--retry-of`, a chained worker-list) are not it. Fails open on any error.
 */
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { orcaDataDir, samePath, toSlash } = require('./lib/platform.cjs');
const { claim, release, writeJson } = require('./lib/fixture-replay.cjs');
const REPLAY = path.join(__dirname, 'lib', 'fixture-replay.cjs');

const GUIDE = path.join(os.homedir(), '.claude', 'skills', 'ntv-autopilot');
// A dispatch the command really runs (not the words inside a quoted string or a heredoc): the
// parser dispatch-split-guard judges with.
const { workerStarts } = require('./dispatch-split-guard.cjs');
const dispatches = (command) => workerStarts(command).segs.length > 0;
const DISPATCH = /(?:^|[;&|({\n]\s*|\b(?:then|do)\s+)(?:\w+=\S*\s+)*orca\s+orchestration\s+worker-start\b/;
const HELP = /\bworker-start\b[^;&|\n]*\s(?:--help|-h)\b/;
const ID = /\b(term|ctx|task|run|wtr)_[0-9a-f-]+/g;
const MAX_IDS = 3;
const FALLBACK = 'đọc `orca orchestration worker-list --run <run> --json` (`workerState`) và ' +
  '`worker-show --dispatch <ctx> --json` (`.result.worker.lastError`) trước khi báo worker đang chạy.';

const AGY_CONFIG = path.join(os.homedir(), '.gemini', 'config');
const ANTIGRAVITY = /--agent[\s=]+["']?antigravity(?![\w-])/;
const CODEX = /--agent[\s=]+["']?codex(?![\w-])/;
const CODEX_CONFIG = path.join(os.homedir(), '.codex', 'config.toml');
const CODEX_DOC_DEFAULT = 32768;

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: 'utf8', timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// Guide lines mentioning the error, table rows first. The error is
// cut at its ids (the guide writes them `term_…`): each piece of 12+ characters is tried, then the
// first 20 characters of the whole error.
function guideLines(error) {
  const pieces = error.split(ID).filter((p, i) => i % 2 === 0).map((p) => p.trim().replace(/[\s([{:,;.]+$/, '')).filter((p) => p.length >= 12);
  for (const key of [...pieces.map((p) => p.slice(0, 40)), error.slice(0, 20)]) {
    let out = '';
    try { out = run('grep', ['-rnF', '--include=*.md', '-e', key, GUIDE]); } catch (_) { continue; }
    const lines = out.split('\n').filter(Boolean).map((l) => l.replace(GUIDE + '/', 'ntv-autopilot/').replace(GUIDE + '\\', 'ntv-autopilot/'));
    const row = (l) => /^[^:]+:\d+:\|/.test(l);
    if (lines.length) return [...lines.filter(row), ...lines.filter((l) => !row(l))].slice(0, 3).map((l) => l.slice(0, 260));
  }
  return [];
}

function describe(dispatch, env) {
  // Orca 1.4.246 prints a concise record; `--full` keeps `.result.worker`. A paired server's worker is read there.
  const where = env && env !== 'local' ? ['--environment', env] : [];
  const w = JSON.parse(run('orca', ['orchestration', 'worker-show', ...where, '--dispatch', dispatch, '--json', '--full'])).result.worker;
  const read = `\`orca orchestration worker-read${where.length ? ` --environment ${env}` : ''} --dispatch ${dispatch} --source auto\``;
  if (w.state !== 'failed' && !w.lastError) {
    return `${dispatch}: state=${w.state}. Receipt chưa chứng minh worker nhận việc: ${read} phải thấy agent đang làm spec ` +
      'trước khi báo "đang chờ".';
  }
  const head = `${dispatch}: state=${w.state}, stage=${w.stage}, lastError="${w.lastError || ''}". ` +
    `Trước hết đọc ${read} (agent đã nhận spec? đang chạy?).`;
  if (!w.lastError) return `${head} Không có lastError: đọc ${read} và bảng Khi có sự cố trong adapters/orca.md của ntv-autopilot trước khi kết luận.`;
  const refs = guideLines(w.lastError);
  return refs.length
    ? `${head} Guide nhắc tới lỗi này, đọc các dòng sau trước mọi bước khác (kể cả trước khi hỏi user):\n${refs.map((r) => `    ${r}`).join('\n')}`
    : `${head} Guide không nhắc tới lỗi này: đọc ${read} trước khi kết luận; chưa tra xong thì không nhờ user.`;
}

// GEMINI_HOME of each running Orca agy chat server (`ps -E` prints its env after the argv; the value
// may hold spaces, so it runs to the next ` name=`, `_` and lower case included).
// On win32, where `ps -E` does not exist, Orca's chat home <orcaData>/antigravity-chat when it exists:
// agy run in a terminal (no Orca chat) never creates it, so there is no chat config to check.
function acpHomes(platform = process.platform, dataDir = orcaDataDir) {
  if (platform === 'win32') {
    const home = path.join(dataDir(), 'antigravity-chat');
    return fs.existsSync(home) ? [home] : [];
  }
  let pids = [];
  try { pids = run('pgrep', ['-f', 'agy_acp_server']).split('\n').filter(Boolean); } catch (_) { return []; }
  const homes = pids.map((pid) => {
    try { return /\sGEMINI_HOME=(.+?)(?=\s[A-Za-z_][A-Za-z0-9_]*=|$)/.exec(run('ps', ['-E', '-o', 'command=', '-p', pid]))?.[1]; } catch (_) { return null; }
  });
  return [...new Set(homes.filter(Boolean))];
}

// One line per agy chat home whose `config` does not resolve to ~/.gemini/config.
function agyConfigLines(homes = acpHomes(), target = AGY_CONFIG) {
  let want;
  try { want = fs.realpathSync(target); } catch (_) { return []; }
  return homes.filter((h) => {
    try {
      const configPath = path.join(h, 'config');
      return !samePath(fs.realpathSync(configPath), want);
    } catch (_) {
      return true;
    }
  })
    .map((h) => `agy chat chạy với GEMINI_HOME="${h}" mà "${h}/config" không trỏ về ${target}: worker và phiên chat ` +
      `agy chạy thiếu AGENTS.md, rules toàn cục và skills. "${h}/config" là thư mục thật thì chuyển nó đi trước; rồi ` +
      `\`ln -sfn ${target} '${h}/config'\` (gỡ: \`rm '${h}/config'\`).`);
}

// The agy versions installed now (CLI on PATH, Orca's chat runtimes) differ from the ones
// ~/.gemini/config/bridge-fixtures last passed on: a new version can change the hook payload, so the
// fixtures are replayed, detached (lib/fixture-replay.cjs), and this returns at once: a worker launch never
// waits on the run. The runner records the versions when green; its verdict lands in last-run.json, which
// `pendingReplayLines` tells the session that launched it. One replay at a time (a lock directory, so two launches
// at once start one); a finished one (WAIT, FAIL) is run again at the next antigravity launch.
function agyVersionLines(stampFile = path.join(os.homedir(), '.gemini', 'config', 'bridge-fixtures', 'tested-versions.json'),
  runtimesDir = path.join(orcaDataDir(), 'agent-runtimes', 'antigravity'),
  cli = (() => { try { return run('agy', ['--version']); } catch (_) { return ''; } })(),
  session = '') {
  let tested;
  try { tested = JSON.parse(fs.readFileSync(stampFile, 'utf8')); } catch (_) { tested = null; }
  if (!tested || typeof tested !== 'object' || !Array.isArray(tested.runtimes)) tested = { cli: '', runtimes: [] };
  let runtimes = [];
  try { runtimes = fs.readdirSync(runtimesDir).filter((d) => !d.startsWith('.')).sort(); } catch (_) { runtimes = []; }
  const same = tested.cli === cli && JSON.stringify(tested.runtimes || []) === JSON.stringify(runtimes);
  if (same) return [];
  const dir = path.dirname(stampFile);
  const lock = path.join(dir, 'replay.lock');
  const started = claim(lock);
  if (!started) return [];
  try {
    const versions = { cli, runtimes, tested: { cli: tested.cli || '', runtimes: tested.runtimes || [] } };
    const child = spawn(process.execPath, [REPLAY, path.join(dir, 'run.cjs'), path.join(dir, 'last-run.json'), lock,
      JSON.stringify({ versions, session })], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    started(child.pid);
  } catch (_) { release(lock); }
  return [];
}

// A verdict waits this long for the session that launched the replay; after it, any session is told.
const REPLAY_OWNER_MS = 30 * 60 * 1000;

// The verdict of a finished replay nobody has been told yet, once, to the session that launched it: a FAIL,
// or the runner itself broken. Green and WAIT (no payload of the new version seen yet) stay quiet.
function pendingReplayLines(resultFile = path.join(os.homedir(), '.gemini', 'config', 'bridge-fixtures', 'last-run.json'),
  session = '', now = Date.now()) {
  let r;
  try { r = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch (_) { return []; }
  if (!r || r.state !== 'done' || r.reported) return [];
  const mine = !r.session || r.session === session || now - Date.parse(r.at) > REPLAY_OWNER_MS;
  if (!mine) return [];
  try { writeJson(resultFile, { ...r, reported: true }); } catch (_) { return []; }
  if (r.status === 0 || r.status === 3) return [];
  const v = r.versions || {};
  const tested = v.tested || {};
  const runner = path.join(path.dirname(resultFile), 'run.cjs');
  const stdout = String(r.stdout || '');
  const tail = stdout.split('\n').filter((l) => /^(FAIL|  )/.test(l)).slice(0, 8).join('\n');
  // No FAIL line: the runner itself broke before judging anything, which says nothing of the guards.
  if (!/^FAIL/m.test(stdout)) {
    const errLines = String(r.stderr || '').split('\n');
    const err = errLines.find((l) => /^\w*Error\b/.test(l)) || errLines.find((l) => /\S/.test(l)) ||
      (r.status === null ? `bị dừng (${r.signal || 'timeout'})` : `exit ${r.status}`);
    return [`agy đổi bản (CLI ${tested.cli || '?'} → ${v.cli || '?'}) nhưng fixture bridge không chạy được, nên chưa kiểm được ` +
      `guard của agy: \`node ${runner}\` lỗi: ${err.trim().slice(0, 200)}`];
  }
  return [`agy đổi bản (CLI ${tested.cli || '?'} → ${v.cli || '?'}, runtime chat ${(tested.runtimes || []).join(',') || '?'} → ` +
    `${(v.runtimes || []).join(',') || '?'}) và fixture bridge FAIL: guard của agy có thể bỏ sót mà không báo. ` +
    `\`node ${runner}\` cho chi tiết:\n${tail}`];
}

// The receipts in the output: `.result.dispatchId` of each JSON block, else the ids of a filtered one
// (never from a chained worker-list, whose dispatches are old ones), and the error message of an
// `ok:false` receipt.
function receipts(output, max = MAX_IDS) {
  const ids = [];
  const errors = [];
  const codes = [];
  const blocks = [...(output.match(/^\{[\s\S]*?^\}/gm) || []), ...output.split('\n').filter((l) => /^\{.*\}\s*$/.test(l))];
  for (const block of blocks) {
    try {
      const r = JSON.parse(block);
      if (r.result?.dispatchId) ids.push(r.result.dispatchId);
      if (r.ok === false && r.error?.message) errors.push(r.error.message);
      if (r.ok === false && r.error?.code) codes.push(r.error.code);
    } catch (_) { /* not a receipt */ }
  }
  // A filtered receipt: `"dispatch":"ctx_…"` fields, bare `ctx_…` lines (`jq -r .result.dispatchId`),
  // the text receipt (`Worker ctx_… [ready] for task_…`), or the one-line concise one
  // (`dispatchId=ctx_… taskId=… state=ready …`), which has no `liveness=`, unlike the rows of a chained
  // `worker-list` or `worker-show`.
  if (!ids.length && !/"workers"\s*:/.test(output)) {
    for (const m of output.matchAll(/"dispatch(?:Id)?"\s*:\s*"(ctx_[0-9a-f]+)"/g)) ids.push(m[1]);
    for (const m of output.matchAll(/^(ctx_[0-9a-f]+)\s*$/gm)) ids.push(m[1]);
    for (const m of output.matchAll(/^Worker (ctx_[0-9a-f]+) \[/gm)) ids.push(m[1]);
    for (const m of output.matchAll(/^dispatchId=(ctx_[0-9a-f]+) taskId=(?![^\n]*\sliveness=)/gm)) ids.push(m[1]);
  }
  if (/^\s*(error:?\s*)?selector_not_found\b/im.test(output)) codes.push('selector_not_found');
  return { ids: [...new Set(ids)].slice(0, max), errors: [...new Set(errors)], codes: [...new Set(codes)] };
}

const SEND = /(?:^|[;&|({\n]\s*|\b(?:then|do)\s+)(?:\w+=\S*\s+)*orca\s+orchestration\s+send\b/;
const SEND_HELP = /\bsend\b[^;&|\n]*\s(?:--help|-h)\b/;
const DONE = new Set(['succeeded', 'failed', 'stopped', 'abandoned']);

// The dispatches a `send` command addresses with `--to dispatch:<ctx>`.
function sendTargets(command) {
  if (!SEND.test(command)) return [];
  return [...new Set([...command.matchAll(/--to[\s=]+["']?dispatch:(ctx_[0-9a-f]+)/g)].map((m) => m[1]))];
}

// The bytes of project docs Codex loads (`project_doc_max_bytes`, a top-level key of its config).
function codexDocCap(file = CODEX_CONFIG) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return CODEX_DOC_DEFAULT; }
  const top = text.split(/^\s*\[/m)[0];
  const m = /^\s*project_doc_max_bytes\s*=\s*(\d[\d_]*)/m.exec(top);
  return m ? Number(m[1].replace(/_/g, '')) : CODEX_DOC_DEFAULT;
}

// A line for each worktree whose AGENTS.md (AGENTS.override.md when present) is longer than `cap`.
function codexDocLines(worktrees, cap = codexDocCap()) {
  const lines = [];
  for (const dir of worktrees) {
    const file = ['AGENTS.override.md', 'AGENTS.md'].map((n) => path.join(dir, n)).find((f) => fs.existsSync(f));
    if (!file) continue;
    const size = fs.statSync(file).size;
    if (cap === 0) {
      lines.push(`\`project_doc_max_bytes = 0\` trong \`~/.codex/config.toml\`: Codex không nạp \`${file}\` (${size} byte); ` +
        'đặt lại khoá đó quá độ dài file, rồi giao lại worker.');
    } else if (size > cap) {
      lines.push(`Codex chỉ nạp ${cap} byte đầu của \`${file}\` (${size} byte): worker thiếu phần luật cuối file mà không biết. ` +
        'Nâng `project_doc_max_bytes` (khoá top-level của `~/.codex/config.toml`) quá độ dài đó, rồi giao lại worker.');
    }
  }
  return lines;
}

// The worktree path of a dispatch, from Orca's `<repo id>::<path>` (the path itself may hold `::`).
function worktreeOf(dispatch, env) {
  const where = env && env !== 'local' ? ['--environment', env] : [];
  const id = String(JSON.parse(run('orca', ['orchestration', 'worker-show', ...where, '--dispatch', dispatch, '--json', '--full'])).result?.worker?.worktreeId || '');
  const i = id.indexOf('::');
  return i < 0 ? null : id.slice(i + 2);
}

// { state, exited } of a dispatch from `worker-show --full`: Orca does not say whether the agent
// is mid-turn (`projection.stage.activity` stays "unknown"), only whether its session exited.
function showState(d, env) {
  const where = env && env !== 'local' ? ['--environment', env] : [];
  const r = JSON.parse(run('orca', ['orchestration', 'worker-show', ...where, '--dispatch', d, '--json', '--full'])).result;
  const exited = r.projection?.liveness?.verdict === 'exited' || r.observation?.status === 'exited';
  return { state: r.worker?.state, exited, released: r.terminalResource?.releaseState === 'released', worktree: r.worker?.worktreeId,
    terminal: r.dispatch?.assigneeHandle || r.worker?.terminal };
}

// Workers whose terminal is still active, from `worker-list` (concise rows: dispatchId, state, terminal, workspace).
function activeWorkers(env) {
  const where = env && env !== 'local' ? ['--environment', env] : [];
  const r = JSON.parse(run('orca', ['orchestration', 'worker-list', ...where, '--terminal-state', 'active', '--json'])).result;
  return Array.isArray(r) ? r : (r?.workers || []);
}

// The dispatches the send's own output says Orca opened for a released worker: `delivery=reopened …
// dispatchId=<ctx>` on one line (concise view), or `"delivery":"reopened"` then `"dispatchId"` in one
// object (`--json`). Orca hands a terminal to its newest follow-up, so the addressed dispatch itself may
// show no released terminal: the output is what tells.
// Dispatch ids a send's output names besides those it addressed and those Orca reopened: a follow-up
// started on a finished worker's terminal, which needs its own stall watch.
// Only lines of a send receipt (they carry `delivery`): a `worker-list` chained after the send names other dispatches.
function followUpsIn(output, targets = []) {
  const text = String(output || '').split('\n').filter((l) => /\bdelivery\b/.test(l)).join('\n');
  const ids = [...text.matchAll(/\bdispatchId=(ctx_[0-9a-f]+)/g), ...text.matchAll(/"dispatchId"\s*:\s*"(ctx_[0-9a-f]+)"/g)].map((m) => m[1]);
  const skip = new Set([...targets, ...reopenedIn(text)]);
  return [...new Set(ids)].filter((id) => !skip.has(id));
}

function reopenedIn(output) {
  const text = String(output || '');
  return [...new Set([...text.matchAll(/\bdelivery=reopened\b[^\n]*?\bdispatchId=(ctx_[0-9a-f]+)/g),
    ...text.matchAll(/"delivery"\s*:\s*"reopened"[^{}]*?"dispatchId"\s*:\s*"(ctx_[0-9a-f]+)"/g)].map((m) => m[1]))];
}

// `--worktree` of the old worktree, from Orca's `<repo id>::<path>` (the path itself may hold `::`).
function worktreeArg(id) {
  const i = String(id || '').indexOf('::');
  return i < 0 ? '`--worktree` cũ (`worker.worktreeId` trong `worker-show --json --full`)' : `\`--worktree 'path:${String(id).slice(i + 2)}'\``;
}

// A worker started with `--on <server>` (or read with `--environment`) runs on a paired Orca: `worker-stop`
// and `worker-release` from this machine fail there (`session_caller_host_boundary`), so stopping it is
// closing its terminal on that server (ntv-autopilot adapters/orca.md, knowledge orca.md).
const pairedEnv = (command) => (String(command || '').replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ' ')
  .match(/--(?:on|environment)[\s=]+([\w.-]+)/) || [])[1];
const stopCmd = (id, env) => (env && env !== 'local'
  ? `\`orca terminal close --environment ${env} --terminal <handle>\` (handle: trường \`terminal\` của \`orca orchestration worker-show --environment ${env} --dispatch ${id} --json\`; \`worker-stop\` từ máy này bị từ chối với worker trên máy ghép cặp)`
  : `\`orca orchestration worker-stop --dispatch ${id}\``);

const restart = (worktree, env) => 'rồi giao lại bằng `worker-start --spec-file` (spec cũ, nội dung tin, câu kiểm hộp thư) kèm ' +
  (env && env !== 'local' ? `\`--on ${env}\`, ` : '') +
  `${worktreeArg(worktree)}, \`--agent\`, \`--model\`, \`--effort\` chọn theo ntv-autopilot stages/build.md § 2, vì launch của dispatch mở lại là null (ntv-autopilot adapters/orca.md).`;

// The reminders for a send: one per dispatch its output says Orca reopened; then one per addressed worker
// (`show` reads its state): released while the output shows no delivery at all (filtered), or not finished.
// A finished worker whose terminal went to a follow-up shows no release itself: with the output filtered,
// a dispatch now running on its worktree in another terminal (`list`) is the one Orca reopened.
function sendLines(command, output = '', show = showState, list = activeWorkers) {
  if (!SEND.test(command)) return [];
  const env = pairedEnv(command);
  // Every command printed for a worker on a paired server reads that server.
  const at = env && env !== 'local' ? ` --environment ${env}` : '';
  const read = (d) => { try { return show(d, env); } catch (_) { return null; } };
  const reopened = reopenedIn(output).map((id) => `${id}: \`send\` vừa in \`delivery=reopened\`: Orca mở lại worker đã release ` +
    `thành dispatch này, chạy không kèm \`--model\`, \`--effort\`. Chạy ${stopCmd(id, env)}, ` +
    restart(read(id)?.worktree, env));
  const delivered = /\bdelivery"?\s*[=:]/.test(String(output || ''));
  // `--help` sends nothing, so it gets no reminder from state; a `-h` inside a message body only costs that part.
  return [...reopened, ...(SEND_HELP.test(command) ? [] : sendTargets(command)).flatMap((d) => {
    const st = read(d);
    if (!st) return [];
    if (st.state === 'succeeded' && st.released) {
      if (delivered) return [];
      return [`${d} (state=succeeded, terminal released): Orca mở lại worker đã release khi nhận \`send\`, thành dispatch mới chạy ` +
        'không kèm `--model`, `--effort`, mà output không cho thấy `delivery=`. Tìm dispatch đó ở `orca orchestration worker-list' + at + ' --json` ' +
        `(mới nhất trước${st.worktree ? `, \`workspace\` = \`${st.worktree}\`` : ''}), kiểm \`dispatch.followUpOf\` = \`${d}\` bằng ` +
        '`orca orchestration worker-show' + at + ' --dispatch <id> --json --full`; đúng thì ' + stopCmd('<id đó>', env) + ', ' +
        restart(st.worktree, env)];
    }
    if (DONE.has(st.state)) {
      if (delivered || !st.worktree) return [];
      let rows = [];
      try { rows = list(env) || []; } catch (_) { /* unreadable: silent */ }
      return rows.filter((w) => w.workspace === st.worktree && w.dispatchId !== d && !DONE.has(w.state) &&
        w.terminal && w.terminal !== st.terminal).map((w) => `${w.dispatchId} (state=${w.state}, terminal ${w.terminal}): ` +
        `output của \`send\` tới ${d} không có \`delivery=\` (bị lọc), và trên worktree của nó vừa có dispatch này chạy ở terminal ` +
        `khác. Đó là dấu hiệu Orca mở lại worker đã release (terminal thuộc follow-up mới nhất nên ${d} không báo released), chạy ` +
        'không kèm `--model`, `--effort`. Kiểm `dispatch.followUpOf` bằng ' +
        `\`orca orchestration worker-show${at} --dispatch ${w.dispatchId} --json --full\`; thuộc chuỗi của ${d} thì ` +
        `${stopCmd(w.dispatchId, env)}, ` + restart(st.worktree, env));
    }
    if (st.exited) {
      return [`${d} (state=${st.state}): session của worker đã thoát, tin sẽ không tới. Đừng báo user là worker đã nhận; ` +
        'chạy lại task (`--retry-of`) hoặc giao worker mới.'];
    }
    return [`${d} (state=${st.state}): \`ok:true\` chỉ là tin đã vào hộp thư. Worker Chat đang trong lượt nhận tin ngay hay ở lần ` +
      '`orca orchestration check --peek` kế tiếp tuỳ bản Orca (`~/.claude/knowledge/orca.md`); khung chat của worker cho thấy lượt mới. ' +
      `Gấp mà worker không làm theo tin trong vài phút (khung chat không có lượt mới, \`orca orchestration worker-read${at} --dispatch ${d} --source auto\` không thấy \`check --peek\`) → ` +
      `tự ${stopCmd(d, env)}, rồi giao worker mới bằng \`--spec-file\` gồm spec cũ, nội dung ` +
      `tin và câu kiểm hộp thư, cùng \`--worktree path:\` cũ${at ? ` và \`--on ${env}\`` : ''}; không nhờ user bấm Steer.`];
  })];
}

// The stall watch for each new dispatch, ready to run: wakes the coordinator when the worker ends, or
// its worktree (for an agy terminal worker, also its conversation DB) sits still for 10 minutes, or
// its transcript shows an API error streak. It reads no
// inbox (`check`), so it takes no message from Orca's wake-ups.
// `--model`/`--effort` of an antigravity worker-start, for worker-stall to check against the banner
// (Orca records no model for agy); '' for other agents, whose banner reads otherwise.
function launchArgs(command) {
  if (!ANTIGRAVITY.test(command)) return '';
  const flag = (n) => (new RegExp(`--${n}[\\s=]+["']?([\\w.-]+)`).exec(command) || [])[1];
  const model = flag('model');
  const effort = flag('effort');
  return model ? ` --model ${model}${effort ? ` --effort ${effort}` : ''}` : '';
}

// One command may start several workers (`worker-start … && worker-start …`): each segment keeps its
// own flags, and the i-th receipt id belongs to the i-th segment, since the segments run in order.
// When the ids do not line up with the segments (one failed, or the output was filtered), a launch
// that every segment shares still applies; otherwise none, so no worker is checked against another's
// model.
// Segments as dispatch-split-guard reads them (heredoc bodies, comments and quoted text left out). A
// segment whose flags come from a variable (`worker-start $ARGS`) is judged on the whole command.
const segments = (command) => workerStarts(command).segs;

function launchesFor(command, ids) {
  const per = segments(command).map((seg) => launchArgs(/\$/.test(seg) && !/--agent\b/.test(seg) ? command : seg));
  if (per.length === ids.length) return per;
  const shared = per.length && per.every((l) => l === per[0]) ? per[0] : '';
  return ids.map(() => shared);
}

function watchLines(ids, launch = '') {
  return ids.map((d, i) => {
    const w = `node ~/.claude/scripts/worker-stall.cjs --dispatch ${d}${Array.isArray(launch) ? launch[i] || '' : launch}`;
    return `Theo dõi treo cho ${d}: \`~/.claude/scripts/watch.sh --once --check "${w}" --ok done --wait running\`, rồi ` +
      'cùng lệnh bỏ `--once`, thêm `--deadline <thời lượng tới giờ đã hẹn user + biên, vd 2h30m> --every 120 --checkpoint 3000 --why-wait ' +
      '"worker đang làm, coordinator không làm thay"`, chạy background với `timeout: 3300000` (mặc định 30 phút ngắn hơn checkpoint 50 phút). `stale` là tín hiệu để đọc lại ' +
      'lệnh `worker-stall.cjs` trên hai lần cách vài phút, không phải để dừng hay chạy lại worker (ntv-autopilot stages/build.md § 3). ' +
      `Nhận \`worker_done\` của ${d} thì TaskStop bộ theo dõi này trước mọi việc khác: nó tự thoát sau đó cũng đánh thức thêm một lượt rỗng.`;
  });
}

module.exports = { pairedEnv, stopCmd, dispatches, DISPATCH, HELP, SEND, sendTargets, sendLines, followUpsIn, receipts, agyConfigLines, agyVersionLines, pendingReplayLines, watchLines, launchArgs, launchesFor, segments, acpHomes, codexDocCap, codexDocLines };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { hook_event_name: event, tool_name: tool, tool_input: input = {}, tool_response: resp = {}, error, session_id: session = '' } = JSON.parse(raw);
    const command = input.command || '';
    if (tool !== 'Bash') process.exit(0);
    const output = event === 'PostToolUseFailure'
      ? String(error || '')
      : typeof resp === 'string' ? resp : `${resp.stdout || ''}\n${resp.stderr || ''}`;
    // A fixture replay started by an earlier launch may have finished since: told on whatever Bash call comes next.
    let replay = [];
    try { replay = pendingReplayLines(undefined, session); } catch (_) { replay = []; }
    const replayContext = replay.length ? 'worker-start-receipt (fixture agy):\n' + replay.map((l) => `- ${l}`).join('\n') : '';
    if (event !== 'PostToolUseFailure' && !dispatches(command)) {
      const sent = sendLines(command, output);
      // A follow-up the send started on a finished worker: its stall watch, ready to run.
      if (SEND.test(command)) {
        const on = pairedEnv(command);
        sent.push(...watchLines(followUpsIn(output, sendTargets(command)), on && on !== 'local' ? ` --environment ${on}` : ''));
      }
      const parts = [sent.length ? 'worker-start-receipt (send):\n' + sent.map((l) => `- ${l}`).join('\n') : '', replayContext].filter(Boolean);
      if (parts.length) {
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: parts.join('\n') } }));
      }
      process.exit(0);
    }
    if (!dispatches(command) || HELP.test(command)) {
      if (replayContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event || 'PostToolUse', additionalContext: replayContext } }));
      process.exit(0);
    }
    const { ids, errors, codes } = receipts(output);
    const server = pairedEnv(command);
    let lines = ids.map((d) => { try { return describe(d, server); } catch (_) { return null; } }).filter(Boolean);
    if (!ids.length) {
      lines = [`Output không có dispatchId của receipt (bị lọc, hay lệnh lỗi trước khi giao): ${FALLBACK} Lọc output ` +
        '(`| tail`, `| grep`) làm mất receipt, nơi in lệnh theo dõi treo: lấy dispatchId vừa giao rồi chạy lệnh dưới, đừng kết thúc lượt khi chưa có nó.'];
      const on = pairedEnv(command);
      lines.push(...watchLines(['<dispatchId vừa giao>'], [on && on !== 'local' ? ` --environment ${on}` : '']));
    }
    else if (!lines.length) lines = [`Không đọc được ${ids.join(', ')} từ Orca: ${FALLBACK}`];
    if (ANTIGRAVITY.test(command)) lines.push(...agyConfigLines(), ...agyVersionLines(undefined, undefined, undefined, session));
    if (CODEX.test(command)) {
      const trees = ids.map((d) => { try { return worktreeOf(d, server); } catch (_) { return null; } }).filter(Boolean);
      lines.push(...codexDocLines(trees));
    }
    // A worker started with `--on <server>`: its stall watch reads that server.
    const away = server && server !== 'local' ? ` --environment ${server}` : '';
    const launch = launchesFor(command, ids);
    lines.push(...watchLines(ids, Array.isArray(launch) ? launch.map((l) => `${l || ''}${away}`) : `${launch || ''}${away}`));
    if (codes.includes('selector_not_found')) {
      lines.push('selector_not_found: `--worktree path:` chỉ nhận worktree của repo đã có trong Orca (`orca worktree ps --json` thấy nó); ' +
        'repo chưa có thì `orca repo add --path <repo>` trước, hoặc đặt worker ở worktree của repo đã có và đọc repo kia bằng `git -C`.');
    }
    for (const message of errors) {
      const refs = guideLines(message);
      lines.push(`ok:false "${message.slice(0, 200)}"` + (refs.length
        ? `. Guide nhắc tới lỗi này, đọc trước mọi bước khác:\n${refs.map((r) => `    ${r}`).join('\n')}`
        : '. Guide không nhắc tới lỗi này.'));
    }
    const context = 'worker-start-receipt:\n' + lines.map((l) => `- ${l}`).join('\n') + (replayContext ? `\n${replayContext}` : '');
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event || 'PostToolUse', additionalContext: context } }));
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
