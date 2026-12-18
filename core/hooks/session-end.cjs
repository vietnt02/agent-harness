#!/usr/bin/env node
'use strict';

/**
 * session-end.cjs - Stop: the end of a session's work, for Claude Code and for Agy (through its bridge).
 * The session's work ends when it has a plan (~/.claude/plans/<slug>/*.md or *.html whose front matter names the
 * session id) and every such plan says `status: done` (ntv-autopilot stages/report.md), however that was
 * written. The turn is then sent back once for that set of plans: sum up the session's kaizen from its
 * transcript (skills/ntv-kaizen), and the repos those plans touched that still hold uncommitted files.
 * A mark per session and plan set (~/.claude/state/kaizen-reminded, kept across reboots) keeps it to once (a new plan closing later reminds again);
 * `stop_hook_active` (a turn already sent back) passes. A session with no plan is never reminded.
 * The transcript named is the agent's own: Agy's bridge passes it as `source_transcript_path`.
 * SessionStart compact|resume: the session's plans still open are named, to read again before acting: they
 * hold what was approved and decided, which a compaction summary may lose (the session notes they replace
 * were printed here).
 * Fails open on any error.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { planDirsText } = require('./lib/artifact-lint.cjs');
const { isPlanName, planText } = require('./lib/plan-file.cjs');

const PLANS_DIR = path.join(os.homedir(), '.claude', 'plans');
// Beside the plans, not in the temp dir: a session resumes across a reboot, which empties $TMPDIR on macOS.
const MARK_DIR = path.join(os.homedir(), '.claude', 'state', 'kaizen-reminded');
const DIRTY_CAP = 20;

const frontOf = (text) => (String(text).replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/) || ['', ''])[1];
// A value without a trailing comment or quotes: `status: "done" # wrapped up` reads done.
const field = (front, name) => ((front.match(new RegExp(`^${name}:\\s*(.*)$`, 'm')) || [])[1] || '')
  .replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');

// The plans whose front matter `session:` line holds `id`, each with its status and text.
function sessionPlans(id, root = PLANS_DIR) {
  const out = [];
  if (!id) return out;
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(root, d.name)).filter(isPlanName); } catch { continue; }
    for (const f of files) {
      const file = path.join(root, d.name, f);
      let text = '';
      try { text = planText(fs.readFileSync(file, 'utf8'), file); } catch { continue; }
      const front = frontOf(text);
      if (!field(front, 'session').split(/[\s,[\]"']+/).includes(id)) continue;
      out.push({ file, status: field(front, 'status'), text });
    }
  }
  return out;
}

// The first time every plan of the session is done: the plan files, else []. Atomic mark per plan set.
function closedPlans(id, root = PLANS_DIR, markDir = MARK_DIR) {
  if (!id) return [];
  const plans = sessionPlans(id, root);
  if (!plans.length || !plans.every((p) => p.status === 'done')) return [];
  const files = plans.map((p) => p.file).sort();
  const key = crypto.createHash('sha1').update(`${id}\n${files.join('\n')}`).digest('hex');
  try {
    fs.mkdirSync(markDir, { recursive: true });
    fs.writeFileSync(path.join(markDir, key), '', { flag: 'wx' });
  } catch (e) {
    if (e && e.code === 'EEXIST') return [];
  }
  return plans;
}

// The directories a plan names: its `cwd:` and every absolute path in `## Files and repos` (in the
// three-part layout, its `Thư mục:` lines).
function planDirs(text) {
  const dirs = [field(frontOf(text), 'cwd').replace(/^~(?=[\\/])/, os.homedir())];
  const section = planDirsText(String(text).replace(/\r\n/g, '\n'));
  for (const m of section.matchAll(/`([^`]+)`/g)) {
    const p = m[1].replace(/^~(?=[\\/])/, os.homedir());
    if (/^(?:[A-Za-z]:[\\/]|\/)/.test(p)) dirs.push(p);
  }
  return dirs.filter(Boolean);
}

function dirtyRepos(dirs) {
  const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  const tops = new Set();
  for (let d of dirs) {
    try {
      while (d && !fs.existsSync(d)) d = path.dirname(d) === d ? '' : path.dirname(d);
      if (!d) continue;
      if (!fs.statSync(d).isDirectory()) d = path.dirname(d);
      const top = git(d, ['rev-parse', '--show-toplevel']).trim();
      if (top) tops.add(top);
    } catch { /* not a repo */ }
  }
  const out = [];
  for (const top of tops) {
    try {
      const lines = git(top, ['status', '--porcelain', '--untracked-files=all']).split(/\r?\n/).filter((l) => l.trim());
      if (!lines.length) continue;
      const shown = lines.slice(0, DIRTY_CAP);
      if (lines.length > DIRTY_CAP) shown.push(`… (+${lines.length - DIRTY_CAP} more)`);
      out.push(`Repo ${top} còn file chưa commit:\n${shown.join('\n')}`);
    } catch { /* unreadable */ }
  }
  return out;
}

