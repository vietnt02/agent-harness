#!/usr/bin/env node
/**
 * tier-c-guard.cjs - PreToolUse(Bash), two checks:
 * 1. A tier-C Airflow step (`airflow dags pause/unpause/backfill`, `airflow dags trigger` with
 *    `--conf`/`-c`) is blocked when the user's latest words do not ask for it (CLAUDE.md § Scope: a
 *    question approves nothing; § Mutation gate: after an interrupt every tier-C step is asked
 *    again). A trigger on the schedule's own config is not tier C (§ Irreversible actions) and
 *    passes; a merge is judged by its deploy (§ Irreversible actions), not here.
 *    Blocks when the latest human message is a question, or when an interrupt came fewer than
 *    POST_INTERRUPT_PROMPTS prompts ago and the latest one carries no approval word. Orca's worker
 *    messages are not the user's words (lib/user-intent.cjs). Passes: an AskUserQuestion answer after
 *    that message, an approved plan of this session (~/.claude/plans/<slug>/*.html with
 *    `status: approved` and this session id), bypass permissions, subagents, a slash command.
 * 2. A production write (`cf … update|create|delete…`, `wrangler deploy`, `gh pr merge`, `glab mr
 *    merge`) after another step in the same call is always blocked: `a | tail && cf …` runs the
 *    write even when `a` failed (a pipe returns its last command's status), so it runs alone.
 *    `wrangler … --local` (or `--persist-to`) writes local state only, and `--dry-run` or `--help` writes
 *    nothing, nor does `cf schema <command>`, so none is a production write.
 * 3. A docker write on another host (`ssh <host> … docker run|pull|rm|rmi|stop|restart|kill|start|create`,
 *    `docker compose up|down|restart|stop|rm|pull|…`), in the ssh command, a heredoc or a script fed
 *    to it (lib/shell-words.cjs `scriptsRun`), changes that host: a subagent (it only reads) and an Orca
 *    worker (its manifest forbids production writes) are always blocked; the main session is gated
 *    like check 1. `docker run --rm` still pulls an image and mounts volumes; a file in a volume is
 *    read with `docker exec` or from the volume's path on the host.
 * 4. A Lark message send (`lark-cli … im +messages-send|+messages-reply|+messages-edit`) whose text
 *    (`--text`, `--markdown`, `--content`, as typed, from a heredoc on stdin (`-`), a `$(cat <<EOF)`,
 *    a variable this command set, or an `@file`) never appeared to the user is blocked, every time:
 *    the message reaches another person and cannot be taken back (CLAUDE.md § Irreversible actions: a
 *    tier-C ask carries its drafts). "Appeared" means inside a text block of the assistant or a prompt
 *    of the user in the transcript, or matching a passage of an approved plan of this session
 *    (lib/approved-plan.cjs, where each `<…>` placeholder matches any non-empty string), whitespace
 *    and markdown marks aside; thinking (narration included, which Orca folds) and a tool's input (an
 *    AskUserQuestion box) do not count. A run of an Orca automation (its first prompt is an
 *    automation's prompt: `orca automations list`, read only before a block) has no one to show a
 *    draft to and passes; so do a subagent and text this hook cannot resolve.
 * 5. A force push (`git push` with `-f`, `--force`, `--force-with-lease`, `--force-if-includes`, a
 *    short flag group holding `f`, or a `+` refspec), in the command or a script fed to it, rewrites
 *    history others may have pulled: tier C (CLAUDE.md § Irreversible actions). A subagent and an Orca
 *    worker are always blocked; the main session passes only when the user's latest words name the
 *    force push, or a line under `## Actions` of an approved plan of this session carries the label
 *    `force push: <branch>` for every branch it rewrites: a plan approved for other work, or one that only
 *    talks about force pushes, is no approval of it, nor is bypass permissions.
 * Fails open when the transcript cannot be read.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isApproval, isQuestion, promptText, dispatchedWorker } = require('./lib/user-intent.cjs');
const { approvedPlan, approvedPlans } = require('./lib/approved-plan.cjs');
const { planSteps } = require('./lib/artifact-lint.cjs');
const { commands, program, innerScript, assignments, scriptsRun } = require('./lib/shell-words.cjs');

const TAIL_BYTES = 1024 * 1024;
const POST_INTERRUPT_PROMPTS = 3;
const TIER_C = /\bairflow\s+dags\s+(pause|unpause|backfill)\b|\bairflow\s+dags\s+trigger\b[^;&|'"\n]*?\s(-c|--conf)(\s|=)/;
const ASK_ANSWER = /(Your questions have been answered|User has answered your questions?)/;
const INTERRUPT = /^\[Request interrupted by user/;
// Check 4: the text a Lark send carries, or null when this is no Lark send or its text cannot be read here.
const LARK_SEND = /^\+messages-(send|reply|edit)$/;
const BODY_FLAG = /^--(text|markdown|content)$/;
const firstHeredoc = (raw) => {
  const m = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|\)|$)/.exec(raw);
  return m ? m[3] : null;
};
// The words a message's JSON shows: the strings under `text`, `content` or `title` (a post, a card's
// markdown and plain_text), never layout values (`template`, `width`, `tag`).
const jsonStrings = (v, key = 'text') => (typeof v === 'string' ? (/^(text|content|title)$/.test(key) ? [v] : [])
  : Array.isArray(v) ? v.flatMap((x) => jsonStrings(x, key))
  : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => jsonStrings(x, k)) : []);
function resolveBody(value, flag, raw, vars, cwd) {
  let v = value;
  const ref = /^\$\{?(\w+)\}?$/.exec(v);
  if (ref) { if (!Object.hasOwn(vars, ref[1])) return null; v = vars[ref[1]]; }
  if (v === '-') v = firstHeredoc(raw);
  else if (/^\$\(\s*cat\s+<<-?/.test(v || '')) v = firstHeredoc(raw);
  else if (/^@/.test(v || '')) { try { v = fs.readFileSync(path.resolve(cwd || '.', v.slice(1)), 'utf8'); } catch { return null; } }
  if (v === null || v === undefined || /\$\(|`/.test(v)) return null;
  if (flag === 'content') { try { v = jsonStrings(JSON.parse(v)).join(' '); } catch { return null; } }
  return v;
}
function larkSendText(raw, cwd) {
  const vars = {};
  for (const words of commands(raw)) {
    const set = assignments(words);
    if (set) { for (const [k, x] of set) vars[k] = x; continue; }
    const w = program(words);
    if (path.basename(w[0] || '') !== 'lark-cli') continue;
    const at = w.indexOf('im');
    if (at < 0 || !LARK_SEND.test(w[at + 1] || '') || w.includes('--dry-run')) continue;
    for (let k = at + 2; k < w.length; k++) {
      const eq = /^--(text|markdown|content)=([\s\S]*)$/.exec(w[k]);
      if (eq) return resolveBody(eq[2], eq[1], raw, vars, cwd);
      if (BODY_FLAG.test(w[k]) && k + 1 < w.length) return resolveBody(w[k + 1], w[k].slice(2), raw, vars, cwd);
    }
    return null;
  }
  return null;
}
// Text as a reader compares it: markdown marks, quote markers and fences dropped, whitespace collapsed.
const plain = (t) => String(t).normalize('NFC').replace(/^```.*$/gm, ' ').replace(/^[ \t]*>[ \t]?/gm, '')
  .replace(/[*_`~#]/g, '').replace(/\s+/g, ' ').trim();
// Whether `text` appeared to the user: in an assistant text block or a user prompt of the records.
function shownToUser(records, text) {
  const want = plain(text);
  if (!want) return true;
  return records.some((r) => {
    const c = r?.message?.content;
    if (r?.type === 'assistant' && Array.isArray(c)) return c.some((b) => b?.type === 'text' && plain(b.text).includes(want));
    const p = promptText(r);
    return p !== null && plain(p).includes(want);
  });
}
const cleanLine = (l) => l.replace(/[*_`~#]/g, '').replace(/[ \t]+/g, ' ').trim();
const plainLines = (t) => String(t).normalize('NFC').replace(/\r\n?/g, '\n').replace(/^```.*$/gm, '')
  .replace(/^[ \t]*>[ \t]?/gm, '').split('\n').map(cleanLine).filter(Boolean);
const PLACEHOLDER = /<[^<>\s](?:[^<>]*[^<>\s])?>/g;
const START_BOUNDARY = /[\s:"'«(\[•-]/;
const END_BOUNDARY = /[\s"'»)\]}.,;!?]/;
const MIN_FIXED_CHARS = 15;
// Split a plan into contiguous blocks (paragraphs, blockquotes, fenced code blocks, list items)
// so multi-line drafts stay together while headings, blank lines and surrounding sections stay separate.
function planBlocks(planText) {
  const blocks = [];
  let cur = [];
  let mode = '';
  const flush = () => { if (cur.length) { blocks.push(cur); cur = []; } };
  for (const raw of String(planText).normalize('NFC').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) { flush(); mode = mode === 'fence' ? '' : 'fence'; continue; }
    if (mode === 'fence') { const c = cleanLine(raw); if (c) cur.push(c); continue; }
    if (!raw.trim()) { flush(); mode = ''; continue; }
    if (/^\s*#{1,6}\s/.test(raw)) { flush(); mode = ''; const c = cleanLine(raw); if (c) blocks.push([c]); continue; }
    if (/^[ \t]*>/.test(raw)) {
      if (mode !== 'quote') { flush(); mode = 'quote'; }
      const stripped = raw.replace(/^[ \t]*>[ \t]?/, '');
      if (!stripped.trim()) { flush(); continue; }
      const c = cleanLine(stripped);
      if (c) cur.push(c);
      continue;
    }
    if (mode === 'quote') { flush(); mode = ''; }
    if (/^\s*(?:[-*+]|\d+[.)])\s/.test(raw)) { flush(); mode = 'text'; }
    else if (mode !== 'text') mode = 'text';
    const c = cleanLine(raw);
    if (c) cur.push(c);
  }
  flush();
  return blocks;
}
// Match one single-line plan pattern against one single-line message line, returning the max fixed
// non-space char count matched (or -1). Placeholders never cross newlines because inputs are single lines.
function matchLine(pLine, mLine, allowLeading, allowTrailing) {
  const parts = pLine.split(PLACEHOLDER);
  if (parts.length < 2) {
    if (pLine === mLine) return mLine.replace(/\s+/g, '').length;
    if (allowLeading && allowTrailing && pLine.includes(mLine)) return mLine.replace(/\s+/g, '').length;
    if (allowLeading && !allowTrailing && pLine.endsWith(mLine)) {
      const idx = pLine.length - mLine.length;
      if (idx === 0 || START_BOUNDARY.test(pLine[idx - 1])) return mLine.replace(/\s+/g, '').length;
    }
    if (!allowLeading && allowTrailing && pLine.startsWith(mLine)) {
      const end = mLine.length;
      if (end === pLine.length || END_BOUNDARY.test(pLine[end])) return mLine.replace(/\s+/g, '').length;
    }
    return -1;
  }
  const k = parts.length - 1;
  let best = -1;
  const iMax = allowLeading ? k - 1 : 0;
  for (let i = 0; i <= iMax; i++) {
    const rawL = parts[i];
    const prefixes = [];
    if (!allowLeading) {
      if (mLine.startsWith(rawL)) prefixes.push(rawL);
    } else {
      const from = Math.max(0, rawL.length - mLine.length);
      for (let s = from; s < rawL.length; s++) {
        if (s === 0 || START_BOUNDARY.test(rawL[s - 1])) {
          const pre = rawL.slice(s);
          if (mLine.startsWith(pre)) prefixes.push(pre);
        }
      }
      if (rawL === '' || /(?:^|[:\"'«(\[])\s*$/.test(rawL)) prefixes.push('');
    }
    if (!prefixes.length) continue;
    let minFixed = 0;
    const jMin = allowTrailing ? i : k - 1;
    for (let j = i; j < k; j++) {
      if (j > i) {
        minFixed += parts[j].length;
        if (minFixed >= mLine.length) break;
      }
      if (j < jMin) continue;
      const rawR = parts[j + 1];
      const suffixes = [];
      if (!allowTrailing) {
        if (mLine.endsWith(rawR)) suffixes.push(rawR);
      } else {
        const to = Math.min(rawR.length, mLine.length);
        for (let e = 1; e <= to; e++) {
          if (e === rawR.length || END_BOUNDARY.test(rawR[e])) {
            const suf = rawR.slice(0, e);
            if (mLine.endsWith(suf)) suffixes.push(suf);
          }
        }
        if (rawR === '' || /^\s*(?:$|["'»)\]}.,;!?])/.test(rawR)) suffixes.push('');
      }
      if (!suffixes.length) continue;
      const midFixed = parts.slice(i + 1, j + 1).join('').replace(/\s+/g, '').length;
      for (const pre of prefixes) {
        for (const suf of suffixes) {
          if (pre.length + suf.length >= mLine.length) continue;
          const mid = mLine.slice(pre.length, mLine.length - suf.length);
          let pos = 0;
          let ok = true;
          for (let m = i + 1; m <= j; m++) {
            const lit = parts[m];
            if (!lit) { pos += 1; if (pos > mid.length) { ok = false; break; } continue; }
            const at = mid.indexOf(lit, pos + 1);
            if (at < 0) { ok = false; break; }
            pos = at + lit.length;
          }
          if (ok && pos < mid.length) {
            const fixed = pre.replace(/\s+/g, '').length + midFixed + suf.replace(/\s+/g, '').length;
            if (fixed > best) best = fixed;
          }
        }
      }
    }
  }
  return best;
}
// Whether `text` matches a passage in `planText` where each `<…>` placeholder matches non-empty
// text within its line, every following line of that plan block is present, and the fixed text
// (without placeholders or spaces) is at least MIN_FIXED_CHARS and at least half the message.
function matchesPlan(planText, text) {
  const want = plain(text);
  if (!want) return true;
  if (plain(planText).includes(want)) return true;
  const wantLines = plainLines(text);
  if (!wantLines.length) return true;
  const wantChars = wantLines.join('').replace(/\s+/g, '').length;
  for (const block of planBlocks(planText)) {
    if (block.length < wantLines.length) continue;
    const start = block.length - wantLines.length;
    let totalFixed = 0;
    let ok = true;
    for (let r = 0; r < wantLines.length; r++) {
      const f = matchLine(block[start + r], wantLines[r], r === 0, r === wantLines.length - 1);
      if (f < 0) { ok = false; break; }
      totalFixed += f;
    }
    if (ok && totalFixed >= MIN_FIXED_CHARS && totalFixed * 2 >= wantChars) return true;
  }
  return false;
}
function shownInApprovedPlan(sessionId, cwd, transcript, text) {
  return approvedPlans(sessionId, cwd, transcript).some((p) => matchesPlan(p, text));
}
// Whether this session is a run of an Orca automation: its first user record starts like an automation's
// prompt (a slash command too). An Orca that cannot answer counts as yes: a guardrail, and no one is there
// to unblock an automation.
function automationRun(transcript) {
  let first = null;
  try {
    for (const l of fs.readFileSync(transcript, 'utf8').slice(0, 512 * 1024).split('\n')) {
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (r?.type !== 'user' || r.isMeta) continue;
      first = textOf(r.message?.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (first) break;
    }
  } catch { return false; }
  if (!first) return false;
  try {
    const { execFileSync } = require('child_process');
    // Tests hand the list in a file (TIER_C_AUTOMATIONS), so they never ask the machine's Orca.
    const out = JSON.parse(process.env.TIER_C_AUTOMATIONS ? fs.readFileSync(process.env.TIER_C_AUTOMATIONS, 'utf8')
      : execFileSync('orca', ['automations', 'list', '--json'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }));
    const list = [out?.result?.automations, out?.result, out?.automations, out].find(Array.isArray) || [];
    // A slash command is recorded as <command-name>/x</command-name><command-args>…</command-args>: its prompt was `/x …`.
    const tag = (n) => (new RegExp(`<command-${n}>([\\s\\S]*?)</command-${n}>`).exec(first) || [])[1];
    const typed = tag('name') ? `${tag('name')} ${tag('args') || ''}` : first;
    const lead = plain(typed).slice(0, 120);
    return list.some((a) => a && a.prompt && lead && (plain(a.prompt).startsWith(lead) || lead.startsWith(plain(a.prompt).slice(0, 120))));
  } catch { return true; }
}

const dropHeredocs = (s) => s.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '<<heredoc');

// A production write this hook knows, as one simple command's words (after program()). `npx`-style
// runners are unwrapped; global flags before the verbs are skipped with their value, then verbs are
// read up to the next flag, so a flag value never counts.
const PROD_VERBS = {
  cf: /^(update|edit|create|delete|put|patch|set|rm|remove|deploy|publish|purge)$/,
  wrangler: /^(deploy|publish|put|delete|execute|create|apply|rollback|bulk)$/,
};
const RUNNERS = { npx: 1, bunx: 1, pnpm: 1, yarn: 1, npm: 1 };
const RUNNER_VALUE = /^(--filter|-F|-C|--dir|--prefix|-w|--workspace|-p|--package)$/;
function verbsOf(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += /=/.test(args[i]) ? 1 : 2;
  const rest = args.slice(i);
  const flag = rest.findIndex((a) => a.startsWith('-'));
  return flag < 0 ? rest : rest.slice(0, flag);
}
function isMergeCommand(words) {
  const [cmd, ...args] = words;
  if (args.some((a) => a === '--help' || a === '-h')) return false;
  const verbs = verbsOf(args);
  return (cmd === 'gh' && verbs[0] === 'pr' && verbs[1] === 'merge') || (cmd === 'glab' && verbs[0] === 'mr' && verbs[1] === 'merge');
}
function prodWrite(words) {
  let [cmd, ...args] = words;
  if (RUNNERS[cmd]) {
    while (args.length && (args[0].startsWith('-') || /^(exec|dlx|run|x)$/.test(args[0]))) args = args.slice(RUNNER_VALUE.test(args[0]) ? 2 : 1);
    [cmd, ...args] = args;
    cmd = String(cmd || '').replace(/(.)@.*$/, '$1');
  }
  const verbs = verbsOf(args);
  if (cmd === 'wrangler' && args.some((a) => a === '--local' || /^--persist-to(=|$)/.test(a))) return false;
  if (args.some((a) => a === '--dry-run' || a === '--help' || a === '-h')) return false;
  // `cf schema <command>` prints that command's API schema; it calls nothing.
  if (cmd === 'cf' && verbs[0] === 'schema') return false;
  if (PROD_VERBS[cmd]) return verbs.some((w) => PROD_VERBS[cmd].test(w));
  return isMergeCommand([cmd, ...args]);
}

// The words a PowerShell `$env:VAR = …` assignment runs or sets (`$env:VAR=x`, `$env:VAR = gh auth
// token`), or null when the command is none.
function psEnvValue(raw) {
  const m = /^\$env:\w+(=?)([\s\S]*)$/i.exec(raw[0] || '');
  if (!m) return null;
  if (m[1]) return m[2] ? [m[2], ...raw.slice(1)] : raw.slice(1);
  return raw[1] === '=' ? raw.slice(2) : null;
}

// The first production write that runs after another step of the same shell (a `cd`/`Set-Location`,
// an assignment — POSIX or PowerShell `$env:VAR = ...` — or `set` before it is no step; nor a
// `$(…)` feeding the write or an assignment, such as `GH_TOKEN=$(gh auth token) gh pr merge`), as
// its text; null when each one runs alone. A second production write counts the first as a step.
// Each `(…)` / `$(…)` is read the same way on its own.
function chainedProdWrite(command) {
  // PowerShell's `$env:X = (gh auth token)` runs its value as `$(…)` does.
  const all = commands(String(command || '').replace(/(\$env:\w+)\s*=\s*\(/gi, '$1=$$('));
  const scopes = [...new Set(all.map((r) => String(r.scope)))];
  for (const scope of scopes) {
    const hit = scanScope(all, scope);
    if (hit) return hit;
  }
  return null;
}
function scanScope(all, scope) {
  let before = false;
  let pending = false; // a direct child `$(…)` / `(…)` not yet known to feed the next command
  let pendingProd = false; // whether that child scope itself ran a prodWrite
  for (const raw of all) {
    const sc = String(raw.scope);
    if (sc !== scope) {
      if (sc.startsWith(`${scope}.`)) {
        pending = true;
        if (prodWrite(program(raw))) pendingProd = true;
      }
      continue;
    }
    const value = psEnvValue(raw);
    const words = program(value || raw);
    if (pending && (pendingProd || !raw.some((w) => /\$\(|`/.test(w)))) before = true;
    pending = false;
    pendingProd = false;
    const script = innerScript(words);
    if (script !== null) {
      const inner = chainedProdWrite(script);
      if (inner) return inner;
      if (before && commands(script).map(program).some(prodWrite)) return words.join(' ');
      before = true;
      continue;
    }
    if (prodWrite(words)) {
      if (before) return words.join(' ');
      before = true;
      continue;
    }
    if (value || !words.length || assignments(raw) || ['cd', 'pushd', 'set', 'export', 'true', ':'].includes(words[0]) || /^set-location$/i.test(words[0])) continue;
    before = true;
  }
  return null;
}

// The docker write a simple command makes (`docker pull`, `docker compose up`), or null. Global
// flags with a value (`-H host`, `--context x`, `-f file`) are skipped before the verb.
const DOCKER_WRITE = /^(run|pull|rm|rmi|stop|restart|kill|start|create|prune)$/;
const COMPOSE_WRITE = /^(up|down|restart|stop|rm|pull|start|kill|create|run)$/;
const DOCKER_VALUE = /^(-H|--host|-c|--context|--config|-l|--log-level)$/;
const COMPOSE_VALUE = /^(-f|--file|-p|--project-name|--project-directory|--env-file|--profile|--ansi|--parallel|--progress)$/;
function verbAt(words, from, valueFlag) {
  let i = from;
  while (i < words.length && words[i].startsWith('-')) i += valueFlag.test(words[i]) ? 2 : 1;
  return i;
}
function dockerWrite(words) {
  const w = program(words);
  if (w[0] === 'docker-compose') {
    const v = w[verbAt(w, 1, COMPOSE_VALUE)] || '';
    return COMPOSE_WRITE.test(v) ? `docker-compose ${v}` : null;
  }
  if (w[0] !== 'docker') return null;
  const i = verbAt(w, 1, DOCKER_VALUE);
  const v = w[i] || '';
  if (v === 'compose') {
    const c = w[verbAt(w, i + 1, COMPOSE_VALUE)] || '';
    return COMPOSE_WRITE.test(c) ? `docker compose ${c}` : null;
  }
  // `docker volume rm`, `docker system prune`, `docker image prune` cannot be undone.
  if (/^(container|image|volume|network|system|builder)$/.test(v)) return DOCKER_WRITE.test(w[i + 1] || '') ? `docker ${v} ${w[i + 1]}` : null;
  return DOCKER_WRITE.test(v) ? `docker ${v}` : null;
}
function dockerWriteIn(text, depth = 0) {
  for (const words of commands(text)) {
    const hit = dockerWrite(words);
    if (hit) return hit;
    const inner = innerScript(program(words));
    if (inner !== null && depth < 3) {
      const deeper = dockerWriteIn(inner, depth + 1);
      if (deeper) return deeper;
    }
  }
  return null;
}
// `{ host, hit }` for the first docker write the command runs on another host over ssh, also from a
// local script it runs (`bash deploy.sh` holding `ssh h docker restart x`), or null.
function remoteDockerWrite(command, cwd, depth = 0) {
  for (const s of scriptsRun(command, cwd || process.cwd())) {
    const hit = s.remote ? dockerWriteIn(s.text) : null;
    if (hit) return { host: s.remote, hit };
    const inner = !s.remote && depth < 2 ? remoteDockerWrite(s.text, cwd, depth + 1) : null;
    if (inner) return inner;
  }
  return null;
}
const READ_INSTEAD = 'To read a file in a volume: `docker exec <running container> cat <path>`, or the volume\'s ' +
  'path on the host (`docker volume inspect -f \'{{.Mountpoint}}\' <volume>`); never pull an image to read one.';
// The read hint fits a container started (or an image pulled) to read something, not a restart or a removal.
const readHint = (hit) => (/ (run|pull|create)$/.test(hit) ? ` ${READ_INSTEAD}` : '');

function allRecords(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function tailRecords(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } finally {
    fs.closeSync(fd);
  }
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content : [])
        .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? textOf(b.content) : ''))
        .join('\n');

// Walk back from the end: { prompt, askAnswered, sinceInterrupt } for the latest human message.
const FORCE_FLAG = /^(?:--force|--force-with-lease(?:=.*)?|--force-if-includes|-[a-zA-Z]*f[a-zA-Z]*)$/;
// A user message that turns the force push down or asks about it is no go-ahead.
const FORCE_NOT = /(?:^|[^\p{L}])(?:đừng|không|chưa|khoan|dừng|don['’]?t|do not|never|no)(?![\p{L}])/iu;
// Words that name a force push, in the user's message or an approved plan.
const FORCE_WORDS = /force[- ]?push|push\s+(?:-\S*f|--force)|--force(?:-with-lease|-if-includes)?\b/i;
// The first force push the command runs (as `git … push …`), or null; a script fed to bash or sh is read too.
function forcePush(command, depth = 0) {
  for (const raw of commands(dropHeredocs(command))) {
    const words = program(raw);
    const script = innerScript(words);
    if (script !== null) {
      const hit = depth < 3 ? forcePush(script, depth + 1) : null;
      if (hit) return hit;
      continue;
    }
    // git is the program run (after a sudo, env or command wrapper), never a word an echo prints.
    const g = /^(?:sudo|env|command|nohup)$/.test(words[0] || '') ? 1 : 0;
    if (!/^(?:.*[\\/])?git(?:\.exe)?$/i.test(words[g] || '')) continue;
    let i = g + 1;
    while (i < words.length && words[i].startsWith('-')) i += /^(?:-C|-c|--git-dir|--work-tree|--namespace)$/.test(words[i]) ? 2 : 1;
    if (words[i] !== 'push') continue;
    const args = words.slice(i + 1);
    if (args.some((w) => FORCE_FLAG.test(w) || /^\+\S/.test(w))) {
      // The branches it rewrites: each refspec's destination (`+a:b` → b), refs/heads/ dropped.
      const refs = [];
      let remote = false;
      for (let k = 0; k < args.length; k++) {
        const w = args[k];
        if (/^(?:-o|--push-option|--repo|--receive-pack|--exec)$/.test(w)) { if (w === '--repo') remote = true; k++; continue; }
        if (/^--repo=/.test(w)) { remote = true; continue; }
        if (w.startsWith('-') || /^\d*[<>]/.test(w)) continue;
        if (!remote) { remote = true; continue; }
        const dest = w.replace(/^\+/, '').split(':').pop().replace(/^refs\/heads\//, '');
        if (dest) refs.push(dest);
      }
      return Object.assign(new String(words.join(' ')), { branches: refs });
    }
  }
  return null;
}

// True when a line among the plan's steps (`## Actions`, or the `Việc sẽ làm:` block) carries the label `force push: <branch>[, <branch>]`
// naming every branch the command rewrites. A fixed label, never prose: a plan that only talks about
// force pushes, or names a branch in passing, approves none.
function planNamesForce(planText, branches = []) {
  if (!branches.length) return false;
  const actions = planSteps(String(planText).replace(/\r\n/g, '\n'));
  // A step decided not done (`chốt không làm`) opens nothing, its indented lines included.
  let declined = false;
  return actions.split('\n').some((l) => {
    if (/^[ \t]*(?:\d+[.)]|[-*])[ \t]+/.test(l) && !/^[ \t]{2,}/.test(l)) declined = /chốt không làm/.test(l);
    if (declined || /chốt không làm/.test(l)) return false;
    const m = l.match(/\bforce push:\s*(.+)$/i);
    if (!m) return false;
    const named = new Set(m[1].split(/[\s,]+/).map((w) => w.replace(/^[`'"(]+|[`'").;:]+$/g, '')).filter(Boolean));
    return branches.every((br) => named.has(br));
  });
}

function latestHuman(records) {
  let askAnswered = false;
  let prompt = null;
  let prompts = 0;
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i];
    const a = rec.type === 'attachment' && rec.attachment;
    let human = null;
    if (a && a.type === 'queued_command' && a.origin?.kind === 'human') human = String(a.prompt || '');
    if (rec.type === 'user' && !rec.isMeta) {
      const t = textOf(rec.message?.content).trim();
      if (INTERRUPT.test(t)) return { prompt, askAnswered, sinceInterrupt: prompts };
      if (prompt === null && ASK_ANSWER.test(t)) askAnswered = true;
      const p = promptText(rec);
      if (p !== null && !/^<(task-notification|local-command|system)/.test(p)) human = p;
    }
    if (human !== null) {
      if (prompt === null) prompt = human;
      prompts++;
      if (prompts >= POST_INTERRUPT_PROMPTS) return { prompt, askAnswered, sinceInterrupt: Infinity };
    }
  }
  return { prompt, askAnswered, sinceInterrupt: Infinity };
}

module.exports = { forcePush, FORCE_WORDS, planNamesForce, chainedProdWrite, isMergeCommand, latestHuman, remoteDockerWrite, READ_INSTEAD, readHint, larkSendText, shownToUser, matchesPlan };
if (require.main !== module) return;

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    const raw = String((data.tool_input || {}).command || '');
    if (data.tool_name !== 'Bash') process.exit(0);
    const remote = remoteDockerWrite(raw, data.cwd);
    const remoteText = remote && `ssh ${remote.host} … ${remote.hit}`;
    const refuse = (who) => {
      process.stderr.write(`tier-c-guard: \`${remoteText}\` changes ${remote.host}: a production write, which ${who}.${readHint(remote.hit)}\n`);
      process.exit(2);
    };
    const forced = forcePush(raw);
    if (forced) {
      const what = `tier-c-guard: \`${forced.slice(0, 120)}\` is a force push: tier C (CLAUDE.md § Irreversible actions), it rewrites history others may have pulled. `;
      const worker = data.agent_id || (data.transcript_path && dispatchedWorker(data.transcript_path));
      if (worker) {
        process.stderr.write(`${what}A subagent or worker never force-pushes: merge the base into the branch instead of rebasing, or ask the coordinator.\n`);
        process.exit(2);
      }
      const { prompt } = data.transcript_path ? latestHuman(tailRecords(data.transcript_path)) : { prompt: null };
      const named = (prompt && FORCE_WORDS.test(prompt) && !isQuestion(prompt) && !FORCE_NOT.test(prompt)) ||
        approvedPlans(data.session_id, data.cwd, data.transcript_path).some((p) => planNamesForce(p, forced.branches));
      if (!named) {
        process.stderr.write(`${what}Merge the base into the branch instead of rebasing a pushed one. If it must be forced, ask the user ` +
          'naming the branch, who uses it and what is lost; it runs once their latest words name the force push, or the approved plan\'s action ' +
          'line carried `force push: <branch>` when they approved it.\n');
        process.exit(2);
      }
    }
    if (remote && data.agent_id) refuse('a subagent never makes (it only reads, ntv-autopilot stages/build.md § 2); report what you need read');
    if (data.agent_id) process.exit(0);
    const larkText = data.transcript_path ? larkSendText(raw, data.cwd) : null;
    if (larkText !== null && !shownToUser(tailRecords(data.transcript_path), larkText) &&
      !shownToUser(allRecords(data.transcript_path), larkText) &&
      !shownInApprovedPlan(data.session_id, data.cwd, data.transcript_path, larkText) &&
      !automationRun(data.transcript_path)) {
      process.stderr.write(
        'tier-c-guard: the message this command sends never appeared to the user as text: not in your replies ' +
          '(thinking, a summary the server keeps as narration, and an AskUserQuestion box are not seen) nor in ' +
          'their own words. It reaches another person and cannot be taken back. Write the full draft as the ' +
          'last text of a reply first, then send exactly that text: with the user\'s go-ahead, or under an approved ' +
          'plan that names this send.\n'
      );
      process.exit(2);
    }
    if (remote && data.transcript_path && dispatchedWorker(data.transcript_path)) {
      refuse('a worker never makes (its manifest); ask the coordinator');
    }
    const chained = chainedProdWrite(raw);
    if (chained) {
      process.stderr.write(
        `tier-c-guard: \`${chained.slice(0, 120)}\` writes to production after another step in the same call. ` +
          'A failed step before it can still let it run (a pipe returns its last command\'s status). ' +
          'Run the earlier steps, read their output, then run the write alone in its own call.\n'
      );
      process.exit(2);
    }
    const command = dropHeredocs(raw);
    const tierC = TIER_C.exec(command);
    if (!tierC && !remote) process.exit(0);
    if (data.permission_mode === 'bypassPermissions' || !data.transcript_path) process.exit(0);
    const { prompt, askAnswered, sinceInterrupt } = latestHuman(tailRecords(data.transcript_path));
    if (prompt === null || askAnswered || /<command-name>/.test(prompt)) process.exit(0);
    const approves = isApproval(prompt);
    const afterInterrupt = sinceInterrupt < POST_INTERRUPT_PROMPTS && !approves;
    // An approved plan covers its tier-C steps, except right after an interrupt (CLAUDE.md § Mutation
    // gate: every tier-C step is asked again, Standing permission included).
    if (!afterInterrupt && approvedPlan(data.session_id, data.cwd, data.transcript_path)) process.exit(0);
    const asking = isQuestion(prompt);
    if (!asking && !afterInterrupt) process.exit(0);
    const quote = prompt.replace(/\s+/g, ' ').slice(0, 160);
    process.stderr.write(
      `tier-c-guard: "${tierC ? tierC[0] : remoteText}" is tier C, but the user's latest words ("${quote}") ` +
        (asking ? 'are a question, not a go-ahead. ' : 'come right after an interrupt. ') +
        'Answer the question first, say in one line what you would run, and ask (CLAUDE.md § Mutation gate).' +
        (tierC ? '' : readHint(remote.hit)) + '\n'
    );
    process.exit(2);
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
