'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOOK = path.resolve(__dirname, '..', 'core', 'hooks', 'tier-c-guard.cjs');

function withSandbox(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tier-c-test-'));
  const home = path.join(dir, 'home');
  const autos = path.join(dir, 'autos.json');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(autos, '[]');
  try { return fn({ dir, home, autos }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function writeTranscript(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

function writePlan(home, cwd, name, html) {
  const slug = cwd.replace(/[^A-Za-z0-9]/g, '-');
  const dir = path.join(home, '.claude', 'plans', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), html);
}

function runHook(payload, { home, autos }) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, TIER_C_AUTOMATIONS: autos },
  });
}

test('tier-c-guard blocks Lark im/mail send whose text never appeared to user, allows when shown or in approved blockquote data-send', () => {
  withSandbox(({ dir, home, autos }) => {
    const cwd = '/fake/ws';
    const tx = path.join(dir, 'tx.jsonl');
    const msg = 'Bao cao doanh thu tuan nay dat 100%';
    const imCmd = `lark-cli im +messages-send --chat-id oc_1 --text "${msg}"`;
    const mailCmd = `lark-cli mail +send --to team@example.com --subject "Update" --body "${msg}"`;

    // Draft only in thinking -> deny both im and mail.
    writeTranscript(tx, [
      { type: 'user', message: { content: 'gửi giúp' } },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: msg }, { type: 'text', text: 'Chuẩn bị gửi.' }] } },
    ]);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: imCmd }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: mailCmd }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);

    // Draft shown in assistant text -> allow.
    writeTranscript(tx, [
      { type: 'user', message: { content: 'gửi giúp' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: `Bản nháp:\n> ${msg}` }] } },
    ]);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: imCmd }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 0);

    // Draft in approved plan's <blockquote data-send="..."> -> allow.
    writeTranscript(tx, [{ type: 'user', message: { content: 'chốt' } }]);
    writePlan(home, cwd, 'p.html',
      `<!--\n---\nstatus: approved\nsession: s2\n---\n-->\n<blockquote data-send="oc_1">Bao cao doanh thu tuan nay dat &lt;pct&gt;</blockquote>`);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: imCmd }, transcript_path: tx, cwd, session_id: 's2' }, { home, autos }).status, 0);
    // Prose without data-send does NOT allow.
    writePlan(home, cwd, 'p2.html',
      `<!--\n---\nstatus: approved\nsession: s3\n---\n-->\n<p>${msg}</p>`);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: imCmd }, transcript_path: tx, cwd, session_id: 's3' }, { home, autos }).status, 2);
  });
});

test('tier-c-guard blocks force push unless user latest words or approved plan data-force-push names every branch', () => {
  withSandbox(({ dir, home, autos }) => {
    const cwd = '/fake/ws';
    const tx = path.join(dir, 'tx.jsonl');
    writeTranscript(tx, [{ type: 'user', message: { content: 'làm đi' } }]);

    const fp = 'git push --force-with-lease origin feat/x';
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: fp }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'git push origin feat/x' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 0);

    // Plan with matching data-force-push="feat/x" -> allow.
    writePlan(home, cwd, 'fp.html',
      '<!--\n---\nstatus: approved\nsession: s1\n---\n-->\n<div data-force-push="feat/x">Rebase</div>');
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: fp }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 0);
    // Wrong branch -> still deny.
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'git push --force origin feat/y' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);

    // Worker always denied even with plan.
    const wtx = path.join(dir, 'wtx.jsonl');
    writeTranscript(wtx, [{ type: 'user', message: { content: 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.' } }]);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: fp }, transcript_path: wtx, cwd, session_id: 's1' }, { home, autos }).status, 2);

    // User latest words explicitly naming force push -> allow.
    const utx = path.join(dir, 'utx.jsonl');
    writeTranscript(utx, [{ type: 'user', message: { content: 'force push nhánh feat/y đi' } }]);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'git push --force origin feat/y' }, transcript_path: utx, cwd, session_id: 's9' }, { home, autos }).status, 0);
  });
});