function reminder(plans, transcript, dirty) {
  return (
    `Every plan of this session is now \`status: done\` (${plans.map((p) => path.basename(p.file)).join(', ')}): sum up this ` +
    'session\'s kaizen (skills/ntv-kaizen § Record a mistake); first tell the user in one line that this step runs and about ' +
    'how long it takes. Read the transcript' + (transcript ? ` ${transcript}` : ' (the session .jsonl)') +
    ', not your memory, and first ask: did the agent or harness take a wrong step (not data read the right way that ' +
    'carried the risk), and can a fix stop it without blocking a flow or planned automation; a no is no file (a lasting ' +
    'decision of Viet\'s that changes the harness skips both and is filed with its decision sections). Then list only ' +
    'what a hook, script, skill or reworded sentence must fix: a harness defect met, a serious break no hook stops yet ' +
    '(its fix is a hook, never a sentence), a rule sentence two fair readings of which lead to two different actions. ' +
    'A clear rule broken without such harm, or an intent misread, is no file. A session that dispatched workers also ' +
    'writes its worker evaluation file. A kaizen session writes no kaizen file, worker evaluation included: what the ' +
    'list above would file is fixed in the session (ntv-kaizen step 5), and its worker counts went into ntv-autopilot ' +
    'adapters/models/<model>.md in its PR before merge. The report says ' +
    'how many files were written, or that the transcript held none.' +
    (dirty.length ? `\n\n${dirty.join('\n\n')}\nFile phiên này tạo ra (output lệnh, file tạm): chuyển sang scratchpad của phiên. ` +
      'File không rõ của ai: không đụng, ghi một dòng Ngoài phạm vi: cho user.' : '')
  );
}

// True when the transcript, after the last write that set one of `planBases` done, wrote a
// `Desktop/kaizen-*` file or loaded the ntv-kaizen skill (Skill, or Read of its SKILL.md on Agy): the turn
// already summed up. Unreadable: false.
function summedUp(transcript, planBases) {
  let text;
  try { text = fs.readFileSync(transcript, 'utf8'); } catch { return false; }
  let closed = false;
  let summed = false;
  for (const line of text.split('\n')) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec?.type !== 'assistant' || !Array.isArray(rec.message?.content)) continue;
    for (const b of rec.message.content) {
      if (b?.type !== 'tool_use') continue;
      const input = JSON.stringify(b.input || {});
      if (planBases.some((p) => input.includes(p)) && /status:\s*done/.test(input)) { closed = true; summed = false; continue; }
      const loads = (b.name === 'Skill' && /ntv-kaizen/.test(String(b.input?.skill || ''))) ||
        (b.name === 'Read' && /ntv-kaizen[\\/]+SKILL\.md/.test(String(b.input?.file_path || '')));
      if (closed && (loads || /Desktop[\\/]+kaizen-/.test(input))) summed = true;
    }
  }
  return closed && summed;
}

module.exports = { sessionPlans, closedPlans, planDirs, dirtyRepos, reminder, summedUp };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw || '{}');
    if (input.hook_event_name === 'SessionStart') {
      const open = sessionPlans(input.session_id || '').filter((p) => p.status !== 'done');
      if (open.length) {
        process.stdout.write(`This session's open plan(s): ${open.map((p) => p.file).join(', ')}. Read each again before ` +
          'acting: it holds what the user approved and decided (ntv-autopilot stages/plan.md).\n');
      }
      process.exit(0);
    }
    if (input.hook_event_name !== 'Stop' || input.stop_hook_active) process.exit(0);
    const plans = closedPlans(input.session_id);
    if (!plans.length) process.exit(0);
    const dirty = dirtyRepos([input.cwd, ...plans.flatMap((p) => planDirs(p.text))]);
    // Claude-shaped records: on Agy the bridge's translation (transcript_path), not its own source file.
    if (summedUp(input.transcript_path || input.source_transcript_path, plans.map((p) => path.basename(p.file)))) {
      if (!dirty.length) process.exit(0);
      process.stderr.write(`session-end: ${dirty.join('\n\n')}\nFile phiên này tạo ra (output lệnh, file tạm): chuyển sang scratchpad của phiên. ` +
        'File không rõ của ai: không đụng, ghi một dòng Ngoài phạm vi: cho user.\n');
      process.exit(2);
    }
    process.stderr.write(`session-end: ${reminder(plans, input.source_transcript_path || input.transcript_path, dirty)}\n`);
    process.exit(2);
  } catch { /* fail open */ }
  process.exit(0);
});
