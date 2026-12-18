#!/usr/bin/env node
'use strict';
/**
 * view.cjs: renders a diff of docs and skills as one static HTML page for the user to read, on a phone or
 * a desktop. The page is generated, never edited, and never committed. (A plan is its own HTML page:
 * ntv-autopilot templates/plan.html.)
 *
 *   view diff --base <ref> [--head <ref>] [--repo <dir>] [--summary-file <f>] [--out-dir <dir>] -- <paths...>
 *   view diff --old <file> --new <file> [--summary-file <f>] [--out-dir <dir>]
 *
 * Prints the page's path, its file:// URL and its size. Opens nothing: the agent shows it in an Orca browser tab
 * split right of the chat, never inline in the chat.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { execFileSync } = require('child_process');

const VERSION = '1';
const MAX_BYTES = 480 * 1024;

// ---------- text helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (t) => String(t || '').normalize('NFC').replace(/\r\n?/g, '\n');
const hash4 = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 4);

// Inline markdown: `code`, **bold**, [text](http…), bare http links. Everything else is escaped text.
function inline(s) {
  const out = [];
  // A markdown link shows its text; it links only for http(s) and file targets.
  const re = /(`+)([\s\S]*?)\1|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    out.push(esc(s.slice(last, m.index)));
    if (m[1]) out.push(`<code>${esc(m[2])}</code>`);
    else if (m[3]) out.push(`<b>${inline(m[3])}</b>`);
    else if (m[4]) out.push(/^(https?|file):/i.test(m[5]) ? `<a href="${esc(m[5])}">${inline(m[4])}</a>` : inline(m[4]));
    else out.push(`<a href="${esc(m[6])}">${esc(m[6])}</a>`);
    last = re.lastIndex;
  }
  out.push(esc(s.slice(last)));
  return out.join('');
}

const splitRow = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);

// Block markdown: paragraphs, lists (nested by indent), tables (cards on a phone), fences, ### headings.
function blocks(md) {
  const lines = norm(md).split('\n');
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    const fence = l.match(/^\s*(```+|~~~+)\s*([\w-]*)/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      html.push(fence[2] === 'flow' ? flow(body) : `<pre class="code">${esc(body.join('\n'))}</pre>`);
      continue;
    }
    const h = l.match(/^(#{3,6})\s+(.*)$/);
    if (h) { html.push(`<h4>${inline(h[2])}</h4>`); i++; continue; }
    if (/^\s*\|/.test(l) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(l);
      const rows = [];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(splitRow(lines[i++]));
      html.push(`<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
        rows.map((r) => `<tr>${r.map((c, k) => `<td data-label="${esc(head[k] || '')}">${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(l)) {
      const items = [];
      const base = l.match(/^\s*/)[0].length;
      const ordered = /^\s*\d/.test(l);
      while (i < lines.length && lines[i].trim()) {
        const cur = lines[i];
        const ind = cur.match(/^\s*/)[0].length;
        const m = cur.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/);
        if (m && ind <= base) items.push({ n: m[1], text: m[2], sub: [] });
        else if (items.length) items[items.length - 1].sub.push(cur.slice(Math.min(ind, base + 2)));
        else break;
        i++;
      }
      html.push(`<${ordered ? 'ol' : 'ul'} class="md">${items.map((it) => `<li${it.n ? ` value="${esc(it.n)}"` : ''}>${inline(it.text)}${
        it.sub.length ? blocks(it.sub.join('\n')) : ''}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i]) && !/^\s*(```|~~~|#{3,6}\s)/.test(lines[i])
      && !(/^\s*\|/.test(lines[i]) && i + 1 < lines.length && isTableSep(lines[i + 1]))) para.push(lines[i++]);
    html.push(`<p>${para.map(labelled).join('<br>')}</p>`);
  }
  return html.join('\n');
}

// A paragraph line opening with a short label ("Chi phí: …") shows the label in bold.
function labelled(line) {
  const m = line.match(/^(\p{Lu}[\p{L} ]{1,30}):\s+(.*)$/u);
  return m ? `<b>${esc(m[1])}:</b> ${inline(m[2])}` : inline(line);
}

// A ```flow block: one lane a line, `<lane>: A -> B -> C`; a node starting with ✓ is done, with ! is tier C.
function flow(lines) {
  const lanes = lines.filter((l) => l.trim()).map((l) => {
    const m = l.match(/^\s*([^:>]{1,40}?):\s+(.*)$/);
    const name = m ? m[1] : '';
    const nodes = (m && name ? m[2] : l).split('->').map((n) => n.trim()).filter(Boolean);
    return { name, nodes };
  });
  return `<div class="lanes">${lanes.map((ln) => `<div class="lane">${ln.name ? `<div class="lane-name">${inline(ln.name)}</div>` : ''}<ol class="steps">${
    ln.nodes.map((n) => {
      const cls = n.startsWith('✓') ? 'ok' : n.startsWith('!') ? 'c' : '';
      return `<li class="${cls}">${inline(n.replace(/^[✓!]\s*/, ''))}</li>`;
    }).join('')}</ol></div>`).join('')}</div>`;
}

// ---------- diff ----------
function lcsPairs(a, b) {
  // Common prefix/suffix trimmed, then an LCS table on the middle: [[i, j], ...] of equal items.
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const A = a.slice(s, a.length - e);
  const B = b.slice(s, b.length - e);
  const pairs = [];
  for (let k = 0; k < s; k++) pairs.push([k, k]);
  if (A.length && B.length) {
    const w = B.length + 1;
    const dp = new Uint32Array((A.length + 1) * w);
    for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) {
      dp[i * w + j] = A[i] === B[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < A.length && j < B.length) {
      if (A[i] === B[j]) { pairs.push([s + i, s + j]); i++; j++; } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++; else j++;
    }
  }
  for (let k = 0; k < e; k++) pairs.push([a.length - e + k, b.length - e + k]);
  return pairs;
}

// Ops: { t: ' '|'-'|'+', a, b, line } with old/new line numbers.
function diffLines(a, b) {
  const ops = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...lcsPairs(a, b), [a.length, b.length]]) {
    while (i < pi) ops.push({ t: '-', a: i, line: a[i++] });
    while (j < pj) ops.push({ t: '+', b: j, line: b[j++] });
    if (pi < a.length) ops.push({ t: ' ', a: i++, b: j++, line: a[pi] });
  }
  return ops;
}

