'use strict';
/**
 * plan-file.cjs - a plan is `~/.claude/plans/<slug>/<name>.html` (ntv-autopilot templates/plan.html); a file of
 * any other kind there is no plan. Every hook reads a plan through `planText`, which gives the markdown text: the
 * front matter block (`---` … `---`), then the body with `#`/`##` headings, `- `/`N. ` list items (nested
 * ones indented three spaces) and `Label:` lines, which lib/artifact-lint.cjs and the other readers parse.
 *
 * An HTML plan keeps its front matter as text in a comment that opens the file (`<!--\n---\n…\n---\n-->`).
 * Its body converts by tag, never by wording: h1/h2 open `# `/`## ` lines; any other block element (p, div,
 * h3–h6, section, figure, details, br) ends a line; an `li` is one item, its first line carrying the marker,
 * the lines of a block inside it (a detail `div`) indented under it; `code` keeps its backticks; a table row is one item: the first
 * cell, then ` · <header>: <cell>` for each other cell, the header's first letter lowered, so a risk table
 * headed `Rủi ro | Chặn bằng | Tầng | Ai kiểm` reads as the `- <risk> · chặn bằng: … · tầng: … · ai kiểm: …`
 * line. Script, style, svg, textarea, template and other comments give no text.
 */
const PLAN_EXT = /\.html$/i;
// A shell command shaped to write a file (a redirect, tee, sed -i, cp, mv, rm, a script runner): the shape
// every hook uses to tell a plan write from a read that only names the plan (`date; f=<plan>; head "$f"`).
const SHELL_WRITES = /[^>&2]>{1,2}\s*[^&\s]|\btee\b|\bsed\s+-i|\b(?:cp|mv|rm|python3?|perl|ruby)\b|\bnode\s+-e/;
const shellWrites = (command) => SHELL_WRITES.test(` ${String(command || '')}`);
const isHtml = (file) => /\.html$/i.test(String(file || ''));
const isPlanName = (file) => PLAN_EXT.test(String(file || ''));

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rarr: '→', middot: '·', hellip: '…' };
function decode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED, e.toLowerCase()) ? NAMED[e.toLowerCase()] : m;
  });
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'figure', 'figcaption',
  'details', 'summary', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'hr', 'dl', 'dt', 'dd', 'body', 'html']);
const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const clean = (s) => s.replace(/\s+/g, ' ').trim();

