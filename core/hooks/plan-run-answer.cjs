#!/usr/bin/env node
'use strict';
/**
 * Mục đích: User bật công tắc Chạy trên trang plan thì câu hỏi "Chạy plan <file>?" của agent nhận luôn lựa chọn đó, user không phải quay lại chat.
 * Giả định: `plan-server.cjs` chỉ ghi dấu Chạy khi máy gửi nằm trong `--allow` và user đang xem đúng bản plan; Claude Code cho hook PreToolUse trả lời AskUserQuestion bằng `updatedInput.answers`.
 * Gỡ khi: Orca hay Claude Code có trang duyệt plan của riêng nó, hoặc bỏ `plan-server.cjs`.
 */
const path = require('path');
const { sessionPlans } = require('./lib/approved-plan.cjs');
const { takeRun } = require('../scripts/plan-server.cjs');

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
    if (!plan || !takeRun(plan.file)) process.exit(0);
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
