'use strict';
/**
 * plan-file.cjs - Đọc file plan HTML (~/.claude/plans/<cwd-slug>/*.html).
 * Đọc các dấu máy đọc được:
 * - front matter trong comment mở đầu file (`<!--\n---\n...\n---\n-->`): status, session, approved
 * - phần tử có `data-tier="C"` và data-command (lệnh đã trình cho bước đó)
 * - thuộc tính `data-force-push="<nhánh>"`
 * - `<blockquote data-send="<nơi gửi>">` (chữ tin sẽ gửi, nguyên văn)
 * Bỏ qua mọi chữ trong comment, script, style, svg, textarea, template, noscript, head.
 * Không đọc plan `.md` cũ, không đọc nhãn hay tiêu đề.
 */
const fs = require('fs');
const path = require('path');

const PLAN_EXT = /\.html$/i;
const SHELL_WRITES = /[^>&2]>{1,2}\s*[^&\s]|\btee\b|\bsed\s+-i|\b(?:cp|mv|rm|python3?|perl|ruby)\b|\bnode\s+-e/;
const shellWrites = (command) => SHELL_WRITES.test(` ${String(command || '')}`);
const isPlanName = (file) => PLAN_EXT.test(String(file || ''));

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', rarr: '→', middot: '·', hellip: '…',
};
function decode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED, e.toLowerCase()) ? NAMED[e.toLowerCase()] : m;
  });
}

function parseFrontMatter(raw) {
  const src = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = src.match(/^\s*<!--\s*\n---\n([\s\S]*?)\n---\s*\n?\s*-->/);
  const front = { status: '', session: '', approved: '' };
  if (!m) return { front, body: src };
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(status|session|approved):\s*(.*)$/);
    if (kv) front[kv[1]] = kv[2].trim();
  }
  return { front, body: src.slice(m[0].length) };
}

function stripIgnored(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|svg|textarea|template|noscript|head)\b[\s\S]*?<\/\1\s*>/gi, '');
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const ATTR_RE = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const TAG_RE = /<(\/?)([a-zA-Z][\w-]*)(\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*(\/?)>/g;

function parseAttrs(raw) {
  const attrs = Object.create(null);
  if (!raw) return attrs;
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(raw))) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decode(val);
  }
  return attrs;
}

function htmlToText(fragment, preserveLines = false) {
  let s = String(fragment || '');
  if (preserveLines) {
    s = s.replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|pre|blockquote)>/gi, '\n')
      .replace(/<[^>]*>/g, '');
    return decode(s).split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');
  }
  s = s.replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|tr|td|th|h[1-6]|pre|blockquote)>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  return decode(s).replace(/\s+/g, ' ').trim();
}

// Find the raw inner HTML starting right after the opening tag at `afterOpen` for `tagName`.
function findInnerHtml(src, tagName, afterOpen) {
  const re = new RegExp(`<(\\/?)${tagName}\\b(?:[^>"']|"[^"]*"|'[^']*')*\\/?>`, 'gi');
  re.lastIndex = afterOpen;
  let depth = 1;
  let m;
  while ((m = re.exec(src))) {
    const isSelf = m[0].endsWith('/>');
    if (m[1] === '/') {
      depth--;
      if (depth === 0) return src.slice(afterOpen, m.index);
    } else if (!isSelf && !VOID_TAGS.has(tagName)) {
      depth++;
    }
  }
  return src.slice(afterOpen);
}

function readPlan(html) {
  const { front, body } = parseFrontMatter(html);
  const clean = stripIgnored(body);
  const tierC = [];
  const commands = [];
  const forcePush = [];
  const sends = [];

  let m;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(clean))) {
    const isClose = m[1] === '/';
    if (isClose) continue;
    const tag = m[2].toLowerCase();
    const selfClosing = m[4] === '/' || VOID_TAGS.has(tag);
    const attrs = parseAttrs(m[3]);
    const afterOpen = m.index + m[0].length;

    if (Object.prototype.hasOwnProperty.call(attrs, 'data-force-push')) {
      for (const br of attrs['data-force-push'].split(/[\s,]+/).filter(Boolean)) {
        forcePush.push(br);
      }
    }

    if (Object.prototype.hasOwnProperty.call(attrs, 'data-tier') && attrs['data-tier'].trim().toUpperCase() === 'C') {
      const inner = selfClosing ? '' : findInnerHtml(clean, tag, afterOpen);
      const text = htmlToText(inner, false);
      if (text) {
        tierC.push(text);
        if (attrs['data-command']?.trim()) commands.push(attrs['data-command'].trim());
      }
    }

    if (tag === 'blockquote' && Object.prototype.hasOwnProperty.call(attrs, 'data-send')) {
      const inner = selfClosing ? '' : findInnerHtml(clean, tag, afterOpen);
      const text = htmlToText(inner, true);
      if (text) sends.push({ to: attrs['data-send'].trim(), text });
    }
  }

  return { front, tierC, commands, forcePush, sends };
}

// Copy core/scripts/plan-kit into `<planDir>/.plan-kit/` when missing or changed.
const KIT = path.join(__dirname, '..', '..', 'scripts', 'plan-kit');
function ensureKit(planFile, kitDir = KIT) {
  const dest = path.join(path.dirname(planFile), '.plan-kit');
  const written = [];
  for (const name of fs.readdirSync(kitDir)) {
    const src = path.join(kitDir, name);
    const to = path.join(dest, name);
    const content = fs.readFileSync(src);
    let same = false;
    try { same = !fs.lstatSync(to).isSymbolicLink() && fs.readFileSync(to).equals(content); } catch { /* not there yet */ }
    if (same) continue;
    fs.mkdirSync(dest, { recursive: true });
    const tmp = `${to}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, to);
    written.push(to);
  }
  return written;
}

module.exports = { readPlan, isPlanName, ensureKit, shellWrites, PLAN_EXT };
