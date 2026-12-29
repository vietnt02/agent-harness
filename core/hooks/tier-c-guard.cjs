#!/usr/bin/env node
/**
 * Mục đích: Chặn hành động tier C không quay lại được hoặc chạm người khác: (a) gửi tin Lark (im/mail) khi chữ gửi đi chưa từng hiện cho user, (b) force push khi plan/user không ghi tên nhánh, (c) Airflow pause/unpause/backfill/trigger có --conf và docker write qua ssh khi user chưa duyệt, vừa ngắt lượt, hay lời mới nhất bảo dừng.
 * Giả định: Plan đã duyệt dùng dấu HTML (`status: approved`, `session:`, `data-force-push="<nhánh>"`, `<blockquote data-send="...">`); transcript của phiên có lời user và assistant đã hiện; automation chạy nền của Orca được cho qua khi kiểm gửi tin.
 * Gỡ khi: Công cụ gửi tin/git/Airflow tự đòi xác nhận của người dùng trước khi chạy hoặc có lớp kiểm soát tương đương ngoài harness.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { isQuestion, isStop, liftsStop, promptText, midTurnText, dispatchedWorker } = require('./lib/user-intent.cjs');
const { approvedPlans } = require('./lib/approved-plan.cjs');
const { commands, program, innerScript, assignments, scriptsRun, dropHeredocs } = require('./lib/shell-words.cjs');

const TAIL_BYTES = 1024 * 1024;
// Only an answer to the Run question changes a pause. A negative answer is a new pause.
function runAnswer(records, index) {
  const rec = records[index];
  if (rec.type !== 'user' || rec.isMeta || rec.isSidechain ||
      (rec.origin?.kind && rec.origin.kind !== 'human') || !Array.isArray(rec.message?.content)) return null;
  for (const b of rec.message.content) {
    if (b?.type !== 'tool_result' || b.is_error) continue;
    const match = /^(?:Your questions have been answered|User has answered your questions?):\s*"(Chạy(?: plan [^"\n]+\.html)?\?)"\s*=\s*"([^"\n]+)"(?:\.|$)/u.exec(textOf(b.content).trim());
    if (!match || !b.tool_use_id) continue;
    // Log output can contain the answer format too. Verify the originating question.
    for (let j = index - 1; j >= 0; j--) {
      const prev = records[j];
      if (prev.type !== 'assistant' || prev.isSidechain || !Array.isArray(prev.message?.content)) continue;
      const tool = prev.message.content.find(t => t?.type === 'tool_use' && t.id === b.tool_use_id);
      if (!tool) continue;
      if (tool.name !== 'AskUserQuestion' || tool.input?.questions?.length !== 1 ||
          tool.input.questions[0]?.question !== match[1]) break;
      return match[2] === 'Chạy' ? 'chạy' : 'dừng';
    }
  }
  return null;
}
const INTERRUPT = /^\[Request interrupted by user/;
const baseExe = (s) => path.posix.basename(String(s || '').replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase();
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function airflowTierC(command, depth = 0) {
  for (const raw of commands(command)) {
    const w = program(raw);
    const inner = innerScript(w);
    if (inner !== null && depth < 3) {
      const hit = airflowTierC(inner, depth + 1);
      if (hit) return hit;
      continue;
    }
    // A remote shell (`ssh host '<cmd>'`): the quoted remote command is read as a script.
    if (baseExe(w[0]) === 'ssh' && depth < 3) {
      const hit = w.slice(1).filter((a) => /\s/.test(a)).map((a) => airflowTierC(a, depth + 1)).find(Boolean);
      if (hit) return hit;
    }
    // `airflow` anywhere in the words covers wrappers that run it (`docker exec <c> airflow`, `kubectl exec … --`, `sudo`).
    const at = w.findIndex((a, k) => baseExe(a) === 'airflow' && w[k + 1] === 'dags');
    if (at < 0) continue;
    const sub = w[at + 2] || '';
    if (/^(pause|unpause|backfill)$/.test(sub)) return `airflow dags ${sub}`;
    if (sub === 'trigger' && w.slice(at + 3).some((a) => a === '-c' || a === '--conf' || /^(?:-c|--conf)=/.test(a))) {
      return 'airflow dags trigger --conf';
    }
  }
  return null;
}

const LARK_IM_SEND = /^\+messages-(send|reply|edit)$/;
const LARK_MAIL_SEND = /^\+(send|reply|forward)$/;
const BODY_FLAG = /^--(text|markdown|content|body|html)$/;

const firstHeredoc = (raw) => {
  const m = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|\)|$)/.exec(raw);
  return m ? m[3] : null;
};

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
  if (flag === 'html') v = String(v).replace(/<[^>]*>/g, ' ');
  return v;
}

function larkMessages(raw, cwd) {
  const vars = {};
  const messages = [];
  for (const words of commands(raw)) {
    const set = assignments(words);
    if (set) { for (const [k, x] of set) vars[k] = x; continue; }
    const w = program(words);
    if (baseExe(w[0]) !== 'lark-cli') continue;
    if (w.includes('--dry-run')) continue;
    const imAt = w.indexOf('im');
    const mailAt = w.indexOf('mail');
    let start = -1;
    if (imAt >= 0 && LARK_IM_SEND.test(w[imAt + 1] || '')) start = imAt + 2;
    else if (mailAt >= 0 && LARK_MAIL_SEND.test(w[mailAt + 1] || '')) start = mailAt + 2;
    if (start < 0) continue;
    // A plan draft is for one literal destination. Do not infer it from the draft text.
    const targets = [];
    for (let k = start; k < w.length; k++) {
      const flag = /^--(?:chat-id|user-id|message-id|to|cc|bcc)(?:=(.*))?$/.exec(w[k]);
      if (flag) targets.push(flag[1] ?? w[++k]);
    }
    const to = targets.length === 1 ? targets[0] : null;
    for (let k = start; k < w.length; k++) {
      const eq = /^--(text|markdown|content|body|html)=([\s\S]*)$/.exec(w[k]);
      if (eq) {
        const body = resolveBody(eq[2], eq[1], raw, vars, cwd);
        if (body !== null) messages.push({ to, body });
        break;
      }
      if (BODY_FLAG.test(w[k]) && k + 1 < w.length) {
        const body = resolveBody(w[k + 1], w[k].slice(2), raw, vars, cwd);
        if (body !== null) messages.push({ to, body });
        break;
      }
    }
  }
  return messages;
}

function larkSendTexts(raw, cwd) {
  return larkMessages(raw, cwd).map((m) => m.body);
}

function larkSendText(raw, cwd) {
  const texts = larkSendTexts(raw, cwd);
  return texts.length ? texts[0] : null;
}

const plain = (t) => String(t).normalize('NFC').replace(/^```.*$/gm, ' ').replace(/^[ \t]*>[ \t]?/gm, '')
  .replace(/[*_`~#]/g, '').replace(/\s+/g, ' ').trim();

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

// Match a message draft against a `<blockquote data-send="...">` text from readPlan.
// Exact normalized match, or per-line match allowing `<placeholder>` slots with >= 15 fixed chars and >= 50% fixed.
const PLACEHOLDER = /<[^<>\s](?:[^<>]*[^<>\s])?>/g;
const cleanLine = (l) => l.replace(/[*_`~#]/g, '').replace(/[ \t]+/g, ' ').trim();
const plainLines = (t) => String(t).normalize('NFC').replace(/\r\n?/g, '\n').split('\n').map(cleanLine).filter(Boolean);
const MIN_FIXED_CHARS = 15;

function matchLinePattern(pattern, line) {
  const parts = pattern.split(PLACEHOLDER);
  if (parts.length < 2) return pattern === line ? line.replace(/\s+/g, '').length : -1;
  if (!line.startsWith(parts[0]) || !line.endsWith(parts[parts.length - 1])) return -1;
  let pos = parts[0].length;
  const end = line.length - parts[parts.length - 1].length;
  let fixed = parts[0].replace(/\s+/g, '').length + parts[parts.length - 1].replace(/\s+/g, '').length;
  for (let i = 1; i < parts.length - 1; i++) {
    const lit = parts[i];
    if (!lit) { pos += 1; if (pos > end) return -1; continue; }
    const at = line.indexOf(lit, pos + 1);
    if (at < 0 || at + lit.length > end) return -1;
    pos = at + lit.length;
    fixed += lit.replace(/\s+/g, '').length;
  }
  return pos < end ? fixed : -1;
}

function matchesPlanSend(draft, text) {
  const want = plain(text);
  if (!want) return true;
  if (plain(draft) === want) return true;
  const dLines = plainLines(draft);
  const mLines = plainLines(text);
  if (!mLines.length || dLines.length !== mLines.length) return false;
  const totalChars = mLines.join('').replace(/\s+/g, '').length;
  let fixed = 0;
  for (let i = 0; i < dLines.length; i++) {
    const f = matchLinePattern(dLines[i], mLines[i]);
    if (f < 0) return false;
    fixed += f;
  }
  return fixed >= MIN_FIXED_CHARS && fixed * 2 >= totalChars;
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content : [])
        .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? textOf(b.content) : ''))
        .join('\n');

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
    const out = JSON.parse(process.env.TIER_C_AUTOMATIONS ? fs.readFileSync(process.env.TIER_C_AUTOMATIONS, 'utf8')
      : execFileSync('orca', ['automations', 'list', '--json'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }));
    const list = [out?.result?.automations, out?.result, out?.automations, out].find(Array.isArray) || [];
    const tag = (n) => (new RegExp(`<command-${n}>([\\s\\S]*?)</command-${n}>`).exec(first) || [])[1];
    const typed = tag('name') ? `${tag('name')} ${tag('args') || ''}` : first;
    const lead = plain(typed).slice(0, 120);
    return list.some((a) => a && a.prompt && lead && (plain(a.prompt).startsWith(lead) || lead.startsWith(plain(a.prompt).slice(0, 120))));
  } catch { return false; }
}

// Force push detection & plan matching against `data-force-push="<branch>"`.
const FORCE_FLAG = /^(?:--force|--force-with-lease(?:=.*)?|--force-if-includes|-[a-zA-Z]*f[a-zA-Z]*)$/;
const FORCE_NOT = /(?:^|[^\p{L}])(?:đừng|không|chưa|khoan|dừng|don['’]?t|do not|never|no)(?![\p{L}])/iu;
const FORCE_WORDS = /force[- ]?push|push\s+(?:-\S*f|--force)|--force(?:-with-lease|-if-includes)?\b/i;

function forcePush(command, depth = 0) {
  for (const raw of commands(dropHeredocs(command))) {
    const words = program(raw);
    const script = innerScript(words);
    if (script !== null) {
      const hit = depth < 3 ? forcePush(script, depth + 1) : null;
      if (hit) return hit;
      continue;
    }
    const g = /^(?:sudo|env|command|nohup)$/.test(words[0] || '') ? 1 : 0;
    if (!/^(?:.*[\\/])?git(?:\.exe)?$/i.test(words[g] || '')) continue;
    let i = g + 1;
    while (i < words.length && words[i].startsWith('-')) i += /^(?:-C|-c|--git-dir|--work-tree|--namespace)$/.test(words[i]) ? 2 : 1;
    if (words[i] !== 'push') continue;
    const args = words.slice(i + 1);
    if (args.some((w) => FORCE_FLAG.test(w) || /^\+\S/.test(w))) {
      const refs = [];
      let remote = false;
      for (let k = 0; k < args.length; k++) {
        const w = args[k];
        if (/^(?:-o|--push-option|--repo|--receive-pack|--exec)$/.test(w)) { k++; continue; }
        if (/^--repo=/.test(w)) continue;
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

function promptAllowsForce(prompt, branches = []) {
  if (!prompt || !branches.length || !FORCE_WORDS.test(prompt) || isQuestion(prompt) || FORCE_NOT.test(prompt)) return false;
  return branches.every((br) => {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_./-])${escapeRe(br)}(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}_/-])`, 'u');
    return re.test(prompt);
  });
}

function planAllowsForce(plan, branches = []) {
  if (!branches.length || !plan || !Array.isArray(plan.forcePush)) return false;
  const named = new Set(plan.forcePush);
  return branches.every((br) => named.has(br));
}

// Remote docker write over ssh.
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
  const bin = baseExe(w[0]);
  if (bin === 'docker-compose') {
    const v = w[verbAt(w, 1, COMPOSE_VALUE)] || '';
    return COMPOSE_WRITE.test(v) ? `docker-compose ${v}` : null;
  }
  if (bin !== 'docker') return null;
  const i = verbAt(w, 1, DOCKER_VALUE);
  const v = w[i] || '';
  if (v === 'compose') {
    const c = w[verbAt(w, i + 1, COMPOSE_VALUE)] || '';
    return COMPOSE_WRITE.test(c) ? `docker compose ${c}` : null;
  }
  if (/^(container|image|volume|network|system|builder)$/.test(v)) {
    return DOCKER_WRITE.test(w[i + 1] || '') ? `docker ${v} ${w[i + 1]}` : null;
  }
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
function remoteDockerWrite(command, cwd, depth = 0) {
  for (const s of scriptsRun(command, cwd || process.cwd())) {
    const hit = s.remote ? dockerWriteIn(s.text) : null;
    if (hit) return { host: s.remote, hit };
    const inner = !s.remote && depth < 2 ? remoteDockerWrite(s.text, cwd, depth + 1) : null;
    if (inner) return inner;
  }
  return null;
}
const readHint = (hit) => (/ (run|pull|create)$/.test(hit)
  ? ' To read a file in a volume: `docker exec <running container> cat <path>`, or the volume\'s path on the host.'
  : '');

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
    const tail = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    // If the tail has neither a stop nor a resume, the last decision can be before a long tool result.
    return start && standingStop(tail) === undefined ? allRecords(file) : tail;
  } finally { fs.closeSync(fd); }
}

// An order to send, or to message someone other than the user ("làm xong nhớ nhắn Nam"). The draft check still applies.
function ordersSend(words) {
  if (isQuestion(words)) return false;
  return String(words).normalize('NFC').split(/[!,;.\n]+|\s(?:rồi|xong|và)\s/iu).map((c) => c.trim()).some((c) =>
    /^(?:(?:ok|giờ|thì|nhớ|cứ)\s+)*(?:gửi|nhắn)\s+\S/iu.test(c) &&
    !/(?:gửi|nhắn)\s+(?:lại\s+)?(?:tôi|mình)(?=$|\s)|cho\s+(?:tôi|mình)(?=$|\s)|nháp/iu.test(c));
}

// Inspect both typed stops and UI interrupts. A stop does not expire after a few unrelated replies.
function standingStop(records, sending = false) {
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i];
    if (rec.isSidechain) continue;
    const words = runAnswer(records, i) ?? midTurnText(rec) ?? promptText(rec);
    if (words === null) continue;
    if (INTERRUPT.test(words) || isStop(words)) return words;
    if (sending && /^chỉ\s+(?:soạn|viết|gửi tôi xem)\s+(?:bản\s+)?nháp(?:$|[\s,.!])/iu.test(words)) return words;
    if (sending && ordersSend(words)) return null;
    if (liftsStop(words)) return null;
  }
  return undefined;
}

function latestHuman(records) {
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i];
    if (rec.isSidechain) continue;
    const prompt = runAnswer(records, i) ?? midTurnText(rec) ?? promptText(rec);
    if (prompt !== null && !/^<(task-notification|local-command|system)/.test(prompt)) return { prompt };
  }
  return { prompt: null };
}

module.exports = { forcePush, FORCE_WORDS, planAllowsForce, promptAllowsForce, latestHuman, remoteDockerWrite, larkSendText, larkSendTexts, airflowTierC, shownToUser, matchesPlanSend };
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
      const what = `tier-c-guard: \`${forced.slice(0, 120)}\` is a force push: tier C, it rewrites history others may have pulled. `;
      const worker = data.agent_id || (data.transcript_path && dispatchedWorker(data.transcript_path));
      if (worker) {
        process.stderr.write(`${what}A subagent or worker never force-pushes: merge the base instead of rebasing, or ask the coordinator.\n`);
        process.exit(2);
      }
      let prompt = null;
      let stop = null;
      if (data.transcript_path) {
        try {
          const tail = tailRecords(data.transcript_path);
          ({ prompt } = latestHuman(tail));
          stop = standingStop(tail);
        } catch { prompt = null; }
      }
      const named = !stop && (promptAllowsForce(prompt, forced.branches) ||
        approvedPlans(data.session_id, data.cwd, data.transcript_path).some((p) => planAllowsForce(p, forced.branches)));
      if (!named) {
        process.stderr.write(`${what}Merge the base instead of rebasing a pushed branch. If it must be forced, ask the user ` +
          'or add `data-force-push="<branch>"` in the approved plan.\n');
        process.exit(2);
      }
    }

    if (remote && data.agent_id) refuse('a subagent never makes; report what you need read');
    if (data.agent_id) process.exit(0);

    const larkSends = data.transcript_path ? larkMessages(raw, data.cwd) : [];
    if (larkSends.length) {
      let all = [];
      try { all = allRecords(data.transcript_path); } catch { /* unknown history */ }
      if (standingStop(all, true)) {
        process.stderr.write('tier-c-guard: sending is paused. Wait for the user to resume.\n');
        process.exit(2);
      }
      const drafts = approvedPlans(data.session_id, data.cwd, data.transcript_path).flatMap((p) => p.sends);
      for (const { to, body } of larkSends) {
        const matching = drafts.filter((s) => matchesPlanSend(s.text, body));
        if (matching.length ? !matching.some((s) => to && s.to === to)
          : !shownToUser(all, body) && !automationRun(data.transcript_path)) {
          process.stderr.write('tier-c-guard: check the exact recipient and show the full draft before sending. ' +
            'A plan must name that recipient in data-send.\n');
          process.exit(2);
        }
      }
    }

    if (remote && data.transcript_path && dispatchedWorker(data.transcript_path)) {
      refuse('a worker never makes; ask the coordinator');
    }

    const tierC = airflowTierC(raw);
    if (!tierC && !remote) process.exit(0);
    if (data.permission_mode === 'bypassPermissions' || !data.transcript_path) process.exit(0);
    let human;
    let stop;
    try {
      const tail = tailRecords(data.transcript_path);
      human = latestHuman(tail);
      stop = standingStop(tail);
    } catch { process.exit(0); }
    const { prompt } = human;
    if (!stop && (prompt === null || !isQuestion(prompt))) process.exit(0);
    // A plan keeps its named work running through a side question, never another command.
    if (!stop && approvedPlans(data.session_id, data.cwd, data.transcript_path)
        .some((p) => p.commands.includes(raw.trim()))) process.exit(0);
    const quote = (stop || prompt).replace(/\s+/g, ' ').slice(0, 160);
    process.stderr.write(
      `tier-c-guard: "${tierC ? tierC : remoteText}" is tier C, but the user's ${stop ? 'last word on it' : 'latest words'} ("${quote}") ` +
        (stop ? 'asked to stop. ' : 'are a question, not a go-ahead. ') +
        'Answer first, state what you would run, and ask.' + (tierC ? '' : readHint(remote.hit)) + '\n'
    );
    process.exit(2);
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
