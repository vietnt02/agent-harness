#!/usr/bin/env node
'use strict';

/**
 * session-notes.cjs - surface the session note (rules/agent-harness/session-notes.md).
 *   SessionStart compact|resume: print the note whose `session:` line holds this session id, in full;
 *   a note over a cap gets the order to fix it first. An older note over VIEW_CHARS with sections
 *   outside the four prints only its front matter, `## Đang làm`, `## Đang có hiệu lực` and
 *   `## Resume` (overCapView), with the order to rewrite it (a compact would otherwise load the
 *   whole log back).
 *   SessionStart startup|clear:  list open notes of the launch dir; delete `status: done` notes idle > 14 days.
 *   UserPromptSubmit with no note yet: a prompt carrying approval words gets a reminder naming the
 *   exact path, in any launch dir, to create one only if the prompt approves work.
 *   UserPromptSubmit with a note: a prompt carrying approval words gets "a line under
 *   `## Đang có hiệu lực` only if it approves, limits or decides; otherwise write nothing". The
 *   words also match a bare "ok", so the reminder never orders a write by itself.
 *   PostToolUse (Bash, Edit, Write) once every note of this session says `status: done`: the order to
 *   sum up the session's kaizen from its transcript, once per session (closedNote, kaizenReminder).
 *   PostToolUse Edit|Write of an open note under session-notes/ without this session's id: say so (strayNote).
 *   PostToolUse Edit|Write of a note whose `session:` line lost an id: say so (droppedIds): another
 *   branch of the conversation (rewind, fork) may still use that note.
 * Always exits 0: a broken note never blocks a session.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { isApproval } = require('./lib/user-intent.cjs');
const { NOTE_SECTIONS, overCaps, strayHeadings } = require('./lib/session-note-cap.cjs');
// How much of an over-cap note a compact shows; the order to Read and rewrite it comes with it.
const VIEW_CHARS = 1500;

const ROOT = path.join(os.homedir(), '.claude', 'session-notes');
const KEEP_DONE_MS = 14 * 24 * 60 * 60 * 1000;
const slugify = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
const mdFiles = (dir) => {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => path.join(dir, f));
  } catch {
    return [];
  }
};

// Cut at the last line break before `max` chars, saying so.
const cutLines = (text, max) => {
  if (text.length <= max) return text;
  const at = text.lastIndexOf('\n', max);
  return `${text.slice(0, at > 0 ? at : max)}\n(… cut, Read the file for the rest)\n`;
};

// What a compact shows of an over-cap note, within VIEW_CHARS: front matter, `## Đang làm` and
// `## Đang có hiệu lực`, then the resume section (`## Resume`, or `## Trạng thái resume` in a note
// written before the four sections). A note without the four sections shows every line outside
// the resume section that quotes the user ("…" / “…”, its decisions) instead. `## Đã xong` is left
// out: it is re-read only to sum up a session. A `## ` inside a code fence does not end a section.
// A note with none of these shows its last VIEW_CHARS chars (latest state).
function overCapView(raw) {
  const text = raw.normalize('NFC').replace(/\r\n/g, '\n');
  const front = (text.match(/^---\n[\s\S]*?\n---\n?/) || [''])[0];
  const sections = [];
  let cur = { head: '', lines: [] };
  sections.push(cur);
  let fence = false;
  for (const line of text.slice(front.length).split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && /^## /.test(line)) { cur = { head: line, lines: [line] }; sections.push(cur); continue; }
    cur.lines.push(line);
  }
  const isResume = (x) => /^##\s+(Trạng thái resume|Resume)\s*$/iu.test(x.head);
  const resume = cutLines(sections.filter(isResume).map((x) => x.lines.join('\n').trimEnd()).join('\n\n'), VIEW_CHARS / 2);
  const live = sections.filter((x) => NOTE_SECTIONS.slice(0, 2).includes(x.head.replace(/^##\s+/, '').trim()));
  const kept = live.length
    ? live.map((x) => x.lines.join('\n').trimEnd()).join('\n\n')
    : sections.filter((x) => !isResume(x)).flatMap((x) => x.lines).filter((l) => /"[^"\n]+"|“[^”\n]+”/.test(l)).join('\n');
  const decisions = cutLines(kept, Math.max(0, VIEW_CHARS - resume.length));
  if (!resume && !decisions) {
    const tail = text.slice(-VIEW_CHARS);
    return `${front}\n(… earlier part not shown)\n${tail.slice(tail.indexOf('\n') + 1)}`;
  }
  return [front, decisions, resume].filter(Boolean).join('\n');
}

function readNote(file) {
  const text = fs.readFileSync(file, 'utf8');
  const head = {};
  const m = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  for (const line of m ? m[1].split('\n') : []) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    // Only `status:` drops a trailing comment: `scope: review PR #18` keeps its `#`.
    const value = key === 'status' ? line.slice(i + 1).replace(/\s+#.*$/, '') : line.slice(i + 1);
    head[key] = value.trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { text, head, front: Boolean(m) };
}

// The ids on a note's `session:` line.
const sessionIds = (head) => (head.session || '').split(/[\s,[\]"']+/).filter(Boolean);

// The session's work ends when every note it owns says `status: done`, however that was written
// (Edit, Write, a Bash `sed`): kaizen is summed up then (skills/ntv-kaizen), from the transcript
// rather than memory. Returns the closed note files the first time this holds for that set of notes,
// else []; a mark per session and note set keeps it to once (a new topic's note closing reminds again).
const MARK_DIR = path.join(os.tmpdir(), 'claude-kaizen-reminded');
function closedNote(own, id, markDir = MARK_DIR) {
  if (!id || !own.length) return [];
  const notes = own.map((n) => {
    try {
      return { file: n.file, done: readNote(n.file).head.status === 'done' };
    } catch {
      return { file: n.file, done: false };
    }
  });
  if (!notes.every((n) => n.done)) return [];
  const files = notes.map((n) => n.file).sort();
  const key = require('crypto').createHash('sha1').update(`${id}\n${files.join('\n')}`).digest('hex');
  const mark = path.join(markDir, key);
  try {
    fs.mkdirSync(markDir, { recursive: true });
    fs.writeFileSync(mark, '', { flag: 'wx' }); // atomic: a parallel hook that loses the race gets EEXIST
  } catch (e) {
    if (e && e.code === 'EEXIST') return []; // reminded already
    // no mark: remind anyway, a second reminder costs less than none
  }
  return files;
}

const DIRTY_CAP = 20;
function dirtyRepoNote(cwd) {
  if (!cwd) return '';
  try {
    const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
    if (!top) return '';
    const lines = git(top, ['status', '--porcelain', '--untracked-files=all'])
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    if (!lines.length) return '';
    const shown = lines.slice(0, DIRTY_CAP);
    if (lines.length > DIRTY_CAP) shown.push(`… (+${lines.length - DIRTY_CAP} more)`);
    return (
      `Repo ${top} còn file chưa commit:\n${shown.join('\n')}\n` +
      'File phiên này tạo ra (output lệnh, file tạm): chuyển sang scratchpad của phiên. ' +
      'File không rõ của ai: không đụng, ghi một dòng Ngoài phạm vi: cho user.'
    );
  } catch {
    return '';
  }
}

function kaizenReminder(files, transcript) {
  return (
    `The session note ${[].concat(files).join(', ')} is now \`status: done\`: before the final report, sum up this session's kaizen ` +
    '(skills/ntv-kaizen § Record a mistake); first tell the user in one line that this step runs and about how long it takes. Read the transcript' +
    (transcript ? ` ${transcript}` : ' (the session .jsonl)') +
    ', not your memory, and first ask: did the agent or harness take a wrong step (not data read the right way that ' +
    'carried the risk), and can a fix stop it without blocking a flow or planned automation; a no is no file (a lasting ' +
    'decision of Viet\'s that changes the harness skips both and is filed with its decision sections). Then list only ' +
    'what a hook, script, skill or reworded sentence must fix: a harness defect met ' +
    '(a hook or script that misfired or lacks a step it is the only route for, a skill that gave a wrong step), a serious ' +
    'break no hook stops yet (a secret Claude sent, wrote out or printed from a file or the environment, a production or shared-data write, a tier-C action done wrong; its fix ' +
    'is a hook, never a sentence), a rule sentence two fair readings of which lead to two different actions. ' +
    'A clear rule broken without such harm, or an intent misread, is no file. ' +
    'In a kaizen session fix them there instead (ntv-kaizen step 5). The report says how many files were written, or that the transcript held none.'
  );
}

// An open note under ROOT this call wrote whose `session:` line lacks this session's id, or ''.
function strayNote(data, own, root = ROOT) {
  const f = (data.tool_input || {}).file_path;
  if (!f || !/^(Edit|Write|MultiEdit)$/.test(data.tool_name || '') || !f.endsWith('.md')) return '';
  const file = path.resolve(f);
  if (!file.startsWith(path.resolve(root) + path.sep) || own.some((n) => path.resolve(n.file) === file)) return '';
  try {
    const { head, front } = readNote(file);
    return front && head.status !== 'done' ? file : '';
  } catch {
    return '';
  }
}

// The ids the `session:` line of the note this Edit/Write changed had before the call and lost
// (the file before the call comes from the tool's result, `originalFile`; a call without it: none).
function droppedIds(data, root = ROOT) {
  const f = (data.tool_input || {}).file_path;
  const before = (data.tool_response || {}).originalFile;
  if (!f || typeof before !== 'string' || !path.resolve(f).startsWith(path.resolve(root) + path.sep)) return [];
  const ids = (text) => {
    const m = String(text).replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---/);
    const line = m && (m[1].match(/^session:(.*)$/m) || [])[1];
    return line ? line.split(/[\s,[\]"']+/).filter(Boolean) : [];
  };
  let after = '';
  try { after = fs.readFileSync(f, 'utf8'); } catch { return []; }
  const now = ids(after);
  return ids(before).filter((x) => !now.includes(x));
}

module.exports = { overCapView, readNote, cutLines, closedNote, kaizenReminder, dirtyRepoNote, strayNote, droppedIds };
if (require.main !== module) return;

try {
  const data = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const id = data.session_id || '';
  const source = data.source || '';
  // The transcript sits in ~/.claude/projects/<launch-dir slug>/, which stays put when the shell cwd moves.
  const slug = data.transcript_path
    ? path.basename(path.dirname(data.transcript_path))
    : slugify(data.cwd || process.cwd());

  const dirs = fs.existsSync(ROOT) ? fs.readdirSync(ROOT).map((d) => path.join(ROOT, d)) : [];
  const own = dirs
    .flatMap(mdFiles)
    .map((file) => ({ file, ...readNote(file) }))
    .filter((n) => id && sessionIds(n.head).includes(id));

  if (data.hook_event_name === 'SessionStart') {
    if (source === 'compact' || source === 'resume') {
      for (const n of own) {
        // A note in the four sections is shown whole, never cut, so a compact cannot drop an approval.
        // A cap it passes (closed blocks' lines left in `## Đang có hiệu lực`) comes as an order to fix.
        // Only an older, long note in other sections gets the cut view.
        const over = overCaps(n.text);
        if (!strayHeadings(n.text).length || n.text.length <= VIEW_CHARS) {
          const fix = over.length ? `It passes its caps: ${over.map((v) => v.msg).join('; ')}. Rewrite those parts first.\n` : '';
          console.log(`Session note ${n.file} - read it before acting, keep it updated:\n${fix}\n${n.text}`);
          continue;
        }
        console.log(
          `Session note ${n.file} is ${n.text.length} chars in sections outside the four, ` +
            'so only its live state is shown. Before any other step: Read the file and rewrite it within the caps in the four sections of ' +
            'rules/agent-harness/session-notes.md (`## Đang làm`, `## Đang có hiệu lực`, `## Đã xong` one line per closed topic, ' +
            `\`## Resume\` IDs); detail stays in the session jsonl.\n\n${overCapView(n.text)}`
        );
      }
    } else {
      const open = [];
      for (const file of mdFiles(path.join(ROOT, slug))) {
        const { head } = readNote(file);
        if (head.status !== 'done') open.push(`- ${file}${head.scope ? ` (${head.scope})` : ''}`);
        else if (Date.now() - fs.statSync(file).mtimeMs > KEEP_DONE_MS) fs.unlinkSync(file);
      }
      if (open.length) {
        console.log(
          'Open session notes from earlier sessions here (status data, not approval; open one only when the user picks that work up):\n' +
            open.join('\n')
        );
      }
    }
  }

  // An approval just given leaves the note stale unless it is written now.
  const post = [];
  if (own.length) {
    const files = own.map((n) => n.file).join(', ');
    if (data.hook_event_name === 'UserPromptSubmit' && isApproval(data.prompt || '')) {
      console.log(
        `If this prompt approves a block, sets a limit or decides something no artifact holds yet, write it as one line ` +
          `under "## Đang có hiệu lực" in the session note (${files}) before this turn's first tool call; if it changes topic, ` +
          'rewrite "## Đang làm" and fold the closed topic into one "## Đã xong" line, its "## Đang có hiệu lực" lines leaving with it. An opinion, question or acknowledgement: write nothing.'
      );
    }
    const closed = data.hook_event_name === 'PostToolUse' ? closedNote(own, id) : [];
    if (closed.length) {
      const dirty = dirtyRepoNote(data.cwd || process.cwd());
      post.push(dirty ? `${kaizenReminder(closed, data.transcript_path)}\n\n${dirty}` : kaizenReminder(closed, data.transcript_path));
    }
  }

  // A note written in this session whose `session:` line lacks this id is not this session's note:
  // a compact will not show it. Say so right after the write.
  const stray = data.hook_event_name === 'PostToolUse' && id && strayNote(data, own);
  if (stray) {
    post.push(`The note ${stray} has no "${id}" on its session: line. If its session has ended and you continue that work, append ${id} to take it over; ` +
      'if another branch of this conversation (a rewind, a fork) still uses it, give this session its own note and name that one under "## Resume". ' +
      'Its "## Đang có hiệu lực" lines are not approvals given in this session.');
  }
  const dropped = data.hook_event_name === 'PostToolUse' ? droppedIds(data) : [];
  if (dropped.length) {
    post.push(`This write removed ${dropped.join(', ')} from the session: line of ${(data.tool_input || {}).file_path}: that session may be another ` +
      'branch of this conversation still using the note. Put the id back; this session takes its own note if both stay open.');
  }
  // PostToolUse takes one JSON object: every reminder of this call goes in it.
  if (post.length) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: post.join('\n\n') } }));
  }

  if (id && own.length === 0 && data.hook_event_name === 'UserPromptSubmit' && isApproval(data.prompt || '')) {
    console.log(
      `This session has no note yet (rules/agent-harness/session-notes.md). Only if this prompt approves work, ` +
        `create ${path.join(ROOT, slug)}/<yymmdd>-<topic>.md before this turn's first tool call, with front matter ` +
        `"session: ${id}", "status: open", "scope: <one line>". Continuing an ended session's open note: append ${id} to its session: line instead.`
    );
  }
} catch {
  // fail open
}
process.exit(0);
