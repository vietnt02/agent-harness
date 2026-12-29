#!/usr/bin/env node
/**
 * Mục đích: Subagent (Agent|Task) agent gọi với `run_in_background: false` được đổi sang chạy nền, để lượt không đứng chờ và tin của user tới được agent. Đổi input chứ không chặn, nên agent không mất một lượt gọi lại.
 * Giả định: Claude Code áp `updatedInput` của hook PreToolUse cho tool Agent (thử trên 2.1.358). `web-fetch` thay cho tool đọc web, chạy foreground theo thiết kế, nên bỏ qua. Lời gọi từ trong một subagent (`agent_id`) và phiên không có người (`claude -p`, SDK: `CLAUDE_CODE_ENTRYPOINT` là `sdk-…`) cũng bỏ qua: không ai nhắn vào đó, và chờ kết quả ở đó là đúng. Lệnh shell do `CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS` lo.
 * Gỡ khi: Claude Code có cài đặt tự chuyển subagent sang nền như với lệnh shell, hay Orca tự nhường lượt khi tin của user tới.
 */
'use strict';

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { tool_name: tool, tool_input: input, agent_id: insideSubagent } = JSON.parse(raw);
    if (insideSubagent || /^sdk/.test(process.env.CLAUDE_CODE_ENTRYPOINT || '')) return;
    if (!['Agent', 'Task'].includes(tool) || input?.run_in_background !== false || input.subagent_type === 'web-fetch') return;
    // No permissionDecision: the permission mode and the other hooks still judge the call.
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { ...input, run_in_background: true },
        additionalContext:
          'subagent-background: this subagent now runs in the background, so the user can still reach you. ' +
          'Its report arrives as a notification: go on with other work, or end the turn if there is none.',
      },
    }));
  } catch (_) { /* fail open */ }
});
