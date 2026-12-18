#!/usr/bin/env node
/**
 * Mục đích: Chặn subagent (Agent|Task) hoặc worker Orca (`worker-start --agent claude`) dùng model Claude khi user không yêu cầu (lời user 06/12: chỉ ngoại lệ duy nhất là repo agent-harness).
 * Giả định: Mọi subagent không phải `ntv-scout` hay tool stand-in (`web-fetch`, `claude-code-guide`, `statusline-setup`) đều tốn quota Claude; lời user gần nhất trong transcript ghi rõ nếu user yêu cầu Claude.
 * Gỡ khi: Claude quota không còn cần bảo vệ hoặc user đổi quy định dùng model Claude.
 */
'use strict';

const EXEMPT_SUBAGENTS = new Set(['ntv-scout', 'web-fetch', 'claude-code-guide', 'statusline-setup']);

function claudeWorkerSpec(command) {
  const { commands, program, innerScript } = require('./lib/shell-words.cjs');
  for (const raw of commands(String(command || ''))) {
    const w = program(raw);
    const inner = innerScript(w);
    if (inner !== null) {
      const hit = claudeWorkerSpec(inner);
      if (hit !== null) return hit;
      continue;
    }
    const base = String(w[0] || '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
    if (base !== 'orca' || w[1] !== 'orchestration' || w[2] !== 'worker-start') continue;
    const args = w.slice(3);
    const agent = args.find((a, i) => a.startsWith('--agent=') || args[i - 1] === '--agent');
    const name = !agent ? '' : agent.startsWith('--agent=') ? agent.slice(8) : agent;
    if (name === 'claude') return args.join(' ');
  }
  return null;
}

module.exports = { claudeWorkerSpec, EXEMPT_SUBAGENTS };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { tool_name: tool, tool_input: input = {}, transcript_path: transcript, cwd, session_id: sessionId } = JSON.parse(raw || '{}');
    if (!transcript) process.exit(0);

    let callText = null;
    if (tool === 'Bash') {
      callText = claudeWorkerSpec(input.command);
    } else if (tool === 'Agent' || tool === 'Task') {
      if (!EXEMPT_SUBAGENTS.has(input.subagent_type)) {
        callText = [input.prompt, input.description].join('\n');
      }
    }
    if (callText === null) process.exit(0);

    const why = require('./lib/user-intent.cjs').claudeUnasked(transcript, cwd, callText);
    if (why) {
      const { firstTime, again } = require('./lib/block-once.cjs');
      if (firstTime(sessionId, 'agent-claude-unasked', JSON.stringify(input))) {
        process.stderr.write(`agent-background-guard: ${why}${again(sessionId)}\n`);
        process.exit(2);
      }
    }
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
