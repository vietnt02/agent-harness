// Approved plans for this session: ~/.claude/plans/<cwd-slug>/*.md or *.html (lib/plan-file.cjs) whose front matter says
// `status: approved` and names this session id (ntv-autopilot stages/plan.md § Approve). The slug
// comes from the transcript's folder (~/.claude/projects/<launch-dir slug>/), which stays put when
// the shell cwd moves, and from the cwd the hook got.
// `approvedPlans(...)` returns the full text of each approved plan; `approvedPlan(...)` returns boolean;
// `sessionPlans(..., status)` returns this session's plans in any status, with their file and mtime.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isPlanName, planText } = require('./plan-file.cjs');

function approvedPlans(sessionId, cwd, transcript) {
  return sessionPlans(sessionId, cwd, transcript, 'approved').map((p) => p.text);
}

// This session's plans whose front matter says `status: <status>`: [{ file, text, mtimeMs }].
function sessionPlans(sessionId, cwd, transcript, status) {
  if (!sessionId) return [];
  const STATUS = new RegExp(`^status: ${status}\\r?$`, 'm');
  const dirs = new Set([cwd, process.cwd()].filter(Boolean).map((p) => p.replace(/[^A-Za-z0-9]/g, '-')));
  if (transcript) dirs.add(path.basename(path.dirname(transcript)));
  const out = [];
  for (const d of dirs) {
    const dir = path.join(os.homedir(), '.claude', 'plans', d);
    let files = [];
    // Missing or unreadable plans dir (ENOENT/EACCES from fs.readdirSync): try the next slug.
    try { files = fs.readdirSync(dir).filter(isPlanName); } catch { continue; }
    for (const f of files) {
      const file = path.join(dir, f);
      let text;
      let mtimeMs = 0;
      // Plan file removed or unreadable mid-scan (ENOENT/EACCES from fs.readFileSync): skip it.
      try { text = planText(fs.readFileSync(file, 'utf8'), file); mtimeMs = fs.statSync(file).mtimeMs; } catch { continue; }
      const head = text.slice(0, 600);
      if (STATUS.test(head) && head.includes(sessionId)) out.push({ file, text, mtimeMs });
    }
  }
  return out;
}

function approvedPlan(sessionId, cwd, transcript) {
  return approvedPlans(sessionId, cwd, transcript).length > 0;
}

module.exports = { approvedPlan, approvedPlans, sessionPlans };