// The front matter of an HTML plan (the `---` block inside the comment that opens it) and the rest.
function splitHtml(html) {
  const src = String(html || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = src.match(/^\s*<!--\s*\n(---\n[\s\S]*?\n---)\s*\n?\s*-->/);
  return m ? { front: m[1], body: src.slice(m[0].length) } : { front: '', body: src };
}

function htmlBodyText(html) {
  const s = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|svg|textarea|template|noscript|head)\b[\s\S]*?<\/\1\s*>/gi, '');
  const out = [];
  let cur = '';
  let heading = '';
  const lists = []; // { ordered, n }
  const items = []; // { indent, marker, first }
  let table = null; // { head: [], row: [], cell: null, isHead }
  let quote = 0; // blockquote depth: its lines read as `> ` lines, one passage each, as in markdown
  const write = (text) => { if (table && table.cell !== null) table.cell += text; else cur += text; };
  const flush = () => {
    const t = clean(cur);
    cur = '';
    if (!t) return;
    const it = items[items.length - 1];
    if (it) {
      out.push(it.first ? `${it.indent}${it.marker}${t}` : `${it.indent}   ${t}`);
      it.first = false;
    } else out.push(`${quote ? '> ' : ''}${heading}${t}`);
  };
  for (const tok of s.split(/(<[^>]*>)/)) {
    if (!tok) continue;
    if (tok[0] !== '<') { write(decode(tok)); continue; }
    if (/^<[!?]/.test(tok)) continue;
    const m = tok.match(/^<(\/?)([a-zA-Z][\w-]*)([^>]*)>$/);
    if (!m) { write(decode(tok)); continue; }
    const close = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrs = m[3];
    if (tag === 'ul' || tag === 'ol') {
      flush();
      if (close) lists.pop();
      else {
        const start = Number((attrs.match(/\bstart\s*=\s*["']?(\d+)/i) || [])[1] || 1);
        lists.push({ ordered: tag === 'ol', n: start - 1 });
      }
      continue;
    }
    if (tag === 'li') {
      flush();
      if (close) { items.pop(); continue; }
      const list = lists[lists.length - 1] || { ordered: false, n: 0 };
      const value = (attrs.match(/\bvalue\s*=\s*["']?(\d+)/i) || [])[1];
      list.n = value ? Number(value) : list.n + 1;
      const parent = items[items.length - 1];
      items.push({ indent: parent ? `${parent.indent}   ` : '', marker: list.ordered ? `${list.n}. ` : '- ', first: true });
      continue;
    }
    if (tag === 'table') { flush(); table = close ? null : { head: [], row: [], cell: null, isHead: false }; continue; }
    if (table && tag === 'tr') {
      if (!close) { table.row = []; table.isHead = false; continue; }
      const cells = table.row.map(clean);
      if (table.isHead && !table.head.length) table.head = cells;
      else if (cells.some(Boolean)) {
        const rest = cells.slice(1).map((c, k) => {
          if (!c) return '';
          const h = clean(table.head[k + 1] || '');
          return h ? ` · ${lowerFirst(h)}: ${c}` : ` · ${c}`;
        }).join('');
        cur = `${cells[0]}${rest}`;
        items.push({ indent: items.length ? `${items[items.length - 1].indent}   ` : '', marker: '- ', first: true });
        flush();
        items.pop();
      }
      continue;
    }
    if (table && (tag === 'td' || tag === 'th')) {
      if (close) { if (table.cell !== null) table.row.push(table.cell); table.cell = null; } else { table.cell = ''; if (tag === 'th') table.isHead = true; }
      continue;
    }
    if (BLOCK.has(tag)) {
      // Inside a table cell a block tag (br, p, div) only separates words.
      if (table && table.cell !== null) { table.cell += ' '; continue; }
      flush();
      // A blockquote is one passage (a message draft): a blank line ends it, so two drafts never run together.
      if (tag === 'blockquote') { quote = Math.max(0, quote + (close ? -1 : 1)); if (close && !quote) out.push(''); continue; }
      if (tag === 'h1' || tag === 'h2') heading = close ? '' : (tag === 'h1' ? '# ' : '## ');
      continue;
    }
    // `code` keeps its backticks, as in markdown (readers take paths and commands from them); other inline
    // tags (b, span, a, img …) give their text only.
    if (tag === 'code') write('`');
  }
  flush();
  return out.join('\n');
}

// The text every hook reads, for a plan of either form: markdown as it is; HTML converted.
function planText(raw, file) {
  if (!isHtml(file)) return String(raw || '');
  const { front, body } = splitHtml(raw);
  const text = htmlBodyText(body);
  return front ? `${front}\n${text}\n` : `${text}\n`;
}

// The page kit (core/scripts/plan-kit) beside an HTML plan, as real files in `<plan folder>/.plan-kit/`: Orca's
// browser loads a `file:` page's styles, scripts and images only from its own folder or one under it, never from
// a parent folder nor through a symlink, so the plan links `.plan-kit/plan.css` and this keeps that copy equal to
// the kit (written only when it differs). Returns the files written.
const fs = require('fs');
const path = require('path');
const KIT = path.join(__dirname, '..', '..', 'scripts', 'plan-kit');
function ensureKit(planFile, kitDir = KIT) {
  const dest = path.join(path.dirname(planFile), '.plan-kit');
  const written = [];
  for (const name of fs.readdirSync(kitDir)) {
    const src = fs.readFileSync(path.join(kitDir, name));
    const to = path.join(dest, name);
    let same = false;
    // A symlink there is never kept, even to the kit itself: Orca's browser does not load through it.
    try { same = !fs.lstatSync(to).isSymbolicLink() && fs.readFileSync(to).equals(src); } catch { /* not there yet */ }
    if (same) continue;
    fs.mkdirSync(dest, { recursive: true });
    const tmp = `${to}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, src);
    fs.renameSync(tmp, to);
    written.push(to);
  }
  return written;
}

module.exports = { isHtml, isPlanName, planText, htmlBodyText, splitHtml, ensureKit, PLAN_EXT, shellWrites };
