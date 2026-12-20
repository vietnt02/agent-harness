#!/usr/bin/env node
/**
 * Mục đích: Ở sự kiện Stop, nhắc agent chạy /ntv-kaizen đúng một lần cho phiên khi phiên có ít nhất một plan HTML và mọi plan của phiên đều `status: done`; im lặng (và coi như đã nhắc) khi kaizen đã chạy sau tin gần nhất của user.
 * Giả định: Plan nằm ở `~/.claude/plans/<slug>/*.html` với front matter `session:` và `status:` đọc qua `readPlan`; dấu đã nhắc lưu bền vững ở `~/.claude/state/kaizen-reminded/`.
 * Gỡ khi: Quy trình kaizen cuối phiên không còn cần nhắc tự động hoặc runtime tự quản lý sự kiện hoàn tất plan.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { isPlanName, readPlan } = require('./lib/plan-file.cjs');
const { matchesSession } = require('./lib/approved-plan.cjs');
const { promptText } = require('./lib/user-intent.cjs');

const plansDir = () => path.join(os.homedir(), '.claude', 'plans');
const markDir = () => path.join(os.homedir(), '.claude', 'state', 'kaizen-reminded');

function sessionPlans(id, root = plansDir()) {
  const out = [];
  if (!id) return out;
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(root, d.name)).filter(isPlanName); } catch { continue; }
    for (const f of files) {
      const file = path.join(root, d.name, f);
      let plan;
      try { plan = readPlan(fs.readFileSync(file, 'utf8')); } catch { continue; }
      if (!matchesSession(plan.front.session, id)) continue;
      out.push({ file, status: plan.front.status });
    }
  }
  return out;
}

function closedPlans(id, root = plansDir(), marks = markDir()) {
  if (!id) return [];
  const plans = sessionPlans(id, root);
  if (!plans.length || !plans.every((p) => p.status === 'done')) return [];
  const key = crypto.createHash('sha1').update(String(id)).digest('hex');
  try {
    fs.mkdirSync(marks, { recursive: true });
    fs.writeFileSync(path.join(marks, key), '', { flag: 'wx' });
  } catch (e) {
    if (e && e.code === 'EEXIST') return [];
  }
  return plans;
}

// True when ntv-kaizen ran after the user's latest message: the agent loaded the skill, or the user typed the
// command. A run before that message does not count (work may have followed it). Unreadable transcript: false.
function kaizenThisTurn(transcript) {
  let lines;
  try { lines = fs.readFileSync(transcript, 'utf8').split('\n'); } catch { return false; }
  let ran = false;
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || rec.isSidechain) continue;
    const content = rec.message?.content;
    const queued = rec.type === 'attachment' && rec.attachment;
    if (queued) {
      // A message typed while the agent was working: new words from the user, so later work is not summed up yet.
      if (queued.type === 'queued_command' && queued.origin?.kind === 'human') ran = false;
    } else if (rec.type === 'user' && !rec.isMeta) {
      const command = typeof content === 'string' && content.match(/^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>\/?([^<]+)<\/command-name>/);
      if (command) ran = command[1] === 'ntv-kaizen';
      else if (promptText(rec) !== null) ran = false;
    } else if (rec.type === 'assistant' && Array.isArray(content)) {
      if (content.some((b) => b?.type === 'tool_use' && b.name === 'Skill' && b.input?.skill === 'ntv-kaizen')) ran = true;
    }
  }
  return ran;
}

module.exports = { sessionPlans, closedPlans };
if (require.main !== module) return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw || '{}');
    if (input.hook_event_name !== 'Stop' || input.stop_hook_active) process.exit(0);
    const plans = closedPlans(input.session_id);
    if (!plans.length || kaizenThisTurn(input.transcript_path)) process.exit(0);
    const transcript = input.source_transcript_path || input.transcript_path;
    const names = plans.map((p) => path.basename(p.file)).join(', ');
    process.stderr.write(
      `session-end: mọi plan của phiên này đều \`status: done\` (${names}). ` +
      'Chạy /ntv-kaizen một lần để rà transcript' + (transcript ? ` ${transcript}` : '') +
      ' và ghi nhận điều gì thực sự cần sửa ở harness, rồi kết thúc lượt.\n'
    );
    process.exit(2);
  } catch { /* fail open */ }
  process.exit(0);
});
