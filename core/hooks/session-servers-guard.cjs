#!/usr/bin/env node
/**
 * Mục đích: Khi kết thúc lượt (Stop), báo một lần nếu còn tiến trình do phiên này mở (gắn CLAUDE_CODE_SESSION_ID) vẫn đang nghe cổng TCP.
 * Giả định: Chạy trên macOS/Linux có `lsof` và `ps` đọc được biến môi trường tiến trình (Windows thoát 0 vì không đọc được env tiến trình khác).
 * Gỡ khi: Claude Code/Orca tự dọn toàn bộ tiến trình con và tiến trình `nohup` của phiên khi lượt kết thúc.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });

// Listening TCP sockets as pid -> {cmd, ports}, from `lsof -F` (p = pid, c = command, n = address).
function listeners() {
  let out = '';
  try { out = run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn']); } catch (_) { return new Map(); }
  const map = new Map();
  let pid = null;
  for (const line of out.split('\n')) {
    const [tag, value] = [line[0], line.slice(1)];
    if (tag === 'p') { pid = value; if (!map.has(pid)) map.set(pid, { cmd: '', ports: new Set() }); }
    else if (tag === 'c' && pid) map.get(pid).cmd = value;
    else if (tag === 'n' && pid) map.get(pid).ports.add(value.replace(/^.*:/, ''));
  }
  return map;
}

// True for a server a Bash call started itself: its parent is a shell, or it was orphaned to launchd
// once that shell exited (`nohup … &`). A server a running program spawned (a gate's app on a random
// port) has that program as parent and stops with it.
function startedByShell(pid) {
  try {
    const ppid = run('ps', ['-o', 'ppid=', '-p', pid]).trim();
    if (ppid === '1') return true;
    const parent = path.basename(run('ps', ['-o', 'comm=', '-p', ppid]).trim()).replace(/^-/, '');
    return ['zsh', 'bash', 'sh', 'nohup'].includes(parent);
  } catch (_) { return false; }
}

// Start time (ms) of the oldest Bash call of this session still running, or null: in `rows`
// (`{pid, ppid, start, args}` of every process), a `shell-snapshots` shell whose parent is the nearest
// `claude` ancestor of `self`, and that is not itself an ancestor of `self` (the hook's own chain).
function oldestBashTask(rows, self) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const chain = new Set();
  let claude = null;
  for (let r = byPid.get(self); r && !chain.has(r.pid); r = byPid.get(r.ppid)) {
    chain.add(r.pid);
    if (/(^|[\\/])claude(\s|$)/.test(r.args)) { claude = r.pid; break; }
  }
  if (!claude) return null;
  const starts = rows.filter((r) => r.ppid === claude && !chain.has(r.pid) && /shell-snapshots/.test(r.args)).map((r) => r.start);
  return starts.length ? Math.min(...starts) : null;
}

// Every process as {pid, ppid, start (ms), args}; `lstart` is the fixed `Wed Nov 18 16:14:03 2026`.
function processTable() {
  return run('ps', ['-ax', '-o', 'pid=,ppid=,lstart=,args=']).split('\n')
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/))
    .filter(Boolean).map((m) => ({ pid: m[1], ppid: m[2], start: Date.parse(m[3]), args: m[4] }));
}

module.exports = { oldestBashTask };
if (require.main !== module || process.platform === 'win32') return;

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { session_id: session } = JSON.parse(raw);
    if (!session) process.exit(0);
    const store = path.join(os.tmpdir(), 'session-servers-guard', `${session}.json`);
    let seen = [];
    try { seen = JSON.parse(fs.readFileSync(store, 'utf8')); } catch (_) { /* first send-back */ }
    const found = [];
    const escaped = String(session).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mark = new RegExp(`(?:^|\\s)CLAUDE_CODE_SESSION_ID=${escaped}(?:\\s|$)`);
    for (const [pid, { cmd, ports }] of listeners()) {
      let env = '';
      try { env = run('ps', ['eww', '-o', 'command=', '-p', pid]); } catch (_) { continue; }
      if (!mark.test(env) || !startedByShell(pid)) continue;
      let key = pid;
      let start = NaN;
      try {
        const lstart = run('ps', ['-o', 'lstart=', '-p', pid]).trim();
        key = `${pid}@${lstart}`;
        start = Date.parse(lstart);
      } catch (_) { /* pid only */ }
      if (seen.includes(key)) continue;
      const args = env.split(/\s+\w+=/)[0].trim().slice(0, 120);
      found.push({ key, start, line: `pid ${pid} (${cmd}) cổng ${[...ports].join(',')}: ${args}` });
    }
    if (!found.length) process.exit(0);
    let since = null;
    try { since = oldestBashTask(processTable(), String(process.pid)); } catch (_) { /* report all */ }
    // A listener started once a background call was running may be that call's: the next Stop checks it.
    const due = since === null ? found : found.filter((f) => !(f.start >= since));
    if (!due.length) process.exit(0);
    const fresh = due.map((f) => f.key);
    const ours = due.map((f) => f.line);
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.writeFileSync(store, JSON.stringify([...seen, ...fresh]));
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: 'session-servers-guard: phiên này còn tiến trình đang nghe cổng:\n' +
        ours.map((l) => `- ${l}`).join('\n') +
        '\nBật để kiểm thì tắt ngay (kill <pid>) rồi kết thúc lượt. Chỉ giữ khi user đã bảo giữ, hoặc đó là app user đang chạy trước khối mà Claude vừa bật lại; nói rõ trong câu trả lời.',
    }));
  } catch (_) { /* fail-open */ }
  process.exit(0);
});