const tokens = (s) => s.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) || [];
// One line holding both versions: unchanged words plain, removed <del>, added <ins>; null when the two
// lines share under half their words (then they show as a removed and an added line).
function mergedLine(oldL, newL) {
  const a = tokens(oldL);
  const b = tokens(newL);
  if (a.length * b.length > 4000000) return null;
  const pairs = lcsPairs(a, b);
  const same = pairs.reduce((n, [i]) => n + (/\S/.test(a[i]) ? 1 : 0), 0);
  const words = Math.max(a.filter((t) => /\S/.test(t)).length, b.filter((t) => /\S/.test(t)).length, 1);
  if (same / words < 0.5) return null;
  // Runs of unchanged words: a long one keeps 20 tokens at each end, the middle hidden behind "…" (tap to show).
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length > 60) out.push(esc(run.slice(0, 20).join('')), `<span class="gap" role="button" tabindex="0">…<span class="gap-text">${esc(run.slice(20, -20).join(''))}</span></span>`, esc(run.slice(-20).join('')));
    else out.push(esc(run.join('')));
    run = [];
  };
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length]]) {
    if (i < pi || j < pj) flush();
    if (i < pi) out.push(`<del>${esc(a.slice(i, pi).join(''))}</del>`);
    if (j < pj) out.push(`<ins>${esc(b.slice(j, pj).join(''))}</ins>`);
    if (pi < a.length) run.push(a[pi]);
    i = pi + 1;
    j = pj + 1;
  }
  flush();
  return out.join('');
}
function wordDiff(oldL, newL) {
  const a = tokens(oldL);
  const b = tokens(newL);
  if (a.length * b.length > 4000000) return [`<del>${esc(oldL)}</del>`, `<ins>${esc(newL)}</ins>`];
  const pairs = lcsPairs(a, b);
  const mark = (arr, idx, tag) => {
    const keep = new Set(pairs.map((p) => p[idx]));
    return arr.map((t, k) => (keep.has(k) ? esc(t) : `<${tag}>${esc(t)}</${tag}>`)).join('').replace(new RegExp(`</${tag}><${tag}>`, 'g'), '');
  };
  return [mark(a, 0, 'del'), mark(b, 1, 'ins')];
}

