/**
 * tests/nudges.test.cjs - the harness guides: checks that only shape process say it once and let the
 * call through; checks that guard what reaches others or locks the session still block.
 * Runs with `node --test "tests/*.test.cjs"`.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/isolated-temp.cjs');
const { spawnSync, execFileSync } = require('child_process');

const HOOKS = path.join(__dirname, '..', 'claude', 'hooks');
const sid = (name) => `nudge-${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// Runs a hook with a payload, HOME pointed at `home` when given.
function hook(name, payload, home) {
  const env = { ...process.env };
  if (home) Object.assign(env, { HOME: home, USERPROFILE: home });
  return spawnSync(process.execPath, [path.join(HOOKS, name)], { input: JSON.stringify(payload), encoding: 'utf8', env });
}
const context = (r) => {
  if (!r.stdout.trim()) return '';
  return JSON.parse(r.stdout).hookSpecificOutput?.additionalContext || '';
};
function transcriptWith(dir, text = 'sửa đi') {
  const t = path.join(dir, 't.jsonl');
  fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n');
  return t;
}

test('block-once: the first run of a command is held, the same command again passes', () => {
  // Its memory lives under the temp dir: a temp dir of the test's own, never the one live sessions use.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-once-'));
  try {
    const lib = JSON.stringify(path.join(HOOKS, 'lib', 'block-once.cjs'));
    const calls = [['s', 'h', 'ssh a reboot'], ['s', 'h', 'ssh a reboot'], ['s', 'h', 'ssh b reboot'], ['s', 'other', 'ssh a reboot'],
      ['s', 'h', 'ssh a reboot', 11 * 60 * 1000], ['', 'h', 'x']];
    const r = spawnSync(process.execPath, ['-e', `const { firstTime } = require(${lib}); const now = Date.now();
      process.stdout.write(JSON.stringify(${JSON.stringify(calls)}.map(([s, h, c, later]) => firstTime(s, h, c, now + (later || 0)))));`],
    { encoding: 'utf8', env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), [true, false, true, true, true, true],
      'held; passes again; another command is held once too; each hook keeps its own memory; held again after the TTL; no session: always held');
    assert.ok(fs.readdirSync(path.join(tmp, 'claude-block-once')).length > 0, 'its memory is in the temp dir it was given');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('rules-budget after Bash: a rule file over budget gets no nudge; CI holds those budgets', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-rb-'));
  try {
    fs.mkdirSync(path.join(home, '.claude', 'rules', 'mine'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'x'.repeat(20000));
    const res = hook('rules-budget.cjs', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, session_id: sid('rb') }, home);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '');
    // Nor an Edit or Write of a rule file over budget: CI holds it (tools/rules-budget.cjs).
    const rule = hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', tool_name: 'Write',
      tool_input: { file_path: path.join(home, '.claude', 'CLAUDE.md'), content: 'x'.repeat(30000) } }, home);
    assert.equal(rule.status, 0, rule.stderr);
    assert.equal(rule.stdout.trim(), '', 'a rule file is not this hook\'s business');
    // What it still guards: a session note's sections (rules/agent-harness/session-notes.md).
    const note = path.join(home, '.claude', 'session-notes', 'slug', 'n.md');
    fs.mkdirSync(path.dirname(note), { recursive: true });
    const write = (content) => hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: note, content } }, home);
    const head = '---\nsession: s\nstatus: open\nscope: x\n---\n\n';
    const ok = write(`${head}## Đang làm\n\n- a\n\n## Resume\n\n- b\n`);
    assert.equal(ok.status, 0, ok.stderr);
    const stray = write(`${head}## Đang làm\n\n- a\n\n## Lịch sử\n\n- b\n`);
    assert.equal(stray.status, 0, 'a cap is a reminder, the write runs');
    assert.match(context(stray), /## Lịch sử/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});



test('main-checkout-guard: a git write into the main checkout is said once; turning hooks off is always blocked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-mcg-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    const s = sid('mcg');
    const run = (command) => hook('main-checkout-guard.cjs', { session_id: s, cwd: dir, tool_name: 'Bash', tool_input: { command } });
    const first = run('git checkout -b feat');
    assert.equal(first.status, 2);
    assert.match(first.stderr, /worktree/);
    assert.equal(run('git checkout -b feat').status, 0, 'said once: the same command again passes');
    assert.equal(run("ssh web1 'sudo systemctl restart nginx'").status, 0, 'a remote write needs no Gate line any more');
    const off = 'git -c core.hooksPath=/dev/null commit -m x';
    assert.equal(run(off).status, 2);
    assert.equal(run(off).status, 2, 'bypassing a check stays blocked');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('watch-guard: an unwatched loop is held once; a session lock is always blocked', () => {
  const s = sid('wg');
  const run = (input) => hook('watch-guard.cjs', { session_id: s, cwd: os.tmpdir(), tool_name: 'Bash', tool_input: input });
  const loop = { command: 'while true; do ls; sleep 5; done', run_in_background: true };
  assert.equal(run(loop).status, 2);
  assert.equal(run(loop).status, 0, 'the same loop again passes');
  const msg = { command: "git commit -F - <<'EOF'\nfix: while waiting do not sleep\nEOF" };
  assert.equal(run(msg).status, 0, 'loop words in a commit message are text, not a poll');
  const py = { command: "python3 - <<'EOF'\nwhile x:\n    do(); ssh(); sleep(1)\nEOF" };
  assert.equal(run(py).status, 0, 'a Python heredoc is text');
  for (const runner of ['bash', 'ssh web1', 'sudo -u app -s']) {
    const loop = { command: `${runner} <<'EOF'\nwhile true; do uptime; sleep 5; done\nEOF`, run_in_background: true };
    assert.equal(run(loop).status, 2, `${runner} runs its heredoc: still read`);
  }
  const lock = { command: 'npm test', timeout: 300000 };
  assert.equal(run(lock).status, 2);
  assert.equal(run(lock).status, 2, 'a foreground lock stays blocked');
});

test('watch-guard: only a loop of this shell around remote calls is one; scripts and text are not (kaizen fixtures)', () => {
  const s = sid('wg-remote');
  const run = (input) => hook('watch-guard.cjs', { session_id: s, cwd: os.tmpdir(), tool_name: 'Bash', tool_input: input });
  for (const command of [
    "ssh -o ConnectTimeout=10 host 'R=x; for f in $(sudo -n find /srv -name \"*.log\"); do wc -l $f; done'",
    "ssh vps 'for d in a b; do docker exec sched airflow dags list-runs $d -o json | python3 -c 1; done'",
    "cat > /tmp/k.md <<'EOF'\nfor h in a b; do ssh $h uptime; done\nEOF",
    "cat >/tmp/k.md <<'EOF'\nx\nEOF\ncat > /tmp/l.md <<'EOF'\nfor h in a; do docker exec c airflow dags trigger d; done\nEOF",
    `python3 -c 'print(1)' "for h in a; do ssh $h x; done"`,
    'ssh vps cat /srv/x.log > /tmp/L; for o in 101 102 103; do grep -c $o /tmp/L; done',
    "glab mr update 590 --ready | tail -1 && glab api -X POST projects/a/merge_requests/590/pipelines | jq -r .id; for d in ctx_1 ctx_2; do orca orchestration worker-release --dispatch $d | tail -1; done",
  ]) assert.equal(run({ command, timeout: 110000 }).status, 0, command);
  const local = { command: 'for h in $(cat hosts); do ssh $h uptime; done' };
  assert.equal(run(local).status, 2, 'a local loop of remote calls over a list known only when it runs is held once');
  assert.equal(run(local).status, 0, 'and passes the second time');
});

test('watch-guard: a background `while read` over input and a foreground `for` over a few listed items pass; a wait or an open list is held (kaizen fixtures)', () => {
  const s = sid('wg-listed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-'));
  const run = (input) => hook('watch-guard.cjs', { session_id: s, cwd: dir, tool_name: 'Bash', tool_input: input });
  try {
    // The loops of a worktree setup script: walk a file list, no `sleep`, no remote call.
    fs.writeFileSync(path.join(dir, 'setup.sh'), "while IFS= read -r -d '' rel; do ln -sfn \"$rel\" x; done < <(git ls-files -z)\n" +
      'while IFS= read -r lock; do npm ci; done < locks\n');
    assert.equal(run({ command: 'bash setup.sh > setup.log 2>&1', run_in_background: true }).status, 0, 'a script reading its input waits on nothing');
    assert.equal(run({ command: 'for n in 1 2 3; do glab api x/$n; done' }).status, 0, 'three listed reads');
    assert.equal(run({ command: 'for p in 11 12; do glab api projects/a/pipelines/$p/jobs; done' }).status, 0, 'two listed reads');
    for (const [command, why] of [
      ['for id in $(glab api y); do glab api x/$id; done', 'a list known only when it runs'],
      ['for n in 1 2 3; do glab api x/$n; sleep 5; done', 'listed, but it sleeps'],
      ['for n in 1 2 3 4 5 6; do glab api x/$n; done', 'more than five items'],
    ]) assert.equal(run({ command }).status, 2, why);
    assert.equal(run({ command: 'while ! curl -s x; do sleep 5; done', run_in_background: true }).status, 2, 'a background poll still goes through watch.sh');
    assert.equal(run({ command: 'while true; do gh api x; done', run_in_background: true }).status, 2, 'a background loop calling out each round');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('watch-guard: a background watcher whose checkpoint outlives the Bash timeout is told the timeout it needs', () => {
  const s = sid('wg-cp');
  const run = (input) => hook('watch-guard.cjs', { session_id: s, cwd: os.tmpdir(), tool_name: 'Bash', tool_input: input });
  const w = '~/.claude/scripts/watch.sh --check "x" --ok done --wait running --deadline 3h --every 120 --checkpoint 3000';
  const short = run({ command: w, run_in_background: true });
  assert.equal(short.status, 2);
  assert.match(short.stderr, /timeout: 3300000/);
  assert.equal(run({ command: w, run_in_background: true, timeout: 3300000 }).status, 0);
  assert.equal(run({ command: w.replace(' --checkpoint 3000', ''), run_in_background: true }).status, 0, 'the default checkpoint fits');
});

test('dispatch-split-guard: a split hint never blocks; a missing --effort still does', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-dsg-'));
  try {
    const transcript = transcriptWith(dir, 'giao worker đi');
    const run = (command) => hook('dispatch-split-guard.cjs', { session_id: sid('dsg'), transcript_path: transcript, cwd: dir,
      tool_name: 'Bash', tool_input: { command } });
    const spec = '--spec "Rà; chạy orca orchestration check --peek sau mỗi 10 lệnh\nLệnh test của repo: không áp dụng\n' +
      'Docs của repo phải đọc: không áp dụng\nMâu thuẫn: worker_done ghi Mâu thuẫn: không"';
    const bundled = run(`# Track: w1 ← sửa gui [gui/a.py] | sửa api [api/b.py]\norca orchestration worker-start ${spec} --agent antigravity --model gemini-3.8-flash --effort high`);
    assert.equal(bundled.status, 0, bundled.stderr);
    assert.match(context(bundled), /share no source file/);
    const bare = run(`orca orchestration worker-start ${spec} --agent antigravity --model gemini-3.8-flash --effort high`);
    assert.equal(bare.status, 0, 'no Track line is not owed');
    assert.equal(context(bare), '');
    const noEffort = `# Track: w1 ← rà [a.py]\norca orchestration worker-start ${spec} --agent antigravity --model gemini-3.8-flash`;
    assert.equal(run(noEffort).status, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dispatch-split-guard: a codex worker needs no ritual line; a full claude id is said once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-dsg-'));
  try {
    const transcript = transcriptWith(dir, 'giao worker, kể cả một con Claude opus');
    const session = sid('dsg-once');
    const run = (command) => hook('dispatch-split-guard.cjs', { session_id: session, transcript_path: transcript, cwd: dir,
      tool_name: 'Bash', tool_input: { command } });
    const spec = '--spec "Rà; chạy orca orchestration check --peek sau mỗi 10 lệnh"';
    assert.equal(run(`orca orchestration worker-start ${spec} --agent codex --model gpt-luna`).status, 0);
    const full = `orca orchestration worker-start ${spec} --agent claude --model claude-opus-5-5`;
    const first = run(full);
    assert.equal(first.status, 2);
    assert.match(first.stderr, /bare alias/);
    assert.equal(run(full).status, 0, 'the agent judged it and ran it again');
    const ritual = run(`# Model: user chỉ định opus\n${full} --name w2`);
    assert.equal(ritual.status, 2, 'no ritual line lets a full claude id through');
    assert.match(ritual.stderr, /bare alias/);
    assert.equal(run(`orca orchestration worker-start ${spec} --agent=claude --model sonnet`).status, 0, 'a bare alias');
    assert.equal(run(`orca orchestration worker-start ${spec} --agent antigravity --model gemini-3.8-flash --effort high`).status, 0, 'another agent');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('turn-guard: a report missing Ngoài phạm vi: or CHƯA kiểm: is sent back once; advice is never read (kaizen fixtures)', () => {
  const stop = (active, msg) => hook('turn-guard.cjs', { hook_event_name: 'Stop', stop_hook_active: active, last_assistant_message: msg });
  // Two sentences of advice the old prose check sent back as leftovers (kaizen 261204).
  assert.equal(stop(false, '# Mục tiêu knowledge base\n\nWiki nội bộ thường chết vì không ai đọc thì cũng không ai phát hiện chỗ đã sai, và tài liệu lệch dần với thực tế.').status, 0);
  assert.equal(stop(false, '# Đề xuất\n\nĐo theo mốc trước, phần đo tỷ lệ để sau.').status, 0);
  const bare = '# Xong\n\n**Claude đã làm:**\n- Merge !12, deploy xanh.\n\nREADME của job X còn lệch.';
  const sent = stop(false, bare);
  assert.equal(sent.status, 2, 'a report without its fields is sent back');
  assert.match(sent.stderr, /lacks `Ngoài phạm vi:` and `CHƯA kiểm:`/);
  assert.equal(stop(true, bare).status, 0, 'never twice in a row');
  const full = '# Xong\n\n**Claude đã làm:**\n- Merge !12, deploy xanh.\n\n**Ngoài phạm vi:**\n- README của job X còn lệch (trong câu hỏi cuối khối).\n\n**CHƯA kiểm:** không';
  assert.equal(stop(false, full).status, 0, 'both fields: passes');
  assert.equal(stop(false, '**Claude đã làm:** x\n- Ngoài phạm vi: không\n```\nCHƯA kiểm: không\n```').status, 2, 'a field inside a code block does not count');
});

test('answer-first: a mid-turn question is answered now and again in the last text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-'));
  try {
    const t = path.join(dir, 't.jsonl');
    fs.writeFileSync(t, [JSON.stringify({ type: 'user', message: { content: 'làm plan đi' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: {} }] } }),
      JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'sao không hỏi tôi triển khai luôn không?', origin: { kind: 'human' } } })].join('\n'));
    const said = hook('answer-first.cjs', { hook_event_name: 'PreToolUse', transcript_path: t });
    assert.equal(said.status, 0, 'a reminder, never a block');
    const asked = 'sao không hỏi tôi triển khai luôn không?';
    assert.ok(context(said).includes(asked), 'the question typed mid-turn is named');
    // A statement typed mid-turn is named too, but told apart from a question: work goes on.
    const told = path.join(dir, 's.jsonl');
    const stated = 'nhớ dùng nhánh mới';
    fs.writeFileSync(told, fs.readFileSync(t, 'utf8').replace(asked, stated));
    const statement = context(hook('answer-first.cjs', { hook_event_name: 'PreToolUse', transcript_path: told }));
    assert.ok(statement.includes(stated));
    assert.notEqual(statement.replace(stated, 'X'), context(said).replace(asked, 'X'), 'a question is not handled as a statement');
    // No question typed since the turn began: nothing to say.
    const quiet = path.join(dir, 'q.jsonl');
    fs.writeFileSync(quiet, fs.readFileSync(t, 'utf8').split('\n').slice(0, 2).join('\n'));
    const none = hook('answer-first.cjs', { hook_event_name: 'PreToolUse', transcript_path: quiet });
    assert.equal(none.status, 0);
    assert.equal(context(none), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('answer-first: under an approved plan of this session a mid-turn question is answered and the run goes on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-'));
  try {
    const t = path.join(dir, 't.jsonl');
    fs.writeFileSync(t, [JSON.stringify({ type: 'user', message: { content: 'chạy plan đi' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: {} }] } }),
      JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'sao lại dùng opus để review nhỉ', origin: { kind: 'human' } } })].join('\n'));
    const home = path.join(dir, 'home');
    const payload = { hook_event_name: 'PreToolUse', transcript_path: t, session_id: 'af-s1', cwd: dir };
    assert.match(context(hook('answer-first.cjs', payload, home)), /Until the user says go on/, 'no plan: only answered');
    const plans = path.join(home, '.claude', 'plans', dir.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(plans, { recursive: true });
    fs.writeFileSync(path.join(plans, 'p.md'), '---\nstatus: draft\nsession: af-s1\n---\n');
    assert.match(context(hook('answer-first.cjs', payload, home)), /Until the user says go on/, 'a draft plan approves nothing');
    fs.writeFileSync(path.join(plans, 'p.md'), '---\nstatus: approved\nsession: af-s1\n---\n');
    const out = context(hook('answer-first.cjs', payload, home));
    assert.match(out, /answer, then go on with it/);
    assert.doesNotMatch(out, /Until the user says go on/);
    assert.match(context(hook('answer-first.cjs', { ...payload, session_id: 'other' }, home)), /Until the user says go on/,
      'another session\'s plan does not count');
    // The shell moved into a repo: the plan is still found by the transcript's launch-dir folder.
    const launch = path.join(home, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(launch, { recursive: true });
    const moved = path.join(launch, 't.jsonl');
    fs.copyFileSync(t, moved);
    assert.match(context(hook('answer-first.cjs', { ...payload, transcript_path: moved, cwd: path.join(dir, 'repos', 'app') }, home)),
      /answer, then go on with it/, 'a moved cwd still finds the approved plan');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker-start-receipt: each new dispatch gets its stall watch, ready to run', () => {
  const { watchLines } = require('../claude/hooks/worker-start-receipt.cjs');
  const [line] = watchLines(['ctx_0123abcd']);
  assert.match(line, /node ~\/\.claude\/scripts\/worker-stall\.cjs --dispatch ctx_0123abcd/);
  assert.match(line, /--ok done --wait running/);
  assert.match(line, /--why-wait/);
  assert.match(line, /--checkpoint 3000/, 'one wake-up per 50 minutes at most, not every 10');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'claude', 'scripts', 'worker-stall.cjs')), 'the script it names ships');
  const { launchArgs } = require('../claude/hooks/worker-start-receipt.cjs');
  const agy = launchArgs('orca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --spec-file s.md');
  assert.match(watchLines(['ctx_0123abcd'], agy)[0], /worker-stall\.cjs --dispatch ctx_0123abcd --model gemini-4-neon --effort high"/);
  assert.equal(launchArgs('orca orchestration worker-start --agent codex --model gpt-sol'), '', 'only agy prints the Gemini banner');
});

test('worker-start-receipt: two worker-starts in one command each get their own model in the watch line', () => {
  const { watchLines, launchesFor } = require('../claude/hooks/worker-start-receipt.cjs');
  const cmd = 'orca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --full a && ' +
    'orca orchestration worker-start --agent codex --model gpt-6.2-sol --effort high --full b';
  const [agy, codex] = watchLines(['ctx_aa11', 'ctx_bb22'], launchesFor(cmd, ['ctx_aa11', 'ctx_bb22']));
  assert.match(agy, /--dispatch ctx_aa11 --model gemini-4-neon --effort high"/);
  assert.match(codex, /--dispatch ctx_bb22"/, 'the codex worker is not checked against the agy model');
  const one = launchesFor(cmd, ['ctx_bb22']);
  assert.deepEqual(one, [''], 'ids that do not line up with the segments get no model');
  const twoAgy = cmd.replace('--agent codex --model gpt-6.2-sol', '--agent antigravity --model gemini-4-neon');
  assert.deepEqual(launchesFor(twoAgy, ['ctx_cc33']), [' --model gemini-4-neon --effort high'], 'a launch every segment shares still applies');
  const viaVar = 'A="--agent antigravity --model gemini-4-neon --effort high"; orca orchestration worker-start $A --full x';
  assert.deepEqual(launchesFor(viaVar, ['ctx_dd44']), [' --model gemini-4-neon --effort high'], 'flags held in a variable are read from the command');
  const heredoc = "cat > s.md <<'EOF'\norca orchestration worker-start --agent codex\nEOF\n" +
    'orca orchestration worker-start --agent antigravity --model gemini-4-neon --effort high --spec-file s.md';
  assert.deepEqual(launchesFor(heredoc, ['ctx_ee55']), [' --model gemini-4-neon --effort high'], 'a heredoc spec line is not a worker-start');
});

test('worker-stall: an agy worker whose banner shows another model than the one given ends the watch; a match keeps it running', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-model-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    const show = () => ({ state: 'ready', workspace: `id::${dir}`, terminal: 'term_b471' });
    const base = { show, newErrors: () => 0, stateDir: path.join(dir, 'state') };
    const o = { dispatch: 'ctx_fccb', idle: 10, errors: 3, model: 'gemini-4-neon', effort: 'high' };
    // The banner a reopened fix worker showed (launched without --model).
    const hydro = '... Gemini 4 Hydrogen (High) ... Conversation compacted';
    assert.equal(w.status(o, { ...base, readTerminal: () => hydro }), 'model-mismatch want=gemini-4-neon high got="Gemini 4 Hydrogen (High)" state=ready');
    assert.match(w.status(o, { ...base, readTerminal: () => 'starting...' }), /^running/, 'no banner yet: judged on files as before');
    assert.match(w.status(o, { ...base, readTerminal: () => { throw new Error('gone'); } }), /^running/, 'unreadable terminal: no judgement');
    const neon = () => 'Gemini 4 Neon (High)';
    assert.match(w.status(o, { ...base, readTerminal: neon }), /^running/);
    assert.match(w.status(o, { ...base, readTerminal: neon }), /^running/, 'still running on the next round');
    assert.match(w.status({ ...o, dispatch: 'ctx_x', model: '' }, { ...base, readTerminal: () => hydro }), /^running/, 'no --model: no check');
    assert.equal(w.status({ ...o, dispatch: 'ctx_y', effort: 'xhigh' }, { ...base, readTerminal: () => 'Gemini 4 Neon (High)' }).split(' ')[0], 'model-mismatch', 'the effort counts too');
    assert.equal(w.status({ ...o, dispatch: 'ctx_z', model: 'gemini-4-neon-xhigh', effort: '' }, { ...base, readTerminal: () => 'Gemini 4 Neon (High)' }).split(' ')[0], 'model-mismatch', 'the effort a slug carries counts');
    assert.match(w.status({ ...o, dispatch: 'ctx_q' }, { ...base, readTerminal: () => 'reading SKILL.md: banner `Gemini 4 Hydrogen (High)`\n...\nGemini 4 Neon (High)' }), /^running/, 'the last banner, not a quoted one');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker-stall: an agy terminal paused on a survey or intro card ends the watch as blocked-prompt; a normal tail keeps running', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-prompt-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    const show = () => ({ state: 'ready', workspace: `id::${dir}`, terminal: 'term_p1' });
    const base = { show, newErrors: () => 0, stateDir: path.join(dir, 'state') };
    const o = { dispatch: 'ctx_p1', idle: 10, errors: 3, model: 'gemini-4-neon', effort: 'high' };
    // Model matches on the first poll and is remembered; a survey card later between turns still stops the watch.
    assert.match(w.status(o, { ...base, readTerminal: () => 'Gemini 4 Neon (High)\nworking...' }), /^running/, 'normal tail keeps running');
    const survey = "Gemini 4 Neon (High)\nHow's the CLI experience so far?\nHelp us improve: [1] Good [2] Fine [3] Bad [0] Skip\n";
    assert.match(w.status(o, { ...base, readTerminal: () => survey }), /^blocked-prompt survey\b/, 'survey card after model match stops the watch');
    assert.match(w.status({ ...o, dispatch: 'ctx_p2', model: '' }, { ...base, readTerminal: () => survey }), /^blocked-prompt survey\b/, 'survey card detected without --model too');
    const intro = '╭─ Introducing Gemini 4 Neon ─╮\n│ Press Esc to continue │\n╰─────────────────────────────╯\n';
    assert.match(w.status({ ...o, dispatch: 'ctx_p3' }, { ...base, readTerminal: () => intro }), /^blocked-prompt intro\b/, 'intro card stops the watch');
    // An older card scrolled above normal work, a lone log line mentioning the survey question, or prose quoting "Introducing", is not a live prompt.
    const oldSurvey = `${survey}${'running tests\n'.repeat(30)}`;
    assert.match(w.status({ ...o, dispatch: 'ctx_p4', model: '' }, { ...base, readTerminal: () => oldSurvey }), /^running/, 'dismissed card above tail does not retrigger');
    assert.match(w.status({ ...o, dispatch: 'ctx_p5', model: '' }, { ...base, readTerminal: () => 'Mở agy và tắt thẻ "Introducing <model>" (Esc)\n' }), /^running/, 'prose mentioning Introducing is not a card');
    assert.match(w.status({ ...o, dispatch: 'ctx_p6', model: '' }, { ...base, readTerminal: () => "Reading adapters/antigravity.md: How's the CLI experience\n" }), /^running/, 'log line mentioning survey question without [0] Skip is not a card');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker-stall: a worker waiting on its ask is running, not stale; a reply ends the wait', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const o = { dispatch: 'ctx_a', idle: 10, errors: 3 };
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-ask-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-ws-'));
  // Shapes copied from an agy worker's transcript (worker-read --source transcript): the ask is sent
  // through a shell tool, and the coordinator's reply arrives as a user message.
  const asked = { role: 'assistant', timestamp: Date.now(), blocks: [{ type: 'tool-call', name: 'execute', input: { command: "python3 << 'PYEOF'\n…" } },
    { type: 'tool-result', output: 'STDOUT: Question msg_cb35a07c0e9b sent. Next: End your turn; Orca wakes you with the answer.\n\nSTDERR: \n\nEXIT: 0' }] };
  const said = { role: 'assistant', blocks: [{ type: 'text', text: 'Đã gửi kế hoạch, chờ coordinator duyệt.' }] };
  const reply = { role: 'user', blocks: [{ type: 'text', text: '──── From: RUN:RUN_1 (status) ──── Subject: Re: Question Duyệt kế hoạch' }] };
  const page = (messages) => () => ({ result: { transcript: { messages, limited: false, nextCursor: 'c' } } });
  try {
    const later = Date.now() + 11 * 60000;
    const deps = (msgs) => ({ show: () => ({ state: 'ready', workspace: `id::${dir}` }), now: later,
      newErrors: (d) => w.newErrors(d, page(msgs), state), waitingAsk: (d) => w.waitingAsk(d, state) });
    assert.match(w.status(o, deps([asked, said])), /^running waiting-coordinator 1\dm state=ready$/);
    assert.match(w.status(o, deps([])), /^running waiting-coordinator/, 'still waiting on the next run');
    assert.match(w.status(o, { ...deps([]), now: Date.now() + 61 * 60000 }), /^stale ask-unanswered>60m/, 'a wait has a ceiling');
    assert.throws(() => w.status(o, { ...deps([]), show: () => ({ state: 'ready', workspace: 'id::/no/such/dir' }) }), /no worktree/);
    assert.match(w.status(o, deps([reply])), /^stale idle>10m/, 'the reply ends the wait');
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('worker-stall: a stopped worker is done; errors count only in new worker messages; no worktree is an error', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const o = { dispatch: 'ctx_t', idle: 10, errors: 3 };
  assert.equal(w.status(o, { show: () => ({ state: 'stopped' }) }), 'done stopped');
  assert.throws(() => w.status(o, { show: () => ({ state: 'running', workspace: 'id::/no/such/dir' }), newErrors: () => 0 }), /no worktree/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-ws-'));
  try {
    // A worker's edit comes after the checkout that wrote the worktree's files at its birth.
    const edit = Date.now() + 2 * 60000;
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    fs.utimesSync(path.join(dir, 'a.txt'), new Date(edit), new Date(edit));
    const deps = { show: () => ({ state: 'running', workspace: `id::${dir}` }), newErrors: () => 0, now: edit + 1000 };
    assert.match(w.status(o, deps), /^running changed=a\.txt/);
    const later = edit + 11 * 60000;
    assert.match(w.status(o, { ...deps, now: later }), /^stale idle>10m/);
    assert.match(w.status(o, { ...deps, newErrors: () => 3 }), /^stale api-errors=3/);
    // The keys of `orca orchestration worker-read --source transcript --json` (Orca 1.4.292, read on TEBO 2026-12-07):
    // result.transcript.{messages, nextCursor, limited}, result.cursor; a message {role, blocks: [{type: 'text', text}]}.
    // The error texts are assumptions (giả định) of what an API error a worker meets prints.
    const page = (messages, limited, cursor) => ({ result: { transcript: { messages, limited, nextCursor: cursor }, cursor } });
    const pages = [
      page([{ role: 'user', blocks: [{ type: 'text', text: 'retry on 429 Too Many Requests' }] },
        { role: 'assistant', blocks: [{ type: 'text', text: 'Error: 502 Bad Gateway' }] }], true, 'c1'),
      page([{ role: 'assistant', blocks: [{ type: 'tool-result', output: 'HTTP 503' }] },
        { role: 'assistant', blocks: [{ type: 'text', text: 'edited lines 429-430' }] }], false, 'c2'),
    ];
    const cur = (a) => (a.includes('--cursor') ? a[a.indexOf('--cursor') + 1] : '-');
    const read = (a) => ({ '-': pages[0], c1: pages[1] }[cur(a)] || page([], false, 'c2'));
    const state = path.join(dir, 'state');
    assert.equal(w.newErrors('ctx_t', read, state), 2, 'the brief and a line number never count');
    const saved = () => JSON.parse(fs.readFileSync(path.join(state, 'ctx_t.json'), 'utf8')).cursor;
    assert.equal(saved(), 'c2', 'the run saves where it ended');
    assert.equal(w.newErrors('ctx_t', read, state), 0, 'the next run starts where the last one ended: old errors are not counted again');
    const rejectSaved = (a) => {
      const c = cur(a);
      if (c === 'c2') throw Object.assign(new Error('Command failed'), { stderr: 'source_changed' });
      return pages[0].result.transcript.nextCursor === c ? pages[1] : pages[0];
    };
    assert.equal(w.newErrors('ctx_t', rejectSaved, state), 0, 'a rejected cursor resets without counting old history');
    assert.equal(saved(), 'c2', 'and the cursor is at the end again');
    // First run: the worker writes between pages, so Orca rejects the cursor it just issued; the run
    // restarts once and counts from zero. The last page stays `limited` (clipped text), empty.
    const fresh = path.join(dir, 'fresh');
    let moved = false;
    const midRun = (a) => {
      const c = cur(a);
      if (c === 'c1' && !moved) { moved = true; throw Object.assign(new Error('Command failed'), { stderr: 'source_changed' }); }
      if (c === '-') return pages[0];
      if (c === 'c1') return page([], true, 'c2');
      return page([], true, c);
    };
    assert.equal(w.newErrors('ctx_f', midRun, fresh), 1, 'a first run counts its history once');
    assert.equal(JSON.parse(fs.readFileSync(path.join(fresh, 'ctx_f.json'), 'utf8')).cursor, 'c2', 'a first run saves where it ended');
    const err = (stderr) => Object.assign(new Error('Command failed'), { stderr });
    const three = page([1, 2, 3].map(() => ({ role: 'assistant', blocks: [{ type: 'text', text: 'HTTP 429' }] })), true, 's1');
    // From a saved cursor, errors counted before a rejection are kept.
    fs.writeFileSync(path.join(fresh, 'ctx_k.json'), JSON.stringify({ cursor: 's0' }));
    assert.equal(w.newErrors('ctx_k', (a) => { const c = cur(a); if (c === 's0') return three; if (c === 's1') throw err('source_changed'); return page([], false, 'e'); }, fresh), 3);
    // A page that keeps the cursor it was sent is the end, messages or not.
    assert.equal(w.newErrors('ctx_m', () => page([{ role: 'assistant', blocks: [{ type: 'text', text: 'HTTP 429' }] }], true, 'm1'), fresh), 2,
      'stops when the cursor does not move: the first page and the one that kept its cursor, then no more');
    // Any other error, with or without a cursor, still stops the run.
    assert.throws(() => w.newErrors('ctx_g', () => { throw err('boom'); }, fresh), /Command failed/);
    assert.throws(() => w.newErrors('ctx_h', (a) => { if (cur(a) === '-') return three; throw err('boom'); }, fresh), /Command failed/);
    // A second rejection ends the run with what it counted instead of an error.
    assert.equal(w.newErrors('ctx_r', (a) => { if (cur(a) === '-') return three; throw err('source_changed'); }, path.join(dir, 'r')), 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Waits for the detached replay to record a verdict (fixture-replay.cjs writes state "done").
function waitDone(file, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (JSON.parse(fs.readFileSync(file, 'utf8')).state === 'done') return; } catch (_) { /* not yet */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  assert.fail(`no verdict in ${file} after ${ms} ms`);
}

