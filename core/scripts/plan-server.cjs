#!/usr/bin/env node
'use strict';
/**
 * Mục đích: Cho user đọc và trả lời một trang plan bằng link http (cả từ máy khác), rồi đưa câu trả lời về phiên đang chờ.
 * Giả định: Agent mở hai lệnh nền: `serve` giữ trang, `wait` thoát khi user gửi (nền tảng báo phiên khi lệnh nền thoát).
 * Gỡ khi: Orca hay Claude Code có sẵn trang duyệt plan mở được từ máy khác và trả câu trả lời về phiên.
 *
 *   node plan-server.cjs serve <plan.html> [--host <ip>] [--allow <ip,ip>]
 *   node plan-server.cjs wait  <plan.html>
 *
 * --host: địa chỉ nghe, mặc định 127.0.0.1. --allow: các máy được gửi câu trả lời; mặc định chỉ máy này khi nghe ở
 * 127.0.0.1, còn khi nghe ở địa chỉ khác thì không máy nào (trang vẫn đọc được). Bật lại cùng plan ra đúng link cũ.
 * Công tắc Chạy để lại một dấu (`run`) cho đúng bản plan user đang xem, sống một giờ, tin sau không bật Chạy thì xoá nó;
 * hook `plan-run-answer.cjs` đọc dấu đó.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const { readPlan } = require('../hooks/lib/plan-file.cjs');

const KIT = path.join(__dirname, 'plan-kit');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
};
const MAX_BODY = 20000;
const WAITING_MS = 5000;
const RUN_MS = 60 * 60 * 1000;
const STALE = 'Plan đã đổi, hay đã quá một giờ, sau khi bạn bấm Chạy: xem lại rồi bấm lần nữa';
const TAKEN_BACK = 'Bạn nhắn thêm nên lần bấm Chạy trước đã huỷ: khi ổn thì bấm Chạy lần nữa';

const plain = (ip) => String(ip || '').replace(/^::ffff:/, '');
const isLoopback = (ip) => ip === '::1' || /^127\./.test(ip);

// Files shared by `serve` and `wait` of one plan, outside the plan folder so nothing there is served.
function stateOf(plan) {
  const real = fs.realpathSync(plan);
  const id = crypto.createHash('sha256').update(process.platform === 'win32' ? real.toLowerCase() : real).digest('hex').slice(0, 16);
  const dir = path.join(os.tmpdir(), `plan-server-${os.userInfo().username}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = (ext) => path.join(dir, `${id}.${ext}`);
  return { real, meta: f('json'), inbox: f('inbox'), waiting: f('waiting'), run: f('run'), notice: f('notice'), withdrawn: f('withdrawn') };
}
// The bytes the user reads name the version, so an approval is always for the text on their screen.
const versionOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 24);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const drop = (f) => { try { fs.unlinkSync(f); } catch { /* not there */ } };

// The user's last click on the Run switch: null when there is none, it is an hour old, or the plan changed after it (the
// page then says to click again).
function peekRun(st) {
  let run;
  try { run = JSON.parse(read(st.run)); } catch { return null; }
  if (run.version === versionOf(fs.readFileSync(st.real)) && Date.now() - Date.parse(run.at) < RUN_MS) return run;
  withdraw(st, STALE);
  return null;
}
// The page tells the user; the hook tells the agent, once (`takeWithdrawn`).
function withdraw(st, why) {
  drop(st.run);
  fs.writeFileSync(st.notice, why);
  fs.writeFileSync(st.withdrawn, '');
}
function takeWithdrawn(plan) {
  const { withdrawn } = stateOf(plan);
  const was = fs.existsSync(withdrawn);
  drop(withdrawn);
  return was;
}
function takeRun(plan, stillWanted = () => true) {
  const st = stateOf(plan);
  const run = peekRun(st);
  if (!run) return null;
  drop(st.run);
  return stillWanted(run) ? run : null;
}
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

// The file a request path may read: the plan, its kit (from the harness), or a file under `<plan name>.files/`.
function fileFor(real, rel) {
  if (rel === path.basename(real)) return real;
  if (/^\.plan-kit\/[\w.-]+$/.test(rel)) return path.join(KIT, rel.slice('.plan-kit/'.length));
  const assets = `${path.basename(real, path.extname(real))}.files`;
  if (!rel.startsWith(`${assets}/`)) return null;
  const root = path.join(path.dirname(real), assets);
  try {
    const f = fs.realpathSync(path.join(root, rel.slice(assets.length + 1)));
    return f.startsWith(fs.realpathSync(root) + path.sep) ? f : null;
  } catch { return null; }
}