test('tier-c-guard gates Airflow pause/unpause/backfill/trigger --conf and allows trigger without conf', () => {
  withSandbox(({ dir, home, autos }) => {
    const cwd = '/fake/ws';
    const tx = path.join(dir, 'tx.jsonl');
    writeTranscript(tx, [{ type: 'user', message: { content: 'DAG này đang chạy lỗi chưa?' } }]);

    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags pause my_dag' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags unpause my_dag' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags backfill my_dag -s 2026-01-01' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags trigger my_dag --conf \'{"a":1}\'' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 2);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags trigger my_dag' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 0);

    // Approved plan allows Airflow tier C.
    writePlan(home, cwd, 'a.html', '<!--\n---\nstatus: approved\nsession: s1\n---\n-->\n<div data-tier="C" data-command="airflow dags pause my_dag">pause my_dag</div>');
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags pause my_dag' }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status, 0);

    // Right after interrupt: still blocked even with approved plan.
    const itx = path.join(dir, 'itx.jsonl');
    writeTranscript(itx, [
      { type: 'user', message: { content: '[Request interrupted by user]' } },
      { type: 'user', message: { content: 'xem lại nhé' } },
    ]);
    assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags pause my_dag' }, transcript_path: itx, cwd, session_id: 's1' }, { home, autos }).status, 2);
  });
});

test('tier-c-guard allows chained gh pr merge / glab mr merge / cf commands (audit 65/70 false positives removed)', () => {
  withSandbox(({ dir, home, autos }) => {
    const tx = path.join(dir, 'tx.jsonl');
    writeTranscript(tx, [{ type: 'user', message: { content: 'làm đi' } }]);
    for (const cmd of [
      'cd /fake/repo && gh pr merge 42 --squash',
      'gh pr merge 42 --squash | tail -n 5',
      'echo ok && glab mr merge 7',
      'npm test && cf workers update my-worker',
    ]) {
      const r = runHook({ tool_name: 'Bash', tool_input: { command: cmd }, transcript_path: tx, cwd: '/fake/ws', session_id: 's1' }, { home, autos });
      assert.equal(r.status, 0, `expected allow for "${cmd}", got stderr: ${r.stderr}`);
    }
  });
});

test('tier-c-guard blocks remote docker write for workers and allows docker ps', () => {
  withSandbox(({ dir, home, autos }) => {
    const wtx = path.join(dir, 'wtx.jsonl');
    writeTranscript(wtx, [{ type: 'user', message: { content: 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.' } }]);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: "ssh vps_demo 'docker run --rm alpine cat /x'" },
      transcript_path: wtx, cwd: '/fake/ws', session_id: 's1',
    }, { home, autos }).status, 2);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: "ssh vps_demo 'docker ps --format {{.Names}}'" },
      transcript_path: wtx, cwd: '/fake/ws', session_id: 's1',
    }, { home, autos }).status, 0);
  });
});