// The hook as Claude Code runs it after any Bash call, with HOME at `home`, in session `session`.
function receiptHook(home, command, session = 'sess-a') {
  return spawnSync(process.execPath, [path.join(HOOKS, 'worker-start-receipt.cjs')], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: session, tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '' } }),
    encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, USERPROFILE: home },
  });
}

test('worker-start-receipt: a new agy version replays the fixtures detached; the launch does not wait and a FAIL is told once, to the session that launched it', () => {
  const { agyVersionLines } = require('../claude/hooks/worker-start-receipt.cjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-agy-'));
  try {
    const dir = path.join(home, '.gemini', 'config', 'bridge-fixtures');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = path.join(dir, 'tested-versions.json');
    const result = path.join(dir, 'last-run.json');
    const starts = path.join(home, 'starts.txt');
    fs.writeFileSync(stamp, JSON.stringify({ cli: '1.0.0', runtimes: [] }));
    // A runner longer than any launch may wait (a real one takes 13-17 s), counting its starts.
    fs.writeFileSync(path.join(dir, 'run.cjs'), `require('fs').appendFileSync(${JSON.stringify(starts)}, 'x');
      setTimeout(() => { process.stdout.write('FAIL  the installed agy sent payload shapes payloads.json does not replay:\\n  a,b|c\\n'); process.exit(1); }, 3000);`);
    const launch = () => agyVersionLines(stamp, path.join(home, 'no-runtimes'), '1.0.1', 'sess-a');
    const t0 = Date.now();
    assert.deepEqual(launch(), []);
    assert.ok(Date.now() - t0 < 1500, `the launch waited ${Date.now() - t0} ms`);
    // Two more launches at the same moment, from other processes: still one replay.
    const lib = JSON.stringify(path.join(HOOKS, 'worker-start-receipt.cjs'));
    const others = [1, 2].map(() => require('child_process').spawn(process.execPath, ['-e',
      `require(${lib}).agyVersionLines(${JSON.stringify(stamp)}, ${JSON.stringify(path.join(home, 'no-runtimes'))}, '1.0.1', 'sess-b')`]));
    for (const c of others) c.unref();
    assert.deepEqual(launch(), [], 'a second launch while the replay runs');
    assert.doesNotMatch(receiptHook(home, 'ls').stdout, /fixture bridge FAIL/, 'nothing to tell before the verdict');
    waitDone(result);
    assert.equal(fs.readFileSync(starts, 'utf8'), 'x', 'one replay for four launches');
    assert.equal(receiptHook(home, 'ls', 'another-session').stdout, '', 'another session is not told');
    const told = receiptHook(home, 'git status', 'sess-a');
    assert.equal(told.status, 0, told.stderr);
    const ctx = JSON.parse(told.stdout).hookSpecificOutput.additionalContext;
    assert.match(ctx, /1\.0\.0 → 1\.0\.1.*fixture bridge FAIL/);
    assert.match(ctx, /a,b\|c/);
    assert.equal(receiptHook(home, 'ls', 'sess-a').stdout, '', 'told once');
    assert.equal(fs.existsSync(path.join(dir, 'replay.lock')), false, 'the lock is freed');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'no temp file left');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('worker-start-receipt: a verdict nobody from the launching session picked up in 30 minutes goes to any session', () => {
  const { pendingReplayLines } = require('../claude/hooks/worker-start-receipt.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-agy-'));
  try {
    const result = path.join(dir, 'last-run.json');
    const at = new Date().toISOString();
    fs.writeFileSync(result, JSON.stringify({ state: 'done', session: 'gone', at, status: 1, stdout: 'FAIL  x\n', versions: { cli: '2' } }));
    assert.deepEqual(pendingReplayLines(result, 'other'), []);
    assert.match(pendingReplayLines(result, 'other', Date.now() + 31 * 60 * 1000)[0], /fixture bridge FAIL/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker-start-receipt: a replay tells a broken runner apart from a guard that missed; green and WAIT stay quiet; the same version replays nothing', () => {
  const { agyVersionLines, pendingReplayLines } = require('../claude/hooks/worker-start-receipt.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-agy-'));
  try {
    const stamp = path.join(dir, 'tested-versions.json');
    const result = path.join(dir, 'last-run.json');
    fs.writeFileSync(stamp, JSON.stringify({ cli: '1.0.0', runtimes: [] }));
    const verdict = (src) => {
      fs.writeFileSync(path.join(dir, 'run.cjs'), src);
      fs.rmSync(result, { force: true });
      agyVersionLines(stamp, path.join(dir, 'no-runtimes'), '1.0.1');
      waitDone(result);
      return pendingReplayLines(result);
    };
    assert.deepEqual(verdict('process.exit(0);'), [], 'green: the runner recorded the version');
    assert.deepEqual(verdict("process.stdout.write('WAIT  no agy payload seen\\n'); process.exit(3);"), [], 'no payload of the new version yet');
    // The runner crashing (a bad JSON payload) says nothing of the guards.
    const [crash] = verdict('JSON.parse(\'{"p":"C:\\\\Users\\\\x\\\\y"}\'.replace(/\\\\\\\\/g, "\\\\"));');
    assert.doesNotMatch(crash, /fixture bridge FAIL/);
    assert.match(crash, /không chạy được.*SyntaxError/);
    fs.rmSync(result);
    assert.deepEqual(agyVersionLines(stamp, path.join(dir, 'no-runtimes'), '1.0.0'), []);
    assert.equal(fs.existsSync(result), false, 'same version: no replay started');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker-start-receipt: eight launches at the same moment start one replay', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-agy-'));
  try {
    const dir = path.join(home, '.gemini', 'config', 'bridge-fixtures');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = path.join(dir, 'tested-versions.json');
    const starts = path.join(home, 'starts.txt');
    const go = path.join(home, 'go');
    fs.writeFileSync(stamp, JSON.stringify({ cli: '1.0.0', runtimes: [] }));
    fs.writeFileSync(path.join(dir, 'run.cjs'), `require('fs').appendFileSync(${JSON.stringify(starts)}, 'x'); setTimeout(() => process.exit(1), 3000);`);
    const lib = JSON.stringify(path.join(HOOKS, 'worker-start-receipt.cjs'));
    // Each launcher loads the hook, then waits for the same go file, so all eight claim the lock together.
    const launcher = `const h = require(${lib}); const fs = require('fs');
      fs.writeFileSync(${JSON.stringify(path.join(home, 'ready-'))} + process.pid, '');
      while (!fs.existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      h.agyVersionLines(${JSON.stringify(stamp)}, ${JSON.stringify(path.join(home, 'none'))}, '1.0.1', 's');`;
    for (let i = 0; i < 8; i++) require('child_process').spawn(process.execPath, ['-e', launcher], { stdio: 'ignore' });
    const end = Date.now() + 20000;
    while (fs.readdirSync(home).filter((f) => f.startsWith('ready-')).length < 8 && Date.now() < end) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    fs.writeFileSync(go, '');
    waitDone(path.join(dir, 'last-run.json'));
    assert.equal(fs.readFileSync(starts, 'utf8'), 'x', 'one replay for eight launches');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('fixture replay lock: a lock still being written or held by a live replay is kept; a dead or overdue one is taken over', () => {
  const { claim, release, LIMIT_MS } = require('../claude/hooks/lib/fixture-replay.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-lock-'));
  try {
    const lock = path.join(dir, 'replay.lock');
    const set = claim(lock);
    assert.ok(set, 'a free lock is taken');
    assert.equal(claim(lock), null, 'held, its pid not written yet');
    set(process.pid);
    assert.equal(claim(lock), null, 'held by a live process');
    fs.writeFileSync(path.join(lock, 'pid'), '999999999');
    assert.ok(claim(lock), 'its replay is gone');
    const old = new Date(Date.now() - LIMIT_MS - 120000);
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    fs.utimesSync(lock, old, old);
    assert.ok(claim(lock), 'overdue, even with a live pid (a reused one)');
    // A replay whose overdue lock was taken over frees only its own lock.
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    release(lock, process.pid + 1);
    assert.equal(fs.existsSync(lock), true, 'the newer replay keeps its lock');
    release(lock);
    assert.equal(fs.existsSync(lock), false);
    // Another launch takes the stale lock over between this launch's judging and its rename: the fresh lock
    // it made is put back, and this launch stands down.
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), '999999999');
    const rename = fs.renameSync;
    let raced = false;
    fs.renameSync = (from, to) => {
      if (!raced && from === lock) {
        raced = true;
        fs.rmSync(lock, { recursive: true });
        fs.mkdirSync(lock);
        fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      }
      return rename(from, to);
    };
    try { assert.equal(claim(lock), null, 'the other launch holds it'); } finally { fs.renameSync = rename; }
    assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8'), String(process.pid), 'its lock is back in place');
    release(lock);
    assert.deepEqual(fs.readdirSync(dir), [], 'nothing left beside it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agy bridge: a coordinator is told the verdict of the replay it launched on its next command; another conversation is not', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-agyb-'));
  try {
    const tmp = path.join(home, 'tmp');
    const dir = path.join(home, '.gemini', 'config', 'bridge-fixtures');
    fs.mkdirSync(tmp);
    fs.mkdirSync(dir, { recursive: true });
    const write = () => fs.writeFileSync(path.join(dir, 'last-run.json'), JSON.stringify({ state: 'done', session: 'agy-coord', at: new Date().toISOString(),
      status: 1, stdout: 'FAIL  x\n', versions: { cli: '2', tested: { cli: '1' } }, reported: false }));
    const post = (cid) => spawnSync(process.execPath, [path.join(__dirname, '..', 'agy', 'claude-hook-bridge.cjs'), 'PostToolUse'], {
      input: JSON.stringify({ conversationId: cid, toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }),
      encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
    const queued = (cid) => {
      const pre = spawnSync(process.execPath, [path.join(__dirname, '..', 'agy', 'claude-hook-bridge.cjs'), 'PreInvocation'], {
        input: JSON.stringify({ conversationId: cid }),
        encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp },
      });
      try { return (JSON.parse(pre.stdout || '{}').injectSteps || []).map((s) => s?.systemMessage?.systemMessage || '').join('\n'); } catch (_) { return ''; }
    };
    write();
    assert.equal(post('other-chat').status, 0);
    assert.equal(queued('other-chat'), '', 'another conversation is not told');
    assert.equal(post('agy-coord').status, 0);
    assert.match(queued('agy-coord'), /fixture bridge FAIL/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('bridge fixtures: a run leaves no dir in temp; the next run removes the dir of a run stopped midway, keeps one still going', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-fx-'));
  try {
    const tmp = path.join(home, 'tmp');
    fs.mkdirSync(tmp);
    const dirs = () => fs.readdirSync(tmp).filter((d) => d.startsWith('bridge-fixtures-')).sort();
    const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
    const runner = path.join(__dirname, '..', 'agy', 'bridge-fixtures', 'run.cjs');
    // Stopped midway: killed as soon as its pid file shows, however fast the machine.
    // The event loop keeps running while it waits, so the killed run is reaped (a zombie would still look alive).
    const k = require('child_process').spawn(process.execPath, [runner], { env, stdio: 'ignore' });
    const exited = new Promise((resolve) => k.on('exit', resolve));
    const end = Date.now() + 20000;
    let pidFile = '';
    while (!pidFile && Date.now() < end) {
      const d = dirs()[0];
      if (d && fs.existsSync(path.join(tmp, d, 'run.pid'))) pidFile = path.join(tmp, d, 'run.pid');
      else await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(pidFile, 'the run wrote its pid file');
    k.kill('SIGKILL');
    await exited;
    assert.equal(dirs().length, 1, 'a run stopped midway leaves its dir');
    // Another run going (its pid alive: this test), one an hour old with no pid file, one fresh with no pid file.
    const live = path.join(tmp, 'bridge-fixtures-live');
    fs.mkdirSync(live);
    fs.writeFileSync(path.join(live, 'run.pid'), String(process.pid));
    const old = path.join(tmp, 'bridge-fixtures-old');
    fs.mkdirSync(old);
    const hoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(old, hoursAgo, hoursAgo);
    fs.mkdirSync(path.join(tmp, 'bridge-fixtures-fresh'));
    const r = spawnSync(process.execPath, [runner], { encoding: 'utf8', timeout: 120000, env });
    assert.notEqual(r.status, null, 'the run finished');
    assert.deepEqual(dirs(), ['bridge-fixtures-fresh', 'bridge-fixtures-live']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('worker-stall: an agy worker run in a terminal has no transcript; the age of its last conversation step shows instead of an error', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const { DatabaseSync } = require('node:sqlite');
  const o = { dispatch: 'ctx_t', idle: 10, errors: 3 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-agy-'));
  const ws = path.join(root, 'repo-task');
  const convs = path.join(root, 'conversations');
  fs.mkdirSync(ws);
  fs.mkdirSync(convs);
  // The tables and the metadata bytes copy an agy CLI conversation DB: the worktree path sits in
  // `trajectory_metadata_blob`, followed by a protobuf length byte or a `file://` copy of itself.
  const conv = (name, workspace, mtimeMs) => {
    const p = path.join(convs, `${name}.db`);
    const db = new DatabaseSync(p);
    db.exec('CREATE TABLE trajectory_metadata_blob (id text DEFAULT "main", data blob, PRIMARY KEY (id))');
    db.prepare('INSERT INTO trajectory_metadata_blob (data) VALUES (?)').run(Buffer.from(`\n\x12${workspace}\x12Tfile://${workspace}\x1a`));
    db.close();
    fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
  };
  // What Orca prints for such a dispatch (worker-stall's stderr, copied from a real run).
  const noTranscript = () => { throw Object.assign(new Error('Command failed'), { stderr: 'transcript_required: Structured output is unavailable for Dispatch ctx_t: provider_unsupported.' }); };
  try {
    // Whole seconds: a file time set from a fraction comes back a hair earlier, which tips the exact --idle-min case.
    const now = Math.ceil((Date.now() + 11 * 60000) / 1000) * 1000;
    const deps = { show: () => ({ state: 'running', workspace: `id::${ws}` }), newErrors: noTranscript, now,
      agyLastStep: (p) => w.agyLastStep(p, convs) };
    assert.match(w.status(o, deps), /^stale idle>10m agy-step=none state=running$/, 'no conversation found: still a state line, never an error');
    conv('mine', ws, now - 2 * 60000);
    conv('sibling', `${ws}-2`, now - 60000);
    // A worker that plans before it edits changes no file for a while; a step of its own within
    // --idle-min still means running, whatever the worktree's file times say.
    assert.match(w.status(o, deps), /^running agy-step=2m state=running$/, 'the newer DB of `<worktree>-2` is another worker');
    assert.match(w.status(o, { ...deps, now: now + 8 * 60000 }), /^running agy-step=10m state=running$/, 'a step exactly --idle-min ago counts, as a file changed then does');
    assert.match(w.status(o, { ...deps, now: now + 8 * 60000 + 1000 }), /^stale idle>10m agy-step=10m state=running$/, 'no file and no step within --idle-min');
    assert.match(w.status(o, { ...deps, newErrors: () => 0 }), /^stale idle>10m state=running$/, 'a worker with a transcript is judged by its files, never by an agy DB');
    fs.writeFileSync(path.join(ws, 'a.txt'), 'x');
    fs.utimesSync(path.join(ws, 'a.txt'), new Date(now), new Date(now)); // an edit after the checkout
    assert.match(w.status(o, { ...deps, now: now + 1000 }), /^running changed=a\.txt agy-step=2m state=running$/);
    assert.throws(() => w.status(o, { ...deps, newErrors: () => { throw Object.assign(new Error('Command failed: dispatch_not_found'), { stderr: 'dispatch_not_found' }); } }), /dispatch_not_found/, 'any other read error still fails');
    assert.match(w.status(o, { ...deps, newErrors: () => 0, now: now + 1000 }), /^running changed=a\.txt state=running$/, 'a worker with a transcript keeps its line');
    // agy keeps its DB in WAL mode. Closed by agy, a DB has no -wal; any reader's open then leaves an
    // empty -wal stamped with the read time, which is no step. While agy holds it open, the -wal has
    // the latest steps and its time is the last step.
    const walDb = (name, workspace) => {
      const p = path.join(convs, `${name}.db`);
      const db = new DatabaseSync(p);
      db.exec('PRAGMA journal_mode=WAL; CREATE TABLE trajectory_metadata_blob (id text DEFAULT "main", data blob, PRIMARY KEY (id))');
      db.prepare('INSERT INTO trajectory_metadata_blob (data) VALUES (?)').run(Buffer.from(`\n\x12${workspace}\x12`));
      return { p, db };
    };
    const ws2 = path.join(root, 'repo-closed');
    fs.mkdirSync(ws2);
    const closed = walDb('closed', ws2);
    closed.db.close();
    const t = Date.now() + 5 * 60000;
    fs.utimesSync(closed.p, t / 1000, t / 1000);
    const at = Date.now() + 65 * 60000;
    const deps2 = { ...deps, show: () => ({ state: 'running', workspace: `id::${ws2}` }), now: at };
    assert.match(w.status(o, deps2), / agy-step=60m /);
    assert.ok(fs.existsSync(`${closed.p}-wal`) && fs.statSync(`${closed.p}-wal`).size === 0, 'the first read left an empty -wal');
    fs.utimesSync(`${closed.p}-wal`, (at - 60000) / 1000, (at - 60000) / 1000); // as if a reader opened it a minute ago
    assert.match(w.status(o, deps2), / agy-step=60m /, 'the empty -wal it left is no step');
    const ws3 = path.join(root, 'repo-open');
    fs.mkdirSync(ws3);
    const open = walDb('open', ws3);
    try {
      const tw = at - 2.5 * 60000;
      assert.ok(fs.statSync(`${open.p}-wal`).size > 0, 'agy holding the DB open keeps steps in -wal');
      fs.utimesSync(`${open.p}-wal`, tw / 1000, tw / 1000);
      fs.utimesSync(open.p, t / 1000, t / 1000);
      assert.match(w.status(o, { ...deps, show: () => ({ state: 'running', workspace: `id::${ws3}` }), now: at }), / agy-step=2m /);
    } finally { open.db.close(); }
    // A DB last written before the worktree existed is another, older worker's: the scan stops there.
    const ws4 = path.join(root, 'repo-new');
    fs.mkdirSync(ws4);
    if (fs.statSync(ws4).birthtimeMs > 0) {
      conv('older', ws4, fs.statSync(ws4).birthtimeMs - 60000);
      assert.match(w.status(o, { ...deps, show: () => ({ state: 'running', workspace: `id::${ws4}` }) }), / agy-step=none /);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('watch-guard: a watcher reports at the sooner of its deadline and checkpoint, so a short deadline needs no long timeout (kaizen fixture)', () => {
  const s = sid('wg-dl');
  const run = (input) => hook('watch-guard.cjs', { session_id: s, cwd: os.tmpdir(), tool_name: 'Bash', tool_input: input });
  const w = '~/.claude/scripts/watch.sh --check "x" --ok done --wait running --deadline 6m --why-wait "w" --every 30 --checkpoint 3000';
  assert.equal(run({ command: w, run_in_background: true, timeout: 420000 }).status, 0);
  const short = run({ command: w, run_in_background: true, timeout: 300000 });
  assert.equal(short.status, 2);
  assert.match(short.stderr, /timeout: 660000/);
});

test('worker-stall: an idle worker names the process holding its worktree, never the agent or its shell (kaizen fixture)', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const rows = [
    { pid: '10', etime: '40:00', args: '/opt/agy/bin/agy --model gemini-4-hydrogen' },
    { pid: '11', etime: '39:58', args: '-zsh' },
    { pid: '12', etime: '18:05', args: 'npm exec tsx scripts/sign.ts' },
    { pid: '13', etime: '02:00', args: 'node /x/node_modules/vite/bin/vite.js' },
  ];
  assert.equal(w.heldBy('/wt', () => rows), ' holding=npm 18m pid=12');
  // A Claude worker's MCP servers are its own children and run all session; a command goes through a shell.
  const claude = [
    { pid: '20', ppid: '1', etime: '40:00', args: '/opt/claude/bin/claude --output-format stream-json' },
    { pid: '21', ppid: '20', etime: '39:58', args: 'node /opt/mcp/image-analysis-server.cjs' },
    { pid: '22', ppid: '20', etime: '39:50', args: '/bin/zsh -c npm exec tsx scripts/sign.ts' },
    { pid: '23', ppid: '22', etime: '18:05', args: 'npm exec tsx scripts/sign.ts' },
  ];
  assert.equal(w.heldBy('/wt', () => claude), ' holding=npm 18m pid=23');
  // Codex and agy run a command as `bash -lc '<cmd>'`, which bash replaces by the command: the agent's
  // own child, started after it; its MCP server started with it.
  const codex = [
    { pid: '100', ppid: '1', etime: '50:00', args: '/opt/codex/bin/codex exec --json' },
    { pid: '101', ppid: '100', etime: '49:59', args: 'node /opt/mcp/server.js' },
    { pid: '102', ppid: '100', etime: '35:10', args: 'npm exec some-cli' },
  ];
  assert.equal(w.heldBy('/wt', () => codex), ' holding=npm 35m pid=102');
  assert.equal(w.heldBy('/wt', () => codex.slice(0, 2)), '', 'a helper started with the agent holds nothing');
  assert.equal(w.heldBy('/wt', () => { throw new Error('no lsof'); }), '');
  assert.equal(w.minutesOf('1-02:03:04'), 1440 + 120 + 3);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-held-'));
  try {
    const line = w.status({ dispatch: 'ctx_held', idle: 10, errors: 3, askMax: 60 }, {
      show: () => ({ state: 'running', workspace: `wt1::${dir}` }),
      newErrors: () => 0,
      waitingAsk: () => false,
      heldBy: () => ' holding=npm 18m pid=12',
      now: Date.now() + 3600000,
    });
    assert.equal(line, 'stale idle>10m holding=npm 18m pid=12 state=running');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('worker-stall: heldBy finds a real process by its working directory', { skip: spawnSync('lsof', ['-v']).error && 'no lsof' }, async () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-real-'));
  const child = require('child_process').spawn('sleep', ['30'], { cwd: dir, stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 300));
    assert.match(w.heldBy(dir), /^ holding=sleep \d+m pid=\d+$/);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('user-intent: a request for an answer waits like a question; a work order does not', () => {
  const { isQuestion } = require('../claude/hooks/lib/user-intent.cjs');
  for (const t of [
    'cho tôi câu lệnh để tôi chạy, đừng để placeholder như thế',
    'gửi tôi link PR nhé',
    'giải thích kĩ phần này',
  ]) assert.equal(isQuestion(t), true, t);
  for (const t of [
    'đã tạo secret rồi, làm tiếp plan đi',
    'cho phép vượt cap 4 nhé',
    'ok chạy plan đi',
    'chạy backfill dag sales từ 1/11 đến 20/11, xong gửi tôi link log',
    'làm hết, xong gửi anh link PR',
    'triển khai đi, rồi cho tôi xem bảng kết quả',
    'unpause dag x và thêm comment giải thích vào README',
    'fix bug, tell me when done',
    'Thêm bước liệt kê cho từng worker',
    'chạy serial, giải thích ngắn trong PR',
    'giải thích rồi sửa luôn',
    'liệt kê worker rồi dừng hết',
  ]) assert.equal(isQuestion(t), false, t);
});

test('ask-format-guard: a question longer than one line (sentences, a list, a draft) is held once', () => {
  const { runOnQuestions } = require('../claude/hooks/ask-format-guard.cjs');
  const runOn = 'Bản báo cáo tuần đã có đủ số liệu. Hai biểu đồ còn thiếu nhãn trục. Gửi bản này trước không?';
  const bulleted = 'Báo cáo tuần:\n- Số liệu đã đủ.\n- Hai biểu đồ còn thiếu nhãn trục.\n- Gửi bản này trước không?';
  const oneLine = 'Plan ~/.claude/plans/x/261125-bao-cao.md: gửi bản báo cáo tuần trước khi đủ nhãn trục?';
  assert.deepEqual(runOnQuestions({ questions: [{ question: runOn }] }), [runOn]);
  assert.deepEqual(runOnQuestions({ questions: [{ question: bulleted }] }), [bulleted], 'a list belongs in the message before the ask');
  assert.equal(runOnQuestions({ questions: [{ question: '(a) Gửi bản nháp.\n(b) Chờ thêm số liệu?' }] }).length, 1, 'lettered lines too');
  assert.equal(runOnQuestions({ questions: [{ question: 'Gửi tin này cho chị Lan không?\n\n"Dạ chị ơi, em kiểm xong rồi. Chị xem giúp em nhé."' }] }).length, 1,
    'a draft belongs in the message before the ask');
  assert.deepEqual(runOnQuestions({ questions: [{ question: oneLine }] }), [], 'one line naming the plan and what it decides passes');
  assert.deepEqual(runOnQuestions({ questions: [{ question: 'Gửi báo cáo tuần cho nhóm kho không?' }] }), [], 'one sentence passes');
  assert.deepEqual(runOnQuestions({ questions: [{ question: 'Cho Claude đọc file môi trường, nhãn "Cho phép đọc. Chỉ 5 câu."?' }] }), [], 'a quoted phrase is no sentence');
  assert.deepEqual(runOnQuestions({ questions: [{ question: 'Dựng bảng tạm theo kế hoạch dưới đây (nhánh mới, bản nháp; chưa merge) được không?' }] }), [],
    'a semicolon inside a parenthesised aside ends no sentence');
  assert.equal(runOnQuestions({ questions: [{ question: 'Số dư đầu kỳ lấy từ đâu? (Trả lời câu này là đồng ý dựng tab mới. Claude mở PR, chưa merge.)' }] }).length, 1,
    'an aside that runs sentences is context and counts');
  assert.deepEqual(runOnQuestions({ questions: [{ question: 'II. Kế hoạch thu tiền tháng này là số nào?' }] }), [], 'a roman-numeral label is no sentence');
  assert.deepEqual(runOnQuestions({}), []);
  const call = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', session_id: sid('ask-format'), tool_input: { questions: [{ question: oneLine }, { question: runOn }] } };
  const held = hook('ask-format-guard.cjs', call);
  assert.equal(held.status, 2);
  assert.match(held.stderr, /options' descriptions/);
  assert.equal(hook('ask-format-guard.cjs', call).status, 0, 'the same ask sent again passes');
  assert.equal(hook('ask-format-guard.cjs', { ...call, tool_input: { questions: [{ question: oneLine }] } }).status, 0);
  assert.equal(hook('ask-format-guard.cjs', { ...call, tool_name: 'Bash' }).status, 0);
});

test('ask-format-guard: an ask with no text of the reply since the last tool result or user message is held once', () => {
  const { hasContext } = require('../claude/hooks/ask-format-guard.cjs');
  const typed = { type: 'user', message: { content: 'chốt plan nhé' } };
  const text = { type: 'assistant', message: { content: [{ type: 'text', text: '# Bối cảnh\nĐã kiểm xong.' }] } };
  const think = { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Phiếu đã khớp schema, tôi sẽ hỏi bước duyệt' }] } };
  const edit = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: {} }] } };
  const ask1 = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }] } };
  const held = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', is_error: true, content: 'PreToolUse:AskUserQuestion hook error' }] } };
  const meta = { type: 'user', isMeta: true, message: { content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }] } };
  const other = { type: 'attachment' };
  assert.equal(hasContext([typed, think, text, other]), true, 'text before the ask, thinking before it');
  assert.equal(hasContext([typed, text, edit]), true, 'a parallel call of the same reply does not hide its text');
  assert.equal(hasContext([typed, think]), false, 'only thinking since the user wrote');
  assert.equal(hasContext([typed, think, think, edit, edit]), false, 'the report sat in thinking, then edits, then the ask');
  assert.equal(hasContext([typed, text, ask1, held, think]), false, 'the ask sent again after a hook held it');
  assert.equal(hasContext([typed, text, ask1, held, meta, think]), false, 'a system reminder is no message of the user');
  assert.equal(hasContext([typed, text, ask1, held, text]), true, 'context written again before the second ask');
  assert.equal(hasContext([think]), true, 'a tail that cannot tell fails open');
  // A call of the same reply runs before the ask streams in: text, Edit, its result, then the ask.
  const reply = (blocks) => ({ type: 'assistant', message: { id: 'm1', content: blocks } });
  const textM = reply([{ type: 'text', text: 'Script parse sai, đã sửa.' }]);
  const editM = reply([{ type: 'tool_use', id: 'e2', name: 'Edit', input: {} }]);
  const editResult = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'e2', content: 'ok' }] } };
  const askM = reply([{ type: 'tool_use', id: 'q2', name: 'AskUserQuestion', input: {} }]);
  assert.equal(hasContext([typed, textM, editM, editResult, askM], 'q2'), true, 'the result of a call of the same reply is no boundary');
  assert.equal(hasContext([typed, text, edit, editResult, askM], 'q2'), false, 'a result of an earlier reply still is');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'afg-'));
  const transcript = path.join(tmp, 't.jsonl');
  fs.writeFileSync(transcript, [typed, text, ask1, held, think].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const call = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', session_id: sid('ask-context'), transcript_path: transcript,
    tool_input: { questions: [{ question: 'Chạy plan ~/.claude/plans/x/261126-a.md bằng autopilot chứ?' }] } };
  const first = hook('ask-format-guard.cjs', call);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /first option's description/);
  assert.doesNotMatch(first.stderr, /end this turn/, 'one step only: no second way out');
  assert.equal(hook('ask-format-guard.cjs', call).status, 0, 'the same ask sent again passes');
  const described = { ...call, session_id: sid('ask-context-described'), tool_input: { questions: [{ question: 'Chạy plan ~/.claude/plans/x/261126-a.md bằng autopilot chứ?',
    options: [{ label: 'Chạy', description: 'Claude làm hết A–D không hỏi lại, kể cả merge MR vào main của repo khách hàng và xoá 6 file kaizen trên Desktop; báo cáo một lần khi xong.' },
      { label: 'Chưa', description: 'Plan giữ draft.' }] }] } };
  assert.equal(hook('ask-format-guard.cjs', described).status, 0, 'an ask whose option description carries the context passes at once');
  const resent = { ...call, tool_input: { questions: [{ question: call.tool_input.questions[0].question, options: [{ label: 'Chạy', description: 'Chạy hết A–D.' }] }] } };
  assert.equal(hook('ask-format-guard.cjs', resent).status, 0, 'the held ask sent again with its options changed passes');
  const thin = { ...described, session_id: sid('ask-context-thin'), tool_input: { questions: [{ question: 'Chạy plan chứ?', options: [{ label: 'Chạy', description: 'Chạy ngay.' }, { label: 'Chưa' }] }] } };
  assert.equal(hook('ask-format-guard.cjs', thin).status, 2, 'a short description carries no context');
  fs.writeFileSync(transcript, [typed, text].map((r) => JSON.stringify(r)).join('\n') + '\n');
  assert.equal(hook('ask-format-guard.cjs', { ...call, session_id: sid('ask-context-2') }).status, 0, 'an ask after text passes');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('ask-format-guard: thinking is no context, even a block whose signature marks it narration', () => {
  const { hasContext } = require('../claude/hooks/ask-format-guard.cjs');
  const typed = { type: 'user', message: { content: 'chốt plan nhé' } };
  // The signature header as Claude Code 2.1.332 transcripts carry it (field 2 > field 1 > field 8 names the
  // block kind), then a nonce; the encrypted body is left out. Orca folds both kinds into "Thought for Ns".
  const sig = (kind) => {
    const inner = Buffer.concat([Buffer.from([0x08, 0x14, 0x18, 0x02, 0x38, 0x01, 0x42, kind.length]), Buffer.from(kind)]);
    const body = Buffer.concat([Buffer.from([0x0a, inner.length]), inner, Buffer.from([0x12, 0x0c]), Buffer.alloc(12, 0x5a)]);
    return Buffer.concat([Buffer.from([0x08, 0x04, 0x12, body.length]), body]).toString('base64');
  };
  const block = (kind) => ({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Claude đang chờ CI.', signature: sig(kind) }] } });
  assert.equal(hasContext([typed, block('narration')]), false, 'narration shows folded, so the ask has nothing above it');
  assert.equal(hasContext([typed, block('thinking')]), false);
});

test('ask-format-guard: a transcript that lags behind the ask is read again before holding it', { timeout: 60000 }, async () => {
  const { spawn } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'afg-lag-'));
  const transcript = path.join(tmp, 't.jsonl');
  const line = (r) => `${JSON.stringify(r)}\n`;
  const result = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'ok' }] } };
  const reply = (blocks) => ({ type: 'assistant', message: { id: 'm9', content: blocks } });
  const run = (session, env) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(HOOKS, 'ask-format-guard.cjs')], { env: { ...process.env, ...env } });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => resolve({ status: code, stderr: err }));
    c.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', session_id: session, transcript_path: transcript,
      tool_use_id: 'q9', tool_input: { questions: [{ question: 'Chạy plan này chứ?' }] } }));
  });
  try {
    // The ask's own record never shows within the wait: the tail cannot tell, so the ask passes.
    fs.writeFileSync(transcript, line(result));
    assert.equal((await run(sid('afg-lag-a'), { ASK_GUARD_WAIT_MS: '300', ASK_GUARD_POLL_MS: '50' })).status, 0);
    // A wait set to 0 is no wait (a test or a machine that wants none): the same pass, at once.
    const timed = async (ms) => { const t0 = Date.now(); const r = await run(sid(`afg-lag-0-${ms}`), { ASK_GUARD_WAIT_MS: ms, ASK_GUARD_POLL_MS: '50' }); return { ...r, ms: Date.now() - t0 }; };
    const none = await timed('0');
    const some = await timed('1500');
    assert.equal(none.status, 0);
    assert.ok(some.ms - none.ms > 1000, `0 waited ${none.ms} ms, 1500 waited ${some.ms} ms`);
    // Empty or not a number: the default wait (1000 ms), not none.
    for (const bad of ['', 'soon']) {
      const d = await timed(bad);
      assert.ok(d.ms - none.ms > 600, `"${bad}" waited ${d.ms} ms, 0 waited ${none.ms} ms`);
    }
    // Text and the ask land during the wait: read again, they pass.
    fs.writeFileSync(transcript, line(result));
    const late = run(sid('afg-lag-b'), { ASK_GUARD_WAIT_MS: '3000', ASK_GUARD_POLL_MS: '50' });
    setTimeout(() => fs.appendFileSync(transcript, line(reply([{ type: 'text', text: '# Bối cảnh ở đây.' }])) +
      line(reply([{ type: 'tool_use', id: 'q9', name: 'AskUserQuestion', input: {} }]))), 200);
    assert.equal((await late).status, 0, 'text that landed during the wait was missed');
    // The ask lands with no text before it: still held.
    fs.writeFileSync(transcript, line(result));
    const bare = run(sid('afg-lag-c'), { ASK_GUARD_WAIT_MS: '3000', ASK_GUARD_POLL_MS: '50' });
    setTimeout(() => fs.appendFileSync(transcript, line(reply([{ type: 'tool_use', id: 'q9', name: 'AskUserQuestion', input: {} }]))), 200);
    const held = await bare;
    assert.equal(held.status, 2);
    assert.match(held.stderr, /option's description/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worker-stall: the checkout of a new worktree is no change; a file the worker writes later is', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-born-'));
  try {
    fs.writeFileSync(path.join(dir, '.gitignore'), 'x'); // written by the checkout, at the worktree's birth
    const born = fs.statSync(dir).birthtimeMs;
    if (!born) return; // a filesystem with no birth time: every file counts, as before
    const show = () => ({ state: 'ready', workspace: `id::${dir}` });
    const deps = (now) => ({ show, newErrors: () => 0, waitingAsk: () => null, heldBy: () => '', now, stateDir: path.join(os.tmpdir(), `nudge-born-state-${process.pid}`) });
    const o = { dispatch: 'ctx_born', idle: 10, errors: 3 };
    assert.equal(w.status(o, deps(born + 2 * 60000)), 'running new-worktree=2m state=ready', 'not changed=.gitignore');
    const edited = path.join(dir, 'src.js');
    fs.writeFileSync(edited, 'y');
    const later = new Date(born + 3 * 60000);
    fs.utimesSync(edited, later, later);
    assert.equal(w.status(o, deps(born + 4 * 60000)), 'running changed=src.js state=ready');
    assert.match(w.status(o, deps(born + 30 * 60000)), /^stale idle>10m/, 'an old worktree with nothing new is stale');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker-start-receipt: on Windows, agy run in a terminal (no Orca chat home) gets no chat-config warning', () => {
  const { acpHomes, agyConfigLines } = require('../claude/hooks/worker-start-receipt.cjs');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-orca-data-'));
  try {
    assert.deepEqual(acpHomes('win32', () => data), [], 'no antigravity-chat folder: nothing to check');
    assert.deepEqual(agyConfigLines(acpHomes('win32', () => data)), []);
    const chat = path.join(data, 'antigravity-chat');
    fs.mkdirSync(chat);
    assert.deepEqual(acpHomes('win32', () => data), [chat], 'Orca chat in use: its config is checked');
    assert.match(agyConfigLines([chat], data)[0], /không trỏ về/, 'a chat home whose config is not linked is still told');
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
});

test('worker-stall: a worker that only reads, its last message recent, is running; silent past --idle-min, stale', () => {
  const w = require('../claude/scripts/worker-stall.cjs');
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-said-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-old-ws-'));
  try {
    // An old worktree (a worker given an existing one): nothing in it changes while the worker reads.
    const old = new Date(Date.now() - 60 * 60000);
    fs.writeFileSync(path.join(dir, 'a.py'), 'x');
    fs.utimesSync(path.join(dir, 'a.py'), old, old);
    const now = Date.now();
    const reading = { role: 'assistant', timestamp: now - 60000, blocks: [{ type: 'tool-call', name: 'Read', input: { file_path: 'a.py' } }] };
    const page = (messages) => () => ({ result: { transcript: { messages, limited: false, nextCursor: 'c' } } });
    const o = { dispatch: 'ctx_said', idle: 10, errors: 3 };
    const deps = (msgs, at) => ({ show: () => ({ state: 'ready', workspace: `id::${dir}` }), now: at, heldBy: () => '',
      newErrors: (d) => w.newErrors(d, page(msgs), state), waitingAsk: () => false, lastMessage: (d) => w.lastMessage(d, state) });
    assert.equal(w.status(o, deps([reading], now)), 'running said=1m state=ready', 'dispatched a minute ago, reading');
    assert.match(w.status(o, deps([], now + 15 * 60000)), /^stale idle>10m/, 'its last message 16 minutes old');
    assert.match(w.status(o, deps([{ role: 'user', timestamp: now + 15 * 60000, blocks: [] }], now + 15 * 60000)), /^stale idle>10m/, 'a coordinator message is no step of the worker');
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The bash an agent's Bash tool runs: on Windows that is Git Bash (Claude Code's CLAUDE_CODE_GIT_BASH_PATH, else the
// bash beside git), not the first `bash` on PATH, which may be WSL's launcher with no distribution installed.
function agentBash() {
  if (process.platform !== 'win32') return 'bash';
  if (process.env.CLAUDE_CODE_GIT_BASH_PATH) return process.env.CLAUDE_CODE_GIT_BASH_PATH;
  const git = (spawnSync('where', ['git'], { encoding: 'utf8' }).stdout || '').split(/\r?\n/)[0].trim();
  for (const up of ['..', path.join('..', '..')]) {
    const b = git && path.join(path.dirname(git), up, 'bin', 'bash.exe');
    if (b && fs.existsSync(b)) return b;
  }
  return 'bash';
}
const BASH = agentBash();

test('watch.sh: a space-separated --ok/--wait list is refused at once; a comma-separated one waits on each state', { skip: spawnSync(BASH, ['--version']).status !== 0 && 'no bash' }, () => {
  // A path relative to cwd, which every bash reads.
  const cwd = path.join(__dirname, '..', 'claude', 'scripts');
  const run = (...a) => spawnSync(BASH, ['watch.sh', '--once', '--check', 'echo IN_PROGRESS shopify theme check', ...a], { encoding: 'utf8', cwd });
  const spaced = run('--ok', 'SUCCESS', '--wait', 'IN_PROGRESS QUEUED PENDING');
  assert.notEqual(spaced.status, 0);
  assert.match(spaced.stderr + spaced.stdout, /comma-separated/);
  const listed = run('--ok', 'SUCCESS', '--wait', 'IN_PROGRESS,QUEUED,PENDING');
  assert.doesNotMatch(listed.stderr + listed.stdout, /comma-separated|UNEXPECTED/);
});

test('watch.sh: --once creates a mark file accepted by the follow-up loop, with no shasum on the machine', { skip: spawnSync(BASH, ['-c', 'command -v sha1sum || command -v sha256sum']).status !== 0 && 'no bash, or no other hash command' }, () => {
  const cwd = path.join(__dirname, '..', 'claude', 'scripts');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-mark-'));
  // Hides shasum from the script whatever this machine has (Git Bash started outside a login shell lacks it).
  const noShasum = path.join(tmp, 'no-shasum.sh').replace(/\\/g, '/');
  fs.writeFileSync(noShasum, 'command() { [ "$2" = shasum ] && return 1; builtin command "$@"; }\nshasum() { echo "shasum: command not found" >&2; return 127; }\n');
  const env = { ...process.env, TMPDIR: tmp, BASH_ENV: noShasum };
  try {
    const once = spawnSync(BASH, ['watch.sh', '--once', '--check', 'echo done', '--ok', 'done', '--wait', 'running'], { encoding: 'utf8', cwd, env });
    assert.equal(once.status, 0, once.stderr + once.stdout);
    assert.equal(once.stderr, '', 'no missing-command warning on stderr');
    const loop = spawnSync(BASH, ['watch.sh', '--check', 'echo done', '--ok', 'done', '--wait', 'running', '--deadline', '1m', '--every', '5'], { encoding: 'utf8', cwd, env });
    assert.equal(loop.status, 0, loop.stderr + loop.stdout);
    assert.match(loop.stdout, /WATCH DONE/);
    assert.equal(loop.stderr, '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('heavy-reminder: a heavy command gets one reminder a session; wrapped, light and quoted ones get none', () => {
  const bash = (command, session) => context(hook('heavy-reminder.cjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, session_id: session }));
  const s1 = sid('heavy');
  const first = bash('cd app && npm run build', s1);
  assert.match(first, /heavy\.cjs/);
  assert.match(first, /npm run build/);
  assert.equal(bash('pnpm test', s1), '', 'reminded twice in one session');
  const s2 = sid('heavy');
  for (const light of ['node ~/.claude/scripts/heavy.cjs -- npm run build', 'npm --version', 'git status', 'npm run dev',
    'echo npm run build', 'grep pytest notes.txt', 'npx prettier --write .']) {
    assert.equal(bash(light, s2), '', `reminded on: ${light}`);
  }
  for (const heavy of ['bash -c "npm ci"']) assert.match(bash(heavy, s2), /npm ci/);
  assert.match(bash('cat heavy.cjs && npm test', sid('heavy')), /npm test/, 'a file named heavy.cjs turned the reminder off');
});

test('heavy-reminder: each common heavy shape is recognised, each light one is not', () => {
  const { findHeavy } = require(path.join(HOOKS, 'heavy-reminder.cjs'));
  for (const c of ['npm run build', 'npm run test:unit', 'npm test', 'pnpm build', 'npm ci', 'npm install', 'npm i', 'yarn',
    'yarn install', 'bun install', 'npx vitest run', 'vitest --run', 'pnpm exec jest', 'pytest -q', 'python3 -m pytest tests',
    'next build', 'npx playwright test', 'FOO=1 npm test', 'pnpm -C app build', 'pnpm --filter web build', 'pnpm -w install',
    'npm --prefix app run build', 'npm -w web run build', 'yarn workspace web build', 'uv run pytest', 'npx tsc --noEmit',
    'npm run typecheck']) assert.ok(findHeavy(c), `missed: ${c}`);
  // Light commands, and watchers or servers, which would hold a slot for the whole task.
  for (const c of ['npm run lint', 'npm run dev', 'yarn dev', 'npm run start', 'pnpm add lodash', 'npm --version', 'git status',
    'ls -la', 'bun', 'tsc --version', 'npm run build:watch', 'npm test -- --watch', 'npx jest --watch', 'npx vitest', 'vitest'])
    assert.equal(findHeavy(c), null, `took a light or long-running command for heavy: ${c}`);
});

test('orca-restart-nudge: a new runtime id since the last prompt of a session with workers is said once', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orn-'));
  const status = path.join(tmp, 'status.json');
  const t = path.join(tmp, 't.jsonl');
  const setRuntime = (id) => fs.writeFileSync(status, JSON.stringify({ result: { runtime: { runtimeId: id } } }));
  const spawned = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash',
    input: { command: 'orca orchestration worker-start --run r1 --name "w1-x" --agent antigravity' } }] } });
  const prompt = (sid) => spawnSync(process.execPath, [path.join(__dirname, '..', 'claude', 'hooks', 'orca-restart-nudge.cjs')], { encoding: 'utf8',
    env: { ...process.env, ORCA_RESTART_STATUS: status, ORCA_RESTART_STATE_DIR: path.join(tmp, 'state') },
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sid, transcript_path: t }) }).stdout;
  try {
    fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { content: 'giao worker giúp tôi' } }) + '\n');
    setRuntime('rt-1');
    assert.equal(prompt('s1'), '', 'no worker yet');
    fs.appendFileSync(t, spawned + '\n');
    assert.equal(prompt('s1'), '', 'first look stores the runtime');
    assert.equal(prompt('s1'), '', 'same runtime');
    setRuntime('rt-2');
    assert.match(JSON.parse(prompt('s1')).hookSpecificOutput.additionalContext, /Orca restarted/);
    assert.equal(prompt('s1'), '', 'said once per restart');
    fs.writeFileSync(t, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'dùng `orca orchestration worker-start` để giao' }] } }) + '\n');
    setRuntime('rt-3');
    assert.equal(prompt('s2'), '');
    setRuntime('rt-4');
    assert.equal(prompt('s2'), '', 'a reply naming the command started no worker');
    fs.writeFileSync(t, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'g', name: 'Bash',
      input: { command: 'grep -n "orchestration worker-start" README.md' } }] } }) + '\n');
    setRuntime('rt-5');
    assert.equal(prompt('s3'), '');
    setRuntime('rt-6');
    assert.equal(prompt('s3'), '', 'a command that only names worker-start started no worker');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scout-guard: a scan of a whole build or dependency folder is held; a command naming one file in it passes', () => {
  const { findScan, blockedDirs } = require(path.join(HOOKS, 'scout-guard.cjs'));
  const T = ['ta', 'rget'].join('');
  const dirs = new Set(['node_modules', 'dist', T, '.venv']);
  const held = [
    `grep -rn foo ${T}/`, 'grep -rn --color foo node_modules/', 'grep -rl narration app/out app/dist', 'rg narration node_modules', `find ${T} -name '*.json'`,
    `ls -R ${T}`, 'tree dist', 'Get-ChildItem -Recurse node_modules', `bash -c 'grep -r x dist'`, 'cd app && grep -R --include=*.js x ./dist',
  ];
  const passed = [
    `cp ${T}/manifest.json .ci-baseline/dbt_pg/manifest.json`, `cat ${T}/manifest.json`, `dbt parse && cp ${T}/manifest.json /tmp/m.json`,
    'cat node_modules/x/package.json', 'grep -n y dist/a.js', 'ls app/dist', 'echo dist', 'find . -name x', 'grep -rn foo src/',
    'git commit -m "grep -r x dist"', 'ls .venv/bin',
    // Option values name folders to leave out, and one file is one file, for every scanning tool.
    'tree -I node_modules', 'tree -L 2 -I node_modules', 'grep -rn foo --exclude-dir node_modules .', 'grep -rn -e dist -e build src/',
    'rg -n x node_modules/zod/lib/index.d.ts', 'rg -n "export" node_modules/zod/package.json', 'du -sh node_modules', 'find ./dist -maxdepth 1',
  ];
  for (const c of held) assert.ok(findScan(c, dirs), c);
  for (const c of passed) assert.equal(findScan(c, dirs), null, c);
  assert.ok(findScan('Get-ChildItem C:/repo/node_modules -Recurse', dirs), 'a PowerShell path (backslashes turned to / by the hook)');
  const ps = hook('scout-guard.cjs', { hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: 'Get-ChildItem -Recurse .\\node_modules' } });
  assert.equal(ps.status, 2, 'a PowerShell command with backslash paths');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-'));
  const f = path.join(tmp, '.ckignore');
  fs.writeFileSync(f, '# c\nnode_modules\nvendor\n!vendor\nsrc/gen/*\n');
  assert.deepEqual([...blockedDirs(f)], ['node_modules'], 'bare names only; a ! line takes one out');
  assert.ok(blockedDirs(path.join(tmp, 'none')).has('node_modules'), 'no file: the kit defaults');
  fs.rmSync(tmp, { recursive: true, force: true });
  const r = hook('scout-guard.cjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'grep -rn foo node_modules/' } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Name the file you need/);
  assert.equal(hook('scout-guard.cjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat node_modules/x/package.json' } }).status, 0);
});

