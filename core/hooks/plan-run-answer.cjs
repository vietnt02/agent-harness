#!/usr/bin/env node
'use strict';
/**
 * Mục đích: User bật công tắc Chạy trên trang plan thì câu hỏi "Chạy plan <file>?" của agent nhận luôn lựa chọn đó, user không phải quay lại chat.
 * Trên Agy cầu nối không điền được câu trả lời: câu hỏi vẫn hiện ra cho user.
 * Giả định: `plan-server.cjs` chỉ ghi dấu Chạy khi máy gửi nằm trong `--allow` và user đang xem đúng bản plan; Claude Code cho hook PreToolUse trả lời AskUserQuestion bằng `updatedInput.answers`.
 * Gỡ khi: Orca hay Claude Code có trang duyệt plan của riêng nó, hoặc bỏ `plan-server.cjs`.
 */
const path = require('path');
const { sessionPlans } = require('./lib/approved-plan.cjs');
const { userSpokeSince } = require('./lib/user-intent.cjs');
const { takeRun, takeWithdrawn } = require('../scripts/plan-server.cjs');

const ASKS = /^Chạy plan ([^\s/\\]+\.html)\?$/;
const RUN = 'Chạy';

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { tool_name: tool, tool_input: input = {}, session_id: session, cwd, transcript_path: transcript } = JSON.parse(raw || '{}');
    const [q, ...more] = input.questions || [];
    const name = tool === 'AskUserQuestion' && q && !more.length && (String(q.question).normalize('NFC').match(ASKS) || [])[1];
    if (!name || !(q.options || []).some((o) => o.label === RUN)) process.exit(0);
    const plan = sessionPlans(session, cwd, transcript, 'draft').find((p) => path.basename(p.file) === name);
    // Anything the user typed in chat after the click may take it back: they answer the question themselves.
    if (!plan) process.exit(0);
    if (!takeRun(plan.file, (run) => !transcript || !userSpokeSince(transcript, run.at))) {
      // The user is on the page, not in the chat: a question here would wait for nobody.
      if (takeWithdrawn(plan.file)) {
        process.stderr.write('plan-run-answer: lời duyệt trên trang không còn tính (user nhắn thêm, plan đổi, hay quá một giờ). Trang đã báo user bấm Chạy lại; chạy lại `wait` và làm theo tin mới, không hỏi trong chat.\n');
        process.exit(2);
      }
      process.exit(0);
    }
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        permissionDecisionReason: 'User bật công tắc Chạy trên trang plan',
        updatedInput: { ...input, answers: { [q.question]: RUN } },
      },
    }));
  } catch { /* no recorded click: the question goes to the user as usual */ }
  process.exit(0);
});