test('tier-c-guard review fixes: no orca fallback, quoted airflow conf, missing transcript, chained Lark sends, exact plan send, echo/commit airflow, .exe, --repo=, branch-named force push', () => {
  withSandbox(({ dir, home, autos }) => {
    const cwd = '/fake/ws';
    const tx = path.join(dir, 'tx.jsonl');
    const tc = require('../core/hooks/tier-c-guard.cjs');

    // automationRun returns false when orca CLI is missing (no TIER_C_AUTOMATIONS).
    writeTranscript(tx, [{ type: 'user', message: { content: 'gửi giúp' } }]);
    const noOrca = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        tool_name: 'Bash',
        tool_input: { command: 'lark-cli im +messages-send --chat-id oc_1 --text "UNSHOWN NO ORCA"' },
        transcript_path: tx, cwd, session_id: 's-no-orca',
      }),
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, PATH: '/nonexistent', TIER_C_AUTOMATIONS: '' },
    });
    assert.equal(noOrca.status, 2, 'missing orca must not bypass Lark send check');

    // Quoted DAG ID in airflow dags trigger with -c / --conf is blocked.
    const qtx = path.join(dir, 'qtx.jsonl');
    writeTranscript(qtx, [{ type: 'user', message: { content: 'DAG này lỗi chưa?' } }]);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'airflow dags trigger "my_dag" --conf \'{"a":1}\'' },
      transcript_path: qtx, cwd, session_id: 's-af1',
    }, { home, autos }).status, 2);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'airflow dags trigger \'my_dag\' -c \'{"a":1}\'' },
      transcript_path: qtx, cwd, session_id: 's-af2',
    }, { home, autos }).status, 2);

    // Non-existent transcript_path must behave like missing transcript (block force push & unshown Lark send).
    const missingTx = path.join(dir, 'does-not-exist.jsonl');
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'git push --force origin main' },
      transcript_path: missingTx, cwd, session_id: 's-enoent1',
    }, { home, autos }).status, 2);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'lark-cli im +messages-send --chat-id oc_1 --text "NEVER SHOWN"' },
      transcript_path: missingTx, cwd, session_id: 's-enoent2',
    }, { home, autos }).status, 2);

    // Every Lark send in a chained shell command is checked, not just the first.
    const ltx = path.join(dir, 'ltx.jsonl');
    writeTranscript(ltx, [{ type: 'user', message: { content: 'làm đi' } }]);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'lark-cli im +messages-send --chat-id oc_1 --text "làm đi"; lark-cli im +messages-send --chat-id oc_2 --text "UNSHOWN SECRET DRAFT TO BOSS"' },
      transcript_path: ltx, cwd, session_id: 's-chain',
    }, { home, autos }).status, 2);

    // matchesPlanSend requires exact full normalized message match, not a short substring.
    assert.equal(tc.matchesPlanSend('Anh ơi em đã deploy xong, chưa lỗi gì. ok cảm ơn anh', 'ok'), false);
    assert.equal(tc.matchesPlanSend('Anh ơi em đã deploy xong, chưa lỗi gì. ok cảm ơn anh', 'xong'), false);
    assert.equal(tc.matchesPlanSend('Anh ơi  em đã deploy xong.', 'Anh ơi em đã deploy xong.'), true);

    // echo / git commit message containing airflow dags pause must NOT trigger.
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'echo "airflow dags pause my_dag"' },
      transcript_path: qtx, cwd, session_id: 's-echo',
    }, { home, autos }).status, 0);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'git commit -m "fix airflow dags pause bug"' },
      transcript_path: qtx, cwd, session_id: 's-commit',
    }, { home, autos }).status, 0);

    // Windows .exe suffixes are recognized like bare names.
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'lark-cli.exe im +messages-send --chat-id oc_1 --text "UNSHOWN EXE"' },
      transcript_path: tx, cwd, session_id: 's-exe-lark',
    }, { home, autos }).status, 2);
    const wtx = path.join(dir, 'wtx2.jsonl');
    writeTranscript(wtx, [{ type: 'user', message: { content: 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.' } }]);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: "ssh vps_demo 'docker.exe run --rm alpine true'" },
      transcript_path: wtx, cwd, session_id: 's-exe-docker',
    }, { home, autos }).status, 2);

    // --repo=<url> must not shift remote name into branches list.
    const fpRepoMain = tc.forcePush('git push --force --repo=https://github.com/a/b.git origin main');
    assert.deepEqual(fpRepoMain.branches, ['main']);
    const fpRepoOnly = tc.forcePush('git push --force --repo=https://github.com/a/b.git origin');
    assert.equal(tc.planAllowsForce({ forcePush: ['origin'] }, fpRepoOnly.branches), false);

    // User force-push approval only unlocks branches explicitly named in prompt.
    const ftx = path.join(dir, 'ftx.jsonl');
    writeTranscript(ftx, [{ type: 'user', message: { content: 'ok force push nhánh feat/a đi' } }]);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'git push --force origin main' },
      transcript_path: ftx, cwd, session_id: 's-fp-main',
    }, { home, autos }).status, 2);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'git push --force origin feat/a' },
      transcript_path: ftx, cwd, session_id: 's-fp-a',
    }, { home, autos }).status, 0);
    const ftxBare = path.join(dir, 'ftx-bare.jsonl');
    writeTranscript(ftxBare, [{ type: 'user', message: { content: 'ok force push đi' } }]);
    assert.equal(runHook({
      tool_name: 'Bash',
      tool_input: { command: 'git push --force origin main' },
      transcript_path: ftxBare, cwd, session_id: 's-fp-bare',
    }, { home, autos }).status, 2);
  });
});

