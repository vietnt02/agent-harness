#!/usr/bin/env node
'use strict';
/**
 * paired-exec.cjs - run a command in a paired (or local) Orca terminal and print its full output,
 * paging `orca terminal read --limit 1000` from `oldestCursor` via `nextCursor` when `limited` is true.
 *
 * The command wrapper (`echo __PX_BEGIN_<nonce>__; <cmd>; echo __PX_END_<nonce>__ $?`) requires a POSIX
 * shell (`echo`, `$?`): `--shell` defaults to `git-bash` (pass `--shell default` to omit `--shell` on
 * macOS/Linux hosts, or `--shell <name>` for another shell).
 *
 * Usage:
 *   node paired-exec.cjs --environment <env> --worktree <selector> --command "<cmd>" [--shell <shell|default>] [--timeout <sec>] [--title <name>]
 */
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const POLL_MS = 2000;
const MAX_PAGES = 10000;
const USAGE = 'usage: node paired-exec.cjs --environment <env> --worktree <selector> --command "<cmd>" [--shell <shell|default>] [--timeout <seconds>] [--title <name>]\n';

function parseArgs(argv) {
  const out = { env: '', worktree: '', command: '', shell: 'git-bash', timeout: 600, title: '' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '-h' || k === '--help') { out.help = true; continue; }
    if (k === '--environment') { out.env = v || ''; i++; }
    else if (k === '--worktree') { out.worktree = v || ''; i++; }
    else if (k === '--command') { out.command = v ?? ''; i++; }
    else if (k === '--shell') { out.shell = v || ''; i++; }
    else if (k === '--timeout') { out.timeout = Number(v); i++; }
    else if (k === '--title') { out.title = v || ''; i++; }
    else { out.bad = k; }
  }
  return out;
}

function runOrca(args) {
  const bin = process.env.ORCA_BIN || 'orca';
  const opts = { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] };
  let raw;
  if (/\.(c?js|mjs)$/i.test(bin)) {
    raw = execFileSync(process.execPath, [bin, ...args], opts);
  } else if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    raw = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', bin, ...args], opts);
  } else {
    raw = execFileSync(bin, args, opts);
  }
  return JSON.parse(raw || '{}');
}

const normalizeTail = (tail) => (Array.isArray(tail) ? tail : []).map((l) => String(l).replace(/\r$/, ''));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) { process.stdout.write(USAGE); process.exit(0); }
  if (o.bad || !o.env || !o.worktree || !o.command || !(o.timeout > 0)) {
    process.stderr.write(USAGE);
    process.exit(2);
  }

  const nonce = crypto.randomBytes(6).toString('hex');
  // eval in a subshell: an `exit` or a trailing `# comment` in the command still reaches the END marker.
  const quoted = `'${o.command.replace(/'/g, "'\\''")}'`;
  const wrapped = `echo __PX_BEGIN_${nonce}__; ( eval ${quoted} ); echo __PX_END_${nonce}__ $?`;
  const envArgs = ['--environment', o.env];
  const createArgs = ['terminal', 'create', ...envArgs, '--worktree', o.worktree, '--command', wrapped, '--json'];
  if (o.shell && o.shell !== 'default') createArgs.push('--shell', o.shell);
  if (o.title) createArgs.push('--title', o.title);

  const created = runOrca(createArgs);
  const handle = created?.result?.terminal?.handle;
  if (!handle) {
    process.stderr.write('paired-exec: missing terminal handle from terminal create\n');
    process.exit(1);
  }

  const beginRe = new RegExp(`^__PX_BEGIN_${nonce}__$`);
  // Not anchored: output without a final newline puts the marker at the end of its last line.
  // The echoed command line holds `$?`, never digits, so it does not match.
  const endRe = new RegExp(`__PX_END_${nonce}__ (\\d+)$`);
  const deadline = Date.now() + o.timeout * 1000;

  let cursor = null;
  let lines = [];
  let wasTruncated = false;

  const readPage = (c) => {
    const a = ['terminal', 'read', ...envArgs, '--terminal', handle, '--json', '--limit', '1000'];
    if (c !== null) a.push('--cursor', c);
    return runOrca(a)?.result?.terminal || {};
  };

  for (;;) {
    let startCursor = cursor;
    if (cursor === null) {
      const t = readPage(null);
      if (t.truncated) wasTruncated = true;
      if (t.limited && t.oldestCursor != null) {
        startCursor = String(t.oldestCursor);
      } else {
        if (t.limited) wasTruncated = true; // older lines exist but no cursor reaches them
        lines = normalizeTail(t.tail);
        if (t.nextCursor != null) cursor = String(t.nextCursor);
        startCursor = null;
      }
    }

    if (startCursor !== null) {
      cursor = startCursor;
      for (let page = 0; page < MAX_PAGES; page++) {
        const t = readPage(cursor);
        if (t.truncated) wasTruncated = true;
        lines.push(...normalizeTail(t.tail));
        const next = t.nextCursor != null ? String(t.nextCursor) : null;
        const latest = t.latestCursor != null ? String(t.latestCursor) : null;
        const moved = next !== null && next !== cursor;
        if (next !== null) cursor = next;
        if (!t.limited || !moved || (latest !== null && next === latest)) break;
      }
    }

    let endIdx = -1;
    let exitCode = 0;
    for (let i = 0; i < lines.length; i++) {
      const m = endRe.exec(lines[i]);
      if (m) { endIdx = i; exitCode = Number(m[1]); break; }
    }

    if (endIdx >= 0) {
      let beginIdx = -1;
      for (let i = endIdx - 1; i >= 0; i--) {
        if (beginRe.test(lines[i])) { beginIdx = i; break; }
      }
      const body = beginIdx >= 0 ? lines.slice(beginIdx + 1, endIdx) : lines.slice(0, endIdx);
      const tail = lines[endIdx].slice(0, lines[endIdx].search(endRe));
      if (tail) body.push(tail);
      if (body.length) process.stdout.write(`${body.join('\n')}\n`);
      try { runOrca(['terminal', 'close', ...envArgs, '--terminal', handle, '--json']); } catch (_) { /* best effort */ }
      if (wasTruncated) {
        process.stderr.write('paired-exec: output cũ đã mất\n');
        process.exit(3);
      }
      process.exit(exitCode);
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      process.stderr.write(`paired-exec: timeout after ${o.timeout}s, terminal ${handle} left open\n`);
      process.exit(124);
    }
    await sleep(Math.min(POLL_MS, remaining));
  }
}

if (require.main === module) {
  main().catch((e) => {
    const msg = String(e.stderr || e.message || e).trim();
    process.stderr.write(`paired-exec: ${msg}\n`);
    process.exit(1);
  });
}

module.exports = { parseArgs };