function handler(st, key, allow, origin) {
  const { real, inbox, waiting, run, notice, withdrawn } = st;
  const mayAnswer = (req) => { const ip = plain(req.socket.remoteAddress); return allow.has(ip) || (allow.has('127.0.0.1') && isLoopback(ip)); };
  // A plan moved or deleted while its page is open is a 404, not the end of the server.
  const safely = (res, f) => { try { return f(); } catch { if (!res.headersSent) res.writeHead(404); return res.end(); } };
  return (req, res) => safely(res, () => {
    const end = (code, body, type) => {
      res.writeHead(code, { 'cache-control': 'no-store', 'referrer-policy': 'same-origin', ...(type ? { 'content-type': type } : {}) });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const json = (code, o) => end(code, JSON.stringify(o), 'application/json');
    // A page of another site that resolves its name to this address carries its own Host.
    if (`http://${req.headers.host}` !== origin) return end(404);
    let p;
    try { p = decodeURIComponent(new URL(req.url, origin).pathname); } catch { return end(404); }
    if (!p.startsWith(`/${key}/`)) return end(404);
    const rel = p.slice(key.length + 2);
    if (rel === 'state' && req.method === 'GET') {
      return json(200, { version: versionOf(fs.readFileSync(real)), notice: read(notice), waiting: Date.now() - mtime(waiting) < WAITING_MS, unread: fs.existsSync(inbox), mayAnswer: mayAnswer(req), from: plain(req.socket.remoteAddress) });
    }
    if (rel === 'send' && req.method === 'POST') {
      if (req.headers.origin !== origin || !/^application\/json\b/.test(req.headers['content-type'] || '')) return end(404);
      if (!mayAnswer(req)) return json(403, { error: 'Máy này không được khai để trả lời plan' });
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (c) => { raw += c; if (raw.length > MAX_BODY) req.destroy(); });
      req.on('end', () => safely(res, () => {
        let m;
        try { m = JSON.parse(raw); } catch { return json(400, { error: 'Tin gửi hỏng' }); }
        if (!m || typeof m !== 'object') return json(400, { error: 'Tin gửi hỏng' });
        const text = typeof m.text === 'string' ? m.text.trim() : '';
        if (!text && m.run !== true) return json(400, { error: 'Chưa có gì để gửi' });
        // The user answers the version on their screen; a newer one has to be read first.
        const now = fs.readFileSync(real);
        if (m.version !== versionOf(now)) return json(409, { error: 'Chưa gửi: plan vừa đổi, đọc lại rồi bấm gửi lần nữa' });
        // The last word counts: a later message without Run takes an earlier click back.
        drop(notice);
        drop(withdrawn);
        if (m.run !== true && fs.existsSync(run)) withdraw(st, TAKEN_BACK);
        const said = { text, run: m.run === true, from: plain(req.socket.remoteAddress), at: new Date().toISOString() };
        if (said.run) {
          if (readPlan(now.toString('utf8')).front.status !== 'draft') return json(409, { error: 'Plan này đã được duyệt rồi' });
          fs.writeFileSync(run, JSON.stringify({ version: m.version, from: said.from, at: said.at }), { mode: 0o600 });
        }
        fs.appendFileSync(inbox, `${JSON.stringify(said)}\n`, { mode: 0o600 });
        return json(200, { ok: true });
      }));
      return undefined;
    }
    if (!['GET', 'HEAD'].includes(req.method)) return end(404);
    const file = fileFor(real, rel);
    const type = file && TYPES[path.extname(file).toLowerCase()];
    if (!type) return end(404);
    let body;
    try { body = fs.readFileSync(file); } catch { return end(404); }
    if (file === real) {
      res.setHeader('last-modified', new Date(mtime(real)).toUTCString());
      body = Buffer.concat([body, Buffer.from(`\n<meta name="plan-version" content="${versionOf(body)}">\n`)]);
    }
    return end(200, body, type);
  });
}

