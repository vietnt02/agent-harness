'use strict';
// Approved plans for this session: ~/.claude/plans/<cwd-slug>/*.html (lib/plan-file.cjs) whose front matter
// says `status: approved` and names this session id.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isPlanName, readPlan } = require('./plan-file.cjs');

function matchesSession(planSession, sessionId) {
  if (!planSession || !sessionId) return false;
  return planSession === sessionId || planSession.split(/[\s,]+/).includes(sessionId);
}

// This session's plans whose front matter says `status: <status>`: [{ file, plan, mtimeMs }].
function sessionPlans(sessionId, cwd, transcript, status) {
  if (!sessionId) return [];
  const dirs = new Set([cwd, process.cwd()].filter(Boolean).map((p) => p.replace(/[^A-Za-z0-9]/g, '-')));
  if (transcript) dirs.add(path.basename(path.dirname(transcript)));
  const out = [];
  for (const d of dirs) {
    const dir = path.join(os.homedir(), '.claude', 'plans', d);
    let files = [];
    try { files = fs.readdirSync(dir).filter(isPlanName); } catch { continue; }
    for (const f of files) {
      const file = path.join(dir, f);
      let plan;
      let mtimeMs = 0;
      try {
        plan = readPlan(fs.readFileSync(file, 'utf8'));
        mtimeMs = fs.statSync(file).mtimeMs;
      } catch { continue; }
      if (plan.front.status === status && matchesSession(plan.front.session, sessionId)) {
        out.push({ file, plan, mtimeMs });
      }
    }
  }
  return out;
}

function approvedPlans(sessionId, cwd, transcript) {
  return sessionPlans(sessionId, cwd, transcript, 'approved').map((p) => p.plan);
}

function approvedPlan(sessionId, cwd, transcript) {
  return approvedPlans(sessionId, cwd, transcript).length > 0;
}

module.exports = { approvedPlan, approvedPlans, sessionPlans, matchesSession };