test('push-base-reminder: a push of a branch lacking its base is said once; one containing it, or the base itself, passes', () => {
  const { behindBase } = require(path.join(HOOKS, 'push-base-reminder.cjs'));
  const { execSync } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pbr-'));
  const sh = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  sh(`git init -q --bare -b main "${origin}"`, tmp);
  sh(`git clone -q "${origin}" repo`, tmp);
  sh('git checkout -q -b main && git commit -q --allow-empty -m a && git push -q origin main && git remote set-head origin main', repo);
  sh('git checkout -q -b feat && git commit -q --allow-empty -m f', repo);
  assert.equal(behindBase('git push -u origin feat', repo), '', 'feat holds origin/main');
  sh('git checkout -q main && git commit -q --allow-empty -m b && git push -q origin main && git checkout -q feat', repo);
  assert.equal(behindBase('git push -u origin feat', repo), 'feat (origin/main)', 'main moved on: feat lacks it');
  assert.equal(behindBase(`git -C "${repo}" push`, tmp), 'feat (origin/main)', 'git -C');
  assert.equal(behindBase('git push origin main', repo), '', 'the base itself');
  assert.equal(behindBase('git push origin --delete feat', repo), '', 'a delete');
  sh('git tag v1', repo);
  assert.equal(behindBase('git push origin v1', repo), '', 'a tag');
  sh('git merge -q --no-edit origin/main', repo);
  assert.equal(behindBase('git push', repo), '', 'base merged');
  fs.rmSync(tmp, { recursive: true, force: true });
});