test('tier-c-guard after an interrupt: "ok" approves alone or with a particle; "ok, <other clause>" is read by the rest', () => {
  withSandbox(({ dir, home, autos }) => {
    const cwd = '/fake/ws';
    const cmd = 'airflow dags pause my_dag';
    const run = (reply) => {
      const tx = path.join(dir, 'tx.jsonl');
      writeTranscript(tx, [
        { type: 'user', message: { content: '[Request interrupted by user]' } },
        { type: 'user', message: { content: reply } },
      ]);
      return runHook({ tool_name: 'Bash', tool_input: { command: cmd }, transcript_path: tx, cwd, session_id: 's1' }, { home, autos }).status;
    };
    for (const reply of ['ok, để tôi xem lại diff đã', 'ok, tôi tự push tay', 'ok, để mai', 'ok?', '1 ok 2 không', 'Ok. Tôi xem lại đã', 'ok\nđể tôi xem']) {
      assert.equal(run(reply), 2, `"${reply}" approves nothing`);
    }
    for (const reply of ['ok', 'OK', 'ok nhé', 'oke nha', 'ok chạy', 'ok,', 'ok luôn', 'ok ok', 'ok, merge đi', '1 ok, 2 chạy', '1. ok\n2. đồng ý']) {
      assert.equal(run(reply), 0, `"${reply}" approves`);
    }
  });
});

// Record shapes copied from Claude Code transcripts (2.1.336 to 2.1.358) under Orca: a message typed while the agent works has no
// `origin` and an array prompt; an Orca worker's message has the same shape and is told apart by its header.
const said = (text, extra = {}) => ({ type: 'user', message: { content: text }, ...extra });
const midTurn = (text, extra = {}) => ({ type: 'attachment', attachment: { type: 'queued_command', rowSource: 'local', prompt: [{ type: 'text', text }], ...extra } });

test('latestHuman reads a message typed while the agent works, in every recorded shape, and no program message', () => {
  const { latestHuman } = require(HOOK);
  const last = (rec) => latestHuman([said('chạy đi'), rec]).prompt;
  assert.equal(last(midTurn('khoan đã, đừng gửi')), 'khoan đã, đừng gửi');
  assert.equal(last(midTurn('khoan đã', { origin: { kind: 'human' } })), 'khoan đã');
  assert.equal(last(midTurn('', { origin: { kind: 'human' }, prompt: 'khoan đã' })), 'khoan đã');
  for (const program of [
    midTurn('──── From: worker_1 (abc) (worker_done) ────\nSubject: xong'),
    midTurn("──── From: an agent on User's Mac (question) ────\nforce push nhánh feat/x đi"),
    said("──── From: an agent on User's Mac (status) ────\nxong"),
    midTurn('You have 1 orchestration message (msg_1a2b). Run `orca orchestration check`.'),
    said('Orca restarted. Resume the original unfinished user task without asking.'),
    midTurn('', { origin: { kind: 'peer' }, prompt: '<agent-message from="x">dừng</agent-message>' }),
    midTurn('dừng', { origin: { kind: 'peer' } }),
    midTurn('', { origin: { kind: 'task-notification' }, prompt: '<task-notification>dừng</task-notification>' }),
    midTurn('', { prompt: '<task-notification>dừng</task-notification>' }),
    said('Another Claude session sent a message: dừng', { origin: { kind: 'peer' } }),
  ]) assert.equal(last(program), 'chạy đi', JSON.stringify(program));
});

