// Approved plans for this session: ~/.claude/plans/<cwd-slug>/*.md whose front matter says
// `status: approved` and names this session id (ntv-autopilot stages/plan.md § Approve). The slug
// comes from the transcript's folder (~/.claude/projects/<launch-dir slug>/), which stays put when
// the shell cwd moves, and from the cwd the hook got.
// `approvedPlans(...)` returns the full text of each approved plan; `approvedPlan(...)` returns boolean.
const fs = require('fs');
const os = require('os');
const path = require('path');

function approvedPlans(sessionId, cwd, transcript) {
  if (!sessionId) return [];
  const dirs = new Set([cwd, process.cwd()].filter(Boolean).map((p) => p.replace(/[^A-Za-z0-9]/g, '-')));
  if (transcript) dirs.add(path.basename(path.dirname(transcript)));
  const out = [];
  for (const d of dirs) {
    const dir = path.join(os.homedir(), '.claude', 'plans', d);
    let files = [];
    // Missing or unreadable plans dir (ENOENT/EACCES from fs.readdirSync): try the next slug.
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')); } catch { continue; }
    for (const f of files) {
      let text;
      // Plan file removed or unreadable mid-scan (ENOENT/EACCES from fs.readFileSync): skip it.
      try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      const head = text.slice(0, 600);
      if (/^status: approved\r?$/m.test(head) && head.includes(sessionId)) out.push(text);
    }
  }
  return out;
}

function approvedPlan(sessionId, cwd, transcript) {
  return approvedPlans(sessionId, cwd, transcript).length > 0;
}

module.exports = { approvedPlan, approvedPlans };
