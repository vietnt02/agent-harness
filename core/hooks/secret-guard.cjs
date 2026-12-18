#!/usr/bin/env node
/**
 * Mục đích: Chặn việc IN GIÁ TRỊ secret ra conversation/transcript (file secret, printenv/env không đối số, docker inspect không lọc Env, đọc tin Lark chat/mail in thẳng); không chặn việc dùng file secret.
 * Giả định: Tự đứng một mình (không gọi AgentKit/secret-paths); các lệnh phổ biến in file/env và `lark-cli` đọc chat/mail theo cú pháp hiện tại; đọc transcript xác minh `# secret-ok: "<lời user>"` khi user yêu cầu rõ.
 * Gỡ khi: Runtime của Claude/Agy tự lọc giá trị secret trước khi ghi vào transcript và conversation.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { commands, program, innerScript, dropHeredocs, scriptsRun, pipedInto } = require('./lib/shell-words.cjs');

const APPROVAL = /#\s*secret-ok:\s*"([^"\n]{8,})"/;
const norm = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ').trim();

// Secret filenames: .env, .env.*, *.env, credentials*.json, *.pem, id_rsa*, id_ed25519* (excluding .pub and templates/docs).
const SAFE_FILE = /\.(pub|example|sample|template|dist|md|rst|adoc)$/i;
const SECRET_BASE = /^(\.env(\.[\w.-]+)?|[\w.-]+\.env|credentials[\w.-]*\.json|[\w.-]+\.pem|id_(rsa|ed25519)[\w.-]*)$/i;

function isSecretPath(filePath) {
  const clean = String(filePath || '').replace(/\\/g, '/').replace(/^['"`]+|['"`]+$/g, '');
  const base = path.posix.basename(clean);
  if (!base || clean.startsWith('-') || SAFE_FILE.test(base)) return false;
  return SECRET_BASE.test(base);
}

const baseExe = (cmd) => path.posix.basename(String(cmd || '').replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase();

function expandBraces(s) {
  const m = /\{([^{}]+)\}/.exec(s);
  if (!m) return [s];
  return m[1].split(',').flatMap((part) => expandBraces(s.slice(0, m.index) + part + s.slice(m.index + m[0].length)));
}

function isSecretGlob(glob) {
  if (!glob) return false;
  const parts = expandBraces(String(glob)).flatMap((g) => g.split(',')).map((p) => p.trim()).filter(Boolean);
  return parts.some((p) => {
    if (p.startsWith('!')) return false;
    const base = path.posix.basename(p.replace(/\\/g, '/'));
    if (!base || SAFE_FILE.test(base)) return false;
    const probe = base.replace(/\*+/g, 'x').replace(/\?/g, 'x');
    return isSecretPath(base) || /(^|\*)\.?env(\*|\.\*|$)/i.test(base) || (/\.(?:env|pem)$/i.test(base) && !/^\.env\.(example|sample|template|dist)$/i.test(base)) ||
      (/^(?:\.env\.|credentials.*json$|id_(?:rsa|ed25519))/i.test(base) && isSecretPath(probe));
  });
}

const SIMPLE_PRINTERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'bat', 'get-content', 'gc', 'type']);
const KEY_NAME_PATTERN = /^\^(?:\[\^=[^\]]*\]|\[[\w-]+\]|\w)(?:\[\^=[^\]]*\]|\[[\w-]+\]|\w|[*+?])*=?$/;
const GREP_OPT_VAL = /^(--(max-count|after-context|before-context|context|label|include|exclude|exclude-dir|color|colour|directories|binary-files))$/;
const REDIR = /(\d*<<<|\d*<<-?|\d*<>|&>>?|\d*>>?&?|\d*<&?)/;
const SHOWN = /^["']?(\/dev\/(stdout|stderr|tty|fd\/[12])["']?$|&|\()/;

function splitRedirects(words) {
  const argv = [];
  const stdinFiles = [];
  let pendingOp = null;
  for (const w of words) {
    if (/\s/.test(w) || /^<[^<>]+>$/.test(w)) {
      if (pendingOp === null) argv.push(w);
      else if (/^\d*<>$/.test(pendingOp) || /^\d*<$/.test(pendingOp)) stdinFiles.push(w);
      pendingOp = null;
      continue;
    }
    const parts = String(w).split(REDIR);
    const standalone = parts.length === 3 && parts[0] === '' && parts[2] === '';
    for (let k = 0; k < parts.length; k += 2) {
      const text = parts[k];
      if (text !== '') {
        if (pendingOp !== null) {
          if (/^\d*<>$/.test(pendingOp) || /^\d*<$/.test(pendingOp)) stdinFiles.push(text);
          pendingOp = null;
        } else {
          argv.push(text);
        }
      }
      if (k + 1 < parts.length) pendingOp = parts[k + 1];
    }
    if (!standalone) pendingOp = null;
  }
  return { argv, stdinFiles };
}

const dropsStdout = (words) => words.some((w, k) => {
  const m = /^(?:1?>>?|&>>?)(.*)$/.exec(String(w));
  if (!m) return false;
  const target = m[1] !== '' ? m[1] : String(words[k + 1] ?? '');
  return target !== '' && !SHOWN.test(target) && !target.startsWith('__fd');
});

function grepFiles(args) {
  const pos = [];
  const pats = [];
  let hasPat = false;
  let onlyMatching = false;
  let opts = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!opts) { pos.push(a); continue; }
    if (a === '--') { opts = false; continue; }
    if (/^--(quiet|silent|count|files-with(out)?-match(es)?)$/.test(a)) return null;
    if (/^--regexp=/.test(a)) { hasPat = true; pats.push(a.slice(9)); continue; }
    if (a === '--regexp') { hasPat = true; pats.push(args[i + 1]); i++; continue; }
    if (a === '--only-matching') { onlyMatching = true; continue; }
    if (GREP_OPT_VAL.test(a)) { i++; continue; }
    if (a.startsWith('--')) continue;
    if (!a.startsWith('-')) { pos.push(a); continue; }
    const letters = a.slice(1);
    for (let k = 0; k < letters.length; k++) {
      const ch = letters[k];
      if ('qclL'.includes(ch)) return null;
      if (ch === 'o') onlyMatching = true;
      if (ch === 'e') {
        hasPat = true;
        pats.push(k === letters.length - 1 ? args[i + 1] : letters.slice(k + 1));
        if (k === letters.length - 1) i++;
        break;
      }
      if ('mABCdf'.includes(ch)) {
        if (ch === 'f') hasPat = true;
        if (k === letters.length - 1) i++;
        break;
      }
    }
  }
  if (!hasPat && pos.length) pats.push(pos[0]);
  if (onlyMatching && pats.length && pats.every((pt) => KEY_NAME_PATTERN.test(String(pt)))) return null;
  return hasPat ? pos : pos.slice(1);
}

function sedFiles(args) {
  const pos = [];
  let hasScript = false;
  let opts = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!opts) { pos.push(a); continue; }
    if (a === '--') { opts = false; continue; }
    if (/^--in-place(=|$)/.test(a)) return null;
    if (/^--expression=/.test(a)) { hasScript = true; continue; }
    if (a === '--expression') { hasScript = true; i++; continue; }
    if (a.startsWith('--')) continue;
    if (!a.startsWith('-')) { pos.push(a); continue; }
    const letters = a.slice(1);
    for (let k = 0; k < letters.length; k++) {
      const ch = letters[k];
      if (ch === 'i') return null;
      if (ch === 'e' || ch === 'f') { hasScript = true; if (k === letters.length - 1) i++; break; }
    }
  }
  return hasScript ? pos : pos.slice(1);
}

function awkFiles(args) {
  const pos = [];
  let hasProgFile = false;
  let sep = '';
  let opts = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!opts) { pos.push(a); continue; }
    if (a === '--') { opts = false; continue; }
    if (a.startsWith('--')) continue;
    if (!a.startsWith('-')) { pos.push(a); continue; }
    const letters = a.slice(1);
    for (let k = 0; k < letters.length; k++) {
      const ch = letters[k];
      if ('fFv'.includes(ch)) {
        if (ch === 'f') hasProgFile = true;
        if (ch === 'F') sep = k === letters.length - 1 ? String(args[i + 1] ?? '') : letters.slice(k + 1);
        if (k === letters.length - 1) i++;
        break;
      }
    }
  }
  if (!hasProgFile && sep === '=' && pos.length && /^\s*\{\s*print\s+\$1\s*;?\s*\}\s*$/.test(pos[0])) {
    return null;
  }
  return (hasProgFile ? pos : pos.slice(1)).filter((w) => !/^\w+=/.test(w));
}

function printerFiles(name, args) {
  if (SIMPLE_PRINTERS.has(name)) {
    const out = [];
    let opts = true;
    for (const a of args) {
      if (!opts) out.push(a);
      else if (a === '--') opts = false;
      else if (!a.startsWith('-')) out.push(a);
    }
    return out;
  }
  if (name === 'grep' || name === 'egrep' || name === 'fgrep' || name === 'rg') return grepFiles(args);
  if (name === 'sed') return sedFiles(args);
  if (name === 'awk' || name === 'gawk') return awkFiles(args);
  return null;
}

// Check bare `printenv` or bare `env` (no command to execute).
function isBareEnvDump(argv, prog) {
  if (prog.length === 0) {
    return argv.some((w) => !/^\w+=/.test(w) && baseExe(w) === 'env');
  }
  const name = baseExe(prog[0]);
  const args = prog.slice(1);
  if (name === 'printenv') {
    return args.filter((a) => a !== '--' && !a.startsWith('-')).length === 0;
  }
  if (name === 'env') {
    let i = 0;
    while (i < args.length && (args[i].startsWith('-') || /^\w+=/.test(args[i]))) {
      if (/^-(u|C|S|P)$/.test(args[i])) i += 2;
      else if (args[i] === '--') { i++; break; }
      else i++;
    }
    return i >= args.length;
  }
  return false;
}

// Check `docker inspect` without a --format/-f that excludes Env/Config/whole object.
const INSPECT_FIELDS = /\.Config\.(Cmd|Env|Entrypoint)\b|\.Args\b|\.Config\s*\}\}|\{\{\s*json\s+\.\s*\}\}|\{\{\s*\.\s*\}\}/;
const ENV_KEYS = /\{\{\s*range\s+\.Config\.Env\s*\}\}[\s\S]*?\{\{\s*end\s*\}\}/g;
const KEY_ONLY = /index\s*\(\s*split\s+\.\s+"="\s*\)\s*0/;
const RANGE = /\{\{-?\s*range\s+(?:\$\w+\s*(?:,\s*\$\w+\s*)?:=\s*)?(\.[\w.]+)\s*-?\}\}[\s\S]*?\{\{-?\s*end\s*-?\}\}/g;
const dropElements = (fmt) => fmt.replace(RANGE, (m, field) =>
  (/(Env|Cmd|Entrypoint|Args|Config)$/.test(field) ? m : m.replace(/\{\{-?\s*(?:json\s+|println\s+)?\.\s*-?\}\}/g, '')));
const MASKS = (w) => /^(sha256sum|shasum|sha1sum|md5sum|md5|b2sum|wc)$/.test(baseExe(w[0])) ||
  (baseExe(w[0]) === 'jq' && w.some((a) => a.includes('<val>')));
const DOCKER_VALUE = /^(-H|--host|-c|--context|--config|-l|--log-level)$/;

function inspectLeak(words) {
  const w = program(words);
  if (baseExe(w[0]) !== 'docker') return null;
  let i = 1;
  while (i < w.length && w[i].startsWith('-')) i += DOCKER_VALUE.test(w[i]) ? 2 : 1;
  const at = w[i] === 'inspect' ? i : /^(container|image)$/.test(w[i] || '') && w[i + 1] === 'inspect' ? i + 1 : -1;
  if (at < 0) return null;
  const rest = w.slice(at + 1);
  const k = rest.findIndex((a) => a === '--format' || a === '-f' || /^--format=/.test(a) || /^-f./.test(a));
  if (k < 0) return 'docker inspect (no --format)';
  const a = rest[k];
  const fmt = a.startsWith('--format=') ? a.slice(9) : a === '--format' || a === '-f' ? rest[k + 1] || '' : a.slice(2);
  const shown = dropElements(fmt.replace(ENV_KEYS, (m) => (KEY_ONLY.test(m) ? '' : m)));
  return INSPECT_FIELDS.test(shown) ? `docker inspect --format '${fmt.slice(0, 60)}'` : null;
}

// Lark chat/mail reads printed straight to conversation (exact behavior of lark-chat-secret-guard).
const IM_READ = /^\+(chat-messages-list|threads-messages-list|messages-mget|messages-search)$/;
const MAIL_READ = /^\+(message|messages|thread|triage|watch)$/;
const RAW_RESOURCE = /(^|\.)(messages|threads)$/;
const RAW_METHOD = /^(get|list|batch_get|mget)$/;

function stdoutToFile(words) {
  for (let i = 0; i < words.length; i++) {
    const m = /^(1?>>?)(.*)$/.exec(words[i]);
    if (!m) continue;
    const target = m[2] || words[i + 1] || '';
    if (target && !target.startsWith('__fd') && target !== '/dev/stderr' && target !== '/dev/stdout') return true;
  }
  return false;
}

function exposedLarkRead(command) {
  const all = commands(String(command || '').replace(/(\d?)>&(\d)/g, '$1>__fd$2').replace(/&>/g, '>'));
  for (let k = 0; k < all.length; k++) {
    const words = program(all[k]);
    if (baseExe(words[0]) !== 'lark-cli') continue;
    if (words.includes('--help') || words.includes('-h')) continue;
    const verb = words.find((w) => w.startsWith('+')) || '';
    const service = words.find((w) => w === 'im' || w === 'mail');
    const raw = service && words.some((w, i) => RAW_RESOURCE.test(w) && RAW_METHOD.test(words[i + 1] || ''));
    const reads = (service === 'im' && IM_READ.test(verb)) || (service === 'mail' && MAIL_READ.test(verb)) || raw;
    if (!reads) continue;
    const pipe = pipedInto(all, k);
    if (stdoutToFile(words) || (pipe.length && stdoutToFile(pipe[pipe.length - 1]))) continue;
    if (pipe.some((p) => p.some((w) => /redact-secrets/.test(w)))) continue;
    return words.join(' ');
  }
  return null;
}

function approved(command, transcript) {
  const m = APPROVAL.exec(command || '');
  if (!m || !transcript) return false;
  const quote = norm(m[1]);
  try {
    const texts = require('./lib/user-intent.cjs').userTexts(transcript);
    return texts.some((t) => norm(t).includes(quote));
  } catch { return false; }
}

function scanShellLeaks(command, cwd) {
  const leaks = [];
  const scan = (text, depth) => {
    const all = commands(text);
    for (let k = 0; k < all.length; k++) {
      const words = all[k];
      const { argv, stdinFiles } = splitRedirects(words);
      const prog = program(argv);
      const name = baseExe(prog[0]);
      const args = prog.slice(1);
      const files = printerFiles(name, args);
      if (files !== null && !dropsStdout(words)) {
        for (const f of [...files, ...stdinFiles]) if (isSecretPath(f)) leaks.push(f);
      }
      if (!dropsStdout(words) && isBareEnvDump(argv, prog)) {
        leaks.push(name === 'printenv' ? 'printenv' : 'env');
      }
      const insp = inspectLeak(words);
      if (insp && !dropsStdout(words) && !pipedInto(all, k).map(program).some(MASKS)) {
        leaks.push(insp);
      }
      const inner = innerScript(prog);
      if (inner !== null && depth < 3) scan(inner, depth + 1);
    }
  };
  scan(command, 0);
  for (const s of scriptsRun(command, cwd || process.cwd())) scan(s.text, 1);
  return [...new Set(leaks)];
}

function decide(data) {
  const tool = data.tool_name || '';
  const input = data.tool_input || {};

  if (tool === 'Read' || tool === 'Edit' || tool === 'MultiEdit') {
    const target = String(input.file_path || '');
    if (isSecretPath(target)) {
      return `secret-guard: reading ${target} via ${tool} would print a secret file into the conversation. ` +
        'Use the file without printing it (loader, `--env-file`, `test -f`, `grep -q|-c`, or list key names with `grep -o \'^[A-Z_]*=\'`).';
    }
    return '';
  }

  if (tool === 'Grep') {
    if ((input.output_mode || 'files_with_matches') === 'content' && (isSecretPath(input.path || '') || isSecretGlob(input.glob || ''))) {
      const target = isSecretPath(input.path || '') ? input.path : `glob "${input.glob}"`;
      return `secret-guard: Grep with output_mode "content" on ${target} would print secret values. ` +
        'Use `output_mode: "files_with_matches"` or exclude the file.';
    }
    return '';
  }

  if (tool !== 'Bash' && tool !== 'PowerShell') return '';
  const typed = String(input.command || '');
  const command = tool === 'PowerShell' ? typed.replace(/\\/g, '/') : typed.replace(/\\(?=[\w.~-])/g, '/');
  const leaks = scanShellLeaks(dropHeredocs(command), data.cwd);
  if (leaks.length && !approved(typed, data.transcript_path)) {
    return `secret-guard: this command would print secret values into the conversation (${leaks.join(', ')}). ` +
      'Use without printing (`--env-file`, `source`, `test -f`, `grep -q|-c`, `grep -o \'^[A-Z_]*=\'`, `${KEY:+x}`, `docker inspect --format \'{{.State.Status}}\'`). ' +
      'If the user explicitly asks to see a value, rerun with `# secret-ok: "<their exact words, 8+ chars>"`.';
  }
  return '';
}

module.exports = { isSecretPath, scanShellLeaks, exposedLarkRead, decide };
if (require.main !== module) return;

try {
  const data = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const why = decide(data);
  if (why) {
    process.stderr.write(`${why}\n`);
    process.exit(2);
  }
  const tool = data.tool_name || '';
  if (tool === 'Bash' || tool === 'PowerShell') {
    const command = String((data.tool_input || {}).command || '');
    if (exposedLarkRead(command)) {
      const { firstTime, again } = require('./lib/block-once.cjs');
      if (firstTime(data.session_id, 'secret-guard-lark', command)) {
        process.stderr.write(
          'secret-guard: this Lark chat/mail read prints text verbatim, where people paste tokens and passwords. ' +
          'Write it to a file in the scratchpad (`> <scratchpad>/msgs.json`), then read it through ' +
          '`node ~/.claude/scripts/redact-secrets.cjs < <file>`; or pipe the read into that script.' +
          again(data.session_id) + '\n'
        );
        process.exit(2);
      }
    }
  }
} catch (_) { /* fail open */ }
process.exit(0);
