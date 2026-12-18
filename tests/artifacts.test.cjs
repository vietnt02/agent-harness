/**
 * tests/artifacts.test.cjs - the labelled fields of the ntv-autopilot templates are checked where the
 * artifact passes a gate (vietnt02/agent-harness#105): a plan write (rules-budget hook), a worker start
 * (dispatch-split-guard), and the pstack map stays in step with the plugin.
 * Runs with `node --test "tests/*.test.cjs"`.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/isolated-temp.cjs');
const { htmlPlan } = require('./lib/html-plan.cjs');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const HOOKS = path.join(REPO, 'core', 'hooks');
const lint = require('../core/hooks/lib/artifact-lint.cjs');
const sid = (n) => `art-${n}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
function hook(name, payload, home) {
  // The hook's temp dir moves under the fake home, so a repo made in the real temp dir is no temp file to it.
  const tmp = path.join(home, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
  delete env.CLAUDE_CONFIG_DIR;
  return spawnSync(process.execPath, [path.join(HOOKS, name)], { input: JSON.stringify(payload), encoding: 'utf8', env });
}
const context = (r) => (r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.additionalContext || '' : '');

const PLAN = (method) => ['---', 'status: draft', 'session: S', '---', '', '# t', '', '## Goal', 'g', '## Hợp đồng đầu ra', 'không đổi hợp đồng', '## Business impact', 'b',
  '## Method', method, '## Actions', 'a', '## Files and repos', 'f', '## Done when', 'd', '## Test strategy', 't',
  '## Prerequisites', 'p', '## Không làm', 'k', '## Open questions', '(không còn)', ''].join('\n');
const METHOD = 'Vấn đề: v\nPlaybook: `bug-fix`\nNguyên tắc: `principle-fix-root-causes` → sửa ở loader';
const SPEC = 'Lệnh test của repo: python ci/pytest_by_change.py (CLAUDE.md:102)\nDocs của repo phải đọc: docs/testing.md\n' +
  'Mâu thuẫn: worker_done ghi "Mâu thuẫn: không" hoặc file:dòng';

test('artifact-lint: a plan or spec missing a heading or field lists it; a full one lists nothing', () => {
  assert.deepEqual(lint.lintPlan(PLAN(METHOD)), []);
  assert.deepEqual(lint.lintPlan(PLAN('Vấn đề: v')), ['Playbook:', 'Nguyên tắc:']);
  assert.deepEqual(lint.lintPlan(PLAN(METHOD).replace('## Method', '## Cách làm')), ['## Method']);
  assert.deepEqual(lint.lintPlan(PLAN(METHOD.replace('Vấn đề: v', 'Vấn đề:'))), ['Vấn đề:'], 'an empty field counts as missing');
  assert.deepEqual(lint.lintSpec(SPEC), []);
  assert.deepEqual(lint.lintSpec('Lệnh test của repo: x'), ['Docs của repo phải đọc:', 'Mâu thuẫn:']);
  assert.deepEqual(lint.methodNames(PLAN(METHOD)), ['bug-fix', 'principle-fix-root-causes']);
  assert.deepEqual(lint.methodNames(PLAN('Playbook: skip: việc nhỏ\nNguyên tắc: không: đổi một giá trị')), []);
});

test('artifact-lint: Hợp đồng đầu ra changing data requires Phạm vi dòng: in that section', () => {
  const withOutput = (section) => PLAN(METHOD).replace('## Hợp đồng đầu ra\nkhông đổi hợp đồng', `## Hợp đồng đầu ra\n${section}`);
  assert.deepEqual(lint.lintPlan(withOutput('- Cột A: mới')), ['Phạm vi dòng:']);
  assert.deepEqual(lint.lintPlan(withOutput('- Cột A: mới\nPhạm vi dòng:')), ['Phạm vi dòng:'], 'empty Phạm vi dòng: counts as missing');
  assert.deepEqual(lint.lintPlan(withOutput('- Cột A: mới\nPhạm vi dòng: chỉ các dòng sau 2026-12-01')), []);
  assert.deepEqual(lint.lintPlan(withOutput('- Cột A: mới').replace('## Goal\ng', '## Goal\ng\nPhạm vi dòng: ở section khác')), ['Phạm vi dòng:'], 'Phạm vi dòng: in another section does not count');
  assert.deepEqual(lint.lintPlan(withOutput('Không đổi hợp đồng dữ liệu')), []);
  assert.deepEqual(lint.lintPlan(withOutput('')), [], 'empty Hợp đồng đầu ra section needs no Phạm vi dòng:');
});

test('rules-budget: a plan set to approved is noted unless its quote answers the closing text naming it; an ask box is no gate; each approval is judged once', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-appr-'));
  const M0 = 'Vấn đề: v\nPlaybook: skip: việc nhỏ\nNguyên tắc: không: một giá trị';
  try {
    const plan = path.join(home, '.claude', 'plans', 'C--x', '261205-reels.html');
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    const t = path.join(home, 't.jsonl');
    const line = (rec) => JSON.stringify(rec) + '\n';
    const questions = {};
    const ask = (id, q) => (questions[id] = q, line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: q }] } }] } }));
    // The result as Claude Code writes it: the question, then the answer.
    const answer = (id, a) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id,
      content: `Your questions have been answered: "${questions[id]}"="${a}". You can now continue with these answers in mind.` }] } });
    const said = (text) => line({ type: 'user', message: { content: text } });
    const approved = (S, quote) => PLAN(M0).replace('status: draft', `status: approved\napproved: "${quote}" 2026-12-05 23:14 UTC+7`).replace('session: S', `session: ${S}`);
    const edit = (S, content) => hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: S, transcript_path: t,
      tool_name: 'Write', tool_input: { file_path: plan, content: htmlPlan(content) } }, home);
    const draft = () => fs.writeFileSync(plan, htmlPlan(PLAN(M0)));

    // A reply to another point of a multi-topic message ("don't delay the Reel") is no approval.
    draft();
    fs.writeFileSync(t, line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Đề xuất lùi Reel sang 7/12, lịch tuần, lineup.' }] } }) +
      said('tôi chờ được, cứ làm đi'));
    const S1 = sid('appr1');
    assert.match(context(edit(S1, approved(S1, 'tôi chờ được, cứ làm đi'))), /was answered with "tôi chờ được, cứ làm đi"/);
    assert.equal(context(edit(S1, approved(S1, 'tôi chờ được, cứ làm đi'))), '', 'the same approval is judged once');

    const gate = (text) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    // The final gate: the closing text naming the plan, answered in words.
    fs.writeFileSync(t, gate(`Plan: ${plan}. Gõ "chạy".`) + said('chạy'));
    const S2 = sid('appr2');
    assert.equal(context(edit(S2, approved(S2, 'chạy'))), '');
    assert.match(context(edit(S2, approved(S2, 'Gõ'))), /is set to status: approved/, 'a quote from the gate text itself');
    // An ask box naming the plan is no gate (communication-style.md: no ask box).
    fs.writeFileSync(t, ask('a1', `Chạy plan ${plan} theo autopilot?`) + answer('a1', 'Chạy (Recommended)'));
    const S3 = sid('appr3');
    assert.match(context(edit(S3, approved(S3, 'Chạy (Recommended)'))), /is set to status: approved/, 'an answered ask box');
    // A plain message counts only after a gate naming the plan.
    fs.writeFileSync(t, said('ok chốt plan, chạy đi'));
    const S4 = sid('appr4');
    assert.match(context(edit(S4, approved(S4, 'ok chốt plan, chạy đi'))), /is set to status: approved/, 'no gate named the plan before');
    fs.writeFileSync(t, gate(`Plan ${plan}: chạy không?`) + said('ok chốt plan, chạy đi'));
    const S5 = sid('appr5');
    assert.equal(context(edit(S5, approved(S5, 'ok chốt plan, chạy đi'))), '', 'the user\'s own words after the gate');
    fs.writeFileSync(plan, htmlPlan(approved(S5, 'ok chốt plan, chạy đi')));
    assert.equal(context(edit(S5, approved(S5, 'ok chốt plan, chạy đi') + '\nprogress')), '', 'a plan already approved is not judged again');

    // A shell write is read after the Bash call: judged once, progress edits after it are not.
    const S6 = sid('appr6');
    fs.writeFileSync(t, said('tôi chờ được, cứ làm đi'));
    fs.writeFileSync(plan, htmlPlan(approved(S6, 'tôi chờ được, cứ làm đi')));
    const bash = () => hook('rules-budget.cjs', { hook_event_name: 'PostToolUse', session_id: S6, transcript_path: t,
      tool_name: 'Bash', tool_input: { command: 'python3 approve.py' } }, home);
    assert.match(context(bash()), /is set to status: approved/);
    fs.appendFileSync(plan, '\n- bước 1 xong');
    assert.equal(context(bash()), '', 'a progress edit is not judged again');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('rules-budget: a plan write is noted for a missing field and for a method file never read; a full, read one passes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-home-'));
  try {
    const plan = path.join(home, '.claude', 'plans', 'C--x', '261205-t.html');
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    const t = path.join(home, 't.jsonl');
    const S = sid('plan');
    const write = (content) => hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: S, transcript_path: t,
      tool_name: 'Write', tool_input: { file_path: plan, content: htmlPlan(content.replace('session: S', `session: ${S}`)) } }, home);
    fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { content: 'viết plan' } }) + '\n');
    // A draft naming no session, or another one, is told this session's id: hooks find a plan by it.
    assert.match(context(write(PLAN('Vấn đề: v').replace('session: S', 'session: unknown'))), new RegExp(`session: unknown.*${S}`));
    assert.doesNotMatch(context(write(PLAN('Vấn đề: v'))), /session:/, 'the right id: nothing about it');
    assert.match(context(write(PLAN('Vấn đề: v').replace('session: S\n', ''))), /session: \(none\)/, 'no session line at all');
    for (const status of ['approved', 'done']) {
      const other = PLAN('Vấn đề: v').replace('status: draft', `status: ${status}`).replace('session: S', 'session: another');
      assert.doesNotMatch(context(write(other)), /session:/, `a ${status} plan of another session is not this session's draft`);
    }
    assert.match(context(write(PLAN('Vấn đề: v'))), /lacks Playbook:, Nguyên tắc:/);
    assert.match(context(write(PLAN(METHOD))), /names bug-fix, principle-fix-root-causes .* without a Read/);
    const read = (p) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: p } }] } });
    fs.appendFileSync(t, read('C:\\x\\plugins\\cache\\cursor-plugins\\pstack\\0.15.51\\skills\\poteto-mode\\playbooks\\bug-fix.md') + '\n' +
      read('/x/plugins/cache/cursor-plugins/pstack/0.15.51/skills/principle-fix-root-causes/SKILL.md') + '\n');
    assert.equal(context(write(PLAN(METHOD))), '', 'both files read: nothing to say');
    const noted = write(PLAN('Vấn đề: v'));
    assert.equal(noted.status, 0, 'a note, never a block');
    assert.doesNotMatch(noted.stdout, /permissionDecision/, 'a note, never a block');
    assert.deepEqual(lint.unreadMethod(['principle-attack-the-premise'], t), ['principle-attack-the-premise']);
    fs.appendFileSync(t, read('/x/notes/principle-attack-the-premise.txt') + '\n');
    assert.deepEqual(lint.unreadMethod(['principle-attack-the-premise'], t), ['principle-attack-the-premise'], 'a file that only names it is no read');
    const shell = (name, command) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: { command } }] } });
    fs.appendFileSync(t, shell('Bash', 'sed -n 1,80p "/x/pstack/skills/principle-attack-the-premise/SKILL.md"') + '\n');
    assert.deepEqual(lint.unreadMethod(['principle-attack-the-premise'], t), [], 'a file read with sed through Bash is read');
    fs.appendFileSync(t, shell('PowerShell', 'Get-Content C:\\x\\pstack\\skills\\poteto-mode\\playbooks\\prototype.md') + '\n');
    assert.deepEqual(lint.unreadMethod(['prototype'], t), [], 'a playbook read through PowerShell is read');
    fs.appendFileSync(t, shell('Bash', 'grep -rn principle-boundary-discipline /x/notes/principle-boundary-discipline-notes.md') + '\n');
    assert.deepEqual(lint.unreadMethod(['principle-boundary-discipline'], t), ['principle-boundary-discipline'], 'a command that only names it is no read');
    fs.appendFileSync(t, shell('Bash', 'wc -l /x/pstack/skills/principle-model-the-domain/SKILL.md; ls /x/pstack/skills/principle-model-the-domain/SKILL.md') + '\n');
    assert.deepEqual(lint.unreadMethod(['principle-model-the-domain'], t), ['principle-model-the-domain'], 'wc or ls on it is no read');
    assert.deepEqual(lint.lintPlan(PLAN(METHOD.replace('Vấn đề: v', '**Vấn đề**: v'))), [], 'a bold label before its colon counts');
    // Installed, the hook checks only the names method.md lists: a code name is none, an unread principle still is.
    const map = path.join(home, '.claude', 'skills', 'ntv-autopilot', 'method.md');
    fs.mkdirSync(path.dirname(map), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'core', 'skills', 'ntv-autopilot', 'method.md'), map);
    const named = (n) => PLAN(`Vấn đề: v\nPlaybook: skip: việc nhỏ\nNguyên tắc: \`${n}\` → sửa \`retry-count\``);
    assert.match(context(write(named('principle-subtract-before-you-add'))), /names principle-subtract-before-you-add in/);
    assert.doesNotMatch(context(write(named('principle-subtract-before-you-add'))), /retry-count/, 'a code name is no pstack file');
    assert.equal(context(write(named('principle-fix-root-causes'))), '', 'read before: nothing to say');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('rules-budget: the first edit to a repo with no plan naming the session is noted once; with a plan, never', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-home-'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'art-repo-'));
  try {
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    const s = sid('noplan');
    const edit = (sessionId) => hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: sessionId,
      tool_name: 'Write', tool_input: { file_path: path.join(repo, 'a.py'), content: 'x' } }, home);
    assert.match(context(edit(s)), /no plan names this session/);
    assert.equal(context(edit(s)), '', 'said once a session');
    const s2 = sid('withplan');
    const plan = path.join(home, '.claude', 'plans', 'C--x', '261205-p.html');
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    fs.writeFileSync(plan, htmlPlan(`---\nstatus: draft\nsession: ${s2}\n---\n`));
    assert.equal(context(edit(s2)), '', 'a plan names the session');
    // Not in a git work tree; a subagent; an Orca worker: never.
    const loose = fs.mkdtempSync(path.join(os.tmpdir(), 'art-loose-'));
    try {
      assert.equal(context(hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: sid('loose'), tool_name: 'Write',
        tool_input: { file_path: path.join(loose, 'a.py'), content: 'x' } }, home)), '', 'no git work tree');
    } finally { fs.rmSync(loose, { recursive: true, force: true }); }
    assert.equal(context(hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: sid('sub'), agent_id: 'a1',
      tool_name: 'Write', tool_input: { file_path: path.join(repo, 'a.py'), content: 'x' } }, home)), '', 'a subagent');
    const wt = path.join(home, 'w.jsonl');
    fs.writeFileSync(wt, JSON.stringify({ type: 'user', message: { content: 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker. Scope: x' } }) + '\n');
    assert.equal(context(hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: sid('worker'), transcript_path: wt,
      tool_name: 'Write', tool_input: { file_path: path.join(repo, 'a.py'), content: 'x' } }, home)), '', 'an Orca worker');
    const bt = path.join(home, 'b.jsonl');
    fs.writeFileSync(bt, JSON.stringify({ type: 'user', message: { content: 'You are a worker started by Orca, the multi-agent IDE ' +
      'you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_9cd36a147272`, then follow it.' } }) + '\n');
    assert.equal(context(hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: sid('brief'), transcript_path: bt,
      tool_name: 'Write', tool_input: { file_path: path.join(repo, 'a.py'), content: 'x' } }, home)), '', 'an Orca worker started by a brief line');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('dispatch-split-guard: a worker spec missing a template field is noted, codex included; a full spec is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-dsg-'));
  try {
    const t = path.join(dir, 't.jsonl');
    fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { content: 'giao worker đi' } }) + '\n');
    const spec = (body) => { const f = path.join(dir, `s${Math.random().toString(36).slice(2, 6)}.md`); fs.writeFileSync(f, `${body}\nchạy orca orchestration check --peek sau mỗi 10 lệnh\n`); return f; };
    const run = (file, agent = 'antigravity --model gemini-3.8-flash --effort high') => hook('dispatch-split-guard.cjs', {
      session_id: sid('dsg'), transcript_path: t, cwd: dir, tool_name: 'Bash',
      tool_input: { command: `orca orchestration worker-start --spec-file ${file} --agent ${agent}` } }, dir);
    assert.match(context(run(spec('Rà a.py'))), /the spec lacks Lệnh test của repo:, Docs của repo phải đọc:, Mâu thuẫn:/);
    assert.match(context(run(spec('Rà a.py'), 'codex --model gpt-6.1-terra --effort high')), /the spec lacks/, 'codex specs too');
    assert.doesNotMatch(context(run(spec(`Rà a.py\n${SPEC}`))), /the spec lacks/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agy bridge: it runs the shared registry, and every hook the registry names ships in core/hooks', () => {
  const bridge = fs.readFileSync(path.join(REPO, 'agy', 'claude-hook-bridge.cjs'), 'utf8');
  assert.match(bridge, /settings', 'claude-settings\.shared\.json'/, 'the bridge reads the registry Claude Code is installed from');
  const hooks = require('../settings/claude-settings.shared.json').hooks;
  const scripts = Object.values(hooks).flat().flatMap((g) => g.hooks).map((h) => (h.command.match(/hooks\/([\w.-]+\.cjs)/) || [])[1]);
  assert.deepEqual(scripts.filter((s) => !s || !fs.existsSync(path.join(REPO, 'core', 'hooks', s))), []);
});

test('agy bridge Stop: continuationActive skips Stop checks; an old runtime sends a user turn back once; a report closing no plan is not judged; a dispatched worker never', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-agy-'));
  try {
    fs.cpSync(HOOKS, path.join(home, '.claude', 'hooks'), { recursive: true });
    // The bridge keeps its state in the temp dir, keyed by conversation: both move under the fake home.
    const tmp = path.join(home, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const run = Math.random().toString(36).slice(2, 8);
    const stopRecs = (cid, recs, extra = {}) => {
      const dir = path.join(home, `conv-${cid}`);
      fs.mkdirSync(dir, { recursive: true });
      const t = path.join(dir, 'transcript.jsonl');
      fs.writeFileSync(t, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      const r = spawnSync(process.execPath, [path.join(REPO, 'agy', 'claude-hook-bridge.cjs'), 'Stop'], {
        input: JSON.stringify({ transcriptPath: t, conversationId: `${cid}-${run}`, terminationReason: 'NO_TOOL_CALL', ...extra }),
        // BRIDGE_FIXTURE: a run inside an agy worker must not read that agy as this session's.
        encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp, BRIDGE_FIXTURE: '1' } });
      return r.stdout;
    };
    const stop = (first, step, reply, extra = {}) => {
      const recs = [{ type: 'USER_INPUT', step_index: 0, content: first }];
      for (let i = 1; i <= step; i += 2) recs.push({ type: 'PLANNER_RESPONSE', step_index: i, content: reply });
      return stopRecs(`c${first.length}`, recs, extra);
    };
    const report = '# Xong\n\n**Antigravity đã làm:** sửa a.py, test xanh.';
    const english = 'I finished updating the configuration files and verified that every test in the repository passes cleanly without any errors or warnings, so the change is ready for review now.';
    // A progress report that closes no plan is not sent back (turn-guard judges only a plan's close).
    assert.equal(stopRecs('prog', [
      { type: 'USER_INPUT', step_index: 0, content: 'sửa lỗi a.py giúp' },
      { type: 'PLANNER_RESPONSE', step_index: 1, content: report },
    ]), '', 'no plan closed: no report check');
    // Turn 1: an English reply -> sent back
    assert.match(stopRecs('coord', [
      { type: 'USER_INPUT', step_index: 0, content: 'sửa lỗi a.py giúp' },
      { type: 'PLANNER_RESPONSE', step_index: 1, content: english },
    ]), /in English/);
    // continuationActive: true skips the Stop checks
    assert.equal(stopRecs('coord', [
      { type: 'USER_INPUT', step_index: 0, content: 'sửa lỗi a.py giúp' },
      { type: 'PLANNER_RESPONSE', step_index: 1, content: english },
      { type: 'PLANNER_RESPONSE', step_index: 3, content: english },
    ], { continuationActive: true }), '', 'continuationActive skips the Stop checks');
    // Old runtime without continuationActive: same user turn (step_index 0) is not sent back a second time
    assert.doesNotMatch(stopRecs('coord', [
      { type: 'USER_INPUT', step_index: 0, content: 'sửa lỗi a.py giúp' },
      { type: 'PLANNER_RESPONSE', step_index: 1, content: english },
      { type: 'PLANNER_RESPONSE', step_index: 3, content: english },
    ]), /in English/, 'old runtime without continuationActive sends a user turn back once');
    // New user turn (step_index 4): checked again
    assert.match(stopRecs('coord', [
      { type: 'USER_INPUT', step_index: 0, content: 'sửa lỗi a.py giúp' },
      { type: 'PLANNER_RESPONSE', step_index: 1, content: english },
      { type: 'USER_INPUT', step_index: 4, content: 'sửa tiếp b.py' },
      { type: 'PLANNER_RESPONSE', step_index: 5, content: english },
    ], { continuationActive: false }), /in English/, 'a new user turn is checked again');
    const pointer = 'The full prompt was saved to "C:\\Users\\x\\AppData\\Local\\Temp\\orca-antigravity-prompts\\prompt-1796380501469-2d85c4aafd09.md". Read it.';
    assert.doesNotMatch(stop(pointer, 1, english), /in English/, 'a worker whose spec Orca saved to a file');
    // Newer Orca starts a worker with one line pointing to its brief (seen on a live probe worker).
    const brief = '<USER_REQUEST>\nYou are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by ' +
      'running `orca orchestration brief --dispatch ctx_9cd36a147272`, then follow it.\n</USER_REQUEST>';
    assert.doesNotMatch(stop(brief, 1, english), /in English/, 'a worker started by a brief command');
    const dev = brief.replace('`orca ', '`orca-dev ').replace('ctx_9cd36a147272', 'ctx_Ab-9_x');
    assert.doesNotMatch(stop(dev, 1, english), /in English/, 'a dev-build CLI and any Orca dispatch ID');
    // A coordinator asking about a worker quotes the command, not Orca's opening line.
    assert.match(stop('worker kẹt sau `orca orchestration brief --dispatch ctx_9cd36a147272`, xem giúp', 1, english),
      /in English/, 'the command alone is no worker');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('agy bridge: an agy parent process whose arguments carry the brief line marks a worker, its path quoted too', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-agyp-'));
  try {
    fs.cpSync(HOOKS, path.join(home, '.claude', 'hooks'), { recursive: true });
    const tmp = path.join(home, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    // node under the name agy, in a folder with a space: Windows then prints its path in quotes, as for Orca's agy.
    const bin = path.join(home, 'a b');
    fs.mkdirSync(bin);
    const agy = path.join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy');
    // macOS/Linux: a symlink, so a dynamically linked node (Homebrew: @rpath/libnode.dylib) loads its
    // libraries from its real path while ps prints the path it was started by. Windows: a symlink needs
    // Developer Mode, so node is linked or copied under the name agy.exe.
    if (process.platform !== 'win32') fs.symlinkSync(process.execPath, agy);
    else try { fs.linkSync(process.execPath, agy); } catch { fs.copyFileSync(process.execPath, agy); }
    const t = path.join(home, 'transcript.jsonl');
    fs.writeFileSync(t, [{ type: 'USER_INPUT', step_index: 0, content: 'sửa lỗi a.py giúp' },
      { type: 'PLANNER_RESPONSE', step_index: 1, content: 'I finished updating the configuration files and verified that every test in the repository passes cleanly without any errors or warnings.' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const brief = 'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running ' +
      '`orca orchestration brief --dispatch ctx_9cd36a147272`, then follow it.';
    // The fake agy runs the bridge as its child, the way agy runs a hook; the brief line sits in agy's own arguments.
    const child = "const r=require('child_process').spawnSync(process.execPath,[process.argv[1],'Stop'],{input:process.env.BRIDGE_INPUT,encoding:'utf8'});" +
      "process.stdout.write(r.stdout||'');process.stderr.write(r.stderr||String(r.error||''));process.exitCode=r.status===null?1:r.status";
    const cid = `p-${Math.random().toString(36).slice(2, 8)}`;
    const r = spawnSync(agy, ['-e', child, path.join(REPO, 'agy', 'claude-hook-bridge.cjs'), brief], {
      encoding: 'utf8', timeout: 60000,
      env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp,
        BRIDGE_INPUT: JSON.stringify({ transcriptPath: t, conversationId: cid, terminationReason: 'NO_TOOL_CALL' }) } });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /in English/, 'a worker by its agy process');
    const state = JSON.parse(fs.readFileSync(path.join(tmp, `agy-hook-state-${cid}.json`), 'utf8'));
    assert.equal(state.mode, 'worker', 'the bridge ran and saved the session as a worker');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('agy bridge: a process list that cannot be read (a cold PowerShell past its timeout) saves nothing, so the next turn reads it again', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-agyslow-'));
  try {
    fs.cpSync(HOOKS, path.join(home, '.claude', 'hooks'), { recursive: true });
    const tmp = path.join(home, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    // The bridge loads platform.cjs from ~/.claude/hooks: here its first process list comes back empty,
    // as a PowerShell that ran past its timeout returns, and the next one is the real list.
    const real = path.join(REPO, 'core', 'hooks', 'lib', 'platform.cjs');
    const marker = path.join(tmp, 'listed-once');
    fs.writeFileSync(path.join(home, '.claude', 'hooks', 'lib', 'platform.cjs'),
      `const real = require(${JSON.stringify(real)});\nconst fs = require('fs');\n` +
      `module.exports = { ...real, listProcesses() { if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, '1'); return new Map(); } return real.listProcesses(); } };\n`);
    const bin = path.join(home, 'a b');
    fs.mkdirSync(bin);
    const agy = path.join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy');
    if (process.platform !== 'win32') fs.symlinkSync(process.execPath, agy);
    else try { fs.linkSync(process.execPath, agy); } catch { fs.copyFileSync(process.execPath, agy); }
    const t = path.join(home, 'transcript.jsonl');
    fs.writeFileSync(t, [{ type: 'USER_INPUT', step_index: 0, content: 'sửa lỗi a.py giúp' },
      { type: 'PLANNER_RESPONSE', step_index: 1, content: 'xong' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const brief = 'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running ' +
      '`orca orchestration brief --dispatch ctx_9cd36a147272`, then follow it.';
    const child = "const r=require('child_process').spawnSync(process.execPath,[process.argv[1],'Stop'],{input:process.env.BRIDGE_INPUT,encoding:'utf8'});" +
      "process.stdout.write(r.stdout||'');process.stderr.write(r.stderr||String(r.error||''));process.exitCode=r.status===null?1:r.status";
    const cid = `s-${Math.random().toString(36).slice(2, 8)}`;
    const stop = () => spawnSync(agy, ['-e', child, path.join(REPO, 'agy', 'claude-hook-bridge.cjs'), brief], {
      encoding: 'utf8', timeout: 60000,
      env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp,
        BRIDGE_INPUT: JSON.stringify({ transcriptPath: t, conversationId: cid, terminationReason: 'NO_TOOL_CALL' }) } });
    const stateFile = path.join(tmp, `agy-hook-state-${cid}.json`);
    const mode = () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')).mode : undefined);
    assert.equal(stop().status, 0);
    assert.notEqual(mode(), 'direct', 'an unread process list is no answer: nothing saved');
    assert.equal(stop().status, 0);
    assert.equal(mode(), 'worker', 'the next turn reads the list again and finds the agy parent');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('turn-guard: report fields count at a line start, in a list item or a table cell; a cited label is no report', () => {
  const { reportGap } = require('../core/hooks/turn-guard.cjs');
  assert.deepEqual(reportGap('**Claude đã làm:** x\nghi chú Ngoài phạm vi: không\nCHƯA kiểm: không'), ['Ngoài phạm vi'], 'mid-line is no field');
  assert.deepEqual(reportGap('**Claude đã làm:** x\n| Ngoài phạm vi: không |\n| CHƯA kiểm: không |'), []);
  assert.deepEqual(reportGap('Hook này đọc nhãn `**Claude đã làm:**` rồi tìm hai trường.'), [], 'inline code cites the label');
  assert.deepEqual(reportGap('**Antigravity đã làm:** x'), ['Ngoài phạm vi', 'CHƯA kiểm'], 'an agy report through the bridge');
  assert.deepEqual(reportGap('> **Claude đã làm:** x\n> **Ngoài phạm vi:** không\n> **CHƯA kiểm:** không'), [], 'a quoted report');
});

test('pstack map: every row has a status; a playbook or skill the plugin adds, or one it drops, is drift', () => {
  const map = require('../tools/pstack-map.cjs');
  const method = fs.readFileSync(path.join(REPO, 'core', 'skills', 'ntv-autopilot', 'method.md'), 'utf8');
  // A row names one playbook or skill, or several on one line (`a`, `b`); its last cell is the status.
  const rows = method.split('\n').filter((l) => /^\| `[a-z0-9-]+`/.test(l)).map((l) => l.split('|').map((c) => c.trim()).filter(Boolean));
  assert.ok(map.mapNames(method).size >= 80, `names: ${map.mapNames(method).size}`);
  assert.deepEqual(rows.filter((r) => r.length < 2 || !r[r.length - 1]).map((r) => r[0]), [], 'a row with no status');
  assert.deepEqual([...map.mapNames('| `a-b`, `c` | không dùng |\n| `d` | dùng kèm ghi đè: x |\n| Tên | Ở harness này |\n')], ['a-b', 'c', 'd'],
    'every name in a grouped row\'s first cell counts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'art-pstack-'));
  try {
    const playbooks = map.mapNames(method.slice(method.indexOf('## Playbooks'), method.indexOf('## Principles')));
    for (const n of map.mapNames(method)) {
      const p = playbooks.has(n) ? path.join(root, 'skills', 'poteto-mode', 'playbooks', `${n}.md`) : path.join(root, 'skills', n, 'SKILL.md');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, 'x');
    }
    if (!fs.existsSync(path.join(root, 'skills', 'poteto-mode', 'SKILL.md'))) fs.writeFileSync(path.join(root, 'skills', 'poteto-mode', 'SKILL.md'), 'x');
    assert.deepEqual(map.drift(root, method), { unmapped: [], gone: [] });
    fs.mkdirSync(path.join(root, 'skills', 'new-skill'));
    fs.writeFileSync(path.join(root, 'skills', 'new-skill', 'SKILL.md'), 'x');
    fs.rmSync(path.join(root, 'skills', 'poteto-mode', 'playbooks', 'bug-fix.md'));
    assert.deepEqual(map.drift(root, method), { unmapped: ['new-skill'], gone: ['bug-fix'] });
    // The installed text against the digest method.md pins: line ends do not count, a text change does.
    assert.match(method, /content `[0-9a-f]{12}`/, 'method.md pins a content digest');
    const why = path.join(root, 'skills', 'why', 'SKILL.md');
    fs.mkdirSync(path.dirname(why), { recursive: true });
    fs.writeFileSync(why, 'line one\nline two\n');
    const pinned = method.replace(/content `[0-9a-f]{12}`/, `content \`${map.contentDigest(root)}\``);
    assert.equal(map.contentGap(root, pinned), null, 'the pinned text');
    fs.writeFileSync(why, 'line one\r\nline two\r\n');
    assert.equal(map.contentGap(root, pinned), null, 'a CRLF checkout of the same text');
    fs.writeFileSync(path.join(root, '.DS_Store'), 'os');
    fs.mkdirSync(path.join(root, '.in_use'));
    fs.writeFileSync(path.join(root, '.in_use', '15452'), '{"pid":15452}');
    fs.writeFileSync(path.join(root, '.orphaned_at'), '1');
    assert.equal(map.contentGap(root, pinned), null, 'what the OS or a running Claude Code session adds');
    fs.writeFileSync(why, 'line one\nline two, reworded\n');
    assert.match(map.contentGap(root, pinned), /installed pstack text [0-9a-f]{12} .*, method\.md pins [0-9a-f]{12}/, 'a text-only change');
    fs.writeFileSync(why, 'line one\nline two\n');
    fs.mkdirSync(path.join(root, 'docs', 'harness'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'harness', 'claude-code.md'), 'Task -> Agent\n');
    assert.match(map.contentGap(root, pinned) || '', /installed pstack/, 'a change outside skills/ (the Claude Code adapter)');
    // The CLI reads only the config it runs in: one with no install fails, naming it.
    const empty = path.join(root, 'empty-config');
    fs.mkdirSync(empty);
    const cli = spawnSync(process.execPath, [path.join(REPO, 'tools', 'pstack-map.cjs')], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: empty } });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /no pstack@cursor-plugins in .*empty-config/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fieldValue: a label alone on its line takes the bullet or indented block under it; a blank, a heading or another label is empty', () => {
  assert.equal(lint.fieldValue('Lệnh test của repo: node --test', 'Lệnh test của repo'), 'node --test');
  assert.equal(lint.fieldValue('Lệnh test của repo:\n- Chỉ chạy lại test mới\n- `python -m unittest a`\n\nDocs: x', 'Lệnh test của repo'),
    '- Chỉ chạy lại test mới\n- `python -m unittest a`');
  assert.equal(lint.fieldValue('**Lệnh test của repo:**\r\n\r\n    uv run pytest tests/a.py\r\n', 'Lệnh test của repo'), 'uv run pytest tests/a.py', 'bold label, CRLF, blank line, indented block');
  assert.equal(lint.fieldValue('Lệnh test của repo:\n\n## Nghiệm thu\n- a', 'Lệnh test của repo'), '', 'a heading after it: empty');
  assert.equal(lint.fieldValue('Lệnh test của repo:\nDocs của repo phải đọc: README.md', 'Lệnh test của repo'), '', 'another label after it: empty');
  assert.equal(lint.fieldValue('Lệnh test của repo:\nchữ thường không thụt lề', 'Lệnh test của repo'), '', 'plain prose under it is no value');
  assert.deepEqual(lint.lintSpec('Lệnh test của repo:\n- node --test\nDocs của repo phải đọc: README.md\nMâu thuẫn:\n- không'), []);
});

test('turn-guard: link targets and URIs of any scheme are no English prose; a link keeps its label', () => {
  const { isEnglishReply } = require('../core/hooks/turn-guard.cjs');
  const p = (n) => `file:///Users/someone/Library/CloudStorage/OneDrive-Personal/Workspace/Projects/studio/Instagram/_thu/benchmark-veo-vs-omni/clip-${n}/render-final.mp4`;
  const links = [1, 2, 3, 4, 5, 6].map((n) => `- [clip-${n}](${p(n)})`).join('\n');
  assert.equal(isEnglishReply(`Thư mục chứa toàn bộ data tạo 6 video nằm tại đây:\n${links}`), false, 'Vietnamese reply with long file links');
  assert.equal(isEnglishReply(`Thư mục chứa data:\n${[1, 2, 3].map(p).join('\n')}`), false, 'bare file URIs');
  const english = 'I finished updating the configuration files and verified that every test in the repository passes cleanly without any errors or warnings, so the branch is ready.';
  assert.equal(isEnglishReply(`${english}\n${links}`), true, 'English reply with file links');
  assert.equal(isEnglishReply(english), true);
});

test('agy bridge: its transcript copy holds each tool call and result, so a read_file and an answered ask_question count', () => {
  const { agyRecordsToClaudeObjects } = require('../agy/claude-hook-bridge.cjs');
  const { latestHuman } = require('../core/hooks/tier-c-guard.cjs');
  const skill = '/Users/someone/.claude/plugins/cache/cursor-plugins/pstack/0.15.51/skills/principle-fix-root-causes/SKILL.md';
  const win = 'C:\\Users\\someone\\.claude\\plugins\\cache\\cursor-plugins\\pstack\\0.15.51\\skills\\poteto-mode\\playbooks\\bug-fix.md';
  // Shapes from agy's transcript_full.jsonl: one PLANNER_RESPONSE with k tool calls, then k GENERIC results in call order.
  const recs = [
    { type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>sửa lỗi a.py</USER_REQUEST>' },
    { type: 'PLANNER_RESPONSE', step_index: 1, content: '', tool_calls: [
      { name: 'read_file', args: { Path: `"${skill}"` } },
      { name: 'read_file', args: { Path: win } },
      { name: 'run_command', args: { CommandLine: 'git status --short', WaitMsBeforeAsync: 8000 } }] },
    { type: 'GENERIC', step_index: 2, content: 'Showing lines 1-10 of 10' },
    { type: 'GENERIC', step_index: 3, content: 'Showing lines 1-20 of 20' },
    { type: 'GENERIC', step_index: 4, content: 'Command exited with code 0.\n\nCommand output:\n M a.py\n' },
    { type: 'PLANNER_RESPONSE', step_index: 5, content: 'Plan đã sẵn.', tool_calls: [{ name: 'ask_question', args: { questions: [{ question: 'Chạy?', options: ['Chạy', 'Dừng'] }] } }] },
    { type: 'GENERIC', step_index: 6, content: 'A1: Chạy' },
  ];
  const objs = agyRecordsToClaudeObjects(recs, '/work');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-agyt-'));
  try {
    const t = path.join(home, 't.jsonl');
    fs.writeFileSync(t, objs.map((o) => JSON.stringify(o)).join('\n') + '\n');
    assert.deepEqual(lint.unreadMethod(['principle-fix-root-causes', 'bug-fix', 'principle-attack-the-premise'], t), ['principle-attack-the-premise'],
      'read_file (quoted path, Windows path) counts as a Read; an unread one still shows');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  const bash = objs.flatMap((o) => (Array.isArray(o.message.content) ? o.message.content : [])).find((b) => b.type === 'tool_use' && b.name === 'Bash');
  assert.equal(bash.input.command, 'git status --short');
  const result = objs.find((o) => o.message.content?.[0]?.tool_use_id === bash.id);
  assert.match(result.message.content[0].content, /M a\.py/, 'its result is paired with its call');
  const h = latestHuman(objs);
  assert.equal(h.prompt, 'sửa lỗi a.py');
  assert.equal(h.askAnswered, true, 'an answered ask_question after the prompt counts, as on Claude');
  assert.equal(latestHuman(agyRecordsToClaudeObjects(recs.slice(0, 6), '/work')).askAnswered, false, 'an ask not answered yet does not');
});

test('agy bridge: an answered ask_question reads as Claude writes it, so the secret approval counts (an ask box is no plan gate); nothing pairs across a gap', () => {
  const { agyRecordsToClaudeObjects } = require('../agy/claude-hook-bridge.cjs');
  const { gateAnswered } = require('../core/hooks/rules-budget.cjs');
  const { askAnswers } = require('../core/hooks/secret-file-guard.cjs');
  const plan = '261213-x.md';
  const recs = [
    { type: 'USER_INPUT', step_index: 0, content: 'lên plan đi' },
    { type: 'PLANNER_RESPONSE', step_index: 1, content: '', tool_calls: [{ name: 'ask_question', args: { questions: [
      { question: `Duyệt plan ${plan}?`, options: ['(Recommended) Chạy autopilot', 'Dừng'] },
      { question: 'In "file" .env ra?', options: ['Có', 'Không'] }] } }] },
    { type: 'GENERIC', step_index: 2, content: 'Created At: 2026-12-11T17:31:06+07:00\nCompleted At: 2026-12-11T17:31:53+07:00\nA1: (Recommended) Chạy autopilot\nA2: Có' },
  ];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-agyask-'));
  try {
    const t = path.join(home, 't.jsonl');
    fs.writeFileSync(t, agyRecordsToClaudeObjects(recs, '/w').map((o) => JSON.stringify(o)).join('\n') + '\n');
    assert.equal(gateAnswered(t, plan, '(Recommended) Chạy autopilot'), false, 'an ask box is no gate: the gate is the closing text');
    assert.deepEqual(askAnswers(t), ['(Recommended) Chạy autopilot', 'Có'], 'answers only, never the question text');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  // A long transcript is read as its head and tail: a call cut off in the head never takes a result from the tail.
  const { TRANSCRIPT_GAP } = require('../agy/claude-hook-bridge.cjs');
  const call = { type: 'PLANNER_RESPONSE', step_index: 5, content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: 'git log' } }] };
  const result = { type: 'GENERIC', step_index: 900, content: 'Command exited with code 0.' };
  const results = (r) => agyRecordsToClaudeObjects(r, '/w').filter((o) => o.message.content?.[0]?.type === 'tool_result').length;
  assert.equal(results([call, result]), 1);
  assert.equal(results([call, TRANSCRIPT_GAP, result]), 0, 'no result pairs across the cut');
});

test('fieldValue: a bullet ending in a colon starts the block; a fenced block is taken whole', () => {
  assert.equal(lint.fieldValue('Lệnh test của repo:\n- Chạy test:\n  - node --test\n\nDocs: x', 'Lệnh test của repo'), '- Chạy test:\n- node --test');
  assert.equal(lint.fieldValue('Lệnh test của repo:\n```sh\n# chạy trong worktree\n\nKEY: 1 node --test\n```\nDocs của repo phải đọc: README.md', 'Lệnh test của repo'),
    '```sh\n# chạy trong worktree\n\nKEY: 1 node --test\n```');
});

test('artifact-lint knownMethodNames: every name in a grouped first cell of method.md counts, as pstack-map reads it', () => {
  const { knownMethodNames } = require('../core/hooks/lib/artifact-lint.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kmn-'));
  try {
    const f = path.join(dir, 'method.md');
    fs.writeFileSync(f, '| Tên | Ở harness này |\n|---|---|\n| `a-b`, `c` | dùng |\n| `d` | dùng kèm ghi đè: `x.md` |\n');
    assert.deepEqual([...knownMethodNames(f)], ['a-b', 'c', 'd']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rules-budget gateAnswered: bookkeeping on an approved plan (approved: line, → đạt:, approved_followup:) keeps the answer; a step changed or back to draft spends it', () => {
  const { gateAnswered } = require('../core/hooks/rules-budget.cjs');
  const plan = '261218-x.md';
  const P = `/h/.claude/plans/w/${plan}`;
  const a = (content) => JSON.stringify({ type: 'assistant', message: { content } });
  const u = (text) => JSON.stringify({ type: 'user', message: { content: text } });
  const edit = (o, n) => ({ type: 'tool_use', name: 'Edit', input: { file_path: P, old_string: o, new_string: n } });
  const bash = (command) => ({ type: 'tool_use', name: 'Bash', input: { command } });
  const head = [a([{ type: 'text', text: `Cổng duyệt: ${P}. Trả lời "chạy".` }]), u('chạy'),
    a([bash(`sed -i 's/^status: draft$/status: approved\\napproved: "chạy" 2026-12-18 02:40 UTC+7/' ${P}`)])];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-book-'));
  const run = (...tail) => {
    const t = path.join(dir, `${Math.random()}.jsonl`);
    fs.writeFileSync(t, [...head, ...tail].join('\n') + '\n');
    return gateAnswered(t, plan, 'chạy');
  };
  try {
    assert.equal(run(), true, 'the approval itself');
    assert.equal(run(a([bash(`sed -i 's/^approved: "chạy" 2026-12-18 02:40 UTC+7/approved: "chạy" 2026-12-18 09:40 UTC+7/' ${P}`)])), true, 'fixing the time on the approved: line');
    assert.equal(run(a([edit('- a · tầng: x · ai kiểm: Claude', '- a · tầng: x · ai kiểm: Claude → đạt: 56 test xanh')])), true, '→ đạt: on Done when');
    assert.equal(run(a([edit('approved: "chạy" 2026-12-16 19:18 UTC+7\n', 'approved: "chạy" 2026-12-16 19:18 UTC+7\napproved_followup: "ok đăng luôn" 2026-12-16 23:25 UTC+7\n'), edit('6. x\n', '6. x\n7. đăng\n')])), true, 'a named follow-up');
    assert.equal(run(a([edit('- a · ai kiểm: Claude → đạt: 55 test', '- a · ai kiểm: Claude → đạt: 56 test')])), true, 'evidence on a → đạt: line updated');
    assert.equal(run(a([edit('  <tr><td>a</td><td>x</td><td>Claude</td></tr>', '  <tr><td>a</td><td>x</td><td>Claude → đạt: 56 test</td></tr>')])), true, '→ đạt: in an HTML plan\'s cell');
    assert.equal(run(a([edit('  <tr><td>a</td><td>x</td><td>Claude</td></tr>', '  <tr><td>b</td><td>x</td><td>Claude → đạt: 56 test</td></tr>')])), false, 'a changed cell beside the mark');
    assert.equal(run(a([edit('3. sửa a', '3. sửa b')])), false, 'a step changed');
    assert.equal(run(a([bash(`sed -i 's/^status: approved$/status: draft/' ${P}`)])), false, 'back to draft');
    // A command that only reads the plan, whatever it opens with, spends nothing; a write shape after a read verb does.
    assert.equal(run(a([bash(`date '+%Y-%m-%d %H:%M'; f=${P}; head -8 "$f"`)])), true, 'a compound read of the plan');
    assert.equal(run(a([bash(`cat > ${P} <<'EOF'\nstatus: draft\nEOF`)])), false, 'cat writing the plan');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rules-budget approvalProblem: an approved: time more than 10 minutes off the user\'s answer is told; the right time passes', () => {
  const { approvalProblem } = require('../core/hooks/rules-budget.cjs');
  const plansDir = path.join(os.homedir(), '.claude', 'plans', 'w');
  const P = path.join(plansDir, '261218-skew.html');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skew-'));
  try {
    const t = path.join(dir, 't.jsonl');
    fs.writeFileSync(t, [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `Cổng duyệt ${P}` }] } }),
      JSON.stringify({ type: 'user', timestamp: '2026-12-16T08:25:10Z', message: { content: 'chạy' } }),
    ].join('\n') + '\n');
    const plan = (time) => `---\nstatus: approved\napproved: "chạy" 2026-12-16 ${time} UTC+7\n---\n`;
    assert.match(approvalProblem(P, '', plan('08:25'), t, null) || '', /420 min/, "UTC written as UTC+7");
    assert.match(approvalProblem(P, '', plan('08:25'), t, null) || '', /15:25 UTC\+7/);
    assert.equal(approvalProblem(P, '', plan('15:25'), t, null), null);
    assert.equal(approvalProblem(P, '', plan('15:31'), t, null), null, 'within 10 minutes');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('HTML plan: rules-budget notes what it lacks; approvedPlans and session-end find it by its session', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-html-'));
  const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'view', 'staged.html'), 'utf8');
    const plan = path.join(home, '.claude', 'plans', '-x', '261218-t.html');
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    const t = path.join(home, 't.jsonl');
    fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { content: 'viết plan' } }) + '\n');
    const S = sid('html');
    const write = (content) => hook('rules-budget.cjs', { hook_event_name: 'PreToolUse', session_id: S, transcript_path: t,
      tool_name: 'Write', tool_input: { file_path: plan, content: content.replace('session: s-5', `session: ${S}`) } }, home);
    assert.strictEqual(context(write(html)), '', 'a complete HTML plan passes');
    assert.match(context(write(html.replace('<h3>Không làm:</h3>', '<h3>Bỏ:</h3>'))), /lacks Không làm:/);
    fs.writeFileSync(plan, html.replace('status: draft', 'status: approved').replace('session: s-5', `session: ${S}`));
    // os.homedir() reads HOME on macOS and Linux, USERPROFILE on Windows.
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    delete require.cache[require.resolve('../core/hooks/lib/approved-plan.cjs')];
    const { approvedPlans } = require('../core/hooks/lib/approved-plan.cjs');
    const got = approvedPlans(S, '/x');
    assert.strictEqual(got.length, 1);
    assert.match(got[0], /^## 1\. Làm gì$/m, 'read as text, not markup');
    const { sessionPlans } = require('../core/hooks/session-end.cjs');
    assert.deepStrictEqual(sessionPlans(S, path.join(home, '.claude', 'plans')).map((p) => [path.basename(p.file), p.status]), [['261218-t.html', 'approved']]);
  } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    delete require.cache[require.resolve('../core/hooks/lib/approved-plan.cjs')];
    fs.rmSync(home, { recursive: true, force: true });
  }
});