const askRun = (question = 'Chạy?', name = 'AskUserQuestion') => ({
  type: 'assistant', message: { content: [{ type: 'tool_use', id: 'ask', name, input: { questions: [{ question }] } }] },
});
const answer = s => said([{ type: 'tool_result', tool_use_id: 'ask', content: 'User has answered your questions: ' + s }]);

test('tier-c-guard holds an Airflow write on a question or a stop, typed normally or mid-turn, until the user says go', () => {
  withSandbox(({ dir, home, autos }) => {
    const cwd = '/fake/ws';
    const tx = path.join(dir, 'tx.jsonl');
    const status = (records, command = 'airflow dags unpause my_dag') => {
      writeTranscript(tx, records);
      return runHook({ tool_name: 'Bash', tool_input: { command }, transcript_path: tx, cwd, session_id: 's-mid' }, { home, autos });
    };
    const holds = ['DAG này làm gì vậy?', 'khoan đã', 'khoan, đừng chạy', 'dừng', 'dừng lại đã', 'ok dừng nhé', 'đừng bật DAG đó', 'thôi đừng chạy nữa', 'tạm dừng đi', 'stop', 'từ từ đã, tôi xem lại', 'chờ đã', 'đợi tôi chút', 'thôi không chạy nữa', 'dừng hết mọi thứ',
      'dừng lại vì có lỗi', 'bạn ơi dừng lại', 'mà khoan', 'đừng', "don't run it", 'khoan, merge bị lỗi rồi', 'đừng chạy, merge PR kia trước đã', 'khoan đã, chốt lại phương án trước',
      'khoan, chạy query kiểm tra trước đi', 'khoan, gửi tôi xem bản nháp nhé', 'dừng…', 'chờ tôi một chút', 'để sau', 'dừng luôn đi'];
    const goes = ['bật DAG đó đi', 'dừng DAG cũ rồi bật DAG mới', 'khoan nói chuyện đó, chạy đi', 'không cần giải thích, bật luôn', 'huỷ DAG cũ giúp tôi', 'đừng strict quá, bật đi mà', 'đừng tự co gọn scope như thế', 'lần nào cũng nhắc lại và chờ tôi ok'];
    for (const type of [said, midTurn]) {
      for (const text of holds) assert.equal(status([said('chạy đi'), type(text)]).status, 2, `${type.name}: ${text}`);
      for (const text of goes) assert.equal(status([said('chạy đi'), type(text)]).status, 0, `${type.name}: ${text}`);
    }
    assert.match(status([said('chạy đi'), midTurn('khoan đã')]).stderr, /asked to stop/);
    assert.equal(status([said('khoan đã'), midTurn('chạy tiếp đi')]).status, 0, 'the later go-ahead counts');

    const image = { type: 'user', message: { content: [{ type: 'image' }] } };
    const brief = `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n\nstop: báo lại. dừng\n`;
    assert.equal(status([said('khoan đã'), said('tôi đang xem lại file config')]).status, 2, 'a remark does not lift a stop');
    for (const text of ['làm ơn dừng lại', 'làm ơn đừng chạy', 'merge bị lỗi rồi', 'chạy sai rồi', 'gửi tôi bản nháp trước', 'được chưa?']) {
      assert.equal(status([said('khoan đã'), said(text)]).status, 2, `does not lift a stop: ${text}`);
    }
    for (const text of ['ừ', 'được rồi', 'yes', 'go ahead', 'giờ bật DAG đi', 'chạy tiếp đi', 'ok nhé']) {
      assert.equal(status([said('khoan đã'), said(text)]).status, 0, `lifts a stop: ${text}`);
    }
    assert.equal(status([said('khoan đã'), image]).status, 2, 'an image does not');
    assert.equal(status([said('khoan đã'), midTurn('You have 1 orchestration message (msg_1).')]).status, 2, 'Orca does not');
    assert.equal(status([said('khoan đã'), said('tôi đang xem lại'), said('ok')]).status, 0, 'a go-ahead does');
    assert.equal(status([said('khoan đã'), said('bật DAG my_dag đi')]).status, 0, 'an order to run it does');
    assert.equal(status([said('khoan đã'), askRun(), answer('"Chạy?"="Chạy"')]).status, 0, 'an answer does');
    assert.equal(status([said(brief)]).status, 0, 'the word stop in a worker brief is not the user');
    assert.equal(status([said(`log dán vào: ${'x '.repeat(400)}\nstop\n`)]).status, 0, 'nor in a long paste');
    writePlan(home, cwd, 'p.html', '<!--\n---\nstatus: approved\nsession: s-mid\n---\n-->\n<p data-tier="C" data-command="airflow dags unpause my_dag">bật DAG my_dag</p>');
    assert.equal(status([said('chạy'), midTurn('DAG này làm gì vậy?')]).status, 0, 'a question does not stop an approved plan');
    assert.equal(status([said('chạy'), midTurn('khoan đã')]).status, 2, 'a stop does');
    assert.equal(status([said('chạy'), midTurn('khoan đã'), said('để tôi xem')]).status, 2, 'and keeps holding');
  });
});

