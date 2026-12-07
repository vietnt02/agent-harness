#!/usr/bin/env node
/**
 * agent-background-guard.cjs - PreToolUse(Agent|Task): a subagent always runs in the background.
 * A call with `run_in_background: false` blocks the session until the agent ends, and a message
 * the user sends meanwhile is lost. Omitted or true passes. `web-fetch` stands in for a fetch tool
 * and runs in the foreground by design, so it passes.
 * Said once (lib/block-once.cjs): a subagent other than `ntv-scout` or a tool stand-in (`web-fetch`,
 * `claude-code-guide`, `statusline-setup`) when none of the user's last prompts asks for Claude and the
 * work is not the harness (lib/user-intent.cjs `claudeUnasked`). Fails open.
 */
let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { tool_input: input, transcript_path: transcript, cwd, session_id: sessionId } = JSON.parse(raw);
    if (input?.run_in_background === false && input?.subagent_type !== 'web-fetch') {
      process.stderr.write(
        'agent-background-guard: a subagent always runs in the background. Drop `run_in_background: false` ' +
          'and wait for its notification.\n'
      );
      process.exit(2);
    }
    const EXEMPT = new Set(['ntv-scout', 'web-fetch', 'claude-code-guide', 'statusline-setup']);
    if (transcript && !EXEMPT.has(input?.subagent_type)) {
      const why = require('./lib/user-intent.cjs').claudeUnasked(transcript, cwd, [input?.prompt, input?.description].join('\n'));
      const { firstTime, again } = require('./lib/block-once.cjs');
      if (why && firstTime(sessionId, 'agent-claude-unasked', JSON.stringify(input))) {
        process.stderr.write(`agent-background-guard: ${why}${again(sessionId)}\n`);
        process.exit(2);
      }
    }
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
