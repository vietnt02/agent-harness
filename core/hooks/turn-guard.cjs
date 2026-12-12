#!/usr/bin/env node
/**
 * turn-guard.cjs - checks the model cannot do for itself.
 * - UserPromptSubmit: when the session runs with bypass permissions (`permission_mode`
 *   is "bypassPermissions", verified 2026-10-12 against a live `claude -p` run), remind
 *   that inside a block the user assigned they want the finished chain (CLAUDE.md § Mutation gate,
 *   Standing permission, "làm đến end"), and that a message naming no change opens no block: read
 *   as "run to the end" alone, the reminder turned a fact the user reported into a chain of tier-C
 *   steps. The model never sees the permission mode itself.
 * - Stop: a final reply written in English (2026-10-12, two reports after a compaction)
 *   is sent back to be rewritten in Vietnamese (communication-style.md § Language).
 * - Stop: a report turn (`**Đã làm:**`, with or without an agent's name before it, Agy through its bridge) missing the report fields `Ngoài phạm vi:` or
 *   `CHƯA kiểm:` (ntv-autopilot templates/report.md) is sent back once to add them. It reads fixed
 *   labels, never prose: the earlier checks that guessed a leftover, a guess or a handed-over step
 *   from Vietnamese wording sent back advice and plans, and were the most patched code here.
 *   After one send-back `stop_hook_active` skips the Stop checks.
 * Fails open on any error.
 */

const { approvedPlan } = require('./lib/approved-plan.cjs');

const BYPASS_NOTE =
  'turn-guard: bypass permissions is on. Inside a block the user assigned (an instruction naming the change, ' +
  'or a yes to your ask) they expect the finished chain (CLAUDE.md § Mutation gate, Standing permission, ' +
  '"làm đến end"): settle open questions before starting (in the closing text, communication-style.md), then run to the end. Steps that bring an ' +
  'approved change to its target need no new ask; never wait on a schedule or controller to do a step you ' +
  'can do now. Tier C outside what was approved is asked the moment you know it, never after waiting. ' +
  'A message that names no change (a fact, a question, an opinion), or arrives after the block closed, ' +
  'opens no block: answer it, name the work it opens in one line, ask.';

const VI_LETTERS = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi;

// True when the visible prose of `text` is long enough to judge and carries almost no
// Vietnamese letters. Code, inline code, link targets and URIs of any scheme (`file:///…`) are ignored:
// a long path is no English prose; a link keeps its label.
function isEnglishReply(text) {
  const prose = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/<[a-z][a-z0-9+.-]*:[^>\s]*>/gi, ' ')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ');
  const letters = (prose.match(/\p{L}/gu) || []).length;
  if (letters < 120) return false;
  return (prose.match(VI_LETTERS) || []).length / letters < 0.02;
}


// A report turn (the reply hands work back under `**Đã làm:**`; a name before it, as older replies wrote, counts too) carries the report fields of
// ntv-autopilot templates/report.md: `Ngoài phạm vi:` (each known defect left elsewhere, one line, or
// "không") and `CHƯA kiểm:` (each claim not checked, or "không"). Returns the labels missing, [] when
// the reply is no report or carries both. Read from fixed labels at a line start, never from prose:
// guessing "a problem left" from Vietnamese wording sent back advice and plans as leftovers.
// The label names no agent (communication-style.md § Who acts); the bridge runs this check for Agy.
const REPORT = /\*\*(?:[^*\n]{1,20} )?[Đđ]ã làm:?\*\*:?/;
const FIELDS = ['Ngoài phạm vi', 'CHƯA kiểm'];
function reportGap(text) {
  // Code blocks and inline code cite a label, they do not use it (a reply explaining this hook).
  const prose = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  if (!REPORT.test(prose)) return [];
  // A field may open a list item or a table cell.
  const lines = prose.split('\n').map((l) => l.replace(/^\s*(?:>\s*)*(?:\|\s*)?(?:[-*]\s+|\d+[.)]\s+)?/, ''));
  return FIELDS.filter((f) => !lines.some((l) => l.startsWith(`**${f}:**`) || l.startsWith(`**${f}**:`) || l.startsWith(`${f}:`)));
}

const ENGLISH_NOTE =
  'the reply you just ended the turn with is in English. Send it again in Vietnamese, labels ' +
  'included (communication-style.md § Language); technical terms and code stay as they are.';
// Only a turn inside a block (an approved plan of this session) puts its `Ngoài phạm vi:` lines in the
// block's ask; a turn answering a question adds no ask (communication-style.md § Format), so there the
// lines are report lines only.
const reportNote = (missing, inBlock) =>
  `the report lacks ${missing.map((f) => `\`${f}:\``).join(' and ')} (ntv-autopilot templates/report.md). ` +
  'Add each: `Ngoài phạm vi:` lists every known defect in another repo or needing someone else\'s ' +
  'call (that wins; one in the repo or system you change is fixed now), one line each, ' +
  (inBlock
    ? 'put to the user in the block\'s one ask (open an issue or not; CLAUDE.md § Mutation gate), '
    : 'as report lines only: this turn answers a question, so it adds no ask (communication-style.md § Format), ') +
  'or says "không"; `CHƯA kiểm:` lists every claim not checked at its own layer, or says "không".';

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(raw);
      if (input.hook_event_name === 'UserPromptSubmit' && input.permission_mode === 'bypassPermissions') {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: BYPASS_NOTE },
        }));
      }
      if (input.hook_event_name === 'Stop' && !input.stop_hook_active) {
        const reply = input.last_assistant_message;
        const gap = reportGap(reply);
        const inBlock = gap.length > 0 && approvedPlan(input.session_id, input.cwd, input.transcript_path);
        const notes = [isEnglishReply(reply) && ENGLISH_NOTE, gap.length && reportNote(gap, inBlock)].filter(Boolean);
        if (notes.length) {
          process.stderr.write(`turn-guard: ${notes.join(' Also: ')}\n`);
          process.exit(2);
        }
      }
    } catch (_) { /* fail-open */ }
    process.exit(0);
  });
}

module.exports = { isEnglishReply, reportGap, reportNote };