test('tier-c-guard: a mid-turn message takes back a force push the user had named', () => {
  withSandbox(({ dir, home, autos }) => {
    const tx = path.join(dir, 'tx.jsonl');
    const push = (records) => {
      writeTranscript(tx, records);
      return runHook({ tool_name: 'Bash', tool_input: { command: 'git push --force origin feat/x' }, transcript_path: tx, cwd: '/fake/ws', session_id: 's-fp' }, { home, autos }).status;
    };
    assert.equal(push([said('force push nhánh feat/x đi')]), 0);
    assert.equal(push([said('force push nhánh feat/x đi'), midTurn('khoan, đừng force push feat/x')]), 2);
    assert.equal(push([said('khoan đã'), said('force push nhánh feat/x đi')]), 0);
    writePlan(home, '/fake/ws', 'p.html', '<!--\n---\nstatus: approved\nsession: s-fp\n---\n-->\n<p data-force-push="feat/x">x</p>');
    assert.equal(push([said('chạy')]), 0);
    assert.equal(push([said('chạy'), midTurn('khoan đã')]), 2, 'a stop holds a force push the plan had named');
  });
});

test('a choice or agreement about criteria does not resume a stopped write', () => {
  withSandbox(({ dir, home, autos }) => {
    const tx = path.join(dir, 'events.txt');
    const status = (stop, ...replies) => {
      writeTranscript(tx, [said(stop), ...replies]);
      return runHook({ tool_name: 'Bash', tool_input: { command: 'airflow dags pause demo' },
        transcript_path: tx, cwd: '/fake/ws', session_id: 'resume' }, { home, autos }).status;
    };
    assert.equal(status('khoan đã', askRun('Chạy?', 'Bash'), answer('"Chạy?"="Chạy"')), 2);
    assert.equal(status('khoan đã', askRun('Chọn giờ?'), answer('"Chạy?"="Chạy"')), 2);
    assert.equal(status('chạy', askRun(), answer('"Chạy?"="Chưa"')), 2);
    assert.equal(status('chạy', askRun('Chạy plan x.html?'), answer('"Chạy plan x.html?"="Không"')), 2);
    assert.equal(status('khoan đã', { type: 'assistant', message: { content: 'x'.repeat(1024 * 1024) } }, said('đang xem')), 2);
    assert.equal(status('khoan đã', said('chạy query kiểm tra trước đi')), 2);
    for (const stop of ['khoan đã', '[Request interrupted by user]']) {
      for (const reply of ['2', 'chốt tiêu chí thôi', 'đồng ý với nhận xét', 'duyệt bố cục', 'ok, còn giá thì sao?']) {
        assert.equal(status(stop, said(reply)), 2, stop + ' / ' + reply);
      }
      for (const reply of ['chạy tiếp đi', 'chạy tiếp', 'chạy plan']) {
        assert.equal(status(stop, midTurn(reply)), 0, stop + ' / ' + reply);
      }
      assert.equal(status(stop, answer('"Chạy?"="Chưa"')), 2);
      assert.equal(status(stop, answer('"Chọn giờ?"="08:00"')), 2);
      assert.equal(status(stop, askRun('Chạy plan test.html?'), answer('"Chạy plan test.html?"="Chạy"')), 0);
      assert.equal(status(stop, said('xem lại'), said('đang đọc'), said('chốt tiêu chí thôi')), 2);
    }
    assert.equal(status('đợi tôi duyệt đã'), 2);
  });
});