// For each line: the nearest markdown heading above it (outside fences) and whether it sits in a fence.
function lineContext(lines) {
  const out = [];
  let head = '';
  let fence = false;
  for (const l of lines) {
    const inFence = fence || /^\s*(```|~~~)/.test(l);
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    else if (!fence) { const h = l.match(/^#{1,6}\s+(.*)$/); if (h) head = h[1].trim(); }
    out.push({ head, fence: inFence });
  }
  return out;
}

function fileDiff(name, oldText, newText) {
  const a = oldText == null ? [] : norm(oldText).split('\n');
  const b = newText == null ? [] : norm(newText).split('\n');
  const ops = diffLines(a, b);
  const ctxA = lineContext(a);
  const ctxB = lineContext(b);
  const added = ops.filter((o) => o.t === '+').length;
  const removed = ops.filter((o) => o.t === '-').length;
  const status = oldText == null ? 'mới' : newText == null ? 'xoá' : added || removed ? 'sửa' : 'không đổi';
  const bySection = new Map();
  for (const o of ops) {
    if (o.t === ' ') continue;
    const h = (o.t === '+' ? ctxB[o.b] : ctxA[o.a]).head || '(đầu file)';
    const v = bySection.get(h) || { add: 0, del: 0 };
    v[o.t === '+' ? 'add' : 'del']++;
    bySection.set(h, v);
  }
  // Hunks: changed ops with 3 lines of context, adjacent ones merged.
  const changed = ops.map((o, k) => (o.t !== ' ' ? k : -1)).filter((k) => k >= 0);
  const hunks = [];
  for (const k of changed) {
    const lo = Math.max(0, k - 3);
    const hi = Math.min(ops.length - 1, k + 3);
    const h = hunks[hunks.length - 1];
    if (h && lo <= h.hi + 1) h.hi = Math.max(h.hi, hi); else hunks.push({ lo, hi });
  }
  const renderHunk = (h) => {
    const slice = ops.slice(h.lo, h.hi + 1);
    const firstChange = slice.find((o) => o.t !== ' ') || slice[0];
    const head = (firstChange.t === '-' ? ctxA[firstChange.a] : ctxB[firstChange.b] || ctxA[firstChange.a] || {}).head;
    const rows = [];
    for (let k = 0; k < slice.length;) {
      const o = slice[k];
      if (o.t === ' ') { rows.push(row(o, esc(o.line), ctxB[o.b])); k++; continue; }
      const dels = [];
      const adds = [];
      while (k < slice.length && slice[k].t === '-') dels.push(slice[k++]);
      while (k < slice.length && slice[k].t === '+') adds.push(slice[k++]);
      // Paired lines that mostly match show once, edits inline; the rest as removed and added lines.
      const n = Math.min(dels.length, adds.length);
      const merged = dels.slice(0, n).map((d, x) => mergedLine(d.line, adds[x].line));
      dels.forEach((d, x) => { if (!(x < n && merged[x] != null)) rows.push(row(d, x < n ? wordDiff(d.line, adds[x].line)[0] : esc(d.line), ctxA[d.a])); });
      adds.forEach((d, x) => {
        if (x < n && merged[x] != null) rows.push(row({ ...d, t: '~' }, merged[x], ctxB[d.b]));
        else rows.push(row(d, x < n ? wordDiff(dels[x].line, d.line)[1] : esc(d.line), ctxB[d.b]));
      });
    }
    return `<div class="hunk">${head ? `<div class="crumb">§ ${esc(head)}</div>` : ''}${rows.join('')}</div>`;
  };
  function row(o, html, ctx) {
    const cls = { '+': 'add', '-': 'del', '~': 'mod', ' ': 'ctx' }[o.t];
    const num = o.t === '-' ? o.a + 1 : o.b + 1;
    return `<div class="dl ${cls}${ctx && ctx.fence ? ' pre' : ''}"><span class="ln">${num}</span><span class="sg">${{ '+': '+', '-': '−', '~': '±', ' ': '' }[o.t]}</span><span class="tx">${html || ' '}</span></div>`;
  }
  return { name, status, added, removed, bySection, html: hunks.map(renderHunk).join('') };
}

// ---------- page shell ----------
const CSS = `
:root{color-scheme:light dark}
body{margin:0;font-family:var(--font-sans,-apple-system,system-ui,"Segoe UI",Roboto,sans-serif);background:var(--background,#fff);color:var(--foreground,#171717);font-size:15px;line-height:1.55;overflow-wrap:break-word}
html.standalone body{max-width:900px;margin:0 auto;padding:16px}
a{color:var(--primary,#2563eb)}
code{font-family:var(--font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:.86em;background:var(--muted,#f4f4f5);padding:1px 4px;border-radius:4px;overflow-wrap:anywhere}
pre.code{font-family:var(--font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:12.5px;background:var(--muted,#f4f4f5);padding:10px;border-radius:6px;overflow-x:auto;white-space:pre}
h1{font-size:20px;line-height:1.3;margin:0 0 6px}
h2{font-size:16px;margin:24px 0 8px;padding-bottom:4px;border-bottom:1px solid var(--border,#e4e4e7)}
h4{font-size:14px;margin:12px 0 4px}
p{margin:6px 0}
ul.md,ol.md{margin:4px 0;padding-left:20px}
.meta,.note{color:var(--muted-foreground,#71717a);font-size:13px}
.badge{display:inline-block;font-size:12px;font-weight:600;padding:1px 8px;border-radius:999px;margin:0 4px 2px 0;white-space:nowrap}
.b-st{background:rgba(113,113,122,.15)}.b-draft{background:rgba(234,179,8,.22)}.b-approved{background:rgba(37,99,235,.18)}.b-done{background:rgba(22,163,74,.2)}
.b-A{background:rgba(37,99,235,.16)}.b-C{background:rgba(220,38,38,.18);color:#b91c1c}.b-none{background:rgba(217,119,6,.2)}
.b-yes{background:rgba(22,163,74,.16)}.b-no{background:rgba(113,113,122,.18)}.b-open{background:rgba(217,119,6,.2)}
.b-new{background:rgba(22,163,74,.25)}.b-mod{background:rgba(217,119,6,.25)}.b-gone{background:rgba(220,38,38,.2)}
.box{border:1px solid var(--border,#e4e4e7);border-radius:var(--radius,8px);padding:16px;margin:10px 0;background:var(--card,transparent)}
.verdict{border-left:4px solid var(--ring,#2563eb)}
.verdict .row{margin:4px 0}
.tierc{color:#b91c1c;font-weight:600}
details.fold{border:1px solid var(--border,#e4e4e7);border-radius:var(--radius,8px);padding:10px 14px;margin:8px 0}
details.fold>summary{cursor:pointer;font-weight:600;min-height:28px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.chips button{font:inherit;font-size:13px;min-height:36px;padding:4px 12px;border:1px solid var(--border,#d4d4d8);border-radius:999px;background:var(--secondary,#f4f4f5);color:var(--secondary-foreground,#171717);cursor:pointer}
.chips button.on{background:var(--primary,#18181b);color:var(--primary-foreground,#fff);border-color:transparent}
.step{border-bottom:1px solid var(--border,#e4e4e7);padding:10px 0}
.step .top{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.step .num{font-weight:700;min-width:22px;color:var(--muted-foreground,#71717a)}
.step .repo{font-size:12.5px;color:var(--muted-foreground,#52525b)}
.one-repo .step .repo{display:none}
.step .ttl{margin-top:2px}
.step details>summary{cursor:pointer;list-style-position:outside}
.step .full{margin-top:6px;font-size:14px;color:var(--muted-foreground,#3f3f46)}
.step.changed{box-shadow:inset 3px 0 0 #d97706;padding-left:8px}
.step.hidden{display:none !important}
@media (min-width:640px){
 .step{display:grid;grid-template-columns:34px 1fr 170px 150px;gap:8px;align-items:start}
 .step .top{display:contents}
 .step .num{grid-column:1;grid-row:1}
 .step .ttl{grid-column:2;grid-row:1;margin:0}
 .step .repo{grid-column:3;grid-row:1}
 .step .kind{grid-column:4;grid-row:1}
 .one-repo .step{grid-template-columns:34px 1fr 150px}.one-repo .step .kind{grid-column:3}
 .one-repo.no-kind .step{grid-template-columns:34px 1fr}
}
.tbl table{border-collapse:collapse;width:100%;font-size:14px}
.tbl th,.tbl td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--border,#e4e4e7)}
@media (max-width:639px){
 .tbl thead{display:none}.tbl tr{display:block;border:1px solid var(--border,#e4e4e7);border-radius:8px;margin:8px 0;padding:6px 10px}
 .tbl td{display:block;border:0;padding:2px 0}.tbl td::before{content:attr(data-label) ": ";font-size:12.5px;color:var(--muted-foreground,#71717a)}
}
.lanes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:10px;margin:8px 0}
.lane{border:1px solid var(--border,#e4e4e7);border-radius:var(--radius,8px);padding:16px}
.lane-name{font-weight:600;font-size:14px;margin-bottom:8px}
.steps{list-style:none;margin:0;padding:0}
.steps li{position:relative;padding:0 0 12px 22px;font-size:14px}
.steps li:last-child{padding-bottom:0}
.steps li::before{content:"";position:absolute;left:4px;top:6px;width:10px;height:10px;border-radius:50%;border:2px solid var(--muted-foreground,#a1a1aa);box-sizing:border-box;background:var(--background,#fff)}
.steps li:not(:last-child)::after{content:"";position:absolute;left:8px;top:18px;bottom:2px;width:2px;background:var(--border,#d4d4d8)}
.steps li.ok::before{background:#16a34a;border-color:#16a34a}.steps li.c::before{background:#dc2626;border-color:#dc2626}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin:14px 0 4px;position:sticky;top:0;z-index:5;background:var(--background,#fff);padding:8px 0;border-bottom:1px solid var(--border,#e4e4e7)}
.tabs button{font:inherit;font-size:13.5px;min-height:40px;padding:6px 12px;border:1px solid var(--border,#d4d4d8);border-radius:8px;background:var(--background,#fff);color:var(--foreground,#171717);cursor:pointer;text-align:left}
.tabs button.on{background:var(--primary,#18181b);color:var(--primary-foreground,#fff);border-color:transparent}
.tabs button.seen::after{content:" ✓";color:#16a34a}
@media (max-width:639px){.tabs{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch}.tabs button{flex:0 0 auto}}
.one-repo.no-kind .step{display:grid;grid-template-columns:28px 1fr;gap:6px;align-items:start}.one-repo.no-kind .step .top{display:contents}.one-repo.no-kind .step .ttl{margin:0;grid-column:2;grid-row:1}.one-repo.no-kind .step .num{grid-column:1;grid-row:1}.one-repo.no-kind .step .kind{display:none}
html.staged .stage-title{display:none}
html.staged section.stage{display:none}html.staged section.stage.cur{display:block}
h3{font-size:15px;margin:16px 0 6px}
.checks{list-style:none;padding-left:0}.checks li{margin:6px 0}
.b-you{background:rgba(250,204,21,.45)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:10px;margin:8px 0 14px}
.card{border:1px solid var(--border,#e4e4e7);border-left-width:4px;border-radius:var(--radius,8px);padding:12px 14px;font-size:14.5px}
.card-label{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;margin-bottom:4px;color:var(--muted-foreground,#52525b)}
.tone-blue{border-left-color:#2563eb}.tone-amber{border-left-color:#d97706}.tone-green{border-left-color:#16a34a}.tone-violet{border-left-color:#7c3aed}.tone-gray{border-left-color:#a1a1aa}
.ftable table{font-size:14px}.ftable th{font-size:12.5px;color:var(--muted-foreground,#71717a)}.ftable td{vertical-align:top}
.before{background:rgba(220,38,38,.07);border-left:3px solid rgba(220,38,38,.55);padding:4px 8px;border-radius:0 6px 6px 0}
.after{background:rgba(22,163,74,.09);border-left:3px solid #16a34a;padding:4px 8px;border-radius:0 6px 6px 0}
.panel{border:1px solid var(--border,#d4d4d8);border-radius:10px;margin:16px 0;overflow:hidden}
.panel>h3{margin:0;padding:9px 14px;font-size:14.5px;background:var(--muted,#f4f4f5);border-bottom:1px solid var(--border,#d4d4d8)}
.panel-body{padding:2px 14px 6px}.panel-body .tbl table{margin:0}.panel-body .tbl tr:last-child td{border-bottom:0}
.panel-body .step:last-child{border-bottom:0}
.tech-box .panel-body{color:var(--muted-foreground,#52525b);font-size:14px}
@media (max-width:639px){.panel-body .tbl tr{border:0;border-bottom:1px solid var(--border,#e4e4e7);border-radius:0;margin:0;padding:8px 0}.panel-body .tbl tr:last-child{border-bottom:0}}
.gate{border:2px solid var(--ring,#2563eb);border-radius:var(--radius,8px);padding:16px;margin-top:10px}
.q{padding:12px 0;border-bottom:1px dashed var(--border,#e4e4e7)}
.q .ask{font-size:16px;font-weight:600;line-height:1.45}
.rec{margin-top:8px;padding:8px 12px;border-left:4px solid #2563eb;background:rgba(37,99,235,.07);border-radius:0 8px 8px 0}
.rec-label{font-size:13px;color:var(--muted-foreground,#52525b)}
.rec mark{background:rgba(37,99,235,.16);color:#1e40af;font-weight:700;padding:0 4px;border-radius:3px}
.opts .why{display:block;font-size:13.5px;font-weight:400;color:var(--muted-foreground,#52525b);margin-top:2px}
.opts{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.opts button{font:inherit;text-align:left;min-height:44px;padding:8px 12px;border:1px solid var(--border,#d4d4d8);border-radius:8px;background:var(--background,#fff);color:var(--foreground,#171717);cursor:pointer}
.opts button.on{border:1px solid rgba(22,163,74,.35);border-left:4px solid #16a34a;background:rgba(22,163,74,.09);font-weight:600}
.opts button.on::before{content:"✓ ";font-weight:800;color:#16a34a}
.opts.locked .opt{padding:8px 12px;border:1px solid var(--border,#d4d4d8);border-radius:8px}
.opts.locked .opt.on{border:1px solid rgba(22,163,74,.35);border-left:4px solid #16a34a;background:rgba(22,163,74,.09);font-weight:600}
.opts.locked .opt.on::before{content:"✓ ";font-weight:800;color:#16a34a}
.opts.locked .opt.off{opacity:.45}
.locked-gate{border-color:var(--border,#d4d4d8)}
.rec-tag{display:inline-block;margin-left:8px;font-size:12px;font-weight:700;padding:1px 8px;border-radius:999px;background:rgba(37,99,235,.16);color:#1e40af;vertical-align:1px}
textarea{width:100%;box-sizing:border-box;font:inherit;font-size:16px;margin-top:6px;padding:8px;border:1px solid var(--input,#d4d4d8);border-radius:8px;background:var(--background,#fff);color:var(--foreground,#171717)}
.btn{font:inherit;font-weight:600;min-height:44px;padding:8px 16px;border-radius:8px;border:1px solid var(--border,#d4d4d8);background:var(--secondary,#f4f4f5);color:var(--secondary-foreground,#171717);cursor:pointer;margin:8px 8px 0 0}
.btn.primary{background:var(--primary,#18181b);color:var(--primary-foreground,#fff);border-color:transparent}
pre.answer{white-space:pre-wrap;user-select:all;-webkit-user-select:all;font-family:var(--font-mono,monospace);font-size:14px;background:var(--muted,#f4f4f5);padding:10px;border-radius:8px;min-height:24px;margin-top:10px}
.run{font-size:16px}
.footer{margin-top:24px;font-size:12px;color:var(--muted-foreground,#71717a)}
.done-ok{color:#16a34a;font-weight:700}.done-wait{color:#d97706;font-weight:700}
.dfile{border:1px solid var(--border,#e4e4e7);border-radius:var(--radius,8px);margin:10px 0}
.dfile>summary{cursor:pointer;padding:10px 14px;font-weight:600}
.hunk{border-top:1px solid var(--border,#e4e4e7);font-size:13.5px}
.crumb{font-size:12px;color:var(--muted-foreground,#71717a);padding:4px 10px;background:var(--muted,#f4f4f5)}
.dl{display:grid;grid-template-columns:38px 16px 1fr;padding:1px 6px}
.dl .ln{color:var(--muted-foreground,#a1a1aa);font-size:11.5px;text-align:right;padding-right:6px;font-variant-numeric:tabular-nums}
.dl .sg{font-weight:700}
.dl .tx{white-space:pre-wrap;overflow-wrap:anywhere}
.dl.pre .tx{white-space:pre;overflow-x:auto;font-family:var(--font-mono,monospace);font-size:12.5px;overflow-wrap:normal}
.dl.add{background:rgba(22,163,74,.12)}.dl.del{background:rgba(220,38,38,.10)}.dl.mod{background:rgba(217,119,6,.08)}
del{text-decoration:line-through;text-decoration-color:rgba(220,38,38,.7)}
ins{background:rgba(22,163,74,.32);text-decoration:none;border-radius:2px}
del{background:rgba(220,38,38,.28);border-radius:2px}
.gap{color:var(--primary,#2563eb);cursor:pointer;font-weight:700;padding:0 4px}.gap .gap-text{display:none}.gap.open{color:inherit;font-weight:inherit;padding:0}.gap.open .gap-text{display:inline}
.stats td{padding:3px 8px 3px 0;font-size:13.5px;vertical-align:top}
`;

const STANDALONE = "if(window.self===window.top)document.documentElement.classList.add('standalone');";

function page(title, bodyHtml, script, source) {
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">${source ? `\n<meta name="plan-source" content="${esc(source)}">` : ''}
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
<script>${STANDALONE}</script>
</head>
<body>
${bodyHtml}
${script ? `<script>${script}</script>` : ''}
</body>
</html>
`;
}

// ---------- diff page ----------
function renderDiff(files, opts = {}) {
  const parts = [];
  const diffs = files.map((f) => fileDiff(f.name, f.old, f.new));
  const add = diffs.reduce((s, d) => s + d.added, 0);
  const del = diffs.reduce((s, d) => s + d.removed, 0);
  parts.push(`<h1>${esc(opts.title || 'Thay đổi')}</h1><div class="meta">${diffs.length} file · <span style="color:#16a34a">+${add}</span> <span style="color:#dc2626">−${del}</span>${opts.range ? ` · ${esc(opts.range)}` : ''}</div>`);
  if (opts.summary) parts.push(`<h2>Claude tóm tắt</h2>${blocks(opts.summary)}`);
  parts.push(`<h2>Đo được</h2><table class="stats">${diffs.map((d) => `<tr><td><b>${esc(d.name)}</b></td><td>${esc(d.status)}</td><td><span style="color:#16a34a">+${d.added}</span> <span style="color:#dc2626">−${d.removed}</span></td></tr>${
    [...d.bySection].map(([h, v]) => `<tr><td colspan="3" class="note" style="padding-left:14px">§ ${esc(h)}: +${v.add} −${v.del}</td></tr>`).join('')}`).join('')}</table>`);
  parts.push('<h2>Chi tiết</h2>');
  let size = 0;
  let cut = 0;
  for (const d of diffs) {
    // Every file shows open: folding a long change would let it be skimmed past (the user's call: no folds).
    const block = `<details class="dfile" open><summary>${esc(d.name)} <span class="note">${esc(d.status)} · +${d.added} −${d.removed}</span></summary>${d.html || '<div class="note" style="padding:10px">Không có dòng đổi.</div>'}</details>`;
    if (size + block.length > MAX_BYTES) { cut++; parts.push(`<details class="dfile"><summary>${esc(d.name)} <span class="note">+${d.added} −${d.removed}: quá dài để nhúng, xem bằng git diff</span></summary></details>`); continue; }
    size += block.length;
    parts.push(block);
  }
  if (cut) parts.push(`<div class="note">${cut} file không nhúng vì trang vượt giới hạn 480 KB.</div>`);
  parts.push(`<div class="footer">Dựng ${opts.when ? `lúc ${esc(opts.when)} ` : ''}bằng view.cjs v${VERSION}. Trang chỉ để đọc.</div>`);
  return page(opts.title || 'Thay đổi', parts.join('\n'),
    "document.addEventListener('click',function(e){var g=e.target.closest('.gap');if(g&&!g.classList.contains('open')){g.classList.add('open');g.firstChild.textContent=''}});");
}

// ---------- CLI ----------
function outDir(arg) {
  const d = arg || process.env.ORCA_CHAT_SCRATCH_DIR || path.join(os.tmpdir(), 'claude-view');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function nowStr() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC+7`;
}
function emit(dir, name, html) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, html);
  const kb = Math.round(Buffer.byteLength(html) / 1024);
  process.stdout.write(`${file}\n${pathToFileURL(file).href}\n${kb} KB\n`);
  return file;
}
function parseArgs(argv) {
  const o = { _: [], paths: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o.paths = argv.slice(i + 1); break; }
    if (a.startsWith('--')) o[a.slice(2)] = argv[++i]; else o._.push(a);
  }
  return o;
}
const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
function gitShow(repo, ref, p) { try { return git(repo, ['show', `${ref}:${p}`]); } catch { return null; } }

function main(argv) {
  const o = parseArgs(argv);
  const cmd = o._[0];
  if (cmd === 'diff') {
    let files = [];
    let range = '';
    if (o.old || o.new) {
      const read = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
      files = [{ name: path.basename(o.new || o.old), old: read(o.old), new: read(o.new) }];
    } else {
      const repo = o.repo || process.cwd();
      const baseRef = o.base || 'HEAD';
      let paths = o.paths;
      const nameArgs = ['diff', '--name-only', baseRef, ...(o.head ? [o.head] : []), '--', ...paths];
      paths = git(repo, nameArgs).split('\n').filter(Boolean);
      const root = git(repo, ['rev-parse', '--show-toplevel']).trim();
      files = paths.map((p) => ({ name: p, old: gitShow(repo, baseRef, p),
        new: o.head ? gitShow(repo, o.head, p) : (fs.existsSync(path.join(root, p)) ? fs.readFileSync(path.join(root, p), 'utf8') : null) }));
      range = `${baseRef}..${o.head || 'working tree'}`;
    }
    if (!files.length) throw new Error('không có file nào đổi');
    const summary = o['summary-file'] ? fs.readFileSync(o['summary-file'], 'utf8') : '';
    const title = o.title || (files.length === 1 ? `Thay đổi: ${files[0].name}` : `Thay đổi: ${files.length} file`);
    const html = renderDiff(files, { summary, range, title, when: nowStr() });
    return emit(outDir(o['out-dir']), `diff-${hash4(html.replace(/lúc [^<]*UTC\+7 /, ''))}.html`, html);
  }
  process.stderr.write('Dùng: view diff --base <ref> [--head <ref>] -- <paths> | view diff --old <a> --new <b>\n');
  process.exitCode = 2;
  return null;
}

module.exports = { renderDiff, fileDiff, wordDiff, blocks, inline, esc };

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { process.stderr.write(`view: ${e.message}\n`); process.exitCode = 1; }
}