function serve(plan, host, allow) {
  const st = stateOf(plan);
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(st.meta, 'utf8')); } catch { /* first run */ }
  const key = saved.key || crypto.randomBytes(12).toString('base64url');
  const listen = (port) => {
    const server = http.createServer();
    server.on('error', (e) => {
      if (e.code !== 'EADDRINUSE' || !port) { console.error(e.message); process.exit(1); }
      // Our own server of this plan answers `state` under the saved key; anything else on the port gives a new link.
      const probe = http.get(`${saved.url.slice(0, saved.url.lastIndexOf('/'))}/state`, { timeout: 2000 }, (res) => {
        res.resume();
        if (res.statusCode !== 200) return listen(0);
        console.error(`Plan này đang được một lệnh serve khác giữ: ${saved.url}`);
        return process.exit(1);
      });
      probe.on('timeout', () => probe.destroy(new Error('timeout')));
      probe.on('error', () => listen(0));
    });
    server.listen(port, host, () => {
      const at = `${net.isIPv6(host) ? `[${host}]` : host}:${server.address().port}`;
      const origin = `http://${at}`;
      server.on('request', handler(st, key, new Set(allow), origin));
      const url = `${origin}/${key}/${encodeURIComponent(path.basename(st.real))}`;
      fs.writeFileSync(st.meta, JSON.stringify({ key, port: server.address().port, url }), { mode: 0o600 });
      console.log(url);
      if (!allow.length) console.log('Chưa máy nào được gửi câu trả lời: thêm --allow <ip>');
    });
  };
  listen(saved.port || 0);
}

function wait(plan) {
  const st = stateOf(plan);
  const taken = `${st.inbox}.${process.pid}`;
  const me = String(process.pid);
  // The newest `wait` takes the answers: one left by a dead session must not swallow them.
  fs.writeFileSync(st.waiting, me);
  const tick = () => {
    if (read(st.waiting) !== me && fs.existsSync(st.waiting)) { console.log('Một lệnh wait mới hơn đã nhận plan này'); process.exit(3); }
    fs.writeFileSync(st.waiting, me);
    try { fs.renameSync(st.inbox, taken); } catch { return; }
    const got = fs.readFileSync(taken, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    fs.unlinkSync(taken);
    drop(st.waiting);
    console.log(`PLAN: ${st.real}`);
    for (const m of got) console.log(`${m.run ? 'BẬT CÔNG TẮC CHẠY' : 'TRẢ LỜI'} (từ ${m.from}, ${m.at}):\n${m.text || '(không ghi gì thêm)'}`);
    if (!got.some((m) => m.run)) process.exit(0);
    if (!got[got.length - 1].run) console.log('\nTin sau cùng không bật Chạy: chưa được duyệt.');
    else if (!fs.existsSync(st.run) && !read(st.notice)) console.log('\nCú bấm Chạy này đã được nhận trước đó.');
    else if (!peekRun(st)) console.log('\nPlan đã đổi sau cú bấm Chạy: chưa được duyệt. Trang đã báo user bấm lại; chạy lại `wait`, không hỏi trong chat.');
    else console.log(`\nTrước khi sửa plan, gọi AskUserQuestion một câu "Chạy plan ${path.basename(st.real)}?" (Chạy / Chưa): hook điền lựa chọn user đã bấm trên trang.`);
    process.exit(0);
  };
  tick();
  setInterval(tick, 500);
}

module.exports = { fileFor, stateOf, takeRun, takeWithdrawn };

if (require.main === module) {
  const [cmd, plan, ...rest] = process.argv.slice(2);
  const opt = (name) => { const i = rest.indexOf(name); return i < 0 ? '' : rest[i + 1] || ''; };
  if (!['serve', 'wait'].includes(cmd) || !plan || !/\.html$/i.test(plan) || !fs.existsSync(plan)) {
    console.error('Dùng: plan-server.cjs serve <plan.html> [--host <ip>] [--allow <ip,ip>] | wait <plan.html>');
    process.exit(2);
  }
  if (cmd === 'wait') wait(plan);
  else {
    const host = (opt('--host') || '127.0.0.1').replace(/^localhost$/i, '127.0.0.1');
    if (!net.isIP(host) || ['0.0.0.0', '::'].includes(host)) {
      console.error('--host là một địa chỉ IP cụ thể của máy này');
      process.exit(2);
    }
    const allow = opt('--allow').split(',').map((s) => s.trim()).filter(Boolean);
    serve(plan, host, allow.length || !isLoopback(host) ? allow : ['127.0.0.1']);
  }
}