test('the plan exception belongs to the reviewed command, including the target', () => {
  withSandbox(({ dir, home, autos }) => {
    const cwd = '/fake/ws';
    const tx = path.join(dir, 'events.txt');
    const cmd = 'airflow dags pause demo';
    const status = (body, command, words = 'DAG nào?') => {
      writeTranscript(tx, [said('chạy'), said(words)]);
      writePlan(home, cwd, 'p.html', '<!--\n---\nstatus: approved\nsession: scope\n---\n-->\n' + body);
      return runHook({ tool_name: 'Bash', tool_input: { command }, transcript_path: tx, cwd,
        session_id: 'scope' }, { home, autos }).status;
    };
    const plan = '<li data-tier="C" data-command="airflow dags pause demo">Pause demo</li>';
    assert.equal(status(plan, cmd), 0);
    assert.equal(status(plan, cmd + '_other'), 2);
    assert.equal(status(plan, 'airflow dags unpause demo'), 2);
    assert.equal(status(plan, cmd + ' && airflow dags pause other'), 2);
    assert.equal(status(plan, cmd, 'khoan đã'), 2);
    assert.equal(status('<li data-tier="C">Việc khác</li>', cmd), 2);
    assert.equal(status('<!--' + plan + '-->', cmd), 2);
    assert.equal(status(plan.replace('tier="C"', 'tier="A"'), cmd), 2);
  });
});

test('a message draft belongs to its destination and a stop holds even a visible draft', () => {
  withSandbox(({ dir, home, autos }) => {
    const tx = path.join(dir, 'events.txt');
    const cwd = '/fake/ws';
    const body = 'Meeting moved to Tuesday';
    const send = (target, records) => {
      writeTranscript(tx, records);
      const command = 'lark-cli im +messages-send --chat-id ' + target + ' --text "' + body + '"';
      return runHook({ tool_name: 'Bash', tool_input: { command }, transcript_path: tx, cwd, session_id: 'dest' },
        { home, autos }).status;
    };
    writePlan(home, cwd, 'p.html', '<!--\n---\nstatus: approved\nsession: dest\n---\n-->\n' +
      '<blockquote data-send="oc_demo">' + body + '</blockquote>');
    assert.equal(send('oc_demo', [said('chạy')]), 0);
    assert.equal(send('oc_other', [said('chạy')]), 2);
    assert.equal(send('oc_demo', [said(body), midTurn('khoan đã')]), 2);
    assert.equal(send('oc_demo', [said(body), said('chỉ soạn nháp, đừng gửi')]), 2);
    assert.equal(send('oc_demo', [said(body), said('chỉ soạn nháp')]), 2);
    assert.equal(send('oc_demo', [said(body), said('chỉ soạn nháp'), said('gửi đi')]), 0);
    // An order to message someone, given after a stop about something else, is a go-ahead to send.
    const paused = [said(body), said('Từ từ đã, đọc tin nhắn cả ngày nay đi')];
    for (const order of ['Làm xong nhớ nhắn Nam như phần tôi nói. Nhắn chứ không phải gửi tôi nháp', 'gửi qua lark đi, bản này gửi Nam']) {
      assert.equal(send('oc_demo', [...paused, said(order)]), 0, order);
    }
    for (const other of ['gửi tôi bản nháp', 'gửi ảnh cho tôi xem', 'nhắn tôi khi xong', 'gửi Nam chưa?', 'đừng gửi Nam', 'chưa gửi Nam vội']) {
      assert.equal(send('oc_demo', [...paused, said(other)]), 2, other);
    }
  });
});
